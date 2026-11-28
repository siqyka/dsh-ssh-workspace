# FF/19 · 非 POSIX 远端主机（Windows OpenSSH）

> 状态：**已完成**（2026-11-28，见文末「实施记录」）。优先级 **P3**。复杂度：高（约 1.5–2 周）。前置：[FX/01](../FX/01-seam-contract-prompt.md)（方言探测位）、建议在 [FF/18](./18-watch-backends-prompt.md) 之后。对应问题：无（新能力）。

## 背景

插件对远端的全部假设都是 POSIX：

| 假设 | 位置 |
| --- | --- |
| 登录 shell 是 `sh` / `bash` 家族，`sh -l` 可用 | `lib/surface/shell.js` 的 `DEFAULT_SHELL_CANDIDATES`、`lib/patch/patch-terminal.js` |
| 目录列举用 `ls -1ap` + `awk`，`pwd -P`，`test -w` | `lib/routes/entries.js` 的 `dirsListingCommand` |
| 能力探测用 `command -v` | `lib/engine/engine.js` 的 `probeCapabilities` |
| 命令组装 `export …; cd '<path>' && <cmd>` | `lib/patch/patch-shell.js` |
| 变更监视 `inotifywait` | `lib/fs/remote-watch.js` |
| 传输校验 `sha256sum` / `shasum` / `openssl` | `lib/transfer/transfer-rules.js` 的 `REMOTE_HASHERS` |

`patch-terminal.js` 已经对 `pwsh` / `powershell` / `cmd` 做了「只有在主机报告过时才可启动」的方言判断，说明作者考虑过这个方向但没展开。企业内网的 Windows Server（OpenSSH）今天是完全不可用的。

## 目标（**刻意收窄**）

只做三件事：**挂载 + 列目录 + 开 `pwsh` 终端**，外加 read / write 正常。watch、git、传输校验在 Windows 远端**不承诺**，面板如实标「不支持」。

## 复用

- `lib/report/capabilities.js` 的 `RemoteEnvironment`（已采集登录 shell / locale）：加 `os: 'posix' | 'windows'`。
- `lib/patch/patch-terminal.js` 的方言判断与白名单。
- `lib/surface/shell.js` 候选表里的 `pwsh` 与 `-NoLogo` 参数。
- `lib/routes/entries.js`：`dirsListingCommand` 已有「形状不符一律回退 SFTP」的兜底——Windows 远端直接走 SFTP 列目录即可，不必写 PowerShell 版。

## 改造

1. **OS 探测**：`probeCapabilities` 的脚本开头加一次 `uname -s 2>/dev/null || echo Windows`（Windows OpenSSH 的默认 shell 可能是 cmd 或 pwsh，脚本本身要能在 `sh` 不存在时不挂——探测失败按 `unknown`，不按 `posix`）。结果进 `environments`，经 `/status` 下发。
2. **方言层** `lib/core/dialect.js`：`{ isPosix(env), shellCommand(cmd), quotePath(p), existsTool(name) }`，先只放 POSIX 与 PowerShell 两个实现。
3. **接入点**（只改这三处）：
   - `patch-shell.js` 的命令组装：Windows 用 `pwsh -NoLogo -NonInteractive -Command "<cmd>"`，`cd` 用 `Set-Location -LiteralPath`；
   - `patch-terminal.js`：`os === 'windows'` 时默认启动 `pwsh -NoLogo`（无需探测过）；
   - `entries.js`：`os === 'windows'` 时跳过 `dirsListingCommand` 快路径，直接 SFTP `readdir`。
4. **系统提示**：`SSH_WORKSPACE_GUIDANCE` 按 `os` 下发不同段落（Windows 远端写 PowerShell 语法）。
5. **面板**：主机卡片显示 OS 徽标；watch / git / 校验在 Windows 远端置灰并带 `title` 理由。
6. **能力探测**：`command -v` 在 Windows 远端改用 `Get-Command -ErrorAction SilentlyContinue`；或者直接把 rg / git / inotifywait / sha256sum 标为 `unknown` 并说明原因——二选一，任务书实施者按真机结果定。

## 实施步骤

1. `tests/dialect-smoke.mjs`：两个实现的 `shellCommand` / `quotePath` 输出（含带空格、中文、`'` 的路径）。
2. fake-ssh 提供 Windows 应答（`uname` 失败、`Get-Command` 输出），`remote-shells-smoke` / `terminal-smoke` 加 Windows 用例。
3. 真机 Windows Server + OpenSSH：挂载 → 列目录 → `read` / `write` → 开 `pwsh` 终端 → 跑 `Get-ChildItem`。
4. Linux 回归：全部既有套件绿，系统提示不变。
5. `npm run check` 全绿。

## 约束

- **不做** watch / git / 打包传输 / 增量传输的 Windows 版；面板如实标「不支持」，不静默。
- 不在远端安装任何东西。
- `SFTP` 路径在 Windows OpenSSH 下是 `/C:/Users/...` 形态——路径协议（`lib/core/protocol.js`）是否接受这种拼写要先确认，必要时只在显示层处理。
- 范围蔓延守门：任何「顺便把 git 也支持一下」的改动另开任务书。

## 验收标准

- Windows 远端可挂载、可列目录、可开 `pwsh` 终端、`read` / `write` 正常、`bash` 工具的命令在远端以 PowerShell 语义执行。
- Linux 远端行为逐字节不变；系统提示对两类主机下发不同段落。
- 能力报告对 Windows 主机不出现 `rg: absent` 误报（要么探测正确，要么 `unknown` 带原因）。
- `npm run check` 全绿；CHANGELOG；`docs/features.md`「十、明确的边界」改写「远端主机需为 POSIX」相关行；`docs/hosts.md` 加 Windows 主机一节；`README` 两个语言版本各一句。

## 风险

- Windows OpenSSH 的默认 shell 可能在注册表里配置（`DefaultShell`），`sh -l` 可能可用也可能不可用——探测必须对两种情况都诚实。
- 路径拼写（盘符、反斜杠、大小写不敏感）是最大的坑；本轮只保证 SFTP 路径按 OpenSSH 的 `/C:/…` 形态工作。

---

## 实施记录（2026-11-28）

**落点**

- `lib/core/dialect.js`（新）：`POSIX` / `WINDOWS` 两个冻结实现（`shellCommand` / `shellScript` / `invoke` / `quotePath` / `existsTool` / `isPosix`）、`dialectFor(environment)`、`isPosix(environment)`、`windowsTerminalCommand()`。
- `lib/engine/engine.js`：探测脚本加 `dsh-env:os:$(uname -s)`（只用于报告名字）；`probeCapabilities` 在「没有完成标记」的分支里按需问一次 Windows（`#probeWindows`），`osQueries` Map 记住答案（含 `unknown`），`closeRecord` 时清空；Windows 主机把所有工具置 `undefined`（不是 `false`）。
- `lib/patch/patch-shell.js`：`remoteScript` 改为经 `dialectFor(engine.environmentOf(alias))` 拼装，环境变量先收集再交给方言（POSIX 输出逐字节不变）。
- `lib/patch/patch-terminal.js`：`remoteShellCommand` 首行分流——`os === 'windows'` 时直接 `exec pwsh -NoLogo`，且 `spawnTerminal` 不拼 POSIX 的 `cd … &&`。
- `lib/routes/entries.js`：`listDirectoriesInOneRoundTrip` 在 Windows 主机上直接返回 `null`（走 SFTP readdir）。
- `lib/report/capabilities.js`：`selfCheckRows(capabilities, environment)` 多一个参数；Windows 主机每行 `state: 'unsupported'`（无 install 提示、不计入 missing）；`renderSelfCheck` 输出 `UNSUPPORTED …`。
- `lib/routes/hosts.js`：每行带 `os`（`engine.environmentOf(alias)?.os`，未探测即 `undefined`）。
- 客户端：主机卡显示 Windows 徽标（`hosts.osWindowsBadge` / `hosts.osWindows` 两种语言）；`lib/core/dialect.js` 引入的 `.sshwsp-os` 样式。
- `lib/index.js`：`SSH_WORKSPACE_GUIDANCE` 新增 Windows 段落（同时也把 FF/18 的 `fswatch` 补进监视那一行）。
- `tests/dialect-smoke.mjs`（新，42 项）+ `tests/run.mjs` 注册；`tests/capabilities-smoke.mjs` 的 `the next sweep is a real sweep` 由 2 改为 3（被拒的探测会多问一次 OS，且只问一次）。

**有意偏差**

- **执行阶段只用 `pwsh`，不 fallback 到 `powershell.exe`**：探测阶段两者都试（`-EncodedCommand` 拼在一条命令里），因为「是不是 Windows」必须答对；执行阶段若主机只有 PowerShell 5.1、没有 `pwsh`，命令会原样失败。降级到 5.1 需要真机验证参数差异（尤其 `-EncodedCommand` 与交互式 `-NoExit` 的组合），本次不猜。
- **没有 `cmd` 方言**：`cmd` 无法安全携带带引号 / 带 `%` 的多行脚本；企业部署几乎都把 `DefaultShell` 设成 PowerShell。Windows 探测仍然认 `cmd`（`ver`），只是命令执行要求 `pwsh`。
- **终端不在启动时 `Set-Location`**：`pwsh -NoLogo -NoExit -Command …` 的交互行为未经真机验证；Windows 终端从 SSH 登录目录开始，这是已记录的已知限制。
- **picker 不写 PowerShell 版快路**：任务书允许「直接走 SFTP」，就按最少的方言面积做，`ls -1ap` 那套保持 POSIX-only。
- **OS 探测是「失败后追加一次」而不是「开头一条」**：任务书的方案（脚本开头 `uname … || echo Windows`）在 `cmd` 里会被当成非法语法、在 PowerShell 5.1 里 `||` 直接语法错误——它假设的 shell 正是它要解决的问题。改为「POSIX 脚本跑完 → posix；跑不完 → 单独问一次」，Linux 不多花一次往返。
- **未真机验证**：本机没有 Windows 主机。命令形状、`uname` 缺失、`-EncodedCommand` 的两种默认 shell 都由假 engine 覆盖，但「真机上 SFTP 路径是 `/C:/…`」「真 `pwsh` 接受这段 base64」仍需真机确认，已在 `docs/hosts.md` 写明。

**反向验证**

| 改动 | 结果 |
| --- | --- |
| `dialectFor` 只认 `posix`（未探测当 Windows） | 3 红（未探测 / unknown / 缺失环境三条选择断言） |
| Windows 也用 `cd … &&` | 4 红（两条终端断言 + 自检文本 + POSIX 段落） |
| Windows 不停止 POSIX 快路（`entries.js` 去掉那行） | 1 红 |
| 自检不区分 `unsupported`（Windows 落回 absent） | 3 红 |

**验收对照**

- 「可挂载、可列目录、可开 `pwsh` 终端、read/write 正常、`bash` 工具按 PowerShell 执行」：前四项在实现上都不经过 shell（SFTP / 终端命令），`bash` 工具的远端 `workdir` 经 `patch-shell` 的方言分流；真机项未验证（见上）。
- 「Linux 行为逐字节不变」：`POSIX` 的 `shellCommand` 由测试逐字节钉住，`terminal-smoke`（88）/ `remote-shells-smoke`（76）/ `watch-smoke`（84）全绿。
- 「能力报告不出现 `rg: absent` 误报」：Windows 主机所有工具置 `unknown`，自检行是 `UNSUPPORTED` 且无安装提示（`dialect-smoke` [7] 与 `capabilities-smoke` 覆盖）。
- 「`npm run check` 全绿」：见提交前的全量运行。
