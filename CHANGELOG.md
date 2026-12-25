# 更新日志

本文件记录 dsh-ssh-workspace 0.4.0 及之后的版本变更；更早的版本见 [docs/CHANGELOG_OLD.md](./docs/CHANGELOG_OLD.md)。

## [未发布]

### 新增

- **面板显示本机存储文件与审计日志的真实路径**：`GET /status` 新增 `storePath` 与 `audit.file`（经 `realpath` 解析的真实磁盘路径）；主机 tab「添加主机」标题栏下方显示 `dsh-ssh.json` 所在路径，审计 tab「命令按原样记录…」说明下方显示当前正在写入的 `dsh-ssh-commands.jsonl` 路径，悬停可查看完整路径。
- **面板「主机」页新增搜索框**：可按别名、地址、用户、备注或标签即时过滤主机，支持中英文逗号或空格分隔多个关键词（全部命中才显示）；`GET /hosts?query=` 与 `ssh_workspace_hosts` 的 `query` 同步支持多词匹配，标签下方提示的「搜索框」在界面上真正可用。

- **编辑工作区可为远端工作区添加多个远端目录**：远端工作区（目录列表任一项为 `ssh://`）的「+ 添加文件夹」直接打开「添加远程文件夹」弹层，可跨 SSH 主机选择目录；本地工作区保持宿主原生流程。添加时先以 `register: false` 挂到进程内存（不新建工作区记录、不在侧栏单列），保存后写入该工作区环境的 `resources` 并立即补挂，重启或重新打开后仍恢复挂载；根目录 `/` 不可选，与已有目录重叠或为其祖先时需二次确认；取消保存的挂载由租约对账回收（只摘内存挂载根，不标记工作区停用）。保存并挂载后模型 `workspace-write` 写入、`ssh_workspace_transfer` 上传与面板文本写 / 改立即允许写这些目录；会话上下文同时按原生同款 `Other directories of this session: [...]` 格式列出当前已挂载的附加目录（不移动会话 cwd，访问附加目录须用完整 `ssh://` 路径，裸相对路径仍按 cwd 解析；停用主机、停用工作区及未挂载的目录不列出也不授权）。文件树、`@` 引用与改动摘要仍只覆盖会话主根，附加目录的 `AGENTS.md` / skills 不自动加载（与原生多目录一致）。
- **编辑工作区目录列表的远端行显示远程标记角标**：对 `ssh://` 目录行以 CSS 覆盖宿主文件夹图标为远程双箭头角标；不支持 `:has()` 的浏览器降级为在目录名前显示角标；不可用目录行保留宿主警告三角，本地目录行不变。
- **`POST /api/dsh-ssh-workspace/extra-dir-leases/reconcile` 对账回收未保存的附加目录挂载**：附加目录以 30 分钟 TTL 的内存租约跟踪，对账移除未保存且无有效租约的挂载根，只摘内存挂载根、不标记工作区停用；保存进环境 `resources` 的目录、登记工作区主根与其它入口挂载的根不受影响；停用工作区与停用主机的附加目录不会在启动或补挂时复活。
- **保存主机即取出示指纹并跨重启保留待确认记录**：`POST /hosts/save` 成功后对尚未固定指纹的主机做一次只到 `hostVerifier` 为止的拨号（不认证、不发凭据、不池化），把出示的 `{ keyType, fingerprint }` 写入 `pendingHostKeys`（`dsh-ssh.json`）与 `unpinnedHostKeys`，响应带 `hostKey: { state: 'pending', keyType, fingerprint }`；面板无需点「测试连接」即可显示可点击的「待确认指纹」，DSH 重启后从 `pendingHostKeys` 恢复。确认指纹（`/hosts/trust-key`）、忘记主机密钥、删除、改名、改 host/port 都会清理待确认记录；主机不可达或握手失败不阻止保存。
- **首次连接主机密钥改为人工确认**：未记录的主机密钥不再自动 pin，引擎拒绝握手并返回 `code: 'hostKeyUnpinned'` 与出示的 `{ keyType, fingerprint }`（不写存储、不发已保存密码、不武装重连）；用户在面板核对指纹后经 `POST /api/dsh-ssh-workspace/hosts/trust-key` 固定用户看到的指纹并重放原操作，之后指纹变化仍走 `hostKeyMismatch`；测试（probe）同样不 pin。`/ls`、`/mount` 等路由的错误体透传 `code` 与 `unpinned`，`unpinnedHostKeys` 表示已尝试连接但指纹尚未确认的主机。
- **主机密钥未确认时名下工作区置灰**：`/status.unconfirmedHosts` 列出没有已确认 `knownHosts` 记录的主机（尚未确认的与已「忘记主机密钥」的都算）；面板的已挂载工作区行与 DSH 侧栏的工作区 / 会话行随之变暗（`data-sshwsp-hostoff`，与已停用主机同一通道），主机卡与工作区行显示「待确认指纹」小标，只置灰不拦点击；确认指纹后自动恢复，忘记或确认后立即刷新、不等下一次轮询。
- **凭据主密钥可选迁入系统保险箱**：默认仍用 `dsh-ssh.key`（0600）加密；面板「设置 → 凭据保险箱」或 `GET/POST /api/dsh-ssh-workspace/vault` 可显式把 32 字节主密钥迁到 Windows DPAPI / macOS Keychain / Linux libsecret（`secret-tool`），读回校验后删除 `dsh-ssh.key`，也可迁回文件密钥。迁移只搬主密钥，`enc:v1:` 密文格式与已有密文不变，迁移全程在文件锁内完成，密钥只经子进程 stdin 传递。平台工具不可用或任一步失败时保留密钥文件并维持文件模式；OS 模式下读不到密钥时报 `VAULT_UNAVAILABLE` 拒绝访问，不生成新密钥覆盖密文；密钥不随 store 目录跨机迁移，换机需重新录入凭据。
- **单文件传输使用独立 SFTP 会话，并可选开启分片并发**：同一 SSH 连接上惰性建立传输专用 SFTP 会话（`transferSftp`），单文件上传/下载的字节流走该会话，目录/stat/发布元数据等控制操作仍在控制会话；传输会话打开失败明确报错并记诊断，不回退到控制会话，连接断开或会话损坏时两条会话一并清理重建。新配置 `transferConcurrency`（或 `engine.transferConcurrency`）默认 `1`（保持原串行行为），可配 `1`–`4`；开启并发后按偏移不重叠读写，进度与断点续传只按连续完成前缀推进，失败或取消停止派发新分片并把暂存收缩到连续前缀，写失败不自动重放整文件。
- **已存端口转发支持行内编辑与逐条自动开启**：已存映射可直接编辑远端/本地主机与端口（`POST /forward/save` 带 `id`），`id` 与创建时间不变；运行中的隧道先关后开，新配置绑定或打开失败时恢复旧配置并尝试按旧配置重开（恢复后仍失败返回 409、未知 id 返回 404，响应带恢复后的行与错误原因）。自动开启由全局开关改为每行 `autoStart`（`POST /forward/toggle` 支持 `{ id, autoStart }`）：旧全局偏好首次读取时在文件锁内一次性折算到已有条目并记迁移标记，此后启动与断线重连只打开「已启用且逐条自动开启」的行；`/forward/settings` 全局路由保留兼容但不再控制逐条自动开启。
- **反向转发首次对某主机端口打开前要求确认远端监听风险**：`ssh_workspace_reverse_forward` 首次对同一 `(alias, remoteHost, remotePort)` 建立监听前须经审批确认（明确提示远端主机将监听端口、网络可达者可能访问），拒绝、取消或审批服务不可用时不会打开监听；同一进程内确认成功的组合不重复询问。反向映射仍为临时隧道，不新增持久化。
- **主机可保存「默认目录」**：新建远程工作区时优先打开该目录；默认目录无法列出时回退登录目录并在对话框内提示。仅接受以 `/` 开头的远端绝对路径并拒绝控制字符，留空即清除；来自 `~/.ssh/config` 的主机仍从登录目录开始，面板不提供编辑。主机编辑器的默认目录可手输，也可在只选目录的浏览框中挑选，挑选只回填输入框，不会挂载工作区。
- **新建远程工作区的名称跟随与用户手改保护**：用户尚未手动输入名称时，工作区名称跟随所选目录名，根目录回退为主机别名；一旦在名称框输入，后续切换目录或主机都不再覆盖。
- **未归属主机的工作区显示与卡片提示**：主机记录已删除的 `ssh://` 工作区仍显示缺失主机标记，没有已存标题时以路径中的主机别名显示；路径行、卸载/删除/启用入口保持不变，不自动创建主机记录、不尝试连接。主机卡片的别名与标签带完整值 `title` 提示。

### 变更
- **端口转发移入「主机」tab、设置页改为四卡双列网格**：端口转发（表单、已存映射、临时隧道及指纹未确认时的首次信任卡）从「设置」移到「主机」tab 主机列表下方；「设置」在原有面板宽度（932px 内宽）与样式变量下排成四张 `2×2` 卡片（左上文件引用与浏览/查看偏好、右上本地会话 SSH 工具与传输策略、左下凭据保险箱、右下诊断报告与 findings），窄屏（≤760px）自动收成单列。切换四个 tab 的卡片圆角、标题字号与按钮尺寸保持一致。
- **主机卡片「最近使用」移到「开机自动连接」开关前面**：时间与自动开启开关并排放在卡片右上角同一行（窄面板下移到信息列下方同一行），不再夹在标签与密钥状态行之间。
- **主机编辑器改为横向宽表单、测试结果内联显示且私钥路径可浏览**：弹窗宽由 480px 调整为 840px（≤680px 窄屏自动退回单列），字段顺序为别名、主机地址（含端口）、认证方式（分段按钮替代下拉框）、用户名及凭据字段、备注、标签；输入项说明改为输入框内占位提示（placeholder），不再在下方另起提示行，两个连接开关的说明收进标题旁 `?` 气泡。默认目录与两个连接开关收进「高级选项」折叠区（默认收起，已存非默认值时编辑自动展开）。测试结果改在底部按钮栏左侧内联显示（绿点可连通 / 红点失败原因，表单改动后提示需重新测试），不再弹 toast。私钥路径右侧新增钥匙按钮，可打开本机私钥文件选择弹层（只读路由 `GET /local-browse` 列本机目录与文件名、不读文件内容，支持 `~/.ssh` 快捷跳转与父目录回退）挑选本机私钥回填。
- **凭据保险箱按钮移到标题行右侧并精简状态行**：设置里凭据保险箱的主按钮（启用系统保险箱 / 改用文件密钥）移到标题行最右侧；删除「系统保险箱可用」状态行，仅在系统保险箱不可用时显示不可用原因并置灰启用按钮。
- **凭据保险箱区块去掉「后端」行且提示只写当前系统**：设置里的凭据保险箱不再显示「后端：windows-dpapi 等原始标识」一行（保留系统保险箱可用性与不可用原因）；标题旁 `?` 提示中的系统保险箱名称按当前后端只显示 Windows DPAPI、macOS 钥匙串/Keychain 或 Linux libsecret 中的一个，不再三者并列。接口返回字段不变。
- **聊天里的远端 `ssh://` 链接可点开并在右侧预览**：此前提示词为避免跨主机歧义引导模型对非会话主机路径用反引号包完整路径，模型遇到同机不同别名也容易退回不可点的纯文本。现在 SSH 提示词（示例统一用中性 `build-host`）引导正文写「链接文字为文件名、链接目标为完整 `ssh://` 路径」的 Markdown 链接；插件只接管这类 `ssh://` 锚点的普通左键点击（不改写 DOM、不加自定义样式，外观保持宿主原生链接样式），按链接自带的准确别名与路径构造宿主会话文件资源地址，交给 DSH 原生右侧栏预览打开，跨主机别名不会开错文件。支持 `:行号` 与 `#L行号` 跳行；右侧栏预览不可用或失败时回退插件会话文件 tab，无法定位会话 id 时不拦截点击。工具调用参数仍传完整 `ssh://` 路径。
- **`workspace-write` 写入围栏扩展为会话授权根集合**：从「仅会话工作区根（外加同主机 `/tmp`）」扩展为同时核对会话远端附加目录（插件直接按会话跟随环境 `resources` 现算并核对挂载覆盖，写入后立即可用、不等会话下一轮）以及会话 `sandboxPolicy` 的 `additionalWritableRoots`（`extraRemoteRootsOf` 过滤非 `ssh://` 项、解析失败项与规范化后为 `/` 的根，如 `ssh://box`、`ssh://box/`）；跨主机目标只有显式命中该集合才允许，模型 `write` / `edit`（按第 5 参 `sessionId` 现查）、`ssh_workspace_transfer` 上传与面板文本写 / 改同源。会话附加根不写入宿主 `sandboxPolicy.resolve()` 返回对象，避免触发宿主本机文件沙箱对 `ssh://` 路径做 `realpathSync` 而误伤本地写入；远端落盘前 `realpath` 围栏仍只校验「挂载根 + 同机 `/tmp`」，未放宽。
- **文件树支持左键拖动文件或目录到其他目录**：拖到目录行后调用 `POST /rename` 的可选 `toDir` 保留原名移动；目标已存在、越界、只读、移入自身子目录与跨主机由服务端拒绝，批量中部分失败逐项汇总。已在目标目录中的项静默跳过；行菜单 / F2 的重命名仍只改名。
- **手写源码统一迁入 `src/` 并由统一构建产出 `lib/`**：宿主模块、浏览器 part（入口模块与各 chunk 源码）和编辑器引擎源码都收进 `src/`；`npm run build` 生成并校验整个 `lib/`，`npm run check` 串入 `check:lib`。浏览器 part 改为 esbuild 构建并 minify，CSS 模板串单独压缩；启动顺序由 `@source-order` 清单声明并双向校验。`lib/` 仍是提交入库的发布产物，宿主契约、发布内容与运行时行为不变。
- **许可证更换为 MITNC-1.0（MIT + NO CLAUDE）**：在 MIT 条款基础上排除 Anthropic, PBC 及其关联方、代表其行事的人员与自动化系统；`package.json` / `package-lock.json` 的 `license` 改为 `SEE LICENSE IN LICENSE`，两份 README 的许可证标识与徽章同步。该许可为 source-available，非 OSI 开源许可。
- **引导模型写远端文件优先用原生 `write` / `edit` / `apply_patch` 而非 shell 重定向**：系统提示与 `ssh_workspace_exec` 说明明确写出完整 `ssh://` 路径支持跨主机（已挂载）目标，并说明文件工具保留版本守卫、diff 卡片与 `workspace-write` 目录写入围栏；shell `>` / `tee` / `sed -i` / `rm` 仅用于必须跑命令的场景。工具参数与行为不变。
- **`allowLan` 主机候选的接口地址列表缓存 30 秒**：`serverHostCandidates` 不再每个请求调用一次 `os.networkInterfaces()`；TTL 内复用采样，过期或时钟回拨时刷新，Host 头校验行为与放行范围不变。
- **`ssh_workspace_exec` 超时改为转后台而不是杀掉远端命令**：在有任务注册表（jobs）与会话归属且 `timeoutMs` 为正数时，`timeoutMs`（默认 60000）成为等待预算——命令先登记为后台任务，预算内完成仍返回原有内联输出字段（任务列表保留一条已完成记录），超预算时不终止远端进程，返回 `jobId` 与 `promoted: true`（`timedOut: false`、`exitCode: null`），可用 `job_output` 取输出、`job_kill` 停止；等待期间调用方取消仍会终止任务。无 jobs、无归属或 `timeoutMs` 非正数时保持原内联执行与超时终止（`timedOut: true`）；`run_in_background: true` 行为不变。预算内完成的任务保留在列表里可见，不在后台静默消失。

- **面板源码瘦身**：`src/client/panel/panel.js` 把连接行合并、设置区子组件等纯搬运到 `panel/helpers.js`（不新增 chunk，文件降到 2000 行以内）。
### 修复
- **主机卡片「就绪 · 认证 · 来源」一行对齐**：状态胶囊与后面的圆点分隔符、认证方式、来源文本按垂直中心对齐，修掉胶囊带内边距导致相邻文字偏上的问题。

- **标签最多 7 个与主机卡 / 端口转发按钮排版适配**：标签去重后最多保留 7 个（输入提示同步注明，存储层同样截断）；主机卡带长备注与标签时，信息列改为 260px 弹性基准在列内折行，避免 5 个操作按钮被挤到独占一行右侧，并小幅放宽卡片内标题/地址/备注/标签/底部信息各行的上下间距与标签、按钮间距；端口转发行内编辑的状态胶囊与「保存」「取消」包进独立容器统一靠右对齐。
- **标签中文逗号粘连与备注超长无上限**：标签输入和存储规范化同时按中英文逗号 `,` / `，` 切分并去空白、去重，避免中文逗号把多个标签粘成一个；备注（`description`）上限 70 字（编辑输入框 `maxLength: 70` 并显示提示，存储层按 Unicode 字符截断保护）。
- **编辑主机标签未写盘修复**：`mergeEntry` 补上 `tags` 合并，编辑已有主机修改或清空标签现在会持久化；保存路由仅在请求携带 `tags` 时改写标签，未携带时保留原值（非数组值按 400 拒绝）。
- **端口转发行内编辑布局与原地更新**：编辑表单按「本机地址 + 本地端口 → 主机别名 + 远端地址 + 远端端口」顺序排布并收窄主机输入框宽度（原先未限宽导致 100% 宽度逐行折行）；编辑态只保留状态胶囊、「保存」「取消」，去掉表单内重复的「自动开启」（改用行上开关，编辑保存不再触碰 `autoStart`）；携带 `id` 保存原地更新同一行，不新建映射。
- **远端会话下 `bash` / `pwsh` 的 `workdir` 不再因拼写掉回本机执行**：`resolveRemoteShellWorkdir()` 统一判定执行世界——`ssh://` 拼写先把 Windows 反斜杠折成 `/` 再解析（修复宿主拼出的 `ssh://box/ws\sub`），远端会话下的裸 POSIX 绝对 `workdir`（如附加目录 `/srv/other`、`/tmp`）归会话主机并词法规范化 `.` / `..`；本机直通前缀命中、相对路径、盘符、UNC 与 `local:` 仍走本机执行器。会话主机取自 `sandboxPolicy.workspaceRoot`，缺席时按 `DSH_SESSION_ID` / `sandboxPolicy.sessionId` 查 sessions 记录；无远端会话 cwd 时行为不变。
- **Windows 宿主下模型传完整 `ssh://` 或相对 `workdir` 给 `pwsh` / `bash` 不再被宿主拼坏**：Windows 的 `path.isAbsolute` 不认可 `ssh://`，`bash` 会把完整 `ssh://` `workdir` 拼到会话 cwd 后（`sessionCwd\ssh://…`），`pwsh` 的 `path.resolve` 则把相对 `workdir` 拼成本机盘符路径（`…\ssh:\<别名>\…`）；shell 缝入口识别这两类宿主改写并还原内层 `ssh://` 目标或别名后路径（仅限远端会话，词法 `.` / `..` 按 POSIX 归一），不再 `cd` 进字面量 `ssh:` 目录或误落本机。
- **`workspace-write` 越界写入的拒绝文案改为原生单次升权语义**：同主机与跨主机的范围拒绝不再要求模型切换整个会话模式，改为提示本次调用带 `sandbox_permissions: "danger-full-access"` 与 `justification` 单次重试（审批后仅对该次调用生效，会话模式不变），并保留在「编辑工作区」保存并挂载目录的持久授权路径与「目标仍须在已挂载根内」的边界说明；`ssh_workspace_transfer` 等自有出口同样露出该指引。
- **远端会话的原生 `apply_patch` 与 `edit` 走远端文件系统**：`ctx.fs` 补接管 `patchText`、`deleteFile`、`moveFile`、`writeBytes`（合计 19 个方法），模型用 `apply_patch` 修改 / 删除 / 移动远端文件不再落到本机后端；补丁匹配与宿主规则一致并保留 CRLF 换行。`deleteFile` 的模式参数位于第 4 个形参，`deleteFile` / `moveFile` 删除源前同样过父目录 `realpath` 围栏。本机与远端之间的 `moveFile` 明确拒绝（跨世界搬文件用 `ssh_workspace_transfer`），远端到远端（含跨主机）移动支持；目标已写入而源删除失败时按宿主契约返回 `sourceDeleted: false`。`editText` 修复把 `{ version }` 版本守卫误当字符串比较导致正常编辑被拒（`FS_STALE_VERSION`）的问题。
- **修复远端附加目录保存后立即写入报 `FS_OUTSIDE_WORKSPACE`（超出挂载工作区）**：根因是目录选择弹层关闭（`open` 变 false）即卸载内层流程并释放租约，导致刚选中的目录在点击「保存」提交前就提前摘掉挂载根，而保存提交后没有立即补挂对账。改为由外层「编辑工作区」弹窗生命周期的 slot 包装组件统一持有租约 token、在弹窗真正关闭时统一释放一次并触发对账（保存后保留并补挂已提交目录，取消则立即回收未保存目录）；服务端同时监听 `workspace` 域 `domain/changed` 在持久化提交后立刻对账补挂环境 `resources` 中缺失的挂载根，不再依赖浏览器卸载请求或周期清扫。选择并关闭弹层期间目录保持挂载。
- **主机编辑弹窗的测试结果改为 toast**：表单底部的内联测试状态行改为通过 `reportToast` 弹出（成功绿色「可连通（N ms）」/ 失败红色带服务端原话，校验失败同样以 toast 提示），长表单无需滚动即可看到结果；已记录主机密钥不匹配仍保留表单内的 `HostKeyMismatchCard`，并移除不再使用的 `.sshwsp-probe-*` 样式。端口转发行「待确认指纹」链接改用状态标签的小字号（`--sshwsp-font-2xs`），不再被 `.sshwsp-linktext` 的 `font: inherit` 放大。
- **测试连接只做测试，不再拦指纹确认；「待确认指纹」可点击弹窗确认**：主机卡片「测试连接」与主机表单「测试」不再因首次主机密钥未确认而拒绝或显示确认卡——`probeDescriptor` 对未记录密钥仅在本次探测接受且不 pin，并把已存主机出示的指纹记为待确认（`pendingHostKeys` / `unpinnedHostKeys`，面板随状态刷新显示「待确认指纹」；忘记密钥后再测试会重新出现），已记录指纹不匹配仍拒绝；`/test` 的已存主机分支改用探测（不池化、不 acquire/forget）。面板主机卡片与端口转发行把「待确认指纹」渲染为下划线可点击文本，点击弹出 `HostKeyTrustDialog` 确认指纹（确认后 pin 并刷新）；诊断 findings「去确认」改为打开该弹窗。
- **首连确认卡片不再被弹窗裁掉，面板「待确认指纹」真正生效**：`HostEditor` 的表单放进独立的 `.sshwsp-dialog-scroll` 滚动容器，首次连接主机密钥确认卡片在窗口高度不足时可滚动到达；`/status` 补发 `unpinnedHostKeys`，面板对尚无连接记录的主机也建行并标记「待确认指纹」，从而隐藏红色拒绝原文（此前字段缺失，卡片仍显示英文失败文本）。补 `routes-smoke` 与 `hostkey-recovery-smoke` 断言。
- **首连主机密钥未确认只显示指纹确认卡片**：测试连接、保存、目录浏览 / 挂载、新建远程工作区、已存端口转发的保存与开启、主机卡片立即重连、启用已停用工作区遇 `hostKeyUnpinned` 时只显示 `HostKeyFirstTrustCard`，不再并列显示红色失败文本或错误 toast；面板主机卡片与转发行显示「待确认指纹」并隐藏拒绝原文，确认后 pin 并重放原操作。文件树行菜单「挂载为工作区」只给出去面板确认指纹的指引（保留重试）；指纹不匹配仍保留原错误文案与错误提示。`/hosts/reconnect`、`/forward`、`/forward/save`、`/forward/toggle` 及数据面路由的失败响应同步透传 `code` 与 `unpinned` / `mismatch` 字段（状态码与错误消息不变）。
- **诊断 WARN 不再显示为红色**：诊断圆点改为 `ok` 绿、`warn` 黄、`unknown` 灰；报告里 `NOT PINNED` 行与面板 findings 徽章随 WARN 变黄，`host-key` 告警文案改为「首连被拒，请到远程工作区面板点击待确认指纹确认」，面板 findings 行新增「去确认」按钮（跳转主机页并打开指纹确认弹窗），`ssh_workspace_status` 的告警文本同步；指纹不匹配（`failed`）仍为红色。
- **SFTP 错误分类以错误 `code` 为准**：`fsCodeOf` 先按 SFTP 状态码（2 / 3）与 errno 字符串（ENOENT / ENOTDIR / EACCES / EPERM / EROFS）查表映射，消息文本正则仅作未识别 code 时的末级回退；非英文 locale 的 sshd 下不再把「不存在 / 权限不足」退化为 `FS_IO_ERROR`。
- **兼容 DSH 0.4.0-alpha.1 的 workspace domain v3 与执行宿主工具契约**：`workspaceEntityPath` 同时解析 v2 `entity.path` 与 v3 `defaultEnvironmentId` 指向的环境主目录，启动恢复挂载、会话归属回收、面板工作区列表与挂载/卸载/启用、工具查重及 `domain/changed` 重播不再静默失效；11 个 `ssh_workspace_*` 工具声明 `host: 'independent'`，执行宿主会话下不再被 `HOST_UNSUPPORTED` 提前拒绝。

- **测试连接改为握手级探测，不再发送凭据**：`POST /test` 只完成 TCP + SSH 握手与主机密钥校验后立刻断开，不做 SSH 认证、不发送密码 / 私钥及其口令 / agent、不回答 keyboard-interactive，也不触碰连接池；未确认指纹仍接受且不 pin，已存主机把出示的指纹记为待确认（表单草稿不建记录），已记录指纹不匹配仍返回 `hostKeyMismatch`。测试成功只证明可达与主机密钥状态，不证明密码或私钥有效（凭据错误或缺失不会让测试失败，实际连接才报认证失败）。ProxyJump 跳板仍需用跳板凭据认证：未确认跳板指纹在握手阶段拒绝并返回 `hostKeyUnpinned`、不发送跳板凭据，并把跳板出示的指纹记为待确认，已确认跳板才建立隧道，目标仍不发送凭据。
- **主机密钥类型校验接受证书与 FIDO 名称**：`trustHostKey`、待确认记录写入与 `POST /hosts/trust-key` 共用 `isValidHostKeyType`，允许 OpenSSH 证书（如 `ssh-ed25519-cert-v01@openssh.com`）与 FIDO（如 `sk-ssh-ed25519@openssh.com`）等含 `@ . + _ -` 的算法名；空白、控制字符、`/`、`..` 与超长名称仍拒绝。
- **确认指纹只接受当前待确认的那一个**：`POST /hosts/trust-key` / `trustHostKey` 要求该别名存在待确认记录且 `keyType`、`fingerprint` 都与记录一致，否则返回 `409`（`HOST_KEY_NOT_PENDING` / `HOST_KEY_PENDING_MISMATCH`）并记 `host-key` 诊断；不能再 pin 一个服务器从未出示过的指纹。别名解析失败仍允许 pin，但原因写入诊断。
- **保存主机等待指纹捕获最多 1 秒**：`POST /hosts/save` 最多等 1 s 就返回，超时后捕获继续在后台完成并把指纹写入待确认（下一次状态刷新可见）；不可达、指纹与记录不一致、已有记录等原因写入诊断环（`host-key` / `degraded`）而不再静默丢弃。捕获完成前若该别名已被确认、忘记或删除/改地址，过期结果按代际丢弃并记诊断。
- **重连失败恢复主机密钥字段**：`retryNow` 失败返回原始错误，`POST /hosts/reconnect` 的失败体重新并入 `code` 与 `unpinned` / `mismatch`，面板立即显示指纹确认卡片；`reconnectAction` 收到待确认拒绝时立即刷新状态，「待确认指纹」不再等轮询。
- **面板指纹流程清理**：删除 `pendingTrust` 的 `reconnect` 死分支与无人读取的 `conn.unpinned`；`HostKeyTrustDialog` 确认后清掉该主机过期的首连卡片；`showTrustDialog` 查不到待确认行时提示「该主机当前没有待确认的主机指纹」而不是无反应。
- **文件树提示对齐**：行菜单「挂载为工作区」在指纹未确认时提示「连接或挂载该主机并确认指纹」；拖动移动全部为无操作时提示「已在该位置，无需移动」。
- **信任决策记入诊断环**：新增 `host-key` 诊断种类记录指纹捕获、确认、确认被拒与忘记等决策（不进入 `degraded`，不改变诊断 verdict 颜色）；待确认写失败仍记 `degraded`。
- **发布工作流补齐入口检查**：`release.yml` 发布前运行 `check:lib` 与 `check:client-map`。
### 测试

- **补边界单测与首连确认覆盖**：新增 `tests/core/shared-smoke.mjs`（`shellQuote` 经 `sh printf` 往返、`escapeRegExp` 等）；`protocol-smoke` 补 `/../..`、`/a/./b/../`、`//` 与不完整尾拼写；`ssh-config-smoke` 补 `Match all` 归属、`Host a !a` 全否定与含正则元字符 alias；`remote-fs-smoke` 补 `fsCodeOf` 表驱动；`hostkey-recovery-smoke`、`host-intent-smoke`、`jump-tunnels-smoke`、`fake-transport-smoke`、`routes-smoke` 补首连确认、trust-key 路由与缓存断言；`hostkey-recovery-smoke` 另补 `pendingHostKeys` 持久化、重启恢复、确认清理与畸形记录丢弃，`routes-smoke` 补保存时捕获待确认指纹及其响应形状。
- **补齐审查遗留的边界 / 属性 / 故障注入测试**：`protocol-smoke` 补路径归一化定种幂等属性与 `isDetachedTarget` 嵌套矩阵；`ssh-config-smoke` 补 `Match` 表驱动组合（多值空白分隔、逗号速记含否定、`exec` 拒绝）并钉住 `Host a,b` 的空白切分现状；`reconnect-smoke` 补 jitter 上下界与 `maxDelayMs < baseDelayMs` 修正；`connection-lifecycle-smoke` 补恰好 4 MiB body 与谎报 `Content-Length`；`exec-stream-smoke` 补 2 MiB 多字节字符截断（尾字符冲成 `U+FFFD`）与传输中途死亡的 `outcomeUnknown` 传播；`store-secrets-smoke` 补 store 文件原子写入后 0600 保持（win32 跳过）。
- **补主机密钥与探测覆盖**：断言证书/FIDO 类型可确认并重连、`trust-key` 仅在待确认指纹匹配时成功（`409`）、重连失败体带主机密钥字段、保存捕获超时与过期捕获竞态、忘记密钥后测试重新记录待确认指纹（跳板未确认时测试拒绝并记录跳板待确认），以及测试连接对未确认/已确认/密码错/私钥口令/跳板各场景的认证尝试数均为 0；`client-shape` 两处易碎源码切片加固。
- **补 `ssh_workspace_exec` 超时转后台覆盖**：预算内完成、超预算提升后仍能取输出与取消、显式后台立即返回、无 jobs / 无归属 / 非正预算回退内联超时、外层中止清理 timer 与监听器，以及 `promoted` 的 output schema 投影与 render 文案（`transport` 102 项、`tool-results` 42 项）。
- **归档测试补 ZIP data descriptor 字节级断言**：断言标志位 bit 3、可选签名 `0x08074b50`、CRC 与压缩/原始大小、ZIP64 8 字节字段，以及描述符与后续本地头/中央目录的衔接；同时验证剥离可选签名后的描述符能被独立读者接受。只覆盖归档格式校验，不改变运行时行为，也不涉及加密、压缩算法扩展或流式解压。
- **归档测试接系统 `unzip -t` 外部校验，CI 确保 `unzip` 存在**：Python `zipfile` 继续做 `testzip` 与逐条内容哈希核验，系统 `unzip -t` 做第二道外部读取校验；本地缺 `unzip` 时明确 SKIP（记为 partial），`CI=true` 缺 `unzip` 时直接失败，CI 工作流在 `npm test` 前确保安装 `unzip`。外部工具只用于测试，不新增运行时依赖，不改动传输层 SHA-256 校验。
- **反向验证脚本修正源码路径并补描述符变异**：`reverse-verify-archive.mjs` 的变异目标从过时的 `lib/` 路径改为测试实际读取的 `src/` 源码锚点（传输模块与浏览器 part 同步对齐），新增描述符丢签名、错 CRC、错压缩大小与去掉 bit 3 四个变异；脚本仍需手动串行运行，不进 CI。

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
