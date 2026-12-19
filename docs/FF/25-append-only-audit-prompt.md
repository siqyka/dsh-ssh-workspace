# FF/25 · Append-only 命令审计（JSONL 分段 + 跨进程合并）

> 状态：待实施（设计决策已拍板）。优先级 **P1**。复杂度：中高（约 2–3 天）。前置：无。
> 对应现行为：[docs/architecture.md](../architecture.md) 的「命令审计」一节与 `lib/engine/command-log.js`（单 JSON 文档 + 锁内合并后整文件原子替换）。

## 背景

命令审计今天只有一份 `dsh-ssh-commands.json`。每条命令记进内存环后，`CommandLog` 防抖 500 ms，在跨进程文件锁里把「盘上旧文件 + 本进程内存环」合并成一份新 JSON，整文件原子替换。它解决了「单进程多次启动不丢记录」，但每次落盘都重写整份文件，512 KiB 封顶，且没有追加与轮转。

多进程成为长期需求后，这套形态有三个问题：整文件替换在记录变多时写放大明显；每个进程只把自己内存环里的记录写回去，读接口也只读本进程内存，**看不到别的进程刚记下的命令**；磁盘预算写死在 512 KiB，用户无法按需调整。

本任务把磁盘半边演进为 **append-only JSONL + 固定 4 段轮转 + 明确裁剪**，并把读取改成「读盘合并所有进程 + 本进程内存环」。审计的内存环、界面显示窗口和磁盘总行数仍由同一个「保留条数」约束，另加一个用户可配置的「磁盘上限」。

## 现状

- **内存环**：`CommandAudit`（`lib/engine/engine.js`）保留最多 `capacity` 条（1–2000，默认 200），字段有 `seq / at / alias / command / cwd / channel / durationMs / exitCode / timedOut / outcomeUnknown / error / refused / sessionId`；命令截 400 字符、错误 200、会话 64。原命令原文存盘，脱敏只在导出文本与支持包两个出口。`seq` 是**进程内**从 1 递增的序号，`restore()` 后把 `sequence` 设成最后一条的 `seq`。
- **磁盘**：`lib/engine/command-log.js` 的 `CommandLog` 监听 `audit.onChange` 并 `schedule()`；`flush()` 在 `withFileLock(file, ...)` 内读旧文件 → `mergeCommandLogRows(existing, audit.list(), capacity)` → `writeFileAtomic(file, text, { mode: 0o600 })`。文件格式 `{ version: 1, entries: [...] }`，`MAX_LOG_BYTES = 512 * 1024`，`LOG_FLUSH_DELAY_MS = 500`。写入失败只 `warn`，不丢内存环。
- **启动**：`lib/index.js` 先 `commandAudit.setCapacity(store.entryStore.audit().retention)`，再 `commandAudit.restore(commandLog.load())`；`commandAudit.onChange = () => commandLog.schedule()`；卸载时 `commandLog.dispose()`。
- **读取**：`GET /api/dsh-ssh-workspace/audit`（`lib/routes/workspaces.js`）只调用 `engine.audit.list(limit)` / `listForSession(sessionId, limit)`，返回 `{ entries, retention, sequence }`；`sequence` 是本进程序号，面板拿它当「共记录 N 条」。
- **设置**：`auditRetentionPatchOf(body)`（`lib/engine/audit-limits.js`）只接受 `{ retention }`；`POST /audit/settings` 先 `store.setAudit(retention)` 再 `audit.setCapacity(retention)`。面板 `lib/client/client.panel-audit.js` 只有一个「保留条数」输入框，状态在 `lib/client/client.panel.js`。
- **锁**：`lib/core/file-lock.js` 的 `withFileLock(path, write, options)` 用 `${path}.lock`（`open 'wx'`、0600、token 含 pid 与随机串），`LOCK_WAIT_MS = 2000`，`LOCK_STALE_MS = 10000`，**不自动清理**陈旧锁，等不到抛 `LockError code = 'LOCKED'`。
- **测试**：`tests/command-log-smoke.mjs` 覆盖单文档往返、字节上限、原子写、权限、恢复、脱敏、保留条数校验与路由接线；**没有真实两进程并发测试**。

## 目标

1. 磁盘改为 append-only JSONL，固定 4 段（1 个活动段 + 3 个轮转段），只追加不改写；轮转与裁剪在同一把跨进程锁内完成。
2. 每条磁盘记录带全局唯一的 `id`（`writerId + seq`），读取时合并盘上所有段与本进程内存环，按 `id` 去重、按时间排序，并裁剪到保留条数。
3. 新增用户设置「磁盘上限」（默认 4 MiB，范围 256 KiB–64 MiB）；每段大小 = 磁盘上限 / 4。写入按字节轮转，**总行数严格不超过保留条数**：整段删除优先，只有最旧段超出时才原子重写该段。
4. 旧 `dsh-ssh-commands.json` 在启动或首次写入时自动迁移，成功后删除；迁移可重入、不产生重复记录。
5. `GET /audit` 返回跨进程合并后的记录；设置接口与面板同时支持「保留条数」与「磁盘上限」。
6. 新增真实两进程并发写入/合并测试，`npm run check` 全绿。

## 关键设计决策

1. **文件布局与命名。** 目录仍为 `$DSH_HOME/dsh-ssh-workspace/`。活动段 `dsh-ssh-commands.jsonl`，轮转段 `dsh-ssh-commands.1.jsonl`（最新）到 `dsh-ssh-commands.3.jsonl`（最旧），合计最多 4 个文件。缓存清单 `dsh-ssh-commands.index.json`（原子替换，只记每段 `bytes / rows`，损坏或与文件对不上就重建）。锁文件沿用 `dsh-ssh-commands.jsonl.lock`。旧文件 `dsh-ssh-commands.json` 迁移成功后删除。
2. **一行一条 JSON。** 记录形如 `{"v":1,"id":"<writerId>:<seq>","writerId":"<uuid>","seq":1,"at":"...","alias":"...","command":"...","cwd":"...","channel":"exec","durationMs":12,"exitCode":0,"timedOut":false}`，可选字段缺省即省略，`error` / `refused` / `outcomeUnknown` / `sessionId` 按现有规则出现。单行上限 16 KiB；正常记录（命令 400 字符）远低于它。读取时跳过空行、非法 JSON 与末尾半行，不因单行坏掉整段。
3. **`writerId` 与 `id` 是跨进程去重的唯一依据。** `CommandAudit` 增加 `writerId`（`randomUUID()`），`record()` 生成 `id = writerId + ':' + seq`。`restore()` 保留 `id / writerId`，按 `id` 去重、按 `(at, writerId, seq)` 排序、保留最后 `capacity` 条，并把本进程 `sequence` 设为**本 `writerId` 记录的最大 `seq`**（没有则 0）。旧格式记录没有这两个字段：迁移时 `writerId = 'legacy'`、`id = 'legacy:' + seq`；同一旧文件里 `id` 冲突只留第一条并记一条 `warn`。
4. **写入路径：内存环 + 待写队列。** `CommandAudit.record()` 写入内存环后调用 `onChange(entry)`，`CommandLog.enqueue(entry)` 把这条（完整带 `id` 的记录）放进 `pending` 并防抖 500 ms。`pending` 不依赖内存环存活：环裁剪掉旧记录时，尚未落盘的那条仍在 `pending` 里。`pending` 上限 2000（与 `AUDIT_MAX_CAPACITY` 对齐），超出丢最旧并 `warn` + 诊断环记一条。`flush()` 在锁内逐行 `open('a', 0o600)` + `writeSync` + `fsyncSync`，每写完一行后检查活动段字节数，达到段阈值就轮转；全部成功后清空对应 `pending`。
5. **轮转。** 删除 `.3`，`.2 → .3`，`.1 → .2`，活动段 → `.1`，再新建空活动段（0600）。顺序在锁内完成，崩溃留下的临时文件不影响读。段阈值 `segmentBytes = Math.floor(diskBytes / 4)`，磁盘上限最小 256 KiB，因此每段至少 64 KiB。
6. **字节裁剪与行数裁剪都严格保证上限。** 字节：写入/轮转后若四段总字节 > `diskBytes`，从最旧轮转段开始整段删除，直到达标；活动段永不删除。行数：在字节裁剪之后统计四段总行数，若 > `retention`：先整段删除最旧段（其行数不超过超出量时）；若最旧段行数大于超出量，或只剩活动段，则**原子重写**该段，只保留其最新 `rows - excess` 行（同目录临时文件 → 写入 → `fsync` → `rename` 覆盖，失败清理临时文件）。这样追加路径是纯 append，行数上限在每次 flush 后严格成立。
7. **读取：读盘 + 内存环，合并去重。** `CommandLog.readRows({ limit, sessionId, retention })` 从最新段往前读，直到凑满 `retention` 行或读完所有段；与本进程 `audit.list()` 合并，按 `id` 去重（内存环里的同 `id` 优先，因为字段最新），按 `(at, writerId, seq)` 升序排序，保留最后 `retention` 条；再按 `sessionId` 过滤，最后取最新 `limit` 条。返回 `{ entries, total }`，`total` 是过滤后、截断前的条数。`GET /audit` 优先走它；`engine.commandLog` 不存在（例如测试只注入 `engine.audit`）时回退旧的 `audit.list / listForSession`。对外响应继续给 `entries / retention / sequence / sessionId?`，并新增 `total` 与 `diskBytes`；`sequence` 仍保留为本进程序号，面板「共记录 N 条」改用 `total`。响应里去掉内部字段 `id / writerId`，避免把去重键暴露成对外契约。
8. **启动迁移与半行修复都在锁内。** `CommandLog.load()` 与首次 `flush()` 先 `migrateLegacyLocked()`：旧文件存在则读、解析、转换、追加到新段（已存在的 `id` 跳过，保证可重入），`fsync` 后 `unlink` 旧文件；旧文件损坏则 `warn` 并保留原文件，不阻塞启动。随后检查活动段末尾：最后一个字节不是 `\n` 时截断到最后一个换行并 `warn`（模拟进程在写一行中途被杀）。清理本目录下遗留的 `dsh-ssh-commands.*.tmp-*`（锁内，安全）。`load()` 读完合并行后交给 `audit.restore()`，不会把读到的行再排进 `pending`。
9. **失败处理。** 锁内任一步失败：尽量把当前段截回写入前的字节数，`pending` 原样保留，设置 `lastError` 并节流 `warn`；退避重试（250 ms → 1 s → 2 s 封顶）。锁等待超时（`LockError`）不算数据错误，保持 `pending`，下一轮再试。写失败不丢内存环，也不把失败伪装成已落盘。旧锁不自动删除，保持 `withFileLock` 现有语义；`LOCK_STALE_MS` 只作为诊断提示，不擅自抢锁。
10. **设置：一个保留条数 + 一个磁盘上限。** `lib/engine/audit-limits.js` 新增 `AUDIT_DISK_BYTES_DEFAULT = 4 * 1024 * 1024`、`AUDIT_DISK_BYTES_MIN = 256 * 1024`、`AUDIT_DISK_BYTES_MAX = 64 * 1024 * 1024`、`AUDIT_SEGMENTS = 4`、`AUDIT_LINE_MAX_BYTES = 16 * 1024`、`AUDIT_PENDING_MAX = AUDIT_MAX_CAPACITY`。`auditRetentionPatchOf` 改为 `auditSettingsPatchOf(body)`：接受 `{ retention?, diskBytes? }`，至少一个字段，未知键、非整数、越界都返回 `{ ok: false, error }`（沿用现有报错风格）。`store.setAudit(patch)` 支持部分更新并返回新 `audit` 段；旧 store 没有 `diskBytes` 时按默认值补齐。`POST /audit/settings` 先写 store、再 `audit.setCapacity(retention)`、再 `commandLog.configure({ retention, diskBytes })`，返回 `{ ok, retention, diskBytes, sequence, total }`；`configure` 会立即触发一次 `trimNow()`，即使 `pending` 为空也要裁剪。
11. **状态与面板。** `GET /status` 的 `audit` 段增加 `diskBytes` 与 `diskUsage`（四段实际字节和，读不到给 `null`，不阻塞状态接口）。面板加「磁盘上限（MiB）」输入框，默认 4，范围 0.25–64（步进 0.25，内部换算成字节后取整）；Enter / 离开输入框保存，沿用现有「输入框自己保存」的交互。保存请求同时带当前两个字段或只带改动的字段均可，服务端按部分更新处理；保存后重新 `loadAudit()`。文案补中英文 `audit.disk`、`audit.diskHint`、`audit.diskUnit`，并把 `audit.retentionHint` 改成同时说明「保留条数控制内存、界面与磁盘总行数」。

## 复用

`lib/core/file-lock.js` 的 `withFileLock`（跨进程互斥，不另写锁）、`lib/core` 现有原子写思路（清单与最旧段重写复用「同目录临时文件 + rename」）、`CommandAudit` 的字段清洗与截断规则、现有 `GET /audit` / `POST /audit/settings` 路由与 `store.setAudit`、面板现有输入框与 `CappedList`、`tests/support/` 的临时目录与进程替身。

## 改造

1. `lib/engine/audit-limits.js`：新增磁盘/分段/行/待写上限常量与 `auditSettingsPatchOf`；保留 `auditRetentionPatchOf` 作为只收 `retention` 的薄封装，旧调用与旧测试不必同时改签名（内部转调 `auditSettingsPatchOf`，遇到 `diskBytes` 报错）。
2. `lib/engine/engine.js`：`CommandAudit` 增加 `writerId`；`record()` 生成 `id / writerId` 并带完整记录调用 `onChange(entry)`；`restore()` 保留并校验 `id / writerId`、去重、排序、`sequence` 只取本 writer；`list / listForSession` 返回副本时不带内部字段（或在路由统一剥离）；`setCapacity` 行为不变。
3. `lib/engine/command-log.js`：改为分段 JSONL 读写。导出新的 `CommandLog`（构造参数 `file, audit, logger, delayMs, retention, diskBytes` 或等价配置），保留 `commandLogPath(home)`、`serializeCommandLog` / `parseCommandLog` 兼容旧格式与测试；新增 `enqueue(entry)`、`configure({ retention, diskBytes })`、`trimNow()`、`readRows({ limit, sessionId, retention })`、`diskUsage()`、`migrateLegacy()`（内部锁内调用）、`repairTail()`；`load()` 仍返回合并后的行数组供 `restore()`；`flush()` / `dispose()` 保持。整文件原子替换路径只保留给迁移与最旧段重写，不再用于常规追加。
4. `lib/index.js`：`CommandLog` 构造时传入 `retention` / `diskBytes`（从 `engine.store.entryStore.audit()` 读，缺省用默认值）；`commandAudit.onChange = (entry) => { commandLog.enqueue(entry) }`；启动仍先 `setCapacity` 再 `restore(commandLog.load())`；把 `commandLog` 挂到 `engine.commandLog` 供路由读取；`engine.dispose` / 卸载清理沿用。
5. `lib/routes/workspaces.js`：`GET /audit` 走 `engine.commandLog.readRows(...)`，回退旧路径；响应补 `total`、`diskBytes`；`GET /status` 的 audit 段补 `diskBytes / diskUsage`；`POST /audit/settings` 改用 `auditSettingsPatchOf`，按部分更新写 store、调 `setCapacity` 与 `configure`，返回新增字段。
6. `lib/client/client.locale.js`、`lib/client/client.panel-audit.js`、`lib/client/client.panel.js`：加磁盘上限输入框、状态与保存逻辑；tooltip 的「共记录」改用 `status.audit.total ?? status.audit.sequence ?? 0`；props 增加 `auditDiskBytes` / `setAuditDiskBytes` / `saveAuditDiskBytes`（或合并成一个保存函数，保持命名与现有 retention 一致）。面板组件当前约 312 行，改动后仍须低于 500 行。
7. 文档：`docs/architecture.md` 的「命令审计」段改写成 JSONL 分段、固定 4 段、跨进程合并、迁移与锁；`docs/hosts.md:56` 的 `audit` 段说明改为「保留条数与磁盘上限」；`docs/ui.md` 的审计面板一节补磁盘上限；`docs/development.md` 规模表若套件数变化由 `npm run doc-numbers` 生成；`CHANGELOG.md` 的 `[未发布]` 记「变更」一条（不写 FF/25 等内部编号）。
8. 测试：`tests/command-log-smoke.mjs` 适配新格式并扩展；新增 `tests/command-log-multiprocess-smoke.mjs` 并加入 `tests/run.mjs` 的 `SUITES` 顺序表；`tests/client-deps-smoke.mjs` 的 audit fixture 补 `diskBytes` 与面板 props。

## 实施步骤

1. **先写测试让它们红。** 在 `tests/command-log-smoke.mjs` 补：分段轮转与段数上限；字节上限与行数上限（含整段删除、最旧段原子重写）；末尾半行修复；旧 JSON 迁移（正常、损坏、迁移中断重入不重复、成功后旧文件删除）；`readRows` 合并去重与排序；`pending` 在内存环裁剪后仍落盘；flush 失败保留 `pending` 且不产生半行；`auditSettingsPatchOf` 两种字段的边界。
2. 新建 `tests/command-log-multiprocess-smoke.mjs`：用两个子进程各自构造 `CommandAudit + CommandLog` 指向同一个临时目录，各写若干条并 flush；第三个进程（或本进程新建 `CommandLog` 读盘）调用 `readRows`，断言两边 `writerId` 的记录都在、无重复 `id`、无损坏行、总行数 ≤ `retention`、四段总字节 ≤ `diskBytes`、文件数 ≤ 4；再跑一次「两进程同时改 retention / 触发裁剪」验证锁串行与上限仍成立。子进程用 `node:child_process` 启动真实脚本，临时目录用 `os.tmpdir()` + `mkdtemp`，结束时清理。
3. 实现 `audit-limits.js` → `engine.js` 的 `writerId / id / restore` → `command-log.js` 分段读写 → `index.js` 接线 → 路由 → 面板与文案。每完成一层跑对应套件：`node tests/run.mjs command-log-smoke command-log-multiprocess-smoke client-deps-smoke`。
4. 更新 `tests/command-log-smoke.mjs` 里旧的整文件断言（文件格式、`MAX_LOG_BYTES` 等）；确认 `tests/run.mjs` 的 `SUITES` 已登记新套件。
5. 反向验证（手动、不并行）：临时去掉「锁」→ 两进程用例变红；去掉「行数裁剪」→ 行数断言变红；去掉「迁移后删除旧文件」或「按 `id` 去重」→ 迁移/合并用例变红。还原后重跑变绿。若套件含守卫语义，补 `scripts/reverse-verify-*.mjs`。
6. 真机/真实宿主：重启 DSH、重载页面，在审计面板改保留条数与磁盘上限、执行命令触发写入、重开面板确认合并显示；检查 `$DSH_HOME/dsh-ssh-workspace/` 下 4 段文件与旧文件已删除；再起一个 DSH 进程同时执行命令，确认两边都能看到对方记录。
7. 跑 `npm run doc-numbers`（若规模表变化）、`npm run check:docs`、`npm run check`；本地提交（不 push、不打 tag）。

## 约束

- 不改 DSH 源码、不新增服务、不新增运行期依赖；只用 Node.js 20 可用的 API。
- 不改写入围栏、路径协议、本机直通；命令审计的脱敏出口仍只有导出文本与支持包两个，磁盘保存原文不变。
- 失败不得静默：所有降级（坏行跳过、旧文件损坏、锁超时、写失败、迁移删除失败）都要有 `warn` / `lastError` / 诊断环记录，不能 `catch {}` 了事；不要用 `ctx.logger.debug()`。
- `lib/core/` 不 import `lib/` 其他模块；`lib/routes/**` 不 import `lib/engine/engine.js`；`lib/client/` 手写 chunk 无构建步骤。
- 文件 ≤1000 行、函数 ≤50 行；`command-log.js` 若超过 1000 行，按「分段存储 / 迁移修复」拆成同目录模块，不要塞进 `utils/`。
- 既有测试纪律：缺条件 SKIP 不算通过；临时目录用 `os.tmpdir()` + `mkdtemp` 并清理；新套件登记 `tests/run.mjs`；不引入新的共享替身副本。
- 不自动清理 `withFileLock` 的陈旧锁；不改锁等待/过期常量，除非另有任务专门讨论。

## 验收标准

- 常规写入只 append：活动段只增长，轮转按「删 `.3` → 顺移 → 活动段变 `.1` → 新建活动段」发生；任何时刻最多 4 个段文件。
- 四段总字节始终 ≤ `diskBytes`；四段总行数始终 ≤ `retention`；行数裁剪优先整段删除，最旧段超出时该段被原子重写且不出现半截文件。
- 两个独立进程同时写同一目录：两边记录都能在 `GET /audit` 里看到，`id` 不重复、行不损坏、上限仍成立；锁等待超时后 `pending` 保留，下一轮补写成功。
- 旧 `dsh-ssh-commands.json` 启动即迁移，迁移后旧文件删除；重复启动或中途失败再启动不产生重复记录；损坏旧文件不阻塞启动并留明确日志。
- `POST /audit/settings` 可单独或同时更新 `retention` 与 `diskBytes`，非法值 400 且不落库；面板两个输入框保存后立即生效并刷新；`GET /audit` 返回 `total` 与 `diskBytes`，面板「共记录 N 条」显示合并后的总数。
- `tests/command-log-smoke.mjs`、`tests/command-log-multiprocess-smoke.mjs`、`tests/client-deps-smoke.mjs` 全绿；`npm run check` 全绿；`npm run check:docs` 通过；`CHANGELOG.md` 已记「未发布」变更。

## 风险

- **Windows 文件锁与 rename**：`renameSync` 覆盖正在被另一进程打开的文件可能失败；锁内操作与重试要按平台实际行为验证（CI 有 Windows 与本机都是目标平台）。
- **多进程 `seq` 冲突**：不同 writer 的 `seq` 会重复，任何排序、去重、显示都不能只用 `seq`；统一用 `id`，排序用 `(at, writerId, seq)`。
- **时钟偏差**：不同进程的 `at` 可能轻微乱序；排序稳定但时间线可能不完全单调，面板不得据此假设「后写的一定排在最后」。
- **锁内读全盘**：`readRows` 在锁内读段可能拖慢设置保存；只在需要时读，读多少行由 `retention` 封顶，避免一次读完整盘。
- **旧锁残留**：进程被强杀后 `.lock` 可能留下，现有锁不会自动清理；这是已知限制，任务内只做诊断提示，不擅自删锁。

## 明确不做

- 不做日志压缩/归档（例如把旧段打包成 gzip）；4 段 + 上限足够。
- 不做按主机/会话分文件；分段是全局的，过滤在读取时做。
- 不做远程/网络审计汇聚；只处理本机 `$DSH_HOME`。
- 不改 `withFileLock` 的陈旧锁策略；不引入新的锁库。
- 不把命令审计变成实时推送；面板仍按现有刷新节奏读取。

## 附：关键位置（行号会漂，按函数名找）

- 磁盘读写与迁移：`lib/engine/command-log.js` 的 `CommandLog`、`serializeCommandLog`、`parseCommandLog`、`mergeCommandLogRows`、`commandLogPath`。
- 内存环与字段边界：`lib/engine/engine.js` 的 `CommandAudit`（`record`、`restore`、`list`、`listForSession`、`setCapacity`、`exportText`）。
- 设置校验：`lib/engine/audit-limits.js` 的 `auditRetentionPatchOf`（改为 `auditSettingsPatchOf`）。
- 锁：`lib/core/file-lock.js` 的 `withFileLock`。
- 启动接线：`lib/index.js` 中 `new CommandLog(...)`、`commandAudit.restore(commandLog.load())`、`commandAudit.onChange`、`commandLog.dispose()`。
- 路由：`lib/routes/workspaces.js` 的 `ROUTES.audit`、`ROUTES.auditSettings`、状态接口的 `audit` 段。
- 面板：`lib/client/client.panel-audit.js` 的 `AuditPane`；`lib/client/client.panel.js` 的 `auditRetention`、`loadAudit`、`saveAuditRetention`；文案在 `lib/client/client.locale.js`。
- 存储：`lib/hosts/store.js` 的 `setAudit` 与 `audit()`。
- 测试：`tests/command-log-smoke.mjs`、新增 `tests/command-log-multiprocess-smoke.mjs`、`tests/client-deps-smoke.mjs`、`tests/run.mjs`。
