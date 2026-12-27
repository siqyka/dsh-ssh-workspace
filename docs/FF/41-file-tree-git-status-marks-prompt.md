# FF/41 · 文件树 Git 状态标记（File-tree Git Status Marks）

> 状态：任务书（2026-12-27 编写，已排期、待实施；用户按截图要求文件树行右侧显示 `M` 这类标记，并指定「写方案放FF」）。复杂度：中。
> 来源：用户截图请求（文件树 `.gitignore` / `AGENTS.md` / `LICENSE` / `README.md` 等行右侧的蓝色 `M` 徽标，红框标出右侧徽标区域）。
> 关系：只读展示，不是 FF/14 判定的「远端 Git 操作闭环」（提交 / 暂存 / 丢弃等写操作），不重开 FF/14；不修改 DSH 源码。
> 前置：验收需要本机 git 仓库（如本仓库 `F:\GitHub\dsh-ssh-workspace`）与一台可用的 `ssh://` 主机（主机有 git 且工作区位于仓库内）；缺真机时相关项标「未验证」，不得用替身结果冒充完成。

## 背景

- DSH 原生文件树（宿主 `@deepseek-ai/dsh-client-ui-sidebar-files`）逐行渲染 `<li data-files-entry="directory|file" data-files-path=...>`，行内为 `div.row`（`button.action` 与 `div.accessory`），不显示 Git 状态。截图期望在每个文件行右侧显示单字母状态徽标。
- 宿主没有可直接填的槽：`FileTree.tsx` 声明了 Factory `'sidebar.files.tree'` 的 local slot `accessory`，但 `FileNavigator.tsx:198/205` 调用 `renderFactorySlot('sidebar.files.tree', ...)` 时没有传 `slots`，`useFactorySlot('accessory', EmptyAccessory)` 恒为空，插件不能通过 slot 注册，只能做 DOM 装饰。
- 宿主 `workspaceChanges` 服务只记录每轮对话改动过的文件与 diff，不是 Git 工作区状态，不能作为数据源。
- 插件已有两段可直接复用的底盘：
  - 读取：`src/engine/git-history.js` 已有 `resolveSessionCwd` / `classifyCwd` / `classifyGitFailure`，`src/routes/entries.js:1074` 的 git-history 路由按 `session` 从宿主 Session 记录取 cwd、用 `ctx.subprocess.spawn` 跑固定 argv 的只读 git；`src/patch/patch-subprocess.js` 已按 cwd 把 spawn 分流到本机或 SSH，**本地与远端共用同一套读取通道**。
  - 装饰：`src/client/marks/index.js`（`client.marks.js` boot chunk）已经用 MutationObserver 遍历 `TREE_ROW_SELECTOR`（`[data-files-entry][data-files-path]`）并在行上安全插入自有节点（不删不改 React 节点）；`src/client/kernel/selectors.js` 有 `TREE_ROW_SELECTOR` / `OS_TREE_SELECTOR`，`src/client/kernel/os-drop.js:785/792` 有 `treeRootOfContainer` / `treeSessionOfContainer`，`src/client/entry/file-panel-actions.js` 多处读 `data-files-path` / `treeRootOf`。

## 目标

1. 在 DSH 原生文件树（文件面板右侧栏）的**文件行**右侧显示单字母 Git 状态徽标（`M` 修改、`A` 新增、`D` 删除、`R` 重命名、`U` 未跟踪、`!` 冲突），悬停显示本地化中文提示；**本地工作区与 `ssh://` 挂载工作区用同一套实现与同一套轮询逻辑**，不是两套数据源。
2. 读取只读：走插件已有的 `ctx.subprocess.spawn` 通道（本机 / SSH 分流已在 `patch-subprocess.js`），固定 argv、环境变量硬化、超时与输出上限齐全；失败（非仓库 / 未装 git / 超时 / 输出过大）静默不显示徽标，不留错误弹窗、不影响文件树操作。
3. 性能可控：只在文件树可见且页面可见时刷新（定时 + 聚焦 + 文件树结构变化去抖），同一根的并发请求在服务端合并；大仓库/未跟踪目录爆炸时按输出与条目上限截断并标记 `truncated`。
4. 首期验收边界：单字母徽标 + 提示 + 刷新；不做目录聚合、不做任何 Git 写操作。

## 关键设计决策

1. **只读 git status，不新建读取通道。** 新模块 `src/engine/git-status.js` 与 `git-history.js` 同层，复用其导出的 `resolveSessionCwd`、`classifyCwd`、`classifyGitFailure`（必要时在 `git-history.js` 补充导出，不复制一份）；路由用 `ctx.subprocess.spawn`、`sessions` / `workingDirectory` / `sessionQuery` 懒取，沿用 git-history 的 env 硬化（`GIT_CONFIG_COUNT=0`、`GIT_TERMINAL_PROMPT=0`、`GIT_OPTIONAL_LOCKS=0`、`LC_ALL=C`、`LANGUAGE=C`）与 `AbortSignal.timeout` / `graceMs`。固定 argv 只含 `status` 与只读选项，不含 `add` / `commit` / `checkout` / `reset` 等任何写动词。`routes/` 不 import `engine/engine.js`。
2. **一条命令拿状态：`git status --porcelain=v1 -z --untracked-files=normal --relative`。** 以文件树根为 cwd 执行，`--relative` 让输出路径相对树根并裁掉树根之上的仓库内容，省掉第二次 `rev-parse --show-toplevel` 往返（实现时须实测：树根是仓库根、树根是仓库子目录、树根不在任何仓库、重命名两端都在树根内/外、中文与空格路径六种情形）。`-z` 解析器是纯函数：每条记录以两字符 `XY` 开头，重命名/复制记录（X 或 Y 为 `R`/`C`）后面跟一条独立的旧路径记录；解析必须消费掉旧路径，不能把它当成下一条状态。
3. **状态映射固定一张表，冲突优先。** 未合并（`DD`/`AA`/`UU`/`AU`/`UA`/`DU`/`UD`）→ `!`；`??` → `U`；其余取第二列（工作区）非空格者，否则取第一列（暂存区）：`M`→`M`、`A`→`A`、`D`→`D`、`R`→`R`、`C`→`A`、`T`→`M`。未跟踪目录输出 `?? dir/` 不展开、跳过（不把目录徽标加在文件行上）；树中已不存在的删除文件没有行，自然不显示；阶段删除（`D ` 但文件仍在工作区）映射为 `D`。
4. **路由按 Session 校验根，不接受任意路径。** `GET /api/dsh-ssh-workspace/git-status?session=<sid>&root=<tree root>`（`ROUTES.gitStatus` 加在 `src/routes/routes.js`，路由条目加在 `src/routes/entries.js` 的 git-history 旁）。cwd 由 `resolveSessionCwd` 从 Session 记录取得，`root` 缺省等于 cwd；若带 `root`，必须与该 Session 的工作区根 / 附加目录（宿主现有口径）相等或在其内，用与 `entries.js` 中 `sameWorkspaceRoot` 同口径的比较（远端精确、本机 resolve 后 Windows 大小写不敏感），不匹配返回 400（错误码如 `ROOT_OUTSIDE_SESSION`），**不拿客户端发来的路径直接跑 git**。`root` 属于 `ssh://` 时 `world: 'remote'`，本机绝对路径时 `world: 'local'`，其它（相对路径、非法的 `ssh://` 拼写）400。GET 守卫与其它 GET 路由一致。
5. **响应只带树根相对路径。** `200`：
   - 可用：`{ ok: true, available: true, world, root, at, truncated, entries: [{ path, status }] }`，`path` 是**相对请求树根**的 POSIX 分隔路径（如 `src/a.js`），`root` 为回显校验用；不返回绝对路径、不拼 `ssh://` 前缀，避免与宿主行路径的显示/实际拼写差异纠缠。
   - 不可用：`{ ok: true, available: false, world, root, notRepository?: true, reason?: 'no-git' | 'timeout' | 'output-limit' | 'error' }`，`200` 状态，不报警告弹窗；服务端失败记入诊断环（`src/core/diagnostics.js`），不用 `ctx.logger.debug()`。
   - 上限：stdout `maxBytes` ≈ 1 MiB，条目上限如 5000，超限置 `truncated: true` 并返回已解析部分；本机超时 3 秒、远端超时 10 秒（实现时若远端慢，记为已知边界，不放宽到无限等待）。
6. **客户端扩展既有 `client.marks.js`，不新建 chunk。** 新文件 `src/client/marks/git-status.js`（由 esbuild 随 marks 入口 `src/client/marks/index.js` 打包进 `client.marks.js`），不另起 chunk、不改 `src/client/chunks.js` 的 chunk 表（除非需要新借用名）；在 `marks` 的装饰配合与唤醒逻辑中接入：读文件树容器（`[data-files-state="tree"]`、`data-files-root`、`[data-sidebar-right-session]`）、读行 `data-files-path`、按根请求接口、把徽标插入该行 `button.action` 之后的 `div.accessory`（不存在时追加到行末）、带自有属性 `data-sshwsp-git-mark` 做幂等标记。**宿主节点不删除、不移动、不重排**；找不到树根/会话/行时不显示、不抛错。行路径先经已借用的 `unfoldRemoteSpelling` 归一（实际拼写 vs 显示拼写），再与根拼成相对路径查表：统一 `/`、Windows 本机整串小写比较、远端 `ssh://` 保留大小写；比对失败该行不显示徽标。
7. **刷新触发与节流在前端，服务端只做在飞合并。** 触发：文件树首次出现 / 根或会话切换；窗口 `focus` / `visibilitychange` 回到可见；文件树 DOM 变化（行增删、根切换）去抖 1 秒后置脏并请求；文件树可见且页面可见时每 10 秒一次。同一根请求在飞时不重复发（尾随合并）；同一根两次请求间隔 ≥ 2 秒；隐藏时停止定时器。失败（`available: false` 或 fetch 抛错）清除该根旧徽标并退避 30 秒再试。服务端按 `world + root` 只合并并发在飞请求，不缓存结果（避免保存/上传后 4 秒旧状态），缓存与节流完全在前端。`marks` 自己的装饰修改会触发它自己的 MutationObserver：徽标写入前先比对应有节点与文字，相同则不改 DOM，避免自触发循环；网络请求不得由每次 DOM 变更无限触发（同样靠「2 秒节流 + 在飞合并 + 脏标记」）。
8. **样式与文案。** 徽标样式加到现有客户端样式模块（如 `src/client/styles/foundation.css.js`，不新建样式文件），单字母小号等宽、右对齐、不挤压文件名（`flex: none`、`pointer-events` 允许悬停出 `title`），颜色：`M` 蓝（截图色，取现有语义 token，不写裸色值优先）、`A`/`U` 绿、`D` 红、`R` 琥珀、`!` 红。文案进 `src/client/locale/index.js` 的 zh / en 两张表（`gitMark.M` = 已修改 等），提示用 `title` 属性本地化。
9. **只读边界写在契约上。** 任何 git 写操作（add、commit、discard、checkout、reset、stash）都不在本任务内，遵守 FF/14 的判定；也不改变 `git-history.js` 既有行为（共享 helper 只增不改语义）。

## 复用

- Session 归属与 cwd：`src/engine/git-history.js` 的 `resolveSessionCwd`、`classifyCwd`、`classifyGitFailure`；`src/routes/entries.js` 的 `sameWorkspaceRoot`（约 :303）与守卫、`queryParam`、`writeJson`。
- subprocess 与 SSH 分流：`src/patch/patch-subprocess.js`（已接管 `ctx.subprocess.spawn`，按 cwd 分流本机/SSH）；`git-history.js` 的 spawn 参数形状（`stdio` 上限、`graceMs`、`AbortSignal.timeout`、env 硬化）。
- 路由与客户端常量：`src/routes/routes.js`（`ROUTES.gitHistory` 在 :108 附近）、`src/client/kernel/index.js:46` 附近的 `API` 表。
- 文件树 DOM 与选择器：`src/client/kernel/selectors.js` 的 `TREE_ROW_SELECTOR`、`OS_TREE_SELECTOR`；`src/client/kernel/os-drop.js:785/792` 的 `treeRootOfContainer`、`treeSessionOfContainer`；`src/client/marks/index.js` 的 MutationObserver、`scheduleRemoteMarks`、`installMarkWakeups`、`MARKS_RELEVANT`、`unfoldRemoteSpelling`。
- 客户端 chunk 与校验：`scripts/build/build-client.mjs`（esbuild 按 `src/client/<part>/index.js` 入口）；`src/client/chunks.js`（borrows/after 声明）；`scripts/check/client-map.mjs`。
- 测试替身与宿主一致性：`tests/support/client-source.mjs`、`tests/support/plugin-host.mjs`、`tests/engine/commit-history-smoke.mjs`（假 subprocess / 路由装配样例）、`tests/client/remote-mark-smoke.mjs`（fake DOM 加载真实 marks chunk 的写法）、`scripts/tools/host-parity/probes.mjs`（UI 分组探针与 findings 登记）。

## 改造清单

1. 新建 `src/engine/git-status.js`：`GIT_STATUS_TIMEOUT_MS`（本机 3000 / 远端 10000）、输出与条目上限常量、`gitStatusArgv()`、`parsePorcelainStatus(text)`（纯函数，处理 `-z` 与 rename 旧路径、未合并、未跟踪目录跳过）、`readGitStatus(deps, request)`（校验 session/root 归属、选 cwd 与 world、跑 spawn、映射 `available` / `reason` / `truncated`）；复用 `git-history.js` 的 helper。
2. `src/routes/routes.js` 增加 `ROUTES.gitStatus = '/api/dsh-ssh-workspace/git-status'`；`src/routes/entries.js` 的 git-history 路由旁增加 GET 条目，懒取 `subprocess` / `sessions` / `workingDirectory` / `sessionQuery`，转调 `readGitStatus`，200/400 按上文响应形状写回。
3. 新建 `src/client/marks/git-status.js`：会话/树根的发现与缓存、归一化相对路径查表、徽标节点创建/更新/清理、请求节流与退避、每根状态表；`src/client/marks/index.js` 在 `passRemoteMarks` 与 `installRemoteWorkspaceMarks`（wakeups、定时器、dispose 清理）中接入它；需要新借用名时同步改 `src/client/marks/index.js` 的 `CHUNK.borrows` 与 `src/client/chunks.js` 的 `client.marks.js` 声明（当前已借用 `API`、`fetchJson`、`TREE_ROW_SELECTOR`、`rowReferenceKind`、`unfoldRemoteSpelling`）。
4. 样式加到 `src/client/styles/foundation.css.js`（若那里不适合则选现有样式文件，不新建）；`src/client/locale/index.js` zh / en 加 `gitMark.*` 文案。
5. `scripts/tools/host-parity/probes.mjs` 的 UI 探针增加文件树行结构验证（`data-files-entry`、`data-files-path`、行内按钮之后的 accessory 容器存在），按现有 finding 形状登记；不修改 `scripts/tools/host-parity/seam-contracts.mjs` 的既有分组，除非结构被证明属于接缝。
6. 测试：
   - 新建 `tests/engine/git-status-smoke.mjs`（并加入 `tests/run.mjs` 的 `SUITES` 与 `tests/support/suite-files.mjs` 映射）：解析表（M/A/D/R/C/T/未合并/未跟踪目录跳过/rename 双路径/空格与中文/截断）、`readGitStatus` 参数与归属校验（缺 session、root 不属于 session、root 缺省取 cwd、本地绝对根与 `ssh://` 根两 world 的 argv/env 断言、`available: false` 的 notRepository / no-git / timeout / output-limit 分支、在飞合并）、真实 git 仓库集成（临时目录 + `git init`，覆盖修改/暂存新增/删除/重命名/未跟踪/冲突；git 不可用时该段 SKIP 且写原因，不算通过）。
   - 新建 `tests/client/git-mark-smoke.mjs`（注册同上）：用 fake DOM 载入真实 `client.marks.js`，断言徽标插入到 accessory、幂等去重、缺 accessory 的退化、相对路径/根/显示拼写归一、错误根丢弃、失败清徽标与退避、重复 pass 不无限写 DOM；如能借用现有 client-source 帮助函数则复用，不复制一份。
   - 服务端路由注册与 GET 守卫并入现有路由装配测试（如 `tests/surface/lifecycle-smoke.mjs` 已有 gitHistory 装配断言，按同处扩展或在新 engine 套件里用同一替身装配，不重复造宿主）。
   - 按仓库纪律补 `scripts/reverse/reverse-verify-*.mjs`：本任务不是围栏/模式/写入/路径直通修复，不强制；若实现中放宽了归属校验或允许任意路径，则必须补一份并把「去掉校验」变异跑到变红。
7. 文档与产物：`docs/ui.md`（文件树徽标、字母表、刷新时机、未跟踪目录不展开等已知限制）、`docs/architecture.md`（只读链路：marks chunk → 路由 → `git-status.js` → `subprocess.spawn` 本机/SSH 分流；DOM 装饰原因与宿主不改约束）、`docs/troubleshooting.md`（无徽标：非仓库 / 未装 git / 超时 / 树根不匹配的排查）、`docs/development.md` 套件数与映射由 `npm run doc-numbers` 生成、`CHANGELOG.md` 的 `## [未发布]` 下 `### 新增`（结论 + 边界，不写 FF/41 编号）；若 README / README.en 的能力清单提到文件树能力则同步一句。改完 `npm run build` 与 `npm run build:client`，`touch lib/client/client.js` 使 `?rev=` 变化，再 `npm run check` 全绿。
8. 实施完成后按约定删除本任务书，落点登记进 `docs/FF/README.md` 与 `docs/FF/implemented-notes.md`，并从 `docs/FF/24-open-items.md` 移出。

## 实施步骤

1. 先写 `src/engine/git-status.js` 的纯解析函数与 `gitStatusArgv()`，配单测（不碰宿主）；确认本地仓库与真实 git 输出样本（含 rename、未合并、中文路径）逐条一致。
2. 接 `readGitStatus` 与路由，用假 subprocess 断言本地/远端 cwd、argv、env 与错误分支；再用真实本机仓库跑一次模块级集成。
3. 接客户端 `src/client/marks/git-status.js`，先在本机工作区验证（`F:\GitHub\dsh-ssh-workspace` 当前有未提交改动应显示 `M`，干净文件不显示），再验证 `ssh://` 挂载工作区；确认点击行、展开目录、拖拽、右键菜单与现有可能都不受影响。
4. 加 host-parity UI 探针并登记 finding，补客户端与引擎套件，跑受影响套件与 `npm run check`。
5. 在 DSH 真实界面验收：本地会话文件树、`ssh://` 会话文件树各看一遍（含保存/上传/删除后的徽标刷新、窗口失焦再聚焦刷新）；无真机则把 SSH 项标「未验证」。
6. 更新文档与 CHANGELOG，`npm run doc-numbers`，本地提交（不 push）。

## 约束

- 不改 DSH 源码，不注册第二个服务；仅 DOM 装饰，不删、不移动、不重排宿主 React 节点；装饰失败静默降级（服务端记诊断，客户端不弹错、不阻断文件树点击/展开/拖拽）。
- 路由只读 GET、守卫与其它 GET 一致；cwd 从宿主 Session 记录取，`root` 必须属于该 Session 的工作区且经归一化比较；拒绝非法的 `ssh://` 拼写；不把浏览器传来的任意路径交给 git。
- git 以固定 argv 运行（只含只读 `status`），不乱跑其它子命令，不改变仓库状态：env 硬化与 `GIT_OPTIONAL_LOCKS=0` 必须带上（避免 status 写 index 锁），不使用用户 shell 拼接；不引入新的 npm 运行时依赖。
- 失败不得静默：服务端走 `src/core/diagnostics.js`，不写 `ctx.logger.debug()`；客户端失败清旧徽标并退避；SKIP 写原因，不算通过。
- 本地/远端共用一套读取：不新增 SSH 专用命令包装或第二套解析；`routes/` 不 import `engine/engine.js`；`core/` 零内部 import；依赖方向 lint 保持绿。
- `ssh://` 实际拼写身份不变；显示拼写只用于展示；行路径先 `unfoldRemoteSpelling`；Windows 本机比较大小写不敏感、远端保留大小写。
- 源码注释英文、文档简体中文；新增文件须回答「为什么放不进现有文件」（`git-status.js` 与现有 `git-history.js` 职责不同；`marks/git-status.js` 与工作区 mark 职责不同且随 marks chunk 打包）；文件 ≤1000 行、函数 ≤50 行。
- 本地提交规则：英文类型前缀 + 中文祈使句，一个提交只做一件事，不混文档与代码；未经明确准许不 `git push`、不打 tag、不 publish。

## 验收标准

- 引擎与客户端新套件、受影响的既有套件（`commit-history`、`remote-mark`、`client-chunk`、`client-shape`、`client-deps`、`lifecycle`、`host-parity` 探针等）全绿；`npm run build`、`npm run build:client` 后 `npm run check` 全绿；`check:docs`、`doc-numbers`、`client-map` 通过。
- 数据正确：对 `git status --porcelain=v1 -z --relative` 的真实样本，解析结果与 `git status --short` 人工对照一致（M/A/D/R/U/!、rename 旧路径不误判、未跟踪目录跳过、中文与空格路径正确）；非仓库返回 `available: false, notRepository: true`；未装 git 或超时返回 `available: false` 且诊断环有记录，文件树照常可用。
- 归属安全：带不属于该 Session 的 `root`（含本地其它目录、别台主机 `ssh://`、相对路径、非法拼写）全部 400，且不执行 git；缺 `root` 时用 Session cwd；不新增任何写操作接口。
- 性能与刷新：页面隐藏或文件树不显示时不发请求；同一根并发请求只落一次 spawn；两次请求间隔遵守节流；保存/上传/删除后徽标在合理延迟内更新；失败清除旧徽标并退避。
- 真机/真实界面证据：本机 DSH 会话文件树与真实 `ssh://` 挂载会话文件树各验证一次（截图或命令输出 + 实际语言/版本记录）；缺 SSH 真机则在实施记录明确列未验证项，状态记「部分完成」。
- 文档与 CHANGELOG 同步；实施完成删除本任务书并更新 FF 索引。

## 风险

- **宿主文件树 DOM 变化**：`data-files-*` 属性、行结构或 accessory 容器调整会让徽标消失或错位；靠 `host-parity` UI 探针与「找不到就不显示、不抛错」的降级控制，且不改宿主源码。
- **大仓库/未跟踪目录爆炸**：`git status` 可能慢或输出巨大；靠超时（本机 3s / 远端 10s）、stdout/条目上限与 `truncated` 控制；未跟踪目录不展开是首期已知限制，需在文档写清，不能假装已覆盖。
- **轮询成本**：远端每 10 秒起一次进程；只在文件树可见且页面可见时轮询、在飞合并、失败退避 30 秒；若实测发现远端开销明显，将间隔放宽为配置常量并记边界，不加隐形缓存。
- **本地与远端路径差异**：Windows 大小写/反斜杠、`ssh://` 实际与显示拼写、树根是仓库子目录时的 `--relative` 输出；靠客户端归一 + 真实样本单测 + 本机/真机双向实测。
- **与 `marks` 现有装饰互相触发**：自写 MutationObserver 遇到自己插入的节点可能形成循环；徽标幂等写入 + 请求节流 + 在飞合并必须一起做到，测试要锁定「重复 pass 不再改 DOM、不再发请求」。
- **非 Git 工作区/嵌套仓库/子模块**：不在首期承诺内；行为是「该根不显示徽标」，不得报错或误导。

## 明确不做（首期）

- 任何 Git 写操作：暂存（add）、提交、丢弃改动、切换分支、stash、push/pull，界面按钮或右键菜单——FF/14 已判定不做，不重开。
- 目录行聚合状态（目录含多少改动文件）、暂存区与工作区的双色区分、未跟踪目录逐文件展开（不做 `-uall`）、Git 状态之外的其它 VCS。
- 独立的 Git 面板 / 变更列表视图、与 Forge 变更页或 diff 预览的跳转集成。
- 修改宿主 `FileTree` 或给宿主提补丁；引入新的 npm 依赖、引入新的客户端 chunk 或构建工具。
