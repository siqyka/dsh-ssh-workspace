# FX/02 · 客户端显式依赖声明 + 按领域继续拆 chunk（P3 + P4）

> 状态：**已完成**（2026-11-28，见文末「实施记录」）。优先级 P2（中期，但须在 FF/17 之前）。复杂度：中高（约 1 周）。前置：无。

## 问题

**P3 — 手写的类模块系统。** `lib/client/client.js` 是无构建的手写主包，12 个 chunk 经 `require.async` 懒加载，借名字走 `require('<插件 id>')` 接缝。`republishBootNames()` 的注释记录了三次真实事故，形态完全一样：

> 某 chunk 在**自己的 factory 执行期间**就 destructure 了主包 `exports` 上的名字；主包在模块求值时先用 `Object.assign(exports, …)` 发布了占位符；chunk 加载时拿到的是占位符的**拷贝**，之后主包再赋值真值，chunk 永远看不到——**静默 no-op，没有任何报错**。

为了压住它，现在的做法是：加载顺序分三批（kernel → 图标 → 其余），并在 `loadBootChunks()` 末尾手工重发布一串名字。这条链每一环都靠人记：新加一个 chunk、新借一个名字，都要同步改顺序表和重发布表，漏一处就是静默失效。

**P4 — 巨石与边界。** 拆分后主包仍 5471 行；`client.editor.js` 3112 行、`client.panel.js` 2609 行。chunk 的切分依据是「从声明出发遍历引用，碰到模块级 `let` 就留下」（见 `docs/architecture.md`「总体结构」），这是**技术边界**而非领域边界，所以面板、编辑器、传输队列各自仍是大块。渲染层没有单测，`CONTRIBUTING.md` 要求改 `client.js` 后必须在浏览器里手点。

## 目标

1. **显式依赖声明**：每个 chunk 在文件头声明 `borrows: ['API', 'fetchJson', 'TREE_ROW_SELECTOR']` 与 `provides: [...]`；主包在 `loadBootChunks()` 时按声明**校验**：借的名字必须已经发布为非占位符，否则 `console.error` 一次并在面板诊断里记一条（可见，而非静默）。
2. **删掉 `republishBootNames()` 的手工清单**：改为「按 `provides` 声明自动重发布」。名字清单只剩一处真相（chunk 自己的声明）。
3. **一个最小测试**：`tests/client-chunk-smoke.mjs` 增加对声明的静态检查——每个 chunk 的 `borrows` 必须能在某个启动期 chunk 或主包的 `provides` 里找到，且加载顺序拓扑可解；不可解 → 红。
4. **按领域再拆一刀**（只做一件，不贪多）：把 `client.panel.js` 里的「审计 tab」与「端口转发区」各自拆成按需 chunk，验证新机制在**真实新增 chunk** 时不需要手工维护顺序表。

不在本轮：引入打包器、TypeScript、把所有 chunk 重写——[FF/README.md](../FF/README.md)「判定不做」已有结论，本轮不翻案。

## 复用

- `window.__ModuleLoader__.load({ id, chunk, factory })` 约定与 `require.async`（宿主事实见 [FF/README.md](../FF/README.md)「客户端 chunk 的宿主事实」）。
- `scripts/client-map.mjs` 的 `clientParts()`——它已经是「有哪些 chunk」的唯一真相，声明校验挂在它上面。
- `tests/client-chunk-smoke.mjs`（已有 chunk 形状断言）。

## 改造点

1. 每个 `lib/client/client.*.js` 文件头加一段可被正则抽取的声明（不引入构建，所以用注释 + 一个导出常量双写，静态检查读注释，运行时读常量）：
   ```js
   /** @chunk client.panel
    * borrows: API, fetchJson, orderedTransferQueueItems
    * provides: mountPanel, refreshPanel
    */
   export const CHUNK = { name: 'client.panel', borrows: [...], provides: [...] }
   ```
2. `client.js` 的 `loadBootChunks()`：改为「按 `borrows` 求拓扑序 → 逐批加载 → 每批后按 `provides` 重发布」，删除手写的三批顺序与 `republishBootNames()` 列表；`Object.defineProperty` 把占位符改成 getter 也可以，但只能作为兜底，不能替代声明。
3. 借名字失败时：`console.error('[ssh-workspace] chunk client.x borrowed API before it was provided')`，并 `fetchJson(API.status)` 之外的通道——面板诊断环是宿主半边的，客户端暂时只做 console + 一个 `data-sshwsp-chunk-error` 属性供手测发现。
4. `scripts/client-map.mjs`：增加 `--check-deps`，拓扑不可解或有未声明借用 → 退出 1，并入 `npm run check:client-map`。
5. 拆审计 tab 与转发区各成一个 chunk，用新机制加载，确认零手工顺序表。
6. 文档：`docs/architecture.md`「总体结构」把「分三批」那段改写成「按声明拓扑排序」；`CONTRIBUTING.md`「代码约定」加一句「新 chunk 必须写 borrows/provides」。

## 约束

- 仍然**不引入构建步骤**；声明用注释 + 常量，静态检查用正则，与 `scripts/lint.mjs` 同一路数。
- 不能改变现有 chunk 的**懒加载边界**（哪些是启动期、哪些按需）——这一轮只改「怎么知道顺序」，不改「哪些该拆」之外的事。
- 遮蔽组件（`ForgeTabWithHistory`）、`apply()` 期安装在 `document` 上的桥不能进 chunk（宿主事实，已踩过）。
- 命名 `client.<name>.js` 与 `CLIENT_CHUNK` 正则约束不变。

## 验收

- `node scripts/client-map.mjs --check-deps` 对当前 12 个 chunk 全部通过。
- 人为把 `client.marks.js` 的 `borrows` 里加一个不存在的名字 → `check:client-map` 红，且错误文案指出 chunk 与名字。
- 把 `client.kernel.js` 从启动期顺序里挪到后面（模拟顺序错）→ 新套件红；恢复后绿。
- 拆出的两个新 chunk 在浏览器里实际点一遍（审计 tab、转发区），无 console 报错。
- `npm run check` 全绿；`client.js` 行数下降并记录在 CHANGELOG（与 0.4.0 的「12,604 → 4,343」同一口径）。

## 风险

- 拓扑排序可能暴露**已经存在的循环借用**（A 借 B、B 借 A）。那就先解循环（把共享的名字下沉到 kernel），不要用「把它当启动期」绕过。
- 注释与常量双写会漂——静态检查以常量为准，注释只给人读；若 lint 发现两者不一致直接红。

## 实施记录

**落点**

- `lib/client/client.chunks.js`（新，页面最先 fetch 的 chunk）：`CHUNKS` 表 + `bootLevels()`（Kahn 分层；未知依赖抛 `chunk manifest: X declares an unknown dependency Y`，环抛 `… the boot order has a cycle between …`）+ `unmetBorrows()`（借名仍为 `undefined` 时返回名字）。表里 7 项 `boot: true`（kernel / icons / locale / styles / queue / selection / marks），唯一的边是 `client.marks.js → after: ['client.kernel.js', 'client.icons.js']`，因为它在调用时读 `API`、`fetchJson`、`TREE_ROW_SELECTOR`、`rowReferenceKind`、`REMOTE_MARK_VIEWBOX`。
- 每个手写 chunk 插入声明块：`/** @chunk client.X.js */` + `const CHUNK = Object.freeze({ name, borrows })` + `Object.defineProperty(exports, 'CHUNK', { value: CHUNK })`（不可枚举，整块发布时不会跟着出去）。`client.editor-engine.js` 是构建产物，不声明。
- `lib/client/client.js`：`loadBootChunks()` 改为读 manifest → 按 `bootLevels()` 的批次 `Promise.all` → 每批 `level.forEach` 里 `Object.assign(module.exports, modules[index])`，批次前先跑 `unmetBorrows()` 并调 `noteChunkBorrow()`（`console.error` + `data-sshwsp-chunk-error` 属性，不抛错）。`republishBootNames()` 整个删除；原先只靠它存在的五个字形（`FileIcon` / `GitHubIcon` / `ExternalLinkIcon` / `PauseIcon` / `PlayIcon`）补进 `Object.assign(exports, …)`。
- `scripts/client-deps.mjs`（新）+ `scripts/client-map.mjs --check-deps`：`readManifest()` 用 `node:vm` 加一个假 `window.__ModuleLoader__` 执行清单 chunk，取回真实函数；然后校验 `@chunk` 标记=文件名、`CHUNK.name`=文件名、声明的 `borrows` 与源码真实读名**双向**相等、每个 borrow 有提供者、provides 不重复、启动项是真实文件且 `boot: true`、manifest 与常量按集合相等、借名的提供者所在批次严格更早、fetcher 表与启动集一致且 loader 指向正确的 chunk。`check:client-map` 变成两条命令（map + `--check-deps`），进了 `npm run check`。
- `tests/client-deps-smoke.mjs`（新，194 项，不需要宿主，所以**每台机器上真的会跑**）：八组断言见 `docs/development.md` 的套件行。原先在 `client-chunk-smoke` 里的静态借用检查迁到这里；宿主侧那个套件的 `[6]` 重写成「按声明取回、按批发布」的真跑断言（manifest 第一个 fetch、fetch 集合 = `['client.chunks.js', ...boot]`、`CloseIcon({})` 是真 svg、marks 的 factory 时刻已能读到真 viewBox/API/TREE_ROW_SELECTOR）。
- 拆分：`lib/client/client.forwards.js`（248 行，端口转发区：新建表单 + 每一行已存映射，含 `forwardUrlOf`）与 `lib/client/client.panel-audit.js`（300 行，审计 tab：保留条数、工作区筛选、表格、事件环，含 `formatAuditTime` 与 `AUDIT_LIST_CAP`），都由面板用 `React.lazy` + `Suspense` 在对应界面第一次渲染时取回。两个 chunk 只负责画：草稿、busy 标志、toast、路由调用留在面板（要用 `/status` 轮询与同一通知通道）；`CappedList` 以 prop 传入，因为宿主/挂载/转发三处共用一个实现，而 chunk 不能调另一个可能还没取回的 chunk。`client.panel.js` 3,093 → 2,685 行。

**与文档不同的地方**

- **懒加载 chunk 也进了 manifest**（`boot: false`，`after` 必须为空）。文档说懒加载「不需要 manifest 项」，但那样它们的 `borrows` 就没有被 `--check-deps` 检查——两个新 chunk 恰好是这轮要证明「新 chunk 不用手工维护顺序表」的对象，让它们落在检查之外等于只证明了一半。现在 `bootLevels()` 跳过它们、`--check-deps` 要求它们必须真的被某个 `require.async('./client.X.js')` 取回（否则是一个永远到不了的界面）。
- **`client.js` 行数没有下降**（4,911 → 4,950，+39）。声明式加载器 + 「借名未到」诊断要占地方，而拆出去的两个区域本来就在面板 chunk 里，不在主包。按「同一口径」记录：`client.panel.js` **−408 行**，两个新 chunk 共 548 行且都按需；主包 +39 行。不把它四舍五入成一个「下降」。
- **数字不是 12 个 chunk**：手写 chunk 现在 18 个（1 份清单 + 7 个启动期 + 1 个 `apply` 期 + 9 个按需），另有构建产物 `client.editor-engine.js`。`--check-deps` 对全部 18 个通过。

**反向验证**

- 给 `client.marks.js` 的 `borrows` 加 `'NOT_A_REAL_NAME'` → `--check-deps` 红，三行分别点名：`client.marks.js: declares a borrow of NOT_A_REAL_NAME, which no seam or call-time read uses`、`… which neither the bundle exports nor any chunk provides`、`client.chunks.js: client.marks.js declares borrows […] the chunk says […] `。恢复后绿。
- 给 `client.kernel.js` 加 `after: ['client.marks.js']`（模拟「把 kernel 挪到后面」）→ `chunk manifest: the boot order has a cycle between client.kernel.js, client.marks.js`。恢复后绿。
- `[9]`（两个界面真的调一遍）的来历是一次真实失误：拆分第一版把 `forwardUrlOf` 留在了面板里、调用却跟着转发行进了新区块，`node tests/client-deps-smoke.mjs` 立刻红 3 项（`forwardUrlOf is not defined`）。把区块里那段定义删掉可复现：其余断言全绿，只有 `[9]` 说得出来——静态的借名声明看不到「用了一个既没定义也没借的名字」。

**未验证**

- 浏览器实点（审计 tab、转发区）**没有做**：本机没有可加载该插件的 DSH 客户端页面。能证明的是静态层（声明、加载顺序、两个 chunk 的 `CHUNK` 与借用）与宿主侧的真跑断言（真 loader 下按批取回并发布）；渲染与手势仍需按 `CONTRIBUTING` 的「改完之后」在浏览器里过一遍。
- `client-chunk-smoke` 在本机因缺 `DSH_CORE_ROOT` 整体 SKIP，所以它的 `[6]` 改写没有在本机执行过；同一批事实在不需宿主的 `client-deps-smoke` 里有静态覆盖。
