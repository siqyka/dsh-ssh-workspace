# Agent 工具参考

> 定位：十一个 `ssh_workspace_*` 工具的用途、参数与返回。

这些工具都不复制文件能力：文件内容由 `ctx.fs`（SFTP）服务，`read` / `write` /
`edit` 已经能在远端工作区工作；会话工作区为 `ssh://` 时，pwsh / bash 工具的
命令也由本插件路由到远端执行，glob / grep 的 ripgrep 与工作区变更追踪的 git
同样（走 `ctx.subprocess` 接管）。工具补齐的是主机发现、挂载/卸载、状态，
以及**不依赖挂载的远端命令执行**。

## ssh_workspace_hosts

列出可用主机：存储条目 + `~/.ssh/config` 的具体 Host 块。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `query` | 否 | 大小写不敏感，匹配 alias / host / user / description / tags |

返回 `hosts[]`，每项含 `alias`、`host`、`port`、`user`、`auth`
（`key` / `password` / `agent`）、`keyReady`、`source`（`store` / `ssh-config`）、
`description`、`tags`，以及下列可选字段：

| 字段 | 说明 |
| --- | --- |
| `agentForward` | 是否转发 agent。它是**安全相关的授权**，所以明说出来而不是隐藏 |
| `compress` | 是否开启 SSH 压缩 |
| `lastUsedAt` | 上次成功使用的时间（epoch 毫秒）；从未用过则**缺席** |
| `unsupported[]` | 该主机 ssh-config 块里声明了、但插件**不处理**的关键字：`{ keyword, value, verdict, detail }`，`verdict` 为 `lost` / `refused` / `ignored` |

`description`、`lastUsedAt`、`unsupported` 在「没有内容」时**整个字段缺席**，而不是取值
`undefined`——后者在 JSON 里不可表示，DSH 0.2.2-rc.1 起会把整个返回值判为
"not lossless JSON" 并拒绝调用。`description` 缺席与「用户没写描述」在语义上相同，所以缺席
是更诚实的编码。

返回体另有两个用于区分「一台都没有」与「看不见主机」的字段，同样只在有内容时出现：
`skipped[]`（`~/.ssh/config` 里被跳过的 Host 块及原因）与 `storeError`（主机存储读不出来）。
一台主机都没列出来，与列表本身读失败，是两件不同的事；把它们合并成空数组会让一次
存储故障看起来像「你还没配主机」。

## ssh_workspace_mount

把远端目录挂载为工作区。挂载前会先 `stat` 验证目录**真实存在且是目录**，
失败返回明确错误（`no such directory on <alias>: <path>`）。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `alias` | 是 | 来自 `ssh_workspace_hosts` |
| `remotePath` | 是 | 远端绝对目录路径，如 `/home/user/project` |
| `title` | 否 | 工作区显示名（默认取目录名） |
| `register` | 否 | 是否同时登记为持久工作区（默认 `true`） |

返回 `ok`、`workspacePath`（`ssh://` 拼写，可直接用作会话工作区）、`title`、
`registered`、`workspaceId`、`entryCount`、`error`。
登记失败时仍挂载在进程内，`error` 给出登记失败的原因。

## ssh_workspace_unmount

停用一个已挂载的远端目录。**默认不删除任何东西**：工作区记录保留（侧边栏那一行
仍在，只置灰、不拦点击），会话也**保留不归档**——记录还在，那个分组就还在，把会话藏起来
等于把用户特意保留的分组清空。

停用后该工作区内的**所有操作都被拒绝**——读文件、列目录、写、变更监视、执行命令、
开终端、跑 glob / grep / git、传输文件；SSH 连接本身保留（主机面板、
不带 cwd 的 `ssh_workspace_exec`、端口转发都照常可用）。

判据不是路径名，而是**还有没有根在服务它**：如果这条路径被另一个**已挂载**的根覆盖
（典型：父目录已挂载，子目录曾被单独挂载又停用），它照常可用——拒绝它会让一个用户
从没停用过的工作区变成坏的。反之，停用的父目录下、已挂载的子目录也不受影响。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `workspacePath` | 是 | `ssh_workspace_mount` 返回的 `ssh://` 路径 |
| `mode` | 否 | `detach`（默认，保留工作区记录）或 `deregister`（同时删除记录） |
| `archiveSessions` | 否 | 是否归档会话。**默认跟随模式**：`detach` 为 `false`，`deregister` 为 `true`。显式传值优先 |

返回 `ok`、`mode`、`wasMounted`、`deregistered`、`archived[]`（成功归档的会话 id）、
`archiveFailed[{ sessionId, error }]`、`error`。

**两个模式的作用范围**（这是最容易搞错的一点）：

| 模式 | 工作区记录 | 侧栏那一行 | 面板「已停用」那一行 | 会话 |
| --- | --- | --- | --- | --- |
| `detach`（默认） | 保留 | 保留，只置灰（仍可点） | 保留，可「启用」 | **保留，不归档** |
| `deregister` | 删除 | 消失 | **消失** | 归档 |

面板的「删除」（已挂载与已停用两段列表都有）发出的是同一个请求：确认行里的两个勾选框
分别映射到这里的两件事——「删除工作区」决定 `mode`（勾上 `deregister`，不勾 `detach`），
「删除会话」决定 `archiveSessions`。所以「只停用、但归档会话」在面板上是一个可选答案，
而不再是矛盾项：`detach` 留住的分组确实会被清空，代价写在那个勾选框的悬停提示里，
但「先别删记录、会话先清掉」也是真实诉求。两个都不勾时面板直接禁用确认按钮——没有可做的事，
就不该假装执行一次。

`deregister` 会同时清掉**持久停用清单**与**运行时围栏**两处标记。只删记录而不清
标记，会留下一个「面板里还挂着启用按钮、实际任何地方都不存在」的工作区，而这个
路径的运行时围栏又拒绝一切操作——用户无从恢复。`forget` 作为旧拼写被接受并归一化
为 `deregister`，两者不会各自漂移。

**归档是逐个进行的，失败不中断**：有正在跑回合 / 子智能体 / 后台任务的会话会被
registry 拒绝（这是它的文档化行为，本工具不传 `stopActivity`，因为卸载工作区不等于
要求中止正在进行的对话）。被拒的会话留在列表里，并逐条出现在 `archiveFailed`。

> 本工具**没有**「删除会话」选项。DSH 没有公开的会话删除 API，绕过服务层直接
> unlink 会话日志会留下孤儿数据，所以归档是这里能给出的最强且可恢复的语义。
> 面板里那个「删除会话」勾选框走的也是归档，悬停提示写明了这一点。

## ssh_workspace_enable

把一个被停用的工作区重新挂载，并取消归档它的会话。这是 `detach` 的逆操作。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `workspacePath` | 是 | 之前停用的 `ssh://` 路径 |
| `unarchiveSessions` | 否 | 是否取消归档会话（默认 `true`） |

返回 `ok`、`workspacePath`、`registered`、`unarchived[]`、
`unarchiveFailed[{ sessionId, error }]`、`error`。

启用前会先 `stat` 验证远端目录仍然存在——否则会得到一个「看起来在服务、实际
ENOENT」的工作区。

**启用不重建工作区记录。** `registered` 只回答「registry 里现在是否还有这个路径」：
`true` 表示记录本就在（停用保留了它），`false` 表示记录已被 `deregister` 删掉——
这时启用仍然解开围栏、重新服务该目录，但**不会**替用户建一条他没有要求过的侧栏条目。
那条记录会在真有东西要用它的时候出现。这跟路由 `/enable` 是同一条规则：一次点击
不该顺手造出一个新工作区。

## ssh_workspace_status

无参数。返回当前挂载点 `mounted[]`、**已停用**的工作区 `disabled[]`、活动连接
`connections[{ alias, state, inFlight, generation, generationNote }]`（`state` 为 `connected` / `broken`）、
后台重连中 `reconnecting[{ alias, phase, attempts, nextAt, lastError, reason }]`、
持久化的「保持连接」意图 `autoConnect[]`、正在拨号的 `connecting[]`、每台主机的最后一次失败
`failures[{ alias, error }]`、打开中的端口转发 `forwards[]` 与反向转发 `reverseForwards[]`、
持久会话 `shells[{ alias, session, alive, startedIn?, reopens }]`、
最近的诊断事件 `events[{ seq, at, kind, message, alias? }]`，
以及 `fsPatched`（恒 `true`，表示远端服务在役）。

返回体另带 `provenance`：`connections` / `forwards` / `shells` / `capabilities` / `events`
各自是 `{ kind, at }`，`kind` 为 `live` 或 `cached`，`at` 是这份数据被采集/建模时刻。
一次调用只 gather 一次，support bundle 与 diagnosis 读同一份快照——两处各查一次会
让「诊断看到的」与「状态看到的」在中间发生变化，而它们本来回答的是同一个问题。

`mounted` 与 `disabled` 是互斥的两个集合：停用会把路径从前者移到后者。

`reconnecting` / `autoConnect` / `connecting` / `failures` 是四件不同的事，别互相代入：
`autoConnect` 是**存下来的意图**（勾了开关不等于此刻连着），`connecting` 是**此刻正在拨号**
（含开机恢复排队的那些），`reconnecting` 是**后台重连循环正在处理**的一次掉线，
`failures` 是**最后一次失败**——一次致命失败（被拒的主机密钥、坏描述符）不会武装重连，
它只能在这里被看见。四个字段都在「没有内容」时**缺席**，常见的回复因此保持短小。

`events` 是**最多 10 条**、最新的在后的状态转换记录（面板的 `/status` 发 20 条；环本身保留
最近 40 条，见 `lib/core/diagnostics.js` 的 `CAPACITY`）。`kind` 是封闭集合，当前有
`connect` / `disconnect` / `reconnect` / `degraded` / `forward` / `upstream` / `seam` /
`ownership` / `remote-skills` / `write` 十种。它存在的理由是这个部署里 `ctx.logger` 没有出口：
宿主不装 console exporter，`debug` 级别又低于所有 exporter 的默认级别，所以**这是唯一
能被用户读到的连接历史**。排查「为什么刚才断了」「为什么文件树不刷新」先看这里——
`degraded` 表示 `inotifywait` 推送失效退回轮询，或大文件读取退回了共享 SFTP 通道；
`write` 是浏览器编辑器里的一次保存（只记路径、字节数与结果，**从不记内容**）；
`ownership` 是一次会话归属修复（那一刻没人会注意到，而修复本来就该被看见）；
`remote-skills` 是一次远端技能发现（「0 个技能」与「根目录不存在」在别处长得一样）。

`remoteSkills` 只在注册了 provider 时出现（`enabled` / `hosts[]` / `last{alias, at, skills, skipped, complete}`）；
它回答的是「这次发现读了哪台主机、拿到几个、有没有跳过」，**不含技能正文也不含描述**——那些会进
模型上下文，不该顺带出现在一次状态查询里。`enabled: false` 与「开启了但这台主机没技能」是两种
不同的状态，前者不该被读成后者。

`seams[]` 与 `upstreamWorkarounds[]` 是同一问题的两半，分开给：前者说「我这次的接缝接管
装上了没有」（`installed` / `absent` / `failed`），后者说「宿主是不是已经不需要这条补丁了」。
一个 `failed` 的接缝意味着某项文档承诺的功能静默消失，而其余部分看起来一切正常——这正是
需要显式状态的原因。`absent` 表示这种组装根本没挂载该服务（例如无沙箱部署没有
`ctx.sandbox`），不是故障。

`seq` 是环形缓冲区的自增序号。它必须出现在返回值里，因为**环会淘汰旧条目**：没有 `seq`，
两条相邻的记录看起来就是连续的，而实际的「中间漏掉了几条」正是判读一次断线所依据的信息。
（这个字段一直由 `lib/core/diagnostics.js` 产生，只是最初的 schema 没声明它——DSH 0.2.2-rc.1
开始真正校验工具返回值，于是整个 status 调用被拒。）

`shells[].startedIn` 是会话**启动时**所在的目录，不是当前目录（远端 shell 的当前目录从这里
观测不到，叫 `cwd` 会被误读）；启动记录已随会话关闭而消失时该字段**缺席**，而不是取值
`undefined`——后者在 JSON 里不可表示，会让整个返回值被判为 "not lossless JSON"。`reopens`
是该会话被重开的次数。

### 连接代次

每条连接带 `generation`（本次会话里该主机成功连接过几次）与 `generationNote`（一句
说明）。第 1 代是常态，`generationNote` 只说「first generation」；**第 2 代起**说的是：

> connected (generation N); anything started before the reconnect may still be running on the host

这是这个插件唯一能诚实给出的「恢复」语义。远端进程在 TCP 断开后通常继续运行（取决于
`nohup` / 会话），插件看不到；它能恢复的是自己拥有的东西（连接池、已存隧道、监视器），
不能恢复它只是**启动过**的东西。所以它报告代次，而不是声称连续。

### 自检、命令与诊断报告

`selfCheck[]`：每台被探测过的主机一条 `{ alias, missing[], rows[], text }`。`rows` 是三态
（`present` / `absent` / `unknown`），`text` 与面板渲染的是同一份措辞。**只有 `absent` 带
`install` 提示**——给 `unknown` 也加提示，等于请用户去装一个他可能早有的工具。

`commands[]`：最近 20 条远端命令（**原样**，未脱敏），字段 `seq / at / alias / command / channel /
durationMs / exitCode / timedOut`，以及可选的 `outcomeUnknown`、`refused`、`cwd`、`error`。
`refused: true` 是唯一确定「没跑」的条目。渲染时只列失败、超时、结果未知与被拒绝的，因为
一条成功的 `ls` 不是新闻。

目录选择器的一轮往返列表**不进这个环**（`engine.exec` 的 `audit: false`）：它是一次界面读取，
和 `sftp.readdir` 同性质，而后者从来也不在环里。若记进去，面板每敲一个键就会多出一条多行
脚本，把用户真正跑过的命令冲走。

`auditText`：同一份记录的可粘贴文本。`supportBundle`：完整诊断报告（面板与文档里叫「诊断
报告」，字段名沿用 `supportBundle` 不变）——开头是 `## diagnosis` 判定，然后是版本、补丁
判定、主机密钥、主机配置（含 `~/.ssh/config` 里未被采用的条目与被跳过的条目）、工作区、
连接（含代次）、转发、每主机自检、命令与事件，路径与凭据已脱敏。

`diagnosis`：面板状态灯的判定，`{ version, state, warn, unknown, findings[], notes[], text }`。
`state` 三值——`ok` / `warn` / `unknown`——且**只有需要处理的事项才进 `findings`**，所以
`findings` 为空恰好等价于 `state: 'ok'`。判定只读上面这些字段，不探测、不连接、不读文件。
它和报告、面板是同一个模块（`lib/report/report.js`），三处不会讲三个故事。

`notes`：自检的观察结果，**不计入判定**。缺 `rg`、非 UTF-8 locale、watch 上限偏低这类
事实属于「那台主机就是这样」，不是「这个会话出了事」——它们往往在主机侧改不了，混进
`findings` 只会让圆点在健康的机器上变红。行与 `findings` 同形状（`id` / `state` / 可选的
`alias` / `detail`），所以渲染可以复用；但 `state` / `warn` / `unknown` 只从 `findings` 算。
`text` 里它们出现在 `advisory (not counted in the verdict):` 一节，标记为 `NOTE`。

## ssh_workspace_exec

**在远端**执行 shell 命令，不依赖工作区挂载：主机巡检、挂载前查看目录、
会话工作区之外的路径都走它（工作区内的日常命令直接用 pwsh / bash 工具，
`ssh://` workdir 已被路由到远端）。

每次调用是一个**全新进程**：`cd`、导出的变量、后台任务都不会保留。需要保留
状态时用 `ssh_workspace_shell`。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `alias` | 是 | 主机别名 |
| `command` | 是 | 远端 shell 命令 |
| `cwd` | 否 | 远端工作目录 |
| `timeoutMs` | 否 | 超时毫秒（默认 60000）；`run_in_background` 时忽略 |
| `run_in_background` | 否 | 作为后台任务启动，立即返回 job id；任务本身**没有时间上限**（`timeoutMs` 不生效），要停只能终止该任务 |

返回 `success`、`exitCode`（整数或 null）、`timedOut`、`stdout`、`stderr`、
`truncated`、`durationMs`、`error`；后台模式下额外返回 `jobId`，用
`job_output` / `job_kill` 收集与终止。部署没有 `ctx.jobs`（或该 owner 无控制器）
时自动内联执行，不会返回无人能读的 id。

连接在命令执行途中断掉时，返回带 `outcome: 'unknown'`——命令**可能已经在远端跑过**，
所以不会重放：先自己确认，再决定要不要重新发。这是这个工具唯一会出现的三态答案，
`success: false` 在这里不等于「没跑」。

**`cwd` 落在已停用的工作区内时调用被拒绝**；不带 `cwd`（登录目录）或 cwd 在工作区
之外照常执行——这正是「停用工作区但保留 SSH 连接」的含义。

## ssh_workspace_shell

在**持久**的远端 shell 里执行命令：同一 (主机, 会话名) 上维持一个 POSIX `sh`，
`cd`、导出的变量与后台任务跨调用保留，等同于一直使用同一个终端。

远端 shell **固定是 POSIX `sh`**，即使本机是 Windows 也请写 POSIX 语法。
部署自带的 persistent bash / pwsh 工具按本机方言构造命令行（Windows 上是
PowerShell），无法驱动远端主机，因此本插件单独提供这个工具而不是接管它们。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `alias` | 是 | 主机别名 |
| `command` | 否 | POSIX shell 命令；`close: true` 时可省 |
| `session` | 否 | 会话名（默认 `default`），不同名字互不干扰 |
| `close` | 否 | 关闭该会话并释放，而不是执行命令 |
| `timeoutMs` | 否 | 等待命令结束的毫秒（默认 60000） |

返回 `ok`、`output`、`exitCode`、`session`、`reused`（本次调用是否复用了已有
会话）、`reopened`（原来的 shell 随连接死掉、这次是**重开**的：导出过的变量与改过的
目录都不在了，只有启动目录被放回）、`startedIn`、`error`；关闭时返回 `closed`（关闭的会话数）。

`reused` 与 `reopened` 是两件事，也都不是「连续」：前者说「还是上次那个 shell」，
后者说「上次那个已经不在了」。把 `reopened` 读成继续用同一个终端，会让下一句
`cd` 落在一个你以为还在的目录里。

退出码通过命令行末尾追加的标记行取回：PTY 没有独立退出通道，`$?` 被立即
捕获并随标记一起打印，因此输出里的标记行不会混进 `output`。

## ssh_workspace_transfer

在**本机与远端**之间经 SFTP 双向拷贝文件，字节不经过对话内容。适合推送构建
产物、拉取日志；**不**用于编辑文件（挂载工作区里的 read / write / edit 已经
直接读写远端）。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `alias` | 是 | 主机别名 |
| `direction` | 是 | `upload`（本机 → 远端）或 `download`（远端 → 本机） |
| `localPath` | 是 | 本机绝对路径（上传的源 / 下载的目标） |
| `remotePath` | 是 | 远端绝对路径（上传的目标 / 下载的源） |
| `recursive` | 否 | 整个目录树，任方向都支持（下载时树内的 symlink 只列出不跟随）。走哪条快路由宿主能力决定，见下 |
| `exclude` | 否 | 目录树传输要跳过的路径，**两个方向共用**；逗号或换行分隔。裸名匹配任意路径段（`node_modules`），`*` 不跨 `/` 而 `**` 跨，含 `/` 的规则从树根锚定（`build/output`），尾随 `/` 只匹配目录（`tmp/`），`!` 反选且**最后匹配的一条说了算**。不是 `.gitignore`，没有逐目录规则文件 |
| `onConflict` | 否 | 目标已存在时怎么办：`overwrite`（默认）、`skip`（留着并在结果里报告）、`rename`（写成 `name.1`）、`refuse`（在写任何字节之前失败） |
| `resume` | 否 | 单文件传输（两个方向都行）从上次中断处续传，而不是整份重发。失败时保留分片，源在那之后变了则自动丢弃。续传的判据是**源文件身份**（大小 + 秒级 mtime），下载时记的是远端源的身份而不是本机的。**packed 与逐文件的目录传输不做续传**：packed 会返回一条 `note` 直说，incremental / per-file 静默忽略（它们本来就按身份跳过未变的成员，续传在这里没有可续的东西） |
| `verify` | 否 | 传完用 SHA-256 比对两端再报成功。多读一遍全量；需要远端有 `sha256sum` / `shasum` / `openssl`，都没有时会明说。**只对单文件与 packed 生效**：incremental / per-file 的逐文件走法不做校验，这时结果里不会有 `verified` |
| `stallTimeoutMs` | 否 | 停滞窗口毫秒：一个等待中的传输步骤连续这么久**完全没有响应**即失败（默认 30000）。死链不会让挂起的 SFTP promise 落定，这个看门狗把它变成一条点名主机、路径与已传字节的错误 |
| `timeoutMs` | 否 | 单文件总上限毫秒，无论有无进度（默认 600000）。目录树传输按**每个文件**各算一份 |

**传输模式没有参数可传**：`packed` / `incremental` / `per-file` 由 `transferTree` 按探测到的宿主能力自动选（有可用 `tar` → packed，否则 incremental，都不成立才是 per-file），并在返回的 `mode` 里报告实际走了哪条。选 `incremental` 而宿主没有 `tar` 时是诚实退让，不是报错。要「为什么这次慢」，看返回的 `mode` 就够了。

**两道超时**：每个文件传输同时受停滞窗口与单文件总上限约束，先到者先报错。超时等同一次**中止**：错误沿正常异常路径上抛，上传的暂存文件被清理、目标保持旧内容；收尾动作（关句柄、删暂存）自身另有 5 秒上限，死链上不会悬挂。非法取值（非正数、非数字）直接报错而不是静默回退默认值。浏览器面板的上传 / 下载流式路由受同样的两道约束，可用同名查询参数覆盖。**packed 目录传输是例外**：它是一条远端命令加一条归档流，仍只受 packed 自己的整体命令上限约束。

返回 `ok`、`bytes`、`files`（递归时）、`error`。单文件冲突被 `skip` 掉时带 `skipped: true` 与 `note`；递归时另有 `skippedFiles`（因身份相同或冲突策略而没搬的成员**数**）与 `excludedPaths`（被排除规则挡掉的路径数），两者为 0 时**缺席**；下载得到的树里若有 symlink，被跳过的那些路径名进 `skippedLinks[]`（同样为空即缺席）——说「你的树下来了」和「你的树下来了，除了我悄悄决定忽略的那几个」，差别就在这两个字段。

递归传输另外返回 `mode`（这次实际走了哪条快路）；`verify: true` 在 packed 下比对的是**整个归档**的 SHA-256，结果里 `verification` 说明这是 archive 级校验。packed 不支持 `resume`，结果用 `note` 直说。两条快路都不改变原承诺：冲突策略按每个文件判定、`refuse` 在任何字节之前失败、`../` 成员整体中止、成员上限 20000 与解包字节上限 4 GiB 都是转移前拒绝、暂存无论成败都删除。

上传**先写同级暂存名再 rename 发布**：目标文件在被替换之前，读到的始终是旧
内容或完整新内容，不会是半截文件。上传失败会清掉暂存文件并保留目标原内容。
下载读至 EOF 而非依赖 stat 时的长度，因此传输期间变长的文件会被完整取回。
单文件上限 1 GiB，**对工具与浏览器两条路由是同一个数**（`transfer.js` 导出、`routes/transfers.js`
引用；超限回答 413 而不是 500）。

上传的落点与 `write` 工具受**同一套**围栏约束，且在任何字节发出之前判定：

| 判定 | 依据 | 结果 |
| --- | --- | --- |
| 沙箱模式 | `mode-gate.js` 的 `writeModeRefusal`（与 `write` / `edit` 同一份代码） | `read-only` 与任何读不懂的模式一律拒绝 |
| 会话范围 | `workspaceWriteScopeRefusal`（同一份） | `workspace-write` 只允许会话工作区内（或该主机 `/tmp`） |
| 挂载根 | `assertWithinRemoteRoots`（同一份） | 未挂载路径拒绝 |
| 符号链接落点 | `assertFencedRealpath`（同一份） | 父目录经 symlink 逃逸到挂载根外时拒绝 |

也就是说：`write` 会拒绝的落点，上传同样拒绝，措辞与错误码一致。此前上传缺后两道，
实测能把字节写到未挂载的 `/etc/cron.d/…`，而 `write` 到同一拼写报
`FS_OUTSIDE_WORKSPACE`——那个分叉已经不存在。递归上传（`recursive: true`）对**每一个
创建的目录**也做同样判定，所以一个空目录树也不会先落下一个越界的空目录。
`roots` 未提供时围栏跳过：那意味着调用方无法回答「本部署服务哪些目录」，此时按
纯字节搬运对待（单元测试用的就是这一形态）；生产调用方（工具与浏览器上传路由）都
传 `router.roots`。

下载同样受沙箱模式约束——它写的是**本机**，走 `node:fs`，不经过 `ctx.fs`，所以宿主
sandbox 拦不到它，必须由工具自己判：

| 模式 | 允许的下载落点 |
| --- | --- |
| `read-only` | 一律拒绝（在此之前 `read-only` 会话可把远端文件落到本机任意路径） |
| `workspace-write` | 本机临时目录，或会话自己的**本地**工作区根；远端会话没有本地根，因此只允许临时目录 |
| `danger-full-access` | 任意可写路径 |
| 读不懂的模式 / 策略解析失败 | 拒绝（fail closed，文案说明这不是切换模式能修的） |

被拒时文件与目录都不会创建（判定在任何字节发出之前）。要落到别处，先下到临时目录，
或把会话切到 `danger-full-access`。面板的 `/transfer`、`/download` 不受此约束——那里
的模式管的是 agent，不是用户。

浏览器端另有 `GET /download?alias=&path=` 流式路由：文件选择对话框里每个文件行
有下载按钮，走这条路由把字节直接写进响应（不是 JSON），交给浏览器保存。它自行
施加回环来源与 `Host` 头双重校验，只接受 GET。
浏览器面板的**上传**走 `POST /upload-chunk`（JSON + base64 分片）：它是唯一同时能给出逐块进度
与块间取消的通道，桌面壳的 `dsh-app://` 也承载不了 Blob 请求体。它过挂载根与符号链接落点两道
围栏（与 `write` 相同的判定），但**不过**会话模式与范围——那是用户自己在面板上的动作，模式约束的是
agent。用户把会话切成「仅可查看」不会让面板的上传按钮失效，这与本地文件面板不受
`ctx.fs` 沙箱约束是同一件事。

`POST /upload` 的原始字节路由仍保留给非浏览器调用者与既有契约（同样的围栏、上限与原子发布），
只是浏览器不再使用它：`fetch` 的原始字节体既报不了进度，也不能在块间暂停。浏览器的下载同样进队列，
单文件有 `content-length` 才画百分比，目录归档只报已传字节。

## ssh_workspace_forward

把远端端口映射到本机（等价 `ssh -L`）：远端 dev server 变成可打开的
`http://localhost:<port>`。映射骑在连接池里的 SSH 连接上，连接断开即自动关闭；
重复映射同一目标返回已有条目。注意远端应用可能有自己的 host / 回调白名单
（Vite 的 `server.allowedHosts`、Next 的 `allowedDevOrigins`、OAuth 的
redirect URI），需要一并放行 localhost。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `alias` | 是 | 主机别名 |
| `remotePort` | 是 | 远端端口 |
| `localPort` | 否 | 本地端口，默认同远端。**省略 `localPort` 时**被占用会自动另选一个；**显式给了**就严格用它，占用时报错不漂移。传 `0` 由系统分配 |
| `remoteHost` | 否 | SSH 服务端拨号的目标（默认 `127.0.0.1`） |
| `localHost` | 否 | 本地监听地址（默认 `127.0.0.1`，仅本机；`0.0.0.0` 暴露到局域网） |

## ssh_workspace_reverse_forward

让**远端主机**监听一个端口，并把每条连接转发回**本机**的端口（等价 `ssh -R`）：
远端浏览器、构建或同事可以访问你本机运行的服务。它是 `ssh_workspace_forward`
的镜像。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `alias` | 是 | 主机别名 |
| `localPort` | 是 | 本机端口——把连接交给本机的哪个服务 |
| `remotePort` | 是 | 远端监听端口；传 `0` 由远端挑选空闲端口（推荐），实际端口在 `remotePort` 返回 |
| `remoteHost` | 否 | 远端绑定接口（默认 `127.0.0.1`，仅环回）；`0.0.0.0` 会把隧道暴露给任何能路由到该主机的一方，返回里会带警告 |
| `localHost` | 否 | 本机拨号地址（默认 `127.0.0.1`） |

返回 `ok`、`id`、`alias`、`localHost`、`localPort`、`remoteHost`、`remotePort`
（实际绑定端口）、`requestedRemotePort`（原样回显，`0` 表示由远端分配）、
`exposed`（非环回绑定时为 `true`）、`error`。

隧道随 SSH 连接存活：连接断开时远端监听器一并消失，需要重新打开。关闭用
`ssh_workspace_unforward`（与正向转发共用 `id`）。

## ssh_workspace_unforward

关闭一条端口转发并释放监听端口（`ssh_workspace_forward` 与
`ssh_workspace_reverse_forward` 共用）。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 来自 `ssh_workspace_forward`、`ssh_workspace_reverse_forward` 或 `ssh_workspace_status` |

## 通用约定

- 路径一律使用 `ssh://` 实际拼写（不含显示用的 `@`）；
- 错误语义与 `ctx.fs` 同一套（`FS_*` 码，另加远端专用的 `FS_OUTSIDE_WORKSPACE`），
  写入围栏对工具触发的写同样生效；`read-only` 会话会拒绝远端 `write` / `edit`
  （`FS_SANDBOX_DENIED`），`ssh_workspace_transfer` 的**上传同样是写入**，也受该模式约束
  （工具自己从会话解析 `sandboxPolicy`，因为它不经 `ctx.fs`）；下载**也**受模式约束，
  因为它要写本机：`read-only` 与读不懂的模式拒绝，`workspace-write` 只允许本机临时目录
  或会话自己的本地工作区根（远端会话没有本地根，所以是临时目录），
  `danger-full-access` 才放开；面板的 `/transfer`、`/download` 不受影响——模式管 agent，
  不管用户；
- **命令执行同样受模式约束**：`ssh_workspace_exec`、`ssh_workspace_shell` 在 `read-only`
  下直接拒绝（返回 `success: false` / `ok: false`，文案自述原因与出路），因为本机沙箱跨不过
  SSH，没有可用的围栏手段。`ssh_workspace_shell` 的 `close: true` 不受限——关闭不改变远端任何东西。
  这三处与 `write` / `edit` / 上传共用 `lib/core/mode-gate.js` 的判定，不会各自漂移；
- glob / grep 在远端工作区调用**远端主机的 ripgrep**（需远端已安装 `rg`，
  缺失时命令以退出码 127 失败并附安装提示）；工作区变更追踪用**远端 git**
  （未安装时该功能自动降级，不阻断会话）。本地工作区不受影响。
- 挂载时探测 `rg` / `git` / `inotifywait`，缺失项在挂载结果与面板里直接提示；
  远端有 `inotifywait` 时变更监视走事件推送，否则回落到轮询。
- **已停用的工作区**对所有读写 / 命令 / 传输一律拒绝，错误信息会点名
  "the remote workspace is detached"；详见 [features_less.md](./features_less.md) 的「工作区」一节。

## 相关

- [protocol.md](./protocol.md)
- [features_less.md](./features_less.md)
- [根 README](../README.md)
