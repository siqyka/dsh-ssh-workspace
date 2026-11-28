/**
 * Agent tools for the remote-workspace plugin.
 *
 * These do not duplicate the filesystem tools: file contents are served by
 * `ctx.fs` (SFTP) so read/write/edit work on a remote workspace, and the
 * shell tools route `ssh://` workdirs to the host (patch-shell.js). What the
 * model still needs is host discovery, the act of mounting a remote directory
 * as a workspace, a way to run commands on a host that is not (or not yet)
 * the session workspace, and port forwarding for previewing remote services.
 *
 * @module @shiqyka/dsh-ssh-workspace/tools
 */

import { SCHEMA_VERSION } from '../core/diagnostics.js'
import { matchAllowlist, normalizeAllowlist } from '../core/command-policy.js'
import { renderSelfCheck, selfCheck } from '../report/capabilities.js'
import { buildSupportBundle, diagnose, DIAGNOSIS_VERSION, renderDiagnosis } from '../report/report.js'
import { ownershipSnapshotCopy } from './ownership.js'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isRemotePath, parseRemotePath, remoteBasename } from '../core/protocol.js'
import { transferTree } from '../transfer/packed.js'
import { transferFile } from '../transfer/transfer.js'
import { isWithinLocalRoot } from '../transfer/transfer-rules.js'
import { assertRemoteCommandAllowed, sessionPolicyOf, workspaceWriteScopeRefusal, writeModeRefusal, writeScopeRootOf } from '../core/mode-gate.js'
import { requirePeer } from '../core/peers.js'
import { projectValue } from '../core/tool-schema.js'
import { oldestProbe, renderStatus, STATUS_OUTPUT_SCHEMA, statusProvenance, text } from './status.js'

const hostDefineTool = requirePeer('@deepseek-ai/dsh-tools').defineTool

/**
 * Declare a tool, with its RESULT projected onto its own output schema.
 *
 * ## Why every `execute` is wrapped rather than patched case by case
 *
 * The Host now enforces `output.schema` on the returned value: a key the schema
 * does not declare is a hard rejection under `additionalProperties: false`, and
 * a declared key holding `undefined` fails earlier still, as "not lossless
 * JSON". Both shipped — `status` leaked the diagnostics ring's `seq`, and
 * `hosts` returned the store's raw rows.
 *
 * Those were not two bugs, they were one: a payload assembled from an internal
 * object, with the schema maintained by hand beside it. Internal objects keep
 * growing (`startedIn`, `reopens`, `lastUsedAt`, `unsupported` all arrived after
 * their schemas), so a schema written today drifts the moment a producer
 * changes. Patching the two reported fields would leave nine other tools with
 * the same exposure.
 *
 * Projecting here means the failure mode is bounded: an undeclared field is
 * dropped instead of failing the user's call. That bound is only defensible
 * because the drop is RECORDED — {@link drainProjectionDrops} hands the drops to
 * `tests/tool-results-smoke.mjs`, which fails on a non-empty result. Dropping
 * without a test is how the `skippedFiles` regression hid: the value looked
 * fine to the caller and the fact was simply gone.
 */
export function defineTool (definition) {
  const schema = definition?.output?.schema
  const execute = definition?.execute
  if (typeof execute !== 'function' || typeof schema !== 'object' || schema === null) {
    return hostDefineTool(definition)
  }
  return hostDefineTool({
    ...definition,
    async execute (...args) {
      const value = await execute.apply(this, args)
      try {
        const projection = projectValue(schema, value)
        recordProjectionDrops(definition.name, projection.dropped)
        return projection.value
      } catch {
        // A projection that throws must not replace the tool's own result: the
        // caller asked a question about a remote host, not about this module.
        // The test suite is what makes the drift visible.
        return value
      }
    },
  })
}

/**
 * Schema drops seen since the last drain, newest last.
 *
 * The wrapper above keeps a user's call alive by dropping a field the schema does
 * not declare; this ring is what keeps that from being a silent loss. A correct
 * build records nothing, so the ring is bounded rather than growing: a
 * long-lived process must not accumulate a list of nothing.
 *
 * @type {Array<{tool: string, path: string, reason: string}>}
 */
const projectionDrops = []
const PROJECTION_DROP_LIMIT = 100

/**
 * Append one projection's drops to the ring.
 *
 */
function recordProjectionDrops (name, dropped) {
  if (!Array.isArray(dropped)) return
  for (const entry of dropped) {
    if (projectionDrops.length >= PROJECTION_DROP_LIMIT) return
    projectionDrops.push({ tool: String(name ?? ''), path: String(entry?.path ?? ''), reason: String(entry?.reason ?? '') })
  }
}

/**
 * Take every drop recorded since the previous call.
 *
 * Draining rather than peeking keeps one test's drops from satisfying another
 * one's assertion.
 *
 */
export function drainProjectionDrops () {
  return projectionDrops.splice(0, projectionDrops.length)
}

/** Wrap text as the single content block these tools render. */
export { text }

/**
 * The host aliases that have a cached capability probe.
 *
 * Derived from the probe cache rather than from `pool` or from the mounted
 * roots: those name hosts that are CONNECTED or MOUNTED, and a host can be
 * either without ever having been probed (a mount that failed before the probe
 * ran, a forward-only host). Reading the cache is the only way to ask "which
 * hosts do I actually have facts about?".
 *
 */
function probedAliases (engine) {
  try {
    return [...(engine.capabilities?.keys?.() ?? [])]
  } catch {
    return []
  }
}

/**
 * This package's version, for the diagnostic report built by the status tool.
 *
 * The tool half has no `import.meta.url`-relative package.json read of its own
 * (it runs inside the Host's module graph), so it reads the same file the route
 * half does and caches the answer. 'unknown' is an acceptable answer: a bundle
 * with an unknown version is still useful, a bundle that refuses to build is
 * not.
 *
 */
let pluginVersionCache
function pluginVersionOf () {
  if (pluginVersionCache === undefined) {
    try {
      pluginVersionCache = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? 'unknown'
    } catch {
      pluginVersionCache = 'unknown'
    }
  }
  return pluginVersionCache
}

/** Render the host table. */
function renderHosts (hosts, extra = {}) {
  // "Empty" and "unreadable" must not render the same: one means "add a host",
  // the other means "your configuration is there but I cannot see it".
  const notes = []
  if (extra.storeError !== undefined) notes.push(`note: the host store could not be read: ${extra.storeError}`)
  for (const reason of extra.skipped ?? []) notes.push(`note: ${reason}`)
  if (hosts.length === 0) {
    return ['no SSH hosts available — add one in the 远程工作区 panel or to ~/.ssh/config', ...notes].join('\n')
  }
  const rows = hosts.map(host => [
    host.alias,
    `${host.user}@${host.host}:${host.port}`,
    host.auth,
    host.keyReady ? 'ready' : 'check-key',
    host.source,
    host.description ?? '-',
  ].join(' | '))
  const lines = ['alias | address | auth | key | source | description', '--- | --- | --- | --- | --- | ---', ...rows, ...notes]
  return lines.join('\n')
}

/** Render one remote exec outcome (mirrors the local shell tools' convention). */
function renderExec (result) {
  const marker = result.timedOut
    ? '[timed out]'
    : result.outcome === 'unknown'
      ? '[outcome unknown]'
      : `[exit code: ${result.exitCode ?? 'null'}]`
  const parts = [marker]
  // "Unknown" is the one thing a reader must not confuse with "did not run":
  // the connection died after the command was accepted, so it may have
  // completed. Say so before the captured output, not after it.
  if (result.outcome === 'unknown') {
    parts.push('the connection was lost while this command was running; it may have completed on the host — check before re-running it')
  }
  if (result.stdout !== '') parts.push(`stdout:\n${result.stdout}`)
  if (result.stderr !== '') parts.push(`stderr:\n${result.stderr}`)
  if (result.error !== undefined) parts.push(`error: ${result.error}`)
  parts.push(`duration: ${result.durationMs} ms`)
  return parts.join('\n')
}

/**
 * Render the remote-capability probe as advisory lines.
 *
 * Only a KNOWN-missing tool is worth a line: a capability the probe could not
 * determine stays silent rather than claiming the tool is absent.
 *
 * @param {{rg?: boolean, git?: boolean, inotifywait?: boolean} | undefined} capabilities - probe result.
 */
function capabilityLines (capabilities) {
  if (capabilities === undefined) return []
  const lines = []
  if (capabilities.rg === false) {
    lines.push('note: ripgrep (rg) is not installed on this host — glob / grep will fail with exit 127 until it is installed')
  }
  if (capabilities.git === false) {
    lines.push('note: git is not installed on this host — workspace change tracking (diff / changes panel) is disabled')
  }
  if (capabilities.inotifywait === false) {
    lines.push('note: inotifywait is not installed on this host — file-tree / preview auto-refresh uses polling (a few seconds behind)')
  }
  return lines
}

/**
 * Resolve the deployment's workspace registry, when one is mounted.
 *
 */
function registryOf (ctx) {
  try {
    return ctx.get('workspaceRegistry')
  } catch {
    return undefined
  }
}

/**
 * Register a remote directory as a durable DSH workspace.
 *
 * `WorkspaceRegistry.create()` canonicalizes with Node's `fs.realpath`, which
 * cannot resolve a URI spelling, so registration goes through the registry's
 * `createCanonical` — the same durable two-write path, minus the host realpath
 * assertion that a remote path can never satisfy.
 *
 */
async function registerWorkspace (registry, workspacePath, title) {
  const existing = registry.list().find(entity => entity.path === workspacePath)
  if (existing !== undefined) return { id: String(existing.id ?? existing.path), created: false }
  if (typeof registry.createCanonical !== 'function') {
    throw new Error('this deployment\'s workspace registry cannot register a remote path; start a session with cwd set to the ssh:// path instead')
  }
  const entity = await registry.createCanonical(workspacePath, title)
  return { id: String(entity.id ?? workspacePath), created: true }
}

/**
 * Build every agent tool this plugin publishes.
 *
 */
/**
 * The confirmation policy for one tool call.
 *
 * Read from the plugin config on every call rather than captured once: the
 * panel writes the setting, and a captured copy would leave the switch inert
 * until the plugin reloaded — which is the same "I turned it on and nothing
 * happened" that this feature exists to avoid.
 *
 * The host's own `commandPolicy` section is merged in here, on every call, for
 * the same reason: a rule saved from the panel has to matter on the NEXT
 * command, not after a reload. A per-host `mode` wins over the global one; the
 * allowlist itself is always taken from the host, because a list of rules for
 * "this host" cannot be attached to a command that runs on another.
 *
 * @param {object} ctx - the plugin context (config accessor, host store).
 * @param {object} engine - the engine (its `store.entryStore` holds host docs).
 * @param {string} alias - the host the command targets.
 */
function confirmationPolicyOf (ctx, engine, alias) {
  let base
  try {
    base = normalizePolicy(ctx?.config?.confirmCommands)
  } catch {
    // An unreadable config must not disable the gate. `normalizePolicy` already
    // maps junk to `off`; a THROW here means the config accessor itself is
    // broken, and off is still the honest reading of "no policy configured".
    base = normalizePolicy(undefined)
  }
  if (base.mode === 'off') return base
  let host = { allow: [] }
  try {
    host = engine?.store?.entryStore?.commandPolicy?.(alias) ?? host
  } catch {
    // A damaged host document must not turn a confirmation policy into "allow
    // everything": the global policy still applies, only the per-host rules are
    // lost.
    host = { allow: [] }
  }
  const { rules } = normalizeAllowlist(host.allow)
  const mode = host.mode === 'off' || host.mode === 'all' || host.mode === 'rules' || host.mode === 'allowlist'
    ? host.mode
    : base.mode
  if (mode === 'off') return { mode: 'off', rules: base.rules, allow: [] }
  return { mode, rules: base.rules, allow: rules }
}

export function workspaceTools (ctx, engine, router, forwards, shells, reverseForwards, remoteSkills) {
  // Resolved once per tool-set build: the service is looked up lazily at request
  // time below, but `ctx.get` on a missing service throws in some Host versions,
  // so the lookup is guarded in exactly one place.
  const approvalOf = () => {
    try {
      return ctx?.get?.('approval')
    } catch {
      return undefined
    }
  }
  return [
    hostsTool(engine),
    mountTool(ctx, engine, router),
    unmountTool(ctx, engine, router),
    enableTool(ctx, engine, router),
    statusTool(engine, router, forwards, shells, reverseForwards, remoteSkills),
    execTool(ctx, engine, approvalOf),
    transferTool(engine, ctx, router),
    // Only offered when the plugin actually owns a shell manager: a tool that
    // cannot keep a session alive must not promise persistence.
    ...(shells === undefined ? [] : [shellTool(ctx, engine, shells, approvalOf)]),
    forwardTool(forwards),
    unforwardTool(forwards, reverseForwards),
    // Like `shells`: a tool that cannot listen on the remote host must not
    // promise a tunnel. An absent manager means the feature is not wired.
    ...(reverseForwards === undefined ? [] : [reverseForwardTool(reverseForwards)]),
  ]
}

/** List the SSH hosts this workspace can mount. */
function hostsTool (engine) {
  return defineTool({
    name: 'ssh_workspace_hosts',
    description: 'List SSH hosts available for remote workspaces: entries from the plugin host store plus concrete Host blocks from ~/.ssh/config. ' +
      'Use the alias with ssh_workspace_mount to mount a remote directory as a workspace, or with ssh_workspace_exec to run a remote command. ' +
      'Hosts can be added, edited and deleted in the "远程工作区" panel of the Web GUI. ' +
      'Triggers: remote host, server list, which servers, ssh alias.',
    parameters: {
      query: { type: 'string', description: 'Optional case-insensitive match against alias, host, user, description and tags.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          hosts: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                alias: { type: 'string', required: true },
                host: { type: 'string', required: true },
                port: { type: 'integer', required: true },
                user: { type: 'string', required: true },
                auth: { type: 'string', required: true, enum: ['key', 'password', 'agent'] },
                keyReady: { type: 'boolean', required: true },
                source: { type: 'string', required: true },
                description: { type: 'string' },
                tags: { type: 'array', required: true, items: { type: 'string' } },
                // Opt-in transport flags. Declared because they change what a
                // connection does (agent forwarding is a security-relevant
                // grant), and a model deciding whether to use a host needs them.
                agentForward: { type: 'boolean' },
                compress: { type: 'boolean' },
                // Ordering signal: "recent first" is how the panel sorts, and a
                // caller picking a host benefits from the same information.
                lastUsedAt: { type: 'integer', description: 'Epoch milliseconds of the last successful use, when the host has been used.' },
                // Settings in this host's ssh-config block that the plugin does
                // NOT act on. Reported per host because the consequence is per
                // host, and reporting them is the whole point of the audit: a
                // `LocalForward` that never opens must not look like one that did.
                unsupported: {
                  type: 'array',
                  description: 'ssh-config keywords this host declares that the plugin does not act on, with what that costs.',
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      keyword: { type: 'string', required: true },
                      value: { type: 'string', required: true },
                      verdict: { type: 'string', required: true, enum: ['lost', 'refused', 'ignored'] },
                      detail: { type: 'string', required: true },
                    },
                  },
                },
              },
            },
          },
          // Both are returned by `execute` (a skipped host with its REASON, and
          // a store that could not be read at all) and neither was declared
          // under `additionalProperties: false`. The distinction they carry is
          // the one the tool's own comment insists on — "no hosts" versus
          // "cannot see the hosts" — so a host that validated the result would
          // have removed exactly the field that distinction lives in.
          skipped: { type: 'array', items: { type: 'string' } },
          storeError: { type: 'string' },
        },
      },
      render: (_args, value) => text(renderHosts(value.hosts ?? [], {
        skipped: value.skipped,
        storeError: value.storeError,
      })),
    },
    async execute (args) {
      const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
      const listing = engine.store.listing?.() ?? { rows: engine.store.rows(), skipped: [] }
      let rows = listing.rows
      if (query !== '') {
        rows = rows.filter(row => [row.alias, row.host, row.user, row.description ?? '', ...(row.tags ?? [])]
          .join(' ')
          .toLowerCase()
          .includes(query))
      }
      // A host that could not be listed is not a host that does not exist; the
      // model must be able to tell "none" from "cannot see".
      return {
        hosts: rows,
        ...(listing.skipped?.length > 0 ? { skipped: listing.skipped.map(entry => entry.reason) } : {}),
        ...(listing.storeError === undefined ? {} : { storeError: listing.storeError }),
      }
    },
  })
}

/**
 * Prove a remote path exists and is a directory, through the RAW connection.
 *
 * Never through `engine.fs`: the filesystem router serves the detached fence,
 * so a probe through it would refuse every re-mount or enable of a detached
 * workspace — the action would be impossible by construction.
 *
 * The error text is rewritten, not forwarded. SFTP's own message for a missing
 * path is "No such file": true, and useless. It does not name the target, and
 * the caller supplied two things that could be wrong (the alias and the path).
 * A mount that fails without saying which path it probed leaves the model
 * guessing, and guessing is how a typo becomes a "the host is broken" report.
 *
 * @returns {Promise<void>} resolves when the path is a directory.
 */
async function assertRemoteDirectory (engine, alias, remotePath) {
  await engine.withSftp(alias, async (sftp) => {
    const stats = await new Promise((resolve, reject) => {
      sftp.stat(remotePath, (error, attrs) => { if (error) reject(error); else resolve(attrs) })
    }).catch((error) => {
      // ssh2 surfaces the SFTP status code; 2 is SSH_FX_NO_SUCH_FILE. The text
      // fallback covers transports that report the wrong code.
      const code = error?.code
      if (code === 2 || /no such file/iu.test(String(error?.message))) {
        throw new Error(`no such directory on ${alias}: ${remotePath}`)
      }
      throw new Error(`cannot stat ${remotePath} on ${alias}: ${error instanceof Error ? error.message : String(error)}`)
    })
    if (typeof stats?.isDirectory !== 'function' || !stats.isDirectory()) {
      throw new Error(`not a directory on ${alias}: ${remotePath}`)
    }
  })
}

/** Mount a remote directory as a workspace. */
function mountTool (ctx, engine, router) {
  return defineTool({
    name: 'ssh_workspace_mount',
    description: 'Mount a directory on a remote SSH host as a DSH workspace. The returned ssh:// path can be used as a session workspace, after which read/write/edit operate on the remote files over SFTP and pwsh/bash commands in that workspace run on the remote host. ' +
      'Verify the directory exists first (ssh_workspace_exec with ls). Triggers: open remote folder, work on the server, remote workspace, mount remote directory.',
    parameters: {
      alias: { type: 'string', required: true, description: 'Host alias from ssh_workspace_hosts.' },
      remotePath: { type: 'string', required: true, description: 'Absolute directory path ON THE REMOTE HOST, e.g. /home/user/project.' },
      title: { type: 'string', description: 'Display title for the workspace (defaults to the directory name).' },
      register: { type: 'boolean', description: 'Also register it as a durable DSH workspace so it appears in the workspace list (default true).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          workspacePath: { type: 'string', required: true },
          title: { type: 'string', required: true },
          registered: { type: 'boolean', required: true },
          workspaceId: { type: 'string' },
          entryCount: { type: 'integer' },
          capabilities: {
            type: 'object',
            additionalProperties: false,
            properties: {
              rg: { type: 'boolean' },
              git: { type: 'boolean' },
              inotifywait: { type: 'boolean' },
            },
          },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.ok
        ? [
            `mounted ${value.workspacePath}`,
            `title: ${value.title}`,
            value.registered ? `registered as a DSH workspace${value.workspaceId === undefined ? '' : ` (id ${value.workspaceId})`}` : 'not registered (kept for this process only)',
            value.entryCount === undefined ? '' : `directory contains ${value.entryCount} entries`,
            ...capabilityLines(value.capabilities),
            '',
            'Use this path as the session workspace. In this workspace, file tools act on the REMOTE host, and shell commands (pwsh/bash) run on the REMOTE host too, in POSIX shell semantics.',
          ].filter(line => line !== '').join('\n')
        : `mount failed: ${value.error ?? 'unknown error'}`),
    },
    async execute (args, exec) {
      const alias = String(args.alias ?? '').trim()
      const remotePath = String(args.remotePath ?? '').trim()
      if (alias === '') return { ok: false, workspacePath: '', title: '', registered: false, error: 'alias is required' }
      if (!remotePath.startsWith('/')) {
        return { ok: false, workspacePath: '', title: '', registered: false, error: 'remotePath must be an absolute path on the remote host (e.g. /home/user/project)' }
      }
      try {
        // Verify the target really is a directory on the remote host before
        // anything durable is written. Probed through the RAW connection rather
        // than `engine.fs`: re-mounting a DETACHED workspace is the ordinary way
        // to revive one, and the router refuses every read inside a detached
        // workspace — so a probe through it would make that impossible.
        await assertRemoteDirectory(engine, alias, remotePath)
        const workspacePath = router.addRoot(alias, remotePath)
        const title = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : remoteBasename(remotePath)
        let entryCount
        try {
          const listing = await engine.fs.listDir({ targetKey: workspacePath, displayPath: workspacePath }, exec?.signal)
          entryCount = listing.length
        } catch {
          entryCount = undefined
        }
        let registered = false
        let workspaceId
        let registrationError
        if (args.register !== false) {
          const registry = registryOf(ctx)
          if (registry !== undefined) {
            try {
              const outcome = await registerWorkspace(registry, workspacePath, title)
              registered = true
              workspaceId = outcome.id
            } catch (error) {
              registrationError = error instanceof Error ? error.message : String(error)
            }
          } else {
            registrationError = 'no workspace registry is mounted'
          }
        }
        // Advisory only: a host that cannot be probed must not fail the mount.
        let capabilities
        try {
          const probed = await engine.probeCapabilities(alias, { signal: exec?.signal })
          if (probed.rg !== undefined || probed.git !== undefined || probed.inotifywait !== undefined) capabilities = probed
        } catch { /* probe is best-effort */ }
        return {
          ok: true,
          workspacePath,
          title,
          registered,
          ...(workspaceId !== undefined ? { workspaceId } : {}),
          ...(entryCount !== undefined ? { entryCount } : {}),
          ...(capabilities !== undefined ? { capabilities } : {}),
          ...(registrationError !== undefined && !registered ? { error: `mounted in-process, but not registered: ${registrationError}` } : {}),
        }
      } catch (error) {
        return { ok: false, workspacePath: '', title: '', registered: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
  })
}

/** Stop serving a mounted remote directory. */
function unmountTool (ctx, engine, router) {
  return defineTool({
    name: 'ssh_workspace_unmount',
    description: 'Stop serving a mounted remote directory. By default ("detach") the DSH workspace record and its sessions are both KEPT — the sidebar row stays (greyed) with its sessions under it, and ssh_workspace_enable restores service. Pass mode "deregister" to also drop the workspace record; that removes the sidebar row, and then its sessions are archived (hidden from the session lists but neither deleted nor moved). Live sessions using it keep their own copy of the path. ' +
      'Triggers: close remote folder, unmount remote workspace, disconnect workspace, detach workspace.',
    parameters: {
      workspacePath: { type: 'string', required: true, description: 'The ssh:// path returned by ssh_workspace_mount.' },
      mode: { type: 'string', enum: ['detach', 'deregister'], description: 'detach (default) keeps the workspace record and its sessions so the workspace can be re-enabled; deregister also removes the record, and archives its sessions. Neither deletes session files.' },
      archiveSessions: { type: 'boolean', description: 'Archive the workspace sessions. Defaults to the mode: false for detach (which keeps the record, so its sessions must stay visible), true for deregister. Archiving is reversible.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          mode: { type: 'string', required: true },
          wasMounted: { type: 'boolean', required: true },
          deregistered: { type: 'boolean', required: true },
          archived: { type: 'array', required: true, items: { type: 'string' } },
          archiveFailed: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                sessionId: { type: 'string', required: true },
                error: { type: 'string', required: true },
              },
            },
          },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (!value.ok) return text(`unmount failed: ${value.error ?? 'unknown error'}`)
        const lines = [
          `detached${value.wasMounted ? '' : ' (it was not mounted)'}: workspace record ${value.deregistered ? 'removed' : 'kept'}`,
          `archived sessions: ${value.archived.length}`,
        ]
        for (const failure of value.archiveFailed ?? []) lines.push(`  could not archive ${failure.sessionId}: ${failure.error}`)
        if (!value.deregistered) lines.push('re-enable it with ssh_workspace_enable to mount it again and unarchive its sessions')
        return text(lines.join('\n'))
      },
    },
    async execute (args, exec) {
      const workspacePath = String(args.workspacePath ?? '').trim()
      const mode = args.mode === 'deregister' ? 'deregister' : 'detach'
      // Archiving follows the record deletion, not a separate constant: keeping
      // the workspace record means the sidebar group and its sessions stay, so
      // archiving them would empty the group the user chose to keep.
      const archiveSessions = typeof args.archiveSessions === 'boolean' ? args.archiveSessions : mode !== 'detach'
      try {
        const wasMounted = router.disableRoot(workspacePath)
        engine.store.entryStore.disableWorkspace(workspacePath)
        const registry = registryOf(ctx)
        const entity = registry?.list?.().find(candidate => candidate.path === workspacePath)
        const archived = archiveSessions && entity !== undefined && typeof registry?.archiveSession === 'function'
          ? await archiveSessionIds(registry, entity.sessionIds ?? [])
          : { ok: [], failed: [] }
        let deregistered = false
        if (mode === 'deregister' && entity !== undefined && typeof registry?.delete === 'function') {
          await registry.delete(entity.id)
          deregistered = true
        }
        if (mode === 'deregister') {
          // A deleted record must leave nothing behind: the persisted detached
          // mark and the runtime fence come down too, or the panel would keep a
          // re-enable button for a workspace that no longer exists anywhere.
          router.enableRoot(workspacePath)
          engine.store.entryStore.enableWorkspace(workspacePath)
        }
        return {
          ok: true,
          mode,
          wasMounted,
          deregistered,
          archived: archived.ok,
          ...(archived.failed.length === 0 ? {} : { archiveFailed: archived.failed }),
        }
      } catch (error) {
        return { ok: false, mode, wasMounted: false, deregistered: false, archived: [], error: error instanceof Error ? error.message : String(error) }
      }
    },
  })
}

/**
 * Archive one batch of sessions, collecting per-session failures.
 *
 * A session with running work is refused by the registry (that is its
 * documented behaviour without `stopActivity`), and one refusal must not cost
 * the rest of the batch.
 *
 */
async function archiveSessionIds (registry, sessionIds) {
  const ok = []
  const failed = []
  for (const sessionId of sessionIds) {
    try {
      await registry.archiveSession(sessionId)
      ok.push(sessionId)
    } catch (error) {
      failed.push({ sessionId, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return { ok, failed }
}

/** Mount a detached remote workspace again and restore its archived sessions. */
function enableTool (ctx, engine, router) {
  return defineTool({
    name: 'ssh_workspace_enable',
    description: 'Mount a previously detached remote workspace again and unarchive the sessions that ssh_workspace_unmount archived. The remote directory must still exist. ' +
      'Triggers: re-enable remote workspace, mount again, enable workspace, restore detach.',
    parameters: {
      workspacePath: { type: 'string', required: true, description: 'The ssh:// path that was detached.' },
      unarchiveSessions: { type: 'boolean', description: 'Unarchive the workspace sessions (default true).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          workspacePath: { type: 'string', required: true },
          registered: { type: 'boolean', required: true },
          unarchived: { type: 'array', required: true, items: { type: 'string' } },
          unarchiveFailed: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                sessionId: { type: 'string', required: true },
                error: { type: 'string', required: true },
              },
            },
          },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (!value.ok) return text(`enable failed: ${value.error ?? 'unknown error'}`)
        const lines = [`mounted again: ${value.workspacePath}`, `unarchived sessions: ${value.unarchived.length}`]
        for (const failure of value.unarchiveFailed ?? []) lines.push(`  could not unarchive ${failure.sessionId}: ${failure.error}`)
        return text(lines.join('\n'))
      },
    },
    async execute (args, exec) {
      const workspacePath = String(args.workspacePath ?? '').trim()
      const unarchiveSessions = args.unarchiveSessions !== false
      try {
        const parts = parseRemotePath(workspacePath)
        if (parts === undefined) throw new Error(`not a remote workspace path: ${JSON.stringify(workspacePath)}`)
        // Verified through the RAW connection, never through `engine.fs`: the
        // filesystem router is the very thing serving the detached fence, so a
        // probe through it would refuse every enable of a detached workspace —
        // the action would be impossible by construction.
        await assertRemoteDirectory(engine, parts.alias, parts.remotePath)
        const mounted = router.addRoot(parts.alias, parts.remotePath)
        engine.store.entryStore.enableWorkspace(workspacePath)
        // Same rule as the route: enabling serves the path again, it does not
        // create a workspace record the user did not ask for.
        const registry = registryOf(ctx)
        const entity = registry?.list?.().find(candidate => candidate.path === workspacePath)
        const registered = entity !== undefined
        const unarchived = unarchiveSessions && entity !== undefined && typeof registry?.unarchiveSession === 'function'
          ? await unarchiveSessionIds(registry, entity.sessionIds ?? [])
          : { ok: [], failed: [] }
        return {
          ok: true,
          workspacePath: mounted,
          registered,
          unarchived: unarchived.ok,
          ...(unarchived.failed.length === 0 ? {} : { unarchiveFailed: unarchived.failed }),
        }
      } catch (error) {
        return { ok: false, workspacePath: '', registered: false, unarchived: [], error: error instanceof Error ? error.message : String(error) }
      }
    },
  })
}

/**
 * Unarchive one batch of sessions, collecting per-session failures.
 *
 */
async function unarchiveSessionIds (registry, sessionIds) {
  const ok = []
  const failed = []
  for (const sessionId of sessionIds) {
    try {
      await registry.unarchiveSession(sessionId)
      ok.push(sessionId)
    } catch (error) {
      failed.push({ sessionId, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return { ok, failed }
}

/**
 * The bundle input the status tool can assemble from its own collaborators.
 *
 * Deliberately the same field names the route hands `buildSupportBundle`, so
 * the two surfaces cannot diverge in what a report contains — only in what
 * they can reach (`hostVersion` is unknowable here, because the tool context
 * does not expose the Host's version service; saying so plainly is better
 * than an empty field a reader would read as "not installed").
 *
 * Defended like the route's version: a status call must not throw because a
 * deployment assembled without one optional collaborator.
 *
 */
function statusBundleInput (engine, router, forwards, remoteSkills) {
  let listing
  try {
    listing = engine.store?.listing?.() ?? { rows: engine.store?.rows?.() ?? [], skipped: [] }
  } catch {
    listing = { rows: [], skipped: [] }
  }
  return {
    generatedAt: Date.now(),
    pluginVersion: pluginVersionOf(),
    hostVersion: 'unknown (the status tool cannot read the Host version service; the panel can)',
    nodeVersion: process.version,
    platform: `${process.platform}-${process.arch}`,
    upstreamWorkarounds: engine.upstreamWorkarounds ?? [],
    seams: engine.seams ?? [],
    // The ownership snapshot travels only when it exists: an absent field means
    // "not measured", which must not read as "nothing stranded".
    ...(engine.ownership === undefined ? {} : { ownership: ownershipSnapshotCopy(engine.ownership) }),
    ...(remoteSkills === undefined ? {} : { remoteSkills: remoteSkills.describe() }),
    events: engine.diagnostics?.list(20) ?? [],
    hosts: listing.rows ?? [],
    hostsSkipped: listing.skipped ?? [],
    ...(listing.storeError === undefined ? {} : { storeError: listing.storeError }),
    mounted: router.listRoots(),
    disabled: router.listDisabled(),
    connections: [...(engine.pool?.entries?.() ?? [])].map(([alias, record]) => ({
      alias,
      state: record.broken ? 'broken' : 'connected',
      inFlight: record.inFlight,
      generation: record.generation ?? 0,
    })),
    reconnecting: engine.reconnector?.list?.() ?? [],
    forwards: forwards.list(),
    capabilities: probedAliases(engine).map(alias => ({
      alias,
      tools: engine.capabilities.get(alias),
      environment: engine.environmentOf?.(alias) ?? {},
    })),
    commands: engine.audit?.list?.(50) ?? [],
    unpinnedHostKeys: (engine.unpinnedHostKeyRows?.() ?? []).map(entry => ({
      alias: entry.alias,
      keyType: entry.keyType,
      fingerprint: entry.fingerprint,
    })),
  }
}

/** Report mounted remote workspaces, connection state, and port forwards. */
function statusTool (engine, router, forwards, shells, reverseForwards, remoteSkills) {
  return defineTool({
    name: 'ssh_workspace_status',
    description: 'Report the mounted remote workspaces, which SSH connections are live, open port forwards, and whether the filesystem seam is currently serving remote paths. ' +
      'Triggers: remote workspace status, is the ssh connection up, mounted folders, port forwarding status.',
    parameters: {},
    output: {
      schema: STATUS_OUTPUT_SCHEMA,
      render: (_args, value) => renderStatus(value),
    },
    async execute () {
      // ONE gather, three renderings. The bundle and the diagnosis used to
      // call statusBundleInput separately: two snapshots moments apart, in a
      // reply whose whole job is to describe one moment. The provenance is
      // computed from the same instant for the same reason.
      const bundleInput = statusBundleInput(engine, router, forwards, remoteSkills)
      const provenance = statusProvenance({
        now: Date.now(),
        probe: oldestProbe(engine),
      }).sections
      return {
        mounted: router.listRoots(),
        disabled: router.listDisabled(),
        connections: [...engine.pool.entries()].map(([alias, record]) => ({
          alias,
          state: record.broken ? 'broken' : 'connected',
          inFlight: record.inFlight,
          // The generation is what turns "connected" into an answer about
          // continuity: generation 3 is a different session from the one the
          // caller started in, and a remote process from generation 2 may
          // still be running.
          generation: record.generation ?? 0,
          generationNote: engine.describeGeneration?.(alias) ?? '',
        })),
        ...(engine.reconnector === undefined ? {} : {
          reconnecting: engine.reconnector.list().map(entry => ({
            alias: entry.alias,
            phase: entry.phase,
            attempts: entry.attempts,
            nextAt: entry.nextAt,
            lastError: entry.lastError,
            reason: entry.reason,
          })),
        }),
        // Connection intent / in-flight / last-failure — the same three facts
        // the panel's /status ships, so the machine tool and the panel never
        // disagree about whether a host is switched on or why it failed.
        autoConnect: (() => { try { return engine.store?.entryStore?.autoConnectHosts?.() ?? [] } catch { return [] } })(),
        connecting: [...new Set([...(engine.autoConnectPending ?? []), ...(engine.acquiring?.keys?.() ?? [])])],
        failures: engine.failureRows?.() ?? [],
        ...(shells === undefined ? {} : { shells: shells.list() }),
        events: engine.diagnostics?.list(10) ?? [],
        // The version and a portable, redacted text form: a report a user can
        // paste into an issue without leaking paths, usernames or secrets.
        diagnosticsSchemaVersion: SCHEMA_VERSION,
        diagnosticsText: engine.diagnostics?.exportText?.({ limit: 20 }) ?? '',
        upstreamWorkarounds: (engine.upstreamWorkarounds ?? []).map(entry => ({
          id: entry.id,
          probe: entry.probe,
          detail: entry.detail,
        })),
        // One row per seam takeover. Serviced here rather than through the
        // diagnostics ring: an `absent` seam is the normal startup of a
        // composition that lacks the service, and only the current table lets a
        // reader tell "not applicable" from "not installed".
        seams: (engine.seams ?? []).map(entry => ({
          id: entry.id,
          state: entry.state,
          detail: entry.detail,
        })),
        // The ownership snapshot, as a detached structural copy so a later
        // activation cannot rewrite the value this result already described.
        // Absent means "not measured yet", never "nothing stranded".
        ...(engine.ownership === undefined ? {} : { ownership: ownershipSnapshotCopy(engine.ownership) }),
        // Remote skill discovery, when a provider is registered at all. Absent
        // means this composition has no `skills` registry.
        ...(remoteSkills === undefined ? {} : { remoteSkills: remoteSkills.describe() }),
        // A host whose key was accepted but not written to the store is no
        // longer protected by trust-on-first-use, and that fact belongs where a
        // reader looks for state rather than in a log nothing reads.
        unpinnedHostKeys: (engine.unpinnedHostKeyRows?.() ?? []).map(entry => ({
          alias: entry.alias,
          keyType: entry.keyType,
          fingerprint: entry.fingerprint,
        })),
        reverseForwards: (reverseForwards?.list?.() ?? []).map(forward => ({
          id: forward.id,
          alias: forward.alias,
          localHost: forward.localHost,
          localPort: forward.localPort,
          remoteHost: forward.remoteHost,
          remotePort: forward.remotePort,
          requestedRemotePort: forward.requestedRemotePort,
          exposed: forward.exposed === true,
          connections: forward.connections,
        })),
        forwards: forwards.list().map(forward => ({
          id: forward.id,
          alias: forward.alias,
          localHost: forward.localHost,
          localPort: forward.localPort,
          remoteHost: forward.remoteHost,
          remotePort: forward.remotePort,
          connections: forward.connections,
        })),
        // One self-check row per host that has been probed. Derived from the
        // cache rather than probing here: the status tool is a READ, and a
        // status call that dials every host would make "how are things?"
        // itself expensive and observable as network traffic.
        selfCheck: probedAliases(engine).map(alias => {
          const report = selfCheck(engine.capabilities.get(alias), engine.environmentOf(alias))
          return { alias, missing: report.missing, rows: report.rows, text: renderSelfCheck(report) }
        }),
        ...(engine.audit === undefined ? {} : {
          commands: engine.audit.list(20),
          auditText: engine.audit.exportText(20),
        }),
        ...(engine.audit === undefined ? {} : { supportBundle: buildSupportBundle(bundleInput) }),
        // The verdict, from the SAME input the bundle above was built from —
        // one gather, two renderings. `text` travels too so an agent reads the
        // sentence rather than reassembling it from the fields.
        diagnosis: (() => {
          const report = diagnose(bundleInput)
          return {
            version: DIAGNOSIS_VERSION,
            state: report.state,
            warn: report.warn,
            unknown: report.unknown,
            findings: report.findings,
            notes: report.notes,
            text: renderDiagnosis(report),
          }
        })(),
        provenance,
        fsPatched: true,
      }
    },
  })
}

/** Run a shell command on a remote host. */
function execTool (ctx, engine, approvalOf) {
  return defineTool({
    name: 'ssh_workspace_exec',
    description: 'Run a shell command ON A REMOTE SSH HOST without mounting it (host discovery, paths outside the mounted roots, setup tasks). Inside a mounted ssh:// workspace the pwsh/bash tools already run on that host, so prefer them there. ' +
      'Use this tool to inspect a remote directory before mounting, or to build/test outside the workspace roots. ' +
      'For a long build or server start, pass run_in_background: the call returns a job id immediately and its output is collected like any other background job. ' +
      'A command is NOT replayed after a connection loss: it may have run, so the result reports outcome "unknown" rather than being executed twice. ' +
      'Triggers: run on server, remote command, build on server, check remote directory.',
    parameters: {
      alias: { type: 'string', required: true, description: 'Host alias from ssh_workspace_hosts.' },
      command: { type: 'string', required: true, description: 'Shell command to run on the remote host.' },
      cwd: { type: 'string', description: 'Remote working directory (optional).' },
      timeoutMs: { type: 'integer', description: 'Timeout in milliseconds (default 60000). Ignored when run_in_background is set.' },
      run_in_background: { type: 'boolean', description: 'Start the command as a background job and return its id instead of waiting for it.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          success: { type: 'boolean', required: true },
          exitCode: { oneOf: [{ type: 'integer' }, { type: 'null' }], required: true },
          timedOut: { type: 'boolean', required: true },
          stdout: { type: 'string', required: true },
          stderr: { type: 'string', required: true },
          truncated: { type: 'boolean', required: true },
          durationMs: { type: 'integer', required: true },
          outcome: { type: 'string', enum: ['unknown'], description: 'Present when the connection died while the command was running: the remote side may have executed it, so check before re-running.' },
          jobId: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.jobId !== undefined
        ? `started background job ${value.jobId} on the remote host\ncollect it with job_output ${value.jobId} (job_kill to stop it)`
        : renderExec(value)),
    },
    async execute (args, exec) {
      const alias = String(args.alias ?? '')
      const command = String(args.command ?? '')
      const cwd = typeof args.cwd === 'string' && args.cwd !== '' ? args.cwd : undefined
      // A remote command runs as the remote login user with that user's full
      // permissions, so the session's mode is the only thing that can speak for
      // "view only" — nothing downstream can confine the process. Without this,
      // `read-only` + `rm file` succeeded and reported exit 0.
      try {
        assertRemoteCommandAllowed(sessionSandboxPolicy(ctx, exec), 'run a remote command', `ssh://${alias}`)
      } catch (error) {
        // A refusal is the single most interesting audit entry there is: it is
        // the one case where "did anything run on the host?" has a definite
        // answer (no), and a reader of the log otherwise sees a gap.
        engine.audit?.record({
          at: Date.now(),
          alias,
          command,
          channel: 'exec',
          durationMs: 0,
          refused: true,
          ...(cwd === undefined ? {} : { cwd }),
          ...(sessionIdOf(exec) === undefined ? {} : { sessionId: sessionIdOf(exec) }),
          error: error instanceof Error ? error.message : String(error),
        })
        return {
          success: false,
          exitCode: null,
          timedOut: false,
          stdout: '',
          stderr: '',
          truncated: false,
          durationMs: 0,
          error: error instanceof Error ? error.message : String(error),
        }
      }
      // The confirmation gate sits AFTER the mode gate and BEFORE anything
      // touches the host. Two gates, two different questions: the mode asks
      // "is this session allowed to run commands at all", the policy asks
      // "should this particular command be confirmed first". A user in
      // `danger-full-access` still gets the confirmation.
      // Which gate let the command through, for the audit row. Set by the
      // confirmation gate (allowlist hit / a fresh confirmation / a rule this
      // session already agreed to) and passed down to `engine.exec`.
      let decision
      const refusal = await confirmRemoteCommand({
        approval: approvalOf?.(),
        policyFor: () => confirmationPolicyOf(ctx, engine, alias),
        command,
        exec,
        sessionId: sessionIdOf(exec),
        onAllowed: (applied) => { decision = applied },
        action: 'run a remote command',
        target: `ssh://${alias}`,
      })
      if (refusal !== undefined) {
        // A refusal is the single most interesting audit entry there is: it is
        // the one case where "did anything run on the host?" has a definite
        // answer (no).
        engine.audit?.record({
          at: Date.now(),
          alias,
          command,
          channel: 'exec',
          durationMs: 0,
          refused: true,
          ...(cwd === undefined ? {} : { cwd }),
          ...(sessionIdOf(exec) === undefined ? {} : { sessionId: sessionIdOf(exec) }),
          error: refusal,
        })
        return {
          success: false,
          exitCode: null,
          timedOut: false,
          stdout: '',
          stderr: '',
          truncated: false,
          durationMs: 0,
          error: refusal,
        }
      }
      // Running inside a detached workspace is running the workspace. A cwd
      // outside one (the login directory, a scratch path) is host operation
      // and stays available — that is what "keep the SSH connection" means.
      try {
        if (cwd !== undefined) engine.assertNotDisabled(alias, cwd)
      } catch (error) {
        return {
          success: false,
          exitCode: null,
          timedOut: false,
          stdout: '',
          stderr: '',
          truncated: false,
          durationMs: 0,
          error: error instanceof Error ? error.message : String(error),
        }
      }
      if (args.run_in_background === true) {
        return await startBackgroundExec(ctx, engine, alias, command, { cwd, ...(decision === undefined ? {} : { policy: decision.policy, rule: decision.rule }) }, exec)
      }
      try {
        return await engine.exec(alias, command, {
          cwd,
          timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
          signal: exec?.signal,
          channel: 'exec',
          ...(decision === undefined ? {} : { policy: decision.policy, rule: decision.rule }),
          sessionId: sessionIdOf(exec),
        })
      } catch (error) {
        return {
          success: false,
          exitCode: null,
          timedOut: false,
          stdout: '',
          stderr: '',
          truncated: false,
          durationMs: 0,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    },
  })
}

/**
 * Run a remote command as a background job, when the deployment has jobs.
 *
 * The job seam is optional: a composition without `ctx.jobs` (or without a
 * controller serving this owner) cannot collect a job id, so the command runs
 * inline instead of returning an id nobody can read. The job's output ring is
 * fed from the command's own stdout/stderr as it runs, and its cancel hook
 * aborts the in-flight run.
 *
 */
async function startBackgroundExec (ctx, engine, alias, command, options, exec) {
  const jobs = ctx?.get?.('jobs') ?? ctx?.jobs
  // A job is owned by the calling agent; without one there is nobody whose
  // session could collect the id, so the run degrades to inline.
  const owner = exec?.agent
  if (jobs === undefined || jobs === null || typeof jobs.start !== 'function' || owner === undefined) {
    // No job seam: degrade to a synchronous run rather than promising an id.
    try {
      const outcome = await engine.exec(alias, command, { ...options, signal: exec?.signal, channel: 'background', sessionId: sessionIdOf(exec) })
      return { ...outcome, error: outcome.error ?? 'background jobs are unavailable in this deployment; the command ran inline' }
    } catch (error) {
      return {
        success: false,
        exitCode: null,
        timedOut: false,
        stdout: '',
        stderr: '',
        truncated: false,
        durationMs: 0,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }
  const controller = new AbortController()
  const onOuterAbort = () => { controller.abort() }
  if (exec?.signal !== undefined && exec.signal !== null && typeof exec.signal.addEventListener === 'function') {
    if (exec.signal.aborted === true) controller.abort()
    else exec.signal.addEventListener('abort', onOuterAbort, { once: true })
  }
  let jobId
  try {
    const handle = jobs.start({
      owner,
      kind: 'ssh-exec',
      label: `${alias}: ${command.length > 60 ? `${command.slice(0, 60)}…` : command}`,
      run: (job) => {
        void (async () => {
          try {
            const outcome = await engine.exec(alias, command, { ...options, signal: controller.signal, channel: 'background', sessionId: sessionIdOf(exec) })
            if (outcome.stdout !== '') job.append(outcome.stdout)
            if (outcome.stderr !== '') job.append(outcome.stderr)
            job.updateProgress(`exit ${outcome.exitCode === null ? 'unknown' : outcome.exitCode}`)
          } catch (error) {
            job.append(`${error instanceof Error ? error.message : String(error)}\n`)
          }
        })()
        return {
          cancel: () => { controller.abort() },
        }
      },
    })
    jobId = handle.id
  } catch (error) {
    // Starting can refuse (no controller for this owner, job limit reached).
    // That is not the command's failure, so report it plainly.
    return {
      success: false,
      exitCode: null,
      timedOut: false,
      stdout: '',
      stderr: '',
      truncated: false,
      durationMs: 0,
      error: `could not start a background job: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  return {
    success: true,
    exitCode: null,
    timedOut: false,
    stdout: '',
    stderr: '',
    truncated: false,
    durationMs: 0,
    jobId,
  }
}

/**
 * The session's resolved sandbox policy, for a tool that mutates without going
 * through `ctx.fs`.
 *
 * Thin adapter over {@link sessionPolicyOf}: a tool receives the execution
 * context, not the session, so the unwrapping lives here once instead of at
 * every call site.
 *
 * The WHOLE policy is returned rather than just the mode, because two things
 * downstream need more than the mode: the workspace root bounds a
 * `workspace-write` upload, and the `unresolved` mark keeps a broken resolver
 * from being reported as a mode the user chose.
 *
 * @returns {{mode: string, workspaceRoot?: string, unresolved?: true, reason?: string} | undefined}
 *   the policy, `undefined` when the composition confines nothing.
 */
function sessionSandboxPolicy (ctx, exec) {
  return sessionPolicyOf(ctx, exec?.agent?.session)
}

/**
 * The session a tool call belongs to, as the audit records it.
 *
 * A command AUDIT row has to answer "which conversation ran this", and the
 * session id is the only stable key for that: the workspace path moves when the
 * root is renamed, and the alias names the host rather than the caller. Absent
 * when the composition passes no agent (a background restore, a probe), which is
 * exactly when "no session" is the truth.
 *
 * @returns {string|undefined} the session id, clipped by the ring itself.
 */
function sessionIdOf (exec) {
  const id = exec?.agent?.session?.id
  return typeof id === 'string' && id !== '' ? id : undefined
}

/** Move a file's bytes between this machine and a remote host. */
function transferTool (engine, ctx, router) {
  return defineTool({
    name: 'ssh_workspace_transfer',
    description: 'Copy a file between THIS MACHINE and a remote SSH host over SFTP, without routing its bytes through the conversation. ' +
      'direction=upload sends a local file up; direction=download pulls a remote file down. Both stream in chunks, so large files are fine, and an upload is published atomically (the destination keeps its old content until the copy completes). ' +
      'An UPLOAD lands only inside a mounted ssh:// workspace (or that host\'s /tmp) and answers to the session sandbox mode, exactly like the write tool — mounting is not a permission, so a path on no mounted root is refused before any byte is sent. ' +
      'A DOWNLOAD writes to THIS machine and answers to the same mode: read-only refuses it, and workspace-write keeps the local file inside the session\'s local workspace or this machine\'s temp area (a remote session has no local workspace, so download there goes to the machine temp directory). danger-full-access may write anywhere. ' +
      'Use this to push a build artifact or pull a log — not for editing files, which the read / write / edit tools already do inside a mounted ssh:// workspace. ' +
      'Triggers: upload to server, download from server, copy file to remote, pull a file locally, scp.',
    parameters: {
      alias: { type: 'string', required: true, description: 'Host alias from ssh_workspace_hosts.' },
      direction: { type: 'string', enum: ['upload', 'download'], required: true, description: 'upload = this machine → remote host; download = remote host → this machine.' },
      localPath: { type: 'string', required: true, description: 'Absolute path on THIS machine (source for upload, destination for download).' },
      remotePath: { type: 'string', required: true, description: 'Absolute path on the REMOTE host (destination for upload, source for download).' },
      recursive: { type: 'boolean', description: 'Move a whole directory tree, in either direction. Symlinks inside a downloaded tree are skipped and listed, never followed.' },
      exclude: {
        // A STRING, not an array: the Host's argument validator accepts only
        // primitive parameter types (asserted by `tool-schemas-smoke`), so a
        // JSON array never reaches `execute`. Commas and newlines both separate
        // rules, because a caller writing several naturally reaches for either.
        type: 'string',
        description: 'Tree transfers only: paths to skip, applied in BOTH directions. Separate rules with commas or newlines. A bare name matches any path segment (`node_modules`); `*` is a wildcard that does not cross `/` and `**` crosses it; a rule containing `/` is anchored at the tree root (`build/output`); a trailing `/` restricts it to directories (`tmp/`); a leading `!` re-includes, and the LAST matching rule decides. Not .gitignore: no per-directory files, no ancestor rules.',
      },
      onConflict: {
        type: 'string',
        enum: ['overwrite', 'skip', 'rename', 'refuse'],
        description: 'What to do when the destination already exists: overwrite (default), skip (leave it and report), rename (write beside it as name.1), or refuse (fail before writing).',
      },
      resume: {
        type: 'boolean',
        description: 'Upload only: continue a previous partial upload where it stopped instead of re-sending the whole file. The partial is kept when a resumable attempt fails, and discarded automatically when the source has changed since it was written.',
      },
      verify: {
        type: 'boolean',
        description: 'Hash both sides with SHA-256 and compare before reporting success. Costs one extra full read; needs sha256sum, shasum or openssl on the host, and says so when none is there.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          bytes: { type: 'integer' },
          files: { type: 'integer' },
          skipped: { type: 'boolean' },
          // The recursive branch has ALWAYS returned these three, and none of
          // them was declared. `additionalProperties: false` means a host that
          // validates the result rejects the whole call — so a tree transfer's
          // answer was either silently stripped or refused, depending on the
          // deployment, and the caller never saw which files were skipped.
          skippedFiles: { type: 'integer' },
          skippedLinks: { type: 'array', items: { type: 'string' } },
          excludedPaths: { type: 'integer' },
          // Which fast path a recursive transfer used. Reported because it is
          // the answer to "why was that slow": a host without tar runs the
          // per-file walk, and that is a fact about the host, not the tool.
          mode: { type: 'string', enum: ['packed', 'incremental', 'per-file'] },
          path: { type: 'string' },
          verified: { type: 'boolean' },
          verification: { type: 'string' },
          note: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.ok === true
        ? `transferred ${value.bytes ?? 0} bytes${value.files === undefined ? '' : ` across ${value.files} file(s)`}`
        : `transfer failed: ${value.error ?? 'unknown error'}`),
    },
    async execute (args, exec) {
      const alias = String(args.alias ?? '')
      const direction = args.direction === 'download' ? 'download' : 'upload'
      const localPath = String(args.localPath ?? '')
      const remotePath = String(args.remotePath ?? '')
      try {
        engine.assertNotDisabled(alias, remotePath)
        // An upload is a WRITE to the remote host, so it answers to the session's
        // sandbox mode even though it does not travel through `ctx.fs` (which is
        // where the mode is enforced for read/write/edit). A download only reads
        // the remote side and writes to THIS machine, so it is not gated here.
        if (direction === 'upload') {
          const policy = sessionSandboxPolicy(ctx, exec)
          // A policy that cannot be RESOLVED is a wiring problem, not a mode the
          // user chose; saying so is the only version of this message the user
          // can act on, because switching to `read-only` would not fix it either.
          if (policy?.unresolved === true) {
            return {
              ok: false,
              error: `cannot upload to "${remotePath}": the session's sandbox policy could not be resolved (${policy.reason}), so this write was refused rather than run unchecked. ` +
                'This is a wiring problem, not a mode you chose — switching the session mode will not help.',
            }
          }
          // The MODE question is answered by the same helper the router uses, so
          // an upload cannot be permitted under a mode that denies a `write` —
          // including a mode string this plugin does not recognise. Unlike the
          // router, this result is returned as text rather than thrown, so the
          // host never appends its escalation hint and the way out is spelled
          // out here instead.
          const modeRefusal = writeModeRefusal(policy?.mode, remotePath, 'upload')
          if (modeRefusal !== undefined) {
            const way = policy?.mode === 'read-only'
              ? 'Switch the session to workspace-write or danger-full-access.'
              : 'Set the session to one of the three recognised modes.'
            return { ok: false, error: `${modeRefusal} — ${way} Every remote write route (write / edit / upload / command execution) answers to the same mode.` }
          }
          // The same workspace SCOPE rule the router applies to write/edit, so an
          // upload cannot land where a write would be refused: `workspace-write`
          // means "inside THIS session's workspace" (or the host temp area), not
          // "anywhere on a mounted host". Without this the two write paths would
          // disagree.
          const scoped = workspaceWriteScopeRefusal(policy?.mode, writeScopeRootOf(policy), {
            alias,
            remotePath,
            displayPath: `ssh://${alias}${remotePath.startsWith('/') ? '' : '/'}${remotePath}`,
          })
          if (scoped !== undefined) return { ok: false, error: scoped }
        }
        // A DOWNLOAD reads the remote side but WRITES this machine, through
        // `node:fs` — outside `ctx.fs`, so the host's own sandbox never sees it.
        // Leaving it ungated made `read-only` a lie (and let a remote file land
        // on `~/.ssh/authorized_keys`). It answers to the same mode, and under
        // `workspace-write` it lands only where the local backend would allow:
        // the session's local workspace or this machine's temp area. A remote
        // session has no local workspace, so its downloads go to temp; use
        // danger-full-access when a path elsewhere is genuinely wanted.
        if (direction === 'download') {
          const policy = sessionSandboxPolicy(ctx, exec)
          if (policy?.unresolved === true) {
            return {
              ok: false,
              error: `cannot download to "${localPath}": the session's sandbox policy could not be resolved (${policy.reason}), so this write was refused rather than run unchecked. ` +
                'This is a wiring problem, not a mode you chose — switching the session mode will not help.',
            }
          }
          const modeRefusal = writeModeRefusal(policy?.mode, localPath, 'download')
          if (modeRefusal !== undefined) {
            const way = policy?.mode === 'read-only'
              ? 'Switch the session to workspace-write or danger-full-access.'
              : 'Set the session to one of the three recognised modes.'
            return { ok: false, error: `${modeRefusal} — ${way} A download writes THIS machine, so it answers to the same mode as write / edit / upload.` }
          }
          if (policy?.mode === 'workspace-write') {
            const workspaceRoot = typeof policy.workspaceRoot === 'string' && !isRemotePath(policy.workspaceRoot)
              ? policy.workspaceRoot
              : undefined
            const inTemp = isWithinLocalRoot(tmpdir(), localPath)
            const inWorkspace = workspaceRoot !== undefined && isWithinLocalRoot(workspaceRoot, localPath)
            if (!inTemp && !inWorkspace) {
              return {
                ok: false,
                error: `cannot download to "${localPath}": file access denied under workspace-write mode — a download writes this machine, and this mode only permits its temp area` +
                  (workspaceRoot === undefined ? '' : ' or the session\'s local workspace') +
                  '. Download to the temp directory first, or switch the session to danger-full-access for a path elsewhere. ' +
                  'Reading the remote file does not need this: read / glob / grep work over SFTP.',
              }
            }
          }
        }
        if (args.recursive === true) {
          // The exclusion list is passed to BOTH directions: it is one set of
          // rules, and a caller that excluded `node_modules` on the way up
          // means the same thing on the way down. The parameter is a string
          // because the Host validates only primitive types, so both separators
          // a caller might reach for are honored, and blank pieces are dropped
          // rather than treated as "exclude nothing named ''".
          const exclude = typeof args.exclude === 'string'
            ? args.exclude.split(/[\n,]+/u).map(rule => rule.trim()).filter(rule => rule !== '')
            : undefined
          // One front door for both directions: it picks packed / incremental /
          // per-file from the probed capabilities and always reports which one
          // ran, so a "slow" transfer is explainable instead of mysterious.
          const result = await transferTree(engine, {
            direction,
            alias,
            localPath,
            remotePath,
            roots: router?.roots,
            signal: exec?.signal,
            onConflict: args.onConflict,
            exclude,
            verify: args.verify === true,
          })
          return {
            ok: true,
            mode: result.mode,
            bytes: result.bytes,
            files: result.files,
            ...(result.skipped === 0 ? {} : { skippedFiles: result.skipped }),
            ...(result.excluded === 0 ? {} : { excludedPaths: result.excluded }),
            // Links are reported rather than followed, and saying so is the
            // whole difference between "your tree came down" and "your tree
            // came down except the parts I silently decided to ignore".
            ...(direction === 'download' && Array.isArray(result.links) && result.links.length !== 0
              ? { skippedLinks: result.links }
              : {}),
            // Packed verification compares the whole archive, not each file;
            // `verification` says which, so `verified` cannot be read as
            // something stronger than it is.
            ...(result.verified === undefined
              ? {}
              : { verified: result.verified.matches === true, verification: result.verified.mode }),
            // Resume has no meaning for a stream written in one pass; saying so
            // is better than accepting the flag and ignoring it.
            ...(args.resume === true && result.resumeSupported === false
              ? { note: 'resume is not supported in packed mode; the whole tree was sent' }
              : {}),
          }
        }
        const result = await transferFile(engine, {
          alias,
          direction,
          localPath,
          remotePath,
          roots: router?.roots,
          signal: exec?.signal,
          onConflict: args.onConflict,
          verify: args.verify === true,
          resume: args.resume === true,
        })
        return {
          ok: true,
          bytes: result.bytes,
          ...(result.skipped === true ? { skipped: true } : {}),
          ...(result.path === undefined ? {} : { path: result.path }),
          ...(result.verified === undefined ? {} : { verified: result.verified }),
          ...(result.verification === undefined ? {} : { verification: result.verification }),
          ...(result.note === undefined ? {} : { note: result.note }),
        }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
  })
}

/**
 * Run commands in a persistent remote shell that keeps its state.
 *
 * `ssh_workspace_exec` starts a fresh process per call, so a `cd` or an exported
 * variable is forgotten immediately. This tool keeps one POSIX shell alive per
 * (host, session), so successive calls behave like typing into one terminal.
 *
 * It speaks POSIX shell on purpose: the deployment's own persistent bash/pwsh
 * tools build their command line for THIS machine's dialect, which a remote
 * host cannot run.
 */
function shellTool (ctx, engine, shells, approvalOf) {
  return defineTool({
    name: 'ssh_workspace_shell',
    description: 'Run a command in a PERSISTENT shell on a remote SSH host: `cd`, exported variables and background jobs survive between calls, like one terminal you keep using. ' +
      'The remote shell is POSIX `sh`, so use POSIX syntax even if the calling machine is Windows (the deployment\'s own pwsh/bash tools speak the local dialect and cannot drive a remote host). ' +
      'Use ssh_workspace_exec for a one-off command; use this when the next command depends on the previous one\'s directory or variables. ' +
      'Pass close: true to end the session, or session: "name" to keep independent shells side by side. ' +
      'Triggers: persistent remote shell, cd then run, keep state on server, interactive remote command, second command in same directory.',
    parameters: {
      alias: { type: 'string', required: true, description: 'Host alias from ssh_workspace_hosts.' },
      command: { type: 'string', description: 'POSIX shell command. Omit when closing a session.' },
      session: { type: 'string', description: 'Session name, so several independent shells can coexist (default "default").' },
      close: { type: 'boolean', description: 'Close the session and release it instead of running a command.' },
      timeoutMs: { type: 'integer', description: 'How long to wait for the command to finish (default 60000).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          output: { type: 'string' },
          exitCode: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
          session: { type: 'string' },
          reused: { type: 'boolean' },
          reopened: { type: 'boolean' },
          startedIn: { type: 'string' },
          closed: { type: 'integer' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (value.ok !== true) return text(`remote shell failed: ${value.error ?? 'unknown error'}`)
        if (value.closed !== undefined) return text(`closed ${value.closed} remote shell session(s)`)
        // `reopened` is the case that must not read as "continued": the previous
        // shell died with its connection, so anything the caller exported or
        // changed in it is gone — only the START directory is put back. Saying
        // "started" (what the code used to say) loses the fact that a session
        // they were relying on ended; saying "continued" would be a lie.
        const verb = value.reused === true
          ? 'continued'
          : value.reopened === true ? 'reopened (previous shell had ended; exported variables and background jobs are gone)' : 'started'
        const lines = [
          `${verb} session "${value.session ?? 'default'}"`,
          `exit ${value.exitCode === null || value.exitCode === undefined ? 'unknown' : value.exitCode}`,
        ]
        if (value.reopened === true && value.startedIn !== undefined) {
          lines.push(`the session starts in ${value.startedIn} again, which is where it was opened — not necessarily where the previous shell had cd'd to`)
        }
        if ((value.output ?? '') !== '') lines.push('', value.output)
        return text(lines.join('\n'))
      },
    },
    async execute (args, exec) {
      const alias = String(args.alias ?? '')
      const session = typeof args.session === 'string' && args.session.trim() !== '' ? args.session.trim() : 'default'
      if (args.close === true) {
        try {
          return { ok: true, closed: shells.close(alias, session), session }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      }
      const command = typeof args.command === 'string' ? args.command : ''
      if (command.trim() === '') return { ok: false, session, error: 'command is required unless close is set' }
      // Closing a session mutates nothing, so it stays available in every mode.
      // Running one is arbitrary remote execution — the same act as
      // ssh_workspace_exec, and refused through the same shared gate so the two
      // cannot drift apart.
      try {
        assertRemoteCommandAllowed(sessionSandboxPolicy(ctx, exec), 'run a command in a remote shell', `ssh://${alias}`)
      } catch (error) {
        return { ok: false, session, error: error instanceof Error ? error.message : String(error) }
      }
      // Same gate as `ssh_workspace_exec`, on the same text: a persistent shell
      // is arbitrary remote execution — the reason it can keep state is that it
      // is a live terminal — so a policy that guards one and not the other
      // guards nothing.
      let decision
      {
        const refusal = await confirmRemoteCommand({
          approval: approvalOf?.(),
          policyFor: () => confirmationPolicyOf(ctx, engine, alias),
          command,
          exec,
          sessionId: sessionIdOf(exec),
          onAllowed: (applied) => { decision = applied },
          action: 'run a command in a remote shell',
          target: `ssh://${alias}`,
        })
        if (refusal !== undefined) return { ok: false, session, error: refusal }
      }
      try {
        const result = await shells.run(alias, command, {
          session,
          timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
          signal: exec?.signal,
          sessionId: sessionIdOf(exec),
          ...(decision === undefined ? {} : { policy: decision.policy, rule: decision.rule }),
        })
        return {
          ok: true,
          output: result.output,
          exitCode: result.exitCode,
          session,
          reused: result.reused,
          ...(result.reopened === true ? { reopened: true } : {}),
          ...(result.cwd === undefined ? {} : { startedIn: result.cwd }),
        }
      } catch (error) {
        return { ok: false, session, error: error instanceof Error ? error.message : String(error) }
      }
    },
  })
}

/**
 * Ask the REMOTE host to listen and hand each connection back to this machine
 * (`ssh -R`).
 *
 * It is a separate tool rather than a flag on {@link forwardTool} because the
 * two move connections in OPPOSITE directions and the arguments that matter
 * differ: a local listener is described by the port it binds here, a remote one
 * by the interface it binds THERE — and binding anything but loopback there
 * publishes the tunnel to whoever can route to that host. A shared tool with a
 * `direction` switch would make that difference a branch inside the handler,
 * exactly where a caller cannot see it.
 *
 */
function reverseForwardTool (reverseForwards) {
  return defineTool({
    name: 'ssh_workspace_reverse_forward',
    description: 'Make a port on the REMOTE SSH host listen and forward each connection back to a port on THIS machine (reverse port forwarding, like `ssh -R`): a remote browser, build, or teammate reaches a service you run locally. ' +
      'The mirror image of ssh_workspace_forward. Pass remotePort 0 to let the remote host pick a free port; the bound port comes back in remotePort. ' +
      'remoteHost defaults to 127.0.0.1 — anything else EXPOSES the tunnel beyond the host, and the reply says so. ' +
      'The tunnel lives with the SSH connection: if it drops the remote listener goes with it, so re-open it afterwards. Close it with ssh_workspace_unforward. ' +
      'Triggers: reverse forward, ssh -R, expose local service to remote host, remote host reaches my localhost.',
    parameters: {
      alias: { type: 'string', required: true, description: 'Host alias from ssh_workspace_hosts.' },
      localPort: { type: 'integer', required: true, description: 'Port on THIS machine to hand connections to — the service you want the remote side to reach.' },
      remotePort: { type: 'integer', required: true, description: 'Port the REMOTE host should listen on. Pass 0 to let it pick a free one (recommended when you do not need a fixed number).' },
      remoteHost: { type: 'string', description: 'Remote interface to bind (default 127.0.0.1, loopback only). 0.0.0.0 exposes the tunnel to everything that can route to the host.' },
      localHost: { type: 'string', description: 'Local host to dial (default 127.0.0.1).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          id: { type: 'string', required: true },
          alias: { type: 'string', required: true },
          localHost: { type: 'string', required: true },
          localPort: { type: 'integer', required: true },
          remoteHost: { type: 'string', required: true },
          remotePort: { type: 'integer', required: true },
          requestedRemotePort: { type: 'integer', required: true },
          exposed: { type: 'boolean', required: true },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.ok
        ? [
            `remote listener: ${value.alias}:${value.remoteHost}:${value.remotePort} → local ${value.localHost}:${value.localPort}`,
            ...(value.requestedRemotePort === 0 ? [`the host assigned port ${value.remotePort}`] : []),
            ...(value.exposed ? [`WARNING: ${value.remoteHost} is not loopback — anything that can route to ${value.alias} can reach your local port.`] : []),
            `close it with ssh_workspace_unforward id=${value.id}`,
          ].join('\n')
        : `reverse forward failed: ${value.error ?? 'unknown error'}`),
    },
    async execute (args) {
      const alias = String(args.alias ?? '').trim()
      try {
        const forward = await reverseForwards.open(alias, {
          localPort: args.localPort,
          remotePort: args.remotePort,
          ...(typeof args.remoteHost === 'string' ? { remoteHost: args.remoteHost } : {}),
          ...(typeof args.localHost === 'string' ? { localHost: args.localHost } : {}),
        })
        return {
          ok: true,
          id: forward.id,
          alias: forward.alias,
          localHost: forward.localHost,
          localPort: forward.localPort,
          remoteHost: forward.remoteHost,
          remotePort: forward.remotePort,
          requestedRemotePort: forward.requestedRemotePort,
          exposed: forward.exposed === true,
        }
      } catch (error) {
        return {
          ok: false,
          id: '',
          alias,
          localHost: '',
          localPort: 0,
          remoteHost: '',
          remotePort: 0,
          requestedRemotePort: 0,
          exposed: false,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    },
  })
}

/** The URL a forwarded port is reachable at, from the local side. */
function forwardUrl (forward) {
  const host = forward.localHost === '0.0.0.0' || forward.localHost === '::' ? 'localhost' : forward.localHost
  return `http://${host}:${forward.localPort}`
}

/** Map a remote port to a local one (SSH port forwarding). */
function forwardTool (forwards) {
  return defineTool({
    name: 'ssh_workspace_forward',
    description: 'Map a port on a remote SSH host to this machine (SSH port forwarding, like `ssh -L`): a remote dev server or service becomes reachable locally at the returned http://localhost:<port> URL. ' +
      'Use it after starting a dev server on the remote host so the user can open it in a browser. Opening the same remote target again returns the existing forward. ' +
      'The forward lives with the SSH connection: if the connection drops it closes, and calling this tool again re-opens it. Close it with ssh_workspace_unforward when done. ' +
      'Triggers: preview remote dev server, forward port, port mapping, access remote service locally, expose localhost.',
    parameters: {
      alias: { type: 'string', required: true, description: 'Host alias from ssh_workspace_hosts.' },
      remotePort: { type: 'integer', required: true, description: 'Port to reach ON THE REMOTE HOST, e.g. 5173 for a Vite dev server or 3000 for a Node app.' },
      localPort: { type: 'integer', description: 'Local port to listen on. Default: the same number as remotePort; if it is busy an available port is picked instead. Pass 0 to let the OS choose.' },
      remoteHost: { type: 'string', description: 'Host the SSH server dials on its side (default 127.0.0.1 — the remote service itself).' },
      localHost: { type: 'string', description: 'Local interface to listen on (default 127.0.0.1 — this machine only; use 0.0.0.0 to expose to the LAN).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          id: { type: 'string', required: true },
          alias: { type: 'string', required: true },
          localHost: { type: 'string', required: true },
          localPort: { type: 'integer', required: true },
          remoteHost: { type: 'string', required: true },
          remotePort: { type: 'integer', required: true },
          url: { type: 'string', required: true },
          reused: { type: 'boolean', required: true },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.ok
        ? [
            `${value.reused ? 'already forwarding' : 'forwarding'} ${value.localHost}:${value.localPort} → ${value.alias}:${value.remoteHost}:${value.remotePort}`,
            `open: ${value.url}`,
            `close it with ssh_workspace_unforward id=${value.id}`,
          ].join('\n')
        : `forward failed: ${value.error ?? 'unknown error'}`),
    },
    async execute (args) {
      const alias = String(args.alias ?? '').trim()
      try {
        const forward = await forwards.open(alias, {
          remotePort: args.remotePort,
          ...(args.localPort !== undefined ? { localPort: args.localPort } : {}),
          ...(typeof args.remoteHost === 'string' ? { remoteHost: args.remoteHost } : {}),
          ...(typeof args.localHost === 'string' ? { localHost: args.localHost } : {}),
        })
        return {
          ok: true,
          id: forward.id,
          alias: forward.alias,
          localHost: forward.localHost,
          localPort: forward.localPort,
          remoteHost: forward.remoteHost,
          remotePort: forward.remotePort,
          url: forwardUrl(forward),
          reused: forward.reused === true,
        }
      } catch (error) {
        return {
          ok: false,
          id: '',
          alias,
          localHost: '',
          localPort: 0,
          remoteHost: '',
          remotePort: 0,
          url: '',
          reused: false,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    },
  })
}

/** Close a port forward opened by ssh_workspace_forward. */
function unforwardTool (forwards, reverseForwards) {
  return defineTool({
    name: 'ssh_workspace_unforward',
    description: 'Close a port forward opened by ssh_workspace_forward and release its local port. The id comes from ssh_workspace_forward or ssh_workspace_status. ' +
      'Accepts both ids (local listeners and ssh -R remote listeners). Triggers: stop port forward, close port mapping, release local port.',
    parameters: {
      id: { type: 'string', required: true, description: 'Forward id, e.g. fwd-1.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          closed: { type: 'boolean', required: true },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.ok
        ? `forward ${value.closed ? 'closed' : 'not found (already closed?)'}`
        : `unforward failed: ${value.error ?? 'unknown error'}`),
    },
    async execute (args) {
      const id = String(args.id ?? '')
      try {
        // Two managers, two id spaces (`fwd-*` local listeners, `rfwd-*` remote
        // ones). Trying local first keeps the common case one lookup; the
        // reverse manager only exists when this build wired it.
        if (forwards.close(id)) return { ok: true, closed: true }
        const closedReverse = reverseForwards === undefined ? false : reverseForwards.close(id)
        return { ok: true, closed: closedReverse }
      } catch (error) {
        return { ok: false, closed: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
  })
}

// ---------------------------------------------------------------------------
// Which commands need confirming first — a speed bump, never a sandbox
// ---------------------------------------------------------------------------
//
// A confirmation prompt is NOT containment: the process runs on the remote host
// with the login user's full rights, and no pattern matching changes that. The
// prompt and the tools it guards sit in one file so that stays visible.
//
// The fence is elsewhere: `lib/mode-gate.js` decides what may be written at all
// and fails closed. This decides what gets asked about, on top of that fence,
// and fails closed too — an unreadable policy, an unknown mode or a missing
// approver all end in "do not run", because the alternative is a prompt that
// quietly stopped being asked.

/**
 * Built-in rule sets, each a list of literal patterns.
 *
 * `substring` rules are checked against the raw command; `regex` rules are
 * anchored nowhere and matched case-insensitively. Both are intentionally
 * permissive in what they catch and shallow in what they promise.
 */
export const RULE_SETS = Object.freeze({
  /** Deleting things, overwriting a disk, moving a mount aside. */
  destructive: Object.freeze({
    label: 'destructive',
    substrings: Object.freeze([
      'rm -rf', 'rm -fr', 'rm -r', 'rm --recursive', 'rmdir',
      'mkfs', 'dd if=', 'dd of=', ':>', 'truncate', 'shred',
      'git reset --hard', 'git clean -fd', 'git checkout --',
      '> /dev/sd', 'chmod -R', 'chown -R',
    ]),
    regexes: Object.freeze([
      // `> file` that is not `>>`, `>&`, `2>` or a redirect into /dev/null.
      String.raw`(^|\s)>\s*(?!\/dev\/null)[^\s&]`,
    ]),
  }),
  /** Privilege escalation. */
  privileged: Object.freeze({
    label: 'privileged',
    substrings: Object.freeze(['sudo', 'su -', 'su root', 'doas', 'pkexec']),
    regexes: Object.freeze([String.raw`(^|\s)su(\s|$)`]),
  }),
  /** Changing the machine's lifecycle or its boot configuration. */
  system: Object.freeze({
    label: 'system',
    substrings: Object.freeze([
      'shutdown', 'reboot', 'halt', 'poweroff', 'init 0', 'init 6',
      'systemctl stop', 'systemctl disable', 'systemctl mask',
      'service . stop', 'iptables', 'nft ', 'ufw ', 'kill -9', 'killall', 'pkill',
      'crontab -r', 'userdel', 'groupdel', 'passwd ',
    ]),
    regexes: Object.freeze([]),
  }),
})

/** The order rules are evaluated in: the first match names the reason. */
const RULE_ORDER = Object.freeze(['destructive', 'privileged', 'system'])

/**
 * The default policy for a session.
 *
 * `off` by default, on purpose. A plugin that starts confirming every command
 * the moment it is installed is a plugin people uninstall; the point of the
 * feature is that turning it on must be a choice, and the choice must be
 * visible in the panel.
 */
export const DEFAULT_POLICY = Object.freeze({
  /** 'off' | 'all' | 'rules' */
  mode: 'off',
  /** When mode is 'rules', which rule sets apply. */
  rules: Object.freeze(['destructive', 'privileged', 'system']),
})

/**
 * Normalize a policy object read from config or the store.
 *
 * Unknown modes and unknown rule names are DROPPED, and a policy that is
 * unrecognisable falls back to `off` — but a policy that names a real mode with
 * no usable rules becomes `off` too, rather than "on, matching nothing". That
 * distinction matters: "rules mode with zero rules" would silently confirm
 * nothing while the panel said confirmation was enabled.
 *
 */
export function normalizePolicy (value) {
  if (value === null || typeof value !== 'object') return { mode: 'off', rules: [...DEFAULT_POLICY.rules] }
  const mode = value.mode
  if (mode === 'all') return { mode: 'all', rules: [...DEFAULT_POLICY.rules] }
  if (mode !== 'rules' && mode !== 'allowlist') return { mode: 'off', rules: [...DEFAULT_POLICY.rules] }
  const requested = Array.isArray(value.rules) ? value.rules : DEFAULT_POLICY.rules
  const rules = requested.filter(name => typeof name === 'string' && name in RULE_SETS)
  if (rules.length === 0) return { mode: 'off', rules: [...DEFAULT_POLICY.rules] }
  // `allowlist` keeps the rule sets too: a command that misses the host's
  // allowlist is confirmed, and the rule that WOULD have caught it is the most
  // useful thing the prompt can say. The per-host rules themselves live in the
  // host store and are merged in by `confirmationPolicyOf`.
  return { mode, rules: [...new Set(rules)] }
}

/**
 * Test one command against one rule set.
 *
 * @param {string} command - the command text as the caller wrote it.
 */
export function matchRule (command, rule) {
  const text = String(command ?? '')
  if (text.trim() === '') return undefined
  const lower = text.toLowerCase()
  for (const needle of rule.substrings) {
    if (lower.includes(needle.toLowerCase())) return needle
  }
  for (const source of rule.regexes) {
    let regex
    try {
      regex = new RegExp(source, 'iu')
    } catch {
      // A malformed rule must not silently disable the rest of the policy.
      continue
    }
    const found = regex.exec(text)
    if (found !== null) return found[0].trim()
  }
  return undefined
}

/**
 * Decide whether one command needs confirmation.
 *
 * The precedence is the one the panel documents: **the host's allowlist beats
 * the global rule sets, and everything else beats nothing.** A hit runs without a
 * prompt (and is audited as `policy: "allowlist"`), because that is the entire
 * point of writing the rule down.
 *
 * In `allowlist` mode a MISS is always confirmed — it does not fall open through
 * the rule sets. That is a deliberate reading of "this host may run the listed
 * commands, confirm the rest": a mode whose whole purpose is an explicit list
 * must not quietly allow everything the list does not mention. The matching
 * global rule (if any) is still reported, because "destructive pattern `rm -rf`"
 * is a better sentence than "not on the list".
 *
 */
export function needsConfirmation (command, policy) {
  // The host allowlist applies in every mode except `off`: a rule written for
  // this host is the operator saying "this one, without asking".
  if (policy?.mode !== 'off' && Array.isArray(policy?.allow) && policy.allow.length > 0) {
    const verdict = matchAllowlist(command, policy.allow)
    if (verdict.allow === true) {
      return {
        confirm: false,
        allowed: true,
        policy: 'allowlist',
        rule: verdict.rule,
        reason: `the command is on this host's allowlist (${verdict.rule})`,
      }
    }
  }
  if (policy?.mode === 'all') {
    return {
      confirm: true,
      rule: 'all',
      policy: 'all',
      reason: 'every remote command is set to require confirmation',
    }
  }
  if (policy?.mode === 'allowlist') {
    for (const name of RULE_ORDER) {
      if (!policy.rules.includes(name)) continue
      const rule = RULE_SETS[name]
      const matched = matchRule(command, rule)
      if (matched !== undefined) {
        return {
          confirm: true,
          rule: name,
          matched,
          policy: 'allowlist',
          reason: `${rule.label} pattern ${JSON.stringify(matched)}, and the command is not on this host's allowlist`,
        }
      }
    }
    return {
      confirm: true,
      rule: 'allowlist-miss',
      policy: 'allowlist',
      reason: 'the command is not on this host\'s allowlist, so it needs confirmation',
    }
  }
  if (policy?.mode !== 'rules') return { confirm: false }
  for (const name of RULE_ORDER) {
    if (!policy.rules.includes(name)) continue
    const rule = RULE_SETS[name]
    const matched = matchRule(command, rule)
    if (matched !== undefined) {
      return {
        confirm: true,
        rule: name,
        matched,
        policy: 'rules',
        reason: `${rule.label} pattern ${JSON.stringify(matched)}`,
      }
    }
  }
  return { confirm: false }
}

/**
 * The sentence a refusal carries when there is no way to ask.
 *
 * A policy that is ON but cannot reach an approver must not run the command.
 * The reason has to say which of the two situations it is — "no approval
 * service in this deployment" versus "this call is outside a turn" — because the
 * first is a deployment fact and the second is something the caller can wait
 * out.
 *
 * @returns {string} the refusal.
 */
export function approvalUnavailableMessage (kind, verdict) {
  const why = verdict?.reason ?? 'this command matches a confirmation rule'
  const because = kind === 'no-turn'
    ? 'a confirmation can only be asked during an open turn, and this call is not in one'
    : 'this deployment exposes no approval service, so the confirmation cannot be asked'
  return `refusing to run: ${why}, but ${because}. Approve it from a session turn, or switch the confirmation policy off. This is a confirmation gate, not a sandbox — the command would have run with the remote user's full rights.`
}

/**
 * Confirmation decisions the user asked to remember for the REST OF A SESSION.
 *
 * Keyed by session id and then by the rule that fired (`all`, `destructive`,
 * `privileged`, `system`, `allowlist-miss`), not by the command text: "stop
 * asking me about rm" is what the checkbox means, and an exact-command key would
 * make it inert on the very next variation. The map is memory-only on purpose —
 * a promise that dies with the conversation is the whole point, and persisting
 * it would quietly turn a prompt into an allowlist nobody wrote.
 *
 * The Host owns session lifetime; the plugin calls `forgetSessionRules` from its
 * session-disposal listener so the map cannot outlive its session in a
 * long-running process.
 */
const rememberedRules = new Map()
/**
 * How many conversations may hold remembered rules at once.
 *
 * Only reached in a process that never observes session disposal; the cap keeps
 * a leak of unanswered promises from becoming a leak of memory.
 */
const MAX_REMEMBERED_SESSIONS = 64

/** Is `ruleKey` remembered for this session? */
export function rememberedRule (sessionId, ruleKey) {
  if (typeof sessionId !== 'string' || sessionId === '') return false
  const keys = rememberedRules.get(sessionId)
  return keys !== undefined && keys.has(ruleKey)
}

/** Remember `ruleKey` for the rest of this session. Returns false when there is no session. */
export function rememberRuleForSession (sessionId, ruleKey) {
  if (typeof sessionId !== 'string' || sessionId === '') return false
  let keys = rememberedRules.get(sessionId)
  if (keys === undefined) {
    // A long-lived process that never sees a disposal event must not grow this
    // map without bound: the OLDEST session's promises are the least likely to
    // be asked about again, so they are the ones dropped.
    if (rememberedRules.size >= MAX_REMEMBERED_SESSIONS) {
      const oldest = rememberedRules.keys().next().value
      rememberedRules.delete(oldest)
    }
    keys = new Set()
    rememberedRules.set(sessionId, keys)
  }
  keys.add(ruleKey)
  return true
}

/** Drop what this session asked to remember (its conversation ended). */
export function forgetSessionRules (sessionId) {
  if (typeof sessionId !== 'string') return false
  return rememberedRules.delete(sessionId)
}

/** How many sessions currently hold remembered rules (tests and diagnostics). */
export function rememberedSessionCount () {
  return rememberedRules.size
}

/**
 * Ask for confirmation when the policy says so, refusing when nobody can answer.
 *
 * ## Why this returns a string instead of throwing
 *
 * The three call sites (exec, background exec, persistent shell) all report
 * failures as a value, and two of them have an audit entry to write first. A
 * throw would force each of them to wrap the call and re-derive the message, and
 * the one that forgot would run the command.
 *
 * ## Why "cannot ask" refuses
 *
 * `approval.request()` fails closed in the Host, and this mirrors it. The
 * alternative — running the command because the approver was missing — would
 * mean the gate silently stopped existing in exactly the deployment that cannot
 * show a prompt, which is the worst possible place for a silent gap.
 *
 * @returns {Promise<string|undefined>} a refusal message, or undefined to proceed.
 */
export async function confirmRemoteCommand (options) {
  const policy = options.policyFor(options.command)
  const verdict = needsConfirmation(options.command, policy)
  if (verdict.confirm !== true) {
    // An allowlist hit is a decision the caller should AUDIT — it ran, and the
    // reason has to be in the trail.
    if (verdict.allowed === true) options.onAllowed?.({ policy: verdict.policy, rule: verdict.rule })
    return undefined
  }
  const sessionId = options.sessionId
  // A rule this session already agreed to does not prompt again. Checked before
  // the approval service so a missing approver cannot turn "stop asking" into a
  // refusal.
  if (rememberedRule(sessionId, verdict.rule)) {
    options.onAllowed?.({ policy: 'session-remembered', rule: verdict.rule })
    return undefined
  }
  const approval = options.approval
  // No service at all: a deployment fact, and it refuses.
  if (approval === undefined || approval === null || typeof approval.request !== 'function') {
    return approvalUnavailableMessage('unavailable', verdict)
  }
  let outcome
  try {
    outcome = await approval.request({
      agent: options.exec?.agent,
      toolName: 'ssh_workspace_exec',
      callId: options.exec?.callId,
      reason: `remote command on ${options.target}: ${verdict.reason}`,
      signal: options.exec?.signal,
      // The checkbox only means something when the decision is scoped to a
      // conversation; without a session there is nothing to remember it FOR.
      remember: typeof sessionId === 'string' && sessionId !== '',
    })
  } catch (error) {
    // A thrown request is either "not in a turn" or a broken service; both end
    // in refusal, and the message has to say which one the caller can act on.
    const message = error instanceof Error ? error.message : String(error)
    return approvalUnavailableMessage(/turn/u.test(message) ? 'no-turn' : 'unavailable', verdict)
  }
  const remember = outcome === 'allowed-for-session' ||
    (outcome !== null && typeof outcome === 'object' && outcome.outcome === 'allowed' && outcome.remember === true)
  const allowed = outcome === 'allowed-once' || outcome === 'allowed-for-session' ||
    (outcome !== null && typeof outcome === 'object' && outcome.outcome === 'allowed')
  if (allowed) {
    if (remember && rememberRuleForSession(sessionId, verdict.rule)) {
      options.onAllowed?.({ policy: 'session-remembered', rule: verdict.rule })
    } else {
      options.onAllowed?.({ policy: 'confirmed', rule: verdict.rule })
    }
    return undefined
  }
  if (outcome === 'cancelled') {
    return `the confirmation for this remote command was cancelled, so it did not run (${verdict.reason})`
  }
  if (outcome === 'unavailable') return approvalUnavailableMessage('unavailable', verdict)
  return `the remote command was not approved, so it did not run (${verdict.reason})`
}
