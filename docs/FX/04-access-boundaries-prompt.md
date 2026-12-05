# FX/04 · 访问边界、路径围栏与不可信内容渲染

> 状态：待实施。优先级 **P0**。复杂度：中高（约 3–4 天）。前置：无。对应审查问题：P12–P16。
> 本任务书只修已经能从源码确认的边界缺口；不新增功能，不改变既有权限语汇。

## 背景

插件同时提供本机文件读写、远端文件读写、目录传输和 HTML 预览。当前围栏分布不完整：一部分路由只检查「主机启用」，没有检查 mounted root；本地文本读只做词法 root 检查；下载路由允许调用方决定 `inline` 与 `Content-Type`；`/html` 直接返回远端 HTML。环回地址与 Host 头围栏能降低跨站请求风险，但不能替代同源内容隔离。

## 问题清单

### P12 · 传输路由可读取任意本机路径，目录下载缺少 mounted-root 检查

- 位置：`lib/routes/transfers.js:39–65`（`openByteSource`）、`:71–129`（`/transfer`）、`:285–298`（`/download-tree`）。
- 类型：安全 / 设计。
- 描述：本机分支之外，远端分支直接进入 `openRemoteRead()`；`/transfer` 接受任意 `localPath`，只做 `router.assertEnabled(alias, remotePath)`；`/download-tree` 只检查 detached 标记。
- 触发条件：调用方能访问插件 HTTP 路由，并给出工作区外的本机路径，或给出已启用主机上 mounted root 外的远端路径。
- 影响：可绕过文件树和编辑器设定的工作区边界读取本机或远端文件。
- 修复建议：统一调用本地/远端 read resolver；本地必须经过会话 root + realpath 围栏，远端必须经过 mounted root + realpath 围栏。目录下载在创建响应前完成同一判定，失败不得落暂存文件。

### P13 · 远端字节/文本读取只检查主机启用，不检查 mounted root

- 位置：`lib/routes/transfer-bytes.js:410–413`（`openRemoteRead`）、`lib/routes/text.js` 的远端读路径。
- 类型：安全。
- 描述：`openRemoteRead()` 只调用 `assertEnabled`，没有确认目标位于当前会话允许的远端根内。
- 触发条件：已知一个启用主机的 alias 与任意远端绝对路径。
- 影响：下载、预览和文本接口可读取挂载根之外的文件。
- 修复建议：复用 `remote-fs.js` 的 realpath 裁决与 mounted-root 围栏；无法解析或越界时返回现有拒绝语义，不做静默降级。

### P14 · 本地文本读取跟随 symlink/junction，词法 root 检查可被绕过

- 位置：`lib/routes/text.js:258–276`（`readLocalRaw`）、`:299–315`（`readLocalRange`）、`:627–650`（`contextFor`）。
- 类型：安全。
- 描述：本地读只执行 `isWithinLocalRoot(root, local)`，随后直接 `open(target, 'r')`。
- 触发条件：工作区内存在指向工作区外的符号链接或 NTFS junction。
- 影响：文本读取可越出本地工作区。
- 修复建议：复用 `lib/routes/local-bytes.js` 的 `resolveLocalRead()`，把真实路径裁决前移到所有文本读入口；写路径继续使用现有写围栏。

### P15 · 任意 `inline`/`Content-Type` 与 `/html` 允许同源活动内容执行

- 位置：`lib/routes/transfers.js:165–203`（`/download`）、`lib/routes/view.js:69–92`（`/html`）。
- 类型：安全。
- 描述：`/download` 接受调用方指定的 `type`，并允许 `inline=1`；`/html` 以 `text/html` 返回远端内容，没有 CSP sandbox。
- 触发条件：工作区内存在 HTML/SVG 等可由用户或远端进程写入的文件，用户在浏览器中打开预览。
- 影响：内容与插件 HTTP 服务同源，可能以插件权限调用本机/远端管理接口。
- 修复建议：默认对活动内容强制 `attachment`；确需内联预览时使用隔离 origin 的 CSP sandbox（至少 `sandbox; default-src 'none'`），并保留 `nosniff`。`/html` 与下载预览必须走同一个内容策略函数，不能各写一套。

### P16 · shell/subprocess 把全部合法环境变量导出到远端脚本

- 位置：`lib/patch/patch-shell.js:138–148`（`remoteScript`）、`lib/patch/patch-subprocess.js:704–732`（`buildScript`）。
- 类型：安全 / 可维护性。
- 描述：两处都遍历 `spec.env` 与 `spec.dshEnv`，凡名字合法即 `export`。
- 触发条件：上游 spec 或插件环境携带token、凭据、内部地址等不应进入远端的变量。
- 影响：秘密可能进入远端 shell 环境、子进程和命令审计；新增环境变量时默认行为是泄露而非拒绝。
- 修复建议：建立显式环境变量策略：只允许插件协议需要的变量，其余默认不导出；敏感 key 使用拒绝列表并记脱敏诊断。两条通道共用同一策略函数。

## 复用

- `lib/routes/local-bytes.js`：`resolveLocalRead()` 的会话 root + realpath 围栏。
- `lib/fs/remote-fs.js`：mounted-root、`assertFencedRealpath()`、启用/停用判定。
- `lib/routes/kit.js`：`accessRefusal()`、JSON guard、响应写入。
- `lib/core/shared.js`：路径与 shell 转义工具；环境策略应保持纯函数，便于单测。

## 改造

1. 新增一个路由级 read boundary 函数，输入 `{ owner, root, local?, remote?, alias }`，返回已完成围栏解析的目标；本机和远端分别委托现有实现。
2. `/transfer`、`/download`、`/download-tree`、`/html`、文本读与字节读全部改为调用该函数。
3. 新增内容响应策略函数，集中决定 `Content-Type`、`Content-Disposition` 与 CSP；活动内容默认下载。
4. 新增环境变量导出策略，shell 与 subprocess 共用；拒绝或跳过时只记录 key，不记录 value。
5. 所有拒绝必须在打开文件、创建暂存目录或写响应头之前发生。

## 实施步骤

1. 先写边界测试：工作区外路径、symlink/junction、mounted root 外路径、无法 realpath 的目标。
2. 改造 read resolver，并逐个迁移路由；每迁一条补一条路由测试。
3. 实现内容响应策略，覆盖 HTML/SVG/JSON/纯文本与未知类型。
4. 实现环境变量策略，覆盖 shell 与 subprocess 两条通道。
5. 做反向验证：临时绕过 read resolver，相关套件必须红；临时恢复活动内容 inline，策略测试必须红。

## 约束

- 不扩大 `allowLan` 的可信边界，不新增匿名访问。
- 不把 `assertEnabled` 当作 root 围栏；二者必须同时满足。
- 不为了支持预览而允许同源脚本执行。
- 环境变量策略不得静默丢弃协议必需变量；若清单不完整，应在测试中显式失败。

## 验收标准

- 工作区外本机路径、指向工作区外的 symlink/junction、mounted root 外远端路径在所有读接口上一致被拒绝。
- HTML/SVG 默认作为附件下载；显式预览时响应带 sandbox CSP，页面脚本不能访问插件接口。
- 未列入允许清单的环境变量不会出现在远端脚本或审计命令文本中。
- 拒绝路径不产生暂存文件、不写响应体、不记录秘密值。
- `npm run check` 全绿；更新 `SECURITY.md` 中与内容预览和环境导出有关的说明。

## 风险

- realpath 与后续打开之间存在 TOCTOU；本轮只能复用现有最强围栏，不能宣称彻底消除。需要原子打开能力的部分留到 FF/22 的存储抽象。
- 严格环境变量清单可能暴露上游额外注入变量；实施时应根据真实宿主 spec 补全清单，而不是用「全部允许」兜底。
