# FF/27 · 跳板机链面板配置（候选 C1）

> 状态：已在 ff-batch1 分支完成（2026-12-26），未随 0.4.8 发布。原为候选任务书（2026-12-25 写成）。优先级：未定。复杂度：低（约 1 天）。前置：无。
> 来源：[FF/24 候选 C1](./24-open-items.md)。对应现行为：主机表单没有跳板机字段，只能手改 `dsh-ssh.json` 的 `proxyJump`。

## 背景

引擎和存储已经支持 `ProxyJump`：`parseJumpChain` 把字符串或数组解析成有序跳板机链，`checkJumpChain` 拒绝自引用和重复跳点，`describeChain` 能生成「经 A → B」的描述。连接时 `Engine.#openJumpChain` 会逐跳解析、分别认证并各自固定主机密钥。

缺口只在面板：`HostEditor` 没有跳板机输入，保存路由也不接收 `proxyJump`；存储层 `buildEntry` 固定写 `proxyJump: []`，`mergeEntry` 也不合并该字段。用户今天只能直接编辑 JSON。

## 目标

主机编辑器增加有序「跳板机链」配置：可以选已有主机别名，也可以填写 `user@host:port`；保存后引擎按顺序连接，主机卡片显示「经 A → B」。不改变 `ProxyCommand` 永远拒绝的规则。

## 关键设计决策

1. **存储形状统一为字符串数组。** `proxyJump: []` 表示直连；非空数组按顺序表示跳点。每个元素是一个 `parseHop` 能解析的 token（`alias`、`host`、`user@host:port` 等）。旧的字符串写法继续可读，写回时统一为数组。
2. **复用既有解析和校验，不另写一套。** 保存前调用 `parseJumpChain` 和 `checkJumpChain`；上限沿用 `MAX_JUMPS`，拒绝超过上限、自引用、重复跳点、`none` 混入链中。`none` 不写入数组，等价于清空。
3. **表单只做编辑，不承担解析。** 每行一个输入：可从已有别名下拉选择，也可手动输入 token；支持添加、删除、上移、下移。表单显示 `describeChain(parseJumpChain(...))` 的预览，但最终以服务端校验为准。
4. **未登记主机的自定义跳点需要显式认证约定。** 引擎当前按 `store.resolve(hop.host)` 解析每个跳点；若跳点不在 store 或 `~/.ssh/config` 中，`user@host:port` 无法解析。本期扩展 `#openJumpChain`：先尝试 `store.resolve`；找不到且 token 带显式 user 时，使用 agent 认证直连该 host（端口取 token，用户取 token）；找不到且没有显式 user 时明确报错，不猜凭据。需要密码或指定密钥的跳点仍应先建主机条目。
5. **卡片只展示，不新增连接路径。** 主机卡片用 `describeChain` 显示跳板机链；连接、主机密钥固定、认证和重连仍走现有引擎逻辑。

## 复用

`src/hosts/hosts.js` 的 `parseHop`、`parseJumpChain`、`checkJumpChain`、`describeChain`；`src/engine/engine.js` 的 `#openJumpChain`；`src/hosts/store.js` 的 `buildEntry`、`mergeEntry`、`validateHostEntry`；`src/routes/hosts.js` 的主机保存路由；`src/client/dialogs/index.js` 的 `HostEditor`。

## 改造

1. `src/routes/hosts.js`：保存 payload 增加 `proxyJump`，只接受字符串数组；逐项 trim、去空，调用解析和校验，失败返回 400；创建和更新都走同一校验。
2. `src/hosts/store.js`：`buildEntry` 保存规范化后的 `proxyJump`；`mergeEntry` 在 patch 带 `proxyJump` 时替换；写入前再次校验，避免绕过路由的调用写入非法链。
3. `src/engine/engine.js`：`#openJumpChain` 对未登记跳点按上面的约定解析；仍先解析完所有跳点再拨号，失败时不留下已认证会话。
4. `src/client/dialogs/index.js`：`HostEditor` 增加跳板机链状态、行编辑控件、排序按钮和链预览；提交时把数组放进保存 body。
5. 主机卡片：显示 `describeChain` 结果；直连不显示额外文案。
6. 文档：`docs/hosts.md` 的 `proxyJump` 行和「面板改不了」说明改为面板可编辑；`docs/ui.md` 的主机编辑节补该字段；`CHANGELOG.md` 记一条。

## 实施步骤

1. 先在 `tests/hosts/` 加用例：保存数组后 store 与 `resolve` 得到正确链；自引用、重复、超上限、`none` 混用被拒；旧字符串可读；未登记 `user@host:port` 走 agent 直连，缺少 user 时报错。
2. 在 `tests/client/` 加 `HostEditor` 渲染与保存 body 用例：添加/删除/上移/下移、预览文案、清空为直连。
3. 实现路由、存储、引擎和表单；跑相关套件。
4. 用真实主机验证两跳链（至少一跳经过跳板机）；确认每跳主机密钥各自固定，链失败不留下已认证会话。
5. 更新文档，跑 `npm run check:docs` 和提交前的 `npm run check`。

## 约束

- 不接受 `ProxyCommand`，也不因配置了 `ProxyCommand` 自动切到其他传输。
- 不在面板里保存密码或私钥口令；跳点认证沿用主机存储和 agent。
- 不新增运行时依赖，不改 DSH 宿主源码。
- 不把跳板机链写进 `~/.ssh/config`，也不改写它。

## 验收标准

- 在面板中新建主机，添加两跳链并保存，`dsh-ssh.json` 中 `proxyJump` 是规范化的字符串数组。
- 主机卡片显示「经 A → B」；直连显示为直连。
- 自引用、重复跳点、超过 8 跳、`none` 与其他跳点混用都在保存前被拒绝，错误指向具体跳点。
- 已有别名跳点和未登记 `user@host:port` 跳点都能按约定连接；缺少凭据时给出明确错误，不静默直连。
- 相关套件和 `npm run check` 全绿。

## 风险

- **自定义跳点的认证边界**：未登记主机只能用 agent；用户若使用密码或指定密钥，需要先建主机条目。界面必须提示这一点，否则会出现「填了却连不上」。
- **每跳主机密钥**：链中每一跳都要按自己的别名固定主机密钥；测试要覆盖「跳板机密钥变化」和「目标密钥变化」两种拒绝。
- **UI 行顺序**：保存前必须保持用户看到的顺序；上移/下移后要重新生成预览。

## 明确不做

- 不做 `ProxyCommand`、`Match exec` 或任意本地命令执行。
- 不做跳板机链的自动发现或从 `~/.ssh/config` 反向写回面板。
- 不做多跳链的可视化拓扑图。

## 附：关键位置（行号会漂，按函数名找）

- 解析与校验：`src/hosts/hosts.js` 的 `parseHop`、`parseJumpChain`、`checkJumpChain`、`describeChain`。
- 连接：`src/engine/engine.js` 的 `#openJumpChain`。
- 存储：`src/hosts/store.js` 的 `buildEntry`、`mergeEntry`、`validateHostEntry`。
- 路由：`src/routes/hosts.js` 的主机保存处理。
- 表单与卡片：`src/client/dialogs/index.js` 的 `HostEditor`。
