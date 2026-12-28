# docs/FX —— 问题修复任务书

> 定位：**已确认的问题**（有代码证据或文档自述），每份是一份可直接交给实施者的任务书。
> 与 [FF](../FF/README.md) 的分工：FF 回答「下一步做什么功能」，FX 回答「现在哪里坏了、哪里脆、怎么修」。
> 一份 FX 可以引用多份 FF：当问题的唯一正解就是一个新功能时，这里只留一行指针，不重复写方案。
>
> 编号与 FF 同一套风格：`NN-<topic>-prompt.md`。文件头的「依赖」一节写清楚它必须排在哪个 FF / FX 之后。
>
> **01–03 已完成**（2026-11-28），三份任务书已于 2026-11-29 删除（与 FF 02–10 同一约定）；实施时定下的取舍、反向验证与未验证清单在 [implemented-notes.md](./implemented-notes.md)。
> **04–07 已实施并验证**（2026-12-05 逐条提交，2026-12-07 补齐测试并发布 0.4.2）：访问边界、传输完整性、存储/生命周期、客户端可靠性四组已确认问题。四份任务书随完成一并删除，与 01–03 同一约定：提交号、有意偏差、反向验证与未验证范围全部收在 [implemented-notes.md](./implemented-notes.md#fx0407-审查修复2026-12-052026-12-06-验证)，本页只留问题、证据与落点。
> **P32–P33 已修复**（2026-12-13，随 0.3.0-rc.1 升级全功能排查，发现即修、无独立任务书）：校验错线与门控假红两组，随后的代码审查又补了 upload rename 镜像、skip 契约与含引号路径的替身修正；取证与取舍见 [implemented-notes.md](./implemented-notes.md#fx08-升级审查修复p32p332026-12-13)，优化 / 重构 / Future 沉淀见 [FF 实施记录](../FF/implemented-notes.md)。
> **09 已实施**（2026-12-22）：承接 P34–P36、P38（SFTP / 连接生命周期、请求体中断处理与 peer 兼容测试；P37 按用户要求不实施）；任务书已按约定删除。
> **10 已实施**（2026-12-23）：review-v0.4.6 唯一 High（客户端手写巨型 bundle）已按任务书完成 esbuild 真模块化、入口 18 section 拆分与 panel/editor/styles 领域化；任务书已删除，取舍与验证见 [implemented-notes.md](./implemented-notes.md#fx10-客户端构建链路正规化2026-12-23)。
> **11 已作废并并入 FX/12**（2026-12-23）：手写源码行数上限放宽到 2000 行，原 ≤800 / 1000 与十文件拆分地图作废；仅剩的两个超标文件并入 FX/12，任务书已删除。
> **12 已完成**（2026-12-23）：P44——全量手写源码迁入 `src/`、统一构建产出 `lib/`；行数上限 2000，语义化文件名 + `@source-order` 显式顺序。任务书已按约定删除，取舍与验证见 [implemented-notes.md](./implemented-notes.md#fx12-全量源码迁移到-src2026-12-23)。
> **13 阶段一已实施**（2026-12-28）：P45–P48——远端打开目录与文件慢（串行 SFTP 往返多、`stat`/`lstat` 缓存隔离、读围栏逐请求重算、≤64 KiB `preload` 双下与 watch `ready` 闸门）。阶段一（纯服务端：元数据缓存互通、窗口读、读围栏单飞短缓存）已完成并验收；阶段二（客户端 probe 合并 + watch/TTL）待用户确认，任务书保留阶段二部分；见 [13-remote-open-latency-prompt.md](./13-remote-open-latency-prompt.md) 与 [implemented-notes.md](./implemented-notes.md#fx13-远端打开延迟优化阶段一2026-12-28)。
> **14 已立项**（2026-12-28，待实施）：P49——诊断分级三档化（`ERROR` / `WARN` / `UNKNOWN`）与状态点配色（红 / 黄 / 灰 / 绿）；后端 `diagnose()` 产出权威等级、消除前端按 id 猜级别与 `gave-up` 正常停用误报、补 `ssh2`/peer 加载失败兜底。见 [14-diagnosis-severity-levels-prompt.md](./14-diagnosis-severity-levels-prompt.md)。
> **v0.4.6 审查报告已处理完毕并删除**（2026-12-24）：High / Medium / Low 与第 3–5、7–8 节均已修复、已补测、已回答或经用户决定不做（第 5.2 项不做；两项 Medium 为记录在案的设计限制）；第 6 节 Future Roadmap 6 项已移入 [docs/FF/24-open-items.md](../FF/24-open-items.md) 候选功能 C10–C15（未立项）。

## 文档索引

| 文件 | 内容 | 状态 |
| --- | --- | --- |
| [README.md](./README.md) | 本页：问题总表 P1–P48、分组理由、依赖关系 | 完成 |
| [implemented-notes.md](./implemented-notes.md) | 已完成任务书的实现记录（01–10、P32–P33、P39–P41、FX/12、review-v0.4.6 补充）：取舍、反向验证、未验证清单 | 完成 |
| [13-remote-open-latency-prompt.md](./13-remote-open-latency-prompt.md) | FX/13 任务书：远端目录与文件打开延迟优化（P45–P48，阶段一服务端去重与窗口读已完成 + 阶段二 probe 合并与 watch/TTL 待实施） | 阶段一完成 |
| [14-diagnosis-severity-levels-prompt.md](./14-diagnosis-severity-levels-prompt.md) | FX/14 任务书：诊断分级三档化（P49，ERROR/WARN/UNKNOWN 口径、状态点红黄灰绿、`gave-up` 停因与 peer 兜底） | 待实施 |

## 问题总表

| # | 问题 | 证据 | 处置 | 落点 |
| --- | --- | --- | --- | --- |
| P1 | 逐文件变更捕获是远端盲区（`captureFile()` 走 `node:fs` 拿裸远端路径，两次 `ENOENT` 后整条记录丢弃） | `docs/features.md`「三、远端执行」的「逐文件文本对比是远端盲区」一行；`src/fs/fs-shim.js` 的 `open` 只认 `ssh://` 拼写 | 已完成（FF/13，2026-11-28） | `src/fs/capture-paths.js`、`src/fs/fs-shim.js`、`tests/fs/capture-bridge-smoke.mjs`（43 项）；取舍见 [FF/implemented-notes.md](../FF/implemented-notes.md#ff13-逐文件变更捕获补全2026-11-28) |
| P2 | 对宿主内部形状依赖面宽：7 个接缝 + 内建桥 + 投影 schema 补丁依赖未公开的方法名、参数位、环境变量、注册表内部结构；`installSeam` 只能识别「方法不存在」，识别不了「方法在但签名变了」 | `src/index.js` 的 `apply()`（各 `ctx.inject` 块）；`src/core/upstream-contract.js` 只登记了 1 条 | 已完成（2026-11-28） | `src/core/host-shapes.js`、`src/core/seams.js`、`tests/core/host-shapes-smoke.mjs` |
| P3 | 客户端是手写的类模块系统：`republishBootNames()` 依赖「哪个 chunk 在 factory 期解构了哪个名字」的加载顺序，注释里记录了三次「静默 no-op」事故 | `src/client/entry/index.js` 的 `republishBootNames()` 及其上方注释；[FF/README.md](../FF/README.md)「客户端 chunk 的宿主事实」 | 已完成（2026-11-28） | `src/client/chunks.js`、`scripts/check/client-deps.mjs`、`tests/client/client-deps-smoke.mjs` |
| P4 | 客户端巨石：`client.js` 5471 行、`client.editor.js` 3112 行、`client.panel.js` 2609 行；chunk 边界由「是否碰到模块级 `let`」决定而非领域；渲染层无单测 | 文件行数；`CONTRIBUTING.md`「改完之后」承认客户端只能手点 | 已完成（2026-11-28） | `src/client/forwards/index.js`、`src/client/panel-audit/index.js` |
| P5 | 能力表与实现漂移：`KNOWN_UNSUPPORTED.remoteforward` 仍写 "reverse tunnels are not supported"，但 0.4.0 已有 `ssh_workspace_reverse_forward`（只是不解析 ssh_config 里的 `RemoteForward`） | `src/report/report.js` 的 `KNOWN_UNSUPPORTED`；`src/surface/tools.js` 的 `reverse_forward` 工具 | 已完成（2026-11-28） | `src/report/report.js` |
| P6 | 目录传输逐文件 SFTP，`rsync` / `tar` 明确「任何层级都未实现」；大目录在 WAN 上成本高 | `src/report/capabilities.js` 的 `UNPROBED_CAPABILITIES`；`src/transfer/transfer.js` 的 `uploadTree` | 已完成（FF/15，2026-11-28） | `src/transfer/packed.js`、`src/transfer/tar-entries.js`、`src/engine/engine.js` 的 `execStream`；`tests/transfer/transfer-packed-smoke.mjs`（70 项）、`tests/transfer/transfer-incremental-smoke.mjs`（38 项）；取舍与真机修正见 [FF/implemented-notes.md](../FF/implemented-notes.md#ff15-目录传输加速packed-incremental2026-11-28) |
| P7 | 变更监视只认 `inotifywait`，macOS / BSD 主机一律退化为 2–10 s 轮询 | `src/fs/remote-watch.js` 的 `inotifywait === true ? startPushWatch : poll` 分叉 | 判定不做（FF/18 已废弃，见 [FF 索引](../FF/README.md#判定不做保留理由不重开)） | — |
| P8 | 终端「不选 shell 直接开」不认远端默认登录 shell，按本机家族匹配 | `docs/architecture.md`「接管 `ctx.terminalController.shells()`」一节末尾的「已知残留」 | 已完成（FF/20，2026-11-28） | `src/surface/shell.js` 的 `loginShell` / `exactShellProfile`、`src/patch/patch-terminal.js`；`tests/surface/remote-shells-smoke.mjs`（83 项）；取舍见 [FF/implemented-notes.md](../FF/implemented-notes.md#ff20-远端默认登录-shell2026-11-28) |
| P9 | `src/routes/routes.js` 从 `src/engine/engine.js` 导入 `shellQuote`，而该函数实际在 `src/core/shared.js`；路由层因此依赖引擎模块初始化（含 `requirePeer('ssh2')`） | `src/routes/routes.js` 的 import；`src/engine/engine.js` 顶部从 `../core/shared.js` 转发 | 已完成（2026-11-28） | `src/routes/routes.js`、`scripts/check/lint.mjs`、`tests/routes/routes-smoke.mjs` |
| P10 | 测试分层导致「绿但坏」：裸检出下 peer 层与真实主机层 SKIP；仓库自述两次事故 | `CONTRIBUTING.md`「三种测试」的历史陷阱段 | 已完成（2026-11-28） | `tests/core/host-shapes-smoke.mjs`、`tests/surface/boot-smoke.mjs`、`tests/support/peer-mode.mjs` |
| P11 | 命令确认策略是浅匹配：子串 + 不锚定正则，易误报/漏报；文档承认 "shallow in what they promise" | `src/surface/tools.js` 的 `RULE_SETS` 与其注释 | 判定不做（FF/16 已废弃，见 [FF 索引](../FF/README.md#判定不做保留理由不重开)） | — |
| P12 | 传输路由可读取任意本机路径，`/download-tree` 只检查 detached | `src/routes/transfers.js` 的 `openByteSource`、`/transfer`、`/download-tree` | 已实施（FX/04） | `src/routes/local-bytes.js` 的 `resolveLocalSource` / `resolveLocalDestination`、`src/routes/transfers.js` |
| P13 | 远端字节/文本读取只检查主机启用，不检查 mounted root | `src/routes/transfer-bytes.js` 的 `openRemoteRead`；`src/routes/text.js` 远端读路径 | 已实施（FX/04） | `src/routes/boundary.js` 的 `resolveRemoteRead`（内部 `assertFencedRealpath`） |
| P14 | 本地文本读取只做词法 root 检查，跟随 symlink/junction 可越界 | `src/routes/text.js` 的 `readLocalRaw`、`readLocalRange`、`contextFor` | 已实施（FX/04） | `src/routes/local-bytes.js` 的 `resolveLocalRead` |
| P15 | 下载可指定任意 `inline`/`Content-Type`，`/html` 无 sandbox CSP | `src/routes/transfers.js` 的 `/download`；`src/routes/view.js` 的 `/html` | 已实施（FX/04） | `src/routes/byte-range.js` 的 `contentPolicyFor` / `SANDBOX_CSP` |
| P16 | shell/subprocess 把全部合法环境变量导出到远端 | `src/patch/patch-shell.js` 的 `remoteScript`；`src/patch/patch-subprocess.js` 的 `buildScript` | 已实施（FX/04） | `src/core/remote-env.js`；`src/patch/patch-shell.js`、`src/patch/patch-subprocess.js` |
| P17 | TAR 成员反斜杠可在 Windows 解包时穿越暂存目录 | `src/transfer/tar-entries.js` 的 `assertMemberPath`；`src/transfer/packed.js` 的 `packedDownload` | 已实施（FX/05） | `src/transfer/tar-entries.js` 的 `assertMemberPath`；`src/transfer/packed.js` |
| P18 | packed 上传/下载未完整复用 mounted-root 与 realpath 围栏 | `src/transfer/packed.js` 的 `packedUpload`、`packedDownload` | 已实施（FX/05） | `src/transfer/packed.js` 的 `fenceUploadTarget`、下载入口的源围栏 |
| P19 | 确定性 staging/sidecar 名可被预置符号链接利用 | `src/routes/transfer-bytes.js`；`src/transfer/transfer.js` resumable 暂存路径 | 已实施（FX/05） | `src/fs/remote-fs.js` 的 `sftpAssertRegularOrAbsent`；`src/transfer/transfer.js` 的暂存打开 |
| P20 | 非 POSIX rename 回退先删旧目标，第二次 rename 失败后不可恢复 | `src/fs/remote-fs.js` 的 `publishRename` | 已实施（FX/05） | `src/fs/remote-fs.js` 的 `publishRename`（`.dsh-bak-*` 侧车） |
| P21 | 上传/下载只在初始 stat 检查大小，运行中增长可突破上限 | `src/transfer/transfer.js` 的 `uploadFile`、`downloadFile` | 已实施（FX/05） | `src/transfer/transfer.js` 的累计字节检查；`src/routes/transfer-bytes.js` |
| P22 | known_hosts 读取异常被当成未记录；probe 可能向未固定主机发送密码 | `src/hosts/hosts.js` 的 `knownHostKey`；`src/engine/engine.js` 的 host key verifier/probe | 已实施（FX/06） | `src/engine/engine.js` 的 `#makeHostKeyVerifier` / `#makeProbeHostKeyVerifier` |
| P23 | 首次创建加密密钥存在跨进程竞态 | `src/hosts/store.js` 的 `SecretCodec.#loadKey` | 已实施（FX/06） | `src/hosts/store.js` 的 `SecretCodec` 密钥加载（`wx` 排他创建） |
| P24 | HostStore 文件锁超时后 fail-open，过期锁接管不安全 | `src/hosts/store.js` 的 `withFileLock` | 已实施（FX/06） | `src/core/file-lock.js`（`LOCK_WAIT_MS` 2 s / `LOCK_STALE_MS` 10 s） |
| P25 | `update()` 在锁外预计算，多进程写回互相覆盖 | `src/hosts/store.js` 的 `update` | 已实施（FX/06） | `src/hosts/store.js` 的 `update()`（load / merge / validate 在锁内） |
| P26 | 命令审计整文件替换，多进程丢失记录 | `src/engine/command-log.js` 的 `CommandLog.flush` | 已实施（FX/06） | `src/engine/command-log.js` 的 `mergeCommandLogRows` |
| P27 | engine 释放依赖 fs seam；重连 dispose 不取消 in-flight attempt | `src/index.js` 的 engine 创建/cleanup；`src/engine/reconnect.js` 的 `dispose` | 已实施（FX/06） | `src/index.js` 的 fallback disposer；`src/engine/reconnect.js` 的 `dispose` |
| P28 | shell 输出窗口按字符截断，却按字节偏移读取 | `src/patch/patch-shell.js` 的 `makeWindow` 与 offset 维护 | 已实施（FX/07） | `src/core/byte-window.js`；`src/patch/patch-shell.js` |
| P29 | 下载缺少端到端取消，`createWritable()` 提前截断旧文件 | `src/client/kernel/index.js`；`src/client/entry/index.js` 下载调用 | 已实施（FX/07） | `src/client/kernel/index.js` 的 `streamIntoHandle`；下载 worker 的 AbortController |
| P30 | 行操作/toast/队列/面板错误处理会污染新状态或吞错 | `src/client/entry/index.js`、`client.queue.js`、`client.panel.js` | 已实施（FX/07） | `src/client/kernel/index.js` 的 `createOperationController`；`client.js`、`client.panel.js` |
| P31 | Markdown 递归解析无深度限制且阻塞主线程 | `src/client/markdown/index.js` 的 blockquote 解析与 `useMemo` 调用 | 已实施（FX/07） | `src/client/markdown/index.js` 的 `MAX_MARKDOWN_CHARS` / `MAX_BLOCK_DEPTH`；`client.markdown-worker.js` |
| P32 | `verify: true` 的下载方向校验错线：两侧一律取调用方传入的 `remotePath: target`，而下载方向那正是**本机**目标名，远端 `sha256sum` 对它报「文件不存在」，每次校验下载都回 unverified；工具卡又不呈现 `verified`，调用方看到的只是字节数 | 真机排查的失败命令记录（`sha256sum 'F:\…\probe-downloaded.txt'`）；`src/transfer/transfer.js` 的 verify 连线 | 已完成（2026-12-13，FX/08） | `src/transfer/transfer.js` 按方向取「实际写入的两侧」（rename 校验 `.1` 新路径；skip 不搬动、不校验、结论里明说）、`src/surface/tools.js` 的 render 呈现 `(sha256 verified)` / `(unverified: 原因)` / `— skipped: 原因`；`tests/transfer/transfer-smoke.mjs` 下载 / 上传 rename / skip 三组断言；见 [implemented-notes.md](./implemented-notes.md#fx08-升级审查修复p32p332026-12-13) |
| P33 | 四个门控套件钉死 0.2.x 内部形状，宿主升 0.3.0 后假红——红不再代表坏，门控失效 | `tests/surface/lifecycle-smoke.mjs` 的路由清单少 6 条、`tests/fs/local-changes-remote-smoke.mjs` 仍导入已改名的 `StreamTail`、`tests/client/client-chunk-smoke.mjs` 的 staticModules 仍是 0.2.x 注册形态、`tests/routes/projection-real-smoke.mjs` 的 effect 双返回纯 Promise（cordis `safeCollect` 只收函数） | 已完成（2026-12-13，FX/08） | 四个套件各自对齐 0.3.0-rc.1 形状（路由清单、`ByteWindow` 导出、registration 数组 + `isolation` + `loadBundleImpl` + `initialUrl`、「函数 + thenable」两性 effect 双）；按代次找形状的先例在 `src/core/host-shapes.js`，收敛成版本表是 FF/23 的 F3 |
| P34 | SFTP 打开无超时、通道无生命周期监听、`ctx.fs` 的 SFTP 原语无每操作超时 | `src/engine/engine.js` 的 `#connect` 与流通道两处 `client.sftp` await 没有超时，保存的 `record.sftp` 没有 error/end/close 监听（ssh2 致命协议错误会 `sftp.emit('error')`，无监听有进程级 unhandled error 风险）；死 SFTP 通道不会置 `record.broken`，`withSftp` 不会重开；`src/fs/remote-fs.js` 的 promisified 原语无超时 | 已实施（FX/09，2026-12-22） | `src/engine/engine.js` 的 `sftpOpenTimeoutMs` / `sftpOperationTimeoutMs`、`openSftpChannel` 与 `#attachSftpLifecycle`；`src/fs/sftp-timeout.js`、`remote-fs.js` / `read-window.js` 的统一超时包装；`tests/engine/connection-lifecycle-smoke.mjs` |
| P35 | 同步 `Not connected` 不标连接失效，死连接被继续复用 | `src/engine/engine.js` 把同步 throw 转成失败 outcome，但不置 `record.broken`，`replay: 'safe'` 不重放；`openChannel` 同步 throw 直接 reject 无重连 | 已实施（FX/09，2026-12-22） | `isTransportLossError` 窄匹配三类消息；`runRemoteCommand` / `exec` / `openChannel` 标 broken 并清池，只读 safe 重放一次、写标 `unknown`，`openChannel` 仅重开通道一次；`tests/engine/connection-lifecycle-smoke.mjs` |
| P36 | `readJsonBody` 缺 `aborted` / `close` 处理，请求中途断开可能永不 settle | `src/routes/kit.js:375` 的 `readJsonBody` 只有 `data` / `end` / `error` 监听，没有 `aborted` / `close` | 已实施（FX/09，2026-12-22） | `src/routes/kit.js` 的 `readJsonBody` 增加 `aborted` / `close` 一次性 settle，保留 413 与坏 JSON 语义；`tests/engine/connection-lifecycle-smoke.mjs` |
| P37 | CI 只跑 ubuntu + stub peers，真实 peer 套件在 CI 始终 SKIP | `.github/workflows/ci.yml` 仅 ubuntu + Node 20 + 自建 stub peers；`tests/run.mjs` 未设 `DSH_CORE_ROOT` 时用 stub，boot / lifecycle / acceptance 等真实树套件无法在 CI 执行；无 Windows / macOS 腿 | 不实施（2026-12-22 用户决定去掉 P37） | 不新增真实宿主 CI workflow；保留现有快速 CI |
| P38 | DSH peer 版本范围无兼容测试，npm semver 与宿主 loader 规则可能不一致 | `package.json` 的 `@deepseek-ai/dsh` 为 `>=0.2.0-rc.1`、其余 DSH peer 为 `*`；无 `engines.dsh` 与兼容单测；npm 默认 semver 与 loader 的 `includePrerelease` 规则对预发布版本可能给出不同结论 | 已实施（FX/09，2026-12-22） | `tests/core/peers-smoke.mjs` 对已验证版本按 `includePrerelease` true / false 两种规则求值并钉住差异；peer 范围保持不变 |
| P39 | 列目录在浏览路径上做可写探测：完整列举每次多一次 `test -w` exec；可写性只有布尔，未判定与不可写混在一起 | `src/routes/entries.js` 的 `/ls` 在 SFTP 路径列举后每次都执行 `engine.exec('test -w …')`；`src/client/add-workspace/index.js` 用布尔 `writable` 且初始为 `true` | 已修复（2026-12-21，未发布） | `src/routes/entries.js` 默认 `writable: null`、`withWritable=1` 才探测；`src/client/add-workspace/index.js` 三态 + 二次请求 + 失败重试，创建门禁为 `writable === true`；`tests/routes/routes-smoke.mjs`、`tests/client/client-shape-smoke.mjs` |
| P40 | 主机密钥不匹配只能看整段文字，需要手动去面板忘密钥，无法就地恢复 | `src/engine/engine.js` 的 `hostKeyMismatchError` 原先只有 message / `fatal` / `kind`；`/ls`、`/test`、`/mount` 错误体未带结构化字段 | 已修复（2026-12-21，未发布） | 引擎追加 `code: 'hostKeyMismatch'` 与双指纹 `mismatch`；`src/routes/kit.js` 的 `hostKeyMismatchFields` 透传四条链路；`src/client/kernel/index.js` 的 `HostKeyMismatchCard` / `mismatchOf` / `forgetHostKeyFor`，确认后 forget 并重放；`tests/hosts/hostkey-recovery-smoke.mjs` |
| P41 | `allowLan` 未配置时，绑定非回环地址后面板从本机其他接口访问一律 403 | `src/index.js` 曾写死 `allowLan: config.allowLan === true`；当前宿主 webserver 拒绝通配地址、只接受具体接口地址 | 已修复（2026-12-21，未发布） | `src/routes/kit.js` 的 `resolveAllowLan`：显式 true / false 优先，未配置时绑定具体非回环地址或通配即启用，回环 / 主机名 / 未知回落 false；`src/index.js` 读取 webServer 绑定地址并传入；`tests/routes/routes-smoke.mjs` |
| P42 | 客户端是手写巨型 bundle：`client.js` 5116 行 / 225KB（单 factory、18 个 section、约 200 个 `let X = undefined` 发布桩）、`client.editor.js` 120KB、`client.panel.js` 113KB、`client.styles.js` 146KB；chunk 边界与加载序靠脚本校验和注释地图维护而非依赖图，历史上三次 `republishBootNames` 静默 no-op 事故都源于此 | 文件行数与体积；`src/client/entry/index.js` 的 `republishBootNames()` 及其上方注释；`scripts/check/client-map.mjs` 头注释 | 已完成（FX/10，2026-12-23） | `client-src/`（entry 18 section、panel/editor/styles 领域模块）、`scripts/build/build-client.mjs` / `scripts/build/client-src.mjs`、`lib/client/**` 构建产物、`npm run check:client` 与 CI；见 [implemented-notes.md](./implemented-notes.md) |
| P43 | 按 800 行目标实测，FX/10 迁移后十个 `client-src/` 文件超标（kernel/index.js 2590、panel/02-panel 1851、fileview 1603、locale 1443、entry/13-selection 1277、editor/04-editor-panel 1084 等），可读性目标未达 | 2026-12-23 行数实测 | 已完成（FX/12，2026-12-23；行数上限放宽到 2000） | 内核拆出 `src/client/kernel/selectors.js` 与 `src/client/kernel/os-drop.js`；见 [implemented-notes.md](./implemented-notes.md#fx12-全量源码迁移到-src2026-12-23) |
| P44 | 手写源码分散在 `lib/`、`client-src/`、`editor-engine/` 三处，`lib/` 中手写与生成产物混放，测试 / lint / 文档共 256 行脚本 + 94 个测试文件 + 20 个 md 直接引用 `lib/` | FX/10 后的目录布局与引用统计（2026-12-23） | 已完成（FX/12，2026-12-23；任务书已删除） | `src/` 统一手写源码、`lib/` 统一构建产物、`scripts/build/build-lib.mjs`、`@source-order` 双向校验；见 [implemented-notes.md](./implemented-notes.md#fx12-全量源码迁移到-src2026-12-23) |
| P45 | 元数据 `stat`/`lstat` 缓存 key 隔离且定位链重复查询：目录 `lstat` 后 `listDir` 又 `stat`（冷展开 3 RTT）；`locateRemoteFile` 先 `lstat` 再 `stat`；watch 初始快照与 `streamText` 绕过缓存直接 `statOrNull`；TTL 仅 1.5 s | `src/fs/remote-fs.js:40,753-756,1155-1178`；`src/fs/workspace-files.js:228-238,318-337`；`src/fs/remote-fs.js:657,1127` | 已完成（FX/13 阶段一，2026-12-28；watch 回填可选项未做） | [implemented-notes.md](./implemented-notes.md#fx13-远端打开延迟优化阶段一2026-12-28)（非链接原始 `attrs` 互通缓存、`streamText` 走缓存） |
| P46 | 正文读取串行且窗口过发：`workspaceFiles.read` 经 `streamText` 按 256 KiB 逐块串行读并多读一次末尾 0 字节 EOF；`#readWhole` 未传已知 `size` 导致小文件首窗也发 4 个 READ；读取全部挤在 `control` SFTP lane | `src/fs/remote-fs.js:670-671,1214-1219`；`src/fs/read-window.js:32,38,102-137`；`src/fs/workspace-files.js:240-246,363-374` | 已完成（FX/13 阶段一，2026-12-28；`transfer` lane 可选未采用） | [implemented-notes.md](./implemented-notes.md#fx13-远端打开延迟优化阶段一2026-12-28)（首页走 `readByteRange` 窗口并发并复用共享行切/UTF-8/NUL 规则；`#readWhole` 快照读传 `knownSize`） |
| P47 | `read-text` 每次请求（`sniff`/`probe`/正文/分页）各跑 3 次未缓存串行 realpath 围栏；`probe=1` 与正文并发各拉一遍，≤64 KiB 文件 `preload` 使正文双下；`preloadedBodies` 无 TTL | `src/routes/text.js:74-79,153-161,344-360,597`；`src/fs/remote-fs.js:1511-1523,1754-1761`；`src/client/editor/core.js:76-97,547-581`；`src/client/editor/editor-panel.js:346-367` | 阶段一完成（FX/13，2026-12-28）：读围栏快路径 + 单飞短缓存；阶段二插件自绘预览内 probe/正文共享待实施 | [implemented-notes.md](./implemented-notes.md#fx13-远端打开延迟优化阶段一2026-12-28)（读路径单次 `realpath` + root 短缓存 + 围栏单飞并挂 `invalidateRemote`；阶段二 `loadSharedText` 与正文 `edit` 判定） |
| P48 | 宿主打开文件先 `await notices.ready` 再 `stat`，而桥接 `changes` 等 `fs.watch` 完全建好才发 `ready`：首次 push watch 含 `isDirectory` stat + `openChannel` + 固定 150 ms sleep（失败回落轮询首快照），阻塞首次 `stat`/`read` | `src/fs/workspace-files.js:434-452`；`src/fs/remote-watch.js:328-350,496,512,553,597`；上游 `dsh-api-workspace-files` 的 `createFileResourceProvider` | 已立项（FX/13，阶段二待实施；不重开 P7，不提前伪造 `ready`） | [13-remote-open-latency-prompt.md](./13-remote-open-latency-prompt.md)（`isDirectory` 走缓存、缩短启动本身、元数据 TTL 1.5 s → 4–5 s 且保持写/watcher 主动失效） |
| P49 | 诊断只有 `warn`/`unknown` 两档、前端按 finding id 猜「错误」（还把待确认指纹算 error）；结构性损坏（宿主接缝失败、`ssh2`/peer 缺失、存储不可读）与配置提示同色，`gave-up` 把正常停用也报成告警，状态点无红色 | `src/report/report.js:275,281-286,341-548`；`src/client/panel/helpers.js:759-762,805`；`src/surface/status.js:293-330`；`src/engine/reconnect.js:192-205,345-356`；`src/engine/engine.js:32` | 已立项（FX/14，待实施；ERROR = 结构性损坏，WARN = 可配置/手动解决，UNKNOWN 保持原样；状态点红/黄/灰/绿） | [14-diagnosis-severity-levels-prompt.md](./14-diagnosis-severity-levels-prompt.md) |

P34–P36、P38 已实施（FX/09，2026-12-22；任务书已删除）；P37 不实施；P39–P41 是同日修复、随未发布批次落地的三项（取舍与验证见 [implemented-notes.md](./implemented-notes.md)）；P42 对应 review-v0.4.6 唯一 High，已按 FX/10 完成（任务书已删除）；P43 随行数上限放宽并入 FX/12，FX/11 任务书已删除；P45–P48 于 2026-12-28 立项为 FX/13，阶段一（P45、P46 与 P47 服务端部分）已实施并验收，阶段二（P47 客户端与 P48）待用户确认。

## 为什么这样分组

- **P2 与 P10 写在一起**：两者回答同一个问题——「宿主升级后，我凭什么相信插件还活着」。接缝契约探测负责**运行时**给出 `failed`，CI 的 peer 树负责**提交前**给出红灯；分开写会出现两套互相不知道的宿主形状清单。
- **P3 与 P4 写在一起**：`republishBootNames()` 的问题是巨石拆分的**直接后果**（拆 chunk 时按「是否碰到模块级 `let`」切，而不是按依赖图切）；只修其一，另一个会把它拉回去。合在一起的任务书要求先立「显式依赖声明」，再按领域继续拆。
- **P5 与 P9 写在一起**：都是半天以内的小修，各自单独成文不值得，放同一份任务书里作为两个独立提交。
- **P1 / P6 / P8 已随 FF/13、FF/15、FF/20 落地**（方案在对应 FF 里，这里只留问题与落点）；**P7 / P11 判定不做**（FF/18、FF/16 已于 2026-12-07 废弃），问题描述保留为已知边界，不再有方案指针。
- **P12–P31 按修复主题分组**：FX/04 管访问边界，FX/05 管传输完整性，FX/06 管存储与生命周期，FX/07 管客户端状态。每份任务书可独立实施，但都是 FF/22 的阶段 0 门槛。
- **FX/10–FX/12 是同一条工程主线**：FX/10 建立客户端 esbuild 管线（记录见 [implemented-notes.md](./implemented-notes.md#fx10-客户端构建链路正规化2026-12-23)）；FX/11 原定按 800/1000 行继续拆客户端，后被 2000 行上限取代并删除；FX/12 承接 P43 的两处超标拆分并把全量手写源码收进 `src/`、统一构建产出 `lib/`，已完成。
- **P45–P48 合并进一份 FX/13**：四条问题对应同一个体感症状（远端打开目录/文件慢），机制上分别是同一链路里的元数据缓存隔离、正文串行窗口、读围栏逐请求重算与 watch 就绪串行闸门；拆开会让 `remote-fs.js` 的缓存与读路径被反复改四遍。为控制风险，任务书内再分「阶段一纯服务端」与「阶段二客户端/状态机」两个独立提交与验收阶段。
- **P49 独立成 FX/14**：等级口径由用户逐条确认，横跨后端 `diagnose()`、schema、`reconnect` 停因、启动期 peer 兜底与前端着色/筛选；与 FX/13 同日立项但链路无关，单独验收以免性能改动与诊断改动互相掩盖。

## 依赖关系

```
FX/01  接缝契约 + CI 信号          （已完成 2026-11-28；无前置）
FX/03  小修                       （已完成 2026-11-28；无前置）
FX/02  客户端模块系统               （已完成 2026-11-28；无前置）
FF/20  默认登录 shell              （已完成 2026-11-28；无前置）
FF/13  逐文件变更捕获               （已完成 2026-11-28；无前置）
FF/15  目录传输加速                 （已完成 2026-11-28；新增 engine.execStream）
FX/04  访问边界与不可信内容         （已实施 2026-12-05；无前置）
FX/05  传输与替换完整性             （已实施 2026-12-05；前置 FF/15，已实施）
FX/06  存储并发与生命周期           （已实施 2026-12-05；前置 FX/01，已实施）
FX/07  客户端状态与资源可靠性       （已实施 2026-12-05；前置 FX/02、FF/15，均已实施）
FF/22  工程优化与 Future Roadmap    （阶段 0–2 已完成 2026-12-05；M3 保持 Future）
FX/08  升级审查修复                 （已实施 2026-12-13；无前置）
FX/10  客户端构建链路正规化           （已完成 2026-12-23；任务书已删除，见 implemented-notes.md；继承 FX/02 的 chunk 体系与 FF/04 的宿主事实）
FX/11  客户端代码拆分到行数最优        （已被 FX/12 取代 2026-12-23；任务书已删除）
FX/12  全量源码入 src + 统一构建        （已完成 2026-12-23；任务书已删除，见 implemented-notes.md；行数上限取代 FX/11）
FX/13  远端目录与文件打开延迟优化      （阶段一已完成 2026-12-28，阶段二待实施；无前置；不重开 P7，不放宽 P13/P14 realpath 读围栏）
FX/14  诊断三档分级与状态点配色         （已立项 2026-12-28，待实施；无前置；ERROR 仅结构性损坏，UNKNOWN 保持原语义，notes 不进 verdict）
```

## 完成后的约定

与 FF 相同：实施完成 → 把落点写回本页总表的「落点」列 → 任务书缩成指针页（或删除，若环境允许）。
