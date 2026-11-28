# FF/18 · 变更监视后端抽象（macOS / BSD 推送式刷新）

> 状态：**已完成**（2026-11-28，见文末「实施记录」）。优先级 **P2**。复杂度：中低（约 2 天）。前置：无。对应问题：[FX P7](../FX/README.md)。

## 背景

`lib/fs/remote-watch.js` 的 `watch` 是二分叉：`engine.capabilities` 里 `inotifywait === true` 走 `startPushWatch`，否则轮询（2 s 起、退避到 10 s）。`inotifywait` 只在 Linux 存在，于是 macOS / BSD / 部分 WSL 远端一律轮询，文件树与预览刷新慢几秒。

## 目标

把二分叉改成**后端链**：`inotifywait`（Linux）→ `fswatch`（macOS / 可装于 BSD）→ 轮询。首个「探测存在 + 建立成功」的后端胜出；建立期失败静默降级、运行期断掉经 `onError` 上报——两条降级语义与今天完全一致。

## 复用

- `remote-watch.js`：`startPushWatch` 的「建立期静默回落 / 运行期 onError」、`-r` 只对目录、`stat` 判类型、监视上限 64（`FS_TOO_MANY`）。
- `lib/report/capabilities.js`：`TOOL_CAPABILITIES` 加 `fswatch` 一行（`whenMissing` / `install` / `fallback`），探测脚本与报告自动派生。
- `engine.probeCapabilities`：一次往返探测多个工具的既有机制。

## 改造

1. 抽接口 `WatchBackend { name, available(capabilities), start(alias, target, { recursive }, onError) → { stop() }, parseLine(line) }`。
2. 实现 `InotifywaitBackend`（搬现有代码）与 `FswatchBackend`（`fswatch -0 --event created --event updated --event removed --event renamed <target>`，按 NUL 分隔解析；`-r` 行为由 `fswatch` 默认递归，文件目标用 `--file`）。
3. `watch()` 改为按链选择；探测结果里两者都 `true` 时优先 `inotifywait`（Linux 主机同时装了 fswatch 的情况）。
4. 诊断：后端选择与降级各记一条 `debug`（进环不进事件）。

## 实施步骤

1. `tests/watch-backends-smoke.mjs`（fake-ssh 模拟两种事件流）：解析、建立期失败回落、运行期断开 onError、上限 64。
2. 实现 + `capabilities-smoke` 加 `fswatch` 探测断言。
3. 真机 macOS：刷新 < 1 s；卸载 fswatch 后回退轮询且面板提示安装命令。
4. 反向验证 ≥ 2 处；`npm run check` 全绿。

## 约束

- 不新增远端依赖的自动安装（F-06 原则：只提示）。
- 轮询路径的退避参数不变。
- 文件目标与目录目标的 `-r` 语义沿用现有判定。

## 验收标准

- macOS 主机有 `fswatch` 时文件树刷新 < 1 s；缺失时回退轮询且自检提示 `brew install fswatch`。
- Linux 行为逐字节不变（`watch-smoke` 全绿）。
- `npm run check` 全绿；CHANGELOG；`docs/features.md`「九、降级矩阵」加行；`docs/architecture.md`「能力探测与推送式变更监视」一节改写。

## 风险

- `fswatch` 输出格式随版本变化（`-0` 与 `--event` 在旧版可能不存在）→ 建立期探测一次，不行就回落，不猜。
- BSD 上 `kqueue` 后端本轮不做，留空位即可。

---

## 实施记录（2026-11-28）

**落点**

- `lib/fs/watch-backends.js`（新）：`WATCH_BACKENDS`（`inotifywait` → `fswatch`）、`chooseWatchBackend()`、`takeWatchEvent()`、`watchBackendNames()`。后端是**数据描述**：`available(capabilities)` / `command({quoted, isDirectory})` / `parse`（`marker` | `nul`）。
- `lib/fs/remote-watch.js`：`startPushWatch` 改为接收后端描述，命令与分帧都来自它；`#openSharedWatch` 用 `chooseWatchBackend(capabilities)` 选后端，成功安装后记一条 `KINDS.watch`，降级诊断改为点名 `${backend.name}`。
- `lib/core/diagnostics.js`：新增 `KINDS.watch`。
- `lib/report/capabilities.js`：`TOOL_CAPABILITIES` 加 `fswatch` 一行，`inotifywait` 行的 `fallback` 改为指向 `fswatch`。
- `tests/watch-backends-smoke.mjs`（新，45 项）+ `tests/run.mjs` 注册 + `tests/diagnostics-smoke.mjs` 的「每个 kind 都有真实生产者」文件清单加入 `fs/remote-watch.js`。

**有意偏差**

- **接口形状用数据而不是对象**：任务书写的是 `WatchBackend { start(...) }`。真正需要每个后端各写一遍的只有「怎么问」和「怎么分帧」；`start` 会变成四段复制粘贴的生命周期，而这套生命周期（stat 判类型、150 ms 证明存活、`onError`）正是 `watch-smoke` 花最多力气钉住的部分。所以后端只描述数据，生命周期只有一份。
- **选择结果记 `KINDS.watch` 而不是「debug」**：本部署里 `logger.debug` 到不了任何出口（`diagnostics.js` 开篇有测量），而「为什么这台主机刷新快、那台慢」必须能看见。所以它进诊断环、有自己的 kind，也不与 `degraded` 混用——没有东西坏掉。
- **降级仍记 `degraded`**：任务书说「选择与降级各记一条 debug」。降级对用户是可见后果（刷新变慢），它和 `degraded` 的既有语义完全一致，所以保留原 kind，只把消息改成点名后端。
- **不去探测 `fswatch --version` 家族**：任务书的风险项是旧版不认 `-0` / `--event`。这里沿用 `inotifywait` 已有语义——建立期失败就静默回落，不猜版本。从版本字符串推参数支持会造出第二个关于主机的真相，而失败路径本来就存在且已有测试。
- **`inotifywait` 分帧顺带修了一处小漏**：旧实现把行尾 `\n` 留在缓冲区里，每个事件都会多攒一个字符（不影响通知，但缓冲区会一直长）。现在标记后的第一个换行归上一条记录。
- **没有真机 macOS 验证**：本机没有 macOS 主机。`watch-backends-smoke` 用假 engine 把「macOS 形状」的 capability 答案与真实通道生命周期都跑了一遍，但「macOS 上 `fswatch` 输出确实是这样」这一条只能待真机确认；命令形状与 `fswatch -0 --event` 的语义按手册写。

**反向验证**

| 改动 | 结果 |
| --- | --- |
| 链顺序反转（优先 `fswatch`） | 3 红（两个都在时的选择、Linux 命令断言、macOS 命令断言） |
| 把 `fswatch` 按行分帧（`parse: 'marker'`） | 7 红（NUL 分帧四条 + 注册表事件两条） |
| 文件目标去掉 `--file` | 2 红（命令形状 + 文件目标） |
| 不再记选定后端 | 1 红（诊断环里没有 `watch` 行） |

**验收对照**

- 「macOS 有 `fswatch` 时刷新 < 1 s」：未真机验证（见上），但推送路径不再依赖 Linux 工具。
- 「缺失时回退轮询且自检提示 `brew install fswatch`」：`capabilities-smoke` 覆盖自检行与安装提示（86 项全绿），`watch-backends-smoke` 覆盖建立期失败静默回落。
- 「Linux 行为逐字节不变」：`watch-smoke` 84 项全绿，且新套件直接断言 Linux 主机拿到的命令字符串仍以 `-m -r -e create,modify,delete,move,attrib` 开头。
