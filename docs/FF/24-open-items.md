# FF/24 · 未做与已拍板清单

> 状态：**清单页，不是任务书**（2026-12-18）。只登记目前仍没有做的事项；是否立项、何时开工由用户拍板。D1 已于 2026-12-18 拍板补审并完成（只审不改），发现已修复；FF/22 阶段 3 已于 2026-12-18 依据现状复核（3.2 已满足，其余保留）；其余为已排期任务书与触发条件未到的 Future 项。功能任务书沿用各自优先级，复杂度与前置见各条目。
> 本文不重复方案细节，也不预先决定触发条件未到的项；方案原文在任务书里，链接见每一条。

## 一、拍板记录

| # | 事项 | 结论 | 范围与结果 | 来源 |
| --- | --- | --- | --- | --- |
| D1 | 0.4.3 在途的十个文件（客户端 / 协议一批）是否需要单独补做一轮审查 | **已拍板补审（2026-12-18）**：只审不改的一轮代码审查；无阻断 / 高风险缺陷；发现 D1-a–f 已修复 | 十个文件锁定为 `unfoldRemoteSpelling`（远端拼写折叠）批：`lib/core/protocol.js`、`lib/fs/remote-fs.js`、`lib/client/client.js`、`lib/client/client.kernel.js`、`lib/client/client.marks.js`、`lib/client/client.chunks.js`、`tests/protocol-smoke.mjs`、`tests/remote-fs-smoke.mjs`、`tests/remote-mark-smoke.mjs`、`CHANGELOG.md`；三套件实跑 47 + 88 + 14 项全绿，新增 18 项与 CHANGELOG 对得上 | 原 FF/23 升级审查交接（路线图已删除） |

## 二、已排期、尚未实施的功能任务书

来自 [docs/FF/README.md](./README.md) 的「功能任务书（21 待实施）」。这些任务书不是「触发才立项」的 Future 项；原 14（远端 Git 操作闭环）、19（非 POSIX 远端）已于 2026-12-18 判定不做、任务书删除，理由见 FF/README「判定不做」。

| # | 工作流 | 优先级 / 复杂度 | 前置 | 任务书 |
| --- | --- | --- | --- | --- |
| 21 | 本地文件夹拖入远端文件树：递归展开 + 相对路径保留 + 空目录补 `POST /mkdir`，文件仍走现有分片上传 | P1 / 低 | 无 | [21-folder-drop-upload-prompt.md](./21-folder-drop-upload-prompt.md) |

路线图口径（[docs/FF/README.md](./README.md)）：**近期** 21；**远期** 为 FF/22 阶段 3 的 Future 触发项。

## 三、触发条件未到的 Future 项（未立项）

按设计不预先实现，只有对应需求或测量证据出现时才另立任务。下列项**目前都没有开工**，不是欠账。

### FF/22 · 阶段 3

FF/22 的阶段 0–2 已完成；3.2 隔离预览已于 2026-12-18 核验为已满足，不再列入；其余 3.1、3.3–3.5 仍是未立项的 Future 项（3.1 原与 FF/19 共用调查结论，FF/19 已判定不做）。

| # | 事项 | 现状 | 启动条件（原文口径） |
| --- | --- | --- | --- |
| 3.1 | Host Capability Adapters：在 `probeCapabilities` / `capabilities.js` 与路径、暂存、执行假设之上，把 POSIX、Windows OpenSSH、BusyBox 的能力差异收敛为 adapter | 未立项（无 adapter / 远端 OS 探测；staging 根硬编码 `/tmp`，路径按 POSIX 归一） | Windows OpenSSH 真机需求；先做挂载 / 列目录 / 终端最小闭环，再谈批量传输优化 |
| 3.3 | Append-only Audit：整文件替换演进为 append-only JSONL + 明确 rotation | 未立项（现状仍是单 JSON 文档 + 锁内合并后整文件原子替换，无 append / rotation） | 多进程审计成为长期需求；立项前补真实两进程 CommandLog 合并测试（现套件未覆盖） |
| 3.4 | 可重复性能基线：先校准测量工具，再建立 100 / 1000 / 10000 文件的传输与刷新基线 | 未立项（无可重复测量工具与基线；2.2 的 1000 文件测量并入本项） | 真实性能瓶颈；只有数据证明瓶颈后才考虑缓存、预取或增量索引 |
| 3.5 | 插件契约测试：把 FX/01 的形状探测扩展为可插拔契约套件（真实装配 / peer stubs / 最小宿主三种植入） | 未立项（三种植入已零散存在，但 `assertHostShapes` 尚无调用者） | 宿主契约漂移；让每次宿主升级都能回答「哪个接缝坏了」 |

来源：原 FF/22 路线图（文档已删除；完成记录见 [implemented-notes.md](./implemented-notes.md)）。

## 四、不是待办（避免误读）

- **FF/23 F5 是跟踪信号，不是欠账**：`projection-real` 的 UPSTREAM-1 断言按设计会在上游修掉 `refine(isAbsolute)` 时变红，届时按 `DELETE_THE_WORKAROUND` 记号删分支，而不是改断言迁就。
- **FF/22「非目标」与既有「判定不做」不重开**：不整体 TypeScript 重写、不引入构建链、不自实现完整 `ssh_config` 语义、不做远端命令沙箱、不承诺断线恢复运行中命令；FF 14、16–19 已判定不做 / 废弃并记入 [docs/FF/README.md](./README.md)「判定不做」。
- **已落定项不回头**：FF/23 的 S1 真机验证、CHANGELOG 切分方式、F2–F5 的取舍与偏差记录，以及 FF/22 阶段 0–2 的取舍，均见 [implemented-notes.md](./implemented-notes.md)。

## 相关

- [docs/FF/README.md](./README.md) — 工作流索引与完成范围
- [21-folder-drop-upload-prompt.md](./21-folder-drop-upload-prompt.md) — 待实施任务书
- [implemented-notes.md](./implemented-notes.md) — 各工作流实施取舍
