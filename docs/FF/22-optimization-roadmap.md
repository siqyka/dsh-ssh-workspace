# FF/22 · 工程优化与 Future Roadmap

> 状态：**已完成（当前范围：阶段 0–2）**，2026-12-05；阶段 3 是 Future，只在文档列出的触发条件出现时立项，不计入本次完成范围。优先级 **P1**（架构演进基座）。复杂度：高（跨多个迭代）。前置：FX/04–FX/07。
> 本文是路线图，不是一次性功能方案；可执行任务见 [22-optimization-roadmap-prompt.md](./22-optimization-roadmap-prompt.md)。

## 背景

0.4.x 已具备较完整的远端工作区能力，但安全边界、存储并发、传输完整性和客户端状态的生命周期分散在不同模块。继续叠加功能前，需要把「判定」「执行」「清理」收敛成可测试的契约。本路线图不重写插件，不引入构建链，也不重新打开 FF/README 中已否决的方向。

## 目标

1. 让所有文件访问经过同一个 boundary resolver，避免路由各自实现围栏。
2. 让存储写操作具备明确的锁、事务与失败语义，杜绝 fail-open 覆盖。
3. 让传输具备字节级窗口、累计上限、暂存与可恢复替换语义。
4. 让客户端异步操作由局部状态机驱动，可取消、可重试、不与旧任务串线。
5. 为后续 Git 操作、后台任务、命令 allowlist 提供稳定底座。

## 阶段总览

| 阶段 | 时间口径 | 主题 | 完成标志 |
| --- | --- | --- | --- |
| 0 | 立即 | 正确性与安全修复 | FX/04–07 验收通过，越界/覆盖/取消类缺陷有回归测试 |
| 1 | 1–2 周 | 契约收敛 | boundary、byte window、operation controller、error surface 成为唯一入口 |
| 2 | 3–6 周 | 子系统重构 | storage transaction、transfer backend、operation journal、Markdown worker |
| 3 | 按需求触发 | Future Architecture | host capability adapters、隔离预览、append-only audit、可重复性能基线 |

### 实施进度（2026-12-05）

| 项 | 状态 | 落点 |
| --- | --- | --- |
| 阶段 0 | 已完成 | FX/04–07，20 个本地提交；见 [FX 实施记录](../FX/implemented-notes.md) |
| 1.1 统一访问边界 | 已完成 | `lib/routes/boundary.js`；transfer / view / text 路由统一从这里取本机与远端读解析器 |
| 1.2 统一字节流语义 | 已完成 | `lib/core/byte-window.js`；shell 与 subprocess 共用 |
| 1.3 客户端操作控制器 | 已完成（基础版） | `createOperationController`（`client.kernel.js`）；行操作对话框使用局部 id + AbortSignal |
| 1.4 错误出口 | 已完成（基础版） | FX/07 P30 的 `refreshError`、转发失败提示与 stale 数据标记 |
| 2.1 Storage Transaction Service | 已完成（基础版） | `lib/core/file-lock.js`、`lib/core/atomic-write.js`；HostStore 与 CommandLog 共用 |
| 2.2 Transfer Backend | 已完成 | `selectTreeBackend()`（`lib/transfer/packed.js`）：probe / uploadTree / downloadTree / run / abort；`transferTree` 保留为兼容前门 |
| 2.3 Operation Journal | 已完成 | `lib/engine/operation-journal.js`：per-operation 文件、启动恢复为 unknown、覆盖 replace / rename / delete / mkdir / create / transfer；`/status.operations` 可读 |
| 2.4 Markdown Worker | 已完成 | `client.markdown-worker.js` + 64 KiB 阈值；worker 失败/超时回退受限同步解析 |

**完成判定**：阶段 0–2 的代码与文档已落地；M3 不会仅因路线图存在而启动。需要 Windows OpenSSH 真机、隔离预览需求、多进程审计长期化、真实性能瓶颈或宿主契约漂移之一时，另立任务。

## 阶段 0：先修正确性

本阶段不新增抽象，直接执行：

- FX/04 访问边界与不可信内容（已完成，见 [FX 记录](../FX/implemented-notes.md)）。
- FX/05 归档、传输与替换完整性（已完成，见 [FX 记录](../FX/implemented-notes.md)）。
- FX/06 信任存储、并发与生命周期（已完成，见 [FX 记录](../FX/implemented-notes.md)）。
- FX/07 输出、取消与客户端状态（已完成，见 [FX 记录](../FX/implemented-notes.md)）。

**门槛**：任何 P0 未关闭前，不开始阶段 2 的大范围重构。

## 阶段 1：短期优化（1–2 周）

### 1.1 统一访问边界（已完成 2026-12-05）

- 现状：`local-bytes.js`、`remote-fs.js`、各路由分别做一部分检查。
- 目标：一个 `resolveReadTarget()` / `resolveWriteTarget()` 前门，本机与远端只委托现有最强实现。
- 收益：新增路由时默认继承围栏，不再依赖审查发现漏用。

### 1.2 统一字节流语义（已完成 2026-12-05）

- 现状：shell 用字符窗口，subprocess 用字节窗口，传输各自计算 offset。
- 目标：抽出无 DOM、无时钟的 byte-window/stream counter 纯函数或小模块。
- 收益：中文/emoji、截断、续传、限流使用同一口径。

### 1.3 客户端操作控制器（基础版已完成 2026-12-05）

- 现状：全局节点、Promise 回调和队列项共同决定 UI 状态。
- 目标：每次操作生成局部 `operationId` + `AbortController`，完成/失败只允许更新对应 id 的状态。
- 收益：快速切换、取消、重试不再串线。

### 1.4 错误出口（基础版已由 FX/07 P30 落地）

- 现状：面板多处静默 catch，首次失败与空数据无法区分。
- 目标：统一非阻塞错误提示与「stale data」标记；秘密脱敏沿用审计规则。
- 收益：减少「绿但坏」与错误被吞掉的诊断成本。

## 阶段 2：中期重构（3–6 周）

### 2.1 Storage Transaction Service（基础版已完成 2026-12-05）

- 抽取 HostStore、known_hosts、SecretCodec、CommandLog 共用的锁与原子替换协议。
- 输入是「读-改-写」回调，输出是提交结果或明确冲突；锁超时默认失败。
- 第一版保持本机文件系统，不引入数据库。
- 验收：多进程竞争、崩溃残留锁、旧格式兼容、无丢失更新。

### 2.2 Transfer Backend（已完成 2026-12-05）

- 在现有 packed / incremental / per-file 之上定义统一 backend 接口：`probe`、`uploadTree`、`downloadTree`、`abort`。
- 暂存、backup/restore、累计字节上限、围栏解析进入公共层。
- 不改变 FF/15 的自动选择规则，不承诺断线恢复运行中命令。
- 验收：同一组完整性用例对三种模式都成立；1000 文件真实链路测量后记录基线。

### 2.3 Operation Journal / 幂等写入（已完成 2026-12-05）

- 对 create、rename、replace、批量传输记录短生命周期 operation journal。
- 目标不是分布式事务，而是让崩溃后能判断「可能已生效」，并提供安全重试入口。
- 与 SECURITY 中「断线后结果未知」原则一致：未知不能伪装失败或成功。

### 2.4 Markdown Worker（已完成 2026-12-05）

- 把 `parseMarkdown` 移到 worker，主线程只接收渲染树或纯文本降级结果。
- 沿用 FX/02 的 chunk 声明规范；worker 失败时回退到有限深度的同步解析。
- 验收：深层输入不栈溢出，超大输入不阻塞交互，worker 加载失败可恢复。

## 阶段 3：Future Roadmap

以下项目只有在对应需求或测量证据出现时启动，不提前实现。

### 3.1 Host Capability Adapters

- 在 FX/01 的形状探测之上，把 POSIX、Windows OpenSSH、BusyBox 的能力差异收敛为 adapter。
- 原 FF/19（非 POSIX 远端）已判定不做；先做挂载/列目录/终端的最小闭环，再谈批量传输优化。

### 3.2 隔离预览

- 对 HTML/SVG 提供独立 origin 或 sandbox worker 预览，活动内容永不与插件管理接口同源。
- 若浏览器无法提供可靠隔离，保持附件下载，不追求「能看就行」。

### 3.3 Append-only Audit

- 当多进程审计成为长期需求时，把整文件替换演进为 append-only JSONL + 明确 rotation。
- 保留现有脱敏、容量和查询语义；不记录命令输出正文。

### 3.4 可重复性能基线

- 先校准测量工具，再建立 100/1000/10000 文件的传输与刷新基线。
- 只有数据证明瓶颈后才考虑缓存、预取或增量索引；不盲目加缓存。

### 3.5 插件契约测试

- 把 FX/01 的宿主形状探测扩展为可插拔契约套件：真实装配、peer stubs、最小宿主三种植入。
- 目标不是增加 CI 差异矩阵，而是让每次升级宿主都能回答「哪个接缝坏了」。

## 与非目标的关系

- 不做整体 TypeScript 重写，不引入构建链。
- 不自实现完整 `ssh_config` 语义。
- 不做远端命令沙箱，不承诺断线恢复运行中命令。
- 不引入系统钥匙串、SOCKS 或容器化发布证据，除非出现明确需求和宿主能力。
- 不用性能优化掩盖正确性缺口；阶段 0 未完成前不进入阶段 2。

## 度量与验收

- 安全：所有读/写入口经同一 boundary；越界测试在 CI 可重复。
- 完整性：rename、暂存、审计与配置写在故障注入下不丢旧数据。
- 生命周期：插件卸载后无残留 timer、连接、worker 或 DOM listener。
- 客户端：取消/重试/快速切换有确定性测试，旧操作不能更新新状态。
- 性能：在真实 WAN 记录 packed/per-file 对比，再决定是否扩大快路由。

## 风险

- 抽象过早会把简单路径变复杂；每个新前门必须至少有三个真实调用方。
- 跨进程锁在 Windows 上更难验证，必须使用子进程测试。
- 浏览器文件 API 不提供完全原子替换，方案必须诚实标注平台边界。
- 路线图跨多个版本，应每完成一个阶段就更新本页与 CHANGELOG，不保留模糊的「进行中」。
