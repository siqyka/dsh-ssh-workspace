# FF/21 · 本地文件夹拖入远端文件树（递归展开上传）

> 状态：已在 ff-batch1 分支完成（2026-12-26），未随 0.4.8 发布。优先级 **P1**。复杂度：低。前置：无。
> 对应现行为：[docs/features.md](../features.md) 的「从系统拖入文件」一行（今天文件夹整批拒绝）。

## 背景

右侧「文件」树已经能接收系统拖入的**文件**并上传，但拖入**文件夹**会被整批拒绝（`splitDroppedFolders`，注释写着 "v1 does not walk directories"）。用户要的是把本地一个目录拖进远端工作区，远端得到同一棵树。

可行性调查的结论是：**服务端一行都不用改，缺的只是浏览器端的一层「目录遍历 + 相对路径」**。`POST /upload-chunk` 收的是任意 `remotePath`，落盘前先过挂载根围栏、再 `sftpMkdirp(父目录)`、再「暂存 + rename 原子发布」，单文件 1 GiB 上限与冲突策略都已具备。也就是说「往 `/a/b/c.txt` 上传」这条链路今天是通的，只是浏览器从来没有送过带子目录的路径。

## 现状：一次拖入今天走过的四段路

1. **接住**：document 级捕获的 `onDrop`（`src/client/entry/index.js`）→ `filesTransferOf` 判断 `types` 里有 `Files` → `osDropPlan` 解析落点（目录行自身 / 文件行父目录 / 展开目录内的嵌套空白 / 树体空白与树头归根；树体内 `preventDefault + stopPropagation`，宿主拿不到这次拖放）。
2. **分拣**：`splitDroppedFolders`（`src/client/kernel/index.js`）用 `item.webkitGetAsEntry()?.isDirectory` 把文件夹挑出来直接拒绝，只把文件交给下一步；文案 `osdrop.folders` / `osdrop.foldersSkipped`（`src/client/locale/index.js`）。
3. **入队**：`enqueueUploads`（`src/client/entry/index.js`）把每个 `File` 变成一条队列项，`remotePath = dir + '/' + file.name`——**只有文件名，没有相对路径**。
4. **上传**：`runUploadJob` → `postFileInChunks`（`src/client/kernel/index.js`）→ `POST /upload-chunk` → `writeUploadChunk`（`src/routes/transfer-bytes.js`）：`fenceUploadTarget` → `sftpMkdirp(父目录)` → 写暂存 → `sftpPublishRename`。

## 目标

拖入文件夹 = 递归展开成「目录」和「文件」两组：文件走现有队列，目录用现有 `/mkdir` 补齐（含空目录），**相对路径保留**——把 `src/` 拖进 `/app`，远端得到 `/app/src/**`，而不是把 `src` 里的文件平铺进 `/app`。

## 关键设计决策

1. **不改协议：把相对目录塞进 `path`，`name` 只放基名。** 上传路由要求 `name` 是单个路径段（含 `/`、`\`、`.`、`..` 一律 400），而 `path`（父目录）没有额外限制。所以每个文件送 `path = 目标目录 + '/' + 相对目录`、`name = file.name`。单段校验因此原样保留，围栏与 `mkdirp` 语义不变，服务端零改动。
2. **目录先建、文件后传。** 遍历时收集目录项：只有**没有任何文件后代**的目录需要显式 `/mkdir`（非空目录的父链由 `sftpMkdirp` 顺手建），按深度升序建，`409` 视为已存在而忽略。
3. **`webkitGetAsEntry` 是唯一入口，`readEntries` 必须循环到空。** 该 API 已经在拒绝逻辑里用了；`FileSystemDirectoryReader.readEntries()` 在 Chromium 一次最多回 100 条，**不循环就是静默截断**——这是整件事里最容易踩的坑。
4. **上限在遍历中判，整批拒绝而不是截断。** 成员上限 20,000（与 `src/transfer/packed.js` 的 `PACKED_MAX_MEMBERS` 对齐），单文件 1 GiB（沿用 `DEFAULT_MAX_BYTES`，超限文件由现有 `splitOversizeFiles` 一次列全）。超了就说清楚拖的是个多大的树，不传一半。
5. **冲突沿用「覆盖」。** 上传的既有语义是覆盖；目录因此是「逐文件合并」。第一阶段不做目录级的「合并 / 取消」确认，但提示行必须写明「同名文件按覆盖处理」，否则用户会以为拖进去的是一份新拷贝。
6. **队列先不分组。** 方案 B（把目录折成一条队列项）会逼着队列状态机开一层嵌套，暂停/重试的语义都要重新定义。第一步只加一条聚合提示（「已加入 N 个文件」）并复用浮层既有的聚合进度环；3,000 条队列行是已知的体验问题，实测难用再进第二步。

## 复用

传输队列（暂停 / 取消 / 重试 / 断点续传 / 超限预检）、`POST /upload-chunk`、`POST /mkdir`、挂载根围栏、原子发布与暂存清理、`osDropPlan` 的落点判定、树内 `stopPropagation`。

## 改造

1. `src/client/kernel/index.js`：新增 `walkDroppedTree(items)` → `{ files: [{ file, relPath }], dirs: [relPath], unreadable: [names] }`，替换 `splitDroppedFolders` 的调用点；普通文件项的 `relPath = file.name`。`webkitGetAsEntry` 缺失或返回 `null` 时退回旧行为（当作单个文件）。
2. `src/client/entry/index.js`：`queueTreeUploads(alias, dir, files, folders)` 改为先针对空目录调 `API.mkdir`（失败按 409 忽略、其余按批次提示），再把 `{file, relPath}` 交给 `enqueueUploads`；`enqueueUploads` 的 `remotePath` 由 `dir + '/' + relPath` 拼（`dir === '/'` 时不出现 `//`）。
3. `src/client/kernel/index.js`：`postFileInChunks(alias, dir, file)` 里的 `base = { alias, path: dir, name: file.name }` 由调用方传入算好的相对目录与基名，函数本身不再假设「dir 就是最终父目录」。
4. 文案（`src/client/locale/index.js` 中英两份）：`osdrop.folders` 改成「已展开 {n} 个文件夹」，`osdrop.foldersSkipped` 改成「跳过 {names}（{reason}）」，新增「正在展开本地目录…」与成员上限的拒绝文案。
5. 文档：`docs/features.md` 的「从系统拖入文件」一行改写（文件夹不再是拒绝项），`docs/ui.md` 的「从系统拖入文件上传」一节补目录语义、上限与覆盖提示。

## 实施步骤

1. `tests/client/tree-os-drop-smoke.mjs` 先加 fake entry 树（directory reader 分批返回），写这几条：嵌套文件夹 → `relPath` 保留；空目录 → 恰好一次 `/mkdir`；超成员上限 → 整批拒绝且不入队；部分文件超 1 GiB → 一次列全；树外拖入仍归宿主。**先让它们红。**
2. 实现 walker 与传参改造，`node --check` 三条文件。
3. 真机：拖一个含子目录、空目录、同名文件的本地目录进远端工作区——`find` 结果与本地逐字节一致、空目录存在、队列条数对、拖入中途取消不留 `.dsh-up-*`。
4. 反向验证至少 2 处（去掉 `relPath` → 文件落平；去掉空目录 `mkdir` → 空目录消失），`node scripts/check/doc-numbers.mjs --check`、`node scripts/check/lint.mjs`，CHANGELOG 记一条。

## 约束

- 只在树内接管；`osDropPlan` 返回 `null` 时仍把拖放交还宿主（树外的附件行为不能变）。
- 本地工作区继续明确拒绝：本地目录树的上传语义不由插件自建（宿主文件树拥有本地写）。
- 不跟随符号链接（拖放 API 不暴露链接，目录项一律当目录展开）。
- 不新增远端依赖，不发 tar 流：HTTP 通道只走现有的分片上传。

## 验收标准

- 拖 `src/` 进 `/app`：远端 `/app/src/**` 与源逐文件一致（大小 + 内容），空目录也在。
- 3,000 个文件、一个 1.5 GiB 文件、一处只读目录：各自给出明确拒绝或跳过提示，**没有半截文件**（暂存清理干净）。
- 拖入本机工作区仍拒绝；树外拖放仍归宿主。
- `tests/client/tree-os-drop-smoke.mjs` 旧断言全绿 + 新用例全绿；`npm run check` 全绿。

## 风险

- **`readEntries` 分批**：不循环到空数组就静默丢文件，且丢的是「第 101 个以后」，很难在人工测试里撞到——必须用例钉住。
- **大目录遍历期间没有反馈**：遍历完成前队列是空的，用户会以为拖放没生效 → 需要可见的「正在展开」状态。
- **覆盖语义**：把 `src/` 拖进已有 `src/` 等于静默合并覆盖。提示必须写明；若用户要求「不覆盖」，那是冲突策略的扩展，另开任务。
- **浏览器差异**：`webkitGetAsEntry` 是事实标准（Chromium / Firefox / Safari 都有）；`getAsFileSystemHandle` 只有 Chromium，不能作为主路径。

## 明确不做

- **方案 B**：目录折成一条队列项、内部串行。队列状态机要开嵌套层，暂停是暂停当前文件还是整批、重试是否重算冲突都要重新定义，等方案 A 实测后再决定。
- **保留 mtime / 权限**：浏览器 `File` 只有 `size` / `lastModified`，远端 mtime 由上传时刻决定，不要假装能保留。
- **复用服务端 `uploadTree`**：那是「本机路径 → 远端」的通道（`src/transfer/transfer.js`），浏览器手上只有 `File` 对象，没有可传的路径。

## 附：关键位置（行号会漂，按函数名找）

- 拖放接住与落点：`src/client/entry/index.js` 的 `onDrop`；`src/client/kernel/index.js` 的 `filesTransferOf`、`osDropPlan`、`OS_TREE_SELECTOR` / `OS_PAGE_SELECTOR`。
- 分拣：`src/client/kernel/index.js` 的 `splitDroppedFolders`、`dropFolderNames`。
- 入队与上传：`src/client/entry/index.js` 的 `enqueueUploads`、`runUploadJob`、`queueTreeUploads`；`src/client/kernel/index.js` 的 `postFileInChunks`、`postUploadChunk`、`UPLOAD_CHUNK_BYTES`。
- 服务端：`src/routes/transfers.js`（`path` + `name` 的校核）、`src/routes/transfer-bytes.js`（`writeUploadChunk`：围栏 → `sftpMkdirp` → 暂存 → 发布）。
- 建目录：`src/routes/entries.js` 的 `mkdirRemoteEntry`、`src/routes/routes.js` 的 `ROUTES.mkdir`。
- 上限：`src/transfer/transfer.js` 的 `DEFAULT_MAX_BYTES`；`src/client/queue.js` 的 `splitOversizeFiles`。
- 测试：`tests/client/tree-os-drop-smoke.mjs`。

## 后续：覆盖语义已被「询问」策略取代（2026-12-13）✅ 已完成

> 状态：已完成（2026-12-13），不属于本任务主体的目录遍历上传；本任务主体已于 2026-12-26 在 ff-batch1 分支完成。

「风险」里预留的冲突策略扩展已实施：默认策略改为**先问**（`/transfer-probe` 探测 + 覆盖 / 跳过 / 改名 /
取消对话框，`preferences.transferPolicy` 可改回覆盖），见 `CHANGELOG.md` 的 0.4.3「新增」一节（「同名文件先问，不再静默覆盖」与「设置面板新增『传输』（覆盖 / 询问）」）与
`docs/ui.md` 的「同名文件先问，不默认覆盖」。本文件描述的「同名按覆盖处理」仅在策略切回 `overwrite` 时成立；
那条提示文案（`queue.overwrite` / `queue.ask`）现在跟策略走。
