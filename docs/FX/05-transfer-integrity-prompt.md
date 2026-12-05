# FX/05 · 归档、传输与替换的数据完整性

> 状态：待实施。优先级 **P0**。复杂度：中高（约 3–4 天）。前置：FF/15（已实施）。对应审查问题：P17–P21。
> 重点不是让传输更快，而是保证越界、失败和取消都不会破坏现有数据。

## 背景

FF/15 增加了 packed / incremental / per-file 目录传输，但归档成员校验、packed 上传围栏、暂存名和替换回退仍有独立缺口。普通 SFTP 传输也只在初始 `stat` 时检查大小，文件增长后可在运行中突破上限。

## 问题清单

### P17 · TAR 成员名中的反斜杠可在 Windows 解包时穿越暂存目录

- 位置：`lib/transfer/tar-entries.js:173–181`（`assertMemberPath`）、`lib/transfer/packed.js:404–424`（`packedDownload`）。
- 类型：安全 / Bug。
- 描述：成员名只按 `/` 切分，只拒绝 POSIX 绝对路径和盘符绝对路径；`..\outside` 不会命中 `..` 段。Windows 上 `path.join(staging, rel)` 会把反斜杠当分隔符。
- 触发条件：下载的 TAR 含 `..\outside` 或反斜杠形式的绝对路径成员，解包主机是 Windows。
- 影响：文件可写到暂存目录之外。
- 修复建议：在 Windows 导入策略中把反斜杠视为分隔符进行校验，或直接拒绝包含反斜杠的成员；同时拒绝 UNC、盘符、NUL 与任何越界段。校验必须在 `mkdir/open` 之前完成。

### P18 · packed 上传/下载没有完整复用 mounted-root 与 realpath 围栏

- 位置：`lib/transfer/packed.js:276–335`（`packedUpload`）、`:404–424`（`packedDownload`）。
- 类型：安全。
- 描述：上传直接 `ensureRemoteDir` 后执行 `tar -xf`；下载在本地暂存解包，未在入口确认源位于允许的远端根内。
- 触发条件：alias 已启用，但源或目标位于 mounted root 外；或路径间包含符号链接。
- 影响：批量传输可绕过逐文件传输的围栏。
- 修复建议：packed 路径调用与 per-file 相同的源/目标 resolver；上传在创建暂存目录前完成目标 realpath 裁决，下载在读取归档前完成源围栏检查。

### P19 · 确定性 staging/sidecar 名可被预置符号链接利用

- 位置：`lib/routes/transfer-bytes.js:227` 起（`writeUploadChunk`）、`:317`（`sftpOpenHandle`）、`:397–403`（`writeUploadText`）；`lib/transfer/transfer.js` 的 resumable 暂存路径。
- 类型：安全。
- 描述：暂存名由 `remotePath + uploadId` 确定，打开时可能跟随已存在的符号链接；sidecar 同样缺少存在性/类型检查。
- 触发条件：攻击者能先在目标目录创建对应暂存名或 sidecar 的符号链接。
- 影响：写入可被重定向到远端其他文件。
- 修复建议：改用不可预测暂存名；打开前 `lstat` 并要求普通文件或不存在；支持时使用排他创建。sidecar 与暂存文件采用同一策略。无法原子防跟随的 SFTP 场景要明确记录残余 TOCTOU。

### P20 · 非 POSIX rename 的回退会先删除旧目标，第二次 rename 失败后不可恢复

- 位置：`lib/fs/remote-fs.js:1915–1949`（`publishRename`）。
- 类型：Bug / 数据完整性。
- 描述：`renameStrict` 失败后，代码 `unlink(to)`，再尝试把 staging rename 到目标；第二次失败时旧目标已删除，调用方还会清理 staging。
- 触发条件：宿主不支持 `posix-rename@openssh.com`，目标已存在，且删除后 rename 因权限、交叉设备或并发变化失败。
- 影响：旧文件与新文件可能同时丢失。
- 修复建议：无原子 rename 时，先把旧目标改名为唯一 backup，再 rename staging；任一步失败都把 backup 恢复回目标。只有提交成功后才清理 backup/staging。若无法保证恢复，应明确拒绝破坏性替换。

### P21 · 上传/下载只在初始 stat 检查大小，运行中增长可突破上限

- 位置：`lib/transfer/transfer.js:306–404`（`uploadFile`）、`:454–556`（`downloadFile`）。
- 类型：Bug / 资源安全。
- 描述：1 GiB 上限只在开始前检查；流式读写直到 EOF，没有累计字节数闸门。
- 触发条件：文件在检查后被追加，或远端报告大小不准确。
- 影响：磁盘、带宽和内存占用可超过既定上限。
- 修复建议：在读写循环中累计实际字节，超过配置上限立即 abort/destroy；下载已写响应头时终止连接并记录明确错误，不伪装成功。

## 复用

- `lib/transfer/tar-entries.js`：现有成员解析与 `TarImportError`。
- `lib/fs/remote-fs.js`：mounted-root/realpath 围栏、`statOrNull`、替换语义。
- `lib/routes/transfer-bytes.js`：现有分片上传与 sidecar 生命周期。
- `lib/patch/patch-subprocess.js` 的 `StreamTail`：字节计数与窗口语义可复用于传输限流。

## 改造

1. 把归档成员校验改成平台感知的单一策略函数，并在解析成员名后立即调用。
2. 为 packed 上传/下载增加与 per-file 相同的 boundary resolver。
3. 暂存文件改为随机名 + 类型检查 + 尽可能排他创建；sidecar 同步改造。
4. 重写 `publishRename` 的破坏性回退为 backup/restore 状态机。
5. 为 upload/download 增加累计字节上限，常量集中定义并可通过现有配置注入。

## 实施步骤

1. 新增恶意归档用例：`..\outside`、`C:\outside`、UNC、绝对路径、NUL、深层目录。
2. 为 packed 上传/下载补 mounted-root 与 symlink 越界用例。
3. 故障注入第二次 rename 失败，断言旧目标仍在且 staging 未被提前清理。
4. 两进程/两连接竞争同一暂存名，断言不会跟随符号链接或覆盖未知文件。
5. 构造初始大小合规、读取中增长的文件，断言传输在上限处终止。
6. 反向验证：去掉成员反斜杠校验、去掉 backup 恢复、去掉累计字节检查，套件分别必须红。

## 约束

- 不改变 packed / incremental / per-file 的自动选择规则。
- 不承诺断线后续传；只保证失败后已有目标不被本插件的回退逻辑主动删除。
- 不静默修正可疑成员名；无法安全解释的成员必须整体中止。
- 不把「已 realpath 检查」写成「完全消除 TOCTOU」。

## 验收标准

- Windows 与 POSIX 用例都覆盖恶意 TAR 成员；任何越界成员在落盘前中止。
- packed 与 per-file 在 mounted-root 越界上给出一致拒绝。
- 暂存名/sidecar 为符号链接时拒绝写入，且原链接目标内容不变。
- 第二次 rename 失败后旧目标可读、内容不变；staging 仍保留供诊断或重试。
- 运行中增长的文件在累计上限处被中止，审计记录实际字节数。
- `npm run check` 全绿；更新 `docs/features.md` 的目录传输说明与 `CHANGELOG.md`。

## 风险

- SFTP 协议不提供通用原子 `openat2/O_NOFOLLOW`；随机暂存名只能降低风险，不能替代远端文件系统能力。
- backup/restore 在进程崩溃时可能留下 backup；需要定义恢复/清理策略，不能自动删除未知 backup。
