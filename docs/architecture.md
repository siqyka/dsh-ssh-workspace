# 架构

**不修改 DSH 源码，在部署已经挂好的 seam 上打补丁**，把 SFTP 远端接进 `ctx.fs`、
`ctx.shell`、`ctx.subprocess`、`ctx.terminalController` 与浏览器界面。

## 总体结构

| 半边 | 入口 | 加载 |
| --- | --- | --- |
| 宿主 | [src/index.js](../src/index.js) | Cordis 插件，`ctx.inject([...])` 在服务出现时接管，与安装顺序无关 |
| 客户端 | [src/client/entry/index.js](../src/client/entry/index.js) | 经 `npm run build` 产出 `lib/client/client.js`，由 DSH 客户端加载器执行 |

宿主注入点：`fs`、`shell`、`subprocess`、`ptcRuntime`、`fs + workspaceRegistry`（重启恢复）、
`fs + webServer`（路由）。客户端源码在 `src/client/`，构建产出多份 `lib/client/client*.js` chunk；`src/client/chunks.js` 是启动清单（7 个启动期
+ 若干按需 + 产物 `client.editor-engine.js`），`borrows` / `after` 与源码真实读名双向校验——
chunk 在**自己 factory 执行期间**就解构借来的名字，漏一个不报错、只在运行时拿到 `undefined`。

```
read 工具 → ctx.fs.readText(target)   targetKey = ssh://alias/abs/path
          → RemoteFileSystem（src/fs/remote-fs.js）按拼写分派
          → 远端走 SFTP，其余转发给部署的本地后端
```

## 为什么是打补丁

Cordis 拒绝第二次 `provide('fs')`（实现按服务的隔离符号登记，会撞键），`ctx.set` 也被拒
——只有提供该服务的 fiber 能覆盖它，而部署已经挂了本地后端。统一四步
（[patch-fs.js](../src/patch/patch-fs.js) 是模板）：不重新注册服务 → 远端行为装成实例的
**自有属性**（覆盖原型链）→ 其余方法**绑定原始 receiver** 转发（本地围栏完全不变）→ 装
`Symbol.for(...installed)` 标记，卸载时删属性即复原。

| seam | 文件 | 接管后 |
| --- | --- | --- |
| `ctx.fs` | [patch-fs.js](../src/patch/patch-fs.js) | `ssh://` 走 SFTP，其余转发 |
| `ctx.sandbox.confine` | [patch-sandbox.js](../src/patch/patch-sandbox.js) | 远端 `workspaceRoot` 换成本机替身根 |
| `ctx.shell` | [patch-shell.js](../src/patch/patch-shell.js) | `workdir` 是 `ssh://`，或远端会话下的裸 POSIX 绝对路径（本机直通前缀除外），就在远端执行；Windows 反斜杠拼写自动归一到 `/` |
| `ctx.subprocess` | [patch-subprocess.js](../src/patch/patch-subprocess.js) | 远端跑 rg / git；另接 `spawnTerminal` |
| `ctx.terminalController.shells()` | [surface/shell.js](../src/surface/shell.js) | shell 菜单问远端主机 |
| `ctx.ptcRuntime.resolve` | [patch-ptc.js](../src/patch/patch-ptc.js) | 远端 cwd 换成本机 scratch 根 |
| `node:fs` / `node:path` | [fs-shim.js](../src/fs/fs-shim.js) | 宿主绕过 `ctx.fs` 的那批调用 |
| `sessionProjections` | [patch-projection.js](../src/patch/patch-projection.js) | 上游临时补丁 |

一处例外：`ctx.terminalController` 是 traceable proxy，普通赋值会落到 shadow 上（读不到），
所以用 `Object.defineProperty` 覆盖；加的是自有属性、没新建端点，不撞网关的
`ambiguous-endpoint`。

## 接管 ctx.fs

### 路径怎么分类

`resolve` / `lstat` 的第一实参是**路径字符串**，路由只能看拼写：

| 输入 | 归属 |
| --- | --- |
| 自带 `ssh://` | 远端 |
| 裸相对名 + `opts.cwd` 是 `ssh://` | 远端（`@` 引用与补全插入的就是这种） |
| 裸绝对 POSIX + 远端 cwd | 远端主机根（与 `node:path` 桥一致） |
| 命中本机直通前缀 / `@` 引用表 | **本机**（判定先于远端分类） |
| `<scheme>:<abs>` | 剥成裸绝对路径后走上面同一套 |

三个坑：远端半边的 `resolve` / `lstat` **必须自己消化裸拼写**，再转发给本地后端会被同一个
`ssh://` cwd 判成远端、无限互相委派（表现为栈溢出）；交回本地后端时**必须去掉 `opts.cwd`**；
本机直通**不做 `stat`**，是词法前缀匹配，只改变"哪个世界"、不扩大本地可写根。

直通的三类输入共用一个 matcher：**前缀**（默认 `$DSH_HOME/attachments` 与 `/plugins`）、
**`@` 引用**（宿主把 `@` 提插成普通文本、元数据没了，所以意图只能从消息恢复：`session/created`
扫派生历史、`session/event` 逐条提取，把盘符 / UNC 拼写喂进引用表，上限 256）、**显式 scheme**
（把"属于本机"从推断变成声明，唯一真相在插件设置里，改动直接写穿）。

唯一与"不做 stat"相反的是**回退**：远端先答、missing 才试本机同名文件。三道闸门（有本机
后端 / 开关打开 / 被前缀或 `@` 点名）+ 一个方向约束，且只挂在读动词上——写、`glob`、
`grep`、`listDir` 永不回退，否则一次远端缺文件会被静默改写成"用户想读本机"。

**作用域只有 `ctx.fs`，这是有意的边界**：绕过它把路径交给子进程的读取碰不到判定。典型是
dsh-ops——它把会话 cwd 原样交给本机 worker，而远端桥只放行 git / rg，于是报
`EXECUTOR_UNAVAILABLE`。"本地进程 + 远端根"是结构性问题，插件不假装覆盖，只在系统提示里
说明边界与替代入口。

`REMOTE_METHODS` 共接管 19 个方法，覆盖原生 `read` / `write` / `edit` / `apply_patch` 在
`dsh-tool-fs` 中直调的全部 `ctx.fs` 入口（含 `writeBytes`、`patchText`、`deleteFile`、`moveFile`），
避免未接管的方法落回宿主本机后端处理 `ssh://` 目标。`patchText` 的文本匹配与宿主
`dsh-fs-patch` 的 NormalizeToLf 规则一致（源码在 `src/fs/hunk-apply.js`）；`editText` /
`patchText` / `deleteFile` 的 `expected` 接受宿主 `{ version }` 契约（`editText` 同时兼容旧的裸
字符串版本）。`moveFile` 支持远端到远端（含跨主机）移动，源与目标都要过写入围栏；一端本机、
一端远端时拒绝并抛 `FS_IO_ERROR`（跨世界搬字节走 `ssh_workspace_transfer`，不让宿主误触发
沙箱权限升级提示）；目标已发布而源删除失败时不回滚目标，按契约返回 `sourceDeleted: false`
与 `sourceFailure`。

### 写入围栏、沙箱模式与符号链接裁决

| 围栏 | 问的是 | 错误码 |
| --- | --- | --- |
| 沙箱模式 | 这个会话允许写吗 | `FS_SANDBOX_DENIED` |
| 挂载根（含该主机 `/tmp`） | 这个目录被服务吗 | `FS_OUTSIDE_WORKSPACE` |
| 工作区停用 | 用户把它关了吗 | `FS_PERMISSION_DENIED` |

- **模式要在远端重做一次**：本机的 `checkedTarget` 是**原型上的方法**，被自有属性覆盖后从不
  执行。少了它 `read-only` 会话照样能改写远端文件，而模型的系统提示还要求它"不要仅凭策略就
  拒绝、先试"，越权在它看来完全合规。
- 模式取自 `writeText` / `editText` / `patchText` / `moveFile` 的**第 5 个参数**（`deleteFile` 是
  **第 4 个**），缺席时回落到后端默认——缺席不等于
  "不限制"。读不懂的模式字符串一律拒绝，只有 `undefined` 才不受限。
- `workspace-write` **比较会话自己的工作区根**（那个 `ssh://` 拼写可直接比较），并核对会话远端附加目录与 policy 的 `additionalWritableRoots`：会话附加目录由 `makeRemoteSessionDirectories()` 从会话跟随的环境 `resources` 现读（读 `environment` 投影，回落工作区 `defaultEnvironmentId`，子代理再回落存活 creator 的环境），按原生 `usableDirectories` 词法规则过滤（只留非 `/` 的 `ssh://`、剔除主根子树与冗余嵌套项），再经 `isUsable` 核对未停用主机、未落入停用目标、仍被 `router.listRoots()` 覆盖；跨主机目标只有显式命中集合才放行（`workspaceWriteScopeRefusal()`，`src/core/mode-gate.js`）。这些 `ssh://` 根**不写进宿主 `sandboxPolicy.resolve()` 的返回值**（避免宿主 `dsh-fs-sandbox` 对额外根跑 `realpathSync` 炸掉本机写）：`#assertWritable` 按第 5 参 `sessionId` 现查会话附加根，供模型 `write` / `edit` 用；`sessionPolicyOf()` 把会话附加根并入其返回值的 `additionalWritableRoots`，供面板文本写 / 改和上传用。附加目录保存进 `resources` 且挂载根在位即生效，不等下一轮；模型上下文由 `dsh-ssh-workspace:other-directories`（序位 `OTHER_DIRECTORIES + 1 = 106`，`required: true`）以原生同款 `Other directories of this session: [...]` 列出，宿主已列出的根去重跳过，cwd 不移动。
- **词法围栏只是快路径**：写 / 删落盘前还要看目标**父目录**的服务器 `realpath`，否则围栏内
  一个指向外部的符号链接就能越界。
- **读面窄一档**：`ctx.fs` 的读只有「停用」一道围栏，不问挂载根，因此不做 `realpath` 裁决；
  面板自己的读取路由（`read-text`、下载、字节直传）才要求目标在已挂载根内并解析符号链接。
  读围栏有独立的 `realpath` 快路径（已存在目标单次解析，不存在才回落祖先遍历）、单飞 Promise
  与 1.5 秒成功缓存（`src/fs/read-fence-cache.js`），root `realpath` 成功结果缓存 30 秒；
  失败与越界拒绝不缓存，写路径、`invalidateRemote`、mount/unmount 会同步清理。写入围栏与
  读围栏**从不复用元数据缓存**，读围栏缓存也不放宽任何裁决。
- **命令约束不了**：限制进程需要内核边界，它跨不过 SSH。

写围栏用**原始挂载根 + 该主机 `/tmp`**（与本地把 `/tmp` 列为可写根一致）；放宽只在写围栏
生效，读探针、`node:fs` 桥、停用围栏仍按原始根作答。落盘前的 `assertFencedRealpath` 仍只校验
「解析后仍在挂载根集合（含该主机 `/tmp`）内」，不因 `workspace-write` 的附加授权根而放宽——
词法范围按授权根，realpath 围栏防的是逃出挂载根集合。

插件工具**不经 `ctx.fs`**，各自解析一次策略：`ssh_workspace_transfer` 的**上传**四道围栏与
`write` / `edit` 完全同步、**下载**不门禁；浏览器面板的上传过挂载根与 realpath、不过模式
（那是用户自己的动作）。面板的文本写 / 改（`saveText` / `editText`）经 `router.writeText`
进入同一个 `#assertWritable`，与模型同范围（`sessionPolicyOf` 并入的会话附加根与按 `sessionId` 现查的结果一致）；
面板的条目路由（`mkdir` / `rename` / `delete` / `create-file`）只查模式与挂载根，不核对
`workspace-write` 范围；浏览器 `/upload` 只查挂载根与启用状态，不查模式（既存边界）。
`node:fs` 桥刻意不看模式：它服务宿主的记账调用，本地同一批调用同样
不受沙箱约束，而且它只看得到部署默认。

### 远端变更监视与流式读取

- **监听**：探测到 `inotifywait` 走推送（目录加 `-r`、文件不加，先 stat 判断类型），否则轮询
  （文件一次 `stat`、目录一次 `readdir` 快照）。基础间隔 2 秒，连续 15 轮无变更退避到 5 s、
  30 轮到 10 s，**任一变更立即回到 2 s**。推送的两条降级：建立期失败静默回落轮询；运行期
  断掉通过 `onError` 上报——失效的通知通道要降级，不能静默沉默。
- **元数据短 TTL**：`stat` / `lstat` / `readdir` 读路径缓存 1.5 秒（略小于最小轮询间隔，
  `src/fs/metadata-cache.js`），同 key 的在飞 Promise 共享、失败不缓存；写删、watch 检测到
  变更、mount/unmount 主动失效。非符号链接的 `lstat` 成功结果只向 `stat` 回填同一个原始
  `attrs`，`stat` 不反向回填 `lstat`，符号链接三种样本（目录/文件/坏链接）保持各自 key，
  避免 `stat` 跟随链接与 `lstat` 不跟随的语义互相污染。写前版本校验、围栏裁决与 watch 轮询
  **永不吃元数据缓存**。
- **`listDir` 直接消费 readdir 的条目属性**：响应本就为每条带回 `attrs`，N 条目目录由 1 + N
  次串行往返降为 1 次。
- **`streamText`**：复用元数据缓存确认类型与大小，按已知大小封顶并在短读时结束，消除末尾
  0 字节 EOF 读；仍逐 256 KiB 读取、增量严格 UTF-8 解码、首 8 KiB 做 NUL 抽样；消费方提前
  `.return()` 即关句柄，`inFlight` 全程钉住连接。
- **`workspaceFiles.read` 首页**：`offset === 1` 且 `size <= maxBytes` 时改走
  `readByteRange`（256 KiB × 4 窗口并发）一次取全，再与分页流共用同一套行切、严格 UTF-8
  与 NUL 规则；其余分页继续走 `streamText`。写冲突基线仍读取全量字节，不按缓存大小截断。

## 接管 ctx.sandbox.confine

这一层在 `ctx.shell` / `ctx.subprocess` **之前**，也是唯一一个"不属于本插件的 seam 却必须
先解决"的地方。宿主的命令通路是 **`resolve()` 拿 policy → `confine()` 包一层 runner → 才轮到
`spawn`**。而 `resolve()` 把远端会话 cwd **原样**返回，`confine()` 却把它当**主机路径**
realpath：Windows ACL 提供方直接 ENOENT、包成 `SANDBOX_PREPARATION_FAILED`，**命令根本
没起来**，本插件的 seam 一次都没被问到。

补丁把 policy 里 `ssh://` 的 `workspaceRoot` 换成真实存在的本机目录，其余字段原样带过。替身
根三条硬约束：

- **必须是 `tmpdir()` 的子目录**，不能是它本身——相等时 `relative(root, tmpdir) === ''`，
  提供方会判"temp 在 workspace 内"并抛 `SANDBOX_INVALID_TEMP_ROOT`；
- **必须稳定**——提供方按 root 缓存 ACL 授权，换目录就是每条命令泄一个常驻 ACE；
- **绝不动 `sandboxPolicy.resolve`**——`workspace-write` 的会话级收窄正是拿那个拼写比较。

这不是放行：这条路本来就完全跑不起来；替身根是插件自己的空目录，真正执行远端命令的是后面
几个补丁（它们重建 argv）。包装层还要把返回值与同步/异步形态原样透传，调用方据此判定 runner
失败与拒绝信号。

## 接管 ctx.shell

- 命令组装成 `export <白名单变量>; cd '<远端路径>' && <命令>`，远端登录 shell 按 POSIX 执行。
- **环境变量是白名单不是黑名单**：`DSH_` / `GIT_` / `LC_` 三前缀 + 八个具名变量；新增变量默认
  **不**越过 SSH。值为 `undefined` 的跳过——本地视作"不设置"，远端 `export KEY='undefined'`
  恰好相反（曾让远端 git 去读 `./undefined`、以 128 退出）。
- **退出状态**：ssh2 退出码初始是 `undefined`，只有 `exit-signal` 才置 `null`，两者都表示
  "从未上报状态"、必须报连接丢失（只判 `=== null` 会把断连当正常完成）；真正的非零退出是
  有效结果。
- 输出 UTF-8 流式解码、按**字节**记账；未产生输出且未超时的断连可重试一次，已产生输出的
  不重试（避免副作用命令重放）。`kill()` 5 秒宽限后丢弃整条连接，保证 handle 不挂死。

## 接管 ctx.subprocess

- **白名单**：`argv[0]` 按 basename 翻译，其余**同步抛错**——静默在本机跑会给远端 cwd 一个
  悄悄错误的答案。
- **运行器包装先剥掉**：`workspace-write` 下 argv 可能是 `[landlock-run …, git…]`、
  `[node, runner.js, …]`，打包版更是 `[DeepSeek Harness.exe, runner.js, …]`。不剥就等于把官方
  "变更请求"面板整条拒掉。只在**已认出运行器**的分支里找 `--`，且打包可执行文件必须与本进程
  `process.execPath` 同名同身份——用户自己的 `git -- status` 不会被误伤。
- **scratch 镜像**：变更追踪把本机 `mkdtemp` 快照通过 `GIT_OBJECT_DIRECTORY` /
  `GIT_INDEX_FILE` 交给 git，远端看不见，路由层改写成远端 `/tmp` 下的同后缀镜像。
- handle 契约与本地子进程一致：`done`（掉线而进程未报状态也要 reject）、字节尾窗
  （`lossy` / `truncated`）、`terminate()` 走 TERM → 宽限 → KILL。

## 接管 ctx.ptcRuntime.resolve

PTC 程序由**宿主自己的 Node worker** 执行，cwd 只能是本机目录。provider 却把 cwd 默认成
`ssh://` 的工作区根，后果两层都在这一个字符串里：spawn 被远端桥拒绝（那条 argv 前没有沙箱
命名空间，不会被当运行器剥掉），以及每次求值的 `process.chdir('ssh://…')` 在 Windows 上被当
相对路径、`:` 非法。补丁只把返回 spec 里**远端**的 `cwd` 换成替身根，其余字段原样带过。

**边界**：程序**调用的**工具仍走会话的远端目录；程序**自身**的 `process.cwd()` 与相对
`import()` 从本地 scratch 解析——worker 的 bootstrap 在宿主包里，远端既没有它、也不一定有
Node。

## 内建桥接（node:fs / node:path）

大量宿主子系统在 agent 存在之前就直接调内建模块（建会话前 `mkdir`、注册表 `realpath` +
`stat`、写 header 前 `isAbsolute` 校验、变更追踪折叠 git 输出、`@` 补全 `readdir`）。桥只拦截
`ssh://`（以及已学习的 scratch 镜像与裸远端路径），其余逐字节转发，再用
`syncBuiltinESMExports()` 让 ESM 绑定也生效。

| 桥 | 行为 |
| --- | --- |
| `mkdir` / `readdir` / `rm` | 走 SFTP，受围栏约束 |
| `stat` / `lstat` / `realpath` | **身份探针**，见下 |
| `copyFile` / `open` / `readFile` | 走 SFTP，单次读封顶 256 KB |
| `isAbsolute` | `ssh://` 恒真 |
| `resolve` / `join` | 折叠成规范远端拼写 |
| `relative` | 同别名给 POSIX 相对段（变更面板的显示路径） |

**身份探针不得拨号**——这张表里最重要的一条。这些方法由宿主在用户操作**之前**主动调用，而
`acquire()` **就是建立连接**：照直写，"启动 DSH"就等于"把所有已挂载主机连上"。

| 情况 | 行为 |
| --- | --- |
| 有活连接 | 走 SFTP 取真实属性（仍能报出"远端已删除"） |
| 无活连接、在已挂载根内 | 合成一个目录 `Stats`；`realpath` 返回词法规范拼写 |
| 无活连接、在根外 | `ENOENT` |

中间那行是刻意的：DSH 用这些探针判断"会话是否仍属于某个工作区"，抛错会让注册表把会话从
记账里剪掉。同一原则适用于**已学习的裸远端路径**（某条 `ssh://` 命令的 cwd 被记下，让变更
追踪拿到的裸路径也能读）：命中**不是授权**，仍要求落在挂载根内；无活连接时内容读 `ENOENT`；
超过 256 KB 抛 `EFBIG` 让宿主按"缺席"处理；同一路径被两台主机声明则 `ENOENT`——宁可读不到，
不可读错机器。

### 两种拼写：`processPath` 答哪一个

同一个远端目标在插件里有**两种拼写**，用途不同、不可互换：

| 拼写 | 谁用 | 从哪来 |
| --- | --- | --- |
| `ssh://<别名>/<路径>` | 会话头 `cwd`、工作区记录 `path`、`fs` 缝的身份 | `processPath()`、`realpath()` |
| `/<路径>`（裸 POSIX） | 远端命令的 `cwd`、git 的输出、变更追踪的 capture | `resolve()` 拿到远端 cwd 后的执行世界 |

DSH 0.3.0 把新会话的 `cwd` 记成 `processPath(await fs.resolve(cwd))`，再用 `realpath` +
`stat` 跟工作区记录比对。**所以 `processPath()` 必须答 `ssh://` 那一种**——0.3.0 之前它答裸
路径，裸路径在 Windows 上过不了 `fullyQualifiedWorkspacePath()`（无盘符的 POSIX 绝对路径不算
全限定），`attachSession()` 抛 "its cwd … does not resolve"，会话建出来却进不了侧栏，历史里
留下一批只有 header 的空壳。

裸拼写没有被丢掉，只是换了出口：`resolve()` 拿远端 `cwd` 的裸绝对路径仍按远端理解，
shell / subprocess 补丁把 `ssh://` 翻译成裸拼写给远端，变更追踪的 `captureFile()` 那条裸路径
经学习表（`capture-paths.js`）回到 SFTP。**判断某个调用要哪一种，看它是要"身份"还是要
"执行"**：比对、记账、当 key 用 → `ssh://`；喂给进程、喂给 git → 裸路径。

宿主 `bash` / `pwsh` 会在接缝之前按宿主平台规则解析模型给的 `workdir`：远端会话下附加目录的裸 POSIX 绝对路径
（如 `/srv/other`），Windows 宿主拼相对路径则得到 `ssh://box/ws\sub`；Windows 的
`isAbsolute('ssh://…')` 也是 false，模型直接传完整 `ssh://` 时 `bash` 会拼出 `ssh://box/ws\ssh://…`，
`pwsh` 用 `path.resolve` 则会把相对 `workdir` 拼成本机盘符路径 `F:\…\ssh:\box\ws\sub`（接缝按末段独立
`ssh:/` 恢复别名与已归一路径）。
shell 缝入口用 `resolveRemoteShellWorkdir()` 判定执行世界：`ssh://` 拼写一律远端（先把 `\`
折成 `/`，出现宿主二次拼接时解包内层完整 `ssh://` 目标）；裸 POSIX 绝对路径归会话主机（先问本机直通匹配器，命中则留在本机）；相对名、
盘符、UNC 与 `local:` 原样交给本地执行器。会话主机取自 `sandboxPolicy.workspaceRoot`，
缺席时按 `DSH_SESSION_ID` / `sandboxPolicy.sessionId` 查 sessions 记录。

### 一处补丁打不到的地方：按值捕获的 schema

`dsh-working-directory` 把 `isAbsolute` 当**值**交给 zod 的 `refine`，而
`syncBuiltinESMExports()` 只更新 ESM **绑定**——按值捕获的那份永远是原函数。后果：会话头
校验能过，但**读历史**时 `viewSchema.parse(header.cwd)` 失败，浏览器显示"历史加载失败：
Invalid input"。插件把已注册单元的 schema 换成惰性判定，只放宽 `ssh://`：0.2.x 的
`registrations` 表放宽 def 的两个 schema；0.3.0 的 `viewCells` 表存的是擦除副本，只放宽
`wire.viewSchema`（其余读面全汇到同一个校验）。

这是**临时补丁不是能力**，上游改成就地调用后它就该消失。所以安装时先探测宿主状态，结论记成
显式状态（`fixed` / `broken` / `pending` / `already` / `unprobeable` / `disabled`）而不是布尔
——"探不到"与"仍然是坏的"必须能区分。结论进 `ssh_workspace_status`，**不走 `ctx.logger`**
（本部署没有 console exporter，写进 logger 等于写进注释）。

### 接缝接管的结果表（seams）

| 状态 | 含义 | 算问题 |
| --- | --- | --- |
| `installed` | 装上并通过形状验证 | 否 |
| `absent` | 这份组装根本没有该服务 | 否 |
| `failed` | 服务在，但**形状被证伪** | 是 |

- **形状是第三件事**：方法名还在、类型还是 function，不代表它还在读那个参数位。形状在
  [host-shapes.js](../src/core/host-shapes.js) 成表，安装**之前**逐条纯读探测——装完再探读到
  的是我们自己的 rest 参数，检查会变成自证。
- **证伪才拒绝**：Cordis 把方法包成 traceable Proxy，`toString` 只答 `[native code]`；代理
  转发 `.length`，所以"下界 ≥ 要求"能证参数位存在、"下界 < 要求"什么也证不了。读不到只是
  `unprobeable`，接缝照装并记 `shape unverified`。曾把它当 `failed`，结果 7 个接缝全"失败"、
  `node:fs` 桥没装，新建会话时报 `failed to ensure project directory "ssh://…"`。
- **失败不能升级成插件下线**：安装函数形状不对时是 `throw` 的，而它跑在 `ctx.inject` 回调里。
  `installSeam()` 把抛出改成记录 + 退化成 `undefined`，代价限制在受影响的那一项能力上。

### `workspaceFiles` 的 `ssh://` 桥（src/fs/workspace-files.js，接缝 `PATCH-workspace-files`）

宿主原生侧栏「文件」树、侧栏搜索框和 `dsh-resource://file/session/...` 资源读取走的是宿主自己的 `ctx.workspaceFiles` Remote 服务（`list` / `stat` / `read` / `readBytes` / `changes` / `search` 共 6 个方法），位置参数是 `location = { path, hostId? }`（`path` 取自会话 `workingDirectory`）。对远端会话这个 `path` 是 `ssh://<alias>/<abs>`，而宿主的 `workspaceFiles` 授权器用自写的 POSIX / `\` / 盘符 `assertAbsolutePath` 判绝对路径，**在到达 `ctx.fs` 之前就拒绝 `ssh://`**，报 `gateway/bad-request: path must be an absolute path`（界面显示「远程工作区 读取失败：path must be an absolute path」）。

本桥只做普通 own-property 包装（不修改宿主源码、不进 `src/patch/`、不登记 `upstream-contract` 或上游 workaround 编号，因为它是补 `ssh://` 能力的接缝桥，不是绕上游缺陷的临时补丁）：

- `ctx.inject(['fs', 'workspaceFiles'])` 同时等服务就绪后，经 `installSeam('PATCH-workspace-files', ...)` 安装并登记 6 个 `workspaceFiles.*` 形状（`location` 必须在第 2 参，`read` 的 `range` 与 `readBytes` 的 `options` 在第 3 参；`search.location` 允许参数个数 `>= 3` 以兼容旧版三参 `search(scope, request, signal)`）；卸载时恢复每个方法的原始属性描述符（原本继承自原型就 delete own property，Gateway 的 `Reflect.get` 自然落回原型方法）。
- 只接管 `unfoldRemoteSpelling` 后仍为 `ssh://` 的位置（`search` 还要求第 3 参 `request.query` 为字符串，旧版三参调用的第 2 参是 request、第 3 参是 signal，因此天然透传）：`list` / `stat` / `read` / `readBytes` / `search` 非 `ssh://` 原样调用捕获的原方法（`this` 与实参原封不动）；`changes` 非 `ssh://` 用 `yield*` 透传原生成器。
- 嵌套 `ssh://` 解包（`unwrapNestedRemoteSpelling`）：浏览器侧树组件的 `resolveWorkspacePath(cwd, entry.path)` 只认本机 `/` 或盘符绝对路径，当 `cwd` 与 `entry.path` 都是 `ssh://...` 时会把 `entry.path` 再拼到 `cwd` 后（得到 `ssh://alias/a/ssh://alias/a/f`）。归一化后的远端路径段不含 `ssh://`，所以桥从第二个 `ssh://` 起截取内层拼写（支持多层嵌套），让「点树里的文件节点打开右侧预览」正常工作。
- 围栏 fail-closed：目标 `alias` 必须匹配会话 `workspaceFileScope.roots` 里同主机的远端 `rootDir`（或 roots 为空时回退会话 cwd），`remotePath` 必须是某个匹配根的本身或 `/` 分隔子孙（拒绝字符串前缀陷阱如 `/srv/app-evil`）；`location.hostId` 非空时报 `host-not-authorized`。所有字节与文本经已接管的 `ctx.fs` 走 SFTP。
- 返回值严格对齐宿主 `typert` zod 输出 schema：`list` 的 `type` 只出 `'file' | 'directory' | 'other'`（`symlink` 解析目标类型，解析不到给 `'other'`）；`absolutePath` 统一规范 `ssh://` 拼写、`version` 为字符串，`changes` 帧与 `stat` 用同一 `absolutePath`；错误用 `RemoteError`（含结构化 `isDSHRemoteError` 回退，跨 Gateway 保留 `code`/`details`），watch 建链或传输失败抛 `workspace-file/watch-unsupported`，侧栏据此静默退化为手动刷新而不把目录标红。
- `search` 用 `ctx.fs.listDir` 做有界广度遍历（不用 `ctx.subprocess` 起 `rg`：既不要求远端装有 ripgrep，也不依赖远端 `subprocess` 的流式 stdout），并按上游规则裁剪：大小写不敏感子串，无 `/` 匹配条目名（含由命中文件推断的祖先目录名），有 `/` 匹配相对 `location.path` 的 `/` 分隔路径；结果按深度再按路径字典序排序，受 `search.maxResults`（默认 512）、`search.maxEntries`（默认 100,000）与 `search.timeoutMs`（默认 30 s）约束并正确给出 `truncated` / `incomplete`。支持 `includeHidden`、`excludedPaths`（不含 `/` 按名称、含 `/` 按相对子树排除）与 `respectGitignore`（读取根及嵌套 `.gitignore` 与 `.git/info/exclude` 的常见规则：`*`/`**`/`?`、尾部 `/` 仅目录、含 `/` 锚定、`!` 反选；全局 git exclude 与 `git config` 特殊规则不在此展开；符号链接与 `.git` 等 VCS 元数据目录不进入结果，与上游 `rg --files` 一致）。超时抛 `workspace-file/search-failed`，调用方取消保留原始拒绝原因。

## 工作区登记

`WorkspaceRegistry.create()` 内部用 `fs.realpath` 规范化路径，`ssh://` 永远过不了。插件改用
同一份持久化路径的 `createCanonical()`：保留完整持久化与顺序写入，只跳过 realpath 断言。被
服务的根在内存里、登记是持久的，所以重启后 `ctx.inject(['fs', 'workspaceRegistry'])` 会把
所有 `ssh://` 项重新 `addRoot`——否则会出现"UI 里有、文件却打不开"。

**附加远端目录（环境 `resources`）**：一个工作区的环境 `resources` 里除主根外的 `ssh://` 目录
同样要挂载才可达。启动恢复与对账收尾按未 detached 的工作区枚举环境全部 `ssh://` `resources`，
当前挂载根里没有自身或祖先覆盖时补 `addRoot`；已停用（detach）工作区的附加目录不复活，停用主机
（`disabledHosts`）的目录跳过。在「编辑工作区」中添加目录时先以 `register: false` 挂进内存并登记
30 分钟 TTL 的租约；租约 token 由与外层编辑弹窗同生命周期的 slot 包装组件（`EditProjectFlowSlot`）统一
持有并在外层弹窗关闭时释放一次（目录选择子流程每次关闭弹层会被卸载，不在此时释放，避免选完尚未保存就
提前撤挂）。对账（`POST /api/dsh-ssh-workspace/extra-dir-leases/reconcile`、外层弹窗关闭释放租约、打开弹层、
服务端 `domain/changed`（仅 `domain === 'workspace'`）在 `resources` 落盘后立即补挂、周期清理、启动与页面
卸载 beacon）只调用 `router.removeRoot` 摘掉未保存且无有效租约的挂载根，
不写停用标记、不调用 `disableRoot` / `disableWorkspace`，也不触碰登记主根与其它入口挂载的根。

## 远端技能发现（src/surface/remote-skills.js）

注册的 provider rank **250**，夹在项目级（100 / 200）与用户级（400 / 500）之间：同名远端技能
压过用户级、让位给项目级。三处不能复用宿主代码：`discoverRoot` 用 `node:path.join` 拼
`SKILL.md`，Windows 上得到 `.\ssh:\box\…`，候选被**静默丢弃**（所以自建循环、全程
`normalizeRemotePath`）；frontmatter 解析是宿主私有函数（自写子集解析器）；`validateCandidate`
在 `list()` 的 `try` 之外且会 `throw`，一个非法候选会让整个会话的技能目录读取失败（所以返回
前就滤掉）。读取围栏是自己的：`readText` 只判停用，所以 `get()` 加载正文前先
`assertFencedRealpath`。

两个后续行为落在这里：

- **写后即时失效**：`noteWrite(alias, remotePath)` 由路由层经依赖注入调用（路由不
  import 本模块，组合点在 `src/routes/routes.js`，`src/index.js` 桥到 provider 实例）。
  覆盖创建 / 重命名 / 删除、编辑器保存（`write-text` / `edit-text`）与上传落盘（单文件
  上传、分片上传的最终发布分支）。只有写真正落盘才调用；provider 把路径（支持 `ssh://`
  拼写与裸远端路径）与该主机当前配置的技能根（缓存中已有 cwd 的工作区根 ∪ 已开启的用户
  根）做词法匹配，命中才 `invalidate()`（清缓存 + 通知宿主 registration），普通工作区
  写与失败写零成本穿过。
- **可选 HOME 根**：`remoteUserSkillDirs`（默认空，仅白名单主机生效）把
  `<HOME>/<相对目录>` 追加为发现根。HOME 用 `printf '%s' "$HOME"` 一次只读探测取得并按
  别名缓存（跨失效保留——HOME 不因写技能而变；探测失败不入缓存，下次重试）。探测失败只
  跳过用户根并记 `degraded` 诊断，`complete` 保持 `true`：宿主对 `complete: false` 会
  保留旧目录，若如实降级会让新工作区技能被冻住。`get()` 的围栏根 = 工作区根 ∪ 各
  `<HOME>/<dir>` 本身，不含 HOME。

## 引擎与连接模型

每别名一条 ssh2 长连接 + 一个常开 SFTP 通道（一次工具调用会发很多小操作）；命令在同一条连接
上另开 exec 通道；大文件流式读取按需开**第二条** SFTP 通道，让统计、列表与监视不排队。默认：
连接 15 s / keepalive 15 s / 空闲 30 分钟回收（有请求在飞不回收）/ 重连 1 s 起指数退避、60 s
封顶，均可在配置 `engine` 段覆盖。SFTP 通道打开默认 15 s、单次 SFTP 请求默认 30 s 超时
（非法值或 `0` 回落默认，不可禁用；与传输截止时间叠加按先到者）；超时、通道 `error` /
`end` / `close` 与同步 `Not connected` 都会把记录标为 broken 并摘池，由既有的重连与
`replay: 'safe'` / `outcome: 'unknown'` 分支接管。握手做主机密钥校验：首连未确认的键拒绝并返回
`hostKeyUnpinned`（用户确认后才 pin），已记录指纹不一致拒绝并返回 `hostKeyMismatch`；ssh2 失败映射为
稳定 `FsError` 错误码（先按错误 `code` 查表，消息正则仅末级回退），消费方只按码分支。

连接记录上另有惰性打开的传输专用 SFTP 会话 `transferSftp`（`withSftp` 传 `{ lane: 'transfer' }` 时使用），
供单文件上传/下载的字节流读写，与默认 `control` 通道隔离；它单飞打开并复用，打开失败发 `degraded` 诊断并
抛错，**不回退到控制通道**。控制或传输任一通道异常关闭时连接记录标 broken 并统一清理两条会话，下次使用
重连后重建。

### 后台重连（src/engine/reconnect.js）

别名一台状态机，由**连接意外关闭**驱动（所有主动路径都先摘池再 `end()`，所以"仍在池中"等价于
"不是我们关的"）。**停止规则比延迟阶梯更重要**：每次尝试前重问"还有人要这条连接吗"（已挂载
根 / `holds > 0` / 有 enabled 的保存转发），三者皆无就停——所以卸载最后一个工作区不会引起
后台拨号。不可恢复的错误标 `fatal` 后立刻停。恢复回调只由后台循环调用，否则每次首次连接都
像一次"恢复"，会重开用户关掉的隧道。

### 主机硬停用（src/hosts/disable.js）

准入门 + 拆除，不是 UI 状态：`acquire` / `exec` / `openChannel` 一进来就 `assertHostEnabled()`，
被拒的 `exec` 仍写审计（`refused: true`）。拆除顺序：**先持久化**（写失败就整体失败）→
**关闸** → 在途命令 → 池化连接 → shell → 转发 → 监视 → 终端。闸门必须早于拆除（否则后台重连
能在这几步之间重新拨上），池化连接必须最后丢（前面每一步还要用它道别）。`enable()` 只持久化
并开闸、**不拨号**——开关是权限，拨号是另一件事。会话与工作区属于宿主，插件不关它们。

### 命令审计的落盘与终端捕获（src/engine/command-log.js）

环在内存里，落盘是外围：磁盘为 **append-only JSONL**，1 个活动段加 3 个轮转段，默认磁盘
上限 4 MiB（可设 256 KiB–64 MiB，每段上限为总预算的四分之一），每次写入在跨进程文件锁内
追加、轮转，并同时严格保证四段总字节数与总行数不超限；行数裁剪优先删整段，只有最旧段超出
时才原子重写该段。一次批量追加只在打开活动段时开一次文件、每段 fsync 一次；追加中途失败
只回退已确认写入的行，并修复可能留下的半行，轮转过的旧段不会被误截断。段索引记录每段的
字节数与行数，文件大小匹配时直接复用，不匹配才重新解析；完整坏行会跳过并只告警一次。
启动加载会先收紧目录与已有段权限（0700 / 0600）、迁移旧文档、修复活动段尾部，并按当前
保留条数与磁盘上限裁剪已有文件。陈旧锁不会每两秒刷屏：首次告警后退避到 30 秒重试，待写
队列继续保留。每条记录带 `writerId` 与 `id`，读取在锁内合并盘上所有段与本进程内存环
（按 `id` 去重、按时间与 writer/seq 排序），所以多个进程能看到彼此刚记下的命令。旧单文档
`dsh-ssh-commands.json` 在启动或首次写入时迁移，成功后删除；损坏的旧文件保留并告警一次，
其字节仍计入磁盘用量。读盘失败时 `readRows()` 返回 `diskError`，`GET /audit` 把它带给面板，
内存环里的行仍然可用；无磁盘写入器时的回退路径先按完整环计算 `total`，再截取 `limit`。
每条记录还带一个受限的 `origin` 来源：能力探测与 shell 探测记 `probe`，模型命令记 `tool`，
后台命令记 `background`，持久 shell 与终端分别记 `shell` / `terminal`，传输、文件删除与
面板探测分别记 `transfer` / `fs` / `route`，测试可显式记 `test`；未知调用者记 `other`。
旧记录没有该字段时，`shell` / `terminal` / `background` 按通道补全，其余旧 `exec` 行保持
未标注，不按命令文本猜测。
上界各管一层：保留条数 1–2000 同时约束内存环、界面窗口与磁盘总行数，字段写入时就截断，
脱敏只在两条出口做。写入失败保留待写队列并退避重试，记 `warn` 与诊断环——一份日志不能
让它描述的那条命令失败；诊断导出里的命令计数取内存环当前条数，不再拿本进程 `sequence`
当历史总数。终端捕获用状态机把击键重建成行，明确**不是**行编辑器模拟器；
馈入点在通道接受**之后**，被闸门拒绝的字节没到远端。

`ssh_workspace_exec` 的 `timeoutMs` 是**调用方的等待预算**而不是远端进程寿命：有任务注册表与会话归属时，命令一开始就作为后台 job 登记（job 内 `engine.exec` 以 `timeoutMs: 0` 运行，审计只记一条 `channel: 'background'` 记录）；预算内完成则把原内联结果交还调用方，超预算只结束本次等待、返回 `jobId` 与 `promoted: true`，远端命令继续运行，由 `job_output` 取输出、`job_kill` 停止。没有 jobs、缺归属或非正预算时回退为原内联执行与超时终止；断线 `outcome: 'unknown'` 语义不变。

### 编译诊断解析与路径归属（src/core/compiler-diagnostics.js）

`ssh_workspace_exec` 内联完成时把合并的 `stdout`/`stderr` 交给纯词法解析器 `parseCompilerDiagnostics`：模块零 `import`、不执行命令、不读远端或本机文件、不发网络请求，因此解析失败只返回空数组，绝不会让命令调用本身失败。支持 GCC/Clang 冒号式与 tsc 两种常见格式，默认上限 200 条诊断、单条消息 240 字。消息字段做凭证脱敏（`password=`、`token:`、`Authorization: Bearer ...` 等形状替换为 `<redacted>`），但**刻意不调用通用路径 `maskText`**：诊断路径是模型定位代码的核心信息，把 `/home/alice/project` 遮掉会让结果不可用。`diagnostics` 在 output schema 中是非必填数组，因为模式拒绝、确认拒绝与后台 job 返回不经过这条解析路径；不变量由测试钉住——`openable: true` 必有字符串 `target`，`openable: false` 绝无 `target`。

路径归属规则刻意收窄（`mapExecDiagnosticPath` 纯函数，同步返回）：远端绝对路径与显式 `ssh://` 必须属于命令目标 `alias` 且落在当前挂载根（`router.listRoots()`）之内；相对路径按 `exec` 的 `cwd` 再按会话 `workingDirectory` / `header.cwd` 拼成远端绝对路径后核挂载根；`local:` 或盘符路径必须经 `router.passthrough.matches` 确认属于本机直通。任何一条不满足都返回 `{ path: 原路径, openable: false }`，不猜别的挂载别名、不跨主机映射。`execTool` 的 `render` 仍输出纯文本诊断列表（最多 50 行），因为宿主 Markdown 链接点击链路没有 `file:line` 解析入口，伪造链接只会误导模型；需要跳行时走 `openFilePreview(sessionId, path, { line, col })` 定位层（见 `docs/ui.md`「按行定位」）。

## peer 解析（src/core/peers.js）

宿主包（`ssh2` 之外的 `@deepseek-ai/*`）不写进本插件依赖，运行时按序解析并记忆化：本包自己的
`node_modules`（profile 安装时即 profile 的依赖树）→ `DSH_PEER_ROOT`（可用路径分隔符列多个）
→ `DSH_PROFILE_DIR/node_modules` → `$DSH_HOME/profiles/<DSH_PROFILE>/node_modules` 及常见
profile 名 → 部署自带树（`app.asar/dsh/node_modules` 等，由 `process.resourcesPath` /
`execPath` 推出；普通 Node 下这些路径不存在，探测即跳过）。

## 本机 ↔ 远端传输

单文件双向 256 KiB 分块。上传**先写同级暂存名、成功后 rename 发布**，所以任何时刻目标要么是
旧内容、要么是完整新内容；下载读至 EOF 而不依赖 stat 时的长度。字节流读写走传输专用 lane，围栏、
mkdirp、暂存发布与 digest 探测走控制 lane。分片并发由 `transferConcurrency` 控制：默认 `1` 走原串行
分支，配 `2`–`4` 时最多同时发出对应数量的偏移不重叠分片，进度与续传只按连续完成前缀推进（并发上传
在 sidecar 记 `contiguousBytes`），失败或取消停止派发新分片并把暂存收缩到连续前缀（收缩失败则删除暂存），
写分片失败不自动重放。目录传输三级快路，
`transferTree` 是前门，结果里的 `mode` 说明实际走了哪条：

| 模式 | 条件 | 做法 |
| --- | --- | --- |
| `packed` | 有可用 `tar` | 整棵树打成一条流（边写边算 SHA-256）写远端暂存，宿主的 `tar` 解开 |
| `incremental` | 没有 `tar` | 一条 `find -printf` 取远端身份，`大小:mtime` 相同就不传 |
| `per-file` | 都不成立 | 原来的逐文件遍历 |

`incremental` 的形状不是预期就返回 `per-file` 而**不是猜**——`-printf` 是 GNU 专有。上限
（单文件 1 GiB、成员数、解包字节）在**运行中**也守：循环累计实际字节，越过就中止。

浏览器打包下载用的手写 ZIP writer 对每个文件条目流式写 data descriptor（本地头 bit 3 置位、
本地头 CRC/大小为 0，描述符带可选签名 `0x08074b50` 并跟随 CRC 与压缩/原始大小；ZIP64 时大小字段为
8 字节），中央目录是权威长度来源。`archive-smoke` 除字节级断言外还用 Python `zipfile` 与系统
`unzip -t` 做独立读取校验；本机缺 `unzip` 时明确 SKIP（partial），CI 显式安装 `unzip` 且缺失即失败，
`scripts/reverse/reverse-verify-archive.mjs` 变异的是测试实际读取的 `src/` 源码锚点。

**下载与预览是同一条路由**：`GET /download` 直接写字节（base64 会放大三分之一、且受 4 MiB
请求体上限约束），`inline=1` 时支持单区间 `Range`，图片、音视频与 PDF 能直接喂给
`<img>/<video>/<embed>`。**活动内容不按调用方说的来**：`contentPolicyFor()` 是 `/download`
的 disposition 与 content-type 判定点，HTML / SVG / XML / JS 一律不许 inline——它们会与插件的
管理路由**同源**执行，工作区里谁写进一个 HTML，预览时就拿到了调用 `/hosts` `/status` 的身份。
显式 HTML 预览走独立的 `/html`：它只在沙箱 iframe 里打开页面，响应头直接带 `SANDBOX_CSP`
（`sandbox` 指令、`default-src 'none'`，无 `allow-scripts`）与 `x-content-type-options: nosniff`，
iframe 上也没有 `allow-same-origin`。

**目录选择器改成一转往返**：`readdir` 对每条都要服务器 `lstat`，几万条的目录在慢链路上几十秒
不返回。选择器只要名字、只要目录，于是改走一次 `ls -1ap` 过 `awk`，上限在远端就生效。任何
形状不符都回退 SFTP——这是优化不是第二套实现，解析器一开始猜，两种列法就会悄悄分叉。这条
exec 带 `audit: false`：界面读取和 `readdir` 同性质，记进去只会把真跑过的命令冲走。

## 客户端半边

- 通过 `slots` 挂面板、锚定菜单（`priority: -100` 遮蔽原生双入口）与目录对话框。
- **工作区标记是 DOM 装饰**：不删改 React 节点，隐藏原生图标、插入自有 svg，
  MutationObserver 自愈重扫。
- **右键菜单是"模型 + 一个渲染器"**：曾经有第二个渲染器（交给宿主的 `ctx.contextMenus`），
  结果同一手势在本地与远部长成两张脸，那条路已删。模型不发请求，打开永不等网络；只读策略
  后到，命中就把写动作就地 `disabled`。
- **接口安全**：路由默认只服务**回环请求**，且要求 `Host` 头精确为本机监听端口——仅凭回环地址
  挡不住 DNS rebinding。`allowLan` 显式开启，或未配置时跟随 webserver 绑定地址（绑定具体
  非回环接口地址或通配 `0.0.0.0` / `::` 即启用，见 `src/routes/kit.js` 的
  `resolveAllowLan`）后，来源放宽到私网段，`Host` 仍须匹配本机真实网卡地址或
  `allowedHosts`，公网来源与不匹配的 `Host` 都被拒。POST 额外要求
  `content-type: application/json`，把整类跨站表单写请求挡在门外。
- **桌面里的上传是分片那条**：`dsh-app://` 承载不了 Blob 请求体，原始字节的 `upload` 在网络
  层就失败；JSON 分片的 `upload-chunk` 才是可用路径，客户端按 `location.protocol` 二选一。
- **行操作有身份**：`createOperationController` 持有局部 id 与 AbortSignal，`await` 之后必须
  重新 `isCurrent()` 才能改界面。

### 文件树 Git 状态徽标（只读）

链路：既有 `client.marks.js` chunk 内的 `src/client/marks/git-status.js` 扫文件树行 →
`GET /api/dsh-ssh-workspace/git-status?session=<id>&root=<tree root>` → `src/engine/git-status.js`
的 `readGitStatus()` → `ctx.subprocess.spawn`（`patch-subprocess.js` 按 cwd 本机 / SSH 分流）→
`git --no-pager -c core.quotePath=false rev-parse --show-prefix` 与
`git --no-pager status --porcelain=v1 -z --untracked-files=normal`。真实 Git 的 `status`
不支持 `--relative`，所以先用只读 `rev-parse` 取树根在仓库内的前缀，再由纯解析器过滤树根
之上的条目并去掉前缀；两条命令共享同一个 `AbortSignal.timeout` 与硬化环境
（`GIT_CONFIG_COUNT=0`、`GIT_TERMINAL_PROMPT=0`、`GIT_OPTIONAL_LOCKS=0`、`LC_ALL=C`、`LANGUAGE=C`）。
本地超时 3 秒、远端 10 秒；stdout 上限 1 MiB、条目上限 5000，超限返回 `truncated: true`。

路由只接受该 Session 的 cwd 或其工作区根 / 附加目录内的 `root`（本地 normalize 后 Windows
大小写不敏感，远端精确），越界或非法拼写直接 400 `ROOT_OUTSIDE_SESSION` / `BAD_ROOT`，
不执行 git；缺省 `root` 取 Session cwd。响应只带树根相对 POSIX 路径，不带绝对路径或
`ssh://` 前缀。服务端不缓存结果，只按 `world + root` 合并在飞请求。非仓库返回
`available: false, notRepository: true`；未装 git / 超时 / 输出上限等失败返回
`available: false` 并写入诊断环，不向浏览器弹错。

客户端**复用现有 `client.marks.js` chunk**，不新建 chunk。它读
`[data-files-state="tree"]`、`data-files-root`、`[data-sidebar-right-session]` 与
`li[data-files-entry][data-files-path]`，路径先经 `unfoldRemoteSpelling` 归一，按根拼相对路径
查表（Windows 本机整串小写、远端保留大小写），再把徽标放进宿主 `div.row > div.accessory`
（缺失时追加到行末）；不删、不改、不移动宿主节点，找不到根 / 会话 / 行时静默不显示。
宿主 `FileNavigator` 调用 `sidebar.files.tree` 时未传 accessory slot（默认 `EmptyAccessory`），
所以这里只能做 DOM 装饰；`host-parity` 的 `ui-surface` 探针会核对宿主文件树行结构。

## 判据与边界

**"没问到"不等于"没有"**——它决定了上面很多看起来啰嗦的形态：能力探测没有完成标记就是
"未知"而**不是**"工具缺失"；远端技能读失败给 `complete: false` 并保留已读候选，宿主据此不
缓存；接缝探不到形状是 `unprobeable`、照装并标注，不是判失败；被闸门拒绝的命令审计仍留一行；
后台重连"放弃"与"还没试"是两种状态。

**已知边界（不是 bug）**：命令不受沙箱收窄（跨不过 SSH）；绕过 `ctx.fs` 的读取碰不到直通与
围栏（dsh-ops 的 worker）；远端是 POSIX 方言，`inspectForeground` 返回 `undefined`（拿不到
前台进程组，给错答案更糟）；同一秒内等长的连续改写可能不触发刷新（元数据没有亚秒时间戳）；
主机上新装 shell 而连接从没断过时菜单看不到它（缓存无 TTL，重连即刷新）；会话与工作区属于
宿主，停用主机不关闭它们。

## 相关

[features.md](./features.md) · [protocol.md](./protocol.md) ·
[development.md](./development.md) · [upstream-workarounds.md](./upstream-workarounds.md)
