# FF/36 · SFTP 多路复用与并发传输（候选 C12）

> 状态：已在 ff-26 分支完成（2026-12-25），未随 0.4.8 发布。优先级：未定。复杂度：中到高。前置说明：尚无性能基线数据，因此 `transferConcurrency` 默认保持 1（串行），并发需显式开启。
> 来源：[FF/24 候选 C12](./24-open-items.md)。实施前行为：单连接串行 256 KiB 分片（默认模式仍为串行，`transferConcurrency` 默认 1）；连接池与 `read-window` / `byte-window` 已存在。

## 背景

传输目前在一个 SSH 连接的一条 SFTP 会话上按 256 KiB 分片串行读写。浏览、监视和传输共用这条会话时，大文件传输会拖慢目录刷新；单文件内部也没有并发分片。连接池与字节窗口已经存在，但传输还没有利用第二条 SFTP 会话，也没有并行在途分片。

候选建议：在连接池上开第二条 SFTP 会话专供大文件传输，配合断点续传做真正并行。但在没有性能基线前盲目并发可能只是把队列搬到别处，因此任务书要求先有测量证据。

## 目标

1. 为每个 SSH 连接增加惰性的「传输通道」：第二条 SFTP 会话，与浏览/控制通道分离。
2. 传输操作使用传输通道；单文件可在字节窗口限制内并行读写多个分片，进度单调、断点续传不产生空洞或重复写。
3. 控制通道在传输期间仍可响应目录浏览/状态查询；断线时两条通道一起失效，写操作仍保持「结果未知」语义。

## 关键设计决策

1. **两条 lane，同一连接。** 连接记录增加惰性 `transferSftp`；`Engine.withSftp(alias, operation, { lane: 'transfer' | 'control' })` 选择通道。默认仍是 control；只有大文件读写显式走 transfer。两条 lane 共享同一认证、主机密钥固定、连接生命周期和诊断。
2. **先做通道分离，再做分片并行。** 第一阶段：传输走第二条 SFTP 会话，单文件仍串行；验证浏览不被阻塞、生命周期正确。第二阶段：在 transfer lane 上并行多个分片，受字节窗口约束。不要把两步合成一个不可回退的大改。
3. **并行度有上限且可配置。** 默认在途分片数不超过 2–4 个（具体常量由基线决定），并受现有 `byte-window` 字节预算约束；不因为文件大就无限并发。常量放在传输域，不要散落在路由或客户端。
4. **每个分片有明确偏移和完成确认。** 读/写都按 offset 定位；只有收到成功确认的字节才计入进度和可续传前缀。失败时取消未完成分片，保留连续已完成前缀；续传从该前缀继续，不假设乱序完成的中间块安全。
5. **写操作不自动重放。** 传输中连接断开时仍返回 `outcome: 'unknown'`；不能因为还有并行分片就自动重试整块写入。恢复由用户/上层重新发起，先用 probe 确认已落盘部分。
6. **连接生命周期一致。** 关闭/重连/主机密钥变化时同时关闭两条 lane；新的连接重新惰性打开。transfer lane 打开失败时，传输明确失败，不悄悄退回 control 通道。
7. **先测量后并发。** 实施前必须有 FF/22 阶段 3 的 3.4 基线或真实瓶颈数据；没有证据时不改默认并发度。任务书保留设计，不承诺立即启用。

## 复用

`src/engine/engine.js` 的 `withSftp`、连接池记录、`acquire`/`closeRecord`；`src/transfer/transfer.js` 的 `transferFile`、`CHUNK_BYTES`、`sftpReadHandle`/`sftpWriteHandle`、续传 probe；`src/core/byte-window.js` 的字节窗口；`src/fs/read-window.js` 的读窗口；`tests/support/fake-sftp.mjs`、`fake-upload-sftp.mjs`。

## 改造

1. `src/engine/engine.js`：连接记录增加 `transferSftp`；`withSftp` 支持 `lane`；打开/关闭/重连时管理两条会话；错误与诊断标明 lane。
2. `src/transfer/transfer.js`：大文件传输改走 transfer lane；实现分片并行与连续前缀跟踪；保留现有单文件上限、续传 probe、校验与 `outcome: 'unknown'` 语义。
3. 传输队列/进度：确保并发分片下进度单调、字节计数只在确认后增加；取消时停止调度新分片并等待已发出分片的结果。
4. 测试：假 SFTP 提供两条会话，验证 control 不被 transfer 阻塞；并发分片数/字节预算；偏移不重叠；失败后续传无空洞；断线后不自动重放；关闭时两条 lane 都清理。
5. 文档：`docs/architecture.md` 的连接池与传输；`docs/development.md` 测试；`docs/troubleshooting.md` 传输慢/断线；`CHANGELOG.md`。

## 实施步骤

1. 记录基线：大文件上传/下载在单 lane 下的吞吐、延迟、浏览响应；确认瓶颈。
2. 第一阶段实现第二条 lane 与 `lane` 选项，验证控制通道不被阻塞；保持单文件串行。
3. 第二阶段实现分片并行、字节预算、连续前缀和取消；补失败/续传用例。
4. 真机验证：大文件传输时目录刷新；中途断线；续传后文件哈希一致。
5. 更新文档，跑全量检查，提交。

## 约束

- 不新增信任路径：第二条会话使用同一主机密钥固定与认证。
- 不自动重放写操作；不把未知结果说成成功。
- 不在没有字节预算的情况下无限并发；默认值由基线决定。
- 不改变 256 KiB 分片语义之外的协议；不新增运行时依赖。
- 传输失败不能留下被当作完整的文件。

## 验收标准

- 大文件传输期间，控制通道仍能完成目录列表/状态查询（假 SFTP 与真实主机各验证）。
- 并行分片不重叠、不丢字节；成功传输的本地/远端哈希一致。
- 传输中断后，续传从连续已完成前缀开始，不产生空洞或重复写入。
- 连接关闭/重连时两条 lane 都被清理；没有泄漏的 SFTP 会话。
- 没有基线数据时不改变默认并发度；相关套件与 `npm run check` 全绿。

## 风险

- **并行写语义**：SFTP 服务端对同一文件多个偏移写入的支持/性能不一致；必须先验证目标主机。乱序完成时只承认连续前缀。
- **内存/带宽**：并行分片会把窗口放大；必须受字节窗口和队列上限约束。
- **连接池竞争**：第二条会话也占用连接资源；大量并发传输可能影响连接池，需要限制每主机 lane 数。
- **收益不确定**：如果瓶颈在 WAN 延迟/服务端磁盘，第二条会话未必提升；基线是前置条件。

## 明确不做

- 不做多主机并行传输调度（现有队列已有跨主机上限）。
- 不做压缩/去重/增量同步。
- 不做断线自动恢复运行中的写操作。
- 不做 SFTP 协议层自定义扩展。

## 附：关键位置（行号会漂，按函数名找）

- 连接池：`src/engine/engine.js` 的 `withSftp`、`acquire`、`closeRecord`。
- 传输：`src/transfer/transfer.js` 的 `transferFile`、`sftpReadHandle`、`sftpWriteHandle`。
- 字节窗口：`src/core/byte-window.js`、`src/fs/read-window.js`。
- 测试：`tests/support/fake-sftp.mjs`、`tests/transfer/`。

## 实施结果（2026-12-25）

- 双 lane：`withSftp(alias, operation, { lane: 'transfer' })` 使用惰性单飞打开的 `record.transferSftp`，失败发 `degraded` 诊断并抛错，不回退 control；连接断开/`closeRecord` 同时清理两条会话。
- 单文件上传/下载字节流走 transfer lane，元数据、暂存发布与探测走 control lane。`transferConcurrency`（顶层或 `engine.transferConcurrency` 或 `transferFile` options）默认 1，范围 1–4；`>1` 时按偏移不重叠读写，进度与续传只按连续完成前缀推进（并发 sidecar 增加 `contiguousBytes`），失败收缩暂存至连续前缀，写分片不自动重放。
- 验证：`connection-lifecycle` 77（基线 51，+26）、`transfer` 256（基线 213，+43）及 retry/packed/incremental/conflict 回归全绿；未在真实 SSH 主机上测第二会话吞吐收益。
