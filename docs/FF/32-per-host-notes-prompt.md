# FF/32 · 每主机备注（候选 C7）

> 状态：候选任务书（2026-12-25 写成，未排期；是否立项由用户拍板）。优先级：未定。复杂度：低到中。前置：无。
> 来源：[FF/24 候选 C7](./24-open-items.md)。对应现行为：主机只有 `description`/`tags`，没有按主机的经验备注。

## 背景

主机存储已经有 `description` 和 `tags`，面板也能编辑；但用户想记的是「这台机器上项目在哪、构建有什么坑、哪些目录不能碰」这类经验。这些内容不适合塞进标签，也不该跨机器同步。

插件已经有会话系统提示词注入（`systemPrompt.section`）和脱敏规则，可以只在「当前会话的 cwd 属于该主机已挂载工作区」时注入一份本机备注。

## 目标

为本机每台主机保存一份 Markdown 备注，面板可编辑，默认关闭注入；开启后只在 cwd 属于该主机已挂载工作区的会话里注入。保存前拦住疑似密钥形状，不做跨机同步。

## 关键设计决策

1. **默认关闭用用户偏好控制。** 在现有 `preferences` 中增加 `hostNotes` 布尔值，默认 `false`；面板「设置」tab 增加开关，`/status` 下发，`POST /preferences` 校验。关闭时不注入、不显示备注编辑入口；用户开启后才可用。
2. **备注存在主机 store 的独立段。** 新增 `hostNotes` 映射：`alias -> { text, updatedAt }`。写操作走 `#withDocumentLock`，与主机/转发/偏好同一份原子写；空文本删除条目。单条长度上限 8 KiB，超出拒绝，不截断后假装保存成功。
3. **保存前拦密钥形状。** 复用 `src/core/diagnostics.js` 的脱敏规则：把现有「会脱敏」的正则抽成可导出的 `containsSecretShape(text)`（或等价函数），保存路由检测到疑似密码/私钥/令牌形状时返回 400，不写入 store。正常路径、URL、代码片段不应被误判；测试要覆盖。
4. **注入按会话归属，不按「最近用过的主机」。** 在 `systemPrompt.section` 回调里解析当前会话 cwd；只有 cwd 是 `ssh://`、alias 有备注、且 cwd 落在该 alias 当前已挂载的根内时才注入。切换主机、未挂载、本机会话都不注入。
5. **备注是用户写给模型的参考，不是命令。** 注入文本带固定标题和 alias，说明这是用户维护的主机备注；长度已经受限。不要把它伪装成系统指令，也不要注入其他主机备注。
6. **不跨机同步。** 备注只在本机 `$DSH_HOME` 的 store 中；不进入主机记录导出、不发给远端、不写 `~/.ssh/config`。

## 复用

`src/hosts/store.js` 的 `#withDocumentLock`、偏好读写、`preferences`；`src/index.js` 的 `systemPrompt.section` 与 `inSshWorkspace`；`src/core/diagnostics.js` 的 `maskText`/`redactCommand`；`src/core/protocol.js` 的 `parseRemotePath`；`src/routes/hosts.js` 的主机路由；`src/client/dialogs/index.js` 的主机卡片/编辑器；`src/client/panel/panel.js` 的偏好保存。

## 改造

1. `src/hosts/store.js`：增加 `hostNotes` 段的读写方法（读取单条、设置、删除）；偏好增加 `hostNotes` 默认值；所有写操作在锁内完成。
2. `src/core/diagnostics.js`：导出密钥形状检测函数，复用现有正则；保持 `maskText`/`redactCommand` 行为不变。
3. 路由：新增或扩展主机路由，提供读取/保存备注；保存前校验 alias 存在、长度和密钥形状。`/status` 下发 `preferences.hostNotes`；`POST /preferences` 接受该布尔值。
4. `src/index.js`：`systemPrompt.section` 增加主机备注注入，按会话 cwd 与已挂载根匹配；关闭偏好时不注册或返回空字符串。
5. 面板：设置 tab 增加开关；主机卡片增加「备注」入口，打开编辑对话框（Markdown 文本域），保存/清空后刷新；中英文文案。
6. 文档：`README.md` 配置/偏好表、`docs/hosts.md`、`docs/ui.md`、`docs/architecture.md` 的系统提示词段、`CHANGELOG.md`。

## 实施步骤

1. 先写 store 用例：设置/读取/删除、锁内并发写不丢、长度上限、空文本删除、密钥形状拒绝。
2. 写注入用例：开启且 cwd 匹配已挂载根时注入；关闭、未挂载、其他主机、本机会话都不注入；备注不串主机。
3. 写路由与面板渲染用例；实现 store、路由、注入和 UI。
4. 用真实主机验证：切换两个主机会话，只看到各自备注；关闭开关后不再注入。
5. 更新文档，跑相关套件与 `npm run check`，提交。

## 约束

- 默认关闭；不开启时不在提示词里出现任何备注。
- 备注不写远端、不写 `~/.ssh/config`、不进入主机凭据。
- 不注入其他主机或未挂载主机的备注。
- 保存前拦密钥形状；检测失败不能静默写入。
- 不新增运行时依赖，不改 DSH 宿主源码。

## 验收标准

- 开启偏好后，主机面板可以保存/清空备注；刷新页面后备注仍在。
- cwd 属于该主机已挂载工作区的会话能看到备注；其他会话看不到。
- 包含 `password=...`、私钥块或常见令牌形状的备注被拒绝，错误说明原因。
- 关闭偏好后，提示词里不再出现备注，面板编辑入口隐藏。
- 相关套件和 `npm run check` 全绿。

## 风险

- **误判密钥形状**：过宽的正则会把普通代码或 URL 参数当密钥。用现有脱敏规则并加误报用例；宁可提示用户改写，也不要静默保存。
- **注入边界**：会话 cwd 可能在挂载根的子目录，也可能已切到其他主机；必须每次按当前会话重新计算，不能缓存「上次的主机」。
- **提示词污染**：备注是用户内容，可能包含对模型的指令。标题和边界要清楚；不要把它拼进系统安全指令段。

## 明确不做

- 不做跨机同步、云端备注、团队共享。
- 不做备注版本历史或自动生成。
- 不做按会话的临时备注（只做按主机一份）。
- 不把备注发给远端命令或模型工具之外的出口。

## 附：关键位置（行号会漂，按函数名找）

- 存储：`src/hosts/store.js` 的 `preferences`、`#withDocumentLock`。
- 提示词：`src/index.js` 的 `systemPrompt.section`、`inSshWorkspace`。
- 脱敏：`src/core/diagnostics.js` 的 `maskText`、`redactCommand`。
- 路由与面板：`src/routes/hosts.js`、`src/client/dialogs/index.js`、`src/client/panel/panel.js`。
