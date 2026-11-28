# FF/15 · 目录传输加速：打包流式 + 增量跳过

> 状态：**已完成**（2026-11-28，见文末「实施记录」）。优先级 **P1**。复杂度：高（约 1 周）。前置：无。**它是 [FF/17](./17-jobs-panel-prompt.md) 的前置**（产出 `engine.execStream`）。对应问题：[FX P6](../FX/README.md)。

## 背景

目录传输今天只有一条路：`uploadTree` / 逐文件 `transferFile`（`lib/transfer/transfer.js`）。每个文件至少一次 `open` + 若干 `write` + `rename`，在 200–300 ms 的链路上，几千个文件的目录要几十分钟。`lib/report/capabilities.js` 的 `UNPROBED_CAPABILITIES` 明确写着 `tar` → "no code path shells out to tar"、`rsync` → "incremental sync is not implemented at any level"。

## 目标

两档加速，不改 `ssh_workspace_transfer` 的参数形状：

- **packed**：远端有 `tar` 时，目录上/下传各走**一条流**（上传：本机 tar 流 → SFTP 写远端暂存 → 远端 `tar -xf` 到暂存目录 → `mv`；下载：远端 `tar -cf -` → 流式写本机暂存 → 本机解包）。
- **incremental**：无 `tar` 时仍逐文件，但先用**一次** exec 批量取 `size + mtime`，与本地 `sourceIdentity` 比对，相同即 skip。

结果对象新增 `mode: 'packed' | 'incremental' | 'per-file'`、`skipped`、`bytes`。

## 复用

- `lib/transfer/transfer.js`：`transferFile` 的分块与暂存-发布、`uploadTree` 的名字排序、`DEFAULT_MAX_BYTES`。
- `lib/transfer/transfer-rules.js`：`sourceIdentity(stats)`、`treeFilter(rules)`、`decideConflict`、`planResume`。
- `lib/transfer/archive.js`：已有 zip / tar 的**本机**实现（`downloadTreeAsArchive`），可反向用于「下载流解包」与「上传流打包」。
- `lib/engine/engine.js` 的 `exec`：退出码判定、`StringDecoder`、断线不重试已产生输出的命令——新方法要沿用这些语义。
- `lib/report/capabilities.js`：把 `tar` 从 `UNPROBED` 移回 `TOOL_CAPABILITIES`（它真的会被执行了）。

## 改造

1. **`engine.execStream(alias, { command, signal, cwd })`** → `{ stdout: Readable, stderrTail: () => string, result(): Promise<{ exitCode }>, terminate() }`。
   - 退出码判定与 `exec` 完全一致：`undefined` / `null` 均 reject（连接丢失），非零 exit 是有效结果。
   - stdout 不设收集上限（流式消费方自己限），stderr 只留尾窗 16 KiB。
   - 连接 `holds` 在流结束或 `terminate` 后释放。
2. **packed 上传**：本机 `tar.create()` 流 → `transferFile` 的 SFTP 写路径写到远端 `<目标同级>/.dsh-up-<id>.tar` → `tar -xf <暂存> -C <暂存目录>` → `mv` 到目标（目标存在时按 `conflict` 策略处理，`refuse` 不动任何东西）→ 清理暂存。成员数上限 20 000，解包字节上限 `DEFAULT_MAX_BYTES × 4`，超出中止并清理。
3. **packed 下载**：`tar -cf - -C <根> .` → 本机暂存文件 → `archive.js` 解包到目标目录（目标存在时同上）。
4. **路径穿越**：解包前逐成员校验，规范化后以 `..` 开头或为绝对路径 → 整体中止、清理、返回 `EIMPORT`。
5. **incremental**：一次 exec 跑 `find <root> -type f -printf '%s %T@ %p\n'`（GNU）；输出形状不符（非 GNU、带错误行、路径非绝对）→ 回退 per-file，**不猜**（与 `dirsListingCommand` 同一原则）。本地侧用 `fs.stat` 取同字段；任一侧取不到就当「不同」。
6. 能力探测加 `tar`；结果经 `/status` 下发，客户端进度浮层按 `mode` 显示不同文案。

## 实施步骤

1. `tests/exec-stream-smoke.mjs`：流式读取、`terminate` 阶梯、断线 reject、`holds` 释放。
2. `tests/transfer-packed-smoke.mjs`（`tests/support/fake-ssh-server.mjs` 模拟 tar 流）：上传、下载、成员上限、路径穿越拒绝、`conflict` 四种策略。
3. `tests/transfer-incremental-smoke.mjs`：身份比对、skip 统计、非 GNU find 回退。
4. 真机 WAN（≥ 100 ms）1000 文件目录，三种模式各测一次，把数字写进 `docs/development.md` 新节「传输性能测量」。
5. 反向验证 ≥ 4 处；`npm run check` 全绿。

## 约束

- 不引入 `tar` / `rsync` 的 npm 依赖：本机侧用 `archive.js` 已有的实现；远端只调用系统 `tar`。
- 上传的暂存目录与目标**同级**（同一文件系统），`mv` 才是原子的；跨文件系统时退回逐文件。
- `verify: true` 在 packed 模式下仍要给出远端/本地 SHA 比对（对整个归档或逐文件均可，但结果里要说清是哪种）。
- 远端非 POSIX 主机（见 [FF/19](./19-non-posix-remote-prompt.md)）不在本轮范围。

## 验收标准

- 1000 文件目录、≥ 100 ms 链路：packed 耗时 ≤ per-file 的 1/5（有测量记录）；incremental 在二次传输时 skipped ≥ 95%。
- 无 `tar` 主机行为与今天逐字节一致（`mode: 'per-file'`）。
- 路径穿越用例被拒且目标目录无残留。
- `verify: true` 三种模式都给出比对结论或「unverified」。
- `npm run check` 全绿；CHANGELOG；`docs/features.md`「四、传输」与「九、降级矩阵」同步；`docs/tools.md` 结果字段更新。

## 风险

- tar 炸弹（成员数 / 解包字节双上限）；busybox `tar` 的 `printf` 不支持 → 探测时同时验 `tar --version`，不符就退 incremental。
- 流式中途断线：暂存文件必须清理；续传（`resume`）在 packed 模式下**不支持**，结果里明说，不要假装支持。

## 实施记录

落点：

- `lib/engine/engine.js`：新增 `execStream(alias, {command, cwd, signal, timeoutMs, audit, channel})` → `{stdout, stderrTail(), result(), terminate()}`。stdout 是真 `Readable`（背压时 pause，drain 后 resume）；stderr 只留 16 KiB 尾窗；**非零退出是有效结果**、通道没报退出状态时 reject（半条流不是一条流）；settle 只释放一次。`tests/exec-stream-smoke.mjs`（26 项）在假通道上钉住这些，反向验证 4 处分别红 4/3/1/2 条。
- `lib/transfer/tar-entries.js`（新）：`parseTarHeader` / `tarEntries` / `assertMemberPath` / `TarImportError`（code `EIMPORT`）。支持 ustar prefix、GNU `L`、pax `x`/`g`、目录与普通文件；绝对路径、`..`、NUL 成员名整体中止。文件成员的 `chunks` 必须在取下一个成员之前消费完（文档里写明，下载路径按此用）。
- `lib/transfer/packed.js`（新）：`chooseTreeMode`（tar → packed；否则 incremental；显式 packed 但无 tar → incremental）、`packedUpload`、`packedDownload`、`incrementalUpload`、`incrementalDownload`、`parseFindListing`、`findListingCommand`、`transferTree` 前门。上传边打包边哈希，暂存写成功后一条 `tar -xf` 解开；下载 `execStream` 边收边哈希、`tarEntries` 解到本地暂存、再逐成员按冲突策略落位。`verify: true` 比对**整个归档**并在结果里写 `{ mode: 'archive', matches, detail }`；`resume` 在 packed 下不支持，结果带 `resumeSupported: false`。
- `lib/surface/tools.js`：`recursive` 分支改走 `transferTree`，结果带 `mode` / `skipped`；output schema 增加 `mode` 枚举。
- `lib/report/capabilities.js` + `engine.probeCapabilities`：`tar` 移回 `TOOL_CAPABILITIES`，探测多打一行 `dsh-env:tar:%s`（`tar --version | head -n 1`），只有 `GNU tar` / `bsdtar` 才算可用——BusyBox 的 `tar` 应答 `command -v` 却吃不下 GNU 参数形状。`tar` 从 `UNPROBED_CAPABILITIES` 删除，注释段落改写。
- `lib/fs/remote-fs.js`：新增并导出 `sftpUnlinkOrNull` 原语（暂存清理用；「文件本来就不在」按成功处理，否则 refused 的传输会在 finally 里覆盖真正的失败原因）。
- 测试：`tests/support/packed-host.mjs`（宿主替身：假 SFTP 树 + 只认四种命令的 shell，用本插件自己的 `tarStream` 造包、`tarEntries` 解包，所以「树到了」是对发送字节的断言）；`tests/transfer-packed-smoke.mjs`（70 项）、`tests/transfer-incremental-smoke.mjs`（38 项）；两个套件都进了 `tests/run.mjs`。

有意偏差（与任务书的差别）：

1. **快路由宿主能力决定，不由调用方指定**：任务书没写 `mode` 参数，实现里 `mode` 是可选覆盖（`packed` / `incremental` / `per-file`），默认自动选。显式请求 `packed` 而宿主无 `tar` 时诚实退到 incremental，不抛错——「宿主没有这个工具」不是用户的错误。
2. **incremental 的身份是 `大小:mtime 毫秒`（不是大小）**：任务书写「与本地比对跳过相同文件」没说口径。只比大小会跳过原地改短又改回原长的文件；比 mtime 才是「内容可能变了」的保守答案。
3. **`find` 形状不符时返回 `{mode:'per-file'}` 而不是猜**：`-printf` 是 GNU 专有，拿别的 `find` 输出去比 mtime 会跳过错文件。
4. **packed 上传不预先读整棵树进内存**：成员清单只记 `rel/size/mode/mtime`，字节在打包时逐文件流式读。
5. **下载的冲突判定在解包之后**：先在暂存目录里解到完整树，再逐成员决定，所以 `refuse` 仍能在目标目录落第一个文件之前失败；代价是一次额外的本地 rename（跨文件系统时退化为 copyFile）。
6. **`packedUpload` 在 `verify` 失败时抛错而不是返回 `matches:false`**：字节不同就是传输失败，不是「成功但没校验」。

反向验证：把 incremental 的身份比较改成恒真 → 3 条红；把 packed 的 `refuse` 预判改成恒假 → 4 条红（含「宿主写入计数为 0」）；`tar` 探测门（GNU/BSD）由 capabilities-smoke 的 GNU / bsdtar / BusyBox / 无版本行四个用例钉住。

未验证的部分：本机没有 1000 文件、≥ 100 ms 的真实链路，任务书里「packed ≤ per-file 的 1/5」这条性能验收没有测量记录；也没有在真实 BusyBox 宿主上跑过，BusyBox 行为由探测门与假答案覆盖。
