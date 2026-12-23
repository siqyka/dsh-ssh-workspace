# FX/12 · 全量源码迁移到 `src/`、统一构建产出 `lib/`

> 状态：待实施（2026-12-23 立项）。优先级 **P2**（工程结构与可维护性，零行为改动）。前置：FX/10（已完成——客户端 esbuild 管线与初步领域拆分在位，见 [FX/10 实施记录](./implemented-notes.md#fx10-客户端构建链路正规化2026-12-23)）。与 FX/11 的关系见「行数上限」一节：2000 行上限取代 FX/11 原定的 800/1000，两个超标文件的拆分并入本迁移。

## 一句话定位

把目前散在 `lib/`、`client-src/`、`editor-engine/` 的 **133 个手写源码文件**全部收进 `src/`，用统一构建脚本产出 `lib/`，使 `lib/` 成为 100% 生成产物、发布包不变、宿主零感知。

## 背景

FX/10 之后形成了「一半手写、一半构建」的混合布局：

| 位置 | 性质 | 文件数 | 说明 |
|---|---|---:|---|
| `lib/` 根 + 10 个后端子目录 | 手写 ESM | 74 | `lib/index.js` 与 `core/ engine/ hosts/ fs/ routes/ transfer/ forward/ patch/ surface/ report/` |
| `lib/client/client.chunks.js`、`client.markdown-worker.js` | 手写浏览器脚本 | 2 | 宿主 `window.__ModuleLoader__.load` 契约，未迁移进 `client-src/` |
| `client-src/` | 手写 ESM | 56 | 18 个 part 的浏览器端源码 |
| `editor-engine/engine.js` | 手写 ESM | 1 | CodeMirror 6 编辑器引擎源码 |
| `lib/client/client*.js` | **生成产物** | 19 | 18 个 part + `client.editor-engine.js`，`scripts/build-client.mjs` / `build-editor-engine.mjs` 产出 |

问题有三条：手写源分散在三个顶层目录，新人要先辨认「哪个文件是源、哪个是产物」；`lib/` 里手写与生成混放，改错文件不会被 `check:client` 拦住；测试、lint、文档数字、反向验证共 256 行脚本 + 94 个测试文件 + 20 个 md 直接引用 `lib/`，无法区分「源码位置」与「运行产物」。

## 目标与硬约束

1. **唯一手写源 = `src/`**：`src/` 之外不再有任何手写运行时代码；`scripts/`、`tests/`、`docs/` 不是运行时源码，留在原位。
2. **`lib/` = 纯生成产物**：仍**提交入库**（DSH 按源码检出/插件安装直接加载，无安装期构建）；`package.json` 的 `files`、`main`、`exports` 与宿主加载形状 `window.__ModuleLoader__.load(...)`、`require.async('./client.<name>.js')` 全部不变。
3. **行数上限 2000 行**，只对手写源码生效，`lib/` 生成产物不计入（2026-12-23 用户决定，取代 FX/11 原定 ≤800 / 硬上限 1000）。
4. **文件名语义化**：切分出的文件不加 `01-` / `02-` 数字前缀；客户端 part 的源码拼接顺序改由显式清单声明并双向校验（见「顺序机制」）。
5. **零行为改动**：`npm run check` 全绿、`npm pack --dry-run` 文件集合等价、运行时行为等价。

## `src/` 目标结构

```text
src/
├─ index.js                       原 lib/index.js（宿主插件入口）
├─ core/ engine/ hosts/ fs/ routes/ transfer/
├─ forward/ patch/ surface/ report/          原 lib/ 同名子目录，共 73 个后端模块
├─ client/
│  ├─ chunks.js                   原 lib/client/client.chunks.js（手写 boot 清单）
│  ├─ markdown-worker.js          原 lib/client/client.markdown-worker.js（手写 worker）
│  └─ entry/ kernel/ panel/ editor/ styles/ …  原 client-src/ 的 18 个 part
└─ editor-engine/engine.js        原 editor-engine/engine.js
```

后端 `src/<路径>` 与 `lib/<路径>` 同构；浏览器端 `src/client/<part>/` 经 esbuild 落成 `lib/client/client*.js`。

## 构建链路

新增 `scripts/build-lib.mjs` 作为总控，`npm run build` 一次产出全量 `lib/`；`--check` 内存重建并与已提交产物逐字节比对（沿用 FX/10 的 `check:client` 模式）。

| 分支 | 输入 | 输出 | 做法 |
|---|---|---|---|
| host | `src/*.js`、`src/{core,engine,…}/**` | `lib/` 同构路径 | 逐文件 esbuild `transform`（`bundle:false`、`format:'esm'`、`platform:'node'`、`target:'node20'`、`charset:'utf8'`、不 minify、不加 banner），相对 import 与 `import.meta.url` 原样保留 |
| client | `src/client/<part>/index.js` | `lib/client/client.js`、`client.<part>.js` | 复用 `scripts/build-client.mjs`，输入根从 `client-src/` 改为 `src/client/`；CJS + `__ModuleLoader__` 包装不变；开启 `minify: true, charset: 'utf8', keepNames: true`；`styles` part 的 CSS 模板串另用 esbuild `loader:'css', minify:true` 预处理后再嵌入 |
| client-raw | `src/client/chunks.js`、`src/client/markdown-worker.js` | `lib/client/client.chunks.js`、`client.markdown-worker.js` | 浏览器脚本形态，用 esbuild `transform` 原地 minify（`charset:'utf8'`）+ 字节校验，不改加载契约 |
| editor | `src/editor-engine/engine.js` | `lib/client/client.editor-engine.js` | 复用 `scripts/build-editor-engine.mjs`，输出路径不变；产物已是 minify IIFE，跳过重复压缩 |

**后端为什么逐文件构建而不整包 bundle**：`lib/core/peers.js` 的 `createRequire(import.meta.url)` 与 `dirname(fileURLToPath(import.meta.url))` 决定了 peer `node_modules` 的查找根目录；整包 bundle 会改变 `import.meta.url` 语义、破坏宿主 peer 解析，也让 `lib/` 不可读、行号失效。逐文件 transform 保证 `src/` 与 `lib/` 行号一一对应，文档与报错定位不漂移。

构建前清空 `lib/` 再生成，避免陈旧文件残留；`--check` 同时检查「多余产物」与「内容不一致」。

## 顺序机制：`@source-order` 清单

客户端 part 的测试基建按「`index.js` 优先、其余按文件名字典序」拼接整 part 源码（`scripts/client-src.mjs` 的 `listModuleFiles` / `readSourceDir`），约 118 处套件用字符串 marker 在拼接文本上定位。字典序是隐式顺序，换语义文件名就会静默错位。

把所有按序读源的调用收口在 `scripts/client-src.mjs` 一处（`scripts/client-map.mjs`、`scripts/client-deps.mjs`、`tests/support/client-source.mjs` 都经它），改为显式清单：

```js
/**
 * @source-order
 * index.js
 * api.js
 * os-drop.js
 * forge-tab.js
 */
```

- `listModuleFiles`：有 `@source-order` 时严格按清单顺序返回；无清单时回退现行「`index.js` 优先 + 字典序」，保证未改动的 part 零成本兼容。
- 双向校验（进 `check:client-map`）：清单每一项必须存在、目录内每个 `.js` 都必须在清单里、`index.js` 必须是第一项、不许重复。
- 反向验证：调换清单两项顺序或漏登记一个文件 → `check:client-map` 必须红。

这样文件名可以完全语义化，顺序由数据显式声明，与 `client.chunks.js` 的 `CHUNKS` + `scripts/client-deps.mjs` 双向校验同构。

## 行数上限：2000 行

按 2000 行上限实测全部 133 个手写源码文件，只有 2 个超标；其余最大的是 `client-src/panel/02-panel.js` 1916 行。

| 文件 | 行数 | 建议拆法 |
|---:|---:|---|
| `client-src/kernel/index.js` | 2779 | 按已有领域表切出 `os-drop.js`（选择器 + `osDropPlan` + 拖放/光标，约 800 行），主体降到约 1980；加 `@source-order` 清单，并核对 `clientKernelBlock` 两标记与新边界 |
| `lib/engine/engine.js` | 2269 | 后端真 import，按顶层声明切出 `command-audit.js`（2084–2269）与 `engine-helpers.js`（1685–2083 的 `channelExecOptions` / `shellQuote` / `DEFAULTS` 等），主体降到约 1680 |

切分依据始终是**领域 + 依赖/可变状态边界**（`kernel/index.js` 头部的 seam rule：声明能移出当且仅当引用链不触及模块级 `let`、且不含必须在 `apply` 前存在的值），行数只决定是否触发切分，不决定从哪切。两处拆分可并入阶段 1/2 的搬运提交，也可各自独立提交。

## 配套改造清单

| 面 | 现状实测 | 改法 |
|---|---|---|
| 构建/校验脚本 | 29 个 `scripts/*.mjs` 共 256 行提到 `lib/` | `client-src.mjs` 的 `CLIENT_SRC_DIR` 改 `src/client`、`build-*.mjs` 输入根同步；`lint.mjs` 扫描根从 `lib/` 改 `src/`（生成物 `lib/` 不再做源码 lint）；`doc-numbers.mjs`、`graph-cycles.mjs`、`client-map.mjs`、`client-deps.mjs`、`reverse-verify-*.mjs` 同步 |
| 测试基建 | 94 个测试文件提到 `lib/`，29 处 `../lib/` 静态 import | `tests/support/{lib-modules,route-source,client-source,module-graph,plugin-host,free-names}.mjs` 取源根改 `src/`；静态 import 改 `../src/`；**运行时加载产物的用例仍指 `lib/`**（如 client chunk VM 测试），形成「源在 `src`、产物在 `lib`」双向验证 |
| 文档 | 20 个 md 含 `lib/` 路径 | 代码位置引用统一改 `src/...:行号`；`docs/README.md` 写作约定与 `docs/development.md` 构建章节同步；`docs/FX/implemented-notes.md` 历史记录不动 |
| `package.json` / CI | 现有 `build:client`、`build:editor`、`check` | 新增 `build`、`check:lib`，`check` 串入 `check:lib`；保留旧脚本名为兼容别名；CI 核对 |

## 分阶段实施

每阶段独立提交，`npm run check` 全绿方可进入下一阶段。

1. **阶段 0 · 立骨架（0.5 天）**：搬 `client-src/` → `src/client/`、`editor-engine/` → `src/editor-engine/`；改两个构建器路径；新建 `build-lib.mjs` 的空 host 分支与 `--check`。此时行为完全不变，先验证门禁。
2. **阶段 1 · 后端入 `src/`（1 天）**：把 `lib/index.js` 与 10 个后端子目录机械搬到 `src/`（74 文件），启用 host 构建器；同步改 `scripts/` 与 `tests/support/` 的取源根；`engine.js` 的最小拆分可在本阶段完成。可按子目录分批提交，每批 `check` 全绿。
3. **阶段 2 · 收尾与文档（0.5 天）**：两个手写 client chunk 入 `src/client/` 走 client-raw；**开启客户端 minify + CSS 预处理**（前提：阶段 1 已把静态检查/测试取源切到 `src/`）；加 `@source-order` 清单与双向校验；`kernel/index.js` 最小拆分；20 个文档的 `lib/` 引用改 `src/`；`check:lib` 接入 `npm run check` 与 CI。
4. **阶段 3 · 反向验证（0.5 天）**：① 改 `src/core/protocol.js` 一行不重建 → `check:lib` 红；② 删 `src/client/entry/index.js` 一个重导出 → `check:client-map` 红；③ 调换 `@source-order` 两项 → `check:client-map` 红；④ `npm pack --dry-run` 文件集合与改造前等价。

## 验收标准

- `src/` 包含全部手写运行时源码；`lib/` 100% 由 `scripts/build-lib.mjs` 生成，无手写来源。
- 手写源码全部 ≤ 2000 行（`lib/` 生成产物不计）。
- `npm run check` 全绿；`npm pack --dry-run` 内容等价、运行时行为等价。
- 反向验证四条全部按预期报红。

## 风险与对策

- **行号漂移**：文档/报错里的 `lib/xxx.js:行号` 统一改为 `src/xxx.js:行号`；host 构建器不加 banner、不 minify 保证一一对应。
- **隐式顺序错位**：客户端 part 用 `@source-order` 显式声明 + 双向校验，不靠文件名碰巧；`kernel` 是最多 marker lift 的 part，先核对 `clientKernelBlock` 两标记与新边界。
- **测试切片漂移**：只允许改切片/取源方式（marker 移动、模块清单），不允许改行为断言（沿用 FX/10 机制）。
- **机械替换漏网**：`npm run check` 全量门禁 + `lint.mjs` 禁止新增源码侧直接指向 `lib/` 的路径（产物验证用例除外）。

## 产物压缩范围（已定）

**后端不 minify，`lib/client/` 全部 minify。** 静态检查/测试的取源切到 `src/` 后，产物不再承担 marker 检查职责，FX/10「不引入 minify」的约束随之解除；后端保持可读以保住堆栈与 `src/`、`lib/` 行号一一对应。

实测收益（esbuild 在内存对现有全部 95 个 JS 文件试压，零错误）：

| 范围 | 文件数 | 现在 | 压缩后 | 降幅 |
|---|---:|---:|---:|---:|
| 后端 Node 模块（**不压**） | 74 | 1648.7 KB | 维持不变 | — |
| `lib/client/` 浏览器文件（全压） | 21 | 1698.6 KB | 1330.4 KB | −22%（含已压缩的 editor-engine 762 KB） |
| 全部合计 | 95 | 3347.3 KB | 1862.0 KB | −44% |

其中 `client.js` 168.9 → 88.0 KB（−48%），18 个生成 part 合计 936.6 → 568.7 KB（−39%）。`client.styles.js` 的 144 KB CSS 模板串单靠 JS minify 只降 1%，另用 `loader:'css', minify:true` 预处理后 CSS 本体 144.2 → 77.3 KB（−46%），整文件 147.5 → ~80 KB。

关键约束与已核对的运行时安全性：

- `charset: 'utf8'` 必须开，否则 `client.locale.js` 中文被转成 `\uXXXX` 反增 21%；`keepNames: true` 建议保留便于浏览器调试。
- 只能**逐文件原地压缩**，不能整包 bundle：`lib/core/peers.js` 的 `createRequire(import.meta.url)`、`lib/routes/routes.js:206` 与 `lib/surface/tools.js:108` 的 `new URL('../../package.json', import.meta.url)` 依赖文件所在目录。
- 代码无 `eval` / `new Function` / 变量动态 `import`、`require`；`window.__ModuleLoader__.load({ id, chunk, factory })`、`require.async('./client.<name>.js')`、`CHUNK.borrows` / `after`、`client.markdown-worker.js` 的 `importScripts(new URL('./client.markdown.js', self.location.href).href)` 与 `factory(requireStub).parseMarkdown` 都是字符串字面量或属性名，esbuild 默认不改写。`lib/core/host-shapes.js:125` 的 `Function.prototype.toString` 探的是宿主方法，不受影响。
- `client.editor-engine.js` 762 KB 已是 minify 产物，不能再靠 minify 降；要降只能精简 CodeMirror 语言包（目前 11 种），属于功能取舍。

## 相关

- [FX/10 实施记录](./implemented-notes.md#fx10-客户端构建链路正规化2026-12-23)：客户端 esbuild 管线与宿主契约的取舍
- [问题总表 P43](./README.md)：FX/11 原 800/1000 行目标已被本页 2000 行上限取代
- [docs/README.md](../README.md)：写作约定（简体中文、代码标识保留英文、路径写 `lib/xxx.js:行号`——本迁移后改为 `src/`）
