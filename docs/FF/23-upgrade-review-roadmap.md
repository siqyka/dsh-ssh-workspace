# FF/23 · 0.3.x 升级审查：校验修复与后续路线

> 状态：**立即修复已完成**（2026-12-13）；**短期已完成**（S1 真机补证 2026-12-15；S2 被发版事实超越）；**中期已完成**（2026-12-15）；**Future F2–F5 已完成**（2026-12-16，F1 未立项；未做与待拍板项归入 [24-open-items.md](./24-open-items.md)）。优先级 **P1**（立即项是已确认的产品缺陷与失效的门控）。复杂度：立即项半天；S 段是发布门槛级小项；M 档各项半天到两天。前置：无——0.3.0-rc.1 的三处形状兼容已在 `CHANGELOG.md` 的「兼容 DSH 0.3.0-rc.1」一批落地。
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

## Future（F2–F5 已完成，2026-12-16；F1 未立项）

- **F1 树传输逐文件校验**。未立项：packed 模式仍只校验整包 tar 归档；一次 `exec` 批量 `sha256sum` 比清单可给出逐文件结论。触发条件（用户报告「大目录里单个文件坏了但整包校验通过」）未出现。
- **F2 — 已完成**。digest 参与 resume 身份：双侧 digest 在场即权威（同秒等长改写判变化、digest 相等时身份不同也放行），缺任一侧回退 `size:mtime` 身份比较；无记录的满长暂存不再直接发布（full-size 早退移到身份/digest 检查之后）。落地时与原文的一处**有意偏差**：原文设想「复用上一次 verify 算出的 digest」，但 sidecar 成功即删、跨成功持久化会留永久垃圾，改为每次 `resume && verify` 尝试在 staging 起点计算源 digest 写进本次 sidecar（代价是每次尝试多一次源全文读，仅双开关同开时发生）。浏览器侧收口：kernel 的 probe 与每个块携带源 SHA-256、final 复用缓存值，首次上传请求形式不变。验证：七套件 0 failed、真机 `transfer-retry` 8/8（真实 socket 断线续传）。
- **F3 — 已完成（探查修正前提）**。落地前探查修正：真正钉 0.3.0 宿主内部形状的门控套件只有 `client-chunk` 与 `projection-real` 两个——`lifecycle` 钉的是插件自有工具/路由表，`local-changes-remote` 钉的是插件导出的 `ByteWindow`，都不随宿主升级假红。落地内容：`HOST_GENERATIONS`（0.3.0 `viewCells` / 0.2.x `registrations`，只收已证明字段）与 `detectHostGeneration` 收敛散落三处的代次知识（host-shapes 投影行、`patch-projection` 的表序、`projection-real` 的 LEGACY 判定）；`projection-real` 的「无 `viewCells` 即当 0.2.x」**负向推断**改为探测——两表皆无或注册表非对象报 `unprobeable` 并整件 SKIP，宿主 0.4 若改形状不再错走旧分支。验证：真树 `projection-real` 17/17（`[generation: 0.3.0 viewCells]`）、`host-shapes` 42→50、变异自证红→绿。
- **F4 — 已完成（探查修正范围）**。落地前探查修正：原文「三处各写一遍」实为**两处运行时文案 + 一层产端契约断言**，且无构建约束下浏览器（非 ESM、loader 只服务 `lib/client/`）与 Node 侧共享单一实现不可行。按「修真实语义分歧 + core 归一 + 契约测试」落地：① 浏览器缺省原因不再误称「宿主没有 SHA-256 工具」（false 也可能来自 mismatch 或哈希失败）；② packed 的 `verification` 归一为真实原因句，`(unverified: archive)` 不再可能出现；③ 浏览器新增 skipped 分支，跳过原因不再丢；⑤ 递归树下载 JSON 透传校验字段。归一函数 `classifyTransferVerification` 落在新建 `lib/core/transfer-verification.js`（`shared.js` 只收 3+ 调用者的单表达式叶子，校验分类不属此类）。契约套件 `transfer-copy-smoke`（64 项）把同一组样本喂 core、真实浏览器 bundle 与工具卡 render，三方判定类别一致；工具卡英文输出不变。验证：真树 `client-chunk` 33/33、`client-map` / `client-deps` 绿、变异红→绿。
- **F5 — 已核实（无可构建内容）**。2026-12-16 真树重跑 `projection-real` 17/17，断言明示 UPSTREAM-1 仍 load-bearing、上游 `refine(isAbsolute)` 未修；保持信号跟踪，上游修好时按 `DELETE_THE_WORKAROUND` 记号删分支。

## 测试建议（未做项）

| 项 | 状态 |
| --- | --- |
| 真机下载 `verify` 端到端 | 已验（2026-12-15，`qiyk` 三笔 `(sha256 verified)`） |
| 0 字节文件 + `verify` | 已验（2026-12-15，两侧同为 `e3b0c44…` 判 verified） |
| 含单引号路径真机往返 | 已验（2026-12-15，`it's.txt` 的远端哈希命令未 match 失败） |
| packed 树 + `verify` 的 render 断言 | 已钉（2026-12-16，F4：packed `verification` 归一为真实原因句，`transfer-copy-smoke` 64 项三方判定类别一致，工具卡 render 不再可能显示模式名） |

## 交接待确认（来自审查，用户拍板）

- **已落定**：十个在途文件（客户端 / 协议一批）已于 2026-12-18 补审完毕——只审不改；范围锁定为 `unfoldRemoteSpelling` 批十文件，三套件实跑全绿，无阻断 / 高风险缺陷，发现另记 [24-open-items.md](./24-open-items.md)「D1 审查发现」。
- **已落定**：`CHANGELOG` 未发布段的归档版本号与切分方式——0.4.3 / 0.4.4 已发布，当版条目分别在 `0114124` 与 `20b3389`。
- **已答**：S1 的真机条件——不需要跑 live 套件，直接经真实工具路径（`ssh_workspace_transfer`）在 `qiyk` 上验，2026-12-15 完成。
