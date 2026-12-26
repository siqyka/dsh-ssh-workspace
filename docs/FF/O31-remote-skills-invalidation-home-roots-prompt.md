# FF/31 · 远端技能写后即时失效与可选 HOME 根（候选 C6）

> 状态：已在 ff-batch1 分支完成（2026-12-26），未随 0.4.8 发布。原候选任务书（2026-12-25 写成；由用户拍板立项）。复杂度：低到中。前置：无。
> 来源：[FF/24 候选 C6](./24-open-items.md)。对应现行为：远端技能有 5 分钟 TTL 缓存，只在挂载/停用/注册销毁时清；技能根只在会话 cwd 下。

## 背景

`RemoteSkillsProvider` 从会话 cwd 下的 `.dsh/skills`、`.agents/skills` 发现技能，默认关闭、按主机白名单、一层深、64 KiB / 5 s 上限，读取前做 realpath 围栏。发现结果按 `alias + cwd` 缓存 5 分钟；`invalidate()` 已经存在，但只挂在挂载、停用和注册销毁上。

因此，用户在面板或文件树里新建/修改技能后，最长要等 5 分钟才会被看见；同时，登录用户 HOME 下的技能目录无法作为可选根使用。

## 目标

1. 对远端技能根内的写操作（创建、重命名、删除、写文件、上传落盘）完成后立即失效缓存，让下一次查询重新发现。
2. 新增默认空、显式开启的 `remoteUserSkillDirs`，把登录用户 HOME 下的相对目录作为技能根；不开启时行为不变。

## 关键设计决策

1. **失效是精准的，不是每次写都清。** 路由在文件变更成功后调用 `remoteSkills.noteWrite(alias, remotePath)`；provider 解析路径，只有当路径落在该主机当前配置的技能根内时才 `invalidate()`。普通工作区文件写入不触发全量失效。
2. **写后失效不等待 TTL。** `invalidate()` 清空 `cache` 并调用宿主 registration 的 `invalidate()`；下一次 `list()` 重新发现。失败的写操作不失效，因为磁盘没有变化。
3. **HOME 根默认关闭。** 新插件配置 `remoteUserSkillDirs: []`，每项是相对登录用户 HOME 的目录名（例如 `.dsh/skills`）。只接受相对、无 `..`、无通配符的条目；绝对路径和空项被拒绝或忽略并留下诊断。只有 `remoteSkills` 已按主机开启时才生效。
4. **HOME 只用于定位，不作为围栏根。** 每个用户技能目录各自成为允许根；读取和加载仍用 realpath 围栏，目标是该目录本身，不是整个 HOME。这样不会因为 opt-in 就把整个用户目录暴露给技能读取。
5. **HOME 解析一次并缓存。** 首次需要用户根时，通过远端只读探测（例如 `printf '%s' "$HOME"`）取得绝对路径；探测失败时不启用用户根，记录 `complete: false` 或诊断，不静默当成空目录。HOME 结果按连接/别名缓存，重连后可重新探测。
6. **发现顺序保持确定。** 先工作区根（现有 `.dsh/skills`、`.agents/skills`），再用户根；同一层同名冲突按现有排序规则处理，并在诊断里标明来源。

## 复用

`src/surface/remote-skills.js` 的 `RemoteSkillsProvider`、`normalizeRemoteSkillsConfig`、`invalidate`、`list`、`#discover`、`#scanRoot`；`src/index.js` 的 provider 构造与 `ctx.skills.registerProvider`；`src/routes/entries.js`、`src/routes/transfer-bytes.js` 等远端写路由；`src/core/protocol.js` 的路径解析；`assertFencedRealpath` 的读取围栏。

## 改造

1. `src/surface/remote-skills.js`：增加 `userRoots` 配置解析和 `noteWrite(alias, remotePath)`；`list()` 在用户根开启时解析 HOME 并合并根列表；缓存失效逻辑保持单一入口。
2. `src/index.js`：读取 `config.remoteUserSkillDirs`，传给 provider；保持默认空。
3. 路由：给创建、重命名、删除、写文件、上传落盘的成功路径注入 `remoteSkills.noteWrite`；路由层不得 import 引擎重依赖，沿用现有依赖注入方式。
4. 文档与配置：`README.md` 配置表、`docs/architecture.md` 远端技能段、`docs/features.md`、`docs/hosts.md`（若涉及主机白名单说明）、`CHANGELOG.md`。
5. 测试：新增/扩展 `tests/surface/remote-skills-smoke.mjs`：写技能根触发失效、写普通文件不触发、创建/重命名/删除/上传四条路径、TTL 仍生效、用户根默认空、开启后按 HOME 发现、越界路径被围栏拒绝、HOME 探测失败不启用。

## 实施步骤

1. 先写 provider 单元测试：`noteWrite` 的命中/不命中；用户根解析与 HOME 失败；根路径越界。
2. 写路由级测试：在 `.dsh/skills` 下创建/写入后下一次 `list` 能看到新技能；在普通目录写后不失效。
3. 实现 `noteWrite`、用户根配置、HOME 探测与路由注入。
4. 用真实主机验证：修改技能文件后立即刷新；开启用户根后只读到配置目录；关闭后不读 HOME。
5. 更新文档，跑相关套件和 `npm run check`，提交。

## 约束

- 默认行为不变：`remoteUserSkillDirs` 为空时，只读工作区根。
- 不把整个 HOME 加进读取围栏；每个用户技能目录单独作为根。
- 不跟随符号链接越出技能根；`get()` 仍需 realpath 围栏。
- 不因为写文件失败而失效缓存；不把失败说成已刷新。
- 不新增运行时依赖；不改 DSH 宿主源码。

## 验收标准

- 在技能根内新建或修改 `SKILL.md` 后，下一次查询立即看到变化，无需等 5 分钟。
- 在普通工作区文件写入后，技能缓存不被清空。
- `remoteUserSkillDirs` 默认空；配置 `.dsh/skills` 后，登录用户 HOME 下的该目录被发现，且无法读取该目录之外的路径。
- HOME 探测失败时不启用用户根，诊断有记录；关闭配置后不再访问 HOME。
- 相关套件和 `npm run check` 全绿。

## 风险

- **写路由覆盖不全**：远端文件可能通过多条路由落盘（创建、上传、编辑器保存、重命名、删除）。漏掉一条就会出现「有时立即刷新、有时不刷新」。测试要按路由列出，而不是只测 provider。
- **HOME 探测开销**：每次连接多一次只读命令。必须缓存，且只在用户根开启时探测。
- **权限**：登录用户 HOME 可能不可读；探测失败时不能把空列表当成「没有技能」，要留下不完整状态。

## 明确不做

- 不做技能热重载的轮询或文件监视。
- 不做跨主机共享技能目录。
- 不做技能自动安装或从网络下载。
- 不把 HOME 下的所有目录都当技能根。

## 附：关键位置（行号会漂，按函数名找）

- Provider：`src/surface/remote-skills.js` 的 `RemoteSkillsProvider`、`normalizeRemoteSkillsConfig`、`invalidate`、`list`、`#discover`。
- 注册：`src/index.js` 的 `remoteSkills` 构造与 `ctx.skills.registerProvider`。
- 写路由：`src/routes/entries.js`、`src/routes/transfer-bytes.js`。
- 路径与围栏：`src/core/protocol.js`、`assertFencedRealpath`。
