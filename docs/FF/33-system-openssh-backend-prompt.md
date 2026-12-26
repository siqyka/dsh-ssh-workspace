# FF/33 · 每主机显式选择系统 OpenSSH 后端（候选 C8）

> 状态：候选任务书（2026-12-25 写成，未排期；是否立项由用户拍板）。优先级：未定。复杂度：高。前置：需要真实 OpenSSH 客户端与一台可验证主机；FF/28 已随 0.4.8 发布，无需再做前置确认，仍需验证宿主 terminalController 的 PTY 能力。
> 来源：[FF/24 候选 C8](./24-open-items.md)。对应现行为：只使用 `ssh2`；支持直连与 `ProxyJump`，`ProxyCommand` 明确拒绝；认证为 key / password / agent。

## 背景

插件目前所有连接都走 `ssh2`。这对插件自身可控，但无法使用系统 `ssh` 的配置能力、代理和客户端特性。候选要求是：每台主机显式选择系统 OpenSSH 后端，默认仍是 `ssh2`，绝不因为 `~/.ssh/config` 里出现 `ProxyCommand` 就自动切换。

这是一个大工程：系统 `ssh` 提供的是进程和终端，不是 `ssh2` 的 SFTP/转发对象。第一期只覆盖 `exec`、持久 shell 和 terminal；SFTP、挂载、传输、端口转发明确放到二期。

## 目标

主机记录增加 `backend: 'ssh2' | 'openssh'`（默认 `ssh2`）。选择 `openssh` 的主机，用系统 `ssh` 执行 `exec`（含后台）、持久 shell 和 terminal；其他能力在二期前返回明确「不支持」错误，不静默回退到 `ssh2`。

## 关键设计决策

1. **后端是显式字段，不是自动推断。** `backend` 存在主机条目里，面板下拉选择，默认 `ssh2`。保存路由校验枚举；`~/.ssh/config` 里的 `ProxyCommand` 不会改变后端，也不会被自动执行。
2. **系统 `ssh` 使用生成的最小配置，不读用户完整配置。** 每次连接生成一个仅含目标与跳点的临时配置（0600），用 `ssh -F <temp>` 启动；目标主机、端口、用户、IdentityFile、ProxyJump 由插件已解析的条目写入。这样 `~/.ssh/config` 的 `ProxyCommand` 不会变成任意本地执行，配置仍然是数据。临时配置在连接建立后（或进程退出后）删除，不留在磁盘。
3. **主机密钥验证不放宽。** 使用 `StrictHostKeyChecking=yes` 和用户自己的 `~/.ssh/known_hosts`；系统后端不写入插件的 TOFU store，也不接受未知主机密钥。未知主机的失败信息要告诉用户「先用系统 ssh 信任该主机，或改用 ssh2 后端」。
4. **认证第一期支持 agent 和 key。** 密码认证需要 `SSH_ASKPASS` 之类的交互桥，且不能在非 TTY 下弹窗；本期不实现，遇到 `auth.kind === 'password'` 返回明确错误，建议改用 key/agent 或切回 `ssh2`。不得把密码放进命令行参数。
5. **跳点由插件解析后写成 Host 块。** 系统 `ssh` 的 `ProxyJump` 使用临时配置里的跳点 Host 块；每个跳点写明 HostName/User/Port 和认证文件。未知跳点沿用 FF/27 的约定（显式 `user@host:port` 仅 agent），不猜凭据。
6. **执行参数不经过本地 shell。** `spawn('ssh', argv, { shell: false })`；远端命令作为参数传递，`cwd` 用 POSIX 单引号安全拼接后 `cd -- <dir> && exec <command>`。不要把命令拼进本地 shell 字符串。
7. **能力边界 fail-closed。** `openssh` 后端的主机在 mount、SFTP 文件读写、传输、端口转发、远端技能读取等路径上直接返回「系统 OpenSSH 后端暂不支持该能力」，不悄悄换回 `ssh2`，也不留下半挂载状态。
8. **连接生命周期复用现有约定。** 断线后仍不能宣称命令已恢复；写操作不重放。进程退出码、stdout/stderr 截断、超时和 `outcome: 'unknown'` 语义与现有 exec 对齐。

## 复用

`src/hosts/store.js` 的主机条目校验与合并；`src/hosts/hosts.js` 的 `storeDescriptor`、`resolve`、`parseJumpChain`；`src/engine/engine.js` 的连接生命周期、诊断与审计；`src/surface/tools.js` 的 `execTool`/`startBackgroundExec`；`src/surface/shell.js` 的持久 shell 契约；`src/core/host-shapes.js` 的宿主接缝形状；`tests/support/` 的替身进程与假主机。

## 改造

1. 主机模型：`backend` 字段加入 `buildEntry`、`mergeEntry`、`validateHostEntry`、路由 payload、`HostEditor` 下拉与主机卡片显示；默认 `ssh2`。
2. 新模块：`src/engine/openssh.js`（或同域文件）负责生成最小配置、拼装 argv、启动 `ssh`、读取进程输出、退出码与取消；不把 `ssh` 逻辑塞进 `engine.js` 的连接池实现。
3. `Engine`：按 `resolved.backend` 分派；`openssh` 只允许 exec/shell/terminal；其他入口抛出明确错误。连接/重连/诊断记录保持同一套。
4. `ShellManager`/terminal：为系统 `ssh` 提供进程适配器，保持现有 shell 的 `run`、取消、cwd 与 terminal 契约；terminal 需要 PTY 时先验证宿主接缝，不能用普通管道假装 PTY。
5. 后台任务：系统 `ssh` 的 exec 走现有 `startBackgroundExec`/FF/28 的 job 通道；取消时终止子进程并清理临时配置。
6. 测试：用可替换的 `ssh` 替身脚本记录 argv、返回 stdout/stderr/exit；覆盖最小配置不含 ProxyCommand、目标/跳点字段、cwd 引号、取消、退出码、未知主机错误、backend 能力拒绝、密码认证拒绝、临时配置清理。
7. 文档：`README.md` 配置表、`docs/hosts.md`、`docs/architecture.md`、`docs/tools.md`、`docs/security.md`（若存在）、`CHANGELOG.md`。

## 实施步骤

1. 先做主机字段与路由/面板选择，确保默认 `ssh2` 行为不变。
2. 实现最小配置生成与 exec；用替身 `ssh` 和真实主机各验证一次直连。
3. 实现持久 shell 与 terminal 适配；若宿主 terminalController 不接受进程 PTY，先停下来把边界写进文档，不把管道说成终端。
4. 实现跳点临时配置；验证两跳链和主机密钥未知时的失败信息。
5. 给 mount/SFTP/transfer/forward 加明确拒绝并写测试。
6. 更新文档，跑全量检查，提交。

## 约束

- 默认 `ssh2`；只有显式 `backend: 'openssh'` 才使用系统 `ssh`。
- 不因 `~/.ssh/config` 的 `ProxyCommand` 自动切后端，也不执行用户配置里的 `ProxyCommand`。
- 不放宽主机密钥验证；不把未知主机自动加入 known_hosts。
- 不把密码放到命令行或环境变量里；密码认证本期明确拒绝。
- 第一期不实现 SFTP、挂载、传输、端口转发；这些路径必须 fail-closed。
- 不新增 npm 运行时依赖（系统 `ssh` 是外部命令，不是包依赖）。

## 验收标准

- 主机表单可选 `ssh2` / `openssh`；默认 `ssh2`，已有主机不受影响。
- 选择 `openssh` 且使用 key/agent 时，`ssh_workspace_exec` 能执行命令并返回正确 stdout/stderr/exitCode；后台任务和取消可用。
- 选择 `openssh` 时，mount/SFTP/transfer/forward 返回明确的不支持错误，不悄悄走 `ssh2`。
- `~/.ssh/config` 中存在 `ProxyCommand` 不会改变后端，也不会被系统后端执行。
- 未知主机密钥失败且不自动信任；密码认证返回明确错误。
- 相关套件和 `npm run check` 全绿；真实主机至少验证直连、两跳链、终端三类。

## 风险

- **系统 `ssh` 的主机密钥语义与插件 TOFU 不同**：本期明确使用用户 `known_hosts`，不共享插件 pin。文档必须写清楚，避免用户以为切换后端后仍受插件主机密钥保护。
- **terminal PTY**：`ssh -tt` 分配远端 PTY，但本地进程管道不一定满足宿主 terminalController；若宿主需要真实本地 PTY，terminal 可能延后。
- **临时配置**：必须 0600、只含必要字段、进程启动后清理；失败路径也不能留下含路径的配置。
- **认证差异**：系统 ssh 的 agent/key 查找与插件 auth 字段可能不一致；以插件解析后的字段为准，遇到缺失时明确失败。

## 明确不做

- 不做自动选择系统后端。
- 不做 SFTP/转发/挂载的系统 `ssh` 实现（二期）。
- 不做密码 askpass（本期明确拒绝）。
- 不执行用户 `~/.ssh/config` 的 `ProxyCommand` 或 `Match exec`。

## 附：关键位置（行号会漂，按函数名找）

- 主机模型：`src/hosts/store.js` 的 `buildEntry`、`mergeEntry`、`validateHostEntry`；`src/hosts/hosts.js` 的 `storeDescriptor`、`resolve`。
- 连接与执行：`src/engine/engine.js`；`src/surface/tools.js` 的 `execTool`、`startBackgroundExec`；`src/surface/shell.js`。
- 新模块：`src/engine/openssh.js`。
- 面板：`src/client/dialogs/index.js` 的 `HostEditor`。
