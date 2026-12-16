# 更新日志

本文件记录 dsh-ssh-workspace 的版本变更。0.1.16 之前的版本为未公开的本地迭代，未收录。

## [未发布]

### 新增

- **断点续传认源指纹（SHA-256）**：续传 sidecar 新增可选 `sha256`，判定时双侧 digest 在场即权威——同秒等长改写判「源已变化」从零重传，digest 相等时即使 `size:mtime` 读数不同也放行续传；任一侧缺席回退原身份比较，`size:mtime` 的同秒盲区仅在无 digest 时保留。重试/续传的 probe 与每个上传块都携带源 SHA-256、final 复用同一值（不再二次全文读）；首次上传的请求形式不变。
- **校验呈现的统一归类**：新增 `lib/core/transfer-verification.js` 把 verified / unverified / skipped 归一成判定类别，工具卡与浏览器队列各自呈现、判定一致；`transfer-copy-smoke` 用同一组样本钉三方类别一致，文案分层（agent 英文 / 界面双语）是刻意设计、只比类别不比字符串。
- **宿主投影代次表与探测入口**：`HOST_GENERATIONS`（0.3.0 `viewCells` / 0.2.x `registrations`，只收已对真实宿主或生产代码证明的字段）与 `detectHostGeneration` 收敛散落三处的代次知识；两表皆无或注册表非对象报 `unprobeable`，不做「缺 key 即旧代」的负向推断。

### 修复

- **DSH 0.3.0 的「新建本地工作区」不再回落原生选择器**：`directory-picker-browse` 不再直接占用目录选择槽位，改由自适应选择器 `DirectoryFlowOutlet` 转发到 `directory.browser` 工厂；旧检测只认直接占用者，本地分支于是回落到 `pick()`，在只有 `browse` 能力的部署上报 `directory-picker/unavailable`。现在按组件形状识别转发器（组件名 `DirectoryFlowOutlet`，本插件自己的占用者带 `sshwspFlowSlot` 标记跳过），通过宿主提供的 `renderFactorySlot` 渲染同一个 `directory.browser` 工厂；旧直连组件与 `pick()` 兜底不变，旧宿主无 `renderFactorySlot` 时仍走原路径。
- **浏览器「未校验」不再错误归因**：`verified:false` 且未报告原因时，队列文案不再断言「宿主没有 SHA-256 工具」——false 也可能来自摘要不符或哈希失败；改为「未报告原因」。
- **packed 树校验不再把模式名当原因**：工具卡与树下载 JSON 的 `verification` 归一为真实原因句，`matches:false` 不再呈现为 `(unverified: archive)` 这类无信息文案。
- **浏览器队列显示跳过**：skipped 的传输此前只显示完成文案、丢掉跳过原因；新增 skipped 分支与「已跳过：{原因}」文案（缺原因时回退「目标已存在」）。
- **树下载带出校验结论**：递归下载的 JSON 分支此前不透传 `verified` / `verification`，浏览器对树下载看不到校验结论；现与单文件同路透传。

### 变更

- **无记录的满长暂存不再直接发布**：full-size 快速放行移到身份/digest 检查之后——满长暂存若身份不符或记录缺失，从零重传而不是发布一个头属于别的源的字节流。开启 `resume && verify` 的每次尝试会在 staging 起点多读一遍源文件算 digest：sidecar 成功即删，跨成功持久化 digest 会留永久垃圾，故按本尝试取证。
- **宿主投影形状不可辨认时整件跳过**：`projection-real` 此前「无 `viewCells` 即当 0.2.x」——宿主若两表皆无会错走旧分支炸在 restore；现在探测为 `unprobeable` 时整件 SKIP 并说明原因。

### 测试

- 新增 `transfer-copy-smoke`（64 项）钉校验呈现三方契约、`directory-flow-compat-smoke`（25 项）钉目录选择器在新旧宿主组合下的行为与接线；`transfer` 213 项（上传同秒改写端到端、下载 digest 续传、路由 `FS_CONFLICT` 清理）、`transfer-rules` 117 项、`transfer-queue` 147 项（kernel probe 携带 digest）、`host-shapes` 50 项（代次表与探测入口）。守卫类修复均做过「删掉修复套件变红」的变异自证。真实宿主树 `client-chunk` 33 项、`projection-real` 17 项全绿；真实 SSH 主机 `transfer-retry` 8 项（真实 socket 断线续传）通过；`npm run check` 101 套件 0 失败。
- **`lifecycle` 的路由钉数自 0.4.3 起就少数一个**：加入 `transfer-probe` 后 `ROUTES` 已是 44 条而钉数停在 43，真实树上套件本会假红；裸检出的全量检查因该套件需要宿主树而 SKIP，从未拦住。现钉 44，并反向验证过（改回 43 有四条断言变红）。

### 文档

- `README.md` / `README.en.md` 新增贡献者头像墙（`<!-- CONTRIBUTORS:START/END -->` 区块），由 `scripts/update-contributors.mjs` 与 `.github/workflows/contributors.yml` 在 push 到 main 与每日定时从 GitHub API 同步，有变化才提交。

## [0.4.4] - 2026-12-14

### 修复

- **DSH 0.3.0 下远程工作区的新会话不再消失**：`processPath()` 改答 `ssh://<别名>/<路径>` 身份，不再剥成裸 POSIX 路径。0.3.0 把新会话的 `cwd` 记成 `processPath(await fs.resolve(cwd))`，再用 `realpath`/`stat` 跟工作区记录比对；工作区记录存的正是 `ssh://` 拼写，而裸路径在 Windows 上过不了 `fullyQualifiedWorkspacePath()`（无盘符的 POSIX 绝对路径不算全限定），于是 `attachSession()` 抛 "its cwd … does not resolve"，会话建出来却进不了侧栏。改动同时保留执行世界的裸拼写：`resolve` 拿到远端 `cwd` 的裸绝对路径仍按远端理解，shell / subprocess 补丁照旧翻译 `ssh://` 给远端。
- **变更面板的逐文件前后文本在新契约下仍能取到**：`capture-paths.js` 的说明与 `RemoteFileSystem` 的 `#noteHostLocalCapture` 跟随新契约改写——裸拼写仍会到达学习表（经 subprocess 桥路由的 git cwd），`ssh://` 拼写则由 `fs-shim.js` 自己分流，两条路都不再落到「宿主 open 两侧都 ENOENT、`sameCapture()` 判相等、记录被静默丢弃」。

### 测试

- `local-changes-remote-smoke.mjs` 的第 5 组断言反转：从「fs 缝剥掉 scheme」改为「fs 缝保留会话头记录的 `ssh://` 身份」，并补一段说明 0.3.0 的规范化契约与旧的相反；Forge 形状那条改名为 `ssh:// root + sandbox wrapper`。该套件 82 项通过、0 失败（live 与 content-capture 两节因缺 `DSH_WS_TEST_ALIAS` / 宿主 peer 包而 SKIP，未计入通过数）。
- `npm run check` 全绿：245 个模块解析与调用目标检查通过，`run.mjs` 89 套件 7373 项断言通过、0 失败（7 套件因缺装配好的 DSH 树或真实 SSH 主机而 SKIP，未计入通过数）。

### 说明

- **历史会话不需要迁移，也没有损坏**：磁盘上 15 个 `ssh://` cwd 的会话，header 拼写全部是 `ssh://120主机/...`；`session_projcache` 里的 `cwd` 同样正确。11 个在 `archivedSessionIds` 里是用户主动归档，3 个有内容的历史（880 KB / 648 KB / 1475 KB）全部在账、可见。修复后新建的 `session-0fec399c` 也已正常记入工作区。
- **8 个裸 cwd 空壳会话留在盘上，不再被建出来**：它们是 0.3.0 前 `processPath()` 答裸路径时的产物，每个只有 header 加 3 条权限事件（`permission/preset`、`sandbox/mode`、`approval/policy`），没有任何对话内容，所以没有可恢复的东西。插件不删它们——那不是本次修复的授权范围；用户若想让它们从磁盘消失，可自行删除 `~/.dsh/sessions/--data-billjf-qiyk-TokenOps--/` 下对应目录。

## [0.4.3] - 2026-12-13

### 新增

- **同名文件先问，不再静默覆盖**：面板上传与批量下载在排队前探测目标里已被占用的名字（上传一次 `readdir`、下载问目标文件夹本身或代写路由，只读、上限 500 个名字），有冲突才弹窗列出实际撞名的文件，答案只有覆盖 / 跳过 / 改名（`name.1`，句点前编号、扩展名保留）/ 取消；改名后的落点名写在完成行里，探测失败照旧传输而不弹窗。新路由 `/transfer-probe` 的名字按单段校验，两个方向各自沿用既有围栏。
- **设置面板新增「传输」（覆盖 / 询问）**：默认询问，选回覆盖即恢复旧行为；行菜单上传项的副标题跟策略走，单文件下载仍由系统保存对话框回答。
- **下拉框改成宿主自己的两种形状**：表单里是描边控件（0.5px 发丝边、layer-3 底、12px 圆角），编辑器页脚是悬停换底色的无边胶囊，箭头用宿主的 12px 折角 token；审计页筛选与端口转发的主机选择器同款。
- **展开的选项列表穿上插件菜单的皮**：`appearance: base-select`（Chromium 135+）下同一块 layer-3 面色、发丝边、`radius-lg` 与阴影，行高 34px，选中行用强调色而非浏览器那条蓝条；不支持的引擎一个字节都不改。
- **传输两道超时**：停滞窗口（默认 30 s）与单文件上限（默认 10 min），先到者报错并点名主机、路径、已传字节；超时即中止，暂存清理、目标保持旧内容。`ssh_workspace_transfer` 新增 `stallTimeoutMs` / `timeoutMs`，非法取值直接报错。
- **连接失败按生命周期分类**：`timeout` / `refused` / `dns` / `unreachable` / `reset` / `protocol` / `auth` / `hostkey` / `unknown` 统一成一句摘要加建议，原始错误留在 `cause`，分类写进诊断环。
- **字节上限可注入**（`maxBytes`，默认仍 1 GiB）：运行期上限只有「测量时还没那么大」的窗口才区分得出来，那个窗口用真实大小模拟不出来。
- **行菜单的创建动词覆盖本地目录**：本地目录行也有「新建文件 / 新建文件夹」，走同一组对话框。
- **`scripts/lint.mjs` 多一道调用目标检查**：不装依赖、不导入被检查模块，裸检出与 CI 里同样能跑。

### 修复

- **下载在字节上限处不再留下暂存文件**：`createWriteStream` 的打开是异步的，清理曾跑在文件出现之前，现在先等流关闭再删。
- **首次创建密钥的竞态输家不再崩在 `ReferenceError` 上**：`wx` 撞车后的等待函数此前既没定义也没导入，而它只在两个进程真的同时启动时被走到。
- **`prefers-reduced-motion` 里的 `.sshwsp-docmode` 规则生效**：媒体查询不增加特异性，位置更靠后的基础规则此前一直胜出，那条规则一条声明都没落在页面上。
- **拖放输入框的兜底路径不再是空调用**：它调的名字在代码里不存在（真正的解析函数名不同且未导出），而 HMR 重挂载后正是这条兜底唯一会被走到的时刻。
- **工具说明不再指向已经不写的存储路径**：写明写入 `$DSH_HOME/dsh-ssh-workspace/dsh-ssh.json`，旧位置仍可读、首次写盘时迁过去。
- **远端文件预览不再把 `ssh://` 拼两遍**：预览、工具卡里的文件链接与侧栏路径标签都先折叠成最内层的拼写，点开哪个文件就读到哪个文件。
- **`verify: true` 按实际写入的两侧取**：上传（本机源 → 远端实际目标）、下载（本机实际目标 → 远端源）、rename 取实际发布的新路径，`skip` 不搬动、不校验、结论里明说；`verifyTransfer` 不再接收用不上的 `direction`。
- **传输工具卡呈现校验结论与跳过原因**：`(sha256 verified)` / `(unverified: 原因)` / `— skipped: 原因`，不再一律只回一句字节数。
- **本地行不再出现灰掉的「下载到本机」**：目标集里没有远端行时这一项直接不出现，而留在那里解释自己为何永远不适用。
- **兼容 DSH 0.3.0-rc.1 的三处形状变化**（0.2.x 行为不变）：投影注册表 `registrations` → `viewCells`，补丁按代次找表、探不到任何一张才报 `unprobeable`；forge 变更请求页拆成薄壳 tab + 工厂槽，影子按两代各注册一条 keyed 条目；工具说明的版本号改读 `'../../package.json'`，打进 `app.asar` 的部署不再显示空版本号。

### 测试

- 同名询问三组共 78 项：`routes-smoke` 的 probe 路由节（注册、越界名字与 501 上限、挂载根围栏恰好收到所问目录、真实磁盘上的下载方向）、新套件 `transfer-conflict-smoke`（按标记抬起 client.js 的真实决策代码，四个答案各自落到 `onConflict` 或批次过滤，handle 与 path 两种改名落点分开验）、`file-preview-smoke` 的偏好归一与 patch 校验；`reverse-verify-transfer-ask` 九条变异全红，还原后复绿。
- 下拉框形状逐条钉住：隐藏原生外观、箭头来自 token 的 data URI、描边与底色来自宿主两条别名、胶囊靠悬停底色而不是描边；展开列表另钉四条。豁免表因此只剩复选框那一项，反向校验 18/18。
- `reverse-verify-presentation` 在 `exit` / `SIGINT` / `SIGTERM` 上也还原样式表：它把变异写进真实文件，中途抛错就丢过一次真实改动（两条 `font-variant-numeric`），下一轮读成「锚点找不到」。
- 新增 5 组行为断言，都是此前只有静态检查或没有用例的地方：packed 目录传输的挂载根围栏、暂存名被预置成符号链接时在任何打开之前就被拒绝、上传下载的运行期字节闸门、两个进程同时首次创建密钥、客户端「当前操作」身份边界。
- 拖放兜底解析 8 项（真实函数跑六种载荷 + 两条「调用名与导出名必须对齐」的结构性断言）；迁移两条（两个存储路径必须分别是写入目标与旧位置）；行菜单模型新增本地目录一节。
- 密钥竞态那组先验证它会红：六轮里没撞上，加同步栅栏才抓到，八轮检出率约一半仍非确定——这类竞态不适合当 CI 断言，真正的缺口是 lint 缺引用完整性检查，已补。
- 重复 `ssh://` 三组共 18 项（协议折叠规则、fs 缝上的真实读取、路径标签先折叠再加别名）；传输超时 16 项；`connect-errors-smoke` 35 项；传输校验 14 项；四个门控套件对齐 0.3.0-rc.1 的内部形状。

### 文档

- 长文档收敛为单页精简版：`protocol` / `tools` / `troubleshooting` / `manual-test-checklist` / `ui` / `upstream-workarounds` / `upstream-workaround-pattern` 只保留判据、数值与边界，四页被完全替代的长文删除。
- `docs/README.md` 与根 `README.md` / `README.en.md` 的索引补齐：`manual-test-checklist` 与三页长文此前不在任何索引里。
- 升级审查沉淀为索引与路线图：问题与证据进 FX 总表（P32 校验错线、P33 门控假红），取舍与未验项进两份 `implemented-notes.md`，短期补证与 Future 门槛收在 `docs/FF/23-upgrade-review-roadmap.md`。

## [0.4.2] - 2026-12-06

访问围栏与存储并发。这一版把读、传、存三条路径上「看着拦住了、其实没拦住」的地方逐个补上，可感知的三处变化：工作区外的宿主目录下载被拒绝；远端命令的继承环境变量改为白名单；锁拿不到时写操作失败而不是继续。

### 新增

- 面板状态自己刷新：可见时每 10 s 取一次 `/status`（有主机在连接 / 重连时 5 s），超时与断连后圆点与卡片不用切 tab 就更新；页面隐藏时不发请求。

### 修复

- 读路径统一过真实路径围栏：本机文本读只做词法前缀判定、远端读只查「主机启用了没有」、`/transfer` 接受任意 `localPath`——symlink、NTFS junction 与任意本机路径都能出去。现在本机与远端各一次 realpath 裁决，越界即 `FS_PERMISSION_DENIED`，目录下载在创建响应之前判定。
- 活动内容不再与插件管理接口同源：`/html` 以 `text/html` 返回且无 CSP，`/download` 还接受调用方指定的 `inline` 与 `type`，一个 HTML 文件被预览时其脚本就能调管理路由。现在 HTML / SVG / XML / JS 一律 `attachment`，显式预览加 `sandbox; default-src 'none'`。
- 远端命令的环境变量改为白名单：shell 与 subprocess 桥原先凡名字合法就 `export`，环境里的凭据会变成远端进程状态与审计文本。现在只放行 `DSH_` / `GIT_` / `LC_` 三前缀与 `LANG`、`TERM`、`NO_COLOR` 等八个具名项。
- 传输与暂存名复用同一条围栏：TAR 成员名的反斜杠在 Windows 上把 `..\outside` 解成父目录跳转，packed 快路绕过逐文件解析器，暂存名确定因而可被预置符号链接。现在反斜杠 / UNC / 盘符 / 越界段一律拒绝，暂存与 sidecar 打开前 `lstat`；检查与打开之间的竞态记为已知残余。
- 信任存储与密钥 fail closed：`knownHostKey()` 原把「读不出来」当成「没有记录」走进 TOFU，存储损坏即可放行中间人；两个进程首次读同一密钥会互相覆盖。现在三态返回且 `error` 一律拒绝，密钥用 `wx` 排他创建。
- 非原子 rename 失败后不再同时丢新旧两个文件：回退路径先把旧目标改名成 `.dsh-bak-<12 hex>`，任一步失败都恢复，恢复不了在错误里点名 backup 路径；上传下载的 1 GiB 上限改为运行期累计，不再只在开始前 `stat` 一次。
- 存储并发写不再静默互相覆盖：锁拿不到即失败、过期锁报错并保留而不是自动接管、`update()` 的读改写整链在锁内重跑、命令审计按行合并后原子替换。
- engine 释放与接缝解耦：fs 服务缺席或插件热重载时，定时器、连接与回调在卸载后继续跑。现在创建即注册插件级 disposer，重连调度器可取消在飞的尝试。
- shell 输出按字节截断、下载可真正取消：UTF-16 下标与字节偏移对不上（中文 / emoji 下会重复或漏内容）；取消时 `createWritable()` 已替换目标、旧内容回不来。现在两者共用同一个字节窗口，下载先落临时位置再提交。
- 客户端旧操作不再污染新状态：行操作共用全局节点、toast 节点移除后仍被持有、队列 `resume` 不重置进度、面板静默 `catch` 把首次刷新失败显示成「没有主机」。现在每次操作一个局部 controller，toast 按 id 驱动，面板错误进非阻塞提示并保留上次数据。
- Markdown 解析有上限：嵌套引用递归无深度限制且解析在渲染线程同步跑。现在 512 KiB 正文 / 32 层嵌套封顶，超限按纯文本降级，大文档交给 worker；顺带修掉列表解析里一个未定义变量——此前任何带列表的文档都整页渲染失败。
- 插件在部分构建上无法启用：`sftpAssertRegularOrAbsent` 同时用 `export async function` 与末尾的 `export { … }` 导出，宿主加载时报 `Duplicate export`。

### 变更

- 围栏收敛成共用入口：本机与远端读解析器、shell 与 subprocess 的字节窗口、主机存储与命令审计的锁和原子替换，各自只有一份实现；目录传输新增后端选择（`transferTree` 保留为兼容入口）；写入新增操作日志（上限 200 条，崩溃残留的记录在启动时转成 `unknown`），已接在改名 / 删除 / 新建目录 / 新建文件 / 目录传输五处。
- 诊断不再把昨天的命令问题算成当前问题，同类问题（超时 / 连接中断）聚合成一条带次数与行号，告警数从「审计条数」改为「问题种类」。

### 测试

这一版的修复此前都没有带测试，本轮补了五个纯模块套件（无主机、无 fixture 树）并给 `markdown-smoke` 加了一节：`content-policy-smoke`（47）、`remote-env-smoke`（28）、`tar-entries-smoke`（56）、`state-primitives-smoke`（40）、`operation-journal-smoke`（62），`markdown-smoke` 54 → 75。仍没有用例会红的是读围栏的远端侧、packed 根围栏、暂存名 `lstat`、运行期字节闸门、密钥排他创建、锁内合并链、engine 释放、下载取消、客户端操作隔离，以及 rename 回退的失败恢复分支。裸检出 96 套件 7238 项。

### 文档

- `docs/features.md` 的原子写降级路径与符号链接裁决、`docs/architecture.md` 的环境变量白名单与活动内容策略、`docs/troubleshooting.md` 的 backup / restore 语义、`docs/manual-test-checklist.md` 的对应两行，都与代码同步。

## [0.4.1] - 2026-11-29

### 新增

- **会话文件视图的字号可调**：编辑器底栏与「预览 / 源码」开关右侧各有一个同规格的胶囊选择器，可直接键入 10–30 px（Enter 或失焦提交，带原生上下微调，越界夹到边界、小数取整）；偏好写入 `preferences.editorFontSize`，只发布给 Markdown 正文 / 标题与文档编辑器的 CSS 变量，共享的 `--sshwsp-font-*` 刻度不被覆盖，因此按钮、底栏与图例不随正文字号变大。
- **会话内文件查看**：文本文件开在会话顶部标签条里，每个文件一个标签、按会话记账（离开只注销不遗忘，切回原样），复用编辑器的 inline 版本，草稿与未保存状态按「会话 + 文件」分开存；`.md`、图片与二进制仍可退回右侧预览，`Ctrl/Cmd+click` 是逃生口；标签右键可批量关闭，只作用于本插件打开的文件，设置里还能在文件标签页隐藏输入框。
- **会话内文档预览与媒体**：`.md` 用自己的渲染器排成文档，右上角「预览 / 源码」胶囊，有未保存改动时不许切；HTML 走沙箱 iframe（脚本默认关、开关显式），图片 / 音视频 / PDF 走 `inline=1` 的字节路由（新增 Range，视频可拖动、PDF 可内嵌）；代码围栏按语言着色，语言名与换行 / 复制在卡片条上；本地文件同样走字节路由。
- **命令审计落盘，终端击键也记**：审计环写入 `$DSH_HOME/dsh-ssh-workspace/dsh-ssh-commands.json`（防抖写、原子替换、0600），重启读回并裁剪；远端终端里敲下的命令按字节状态机近似成条。审计 tab 按时间倒序列出全部保留命令、可按工作区过滤，保留条数（默认 200，上限 2000）在表上方改。
- **主机硬停用（电源开关）**：开关先落盘 `enabled:false`，再关闸并拆掉该主机的一切（准入、在途命令、池化连接、持久 shell、正 / 反向转发、变更监视、终端）；`~/.ssh/config` 主机把停用记进 store 的 `disabledAliases`，那个文件一个字节不动。
- **连接意图持久化与失败可见性**：主机卡新增「开机自动连接」，只写 `autoConnect`、不拨号；`/status` 与 `ssh_workspace_status` 新增 `autoConnect` / `connecting` / `failures`，无法重连的失败在卡片上显示红点与原因。
- **目录选择器可列出文件**：设置里新增「同时列出目录里的文件」，文件行只展示、不可选。
- **服务端能力自检与按内容判文本**：`/status.features` 列出本构建注册的路由，进程比插件旧时设置页给出横幅；文本判定从后缀表改为读 4 KiB 嗅探（BOM / UTF-16 / NUL / UTF-8 / GB18030），`cts`、`bat` 与无扩展名脚本都能打开。
- **逐文件变更捕获补全**：学习命令 cwd 的裸远端路径前缀，变更面板的 before / after 文本回来；不为捕获拨号、超过 256 KiB 按缺席处理、同一路径被两台主机声明时按歧义处理。
- **目录传输快路**：宿主有 `tar` 时整棵树一条 tar 流（packed），否则用一次 `find` 身份扫描（incremental，`大小:mtime` 相同不传），都不成立才逐文件；结果里的 `mode` 说明实际走了哪条，`verify` 与冲突策略语义不变。新增 `engine.execStream()`。
- **启动 chunk 改成声明式**：`client.chunks.js` 只放 `CHUNKS` 与 `bootLevels()` / `unmetBorrows()`，加载器按声明折批并整块发布，手写的重发布名单删除；`client-map.mjs --check-deps` 把 manifest 与真实读名双向比对并接入 `npm run check`，转发区与审计 tab 拆成按需 chunk。
- **接缝契约成表**：`lib/core/host-shapes.js` 声明七条接缝依赖的宿主方法签名与探针，安装前先验形状。
- **设置页页脚**：设置最下方一行给插件点 Star，右侧是文档与更新日志两个外链。

### 变更

- **面板与对话框按 `ui/` 原型重排**：主机卡三段定位、工作区行「标题 + 路径」、审计改成带列的表格（按 `/status` 的 `sessionIds` 推工作区）、对话框统一到 620 px 家族与关闭图标，浏览 / 新建 / 停用 / 传输队列对齐同一套发丝线与内边距，长说明收进 `?` 气泡。
- **命令审计不再打码**：环里存用户真正敲下的那行（截断 400 字符），脱敏挪到导出诊断与支持包两条离开本机的出口。
- **设置页去掉第二份命令清单**：审计 tab 是唯一一份完整记录。
- **编辑器缩进**：Python 改为 4 个空格，其余文件仍是 2 个。
- **插件图标换成远程工作区标记**（`docs/assets/icon7.svg`）：只画标记、用插件蓝，深色主题下不会消失。
- **主机配置迁入 `$DSH_HOME/dsh-ssh-workspace/`**：旧位置仍可读，首次写盘自动迁移，主机、密钥与未知段都不丢。

### 修复

- **不选 shell 直接开终端时，启动的是本机同名 shell**：远端 `$SHELL` 是 fish、本机默认 bash 时，开出来的仍是 bash。现在按「与已发现路径完全相等 → 探测到的登录 shell → 家族匹配 → `sh -l`」解析，且只读探测缓存，开终端不发往返。
- **目录树传输在真机上跑通后修掉的两处**：packed 上传的目录成员补上执行位——Windows 上 `stat` 只报 `0o666`，原先直接 `mode & 0o777` 会让远端 `tar -xf` 解出 `drw-rw-r--` 的目录，里面的文件读不到、`rm -rf` 也删不掉；incremental 的身份改成秒级 mtime，并且两个方向都在落位后把 mtime 写回（SFTP `setstat`、`tar` 与 `find` 携带的时间戳只有秒，此前拿本地毫秒去比，第二次扫描永远全量重传）。
- **后台任务不再被当成一分钟的命令**：`run_in_background` 现在以 `timeoutMs: 0` 运行，任务本身没有时间上限；此前它继承 `ssh_workspace_exec` 的 60 s 默认，跑到一分钟就被杀掉并记为 `background timed out`。
- **变更请求 tab 的提交历史没有样式**：附录挂在 `.sshwsp` 根之外，`var(--sshwsp-*)` 全部解析为空。现在根上带 `sshwsp-tokens`，并重排成哈希 / 主题 / 时间·作者三列。

### 测试

- 新增 `transfer-packed-smoke`（72）、`transfer-incremental-smoke`（41）、`exec-stream-smoke`（26）、`capture-bridge-smoke`（43）、`client-deps-smoke`（194）、`host-shapes-smoke`（42）、`markdown-smoke`、`command-log-smoke`、`host-disable-smoke`、`connection-intent-smoke`、`remote-mark-smoke`。
- `transport-smoke` 补后台任务契约：owner 是会话 id 字符串，`run` 必须同步返回 `{ done, cancel }`，后台任务以 `timeoutMs: 0` 运行。
- 裸检出 91 套件；`scripts/doc-numbers.mjs` 校验文档里的数字与源码一致。

### 文档

- 新增 `docs/FF/implemented-notes.md` 与 `docs/FX/implemented-notes.md`：已落地任务的取舍、反向验证与未验证清单。
- `architecture.md`（接缝状态表、chunk 声明、内建桥接表）、`features.md`、`development.md`（套件表）、`troubleshooting.md`（新建会话失败、后台任务、变更面板无记录、命令超时）与 `ui.md` 同步更新。

## [0.4.0] - 2026-11-24

这一版整版重构：浏览器端文件编辑、客户端分层拆 chunk、`lib/` 按能力域重组，并修掉一批围栏、并发与可访问性问题。

### 新增

- **浏览器里编辑远端与本地文件**：预览头部铅笔打开就地覆盖正文的编辑器，远端与本地共用 `read-text` / `write-text` / `edit-text`（路由 33 → 36）；`version` + `revision` 双令牌，409 默认重载、覆盖二次确认，无 `force`；行尾 / BOM 原样写回，2 MiB 上限，审计不带正文。
- **编辑器内核、标签与查找**：按需加载 CodeMirror 6（15 种语言），取不到回落 `textarea`；窗口化语法高亮层（输入法 / 换行 / >512 KiB 时关闭）；多标签草稿按 buffer 保存；`Ctrl/Cmd+F` 字面量查找、`Esc` 先关查找条；行尾策略选择器，`beforeunload` 防丢草稿。
- **更多文本能读能写**：`lib/routes/text-encoding.js` 按 BOM → NUL 提示 → 严格 UTF-8 → 严格 GB18030 嗅探；修掉 WHATWG 标签被 `catch {}` 吞掉导致中文 UTF-8 误报 GB18030 的 bug；UTF-16 按原编码写回、GB18030 只读；>2 MiB 按 128 KiB 只读分页；仅 mtime 变化的 409 比摘要后重发一次。
- **慢链路读文件快一个数量级**：`lib/fs/read-window.js` 用 256 KiB × 4 并发窗口读（2 MiB 从 49.7 s 降到 6–8 s），修掉中段短读被当 EOF 的截断 bug；本地 probe 只读 8 KiB 样本。
- **文件树与停用行的新动作**：新建文件走 `POST /create-file`（0 字节、不自动打开）；不可编辑时铅笔改 `aria-disabled` + 红点 + `title` 理由；「已停用」每行可两步确认删除（`deregister`，会话归档）。
- **目录选择器：单击选中、双击进入**：两个 picker（浏览目录 / 新建远程工作区）的目录行左键单击改成**选中**（高亮 + `aria-current`），双击仍进入下一级；键盘第一次激活选中、再按一次进入。挂载与创建改用**选中的目录**，没有选中时用正在浏览的目录，并新增一行「将挂载 / 将创建：<path>」与按钮 `title` 说明目标；选中随列表刷新清空，`client-shape-smoke` +5、`path-preview-smoke` 74 → 85（真实渲染两个对话框，断言 POST 里的 `remotePath`，含反向验证）、`browser-rows-smoke` 19 → 23、`presentation-tokens-smoke` 75 → 78（后者学会读三元类名，否则新类会被误判为「未渲染」）。
- **删除工作区时分开问两件事**：已挂载与已停用两段列表每行都有「删除」，确认行里两个勾选框分别决定「删除工作区」（勾上走 `deregister`，不勾只 `detach`）与「删除会话」（归档，不删文件），两个都不勾时确认按钮禁用；「卸载」则不再带任何选项，固定保留记录与会话，`client-shape-smoke` +19。
- **面板三个 tab**：主机 / 工作区 / 设置，只渲染选中 pane，APG 键盘语义、模块级记住选中项、720px 居中列。
- **目录选择器跟随输入**：同目录前缀本地收窄，尾斜杠停顿 200 ms 只列一次目录；`GET /ls` 的 `dirs=1` 一轮往返、上限在远端、形状不符回退 SFTP，单子目录链折叠最多 16 层、软链不折。
- **远端技能发现（默认关闭）**：`.dsh/skills` / `.agents/skills` 由 `skill` 工具 rank 250 发现，规范化远端路径 + 自写 frontmatter 子集 + 读取过围栏；主机白名单、有界（200/32/64 KiB/5 s），读失败标 `complete: false`。
- **主机删掉后工作区标记已废**：行首红感叹号（`.sshwsp-hostgone`），仅当 `/hosts` 完整读过仍找不到 alias 时标，拉取失败不标；删除后 `refresh()` 立即生效，`client-shape-smoke` +10。

### 变更

- **右键菜单一份模型**：`rowMenuModel` / `blankMenuModel` + `renderMenuDom`，宿主 `ctx.contextMenus` 优先、否则自绘；只读策略按会话 + 根缓存 30 秒、上限 32；诊断报告按行着色；停用行只灰化 + SVG 电源标记，`republishBootNames()` / `installMarkWakeups()` 同步刷新，不再需要重载。
- **浏览器半边按层拆 chunk（主包 12,604 → 4,343 行）**：五个懒加载 chunk + 七个启动期 chunk，顺序 kernel → 图标 → 其余（marks 在 factory 期解构常量）；碰到模块级 `let` 的声明留主包；借名字走 `require('<插件 id>')` 接缝，叶子块无 seam。
- **`lib/` 按能力域重组**：八个域（`core` 零出边、环 5），`routes.js` / `patch-*.js` 各进子目录；四处「读不到答 0」改显式报错；注释 27,457 → 25,905 行。

### 修复

- **传输与写入围栏**：下载受 `ctx.sandboxPolicy` 约束（fail closed），写流错误不再吞掉发布截断文件；R-02…R-10（status provenance、mode 0644、JSON 413、统一拒绝形状、上传只 mkdirp 一次、键盘共用策略缓存、小文件 preload 等）。
- **转发与连接**：反向转发加 hold / close 钩子；保存转发按 id 复用；abort 在拨号前检查并释放监听；监视上限 64（`FS_TOO_MANY`）。
- **主机表单里可以先测再存**：底栏「取消 / 测试 / 保存」，`POST /test` 新增 `form` 分支——按屏幕上未保存的字段构造描述符（`store.descriptorForForm`，编辑时空口令沿用已存凭据）并 `engine.probeDescriptor` 真拨一次，成功即 `destroy()`：**不写存储**（主机记录与 `knownHosts` 都不动；主机密钥只比对不 pin，TOFU 仍由真正的连接完成）、不入连接池、不启动重连。保存与测试共用同一个 `buildPayload()` / `validate()`，结果以 `role="status"` 就地显示，表单任一字段改动后旧结果立刻失效；`engine` 抽出 `#dial()` 让探针与真实连接走同一握手路径，`fake-transport-smoke` 43 → 55（含「存储文件逐字节不变」）、`routes-smoke` 297 → 303、`client-shape-smoke` 402 → 417。
- **主机卡片的元信息行改成「就绪」打头**：`密钥/密码/agent · 就绪 · 来源` → `就绪 · 密钥 · ~/.ssh/config`。就绪是这行里唯一能让连接直接失败的事实，原来夹在中间，密钥缺失时卡片先念「密钥」再把警告推到余光里；`host-card-smoke` 34 → 38 钉住顺序。
- **与 `~/.ssh/config` 同名的主机不再能删或改**：存储记录若与某个 `Host` 块同别名，`listing()` 带上 `configAlias: true`，面板不给编辑 / 删除并打印 `hosts.configShadow`（删掉存储条目只会露出那个块、主机「自己回来」；改它会让本机其它 ssh 客户端解析到的东西悄悄变样）；`POST /hosts/delete` 与 `POST /hosts/save` 都改成先查配置别名并答 409，改名到空闲别名仍放行，`host-listing-smoke` 57 → 61、`host-card-smoke` 30 → 34、`routes-smoke` 290 → 297。
- **嵌套工作区停用不再误伤父目录**：围栏判据改为 `isDetachedTarget`（落在停用根下且不被任何在服务的根覆盖才拒绝），`protocol-smoke` 27 → 36、`detach-smoke` 加真实嵌套用例。
- **启用、标记与编辑器细节**：启用不再 `createCanonical` 新建记录；`ssh_workspace_hosts` 三态；保存回包固化 `savingPath`；文件大小守卫改 `EDIT_MAX_BYTES + 1`；`apply()` 的两处监听并入 disposer。

### 测试

- 内存 SFTP / 宿主 / 引擎 / 渲染替身收敛，裸检出可跑远端读写成功路径；三条长期红清除，partial 逐个打印跳过段。
- `text-encoding` 39 项与 10 个反向变异；`doc-numbers-smoke` 26 → 42；`dirs-listing` 改问同一 shell 的 `pwd -P`。
- 套件合并 104 → 81（13 组、断言不减），此后又新增表现层守卫等套件至 83；当前裸检出 73 passed / 3 partial / 7 skipped / 0 failed（5838 断言），lint / check:editor / check:docs / check:client-map 全绿。

## [0.3.6] - 2026-11-19

### 变更

- `lib/` 顶层模块 62 → 36、总数 83 → 57：十六个模块按「一件事一个文件」合并，逐组独立提交；套件 / 路由（33）/ 工具（11）/ 补丁（7）数不变，import 环 6 → 5。
- `escapeRegExp` / `positive` / `shellQuote` 并成 `lib/core/shared.js`，`tar` + `zip` 并成 `lib/transfer/archive.js`，`ssh-config` + `match-eval` 合一；`capabilities` / 七个 patch / `mode-gate` 与 `command-policy` 不合并。
- 合并带出两处真缺陷：`store.js` 两个 `dshHome()`（写 A 读 B）、`shell.js` 的 `quote` / `shellQuote` 并存（`ReferenceError`），均已修。

### 修复

- 「新建终端」菜单列本机 shell、远端跑 `sh -l`：新增 `lib/remote-shells.js` 接管 `shells()`，`ssh://` 一次 `command -v` 探测（`$SHELL` 优先、按家族去重），失败抛错可重试，按主机 + 代次缓存；启动侧用探测到的绝对路径 + `-l`。
- 沙箱 launcher（`landlock-run` / `bwrap` / Windows ACL runner）先剥再判 shell 家族。
- 新增 `modalLayer()`，五个弹窗 portal 到 `document.body`，滚轮可达；对话框表单固定、列表独滚动；`GET /ls` 加 `dirs=1`。
- `injectStyles()` 复用既有 `<style>` 改写，只改 CSS 不再需整页刷新。

### 测试

- 新增 `remote-shells-smoke`（49 项），`terminal-smoke` 40 → 43 项。

### 文档

- `features.md` seam 6 → 7，`architecture.md` 新增接管 `shells()` 一节，其余文档同步。

## [0.3.5] - 2026-11-19

### 新增

- `seams[]`：`installSeam()` 统一六个 patch 与 shell 接管，`installed` / `absent` / `failed` 三态由状态工具、`/status`、诊断给出。
- `lib/patch-sandbox.js` 把 `ctx.sandbox.confine()` 的远端 `workspaceRoot` 换成本机替身目录；`lib/patch-ptc.js` 接管 `ctx.ptcRuntime.resolve` 只换远端 cwd。
- `unwrapSandboxArgv` 多认打包版 exe 与 runner 形状；普通远端路径按三条判据路由到 git。
- 提交历史遮蔽官方 tab 下半 slot，`GET git-history` 只读、可折叠并记住状态。
- 「添加工作区」两段式（本地 / 远端）；会话归属自动补偿，重建索引后补 `attachSession`；侧栏分组与行自动回来，省掉「禁用 → 重启 → 启用」后的重启。

### 修复

- 浏览器终端按 `ssh2@1.17.0` 修三处（`setWindow` 无回调、`_write` 非 open return、`terminate()` 不等 close）；补 `inspectActivity`；按白名单选 shell。
- 「变更请求」上半显示 i18n key：`officialTranslateSeat()` 绑定官方条目 locale；`--namespace` 逐字保留；移除终端常驻 trace；内容采集失败记 `degraded`。
- 接缝装不上改记 `failed` 不让插件下线；`ownership` 统一由 `ownershipSnapshotCopy()` 拷贝、面板 `/status` 也带；补偿跳过 `subagent`、无条件重建、各 await 有预算。

### 测试

- `terminal-smoke` 23 → 38、`diagnostics-smoke` 49 → 65；新增八个套件（ownership 153、session-catchup 58、commit-history 158 等）；反向验证 50+ 处转红。裸检出 91 套件 4632 项。

### 文档

- `architecture.md` 新增三节、`troubleshooting.md` 新增四条，套件数统一为 91 / 4632 / 4882。

## [0.3.4] - 2026-11-14

### 新增

- 显式本机 scheme（默认 `local:`）：`local:/…` / `local:F:\…` 无条件本机读，存 `dsh-ssh.json`、保存即生效，未启用前缀明确拒绝。
- `@` 裸 POSIX 路径远端优先、miss 回退本机（默认关，仅读动词，附 `[ssh-workspace]`）；新增路由 `POST /passthrough/settings` 与 `/status.passthrough`。

### 变更

- scheme 规则服务端下发：前缀 ≥3 字符、`SCHEMES_IN_USE` 保留名表；存量不可用值降级并给出可见提示。

### 修复

- 空白处右键作用域收窄到 `[data-files-page]`；反向验证脚本先落备份、恢复挂信号；恒真大小写断言改为 `win32` / `darwin` 成对断言。

### 测试

- `local-passthrough-smoke` 88 → 231、`client-shape-smoke` 307 → 324、`tree-blank-menu-smoke` 16 → 40；裸检出 83 套件 4259 项。

### 文档

- `ui.md` / `protocol.md` / `troubleshooting.md` / `features.md` / `architecture.md` 与两个 README 同步。

## [0.3.3] - 2026-11-13

### 修复

- `ssh://` 会话读不到聊天框附件：新增 `localPassthrough`（默认 attachments / plugins），远端分支前做词法前缀直通，整目录 `$DSH_HOME` 被拒。
- `@F:\…` 引用：从会话历史恢复 `@` 引用，只认 Windows 盘符 / UNC，上限 256。
- `LOCAL_PASSTHROUGH_GUIDANCE` 写明直通只覆盖 `ctx.fs`。

### 测试

- 新增 `local-passthrough-smoke`（88 项），反向验证 20 confirmed / 0 not。

### 文档

- README 新增「本机路径直通」，`features.md` / `troubleshooting.md` / `architecture.md` 同步。

## [0.3.2] - 2026-11-11

### 新增

- 系统文件拖入远端「文件」树上传：落点决定目录，只收文件，复用 `enqueueUploads`。
- 本地树空白处菜单（新建文件夹 / 复制路径），`POST /mkdir` 按拼写分支、`realpath` 防逃逸。
- 多选整批拖入输入框；`caretRangeFromPoint` 按落点插入引用，不可映射时回退追加。

### 修复

- 新增 `lib/core/tool-schema.js`，`defineTool` 按 schema 投影返回值并记丢弃，`tool-results-smoke` 真跑 `execute` 断言丢弃为空。
- 同名工作区误标：本地 / 远端标题都存在时不标任何一方。
- 拖动插入后光标落在 chip 之后。

### 测试

- 新增五个套件（tree-blank-menu 16、tree-drag 24、tree-os-drop 60、composer-drop-point 42、tool-results 33）；裸检出 82 套件 3759 项。

### 文档

- README / `ui.md` / `protocol.md` / `tools.md` / `development.md` 同步。

## [0.3.1] - 2026-11-08

> **版本归属注**：`v0.3.0` tag（2026-11-06）发布时，本文件顶部仍是 `[Unreleased]`，其中已包含断点续传、目录下载、传输校验、状态来源、`ProxyJump` 建链、反向转发、`Include` / `Match`、命令确认策略、最近使用等条目；随后发 `0.3.1` 时整段被标成了 `0.3.1`，本文件因此没有单列 `0.3.0` 段。也就是说下面这些条目里有一部分实际在 `0.3.0` 就已交付。当时的原始记录见 `git show v0.3.0:CHANGELOG.md`。这里保留原段落结构、不拆分重写，是因为两版条目并非一一对应（多项在 0.3.1 时被重写或合并），硬拆反而会把 0.3.1 真正新增的条目（树多选、批量下载、行内重命名等）误归到 0.3.0。

### 新增

- 宿主「文件」树多选（Ctrl/Cmd 切换、Shift 区间、按会话 + 根记忆）；菜单文案固定，`resolveTargets` 唯一决定目标。
- 批量下载只问一次位置；行内重命名 / 新建 / 删除（`POST /rename` / `delete` / `mkdir`）；行右键菜单 220px 收窄。
- 统一传输队列（主机 1 / 全局 2，五态、重试补分片 + 双校）；速度与聚合进度环；`POST /upload-chunk` 分块、断点续传、目录下载（默认 zip、`?format=tar`）。
- `ProxyJump` 逐跳建链（`ProxyCommand` 仍拒绝）；反向转发、Include 跟随、Match 求值、命令确认策略、最近使用、状态 live / cached / stale。

### 修复

- 同一路径监视两次：按 `alias + 规范化路径` 建注册表、引用计数；错误提示统一 7 秒窗口可重试；分块 JSON / RFC 6266 / 2 小时超时；断线仅在有重连循环时重试、shell 记住起始目录；虚构能力移入 `UNPROBED_CAPABILITIES`。

### 移除 / 变更

- 清理 27 个零引用 i18n 键（335 → 308）；「浏览目录」只保留浏览挂载；关对话框不中断传输；唯一上传通道是 `POST /upload-chunk`。

### 测试

- 新增 `selection-targets-smoke`（77）、`toast-smoke`（87）、`watch-sharing-smoke`（36）、`transfer-retry-smoke`；裸检出 76 套件 3759 项。

### 文档

- 三辑优化文档合并为 `optimization-and-future03.md`，删三篇临时专题。

## [0.2.8] - 2026-10-31

### 新增

- **上游补丁的探测能区分「读的是绑定」与「读的是快照」**：新增 `lib/path-binding.js`，探测期间把 `path.isAbsolute` 换成记账包装，捕获了函数值的 schema 永远不碰它。
- **诊断判定与状态灯**：新增 `lib/diagnosis.js`，只读报告已打印的字段给出 `ok` / `warn` / `unknown` 三态（不探测、不连接、不读文件）。`/status` 与 `ssh_workspace_status` 新增 `diagnosis`。
- **报告补上三处漏掉的事实**：`## host keys`、被跳过的主机、连接代次。
- **断线后自动重连**：后台指数退避（1 秒起、60 秒封顶），面板卡片显示重连状态，`POST /hosts/reconnect` 跳过等待。
- **重连后恢复已存隧道**：该主机 `enabled` 的保存转发自动重开，普通首次连接不会重开用户关掉的隧道。
- **`engine.reconnect` 配置**：`baseDelayMs` / `maxDelayMs` / `maxAttempts` / `jitter`，传 `false` 退回旧行为。
- **菜单可用键盘操作**：方向键环绕移动、`Home` / `End` 跳首尾并跳过禁用项、`Tab` 关闭菜单。
- **诊断文本可导出**：`ssh_workspace_status` 新增 `diagnosticsSchemaVersion` 与 `diagnosticsText`，纯文本、默认脱敏，可直接贴进 issue。
- **主机列表能区分「空」与「读不出来」**：`ssh_workspace_hosts` 与状态接口返回 `skipped` / `storeError`。
- **文档数字从源码生成**：新增 `scripts/doc-numbers.mjs`，已接入 `npm run check:docs`。
- **远程环境自检**（F-06）：7 项工具与 4 项环境事实在一次往返内问完，三态 `present` / `absent` / `unknown`。新增 `GET /self-check` 与 `selfCheck` 字段。
- **`~/.ssh/config` 审计**（F-04）：新增 `lib/config-audit.js`，`ignored` / `lost` / `refused` 三种判定不合并，结果挂在 `HostStore.listing()` 每行的 `unsupported` 上。
- **远端命令审计**（F-07）：新增 `lib/audit.js`，容量 200 的有界环，脱敏在写入时发生。
- **一键支持包**（F-09）：新增 `lib/support-bundle.js` + `GET /support-bundle` + 面板「复制支持包」，组装而非采集，不做自动上传。
- **连接分代**（F-01）：`engine.generations` 记录每个 alias 的成功连接次数，第 2 代起说明「重连前启动的远端进程可能仍在运行」。
- **补丁的宿主契约成表**（O-15）：新增 `lib/core/upstream-contract.js`，每个 `patch-*.js` 声明它碰的宿主符号与退役判据。

### 修复

- **上游补丁把自己误判成「可以删除」**：探测曾报 `fixed` 并建议删掉 workaround，而宿主源码仍是 `refine(isAbsolute)`。现在要求证明 schema 读的是绑定，否则如实报 `broken`。
- **面板状态文案显示原始键名**：`connections.connected` / `connections.broken` 从未定义，已补齐中英文案。
- **失败重放会重复执行写操作**：写类 SFTP 操作不再重放，改标 `outcome: 'unknown'`；命令重放改为显式 `replay: 'safe'`。
- **推送式监视降级后轮询句柄泄漏**：`watch()` 改用单一可变句柄，轮询初始化失败也不再被静默吞掉。
- **原始字节上传绕开了 CSRF 前提**：`/upload` 要求 `application/octet-stream`，`/download` 走同一守卫。
- **跳板机主机被直连**：`ProxyJump bastion` 曾被判为「没有跳板机」并直连目标；现在字符串与数组都接受，按 first-wins 处理 `Host *` 与 `!name` 排除。
- **持久 shell 超时后下一条命令读到上一条的输出**：下一条 `run` 先发隔断屏障并丢弃之前输出；解码改用 `StringDecoder`。
- **传输暂存名可能碰撞**：加 16 位随机十六进制并用 `wx` 打开；下载侧改为与 `error` 竞速，写流出错不再永久挂起。
- **首次主机密钥落盘失败仍静默连**：现在记 `degraded` 诊断并在状态输出 `unpinnedHostKeys`，后来固定成功时自动清除。
- **并发首读开两条第二通道**：`streamChannel` 加 single-flight，元数据缓存改为缓存进行中的 Promise。
- **对话框缺键盘与读屏契约**：抽出共享的 `useDialogA11y`。
- **能力探测用子串匹配判断工具存在**：`stdout.includes('rg')` 会把路径里含工具名的情况误报为已装，现在走独立前缀行并整行匹配。
- **勾选「转发 ssh-agent」后目录浏览不可用**：该字段曾被塞进连接级 config，没有 agent 时 `connect()` 直接抛错；现在只在 exec / shell 通道表达。
- **本机没有 ssh-agent 时，认证失败被报成「取不到 agent 身份」**：现在连接前先用 `getIdentities` 问一次（2 秒超时）。
- **服务器禁止转发时，勾选该选项会让整条命令失败**：识别出这一种拒绝后重试一次不带该标志，结果带 `forwardingRefused`。
- **同一会话并发打开会泄漏一个 PTY**（O-06）：按会话名做 single-flight，失败不缓存，`dispose` 期间到达的会话自行关闭。
- **超过 30 分钟的下载会被空闲回收器摘掉连接**（O-07）：`inFlight` 在回调返回时减一，而下载的真正读取发生在之后；现在流一开就 `holds += 1`。
- **失败被答成 200**（O-10）：失败一律非 2xx，状态码由 `STORE_INVALID` / `STORE_CONFLICT` / `STORE_UNREADABLE` 决定。不是失败的业务结局仍是 200。
- **面板把「读不出主机列表」显示成「暂无主机」**（O-10 的另一半）：空态按事实分句，且缺口在列表非空时也显示。

### 测试

- 新增 `replay-smoke`、`watch-lifecycle-smoke`、`scratch-safety-smoke`、`host-key-smoke`、`host-listing-smoke` 五个套件。
- `shell-smoke` 新增 13 项：并发 `open` 只建一条通道、失败不入缓存、`dispose` 期间到货的通道被关闭。
- `routes-smoke` 新增 12 项：下载期间连接被 pin 住且流结束即释放；失败契约（409 / 400 / 502 / 404 / 200）。
- `client-shape-smoke` 新增 19 项：列表缺口与存储失败各自的措辞、对话框键盘契约。
- 汇总输出改为 PASS / SKIP / FAIL 三态，不再把 SKIP 当 PASS。

### 文档

- `architecture.md` 新增「后台重连」；`troubleshooting.md` 新增排查表；`features.md` 新增能力表；`ui.md` 记录卡片状态与诊断报告一节。
- 新增 `docs/optimization-and-future.md`：16 项优化的审阅、推进结果与反向验证、9 个能力方向（该卷已删除，内容并入 `docs/optimization-and-future03.md`）。
- 两个 README 的配置表补上 `engine.reconnect`，版本示例更新为 npm 上的 `latest`。
- 全量文档审阅：路由清单补齐 `hosts/reconnect` / `self-check` / `support-bundle`，源码结构表补上 8 个模块，套件表补上 7 个缺行，各处套件与断言计数统一为实测值（裸检出 44 套件 / 1733 项、真实装配树 1956 项）。
- 诊断环的容量与各导出面的条数分开写清（容量 40，`events` 取 10，`/status`、`diagnosticsText` 与诊断报告取 20）。
- 两篇既有文档补登索引：`docs/trigger-gates.md`、`docs/acceptance-prompts.md`（两页已删除）。

## [0.2.7] - 2026-10-24

### 新增

- **连接事件可查**：`ssh_workspace_status` 与面板 status 路由新增 `events`，记录最近的连接 / 断连 / 重连 / 降级事件。
- **统一命令入口**：新增 `npm test` / `npm run lint` / `npm run check:docs` / `npm run check`，CI 与发布流程改用同一组命令。
- **贡献者与安全说明**：新增 `CONTRIBUTING.md`、`SECURITY.md`。
- **退役模式单独成文**：新增 [docs/upstream-workaround-pattern.md](docs/upstream-workaround-pattern.md)，写明上游补丁该在什么信号出现时撤掉。

### 修复

- **退役信号只写进无人读取的日志**：上游补丁的退役信号原先只进 `ctx.logger`，本部署无人读；现在经状态接口的 `upstreamWorkarounds` 字段与一条 `upstream` 事件暴露。
- **「探不到宿主」被当成「宿主仍有缺陷」**：上游补丁的探测从布尔改为六态，两者不再混为一谈。
- **断言失败只说结论**：`projection-real-smoke` 中「缺陷仍然存在」的失败信息现在直接给出删除补丁的步骤。
- **加载失败的 peer 包被静默跳过**：检测器新增 `broken`（解析到但加载失败），套件失败而非跳过，且不再被报成「没装」。
- **真包与替身并存被报成「真包」**：整树判定要求所查的每个包都是真的，并存时报 `mixed`。
- **`boot-smoke` 自己维护一份 peer 检测**：现在统一走检测器。
- **两个 stub 缺少 `__dshStub` 标记**：`dsh-tools` 与 `cordis` 的替身已补上。
- **`ssh2` 缺失被说成「宿主 peer 包」**：现在按角色区分，本包依赖缺失给出 `npm ci`。

### 测试

- 新增 `tests/peer-mode-smoke.mjs`，用四态合成树驱动检测器自身。

### 文档

- [docs/upstream-workarounds.md](docs/upstream-workarounds.md) 的退役判据改按状态集说明，删除步骤补齐相关字段。
- `development.md` 新增「日志与诊断」一节，并校正套件与断言计数。
- `troubleshooting.md` 的连接排查改为先看 `events`。

## [0.2.6] - 2026-10-21

### 修复

- **`ssh://` 会话打不开**：`cwd` 为 `ssh://` 的会话打开时报「历史加载失败」，删缓存也无效；现在能正常打开。
- **npm 装出第二份私有宿主**：安装本插件时 npm 会另装一份私有宿主副本，插件随之加载到第二份 `dsh-fs` / Cordis（服务实例分裂）；现已不再发生。
- **版本约束从未生效**：`package.json` 里写在 `dsh.engines` 下的版本要求不被读取，已删除，改由 `peerDependencies` 声明。

### 清理

- 删除 `patch-terminal.js` 中从未被调用的 `remoteTargetOf`。
- 13 个只在本文件内使用的 `export` 收回为内部定义。
- 去掉 `routes.js` 未使用的 import，以及两条没有调用方的客户端 API 映射。
- 删除 16 个没有任何引用的界面文案键（中英词典同步，现为 163 定义 / 163 引用）。
- 删除 `scripts/verify-sftp.mjs` 中的死代码，以及仓库根目录遗留的 `.peer-stubs/`。

### 文档

- 新增 [docs/upstream-workarounds.md](docs/upstream-workarounds.md)：登记绕开宿主缺陷的临时补丁，含退役信号与删除步骤。
- 根 README 的「快速开始」补上从源码仓库使用的步骤：`git clone` 后必须先 `npm ci` 再重启客户端，否则插件不会加载（`ssh2` 是直接依赖，不随 clone 到位）。
- 根 README 的版本号示例更新为 npm 上当前的 `latest`。
- 校正 `development.md` 等文档中的套件与断言计数。

## [0.2.5] - 2026-10-19

### 修复

- **文件上传可以落到远端工作区之外**：`ssh_workspace_transfer` 与面板上传此前只做模式与范围判定，缺少挂载根与符号链接判定，同一路径 `write` 会拒绝而上传照常落下。现在上传与 `write` 共用同一道判定，递归上传对每个创建的目录逐一判定。
- **远端 `workspace-write` 拒绝写 `/tmp`**：本地允许的暂存目录在远端被判成工作区外，导致远端构建全部失败。现在会话范围与挂载围栏都认该主机的 `/tmp`，且只对已有挂载根的主机生效。
- **读不懂的沙箱模式在远端等于放行**：三个被认可的模式之外的任意字符串会同时跳过模式围栏与范围围栏，命令面更是按最宽模式执行。现在写入与命令一律拒绝，文案不再把它说成用户选的「仅可查看」。
- **范围拒绝的文案指向一条一定会再失败的出路**：补上「目标还须在某个已挂载工作区内，否则先挂载」。
- **「仅可查看」没能挡住远端写入**：会话切到 `read-only` 后 `write` / `edit` 仍能改写远端文件且无任何提示，而模型的系统提示要求它先试。现在按会话模式拒绝。
- **围栏外写入被报成「在 danger-full-access 下被拒，可升权重试」**：挂载围栏与停用围栏改用各自的错误码，真实原因能直达模型。
- **`ssh_workspace_transfer` 的上传不受模式约束**：`read-only` 会话能上传而同一会话的 `write` 已被拒。现在上传同样受模式门禁约束，下载不受影响。
- **命令执行完全不看模式**：`ssh_workspace_exec`、`ssh_workspace_shell` 与 `workdir` 为 `ssh://` 的 `bash` / `pwsh` 在 `read-only` 会话下照常执行（含 `rm`）。现在统一拒绝；`close` 与读取类操作不受影响。
- **终端同样不受模式约束**：`terminal_open` 与内建侧边栏终端在 `read-only` 下照常开 shell；会话在运行中被切成 `read-only` 后仍继续接受命令。现在开 PTY 与逐次写入都要判定，控制字节（SIGINT、关闭）保留例外。
- **`workspace-write` 没有收窄到会话自己的工作区**：可以写同一主机的兄弟根，也能写另一台主机的已挂载根。现在与本地一致。
- **策略解析失败被说成「用户选了仅可查看」**：文案改为说明这是接线问题、切换模式无用。
- **拒绝文案不再假装能升权**：这一族工具没有 `sandbox_permissions` 参数，改为给出「切换模式」这条真实出路。
- **在对话框里拖选文字会关掉整个流程**（[#1](https://github.com/siqyka/dsh-ssh-workspace/issues/1)）：遮罩的关闭判据改为「按下与松开都落在遮罩上」，只认主键，忙碌时拒绝关闭。

### 文档

- 补全命令执行面受模式约束的说明，并修正多处与实现相反的描述（「浏览目录」被说成已屏蔽、文件右键菜单遗漏上传与下载、路由与列表计数错误）。
- 补全错误码表（新增远端专用的 `FS_OUTSIDE_WORKSPACE`，补上 `FS_ABORTED`）。
- 两个 README 的全部仓库内链接与头图改为绝对 GitHub URL，修复 npm 页面上 12 个链接与头图失效。
- 新增 `scripts/check-doc-links.mjs`，校验文档链接、锚点与仓库内绝对 URL。

## [0.2.4] - 2026-10-18

> 0.2.3 的 tag 已推送，但该版本从未出现在 npm 上，因此 0.2.3 与 0.2.4 的全部改动都在本版首次发布。

### 修复

- **CI 在 Node 20 上崩溃**：代码用了 Node 22 才有的 `Promise.withResolvers()`，而 `engines.node` 声明 `>= 20`、CI 也按 Node 20 跑。0.2.3 因此完全没有发布出去。现在改为自带的等价实现。
- **客户端 bundle 语法错误也能全绿通过**：测试把 bundle 当文本读，一个解析不过的文件照样满足全部断言。现在增加语法解析检查。
- **向输入框拖入一个文件会生成约 22 个同样的 chip**：模块重复加载时监听器叠加。现在一次派发只消费一次。
- **空态 / 加载中 / 错误占位符失去内边距与居中**：一条样式规则被误删，已恢复。
- **`forget` 模式只清清单、不清围栏**：留下「面板里已无这一行、运行时却仍拒绝一切操作」的工作区，用户无从恢复。

### 新功能

- **端口转发持久化**：映射写入 `dsh-ssh.json`，面板可开启 / 断开 / 删除单条映射，并有「启动时自动开启隧道」总开关。已存映射强制严格端口模式，本地端口被占用就报错而非静默漂移。
- **面板列表滚动**：主机、端口转发、已挂载工作区、已停用工作区四个列表超过 5 条时改为滚动视口。
- **工作区停用 / 启用**：卸载改为可逆。默认保留工作区记录与会话（侧栏那一行仍在、置灰），可随时重新启用。
- **停用即全局停机**：停用的工作区对除 SSH 连接外的一切操作都被拒绝——读、写、列目录、变更监视、执行命令、开终端、glob / grep / git、文件传输。
- **`ssh_workspace_enable`**：新增工具与路由，重新挂载并取消归档；启用前会验证远端目录仍存在。

### 变更

- `ssh_workspace_unmount` 默认改为 `detach`（原为 `deregister`），新增 `mode` 与 `archiveSessions` 参数。
- `forget` 归一化为 `deregister`，旧拼写仍被接受。
- 「同时删除工作区记录」现在会同时清掉持久清单与运行时围栏。
- 断开主机与手动断开端口现在行为一致：映射保留、不留下任何可解释为故障的提示。
- `POST /test` 改为探测后释放连接；被端口转发钉住的连接不释放。
- `POST /hosts/disconnect` 连带拆除该主机的端口转发。

### 文档

- 新增 `docs/features.md`：按能力域列出完整功能清单，每项写清做什么、依赖什么、缺依赖时退化成什么样。
- 删除 `docs/optimization-plan.md`、`docs/roadmap.md`、`docs/_template.md` 三篇内部流程文档。

## [0.2.3] - 2026-10-17

### 新功能

- **远端 PTY 终端**：终端在 `ssh://` 工作目录上开在远端，补齐了此前唯一的能力缺口。启动的是远端自己的交互式 `sh`，不复用本机方言的命令行。
- **浏览器端下载**：文件选择对话框的每个文件行新增下载按钮，经 `GET /download` 流式取回字节并交给浏览器保存。

## [0.2.2] - 2026-10-17

### 新功能

- **端口转发恢复**：远端 dev server 映射到本机 `http://localhost:<port>`，映射随 SSH 连接存活，断开即关闭。
- **持久远端会话**：新增 `ssh_workspace_shell`，`cd`、导出的变量与后台任务跨调用保留。
- **本机 ↔ 远端传输**：新增 `ssh_workspace_transfer`，经 SFTP 双向拷贝，分块流式、不经对话内容；上传先写暂存名再 rename 发布。
- **`ssh_workspace_exec` 支持后台任务**：`run_in_background` 返回 job id，可用 `job_output` / `job_kill` 收集与终止。

### 变更

- **推送式变更监视**：远端有 `inotifywait` 时改用事件推送，变更即时上报；否则回落到自适应退避的轮询。
- **能力探测**：挂载时一次性探测 `rg` / `git` / `inotifywait`，缺失项提前给出提示。
- **每主机传输选项**：新增 `agentForward`（私钥不落到远端）与 `compress`，`~/.ssh/config` 中的对应项同样被识别。

## [0.2.1] - 2026-10-16

### 修复

- **`exec` 断连被误判为正常完成**：通道关闭时既无退出码也无信号，不再当成命令成功。
- **rename 回退误删目标**：远端不支持原子改名时，删除目标前先确认其存在，避免失败时误删无关文件。
- **`listDir` 串行 N+1 往返**：目录列举从 1+N 次降为 1 次。
- **主机存储的跨进程写入**：加入兄弟锁文件，读改写整体进入临界区。
- **`StreamTail` 重复拼接**：缓存拼接结果。

## [0.2.0] - 2026-10-14

### 新功能

- 新增 `POST /api/dsh-ssh-workspace/hosts/disconnect`：关闭指定别名的连接；仍有在途操作时返回提示而不是强行断开。主机卡片内联展示「已连接」状态。

### 变更

- HTTP 路由增至 10 条。

## [0.1.24] - 2026-10-06

### 变更

- 包名由 `@dsh-community/dsh-ssh-workspace` 改为 `@shiqyka/dsh-ssh-workspace`，以便发布到 npm。

### 安全

- 存储中的密码与私钥口令改为加密保存；`dsh-ssh.json` 不再出现明文。
- 启动时自动把老版本留下的明文凭据加密回写。
- 密钥文件缺失或被更换时，连接明确报错并提示重新保存该主机，而不是静默认证失败。

## [0.1.23] - 2026-10-01

### 修复

- 会话中 `@` 远端文件引用点击后预览报「读取失败：Maximum call stack size exceeded」：远端根下的裸路径会在路由与插件之间无限互相委派。

## [0.1.22] - 2026-10-01

### 安全

- 主机密钥 TOFU：首次连接记录指纹，之后不符即拒绝连接；新增「忘记主机密钥」入口。
- HTTP 路由增加 Host 头校验（仅接受回环地址）与 POST `Content-Type` 校验。
- 凭据存储文件与目录收紧权限，写路径接入符号链接围栏校验。

### 修复

- `exec` 输出跨块 UTF-8 解码安全，按字节截断不再切坏字符。
- `exec` 连接断开且无输出时自动重连重试一次。

### 性能

- SFTP 元数据短 TTL 缓存（仅读路径）。
- 远端变更监视自适应退避。
- `streamText` 按需启用第二条 SFTP 通道，大文件流式读取不占用共用通道。

### 工程

- 新增冒烟测试套件与运行器、GitHub Actions CI、锁文件。
- 引擎连接参数可配（空闲超时 / 连接超时 / keepalive / 回收扫描间隔）。

## [0.1.21] - 2026-10-01

### 变更

- 端口转发功能整体屏蔽，相关文档同步移除，本阶段不发布该功能。

## [0.1.20] - 2026-10-01

### 新增

- `@` 文件引用支持远端工作区：输入 `@` 即可搜索并插入远端文件路径。
- 文件进任务：侧边栏文件树支持拖拽到对话框，或右键「添加到任务」，以 `@` 引用形式插入。

## [0.1.19] - 2026-10-01

### 修复

- 0.1.18 引入的工作区向上探测崩溃（报 `not a remote workspace path: "ssh://<别名>"`）。

## [0.1.18] - 2026-10-01

### 新增

- 终端命令远程化：会话工作目录为 `ssh://` 时，命令以 POSIX shell 语义在远端执行。
- 远端文件搜索（ripgrep）与 git 变更追踪在远端执行。
- 远端变更监视（轮询式）。
- 大文件流式读取。
- 端口转发（本地监听 → 远端目标；0.1.21 起屏蔽）。

## [0.1.17] - 2026-10-01

### 新增

- 远程路径以 `@` 形式显示：`ssh://<别名>@/<路径>`（仅显示层，功能拼写不变）。

### 变更

- 发布文件脱敏：示例主机名与用户名替换为占位符；移除已废弃的第三方插件引用。

## [0.1.16] - 2026-10-01

### 修复

- 界面文案参数（如 `{ms}`）不再原样输出。
- 对话页工作区按钮标记匹配修复。
- 连接测试结果 toast 调整为顶部居中显示。

### 变更

- 远程工作区标记图标放大并按图标边界裁剪。
- 界面细节打磨：控件悬停 / 按下与焦点态、菜单与对话框入场动画（尊重 `prefers-reduced-motion`）、空 / 加载态、数字等宽排版。
