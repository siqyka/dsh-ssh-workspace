# 架构与实现

> 定位：插件如何在不修改 DSH 源码的前提下，把 SFTP 远端接入 `ctx.fs` 与
> 界面。读者：想读源码或参与贡献的人。

## 总体结构

插件分两半，各自独立加载：

- **宿主半边**（`lib/*.js`）：一个普通的 Cordis ESM 插件，入口 `lib/index.js`
  （`name = 'ssh-workspace'`）。它不静态依赖 `fs` 服务——而是
  `ctx.inject(['fs'], …)` 在本地后端出现的那一刻执行接管；用
  `ctx.inject(['shell'], …)` 同样接管 `ctx.shell`（远程命令执行）；
  `ctx.inject(['subprocess'], …)` 接管 `ctx.subprocess`（远端 glob/grep 的
  ripgrep 与变更追踪的 git），并在同一服务上接管 `spawnTerminal`（远端 PTY
  终端）；用 `ctx.inject(['ptcRuntime'], …)` 把程序化工具调用 worker 的 cwd 本机化
  （远端会话里的 `run_code`）；
  用 `ctx.inject(['fs', 'workspaceRegistry'], …)` 恢复重启前登记的远端工作区；
  用 `ctx.inject(['fs', 'webServer'], …)` 注册浏览器半边的 HTTP 路由。
  这些注入都可以晚于本插件出现，安装顺序无关。
- **客户端半边**（`lib/client/client.js` 加 18 个手写 chunk：1 份启动清单、7 个启动期、1 个 `apply` 期、9 个按需；另有 1 个构建产物 `client.editor-engine.js`）：由 DSH 客户端的模块加载器
  （`window.__ModuleLoader__.load({ id, factory })`）直接执行，通过 `slots`
  服务挂载「远程工作区」面板与「添加工作区」菜单，并做工作区标记的 DOM 装饰。
  文件树右键菜单是**模型 + 一个渲染器**：`rowMenuModel` / `blankMenuModel` 先产出一份
  描述数组（顺序、分隔线、禁用条件、动作都在里面），`openTreeMenu` 把它交给
  `renderMenuDom` 画成插件的浮动菜单。这里曾经有第二个渲染器——把模型交给宿主的
  `ctx.contextMenus` 去画——结果是同一次右键在本地工作区里长成宿主的菜单、在远端工作区里
  长成插件的菜单；同一个手势两种长相，所以那条路被删掉了，宿主侧一个 provider 都不再注册
  （宿主自己给别的 target 画的菜单不受影响）。
  模型不发请求，所以打开菜单永远不等网络；只读策略在菜单已经画出来之后再到，命中就把四个写动作
  就地 `disabled` 并把理由写进 `title`（`node.disabled` / `node.title`），失败的那次查询不降级成拒绝。
  策略答案按「会话 + 根」缓存 30 秒，同一个 key 的在途请求只发一次（缓存要等答案落地才写，否则连点两次就是两个请求），缓存上限 32 条。
  策略查询是 fire-and-forget：菜单先开，答案后到——让打开动作等一次往返，就是让「右键」在慢链路上卡一秒。
  `apply` 是 `async`，开头 `await loadBootChunks()` 拿回来再注册任何 slot。**启动集与它们的顺序是一份可检查的声明，不是写死的三段**：
  页面最先 fetch 的是 `lib/client/client.chunks.js`，它只有数据与两个纯函数——`CHUNKS`（每个 chunk 的 `borrows` 与 `after`）、
  `bootLevels()`（把 `after` 折成批次，未知依赖与环都抛错）、`unmetBorrows()`（每批取回前问「借的名字真的到了吗」）。
  七个启动期 chunk 声明为 `boot: true`；面板里「打开才画」的两个区域声明为 `boot: false`（懒加载，因此不许声明顺序）。
  `loadBootChunks()` 按批次并发取回，**每批到货就整块 `Object.assign` 到 `module.exports`**，于是不再有手写的重发布名单：
  一个名字在导出里，是因为拥有它的 chunk 导出了它，而不是因为谁记得在清单里添一行。
  声明不是注释，是被校验的契约：每个手写 chunk 在自己的 `CHUNK` 常量里写同一份 `borrows`，
  `node scripts/client-map.mjs --check-deps`（`npm run check` 的一环）把两份对齐、把 `borrows` 与源码里真实的读名**双向**比对，
  并拒绝未知依赖、环、以及给懒加载 chunk 声明顺序。给 `client.marks.js` 的 `borrows` 塞一个不存在的名字，报错会点名 chunk 与名字；
  把 kernel 挪到 marks 后面，报的是「boot order has a cycle」。分批不是洁癖：chunk 在**自己的 factory 执行期间**就会
  destructure 借来的名字，所以「谁先到」是契约的一部分；`unmetBorrows()` 把「还没到」记成一条诊断而不是静默发一个 `undefined` 下去。
  最先取回的是**无状态底层**（`lib/client/client.kernel.js`，手写 chunk 里最大的一个）：
  API 表、fetch、选择模型的接线、分块上传、选择器入口、菜单的 DOM 读取、forge 页的反射。
  它是按**层**切的——从每个声明出发遍历它引用到的一切，只要走到任何模块级 `let` 就留下，
  剩下的才搬走；拼缝只有一个方向，这份代码不从主包借任何名字。
  随后是四份**数据**：字典（`lib/client/client.locale.js`）、样式表（`lib/client/client.styles.js`）、
  图标（`lib/client/client.icons.js`），以及两份纯规则：队列（`lib/client/client.queue.js`——没有钟、
  没有 DOM、不读 `translate`；队列状态与搬字节的 worker 仍在主包）与翻选模型
  （`lib/client/client.selection.js`——同一个理由，而用它的文件树接线留在主包），
  以及整块工作区装饰（`lib/client/client.marks.js`——状态全在自己手里，`apply` 之后立刻
  开始观察）。kernel 必须**先单独**取回：`client.marks.js` 在自己的 factory 执行期间就解构
  `API`、`fetchJson`、`TREE_ROW_SELECTOR`、`rowReferenceKind`，而这四个现在都在 kernel 里——这条
  依赖就是清单里 kernel 与 marks 之间那条 `after` 边的来历，而不是「向来如此」的惯例。
  交互界面按需懒加载：三个对话框、主面板、添加工作区流程、转移队列浮层，分别是
  `lib/client/client.dialogs.js`、`lib/client/client.panel.js`、
  `lib/client/client.add-workspace.js`、`lib/client/client.transfer-queue.js`；更改请求页脚是
  `lib/client/client.history.js`。面板内部还有两个区域各占一个 chunk，在**对应界面第一次渲染时**
  取回：`lib/client/client.forwards.js`（端口转发区：新建表单 + 已存映射的每一行）与
  `lib/client/client.panel-audit.js`（命令审计 tab：保留条数、工作区筛选、表格与事件环）。
  这两个 chunk 只负责画：草稿、busy 标志、toast 与路由调用都留在面板里，因为它们要打 `/status`
  轮询和同一个通知通道；列表的高度上限组件也留在面板（宿主、挂载、转发三处共用一个实现），以
  prop 传入。这样拆完面板从 3,093 行降到 2,685 行，两个区域加起来 548 行，只在用户真的打开那个
  tab / 设置页时才付下载与解析的代价。

一次远端读取的路径：模型 read 工具 → `ctx.fs.readText(target)`
（`target.targetKey` 形如 `ssh://alias/abs/path`）→ 被接管的 `ctx.fs`
（`lib/fs/remote-fs.js` 的 `RemoteFileSystem`）按拼写分派 → 远端半边走 SFTP；
其余拼写原样转发给部署自己的本地后端。

## 接管 ctx.fs

Cordis 拒绝在同一作用域第二次 `provide('fs')`（实现按服务的隔离符号登记，
会撞键），`ctx.set('fs', …)` 也被拒（只有提供该服务的 fiber 能覆盖它的值）。
部署本身已经挂了本地后端，所以插件不重新注册服务，而是**给现存的那个
`ctx.fs` 实例打补丁**（`lib/patch/patch-fs.js`）：

- 远端方法装成实例的**自有属性**（自有属性覆盖原型链，且对已注册的服务
  安装属性不会失败）；
- 其余方法**绑定原始 receiver** 转发给原后端——沙箱围栏、版本守卫等本地
  行为完全不变；
- 原型上的原始方法不动，卸载时删除自有属性即复原（并留有
  `Symbol.for('dsh-ssh-workspace.installed')` 安装标记）。

`resolve` 与 `lstat` 的第一实参是**路径字符串**而非已解析 target，路由因此
看拼写本身：路径自带 `ssh://` 时按远端；否则看 `opts.cwd`——会话工作区根为
`ssh://` 时，裸**相对**名继承远端根（`@` 引用与 `@` 补全插入的正是工作区
相对路径，README「`@` 远程文件引用」），裸**绝对 POSIX** 名落到远端主机根
（与 `node:path` 桥接「绝对参数替换远端路径」一致）。远端半边的 `resolve`
与 `lstat` 都必须自己消化这两种裸拼写：把远端 cwd 下的裸路径转发给本地后端，
会被同一 cwd 再次判为远端，形成无限互相委派（表现为预览点击后
`Maximum call stack size exceeded`）。

**本机路径直通先于远端分类。** `lib/fs/passthrough.js` 用词法前缀判定一个裸绝对路径是否属于
本机（默认 `$DSH_HOME/attachments`、`$DSH_HOME/plugins`）：命中的路径在 `resolve` / `lstat`
进入远端分支**之前**交给本地后端，`node:path.resolve` 的桥接也在 POSIX 绝对分支之前做同样
判定。路由层把路径交回本地后端时**必须去掉 `opts.cwd`**——否则被接管的 `resolve` 会按那个
`ssh://` cwd 再次判成远端，递归到栈溢出。未命中的本机绝对路径仍是远端，匹配不做 `stat`；
直通只改变“哪个世界”，不扩大本地可写根。

**`@` 引用是同一 matcher 的第二类输入。** 宿主把用户选中的 `@` 提插成普通提示词文本，文件
系统调用处没有任何“这来自 `@`”的元数据，因此意图只能从消息恢复：插件在 `session/created`
时扫一遍派生历史，并在 `session/event` 的 `user/message` 上逐条提取，把**盘符 / UNC** 拼写
喂给 `addHostReference`。matcher 只有这一张引用表（先进先出，上限 256 条），`matches` 在
前缀判定之后按同样的分量边界再比一次；因此“用户点名过”与“配置过前缀”共用一条分类路径，
不存在第二套直通逻辑。POSIX 绝对拼写不在此列——远端主机本来就合法拥有 `/tmp/x`。

**显式 scheme 是第三类输入，而回退是唯一的存在性判定。** `<scheme>:<abs>` 在 `resolve` /
`lstat` 里先被 `parseLocalScheme` 剥成裸绝对路径，再走同一套前缀与引用表判定——它不新增
分类器，只是把“这条拼写属于本机”从推断变成声明。前缀名与回退开关的唯一真相在 `dsh-ssh-workspace/dsh-ssh.json`
的 `passthrough.<field>`，`lib/fs/passthrough.js` 底部的 `PassthroughSettings` 是唯一写入者，`lib/index.js` 在装缝之前
`activate()` 一次把它 `configure` 进 live matcher，之后面板改动直接写穿、无需重启。

回退之所以特殊：它是全仓库唯一一处**先问远端存不存在、再决定去哪个世界**的判定，与上面
“不 `stat`”的原则相反。它因此被三道闸门与一个方向约束住——必须有本机后端、开关必须打开、
拼写必须被 `@` 点名或命中前缀，且方向永远是“远端先，missing 才试本机”。它只挂在读动词
（`stat` / `readText` / `streamText` / `readBytes` / `lstat`）上：写、`glob`、`grep` 与 `listDir`
不回退，否则一次远端缺文件会被静默改写成“用户想读本机”，搜索与写入跟着串味。回退命中时
文本载荷追加一行来源说明，`readBytes` 不追加（`read_image` 要嗅探魔数）。

**直通的作用域只有 `ctx.fs`，这是有意为之的边界。** 判定点嵌在 `ctx.fs.resolve` / `lstat` 与
`node:path` 的桥接里，因此它覆盖的是“经过 `ctx.fs` 的文件系统调用”；任何**绕过 `ctx.fs`、
直接把路径交给子进程**的读取都碰不到它。典型例子是 dsh-ops：它把会话 cwd 原样作为
`ctx.subprocess.spawn` 的 `cwd` 交给本机 worker（dsh-ops 包内部 `lib/execution/files.js` 的
`exchange(subprocess, { argv, cwd, … })`——那是宿主包的文件，不是本插件的），而
`lib/patch/patch-subprocess.js:239` 的 `remoteCommandFor()`（按函数名找，行号会漂）的远端桥
只放行 `git` 与 `rg`，于是 worker 被拒并报 `EXECUTOR_UNAVAILABLE`。这不是本插件可以就地补掉的缺口：
worker 是本地 Windows 可执行文件，`Path::new(root).is_absolute()` + `canonicalize` 消化不了
`ssh://` 拼写，且它只有本地文件系统访问——「本地进程 + 远端根」是结构性问题。插件因此不假装
覆盖它，而是在系统提示里说明边界与替代入口（见 [features.md](./features.md) 的边界表）。

### 写入围栏、沙箱模式与符号链接裁决

**沙箱模式与挂载根是两件事**，回答的问题不同，因此用不同的错误码：

| 围栏 | 问题 | 拒绝码 | 宿主如何处理 |
| --- | --- | --- | --- |
| 沙箱模式 | 这个会话允许写吗（`read-only`，或任何读不懂的模式） | `FS_SANDBOX_DENIED` | 改写成 `[sandbox: …]` 标记 + 升权提示 |
| 挂载根（含该主机的 `/tmp`） | 这个目录被服务吗 | `FS_OUTSIDE_WORKSPACE` | 原文直达模型 |
| 工作区停用 | 用户把它关了吗 | `FS_PERMISSION_DENIED` | 原文直达模型 |

写围栏问「被服务吗」时用的是 `writeFenceRoots`：原始挂载根**加上该主机的 `/tmp`**，与本地
`writableRoots` 列出常量 `/tmp` 保持一致。放宽只在写围栏生效，且只对已有挂载根的主机生效；
读探针、`node:fs` 桥、停用围栏继续按原始挂载根作答，所以 `stat ssh://host/tmp` 一类的身份
探针不会因为这道放宽而多出一批可答的路径。

模式判定必须在远端重做一次，因为本机的实现（`SandboxedFileSystem.checkedTarget`，见
`@deepseek-ai/dsh-fs-sandbox`）是**原型上一个本地方法**：插件的同名自有属性覆盖了
`writeText` / `editText`，远端分支从不调用它。少了这一步，`read-only` 会话照样能改写
远端文件，且没有任何提示——而模型的系统提示恰好要求它「不要仅凭策略就拒绝，先试」，
于是这次越权在它看来是完全合规的成功。

模式取自 `writeText` / `editText` 的**第五个参数** `sandboxPolicy`（宿主的 `write` /
`edit` 工具都会传），缺席时回落到后端 `sandboxMode`（部署默认）——缺席不等于「不限制」，
它表示一次无 agent 的调用，本地后端对同样的调用也用部署默认。

`workspace-write` 在远端**比较会话自己的 workspace root**，与本地一致：本地后端用
`writableRoots(policy)` 判定，第一项是 `policy.workspaceRoot`。这个值由
`SandboxPolicyService.resolve` 返回 `session.header.cwd` 原样得到——远端会话就是那个
`ssh://` 拼写，可以直接与目标比较。落在会话工作区之外（且不在该主机 `/tmp` 之下）的写入返回
`FS_SANDBOX_DENIED`，文案点名会话工作区与出路；跨主机的已挂载根同样被拒。

`workspace-write` / `danger-full-access` **之外**的任意模式字符串一律拒绝，与本地一致：本地对读不懂的
模式走 containment 分支且 `writableRoots` 返回 `[]`。此前远端会跳过模式与范围两道围栏，同一个输入
「本地收紧、远端放开」。`undefined`（策略服务完全缺席）仍是「不受限」而非拒绝。

（此前这里写的是「不比较，因为那台机器的路径对远端无意义」。那句话是错的：实测
`resolve()` 返回的就是远端拼写，可用；而且不比较会让一个会话能写同一主机上的兄弟根，
甚至另一台主机的根——本地做不到的事。）

约束不了的是**命令**：限制一个进程需要内核边界，它跨不过 SSH，所以 `workspace-write`
下远端命令不会被收窄到工作区。这是如实记录的限制。

`node:fs` 桥（`fs-shim.js`）刻意不看模式：它服务宿主自己的记账调用（新建会话 cwd 的
`mkdir`、注册表的 `stat`/`realpath`、变更追踪的快照拷贝），本地同一批调用同样的不受
`ctx.fs` 沙箱约束；而且它只看得到部署默认、看不到会话级覆盖，据此判定会给出错误结论。
模型面向的写路径走 `ctx.fs` 与插件自己的工具，那条路上模式是生效的——但插件工具不经
`ctx.fs`，所以它们各自解析 `ctx.sandboxPolicy.resolve({ session })`（见 `tools.js` 的
`sessionSandboxPolicy`，它是 `mode-gate.js` 里 `sessionPolicyOf` 的薄适配器，好让
「解析失败」这个原因随策略一起传下去）：`ssh_workspace_transfer` 的上传被门禁，下载不被门禁。
上传现在四道围栏与 `write` / `edit` 完全同步——模式（`writeModeRefusal`）、范围
（`workspaceWriteScopeRefusal`）、挂载根与符号链接落点（`fenceUploadTarget`），此前缺的后两道
实测能把字节落到未挂载的 `/etc`，正是「两条写路径不会分叉」的反例。浏览器面板的上传路由同样过
后两道围栏，但**不过模式与范围**——那是用户自己的动作，模式管的是 agent。

词法围栏（`isRemotePathUnder`，规范化后做前缀比较）只是快路径；写 / 删
操作在落盘前还做一次**服务器 `realpath` 裁决**（`assertFencedRealpath`，
`lib/fs/remote-fs.js`）：目标**父目录**经 `sftp.realpath` 解析后必须仍落在已
挂载根内，否则 `FS_OUTSIDE_WORKSPACE`。没有这一步时，围栏内一个指向外部的
符号链接（或中间目录为符号链接）会让词法判断与真实落点不一致，写入 / 删除
即可越界。覆盖点为所有写、删入口——原子替换（`#publish`）、`copyFile` 直写
与 `rm` 桥、`mkdir`，以及 `ssh_workspace_transfer` 的上传与浏览器面板的上传路由
（`transfer.js` 的 `fenceUploadTarget`：挂载根 + realpath 两道一起，在任何字节落盘之前）；
realpath 读取失败按 `FS_NOT_FOUND` 语义处理。
**`ctx.fs` 的读取只过「停用」这一道**，因此不做 `assertFencedRealpath` 裁决：读一个未挂载、
但 SSH 账号看得见的目录是允许的。插件自己的读取路由（`read-text`、下载、字节直传）走
`lib/routes/boundary.js` 的 `resolveRemoteRead`，那里才要求目标在已挂载根内并解析符号链接。
元数据缓存（见下）永不服务围栏校验与写路径。

### 远端变更监视与流式读取

- **`watch`（轮询式，自适应退避）**：SFTP 没有可移植的变更通知，
  `RemoteFileSystem.watch` 以快照比对对齐本地 depth-0 watcher 的语义：文件
  目标一次 `stat`（不存在的路径也观察创建），目录目标一次 `readdir` 快照；
  任一直接子项增/改/删即无参回调通知，无法继续轮询的故障以 Error 参数回调
  一次后停止（消费者抛错不停轮询）。基础间隔约 2 秒；连续 15 轮无变更退避
  至 5 秒、30 轮至 10 秒（上限），**任一变更立即回到 2 秒**。检测到变更先
  失效该路径与其父目录的元数据缓存，再回调。目录在 `stat` 与 `readdir` 之间
  消失按「变更」而非故障处理；每轮经 `withSftp`，轮询间隙连接可正常回收，
  计时器 `unref`。`watch` 是 `async` 方法——预中止 signal 以 rejected
  promise 呈现，与 `fs-local` 一致。快照版本为 `ino:size:mtime`，SFTP 元
  数据无亚秒时间戳，同一秒内等长的连续改写可能不触发刷新。
- **元数据短 TTL 缓存**：`stat` / `lstat` / `readdir` 的**读路径**按
  `(别名, 类型, 规范化路径)` 缓存 1.5 秒（略小于最小轮询间隔），失败不缓存；
  插件自身的写 / 删 / `mkdir`、watch 检测到变更、mount / unmount 都会主动
  失效对应条目。写前的版本校验、围栏裁决与 watch 轮询直读服务器，永不吃
  缓存——缓存只用来省掉「文件树展开、预览、`@` 索引」的重复 SFTP roundtrip。
- **`listDir` 直接消费 readdir 的条目属性**：SFTP 的 `readdir` 响应本就为每个
  条目带回 `attrs`（ssh2 `Stats`），因此类型 / 版本 / 大小全部由它推导，不再
  对每个子项补一次 `stat`——N 条目目录由 1 + N 次**串行**往返降为 1 次
  readdir（加缓存未命中时的一次父目录 `stat`）。仅在服务器未返回 `attrs`
  时才逐条回退 `#statCached`。watch 快照一直按同一方式消费 `attrs`。
- **`streamText`（惰性分块）**：SFTP 句柄逐 256 KiB 读取，增量严格 UTF-8
  解码（跨块多字节安全），首 8 KiB 做 NUL 抽样（非文本抛 `FS_NOT_TEXT`）。
  消费方提前 `.return()`（预览切页）即关闭句柄；`inFlight` 全程钉住连接。
  预览与 `read` 工具按既有的 `streamMinSize` 选择本方法，大文件不再整块
  进内存。

## 接管 ctx.sandbox.confine（远端根交给本机提供方）

这一层在 `ctx.shell` / `ctx.subprocess` **之前**，也是唯一一个「不属于本插件的
seam 却必须先解决」的地方。

宿主的每条命令通路（`dsh-terminal-bash` 的 `BashTerminalBackend.spawn`、
`dsh-api-terminal-controller`、`dsh-ptc-runtime-node`）顺序都是：

```
ctx.sandboxPolicy.resolve({ session })   →  policy.workspaceRoot = session.header.cwd
ctx.sandbox.confine(argv, policy, signal) →  包一层 runner argv
ctx.subprocess.spawn / spawnTerminal      →  这里才是本插件接管的那一层
```

`resolve()` 把远端会话的 cwd **原样**返回（`ssh://dev/home/dev/test/dsh-ssh-workspace`），
而 `confine()` 把它当**主机路径**处理。Windows 的 ACL 提供方在
`materializeAclGrant` 里先做 `isTempRootInsideWorkspace(root, tmpdir())`，实现是
`relative(realpathSync.native(root), realpathSync.native(tmpdir()))`——对
`ssh://` 拼写 realpath 直接 ENOENT（Windows 把它当驱动器相对路径拼到进程 cwd 上），
于是包成 `SANDBOX_PREPARATION_FAILED`：

```
sandbox-local: windows-acl workspace and temp directory resolution failed: Error: ENOENT:
no such file or directory, realpath 'C:\Users\…\ssh:\dev\home\dev\test\dsh-ssh-workspace'.
The command did not run; … or run with danger-full-access.
```

**命令根本没起来**，本插件的 seam 一次都没被问到。bwrap / Landlock / Seatbelt
虽然不 realpath，但会把同一个假路径写进 profile，匹配不到任何东西。

`lib/patch/patch-sandbox.js` 用与 `patch-fs.js` 相同的手法接管**已在位的**
`ctx.sandbox.confine`：policy 里的 `workspaceRoot` 是 `ssh://` 时，换成一个真实
存在的本机目录再调原实现，其余字段（`mode` / `sessionId`）原样带过，
`additionalWritableRoots` 里只剔掉远端项。三个约束值得记下：

- **替身根是 `tmpdir()` 的子目录，不能是 `tmpdir()` 本身**。相等时
  `relative(root, tmpdir) === ''`，ACL 提供方会判「temp 在 workspace 内」并抛
  `SANDBOX_INVALID_TEMP_ROOT`（私有 temp 子目录会继承工作区授权）；子目录的
  `relative` 是 `..`，正是它要的答案。
- **替身根必须稳定**。`dsh-sandbox-local` 按 `workspaceRoot` 缓存 ACL 授权，
  每次调用换一个新目录就会每条命令泄一个常驻 ACE。固定名字让所有远端会话
  共用同一个（空）目录的同一个授权。
- **绝不能改 `ctx.sandboxPolicy.resolve`**。`lib/core/mode-gate.js` 的
  `writeScopeRootOf` / `workspaceWriteScopeRefusal` 正是拿这个 `ssh://` 拼写做
  `workspace-write` 的会话级收窄；把 resolve 改成返回本机路径，会让那段比较
  失去意义、所有已挂载根都变成可写。只改交给提供方的那份参数。

这**不是放行**：今天这条路上本地命令完全跑不起来（同一个 ENOENT），没有
「原本被限制的东西」被放开；替身根是插件自己的空目录，本地命令在远端会话里
仍然只有一个窄写范围；而真正执行远端命令的是 `patch-shell.js` /
`patch-subprocess.js` / `patch-terminal.js`，它们会重建 argv，本机这份授权
对远端进程没有任何作用。

`dsh-sandbox` 的 `confine` 返回 `{ argv, enforcement, denialSignatures,
runnerFailureRules }`，调用方据此判定 runner 失败与拒绝信号，所以包装层必须把
返回值和同步/异步形态都原样透传——把同步实现包成 promise 会改变调用方的控制流。

## 接管 ctx.shell（远程命令执行）

`ctx.shell` 与 `ctx.fs` 是同一种 seam：部署已挂了本地执行器（Windows 上是
`dsh-pwsh-sandbox` 包着 `PwshLocalExecutor`），且每上下文只允许一个实现。
`lib/patch/patch-shell.js` 用与 `patch-fs.js` 相同的手法接管 `execute`：`workdir`
以 `ssh://` 开头时改在远端执行，其余 spec 原样转发——本地命令仍走部署自己
的沙箱围栏。`resolve` 无需包装（它原样透传 `workdir`，而 `node:path.isAbsolute`
的桥接已让 `ssh://` 通过宿主的「绝对路径」校验）。

远端半边复用引擎的连接池（`engine.acquire()`，与 SFTP 同一条 ssh2 连接，另
开 exec 通道），返回的 handle 按 seam 约定实现：`status` / `exitCode` /
`signal` 活字段、`observed` 增量读取器（jobs 输出拉取走它）、永不 reject 的
`done`、`kill()`、以及 `result()` 的前景投影（`timedOut` / `aborted` / 输出
尾窗 `truncated`）。`onExpiry: 'kill'` 时执行器自 arm 截止时间；`'none'` 时
超时归 jobs 注册表（前台调用超时后被提升为后台 job）。kill 先发通道信号并
关闭通道，5 秒宽限后仍未 close 就丢弃整条连接，保证 handle 不会挂死。

**退出状态的判定**（`patch-shell.js` 的 close 处理器）：ssh2 的通道退出码初始
为 `undefined`，只有收到 `exit-signal` 才置 `null`，因此「传输层断开且未收到
任何 exit-status」以 `close(undefined)` 呈现。两种拼写都表示**命令从未上报
状态**，必须走 `fail(...)` 报连接丢失——只判 `=== null` 会把断连当成
`status: 'completed'` 的正常完成（`lib/engine/engine.js` 用 `typeof code !== 'number'`、
`patch-subprocess.js` 用显式双判，语义一致）。真正的非零退出码（如 `exit 1`）
是有效结果，仍按 completed 结算并保留 `exitCode`。

命令组装为 `export <env/dshEnv>; cd '<远端路径>' && <命令>`，由远端登录 shell
按 POSIX 语义执行——远端不是 PowerShell，公告已向模型说明。

**哪些环境变量会过去**：`lib/core/remote-env.js` 的白名单说了算，shell 与
subprocess 两条通道共用同一个 `remoteEnvEntries()`。放行的是 `DSH_`、`GIT_`、
`LC_` 三个前缀，加上 `LANG`、`LANGUAGE`、`TERM`、`COLORTERM`、`NO_COLOR`、
`FORCE_COLOR`、`CLICOLOR`、`CLICOLOR_FORCE` 八个具名变量；其余一律不导出，
值为 `undefined` 的也跳过（本地 spawn 把 `undefined` 当「不设置」，远端
`export KEY='undefined'` 恰好相反）。这不是「过滤敏感名字」的拒绝列表——新
增的环境变量默认**不**越过 SSH 边界，要过去必须先进清单。

**沙箱边界**：本机文件沙箱不跨 SSH，spec 上的 `sandboxPolicy` 对远端 workdir
不适用，远端命令以远端登录用户的完整权限运行。

> **文件写入与命令执行不同**：`ctx.fs` 的远端分支**会**读取 `sandboxPolicy.mode`
> （见「沙箱模式与挂载根是两件事」）。这里的「不适用」只指 `ctx.shell` /
> `ctx.subprocess` 的 spec，不适用于 read / write / edit。

引擎的 `exec` 输出按 **UTF-8 流式解码**（每流一个 `StringDecoder`），多字节
字符跨 chunk 边界不再乱码；输出上限按**字节**记账，截断回退到完整字符边界
并标注 `…[output truncated]`。**断线重试**：命令尚未产生任何输出、且未超时 /
未中止时，若发现连接已断（`record.broken`，ssh2 在通道关闭事件之前同步置位）
就丢弃旧连接重试一次；已产生输出的命令不重试（避免副作用命令重放），按连接
丢失结算。

## 接管 ctx.subprocess（远端搜索与变更追踪）

`ctx.subprocess` 是文件工具两个助手启动短命子进程的 seam：glob/grep 的
ripgrep 与变更追踪的 git，二者都从会话 header 取 cwd，因此远端工作区上
spec 里是 `ssh://` 拼写、本机运行时无法使用。`lib/patch/patch-subprocess.js` 用与
patch-fs/patch-shell 相同的手法接管 `spawn`：`spec.cwd` 为 `ssh://` 时经
`engine.acquire()` 复用连接、`client.exec()` 在远端执行；其余 spec 绑定原始
receiver 原样转发。

- **命令白名单**：`argv[0]` 按 basename 翻译（`rg.exe`／`*-rg[.exe]` →
  `rg`，`git` → `git`）；其余可执行文件**同步抛错**——静默在本机跑会给远端
  cwd 一个悄悄错误的答案。本机打包的 rg 路径只作 argv 标记，不上传二进制。
- **运行器包装先剥掉**：`workspace-write` 下宿主先调 `ctx.sandbox.confine()`，
  argv 会变成 `[landlock-run …, '--', git, …]`、`[node, <runner.js>, …flags,
  '--', git, …]`，打包版 Desktop 更是 `[DeepSeek Harness.exe, <runner.js>,
  …]`（`windowsAclRunnerInvocation()` 用的是 `process.execPath`，不是 `node`）。
  白名单判的是 `argv[0]`，不剥就等于把官方「变更请求」面板的整条 git 测量拒掉
  ——用户看到的就是 `cannot run "…DeepSeek Harness.exe" with a remote cwd`。
  `unwrapSandboxArgv` 只在**已经认出运行器**的分支里找 `--`：POSIX 要求
  `argv[0]` 是已知 launcher；Windows 要求它是以「`--` 之前出现沙箱命名空间」
  为前提的解释器——`node*`、`electron`，或与本进程 `process.execPath`
  **同名同身份**的打包可执行文件。因此用户自己的 `git -- status`、`node
  script.js -- git …` 不会被误剥；PTC worker 的 `[<本机可执行文件>,
  <bootstrap>]` 没有沙箱命名空间，照旧被拒（见下一节）。
- **脚本组装**：`export <spec.env>; export PATH=$HOME/.local/bin:$HOME/bin:$PATH;
  [mkdir -p <镜像目录>;] cd <远端路径> && { command -v <命令> >/dev/null 2>&1 ||
  { echo <安装提示> >&2; exit 127; }; exec <引号化 argv>; }`；`rg` 缺失的提示
  带安装命令，工具层以 `SEARCH_FAILED` 呈现。
- **handle 契约**：与本地子进程一致——`done`（resolve 退出码/signal；提供方
  失败才 reject，连接掉线而进程未报状态同样 reject）、`collected.stdout/stderr`
  的 `readFrom/finalize` 字节尾窗（丢整 chunk 的 `lossy`/`truncated`，与
  OutputCollector 对齐）、`stdin: 'ignore' | {data}`、`terminate()` 走
  TERM → `graceMs` → KILL 阶梯，5 秒未关即丢弃整条连接并结算，保证 handle
  不挂死；`pipe`/`inherit`/`control` 一期同步抛不支持。
- **scratch 镜像**：变更追踪把本机 `mkdtemp(tmpdir())` 的快照目录通过
  `GIT_OBJECT_DIRECTORY` / `GIT_INDEX_FILE` 交给 git，远端 git 看不到本机
  路径。路由层把这些值改写成远端 `/tmp` 下的同后缀镜像（`mkdir -p` 先行），
  并把 `ssh://` 值（`GIT_ALTERNATE_OBJECT_DIRECTORIES`）翻译为裸远端路径；
  注册表按 scratch 首段记住所属别名（first-learn-wins 防跨主机误删），供
  fs 桥的 `rm` / `copyFile` 联动（见下节）。

## 接管 ctx.ptcRuntime.resolve（PTC worker 的 cwd 本机化）

`run_code` / `ops-ptc` 的执行模型与 shell 不同：程序由**宿主自己的 Node worker**执行（打包版
里就是 `DeepSeek Harness.exe` 的嵌入式 bootstrap），因此它的 cwd 只能是本机目录。而
`dsh-ptc-runtime-node` 的 `resolve(request)` 把 cwd 默认成 `sandboxPolicy` 工作区根——远端会话
下是 `ssh://` 拼写。后果有两层，而且都藏在这同一个字符串里：

- `start(cwd)` 把拼写交给 `ctx.subprocess.spawn`；远端桥只实现 git / rg，而这条
  `[<本机可执行文件>, <bootstrap>]` 前面没有沙箱命名空间，不会被当成运行器包装剥掉，
  于是同步拒绝（`cannot run "…DeepSeek Harness.exe" with a remote cwd`）。
- 每次求值宿主把 `spec.cwd` 经控制通道发给子进程并 `process.chdir(cwd)`；Windows 把
  `ssh://alias/…` 当相对路径解析（`<cwd>\ssh:\alias\…`），文件名里 `:` 非法，于是程序会以
  chdir 的 ENOENT 结束——即使 spawn 被放行也一样。

`lib/patch/patch-ptc.js` 接管已在位的 `ctx.ptcRuntime.resolve`：先调用提供方原实现，再只把返回 spec
里**远端**的 `cwd` 换成 `patch-sandbox.js` 使用的同一个替身根。这样 spawn 与每次 chdir 读到的
是同一份本机目录，而 `sandboxPolicy`（连同 `ssh://` 的 `workspaceRoot`）、`program`、`bindings`、
`stateOwner`、`timeoutMs` 全部原样带过——mode gate 与沙箱补丁依赖那个远端拼写。本地 cwd 的
spec **按引用原样返回**，普通会话的 PTC 行为不变；安装 / 卸载沿用其他 patch 的实例标记与
「原型还是自有」区分。

**边界**：程序**调用的**工具仍走会话的远端目录（工具实现跑在宿主里，不读 worker 的 cwd）；
程序**自身**的 `process.cwd()` / 相对 `import()` / 直接 `node:fs` 从本地 scratch 解析。这是有意的
取舍：worker 的 bootstrap 在宿主包里，远端主机既没有它、也不一定有 Node，所以「在远端跑
worker」不成立；而改动前这条路是**完全跑不起来**，不是「正确地受限」。

## 内建桥接（node:fs / node:path）

`ctx.fs` 之外仍有宿主子系统直接调内建模块，且发生在 agent 存在之前：
会话控制器创建会话前 `mkdir` 项目目录，工作区注册表 `realpath` + `stat`
会话 `cwd`，会话服务写 header 前用 `path.isAbsolute` 校验 `cwd`；变更追踪
还用 `node:path` 折叠 git 输出的仓库路径、用 `copyFile`/`open`/`rm` 处理
快照与捕获；`@` 文件补全的 provider 用 `readdir` 扫描会话 `cwd`。对 `ssh://`
拼写，这些调用会落到本机（Windows 会把 `ssh://…` 解析成相对路径）并以 ENOENT
失败；`isAbsolute` 也把它判为相对。

`lib/fs/fs-shim.js` 替换对应行为：只有 `ssh://` 拼写（及上节已学习的 scratch
镜像、以及下面说的**已学习裸远端路径**）改走远端，其余路径原样转发；然后 `module.syncBuiltinESMExports()`
同步到内建模块的 ESM facade——已加载模块的
`import { mkdir } from 'node:fs/promises'` 命名绑定也因此生效。覆盖面：

| 桥 | 行为 |
| --- | --- |
| `fs.mkdir` | 走 SFTP；写操作、受挂载围栏约束 |
| `fs.stat` / `lstat` / `realpath` | **身份探针**，见下节——有活连接时走 SFTP 取真实属性，无连接时对本插件挂载过的路径给出词法 / 合成答案，**绝不因探测而拨号** |
| `fs.readdir` | 走 SFTP；名字数组与 `withFileTypes` 的 `Dirent` 两种形态都复刻——类型判别取条目自身属性，符号链接既非文件也非目录（`@` 补全因此不会下钻目录符号链接）；`recursive` 明确 `ENOTSUP`。`@` 补全的远端扫描即此路径 |
| `fs.copyFile` | ssh 源经 SFTP 读（错误按 errno 映射，`FS_NOT_FOUND` → `ENOENT`）；目标为本机 scratch 时另镜像写远端（`GIT_INDEX_FILE` 指向的文件必须真在远端） |
| `fs.open(path, 'r')` | 只读 SFTP FileHandle（`stat` / `read` / `readFile` / `close`；单次读封顶 256KB），`inFlight` 钉住连接防止空闲回收；写模式同步 `EINVAL` |
| `fs.readFile` | `ssh://` 拼写整读（沿用 `open` 的 256KB 单次读上限）；也服务**已学习的裸远端路径**，见上节/下条 |
| 学习到的裸远端路径（`capture-paths.js`） | `open` / `stat` / `lstat` / `readFile` 在交给本机之前先做最长前缀匹配：某一 `ssh://` 命令的 `cwd` 被记下（含父目录，first-learn-wins），于是宿主变更追踪用 `ctx.fs.processPath()` 拿到的裸远端路径也能读到内容。命中**不**是授权：仍要求落在已挂载根内、停用工作区照旧拒绝；**无活连接时 `stat` 给合成目录、内容读直接 `ENOENT`（绝不为捕获拨号）**；超过 256 KiB 的整读抛 `EFBIG`，让宿主按「缺席」处理而不是拿半截内容做 diff。连接代次上升时该别名下学到的前缀作废；同一路径被两台主机同时声明则按歧义处理、返回 `ENOENT`（宁可读不到，不可读错机器） |
| `fs.rm` | ssh 目标围栏内远端 `rm -rf`；已学习的 scratch 镜像 → 远端删除（尽力而为）+ 本机清理 |
| `path.isAbsolute` | `ssh://` 恒真 |
| `path.resolve` / `join` | 含 `ssh://` 时折叠为规范拼写——绝对 POSIX 参数替换远端路径、相对段追加、Windows 绝对参数复位回本机；左侧参数被绝对参数吞掉，与 node 语义一致 |
| `path.relative` | 同别名返回 POSIX 相对段（变更面板的 `display` 即工作区相对路径）；混合操作数返回右操作数，`isInside` 因此判「不在内部」 |

### 身份探针不得拨号

`stat` / `lstat` / `realpath` 是被**宿主主动**调用的，而且发生在用户操作之前：
`WorkspaceRegistry` 在 `init` 阶段对每个会话 header 的 cwd 做
`realpath` + `stat`（`indexHeader`），侧边栏渲染时还会问每个工作区的状态。
这三条原本都经 `engine.withSftp()` → `engine.acquire()`，而 `acquire()` **就是建立连接**。

后果是：**只要启动 DSH，所有已挂载工作区涉及的主机都会被连上**。用户离开时是全断开
状态，重启后却发现每条连接都活着——连接状态没能按原样恢复，而是被自己的元数据查询
反向"打开"了。

现在的规则按"有没有活连接"分岔，而判活用的是 `engine.pool` 而不是 `acquire()`：

| 情况 | 行为 |
| --- | --- |
| 已有活连接 | 走 SFTP 取**真实**属性（`stat` 仍能报出"远端已删除"） |
| 无活连接，路径在已挂载根内 | `stat`/`lstat` 给出合成的目录 `Stats`；`realpath` 直接返回词法规范拼写 |
| 无活连接，路径在挂载根外 | `ENOENT` |

中间一行是刻意的：DSH 用这些探针判断**会话是否仍属于某个工作区**，在那里抛错（而不是
明确 miss）会让 registry 把会话从记账里剪掉——卸载一个工作区不该顺手改写它的会话归属。
合成答案只声称"是目录"，不谎报大小或时间戳；挂载那一刻插件已经确认过它确实是目录。

回归测试在 `tests/probe-smoke.mjs`（20 项），断言直接数 `withSftp` / `acquire` 的调用
次数：把判活改回 `acquire()` 后 6 条变红。


`node:path` 的补丁覆盖默认导出与 `win32` / `posix` 命名空间（同一对象去重），
卸载时逐项复原；非 `ssh://` 调用必须逐字节等价于原实现，这是该层的回归底线。

### 一处补丁打不到的地方：按值捕获的 schema

`syncBuiltinESMExports()` 更新的是 ESM **绑定**，所以「在调用时读绑定」的代码都会看到补丁。
但 `@deepseek-ai/dsh-working-directory` 把谓词当**值**交给了 zod：

```js
const directorySchema = z.string().min(1).refine(isAbsolute).nullable()
```

这个 schema 在服务构造函数里建好，而 `working-directory` 在 roster 中排在插件之前，所以它
捕获的永远是原始 `isAbsolute`。后果是：会话头校验能过（`dsh-session` 读绑定），但**读历史**时
`sessionProjections.restore` 的 `viewSchema.parse(header.cwd)` 会失败，浏览器显示
`历史加载失败：failed to project session … Invalid input（gateway/internal）`——错误链一路
穿透到 gateway，提示里看不出真正原因。

插件不去改部署自带的 bundle（升级即失效），而是在 `lib/patch/patch-projection.js` 里把**已注册**的那个
单元的 schema 换成惰性判定：`ssh://` 直接放行，其余原样交给原 schema。读路径按宿主代次各走一条，
但汇到同一个校验：0.2.x 的注册表叫 `registrations`，存的 def 带两个 schema，
`restore` / `viewCheckpoint` / `snapshot` / `cachedSnapshot` / `hydrate` 与变更推送都经
`def.stateSchema.parse` / `def.wire.viewSchema.parse`；0.3.0 把表改名 `viewCells`、存的 def 是
**擦除副本**（只剩 `wire.viewSchema`），`getProjections` / 缓存读 / 变更推送全部汇到
`viewCell()` 的 `wire.viewSchema.parse`。就地放松因此按表取 def：旧表放宽两个成员，新表只放宽
`wire.viewSchema`。`register` 同时被包一层，以覆盖「插件先加载、单元后注册」的重载/测试顺序。

放宽只有 `ssh://` 一种形态：相对路径与空串照旧被拒，`null` 照旧通过，其它投影单元不动。
回归测试是 `tests/projection-relax-smoke.mjs`（81 项，逻辑，含 0.3.0 注册表形状一节）与
`tests/projection-real-smoke.mjs`（门控 SKIP，需 `DSH_CORE_ROOT` 指向真实装配树；按代次各选
读面驱动，真实 `SessionProjectionRegistry` + `WorkingDirectoryService` + 真实 zod，按生产顺序
装配）。两者的反向验证都做过：禁用修复后分别有 9 条与 3 条断言变红。

这是一条**上游临时补丁**（`UPSTREAM-1-working-directory-isAbsolute`），不是插件的能力：
上游把 `refine(isAbsolute)` 改成 `refine((value) => isAbsolute(value))` 后它就该消失。
补丁会自己发现这一点——安装时先用一个 `ssh://` 值探测已注册的 schema，把结论记成一个显式状态
（`fixed` / `broken` / `pending` / `already` / `unprobeable` / `disabled`），而**不是**一个布尔：
"探不到宿主" 与 "宿主仍然是坏的" 必须能区分开，否则补丁静默失效时没有任何信号。

结论经引擎的 `noteUpstreamWorkaround()` 落到 `ssh_workspace_status` 的 `upstreamWorkarounds`
与一条 `upstream` 事件上——**不走 `ctx.logger`**，因为本部署没有 console exporter，
写进 logger 等于写进注释（见 [diagnostics.js](../lib/core/diagnostics.js) 的模块说明）。
登记与删除步骤见 [upstream-workarounds.md](./upstream-workarounds.md)，
模式本身见 [upstream-workaround-pattern.md](./upstream-workaround-pattern.md)。

### 接缝接管的结果表（`seams`）

`upstreamWorkarounds` 回答的是「宿主是否已经前进、我这条补丁能不能删」。它的镜像问题是
「我这次接管到底有没有装上」，两者给出的启动画面**长得一模一样**：都没有输出。所以各服务
接缝在 `lib/index.js` 里统一走 `installSeam()`（其中 shell 发现的实现在 `lib/surface/shell.js`，
不在 `lib/patch/`），把结果记进 `engine.seams`；唯一例外是外交补丁 `patch-projection.js`，它在
`lib/index.js:570` 直接调用 `installProjectionRelaxation()`，走 `upstreamWorkarounds` 通道而不进
`seams`。结果再由 status 工具、面板 status 路由与诊断报告三处同时提供：

| 状态 | 含义 | 是否算问题 |
| --- | --- | --- |
| `installed` | 服务在，包装已装；`detail` 记着这次验证通过的形状键（`shape ok: …`），或**只能读到下界**的那些键（`shape unverified: …`） | 否 |
| `absent` | 这个组装根本没有挂载该服务（例如无沙箱部署没有 `ctx.sandbox`） | 否 |
| `failed` | 服务在，但**形状已被证伪**——要包的方法不存在、参数位置确实移了、或容器不再是 `Map`；`detail` 以 `shape mismatch:` 开头 | 是（`seam:` finding + `seam` 事件） |

`failed` 为什么必须是一个显式状态：`installRemoteSandbox` 等在服务形状不对时是 `throw` 的，
而它跑在 `ctx.inject` 的回调里——不接住就是**插件激活异常**，一个上游改名会让整个插件下线，
而不是只丢掉它支撑的那一个功能。`installSeam()` 把抛出改为记录 + 退化成 `undefined`（与
「服务不存在」同一条降级路径），于是代价被限制在受影响的那项能力上，并且是可读的。

**「形状」是第三件事，不能从「装上了」推出来。** 方法名还在、`typeof` 还是 `function`，
不代表它还在读这个插件传的那个参数：`ctx.fs.writeText` 的第 5 个参数是 `sandboxPolicy`，
`ctx.sandbox.confine` 的第 2 个是 policy，`ctx.sessionProjections` 的注册表
（0.2.x `registrations` / 0.3.0 `viewCells`）必须是 `Map`。
这些依赖在 `lib/core/host-shapes.js` 里成表（键形如 `fs.writeText.sandboxPolicy`，
每项带 `service` / `probe` / `expect` / `detail`），由 `lib/core/seams.js` 的 `installSeam()` 在
**安装之前**逐条探测：

- 探测是**纯读**——只读函数对象的参数个数（`declaredParameters()`：源码可读时按声明数，
  带默认值的参数照样计数；源码不可读时退到 `.length` 当**下界**），绝不为了探测调用一次真实方法；
- 在安装前探测，是因为包装本身就是 `function (...args)`：装完再探，读到的是我们自己的
  rest 参数，形状检查会变成自证。代价是形状被证伪时**什么都没装**——这正是想要的，
  半装的接缝比没装更难查；
- **证伪才拒绝**。真宿主上这条路径是常态而非例外：Cordis 把每个服务方法都包成带 `apply`
  陷阱的 traceable Proxy，`Function.prototype.toString` 对普通类方法也只答
  `[native code]`；而代理会转发 `.length`，所以「下界 ≥ 要求」能证明参数位存在，
  「下界 < 要求」什么也证明不了（缺的那些可能是默认值）。于是 `mismatch` 必须是**确证**：
  可读源码数出来少一位，或容器类型确实变了。读不到只是 `unprobeable`，接缝**照常安装**并在
  `detail` 里写明 `shape unverified`。曾经把 `unprobeable` 当 `failed`：真宿主上 7 个接缝
  全部「失败」、`node:fs` 桥没装，于是在远端工作区新建会话时宿主的 `mkdir` 落到本机，
  报 `failed to ensure project directory "ssh://…"`。

同一张表还生成测试替身：`tests/peer-stubs.mjs` 的 `FileSystem` 方法签名来自
`HOST_SHAPES[...].stub`，所以替身不可能描述一个插件在真实宿主上会拒绝的参数个数；
`tests/host-shapes-smoke.mjs` 再把每个键的 `ok` / `mismatch` / `unprobeable` 三态各驱动一遍。

## 工作区登记

`WorkspaceRegistry.create()` 内部用 `fs.realpath` 规范化路径，`ssh://` 永远
过不了。插件改用同一份持久化路径的 `createCanonical()`：保留完整的持久化与
顺序写入，只跳过宿主机 realpath 断言。浏览器半边的创建流程也是先
`POST /mount { register: true, title }` 预注册，再把路径交给 DSH 的接收链路。

被服务的工作区根（served-root 集）在内存里，而登记是持久的，因此重启后
`ctx.inject(['fs', 'workspaceRegistry'])` 会把 registry 里所有 `ssh://` 项
重新 `addRoot`——否则会出现「UI 里有、文件却打不开」的状态。

## 持久远端 shell

两条并存的通路，服务不同的调用方：

### 1. 独立工具 `ssh_workspace_shell`

`lib/surface/shell.js`：`ShellManager` 按 `(别名, 会话名)` 维持一个 `sh -l` 的 SSH PTY
通道（`client.exec('sh -l', { pty: { cols, rows, term } })`），由
`ssh_workspace_shell` 工具驱动。通道经 `engine.openChannel` 建立，因此
`record.holds` 会钉住连接，空闲回收器不会在会话存活期间收走连接。

**退出码的取回**：PTY 没有独立的退出通道，所以每条命令后追加一行
`printf '\n<marker>%s<marker>\n' "$?"`，`$?` 在命令结束后立即捕获。接收端用
`<marker>(-?\d+)<marker>` 匹配"标记夹数字"，而不是 `lastIndexOf(marker)`——终端
会回显携带标记的那行 `printf`（其中是字面 `%s`），只有真正执行完的那一行才有
数字。收集到的正文开头是命令自身的回显，按首个换行截掉，避免模型把自己的输入
读回成输出。

**超时定时器不 `unref`**：它是"标记永不到达"时的唯一兜底；`unref` 之后进程空闲
时它可以永远不触发，调用方就一直挂着——正是它要防的故障。

**关闭**：`release` 被包装成幂等——引擎的 `openChannel` 在通道 close 时也会释放
一次，双重释放会让 `holds` 计数下溢。

### 2. 接管 `ctx.subprocess.spawnTerminal`

`lib/patch/patch-terminal.js`：部署自带的持久 bash/pwsh 工具（`dsh-terminal-bash` 后端）
最终经 `ctx.subprocess.spawnTerminal(spec)` 要一个 PTY，而那是**本机原语**。不接管
时，`ssh://` 的 cwd 会让它要么失败、要么在本机对着一个只存在于远端的路径启动
shell。接管后，`spec.cwd` 是 `ssh://` 就改开 SSH PTY 通道，返回满足后端契约的
句柄（`output` / `write` / `resize` / `done` / `inspectForeground` /
`signalForeground` / `terminate`），其余 cwd 原样交给本机原语。

两个刻意的取舍：

- **`argv` 不复用，但也不是无条件丢弃**。`dsh-terminal-bash` 按**本机方言**构造
  命令行（Windows 上是 PowerShell），远端 POSIX 主机无法执行。接管层先查**该主机已
  发现过的 shell 集合**（下一节）：命中就按发现到的绝对路径 + 登录参数启动；没命中
  才按**方言**启动远端同名 shell（`bash` → `bash -l`、`zsh` → `zsh -l`…，白名单），
  远端没有便回落到 `sh -l`。宿主 argv 里的 `-i` / `-NoProfile` 永远不转发，那是它
  自己方言的产物。启动远端 `sh` 让宿主的工具链可用，代价是远端始终是 POSIX 方言
  （工具描述里已写明）。
- **`inspectForeground` 返回 `undefined`**。本机句柄从进程表读前台进程组；一条
  SSH 通道拿不到等价信息，而给一个错误答案更糟——上层会把"前台仍在运行"当真，
  等满整个超时。返回 `undefined` 选择其文档化的「输出静默」兜底判定，正确且只是
  略不精确。`signalForeground` 则按 PTY 语义写 `\x03`（SIGINT）/ `\x1c`（SIGQUIT），
  无法用 PTY 表达的信号直接拒绝而不是静默忽略。

### 3. 接管 `ctx.terminalController.shells()`（shell 菜单）

菜单项由宿主的 `terminalController.shells()` 给出，而它内部是
`discoverShells(this.execution(agent).subprocess, …)` → `resolveShell` →
`subprocess.resolveExecutable()` / `terminalEnvironment()`。插件包装了这个
`subprocess` 服务，但**只包了 `spawn` 与 `spawnTerminal`**：这两个是"开一个进程"
的方法，而 `resolveExecutable` 是"这台机器上这个路径能不能执行"。后者没有 seam，
于是菜单永远回答本机装了哪些 shell——远端独有的一支选不到，本机独有的选了也跑不
起来（标签写 zsh、远端跑 sh）。

`lib/surface/shell.js` 的下半因此接管 `shells()` 本身：`ssh://` 会话问主机，本机会话原样
交给原方法。四点在实现里必须这么写：

- **为什么是 own property，而不是新端点**。Cordis 的服务是 traceable proxy，赋值会
  落到 proxy 的 shadow 上（读的时候看不到），而读取先查 target 自有属性。所以用
  `Object.defineProperty` 覆盖，并用两个 `Symbol.for` 记住"装过哪些"与"原来是谁"，
  卸载时按 `uninstallRemoteTerminal` 的写法还原（有原自有属性就 redefine，否则
  delete 让原型方法露出来）。
- **为什么不会撞网关的 `ambiguous-endpoint`**。网关解析端点读的是
  `originalOf(receiver)` 指向的原始对象、**原型**上的 `REMOTE_METHOD_DESCRIPTOR`，
  调用时是 `Reflect.get(callReceiver, implementation)`。我们加的是 own property，
  既没新建端点也没改命名空间/方法名——这是替换既有端点的实现，不是声明第二个。
- **探测是 HTTP 之外的第二次握手，必须诚实**。一次往返跑
  `command -v` + 一个完成标记（与 `probeCapabilities` 同一套规矩）：没有完成标记、
  或退出非零、或传输抛错，一律 **reject 且不缓存**，菜单显示 failed 并可重试。
  这里绝不"降级成一份本机列表"——那正是要修的谎报。并发两个菜单共用同一个
  in-flight promise。
- **缓存没有 TTL，失效只由连接代次驱动**。键是
  `alias` + NUL + `engine.generationOf(alias).generation`，代次只在成功连接时加一
  （`lib/engine/engine.js:845`），所以**重连就是唯一的自动刷新点**：新一代次重探一次，随后
  `#retireOtherGenerations()` 把旧代次的条目清掉（否则每次重连都留一条，长时间跑下来
  会一直涨）。没有定时器、没有 `refresh` 开关，`ssh_workspace_status` 也不暴露它——
  半台主机的 shell 清单不值得为它扩大状态面。代价说清楚：**主机上装了新 shell 而连接
  从没断过时，菜单里看不到它，要重连或重启 DSH**。这是有意接受的（装/卸 shell 通常
  伴随重新登录），而反向的诱惑更容易出错：给 TTL 会把"一次探测"变成"每小时一次探测"，
  只换来"没断线时也能自愈"这一种情形。
  另一条边界同样有意：代次上升之前（连接已断、还没重连）**仍会答上一代次的答案**。
  `generationOf` 里虽有 `connected` 字段（`lib/engine/engine.js:425`），但它随连接状态反复
  抖动，放进键里会把一次网络闪断放大成一次额外往返；而缓存里的每一行都是那台主机**真的
  报告过**的，此时选中它只会在打开终端时撞上连接错误——错误落在"主机连不上"这一类，
  不是谎报。
- **启动侧只信任探测到的路径**。`spawnTerminal` 的查表是同步、只读已结算答案的：
  开一个终端不该顺带发一次往返。没探测过就是"没命中"，行为与今天完全一致。

**已处理：未指定时取探测到的 `$SHELL`。** 宿主在没有 `shellPath` 时仍然
自己走 `resolveShell` 拿到**本机**路径，但启动侧的解析顺序不再从那个 argv 出发，而是：

1. argv[0] 与该主机已发现集合里的**某个路径完全相等** → 按那个路径启动（这是"用户在菜单里
   点了一行"的唯一无歧义信号，菜单给的就是主机路径）；
2. 否则取该主机的 `loginShell`（探测结果里 `$SHELL` 的那一行）→ `<loginShell> -l`；
3. 都没有 → 退回家族匹配（本机默认是 bash 就起主机上的 bash）；
4. 再没有 → `sh -l`。

两步都只是读缓存（菜单打开过才有答案），**开终端仍然不发往返**；主机从未探测过时行为与
以前逐字节相同。没有替换宿主 `resolveShell`——它继续给出本机路径，插件只把"没人选"
这件事翻译成远端自己的默认。

## 本机 ↔ 远端传输

`lib/transfer/transfer.js`：`transferFile` 双向分块（256 KiB）流式拷贝，字节不经过对话。
上传**先写同级暂存名 `<目标>.dsh-up-<pid>-<ts>`，成功后 `publishRename` 发布**，
因此目标在被替换前始终是旧内容或完整新内容；失败路径清掉暂存文件并按需保留
目标原内容。下载读至 EOF 而不是依赖 stat 时的长度（传输期间变长的文件会被完整
取回），本机同样先写暂存再 `rename`。

`lib/transfer/packed.js` 是目录传输的**快路选择器**，`uploadTree` / `downloadTree` 退为最后一级：

- **packed**（宿主有可用 `tar`）：上传时本机整棵树经 `tarStream` 打成一条流，边写边算 SHA-256，写进目标旁的 `.dsh-up-<token>.tar` 暂存，再由宿主自己的 `tar -xf` 解开；下载时 `execStream` 读 `tar -cf - -C <根> .`，边收边哈希，`tarEntries` 解到 `<目标>.dsh-down-<token>` 暂存目录，再按冲突策略逐个落位。成员与解包字节都有硬上限（20000 / `DEFAULT_MAX_BYTES * 4`），超限是**转移前**的拒绝；`refuse` 因此仍能在第一个字节之前失败。
- **incremental**（没有 `tar`）：一条 `find <根> -type f -printf '%s %T@ %p\n'` 取远端身份（`大小:mtime 毫秒`），身份相同的文件不传。列出的形状不是预期时返回 `per-file` 而不是猜——`-printf` 是 GNU 专有，拿别的 `find` 输出去比 mtime 会跳过错文件。
- **per-file**：原来的遍历，结果与之前逐字节相同。

`transferTree` 是这三条路的前门，结果里的 `mode` 说明实际走了哪条；`resume` 在 packed 下不支持，回合结果用 `resumeSupported: false` 直说。`execStream`（`engine.js`）为下载提供「一个命令一个通道」的流：stdout 是真 `Readable`（背压生效）、stderr 只留尾窗、非零退出是结果而不是异常、没报退出状态必须 reject。

单文件上限 1 GiB（`DEFAULT_MAX_BYTES`），超限直接拒绝而不是尝试分配。上限在传输**运行中**也守：
`uploadFile` / `downloadFile` 的读写循环累计实际字节，一旦越过就 `abort` / `destroy`，而不是等到
开始前那一次 `stat` 说了算——文件在检查后被追加、或远端报的大小不准，都不会突破上限。下载侧如果
响应头已经发出，终止连接并记一条明确错误，不伪装成功。

浏览器端另有一条 `GET /download` 流式路由（`lib/routes/transfers.js`），把字节直接写进响应
而不是编码成 JSON：base64 会放大三分之一、且受 4 MiB 请求体上限约束，而下载的
文件本来就可能远大于此。因为它不回答 JSON，所以不复用共享的 `guard()`，而是自己它同时是**预览的字节通道**：`inline=1` 时返回真实 media type 并支持单区间 `Range`（206/416，窗口上限 16 MiB），客户端因此能把图片、音视频与 PDF 直接喂给 `<img>/<video>/<audio>/<embed>`；`inline` 之外仍走体积围栏，保存的语义没有被预览放松。

**活动内容不按调用方说的来**：`lib/routes/byte-range.js` 的 `contentPolicyFor()` 是两条出口
（`/download` 与 `/html`）共用的唯一判定点。`ACTIVE_TYPES`（`text/html`、`application/xhtml+xml`、
`image/svg+xml`、`text/xml`、`application/xml`、`text/javascript`、`application/javascript`、
`application/ecmascript`、`text/ecmascript`，以及任何 `+xml` 后缀）与 `ACTIVE_EXTENSIONS`
（`html` `htm` `xhtml` `svg` `xml` `xsl` `xslt` `js` `mjs` `cjs`）任一命中，就不能 `inline`——
即使调用方在查询串里声明了别的 `type`。理由是这些内容会与插件的管理路由**同源**执行：工作区里
谁写进一个 HTML，预览时就拿到了调用 `/hosts` `/status` 的身份。显式 HTML 预览加 `SANDBOX_CSP`
（`sandbox; default-src 'none'; img-src * data: blob:; …`），`nosniff` 始终保留。
重新施加回环来源 + `Host` 头双重校验，并只接受 GET。

## 目录选择器：一轮往返的列表与跟随输入的路径栏

两个 picker（`DirectoryBrowser` 与 `RemoteWorkspaceDialog`）以前各要一份列表：
`sftp.readdir` 每条都带 attrs，服务器要逐条 `lstat`。小目录是两三个往返，共享 `/tmp`
这种几万条的地方就变成几千次 stat 加几十个 READDIR 包——在 300 ms 链路上 25 000 条
30 s 都不返回，而同机 `ls` 只要 44 ms。选择器**只要名字，而且只要目录**，于是列表改走
`engine.exec` 的一次命令（`lib/routes/entries.js` 的 `dirsListingCommand`）：`ls -1ap` 过一层
`awk`，**上限在远端就生效**（大目录最多只传 `limit` 个名字），同一轮里 `pwd -P` 解析
登录目录、`test -w` 报可写性。

三条设计约束：

- **stdout 只走名字，stderr 只走一行标记**（`__dsh_ssh_ws_dirs__ <total> <w> <dir>`）。
  目录名可以和状态行一模一样，所以两者不能共用流；`ls` 的报错被命令丢弃，标记行是解析器
  唯一接受的东西。
- **任何形状不符都回退 SFTP**：非 POSIX 登录 shell、缺 `awk`、目录不可读、退出码非 0、
  名字数 ≠ `min(total, limit)`、名字数 > 总数、回显路径非绝对、脚本自己打的 `fallback`
  行——全部 `null`。这是优化，不是第二套实现；解析器一旦开始猜，两种列法就会悄悄分叉。
- **类型由 `ls -p` 的尾斜杠给出，不由解析器猜**：只认以 `/` 结尾的行，文件、符号链接与
  `./` / `../` 都被排除。选择器要的是「能进哪」，多列一批进不去的名字只是把它们混进同一
  个上限里。

`/ls` 因此多一个开关：`dirs=1`（只要目录），非 `1` 一律 400。成功就走快路径返回
（`entries` 只有 `name` 与 `type: 'directory'`，`size` 与 `mtime` 填 0——选择器从来没显示过
目录行的大小），失败落回原来的 SFTP 分支。`uploadable` 提成 `isUploadable` 供两条路径
复用，仍与上传路由用同一份 `writeFenceRoots`。

**审计**：这条 exec 带 `audit: false`。它是一次界面读取，和 `sftp.readdir` 同性质，而
后者从来不在审计环里；记进去会让面板每敲一个键多出一条多行脚本，把用户真正跑过的
命令冲走。

客户端半边（`lib/client/client.js`）把这套东西交给一个 hook 和一个纯函数：

- `draftDirectoryTarget(draft, currentDir)` 把输入读成「列哪个目录、按什么收窄、要不要问」：
  同目录内的前缀 `refresh: false`（只本地收窄，零往返）；带尾斜杠的路径 `refresh: true`
  （停顿后列它）；非绝对路径 `null`（什么都不做，半删掉前导 `/` 不会把对话框清空）。
- **尾斜杠就是「在目录里」**：导航后草稿写成 `/raid/`，删掉斜杠意味着回父目录并按 `raid`
  过滤。没有这条约定，`/raid/` 与 `/raid` 是同一个字符串，输入框分不清「我在里面」与
  「我在拼它」。
- `usePathDraftPreview` 只在 `refresh` 时 `setTimeout(PATH_PREVIEW_DEBOUNCE_MS = 200)` 后
  发一次 `loadDir(dir, { preview: true })`，卸载/草稿变化时 `clearTimeout`。预览分支不写
  输入框、不先清空列表（失败时旧行还在），并且**只在主机答完后**才 publish `path`——
  所以「挂载此目录」永远指向一个真实存在的目录，而不是还在拼写的字符串。
- 输入框**删掉了 `onBlur` 复位**：这个 picker 用双击进入，第一下点击已经让输入框失焦，
  在那里取消过滤会让行在两次点击之间移位。
## 能力探测与推送式变更监视

`engine.probeCapabilities(alias)` 用一次 `command -v` 往返探测 `rg` / `git` /
`inotifywait` / `sha256sum` / `tar`，每个标记只在工具存在时打印，末尾打一个完成标记——**没有完成标记
的应答一律按"未知"处理**，不会把一次异常应答误报成"工具缺失"。结果按别名缓存
在 `engine.capabilities`，连接关闭（`closeRecord`）时失效，所以重连后会重新探测。
只有"至少一项已确定"的结果才入缓存，避免一次坏探测污染整个会话。

`remote-fs.js` 的 `watch` 先看探测结果：`inotifywait === true` 时走
`startPushWatch`（`inotifywait -m [-r] -e create,modify,delete,move,attrib`），否则
走原有轮询。推送路径的两条降级：

- **建立期就结束**（无该工具、路径被拒）：静默回落到轮询，不报错；
- **运行期断掉**（连接丢失、监视进程被杀）：通过 `onError` 上报，调用方重新挂上
  轮询——一条失效的通知通道降级，而不是静默沉默。

目录目标加 `-r`（与本地递归 watcher 对齐），文件目标不加（`inotifywait` 对文件
加 `-r` 会被拒绝），因此先 stat 判断目标是文件还是目录。

## 远端技能发现（`lib/surface/remote-skills.js`）

`ctx.skills.registerProvider()` 是宿主提供的唯一入口：注册一个 provider，`list()` 回答「这个工作区有哪些
技能」，`get()` 回答「把某一个的正文给我」。本插件注册的是 `ssh-workspace-remote-skills`，
rank **250**——夹在项目级（100 / 200）与用户级（400 / 500）之间，所以同名的远端技能压过用户级、
让位给项目级。rank 250 与宿主的 `RUNTIME_RANK` 撞号是**有意**的：同层并列时 runtime provider 排前。

三处不能复用宿主代码，各有具体原因：

- **不能复用 `discoverRoot`**：它用 `node:path.join` 拼 `SKILL.md`。Windows 上
  `join('ssh://box/data/proj/.agents/skills/x', 'SKILL.md')` 得到
  `.\ssh:\box\data\proj\.agents\skills\x\SKILL.md`，`isRemotePath()` 认不出（只认 `ssh://` 前缀），
  于是落到本机后端、ENOENT、候选被**静默丢弃**——目录型远端技能在 Windows 上一个都发现不了，且没有任何
  报错。本模块自建发现循环，路径全程 `normalizeRemotePath` / `formatRemotePath`，测试钉住 locator 里
  不出现反斜杠。
- **不能复用宿主的 frontmatter 解析**：`parseFrontmatter` 是宿主包的私有函数，而本插件只依赖 `ssh2`。
  自写一个**子集**解析器（标量、布尔、一层嵌套、块标量），比引入 YAML 依赖更小，也比「猜」更安全：
  认不出的行跳过，旧拼写（`modelInvocable` 等）直接判定不是技能。
- **不能指望宿主替我们过滤**：`validateCandidate` 在 `provider.list()` 的 `try` **之外**且是 `throw`，
  一个非法候选会让整个会话的技能目录读取失败、本地技能一起消失。所以非法名字 / 空描述 / 非法
  `invocation` 在 `list()` 返回前就被滤掉。

读取路径的围栏是**我们自己的**：`remote-fs.js` 里 `assertWithinRemoteRoots` 只被 `#assertWritable`
调用，`readText` 只判「工作区是否被停用」。因此 `get()` 每次加载正文前先 `assertFencedRealpath`
（`verb: 'read'`、`includeLeaf: true`），远端被种下的符号链接不会把读取带出已挂载的根；拒绝发生在
读字节之前。

失败语义分两层：单个根读失败、超时、条目数超限 → `complete: false` 且保留已读到的候选，宿主据此
**不缓存**这一趟；`list()` 整体抛错 → 同样不缓存，并记一条 `degraded` 诊断。只有「没开启」「主机不在
白名单」「cwd 不在已挂载根内」「根不存在」四种情况是**完整的空答案**，而且前三种**一次 SSH 操作都不发**。

`remote-fs.js` 的 `stat`/`open`/`read`/`close` 由本模块经导出助手调用，SFTP 通道走
`engine.withSftp(alias, fn, { kind: 'read' })`，与其他读路径共用连接池与重连。
## 引擎与连接模型

`lib/engine/engine.js`：每个别名一条 ssh2 长连接 + 一个 SFTP 通道（常开）——文件
系统后端一次工具调用会发很多小操作；远程命令在同一连接上另开 exec 通道。
大文件流式读取（`streamText`，预览与 read 工具）走**按需打开的第二条 SFTP
通道**（`engine.streamChannel`），传输期间统计、目录列表与变更监视仍走常开
通道、互不排队；第二条通道开不出来时退化为共用常开通道（流式能力不受影响）。
主要默认值（均可在插件配置的 `engine` 段覆盖，见根 README 配置表）：

| 项 | 默认 | 配置键 |
| --- | --- | --- |
| 连接超时 | 15s | `engine.connectTimeoutMs` |
| keepalive | 15s | `engine.keepaliveIntervalMs` |
| 空闲回收 | 30 分钟（sweeper 每 60s 扫一遍，有请求在飞不回收） | `engine.idleTimeoutMs` / `engine.sweepIntervalMs` |
| 主机变更 | `forget(alias)` 丢弃旧连接，下次操作按新配置重连 | — |
| 主动断开 | `hosts/disconnect` 先 `savedForwards.closeAlias(alias)`（逐条走 `closeById`，与端口行「断开」同一条路径）再 `forget(alias)`，响应 `closedForwards` 报告拆了几条隧道 | — |
| 测试连接 | `test` 连一次即 `forget(alias)` 释放（被转发的 `holds` 钉住时不释放）；请求带 `form` 时走**探针**分支：`store.descriptorForForm(form)` 构造描述符（空口令沿用已存凭据），`engine.probeDescriptor` 拨通即 `destroy()` —— 不写存储、不入连接池、不触发重连；主机密钥只**比对**不 pin（TOFU 由真正的连接完成，探针留下的别名可能只是「(unsaved host)」） | — |
| 后台重连 | 1s 起指数退避、60s 封顶、默认不限次数 | `engine.reconnect.baseDelayMs` / `maxDelayMs` / `maxAttempts` / `jitter`（`false` 关闭） |

### 后台重连（`lib/engine/reconnect.js`）

每个别名一台小状态机，由**连接意外关闭**驱动，不依赖「下一次操作」：

- **触发**：`client` 的 `close` 事件发现该记录**仍在池中**就武装（所有主动路径——`forget`、
  `sweep`、被替换的记录——都先摘池再 `end()`，所以「还在池里」等价于「不是我们关的」）。
  前台操作连接失败时也会把别名交给它，这是合盖唤醒后最常见的路径。
- **停止规则比延迟阶梯更重要**：每次尝试前重新问 `#isWanted(alias)`——已挂载根、
  `holds > 0`、或注册的额外谓词（`addWantedCheck`，目前是「该主机有 `enabled` 的保存转发」）。
  三者皆无就停，所以卸载最后一个工作区不会被后台拨号。不可恢复的错误（未知别名、
  读不到私钥、主机密钥不匹配）标记 `fatal` 后立刻停止，不每分钟重复同一个失败。
- **恢复消费者**：`onReconnected` 只由后台循环调用（前台 `acquire` 不调用，否则每次首次连接
  都像一次恢复而重开用户关掉的隧道），当前用途是重开该主机 `enabled` 的保存转发；文件系统
  seam 与持久 shell 在下次使用时自行重连。
- **可观测**：每轮写 `reconnect` 事件（前 3 次、之后每 5 次、以及结束那次，避免一下午的断网
  冲掉 40 条环形缓冲），状态经 `ssh_workspace_status` 的 `reconnecting` 字段与面板卡片暴露；
  `POST /hosts/reconnect` 跳过等待立即尝试。

### 主机硬停用（`lib/hosts/disable.js` + `engine.disabledHosts`）

「停用主机」不是一个 UI 状态，而是一道**准入闸门加一次拆除**。闸门在引擎里：
`disabledHosts: Set<alias>`，`acquire` / `probeDescriptor` / `exec` / `openChannel` 一进来就
`assertHostEnabled(alias)`，被拒的一次 `exec` 仍写审计（`refused: true`）——否则「为什么这条命令
没跑」在审计里会是一片空白。拆除在 `HostDisabler.disable(alias)`：**先持久化**——存储主机写
`enabled:false`，`~/.ssh/config` 主机写 store 顶层的 `disabledAliases` 数组（那个文件永远不被改写）——
（写失败就整体失败，不动任何东西），**再关闸**，然后按「在途命令 abort → 池化连接 forget →
持久 shell → 正/反向转发 → 变更监视 → 远端终端」收尾。顺序不是风格问题：闸门必须早于拆除，
否则后台重连能在这几步之间重新拨上；池化连接必须最后丢，因为前面每一步都可能还要用它道别。
`enable(alias)` 只持久化并开闸，**不拨号**——开关是权限，拨号是另一件事。两类主机的差别只在
持久化的位置：路由先确认别名确实在 `/hosts` 的列表里（否则 404，免得把拼错的别名记成永久停用），
其余闸门与拆除完全同路。

`HostDisabler` 的协作者全部由构造参数注入（shells / forwards / watches / terminals 可为 getter，
因为终端路由是后建的），所以 `host-disable-smoke` 能用假 manager 驱动整场编排，也能断言
「某个 manager 抛错不阻断其余拆除」。会话与工作区属于宿主，插件不关它们，只在客户端按
`/status.disabledHosts` 置灰。

### 命令审计的落盘与终端捕获（`lib/engine/command-log.js`、`lib/patch/terminal-typing.js`）

审计环本身是内存里的（`CommandAudit`，见 engine.js 底部），重启即空。落盘是它的**外围**，
刻意不写在环里：环只管「有没有记到、有没有边界」，写入器订阅 `audit.onChange`，500 ms 防抖后
把整份文档原子替换。四条上界各管一层——条数由保留条数设置（1–2000，默认 200，`setCapacity`
一处生效）、字段在**写入时**就截断（读回时也走同一组边界检查，文件是外部输入）、脱敏只在两条出口做（诊断文本与支持包）、
输出从不记录、文档 512 KB 封顶（超了丢最旧）。写入失败只记为环外的一次 warn：
一份日志不能让它描述的那条命令失败。

终端捕获是审计的**第四个通道**，也是最不精确的一个。PTY 只有字节流，没有「命令行」，
所以 `terminal-typing.js` 用一个小状态机把击键重建成行：可打印字符累积、退格/Ctrl-U 删、
Ctrl-C 丢弃、回车成条，CSI/SS3 与 OSC 序列整体跳过（否则方向键会把 `[A` 敲进命令）。
它明确**不是行编辑器模拟器**，所以 Tab 补全、历史展开、here-doc 都只是近似；
`exitCode` 记 null 而不是 0，因为一次击键没有状态。馈入点在
`RemoteTerminalHandle.write()` 的通道接受**之后**——被模式闸门拒绝的字节没有到达远端，
不应出现在「跑过什么」里。

**连接与转发的方向性是单向的**，且两个方向都有测试守着：

- 连接断 → 转发断（显式拆除，不依赖 ssh2 的 `close` 事件；主动断开走
  `savedForwards.closeAlias`，连接意外掉线才走 `ForwardManager.closeForAlias`）；
- 转发断 → 连接**不**断（`#teardown` 只递减 `holds`，构造上无法关闭 client）；
- 开转发时主机未连接 → 先连接（`open()` 首步 `engine.acquire()`）。

原始 ssh2 / SFTP 失败会被映射为稳定的 `FsError` 错误码
（`ENOENT` / `EACCES` / `EIO` 等），消费方只按码分支，不解析报错文本。
每次连接握手都做**主机密钥校验**：首次 TOFU 记录 SHA256 指纹到共享存储的
`knownHosts` 段，之后指纹不一致直接拒绝连接（详见 [hosts_less.md](./hosts_less.md)
的「主机密钥校验」）。

## peer 解析

`lib/core/peers.js` 的 `requirePeer` 依次尝试（结果按包名记忆化）：

1. 本包自己的 `node_modules`（profile 安装时即 profile 的依赖树）；
2. `DSH_PEER_ROOT`（可用路径分隔符列多个，测试或临时依赖树用）；
3. `DSH_PROFILE_DIR/node_modules`；
4. `$DSH_HOME/profiles/<DSH_PROFILE>/node_modules`，以及常见 profile 名
   `desktop` / `default` / `web`；
5. 部署自带树：`app.asar/dsh/node_modules`、`app.asar/node_modules`、
   `app.asar.unpacked/dsh/node_modules`（由 `process.resourcesPath` /
   `execPath` 推出；普通 Node 下这些路径不存在，探测即跳过）。

## 公共契约层（FF/22 阶段 1 / 2.1）

路由不再各自拼装路径围栏：`lib/routes/boundary.js` 是本机 read/source/destination 与远端 read realpath 的唯一入口，transfer、view、text 路由都从这里取。字节窗口抽到 `lib/core/byte-window.js`，shell 与 subprocess 共用同一份 `total / windowStart / lossy` 语义。

存储侧把重复的协议收回 core：`lib/core/file-lock.js` 提供 fail-closed 的跨进程锁（owner token、超时不写入、过期锁只报错不自动删除），`lib/core/atomic-write.js` 提供随机暂存名 + rename 的原子替换。HostStore 与 `CommandLog` 都走这两个模块；`update()` 的读-改-写仍在锁内。

客户端行操作由 `createOperationController`（`client.kernel.js`）持有局部 id 与 AbortSignal；旧任务只能在 `isCurrent()` 为真时更新界面。

传输统一由 `selectTreeBackend()` 描述 packed / incremental / per-file 后端（probe、uploadTree、downloadTree、run、abort），`transferTree` 只是兼容前门。文件写入通过 `lib/engine/operation-journal.js` 记录：开始时写 `prepared`，结束时写结果并删文件；启动时残留的 `prepared` 转为 `unknown`，`/status.operations` 可读。Markdown 预览在文档超过 64 KiB 时把解析交给 `client.markdown-worker.js`，worker 启动、消息或超时失败都回退到受限的同步解析。

## 客户端半边

`lib/client/client.js` 是手写的主包（无构建步骤），由 DSH 客户端加载器执行；十八个
`client.<name>.js` chunk 与它同目录（1 份启动清单 `client.chunks.js`、七个启动期取回、
一个在 `apply` 里取回、九个按需 `require.async`，另有一个构建产物 `client.editor-engine.js`）：

- 通过 `slots` 挂「远程工作区」面板、「添加工作区」锚定菜单（以
  `priority: -100` 遮蔽原生 `directoryFlow` 双入口）与远端目录对话框；
- 工作区标记是 **DOM 装饰**：不删改 React 节点，隐藏原生文件夹图标、
  插入自有 `svg[data-sshwsp-mark]`，MutationObserver 自愈重扫；
- 与宿主通信走 43 条路由（前缀 `/api/dsh-ssh-workspace/`）：
  `hosts`、`hosts/save`、`hosts/delete`、`hosts/forget-key`、
  `hosts/disconnect`、`hosts/reconnect`、`hosts/intent`、`hosts/toggle`、`test`、`ls`、`git-history`、`status`、`mount`、
  `unmount`、`enable`、`forward`、`unforward`、`forward/save`、
  `forward/toggle`、`forward/delete`、`forward/remember`、`forward/probe`、
  `forward/settings`、`transfer`、`download`、`download-tree`、`html`（一份文档，相对引用改写成字节路由 URL）、`upload`、
  `upload-chunk`、`rename`、`delete`、`mkdir`、`create-file`、`mutation-policy`、
  `read-text`、`write-text`、`edit-text`、`self-check`、`support-bundle`、
  `passthrough-settings`、`preferences`、`audit`、`audit/settings`。
  路由只服务**回环请求**：除 `remoteAddress`
  回环外，还要求 `Host` 头精确为本机监听端口的 `localhost` / `127.0.0.1` /
  `[::1]` 三种拼写之一，否则 403——仅凭回环地址挡不住 DNS rebinding（页面
  可把自己的域名解析到 127.0.0.1 从而同源访问），Host 校验把这条路堵死；
  反向代理 / 自定义域名访问会被一并拒绝（预期行为）。
- POST 路由（`hosts/save`、`hosts/delete`、`hosts/forget-key`、
  `hosts/disconnect`、`hosts/reconnect`、`hosts/intent`、`hosts/toggle`、`test`、`mount`、`unmount`、`enable`、
  转发七条、`preferences`、`audit/settings`、`transfer`）额外要求
  `content-type: application/json`，否则 415：
  跨站 HTML 表单只能发 `text/plain` / `urlencoded` / `multipart`，且
  `text/plain` 可伪造出合法 JSON 体，靠内容类型就能把整类跨站写请求挡在
  门外（浏览器半边始终携带该头，不受影响）。
  `upload` 是唯一例外：它按 `application/octet-stream` 接收原始字节，因此另行
  自行施加回环与 `Host` 双重校验（`download` / `upload` 都不走 `guard`）。
  同一条写路径还有第二个门 `upload-chunk`：它走普通 JSON（因此走 `guard`），
  文件以 base64 分片到达、按 `uploadId` 派生暂存名、末片 rename 发布。存在的原因
  是**打包成桌面应用后 `dsh-app://` 承载不了 Blob 请求体**——在那里 `upload`
  的请求在网络层就失败（`net::ERR_UNEXPECTED`），handler 根本没跑过；JSON 请求
  却能穿过同一层，所以分片版才是桌面里真正可用的那条路。客户端按
  `location.protocol` 二选一。
- **停用围栏**横跨所有缝：`engine.disabledWorkspaces` 是唯一真相，
  `ctx.fs`、内建 fs 桥、`ctx.shell`、`ctx.subprocess`、终端接管层与
  `transfer` / `download` / `upload` 在建立连接之前统一拒绝。
  判据是 `isDetachedTarget(disabled, served, …)`（`lib/core/protocol.js`）：只有在
  **没有任何仍在服务的根覆盖它**时才算被停用。所以「父目录已挂载、子目录曾被单独挂载又
  停用」这种嵌套不会把父目录的树弄坏——那条路径仍由父根服务；反之停用的父目录下、
  已挂载的子目录也照常可用。
  详见 [features.md](./features.md) 的「工作区」一节。

## 相关

- [protocol.md](./protocol.md)
- [development_less.md](./development_less.md)
- [根 README](../README.md)
