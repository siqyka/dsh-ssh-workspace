# 功能说明

插件把一台 SSH 主机上的目录变成 DSH 工作区：远端文件、搜索、命令、变更追踪、终端与界面走宿主
原有能力，再补上主机管理、端口转发与文件传输。共 11 个 `ssh_workspace_*` 工具、46 条 HTTP 路由、
一个「远程工作区」面板（主机 / 工作区 / 审计 / 设置 四个 tab）。

工作区路径写作 `ssh://<主机别名>/<远端绝对路径>`，可直接当会话工作区用。

## 一、功能

### 工作区

| 功能 | 说明 |
| --- | --- |
| 挂载 | 远端的绝对目录成为一个工作区，路径是 `ssh://<别名>/<远端路径>`；挂载前先验证它确实存在且是目录 |
| 持久登记 | 默认登记进 DSH registry 并出现在侧栏；登记失败仍保留进程内挂载，并回报原因 |
| 重启恢复 | 已登记的 `ssh://` 在下次启动时自动重新挂载 |
| 停用 | 默认 `detach`：工作区记录与会话分组都保留、行置灰。其下读写、列目录、变更监视、执行、终端、glob/grep/git、传输一律拒绝，SSH 连接本身仍在 |
| 注销 | `deregister`：删工作区记录并归档会话；不删文件，可放回 |
| 重新启用 | 重新挂载并取消归档；远端目录已不存在时明确报错，不会得到一个「看着在服务、实际 ENOENT」的工作区 |
| 删除 | 删除工作区记录与归档会话是两个独立动作，各由一次确认控制；两项都不选时不可执行 |
| 会话归属补偿 | 每次激活自动认领上次启动漏挂的 `ssh://` 会话；只在规范化后完全相等时认领 |
| 主机缺失标记 | 主机被删后，其名下工作区行首显示红色感叹号；仅在完整读过主机列表后仍找不到该别名时出现 |
| 编辑工作区多远端目录 | 远端工作区的「+ 添加文件夹」走插件的远程文件夹弹层，可跨主机追加多个远端目录；本地工作区保持宿主原生流程；保存写入环境 `resources` 并立即补挂，重启后恢复挂载；模型上下文按原生格式列出 `Other directories of this session`，保存挂载后即可写；停用工作区的附加目录不复活，停用主机的目录跳过 |

### 文件读写

| 功能 | 说明 |
| --- | --- |
| `read` / `write` / `edit` | 会话工作区是 `ssh://` 时自动经 SFTP 作用到远端，无需开关 |
| 浏览器编辑 | 文档预览可切换到编辑模式，编辑器覆盖在预览正文那一块上；远端与本地绝对路径走同一组路由 |
| 编辑器上限 | 2 MiB；超出改为只读分页。内核是 CodeMirror 6，取不到时回退 `textarea` |
| 不可编辑时 | 编辑入口仍保留，带红点标记，悬停给出原因（编码 / 只读 / 二进制 / 超限 / 工作区外）；入口消失会让人误以为功能不存在 |
| 编码识别 | 按 BOM → 严格 UTF-8 → 严格 GB18030 判定，UTF-16 带不带 BOM 都能读；都不成立才报「非文本」 |
| 编码写回 | 按读到的编码原样写回（UTF-8 / UTF-16LE / UTF-16BE）；GB18030 能看不能改 |
| 换行符 | CRLF 文件保存后仍是 CRLF；行尾与 BOM 与正文分开报告，只改行尾也算未保存改动 |
| 冲突处理 | 保存回 409 时默认「重新加载」，「覆盖」需二次确认并重读令牌；没有 `force` 参数 |
| 保存令牌 | 双令牌：`version`（`ino:size:mtime`，便宜）与 `revision`（内容 sha256）；同秒同尺寸的改写只有哈希能发现 |
| 大文件 | 超过 2 MiB 转只读分页，每页 128 KiB，`nextOffset` 指明下一页；编码与行尾只在第一页决定 |
| 原子写入 | 同目录暂存再 `rename` 发布；服务器不支持 `posix-rename@openssh.com` 时退化为 backup → 改名 → 删 backup，任一步失败恢复 backup |
| 符号链接 | 读写都过 `realpath` 裁决，被种下的链接不会把访问带出工作区 |
| 字节读写 | `readBytes` 不做文本判定 |
| 变更自动刷新 | 远端有 `inotifywait` 时事件推送，否则轮询（2 s 起，无变更 15/30 轮后退避到 5 s / 10 s） |
| 已知盲区 | SFTP 无亚秒时间戳，同一秒内等长的连续改写可能不触发刷新；增删改名总能感知 |

### 本机路径直通

`ssh://` 会话里的绝对路径默认指向远端，直通把其中一部分留回本机。

| 功能 | 说明 |
| --- | --- |
| 前缀直通 | 默认 `$DSH_HOME/attachments` 与 `$DSH_HOME/plugins` 在 `ssh://` 会话里仍读本机；匹配是词法的，不 `stat` |
| `@` 引用 | 消息里被点名的 Windows 盘符或 UNC 路径按本机读；判据只有这一条，POSIX 路径不因 `@` 改判 |
| 显式 scheme | `local:` 前缀强制本机，名字可在面板改（≥ 3 字符，同一时间只能配一个） |
| 未启用前缀 | 明确 `FS_PERMISSION_DENIED`，不静默转远端 |
| 存在性回退 | `localPassthroughFallback: true` 时，`@` 点名的 POSIX 路径远端确实报不存在才试本机同名文件；只影响读 |
| 写入 | 命中前缀的写仍受本机沙箱与可写根约束；前缀不会被加进 writableRoot |
| 保留名 | `file:` / `sftp` / `ssh` / `dsh-app` 等不能当前缀，理由写进拒绝文案 |
| 边界 | 只有走 `ctx.fs` 的入口受益；`glob` / `grep`、dsh-ops 的 `inspect_local_file` / `read_files`、带 `ssh://` workdir 的子进程读不到本机路径 |

### 远端执行

| 功能 | 说明 |
| --- | --- |
| `bash` / `pwsh` 远端化 | workdir 落在 `ssh://`，或远端会话下的裸 POSIX 绝对路径（附加目录等，本机直通前缀除外）时，命令在远端以 POSIX shell 语义执行；Windows 反斜杠或宿主二次拼接拼写自动归一还原；一次性命令、后台任务、超时与中止照常 |
| `ssh_workspace_exec` | 不依赖挂载即可执行远端命令；支持 `run_in_background` 与 `timeoutMs`（到期未跑完提升为后台任务返回 `jobId`/`promoted`，远端进程不终止） |
| 持久 shell | `ssh_workspace_shell`：`cd`、导出的变量、后台任务跨调用保留，可按名字并存多个会话 |
| glob / grep | 调远端主机上的 ripgrep，返回真实远端路径；缺失时退出码 127 并附安装提示 |
| 变更追踪 | 「变更」面板用远端 git 做回合快照与 diff；未装 git 时按「无仓库」降级，每回合一条 warn，不阻断会话 |
| 持久终端 | 接管 `spawnTerminal`，`ssh://` 时开 SSH PTY 而非本地进程；默认 80×24，按 spec 调整 |
| shell 菜单 | 菜单项由远端主机 `command -v` 探测；探测不到就报错并可重试，不改名成本机 shell 列表 |
| 命令审计 | 四条通道（`exec` / `background` / `shell` / 终端击键）进有界环，默认 200 条，`seq` 单调；磁盘为固定 4 段 append-only JSONL，默认磁盘上限 4 MiB、可设 256 KiB–64 MiB，保留条数同时约束内存环、界面与磁盘总行数，读取合并所有进程；脱敏只发生在离开本机的两条出口 |
| `read-only` 下的命令 | 直拒绝。远端命令以登录用户完整权限运行，本机沙箱围栏跨不过 SSH |
| 非 UTF-8 输出 | 用 `StringDecoder` 拼接，多字节字符跨 chunk 不变成替换符；截断按字节记账并回退到完整字符边界 |

### Agent 工具分组

| 功能 | 说明 |
| --- | --- |
| 本地会话按组加载 | 非 `ssh://` 会话只获得启用分组内的 `ssh_workspace_*` 工具，五组默认全部关闭，新本地会话不加载任何 SSH 工具。五个分组——基础入口（`hosts` / `mount` / `exec` / `status`）、工作区管理（`unmount` / `enable`）、持久终端（`shell`）、文件传输（`transfer`）、端口转发（`forward` / `unforward` / `reverse_forward`）——都在面板「设置 → 本地会话的 SSH 工具」逐组独立开关，包括基础入口默认关闭且可自由开关。保存写入 `preferences.localToolGroups`（允许空数组），`/status` 回传规范化结果 |
| `ssh://` 会话始终全量 | `ssh://` 工作目录的会话无视该设置，始终获得全部 11 个工具；本地会话切换 `cwd` 到 `ssh://` 后下一次查询立即恢复全量，切回本地后按当前启用分组过滤 |
| 版本差异 | DSH ≥ 0.3 经 `tools.include` 的 `getAll` / `get` 逐次过滤（未作用域视图仍列出全部工具）；0.2.2 经 `register` 的 `when` 每步求值；≤ 0.2.1 只在本地 agent 创建时 `restrict({ deny })` 未启用分组，之后切换分组不影响已存在的旧版本地 agent |
| 精炼能力说明 | `announceToAgent: true` 时注入的 `SSH_WORKSPACE_GUIDANCE` 与 `LOCAL_PASSTHROUGH_GUIDANCE` 只保留路径语法、关键限制与直通边界；保留 `read-only` 拒执行、远端命令不受本机沙箱约束、`FS_OUTSIDE_WORKSPACE` / `FS_PERMISSION_DENIED` / `FS_SANDBOX_DENIED`、`EXECUTOR_UNAVAILABLE`、`ssh_workspace_transfer` 等关键提示；`ssh_workspace_exec` 工具说明也注明只读会话拒绝执行、`workspace-write` 下仍以远端登录用户权限运行 |

### 传输与文件树

| 功能 | 说明 |
| --- | --- |
| `ssh_workspace_transfer` | 双向 SFTP 拷贝，字节不经过对话内容；上传原子发布，下载读到 EOF |
| 目录传输 | `recursive: true` 两个方向都支持；下载时树内 symlink 只列出不跟随 |
| 排除规则 | `exclude` 两个方向共用同一份匹配；语法不是 `.gitignore`，按路径段 / 通配 / 根锚定 / 目录限定 / `!` 反选，最后匹配者生效 |
| 三级快路 | `packed`（整树一条 tar 流）→ `incremental`（`find` 比对跳过相同文件）→ `per-file`，按宿主有没有可用 `tar` 降级；结果里 `mode` 说明走的哪条 |
| 单文件上限 | 1 GiB，工具与浏览器两条路由是同一个常量，超限答 413 |
| 传输双超时 | 停滞窗口（默认 30 s，无任何响应）+ 单文件上限（默认 10 min，无论进度），先到者报错；超时=中止，暂存清理、目标保持旧内容，收尾自身再限 5 s。浏览器流式路由同样受约束；packed 仍只有整体命令上限 |
| 浏览器上传 | 上传属于文件树的行操作，可多选、逐项入队、串行执行；走分片接口以支持逐块进度与块间取消 |
| 浏览器下载 | 单文件走 `download`，目录走 `download-tree`，默认 zip（`?format=tar` 仍可用）；树内 symlink 跳过并记进归档内的 `SKIPPED.txt` |
| 保存位置 | 支持 `showSaveFilePicker` 时先选位置再请求，页面自己写盘并报磁盘接受的字节数；没有该 API 时退回浏览器下载流 |
| 传输队列 | 同一主机并发 1、跨主机 2；每行只有暂停 / 恢复、取消、失败重试三个动作 |
| 同名策略 | 面板上传与批量下载默认**先问**：排队前探测目标目录里已被占用的名字，有冲突时弹窗列出实际撞名文件，答案只有覆盖 / 跳过 / 改名（引擎已有的三种行为）或取消；上传选改名会再弹逐文件改名弹窗，可分别自定义目标名，留空或保持原名则按原规则自动写 `name.1`、`name.2…`，自定义名先校验单段合法且不冲突；改名结果在完成的行里可见落点名。设置面板「传输」一项可改回**覆盖**（旧行为），行菜单上传项的副标题跟策略走；单文件下载仍由系统保存对话框回答。工具 `ssh_workspace_transfer` 不受影响，仍是 `onConflict` 显式传参、缺省覆盖 |
| 从系统拖入 | 远端文件树直接接收系统文件与文件夹拖入并上传，落点决定目标目录；文件夹递归展开并保留相对路径，空目录在远端显式创建；单次目录树最多 20,000 项（文件 + 目录），超限整批拒绝、不入队 |
| 多选 | 支持按修饰键叠加选择与区间选择；不渲染复选框、没有选择模式开关、树下不出批量条 |
| 行菜单 | 重命名（在行内直接改，非法名拒绝并保持打开）、删除、新建文件 / 新建文件夹（目录行，远端与本地同一套）、下载到本机（目标集里没有远端行时不出现）；最多 8 项 |
| 批量下载 | 目标超过一项时先确认，再选一个目标目录，整批入队；取消时整批取消，不退化成逐个弹窗 |

### 端口转发

| 功能 | 说明 |
| --- | --- |
| 正向映射 | 等价 `ssh -L`：远端端口映射到本机，结果是可打开的 `http://localhost:<port>` |
| 反向映射 | 等价 `ssh -R`：远端监听的端口转回本机，让远端访问本机服务 |
| 监听 / 拨号地址 | 默认 `127.0.0.1`（仅本机）；`0.0.0.0` 暴露到局域网；`remoteHost` 可指向远端可达的其他主机 |
| 持久化 | 写进 `$DSH_HOME/dsh-ssh-workspace/dsh-ssh.json` 的 `forwards` 分区，重启后仍在列表；`autoStart` 控制是否自动打开 |
| 去重 | 同一目标再次映射返回已有条目，不叠加 listener |
| 意图与事实 | `enabled`（想不想要）与 `live`（现在有没有 listener）分开存：按钮文案看事实，启动行为看意图 |
| 已存映射 | 本地端口被占用就报错，不静默漂移到临时端口 |
| 断开 | 端口行「断开」与主机「断开连接」同一个 `closeAlias()`：映射保留、意图置 false、不记失败原因 |
| 远端前提 | 远端应用可能要放行 `localhost`（Vite `server.allowedHosts`、Next `allowedDevOrigins`、OAuth redirect URI） |

### 断线重连

| 功能 | 说明 |
| --- | --- |
| 自动重连 | 意外断开后 1 s 起指数退避、60 s 封顶、默认不限次数，不需要用户先做一次操作 |
| 只在有人用时重试 | 判据是有已挂载工作区 / `holds > 0` / 启用中的保存转发；全无就停 |
| 手动断开 | 是终态：按钮说了断就真的不再拨号 |
| 不可恢复错误 | 未知别名、读不到私钥、主机密钥不匹配标 `fatal`，立即停 |
| 恢复保存的转发 | 只由后台重连触发，重开该主机 `enabled` 的映射 |
| 可关闭 | `engine.reconnect: false` 退回「只在操作时重连一次」 |
| 状态 | 主机卡片显示「重连中（第 N 次，M 秒后）」或「重连已停止」+ 原因；`ssh_workspace_status` 的 `reconnecting` 同字段 |
| 连接失败分类 | 拨号失败统一富化为 `host "别名" (user@host:port): 摘要` + 建议，原始错误留在 `cause`、分类在 `kind`（`timeout` / `refused` / `dns` / `unreachable` / `reset` / `protocol` / `auth` / `hostkey` / `unknown`）；超时注明等待秒数，主机密钥不匹配保持最高优先级且不重试；同时写入诊断环（`connect-failed`） |
| 事件节制 | 前 3 次、之后每 5 次以及结束那次写事件，长时间断网不冲掉环形缓冲 |

### 远端 Skills

远端仓库的 `.dsh/skills` 与 `.agents/skills` 可像本地一样被发现和加载。**默认关闭**：技能正文会进模型上下文，与「模型主动打开一个文件」是不同风险等级。

| 功能 | 说明 |
| --- | --- |
| 开启方式 | 配置里点名主机别名才生效；`*`、`bo?x` 这类通配写法被拒绝并记警告 |
| 布局 | 一层深：`<root>/<名字>/SKILL.md`（目录 bundle）或 `<root>/<名字>.md`（平铺）；不递归、不跟随目录符号链接 |
| 生效范围 | 只在该会话 `cwd` 落在某台已挂载远端根内时生效，否则零 SSH 操作答空 |
| frontmatter | 只认标量、布尔、一层嵌套、块标量；认不出的行跳过而不是报错。上一版拼写的旧键出现即判为非技能 |
| 上限 | 每根 200 条目、每主机 32 个技能、单文件 64 KiB、整趟 5 秒；超限整份跳过而不是截断 |
| 不完整 | 某根读失败时 `complete: false` 且保留已读到的候选，宿主据此不缓存 |
| 读也过围栏 | 每次加载正文前自己做一次 `realpath` 裁决，拒绝发生在读字节之前 |
| 缓存 | 每个「别名 + cwd」5 分钟；挂载 / 停用 / 注册销毁时清空 |
| 写后即时失效 | 面板里新建 / 重命名 / 删除、编辑器保存、上传落盘（含分片上传的最终发布）**成功后**立即清缓存并通知宿主重建注册；下一次查询不等 5 分钟。失效是精准的：只有写路径落在该主机当前配置的技能根内才清，写普通工作区文件、写失败或被拒都不触发。路由不 import provider，走依赖注入 |
| 可选 HOME 技能根 | 配置 `remoteUserSkillDirs`（默认空），把登录用户 HOME 下的相对目录也当技能根；仅 `remoteSkills` 开启且主机在白名单内生效。HOME 经一次只读探测取得并按主机缓存，探测失败只跳过用户根并记 `degraded` 诊断（工作区根照常，`complete` 仍为 `true`）。读取围栏只扩到这些目录本身，**不含整个 HOME**；发现顺序先工作区根再用户根 |
| 诊断 | 只记「从哪个别名发现几个、跳过几个」，不记正文与描述 |

### 面板与界面

| 功能 | 说明 |
| --- | --- |
| 「远程工作区」面板 | 注册在侧栏，一页四个 tab：主机 / 工作区 / 审计 / 设置；只有选中的 pane 渲染，选中项记在模块级 |
| 主机增删改 | 写回 `$DSH_HOME/dsh-ssh-workspace/dsh-ssh.json`，原子写入并保留不认识的字段；改动立即生效并丢弃该别名旧连接；保存后对尚未固定指纹的主机做一次只到握手为止的拨号，记下出示指纹为待确认（`pendingHostKeys`，重启后恢复），面板立刻显示可点击的「待确认指纹」 |
| 测试连接 | 只做握手级探测：完成 TCP + SSH 握手与主机密钥校验后立刻释放（不认证、不发凭据、不池化、不写 `knownHosts`、不 pin；已存主机未确认的指纹在测试时仅本次接受，并把出示的指纹记为待确认，面板随状态刷新显示「待确认指纹」；已记录指纹不匹配仍失败），成功只证明可达与主机密钥状态、不证明凭据有效；结果以 7 s toast 呈现并附握手毫秒 |
| 顶部提示 | 面板、文件树与传输共用同一个 7 s toast；错误就地提供「详情 / 复制 / 重试」，重试只对可安全重放的动作渲染，不可重放时不画灰按钮 |
| 连接指示 | 「已连接」内联在主机名后；有操作在飞时「断开」禁用；`broken` 与重连中改给「立即重连」 |
| 列表滚动 | 主机、转发、已挂载、已停用四个列表超过 5 条即滚动，上限按前 5 行实测高度求和 |
| 添加工作区 | 占用两个 `directoryFlow` 槽位，以负优先级遮蔽部署自带的本地选择器而不卸载它；选择按「本地 / 远程」两档区分；本地优先走直接 browse 占用者，DSH 0.2.3+ 转发器 `DirectoryFlowOutlet` 经 `renderFactorySlot` 渲染同一 `directory.browser` 工厂，都没有时才回落原生 picker |
| 编辑工作区目录 | 「编辑工作区」的目录 flow 按当前工作区来源分流：本地委托宿主原生选择器，远端直弹远程文件夹弹层（`add-folder`）；`ssh://` 目录行显示远程角标（`:has()` 不可用时降级为标题前缀角标）；`/` 禁选，重叠 / 祖先目录二次确认；未保存的挂载由租约对账回收（只摘内存挂载根，不标停用） |
| 目录浏览 | 逐级浏览并可选「挂载此目录」；一次 `ls -1ap` 取目录名（不走逐条目 `lstat`），形状不符回退 SFTP；可写性不在浏览请求里判定 |
| 折叠单链目录 | 每层只有一个子目录的一段折成一行（`src/app/feature`），最多 16 层；软链永不折叠 |
| 可写探测 | `/ls` 默认回报 `writable: null`（本次未判定，不等义于不可写），只有 `withWritable=1`（或 `true` / `yes` / `on`）才探测；新建远程工作区对话框先渲染条目，再以第二次请求补判定。可写无提示；不可写红色警告并禁止创建；未判定显示「正在确认写入权限…」且同样禁用；判定失败给出原因与「重试」 |
| 远端标记 | 侧栏行、工作区选择器、会话页工作区按钮显示远端图标；本地与远程同名时不误标任何一方 |
| 停用置灰 | `/status` 下发 `workspaces[].sessionIds`，停用工作区的会话行一并置灰；主机被关机（`disabledHosts`）或密钥未确认 / 被忘记（`unconfirmedHosts`）的主机名下工作区与会话行同样置灰并标「待确认指纹」；只置灰、不拦点击 |
| `@` 远程引用 | 引用补全的候选来自远端目录（递归索引 + 模糊排名，含 `/` 逐级下钻），插入形式是 `@相对路径` |
| 拖拽 / 右键进任务 | 文件与文件夹可直接成为会话输入的引用（chip），也可追加到任务；拖入一个文件只生成一个 chip |
| 文件查看位置 | 可配置为两种之一：默认「右侧文件树」（沿用宿主机现有预览），或「会话中查看」（文件在会话顶部标签条里以标签形式打开）。后者对普通文件、图片、音视频与 PDF 都生效 |
| 会话中查看 | 标签排在宿主既有视图之后（`order: 100`），撞名补父目录尾巴；内容就是编辑器本身而非浮层；标签属于打开它的会话 |
| Markdown 预览 | `.md` / `README` / `CHANGELOG` 默认按排版渲染，可切源码视图；相对链接与 `javascript:` 只留文字、原始 HTML 当文本、图片是带 alt 的占位、frontmatter 原样框在上方、超过 400 KiB 只渲染开头；有未保存改动时不切换 |

### 主机与安全

| 功能 | 说明 |
| --- | --- |
| 主机电源开关 | 每张卡片左侧是 `role="switch"`。关＝立刻关闸并拆掉这台主机上的一切：准入、在途命令与通道、池化连接、持久 shell、正反向转发、变更监视、远端终端。顺序是先持久化、再关闸、再拆 |
| 主机来源 | 存储文件优先（旧版根路径可读并在首次写入时迁移），缺失时回退 `~/.ssh/config` 的具体 `Host` 块 |
| `~/.ssh/config` | 只读。同名时以存储为准，编辑与删除都拒绝；`Include` 跟随、`Match` 求值，`ProxyCommand` 明确拒绝 |
| 认证 | `key`（含 `keyPath` 与口令）/ `password` / `agent`（含 `agentPath`） |
| 表单内测试 | 保存之前真拨一次，连上即断；不写存储、不池化、不启动重连，字段一改结果立即失效 |
| 凭据加密 | 密码与私钥口令存 `secrets` 段，AES-256-GCM，密钥文件仅本用户可读，从不回传浏览器 |
| 明文迁移 | 老版本留下的明文凭据启动时一次性搬进加密段，best-effort |
| 主机密钥 | 首次连接不自动信任：拒绝并给出 `code: 'hostKeyUnpinned'` 与出示的 SHA256 指纹（不含密钥材料），用户在面板核对后经 `POST /hosts/trust-key` 才 pin；之后指纹变更即拒绝并提示新旧指纹（`code: 'hostKeyMismatch'`），目录列举 / 挂载、主机测试 / 保存与卡片测试的失败面显示确认卡 / 对比卡，确认「忘记并重试」后清掉该别名记录并重放原操作；未确认不会忘记或信任新密钥；`trust-key` 只接受当前待确认的那一个指纹（否则 409），`keyType` 接受证书与 FIDO 类型 |
| 文件权限 | 存储 0600、目录 0700 |
| 并发写 | 原子读改写 + 零依赖文件锁，避免面板与工具同时改存储时丢更新 |
| 路由加固 | 仅回环来源 + `Host` 头必须是本端口的回环拼写（堵 DNS rebinding）+ 写操作要求 JSON `Content-Type` |
| 连接复用 | 每别名一条长连接；空闲 30 分钟回收、有操作在飞不回收；握手超时 15 s、keepalive 15 s、扫描周期 60 s |
| 能力探测 | 挂载时一次往返探 `rg` / `git` / `inotifywait`，只把已知缺失报成提示；经原始连接探测，绕开停用围栏 |

### 诊断与支持报告

| 功能 | 说明 |
| --- | --- |
| 三档诊断 | `DIAGNOSIS_VERSION = 2`；`ERROR` 表示插件或某项已声明能力当前不能用（`ssh2` / 必需 DSH peer 缺失、接缝接管失败、主机存储不可读），`WARN` 表示可改配置或手动处理（待确认指纹、端口转发失败、`fatal` / `exhausted` 重连停止等），`UNKNOWN` 表示无法判断；聚合优先级 `error > warn > unknown > ok`，`warn` 只计 WARN |
| 状态点与筛选 | 诊断圆点按服务端 verdict 着红（ERROR）/ 黄（WARN）/ 灰（UNKNOWN）/ 绿（OK）；支持面板问题列表与报告对话框按错误 / 警告 / 未知筛选并显示三档计数，排序 ERROR → WARN → UNKNOWN |
| 诊断口径一致 | 唯一分级源在后端 `diagnose()`；`/status`、`ssh_workspace_status` 文本、支持包 `## diagnosis` 与面板读取同一 `state`，不再由前端按 finding id 猜测 |
| 重连停因 | 重连 `gave-up` 仅在 `stopReason` 为 `fatal` 或 `exhausted` 时产生 WARN；主机停用 / 卸载工作区导致的 `unwanted` 正常收尾不报 finding |
| 启动期依赖兜底 | 激活时探测 `ssh2` 与 `@deepseek-ai/dsh-fs` / `dsh-tools` / `cordis` / `dsh`；只确认包存在，包存在但根入口未在 `exports` 中（如 `@deepseek-ai/dsh` 仅导出子路径）不算失败；真正的缺失不使插件激活崩溃，`/status`、状态工具与支持包仍返回 `dependency:ssh2` / `peer:*` ERROR；自检 `notes` 仍只作咨询项，不进 verdict |

## 二、不做的

边界是决定，不是待办。

| 不做 | 原因 |
| --- | --- |
| 远端 `AGENTS.md` | 技能按需加载，`AGENTS.md` 是常驻指令段，等于长期打开提示词注入面 |
| 自动安装 / 更新远端技能 | 只发现不写远端，「只读发现」不该变成「能改远端仓库」 |
| 跨主机技能聚合 | 一次只用当前会话那台主机；聚合会让 A 的技能在 B 上生效 |
| 给远端技能提权 | 技能是文本不是能力，不能改会话 mode、不能绕写围栏 |
| `ProxyCommand` | 它是任意本地命令执行，读配置不能等于执行程序（`ProxyJump` 支持，最多 8 跳） |
| `file:` / `sftp` 当前缀名 | 同一串拼写会在两台机器之间交换含义；保留名表冻结、无逃生门 |
| 整 `$DSH_HOME` 直通 | 会暴露主机存储、密钥文件与会话库 |
| 用文本过滤代替沙箱围栏 | `sh -c 'rm -rf ~'`、`find -delete` 读起来都像纯文本 |
| 在远端套用本机沙箱 | 内核边界跨不过 SSH，所以 `read-only` 会话整条拒绝命令执行 |
| `workspace-write` 收窄命令 | 限制进程需要内核边界，跨不过 SSH；文件写入被收窄，命令没有 |
| macOS 大小写折叠 | 折叠会同时放开大小写敏感卷上的同名路径；失败方向是 fail closed 并提示用 `local:` |
| packed 传输的逐文件校验 | `verify: true` 比对的是整条归档的 SHA-256，只证明「流没走样」 |
| 把解压后的目录交给浏览器 | 浏览器拿不到目录句柄，只给 zip / tar 归档 |
| `inspectForeground` 精确回答 | 远端 PTY 无法廉价等价，宁可答「未知」也不猜 |
| 只截断的远端技能 frontmatter | 截断会解析成垃圾，超限整份跳过 |
| 非 UTF-8 文件名的正确显示 | SFTP 只给字节、`readdir` 默认按 UTF-8 解，GBK 历史文件名可能乱码 |

## 三、额外要求

### 本机

Node ≥ 20；DSH ≥ 0.2.0-rc.1；面板与路由只接受回环来源。

### 远端

不需要装本插件的东西，但几项工具决定能力是否满血。

| 远端依赖 | 影响 | 缺失时 |
| --- | --- | --- |
| `ripgrep` | `glob` / `grep` | 退出码 127 + 安装提示 |
| `git` | 变更面板的回合快照与 diff | 按「无仓库」降级，每回合一条 warn，不阻断 |
| `inotifywait` | 文件树 / 预览自动刷新 | 回退轮询，几秒延迟 |
| `tar`（GNU 或 bsdtar） | 目录传输快路 | 回退 incremental，再不行逐文件；BusyBox 的 `tar` 不算「有 tar」 |
| `posix-rename@openssh.com` | 原子写入 | 退化为 backup → 改名 → 删 backup，写入仍完整 |

### 配置项

`engine` 下各项均可选，非法值回落默认。

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | 总开关；`false` 时插件完全不安装 |
| `announceToAgent` | `false` | 是否向 `ssh://` 会话注入能力说明 |
| `localPassthrough` | `['$DSH_HOME/attachments', '$DSH_HOME/plugins']` | 保留本机语义的前缀；`false` / `[]` 关闭 |
| `localPassthroughScheme` | `local` | 显式点名本机的 scheme，≥ 3 字符，同时只能配一个 |
| `localPassthroughFallback` | `false` | `@` 点名的路径远端不存在时是否回退本机，只影响读 |
| `engine.idleTimeoutMs` | `1800000` | 空闲回收阈值 |
| `engine.connectTimeoutMs` | `15000` | 单次握手超时与每跳隧道开通（`direct-tcpip`）的等待上限；单次 `acquire` 另有整体总上限 `max(4 × connectTimeoutMs, 60s)`，超时以 `ETIMEDOUT` 收尾并释放 `acquiring` 槽位 |
| `engine.keepaliveIntervalMs` | `15000` | keepalive 间隔 |
| `engine.keepaliveCountMax` | `3` | 连续多少次 keepalive 无响应后断开 |
| `engine.sweepIntervalMs` | `60000` | 空闲扫描周期 |
| `engine.sftpOpenTimeoutMs` | `15000` | 打开 SFTP 通道的超时；非法值或 `0` 回落默认，不可禁用 |
| `engine.sftpOperationTimeoutMs` | `30000` | 单次 SFTP 请求的超时；非法值或 `0` 回落默认，不可禁用 |
| `engine.reconnect` | 开启 | 后台重连；`false` 关闭 |
| `engine.reconnect.baseDelayMs` | `1000` | 首次等待，之后按 2 的幂增长 |
| `engine.reconnect.maxDelayMs` | `60000` | 单次等待上限 |
| `engine.reconnect.maxAttempts` | `0` | 最多尝试次数，`0` 不限 |
| `engine.reconnect.jitter` | `0.2` | 向下抖动比例 |
| `remoteSkills.enabled` | `false` | 是否发现远端技能 |
| `remoteSkills.hosts` | `{}` | 白名单：`{ "别名": { roots?, maxEntries?, maxSkills?, maxBytes?, timeoutMs? } }` |
| `remoteSkills.hosts.<别名>.roots` | `['.dsh/skills', '.agents/skills']` | 一层深 |
| `remoteSkills.hosts.<别名>.maxEntries` | `200` | 单根最多列多少条目 |
| `remoteSkills.hosts.<别名>.maxSkills` | `32` | 单主机最多返回多少技能 |
| `remoteSkills.hosts.<别名>.maxBytes` | `65536` | 单个 `SKILL.md` 上限，超过整份跳过 |
| `remoteSkills.hosts.<别名>.timeoutMs` | `5000` | 单趟预算，超出后已读到的保留、`complete: false` |
| `remoteUserSkillDirs` | `[]` | 追加的技能目录，每项相对登录用户 HOME（如 `.dsh/skills`）；仅 `remoteSkills` 开启且主机在白名单内生效。须为非空相对目录：绝对路径（`/`、盘符、`~`）、`..` 段、通配符与控制字符被忽略并记警告，不阻断激活 |

面板里另有 `forwards.autoStart`，写在存储里而非插件配置。

### 写入围栏

远端写入与命令都要过三道门，拒绝码不同。

| 围栏 | 问的是 | 拒绝码 |
| --- | --- | --- |
| 沙箱模式 | 这个会话允许写吗 | `FS_SANDBOX_DENIED` |
| 挂载根 | 这个目录被服务吗 | `FS_OUTSIDE_WORKSPACE` |
| 工作区停用 | 用户关了吗 | `FS_PERMISSION_DENIED` |

`workspace-write` 允许会话自己的工作区根、会话远端附加目录（环境 `resources` 中当前已挂载、非 `/`、
不在主根子树内的 `ssh://` 项，跨主机目录须显式命中；并兼容 policy `additionalWritableRoots`）与**该主机的
`/tmp`**（与本地一致，供构建写暂存）；未授权兄弟目录、未授权另一台主机的目录拒绝（`FS_SANDBOX_DENIED`）；
未被服务且不在 `/tmp` 下的路径报 `FS_OUTSIDE_WORKSPACE`。在「编辑工作区」保存并挂载的附加目录立即对模型
`write` / `edit`、上传与面板文本写 / 改生效，同时进入模型 `Other directories` 上下文（cwd 不变，裸相对路径
仍按 cwd 解析）；落盘前 `realpath` 围栏仍只查挂载根集合。
模式读不懂时按最严格处理，文案会列出被认可的三个模式。六条改远端的路（`write` / `edit`、
`ssh_workspace_transfer`、`ssh_workspace_exec`、`ssh_workspace_shell`、workdir 为 `ssh://`
或远端会话下裸 POSIX 绝对路径的 `bash` / `pwsh`、`terminal_*`）读同一个模式、共用同一份判定。浏览器面板的上传 / 下载是用户
自己的动作，不受会话模式约束。

**读面与写面不是同一道围栏**：`ctx.fs` 的 `readText` / `stat` 只问「工作区被停用了吗」，
不问「这个目录被挂载了吗」——读一个未挂载、但 SSH 账号看得见的目录是允许的（这很常用：
看一眼登录目录里有什么）。插件自己的读取路由（`read-text`、下载、字节直传）另走
`assertFencedRealpath`，要求目标在已挂载根内并解析符号链接。换句话说：写面还要过模式与挂载根，
读面在 `ctx.fs` 这一侧只剩「停用」一道。

## 相关

- [architecture.md](./architecture.md) — 这些功能是怎么实现的
- [tools.md](./tools.md) — 十一个工具的参数与返回
- [ui.md](./ui.md) — 界面上的出入口与交互
- [hosts.md](./hosts.md) — 主机配置与认证
- [troubleshooting.md](./troubleshooting.md) — 出问题时怎么查
- [development.md](./development.md) — 规模数字与开发流程
