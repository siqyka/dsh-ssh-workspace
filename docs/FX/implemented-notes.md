# 已完成任务书的实现记录（FX/01–03）

> 01–03 三份任务书都已完成（2026-11-28），正文已按 [README](./README.md) 的约定删除。行为写进
> `docs/architecture.md`、`docs/development.md`、`tests/` 与 `CHANGELOG.md`；这里保留**方案里看不到**的取舍、
> 反向验证结果和未验证清单。

---

## FX/01 接缝契约 + CI 宿主形状信号（P2 + P10，2026-11-28）

落点：`lib/core/host-shapes.js`（表 + `parameterCount()` / `declaredParameters()` + `probeShape()` / `probeShapes()`）、`lib/core/seams.js`（`installSeam()` 本体，从 `lib/index.js` 抽出以便单测）、`lib/index.js`（7 个接缝各自传 `resolve` 与 `onFailedInstall`）、`lib/patch/patch-projection.js`（`probeUpstream` 从表里读 `registrations` 形状）、`tests/peer-stubs.mjs`（`FileSystem` 方法签名按表生成）、`tests/core/host-shapes-smoke.mjs`（新套件，34 → 42 项）。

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
- `scripts/check/client-deps.mjs` + `scripts/check/client-map.mjs --check-deps`：用 `node:vm` 加假 `window.__ModuleLoader__` 执行清单 chunk 取回真实函数，校验 `@chunk` 标记、`CHUNK.name`、`borrows` 与源码真实读名**双向**相等、每个 borrow 有提供者、provides 不重复、启动项是真实文件、manifest 与常量按集合相等、借名提供者所在批次严格更早、fetcher 表与启动集一致。进了 `npm run check`。
- `tests/client/client-deps-smoke.mjs`（新，194 项，不需要宿主，每台机器上真的会跑）。
- 拆分：`lib/client/client.forwards.js`（248 行，端口转发区）与 `lib/client/client.panel-audit.js`（300 行，审计 tab），由面板 `React.lazy` + `Suspense` 按需取回；草稿、busy、toast、路由调用留在面板，`CappedList` 以 prop 传入。

与文档不同的地方：

1. **懒加载 chunk 也进了 manifest**（`boot: false`，`after` 必须为空）——否则它们的 `borrows` 落在 `--check-deps` 之外，等于只证明了一半；`--check-deps` 要求它们必须真的被某个 `require.async` 取回。
2. **`client.js` 行数没有下降**（4,911 → 4,950，+39）：声明式加载器与「借名未到」诊断要占地方，而拆出去的两个区域本来就在面板 chunk 里。同一口径记录：`client.panel.js` **−408 行**，两个新 chunk 共 548 行且都按需。
3. **手写 chunk 是 18 个，不是 12 个**（1 份清单 + 7 个启动期 + 1 个 `apply` 期 + 9 个按需）。

反向验证：给 marks 加一个假 borrow → `--check-deps` 红并三行点名；给 kernel 加 `after: ['client.marks.js']` → 报环；`[9]`（两个界面真调一遍）的来历是一次真实失误——拆分第一版把 `forwardUrlOf` 的调用搬进新区块、定义留在面板，`node tests/client/client-deps-smoke.mjs` 立刻红 3 项，而静态借名检查看不见它。

未验：浏览器实点（审计 tab、转发区）没做（本机没有能加载该插件的客户端页面）；`client-chunk-smoke` 在本机因缺 `DSH_CORE_ROOT` 整体 SKIP。

---

## FX/03 两处小修：能力表文案 + 路由层依赖方向（P5 + P9，2026-11-28）

P5：`lib/report/report.js` 的 `remoteforward` 保持 `verdict: 'lost'`（文件里那一行确实不生效），文案改为「the RemoteForward line in this file is not applied; open reverse tunnels from the panel or the ssh_workspace_reverse_forward tool」。`tests/hosts/ssh-config-smoke.mjs` 新增四条断言：仍是 `lost`、detail 不含 `not supported`、点名 `ssh_workspace_reverse_forward`、与 `LocalForward` 的写法对称。

P9：`shellQuote` 改为从 `lib/core/shared.js` 取（`lib/routes/routes.js`、`lib/routes/entries.js`），并顺手改掉同一条转引的其余五处（`lib/transfer/transfer-rules.js` 是路由→引擎**真正剩下的那条边**，另有 `lib/fs/fs-shim.js`、`lib/fs/remote-watch.js`，以及两个补丁里拆开的 `channelExecOptions`（仍在引擎）+ `shellQuote`（去 shared））；`engine.js` 的 re-export 保留。

守卫：`scripts/check/lint.mjs` 新增依赖方向规则——`lib/routes/**` 不得 import `lib/engine/engine.js`。规则按**解析后的相对路径**判定，扫描前先做注释 / 字符串感知的 `commentRanges()`（JSDoc 里的 `{import('../engine/engine.js').SshWorkspaceEngine}` 是类型引用，不是运行期边）。反向验证：临时加 `lib/routes/zz-probe.js` → `npm run lint` 红并指出文件与行号。

验收里「用一个 SKIP 条件的放宽数来证明」的做法改了：本仓库 `node_modules` 里有 `ssh2`，`requirePeer()` 会先走本地解析，所以「最小 peer 树里跑 routes」证明不了什么。改成两条更强的断言（都在 `routes-smoke`、跑在 `npm test` 里）：静态——从 `lib/routes/*.js` 走完整 import 图不得到达 `lib/engine/engine.js`（`tests/support/module-graph.mjs`，能走出具体链条）；动态——子进程里用 `module.registerHooks` 让 `ssh2` **解析即抛**，再 import 路由族必须成功（Node 20 没有该 API 时打印 `NOTE` 说明动态那半没跑，不假装验过）。

真实收益：路由层的 import 图从 38 个模块、含引擎初始化，降到不含引擎——不再有人为了测路由去满足 `ssh2`。

---

## FX/04–07 审查修复（2026-12-05，2026-12-06 验证）

落点与提交（每条一个本地提交）：

- FX/04：`abd1718` P14 本地文本 realpath；`845e31b` P16 远端环境变量白名单；`96ec17f` P12 传输本地/归档围栏；`0b402cc` P13 远端读 realpath；`4e08971` P15 活动内容响应策略。
- FX/05：`a3f54d2` P17 TAR 反斜杠；`04bdb60` P18 packed 根围栏；`4c3e9fb` P19 暂存符号链接；`0d0bc87` P20 rename backup/restore；`5d9d842` P21 运行期大小上限。
- FX/06：`2bc9da2` P22 信任存储 fail-closed；`e62e18f` P23 密钥排他创建；`44c1225` P24 锁 fail-closed；`9c29938` P25 update 锁内合并；`538e942` P26 审计合并；`de7fdce` P27 生命周期与重连取消。
- FX/07：`20fdf90` P28 shell 字节窗口；`175573f` P29 下载取消与 staging；`8eab9f7` P30 客户端状态；`6c234a0` P31 Markdown 上限。
- 任务书基线：`32b3636`。

有意偏差：

1. P12 的宿主路径下载需要 `sessionId` 才能围栏；批量下载客户端已携带。工作区外的宿主目录现在会被拒绝，这是行为变化。
2. P13 的文本远端读多一次 SFTP realpath 探测；`readRemoteSlice` 增加可选 `router` 参数，生产调用全部传入。
3. P18 只在 `roots` 是 `Set` 时加围栏，保留无根集的单元调用路径；生产工具与路由都传根集。
4. P19 仍然存在 check/open 之间的 TOCTOU；SFTP 没有通用 `O_NOFOLLOW`，本轮只做打开前拒绝。
5. P22 在探测未固定密钥且认证方式为密码时直接拒绝，要求先正常连接完成 TOFU。
6. P24 不自动接管过期锁：无法原子 compare-and-delete，改为明确报错并保留锁文件。
7. P26 用整行 JSON 作为合并身份，按 `at`、`seq` 排序；未引入全局唯一 id。
8. P27 的 AbortSignal 贯穿 `acquire` 与最终 `#dial`；ProxyJump 只在跳点之间检查取消，没有逐跳 abort。
9. P29 使用 `createWritable({ keepExistingData: true })` 并以 `truncate(total)` 提交；不支持该选项的浏览器回退到旧行为，平台原子性仍是浏览器能力边界。
10. P31 上限为 512 KiB 正文与 32 层嵌套，超限降级为纯文本并复用 `preview.clipped` 文案。

未验证（分两段）：**2026-12-07 已跑完全量冒烟**——`node tests/run.mjs` 97 个套件、87 通过 / 2 partial / 8 SKIP / 0 失败，7313 项通过断言；`scripts/check/lint.mjs`（240 模块）、`check:editor`、`check:doc-links`、`doc-numbers --check`、`client-map --check-deps`、`npm pack --dry-run`（98 files）全绿。

但要说清一件事：**这 20 个修复提交当时都没有带测试**（`git show --name-only` 逐条核对，`tests/` 命中数为 0）。当天补了五个纯模块套件，把下列条目从「只有静态检查」变成行为断言：P15 的 `contentPolicyFor()`（`content-policy-smoke`，47 项）、P16 的 `remoteEnvEntries()`（`remote-env-smoke`，28 项）、P17 的 `assertMemberPath` 与 TAR 解析（`tar-entries-smoke`，56 项）、P24 的锁语义（`state-primitives-smoke`，40 项）、P31 的解析上限（`markdown-smoke` 54 → 75 项）。此前已有的行为断言仍在：P20 的侧车改名（正常路径，恢复分支仍无用例）、P22 的未固定主机拒发密码、P14 的本地 realpath 围栏、P28 的 `ByteWindow` 偏移语义。

**后来补上的五组**（2026-12-07），每一条都做过反向验证——把被测代码改坏，确认断言会红：

| 条目 | 断言所在 | 怎么让它红 |
| --- | --- | --- |
| P18 packed 根围栏 | `transfer-packed-smoke`（84 项） | 删掉 `packedUpload` / `packedDownload` 里的 `if (roots instanceof Set)` 两段 → 8 项红，其中「a refused packed upload wrote nothing」直接点名 `/srv/elsewhere/a.txt` |
| P19 暂存名 `lstat` | `transfer-smoke`（157 项） | 注释掉两行 `sftpAssertRegularOrAbsent` → 4 项红，「the link target is untouched — ABCDEFGH」即写入被跟随到了链接目标 |
| P21 运行期字节闸门 | `transfer-smoke` | 把两处 `> maxBytes` 改成恒假 → 3 项红 |
| P23 密钥双进程竞态 | `store-secrets-smoke`（79 项） | 去掉密钥写入的 `flag: 'wx'` → 1 项红，`cannot decrypt the stored secret`；把 `#keyWhenComplete` 换回 `#keyFrom` → 4 项红，即读到写了一半的文件 |
| P30 客户端操作隔离 | `operation-controller-smoke`（新建，20 项） | `begin()` 不再 `cancel()` → 3 项红；陈旧的 `end()` 清掉当前中止器 → 1 项红 |

P21、P23 与 P30 这三组都不是照抄实现写的：补断言的过程中各发现一个真实缺陷，见下。

**补断言时修掉的四个缺陷**（都随本组一起改）：

- **下载在字节上限处留下暂存文件。** 上限在第一个分块上就会触发，而 `createWriteStream` 的 `open` 是异步的：清理先跑，删的是还不存在的路径，文件随后才被创建，此后没有任何东西会认领它。现在先 `settleWriteStream()` 等流关闭再删。这个分支此前从未被覆盖，因为没有任何用例在第一个分块上失败过。
- **密钥重试分支调用了不存在的 `sleepSync`。** `#loadKey` 在 `wx` 写入撞上 EEXIST 后要等对手写完，那一步写的是 `sleepSync(10)`，而这个标识符在 `lib/hosts/store.js` 里既没有定义也没有 import（`git log -S` 定位到引入排他创建的 e62e18f 就没带上）。后果是竞态的**输家**直接 `ReferenceError`，比它本来要处理的竞态更糟，且只有两个进程真的重叠时才会出现——上面第二行那次完整的重复运行就是撞上它才发现的。
- **读到「刚创建、还没写完」的密钥文件时误报损坏。** `wx` 是排他**创建**，不是原子**发布**：文件先以 0 字节出现，内容随后才写进去。原本只有 `EEXIST` 那条分支带重试，而 `existsSync` 命中的读路径只看一眼就下结论，于是撞进那个窗口的进程会拿到「不是 32 字节的 key」——与真正损坏时一模一样，用户无法从消息里区分。现在两条读路径共用 `#keyWhenComplete()`（50 × 10 ms 有界等待），真正短小的文件仍然报损坏，并有「等过、但没等到卡住」的双向断言。这个缺陷是一次全量运行偶发红才暴露的，单独跑二十余次都复现不出来。
- **`prefers-reduced-motion` 里的 `.sshwsp-docmode` 规则一条声明都没生效。** 媒体查询不增加特异性，同选择器同属性、位置更靠后的基础规则照常胜出；那条规则写在基础规则之前约 330 行处。现在连同短窗口的两条 `max-height` 查询一起移到样式表末尾。`presentation-tokens-smoke` 新增的层叠检查就是为此写的（它当时在 HEAD 上是红的）。

**拖放兜底也在这轮修掉一处**（不在上面 20 条内）：`lib/client/client.js` 的落点处理器在闭包载荷为空时调用 `dragPayloadFromEvent(event)`，而 `client.kernel.js` 里真正的解析函数叫 `dragPayloadFrom`，并且从未出现在导出名单里。名字与导出两处都对不上，所以这条兜底一旦被走到就是 `ReferenceError`——而它恰恰只在 HMR 重新挂载（新实例没见过 `dragstart`）时才会被走到，正是它存在的理由。现在两处对齐，并新增 8 项断言：6 项跑真实解析函数（版本化载荷、空载荷、坏 JSON、缺 `v`、缺 `items`、无 `dataTransfer`），2 项结构性断言分别盯住调用名与导出名。

**仍没有行为断言**：P12、P13、P25–P27、P29。其中 P12/P13 的围栏由 P14 的同类用例间接覆盖同一组解析器，P25–P27 是锁与合并语义、P29 是浏览器端写盘路径。

**仍未验证**：真实 SSH 主机（`DSH_WS_TEST_ALIAS` 未设，`live` / `acceptance` 两个套件 SKIP）、真实浏览器实点（`client-chunk` 缺装配树 SKIP）、`npm pack` 之后装进宿主的行为。

---

## FX/08 升级审查修复（P32–P33，2026-12-13）

来源：宿主升到 0.3.0-rc.1 后的全功能排查发现，随即修复，没有独立任务书；修复集另做了一轮代码审查，其优化 / 重构 / Future 结论沉淀为 [FF 实施记录](../FF/implemented-notes.md)。

**P32 校验错线**。取证：真机排查时传输校验的失败命令记录里出现 `sha256sum 'F:\…\probe-downloaded.txt'`——下载把**本机目标名**交给了远端 hash。连线原本不分方向一律 `remotePath: target`：上传方向恰好正确（`target` 正是远端实际写入路径），下载方向则 `target` 是本机路径，远端 `sha256sum` 对它报「文件不存在」，于是每次校验下载都回 unverified。落点：`lib/transfer/transfer.js` 的 verify 连线改按方向取「实际写入的两侧」（rename 冲突校验实际发布的新路径），`verifyTransfer` 不再接收 `direction`；`lib/surface/tools.js` 的 render 呈现 `(sha256 verified)` / `(unverified: 原因)` / `— skipped: 原因`。

**P33 门控假红**。四个套件各自把 0.2.x 内部形状钉死在断言里，0.3.0 上全红，但红的内容是「期望旧形状」：lifecycle 的路由清单少 6 条、local-changes-remote 仍导入改名前的 `StreamTail`、client-chunk 的 staticModules 仍是 0.2.x 注册形态（0.3.0 是 registration 数组 + `isolation` 标志，`loadBundle` 改 `loadBundleImpl` 可变间接层，manifest 另需 `initialUrl`）、projection-real 的 effect 双返回纯 Promise（cordis 的 `safeCollect` 只收函数，纯 Promise 被 `Invalid effect` 拒收）。落点见总表 P33 行。对齐时**没有保留 0.2.x 旧断言**：门控钉当前宿主，跨代兼容由 `lib/core/host-shapes.js` 与 UPSTREAM-1 的按代次分叉负责。

验证：`transfer` 187 项 / 0 失败（下载 7 项、上传 rename 镜像 4 项、skip 契约 3 项是本批新增）、`tool-schemas` 183 项 / 0 失败、四个门控套件各自全绿；`npm run check` 全量同日重跑通过。有意偏差与反向验证记在 [FF/implemented-notes.md](../FF/implemented-notes.md#ff23-03x-升级审查立即修复2026-12-13)。

**仍未验证**：真机下载 `verify` 端到端往返（替身证明不了「远端真有 sha256sum 且路径真对」，见 FF/23 的 S1）；本批改动要重启宿主进程后才在运行中的 GUI 生效；upload rename + verify 的真机侧同未跑。

---

## P39–P41（2026-12-21，未发布）

三项均由 2026-12-21 的对照调研发现并修复，没有独立任务书；问题与证据见 [README.md](./README.md) 总表 P39–P41 行。

- **P39 列目录可写探测移出浏览路径**。`GET /ls` 默认返回 `writable: null`，SFTP 回退路径不再跑额外的 `test -w`；`dirs=1` 快路径仍是同一条 `ls`+awk 命令（不增加往返），默认不暴露其中的 `w` 结果，仅在 `withWritable=1`（只认 `1 / true / yes / on`）时返回。新建远程工作区对话框改为三态 `null / true / false`：先渲染条目，再用带 `loadSeq` 守卫的第二次请求补判定；未判定期间禁用创建并显示「正在确认写入权限…」，判定失败显示原因与「重试」。其它 `/ls` 调用方（目录浏览、删除计数）不读 `writable`，行为不变。
- **P40 主机密钥不匹配就地恢复**。`lib/engine/engine.js` 的 `hostKeyMismatchError` 保留原消息、`fatal` 与 `kind`，追加 `code: 'hostKeyMismatch'` 与 `mismatch: { alias, recorded, presented }`（只有指纹与元数据，不含密钥材料）；`lib/routes/kit.js` 的 `hostKeyMismatchFields` 让 `/ls`、`/test`（表单与已存主机）与 `/mount` 透传这两个字段。浏览器 `fetchJson` 把非 2xx 错误体里的结构挂到 Error；`lib/client/client.kernel.js` 新增 `mismatchOf`、`forgetHostKeyFor`、`HostKeyMismatchCard`（初始只给入口按钮，确认后才调 `onConfirm`，未确认不忘记也不信任新密钥）；RemoteWorkspaceDialog 的列举 / 创建、DirectoryBrowser 的列举 / 挂载、HostEditor 的测试 / 保存、HostCard 的测试失败四处接入：确认后先 forget 再重放原操作，forget 失败在卡片上显示原因。未新增 `/probe` 路由（已有 `probeDescriptor` 与表单测试）。
- **P41 `allowLan` 默认跟随绑定地址**。`lib/routes/kit.js` 新增 `resolveAllowLan`：显式 true / false 优先；未配置时跟随 webserver 绑定地址——具体非回环 IPv4/IPv6 或通配 `0.0.0.0` / `::` 启用，回环（`localhost`、`127/8`、`::1`、`::ffff:127.x`）、主机名、非法值、读不到值回落 false。`lib/index.js` 安全读取 `webServer.host`（兼容 `webServer.config?.host`）并传入 `makeRoutes`；`makeRoutes` 与 `allowedHosts` 的围栏实现未动，显式 `allowLan: false` 仍强制关闭。

验证：`npm run check` 全绿（lint 257 模块；104 套件 94 passed / 3 partial / 7 skipped / 0 failed；pack dry-run 通过）；新增 `tests/hosts/hostkey-recovery-smoke.mjs`（69 项），`routes-smoke`（387 项）、`client-shape-smoke`（456 项）等同步更新；`reverse-verify` 相关变异脚本未受影响。未验证：真实浏览器点击与真实 SSH 主机手测（本环境无 live 主机）；`client-chunk-smoke` 因缺 `@deepseek-ai/dsh-client-modules` 仍 SKIP；`docs/development.md` 的 passing assertions 未重采样。

---

## FX/09 连接生命周期与兼容性加固（P34–P36、P38，2026-12-22）

任务书已按约定删除（完成）。

- **P34 超时与通道生命周期**：引擎新增 `sftpOpenTimeoutMs`（默认 15000）与 `sftpOperationTimeoutMs`（默认 30000），非法值或 `0` 回落默认、不可禁用；主 / 流 SFTP 通道打开统一走带超时 Promise（`SFTP_OPEN_TIMEOUT`），`streamChannel` 超时清理 `streamOpening` 并降级；主通道挂 `error` / `end` / `close` 监听并做身份判断，`closeRecord` 先清通道再 end 防重入；`lib/fs/sftp-timeout.js` 统一包装 SFTP 原语与 `read-window` 的每次 read，fs-shim / 路由 / 传输里的直连 SFTP 调用同步补齐。
- **P35 传输断开**：`isTransportLossError` 窄匹配 `not connected` / `channel open failure` / `session termination`；`runRemoteCommand` 的同步 catch、打开错误与流错误带 `transportLost`；`exec` 沿用 lost 循环与 `replay: 'safe'` 规则，写命令标 `outcome: 'unknown'`；`openChannel` 仅对通道创建阶段的传输失败重开一次并正确回收 `inFlight` / `holds` / `operation.end()`。
- **P36 请求体中断**：`readJsonBody` 增加 `aborted` / `close` 一次性 settle，保留 413（`BODY_TOO_LARGE`）与坏 JSON → `null`。
- **P38 兼容测试**：`peers-smoke` 对已验证版本按 `includePrerelease` true / false 求值并钉住当前 peer 范围不修改。

验证：新增 `tests/engine/connection-lifecycle-smoke.mjs`（46 项，`DSH_CORE_ROOT` 下含 SFTP 原语段）与 `scripts/reverse/reverse-verify-connection-lifecycle.mjs`（8 个变异全部变红）；`npm run check` 全绿（105 套件 95 passed / 3 partial / 7 skipped / 0 failed）。未验证：0.3.0-rc.3 宿主树上的实际执行（仅确认 npm 上包版本存在）。P37（真实宿主 CI workflow）按用户要求不实施。

---

## FX/10 客户端构建链路正规化（2026-12-23）

按五阶段完成；任务书已按约定删除，本页即为实施记录。落点：`client-src/`（入口 18 个 section + `bindings.js` + `index.js`，各 chunk 源码）、`scripts/build/build-client.mjs`、`scripts/build/client-src.mjs`、`lib/client/client*.js` 产物、`package.json` 的 `build:client` / `check:client`、CI 与文档。

- **P0 / P1**：`scripts/build/build-client.mjs` 用 esbuild 逐 part 产出 IIFE + `factory: (require) => {…}`，保留原文件名和 `window.__ModuleLoader__.load` 形状；`--check` 重构建逐字节比对。18 个 part 全部从 `client-src/<part>/index.js` 生成，产物不 minify、无 sourcemap，提交在 `lib/client/`。`client.chunks.js` 与 `client.markdown-worker.js` 保持手写。
- **P2**：主入口拆为 `client-src/entry/` 下 18 个 section。177 个 boot 绑定和两个跨模块可变状态（`lastPreviewDecision` / `forgeTabShadowDisposers`）集中到 `bindings.js`（保留原初始值），`installBootBindings(loaded)` 用 setter/原解构语句发布，避免 ESM 对 import 赋值。入口 `index.js` 只重导出 seam + `apply`/`inject`（运行时 73 键）；`loadBootChunks()` 仍用 `Object.assign(module.exports, modules[index])` 发布，主入口 footer 把 ESM 命名空间复制到可写 plain exports 对象，保持 chunk 的 `require(pkg)` 契约。
- **P3**：`panel/index.js` 拆为 helpers / panel / host-card 3 个模块；`editor/index.js` 拆为 core / highlight / tab-store / editor-panel / pager 5 个模块；`styles/index.js` 的 CSS 拆为 11 个领域模板模块（tokens、layout、surface、dialogs、explanations、narrow-panel、file-editor、file-view、inline-editor、document、short-windows），运行期按原顺序拼接，CSS 文本与原表一致。chunk `CHUNK` 与公共导出留在各 `index.js`；模块内部 `export` 不再被误当成主入口导出。
- **校验修正**：`scripts/check/client-deps.mjs` 与 `tests/support/free-names.mjs` 解析主入口导出时只认 `export { … } from './…'` 重导出块；此前会把模块内部 export 误计为主入口导出，使删除主入口导出无法被 `--check-deps` 发现（反向验证先抓到，再修）。`tests/support/client-source.mjs` 的 `clientRegion`/`declarationsOf` 先剥离模块边界 import/export，测试适配只改切片/取源方式，不改行为断言：`panel-ctx-smoke`（模块边界截断）、`file-preview-smoke`（从 `installBootBindings` 取 kernel 解构）、`file-editor-smoke`（pager 到纯 helper 注释止）、`presentation-tokens-smoke`（直接 import 11 个 CSS 模块并校验 runtime 拼接结果）。
- **P4**：CI 增加 `check:editor && check:client && check:client-map`；`CONTRIBUTING.md`、`docs/development.md`、`docs/FF/README.md`、`docs/FX/README.md`、`docs/FX/review-v0.4.6.md`、`CHANGELOG.md` 更新；`docs/FX/10-client-bundle-migration-prompt.md` 已删除；新增 `scripts/reverse/reverse-verify-client-build.mjs`。

验证：

- `npm run check` 全绿：lint、check:editor、check:client、check:docs、check:client-map、`npm test`、`npm pack --dry-run`。`npm test` 结果 105 套件中 95 passed / 3 partial / 7 skipped / 0 failed；`npm pack --dry-run` 106 个文件，`lib/` 产物等价替换、`client-src/` 不进包。
- 反向验证 `node scripts/reverse/reverse-verify-client-build.mjs`：① 从 `client-src/entry/index.js` 删除 `pickerShowsFiles` 重导出 → `scripts/check/client-map.mjs --check-deps` 非零退出并点名 `pickerShowsFiles`；② 把 `scripts/build/build-client.mjs` 的 banner 改为 `window.__ModuleLoader__.load(` 重建后，VM 加载 `lib/client/client.icons.js` 抛 `SyntaxError: missing ) after argument list`（不静默注册）；恢复 builder 并重建后 `--check` 与 icons 注册均通过。脚本另用 VM 验证主入口 `apply` 启动 boot chunks 后 API、PANEL_ID、CloseIcon 等 live binding 与旧运行时一致。
- 额外 VM 冒烟：在 Node VM 中加载 `lib/client/client.js` 并执行 `apply` 后，逐一加载 `panel`/`dialogs`/`editor`/`fileview`/`add-workspace`/`history`/`markdown`/`transfer-queue`/`forwards`/`panel-audit` 等产物，均正常注册并返回导出；主入口 `apply` 后 `API`、`PANEL_ID`、`CloseIcon` 为可用 live binding。
- 仍未验证：真实 DSH 宿主页面/浏览器点击走查（本机 `client-chunk-smoke` / `boot-smoke` 因缺 `DSH_CORE_ROOT` SKIP）；CI 本次仅本地按步骤执行，未触发远端 GitHub Actions。

---

## FX/12 全量源码迁移到 src（2026-12-23）

按任务书完成；任务书已按约定删除，本页即为实施记录。落点：`src/`（唯一手写源码树，含 `src/client/`、`src/editor-engine/`、`src/engine/` 拆分后的 `command-audit.js` / `engine-helpers.js`）、`lib/`（唯一构建产物树）、`scripts/build/build-lib.mjs`、`scripts/build/client-src.mjs`、`scripts/check/client-map.mjs`、`tests/support/client-source.mjs`、`scripts/reverse/reverse-verify-src-migration.mjs`。

- **源码与产物分离**：`src/` 收纳全部手写源码；`lib/` 只保留构建产物（host 逐文件、客户端 IIFE、编辑器引擎）。`package.json` 新增 `build` 与 `check:lib`，`check` 顺序改为 `lint && check:lib && check:docs && check:client-map && test && pack --dry-run`；CI 改为 `check:lib && check:client-map`。`lib/` 继续随包提交，`src/` 不进包。
- **`@source-order` 显式顺序**：`scripts/build/client-src.mjs` 新增 `sourceOrderOf` / `checkSourceOrders` / `listModuleFiles`。带 `@source-order` 的模块目录按清单顺序拼接，清单必须列出目录内全部文件、无重复、`index.js` 排第一；没有清单的目录回退到 `index.js` 优先 + 字典序。`editor`、`entry`、`panel`、`styles` 与 `kernel` 都已有清单；`scripts/check/client-map.mjs` 在构建映射前执行同一检查，`tests/client/client-shape-smoke.mjs` 覆盖清单校验。
- **语义化文件名**：移除 `src/client/editor`、`entry`、`panel`、`styles` 下 37 个文件的 `01-` / `02-` 等数字前缀（如 `editor/01-core.js` → `editor/core.js`、`entry/18-apply.js` → `entry/apply.js`、`styles/01-tokens.css.js` → `styles/tokens.css.js`），相对导入与文档引用同步更新；拼接顺序由上述清单显式声明。
- **减少过度拆分**：`entry` 的启动、对话框、面板和 icon 等小模块聚合进 `src/client/entry/boot.js`，`history.js` 并入 `preview.js`；`styles` 的 11 个 CSS 模板合并为 `foundation.css.js`、`dialogs.css.js`、`editors.css.js` 三组，运行期拼接顺序不变。
- **内核拆分**：`src/client/kernel/index.js` 从 2779 行降到 1941 行；选择器常量移到 `src/client/kernel/selectors.js`，composer / OS drop / 树手势与树选择移到 `src/client/kernel/os-drop.js`（约 856 行）。`index.js` 用清单声明顺序，并把移出的名字重新导出，保持 `client.kernel` 的公共契约与 chunk 加载顺序不变。
- **测试支撑**：`tests/support/client-source.mjs` 的 `clientKernelBlock` 改为保留 surface 导出块之后的模块声明；`stripModuleStatements` 会去掉单行 `export { … } from` 与 `export const/function` 前缀，避免拆分后测试切片误删其他模块。`composer-insert-smoke`（126 项）、`tree-os-drop-smoke`（63 项）、`client-shape-smoke`、`client-map` 均通过。
- **文档与索引**：`docs/architecture.md`、`docs/protocol.md`、`docs/troubleshooting.md`、`docs/ui.md`、`docs/development.md`、`CONTRIBUTING.md`、`CHANGELOG.md`（未发布条目）及 FF/FX 索引已同步到 `src/` 手写 / `lib/` 产物口径；FX/12 任务书删除，FX/README 的 P43、P44 与 FF/24、FF/README 中的活跃任务书引用已移除。

验证：

- `npm run check` 全绿：lint、`check:lib`（97 个产物）、`check:docs`、`check:client-map`、`npm test`、`npm pack --dry-run`（107 个文件）。`npm test` 为 105 套件：95 passed / 3 partial / 7 skipped / 0 failed；按套件收尾行加总 7678 项通过断言（6 个完全跳过且无收尾行的套件不计）。
- 打包等价核对：以 `ef40efc` 为基线，基线 `npm pack --dry-run` 105 个文件，当前 107 个文件；新增项只有任务要求的 `lib/engine/command-audit.js`、`lib/engine/engine-helpers.js`，无缺失文件。
- 反向验证 `node scripts/reverse/reverse-verify-src-migration.mjs`：① 改 `src/core/protocol.js` 的 `SSH_SCHEME` 不重建 → `build-lib --check` 报 `lib/core/protocol.js` stale；② 从 `src/client/entry/index.js` 删除 `pickerShowsFiles` → `client-map --check-deps` 红；③ 把 `src/client/kernel/index.js` 移出清单第一项 → `client-map` 报 `index.js must be the first entry`；恢复后均通过。
- 未验证：真实 DSH 宿主页面 / 浏览器点击走查（`client-chunk-smoke` / `boot-smoke` 因缺 `DSH_CORE_ROOT` SKIP）；未触发远端 GitHub Actions；未在真实 SSH 主机上执行新构建产物。

---

## review-v0.4.6 第 4.3/4.4 与 5.3/5.4 项补充（2026-12-23）

按用户选择实施第 5 节第 3、4 项与第 4 节第 3、4 项；第 5.2 项（`tools.js` / `engine.js` 职责拆分）用户明确不做，不列入待办。无独立任务书。

- **边界单测（第 4.3）**：`tests/core/protocol-smoke.mjs` 补 `/../..`、`/a/./b/../`、`//` 归一化；`tests/support/unfold-vectors.mjs` 补 `ssh://a/x/ssh://` 返回原串；新增 `tests/core/shared-smoke.mjs`（`shellQuote` 经 `sh -c "printf '%s' …"` 往返单引号 / 换行 / `$()` / 反引号，无 POSIX shell 时 SKIP 并说明原因；`escapeRegExp` / `positive` 静态断言）；`tests/hosts/ssh-config-smoke.mjs` 补 `Match all` 后条目归属、`Host a !a` 全否定（`src/hosts/ssh-config.js` 的 `isExact` 尊重否定）与 `patternMatches` 对 `a.b` / `web[1]` / `a+b` 的元字符转义回归。
- **allowLan 缓存（第 4.4）**：`src/routes/kit.js` 的 `localInterfaceAddresses` 以 `SERVER_HOST_TTL_MS = 30_000` 缓存非内部接口地址，TTL 内复用；时钟回拨（`now < sampledAt`）不信任旧样本而刷新；`tests/routes/routes-smoke.mjs` 打桩 `os.networkInterfaces` 与 `Date.now` 断言 TTL 内复用、末毫秒复用、过期刷新。
- **`fsCodeOf` 错误码优先（第 5.3）**：`src/fs/remote-fs.js` 新增 `FS_CODE_BY_CODE`（2 / 3、ENOENT / ENOTDIR / EACCES / EPERM / EROFS）并命名导出 `fsCodeOf`；消息正则只作未识别 code 时的末级回退；`tests/fs/remote-fs-smoke.mjs` 新增 17 条表驱动断言（含中文消息配数字码 2 / 3）。
- **TOFU 首连人工确认（第 5.4）**：`src/engine/engine-helpers.js` 新增 `hostKeyUnpinnedError`（`fatal`、`kind: 'hostkey'`、`code: 'hostKeyUnpinned'`、`unpinned: { alias, presented }`）；`src/engine/engine.js` 的 `#makeHostKeyVerifier` / `#makeProbeHostKeyVerifier` 对未记录 key 只置 `state.unpinned`、写 `unpinnedHostKeys` 与 `degraded` 诊断并返回 false，不再自动写 `knownHosts`；`#dial` 在 mismatch 前处理 unpinned，jump 链带该跳 alias；新增 `SshWorkspaceEngine.trustHostKey(alias, { keyType, fingerprint })`（校验格式、尽量带 resolve 的 host/port、写 `store.rememberHostKey` 并清 unpinned，不拨号）。路由新增 `POST /api/dsh-ssh-workspace/hosts/trust-key`（`ROUTES.hostTrustKey`），校验后调用 `trustHostKey` 并 `engine.forget(alias)`；`src/routes/kit.js` 新增 `hostKeyUnpinnedFields`，`/ls`、`/test` 两分支、`/mount` 的错误体同时展开 unpinned 字段。客户端 `src/client/kernel/index.js` 解析 `hostKeyUnpinned`、新增 `unpinnedOf` / `trustHostKeyFor` / `HostKeyFirstTrustCard`（先 arm 再确认、换载荷复位），经 `src/client/entry/bindings.js` 等发布桩导出，接入 dialogs（test / save / load / mount）、add-workspace（load / create）、panel host-card 的测试失败面，确认后重放原操作；中英文 `hostkey.firstTrust*` / `trusting` 文案写入 `src/client/locale/index.js`。

验证：

- `npm run build` 成功（76 宿主模块、2 raw、18 client part、编辑器引擎）；`npm run check` 全绿：lint（293 模块）、`check:lib`（97 产物）、`check:docs`（doc-numbers 更新为 106 suites / 45 routes）、`check:client-map`、`npm test`（106 套件：96 passed / 3 partial / 7 skipped / 0 failed）、`npm pack --dry-run`。
- 受影响套件：`remote-fs` 105、`host-intent` 45、`hostkey-recovery` 131（含路由段时）、`jump-tunnels` 82、`fake-transport` 60、`connection-lifecycle` 46、`routes` 392 及 `client-shape` 等均通过。
- 反向验证：新增 `scripts/reverse/reverse-verify-hostkey-first-trust.mjs`，两条变异（verifier 恢复首连自动 pin；`trustHostKey` 不再写指纹）均让 `host-intent` / `hostkey-recovery` 变红（2 failed），还原后字节一致并通过。
- 未验证：真实 SSH 主机上的非英文 locale 错误码路径与首连确认流程（均为桩 / 假服务器级断言）；真实 DSH 浏览器页面的卡片点击走查；`client-chunk-smoke` 因当前环境缺 `@deepseek-ai/dsh-client-modules` 仍 SKIP。

---

## review-v0.4.6 第 7 节测试建议补齐（2026-12-24）

按 v0.4.6 审查报告（已处理完毕并删除）第 7 节补齐遗留测试；未新增套件，未改源码行为。

- **protocol**：`tests/core/protocol-smoke.mjs` 新增 `normalizeRemotePath` 定种 240 条拼写的幂等、残段（无 `//` / 点段 / `..`）与 `ssh://` 展开属性断言，并补 `isDetachedTarget` 19 行嵌套矩阵。
- **ssh-config**：`tests/hosts/ssh-config-smoke.mjs` 新增 `[9]` 表驱动块：多值空白分隔、逗号速记含否定（正向 / 负向 / `originalhost`）、5 组 `exec` REFUSED 组合；钉住 `Host a,b` 为单个空白分隔模式（不拆逗号）。
- **reconnect**：`tests/engine/reconnect-smoke.mjs` 新增 jitter 上下界（jitter 0 / 0.2 / 1 × random 0 / 0.5 / 0.999 × attempt 1–10）、ceiling 保持与 `maxDelayMs < baseDelayMs` 修正（构造器抬到 `baseDelayMs`）。
- **readJsonBody**：`tests/engine/connection-lifecycle-smoke.mjs` 新增恰好 4 MiB 合法 JSON 接受与三组 `Content-Length` 用例（短报不绕过上限、长报不提前拒绝、实际短于声明按实际字节解析）；实现只按实际字节计数，不读取 `Content-Length`。
- **appendCapped**：`tests/engine/exec-stream-smoke.mjs` 经已导出的 `runRemoteCommand` 以 2 MiB 上限输出 3 字节字符：截断落在字符中间时输出完整前缀 + `U+FFFD` + `…[output truncated]`（`StringDecoder.end()` 把残片冲成替换字符，非静默丢弃），另对齐字符边界验证无替换字符。与任务书“不含 `U+FFFD`”的预期不同，按源码实际行为钉住。
- **传输中途死亡**：`tests/engine/exec-stream-smoke.mjs` 新增 `[9]`：命令产生部分输出后通道无 exit 关闭 → `outcome: 'unknown'`、审计 `outcomeUnknown: true`、诊断 `disconnect`；SFTP 写路径的 `markOutcomeUnknown` 由 `connection-lifecycle-smoke` / `replay-smoke` 既有断言覆盖。
- **store 权限**：`tests/hosts/store-secrets-smoke.mjs` 新增 store 文件 create / update / rename / delete 后 0600 与 key 文件复查（仅 `process.platform !== 'win32'` 断言，与既有 key 文件检查相同的平台感知跳过）。
- **文档**：原 `docs/FX/review-v0.4.6.md`（已处理完毕并删除）第 7 节各条标注状态与落点、第 8 节写入 2026-12-24 用户答复（场景权重：分发给不可信网络用户；宿主版本策略：不变）；`CHANGELOG.md` `[未发布]` 测试节补一条。

验证：6 个受影响套件单独通过（`protocol` 76、`ssh-config` 202、`reconnect` 76、`connection-lifecycle` 51、`exec-stream` 36、`store-secrets` 81）；`npm run check` 全绿：lint（294 模块）、`check:lib`（97 产物）、`check:docs`、`check:client-map`、`npm test`（106 套件：96 passed / 3 partial / 7 skipped / 0 failed）、`npm pack --dry-run`（107 个文件）。

---

## FX/13 远端打开延迟优化（阶段一，2026-12-28）

按 `docs/FX/13-remote-open-latency-prompt.md` 仅实施阶段一；阶段二（传输 lane、缩略图、连接参数表、指纹拆细等）待用户确认后独立实施。

- **元数据短 TTL 与共享**：新增 `src/fs/metadata-cache.js`（TTL 1.5 秒、上限 1024 条、同 key 在飞 Promise 共享、失败不缓存、`drop`/`clear` 显式失效）。`src/fs/remote-fs.js` 的 `stat` / `lstat` / `readdir` 读路径统一经它缓存；非符号链接的 `lstat` 成功结果只向 `stat` 回填同一份原始 `attrs`，`stat` 不反向回填 `lstat`，符号链接（目录 / 文件 / 坏链接）保持各自 key，避免跟随与不跟随语义互相污染。写删、watch 变化、mount/unmount 均主动失效；写前版本校验、围栏裁决与 watch 轮询仍不吃元数据缓存。
- **`streamText` 与纯快照读取**：`streamText` 复用元数据缓存确认类型与大小，按已知大小封顶并在短读时结束，消除已知大小文件末尾的 0 字节 EOF 读；仍逐 256 KiB 读取、增量严格 UTF-8 解码、首 8 KiB 做 NUL 抽样。新增可选 `knownSize` 参数的 `#readWhole(parts, knownSize)`，`readText` / `readBytes` 传入 `stats.size` 避免多读一块；写冲突基线 `#readTextOrNull` / `#readTextForEdit` 继续全量读取，不按缓存大小截断。`src/fs/remote-fs.js` 2042 → 2040 行（净不增长）。
- **首页窗口并发读**：`src/fs/workspace-files.js` 抽出 `createPageCutter`，`service.read` 在 `offset === 1` 且 `size <= maxBytes` 时改走 `readByteRange`（256 KiB × 4 窗口并发）一次取全，再与分页流共用同一套行切、严格 UTF-8 解码与 NUL 规则；其余分页继续走 `streamText`。CRLF、LF、末行无换行、空文件、单行 too-large、非 UTF-8 与 NUL 的语义保持。
- **读围栏独立快路径**：新增 `src/fs/read-fence-cache.js`（读围栏 1.5 秒成功缓存、单飞 Promise、root `realpath` 30 秒成功缓存、拒绝与失败不缓存、容量上限 256，按 alias 清理）。`src/fs/remote-fs.js` 的 `assertFencedRealpath` 对读路径先做已存在目标的单次 `realpath`（含根校验），不存在才回落祖先遍历；写路径、`invalidateRemote`、mount/unmount 会清理读围栏与 root 缓存。`src/routes/text.js` 的 `probe=1` 与正文读取经 `cachedReadFence` 共用一次裁决，不引入 engine 模块依赖。
- **未采用**：向 `transfer` lane 借 SFTP 通道作为读 lane（会与传输任务共享限额，且无真机对比，保留为未来控制项）；watch 轮询回填元数据缓存（存在覆盖新值的顺序风险，未做）；阶段二全部内容。
- **测试**：新增 `tests/fs/open-latency-smoke.mjs`（34 项，已登记 `tests/run.mjs` 与 `tests/support/suite-files.mjs`，需 `DSH_CORE_ROOT`）：目录 list 冷展开 ≤2 次元数据/列目录请求且 TTL 内重展开 0 次 `stat`/`lstat`/`readdir`、`locateRemoteFile` ≤1 次且紧随 `streamText` 0 次额外元数据与无末尾空读、10 KiB `readBytes` 仅 1 个 READ、2 MiB 首页 READ 批次 ≤3 轮（实际 2）、并发 probe/正文共享读围栏、越界符号链接拒绝、符号链接三样本 stat/lstat 缓存隔离、写基线不截断、首页与流式分页语义等价及 UTF-8/NUL/too-large 回归。调整 `tests/fs/workspace-files-bridge-smoke.mjs` 的两处旧测试参数（`{ offset: 2, limit: 1 }`）以继续走流式路径。
- **反向验证**：新增 `scripts/reverse/reverse-verify-read-fence.mjs`，三条变异（删越界拒绝、符号链接污染 stat 缓存、`invalidateRemote` 不再清读围栏）分别使 `open-latency` 变红（2 / 3 / 1 项失败），还原后 34 项全绿；脚本输出 `restored: suite green again`。
- **验证**：`npm run build` 成功（83 host module(s)、2 raw client script(s)、18 client part(s) 与编辑器引擎）；`npm run check` 全绿：lint（322 模块）、`check:lib`（104 产物）、`check:docs`（doc-numbers 114 suites / 48 routes）、`check:client-map`、`npm test`（114 套件：101 passed / 6 partial / 7 skipped / 0 failed，partial 均为环境依赖段）、`npm pack --dry-run`（114 个文件）。Windows 上系统 `ssh -G` 的 golden 套件需要把 `TEMP`/`TMP` 指到仅当前用户与系统可写的临时目录，否则默认 Temp 继承的多账户写 ACL 会被 OpenSSH 拒绝；这是环境前置，与本次改动无关。
- **未验证**：真实高延迟 SSH 主机上的端到端打开耗时与真机对比（本机只有假 SFTP 计数替身与单测）；Windows 本机 `local-passthrough-smoke` 的环境子进程接口探测失败（3 项，status=null，与本次改动无关，基线未涉及）；阶段二传输 lane 与缩略图需另案确认。

---

## FX/14 诊断分级三档化（2026-12-28）

按 `docs/FX/14-diagnosis-severity-levels-prompt.md` 实施完成，任务书已按约定删除；P49 的 ERROR / WARN / UNKNOWN 口径与红 / 黄 / 灰 / 绿状态点由后端单一口径产出。

- **后端唯一分级源**：`src/report/report.js` 将 `DIAGNOSIS_VERSION` 升为 2，`STATE` 增 `error`，`Diagnosis` 增必填 `error: number`，聚合优先级 `error > warn > unknown > ok`。`dependency:ssh2` / `peer:*`（`dependencyFailures`）、`seam:*` 接管失败、`host-store` 不可读为 ERROR；`connection`、`reconnect`（仅 `fatal` / `exhausted`）、`forward`、`host-key`、`upstream:<id>` `fixed`、`workspace-ownership`、`host-skipped`、`command` 为 WARN；`version` 与 `upstream` `unprobeable` 为 UNKNOWN。`notes` 语义不变，永不进入 verdict；`renderDiagnosis` 输出 `ERROR/WARN/UNKNOWN` 前缀、`broken — N errors, N need attention, N could not be judged` 等文本 verdict。
- **重连停因进入公开结构**：`src/engine/reconnect.js` 在 `phase = 'gave-up'` 时写 `stopReason`（`fatal` / `exhausted` / `unwanted`），`#publicEntry` 透传；`/status` 的 `reconnecting` 与 `ssh_workspace_status` 输出按需带该字段；`diagnose()` 只在 `fatal` / `exhausted` 时产出 WARN，`unwanted` 与缺失 `stopReason` 的旧记录不产出 finding。来源是引擎真实分支，不靠 `lastError` 文本猜测。
- **启动期依赖兜底**：`src/index.js` 在 `apply()` 开头经 `probeDependencyFailures()` 检查 `ssh2`（dependency）与 `@deepseek-ai/dsh-fs`、`dsh-tools`、`cordis`、`dsh`（peer），失败写入 `engine.dependencyFailures` 并输出日志；`src/routes/routes.js` 的 `diagnosisInput` 将其合入 `/status` 与报告。探测按包存在性判断（`requirePeer(..., { presence: true })`）：包存在但根入口不在 `exports`（实机 `@deepseek-ai/dsh@0.4.0-rc.1` 仅导出 `./profile-boot`、`./lib/*`、`./package.json`，根 require 报 `ERR_PACKAGE_PATH_NOT_EXPORTED`）视为存在，不再误报 `peer:@deepseek-ai/dsh` ERROR；`tests/peer-stubs.mjs` 的 dsh 替身同步采用受限 exports，`tests/core/peers-smoke.mjs` 增 3 项回归断言（22 项）。`src/engine/engine.js`、`src/engine/engine-helpers.js`、`src/surface/tools.js` 改为懒加载 `ssh2` / `dsh-tools`，`src/core/fs-peer.js` 为 `@deepseek-ai/dsh-fs` 提供 `FsError` / `FsTargetKey` / `FsVersion` 兜底；`@deepseek-ai/dsh` 仅作激活探测。`src/fs/remote-fs.js` / `remote-watch.js` 改走 `fs-peer.js`，所以缺 peer 时模块仍可加载，`/status` 与状态工具仍能返回 ERROR 诊断。
- **schema 与客户端统一**：`src/surface/status.js` 与 `ssh_workspace_status` 输出补 `diagnosis.error`、三档 finding `state` 与 `reconnecting.stopReason`。删除 `src/client/panel/helpers.js` 的 `findingLevelOf`，改由 `findingSeverityOf` 直接读取服务端 `finding.state`（缺失回落 warn）；`sortFindingsForDisplay` 与 `DiagnosisSummary` 按 ERROR → WARN → UNKNOWN 排序计数，`dotTone` 映射 `error→err`、`warn→warn`、`ok→ok`、其余 `off`。`src/client/dialogs/index.js` 的 `ReportDialog` 删除 `levelOf`，筛选支持全部 / 错误 / 警告 / 未知，行色调区分 `ERROR` / `verdict: broken` / `verdict: needs attention`；`src/client/locale/index.js` 与 `src/client/styles/editors.css.js` 补未知徽章/筛选/样式；`host-key` 与 `NOT PINNED` 文案改为指向远程工作区面板的「待确认指纹」。
- **可选子项未做**：不拆分 `ssh-config` finding；`~/.ssh/config` 读取失败仍由现有 `host-store` / `host-skipped` 覆盖，不制造第二处误标。
- **测试**：`tests/core/diagnosis-smoke.mjs` 增加表驱动 16 类 family、`unwanted` / 旧记录不报、`host-key` + `seam` 组合、文本 verdict 与计数断言（113 项）；`tests/engine/reconnect-smoke.mjs` 断言三种 `stopReason`（93 项）；`tests/client/client-shape-smoke.mjs` 断言四色点、三档筛选/计数、无 `findingLevelOf`（486 项）；新增 `tests/core/dependency-failure-smoke.mjs`（8 项：无任何 peer 的临时源码树仍能激活、注册并调用 `/status` 路由与状态工具，列出 `dependency:ssh2` 与四个 `peer:*` ERROR 并打日志）。
- **反向验证**：新增 `scripts/reverse/reverse-verify-diagnosis-severity.mjs`，5 条变异均使对应套件变红并自动还原：reconnect 忽略 `stopReason`、seam 降回 WARN、依赖降回 WARN、`host-key` 升为 ERROR、面板把 ERROR 涂成黄色；还原后 diagnosis / dependency-failure / client-shape 全绿。
- **验证**：`npm run build` 成功（84 host module(s)、2 raw、18 client part 与编辑器引擎）；定向测试通过（reconnect 93、diagnosis 113、client-shape 486、dependency-failure 8、peers 22）。全量 `npm run check` 通过：lint / check:lib / check:docs / check:client-map 均通过，测试 115 套件中 102 通过、6 部分通过、7 跳过、0 失败，`npm pack --dry-run` 成功（包 786.2 kB / 解包 2.7 MB / 115 文件）。说明：Windows 本机默认会话 TEMP 目录会被 OpenSSH 判为 UNKNOWN 所有权，导致 `ssh-config-golden-smoke` 的 Include 夹具报 `Bad owner or permissions`；把 `TEMP` / `TMP` 指向 ACL 正常的目录（本次为 `C:\Users\PREDATOR\.dsh\tmp-for-ssh`）后该套件通过，这是环境问题，与本次代码无关。
- **未验证**：真实 DSH 宿主进程中 `ssh2` 或 DSH peer 真缺失时的 `/status` 端到端（当前用临时无 node_modules 源码树 + 最小宿主替身验证）；真实浏览器点击状态点与三档筛选的视觉走查；旧的 `diagnosisVersion: 1` 外部消费者读取新报告（只保证文本与字段可读，不承诺旧面板显示错误档）；`@deepseek-ai/dsh` 在真实打包宿主里的解析路径需实机激活一次再确认。
