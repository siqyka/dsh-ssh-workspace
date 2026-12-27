# FF/24 · 未做清单

> 状态：**清单页，不是任务书**（2026-12-21）。只登记目前仍没有做的事项；是否立项、何时开工由用户拍板。已排期任务书沿用各自优先级，复杂度与前置见各条目；Future 项只在对应触发条件出现时另立任务。
> 本文不重复方案细节，也不预先决定触发条件未到的项；方案原文在任务书里，链接见每一条。

## 一、已排期、尚未实施的功能任务书

- **[FF/40](./40-host-capability-adapters-prompt.md)**：远端主机能力适配层（FF/22 阶段 3.1，POSIX / BusyBox / Windows OpenSSH）。2026-12-27 用户指定先写任务书，当前状态「已排期、待实施」；原 3.1 已从下方「二、触发条件未到的 Future 项」表移入本节（范围按任务书收敛为首期最小闭环，需真 Windows OpenSSH 真机验收）。
- **[FF/41](./41-file-tree-git-status-marks-prompt.md)**：文件树 Git 状态标记（本机与 `ssh://` 工作区通用的只读单字母徽标 M/A/D/R/U/!，扩展既有 marks chunk 做 DOM 装饰，读取复用 `subprocess.spawn` 本机/SSH 分流）。2026-12-27 用户按截图要求并指定写方案放 FF，当前状态「已排期、待实施」；只读展示，不重开 FF/14 的 Git 写操作闭环。

其余原已排期项（21、27、30、31、37）均已完成并随 0.4.9 发布，任务书已按约定删除（落点见 [README.md](./README.md) 与 [implemented-notes.md](./implemented-notes.md)）；原候选 33、38 两份任务书已于 2026-12-27 判定不做并删除（见下方「三、候选功能」）。

路线图口径（[docs/FF/README.md](./README.md)）：**近期** 已排期待实施为 FF/40 与 FF/41（其余原近期项均已随 0.4.8 / 0.4.9 发布）；**远期** 为 FF/22 阶段 3 的 Future 触发项。

## 二、触发条件未到的 Future 项（未立项）

按设计不预先实现，只有对应需求或测量证据出现时才另立任务。下列项（除已另立为 FF/40 的 3.1 与已于 2026-12-27 完成的 3.5 外）**目前都没有开工**，不是欠账。

### FF/22 · 阶段 3

下列 3.4 仍是未立项的 Future 项。原 3.1 已于 2026-12-27 另立任务书 [FF/40](./40-host-capability-adapters-prompt.md)（移入上方第一节）；3.5（插件契约测试）已于 2026-12-27 实施完成（落点见 [implemented-notes.md](./implemented-notes.md)），原 3.3（Append-only Audit）已于 2026-12-19 完成并删除任务书。

| # | 事项 | 现状 | 启动条件（原文口径） |
| --- | --- | --- | --- |
| 3.4 | 可重复性能基线：先校准测量工具，再建立 100 / 1000 / 10000 文件的传输与刷新基线 | 未立项（无可重复测量工具与基线；2.2 的 1000 文件测量并入本项） | 真实性能瓶颈；只有数据证明瓶颈后才考虑缓存、预取或增量索引 |

来源：原 FF/22 路线图（文档已删除；完成记录见 [implemented-notes.md](./implemented-notes.md)）。

## 三、候选功能（原 C1–C16：11 条已实施并发布、5 条已判定不做，当前无待立项候选）

来自对 aogg/dsh-ssh-workspace 分叉与 flymysql/dsh-remote 2.0.1 的对照；C10–C15 来自原 v0.4.6 审查报告第 6 节 Future Roadmap（该报告已处理完毕并删除，记录见 [docs/FX/implemented-notes.md](../FX/implemented-notes.md)；2026-12-24 用户明确要求补进本清单）。只是候选，不代表排期，是否立项由用户拍板。其中 C16 已于 2026-12-24 实现并随 0.4.9 发布，C2、C11 已于 2026-12-25 判定不做，C7 已于 2026-12-26 判定不做（原 FF/32 任务书已删除），C8、C14 已于 2026-12-27 判定不做（原 FF/33、FF/38 任务书已删除）；其余 C1、C3–C6、C9、C10、C12、C13、C15 已于 2026-12-25 写成任务书（FF/27–FF/39），其中 C3/C4/C9/C10 已随 0.4.8 发布，C1/C5/C6/C12/C13/C15 已随 0.4.9 发布（2026-12-27）。至此 16 条候选全部有结论。

| # | 候选功能 | 现状与依据 | 建议形态与成本 |
| --- | --- | --- | --- |
| C1 | 跳板机链面板配置 | **已随 0.4.9 发布（2026-12-27）**：主机编辑器「高级选项」可有序编辑跳板机链并预览，保存与测试共用 `proxyJump` 数组，路由与存储层复用 `parseJumpChain` / `checkJumpChain` 规范化校验，卡片显示「经 A → B」；未登记自定义跳点按显式 `user@host:port` 走 agent 直连 | 已落地于 `src/hosts/hosts.js`、`src/hosts/store.js`、`src/routes/hosts.js`、`src/engine/engine.js`、`src/client/dialogs/index.js`、`src/client/panel/host-card.js` |
| C3 | `ssh_workspace_exec` 超时转后台 | **已随 0.4.8 发布（2026-12-26）**：有 jobs 与归属且预算为正时，`timeoutMs` 成为等待预算，超预算转后台返回 `jobId` 与 `promoted: true`；无 jobs / 无归属 / 非正预算仍内联超时终止 | 已落地于 `src/surface/tools.js` |
| C4 | 已存转发行内编辑 + 逐条自动重连 | **已随 0.4.8 发布（2026-12-26）**：行内编辑失败回滚旧配置；逐条 `autoStart` 替代全局开关并在文件锁内一次性迁移；反向转发首次打开确认远端监听 | 已落地于 `src/forward/forward.js`、`src/routes/forwards.js`、`src/client/forwards/index.js` |
| C5 | `文件:行号` 与编译诊断跳转 | **已随 0.4.9 发布（2026-12-27）**：`ssh_workspace_exec` 内联结果新增可选 `diagnostics` 数组（GCC/Clang 与 tsc 格式解析、上限 200 条、消息脱敏保留路径，`render` 追加最多 50 行纯文本列表）；`openFilePreview(sessionId, path, { line, col })` 支持行定位滚动与高亮，聊天 `ssh://` 链接右栏回退标签时也传行号；不新增宿主补丁，`render` 不伪造可点击链接 | 已落地于 `src/core/compiler-diagnostics.js`、`src/surface/tools.js`、`src/client/editor/core.js`、`src/client/editor/editor-panel.js`、`src/client/fileview/index.js`、`src/client/entry/preview.js` |
| C6 | 远端技能写后即时失效 + 可选 HOME 根 | **已随 0.4.9 发布（2026-12-27）**：面板创建 / 重命名 / 删除、编辑器保存、上传与分片发布落盘成功后经 `noteWrite` 精准失效（仅路径落在该主机当前配置技能根内才清缓存并通知宿主重建注册，普通写与失败写不触发）；新配置 `remoteUserSkillDirs`（默认空）把登录用户 HOME 下的相对目录追加为技能根，HOME 只读探测按主机缓存，探测失败降级并记诊断，读取围栏只扩到配置目录本身 | 已落地于 `src/surface/remote-skills.js`、`src/index.js`、`src/routes/routes.js`、`src/routes/entries.js`、`src/routes/text.js`、`src/routes/transfers.js` |
| C9 | 面板与工作区小项 | **已随 0.4.8 发布（2026-12-26）**：主机 `defaultDir` 与只选浏览、新建目录失败回退、名称跟随、缺失主机别名兜底、卡片 `title` | 已落地；Windows 远端方向见第二节 3.1 |
| C10 | 凭据存储升级到 OS 级保险箱 | **已随 0.4.8 发布（2026-12-26）**：面板「凭据保险箱」或 `POST /vault` 可把主密钥迁入 Windows DPAPI / macOS Keychain / Linux libsecret 或迁回文件；密文格式不变，OS 模式缺密钥 fail-closed | 已落地于 `src/hosts/secret-vault.js`、`src/hosts/store.js`、`src/routes/vault.js` |
| C12 | SFTP 多路复用与并发传输 | **已随 0.4.9 发布（2026-12-27）**：单文件字节流走惰性 `transferSftp` 会话（打开失败不回退 control），`transferConcurrency` 默认 1 保持串行、可配 1–4 按连续完成前缀并发与续传 | 已落地于 `src/engine/engine.js`、`src/transfer/transfer.js` |
| C13 | OpenSSH 配置兼容性收敛 | **已随 0.4.9 发布（2026-12-27）**：新增 `ssh -G -F` 黄金对比套件逐字段核对插件支持子集（hostname / user / port / identityfile / forwardagent / compression / proxyjump），对比内未发现 bug 类差异；通配符与 `Match` 块不贡献身份等有意差异、`ProxyCommand` / `Match exec` 拒绝与 deferred 判据全部落进 `docs/hosts.md` 的支持表，反向脚本补钉 first-wins / `none` / `~` 展开契约 | 已落地于 `tests/hosts/ssh-config-golden-smoke.mjs`、`scripts/reverse/reverse-verify-config-subset.mjs`、`docs/hosts.md` |
| C15 | 传输完整性校验 | **已随 0.4.9 发布（2026-12-27）**：补 data descriptor 与 ZIP64 字节级断言、无签名描述符读取验证、Python `zipfile` 与系统 `unzip -t` 外部校验（CI 缺 `unzip` 即失败），并修正反向验证脚本源码锚点 | 已落地于 `tests/transfer/archive-smoke.mjs`、`scripts/reverse/reverse-verify-archive.mjs`、CI |
| C16 | 编辑工作区并列多远端目录 + 跨根/跨主机写授权 | **已随 0.4.9 发布（2026-12-27）**：裸 DSH 的 `Environments.setResources` / `unavailable` 用本机 realpath+stat 拒绝 `ssh://`，但插件三层桥接已让它们对已挂载远端目录生效；真正缺口是 `workspace.dialogs.directoryFlow` 入口、挂载前置与 `workspaceWriteScopeRefusal` 单根限制；本地/远端混用与二选一菜单已判定先不做 | 已按路线 B 落地：编辑工作区多远端目录、远端图标角标、租约对账与 `workspace-write` 附加授权根 |

### 候选任务书处理结果

原写成的 11 份候选/已排期任务书（21、27、28、29、30、31、34、35、36、37、39，对应 C1、C3–C6、C9、C10、C12、C13、C15）均已实施并发布：C3/C4/C9/C10 随 0.4.8 发布，其余随 0.4.9 发布（2026-12-27）。任务书已按约定全部删除，落点见 [README.md](./README.md)「已完成的工作流」表；C16 对应 FF/26 方案文件亦已随实施发布删档。

2026-12-27 判定不做（不排期、不维护对应方案，理由见 [docs/FF/README.md](./README.md)「判定不做」）：**C8 每主机显式选择系统 OpenSSH 后端**（原 FF/33）、**C14 结构化可观测性（OpenTelemetry 风格 span）**（原 FF/38）。两份任务书已删除，编号保留不复用。

不列为候选（与本仓库定位或既有判定冲突）：自建 IDE、镜像副本与 `rw_*` 工具层、工作台产品层（AI 活动视图 / 快照 / 任务与并行工作树 / LSP / DAP）、共享记忆跨机同步与常驻提示词注入、自更新、改写 `~/.ssh/config`、远端 Git 写闭环、断线恢复运行中的命令等。原在这条里的「系统钥匙串」已因 2026-12-24 的答复移出，改为 C10。

2026-12-25 判定不做（不排期、不维护对应方案，见 [docs/FF/README.md](./README.md)「判定不做」）：**C2 最近远程目录**（每主机记住最近挂载 / 浏览的远端目录并在新建对话框首屏列出）、**C11 补丁层的上游化**（推动 `@deepseek-ai/dsh` 提供官方扩展点以逐块退役 `lib/patch/patch-*.js`）。原条目内容与依据已从候选表移出，编号保留不复用。

2026-12-26 判定不做（同上）：**C7 每主机备注 / 经验笔记**（原 FF/32：按主机一份 8 KiB Markdown 经验备注、默认关闭并只注入该主机工作区会话的模型系统提示词）——主机已有的 `description` 备注与 `tags` 已满足区分主机的需要，不再引入第二套备注与提示词注入配置。任务书已删除，编号保留不复用。

## 四、不是待办（避免误读）

- **FF/23 F5 是跟踪信号，不是欠账**：`projection-real` 的 UPSTREAM-1 断言按设计会在上游修掉 `refine(isAbsolute)` 时变红，届时按 `DELETE_THE_WORKAROUND` 记号删分支，而不是改断言迁就。
- **FF/22「非目标」与既有「判定不做」不重开**：不整体 TypeScript 重写、不引入整包构建链（已完成的 [FX/12](../FX/implemented-notes.md#fx12-全量源码迁移到-src2026-12-23) 仅做 `src/` → `lib/` 逐文件构建与客户端 esbuild 产物，不与此冲突）、不自实现完整 `ssh_config` 语义、不做远端命令沙箱、不承诺断线恢复运行中命令；FF 14、16–19 已判定不做 / 废弃并记入 [docs/FF/README.md](./README.md)「判定不做」。

## 相关

- [docs/FF/README.md](./README.md) — 工作流索引与完成范围
- [implemented-notes.md](./implemented-notes.md) — 各工作流实施取舍
- [docs/FX/README.md](../FX/README.md) — 已确认的问题（P34–P36、P38 已于 2026-12-22 实施，任务书已删除；P37 不实施）
- [docs/FX/implemented-notes.md](../FX/implemented-notes.md) — 各问题修复实施记录（含 FX/12 全量源码迁移）
