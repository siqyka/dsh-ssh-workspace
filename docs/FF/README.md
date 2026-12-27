# docs/FF —— 已完成工作流的索引

> 定位：**已完成工作流的索引**。这个目录原先放的是待实施的设计方案（`NN-<topic>.md`）与一次性任务书（`NN-<topic>-prompt.md`）；按约定，实施完成后任务书删除，只留下表里的落点与 [implemented-notes.md](./implemented-notes.md) 的实施记录；21/27/28/29/30/31/34/35/36/37/39 以 O 前缀保留。配套的**问题**任务书在 [docs/FX](../FX/README.md)，两边依赖关系见 FX 索引「依赖关系」一节。
>
> 时间线：01–12（2026-11-28 前，含 11/12 两份已删指针页）→ 13、15、20（2026-11-29）→ 16–18 废弃（2026-12-07）→ 22 阶段 0–2（2026-12-05，M3 留作 Future）→ 23（2026-12-13 至 12-16，含 Future F2–F5，F5 保持跟踪）→ 25（2026-12-19）→ 14、19 判定不做、24 未做清单（2026-12-21）→ 26（2026-12-24，已在分支实现，待真机验收 / 发版）→ 27–39 候选任务书（2026-12-25，其中 11 份已实施并以 O 前缀保留）→ 0.4.8 发布（2026-12-26，仅 main 的 O28/O29/O34/O35 等）→ 21、27、31、37 在 ff-batch1 分支完成（2026-12-26，未发布）→ 30 在 `ff30-diagnostic-jump` 分支完成并已合入 `ff-batch1`（2026-12-26，未发布）。**26/C16 与 O36/O39 已在 `ff-26-multi-remote-workspace` 分支实现并合并 0.4.8 发版提交，O21、O27、O30、O31 与 O37 已在 `ff-batch1` 分支（O30 随合并进入），均未随 0.4.8 发布**；当前无已排期未实施的功能任务书；33、38 共 2 份是 FF/24 候选功能的成形任务书，是否立项由用户拍板；32（C7 每主机经验备注）已于 2026-12-26 判定不做并删除任务书。
>
> 行号会漂，按这里给出的文档与小节找，不要按旧任务书里的行号定位。

## 文档索引

| 文件 | 内容 | 状态 |
| --- | --- | --- |
| [README.md](./README.md) | 本页：已完成工作流落点表、33/38 候选任务书、宿主事实、判定不做 | 完成 |
| [implemented-notes.md](./implemented-notes.md) | 各工作流实施记录：取舍、反向验证、未验证清单 | 完成 |
| [24-open-items.md](./24-open-items.md) | 未做清单：21、FF/22 阶段 3 Future 项、候选功能 | 清单页 |
| [26-multi-remote-workspace-directories.md](./26-multi-remote-workspace-directories.md) | 路线 B 细化方案（已在 ff-26 分支实施，未随 0.4.8 发布，待真机验收 / 发版）：仅远端工作区可并列多个远端目录（本地不干涉、不做混用与二选一），含三层桥接复核、改名后的远程文件夹弹层与挂载前置、远端图标、授权根集合、按需兜底与反向验证 | 已完成（分支，未随 0.4.8 发布） |
| [27–39 候选任务书](#候选功能任务书未排期o-前缀已实施) | FF/24 候选 C1、C3–C10、C12–C15 的任务书：11 份 O 前缀中 4 份（O28/O29/O34/O35）已随 0.4.8 发布，其余 7 份（O21/O27/O30/O31/O37 在 ff-batch1、O36/O39 在 ff-26）已完成未随 0.4.8 发布；其余 2 份未排期（C2、C7、C11 已判定不做） | 4 份已随 0.4.8 发布 / 7 份分支未发布 / 2 份未排期 |

## 已完成的工作流

| # | 工作流 | 落点 |
| --- | --- | --- |
| 01 | 裸检出上能跑远端读写（测试支撑） | `tests/support/fake-sftp.mjs`、`tests/support/plugin-host.mjs`、`tests/support/render.mjs`；03 的验收基线 |
| 02 | 权限语汇（默认关闭、主机白名单、写围栏、审计不写内容） | `src/core/mode-gate.js`、`src/fs/remote-fs.js`、`src/engine/engine.js` 底部 |
| 03 | 右侧文件树的文件编辑（读/写/改三条路由、`version` + `revision` 双校验、远端与本地同一条路由） | `docs/ui.md` 的「文件编辑」一节；`docs/features.md` 二之「在浏览器里编辑」 |
| 04 | 代码拆分（去重、`statusTool` 三段分离、`routes` 按资源域拆模块、watch 集群独立、`client.js` 按懒渲染边界拆 chunk） | `CHANGELOG.md` 的 0.4.0「变更」与 0.4.8「变更」对应条目（client.js 按层拆 chunk、`lib/` 按能力域重组及源码迁入 `src/`）；client chunk 的宿主能力（同步 `require` 不可、`require.async` 可用、命名 `client.<name>.js`、`load` 注册、按插件目录同名文件取）与拆分边界见下方「客户端 chunk 的宿主事实」 |
| 05 | 同功能模块合并（16 组，`src/` 83 → 57 个模块） | `CHANGELOG.md` 的 0.3.6「变更」一节（含合并带出的两处真缺陷）；「搬家会让检查静默变松」的四处修正见 `CHANGELOG.md` 对应已发布版本条目 |
| 06 | 文件系统与编辑器的参照取舍（对照第三方 side-bar 实现：4 条必做缺陷、4 条纯优化、5 条明确不做） | `CHANGELOG.md` 的 0.4.0 对应条目（冲突基线、watcher 上限、`beforeunload`、编码读写、文件内查找、确定性排序、单例折叠、只读分页）；`docs/ui.md` 的「文件编辑」一节 |
| 07 | 右侧文件树的「新建文件」（远端目录行 + 远端空白处 + 本地空白处；`POST /create-file` 独占创建，0 字节，不自动打开） | `docs/features.md` 的「新建文件」一行、`docs/ui.md` 的行菜单与空白处菜单两节；`CHANGELOG.md` 的 0.4.0「新增」条；`tests/client/mutations-smoke.mjs` 与 `tests/client/tree-gestures-smoke.mjs` |
| 08 | 文件树菜单改成「数据模型 + 宿主渲染」——**已否决**：同一份模型交给宿主画之后，本地工作区的右键长着宿主的壳、远端工作区长着插件的，同一个手势两张脸。最终选择是删掉宿主那条渲染器，只留自绘 | `docs/ui.md` 的「行菜单、重命名与删除」一节；`docs/architecture.md` 的客户端半边；`CHANGELOG.md` 的 0.4.0「变更」对应条 |
| 09 | 剩余工作（2026-11-23 全仓审查） | R-01…R-10 已修 / 已落地，落点在 `CHANGELOG.md` 的 0.4.0「修复」与 `docs/development.md` 的套件表；R-11（读窗口 512 KiB A/B）需真机 WAN 测量，按方案约定不盲改常量，保留 `src/fs/read-window.js` 的 256 KiB；「不再做」判定见下方 |
| 10 | 前端表现层重构（`--sshwsp-*` 令牌契约 + 视觉语言，风格参照 dsh-opencode-go；修掉 9 个假 token、62 个游离色字面量、散乱的圆角/字号/间距/z-index、缺失的交互态与浅色层） | `docs/ui.md` 的「表现层：一套令牌契约」一节；`docs/development.md` 的 `presentation-tokens-smoke` 套件说明与反向验证一节；`tests/client/presentation-tokens-smoke.mjs`、`scripts/reverse/reverse-verify-presentation.mjs`；真机视觉走查清单在 `docs/manual-test-checklist.md` 的「表现层 / 视觉」组 |
| 11 | **已实施（①–⑤ 全部）**：①设置「展示文件」（开关控制两个目录对话框是否显示不可选的文件行）：`preferences.showFiles`（`POST /preferences` + `/status`），两个 picker 按开关决定是否带 `dirs=1`，文件行是纯展示 `div`；②每台存储型主机电源开关（硬停用）：`POST /hosts/toggle`、`src/hosts/disable.js`、引擎 `disabledHosts` 闸门、`/hosts` 每行 `resources`、`/status.disabledHosts` 置灰、确认框列实时资源；③会话命令行审查：`sessionId` 随 exec/background/shell/terminal 四条通道进入审计环，持久 shell 由 `ShellManager.run` 自记，终端 PTY 按键重建（近似，标注边界），审计落盘 `$DSH_HOME/dsh-ssh-workspace/dsh-ssh-commands.json`（`src/engine/command-log.js`）+ 四层硬上界；④面板「审计」tab（`GET /audit`、按工作区过滤、手动刷新）；⑤可配置保留条数（默认 200，1–2000；ring / tab / 落盘以 `setCapacity` 为唯一事实，`POST /audit/settings`） | `docs/features.md` 的「展示文件」「主机硬停用」「命令审计」「终端击键捕获」「审计落盘」「保留条数与审计 tab」六行；`docs/ui.md` 的「文件行只是『这里有什么』」「卡片左侧的电源开关」「第四个 tab：审计是一张表，不是一个开关」三节；`docs/architecture.md` 的「主机硬停用」与「命令审计的落盘与终端捕获」；`CHANGELOG.md` 的 0.4.1「新增」对应五条（JSONL 分段与磁盘上限见 0.4.6「变更」）；`tests/hosts/host-disable-smoke.mjs`（49 项）与 `tests/engine/command-log-smoke.mjs`（78 项） |
| 12 | **已实施（落点已改版）**：右侧文件树点击文件在**会话窗**查看——**每个文件占一个同名 `conversation.view` 标签**（会话顶部标签条，与「对话 / 轨迹 / …」同排但排在它们**之后**：注册带 `order: 100`，宿主的 0/10/40 因此都在前面），可多个并存、懒注册、关掉即消失），标签固定宽度、`×` 绝对定位在右侧，内容以 inline 模式铺满会话区（不是浮层，且按滚动区定高、底栏不随滚动条走）；标签**属于打开它的会话**（切走即消失、切回原样复现，只注销不关闭）；设置项是「查看文件」二段式切换（会话 / 右侧文件树）+「文件标签页里隐藏输入框」（`hideComposer`，默认开）+「目录选择器里显示文件」（`showFiles`），控件在插件面板「设置」tab，值走插件 store 的 `preferences` 节（`/status` 下发 + `POST .../preferences`）；点击经既有捕获桥接管（`.md` 等 Markdown 也算文本），读取复用 `read-text`；关闭 = 标签末尾 `×`（MutationObserver 注入）/ `Esc`；默认 `sidebar`。初版落点 `conversation.input.dock` 已移除 | `docs/features.md` 的「会话窗查看文件」一行；`docs/ui.md` 的「会话窗里的文件预览」一节；`CHANGELOG.md` 的 0.4.1「新增」对应条；`tests/client/file-preview-smoke.mjs`（97 项）与 `src/hosts/preferences.js` |
| 13 | **已实施**：逐文件变更捕获补全——`fs-shim` 认识「已学习的裸远端路径」（`src/fs/capture-paths.js`），变更面板在远端也有 before / after 文本；命中不扩权（挂载根 / 停用围栏照旧）、不为捕获拨号、超 256 KiB 按 `EFBIG` 缺席处理、跨主机歧义不猜 | `docs/architecture.md` 的内建桥接表与「学习到的裸远端路径」两行；`docs/features.md` 的「逐文件文本对比是远端盲区」改写；`tests/fs/capture-bridge-smoke.mjs`（43 项）；取舍见 [implemented-notes.md](./implemented-notes.md#ff13-逐文件变更捕获补全2026-11-28) |
| 15 | **已实施**：目录传输加速——`engine.execStream` 流式通道 + 远端 `tar` 单流打包（packed）/ 无 `tar` 时按 `大小:mtime` 增量跳过（incremental）/ 都不成立回 per-file；`tar` 探测多验 `--version` 家族，BusyBox 不算可用 | `docs/features.md` 的「目录树的快路（`mode`）」一行；`tests/engine/exec-stream-smoke.mjs`（26 项）、`tests/transfer/transfer-packed-smoke.mjs`（70 项）、`tests/transfer/transfer-incremental-smoke.mjs`（38 项）；取舍与真机修正见 [implemented-notes.md](./implemented-notes.md#ff15-目录传输加速packed-incremental2026-11-28) |
| 20 | **已实施**：不选 shell 时启动远端默认登录 shell——解析顺序 完全相等 → `loginShell` → 家族 → `sh -l`，只读探测缓存（开终端不发往返），`loginShell` / `exactShellProfile` 两个新方法 | `docs/architecture.md` 的「接管 `ctx.terminalController.shells()`」一节；`tests/surface/remote-shells-smoke.mjs`（83 项）；取舍见 [implemented-notes.md](./implemented-notes.md#ff20-远端默认登录-shell2026-11-28) |
| 21 | **已完成（2026-12-26，ff-batch1 分支，未随 0.4.8 发布）**：本地文件夹拖入远端文件树递归展开——`readEntries` 循环到空、成员上限 20,000 超限整批拒绝、单文件 1 GiB 沿用预检；只有无文件后代的空目录按深度升序补 `POST /mkdir`（409 忽略），文件以 `path` 带相对目录、`name` 只放基名走既有分片上传；覆盖/改名询问按目标子目录分组探测，提示注明当前同名策略；本地工作区继续拒绝、树外拖放归宿主 | `src/client/kernel/os-drop.js`、`src/client/kernel/index.js`、`src/client/entry/file-panel-actions.js`、`src/client/entry/queue.js`、`src/client/entry/selection.js`、`src/client/locale/index.js`、`tests/client/tree-os-drop-smoke.mjs`、`scripts/reverse/reverse-verify-os-drop.mjs`；任务书保留为 [O21-folder-drop-upload-prompt.md](./O21-folder-drop-upload-prompt.md)；取舍见 [implemented-notes.md](./implemented-notes.md) |
| 22 | **已完成（当前范围：阶段 0–2）**：统一 access boundary、共享 byte window、operation controller、错误出口；共享 file lock/atomic write；transfer backend、operation journal、Markdown worker。阶段 3 保留为 Future，按触发条件立项；3.2 隔离预览已于 2026-12-18 核验为已满足，其余见 [24-open-items.md](./24-open-items.md) | `src/routes/boundary.js`、`src/core/{file-lock,atomic-write,byte-window}.js`、`src/engine/operation-journal.js`、`src/transfer/packed.js` 的 `selectTreeBackend()`、`src/client/markdown-worker.js`；取舍与未验证项见 [implemented-notes.md](./implemented-notes.md#ff22-m1m22026-12-052026-12-06-验证) |
| 23 | **已完成（含 Future F2–F5）**：0.3.0-rc.1 升级审查——`verify` 按方向取「实际写入的两侧」（rename 校验 `.1` 新路径、skip 不校验）、工具卡呈现校验结论与跳过原因、四个门控套件对齐 0.3.0 形状；短期 S1 真机下载 `verify` 往返已验（2026-12-15）、S2 被发版超越；中期 `sidesOfTransfer` 唯一映射点（`src/transfer/transfer-rules.js`）、替身宿主知识收进 `tests/support/host-doubles.mjs` 与 `fake-transfer-engine.mjs`、client-chunk 构造统一均已落地；Future（2026-12-16）：续传 digest 权威判定与 kernel probe 携带源摘要、`src/core/host-shapes.js` 的 `HOST_GENERATIONS` 代次表与探测入口（修掉负向推断）、`src/core/transfer-verification.js` 归一 + `transfer-copy-smoke` 契约，F5 核实上游未修保持跟踪 | `src/transfer/transfer.js`、`src/transfer/transfer-rules.js`、`src/surface/tools.js`、`src/client/kernel/index.js`、`tests/transfer/transfer-smoke.mjs` + 四个门控套件；取舍见 [implemented-notes.md](./implemented-notes.md#ff23-03x-升级审查立即修复2026-12-13) |
| 25 | **已完成（2026-12-19）**：命令审计磁盘半边改为固定 4 段 append-only JSONL，新增可配置磁盘上限（默认 4 MiB，256 KiB–64 MiB），保留条数同时约束内存环、界面窗口与磁盘总行数；跨进程锁内追加与轮转、按 `id` 合并读盘与本进程环、启动迁移旧单文档、失败保留待写队列并重试；面板增加磁盘上限，`GET /audit` 返回合并总数与磁盘字节 | `src/engine/command-log.js`、`src/engine/audit-limits.js`、`src/engine/engine.js`、`src/routes/workspaces.js`、`src/client/panel-audit/index.js`、`tests/engine/command-log-smoke.mjs`、`tests/engine/command-log-multiprocess-smoke.mjs`；取舍见 [implemented-notes.md](./implemented-notes.md#ff25-append-only-命令审计2026-12-19) |
| 26 | **已实施（ff-26 分支，未随 0.4.8 发布，待真机验收 / 发版）**：编辑工作区为远端工作区添加多个远端目录（跨 SSH 主机、`register: false` 先挂后保存、保存写入环境 `resources`、跨会话重启恢复挂载、不新建工作区记录）；远端目录行图标角标（普通 CSS 覆盖，非 workaround）；`workspace-write` 写入围栏核对会话远端附加目录（插件按环境 `resources` 现算并核对挂载覆盖）与 `additionalWritableRoots`（剔除根 `/`、跨主机显式命中），并向模型注入原生格式 `Other directories of this session` 上下文；租约对账 `POST /api/dsh-ssh-workspace/extra-dir-leases/reconcile` 只摘内存挂载根、不标记停用 | `docs/ui.md` 的「编辑工作区里添加远端文件夹」、`docs/protocol.md` 的「写入围栏」、`docs/architecture.md` 的「写入围栏」与「工作区登记」；`CHANGELOG.md` 的 `## [未发布]` 新增 / 变更条 |
| 27 | **已完成（2026-12-26，ff-batch1 分支，未随 0.4.8 发布）**：主机编辑器「高级选项」可有序编辑跳板机链（已有别名下拉或手输 `[user@]host[:port]`，添加 / 删除 / 上移 / 下移、链路预览、保存与测试共用 `proxyJump` 数组）；保存路由与存储层统一规范化并复用 `parseJumpChain` / `checkJumpChain`（含 8 跳上限、自引用、重复、`none` 混用），主机卡显示「经 A → B」，未登记自定义跳点按显式 `user@host:port` 走 agent 直连、缺少凭据明确报错 | `src/hosts/hosts.js`、`src/hosts/store.js`、`src/routes/hosts.js`、`src/engine/engine.js`、`src/client/dialogs/index.js`、`src/client/panel/host-card.js`、`src/client/panel/panel.js`、`src/client/locale/index.js`、`src/client/styles/dialogs.css.js`；`tests/routes/routes-smoke.mjs`、`tests/hosts/host-card-smoke.mjs`、`tests/hosts/host-listing-smoke.mjs`、`tests/hosts/jump-tunnels-smoke.mjs`、`tests/hosts/store-secrets-smoke.mjs`；任务书保留为 [O27-jump-host-chain-panel-prompt.md](./O27-jump-host-chain-panel-prompt.md)；取舍见 [implemented-notes.md](./implemented-notes.md) |
| 28 | **已完成并随 0.4.8 发布（2026-12-26）**：`ssh_workspace_exec` 的 `timeoutMs` 改为等待预算——先登记后台 job，预算内完成返回内联结果，超预算不杀远端进程而返回 `jobId` 与 `promoted: true`；无 jobs / 无归属 / 非正预算回退原超时终止；显式后台不变 | `src/surface/tools.js`、`tests/engine/transport-smoke.mjs`、`tests/surface/tool-results-smoke.mjs`；任务书保留为 [O28-exec-timeout-background-prompt.md](./O28-exec-timeout-background-prompt.md) |
| 29 | **已完成并随 0.4.8 发布（2026-12-26）**：已存转发行内编辑（失败回滚旧配置）、逐条 `autoStart` 与旧全局开关一次性迁移、反向转发首次远端监听确认 | `src/forward/forward.js`、`src/hosts/store.js`、`src/routes/forwards.js`、`src/client/forwards/index.js`、`src/surface/tools.js`；任务书保留为 [O29-forward-inline-edit-autoreconnect-prompt.md](./O29-forward-inline-edit-autoreconnect-prompt.md) |
| 30 | **已完成（2026-12-26，`ff30-diagnostic-jump` 分支，基于 `ff-batch1`，未随 0.4.8 发布）**：`ssh_workspace_exec` 内联结果解析 GCC/Clang 与 tsc 诊断并做严格路径归属（`diagnostics` 非必填数组、`openable`/`target` 不变量、消息脱敏保留路径、`render` 纯文本列表）；`openFilePreview(sessionId, path, { line, col })` 定位滚动与整行高亮（CodeMirror 与 `textarea` 兜底，Markdown 预览只记定位），聊天 `ssh://` 链接回退插件标签时也传行号 | `src/core/compiler-diagnostics.js`、`src/surface/tools.js`、`src/client/editor/core.js`、`src/client/editor/editor-panel.js`、`src/client/fileview/index.js`、`src/client/entry/preview.js`；任务书保留为 [O30-file-line-diagnostic-jump-prompt.md](./O30-file-line-diagnostic-jump-prompt.md)；取舍见 [implemented-notes.md](./implemented-notes.md) |
| 31 | **已完成（2026-12-26，ff-batch1 分支，未随 0.4.8 发布）**：远端技能写后即时失效与可选 HOME 根——面板新建 / 重命名 / 删除、编辑器保存、单文件上传与分片上传最终发布落盘成功后经 `noteWrite` 精准失效（仅路径落在该主机当前配置技能根内才清缓存并通知宿主重建注册，普通工作区写、失败写与分片暂存 / 中止不触发，下一次查询不等 5 分钟 TTL）；新配置 `remoteUserSkillDirs`（默认空）把登录用户 HOME 下的相对目录追加为技能根，HOME 经只读探测按主机缓存、探测失败降级并记诊断；读取围栏只扩到配置目录本身，不含整个 HOME | `src/surface/remote-skills.js`、`src/index.js`、`src/routes/routes.js`、`src/routes/entries.js`、`src/routes/text.js`、`src/routes/transfers.js`；`tests/surface/remote-skills-smoke.mjs`、`tests/client/mutations-smoke.mjs`、`tests/routes/text-routes-smoke.mjs`、`tests/routes/routes-smoke.mjs`；任务书保留为 [O31-remote-skills-invalidation-home-roots-prompt.md](./O31-remote-skills-invalidation-home-roots-prompt.md)；取舍见 [implemented-notes.md](./implemented-notes.md) |
| 37 | **已完成（2026-12-26，ff-batch1 分支，未随 0.4.8 发布）**：OpenSSH 配置兼容性收敛——新增 `ssh -G -F` 黄金对比套件，对插件声明支持的字段（hostname / user / port / identityfile / forwardagent / compression / proxyjump）与本机 OpenSSH 逐字段规范化比较；对比子集内未发现 bug 类差异，全部差异归入「有意不支持（通配符 / `Match` 块不贡献身份、`ProxyCommand` / `Match exec` 拒绝、自引用跳链护栏）」与「插件更宽容（跳链逗号空格、`~` / `%d` 展开）」两类并落进 `docs/hosts.md` 支持表；反向脚本变异目标由失效的 `lib/` 修正为套件实际读取的 `src/`，并补钉 first-obtained / `ProxyJump none` / `~` 展开三个黄金契约 | `tests/hosts/ssh-config-golden-smoke.mjs`、`tests/run.mjs`、`tests/support/suite-files.mjs`、`scripts/reverse/reverse-verify-config-subset.mjs`、`docs/hosts.md`；任务书保留为 [O37-openssh-config-convergence-prompt.md](./O37-openssh-config-convergence-prompt.md)；取舍见 [implemented-notes.md](./implemented-notes.md) |
| 34 | **已完成并随 0.4.8 发布（2026-12-26）**：主机 `defaultDir` 与只选目录浏览回填、新建对话框起始目录失败回退、名称跟随与 `nameTouched`、缺失主机工作区别名兜底、卡片别名/标签 `title` | `src/hosts/store.js`、`src/routes/hosts.js`、`src/client/dialogs/index.js`、`src/client/add-workspace/index.js`、`src/client/panel/panel.js`；任务书保留为 [O34-panel-workspace-small-items-prompt.md](./O34-panel-workspace-small-items-prompt.md) |
| 35 | **已完成并随 0.4.8 发布（2026-12-26）**：凭据主密钥可选迁入系统保险箱（Windows DPAPI / macOS Keychain / Linux libsecret）——文件锁内搬密钥并读回校验，`enc:v1:` 密文不变；OS 模式缺密钥 fail-closed；`GET/POST /vault` 与设置页「凭据保险箱」 | `src/hosts/secret-vault.js`、`src/hosts/store.js`、`src/routes/vault.js`、`src/routes/routes.js`、`src/routes/workspaces.js`、`src/client/panel/helpers.js`；任务书保留为 [O35-os-keychain-credentials-prompt.md](./O35-os-keychain-credentials-prompt.md) |
| 36 | **已在 ff-26 分支完成（2026-12-25），未随 0.4.8 发布**：单文件上传/下载字节流走惰性传输专用 SFTP 会话（不回退控制通道），可选 `transferConcurrency`（默认 1，范围 1–4）按连续完成前缀推进进度与续传 | `src/engine/engine.js`、`src/transfer/transfer.js`、`src/index.js`、`tests/engine/connection-lifecycle-smoke.mjs`、`tests/transfer/transfer-smoke.mjs`；任务书保留为 [O36-sftp-multiplex-concurrency-prompt.md](./O36-sftp-multiplex-concurrency-prompt.md) |
| 39 | **已在 ff-26 分支完成（2026-12-25），未随 0.4.8 发布**：传输完整性校验——ZIP data descriptor 字节级断言、ZIP64 8 字节形状与无签名描述符验证，Python `zipfile` 与系统 `unzip -t` 外部读者核验（CI 确保 `unzip` 存在、缺失即失败）；`reverse-verify-archive.mjs` 修正源码锚点并补 4 个描述符变异 | `tests/transfer/archive-smoke.mjs`、`scripts/reverse/reverse-verify-archive.mjs`、`.github/workflows/ci.yml`；任务书保留为 [O39-transfer-integrity-verification-prompt.md](./O39-transfer-integrity-verification-prompt.md) |

## 候选功能任务书（未排期；O 前缀已实施）

当前没有已排期、尚未实施的功能任务书（21、27、31、37 已于 2026-12-26 在 ff-batch1 分支完成，30 在 `ff30-diagnostic-jump` 分支完成后合入，任务书分别保留为 [O21-folder-drop-upload-prompt.md](./O21-folder-drop-upload-prompt.md)、[O27-jump-host-chain-panel-prompt.md](./O27-jump-host-chain-panel-prompt.md)、[O30-file-line-diagnostic-jump-prompt.md](./O30-file-line-diagnostic-jump-prompt.md)、[O31-remote-skills-invalidation-home-roots-prompt.md](./O31-remote-skills-invalidation-home-roots-prompt.md)、[O37-openssh-config-convergence-prompt.md](./O37-openssh-config-convergence-prompt.md)）。

来自 [24-open-items.md](./24-open-items.md) 的候选功能。C2（最近远程目录）、C11（补丁层上游化）已于 2026-12-25 判定不做（未写任务书），C7（每主机经验备注）已于 2026-12-26 判定不做（任务书已删除）；C16 已在 ff-26 分支实现，未随 0.4.8 发布。该批共 13 份任务书；其中 27、28、29、30、31、34、35、36、37、39（以及 FF/24 已排期的 21）已完成构建、改名为 `O` 前缀并列入上方已完成表——4 份（O28/O29/O34/O35）已随 0.4.8 发布，2 份（O36/O39）在 ff-26 分支、5 份（O21/O27/O30/O31/O37）已合入 ff-batch1 分支，均未随 0.4.8 发布；原 32 已判定不做并删除任务书，以下 2 份仍未排期（`O` 前缀表示已实施留存的方案，不是废弃标记）。

| # | 对应候选 | 工作流 | 复杂度 | 任务书 |
| --- | --- | --- | --- | --- |
| 33 | C8 | 每主机显式选择系统 OpenSSH 后端 | 高 | [33-system-openssh-backend-prompt.md](./33-system-openssh-backend-prompt.md) |
| 38 | C14 | 结构化可观测性（OpenTelemetry 风格 span） | 中到高 | [38-structured-observability-spans-prompt.md](./38-structured-observability-spans-prompt.md) |

路线图口径：**近期** 无已排期未实施任务（21、27、30、31、37 已完成并合入 ff-batch1 分支、未发布；13、20、22、25、O28/O29/O34/O35 已完成并随 0.4.8 发布；26/C16 与 O36/O39 已在 ff-26 分支实现，未随 0.4.8 发布，待真机验收 / 发版；问题侧 FX/12 已完成，当前无活跃任务书）；**候选** 33、38 共 2 份未排期；14、19 已于 2026-12-18 判定不做，C2、C11 已于 2026-12-25 判定不做，C7 已于 2026-12-26 判定不做；**远期** 见 [24-open-items.md](./24-open-items.md) 的 FF/22 阶段 3 Future 触发项。

修改计划 [FF/26](./26-multi-remote-workspace-directories.md) 已于 2026-12-24 在 `ff-26-multi-remote-workspace` 分支实施完成，并已合并 0.4.8 发版提交，但**未随 0.4.8 发布**，待真机验收 / 发版；已移入上方「已完成的工作流」表，不再列作待实施。

## 客户端 chunk 的宿主事实（04 的方案摘要）

宿主 `@deepseek-ai/dsh-client-modules`（`app.asar` 内）的真实能力：

| 通道 | 结论 |
| --- | --- |
| 同步 `require` 兄弟文件 | 不行：只查 seed / loadCache / factories，同步拆仍需构建或第二入口 |
| `require.async(spec)` | 可以懒加载同目录 chunk |
| chunk 命名 | `client.<name>.js`，由 `CLIENT_CHUNK` 正则校验 |
| 注册 | chunk 里 `load({ id, chunk: 'client.extra.js', factory })` |
| 取用 | 按插件目录同名文件取，不扫描、不预构建 |

**运维约束（04 时代的事实）**：chunk 的 URL rev 来自主入口 `lib/client/client.js` 的文件元数据；改 chunk 不会改 rev，而宿主按精确 URL 缓存响应。所以只改 chunk 不生效，要重启或触碰主入口。FX/10 之后 chunk 由 `scripts/build/build-client.mjs` 统一重建，主入口产物随 `npm run build:client` 一并产出；现行构建与加载口径见 [FX/10 实施记录](../FX/implemented-notes.md#fx10-客户端构建链路正规化2026-12-23)。

**拆分边界（踩过的坑）**：渲染期就要调用的纯函数留在主包；chunk 失败要自己包 `Suspense fallback: null`；遮蔽组件（`ForgeTabWithHistory`）不能进 chunk；`apply()` 期安装在 `document` 上的桥不能进 chunk；`apply` 可以是 async，但 `await` 之后一切都可能还没到；宿主无条件渲染的空洞要先判 `open`。历史上的 `republishBootNames()` 已在 FX/02 删除，现行启动顺序由 `src/client/chunks.js` 的 `borrows` / `after` 声明并校验。

## 判定不做（保留理由，不重开）

> 前十二行是 09 的方案摘要；随后五行是 2026-12-07 废弃的 16、17、18 与 2026-12-18 判定不做的 14、19；最后三行是 2026-12-25 判定不做的候选 C2、C11 与 2026-12-26 判定不做的候选 C7。

| 方向 | 理由 | 何时可重开 |
| --- | --- | --- |
| 整体重写 TypeScript / 引入构建 | 会打断七个运行时补丁与单入口 bundle；类型收益可先用 JSDoc + 局部 `@ts-check` | 模块拆分后补丁只剩一两处时（范围澄清 2026-12-23：客户端半边已按 [FX/10 实施记录](../FX/implemented-notes.md#fx10-客户端构建链路正规化2026-12-23) 落地例外——仅 `client-src/` 构建、宿主半边与补丁层维持原生 ESM；已完成的 [FX/12](../FX/implemented-notes.md#fx12-全量源码迁移到-src2026-12-23) 也只做 `src/` → `lib/` 逐文件构建，不引入 TypeScript 或整包 bundle，不与该判定冲突） |
| 自实现完整 `ssh_config` 语义 | 错误解析比不支持更危险；采用「明确子集 + 显式报告」 | 上游有可依赖解析库，或接受硬失败 |
| 远端命令沙箱 | 需要远端内核能力，一条 SSH 连接证明不了隔离 | 宿主提供 execution world 边界 |
| 盲目缓存 / 并发预取 | 没测量前加缓存只会让失效更难推理 | 先有可复现延迟测量 |
| 承诺断线后恢复运行中命令 | 远端进程去向不可知，正确语义是「未知/可能已生效」 | 不重开 |
| 容器化发布证据 | 假 SSH 服务器只证明协议；真机证据已建立 | CI 需要可重复真机环境时 |
| CI 差异矩阵 | 并入 O-14 关闭，避免用矩阵掩盖假绿 | 出现只在特定平台复现的 bug |
| 全量性能基线 | 测量工具未校准；`ls` 上限已作为正确性修复独立落地 | 有明确回归需要判定时 |
| 系统钥匙串凭据后端 | 只换密钥位置，挡不住整目录拷贝，还多平台依赖 | 2026-12-24 重开为候选 C10（用户确认会分发给不可信网络用户，见 [24-open-items.md](./24-open-items.md) §三）；**C10（O35）已实施并随 0.4.8 发布，本条不再约束**；原触发条件「宿主提供统一凭据服务」仍有效 |
| SOCKS / 动态转发 | 需求未出现；ProxyJump 与反向转发已做 | 真实需求 + 测试夹具 |
| 照抄「无围栏 fs 写路由」 | 三道写围栏是测试钉住的边界 | 不重开 |
| `working-directory/access` 短路 `resolve`/`stat` | 复核 `0.2.2-rc.5`：`set()` 的 `commit()` 在默认 `next()` 内，短路会丢提交；`ensure()` 短路会丢「恢复原目录」；`resolve` 对 `ssh://` 本来就是本地解析，唯一往返 `stat` 省不掉 | 宿主把 `commit` 移出 `next`，或提供不牺牲恢复语义的校验入口 |
| 命令确认 allowlist（原 FF/16） | 2026-12-07 废弃。确认策略保持 `off` / `all` / `rules` 三档；既不排期也不维护对应方案 | 不重开 |
| 后台任务面板（原 FF/17） | 2026-12-07 废弃。不做第五个 tab，后台通道的可见性不做插件侧汇总 | 不重开 |
| 监视后端抽象（原 FF/18） | 2026-12-07 废弃。监视保持 `inotifywait` 推送 + 轮询两分叉，不为 macOS / BSD 引入 `fswatch` 后端链 | 不重开 |
| 远端 Git 操作闭环（原 FF/14） | 2026-12-18 判定不做。任务书删除；不排期也不维护对应方案 | 不重开 |
| 非 POSIX 远端（原 FF/19） | 2026-12-18 判定不做。任务书删除；Windows OpenSSH 需求出现时按 FF/22 阶段 3 的 3.1 触发条件另立 | 不重开 |
| 最近远程目录（原候选 C2） | 2026-12-25 用户判定不做；每主机记住最近挂载 / 浏览的远端目录并在新建对话框首屏列出，不排期也不维护对应方案（见 [24-open-items.md](./24-open-items.md) §三） | 不重开 |
| 补丁层的上游化（原候选 C11） | 2026-12-25 用户判定不做；不推动 `@deepseek-ai/dsh` 提供官方扩展点以退役 `lib/patch/patch-*.js`，补丁层按现状维护（见 [24-open-items.md](./24-open-items.md) §三） | 不重开 |
| 每主机经验备注（原 FF/32 / 候选 C7） | 2026-12-26 用户判定不做；主机的 `description`（备注）与 `tags` 已足够标识主机，不再另建默认关闭、按主机写入并注入模型系统提示词的 8 KiB Markdown 经验笔记与独立配置项。任务书删除；不排期也不维护对应方案 | 不重开 |

## 与 01–03 的关系

- **01 是地基**：03 的验收依赖「裸检出上能跑远端读写」，那正是 01 补上的测试支撑。
- **02 立下的权限语汇**（默认关闭、主机白名单、写围栏、审计不写内容）正是 03 复用的那一套：会话 mode（`src/core/mode-gate.js`）、写围栏（`src/fs/remote-fs.js`）、审计不写内容（`src/engine/engine.js` 底部）。
- **03 已完成**，没有并行项。

## 阅读顺序

- 想知道「为什么要做」 / 边界 / 不做什么 → 上面各落点的文档与 `CHANGELOG.md`。
- 想知道 04 / 09 做过什么 → 本页的「客户端 chunk 的宿主事实」与「判定不做」前十二行。
