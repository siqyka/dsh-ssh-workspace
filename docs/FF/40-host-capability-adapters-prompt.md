# FF/40 · 远端主机能力适配层（Host Capability Adapters，FF/22 阶段 3.1）

> 状态：任务书（2026-12-27 编写，已排期、待实施；用户指定先写任务书）。复杂度：高。
> 来源：[FF/24 未做清单 3.1](./24-open-items.md)、FF/22 阶段 3.1。前置：至少需要一台真实 Windows OpenSSH 主机（真机验收必需）；若覆盖 BusyBox 路径，另需 BusyBox 环境（或真机 / 容器实测，替身测试不能冒充真机证据）。
> 与 FF/19 的关系：FF/19（通用非 POSIX 远端）于 2026-12-18 判定不做，但其重开条件明确写了「Windows OpenSSH 需求出现时按 FF/22 阶段 3 的 3.1 触发条件另立」。本任务书就是该另立条目，**只覆盖本文件规定的最小闭环，不重开 FF/19 的完整非 POSIX 目标**。

## 背景

插件目前假设远端是「POSIX 文件路径 + POSIX 登录 shell + `/tmp` 可写」的世界，硬编码点分散在多处：

- **能力探测**：`engine.probeCapabilities`（`src/engine/engine.js:1963`）跑一整段 POSIX 脚本（`set +e`、`command -v`、`$SHELL`、`df -Pk`、`/proc/sys/fs/inotify/max_user_watches`、`tar --version`）。在非 POSIX 或极简 shell 下整段拿不到 `dsh-probe-done`，全部落 `undefined`，且缓存的 `RemoteEnvironment` 也只有 `shell` / `locale` / `diskFreeKb` / `inotifyWatches` / `tar`，没有 OS / userland 字段。
- **暂存根与写入围栏都写死 `/tmp`**：`Engine.stagingRoot`（`src/engine/engine.js:1951`）恒为 `/tmp`；`src/core/mode-gate.js`（约 66–77 行）与 `src/fs/remote-fs.js`（约 1449–1462 行）把 `/tmp` 写进写入围栏的附加可写根；`src/patch/patch-subprocess.js:71` 的 `MIRROR_ROOT` 也是 `/tmp`；`src/index.js` 注入模型的提示词同样写死了「该主机 `/tmp`」。**只改 stagingRoot 不改围栏会导致写入被拒，直接放宽围栏又会破坏 fail-closed。**
- **路径与终端假设**：`src/fs/remote-fs.js` 假定 POSIX 分隔符与 `posix-rename@openssh.com`；`src/patch/patch-terminal.js` 用 `exec <loginShell>` 起终端；`src/transfer/packed.js` 用 GNU tar 与 `/` 拼接。
- `src/report/capabilities.js` 已确立三态纪律：探测不到的值是 `undefined`（unknown），绝不能把 unknown 报成 `false`（absent），也不能把 unknown 当成可用而放行。

## 目标

1. 引入按主机解析并缓存的**主机能力适配层（Host Capability Adapter）**，把「OS 家族 / 用户态（GNU vs BusyBox）/ 远端 shell 种类 / 路径规则 / 临时可写根 / 命令与 quoting 包装 / 工具与终端能力」收敛到一处，替换散落在 engine、fs、core、patch、surface 里的裸 POSIX 假设。
2. **首期最小闭环范围**（本任务书验收边界）：`mount` 前置检查与挂载、基础列目录（`listDir`）、SFTP 文件读/写/原子保存、`ssh_workspace_exec` 基本执行（含 cwd 与退出码/超时语义）、持久 shell 与集成终端的启动命令、面板自检与提示词中的主机临时目录描述一致。
3. 批量传输优化（packed tar、目录流式打包）、inotify 原生推送等高级能力首期**只做探测与诚实降级**（BusyBox 维持现有 per-file 降级；Windows OpenSSH 回 polling 与 per-file，并给明确提示），不把传输加速纳入首期硬验收。

## 关键设计决策

1. **三维建模，不把 BusyBox 当成和 Windows 并列的 OS。** 探测结果拆成三个正交维度：
   - `os`：`'posix' | 'windows' | 'unknown'`（路径语法、临时目录位置、盘符大小写由它决定）。
   - `userland`：`'gnu' | 'busybox' | 'bsd' | 'unknown'`（命令参数形状由它决定；BusyBox 仍在 Linux/POSIX 路径世界里，`/tmp` 与 `/` 不变，差异在 `tar`/`df`/`ps` 参数，现有 `tar --version` 判 GNU/bsdtar 逻辑归入这里）。
   - `shell`：`'posix' | 'cmd' | 'powershell' | 'unknown'`（命令包装与 quoting 由它决定；Windows OpenSSH 默认 shell 可能是 `cmd.exe` 也可能是 `powershell.exe`，必须探测实际登录 shell，不能假定固定 cmd）。
   探测策略：先跑现有 POSIX 探测并附带 `uname -s` 与 OS 标记；拿不到完成标记时，用**无副作用、不依赖特定 shell 语法的短探针**（如直接读远端 SFTP 根目录与已知目录项特征、或用最小命令分别试 `uname` 与 Windows 环境变量输出）做二次判别。二次探针仍失败则 `os: 'unknown'`，沿用现有 POSIX 尝试路径但标记为未适配，**不缓存全 unknown 结果**（沿用 `probeCapabilities` 既有规则）。
2. **路径规则与 `ssh://` 身份分离，SFTP 路径格式必须真机核实。** 会话 cwd 与工作区记录继续使用 `ssh://<alias>/<abs>` 实际拼写（硬约束 4 不动）。adapter 只负责「远端裸路径」的拼接、父目录计算、分隔符归一与围栏比较键归一（Windows 盘符大小写、`\` vs `/` 统一规范化后再做词法前缀比较）。**Windows OpenSSH 的 SFTP 路径写法（盘符形式、正斜杠要求）与远端命令里的路径写法可能不同，两者在 adapter 里分成 `sftpPath()` 与 `shellPath()` 两个方法，禁止混用，且必须按真机实测结果写测试锚点。**
3. **临时可写根改为「按主机解析并核验的临时根」，写入围栏同步收窄/替换 `/tmp`。** 提供 `engine.tempRootOf(alias)`（或经 engine 注入给 fs/core 的解析函数）：
   - POSIX（含 BusyBox）默认仍是 `/tmp`，行为与现状完全一致；
   - Windows 从只读探测解析真实临时目录（如用户 TEMP），解析成功才作为该主机的临时可写根，解析失败/未探测到时该主机**只放开挂载根写入**，绝不回退放行 `/tmp` 或 `C:\` 根目录；
   - 写入围栏（`src/core/mode-gate.js` 与 `src/fs/remote-fs.js` 的临时根入口）改为接收调用方传入的「该会话主机已核验临时根」，**`core/mode-gate.js` 不反向 import engine**（保持依赖方向 lint 通过），跨主机临时根不得串用；父目录 `realpath` 落盘前检查照旧保留。
4. **命令包装、quoting 与终端启动全部走 adapter 接口。** 包括：`wrapExec({ command, cwd })`（替代固定 POSIX `cd ... &&` 拼接）、`quoteArg(value)`、`shellLaunch({ loginShell })`（POSIX 维持 `exec ...` 等价行为；Windows 按 `cmd` / `powershell` 输出启动序列，**适配不了安全 quoting 的命令形式宁可明确拒绝执行也不拼裸字符串**）、`terminalShellArgs()`。远端审批、命令审计、超时/取消、`outcome: 'unknown'` 语义全部沿用现有 `exec` 通道。
5. **能力词汇继续三态诚实，安装提示按 userland 给出。** `src/report/capabilities.js` 的自检表扩展 OS/环境信息展示；Windows 无 `sha256sum` 时 hash 探测优先走 PowerShell `Get-FileHash`（仅在确认 shell 支持时启用，否则 `sha256sum: undefined/false` 走现有未校验报告路径），`inotifywait` 在 Windows 直接标不适用并回落 polling；面板提示的安装命令按 `os`/`userland` 给对应提示（Windows 提示 winget/choco 或说明无需安装，POSIX 保持 apt/brew，BusyBox 提示 BusyBox 内建限制），**提示永不自动执行**。
6. **纯规则放 `core/`，探测与副作用放 engine/report，避免反向依赖。** 路径归一、比较键、quoting、命令包装的纯函数与 adapter 定义放新模块 `src/core/host-adapter.js`（不 import `src/` 内其它模块，只依赖 Node 内置 `path` 等，满足 `core/` 零内部依赖约束）；远端探测、缓存与连接复用接在 `src/engine/engine.js` 与 `src/report/capabilities.js`。现有超限大文件（`engine.js`、`remote-fs.js`）不做篇幅硬拆，只把可独立成职责的 adapter 逻辑放进新模块，新模块控制在体量软上限内。

## 复用

- 探测与缓存：`src/engine/engine.js` 的 `probeCapabilities`、`environmentOf`、`capabilities` / `environments` Map；`src/report/capabilities.js` 的 `TOOL_CAPABILITIES`、`selfCheck`、`selfCheckRows`。
- shell 与终端：`src/surface/shell.js` 的 `loginShell` 与持久 shell 管理、`src/patch/patch-terminal.js` 的登录 shell 启动拼接。
- 围栏与路径：`src/core/mode-gate.js` 写入围栏、`src/core/protocol.js` 的 `ssh://` 拼写与解析、`src/fs/remote-fs.js` 的写入围栏根集合与 `publishRename`（`posix-rename@openssh.com` 探测）。
- 传输与镜像：`src/transfer/transfer.js` / `packed.js` 的 `chooseTreeMode` 与暂存命名、`src/patch/patch-subprocess.js` 的 `MIRROR_ROOT` 镜像逻辑（非 POSIX 或临时根非 `/tmp` 时镜像逻辑必须同步适配或显式跳过并记诊断，不能写进 `/tmp` 冒充成功）。
- 测试替身：`tests/support/fake-sftp.mjs`、`tests/support/fake-channel-engine.mjs`、`tests/support/plugin-host.mjs`。

## 改造清单

1. 新建 `src/core/host-adapter.js`：三维环境类型、纯函数 adapter（POSIX / BusyBox / Windows-cmd / Windows-powershell 的 `sftpPath`、`shellPath`、`quoteArg`、`wrapExec`、`shellLaunch`、`tempRoot` 默认值与比较键归一）、`normalizeAdapterFacts(raw)`（缺字段给 `'unknown'`，绝不默认成可用）。
2. `src/engine/engine.js`：`probeCapabilities` 增加 OS / userland / 实际 shell 探测（POSIX 一次往返内完成，失败走独立最小二次探针）；新增 `adapterOf(alias)` 与 `tempRootOf(alias)` 缓存，随 `capabilities` 一起失效/清理（断开、停用、忘记主机时同步清除）；`stagingRoot` 保留静态兼容但内部新增实例级按 alias 取根的路径。
3. `src/core/mode-gate.js` 与 `src/fs/remote-fs.js`：把写入围栏中的硬编码 `/tmp` 改为「挂载根 + 该主机解析出的已核验临时根」；`ssh://` 路径与远端裸路径的转换经 adapter 的 `sftpPath`/`normalizeComparablePath`；`posix-rename` 不可用时沿用既有 rename 兜底。
4. `src/surface/shell.js`、`src/patch/patch-terminal.js`、`src/patch/patch-subprocess.js`：终端启动、持久 shell 启动与镜像根改走 adapter / `tempRootOf`；`src/index.js` 系统提示词里的临时目录与路径说明按挂载主机适配结果动态生成或改为不绑定具体路径的表述。
5. `src/transfer/packed.js` 与 `src/transfer/transfer.js`：`chooseTreeMode` 显式要求 `adapter.os === 'posix'` 才允许 packed；Windows 传输只走已适配的 SFTP per-file（含目录递归），hash verify 走 adapter 提供的 hash 命令或诚实报未校验。
6. 测试：
   - 纯单元套件（或扩展既有 `capabilities-smoke` / `mode-gate` 相关套件 + 新增 `tests/core/host-adapter-smoke.mjs`）：三维归一、路径比较键（盘符大小写、尾斜杠、`\` 与 `/`）、quoting 注入用例（空格、`&`、`$`、双引号、单引号、换行）、未解析临时根时围栏不放行任何系统临时目录、跨主机临时根不串用。
   - 扩展围栏与 remote-fs 套件：自定义临时根放行、未登记 `/tmp` 在 Windows adapter 下不再豁免（若该主机临时根不是 `/tmp`）、停用围栏不变。
   - 终端与 patch-subprocess 镜像测试同步覆盖非 `/tmp` 临时根与未知 OS 降级。
   - 若改动写入围栏或临时根判定，按仓库纪律补 `scripts/reverse/reverse-verify-<topic>.mjs`（把「临时根回退 `/tmp`」「不查 `tempRootOf` 直接放行」改回去后套件必须变红）。
7. 文档：`README.md` 配置/能力说明与 `/tmp` 描述、`docs/protocol.md`（远端裸路径与围栏临时根）、`docs/architecture.md`（适配层与依赖方向）、`docs/hosts.md`（Windows OpenSSH 已知边界）、`docs/troubleshooting.md`（探测失败/默认 shell 不符排查）、`CHANGELOG.md`（按新增/变更写结论+边界，不写 FF/40 等内部编号）。改完跑 `npm run build`（同步 `lib/`）与 `npm run check`。
8. 实施后按约定删除本任务书，落点登记进 `docs/FF/README.md` 与 `implemented-notes.md`，并从 `24-open-items.md` 移除 3.1（若 3.5 届时仍在 Future 表则保留）。

## 实施步骤

1. 先在 `src/core/host-adapter.js` 写纯函数与单测（不碰 SSH）：三维归一、Windows SFTP 与 shell 双路径写法、quoting、比较键、临时根兜底收窄。
2. 接 `engine.probeCapabilities` 与 `adapterOf` / `tempRootOf` 缓存，用假引擎验证 POSIX / BusyBox / Windows-cmd / Windows-powershell / 全 unknown 五类样本与缓存失效。
3. 改 `mode-gate` 与 `remote-fs` 临时根围栏并写反向验证，**确认现有 POSIX `/tmp` 用例全部原样变绿**（对存量用户零回归是这一步的硬门槛）。
4. 改持久 shell、终端启动、`patch-subprocess` 镜像根、传输 `chooseTreeMode` 与系统提示词。
5. **真机验收**：在真实 Windows OpenSSH 主机上跑通「挂载 → 列目录 → 读写保存文件（含目录外写入被围栏拒绝）→ exec（含带空格/中文/特殊字符参数与 cwd）→ 持久 shell → 集成终端」；BusyBox 环境验证 tar 判假与 per-file 降级。没有真机时真机项必须标「未验证」，不得用替身结果替代声称完成。
6. 更新全部文档、跑 `npm run build` 与 `npm run check` 全绿，按提交纪律本地提交（不推送）。

## 约束

- `ssh://` 实际拼写身份与 `processPath()` 行为不变；会话 cwd 与工作区存储格式不变。
- 写入围栏保持三道 fail-closed；临时根未核验成功时**只收窄不放宽**，任何路径的父目录 `realpath` 检查不省略；本机直通规则不扩大本地可写根。
- `core/` 零内部 import；`routes/` 不 import `engine/engine.js`；依赖方向检查（lint / graph-cycles）保持绿。
- 探测不到的 OS / userland / shell 一律 `'unknown'` / `undefined`，不猜 Windows shell 类型，不伪造工具存在。
- 不自动安装任何远端软件；不修改远端 OpenSSH 服务端配置或默认 shell；不改变现有 exec 工具输出 schema 与审计格式。
- 源码注释英文、文档简体中文；远端命令与终端不是沙箱的提示保留。

## 验收标准

- 存量 POSIX 主机（含 BusyBox userland 降级路径）测试与既有套件全部通过，`npm run build` 后 `check:lib`、`lint` 全绿。
- 纯逻辑与套件证明：Windows adapter 下 `sftpPath` 与 `shellPath` 分离正确、quoting 覆盖常见注入字符、未核验临时根时系统临时目录写入被 `FS_OUTSIDE_WORKSPACE` / `FS_SANDBOX_DENIED` 拒绝且跨主机不串根。
- 真机证据：Windows OpenSSH 上挂载、列目录、SFTP 读写、exec、持久 shell、终端六项闭环通过（附实际版本与默认 shell 记录）；BusyBox 真机或实测环境确认 `tar` 不走 packed 且自检提示不误导。
- 若真机或某环境缺失导致未验，实施记录明确列出未验证清单，状态只能记「部分完成」，不能删任务书冒充全验。

## 风险

- **Windows SFTP 路径与命令行路径不一致**：例如 OpenSSH for Windows 对盘符路径的特殊拼写，一旦 adapter 混用会写出双盘符路径；靠 `sftpPath`/`shellPath` 分离与真机测试锚点控制。
- **围栏放宽变漏洞**：把 `/tmp` 参数化时若允许传入任意目录或跨会话查错主机缓存，会破坏三道围栏；必须绑定「同一主机 alias + 探测缓存 + 未命中收窄」并有反向验证。
- **Windows 默认 shell 差异**：用户可给 sshd 配 `cmd` 或 `powershell`，持久 shell 的分隔符/提示符解析在两种 shell 下差异很大，持久 shell 若无法可靠判定命令完成边界，宁可首期限定 exec 明确报「持久 shell 暂不支持该 shell」，也不要输出半截命令冒充完成。
- **改造面跨 core / fs / engine / patch**：必须按步骤 1→4 分层推进并每步跑受影响套件，避免一次性大改后围栏回归难以定位。

## 明确不做（首期）

- 不做完整 Windows 批量传输加速（packed tar、tar 流式目录下载）与 Windows 原生 inotify 等价推送；只做诚实降级与 per-file。
- 不做非 Windows/非 POSIX 的更多 OS（如 macOS 远端专有能力、BSD 特有 watch，macOS/BSD 现有 POSIX 路径继续按现状维护，本任务不另开 fswatch 后端——沿用 FF/18 判定）。
- 不改 `~/.ssh/config`、不引入系统 `ssh` 后端（那是已判定不做的 FF/33）、不引入新的 npm 运行时依赖。
