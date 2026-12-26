# FF/39 · 传输完整性校验（候选 C15）

> 状态：已在 ff-26 分支完成（2026-12-25），未随 0.4.8 发布。复杂度：中。前置：无；CI 已显式安装 `unzip`。
> 来源：[FF/24 候选 C15](./24-open-items.md)。任务书标题保留 `FF/39` 编号以便追溯，文件名按约定加 `O` 前缀表示已实施。

## 背景

目录传输会生成本地 tar/zip 流；`src/transfer/archive.js` 手写 ZIP 本地头、data descriptor、中央目录和 ZIP64 字段。测试目前用 Python `zipfile` 等外部读者验证部分输出，但 data-descriptor 的签名/CRC/大小字段、以及系统 `unzip -t` 的完整性检查还没有被稳定钉住。候选要求补这些测试，并把外部读者校验纳入 CI 可见的路径。

## 目标

1. 补 ZIP data descriptor 的测试：bit 3、可选签名 `0x08074b50`、CRC/压缩大小/原始大小，含 ZIP64 的 8 字节字段。
2. 用系统 `unzip -t` 和 Python `zipfile` 作为独立读者验证生成的 ZIP；CI 中不能因为缺工具而静默跳过。
3. 扩展反向验证脚本，确认删掉关键校验/写入逻辑会让套件变红。

## 关键设计决策

1. **测试自己解析本地头与 descriptor，不只调用 writer。** 断言本地头标志位、descriptor 签名（有/无两种合法形状）、CRC32、压缩/原始大小，以及 ZIP64 时字段宽度；这样 writer 与测试不是自证。
2. **外部读者是第二道证据。** 继续用 Python `zipfile` 读取条目并校验 CRC；新增系统 `unzip -t`。本地缺 `unzip` 时 SKIP 并写明原因；CI 环境（`CI=true`）缺 `unzip` 必须 FAIL，避免 CI 里悄悄跳过。
3. **签名是可选的，读取不能假设一定有。** ZIP 规范允许 descriptor 不带签名；测试要覆盖带签名和不带签名两种形状都能被独立读者接受。writer 仍按现状写签名，是否改成可配置不在本期。
4. **ZIP64 不能靠分配 4 GiB 文件来测。** 用 `localHeader` / `dataDescriptor` 的单元输入直接构造 zip64 形状，断言 8 字节字段和哨兵值；再用小文件走完整 `zipStream` 与外部读者。
5. **CI 只做确定性校验，不跑变异。** `scripts/reverse/reverse-verify-archive.mjs` 仍手动运行，不进 CI；CI 通过 `npm test` 运行 `archive-smoke` 中的外部读者断言。若 CI 缺 `unzip`，先补安装步骤或让测试明确失败，不能跳过。
6. **不把「TCP/SFTP 有完整性」当成端到端校验。** 本期只补 ZIP 格式和外部读者验证；传输层的 SHA-256 `verify` 已有，别重复造一套，也不新增网络协议。

## 复用

`src/transfer/archive.js` 的 `crc32Update`、`localHeader`、`dataDescriptor`、`centralHeader`、`zipStream`、`zip64Extra`；`tests/transfer/archive-smoke.mjs` 的 Python `zipfile` 用例；`scripts/reverse/reverse-verify-archive.mjs`；`.github/workflows/ci.yml`；`src/transfer/transfer.js` 的现有 `verify`（不重复实现）。

## 改造

1. `tests/transfer/archive-smoke.mjs`：增加 data descriptor 字节级断言（带/不带签名、CRC、大小、bit 3）；增加 ZIP64 descriptor 形状断言；保留并扩展 Python 读取；增加 `unzip -t` 外部读者校验。
2. `scripts/reverse/reverse-verify-archive.mjs`：增加至少一个针对 descriptor 签名/CRC/大小字段的变异，要求 `archive-smoke` 变红；还原后变绿。
3. `.github/workflows/ci.yml`：确保 CI 环境有 `unzip`；没有则在安装步骤补上，或让测试在 `CI=true` 下明确 FAIL。
4. 文档：`docs/architecture.md` 的传输/归档段；`docs/development.md` 的套件说明；`CHANGELOG.md`。

## 实施步骤

1. 先写字节级 descriptor 用例，确认当前 writer 的输出形状；写 `unzip -t` 用例，记录本地/CI 的工具可用性。
2. 补 ZIP64 单元用例；确保不实际分配超大文件。
3. 扩展 Python `zipfile` 校验；在 CI 中验证 `unzip` 一定存在。
4. 扩展反向验证脚本，手动运行确认 RED/GREEN。
5. 更新文档，跑 `npm run check` 和 CI 等价命令，提交。

## 约束

- 不实际创建 4 GiB 以上测试文件；ZIP64 用单元字节构造。
- 不修改 DSH 宿主源码，不新增运行时依赖。
- 不把外部工具缺失说成通过；本地 SKIP 必须写明，CI 不能 SKIP。
- 不重复实现传输层 SHA-256 verify；本期只补归档格式校验。
- 变异脚本不进 CI，避免在 CI 改写源码。

## 验收标准

- 生成的 ZIP 中，每个文件条目 bit 3 置位，descriptor 含正确 CRC/压缩大小/原始大小；带签名与不带签名的合法形状都有测试。
- ZIP64 条目的 descriptor 字段宽度和哨兵值被单元测试钉住。
- Python `zipfile` 与系统 `unzip -t` 都能无错误读取生成的 ZIP；CI 中缺少 `unzip` 不会静默通过。
- 反向验证脚本对 descriptor 关键字段的变异能让 `archive-smoke` 变红，还原后变绿。
- 相关套件和 `npm run check` 全绿。

## 风险

- **平台工具差异**：Windows 可能没有 `unzip`；本地 SKIP 可以，但 CI（ubuntu）必须有。文档要写明安装/验证方式。
- **ZIP64 单元测试与真实流不一致**：单元输入构造的字段可能和 `zipStream` 实际路径不同；至少用一个小文件走完整流，再用外部读者验证。
- **签名可选性**：测试要接受两种合法 descriptor；不要把「必须带签名」写成读取方的硬要求。

## 明确不做

- 不做 ZIP 加密、压缩算法扩展或流式解压。
- 不做传输层新的哈希算法或端到端协议。
- 不做变异脚本的 CI 化。
- 不做 tar 格式的新解析器（已有外部读者与 fixture 覆盖）。

## 附：关键位置（行号会漂，按函数名找）

- ZIP 写入：`src/transfer/archive.js` 的 `localHeader`、`dataDescriptor`、`centralHeader`、`zip64Extra`、`zipStream`、`crc32Update`。
- 测试：`tests/transfer/archive-smoke.mjs`。
- 反向验证：`scripts/reverse/reverse-verify-archive.mjs`。
- CI：`.github/workflows/ci.yml`。

## 实施结果（2026-12-25）

- `tests/transfer/archive-smoke.mjs`（128 → 159 项）：新增 data descriptor 字节级断言（bit 3、本地头 CRC/大小置零、`0x08074b50` 签名、CRC/大小与源字节及中央目录一致、非 ZIP64 16 字节、紧接下一本地头或正中中央目录）、ZIP64 形状（版本 45、24 字节描述符、8 字节大小字段与 `0xffffffff` 哨兵，不创建大文件）、剥离可选签名后的合法描述符由 Python `zipfile` 读取通过、多文件完整 ZIP 经 Python `zipfile.testzip()` 与逐条 sha256 核验、系统 `unzip -t` 外部校验。本机无 `unzip` 时明确 `SKIP`（套件记 partial），`CI=true` 下缺 `unzip` 直接 FAIL（本地已用 `CI=true` 实测确认会 FAIL）。
- `scripts/reverse/reverse-verify-archive.mjs`：把过时的 `lib/transfer/*` 变异目标改为测试实际读取的 `src/transfer/*`，浏览器 mutation 对齐到 `src/client/<part>/` 的真实源码锚点；新增 4 个 data descriptor 变异（丢签名、错 CRC、错压缩大小、去掉 bit 3）。实跑 **24/24 变异全部 RED** 且还原后无 UTF-8 损坏。
- `.github/workflows/ci.yml`：在 `npm test` 前增加确保 `unzip` 存在的步骤（`command -v unzip || (sudo apt-get update && sudo apt-get install -y unzip)`）。
- 未改动 `src/` 运行时逻辑；传输层 SHA-256 `verify` 保持不变。文件 `tests/transfer/archive-smoke.mjs` 因把字节布局断言与外部读者集中在同一扁平套件超过 1000 行软上限（约 1179 行），按职责边界保留在一处。
