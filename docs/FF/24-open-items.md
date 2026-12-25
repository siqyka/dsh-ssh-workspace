# FF/24 · 未做清单

> 状态：**清单页，不是任务书**（2026-12-21）。只登记目前仍没有做的事项；是否立项、何时开工由用户拍板。已排期任务书沿用各自优先级，复杂度与前置见各条目；Future 项只在对应触发条件出现时另立任务。
> 本文不重复方案细节，也不预先决定触发条件未到的项；方案原文在任务书里，链接见每一条。

## 一、已排期、尚未实施的功能任务书

来自 [docs/FF/README.md](./README.md) 的「功能任务书（21 待实施）」。这些任务书不是「触发才立项」的 Future 项。

| # | 工作流 | 优先级 / 复杂度 | 前置 | 任务书 |
| --- | --- | --- | --- | --- |
| 21 | 本地文件夹拖入远端文件树：递归展开 + 相对路径保留 + 空目录补 `POST /mkdir`，文件仍走现有分片上传 | P1 / 低 | 无 | [21-folder-drop-upload-prompt.md](./21-folder-drop-upload-prompt.md) |

路线图口径（[docs/FF/README.md](./README.md)）：**近期** 21；**远期** 为 FF/22 阶段 3 的 Future 触发项。

## 二、触发条件未到的 Future 项（未立项）

按设计不预先实现，只有对应需求或测量证据出现时才另立任务。下列项**目前都没有开工**，不是欠账。

### FF/22 · 阶段 3

下列 3.1、3.4–3.5 仍是未立项的 Future 项（3.1 原与 FF/19 共用调查结论）。原 3.3（Append-only Audit）已于 2026-12-19 完成并删除任务书，不再列在未立项清单中。

| # | 事项 | 现状 | 启动条件（原文口径） |
| --- | --- | --- | --- |
| 3.1 | Host Capability Adapters：在 `probeCapabilities` / `capabilities.js` 与路径、暂存、执行假设之上，把 POSIX、Windows OpenSSH、BusyBox 的能力差异收敛为 adapter | 未立项（无 adapter / 远端 OS 探测；staging 根硬编码 `/tmp`，路径按 POSIX 归一） | Windows OpenSSH 真机需求；先做挂载 / 列目录 / 终端最小闭环，再谈批量传输优化 |
| 3.4 | 可重复性能基线：先校准测量工具，再建立 100 / 1000 / 10000 文件的传输与刷新基线 | 未立项（无可重复测量工具与基线；2.2 的 1000 文件测量并入本项） | 真实性能瓶颈；只有数据证明瓶颈后才考虑缓存、预取或增量索引 |
| 3.5 | 插件契约测试：把 FX/01 的形状探测扩展为可插拔契约套件（真实装配 / peer stubs / 最小宿主三种植入） | 未立项（三种植入已零散存在，但 `assertHostShapes` 尚无调用者） | 宿主契约漂移；让每次宿主升级都能回答「哪个接缝坏了」 |

来源：原 FF/22 路线图（文档已删除；完成记录见 [implemented-notes.md](./implemented-notes.md)）。

## 三、候选功能（2026-12-21 对照，2026-12-24 增补原 v0.4.6 审查 Future Roadmap；13 条已有任务书，未排期）

来自对 aogg/dsh-ssh-workspace 分叉与 flymysql/dsh-remote 2.0.1 的对照；C10–C15 来自原 v0.4.6 审查报告第 6 节 Future Roadmap（该报告已处理完毕并删除，记录见 [docs/FX/implemented-notes.md](../FX/implemented-notes.md)；2026-12-24 用户明确要求补进本清单）。只是候选，不代表排期，是否立项由用户拍板。其中 C16 已于 2026-12-24 在分支实现（待真机验收 / 发版），C2、C11 已于 2026-12-25 判定不做；其余 C1、C3–C10、C12–C15 已于 2026-12-25 写成任务书（FF/27–FF/39），仍未排期。

| # | 候选功能 | 现状与依据 | 建议形态与成本 |
| --- | --- | --- | --- |
| C1 | 跳板机链面板配置 | 引擎与存储已支持 ProxyJump（`src/hosts/hosts.js` 的 `parseJumpChain`、`src/hosts/store.js` 的 `proxyJump: []`），但主机表单没有该字段，只能手改 `dsh-ssh.json` | 主机编辑器加有序「跳板机链」行（选已有别名或填 `user@host:port`），复用 `parseJumpChain` / `checkJumpChain`；卡片显示「经 A → B」。成本低，优先 |
| C3 | `ssh_workspace_exec` 超时转后台 | `timeoutMs`（默认 60 s）到期直接终止并置 `timedOut`；显式 `run_in_background` 才走 `startBackgroundExec`（`src/surface/tools.js`） | 先把命令登记为后台任务，等待超时不 abort，返回 `jobId` 与 `promoted: true`，交既有 `job_output` / `job_kill`；取消仍可终止；把远端通道 timeout 与本次等待预算分开，不改变「断线结果未知」语义。成本低到中 |
| C4 | 已存转发行内编辑 + 逐条自动重连 | 已存映射只有开启 / 关闭 / 删除，改端口要删了重建；`forwardSettings.autoStart` 是全局开关（`src/client/forwards/index.js`） | 行内编辑（运行中先 close、保存后按新配置重开，失败保留旧配置）；逐条自动重连并迁移旧全局偏好；反向转发首次勾选加远端监听确认。成本低到中 |
| C5 | `文件:行号` 与编译诊断跳转 | 预览 / 编辑器有行号与查找，但打开路由无 `line` 参数；`ssh_workspace_exec` 只回 stdout/stderr/exitCode | 打开协议加 `line/col`，编辑器滚到该行并高亮；解析常见诊断格式（gcc/clang、tsc）映射到会话工作区路径。成本中；先确认宿主是否已有 `file:line` 链接入口 |
| C6 | 远端技能写后即时失效 + 可选 HOME 根 | 远端技能已有（默认关、按主机白名单、一层深、64 KiB / 5 s、realpath 围栏），但缓存只有 5 分钟 TTL、只在挂载 / 停用 / 注册销毁时清（`src/surface/remote-skills.js`）；根只在会话 cwd 下 | create / rename / delete / 写文件落地后立即 `invalidate()`；另加默认空、opt-in 的 `remoteUserSkillDirs`，以登录用户 HOME 为边界。成本低到中 |
| C7 | 每主机备注（小形态） | 只有 hosts 的 `description` / `tags` 与默认关闭的远端技能，没有按主机的经验备注 | 只做本机按主机一份 Markdown 备注，面板可编辑，默认关闭，只注入 cwd 属于该主机已挂载工作区的会话，写前用现有脱敏规则拦密钥形状；不做跨机同步。成本低到中，需产品拍板 |
| C8 | 每主机显式选择系统 OpenSSH 后端 | 仅 ssh2；支持直连与 ProxyJump，ProxyCommand 明确拒绝；认证仅 key / password / agent | 每主机显式启用、默认 ssh2，绝不因 `~/.ssh/config` 有 ProxyCommand 自动切系统 ssh（守住「配置是数据」）；先覆盖 exec / shell / terminal，SFTP 与转发二期。需求出现前不做；工程大 |
| C9 | 面板与工作区小项 | 新建对话框总是从登录目录开始；未归属主机工作区兜底、名称自动跟随目录、主机默认目录可浏览选择、主机别名标签均未做 | 按需逐项评估，每项成本低到中。Windows 远端方向见第二节 3.1 |
| C10 | 凭据存储升级到 OS 级保险箱 | 凭据密钥与密文同目录（`dsh-ssh.key` 挨着 store），文件加密防「翻文件」不防「读目录」；原 v0.4.6 审查 §2 列为 Medium 设计权衡（Roadmap 1） | Windows DPAPI / macOS Keychain / libsecret 作为可选依赖，失败回退当前文件加密；首次启用时透明迁移现有密文，配 `keychain` / `migrate` 入口。2026-12-24 因确认「会分发给不可信网络用户」由「判定不做」重开为候选（原触发条件「宿主提供统一凭据服务」不再是唯一路径，见 [docs/FF/README.md](./README.md)「判定不做」表）；成本中到高 |
| C12 | SFTP 多路复用与并发传输 | 当前单连接串行 chunk（256KB）；连接池与 `read-window` / `byte-window` 已存在 | 连接池上开第二条 SFTP 会话专供大文件传输，配合断点续传做真正并行；建议等 3.4 可重复性能基线或真实瓶颈证据出现后再谈；成本中到高 |
| C13 | OpenSSH 配置兼容性收敛 | 顶部全局段继承、`Include` 展开与 `ProxyJump` 多跳已实现；与 `ssh -G` 的黄金对齐未做；保持「明确子集 + 显式报告」 | 用 `ssh -G` 作事实校验器做黄金测试，只修真实差异；需求驱动，不追全量 `ssh_config` 语义（见「判定不做」）；任务书 [FF/37](./37-openssh-config-convergence-prompt.md)；成本中 |
| C14 | 结构化可观测性（OpenTelemetry 风格 span） | 诊断环 40 条 + append-only 命令审计已就位；排障靠读脱敏文本 | 导出 connect / exec / transfer 的 span，让排障从文本升级为结构化检索；本机导出、默认不向外部上报；成本中到高 |
| C15 | 传输完整性校验 | 手写 tar/zip 靠测试 fixture 钉住字节格式；分片传输依赖 TCP 与 SFTP 的完整性 | zip writer 补 data-descriptor 的签名校验路径测试，并对接系统 `unzip -t` 做反向验证的 CI 化（复用已有 `reverse-verify-*` 脚本模式）；成本中 |
| C16 | 编辑工作区并列多远端目录 + 跨根/跨主机写授权 | **已实施（分支，待真机验收 / 发版）**：裸 DSH 的 `Environments.setResources` / `unavailable` 用本机 realpath+stat 拒绝 `ssh://`，但插件三层桥接已让它们对已挂载远端目录生效；真正缺口是 `workspace.dialogs.directoryFlow` 入口、挂载前置与 `workspaceWriteScopeRefusal` 单根限制；本地/远端混用与二选一菜单已判定先不做 | 已按路线 B 落地（方案见 [26-multi-remote-workspace-directories.md](./26-multi-remote-workspace-directories.md)）：编辑工作区多远端目录、远端图标角标、租约对账与 `workspace-write` 附加授权根 |

### 候选任务书（2026-12-25 写成，未排期）

以下任务书只是候选功能的成形方案，是否立项、何时开工仍由用户拍板：

- C1 跳板机链面板配置 → [FF/27](./27-jump-host-chain-panel-prompt.md)
- C3 `ssh_workspace_exec` 超时转后台 → [FF/28](./28-exec-timeout-background-prompt.md)
- C4 已存转发行内编辑 + 逐条自动重连 → [FF/29](./29-forward-inline-edit-autoreconnect-prompt.md)
- C5 `文件:行号` 与编译诊断跳转 → [FF/30](./30-file-line-diagnostic-jump-prompt.md)
- C6 远端技能写后即时失效 + 可选 HOME 根 → [FF/31](./31-remote-skills-invalidation-home-roots-prompt.md)
- C7 每主机备注 → [FF/32](./32-per-host-notes-prompt.md)
- C8 每主机显式选择系统 OpenSSH 后端 → [FF/33](./33-system-openssh-backend-prompt.md)
- C9 面板与工作区小项 → [FF/34](./34-panel-workspace-small-items-prompt.md)
- C10 凭据存储升级到 OS 级保险箱 → [FF/35](./35-os-keychain-credentials-prompt.md)
- C12 SFTP 多路复用与并发传输 → [FF/36](./36-sftp-multiplex-concurrency-prompt.md)
- C13 OpenSSH 配置兼容性收敛 → [FF/37](./37-openssh-config-convergence-prompt.md)
- C14 结构化可观测性（OpenTelemetry 风格 span） → [FF/38](./38-structured-observability-spans-prompt.md)
- C15 传输完整性校验 → [FF/39](./39-transfer-integrity-verification-prompt.md)

不列为候选（与本仓库定位或既有判定冲突）：自建 IDE、镜像副本与 `rw_*` 工具层、工作台产品层（AI 活动视图 / 快照 / 任务与并行工作树 / LSP / DAP）、共享记忆跨机同步与常驻提示词注入、自更新、改写 `~/.ssh/config`、远端 Git 写闭环、断线恢复运行中的命令等。原在这条里的「系统钥匙串」已因 2026-12-24 的答复移出，改为 C10。

2026-12-25 判定不做（不排期、不维护对应方案，见 [docs/FF/README.md](./README.md)「判定不做」）：**C2 最近远程目录**（每主机记住最近挂载 / 浏览的远端目录并在新建对话框首屏列出）、**C11 补丁层的上游化**（推动 `@deepseek-ai/dsh` 提供官方扩展点以逐块退役 `lib/patch/patch-*.js`）。原条目内容与依据已从候选表移出，编号保留不复用。

## 四、不是待办（避免误读）

- **FF/23 F5 是跟踪信号，不是欠账**：`projection-real` 的 UPSTREAM-1 断言按设计会在上游修掉 `refine(isAbsolute)` 时变红，届时按 `DELETE_THE_WORKAROUND` 记号删分支，而不是改断言迁就。
- **FF/22「非目标」与既有「判定不做」不重开**：不整体 TypeScript 重写、不引入整包构建链（已完成的 [FX/12](../FX/implemented-notes.md#fx12-全量源码迁移到-src2026-12-23) 仅做 `src/` → `lib/` 逐文件构建与客户端 esbuild 产物，不与此冲突）、不自实现完整 `ssh_config` 语义、不做远端命令沙箱、不承诺断线恢复运行中命令；FF 14、16–19 已判定不做 / 废弃并记入 [docs/FF/README.md](./README.md)「判定不做」。

## 相关

- [docs/FF/README.md](./README.md) — 工作流索引与完成范围
- [21-folder-drop-upload-prompt.md](./21-folder-drop-upload-prompt.md) — 待实施任务书
- [26-multi-remote-workspace-directories.md](./26-multi-remote-workspace-directories.md) — 多远端目录与跨根写授权的修改计划（已实施，待真机验收 / 发版）
- [implemented-notes.md](./implemented-notes.md) — 各工作流实施取舍
- [docs/FX/README.md](../FX/README.md) — 已确认的问题（P34–P36、P38 已于 2026-12-22 实施，任务书已删除；P37 不实施）
- [docs/FX/implemented-notes.md](../FX/implemented-notes.md) — 各问题修复实施记录（含 FX/12 全量源码迁移）
