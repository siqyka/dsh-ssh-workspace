# 界面指南

> 插件在 DSH 界面里的全部出入口：面板四个 tab、对话框、文件树与多选、预览与编辑、会话窗标签、拖拽上传、表现层令牌。

## 一、面板与四个 tab

注册在 `sidebar.panellist`，图标 `ServerIcon`，标题「远程工作区」。正文四个 tab：

| tab | 内容（按页面顺序） |
| --- | --- |
| 主机 | 主机卡片：存储与 `~/.ssh/config` 回退、电源开关、测试 / 断开 / 立即重连 / 忘记密钥 / 浏览目录 / 编辑 / 删除（页内还有主机搜索框与配置文件路径行）→ 下方「端口转发」（表单与已存映射） |
| 工作区 | 「已挂载」与「已停用」两段；每行只给与该行状态相符的动作，**没有「新建」入口** |
| 审计 | 命令审计表（一屏 15 行、倒序、按工作区筛选、保留 1–2000 默认 200、磁盘上限默认 4 MiB、手动刷新）＋最近事件 |
| 设置 | 持久远端会话（有会话时显示）→ 双列卡片网格：左列跨两行的大卡「文件设置」（本机路径前缀、回退开关，经分隔线与浏览对话框展示文件、文件查看位置及条件显示收起输入区开关和传输策略分段隔开）／右列上「凭据保险箱」（主密钥信息块）、右列下「本地会话的 SSH 工具」（五个分组两列 chip 网格）→ 底部通栏「诊断报告」（错误/警告计数胶囊与摘要一行展示）→ 环境自检（默认关）→ 页脚 |

设置页四张卡片在 980px 外容器（932px 内宽）里按非对称网格排布（列宽约 `459px`，≤760px 窄面板自动按 DOM 顺序收成单列）：`.sshwsp-pref-file`（文件设置）占左列第 1–2 行，`.sshwsp-pref-vault`（凭据保险箱）占右列第 1 行，`.sshwsp-pref-tools`（本地工具）占右列第 2 行，`.sshwsp-pref-diag`（诊断报告）占第 3 行通栏（`grid-column: 1 / -1`）。
卡片与标题、按钮、分段开关、开关全部复用 `.sshwsp-card`、`h3`、`.sshwsp-btn` 与主题变量（`--sshwsp-surface`、
`--sshwsp-border`、`--sshwsp-radius-sm`），保证切换「主机 / 工作区 / 审计 / 设置」时圆角、字号与按钮尺寸一致。
卡片内开关和分段按钮靠右对齐，label 与 `?` 靠左对齐，避免控件甩到整页 932px 最右端。

分四个而不是九个长滚动分区：「端口转发表单在哪」不该取决于滚了多远。审计单独占一格，因为它是**一张要读
的表**而不是一个开关。行为约束（`tests/client/client-shape-smoke.mjs` 的「面板 tab」组钉住）：

- **只渲染选中的 pane**，不是四个都挂上再 `display: none`——否则所有 effect 与轮询一起跑；
- **选中项存模块级**（`panelTabChoice`）：宿主回到会话时会卸载整个面板，组件 state 会退回第一个 tab；
- **键盘是 APG tablist**：`role=tablist`/`tab`/`tabpanel`、`aria-selected`、`aria-controls`、roving
  `tabIndex`，左右环绕、Home/End 到两端、焦点跟选中走；切 tab 新 pane 滚回顶部；
- **行内滚动不换行**：多一个 tab 就换行会让下划线跳位。

`.sshwsp-panel-inner`：`box-sizing: border-box`、`width: 100%`、`max-width: 980px`、`margin: 0 auto`、
`padding: 72px 24px 40px`。980px 与参照整页对齐（720px 时主机卡像一张窄表单），72px 上边距让标题离开滚动
区顶边。居中**只能**靠 `margin: 0 auto`：`padding: 0 calc(50% - 360px)` 按包含块（整页宽）算百分比，1400px
页面上每侧 340px、720px 的列只剩 40px 内容，面板变成一条竖排文字（`client-shape-smoke` 禁止该形状）。

## 二、主机卡片

「主机」页「添加主机」标题栏（`sshwsp-section-head`）下方、搜索框旁靠右对齐显示一行 `配置文件：<路径>`（`sshwsp-path-note-right`），值来自 `GET /status` 的 `storePath`（`dsh-ssh.json` 的真实磁盘路径），悬停显示完整路径。搜索框按别名、地址、用户、备注或标签过滤（支持空格或中英文逗号分隔多个词，全部命中才列出）。卡片字段：别名、`user@host:port`、一行元信息。**「密钥就绪 / 未就绪」胶囊在最前**（唯一能让连接直接失败的事实，
key 认证且 `keyPath` 不存在时用警示色），其后是认证方式与来源（store / ssh-config）。别名行挂连接指示点与
状态词（连接中… / 已连接 / 已断开 / 重连中（第 N 次，M 秒后） / 重连已停止 / 待确认指纹 / 连接失败）与进行中计数。
连接失败（以及带 `lastError` 的重连标签）为带下划线的可点击文本：失败原文不在卡片正文铺红色大段文本，新出现的失败或失败原因变化由 `/status` 刷新触发 toast 一次（同一错误连续轮询不重复弹，恢复后再次失败重新提示；首次打开面板时已有的旧失败只作基线不补弹），点击状态词弹出「连接失败详情」对话框展示完整错误，支持复制详情与关闭（「待确认指纹」优先打开指纹确认框）。手动「立即重连」失败只弹一条「重连失败」错误 toast（含完整原因），不再触发第二条差分 toast。
首次连接的主机密钥尚未经用户确认时显示「待确认指纹」，隐藏失败原文与旧重试错误；保存后即已取得出示指纹，无需先点「测试连接」，重启面板后仍从 `pendingHostKeys` 恢复显示。它和端口转发行的「待确认指纹」都是带下划线的可点击文本，点击弹出指纹确认对话框（确认后 pin 并刷新），诊断 findings 的「去确认」按钮同样打开该对话框。地址
行下面可选描述、**标签胶囊**（否则按标签搜到的卡片上看不到那个词）、「最近使用 · N 天前」（列表按最近使用
排序，不写原因第一张卡看着随机）；「最近使用」放在「开机自动连接」开关正前方同一行（右上角组，窄面板时随开关落到信息列下方同一行），别名与标签节点带完整值 `title` 提示。带 `configAlias` 的存储卡多一行说明（去 `~/.ssh/config` 改）。信息列弹性基准为 260px（不用 `auto`），标签换行显示，长备注与多标签不会让按钮组掉成独占一行的右对齐。

| 控件 | 调用 | 语义与边界 |
| --- | --- | --- |
| 测试连接 | `POST /test` | 只做握手级探测（TCP + SSH 握手与主机密钥校验，不认证、不发凭据）后释放；已存主机未确认的指纹仅本次接受并把出示指纹记为待确认（面板随状态刷新显示「待确认指纹」，忘记密钥后再测会重新出现）；结果走顶部 toast（成功带往返毫秒），成功不证明密码/私钥有效；连接指示点不会被一次探测点亮 |
| 开机自动连接 | `POST /hosts/intent` | 每卡一个勾选框，**只写意图**（`autoConnect`）；勾上不拨号、取消不断开；勾选态只读意图不读 socket；别名未定义回 404 |
| 断开 | `POST /hosts/disconnect` | 仅 `connected` 时出现；关闭池化连接**并连带拆除该主机全部端口转发**（`closedForwards` 数进 toast）；结果与端口行「断开」完全一致：映射保留、意图置断、**不记错误** |
| 立即重连 | `POST /hosts/reconnect` | 仅在后台重连状态（等待 / 已停止）出现，跳过退避试一次 |
| 忘记主机密钥 | `POST /hosts/forget-key` | 清 TOFU 记录，需就地确认 |
| 确认首连指纹 | `POST /hosts/trust-key` | 首连卡片上二次确认后记录用户核对过的指纹并重放原操作 |
| 浏览目录 | — | 打开 `DirectoryBrowser` |
| 编辑 / 删除 | — | **只属于纯存储主机**；`ssh-config` 行与带 `configAlias` 的行不出现，服务端同样 409 |

`broken` 与后台重连中**不出现「断开」**——同一行已写着「已断开 / 重连中」，再给一个「断开」是在提供一个
不存在的状态；这两种状态由「立即重连」承担。刷新节奏：有在重连的主机时每 5 秒（否则倒计时停在原地），
否则每 10 秒（点亮没通知的绿点）；只在浏览器可见时跑。

表单布局与控件：弹窗为横向宽表单（宽 `840px`，视口 ≤680px 自动退回单列、标签移到输入框上方），左侧标签右对齐
（必填项带 `*`），右侧放控件与说明。字段顺序：别名、主机地址（与端口同一行，`:` 分隔）、认证方式（`密钥文件` /
`密码` / `SSH Agent` 分段按钮替代原下拉框，切换后只显示对应凭据字段）、用户名及对应凭据字段、备注（多行文本框，可上下拖动底边调整高度，上限 70 字）、标签。
「默认目录（含浏览…）」、「跳板机链」与「转发 ssh-agent / 压缩传输」开关收进「高级选项」折叠区：默认收起；编辑已有非默认值
（已填默认目录、已配跳板机链或已开启任一开关）时自动展开，避免隐藏已保存的配置。跳板机链每行有已有别名下拉（排除当前别名）与手输 token 输入框，
支持添加、删除、上移、下移，按用户所见顺序显示 `describeChain` 风格预览，并提示「未登记的自定义跳点只用 SSH Agent 认证；需要密码/指定密钥请先建主机条目」；
保存 body 带 `proxyJump` 数组（清空传 `[]`），编辑时回填已存数组，最终以服务端校验为准。`HostEditor` 独占 `.sshwsp-host-*` 类名，
不影响其他共用 `.sshwsp-form` / `.sshwsp-field` 的弹窗。各输入项的说明（含「留空保持不变」、私钥路径示例、备注字数、
标签规则、默认目录说明）放进输入框 `placeholder`，不再在下方另起提示行；两个连接开关的说明放进开关标题旁的 `?`
气泡提示（向上展开以免被弹窗底边裁掉，悬停或键盘聚焦 `?` 展开，点 `?` 不切换开关）。两个开关排在默认目录输入框所在的右栏里（第一个开关与上方
输入框左边缘对齐），标题与开关拨钮紧挨，两组开关之间保持较大的横向间距；窄屏下两组上下排列。

私钥路径右侧有钥匙图标按钮，点击打开本机私钥文件选择弹层（`LocalKeyBrowser`）：私钥文件在本机而不是远端主机上，
因此列表来自只读路由 `GET /local-browse?path=…`（只返回名称、完整路径与是否目录，不读文件内容；包含 `.ssh` 等隐藏目录；
支持 `~` 与 `~/.ssh` 快捷跳转；若传入路径是文件则打开其父目录；非绝对路径返回 400）。单击文件选中、双击
直接回填；选择只写入输入框，保存仍只由「保存」触发。

表单行为：密码与密钥口令**从不回传浏览器**，编辑时留空表示保留原值，切换认证方式必须重填。底栏「取消 / 测试 /
保存」——中间的测试把**还没保存的表单**交给服务端只做一次握手级探测（不认证、不发凭据）、随后断开：它回答
「屏幕上这台现在连得上吗」，**什么都不写**（不建记录、不 pin 主机密钥；表单草稿不建待确认记录）；测试成功只证明可达与主机密钥状态，
不验证密码/私钥。保存与测试共用 `buildPayload()` 与 `validate()`。测试结果直接显示在底栏左侧（绿点 + 「可连通（N ms）」
或红点 + 「连不上：…」带服务端原话，校验不通过也在同一位置提示），**不再弹 toast**；表单内容改动后旧结果立即变成灰色
「表单已修改，测试结果已失效，请重新测试」。已记录主机密钥不匹配仍在表单内显示 `HostKeyMismatchCard`。

测试、保存、目录浏览与挂载、新建工作区、已存端口转发的保存或开启、主机卡片「立即重连」、启用已停用工作区
收到首次连接拒绝（`hostKeyUnpinned`）时，只显示 `HostKeyFirstTrustCard`：给出 alias、keyType 与出示指纹，
提示先用 `ssh-keygen -lf` 等方式核对；初始只有「核对并确认此指纹」，点开才出现二次确认与取消，确认后调用
`POST /hosts/trust-key` 并重放刚才的操作。该卡出现时不再并列显示红色失败文本或错误 toast：面板主机卡片与
转发行显示「待确认指纹」并隐藏拒绝原文，重试中的旧错误也隐藏；卡片自身的确认失败原因仍留在卡片上。
收到指纹不匹配拒绝时显示 `HostKeyMismatchCard`（已记录 / 本次出示指纹并排，初始只有「忘记此主机密钥并重试」；
点开才出现中间人警告与确认 / 取消），确认后先 `POST /hosts/forget-key` 再重跑测试或保存；错误文本与错误 toast
照旧保留，失败的原因留在卡片上。文件树行菜单「挂载为工作区」没有 React 卡片，遇首连拒绝只提示到远程工作区
面板确认指纹（不显示拒绝原文），确认后点重试即可成功。

## 三、添加工作区双入口

插件占两个 directoryFlow 槽：`sidebar.workspaces.directoryFlow` 与 `conversation.hero.workspace.directoryFlow`，
以负优先级 `-100` 遮蔽部署自带的本地选择器（插槽核心渲染**最低**优先级的占用者，且不卸载内建实现）。弹出
锚定菜单（宽 250px，`FLOW_MENU_WIDTH_ROOMY`）两行：**本地**（FolderIcon，先渲染本部署已装的直接 browse occupant，
经 `ctx.slots.entries(hole)` 取原始条目复用；DSH 0.2.3 起槽里改放转发器 `DirectoryFlowOutlet`，则经宿主提供的
`renderFactorySlot` 渲染同一个 `directory.browser` 工厂——本插件自己的占用者带 `sshwspFlowSlot` 标记，不参与
转发器识别；两侧都没有时才回落 `__DSH_DIRECTORY_PICKER__` / `uiWorkspace.pickDirectory()`）与**远程**
（`RemoteMarkIcon`，打开「新建远程工作区」）。

锚定：触发按钮不传给占用者，所以插件在捕获阶段监听 `mousedown` 记住最近一次按钮位置（3 秒内有效，避免键盘
打开时菜单瞬移），菜单定位在按钮右侧 8px 并钳制在视口内，resize 重算；点外部或 Esc 关闭。

## 四、浏览目录对话框（`DirectoryBrowser`）

与「新建远程工作区」的选择器不是同一个组件（那个是 `RemoteWorkspaceDialog`），这里只浏览与挂载。同一组件也以 `mode: 'pick'` 供主机编辑器选择默认目录：底部按钮改「选择此目录」（`browser.pick`），提示行改「将选择：<path>」（`browser.pickedPick`），点选只回调调用方、不发任何请求（不挂载工作区）；可选 `initialPath` 决定首帧列出目录，缺省仍为登录目录（`GET /ls` 不带 `path`）。

| 事实 | 说明 |
| --- | --- |
| 工具栏在列表之外 | 标题栏 / 工具栏 / 列表是兄弟，列表是唯一滚动容器；`.sshwsp-browser` 用 `overflow: clip`（`hidden` 会让它成为永不滚动的滚动容器） |
| 只有目录行 | 请求带 `dirs=1`，服务端在施加上限**之前**滤掉文件；`total` / `truncated` 数真正显示的行 |
| 单击选中 | `.sshwsp-entry-picked` + `aria-current`；双击进入；键盘激活（`Enter` / `Space` 产生 `detail === 0`）同样只选中、再按一次才进入；选中项随刷新清掉 |
| 无上传 / 下载 / 多选 | 没有大小列、勾选框、批量条 |
| 路径栏本地收窄 | 同目录前缀大小写不敏感、零往返；尾斜杠停顿 200 ms 发一次请求；拼全的目录名只收窄、不自动进入；**没有 `onBlur` 复位** |
| 底部「挂载此目录」 | 按选中行（无选中按当前路径）创建 + `capabilityNotes`（`rg` / `git` / `inotifywait`）；`browser.picked` 写「将挂载：<path>」，按钮 `title` 同 |
| 首帧 | 路径 `null`，首次 `GET /ls`（不带 `path`）返回登录目录后回填 |
| 三态 | 加载中 / 空目录 / 无法加载互相独立 |
| 主机密钥不匹配 | 列举失败与挂载失败各自显示一张 `HostKeyMismatchCard`；确认后先忘记该别名密钥再重跑对应列举或挂载 |

外壳无边框，工具栏、行、「将挂载」共用 20px 内边距，标题栏用 `.sshwsp-dlg-head`。「单击选中，双击进入」是工具栏与列表之间的提示带（`.sshwsp-browser-hint`，换行不裁断）；`browser.fileHintNote` 只在「展示文件」开着时追加，是独立文案键。

### 两个 picker 共用的骨架

`.sshwsp-dialog-body` 不滚（`overflow: hidden` 的 flex 列）；`.sshwsp-form` 与 `.sshwsp-browser-header` 是 `flex: 0 0 auto`，列表 `flex: 1 1 auto` + `overflow-y: auto`；`.sshwsp-dialog-fill` 给的是下限 `min-height: min(360px, 60vh)`，不是固定高度。

`@media (max-height: 620px)` 收紧表单 / 标题栏 / 底栏内边距；`@media (max-height: 500px)` 把 `88vh` 换成 `calc(100vh - 12px)` 并隐藏 `.sshwsp-dirlist-hint`，但「将挂载 / 将创建」那行不隐藏。两块规则必须在样式表**最末**。

`modalLayer()` portal 到 `document.body`：侧栏 `.scrollArea` 绑了 `passive: false` 的 wheel，`.composerSeat` 的 `will-change: transform` 会改写 `position: fixed` 的包含块。

### 文件行只是「这里有什么」

文件行是 `div`：灰色、带图标、无 hover，没有 `onClick` / `onDoubleClick` / `tabIndex`，不带 `aria-current`。打开时一次全量列目录，排序目录优先，`total` / `truncated` 计全部条目；两种模式下目录行的单击 / 双击 / 键盘语义逐字段相同。

## 五、顶部提示（toast）

面板、文件树与传输反馈共用**同一个** DOM toast 控制器（`notifyUser` / `transferNotice`），同一时刻只有一个
节点；新提示替换旧时旧计时器一并取消。文案全走 i18n，中英同键。

| 场景 | 计时与关闭 | 动作 | 焦点 |
| --- | --- | --- | --- |
| 成功 / 中性（`ok` / `muted`） | 7 s；悬停暂停、移开重计满；点击、Esc 提前关 | 无动作 | 出现不抢，关闭不移动 |
| 错误（`err`） | 同上；`role="alert"` 立即播报 | 「详情」展开诊断码 + 原始错误；「复制」；「重试」仅在该动作可安全重放时渲染 | 同上；用户进入后关闭，焦点回来源 |
| 不可重放错误 | 同上 | 只有详情 / 复制，**不渲染灰色重试** | 同上 |
| 传输在途 → 结果 | 在途不计时；结果就地改写同一节点，从结果时刻起算 7 s | 失败带诊断码 / 原始错误；整批不提供重试（重试在队列行上） | 同上 |

- **只有一个节点**：复制、详情、重试、在途→结果都就地改写同一元素，不新增第二条、不重置 7 秒窗口。
- **重试门控**：只有「测试连接、立即重连、断开、启用、自检、打开诊断报告」给重试；卸载、忘记主机密钥、
  转发保存 / 切换 / 记住、启动自动开启、重命名 / 删除、传输批次都不给——它们可能已部分落地，重放不幂等。
- **复制失败不静默**：剪贴板缺失或被拒时自动展开详情、用 `Range` / `Selection` 选中整段诊断并写「已选中，
  可按 Ctrl+C 复制」。
- **焦点**：`tabIndex=0` 让提示可键盘到达，但出现时不调 `focus()`；关闭时只在 `activeElement` 确实在提示
  内部时把焦点还给来源。

## 六、五个对话框的遮罩关闭（`backdropDismiss`）

`HostEditor`、`DirectoryBrowser`、`ReportDialog`、`RemoteWorkspaceDialog`、`HostPowerDialog` 共用
`backdropDismiss(close)`：判据是**按下与松开都落在遮罩上**，不是「click 落在遮罩上」。`click` 的事件目标取
**按下点与松开点的最近公共祖先**——在输入框里拖选文字、把鼠标拖到框外再松开，浏览器仍把 click 派发到遮罩，
`onClick: onClose` 会在用户选字半途把流程关掉。

- **只认主键**（`event.button === 0` 才置位）：`click` 从不给副键派发，不加这道门「右键按在遮罩上松开」会
  凭空关闭。**松开侧刻意不设门**：touch / pen 的 `pointerup` 在部分引擎报 `button: -1`，门住它触屏就再也
  关不掉。
- **状态写在元素上，每次 `pointerdown` 无条件覆写**：拖出窗口再松手多数平台不派发 `pointerup`，靠「松手时
  清理」会让残留的「已按下」漏到下一次手势；遮罩是祖先节点，来自内部的按下会冒泡上来覆写为 false。
- **忙碌时关闭被拒**：目录浏览器传输中、创建工作区接纳中都不可遮罩关闭。
- **对话框本身没有 Escape 关闭**：唯一出口是取消 / 关闭按钮与标题栏 ×。加 Escape 要先处理「下拉框或文件
  选择器正吞这个键」，需真机验证。

文件编辑器**不在这个名单里**：它不是对话框、没有遮罩，`Esc` 绑在自己的 `keydown` 上。
`tests/client/backdrop-dismiss-smoke.mjs` 钉住遮罩总数是 5，且编辑器 chunk 里不许出现 `sshwsp-backdrop`。

## 七、新建远程工作区对话框

一次完成「选主机 → 选目录 → 命名 → 挂载」，骨架同上，但**表单是三个字段**（`工作区名称`、`远程主机`、
`工作目录`），**一律占满 580px**：一列长短不齐的控件比一个偏宽的输入框更乱，而只有三个字段、没有长到需要
分栏。路径栏下面紧跟 `remote.enterHint`（它说的是路径输入框的行为）；「将创建：<path>」（`remote.picked`）
在**列表下方**，与「将挂载」同位置同字号。主机下拉框左侧是插件自己的 `RemoteMarkIcon`（对向 chevron，16px，
`.sshwsp-select-adorn` 绝对定位）——面板里每处「远端」都戴这个 mark，而地球在这个字段上说的是「互联网」，
不是「哪台已保存的主机」。

若该主机存了 `defaultDir` 且能列出，**先打开 `defaultDir`**（不开登录目录）；若 `defaultDir` 已不可列，只回退一次到
登录目录并在对话框内显示 `remote.defaultDirFallback` 提示，对话框保持可用；无 `defaultDir` 仍从登录目录开始。
工作区名称在用户手动改过之前跟随当前目录末段（根目录 `/` 无末段时回退为主机别名），一旦在名称框里输入过就不再被切目录或切主机覆盖。

流程：拉主机列表默认选第一台（打开默认目录或登录目录）→ 逐级浏览（`GET /ls?alias&path&limit&dirs=1`，默认 `writable: null`）→
**可写探测**（条目先渲染，随后客户端带 `withWritable=1` 发第二次请求补判定）→ `POST /mount` 携
`{alias, remotePath, title, register: true}`。**先注册、后接纳**：挂载路由在宿主接纳该路径之前就按所填名称
登记工作区，宿主随后解析到既有记录，避免以派生标题重复建条目。

**起始目录**：所选主机保存了 `defaultDir` 时，首次列举带 `path=<defaultDir>`；该目录列不出来（被删、无权限、账号变化）只回退一次到登录目录（`GET /ls` 不带 `path`），并在对话框内显示 `remote.defaultDirFallback`（默认目录无法打开、已回退到登录目录）；没有默认目录（含来自 `~/.ssh/config` 的主机）保持从登录目录开始。

**名称跟随**：用户尚未在名称框输入时，名称跟随所选目录（单击选中的行优先，其次当前列出的目录）的路径末段；目标为 `/` 时回退主机别名。一旦在名称框输入（touched），后续切换目录或主机都不覆盖；提交时仍允许留空，由服务端按路径末段兜底（现有规则）。

**可写探测不在浏览路径上**：`GET /ls` 默认不判定可写性，响应 `writable: null`（表示本次未判定，
不等义于不可写），`dirs=1` 快路径也不增加往返。只有带 `withWritable=1`（大小写与首尾空白不敏感，
`true` / `yes` / `on` 同样认，其它拼写按关闭处理、不报错）时才判定：`dirs=1` 快路径复用同一次命令的
结果，SFTP 回退路径执行 `test -w` 探测并沿用失败按可写处理的语义。界面三态：`true` 无提示、`false`
显示 `remote.notWritable` 红色警告并禁用创建、`null` 显示一行「正在确认写入权限…」且同样禁用创建。
第二次请求失败时显示原因与「重试」按钮；每次列举最多一次额外请求，没有轮询、定时器或缓存。
旧服务端若在列举里直接返回布尔值，则不需要第二次请求，行为不变。

**主机密钥不匹配**：列举（含可写判定请求）或创建收到 `code: 'hostKeyMismatch'` 时，在对话框内显示
`HostKeyMismatchCard`（沿用该弹窗的列表与底部布局，不替换原有错误文案）；确认「忘记并重试」后先调用
`POST /hosts/forget-key`，再重跑刚才失败的列举目标（预览保持预览语义）或创建请求；忘记失败在卡片上显示原因。
未确认时不会调用忘记接口，也不会自动信任新密钥。

### 编辑工作区里添加远端文件夹（`mode: 'add-folder'`）

宿主的「编辑工作区」对话框在目录列表下方点「+ 添加文件夹」时渲染 `workspace.dialogs.directoryFlow` 槽。
插件以负优先级占用它，按目录行的 `title` 判定当前编辑的工作区来源：

- **本地工作区**（目录行都不是 `ssh://`）：委托宿主原生的 `directory.browser` 工厂流程（缺失时回退本地
  picker），不弹任何远端界面，也不出现「本地 / 远程」二选一菜单。
- **远端工作区**（任一行以 `ssh://` 开头）：直接打开 `RemoteWorkspaceDialog` 的 `mode: 'add-folder'`——
  标题「添加远程文件夹」，无工作区名称输入框，选主机 → 浏览目录 →「添加文件夹」。可跨 SSH 主机添加多个
  远端目录；目录不可写时不可提交。
- **身份不可判定**（目录列表为空或读不到行）：不弹选择器，只在外层编辑弹窗报一次错。

边界：根目录 `/` 不可选；目标与会话 cwd 重叠 / 为其祖先，或与已挂载根、环境里其它目录重叠 / 包含时，
弹层弹出内联二次确认写明影响面。挂载或目录校验失败（未连接、凭据 / 指纹、目录不存在、主机停用）的原因
留在弹层内，不关闭外层编辑弹窗。添加的目录先以 `register: false` 挂到当前进程内存，**保存后才写入该
工作区环境的 `resources`**（不新建工作区记录、不在侧栏单列），保存落盘即触发服务端 `domain/changed` 对账
立即补挂，重启或重新打开后也会自动恢复挂载；取消保存的临时挂载由对账（30 分钟 TTL 租约 + 关闭外层编辑弹窗
统一释放租约 / 打开弹层 / 服务端 `domain/changed` / 进程重启后的首次对账）从内存摘除，只摘挂载根、
不把目录标成「停用」；停用工作区的附加目录不会在启动或补挂时复活，停用主机的目录也会跳过。
**写入与上下文在保存挂载后立即生效**：附加目录保存进 `resources` 且挂载根在位后，模型 `write` / `edit`、
`ssh_workspace_transfer` 上传与面板文本写 / 改即可写入（`workspace-write` 下也放行，cwd 不变）。模型上下文
会按原生同款 `Other directories of this session: [...]` 列出当前已挂载的附加目录（提示模型用完整 `ssh://`
路径访问，裸相对路径仍按会话 cwd 解析）。目录列表的远端行显示远程箭头角标（`:has()` 不可用时降级为
目录名前缀角标，不可用行保留宿主警告三角）。

读面边界：添加文件夹不把新目录加进文件树 / `@` 引用 / 改动摘要 / git 面板的可见根，这些仍跟会话 cwd
与主根；远端 `ssh://` 拼写可直接读。保存与调用使用实际拼写 `ssh://别名/路径`（不带 `@`）。

## 八、停用主机的确认框（`HostPowerDialog`）

主机卡左侧的电源钮（存储与 `ssh-config` 主机都有）不是「点一下就关」：它不可撤销（中断命令、关 shell、隧道、
监视、终端并断开连接），所以先确认再 `POST /hosts/toggle`。

- **窄壳**（`.sshwsp-dialog-narrow`，480px）。确认框不是阅读面。
- **正文自己带内边距**（`.sshwsp-dialog-body-pad`）：骨架正文是 `padding: 0` 的滚动视口，确认框的段落**就是**
  内容。这条规则必须写在骨架规则之后——两者都是单类。
- 内容分层、强度递减：一句话起因 → **来自实时计数的清单**（`hosts.resources.*`；没有正在使用的资源时换成
  「当前没有正在使用的连接或任务。」，而不是空态虚线框——这里什么都没坏）→ **后果带**（`.sshwsp-warnnote`，
  暖色底 + 描边：「停用后不可再用，直到重新启用；重新启用不会自动重连。」）→ 一句减免（工作区与会话不删除）。
- **按钮点名动作**：取消 / **确认停用**（`btn-danger` 描边红）。不做「不再询问」。请求在途时三者都被拒。

**关是「立刻」，不是「下次」**：一次 `POST /hosts/toggle`，服务端先持久化、再关闸、再拆（在途命令、池化
连接、持久 shell、正反向转发、变更监视、远端终端），成功即 toast 并把开关拨到关。**关要确认、开不要**：
关会打断工作，开不打断任何东西也不主动拨号。**置灰不是锁定**：`/status.disabledHosts` 与
`/status.unconfirmedHosts` 让名下工作区与会话行变暗（`data-sshwsp-hostoff`，与「已停用」的
`data-sshwsp-disabled` 是两个属性），但不禁止点击——真用不了时路由回 409 说明「先打开主机开关」或返回
`hostKeyUnpinned`。**失败留在原地**：开关失败时卡片不翻转，错误留在确认框里；开开关失败走顶部 toast
（`SSHWSP-E-HOST-POWER`）。

## 九、远端标记与停用置灰

行图标没有插件插槽，远端标记是 **DOM 装饰**（`src/client/marks/index.js` 的 `installRemoteWorkspaceMarks()`）：不删改 React 节点，只用内联 `style` 隐藏文件夹字形、旁插带 `data-sshwsp-mark` 的 svg（对向 chevron 16px、`flex-shrink: 0`）——**不拿文件夹图标冒充本地**。三原则：React 安全、`MutationObserver` 监听 `document.body` 自愈、身份匹配（live `workspaces` store 的 `getSnapshot()` 取 id / title，不可达时退回 `/status`；侧栏行按 id，菜单与 hero 按钮只有标题，故 basename 也计入）。

同名是常态（本仓库既是本机检出又是 `ssh://` 挂载）：远端 title / basename 进 `titles`、本地进 `localTitles`，两边都有的标签**不标识任何一方**——`remoteMarks.titles.has(text) && !remoteMarks.localTitles.has(text)`。`remoteTitleMatch` / `detachedTitleMatch` 是唯一入口；`titlesSettled` 只在读过 DSH 自己的 store 后置真（`/status` 只回报远端），服务不可达时只做 id 匹配。

| 事实 | 判据 |
| --- | --- |
| 盒子当场取 | `REMOTE_MARK_VIEWBOX` 来自 chunk，factory 期解构会冻结 `''`，空 viewBox 的 svg 不缩放；四个借名经 `bundle()` 调用时读，viewBox 另挂字面量兜底 |
| 置灰选择器 | `[data-sshwsp-disabled="1"] { opacity: .5 }` + `::after` 电源 mask（不用 `⏻`：U+23FB 缺字形） |
| 主机密钥未确认 | `/status.unconfirmedHosts`（无已确认 `knownHostKey`，含待确认与已忘记）并入同一 `hostoff` 置灰集合：侧栏行、会话行与面板工作区行变暗，面板不挂「主机关机」徽标而挂「待确认指纹」小标；确认指纹或恢复后自动变亮，忘记后立即变暗（`refreshStatus` 同步 marks） |
| 会话行 | `session:<id>` 不带工作区信息，成员关系由 `/status` 的 `workspaces[].sessionIds` 下发；同规则置灰、留在原分组——删行等于替用户藏会话 |
| 不拦点击 | 不用 `pointer-events: none` / `inert` / `aria-disabled`：点开会话、展开分组、行内按钮照常，真用不了由宿主报错；重新启用走面板「启用」或 `ssh_workspace_enable` |
| 回收 | 扫描只在 DOM 变化或调用方递来新数据时触发：`client.chunks.js` 声明借名与顺序，`unmetBorrows()` 检查后 `Object.assign` 发布；`installMarkWakeups()` 在重获焦点 / 可见时重拉 `/status`（`MARKS_WAKE_INTERVAL_MS` 节流）；`knownDisabledPaths` 每次重新收集都传回 |
| 工具文案 | `SSH_WORKSPACE_GUIDANCE` 点名 `ssh_workspace_hosts` / `_mount` / `_unmount` / `_enable` / `_status` / `_exec` / `_shell` / `_transfer` / `_forward` / `_unforward`；停用错误带 `the remote workspace is detached` 并指向 `ssh_workspace_enable` |

## 十、已挂载与已停用

| 分区 | 来源 | 每行操作 |
| --- | --- | --- |
| 已挂载的工作区 | `/status.mounted[]` | 「卸载」→ 就地确认行；「删除」→ 两个勾选框 + 确认行 |
| 已停用的工作区 | `/status.disabled[]` | 「启用」；「删除」→ 同上 |

按服务端顺序，超过 `LIST_CAP = 5` 行滚动；空态 `mounted.none` / `detached.none`。已停用段**始终渲染**——这是用户得知「卸载之后还留了个东西」的唯一途径。

| 判据 | 表现 |
| --- | --- |
| 主机被删 | 两段都带红色感叹号 `.sshwsp-hostgone`（`role="img"` + `aria-label` / `title`）；判据是 `/hosts` **完整读过**后仍无该 alias——拉取失败（`hostListingLoaded` false）、`storeError`、`skipped` 都不算「它没了」，否则一次失败会把每行盖红；无已存标题时标题以路径中的主机别名兜底 |
| 主机被电源关闭 | 行变暗 `opacity: .55` + 「主机关机」小标；判据是 `enabled === false`，与「主机被删」是两件事 |
| 主机密钥未确认 / 被忘记 | 行变暗（`sshwsp-mount-hostoff` / `data-sshwsp-hostoff`）+ 「待确认指纹」小标；判据是 `/status.unconfirmedHosts` 含该主机（无已确认 `knownHostKeys`），确认指纹后恢复，不是开关也不是删除 |

**卸载固定 `detach`**：记录与会话都保留，侧栏那行仍在（置灰）、随时可启用；`mounted.detachHint` 只说这一件事并指向同一行的「删除」。仍是两步：第一次点击只展开确认行。

**删除在两段是同一个动作**，两个勾选框默认都勾、互相独立：勾「删除工作区」走 `deregister`（删记录、清持久清单与运行时围栏），不勾走 `detach`；勾「删除会话」是归档（**不删文件**，从所有列表消失、日志仍在 `sessions/`），不勾则留在侧栏分组里。两个都不勾时确认按钮禁用。成功提示三种（删工作区 + 归档 N / 删工作区、会话保留 / 只停用 + 归档 N），失败不给重试（可能部分成功）。`deregister` 必须**同时**清持久清单与运行时围栏，否则面板会为一条不存在的记录提供「启用」而围栏又拒绝这个路径；归档也不是删文件：DSH 没有删除会话的 API，插件不绕过服务层 unlink 日志（`workspace.deleteSessionsHint`）。

行是 `opacity: .62` 加「已停用」徽标，**不用 `pointer-events: none`**（这行的意义就是那两个按钮）；主机卡「已关机」用 `.72`。每行两段：标题取已存 `title`，空且主机缺失时取路径中的主机别名，再取路径末段，最后才整串路径；标题行依次是主机缺失标记、远端 mark（16px、同基线）、标题、「已停用」徽标；路径在第二行，`--sshwsp-mono`、小一号、`muted`——身份的下半截。14px 图标在纯文字行里会被读成一个字母（常见误读「S」），mark 要够大、同基线、`gap: 10px`。

## 十一、主机与端口转发

主机在「主机」tab 是卡片，端口转发区放在该 tab **主机列表（及读取缺口提示）下方**，外层 `.sshwsp-hosts-forwards` 以一条细分隔线（上方留白 60px、线后内边距 14px）与主机区隔开：上行「主机下拉 + 远端端口 + 本机端口」靠左排列、「保存并转发」按钮靠右对齐（`margin-left: auto`），带本机端口探活的就地提示（`forwards.portBusy` / `portReserved` / `portFree`，只提前说原因，判据仍是绑定时那一次）。下面列**已存映射**（`persisted: true`，「开启 / 关闭」+「编辑」+「删除」，活着时多一个「打开」链接，另有每行「自动开启」复选框）与**临时隧道**（工具开出来的，只有「关闭」与「记住」）。开关文案跟随运行时事实而非意图：不活的隧道不显示「断开」。转发因指纹未确认打不开时的「待确认指纹」信任卡跟在转发区下面，同样在「主机」tab。
**行内编辑**：编辑态排成「`本机` 本地主机 + 本地端口 `→` `别名` 远端主机 + 远端端口」，只保留状态胶囊、「保存」「取消」，三者包在独立右靠容器 `sshwsp-forward-edit-tail`（`margin-left: auto`）里贴行右边缘（表单内不放自动开启，自动开启仍由行上的复选框单独控制，编辑保存不改动 `autoStart`）；保存走 `POST /forward/save`（带 `id`）原地更新同一行；运行中的隧道先关后开，新配置失败恢复旧配置并在行内显示服务端错误（回滚也失败返回 409，未知 id 404）。**逐条「自动开启」**（`POST /forward/toggle` 传 `{ id, autoStart }`）只决定启动与断线重连是否拉起该行，不立即开关当前 listener；旧全局 `settings.autoStart` 首次读取时在文件锁内折算进已有条目（写 `autoStartMigrated` 标记）后不再控制启动。模型调用 `ssh_workspace_reverse_forward` 首次对某主机端口开监听前须确认远端监听风险，反向映射不写入已存列表。
保存或开启已存映射遇首次连接未确认时显示 `HostKeyFirstTrustCard`（不显示错误 toast，确认后 pin 并重放）；
该主机下未起来的转发行显示「待确认指纹」而非红色失败原文。

| 主机表单字段 | 键与边界 |
| --- | --- |
| 别名 | `editor.alias`，即 `ssh://<别名>/…` 里的别名；改名会让旧别名挂载的工作区失联 |
| 地址 / 端口 / 用户名 | `editor.host` / `port` / `user`，端口 1–65535 |
| 认证 | `key`（`keyPath` + 口令）/ `password` / `agent`（`agentPath`）；密码与口令从不回传浏览器，留空表示保留 |
| 标签 / 备注 | `editor.tags`（中英文逗号分隔、最多 7 个，搜索框会匹配）、`editor.description`（最多 70 字） |
| 默认目录 | `editor.defaultDir`（可选，留空清除；只接受 `/` 开头的远端绝对路径）；旁有「浏览…」打开 `DirectoryBrowser` 的只选目录模式，选好只回填、不挂载；别名未填时浏览按钮禁用 |
| 跳板机链 | `editor.jumpChain` → `proxyJump` 字符串数组（有序，最多 8 跳，空数组直连）；每行可选已有别名或手输 `[user@]host[:port]`，有添加 / 删除 / 上移 / 下移与链路预览；未登记的自定义跳点只用 SSH Agent 认证，需密码或指定密钥请先建主机条目。主机卡在 `user@host:port` 同一行后面以带底色胶囊按 `hosts.jumpChain` 显示「经 A → B → 本机」，直连不显示额外文案 |

存储三档：`$DSH_HOME/dsh-ssh-workspace/dsh-ssh.json` 是唯一写入口（原子写入、保留不认识的字段）；`$DSH_HOME/dsh-ssh.json` 旧路径仍可读，首次写盘迁到新路径后旧位置不再被写；`~/.ssh/config` 是**只读回退**——存储没有该别名时列出，同名时以存储为准、编辑与删除都拒绝（`hosts.configShadow`）。测试连接 `POST /test` 只做握手级探测（不认证、不发凭据）**然后释放**，结果走 toast（成功带往返毫秒），不建记录、不 pin 主机密钥，但会把已存主机出示的未确认指纹记为待确认（`pendingHostKeys`），成功也不证明凭据有效。

### 两条「断开」在面板上不可区分

面板只读三个字段：`live`（真有 listener）、`enabled`（用户意图）、`error`（是否需要解释）。

| 入口 | 路径 | `live` | `enabled` | `error` |
| --- | --- | --- | --- | --- |
| 主机行「断开」 | `savedForwards.closeAlias(alias)` → 逐条 `closeById` | false | false | 无 |
| 端口行「断开」 | `closeById(id)` | false | false | 无 |
| 连接意外掉线 | `ForwardManager.closeForAlias()` → `onClosed` | false | **true** | `"SSH connection closed"` |

第三行才是故障：保留意图、留下原因（`forwards.lost` 只在 `error` 含 `connection` 时渲染）；前两行是用户主动完成，留原因等于把成功报成故障。已存映射的**意图**在连接断开后保留，下次可一键重开。

转发卡片两向：本地 → 远端（`ssh_workspace_forward`，id `fwd-N`，等价 `ssh -L`，返回可打开的 `http://localhost:<port>`）与远端 ← 本地（`ssh_workspace_reverse_forward`，`rfwd-N`，等价 `ssh -R`）；`ssh_workspace_unforward` 关闭并释放本地端口。监听地址默认 `127.0.0.1`，`0.0.0.0` 会**暴露到局域网**，按警告处理。远端应用可能另有 host / 回调白名单：Vite `server.allowedHosts`、Next `allowedDevOrigins`、OAuth `redirect URI` 都要放行 `localhost`。设置页四个布尔项画成 30×17 拨动开关（`.sshwsp-switch`），删除对话框里的勾选保留方框；主机卡左侧电源圆钮（`role="switch"`）读 `/hosts` 的 `enabled`，右上「开机自动连接」只写 `POST /hosts/intent`，窄栏（< 420px）换两列网格；`status.shells` 非空时列持久远端会话，只读。

## 十二、新建终端的 shell 菜单

菜单是宿主「新建终端」按钮里的下拉，插件没有一行 UI 代码，但**菜单项来源被接管**：`ssh://` 会话的
`terminalController.shells()` 改为问远端主机（`src/surface/shell.js` 下半），列出的是**这台主机上真的存在**
的 shell。

- 远端独有的 shell 现在可选（此前远端有 zsh、本机没有时根本不在菜单里；本机独有的 pwsh 选中后在远端只能落
  到 `sh`）。
- 主机不可达时菜单显示 failed + 重试、**不显示任何本机名字**（连不上主机时开不出终端，给本机列表就是谎报）。
  探测失败不缓存。
- 答案按「主机 + 连接代次」缓存，换主机 / 重连自动重探；同代次内反复开菜单只花一次往返。
- **刷新只发生在重连那一刻**：没有定时重探、没有手动刷新。在没断线的会话里新装一个 shell 不会出现——重连一次
  就来。定时重探会把「一次探测」变成「每隔一阵一次」。

已知限制：浏览器的 shell 偏好（`dsh.terminal.shell`）是**全局单值**，不区分主机。两台上路径布局不同时，偏好
里那个路径在另一台上不存在，于是回落到那台发现列表的第一项——宿主行为，不是本插件 bug。

## 十三、文件设置（文件引用与查看传输）

「设置」tab 左上第一张卡片以「文件设置」（`passthrough.group`）为标题：依次放本机路径前缀与回退开关、浏览对话框「展示文件」开关、
「查看文件的位置」分段（以及仅选「会话中查看」时出现的收起输入区开关）和「传输策略」分段，相邻各组之间都用横向分隔线
（`.sshwsp-pref-divider`）隔开，「展示文件」与「查看文件的位置」之间也单独有一条分隔线。
文件引用部分只有**一级标题**：

| 层级 | 文案 | i18n 键 | 说什么 |
| --- | --- | --- | --- |
| 区标题（`h3`） | 文件设置 / File settings | `passthrough.group` | 控件**住在哪** |
| 字段标签 | 显式文件引用 scheme · 本机路径前缀 | `passthrough.schemeLabel` | scheme **干什么** + 字段**叫什么** |

`passthrough.scheme` 仍是输入框的**可访问名**，与可见标签分开：标签可随版式改措辞，输入框的名字不能跟着变。
曾多一个 `h4` 块标题，结果是同一个控件被两个标题命名、输入框被推下一行。`client-shape-smoke` 因此钉三件事：
这一区没有 `h4`、字段标签是那一整行、可访问名仍是 `passthrough.scheme`。

- **scheme 输入框 + 保存**：Enter 与按钮走同一个提交函数，写穿到 live matcher，不必重启。
- **「远端不存在时回退本机同名文件」勾选框**：点一下即保存，没有「应用」按钮。
- `localPassthrough` 为空（直通关闭）时这一区**照常渲染**，只多一行 `passthrough.disabled`——设置要能为「以后
  打开直通」先存下来。
- 两个控件都是**乐观更新**：先改本地值，失败整体回滚成发请求前的快照并弹 `SSHWSP-E-PASSTHROUGH`；成功以响应
  的 `settings` 为准（host 可能归一大小写）。保存期间两个控件一起禁用。

### 长说明放在 `?` 里，动态状态不许藏

三处规则长到不该常驻（「已停用」是什么、scheme 语法、回退的三道闸门）收进**可聚焦的 `?` 圆标**
（`.sshwsp-tipmark`）。塞进 `title` 有两个毛病：只在悬停出现（键盘用户永远读不到），而且没人会悬停一段自己
不知道存在的说明。`?` 是**焦点停靠点**，气泡（`role="tooltip"`）在 `:hover`、`:focus-visible`、
`:focus-within` 都展开，触屏点一下也出；`aria-describedby` 指向气泡，读屏读全文而不是那个问号；圆标里要
`preventDefault`（三处之一住在 `<label>` 里，不拦就会顺手把勾选框翻过去）。**动态文案不进来**：端口探测结果
（`.sshwsp-porthint`）与一次保存的结果必须常驻，藏起来等于让人看见后果而看不见原因。

**凭据保险箱（设置 tab 右列第一张卡，位于文件设置卡右边）**：标题行左侧为「凭据保险箱 + `?`」，右侧靠右直接放主操作按钮「启用系统保险箱」或「改用文件密钥」。标题下直接平铺主密钥信息（`.sshwsp-vault-box` 不带内层边框、底色与小注，首行 24px 行高，左右与卡片标题边缘对齐）：第一行左侧是模式徽章（`本机文件加密` 绿 / `系统保险箱` 蓝），右侧靠右对齐位置说明——文件模式显示「密钥文件」标签加等宽文件名胶囊 `dsh-ssh.key`，OS 模式显示「存于 <当前系统保险箱名>」；第二行小字说明保护范围（文件模式「仅当前系统用户可读 · 保护 SSH 密码与私钥口令」；OS 模式说明本地 `dsh-ssh.key` 已删除、主密钥由当前系统保险箱保管）。仅当系统保险箱不可用且需要说明原因时才在底部多一行不可用与 `reason`（同时「启用系统保险箱」按钮置灰）。不显示「后端：…」原始后端标识与「系统保险箱可用」状态行。`?` 提示中的系统保险箱名按当前 `vault.backend` 只写当前机器对应的那一个（`windows-dpapi` → Windows DPAPI、`macos-keychain` → macOS 钥匙串/Keychain、`linux-libsecret` → Linux libsecret；后端字段缺失时按浏览器 UA 平台推断），不再三个系统并列。两个动作均先弹确认再调 `POST /vault`（`{ action: 'enable' | 'disable' }`），结果写回面板状态并用 toast 报告。OS 模式下读不到主密钥时接口报错而不清空已存凭据。

## 十四、诊断报告

插件唯一**预期被贴到公开场合**的产物：纯文本，含版本、补丁判定、主机配置（含 `~/.ssh/config` 审计）、工作区、连接代次、端口转发、每主机自检、最近命令与事件。三个入口共用 `buildSupportBundle`：

| 入口 | 形态 |
| --- | --- |
| 面板「诊断报告」卡右上「打开诊断报告」 | 立即打开「诊断详情」弹窗并停在「报告全文」tab，后台取 `GET /support-bundle` 文本渲染 |
| 窗口内「复制」 | 把**屏幕上这一份**写剪贴板；没权限时选中全文让用户手动复制 |
| 报告正文 | 按行着色：`WARN` / `verdict: needs attention` / `NOT PINNED` 黄，`## 小节` 加粗，只点到具体坏掉的东西才红 |
| `ssh_workspace_status` 的 `supportBundle` | 字符串，agent 直接取用 |

### 状态灯

报告是事实汇总、不给结论，标题后的圆点由服务端 `/status` 的 `diagnosis.state` 决定：`ok` 绿、`warn` 黄、`unknown` 灰（`sshwsp-dot-ok` / `-warn` / `-off`）。**三态不折叠成两色**，聚合时确定的坏压过不确定。未确认的主机指纹（`NOT PINNED`）在服务端是 WARN，所以圆点画黄而非红——圆点**不**跟随下方计数块的前端「错误」分级变红，保证「圆点与贴出去的报告一致」。判定只读报告**已经在打印的字段**，在**服务端**算，浏览器只渲染。圆点的 `title` 与读屏标签显示当前的计数摘要（如 `2 个错误，4 个警告`）或「未发现问题」。

标题下不再铺开原始 findings 行（长英文句子在 459px 卡宽里会折成多行、挤乱按钮），改成纯展示、不可点击的计数摘要区（`DiagnosisSummary`，`.sshwsp-diag-summary` 普通 `div`，无外框、无底色、无手型光标与点击事件；诊断报告卡位于网格最下通栏，胶囊与摘要小字在同一行横排）：

- **计数胶囊**：`N 错误`（红胶囊）与 `N 警告`（黄胶囊），都没有时显示绿色 `✓ 未发现问题`。前端按结构化 `finding.id` 分两档（`findingLevelOf`）：`host-key`（首连指纹待确认、连接被拒）、`connection`（连接已断开且无重试）、`host-store`（主机存储读取失败）与 `seam:*`（接缝接管失败）算「错误」；其余（重连放弃、转发未开、会话归属未补齐、upstream 补丁提示、`unknown` 待判断项等）算「警告」。原服务端 `state` 字段不改，报告文本口径也不变。
- **摘要小字**：下面一行灰字给出排在最前的问题的「别名 · 中文短标题」，后面接「还有 N 项」，超长省略；无问题时显示「主机连接、密钥指纹与接缝状态正常」。卡片上唯一的操作入口是右上「打开诊断报告」按钮，不放「查看详情 ›」，计数与摘要区也不响应点击。

点击右上「打开诊断报告」打开「诊断详情」弹窗并落在「报告全文」tab（复用 `GET /support-bundle` 文本；若文本尚未加载完成，弹窗先按已在手的 `/status` findings 渲染「问题列表」并显示加载态，随后补全报告全文）。弹窗顶部「问题列表 / 报告全文」两个 tab 始终可切换：切到「问题列表」立即用 `/status` findings 展示问题行与筛选，不必等文本请求完成。

### 圆点只回答「这个会话有没有事」

自检（缺 `rg` / `git`、非 UTF-8 locale、`inotify` 上限低）**不算 findings**，只作 `notes`：收在「诊断详情」弹窗「问题列表」底部的 `<details>` 折叠块里，有自己的标题（`N 条自检提示`）、**不带严重度徽章**、不计入错误/警告计数。混进 findings 会让灯在健康机器上变黄。note 仍可见：弹窗内可展开、报告里 `advisory (not counted in the verdict):`、工具返回 `diagnosis.notes`。

### 自检分区默认关闭

`SHOW_SELF_CHECK_SECTION = false` 是关掉的活树不是注释：两处渲染点都带 `&&`，套件用 `isLive()` 钉住。信息没消失：「诊断详情」弹窗问题列表底部的 `details` 块、报告里那一节、`GET /self-check`、`ssh_workspace_status.selfCheck` 都在。

自检卡片标题即开关（`<button aria-expanded>`），展开状态按 alias 存面板层。旧 bug：切页回来记得「2 缺失」却说不出哪两个——渲染取 `checkReports`（React state）而 `missing` 走 `/status`；修法是 `/status` 第一顺位，`selfCheckSummary` 抽成纯函数并被测试真实执行。「缺失 N 项」与「N 项未确定」是两个徽章：`unknown` ≠ `absent`。

### 报告补上的三处事实

- `## host keys`：首次连接被拒、等待用户确认的主机密钥（`NOT PINNED` 行，黄色）；
- 被跳过的主机：`~/.ssh/config` 里存在但无法使用（`ProxyCommand`、端口非法、缺 `HostName`）的条目带原因列出，别名打码；
- `generation` > 1：说明「重连前启动的远端进程可能仍在运行」。

空补丁列表不再合并两种情况，`none installed (or the projection seam was unavailable)` 现在只说「不知道装没装」。

### 诊断详情弹窗（`ReportDialog`，宽 680px）

两个入口共用同一个弹窗（标题统一「诊断详情」），顶部两个 tab：

- **问题列表 (`N`)**：顶部是 `.sshwsp-seg` 分段筛选 `[全部 N] [错误 N] [警告 N]`（`role="radio"`）。条目按「错误在前、警告在后」排序；每条卡片左侧 3px 色条（错误红、警告黄）+ 徽章 + 中文短标题（按 `finding.id` / `seam:` / `upstream:` 前缀映射到 `diagnosis.item.*`）+ 别名胶囊（无别名显示「全局」）+ 第二行英文 `detail`（最多两行截断，悬停 `title` 看全文）。仅 `host-key` 条目右侧带蓝色主按钮「去确认」：关闭弹窗、切到「主机」tab 并调用 `showTrustDialog(alias)` 打开指纹确认弹窗（`HostKeyTrustDialog`）。筛选为空时显示空态提示；底部挂 `DiagnosisNotesBlock` 折叠 `notes`。弹窗在 `reportOpen` 时即挂载，因此即使报告文本还没返回，问题列表也能立刻展示。
- **报告全文**：沿用 `.sshwsp-report-body` 逐行渲染并按 `reportLineTone` 着色（`role="document"`）。文本未返回时按 `supportBusy` 显示「正在生成报告…」或失败文案 + 「重试」按钮（不弹错误 toast 打断列表浏览；显式点「打开诊断报告」失败仍会弹可重试的错误 toast）。自动换行（`white-space: pre-wrap` + `overflow-x: hidden`）。
- 底部左灰字「路径与凭据已脱敏」，右侧 `关闭` 与主按钮 `复制`（`support.copy`）两 tab 共用；`复制` 复制内存中的报告文本，文本未就绪时置灰。
- 打开时不自动全选，只在**复制失败**时选中全文（`range.selectNodeContents(body)`）；`client-shape-smoke` 计数 `addRange(` 恰好 1 且在 `handleCopy` 之后。

### 「打开」为什么不能是新窗口

来源是 `dsh-app://`，`setWindowOpenHandler` 只放行 `http:` / `https:`，其余 deny、点击被静默吞掉；即便放行，系统浏览器没有鉴权 cookie，只会拿到 `401 dsh web authentication required`。入口改为面板内取同一份字节，`fetchReportText()` 是唯一取数点。

### 标题叫「诊断报告」，标识符仍是 `support-bundle`

标识符一律不动：路由 `/support-bundle`、字段 `supportBundle`。避免「插件诊断」：`ssh_workspace_status` 已有 `diagnosticsText`（容量 40、只导最新 20），两个「诊断」并存会让人分不清贴哪个。

## 十五、面板页脚

设置 tab 最后一条，发丝线之下：左边给插件点 Star（猫头图标 + 「喜欢这个插件？」+ 加粗的「去 GitHub 点个
Star」），右边 `文档` / `更新日志` 两个外链。**没有「仓库」**：左边那行本身就是通向仓库的链接。

- **位置**：属于设置页但**不能混进设置行**——上面每行都是能改的东西，一个改不了的行混在其中会让人去找它的
  开关。发丝线就是这条分界，画一次。
- **一行三档字重**：图标最轻（装饰，`currentColor`）、提问用 muted、唯一可点的半句用正文色 + 600。整行是一个
  链接，悬停时整行变正文色，不给半句加下划线。
- **外链走 `target="_blank"`** 而不是 `window.open`，`rel="noreferrer noopener"`。这三个链接是
  `client-shape-smoke` 里**唯一**允许 `target="_blank"` 的地方。
- **箭头是画出来的**（`ExternalLinkIcon`）不是 `↗` 字符：字符跟文本字体走，两套语言字重不同，10px 下还会糊。
  悬停右移 1px，`prefers-reduced-motion` 下不动。
- **窄视口堆叠**：并排要同时放下一个句子和三个链接，侧栏宽度下句子会挤掉链接。
- **URL 是常量**（`REPOSITORY_URL` / `ABOUT_LINKS`）：浏览器包读不到 `package.json`，所以写死，并用测试对
  `repository` 字段钉住——仓库改名会红一条测试而不是让用户撞 404。`tree/main`、`blob/main` 写出来而不是从
  `homepage` 推（猜默认分支的链接在改了分支的仓库上是 404）。

## 十六、变更请求 tab 的提交历史

「变更请求」（·Forge）是**宿主自己的面板**，插件只在下面加一条附录：本会话目录的最近 20 条提交，中间隔一条
发丝线。

- **这个子树在每一个 `.sshwsp` 根之外**，所以 `ForgeTabWithHistory` 的根同时带 `sshwsp-tokens`。少了它，里面
  每个 `var(--sshwsp-*)` 都是空值，附录退化成没样式的文字。这不是配色没做，是作用域没接上。
- **一行三列**：哈希 / 主题 / 时间 · 作者。只有哈希用等宽（它是字面量），主题是散文、元信息是时间戳。
- **行间发丝线**：长列表需要有边可循，悬停底色只是辅助。
- **窄容器把日期落到主题下面**：容器查询问的是 **tab 的宽度**（`.sshwsp-cr-split` 自带
  `container-type: inline-size`），不是窗口。
- **标题行就是折叠控件**：按钮住在 `h3` 里，`aria-expanded` 说明状态，chevron 旋转而不换字形；折叠状态存本地。

## 十七、审计 tab

审计**不该**留在「设置」：设置每节都是开关或输入框，这张表是要读的表。

- **列头** `状态 / 命令 / 主机 / 来源 / 工作区 / 时间`，`grid-template-columns: 52px minmax(0, 1.7fr) 84px 72px minmax(0, 1fr) 132px`，同一字段落在同一 x 上；列头只在有行时出现（空态已有虚线框）。
- **来源**来自记录里的受限 `origin`（探测、工具、后台、Shell、终端、传输、文件、面板、测试、其他）；旧记录没有该字段且通道无法确定时显示「未标注」，不按命令文本猜测。
- **表是一个框**：列头在框外，行列表在 1px 描边 + `radius-md` 里，行间一条发丝线。
- **一屏 15 行**（`AUDIT_LIST_CAP`），其余滚动；倒序，最新在上。
- **时间带年月日**（`2026-11-28 11:21:44`，132px 等宽数字）；日期不单独成列、不按天分组——200 条够跨好几天，只有时钟分不清昨天与今早。
- **成功不上色**：`exit 0` 只留中性文字；只有拒绝（黄）、非零 / 超时 / 未知（红）带色，文字本身写着「被拒绝（未执行）」「结果未知（连接中断）」。
- **命令是唯一可伸缩的列**：长行折行而不挤走其它列；错误另起一行（`grid-column: 2 / -1`）用危险色，`title` 留全文。
- **行右侧的复制**：悬停或聚焦时出现，把这一行的命令原样放进剪贴板；写失败会明说。
- **< 420px 换两行**：「状态 + 命令」一行、「主机 · 来源 · 工作区 · 时间」一行，列头随列消失；同一份 DOM 靠 `display: contents` 在宽栏变多个网格项、窄栏变回一个分组。
- **按工作区筛选**：选项来自**已经取到的行**，不来自 `/status`；工作区不是行里读出的字段而是**推导**的（`/status` 给每个远端工作区带 `sessionIds`）。推导不出来就画破折号 + `title` 说明原因，它们留在「全部工作区」，选中某个工作区时退出。
- **空态两种**：「还没有记录到远端命令」与「该工作区暂无审计记录。」——后者是筛选造成的。
- **刷新按钮而不是轮询**：审计是一份记录，不是「现在的状态」。

表上方是「保留 [200] 条」与「磁盘 [4] MiB」两个输入框。**没有保存按钮**：回车或失焦即提交，值没变不发请求；改小保留条数会立刻裁剪已记录的行与磁盘旧段，改磁盘上限会立即按四段轮转规则裁剪，所以服务端夹取值会写回输入框。表格读数来自读盘合并所有进程后的结果，tooltip 的「共记录 N 条」用合并后的 `total`，不是本进程的 `sequence`。表下方「命令按原样记录…」说明下面还显示当前正在写入的审计日志段文件（`dsh-ssh-commands.jsonl`）的真实绝对路径，悬停可看完整路径。

### 事件不是命令，所以不在命令表里

命令表只收有文本、退出码、通道的**命令**；文件写入是一段字节，塞进来会得到半列空白、每次自动保存多一行、把要找的那条 `rm` 挤出环。四条进表路径：`ssh_workspace_exec`（`exec`）、`ssh_workspace_shell`（`shell`）、前者后台形态（`background`）、面板里的远端终端（`terminal`）。第五条不显眼但最常用：`ssh://` 会话里直接跑 `bash` / `pwsh`，不走 `engine.exec()` 而由 `src/patch/patch-shell.js` 自己开 ssh2 通道（`channel: 'shell'`、远端 workdir 记 `cwd`、`DSH_SESSION_ID` 记 `sessionId`）。

事件另记：`src/routes/text.js` 的 `auditWrite()`（`saved N bytes to <path>` / `refused to save <path>: <reason>`），`src/routes/entries.js` 的 `auditCreated()` / `auditMutation()`（`created` / `removed` / `renamed` / `made directory`）。进 diagnostics 事件环（`CAPACITY = 40`，只留路径、字节数、结果，**永不记内容**——它会被装进 support bundle 交出去）。审计 tab 因此两段：命令表 + **最近事件**（kind / 消息 / 时间，最多 20）；字段本来不相交，并表就得为一半的行留空列。

### 脱敏是设计约束

| 对象 | 规则 |
| --- | --- |
| 家目录 | 打码，保留首段与扩展名 |
| alias | 短写且**跨行一致**；三字符以内整体打码 |
| 登录用户 | 打码，地址与端口保留：`<user>@10.0.0.1:22` |
| 命令表的行 | **原样**（截断 400 字符）——`<redacted>` 会让这张表答不了它唯一要答的问题 |

脱敏只在两条**离开本机**的出口：`exportText()` 与 `buildSupportBundle()`，同一 `redactCommand`；凭据从不进报告（secrets 加密存储，报告读面板那份无密行）。

**没有「原始模式」开关**——有 raw 开关的报告一定会有人用 raw 贴出去。报告末尾固定一句：`Paths, usernames and credentials are masked. Nothing was uploaded: you decide where this goes.`。这句**只留在报告里**：工具栏下那行提示只说报告包含什么、已脱敏。

## 十八、路径展示拼写

两处纯展示替换，把 `ssh://alias/path` 显示为 `ssh://alias@/path`（读起来像 SSH 地址）：工作区悬停卡片中的路径；
DSH `PathLabel` 单元格（文件面板头部、文档预览标题、交付物列表）。只改渲染文本，复制行为与所有功能消费方保持
真实拼写。

## 十九、文件进任务：拖拽与右键

侧边栏文件树的文件与文件夹（`li[data-files-entry="file"|"directory"]`）有两种手势把路径加入当前会话任务。

**左键拖到输入框**：拖过输入卡（`[data-composer-card]`）时虚线高亮（内联 `outline`）。指针在 `[data-composer-input]` 内时，`dragover` / `drop` 用 `caretRangeFromPoint` 把指针位置映射成草稿的 detect 偏移；第一个 chip 插在落点，后续依次跟在后面。拖动期间画一条 2px 竖向落点光标（单例 `#sshwsp-drop-caret`，只设内联样式）。多选整批按树中顺序插入、重复路径只插一次、末尾只聚焦一次；拖拽结束清掉树行里被手势留下的文本选区。落点映射的退化路径**不会让投放失败**：

**左键拖到目录**：把选中的文件 / 文件夹拖到另一个目录行（`data-files-entry="directory"`）时，目标文件夹按钮出现蓝色轮廓，放下后逐项调用 `POST /rename` 并带 `toDir`，保留原文件名。已在目标目录中的项静默跳过；目标已存在、越界、只读、移入自身子目录或跨主机均由服务端拒绝，批量中部分失败会汇总提示。拖动仍只写自定义 MIME，不会触发宿主的文件附件接管。文件多到一屏放不下时，指针停在滚动容器（`[data-files-body]`）顶部或底部 48px 热区内会自动滚动列表（越贴边越快），可一直滚到屏幕外的目录再放；内部拖拽只要指针在滚动容器内的热区就滚，`drop` / `dragend`、移出热区或拖拽静默超过 500ms 都会停止。

| 条件 | 结果 |
| --- | --- |
| 同时可见多张输入卡，或投放卡片不是唯一可见那张 | 不用落点 |
| 指针在卡片内边距 / 边框上但不在 `[data-composer-input]` 内 | 不用落点 |
| `caretRangeFromPoint` / `caretPositionFromPoint` 不可用，或返回输入框外的节点 | 不用落点 |
| 边界落在顶层段落之外，或偏移超出当前 draft | 不用落点（空输入框中的空段落仍可映射到 0） |
| 映射过程抛异常 | 捕获后回退，插入继续 |
| 宿主拒绝该 span（越界 / 版本漂移） | 同一 span 走纯文本降级；再失败才提示 |

落点只由**第一个**插入项消费；首项不可表示则留给下一项。

**右键 → 菜单**：行上弹锚定菜单（复用 `.sshwsp-flowmenu`，视口内钳制）。多选时作用于整个目标集合（`resolveTargets`：右键落在选中之外先收拢到该行，落在选中之内保留整批），与拖拽共用同一个插入助手。

| 菜单项 | 出现条件 | 说明 |
| --- | --- | --- |
| 「添加到任务」 | 总是 | 副标题显示将要插入的 `@` 拼写 |
| 「下载到本机」 | 目标集里至少一行在远端 | 纯本地行没有这项；混选保留，执行前过滤本地行。目录行以 ZIP 流式下载（`?format=tar` 可改 tar），无 `content-length`，按已传字节报进度而不画百分比 |
| 「上传文件到此目录」 | 仅远端行 | 文件行传到父目录，目录行传到自己 |
| 「新建文件 / 新建文件夹」 | 仅目录行（远端本地一样） | 请求父目录路径 + 单个名称 |
| 「复制路径」 | 仅远端行 | 复制 `ssh://` 拼写；本地路径已在用户手上 |

本地文件行只有「添加到任务」加改名 / 删除；本地**目录**行多出两个新建（两条路由都有本地分支，边界取自会话自己的 `header.cwd`）。

**空白处右键（仅本地工作区）**：恰好三项「新建文件 / 新建文件夹 / 复制路径」。目标目录是空白处所属的那一个：落在已展开目录的嵌套列表里就是那个目录（子列表在该目录自己的 `li` 内，所以不能拿 `closest(li)` 当行手势），否则是树根；两者都必须在树根之内。「复制路径」始终可用，只读会话只禁用两个新建。远端工作区保留原来的空白处菜单。

**菜单只属于文件面板内部**：空白处右键的作用域是 `[data-files-page]`，**不是 document**——放宽到 document 会在会话正文里任意位置弹出第一块面板的目录菜单，两个面板并排时在本地一侧会拿到另一台主机的目录。面板以外一律 `return false`，交还浏览器原生菜单；面板内部也只有一个来源（alias 与目录取自该页面头部按钮的 `data-sshwsp-alias` / `data-sshwsp-dir`，且 `page.contains(tree)`）。树根 `data-files-root` 为空只让 `@` 相对拼写失去基准，不让菜单消失。

插入与「`@` 补全里选中候选」走同一条管线：取 composer 的 `captureInsertion()` 跨度，经会话作用域的 `slash/input-insert-reference` 事件交给编辑器——chip 节点、序列化与失效判定因此与补全完全一致；会话不声称该事件时降级为纯文本。拼写规则同补全：树根即会话 cwd 时用**工作区相对路径**（`/` 分隔），否则保留绝对拼写；含空格按引号语法；带控制字符或双引号的路径拒绝插入。

实现要点（`src/client/entry/composer-bridge.js` 的 "Composer file bridge" 段）：行的 `draggable` 标记并入 DOM 装饰的同一趟 pass（`MutationObserver` 触发、rAF 合并）；拖拽只写自定义 MIME、**不写 `text/plain`**（否则会触发输入框文本粘贴，也与宿主的「拖入文件」浮层冲突）；载荷是**版本化 JSON**（`{v:1, items:[{path,isDir}], root, sessionId?}`）；`drop` 先用当前事件重算落点（不缓存 dragover 的值）；坐标映射与视觉光标各只有一处实现；`openMenuAt` 收定位、首项聚焦、Esc / Tab、外点、滚动 / resize / 失焦。

## 二十、从系统拖入文件（上传）

与「把树行拖进任务」共用同一组 **document capture** 监听（`dragenter` / `dragover` / `drop`），进函数后立刻分流：内部拖拽只带自定义 MIME，落到目录行时是移动、落到输入卡时是插入任务，系统文件只带 `Files`；目标解析、插入助手与高亮都不共享。接管范围由 `osDropPlan` 收在 `[data-files-state="tree"]` 之内：树外（输入框、消息区、对话框）与 `root` 缺失时 `preventDefault` / `stopPropagation` 都不调用，宿主附件照常接管。拖到很长的树里时同样有边缘自动滚动，但系统拖入只在指针命中有效树落点（`osDropPlan` 非 null）且处于滚动容器热区时才滚，未命中落点不滚。

| 判据 | 规则 |
| --- | --- |
| 识别 | `dataTransfer.types` 含 `Files`（大小写不敏感）；`dragover` 不读 `dataTransfer.files`，`drop` 才读 |
| 落点 → 目录 | 只用 `closest`，不拼 CSS 路径、不读 `aria-expanded`、不自动展开：目录行 → 自身；展开目录内的空白 / 子文件行 / 不可点 `other` 行 → 所属目录；树体空白与头部按钮 → `data-files-root` |
| 高亮 | 标记属性 `data-sshwsp-osdrop` + 内联 `outline`（行按钮 `outline-offset: -2px`、树体 `2px`）；取行按钮而非整个 `li`，否则展开的 `li` 会套住整棵子树 |
| 文件夹 | `webkitGetAsEntry()` 拿到目录项后递归展开：`readEntries` 循环到空批为止（Chromium 每批最多 100 条），文件按相对路径入队、远端得到同一棵树；成员（文件 + 目录）上限 20,000，与 packed 传输同一常量，超限整批拒绝、不入队（`SSHWSP-E-OSDROP-TREE`）；展开期间提示「正在展开本地目录…」；浏览器读不出的条目跳过并随批次提示（`osdrop.foldersSkipped`，`SSHWSP-E-OSDROP-FOLDER`）；没有 `webkitGetAsEntry` 或返回 `null` 时退回按单个文件处理 |
| 空目录 | 没有文件后代的目录（含其缺失祖先）在入队前逐个 `POST /mkdir`，已存在（409）视为成功，其余失败进批次提示（`SSHWSP-E-OSDROP-MKDIR`） |
| 本地树 | 整批拒绝（`SSHWSP-E-OSDROP-LOCAL`），**不交给宿主**变成 composer 附件 |

`resolveTargets` 只服务行菜单 / 拖拽的目标集；上传认 `osDropPlan` 的 `{alias, dir, root, sessionId}`（`root` / `sessionId` 供 `mkdir` 路由核对会话根围栏），落点退化到树根而非失败，入队走 `queueTreeUploads` → `enqueueUploads`，与行菜单 picker 共用同一句超限提示（`SSHWSP-E-TRANSFER-SIZE`）。上传项按 `dir + '/' + relPath` 拼 `remotePath`，分片请求的 `name` 仍只带单个文件名，服务端协议不变；同名冲突探测按每个文件实际落点目录分组进行，改名映射以相对路径为键。批次提示先写「已展开 N 个文件夹」与跳过项，末尾附当前同名策略（`queue.ask` / `queue.overwrite`，不写死覆盖）。浏览器队列同主机并发 1、跨主机 2，单文件上限 1 GiB，进度在托盘浮层按字节报；刷新由队列完成后的 `nudgeFilesPanel` 负责。

`ssh_workspace_transfer` 的 `direction=upload` 与面板上传同源：`exclude`（两向共用，`*` 不跨 `/`、`**` 跨、含 `/` 锚根、尾 `/` 限目录、`!` 反选，最后匹配者生效）、`onConflict`（`overwrite` / `skip` / `rename` / `refuse`）、`verify`（两侧 SHA-256 比对）。围栏在任何字节发出之前判定：不在已挂载根且不在该主机 `/tmp` 报 `FS_OUTSIDE_WORKSPACE`，工作区已停用报 `FS_PERMISSION_DENIED`（文案带 `the remote workspace is detached`），`workspace-write` 下不是本会话自己的工作区报 `FS_SANDBOX_DENIED`；失败行带诊断码与原话，不给重试。

### 同名文件先问，不默认覆盖

面板上传与批量下载在**排队之前**先回答一个问题：这批名字里哪些在目标位置已被占用。探测走新路由
`POST /transfer-probe`（只读）——上传方向一次 `readdir` 答全批并照挂载根围栏，下载方向问目标文件夹
（handle 方向逐名 `getFileHandle` 不带 `create`，`NotFoundError` 即空闲、同名目录算占用；path 方向问
代写路由、与写路由同一条会话根围栏），名字一律按单段校验，含 `/`、`\`、`.`、`..` 或超 500 个直接拒绝。
有冲突才弹窗，列出**实际撞名**的文件与三个答案：

| 答案 | 落点 |
| --- | --- |
| 覆盖 | 传给引擎 `onConflict: 'overwrite'`，发布时替换 |
| 跳过 | 从本批剔除撞名文件，全部跳过则整批不入队；队首注明跳过了几个 |
| 上传改名 | 打开逐文件改名弹窗（`openTransferRenameDialog`）：按批次顺序为每个撞名文件预填一个输入框，可分别改名；留空或保持原名走引擎规则（`onConflict: 'rename'`，服务端 `freeName` 写 `name.1`、`name.2…`），改了名的文件走 `renameTo`，校验单段合法、不与本批其他文件名或彼此重复、不在目标目录已存在；关闭 / 取消整批不入队 |
| 下载改名 | handle 方向客户端先改 `suggestedName`（`name.1`，句点前编号、扩展名保留、目录同名计入）；path 方向传 `onConflict: 'rename'` 由服务端 `freeName` 落地 |
| 取消 | 什么都不入队，一句静默 toast 说明 |

策略存 `preferences.transferPolicy`（默认 `ask`，面板「设置」→「传输」两态分段开关可改回 `overwrite`，
与文件查看共用同一条 `POST /preferences`）；行菜单上传项的副标题跟策略走，完成的行在服务端改了落点名时
注明改成了什么。单文件下载不经此策略（系统保存对话框自己回答同名问题）；探测失败（连不上、围栏拒绝、
超上限）的降级是**照旧传输**——一个问不出来的问题不该挡住用户要传的文件。

上传的改名弹窗里，列表一次最多显示 3 个文件字段，多余的在列表内纵向滚动（字段高度按实际排版测量，短窗口或字体缩放仍保持 3 个）；Enter 在非末项跳到下一个输入框，末项 Enter 等同提交；错误留在弹窗内并把焦点放回出错的字段。
自定义名探测失败不阻断上传，改名仍随分片传 `onConflict: 'rename'`，晚到的同名由引擎 `freeName` 兜底。

### 本地会话的 SSH 工具分组

设置页右列下方卡片为「本地会话的 SSH 工具」区（只含标题、总说明 `?` 与五个分组开关，「传输策略」分段已放在左列「文件设置」卡底部）：五个分组开关按两列网格排列（窄面板下宽度自适应）。整个区域的总说明（只影响非 `ssh://` 的本地会话、`ssh://` 会话始终全量）收在标题后的 `?` 提示标记里，不再单独占一行；每个开关的标签后也各有一个 `?`（`TipMark`，悬停或键盘聚焦显示该组说明），不再在每个开关下铺一行说明文字；`?` 位于标签行内不会切换开关。
下面五个开关按 `LOCAL_TOOL_GROUPS` 顺序排列、与 `src/core/tool-groups.js` 的 `LOCAL_TOOL_GROUP_IDS` 保持一致：
基础入口（`entry`）、工作区管理（`workspace`）、持久终端（`shell`）、文件传输（`transfer`）、端口转发（`forward`）。
每个开关都是 `.sshwsp-check` + `.sshwsp-switch`，名称与 `TipMark` 同行（`.sshwsp-field-label-row`），说明通过 `?` 提示显示；五个开关全部可独立勾选/取消，包括基础入口，没有禁用开关或徽章。面板读取 `localToolGroups` 时沿用服务端返回值，空数组即五个全关。任一开关切换后调用同一 `saveFileViewPreference({ localToolGroups })` →
`POST /preferences`，以服务端返回的规范列表更新 `status.preferences`；失败 toast 用 `localtools.saveFail`。
这批 `localtools.*` 文案跟随宿主语言：中文界面显示中文、英文界面显示英文。`translate` 每次按 `ctx.locale.getLocale().active` 选本地 `zh` / `en` 词典（`zh`、`zh-*` 用中文，其余按宿主链回退英文），不依赖可能滞留旧词条的 bound 词典席位；`RemoteWorkspacePanel` 订阅 `ctx.locale.subscribe`，切换语言后重新渲染，避免已挂载的面板停留在旧语言。
主机侧 `preferencesOf` 宽容归一（未知组丢弃、去重、保持面板顺序；非数组回退默认 `['entry']`，空数组保留为全关），写入校验严格拒绝未知组 / 非数组但允许任意子集与空数组；`localToolEnabled` 完全按用户列表判断，不再默认放行 `entry`；`agent-scope-smoke` 覆盖 0.3、0.2.2、≤0.2.1 三代的本地/远程可见性、单独关闭入口组与实时切换。

## 二十一、文件面板与文档预览

面板与预览经 `ctx.fs` 读取，远端由 SFTP 提供。插件只加**一个**控件：`sidebar.right.tab.files.actions` 的托盘箭头，**只在面板显示 `ssh://` 工作区时渲染**（本地目录沿用宿主头部，底面没有 alias 可携带）。它读槽位给的 `absolutePath`，把 alias 与远端路径写在自身属性上供本面板空白菜单定位；点击弹进度浮层。

**聊天正文里的 `ssh://` 文件链接**：宿主 Markdown 把 `ssh://` 当网址渲染成普通链接，但只给 `http:` / `https:` 绑点击事件，默认点不开。插件只做**点击接管、不做外观改写**（不换标签、不加图标、不加样式）：`src/client/entry/preview.js` 的 `installChatSshLinkBridge`（随 `installComposerBridges` 安装并在卸载时移除）在捕获阶段监听普通左键（无修饰键、未被其它处理器 `preventDefault`），对 `href` 以 `ssh://` 开头的 `<a>` 解析出准确别名与路径（支持末尾 `:12` 或 `#L12` 行号），用当前 `uiSession`（回退右侧栏 `data-sidebar-right-session`）的会话 id 生成宿主原生的会话文件资源地址 `dsh-resource://file/session/<id>/<path>`，调用宿主 `sidebarRight.openResource` 在右侧文档预览打开；预览经 `ctx.fs` 走 SFTP 读取，因此链接里写哪个主机别名就打开哪个主机的文件，不会错落到会话默认主机。`openResource` 不可用或抛错时回退插件会话文件 tab；两边都打不开记一条 `console.warn`，拿不到会话 id 则不拦截点击。

| 事实 | 判据 |
| --- | --- |
| 图标 | 空闲是深色裸箭头；有排队或运行中的项时整枚变蓝并套聚合进度环（按字节加权，数量放在无障碍名称里） |
| 头部无上传 / 下载 | 上传只由行菜单提供（同一窄条再放按钮会挤掉进度入口）；目录不能作为一个文件下载，所以也没有下载按钮 |
| 入口常驻 | 不随队列清空消失——会自己消失的入口，用户分不清「没有传输」与「控件坏了」 |
| 槽位缺失 | 控件隐藏，面板诊断区给一句可读原因 |

### 传输队列与进度浮层

队列是浏览器侧传输的**唯一状态**，文件面板从它读，没有第二份计数。

| 项 | 判据 |
| --- | --- |
| 定位 | 浮层 `position: fixed` 锚定按钮（视口坐标），resize / 滚动重算，按钮找不到时回默认位置 |
| 尺寸 | 宽 400（窄视口不超过视口宽 - 16）、最大高 320，内部列表滚动 |
| 绘制顺序 | 排队 / 运行中在上、按到达顺序；已结算在下且**最新在前**；store 仍按到达顺序调度（`queueDrain` 依赖它） |
| 每行 | 方向图标（`UploadIcon` / `DownloadIcon`，运行中变蓝）+ 名称（按码点截断，`title` 给全名）+ 百分比或字节 + 取消；下载在跑时套 `TransferProgressIcon`——已知总量按比例填充，目录归档转一段固定 30% 的弧，**排队中只有空环、不转**；行内下载入口在下载期间禁用 |
| 图标而非字符 | `↓` / `↑` 是字体字形，字重随主题漂移、画不进同一个环；下载与上传共用 `TRAY_ARROW_PATHS`（`src/client/icons/index.js`），菜单其余动作各用独立图形；**只有知道总量才画百分比** |
| 进度条 | 名称下一条浅蓝条（`aria-hidden`，数字仍由文本给出）：已知总量按百分比、已完成填满，目录归档用横向扫描动画，**不画 0% 或 100% 冒充**；**没有比例的行不画条**（排队中 / 失败 / 已取消）；运行中显示速度（`45% · 1.2 MB/s · 23.4 MB`），速率按动作时钟采样并平滑，**两次采样不足 250 ms 不更新**、**停顿超过 5 s 归零重测** |
| 失败行 | **不染红底**：红色说明句 + 重试按钮已说清结论，三行同时泛红会把队列变成告警墙 |
| 底部 | 常驻「刷新或关闭页面会中断传输」（`.sshwsp-queue-hint`：12px、常规字体、`--sshwsp-muted`）+「清除已完成」（只在有终态项时可用） |
| 空态 | 入口照常渲染，浮层显示「暂无传输」；浮层开着而队列被清空也保持打开 |
| 关闭 | 点外部、`Esc`、右上角关闭图标；与对话框共用 `useDialogA11y`，遮罩透明但覆盖整屏，按「按下与松开都落在遮罩」判定 |

**点「取消」停在**：

| 层 | 立刻停 | 做法 |
| --- | --- | --- |
| 排队中 | 能 | 离开队列，没有请求、没有文件 |
| 下载（运行中） | 能 | 150 ms 轮询把「已取消」翻译成 `AbortController.abort()`；同时让宿主停止读取（路由把信号接到连接断开，`abortOnClientGone`） |
| 上传（运行中） | **不能** | **不**用 abort 掐断在途 POST（请求可能已落地，暂存清理需要活连接）：worker 在分块之间检查标志，发 abort 请求删暂存分片再报 `cancelled`；代价是最多再传一个分块，换来不依赖竞态的清理 |

**写盘与提交**（只有支持 File System Access 的浏览器）：`createWritable({ keepExistingData: true })`，内容先进交换文件——`close()` 之前旧文件一个字节都没变，提交前取消（`abort()`）旧文件完好；提交是 `truncate(total)` + `close()`。**不承诺原子替换**：`close()` 期间断电的语义由浏览器与文件系统决定；不支持 `keepExistingData` 时回退「立即替换目标」，那时提交前取消会留下一个被截断的文件。取消与失败是两个终止态，文案分开。

已知差异：远端变更监视**优先走 `inotifywait` 推送**；没有该工具时回退**轮询**（基础约 2 秒，空闲退避到 5–10 秒、变更后立即回到 2 秒）。轮询路径下 SFTP 元数据无亚秒时间戳，同一秒内等长的连续改写可能不触发刷新。

## 二十二、文件编辑

预览头部一枚铅笔（`sidebar.right.tab.document.actions`，只在预览**文件**时出现）。点开后编辑器**盖在预览正文那一块上**：左行号、右 `textarea`、底部一行元信息（行数 / 行尾 / BOM），预览头部仍露在上面作为退出入口。

**不能编辑时：红点。** 由**探测**回答（类型、编码、大小、会话读写模式、是否在工作区内）。按钮**不消失也不 `disabled`**：保持可悬停、可聚焦，`aria-disabled` 表态，`click` 里再守一道；图标右上角 6px 红点，`title` 是本地化原因（探测失败时拼服务端原话）。覆盖超 2 MiB 分页、只读会话、二进制 / 非 UTF-8、工作区外与停用工作区。**点放角上而不是染红按钮**：红色实心会被读成「危险操作」，这里语义是「不可用」。探测对 ≤64 KiB 且可编辑的文件连同正文带回（`preload`），点开即起稿；`version` / `revision` 一并带回；超 64 KiB 的只读 8 KiB 样本。

**按钮要自带 Suspense。** 按钮在 `client.editor.js` 这个懒 chunk 里、以 `React.lazy` 注册，而**宿主的槽渲染器只给占位组件包错误边界、没有 `Suspense`**：直接注册会挂起而无人接住，React 把子树画成**空**（无报错、无警告、只有一枚不存在的图标）。所以注册自带 `Suspense` 的 `FileEditActionSlot`，并钉一条通用规则：本文件任何 `React.lazy` 都不得直接注册进槽位。

**会话来自槽位。** 该槽 `scope: 'session'`，宿主通过 `sessionId` prop 交下来（`BUILTIN_SOURCE` 的 `props: ['sessionId']`）。不要读 `ctx.get('uiSession').adapter.current`（那是**编辑器当前会话**；预览来自别的工作区时会回「could not identify the session that owns this workspace」），槽位没给时才回落。

**定位：portal + 实测自校正。** `position: fixed` 只在没有祖先建立包含块时才相对视口（`transform` / `filter` / `perspective` / `will-change` 都会改掉它，滚动型祖先还会裁剪），所以先 `modalLayer()` **portal 到 `document.body`**——只是 `createPortal`，不是模态：无遮罩、无 `role="dialog"`、无焦点环、无 document 级 `Esc`。之后**不推断包含块，改实测**（减 `offsetParent` 原点试过，是错的）：渲染后量一次矩形、把差值加到 `left`/`top`，校正量**累加当前值**（`want - actual + current`）否则第二次测量来回抖，小于半像素忽略。`ResizeObserver` + `resize` + 捕获阶段 `scroll` 经 `requestAnimationFrame` 合并到每帧最多量一次。盖的是预览的 `[data-textpreview-body]`（不是整个预览，否则没有退出按钮）；用 `data-textpreview-*` 而不是 CSS module 类名（后者按构建哈希）。没有 `useDialogA11y` 的焦点环与 Tab 限制是**有意的**：`Tab` 留给缩进，`Esc` 绑在面板自己的 `keydown`。

**本地与远端同一条路。** `ssh://…` 与本地绝对路径走同一组路由（`read-text` / `write-text` / `edit-text`），只有最内层的读写与围栏判定分两支——「远端能编辑、本地不能」这类分裂在结构上不会出现。

**双令牌。**

| 令牌 | 内容 | 代价 | 测什么 |
| --- | --- | --- | --- |
| `version` | `ino:size:mtime`（`stat`） | 一次元数据往返 | 改大小或 mtime 的改动 |
| `revision` | 内容 sha256 | 读回整个文件 | **同秒同大小**的改写（SFTP mtime 无亚秒精度） |

两个都查、先 version 后 revision（多数冲突一次比对就 409，不必读文件；只查哈希则每次保存都读整份）。不对时回 **409** 并带当前两令牌，客户端显示冲突条：**默认「重新加载」**，「覆盖」在后且需二次确认，且是**重读一次拿新令牌再写**（否则第二次写仍撞同一堵墙）。**没有 `force`，也不打算加**。

**行尾与 BOM。** 读时服务端**分开报告**：`text` 永远 LF 归一化、不含 BOM，`eol` 是 `'LF'` / `'CRLF'`，`bom` 是布尔；保存时客户端原样回传、服务端重组字节——CRLF + BOM 的文件编辑一行后必须还是 CRLF + BOM。`eol: 'auto'` 默认「用磁盘现有风格」，显式传才改；底部行尾下拉就是**保存策略选择器**（只改行尾也算未保存改动，切标签随草稿保留，保存成功回到 `自动` 并采用服务端回传的**实际**行尾）。`detectLineEndings` / `restoreLineEndings` **与 `editText` 工具同一份实现**（`src/fs/remote-fs.js` 导出）。

**大文件。** 超 2 MiB 不给编辑入口（`EDIT_MAX_BYTES`）；铅笔仍在，点开的是 `FilePagerPanel` 只读分页（`PAGE_BYTES = 128 KiB` 一页、无保存入口）。被截断读取的文件 `revision` 是 `null`，写路由又要求 revision 是字符串，所以截断文件**在协议层面就无法保存**，不靠客户端自觉。

**内核：按需加载的 CM6。** `textarea` 的上限在输入本身（没有按词移动、折行后按行移光标要靠浏览器），所以换成 **CM6**，但只在**拿到 chunk 时**换：文件先读出来上屏，再 `require.async('./client.editor-engine.js')`（互不等待）；取不到（离线 / 缓存未命中 / 产物没提交）继续用 `textarea`，失败被**记住**（rejected promise 只打一次）、不每次 render 重试。保存 / 查找 / `Esc` 回调进面板自己的策略（`handlersRef`），两套编辑器键位语义是同一份代码。产物 `lib/client/client.editor-engine.js`（744 KiB，含 CM6 与 15 种语言解析器）由 `npm run build:editor` 从 `src/editor-engine/engine.js` 构建，`npm run check:editor` 重编译比对并已并入 `npm run check`。chunk 是**求值**的（`new Function`）不是 `import`，esbuild IIFE 顶层的 `var` 不出现在 `window` 上，所以尾巴先 `window.__sshwsp_engine = __sshwsp_engine` 再 `__ModuleLoader__.load({ chunk: …, factory: () => window.__sshwsp_engine })`——少了第一句 factory 返回 `undefined`，面板会以为加载失败而悄悄退回 `textarea`。高亮样式与配色全引 `--sshwsp-hl-*`，不新增第二份主题。

**多标签。** 编辑按钮挂在**某个预览**上、面板随预览卸载，打开的文件若只活在面板 state 里，点另一个文件的铅笔就等于换掉上一个（含未保存内容）。所以标签与草稿存在**模块级、按会话分组**的 `createTabStore`：再点别的文件是加标签并切过去；切换**先看草稿再看磁盘**（草稿只在「正文 ≠ 磁盘」期间存在，保存成功即删）；关闭脏标签才问；关当前标签右邻顶上、末尾取左邻、全关收起面板；保存不再顺手关面板；标签**横向滚动不换行**；**不声称是 `tablist`**（容器 `role="group"`、当前文件 `aria-current`）。保存提示是 `role="status"`，冲突条是 `alertdialog`。

**语法高亮：窗口化的颜色层（引擎不可用时的兜底）。** 引擎到位后颜色由解析器给；这套覆盖层是**没有引擎时的兜底**，两者共用同一套 CSS 变量。颜色来自盖在 `textarea` 下面的 `HighlightLayer`（`.sshwsp-editor-hl`）：`textarea` 继续负责选区、撤销、输入法、按词移动，覆盖层把同一段文本再画一遍上色。代价不是性能而是**像素对齐**——字体、字号、行高、`tab-size` 与内边距原点必须逐项一致（`file-editor-smoke` 把这五项互相比对）。引擎那条路的 `.cm-gutters` 是**不透明**的（`position: sticky` 钉在左边）：取 `--sshwsp-gutter-bg`（右侧面板 `--sshwsp-surface`、会话内联 `--sshwsp-bg`），行号与正文之间 14px 右内边距，数字右对齐、位数变化只往左长。

覆盖层**窗口化**：2 MiB 约 6 万行，整份重绘或每次按键整份分词比颜色本身贵得多。只画视口附近：每行绝对定位在 `行号 × EDITOR_LINE_HEIGHT`，整块按 `scrollTop` / `scrollLeft` `translate`，滚动时每帧最多更新一次且只改 transform；缓存**每行进入时的扫描状态**（是否在块注释 / 模板串 / 代码块里）而不是整份 token，编辑时用首个差异行截断缓存。三种「画了反而错」的情况**主动关闭**：**换行模式**、**输入法组合中**（`compositionstart` → `compositionend`）、**超 512 KiB**（`HIGHLIGHT_MAX_CHARS`）。

`textarea` 正文默认透明（`color: transparent`），光标用 `caret-color` 单独指定，选区背景半透明。token 颜色全走 CSS 变量：默认一套深色；浅色认宿主真正发布的标记——`data-ds-theme-source="light"` 或 `="system"` 且系统是浅色（**不能只认 `prefers-color-scheme`**：「深色应用跑在浅色桌面上」很常见），`data-theme="light"` 留给用普通标记的宿主，什么都没发布时才退回系统偏好。两套调色板按各自背景量对比度（`file-editor-smoke` 用 WCAG 逐色算，低于 4.5:1 就红；One Light 的字符串绿在白底上只有 3.1:1，浅色那套因此把字符串、类型、函数、属性、常量、链接各压深一档）。分词器只看当前行加跨行状态，两处靠上下文猜：JavaScript 的 `/`（`= /re/`、`return /re/`、`(/re/)` 是正则，`a / b` 是除法）与 Rust 的 `'`（`'a'` 是字符，`&'a str` 是生命周期）；判错代价是整行变色，所以「拿不准就不染色」。**扩展它是一次改数据**：C 系语法只是 `LANGUAGES` 一个表项，非 C 系（Markdown、HTML/XML）各有扁平行扫描器。

**交互细节。**

- `Tab` 插两空格（引擎 `indentWithTab`，兜底 `document.execCommand('insertText')`——直接改 `value` 会清空撤销栈）；`Shift+Tab` 反缩进。
- `Ctrl/Cmd+S` 保存并 `preventDefault`（否则弹浏览器「保存网页」）；`Esc` 只在没有未保存内容时直接关。
- 保存期间敲的字不被吞：成功回包只把「已保存基线」推进到刚发出去的那份文本，**不覆盖正文**。
- `textarea` 是编辑器里**唯一**滚动容器，行号栏跟它 `scrollTop`（两个独立滚动条会在滚轮落错时错位）；面板 `overflow: hidden` + `box-sizing: border-box`。
- 自动换行是开关（`localStorage` 记住），默认关——硬换行会让行号对不上。
- 字号框 10–30 px（默认 12，Enter 或失焦提交、超界夹回）写 `preferences.editorFontSize`，经 `POST /preferences` 进主机配置、随 `/status` 回来；改的是面板根上两个 CSS 变量（字号与 1.5 倍行高），`textarea`、行号栏、颜色层与 CodeMirror 读同一份；只发布给文档专用变量，共享的 `--sshwsp-font-*` 不被覆盖。会话文件视图的分段开关右边有同一个框。

## 二十三、文件树的多选

树无选择模型、行节点不归插件，故不改 JSX，只做四件事：

| 项 | 判据 |
| --- | --- |
| 类 | 行加 `.sshwsp-tree-row-selected` / `.sshwsp-tree-row-cursor`，不碰宿主类名 |
| ARIA | 行 `aria-selected`、行内按钮 roving `tabindex`、容器 `aria-multiselectable` |
| 桥 | document 捕获读 `data-files-entry` / `data-files-path` → 同一个 `selectReduce` |
| 重同步 | `MutationObserver` 重同步；只声明看得见的行；跨标签重挂载存活 |

**冲突一处判定**：Ctrl/Shift 命中目录 → `navigate: null`，桥吞点击；单击文件 → `navigate: index`，既选中（后续 Shift 的 anchor）也放行预览。

**跨重挂载**：开文件切预览会卸载 Files body（`keepMounted` 是 opt-in）；选择按「会话 + 工作区根」记进 `treeSelectionScopes`，锚点存路径不存下标，挂载时恢复 ids 与 anchorPath，空列表不修剪。

| 手势 | 结果 |
| --- | --- |
| 单击目录 | 展开 / 进入；选择清空、anchor 重置 |
| 单击文件 | 选中并打开；「会话中查看」改会话窗；`Ctrl+click` 仍开右侧 |
| Ctrl+单击 | 切换；目录只选不进 |
| Shift+单击 | anchor 到该行；目录只选不进；anchor 不动 |
| Ctrl+Shift+单击 | 区间追加 |
| 右键（选择外） | 收拢到该行再出菜单 |
| 右键（选择内） | 整批，文案不变，目标是整批 |
| Ctrl+右键 | 切换后出菜单 |
| Shift+右键 | 扩区间后出菜单 |
| 空白 / Esc | 清空（Esc 留键盘光标） |
| Ctrl+A | 全选（含目录） |
| ↑/↓、Home/End | 移光标并选中；Shift 扩；Ctrl+↑/↓ 只移 |
| Enter | 打开光标处目录 / 文件 |
| F2 / Delete | 重命名 / 删除 |

- **右键先归位**：`point` 在 `openTaskMenu` 前跑；锚点属工作区，容器重建后 Shift 仍从原锚点扩。
- **视觉**：选中行背景、光标行描边；无复选框、无「选择模式」、树下无批量条。
- **一个动作一个文案**：删除恒「删除」、下载恒「下载到本机」，不带数字。
- **`resolveTargets(clickedRow, selection)` 唯一判决点**，收敛在菜单弹出前。
- **数量搬到确认框**：标题按目标数换，正文分项计数（`DELETE_COUNT_LIMIT = 200`，触顶 `200+`；本地目录标「未知」）。框先出现、数字后到——数目录要一串 `/ls`，先开框写「正在统计目录内容…」，数完就地改写。
- **批量下载只问一次位置**：

| `pickDirTarget` | 怎么来的 | 怎么落盘 |
| --- | --- | --- |
| `handle` | `showDirectoryPicker()` 给可写句柄 | 客户端流式写句柄 |
| `path` | 桌面壳先走 `__DSH_DIRECTORY_PICKER__.pick()`；页面选择器缺席或被拒才问 `uiWorkspace.pickDirectory()` | `POST /transfer` 的 `recursive` 下载，服务端写该路径 |
| `canceled` | 关掉选择器（`/cancel\|abort\|dismiss/iu`） | 整批取消 |
| `unsupported` | 两种都没有 | 逐项回落单文件保存 |

  `showDirectoryPicker` 被拒（非 `AbortError`，如跨域 iframe 策略）也回落宿主选择器；先桌面壳再页面：Electron 首调曾「已选中却回 `AbortError`」被当取消。
- **取消不再静默**：中性 toast（`muted`、`role="status"`、不抢焦点、7 秒）。**取消是真的**：`localDir` 等整目录写完才返回，故 150 ms 轮询 `ctx.isCancelled()` 后 `controller.abort()`，`finally` 清定时器。
- **降级**：宿主换行属性名时桥找不到行，「点击没有选中效果」，不报错。

## 二十四、会话窗里的文件预览

「查看文件」两个落点，二段式切换在「设置」→「文件查看」，默认「右侧文件树」（宿主原行为）。

**接管**：归约器判单击会导航后桥才读偏好；`conversation` + 文本类 + 无修饰键 → 捕获阶段 `preventDefault + stopPropagation`；`Enter` 在 `activateTreeRow` 前同一判定。

| 不接管 | 判据 |
| --- | --- |
| `viewerOf` = `binary` | zip / Office / 字体留宿主 |
| 图片 / 音视频 / PDF | 查看器表接管 |
| 未知后缀 | `cts` / `bat` / 无扩展名脚本：先接管再读 4 KiB（判定须在读盘前） |
| `.md` / `.markdown` / `README` / `CHANGELOG` | 接管，默认排版预览 |
| `.mdx` | 源码（带 JSX，预览器不执行文件里的标记） |
| `Ctrl+click` | 归宿主，逃生口 |

### 按行定位（`openFilePreview` 第三参）

内部打开入口 `openFilePreview(sessionId, path, options)` 的第三参接受 `{ line, col }`：在 `fileview/index.js` 里经 `normalizeLocationOptions` 校验与夹取后按文件路径登记到模块级定位表（带递增 `revision`），并打开或激活对应预览标签。`line` 必须是正整数：非法时只保留打开文件行为、忽略行号并在 `probe().locationDiagnostics` 记一条 `{ at, path, reason: 'invalid-line' }` 与 `console.warn`（不打印原始非法输入）；`col` 非正整数或省略时只按 `line` 定位（`col` 给了非正整数时在诊断里记 `invalid-col`）。关闭单个标签或全部标签时清掉对应定位记录。

源码编辑器（CodeMirror 与 `textarea` 兜底共用）拿到 `location` prop 后计算 `lineColTarget(text, line, col)`：目标行夹到 `[1, 总行数]`，`col` 夹到该行长度内，`start`–`end` 覆盖整行（不含换行符）。CodeMirror 就绪时调 `view.reveal(start, end)` 把选区滚动到可视区并高亮整行；引擎异步到位（`engineModule` 就绪）时会再 reveal 一次，避免「先回退渲染后切引擎」把首开定位吃掉。CodeMirror 未挂载时退到 `textarea.setSelectionRange` 并按行高滚动 `scrollTop`。定位 `effect` 刻意不依赖 `state.text`：随后读到磁盘正文或用户敲字不会把光标反复拉回同一行。定位记录保存在 `<section data-sshwsp-target-line="...">` 属性上供检查，不在界面额外加横幅。

Markdown 排版预览（`DocumentPreview`）分支不消费 `location`（根节点只带 `data-sshwsp-target-line`），不强行切到源码；用户手动切到「源码」标签时 `<Editor>` 挂载即按已存定位高亮该行。聊天里的 `ssh://host/path:line` 或 `#Lline` 链接默认交宿主右侧栏 `openResource(..., { params: { line } })`；右侧栏不可用回退到插件会话文件标签时，`openChatSshLink` 也会把 `{ line }` 作为第三参传给 `openFilePreview`。

### 标签条

| 事实 | 判据 |
| --- | --- |
| 落点 | 每开一个文本文件多一个同名标签（留大小写、去查询串与尾斜杠） |
| 撞名 | 名原位，追加 `span[data-sshwsp-tab-dir]`：最短区分父目录、`direction: rtl` 吃左端省略 |
| 读名 | 读按钮正文不读 `textContent`（尾巴与 `×` 会粘成 `index.ts…/src×`） |
| 悬停 | 132px 截断、无 `title`；320ms 后自绘：上沿标签底 + 8px、左沿指针右 14px、夹视口、贴底才翻上、滚动缩放即消失 |
| 压宿主 | `ViewTabLabel` 超 88px 挂 Tooltip 会叠：capture 吃 `pointerover`，`body[data-sshwsp-tab-hover]` 藏 `[role="tooltip"][data-side]` |
| 注册 | 懒注册（首开才注册、关掉注销、同文件不重复）；`order: 100` 排内置视图后 |
| 激活 | 点一次标签；装饰时打 `data-sshwsp-tab-path`；首帧按「同名第 n 个」兜；`onClick` 是受支持路径；收进「更多」时开菜单点同名项 |
| 关闭 | `×` = `span[data-sshwsp-tab-close]`，`right: 4px; top: 50%`；132px 含 22px 给 ×；`Esc` 等价，都先问未保存；关一个落到仍开着的，末个回「对话」；切「右侧文件树」全收起 |
| 右键 | 关闭 / 关闭其他 / 关闭右侧，自绘 `renderMenuDom`（宿主那套属右侧栏）；名单取自 `sessionOpenFiles`（「更多」里只是 `menuitem`）；批量只问一次 |
| 身份 | 宿主按钮无 view id，装饰时打 `data-sshwsp-tab-path` 后按它认；未盖章按「同名第 n 个」兜一次，只对名字唯一作答 |

### 面板与模式

| 事实 | 判据 |
| --- | --- |
| 内容 | 同一个 `FileEditorPanel` 以 inline 渲染（不进 portal、不 `fixed`），`flex: 1 1 auto` 铺满 `.viewArea`，透明无边框；名在标签上，面板不重复标头路径、无「取消」；`Esc` 归编辑器 |
| 双面板 | 按 `session × surface` 分持，同开不互关、草稿共享；未保存按「会话 + 文件」，有改动才出现「未保存」，关标签先确认 |
| Markdown | 右上「预览 / 源码」胶囊，默认预览；正文成阅读列（最宽 1240px），`data-sshwsp-mode` 落面板根；源码模式是可编辑 CodeMirror，两模式读同一条 `read-text`；有未保存不许切预览：点「预览」不生效，胶囊左侧给原因 |
| HTML | 始终在严格沙箱 iframe 里渲染：条上写明脚本已禁用，无解锁开关，`sandbox` 不带 `allow-scripts` / `allow-same-origin`；`/html` 响应另带 `SANDBOX_CSP` 的 `sandbox` 指令与 `nosniff` |
| 媒体 | 页面走 iframe，样式与图片由服务端把相对引用改写成字节路由 URL；图片 / 音视频 / PDF 走同一路由的 `inline=1`（真实 media type、支持 `Range`），无「源码」 |
| 栏宽 | 预览「22px 侧距 + 1240px 阅读列」；内联编辑器也收进同列（含侧距 1284px、居中、底部 28px），按钮右缘与正文右缘同一竖线 |
| 令牌 | 会话文件面板不在 `.sshwsp` 根下，拿不到 `--sshwsp-*`（`var()` 失败让整条声明作废）；令牌块深浅两处都带 `.sshwsp-filepane`，继承到 `.sshwsp-md`（`file-preview-smoke` 钉住） |
| 预览器 | 插件 chunk 自渲染（`client.markdown.js`），不借宿主 `MarkdownText`（外观在宿主 CSS module、哈希类名取不到）；字号等样式照宿主字阶自写，走 `--sshwsp-font-*`。原始 HTML 当文本、相对链接与 `javascript:` 只留文字、frontmatter 原样框；`imgSrc` 把相对路径按文档目录解析成远端绝对路径再拼 `download?alias&path`，别名未知退回 alt 占位；超 400 KiB 只渲染开头 |
| 高度 | 宿主给 `.viewArea` 写 `flex: 1 0 auto`，视图被撑高、底栏滚出视野。故不按内容定高：量滚动容器，取到输入框带子上沿（先 `[data-composer-seat]`，再 `[data-composer-card]`，都不可见才用 `clientHeight`）；`ResizeObserver` + `window.resize` 兜底，`applyComposerHiding` 回调重测；rAF 合帧，低于 180px 按下限、高于容器按上限夹 |
| 收输入框 | 「查看文件时隐藏输入框」默认开。从 `[data-composer-card]` 往上找座位（优先 `[data-composer-seat]`，无则最近 `position: sticky|fixed` 祖先），打 `data-sshwsp-composer-off`，由 `[data-sshwsp-composer-off] { display: none !important }` 收起 |
| 状态 | 不持久，每会话一份内存；偏好写 `dsh-ssh.json` 的 `preferences`，`POST /preferences` 写、`/status` 下发，坏值落默认 |
| 跟会话走 | `conversation.view` 是插件级注册表却按会话渲染。插件维护 `sessionOpenFiles`，`openFileTabs` 只放当前会话的注册：`[data-conversation-session]` 一变就切名单——上个会话的注册全部 dispose（只是注销不是关闭），新会话按原顺序注册回来；标签 id 由路径算出（FNV-1a） |
| 换工作区 | 地标随新子树一次性插入：`MutationObserver` 同时盯属性与子树，子树按 rAF 合帧，名单为空时 `syncSessionTabs` 直接返回，地标元素缓存（`isConnected` 复用） |
| 座位重声明 | 宿主重声明 `conversation.view` 会 dispose 全部条目；`deregisterFileTabs()` 只清 `openFileTabs` 与 `registeredSessionId`，名单与未保存标记都留着 |
| 展示文件 | 不在「文件查看」组，在「浏览对话框」下——不改点击去向，只改两个 picker 的列表内容，与上面共用一条 `POST /preferences` |

## 二十五、行菜单、重命名与删除

行菜单先是一份**描述数组**再是像素：`rowMenuModel` / `blankMenuModel` 产出 `{ id, label, glyph, disabled, reason, danger, separatorBefore, run }`，`openTreeMenu` 交给 `renderMenuDom` 画成插件自己的浮动菜单。**只有一个渲染器**：曾经把同一份模型交给宿主的 `ctx.contextMenus`，同一次右键在本地与远端工作区长出两种长相；现在一律自绘，宿主侧不注册 provider。

**只读策略不阻塞打开**：菜单先画（全部可用），`policyOf(claim)` 回来后才把四个写动作就地 `disabled` 并把理由写进 `title`；查询失败不降级成拒绝，服务端仍是最终边界。答案按「会话 + 根」缓存 30 秒。

菜单**按宿主自己的行菜单度量**：宽度随内容取（下限 144px、上限 360px）、外边距 4px、**行高最小 34px**、内边距 6px 8px、标题字号 13px / 行高 20px、项圆角 12px、浮层圆角 16px、分隔线 0.5px 左右各缩进 8px、图标 14px 取 `--dsw-alias-menu-icon`、禁用项不透明度 0.4。宽度随内容后，定位不能再按固定 220px 夹右边界，`openMenuAt` 先挂载再量宽高，交给 `placeMenuAt`：下方/右方放不下就先翻到指针上方/左侧，两边都不够则夹回视口内 8px 边距；菜单自身最高为视口减 16px，超出时在菜单内滚动（滚动菜单本身不会触发外点关闭）。单行布局、**去描述行**、**最多 8 项**、**最多三组分隔线**不变；覆盖策略改由 `title` 提示。**图标随动作区分**：`menuGlyphTable()` 把 kernel chunk 的 `MENU_GLYPH_PATHS` 与 icons chunk 的 `TRAY_ARROW_PATHS` 按「后者优先」合并，取不到回落文件图形（`tree-menu-model-smoke` 从模型反推名字集合比对）。「新建工作区」选择菜单是唯一保留两行的（描述正是它存在的理由），宽 250px。

「重命名」「删除」对远端与本地行都出现，走同一组 `POST /rename` / `POST /delete`；**左键拖动行到目录行是移动到该目录**，复用 `POST /rename` 的可选 `toDir` 参数，保留文件名。**「新建文件 / 新建文件夹」对远端与本地目录行都出现**（文件行没有），走 `POST /create-file` / `POST /mkdir`，请求父目录 + 单个路径段：目标已存在 409，越界 / 只读 / 停用均在写盘前拒绝；成功后重新列目录并选中新行，新文件是 0 字节、不自动打开。路由有本地分支（`path` 拼写决定分支，边界取自会话工作区根，`root` 只用于识别会话，`realpath` 父目录防符号链接逃逸）；`create-file` 远端用 `'wx'` 独占创建，本地用 `open(..., 'wx')`。拖动移动的远端目标目录还必须与源同主机、在挂载根内，并解析目标父目录的 `realpath`；本地目标目录必须在会话工作区内且是目录；目标同名 409，移入自身子目录 400。

### 重命名在行上做

F2 或行菜单把文件名**原位**变成输入框，不弹模态框。输入框 portal 到 `document.body`（`.sshwsp-inline-rename`，`position: fixed`，z-index 1400），按名字 span 的矩形定位；名字 span 取 `button` 内**最后一个有文字的 `<span>`**，不依赖宿主 class。

- 三态由 `inlineRenameDecision(original, typed)` 判定：trim 后为空或等于原名 → `cancel`；`localNameRefusal` 拒绝（含 `/` `\`、`.`、`..`）→ `refuse`；否则 `commit`。
- Enter 提交；**被拒绝时输入框保持打开**并设 `aria-invalid="true"`；Escape 取消；失焦且有改动时提交。
- `settled` 标志保证一次编辑只提交一次（Enter 后紧跟 blur 不发两个请求）。失败走 `notifyUser(toastError(…, 'SSHWSP-E-RENAME'))`，**不提供重试**（改名可能已部分完成）。
- 行菜单 / F2 的重命名只改名不换目录；拖动到目录行才移动；目标已存在直接拒绝；不内联改写宿主树的行——改完仍由刷新重读。
- 分发器 `requestRowRename`：`if (row instanceof Element && document.contains(row))` 才走行内，否则回落模态框。

**删除**：确认浮层写明数量、前几个名称与「不可恢复」，目录注明含子目录；确认后逐项执行，单项失败不隐藏其余结果；汇总「已删除 N 项 / M 项失败」。Delete 键与 F2 触发同一动作。

**只读与无法定界时直接禁用**：菜单打开时向 `GET /mutation-policy` 询问该行的会话模式；`read-only` 下四项置灰并提示，本地路径若识别不出所属会话工作区也置灰（不是点了再拒绝）。策略答案按「会话 + 根」缓存 30 秒，未命中就先画全可用、后台再问——宿主渲染的 `resolve` 只有一秒预算。

**不乐观更新**：接口返回前不改列表。**刷新**：改完由插件发 `refreshFilesPanel()`；宿主文件树不自动刷新时只点它公开的 `[data-files-reload]` 控件，不向宿主 DOM 注入节点。

## 二十六、表现层令牌契约

样式表开头是一块 `--sshwsp-*` 定义，其余规则只读这套名字。**规则体里不出现裸色值，也不直接读 `--dsw-*`**（高亮调色板例外）。`var(--dsw-x, #4a9eff)` 里的 fallback 从来不是设计：未定义的自定义属性回落到 `initial`，不是旁边那个字面量，于是同一块面板在应用里与别处颜色不同，而且**静默**。

| 组 | 内容 | 数量 |
| --- | --- | --- |
| 跟随宿主 | `--sshwsp-bg` / `surface` / `text` / `muted` / `accent` / `danger` / `shadow` / `font` …，每个都是 `var(--dsw-…, <深色 fallback>)` | 24 |
| 别名 | `html-canvas`、`md-code-bg` / `-banner` / `-inline-code`（转引宿主 markdown 调色板，浅色下代码卡不是白）、`md-tok-comment` / `-string` / `-keyword` / `-number`（由本插件色相拼出——宿主那套 shiki 变量缺一个就静默掉色） | 8 |
| 派生 | `sunken` / `border-subtle` / `accent-soft` / `danger-soft` / `warn-soft` / `success-soft` / `success-line` / `danger-line` / `warn-line` / `track` / `selection`，全部 `color-mix` 出来 | 11 |

另有自有刻度：`radius-*`、`focus-width`、`font-*`、`space-1…6`、`z-*`。fallback 是**唯一**允许写字面量的地方。

**卡片的「升起」靠边框，不靠填充。** 浅色下 `--dsw-alias-bg-base` 与 `bg-layer-1/2/3` **全部是同一个白**，深色才逐层变亮——「卡片要不要换底色」没有统一答案。要修的是**静态感**：卡片（`.sshwsp-card` / `.sshwsp-mount`）悬停**只把边框提到 `border-strong`**、120ms（底色一跳就变成「选中了」）；按钮（`.sshwsp-btn`）用 `surface` 而不是透明（透明按钮在浅色里与背景同色，只剩一圈虚线似的框），悬停换 `surface-2`。空态（`.sshwsp-empty`）用**虚线框**：没有东西的区域需要说明「这里现在没有」，而不是「渲染失败留下的白」。

**十二个根，而不是一份运行时样式。** 参照对象 dsh-opencode-go 用 `themeStyle(tokens)` 在每个根上挂 `style`，靠 WeakMap 缓存，再加 MutationObserver 跟主题。没有照抄：根分散在多个文件、多数是 portal，所以改成**一个选择器列表**（`.sshwsp` / `-filepane` / `-tokens` / `-backdrop` / `-editor-panel` / `-flowmenu` / `-tabtip` / `-inline-rename` / `-popbackdrop` / `-queuepanel` / `-toast` / `-git-mark`，共 12 个）。属性选择器天然随 `body[data-ds-dark-theme]` 重算。**新增 portal 根必须加进这个列表**：漏了不是语法错误，是那个面板静默丢掉全部令牌（`presentation-tokens-smoke` 从源码把根反推出来逐个比对）。

**浅色层只覆盖六个令牌。** `body:not([data-ds-dark-theme])` 下只重声明 `text` / `muted` / `faint` / `border` / `border-strong` / `shadow`，其余继续跟随宿主——要修的是**原本就假的 token**，不是长出第二个主题。判定认 `data-ds-dark-theme`，不认 `prefers-color-scheme`：宿主已替我们判过一次，第二份判定迟早分叉。

**有意的例外：高亮调色板。** `--sshwsp-hl-*` 保持 6 位 hex。理由不是审美：`file-editor-smoke` 用正则抽这些声明算 WCAG 对比度，换成 `color-mix` 会让抽取返回空数组、循环 0 次、**断言假绿**。

**反向验证。** 守卫测试只对着正确的代码跑过，等于什么都没证明。`scripts/reverse/reverse-verify-presentation.mjs` 逐个施加「把这次做的事删掉」的变异，要求套件变红；留在绿上的变异就是漏洞。它抓到过三个：第一版交互态断言问的是「样式表里有没有焦点环」、第一版死规则检查在包含样式表的源码里搜索类名（命中规则自己），以及第三个——它没抓到东西，而是**证明自己缺了一整层**。它**不进 CI**，因为会改写源文件再还原。

**样式表在模板字面量里，所以必须被真的执行。** 整个 sheet 是 `tag.textContent = \`…\`` 里的文本。注释里一个**未转义的反引号**会提前结束模板，剩下的部分变成**标签模板**（`` `…`.sshwsp`…` ``）——合法 JavaScript：`node --check` 通过，`indexOf` / `lastIndexOf` 照样切出完整样式表，文本级断言全绿，而 `injectStyles()` 一执行就抛 `TypeError: "…".sshwsp is not a function`，模块系统报成 chunk 加载失败、侧边栏一片空白（`acc6872` 修的）。当时一个套件都没抓到，因为 `injectStyles()` 第一行是 `if (typeof document === 'undefined') return`，而 `client-chunk-smoke` 的上下文是**故意**不提供 `document` 的。所以 `presentation-tokens-smoke` 现在把真 chunk 放进 `vm`，用桩 `document` 跑 factory、调 `injectStyles()`，并要求**它写出来的文本等于断言读的那份 sheet**；另两条断言直接点名：sheet 里不得出现裸反引号、转义序列只许有这一种。

## 二十七、文件树 Git 状态徽标

宿主文件树的每个文件行（`li[data-files-entry="file"][data-files-path]`）右侧 `div.accessory` 内显示一个只读单字母徽标；本地工作区与 `ssh://` 工作区共用同一套读取与装饰实现。字母表固定：`M` 已修改（蓝）、`A` 新增（绿）、`U` 未跟踪（绿）、`D` 已删除（红）、`R` 已重命名（琥珀）、`!` 冲突（红）；悬停 `title` 显示本地化提示（中文 / 英文）。目录行不显示徽标；忽略项、重命名后的旧路径、树根之外的文件不显示；未跟踪目录（`?? dir/`）不展开、不加徽标。

**刷新节奏**：文件树或根首次出现、根或会话切换时立即请求；文件树行增删等结构变化去抖 1 秒；同一根两次请求至少间隔 2 秒；在飞时只保留一次尾随刷新；文件树可见且页面可见时每 10 秒轮询一次，窗口聚焦 / 回到可见也会刷新；页面或文件树隐藏时停止定时器。失败（非 Git 仓库、未装 `git`、超时、输出过大）静默清除该根旧徽标并退避 30 秒再试，不弹错、不影响文件树点击 / 展开 / 拖拽。

**只读边界**：只读 `git status`，不提供暂存、提交、丢弃、切换分支、stash、push/pull 等任何写操作；不做目录聚合、不做暂存区与工作区双色区分。树根是仓库子目录时只返回相对树根的状态，树根之上的仓库条目被裁掉；子模块 / 嵌套仓库不在首期承诺内。徽标只插入宿主行内 `div.accessory`（缺失时追加到行末），不删除、不移动、不重排宿主 React 节点。

## 相关

- [hosts.md](./hosts.md) — 主机、凭据与电源闸门
- [protocol.md](./protocol.md) — 路径拼写与展示规则
- [tools.md](./tools.md) — `status` 的字段来源
- [troubleshooting.md](./troubleshooting.md) — 界面报错对应的排查
- [architecture.md](./architecture.md) — 装饰层、捕获桥与接缝
