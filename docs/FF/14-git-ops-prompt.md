# FF/14 · 远端 Git 操作闭环（stage / unstage / discard / commit）

> 状态：**已完成**（2026-11-28，见文末「实施记录」）。优先级 **P0**。复杂度：中高（约 4–5 天）。前置：无；建议排在 [FF/13](./13-capture-file-before-after-prompt.md) 之后（两者都动「变更请求」面板）。对应问题：无（新能力）。

## 背景

「变更请求」tab 下半的「最近提交」历史条（`lib/engine/git-history.js` + `lib/client/client.history.js`）是**刻意只读**的：固定 argv、`-z` 解析、工作目录只来自宿主 Session 记录。远端仓库因此能「看」不能「提交」——用户要暂存或提交必须切到终端。本地工作区由宿主自己的面板完成这一步，远端没有对等物。

## 目标

在历史条旁为远端工作区提供四个操作：**stage**（`git add`）、**unstage**（`git restore --staged`）、**discard**（`git restore`）、**commit**。全部经 `ctx.subprocess` 走已接管的 git 桥，argv 完全由代码构造。本轮**只做面板**，不新增 agent 工具。

## 复用

- `lib/engine/git-history.js`：固定 argv、超时（15 s）与终止契约（TERM → 2 s → 丢弃连接）、`notRepository` 作为成功答案的口径。
- `lib/patch/patch-subprocess.js`：git 白名单、`unwrapSandboxArgv`、scratch 镜像——`cwd` 为 `ssh://` 时 git 自动落远端，本地工作区自动落本机，**一处代码两套工作区**。
- `lib/core/mode-gate.js`：`writeModeRefusal` / `workspaceWriteScopeRefusal` / `assertRemoteCommandAllowed`。
- `lib/surface/tools.js` 的确认策略：`destructive` 规则集已含 `git checkout --` / `git reset --hard`；discard 的确认可复用其 `approval.request` 形状（面板侧走 HTTP，不复用工具代码，但文案与理由保持一致）。
- `lib/report/capabilities.js`：`git` 缺失时的安装提示。
- `lib/engine/command-log.js`：审计通道。

## 改造

1. **新模块 `lib/engine/git-ops.js`**
   - 操作枚举：`stage | unstage | discard | commit`；每个操作映射到固定 argv 模板：
     - `git --no-pager add -- <paths…>`
     - `git --no-pager restore --staged -- <paths…>`
     - `git --no-pager restore -- <paths…>`
     - `git --no-pager commit -m <message>`（**单文件 message 作为单个 argv**，不过 shell、不拼文件）
   - 路径参数：`normalizeRemotePath` 后必须落在该会话工作区根内（直接调用 `workspaceWriteScopeRefusal` 拿同一份答案），否则拒绝；数量上限 500，单个长度上限沿用 `MAX_NAME_LENGTH` 的口径。
   - message：去首尾空白、长度 1–500、允许换行、拒绝只含 `--` 开头的畸形值。
   - 超时 30 s；退出码非零 → 把 stderr 最后一行（截断 500 字符）作为 `detail` 返回，不抛到路由层。
2. **权限**：四个操作在 `read-only` 会话一律拒绝（文案与 `mode-gate.js` 一致，带出路）；`discard` 额外要求请求体带 `confirm: true`，且在 `rules` 确认策略命中 `destructive` 时要求二次确认标记。
3. **审计**：`channel: 'git'`，记录 `subcommand`、路径数量、是否 `refused`；stdout/stderr 不记。
4. **路由** `POST /api/dsh-ssh-workspace/git/ops`（走 `guard()` + JSON content-type），body `{ sessionId, op, paths[], message?, confirm? }`；工作目录只从宿主 Session 记录取（`workingDirectory` → header cwd），**不接受请求里的 path 作为 cwd**。
5. **客户端**：`client.history.js` 的历史条上方加一行工具条；四个按钮按 `/status` 的能力与模式置灰并带 `title` 理由；成功后就地刷新历史条与变更列表。
6. **能力**：远端无 git → 四个按钮 disabled，`title` 带 `capabilities` 表的安装提示。

## 实施步骤

1. `tests/git-ops-smoke.mjs`（纯逻辑）：argv 形状、路径围栏（越界 / 符号链接 / 停用工作区 / 另一主机根）、`read-only` 拒绝、message 校验、超时与终止。
2. `tests/routes-smoke.mjs` 加路由用例：415（非 JSON）、403（非回环）、409（停用 / 无 git）、200 形状。
3. 面板接线；`client-history` 相关套件加按钮与禁用态断言。
4. 真机：stage → commit → 历史条出现新提交；discard 后文件恢复；`read-only` 会话四类操作全拒。
5. 反向验证 ≥ 3 处；`npm run check` 全绿。

## 约束

- 不暴露 `push` / `reset --hard` / `clean` / `rebase`——保持「只读历史 + 四个最小写操作」的安全姿态。
- 不在远端 shell 里拼命令字符串；argv 数组直通 `ctx.subprocess`。
- commit 失败若是 `user.name/email` 缺失，错误文案要点明「在远端配置 git identity」，不得静默用默认值。
- 面板操作是**用户自己的动作**，不过模式闸门之外的 agent 策略；但 `read-only` 是会话属性，必须尊重。

## 验收标准

- 远端工作区可完成 stage → commit → 历史条立即出现新提交。
- `read-only` 会话四类操作全部被拒且文案说明出路。
- argv 中不出现任何未校验的用户文本（套件用带空格、引号、`;` 的路径与 message 验证）。
- 无 git 时按钮 disabled 并带安装提示；无仓库时 commit 返回 `notRepository: true` 而非 500。
- `npm run check` 全绿；CHANGELOG「新增」一条；`docs/features.md`「三、远端执行」加行；`docs/ui.md` 历史条一节扩展。

## 风险

- `discard` 不可逆：二次确认 + 审计是底线；不要在 UI 上把它放在 stage 旁边（误点）。
- 宿主变更面板自己也会在本地工作区提供类似按钮——要确认远端分支下宿主的那组按钮不出现或被遮蔽，否则两张脸（参考 08 的判定：同一手势只留一种长相）。

## 实施记录（2026-11-28）

**落点**

- `lib/engine/git-ops.js`（新）：`GIT_OP_NAMES`、`gitOpsArgv(op, paths, message)`、`normalizeCommitMessage`、`resolveGitPaths(cwd, world, rawPaths, mode, scopeRoot)`、`runGitOp(deps, request)`、`lastLine` / `isIdentityFailure` / `isNothingToCommit`。四个操作各一条固定 argv，路径永远在 `--` 之后、说明永远在 `-m` 之后。
- `lib/routes/routes.js`：`ROUTES.gitOps = '/api/dsh-ssh-workspace/git/ops'`。
- `lib/routes/entries.js`：新描述符（`kind: 'exact'`），工作目录只经 `resolveSessionCwd` 从 Session 记录取；模式与收窄根来自 `sessionPolicyOf` → `writeScopeRootOf`；状态码 `mode-denied` / `workspace-scope` → 403、参数 → 400、会话不可用 → 404、git 拒绝（`git-failed` / `git-identity`）→ 409、`timeout` → 504、`subprocess-unavailable` → 503。
- `lib/client/client.kernel.js`：`API.gitOps`。
- `lib/client/client.history.js`：标题行下的工具条（暂存全部 / 取消暂存 / 说明输入 / 提交 / 丢弃改动），`borrows` 因此多一个 `requestJson`；只读态来自 `/mutation-policy`；`discard` 两次点击（5 s 内第二次才执行，超时自解除）；成功后 `reload()` 刷新历史条；`notRepository` / `nothingToCommit` 各一句灰字，失败只显示「操作未完成」+ `title` 全文。
- `lib/client/client.locale.js`（`git.*` 十四键，中英各一）、`lib/client/client.styles.js`（`.sshwsp-cr-gitbar` / `-gitop` / `-gitmsg` / `-gitcommit` / `-gitdiscard` / `-gitarmed` / `-gitstate`）。
- `lib/engine/engine.js`：`record()` 与 `restore()` 的通道闭集都加 `'git'`——不加的话整条记录会被折叠成 `exec`，面板上看不出这是按钮干的。
- `tests/git-ops-smoke.mjs`（新，96 项）、`tests/run.mjs`（`'git-ops'`）、`tests/lifecycle-smoke.mjs`（`EXPECTED_ROUTES` 37→38）、`docs/development.md`（`git-ops-smoke` 行 + 重新生成数字：89 套件 / 44 路由）、`docs/architecture.md`（44 条路由 + 列表加 `git/ops`）、`docs/features.md`（「三、远端执行」加行）、`docs/ui.md`（历史条一节补四段）、`CHANGELOG.md` 的 `## [未发布]`。

**与任务书的偏差（都是有意为之）**

1. **`paths` 对面板是 `.`（整个工作目录）**。机制照做（数组、上限 500、逐个归一化与围栏、去重、`.` 表示工作目录本身），但历史条这一版没有行级选择：变更行属于宿主自己的面板，插件拿不到它的选中集合。`.` 是唯一「合法且不是子项」的拼写，也被围栏照旧检查（`workspace-write` 下仍要求根在会话工作区内）。
2. **`rules` 的 destructive 二次确认没有复用**。那条策略是 agent 工具侧的 `approval.request` 形状，面板是用户自己的动作、没有工具调用可挂。二次确认改在客户端：第一次点击把按钮变成「确认丢弃？」，5 s 内第二次才发请求；服务端仍要求 `confirm: true`，两处都要过。
3. **「无 git → 按钮置灰」改为「失败一条灰字」**。`/status` 的 `capabilities` 是主机级探测，而历史条属于一个会话且本来就先跑一次读；直接禁用会把「其实有 git、只是这版没探到」变成永远点不了。缺 git 时 `git-ops` 返回 `git-failed`（`sh: git: command not found`），工具条就地一句灰字，与「不是仓库」同一种长相。
4. **`GIT_CONFIG_COUNT` 故意不带**（与 `git-history.js` 相反）：写操作需要远端 `user.name` / `user.email`，设成 0 会让每次 commit 都因身份缺失失败。环境里带 `GIT_TERMINAL_PROMPT=0` / `GIT_OPTIONAL_LOCKS=0` / `LC_ALL=C`；缺身份时单独给 `git-identity` 并提示去远端 `git config`。
5. **本地工作区也走这条路由**（`classifyCwd` 给 `local` 时同样可用）。围栏与 argv 构造都不依赖世界，唯一按世界分叉的是路径归一化（POSIX 折叠 vs `path.resolve`）。宿主面板在本地工作区自己提供一份按钮，两套并存的风险仍在（见「未做」）。
6. **路由用例放在新套件**而不是 `tests/routes-smoke.mjs`：那里的形状是只读路由 + 单一 ctx 替身，而写路由需要 `sessions` / `sandboxPolicy` / `subprocess` 三个服务与一个会记录 spawn 的替身；放进 `git-ops-smoke` 后，从 argv 到状态码是一条连续断言。

**反向验证**（脚本临时改动 `lib/engine/git-ops.js` 后跑套件，再还原）

- 删掉 `discard` 的 `confirm: true` 闸：4 条红。
- 删掉 `writeModeRefusal` 那道模式闸：10 条红。
- 允许绝对路径（`isAbsolute(raw)` 那行改为 `false`）：1 条红。
- 在 spawn 环境里加回 `GIT_CONFIG_COUNT: '0'`：1 条红（正是「commit 读不到 identity」那条断言）。

**未做 / 仍是风险**

- 没有真机点击（无真实远端仓库）：`stage → commit → 历史条出现新提交` 只靠纯逻辑与路由替身证明，浏览器侧需要人工走一遍。
- 宿主自己的变更面板在远端会话下是否也画了 stage / discard 按钮，本插件管不到；若确实画了，用户会看到两张脸（任务书风险项原样保留）。
- `client-chunk-smoke` 依赖真实 `@deepseek-ai/dsh-client-modules`，本机 SKIP；`client.history.js` 的新工具条只由 `client-deps` 的静态借用检查与 `git-ops-smoke` 的逻辑断言覆盖。
