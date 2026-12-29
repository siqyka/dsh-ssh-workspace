/**
 * DSH remote-workspace plugin — host half.
 *
 * Publishes a `ctx.fs` serving local paths from the deployment's backend and
 * `ssh://<alias>/<abs-path>` over SFTP, so a remote folder is an ordinary DSH
 * workspace. Host builtins and `node:path` spellings are bridged too
 * (`fs-shim.js`), since session creation and workspace attach happen before
 * any agent exists. Commands travel through the patched `ctx.shell`
 * (patch-shell.js) and `ctx.subprocess` (patch-subprocess.js).
 *
 * Agent tools: ssh_workspace_hosts, ssh_workspace_mount, ssh_workspace_unmount,
 * ssh_workspace_status, ssh_workspace_exec, ssh_workspace_forward,
 * ssh_workspace_unforward.
 *
 * @module @shiqyka/dsh-ssh-workspace
 */

import { homedir } from 'node:os'
import { realpath as realpathOf } from 'node:fs/promises'

import { SshWorkspaceEngine, CommandAudit } from './engine/engine.js'
import { CommandLog, commandLogPath } from './engine/command-log.js'
import { AUDIT_CAPACITY, AUDIT_DISK_BYTES_DEFAULT } from './engine/audit-limits.js'
import { OperationJournal, operationJournalDir } from './engine/operation-journal.js'
import { RemoteFileSystem } from './fs/remote-fs.js'
import { buildPassthrough, hostReferencePathsInText } from './fs/passthrough.js'
import { PassthroughSettings } from './fs/passthrough.js'
import { ForwardManager, ReverseForwardManager, SavedForwardManager } from './forward/forward.js'
import { installShellDiscovery, ShellManager, uninstallShellDiscovery } from './surface/shell.js'
import { installRemoteFileSystem, uninstallRemoteFileSystem } from './patch/patch-fs.js'
import { installRemoteSandbox, uninstallRemoteSandbox } from './patch/patch-sandbox.js'
import { installWorkspaceFilesBridge, uninstallWorkspaceFilesBridge } from './fs/workspace-files.js'
import { installRemoteShell, uninstallRemoteShell } from './patch/patch-shell.js'
import { installRemoteSubprocess, uninstallRemoteSubprocess } from './patch/patch-subprocess.js'
import { installRemotePtc, uninstallRemotePtc } from './patch/patch-ptc.js'
import { installRemoteTerminal, uninstallRemoteTerminal } from './patch/patch-terminal.js'
import { HostDisabler } from './hosts/disable.js'
import { installBuiltinBridge, uninstallBuiltinBridge } from './fs/fs-shim.js'
import { installProjectionRelaxation, uninstallProjectionRelaxation } from './patch/patch-projection.js'
import { RemoteSkillsProvider } from './surface/remote-skills.js'
import { formatRemotePath, isInsideAnyRemoteWorkspace, isRemotePath, parseRemotePath } from './core/protocol.js'
import { extraRemoteRootsOf, installRemoteSessionDirectories, makeRemoteSessionDirectories, otherDirectoriesPromptText } from './core/mode-gate.js'
import { installSeam as installSeamOn } from './core/seams.js'
import { shapesOf } from './core/host-shapes.js'
import { emptyOwnershipSnapshot, failureReason, makeIndexRebuilder, makeSessionHeaderReader, makeWorkspaceRepublisher, reclaimOwnership } from './surface/ownership.js'
import { workspaceTools } from './surface/tools.js'
import { makeRoutes } from './routes/routes.js'
import { makeWorkspaceDomainLeaseReconciler, reconcileExtraDirLeases, syncEnvironmentRoots } from './routes/workspaces.js'
import { KINDS } from './core/diagnostics.js'
import { DEFAULT_LOCAL_TOOL_GROUPS, localToolEnabled } from './core/tool-groups.js'
import { resolveAllowLan } from './routes/kit.js'
import { requirePeer } from './core/peers.js'

/** Stable Cordis plugin name. */
export const name = 'ssh-workspace'

/**
 * Services required before the surfaces can mount. `fs` is deliberately NOT
 * listed: a profile applies its patch layer after its bundles, so the backend
 * may not exist at plugin load; it is injected on the service BODY instead
 * (see {@link apply}) and re-runs across reloads. `systemPrompt` and
 * `webServer` are optional, so the plugin works headless and in the Web GUI.
 */
export const inject = ['tools']

/** Packages whose absence removes a capability the diagnostic must name. */
const REQUIRED_PACKAGES = Object.freeze([
  { id: 'dependency:ssh2', specifier: 'ssh2', kind: 'dependency' },
  { id: 'peer:@deepseek-ai/dsh-fs', specifier: '@deepseek-ai/dsh-fs', kind: 'peer' },
  { id: 'peer:@deepseek-ai/dsh-tools', specifier: '@deepseek-ai/dsh-tools', kind: 'peer' },
  { id: 'peer:@deepseek-ai/cordis', specifier: '@deepseek-ai/cordis', kind: 'peer' },
  { id: 'peer:@deepseek-ai/dsh', specifier: '@deepseek-ai/dsh', kind: 'peer' },
])

/**
 * Probe required packages at activation so a missing peer becomes an ERROR
 * finding instead of a module-load crash with no report to read.
 */
function probeDependencyFailures () {
  const failures = []
  for (const entry of REQUIRED_PACKAGES) {
    try {
      // Only ask whether the package exists: a Host package may publish no
      // root export (e.g. @deepseek-ai/dsh exports subpaths only), and
      // requirePeer reports that as present when `presence` is set.
      requirePeer(entry.specifier, { kind: entry.kind, presence: true })
    } catch (error) {
      failures.push({
        id: entry.id,
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return failures
}

/** Relative order of the announcement section inside the tool-guidance band. */
const SECTION_ORDER = 155

/**
 * Stop scanning stored session history for `@` references once this many are
 * known: the matcher is a bounded list, and a long history cannot spend the
 * budget before a fresh message is seen.
 */
const HOST_REFERENCE_SCAN_LIMIT = 32

/** Model-facing announcement describing the remote-workspace capability. */
export const SSH_WORKSPACE_GUIDANCE = [
  '本机已安装 dsh-ssh-workspace 插件（远程工作区）：可把 SSH 主机上的目录作为 DSH 工作区。',
  '路径格式 `ssh://<主机别名>/<远端绝对路径>`（例 `ssh://myserver/home/user/project`）。',
  '该路径下 read / write / edit 经 SFTP 直接读写远端，无需同步；glob / grep 也在远端执行，返回远端路径（需远端安装 rg）。',
  '',
  '主机在「远程工作区」面板管理（~/.ssh/config 作只读回退）。主机发现、挂载/卸载/启用、状态、远端执行、持久 shell、文件传输、端口转发与反向转发均使用 `ssh_workspace_*` 工具，具体参数见各工具说明。',
  '',
  '远端工作区的关键限制：',
  '- 变更追踪（diff / 变更面板）依赖远端 git，未安装时自动关闭；文件树/预览刷新优先远端 inotifywait，缺失时自动轮询；大文件读取按块流式传输，写入采用暂存文件 + 原子替换。',
  '- 端口转发：`ssh_workspace_forward` 返回 `http://localhost:<port>`。远端应用可能校验 host/回调白名单（Vite `server.allowedHosts`、Next `allowedDevOrigins`、OAuth redirect URI 等），须放行 localhost。已存映射断线后可重开，临时隧道随连接关闭。',
  '- 会话为 `ssh://` 时，pwsh / bash 的 workdir 在远端，按 POSIX shell 语义执行；请写远端命令（如 ls / cat / grep），不要用 PowerShell 语法。workdir 传附加目录的裸 POSIX 绝对路径（如 `/srv/other`）也归会话主机执行，本机直通前缀除外；含 Windows 反斜杠的拼写（如 `ssh://box/ws\\sub`）会自动归一为 `/`。',
  '- 远端命令不受本机文件沙箱约束，以远端登录用户权限运行；`sandbox_permissions` 不适用。',
  '- `read-only` 会话会拒绝所有远端写入与命令执行（write/edit、transfer 上传、exec、shell、远端 workdir 的 bash/pwsh、远端终端等均返回说明；已开的远端终端切换后也会停止接受输入，仅控制字节（SIGINT、关闭）例外）。读取仍可用（read / glob / grep 走 SFTP）。要执行命令，请切到 `workspace-write` 或 `danger-full-access`。',
  '- 文件写入须落在已挂载工作区根或该主机 `/tmp` 内，否则 `FS_OUTSIDE_WORKSPACE`；工作区被停用时返回 `FS_PERMISSION_DENIED`（`the remote workspace is detached`），需先 `ssh_workspace_enable`。这些围栏不受扩展权限影响。',
  '- `workspace-write` 下写入还须落在本会话自己的工作区或会话附加目录（Other directories of this session）内：写未授权的兄弟目录或其他未授权的目录返回 `FS_SANDBOX_DENIED`（该主机 `/tmp` 除外）；远端命令仍以远端登录用户权限运行。',
  '- 会话附加目录只在上下文里列出完整 `ssh://` 路径，不改变会话 cwd：裸相对路径只相对会话 cwd 解析，读写附加目录请使用完整的 `ssh://<别名>/<远端绝对路径>`。',
  '- 新建、覆盖或修改远端文件（含会话附加目录与其他已挂载 SSH 主机的目录）优先用原生 write / edit / apply_patch，路径传完整 `ssh://<别名>/<远端绝对路径>`（别名可不同于会话 cwd 的主机，如 `ssh://build-host/srv/app/src/a.txt`）；不要用 `ssh_workspace_exec` 或 shell 的 `>`、`>>`、`tee`、`sed -i`、`rm` 代替文件写入或删除——shell 写入不受 `workspace-write` 目录写入围栏约束、没有版本守卫与 diff 卡片。执行命令、构建或测试才用 shell / `ssh_workspace_exec`。',
  '- 回复正文给用户提及远端文件、希望用户能点开在右侧预览时，写 Markdown 链接：链接文字写简短文件名，() 里写完整 `ssh://<别名>/<远端绝对路径>`（如 [a.txt](ssh://build-host/srv/app/src/a.txt)，路径末尾可加 `:行号` 跳行）。插件会接管 `ssh://` 链接的左键点击，按链接里的别名和路径在右侧预览打开（不同主机别名不会混淆，外观保持宿主原生链接样式）。只有非会话主机且不需点击时才用反引号包完整路径供复制；不要把 `ssh://` 当链接文字铺满正文。工具调用参数的路径规则不变，仍传完整 `ssh://` 路径。',
  '- 被停用的工作区拒绝除 SSH 连接外的一切操作（读写、列目录、变更监视、执行、终端、glob/grep/git、传输）；这不是文件不存在，用 `ssh_workspace_enable` 恢复。',
].join('\n')

/**
 * Extra model guidance appended only while local-path passthrough is enabled.
 *
 * Exported so a suite can pin the wording: this text is the only thing that
 * tells the model where passthrough stops, and a silently emptied paragraph
 * would leave it retrying a call that can never work.
 */
export const LOCAL_PASSTHROUGH_GUIDANCE = [
  '本机路径直通：聊天框上传的非图片附件在本机 `$DSH_HOME/attachments`；在 `ssh://` 会话中按本机绝对路径读取（read / node:fs），不要当作远端路径。',
  '消息中用 `@` 显式引用的本机绝对路径同样按本机读取：Windows 盘符/UNC 路径一律本机；POSIX 路径先按远端解析，远端不存在时才回退到本机同名文件，回退内容末尾附 `[ssh-workspace]` 标记。其他绝对路径仍为远端路径。',
  '需要明确读本机时，在路径前加设置中启用的本机 scheme 前缀（默认 `local:`，如 `local:/Volumes/SSD/a.md`、`local:F:\\123.txt`）；前缀表示意图、不属于路径，未启用的前缀会以 `FS_PERMISSION_DENIED` 拒绝，不会静默改为远端。',
  '直通边界：仅覆盖经 `ctx.fs` 的文件调用（宿主 write / edit / read_image、node:fs，以及 ops 预设未被替换的 read）。dsh-ops 的 inspect_local_file / read_files / glob / grep / ops_bash 会用会话 cwd 启动本机子进程，在 `ssh://` 会话必然失败（EXECUTOR_UNAVAILABLE 或 invalid workdir），这是预期行为；不要重试或用其他本机 shell 绕过。读远端用 `ssh_workspace_exec` / `ssh_workspace_shell`；读本机文件可先用 `ssh_workspace_transfer` 上传到该主机 `/tmp` 再读。',
].join('\n')

/**
 * Collect `@` host references from one message's text blocks.
 *
 * The Host inserts a picked `@` mention as ordinary prompt text — there is no
 * metadata on the filesystem call that says "this came from @". The message is
 * therefore the only place the user's intent survives, which is why the
 * matcher is fed from messages rather than guessing from the spelling alone.
 *
 */
function hostReferencesInMessage (message, options = {}) {
  if (message?.role !== 'user' || !Array.isArray(message.content)) return []
  const found = []
  for (const block of message.content) {
    if (block?.type !== 'text' || typeof block.text !== 'string') continue
    found.push(...hostReferencePathsInText(block.text, options))
  }
  return found
}

/**
 * Look up a service that may not be composed in this deployment. A throwing
 * `ctx.get(name)` and a missing property both mean "absent", so optional
 * `sessionQuery` / `sessionPersistence` degrade to "nothing to do".
 *
 * @returns {object | undefined} the service, when composed.
 */
function optionalService (ctx, name) {
  if (ctx === undefined || ctx === null) return undefined
  try {
    const viaGet = typeof ctx.get === 'function' ? ctx.get(name) : undefined
    if (viaGet !== undefined && viaGet !== null) return viaGet
  } catch { /* not injected here — fall through */ }
  try {
    return ctx[name]
  } catch {
    return undefined
  }
}

/**
 * Record every `@` host reference already present in a live session.
 *
 * A restored session's messages were written before this plugin activated, and
 * a hot reload must not forget what the user already asked for. Re-scanning the
 * derived history is cheap (user messages only) and idempotent — the matcher
 * deduplicates.
 *
 */
function recordSessionHostReferences (passthrough, session) {
  if (typeof passthrough?.addHostReference !== 'function') return
  let messages
  try {
    messages = session?.deriveMessages?.() ?? []
  } catch {
    return
  }
  // The matcher owns both the platform rule and the live scheme name, so the
  // extractor is driven by the same values the router later applies.
  const options = { platform: passthrough.platform, scheme: passthrough.scheme }
  for (const message of messages) {
    for (const spelling of hostReferencesInMessage(message, options)) passthrough.addHostReference(spelling)
  }
}

/**
 * Read the webserver's configured bind host without relying on private state.
 *
 * DSH 0.3.x exposes a public `host` getter on the WebServer service; older
 * builds only carried the value on its config object. Both reads are guarded
 * because a missing or throwing property means "unknown" rather than an
 * error — the caller then falls back to the historical loopback-only default.
 *
 * @param {object} webServer - the deployment's webServer service.
 * @returns {string | undefined} the configured bind host, when readable.
 */
function readWebServerBindHost (webServer) {
  try {
    const host = webServer?.host
    if (typeof host === 'string') return host
  } catch {
    // A getter that throws is unknown; the config fallback may still answer.
  }
  try {
    const host = webServer?.config?.host
    return typeof host === 'string' ? host : undefined
  } catch {
    // The compatibility field failed too: leave the bind host unknown.
    return undefined
  }
}

/** How often the periodic extra-directory lease sweep runs. */
const EXTRA_DIR_LEASE_SWEEP_MS = 5 * 60 * 1000

/**
 * Record one diagnostic event without ever letting the ring fail the caller.
 *
 * @param {object} engine - the engine holding the diagnostics ring.
 * @param {string} message - the sentence to keep.
 * @param {string} [kind] - one of the ring's kinds.
 */
function recordDiagnostic (engine, message, kind = KINDS.degraded) {
  try {
    engine.diagnostics?.record?.(kind, message)
  } catch {
    // The ring is a diagnostic; a ring that throws must not become the failure
    // it was describing.
  }
}

/**
 * Read-only proof that the builtin `node:fs` / `node:path` bridge the Host's
 * workspace environments depend on is live in this process.
 *
 * The Host validates an environment's `ssh://` directories through
 * `physicalDirectory` (a named `realpath` import plus `stat`), which only works
 * because `fs-shim.js` replaced those bindings. Two read-only probes cover the
 * same two dependencies: `environments.unavailable([...])` must answer `[]` for
 * a mounted root, and `realpath(root)` must answer the canonical `ssh://`
 * spelling. Nothing is written and no method is replaced: a failure is
 * REPORTED, never patched around (wrapping `setResources` could not repair it
 * anyway — the Host's own method re-runs the same failing call inside).
 *
 * @param {object} [options] - injected collaborators.
 * @param {object} [options.router] - the remote filesystem (`listRoots()`).
 * @param {object} [options.environments] - `workspaceRegistry.environments`.
 * @param {(path: string) => Promise<string>} [options.realpath] - defaults to `node:fs/promises.realpath`.
 * @returns {Promise<{verify: 'ok'|'skip'|'failed', reason?: string}>} the verdict; never throws.
 */
export async function probeEnvironmentBridge ({ router, environments, realpath } = {}) {
  let roots = []
  try { roots = (router?.listRoots?.() ?? []).filter(path => isRemotePath(path)) } catch {
    // An unreadable root list says nothing about the bridge; it is a skip.
    roots = []
  }
  if (roots.length === 0) return { verify: 'skip', reason: 'no mounted remote root to probe' }
  const root = roots[0]
  const readlink = typeof realpath === 'function' ? realpath : realpathOf
  try {
    if (typeof environments?.unavailable !== 'function') {
      return { verify: 'failed', reason: 'the workspace registry exposes no environments.unavailable to probe' }
    }
    const unavailable = await environments.unavailable([{ kind: 'dir', path: root }])
    if (!Array.isArray(unavailable)) {
      return { verify: 'failed', reason: 'environments.unavailable did not answer an array' }
    }
    if (unavailable.length !== 0) {
      return {
        verify: 'failed',
        reason: `environments.unavailable reported ${unavailable.length} unusable path(s) for the mounted root ${root}`,
      }
    }
    const resolved = await readlink(root)
    if (typeof resolved !== 'string' || !resolved.startsWith('ssh://')) {
      return {
        verify: 'failed',
        reason: `realpath(${root}) answered ${JSON.stringify(resolved)} instead of a canonical ssh:// spelling — the node:fs bridge is not live`,
      }
    }
    let resolvedCanonical
    let rootCanonical
    try {
      const resolvedParts = parseRemotePath(resolved)
      const rootParts = parseRemotePath(root)
      resolvedCanonical = resolvedParts === undefined ? undefined : formatRemotePath(resolvedParts.alias, resolvedParts.remotePath)
      rootCanonical = rootParts === undefined ? undefined : formatRemotePath(rootParts.alias, rootParts.remotePath)
    } catch {
      resolvedCanonical = undefined
      rootCanonical = undefined
    }
    if (resolvedCanonical === undefined || rootCanonical === undefined || resolvedCanonical !== rootCanonical) {
      return {
        verify: 'failed',
        reason: `realpath(${root}) answered ${resolved}, which does not name the mounted root`,
      }
    }
    return { verify: 'ok' }
  } catch (error) {
    return { verify: 'failed', reason: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Mount the SSH workspace engine, the `ctx.fs` router, and the agent tools.
 *
 * @param {boolean} [config.enabled] - master switch (default true).
 * @param {string[]|false} [config.localPassthrough] - local absolute prefixes
 *   that keep their local meaning inside an `ssh://` session. Defaults to
 *   `['$DSH_HOME/attachments', '$DSH_HOME/plugins']`; `false` or `[]` disables
 *   passthrough. The whole `$DSH_HOME` root is refused (host store and SSH key).
 * @param {string} [config.localPassthroughScheme] - scheme for an explicit host
 *   path (default `local`, e.g. `local:/Volumes/SSD/a.md`); `ssh` is reserved.
 *   Only the FIRST default — once the panel saves a value the store wins.
 * @param {boolean} [config.localPassthroughFallback] - whether a bare
 *   `@`-mentioned POSIX path may fall back to the host copy after the remote
 *   side reports it absent (default false). Same first-default rule.
 * @param {boolean} [config.allowLan] - serve the browser half to LAN clients.
 *   Three states: explicit `true` / `false` wins; when unset it follows the
 *   webserver bind address (a concrete non-loopback interface address or a
 *   wildcard `0.0.0.0` / `::` enables it, a loopback bind or an unreadable
 *   bind address keeps the loopback fence). See {@link resolveAllowLan}. When
 *   enabled, the HTTP routes accept private-network remote addresses and
 *   require `Host` to name one of this machine's addresses on the listening
 *   port (or a configured `allowedHosts` value), keeping the DNS-rebinding
 *   fence.
 * @param {string[]} [config.allowedHosts] - extra `Host` header values accepted
 *   beside the machine's own addresses (with `allowLan`).
 * @param {object} [config.engine] - connection tuning overrides:
 *   `idleTimeoutMs`, `connectTimeoutMs`, `keepaliveIntervalMs`, `keepaliveCountMax`,
 *   `sweepIntervalMs`, `sftpOpenTimeoutMs`, `sftpOperationTimeoutMs`,
 *   and `reconnect` (background-retry policy, or `false`);
 *   see {@link SshWorkspaceEngine}.
 * @param {number} [config.transferConcurrency] - parallel chunks per
 *   single-file transfer, clamped to 1–4 (default 1, the serial path).
 * @param {string[]} [config.remoteUserSkillDirs] - extra remote skill
 *   directories, relative to the host user's HOME (default `[]`). Only read
 *   when `remoteSkills` is enabled and the host passes its allow-list. Each
 *   entry must be a non-empty relative directory; absolute paths, `..`
 *   segments, wildcards and control characters are dropped with a warning.
 *   HOME is probed read-only (`printf '%s' "$HOME"`) per host and cached; a
 *   failed probe just skips the user roots and is diagnosed, the workspace
 *   roots keep working, and the read fence never widens beyond the configured
 *   directories themselves.
 */
export function apply (ctx, config = {}) {
  if (config.enabled === false) return
  const dependencyFailures = probeDependencyFailures()

  // Built once per plugin activation and passed to every installed seam below;
  // a reload updates the live matcher instead of keeping stale prefixes.
  const passthrough = buildPassthrough(config.localPassthrough, {
    env: process.env,
    home: homedir(),
    scheme: config.localPassthroughScheme,
    remoteMissFallback: config.localPassthroughFallback === true,
    warn: message => ctx.logger?.warn?.(message),
  })
  if (passthrough.enabled) {
    ctx.logger?.info?.(`ssh-workspace: local passthrough enabled for ${passthrough.prefixes.join(', ')}`)
  }

  const engine = new SshWorkspaceEngine({
    logger: ctx.logger,
    ...(config.engine ?? {}),
    ...(config.transferConcurrency === undefined ? {} : { transferConcurrency: config.transferConcurrency }),
  })
  engine.dependencyFailures = dependencyFailures
  for (const failure of dependencyFailures) ctx.logger?.warn?.(`ssh-workspace: ${failure.detail}`)
  let fsCleanupInstalled = false

  // The command audit outlives a restart. The ring is seeded from the retention
  // the store holds, the file fills it, and every later change schedules one
  // debounced append into rotated JSONL segments (see command-log.js for the
  // bounds). Kept in
  // scope because the panel can change the retention and because disposal must
  // flush the last rows instead of losing them with the timer.
  const commandAudit = engine.audit ?? new CommandAudit()
  const stateHome = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME !== '' ? process.env.DSH_HOME : homedir() + '/.dsh'
  let auditSettings = { retention: AUDIT_CAPACITY, diskBytes: AUDIT_DISK_BYTES_DEFAULT }
  try {
    const stored = engine.store?.entryStore?.audit?.()
    if (stored !== undefined) auditSettings = { ...auditSettings, ...stored }
  } catch (error) {
    ctx.logger?.warn?.(`ssh-workspace: could not read the audit settings: ${error instanceof Error ? error.message : String(error)}`)
  }
  const commandLog = new CommandLog({
    file: commandLogPath(stateHome),
    audit: commandAudit,
    logger: ctx.logger,
    diagnostics: engine.diagnostics,
    retention: auditSettings.retention,
    diskBytes: auditSettings.diskBytes,
  })
  const operations = new OperationJournal({ dir: operationJournalDir(stateHome), logger: ctx.logger })
  try {
    const recovered = operations.recover()
    if (recovered > 0) {
      ctx.logger?.warn?.(`ssh-workspace: recovered ${recovered} filesystem operation(s) whose outcome is unknown`)
    }
  } catch (error) {
    ctx.logger?.warn?.(`ssh-workspace: could not recover the operation journal: ${error instanceof Error ? error.message : String(error)}`)
  }
  engine.operations = operations
  try {
    commandAudit.setCapacity(auditSettings.retention)
    const restored = commandAudit.restore(commandLog.load())
    if (restored > 0) ctx.logger?.info?.(`ssh-workspace: restored ${restored} command audit entr${restored === 1 ? 'y' : 'ies'}`)
  } catch (error) {
    ctx.logger?.warn?.(`ssh-workspace: could not restore the command log: ${error instanceof Error ? error.message : String(error)}`)
  }
  engine.audit = commandAudit
  engine.commandLog = commandLog
  commandAudit.onChange = (entry) => {
    if (entry === undefined) commandLog.trimNow()
    else commandLog.enqueue(entry)
  }

  // The fs seam owns the ordered teardown when it exists (bridges and
  // consumers must close before the pool). This fallback is what covers a
  // composition where `fs` never mounted or its install failed: without it the
  // engine and its debounced audit writer outlived the activation.
  ctx.effect(() => () => {
    if (fsCleanupInstalled) return
    commandLog.dispose()
    engine.dispose()
  }, 'ssh-workspace: engine fallback cleanup')

  /**
   * Install one Host seam, and record what happened. Four fates:
   * `absent` (service not mounted), `installed`, `failed` (a throw, recorded
   * for `diagnose()` and degraded to `undefined`), or a shape mismatch —
   * `lib/core/host-shapes.js` names each shape and {@link installSeamOn}
   * refuses the install when a probe says the shape is not what this plugin
   * was written against. A throw never escapes the `ctx.inject` callback.
   *
   * @param {string} absent - one sentence for "this composition does not have it".
   * @param {object} [options.resolve] - `ctx.get` for the scope the seam is
   *   installed into; the shape probes read services through it.
   * @param {string[]} [options.shapes] - overrides the table's `seam` lookup.
   * @param {() => void} [options.onFailedInstall] - cleanup after a throw.
   * @returns {object|undefined} the router, or undefined when nothing was installed.
   */
  const installSeam = (id, absent, install, options = {}) => installSeamOn({
    engine,
    logger: ctx.logger,
    id,
    absent,
    install,
    shapes: options.shapes ?? shapesOf(id),
    resolve: options.resolve,
    onFailedInstall: options.onFailedInstall,
  })

  // The detached-workspace list is loaded up front, not in the registry
  // injection below: the shell, subprocess and terminal halves never wait for
  // the registry, and a workspace that stays runnable until a later activation
  // step would be "off" only in the file panel.
  let detachedWorkspaces = []
  try {
    detachedWorkspaces = engine.store.entryStore.workspaces().disabled
    engine.setDisabledWorkspaces(detachedWorkspaces)
  } catch (error) {
    ctx.logger?.warn?.(`ssh-workspace: could not read the detached-workspace list: ${error instanceof Error ? error.message : String(error)}`)
  }
  // Secrets written by older versions sit in the shared store as plaintext;
  // move them into the encrypted section once, best-effort, so a store this
  // plugin cannot understand is left alone instead of clobbered.
  try {
    const encrypted = engine.store.entryStore.encryptStoredSecrets()
    if (encrypted > 0) {
      ctx.logger?.info?.(`ssh-workspace: encrypted ${encrypted} host secret(s) that were still stored in plaintext`)
    }
  } catch (error) {
    ctx.logger?.warn?.(`ssh-workspace: could not encrypt stored host secrets: ${error instanceof Error ? error.message : String(error)}`)
  }
  // The two editable passthrough settings. Configuration is only the FIRST
  // default: once the panel has saved a value the store is the truth, so a
  // restart or a reload keeps the user's choice instead of silently snapping
  // back to whatever the profile row happens to say.
  const passthroughSettings = new PassthroughSettings({
    store: engine.store.entryStore,
    matcher: passthrough,
    defaults: {
      scheme: config.localPassthroughScheme,
      remoteMissFallback: config.localPassthroughFallback === true,
    },
    logger: ctx.logger,
  })
  // Applied before any seam is installed below, so the very first filesystem
  // call already sees the saved values.
  const appliedPassthrough = passthroughSettings.activate()
  if (passthrough.enabled) {
    ctx.logger?.info?.(`ssh-workspace: local scheme "${appliedPassthrough.scheme}:", remote-miss fallback ${appliedPassthrough.remoteMissFallback ? 'on' : 'off'}`)
  }

  // Local listeners mapped to remote ports ride the pooled connections; their
  // lifecycle follows the engine (see forward.js). The saved half sits on top:
  // the store holds which mappings the user wants, and this manager joins that
  // intent onto the listeners that actually exist.
  const forwards = new ForwardManager({ engine, logger: ctx.logger })
  const savedForwards = new SavedForwardManager({ forwards, store: engine.store.entryStore, logger: ctx.logger })
  forwards.onClosed = (entry, reason) => { savedForwards.noteClosed(entry, reason) }
  // Reverse tunnels (`ssh -R`) get their own manager for one structural reason:
  // their listeners live on the REMOTE host, so they are server-side state that
  // must be cancelled explicitly rather than a socket that goes away with the
  // process. Folding them into ForwardManager would make every teardown path
  // branch on which kind of listener it is holding.
  const reverseForwards = new ReverseForwardManager({ engine, logger: ctx.logger })
  // A background reconnect has to put back what the dead socket took with it.
  // The filesystem seam and the shells recover on first use (they re-acquire),
  // but a saved tunnel's listener was torn down by the close, so without this
  // its "enabled" intent would sit there with no listener and no reason.
  engine.onReconnected = (alias) => {
    if (typeof savedForwards.reopenEnabled !== 'function') return
    savedForwards.reopenEnabled(alias).catch((error) => {
      ctx.logger?.warn?.(`ssh-workspace: could not restore port forwards for ${alias} after reconnecting: ${error instanceof Error ? error.message : String(error)}`)
    })
    // A reverse tunnel died with the socket that carried its remote listener.
    // There is nothing to reopen automatically — the remote port may now belong
    // to something else, and silently claiming it back would be worse than
    // saying it is gone — so the row is torn down instead of left asserting a
    // forward that no longer exists.
    reverseForwards.closeForAlias(alias, 'SSH connection closed')
  }
  // A saved tunnel's listener dies with its connection, so after the drop its
  // `holds` no longer pins anything — but its intent is still "on", and that is
  // what makes the host worth redialing. Without this the background loop would
  // give up on exactly the host whose tunnels the user expects it to restore.
  engine.addWantedCheck(alias => savedForwards.hasEnabled(alias))
  // A host the user switched on is "wanted" (redial after a drop) AND exempt
  // from the idle sweep (a boot-restored connection must not be reclaimed after
  // thirty quiet minutes). Both read the persisted intent, never a cached copy.
  const intentStore = engine.store.entryStore
  const hasHostIntent = (alias) => {
    try {
      return intentStore?.autoConnectHosts?.().includes(alias) === true
    } catch {
      return false
    }
  }
  engine.addWantedCheck(hasHostIntent)
  engine.addKeepAliveCheck(hasHostIntent)
  // Persistent remote shells hold their own connections and keep their state;
  // they close with the plugin.
  const shells = new ShellManager({ engine, logger: ctx.logger })

  // The host power switch, and the set of hosts it has already switched off.
  // Seeded BEFORE any seam connects: a host the user switched off must not be
  // dialed by the boot auto-connect restore, and the gate is what refuses it.
  try {
    const entryStore = engine.store.entryStore
    const disabled = new Set(entryStore.load()
      .filter(entry => entry.enabled === false)
      .map(entry => entry.alias))
    // ~/.ssh/config hosts keep their switch state in a list instead of a flag.
    for (const alias of entryStore.disabledAliases()) disabled.add(alias)
    engine.setDisabledHosts([...disabled])
  } catch (error) {
    ctx.logger?.warn?.(`ssh-workspace: could not read the switched-off hosts: ${error instanceof Error ? error.message : String(error)}`)
  }
  // The terminal router is built lazily by the `subprocess` injection below;
  // the switch resolves it through this getter rather than capturing a value
  // that does not exist yet (and must keep working if it never appears).
  let terminalRouterRef
  const hostDisabler = new HostDisabler({
    engine,
    store: engine.store.entryStore,
    shells,
    forwards,
    savedForwards,
    reverseForwards,
    watches: () => router?.watchRegistry,
    terminals: () => terminalRouterRef,
    logger: ctx.logger,
  })

  // `@` mentions the user typed are ordinary prompt text by the time the model
  // calls `read`, so the intent is recovered from the message log: a restored
  // session is scanned once at creation, and every later user message is folded
  // in as it is appended. Without this a drive-letter path the user explicitly
  // referenced would stay remote and fail over SFTP (the ENOENT this covers).
  if (passthrough.enabled) {
    const noteSession = (session) => {
      if (passthrough.hostReferences.length > HOST_REFERENCE_SCAN_LIMIT) return
      recordSessionHostReferences(passthrough, session)
    }
    ctx.on('session/created', session => { noteSession(session) }, { global: true })
    ctx.on('session/event', (session, event) => {
      if (event?.type !== 'user/message') return
      const options = { platform: passthrough.platform, scheme: passthrough.scheme }
      for (const spelling of hostReferencesInMessage(event.data, options)) passthrough.addHostReference(spelling)
    }, { global: true })
    try {
      for (const session of ctx.sessions?.list?.() ?? []) noteSession(session)
    } catch (error) {
      ctx.logger?.warn?.(`ssh-workspace: could not scan existing sessions for @ references: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // Both contributions follow the viewing session, even with local and SSH
  // agents running together. The live projection can supersede the initial cwd.
  const inSshWorkspace = session => {
    if (!session) return false
    let cwd
    try {
      cwd = optionalService(ctx, 'workingDirectory')?.get?.(session)
    } catch { /* projection unavailable, use the session header */ }
    if (typeof cwd !== 'string') cwd = session.header?.cwd
    try {
      return parseRemotePath(cwd) !== undefined
    } catch {
      // Ignore incomplete ssh:// paths during session setup.
      return false
    }
  }

  // Local sessions read the enabled tool groups live from the host store, so a
  // panel toggle applies on the next tool listing without reloading the plugin.
  // Unreadable preferences fall back to the default: every group off.
  const localToolGroupsOf = () => {
    try {
      const store = engine.store?.entryStore
      if (typeof store?.preferences === 'function') return store.preferences().localToolGroups
    } catch { /* unreadable preferences keep every group off */ }
    return DEFAULT_LOCAL_TOOL_GROUPS
  }

  if (config.announceToAgent === true) {
    try {
      const systemPrompt = ctx.get('systemPrompt')
      if (systemPrompt) {
        ctx.effect(
          () => systemPrompt.section({
            name: 'plugin:dsh-ssh-workspace',
            order: SECTION_ORDER,
            text: ({ session, scope }) => {
              if (!inSshWorkspace(session ?? scope?.session)) return ''
              return passthrough.enabled
                ? `${SSH_WORKSPACE_GUIDANCE}\n\n${LOCAL_PASSTHROUGH_GUIDANCE}`
                : SSH_WORKSPACE_GUIDANCE
            },
          }),
          'ssh-workspace: guidance',
        )
      }
    } catch {
      // systemPrompt not available, skip guidance
    }
  }

  /**
   * The router installed onto the live `ctx.fs`, shared with the route half.
   *
   * @type {import('./fs/remote-fs.js').RemoteFileSystem | undefined}
   */
  let router

  /**
   * Take over the live `ctx.fs` once it exists.
   *
   * @param {import('@deepseek-ai/cordis').Context} scoped - the context the
   *   injected service body runs in (owns the effects below).
   */
  const install = (scoped) => {
    // The deployment already mounted its own local backend under this name, so
    // the remote methods are installed onto that ONE live instance rather than
    // re-provided (Cordis refuses a second provide('fs')).
    router = installSeam(
      'PATCH-fs',
      'ctx.fs is not mounted in this composition; the remote workspace cannot be served',
      () => installRemoteFileSystem(scoped, { engine, passthrough }, RemoteFileSystem),
      {
        resolve: (service) => scoped.get(service),
        onFailedInstall: () => { uninstallRemoteFileSystem(scoped.get('fs')) },
      },
    )
    if (router === undefined) {
      scoped.logger?.warn?.('ssh-workspace: the remote workspace cannot be served')
      return
    }
    engine.attachFileSystem(router)

    // The Host's own builtin calls do not travel through `ctx.fs`, and several
    // run on a new session's cwd before its agent exists — the Session
    // controller's `mkdir`, the Workspace registry's `realpath`/`stat`, and the
    // Session service's `path.isAbsolute` header check — so both builtins are
    // bridged for `ssh://` targets too.
    installBuiltinBridge({ engine, router, logger: scoped.logger, passthrough })

    scoped.effect(() => {
      fsCleanupInstalled = true
      return () => {
        // Drop the patch before the engine goes away so a late call cannot reach a
        // disposed connection pool; shells and forwards close first among the
        // engine's consumers so their channels are gone before the connections drop.
        uninstallBuiltinBridge()
        uninstallRemoteFileSystem(scoped.get('fs'))
        shells.dispose()
        // Before `engine.dispose()` and before the pool drops: a reverse forward
        // must send its cancel request while the connection can still carry it,
        // or the remote host keeps the port bound until the whole session ends.
        reverseForwards.dispose()
        forwards.dispose()
        // Before the engine: the last rows are in the ring, not yet on disk, and
        // the debounce timer dies with the process.
        commandLog.dispose()
        engine.dispose()
        fsCleanupInstalled = false
      }
    }, 'ssh-workspace: fs patch')

    scoped.effect(
      () => {
        const tools = workspaceTools(ctx, engine, router, forwards, shells, reverseForwards, remoteSkills)
        // DSH 0.3 queries the registry for both declaration and dispatch.
        if (typeof ctx.tools.include === 'function') {
          const byName = new Map(tools.map(tool => [tool.name, tool]))
          // DSH's unscoped view lists every registered tool: restriction
          // allow-lists, tool order and include-time conflict checks read it.
          // A viewing scope (an Agent) in an ssh:// session gets every tool;
          // a local viewing scope gets exactly the groups the user enabled.
          const visibleTo = (name, scope, groups) => {
            if (scope === undefined || inSshWorkspace(scope?.session)) return true
            return localToolEnabled(name, groups)
          }
          return ctx.tools.include({
            getAll (scope) {
              if (scope === undefined) return tools
              const groups = localToolGroupsOf()
              return tools.filter(tool => visibleTo(tool.name, scope, groups))
            },
            get (name, scope) {
              const tool = byName.get(name)
              return tool && visibleTo(name, scope, localToolGroupsOf()) ? tool : undefined
            },
          })
        }

        // DSH 0.2.2 resolves conditions per step. Earlier registries ignore
        // register's second argument, so restrict inherited tools per agent.
        const whenFor = name => ({ agent }) => {
          if (agent === undefined || agent === null) return false
          return inSshWorkspace(agent.session) || localToolEnabled(name, localToolGroupsOf())
        }
        const installed = tools.map(tool => ctx.tools.register(tool, { when: whenFor(tool.name) }))
        if (typeof ctx.tools.resolve !== 'function') {
          // DSH <= 0.2.1 has no per-step condition: a local agent keeps its
          // mask for life (a later cwd switch is not followed on these hosts).
          // These hosts validate every denied name against the global
          // registrations, and agent/created listeners are serial — a throw
          // here would fail agent creation. Deny only names registered now,
          // and cover both later agents and those already live at install.
          const names = tools.map(tool => tool.name)
          const restricted = new WeakSet()
          const restrictLocal = agent => {
            if (agent === undefined || agent === null || restricted.has(agent) || inSshWorkspace(agent.session)) return
            let agentTools
            try { agentTools = agent.ctx?.get?.('tools') } catch { agentTools = undefined }
            if (typeof agentTools?.restrict !== 'function') return
            const groups = localToolGroupsOf()
            const deny = names.filter(name => {
              if (localToolEnabled(name, groups)) return false
              try { return ctx.tools.get(name) !== undefined } catch { return false }
            })
            if (deny.length === 0) return
            try {
              agentTools.restrict({ deny })
              restricted.add(agent)
            } catch (error) {
              ctx.logger?.warn?.(`ssh-workspace: could not hide the SSH tools from a local agent: ${error instanceof Error ? error.message : String(error)}`)
            }
          }
          installed.push(scoped.on('agent/created', ({ agent }) => { restrictLocal(agent) }))
          try {
            for (const agent of optionalService(ctx, 'agents')?.list?.() ?? []) restrictLocal(agent)
          } catch { /* no agent registry in this composition */ }
        }
        return () => { for (const dispose of installed) dispose() }
      },
      'ssh-workspace: tools',
    )
  }

  // Opening saved tunnels at startup is opt-in (the `autoStart` preference in
  // the store, written by the panel). It runs on a later tick and never throws:
  // an unreachable host must not delay or fail the plugin's own activation, and
  // a mapping that cannot bind is reported in the panel like any other failure
  // rather than taking the profile down.
  const startSavedForwards = () => {
    setTimeout(() => {
      savedForwards.autoStart().catch((error) => {
        ctx.logger?.warn?.(`ssh-workspace: could not auto-open saved port forwards: ${error instanceof Error ? error.message : String(error)}`)
      })
    }, 0)
  }
  startSavedForwards()

  // Reconnect the hosts the user switched on. Runs on a later tick, serially,
  // and never throws — exactly like saved-tunnel auto-start: an unreachable host
  // must not delay plugin activation, and one failure must not stop the rest.
  // Deliberately `acquire` (not the scheduler's `retryNow`): `retryNow` runs the
  // restore hook, which would re-open saved tunnels even when the panel's
  // "auto-open tunnels" preference is off. A host being connected and its
  // tunnels being restored are two separate choices.
  const restoreAutoConnect = () => {
    setTimeout(() => {
      let aliases = []
      try {
        aliases = intentStore?.autoConnectHosts?.() ?? []
      } catch { /* an unreadable store restores nothing */ }
      if (aliases.length === 0) return
      for (const alias of aliases) engine.autoConnectPending.add(alias)
      ;(async () => {
        let connected = 0
        for (const alias of aliases) {
          // The list was captured at pass start; a host switched off behind a
          // slow earlier dial must not be connected by this pass.
          if (!hasHostIntent(alias)) {
            engine.autoConnectPending.delete(alias)
            continue
          }
          try {
            await engine.acquire(alias)
            connected += 1
          } catch (error) {
            // A fatal descriptor error arms no background loop; record a
            // diagnostic so the host does not silently never come back. The
            // reconnect loop handles retryable failures via acquire's noteLost.
            try {
              engine.diagnostics?.record?.('reconnect', `could not reconnect ${alias} on startup: ${error instanceof Error ? error.message : String(error)}`, { alias })
            } catch { /* diagnostics must never fail the restore */ }
          } finally {
            engine.autoConnectPending.delete(alias)
          }
        }
        if (connected > 0) {
          ctx.logger?.info?.(`ssh-workspace: reconnected ${connected} host(s) the user had switched on`)
        }
      })().catch((error) => {
        ctx.logger?.warn?.(`ssh-workspace: auto-connect restore failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    }, 0)
  }
  restoreAutoConnect()

  // Remote skill discovery is registered unconditionally and is DISABLED unless
  // the profile opts in: a provider that does not exist cannot be enabled from
  // the panel later, while a provider that exists and answers nothing costs one
  // branch per lookup. `skills` is optional, so this is its own injection rather
  // than part of `install`: a headless composition without the registry must
  // still serve the filesystem seam.
  //
  // Built BEFORE the `fs` injection below: `install` runs synchronously when the
  // backend is already mounted, and it hands this instance to the tools.
  const remoteSkills = new RemoteSkillsProvider({
    engine: () => engine,
    roots: () => router?.listRoots?.() ?? [],
    config: config.remoteSkills,
    userDirs: config.remoteUserSkillDirs,
    logger: ctx.logger,
    diagnostics: engine.diagnostics,
  })
  // `ctx.inject` runs `install` immediately when `fs` is already available and
  // otherwise as soon as it is provided — which is what makes the takeover
  // independent of where this plugin sits relative to the backend in the
  // profile's entry list.
  ctx.inject(['fs'], install)

  ctx.inject(['skills'], (scoped) => {
    try {
      scoped.skills.registerProvider((registration) => {
        remoteSkills.attach(registration)
        return remoteSkills
      })
    } catch (error) {
      // A Host without the provider registry, or with a different signature, is
      // a deployment fact rather than a failure of this plugin: the remote
      // workspace keeps working and the feature is simply absent.
      scoped.logger?.warn?.('ssh-workspace: remote skills are not registered: ' + (error instanceof Error ? error.message : String(error)))
      return
    }
    // The registration's own abort signal is the Host's to fire; clearing the
    // cache here is the part this plugin owns.
    scoped.effect(() => () => { remoteSkills.invalidate() }, 'ssh-workspace: remote skills')
  })

  // ┌─ UPSTREAM WORKAROUND #1 — delete this block when upstream fixes it ──────
  // │ Reading a STORED session's history re-validates every projection value,
  // │ and the unit carrying a session's directory captured `path.isAbsolute` as
  // │ a VALUE before this plugin could patch it — so an `ssh://` cwd fails its
  // │ schema and the browser reports "历史加载失败". Relaxing that one schema
  // │ makes those sessions openable again.
  // │
  // │ Upstream fix (one line, in @deepseek-ai/dsh-working-directory lib/index.js):
  // │   refine(isAbsolute)  →  refine((value) => isAbsolute(value))
  // │
  // │ Removal: delete this block, lib/patch-projection.js, the two
  // │ projection-*-smoke suites, and docs/upstream-workarounds.md.
  // │ Retirement is automatic: `installProjectionRelaxation` probes the schema
  // │ and, once it accepts an ssh:// value, patches nothing and reports
  // │ `probe: 'fixed'` in ssh_workspace_status → upstreamWorkarounds (or an
  // │ `upstream` event). tests/routes/projection-real-smoke.mjs goes RED on that
  // │ release. Manual check: restart with
  // │ DSH_SSH_WORKSPACE_DISABLE_UPSTREAM_WORKAROUNDS=1 and open a stored
  // │ ssh:// session — if it loads, the workaround is obsolete.
  // │ Runbook: docs/upstream-workarounds.md · id: UPSTREAM-1-working-directory-isAbsolute
  // └──────────────────────────────────────────────────────────────────────────
  ctx.inject(['sessionProjections'], (scoped) => {
    const installed = installProjectionRelaxation(scoped, { logger: scoped.logger })
    if (installed === undefined) {
      scoped.logger?.warn?.('ssh-workspace: sessionProjections was not available; stored ssh:// sessions may fail to load')
      return
    }
    // The verdict has to land somewhere a user can reach. `ctx.logger` cannot
    // carry it (no console exporter; debug is below every level), so it goes on
    // the engine, which serves it through the status tool and the panel route.
    engine.noteUpstreamWorkaround(installed.id, { probe: installed.probe, detail: installed.detail })
    scoped.effect(() => () => { uninstallProjectionRelaxation(scoped) }, 'ssh-workspace: projection schema')
  })

  // Every command path runs the LOCAL sandbox provider's `confine()` before it
  // reaches the seam patched below — and that provider resolves
  // `policy.workspaceRoot` as a HOST path, while `sandboxPolicy.resolve()`
  // returns a remote session's `ssh://` spelling verbatim. On Windows the ACL
  // provider then realpaths that spelling and fails closed with
  // "workspace and temp directory resolution failed", so no remote command
  // ever starts. Installing here rewrites only the host paths in the policy
  // (see patch-sandbox.js) and leaves the remote spelling — and every mode
  // gate that compares against it — untouched.
  ctx.inject(['sandbox'], (scoped) => {
    const sandboxRouter = installSeam(
      'PATCH-sandbox',
      'ctx.sandbox is not mounted in this composition; there is no provider to localize, and nothing to fix',
      () => installRemoteSandbox(scoped, { logger: scoped.logger }),
      {
        resolve: (service) => scoped.get(service),
        onFailedInstall: () => { uninstallRemoteSandbox(scoped.get('sandbox')) },
      },
    )
    if (sandboxRouter === undefined) {
      scoped.logger?.info?.('ssh-workspace: workspace-root localization for remote sessions is not installed')
      return
    }
    scoped.effect(() => () => { uninstallRemoteSandbox(scoped.get('sandbox')) }, 'ssh-workspace: sandbox patch')
  })

  // The sidebar's native file tree and `dsh-resource://file/session/...` readers
  // call `ctx.workspaceFiles` with `location.path` from `workingDirectory` —
  // `ssh://...` for a remote session. Upstream's authorizer only accepts local
  // POSIX / drive absolute paths and refuses `ssh://` with "path must be an
  // absolute path". This bridge handles `ssh://` locations through `ctx.fs` and
  // passes every other location through untouched (see fs/workspace-files.js).
  // `inject` on both services guarantees `workspaceFiles` exists even when it
  // activates after `fs`, and re-runs cleanly on service reload.
  ctx.inject(['fs', 'workspaceFiles'], (scoped) => {
    const getWorkspaceFiles = () => {
      try { return scoped.get('workspaceFiles') } catch { return undefined }
    }
    const bridge = installSeam(
      'PATCH-workspace-files',
      'ctx.workspaceFiles is not mounted in this composition; native file API calls for ssh:// locations are unavailable',
      () => installWorkspaceFilesBridge(scoped),
      {
        resolve: (service) => service === 'workspaceFiles' ? getWorkspaceFiles() : scoped.get(service),
        onFailedInstall: () => { uninstallWorkspaceFilesBridge(getWorkspaceFiles()) },
      },
    )
    if (bridge === undefined) return
    scoped.effect(() => () => { uninstallWorkspaceFilesBridge(getWorkspaceFiles()) }, 'ssh-workspace: workspaceFiles ssh:// bridge')
  })

  // The shell seam allows ONE executor per context and the deployment's local
  // executor is already mounted, so the remote half is installed onto that
  // live instance too (see patch-shell.js): a spec whose workdir names an
  // `ssh://` target — or a bare POSIX absolute path under a remote session,
  // minus trees the local passthrough claims — runs on the host; everything
  // else goes through the original local executor unchanged.
  ctx.inject(['shell'], (scoped) => {
    const shellRouter = installSeam(
      'PATCH-shell',
      'ctx.shell is not mounted in this composition; remote command execution is disabled',
      () => installRemoteShell(scoped, { engine, logger: scoped.logger, passthrough }),
      {
        resolve: (service) => scoped.get(service),
        onFailedInstall: () => { uninstallRemoteShell(scoped.get('shell')) },
      },
    )
    if (shellRouter === undefined) {
      scoped.logger?.warn?.('ssh-workspace: remote command execution is disabled')
      return
    }
    scoped.effect(() => () => { uninstallRemoteShell(scoped.get('shell')) }, 'ssh-workspace: shell patch')
  })

  // The file tools' helpers spawn short-lived child processes through
  // ctx.subprocess, and two of them can legitimately carry a remote workspace
  // as cwd — the search tool's ripgrep and the change tracker's git. The
  // remote half is installed onto that live service the same way (see
  // patch-subprocess.js): specs whose cwd is an `ssh://` target run on the
  // remote machine, everything else through the original spawn unchanged.
  ctx.inject(['subprocess'], (scoped) => {
    const subprocessRouter = installSeam(
      'PATCH-subprocess',
      'ctx.subprocess is not mounted in this composition; remote glob/grep and git support are disabled',
      () => installRemoteSubprocess(scoped, { engine, logger: scoped.logger }),
      {
        resolve: (service) => scoped.get(service),
        onFailedInstall: () => { uninstallRemoteSubprocess(scoped.get('subprocess')) },
      },
    )
    if (subprocessRouter === undefined) {
      scoped.logger?.warn?.('ssh-workspace: remote glob/grep and git support are disabled')
      return
    }
    scoped.effect(() => () => { uninstallRemoteSubprocess(scoped.get('subprocess')) }, 'ssh-workspace: subprocess patch')
  })

  // Programmatic tool calling runs a small Node worker on the HOST and hands
  // it the session's working directory, so a remote session gives it an
  // `ssh://` spelling: the subprocess bridge refuses a non-git executable there,
  // and the worker could never chdir into the spelling anyway. Localizing the
  // spec's cwd (see patch-ptc.js) is the one point both the spawn and every
  // evaluation read from; the tools the program calls still run remotely.
  ctx.inject(['ptcRuntime'], (scoped) => {
    const ptcRouter = installSeam(
      'PATCH-ptc',
      'ctx.ptcRuntime is not mounted in this composition; program execution for remote sessions is not localized',
      () => installRemotePtc(scoped, { logger: scoped.logger }),
      {
        resolve: (service) => scoped.get(service),
        onFailedInstall: () => { uninstallRemotePtc(scoped.get('ptcRuntime')) },
      },
    )
    if (ptcRouter === undefined) {
      scoped.logger?.info?.('ssh-workspace: program execution for remote sessions is not localized')
      return
    }
    scoped.effect(() => () => { uninstallRemotePtc(scoped.get('ptcRuntime')) }, 'ssh-workspace: ptc patch')
  })

  // A persistent terminal is the same seam one layer up: the harness's terminal
  // backend asks `ctx.subprocess.spawnTerminal` for a PTY, which is a LOCAL
  // primitive. Without this, a persistent shell whose cwd is an ssh:// workspace
  // either fails or starts a local shell against a path that only exists on the
  // host. Installing here makes the harness's own terminal tools work remotely.
  ctx.inject(['subprocess'], (scoped) => {
    const terminalRouter = installSeam(
      'PATCH-terminal',
      'ctx.subprocess is not mounted in this composition; remote terminals are disabled',
      () => installRemoteTerminal(scoped, { engine, logger: scoped.logger }),
      {
        resolve: (service) => scoped.get(service),
        onFailedInstall: () => { uninstallRemoteTerminal(scoped.get('subprocess')) },
      },
    )
    if (terminalRouter === undefined) {
      scoped.logger?.warn?.('ssh-workspace: remote terminals are disabled')
      return
    }
    // The host switch closes these when a host is switched off; without this
    // the getter would answer undefined and only the gate would be left.
    terminalRouterRef = terminalRouter
    scoped.effect(() => () => { uninstallRemoteTerminal(scoped.get('subprocess')) }, 'ssh-workspace: terminal patch')
  })

  // The picker half of the same story. `terminalController.shells()` enumerates
  // shells through `subprocess.resolveExecutable`, which this plugin does NOT
  // wrap — so a remote workspace offered local paths, and a shell only the host
  // has could never be selected. Answer ssh:// sessions from the host instead.
  //
  // Separate `inject` on purpose: only `terminalController` (the service being
  // patched) and `workingDirectory` (the ssh:// test) are needed. Discovery goes
  // through `engine.exec`, so declaring `subprocess` would delay this install
  // behind a service it never touches.
  ctx.inject(['terminalController', 'workingDirectory'], (pickerCtx) => {
    const shells = installSeam(
      'PATCH-shell-discovery',
      'ctx.terminalController is not mounted in this composition; the shell picker stays local',
      () => installShellDiscovery(pickerCtx, { engine, logger: pickerCtx.logger }),
      {
        resolve: (service) => pickerCtx.get(service),
        onFailedInstall: () => { uninstallShellDiscovery(pickerCtx.get('terminalController')) },
      },
    )
    if (shells === undefined) return
    pickerCtx.effect(() => () => { uninstallShellDiscovery(pickerCtx.get('terminalController')) }, 'ssh-workspace: shell discovery patch')
  })

  // The served-root set lives in memory while the workspace registration is
  // durable, so without this a restart leaves ssh:// workspaces listed in the
  // UI but unserved and fenced off. Re-mount whatever the registry still lists;
  // this also installs the patch itself when it activates first.
  //
  // Re-attaching sessions must run AFTER this loop: the Host's `realpath(cwd)`
  // needs a mounted root, and a startup can index the session table before the
  // plugin mounts its roots. See `lib/ownership.js` for the mechanism.

  let ownershipClaimStarted = false
  ctx.inject(['fs', 'workspaceRegistry'], (scoped) => {
    const activeRouter = router ?? installRemoteFileSystem(scoped, { engine, passthrough }, RemoteFileSystem)
    if (activeRouter === undefined) return
    const registry = scoped.get('workspaceRegistry')
    if (typeof registry?.list !== 'function') return
    // Workspaces the user detached: their registration survives so the row
    // stays visible and re-enableable, but the plugin must NOT re-mount them —
    // that would make "off" last only until the next restart.
    const detached = detachedWorkspaces
    const detachedSet = new Set(detached)
    // Restore every remote root the registered environments name: each
    // workspace's main root plus the extra directories saved into its
    // environment. A detached workspace is skipped as a whole — its extra
    // directories are not resurrected either — and so is a switched-off host.
    const restored = syncEnvironmentRoots({
      router: activeRouter,
      registry,
      detached: detachedSet,
      disabledHosts: engine.disabledHosts,
    })
    for (const failure of restored.errors) {
      const message = `could not re-mount "${failure.path}": ${failure.error}`
      scoped.logger?.warn?.(`ssh-workspace: ${message}`)
      recordDiagnostic(engine, message)
    }
    if (restored.restored.length > 0) {
      scoped.logger?.info?.(`ssh-workspace: re-mounted ${restored.restored.length} remote root(s) from the workspace registry`)
    }
    if (detachedSet.size > 0) scoped.logger?.info?.(`ssh-workspace: ${detachedSet.size} detached remote workspace(s) left unserved`)

    // Convergence, off the injection's synchronous path (the callback is not
    // awaited): reconcile the (empty on a fresh process) lease table, then run
    // the read-only bridge self-check. Every failure is caught here — a
    // diagnostic must never fail activation.
    void (async () => {
      try {
        const reconciled = await reconcileExtraDirLeases({
          router: activeRouter,
          registry,
          detached: detachedSet,
          disabledHosts: engine.disabledHosts,
        })
        if (reconciled.removed.length > 0) {
          scoped.logger?.info?.(`ssh-workspace: reconciled ${reconciled.removed.length} stale extra directory root(s)`)
        }
        for (const failure of reconciled.errors) {
          const message = `could not reconcile extra directory root "${failure.path}": ${failure.error}`
          scoped.logger?.warn?.(`ssh-workspace: ${message}`)
          recordDiagnostic(engine, message)
        }
      } catch (error) {
        const message = `extra directory lease reconcile failed: ${failureReason(error)}`
        scoped.logger?.warn?.(`ssh-workspace: ${message}`)
        recordDiagnostic(engine, message)
      }
      try {
        const bridge = await probeEnvironmentBridge({
          router: activeRouter,
          environments: registry.environments,
        })
        engine.environmentBridge = bridge
        if (bridge.verify === 'failed') {
          const message = `the node:fs/node:path bridge self-check failed: ${String(bridge.reason ?? 'unknown reason')} — remote directory environment validation is unavailable; check the plugin load order or restart`
          scoped.logger?.warn?.(`ssh-workspace: ${message}`)
          recordDiagnostic(engine, message)
        } else if (bridge.verify === 'skip') {
          // A skip is not a pass: record why nothing was verified so a later
          // "the dialog cannot save" report can be read against it.
          const message = `the node:fs/node:path bridge self-check skipped: ${String(bridge.reason ?? 'no reason given')}`
          scoped.logger?.info?.(`ssh-workspace: ${message}`)
          recordDiagnostic(engine, message)
        }
      } catch (error) {
        engine.environmentBridge = { verify: 'failed', reason: failureReason(error) }
        const message = `the node:fs/node:path bridge self-check threw: ${failureReason(error)}`
        scoped.logger?.warn?.(`ssh-workspace: ${message}`)
        recordDiagnostic(engine, message)
      }
    })().catch(() => {
      // The chain above catches each step; this only satisfies the promise.
    })

    // Periodic lease sweep: a token orphaned by a closed tab whose unload
    // beacon never arrived is dropped at most one TTL after it was minted.
    // `unref` so the timer never keeps the process alive; the effect clears it
    // when this fiber unloads.
    scoped.effect(() => {
      const timer = setInterval(() => {
        void reconcileExtraDirLeases({
          router: activeRouter,
          registry,
          detached: detachedSet,
          disabledHosts: engine.disabledHosts,
        }).catch(error => {
          scoped.logger?.warn?.(`ssh-workspace: extra directory lease sweep failed: ${failureReason(error)}`)
        })
      }, EXTRA_DIR_LEASE_SWEEP_MS)
      timer.unref?.()
      return () => clearInterval(timer)
    }, 'ssh-workspace: extra directory lease sweep')

    // Saving an environment's `resources` commits to the workspace domain on the
    // server, before (or without, if the tab closed) the browser's dialog-close
    // reconcile arrives. Reconcile on that commit so a saved directory is in
    // `router.roots` before the session's next turn tries to write to it.
    scoped.on('domain/changed', makeWorkspaceDomainLeaseReconciler({
      router: activeRouter,
      registry,
      detached: detachedSet,
      disabledHosts: engine.disabledHosts,
      onFailure: (message) => {
        scoped.logger?.warn?.(`ssh-workspace: ${message}`)
        recordDiagnostic(engine, message)
      },
    }))

    // Session "other directories" parity with native session-environment:
    // remote environments name their extra roots in `ssh://` spellings, which
    // native `session-environment` drops (it requires host `path.isAbsolute`).
    // Plugin fences read these roots on demand (saved changes apply at once
    // once the directory is mounted, no turn boundary needed), and a dedicated
    // prompt context lists them in the exact native sentence at
    // `OTHER_DIRECTORIES + 1` (106), skipping any roots the host already lists.
    const remoteSessionDirectories = makeRemoteSessionDirectories({
      sessions: optionalService(scoped, 'sessions'),
      registry,
      projections: optionalService(scoped, 'sessionProjections'),
      workingDirectory: optionalService(scoped, 'workingDirectory'),
      agents: optionalService(scoped, 'agents'),
      isUsable: (parts) => {
        if (engine.disabledHosts?.has?.(parts.alias) === true) return false
        if (engine.isDisabledTarget?.(parts.alias, parts.remotePath) === true) return false
        return isInsideAnyRemoteWorkspace(activeRouter.listRoots(), parts.alias, parts.remotePath)
      },
    })
    scoped.effect(
      () => installRemoteSessionDirectories(remoteSessionDirectories),
      'ssh-workspace: session extra directories',
    )
    const systemPrompt = optionalService(scoped, 'systemPrompt')
    if (systemPrompt && typeof systemPrompt.context === 'function') {
      const baseOrder = typeof systemPrompt.getContextOrder === 'function'
        ? systemPrompt.getContextOrder('OTHER_DIRECTORIES')
        : undefined
      scoped.effect(() => {
        try {
          return systemPrompt.context({
            name: 'dsh-ssh-workspace:other-directories',
            order: Number.isFinite(baseOrder) ? baseOrder + 1 : 106,
            required: true,
            interpolate: false,
            text: ({ session, agent }) => {
              const target = session ?? agent?.session
              if (target === undefined || target === null) return ''
              let hostPolicy
              try { hostPolicy = optionalService(scoped, 'sandboxPolicy')?.resolve?.({ session: target }) } catch { hostPolicy = undefined }
              return otherDirectoriesPromptText(remoteSessionDirectories.forSession(target), extraRemoteRootsOf(hostPolicy))
            },
          })
        } catch (error) {
          const message = `could not register other-directories context: ${failureReason(error)}`
          scoped.logger?.warn?.(`ssh-workspace: ${message}`)
          recordDiagnostic(engine, message)
          return () => {}
        }
      }, 'ssh-workspace: other directories context')
    }

    // Phase two. Once per activation, off the injection's synchronous path:
    // the callback is not awaited, so the scan runs as a detached promise whose
    // every failure is caught (a compensation must never fail activation).
    if (ownershipClaimStarted) return
    ownershipClaimStarted = true
    // The snapshot is installed BEFORE the pass and mutated by it, so a slow
    // dial or a stuck claim reads as `stage: 'rebuilding'` rather than as a
    // status surface that is simply empty (see `emptyOwnershipSnapshot`).
    const snapshot = emptyOwnershipSnapshot()
    engine.ownership = snapshot
    void (async () => {
      try {
        await reclaimOwnership({
          registry,
          detached: [...detachedSet],
          readHeaders: makeSessionHeaderReader({
            sessionQuery: optionalService(ctx, 'sessionQuery'),
            sessionPersistence: optionalService(ctx, 'sessionPersistence'),
          }),
          diagnostics: engine.diagnostics,
          snapshot,
          // Rebuilds the Host session index BEFORE any claim: a startup that
          // indexed while this plugin was off marks every `ssh://` cwd invalid,
          // and `attachSession` short-circuits on an id the record already holds,
          // so only a re-index can prove the membership again — see
          // `makeIndexRebuilder`. The cost is one store listing plus one
          // `realpath`/`stat` per stored session, all bounded by a deadline.
          rebuildIndex: makeIndexRebuilder(registry),
          // After a successful rebuild the registry already answers with the
          // repaired membership, but the workspace feed only re-reads it on a
          // table change — so a client that subscribed while the index was
          // stale would keep showing empty workspaces until the page reloads.
          // Announcing the repaired view is what makes the repair live.
          republish: makeWorkspaceRepublisher(scoped, registry),
        })
        // The event log carries the counts; this line is for the deployments
        // whose logger is reachable. Neither one includes a path or an alias.
        if (snapshot.reclaimed > 0) {
          scoped.logger?.info?.(`ssh-workspace: re-claimed ${snapshot.reclaimed} session(s) for their remote workspace(s)`)
        }
        if (snapshot.pending > 0 && snapshot.indexRebuilt !== 'reindexed') {
          scoped.logger?.warn?.(`ssh-workspace: the Host session index was not rebuilt (${String(snapshot.indexRebuilt ?? 'not attempted')}); a DSH restart is required to bring the sessions back`)
        }
        if (snapshot.degraded !== null) {
          scoped.logger?.warn?.(`ssh-workspace: session ownership was not checked — ${snapshot.degraded}`)
        }
      } catch (error) {
        // Reaching here means the module itself was surprised. Report the fact
        // through the same snapshot the status surfaces read, so the failure is
        // visible rather than a silently empty field.
        engine.ownership = {
          ...emptyOwnershipSnapshot(),
          skipped: [...detachedSet],
          degraded: `the ownership re-claim failed: ${failureReason(error)}`,
        }
        engine.ownership.stage = 'done'
        scoped.logger?.warn?.(`ssh-workspace: session ownership re-claim failed: ${failureReason(error)}`)
      }
    })().catch(() => {})
  })

  // The browser half. Its routes need BOTH the filesystem (to mount through)
  // and the deployment's web server, and either may appear after this plugin
  // loads — so wait for both instead of giving up on a first look. A deployment
  // without a web server simply never gets the HTTP surface, while the agent
  // tools above still work.
  ctx.inject(['fs', 'webServer'], (scoped) => {
    const webServer = scoped.get('webServer')
    if (webServer === undefined || webServer === null) return
    // The fs injection normally got here first; installing is idempotent, so
    // this also covers the reverse activation order.
    const activeRouter = router ?? installRemoteFileSystem(scoped, { engine, passthrough }, RemoteFileSystem)
    if (activeRouter === undefined) return
    scoped.effect(
      () => {
        const routes = makeRoutes({
          engine,
          router: activeRouter,
          forwards,
          reverseForwards,
          savedForwards,
          passthroughSettings,
          shells,
          remoteSkills,
          disabler: hostDisabler,
          ctx: scoped,
          allowLan: resolveAllowLan({ configAllowLan: config.allowLan, bindHost: readWebServerBindHost(webServer) }),
          allowedHosts: Array.isArray(config.allowedHosts) ? config.allowedHosts : [],
        })
        const disposers = routes.map(route => webServer.register(route))
        scoped.logger?.info?.(`ssh-workspace: registered ${routes.length} HTTP routes for the browser half`)
        return () => { for (const dispose of disposers) dispose() }
      },
      'ssh-workspace: routes',
    )
  })
}

export { SshWorkspaceEngine, RemoteFileSystem }
export { formatRemotePath, parseRemotePath, isRemotePath, normalizeRemotePath } from './core/protocol.js'
