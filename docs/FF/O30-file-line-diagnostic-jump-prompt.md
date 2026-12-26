# FF/30 · `文件:行号` 与编译诊断跳转（候选 C5）

> 状态：已在分支完成（2026-12-26，基于 `ff-batch1` 的 `ff30-diagnostic-jump` 分支，未随 0.4.8 发布）。原候选任务书（2026-12-25 写成；由用户拍板立项）。优先级：未定。复杂度：中。前置：无。
> 来源：[FF/24 候选 C5](./24-open-items.md)。对应现行为：预览和编辑器有行号与查找，但打开文件的入口没有 `line`/`col` 参数；`ssh_workspace_exec` 只返回 stdout/stderr/exitCode。

## 背景

文本预览和编辑器已经能显示行号、查找、按行高亮，`src/client/editor/index.js` 也导出了 `lineIndexOf`、`highlightLine`、`visibleLineRange` 等行工具。但打开文件时只传会话和路径，无法定位到某一行；命令输出里的 `file.c:12:5` 也只是普通文本。

用户希望两件事：一是从 `文件:行号` 直接打开到对应行；二是让 gcc/clang、tsc 这类编译诊断能被识别并映射到会话工作区里的文件。

## 目标

1. 文件打开协议增加可选的 `line`/`col`（1 基），文本预览/编辑器打开后滚动到该行并高亮；无效值忽略并留下诊断。
2. `ssh_workspace_exec` 从输出中解析常见诊断，返回结构化 `diagnostics`（路径、行、列、级别、消息）；路径按会话工作区/挂载根映射，不越界。
3. 先确认宿主是否已有 `file:line` 链接入口；若有则接上，没有则只提供结构化输出与插件内部打开 API，不修改宿主源码。

## 关键设计决策

1. **先做内部打开 API，再接宿主入口。** 给 `openFilePreview(sessionId, path)` 增加第三个可选参数 `{ line, col }`，保存到该文件标签的定位状态；标签激活后调用编辑器/文本视图的滚动与高亮。行号越界时夹到有效范围，`line <= 0` 或非整数忽略并记一条诊断，不抛给用户。
2. **文本与 Markdown 分开处理。** 纯文本预览/编辑器支持滚动到行并高亮；Markdown 渲染视图没有稳定行映射，先记录定位状态但不承诺高亮，文档里说明边界。
3. **诊断解析放在宿主侧，输出结构化字段。** 在 `src/core/` 增加一个无依赖的解析模块（现有模块没有承担该职责），解析 `path:line:col: severity: message` 和 tsc 的 `path(line,col): error TSxxxx: message` 两类格式。解析只做词法识别，不执行命令、不访问文件。
4. **路径必须能归属到会话。** 相对路径按会话 cwd 解析；绝对路径必须是已挂载远端根或本机直通允许的路径；无法归属的条目仍保留原始文本，但不生成可打开的目标。映射失败不猜主机，也不扩大挂载根。
5. **`diagnostics` 是可选输出。** `ssh_workspace_exec` 的 output schema 增加 `diagnostics` 数组；解析不到时为空数组或省略。输出长度有上限（例如最多 200 条、单条消息截断），避免一条编译命令把结果撑爆。
6. **宿主链接入口是条件项。** 先查宿主的会话视图/工具结果渲染是否已有 `file:line` 协议；有就复用，没有就不新增宿主补丁，插件自己的 `render` 仍输出纯文本路径和诊断列表。不得为「可点击」修改 DSH 源码。

## 复用

`src/client/fileview/index.js` 的 `openFilePreview`、`ensureFileTab`、`activateFileTab`；`src/client/editor/index.js` 的行工具；`src/surface/tools.js` 的 `execTool` 与 output schema；`src/core/diagnostics.js` 的脱敏规则；`src/core/protocol.js` 的路径解析；`tests/support/` 的渲染/会话替身。

## 改造

1. `src/client/fileview/index.js`：`openFilePreview` 接受定位参数；每个标签记录 `line`/`col`；激活时滚动并高亮，关闭时清理。
2. `src/client/editor/index.js`：暴露或复用「滚动到行」的入口；没有现成入口时只在编辑器适配层补一个薄函数，不复制行计算逻辑。
3. 新解析模块：导出 `parseCompilerDiagnostics(text, options)`，返回 `{ diagnostics, unparsed }` 或等价形状；路径解析和归属判定可注入，便于测试。
4. `src/surface/tools.js`：`execTool` 调用解析器，把结果放入 `diagnostics`；schema 和 `render` 同步；解析失败不影响命令本身的成功/失败判断。
5. 测试：解析器用 gcc/clang、tsc、无诊断、混合输出、超长输出、相对/绝对/越界路径；文件打开用行号定位、越界夹取、Markdown 边界；工具输出 schema 投影。
6. 文档：`docs/tools.md` 的 `ssh_workspace_exec` 返回字段；`docs/ui.md` 的文件预览/编辑器；`docs/architecture.md` 的诊断与输出边界；`CHANGELOG.md`。

## 实施步骤

1. 先查宿主是否有 `file:line` 链接入口，记录结论（有则写接入点，无则写「本期不做宿主渲染」）。
2. 写解析器失败用例和打开定位用例。
3. 实现解析模块、文件定位参数和 `ssh_workspace_exec` 输出。
4. 跑 `tests/run.mjs surface client` 相关套件与 `tool-results`；用真实 gcc/tsc 输出验证路径映射。
5. 更新文档，跑 `npm run check` 并提交。

## 约束

- 不修改 DSH 宿主源码；没有宿主链接入口时不伪造可点击行为。
- 解析器不执行命令、不读文件、不发起网络请求。
- 诊断路径不得突破会话工作区、挂载根或本机直通规则；不能归属的路径只保留文本。
- 不把命令输出里的密码、令牌原样写进诊断消息；输出前走现有脱敏规则。
- 不新增运行时依赖。

## 验收标准

- 打开 `path` 并带 `line: 42` 时，文本编辑器/预览滚动到第 42 行并高亮；越界行号被夹到有效范围。
- `ssh_workspace_exec` 对 gcc/clang 和 tsc 的典型输出返回结构化诊断，路径能映射到会话工作区；无关输出不产生误报。
- 无法归属的绝对路径不会生成可打开目标，也不会越出挂载根。
- Markdown 渲染视图的边界在文档和测试中写明。
- 相关套件和 `npm run check` 全绿。

## 风险

- **宿主链接入口不确定**：如果宿主没有稳定的 `file:line` 协议，点击跳转只能停留在插件内部调用，用户可能感知不到。任务书要求先确认，不能假设。
- **误解析**：普通日志里的 `a.c:12` 可能不是诊断。解析器要保守，只接受带级别/错误码或明确行列格式的行，并限制数量。
- **路径归属**：远端 cwd、挂载根、本机直通三种路径语义不同；映射错误会把用户带到另一个文件。归属失败必须保持不可点击。

## 明确不做

- 不做完整语言服务器或后台编译监听。
- 不做错误面板的自动刷新/持久化。
- 不做跨主机路径猜测。
- 不修改宿主渲染器来强制支持链接。

## 附：关键位置（行号会漂，按函数名找）

- 打开文件：`src/client/fileview/index.js` 的 `openFilePreview`、`ensureFileTab`、`activateFileTab`。
- 行工具：`src/client/editor/index.js` 的 `lineIndexOf`、`highlightLine`、`visibleLineRange`。
- 执行输出：`src/surface/tools.js` 的 `execTool`。
- 路径与脱敏：`src/core/protocol.js`、`src/core/diagnostics.js`。
