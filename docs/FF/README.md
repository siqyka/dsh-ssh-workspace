# docs/FF —— 已完成工作流的索引

> 这个目录原先放的是**待实施的设计方案 + 一次性任务书**：`NN-<topic>.md` 是方案，`NN-<topic>-prompt.md` 是任务书。
> 01–10 全部完成后，按约定**方案与任务书均已删除**；本页只留一行索引，指向每个工作流最终沉淀下来的文档位置。
> 11、12 是**调查文档**（11 = fork 审阅 + 待建功能调查；12 = 会话窗查看文件 + 两个设置项）。两份都已实施，11 的 ①–⑤ 与 12 的全部内容都落在下表与各文档里；按本页约定，方案页在实施后删除——**两份指针页已于 2026-11-27 删除**，落点只由下表给出。
> **21 是待实施的功能任务书**（13–20 为 2026-11-27 架构审查产出，21 为 2026-11-29 可行性调查产出）；**25 已于 2026-12-19 完成并删除任务书**（命令审计落盘方案，取舍见 [implemented-notes.md](./implemented-notes.md#ff25-append-only-命令审计2026-12-19)）。14（远端 Git 操作闭环）、19（非 POSIX 远端）已于 2026-12-18 判定不做、任务书删除，判定见下方「判定不做」表。与任务书配套的**问题**任务书在 [docs/FX](../FX/README.md)；两边的依赖关系见 FX 索引的「依赖关系」一节。
> **16、17、18 已于 2026-12-07 废弃**，任务书删除，判定记在下方「判定不做」表；它们对应的 FX 问题条目（P7、P11）保留诊断描述，但不再以这三份方案为出路。
> **13、15、20 已完成**，任务书已于 2026-11-29 删除（同 01–12 的约定）：落点见下表，实施时定下的取舍、反向验证与未验证清单在 [implemented-notes.md](./implemented-notes.md)；FX/01–03 的同类记录在 [docs/FX/implemented-notes.md](../FX/implemented-notes.md)。
> **22 已完成（当前范围：阶段 0–2）**（2026-12-05）：M0（FX/04–07）、M1、M2.1–M2.4 均已落地；M3 保持 Future，只在触发条件出现时另立任务。路线图与原任务书已按约定删除，实施取舍见 [implemented-notes.md](./implemented-notes.md#ff22-m1m22026-12-052026-12-06-验证)。
> **23 已完成（含 Future 段 F2–F5）**（立即修复 2026-12-13；短期与中期 2026-12-15；Future 2026-12-16）：0.3.0-rc.1 升级审查抓出的校验错线与四个假红门控已修（问题见 [FX P32–P33](../FX/README.md)）；真机下载 `verify` 往返已在 `qiyk` 上三笔全过，S2 被发版事实超越；中期 `sidesOfTransfer` 单一入口、替身宿主知识收进 `tests/support/`、client-chunk 构造统一均已落地；Future 的 digest 续传身份、宿主投影代次表（含负向推断修复）、校验呈现归一（探查修正为语义收敛 + 契约测试）均已落地，F5 核实上游未修保持跟踪——路线图已按约定删除，实施取舍见 [implemented-notes.md](./implemented-notes.md)。
> **24 是未做清单**（2026-12-21）：汇总仍没有做的事项——已排期待实施的功能任务书 21，触发条件未到的 Future 项（FF/22 阶段 3 的 3.1 与 3.4–3.5；3.3 已随 FF/25 完成），以及 2026-12-21 对照得到的候选功能（未立项）。见 [24-open-items.md](./24-open-items.md)。
> 行号会漂，按这里给出的文档与小节找，不要按旧任务书里的行号定位。

## 已完成的工作流

| # | 工作流 | 落点 |
| --- | --- | --- |
| 01 | 裸检出上能跑远端读写（测试支撑） | `tests/support/fake-sftp.mjs`、`tests/support/plugin-host.mjs`、`tests/support/render.mjs`；03 的验收基线 |
| 02 | 权限语汇（默认关闭、主机白名单、写围栏、审计不写内容） | `lib/core/mode-gate.js`、`lib/fs/remote-fs.js`、`lib/engine/engine.js` 底部 |
| 03 | 右侧文件树的文件编辑（读/写/改三条路由、`version` + `revision` 双校验、远端与本地同一条路由） | `docs/ui.md` 的「文件编辑」一节；`docs/features.md` 二之「在浏览器里编辑」 |
| 04 | 代码拆分（去重、`statusTool` 三段分离、`routes` 按资源域拆模块、watch 集群独立、`client.js` 按懒渲染边界拆 chunk） | `CHANGELOG.md` 的 `[未发布]`「变更」一节（client.js 拆 chunk、`lib/` 按能力域重组）；client chunk 的宿主能力（同步 `require` 不可、`require.async` 可用、命名 `client.<name>.js`、`load` 注册、按插件目录同名文件取）与拆分边界见下方「客户端 chunk 的宿主事实」 |
| 05 | 同功能模块合并（16 组，`lib/` 83 → 57 个模块） | `CHANGELOG.md` 的 0.3.6「变更」一节（含合并带出的两处真缺陷）；「搬家会让检查静默变松」的四处修正见未发布段的「修复」 |
| 06 | 文件系统与编辑器的参照取舍（对照第三方 side-bar 实现：4 条必做缺陷、4 条纯优化、5 条明确不做） | `CHANGELOG.md` 的 `## [未发布]` 各条（冲突基线、watcher 上限、`beforeunload`、编码读写、文件内查找、确定性排序、单例折叠、只读分页）；`docs/ui.md` 的「文件编辑」一节 |
| 07 | 右侧文件树的「新建文件」（远端目录行 + 远端空白处 + 本地空白处；`POST /create-file` 独占创建，0 字节，不自动打开） | `docs/features.md` 的「新建文件」一行、`docs/ui.md` 的行菜单与空白处菜单两节；`CHANGELOG.md` 的 `## [未发布]` 新增条；`tests/mutations-smoke.mjs` 与 `tests/tree-gestures-smoke.mjs` |
| 08 | 文件树菜单改成「数据模型 + 宿主渲染」——**已否决**：同一份模型交给宿主画之后，本地工作区的右键长着宿主的壳、远端工作区长着插件的，同一个手势两张脸。最终选择是删掉宿主那条渲染器，只留自绘 | `docs/ui.md` 的「行菜单、重命名与删除」一节；`docs/architecture.md` 的客户端半边；`CHANGELOG.md` 的 `## [未发布]` 修复条 |
| 09 | 剩余工作（2026-11-23 全仓审查） | R-01…R-10 已修 / 已落地，落点在 `CHANGELOG.md` 的 `## [未发布]` 与 `docs/development.md` 的套件表；R-11（读窗口 512 KiB A/B）需真机 WAN 测量，按方案约定不盲改常量，保留 `lib/fs/read-window.js` 的 256 KiB；「不再做」判定见下方 |
| 10 | 前端表现层重构（`--sshwsp-*` 令牌契约 + 视觉语言，风格参照 dsh-opencode-go；修掉 9 个假 token、62 个游离色字面量、散乱的圆角/字号/间距/z-index、缺失的交互态与浅色层） | `docs/ui.md` 的「表现层：一套令牌契约」一节；`docs/development.md` 的 `presentation-tokens-smoke` 套件说明与反向验证一节；`tests/presentation-tokens-smoke.mjs`、`scripts/reverse-verify-presentation.mjs`；真机视觉走查清单在 `docs/manual-test-checklist.md` 的「表现层 / 视觉」组 |
| 11 | **已实施（①–⑤ 全部）**：①设置「展示文件」（开关控制两个目录对话框是否显示不可选的文件行）：`preferences.showFiles`（`POST /preferences` + `/status`），两个 picker 按开关决定是否带 `dirs=1`，文件行是纯展示 `div`；②每台存储型主机电源开关（硬停用）：`POST /hosts/toggle`、`lib/hosts/disable.js`、引擎 `disabledHosts` 闸门、`/hosts` 每行 `resources`、`/status.disabledHosts` 置灰、确认框列实时资源；③会话命令行审查：`sessionId` 随 exec/background/shell/terminal 四条通道进入审计环，持久 shell 由 `ShellManager.run` 自记，终端 PTY 按键重建（近似，标注边界），审计落盘 `$DSH_HOME/dsh-ssh-workspace/dsh-ssh-commands.json`（`lib/engine/command-log.js`）+ 四层硬上界；④面板「审计」tab（`GET /audit`、按工作区过滤、手动刷新）；⑤可配置保留条数（默认 200，1–2000；ring / tab / 落盘以 `setCapacity` 为唯一事实，`POST /audit/settings`） | `docs/features.md` 的「展示文件」「主机硬停用」「命令审计」「终端击键捕获」「审计落盘」「保留条数与审计 tab」六行；`docs/ui.md` 的「文件行只是『这里有什么』」「卡片左侧的电源开关」「第四个 tab：审计是一张表，不是一个开关」三节；`docs/architecture.md` 的「主机硬停用」与「命令审计的落盘与终端捕获」；`CHANGELOG.md` 的 `## [未发布]` 五条；`tests/host-disable-smoke.mjs`（49 项）与 `tests/command-log-smoke.mjs`（78 项） |
| 12 | **已实施（落点已改版）**：右侧文件树点击文件在**会话窗**查看——**每个文件占一个同名 `conversation.view` 标签**（会话顶部标签条，与「对话 / 轨迹 / …」同排但排在它们**之后**：注册带 `order: 100`，宿主的 0/10/40 因此都在前面），可多个并存、懒注册、关掉即消失），标签固定宽度、`×` 绝对定位在右侧，内容以 inline 模式铺满会话区（不是浮层，且按滚动区定高、底栏不随滚动条走）；标签**属于打开它的会话**（切走即消失、切回原样复现，只注销不关闭）；设置项是「查看文件」二段式切换（会话 / 右侧文件树）+「文件标签页里隐藏输入框」（`hideComposer`，默认开）+「目录选择器里显示文件」（`showFiles`），控件在插件面板「设置」tab，值走插件 store 的 `preferences` 节（`/status` 下发 + `POST .../preferences`）；点击经既有捕获桥接管（`.md` 等 Markdown 也算文本），读取复用 `read-text`；关闭 = 标签末尾 `×`（MutationObserver 注入）/ `Esc`；默认 `sidebar`。初版落点 `conversation.input.dock` 已移除 | `docs/features.md` 的「会话窗查看文件」一行；`docs/ui.md` 的「会话窗里的文件预览」一节；`CHANGELOG.md` 的 `## [未发布]` 新增条；`tests/file-preview-smoke.mjs`（97 项）与 `lib/hosts/preferences.js` |
| 13 | **已实施**：逐文件变更捕获补全——`fs-shim` 认识「已学习的裸远端路径」（`lib/fs/capture-paths.js`），变更面板在远端也有 before / after 文本；命中不扩权（挂载根 / 停用围栏照旧）、不为捕获拨号、超 256 KiB 按 `EFBIG` 缺席处理、跨主机歧义不猜 | `docs/architecture.md` 的内建桥接表与「学习到的裸远端路径」两行；`docs/features.md` 的「逐文件文本对比是远端盲区」改写；`tests/capture-bridge-smoke.mjs`（43 项）；取舍见 [implemented-notes.md](./implemented-notes.md#ff13-逐文件变更捕获补全2026-11-28) |
| 15 | **已实施**：目录传输加速——`engine.execStream` 流式通道 + 远端 `tar` 单流打包（packed）/ 无 `tar` 时按 `大小:mtime` 增量跳过（incremental）/ 都不成立回 per-file；`tar` 探测多验 `--version` 家族，BusyBox 不算可用 | `docs/features.md` 的「目录树的快路（`mode`）」一行；`tests/exec-stream-smoke.mjs`（26 项）、`tests/transfer-packed-smoke.mjs`（70 项）、`tests/transfer-incremental-smoke.mjs`（38 项）；取舍与真机修正见 [implemented-notes.md](./implemented-notes.md#ff15-目录传输加速packed-incremental2026-11-28) |
| 20 | **已实施**：不选 shell 时启动远端默认登录 shell——解析顺序 完全相等 → `loginShell` → 家族 → `sh -l`，只读探测缓存（开终端不发往返），`loginShell` / `exactShellProfile` 两个新方法 | `docs/architecture.md` 的「接管 `ctx.terminalController.shells()`」一节；`tests/remote-shells-smoke.mjs`（83 项）；取舍见 [implemented-notes.md](./implemented-notes.md#ff20-远端默认登录-shell2026-11-28) |
| 22 | **已完成（当前范围：阶段 0–2）**：统一 access boundary、共享 byte window、operation controller、错误出口；共享 file lock/atomic write；transfer backend、operation journal、Markdown worker。阶段 3 保留为 Future，按触发条件立项；3.2 隔离预览已于 2026-12-18 核验为已满足，其余见 [24-open-items.md](./24-open-items.md) | `lib/routes/boundary.js`、`lib/core/{file-lock,atomic-write,byte-window}.js`、`lib/engine/operation-journal.js`、`lib/transfer/packed.js` 的 `selectTreeBackend()`、`lib/client/client.markdown-worker.js`；取舍与未验证项见 [implemented-notes.md](./implemented-notes.md#ff22-m1m22026-12-052026-12-06-验证) |
| 23 | **已完成（含 Future F2–F5）**：0.3.0-rc.1 升级审查——`verify` 按方向取「实际写入的两侧」（rename 校验 `.1` 新路径、skip 不校验）、工具卡呈现校验结论与跳过原因、四个门控套件对齐 0.3.0 形状；短期 S1 真机下载 `verify` 往返已验（2026-12-15）、S2 被发版超越；中期 `sidesOfTransfer` 唯一映射点（`lib/transfer/transfer-rules.js`）、替身宿主知识收进 `tests/support/host-doubles.mjs` 与 `fake-transfer-engine.mjs`、client-chunk 构造统一均已落地；Future（2026-12-16）：续传 digest 权威判定与 kernel probe 携带源摘要、`lib/core/host-shapes.js` 的 `HOST_GENERATIONS` 代次表与探测入口（修掉负向推断）、`lib/core/transfer-verification.js` 归一 + `transfer-copy-smoke` 契约，F5 核实上游未修保持跟踪 | `lib/transfer/transfer.js`、`lib/transfer/transfer-rules.js`、`lib/surface/tools.js`、`lib/client/client.kernel.js`、`tests/transfer-smoke.mjs` + 四个门控套件；取舍见 [implemented-notes.md](./implemented-notes.md#ff23-03x-升级审查立即修复2026-12-13) |
| 25 | **已完成（2026-12-19）**：命令审计磁盘半边改为固定 4 段 append-only JSONL，新增可配置磁盘上限（默认 4 MiB，256 KiB–64 MiB），保留条数同时约束内存环、界面窗口与磁盘总行数；跨进程锁内追加与轮转、按 `id` 合并读盘与本进程环、启动迁移旧单文档、失败保留待写队列并重试；面板增加磁盘上限，`GET /audit` 返回合并总数与磁盘字节 | `lib/engine/command-log.js`、`lib/engine/audit-limits.js`、`lib/engine/engine.js`、`lib/routes/workspaces.js`、`lib/client/client.panel-audit.js`、`tests/command-log-smoke.mjs`、`tests/command-log-multiprocess-smoke.mjs`；取舍见 [implemented-notes.md](./implemented-notes.md#ff25-append-only-命令审计2026-12-19) |

## 功能任务书（21 待实施）

| # | 工作流 | 优先级 / 复杂度 | 前置 | 任务书 |
| --- | --- | --- | --- | --- |
| 21 | 本地文件夹拖入远端文件树：递归展开 + 相对路径保留 + 空目录补 `POST /mkdir`，文件仍走现有分片上传（`path` 带相对目录、`name` 只放基名，服务端零改动） | P1 / 低 | 无 | [21-folder-drop-upload-prompt.md](./21-folder-drop-upload-prompt.md) |


路线图口径：**近期** 21（13、20、22、25 已完成；[FX/03](../FX/README.md) 等小修已落地）；14、19 已于 2026-12-18 判定不做；**远期** 见 [24-open-items.md](./24-open-items.md) 的 FF/22 阶段 3 Future 触发项。

## 客户端 chunk 的宿主事实（04 的方案摘要）

宿主 `@deepseek-ai/dsh-client-modules`（`app.asar` 内）的真实能力：

| 通道 | 结论 |
| --- | --- |
| 同步 `require` 兄弟文件 | 不行：只查 seed / loadCache / factories，同步拆仍需构建或第二入口 |
| `require.async(spec)` | 可以懒加载同目录 chunk |
| chunk 命名 | `client.<name>.js`，由 `CLIENT_CHUNK` 正则校验 |
| 注册 | chunk 里 `load({ id, chunk: 'client.extra.js', factory })` |
| 取用 | 按插件目录同名文件取，不扫描、不预构建 |

**运维约束**：chunk 的 URL rev 来自主入口 `lib/client/client.js` 的文件元数据；改 chunk 不会改 rev，而宿主按精确 URL 缓存响应。所以只改 chunk 不生效，要重启或触碰主入口。

**拆分边界（踩过的坑）**：渲染期就要调用的纯函数留在主包；chunk 失败要自己包 `Suspense fallback: null`；遮蔽组件（`ForgeTabWithHistory`）不能进 chunk；`apply()` 期安装在 `document` 上的桥不能进 chunk；`apply` 可以是 async，但 `await` 之后一切都可能还没到；宿主无条件渲染的空洞要先判 `open`；启动 chunk 的名字要在 `loadBootChunks()` 末尾用 `republishBootNames()` 重发布（`Object.assign` 拷的是值，模块求值时还是占位符）。

## 判定不做（保留理由，不重开）

> 前十二行是 09 的方案摘要；最后五行是 2026-12-07 废弃的 16、17、18 与 2026-12-18 判定不做的 14、19。

| 方向 | 理由 | 何时可重开 |
| --- | --- | --- |
| 整体重写 TypeScript / 引入构建 | 会打断七个运行时补丁与单入口 bundle；类型收益可先用 JSDoc + 局部 `@ts-check` | 模块拆分后补丁只剩一两处时（范围澄清 2026-12-23：客户端半边已按 [FX/10](../FX/10-client-bundle-migration-prompt.md) 落地例外——仅 `client-src/` 构建、宿主半边与补丁层维持原生 ESM，不与该判定冲突） |
| 自实现完整 `ssh_config` 语义 | 错误解析比不支持更危险；采用「明确子集 + 显式报告」 | 上游有可依赖解析库，或接受硬失败 |
| 远端命令沙箱 | 需要远端内核能力，一条 SSH 连接证明不了隔离 | 宿主提供 execution world 边界 |
| 盲目缓存 / 并发预取 | 没测量前加缓存只会让失效更难推理 | 先有可复现延迟测量 |
| 承诺断线后恢复运行中命令 | 远端进程去向不可知，正确语义是「未知/可能已生效」 | 不重开 |
| 容器化发布证据 | 假 SSH 服务器只证明协议；真机证据已建立 | CI 需要可重复真机环境时 |
| CI 差异矩阵 | 并入 O-14 关闭，避免用矩阵掩盖假绿 | 出现只在特定平台复现的 bug |
| 全量性能基线 | 测量工具未校准；`ls` 上限已作为正确性修复独立落地 | 有明确回归需要判定时 |
| 系统钥匙串凭据后端 | 只换密钥位置，挡不住整目录拷贝，还多平台依赖 | 宿主提供统一凭据服务 |
| SOCKS / 动态转发 | 需求未出现；ProxyJump 与反向转发已做 | 真实需求 + 测试夹具 |
| 照抄「无围栏 fs 写路由」 | 三道写围栏是测试钉住的边界 | 不重开 |
| `working-directory/access` 短路 `resolve`/`stat` | 复核 `0.2.2-rc.5`：`set()` 的 `commit()` 在默认 `next()` 内，短路会丢提交；`ensure()` 短路会丢「恢复原目录」；`resolve` 对 `ssh://` 本来就是本地解析，唯一往返 `stat` 省不掉 | 宿主把 `commit` 移出 `next`，或提供不牺牲恢复语义的校验入口 |
| 命令确认 allowlist（原 FF/16） | 2026-12-07 废弃。确认策略保持 `off` / `all` / `rules` 三档；既不排期也不维护对应方案 | 不重开 |
| 后台任务面板（原 FF/17） | 2026-12-07 废弃。不做第五个 tab，后台通道的可见性不做插件侧汇总 | 不重开 |
| 监视后端抽象（原 FF/18） | 2026-12-07 废弃。监视保持 `inotifywait` 推送 + 轮询两分叉，不为 macOS / BSD 引入 `fswatch` 后端链 | 不重开 |
| 远端 Git 操作闭环（原 FF/14） | 2026-12-18 判定不做。任务书删除；不排期也不维护对应方案 | 不重开 |
| 非 POSIX 远端（原 FF/19） | 2026-12-18 判定不做。任务书删除；Windows OpenSSH 需求出现时按 FF/22 阶段 3 的 3.1 触发条件另立 | 不重开 |

## 与 01–03 的关系

- **01 是地基**：03 的验收依赖「裸检出上能跑远端读写」，那正是 01 补上的测试支撑。
- **02 立下的权限语汇**（默认关闭、主机白名单、写围栏、审计不写内容）正是 03 复用的那一套：会话 mode（`lib/core/mode-gate.js`）、写围栏（`lib/fs/remote-fs.js`）、审计不写内容（`lib/engine/engine.js` 底部）。
- **03 已完成**，没有并行项。

## 阅读顺序

- 想知道「为什么要做」 / 边界 / 不做什么 → 上面各落点的文档与 `CHANGELOG.md`。
- 想知道 04 / 09 做过什么 → 本页的摘要段。
