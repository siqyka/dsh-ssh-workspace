# FF/29 · 已存转发行内编辑与逐条自动重连（候选 C4）

> 状态：已完成并随 0.4.8 发布（2026-12-26）。优先级：未定。复杂度：低到中。前置：无。
> 来源：[FF/24 候选 C4](./24-open-items.md)。实施前行为：已存映射只能开启 / 关闭 / 删除，改端口要删了重建；自动开启是全局 `forwardSettings.autoStart`。

## 背景

已存转发由 `ForwardManager` 管理：`create` 校验并保存，`openById`/`closeById` 控制运行状态，`autoStart()` 在启动时按全局开关打开已开启的映射。`HostStore.putForward` 已经按 `id` 覆盖，但面板没有编辑入口，保存路由也只有新建路径。

全局 `autoStart` 只能「全部开」或「全部不开」，不能给某条隧道单独设置。用户想要的是：在已存转发那一行直接改端口/主机，保存后按新配置重开；每条映射自己决定是否随 DSH 启动自动开启。

## 目标

1. 已存转发支持行内编辑：运行中的隧道先关闭，保存新配置后按新配置重开；重开失败时保留旧配置并尽量恢复旧隧道。
2. 自动开启从全局开关迁移为逐条 `autoStart`，旧全局偏好一次性迁移，面板不再用全局开关控制启动。
3. 反向转发首次启用前给出「会在远端监听」的确认；不新增反向映射持久化。

## 关键设计决策

1. **复用 `forwardSave`，用可选 `id` 区分新建和更新。** body 带 `id` 时走更新：校验 alias、端口、localHost/remoteHost；不带 `id` 时保持现有新建行为。更新不改变 `id` 和 `createdAt`。
2. **更新是「关闭 → 校验 → 保存 → 重开」的小事务。** 先快照旧行；若旧隧道正在运行则关闭；对新配置做端口探测与保存；如果请求保持开启则 `openById`。新配置打开失败时，恢复旧条目并尝试按旧配置重开；返回错误时带上当前行，面板能显示「旧配置已保留」。
3. **逐条 `autoStart` 存在已存条目上。** `normalizeForwardEntry` 默认 `autoStart: false`；`putForward` 原样保存。启动时 `autoStart()` 只打开 `enabled === true && autoStart === true` 的条目。
4. **旧全局偏好只迁移一次。** 在 `forwards` 段增加迁移标记（例如 `autoStartMigrated: true`）；首次读取时若标记不存在，把旧 `settings.autoStart` 的值复制到每条已有映射的 `autoStart`，写入标记。迁移后旧 `settings.autoStart` 保留为兼容字段但不再控制启动；面板隐藏全局开关。
5. **反向转发的确认放在首次启用的入口。** 当前 `ReverseForwardManager` 只有临时转发，没有已存反向行；本期不新增反向持久化。确认加在 `ssh_workspace_reverse_forward` 工具调用前（或未来面板反向行首次勾选时复用同一确认），文案明确「远端主机将监听端口，网络可达者可能访问」，确认后才调用 `open`。
6. **失败不静默。** 更新失败、恢复旧配置失败、迁移失败都通过路由错误和日志留下原因；不把「旧隧道没恢复」说成成功。

## 复用

`src/forward/forward.js` 的 `create`、`openById`、`closeById`、`autoStart`、`setAutoStart`、`rowById`；`src/hosts/store.js` 的 `forwards`、`putForward`、`setForwardEnabled`、`setForwardAutoStart`；`src/routes/forwards.js` 的 `forwardSave`、`forwardToggle`、`forwardSettings`；`src/client/forwards/index.js` 的已存行渲染；`src/client/panel/panel.js` 的转发状态。

## 改造

1. `src/forward/forward.js`：新增 `update(id, input)`（或扩展 `create`），负责快照、关闭、校验、保存、重开与回滚；`autoStart()` 改读逐条字段。
2. `src/hosts/store.js`：`normalizeForwardEntry` 保留 `autoStart`；`forwards()` 做一次性迁移；`putForward` 继续按 id 覆盖。
3. `src/routes/forwards.js`：`forwardSave` 接受可选 `id`；`forwardSettings` 保留旧字段但标注兼容；更新失败返回当前行与错误。
4. `src/client/forwards/index.js`：已存行增加「编辑」入口（端口、远端主机、本地主机等），保存后刷新；去掉全局自动开启复选框，改为每行开关；运行中编辑时显示忙碌状态。
5. `src/surface/tools.js` 的 `reverseForwardTool`：首次对某主机/远端端口启用前调用确认机制；确认取消时不打开监听。
6. 文案：`src/client/locale/index.js` 中英文增加编辑、保存失败、旧配置已保留、逐条自动开启、远端监听确认。
7. 文档：`docs/ui.md` 转发 tab、`docs/features.md` 端口转发、`docs/hosts.md` 存储形状、`CHANGELOG.md`。

## 实施步骤

1. 先写 store 与 manager 用例：更新同 id 不新增行；运行中更新先 close 再 open；新配置失败恢复旧配置；`autoStart` 迁移只执行一次；逐条自动开启只开选中的行。
2. 写面板渲染用例：编辑表单提交正确 body、逐条开关、全局开关消失、错误提示。
3. 实现 store/route/manager 与面板。
4. 反向转发确认用例：取消不调用 `open`；确认才调用。
5. 真机验证：改本地端口、改远端端口、重开失败时旧隧道恢复、重启后逐条自动开启。
6. 更新文档，跑相关套件与 `npm run check`，提交。

## 约束

- 不新增反向转发持久化；不改变 `ssh_workspace_forward`/`ssh_workspace_reverse_forward` 的既有语义。
- 端口校验继续使用现有 `requireSavedPort` 与本地端口探测；`0` 只允许在既有规则允许的地方。
- 不在更新失败时静默丢弃旧配置；不删除旧行再新建。
- 不把密码、密钥或命令写入转发记录。
- 不改写 `~/.ssh/config`。

## 验收标准

- 已存行可以改本地/远端端口并保存；运行中的隧道按新配置重开，id 不变，列表不出现重复行。
- 新配置打开失败时旧配置仍在，旧隧道已尝试恢复；错误提示说明原因。
- 重启后只自动开启逐条 `autoStart` 为真的已启用映射；旧全局 `autoStart` 只迁移一次。
- 反向转发首次启用出现远端监听确认，取消后没有监听。
- 相关套件和 `npm run check` 全绿。

## 风险

- **回滚不是事务**：关闭旧隧道后到新隧道打开前有一个空窗；若新端口绑定失败，恢复旧隧道也可能失败（例如旧端口被抢占）。任务必须如实报告两个失败，而不是假装恢复成功。
- **迁移重复执行**：多进程同时启动时，迁移标记必须在文件锁内写入；不能两个进程各迁移一次。
- **运行中改端口**：面板要避免在更新请求进行中再次提交，否则两个更新会互相覆盖。

## 明确不做

- 不做反向映射的保存、编辑、自动重连。
- 不做批量编辑所有转发。
- 不做跨主机迁移或导入导出。
- 不改变 `autoStart` 之外的全局转发设置。

## 附：关键位置（行号会漂，按函数名找）

- 转发管理：`src/forward/forward.js` 的 `create`、`openById`、`closeById`、`autoStart`、`rowById`。
- 存储：`src/hosts/store.js` 的 `forwards`、`putForward`、`setForwardEnabled`、`setForwardAutoStart`。
- 路由：`src/routes/forwards.js` 的 `forwardSave`、`forwardToggle`、`forwardSettings`。
- 面板：`src/client/forwards/index.js`；反向工具：`src/surface/tools.js` 的 `reverseForwardTool`。

## 实施结果（2026-12-25）

- 已存转发行内编辑：`POST /forward/save` 支持可选 `id` 调 `SavedForwardManager.update`（关闭旧 listener → 端口探测 → 同 id/createdAt 保存 → 按意图重开）；失败恢复旧条目并尝试重开，回滚失败返回 409、未知 id 404，响应带 `forward`/`restored`/`restoreError`。
- 逐条 `autoStart`：`normalizeForwardEntry` 保存布尔 `autoStart`（默认 false）；`forwards()` 首次在文件锁内把旧全局 `settings.autoStart` 折进已有条目并写 `autoStartMigrated: true` 标记；启动与重连只打开 `enabled && autoStart` 的行。`POST /forward/toggle` 支持 `{ id, autoStart }`（不改动运行中 listener）；面板去掉全局复选框、改为每行「自动开启」。
- 反向转发首次确认：`reverseForwardTool` 在首次打开某 `(alias, remoteHost, remotePort)` 前走 `approval` 确认（`toolName: ssh_workspace_reverse_forward`，提示远端监听风险，不受命令确认策略关闭影响）；同进程内已确认项不重复弹窗。反向映射仍为临时隧道、不持久化。
- 验证：`forwarding` 239（基线 180，+59）、`client-deps` 196、`tool-results` 42、`command-approval` 97、`host-intent` 46 全绿；未在真实主机与浏览器中实点。
