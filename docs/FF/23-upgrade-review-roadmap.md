# FF/23 · 0.3.x 升级审查：校验修复与后续路线

> 状态：**立即修复已完成**（2026-12-13）；短期 / 中期 / Future 是路线图，不计入完成范围。优先级 **P1**（立即项是已确认的产品缺陷与失效的门控）。复杂度：立即项半天；S 段是发布门槛级小项；M 档各项半天到两天。前置：无——0.3.0-rc.1 的三处形状兼容已在 `CHANGELOG.md` 的「兼容 DSH 0.3.0-rc.1」一批落地。
> 本文是路线图，不是一次性功能方案。问题与证据在 [FX 索引](../FX/README.md) 的 P32–P33；实施取舍与未验证项见 [implemented-notes.md](./implemented-notes.md#ff23-03x-升级审查立即修复2026-12-13)。

## 背景

宿主升到 0.3.0-rc.1 后做了一轮全功能排查：三处形状兼容之外，抓出一个产品缺陷（`verify: true` 的下载方向校验错线，P32）与四个钉死 0.2.x 内部形状的门控套件（在 0.3.0 上假红，红不再可信，P33）。修复落地后，又对修复集本身做了一轮代码审查：无高危；已随修复消掉的项不再重复；剩下的结论按「短期补证 / 中期收敛 / Future 门槛」沉淀在本文。

审查同时确认了两处**不需要修**的地方，记录在此避免重查：

- 浏览器传输队列早已展示校验结论（`lib/client/client.js` 读 `queue.verified` / `unverified` 文案，`lib/client/client.locale.js` 的对应两条；`lib/routes/transfers.js` 透传字段）。P32 里「用户看不到结论」只对**工具卡**成立。
- 面板分块上传的校验路径没有方向错线：浏览器侧自己算本机 digest，路由用 `publishTo` 里的真实远端路径去 hash（`lib/routes/transfer-bytes.js`）。错线只在 `ssh_workspace_transfer` 这一条工具路径上。

## 目标

1. 校验的两侧永远取「实际写入的两侧」，且这个不变量有名字、有断言，不靠注释续命。
2. 门控套件钉宿主形状的方式可维护：宿主再改形状时，红灯指向真实断点，而不是四个套件各自爆。
3. 校验结论在所有呈现面（工具卡、浏览器队列、文档）说同一句话。

## 阶段总览

| 阶段 | 时间口径 | 主题 | 完成标志 |
| --- | --- | --- | --- |
| I 立即 | 已完成（2026-12-13） | 缺陷修复 + 门控对齐 | P32 / P33 落地；`transfer` 187 项、`tool-schemas` 183 项全绿 |
| S 短期 | 1–2 周 | 真机补证与发布切分 | 真机下载 `verify` 往返一次成功；本批独立成提交 |
| M 中期 | 1–2 个月 | 校验抽象与测试支撑收敛 | 两侧取值入口唯一；宿主形状替身收进 `tests/support/` |
| F Future | 按需求触发 | Future Roadmap | 各条自带触发条件，见下 |

## 立即（已落地，2026-12-13）

| # | 项 | 落点 |
| --- | --- | --- |
| I1 | 校验按方向取「实际写入的两侧」：上传（本机源 → 远端实际目标）、下载（本机实际目标 → 远端源）；rename 冲突校验实际发布的新路径；`skip` 不搬动、不校验、结论里明说 | `lib/transfer/transfer.js` 的 verify 连线；`tests/transfer-smoke.mjs` 下载 / 上传 rename / skip 三组断言 |
| I2 | 工具卡呈现校验结论与跳过原因：`(sha256 verified)` / `(unverified: 原因)` / `— skipped: 原因`；`verify` 参数描述补齐 skip 与树 packed 模式的事实 | `lib/surface/tools.js` 的 `transferTool` |
| I3 | 四个门控套件对齐 0.3.0-rc.1 形状 | `tests/lifecycle-smoke.mjs`（路由清单补全量）、`tests/local-changes-remote-smoke.mjs`（`ByteWindow` 改名导出）、`tests/client-chunk-smoke.mjs`（staticModules registration 数组、isolation 标志、`loadBundleImpl`、initialUrl）、`tests/projection-real-smoke.mjs`（effect 双改「函数 + thenable」两性对象） |
| I4 | 校验替身改 `sha256Engine`：按 `shellQuote` 自己的规则反解引号，含单引号的路径不再 match 失败成误导性的「文件不存在」；`verifyTransfer` 不再接收用不上的 `direction`（方向是调用方的事实，重推导正是原 bug 的回归路径） | `tests/transfer-smoke.mjs`、`lib/transfer/transfer.js` |

## 短期（1–2 周）

- **S1 真机下载 `verify` 往返**。`transfer-smoke` 全用替身；历史上传输校验只在真机上验过**上传**，而这次抓到的缺陷恰恰在下载方向。下载一个带 `verify: true` 的文件到真机，确认 `(sha256 verified)` 端到端成立，并补进 `docs/manual-test-checklist.md`。这是发版前该有的最后一格证据。
- **S2 提交切分与版本决策**。升级兼容、超时分类、本次审查修复三批工作先后叠进同一个工作树，与在途的客户端 / 协议改动混在一起；合进一个发布说明会互相稀释。建议按批次切成独立提交再谈版本号（当前包版本仍停在 0.4.2，而 0.3.x 双代兼容已具雏形——`host-shapes` 按代次找表、UPSTREAM-1 按代次放宽）。版本归属是用户决策，本文只立门槛。

## 中期（1–2 个月）

- **M1 命名「校验实际写入的两侧」**。抽 `sidesOfTransfer(direction, decision)` 之类的单一入口，把 I1 的连线从「修复处的注释」升格为**有名不变量**；`verifyFileCopy` 只接收「本机侧 + 远端侧」不再自己判断谁是谁。触发条件：下一次有人要动 transfer 冲突 / 校验逻辑时顺手做，不单独立项。
- **M2 测试替身工厂**。`makeThenableDisposer`、staticModules 注册形状、`sha256Engine` 的引号反解这类「替身里的宿主知识」收进 `tests/support/`，四个门控套件共享。避免 0.4.x 重演「每个套件各自钉一套宿主形状、宿主一升级四处爆」。
- **M3 `client-chunk` 套件的构造统一**。测试目标与门控探测各自 `new ClientModuleSystem(...)` 一处，参数形状应共享同一工厂，防止两处对新形状不同步。

## Future（触发条件出现才立项）

- **F1 树传输逐文件校验**。packed 模式只校验整包 tar 归档；一次 `exec` 批量 `sha256sum` 比清单可给出逐文件结论。触发：用户报告「大目录里单个文件坏了但整包校验通过」这类问题。
- **F2 校验 digest 参与 resume 身份**。断点续传的 `sourceIdentity` 只有大小 + mtime（秒粒度），同秒改写会误判「同一文件」；上一次 `verify` 算出的 digest 正好可以留给 resume 比对。触发：resume 语义下一轮动工时。
- **F3 宿主形状版本表**。四个门控套件各自把 0.3.0 内部形状钉死在断言里，宿主 0.4 再改形状会再次假红。先例已在：`lib/core/host-shapes.js` 的投影代次表、`projection-real` 的 LEGACY 分支。把「按代次找形状」收敛成一张表 + 一个探测入口，门控断言从表里读期望。触发：宿主 0.4 形状变化真的发生，或第三个套件需要按代次分叉。
- **F4 共享 `describeVerification`**。浏览器队列文案、工具卡 render、测试替身三处各写一遍「verified / unverified 是什么意思」；抽出共享后语义只改一处。触发：校验文案下一次要改时。
- **F5 0.3.x GA 跟踪**。`projection-real` 第一组断言按设计会在上游修掉 `refine(isAbsolute)` 缺陷时变红；届时按文件里的 `DELETE_THE_WORKAROUND` 记号删 UPSTREAM-1 对应分支，而不是改断言迁就。

## 测试建议（未做项）

| 项 | 为什么还欠着 |
| --- | --- |
| 真机下载 `verify` 端到端 | S1 的全部内容；替身证明不了「远端真有 sha256sum 且路径真对」 |
| 0 字节文件 + `verify` | 空 digest 两边都是 `e3b0c44…`，理应通过；没有断言钉住「空文件不算失败」 |
| 含单引号路径真机往返 | 替身已按 `shellQuote` 反解，真机 `sha256sum '…'\''…'` 的实际行为未验 |
| packed 树 + `verify` 的 render 断言 | render 已显示 mode 字符串，但工具套件没有断言钉住这个呈现 |

## 交接待确认（来自审查，用户拍板）

- 十个在途文件（客户端 / 协议一批）是否需要单独过一遍审查。
- `CHANGELOG` 未发布段的归档版本号与切分方式（S2 的另一半）。
- live 套件（真机门控）当前以什么方式跑、跑在谁的主机上——S1 需要它。
