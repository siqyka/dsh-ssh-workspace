# 已完成任务书的实现记录（13 / 15 / 20）

> 这个文件只回答一个问题：**13、15、20 三份任务书实施完之后，那些「与方案不同」的决定与「没能验证」的部分现在记在哪。**
> 任务书正文已按 [README](./README.md) 的约定删除（02–10 当年也是这么处理的）；行为本身写进
> `docs/features.md`、`docs/architecture.md`、`docs/development.md` 与 `CHANGELOG.md`，这里保留的是
> **方案里看不到、落地时才确定**的取舍，以及反向验证与未验证清单。行号会漂，按函数名找。

---

## FF/13 逐文件变更捕获补全（2026-11-28）

落点：

- `lib/fs/capture-paths.js`（新）：学习表 `Map<alias, Map<remotePath, {generation, learnedAt}>>`，进程级、`Symbol.for` 单例（插件重载不翻倍，shell / subprocess 两个模块与 shim 看同一张表）。`learnCaptureSpelling(spelling, { generationOf })` 是唯一登记入口（解析 `ssh://`，非远端拼写忽略，并记下当前连接代次）；`captureTargetOf(localPath, { generationOf })` 做**最长前缀**匹配，同一前缀被两台主机声明时按歧义返回 `undefined`（宁可 `ENOENT` 不可读错），代次上升后该别名下旧代次前缀作废。登记时同时记父目录（读工作区根下的兄弟文件），每别名上限 16 条（插入序淘汰）。
- `lib/patch/patch-shell.js`、`lib/patch/patch-subprocess.js`：各自的 `ssh://` 分支里、真正执行前调 `learnCaptureSpelling`（shell 用 `spec.workdir`，subprocess 用 `spec.cwd`）。
- `lib/fs/fs-shim.js`：`BRIDGED` 增加 `readFile`（`ssh://` 分支整读，保留 encoding）；非 `ssh://` 分支回本机之前先查 `capturePartsOf()`——**命中仍要求 `isWithinRemoteRoots`**（表只负责命名空间，可达性仍是桥的规则）。命中后 `stat` / `lstat` 沿用身份探针语义（无活连接 → `assumedDirectoryStats`，有连接 → 服务器真实属性）；内容读在无活连接时直接 `ENOENT`（**不 acquire、不 withSftp**），有连接时用一个**不 acquire** 的只读 handle（`readHandleOn`，与 `ssh://` open 共用同一构造）。超 256 KiB 的 `readFile` / `handle.readFile` 抛 `EFBIG`。
- `lib/fs/remote-fs.js`：`#noteHostLocalCapture` 只在「学习表为空」时记 `degraded`。
- `tests/support/fake-sftp.mjs` 补 `fstat(handle, cb)`；`tests/fs/capture-bridge-smoke.mjs`（新，43 项）。
- 文档：`CHANGELOG.md`、`docs/features.md`（「逐文件文本对比是远端盲区」一行改写成能力说明）、`docs/architecture.md`（内建桥接表补 `fs.readFile` 与「学习到的裸远端路径」）、`docs/development.md`（套件行）。

有意偏差：

1. 非空表但未命中时**不**记 `degraded`——本部署的诊断环是闭集 `KINDS`、没有级别概念，`degraded` 会作为事件常驻 `status`。折中：空表 → `degraded`（原语义），非空 miss → `ctx.logger.debug`（本部署会被丢弃）。这是行为选择，不是遗漏。
2. 只桥 `open` / `stat` / `lstat` / `readFile` 四条：宿主捕获只用这四条，多桥一条就多一条要证明的路径。
3. 连接代次作废在**读取时懒判定**，没有在 `connect` 里挂事件——少一个宿主内部钩子，语义相同。
4. 未做真机验证：本机没有可加载该插件的 DSH 装配（`app.asar` 不能被普通 node 加载），「面板里能展开看到 before/after」依赖人工；能自动证明的是宿主捕获的**调用形状**（open + stat + read，套件逐步复刻）与逐字节内容。

反向验证：把 `const capture = capturePartsOf(primary, state)` 改成 `undefined` → 套件 **14 条红**，恢复后 43 全绿。

---

## FF/15 目录传输加速（packed / incremental，2026-11-28）

落点：

- `lib/engine/engine.js`：`execStream(alias, {command, cwd, signal, timeoutMs, audit, channel})` → `{stdout, stderrTail(), result(), terminate()}`。stdout 是真 `Readable`（背压时 pause、drain 后 resume）；stderr 只留 16 KiB 尾窗；**非零退出是有效结果**，通道没报退出状态时 reject（半条流不是一条流）；settle 只释放一次。`tests/engine/exec-stream-smoke.mjs`（26 项）。
- `lib/transfer/tar-entries.js`（新）：`parseTarHeader` / `tarEntries` / `assertMemberPath` / `TarImportError`（`EIMPORT`）。支持 ustar prefix、GNU `L`、pax `x`/`g`、目录与普通文件；绝对路径、`..`、NUL 成员名整体中止。文件成员的 `chunks` 必须在取下一个成员之前消费完。
- `lib/transfer/packed.js`（新）：`chooseTreeMode`（tar → packed；否则 incremental；显式 packed 但无 tar → incremental）、`packedUpload`、`packedDownload`、`incrementalUpload`、`incrementalDownload`、`parseFindListing`、`findListingCommand`、`transferTree` 前门。`verify: true` 比对**整个归档**并写 `{ mode: 'archive', matches, detail }`；`resume` 在 packed 下不支持，结果带 `resumeSupported: false`。
- `lib/report/capabilities.js` + `engine.probeCapabilities`：`tar` 移回 `TOOL_CAPABILITIES`，多打一行 `dsh-env:tar:%s`（`tar --version | head -n 1`），只有 `GNU tar` / `bsdtar` 才算可用——BusyBox 应答 `command -v` 却吃不下 GNU 参数形状。
- `lib/fs/remote-fs.js`：新增 `sftpUnlinkOrNull`（暂存清理用；「本来就不在」按成功处理，否则 refused 的传输会在 `finally` 里覆盖真正的失败原因）。
- 测试：`tests/support/packed-host.mjs`（宿主替身：假 SFTP 树 + 只认四种命令的 shell，用本插件自己的 `tarStream` 造包、`tarEntries` 解包）、`tests/transfer/transfer-packed-smoke.mjs`（70 项）、`tests/transfer/transfer-incremental-smoke.mjs`（38 项）。

有意偏差（与方案的差别）：

1. **快路由宿主能力决定，不由调用方指定**：`mode` 是可选覆盖，默认自动选；显式请求 `packed` 而宿主无 `tar` 时诚实退到 incremental，不抛错。
2. **incremental 的身份带 mtime**（不是只比大小，否则「改短再改回原长」会被跳过）；形状不符时返回 `{mode:'per-file'}` 而不是猜——`-printf` 是 GNU 专有。
3. packed 上传不预先读整棵树进内存（成员清单只记 `rel/size/mode/mtime`）。
4. 下载的冲突判定在解包到暂存**之后**，所以 `refuse` 仍能在目标目录落第一个文件之前失败；代价是一次额外的本地 rename（跨文件系统退化为 copyFile）。
5. `packedUpload` 在 `verify` 失败时抛错而不是返回 `matches:false`。

真机修正（**未合入主线**）：`.tmp/wt-ff15` 的 `ff15-fix` 分支（提交 `018f3ab`）修掉两处只有在真机才暴露的问题——Windows 的 Node 对目录/文件一律报 `0o666`/`0o444`，于是 tar 里带出不可进入的目录（改为本地平台决定：win32 目录 `0o755`、文件 `0o644`，其余保留 `| 0o100`）；上传后补 `sftp.utimes`、下载后补本地 `utimes`，否则 `size:mtime` 身份永远不相等，incremental 一次都跳不过（同时把身份取整到秒，与 SFTP/tar/find 的口径一致）。主线上的 70 / 38 两个套件是用替身跑的，**没有**这两个用例。

反向验证：incremental 身份比较改成恒真 → 3 条红；packed 的 `refuse` 预判改成恒假 → 4 条红（含「宿主写入计数为 0」）；`tar` 探测门由 capabilities-smoke 的 GNU / bsdtar / BusyBox / 无版本行四个用例钉住。

未验证：没有 1000 文件、≥ 100 ms 的真实链路，方案里「packed ≤ per-file 的 1/5」这条性能验收没有测量记录；也没有在真实 BusyBox 宿主上跑过。

---

## FF/20 远端默认登录 shell（2026-11-28）

落点：

- `lib/surface/shell.js`：`parseShellSweep` 的 profile 带上 `login: true|false`；`RemoteShellsRouter` 新增两个**只读缓存**的方法——`loginShell(alias)`（`$SHELL` 那一行）与 `exactShellProfile(alias, path)`（路径完全相等才算「点选」）。
- `lib/patch/patch-terminal.js`：`remoteShellCommand(argv, router, alias, environment, requestedPath)` 的解析顺序改为 完全相等 → `loginShell` → 家族匹配（`shellProfile`）→ `sh -l`；`spawnTerminal` 把 `spec.shellPath` 也传进去。
- `tests/surface/remote-shells-smoke.mjs`：新增 9b 段（fish 用例 + 显式点选 + 缓存边界），第 10 段「本机路径 → `exec sh -l`」改为「本机路径 → 登录 shell」（83 项）。

有意偏差：

- **判据不是 `spec.shellPath`，而是「路径完全相等」**：本仓库的终端 spec 里没有 `shellPath` 字段（grep 全树为空），宿主把选择放在 `argv` 里。菜单给的是主机绝对路径，而本机默认 argv（如 `/opt/homebrew/bin/bash`）与主机路径不同，所以「精确相等」才是「用户点过」；换成家族匹配会把本机默认误读成点选。
- 本机拼写（盘符 / 反斜杠）不需要特殊分支：它天然不与主机路径逐字相等，自然落到 `loginShell`。
- 回退到 `sh -l` 不记诊断：`logger.debug` 到不了任何出口，而「起的是 sh」在终端里本身就看得见。
- 未真机手点：本机没有远端 fish 主机；用例用假 engine 覆盖同一条解析路径。

反向验证：解析顺序里去掉 `loginShell` 一步 → 4 红；「完全相等」换成家族匹配 → 2 红。

---

## FF/22 M1–M2（2026-12-05，2026-12-06 验证）

分支 `ff-22-optimization-roadmap`，基线 `main@ea53068`。提交：

- `db3c300` M2.1 公共文件锁 + 原子写；`lib/core/file-lock.js`、`lib/core/atomic-write.js`，HostStore / CommandLog 共用。
- `cb64d02` M1.1 路由 boundary 前门；`lib/routes/boundary.js`，transfer / view / text 统一取解析器。
- `b918791` M1.2 共享 `ByteWindow`；shell 与 subprocess 使用 `lib/core/byte-window.js`。
- `50f01c8` M1.3 operation controller；行操作持有局部 id + AbortSignal。
- `d6ba347` M2.2 `selectTreeBackend()`：probe / uploadTree / downloadTree / run / abort；`transferTree` 保留兼容入口。
- `5b218ea` M2.3 operation journal：per-operation 文件、启动恢复 `unknown`、覆盖 replace/rename/delete/mkdir/create/transfer，`/status.operations` 可读。
- `02a863e` M2.4 Markdown worker：64 KiB 阈值，worker 加载/消息/超时失败回退受限同步解析。
- `b18abfc` 构建排除 worker 文件，避免被 loader chunk 检查误读。
- 文档：`8b1b0b3`、`5b968a9` 与本次收口。

有意偏差：

1. M2.2 仍留在 `packed.js`，因为现有套件从该模块导入 `transferTree`；`selectTreeBackend()` 是正式接口，`transferTree` 是薄兼容层。
2. M2.3 为每个操作写一个 JSON 文件而不是共享 JSON 文档：唯一文件名避免跨进程锁，完成即删，崩溃残留由 `recover()` 转为 `unknown`。已完成的记录保留在内存供 `/status` 查看，不落盘留存。
3. `withOperationJournal` 把已知拒绝码记为 `failed`，其余异常记为 `unknown`；不做“可能已生效”之外的推断。
4. M2.4 worker 通过 loader shim 复用 `client.markdown.js` 的解析器，不复制第二份实现；worker 文件名故意匹配 chunk 形态，因此在 `scripts/check/client-deps.mjs` 的 `WORKER_FILES` 中排除。
5. M3 不在本次完成范围：Windows OpenSSH、独立 origin 预览、append-only 审计、性能基线、契约测试扩展都要等对应触发条件。

验证（2026-12-06，同日补齐测试后重跑）：`node tests/run.mjs` 96 套件、86 通过 / 2 partial / 8 SKIP / 0 失败、7238 项通过断言。**补测改变了此前的结论**：本轮新增的五个纯模块套件把原先只有静态检查的接口钉成了行为断言——`state-primitives-smoke`（40 项）覆盖 M2.1 的 `writeFileAtomic()` 与 `withFileLock()`（活锁 fail closed、陈旧锁拒绝而不接管、只有持有者能删锁），`operation-journal-smoke`（62 项）覆盖 M2.3 的 `withOperationJournal()`（`FS_*` 按「拒绝」记 `failed`、恢复出的行一律 `unknown`、日志在 `lib/index.js` 组装且在任何路由可用前 `recover()`）。仍未补的是 `selectTreeBackend()`（M2.2）——`transfer-packed` / `transfer-incremental` 只覆盖三条快路的**正常路径**，接口形状仍没有用例断言；`createOperationController()`（1.3）在 `tests/` 里依旧零引用；`client-deps-smoke`（194 项）证明 worker 文件被排除在 loader chunk 检查之外，`phase6-smoke` 断言 `ByteWindow` 的 `lossy` 标记与 `nextOffset` 是总偏移。`scripts/check/lint.mjs` 的依赖方向规则（`lib/routes/**` 不得 import `lib/engine/engine.js`）通过，说明 boundary 前门没有引入反向边。

**仍未验证**：真实 Windows OpenSSH 主机（M3 的触发条件之一）、真实浏览器里 worker 的实际调度（`client-chunk` 缺装配树 SKIP，本机无法加载该插件的页面）、多进程同时争锁与 journal 文件的真实交错（替身只覆盖单线程与一次两进程竞速）、以及 100/1000/10000 文件的性能基线（M3.4，本轮没有测量工具）。

---

## FF/23 0.3.x 升级审查立即修复（2026-12-13）

问题定义、取证与套件数字在 [FX/08](../FX/implemented-notes.md#fx08-升级审查修复p32p332026-12-13)。提交状态：修复分两批——第一批（校验连线、render、四门控对齐、下载断言）已随升级批次进 HEAD；第二批（上传 rename 镜像、skip 契约、`sha256Engine` 引号反解、死参数与注释修正）完成于代码审查之后，后随 FF/22 在途批（`0114124`）进 HEAD 并随 0.4.3 发布——S2 的切分建议被发版事实超越（原 FF/23 路线图已删除）。

有意偏差：

1. `verifyTransfer` 不接收 `direction`：两侧谁本机谁远端是**调用方**的事实（它知道冲突决定后的实际写入路径），校验端重推导方向正是原错线的成因——删掉参数等于删掉回归路径。
2. `skip` 不校验钉成契约（`verified === undefined`）：skip 没搬动任何字节，校验现有文件等于把别人的文件签名当自己的结论。render 同时讲出 skip 的原因，不再显示成「传了 0 字节」。
3. `sha256Engine` 按字面反解 `shellQuote`（前缀判断 + `replaceAll("'\\''", "'")`）而不导入它：替身必须自持——被测代码改引号形态时，替身不能跟着「对」。
4. 门控套件对齐时**替换** 0.2.x 断言而不是并存：门控检查「本插件在当前宿主上活着」，跨代兼容是 `host-shapes` 与 UPSTREAM-1 的职责；把「按代次找形状」收敛成版本表是 F3 的活，不在本批。
5. 树分支的 render 注释按「压平后」的事实重写：递归分支在工具层已把归档报告压平成 `verified: boolean` + `verification: <mode>`，render 只见布尔——原注释说「树分支的 verified 是对象」会误导下一位读者去处理一个不存在的形态。

反向验证：新断言会红的依据是构造性的——下载三组直接盯住「hash 命令指向哪一侧」，旧连线必然对不上；upload rename 镜像组盯住 `.1` 实际路径；skip 契约组对「顺手校验现有文件」的写法会红。未做整段回滚实测（回滚 verify 连线牵动四套件，构造性依据已足够指认断点）。

---

## FF/23 短期补证（2026-12-15）

S1 真机下载 `verify` 往返：经真实工具路径（`ssh_workspace_transfer`）对 `qiyk`（Linux 6.11，`/usr/bin/sha256sum`）下载三笔、全部 `verify: true`——42 字节正文、0 字节、名字含单引号的 `it's.txt`——三笔都回 `(sha256 verified)`。本机侧摘要另用 `crypto.createHash('sha256')` 独立复核，与远端 `sha256sum` 参考值逐一相等；0 字节两侧同为 `e3b0c44…` 仍判 verified，含单引号路径的远端哈希命令没有 match 失败成「文件不存在」。替身证明不了的「远端真有 sha256sum 且路径真对」就此销账；手动项补进 `docs/manual-test-checklist.md` 的 6.8。

S2 被发版事实超越：兼容批（`3f953ee`）与超时批（`69ab41f`）各自独立成提交，审查修复随 FF/22 批（`0114124`）同行，0.4.3 / 0.4.4 已上 npm（registry 记录的 gitHead 与两个 v tag 一致），切分与版本归属就此落定。遗留：两个 release 提交只含版本号 bump，v0.4.4 的当版 CHANGELOG 落在 tag 后一提交（`20b3389`），该版 npm 包内更新日志缺当版条目——下一版把 CHANGELOG 并进 release 提交即自愈。

---

## FF/23 中期收敛（2026-12-15）

M1：`sidesOfTransfer(direction, {source, target})` 落在 `lib/transfer/transfer-rules.js`（方向→两侧唯一映射点，非法方向抛错，不变量进 JSDoc）；`transfer.js` 的 verify 连线只留「来源是哪边」的方向事实；`verifyTransfer` 的 JSDoc 写明两侧由调用方经 `sidesOfTransfer` 决定。transfer-smoke 新增 4 条断言直接钉住 upload / download / rename 的映射，套件 187→191 项全绿。零行为变化——packed 整包校验（`packed.js:318/443`）、incremental 无 verify、`transfer-bytes.js` 的客户端 digest 比对均按设计不动。

M2+M3：新增 `tests/support/host-doubles.mjs`（`staticModuleRegistrations` / `clientModuleManifest` / `createClientModuleSystem` / `makeThenableDisposer`）与 `tests/support/fake-transfer-engine.mjs`（`unquoteSingleQuoted` / `sha256Engine`）。有意偏差与事实修正：探查发现路线图设想的「四个门控套件各自钉一套」并不成立——三类知识当时各为单点（thenable disposer 在 projection-real、staticModules 形状在 client-chunk、sha256Engine 在 transfer-smoke），lifecycle 与 local-changes-remote 零命中，因此本项是**预防性收口**而非去重；`reactStub` 随 `staticModuleRegistrations` 一起搬进 host-doubles（它是注册数组的依赖）。`unquoteSingleQuoted` 保持替身自持：不 import 生产的 `shellQuote`。`tests/packed-host.mjs` 的弱化 `quotedAfter` 与 `transfer-retry-smoke.mjs:181` 的正则不在本项范围，将来可换用。

验证：`npm run check` 全绿（lint 247 模块、`run.mjs` 89 passed / 3 partial / 7 SKIP / 0 failed、pack dry-run 通过）；裸检出 SKIP 的 `client-chunk` / `projection-real` 用真实宿主树（`temp/host-tree`，0.3.0）单独跑过：33 / 17 项全绿。`transfer-smoke` 的 `sha256Engine` import 切换随 M1 提交落地（两个实施批次串行执行，避开同文件并发）。提交：`c6d1b4b`（M2+M3）、`e79593a`（M1）。

---

## FF/25 Append-only 命令审计（2026-12-19）

落点：

- `lib/engine/audit-limits.js`：新增磁盘上限默认 4 MiB、范围 256 KiB–64 MiB、固定 4 段、单行 16 KiB、待写队列上限 2000；`auditSettingsPatchOf` 接受 `{ retention?, diskBytes? }` 的部分更新，`auditRetentionPatchOf` 保留为只收保留条数的薄封装。
- `lib/engine/engine.js`：`CommandAudit` 增加 `writerId`（进程启动时生成 UUID），每条记录携带 `id = writerId:seq`；`restore()` 按 `id` 去重、按 `(at, writerId, seq)` 排序，并只把本进程的 `sequence` 续到本 writer 的最大 `seq`，其他进程的 `seq` 不影响本进程编号。
- `lib/engine/command-log.js`：活动段 `dsh-ssh-commands.jsonl` 加 `.1.jsonl`–`.3.jsonl`，默认磁盘预算按四段均分；一次批量追加只在活动段打开一次文件、每段 fsync 一次，在跨进程文件锁内追加、轮转、字节裁剪与行数裁剪；行数上限优先删整段，最旧段超出时才原子重写该段；段索引在文件大小匹配时复用，否则重新解析；读取在锁内合并四段与本进程内存环（按 `id` 去重，合并时同 id 以内存环为准）并按会话过滤；旧 `dsh-ssh-commands.json` 启动或首次写入时迁移，成功后删除，损坏旧文件保留、只告警一次且仍计入磁盘用量；启动加载会收紧目录与已有段权限（0700 / 0600）并按当前预算裁剪；半行截断、临时文件清理与索引缓存均落在锁内。
- `lib/index.js`：启动时从 store 读取 retention/diskBytes 构造 `CommandLog`，把 `engine.diagnostics` 传入以便写入失败/队列溢出进入诊断环；`engine.commandLog` 挂给路由，`onChange` 对单条记录入队，对 `setCapacity`/`restore` 等变更调用 `trimNow()`。
- `lib/routes/workspaces.js`：`GET /audit` 优先读 `engine.commandLog.readRows()`，返回 `entries / total / retention / sequence / diskBytes`，对外剥离 `id / writerId`；`POST /audit/settings` 校验后先写 store，再更新内存环与磁盘写入器，返回 `ok / retention / diskBytes / sequence / total`；`GET /status.audit` 增加 `diskBytes` 与 `diskUsage`。
- `lib/client/`：审计面板新增「磁盘上限（MiB）」输入框（0.25–64，默认 4），保留条数说明改为同时约束内存、界面与磁盘总行数；tooltip 采用合并后的 `total`，行 key 改为 `seq + 下标` 以避免不同进程的 `seq` 重复。
- 测试：`tests/engine/command-log-smoke.mjs` 扩展到 180 项；新增 `tests/engine/command-log-multiprocess-smoke.mjs`（17 项，真实两个 Node 子进程并发追加、轮转、裁剪与合并读取），`tests/support/command-log-child.mjs` 为子进程脚本；`tests/client/client-deps-smoke.mjs` 的审计 fixture 补齐磁盘 props。
- 文档：`docs/architecture.md`、`docs/hosts.md`、`docs/ui.md`、`docs/features.md`、`docs/manual-test-checklist.md`、`CHANGELOG.md` 同步。

有意偏差：

1. `readRows()` 读取四段全部内容后合并，而不是从最新段向前读到凑满 retention 即停；默认预算 4 MiB、上限 64 MiB，一次读全盘仍是有界的，换来的是与内存环合并后能正确计算过滤与跨进程总数。
2. 面板状态命名用 `auditDiskMb` / `saveAuditDisk`（界面单位 MiB，提交时换算字节），而不是任务书草案里的 `auditDiskBytes`；对外契约与路由仍用字节字段 `diskBytes`。
3. 旧文档迁移时遇到重复 `id` 跳过并记一条 warn；`withFileLock` 仍不自动抢锁，只在 `LockError` 上标记 `stale`，由命令日志告警一次并退避重试。
4. 手动项未在真实宿主上点面板（本机无装配好的可加载宿主）；真实两进程并发由子进程套件验证，非真实远端主机场景。

审查修复：

- 追加失败时只回退已确认写入的行并修复活动段半行，轮转过的旧段不再被按批次前大小截断；批内只按段 fsync。
- 裁剪改为一次段统计循环，字节拟合从尾部单趟累计；段索引在大小匹配时复用，减少每次刷盘的全量读取；活动段尾部修复不再扫描四段。
- 陈旧锁在 `LockError` 上带 `stale` 标记，命令日志只告警一次并退避到 30 秒；`dispose()` 会再试一次 flush，仍未写出的行数会告警。
- 启动 `load()` 会按当前预算裁剪、收紧权限；完整坏行与损坏旧文件只告警一次，旧文件字节计入 `diskUsage()`；读盘失败返回 `diskError` 并由路由带给面板。
- `exportText()` 的命令计数改用内存环条数；`/audit` 无磁盘写入器时先算完整 `total` 再截取 `limit`；`auditRetentionPatchOf()` 真正只接受 `retention`；面板不再用本进程 `sequence` 充当总记录数。

验证：`node tests/run.mjs audit shell-audit redaction-report panel-ctx client-shape client-deps command-log command-log-multiprocess host-intent` 9 套件全绿（含新增 180 + 17 与 client-deps 195 项）；`npm run check` 全绿（lint 256 模块；`run.mjs` 93 passed / 3 partial / 7 skipped / 0 failed，103 套件、7885 条断言；pack dry-run 通过）。
