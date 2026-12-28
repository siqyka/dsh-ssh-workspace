# FX/13 · 远端目录与文件打开延迟优化（SFTP 往返与重复读取收敛）

> 状态：阶段一已实施（2026-12-28）；阶段二待用户确认后实施。优先级 **P1**（用户直接感知的打开目录/文件慢）。复杂度：中。
> 来源：用户反馈「远端打开目录，文件时感觉有点慢」，经对 `src/`（`main` @ `45aeddf`，0.4.9）逐行核实往返链路立项。
> 前置：FX/12 已完成（手写源码在 `src/`，`lib/` 由 `npm run build` 生成，行数上限 2000 仅约束手写源码）。
> 边界与既有判定：本任务书**不重开 P7**（macOS/BSD 非 `inotifywait` 推送监听已判定不做）；**不删除 P13/P14 的 realpath 读围栏与 mounted-root 围栏**（只去重、缓存和走读路径快路径）；**不修改 DSH 上游源码**；上游 `createFileResourceProvider` 的 `ready → stat` 顺序不可控，只能通过缩短 watch 启动本身来改善。
> 阶段一落点与验证见 [implemented-notes.md](./implemented-notes.md#fx13-远端打开延迟优化阶段一2026-12-28)；本任务书保留阶段二的待实施部分。

## 一句话定位

远端「打开慢」的本质是高延迟链路上的**串行 SFTP 往返次数**和**同一目标的重复元数据/正文传输**，而不是单次读的字节数或 SFTP 通道没复用（`record.sftp` / `streamSftp` / `transferSftp` 均已复用）。本任务书在不放宽访问围栏的前提下，把目录展开、侧边栏文件打开、插件预览三条路径的冗余往返与重复正文下载砍掉，并用可计数的替身断言往返预算，避免靠网络抖动计时。

## 背景与现状往返构成

说明：下列 RTT 次数是从代码调用顺序推出的**冷缓存串行 SFTP 请求数**（不含 SSH exec 通道建立和 Typert/HTTP 开销），本次未在真机上重新计时。历史实测仅有两组可引用数字（2026-11-23 记录）：2 MiB 文本在 256 KiB × 4 并发窗口下约 4 个等待轮次（旧 64 KiB 串行为 49.7 s，现窗口约 6–8 s）；开启每主机 SSH `compress` 后 2 MiB 文本实测 12.2 s → 2.94 s（压缩只降字节数，不降小请求往返次数）。

| 用户动作 | 代码链路 | 冷缓存下的串行开销（现状） | 冗余点 |
| --- | --- | --- | --- |
| 侧边栏原生文件树展开一个目录 | `ctx.remote.workspaceFiles.list` → `makeListMethod` | `lstat`（1）→ `stat`（1）→ `readdir`（1）= **3 次串行 SFTP RTT** | `lstat` 刚确认是目录，`listDir` 又做一次 `stat`；`stat` 与 `lstat` 缓存 key 分离互不命中；TTL 仅 1.5 s |
| 侧边栏/资源协议打开一个文件 | `createFileResourceProvider`（上游 `dsh-api-workspace-files`）`await notices.ready` → `workspaceFiles.stat` → viewer `workspaceFiles.read`（默认 `limit = maxLines = 5000`） | ① `changes` 等 `fs.watch` 就绪才发 `ready`：有 `inotifywait` 时 `isDirectory` stat（1）+ `openChannel` + **固定 150 ms sleep**；无 `inotifywait` 时轮询首快照 `stat`（目录再 `readdir`）<br>② `stat` 的 `locateRemoteFile`：`lstat`（1）+ `stat`（1）<br>③ `read` 的 `streamText`：不缓存 `statOrNull`（1）+ `open`（1）+ **256 KiB 串行 `readChunk` N 次 + 末尾 0 字节 EOF 读 1 次** + `close`（1） | 小文件合计 **约 8–10 次串行 SFTP RTT + 150 ms 固定等待**；同一文件被 `stat/lstat` 查 3–4 遍且 watch 快照不回填缓存；正文完全串行读，非 256 KiB 整数倍还多一次空读；1–2 MiB 文件正文仅读就要约 8–10 次串行 RTT |
| 插件自绘文件页打开源码/文档 | `fileview`（`unknown` 后缀先 `sniff=1`，再正文 `readText` / `Editor` 挂载 `readText`）+ 宿主/插件动作槽里的 `FileEditAction` 并发发 `probe=1` | 每个 HTTP GET 在 `contextFor` 都先跑 `assertRemoteReadRealpath`：`realpath(root)`（1）+ `deepestExistingAncestor` 的 `lstat`（1）+ `realpath(anchor)`（1）= **3 次未缓存串行 RTT**，随后才 `stat` + `open` + `read` + `close`；`sniff` 失败/未命中还要再加 `open+read+close` | `probe`、正文、`sniff` 并发各付一遍 3 次围栏；≤64 KiB 文件 `probeRemote` 返回整份 `preload`，正文被并发拉两遍；`preloadedBodies` 无 TTL、8 条 FIFO，`takePreload` 直接消费不校验新鲜度 |
| 整文件字节读取（任何 `readBytes` 调用方） | `readBytes` → `#readWhole` → `readHandle(..., length: undefined)` | `open`（1）+ 首窗固定发 **4 个 256 KiB READ**（窗口并发 1 轮等待）+ `close`（1） | 文件只有几百字节也发 4 个 READ，其中 3 个越过 EOF 返回 0 字节；且全部读取默认跑在共享 `control` SFTP lane 上，大读与目录 `stat/readdir` 抢同一通道窗口 |

另核实两项既有事实（避免误改）：

- `fs.resolve`（`src/fs/remote-fs.js:488-505`）是纯词法解析，0 网络往返，不是瓶颈。
- `typeOf`（`src/fs/remote-fs.js:123-127`）只返回 `'directory' | 'file' | 'other'`，`listDir` 给符号链接子项标的是 `'other'`，所以 `listTypeOf`（`src/fs/workspace-files.js:305-316`）里 `type === 'symlink'` 的逐条 `fs.stat` 分支目前不会走到（无逐条 stat 风暴；符号链接目录显示为 `other` 是独立行为问题，不在本任务内改语义）。
- 轮询 watcher 的 `invalidate` 只在观察到**变化**或断线恢复时调用（`src/fs/remote-watch.js:688,697`），并非每 2 s 清一次缓存；轮询的主要成本是每轮在 `control` lane 上发 `statOrNull`（目录再加 `readdir`）。无 `inotifywait` 主机装 `inotify-tools` 属于用户侧零代码改善，可与代码优化并行，但不作为本任务的前置条件。

## 问题证据（对应问题总表 P45–P48）

- **P45（元数据重复查询与缓存隔离）**
  - `src/fs/workspace-files.js:318-337`：`resolveDirectoryTarget` 先 `fs.lstat` 确认目录（`lstat` 分支走 `linkTypeOf`），随后 `fs.listDir`（`src/fs/remote-fs.js:753-756`）先做 `#statCached` 再做 `#readdirCached`。
  - `src/fs/remote-fs.js:1155-1168,1175-1178`：`#statCached` 与 `#lstatCached` 的 key 分别为 `'stat'`、`'lstat'`，即使目标不是符号链接、两份原始 `attrs` 完全相同也各打一次主机。`#cached` 已做在飞 Promise 合并（`remote-fs.js:1180-1183`），可复用。
  - `src/fs/workspace-files.js:228-238` `locateRemoteFile`（被 `stat`、`read`、`readBytes` 共用，`workspace-files.js:358,369,407`）也是先 `lstat`（`type !== 'file'` 直接拒）再 `stat` 同一非链接文件。
  - `src/fs/remote-fs.js:1127`（watch `#observeForWatch`）和 `:657`（`streamText` 内部）直接调 `statOrNull(sftp, ...)` 绕过 `#statCached`，既不读缓存也不回填缓存；`CACHE_TTL_MS = 1500`（`remote-fs.js:40`）使稍慢一点的连续点击全部落空。
- **P46（正文读取串行与窗口过发）**
  - `src/fs/remote-fs.js:636-700` `streamText`：循环用单次 `readChunk`（`remote-fs.js:1834-1847`，每次只发 1 个 `sftp.read`）按 `CHUNK_BYTES = 256*1024` 串行推进；即使 `statOrNull` 已给出 `stats.size`，只要 `position < size` 就继续读，直到读到 `chunk.length === 0` 才停（`:670-671`）。在 `workspace-files.js:371` 消费它的 `cutPage`（`workspace-files.js:262-295`）对多数源码文件（不足 5000 行）会一直迭代到 EOF。
  - `src/fs/read-window.js:102-137` `readHandle`：`length === undefined` 时首窗无条件排满 `READ_WINDOW = 4` 个 `READ_CHUNK_BYTES = 256*1024` 请求（`:32,38,109-117`）。`#readWhole`（`remote-fs.js:1214-1223`）传的正是 `length: undefined`（`readBytes` 在 `:725` 已做过 `#statCached` 和 `maxBytes` 检查，却没把已知大小传下去）。
  - `src/engine/engine.js:1806-1823` 已有 `withSftp(alias, fn, { lane: 'transfer' })` 与 `transferChannel(record)`（复用且单飞打开），但 `src/transfer/transfer.js:616,1014` 只把它用于上传写入；`readByteRange`（`remote-fs.js:736`）与 `#readWhole`（`:1215`）都走默认 `control` lane。
- **P47（读围栏逐请求重算与 probe/正文重复下载）**
  - `src/routes/text.js:586-599` `contextFor` 对 `verb === 'read'` 一律 `await assertRemoteReadRealpath`（`:153-161`），覆盖 `sniff=1`（`:869-886`）、`probe=1`（`:888-894`）、分页（`:895-910`）和正文（`:911-915`）五种分支。
  - `src/fs/remote-fs.js:1494-1530` `assertFencedRealpath`：`:1511` 对每个候选 root 串行 `realpathOrNull`；`:1514` `deepestExistingAncestor`（`:1754-1761`）从目标本身开始 `lstatOrNull`（存在文件第一跳就中，1 RTT）；`:1523` 再对同一 anchor 做一次 `realpathStrict`（1 RTT）。目标已存在时 `lstat(anchor)` 与随后的 `realpath(anchor)` 完全重复，且 root `realpath` 每次重算。
  - `src/routes/text.js:74-79,344-360`：`PRELOAD_MAX_BYTES = 64*1024`，≤64 KiB 文件的 `probeRemote` 在 `stat` 后调 `readByteRange` 读全文并附 `preload`。客户端 `src/client/editor/core.js:547-581` `FileEditAction`（经 `src/client/entry/preview.js:189-191` 包装注册在 `src/client/entry/apply.js:242` 的动作槽）对每个预览路径发 `probe=1` 并 `stashPreload`；`preloadedBodies`（`core.js:76-97`）无 TTL，`takePreload` 在 `src/client/editor/editor-panel.js:346` 被消费时也不重新核对版本。
  - 正文各组件各自发请求：`editor-panel.js:367`（`FileEditorPanel` 未命中 preload 时）、`src/client/fileview/index.js:445`（`DocumentPreview`）、`src/client/editor/pager.js:103`（分页读）；`fileview/index.js:177-190` 另有 `probeFile`（`sniff=1`，仅 `viewerOf(path) === 'unknown'` 时触发，`src/client/entry/preview.js:321-333`）。
- **P48（watch 就绪闸门串行化）**
  - 上游 `dsh-api-workspace-files/src/client/provider.ts` 的 `open` 先 `await notices.ready`（为判断 `watch-unsupported` 时降级一次性 `stat`），成功后才发第一次 `remote.workspaceFiles.stat`。
  - 桥接 `src/fs/workspace-files.js:434-452` 先 `await fs.resolve`（0 RTT）再 `await fs.watch`（`src/fs/remote-watch.js:119-188` 内 `await this.#waitForSharedStart`），然后才 `yield { kind: 'ready' }`。
  - `#openSharedWatch`（`remote-watch.js:224-351`）依次：`probeCapabilities`（`:240`，有主机缓存）→ `startPushWatch`（`:331`）内 `await host.isDirectory(parts)`（`:496`，1 次 stat）→ `await engine.openChannel`（`:512`）→ **固定 150 ms 探测等待**（`:553`）。`inotifywait` 已由 `:328` 的 `capabilities.inotifywait === true` 保证存在，150 ms 主要防路径权限拒绝/启动即退，不应再把后续的初始状态准备串在它后面。若 push 失败回落 `startPolling`（`:350`），`startRemoteWatch` 还要先完成一次 `observe()` 初始快照（`:597`）才 resolve `watch()`。

## 目标

1. 在不改变任何读写围栏结论、错误码、路径拼写（`ssh://` 实际/显示拼写与 `unfoldRemoteSpelling` 语义）的前提下减少打开目录与打开文件的串行 SFTP 往返数。
2. 冷缓存目标预算（用带调用计数的 SFTP 替身断言，不靠 CI 毫秒计时）：
   - 非符号链接目录的 `workspaceFiles.list`（`makeListMethod`）：冷缓存从 `lstat + stat + readdir` 3 次元数据请求降到 **≤ 2 次**（`stat/lstat` 合并 1 次 + `readdir` 1 次），TTL 内重复展开目录 **0 次 `stat/lstat`**。
   - 非符号链接文件的 `locateRemoteFile`（`stat`/`read`/`readBytes` 入口）：冷缓存从 `lstat + stat` 2 次降到 **≤ 1 次**；紧随其后的 `streamText` **0 次额外未缓存 `stat`**。
   - `makeReadMethod` 首页且 `info.size <= maxBytes` 的正文读取：对 ≤2 MiB 文件从 `streamText` 的逐块串行读改为窗口并发读，2 MiB 正文的 READ 请求批次 **≤ 3 轮**（4×256 KiB 窗口下 2 MiB 恰好 1 轮窗口、加少量短读重发余量，替代原先 8 次串行 `readChunk` + 1 次 EOF 空读）。
   - `read-text` 的 `probe=1` + 正文并发请求：共享同一次读围栏解析（冷启动围栏相关 `lstat`/`realpath` 请求合计 **≤ 2–3 次**，而非两路合计 ≥ 6 次）；阶段二完成后插件自绘预览的小文本文件不再多发独立 `probe=1` 请求。
   - `readBytes` 对已知大小的小文件（如 10 KiB）：`sftp.read` 发出的 READ 请求数从 4 降为 **1**（写冲突基线读取除外，见决策 3）。
3. 分两个阶段落地：**阶段一（纯服务端，P45/P46 全部 + P47 服务端围栏去重）** 先行独立提交并验收；**阶段二（P47 客户端 probe/正文合并 + P48 watch 首帧加速 + 元数据 TTL 调整）** 在阶段一验收后实施（若用户明确只做阶段一，阶段二保留在任务书内标注未排期，不混进同一提交）。

## 关键设计决策

1. **非符号链接的原始 `attrs` 缓存互通，不共享上层 `{type, version}` 对象。** `#statCached` / `#lstatCached` 内部缓存的是 SFTP 原始 `stats` 对象（上层各自再调 `typeOf` / `linkTypeOf`）。对非符号链接，`stat` 与 `lstat` 的原始属性相同；只要 `stats` 非空且 `!stats.isSymbolicLink?.()`，就把同一个 `{ at, value: Promise<stats> }` 写进 `${alias}\0stat\0${norm}` 与 `${alias}\0lstat\0${norm}` 两个 key（失败仍按现规则删除不缓存）。对符号链接或 `lstat` 返回 `'symlink'` 的情况保持各自 key，禁止互相回填（防穿透链接语义变化）。
2. **watch 与 `streamText` 的元数据读取并入缓存通道。**
   - `streamText`（`remote-fs.js` 类内私有 generator 闭包已持有 `router`）把 `statOrNull(sftp, parts.remotePath)` 改为复用 `router.#statCached(parts)`（注意保留 `absent` 时的 `#hostTwin` 回退分支与 `record.inFlight` 计数语义；`streamChannel` 复用不变）。循环按 `stats.size` 判断终止：读取前若 `stats.size !== undefined && position >= stats.size` 直接 break，读取返回短块（`chunk.length < 本次请求长度`）也结束，消除末尾 0 字节 EOF 请求；按 stat 大小封顶后读到末尾即代表该版本快照，不再为并发追加的尾部多付一次往返。
   - watch 初始/轮询观察若保留直读服务器（`#observeForWatch` 注释明确要求不读缓存），可只做「回填」不「读缓存」：观察到非符号链接原始 `stats` 时写入元数据缓存（复用现有 `#cached` 的写入方式或提取内部 `#storeCached` 小助手，不破坏 `startRemoteWatch` 的 `invalidate` 顺序——先回填缓存或先 `invalidate` 必须定死：为保证后续消费者拿到刚观察到的版本，统一在 `changed()` 通知前回填，`invalidate` 只删旧 key 不清刚回填的新 key，注意 `#dropCached` 也会删父目录 `readdir`）。**若回填与 `invalidate` 顺序难以简单保证，优先只做「`streamText` 用缓存 + `locateRemoteFile`/`listDir` 去重」，watch 回填宁可不做也不得引入陈旧缓存。**
3. **`#readWhole` 的已知大小只传给纯快照读路径。** `#readWhole(parts, knownSize)` 增加可选参数：有 `knownSize` 时 `readHandle` 的 `length` 传 `Math.min(knownSize, ...)`（或 `readHandle` 新增末尾可选 `expectedBytes` 参数收缩首窗 `want`），`readBytes` 与 `readText` 传入刚由 `#statCached` 拿到的 `stats.size`（`readBytes` 已拒绝 `stats.size > maxBytes`，传 `stats.size` 不会截断合法文件）。**`#readTextOrNull`（`:1226`）与 `#readTextForEdit`（`:1254`）是写冲突/替换基线，不传 `knownSize`**（防文件在缓存窗口内被外部追加后基线被截断），保持传 `undefined`。
4. **`workspaceFiles.read` 首页用窗口并发读，行切/编码规则只维护一份。**
   - 条件：`page.offset === 1 && info.size !== undefined && info.size <= capOf(service, 'maxBytes')`（且非 symlink 拒绝逻辑已在 `locateRemoteFile` 完成）。用 `fs.readByteRange(target, { offset: 0, length: info.size }, signal)`（内部走 `readHandle` 窗口并发）一次拿全字节，然后本地解码 + 切行 + NUL 检查；其余分支（`offset > 1`、超大文件、`size` 缺失）继续走原 `streamText` + `cutPage`。
   - 严格对齐现有语义：UTF-8 解码用 `TextDecoder('utf-8', { fatal: true })`（与 `streamText` 的 `decodeUtf8Stream` 一致），解码失败映射为 `FS_NOT_TEXT` 再经 `guardedFs` 转成 `workspace-file/not-text`；NUL 检查沿用 `workspace-file/not-text`（`"..." contains NUL bytes`）；`cutPage` 的按行切分、字节上限 `admit`、EOF 判定抽成一个可复用的内部纯函数（或输入统一为已解码字符串的共享 helper），让快路径与 `cutPage` 调用同一份实现，**不复制第二套行切算法**。响应仍返回 `{ offset, text, lines, eof, ...statFields(auth.sshPath, info) }`，`info` 仍是 `locateRemoteFile` 那次 stat 的结果（`readByteRange` 内部不再多打一次 stat——检查 `remote-fs.js:729-744` 已是无 stat 直达 `readHandle`，保持）。
5. **`lane: 'transfer'` 列为可选子项，不做硬依赖。** 大文件 `readBytes` 若切到 `lane: 'transfer'`，会与上传共用 `transferSftp` 且 `transferChannel` 打开失败时按设计**不降级**到 `control`（`engine.js:1848-1870` 注释明确）。因此：只有真机/集成测试证明大文件下载不拖累目录展开且不引入新失败分支时才启用；若担心交互，跳过此子项不影响本任务其余验收（在任务书验收处标注「可选未采用」及原因），或者实现为「文件大小超过阈值（如 256 KiB）才走 transfer lane，小文件仍走 control」。
6. **读围栏：保留越界拒绝语义，只做读快路径 + 单飞短缓存。**
   - `assertFencedRealpath` 新增明确的读分支（仅当 `verb === 'read'` 且 `options.includeLeaf !== false`）：先对 `start = normalizeRemotePath(remotePath)` 直接调 `realpathStrict(sftp, start)`（1 RTT，已存在文件不需要 `deepestExistingAncestor` 先 `lstat` 一次）；仅当失败码属于 `FS_NOT_FOUND`/`ENOENT` 时才回退原 `deepestExistingAncestor` 逻辑。roots 的 `realpathOrNull` 支持按 `${alias}\0${candidate}` 短 TTL 缓存（例如 30 s，仅缓存成功解析结果；`candidate` 本身作为 fallback 的原语义不变）。写路径（`verb !== 'read'` 或 `includeLeaf === false`，包括 `writeFenceRoots` 与 `#assertFencedParent`）一行行为都不改。
   - `src/routes/text.js` 的 `assertRemoteReadRealpath` 外层加「单飞 Promise + 短 TTL 结果缓存」：key 含 `alias`、`normalizeRemotePath(remotePath)` 与本次候选 root 列表指纹（排序后 join），TTL 不超过 1.5 s，只缓存成功结果；同时挂在 `router.invalidateRemote` 的同一清理链上（或暴露 `router.invalidateReadFence(alias, remotePath)` 由 `invalidateRemote` 调用，使本插件写入、builtin-fs 桥写入和 watcher 变化同步清掉围栏缓存）。TTL 窗口内即使远端手动换链接也有与现有 `stat` 元数据缓存相同的 ≤1.5 s 窗口，需与 `CACHE_TTL_MS` 保持一致口径并在代码注释写明。
7. **阶段二 A：`probe` 与正文复用（推荐「正文附带编辑判定 + 共享正文加载器按预览归属复用」方案）。**
   - 服务端 `read-text` 非 probe、非 sniff、非分页的正文分支（`text.js:911-915`）在已读到的 `current.raw` 上直接复用 `probeShape`（必要时导出纯函数），以嵌套字段 **`edit: { editable, reason, paged }`** 返回（`reason` 沿用现有 `probeShape` 的 code，`size > EDIT_MAX_BYTES` 或 `truncated === true` 时 `paged: true` 且 `reason: 'too-large'`），避免与正文顶层字段冲突，**零额外 I/O**。
   - 客户端加一个共享正文加载器（放在 `src/client/editor/` 下现有模块或新 helper 文件并同步 `@source-order`，不要制造新的 chunk borrow 环）：`loadSharedText(sessionId, path, queryExtra)` 对默认正文 GET（`sessionId` + `path`）按 `sessionId\0path` 共享**在飞 Promise**，完成后保留 ≤1.5 s 短缓存（与元数据缓存同量级）。`editor-panel.js:367`（`FileEditorPanel`，无 draft 时）和 `fileview/index.js:445`（`DocumentPreview`）都改为调它。
   - **按挂载位置区分 `FileEditAction`（`core.js:547-581`）**：
     - 它经 `apply.js:242` 注册在宿主文件动作槽，既可能和插件自绘预览（`fileview` 源码 / Markdown）同时挂载，也可能单独出现在**宿主原生预览**（正文由上游 `workspaceFiles.read` 提供）的工具栏里。
     - 当当前打开路径有插件自绘预览（`fileview` 提供「该 `sessionId+path` 正由插件预览展示」的只读查询，或用已暴露的 active preview 状态判定，不靠 DOM 猜测）时，`FileEditAction` 改调 `loadSharedText`（与正文组件共享同一个在飞请求，谁先挂载谁发起，另一方加入，**不依赖完成先后**）：据 `reply.edit`（`edit.editable` / `edit.reason` / `edit.paged`）设置铅笔状态，`edit.editable === true` 时不 `stashPreload`（`FileEditorPanel` 也从 `loadSharedText` 拿同一份正文与 `version`/`revision`）。若 `edit.paged === true`（正文 `truncated`），映射到现有 `refused` + `paged: true` 分支，不再额外发 `probe=1`。
     - 当路径由宿主原生预览展示（没有插件 `loadSharedText` 请求在跑或可加入）时，`FileEditAction` 保留原 `probe=1` 回退（此时有阶段一的围栏合并，且 `probe` 对 ≤64 KiB 的 `preload` 在用户稍后点编辑时仍可减少一次读取）。对保留的 `probe=1` 路径，`preloadedBodies` 增加一个合理 TTL（如 30 s）或在 `takePreload` 消费时检查年龄，避免无限期陈旧正文作为编辑基线。
   - 测试必须覆盖四种顺序/场景：① 插件源码预览 + 铅笔并发挂载（只发 1 次正文 `read-text`，0 次 `probe=1`）；② 插件 Markdown `DocumentPreview` 预览后切源码/显示铅笔（只共享正文，不重复拉全文）；③ 宿主原生预览下的 `FileEditAction`（回退 `probe=1`，行为与现在一致）；④ 超过 `EDIT_MAX_BYTES` 的文件正文 `truncated: true` 时铅笔显示 `paged` 可点状态且不重复下载。
8. **阶段二 B：watch 首帧加速（不破坏 `ready` 契约）与 TTL。**
   - **禁止**在 `fs.watch` 尚未证明 watch 可用前提前 `yield { kind: 'ready' }`：上游 `provider.ts` 把 `!await notices.ready` 当作 `watch-unsupported` 的信号并据此关闭流，提前发 `ready` 会把后续 watch 启动失败变成流中途错误而不是干净回退。
   - 改为缩短 `fs.watch` 启动本身：`startPushWatch` 的 `isDirectory` 查询改走带缓存的元数据通道（与 P45 互通缓存共享）；150 ms 存活确认窗口内**并行**做后续准备工作（例如对 push 已 `live` 的场景不做多余轮询首快照——`remote-watch.js:350` 已有 `if (live.close === undefined ...) await startPolling()` 不会重复起轮询，保持这一点）；push 探测阶段若需预读类型，用缓存避免重复 stat。
   - 元数据 `CACHE_TTL_MS` 从 1500 ms 调整到 4000–5000 ms（常量单点），前提是由 `invalidateRemote`（写路径、builtin-fs 桥、watcher 变化回调）主动失效保持可靠；写后读一致性测试必须覆盖「保存后立刻 `listDir`/`stat` 拿到新 `version`」。
9. **构建与行数纪律。** 只改 `src/` 与测试/脚本/文档，`lib/` 不手改：`scripts/build/build-lib.mjs` 负责整个 `lib/` 树（宿主逐文件 transform + `build-client.mjs` 浏览器 part + editor engine + raw client 脚本），所以改完统一跑 `npm run build` 和 `npm run check:lib`（`npm run check` 已含 `check:lib`、`check:docs`、`check:client-map` 与全量测试）。手写源码文件 ≤ 2000 行（`lib/` 不计）；`src/fs/remote-fs.js` 当前为 **2042 行**，已超过 2000 行上限，本次不得再净增其行数（净减或持平）：新增的元数据缓存互通/读围栏缓存 helper 抽到 `src/fs/` 下语义化命名的新模块（如 `src/fs/metadata-cache.js`、`src/fs/read-fence-cache.js`），`remote-fs.js` 只保留调用接线；新增文件在 `docs/development.md` 或其它清单里若需登记按现有检查处理。

## 复用

- 元数据缓存与失效：`src/fs/remote-fs.js` 的 `#cached`（已含在飞 Promise 共享与失败不缓存）、`#dropCached`、`invalidateRemote`（`:304-309`）、`CACHE_TTL_MS`（`:40`）。
- 窗口并发读：`src/fs/read-window.js` 的 `readHandle`、`READ_CHUNK_BYTES`、`READ_WINDOW`；`withSftpTimeout` 超时包装沿用。
- 行切与错误映射：`src/fs/workspace-files.js` 的 `cutPage`、`resolvePage`、`guardedFs`、`statFields`；`src/fs/remote-fs.js` 的 `decodeUtf8` / `decodeUtf8Stream`、`BINARY_SAMPLE_BYTES`、`readError` 包装。
- 围栏与读路由：`src/fs/remote-fs.js` 的 `assertFencedRealpath`、`realpathStrict`、`realpathOrNull`、`writeFenceRoots`；`src/routes/text.js` 的 `probeShape`、`probeRemote`、`describeRead`、`contextFor`、`assertRemoteReadRealpath`。
- 客户端请求与编辑入口：`src/client/kernel/index.js` 的 `requestJson` / `API`；`src/client/editor/core.js` 的 `FileEditAction`、`stashPreload`/`takePreload`；`src/client/editor/editor-panel.js`、`src/client/fileview/index.js` 的 `readText` 调用点。
- 引擎通道：`src/engine/engine.js` 的 `withSftp`、`transferChannel`、`streamChannel`。
- 测试基建与既有套件：
  - `tests/fs/remote-fs-smoke.mjs`、`tests/fs/read-window-smoke.mjs`、`tests/fs/workspace-files-bridge-smoke.mjs`、`tests/fs/local-changes-remote-smoke.mjs`
  - `tests/routes/text-routes-smoke.mjs`、`tests/routes/text-encoding-smoke.mjs`、`tests/routes/routes-smoke.mjs`
  - `tests/support/fake-sftp.mjs`（扩展记录 `stat`/`lstat`/`readdir`/`open`/`read`/`close`/`realpath` 调用次数的计数包装器，不破坏其它套件复用）与 `tests/support/module-graph.mjs` / `tests/support/plugin-host.mjs`
  - 新套件若新增独立文件，必须同时登记进 `tests/run.mjs` 的 `SUITES` 与 `tests/support/suite-files.mjs`（如适用，按现有文件映射格式），并跑 `npm run doc-numbers` 更新 `docs/development.md` 生成数字。

## 改造清单

### 阶段一（纯服务端；已实施 2026-12-28）

1. **元数据缓存互通与读路径复用（P45 + P46 的 stat 部分）**：`src/fs/remote-fs.js` 改 `#statCached`/`#lstatCached` 非符号链接回填互通；`streamText` 改用缓存 stat 并按 `stats.size` 封顶终止、去末尾空读；按需抽取 `src/fs/metadata-cache.js` helper 使 `remote-fs.js` 行数不增长。
2. **首页并发读与精确 READ 窗口（P46）**：抽 `src/fs/read-window.js` 保持单窗口实现，必要时让 `readHandle` 支持 `expectedBytes` 提示收缩首窗；`#readWhole` 增加可选 `knownSize` 并由 `readText`/`readBytes` 传入（写基线路径不传）；`src/fs/workspace-files.js` 的 `makeReadMethod` 在首页且 `size <= maxBytes` 分支改走 `readByteRange` + 共享行切/解码校验，其余分页分支不变。
3. **读围栏快路径与单飞短缓存（P47 服务端）**：`assertFencedRealpath` 增加 `verb === 'read' && includeLeaf !== false` 的单次 `realpath` 快路径（ENOENT 回退原祖先遍历）、root `realpath` 成功结果短缓存；`src/routes/text.js` 的读围栏加单飞 + ≤1.5 s 成功缓存，接入 `invalidateRemote` 清理链；写路径（`writeFenceRoots`、save/write/edit、`#assertFencedParent`）零语义变化。
4. **（可选，未采用）读取 lane 隔离**：未启用阈值化 `lane: 'transfer'`；原因见实施记录。
5. **阶段一测试**：扩上述 `fs`/`routes` 既有套件（或新增 1 个集中套件，如 `tests/fs/open-latency-smoke.mjs`，登记 `SUITES` 与映射）：
   - 用计数 fake SFTP 断言上面「目标」节的往返预算（目录 list 冷展开 ≤2、TTL 内重展开 0 次 stat/lstat；`locateRemoteFile` ≤1 次元数据读且紧随的 `streamText` 0 次额外 stat；`readBytes` 10 KiB 只发 1 个 `sftp.read`；2 MiB 首页 `read` 正文等待轮数 ≤3；并发正文+probe 围栏共享且外部越界符号链接仍拒绝 `FS_OUTSIDE_WORKSPACE`）。
   - 语义回归：非 UTF-8 文件首页仍报 `workspace-file/not-text`（不是乱码、不是 500）；含 NUL 文件仍报含 NUL 的 `not-text`；首页 `lines`/`text`/`eof` 与旧 `streamText + cutPage` 逐字节一致（含 CRLF、末行无换行、单行超 `maxBytes` 报 `workspace-file/too-large`、空文件、恰好页边界）；符号链接目录/文件在 `lstat` 与 `stat` 缓存下不串类型；写路径基线不受缓存 `size` 截断影响。
   - 反向验证（改了读围栏与缓存失效，按 `CONTRIBUTING.md` 必须做）：新增或扩展 `scripts/reverse/reverse-verify-*.mjs`（如 `reverse-verify-read-fence.mjs`），至少跑三种变异确认测试变红并还原：① 删掉读围栏的「必须落在 resolved roots 内」判断；② 让符号链接的 `stat`/`lstat` 缓存互相污染；③ 让写入后 `invalidateRemote` 不清读围栏缓存。脚本改完源码须自动还原工作区。

### 阶段二（跨层合并与 watch 首帧；待用户确认后独立实施）

6. **probe 与正文合并（P47 客户端）**：正文路由响应附 `probeShape` 派生的编辑判定字段（建议 `edit` 嵌套对象 `{ editable, reason, paged }`；自有 HTTP 路由无 typert 限制）；实现 `loadSharedText` 在飞/短窗共享加载器并接入 `FileEditorPanel`、`DocumentPreview`，以及**仅在插件自绘预览激活时**接入 `FileEditAction`（宿主原生预览下保留 `probe=1` 回退）；给保留回退路径用的 `preloadedBodies` 加 TTL。新增 client helper 文件时同步 `src/client/editor/index.js`（或所属 part）的 `@source-order` 与 `src/client/chunks.js` 依赖检查。
7. **watch 首帧与 TTL（P48）**：`startPushWatch` 的类型判断接入元数据缓存；核对 `ready` 仍在 watch 可用后才发出；`CACHE_TTL_MS` 调至 4–5 s（含注释说明写/watcher 主动失效）。
8. **阶段二测试**：`tests/routes/text-routes-smoke.mjs` 补正文响应的编辑判定字段；客户端测试（沿用现有加载 `client.editor.js` / chunk 的替身方式，如 `tests/client/` 下现有 editor 相关套件）覆盖缓存命中不再发 `probe=1`、缓存过期回退 `probe=1`、Markdown 与源码两种预览顺序、并发挂载只发 1 次正文请求；`tests/fs/remote-fs-smoke.mjs` 或 watch 套件断言保存后立刻读拿到新 `version`（TTL 调大后不被旧缓存遮蔽）。
9. **文档与产物**：`docs/architecture.md`（缓存互通与 TTL/失效规则、读围栏快路径）、`docs/features.md` 或 `docs/ui.md`（如提到预览行为则同步一句，无行为可见变化则不改用户手册）、`CHANGELOG.md` 的 `## [未发布]` 下按 `### 性能` 或既有分类写结论与边界（不写 FX/13 编号）；`npm run build`（涉及 client part 时确认 `check:client`/`check:lib` 全绿）、`npm run doc-numbers`、`npm run check` 全绿。实施完成后按约定把落点写回 `docs/FX/README.md` 总表、记录写入 `docs/FX/implemented-notes.md`、删除本任务书（或阶段二未做则保留并改为仅含阶段二的任务书），并同步 `docs/README.md` 的 FX 行。

## 实施步骤

1. 先跑基线：`node tests/fs/remote-fs-smoke.mjs`、`node tests/fs/workspace-files-bridge-smoke.mjs`、`node tests/fs/read-window-smoke.mjs`、`node tests/routes/text-routes-smoke.mjs` 确认起点绿；用 `wc -l src/fs/remote-fs.js`（PowerShell 用 `(Get-Content ...).Count`）确认当前行数。
2. 给 fake SFTP 加调用计数，先写「现状往返次数」断言确认测试基建计数准确，再按阶段一 1 → 2 → 3 逐步实现到目标预算（每步先确认新预算断言在旧实现上红、在修复后绿），跑阶段一反向验证脚本（三条变异均变红且自动还原）。
3. 阶段一全量 `npm run check` 通过后本地提交（用仓库惯用的 `fix:` 前缀 + 中文祈使句，一个提交一件事，代码与文档按既有惯例分开；不 push）。有真机条件时在一台高延迟 SSH 主机（RTT 100–300 ms）上实测「展开 5 个目录」「打开 10 KiB / 1 MiB / 2 MiB 文本」的体感与 DevTools Network 耗时并记录；无真机把真机项标「未验证」，不得把 CI 时间写成真机实测。
4. 确认用户是否需要阶段二后，再按改造清单 6–8 实施并独立跑 `npm run check`、提交与（可选）真机复测。

## 约束

- 不放宽 mounted-root、realpath 或写入围栏；非符号链接 `stat`/`lstat` 缓存互通是唯一允许的缓存合并，符号链接绝不混用。任何新增 `catch {}` 必须有注释或诊断日志，新诊断走 `src/core/diagnostics.js` 而非 `ctx.logger.debug()`。
- 读围栏缓存与元数据缓存只缓存成功结果；拒绝（`FS_OUTSIDE_WORKSPACE`、`FS_NOT_FOUND` 等）走现有即时抛出，不把权限拒绝缓存成「长期不可读」。
- `src/routes/**` 不 import `src/engine/engine.js`；`src/core/` 不 import 内层模块；不引入新 npm 运行时依赖；不新增 chunk（除非确有必要并按 `CONTRIBUTING.md` 登记 `borrows`）。
- 手写源码 ≤ 2000 行（`lib/` 不计），`remote-fs.js` 本次净增行数 ≤ 0（新增 helper 拆到 `src/fs/` 新文件并说明为什么独立成文件）；源码注释用英文、文档用简体中文。
- 不改 `workspaceFiles` 的 `typert` 返回 schema：本任务的 `edit` 编辑判定字段**只加在插件自有 HTTP 路由 `read-text` 的正文响应上**，不改 `src/fs/workspace-files.js` 的 `makeReadMethod` 返回字段（避免上游 `typert.host.js` schema 序列化/校验拒绝未知字段）。`workspaceFiles.read` 仍只改底层字节获取方式与行切复用，输出字段保持原样。
- 未经明确准许不 `git push`、不打 tag、不 publish；本地提交不混代码与无关文档。

## 验收标准

- 阶段一：计数替身下的往返预算全部达标（目录 list 冷展开 ≤2 次元数据/列目录请求、缓存内重展开 0 次 stat/lstat；`locateRemoteFile` ≤1 次；`streamText` 0 次额外未缓存 stat 且无末尾空读；10 KiB `readBytes` 仅 1 个 `sftp.read`；2 MiB 首页 `read` READ 批次轮次 ≤3；并发正文+probe 共享读围栏）；越界符号链接 `realpath` 仍拒绝 `FS_OUTSIDE_WORKSPACE`；写入围栏与分页/NUL/编码行为回归全绿；三条围栏/缓存反向变异均把测试打红并自动还原；`npm run build` 与 `npm run check` 全绿。
- 阶段二（若实施）：插件自绘预览（源码/Markdown）打开文件时，正文与铅笔共享同一次 `read-text`（不并发发 `probe=1`、≤64 KiB 不再双下正文）；宿主原生预览下的 `FileEditAction` 正常回退 `probe=1`；watch `ready` 仍在确认 watch 可用后发出；TTL 调大后保存/上传/远端变更经 watcher 后读取不到陈旧版本；`npm run check` 全绿。
- 文档与 CHANGELOG（如有已发布行为变化）同步，`doc-numbers`、`check:docs` 通过；按仓库约定更新 `docs/FX/README.md` 落点并处理本任务书去留。

## 风险与对策

- **`remote-fs.js` 已超 2000 行**：当前文件约 2042 行，直接往里加缓存助手会触碰仓库行数上限（即使 `lint` 未钉死，也违反用户既定规则）。对策：把元数据缓存/读围栏缓存抽成独立模块（如 `src/fs/metadata-cache.js`），`remote-fs.js` 只做调用与接线。
- **缓存互通导致符号链接类型误判**：`stat` 跟随链接、`lstat` 不跟随，混缓存会把指向目录的链接报成普通目录或反之。对策：只有 `!stats.isSymbolicLink?.()` 时才双写两个缓存 key，并在测试中放「链接到目录」「坏链接」「链接到文件」三组样本。
- **读围栏缓存放宽安全窗口**：缓存真实路径解析结果后，1.5 s 内远端改换 symlink 可能绕过当次 realpath。对策：TTL 与既有 `CACHE_TTL_MS` 对齐且只缓存成功结果、挂 `invalidateRemote`、root 与目标分别限定时长；在 `docs/architecture.md` 写明与元数据缓存同量级的失效窗口。
- **`workspaceFiles.read` 快路径改变编码/截断报错**：`streamText` 是流式 `TextDecoder` + 前 8 KiB NUL 检查，`readByteRange` 是全量字节。对策：统一用 `fatal: true` 解码整个已读字节（`info.size <= maxBytes` 已保证 ≤2 MiB，内存有界）、NUL 检查用完整返回文本的 `\0`（与原 `read` 对 `page.text` 的检查一致），并用等价性测试钉住。
- **`lane: 'transfer'` 与上传争抢或改变失败模式**：`transferChannel` 失败不降级 `control`。对策：默认不启用或只对大文件启用并单独验证，不把它作为阶段一通过的前提。
- **`preloaded` 无 TTL 的陈旧基线**：现有 `takePreload` 可能消费几分钟前 `probe` 留下的正文。对策：阶段二顺手给 `preloadedBodies` 加 TTL（或改由短窗正文缓存承载），不在本任务里扩大编辑器冲突检测机制改动。

## 相关

- [docs/FX/README.md](./README.md)：问题总表 P45–P48 与依赖关系
- [FX/12 实施记录](./implemented-notes.md#fx12-全量源码迁移到-src2026-12-23)：`src/` 手写、`lib/` 产物与 2000 行上限约定
- [CONTRIBUTING.md](../../CONTRIBUTING.md)：围栏改动反向验证、构建与提交规则
- [docs/README.md](../README.md)：文档写作与相对链接约定
