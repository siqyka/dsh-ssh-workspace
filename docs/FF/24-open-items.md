# FF/24 · 未做与待拍板清单

> 状态：**清单页，不是任务书**（2026-12-18）。只登记 FF/22、FF/23 收尾后仍没有做的事项，以及需要用户拍板的开放问题；是否立项、何时开工由用户拍板。优先级：待拍板项 **P1**（阻塞清单关闭）；功能任务书沿用各自优先级。复杂度与前置见各条目。
> 本文不重复方案细节，也不预先决定触发条件未到的项；方案原文在各自的路线图或任务书里，链接见每一条。

## 一、等你拍板

| # | 事项 | 状态 | 选项 | 来源 |
| --- | --- | --- | --- | --- |
| D1 | 0.4.3 在途的十个文件（客户端 / 协议一批）是否需要单独补做一轮审查 | **仍未决**：该批已随 `0114124` 进 HEAD 并随 0.4.3 发布；FF/23 移交时未定 | ① 补审：只审不改的一轮代码审查，发现问题另记任务；② 不补：关闭该清单项。已发布的事实不因选择改变 | [23-upgrade-review-roadmap.md](./23-upgrade-review-roadmap.md)「交接待确认」 |

## 二、已排期、尚未实施的功能任务书

来自 [docs/FF/README.md](./README.md) 的「功能任务书（14、19、21 待实施）」。这三份各自有完整任务书，不是「触发才立项」的 Future 项。

| # | 工作流 | 优先级 / 复杂度 | 前置 | 任务书 |
| --- | --- | --- | --- | --- |
| 14 | 远端 Git 操作闭环：stage / unstage / discard / commit，固定 argv、路径过围栏、只做面板 | P0 / 中高 | 无 | [14-git-ops-prompt.md](./14-git-ops-prompt.md) |
| 21 | 本地文件夹拖入远端文件树：递归展开 + 相对路径保留 + 空目录补 `POST /mkdir`，文件仍走现有分片上传 | P1 / 低 | 无 | [21-folder-drop-upload-prompt.md](./21-folder-drop-upload-prompt.md) |
| 19 | 非 POSIX 远端（Windows OpenSSH）：只做挂载 / 列目录 / `pwsh` 终端 / 读写 | P3 / 高 | FX/01（已实施） | [19-non-posix-remote-prompt.md](./19-non-posix-remote-prompt.md) |

路线图口径（[docs/FF/README.md](./README.md)）：**近期** 14、21；**远期** 19。

## 三、触发条件未到的 Future 项（未立项）

按设计不预先实现，只有对应需求或测量证据出现时才另立任务。下列项**目前都没有开工**，不是欠账。

### FF/23

| # | 事项 | 现状 | 触发条件 |
| --- | --- | --- | --- |
| F1 | 树传输逐文件校验：packed 模式只校验整包 tar 归档；一次 `exec` 批量 `sha256sum` 比清单可给出逐文件结论 | 未立项（F2–F5 已完成） | 用户报告「大目录里单个文件坏了但整包校验通过」这类问题 |

来源与其余 F 段的完成记录：[23-upgrade-review-roadmap.md](./23-upgrade-review-roadmap.md)。

### FF/22 · 阶段 3

FF/22 的阶段 0–2 已完成；阶段 3 整段仍是 Future。其中 3.1 与 FF/19 共用调查结论。

| # | 事项 | 现状 | 启动条件（原文口径） |
| --- | --- | --- | --- |
| 3.1 | Host Capability Adapters：在 FX/01 的形状探测之上，把 POSIX、Windows OpenSSH、BusyBox 的能力差异收敛为 adapter | 未立项 | Windows OpenSSH 真机需求；先做挂载 / 列目录 / 终端最小闭环，再谈批量传输优化 |
| 3.2 | 隔离预览：对 HTML/SVG 提供独立 origin 或 sandbox worker 预览，活动内容永不与插件管理接口同源 | 未立项 | 隔离预览需求；浏览器若无法提供可靠隔离则保持附件下载，不追求「能看就行」 |
| 3.3 | Append-only Audit：整文件替换演进为 append-only JSONL + 明确 rotation | 未立项 | 多进程审计成为长期需求；保留现有脱敏、容量与查询语义，不记录命令输出正文 |
| 3.4 | 可重复性能基线：先校准测量工具，再建立 100 / 1000 / 10000 文件的传输与刷新基线 | 未立项 | 真实性能瓶颈；只有数据证明瓶颈后才考虑缓存、预取或增量索引 |
| 3.5 | 插件契约测试：把 FX/01 的形状探测扩展为可插拔契约套件（真实装配 / peer stubs / 最小宿主三种植入） | 未立项 | 宿主契约漂移；让每次宿主升级都能回答「哪个接缝坏了」 |

来源与完成判定：[22-optimization-roadmap.md](./22-optimization-roadmap.md)「阶段 3：Future Roadmap」与「实施进度」。

## 四、不是待办（避免误读）

- **FF/23 F5 是跟踪信号，不是欠账**：`projection-real` 的 UPSTREAM-1 断言按设计会在上游修掉 `refine(isAbsolute)` 时变红，届时按 `DELETE_THE_WORKAROUND` 记号删分支，而不是改断言迁就。
- **FF/22「非目标」与既有「判定不做」不重开**：不整体 TypeScript 重写、不引入构建链、不自实现完整 `ssh_config` 语义、不做远端命令沙箱、不承诺断线恢复运行中命令；FF 16–18 已废弃并记入 [docs/FF/README.md](./README.md)「判定不做」。
- **已落定项不回头**：FF/23 的 S1 真机验证、CHANGELOG 切分方式、F2–F5 的取舍与偏差记录见各自路线图；FF/22 阶段 0–2 的取舍见 [implemented-notes.md](./implemented-notes.md)。

## 相关

- [docs/FF/README.md](./README.md) — 工作流索引与完成范围
- [23-upgrade-review-roadmap.md](./23-upgrade-review-roadmap.md) — FF/23 原文与 Future / 交接清单
- [22-optimization-roadmap.md](./22-optimization-roadmap.md) — FF/22 原文与阶段 3 Future
- [implemented-notes.md](./implemented-notes.md) — 各工作流实施取舍
