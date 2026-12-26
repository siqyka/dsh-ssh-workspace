# FF/34 · 面板与工作区小项（候选 C9）

> 状态：已完成并随 0.4.8 发布（2026-12-26）。优先级：未定。复杂度：每项低到中。前置：无；建议逐项立项，不要一次全做。
> 来源：[FF/24 候选 C9](./24-open-items.md)。实施前行为：新建对话框总从登录目录开始；未归属主机工作区、名称自动跟随目录、主机默认目录浏览选择、主机别名标签都还没有。

## 背景

面板和工作区已经能用，但有几处小摩擦：每次新建远程工作区都从登录目录开始；主机记录不能保存常用目录；工作区名称要手打；主机不在 store（只来自 `~/.ssh/config` 或已删除）时，工作区行的归属展示不够稳；主机卡片上的别名/标签展示也不完整。

这些是独立小项，不是一个必须整体上线的大功能。任务书把它们列在一起，便于逐项评估和拆分提交。

## 目标

按项改善面板与工作区：

1. 新建远程工作区对话框优先从主机的默认目录开始；没有默认目录时保持登录目录。
2. 主机编辑器可浏览选择并保存默认目录。
3. 工作区名称在用户未手动改过时跟随所选目录名；用户改过后不再覆盖。
4. 未归属主机的 `ssh://` 工作区有稳定兜底：仍显示别名与路径，可停用/移除，不因找不到主机记录而崩溃或空白。
5. 主机卡片/工作区行正确显示别名与已有标签（不新增标签存储）。

## 关键设计决策

1. **默认目录是主机条目的可选字段 `defaultDir`。** 只接受远端绝对 POSIX 路径（`/` 开头），保存前 trim；空值删除字段。来自 `~/.ssh/config` 的主机没有可写条目，仍从登录目录开始，面板不提供编辑。
2. **新建对话框的起始目录优先级：** 主机 `defaultDir` → 登录目录。`loadDir(null)` 的现有行为保持不变；仅当主机有默认目录时，初始 `loadDir(defaultDir)`。默认目录不可读时退回登录目录并提示，不把对话框卡死。
3. **名称自动跟随只在「用户未编辑」时生效。** 记录一个 `nameTouched` 状态；路径变化且未 touched 时，用 `directoryPath` 的 basename 填名称（根目录用 host alias 或空）。用户一旦在名称框输入，`nameTouched = true`，后续路径变化不覆盖。提交前仍按现有规则要求非空名称。
4. **未归属主机是展示兜底，不是新建主机。** 工作区路径本身含 alias；`workspaceAliasOf` 能解析时用它显示，找不到 host 记录不隐藏行、不抛错。停用/移除走现有路径，不尝试自动建 host 记录。
5. **标签沿用现有字段。** 主机 `tags` 已经存在；本条只保证主机卡片/工作区行显示别名与标签，不新增标签 schema、不做标签管理页。
6. **逐项可独立验收。** 每项有独立测试和提交边界；不要求五项同时上线。优先级建议：默认目录 > 名称跟随 > 未归属兜底 > 标签展示。

## 复用

`src/client/add-workspace/index.js` 的 `AddWorkspaceFlow`、远程目录对话框、`loadDir`、`directoryPath`；`src/client/dialogs/index.js` 的 `HostEditor`、`DirectoryBrowser`；`src/hosts/store.js` 的 `buildEntry`、`mergeEntry`、`validateHostEntry`；`src/routes/hosts.js` 的保存路由；`src/client/panel/panel.js` 的工作区行与 `workspaceAliasOf`；`src/client/locale/index.js`。

## 改造

1. 主机模型：`defaultDir` 加入 store、路由 payload、`HostEditor` 字段；`DirectoryBrowser` 复用为「选择默认目录」入口，保存时校验绝对路径。
2. `AddWorkspaceFlow`：初始目录读 host `defaultDir`；失败回退登录目录并提示。名称框增加 touched 逻辑；路径变化时自动填 basename。
3. 工作区列表：对 `ssh://` 但 host 记录缺失的行使用 alias 兜底显示；停用/移除按钮保持可用；不把缺失 host 当成「没有工作区」。
4. 主机卡片/工作区行：显示 alias 与现有 tags；标签过长时截断，完整值放 tooltip。
5. 文案：`src/client/locale/index.js` 中英文增加默认目录、浏览、自动名称、默认目录不可读等 key。
6. 文档：`docs/ui.md` 新建工作区/主机编辑/工作区列表；`docs/hosts.md` 的 `defaultDir`；`CHANGELOG.md`。

## 实施步骤

1. 先做 store/route 的 `defaultDir` 校验用例，再做 `HostEditor` 浏览与保存用例。
2. 做 `AddWorkspaceFlow` 起始目录与名称跟随用例（包括用户已改名称、根目录、默认目录不可读）。
3. 做未归属主机工作区行渲染/操作用例。
4. 做标签展示用例；逐项实现并跑相关套件。
5. 用真实主机验证默认目录打开、名称跟随、缺失 host 的旧工作区仍可停用。
6. 更新文档，跑 `npm run check`，按项提交。

## 约束

- 不新增标签存储；不改 `~/.ssh/config`；不为缺失主机自动建记录。
- `defaultDir` 只接受远端绝对路径；不把本机路径写进主机条目。
- 名称自动跟随不能覆盖用户已经输入的名称；提交前仍要做非空校验。
- 未归属主机兜底不得绕过挂载/停用/写入围栏；它只是显示与操作入口的兜底。
- 不改变本地工作区的行为。

## 验收标准

- 主机保存 `defaultDir` 后，新建远程工作区默认打开该目录；目录不可读时回退登录目录并提示。
- 用户未改名称时，选择不同目录会自动更新名称；用户改过后不再自动覆盖。
- 主机记录缺失但工作区路径含 alias 时，工作区行仍显示 alias/path，可停用/移除。
- 主机卡片显示 alias 与已有 tags，长标签不撑破布局。
- 各子项相关套件和 `npm run check` 全绿。

## 风险

- **默认目录权限**：保存时存在不代表之后可读；初始加载失败必须回退，不能让对话框停在 loading。
- **名称跟随竞态**：异步目录加载可能晚于用户输入；touched 标志要在用户输入时同步设置。
- **未归属主机**：alias 可能来自旧配置，不能凭 alias 自动连主机；兜底只做展示和现有操作。

## 明确不做

- 不做最近目录历史（C2 已判定不做）。
- 不做主机自动发现/自动创建。
- 不做标签管理页、标签筛选新语义。
- 不做本地工作区新建流程的改造。

## 附：关键位置（行号会漂，按函数名找）

- 新建流程：`src/client/add-workspace/index.js` 的 `AddWorkspaceFlow`、远程目录对话框、`loadDir`。
- 主机编辑与浏览：`src/client/dialogs/index.js` 的 `HostEditor`、`DirectoryBrowser`。
- 存储与路由：`src/hosts/store.js` 的 `buildEntry`、`mergeEntry`；`src/routes/hosts.js`。
- 工作区列表：`src/client/panel/panel.js` 的 `workspaceAliasOf` 与工作区行。

## 实施结果（2026-12-25）

- `defaultDir`：`buildEntry`/`mergeEntry` 支持可选 `defaultDir`（trim；空串删除键；非空须 `/` 开头且不含控制字符，否则 `STORE_INVALID`→路由 400）；`POST /hosts/save` 仅在请求携带该字段时透传（不带则保留旧值，`''` 清除）；`GET /hosts` 存储行回传 `defaultDir`。来自 `~/.ssh/config` 的主机无此字段、面板不给编辑。
- 主机编辑器新增「默认目录」输入与「浏览…」；`DirectoryBrowser` 新增向后兼容 props `mode='pick'|'mount'`（默认 `mount`）、`initialPath`、`onPick`：pick 模式按钮为「选择此目录」，只回调 `onPick` 不发出挂载或任何请求，Escape 先关浏览框再关编辑器，未填别名时禁用浏览。
- 新建远程工作区：`loadDir` 返回 `'ok'|'failed'|'stale'`；有合法 `defaultDir` 时先列它，失败只回退一次登录目录并显示 `remote.defaultDirFallback`；名称在用户未手改（`nameTouched`）前跟随所选路径 basename（根 `/` 回退别名），手改后切换目录或主机均不覆盖；`nameTouched` 仅对话框重挂载时重置。
- 未归属主机工作区沿用缺失主机标记，`workspaceTitleOf` 在无已存标题时回退路径中的别名；主机卡片别名与标签加 `title` 完整值提示。
- 验证：`host-card` 84、`host-listing` 61、`directory-flow-compat` 25、`routes` 436、`edit-workspace-flow` 127 全绿，`lint` 与 `client-map` / `--check-deps` 通过；未在真实浏览器实点。
