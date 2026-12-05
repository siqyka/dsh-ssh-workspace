# FX/07 · 输出窗口、下载取消与客户端状态可靠性

> 状态：待实施。优先级 **P1**。复杂度：中（约 2–3 天）。前置：FX/02、FF/15（均已实施）。对应审查问题：P28–P31。
> 目标是让「取消、重试、轮询、关闭对话框」不会读错偏移、破坏文件或操作到旧任务。

## 背景

shell 输出窗口按字符截断，却对外使用字节偏移；subprocess 已有正确的字节窗口实现。客户端下载没有把 AbortSignal 传到底层流，`createWritable()` 会先截断旧文件。行操作、toast 和队列中还存在全局节点/旧异步任务污染新状态的问题。Markdown 递归解析在主线程运行，深层输入可栈溢出。

## 问题清单

### P28 · shell 输出窗口按字符截断，但偏移按字节解释

- 位置：`lib/patch/patch-shell.js:94–119`（`makeWindow`）、`:376–385`（offset 维护）。
- 类型：Bug。
- 描述：窗口用 `text.length` 和 `slice()` 按 UTF-16 字符截断，`readFrom(fromByte)` 也按字符下标切片；多字节字符与截断后偏移不一致。
- 触发条件：输出包含中文/emoji，或输出超过窗口上限后继续增量读取。
- 影响：调用方重复收到旧内容、跳过内容，或 `nextOffset` 与实际字节位置不符。
- 修复建议：复用 `patch-subprocess.js` 的 `StreamTail` 字节窗口模型，统一 `total`、`windowStart`、`nextOffset` 与 `lossy` 语义；截断后旧 offset 必须返回明确的丢失标记。

### P29 · 下载缺少端到端取消，且 `createWritable()` 会提前截断旧文件

- 位置：`lib/client/client.kernel.js:1353–1378`（`readResponseBlob`）、`:1615–1651`（`streamIntoHandle`）、`lib/client/client.js:1768–1783`（下载调用）。
- 类型：Bug / 资源管理。
- 描述：fetch 未传 AbortSignal，流读取在 await 后才检查取消；`createWritable()` 默认立即替换目标，后续 abort 不恢复旧内容。
- 触发条件：用户取消下载、队列暂停、组件卸载，或网络停滞。
- 影响：取消无法及时中断；已有文件可能在下载失败前就被截断。
- 修复建议：建立贯穿 fetch → reader → writable 的 AbortController；先在临时位置完整下载，再提交到用户选择的目标。File System Access API 无原子替换时使用 OPFS/临时文件 staging，并明确最终提交阶段仍受平台能力限制。

### P30 · 行操作、toast、队列进度和面板错误处理会污染新状态

- 位置：`lib/client/client.js:2044–2153`（行操作对话框）、`:1055–1123`（toast）；`lib/client/client.queue.js:498–517`（`resume`）；`lib/client/client.panel.js:656–674`（`refresh`）、`:1269–1281`（删除转发）、`:1511–1519`（取消转发）。
- 类型：Bug / 可维护性。
- 描述：行操作使用全局 `rowActionNode`，旧异步任务完成后仍关闭当前对话框并清 busy；toast 节点被移除后 transferNotice 仍持有断开节点；队列 resume 未重置 `bytesDone`；面板多处 catch 静默，首次刷新失败显示成「没有主机」。
- 触发条件：快速切换行、并发传输、关闭旧 toast、刷新失败或转发操作返回 `{ok:false}`。
- 影响：旧任务操作新 UI、进度跳变、错误被伪装成空状态。
- 修复建议：每次行操作使用局部 controller/token；toast 由 id 化状态驱动；resume 从服务端/文件实际 offset 重建进度；面板错误进入非阻塞提示并保留上次数据，明确标注刷新失败。

### P31 · Markdown 递归解析无深度限制且阻塞主线程

- 位置：`lib/client/client.markdown.js:187–196`（blockquote 递归）、`:720–722`（`React.useMemo(() => parseMarkdown(text))`）。
- 类型：Bug / 性能。
- 描述：blockquote 内容递归调用 `parseBlocks`，没有深度上限；解析在渲染线程同步执行。
- 触发条件：打开含深层嵌套 blockquote 或超大文本的文件。
- 影响：主线程卡死或栈溢出，界面失去响应。
- 修复建议：增加输入长度与嵌套深度上限，超限降级为纯文本；中期把解析移到 worker（见 FF/22）。短期至少让出主线程并显示明确截断提示。

## 复用

- `lib/patch/patch-subprocess.js`：`StreamTail` 的字节偏移与缓存实现。
- `lib/client/client.kernel.js`：现有流读取、取消检查和纯函数测试入口。
- `lib/client/client.queue.js`：队列状态机与持久化结构。
- `lib/client/client.chunks.js`：新 worker/工具 chunk 必须遵守 FX/02 的声明规范。

## 改造

1. 用 `StreamTail` 或等价字节窗口替换 shell 的字符窗口，保持对外 API 不变。
2. 下载调用方创建并持有 AbortController，一路传到 fetch、reader、writable；卸载/取消时统一 abort。
3. 下载先写 staging，成功后再提交；取消发生在提交前不得改动旧文件。
4. 行操作引入局部 token/controller；toast 改为按 id 渲染；队列 resume 重算 offset。
5. 面板刷新与转发操作统一错误出口，区分「空数据」与「加载失败」。
6. Markdown 增加深度/长度上限与降级渲染。

## 实施步骤

1. shell 窗口单测：ASCII、中文、emoji、跨窗口字符、多次 `readFrom`、lossy 恢复。
2. 下载测试：下载中取消、网络停滞、提交前取消、提交失败、旧文件保留。
3. UI 测试：快速打开第二行时完成第一行操作，旧结果不得关闭新对话框；旧 toast 消失不影响新 toast。
4. 队列测试：从头恢复与中途恢复的 `bytesDone` 与实际 offset 一致。
5. Markdown 测试：深层 blockquote、超长文本、超限降级。
6. 反向验证：把字节窗口改回字符切片、移除 AbortSignal、resume 不重置进度、移除 Markdown 深度限制，套件分别必须红。

## 约束

- 不承诺 File System Access API 提供原子替换；文档必须说明 staging 与最终提交的边界。
- 取消不能把「未完成」显示成「成功」。
- 不使用全局 DOM 节点作为异步任务身份。
- Markdown 超限降级不能静默丢内容，需在 UI 标注。

## 验收标准

- 多字节输出与截断后的增量读取字节偏移正确，无重复/跳过。
- 下载取消能及时停止网络流；提交前取消不改旧文件。
- 旧行操作、旧 toast、旧队列任务不会改变新任务状态。
- 面板首次刷新失败显示错误而非「没有主机」，转发失败有可见反馈。
- 深层/超长 Markdown 不栈溢出、不长时间阻塞主线程。
- `npm run check` 全绿；更新 `docs/ui.md` 的取消/错误语义与 `CHANGELOG.md`。

## 风险

- 不同浏览器对 File System Access API、OPFS 配额和取消行为支持不同；必须做浏览器实测，不能只靠 mock。
- worker 化 Markdown 会增加 chunk 与生命周期复杂度，本轮先做上限与降级，worker 留到 FF/22。
