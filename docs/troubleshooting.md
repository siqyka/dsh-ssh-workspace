# 排查与常见问题

按「你看到什么」排：错误码 → 像权限的报错 → 整个工作区 → 会话 / 附件 → 面板 → 连接 → 旧报错 → 限制。

## 一、错误码

远端文件错误来自 `FsError`（`src/fs/remote-fs.js`）；面板侧另有 `SSHWSP-E-*` 诊断码。

| 错误码 | 判据 / 处置 |
| --- | --- |
| `FS_OUTSIDE_WORKSPACE` | 写入不在任何挂载根下、也不在该主机 `/tmp` 下；升权无用，先 `mount`。写前对父目录做服务器 `realpath`，符号链接越界同拒 |
| `FS_SANDBOX_DENIED` | `read-only` 下远端 write / edit；`workspace-write` 要求目标在会话自己的工作区、会话远端附加目录（环境 `resources` 中已挂载的 `ssh://` 项）或 policy `additionalWritableRoots`（不含根 `/`）、该主机 `/tmp`；模式字符串不认识也回此码。策略解析失败同码（`sessionPolicyOf`）；`ctx.fs` 的 write / edit 只认 `sandboxPolicy.mode` |
| `FS_NOT_FOUND` | 目标不存在 / 非法远端路径；查拼写 |
| `FS_PERMISSION_DENIED` | 远端账号权限不足，或工作区已停用（文案带 `the remote workspace is detached`） |
| `FS_STALE_VERSION` / `FS_NOT_OBSERVED` | 并发改 / 未读先写；重读再写 |
| `FS_AMBIGUOUS_EDIT` / `FS_EDIT_NOT_FOUND` | `old_string` 不唯一 / 未命中；收窄或用 `replace_all` |
| `FS_NOT_TEXT` | 非严格 UTF-8（`new TextDecoder('utf-8', { fatal: true })`）；NUL 扫描 `read` / `streamText` 只看前 8 KiB（`BINARY_SAMPLE_BYTES`），`edit` 扫全文件。预览另走一条（嗅 BOM，收 UTF-16LE/BE 与 GB18030），预览能看、`read` 报此码属正常 |
| `FS_TOO_LARGE` | 超读取上限；用远端命令查看，不要整读 |
| `FS_TOO_MANY` | 同时监视目标达 **64**（每棵展开的目录树占一条轮询或一个 `inotifywait` 通道）；关一个再开一个 |
| `FS_NOT_REGULAR_FILE` / `FS_NOT_DIRECTORY` | 类型不符：对目录 read / 对文件 listDir |
| `FS_ABORTED` | 调用方 signal 中止；重试 |
| `FS_IO_ERROR` | 其它 SFTP 失败：服务端报错 / 连接中断 |

## 二、五种「像权限问题」的报错

都指向接缝没装、根不对或模式不对；改 ACL、提权都不管用。

| 报错 | 判据 | 处置 |
| --- | --- | --- |
| `FS_PERMISSION_DENIED` + `the remote workspace is detached` | 工作区被 `detach` | 面板「启用」或 `ssh_workspace_enable` |
| `FS_SANDBOX_DENIED` | `read-only`，或 `workspace-write` 越界（目标不在会话主根、会话远端附加目录、`additionalWritableRoots` 或同机 `/tmp`） | 切 `workspace-write` / `danger-full-access`；确认目录已在「编辑工作区」保存、已挂载且未停用；越界先 `mount` |
| `FS_OUTSIDE_WORKSPACE` + `outside every mounted remote workspace` | 不在挂载根、也不在该主机 `/tmp` 下 | 先 `mount` |
| `EXECUTOR_UNAVAILABLE: … only git and ripgrep (rg) are supported over the remote subprocess bridge` | dsh-ops 把会话 `ssh://` cwd 交给本机 worker | 换入口：远端用 `exec` / `shell`，见第六节 |
| `invalid workdir: must be an existing directory` | 带 `ssh://` workdir 的 `ops_bash` | 同上 |

接缝本身（看 `ssh_workspace_status` 的 `seams[]`）：

| 报错 | 判据 | 处置 |
| --- | --- | --- |
| `windows-acl workspace and temp directory resolution failed: … realpath 'C:\…\ssh:\…'` | 被 realpath 的是 `ssh://` 拼写，Windows 当驱动器相对路径拼到 cwd（ACL 问题是 `EPERM`） | 看 `PATCH-sandbox` 的 `installed` / `failed` / `absent`；绕过用 `danger-full-access` 或 `exec` |
| `failed to ensure project directory "ssh://…": … mkdir 'C:\…\.dsh\profiles\…\ssh:\…'` | 宿主建会话前要 `mkdir` 一次 cwd，落在本机 | `PATCH-fs` 必须 `installed`；一条都没有＝插件没激活。修好**必须重启 DSH** |
| 侧栏「文件」树显示「远程工作区 读取失败：path must be an absolute path」 | 宿主原生 `workspaceFiles` 授权器只认本机 POSIX / 盘符路径，收到 `ssh://` 后先拒；需 `PATCH-workspace-files` 接缝桥接 | 看 `seams[]` 里 `PATCH-workspace-files` 是否 `installed`（`failed` 多为宿主改了 `location` 参数位置）；升级或重启 DSH |
| `SEAM NOT INSTALLED: PATCH-… — shape mismatch: …` | 服务在、方法在，参数位置变了 | 升级插件，或把 `@deepseek-ai/*` 降到 `peerDependencies` 范围 |
| `SEAM NOT INSTALLED: PATCH-… — shape unverified: …` | 形状读不满（Proxy 包成 `[native code]`） | **不是报错**，接缝照常工作；只看有没有 `failed` |

`unprobeable` 不关接缝。掉线范围：`PATCH-fs`＝远端文件不走 `ctx.fs`；`PATCH-sandbox` / `PATCH-subprocess` / `PATCH-shell` / `PATCH-terminal` / `PATCH-ptc` / `PATCH-shell-discovery`＝对应入口仍按本机路径；`PATCH-workspace-files` 未装＝宿主原生侧栏文件树在 `ssh://` 根上仍报 `path must be an absolute path`。`exec` 与持久 `shell` 不经接缝。

> 本部署 `ctx.logger` 没有出口（无 console exporter）。看 `status` 的 `seams` / `events` / `diagnosis`。

## 三、「一整个工作区都在报错」

先确认是否被停用。`unmount` 默认 `detach`：记录与会话保留，该路径下读写、列目录、变更监视、执行、终端、glob / grep / git、传输全被拒。判据：文案带 `the remote workspace is detached`，且只在没有别的根服务这条路径时出现（父目录已挂载、子目录被单独停用的嵌套情形照常可读）。

```
cannot access "ssh://myserver/home/user/project/src/app.ts": the remote workspace is detached
(re-enable it in the panel or with ssh_workspace_enable)
```

恢复：面板「启用」或 `enable`（默认同时恢复归档会话）。码是 `FS_PERMISSION_DENIED` 而非 `FS_SANDBOX_DENIED`。SSH 连接本身（`test`、目录浏览、端口转发）不受影响。

### 「仅可查看」挡写入，也挡命令

`read-only` 下远端 write / edit 以 `[sandbox: file access denied under read-only mode]` 被拒。命令同样被拒：`exec`、`shell`、workdir 落远端的 `bash` / `pwsh` 返回自述原因的文案而非 `[sandbox: …]` 标记（内核边界跨不过 SSH），文案写明「切到 workspace-write 或 danger-full-access」。读不受影响。

| 你看到的 | 真实原因 | 怎么办 |
| --- | --- | --- |
| `[sandbox: … under read-only mode]` | 会话模式仅可查看 | 切 `workspace-write` / `danger-full-access` |
| `cannot run a remote command …: the session sandbox mode is "read-only"` | 同上，目标是命令 | 切模式；插件工具没有 `sandbox_permissions` 字段 |

其余两种（`FS_OUTSIDE_WORKSPACE`、`FS_PERMISSION_DENIED` + detached）见第二节。

### 编辑工作区保存了附加目录，模型写仍报 `FS_SANDBOX_DENIED`

| 可能原因 | 判据 | 怎么办 |
| --- | --- | --- |
| 目录未保存或挂载根已被回收 | 只选路径未点「保存」，或取消保存后被租约对账摘根；会话附加目录只授权仍被挂载根覆盖的目录 | 在「编辑工作区」点「保存」；必要时 `ssh_workspace_mount` 确认已挂载 |
| 停用主机 / 已停用（detached）目标 / 根路径 `/` | 停用主机目录不授权；落入停用目标的目录不授权；`ssh://box` 归一成 `/` 被硬剔除 | 先启用主机或 `ssh_workspace_enable`；改选具体子目录 |
| 模型用了裸相对路径 | 会话 cwd 不变，`Other directories` 只列完整 `ssh://` 路径；裸相对名仍解析到会话主目录 | 让模型用完整 `ssh://<别名>/<路径>` 写附加目录 |
| 跨主机目录不在会话跟随的环境中 | 跨主机授权要求该目录出现在会话跟随环境的 `resources` 中 | 确认已为当前工作区在「编辑工作区」保存该跨主机目录（保存并挂载后立即生效） |
| 落盘前 `realpath` 挂载根围栏 | 词法上在授权根内，但目标（或父目录）的 `realpath` 逃出挂载根集合与该主机 `/tmp` | 检查符号链接落点，或先挂载真实目录 |

`workspace-write` 的授权根只是词法范围；`realpath` 围栏仍只查「挂载根 + 同机 `/tmp`」，不因附加根或跨主机授权额外放宽。另：面板条目路由（`mkdir` / `rename` / `delete` / `create-file`）与浏览器 `/upload` 不核对 `workspace-write` 范围（既存边界），它们的拒绝原因不是 `additionalWritableRoots` 未命中。

## 四、打开远端会话报「历史加载失败」

```
历史加载失败：failed to project session "session-…": [ { "code": "custom", "path": [], "message": "Invalid input" } ]（gateway/internal）
```

不是会话损坏，不用删缓存，只发生在 `cwd` 是 `ssh://…` 的会话上。

根因：`@deepseek-ai/dsh-working-directory` 的 `refine(isAbsolute)` 按值捕获了 `node:path.isAbsolute`，对 `ssh://host/path` 返回 `false`（`syncBuiltinESMExports()` 只影响读取绑定）。插件侧 `src/patch/patch-projection.js` 把该单元已注册的 schema 换成惰性判定（`ssh://` 放行，其余走原 schema；按宿主代次放宽 0.2.x 的两个 schema 或 0.3.0 擦除副本里的 `wire.viewSchema`）。没装插件时看到它，才说明会话真带着宿主无法解释的 `cwd`。

登记为 `UPSTREAM-1-working-directory-isAbsolute`。DSH 改成 `refine((value) => isAbsolute(value))` 后插件自动停止打补丁并报 `probe: 'fixed'`；判据看 `status` 的 `upstreamWorkarounds` 出现 `upstream workaround OBSOLETE: UPSTREAM-1-…`。

**手工验证**：`DSH_SSH_WORKSPACE_DISABLE_UPSTREAM_WORKAROUNDS=1` 重启 DSH，打开一个 `cwd` 是 `ssh://` 的存量会话——历史正常加载＝上游已修好；仍报此错＝补丁仍在承重（跳过以 `probe: 'disabled'` 出现在 `upstreamWorkarounds`）。

### 预览里出现两个 `ssh://`

```
ssh://qiyk/home/qiyk/test/ssh://qiyk/home/qiyk/test/apikey.txt
文件不存在，可能已被移动或删除
```

宿主浏览器侧的 `isAbsoluteWorkspacePath()` 只认 POSIX `/a/b` 与 Windows 盘符/UNC，`ssh://…` 被当成相对路径，`resolveWorkspacePath()` 于是把它拼在会话目录后面。插件折叠后读取（`protocol.js` 的 `unfoldRemoteSpelling()`，在 `remote-fs.js` 的 `remoteSourceOf` / `remotePartsOf` 里生效）与显示（`client.marks.js` 加 `alias@` 分隔符之前）都取最内层拼写，所以预览、工具卡链接与路径标签都正常。这不是上游缺陷，不登记 upstream workaround。

## 五、`ssh://` 会话里附件读不到（ENOENT）

```
cannot read "ssh://myserver/Users/me/.dsh/attachments/v1/files/…": not found
```

路径被拼成 `ssh://<alias>/<本机绝对路径>`，说明被当远端路径去 SFTP 查了。附件在运行 DSH 的本机 `$DSH_HOME/attachments`，远端会话需本机路径直通；默认放行 `$DSH_HOME/attachments` 与 `$DSH_HOME/plugins`。查三件事：路径确实以本机 `$DSH_HOME` 开头；`localPassthrough` 的前缀不能是相对路径、`ssh://` 拼写或未知变量（`false` / `[]` 关掉直通，改完重启）；`$DSH_HOME` 本身不接受，用它的子目录。

### `@` 引用的本机路径

`@F:\123.txt` 不是 attachments 副本，宿主只把路径文本插进提示词；插件从 `user/message` 事件恢复引用，只接受 Windows 盘符 / UNC，整个 `$DSH_HOME` 即使被点名也拒。仍报 not found 时：拼写确实是盘符或 UNC（`F:\x`、`\\server\share\x`；`@/tmp/x` 与 `@src/a.js` 按设计仍是远端 / 工作区路径）；消息在插件激活之后发出；引用表上限 **256** 条。

平台边界：

- **Windows 上 `@/home/me/x.md` 读不到**：`@` 只收该主机上有本机含义的拼写（Windows 收盘符与 UNC，POSIX 收 POSIX 绝对路径）；裸 POSIX 在 Windows 上始终按远端解释，面板回退开关也不生效。
- **POSIX 上 `@/Volumes/SSD/x.md` 读不到**：两边都合法，默认按远端。写 `local:/Volumes/SSD/x.md`（前缀大小写不敏感，0–3 个 `/` 都收），或勾「远端不存在时回退本机同名文件」（默认关闭，回退内容末尾带 `[ssh-workspace] 注意：远端不存在 …`）。

未启用的前缀明确拒绝并报 `FS_PERMISSION_DENIED`——拼写对、授权不对。回退只覆盖读与其元数据：`stat` / `lstat` / `readText` / `streamText` / `readBytes`（含 `read_image`）；`stat` 必须一起回退，否则宿主先 `resolve` 再 `stat` 就判不存在。写、`glob`、`grep`、列目录只走远端。

### 两种 not found 文案

- `…the host copy "<path>" is missing as well…` —— 回退试过，两边都没有；只有显式 `${scheme}:<绝对路径>` 能钉住一次本机读。
- `…this path was read on the remote host only…` —— 回退没资格试（开关没开，或拼写没进表）。POSIX 多一句「或勾回退开关」，Windows 没有这句。

装饰过的 not found 多半到不了模型眼前：宿主 `read` 先 `resolve` 再 `stat`，`stat` 返回 undefined 就抛自己的 `cannot read "<displayPath>": not found`——插件文案只在 `streamText`、`readBytes`、预览的 `readText` 与 `lstat` 上可见。

## 六、直通了，为什么还是读不到

读到 `EXECUTOR_UNAVAILABLE` 最容易误判：直通只在 `ctx.fs` 这一层接管路径。宿主官方 `read` / `write` / `edit` / `read_image` 与 `node:fs` 都经过它；不经过 `ctx.fs` 的读取碰不到直通。

| 入口 | 结果 |
| --- | --- |
| `ctx.fs` 的 `resolve` / `readText` / `stat` / `readBytes` / `streamText` / `listDir` / `contains` | 全部落到本机后端 |
| dsh-ops 的 `inspect_local_file` / `read_files` / `glob` / `grep` | `EXECUTOR_UNAVAILABLE: … only git and ripgrep (rg) are supported over the remote subprocess bridge` |
| 带 `workdir` 的 `ops_bash` | `invalid workdir: must be an existing directory` |

dsh-ops 把会话 cwd 原样交给本机 `dsh-ops-worker.exe`，而远端桥（`src/patch/patch-subprocess.js` 的 `remoteCommandFor()`）只放行 `git` 与 `rg`；worker 的 `Path::new(root).is_absolute()` + `canonicalize` 也消化不了 `ssh://`。

所以换入口：读远端用 `exec` / `shell`；读本机文件用 `transfer` 上传到该主机 `/tmp` 再读。远端的 `read` / `glob` / `grep` 不受影响。

### 配好的 `file:` 突然不生效

上一版允许 `file` / `sftp` / `dsh-app` 与 1–2 字符名字作前缀，这一版全拒：`file:///` 正是插件为远端路径写出的 URI，`c:` 会和 Windows 盘符抢同一段文本。存量旧值读回时降级到默认前缀，面板「文件设置」卡顶部出现

> 已保存的前缀 `file` 现在不可用（…），当前生效的是 `local`；请重新保存以确认。

来自 `passthrough.schemeWarning`（`{stored, effective, code, message}`）。重新保存一个合法名字（≥ 3 字符）即完成迁移——只有重新保存才写穿 `dsh-ssh.json`。换名之后旧前缀拼写（如 `file:/x`）会按远端相对路径解释，需一起改。

### macOS 上 `@` 点了却读不到本机同名文件

原因是大小写：APFS 默认大小写不敏感，插件在 darwin 上不折叠。`@/Volumes/SSD/x.md` 被点名、模型写 `/volumes/ssd/x.md` 不是同一引用，回退闸门判 false。自救：用 `local:/Volumes/SSD/x.md`，或把 `@` 拼写改成与文件一致。

## 七、「变更请求」面板空白

### 7.1 报了 `cannot run "…DeepSeek Harness.exe" with a remote cwd`

现象：下半部「最近提交历史」空白或停在旧数据，上半部「本地变更」空白。不是命令问题，也不是远端少 git。

根因：面板每次测量都 `runGit()`（先 `ctx.sandbox.confine()` 再 `ctx.subprocess.spawn()`）。`workspace-write` / `read-only` 下 Windows 的封闭实现把 argv 包成 `[<runner.js> …, '--', git, …]`，前缀是 `process.execPath`（打包版即 `DeepSeek Harness.exe`）；远端桥 `unwrapSandboxArgv` 只认 `node*` / POSIX launcher，没剥包装就撞白名单。修复：`src/patch/patch-subprocess.js` 的前缀识别加上与本进程 `process.execPath` 同名的打包可执行文件（另加 `electron` / `electron.exe`），且必须在 `--` 之前看到沙箱命名空间才当包装。bash / 非 git、rg 照旧拒绝。

> 服务端改动（`src/`），必须重启 DSH；刷新页面不会加载新桥代码。

### 7.2 `events` 里有 `not routing plain path … more than one mounted root`

现象：文件确实在主机上（`git status` 能看到），上下两半都空。根因：面板算变更靠 `git`，cwd 是普通远端路径；普通路径没有主机信息，插件只能拿已挂载根匹配，两个根都包含它就判不出是哪台机器。常见来源是同一台机器挂了两次：宽根（`…/test`）加嵌在里面的工作区（`…/test/dsh-ssh-workspace`），用了两个别名。

现状：候选根各经宿主 store 解析成 `user@host:port`，全部一致时按最长前缀取最深的根；任何一条解析不出或地址不同，仍保留旧行为。真两台机器共享同一拼写时没有安全答案——改名或去掉一个挂载。

自查三步：① `events` 里还有没有 `not routing plain path`；② 两个别名的 `address` 是否相同；③ 面板显示的是整棵工作树快照（临时 index 上 `git add --all` → `write-tree` → `diff-tree`），`??` 未跟踪文件本来就在「本地变更」里。

## 八、`run_code` / PTC 报 `cannot run "…DeepSeek Harness.exe" with a remote cwd`

`ops-ptc` 这类预设让模型写 TypeScript 交给宿主的 Node worker 执行。worker 是本机进程，提供方把它的 cwd 默认成会话的 `ssh://` 根，卡在两处：

1. `ctx.subprocess.spawn` 的远端桥按白名单只放行 `git` / `rg`，宿主可执行文件被拒——工具结果里就是这句。
2. 即便放行也跑不成：每次求值宿主把 `spec.cwd` 经控制通道发给子进程并 `process.chdir(cwd)`；Windows 把 `ssh://dev/…` 当相对路径（`<cwd>\ssh:\dev\…`），文件名不允许 `:`，以 ENOENT 结束。

修复点是 `ctx.ptcRuntime.resolve()` 返回的 `spec.cwd`：`src/patch/patch-ptc.js` 把它换成本机替身目录（与沙箱那层同一个替身根），spawn 与每次求值前的 chdir 一起修好。程序里调用的工具仍在远端执行。

代价：程序自身的文件访问解析的是那个本机 scratch 目录——`process.cwd()`、相对 `import()`、直接 `node:fs` 读相对路径都碰不到远端。写程序时把路径显式交给工具（如 `tools.read({ path: '…' })`）。

> 服务端改动，必须重启 DSH。

## 九、卸载过插件后，侧栏少了远程工作区的会话

| 症状 | 判据 | 处置 |
| --- | --- | --- |
| `ssh://` 那行还在、点开只有新会话；旧会话别处打不开，`~/.dsh/sessions/` 下 `session.v4.jsonl.zstd` 都还在 | 文件没丢，丢的是归属记账：宿主用 `realpath(cwd)` 校验会话 cwd，插件不在时 `ssh://` 必然失败，该 id 只进 `invalidSessionPaths`，两边列表都不进；名单还会被 `mutate()` 写回磁盘，之后改过一次标题或 attach / detach 归属就被真删 | 不用手修 `workspace.json`，插件每次激活补偿：远端根挂好后先重建宿主会话索引（`listStoredHeaders()` → `replaceHeaderIndex()` → `indexLiveSessions()`）；再读每个工作区的记账（`sessionIds` 是筛选后视图），只把记录里真没有的 id 逐个 `attachSession` 并回读验证 |

不能先量症状：`sessionIds` getter 就是筛选后视图，「本来就没事」与「索引是插件缺席时建的」读出同一个零。重建约 **340 ms**（60 个持久会话、3 个根）。

`status` 的 `ownership` 看结果：`stage`（`listing` / `rebuilding` / `claiming` / `done`；卡住与字段为 `null` 是两种故障）、`reclaimed`、`pending`、`skipped`（停用）、`degraded`、`indexRebuilt`（`reindexed` / `skipped` / `unsupported` / `empty` / `failed: …`）、`published`、`failures[]`；`pending > 0` 时 `diagnosis.findings` 有 `workspace-ownership` 的 warn。

已打开的页面缺两层：① 分组走 `workspace.follow`（订阅收基线，之后只在 `domain/changed` 推增量），重建索引不发事件，页面会一直握着空 `sessionIds`；② 会话行来自 `session.list` 的一次性基线，冷会话无可推送事件。所以补偿后浏览器再要一次基线：`stage === 'done'` 且确实动过（`indexRebuilt === 'reindexed'` 或 `reclaimed > 0` 或 `published > 0`）才调 `sessions.refresh()`；还缺就重试最多 **3** 次（首查 400 ms，×1.6 退避到 2 s，整趟 150 s 封顶）。

仍空着看：`publishError` 非空（刷新页面即可）、`stage` 没到 `done`、宿主无 `sessions` 服务或 `refresh`。救不回来的三种：工作区停用（只算 `skipped`）、远端目录已删（进 `failures`，`reason` 带 `ENOENT`）、清单不可读（`degraded` 非空、`pending` 记 0）。

> 服务端改动（`src/surface/ownership.js`）；重新启用插件不必重启，只有重建 `unsupported` 或 `failed: …` 才需重启。刷新页面不会重跑补偿。每个 await 都有预算（清单 10 s、重建 45 s、认领 10 s、整趟 60 s）。
## 十、连接问题

先看诊断历史。环容量 **40** 条（`src/core/diagnostics.js` 的 `CAPACITY`），每个导出面只取最新一段：`status` 的 `events` 是 **10** 条，面板 `/status` 路由、`diagnosticsText` 与诊断报告都是 **20** 条。`degraded` 里的 `inotifywait watcher ended; fell back to polling`＝文件树改轮询；`stream channel unavailable`＝大文件读取退回共享 SFTP 通道；`host-key` 种类记录指纹捕获、确认、确认被拒与忘记等正常决策（不进 `degraded`，不改变诊断 verdict 颜色）。

连接失败会富化为 `host "别名" (user@host:port): 摘要` + 建议，原始错误在 `cause`、分类在 `kind`，并写入诊断历史（`connect-failed`）：

| 分类 | 常见原因 | 先查什么 |
| --- | --- | --- |
| `timeout` | 不可达 / 极慢、防火墙丢包、VPN 或隧道断开；也可能端口通了但握手卡住 | 主机在线？`ping` / `ssh -p 端口` 通？隧道活着？ |
| `refused` | 端口没人监听：sshd 没跑或端口写错 | `systemctl status sshd`，核对面板端口 |
| `dns` | 主机名解析不了 | 拼写；本机 `ping <host>` |
| `unreachable` | 没有路由 | 网段、VPN 路由、主机开机 |
| `reset` | 建立途中被重置 | 先重试一次，再查网络路径 |
| `protocol` | 端口通了但不是可用的 SSH | `ssh -v` 看握手停在哪 |
| `auth` | 凭据被拒 | 核对用户名、密码 / 密钥 / agent |
| `hostkey` | 主机密钥与记录不一致 | 面板的目录列举 / 挂载、主机表单测试 / 保存与主机卡片测试会显示新旧指纹对比卡；核对指纹并确认后「忘记并重试」会清掉该别名记录并重放原操作，也可在卡片上点「忘记主机密钥」后再连 |
| `unknown` | 未匹配 | 看原始报错与诊断历史 |

### 断线之后没有反应？

掉线后自动后台重试。

| 看到什么 | 含义 | 该做什么 |
| --- | --- | --- |
| `重连中（第 N 次，M 秒后）` | 后台循环在跑 | 不用动；急就点「立即重连」 |
| `重连中（第 N 次）` | 一次尝试进行中（握手最长 15 秒） | 等这一轮结束 |
| `重连已停止` + 红字原因 | 已放弃：不可恢复的配置问题，或无消费者 | 按红字修配置，再点「立即重连」 |
| `已断开` | 有连接记录但没人在重试 | 点「立即重连」，或打开该主机下的工作区 |

没有消费者的主机不会被拨号；「断开」是终态（不自动重连，下一次操作按需连上）。`status` 的 `reconnecting`：`phase` 为 `waiting` / `connecting` / `gave-up`，`attempts`，`nextAt`。
### 排查顺序

| 现象 | 判据 | 处置 |
| --- | --- | --- |
| 不确定哪一环 | — | 面板「测试连接」实测一次，成功 / 失败以 toast 明示（测试只做握手级探测：可达 + 主机密钥状态，不验证凭据） |
| unknown SSH host | 别名不在 `$DSH_HOME/dsh-ssh-workspace/dsh-ssh.json`（旧版 `$DSH_HOME/dsh-ssh.json` 仍可读并自动迁移），也无具体 `Host` 块；`Include` 跟随、`Match` 求值，通配符 `Host` 块不贡献身份字段 | 补主机条目或写具体 `Host` |
| 认证失败 | `key` 列「就绪」/「密钥缺失」（`check-key`）只做 `existsSync(keyPath)`，通过只说明路径存在 | 核对 `600`、私钥不带口令、`ssh -i <keyPath> user@host` 对照；密码认证看存储密码；agent 认证看 `SSH_AUTH_SOCK`（或 `agentPath`）。`cannot read the stored secret for host …`＝`$DSH_HOME/dsh-ssh-workspace/dsh-ssh.key` 缺失或被更换 || 主机密钥不匹配 | `the server presented a different host key than the one recorded on first connect` + `recorded` / `presented` 指纹，或响应体 `code: 'hostKeyMismatch'` + `mismatch` | 可能重装或轮换，也可能中间人——先与管理员核对；可信后在恢复卡上确认「忘记并重试」（只清该别名密钥记录并重放原操作），未确认不会忘记记录 |
| `ProxyJump` 链建不起来 | 报错点名哪一跳哪条链（`ProxyJump hop "bastion" (via bastion → target): …`，或 `jump hop "…" could not open a channel to …`）；旧版本在隧道开通无应答/跳板中途断开时可能一直停在「连接中」，当前版本已加超时、断链与取消兜底。另外若刚改过主机配置（如去掉失效跳板链）后「测试连接」握手成功但卡片仍显示「连接中…」，通常是修改前发起的旧 `acquire` 仍在内存中悬挂：新版本中编辑保存/断开/关电源（`forget`）会立即中止旧拨号并清理 `acquiring` 槽位（不记假失败、不染红卡片），无池内连接时的断开也会清掉在途拨号与开机恢复排队项；关闭「开机自动连接」会立刻移除尚未开拨的排队标记。若仍在旧宿主进程里残留了修改前的悬挂拨号，完全重启一次 DSH 即可清掉内存槽位并加载新逻辑 | 别名没解析、某跳凭据 / 主机密钥不匹配、跳板机拒 `direct-tcpip`（`AllowTcpForwarding`）或跳板到下一跳地址不可达、链里自引用或重复跳 |
| 端口 / 网络 | 本地 `ssh -p <port> user@host` 能通 | 查凭据与来源（store 覆盖 `~/.ssh/config`） |
| 面板接口 403 | 只服务本机（回环地址且 `Host` 头为 `localhost` / `127.0.0.1` / `[::1]`） | 反代或自定义域名访问被拒属预期——防 DNS rebinding |

### 命令审计日志被陈旧锁卡住

审计日志的跨进程锁是 `$DSH_HOME/dsh-ssh-workspace/dsh-ssh-commands.jsonl.lock`。锁文件超过
`LOCK_STALE_MS`（10 秒）仍未释放时，`CommandLog` 会告警一次并把重试退避到 30 秒，不会删除
锁文件，也不会自动抢锁。确认没有其他 DSH 实例正在写该日志后，手动删除这个 `.lock` 文件，
下一次重试会把待写队列补写到磁盘。锁持续存在期间待写队列最多保留 2000 行，超出时丢弃最旧
的行并告警；不要把删除锁当成并发写入的解决办法。

## 十一、`run_in_background` 的两个旧报错

### `session "[object Object]" has no live agent`

`ctx.jobs.start()` 的 `owner` 是会话 id 字符串：`dsh-jobs-local` 的 `resolveOwner()` 用 `agents.get(id)` 查活着的 Agent。插件早期把 `exec.agent`（对象）传进去，查不到，`${session}` 又打印成 `[object Object]`。现在传 `agent.id`（拿不到回落 `agent.session.id`），仍拿不到则退化为同步执行（结果写 `the command ran inline`）。升级后仍报同一句时自查：宿主是否加载 `@deepseek-ai/dsh-jobs`、`@deepseek-ai/dsh-jobs-local` 与某个 job controller（`dsh-tool-jobs`）；该会话 Agent 是否真活着（`agents.list()`）。

### `Cannot read properties of undefined (reading 'then')`

`registry.start` 拿到 `spec.run(handle)` 的返回值后紧接着同步读 `hooks.done` 并 `.then(...)`；契约是 `{ done: Promise<{status, detail?}>, cancel }`。插件早期只返回 `{ cancel }`，`undefined.then` 便炸在注册阶段。现在 `done` 在命令结束时兑现：成功 `{ status: 'completed' }`，超时 / `success: false` / 抛错是 `{ status: 'failed', detail }`，且永不 reject。若还有问题，通常是 job 控制器版本不匹配。

### 后台命令跑到一分钟就被杀

```
error: command timed out after 60000 ms
```

诊断报告的命令记录会标成 `background timed out`。原因：`engine.exec` 把「未设置 `timeoutMs`」当作 60000 ms。现在 `timeoutMs: 0` 是显式的「无预算」（与「未设置」区分），后台任务固定走这条，所以 `timeoutMs` 在 `run_in_background` 时不生效——要提前停只能 `job_kill` 或面板「终止」。升级后仍在整分钟被结束，先确认插件版本，再看调用方是不是绕过工具直接调 `engine.exec` 且没传 `timeoutMs: 0`。

非后台 `ssh_workspace_exec` 现在把 `timeoutMs` 当**等待预算**：到期若已接入宿主后台任务注册表，远端进程不终止，
而是返回 `promoted: true` 与 `jobId`（用 `job_output` 收取、`job_kill` 终止）；只有在没有后台任务注册表的部署上才会到期终止并返回 `timedOut`。

## 十二、已知限制

设计边界，非故障。

| 限制 | 判据 / 表现 | 处置 |
| --- | --- | --- |
| 远端搜索与变更追踪依赖远端工具 | glob / grep 用远端 `rg`，缺失时远端桥先 `command -v` 再以退出码 **127** 结束并在 stderr 打安装提示（`apt install ripgrep` / `brew install ripgrep`）；变更追踪用远端 `git`，缺失时同样 127 加 `git is not installed on this remote host`，面板「最近提交」显示一条失败行、会话不受影响；目录不是 git 仓库则显示「当前目录不是 Git 仓库」 | 装工具；挂载时能力探测会报出缺项（mount 的 note、主机卡片 `caps.*`、`status` 的 `capabilities`） |
| shell 命令落点由 `workdir` 决定 | `workdir` 是 `ssh://` 时在远端执行、按 POSIX 语义、不受本机文件沙箱约束；远端会话下 `workdir` 为裸 POSIX 绝对路径（如附加目录 `/srv/other`、`/tmp`）也归会话主机，本机直通前缀除外，Windows 反斜杠与宿主二次拼接拼写自动还原；盘符、UNC、相对路径与 `local:` 仍在本机、仍受围栏 | 要跑到未挂载路径或确认命令在哪台机器执行，用 `exec` |
| `workspace-write` 不收窄远端命令 | 文件写入被收窄到会话工作区、会话 `additionalWritableRoots`（剔除 `/`）与该主机 `/tmp`，命令没有——限制进程需要内核边界，跨不过 SSH | 远端命令以登录用户完整权限运行 |
| 变更监视：优先事件推送，否则轮询 | 有 `inotifywait` 时走 `-m` 事件流；没有时回落轮询（基础约 2 秒、空闲目录退避到 5–10 秒、任一变更立即回到 2 秒，读路径另有 1.5 秒元数据缓存）。轮询下 SFTP 元数据没有亚秒时间戳——同一秒内等长的连续改写可能不触发刷新（增、删、改名总能感知） | 推送通道意外中断会自动重新挂上轮询 |
| 终端的 shell 偏好是全局单值 | 浏览器只记一个路径、不区分主机，切换主机时偏好路径在另一台不存在，菜单回落到那台发现列表的第一项；菜单列的是该主机上真的存在的 shell，主机不可达时显示 failed 并可重试、不会退回本机列表；没选 shell 直接开时宿主给的 `shellPath` 来自本机 `resolveShell`，插件按家族换成该主机发现到的那一支，没有该家族才回落 `sh -l` | 清单只在重连时重探。默认 80×24，并发数受 `maxTerminals` 上限 |
| `ProxyCommand` 不支持 | 仅 `ProxyJump` 支持 | 排查见「十、连接问题」 |
| 后台重连有上限，且需要「有人在用」 | 间隔 1 秒指数增长到 60 秒封顶，默认不限次数，但只在还有消费者时进行；进程退出后没有后台循环 | 重启 DSH 才会重新连接；`engine.reconnect` 可调，`false` 退回「只在操作时重连一次」 |
| 原子写的降级 | 远端写入是「同目录暂存 + rename」；SFTP 服务端未广告 `posix-rename@openssh.com` 时回退——先把已有目标改名成唯一 backup（`<目标>.dsh-bak-<12 位十六进制>`），再把暂存改名到位，最后删 backup；第二次改名失败会把 backup 恢复回原路径 | 旧目标不会在失败时消失；若恢复也失败，文案点名 backup 路径，手工改名回来 |
| 重启后需重新插上插头 | 已登记（register）的 `ssh://` 工作区重启后自动重新挂载 | 注册表记录已被清理、挂载只存在于内存时，需重新 `mount` |

## 十三、文件树没有 Git 状态徽标

文件树文件行右侧应显示单字母 `M` / `A` / `D` / `R` / `U` / `!` 徽标，本地与 `ssh://` 共用同一实现；目录行、被忽略的文件、树根之外的文件与重命名旧路径本来就不显示。先按下面的判据定位：

| 现象 / 判据 | 原因 | 处置 |
| --- | --- | --- |
| 整个文件树都没有徽标 | 当前根不是 Git 仓库（`git -C <cwd> rev-parse --is-inside-work-tree` 返回非零 / 输出非 true），接口返回 `available: false, notRepository: true`；或主机未装 `git`（`reason: 'no-git'`）；或读取超时（本机 3 秒、远端 10 秒）；或输出超过 1 MiB / 5000 条（`truncated: true`，只显示已解析部分） | 确认根目录是 Git 工作区、主机有 `git`；大仓库/慢链路由上限与截断控制，不显示不是报错；SSH 主机先 `command -v git` |
| 某些文件没有徽标 | 目录不显示；`?? dir/` 未跟踪目录不展开、不加徽标；忽略项与树根之上条目被过滤；徽标只在文件树可见且页面可见时刷新 | 展开到文件行；等待 10 秒轮询或点击窗口聚焦 / 切换会话触发刷新；保存 / 上传 / 删除后由按钮刷新文件树即可看到变化 |
| 刷新很慢或失败后一直空 | 行结构变化有 1 秒去抖、同根 2 秒节流；请求失败会清除旧徽标并退避 30 秒再试 | 失败原因在服务端诊断环（`git-status` degraded 记录）；网络恢复后等 30 秒退避结束，或刷新页面 / 重新聚焦窗口 |
| 接口返回 400 `ROOT_OUTSIDE_SESSION` / `BAD_ROOT` | `root` 不在该 Session 的 cwd / 工作区根 / 附加目录内，或拼写非法（相对路径、非法 `ssh://`）；服务端不会执行 git | 从当前文件树所属会话打开；切换会话 / 根后客户端自动请求新根，不手工构造 `root` |
| 某个工作区完全无徽标且接口正常 | 宿主文件树 DOM 结构变了（不再提供 `li[data-files-entry][data-files-path]` 或行内 `div.accessory`），装饰会静默不显示、影响文件树操作 | 用 `node scripts/tools/probe-host-parity.mjs --only ui-surface` 核对 FileTree 结构；这是宿主 DOM 依赖，不修改宿主源码 |

只读边界：不提供暂存、提交、丢弃、切换分支、stash、push/pull 等任何 Git 写操作；不做目录聚合、不做暂存区 / 工作区双色区分，子模块 / 嵌套仓库不在首期承诺内。

## 相关

- [hosts.md](./hosts.md) — 主机与凭据配置
- [tools.md](./tools.md) — 工具参数与返回语义
- [protocol.md](./protocol.md) — 路径规范与写入围栏
- [development.md](./development.md) — 日志与诊断
