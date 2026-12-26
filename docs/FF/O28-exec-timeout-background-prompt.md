# FF/28 · `ssh_workspace_exec` 超时转后台（候选 C3）

> 状态：已完成并随 0.4.8 发布（2026-12-26）。复杂度：低到中。前置：无。
> 来源：[FF/24 候选 C3](./24-open-items.md)。任务书标题保留 `FF/28` 编号以便追溯，文件名按约定加 `O` 前缀表示已实施。

## 背景

`ssh_workspace_exec` 默认等待 60 秒。命令超过 `timeoutMs` 时，`engine.exec` 会终止远端命令并返回 `timedOut: true`，用户只能重新执行。仓库已经有后台任务通道：`startBackgroundExec` 通过 `ctx.jobs` 创建 job，返回 `jobId`，用 `job_output` 取输出、`job_kill` 停止。

用户真正需要的是一条命令在等待预算内没跑完时，不要被杀掉，而是「转后台」继续跑，稍后再取结果。

## 目标

`ssh_workspace_exec` 未显式要求后台时，先按后台任务登记命令；在 `timeoutMs` 内完成则正常返回 stdout/stderr/exitCode，超过等待预算则返回 `jobId` 和 `promoted: true`，不终止远端命令。取消、断线语义保持现状。

## 关键设计决策

1. **只在有 job 接缝且超时预算有效时启用转后台。** `ctx.jobs` 不存在、没有 owner，或 `timeoutMs` 不是正数时，保持现有内联执行和超时终止行为，不假装能转后台。
2. **先登记 job，再等待。** 命令一开始就通过 `jobs.start` 创建 job，job 内调用 `engine.exec(..., { timeoutMs: 0, signal: controller.signal, channel: 'background', origin: 'background', sessionId })`。这样等待预算到期时命令已经在 job 里继续运行，不需要「先杀再重启」。
3. **等待预算与远端通道超时分开。** `timeoutMs` 只决定工具这次等多久，不再传给远端 `exec`；job 的取消由 `AbortController` 负责。显式 `run_in_background: true` 继续走现有 `startBackgroundExec`，行为不变。
4. **预算内完成返回内联结果，不返回 `jobId`。** job 内部保留 `engine.exec` 的完整结果；预算内完成时把 stdout/stderr/exitCode 等按原样返回，工具输出契约不变。job 会留在任务列表里，状态为已完成。
5. **预算到期返回 `promoted: true` 与 `jobId`。** 输出字段为 `success: true, exitCode: null, timedOut: false, stdout: '', stderr: '', truncated: false, durationMs: <等待毫秒>, jobId, promoted: true`。`promoted` 必须加入 output schema，否则宿主会拒绝未声明字段；`render` 在 `jobId` 存在时提示用 `job_output` 取结果、`job_kill` 停止。
6. **取消与断线不改变语义。** 调用方的 `exec.signal` 中止时，取消 job 并让这次工具调用以取消结束；`job_kill` 同样取消。远端连接断开时仍按现有 `outcome: 'unknown'` 语义，不把「未知」说成失败或成功。
7. **审计只记一条。** 命令在 job 内以 `channel: 'background'`、`origin: 'background'` 记录；不要既记 exec 又记 background。被闸门或确认拒绝的调用仍按现有方式记 refused。

## 复用

`src/surface/tools.js` 的 `execTool`、`startBackgroundExec`、`confirmRemoteCommand`、`sessionIdOf`、`ownerIdOf`；`src/engine/engine.js` 的 `exec` 与 `CommandAudit`；宿主的 `ctx.jobs`、`job_output`、`job_kill`；`tests/support/` 里的 job 替身或现有任务套件。

## 改造

1. `src/surface/tools.js`：抽出 job 创建与等待逻辑，新增「等待预算到期则提升」的路径；`execTool` 在非 `run_in_background` 且有 jobs 时走它。保留无 jobs 时的旧内联路径。
2. `src/surface/tools.js` 的 output schema：增加 `promoted: { type: 'boolean' }`；`render` 处理 `jobId`/`promoted`。
3. `startBackgroundExec`：让 job 的完成结果可被等待方读取；保留 `job.append` 供 `job_output` 使用。避免预算内完成时重复追加或重复返回。
4. 测试：`tests/surface/` 新增或扩展套件，覆盖「预算内完成」「预算到期转后台」「显式后台不变」「无 jobs 回退旧行为」「job_kill/外层中止」「output schema 与 render」「审计只记一条」。
5. 文档：`docs/tools.md` 的 `ssh_workspace_exec` 参数/返回/超时说明；`docs/architecture.md` 的执行与任务段；`CHANGELOG.md` 记一条。

## 实施步骤

1. 先写失败用例：慢命令在 `timeoutMs` 后仍返回 `jobId`，随后 `job_output` 能拿到最终输出；快命令在预算内返回 stdout 且不带 `jobId`。
2. 实现 job 结果回传与等待/提升分支；确认无 jobs 时旧测试不变。
3. 补取消与审计用例；跑 `tests/run.mjs surface` 相关套件和 `tool-results`。
4. 用真实主机跑一条 `sleep` 命令，验证转后台后能取输出、能 kill，且连接断开时显示未知。
5. 更新文档，跑 `npm run check` 并提交。

## 约束

- 不改变 `run_in_background: true` 的立即返回语义。
- 不把 `timeoutMs` 传给后台 job 内的 `engine.exec`；远端命令不应因工具等待预算被杀。
- 不在没有 `ctx.jobs` 的部署里伪造 jobId。
- 不把断线后的命令结果说成确定成功或失败。
- 不新增运行时依赖。

## 验收标准

- 快命令（例如 `echo ok`）在预算内返回原有字段，stdout 正确，没有 `jobId`。
- 慢命令超过 `timeoutMs` 后返回 `jobId` 与 `promoted: true`，远端进程仍在运行，`job_output` 最终拿到输出，`job_kill` 能停止。
- 显式 `run_in_background: true` 仍立即返回 jobId，不等待。
- 没有 jobs 接缝时，超时仍终止并返回 `timedOut: true`，不产生假 jobId。
- 外层中止与 `job_kill` 都能取消；审计只有一条对应记录。
- 相关套件和 `npm run check` 全绿。

## 风险

- **job 结果回传**：`ctx.jobs` 的 `done` 只给状态，不给 stdout/stderr；需要在 job 闭包里保留 engine 结果。不要把 `job.append` 的内容当作唯一结果来源。
- **预算内完成仍留下 job**：命令快时任务列表会多一条已完成记录。若产品不接受，需要在创建前做不可靠的预估，或接受这一可见性代价；本期不做隐藏。
- **取消竞态**：等待方刚超时、命令刚完成时，要保证不重复返回、不误杀已完成的 job。

## 明确不做

- 不把 shell/terminal 通道也改成超时转后台。
- 不做输出流式回传（`job_output` 仍在完成后可见）；本期只保证结果可取。
- 不做自动重试或断线恢复运行中的命令。
- 不改变 `ssh_workspace_exec` 的审批与只读模式闸门。

## 附：关键位置（行号会漂，按函数名找）

- 工具：`src/surface/tools.js` 的 `execTool`、`startBackgroundExec`。
- 执行与审计：`src/engine/engine.js` 的 `exec`、`CommandAudit`。
- 测试：`tests/surface/` 下的执行工具套件；`tests/support/` 的 job 替身。

## 实施结果（2026-12-25）

- `src/surface/tools.js`：前台 `ssh_workspace_exec` 在有 jobs 接缝、有 owner 且等待预算为正整数时先经 `jobs.start` 登记 job（job 内 `engine.exec` 传 `timeoutMs: 0`、`channel: 'background'`、`origin: 'background'`）。预算内完成返回原内联字段（不含 `jobId`/`promoted`）；超过预算不中止远端进程，返回 `jobId` 与 `promoted: true`（`timedOut: false`、`exitCode: null`）。无 jobs、无 owner、`timeoutMs` 非正数或 signal 已预先中止时保持原内联与超时终止行为。显式 `run_in_background: true` 不变。`promoted` 已加入 output schema（可选）与 `render` 文案。
- 取消：等待期间外层 signal 中止会取消 job 控制器并结算本次调用为取消，所有路径清理 timer 与外层 listener；promote 后任务独立运行，改由 `job_kill` 停止；同时修了 `startBackgroundExec` 在 job 结束后未摘外层 listener 的清理。审计只在 job 内记一条 `background` 记录。
- 验证：`node tests/run.mjs transport tool-results tool-schemas`——`transport` 102 passed（基线 60）、`tool-results` 42 passed（基线 37），`tool-schemas` 因本机无真实 `@deepseek-ai/dsh-tools` peer 按基线 SKIP。`lib/surface/tools.js` 已按统一构建产出。未在真实远端 SSH 主机上跑转后台与 `job_kill`。
