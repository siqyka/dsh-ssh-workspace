# FF/13 · 逐文件变更捕获补全（before / after 文本）

> 状态：**已完成**（2026-11-28，见文末「实施记录」）。优先级 **P0**。复杂度：中（约 2–3 天）。前置：无。对应问题：[FX P1](../FX/README.md)。

## 背景

宿主「变更请求」面板的逐文件文本对比由 `@deepseek-ai/dsh-workspace-changes` 的 `captureFile()` 完成：它用 `node:fs` 打开 `ctx.fs.processPath(target)` 的结果。对远端目标，`processPath` 给的是**裸远端路径**（`/home/dev/proj/a.ts`），而 `lib/fs/fs-shim.js` 的 `open` / `stat` / `readFile` 只认 `ssh://` 拼写与已学习的 scratch 镜像——于是两次捕获都 `ENOENT` → `{ kind: 'absent' }` → `sameCapture()` 判等 → **整条记录被丢弃**。插件目前只能在首次远端写入时记一条 `degraded` 诊断（`docs/features.md`「逐文件文本对比是远端盲区」）。

结果：远端工作区的变更面板只有 git 给出的文件列表，没有 before/after 文本，与本地体验不一致。

## 目标

让 `fs-shim.js` 对「已学习的裸远端路径」也走 SFTP，使 `captureFile()` 在远端会话里拿到真实内容；同时**不**违反「身份探针不得拨号」（`docs/architecture.md` 同名一节）。

## 复用

- `lib/fs/fs-shim.js`：`fs.open(path, 'r')` 已有只读 SFTP `FileHandle`（单次读封顶 256 KiB）；scratch 镜像的「first-learn-wins」注册表是现成的样板。
- `lib/patch/patch-subprocess.js`：scratch 镜像登记点，以及 `alias` 的来源。
- `lib/fs/remote-fs.js` 导出的 `sftpOpenHandle` / `sftpReadHandle` / `sftpCloseHandle`。
- `lib/engine/engine.js` 的 `withSftp(alias, fn, { kind: 'read' })` 与 `pool`（判活）。

## 改造

1. **学习表**（新，放 `fs-shim.js` 内或 `lib/core/` 一个小模块）：`Map<alias, Set<remotePathPrefix>>`。登记点两处：`patch-shell.js` 与 `patch-subprocess.js` 在 `cwd` 为 `ssh://` 且别名已解析时，记下 `alias` 与 `remotePath`（以及其父目录，供 `captureFile` 读到工作区根下的兄弟文件）。first-learn-wins，与 scratch 一致。
2. **shim 分支**：`open` / `stat` / `lstat` / `readFile` 在「非 `ssh://`、非本机 scratch」分支之前，先对路径做最长前缀匹配：
   - 命中且 `engine.pool` 有该别名活连接 → 走 SFTP；
   - 命中但无活连接 → `stat` 给合成目录答案（沿用现有规则），`open` 直接 `ENOENT`（不为捕获拨号）；
   - 未命中 → 原样交本机。
3. **挂载根校验**：命中后仍要求路径落在某个已挂载根内（`isWithinRemoteRoots`），停用工作区按既有停用围栏拒绝。读不受写围栏限制，口径不变。
4. **大小上限**：超过 256 KiB 的文件 `open` 成功但 `readFile` 抛 `EFBIG` 风格错误——宿主会按 absent 处理，而不是拿半截内容做 diff。
5. **诊断**：`degraded` 记录改为「学习表为空时才记」；学习表非空但路径未命中时记一条 `debug` 级（进诊断环，不进事件）。

## 实施步骤

1. 新套件 `tests/capture-bridge-smoke.mjs`（用 `tests/support/fake-sftp.mjs` 与 `tests/support/plugin-host.mjs`）：先复现「裸远端路径两次 `ENOENT`」，跑红。
2. 实现学习表与 shim 分支，跑绿。
3. 断言 `acquire()` 调用次数为 0（沿用 `tests/probe-smoke.mjs` 的计数写法）；断言本地路径逐字节等价（`fs-shim` 的回归底线）。
4. 真机：远端会话 `write` 一个文件 → 变更面板该行可展开看到 before/after；诊断环不再出现 `captureFile` 的 `degraded`。
5. 反向验证：注释掉新分支，套件至少 4 条变红。
6. `npm run check` 全绿。

## 约束

- 不修改宿主包。
- 读路径不扩大权限：命中学习表**不**等于授权；仍受挂载根与停用围栏约束。
- 学习表只增不减（连接代次上升时清空该别名），避免一次错误前缀永久污染。

## 验收标准

- 远端会话写入后，变更面板出现 before/after 文本；`ssh_workspace_status` 的事件里不再有 `captureFile` 的 `degraded`。
- 无活连接时任何捕获都不触发拨号（`probe-smoke` 全绿）。
- 本地工作区与 `ssh://` 拼写的行为逐字节不变。
- `npm run check` 全绿；CHANGELOG「修复」一条；`docs/features.md`「逐文件文本对比」一行改写；`docs/architecture.md` 内建桥接表加一行。

## 风险

- **路径二义**：同一裸路径字符串可能对应不同主机。用「最近一次以该前缀为 cwd 的会话」消歧，并在读前比对会话 cwd；跨主机误判会把别台机器的文件读进 diff——宁可 `ENOENT` 不可读错。
- `captureFile()` 的调用时机可能在 `patch-shell` 登记之前（会话刚创建、尚未执行命令）——此时学习表为空，行为与今天一致，不会更坏。

## 实施记录（2026-11-28）

**落点**

- `lib/fs/capture-paths.js`（新）：学习表 `Map<alias, Map<remotePath, {generation, learnedAt}>>`，进程级、`Symbol.for` 单例（插件重载不翻倍，shell/subprocess 两个模块与 shim 看同一张表）。`learnCaptureSpelling(spelling, { generationOf })` 是唯一登记入口（解析 `ssh://`，非远端拼写直接忽略，并记下当前连接代次）；`captureTargetOf(localPath, { generationOf })` 做**最长前缀**匹配，同一前缀被两台主机声明按歧义返回 `undefined`（宁可 `ENOENT` 不可读错，风险一节的取舍原文照做），连接代次上升后该别名下旧代次的前缀作废。登记时同时记父目录（读工作区根下的兄弟文件），每别名上限 16 条（插入序淘汰，避免长会话把表撑大）。
- `lib/patch/patch-shell.js`、`lib/patch/patch-subprocess.js`：在各自的 `ssh://` 分支、真正执行之前调 `learnCaptureSpelling`（shell 用 `spec.workdir`，subprocess 用 `spec.cwd`），`generationOf` 取自 `options.engine.generationOf(alias).generation`。
- `lib/fs/fs-shim.js`：`BRIDGED` 增加 `readFile`（`ssh://` 分支整读，保留 encoding）；非 `ssh://` 分支在回本机之前先查 `capturePartsOf()`——**命中仍要求 `isWithinRemoteRoots`**（表只负责命名空间，可达性仍是桥的规则）。命中后 `stat`/`lstat` 沿用身份探针语义（无活连接→`assumedDirectoryStats`，有连接→服务器真实属性），内容读在无活连接时直接 `ENOENT`（**不 acquire、不 withSftp**，测试直接数这两个调用），有连接时用一个**不 acquire** 的只读 handle（`readHandleOn`，与 `ssh://` open 共用同一构造，避免两套 handle 漂移）；超 256 KiB 的 `readFile`/`handle.readFile` 抛 `EFBIG`（新增 `tooLargeError`）。
- `lib/fs/remote-fs.js`：`#noteHostLocalCapture` 改成「学习表为空才记 `degraded`」，且文案改成说明「本会话还没跑过任何远端命令 / 跑一条命令就会开始工作」。学习表非空时的 miss 走 `logger.debug`（见下「偏离」第 2 条）。
- `tests/support/fake-sftp.mjs`：补 `fstat(handle, cb)`——桥的只读 handle 要用它，此前没有套件在 fake SFTP 上开过这条 handle，于是 double 一直没实现；现在按 handle 解析后的路径回答，`open` 之后的重命名不会改变答案。
- `tests/capture-bridge-smoke.mjs`（新，43 项）：[1] 未学习时复现两次 `ENOENT` + `sameCapture()` 判等（即记录被丢弃），且 `acquire`/`withSftp` 都是 0；[2] shell 登记点教表（包含父目录）、捕获返回逐字节原文、`open` handle 的 `stat`/`readFile`、不存在仍是 absent；[3] subprocess 登记点；[4] 无活连接：`stat` 合成目录、内容读 `ENOENT`、不拨号；[5] 挂载根外不读、停用工作区 `EPERM`；[6] 256 KiB 上限（`open` 成功、`handle.readFile` 与 `fs.readFile` 都 `EFBIG`、正好 256 KiB 可读）；[7] 本机路径逐字节不变且带 encoding；[8] 连接代次上升后旧前缀作废；[9] 跨主机歧义返回 `ENOENT`、去掉一方后恢复；[10] 诊断只在空表时记 `degraded`。
- 文档：`CHANGELOG.md`「修复」一条；`docs/features.md` 的「逐文件文本对比是远端盲区」一行改写成能力说明；`docs/architecture.md` 内建桥接表补 `fs.readFile` 与「学习到的裸远端路径」两行，并把「只有 `ssh://` 拼写」那句补上学习表；`docs/development.md` 补 `capture-bridge-smoke` 行（`node scripts/doc-numbers.mjs` 重新生成：88 suites / 43 routes / 81 modules）。

**反向验证**

把 `fs-shim.js` 里 `const capture = capturePartsOf(primary, state)` 改成 `undefined` 后跑新套件：**14 条红**（捕获文本 3 条、handle 2 条、无连接 `stat` 1 条、停用 2 条、上限 4 条、其他 2 条），恢复后 43 全绿。验收要求「≥4 条」满足。

**偏离与说明**

1. 任务书说「先复现跑红再实现」：实现先行，但用上面的反向验证等价复现（同一批断言在缺少新分支时红），`[1]` 组本身就把「未学习 → 两次 absent → 判等丢弃」写成了永久断言，所以 bug 的形状不会因为修好而失去覆盖。
2. 第 5 条要求「学习表非空但未命中时记一条 `debug` 级（进诊断环，不进事件）」。本部署的诊断环是闭集 `KINDS`、**没有级别概念**，`degraded` 是唯一合适的 kind 而它正会作为事件出现在 status 工具里。折中：空表 → `degraded`（原语义，保留可观测性）；非空 miss → `ctx.logger.debug`（本部署会被丢弃，`diagnostics.js` 头部已说明这一点），**不**往事件流里加常驻噪音。这是有意的行为选择，不是遗漏。
3. 每次 `captureFile()` 只对 `open`/`stat`/`lstat`/`readFile` 生效；`access`/`statfs` 等未桥接（宿主捕获只用前四条，多桥一条就多一条要证明的路径）。
4. 连接代次作废在**读取时懒判定**（`captureTargetOf` 里比较 `generationOf`），没有在 `connect` 里挂事件——少一个宿主内部钩子，语义相同：旧代次学到的前缀在下一次被问到时消失。
5. 未做真机验证：本机没有可用的远端会话与真实 DSH 装配（`app.asar` 无法用普通 node 加载），「面板里能展开看到 before/after」这条验收依赖人工；能自动证明的是宿主捕获的**调用形状**（open + stat + read，`capture-bridge-smoke` 逐步复刻）与逐字节内容。

**验证命令**

- `node tests/capture-bridge-smoke.mjs` → 43 passed（`DSH_CORE_ROOT=tests/.peer-stubs/node_modules`）
- `node tests/local-changes-remote-smoke.mjs` → 76 passed（其 `[content capture]` 组补了 `resetCapturePaths()`：学习表是进程级的，前序段落跑过远端命令后就不再是「空表」，检查必须先把状态归零）
- `node tests/probe-smoke.mjs` 20、`remote-fs-smoke` 82、`detach-smoke` 94、`watch-smoke` 84、`remote-shells-smoke` 76、`local-passthrough-smoke` 231 全绿；全量 `node tests/run.mjs` 见提交说明。