# FF/37 · OpenSSH 配置兼容性收敛（候选 C13）

> 状态：已在 ff-batch1 分支完成（2026-12-26），未随 0.4.8 发布。原候选任务书（2026-12-25 写成；由用户拍板立项）。复杂度：中。前置：系统 `ssh` 可执行（仅测试用）。
> 实施结论：黄金套件 `tests/hosts/ssh-config-golden-smoke.mjs`（106 项断言）在声明支持的字段上对比系统 `ssh -G`，未发现需改 `src/` 的 bug 差异；差异分类见 [docs/hosts.md](../hosts.md)「OpenSSH 配置支持子集与差异分类」。另修正 `scripts/reverse/reverse-verify-config-subset.mjs` 改 `src/` 变异并补 12 个变异全红验证。实施取舍见 [implemented-notes.md](./implemented-notes.md)。
> 来源：[FF/24 候选 C13](./24-open-items.md)。**注意：候选表里的「`Include`、`ProxyJump` 多跳语义未做」已过时**——源码已有 `readConfigWithIncludes` 和 `#openJumpChain` 多跳实现；本任务书只做剩余的真实差异收敛。

## 背景

`src/hosts/ssh-config.js` 已经有段解析、`Host` 匹配、`Match host/originalhost/all` 子集和明确的拒绝/延后判据；`src/hosts/hosts.js` 的 `readConfigWithIncludes` 会按指令位置展开 `Include`（含相对路径、glob、嵌套深度、循环/缺失问题记录），`parseJumpChain` / `#openJumpChain` 支持有序多跳。

候选表原先写「`Include`、`ProxyJump` 多跳语义、与 `ssh -G` 输出对齐未做」，其中前两项已实现。真正未做的是：**用系统 `ssh -G` 作为事实校验器做黄金测试，找出插件支持子集与 OpenSSH 的真实差异，并只修真实缺口**。不要重做已经存在的 `Include` 或跳点解析。

## 目标

1. 建立 `ssh -G -F <fixture> <alias>` 黄金对比套件，对插件声明支持的字段比较结果。
2. 修正对比发现的真实差异；对有意不支持/拒绝的字段，记录在文档而不是悄悄改语义。
3. 把「支持子集 + 显式报告」写成可检查的表，避免以后把「不支持」误当 bug 或把「已支持」误写进候选表。

## 关键设计决策

1. **`ssh -G` 只在测试/核验中使用，不进入生产连接路径。** 插件仍然自己解析配置；测试用系统 OpenSSH 的输出作为期望值。不得因为测试通过就把连接切到系统 `ssh`（那是 FF/33 的事）。
2. **只比较声明支持的字段。** 对 `hostname`、`user`、`port`、`identityfile`、`forwardagent`、`compression`、`proxyjump` 等插件实际消费的字段做规范化比较；`ProxyCommand`、`Match exec` 等拒绝项不要求对齐，只断言插件明确拒绝/报告。
3. **差异分三类，不能混。** `bug`（插件解析错，修代码）、`intentional`（有意不支持，写文档）、`deferred`（暂缓，写清触发条件）。每个差异在测试或文档里有落点。
4. **fixture 覆盖边界而不是只测快乐路径。** 顶部全局段、`Host` 通配/否定、`Include` 相对路径/glob/嵌套/缺失/循环、`Match host/originalhost/all`、`ProxyJump` 多跳与 `none`、`IdentityFile`、`ForwardAgent`、`Compression`。fixture 不包含真实密钥；`IdentityFile` 用假路径即可。
5. **测试环境缺失是 SKIP，不是通过。** 没有 `ssh` 命令时明确 SKIP 并说明；CI 的 ubuntu 环境应提供 OpenSSH。不得为了绿而伪造 `ssh -G` 输出。
6. **不追全量 `ssh_config`。** 保持仓库已定的「明确子集 + 显式报告」，不实现 `Match exec`、`ProxyCommand`、`CanonicalizeHostname` 等；新增支持必须单独有触发条件。
7. **修正过时描述（已完成）。** `docs/hosts.md`、`docs/FF/24-open-items.md` 中关于 `Include`/多跳未做的表述已改为现状；候选表本身保留 C13 编号。

## 复用

`src/hosts/hosts.js` 的 `readConfigWithIncludes`、`expandGlob`、`parseJumpChain`、`checkJumpChain`、`HostStore.resolve`、`readSshConfigBlock`、`readSshConfigProxy`；`src/hosts/ssh-config.js` 的 `sectionsOf`、`selects`、`parseMatchConditions`、`matchSelects`、`EVALUABLE_CRITERIA`、`REFUSED_CRITERIA`、`DEFERRED_CRITERIA`；`scripts/reverse/reverse-verify-config-subset.mjs`；`tests/hosts/` 现有配置套件。

## 改造

1. 新增黄金套件：`tests/hosts/ssh-config-golden-smoke.mjs`，用临时 fixture 调 `ssh -G -F`，与 `HostStore.resolve` 结果比较；缺 `ssh` 时 SKIP。
2. 规范化比较：只比较支持字段；`proxyjump` 归一化顺序和 `none`；`identityfile` 比较展开后的路径；对无法比较的字段记录原因。
3. 对每个 `bug` 差异修 `src/hosts/ssh-config.js` 或 `src/hosts/hosts.js`，并加对应断言；对 `intentional`/`deferred` 写进 `docs/hosts.md` 的支持表。
4. 扩展 `scripts/reverse/reverse-verify-config-subset.mjs`：至少一个真实修复的变异必须让黄金套件变红；脚本仍手动运行，不进 CI。
5. 文档：`docs/hosts.md` 的配置支持表与 `Include`/`ProxyJump` 现状；`docs/FF/24-open-items.md` 的 C13 描述纠正；`CHANGELOG.md`。

## 实施步骤

1. 列出现有支持字段与 fixture；先跑一次 `ssh -G` 收集输出形状（不同 OpenSSH 版本可能不同，测试要对字段做归一化）。
2. 写失败用例，分类差异；只修 `bug` 类。
3. 扩展反向验证脚本，确认修复被断言钉住。
4. 用真实 `~/.ssh/config` 副本做一次人工核对（不提交真实配置/密钥）。
5. 更新文档，跑相关套件和 `npm run check`，提交。

## 约束

- 不重做 `Include` 或 `ProxyJump` 多跳；先核对现状再改。
- 不实现 `Match exec`、`ProxyCommand` 或全量 `ssh_config`。
- 不在生产路径调用 `ssh -G`，不自动切系统 `ssh`。
- fixture 不含真实密钥、口令或主机地址；临时文件清理。
- 没有 `ssh` 时 SKIP 并说明，不伪造通过。

## 验收标准

- 黄金套件在 `ssh` 可用时比较声明支持的字段，结果全部一致或差异有明确分类/文档。
- `Include` 展开、`Match host/originalhost/all`、`ProxyJump` 多跳与 `none` 的现有行为有回归断言。
- 每个修复都有反向验证：删掉修复后套件变红，还原后变绿。
- `docs/hosts.md` 与 FF/24 不再声称 `Include`/多跳未实现。
- 相关套件和 `npm run check` 全绿。

## 风险

- **OpenSSH 版本差异**：`ssh -G` 输出字段/默认值随版本变化；测试要对支持的字段做归一化，不能把版本差异当 bug。
- **`Include` 优先级**：已实现「按指令位置展开」；黄金测试要覆盖「后包含覆盖先包含」的案例，避免回归。
- **`Match` 子集**：OpenSSH 的 Match 语义比插件支持的多；只对声明支持的 criteria 对齐，其他明确 deferred。
- **安全**：fixture 不含真实密钥；`IdentityFile` 路径只用于解析比较，不读取文件内容。

## 明确不做

- 不做全量 `ssh_config` 解析。
- 不做 `ProxyCommand` / `Match exec`。
- 不做系统 `ssh` 后端（FF/33）。
- 不把用户 `~/.ssh/config` 写回或重写。

## 附：关键位置（行号会漂，按函数名找）

- 配置解析：`src/hosts/ssh-config.js` 的 `sectionsOf`、`selects`、`parseMatchConditions`、`matchSelects`。
- Include 与解析：`src/hosts/hosts.js` 的 `readConfigWithIncludes`、`readSshConfigBlock`、`readSshConfigProxy`、`HostStore.resolve`。
- 跳点：`src/hosts/hosts.js` 的 `parseJumpChain`、`checkJumpChain`；`src/engine/engine.js` 的 `#openJumpChain`。
- 反向验证：`scripts/reverse/reverse-verify-config-subset.mjs`。
