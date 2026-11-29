# 已完成任务书的实现记录（FX/01–03）

> 01–03 三份任务书都已完成（2026-11-28），正文已按 [README](./README.md) 的约定删除。行为写进
> `docs/architecture.md`、`docs/development.md`、`tests/` 与 `CHANGELOG.md`；这里保留**方案里看不到**的取舍、
> 反向验证结果和未验证清单。

---

## FX/01 接缝契约 + CI 宿主形状信号（P2 + P10，2026-11-28）

落点：`lib/core/host-shapes.js`（表 + `parameterCount()` / `declaredParameters()` + `probeShape()` / `probeShapes()`）、`lib/core/seams.js`（`installSeam()` 本体，从 `lib/index.js` 抽出以便单测）、`lib/index.js`（7 个接缝各自传 `resolve` 与 `onFailedInstall`）、`lib/patch/patch-projection.js`（`probeUpstream` 从表里读 `registrations` 形状）、`tests/peer-stubs.mjs`（`FileSystem` 方法签名按表生成）、`tests/host-shapes-smoke.mjs`（新套件，34 → 42 项）。

与方案不同的一点（有意）：方案写「已装 → 逐条跑形状 → 不符则卸载刚装的包装」，实现改成**安装前探测**——包装本身就是 `function (...args)`，装完再探读到的是我们自己的 rest 参数，形状检查会变成自证。安装前探测还有个更好的结果：形状不符时**什么都没装**，不存在「半装」；`onFailedInstall` 仍保留，用于「安装过程中抛错」这条真正可能半装的路径。

覆盖的 11 条形状：`fs.writeText/editText` 的第 5 参数、`fs.resolve/lstat` 的第 2 参数、`sandbox.confine` 的第 2 参数、`shell.execute` / `subprocess.spawn` / `subprocess.spawnTerminal` / `ptcRuntime.resolve` / `terminalController.shells` 的第 1 参数、`sessionProjections.registrations` 是 `Map`。方案表里另外三条**没进表**：`spec.env.DSH_SESSION_ID` 是我们自己写的环境变量（不是宿主形状）；`argv[0]` 运行器形状由 `unwrapSandboxArgv` 在运行期按白名单判定并带文案；`confine()` 的**返回字段**要真调一次才能看，违反「探测必须是纯读」。

反向验证：删掉 `fs.writeText.sandboxPolicy` 一项 → 7 项红。注意 `host-shapes.js` 当时是未跟踪文件，`git checkout --` 恢复不了，变异必须用脚本按标记改回。

CI 信号：`tests/support/peer-mode.mjs` 的 `assertHostShapes(suiteName, resolve, {check})` 必须在 `apply()` **之前**调用——之后服务上的方法已经是我们的包装。所以真实装配树里的证据是另一种形态：`boot-smoke` 断言 `ssh_workspace_status` 的 `seams` 里 `PATCH-fs` 为 `installed`、`detail` 含 `shape ok:` 与 `fs.writeText.sandboxPolicy`，且没有任何接缝 `failed`。

**事后修正（同日，跑在真实宿主上之后）**：第一次真机运行时 7 个接缝**全部** `failed`（detail `shape unprobeable: …`），随后「在远端工作区新建会话」报 `failed to ensure project directory "ssh://…"`，底层是本机 `mkdir` 把 `ssh://…` 当相对路径解析。同一个因：Cordis 把每个服务方法包成带 `apply` 陷阱的 traceable Proxy，`Function.prototype.toString` 只答 `[native code]`，于是 `parameterCount()` 对所有真方法返回 `null`；而当时的规则是「探不动 = failed 且不安装」→ `PATCH-fs` 没装 → `node:fs` 桥没装 → 远端 `mkdir` 落到本机。改法两处：`declaredParameters()` 分两级读（源码可读 → 精确声明数；不可读 → `.length` 当**下界**，因为默认值 / rest 会截断它），下界够 ⇒ `ok`、不够 ⇒ `unprobeable`（缺的参数可能是默认值），**不是** `mismatch`；`installSeam()` 只被**确证**的 `mismatch` 挡住，`unprobeable` 照常安装并记 `shape unverified: …`——「我没能验证」与「它坏了」是两个事实。

未验：本机没有可用的真实 DSH 装配树（`app.asar` 不能被普通 Node 读取），`lifecycle` / `boot` 两个套件在本机 SKIP；真机上第一次运行先看 `ssh_workspace_status` 的 `seams`，出现 `shape mismatch:` 才是宿主形状真变了。

---

## FX/02 客户端显式依赖声明 + 按领域继续拆 chunk（P3 + P4，2026-11-28）

落点：

- `lib/client/client.chunks.js`（新，页面最先 fetch）：`CHUNKS` 表 + `bootLevels()`（Kahn 分层；未知依赖与环各抛带名字的错误）+ `unmetBorrows()`。7 项 `boot: true`（kernel / icons / locale / styles / queue / selection / marks），唯一的边是 `client.marks.js → after: ['client.kernel.js', 'client.icons.js']`。
- 每个手写 chunk 插入声明块：`/** @chunk client.X.js */` + `const CHUNK = Object.freeze({ name, borrows })` + 不可枚举的 `CHUNK` 导出；`client.editor-engine.js` 是构建产物，不声明。
- `lib/client/client.js`：`loadBootChunks()` 读 manifest → 按 `bootLevels()` 的批次 `Promise.all` → 每批 `Object.assign(module.exports, modules[index])`，批次前跑 `unmetBorrows()` 并调 `noteChunkBorrow()`（`console.error` + `data-sshwsp-chunk-error`，不抛错）。`republishBootNames()` 整个删除；原先只靠它存在的五个字形（`FileIcon` / `GitHubIcon` / `ExternalLinkIcon` / `PauseIcon` / `PlayIcon`）补进 `Object.assign(exports, …)`。
- `scripts/client-deps.mjs` + `scripts/client-map.mjs --check-deps`：用 `node:vm` 加假 `window.__ModuleLoader__` 执行清单 chunk 取回真实函数，校验 `@chunk` 标记、`CHUNK.name`、`borrows` 与源码真实读名**双向**相等、每个 borrow 有提供者、provides 不重复、启动项是真实文件、manifest 与常量按集合相等、借名提供者所在批次严格更早、fetcher 表与启动集一致。进了 `npm run check`。
- `tests/client-deps-smoke.mjs`（新，194 项，不需要宿主，每台机器上真的会跑）。
- 拆分：`lib/client/client.forwards.js`（248 行，端口转发区）与 `lib/client/client.panel-audit.js`（300 行，审计 tab），由面板 `React.lazy` + `Suspense` 按需取回；草稿、busy、toast、路由调用留在面板，`CappedList` 以 prop 传入。

与文档不同的地方：

1. **懒加载 chunk 也进了 manifest**（`boot: false`，`after` 必须为空）——否则它们的 `borrows` 落在 `--check-deps` 之外，等于只证明了一半；`--check-deps` 要求它们必须真的被某个 `require.async` 取回。
2. **`client.js` 行数没有下降**（4,911 → 4,950，+39）：声明式加载器与「借名未到」诊断要占地方，而拆出去的两个区域本来就在面板 chunk 里。同一口径记录：`client.panel.js` **−408 行**，两个新 chunk 共 548 行且都按需。
3. **手写 chunk 是 18 个，不是 12 个**（1 份清单 + 7 个启动期 + 1 个 `apply` 期 + 9 个按需）。

反向验证：给 marks 加一个假 borrow → `--check-deps` 红并三行点名；给 kernel 加 `after: ['client.marks.js']` → 报环；`[9]`（两个界面真调一遍）的来历是一次真实失误——拆分第一版把 `forwardUrlOf` 的调用搬进新区块、定义留在面板，`node tests/client-deps-smoke.mjs` 立刻红 3 项，而静态借名检查看不见它。

未验：浏览器实点（审计 tab、转发区）没做（本机没有能加载该插件的客户端页面）；`client-chunk-smoke` 在本机因缺 `DSH_CORE_ROOT` 整体 SKIP。

---

## FX/03 两处小修：能力表文案 + 路由层依赖方向（P5 + P9，2026-11-28）

P5：`lib/report/report.js` 的 `remoteforward` 保持 `verdict: 'lost'`（文件里那一行确实不生效），文案改为「the RemoteForward line in this file is not applied; open reverse tunnels from the panel or the ssh_workspace_reverse_forward tool」。`tests/ssh-config-smoke.mjs` 新增四条断言：仍是 `lost`、detail 不含 `not supported`、点名 `ssh_workspace_reverse_forward`、与 `LocalForward` 的写法对称。

P9：`shellQuote` 改为从 `lib/core/shared.js` 取（`lib/routes/routes.js`、`lib/routes/entries.js`），并顺手改掉同一条转引的其余五处（`lib/transfer/transfer-rules.js` 是路由→引擎**真正剩下的那条边**，另有 `lib/fs/fs-shim.js`、`lib/fs/remote-watch.js`，以及两个补丁里拆开的 `channelExecOptions`（仍在引擎）+ `shellQuote`（去 shared））；`engine.js` 的 re-export 保留。

守卫：`scripts/lint.mjs` 新增依赖方向规则——`lib/routes/**` 不得 import `lib/engine/engine.js`。规则按**解析后的相对路径**判定，扫描前先做注释 / 字符串感知的 `commentRanges()`（JSDoc 里的 `{import('../engine/engine.js').SshWorkspaceEngine}` 是类型引用，不是运行期边）。反向验证：临时加 `lib/routes/zz-probe.js` → `npm run lint` 红并指出文件与行号。

验收里「用一个 SKIP 条件的放宽数来证明」的做法改了：本仓库 `node_modules` 里有 `ssh2`，`requirePeer()` 会先走本地解析，所以「最小 peer 树里跑 routes」证明不了什么。改成两条更强的断言（都在 `routes-smoke`、跑在 `npm test` 里）：静态——从 `lib/routes/*.js` 走完整 import 图不得到达 `lib/engine/engine.js`（`tests/support/module-graph.mjs`，能走出具体链条）；动态——子进程里用 `module.registerHooks` 让 `ssh2` **解析即抛**，再 import 路由族必须成功（Node 20 没有该 API 时打印 `NOTE` 说明动态那半没跑，不假装验过）。

真实收益：路由层的 import 图从 38 个模块、含引擎初始化，降到不含引擎——不再有人为了测路由去满足 `ssh2`。
