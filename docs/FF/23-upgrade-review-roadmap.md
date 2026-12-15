# FF/23 · 0.3.x 升级审查：校验修复与后续路线

> 状态：**立即修复已完成**（2026-12-13）；**短期已完成**（S1 真机补证 2026-12-15；S2 被发版事实超越）；**中期已完成**（2026-12-15）；Future 是路线图，不计入完成范围。优先级 **P1**（立即项是已确认的产品缺陷与失效的门控）。复杂度：立即项半天；S 段是发布门槛级小项；M 档各项半天到两天。前置：无——0.3.0-rc.1 的三处形状兼容已在 `CHANGELOG.md` 的「兼容 DSH 0.3.0-rc.1」一批落地。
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
| S 短期 | 已完成（2026-12-15） | 真机补证与发布切分 | 真机下载 `verify` 往返三笔全 `(sha256 verified)`；提交切分被发版超越——兼容与超时各自独立成提交，审查修复随 FF/22 批同行并已随 0.4.3 发布 |
| M 中期 | 已完成（2026-12-15） | 校验抽象与测试支撑收敛 | `sidesOfTransfer` 成为方向→两侧的唯一映射点；替身宿主知识收进 `tests/support/host-doubles.mjs` 与 `tests/support/fake-transfer-engine.mjs`；client-chunk 两处构造共用 `createClientModuleSystem` |
| F Future | 按需求触发 | Future Roadmap | 各条自带触发条件，见下 |

## 立即（已落地，2026-12-13）

| # | 项 | 落点 |
| --- | --- | --- |
| I1 | 校验按方向取「实际写入的两侧」：上传（本机源 → 远端实际目标）、下载（本机实际目标 → 远端源）；rename 冲突校验实际发布的新路径；`skip` 不搬动、不校验、结论里明说 | `lib/transfer/transfer.js` 的 verify 连线；`tests/transfer-smoke.mjs` 下载 / 上传 rename / skip 三组断言 |
| I2 | 工具卡呈现校验结论与跳过原因：`(sha256 verified)` / `(unverified: 原因)` / `— skipped: 原因`；`verify` 参数描述补齐 skip 与树 packed 模式的事实 | `lib/surface/tools.js` 的 `transferTool` |
| I3 | 四个门控套件对齐 0.3.0-rc.1 形状 | `tests/lifecycle-smoke.mjs`（路由清单补全量）、`tests/local-changes-remote-smoke.mjs`（`ByteWindow` 改名导出）、`tests/client-chunk-smoke.mjs`（staticModules registration 数组、isolation 标志、`loadBundleImpl`、initialUrl）、`tests/projection-real-smoke.mjs`（effect 双改「函数 + thenable」两性对象） |
| I4 | 校验替身改 `sha256Engine`：按 `shellQuote` 自己的规则反解引号，含单引号的路径不再 match 失败成误导性的「文件不存在」；`verifyTransfer` 不再接收用不上的 `direction`（方向是调用方的事实，重推导正是原 bug 的回归路径） | `tests/transfer-smoke.mjs`、`lib/transfer/transfer.js` |

## 短期（已完成，2026-12-15）

- **S1 真机下载 `verify` 往返 — 已完成**。经真实工具路径（`ssh_workspace_transfer`）对 `qiyk`（Linux 6.11，`/usr/bin/sha256sum`）下载三笔、全部 `verify: true`：42 字节正文文件、0 字节文件、名字含单引号的 `it's.txt`，三笔结果都是 `(sha256 verified)`；本机侧摘要独立复核与远端 `sha256sum` 参考值逐一相等。手动项已补进 `docs/manual-test-checklist.md`（6.8），「测试建议」表的前三行就此销账。
- **S2 提交切分与版本决策 — 被发版事实超越**。切分建议提出时三批工作尚未提交；其后兼容批（`3f953ee`）与超时批（`69ab41f`）各自独立成提交，审查修复随 FF/22 在途批同行（`0114124`，45 文件），并已随 0.4.3 / 0.4.4 发布上 npm——回拆已不可行也无必要。版本归属已由发布落定：0.4.3 承载兼容与审查修复，0.4.4 承载 `processPath` 会话修复。遗留教训：两个 release 提交只含版本号 bump，v0.4.4 的当版 CHANGELOG 落在 tag 之后一提交，该版 npm 包内更新日志缺当版条目——下一版把 CHANGELOG 并进 release 提交即可自愈。

## 中期（已完成，2026-12-15）

- **M1 — 已完成**。`sidesOfTransfer(direction, {source, target})` 落在 `lib/transfer/transfer-rules.js`：方向→两侧的**唯一映射点**（非法方向抛错），不变量写进 JSDoc；`verifyTransfer` 契约写明两侧由调用方经它决定、自己不判谁是谁（原 `verifyFileCopy` 所指即它）。`tests/transfer-smoke.mjs` 新增 4 条断言直接钉住 upload / download / rename 的两侧映射，套件 191 项全绿。
- **M2 — 已完成（预防性收口）**。落地前探查确认三类替身宿主知识当前各为**单点**（非四处重复），本项按「预先收进共享处」落地：`tests/support/host-doubles.mjs`（`staticModuleRegistrations` / `clientModuleManifest` / `createClientModuleSystem` / `makeThenableDisposer`）与 `tests/support/fake-transfer-engine.mjs`（`unquoteSingleQuoted` / `sha256Engine`，逐字平移保持行为）；`client-chunk` / `projection-real` / `transfer-smoke` 已指向共享实现。lifecycle 与 local-changes-remote 对这三类零命中，无改动。
- **M3 — 已完成**。两处 `new ClientModuleSystem(...)` 统一走 `createClientModuleSystem`，`registrationTarget` 与 `loadBundle` 差异留在各自调用处；真实宿主树（0.3.0）验证 `client-chunk` 33 项、`projection-real` 17 项全绿。

## Future（触发条件出现才立项）

- **F1 树传输逐文件校验**。packed 模式只校验整包 tar 归档；一次 `exec` 批量 `sha256sum` 比清单可给出逐文件结论。触发：用户报告「大目录里单个文件坏了但整包校验通过」这类问题。
- **F2 校验 digest 参与 resume 身份**。断点续传的 `sourceIdentity` 只有大小 + mtime（秒粒度），同秒改写会误判「同一文件」；上一次 `verify` 算出的 digest 正好可以留给 resume 比对。触发：resume 语义下一轮动工时。
- **F3 宿主形状版本表**。四个门控套件各自把 0.3.0 内部形状钉死在断言里，宿主 0.4 再改形状会再次假红。先例已在：`lib/core/host-shapes.js` 的投影代次表、`projection-real` 的 LEGACY 分支。把「按代次找形状」收敛成一张表 + 一个探测入口，门控断言从表里读期望。触发：宿主 0.4 形状变化真的发生，或第三个套件需要按代次分叉。
- **F4 共享 `describeVerification`**。浏览器队列文案、工具卡 render、测试替身三处各写一遍「verified / unverified 是什么意思」；抽出共享后语义只改一处。触发：校验文案下一次要改时。
- **F5 0.3.x GA 跟踪**。`projection-real` 第一组断言按设计会在上游修掉 `refine(isAbsolute)` 缺陷时变红；届时按文件里的 `DELETE_THE_WORKAROUND` 记号删 UPSTREAM-1 对应分支，而不是改断言迁就。

## 测试建议（未做项）

| 项 | 状态 |
| --- | --- |
| 真机下载 `verify` 端到端 | 已验（2026-12-15，`qiyk` 三笔 `(sha256 verified)`） |
| 0 字节文件 + `verify` | 已验（2026-12-15，两侧同为 `e3b0c44…` 判 verified） |
| 含单引号路径真机往返 | 已验（2026-12-15，`it's.txt` 的远端哈希命令未 match 失败） |
| packed 树 + `verify` 的 render 断言 | 仍欠：render 已显示 mode 字符串，但工具套件没有断言钉住这个呈现 |

## 交接待确认（来自审查，用户拍板）

- **仍开放**：十个在途文件（客户端 / 协议一批）是否需要单独过一遍审查——该批已随 `0114124` 进 HEAD 并随 0.4.3 发布，是否补审由用户定。
- **已落定**：`CHANGELOG` 未发布段的归档版本号与切分方式——0.4.3 / 0.4.4 已发布，当版条目分别在 `0114124` 与 `20b3389`。
- **已答**：S1 的真机条件——不需要跑 live 套件，直接经真实工具路径（`ssh_workspace_transfer`）在 `qiyk` 上验，2026-12-15 完成。
