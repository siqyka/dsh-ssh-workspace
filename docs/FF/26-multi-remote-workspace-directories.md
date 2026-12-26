# FF/26 · 路线 B 细化设计：编辑工作区多远端目录与跨根写授权

> 状态：**已实施（ff-26 分支），未随 0.4.8 发布，待真机验收**（2026-12-24 复核并二次收窄范围；同日经源码核验审查修订一轮；同日再按独立复审修订一轮——重做挂载租约的对账闭环与撤挂安全边界、修正面板写路由围栏分层、取消 `setResources` 外层兜底改为启动只读桥接自检、图标改为普通 UI 覆盖而不按 workaround 登记、收紧 `/` 服务端硬过滤并如实写明 realpath 围栏边界）。用户已选路线 B；已在 `ff-26-multi-remote-workspace` 分支实施完成并合并 0.4.8 发版提交，但尚未随 0.4.8 发布，待真机验收 / 发版。
> 基线：设计基线 0.4.7（当前分支已合并 0.4.8 发版提交 `b428d1c`，尚未随 0.4.8 发布），源码在 `src/`（`lib/` 为构建产物，`npm run build` 逐文件生成宿主模块与客户端 chunk）；安装版宿主包为 0.4.0-alpha.1（`dsh/package.json` 的 `version` 已核），本文宿主行号以该版本核验为准（行号会漂，按函数名找）。
> 命题：让「编辑工作区」对话框能并列多个远端目录；**仅对远端工作区**生效——点击「+ 添加文件夹」直接弹出改名后的远程目录选择流程（不做「本地 / 远程」二选一、不做本地与远端混用），远端目录行用自研 `RemoteMarkIcon` 的 CSS 掩码区分，并在不破坏 `workspace-write` 隔离承诺的前提下，支持会话显式授权的跨目录 / 跨主机写。
> 对应索引：[docs/FF/README.md](./README.md)、[24-open-items.md](./24-open-items.md) 候选 C16。

## 一、细化阶段的关键复核（改变了实施面）

初版计划按「宿主所有入口都拒绝 `ssh://`，需要包装 `environments` 并新建授权表」来写。按路线 B 细化、逐条核对宿主源码与插件桥接后，结论必须修正：**在插件已激活的 DSH 进程里，宿主的绝大多数入口经 `src/fs/fs-shim.js` 已经能处理 `ssh://`**，不需要无条件包装 `Environments`，也不需要自建授权表。

依据（`src/fs/fs-shim.js:914-949,970-1024`：`installBuiltinBridge` 替换 `node:fs/promises` 的 `stat`/`lstat`/`realpath`/`open`/`readFile` 等（`BRIDGED` 在 `:48`，不含 `writeFile`/`unlink`/`rename`/`access`，也不含 `node:fs` 同步面），原地替换 `node:path` 默认导出及 `win32`/`posix` 上的 `isAbsolute`/`resolve`/`join`/`relative` 属性，并在 `:1021` 调 `syncBuiltinESMExports()`；在 `src/index.js:561` 于 `ctx.fs` 接管后立即安装）：

| 宿主调用链 | 写的是什么 | 桥接后的真实行为 | 前置条件 |
| --- | --- | --- | --- |
| `dsh-workspace/src/environments.ts:86-97,117-121,167-189` `physicalDirectory` → `realpathNormalize`（`src/paths.ts:53-58`，`fullyQualifiedWorkspacePath` 在 `:16-23`）+ `stat` | `posix`/`win32` 对象属性（`paths.ts:7,20-22`）、命名导入 `stat`（`environments.ts:11`）与 `realpath`（`paths.ts:6`） | `posix.isAbsolute`/`win32.isAbsolute` 因对象原地改属性直接为真（`win32.parse('ssh://…').root` 为 `''`，通过 `root !== '\\' && root !== '/'` 判断）；命名导入靠 `syncBuiltinESMExports()` 更新绑定。`realpathRemote`（`src/fs/fs-shim.js:353-361`）返回词法规范化的 `ssh://<别名>/<路径>`（不拨号、不验存在性）；`statRemote`（:309-322）**有 live 池连接时直接走真实 SFTP、不检查挂载根**，仅离线时要求 `coversMountedRoot` 覆盖并返回合成目录 `stats`、否则抛 `ENOENT`。**`setResources` 与 `unavailable` 因此已能校验 `ssh://` 目录** | 在线时目标是真实存在的目录；离线时须落在已挂载根内（注意离线已挂载时合成 `stats` 不查真实存在性） |
| `dsh-session-environment/src/directories.ts:43-50` `usableDirectories` 与 `follow.ts:21-25` `otherDirectories` | `isAbsolute`、`relative`（`directories.ts:7` 命名导入 `node:path`）；`physicalDirectory` 用 `ctx.fs.resolve`/`stat`/`processPath`（:28-31） | `processPath` 返回 `ssh://` 实际拼写（`src/fs/remote-fs.js:516-521`），与环境里存的规范拼写相等；`relativeRemoteSpelling`（`fs-shim.js:887-907`）跨 alias 返回 `to` 本身（:895），`within`（`directories.ts:16-19`）因 `isAbsolute(rest)` 为真而判「不包含」，不跨主机误判 | 除 `isAbsolute` 外还有：集合去重、`physical === root` 严格相等、排除会话 cwd（`follow.ts:24`）与 `main` 及其子目录、**剔除被其它候选根包含的嵌套根**（`directories.ts:48-49`） |
| `dsh-sandbox-policy/src/index.ts:35-43,225-239,267-284` `registerWritableRoot` | `resolveAdditionalWritableRoots` 在 `:38` 调 `isAbsolute`；`sessionWorkspaceRoot`（:245-252）走 `workingDirectory.get(session)` 并调 `isExecutionWorldPath`（:24-26,249） | 为真，注册成功。`resolve()` 返回 `{ mode, workspaceRoot, additionalWritableRoots?, sessionId? }`（无额外根时**省略该字段**，:228-238）。`dsh-session-environment/src/index.ts:122` 注册根，在 `agent/created`（:235-238）与 `agent/pre-step`（:242-245，仅 `step === 1` 重读环境资源列表，每步重验存在性）刷新进入 `policy.additionalWritableRoots` | 同上；`registerWritableRoot` 本身只校验绝对/无 NUL（:268），目录检查由 `usableDirectories` 做；授权是 runtime-only，resume/fork 后由宿主重注册 |
| 宿主文件工具 → `ctx.fs.writeText` / `editText` | `dsh-tool-fs/src/write.ts:116-124` 与 `edit.ts:123-141`：第 5 参传 `sandbox.resolvePolicy(...)` 的**完整 `SandboxExecutionPolicy`**（本地 `ctx.fs` 路径含 `additionalWritableRoots`） | 已静态确证第 5 参携带完整策略，**无需阶段 0 再猜**；只有远端 exec host 路径在 `dsh-sandbox/src/remote-policy.ts:31-39` 才剥离为 `{mode, workspaceRoot}`（不走本插件 `ctx.fs` 接缝） | 插件自己的 `sessionPolicyOf` 与 `#writeModeOf` 目前把字段裁掉了（见 4.3） |
| `src/patch/patch-sandbox.js:147-159,186-195` `localizePolicy` | 过滤 `additionalWritableRoots` 中的非 `ssh://` 项（:151 保留本地项），仅把本机化后的策略交给 `ctx.sandbox.confine` | 保持正确：`localizePolicy` 返回新对象，**不改 `policy.resolve()` 的结果**；插件写围栏从 per-call policy / `resolve()` 读取 `ssh://` 授权根 | 不变 |

因此初版计划中的四件事重新定性为：

- **「包装 `Environments.setResources` / `unavailable`」→ 取消，改为启动只读桥接自检**：`setResources` 的校验与存储写入绑在原类私有实现里，外层包装在桥接失效时无法靠「先预检再委托原方法」修好它（原方法内部会再次因桥接失效失败）；桥接正常时又根本不需要包装。因此不建兜底补丁模块、不覆盖 `Environments` 方法，只做启动只读自检并把结果显式记入诊断与状态（见 4.4）。
- **「新建会话授权表」→ 取消**：授权根已由宿主 `dsh-session-environment` + `ctx.sandboxPolicy.registerWritableRoot` 维护并进入 `policy.additionalWritableRoots`，且随轮次刷新；主工作量在补插件自己的取值链（见 4.3）。
- **「`workspaceWriteScopeRefusal` 扩成多根」→ 保留并补链**：读取 `policy.additionalWritableRoots` 中的合法 `ssh://` 非根目录项；前置是修复 `sessionPolicyOf` / `#writeModeOf` 取值链（见 4.3）。
- **真正的主工作量变成五块**：①占用 `workspace.dialogs.directoryFlow`（priority `-100`）并基于弹窗 DOM 判断当前编辑的工作区类型（本地委托原生 Factory、远端直弹 `RemoteWorkspaceDialog(mode='add-folder')`、不可判定 fail-closed 报错）；②以 `register: false` 挂载并把目录登记进**服务端内存租约表**，靠**环境 `resources` 对账 + TTL** 回收未保留的附加根（不碰 `disableRoot`/store 停用标记），并做安全的启动恢复（见 4.2）；③远端文件夹行用 `RemoteMarkIcon` 的 CSS 掩码区分（普通 UI 覆盖，非 workaround，见 4.5）；④写围栏读取 `additionalWritableRoots`（含 `/` 硬过滤与取值链修复，见 4.3）；⑤启动只读桥接自检与失效诊断（见 4.4）。

## 二、路线 B 的范围与不变量

1. **不改 DSH 源码、不注册第二个服务**；不包装或覆盖 `Environments` 的任何方法（含兜底），桥接健康由启动只读自检确认并显式报告（见 4.4）。
2. **一个会话仍只有一个执行世界**：cwd 决定 shell / subprocess / terminal / PTC 落在哪台主机；文件工具可按会话授权跨根、跨主机读写。命令不因文件授权而跨主机漂移（宿主本地沙箱 ACL 同样不跨 SSH，`localizePolicy` 继续把远端根挡在本机 ACL provider 之外）。
3. **路径拼写即身份**：所有存储、回调、授权比较用实际拼写 `ssh://<别名>/<绝对路径>`；`ssh://<别名>@/<绝对路径>` 仅作界面展示，不进入 `onPicked` 或环境 `resources`。
4. **挂载根 ≠ 会话授权根**：部署挂载根是可达性集合（`src/fs/remote-fs.js:1203-1246`，扁平 `Set<string>`，无父子层级/引用计数/owner），会话授权根是 `policy.workspaceRoot` 加非 `/` 的 `ssh://` `additionalWritableRoots`；`workspace-write` 的词法范围判定只认后者，不把「能挂载」当成「可写」。
5. **三道围栏 fail-closed**：停用 → 模式（含 `workspace-write` 范围判定）→ 挂载根；词法判定在前，`realpath` 挂载围栏在后（`#publish` 的 `assertFencedRealpath` 现状只校验「解析后仍在挂载根 + 同机 `/tmp` 内」，见 4.3 的已知边界）。不能用修改 `sandboxPolicy.resolve()` 来放宽（`src/patch/patch-sandbox.js:47-55`）。
6. **附加挂载根有明确归属与生命周期**：`register: false` 挂载只存在于进程内存；**只有带租约登记的内存根才进入本方案的回收对账**，绝不扫 `roots` 去撤「所有非登记根」（避免误伤 `ssh_workspace_mount` 工具挂的根），回收只调用 `router.removeRoot`、绝不调用 `disableRoot` 或 `entryStore.disableWorkspace`（见 4.2）。
7. **范围收窄（用户拍板）**：
   - **本地 / 远端文件夹混用先不做**；本方案只向远端工作区追加远端目录，所有资源都是 `ssh://` 实际拼写。
   - **「+ 添加文件夹」的本地 / 远程二选一菜单先去掉**（宿主没有该菜单样式可复用，本方案也不引入）。
   - **本地工作区不干涉**：点击其「+ 添加文件夹」委托宿主原生 `directory.browser` Factory 流程，不弹远端选择器。
8. **明确不做**：改 DSH 源码、接管 `dsh-experimental-worktree` 的本机检出、把部署级挂载根整体纳入 `workspace-write`、写 `~/.ssh/config`、顺带改变面板条目路由或 `/upload` 路由既有的权限门边界（见 4.6，只如实记录）。

## 三、端到端流程（添加一条远端目录）

```
[用户点「+ 添加文件夹」]
  → EditProjectDialog 渲染 slot 'workspace.dialogs.directoryFlow'（flowOwner）
    （插件以 priority = FLOW_PRIORITY = -100 占用；宿主默认占用方 priority 0）
  → 常驻占用方组件在 useEffect 中按弹窗 DOM 判定当前编辑工作区来源（首 render 返回 null 占位）
      ├─ 本地工作区（目录行 title 均非 ssh://）：
      │    renderFactorySlot('directory.browser', {open, busy, onPicked, onCancel, onError}, {fallback})
      │    委托宿主原生 Factory 流程；factory 缺失时回退 localFlow()/makeLocalPicker(ctx).pick()
      ├─ 远端工作区（任一目录行 title 以 ssh:// 开头）：
      │    直接打开 RemoteWorkspaceDialog(mode='add-folder'，标题「添加远程文件夹」，无名称输入框)
      │    → 选已连接 SSH 主机 → 浏览远端目录（选目录，writable !== true 不可提交）→ 确认
      └─ 身份不可判定（空列表或 DOM 结构取不到目录行）：在 effect 中调一次 onError('无法识别工作区类型')
         （宿主 failFlow 会关闭 flow 并在编辑弹窗显示错误；不在 render 体里调 onError）
  → 生成/复用本次弹窗的 leaseToken；调 POST /api/dsh-ssh-workspace/mount
    带 { alias, remotePath, register: false, leaseToken }（不带 title）
    → 路由先 SFTP stat 验目录（拨号，离线/凭据错/目录不存在在此失败）→ router.addRoot
    → 服务端在内存租约表 extraDirLeases 记录该 leaseToken 对 canonical 路径的持有
    （若目录已被某父根覆盖也仍 addRoot 自己的规范拼写并登记租约，防父根后续被撤）
      ├─ 失败：留在 RemoteWorkspaceDialog 显示原因（createError），不调 onPicked、不回调外层 onError
      └─ 成功：onPicked('ssh://别名/目录')（回调前按身份拒绝跨世界路径）
  → EditProjectDialog.addPicked：setFlowOpen(false) + 按精确 path 去重后追加 { kind: 'dir', path }
    （此后 open=false，外层编辑弹窗仍开着等用户点「保存」或「取消」）
  → 列表远端行用 CSS 掩码显示 RemoteMarkIcon（不可用远端行保留宿主警告三角）
  → 用户点「保存」→ workspaces.updateEnvironment → Environments.setResources
      → 新目录：physicalDirectory（realpathRemote + statRemote）→ 存规范 ssh:// 拼写
      → 已存目录：直接保留原拼写不再 stat（environments.ts:117-121）
      → resourceTuple 校验非空与解析后 path 不重复
      → 成功：settleEditProject() 关闭并卸载编辑弹窗（含 slot 占用方）
      → 失败：编辑弹窗保持挂载显示错误（owner props 不变），pending 根由后续对账/TTL 处理
  → 用户点「取消」或直接关弹窗：settleEditProject() 关闭并卸载编辑弹窗（含 slot 占用方）
  → 租约对账（服务端 reconcileExtraDirLeases）在以下时点执行：
       ① slot 占用方卸载 cleanup 触发的异步对账（覆盖「取消关闭」与「保存成功后关闭」两种卸载）
       ② 每次打开目录添加弹窗时、启动恢复完成后
       ③ 租约 TTL（如 30 分钟）周期清理 + 页面卸载 sendBeacon 尽力触发对账
       ④ 服务端 `domain/changed`（仅 `domain === 'workspace'`）在环境 `resources` 持久化提交后立即执行一次
          对账 + `syncEnvironmentRoots`（不依赖浏览器卸载对账的到达时序，保存后立即可写）
     对账保留判据（对租约表中每一条 canonical 路径）：满足任一即保留并转为非 pending，否则 router.removeRoot 并删租约：
       a) 仍被未过期租约 token 持有；或
       b) 出现在任一「未 detached 工作区」环境的 resources 中（视为 committed）。
     永不触碰：不在租约表中的根（如 ssh_workspace_mount 工具根）、任何登记工作区主根。
  → 补挂收敛（syncEnvironmentRoots）：启动恢复、工作区启用后、对账收尾时，对未 detached 工作区的
     环境 ssh:// resources，若当前 roots 中无自身或祖先覆盖则补 addRoot（跳过 disabledHosts 主机）
  → 会话跟随的环境附加根（修订后实现，取代「等宿主 pre-step 注册」设想）：
       插件 makeRemoteSessionDirectories 直接读会话 environment 投影（回落工作区 defaultEnvironmentId、
       子代理再回落存活 creator 环境）→ otherRemoteDirectoriesOf 词法过滤（同 usableDirectories 规则，仅 ssh://）
       → isUsable 核对未停用主机 / 未落入停用目标 / 仍被 router.listRoots 覆盖
       → sessionPolicyOf 并入 additionalWritableRoots（面板文本写、上传）+ #assertWritable 按 sessionId 现查（模型 write/edit）
       → systemPrompt.context('dsh-ssh-workspace:other-directories', order=OTHER_DIRECTORIES+1=106) 以原生同款文案注入
       （注意：不往宿主 sandboxPolicy.resolve() 里塞 ssh://，否则默认挂载的 dsh-fs-sandbox 对 extra 跑 realpathSync 会误伤本机写）
  → 写入（模型 write/edit 与面板文本写、ssh_workspace_transfer 上传各自入口）：
       → #assertWritable / 上传门禁 → workspaceWriteScopeRefusal 读取 extraRemoteRootsOf(policy)
       → 命中会话 cwd 根 / 非 / 的授权 extraRoots / 同机 /tmp ⇒ 词法范围放行，否则 FS_SANDBOX_DENIED
       → 再过 assertWithinRemoteRoots（及 #publish 的挂载根 realpath 围栏 / 上传 fenceUploadTarget）
```

宿主契约精确签名与事实（asar 内，安装版 0.4.0-alpha.1 已核）：

- `Environments` 实例挂在 **`ctx.workspaceRegistry.environments`** 普通属性上（`dsh-workspace/src/index.ts:294-300`），**没有 `ctx.environments` 服务、`ctx.get('environments')` 也拿不到**；类在 `environments.ts:146-231`，方法有 `get`（:152）、`require`（:157）、`mainDirectory`（:163）、`setResources`（:167）、`unavailable`（:181）、`newId`（:196）、`create`（:207）、`delete`（:216）、`deleteExcept`（:225），**没有 `list()` 方法**——枚举环境资源必须遍历 `workspaceRegistry.list()` 取每个工作区的 `defaultEnvironmentId` 再 `environments.get(id)`。每个工作区恰有一个 `defaultEnvironmentId`（其拥有的环境）。
- `setResources`（`environments.ts:167-179`）在 `this.host.enqueue` 队列内执行（**方法依赖 `this.host`**，任何包装委托都必须绑定原 receiver）：已在 `current.resources` 里的路径直接保留原拼写不再查文件系统（`storedResource` :117-121），新路径才做 `physicalDirectory`（:86-97）并写入规范化后的 `physical`；`resourceTuple`（:129-136）要求至少 1 个目录且**解析后的 physical path 无重复**。`unavailable`（:181-189）逐个 `resolvesToDirectory`，失败项放进返回数组，不改记录。
- `commands.ts`（`dsh-api-workspace-controller/src/commands.ts`）：`checkResources`（:101-103）只查 `this.ctx.workspaceRegistry.environments.unavailable`；`updateEnvironment`（:112-138）调 `setResources` 并把 `EnvironmentUnknownError` / `EnvironmentResourcesInvalidError` 映射为 `workspace/environment-not-found` / `workspace/environment-resources-invalid`；JSDoc 明写不改 Session，已有会话下一轮才用新目录。
- `DirectoryFlowOwnerProps` = `{ open, busy, onPicked, onCancel, onError }`（`dsh-client-ui-workspace/src/client/contract/slots.ts:48-59`），`slots.ts:135,137,188,196` 共四个 `directoryFlow` slot，本方案用 `'workspace.dialogs.directoryFlow'`（精确名已核）。`flowOwner` 构造在 `EditProjectDialog.tsx:253-255`：`busy` 固定为 `false`；`onPicked`（`addPicked` :242-247）/`onCancel`（`cancelFlow` :248）/`onError`（`failFlow` :249-252）三者都会立刻 `setFlowOpen(false)`，其中 `failFlow` 把错误写到外层弹窗的 `error` 状态并关闭 flow——**没有外层保存成功/失败回调**。`renderSlot` 在 `</Modal>` 之外（:314-315）但始终渲染，Modal 开着时目录列表 `<ul>`（:286-302）已在 DOM 中。
- slot 规则（`dsh-client-ui-slots/src/client/index.ts:1277,1280-1284,1353-1362`）：单槽（`kind: 'single'`）**默认 priority 0，同 priority 再注册直接 throw，priority 数值最小者渲染**。宿主 `dsh-host-directory-picker-auto/src/client/index.ts:53-54` 用默认 priority 注册 `DirectoryFlowOutlet`（`outlet.tsx:20-23` 转发到 `directory.browser` Factory），但 `surfaceFor(kind)` 无法识别时不做任何注册（`index.ts:65-67`）。`renderFactorySlot` 是宿主渲染器注入给占用方组件的标准 prop（`dsh-client-ui-renderer/src/client/scoped-slots.tsx:45-62`），无需在 `flowInject` 里构造。
- 「下一轮生效」提示原文在 `dsh-client-ui-workspace/src/client/locales.ts:147`（`project.field.foldersHint`，渲染于 `EditProjectDialog.tsx:310`）；`README.zh.md:47` 有近似句，`:322` 记录宿主已知限制「编辑工作区对话框不能添加其他机器上的目录」——正是本方案要绕开的点。

## 四、分项设计

### 4.1 `workspace.dialogs.directoryFlow` 占用方

- **注册位置与优先级（已定稿，不留待阶段 0）**：`src/client/entry/apply.js:248-268` 现占用 `conversation.hero.workspace.directoryFlow` 与 `sidebar.workspaces.directoryFlow`（priority `FLOW_PRIORITY = -100`，见 `src/client/kernel/index.js:510`）。本方案在其旁用同一 `FLOW_PRIORITY = -100` 注册 `'workspace.dialogs.directoryFlow'`：低于宿主默认 `0` 不会冲突抛错，也稳定胜过宿主 `DirectoryFlowOutlet`。宿主 `slots.inject` 保证 `SlotMap` 声明后生效。是否影响 `kernel` 的 `hasForwardingDirectoryFlow`：该检测用 `FlowSlot.sshwspFlowSlot` 标记跳过本插件占用方（`src/client/entry/boot.js:288-294`），新占用方组件同样打 `sshwspFlowSlot = true` 标记，`kernel/index.js:538-607` 的 `isBrowseFlowEntry` / `resolveBrowseFlow` / `hasForwardingDirectoryFlow` 无需为新 hole 改逻辑（新 hole 的本地方支自己直接调 `renderFactorySlot`）。`flowInject` 保持只注入 `pick` / `localFlow` / `forwarder` / `t` 及新 hole 需要的标识，`renderFactorySlot` 直接用组件收到的宿主 prop。
- **判断当前编辑的工作区来源（单主证据 + fail-closed，不做空头次选）**：
  1. **判定时机与副作用边界**：常驻占用方组件始终挂载，首 render 一律返回 `null`；在 `useEffect`（依赖 `[open, foldersDomSignature]` 或 `open` 变 `true` 时执行一次）里查询 DOM 并 `setIdentity`——**绝不在 render 体里查询后即调 `onError`**（避免 setState-during-render 与双重重报）。当 `open` 从 `true` 变回 `false` 时复位内部判定与本地浏览状态（但不清理服务端租约，租约由对账回收）。
  2. **主证据（DOM 目录行）**：查询 `document.querySelectorAll('li[data-project-folder] > span:nth-child(2)[title]')`（只用第 2 个直接子 span 的 `title`，**不用宽泛的 `[data-project-folder] [title]`**，否则会混入 `EditProjectDialog.tsx:114` 不可用徽标的提示文案 `title`）。`title` 就是原始 `path`（`:110`）。规则：
     - 非空且任一 `title` 以 `ssh://` 开头 ⇒ 远端工作区（远端工作区主根本身是 `ssh://`）；
     - 非空且全部不以 `ssh://` 开头 ⇒ 本地工作区；
     - 列表为空、查询结果为空或取不到元素 ⇒ **不可判定**。
  3. **不做 `defaultEnvironmentId` 次选（修订）**：`DirectoryFlowOwnerProps` 没有 `workspaceId` / `defaultEnvironmentId`，`flowOwner` 之外也无可靠公开 prop 指明「正在编辑哪个工作区」；编造从全局 store 猜当前弹窗的次选反而可能拿错工作区。由于 `open=true` 时外层 Modal 与其 `<ul>` 必然在 DOM 中，主证据在正常宿主下可得；不可得时直接进入第 4 条 fail-closed。活动会话 cwd（沿用 `src/client/kernel/os-drop.js:65-86` 的读法）只作诊断附注，不作身份依据。
  4. **fail-closed**：不可判定时，在该次 `useEffect` 里调**一次** `onError('无法识别工作区类型')`，并渲染 `null`（不弹远端选择器、不委托宿主本地选择器）。宿主 `failFlow` 会关闭本次 flow 并把原因显示在编辑弹窗错误行（`EditProjectDialog.tsx:249-252`），符合「每次 open 汇报恰好一个结果」的 slot 契约（`slots.ts:43-46`）。
  5. **`onPicked` 前置校验**：回调前按已判定身份拒绝跨世界路径——远端工作区拒绝非 `ssh://` 路径、本地工作区拒绝 `ssh://`；拒绝在弹层内显示原因，不回调 `onPicked`。
- **本地工作区委托（与宿主 `DirectoryFlowOutlet` 同形）**：
  `renderFactorySlot('directory.browser', { open, busy, onPicked, onCancel, onError }, { fallback: null })`，并套一层探测：若渲染结果为 `null` 且 `directory.browser` Factory 未注册（宿主 auto 包无可用 surface 时），回退现有的 `localFlow()`（`resolveBrowseFlow`）或 `makeLocalPicker(ctx)` 的 `pick()`（对齐 `AddWorkspaceFlow` 在 `src/client/add-workspace/index.js:736-753` 的本地分支顺序），`open` 用本地 state 包一层以保证 `pick()` 异步返回前弹窗能正常关。插件不弹自己的远端 UI、不改其列表与校验。
- **远端工作区直弹 `RemoteWorkspaceDialog`（`mode: 'add-folder'`）**：不经过 `AddChooser`（`AddWorkspaceFlow` 在 `add-workspace/index.js:774-789` 的现有分支不动）。状态由 `RemoteWorkspaceDialog` 内部 `creating` / `createError` 驱动（`creating` 期间禁用提交按钮，不修改只读的 `flowOwner.busy` prop）：
  - 成功：先经 `parseRemotePath` + `formatRemotePath` 归一为实际拼写并做 `onPicked` 前置校验，然后调 `onPicked(workspacePath)`（外层随即 `setFlowOpen(false)`，本组件随后复位内部 state）。
  - 失败（SFTP 目录校验、凭据、未连接、停用等）：**不调 `onError`**，走弹层自己的 `createError` 留在 `browse` 让用户换目录或重试；仅「身份不可判定」这类无法使用选择器的情况调外层 `onError`。
  - `open=false` 时返回 `null` 并复位选择器草稿（`selectedDir` / 浏览路径），下次打开重新初始化。
- **`mode: 'add-folder'` 的完整改动面**（`RemoteWorkspaceDialog` 默认 `mode = 'new-workspace'`，原行为完全不变）：
  - 标题两处都换：`useDialogA11y` 的 `label`（`src/client/add-workspace/index.js:496`）与 `<h2>`（`:500`）改用 `t('editFolder.remoteTitle')`「添加远程文件夹」/ "Add remote folder"；副标题新增 `t('editFolder.remoteDesc')`「选择要加入此工作区的远程目录（需可写）。」（因为 `:490` 的 `createDisabled` 要求 `writable === true`，文案须如实说明）。
  - 隐藏「工作区名称」输入框（`:510-519`）；提交按钮 `:689` 用 `t('editFolder.remoteAdd')`「添加文件夹」/ "Add folder"，进行中文案用 `t('editFolder.remoteAdding')`「添加中…」/ "Adding…"；失败文案 `:424` 用 `t('editFolder.remoteAddFail')`；`:678` 的 `remote.picked` 提示保留或换对应说明，避免出现「创建工作区」字样。
  - 提交载荷（`:412-416`）改为 `{ alias, remotePath: target, register: false, leaseToken }`——**不带 `title`**；成功后**跳过** `refreshRemoteWorkspaceMarks()`（`:420`，本操作不新建登记工作区，只刷新目录标记没有必要）；`createDisabled`（`:490`）不依赖 `name`，隐藏名称框不会卡死提交。
  - **体量约束**：`RemoteWorkspaceDialog` 本体在 `:195-694` 已约 500 行，贴近「浏览器组件 ≤500 行」软上限；把 `add-folder` 的载荷构造与文案映射抽成模块内小纯函数（供测试直接调用），不在组件内堆叠嵌套三元。
- **去重**：`EditProjectDialog.addPicked` 只按精确 `path` 去重（`:246`）；插件侧在 `onPicked` 前先经 `parseRemotePath`/`formatRemotePath` 规范化拼写（`src/core/protocol.js:30-38,105-108`），预检同列表已有项，避免 `ssh://box/a` 与 `ssh://box/a/` 并存。

### 4.2 挂载前置、租约对账与启动恢复（key invariant）

- **为什么挂载仍是前置（论证保持修正版）**：`statRemote`/`realpathRemote` 在有 live 池连接时不查挂载根（`src/fs/fs-shim.js:264-268,309-322,353-361`），在线未挂载也能通过 `setResources`，所以挂载前置的理由不是宿主校验，而是：
  1. 插件读面（文件树/面板读路由/下载/传输）只对挂载根放行；
  2. `assertWithinRemoteRoots`（`src/fs/remote-fs.js:1238-1246`）与上传 `fenceUploadTarget`（`src/transfer/transfer.js:227-234`）以挂载根为可达围栏基础；
  3. 离线可达与断线重连后的恢复；
  4. 重启后附加根需要重新挂回内存。
  因此不把未挂载路径交给 `onPicked`；挂载失败（主机未连接、凭据/指纹错误、目录不存在、主机硬停用）在弹层内给出可执行原因。
- **挂载的底层语义（实现前必须认清）**：
  - `router.roots` 是扁平 `Set`（`src/fs/remote-fs.js:179`），元素为规范 `ssh://` 拼写；`addRoot`（`:211-219`）只是 `roots.add(canonical)` + `markWorkspaceDisabled(canonical, false)` + 清缓存，**不拨号、不做层级合并**。
  - `removeRoot(workspacePath)`（`:225-231`）只做 `roots.delete` + 清缓存，**不写 store、不打停用标记**——这是唯一允许用于租约回收的低层方法，但目前**没有 HTTP 路由暴露它**。
  - 现有 `POST /unmount`（`src/routes/workspaces.js:426-435`）和 `ssh_workspace_unmount` 工具（`src/surface/tools.js:521-522`）都走 `disableRoot` + `entryStore.disableWorkspace`（**持久化 detached**），`deregister` 还会归档会话。**租约回收严禁复用 unmount/detach 路径**。
- **租约表与登记规则（服务端内存，不落盘）**：
  - 在 `src/routes/workspaces.js` 的挂载路由闭包（或注入它的共享小对象）维护 `extraDirLeases = new Map()`：`canonicalPath -> Map<leaseToken, createdAtMs>`，随插件进程生命周期存在。
  - `POST /mount` 载荷增加可选 `leaseToken`（字符串，长度 8–80，非法则 400）：**仅当 `register === false` 时**写入 `extraDirLeases`；`register === true` 忽略或拒绝该字段（保持原行为）。不带 `leaseToken` 的 `register:false`（如现有 `ssh_workspace_mount` 工具、手工调用）**不进入租约表、不受本方案对账影响**。
  - 子目录已覆盖时也照常 `router.addRoot(canonical)` 自己的条目并登记租约：扁平 Set 多一条目无副作用，但能防止父根 A 后续被移除时子目录 B 在同进程内失去覆盖（修订原「已覆盖就不重复挂载」的漏洞）。
  - 响应保持 `{ ok, workspacePath, registered: false, ... }` 不变。
- **对账回收 `reconcileExtraDirLeases()`（唯一收敛口径，不再找不存在的保存回调）**：
  - **引用集合计算**：遍历 `workspaceRegistry.list()`：
    - 跳过非 `ssh://` 主路径或处于 `detached` 状态的工作区（判据与启动恢复共用 `detachedSet` / `router.listDisabled()`，防止 detached 工作区的资源把附加根钉住或复活）；
    - 用 `entity.defaultEnvironmentId` 调 `registry.environments.get(id)` 收集其全部 `ssh://` `resources` 规范拼写进 `committedPaths`；另收集全部登记工作区主根进 `mainRoots`。
  - **遍历 `extraDirLeases`（只遍历这张表，绝不遍历 `router.roots`）**：对每个 `canonicalPath`，先剔除已超过 `LEASE_TTL_MS`（默认 30 分钟）的租约 token（若其路径仍未提交到环境 `resources`）；然后：
    - 若该路径仍在 `mainRoots` 中 ⇒ 只从租约表移除记录，**绝不 `removeRoot`**（保护登记主根）；
    - 若路径在 `committedPaths` 中，或仍有未过期租约 token 持有 ⇒ 保留；
    - 否则 ⇒ 调 `router.removeRoot(canonicalPath)` 并从租约表删除。`removeRoot` 只删精确拼写，不会动其父根或其它子根条目。
  - **触发时机**：①编辑弹窗 slot 占用方卸载 cleanup（覆盖保存成功关闭与取消关闭两种情形）与 `flowOwner.open` 关闭后的下一次对账，调用轻量 `POST /api/dsh-ssh-workspace/extra-dir-leases/reconcile`（无状态、幂等）；②每次打开添加文件夹弹窗前；③服务端低频 sweep（复用现有定时器或 `engine` 周期任务，间隔不超过 5 分钟）清理过 TTL 的孤儿租约；④页面卸载时客户端用 `navigator.sendBeacon` 尽力发一次对账请求（刷新/崩溃后由 ①②③ 兜底，不会永久悬挂）。
  - **补挂收敛 `syncEnvironmentRoots()`**：在启动恢复、工作区重新启用成功后、以及每次对账末尾调用——对未 detached 工作区且不在 `disabledHosts` 中的环境 `ssh://` `resources`，检查是否已被 `roots` 中任意同 alias 根覆盖（`isWithinRemoteRoots`）；未覆盖才 `addRoot`（已覆盖则不重复 `addRoot`，避免无意义地清停用标记）。这样即使某附加根曾在 detached 期间被对账移除，工作区重新启用后也会被补挂回来。
  - **「下一轮撤 `additionalWritableRoots`」与「内存根撤挂」仍是两个独立时点**：前者由宿主按会话刷新（`agent/pre-step`），后者按上面环境 `resources` 对账收回挂载可达性；即使前者尚未刷新，`workspace-write` 下旧 `additionalWritableRoots` 若还指向已 `removeRoot` 的路径，也会被随后的 `assertWithinRemoteRoots`（`FS_OUTSIDE_WORKSPACE`）拦住——两道防线不冲突。但注意 `danger-full-access` 下 `ssh_workspace_transfer` 的 `fenceUploadTarget` 同样查挂载根，因此撤根后非 `/tmp` 目标也会被挡（见验收）。
- **启动恢复（修订，跳过 detached 整个环境与硬停用主机）**：`src/index.js:945-968` 现有循环遍历 `registry.list()`、按 `workspaceEntityPath` 取主根并跳过 `detachedSet`（`detachedSet` 只有主根路径）。扩展为调用 `syncEnvironmentRoots()`（或在其循环旁按同一过滤条件处理全部 `resources`）：
  - **以工作区为单位跳过 detached**：只要工作区主根在 `detachedSet`（或其 `entity` 被判为停用），就**跳过该工作区的整个 `defaultEnvironmentId` 环境的所有 resources**，不能只靠 `detachedSet.has(resourcePath)`；
  - 跳过 `engine.disabledHosts` 中的主机（可检查 `engine.assertHostEnabled` 或 disabled 集合的只读状态，不拨号）；
  - 对需要恢复的 `ssh://` 路径 `activeRouter.addRoot`（不拨号）；失败（拼写非法等）除 `logger.warn` 外**补记 `src/core/diagnostics.js` 诊断环**（原 `:965` 只写 warn，按硬约束 #11 补上）；
  - 最后触发一次 `reconcileExtraDirLeases()`（新进程租约表为空，幂等无副作用）并排在 4.4 自检之前。

### 4.3 写围栏读取授权根集合与 `/` 硬过滤

- **现状（审查确认）**：
  - `sessionPolicyOf`（`src/core/mode-gate.js:200-215`）只返回 `{mode, workspaceRoot}`；
  - `#writeModeOf`（`src/fs/remote-fs.js:785-795`）把宿主 per-call `sandboxPolicy` 裁成这两项再交给 `#assertWritable`（:805-817，在 `:814` 调 `workspaceWriteScopeRefusal`、`:816` 走 `assertWithinRemoteRoots`）；写方法第 5 参签名已在 `writeText`（:857）、`writeTextBytes`（:888）、`editText`（:919）确认；
  - 上传工具 `ssh_workspace_transfer` 的 `sessionSandboxPolicy`（`src/surface/tools.js:1101-1103`）就是 `sessionPolicyOf`，在 `:1238` 调 `workspaceWriteScopeRefusal` 前同样拿不到额外根。上传后段另有 `fenceUploadTarget`（`src/transfer/transfer.js:227-234`）查挂载根与 realpath。
- **取值链修复（宿主第 5 参已静态确证带完整 policy）**：
  1. `sessionPolicyOf` 在成功分支保留 `additionalWritableRoots`（`Array.isArray` 且过滤字符串，否则不带该字段；解析失败分支保持 `{mode: READ_ONLY, unresolved: true, reason}` 不带额外根）。调用方 `sessionPolicyOf` 的 `mutationContextOf`（`src/routes/entries.js:281`）也会自动拿到它——注意这正是面板文本写会走到 `router.writeText` 范围判定的通道（见 4.6）。
  2. `#writeModeOf` 在 `sandboxPolicy?.mode` 有效时原样透传 `additionalWritableRoots`（非数组归一为 `undefined`）；**修订后** `#assertWritable` 还把 `extraRemoteRootsOf(policy)` 与 `sessionExtraRemoteRootsOf(undefined, sandboxPolicy?.sessionId, ...)`（插件按会话环境 `resources` 现算的远端附加根）合并成 `mergedExtras` 传给 `workspaceWriteScopeRefusal`，因此不依赖宿主是否把 `ssh://` 放进 `policy.resolve()`；`writeTextBytes` 走同一 `#assertWritable` 自动覆盖。fallback 到 `base.sandboxMode` 的分支没有额外根。
  3. 上传工具（`tools.js:1238-1242`）从 `sessionSandboxPolicy` 的结果取 `extraRemoteRootsOf(policy)` 传入 `workspaceWriteScopeRefusal`；`fenceUploadTarget` 挂载根围栏保持不动。
- `workspaceWriteScopeRefusal(mode, scopeRoot, parts, extraRoots = [])`（`src/core/mode-gate.js:294-326`）增加可选第 4 参（默认 `[]`，旧调用方兼容；`src/core/mode-gate.js` 不 import `protocol.js` 以保持无 peer 依赖，`remotePartsOfSpelling` / `isUnderRemoteRoot` 在模块内部使用即可）：
  - `root = remotePartsOfSpelling(scopeRoot)`（:350-355）决定会话主机；`scopeRoot` 为本地路径或空时维持现有放行语义（交给后面的挂载根围栏），不借 `extraRoots` 改变无会话/agentless 行为。
  - 先对 `extraRoots` 中每一项用 `remotePartsOfSpelling` 解析，**只接受解析成功且规范化 `remotePath !== '/'` 的项**（双重防御：即使调用方绕过 `extraRemoteRootsOf` 直接传 `'/'` 也不生效）。
  - 跨主机目标（`root.alias !== parts.alias`）：仅当命中任一有效 `extraRoots`（同 alias 且 `isUnderRemoteRoot(extra.remotePath, target)`，:377-380）才放行，否则维持现有 `this session's workspace is on host "X", not on "Y"` 拒绝。
  - 同机目标：允许 `isUnderRemoteRoot(root.remotePath, target)`、同机 `/tmp`（`isRemoteTempPath`）、以及任一有效 `extraRoots` 的包含关系；其余拒绝文案沿用现有措辞并补一句「若刚在编辑工作区添加该目录，需等会话下一轮注册生效」。
- `extraRemoteRootsOf(policy)`（新增导出，与 `writeScopeRootOf`（:335-339）并列）：
  - 从 `policy?.additionalWritableRoots` 取字符串项，`remotePartsOfSpelling` 解析成功后**规范化并剔除 `remotePath === '/'`**（`ssh://box`、`ssh://box/`、`ssh://box//` 都会被归一成 `'/'` 后剔除）；
  - 按 alias + `remotePath` 去重并格式化为 `ssh://<alias>/<norm>` 返回（只读数组）。`/ ` 剔除是**服务端硬规则**，不依赖 UI 是否弹过确认框。
- **广度守卫的边界划分（消除三层口径不一）**：
  - **服务端 / core 硬规则（唯一强制）**：拒绝 `/` 进入 `extraRoots` 授权（即上条 `extraRemoteRootsOf` 剔除 + `workspaceWriteScopeRefusal` 内部防御）。因为宿主 `usableDirectories` **不排除 `/` 或 cwd 祖先**，而环境 `resources` 理论上可经非本弹层入口写入，服务端必须自己兜底 `/`。
  - **弹层 UI 二次确认（体验提示，不进 core 函数签名）**：添加目录时若目标是 `/`（直接禁止选择提交并提示，不只靠确认）、或是会话 cwd 的祖先目录、或与部署内任一已挂载根/本环境其它资源重叠或被包含（父目录如 `/home`），弹层弹二次确认写明影响面。cwd 可经活动会话 `header.cwd` 读取（仅作提示用）；「确认标记」不传给 `workspaceWriteScopeRefusal`（它仍是纯字符串范围判定），因此 core 套件只测 `/` 剔除与授权包含关系，不测 UI 确认标记。
- **realpath 围栏的已知边界（必须如实写入文档与验收，不再声称覆盖授权根）**：`#publish`（`src/fs/remote-fs.js:1119`）调用 `assertFencedRealpath` 时传的 roots 是 `writeFenceRoots(this.roots, parts)`（挂载根 + 同机 `/tmp`）。因此若已授权根（或会话 cwd）内部存在指向**同机另一个已挂载但未授权目录**（或 `/tmp`）的符号链接，词法范围检查按链接前拼写通过、realpath 检查按「仍在挂载根集合内」通过。这是既存语义（对 cwd 同样存在），本方案**保持 realpath 围栏契约不变**以控制改动面，并在 `docs/protocol.md` / `docs/architecture.md` 写明「`workspace-write` 的词法范围按授权根，realpath 围栏防的是逃出挂载根集合」；如需把 realpath 也收紧到授权根集合，另立独立任务配反向验证。
- `src/patch/patch-sandbox.js:147-159` 的 `localizePolicy` 保持过滤 `ssh://`，注释写明「过滤的是交给本机 provider 的路径，授权语义仍留在 `policy.resolve()` 返回值中由插件写围栏读取」；逻辑不变。

### 4.4 启动只读桥接自检（取消 `setResources` 外层兜底）

- **为什么不装 `Environments` 包装兜底（源码定论，修订旧稿的按需兜底设想）**：
  - `Environments` 不是独立 Cordis 服务，实例在 `ctx.workspaceRegistry.environments` 上；它的 `setResources`（`environments.ts:167-178`）内部调私有 `this.host.enqueue` 和 `physicalDirectory`（:86-97，直接 `import` 原生 `realpath`/`stat`），写入走私有 `table.update`（`host` 是实例私有字段）。
  - 因此「外层先用 SFTP 校验 `ssh://`、再调原 `setResources`」在桥接正常时是多余包装，在桥接失效时**原方法内部的 `realpath`/`stat` 依然会失败**——外层包装根本修不好 `setResources`。绕过它只能直接读写私有 `host.table()`，违反不碰宿主私有存储实现的硬约束。
  - 同理，不新建 `src/patch/patch-environments.js`、不新增 `HOST_SHAPES` / `CONTRACTS` 条目：这些表与测试机制服务于真正安装的接缝补丁（`host-shapes-smoke.mjs:101-105` 把 `seam` 与 `installSeam` 调用对账，`upstream-contract-smoke.mjs:67-77` 强制 `patch-*.js` 与 `CONTRACTS` 1:1），不为不存在的补丁伪造登记。
- **启动只读自检（在 4.2 启动恢复之后执行，不写环境表）**：
  - **取样**：只从 `activeRouter.listRoots()`（当前 `roots` 集合中真实存在的 `ssh://` 根）挑第一个候选，不从环境 `resources` 盲挑——避免挑到「环境里有记录、本次恢复失败且离线未挂载」的根造成离线 ENOENT 假阳性。候选为空 ⇒ 记 `verify: skip`（附「无已挂载远端根」原因），不判失效，下次启动重跑。
  - **动作（两个只读探针合起来等价覆盖 `physicalDirectory` 的两个依赖）**：
    1. 调 `ctx.workspaceRegistry.environments.unavailable([{ kind: 'dir', path: root }])`，期望返回数组 `[]`（验证 `unavailable` 契约与桥接 `stat` 路径）；
    2. 用 `node:fs/promises` 的 `realpath(root)`（只读）解析同一 `root`，期望返回以 `ssh://` 开头且等于规范化后的 `root`（验证 `realpath` 命名绑定已被 `syncBuiltinESMExports` 更新、`fullyQualifiedWorkspacePath` 放行）。
  - **结果与去向**：两项都过记 `verify: ok`；任一项失败或抛错记 `verify: failed`（不是静默 skip），把具体原因写入 `src/core/diagnostics.js` 诊断环并暴露到 `ssh_workspace_status`（与既有桥接/诊断出口同源），文案明确「`node:fs`/`node:path` 桥接未生效，远端目录环境校验不可用，请检查插件加载顺序或重启」。运行期自检**绝不调用 `setResources`**；`setResources` 的真实写校验由阶段 0 真机冒烟与 §八真机验收覆盖。
  - **失败后的行为**：自检 `failed` 不阻断其它工作，但本方案的添加弹层在拿到同一自检结论为 `failed` 时于打开阶段提示「宿主路径桥接异常，暂不能保存远端附加目录」（保存本就会由宿主 `setResources` 返回 `EnvironmentResourcesInvalidError` 失败，前端只是提前给出明确原因而不是误导性通用错误）；不做任何 `Environments` 方法覆盖。

### 4.5 需求 2 · 文件夹来源图标区分（普通 CSS UI 覆盖，不按上游 workaround 登记）

宿主 `EditProjectDialog.tsx:86-136` 的 `FolderRow` 渲染 `<li data-project-folder data-unavailable>`（:106），第 1 个子元素是图标 span（:107-109，`unavailable` 时 `IconWarningTriangleOutlineRegular`，否则 `IconFolderCloseRegular`），第 2 个子元素 `<span title={path}>`（:110）带**原始路径**；宿主没有按行暴露图标 slot（`slots.ts:135,137,188,196` 四个 directoryFlow slot 均为整体流程 slot，全包无行级图标 slot）。

**定性（修订，依据 `docs/upstream-workaround-pattern.md`）**：

- 按 `upstream-workaround-pattern.md:21-27` 与 `:165-170` 的成本判据，workaround 要求「上游缺陷修复后补丁即多余、且补丁失效会造成用户可见损坏」。本处上游只是**没有提供行级图标 slot（扩展点缺口）**，且 CSS 失效的最坏后果是「远端行显示回普通文件夹图标」，不影响数据、功能或错误提示。
- 仓库现有 `CONTRACTS` 测试（`tests/core/upstream-contract-smoke.mjs:67-77`）强制 `CONTRACTS.file` 只能是 `src/patch/patch-*.js`，CSS 文件进不了 `CONTRACTS`；而 workaround 规范要求 id 出现在 `CONTRACTS` 与 `host-shapes`（DOM 选择器也不是 Cordis `service`）。
- 纯静态 CSS 也无法读浏览器侧不可见的 `DSH_SSH_WORKSPACE_DISABLE_UPSTREAM_WORKAROUNDS`（该 env 只在宿主 `src/patch/patch-projection.js:95,118` 读）。
- 因此：**不按 `UPSTREAM-*` workaround 登记、不进 `docs/upstream-workarounds.md`、不用 `UPSTREAM-*` id**。处理为普通 UI 覆盖：在 CSS 规则块注释写明依赖的宿主 DOM 结构（`li[data-project-folder] > span:nth-child(2)[title^="ssh://"]`）、失效时的无害退化（选择器失配则宿主文件夹图标原样保留）、以及未来上游提供行级 slot 时删 CSS 改用 slot 的交接说明（见 §十）。也不用 MutationObserver 或 DOM 改写。

**CSS 规则与注入方式（`src/client/styles/dialogs.css.js` + `src/client/styles/index.js`）**：

- 现有 `injectStyles()`（`src/client/styles/index.js:28-41`）启动时一次性注入 `<style>`。为支持「无 `:has()` 时降级」，由 `dialogs.css.js` 导出一个纯函数（或两组字符串常量，默认导出仍兼容现有引入方式）`folderIconRules(supportsHas)`，`injectStyles` 根据 `typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('selector(:has(*))')` 选择对应片段拼进注入文本。纯函数可直接在 Node 套件测两种输入产出的规则文本，不需要伪造 CSS 引擎。
- `supportsHas === true` 时注入：
  - 命中选择器：`li[data-project-folder]:not([data-unavailable]):has(> span:nth-child(2)[title^="ssh://"])`；
  - 隐藏该 `<li>` 下第一个直接子 span 里的宿主 `<svg>`（`> span:first-child svg { display: none }`）；
  - 在同一个 `> span:first-child::after` 上用 `content: ''; display: block; width: 16px; height: 16px; background-color: currentColor; -webkit-mask: url("data:image/svg+xml,...") center / contain no-repeat; mask: ...` 画出 `RemoteMarkIcon` 几何：1:1 取 `src/client/icons/index.js:20-31` 的 `REMOTE_MARK_VIEWBOX = '10.5 6.25 11.5 15'` 与两条 path（`M20 8 L16.5 11.5 L20 15`、`M12.5 11.5 L16.5 15.5 L12.5 19.5`），mask data URI 内固定 `stroke="black"`、`stroke-width="2"`、`stroke-linecap="round"`、`stroke-linejoin="round"`（viewBox 用原始 `10.5 6.25 11.5 15` 保持一致裁切），仅为遮罩取形。
- `supportsHas === false` 时**不注入隐藏宿主 `<svg>` 的规则**（避免隐藏后无处放标记），改为降级规则：在标题 span（`li[data-project-folder] > span:nth-child(2)[title^="ssh://"]`）用 `::before` 显示同一枚 16px mask 小标记（`vertical-align: -3px; margin-right: 4px`），宿主原文件夹图标保留；并在启动诊断环记一次能力降级原因（`KINDS.degraded` 或现有合适类型，写明「浏览器不支持 `:has()`，远端标记降级显示在目录名前缀」）。
- **不可用项与本地项不动**：`:not([data-unavailable])` 保证失联远端行完整保留宿主警告三角且不画 mask；`title` 不以 `ssh://` 开头的本机行不受任何规则影响；本地工作区列表视觉与未装插件一致。

### 4.6 浏览器显示、读面边界与生效时点（按真实路由分层写）

- **行内显示的真实机制（修正旧稿错误归因）**：`EditProjectDialog` 的 `<span title={path}>` 用的是**原始 `path`**（`EditProjectDialog.tsx:110`），所以 `title` 就是 `ssh://<alias>/<path>` 实际拼写，4.5 的 `[title^="ssh://"]` 选择器稳定。行内文字由 `folderParts`（`:56-59`）调 `abbreviateHomePath`/`pathPartsOf` 拆出 `name` 与 `parent`——对 `ssh://` 不做 cwd 相对路径拼接（`dsh-util-workspace-path` 的 `resolveWorkspacePath` 才会拼接，但 `EditProjectDialog` 没有调用它）。`unfoldRemoteSpelling`（`src/core/protocol.js:53-73`）仍用于解析/路由侧修复别处已被拼接的输入，不承担 `title` 的转换。由于行内 `parent` 可能显示为 `ssh://box/...` 原始拼写而非 `@` 显示拼写，远端选择器确认按钮旁仍标注「保存与调用使用 `ssh://别名/路径`（不带 `@`）」，避免用户复制界面文本去调用工具。
- **读面边界（写进文案与验收）**：`ctx.fs` 读只问停用，附加目录挂载后模型可用完整 `ssh://` 拼写读到；但文件树、`@` 引用补全、改动摘要、git 面板仍跟会话 cwd / 主根（已核 `dsh-api-workspace-files/src/index.ts:68-77,386-401` 只取单一 `workspaceRoot`，`dsh-workspace-changes` 以 session cwd 为准），本期不改——「添加文件夹」不是给工作区加一个可见树形根。另注：宿主的 `dsh-experimental-worktree` 在 `sourceBlocker`（`checkout.ts:148`）会读 `policy.additionalWritableRoots` 判断 worktree `commonDir` 可写性，远端 `ssh://` 根一般不命中本机路径，属已知上游副作用，本方案不接管 worktree。
- **模型与面板各写入口的真实范围/时点（替换旧稿「面板不做范围判定、挂载后即时可写」的错误统一说法）**：
  1. **模型 `write` / `edit`（`ctx.fs.writeText`/`editText`）与 `ssh_workspace_transfer` 上传**：在 `workspace-write` 下看会话附加根（模型写由 `#assertWritable` 按 `sandboxPolicy.sessionId` 现查插件环境附加根；上传由 `sessionPolicyOf` 把同一批附加根并入 `additionalWritableRoots` 后取 `extraRemoteRootsOf(policy)`），**保存并挂载后立即生效，不等 `agent/pre-step`**；挂载根仍须覆盖（`danger-full-access` 下也需挂载根或 `/tmp`）。模型另收到 `dsh-ssh-workspace:other-directories` 提示（原生 `Other directories of this session: [...]` 文案），知道这些目录的完整 `ssh://` 路径。
  2. **浏览器面板文本写/改（`write-text` / `edit-text`）**：`contextFor`（`src/routes/text.js:586-598`）前置查 mode/session/挂载根后，`saveText`（`:675-743`）在 `:726`/`:736` 调 `router.writeText(..., context.owner.policy)`，进入 `#assertWritable`——**同样查 `workspaceWriteScopeRefusal`**。`owner.policy` 来自 `sessionPolicyOf(ctx, session)`（按请求带的 `sessionId` 对应会话 resolve 并并入会话附加根），与模型读取同一批环境附加根。**因此模型工具、上传和面板文本编辑遵循同一授权来源、同一生效时点**。面板不另开「绕过范围即时可写」的后门（避免双轨授权）。
  3. **面板条目操作与浏览器 `/upload`（既存边界，本期不改但如实写进文档）**：`mkdir`/`rename`/`delete`/`create-file` 走 `assertMutationAllowed`（`src/routes/entries.js:319-340`），拒 `read-only`/未知模式并要求可识别会话，但不查 `workspaceWriteScopeRefusal`；浏览器 `/upload`（`src/routes/transfer-bytes.js:157-164`）只查挂载根与启用状态，连 `mode` 都不查（`read-only` 下也可经该路由上传）。这属于仓库既存的面板路由不一致，FF/26 不顺带收紧或放宽，但在 `docs/architecture.md`/`docs/protocol.md` 记录现状，且文案**绝不写「`read-only` 下所有面板入口都挡写」以外的过度概括**（`read-only` 文案按现有各入口行为描述）。
  4. 以上生效时点与边界同步进 `docs/features.md`、`docs/ui.md` 与添加弹层提示（修订后口径：「保存并挂载后即可写入并列入会话 Other directories；文件夹整理类操作遵循面板既有规则」）。
  - **文案（`src/client/locale/index.js` 中英两份）**：`editFolder.remoteTitle`（「添加远程文件夹」/ "Add remote folder"）、`editFolder.remoteDesc`（修订后说明可写目录保存即开放写权限、进入 `Other directories` 提示，需用完整 `ssh://` 路径访问）、`editFolder.remoteAdd`、`editFolder.remoteAdding`、`editFolder.remoteAddFail`；`editFolder.scopeConfirm` 同步改为「确认并保存后即可写」，不再写「下一轮生效」。**保留** `remote.title` / `remote.create` / `add.*` 不动。

## 五、改造清单（按文件）

| 文件 | 改动 | 验证 |
| --- | --- | --- |
| `src/client/entry/apply.js`（+ 必要的 slot 小组件放置处，优先放现有 `src/client/entry/boot.js` 旁或复用 `FlowSlot` 所在模块，不新建大杂烩文件） | 以 `priority: FLOW_PRIORITY`（`-100`）注册 `workspace.dialogs.directoryFlow`，组件带 `sshwspFlowSlot = true` 标记；本地分支委托 `renderFactorySlot('directory.browser', ...)`（带 factory 缺失时 `localFlow`/`pick` 回退）；远端直弹 `RemoteWorkspaceDialog(mode='add-folder')`；DOM 判定在 `useEffect` 里做、不可判定调一次 `onError`；`onPicked` 前置身份与规范化校验；卸载 cleanup 与 `open` 关闭时触发租约对账 | `tests/client/edit-workspace-flow-smoke.mjs` |
| `src/client/add-workspace/index.js` | `RemoteWorkspaceDialog` 增加可选 `mode`（默认 `'new-workspace'`）与 `onPicked` 模式（或保持 `onCreated` 由外层转 `onPicked`，外层包装时校验结果再回调）：`mode='add-folder'` 改标题/无障碍 label/引导/按钮与失败文案、隐藏名称框、提交 `register: false` + `leaseToken` 且不带 `title`、跳过 `refreshRemoteWorkspaceMarks`、失败留弹层 `createError`；接入 `/` 禁选、祖先/重叠目录二次确认与规范化去重；抽小纯函数控制组件行数；`mode='new-workspace'` 与 `AddChooser` 行为不变 | 同上 + 既有 add-workspace 套件 |
| `src/client/styles/dialogs.css.js`、`src/client/styles/index.js` | 提供 `folderIconRules(supportsHas)` 纯函数，`injectStyles` 按 `CSS.supports('selector(:has(*))')` 注入 `:has` 主规则（含 `:not([data-unavailable])` 的 svg 隐藏与 mask）或标题 `::before` 降级规则；注释写明 DOM 依赖与普通覆盖定性（不登记 workaround） | `tests/client/edit-workspace-icons-smoke.mjs` |
| `src/client/locale/index.js` | 新增 `editFolder.*` 中英词条（`remoteTitle`/`remoteDesc`/`remoteAdd`/`remoteAdding`/`remoteAddFail` 及守卫/身份/生效时点提示）；`remote.title`、`remote.create`、`add.*` 保持不变 | client-map / locale 检查 |
| `src/core/mode-gate.js` | `sessionPolicyOf` 保留 `additionalWritableRoots`（仅字符串数组）；`workspaceWriteScopeRefusal` 增加可选 `extraRoots = []`（内部剔除 `/`）；新增 `extraRemoteRootsOf(policy)`（规范化、去重、硬剔除 `/` 及 `ssh://box` 裸别名）；`scopeRoot` 为本地/空时行为不变 | `tests/core/multi-root-write-smoke.mjs` |
| `src/fs/remote-fs.js`、`src/surface/tools.js` | `#writeModeOf` 透传 `additionalWritableRoots` 并让 `#assertWritable` 传 `extraRemoteRootsOf(policy)`；上传工具（`tools.js:1238`）传同一 `extraRemoteRootsOf(policy)`；`fenceUploadTarget` 挂载根围栏不变 | 同上 |
| `src/routes/workspaces.js`（复用挂载路由所在模块，不新建路由域目录） | `POST /mount` 支持 `register:false` 时可选 `leaseToken`（登记服务端内存 `extraDirLeases`），`register:true` 原行为不变；新增幂等 `POST .../extra-dir-leases/reconcile` 路由（走 `reconcileExtraDirLeases`，只调 `router.removeRoot`，**绝不调 `disableRoot`/`disableWorkspace`**，跳过登记主根）；暴露 `syncEnvironmentRoots`/`reconcileExtraDirLeases` 供 `src/index.js` 启动与定时 sweep 调用（或抽到 `src/fs/` 下现有挂载辅助模块，路由层只调用） | `tests/routes/` 或 `tests/patch/` 下挂载租约用例（并入既有 workspaces/routes 套件或 `multi-root` 路由测试，不新增孤立目录） |
| `src/index.js` | 启动恢复扩展为按未 detached 工作区枚举环境全部 `ssh://` `resources` 补挂（跳过 detached 工作区整体与 `disabledHosts`，失败除 warn 外记诊断环）；启动后做**只读桥接自检**（对已挂载 `ssh://` 根调 `environments.unavailable` 期望 `[]` + `realpath` 返回规范 `ssh://`，无候选记 `verify: skip`，失败记 `failed` 与诊断环，不装任何 `Environments` 包装）；接入租约 TTL sweep | 既有 startup / routes 套件补充用例 + 真机重启 |
| `src/patch/patch-sandbox.js` | `localizePolicy` 注释明确「过滤交给本机 provider 的路径，不改策略中的授权语义」；逻辑不变 | 既有 sandbox 套件 |
| `docs/protocol.md`、`docs/architecture.md`、`docs/features.md`、`docs/ui.md`、`docs/tools.md`、`docs/troubleshooting.md`、`docs/development.md`、`README.md`、`CHANGELOG.md` | 同步多远端目录契约、租约与对账回收、启动恢复边界（detached 不恢复附加根）、生效时点（模型与面板文本写都走 `additionalWritableRoots`；条目/upload 既有边界如实记录）、`realpath` 只校验挂载集合的已知边界、`/` 硬过滤与跨主机写契约；工具 schema 若涉及工具行为说明同步；跑 `npm run doc-numbers`；CHANGELOG 只写「结论 + 边界」，不写 FF/26 等编号 | `npm run check:docs` + `npm run check` |
| `docs/FF/README.md`、`docs/FF/24-open-items.md` | **已实施完成**，README 与 24-open-items 状态已同步（FF/26 已在 ff-26 分支完成、未随 0.4.8 发布，C16 不再列作待办），待真机验收 / 发版 | — |

构建提醒：改 `src/` 后需 `npm run build`（生成 `lib/`）并跑 `npm run check:lib` 防产物漂移；改 `src/client/` 后除重建外须重启 DSH、重载页面并在浏览器实际点一遍。

## 六、测试与反向验证

新增/扩展套件纪律：优先**扩展既有领域套件**（如 `tests/core/` 的围栏/mode 套件、`tests/routes/` 的 workspaces 路由套件、`tests/client/` 的 add-workspace 相关套件）；确需新建 `tests/<领域>/<name>-smoke.mjs` 时，同步登记 `tests/run.mjs` 的 `SUITES` 与 `tests/support/suite-files.mjs`，以 `=== N passed, M failed ===` 收尾。下表按领域列出必须覆盖的断言（若并入既有套件，落点写进 `docs/development.md`）：

1. **编辑工作区 flow 与租约对账**（建议 `tests/client/edit-workspace-flow-smoke.mjs` + 宿主半边的路由/租约用例放 `tests/routes/` 既有套件或同域新套件）：
   - 本地工作区（`li > span:nth-child(2)[title]` 全非 `ssh://`）：调 `renderFactorySlot('directory.browser')`、不渲染远端 UI、不经过 `AddChooser`；factory 缺失时回退 `localFlow`/`pick`。
   - 远端工作区（任一目录行 `title` 为 `ssh://…`）：直弹 `RemoteWorkspaceDialog(mode='add-folder')`——无 `AddChooser`、`remote.title` 与 `useDialogA11y` label 均为「添加远程文件夹」、无名称输入框、提交按钮「添加文件夹」；提交载荷为 `register: false`、含合法 `leaseToken`、不含 `title`，成功后不调用 `refreshRemoteWorkspaceMarks`；`mode='new-workspace'` 原有提交载荷、`title`、`register: true` 与标记刷新回归不变。
   - 判定在 effect 中执行：render 阶段不调 `onError`；`li` 内不可用徽标 span 的 `title` 不影响判定（因选择器限定 `> span:nth-child(2)`）；身份不可判定时**只调一次** `onError`、不渲染选择器也不调 `renderFactorySlot`。
   - `onPicked` 收到规范化实际拼写（无 `@`、去尾斜杠）且发生在挂载成功之后；远端拒本机路径；挂载失败留在弹层显示 `createError`，**不调外层 `onError` 也不调 `onPicked`**；`open=false` 复位内部状态。
   - **租约对账（服务端单测直接驱动 `reconcileExtraDirLeases`）**：未保存（不在任何未 detached 环境 `resources`）的租约根在对账后 `removeRoot`；已保存进环境 `resources` 的根保留；从环境移除并保存后再对账被 `removeRoot`；父根 A 移除后仍被环境 `resources` 引用的子根 B 仍覆盖可达（B 有自身 `addRoot` 条目）；**绝不动**无租约标记的 `ssh_workspace_mount` 工具内存根、登记工作区主根、其它未过期 token 共享的根；回收后路径不在 `entryStore` 的 disabled 列表里（证明没走 detach）。
   - 启动恢复：detached 工作区的附加 `resources` 不被 `addRoot` 复活；`disabledHosts` 主机被跳过；非 detached 工作区的多个 `resources` 在重启模拟后全部可达；坏路径记诊断环且不阻塞其余恢复；启用 detached 工作区后 `syncEnvironmentRoots` 补挂其环境附加目录。
2. **图标 CSS 生成规则**（`tests/client/edit-workspace-icons-smoke.mjs` 或并入现有 styles/client-shape 套件；纯 Node 只断言规则生成逻辑，不声称跑了浏览器 CSS 引擎）：
   - `folderIconRules(true)` 含 `:has(> span:nth-child(2)[title^="ssh://"])`、`> span:first-child` 的 `svg` 隐藏与 mask 规则，且两条规则都带 `:not([data-unavailable])`；mask data URI 解码后含 `10.5 6.25 11.5 15` viewBox 与两条 path 几何。
   - `folderIconRules(false)` **不含**隐藏宿主 `<svg>` 的规则，含标题 span `::before` 降级规则与同样的 mask data URI。
   - 源码注释含依赖的宿主 DOM 结构说明；不注入 `UPSTREAM-` id、不要求 env 开关（`src/client` 下不出现 `process.env` 误用）。
3. **桥接只读自检**（并入 `tests/routes/` 或 `tests/core/` 现有桥接/启动套件，不新建 `patch-environments` 文件）：
   - `unavailable` 对已挂载 `ssh://` 根返回 `[]` 且 `realpath` 返回规范 `ssh://` 时判 `verify: ok`；`realpath` 或 `unavailable` 失效时判 `failed` 并记诊断环，且**不写环境表、不覆盖 `environments` 实例方法**；
   - 无可用已挂载 `ssh://` 根时判 `verify: skip` 写明原因；自检取样来自 `router.listRoots()` 而非未恢复成功的环境 `resources`。
4. **多根写入围栏与 `/` 硬过滤**（建议 `tests/core/multi-root-write-smoke.mjs` + 路由集成断言）：
   - `workspace-write`：会话 cwd 根内允许；同机 cwd 外未授权拒绝；同机 `/tmp` 允许；同机非 `/` 授权 `extraRoots` 允许；跨主机未授权拒绝；跨主机已授权 `extraRoots` 允许；`extraRoots` 传入 `'/'` 或 `ssh://box`（归一成 `/`）仍**拒绝**（防御双测）；`scopeRoot` 为本地/空时行为与现状一致。
   - `/` 硬过滤用例：`extraRemoteRootsOf` 对 `['ssh://box', 'ssh://box/', 'ssh://box//', 'ssh://box/a/', 'local/path', 123]` 只产出 `['ssh://box/a']`。
   - **取值链**：`sessionPolicyOf` 保留 `additionalWritableRoots`；`#writeModeOf`/`#assertWritable` 经 `remote-fs.writeText` / `editText` 第 5 参传入带 `additionalWritableRoots` 的完整 policy 真实放行（含 `writeTextBytes`）；上传工具 `ssh_workspace_transfer` 传入同一 `extraRoots` 放行跨根上传，且其后续 `fenceUploadTarget` 在未挂载非 `/tmp` 目标上仍抛 `FS_OUTSIDE_WORKSPACE`。
   - `danger-full-access`：挂载根与已挂载主机 `/tmp` 可写；`router.writeText` 写未挂载非 `/tmp` 仍 `FS_OUTSIDE_WORKSPACE`；`localizePolicy` 过滤 `ssh://` 后原始 `policy.additionalWritableRoots` 仍在。
   - 面板文本写集成断言：`workspace-write` 下 `text.js` `saveText` 路径（经 `router.writeText`）对未授权根抛 `FS_SANDBOX_DENIED`、对已授权 `additionalWritableRoots` 放行——钉死「面板文本写与模型同规则」的真实行为。

反向验证 `scripts/reverse/reverse-verify-multi-root-write.mjs`（只针对写入围栏与广度守卫，手动**逐个串行**执行、不进 CI；每个脚本改源后跑目标套件、还原后确认变绿）：
- 变异 A：把 `extraRemoteRootsOf` 或 `#assertWritable` 传给 `workspaceWriteScopeRefusal` 的 `extraRoots` 裁空 → 「已授权 `extraRoots` 允许（同机与跨主机）」用例变红，还原变绿。
- 变异 B：去掉 `extraRemoteRootsOf`（或 `workspaceWriteScopeRefusal` 防御）中的 `remotePath !== '/'` 剔除 → 「`/` 及裸别名归一化拒绝」用例变红，还原变绿。
- 变异 C（租约不误伤守卫，放同一脚本或租约专用脚本串行跑）：把对账删除条件改成「凡不在当前环境 `resources` 的非登记 `roots` 一律 `removeRoot`」（即不查租约表）→ 「不动 `ssh_workspace_mount` 工具内存根/未跟踪内存根」用例变红，还原变绿。

UI 文案、CSS 选择器字符串属于普通测试断言覆盖范围，不单独立改源反向验证脚本；手动反向验证结果在执行记录（PR/提交说明）里留证，不写成 `npm run check` 自动覆盖的指标。

## 七、实施顺序（先红后绿）

1. **阶段 0 · 真机契约冒烟（大部分已静态定论，这里只做运行确认）**：在运行中的 DSH 0.4.0-alpha.1 上确认——① `workspaceRegistry.environments` 实例可取且 `setResources`/`unavailable` 对已挂载 `ssh://` 根工作正常（含断线离线态）；② `workspace.dialogs.directoryFlow` 以 priority `-100` 注册能稳定胜过 priority `0` 的 `DirectoryFlowOutlet`（不同 priority 不抛错）；③ 弹窗打开时 `li[data-project-folder] > span:nth-child(2)[title]` 可直接读到 `ssh://` 实际拼写；④ 真机宿主文件工具写经第 5 参进入插件 `writeText`/`editText`（可打一次性诊断计数确认）。若与本文不符先停下修订方案再动工。
2. **阶段 1 · 写围栏与 `/` 硬过滤（最小可验）**：先写多根写入围栏与 `/` 剔除用例让其红，再改 `mode-gate.js`（`sessionPolicyOf`/`extraRemoteRootsOf`/`workspaceWriteScopeRefusal`）+ `remote-fs.js`（`#writeModeOf`/`#assertWritable`）+ `tools.js` 上传调用点 + 反向验证变异 A/B，全绿后手动跑通 A/B 还原。
3. **阶段 2 · 入口 flow、图标与租约生命周期**：先写 flow、图标规则与租约对账/启动恢复用例让其红，再做 slot 占用与本地委托/远端直弹、DOM 判定 fail-closed、`RemoteWorkspaceDialog(mode='add-folder')`（文案/隐藏名称/载荷/跳过标记刷新）、服务端租约表与对账路由（只走 `removeRoot`）、`syncEnvironmentRoots` 启动恢复（过滤 detached 与 `disabledHosts`）+ 补挂收敛、CSS 规则生成函数与降级、文案与反向验证变异 C，全绿。
4. **阶段 3 · 只读自检、文档与全量检查**：加启动只读桥接自检用例与实现；最后 `npm run build`、`npm run doc-numbers`（若数字有变）、同步 §五列出的 `docs/` 与 README/CHANGELOG（FF 索引状态只在实施完成时更新），跑 `npm run check`（全量，理由：改 `workspace-write` 写入围栏、客户端 slot 与挂载/路由契约），并做真机闭环验收（含重启 DSH、取消回收、移除保存回收、detached 不复活）。

## 八、验收标准

- **入口**：本地工作区点「+ 添加文件夹」与未装插件时一致（走 `directory.browser` Factory 或既有本地回退），不弹任何远端 UI、不弹二选一；远端工作区点「+ 添加文件夹」直接弹出「添加远程文件夹」（无 `AddChooser`、无工作区名称框、提交按钮「添加文件夹」），以 `register: false` 先挂载并登记租约再 `onPicked`，不产生新的工作区记录、不带 `title` 存储字段；身份不可判定时只走 `onError` 在外层弹窗报错，不弹选择器也不误委托本地流程。
- **图标**：「编辑工作区」列表远端行显示 `RemoteMarkIcon`（不支持 `:has()` 的浏览器降级为目录名前显示标记），不可用远端行只显示宿主警告三角；本地工作区行保持宿主文件夹图标不变；纯 CSS 实现不改 React DOM。
- **保存与重启可达**：能保存同主机多个远端目录，也能保存同工作区不同主机的远端目录（主目录不变，会话 cwd 不变）；**重启 DSH 后非 detached 工作区的附加目录仍可达**、`checkResources` 无误报；detached 工作区的附加目录不被恢复成服务根、其主根停用状态不变。
- **租约与回收**：添加后取消编辑（或添加后未点保存直接关弹窗），对应 pending 附加根在对账后从 `roots` 移除、不写入 `entryStore` disabled 列表；保存成功后保留为可达；之后从环境移除该目录并保存，再经对账从 `roots` 撤掉（若同路径不属于任何其它未 detached 环境资源或租约）；全程不误撤 `ssh_workspace_mount` 工具挂的内存根、不动登记工作区主根；刷新/崩溃留下的孤儿租约经 TTL/下次对账最终回收。`danger-full-access` 下对已回收且未挂载非 `/tmp` 目录的写入（含 `router.writeText` 与 `fenceUploadTarget`）仍 `FS_OUTSIDE_WORKSPACE`。
- **广度守卫**：`/` 在任何入口都无法成为 `workspace-write` 的 `additionalWritableRoots` 授权（`extraRemoteRootsOf` 与 `workspaceWriteScopeRefusal` 双层拒绝，含 `ssh://box` 归一化成 `/` 的形态）；弹层对 `/` 直接禁选，对 cwd 祖先或大范围重叠目录要求二次确认后才允许提交。
- **`workspace-write` 范围与生效时点**：会话 cwd 根、非 `/` 的已授权会话附加根（同机或跨主机，来自插件按环境 `resources` 现算）与 `additionalWritableRoots`、同机 `/tmp` 可写；未授权兄弟目录与未授权另一主机目录明确 `FS_SANDBOX_DENIED`；`write`、`edit` 与 `ssh_workspace_transfer` 上传、面板文本写用同一授权根来源，保存并挂载后立即生效（模型上下文同时列出 `Other directories of this session`）；realpath 围栏按现状校验「落在挂载根集合内」（符号链接跨已挂载根的行为已写进 `docs/protocol.md` 已知边界）。
- **`danger-full-access`**：`router.writeText` 与上传在已挂载根和同机 `/tmp` 可写，未挂载非 `/tmp` 目录仍 `FS_OUTSIDE_WORKSPACE`。
- **执行世界与读面**：命令与终端落点仍随会话 cwd，不因文件跨主机授权而漂移；文件树 / `@` 引用 / 改动摘要 / git 面板读面边界与文档一致。
- **测试与真机闭环**：新增/扩展套件全绿，`npm run check` 全绿；手动串行执行反向验证 A–C 均「变异红、还原绿」并留记录；真机在浏览器完成「本地工作区原生添加 → 远端工作区添加远程文件夹（先挂载未保存）→ 直接取消并确认回收 → 再添加并保存多个远端目录（含跨主机）→ 图标正确 → 会话下一轮写入成功、越界拒绝 → 移除并保存后确认回收 → detached 主工作区重启不复活附加根 → 重启 DSH 复检」闭环。

## 九、风险与明确不做

- **风险 1 · 桥接命中依赖上游加载顺序与导出方式**：`installBuiltinBridge` 需在宿主缓存绑定前完成 `syncBuiltinESMExports()`，且 `paths.ts` 用 `posix`/`win32` 属性而 `environments.ts`/`paths.ts` 的 `stat`/`realpath` 用命名绑定；上游若改为启动早期按值捕获 `stat` 或改走 `BRIDGED` 未覆盖的 fs 动词，桥接会漏。4.4/§五 的启动只读自检（`unavailable` + `realpath`）负责检出并把状态写进诊断环/`ssh_workspace_status`（`failed` 明示原因），不盲目包装 `setResources`。
- **风险 2 · 生效时点与原生差异（已消除 pre-step 等待）**：宿主 `dsh-session-environment` 的 `usableDirectories` / `otherDirectories` 面向本机路径，不会把 `ssh://` 根注册进会话 `policy.additionalWritableRoots`。插件改为自维护只读的「按会话跟随环境现算」远端附加根（无第二份持久状态、无缓存失效窗口），模型写按 `sessionId`、面板写与上传经 `sessionPolicyOf` 读取同一来源，保存并挂载即对所有会话生效（比原生 `agent/pre-step` 重读更及时）。仍存在的边界：不往宿主 `sandboxPolicy.resolve()` 塞 `ssh://`（保护本机 `dsh-fs-sandbox`），因此宿主的 `dsh-sandbox-policy-git` / `dsh-experimental-worktree` 看不到这些远端附加根（前者与本插件无关，后者本就不支持远端 worktree）。
- **风险 3 · 多主机语义混淆**：用户容易把「能写另一台主机目录」理解为「能在另一台主机跑命令」；拒绝文案与 UI 明确区分，跨机执行仍引导开对应主机的会话（宿主远端沙箱执行侧 `remote-policy.ts` 也不带这些文件授权根）。
- **风险 4 · 上游 DOM 与 `Environments` 内部结构耦合**：CSS 依赖 `li[data-project-folder]` 第 2 子 span 的 `title`，DOM 判定与 CSS 共用这一结构；上游改结构时，CSS 选择器失配最坏退化为普通文件夹图标（无害），DOM 判定失配走 fail-closed 报错（不制造混用），均有诊断/测试夹具可跟进。`Environments` 只通过公开方法 `unavailable` 只读自检、启动时读 `get(id).resources`（已登记的公开接口），不碰私有 `table`。
- **风险 5 · 租约对账与服务端重启的衔接**：进程重启后内存租约表清空，但已提交进环境 `resources` 的附加根由启动恢复重建；未提交的 pending 根随进程重启自然消失——不存在跨进程孤儿租约。唯一的进程内悬挂窗口（浏览器刷新后未关闭弹窗的 pending 根）由 TTL sweep 与下次对账兜底收敛。
- **风险 6 · 扁平挂载根集合的父子重叠**：`router.roots` 无层级，`addRoot` 对子目录也记录自身条目并在对账时按 `removeRoot` 精确删自身条目，避免父根移除导致子目录脱管；对账与补挂收敛只在 `extraDirLeases` 与未 detached 环境 `resources` 集合上运算，不动无租约标记的外部挂载根。已 detached 工作区的附加根恢复策略以「工作区启用后 `syncEnvironmentRoots` 补挂」闭合。
- **风险 7 · 宿主 `usableDirectories` 嵌套/去重导致 `additionalWritableRoots` 与列表不完全一一对应**：加了子目录（已被 cwd 或另一授权根覆盖）不会单独出现在 `additionalWritableRoots` 里（宿主有意省略冗余授权），属正常行为；测试不对此做错误的一一对应断言。
- **明确不做**：改 DSH 源码；本地 / 远端混用；「本地 / 远程」二选一菜单；接管 `dsh-experimental-worktree`；把部署级挂载根整体当 `workspace-write` 可写根；改 `sandboxPolicy.resolve()`；让会话 cwd 自动跨主机漂移；改 `~/.ssh/config`；为兜底而覆盖私有存储实现的 `setResources`；顺手修改面板条目路由或浏览器 `/upload` 的既存 mode/范围门禁（只在文档记录现状）；把图标 CSS 当 `UPSTREAM-*` workaround 凑四件套。

## 十、上游提案摘要（路线 A 交接用）

给 `@deepseek-ai/dsh` 的最小建议（与本方案踩到的真实契约缺口一一对应）：

1. **环境资源身份与校验**：环境资源支持带世界/来源标识的远端身份字段与可插拔目录校验钩子，不再硬编码 `node:fs/promises.realpath` + `stat`。
2. **目录选择对话框契约**：`DirectoryFlowOwnerProps` 增加当前编辑的 `workspaceId` / `environmentId`（消除靠 DOM `title` 猜工作区身份的需求），并为外层编辑弹窗提供「资源草稿变更 / 保存提交完成 / 关闭未保存」的可订阅通知（或在保存环境资源时暴露统一变更事件，供租约/挂载即时对账）。
3. **授权根即时刷新与目录提供器**：`dsh-session-environment` 监听环境 `resources` 更新事件即时重读（消除 `additionalWritableRoots` 只能等 `agent/pre-step` 的时间差），`usableDirectories` 的绝对路径判定接受目录提供器而非裸 `node:path.isAbsolute`。
4. **`FolderRow` 行级图标 slot 与多根面板消费**：开放按资源来源渲染图标的 slot（落地后删除本方案的 CSS 覆盖）；文件树 / `@` 引用 / 改动摘要 / Git 面板消费环境全部目录资源（带主机身份），统一面板条目与上传路由的 `workspace-write` 范围门禁语义。
5. **跨主机写授权语义**：上游明确 `additionalWritableRoots` 跨执行世界时的围栏责任划分（当前本地沙箱只消费本机路径，`localizePolicy` 过滤远端根）。

上游逐项落地后，按对应项删除本方案的桥接依赖分支、DOM 身份判定、CSS 覆盖与补偿逻辑（接缝接管类按仓库定义不登记 `UPSTREAM-*` workaround，不走假 workaround 退役流程）。

## 附：关键位置（行号按安装版 0.4.0-alpha.1 与当前 `src/` 分支核验，会漂，按函数名找）

宿主（`E:/software/DSH/resources/app.asar/dsh/node_modules/@deepseek-ai/` 下）：
- `dsh-client-ui-workspace/src/client/EditProjectDialog.tsx:18,56-59,86-136`（FolderRow :106-110、不可用徽标 title :114）、`:145-215`（`ProjectForm`、`save`/`close`）、`:241-255`（`flowOpen`/`addPicked`/`cancelFlow`/`failFlow`/`flowOwner`）、`:286-315`（目录列表、hint、Modal 外 `renderSlot`）；`src/client/contract/slots.ts:43-59,135,137,188,196`；`src/client/locales.ts:147`
- `dsh-client-ui-slots/src/client/index.ts:1277-1284,1353-1362`（单槽默认 priority 0、同 priority throw、最低 priority 渲染）；`dsh-client-ui-renderer/src/client/scoped-slots.tsx:45-62`（`renderFactorySlot`）
- `dsh-host-directory-picker-auto/src/client/index.ts:32-38,41-55,65-74`；`outlet.tsx:20-23`（`renderFactorySlot('directory.browser', ...)`）
- `dsh-workspace/src/index.ts:265-300`（`environments` 属性构造与单默认环境）；`dsh-workspace/src/environments.ts:20-27,33-41,86-97,104-107,117-121,129-136,146-231`（`setResources` :167-179、`unavailable` :181-189，无 `list()`）；`src/paths.ts:6-7,16-23,53-58`
- `dsh-api-workspace-controller/src/commands.ts:101-138`（`checkResources` :101-103、`updateEnvironment` :112-138 与错误映射 :120-135）
- `dsh-session-environment/src/directories.ts:16-19,28-31,43-50`、`src/follow.ts:21-25`、`src/index.ts:122,154-158,184-205,235-245`
- `dsh-sandbox-policy/src/index.ts:24-26,35-43,225-239,245-252,267-284`；`dsh-tool-fs/src/write.ts:116-124`、`edit.ts:123-141`（第 5 参完整 policy）；`dsh-sandbox/src/remote-policy.ts:31-39`
- `dsh-api-workspace-files/src/index.ts:68-77,386-401`；`dsh-workspace-changes/src/capture.ts:38-69`；`dsh-experimental-worktree/src/checkout.ts:143-150`（:148 读 `additionalWritableRoots`）

插件（`src/`）：
- `src/fs/fs-shim.js:48,264-268,277-322,329-361,887-907,914-949,970-1024`
- `src/fs/remote-fs.js:179,211-231,244-264,516-521,785-795,805-817,857,888,919,1106-1120,1186-1197,1203-1246,1258-1294`
- `src/core/mode-gate.js:76-78,100-113,200-215,294-326,335-355,362-380`；`src/core/protocol.js:30-48,53-73,105-108,192-196,210-236`
- `src/core/diagnostics.js`（自检与降级事件记录）；`src/patch/patch-projection.js:95,118`（env 开关仅宿主侧可读的先例）
- `src/patch/patch-sandbox.js:47-55,147-159,186-195`；`src/patch/patch-projection.js:95,118`
- `src/index.js:305-337,541,561,945-968`；`src/routes/workspaces.js:334-385,388-450`；`src/routes/text.js:125-161,586-598,675-743,920-965`；`src/routes/entries.js:270-294,319-340,379-406`；`src/routes/transfer-bytes.js:157-164`；`src/transfer/transfer.js:227-234`
- `src/surface/tools.js:417,513-551,1101-1103,1214-1244`
- `src/client/entry/apply.js:248-268`；`src/client/entry/boot.js:288-294`；`src/client/kernel/index.js:510,538-607`；`src/client/kernel/os-drop.js:65-86`；`src/client/add-workspace/index.js:195,405-429,412-425,486-500,510-519,672-694,705-790`；`src/client/icons/index.js:20-31`；`src/client/styles/dialogs.css.js` 与 `src/client/styles/index.js:28-41`；`src/client/locale/index.js:16,461-485,749,1169-1192`

相关文档：[../README.md](../README.md)、[./README.md](./README.md)、[./24-open-items.md](./24-open-items.md)、[../architecture.md](../architecture.md)、[../protocol.md](../protocol.md)、[../ui.md](../ui.md)、[../upstream-workaround-pattern.md](../upstream-workaround-pattern.md)。
