# 上游临时补丁登记

插件在宿主接缝（`ctx.fs` / `ctx.shell` / `ctx.subprocess` / `sessionProjections` / `workspaceRegistry`）上接管
行为——**接管不登记**，那是插件存在的理由；**绕开宿主缺陷**才登记：随宿主升级即失效，留着是包袱。
每条必备四件：稳定 id（全仓库可 grep）、代码内标记、自动退役信号（上游修好后自己失效并报到状态接口）、
测试信号（套件在上游修好的那次升级上变红＝「删掉我」）。方法见
[upstream-workaround-pattern_less.md](./upstream-workaround-pattern_less.md)。

| id | 宿主包 | 症状 | 上游修法 |
| --- | --- | --- | --- |
| `UPSTREAM-1-working-directory-isAbsolute` | `@deepseek-ai/dsh-working-directory` | `cwd` 是 `ssh://` 的会话报「历史加载失败 … Invalid input」 | `refine(isAbsolute)` → `refine((value) => isAbsolute(value))` |

## 缺陷

`node_modules/@deepseek-ai/dsh-working-directory/lib/index.js`：

```js
const directorySchema = z$1.string().min(1).refine(isAbsolute).nullable()
```

`refine(isAbsolute)` 把谓词当**值**交给 zod，即服务构造那刻捕获的函数。内建桥接（`lib/fs/fs-shim.js`）替换
`node:path.isAbsolute` 后只 `syncBuiltinESMExports()` 更新 ESM **绑定**：

| 调用方 | 读什么 | 补丁生效 |
| --- | --- | --- |
| 会话头校验（`dsh-session`）、`dsh-fs-local` | 调用时读绑定 | 是 |
| 已构造好的 `directorySchema` | 构造时捕获的值 | **否** |

会话能建、能续聊，但重载历史时 `sessionProjections.restore` 的 `viewSchema.parse(header.cwd)` 对
`ssh://host/path` 返回 false → zod 抛错 → `session-query` 包成查询错误 → gateway 兜底 `gateway/internal`，
用户只看到 `Invalid input`。

**补丁**：`lib/patch/patch-projection.js` 按注册表代次取已注册单元的 def，把 schema 换成惰性判定
（`ssh://` 放行，其余交还原 schema）——0.2.x 的 `registrations` 表放宽 def 的两个 schema；
0.3.0 的 `viewCells` 表存擦除副本，只放宽 `wire.viewSchema`（所有读面汇到同一个校验）——并用一层
`register` 包装覆盖「插件先加载、单元后注册」。放宽范围只有 `ssh://`：相对路径与空
字符串照旧被拒、`null` 照旧通过、其它单元不动。安装点在 `lib/index.js` 的
`ctx.inject(['sessionProjections'], …)`（`UPSTREAM WORKAROUND #1` 框注）。

## 怎么判断可以删

**自动信号（首选）**：`installProjectionRelaxation` 用 `ssh://` 探测已注册 schema，能通过**且证明它读绑定**
就不打补丁，返回 `upstreamFixed: true` / `probe: 'fixed'`。

> **「能通过」不够**：桥接装在我们自己的 `apply()` 里，`workingDirectory` 单元却在首次被访问时才构造，
> 真实部署里 schema 捕获的是**已被替换过**的 `isAbsolute`。它接受 `ssh://`，而源码那行 `refine(isAbsolute)`
> 一字未变——只看接受就会报 `fixed`，`fixed` 的建议恰是「删掉它」，于是**仍承重**的补丁被劝退（v0.2.8 之前
> 的面板红灯就是这么来的）。判别式：探测时把 `node:path.isAbsolute` 换成一次性记账包装，看 schema 是否
> **调用了它**（`patch-projection.js:observePathBindingReads`）。

结论**不走 `ctx.logger`**（本部署没有 console exporter），落在三处：`ssh_workspace_status` 的
`upstreamWorkarounds[]`（每次启动重建的当前状态表）与 `events[]`（`kind: 'upstream'`，只记 fixed /
unprobeable）、面板 status 路由的同名字段（与工具同源，状态灯据此判定）。并存的理由：事件会被挤出环，
「该删了」必须任何一次启动都能一眼回答。`lib/surface/status.js` 渲染成人话：

```
upstream workaround OBSOLETE: UPSTREAM-1-working-directory-isAbsolute — the Host no longer needs it, delete it (the Host's own workingDirectory schema accepts an ssh:// value and reads the isAbsolute binding at call time)
```

`detail` 是探测原话，由 `probeUpstream` 按判定生成。放宽过的 schema 带
`Symbol.for('dsh-ssh-workspace.projection.schema')`，探测先排除（`already`）；「捕获了我们的补丁」由绑定读取
排除（`broken`）。同一结论另在两处：诊断把 `fixed` 记 `warn`（`upstream:<id>`）、`unprobeable` 记 `unknown`；
报告 `## upstream patches` 打印 `<id>: <probe> (detail)`。

**「探不动」是独立状态，不是「没修」**：宿主改了内部形状（注册表既不是 `registrations` 也不是
`viewCells` 的 `Map`）返回 `unprobeable` 并进 `events`（`cannot judge this Host`）——补丁仍按保险装上，
但已无法判断是否还有必要，**当警告**。完整状态集：`fixed`（可删）/ `broken`（仍承重）/ `pending`（单元未注册，正常）/ `already`（本进程
已放宽）/ `unprobeable`（无法判断）/ `disabled`（环境变量关掉）。

**测试信号**：`tests/projection-real-smoke.mjs` 第一节断言「缺陷仍然存在」（未放宽的真实 schema 必须拒
`ssh://`），上游修好后它变红——**红＝「可以删了」不是回归**，失败信息印**简表**（完整清单见下节）。
`tests/projection-relax-smoke.mjs` 不会也不该变红：它跑自造的 captured / fixed schema，钉的是逻辑。

**手工信号**：`DSH_SSH_WORKSPACE_DISABLE_UPSTREAM_WORKAROUNDS=1` 重启 DSH 再开一个 `cwd` 是 `ssh://` 的
存量会话——历史正常加载＝已修；报「历史加载失败」＝仍承重。该开关只跳过上游 workaround，跳过本身也以
`probe: 'disabled'` 出现在 `upstreamWorkarounds` 里。

## 删除步骤

1. `lib/index.js`：删 `UPSTREAM WORKAROUND #1` 框注的 `ctx.inject(['sessionProjections'], …)` 块与顶部
   `patch-projection.js` 的 import（先做：ESM 对缺失文件是硬错误，不会静默）。
2. 删 `lib/patch/patch-projection.js`；从 `lib/core/upstream-contract.js` 的 `CONTRACTS` 移除条目——否则
   `tests/upstream-contract-smoke.mjs` 因声明了不存在的模块而变红（契约表是「grep id 列全触碰位置」的前提）。
3. 删 `tests/projection-relax-smoke.mjs`、`tests/projection-real-smoke.mjs`，从 `tests/run.mjs` 的 `SUITES`
   去掉两条。
4. 删两份 workarounds 文档，并从 [docs/README.md](./README.md)、根 `README.md` / `README.en.md` 索引去两行。
5. 更新 [architecture_less.md](./architecture_less.md)「一处补丁打不到的地方：按值捕获的 schema」（移除或改成
   「宿主已修复」）；顺带看 `docs/development_less.md` 中 `patch-projection.js` 与两个投影套件的表行。
6. `lib/core/host-shapes.js`：删 `sessionProjections.registrations` 与 `sessionProjections.viewCells`
   两条形状声明（`seam: 'UPSTREAM-1'`），从 `tests/host-shapes-smoke.mjs` 的 `EXPECTED_SHAPE_KEYS`
   去这两个键——清单钉死，少一条报数量不符。
7. `lib/engine/engine.js`：删 `upstreamWorkarounds` 字段与 `noteUpstreamWorkaround()`；`lib/surface/tools.js`、
   `lib/routes/workspaces.js`、`lib/routes/routes.js` 的 status 去掉该字段；`lib/core/diagnostics.js` 去
   `KINDS.upstream`；`lib/report/report.js` 去 `## upstream patches` 与 `upstream:*` 分支。对应测试：
   `tests/diagnostics-smoke.mjs`、`tests/diagnosis-smoke.mjs`、`tests/redaction-report-smoke.mjs` 里拿
   `UPSTREAM-1` 当样例的断言。
8. [upstream-workaround-pattern_less.md](./upstream-workaround-pattern_less.md)「本仓库的现状」改成「当前没有
   登记在案的补丁」并删「删除时要一起改的地方」——**那一页不要删**，讲的是方法。
9. `CHANGELOG.md` 记「移除 UPSTREAM-1 临时补丁」——本仓库唯一会写该 id 的地方。

**为什么不自动消失**：能跳过打补丁（现在就是），但不能自动删代码——留着的成本是每次读 `lib/index.js` 看到
它，很低；误删一个仍在旧宿主上承重的补丁，代价是所有存量远端会话打不开。所以「自动停止生效 + 主动提示」。

## 相关

- [upstream-workaround-pattern_less.md](./upstream-workaround-pattern_less.md) — 这套做法本身
- [architecture_less.md](./architecture_less.md) — 内建桥接与投影校验
- [troubleshooting_less.md](./troubleshooting_less.md) — 用户侧的「历史加载失败」
- [development_less.md](./development_less.md) — 测试套件与发布流程
