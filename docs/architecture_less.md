# 架构速览

> 精简版架构说明。完整推导、真实故障与实测数据见 [architecture.md](./architecture.md)。

一句话：**不修改 DSH 源码，在部署已经挂好的那些 seam 上打补丁**，把 SFTP 远端接进
`ctx.fs`、`ctx.shell`、`ctx.subprocess`、`ctx.terminalController` 和浏览器界面。

## 1. 两半各自加载

| 半边 | 入口 | 加载方式 |
| --- | --- | --- |
| 宿主 | [lib/index.js](../lib/index.js) | 普通 Cordis ESM 插件，`ctx.inject([...])` 按服务出现时机接管 |
| 客户端 | [lib/client/client.js](../lib/client/client.js) | DSH 客户端模块加载器执行，无构建步骤 |

宿主半边**不静态依赖** `fs`：`ctx.inject(['fs'], …)` 在本地后端出现的那一刻才接管，
所以安装顺序无关。

客户端半边拆成多个手写 chunk：`client.chunks.js` 是启动清单，7 个启动期 chunk、若干
按需 chunk（面板、对话框、编辑器、文件预览、Markdown 等），外加一个构建产物
`client.editor-engine.js`。**启动顺序是一份可校验的声明**（`CHUNKS` 的 `borrows` /
`after`），由 `scripts/client-map.mjs --check-deps` 与源码双向比对——不是写死的批次，
也不是注释里的约定。

一次远端读取：

```
read 工具 → ctx.fs.readText(target)          target.targetKey = ssh://alias/abs/path
          → RemoteFileSystem（lib/fs/remote-fs.js）按拼写分派
          → 远端走 SFTP；其余拼写原样转发给部署自己的本地后端
```

## 2. 补丁的通用手法

所有 seam 都是同一个套路（[patch-fs.js](../lib/patch/patch-fs.js) 是模板）：

1. **不重新 `provide` 服务**——Cordis 不允许，且部署已经挂了本地实现；
2. 远端方法装成实例的**自有属性**（自有属性覆盖原型链）；
3. 其余方法**绑定原始 receiver** 转发——本地的沙箱围栏、版本守卫完全不变；
4. 装 `Symbol.for('dsh-ssh-workspace.installed')` 标记，卸载时删自有属性即复原。

| seam | 文件 | 接管后做什么 |
| --- | --- | --- |
| `ctx.fs` | [patch-fs.js](../lib/patch/patch-fs.js) | `ssh://` 走 SFTP，其余转发 |
| `ctx.sandbox.confine` | [patch-sandbox.js](../lib/patch/patch-sandbox.js) | 把 `ssh://` 的 workspaceRoot 换成真实存在的本机替身根 |
| `ctx.shell` | [patch-shell.js](../lib/patch/patch-shell.js) | `workdir` 是 `ssh://` 就在远端执行 |
| `ctx.subprocess` | [patch-subprocess.js](../lib/patch/patch-subprocess.js) | `cwd` 是 `ssh://` 时远端跑 rg / git；另接 `spawnTerminal` |
| `ctx.terminalController.shells()` | [surface/shell.js](../lib/surface/shell.js) | 菜单问远端主机，不问本机 |
| `ctx.ptcRuntime.resolve` | [patch-ptc.js](../lib/patch/patch-ptc.js) | 远端 cwd 换成本机 scratch 根 |
| `node:fs` / `node:path` | [fs-shim.js](../lib/fs/fs-shim.js) | 宿主内部直接调内建模块的那批调用 |
| `sessionProjections` | [patch-projection.js](../lib/patch/patch-projection.js) | 放宽 `isAbsolute` 的按值捕获（上游临时补丁） |

## 3. 路径怎么分类（`ctx.fs`）

`resolve` / `lstat` 的第一实参是**路径字符串**，所以路由只能看拼写。判定顺序：

| 输入 | 归属 |
| --- | --- |
| 自带 `ssh://` | 远端 |
| 裸相对名 + `opts.cwd` 是 `ssh://` | 远端（`@` 引用与补全插入的就是这种） |
| 裸绝对 POSIX + 远端 cwd | 远端主机根（与 `node:path` 桥一致） |
| 命中本机直通前缀 / `@` 引用表 | **本机**（判定先于远端分类） |
| `<scheme>:<abs>` | 剥成裸绝对路径后走上面同一套 |

两条必须记住的坑：

- **远端半边的 `resolve` / `lstat` 必须自己消化裸拼写**。转发给本地后端会被同一个
  `ssh://` cwd 再判一次远端，递归到 `Maximum call stack size exceeded`。
- **交回本地后端时必须去掉 `opts.cwd`**，否则同一个递归。

本机直通（[passthrough.js](../lib/fs/passthrough.js)）是词法前缀匹配，**不做 `stat`**；
它只改变「哪个世界」，不扩大本地可写根。唯一例外是**回退**：远端先答、missing 才试
本机拷贝，且受三道闸门（有本机后端 / 开关打开 / 被前缀或 `@` 点名）与一个方向约束，
只挂在读动词上——写、`glob`、`grep`、`listDir` 永不回退。

作用域只有 `ctx.fs`。绕过它、把路径直接交给子进程的调用（典型是 dsh-ops 的本机
worker）碰不到判定，会以 `EXECUTOR_UNAVAILABLE` 失败。这是结构性限制，插件不假装
覆盖，只在系统提示里说明边界与替代入口。

## 4. 写入围栏：三个问题，三个错误码

| 围栏 | 问的是 | 错误码 |
| --- | --- | --- |
| 沙箱模式 | 这个会话允许写吗 | `FS_SANDBOX_DENIED` |
| 挂载根（+ 该主机 `/tmp`） | 这个目录被服务吗 | `FS_OUTSIDE_WORKSPACE` |
| 工作区停用 | 用户把它关了吗 | `FS_PERMISSION_DENIED` |

几个容易写错的地方：

- **模式必须在远端重做一次**。本机的 `checkedTarget` 是原型上的方法，被本插件的自有
  属性覆盖后从不执行——少了这一步，`read-only` 会话照样能改写远端文件，且毫无提示。
- **模式取自 `writeText` / `editText` 的第 5 个参数**，缺席时回落到后端默认值。缺席
  不等于「不限制」。
- **`workspace-write` 比较会话自己的工作区根**（就是那个 `ssh://` 拼写），与本地一致；
  读不懂的模式字符串一律拒绝，`undefined` 才是不受限。
- **词法围栏只是快路径**：写 / 删落盘前还要做服务器 `realpath` 裁决
  （`assertFencedRealpath`），否则围栏内一个指向外部的符号链接就能越界。
- **读取不受围栏限制**，也不吃元数据缓存。
- **命令约束不了**：限制一个进程需要内核边界，它跨不过 SSH。`workspace-write` 下远端
  命令仍以远端登录用户权限运行——如实记录，不粉饰。

插件自己的工具不经 `ctx.fs`，所以各自解析一次策略：`ssh_workspace_transfer` 的**上传**
四道围栏与 `write` / `edit` 完全同步，**下载**不门禁。浏览器面板的上传过挂载根与
realpath 两道，但不过模式——那是用户自己的动作，模式管的是 agent。

## 5. 其余 seam 的关键约束

### `ctx.sandbox.confine`

`resolve()` 把远端会话的 cwd 原样返回，而 `confine()` 把它当**主机路径** realpath，
Windows ACL 提供方直接 ENOENT，命令根本没起来，本插件的 seam 一次都没被问到。
补丁把 policy 里 `ssh://` 的 `workspaceRoot` 换成一个真实存在的本机目录再调原实现。

替身根有三条硬约束：

- **必须是 `tmpdir()` 的子目录**，不能是它本身（相等时提供方会判「temp 在 workspace 内」）；
- **必须稳定**（提供方按 root 缓存 ACL 授权，换目录就是每条命令泄一个 ACE）；
- **绝不动 `sandboxPolicy.resolve`**（`workspace-write` 的会话级收窄正是拿那个拼写比较的）。

这不是放行：这条路本来就完全跑不起来；替身根是插件自己的空目录，对远端进程没有任何作用。

### `ctx.shell`

- 命令组装成 `export <env>; cd '<远端路径>' && <命令>`，由远端登录 shell 按 POSIX 执行。
- **环境变量是白名单**：`DSH_` / `GIT_` / `LC_` 三个前缀 + 八个具名变量。新增变量默认
  **不**越过 SSH 边界；值为 `undefined` 的跳过（本地视作「不设置」，远端
  `export KEY='undefined'` 恰好相反）。
- **退出状态**：ssh2 的退出码初始是 `undefined`，只有收到 `exit-signal` 才置 `null`，
  两者都表示「命令从未上报状态」，必须报连接丢失。真正的非零退出是有效结果。
- 输出按 UTF-8 流式解码、按**字节**记账；未产生输出且未超时的断连可重试一次。

### `ctx.subprocess`

- **命令白名单**：`rg` / `git` 之外**同步抛错**——静默在本机跑会给远端 cwd 一个悄悄
  错误的答案。
- **运行器包装先剥掉**：`workspace-write` 下 argv 可能是 `[landlock-run …]`、
  `[node, runner.js …]` 或 `[DeepSeek Harness.exe, runner.js …]`。不剥就等于把官方
  「变更请求」面板整条拒掉。只剥**已认出运行器**的分支，用户自己的 `git -- status`
  不会被误伤。
- **scratch 镜像**：变更追踪的 `GIT_OBJECT_DIRECTORY` / `GIT_INDEX_FILE` 指向本机临时
  目录，远端看不见，路由层改写成远端 `/tmp` 下的同后缀镜像。

### `ctx.ptcRuntime.resolve`

`run_code` 的 worker 是**宿主自己的进程**，cwd 只能是本机目录。远端拼写会同时炸掉
两处：spawn 被远端桥拒绝、以及每次求值的 `process.chdir('ssh://…')`。补丁只把返回
spec 里**远端**的 `cwd` 换成本机替身根，`sandboxPolicy`、`program`、`timeoutMs` 原样带过。

### `node:fs` / `node:path` 桥

宿主很多子系统在 agent 存在之前就直接调内建模块。桥只拦截 `ssh://` 拼写（以及已学习
的 scratch 镜像与裸远端路径），其余逐字节转发，`syncBuiltinESMExports()` 让 ESM 绑定
也生效。

| 桥 | 行为 |
| --- | --- |
| `mkdir` / `readdir` / `rm` | 走 SFTP，受围栏约束 |
| `stat` / `lstat` / `realpath` | **身份探针**，见下 |
| `copyFile` / `open` / `readFile` | 走 SFTP，单次读封顶 256 KB |
| `isAbsolute` | `ssh://` 恒真 |
| `resolve` / `join` | 折叠成规范远端拼写 |
| `relative` | 同别名给 POSIX 相对段，混合操作数判「不在内部」 |

**身份探针不得拨号**：`stat` / `lstat` / `realpath` 是宿主在用户操作之前主动调的，
而 `acquire()` 就是建立连接——照直写，启动 DSH 就会把所有已挂载主机连上。规则按
「池里有没有活连接」分岔：有就取真实属性；没有但路径在挂载根内就给合成的目录
答案；在根外给 `ENOENT`。中间那行是刻意的：抛错会让 registry 把会话从记账里剪掉。

### 上游临时补丁 `UPSTREAM-1`

`@deepseek-ai/dsh-working-directory` 把 `isAbsolute` 当**值**交给 zod 的 `refine`，
`syncBuiltinESMExports()` 救不了它，于是读历史时 `viewSchema.parse` 失败，浏览器显示
与真正原因无关的「历史加载失败」。插件替换已注册单元的两个 schema 为惰性判定，
只放宽 `ssh://`。

这是临时补丁，不是能力：补丁安装时先探测结论（`fixed` / `broken` / `pending` /
`already` / `unprobeable` / `disabled`）——「探不到宿主」与「宿主仍然是坏的」必须能
区分，否则它静默失效时没有任何信号。

### 接缝结果表（`seams`）

| 状态 | 含义 | 算问题 |
| --- | --- | --- |
| `installed` | 装上并验证过形状 | 否 |
| `absent` | 这份组装根本没有该服务 | 否 |
| `failed` | 形状被**证伪** | 是 |

三条设计要点：

- **形状是第三件事**。「方法还在、类型还是 function」不代表它还在读那个参数位。形状
  在 [host-shapes.js](../lib/core/host-shapes.js) 成表，安装**之前**逐条纯读探测——
  装完再探读到的是我们自己的 rest 参数，检查会变成自证。
- **证伪才拒绝**。Cordis 把每个方法包成 traceable Proxy，`toString` 只答
  `[native code]`；读不到只是 `unprobeable`，接缝**照常安装**并记
  `shape unverified`。曾把 `unprobeable` 当 `failed`，结果真宿主上 7 个接缝全「失败」。
- **失败不能升级成插件下线**。`installSeam()` 把抛出改成记录 + 退化成 `undefined`，
  代价被限制在受影响的那一项能力上。

## 6. 运行模型

**连接池**：每个别名一条 ssh2 长连接 + 一个常开 SFTP 通道；远程命令在同一条连接上另开
exec 通道；大文件流式读取按需开第二条 SFTP 通道，互不排队。默认值（连接 15 s / keepalive
15 s / 空闲 30 min 回收）可在配置的 `engine` 段覆盖。

**后台重连**：每个别名一台状态机，由**连接意外关闭**驱动。停止规则比延迟阶梯更重要——
每次尝试前重问「还有人要这条连接吗」（已挂载根 / `holds > 0` / 已保存的转发），三者皆无
就停；不可恢复的错误标记 `fatal` 后立刻停止。

**主机硬停用**是一道准入闸门 + 一次拆除，不是 UI 状态：先 `assertHostEnabled()` 拦在
`acquire` / `exec` / `openChannel` 入口，再**先持久化**、关闸、按「在途命令 → 池化连接 →
shell → 转发 → 监视 → 终端」收尾。顺序不是风格：闸门必须早于拆除，池化连接必须最后丢。
`enable()` 只持久化并开闸，**不拨号**。会话与工作区属于宿主，插件不关它们，只在客户端置灰。

**命令审计**：环在内存里，落盘是它的外围——订阅 `onChange`、500 ms 防抖后原子替换整份
文档。四条上界各管一层：条数、字段截断、脱敏只在两条出口做、文档 512 KB 封顶（超了丢最旧）。
写入失败只记一条 warn：一份日志不能让它描述的那条命令失败。终端捕获是最不精确的通道，
用状态机把击键重建成行，明确**不是**行编辑器模拟器。

**停用工作区围栏**横跨所有缝，判据是「没有任何仍在服务的根覆盖它」——所以嵌套的已挂载
子目录不会被父目录的停用牵连。

## 7. 传输

单文件双向 256 KiB 分块。上传**先写同级暂存名、成功后 rename 发布**，所以目标在任何
时刻都是旧内容或完整新内容。

目录传输有三级快路，`transferTree` 是前门，结果里的 `mode` 说明实际走了哪条：

| 模式 | 条件 | 做法 |
| --- | --- | --- |
| `packed` | 宿主有可用 `tar` | 整棵树打成一条流写远端暂存，宿主的 `tar` 解开 |
| `incremental` | 没有 `tar` | 一条 `find -printf` 取远端身份，`大小:mtime` 相同就不传 |
| `per-file` | 上面两条都不成立 | 原来的遍历 |

其余约定：

- 上限（单文件 1 GiB、成员数、解包字节）在**传输运行中**也守，不靠开始前那一次 `stat`。
- 浏览器下载走 `GET /download` 流式路由（不编码成 JSON），同时是**预览的字节通道**：
  `inline=1` 返回真实 media type 并支持单区间 `Range`。
- **活动内容不按调用方说的来**：`contentPolicyFor()` 是两条出口共用的唯一判定点，
  HTML / SVG / XML / JS 一律不许 inline——它们会与插件的管理路由**同源**执行。
- 目录选择器改成**一轮往返**（`ls -1ap` 过一层 `awk`，上限在远端生效），任何形状不符
  都回退 SFTP。这是优化，不是第二套实现；解析器一开始猜，两种列法就会悄悄分叉。

## 8. 客户端半边

- 通过 `slots` 挂面板、锚定菜单（`priority: -100` 遮蔽原生入口）与目录对话框。
- 工作区标记是 **DOM 装饰**：不删改 React 节点，隐藏原生图标、插入自有 svg，
  MutationObserver 自愈重扫。
- 文件树右键菜单是**模型 + 一个渲染器**。曾经有第二个渲染器（交给宿主去画），结果是同一
  手势在本地与远部长成两张脸——那条路已删。策略答案后到，命中就把写动作就地 `disabled`。
- 43 条路由，**只服务回环请求**：除回环地址外还要求 `Host` 头精确为本机监听端口——仅凭
  回环地址挡不住 DNS rebinding。POST 额外要求 `content-type: application/json`。
  `upload`（原始字节）与 `download` 是少数自行施加双重校验的例外；桌面版 `dsh-app://`
  承载不了 Blob 请求体，所以真正可用的是 JSON 分片的 `upload-chunk`。
- 行操作由 `createOperationController` 持有局部 id 与 AbortSignal，旧任务只能在
  `isCurrent()` 为真时更新界面。

## 9. 两种「空」不是一回事

贯穿全项目的判据：**「没问到」不等于「没有」**。

- 能力探测没有完成标记 → 未知，不是「工具缺失」；
- 远端技能读失败 / 超时 → `complete: false` 且保留已读候选，宿主据此不缓存；
- 接缝探不到形状 → `unprobeable`，照装并标注；
- 命令审计「被拒」也留一行，否则「为什么没跑」在审计里是一片空白。

## 相关

- [architecture.md](./architecture.md) — 完整版，含真实故障与实测数据
- [features.md](./features.md) — 面向用户的能力与边界
- [protocol.md](./protocol.md) — 路由与错误码
- [development.md](./development.md) — 测试套件与开发约定
