# 更新日志

本文件记录 dsh-ssh-workspace 0.4.0 及之后的版本变更；更早的版本见 [docs/CHANGELOG_OLD.md](./docs/CHANGELOG_OLD.md)。

## [0.4.9] - 2026-12-27

### 新增

- **`ssh_workspace_exec` 解析编译诊断并支持文件按行定位打开**：内联完成的 `ssh_workspace_exec` 返回新增可选 `diagnostics` 数组（GCC/Clang 与 TypeScript 常见格式；上限 200 条、单条消息 240 字并做密钥形状脱敏但保留路径），每项标明能否归属打开（`openable`）及可打开目标 `target`（`ssh://` 限同主机已挂载根、相对路径按执行 `cwd` 与会话 cwd 解析、本机路径须命中 `localPassthrough`），`render` 在有诊断时追加最多 50 行纯文本列表，不伪造可点击链接。客户端内部入口 `openFilePreview(sessionId, path, { line, col })` 支持滚动到目标行并整行高亮（CodeMirror 与 `textarea` 兜底均支持，行号夹取到有效范围；Markdown 排版预览不自动切源码）；聊天里的 `ssh://` 链接在右侧栏不可用回退到插件文件标签时也会带上行号。非法定位参数只忽略定位并记录诊断，不影响打开文件。拒绝与后台任务结果不带 `diagnostics`。
- **远端技能写后即时失效与可选 HOME 技能根**：面板里新建 / 重命名 / 删除远端条目、编辑器保存（`write-text` / `edit-text`）、单文件上传与分片上传的最终发布落盘成功后，立即清远端技能缓存并通知宿主重建注册——技能根内写完的下一次查询即见变化，不再等 5 分钟 TTL。失效是精准的：只有写路径落在该主机当前配置的技能根内才清，写普通工作区文件、写失败或被拒（含分片暂存与中止）不触发；路由经依赖注入上报，不引入对 provider 的反向依赖。新配置 `remoteUserSkillDirs`（默认 `[]`）可把登录用户 HOME 下的相对目录追加为技能根，仅 `remoteSkills` 开启且主机在白名单内生效；每项须为非空相对目录，绝对路径、`..` 段、通配符与控制字符被忽略并记警告。HOME 经一次只读探测取得并按主机缓存，探测失败只跳过用户根并记诊断、工作区根照常；读取围栏只扩到配置的目录本身，不含整个 HOME。
- **主机面板可编辑跳板机链**：主机编辑器「高级选项」新增有序「跳板机链」行，可从已有别名下拉选择或手输 `[user@]host[:port]`，支持添加 / 删除 / 上移 / 下移与链路预览，保存与测试共用该数组；主机卡紧跟在 `user@host:port` 后面按带底色胶囊标签显示「经 A → B → 本机」（直连不显示额外文案）；`proxyJump` 统一规范化为字符串数组，创建与更新共用解析校验（超过 8 跳、自引用、重复跳点、`none` 混入或非法端口返回 400 并指明原因，`[]` 或 `['none']` 清空直连，未携带保留已存链，存储层写入前复核）。未登记的自定义跳点只用 SSH Agent 认证直连且须显式 `user@host:port`，需要密码或指定密钥请先建主机条目；`ProxyCommand` 仍拒绝，`~/.ssh/config` 不改写。
- **从系统拖入文件夹直接上传到远端文件树**：拖入的目录递归展开并保留相对路径，远端得到同一棵树；空目录在入队前显式创建（已存在视为成功，其余失败进批次提示），浏览器读不出的条目跳过并随批次提示；单次拖入的目录树超过 20,000 项（文件 + 目录）整批拒绝、不入队。上传仍走分片接口与原有单文件 1 GiB 上限，服务端协议不变；本地工作区继续拒绝，树外拖放仍归宿主。
- **编辑工作区可为远端工作区添加多个远端目录**：远端工作区（目录列表任一项为 `ssh://`）的「+ 添加文件夹」直接打开「添加远程文件夹」弹层，可跨 SSH 主机选择目录；本地工作区保持宿主原生流程。添加时先以 `register: false` 挂到进程内存（不新建工作区记录、不在侧栏单列），保存后写入该工作区环境的 `resources` 并立即补挂，重启或重新打开后仍恢复挂载；根目录 `/` 不可选，与已有目录重叠或为其祖先时需二次确认；取消保存的挂载由租约对账回收（只摘内存挂载根，不标记工作区停用）。保存并挂载后模型 `workspace-write` 写入、`ssh_workspace_transfer` 上传与面板文本写 / 改立即允许写这些目录；会话上下文同时按原生同款 `Other directories of this session: [...]` 格式列出当前已挂载的附加目录（不移动会话 cwd，访问附加目录须用完整 `ssh://` 路径，裸相对路径仍按 cwd 解析；停用主机、停用工作区及未挂载的目录不列出也不授权）。文件树、`@` 引用与改动摘要仍只覆盖会话主根，附加目录的 `AGENTS.md` / skills 不自动加载（与原生多目录一致）。
- **编辑工作区目录列表的远端行显示远程标记角标**：对 `ssh://` 目录行以 CSS 覆盖宿主文件夹图标为远程双箭头角标；不支持 `:has()` 的浏览器降级为在目录名前显示角标；不可用目录行保留宿主警告三角，本地目录行不变。
- **`POST /api/dsh-ssh-workspace/extra-dir-leases/reconcile` 对账回收未保存的附加目录挂载**：附加目录以 30 分钟 TTL 的内存租约跟踪，对账移除未保存且无有效租约的挂载根，只摘内存挂载根、不标记工作区停用；保存进环境 `resources` 的目录、登记工作区主根与其它入口挂载的根不受影响；停用工作区与停用主机的附加目录不会在启动或补挂时复活。
- **单文件传输使用独立 SFTP 会话，并可选开启分片并发**：同一 SSH 连接上惰性建立传输专用 SFTP 会话（`transferSftp`），单文件上传/下载的字节流走该会话，目录/stat/发布元数据等控制操作仍在控制会话；传输会话打开失败明确报错并记诊断，不回退到控制会话，连接断开或会话损坏时两条会话一并清理重建。新配置 `transferConcurrency`（或 `engine.transferConcurrency`）默认 `1`（保持原串行行为），可配 `1`–`4`；开启并发后按偏移不重叠读写，进度与断点续传只按连续完成前缀推进，失败或取消停止派发新分片并把暂存收缩到连续前缀，写失败不自动重放整文件。

### 变更

- **「设置」页文件卡片改名为「文件设置」并加分隔线**：左上原「文件引用设置」卡标题改为「文件设置」（英文 File settings），卡内本机路径前缀与回退开关、展示文件、查看文件的位置、传输策略各组之间均用横向分隔线清晰分开（含展示文件与查看文件的位置之间新增的一条），卡片数量与布局位置不变。
- **连接失败错误改为 toast 与点击查看详情**：主机卡不再把失败原因铺成大段内联红字；新失败（或失败原因变化）在面板状态刷新时 toast 一次（同一错误轮询不重复弹、恢复后再失败重新提示，首次打开面板不补弹历史旧错），手动「立即重连」失败不重复弹第二条。点击带下划线的「连接失败」（或带错误的重连状态词）弹出「连接失败详情」对话框展示完整错误，支持一键复制。
- **「保存并转发」按钮靠右对齐**：端口转发新建行中主机下拉与两个端口输入仍靠左排列，「保存并转发」按钮移到该行最右端（`margin-left: auto`），窄面板仍按原有规则换行。
- **聊天里的远端 `ssh://` 链接可点开并在右侧预览**：此前提示词为避免跨主机歧义引导模型对非会话主机路径用反引号包完整路径，模型遇到同机不同别名也容易退回不可点的纯文本。现在 SSH 提示词（示例统一用中性 `build-host`）引导正文写「链接文字为文件名、链接目标为完整 `ssh://` 路径」的 Markdown 链接；插件只接管这类 `ssh://` 锚点的普通左键点击（不改写 DOM、不加自定义样式，外观保持宿主原生链接样式），按链接自带的准确别名与路径构造宿主会话文件资源地址，交给 DSH 原生右侧栏预览打开，跨主机别名不会开错文件。支持 `:行号` 与 `#L行号` 跳行；右侧栏预览不可用或失败时回退插件会话文件 tab，无法定位会话 id 时不拦截点击。工具调用参数仍传完整 `ssh://` 路径。
- **`workspace-write` 写入围栏扩展为会话授权根集合**：从「仅会话工作区根（外加同主机 `/tmp`）」扩展为同时核对会话远端附加目录（插件直接按会话跟随环境 `resources` 现算并核对挂载覆盖，写入后立即可用、不等会话下一轮）以及会话 `sandboxPolicy` 的 `additionalWritableRoots`（`extraRemoteRootsOf` 过滤非 `ssh://` 项、解析失败项与规范化后为 `/` 的根，如 `ssh://box`、`ssh://box/`）；跨主机目标只有显式命中该集合才允许，模型 `write` / `edit`（按第 5 参 `sessionId` 现查）、`ssh_workspace_transfer` 上传与面板文本写 / 改同源。会话附加根不写入宿主 `sandboxPolicy.resolve()` 返回对象，避免触发宿主本机文件沙箱对 `ssh://` 路径做 `realpathSync` 而误伤本地写入；远端落盘前 `realpath` 围栏仍只校验「挂载根 + 同机 `/tmp`」，未放宽。
- **引导模型写远端文件优先用原生 `write` / `edit` / `apply_patch` 而非 shell 重定向**：系统提示与 `ssh_workspace_exec` 说明明确写出完整 `ssh://` 路径支持跨主机（已挂载）目标，并说明文件工具保留版本守卫、diff 卡片与 `workspace-write` 目录写入围栏；shell `>` / `tee` / `sed -i` / `rm` 仅用于必须跑命令的场景。工具参数与行为不变。

### 修复

- **旧配置的残留拨号不再让主机卡一直显示「连接中…」**：修改前发起的连接（如带已失效跳板链的旧 `acquire`）此前不会因为编辑保存、断开或关电源（`forget`）而中止，一直占着 `engine.acquiring` 让卡片显示「连接中…」，而「测试连接」只做握手探测可以几秒/几十毫秒成功，造成「连接成功但卡片连接中」的矛盾。现在每次 `acquire` 有引擎持有的取消控制器与整体总上限 `max(4 × connectTimeoutMs, 60s)`（超时报 `ETIMEDOUT`），`forget`（编辑保存/删除/断开/关电源/忘记密钥）与引擎销毁会同步移除 `acquiring` 槽位和开机恢复排队标记并中止在途拨号；无池内连接时的断开同样调用 `forget` 清理，关闭「开机自动连接」立即移除尚未开拨的排队标记。刻意中止不写入失败列表（不染红卡片）；加入他人共享在途拨号的调用方被中止时只退出自己而不误杀共享拨号；新一轮手动「立即重连」会中止上一轮仍在途的重试拨号。已在旧宿主内存里残留的悬挂拨号需完全重启一次 DSH 清除。
- **文件树拖拽到一屏外的目录不再卡住**：在右侧文件树里拖动文件 / 文件夹（树内移动）或从系统拖入文件 / 文件夹时，只要指针停在文件列表滚动容器顶部或底部 48px 热区内，列表就自动滚动（越贴边越快，4–22 px/步），可拖到屏幕外的目标目录再放下；树内拖拽在热区内即滚（长串非目录行不再挡路），系统拖入仅在命中有效树落点时滚。拖到列表尽头不再空转，`drop` / `dragend`、移出热区、拖拽静默超过 500ms（拖出浏览器窗口未触发 `dragend` 的兜底）或插件卸载都会可靠停止滚动；不新增任何 document 级监听。
- **跳板隧道卡住或中途失败后主机卡不再一直显示「连接中」**：跳板链的隧道开通（`direct-tcpip`）补上 `engine.connectTimeoutMs`（默认 15 秒）截止时限、跳板连接断开监听与调用方取消信号响应；跳握手也响应取消信号和握手前关闭。此前隧道请求无应答或跳板在隧道建立中断开会让 `engine.acquiring` 永久悬挂，`acquire` 不进失败也不进重连，卡片一直停在「连接中」。现在这些失败都会正常结束在途槽位、记录失败原因并进入失败或后台重连状态，且失败连接的跳板会话（含隧道已通但目标握手失败的场景）全部关闭不泄漏。手动「立即重连」（`retryNow`）在途期间按 `phase: 'connecting'` 的重连条目展示并在完成后清理；手动重连接口返回失败时面板立即刷新 `/status`（`cancel` 同时中止在途手动重连的底层拨号，取消后的迟到结果不会写回重连表）。
- **远程会话的宿主原生侧栏文件树与搜索框不再报「读取失败：path must be an absolute path」**：宿主 `workspaceFiles`（`list` / `stat` / `read` / `readBytes` / `changes` / `search` 共 6 个方法）只接受本机绝对路径，对 `ssh://` 工作目录直接拒绝。新增 `PATCH-workspace-files` 接缝桥（`src/fs/workspace-files.js`）：对 `ssh://`（含嵌套折叠及浏览器把完整 `ssh://` 误拼到 `ssh://` cwd 后产生的双层 `ssh://` 路径，自动解包取内层目标）位置经 `ctx.fs` 走 SFTP 完成目录列举、文件读取、字节读取、监听与文件名搜索，并校验目标落在会话授权的远端根内（字符串前缀陷阱与越界路径拒绝）；非 `ssh://` 位置、本地工作区以及旧版三参 `search(scope, request, signal)` 原样透传原实现。`search` 用 `ctx.fs.listDir` 有界遍历（不要求远端装 `rg`），匹配与祖先目录推断、深度再路径排序、`maxResults` / `maxEntries` / `timeoutMs` 上限与 `truncated` / `incomplete` 标志对齐宿主语义，支持 `includeHidden`、`excludedPaths` 和 `respectGitignore`（工作区及嵌套 `.gitignore` 与 `.git/info/exclude` 常用规则，不含全局 git exclude；符号链接与 VCS 元数据目录不进入结果）。目录监听可经 `ctx.fs.watch` 自动刷新，远端不支持监听或 watch 失败时按 `watch-unsupported` 静默退化而不把目录标红。本机桌面打开器（`desktopFiles.open`：「在资源管理器中显示 / 用应用打开」）验证的是本机映射路径，对远端路径仍按原契约返回打开失败提示，不伪造本机打开成功。
- **PTC 嵌套调用继承已批准的单次执行升级**：`ssh_workspace_exec`、`ssh_workspace_shell`、`ssh_workspace_transfer`（上传与下载）解析 `sandboxPolicy` 时转发外层执行令牌 `exec.parent.token`，用户在 PTC 中批准升级后，内部调用这些工具不再因退回会话常驻模式（如 `read-only`）被误拒；未登记或过期的令牌仍按会话模式判定。普通直调行为不变，宿主旧版忽略该字段。
- **未注入后台任务服务的部署下 `ssh_workspace_exec` 不再报错中断**：读取 `jobs` 服务的属性回退加了异常保护，未注入 `jobs` 的 Cordis 上下文不再抛 `cannot get property "jobs" without inject`，按内联执行路径正常运行。
- **远端会话的原生 `apply_patch` 与 `edit` 走远端文件系统**：`ctx.fs` 补接管 `patchText`、`deleteFile`、`moveFile`、`writeBytes`（合计 19 个方法），模型用 `apply_patch` 修改 / 删除 / 移动远端文件不再落到本机后端；补丁匹配与宿主规则一致并保留 CRLF 换行。`deleteFile` 的模式参数位于第 4 个形参，`deleteFile` / `moveFile` 删除源前同样过父目录 `realpath` 围栏。本机与远端之间的 `moveFile` 明确拒绝（跨世界搬文件用 `ssh_workspace_transfer`），远端到远端（含跨主机）移动支持；目标已写入而源删除失败时按宿主契约返回 `sourceDeleted: false`。`editText` 修复把 `{ version }` 版本守卫误当字符串比较导致正常编辑被拒（`FS_STALE_VERSION`）的问题。

### 测试

- **`workspace-files-bridge` 套件扩展**：用内存假 `ctx.fs` 与假 `workspaceFiles` 钉住 `PATCH-workspace-files` 桥——非 `ssh://` 与旧版三参 `search` 调用原样透传且卸载还原原型方法、幂等与参数个数形状、远端根围栏（跨主机 / 前缀兄弟目录 / `baseFile` 逃逸拒绝）、`list` 的符号链接目标类型映射与 zod 枚举上限、分页跨 chunk 边界、`readBytes` 无 options 兼容、watch 帧与失败退化码，并覆盖嵌套 `ssh://` 解包（含 `baseFile`）以及 `search` 的名称/路径匹配、目录推断与排序、`includeHidden` / `excludedPaths` / `.gitignore` 规则、`maxResults` / `maxEntries` / 超时上限与取消原因保留。
- **新增 `ssh -G` 黄金对比套件（`ssh-config-golden`）**：以本机 OpenSSH 的 `ssh -G -F <fixture> <别名>` 输出作黄金期望，在声明支持的字段（主机名 / 用户 / 端口 / 私钥路径 / agent 转发 / 压缩 / 跳板链）上与 `~/.ssh/config` 展开结果做规范化比较；fixture 全部落在临时目录，不读用户真实配置，本机缺 `ssh` 时整套跳过并说明原因。对比未发现语义差异，套件把 first-obtained 优先级、`ProxyJump none` 强制直连、`~` 展开等既有契约钉住。顺带修正反向验证脚本：此前变异的是构建产物 `lib/` 而套件读取 `src/`，变异实际不生效；现改为变异源码并补 4 个黄金契约变异，逐个变红、还原变绿。

### 文档

- **`docs/hosts.md` 新增「OpenSSH 配置支持子集与差异分类」**：汇总支持字段与规范化口径（first-obtained、`IdentityFile` 多值取第一个可用项、`~` / `%d` 展开、跳链形态），列出有意不支持项及理由（`ProxyCommand` / `Match exec` 拒绝、通配符与 `Match` 块不贡献身份、跳链护栏、`Include` 环报告后继续）与暂缓项（按用户 / 地址分流的 `Match` 条件），并说明系统 `ssh` 仅用于黄金对比测试、不进入生产代码路径。

## [0.4.8] - 2026-12-26

### 新增

- **`ssh_workspace_exec` 超时转后台而不终止远端进程**：`timeoutMs`（默认 60000 ms）改为等待预算；非 `run_in_background` 调用预算到期未跑完且宿主提供后台任务注册表时，命令继续运行并返回 `promoted: true` 与 `jobId`（可用 `job_output` 收取、`job_kill` 终止）；无任务注册表时才在预算到期终止并置 `timedOut`。`run_in_background: true` 立即返回 `jobId` 并忽略 `timeoutMs`；断连 `outcome: 'unknown'` 不重放的边界不变。
- **凭据主密钥可迁入系统保险箱**：新增 `GET` / `POST /api/dsh-ssh-workspace/vault` 与设置页保险箱卡，在 `dsh-ssh.key`（0600 文件密钥）与 Windows DPAPI / macOS Keychain / Linux libsecret 之间迁移主密钥并逐字节读回校验；`enc:v1:` 密文格式不变，任一步失败保持原模式与数据可读，OS 模式读不到主密钥时报错而不覆盖密文，接口从不返回密钥。默认仍为文件密钥。
- **首次连接主机密钥改为人工确认并持久化待确认记录**：未记录的主机密钥不再自动 pin；保存主机即做一次只到 `hostVerifier` 的拨号取出示指纹（不认证、不发凭据），写入 `pendingHostKeys` 并跨重启保留；用户在面板核对指纹后经 `POST /api/dsh-ssh-workspace/hosts/trust-key` 确认并 pin（只接受与当前待确认记录一致的指纹，支持证书与 FIDO 密钥类型）。未确认指纹的主机名下工作区与会话在面板和侧栏置灰提示（不拦点击），确认后自动恢复；忘记、改名或删除会清理待确认记录。
- **主机默认目录、标签规范与面板搜索**：主机支持可选 `defaultDir`（必须以 `/` 开头且不含控制字符，否则返回 `STORE_INVALID`；未携带保留原值、空串清除），编辑器可手输或用只选目录的浏览器回填（不触发挂载），新建远程工作区优先打开、不可列时回退登录目录并提示，名称在用户手改前跟随目录末段；标签支持中英文逗号、最多 7 个，备注最多 70 个 Unicode 字符；主机页新增多词搜索框，`ssh_workspace_hosts` 的 `query` 与 `GET /hosts?query=` 同步匹配别名、地址、用户、备注和标签。未归属主机的无标题工作区以主机别名兜底显示。
- **面板显示存储与审计日志真实路径**：`GET /status` 新增 `storePath` 与 `audit.file`（真实磁盘路径），分别展示在主机页配置路径行与审计页说明下方，悬停可看完整路径。

### 变更

- **端口转发移入「主机」页，设置页改为非对称四卡布局**：端口转发表单、已存映射与首连指纹确认卡移到「主机」tab 列表下方（带分隔线与留白）；「设置」页左列跨两行放「文件引用设置」（含底部传输同名策略分段），右列依次为「凭据保险箱」与「本地会话的 SSH 工具」，最下通栏放「诊断报告」（窄面板 ≤760px 按 DOM 顺序收成单列），持久远端会话、环境自检与页脚仍在卡片之外。
- **凭据保险箱卡与诊断报告卡改为摘要展示，诊断弹窗改为双 tab**：保险箱卡在标题按钮下平铺模式徽章与密钥位置、保护范围，不带内层外框与迁移小注，标题 `?` 只写当前系统对应的保险箱名；诊断卡改为无外框且不可点击的错误/警告计数胶囊（`host-key`/`connection`/`host-store`/`seam:*` 计为错误，其余计为警告，健康时显示未发现问题）加一行首条摘要，标题圆点仍按服务端 `diagnosis.state` 三态着色。唯一入口为右上「打开诊断报告」，打开「诊断详情」弹窗（含「问题列表」与「报告全文」两个 tab：问题列表支持全部/错误/警告筛选、中文短标题、`host-key`「去确认」按钮与底部折叠自检提示，报告全文逐行着色换行，共用底部复制）。
- **测试连接改为握手级探测且不拦指纹确认**：`POST /test` 只完成 TCP + SSH 握手与主机密钥校验后断开，不发送密码、私钥或 agent 凭据，也不触碰连接池（ProxyJump 跳板仍需用已确认跳板的凭据认证）；未确认指纹只记为待确认而不 pin，卡片与转发行上的「待确认指纹」可点击弹出确认对话框；测试成功不代表凭据有效。
- **已存端口转发行内编辑与逐条自动开启**：带 `id` 调 `POST /forward/save` 原地更新，运行中的隧道先关后开、新配置失败时恢复旧配置（回滚也失败返回 409，未知 id 404）；每行独立 `autoStart`（`POST /forward/toggle` 传 `{ id, autoStart }`）只决定启动与断线重连是否拉起该条，旧全局 `forwards.settings.autoStart` 首次读取时一次性迁移后不再控制启动；`ssh_workspace_reverse_forward` 首次对某主机端口监听前须确认远端监听风险。
- **主机编辑器改横向宽表单与本机私钥浏览**：弹窗宽 840px 横向两列（≤680px 回退单列），认证方式改分段按钮，默认目录与连接开关收进「高级选项」折叠区；输入说明改为占位提示、开关说明收进 `?` 气泡；私钥路径支持通过只读 `GET /local-browse` 浏览本机目录回填；测试结果在底栏左侧内联显示（绿点可连通毫秒数 / 红点原因），表单改动后提示需重测。主机卡「最近使用」移到「开机自动连接」开关同一行。
- **文件树支持左键拖动文件或目录到其他目录**：拖到目录行调用 `POST /rename` 的可选 `toDir` 保留原名移动；越界、只读、目标已存在或跨主机由服务端拒绝并逐项汇总，已在目标目录中的项静默跳过；重命名仍只改名。
- **手写源码统一迁入 `src/` 并由统一构建产出 `lib/`**：宿主模块、浏览器 part 与编辑器引擎源码收进 `src/`，`npm run build` 生成并校验 `lib/`（浏览器 part 经 esbuild 压缩、CSS 模板串单独压缩，启动顺序由 `@source-order` 清单声明并校验）；`lib/` 仍为提交入库的发布产物，对外契约不变。
- **许可证更换为 MITNC-1.0（MIT + NO CLAUDE）**：在 MIT 条款基础上排除 Anthropic, PBC 及其关联方、代表其行事的人员与自动化系统，属 source-available 而非 OSI 开源许可；`package.json` 与两份 README 的许可证标识同步。
- **`allowLan` 主机候选的网卡地址列表缓存 30 秒**：TTL 内复用 `os.networkInterfaces()` 采样，过期或时钟回拨时刷新，Host 头校验行为与放行范围不变。

### 修复

- **远端 shell 的 `workdir` 落点与 Windows 拼写还原**：远端 `ssh://` 会话里传裸 POSIX 绝对 `workdir`（如 `/srv/other`、`/tmp`）归会话主机执行（本机直通前缀命中仍留本机），并还原 Windows 反斜杠拼写与宿主二次拼成的 `sessionCwd\ssh://…` / `pwsh` 盘符路径；盘符、UNC、相对路径与 `local:` 仍在本机执行。
- **写越界拒绝指引改为单次升权**：`workspace-write` 拒绝写越界时提示支持 `sandbox_permissions` 的工具以 `danger-full-access` 加 `justification` 单次审批重试（会话模式不变），目标仍须落在已挂载工作区根内。
- **标签保存不落盘或被误清空**：`POST /hosts/save` 与存储层统一标签规范化：编辑标签真正写入存储，请求未携带 `tags` 时保留已存值，显式数组去空白、去重并截到 7 个，非数组报 `STORE_INVALID`。
- **诊断 WARN 不再显示为红色**：诊断圆点固定为 `ok` 绿、`warn` 黄、`unknown` 灰（按服务端判定），`NOT PINNED` 行随 WARN 变黄并指引确认指纹，指纹不匹配仍为红色。
- **SFTP 错误分类以错误 `code` 为准**：`fsCodeOf` 先按 SFTP 状态码与 errno 字符串查表映射，消息文本正则仅作末级回退，非英文 locale 的 sshd 下不再把「不存在 / 权限不足」误归为 `FS_IO_ERROR`。
- **兼容 DSH 0.4.0-alpha.1 的 workspace domain v3 与执行宿主工具契约**：`workspaceEntityPath` 同时解析 v2 `entity.path` 与 v3 环境主目录，启动恢复、会话归属与挂载操作不再静默失效；11 个 `ssh_workspace_*` 工具声明 `host: 'independent'`，执行宿主会话下不再被 `HOST_UNSUPPORTED` 拒绝。
- **主机密钥与重连边界修正**：`POST /hosts/reconnect` 失败体恢复 `code` 与 `unpinned` / `mismatch` 字段以便面板弹出确认卡；过期指纹捕获结果按代际丢弃，信任决策与捕获异常记入诊断环；行菜单「挂载为工作区」在指纹未确认时给出确认指引。

### 测试

- **补首连确认、标签/保险箱与执行超时覆盖**：新增 `tests/core/shared-smoke.mjs` 及首连确认、标签规范化、`/vault` 迁移回滚、默认目录、本机私钥浏览、行内转发编辑与超时转后台的套件断言，扩展 `protocol`、`ssh-config`、`remote-fs`、`store-secrets` 边界与故障注入用例。
- **发布工作流补齐入口检查**：`release.yml` 发布前运行 `check:lib` 与 `check:client-map`，确保发布产物与源码一致。

## [0.4.7] - 2026-12-22

### 新增

- **本地会话的 SSH 工具按组开关**：11 个 `ssh_workspace_*` 工具分五组（基础入口 / 工作区管理 / 持久终端 / 文件传输 / 端口转发），本地会话默认五组全部关闭，五组可独立开启，保存到 `preferences.localToolGroups`；`ssh://` 会话始终全量，DSH ≥ 0.2.2 每次查询 / 每步实时生效，≤ 0.2.1 仅在创建本地 agent 时求值。设置区为一排开关，说明收进 `?` 提示。
- **SSH 引擎配置新增 `keepaliveCountMax`**：默认 3，可写入主机配置 `engine` 段覆盖；非数值、零或负值回落默认 3。

### 变更

- **`~/.ssh/config` 顶部全局段对全部主机生效**：`Host` 别名未命中精确块时继承顶部 `User` / `IdentityFile` / `ProxyJump` 等设置；身份仍只来自顶部段或精确 `Host` 块，`Host *` 不贡献身份；审计不再误报顶部受支持关键字。
- **逐文件变更捕获不再误读本机 `$DSH_HOME`**：等于、位于或覆盖本机 `$DSH_HOME` 的远端前缀永不学习（含父目录与真实路径拼写），`captureTargetOf()` 对 `$DSH_HOME` 内路径不作答；代价是该类工作区的裸路径捕获关闭，`ssh://` 拼写不受影响。
- **`allowLan` 未配置时跟随 webserver 绑定地址**：绑定非回环接口或通配地址即启用，回环 / 主机名 / 非法 / 读不到时保持仅回环；显式 `true` / `false` 仍优先，围栏不变。
- **列目录不再默认探测可写性**：`GET /ls` 默认返回 `writable: null`，仅在带 `withWritable=1`（或 `true` / `yes` / `on`）时判定；新建远程工作区对话框先渲染条目再补判定，未判定期间禁用创建并显示「正在确认写入权限…」。
- **精简注入模型的工具描述与两段能力说明**：11 个 SSH 工具定义约 13.9k → 9.1k 字符，保留权限边界、沙箱语义与触发词；`SSH_WORKSPACE_GUIDANCE` 与 `LOCAL_PASSTHROUGH_GUIDANCE` 合并冗余措辞，保留路径语法与错误码边界。

### 修复

- **私钥读取不再阻塞事件循环**：`connectConfig` 改为异步 `stat` + `readFile`，按路径、mtime、大小与 ctime 缓存，文件变更自动失效；私钥不存在时保留原错误文案，其它文件系统错误不再误报为不存在。
- **输出截断时补齐解码器尾部**：追加截断标记前先 `end()` 流式解码器，避免多字节字符尾部残片丢失。
- **浏览器轮询统一使用可停止的定时器**：`client.kernel.js` 新增 `pollUntil()`，上传分块进度与下载 / 取消轮询共用，完成或取消后清理 `setInterval`。
- **连接与通道失败不再永久挂起或复用死连接**：SFTP 打开默认 15 s 超时（`engine.sftpOpenTimeoutMs`），单次请求默认 30 s（`engine.sftpOperationTimeoutMs`），非法值或 0 回落默认且不可禁用；通道错误 / 关闭会把连接移出连接池，只读安全命令与 SFTP 读重放一次，写操作与已产生输出的命令返回 `outcome: 'unknown'`；`readJsonBody` 请求体中途断开立即收尾。
- **主机密钥不匹配可就地恢复**：拒绝时携带 `code: 'hostKeyMismatch'` 与两侧指纹（不含密钥材料），浏览器在目录列举 / 挂载、主机测试 / 保存、主机卡片测试失败处显示指纹对比卡；只有明确确认「忘记并重试」才清除该别名记录并重放原操作，取消或未确认不忘记也不信任新密钥。

### 测试

- **客户端构建反向验证**：新增 `scripts/reverse/reverse-verify-client-build.mjs`，删除主入口一个借用导出会让 `client-map --check-deps` 变红，改坏 chunk 注册壳会让 chunk 加载显式抛错；同步适配源码拆分后的测试切片。
- **新增 `connection-lifecycle-smoke` 与 `hostkey-recovery-smoke`**：覆盖 SFTP 打开 / 请求超时、通道错误与关闭、断线重放与写 `unknown`、请求体中途断开、主机密钥指纹对比与确认流程；`transport-smoke`、`ssh-config-smoke`、`routes-smoke`、`client-shape-smoke` 同步补齐本轮覆盖，`peers-smoke` 按 `includePrerelease` true / false 求值已验证版本。

### 文档

- **设计稿移出源码根**：`ui/` 下的改造计划、美化版 HTML 与 polish 记录移至 `docs/design/`，索引同步。
- **审查报告与任务清单同步**：`docs/FX/review-v0.4.6.md` 逐项标注处理状态；`docs/FX/implemented-notes.md` 记录已实施取舍与验证；`docs/FF/24-open-items.md` 新增候选功能一节；`docs/FX/README.md` 与 `docs/README.md` 索引同步；`docs/hosts.md`、`docs/features.md`、`docs/ui.md` 与两份 README 同步 `keepaliveCountMax`、顶部全局段与界面变更。

## [0.4.6] - 2026-12-19

### 新增

- **命令审计新增 `origin` 来源字段**：标明调用来源，面板加「来源」列，状态与诊断导出同步；旧记录缺失时只按显式通道补全，其余显示「未标注」，不猜测，不改磁盘格式。
- **上传同名文件支持逐个自定义改名**：冲突框选「改名」后可逐个填写目标名，先校验单段合法、批内不重名、目标目录不存在；留空或保持原名仍自动改名，探测失败仍兜底防覆盖，取消则整批不入队。

### 修复

- **靠近视口边缘时行菜单被裁掉**：改为挂载后按真实宽高定位，放不下时翻到指针上方或左侧，仍放不下夹回视口 8px 边距内；菜单过高时自身滚动。
- **远端拼写双折叠在所有解析入口一致**：解析、路由、工作区启停与身份比较都先折叠成最内层；畸形尾（非完整 `/ssh://` 尾）整串保持原样。
- **DSH 0.3.x 的 SSH 工具在未作用域视图中仍可见**：工具包含源在无 Agent scope 时照常列出，`restrict({ allow })`、子智能体过滤与重名检查仍能点名；传入 scope 后按会话 `cwd` 过滤。
- **DSH 0.2.0 / 0.2.1 的本地屏蔽不再打断 agent 创建**：`restrict({ deny })` 前先筛已注册工具名，失败只记警告；这两个版本只在创建时求值一次，中途切换本地与 `ssh://` 不增删工具（0.2.2+ 不受影响）。

### 变更

- **本地会话不再加载 SSH 提示词与 11 个专用工具（行为变更）**：减少初始上下文；远程会话保留原样，本地会话不能再调用这些工具，挂载远端需进 `ssh://` 会话或使用面板。
- **命令审计改为 append-only JSONL 分段并支持跨进程读取**：磁盘上限可配（默认 4 MiB，范围 256 KiB–64 MiB，每段为总预算 1/4），保留条数约束内存与磁盘；旧 `dsh-ssh-commands.json` 自动迁移删除，写入失败重试，坏行只告警。
- **HTML 预览不再提供「允许脚本」开关**：服务端 CSP 本就禁止脚本，删除无效按钮与文案，iframe 恒为严格沙箱（无 `allow-scripts`），响应仍带沙箱 CSP 与 `nosniff`。

### 测试

- **命令审计补充两进程并发与失败恢复用例**：新增 `command-log-multiprocess` 套件，覆盖并发写入、轮转裁剪、合并去重与锁释放；单进程套件覆盖预算、坏行、迁移与设置。
- **浏览器镜像的折叠规则有了执行用例**：`remote-mark-smoke` 执行 `unfoldRemoteSpelling` 与 Node 版逐条对比；反向变异脚本验证红绿；`/html` 路由补处理器断言。

### 文档

- **命令审计文档同步**：架构、主机存储与界面文档更新 JSONL 分段、可配置磁盘上限、跨进程合并读取与旧文档迁移。
- **HTML 预览说明修正**：修正架构文档中 `/download` 与 `/html` 共用响应策略判定的表述，以及 HTML 预览界面说明。

## [0.4.5] - 2026-12-17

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

- `README.md` / `README.en.md` 新增贡献者头像墙（`<!-- CONTRIBUTORS:START/END -->` 区块），由 `scripts/tools/update-contributors.mjs` 与 `.github/workflows/contributors.yml` 在 push 到 main 与每日定时从 GitHub API 同步，有变化才提交。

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
- **`scripts/check/lint.mjs` 多一道调用目标检查**：不装依赖、不导入被检查模块，裸检出与 CI 里同样能跑。

### 修复

- **下载在字节上限处不再留下暂存文件**：`createWriteStream` 的打开是异步的，清理曾跑在文件出现之前，现在先等流关闭再删。
- **首次创建密钥的竞态输家不再崩在 `ReferenceError` 上**：`wx` 撞车后的等待函数此前既没定义也没导入，而它只在两个进程真的同时启动时被走到。
- **`prefers-reduced-motion` 里的 `.sshwsp-docmode` 规则生效**：媒体查询不增加特异性，位置更靠后的基础规则此前一直胜出，那条规则一条声明都没落在页面上。
- **拖放输入框的兜底路径不再是空调用**：它调的名字在代码里不存在（真正的解析函数名不同且未导出），而 HMR 重挂载后正是这条兜底唯一会被走到的时刻。
- **工具说明不再指向已经不写的存储路径**：写明写入 `$DSH_HOME/dsh-ssh-workspace/dsh-ssh.json`，旧位置仍可读、首次写盘时迁过去。
- **远端文件预览不再把 `ssh://` 拼两遍**：预览与侧栏路径标签里被宿主拼两遍的拼写会先折叠成最内层；工具卡里的文件链接由读取缝折叠后打开。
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

- **面板与对话框按 `docs/design/` 原型重排**：主机卡三段定位、工作区行「标题 + 路径」、审计改成带列的表格（按 `/status` 的 `sessionIds` 推工作区）、对话框统一到 620 px 家族与关闭图标，浏览 / 新建 / 停用 / 传输队列对齐同一套发丝线与内边距，长说明收进 `?` 气泡。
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
- 裸检出 91 套件；`scripts/check/doc-numbers.mjs` 校验文档里的数字与源码一致。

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
