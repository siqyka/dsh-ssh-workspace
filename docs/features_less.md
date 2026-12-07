# 功能说明

插件把一台 SSH 主机上的目录变成 DSH 工作区：远端文件、搜索、命令、变更追踪、终端与界面走宿主
原有能力，再补上主机管理、端口转发与文件传输。共 11 个 `ssh_workspace_*` 工具、43 条 HTTP 路由、
一个「远程工作区」面板（主机 / 工作区 / 审计 / 设置 四个 tab）。

工作区路径写作 `ssh://<主机别名>/<远端绝对路径>`，可直接当会话工作区用。

## 一、功能与用法

### 工作区

| 功能 | 怎么用 |
| --- | --- |
| 挂载远端目录 | 面板「工作区」→「添加」→ 选主机 → 逐级浏览 → 命名 → 挂载；或工具 `ssh_workspace_mount`。挂载前验明确是目录 |
| 持久登记 | 默认登记（`register: true`），侧栏出现一行，重启后自动恢复挂载 |
| 停用（可逆） | `ssh_workspace_unmount` 默认 `detach`：工作区记录与会话分组都保留、行置灰。停用后该工作区内读写、列目录、监视、执行、终端、glob/grep/git、传输全部被拒，SSH 连接本身仍在 |
| 注销 | `ssh_workspace_unmount` 传 `mode: 'deregister'`：删记录并归档会话（不删文件，可放回） |
| 重新启用 | `ssh_workspace_enable`；要求远端目录仍在，否则得到明确报错 |
| 删除工作区 | 面板两步确认，两个勾选框分别决定是否删工作区记录、是否归档会话；都不勾时按钮禁用 |
| 会话归属补偿 | 每次激活自动认领上次启动漏挂的 `ssh://` 会话，不必重启两次才见到会话 |
| 主机缺失标记 | 主机被删后，其名下工作区行首显示红色感叹号 |

### 文件读写

| 功能 | 怎么用 |
| --- | --- |
| `read` / `write` / `edit` | 会话工作区是 `ssh://` 时自动经 SFTP 作用到远端，无开关 |
| 浏览器编辑 | 文件预览头部铅笔按钮，编辑器盖在预览正文上（不是弹窗）。远端与本地走同一组路由 |
| 编码 | 自动识别 UTF-8 / UTF-16（带 BOM）/ GB18030；GB18030 可读不可写回 |
| 换行符 | CRLF 文件保存后仍是 CRLF |
| 冲突处理 | 保存回 409 时默认「重新加载」，「覆盖」需二次确认；没有 `force` 参数 |
| 大文件 | 超过 2 MiB 转只读分页，每页 128 KiB，`nextOffset` 续读 |
| 保存令牌 | 回传 `version` 与 `revision` 双令牌，同秒同尺寸的改写也能发现 |
| 原子写入 | 暂存 + `rename` 发布；服务器无 `posix-rename@openssh.com` 时用 backup 兜底 |
| 自动刷新 | 远端有 `inotifywait` 时即时推送，否则轮询（2 s 起，空闲退避至 10 s） |
| 编辑器快捷键 | `Ctrl/Cmd+F` 查找（最多 1000 条）、多标签、脏标签带圆点、关闭前询问 |

### 本机路径直通

`ssh://` 会话里的绝对路径默认指向远端，直通把其中一部分留回本机。

| 功能 | 怎么用 |
| --- | --- |
| 前缀直通 | 默认 `$DSH_HOME/attachments`、`$DSH_HOME/plugins` 在 `ssh://` 会话里仍读本机 |
| `@` 引用 | 聊天框里 `@F:\x.txt`（盘符或 UNC）按本机读 |
| 显式 scheme | `local:/Volumes/SSD/a.md` 强制本机；前缀名可在面板改 |
| 未启用前缀 | 直接 `FS_PERMISSION_DENIED`，不静默转远端 |
| 存在性回退 | `localPassthroughFallback: true` 时，`@` 点名的 POSIX 路径远端确实不存在才试本机同名文件，只影响读 |
| 命中前缀的写入 | 仍受本机沙箱与可写根约束；前缀不会被加进 writableRoot |
| 边界 | 不走 `ctx.fs` 的入口读不到本机路径：`glob` / `grep`、dsh-ops 的 `inspect_local_file` / `read_files`、带 `ssh://` workdir 的子进程。读远端用 `ssh_workspace_exec`，读本机文件先 `ssh_workspace_transfer` 传到该主机 `/tmp` |

### 远端执行

| 功能 | 怎么用 |
| --- | --- |
| `bash` / `pwsh` 远端化 | workdir 落在 `ssh://` 时命令在远端以 POSIX shell 语义执行，后台、超时、中止照常 |
| `ssh_workspace_exec` | 不挂载也能跑（巡检、挂载根之外、装机脚本），支持 `run_in_background` 与 `timeoutMs` |
| `ssh_workspace_shell` | 持久远端 shell：`cd`、导出的变量、后台任务跨调用保留，可按 `session` 名字并存 |
| glob / grep | 调远端 ripgrep，返回真实远端路径；缺 `rg` 报退出码 127 并给安装提示 |
| 变更追踪 | 「变更」面板用远端 git 做回合快照与 diff；缺 git 降级为只列文件工具改动，不阻断会话 |
| 终端 | 接管 `spawnTerminal`，`ssh://` 时开 SSH PTY（默认 80×24，按 spec 调整） |
| shell 菜单 | 由远端主机 `command -v` 探测实际可用的 shell，本机会话原样交给原方法 |
| 命令审计 | 四条通道（`exec` / `background` / `shell` / 终端击键）进有界环，默认保留 200 条，面板「审计」tab 按时间倒序查看、可按工作区过滤、可改保留条数 |

`read-only` 会话的命令执行**直接拒绝**（远端命令以登录用户完整权限运行，本机沙箱围栏跨不过 SSH）。

### 传输与文件树

| 功能 | 怎么用 |
| --- | --- |
| `ssh_workspace_transfer` | 双向 SFTP；`recursive: true` 传目录，`exclude` 排除（两向同一份规则），`verify` 校验，返回 `mode` 说明走了哪条快路 |
| 单文件上限 | 1 GiB（工具与浏览器同一常量），超限答 413 |
| 快路 | `packed`（整树一条 tar 流）/ `incremental`（`find` 比对跳过相同文件）/ `per-file`，按宿主有没有可用 `tar` 自动降级 |
| 浏览器上传 | 文件树行右键菜单 → 上传；可多选、逐项入队、串行执行 |
| 浏览器下载 | 行菜单「下载」；目录走 `download-tree`，默认 zip（`?format=tar` 仍可用） |
| 保存位置 | 支持 `showSaveFilePicker` 时先选位置再请求，页面自己写盘并报磁盘接受的字节数 |
| 传输队列 | 面板头部图标：暂停 / 恢复 / 取消 / 失败重试；同主机并发 1、跨主机 2；冲突策略默认覆盖，入口处写明 |
| 从系统拖入 | 远端文件树直接接收系统文件拖入并上传，落点决定目标目录；文件夹不递归 |
| 多选 | `Ctrl/Cmd` 加选、`Shift` 连选（第一次 Shift 即播种锚点）；无复选框、无选择模式开关 |
| 行菜单 | 重命名（行内输入框，Enter 提交 / Esc 取消）、删除、下载到本机、新建文件 / 文件夹；最多 8 项 |
| 批量下载 | 目标超过一项时先确认，再选一个目标目录，整批入队 |

### 端口转发

| 功能 | 怎么用 |
| --- | --- |
| 正向映射 | `ssh_workspace_forward` 等价 `ssh -L`，返回可打开的 `http://localhost:<port>` |
| 反向映射 | `ssh_workspace_reverse_forward` 等价 `ssh -R`，让远端访问本机服务 |
| 监听 / 拨号地址 | 默认 `127.0.0.1`（仅本机）；`0.0.0.0` 暴露到局域网；`remoteHost` 可指向远端可达的其他主机 |
| 持久化 | 写进 `dsh-ssh.json` 的 `forwards` 分区，重启后仍在列表；`autoStart` 控制是否自动打开 |
| 去重 | 同一目标再次映射返回已有条目 |
| 端口预检 | `GET /forward/probe` 提前报 `EADDRINUSE` / `EACCES` |
| 断开 | 端口行「断开」与主机「断开连接」同一个 `closeAlias()`：映射保留、意图置 false、不记失败 |

远端 dev server 可能要放行 `localhost`（Vite `server.allowedHosts`、Next `allowedDevOrigins`、
OAuth redirect URI）。

### 断线重连

| 功能 | 怎么用 |
| --- | --- |
| 自动重连 | 意外断开后 1 s 起指数退避、60 s 封顶、默认不限次数，不需要用户先操作 |
| 只在有人用时重试 | 有已挂载工作区 / `holds > 0` / 启用中的转发才拨号 |
| 手动断开是终态 | 按钮说了断就真的不再拨号 |
| 不可恢复错误 | 未知别名、读不到私钥、主机密钥不匹配标 `fatal`，立即停 |
| 立即重试 | `POST /hosts/reconnect` 跳过等待，失败返回真实错误 |
| 恢复保存的转发 | 只由后台重连触发，重开该主机 `enabled` 的映射 |
| 关闭 | `engine.reconnect: false` 退回「只在操作时重连一次」 |
| 状态 | 主机卡片显示「重连中（第 N 次，M 秒后）」；`ssh_workspace_status` 的 `reconnecting` 同字段 |

### 远端 Skills

远端仓库的 `.dsh/skills` 与 `.agents/skills` 可像本地一样被发现和加载，**默认关闭**，按主机白名单开启。

| 功能 | 怎么用 |
| --- | --- |
| 开启 | 配置 `remoteSkills.enabled: true` 并在 `remoteSkills.hosts` 里点名别名（通配写法被拒） |
| 布局 | 一层深：`<root>/<名字>/SKILL.md` 或 `<root>/<名字>.md`，不递归、不跟随目录符号链接 |
| 生效范围 | 只在该会话 `cwd` 落在某台已挂载远端根内时生效，否则零 SSH 操作答空 |
| 上限 | 每根 200 条目、每主机 32 个技能、单个文件 64 KiB、整趟 5 秒；超限整份跳过 |
| 缓存 | 每个「别名 + cwd」缓存 5 分钟，挂载 / 停用 / 销毁时清空 |
| 诊断 | 只记「从哪个别名发现几个、跳过几个」，不记正文与描述 |

### 面板与界面

| 功能 | 怎么用 |
| --- | --- |
| 「远程工作区」面板 | 侧栏注册，一页四个 tab：主机 / 工作区 / 审计 / 设置，只有选中的 pane 渲染 |
| 主机增删改 | 写回 `dsh-ssh.json`（原子写入、保留不认识的字段），改动立即生效并丢弃旧连接 |
| 测试连接 | 实连一次然后释放，结果以 7 s toast 呈现并附往返毫秒 |
| 顶部提示 | 错误就地给「详情 / 复制 / 重试」，重试只对可安全重放的动作渲染 |
| 添加工作区 | 目录对话框逐级浏览，单击选中、双击进入，末尾「挂载此目录」；表单固定在顶部 |
| 列表滚动 | 主机、转发、已挂载、已停用四个列表超过 5 条即滚动 |
| 一键列目录 | 一次远端 `ls -1ap` 取目录名与可写性（不走逐条目 `lstat`），形状不符回退 SFTP |
| 折叠单链目录 | 「每层只有一个子目录」的一段折成一行（`src/app/feature`），最多 16 层，软链不折叠 |
| 远端标记 | 侧栏行、工作区选择器、会话页工作区按钮显示远端图标；同名不误标 |
| 停用置灰 | `/status` 下发会话归属，停用工作区的会话行一并置灰（只置灰、不拦点击） |
| `@` 远程引用 | 补全候选来自远端目录（递归索引 + 模糊排名），插入 `@相对路径` |
| 拖拽 / 右键进任务 | 文件或文件夹拖到输入框插入引用 chip，或右键「添加到任务」 |
| 文件查看位置 | 「设置」→「文件查看」二选一：默认「右侧文件树」；选「会话中查看」则单击文件在会话顶部标签条开同名标签 |
| 会话中查看的细节 | 标签排在宿主既有视图之后，撞名补父目录尾巴；标签属于打开它的会话；可切「预览 / 源码」；`md` / `README` / `CHANGELOG` 默认排版预览 |

### 主机与安全

| 功能 | 怎么用 |
| --- | --- |
| 主机电源开关 | 卡片左侧 switch。关＝立刻拆掉该主机的一切（准入、在途命令与通道、池化连接、持久 shell、正反向转发、变更监视、远端终端），确认框按实时计数列出各项 |
| 主机来源 | `dsh-ssh.json` 优先，缺失回退 `~/.ssh/config` 的具体 `Host` 块；后者只读，同名时以存储为准且编辑 / 删除都拒绝 |
| 认证 | `key`（含 `keyPath` 与口令）/ `password` / `agent`（含 `agentPath`） |
| 表单内测试 | 保存前真拨一次，连上即断，不写存储、不池化、不启动重连 |
| 凭据加密 | 密码与私钥口令存 `secrets` 段，AES-256-GCM，密钥文件仅本用户可读，从不回传浏览器 |
| 主机密钥 | TOFU：首连记 SHA256 指纹，变更即拒绝连接；重装后在面板「忘记主机密钥」重新信任 |
| 文件权限 | 存储 0600、目录 0700 |
| 路由加固 | 仅回环来源 + `Host` 头必须是本端口回环拼写 + 写操作要求 JSON `Content-Type` |
| 连接复用 | 每别名一条长连接，空闲 30 分钟回收、有操作在飞不回收；握手超时 15 s、keepalive 15 s |
| 能力探测 | 挂载时一次往返探 `rg` / `git` / `inotifywait`，只把已知缺失报成提示 |

## 二、不做的

边界是决定，不是待办。

| 不做 | 替代 / 原因 |
| --- | --- |
| 远端 `AGENTS.md` | 技能按需加载，`AGENTS.md` 是常驻指令段，等于长期打开提示词注入面 |
| 自动安装 / 更新远端技能 | 只发现不写远端，「只读发现」不该变成「能改远端仓库」 |
| 跨主机技能聚合 | 一次只用当前会话那台主机，聚合会让 A 的技能在 B 上生效 |
| 给远端技能提权 | 技能是文本不是能力，不能改会话 mode、不能绕写围栏 |
| `ProxyCommand` | 它是任意本地命令执行，读配置不能等于执行程序（`ProxyJump` 支持，最多 8 跳） |
| `file:` / `sftp` 当前缀名 | 同一串拼写会在两台机器之间改变含义；保留名表冻结、无逃生门 |
| 整 `$DSH_HOME` 直通 | 会暴露 `dsh-ssh.json`、`dsh-ssh.key` 与会话库，配置被拒 |
| 用文本过滤代替沙箱围栏 | `sh -c 'rm -rf ~'`、`find -delete` 读起来都像纯文本；只有「拒绝」能让模式说真话 |
| 在远端套用本机沙箱 | 内核边界跨不过 SSH，所以 `read-only` 会话整条拒绝命令执行 |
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

**配置项**（`engine` 下各项均可选，非法值回落默认）：

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | 总开关；`false` 时插件完全不安装 |
| `announceToAgent` | `false` | 是否向每个 agent 注入能力说明 |
| `localPassthrough` | `['$DSH_HOME/attachments', '$DSH_HOME/plugins']` | 保留本机语义的前缀；`false` / `[]` 关闭 |
| `localPassthroughScheme` | `local` | 显式点名本机的 scheme，≥ 3 字符，同时只能配一个 |
| `localPassthroughFallback` | `false` | `@` 点名的路径远端不存在时是否回退本机，只影响读 |
| `engine.idleTimeoutMs` | `1800000` | 空闲回收阈值 |
| `engine.connectTimeoutMs` | `15000` | 单次握手超时 |
| `engine.keepaliveIntervalMs` | `15000` | keepalive 间隔 |
| `engine.sweepIntervalMs` | `60000` | 空闲扫描周期 |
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
| `remoteSkills.hosts.<别名>.maxBytes` | `65536` | 单个 `SKILL.md` 上限 |
| `remoteSkills.hosts.<别名>.timeoutMs` | `5000` | 单趟预算 |

面板里另有 `forwards.autoStart`，写在存储里而非插件配置。

### 写入围栏

远端写入与命令都要过三道门，拒绝码不同。

| 围栏 | 问的是 | 拒绝码 |
| --- | --- | --- |
| 沙箱模式 | 这个会话允许写吗 | `FS_SANDBOX_DENIED` |
| 挂载根 | 这个目录被服务吗 | `FS_OUTSIDE_WORKSPACE` |
| 工作区停用 | 用户关了吗 | `FS_PERMISSION_DENIED` |

`workspace-write` 只允许会话自己的工作区与**该主机的 `/tmp`**（与本地一致，供构建写暂存）；
兄弟目录、另一台主机的已挂载根都拒绝。模式读不懂时按最严格处理。六条改远端的路（`write` /
`edit`、`ssh_workspace_transfer`、`ssh_workspace_exec`、`ssh_workspace_shell`、workdir 为
`ssh://` 的 `bash` / `pwsh`、`terminal_*`）读同一个模式、共用同一份判定；命令面只有
`workspace-write` 与 `danger-full-access` 放行，且**不会**被收窄到会话工作区。浏览器面板的
上传 / 下载是用户自己的动作，不受会话模式约束。

## 相关

- [architecture_less.md](./architecture_less.md) — 这些功能是怎么实现的
- [tools.md](./tools.md) — 十一个工具的参数与返回
- [ui.md](./ui.md) — 界面上的出入口与交互
- [hosts.md](./hosts.md) — 主机配置与认证
- [troubleshooting.md](./troubleshooting.md) — 出问题时怎么查
- [development_less.md](./development_less.md) — 规模数字与开发流程
