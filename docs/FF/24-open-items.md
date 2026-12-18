# FF/24 · 未做与已拍板清单

> 状态：**清单页，不是任务书**（2026-12-18）。只登记 FF/22、FF/23 收尾后仍没有做的事项；是否立项、何时开工由用户拍板。D1 已于 2026-12-18 拍板补审并完成（只审不改），发现另记「二、D1 审查发现（另记任务）」；FF/22 阶段 3 已于 2026-12-18 依据现状复核（3.2 已满足，其余保留；调研发现见「五、FF/22 阶段 3 调研发现」）；其余为已排期任务书与触发条件未到的 Future 项。功能任务书沿用各自优先级，复杂度与前置见各条目。
> 本文不重复方案细节，也不预先决定触发条件未到的项；方案原文在各自的路线图或任务书里，链接见每一条。

## 一、拍板记录

| # | 事项 | 结论 | 范围与结果 | 来源 |
| --- | --- | --- | --- | --- |
| D1 | 0.4.3 在途的十个文件（客户端 / 协议一批）是否需要单独补做一轮审查 | **已拍板补审（2026-12-18）**：只审不改的一轮代码审查；无阻断 / 高风险缺陷 | 十个文件锁定为 `unfoldRemoteSpelling`（远端拼写折叠）批：`lib/core/protocol.js`、`lib/fs/remote-fs.js`、`lib/client/client.js`、`lib/client/client.kernel.js`、`lib/client/client.marks.js`、`lib/client/client.chunks.js`、`tests/protocol-smoke.mjs`、`tests/remote-fs-smoke.mjs`、`tests/remote-mark-smoke.mjs`、`CHANGELOG.md`；三套件实跑 47 + 88 + 14 项全绿，新增 18 项与 CHANGELOG 对得上；发现另记下节 | [23-upgrade-review-roadmap.md](./23-upgrade-review-roadmap.md)「交接待确认」 |

## 二、D1 审查发现（另记任务）

只审不改的补审结论：实现正确、边界清晰、三套件能抓住「删掉折叠」的回归；没有阻断或高风险缺陷。以下问题另行记录，尚未开工。

| # | 严重度 | 位置 | 问题 | 建议下一步 |
| --- | --- | --- | --- | --- |
| D1-a | 中 | `lib/client/client.kernel.js:1183-1194`、`tests/remote-mark-smoke.mjs:22,244` | 浏览器镜像 `unfoldRemoteSpelling` 没有任何用例执行：标记套件注入的是 `lib/core/protocol.js` 的 Node 版 | 补用例：让 kernel 镜像跑同一组向量或与 Node 版逐项对比，防止无构建步骤下两份手写规则分叉 |
| D1-b | 低 | `lib/core/protocol.js:74-83`（镜像同 `lib/client/client.kernel.js:1183-1194`） | 两个边界输入不理想（两端行为一致）：`ssh://box/srv/ssh://x/a.ts` 折成换主机的 `ssh://x/a.ts`；`ssh://box/srv/app/ssh://other/x/ssh://bad` 仍留内层 `ssh://`；现有用例只覆盖合法尾与 `ssh:/` 单斜杠 | 补边界用例，或在注释里写清「只按宿主固定 join 形态修复」的边界 |
| D1-c | 低 | `lib/client/client.marks.js:18-21`、`lib/client/client.chunks.js:48-52` | 注释仍写 "borrows four names / the four names"，实际 CHUNK 已借 6 项（新增 `unfoldRemoteSpelling`） | 同步注释数字与清单 |
| D1-d | 低 | `scripts/`（无 `reverse-verify-*` 覆盖 unfold） | 路径身份折叠的守卫修复没有反向验证脚本留档（套件本身可捕获删除折叠：新增 16 项会红） | 补一个反向验证脚本，或记录手工反向验证的结论 |
| D1-e | 低 | `lib/routes/entries.js:390`（及 handler 570 / 680 / 782 / 813）、`lib/routes/remote-target.js:29`、`lib/routes/text.js:590`、`lib/fs/fs-shim.js:549-570,859`、`lib/client/client.kernel.js:1163`、`lib/surface/tools.js:607` | 只有 remote-fs 缝（`remotePartsOf` / `remoteSourceOf`）与 `client.marks.js` 显示折叠；其余解析 `ssh://` 的入口不折叠。其中 `fs-shim.js` 的 `copyFileRemote` 用折叠后的 `remotePartsOf(source)` 读字节，却用未折叠的 `parseRemotePath(source).alias` 决定镜像主机 | 记任务：核对宿主双拼会流入哪些非 fs 入口；至少让 `copyFileRemote` 的主机归属与读源口径一致（同一份折叠结果） |
| D1-f | 低（文档） | `CHANGELOG.md:81` | 「工具卡里的文件链接……先折叠」比实现宽：显示折叠只在 `client.marks.js:457-481` 的 `_hoverPath` 与 `[data-path-label]`；工具卡链接能点开靠读缝折叠 | 收紧措辞，或确认宿主用 PathLabel 渲染后补测试 |

## 三、已排期、尚未实施的功能任务书

来自 [docs/FF/README.md](./README.md) 的「功能任务书（21 待实施）」。这些任务书不是「触发才立项」的 Future 项；原 14（远端 Git 操作闭环）、19（非 POSIX 远端）已于 2026-12-18 判定不做、任务书删除，理由见 FF/README「判定不做」。

| # | 工作流 | 优先级 / 复杂度 | 前置 | 任务书 |
| --- | --- | --- | --- | --- |
| 21 | 本地文件夹拖入远端文件树：递归展开 + 相对路径保留 + 空目录补 `POST /mkdir`，文件仍走现有分片上传 | P1 / 低 | 无 | [21-folder-drop-upload-prompt.md](./21-folder-drop-upload-prompt.md) |

路线图口径（[docs/FF/README.md](./README.md)）：**近期** 21；**远期** 为 FF/22 阶段 3 的 Future 触发项。

## 四、触发条件未到的 Future 项（未立项）

按设计不预先实现，只有对应需求或测量证据出现时才另立任务。下列项**目前都没有开工**，不是欠账。

### FF/23

| # | 事项 | 现状 | 触发条件 |
| --- | --- | --- | --- |
| F1 | 树传输逐文件校验：packed 模式只校验整包 tar 归档；一次 `exec` 批量 `sha256sum` 比清单可给出逐文件结论 | 未立项（F2–F5 已完成） | 用户报告「大目录里单个文件坏了但整包校验通过」这类问题 |

来源与其余 F 段的完成记录：[23-upgrade-review-roadmap.md](./23-upgrade-review-roadmap.md)。

### FF/22 · 阶段 3

FF/22 的阶段 0–2 已完成；3.2 隔离预览已于 2026-12-18 核验为已满足（见 [22-optimization-roadmap.md](./22-optimization-roadmap.md)），不再列入；其余 3.1、3.3–3.5 仍是未立项的 Future 项（3.1 原与 FF/19 共用调查结论，FF/19 已判定不做）。

| # | 事项 | 现状 | 启动条件（原文口径） |
| --- | --- | --- | --- |
| 3.1 | Host Capability Adapters：在 `probeCapabilities` / `capabilities.js` 与路径、暂存、执行假设之上，把 POSIX、Windows OpenSSH、BusyBox 的能力差异收敛为 adapter | 未立项（无 adapter / 远端 OS 探测；staging 根硬编码 `/tmp`，路径按 POSIX 归一） | Windows OpenSSH 真机需求；先做挂载 / 列目录 / 终端最小闭环，再谈批量传输优化 |
| 3.3 | Append-only Audit：整文件替换演进为 append-only JSONL + 明确 rotation | 未立项（现状仍是单 JSON 文档 + 锁内合并后整文件原子替换，无 append / rotation） | 多进程审计成为长期需求；立项前补真实两进程 CommandLog 合并测试（现套件未覆盖） |
| 3.4 | 可重复性能基线：先校准测量工具，再建立 100 / 1000 / 10000 文件的传输与刷新基线 | 未立项（无可重复测量工具与基线；2.2 的 1000 文件测量并入本项） | 真实性能瓶颈；只有数据证明瓶颈后才考虑缓存、预取或增量索引 |
| 3.5 | 插件契约测试：把 FX/01 的形状探测扩展为可插拔契约套件（真实装配 / peer stubs / 最小宿主三种植入） | 未立项（三种植入已零散存在，但 `assertHostShapes` 尚无调用者） | 宿主契约漂移；让每次宿主升级都能回答「哪个接缝坏了」 |

来源与完成判定：[22-optimization-roadmap.md](./22-optimization-roadmap.md)「阶段 3：Future Roadmap」与「实施进度」。

## 五、FF/22 阶段 3 调研发现（另记任务）

2026-12-18 依据当前 HEAD `f97792a` 复核阶段 3 时顺带发现的三处文档 / 测试缺口，尚未开工：

| # | 严重度 | 位置 | 问题 | 建议下一步 |
| --- | --- | --- | --- | --- |
| P3-a | 中 | `lib/client/client.fileview.js:331`、`lib/routes/byte-range.js:76`、`docs/ui.md:652`、`lib/client/client.locale.js:395-398`、`CHANGELOG.md:145` | 「解锁脚本」开关与 CSP 冲突：解锁时 iframe 带 `allow-scripts`，但 `SANDBOX_CSP` 的 `sandbox` 不带 `allow-scripts` 且无 `script-src`，脚本实际永不执行；界面称默认允许 / 可切，CHANGELOG 称默认关，文档与代码相互矛盾 | 删掉解锁开关，或在仍不带 `allow-same-origin` 的前提下让脚本可执行并改 CSP；同步 ui / locale / CHANGELOG 与测试 |
| P3-b | 低（文档） | `docs/architecture.md:334-336` | 称 `/download` 与 `/html` 共用 `contentPolicyFor()`，实际 `/html` 直接使用 `SANDBOX_CSP`（`lib/routes/view.js:91`） | 修正文档描述，与实现对齐 |
| P3-c | 低（测试） | `tests/file-preview-smoke.mjs:757-762`、`tests/content-policy-smoke.mjs` | 只静态钉 iframe 的 sandbox 属性（无 `allow-same-origin`）；未断言 `/html` 响应头里的 CSP / nosniff，也无浏览器级 opaque-origin 验证 | 补 `/html` 响应头字节断言与浏览器级隔离验证 |

## 六、不是待办（避免误读）

- **FF/23 F5 是跟踪信号，不是欠账**：`projection-real` 的 UPSTREAM-1 断言按设计会在上游修掉 `refine(isAbsolute)` 时变红，届时按 `DELETE_THE_WORKAROUND` 记号删分支，而不是改断言迁就。
- **FF/22「非目标」与既有「判定不做」不重开**：不整体 TypeScript 重写、不引入构建链、不自实现完整 `ssh_config` 语义、不做远端命令沙箱、不承诺断线恢复运行中命令；FF 14、16–19 已判定不做 / 废弃并记入 [docs/FF/README.md](./README.md)「判定不做」。
- **已落定项不回头**：FF/23 的 S1 真机验证、CHANGELOG 切分方式、F2–F5 的取舍与偏差记录见各自路线图；FF/22 阶段 0–2 的取舍见 [implemented-notes.md](./implemented-notes.md)。

## 相关

- [docs/FF/README.md](./README.md) — 工作流索引与完成范围
- [23-upgrade-review-roadmap.md](./23-upgrade-review-roadmap.md) — FF/23 原文与 Future / 交接清单
- [22-optimization-roadmap.md](./22-optimization-roadmap.md) — FF/22 原文与阶段 3 Future
- [implemented-notes.md](./implemented-notes.md) — 各工作流实施取舍
