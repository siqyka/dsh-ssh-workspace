# Agent 工具参考

工作目录为 `ssh://` 的会话自动获得以下全部十一个 `ssh_workspace_*` 工具：补主机发现、挂载 / 卸载、状态，与**不依赖挂载的远端执行**。`ssh://` 会话下 pwsh / bash、glob / grep、git 已在远端。

本地（非 `ssh://`）会话按能力分组加载：**五组默认全部关闭，新本地会话不加载任何 SSH 工具**。分组为入口组 `hosts` / `mount` / `exec` / `status`、`workspace`（`unmount` / `enable`）、`shell`（`shell`）、`transfer`（`transfer`）、`forward`（`forward` / `unforward` / `reverse_forward`），都在面板「设置 → 本地会话的 SSH 工具」逐组开关，包括入口组本身也可自由开关。`ssh://` 会话忽略此设置并始终获得全量工具。

| 工具 | 用途 | `read-only` |
| --- | --- | --- |
| `hosts` | 主机列表（存储 + `~/.ssh/config`） | 可用 |
| `mount` | 远端目录 → `ssh://` 工作区 | 可用 |
| `unmount` | 停用 / 注销工作区 | 可用 |
| `enable` | 重新启用被停用的工作区 | 可用 |
| `status` | 挂载、连接、转发、shell、事件、自检、诊断 | 可用 |
| `exec` | 一条远端命令，不依赖挂载 | 拒绝 |
| `shell` | 持久远端 shell | 拒绝，`close: true` 除外 |
| `transfer` | 本机 ↔ 远端双向拷贝 | 上传 / 下载均拒 |
| `forward` | 远端端口映射到本机（`ssh -L`） | 可用 |
| `reverse_forward` | 本机端口暴露给远端（`ssh -R`） | 可用 |
| `unforward` | 关闭任一条转发 | 可用 |

## ssh_workspace_hosts

`query`（可选，大小写不敏感）：alias / host / user / description / tags。`hosts[]`：`alias` `host` `port` `user` `auth`（`key`/`password`/`agent`）`keyReady` `source`（`store`/`ssh-config`）`description` `tags`；按需 `agentForward` `compress` `lastUsedAt` `unsupported[]`（`verdict` = `lost`/`refused`/`ignored`）。无内容时字段缺席（非 lossless JSON 会被拒调）；`skipped[]` 与 `storeError` 分别答「没有主机」与「看不见主机」。
## ssh_workspace_mount

`alias` / `remotePath`（必填）、`title`（默认目录名）、`register`（默认 `true`）。挂载前 `stat` 验证是目录，否则 `no such directory on <alias>: <path>`。返回 `ok` `workspacePath` `title` `registered` `workspaceId` `entryCount` `error`。

## ssh_workspace_unmount

`workspacePath`（必填）、`mode`、`archiveSessions`（默认跟随模式：`detach`→`false`，`deregister`→`true`）。`detach` 留记录、侧栏置灰仍可点、会话不归档；`deregister` 删记录并归档会话。**都不删文件。** 停用后该区内读写、命令、传输、终端、glob/grep/git 全拒，SSH 连接保留（不带 cwd 的 `exec`、转发照常）。返回 `ok` `mode` `wasMounted` `deregistered` `archived[]` `archiveFailed[{sessionId,error}]` `error`（`forget` 是旧拼写）。有在跑回合 / 子智能体 / 后台任务的会话归档会被拒；**没有「删除会话」**（DSH 无公开 API）。
## ssh_workspace_enable

`detach` 的逆操作。`workspacePath`（必填）、`unarchiveSessions`（默认 `true`）。返回 `ok` `workspacePath` `registered` `unarchived[]` `unarchiveFailed[{sessionId,error}]` `error`。启用前 `stat` 验证目录仍在，**不存在时明确报错**。**不重建记录**：`registered: false` = 记录已被 `deregister` 删掉，仍解围栏、重新服务该目录，但不建侧栏条目。

## ssh_workspace_status

无参数；support bundle 与 diagnosis 读同一份快照。

| 字段 | 内容 |
| --- | --- |
| `mounted[]` / `disabled[]` | **互斥**：停用把路径从前者移到后者 |
| `connections[]` | `{alias,state,inFlight,generation,generationNote}`，`state` = `connected`/`broken` |
| `autoConnect[]` / `connecting[]` / `reconnecting[]` / `failures[]` | 意图 / 拨号中 / 后台重连 / 最后一次失败，不可互代 |
| `forwards[]` / `reverseForwards[]` / `shells[]` | 打开中的转发 / `{alias,session,alive,startedIn?,reopens}` |
| `events[]` | `{seq,at,kind,message,alias?}`，最多 10 条、最新在后（面板 20、环 40） |
| `seams[]` / `upstreamWorkarounds[]` | `installed`/`absent`/`failed`；`absent` = 该组装没挂载该服务，非故障 |
| `selfCheck[]` | `{alias,missing[],rows[],text}`；`rows` 三态，只有 `absent` 带 `install` |
| `commands[]` | 最近 20 条原样记录：`seq/at/alias/command/channel/origin/durationMs/exitCode/timedOut` + 可选 `outcomeUnknown`/`refused`/`cwd`/`error`；只渲染失败 / 超时 / 结果未知 / 被拒，`refused: true` 是唯一确定「没跑」的条目 |
| `diagnosis` | `{version,state,warn,unknown,findings[],notes[],text}`；`state` 三值 `ok`/`warn`/`unknown`，只有要处理的事项进 `findings`（空即 `ok`），`notes` 是自检观察、**不计入判定** |

- `kind` 十种：`connect` `disconnect` `reconnect` `degraded` `forward` `upstream` `seam` `ownership` `remote-skills` `write`；`degraded` = `inotifywait` 失效退回轮询，`write` 只记路径 / 字节 / 结果、**不记内容**。`generation` = 本会话成功连接次数，第 2 代起只报代次（远端进程断连后可能仍在跑）；`supportBundle` 是完整报告（凭据已脱敏）。

## ssh_workspace_exec

不依赖挂载，在远端跑**一次全新进程**：`cd`、导出变量、后台任务都不保留，要保留用 `shell`。

`alias` / `command`（必填）、`cwd`、`timeoutMs`（默认 60000 的**等待预算**，后台忽略）、`run_in_background`（立即返回 job id，任务**无时间上限**，要停只能终止）。返回 `success` `exitCode` `timedOut` `stdout` `stderr` `truncated` `durationMs` `error`；后台或超时转后台另有 `jobId`（用 `job_output` 取输出、`job_kill` 停止），超时转后台还带 `promoted: true`（此时 `timedOut: false`、`exitCode: null`）。部署没有任务注册表（jobs）、缺少会话归属或 `timeoutMs` 非正数时仍内联执行、超时终止并置 `timedOut: true`；预算内完成的调用不返回 `jobId`，但任务列表会保留一条已完成记录。断连返回 `outcome: 'unknown'`——**可能已跑过**，故不重放。`cwd` 在已停用工作区内被拒；**不带 `cwd`（登录目录）或 cwd 在工作区外照常执行**。新建 / 修改 / 删除文件优先用原生 `write` / `edit` / `apply_patch`（传完整 `ssh://` 路径，支持跨主机附加目录），它们过 `workspace-write` 目录写入围栏、带版本守卫并生成 diff 卡片；`exec` 不查目录写入围栏，应留给必须跑进程的构建、测试等任务。

内联完成的返回还带有可选字段 `diagnostics`（编译诊断数组，解析不到时为 `[]`；拒绝执行、立即后台或超时转后台的返回不带该字段）。每项含 `path`（`openable: true` 时按规则改写后的路径）、`line`、`col?`、`severity`（`error` / `warning` / `note` / `info`）、`message`（已脱敏，单条上限 240 字）、`code?`（如 `TS2345`、`Wunused-variable`）、`openable` 与 `target?`（可打开的 `ssh://...` 地址或本机路径；`openable: false` 时不含 `target`）。支持 gcc / clang 的 `path:line[:col]: severity: message`（含 `fatal error` 归 `error`、行尾 `[-W...]` 提取为 `code`、剥 ANSI 颜色码）与 tsc 的 `(line,col): error TSxxxx:` 及 `line:col - error TSxxxx:` 两种格式。路径归属不跨机猜测：`ssh://` 只接受同别名且在已挂载根内；远端绝对路径须在已挂载根内；相对路径先相对 `cwd` 再相对会话 cwd 解析并核挂载根；`local:` 或 Windows 盘符路径须命中 `localPassthrough` 才允许打开。单次解析上限 200 条（超出的计入 `unparsed` 不返回数组）；文本 `render` 在有诊断时在输出末尾追加 `diagnostics (N):` 纯文本列表（最多列前 50 行），不伪造可点击的链接标记。

## ssh_workspace_shell

同一 (主机, 会话名) 上维持**持久** POSIX `sh`：`cd`、导出变量、后台任务跨调用保留。远端固定 POSIX `sh`，本机是 Windows 也写 POSIX 语法——自带 persistent bash / pwsh 按本机方言构造命令行，驱动不了远端。

`alias`（必填）、`command`（`close: true` 时可省）、`session`（默认 `default`）、`close`、`timeoutMs`（默认 60000）。返回 `ok` `output` `exitCode` `session` `reused`（复用）`reopened`（原 shell 随连接死掉、这次**重开**：变量与目录都没了，只放回启动目录）`startedIn` `error`；关闭返回 `closed`。退出码靠末尾标记行取回：PTY 无独立退出通道。

## ssh_workspace_transfer

经 SFTP 双向拷贝，字节不过对话；编辑文件用 read / write / edit。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `alias` / `direction` | 是 | `upload`（本机 → 远端）/ `download`（远端 → 本机） |
| `localPath` / `remotePath` | 是 | 两侧绝对路径 |
| `recursive` | 否 | 整棵树，两方向；下载时 symlink 只列出不跟随 |
| `exclude` | 否 | 裸名匹配任意段（`node_modules`）；`*` 不跨 `/`，`**` 跨；含 `/` 锚定树根（`build/output`）；尾部 `/` 只匹配目录（`tmp/`）；`!` 反选，**最后匹配者胜**；非 `.gitignore` || `onConflict` | 否 | `overwrite`（默认）/ `skip` / `rename`（`name.1`）/ `refuse`（写字节前失败） |
| `resume` | 否 | 单文件：身份 = 大小 + 秒级 mtime（下载记远端），失败留分片、源变即丢。**目录不续传**：packed 给 `note`，incremental / per-file 本就按身份跳过未变成员 |
| `verify` | 否 | 只对单文件与 packed（incremental / per-file 无 `verified`）；需 `sha256sum`/`shasum`/`openssl`；packed 比归档 SHA-256，`verification: 'archive'` |

- `mode`（`packed`/`incremental`/`per-file`）无参数，按能力自动选：有 `tar` → packed，否则 incremental，再退 per-file。返回 `ok` `bytes` `files`（递归）`error`；`skip` 带 `skipped: true` + `note`；递归另有 `skippedFiles`、`excludedPaths`（0 时缺席）、`skippedLinks[]`；上限 1 GiB/文件（413）、20000 成员、解包 4 GiB，均转移前拒。
- 上传**写同级暂存名再 rename 发布**、下载读至 EOF；冲突按文件判定、`../` 成员整体中止、暂存成败都删。上传围栏同 `write`、任何字节前判定：沙箱模式、会话范围（`workspace-write` 限会话工作区、会话远端附加目录与 `sessionPolicyOf` 的 `additionalWritableRoots`（均剔除 `/`）或该主机 `/tmp`）、挂载根、符号链接落点（父目录逃出即拒），递归对每个新建目录同样判定。
- 下载写**本机**、走 `node:fs`、不经 `ctx.fs`，**answer 同一 mode**：`read-only` 拒；`workspace-write` 限本机临时目录或会话自己的**本地**工作区根（远端会话无本地根）；`danger-full-access` 任意；读不懂的模式一律拒（fail closed），被拒时不创建任何文件与目录。面板 `/transfer`、`/download` 不受此约束（模式管 agent 不管用户）。

## ssh_workspace_forward

映射骑在连接池的 SSH 连接上，**断开即关**；重复映射同一目标返回已有条目。远端应用若自带 host / 回调白名单（Vite `allowedHosts`、Next `allowedDevOrigins`、OAuth redirect URI）需放行 localhost。

`alias` / `remotePort`（必填）、`localPort`（默认同远端）、`remoteHost`（服务端拨号目标，默认 `127.0.0.1`）、`localHost`（默认 `127.0.0.1`；`0.0.0.0` 暴露到局域网）。`localPort` 三义不可互代：**省略**被占用自动另选；**显式**严格用它、占用报错；`0` 由系统分配。

## ssh_workspace_reverse_forward

`alias` / `localPort`（必填，本机端口）、`remotePort`（必填，远端监听；`0` 由远端挑空闲端口，实际值在返回里）、`remoteHost`（默认 `127.0.0.1` 仅环回；`0.0.0.0` 暴露给能路由到该主机的任何一方）、`localHost`（默认 `127.0.0.1`）。返回 `ok` `id` `alias` `localHost` `localPort` `remoteHost` `remotePort`（实际绑定）`requestedRemotePort`（原样回显）`exposed`（非环回绑定时 `true`）`error`。随 SSH 连接存活，**断开即远端监听器消失**。

## ssh_workspace_unforward

关闭一条转发并释放监听端口，正 / 反向共用。`id`（必填）：来自 `forward`、`reverse_forward` 或 `status`。

## 通用约定

- 路径用 `ssh://` **实际拼写**（不含显示用的 `@`）。错误与 `ctx.fs` 同套 `FS_*` 码，另加远端专用 `FS_OUTSIDE_WORKSPACE`；面板侧另有 `SSHWSP-E-*`。
- `read-only` 拒 `write` / `edit`（`FS_SANDBOX_DENIED`）与 `exec` / `shell`；`transfer` 上传是写入、下载写本机，两者都受模式约束（自己解析 `sandboxPolicy`，不经 `ctx.fs`）。`shell` 的 `close: true` 不受限。
- 在 PTC（`run_code`）里嵌套调用时，`exec` / `shell` / `transfer` 会把自己解析 `sandboxPolicy` 的请求带上外层执行令牌 `exec.parent.token`：若该令牌登记了一次已批准的单次执行升级（`registerExecutionMode`），嵌套调用继承这次升级，而不是退回会话常驻模式；未登记或过期的令牌仍按会话模式判定（fail-closed）。普通直调没有 `exec.parent`，不继承。宿主旧版忽略请求里的 `parent` 字段，行为不变。
- glob / grep 用**远端 ripgrep**（需 `rg`，缺失时退出码 127 + 安装提示）；变更追踪用**远端 git**（未装自动降级）；有 `inotifywait` 走事件推送，否则轮询。远端命令非零退出以 `[exit code: N]` 标记；**已停用工作区**对读写 / 命令 / 传输一律拒（文案 `the remote workspace is detached`）。

## 相关

- [protocol.md](./protocol.md) — `ssh://` 拼写与围栏
- [features.md](./features.md) — 功能侧边界
- [根 README](../README.md)
