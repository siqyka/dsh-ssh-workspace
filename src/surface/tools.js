/**
 * Agent tools for the remote-workspace plugin: host discovery, mount/unmount,
 * status, remote exec and persistent shells, and port forwards. File contents
 * are served by `ctx.fs` over SFTP, so read/write/edit need no duplicate tools.
 *
 * @module @shiqyka/dsh-ssh-workspace/tools
 */

import { SCHEMA_VERSION } from '../core/diagnostics.js'
import { publicAuditRow } from '../engine/command-log.js'
import { renderSelfCheck, selfCheck } from '../report/capabilities.js'
import { buildSupportBundle, diagnose, DIAGNOSIS_VERSION, renderDiagnosis } from '../report/report.js'
import { ownershipSnapshotCopy } from './ownership.js'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { formatRemotePath, isRemotePath, isRemotePathUnder, normalizeRemotePath, parseRemotePath, remoteBasename, unfoldRemoteSpelling, workspaceEntityPath } from '../core/protocol.js'
import { parseCompilerDiagnostics } from '../core/compiler-diagnostics.js'
import { transferTree } from '../transfer/packed.js'
import { withSftpTimeout } from '../fs/sftp-timeout.js'
import { transferFile } from '../transfer/transfer.js'
import { isWithinLocalRoot } from '../transfer/transfer-rules.js'
import { assertRemoteCommandAllowed, extraRemoteRootsOf, sessionPolicyOf, workspaceWriteScopeRefusal, writeModeRefusal, writeScopeRootOf } from '../core/mode-gate.js'
import { requirePeer } from '../core/peers.js'
import { projectValue } from '../core/tool-schema.js'
import { classifyTransferVerification, transferVerificationFields } from '../core/transfer-verification.js'
import { oldestProbe, renderStatus, STATUS_OUTPUT_SCHEMA, statusProvenance, text } from './status.js'

/** Resolve the Host's defineTool lazily; a missing peer is reported by the activation probe. */
function hostDefineTool (definition) {
  try {
    return requirePeer('@deepseek-ai/dsh-tools').defineTool(definition)
  } catch {
    return definition
  }
}

// Every ssh_workspace_* tool operates on the plugin's SSH hosts and forwards;
// none of them runs against the Host execution target. Omitting `host`
// declares "local only", which an exec-host session refuses with
// HOST_UNSUPPORTED before policy or execute runs — so every definition
// states `independent`.

/**
 * Declare a tool, projecting the RESULT onto its own output schema.
 *
 * The Host rejects undeclared keys (`additionalProperties: false`) and
 * declared `undefined` values, so projecting bounds drift to dropped fields.
 * Drops are recorded and drained by `tests/surface/tool-results-smoke.mjs`; a silent
 * drop would hide producer/schema drift the way the `skippedFiles` regression did.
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
        // A failing projection must not replace the tool's own result.
        return value
      }
    },
  })
}

/**
 * Projection drops since the last drain, bounded at PROJECTION_DROP_LIMIT.
 *
 * @type {Array<{tool: string, path: string, reason: string}>}
 */
const projectionDrops = []
const PROJECTION_DROP_LIMIT = 100

/** Append one projection's drops to the ring. */
function recordProjectionDrops (name, dropped) {
  if (!Array.isArray(dropped)) return
  for (const entry of dropped) {
    if (projectionDrops.length >= PROJECTION_DROP_LIMIT) return
    projectionDrops.push({ tool: String(name ?? ''), path: String(entry?.path ?? ''), reason: String(entry?.reason ?? '') })
  }
}

/**
 * Take every drop recorded since the previous call, so one test's drops cannot
 * satisfy another's assertion.
 */
export function drainProjectionDrops () {
  return projectionDrops.splice(0, projectionDrops.length)
}

/** Wrap text as the single content block these tools render. */
export { text }

/**
 * Host aliases that have a cached capability probe. The cache is the only
 * source for "hosts we have facts about": pool and mounted roots exclude
 * unprobed or forward-only hosts.
 */
function probedAliases (engine) {
  try {
    return [...(engine.capabilities?.keys?.() ?? [])]
  } catch {
    return []
  }
}

/**
 * Package version for diagnostic reports, cached; `'unknown'` on read failure
 * so an unreadable package.json cannot break the status tool.
 */
let pluginVersionCache
function pluginVersionOf () {
  if (pluginVersionCache === undefined) {
    try {
      pluginVersionCache = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version ?? 'unknown'
    } catch {
      pluginVersionCache = 'unknown'
    }
  }
  return pluginVersionCache
}

/** Render the host table. */
function renderHosts (hosts, extra = {}) {
  // "Empty" and "unreadable" must not render the same.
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
  // outcome 'unknown' means the connection died after the command was
  // accepted; say it may have completed before showing captured output.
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
 * Advisory notes for capabilities the probe found missing (false); unknown
 * stays silent rather than claiming a tool is absent.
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

/** Resolve the deployment's workspace registry, when one is mounted. */
function registryOf (ctx) {
  try {
    return ctx.get('workspaceRegistry')
  } catch {
    return undefined
  }
}

/**
 * Register a remote directory as a durable DSH workspace. Uses the registry's
 * `createCanonical` because `create()` realpaths with Node fs, which cannot
 * resolve an ssh:// URI.
 */
async function registerWorkspace (registry, workspacePath, title) {
  const existing = registry.list().find(entity => workspaceEntityPath(entity, registry) === workspacePath)
  if (existing !== undefined) return { id: String(existing.id ?? workspacePath), created: false }
  if (typeof registry.createCanonical !== 'function') {
    throw new Error('this deployment\'s workspace registry cannot register a remote path; start a session with cwd set to the ssh:// path instead')
  }
  const entity = await registry.createCanonical(workspacePath, title)
  return { id: String(entity.id ?? workspaceEntityPath(entity, registry) ?? workspacePath), created: true }
}

/**
 * Confirmation policy for one tool call, read from live config on every call
 * so panel changes apply without reloading the plugin.
 */
function confirmationPolicyOf (ctx) {
  try {
    return normalizePolicy(ctx?.config?.confirmCommands)
  } catch {
    // Unreadable config must not disable the gate; `off` is the honest
    // reading of "no policy configured".
    return normalizePolicy(undefined)
  }
}

export function workspaceTools (ctx, engine, router, forwards, shells, reverseForwards, remoteSkills) {
  // `ctx.get` on a missing service throws in some Host versions; guard the
  // lookup in one place.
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
    execTool(ctx, engine, approvalOf, router),
    transferTool(engine, ctx, router),
    // Only offer shell persistence when a shell manager is actually wired.
    ...(shells === undefined ? [] : [shellTool(ctx, shells, approvalOf)]),
    forwardTool(forwards),
    unforwardTool(forwards, reverseForwards),
    // Same rule for reverse forwards: no manager means the feature is not wired.
    ...(reverseForwards === undefined ? [] : [reverseForwardTool(reverseForwards, approvalOf)]),
  ]
}

/** List the SSH hosts this workspace can mount. */
function hostsTool (engine) {
  return defineTool({
    name: 'ssh_workspace_hosts',
    host: 'independent',
    description: 'List SSH hosts for remote workspaces (plugin store + concrete Host blocks from ~/.ssh/config). Use an alias with ssh_workspace_mount or ssh_workspace_exec. ' +
      'Triggers: remote host, server list, ssh alias.',
    parameters: {
      query: { type: 'string', description: 'Case-insensitive filter on alias, host, user, description or tags; space- or comma-separated terms must all match.' },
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
                // Opt-in transport flags: declared because they change what a
                // connection does (agent forwarding is a security grant).
                agentForward: { type: 'boolean' },
                compress: { type: 'boolean' },
                // Ordering signal: "recent first", matching the panel's sort.
                lastUsedAt: { type: 'integer', description: 'Epoch milliseconds of the last successful use, when the host has been used.' },
                // ssh-config keywords this plugin ignores, reported per host
                // so a silently unused setting cannot look active.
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
          // Returned by `execute` and required under `additionalProperties:
          // false`: `skipped` carries reasons, `storeError` separates "no hosts"
          // from "cannot see the hosts".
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
      const terms = (typeof args.query === 'string' ? args.query : '').toLowerCase().split(/[\s,，]+/u).filter(Boolean)
      const listing = engine.store.listing?.() ?? { rows: engine.store.rows(), skipped: [] }
      let rows = listing.rows
      if (terms.length > 0) {
        rows = rows.filter(row => {
          const haystack = [row.alias, row.host, row.user, row.description ?? '', ...(row.tags ?? [])].join(' ').toLowerCase()
          return terms.every(term => haystack.includes(term))
        })
      }
      // A skipped host is not a missing host: keep "none" distinct from "cannot see".
      return {
        hosts: rows,
        ...(listing.skipped?.length > 0 ? { skipped: listing.skipped.map(entry => entry.reason) } : {}),
        ...(listing.storeError === undefined ? {} : { storeError: listing.storeError }),
      }
    },
  })
}

/**
 * Prove a remote path exists and is a directory, through the raw connection.
 * Never through `engine.fs`: the router enforces the detached fence, so a probe
 * through it would make re-mounting or enabling a detached workspace impossible.
 * SFTP's bare "No such file" is rewritten to name the alias and path.
 */
async function assertRemoteDirectory (engine, alias, remotePath) {
  await engine.withSftp(alias, async (sftp) => {
    const stats = await withSftpTimeout(sftp, 'stat', remotePath, done => sftp.stat(remotePath, done)).catch((error) => {
      // ssh2 surfaces SFTP status 2 (SSH_FX_NO_SUCH_FILE); the regex fallback
      // covers transports reporting the wrong code.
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
    host: 'independent',
    description: 'Mount a remote SSH directory as a DSH workspace and return its ssh:// path. Inside it, read/write/edit and pwsh/bash operate on the remote host. Verify the directory exists first (ssh_workspace_exec ls). ' +
      'Triggers: open remote folder, work on server, mount remote directory.',
    parameters: {
      alias: { type: 'string', required: true, description: 'Host alias from ssh_workspace_hosts.' },
      remotePath: { type: 'string', required: true, description: 'Absolute remote directory path, e.g. /home/user/project.' },
      title: { type: 'string', description: 'Workspace display title (default: directory name).' },
      register: { type: 'boolean', description: 'Register as a durable workspace in the workspace list (default true).' },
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
        // Verify the directory before anything durable is written. Probe the raw
        // connection so re-mounting a detached workspace still works.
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
    host: 'independent',
    description: 'Stop serving a mounted remote workspace. detach (default) keeps the record and sessions (ssh_workspace_enable restores it). deregister also drops the record and archives its sessions (files kept, never deleted). ' +
      'Triggers: close remote folder, unmount/disconnect/detach workspace.',
    parameters: {
      workspacePath: { type: 'string', required: true, description: 'ssh:// workspace path returned by ssh_workspace_mount.' },
      mode: { type: 'string', enum: ['detach', 'deregister'], description: 'detach (default) keeps record/sessions; deregister drops record and archives sessions (never deletes files).' },
      archiveSessions: { type: 'boolean', description: 'Archive workspace sessions (default: false for detach, true for deregister; reversible).' },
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
      // Enable, disable and the registry all key on one spelling; repair a
      // doubled path before the probe and every record lookup below.
      const workspacePath = unfoldRemoteSpelling(String(args.workspacePath ?? '').trim())
      const mode = args.mode === 'deregister' ? 'deregister' : 'detach'
      // Archiving follows record deletion: a kept record keeps its sessions visible.
      const archiveSessions = typeof args.archiveSessions === 'boolean' ? args.archiveSessions : mode !== 'detach'
      try {
        const wasMounted = router.disableRoot(workspacePath)
        engine.store.entryStore.disableWorkspace(workspacePath)
        const registry = registryOf(ctx)
        const entity = registry?.list?.().find(candidate => workspaceEntityPath(candidate, registry) === workspacePath)
        const archived = archiveSessions && entity !== undefined && typeof registry?.archiveSession === 'function'
          ? await archiveSessionIds(registry, entity.sessionIds ?? [])
          : { ok: [], failed: [] }
        let deregistered = false
        if (mode === 'deregister' && entity !== undefined && typeof registry?.delete === 'function') {
          await registry.delete(entity.id)
          deregistered = true
        }
        if (mode === 'deregister') {
          // A deleted record must clear the persisted detached mark and the
          // runtime fence too, or the panel keeps a stale re-enable button.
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
 * Archive sessions in one batch, collecting per-session failures so one
 * refusal (e.g. running work) does not cost the rest.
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
    host: 'independent',
    description: 'Re-enable a detached remote workspace and unarchive its sessions. The remote directory must still exist. ' +
      'Triggers: re-enable remote workspace, mount again, restore detach.',
    parameters: {
      workspacePath: { type: 'string', required: true, description: 'Detached ssh:// workspace path.' },
      unarchiveSessions: { type: 'boolean', description: 'Unarchive workspace sessions (default true).' },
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
      // The probe, the mount, the detached mark and the registry lookup must
      // all use the same folded spelling.
      const workspacePath = unfoldRemoteSpelling(String(args.workspacePath ?? '').trim())
      const unarchiveSessions = args.unarchiveSessions !== false
      try {
        const parts = parseRemotePath(workspacePath)
        if (parts === undefined) throw new Error(`not a remote workspace path: ${JSON.stringify(workspacePath)}`)
        // Probe the raw connection: the router is what serves the detached
        // fence, so a probe through it would refuse every enable.
        await assertRemoteDirectory(engine, parts.alias, parts.remotePath)
        const mounted = router.addRoot(parts.alias, parts.remotePath)
        engine.store.entryStore.enableWorkspace(workspacePath)
        // Same rule as the route: enabling serves the path again, it does not
        // create a workspace record the user never asked for.
        const registry = registryOf(ctx)
        const entity = registry?.list?.().find(candidate => workspaceEntityPath(candidate, registry) === workspacePath)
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

/** Unarchive sessions in one batch, collecting per-session failures. */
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
 * Bundle input for the status tool, using the same field names the route hands
 * `buildSupportBundle` so both reports agree. `hostVersion` is unknowable here;
 * an optional collaborator that throws must not fail a status call.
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
    // Absent means "not measured", never "nothing stranded".
    ...(engine.ownership === undefined ? {} : { ownership: ownershipSnapshotCopy(engine.ownership) }),
    ...(remoteSkills === undefined ? {} : { remoteSkills: remoteSkills.describe() }),
    events: engine.diagnostics?.list(20) ?? [],
    hosts: listing.rows ?? [],
    hostsSkipped: listing.skipped ?? [],
    ...(listing.storeError === undefined ? {} : { storeError: listing.storeError }),
    dependencyFailures: engine.dependencyFailures ?? [],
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
    commands: (engine.audit?.list?.(50) ?? []).map(publicAuditRow),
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
    host: 'independent',
    description: 'Report mounted remote workspaces, live SSH connections, open port forwards, and whether the filesystem seam is serving remote paths. ' +
      'Triggers: remote workspace status, ssh connection up, mounted folders, port forwarding status.',
    parameters: {},
    output: {
      schema: STATUS_OUTPUT_SCHEMA,
      render: (_args, value) => renderStatus(value),
    },
    async execute () {
      // One gather, shared by the bundle, diagnosis and provenance, so they
      // cannot describe moments apart.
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
          // Generation distinguishes sessions: a remote process from an older
          // generation may still be running.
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
            ...(entry.stopReason === undefined ? {} : { stopReason: entry.stopReason }),
          })),
        }),
        // Same three facts as the panel's /status: switched on, in flight, failed.
        autoConnect: (() => { try { return engine.store?.entryStore?.autoConnectHosts?.() ?? [] } catch { return [] } })(),
        connecting: [...new Set([...(engine.autoConnectPending ?? []), ...(engine.acquiring?.keys?.() ?? [])])],
        failures: engine.failureRows?.() ?? [],
        ...(shells === undefined ? {} : { shells: shells.list() }),
        events: engine.diagnostics?.list(10) ?? [],
        // Portable redacted report, safe to paste into an issue.
        diagnosticsSchemaVersion: SCHEMA_VERSION,
        diagnosticsText: engine.diagnostics?.exportText?.({ limit: 20 }) ?? '',
        upstreamWorkarounds: (engine.upstreamWorkarounds ?? []).map(entry => ({
          id: entry.id,
          probe: entry.probe,
          detail: entry.detail,
        })),
        // One row per seam; absent is normal and the current table separates
        // "not applicable" from "not installed".
        seams: (engine.seams ?? []).map(entry => ({
          id: entry.id,
          state: entry.state,
          detail: entry.detail,
        })),
        // Detached structural copy; absent means "not measured yet".
        ...(engine.ownership === undefined ? {} : { ownership: ownershipSnapshotCopy(engine.ownership) }),
        // Present only when this composition has a `skills` registry.
        ...(remoteSkills === undefined ? {} : { remoteSkills: remoteSkills.describe() }),
        // A host key shown on a first connection but not confirmed: the
        // connection was refused and the user must confirm the fingerprint.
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
        // Derived from the probe cache, not re-probed: status is a read and
        // must not dial every host.
        selfCheck: probedAliases(engine).map(alias => {
          const report = selfCheck(engine.capabilities.get(alias), engine.environmentOf(alias))
          return { alias, missing: report.missing, rows: report.rows, text: renderSelfCheck(report) }
        }),
        ...(engine.audit === undefined ? {} : {
          commands: engine.audit.list(20).map(publicAuditRow),
          auditText: engine.audit.exportText(20),
        }),
        ...(engine.audit === undefined ? {} : { supportBundle: buildSupportBundle(bundleInput) }),
        // Verdict from the same bundleInput; `text` included so an agent reads
        // the sentence rather than reassembling it.
        diagnosis: (() => {
          const report = diagnose(bundleInput)
          return {
            version: DIAGNOSIS_VERSION,
            state: report.state,
            error: report.error,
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

/** A diagnostic path that cannot be attributed stays raw and unopenable. */
function unmappedExecPath (rawPath) {
  return { path: rawPath, openable: false }
}

/** Remote absolute roots this alias currently serves, from `router.listRoots()`. */
function remoteRootPaths (alias, roots) {
  const paths = []
  if (alias === '' || !Array.isArray(roots)) return paths
  for (const root of roots) {
    if (typeof root !== 'string' || !isRemotePath(root)) continue
    try {
      const parsed = parseRemotePath(unfoldRemoteSpelling(root))
      if (parsed !== undefined && parsed.alias === alias) paths.push(parsed.remotePath)
    } catch { /* a malformed root attributes nothing */ }
  }
  return paths
}

/** Canonical `ssh://alias/abs` when `remoteAbs` sits inside a mounted root. */
function mountedTarget (alias, remoteAbs, roots) {
  if (alias === '' || typeof remoteAbs !== 'string' || !remoteAbs.startsWith('/')) return undefined
  let normalized
  try {
    normalized = normalizeRemotePath(remoteAbs)
  } catch {
    return undefined
  }
  for (const root of remoteRootPaths(alias, roots)) {
    try {
      if (isRemotePathUnder(root, normalized)) return formatRemotePath(alias, normalized)
    } catch { /* an unusable root path matches nothing */ }
  }
  return undefined
}

/** Map an explicit `ssh://<alias>/...` spelling (never across hosts). */
function mapRemoteSpelling (rawPath, alias, roots) {
  let parsed
  try {
    parsed = parseRemotePath(unfoldRemoteSpelling(rawPath))
  } catch {
    return unmappedExecPath(rawPath)
  }
  if (parsed === undefined || parsed.alias !== alias) return unmappedExecPath(rawPath)
  const target = mountedTarget(alias, parsed.remotePath, roots)
  if (target === undefined) return unmappedExecPath(rawPath)
  return { path: target, openable: true, target }
}

/** Map an absolute remote POSIX path, which must stay inside a mounted root. */
function mapRemoteAbsolute (rawPath, alias, roots) {
  const target = mountedTarget(alias, rawPath, roots)
  if (target === undefined) return unmappedExecPath(rawPath)
  return { path: target, openable: true, target }
}

/** Map a `local:` scheme or Windows drive path only through local passthrough. */
function mapLocalPassthrough (rawPath, passthrough) {
  if (typeof passthrough?.matches !== 'function') return unmappedExecPath(rawPath)
  let matched = false
  try {
    matched = passthrough.matches(rawPath) === true
  } catch {
    matched = false
  }
  if (!matched) return unmappedExecPath(rawPath)
  let target = rawPath
  try {
    const spelling = passthrough.localSpelling?.(rawPath)
    if (typeof spelling === 'string' && spelling !== '') target = spelling
  } catch { /* the matched spelling itself remains the target */ }
  return { path: target, openable: true, target }
}

/** Base remote directory for a relative diagnostic path, or undefined. */
function remoteBaseOf (cwd, sessionCwd, alias) {
  for (const candidate of [cwd, sessionCwd]) {
    if (typeof candidate !== 'string' || candidate === '') continue
    if (candidate.startsWith('/')) return candidate
    if (!isRemotePath(candidate)) continue
    try {
      const parsed = parseRemotePath(unfoldRemoteSpelling(candidate))
      if (parsed !== undefined && parsed.alias === alias) return parsed.remotePath
    } catch { /* try the next candidate */ }
  }
  return undefined
}

/** Map a relative path against exec cwd / session cwd, then the mounted roots. */
function mapRelativeRemote (rawPath, alias, cwd, sessionCwd, roots) {
  const base = remoteBaseOf(cwd, sessionCwd, alias)
  if (base === undefined) return unmappedExecPath(rawPath)
  let abs
  try {
    abs = normalizeRemotePath(`${base}/${rawPath}`)
  } catch {
    return unmappedExecPath(rawPath)
  }
  const target = mountedTarget(alias, abs, roots)
  if (target === undefined) return unmappedExecPath(rawPath)
  return { path: rawPath, openable: true, target }
}

/**
 * Attribute one diagnostic path to a target the session may open.
 *
 * Pure and synchronous. Satisfies the FF/30 boundary: relative paths resolve
 * against the exec/session cwd, absolute remote paths must stay inside a
 * mounted root of the same host, `local:`/drive paths need local passthrough
 * approval, and nothing is guessed across hosts. Attribution failure returns
 * `openable: false` without a `target` key.
 *
 * @param {string} rawPath - path exactly as it appeared in the diagnostic.
 * @param {{alias?: string, cwd?: string, sessionCwd?: string, roots?: string[], passthrough?: {matches?: Function, localSpelling?: Function}}} context
 *   execution context assembled by `execDiagnosticContext`.
 * @returns {{path: string, openable: boolean, target?: string}} mapping result.
 */
export function mapExecDiagnosticPath (rawPath, context) {
  const raw = typeof rawPath === 'string' ? rawPath.trim() : ''
  if (raw === '') return unmappedExecPath('')
  const alias = typeof context?.alias === 'string' ? context.alias : ''
  const cwd = typeof context?.cwd === 'string' && context.cwd !== '' ? context.cwd : undefined
  const sessionCwd = typeof context?.sessionCwd === 'string' && context.sessionCwd !== '' ? context.sessionCwd : undefined
  const roots = Array.isArray(context?.roots) ? context.roots : []
  if (isRemotePath(raw)) return mapRemoteSpelling(raw, alias, roots)
  if (raw.startsWith('/')) return mapRemoteAbsolute(raw, alias, roots)
  if (raw.startsWith('local:') || /^[A-Za-z]:[\\/]/u.test(raw)) return mapLocalPassthrough(raw, context?.passthrough)
  return mapRelativeRemote(raw, alias, cwd, sessionCwd, roots)
}

/** Session cwd for diagnostics: live workingDirectory, then header cwd. */
function diagnosticSessionCwd (ctx, session) {
  try {
    const workingDirectory = ctx?.get?.('workingDirectory')
    const live = workingDirectory?.get?.(session)
    if (typeof live === 'string' && live !== '') return live
  } catch { /* unreadable projection: fall back to header cwd */ }
  try {
    const cwd = session?.header?.cwd
    if (typeof cwd === 'string' && cwd !== '') return cwd
  } catch { /* unreadable session header */ }
  return undefined
}

/** Served remote roots, read defensively from the router. */
function diagnosticRoots (router) {
  try {
    const roots = router?.listRoots?.()
    return Array.isArray(roots) ? roots.filter(root => typeof root === 'string') : []
  } catch {
    return []
  }
}

/** Conservative context for `mapExecDiagnosticPath`; never throws. */
function execDiagnosticContext (ctx, router, args, exec) {
  try {
    const passthrough = (() => {
      try { return router?.passthrough } catch { return undefined }
    })()
    return {
      alias: String(args?.alias ?? ''),
      cwd: typeof args?.cwd === 'string' && args.cwd !== '' ? args.cwd : undefined,
      sessionCwd: diagnosticSessionCwd(ctx, exec?.agent?.session),
      roots: diagnosticRoots(router),
      passthrough,
    }
  } catch {
    return { alias: '', cwd: undefined, sessionCwd: undefined, roots: [], passthrough: undefined }
  }
}

/** Parse diagnostics from an exec result; failures never affect the call. */
function collectExecDiagnostics (result, ctx, router, args, exec) {
  try {
    const stdout = typeof result?.stdout === 'string' ? result.stdout : ''
    const stderr = typeof result?.stderr === 'string' ? result.stderr : ''
    const text = [stdout, stderr].filter(part => part !== '').join('\n')
    if (text === '') return []
    const context = execDiagnosticContext(ctx, router, args, exec)
    const parsed = parseCompilerDiagnostics(text, {
      resolvePath: (rawPath) => mapExecDiagnosticPath(rawPath, context),
    })
    return parsed.diagnostics
  } catch {
    return []
  }
}

/** One rendered diagnostic line for the plain-text exec renderer. */
function diagnosticLine (diagnostic) {
  const where = typeof diagnostic?.target === 'string' && diagnostic.target !== ''
    ? diagnostic.target
    : String(diagnostic?.path ?? '')
  const col = diagnostic?.col !== undefined ? `:${diagnostic.col}` : ''
  return `- [${diagnostic?.severity ?? 'info'}] ${where}:${diagnostic?.line ?? 0}${col} ${diagnostic?.message ?? ''}`
}

/** Append a bounded plain-text diagnostic list to an exec render body. */
function appendExecDiagnostics (body, diagnostics) {
  if (!Array.isArray(diagnostics) || diagnostics.length === 0) return body
  const lines = diagnostics.slice(0, 50).map(diagnosticLine)
  return `${body}\ndiagnostics (${diagnostics.length}):\n${lines.join('\n')}`
}

/** Render one exec result, keeping the background/promoted job branches. */
function renderExecTool (value) {
  if (value?.jobId === undefined) return text(appendExecDiagnostics(renderExec(value), value?.diagnostics))
  return text(value.promoted === true
    ? `the command is still running after the wait budget; promoted to background job ${value.jobId} on the remote host\ncollect it with job_output ${value.jobId} (job_kill to stop it)`
    : `started background job ${value.jobId} on the remote host\ncollect it with job_output ${value.jobId} (job_kill to stop it)`)
}

/** Run a shell command on a remote host. */
function execTool (ctx, engine, approvalOf, router) {
  return defineTool({
    name: 'ssh_workspace_exec',
    host: 'independent',
    description: 'Run a shell command on a remote SSH host without mounting (discovery, outside mounted roots, setup/build/test). Inside a mounted ssh:// workspace prefer pwsh/bash, and prefer native write / edit / apply_patch over shell redirection or rm for file writes and deletes (full ssh:// paths work across mounted hosts and keep diff cards and write fences). ' +
      'timeoutMs is a wait budget: a command still running when it expires keeps running as a background job and the call returns its jobId with promoted: true (collect with job_output, stop with job_kill). Only without a job registry is the command terminated at the budget and timedOut reported. run_in_background starts a job immediately and ignores timeoutMs. ' +
      'Never replayed after connection loss; outcome "unknown" means check before re-running. Remote commands have the login user\'s full rights and bypass the local sandbox: read-only refuses; workspace-write still runs remotely. ' +
      'Triggers: run on server, remote command, build on server.',
    parameters: {
      alias: { type: 'string', required: true, description: 'Host alias from ssh_workspace_hosts.' },
      command: { type: 'string', required: true, description: 'Command to run on the remote host.' },
      cwd: { type: 'string', description: 'Remote working directory.' },
      timeoutMs: { type: 'integer', description: 'Wait budget in milliseconds (default 60000). If the command outlives it, it keeps running as a background job and the call returns jobId with promoted: true; only deployments without a job registry terminate it. Ignored with run_in_background.' },
      run_in_background: { type: 'boolean', description: 'Run as a background job; returns its id immediately.' },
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
          promoted: { type: 'boolean', description: 'Present when the wait budget expired and the command keeps running as a background job.' },
          error: { type: 'string' },
          diagnostics: {
            type: 'array',
            description: 'Compiler diagnostics parsed from stdout/stderr (GCC/Clang and tsc). Optional: absent on refusals and background job results; empty when nothing was parsed.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                line: { type: 'integer', required: true },
                col: { type: 'integer' },
                severity: { type: 'string', enum: ['error', 'warning', 'note', 'info'], required: true },
                message: { type: 'string', required: true },
                code: { type: 'string' },
                openable: { type: 'boolean', required: true },
                target: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => renderExecTool(value),
    },
    async execute (args, exec) {
      const alias = String(args.alias ?? '')
      const command = String(args.command ?? '')
      const cwd = typeof args.cwd === 'string' && args.cwd !== '' ? args.cwd : undefined
      // Remote commands run with the login user's full rights; the session
      // mode is the only gate that can refuse "view only".
      try {
        assertRemoteCommandAllowed(sessionSandboxPolicy(ctx, exec), 'run a remote command', `ssh://${alias}`)
      } catch (error) {
        // A refusal is the one audit row with a definite "nothing ran" answer.
        engine.audit?.record({
          at: Date.now(),
          alias,
          command,
          channel: 'exec',
          origin: 'tool',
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
      // Mode gate first, then confirmation, before anything touches the host:
      // a danger-full-access session still gets the confirmation prompt.
      const refusal = await confirmRemoteCommand({
        approval: approvalOf?.(),
        policyFor: () => confirmationPolicyOf(ctx),
        command,
        exec,
        action: 'run a remote command',
        target: `ssh://${alias}`,
      })
      if (refusal !== undefined) {
        // Refusal audit entry: nothing ran on the host.
        engine.audit?.record({
          at: Date.now(),
          alias,
          command,
          channel: 'exec',
          origin: 'tool',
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
      // Running inside a detached workspace is refused; host operations in a
      // cwd outside it stay available.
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
        return await startBackgroundExec(ctx, engine, alias, command, { cwd }, exec)
      }
      const jobs = jobsOf(ctx)
      const owner = ownerIdOf(exec)
      const waitBudget = foregroundWaitBudgetOf(args)
      if (jobs !== undefined && owner !== undefined && waitBudget !== undefined && exec?.signal?.aborted !== true) {
        return await runPromotedExec({ jobs, owner, engine, alias, command, options: { cwd }, exec, budget: waitBudget })
      }
      try {
        const result = await engine.exec(alias, command, {
          cwd,
          timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
          signal: exec?.signal,
          channel: 'exec',
          origin: 'tool',
          sessionId: sessionIdOf(exec),
        })
        return { ...result, diagnostics: collectExecDiagnostics(result, ctx, router, args, exec) }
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

/** Find the job registry when it can actually start a job; `undefined` otherwise. */
function jobsOf (ctx) {
  if (ctx === undefined || ctx === null) return undefined
  // Cordis traps non-injected property reads (`ctx.jobs` throws "without
  // inject"), and `ctx.get` returns undefined when the service is absent —
  // so the two lookups must each be guarded, as in `optionalService`.
  let jobs
  try {
    jobs = typeof ctx.get === 'function' ? ctx.get('jobs') : undefined
  } catch { /* not injected here — fall through */ }
  if (jobs === undefined || jobs === null) {
    try {
      jobs = ctx.jobs
    } catch { /* not injected here — absent, not broken */ }
  }
  return jobs !== null && typeof jobs?.start === 'function' ? jobs : undefined
}

/** Clipped job label shown in the remote task list. */
function jobLabelOf (alias, command) {
  return `${alias}: ${command.length > 60 ? `${command.slice(0, 60)}…` : command}`
}

/** Append one chunk to a job's output ring; a sealed ring is not a failure. */
function appendJobOutput (job, text) {
  if (text === '') return
  try {
    job.append(text)
  } catch {
    // The ring may already be sealed when the job was cancelled.
  }
}

/**
 * Forward an outer abort to the job's own controller; returns a detach
 * function. The caller detaches when the call or the job settles so a stale
 * tool signal cannot outlive its call.
 */
function forwardAbort (outer, controller) {
  if (outer === undefined || outer === null || typeof outer.addEventListener !== 'function') return () => {}
  if (outer.aborted === true) {
    controller.abort()
    return () => {}
  }
  const forward = () => { controller.abort() }
  outer.addEventListener('abort', forward, { once: true })
  return () => { outer.removeEventListener?.('abort', forward) }
}

/** One exec failure result in the inline path's shape. */
function execErrorResult (message, durationMs = 0) {
  return {
    success: false,
    exitCode: null,
    timedOut: false,
    stdout: '',
    stderr: '',
    truncated: false,
    durationMs,
    error: message,
  }
}

/** The promoted foreground result: the job keeps running, collect it later. */
function promotedExecResult (jobId, durationMs) {
  return {
    success: true,
    exitCode: null,
    timedOut: false,
    stdout: '',
    stderr: '',
    truncated: false,
    durationMs,
    jobId,
    promoted: true,
  }
}

/** Turn an engine outcome into the job's settlement while feeding progress. */
function jobSettlement (job, outcome) {
  if (outcome.timedOut === true) {
    job.updateProgress('timed out')
    return { status: 'failed', detail: 'the command timed out' }
  }
  if (typeof outcome.error === 'string' && outcome.error !== '') {
    job.updateProgress(outcome.error)
    return { status: 'failed', detail: outcome.error }
  }
  if (outcome.success === false) {
    const detail = outcome.exitCode === null ? 'the command failed' : `exit ${outcome.exitCode}`
    job.updateProgress(detail)
    return { status: 'failed', detail }
  }
  job.updateProgress(`exit ${outcome.exitCode === null ? 'unknown' : outcome.exitCode}`)
  return { status: 'completed' }
}

/**
 * Run one exec inside a job: no remote timeout, background audit channel.
 * `onOutcome` receives the full engine result (or `undefined` plus an error
 * message when `engine.exec` threw) so a waiting foreground call can return
 * it. Resolves to `{ status, detail? }` and never rejects: `jobs.start` reads
 * `hooks.done` synchronously.
 */
function runJobExec (engine, alias, command, options, exec, controller, job, onOutcome) {
  return (async () => {
    let outcome
    try {
      outcome = await engine.exec(alias, command, {
        ...options,
        // A job outlives the call that started it: no wall-clock budget. A
        // foreground wait budget only decides when the call stops waiting.
        timeoutMs: 0,
        signal: controller.signal,
        channel: 'background',
        origin: 'background',
        sessionId: sessionIdOf(exec),
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      appendJobOutput(job, `${message}\n`)
      onOutcome(undefined, message)
      return { status: 'failed', detail: message }
    }
    appendJobOutput(job, outcome.stdout)
    appendJobOutput(job, outcome.stderr)
    onOutcome(outcome)
    return jobSettlement(job, outcome)
  })()
}

/** The wait budget for a foreground call, or `undefined` when it cannot promote. */
function foregroundWaitBudgetOf (args) {
  if (args.timeoutMs === undefined) return 60_000
  return typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs) && args.timeoutMs > 0
    ? args.timeoutMs
    : undefined
}

/**
 * Wait for a foreground exec job up to its budget: the job's own outcome
 * returns inline without a `jobId`, expiry returns `promoted: true`, and an
 * outer abort cancels the job and returns the cancellation outcome. The timer
 * and the outer listener are released on every exit; a promoted job is
 * independent afterwards and is stopped through `job_kill`.
 */
function waitForPromotedExec (pending, { budget, startedAt, jobId, controller, signal }) {
  return new Promise(resolve => {
    let done = false
    let timer
    let detach = () => {}
    const finish = (value) => {
      if (done) return
      done = true
      if (timer !== undefined) clearTimeout(timer)
      detach()
      resolve(value)
    }
    if (signal !== undefined && signal !== null && typeof signal.addEventListener === 'function') {
      const onAbort = () => {
        controller.abort()
        finish(execErrorResult('command aborted by the caller', Date.now() - startedAt))
      }
      if (signal.aborted === true) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      detach = () => { signal.removeEventListener?.('abort', onAbort) }
    }
    timer = setTimeout(() => finish(promotedExecResult(jobId, Date.now() - startedAt)), budget)
    pending.then(result => {
      if (result.outcome !== undefined) finish(result.outcome)
      else finish(execErrorResult(result.error ?? 'the command failed', Date.now() - startedAt))
    })
  })
}

/**
 * Start a foreground command as a job first, then wait up to `budget` ms.
 * The command is already running when the budget expires, so promotion never
 * kills or restarts it.
 */
async function runPromotedExec ({ jobs, owner, engine, alias, command, options, exec, budget }) {
  const startedAt = Date.now()
  const controller = new AbortController()
  let resolveOutcome
  const pending = new Promise(resolve => { resolveOutcome = resolve })
  const onOutcome = (outcome, error) => { resolveOutcome({ outcome, error }) }
  let jobId
  try {
    const handle = jobs.start({
      owner,
      kind: 'ssh-exec',
      label: jobLabelOf(alias, command),
      run: (job) => ({
        // `jobs.start` reads `hooks.done` synchronously, so `runJobExec` hands
        // back a real promise resolving to `{ status, detail? }`.
        done: runJobExec(engine, alias, command, options, exec, controller, job, onOutcome),
        cancel: () => { controller.abort() },
      }),
    })
    jobId = handle.id
  } catch (error) {
    // A start refusal (no controller, job limit) is reported plainly, not as
    // the command's failure.
    return execErrorResult(`could not start a background job: ${error instanceof Error ? error.message : String(error)}`)
  }
  return await waitForPromotedExec(pending, { budget, startedAt, jobId, controller, signal: exec?.signal })
}

/**
 * Run a remote command as a background job when the deployment has jobs.
 * Without `ctx.jobs` or a live owner it degrades to an inline run rather than
 * an unreadable id. `owner` must be the session/agent id, not the Agent object
 * (the registry looks owners up by session id). `run` must return `{ done,
 * cancel }`, with `done` resolving to `{ status, detail? }` and never rejecting:
 * `jobs.start` reads `hooks.done` synchronously.
 */
async function startBackgroundExec (ctx, engine, alias, command, options, exec) {
  const jobs = jobsOf(ctx)
  const owner = ownerIdOf(exec)
  if (jobs === undefined || owner === undefined) {
    // No job seam: degrade to a synchronous run rather than promising an id.
    try {
      const outcome = await engine.exec(alias, command, { ...options, signal: exec?.signal, channel: 'background', origin: 'background', sessionId: sessionIdOf(exec) })
      return { ...outcome, error: outcome.error ?? 'background jobs are unavailable in this deployment; the command ran inline' }
    } catch (error) {
      return execErrorResult(error instanceof Error ? error.message : String(error))
    }
  }
  const controller = new AbortController()
  const detach = forwardAbort(exec?.signal, controller)
  let jobId
  try {
    const handle = jobs.start({
      owner,
      kind: 'ssh-exec',
      label: jobLabelOf(alias, command),
      run: (job) => {
        // `jobs.start` reads `hooks.done` synchronously, so this must be a real
        // promise resolving to `{ status, detail? }` and never rejecting.
        const done = runJobExec(engine, alias, command, options, exec, controller, job, () => {})
        return {
          done: done.finally(detach),
          cancel: () => { controller.abort() },
        }
      },
    })
    jobId = handle.id
  } catch (error) {
    detach()
    // A start refusal (no controller, job limit) is reported plainly, not as
    // the command's failure.
    return execErrorResult(`could not start a background job: ${error instanceof Error ? error.message : String(error)}`)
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
 * The session's resolved sandbox policy for tools that mutate outside `ctx.fs`.
 * Returns the whole policy because upload/download also need `workspaceRoot`
 * and the `unresolved` mark. `exec.parent.token` is forwarded so a nested call
 * inside PTC inherits an execution escalation approved on the outer call.
 *
 * @returns {{mode: string, workspaceRoot?: string, additionalWritableRoots?: string[], unresolved?: true, reason?: string} | undefined}
 *   the policy, `undefined` when the composition confines nothing.
 */
function sessionSandboxPolicy (ctx, exec) {
  return sessionPolicyOf(ctx, exec?.agent?.session, exec?.parent?.token)
}

/**
 * Session id for audit attribution; stable across workspace renames, unlike
 * path or alias. `undefined` when the composition passes no agent.
 *
 * @returns {string|undefined} the session id, clipped by the ring itself.
 */
function sessionIdOf (exec) {
  const id = exec?.agent?.session?.id
  return typeof id === 'string' && id !== '' ? id : undefined
}

/**
 * Owner id a queued job must name: `exec.agent.id` (the session id), falling
 * back to `agent.session.id`; `undefined` means run inline because no registry
 * entry could collect the job.
 */
function ownerIdOf (exec) {
  const id = exec?.agent?.id
  if (typeof id === 'string' && id !== '') return id
  return sessionIdOf(exec)
}

/** Move a file's bytes between this machine and a remote host. */
function transferTool (engine, ctx, router) {
  return defineTool({
    name: 'ssh_workspace_transfer',
    host: 'independent',
    description: 'Copy files or trees between this machine and a remote SSH host over SFTP (bytes never enter the conversation). Uploads are atomic and may land only in a mounted ssh:// workspace or that host\'s /tmp. ' +
      'Session sandbox applies: read-only refuses; workspace-write confines local downloads to the local workspace or temp dir (remote sessions use temp); danger-full-access is unrestricted. ' +
      'Use for artifacts/logs, not editing mounted files. Triggers: upload/download server, scp, copy file to/from remote.',
    parameters: {
      alias: { type: 'string', required: true, description: 'Host alias from ssh_workspace_hosts.' },
      direction: { type: 'string', enum: ['upload', 'download'], required: true, description: 'upload = local → remote; download = remote → local.' },
      localPath: { type: 'string', required: true, description: 'Absolute local path (source for upload, destination for download).' },
      remotePath: { type: 'string', required: true, description: 'Absolute remote path (destination for upload, source for download).' },
      recursive: { type: 'boolean', description: 'Transfer a directory tree. Symlinks in downloaded trees are skipped and listed, never followed.' },
      exclude: {
        // A STRING, not an array: the Host validator accepts only primitive
        // parameter types (`tool-schemas-smoke`); commas and newlines both split.
        type: 'string',
        description: 'Tree only: skip rules (comma/newline-separated, both directions). Bare names match segments (`node_modules`); `*` stays in one, `**` crosses `/`; leading `/` anchors to root; trailing `/` = directory only; `!` re-includes; last match wins. Not .gitignore.',
      },
      onConflict: {
        type: 'string',
        enum: ['overwrite', 'skip', 'rename', 'refuse'],
        description: 'If destination exists: overwrite (default), skip, rename (as name.1), or refuse.',
      },
      resume: {
        type: 'boolean',
        description: 'Single-file only: resume a kept partial; resets if source size/mtime changes. Trees never resume.',
      },
      verify: {
        type: 'boolean',
        description: 'Compare SHA-256 on both sides (extra full read; host needs sha256sum, shasum or openssl). Skipped files are not hashed; packed trees hash the archive, not each file.',
      },
      stallTimeoutMs: {
        type: 'integer',
        description: 'Fail after this many milliseconds with no SFTP response (default 30000).',
      },
      timeoutMs: {
        type: 'integer',
        description: 'Max duration per file in milliseconds (default 600000); trees budget per file.',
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
          // Returned by the recursive branch; undeclared here, a validating
          // host would reject the whole result.
          skippedFiles: { type: 'integer' },
          skippedLinks: { type: 'array', items: { type: 'string' } },
          excludedPaths: { type: 'integer' },
          // Which fast path ran: a host without tar falls back to per-file.
          mode: { type: 'string', enum: ['packed', 'incremental', 'per-file'] },
          path: { type: 'string' },
          verified: { type: 'boolean' },
          verification: { type: 'string' },
          note: { type: 'string' },
          error: { type: 'string' },
        },
      },
      // Render must distinguish verified/unverified copies and skip reasons.
      render: (_args, value) => {
        const classified = classifyTransferVerification(value)
        return text(value.ok === true
          ? `transferred ${value.bytes ?? 0} bytes${value.files === undefined ? '' : ` across ${value.files} file(s)`}` +
            (classified.kind === 'skipped' ? ` — skipped: ${classified.reason ?? 'the destination already exists'}` : '') +
            (classified.kind === 'verified'
              ? ' (sha256 verified)'
              : classified.kind === 'unverified'
                ? ` (unverified: ${classified.reason})`
                : classified.kind === 'unverified-no-reason'
                  ? ' (unverified: no reason reported)'
                  : '')
          : `transfer failed: ${value.error ?? 'unknown error'}`)
      },
    },
    async execute (args, exec) {
      const alias = String(args.alias ?? '')
      const direction = args.direction === 'download' ? 'download' : 'upload'
      const localPath = String(args.localPath ?? '')
      const remotePath = String(args.remotePath ?? '')
      try {
        engine.assertNotDisabled(alias, remotePath)
        // Upload is a remote write, so it answers to the session mode even
        // though it bypasses `ctx.fs`; download is gated below.
        if (direction === 'upload') {
          const policy = sessionSandboxPolicy(ctx, exec)
          // Unresolved policy is a wiring problem; refuse rather than run unchecked.
          if (policy?.unresolved === true) {
            return {
              ok: false,
              error: `cannot upload to "${remotePath}": the session's sandbox policy could not be resolved (${policy.reason}), so this write was refused rather than run unchecked. ` +
                'This is a wiring problem, not a mode you chose — switching the session mode will not help.',
            }
          }
          // Same helper as the router, so upload cannot bypass a denied mode.
          // Returned as text so the host adds no escalation hint.
          const modeRefusal = writeModeRefusal(policy?.mode, remotePath, 'upload')
          if (modeRefusal !== undefined) {
            const way = policy?.mode === 'read-only'
              ? 'Switch the session to workspace-write or danger-full-access.'
              : 'Set the session to one of the three recognised modes.'
            return { ok: false, error: `${modeRefusal} — ${way} Every remote write route (write / edit / upload / command execution) answers to the same mode.` }
          }
          // Same workspace scope rule as the router: an upload cannot land
          // where write/edit would be refused.
          const scoped = workspaceWriteScopeRefusal(policy?.mode, writeScopeRootOf(policy), {
            alias,
            remotePath,
            displayPath: `ssh://${alias}${remotePath.startsWith('/') ? '' : '/'}${remotePath}`,
          }, extraRemoteRootsOf(policy))
          if (scoped !== undefined) return { ok: false, error: scoped }
        }
        // Download writes THIS machine through `node:fs`, outside `ctx.fs`, so
        // it is gated here by the same mode: under workspace-write it may only
        // write the session's local workspace or this machine's temp area. A
        // remote session has no local workspace, so downloads go to temp.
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
          // Same exclusion rules apply in both directions. Split on commas and
          // newlines (the parameter is a string for the Host validator) and
          // drop blank pieces.
          const exclude = typeof args.exclude === 'string'
            ? args.exclude.split(/[\n,]+/u).map(rule => rule.trim()).filter(rule => rule !== '')
            : undefined
          // One front door picks packed / incremental / per-file and reports
          // which mode ran, so a slow transfer is explainable.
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
            stallTimeoutMs: args.stallTimeoutMs,
            timeoutMs: args.timeoutMs,
          })
          return {
            ok: true,
            mode: result.mode,
            bytes: result.bytes,
            files: result.files,
            ...(result.skipped === 0 ? {} : { skippedFiles: result.skipped }),
            ...(result.excluded === 0 ? {} : { excludedPaths: result.excluded }),
            // Links are reported, never followed.
            ...(direction === 'download' && Array.isArray(result.links) && result.links.length !== 0
              ? { skippedLinks: result.links }
              : {}),
            // Packed mode verifies the whole archive; a failed comparison
            // carries the reason sentence, not just the mode token.
            ...transferVerificationFields(result),
            // Resume has no meaning for a one-pass packed stream; say so.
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
          stallTimeoutMs: args.stallTimeoutMs,
          timeoutMs: args.timeoutMs,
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
 * Run commands in a persistent remote shell that keeps state (`cd`, exported
 * variables, jobs) per (host, session). `ssh_workspace_exec` starts a fresh
 * process every call. Speaks POSIX shell on purpose: the host's own persistent
 * tools target this machine's dialect.
 */
function shellTool (ctx, shells, approvalOf) {
  return defineTool({
    name: 'ssh_workspace_shell',
    host: 'independent',
    description: 'Run commands in a persistent POSIX sh on a remote SSH host: working directory, exported variables and background jobs survive between calls. Use ssh_workspace_exec for one-off commands. ' +
      'Pass close: true to end the session, or session: "name" for independent shells. Triggers: persistent remote shell, cd then run, keep state on server.',
    parameters: {
      alias: { type: 'string', required: true, description: 'Host alias from ssh_workspace_hosts.' },
      command: { type: 'string', description: 'POSIX shell command; omit when closing.' },
      session: { type: 'string', description: 'Session name for independent shells (default "default").' },
      close: { type: 'boolean', description: 'Close and release this session instead of running a command.' },
      timeoutMs: { type: 'integer', description: 'Wait limit in milliseconds (default 60000).' },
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
        // `reopened` must not read as "continued": the previous shell died
        // with its connection; only the start directory is restored.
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
      // Closing mutates nothing and stays available in every mode; running is
      // arbitrary remote execution and shares exec's mode gate.
      try {
        assertRemoteCommandAllowed(sessionSandboxPolicy(ctx, exec), 'run a command in a remote shell', `ssh://${alias}`)
      } catch (error) {
        return { ok: false, session, error: error instanceof Error ? error.message : String(error) }
      }
      // Same confirmation gate and text as `ssh_workspace_exec`; guarding one
      // and not the other guards nothing.
      {
        const refusal = await confirmRemoteCommand({
          approval: approvalOf?.(),
          policyFor: () => confirmationPolicyOf(ctx),
          command,
          exec,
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
 * Ask the REMOTE host to listen and forward connections back to this machine
 * (`ssh -R`). Separate from {@link forwardTool} because the direction and the
 * binding that matters differ: non-loopback `remoteHost` exposes the tunnel to
 * anyone who can route to the host.
 */
function reverseForwardTool (reverseForwards, approvalOf) {
  /** Host/port pairs this process has already confirmed for a remote listener. */
  const confirmed = new Set()
  return defineTool({
    name: 'ssh_workspace_reverse_forward',
    host: 'independent',
    description: 'Forward a remote SSH port back to a port on this machine (like `ssh -R`). remotePort: 0 lets the remote host pick a free port (returned in remotePort). ' +
      'remoteHost defaults to 127.0.0.1; any other address exposes the tunnel beyond the host. It closes if the SSH connection drops; close with ssh_workspace_unforward. ' +
      'Triggers: reverse forward, ssh -R, expose local service to remote.',
    parameters: {
      alias: { type: 'string', required: true, description: 'Host alias from ssh_workspace_hosts.' },
      localPort: { type: 'integer', required: true, description: 'Local port to forward to (the service on this machine).' },
      remotePort: { type: 'integer', required: true, description: 'Remote listen port; 0 picks a free port.' },
      remoteHost: { type: 'string', description: 'Remote bind address (default 127.0.0.1; 0.0.0.0 exposes the tunnel).' },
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
    async execute (args, exec) {
      const alias = String(args.alias ?? '').trim()
      const remoteHost = typeof args.remoteHost === 'string' && args.remoteHost.trim() !== ''
        ? args.remoteHost.trim()
        : '127.0.0.1'
      const confirmKey = `${alias}\u0000${remoteHost}\u0000${String(args.remotePort ?? '')}`
      if (!confirmed.has(confirmKey)) {
        // A reverse listener is remote server state: confirm the first time this
        // host/port is opened, even when the remote-command policy is off.
        const refusal = await confirmRemoteCommand({
          approval: approvalOf?.(),
          policyFor: () => ({ mode: 'all', rules: [] }),
          toolName: 'ssh_workspace_reverse_forward',
          command: `ssh -R ${remoteHost}:${String(args.remotePort ?? '')}:${typeof args.localHost === 'string' && args.localHost !== '' ? args.localHost : '127.0.0.1'}:${String(args.localPort ?? '')} ${alias}`,
          exec,
          action: 'open a reverse port forward',
          target: `ssh://${alias} (the remote host will listen on ${remoteHost}:${String(args.remotePort ?? '')}; anyone who can reach it may connect)`,
        })
        if (refusal !== undefined) {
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
            error: refusal,
          }
        }
      }
      try {
        const forward = await reverseForwards.open(alias, {
          localPort: args.localPort,
          remotePort: args.remotePort,
          ...(typeof args.remoteHost === 'string' ? { remoteHost: args.remoteHost } : {}),
          ...(typeof args.localHost === 'string' ? { localHost: args.localHost } : {}),
        })
        confirmed.add(confirmKey)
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
    host: 'independent',
    description: 'Map a remote SSH port to this machine (like `ssh -L`) and return a local http://localhost:<port> URL, e.g. after starting a remote dev server. ' +
      'Re-opening the same target reuses the existing forward. It closes if the SSH connection drops; close with ssh_workspace_unforward. ' +
      'Triggers: preview remote dev server, forward port, port mapping.',
    parameters: {
      alias: { type: 'string', required: true, description: 'Host alias from ssh_workspace_hosts.' },
      remotePort: { type: 'integer', required: true, description: 'Remote port to reach, e.g. 5173 or 3000.' },
      localPort: { type: 'integer', description: 'Local listen port (default: same as remotePort, or a free port if busy; 0 = OS picks).' },
      remoteHost: { type: 'string', description: 'Host the SSH server dials remotely (default 127.0.0.1).' },
      localHost: { type: 'string', description: 'Local bind address (default 127.0.0.1; 0.0.0.0 exposes to LAN).' },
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
    host: 'independent',
    description: 'Close a forward (local or reverse) by its id from ssh_workspace_forward, ssh_workspace_reverse_forward or ssh_workspace_status, releasing its listener. ' +
      'Triggers: stop port forward, close port mapping, release local port.',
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
        // Two managers with distinct id spaces (`fwd-*`, `rfwd-*`); local first
        // keeps the common case to one lookup.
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
// The command runs on the remote host with the login user's full rights.
// Confirmation fails closed: unreadable policy, unknown mode or missing
// approver all mean "do not run".

/**
 * Built-in rule sets. `substring` rules test the raw command; `regex` rules are
 * case-insensitive. Deliberately shallow: a speed bump, not containment.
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
 * Default policy: `off`. Opt-in only, so installing the plugin does not start
 * confirming every command; the choice is visible in the panel.
 */
export const DEFAULT_POLICY = Object.freeze({
  /** 'off' | 'all' | 'rules' */
  mode: 'off',
  /** When mode is 'rules', which rule sets apply. */
  rules: Object.freeze(['destructive', 'privileged', 'system']),
})

/**
 * Normalize a policy from config or store. Unknown modes and rules are dropped;
 * an unrecognizable policy, or `rules` mode with no usable rules, falls back to
 * `off` rather than "on, matching nothing".
 */
export function normalizePolicy (value) {
  if (value === null || typeof value !== 'object') return { mode: 'off', rules: [...DEFAULT_POLICY.rules] }
  const mode = value.mode
  if (mode === 'all') return { mode: 'all', rules: [...DEFAULT_POLICY.rules] }
  if (mode !== 'rules') return { mode: 'off', rules: [...DEFAULT_POLICY.rules] }
  const requested = Array.isArray(value.rules) ? value.rules : DEFAULT_POLICY.rules
  const rules = requested.filter(name => typeof name === 'string' && name in RULE_SETS)
  if (rules.length === 0) return { mode: 'off', rules: [...DEFAULT_POLICY.rules] }
  return { mode: 'rules', rules: [...new Set(rules)] }
}

/** Test one command against one rule set. */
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

/** Decide whether one command needs confirmation. */
export function needsConfirmation (command, policy) {
  if (policy?.mode === 'all') {
    return {
      confirm: true,
      rule: 'all',
      reason: 'every remote command is set to require confirmation',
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
        reason: `${rule.label} pattern ${JSON.stringify(matched)}`,
      }
    }
  }
  return { confirm: false }
}

/**
 * Refusal sentence when a policy is on but no approver is reachable. Distinguishes
 * "no approval service in this deployment" from "outside an open turn" because
 * only the latter is something the caller can act on.
 */
export function approvalUnavailableMessage (kind, verdict) {
  const why = verdict?.reason ?? 'this command matches a confirmation rule'
  const because = kind === 'no-turn'
    ? 'a confirmation can only be asked during an open turn, and this call is not in one'
    : 'this deployment exposes no approval service, so the confirmation cannot be asked'
  return `refusing to run: ${why}, but ${because}. Approve it from a session turn, or switch the confirmation policy off. This is a confirmation gate, not a sandbox — the command would have run with the remote user's full rights.`
}

/**
 * Ask for confirmation when the policy requires it; refuse when nobody can
 * answer. Returns a refusal string instead of throwing because all three call
 * sites report failures as values. Fails closed when the approval service is
 * missing or unavailable.
 *
 * @returns {Promise<string|undefined>} refusal message, or undefined to proceed.
 */
export async function confirmRemoteCommand (options) {
  const policy = options.policyFor(options.command)
  const verdict = needsConfirmation(options.command, policy)
  if (verdict.confirm !== true) return undefined
  const approval = options.approval
  // No service at all: a deployment fact, and it refuses.
  if (approval === undefined || approval === null || typeof approval.request !== 'function') {
    return approvalUnavailableMessage('unavailable', verdict)
  }
  let outcome
  try {
    outcome = await approval.request({
      agent: options.exec?.agent,
      toolName: options.toolName ?? 'ssh_workspace_exec',
      callId: options.exec?.callId,
      reason: `remote command on ${options.target}: ${verdict.reason}`,
      signal: options.exec?.signal,
    })
  } catch (error) {
    // A thrown request is either "not in a turn" or a broken service; both refuse.
    const message = error instanceof Error ? error.message : String(error)
    return approvalUnavailableMessage(/turn/u.test(message) ? 'no-turn' : 'unavailable', verdict)
  }
  if (outcome === 'allowed-once') return undefined
  if (outcome === 'cancelled') {
    return `the confirmation for this remote command was cancelled, so it did not run (${verdict.reason})`
  }
  if (outcome === 'unavailable') return approvalUnavailableMessage('unavailable', verdict)
  return `the remote command was not approved, so it did not run (${verdict.reason})`
}
