# 已完成任务书的实现记录（13 / 15 / 20 与 O 前缀任务书）

> 这个文件只回答一个问题：**13、15、20 以及 28/29/34/35/36/39（以 O 前缀保留）这些任务书实施完之后，那些「与方案不同」的决定与「没能验证」的部分现在记在哪。**
> 任务书正文已按 [README](./README.md) 的约定删除（02–10 当年也是这么处理的），28/29/34/35/36/39 以 O 前缀保留；行为本身写进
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

真机修正（**已合入主线（v0.4.1）**）：`.tmp/wt-ff15` 的 `ff15-fix` 分支（提交 `018f3ab`）修掉两处只有在真机才暴露的问题——Windows 的 Node 对目录/文件一律报 `0o666`/`0o444`，于是 tar 里带出不可进入的目录（改为本地平台决定：win32 目录 `0o755`、文件 `0o644`，其余保留 `| 0o100`）；上传后补 `sftp.utimes`、下载后补本地 `utimes`，否则 `size:mtime` 身份永远不相等，incremental 一次都跳不过（同时把身份取整到秒，与 SFTP/tar/find 的口径一致）。主线上的 70 / 38 两个套件是用替身跑的，**没有**这两个用例。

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

S2 被发版事实超越：兼容批（`3f953ee`）与超时批（`69ab41f`）各自独立成提交，审查修复随 FF/22 批（`0114124`）同行，0.4.3 / 0.4.4 已上 npm（registry 记录的 gitHead 与两个 v tag 一致），切分与版本归属就此落定。遗留：两个 release 提交只含版本号 bump，v0.4.4 的当版 CHANGELOG 落在 tag 后一提交（`20b3389`），该版 npm 包内更新日志缺当版条目——下一版把 CHANGELOG 并进 release 提交即自愈；0.4.8 release 提交 `b428d1c` 已含 CHANGELOG。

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

---

## FF/28 `ssh_workspace_exec` 超时转后台（2026-12-25，已随 0.4.8 发布）

落点：

- `src/surface/tools.js`：前台 `execTool` 在 jobs 接缝、owner 与正预算都满足时先登记后台 job 并只等待预算；预算内完成返回内联结果，超预算返回 `jobId` 与 `promoted: true`（`promoted` 进 output schema 与 `render`）；无 jobs / 无归属 / 非正预算回退内联超时终止。外层 signal 取消等待会中止 job 控制器并清理 timer/listener；promote 后任务独立运行。`startBackgroundExec` 同时补了 job 结束后的 listener 清理。
- 测试：`tests/engine/transport-smoke.mjs`（102 项，+42）、`tests/surface/tool-results-smoke.mjs`（42 项，+5）、`tests/surface/tool-schemas-smoke.mjs`（render 用例）。

有意偏差：

1. 外层 signal 已预先中止时直接走内联路径，不建无用 job。
2. promote 返回后解除对外层 signal 的监听，避免已结束的工具调用 context 把后台任务误杀掉；后续停止走 `job_kill`。
3. 预算内完成的前台命令仍会在任务列表里留下一条已完成的 job（方案已明确接受这一可见性）。

验证：`node tests/run.mjs transport tool-results tool-schemas`（102 / 42 全过，`tool-schemas` 因无真实 `@deepseek-ai/dsh-tools` peer 按基线 SKIP）；`lib/surface/tools.js` 已用统一 esbuild 参数单独构建。未在真实 SSH 主机上验证转后台与 `job_kill`。

---

## FF/39 传输完整性校验（2026-12-25，仅在 ff-26 分支，未随 0.4.8 发布）

落点：

- `tests/transfer/archive-smoke.mjs`：128 → 159 项。新增 data descriptor 字节布局断言（bit 3、本地头 CRC/大小为 0、`0x08074b50` 签名、CRC/大小与源字节及中央目录一致、非 ZIP64 16 字节、紧接下一本地头或中央目录）、ZIP64 形状（版本 45、24 字节描述符、8 字节大小字段与 `0xffffffff` 哨兵，不建大文件）、无签名描述符由 Python `zipfile` 读取通过、多文件完整 ZIP 的 Python `testzip()` 与逐条 sha256 校验、系统 `unzip -t` 外部校验（本地缺 `unzip` SKIP，`CI=true` 缺失 FAIL）。
- `scripts/reverse/reverse-verify-archive.mjs`：`lib/transfer/*` 改为测试实际 import 的 `src/transfer/*`；浏览器 mutation 改为 `readPartSource` 读取的 `src/client/<part>/` 真实锚点；`after` 按修改文件去重生成；新增 4 个 data descriptor 变异。
- `.github/workflows/ci.yml`：`npm test` 前确保 `unzip` 安装。

有意偏差：

1. 未实现「writer 可配置不写签名」，只验证 writer 默认写签名、且测试解析器与外部读者接受不带签名的合法描述符（任务书明确签名可选，配置化不在本期）。
2. `tests/transfer/archive-smoke.mjs` 约 1179 行，超过 1000 行软上限：字节布局断言与独立外部读者都服务于同一个 archive 契约，按扁平套件职责集中在一处。

验证：`node tests/run.mjs archive` → 159 passed / 0 failed（本机无 `unzip`，1 行 SKIP 使套件为 partial）；`CI=true node tests/run.mjs archive` 本地实测缺 `unzip` 变红（159 passed / 1 failed）；`scripts/reverse/reverse-verify-archive.mjs` 实跑 24/24 变异全部 RED、无 UTF-8 损坏。运行时 `src/` 行为未改动。

---

## FF/35 凭据主密钥迁入 OS 保险箱（2026-12-25，已随 0.4.8 发布）

落点：`src/hosts/secret-vault.js` 提供 DPAPI / Keychain / libsecret 三平台同步适配器（密钥只走 stdin），`HostConfigStore.enableVault/disableVault/vaultStatus` 在文件锁内迁移并读回校验、保留 `enc:v1:` 密文；`GET/POST /api/dsh-ssh-workspace/vault` 与 `/status.vault` 暴露状态（不返回密钥），设置页非对称四卡右列「凭据保险箱」卡。

有意偏差：
1. 三平台适配器用同步 `spawnSync` 而不是异步子进程，因为 `SecretCodec` 的加解密在 `readDocument` 等同步路径中调用，改成全异步会牵动 store 全部同步接口；平台工具调用带 15 秒超时与 4 MiB maxBuffer 封顶，且可用性探测缓存 30 秒，避免 `/status` 轮询每次起子进程。
2. Windows DPAPI 把加密后的 blob 写进 `vault/dpapi.bin`（0600 原子写）再经 DPAPI 保护，macOS 用 `security -i` 从 stdin 读写入脚本避免密钥进 argv；不新增原生 npm 依赖，保持 `ssh2` 为唯一运行期依赖。
3. `routes.js` import `vaultRoutes` 形成与既有路由模块同型的模块循环引用（`graph-cycles` 24 个），未用独立包绕开。

验证：`store-secrets` 146（基线 81，+65）、`routes` 419（+17）、`panel-ctx` 19（+5）、`client-shape` 478、`client-deps` 196 全绿；本机真实 Windows DPAPI 做过临时目录往返（enable 后删除 key 文件且旧密文可解、disable 后恢复 key 文件）。macOS / Linux 只经假 runner 验证，未在真实 macOS / Linux 上点过面板。

---

## FF/36 SFTP 多路复用与并发传输（2026-12-25，仅在 ff-26 分支，未随 0.4.8 发布）

落点：`src/engine/engine.js` 在连接记录上惰性单飞打开 `record.transferSftp`（`withSftp` 新增 `lane: 'control' | 'transfer'`），传输会话打开失败发 `degraded` 诊断并抛错，不回退 control；`closeRecord` 与通道失效清理两条会话。`src/transfer/transfer.js` 把 `uploadFile` 拆为 control（围栏/mkdirp/暂存与续传判定）→ transfer（字节流）→ control（元数据与发布），`downloadFile` 为 control（stat/续传判定）→ transfer（读字节+本地暂存）→ 本地发布。并发经 `transferConcurrency`（顶层配置、`engine.transferConcurrency` 或 `transferFile` options 均可，1–4，默认 1）开启：`runConcurrentChunks` 按偏移不重叠派发，进度与续传只按连续完成前缀推进（并发 sidecar 多一个 `contiguousBytes`），失败/取消停止派发并把暂存收缩到连续前缀（上传同步更新 sidecar；下载 truncate 本地暂存，失败则删暂存）。

有意偏差：
1. **默认并发保持 1**：任务书要求「没有可重复性能基线时不改变默认并发度」，因此 lane 分离默认生效（只隔离会话、不改串行语义），分片并发能力完整实现但默认关闭，需显式配置 `transferConcurrency: 2`–`4` 才开启。
2. 超过 4 的并发值夹到 4 而不报错（非数值回落 1）；只有并发路径的 sidecar 写 `contiguousBytes`，串行路径字节格式完全不变。
3. 打包传输 `packed` 的 `readRemoteChunks` 不在单文件字节流范围，仍走 control lane；`uploadTree`/`downloadTree` 的逐文件分支自动复用 `uploadFile`/`downloadFile` 的 lane 与并发配置。
4. 既有超限文件 `engine.js`（2180 行）与 `transfer.js`（1534 行）的新增逻辑按职责放在同文件小函数，未新建文件以控制跨域依赖。

验证：`connection-lifecycle` 77（基线 51，+26）、`transfer` 256（基线 213，+43）、`transfer-retry` 8、`transfer-packed` 84、`transfer-incremental` 41、`transfer-conflict` 38 全绿，`npm run lint` 通过；仅有 fake SFTP / 假 SSH server 证据，未在真实 SSH 主机上验证第二会话吞吐与断线表现。

---

## FF/29 已存转发行内编辑与逐条自动开启（2026-12-25，已随 0.4.8 发布）

落点：`SavedForwardManager.update(id, input)` 快照旧行后关闭 listener、探测端口、按同 id/createdAt 覆盖并 reopen；失败回滚旧配置并返回 `forward`/`restored`/`restoreError`（回滚失败 409、未知 id 404）。`normalizeForwardEntry` 加 `autoStart`，`forwards()` 在文件锁内一次性把旧 `settings.autoStart` 迁入各条目并写 `autoStartMigrated`；`autoStart()` 与 `reopenEnabled(alias)` 只开 `enabled && autoStart` 的行。面板移除全局复选框、改为每行自动开启与行内编辑表单。`reverseForwardTool` 首次对 `(alias, remoteHost, remotePort)` 调 `confirmRemoteCommand`（强制 `mode: 'all'`、`toolName: 'ssh_workspace_reverse_forward'`）后才 `open`，进程内 Set 记住已确认组合。

有意偏差：
1. 反向转发的「首次确认」是每进程内存集合、不持久化，且不受命令确认策略开关影响——重开 DSH 后第一次再开监听仍会提示远端监听风险；审批原因文字沿用 `confirmRemoteCommand` 既有格式（带目标说明），`toolName` 改为真实工具名。
2. 逐条 `autoStart` 复选框通过 `POST /forward/toggle` 传 `{ id, autoStart }` 写入，不改动运行中的 listener；`/forward/settings` 与 `setForwardAutoStart` 保留兼容返回。
3. `src/hosts/store.js` 的 forwards 段改动在并行窗口内已随 `bf81e0b` 先行入库，`lib/hosts/store.js` 在 `d33c3e4` 对齐；其余 `src/forward/forward.js`、路由、面板、locale 与工具改动在 `e97f0ef` 提交。

验证：`forwarding` 239（基线 180，+59）、`client-deps` 196、`store-secrets` 146、`routes` 419、`tool-results` 42、`command-approval` 97、`host-intent` 46 全绿；未在真实主机与真实浏览器 GUI 中点击新表单。

---

## FF/34 面板与工作区小项（2026-12-25，已随 0.4.8 发布）

落点：`buildEntry`/`mergeEntry` 支持 `defaultDir`（trim、空删、`/` 开头且无控制字符，`STORE_INVALID`→400）；`POST /hosts/save` 仅在携带该字段时透传。主机编辑器加「默认目录」输入与「浏览…」，`DirectoryBrowser` 加 `mode='pick'`/`initialPath`/`onPick`（只回调不挂载，Escape 先关浏览框）。新建对话框 `loadDir` 返回 `'ok'|'failed'|'stale'`，默认目录失败回退登录目录一次并显示 `remote.defaultDirFallback`；`nameTouched` 前名称跟随选中目录 basename（根 `/` 用别名），手改后不覆盖。未归属主机工作区在无已存标题时用路径别名兜底，别名与标签加 `title`。

有意偏差与边界：
1. 「浏览…」依赖服务端按别名解析目标，因此**尚未保存/改名的新别名**点「浏览…」会列出错误（手输默认目录不受影响）；已保存主机与 `~/.ssh/config` 主机正常。
2. 顺手把 FF/29 与 FF/35 定义但未绑定的文案键接入控件（自动开启保存失败 toast、行内恢复提示、保险箱可用/原因、自动开启 `aria-label`），并删掉已由服务端审批覆盖而未在界面使用的 `forwards.reverseListenConfirm`，使 `locale-register` 通过。
3. 客户端共享 `client.kernel.js` 里补上了先前漏重建的 `API.vault` 键（FF/35 提交时未重跑 `build`）。

验证：`host-card` 84（基线 55）、`edit-workspace-flow` 127（基线 103）、`routes` 436（基线 419）、`store-secrets` 146、`locale-register` 64、`client-shape` 478、`client-deps` 196 全绿；未在真实浏览器与真实主机实点。

---

## FF/21 本地文件夹拖入远端文件树（2026-12-26，ff-batch1 分支，未随 0.4.8 发布）

落点：walker 放在 `src/client/kernel/os-drop.js`（`walkDroppedTree` / `readDroppedDirectoryEntries` 循环到空 / 20,000 成员上限整批 `overflow`），入队与目录补齐在 `src/client/entry/file-panel-actions.js`（`dropTreeInto`）、`src/client/entry/selection.js`（`queueTreeUploads` / `ensureDroppedDirs`）与 `src/client/entry/queue.js`（`enqueueUploads` 以 `relativeDirOf(relPath)` 拼父目录、`name` 保持单段基名）。`postFileInChunks` 的 `dir` 参数语义明确为最终父目录。中英文案与 `docs/features.md` / `docs/ui.md` / `CHANGELOG.md` 同步。

有意偏差与边界：
1. 源码按现有分块职责落在 `os-drop.js` 与 `entry/queue.js` / `selection.js` / `file-panel-actions.js`，而非全塞进 `entry/index.js`（入口 index 只做转发），未改服务端协议。
2. 只对**无文件后代**的空目录显式调 `POST /mkdir`，并在 `ensureDroppedDirs` 内按深度补齐祖先（`/mkdir` 路由只建单级）；非空目录父链仍由 `sftpMkdirp` 顺带创建，`409` 视为已存在。
3. 反向验证 `scripts/reverse/reverse-verify-os-drop.mjs` 首轮抓到「去掉 `relativeDirOf` 测试仍绿」的盲区：原用例把 `enqueueUploads` 整体打桩只断言到入队参数，随后在 `tree-os-drop-smoke.mjs` 增加真实 `enqueueUploads` 提升执行用例，断言 `remotePath` / `dir` / 单段 `name` 与 `runUploadJob` 目标目录，复跑变异变红。

验证：`npm run check` 全绿（110 套件）；`reverse-verify-os-drop.mjs` 4 个变异全红、还原后 `tree-os-drop` 91 项全绿；未在真实浏览器向真实 SSH 主机拖入含子目录/空目录的本地文件夹做实机核验。

---

## FF/27 跳板机链面板配置（2026-12-26，ff-batch1 分支，未随 0.4.8 发布）

落点：纯跳板解析与校验函数（`parseHop`/`parseJumpChain`/`checkJumpChain`/`describeChain`/`normalizeJumpChain`/`MAX_JUMPS`）放在无内部依赖的 `src/hosts/ssh-config.js` 并由 `src/hosts/hosts.js` 原样再导出（外部引用路径不变），`normalizeJumpChain` 做数组形状校验 + trim/去空/拆逗号后复用 `parseJumpChain` / `checkJumpChain`，`HostStore.listing()` 在 store 与 `~/.ssh/config` 两类行上附 `jumpDescription`（`describeChain` 结果，直连不附），`descriptorForForm` 透传表单 `proxyJump` 使「测试」探测的是屏幕上的链。`src/hosts/store.js` 的 `buildEntry` / `mergeEntry` / `validateHostEntry` 统一规范化并复核写入，`STORE_INVALID` → 400；`src/routes/hosts.js` 的 `POST /hosts/save` 仅在携带时透传 `proxyJump`（`[]` 清空、`['none']` 等价清空、非数组 400），`GET /hosts` 回传 `proxyJump` 供回填。`src/engine/engine.js` 的 `#openJumpChain` 抽出 `#resolveJumpHop`：先 `store.resolve`；仅当报 `unknown SSH host` 且 token 带显式 `user`（`user@host` 或 `user@host:port`，端口省略默认 22）时以 agent 认证直连并按 `host:port` 固定该跳主机密钥，缺 user 明确报错，其他 resolve 错误保留原拒绝。主机编辑器「高级选项」增加行控件（别名下拉排除自身别名、手输 token、添加/删除/上移/下移、`describeChain` 风格预览、agent 边界提示），保存与测试共用 `buildPayload()`；`HostCard` 按 `hosts.jumpChain` 显示「经 A → B」。

有意偏差与边界：
1. 验收时将跳板纯函数放进 `src/hosts/ssh-config.js`（原本只依赖 `core/shared.js` 的纯解析层），`store.js` 改从 `./ssh-config.js` 引入校验，消除了子 Agent 初版在 `store.js → hosts.js → store.js` 上引入的新增模块环（`graph-cycles` 保持基线 24 个既有环、不新增文件）。
2. 未登记跳点只强制显式 `user`、端口省略时默认 22（子 Agent 初版强制要求显式 `:port`，验收按任务书原文「没有显式 user 时报错」放宽）：缺凭据边界（不猜密码/私钥、只用 agent）保持不变，错误文案写明 `user@host` 或 `user@host:port` 均可且仅用 SSH Agent 认证。
3. 表单只做 token 编辑与顺序预览，不自行解析合法性；`none` 混用、自引用、重复、超 8 跳、非法端口等由服务端统一拒绝并返回 400（`STORE_INVALID`）。旧的手写字符串 `proxyJump` 仍可读，下一次保存写回规范数组。
4. 既有超限文件 `src/client/dialogs/index.js`（1376 行）与 `src/engine/engine.js`（2207 行）的新增逻辑留在同文件的小函数，未新建无归属文件。

验证：`host-card` 64、`host-listing` 64、`store-secrets` 156、`routes` 460、`jump-tunnels` 92、`locale-register` 64、`client-shape` 486、`client-deps` 198 全绿，`npm run build` 与 `npm run check` 全绿。`jump-tunnels-smoke` 原有「跳板机密钥变化」拒绝用例，本次补「目标密钥变化」拒绝、未登记 `user@host:port` 走 agent 直连与缺 user 明确报错。**未在真实主机跑真实两跳链**，也未在真实浏览器 GUI 中实点新表单；认证边界由假 SSH server 与构建的 connect 配置断言覆盖。

---

## FF/31 远端技能写后即时失效与可选 HOME 根（2026-12-26，ff-batch1 分支，未随 0.4.8 发布）

落点：`src/surface/remote-skills.js` 新增 `normalizeUserSkillDirs`（每项须为相对 HOME 的非空目录；`/` 开头、盘符、`~`、`..` 段、通配符 `* ? [`、控制字符与空项被丢弃并 `logger.warn`，不阻断激活）、`noteWrite(alias, remotePath)`（支持 `ssh://` 拼写与裸远端路径；与 `#invalidationRootsOf(alias)` 得到的「缓存中该 alias 各 cwd 的工作区根 ∪ 已知用户根」做词法匹配，命中才 `invalidate()` 清缓存并通知宿主 registration）、`#homeOf(alias)`（`engine.exec(alias, 'printf \'%s\' "$HOME"', { replay: 'safe' })` 只读探测，`/` 开头才接受，按别名缓存且跨 `invalidate` 保留——HOME 不因写技能而变；探测失败不缓存，下次重试）、`#rootSpecs`（工作区根在前、用户根在后，发现顺序确定）、`#userFenceRootsOf`（`get()` 围栏根 = 工作区根 ∪ 各 `<HOME>/<dir>` 本身，不含 HOME）。`src/index.js` 透传 `config.remoteUserSkillDirs`。写路由注入经组合点 `src/routes/routes.js`（`deps.noteWrite ?? remoteSkills 桥`，路由不 import provider）：`src/routes/entries.js` 的 create-file / rename（含 `toDir`，新旧路径都报）/ delete / mkdir 四条远端成功分支，`src/routes/text.js` 的 `saveText`（`write-text` / `edit-text` 共用，落盘即报、verification 重读之前），`src/routes/transfers.js` 的单文件上传与分片上传 `published: true` 分支（probe / abort / 中间暂存分片不报）。

有意偏差与取舍：
1. **仅用户根降级时 `complete` 仍为 `true` + 诊断**：核实宿主对 `complete: false` 的处理是保留旧目录不丢弃候选——若如实返回 `complete: false`，宿主会冻住旧 catalog，新工作区技能反而不可见。用户根探测失败因此不降级 `complete`，只记 `degraded` 诊断（`remote user skill roots unavailable on <alias>: ...`），工作区根照常发现；探测失败不入缓存，下次 `list` 重新探测。
2. `noteWrite` 的匹配根是「缓存中已有该 alias cwd 的工作区根 ∪ 已知用户根」，不是重新扫描：写路径保持同步、零 SSH 往返；从未 `list` 过的 cwd 或未知 HOME 的写不触发失效（下一次 `list` 本来就会重新发现）。
3. HOME 缓存跨 `invalidate()` 保留，仅在 provider 销毁（`attach` 换 control）时清空；关闭 `remoteUserSkillDirs` 后 `#rootSpecs` 不再请求 HOME，不再探测也不再读取。
4. 失效通知对路由侧是即发即忘：`routes.js` 桥与 provider 内部都 try/catch，失效失败绝不影响已落盘的写。

覆盖的写路由清单：`POST /create-file`、`POST /rename`（含 `toDir`）、`POST /delete`、`POST /mkdir`（`src/routes/entries.js`）；`POST /write-text`、`POST /edit-text`（`src/routes/text.js`）；`POST /upload`、`POST /upload-chunk`（仅最终发布分支，`src/routes/transfers.js`）。`src/routes/transfer-bytes.js` 的 `writeRemoteFromRequest` / `writeUploadChunk` 本身不改，上报挂在路由层成功分支。

未验证项：未在真实主机上验证 HOME 探测与用户根发现（覆盖到 `engine.exec` 替身层）；未在真实浏览器 GUI 里实点「新建技能 → 下一次查询立即可见」。

---

## FF/37 OpenSSH 配置兼容性收敛（2026-12-26，ff-batch1 分支，未随 0.4.8 发布）

落点：新增黄金对比套件 `tests/hosts/ssh-config-golden-smoke.mjs`（106 项）——以本机 `ssh -G -F <fixture> <别名>` 为黄金期望，在插件声明支持的字段（hostname / user / port / identityfile / forwardagent / compression / proxyjump）上与 `HostStore.resolve` 归一化比较；`ssh` 缺失时整套 SKIP 并打印原因，绝不伪造输出。8 组 fixture 覆盖顶部全局段、first-obtained（`Host *` 在前压不住字面块、全局段 Port 压过字面块）、`Include` 位置语义与 glob / 循环 / 重复拼接、`Match`（host / originalhost / all、否定、exec 拒绝、deferred 条件）、`ProxyJump` 各形态（`none` 任意大小写、方括号 IPv6、`user@host:port`、块内 first-wins、`none` 抵消通配、自引用拒绝、逗号空格）与 `IdentityFile` 累积 / `~` 展开；注册进 `tests/run.mjs` 的 `SUITES` 与 `tests/support/suite-files.mjs`。`scripts/reverse/reverse-verify-config-subset.mjs` 重写（见偏差 1）并新增 4 个黄金契约变异。`docs/hosts.md` §三新增「OpenSSH 配置支持子集与差异分类」小节。任务书曾按 O 前缀惯例改名为 O37，后于 2026-12-27 按「完成后删除任务书」约定删除。**未改任何 `src/` 生产代码——对比子集内没有发现 bug 类差异。**

有意偏差与边界：

1. 反向脚本原来变异的是 `lib/`，而仓库套件 import 的是 `src/`（变异后套件仍 202 项全过，实证变异完全无效）。重写为变异 `src/hosts/hosts.js` 与 `src/hosts/ssh-config.js`，`finally` 逐字节还原；12 个变异（Include 拼接位置 / 环 / 深度 / glob 顺序 / 目录当配置、Match exec 求值、deferred 当真、Match 否定忽略、selects 忽略 Match、first-wins 倒转、ProxyJump none、`~` 不展开）全部让对应套件变红，其中 5 个同时打红黄金套件。
2. 分类结论：对比子集内未发现 bug 类差异。全部差异归入两类并落进 `docs/hosts.md` 支持表——**intentional**：通配符 / `Match` 块不贡献身份（O-17 / O-18 既有设计，audit 逐主机报告 `lost`）、`ProxyCommand` / `Match exec` 拒绝、自引用 / 重复跳链与 8 跳上限护栏、`Include` 环「报告 + 继续」vs OpenSSH 整份拒绝（插件报告机制合理：一份坏配置不该让全部主机消失）；**插件更宽容**：跳链逗号空格（`a, b`，OpenSSH 报 `Invalid ProxyJump`）、`~` / `%d` 展开。deferred 维持既有判定（`Match user / localuser / address / localaddress / port / final` 需活连接），无新增。没有为凑反向变异编造生产代码改动——反向变异钉住的是现有契约。
3. 平台怪癖记录：Windows OpenSSH 9.5p2 下 `Include` 出现在 `Host` 块之后时，被包含文件里的 `Host *` 只对已被前面块匹配的别名生效——与本插件和常规 OpenSSH 语义都不同，黄金 fixture 一律把 `Include` 放顶部绕开，不作为对齐目标。
4. 归一化口径：`ssh -G` 的 `identityfile` 原样保留 `~`（连接时才展开）、未设置时列出默认密钥、多值为累加列表，插件按单凭据语义取第一个可用项——按语义比较（插件密钥必须是 OpenSSH 候选之一），不按列表相等；`forwardagent` / `compression` 未设置时插件返回「未设置」而非 `false`，与 OpenSSH 显式默认按语义归类、不判差。
5. 不在 `ssh -G` 上评估 `Match exec`（判定即执行本地命令，正是插件拒绝的行为），该字段只断言插件侧拒绝；fixture 全部使用 192.0.2.0/24 文档保留地址与不存在的假密钥路径。

验证：`ssh-config-golden` 106 项 0 失败；`node tests/run.mjs ssh-config ssh-config-golden jump-tunnels store-secrets host-listing host-card` 6 套件全绿；`reverse-verify-config-subset.mjs` 12 变异全红、还原后绿、exit 0、git 工作树无残留；`npm run doc-numbers` 已跑（111 套件）；真实 `~/.ssh/config` 副本脱敏核对完成（临时脚本与副本已删除）：1 个别名、7 个支持字段全部一致、无差异、无插件拒绝。

## FF/30 文件:行号 与编译诊断跳转（2026-12-26，`ff30-diagnostic-jump` 分支，基于 `ff-batch1`，未随 0.4.8 发布）

落点：

- 解析与归属：新增纯模块 `src/core/compiler-diagnostics.js`（零 `import`，导出 `parseCompilerDiagnostics(text, options)` 与 `redactDiagnosticMessage(message)`），支持 GCC/Clang `path:line[:col]: severity: message`（`fatal error` → `error`、`remark` → `info`、行尾 `[-W...]` 入 `code`、剥 ANSI 颜色码）与 tsc `(line,col): error TSxxxx:` / `line:col - error TSxxxx:` 格式；上限默认 `maxDiagnostics: 200`、`maxMessageChars: 240`、`maxInputLines: 20000`。`src/surface/tools.js` 的 `mapExecDiagnosticPath(rawPath, context)` 纯函数做路径归属（远端绝对/`ssh://` 限同 `alias` 且在挂载根内；相对路径按 `cwd` → 会话 `sessionCwd` 解析后核挂载根；`local:` / 盘符路径须 `passthrough.matches` 通过，`target` 取 `localSpelling` 或原拼写）。`execTool` 在内联完成分支返回 `{ ...result, diagnostics }`，schema 中 `diagnostics` 为非必填数组，`render` 经 `appendExecDiagnostics` 在有诊断时追加 `diagnostics (N):` 纯文本列表（最多 50 行）。
- 客户端定位：`src/client/editor/core.js` 导出 `lineColTarget(text, line, col)`；`src/client/editor/editor-panel.js` 导出 `revealLineLocation(...)` 并给 `FileEditorPanel` 加 `location` prop（CodeMirror `view.reveal` 或回退 `textarea.setSelectionRange` + 滚动）；`src/client/fileview/index.js` 给 `openFilePreview(sessionId, path, options)` 加第三参、`normalizeLocationOptions`、`subscribeFileLocation` 与模块级定位存储，`<section data-sshwsp-target-line>` 暴露当前行并给 `<Editor>` 传 `location`；`closeFilePreview` / `closeEveryFileTab` 清理定位，`probe()` 暴露 `locations` 与 `locationDiagnostics`（上限 20 条）。`src/client/entry/preview.js` 的 `openChatSshLink` 在右侧栏不可用回退到插件文件标签时把 `target.line` 作为 `{ line }` 传入。chunk 新增导出 `normalizeLocationOptions`、`subscribeFileLocation`，`CHUNK.borrows` 不变。

有意偏差与取舍：

1. **不伪造可点击诊断链接，也不打宿主补丁**：核查真实宿主 `app.asar` 源码确认，宿主内部有 `openFile(path, { line })`（调 `ctx.sidebarRight.openResource(address, { params: { line } })`），会话右侧栏文档预览确实会从 `navigation.params.line` 取行号定位，且聊天 `ssh://` 链接桥接已经走这条路；但宿主 Markdown 链接点击处理器没有解析 `path:line` / `#L` 并调 `openFile` 的入口。按任务书「先确认宿主是否已有 `file:line` 入口」的结论，不为了可点击文本去改宿主或引入临时补丁，`execTool` 的 `render` 保持纯文本，`diagnostics[].target` 作为结构化字段交给后续消费方或人工/工具打开。
2. **`diagnostics` 在 output schema 中为非必填**：模式拒绝、审批拒绝与立即后台/超时转后台返回不经过诊断解析；强制必填会迫使拒绝路径伪造空数组或触发 schema 投影丢字段。不变量由 `tool-results-smoke` 覆盖（`openable: true` 必有 `target`，`openable: false` 无 `target`；空结果给 `[]`）。
3. **消息脱敏只脱密钥不脱路径**：`redactDiagnosticMessage` 针对 `key=value` / `--flag value` / `Authorization` / `Bearer` / URL query token 脱敏，刻意不调 `maskText`，避免把诊断里的 `/home/...` 项目路径抹掉。
4. **定位 `useEffect` 依赖含 `engineModule` 而不含 `state.text`**：CodeMirror 引擎是异步加载的，若不含 `engineModule`，首开时定位先落在兜底 `textarea` 上、随后切到 CodeMirror 时不再 reveal；若含 `state.text`，则磁盘正文返回或用户每次编辑都会把选区抢回旧行。
5. **Markdown 预览只记定位、不自动切源码**：`DocumentPreview` 分支仅透传 `data-sshwsp-target-line`，用户切到源码标签时编辑器读取已存定位高亮，避免悄悄改变「`.md` 默认排版预览」的用户设置语义。
6. **开发环境隔离与真实宿主 peer 验证**：外层工作树当时有并行分支工作，本项在独立 git worktree（`.agents/worktrees/ff30-diagnostic-jump`）与独立分支 `ff30-diagnostic-jump` 上实施。为使 `tool-schemas`（宿主真实 `assertSupportedJsonSchema`）与 `client-chunk`（宿主模块加载器替身）不以替身 SKIP 过关，从本机安装的 `app.asar` 提取宿主 `node_modules` 到本工作树未跟踪的 `temp/host-peers/node_modules` 并以 `DSH_CORE_ROOT` 指向它跑测试（`temp/` 不入库）。

验证：

- 专项套件在真实 `DSH_CORE_ROOT` 下全绿、0 SKIP：`diagnostics`（117 条，新增 52 条解析与脱敏断言）、`tool-results`（91 条，新增 49 条 schema 归属断言，含 `openable`/`target` 不变量与旧执行路径零投影丢弃）、`file-preview`（聊天链接行号解析与回退传 `{ line }` 等）、`file-editor`（`lineColTarget` 边界、`revealLineLocation` 的 CodeMirror / textarea / 换行分支、定位 effect 依赖与卸载清理）、`tool-schemas`（184 条，真实宿主 schema 校验器）、`client-chunk`（33 条，真实 peer 替身树下的 chunk 图与 borrows）。
- 全量 `npm run check`（设 `DSH_CORE_ROOT` 指向提取的宿主 `node_modules`）全绿：`104 passed, 4 partial, 2 skipped, 0 failed`（共 110 套件），采样通过断言总数 **10,022**（2026-12-26）。4 个 partial 与 2 个 skipped 的环境原因：2 个 skipped 为需真实 SSH 主机的 `live-smoke` / `acceptance-smoke`（未设 `DSH_WS_TEST_ALIAS`）；4 个 partial 分别为 `archive-smoke`（本机 Windows 未安装 `unzip`，跳过 `unzip -t` 外部校验，159 条通过）、`local-changes-remote-smoke`、`dirs-listing-smoke`、`boot-smoke`（后三者的 live/权限远端段需真实 SSH 主机或 Unix chmod 语义）。

未验证项：未在真实浏览器 GUI 里实际跑一条编译命令后点击诊断或打开 `ssh://...:行号` 查看右侧栏滚动与高亮效果（代码路径与组件测试已覆盖到 `openResource` 参数与编辑器 reveal 调用）；`diagnostics[].target` 目前由工具返回，尚未接到宿主 Markdown 自动链接或插件自建点击卡片上（属任务书明确保留的边界）。

## FF/22 阶段 3.5 插件契约测试（2026-12-27，无任务书）

落点：

- 断言层：`tests/support/peer-mode.mjs` 的 `assertHostShapes` 增加 `bySeam`（每接缝 total / ok / mismatch / unprobeable）、`unverified` 列表与 `allowUnprobeable` 选项；`mismatch` 永远失败，`unprobeable` 默认仍失败，开启 `allowUnprobeable` 时**不计入 `check` 的通过断言**、单独打印 `UNVERIFIED host shape <key> [<seam>]`，`ok` 口径为 `mismatch === 0 && (allowUnprobeable || unprobeable === 0)`。同文件导出 `conformingServices()` 工厂（每次返回全新 `Map`），`tests/core/host-shapes-smoke.mjs` 改为复用它，原有 50 项断言不变。
- 契约套件：新增 `tests/core/seam-contracts-smoke.mjs`（接入 `tests/run.mjs` 与 `tests/support/suite-files.mjs` 的 `core` 组），三种植入——`minimal-host`（`conformingServices()` 全 22 键、UPSTREAM-1 两代各测、22 个键逐个单点变异必须报出该 seam）、`peer-stubs`（生成的 `FileSystem` stub 8 个 fs 键全 ok，其余 14 键恰好 `unverified` 且零 mismatch）、`real-composition`（真实 Cordis `Context` 挂载 `FileSystem` 子类与 conforming 服务，在插件 `apply()` 之前探测，装后断言所有接缝无 `failed` 且 `PATCH-fs` 为 `installed` 并含 `shape ok`）。真实宿主树不是 `real` 时打印 `SKIP real-composition: <原因>` 并继续跑完其它段（裸检出下 runner 记 `partial`）；`broken` 判失败。
- parity 探查：新增 `scripts/tools/host-parity/seam-contracts.mjs`（`probes.mjs` 已达 999 行，独立探查域放同层），`probes.mjs` 只加 import、`PROBE_GROUPS` 的 `seam-contracts` 分组与 `PROBE_TABLE` 展开注册 9 项（按 `HOST_SHAPES[key].seam` 去重保序派生）。逐键在宿主源码定位方法声明（fs 8 键用表内 `stub`，其余 12 键用显式 `METHOD_LOCATORS`，多行参数列表按顶层逗号解析，rest 记下界），用表内 `expect` 推导最低参数个数判定；定位不到的键如实 `unverified`，UPSTREAM-1 按 `viewCells` / `registrations` 代次规则判定。signals 稳定可 JSON 序列化，行号证据放 `evidence`。
- 反向验证：新增 `scripts/reverse/reverse-verify-seam-contract.mjs`，对 `tests/support/peer-mode.mjs` 做两处精确字符串变异（per-seam mismatch 计数恒 false、聚合 mismatch 计数恒 0），要求 `seam-contracts-smoke` 退出非 0，`finally` 还原后重跑变绿。

验证（2026-12-27）：

- 裸检出：`node tests/core/seam-contracts-smoke.mjs` → `79 passed, 0 failed`（real-composition 打印 `SKIP`）；`node tests/run.mjs host-shapes seam-contracts peer-mode doc-numbers repo-checks` → 4 套件中 `seam-contracts` 为 `partial`（79 断言）、其余 `pass`，exit 0。
- 真实装配：以 `ELECTRON_RUN_AS_NODE=1` 的 Electron 把 `DSH_CORE_ROOT` 指向本机 `app.asar/dsh/node_modules` 跑同一套件 → `85 passed, 0 failed`（real-composition 6 项全过：零 mismatch、fs 8 键全 ok、UPSTREAM-1 识别到 0.3.0、`ssh_workspace_status` 注册、无 `failed` 接缝、`PATCH-fs` 含 `shape ok`）；临时 `DSH_HOME` 在 finally 清理。
- parity：`node scripts/tools/probe-host-parity.mjs --host "E:/software/DSH/resources/app.asar/dsh" --electron "E:/software/DSH/DeepSeek Harness.exe" --only seam-contracts --json --out temp/seam-contracts-parity.json` → 9 个 finding 全部 `aligned`（PATCH-fs 8 键、PATCH-workspace-files 6 键、其余接缝各 1 键、UPSTREAM-1 识别为 0.3.0 `viewCells`）；`--write-baseline temp/seam-base.json` 后 `--baseline ... --fail-on-drift` 退出 0、无漂移。
- 反向验证：`node scripts/reverse/reverse-verify-seam-contract.mjs` → 两处变异均 RED（22 failed），还原后 suite green，exit 0；`git diff tests/support/peer-mode.mjs` 只含正常改动。
- `npm run lint`、`npm run check:lib`、`npm run check:docs` 全部 exit 0；`npm run doc-numbers` 已更新为 113 套件。

未覆盖边界：real-composition 只在 Electron 下以 asar 内真实宿主 `node_modules` 运行，未在完整 DSH profile（真实 `tools` / `workingDirectory` / `workspaceRegistry` 等宿主服务与 GUI）里跑过；该段挂载的是满足形状的本地服务替身，因此 `PATCH-terminal` 等依赖 `workingDirectory` 的接缝在真实装配里只到「安装后无 failed」层，未验证真实宿主服务交互；parity `seam-contracts` 是宿主源码静态核对，未覆盖运行时 Cordis 代理后的实际函数形状（那由套件的 real-composition 段负责）。

## FF/41 文件树 Git 状态标记（2026-12-29）

落点：

- 服务端：新增 `src/engine/git-status.js`（固定只读 argv / env 硬化 / 3 秒本地与 10 秒远端超时 / stdout 1 MiB 与 5000 条目上限 / porcelain `-z` 解析 / Session 根归属校验 / 按 `world + root` 合并在飞请求、不缓存结果）。`src/routes/routes.js` 新增 `ROUTES.gitStatus`，`src/routes/entries.js` 在 git-history 旁接入 GET 路由，`src/client/kernel/index.js` 的 API 表同步新增 `gitStatus`。
- 客户端：新增 `src/client/marks/git-status.js`（复用既有 `client.marks.js` chunk，不新建 chunk）：扫 `[data-files-state="tree"]` 的文件行，按根归一相对路径查表，将单字母徽标插入行内 `div.accessory`（缺失时行末）；幂等属性 `data-sshwsp-git-mark` / `data-sshwsp-git-status`；1 秒行变化去抖、同根 2 秒节流、在飞尾随合并、10 秒轮询、页面/树隐藏停止、失败清旧徽标并退避 30 秒。`src/client/marks/index.js` 在 `passRemoteMarks` 与安装/清理生命周期接入。样式加在 `src/client/styles/foundation.css.js`（令牌根列表加 `.sshwsp-git-mark`，共 12 个根），文案 `src/client/locale/index.js` 的 zh/en 各加 `gitMark.M/A/D/R/U/!`。
- 宿主一致性：`scripts/tools/host-parity/probes.mjs` 的 `probeUiSurface` 增读宿主 `FileTree.tsx` / `FileNavigator.tsx`，信号核对 `data-files-entry` + `data-files-path`、`button.action` 后 `div.accessory`、`useFactorySlot('accessory', EmptyAccessory)` 与 `renderFactorySlot('sidebar.files.tree', ...)` 未传 accessory slot；未改 `seam-contracts.mjs` 既有分组。
- 测试：新增 `tests/engine/git-status-smoke.mjs`（83 项）与 `tests/client/git-mark-smoke.mjs`（38 项），接入 `tests/run.mjs` 与 `tests/support/suite-files.mjs`；`tests/client/locale-register-smoke.mjs` 的插值键族登记 `gitMark.*`；`tests/support/tree-dom.mjs` 补 `^=` / `$=` / `*=` / `~=` 属性选择器支持（否则真实 marks pass 在 `[class*="_hoverPath"]` 处静默抛错，Git 徽标测试无法驱动）。
- 文档：`docs/ui.md` 新增「文件树 Git 状态徽标」并更新令牌根为 12；`docs/architecture.md` 记录读取链路与 DOM 装饰原因；`docs/troubleshooting.md` 新增「文件树没有 Git 状态徽标」；`README.md` / `README.en.md` 能力清单各加一句；`CHANGELOG.md` `## [未发布]` 的 `### 新增` 记录结论与边界；`docs/development.md` 补套件行；任务书已删除并从 `docs/FF/README.md`、`docs/FF/24-open-items.md` 移出。

有意偏差与取舍：

1. **真实 Git 的 `status` 不支持 `--relative`**：任务书假设一条命令 `git status --porcelain=v1 -z --untracked-files=normal --relative` 即可。实测本机 Git 2.56.1.windows.2 报 `error: unknown option 'relative'`（该选项属于 diff）。实现改为两次只读 spawn：`git --no-pager -c core.quotePath=false rev-parse --show-prefix` 取树根前缀，`git --no-pager status --porcelain=v1 -z --untracked-files=normal` 取状态，纯函数过滤树根之上条目并去掉前缀；两命令共享同一 `AbortSignal.timeout(timeoutMs)` 与硬化环境，服务端仍只合并在飞请求、不缓存结果。树根是仓库根时前缀为空，子目录时按前缀精确匹配，重命名旧路径先消费再过滤。该偏差写入 `docs/architecture.md`。
2. **宿主 accessory 槽默认空，只能 DOM 装饰**：宿主 `FileTree.tsx` 声明 Factory `sidebar.files.tree` 的 `accessory` 槽，但 `FileNavigator.tsx` 调用 `renderFactorySlot` 未传 `slots`，因此插件不注册 slot、不新建 chunk，只把徽标插入既有 `div.accessory`；找不到宿主节点时静默不显示，不抛错、不影响点击 / 展开 / 拖拽。宿主 DOM 结构漂移由 `host-parity` ui-surface 探针显式核对。
3. **状态映射与边界**：未合并冲突优先 `!`；`??` 未跟踪文件 `U`、未跟踪目录 `?? dir/` 跳过；`C` / `T` 归一为 `A` / `M`；只返回树根相对 POSIX 路径，不含绝对路径与 `ssh://` 前缀；不做目录聚合、暂存区双色、任何 Git 写操作或子模块 / 嵌套仓库承诺。
4. **客户端失败语义**：`available: false` 或 fetch 抛错时清除该根旧徽标并退避 30 秒，不弹错；服务端非仓库 `notRepository` 不记 degraded，未装 git / 超时 / 输出上限等真实失败写诊断环。首次状态创建不再重复触发第二次请求（避免初始 throttle 定时器误导行变化测试）。
5. **locale 动态键族**：`git-status.js` 用 `` t(`gitMark.${status}`) `` 直接调用绑定翻译函数，使 `locale-register-smoke` 能按现有插值前缀规则识别 `gitMark.` 族，并在测试中登记 M/A/D/R/U/!。

验证：

- 定向：`git-status` 83 项、`git-mark` 38 项、`locale-register` 70 项、`remote-mark`、`client-shape`、`client-chunk`（裸检出 SKIP）、`client-deps`、`presentation-tokens`、`lifecycle`（裸检出 SKIP）、`commit-history` 均按预期通过 / SKIP；`node scripts/tools/probe-host-parity.mjs --host "D:/Software/DSH/resources/app.asar/dsh" --electron "D:/Software/DSH/DeepSeek Harness.exe" --only ui-surface --json` 得到 1 个 `aligned` finding，新增 5 个文件树结构信号全 true。
- 全量：`npm run check` 全绿——`lint` 329 个模块通过；`check:lib` 106 个产物与源码一致；`check:docs` 28 个 Markdown 链接无死链且 `doc-numbers` 一致；`check:client-map` 通过；`tests/run.mjs` **104 passed / 6 partial / 7 skipped / 0 failed（117 套件）**（6 个 partial 为环境跳过的子段，7 个 skipped 为裸检出/本机缺装依赖）；`npm pack --dry-run` 通过。说明：本机 Windows OpenSSH 9.5p1 对 `Include` 配置文件做属主检查，若 `TEMP` 目录带有继承的多用户 ACL，会报 `Bad permissions ... UNKNOWN\\UNKNOWN`；本次将 `TEMP`/`TMP` 指向用 `icacls /inheritance:r` 收紧后的临时目录后运行全量，属于跑测环境约束，不是跳过测试。

未验证项：未在真实 DSH 浏览器界面里对本地会话与真实 `ssh://` 主机各做一次截图级验收（本机可运行 DSH 但未由本会话操作 GUI）；SSH 真机缺位时远端刷新 / 大仓库与大输出场景仅由引擎与客户端替身覆盖；宿主文件树 DOM 若升级改结构，以 `host-parity` ui-surface 探针告警为准。
