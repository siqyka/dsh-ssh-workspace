# FF/24 · 未做清单

> 状态：**清单页，不是任务书**（2026-12-18）。只登记目前仍没有做的事项；是否立项、何时开工由用户拍板。已排期任务书沿用各自优先级，复杂度与前置见各条目；Future 项只在对应触发条件出现时另立任务。
> 本文不重复方案细节，也不预先决定触发条件未到的项；方案原文在任务书里，链接见每一条。

## 一、已排期、尚未实施的功能任务书

来自 [docs/FF/README.md](./README.md) 的「功能任务书（21、25 待实施）」。这些任务书不是「触发才立项」的 Future 项。

| # | 工作流 | 优先级 / 复杂度 | 前置 | 任务书 |
| --- | --- | --- | --- | --- |
| 21 | 本地文件夹拖入远端文件树：递归展开 + 相对路径保留 + 空目录补 `POST /mkdir`，文件仍走现有分片上传 | P1 / 低 | 无 | [21-folder-drop-upload-prompt.md](./21-folder-drop-upload-prompt.md) |
| 25 | Append-only 命令审计：JSONL 固定 4 段轮转、跨进程合并读盘、启动迁移旧文件；新增用户可配置「磁盘上限」，保留条数同时约束磁盘总行数 | P1 / 中高 | 无 | [25-append-only-audit-prompt.md](./25-append-only-audit-prompt.md) |

路线图口径（[docs/FF/README.md](./README.md)）：**近期** 21、25；**远期** 为 FF/22 阶段 3 的 Future 触发项。

## 二、触发条件未到的 Future 项（未立项）

按设计不预先实现，只有对应需求或测量证据出现时才另立任务。下列项**目前都没有开工**，不是欠账。

### FF/22 · 阶段 3

下列 3.1、3.4–3.5 仍是未立项的 Future 项（3.1 原与 FF/19 共用调查结论）。原 3.3（Append-only Audit）已于 2026-12-19 立项为 [FF/25 任务书](./25-append-only-audit-prompt.md)，不再列在未立项清单中。

| # | 事项 | 现状 | 启动条件（原文口径） |
| --- | --- | --- | --- |
| 3.1 | Host Capability Adapters：在 `probeCapabilities` / `capabilities.js` 与路径、暂存、执行假设之上，把 POSIX、Windows OpenSSH、BusyBox 的能力差异收敛为 adapter | 未立项（无 adapter / 远端 OS 探测；staging 根硬编码 `/tmp`，路径按 POSIX 归一） | Windows OpenSSH 真机需求；先做挂载 / 列目录 / 终端最小闭环，再谈批量传输优化 |
| 3.4 | 可重复性能基线：先校准测量工具，再建立 100 / 1000 / 10000 文件的传输与刷新基线 | 未立项（无可重复测量工具与基线；2.2 的 1000 文件测量并入本项） | 真实性能瓶颈；只有数据证明瓶颈后才考虑缓存、预取或增量索引 |
| 3.5 | 插件契约测试：把 FX/01 的形状探测扩展为可插拔契约套件（真实装配 / peer stubs / 最小宿主三种植入） | 未立项（三种植入已零散存在，但 `assertHostShapes` 尚无调用者） | 宿主契约漂移；让每次宿主升级都能回答「哪个接缝坏了」 |

来源：原 FF/22 路线图（文档已删除；完成记录见 [implemented-notes.md](./implemented-notes.md)）。

## 三、不是待办（避免误读）

- **FF/23 F5 是跟踪信号，不是欠账**：`projection-real` 的 UPSTREAM-1 断言按设计会在上游修掉 `refine(isAbsolute)` 时变红，届时按 `DELETE_THE_WORKAROUND` 记号删分支，而不是改断言迁就。
- **FF/22「非目标」与既有「判定不做」不重开**：不整体 TypeScript 重写、不引入构建链、不自实现完整 `ssh_config` 语义、不做远端命令沙箱、不承诺断线恢复运行中命令；FF 14、16–19 已判定不做 / 废弃并记入 [docs/FF/README.md](./README.md)「判定不做」。

## 相关

- [docs/FF/README.md](./README.md) — 工作流索引与完成范围
- [21-folder-drop-upload-prompt.md](./21-folder-drop-upload-prompt.md) — 待实施任务书
- [25-append-only-audit-prompt.md](./25-append-only-audit-prompt.md) — 待实施任务书
- [implemented-notes.md](./implemented-notes.md) — 各工作流实施取舍
