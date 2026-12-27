# FF/38 · 结构化可观测性（OpenTelemetry 风格 span，候选 C14）

> 状态：候选任务书（2026-12-25 写成，未排期；是否立项由用户拍板）。优先级：未定。复杂度：中到高。前置：无。
> 来源：[FF/24 候选 C14](./24-open-items.md)。对应现行为：诊断环 40 条 + append-only 命令审计已就位，排障主要靠读脱敏文本。

## 背景

诊断环记录固定 40 条事件，命令审计记录命令级结果；两者都偏文本，难以回答「一次连接/执行/传输花了多久、卡在哪一步、父子关系是什么」。候选建议引入 OpenTelemetry 风格的 span，让 connect / exec / transfer 可结构化检索。

仓库只有 `ssh2` 一个运行时依赖，不能为了 span 引入一整套 OpenTelemetry SDK；同时默认不能向外部上报。

## 目标

1. 提供无外部依赖的轻量 span 记录器：traceId / spanId / parentId / name / 起止时间 / 状态 / 属性，支持父子关系。
2. 在 connect、exec、transfer 三类路径埋点；默认关闭，开启后只在本机内存环中保留，可通过本机接口按 trace/name 过滤读取。
3. 不向任何网络端点上报；属性经脱敏，不包含命令原文、口令、密钥、完整输出。

## 关键设计决策

1. **不引入 OpenTelemetry SDK。** 在 `src/core/observability.js` 实现最小记录器，使用 Node 内置 `AsyncLocalStorage` 传播上下文；ID 用随机十六进制/UUID。格式借鉴 W3C traceparent 的字段名，但不承诺 OTLP 兼容，也不新增网络导出器。
2. **默认关闭，关闭时零开销。** 插件配置 `observability.spans` 默认 `false`；关闭时 `startSpan` 返回 no-op，不创建对象、不写环、不注册路由数据。开启后内存环默认保留最近 200 条，满了丢最旧。
3. **只埋三类根 span，避免高基数。** `ssh.connect`、`ssh.exec`、`ssh.transfer`；connect 内部可加跳点子 span，exec 不按输出行建 span，transfer 不按每个分片建 span（分片数可作属性）。需要更多粒度时另立任务。
4. **属性白名单 + 脱敏。** 只记录 `alias`（按诊断规则脱敏）、`channel`、`origin`、`exitCode`、`timedOut`、`outcome`、`bytes`、`files`、`mode`、`direction`、`verify` 等结构化字段；命令文本、stdout/stderr、密码、密钥、完整错误堆栈不入 span。错误只记脱敏后的短消息或错误码。
5. **异步上下文传播。** 用 `AsyncLocalStorage` 让 `exec`/`transfer` 内部自动挂到当前 trace；后台任务跨调用时保留创建时的 trace 上下文，但不把整个命令输出写进 span。并行分片只更新计数，不各自建 span。
6. **本机读取，不对外上报。** 新增 loopback 路由（例如 `GET /api/dsh-ssh-workspace/spans`），支持 `limit`、`name`、`traceId` 过滤；沿用现有路由的 loopback/guard 规则。不提供远程推送、不上报给任何外部服务。
7. **与诊断环、命令审计互补。** 不替换 `src/core/diagnostics.js` 的 40 条环，也不替换 append-only 命令审计；span 只做结构化耗时/父子关系。诊断环仍保留原有事件。

## 复用

`src/core/diagnostics.js` 的脱敏函数（`maskAlias`、`maskText`、`redactCommand`）；`src/engine/engine.js` 的 `acquire`、`#openJumpChain`、`exec`；`src/transfer/transfer.js` 的 `transferFile`/`transferTree`；`src/routes/routes.js` 的 loopback guard 与路由组合；`src/index.js` 的配置读取；`tests/support/` 的假引擎/假 SFTP。

## 改造

1. 新模块 `src/core/observability.js`：`SpanRecorder`、`startSpan`、`withSpan`、`currentSpan`、`exportSpans`；支持 enable/disable、环大小、过滤。只依赖 Node 内置模块和 core 脱敏函数。
2. `src/engine/engine.js`：connect（`acquire`/跳点）、exec 埋点；记录别名、来源、跳点数、通道、退出码、超时/未知结果、耗时。
3. `src/transfer/transfer.js`：单文件与目录传输埋点；记录方向、字节、文件数、mode、verify、结果；不记录每个分片。
4. `src/index.js`：读 `observability.spans`，把 recorder 传给 engine/transfer；关闭时传 no-op。
5. 路由：loopback `GET /spans` 返回过滤后的 span；关闭时返回 `enabled: false` 或空列表（不泄露）。
6. 测试：记录器环/父子/异步上下文/关闭 no-op/过滤；引擎与传输假对象埋点；脱敏（命令、密码、错误）；路由 guard；不产生网络请求。
7. 文档：`docs/architecture.md` 观测段、`docs/troubleshooting.md` 排障入口、`docs/development.md` 测试、`README.md` 配置表、`CHANGELOG.md`。

## 实施步骤

1. 先写 recorder 单元测试：关闭、环上限、父子、并行异步、过滤、脱敏。
2. 加 connect/exec 埋点；用假引擎验证 span 树与耗时；确认输出 schema 不变。
3. 加 transfer 埋点；验证大文件传输不会生成海量 span。
4. 加 loopback 路由与配置；确认关闭时无数据、无额外开销。
5. 更新文档，跑相关套件和 `npm run check`，提交。

## 约束

- 不新增运行时依赖，不引入 OpenTelemetry SDK/OTLP exporter。
- 默认关闭，不向外部网络上报。
- 不记录命令原文、stdout/stderr、密码、密钥、完整异常。
- 不替换诊断环或命令审计；不改变现有工具输出。
- 内存环必须有上限；关闭时 no-op。

## 验收标准

- 开启后一次 exec 产生带 traceId/spanId/parentId 的 span，能通过本机路由按 traceId/name 读取；关闭时没有 span 数据。
- connect 的跳点、exec 的退出码/超时、transfer 的字节/文件数/mode 出现在属性中；命令文本和输出不在 span 中。
- 异步/并行传输下父子关系正确；环超过上限后丢最旧，不无限增长。
- 没有网络上报；路由遵循 loopback guard。
- 相关套件和 `npm run check` 全绿。

## 风险

- **开销**：埋点本身会增加少量 CPU/内存；默认关闭，开启后也要控制环大小和属性数量。
- **敏感信息**：错误消息可能带路径/主机/令牌；必须走脱敏，且只记短消息。测试要覆盖典型密钥形状。
- **上下文丢失**：`AsyncLocalStorage` 在后台任务/队列边界可能断链；需要显式传递上下文，不能假装一定有 parent。
- **高基数**：按命令/文件/分片建 span 会爆内存；本任务只建根 span 与少量跳点子 span。

## 明确不做

- 不做 OTLP/HTTP 导出、远程 collector、分布式追踪后端。
- 不做指标（metrics）和日志（logs）统一平台。
- 不做 UI 追踪瀑布图。
- 不替换现有诊断环或审计日志。

## 附：关键位置（行号会漂，按函数名找）

- 记录器：新模块 `src/core/observability.js`。
- 连接/执行：`src/engine/engine.js` 的 `acquire`、`#openJumpChain`、`exec`。
- 传输：`src/transfer/transfer.js` 的 `transferFile`、`transferTree`。
- 脱敏：`src/core/diagnostics.js` 的 `maskAlias`、`maskText`、`redactCommand`。
- 路由：`src/routes/routes.js` 的组合与 guard。
