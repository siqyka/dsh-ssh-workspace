# 主机配置与认证

主机列表有两个来源：插件自己可编辑的存储文件（优先），以及只读的 `~/.ssh/config`（回退）。
下面依次是：两个来源如何合并、文件里存了什么、凭据如何加密、主机密钥如何信任，以及面板上每个开关背后实际发生了什么。

## 一、两个来源与优先级

| 来源 | 位置 | 可编辑 |
| --- | --- | --- |
| 主机存储（优先） | `$DSH_HOME/dsh-ssh-workspace/dsh-ssh.json` | 是（面板增删改） |
| OpenSSH 配置（回退） | `~/.ssh/config` | 否，只读 |

`$DSH_HOME` 取环境变量，缺省 `~/.dsh`。

**别名同时出现在两处时，存储胜出，但那条记录不再可编辑、不可删除。** 列表给该行打 `configAlias: true`，
面板据此不渲染「编辑 / 删除」。两条写路由都会拒绝：`POST /hosts/save` 与 `POST /hosts/delete` 对同名
`Host` 块一律回 **409**，保存的检查对**新建和编辑都生效**。理由是两种改法都会骗人——删掉存储记录只是露出
原来的 `Host` 块（主机「自己回来」），改它会遮蔽那个块，让本机其它 ssh 客户端解析到的东西悄悄变样。
唯一的出路是把记录改名到一个空闲别名（保存放行），或者去改 `~/.ssh/config`。

存储文件读不出来时降级为「零条存储主机」，`~/.ssh/config` 的主机照常列出；但这不等于「没有主机」：
`GET /hosts` 会在 `storeError` 里带上原因，`/hosts` 的每一行跳过项也会在 `skipped` 里带 `reason`。

## 二、存储文件

`dsh-ssh.json` 是 DSH 的 SSH 工具链共用的主机列表格式，插件只是其中一个写者，因此**不认识的顶层段与不认识的条目字段一律保留**。
写入是「同目录暂存文件 + rename」的原子替换（暂存名随机，`mode` 默认 `0600`），目录 `0700`；
整段读-改-写跑在 `${path}.lock` 的跨进程锁里，锁**失败即拒绝**（fail closed），陈旧锁**不自动接管**——
需要人工确认没有活着的写者后自行删除。

| 位置 | 说明 |
| --- | --- |
| 存储 | `$DSH_HOME/dsh-ssh-workspace/dsh-ssh.json` |
| 旧存储 | `$DSH_HOME/dsh-ssh.json`，仍可读；首次写盘落到新路径 |
| 密钥 | `$DSH_HOME/dsh-ssh-workspace/dsh-ssh.key`（`0600`） |
| 旧密钥 | `$DSH_HOME/dsh-ssh.key`，仍被读来解旧密文 |

迁移是纯读取侧的：老安装不改任何东西也能用，第一次保存把文档写到新路径，旧位置从此不再被写。
不需要手工搬文件，也不会丢主机。

### 顶层段

| 段 | 内容 |
| --- | --- |
| `version` | 缺省 1，写入时补上 |
| `hosts` | 主机条目数组 |
| `secrets` | 按别名的加密凭据（见第四节） |
| `knownHosts` | 按别名的主机密钥记录（见第五节） |
| `pendingHostKeys` | 按别名的**待确认**主机指纹：首次握手见到、尚未经用户确认的记录（`{host, port, keyType, fingerprint, at}`），供面板展示与重启后恢复；确认、忘记密钥、删除、改名或改地址都会清掉（见第五节） |
| `autoConnect` | 「开机自动连接」的别名数组（见第六节） |
| `disabledAliases` | 被电源开关停用的 `~/.ssh/config` 主机别名 |
| `recent` | 别名 → 最近使用时间戳，最多 100 条 |
| `forwards` | 已存端口映射与其开关意图 |
| `workspaces` | 被卸载（detach）的远端工作区路径 |
| `preferences` | 文件在哪打开、是否隐藏输入框、编辑器字号 |
| `passthrough` | 本机路径直通的两个设置 |
| `audit` | 命令审计的保留条数（同时约束磁盘总行数）与磁盘上限字节数（`diskBytes`） |

### 条目字段

| 字段 | 含义 |
| --- | --- |
| `alias` | 别名，`ssh://<别名>/…` 与工具参数都用它 |
| `host` / `port` / `user` | 连接目标，端口缺省 22 |
| `auth` | 认证方式与**非机密**输入，见第四节 |
| `description` / `tags` | 备注（最多 70 个 Unicode 字符，编辑框与存储层同步限制）与标签（最多 7 个，去重后超出部分只保留前 7 个）；`tags` 支持中英文逗号 `,` / `，` 分隔，规范化去空白、去重，空数组清空，请求未携带 `tags` 则保留原值。面板「主机」页搜索框与 `ssh_workspace_hosts` 的 `query`、`GET /hosts?query=` 都会匹配别名、地址、用户、备注和标签，支持空格或逗号分隔多个词（全部命中才列出） |
| `agentForward` | 布尔，逐通道转发本机 ssh-agent |
| `compress` | 布尔，传输压缩 |
| `proxyJump` | 跳板机链，规范化为字符串数组（`[]` 表示直连；旧的手写字符串仍可读，面板保存时写回数组） |
| `defaultDir` | 可选的远端默认目录；新建远程工作区时优先打开，只接受以 `/` 开头的绝对 POSIX 路径 |
| `enabled` | 布尔，**opt-out**：缺省为开，只有显式 `false` 才是「停用」 |
| `createdAt` / `updatedAt` | 时间戳 |

`agentForward` / `compress` 是**可选布尔**：缺省等于 ssh2 默认，所以老版本写的条目与新版本字节级兼容；
面板里勾掉即**删除该键**，不会残留 `false`。`enabled` 同理：重新启用时删键而不是写 `true`。

`proxyJump` 可在主机编辑器「高级选项」的「跳板机链」里有序编辑：每行从已有别名下拉选择，或手输
`[user@]host[:port]` token，支持添加、删除、上移、下移，并显示链路预览；保存与测试共用该数组，
`POST /hosts/save` 只接受字符串数组（`[]` 清空，`['none']` 等价清空，未携带保留已存链，非数组报 400），
创建与更新共用 `parseJumpChain` / `checkJumpChain` 校验与 8 跳上限，存储层写入前再验一次。
未登记的自定义跳点只用 SSH Agent 认证直连（需显式用户 `user@host` 或 `user@host:port`，端口省略默认 22；未写明用户明确报错）；
需要密码或指定密钥的跳点须先建主机条目。`GET /hosts` 的 `jumpDescription` 只回传链路描述字符串，
从不回传凭据。

每一跳的握手与隧道开通（`direct-tcpip`）都受 `engine.connectTimeoutMs`（默认 15 秒）约束：隧道开通期间
跳板断开、发起方取消或等待超时都会立即让本次 `acquire` 失败退出，清掉在途标记并关闭已建立的跳板会话
（目标握手失败时同样关闭，不留下孤儿跳板连接）。因此跳板失败后主机卡会落到「连接失败」或后台重连状态，
不会一直停在「连接中」；手动「立即重连」在途期间按后台重连展示，失败后立即刷新状态。

`defaultDir` 是可选字符串：保存前 trim，空串删除该键；非空必须是以 `/` 开头、且不含控制字符的远端绝对路径，否则保存返回 400（`STORE_INVALID`）。编辑时未携带该字段不会清除已存值；`GET /hosts` 的存储行回传 `defaultDir`，供主机编辑器与新建远程工作区对话框预填。来自 `~/.ssh/config` 的主机没有这个字段，面板也不提供编辑。默认目录在保存后仍可能不可读：新建对话框遇到列目录失败会回退登录目录并提示。

### 校验与错误码

别名必须非空、≤64 字符、不以 `-` 开头，且不含空白、`/`、`\`、引号与 `*?`；
`host` / `user` 必填；`port` 必须是 1–65535 的整数；`auth.kind` 只能是 `key` / `password` / `agent`；`defaultDir` 非 `undefined` 时必须是以 `/` 开头且不含控制字符的远端绝对路径（否则返回 `STORE_INVALID`）；`proxyJump` 须为字符串数组，逐项 trim、去空后按 `parseJumpChain` / `checkJumpChain` 校验（超过 8 跳、自引用、重复跳点、`none` 混入、非法端口均拒绝并指出具体跳点或原因，返回 `STORE_INVALID`）。

| 错误码 | HTTP | 含义 |
| --- | --- | --- |
| `STORE_INVALID` | 400 | 请求表达不了（别名非法、缺字段、缺密码、别名不存在） |
| `STORE_CONFLICT` | 409 | 与已存内容冲突（别名已被占用） |
| `STORE_UNREADABLE` | 500 | 文档本身不可用（JSON 坏了、密文解不开、锁被占） |

文档损坏时报错会点名文件与修法，而不是静默重建：
`host store file <path> is not valid JSON; fix or remove it before editing hosts here`。

写入 API 有两种：`save(entries)` 用调用方在锁外读到的列表整体替换，**会覆盖并发的另一进程的写入**；
`mutateHosts(transform)` 在锁内拿快照再改，是「只改我自己那条」的正确入口。

## 三、`~/.ssh/config` 回退

目标不是完整解析器，而是「够用的回退」。规则按 OpenSSH 的 first-wins：同名关键字以最先出现的为准。

| 读什么 | 从哪个块读 |
| --- | --- |
| 身份：`HostName` `Port` `User` `IdentityFile` `Password` `IdentityAgent` `ForwardAgent` `Compression` | 从**顶部全局段**（首个 `Host` / `Match` 之前）或**精确的 `Host <别名>` 块** |
| 传输：`ProxyJump` `ProxyCommand` | 从**所有匹配的块**，含通配符 |

顶部全局段按 OpenSSH 语义对所有主机生效；通配符 `Host *` 块仍不改写某个主机的身份，
否则「从 `Host *` 连成别人的账号」会静默发生，所以身份只认顶部全局段与字面块；
但跳板机正常就写在 `Host *` 里，只认字面块会把「经堡垒机」降级成「直连」——同一种静默降级，只是往外一层。

- `Include` **被跟随**：被包含文件的内容在指令位置**原样拼接**，而不是追加到末尾——追加会把 first-wins 的胜负反过来。
  相对路径按 `~/.ssh` 解析，支持段内 `*` / `?` / `[...]`（`**` 当字面量，匹配不到而不是静默加深），深度上限 8。
  环（包含自己的祖先）、被两次拼接（同一文件经不同路径或符号链接到达）、缺失、glob 无匹配、不可读，都记为**问题**并继续；
  唯独**顶层的配置文件**读不了是真错误，会抛给调用方——把它降级成空文本，正是「配置读不出来」变成「你没有主机」的那条路。
- `Match` **被求值**：`host` / `originalhost` / `all` 可由别名判定；`exec` 明确**拒绝**（它会执行本地命令，
  而配置文件可能来自仓库）；`user` / `localuser` / `address` / `localaddress` / `port` / `final` 需要活连接，判定为「不选中任何人」；
  未知条件同样不选中任何人。这个默认是整个安全性的来源：一个判不出的合取永不为真。
- **通配符 `Host` 块不贡献身份**，只参与代理扫描。

`Match` 块会**结束**上一个 `Host` 块。早先的实现只在 `Host` 行重置，于是 `Host web` 之后的 `Match host db`
把 `User` / `Port` / `IdentityFile` 当成了 `web` 的——主机名对，凭据来自另一台机器。

缺省值：`host` 取别名本身，`user` 依次取 `$USER` / `$USERNAME` / `root`，`port` 取 22。
认证优先级：`IdentityFile`（`%d` 展开为家目录）→ `Password` → `IdentityAgent`（值不是 `none` 时）→ 默认 agent。
`ForwardAgent` / `Compression` 只有显式 `yes` 才算开。

别名两处都没有时的错误是
`unknown SSH host "x": no entry in the host store and no matching Host block in <path>`。

**配置改动的检测**用文件**内容的 sha256**（缺文件时是 `'absent'`），不是 mtime + size：
同一时间刻度内的等长改写，stat 看不出来。池化连接记录着连上时的戳记，戳记变了下一次取用就会重连，
所以你在编辑器里把 `Port 22` 改成 `2222` 之后不必重启。

配置里插件不采纳的设置会**逐主机**报告（`unsupported`），判定分三种：`lost`（支持但只在字面块生效，
例如 `Host *` 里写的 `IdentityFile`）、`refused`（`ProxyCommand`，整台主机被拒）、`ignored`（与本插件无关）。

### OpenSSH 配置支持子集与差异分类

`tests/hosts/ssh-config-golden-smoke.mjs` 是黄金对比套件：用本机 `ssh -G -F <fixture> <别名>` 的输出作黄金期望，
在下面声明支持的字段上与插件 `HostStore.resolve` 的展开结果做归一化比较（fixture 全部落在临时目录，
不读也不依赖用户真实的 `~/.ssh/config`；本机缺 `ssh` 时整个套件按 SKIP 处理）。**`ssh -G` 只出现在这个测试
套件里，不进入任何生产代码路径。** 在声明支持的字段上，对比未发现语义差异（本机实测
OpenSSH_for_Windows_9.5p2）；全部差异属于下面两类。

支持字段与规范化口径：

| 字段 | 读取范围 | 与 `ssh -G` 的对齐与规范化说明 |
| --- | --- | --- |
| `HostName` / `Port` / `User` | 顶部全局段或精确 `Host <别名>` 块，first-wins | 一致（first-obtained）；`user` 缺省依次 `$USER` / `$USERNAME` / `root`，`port` 缺省 22 |
| `IdentityFile` | 同上 | OpenSSH 对多值选项是累加列表，插件按单凭据语义取第一个可用项（多份 `IdentityFile` 只会得到更少的候选密钥，不会得到错误的）；`~` 与 `%d` 在插件侧展开为本机家目录（`ssh -G` 原样保留、连接时才展开，对比时按展开后归一） |
| `ForwardAgent` / `Compression` | 同上 | 只有显式 `yes` 算开，未设置返回「未设置」而不是 `false`，与 ssh 默认一致 |
| `ProxyJump` | 所有匹配的块（含 `Host *` 与 `Match` 求值结果），first-wins | `ssh -G` 输出原样字符串；插件解析为跳链，支持 `[::1]:22` 方括号 IPv6、`user@host:port`、`none`（任意大小写、必须是整值）强制直连 |
| `Include` | 按指令位置原样拼接 | 相对路径按 `~/.ssh` 解析、段内 `*` / `?` / `[...]`、深度上限 8，均与 OpenSSH 一致 |
| `Match host / originalhost / all` | 求值后与 `Host` 块同权参与 first-wins | 否定（`!`）与逗号多条件支持，与 OpenSSH 一致 |

有意差异（intentional，不是缺陷，黄金套件按插件行为断言）：

| 项 | 插件行为 | OpenSSH 行为与理由 |
| --- | --- | --- |
| 通配符 `Host` 块 / `Match` 块贡献身份 | 不采纳，`unsupported` 报 `lost` | OpenSSH 会采纳；本插件禁止「从 `Host *` 连成别人的账号」「凭据来自另一台机器」的静默降级 |
| `ProxyCommand` | 整台主机拒绝（`refused`） | OpenSSH 执行本地命令；配置文件是数据，不能变成「读配置 = 执行程序」 |
| `Match exec` | 该条件拒绝（`refused`） | 同上：判定这个条件本身就要执行本地命令 |
| 自引用 / 重复跳链、超过 8 跳 | 解析期拒绝并指出具体跳点 | OpenSSH 会原样打印自引用链；插件 fail-fast，配置错误不该留到连接期 |
| `Include` 环 / 重复拼接 / 缺失 / glob 无匹配 | 记为问题并继续读其余配置 | OpenSSH 对环整份拒绝（`Too many recursive configuration includes`）；插件选择报告 + 降级，一份坏配置不该让全部主机消失 |
| `ProxyJump` 逗号带空格（`a, b`） | 接受 | OpenSSH 报 `Invalid ProxyJump`；插件更宽容，不算放宽安全语义 |

暂缓项（deferred，触发条件出现时再评估）：

| 项 | 现状 | 触发条件 |
| --- | --- | --- |
| `Match user / localuser / address / localaddress / port / final` | 判定为「不选中任何人」（需要活连接信息才能判定） | 出现按登录用户 / 来源地址分流配置的真实使用需求 |

## 四、认证与凭据

`auth` 只记录**方式**与非机密输入：

| kind | 条目里存什么 | 机密存哪 |
| --- | --- | --- |
| `key` | `keyPath` | 私钥口令（`passphrase`，可选） |
| `password` | 仅 `{ kind: "password" }` | 密码（必填） |
| `agent` | 可选的 `agentPath` | 无 |

密码与私钥口令加密后存在 **`secrets` 段**，按别名组织：`{ "<别名>": { "password": "enc:v1:…", "passphrase": "enc:v1:…" } }`。
算法 AES-256-GCM，密钥是密钥文件里的 32 字节随机值（`enc:v1:<base64(iv|tag|ciphertext)>`，IV 12 字节、tag 16 字节）。
密钥文件首次保存凭据时用 `wx` 独占创建，并发创建中落败的进程会在有限次重试内等到完整内容。

为什么密文不写进 `auth.password`：这是共享格式，DSH 其它 SSH 工具会把 `auth.password` 当明文密码直接用。
它们读不到本插件保存的密码，但同一主机仍可用密钥 / agent / `~/.ssh/config` 连接。

- 没有 `enc:v1:` 前缀的值**原样透传**，所以老版本的明文凭据仍能用；启动时 `encryptStoredSecrets()` 把它们
  搬进 `secrets` 段并加密回写，没有明文就**不写文件**（不惊动 mtime）。
- 密钥文件丢了或被换掉，已有密文解不开，连接会明确报
  `cannot read the stored secret for host "x": …`（`STORE_UNREADABLE`）；在面板重新保存该主机即可恢复。
- **主密钥可迁入系统保险箱**：默认仍是上面的文件模式；面板「设置 → 凭据保险箱」或 `POST /api/dsh-ssh-workspace/vault`（`{ action: 'enable' | 'disable' }`）可在文件锁内把主密钥迁到 Windows DPAPI / macOS Keychain（`security`，服务名 `dsh-ssh-workspace`、账户 `master-key`）/ Linux libsecret（`secret-tool`），成功后删除 `dsh-ssh.key`。迁移只搬 32 字节主密钥，`enc:v1:` 密文原封不动；`GET` 同一路由与 `/status.vault` 返回 `{ mode, backend, available, reason? }`，不含密钥或密文。
- **密文从不回传浏览器**：编辑时密码 / 口令框永远为空，**留空表示保持原值**。
  这也是「测试」按钮需要 `originalAlias` 的原因——编辑模式下的空密码框不等于没有密码。
- 切换认证方式（key ↔ password ↔ agent）带不过旧凭据：切到 password 必须有新密码（`a password is required for password auth`），
  切到 key 必须有 `keyPath`（`switching to key auth requires a key path`）。
- `~/.ssh/config` 的 `Password` 关键字是只读回退，永不被改写。

每行带 `keyReady`：key 认证且 `keyPath` 在本机不存在时为 `false`，面板显示「密钥缺失」而不是「就绪」。
数据里还带 `keyPath` / `agentPath` 供编辑器预填，只有机密从不出现。

### 主密钥位置与系统保险箱（vault）

默认主密钥在密钥文件 `dsh-ssh.key` 里（`dsh-ssh.json` 顶层段 `vault.mode = 'file'`）。「设置」tab 的「凭据保险箱」卡
支持把**主密钥本身**迁入当前操作系统的保险箱（Windows DPAPI / macOS Keychain / Linux libsecret，按平台后端能力检测），
而不是在 `dsh-ssh.json` 里存第二份密文；凭据密文格式（`enc:v1:…`）不变。卡片标题下直接平铺主密钥信息（无内层外框与迁移小注）：文件模式显示 `dsh-ssh.key` 文件名胶囊与「仅当前系统用户可读」说明，OS 模式显示「存于 <当前系统保险箱名>」与本地钥匙文件已删除说明。

- `GET /api/dsh-ssh-workspace/vault` 返回 `{ mode, backend, available, reason }` 等状态，**从不返回密钥本体**。
- `POST /api/dsh-ssh-workspace/vault`（`{ action: 'enable' | 'disable' }`）在文件锁内迁移主密钥，失败时保持原模式与数据可读：
  - **启用（`enable`）**：校验系统保险箱可用 → 写入主密钥 → 读回并逐字节比对 → 记录 `vault.mode = 'os'` → 删除 `dsh-ssh.key`。任一步失败都回退/保持文件模式，钥匙文件不被删。
  - **停用（`disable`）**：从系统保险箱取出主密钥 → 原子写回 `0600` 钥匙文件并校验读回 → 删除系统保险箱条目 → 记录 `vault.mode = 'file'`。保险箱删除失败时保留 OS 模式并报错，不谎报迁移成功。
  - 系统保险箱不可用时返回 `VAULT_UNAVAILABLE`，读不到或写不一致报 `VAULT_ERROR` / `VAULT_UNAVAILABLE`；OS 模式下读不到主密钥时接口报错而**不清空已存凭据**。

## 五、主机密钥校验（首次信任需人工确认）

每次连接都用 ssh2 的 `hostVerifier` 校验服务器出示的主机密钥，等价于 ssh 的 known_hosts：

| 情形 | 行为 |
| --- | --- |
| 首次连接（无记录） | **拒绝连接**，不写入 `knownHosts`，但把出示的指纹记为待确认（`pendingHostKeys` + 内存 `unpinnedHostKeys`，重启后恢复）；错误带 `code: 'hostKeyUnpinned'` 与出示的 `presented: { keyType, fingerprint(SHA256) }`，诊断环各留一条 |
| 用户确认后 | 面板把用户核对过的指纹经 `POST /hosts/trust-key` 写入 `knownHosts[别名]`（`{host, port, keyType, fingerprint, recordedAt}`），丢弃池化连接并重放刚才的操作；只接受该别名当前待确认的那一个指纹（不存在待确认记录返回 `409 HOST_KEY_NOT_PENDING`，与记录不一致返回 `409 HOST_KEY_PENDING_MISMATCH`，均记 `host-key` 诊断）；`keyType` 允许证书与 FIDO 算法名（如 `ssh-ed25519-cert-v01@openssh.com`、`sk-ssh-ed25519@openssh.com`）；pin 的只是**用户看到的那个指纹**，之后每次握手仍比对该指纹，不一致走下一行 |
| 指纹一致 | 放行 |
| 指纹不一致 | **拒绝连接**，消息同时给出已记录与本次出示的指纹（含记录时间）和下一步怎么办；标记为 fatal，**不武装后台重连** |
| 已记录但读不出来 | **拒绝**——读不出来不等于没记录，重跑 TOFU 等于把信任丢掉 |

记录按**别名**归属，存储主机与 `~/.ssh/config` 主机一视同仁。首次连接不再静默信任：
确认前不写入 `knownHosts`、不发送已保存的密码；只有用户在面板里核对指纹并明确确认后才 pin。
待确认的指纹只是「出示过什么」的展示记录，不代表信任：它不会放行连接，也不影响之后的握手比对。

**待确认指纹的来源与展示**：

- **保存主机**（`POST /hosts/save`）：保存成功后插件对该主机做一次只到握手为止的拨号——`hostVerifier` 记下出示的指纹后立刻拒绝，不发送任何凭据、不认证、不池化；得到的指纹写入 `pendingHostKeys` 与 `unpinnedHostKeys`。响应最多等这次捕获 1 秒：期间完成则带 `hostKey: { state: 'pending', keyType, fingerprint }`，否则先返回、捕获在后台继续，完成后再写入待确认（下一次状态刷新可见）。保存前已有已记录密钥的主机不拨号（响应不带 `hostKey`）。主机不可达、握手失败或指纹与记录不一致不阻止保存，只是不产生待确认指纹，原因记入诊断环（`host-key` / `degraded`）；捕获完成前该别名已被确认、忘记、删除或改地址时，过期结果按代际丢弃。
- **后续的实际连接**（浏览、挂载、测试之外的连接路径）见到未记录密钥时同样会拒绝并记下待确认指纹，与保存路径一致。
- 面板主机卡片与端口转发行据此显示「待确认指纹」（可点击，打开 `HostKeyTrustDialog`），不必先点「测试连接」；DSH 重启后从 `pendingHostKeys` 恢复，仍无需测试即可看到。
- 确认指纹（`POST /hosts/trust-key`）写入 `knownHosts` 并清掉待确认；该路由只确认该别名当前待确认的那一个指纹（不存在或与记录不一致返回 `409` 并记 `host-key` 诊断）；「忘记主机密钥」、删除主机、改名、改地址（host/port）也会清掉对应待确认记录。

面板每张卡片都有「忘记主机密钥」（就地确认，次级操作）：清掉该别名的记录并丢弃既有连接，下次连接重新走首连确认。
它只清密钥记录，不动主机条目。

**结构化错误与确认入口**：

- 首连拒绝：`code: 'hostKeyUnpinned'` 与 `unpinned: { alias, presented: { keyType, fingerprint } }`，不含密钥材料。
- 不匹配拒绝：`code: 'hostKeyMismatch'` 与 `mismatch: { alias, recorded: { keyType, fingerprint, recordedAt? }, presented: { keyType, fingerprint } }`，不含密钥材料，原错误消息、`fatal`、`kind` 不变。
- `GET /ls`、`POST /mount`、`POST /hosts/reconnect`、`POST /forward`、`POST /forward/save`、`POST /forward/toggle` 以及读写 / 查看 / 传输等数据面路由的失败响应，只在收到对应标记时把 `code` 与 `unpinned` / `mismatch` 并入原有错误体（状态码与其它字段不变；已存转发保存的 `ok: true` 行错误同样带该字段）。`POST /test` 只做握手级探测（完成 TCP + SSH 握手与主机密钥校验后立刻断开，不做认证、不发送凭据）：正常情况下不再以 `hostKeyUnpinned` 拒绝未确认指纹（未记录密钥仅在本次探测接受、不 pin、不产生待确认记录），已记录指纹不匹配仍返回 `hostKeyMismatch`。
- 面板在目录列举 / 挂载、主机表单保存、主机卡片立即重连、新建工作区、已存端口转发保存 / 开启、启用已停用工作区处显示 `HostKeyFirstTrustCard`：给出 alias、keyType 与出示指纹，提示先用 `ssh-keygen -lf` 等方式与服务器核对；初始只有「核对并确认此指纹」，点开才出现二次确认与取消，确认后调用 `POST /hosts/trust-key` 并重放刚才的失败操作，失败原因留在卡片上。该卡出现时不再并列显示红色失败文本或错误 toast；面板主机卡片与转发行显示「待确认指纹」，该文字是带下划线的可点击文本，点击后弹出 `HostKeyTrustDialog` 确认指纹（确认后 pin 并刷新面板）。文件树行菜单「挂载为工作区」只提示去面板确认指纹并保留重试。
- `HostKeyMismatchCard`：并排给出已记录指纹（带记录时间）与本次出示指纹，初始只提供「忘记此主机密钥并重试」；点开后显示中间人警告与确认 / 取消，只有确认才调用 `POST /hosts/forget-key` 并重放刚才失败的操作，忘记失败的原因留在卡片上。
- 诊断与状态文本：`host-key` finding 是 WARN（面板圆点与 findings 徽章为黄，不是红），文案说明首连被拒并指引到远程工作区面板点击「待确认指纹」确认指纹；面板该行有「去确认」按钮（切到主机 tab 并打开指纹确认对话框）；`ssh_workspace_status` 的告警行与支持包 `## host keys` 的 `NOT PINNED` 行同步使用「首连被拒 / 等待确认」措辞；信任决策（捕获、确认、确认被拒、忘记）记入诊断环的 `host-key` 种类，不进入 `degraded`，不影响诊断 verdict 颜色，待确认记录写失败仍记 `degraded`。

**「测试」按钮只做握手级探测，不参与信任建立，也不验证凭据**：探测用临时连接只完成 TCP + SSH 协议握手与主机密钥校验，随即断开；不池化、不写 `knownHosts`、**不 pin**；**不发送任何凭据**（密码、私钥及其口令、agent 不参与，也不回答 keyboard-interactive），所以**测试成功只证明目标可达且主机密钥状态正常（已记录匹配或未记录），不证明密码或私钥有效**；密码或私钥写错 / 凭据缺失时测试仍然成功，实际连接才会报告认证失败。尚未固定指纹的主机在测试时接受本次出示的密钥；若是已保存的主机，探测成功后把出示的 `{ keyType, fingerprint }` 记为待确认（`pendingHostKeys` / `unpinnedHostKeys`，代际或地址变化则丢弃并记诊断），面板随状态刷新显示「待确认指纹」——例如「忘记密钥」后再点「测试连接」会重新出现「待确认指纹」；未保存的表单草稿没有可挂的别名，不建待确认记录。已记录指纹不匹配仍会失败并返回 `hostKeyMismatch`；已记录指纹读不出同样拒绝。
确认指纹改走面板「待确认指纹」点击弹出的对话框，或保存 / 挂载 / 重连等实际连接路径上的确认卡；保存本身就会记下待确认指纹供展示。
跳板机链上目标只能经跳板到达，因此**测试时跳板仍要用跳板自己的凭据登录认证**：跳板指纹未确认时在握手阶段拒绝并返回 `hostKeyUnpinned`（错误里的 `alias` 与 `presented` 是跳板），不发送跳板凭据，同时把跳板出示的指纹记为待确认（面板在跳板卡片上显示「待确认指纹」）；跳板已记录且匹配才建立隧道，并继续探测目标——目标本身仍是握手级探测、不发送目标凭据。已记录指纹不匹配的跳仍返回 `hostKeyMismatch`。

## 六、面板上的动作与它们的真实语义

### 增删改

保存（新建或编辑）后插件会丢弃该别名的旧连接，下一次操作按新配置重连。改名时「开机自动连接」的意图跟着搬到新名，
旧名上的意图被清掉；删除时意图一并清除（否则重新添加同名主机会悄悄连回用户从没打开过的服务器）。
删除主机**不会**自动卸载已挂载的远端工作区，但那些工作区会因主机不存在而无法访问。
保存还会尝试为尚未固定的主机取一次出示指纹（只握手、不认证，见第五节），使主机卡片在保存后立刻给出可点击的「待确认指纹」。

### 测试（`POST /test`）

两个分支：带 `form` 时用**屏幕上未保存的表单**真拨一次（不新增/修改记录、不固定主机密钥），回答的是
「现在这一屏填的东西连得上吗」；带 `alias` 时探测已保存的那台。探测只完成 TCP + SSH 握手与主机密钥校验后立刻断开：**不做 SSH 认证、不发送任何凭据**，也不触碰连接池（已池化的连接及其上的端口转发不受影响），响应是 `{ ok: true, durationMs, released: true }`。
因此探测成功只证明可达与主机密钥状态，不证明密码或私钥有效；密码/私钥写错、凭据缺失都不会让测试失败，实际连接才会。探测失败也是 **200**，
带 `ok: false` 与服务端原话——「连不上」是答案，不是服务器故障。

### 断开（`POST /hosts/disconnect`）

有在途操作时回 **409**（`the connection has N operation(s) in flight`），等空闲再断——硬拆会把它们连根拔掉。
没有任何连接时不报错：仍然清掉 `autoConnect` 意图（否则下次启动又连回来），回 `disconnected: false`。
有已存映射时走映射管理器（关意图、不记失败），否则直接关该别名的活转发。

### 开机自动连接（意图，不是开关）

勾选框只写 `autoConnect` 数组：**勾选不拨号，取消不断开**。勾选态只读意图、不读 socket，所以一台连着但从未勾过的主机显示未勾选。
DSH 下次启动在稍后的 tick 上**串行**连回这些主机，单个失败只记一条诊断、不打断其余；
用的是引擎的 `acquire` 而不是 `retryNow`——后者会顺带打开已存端口转发，绕过「启动时自动开启隧道」的总开关。

同一意图还登记为引擎的两个谓词：掉线后后台循环把该主机当作「还有人要」继续重拨；空闲回收（30 分钟）**豁免**它，
否则自动连回的连接会在安静半小时后被回收，重启恢复等于白做。引擎记住每个别名**最后一次连接失败**并下发到
`/status` 的 `failures`：fatal 失败不武装重试，卡片上只能靠这一项显示「连接失败」+ 原因。
`/status` 与 `ssh_workspace_status` 同时下发 `autoConnect` / `connecting` / `failures`，面板与机器工具因此不会互相矛盾。

### 硬停用（电源开关）

左滑 / 拨动开关不是「隐藏这一行」，而是**让这台主机现在什么都不做**（`POST /hosts/toggle`）。顺序是固定的：

1. 持久化意图（写失败即整体失败，避免拆完却记不住、下次启动又开回来）；
2. 关引擎闸门（`disabledHosts`：`acquire` / `probeDescriptor` / `exec` / `openChannel` 一律报 `HOST_DISABLED`），
   先关闸门是为了让后台重连或正在重试的路径不能在拆卸过程中插进来开新连接；
3. 中止在途命令 → 关持久 shell → 关已存 / 活转发 → 关反向转发 → 关变更监视 → 关远端终端；
4. 最后才丢池化连接——上面每一步都可能需要它道别。

每一步单独 try/catch，一步失败不会让整次拆卸停下。**打开只写回并开闸，绝不拨号**：开关是许可，不是连接。

两类主机都有开关，但状态存在两个地方：存储主机写自己的 `enabled: false`（开启时删键）；
`~/.ssh/config` 主机没有可写记录，别名记进 `disabledAliases`。**两者都不修改 `~/.ssh/config`**。
两处都没有的别名回 **404**，避免把拼错的别名悄悄记成永久停用。停用期间 `/hosts/test` 与 `/hosts/reconnect` 回 **409**。

`/hosts` 的每行带 `resources`（连接 / 在途命令 / shell / 转发 / 已存转发 / 反向 / 监视 / 终端），
确认框展示的是点击那一刻的实时数字，不是缓存。会话与工作区属于宿主，插件不关它们：
`/status.disabledHosts` 让客户端把该主机的行置灰，真去用时由路由报原因——这是有意留下的边界。
`/status.unconfirmedHosts` 列出没有已确认 `knownHostKeys` 的主机（待确认的与忘记密钥的都算），客户端同样把
名下工作区与会话行置灰，确认指纹后自动恢复。

### 路由

| 路由 | 作用 | 拒绝 |
| --- | --- | --- |
| `GET /hosts` | 列表 + `skipped` + `storeError` + 每行 `resources` | — |
| `POST /hosts/save` | 新建或编辑 | 与 `~/.ssh/config` 同名 409 |
| `POST /hosts/delete` | 删除存储条目并清意图 | 与 `~/.ssh/config` 同名 409 |
| `POST /hosts/forget-key` | 忘记主机密钥并丢连接 | — |
| `POST /hosts/disconnect` | 断开 | 在途操作 409 |
| `POST /hosts/toggle` | 电源开关 | 无 disabler 501；别名不在列表 404 |
| `POST /hosts/intent` | 只写开机自动连接意图 | 别名两处都没有 404 |
| `POST /hosts/reconnect` | 立刻重连（先写意图再拨） | 无重连器 501；已停用 409；失败 502 |
| `POST /test` | 探测已保存主机或未保存表单 | 已停用 409 |
| `GET /local-browse` | 只读列出**本机**目录（供主机编辑器选择私钥路径，含 `.ssh` 等隐藏目录、支持 `~`，若路径是文件则列其父目录），只返回名称、完整路径与是否目录，不读文件内容 | 非绝对路径 400 |
| `GET /vault` / `POST /vault` | 查询主密钥模式与系统保险箱可用性 / `{ action: 'enable' \| 'disable' }` 迁移主密钥 | 系统保险箱不可用 `VAULT_UNAVAILABLE`；回读不一致 `VAULT_ERROR` |

所有路由前缀 `/api/dsh-ssh-workspace/`，只接受回环地址并校验 `Host` 头（防 DNS rebinding）。

## 七、连接方式支持面

| 方式 | 状态 |
| --- | --- |
| 直连 | 支持 |
| `ProxyJump` | **支持**：字符串与数组都接受，`a,b` 逐跳建独立连接（最多 8 跳），每跳在上一跳的 TCP 通道上拨下一跳；`[::1]:22` 方括号 IPv6、`user@host:port`、`none`（任意大小写、必须是整值）表示强制直连 |
| `ProxyCommand` | **拒绝**：它是任意本地命令执行，而配置文件是数据，不能变成「读配置 = 执行程序」。错误信息点名主机并建议改用 `ProxyJump` |

`ProxyJump` 的几条硬规则：链里混进 `none` 是错误（`ProxyJump mixes \`none\` into a list of hops`），
不是「忽略这一跳」；自引用（`lists itself as a ProxyJump hop`）与重复跳（按主机名去重，`a` 与 `a:22` 是同一台）都拒绝；
超过 8 跳拒绝。**所有跳在拨第一跳之前先全部解析完**——既让缺省端口的跳继承它自己的条目 / `Host` 块的端口，
也让第三跳写错时不会留下两条已认证的会话。凭据不跨跳复用，`ProxyJump deploy@bastion` 因此能与认证方式不同的目标并存。

`agentForward` 是**逐通道**生效的：ssh2 只认 exec / shell 通道上的转发请求，连接级的同名字段会被当成整条连接的许可
（无 agent 时 `connect()` 直接抛，且会给只读 SFTP 也请求转发），本插件**不使用**它。转发的实际条件是连接上挂着可解析的本机 agent
（`SSH_AUTH_SOCK` / `pageant`，或 agent 认证自带的 `agentPath`）：key / password 认证的主机勾选后若本机有 agent 会自动挂上，
本机没有时转发空转、连接照常；agent 认证却找不到 agent 仍会在连接时报错。
服务端若用 `AllowAgentForwarding no` 拒绝，命令通道会退回一次不带转发的方式重试，而不是让命令失败。

`compress` 是真正的连接级选项（以 CPU 换带宽），慢链路下明显更快。

连接建立后，SFTP 主通道与流式第二通道的打开默认 15 秒超时，单次 SFTP 请求默认 30 秒超时，
可用 `engine.sftpOpenTimeoutMs` / `engine.sftpOperationTimeoutMs` 调大；非法值或 `0` 回落默认，
不可禁用。SFTP 通道 `error` / `end` / `close` 或同步 `Not connected` 会摘掉池化连接并按既有
规则重连；写操作与已产生输出的命令不重放，只返回 `outcome: 'unknown'`。

## 相关

- [features.md](./features.md) — 这些能力在界面上怎么用
- [architecture.md](./architecture.md) — 连接池、接缝与围栏
- [troubleshooting.md](./troubleshooting.md) — 主机密钥不匹配、认证失败、别名找不到
