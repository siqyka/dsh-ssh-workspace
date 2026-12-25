# 路径协议

`ssh://<别名>/<远端绝对路径>`：别名不含 `/`，路径绝对。

## 拼写与解析

`parseRemotePath()`：

| 输入 | 结果 |
| --- | --- |
| `ssh://别名/绝对路径` | `{alias, remotePath}`，已规范化 |
| `ssh://` 但别名空或路径非绝对 | 抛错 |
| 非 `ssh://` | `undefined`，交本地 |

别名过 `ALIAS_PATTERN`（`src/hosts/store.js`）：非空、≤64、非 `-` 开头、不含空白/斜杠/引号/通配符；`~/.ssh/config` 别名不写存储、不校验，`Host *`/`Host ?`/`!name` 跳过，`Host a b` 各成主机。

## 规范化

`normalizeRemotePath()` 纯词法（折 `//`、`.`、`..`）；`targetKey` = `ssh://别名` + 规范化路径。会话 `cwd`：`node:path.isAbsolute` 对 `ssh://` 返 `true`，`realpath` 返词法规范拼写。

## shell workdir 归属

宿主 `bash` / `pwsh` 工具会按宿主平台规则先解析模型给的 `workdir`：远端会话下的附加目录常是裸 POSIX 绝对路径（如 `/srv/other`），Windows 宿主把相对路径拼到 `ssh://` 会话 cwd 后会得到 `ssh://box/ws\sub`。`resolveRemoteShellWorkdir()` 在 `ctx.shell` 缝入口统一判定：

1. 空值 / 非字符串 → 本机；
2. `ssh://` 拼写 → 先把 `\` 折成 `/`；Windows 宿主的 `isAbsolute('ssh://…')` 为 false，模型直接给完整 `ssh://` 作 `workdir` 时宿主会拼出 `sessionCwd\ssh://…`，此时先解包内层完整目标再解析（畸形 `ssh://` 仍抛错），归远端；
3. 会话 cwd（`sandboxPolicy.workspaceRoot`，或由 `DSH_SESSION_ID` / `sandboxPolicy.sessionId` 查 sessions 记录）不是 `ssh://` → 本机（包括 `pwsh` 在非远端会话里拼出的含 `ssh:` 段路径）；
4. 远端会话下若路径含独立 `ssh:/` 段（如 `F:\…\ssh:\box\ws\sub`）：这是 Windows 宿主 `pwsh` 用 `node:path.resolve(sessionCwd, modelWorkdir)` 处理相对 `workdir` 的产物（Windows 文件系统不允许目录名含 `:`），取最后一个 `ssh:/` 段恢复 `<别名>/<词法已归一的路径>` 归远端；
5. 只有以 `/` 开头且不含 `\` 的裸 POSIX 绝对路径才可能归远端；相对名、盘符 `C:/…`、UNC、`local:` 一律本机；
6. 本机直通匹配器（`buildPassthrough().matches`）命中 → 本机优先；
7. 其余裸 POSIX 绝对路径归会话主机，`.` / `..` 纯词法折叠。

远端结果以规范化 `ssh://<别名>/<绝对路径>` 交给远端执行器（`cd` 前重新解析出远端路径）；本机结果原样转发给本地执行器。

## 写入围栏

`isRemotePathUnder()` 词法前缀比较（根 `/` 特判）。挂载根围栏：写入限已挂载根或该主机 `/tmp`，否则 `FS_OUTSIDE_WORKSPACE`；读取不过此围栏，面板 `read-text` 另走 `assertRemoteTextFence`+`assertRemoteReadRealpath`。条目路由 `rename`/`delete`/`mkdir`/`create-file` 与文本路由 `read-text`/`write-text`/`edit-text` 共用围栏，按拼写分派；`rename` 带可选 `toDir` 时按移动处理，源与目标都必须同主机、在各自写入围栏内，目标父目录另做 `realpath` 校验。

`workspace-write` 的沙箱模式范围是「会话工作区根（cwd）+ 会话远端附加目录（other directories）+ 同主机 `/tmp`」。会话附加目录由插件的 `makeRemoteSessionDirectories()` 按会话跟随的环境（先读 `environment` 投影 / `environment/change`，回落 `workspaceRegistry.resolveBySession(session.id).defaultEnvironmentId`，子代理再回落存活 creator 的已记录环境）现读 `environments.get(id).resources`，经 `otherRemoteDirectoriesOf()` 按原生 `usableDirectories` 的纯词法规则筛选（仅 `ssh://`、剔除 `/`、剔除主根及其子树、剔除被其它已选目录包含的冗余子目录、保持顺序、去重），再由 `isUsable` 核对「未被停用主机 / 未落入已停用目标 / 当前仍被挂载根覆盖」。同时仍兼容 `extraRemoteRootsOf()` 读取宿主 `policy.additionalWritableRoots` 的 `ssh://` 项（同样剔除 `/`）；`workspaceWriteScopeRefusal()` 据此判定，跨主机目标须显式命中该集合才允许。插件**不把 `ssh://` 写进宿主 `sandboxPolicy.resolve()` 的返回值**（宿主默认挂载的 `dsh-fs-sandbox` 会对每个额外根跑 `realpathSync`，塞入 `ssh://` 会炸掉同 policy 的本机写入），而是把会话附加根分别并入 `sessionPolicyOf()` 返回的 `additionalWritableRoots`（供面板文本写 / 改与 `ssh_workspace_transfer` 上传读取）和 `RemoteFileSystem.#assertWritable` 按 per-call policy 的 `sessionId` 现算（供模型 `write` / `edit` 读取）。附加目录在保存进环境 `resources` 且挂载根在位时**立即可写**，不等 `agent/pre-step`。模型上下文另由 `dsh-ssh-workspace:other-directories`（`order = OTHER_DIRECTORIES + 1 = 106`、`required: true`、`interpolate: false`）按原生同款 `Other directories of this session: [...]` 文案列出，宿主 policy 已列出的项自动去重；会话 cwd 不变，裸相对路径仍只相对 cwd 解析。落盘前 `realpath` 围栏（`assertFencedRealpath`）仍只查「挂载根 + 同机 `/tmp`」，不因附加根或跨主机授权额外放宽。

| 分支 | 判定 | 边界 | 额外检查 |
| --- | --- | --- | --- |
| 远端 | `ssh://` | 已挂载根或该主机 `/tmp`，已启用 | `assertRemoteFence` 栅栏子项，再在 SFTP 内 fence 已解析父目录 |
| 本地 | 非 `ssh://` 且绝对 | 只取自会话/策略，`root` 仅识别会话 | `realpath` 词法包含 |

`create-file` 建 0 字节，远端 `'wx'`、本地 `open(..., 'wx')`；不并入 `write-text`（后者替换既有 token）。先过 `mutationNameRefusal`（单段、拒 `.` `..` 与分隔符）与 `assertMutationAllowed`（`read-only` → `FS_SANDBOX_DENIED`；会话不可识别 → `FS_PERMISSION_DENIED`）；答复带 `code`/`readOnlyReason`（`'read-only'`/`'unrecognised-mode'`），`mutation-policy` 另回 `modeRecognised`。远端会话下本地路径 403。

| 围栏 | 判据 | 拒绝码 |
| --- | --- | --- |
| 沙箱模式 | `read-only` 拒写；模式取 `sandboxPolicy`，缺席回落后端 `sandboxMode`，未知即拒（同本地）；`workspace-write` 比 `session.header.cwd`，并核对会话远端附加目录与 policy 的 `additionalWritableRoots`（剔除 `/`）及同主机 `/tmp` | `FS_SANDBOX_DENIED` |
| 工作区停用 | 读写皆拒 | `FS_PERMISSION_DENIED`，文案 `the remote workspace is detached` |

命令面走 `src/core/mode-gate.js`，终端在开 PTY 与每次写入时判定；命令不收窄（内核边界跨不过 SSH）。停用用权限码而非沙箱码：宿主会把 `FS_SANDBOX_DENIED` 改写为可升权重试。

判定顺序：`ctx.fs` 写入 停用→模式→挂载根；条目路由 名字→模式→停用→挂载根；文本路由 模式→停用→挂载根。后果：模型侧 `FS_PERMISSION_DENIED`，`read-only` 会话里面板先得 `FS_SANDBOX_DENIED`。

## 显示拼写

界面拼作 `ssh://myserver@/…`（实际拼写不变），落点：侧栏悬停卡片、`PathLabel` 的文本与 `title`。由 `displayRemotePath()`+`passRemoteMarks()` 装饰；`displayPathOf()`（`client.fileview.js`）不插 `@`。

## `file:` URI

`formatRemoteFileUrl()` 给 POSIX `file:` URI：逐段 `encodeURIComponent`，`$ & + , ; = : @` 与空格转义，`! ' ( ) * ~ - . _` 字面量；`decodeURIComponent(new URL(url).pathname)` 可还原。

## 本机 scheme 前缀

`src/fs/passthrough.js` 单点定义，面板从 `/status.passthrough.schemeRules` 取。

| 字段 | 含义 |
| --- | --- |
| `minLength` | 3；1 字符会让 `parseLocalScheme('c:/x','c')` 与 Windows 盘符抢文本 |
| `pattern` | 小写字母开头，余为字母/数字/`+` `-` `.` |
| `caseInsensitiveName` | 恒 `true` |
| `caseInsensitivePath` | = `process.platform === 'win32'` |
| `reserved` | `[{name, group, reason}]`，`reason` 进拒绝文案 |

`parseLocalScheme()` 认 `<前缀>:<路径>`、`<前缀>:/<路径>`、最多三斜杠；不做百分号解码，剥前缀后须像本机绝对路径。保留名 `ssh`/`file`/`sftp`/`dsh-app` 与 `http https ws wss data blob about javascript mailto`。`passthrough.schemeWarning`（`{stored, effective, code, message}`）读路径不回写 store。

## 相关

- [architecture.md](./architecture.md) — 围栏与桥接
- [hosts.md](./hosts.md) — 别名与校验
- [features.md](./features.md) — 功能边界
