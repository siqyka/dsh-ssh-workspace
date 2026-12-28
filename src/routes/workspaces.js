/**
 * Workspace routes: mount, unmount, enable, status, self-check, report.
 * Status and report read through the SAME `diagnosisInput`, so the panel's dot
 * and the pasted report cannot disagree about what the plugin can see.
 *
 * @module @shiqyka/dsh-ssh-workspace/routes/workspaces
 */

import { realpathSync } from 'node:fs'
import { ownershipSnapshotCopy } from '../surface/ownership.js'
import { formatRemotePath, isRemotePath, parseRemotePath, unfoldRemoteSpelling, workspaceEntityPath } from '../core/protocol.js'
import { preferencesPatchOf } from '../hosts/preferences.js'
import { AUDIT_DISK_BYTES_DEFAULT, auditSettingsPatchOf } from '../engine/audit-limits.js'
import { publicAuditRow } from '../engine/command-log.js'
import { oldestProbe, statusProvenance } from '../surface/status.js'
import { renderSelfCheck, selfCheck } from '../report/capabilities.js'
import { buildSupportBundle, diagnose, DIAGNOSIS_VERSION } from '../report/report.js'
import { schemeRules } from '../fs/passthrough.js'
import { withSftpTimeout } from '../fs/sftp-timeout.js'
import { hostKeyMismatchFields, hostKeyUnpinnedFields, queryParam, readJsonBody, refuseJsonBody, statusForActionError, trimmedParam, writeJson } from './kit.js'
import { ROUTES, SERVER_FEATURES } from './routes.js'

// ---------------------------------------------------------------------------
// Extra (unregistered) directory leases
// ---------------------------------------------------------------------------
//
// A directory added from the edit-workspace dialog is mounted with
// `register: false`: it has to be served while the dialog is open, but it is
// not a workspace record of its own. The browser holds it by an opaque lease
// token and this in-memory table remembers which canonical root each token
// holds, so a reconcile can drop roots that nobody holds and no environment
// commits to anymore. Only roots named HERE are ever removed: a root mounted by
// the `ssh_workspace_mount` tool carries no lease and is not ours to touch, and
// a registered workspace's main root is never removed by this path at all
// (reclaiming a root is `router.removeRoot`, never `disableRoot` / detach).

/** How long an uncommitted lease token keeps its extra directory root alive. */
export const EXTRA_DIR_LEASE_TTL_MS = 30 * 60 * 1000

/** The shape of a lease token the dialog mints: URL-safe, 8-80 characters. */
export const LEASE_TOKEN_RE = /^[A-Za-z0-9_-]{8,80}$/u

/**
 * canonical `ssh://` root -> (lease token -> creation time, epoch ms).
 * @type {Map<string, Map<string, number>>}
 */
const extraDirLeases = new Map()

/**
 * Tail of the reconcile chain. Two overlapping requests (the dialog closing
 * while the picker opens) would otherwise interleave `removeRoot` calls with a
 * fresh `addRoot`; chaining them keeps every reconcile a complete pass.
 */
let reconcileTail = Promise.resolve()

/** One error's message, whatever the caller threw. */
function errorMessageOf (error) {
  return error instanceof Error ? error.message : String(error)
}

/** Absolute on-disk path (following symlinks when the file exists); null when unknown. */
function realFilePathOf (file) {
  if (typeof file !== 'string' || file === '') return null
  try { return realpathSync(file) } catch { return file }
}

/**
 * The canonical `ssh://` spelling of one workspace path, or `undefined` when
 * the value is not a usable remote path.
 *
 * @param {unknown} path - candidate spelling.
 * @returns {string|undefined} canonical spelling.
 */
function canonicalRemoteWorkspace (path) {
  if (typeof path !== 'string' || path === '') return undefined
  const spelling = unfoldRemoteSpelling(path)
  if (!isRemotePath(spelling)) return undefined
  try {
    const parsed = parseRemotePath(spelling)
    if (parsed === undefined) return undefined
    return formatRemotePath(parsed.alias, parsed.remotePath)
  } catch {
    // A malformed `ssh://` spelling names no root. Restore and reconcile report
    // such a value through their own error lists instead of throwing here.
    return undefined
  }
}

/**
 * Every detached workspace path, canonical: the router's live marks plus any
 * snapshot the caller carries (the two disagree only inside a boot race).
 *
 * @param {{router?: object, detached?: Iterable<string>}} [options] - sources.
 * @returns {Set<string>} canonical detached paths.
 */
function detachedWorkspaceSet ({ router, detached } = {}) {
  const set = new Set()
  const add = (paths) => {
    for (const path of paths ?? []) {
      const canonical = canonicalRemoteWorkspace(path)
      if (canonical !== undefined) set.add(canonical)
    }
  }
  try { add(router?.listDisabled?.()) } catch { /* a router without marks has none detached */ }
  add(detached)
  return set
}

/**
 * A predicate over switched-off host aliases. Accepts a callback, a Set, any
 * iterable of aliases, or an engine exposing `isHostDisabled`.
 *
 * @param {Iterable<string>|((alias: string) => boolean)|object|undefined} disabledHosts - source.
 * @returns {(alias: string) => boolean} the predicate.
 */
function hostDisabledPredicate (disabledHosts) {
  if (typeof disabledHosts === 'function') return alias => disabledHosts(alias) === true
  if (disabledHosts === undefined || disabledHosts === null) return () => false
  if (typeof disabledHosts.isHostDisabled === 'function') return alias => disabledHosts.isHostDisabled(alias) === true
  const set = disabledHosts instanceof Set
    ? disabledHosts
    : new Set(typeof disabledHosts[Symbol.iterator] === 'function' ? disabledHosts : [])
  return alias => set.has(alias)
}

/**
 * One workspace's default environment, when the registry exposes it.
 *
 * @param {object} [registry] - the workspace registry.
 * @param {object} entity - one workspace entity.
 * @returns {object|undefined} the environment record.
 */
function defaultEnvironmentOf (registry, entity) {
  let id
  try { id = entity?.defaultEnvironmentId } catch { return undefined }
  if (typeof id !== 'string' || id === '') return undefined
  try { return registry?.environments?.get?.(id) } catch { return undefined }
}

/**
 * Whether a remote target is already served by one of the mounted roots (itself
 * or an ancestor on the same host). Mirrors `isWithinRemoteRoots` without
 * importing the filesystem module: the route layer must stay free of the
 * `@deepseek-ai/dsh-fs` peer that `remote-fs.js` requires at load.
 *
 * @param {object} router - the remote filesystem.
 * @param {{alias: string, remotePath: string}} parts - parsed target.
 * @returns {boolean} true when a root covers the target.
 */
function isCoveredByRoots (router, parts) {
  let roots
  try { roots = router?.listRoots?.() ?? [] } catch { return false }
  for (const root of roots) {
    let parsed
    try { parsed = parseRemotePath(unfoldRemoteSpelling(root)) } catch { continue }
    if (parsed === undefined || parsed.alias !== parts.alias) continue
    if (parts.remotePath === parsed.remotePath) return true
    if (parts.remotePath.startsWith(parsed.remotePath === '/' ? '/' : `${parsed.remotePath}/`)) return true
  }
  return false
}

/**
 * Register one lease token for an extra directory root.
 *
 * The root itself is mounted by the caller (`POST /mount` calls `router.addRoot`
 * first and passes the canonical spelling it returned); this only records who
 * holds it, which is what entitles the reconcile to reclaim it later. A token
 * that is already recorded refreshes its creation time, so a dialog that stays
 * open keeps its directory.
 *
 * @param {string} workspacePath - the mounted root's `ssh://` spelling.
 * @param {string} leaseToken - the browser's opaque token.
 * @param {number} [now] - creation time in epoch ms.
 * @returns {string|undefined} the canonical root the token now holds, or
 *   `undefined` when the path is not remote or the token is malformed.
 */
export function recordExtraDirLease (workspacePath, leaseToken, now = Date.now()) {
  if (typeof leaseToken !== 'string' || !LEASE_TOKEN_RE.test(leaseToken)) return undefined
  const canonical = canonicalRemoteWorkspace(workspacePath)
  if (canonical === undefined) return undefined
  let tokens = extraDirLeases.get(canonical)
  if (tokens === undefined) {
    tokens = new Map()
    extraDirLeases.set(canonical, tokens)
  }
  tokens.set(leaseToken, now)
  return canonical
}

/** Drop every recorded lease. Test-only: the plugin process owns this table. */
export function resetExtraDirLeasesForTest () {
  extraDirLeases.clear()
  reconcileTail = Promise.resolve()
}

/**
 * Mount every remote directory the registered workspaces' environments name.
 *
 * Pure memory work — `router.addRoot` does not dial. A target that a mounted
 * root already covers (itself or an ancestor on the same host) is left alone so
 * a covered child never gains a second entry. A detached workspace is skipped as
 * a WHOLE: its environment's extra directories must not be resurrected by a
 * restore pass, and neither may the resources of a host the user switched off.
 *
 * @param {object} options.router - the remote filesystem (`addRoot`/`listRoots`).
 * @param {object} [options.registry] - the workspace registry.
 * @param {Iterable<string>} [options.detached] - extra detached paths to honour.
 * @param {Iterable<string>|((alias: string) => boolean)|object} [options.disabledHosts] - switched-off hosts.
 * @returns {{restored: string[], errors: Array<{path: string, error: string}>}} what was mounted, and what could not be.
 */
export function syncEnvironmentRoots ({ router, registry, detached, disabledHosts } = {}) {
  const restored = []
  const errors = []
  if (typeof router?.addRoot !== 'function') return { restored, errors }
  const detachedSet = detachedWorkspaceSet({ router, detached })
  const isHostDisabled = hostDisabledPredicate(disabledHosts)
  let entities
  try { entities = registry?.list?.() ?? [] } catch (error) {
    errors.push({ path: '', error: errorMessageOf(error) })
    return { restored, errors }
  }
  for (const entity of entities) {
    let mainPath
    try { mainPath = workspaceEntityPath(entity, registry) } catch { continue }
    if (typeof mainPath !== 'string' || !isRemotePath(mainPath)) continue // a local workspace is not ours
    let mainParts
    try { mainParts = parseRemotePath(unfoldRemoteSpelling(mainPath)) } catch (error) {
      errors.push({ path: mainPath, error: errorMessageOf(error) })
      continue
    }
    if (mainParts === undefined) continue
    const main = formatRemotePath(mainParts.alias, mainParts.remotePath)
    if (detachedSet.has(main)) continue
    const candidates = [main]
    for (const resource of defaultEnvironmentOf(registry, entity)?.resources ?? []) {
      const path = typeof resource?.path === 'string' ? resource.path : undefined
      if (path === undefined || !isRemotePath(path)) continue
      candidates.push(path)
    }
    for (const candidate of candidates) {
      let parts
      try { parts = parseRemotePath(unfoldRemoteSpelling(candidate)) } catch (error) {
        // One unparsable resource must not stop the rest of the restore.
        errors.push({ path: candidate, error: errorMessageOf(error) })
        continue
      }
      if (parts === undefined) continue
      if (isHostDisabled(parts.alias)) continue
      if (isCoveredByRoots(router, parts)) continue
      const canonical = formatRemotePath(parts.alias, parts.remotePath)
      try {
        router.addRoot(parts.alias, parts.remotePath)
        restored.push(canonical)
      } catch (error) {
        errors.push({ path: canonical, error: errorMessageOf(error) })
      }
    }
  }
  return { restored, errors }
}

/**
 * What the environments commit to: every un-detached workspace's environment
 * resources, plus every registered main root (detached ones included — a main
 * root is never reclaimed by the lease path).
 *
 * @param {{router?: object, registry?: object, detached?: Iterable<string>}} options - sources.
 * @returns {{committedPaths: Set<string>, mainRoots: Set<string>}} the reference sets.
 */
function collectCommitted ({ router, registry, detached }) {
  const committedPaths = new Set()
  const mainRoots = new Set()
  const detachedSet = detachedWorkspaceSet({ router, detached })
  let entities
  try { entities = registry?.list?.() ?? [] } catch { entities = [] }
  for (const entity of entities) {
    let mainPath
    try { mainPath = workspaceEntityPath(entity, registry) } catch { continue }
    const main = canonicalRemoteWorkspace(mainPath)
    if (main === undefined) continue
    mainRoots.add(main)
    if (detachedSet.has(main)) continue
    for (const resource of defaultEnvironmentOf(registry, entity)?.resources ?? []) {
      const canonical = canonicalRemoteWorkspace(resource?.path)
      if (canonical !== undefined) committedPaths.add(canonical)
    }
  }
  return { committedPaths, mainRoots }
}

/**
 * One reconcile pass, serialized by {@link reconcileExtraDirLeases}.
 *
 * @param {object} options - router, registry, clock and TTL.
 * @returns {{removed: string[], kept: string[], protectedSkipped: number, restored: string[], errors: Array<{path: string, error: string}>}} the pass.
 */
function reconcileLeasesOnce ({ router, registry, now, ttlMs, detached, disabledHosts, release }) {
  const { committedPaths, mainRoots } = collectCommitted({ router, registry, detached })
  const removed = []
  const kept = []
  const errors = []
  let protectedSkipped = 0
  // Tokens the caller says it no longer holds (its dialog closed): drop them
  // first so a cancelled add is reclaimed by THIS pass instead of only after
  // the TTL. An unknown token is ignored, which keeps the pass idempotent.
  for (const token of release ?? []) {
    if (typeof token !== 'string' || token === '') continue
    for (const tokens of extraDirLeases.values()) tokens.delete(token)
  }
  // Only the lease table is walked — never `router.roots`: a root mounted by
  // `ssh_workspace_mount` (or any other caller) carries no lease and must
  // survive every reconcile.
  for (const [canonical, tokens] of [...extraDirLeases.entries()]) {
    // An expired token stops holding a path no environment commits to. A
    // committed path keeps its tokens: the dialog may still be open on a
    // directory the user already saved.
    if (!committedPaths.has(canonical)) {
      for (const [token, createdAt] of [...tokens.entries()]) {
        if (now - createdAt > ttlMs) tokens.delete(token)
      }
    }
    if (mainRoots.has(canonical)) {
      // A registered workspace's main root is never removed, whatever the lease
      // table says; drop the record so it cannot be mistaken for an extra.
      extraDirLeases.delete(canonical)
      protectedSkipped += 1
      continue
    }
    if (committedPaths.has(canonical) || tokens.size > 0) {
      kept.push(canonical)
      continue
    }
    try {
      if (typeof router?.removeRoot === 'function') router.removeRoot(canonical)
      extraDirLeases.delete(canonical)
      removed.push(canonical)
    } catch (error) {
      // Keep the record: the root is still mounted, so the next pass must try
      // again instead of forgetting a root it never reclaimed.
      errors.push({ path: canonical, error: errorMessageOf(error) })
    }
  }
  // Re-mount what the environments commit to and the roots no longer cover:
  // reclaiming a parent root must not orphan a committed child, and a restart
  // (empty lease table) must still end with every committed root served.
  const sync = syncEnvironmentRoots({ router, registry, detached, disabledHosts })
  return { removed, kept, protectedSkipped, restored: sync.restored, errors: [...errors, ...sync.errors] }
}

/**
 * Reclaim the extra directory roots nobody holds or commits to anymore.
 *
 * The only removal path is `router.removeRoot` (lexical, no store write, no
 * detached mark): reclaiming a root is not detaching a workspace.
 *
 * @param {object} options.router - the remote filesystem.
 * @param {object} [options.registry] - the workspace registry.
 * @param {number} [options.now] - clock, epoch ms (tests inject it).
 * @param {number} [options.ttlMs] - lease lifetime for uncommitted tokens.
 * @param {Iterable<string>} [options.detached] - extra detached paths to honour.
 * @param {Iterable<string>|((alias: string) => boolean)|object} [options.disabledHosts] - switched-off hosts.
 * @param {Iterable<string>} [options.release] - lease tokens the caller no longer holds.
 * @returns {Promise<{removed: string[], kept: string[], protectedSkipped: number, restored: string[], errors: Array<{path: string, error: string}>}>} the pass.
 */
export async function reconcileExtraDirLeases ({
  router,
  registry,
  now = Date.now(),
  ttlMs = EXTRA_DIR_LEASE_TTL_MS,
  detached,
  disabledHosts,
  release,
} = {}) {
  const run = () => reconcileLeasesOnce({ router, registry, now, ttlMs, detached, disabledHosts, release })
  const pending = reconcileTail.then(run, run)
  reconcileTail = pending.then(() => undefined, () => undefined)
  return pending
}

/**
 * Drop the tokens that outlived their TTL and reclaim their roots. Same pass as
 * {@link reconcileExtraDirLeases} — the TTL is evaluated there — named for the
 * periodic sweep so the caller's intent is readable.
 *
 * @param {object} options - see {@link reconcileExtraDirLeases}.
 * @returns {Promise<object>} the pass.
 */
export async function sweepExpiredExtraDirLeases (options = {}) {
  return reconcileExtraDirLeases(options)
}

/**
 * `domain/changed` listener keeping leased/committed remote roots converged.
 *
 * Saving the edit dialog commits `resources` into the workspace domain first;
 * the browser's dialog-close reconcile is a separate request that may arrive
 * later or never (closed tab, failed fetch). Re-running the serialized reconcile
 * on every workspace-domain commit mounts newly committed roots immediately
 * while live lease tokens still protect folders picked but not yet saved.
 *
 * @param {object} options - router, registry, detached, disabledHosts, onFailure.
 * @returns {(change: object) => void} handler to pass to `ctx.on`.
 */
export function makeWorkspaceDomainLeaseReconciler ({ router, registry, detached, disabledHosts, onFailure } = {}) {
  const report = (message) => {
    if (typeof onFailure === 'function') onFailure(message)
  }
  return (change) => {
    if (change?.domain !== 'workspace') return
    reconcileExtraDirLeases({ router, registry, detached, disabledHosts })
      .then((result) => {
        for (const failure of result?.errors ?? []) {
          report(`could not reconcile extra directory root "${failure.path}": ${failure.error}`)
        }
      })
      .catch((error) => report(`workspace domain lease reconcile failed: ${errorMessageOf(error)}`))
  }
}

/**
 * The store-backed viewing preferences, or `undefined` when this composition
 * has no store. One accessor for read and write; an unparsable store already
 * degrades to defaults inside the store.
 *
 * @param {object} engine - the engine holding the host store.
 * @returns {{fileView: string, showFiles: boolean, hideComposer: boolean}|undefined} the settings.
 */
function preferencesOfStore (engine) {
  const store = engine?.store?.entryStore
  if (typeof store?.preferences !== 'function') return undefined
  return store.preferences()
}

/**
 * Credential-vault state for the status payload.
 *
 * Degrades to the historical file mode when the composition has no store, and
 * never throws: `/status` is polled and a vault probe failure must not take the
 * whole reply down. The store's own `vaultStatus` never carries key material.
 */
function vaultStatusOf (engine) {
  const store = engine?.store?.entryStore
  if (typeof store?.vaultStatus !== 'function') return { mode: 'file', available: false, reason: 'credential store unavailable' }
  try {
    return store.vaultStatus()
  } catch (error) {
    return { mode: 'file', available: false, reason: error instanceof Error ? error.message : 'credential vault status unavailable' }
  }
}

/**
 * Build the workspace route descriptors.
 *
 * @param {object} [deps.reverseForwards] - reverse forwards, when enabled.
 * @param {object} [deps.savedForwards] - saved forward rows, when persistence is on.
 * @param {object} [deps.passthroughSettings] - the local-passthrough settings, when enabled.
 * @param {object} [deps.shells] - persistent remote shells, when enabled.
 * @param {object} [deps.remoteSkills] - the remote-skill provider, when enabled.
 */
export function workspaceRoutes (deps) {
  const { engine, router, forwards, reverseForwards, savedForwards, passthroughSettings, shells, remoteSkills, ctx, guard, diagnosisInput, normalizeUnmountMode, archiveWorkspaceSessions, unarchiveWorkspaceSessions } = deps
  return [
    // ---- mount status
    {
      kind: 'exact',
      path: ROUTES.status,
      handler: async (req, res) => {
        if (!guard(req, res, 'GET')) return
        const mounted = router.listRoots()
        const connections = [...engine.pool.entries()].map(([alias, record]) => ({
          alias,
          state: record.broken ? 'broken' : 'connected',
          inFlight: record.inFlight,
          idleAt: record.idleAt,
          // The generation, and the sentence that explains it. The panel shows
          // the sentence; `generation` travels too so a client can notice a
          // CHANGE between two refreshes rather than only reading the label.
          generation: record.generation ?? 0,
          generationNote: engine.describeGeneration?.(alias) ?? '',
        }))
        // Background retry state, one row per host the loop is working on. The
        // panel needs `attempts` and `nextAt` to say "retrying in 8s" instead of
        // showing a dead host with no explanation; `phase: 'gave-up'` is a
        // different message again ("stopped"), so the two must not be flattened
        // into one boolean.
        const reconnecting = engine.reconnector?.list?.() ?? []
        // The user's persisted "keep this host connected" intent. A top-level
        // array so ssh-config hosts (which have no editable entry) can carry it
        // too. Read through the store accessor, degrading to empty on a bad
        // document so a damaged intent section cannot break /status.
        let autoConnect = []
        try {
          autoConnect = engine.store?.entryStore?.autoConnectHosts?.() ?? []
        } catch { /* an unreadable store means nothing is restorable */ }
        // Hosts being dialed right now: the boot restore's queued/in-flight
        // aliases UNION the engine's in-flight acquires. Without the first half,
        // a switched-on host queued behind a slow handshake shows "not connected"
        // on the first poll while its switch is already on.
        const connecting = [...new Set([
          ...(engine.autoConnectPending ?? []),
          ...(engine.acquiring?.keys?.() ?? []),
        ])]
        // Last connect failure per host — the only channel that can say
        // "connection failed" for a fatal error, which arms no retry row.
        const failures = engine.failureRows?.() ?? []
        // Hosts whose first-contact key was presented but not confirmed yet.
        // The panel marks these rows "awaiting trust" and keeps the refusal
        // text hidden; without this the browser never learns the host is
        // waiting for confirmation and shows the raw failure instead.
        const unpinnedHostKeys = (engine.unpinnedHostKeyRows?.() ?? []).map(entry => ({
          alias: entry.alias,
          keyType: entry.keyType,
          fingerprint: entry.fingerprint,
        }))
        // Hosts with no confirmed host key on record (never confirmed, key
        // forgotten, or only pending): their workspaces cannot connect until
        // 「待确认指纹」 is confirmed, so the browser dims them — in the panel's
        // workspace list and in the sidebar rows — the same way as a
        // switched-off host's. Derived from the host listing so only real
        // hosts (not arbitrary strings) appear.
        const unconfirmedHosts = []
        try {
          const listing = engine.store?.listing?.() ?? { rows: engine.store?.rows?.() ?? [] }
          for (const row of listing.rows ?? []) {
            const alias = typeof row?.alias === 'string' ? row.alias : ''
            if (alias === '') continue
            let known
            try {
              known = engine.store.knownHostKey(alias)
            } catch { continue } // an unreadable record must not claim a reason to dim
            if (known === undefined) unconfirmedHosts.push(alias)
          }
        } catch { /* host listing unavailable — nothing to dim */ }
        // One sentence per host that has ever connected, so the panel can say
        // "generation 3, anything started before the reconnect may still be
        // running" instead of a bare "connected". Derived from the same
        // generations map the records carry, so a host that dropped out of the
        // pool entirely is still describable.
        const generations = [...(engine.generations?.keys?.() ?? [])].map(alias => ({
          alias,
          generation: engine.generationOf(alias).generation,
          note: engine.describeGeneration(alias),
        }))
        // Registered remote Workspaces, so the browser half can mark them
        // wherever DSH draws them with its own folder glyph.
        let workspaces = []
        try {
          const registry = ctx.get('workspaceRegistry')
          workspaces = (registry?.list?.() ?? [])
            .map(entity => ({ entity, path: workspaceEntityPath(entity, registry) }))
            .filter(entry => typeof entry.path === 'string' && entry.path.startsWith('ssh://'))
            .map(({ entity, path }) => ({
              id: String(entity.id ?? path),
              path,
              title: typeof entity.title === 'string' ? entity.title : '',
              // The browser half greys a detached workspace's own sessions, and
              // a session row carries only its id — so the membership has to
              // travel with the reply. Without it the row for the workspace goes
              // grey while the sessions inside it stay fully live.
              sessionIds: Array.isArray(entity.sessionIds) ? entity.sessionIds.map(String) : [],
            }))
        } catch { /* registry unavailable — the reply stands without the list */ }
        // Read once: the accessor reads and normalizes a section, so calling it
        // in both the presence test and the value would read the store twice.
        const preferences = preferencesOfStore(engine)
        writeJson(res, 200, {
          mounted,
          // Detached workspaces: still registered, deliberately not served.
          // The panel derives "off" from this list alone, so a workspace can
          // never be shown as on while the fence says otherwise.
          disabled: router.listDisabled(),
          // Hosts switched off by the panel's power switch: not detached (their
          // records and sessions are intact) but unusable until switched back
          // on. The mark pass dims their rows and names the switch as the reason.
          disabledHosts: [...(engine.disabledHosts ?? [])],
          // Hosts whose host key is not confirmed yet (or was forgotten): the
          // marks pass and the panel workspace list dim their workspaces and
          // sessions rows as a hint — never a lock; confirming clears it.
          unconfirmedHosts,
          connections,
          reconnecting,
          // Connection intent + "what is dialing now" + last failures. All three
          // describe the same host from different angles and must ship together
          // so the panel can render the switch (intent), the "connecting" badge
          // (in flight), and the red "connection failed" dot (last failure).
          autoConnect,
          connecting,
          failures,
          unpinnedHostKeys,
          generations,
          workspaces,
          forwards: forwards.list(),
          // Remote listeners, kept apart for the same reason the tool keeps
          // them apart: direction is the first thing a reader needs.
          reverseForwards: reverseForwards?.list?.() ?? [],
          // The saved half. `forwards` above stays the live view the agent
          // tools already consume; the panel needs the join to label a button
          // by what exists rather than by what was requested.
          ...(savedForwards === undefined
            ? {}
            : { forwardRows: savedForwards.list(), forwardSettings: savedForwards.settings() }),
          // Live passthrough settings from the same controller the save route
          // writes: `scheme` is in force now and `enabled` says whether
          // passthrough is on (controls grey out otherwise). `schemeRules`
          // lets the panel explain refusals from the server's tables;
          // `schemeWarning` reports an old saved value that is no longer legal.
          ...(passthroughSettings === undefined
            ? {}
            : {
                passthrough: {
                  ...passthroughSettings.settings(),
                  schemeRules: schemeRules(),
                  schemeWarning: passthroughSettings.warning?.() ?? null,
                },
              }),
          // The browser panel's viewing preferences. Read through the store
          // accessor and normalized there, so a hand-edited bad value reaches
          // the panel as the default rather than as "neither mode". Absent when
          // the composition has no store, which the panel reads as the default.
          ...(preferences === undefined ? {} : { preferences }),
          // Where the credential master key lives: `file` (historical default)
          // or `os` (system vault), with the backend and availability. Never the
          // key or ciphertext. Read through the store's cached probe so a poll
          // does not spawn a platform command every couple of seconds.
          vault: vaultStatusOf(engine),
          ...(shells === undefined ? {} : { shells: shells.list() }),
          // Recent connection and watcher events for the panel's status view.
          // The Host has no console exporter, so this is the only history a
          // user can actually reach (see lib/diagnostics.js).
          events: engine.diagnostics?.list(20) ?? [],
          // Current verdict per upstream workaround. Kept beside `events` for
          // the same reason: this is the channel that reaches a human, and
          // "one of our patches is obsolete, delete it" (probe: 'fixed') plus
          // "I could not judge the Host" (probe: 'unprobeable') both have to be
          // visible without reading a source file.
          upstreamWorkarounds: engine.upstreamWorkarounds ?? [],
          // The other half of that question: did OUR takeovers land? A seam that
          // failed to install is a documented feature silently gone, and the
          // panel needs it beside the workaround verdicts rather than in a log
          // nothing reads.
          seams: engine.seams ?? [],
          // Remote skill discovery. Absent when this composition has no `skills`
          // registry at all, which the panel must not render as "turned off".
          ...(remoteSkills === undefined ? {} : { remoteSkills: remoteSkills.describe() }),
          // The session-ownership compensation, so a re-enable can be read
          // from the same reply the panel already polls. Absent means "not
          // measured yet" and is deliberately not the same as a zero.
          ...(engine.ownership === undefined ? {} : { ownership: ownershipSnapshotCopy(engine.ownership) }),
          // How old each section is, and where it came from. Without this the
          // reply mixes facts of three different ages and renders them alike:
          // the connection list is read now, the capability rows are a cache
          // that may predate a tool being installed, and the event ring is
          // history by definition. "It says connected but the tree is empty" is
          // what an unlabelled mix produces.
          //
          // The probe's label describes the OLDEST cached row, not the newest:
          // a section is only as fresh as its stalest fact.
          provenance: statusProvenance({
            now: Date.now(),
            probe: oldestProbe(engine),
          }).sections,
          // What each probed host can do, one row per tool. Derived from the
          // cache rather than probing: the panel polls this route, and a status
          // request that dialled every host would make "how are things?" itself
          // network activity. A host appears here only after something else
          // probed it (a mount, or the self-check button).
          selfCheck: [...(engine.capabilities?.keys?.() ?? [])].map(alias => {
            const report = selfCheck(engine.capabilities.get(alias), engine.environmentOf(alias))
            return {
              alias,
              missing: report.missing,
              rows: report.rows,
              findings: report.findings,
            }
          }),
          // Recent remote commands. Only the failing ones are worth a panel
          // section, but the whole record travels so the panel can decide — and
          // so a future surface does not need a second route.
          commands: (engine.audit?.list?.(50) ?? []).map(publicAuditRow),
          storePath: realFilePathOf(engine.store?.entryStore?.path ?? null),
    features: SERVER_FEATURES,
          // What the audit tab needs to describe itself without a second request:
          // how many rows are kept, this writer's sequence, active log file and
          // disk usage. The merged row total and rows come from `ROUTES.audit`.
          audit: {
            retention: engine.audit?.capacity ?? 200,
            sequence: engine.audit?.sequence ?? 0,
            diskBytes: Number.isInteger(engine.commandLog?.diskBytes) ? engine.commandLog.diskBytes : AUDIT_DISK_BYTES_DEFAULT,
            diskUsage: typeof engine.commandLog?.diskUsage === 'function' ? engine.commandLog.diskUsage() : null,
            file: realFilePathOf(engine.commandLog?.file ?? null),
          },
          // The verdict behind the panel's status dot, derived from the same
          // fields `/support-bundle` prints. Computed HERE rather than in the
          // browser so the dot and the pasted report cannot disagree: one
          // implementation, two renderings. `findings` carries the alias as a
          // separate field (the report masks it, the panel shows it).
          //
          // `notes` travels beside it and does NOT count: the self-check is
          // advisory (a missing optional tool is not a malfunction), and
          // folding it into `findings` turned the dot red on healthy machines.
          diagnosis: (() => {
            const report = diagnose(diagnosisInput())
            return { version: DIAGNOSIS_VERSION, state: report.state, error: report.error, warn: report.warn, unknown: report.unknown, findings: report.findings, notes: report.notes }
          })(),
          // The startup read-only self-check of the node:fs/node:path bridge the
          // Host's workspace environments depend on. `skip` carries its reason:
          // "not probed" must never be read as "healthy".
          environmentBridge: engine.environmentBridge ?? { verify: 'skip', reason: 'not probed yet' },
        })
      },
    },
    // ---- remote self-check for one host
    //
    // Reads and formats; never probes on demand. A GET that silently opened an
    // SSH connection would be a request the browser can issue from a link, and
    // "loading a page dials a server" is the exact behaviour `probe-smoke`
    // exists to prevent. So this serves the CACHED probe (running it once if
    // the host was never probed, which is what the mount path does too) and
    // says plainly when there is nothing to report yet.
    {
      kind: 'exact',
      path: ROUTES.selfCheck,
      handler: async (req, res) => {
        if (!guard(req, res, 'GET')) return
        const url = new URL(req.url ?? '/', 'http://localhost')
        const alias = (queryParam(url, 'alias') ?? '').trim()
        if (alias === '') {
          writeJson(res, 400, { error: 'alias is required' })
          return
        }
        try {
          const tools = await engine.probeCapabilities(alias)
          const environment = engine.environmentOf(alias)
          const report = selfCheck(tools, environment)
          writeJson(res, 200, {
            alias,
            tools,
            environment: environment ?? {},
            rows: report.rows,
            findings: report.findings,
            missing: report.missing,
            // The same text the status tool prints, so a user who pastes one
            // and a user who reads the other are looking at one wording.
            text: renderSelfCheck(report),
          })
        } catch (error) {
          writeJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    // ---- diagnostic report
    //
    // Assembles what the other surfaces already know into one redacted paste.
    // Every field is read from an existing source (the host listing, the audit
    // ring, the diagnostics ring, the probe cache) rather than collected here,
    // so the report cannot report something the panel would contradict.
    {
      kind: 'exact',
      path: ROUTES.supportBundle,
      handler: async (req, res) => {
        if (!guard(req, res, 'GET')) return
        const text = buildSupportBundle(diagnosisInput())
        // `text/plain` rather than JSON: the bundle's whole purpose is to be
        // copied and pasted, and a browser opening this URL should show the
        // report, not a quoted string.
        try {
          res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
          res.end(text)
        } catch { /* response already closed */ }
      },
    },
    // ---- mount
    {
      kind: 'exact',
      path: ROUTES.mount,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        const body = await readJsonBody(req)
        if (refuseJsonBody(res, body)) return
        const alias = typeof body?.alias === 'string' ? body.alias.trim() : ''
        const remotePath = typeof body?.remotePath === 'string' ? body.remotePath.trim() : ''
        const title = typeof body?.title === 'string' ? body.title.trim() : ''
        const register = body?.register !== false
        // A lease token only means something for an UNREGISTERED mount: a
        // registered workspace owns its root through the registry and must
        // never be reclaimable by the lease reconcile. An unregistered mount
        // without a token (the ssh_workspace_mount tool, a manual call) is
        // deliberately not leased either, so no reconcile ever touches it.
        const leaseRequested = register === false && body?.leaseToken !== undefined
        if (alias === '' || remotePath === '' || !remotePath.startsWith('/')) {
          writeJson(res, 400, { error: 'alias and an absolute remotePath are required' })
          return
        }
        if (leaseRequested && (typeof body.leaseToken !== 'string' || !LEASE_TOKEN_RE.test(body.leaseToken))) {
          writeJson(res, 400, { error: 'invalid leaseToken' })
          return
        }
        try {
          // Verify the target exists and is a directory.
          await engine.withSftp(alias, async (sftp) => {
            const stats = await withSftpTimeout(sftp, 'stat', remotePath, done => sftp.stat(remotePath, done))
            if (!stats.isDirectory()) throw new Error(`not a directory: ${remotePath}`)
          })
          const workspacePath = router.addRoot(alias, remotePath)
          // The lease is recorded only AFTER the root is served: a token that
          // names a root the router refused would protect nothing.
          if (leaseRequested) recordExtraDirLease(workspacePath, body.leaseToken)
          // Advisory capability probe; never let it fail the mount.
          let capabilities
          try {
            const probed = await engine.probeCapabilities(alias)
            if (probed.rg !== undefined || probed.git !== undefined || probed.inotifywait !== undefined) capabilities = probed
          } catch { /* best-effort */ }
          let registered = false
          let workspaceId
          if (register) {
            try {
              const registry = ctx.get('workspaceRegistry')
              const existing = registry.list().find(entity => workspaceEntityPath(entity, registry) === workspacePath)
              if (existing !== undefined) {
                workspaceId = String(existing.id ?? workspacePath)
                registered = true
              } else if (typeof registry.createCanonical === 'function') {
                const entity = await registry.createCanonical(workspacePath, title || remotePath.split('/').pop())
                workspaceId = String(entity.id ?? workspaceEntityPath(entity, registry) ?? workspacePath)
                registered = true
              }
            } catch (regError) {
              // Mounted in-process but not registered — still usable.
              return writeJson(res, 200, {
                ok: true,
                workspacePath,
                registered: false,
                error: `mounted but not registered: ${regError instanceof Error ? regError.message : String(regError)}`,
              })
            }
          }
          writeJson(res, 200, {
            ok: true,
            workspacePath,
            registered,
            ...(workspaceId !== undefined ? { workspaceId } : {}),
            ...(capabilities !== undefined ? { capabilities } : {}),
          })
        } catch (error) {
          writeJson(res, 400, { error: error instanceof Error ? error.message : String(error), ...hostKeyMismatchFields(error), ...hostKeyUnpinnedFields(error) })
        }
      },
    },
    // ---- extra directory lease reconcile
    //
    // Idempotent and stateless from the caller's side: the dialog fires it when
    // it closes, before opening the directory picker, on page unload, and the
    // periodic sweep reuses the same pass. It only ever drops roots a lease
    // named and no environment commits to — never a registered main root, never
    // a root mounted without a lease — and it reclaims them with
    // `router.removeRoot`, never with detach.
    {
      kind: 'exact',
      path: ROUTES.extraDirLeasesReconcile,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        const body = await readJsonBody(req)
        if (refuseJsonBody(res, body)) return
        try {
          const registry = ctx.get('workspaceRegistry')
          // A dialog that closed says which token it no longer holds, so a
          // cancelled add is reclaimed now rather than one TTL later. The field
          // is optional: an empty body still runs a plain reconcile.
          const release = Array.isArray(body?.release)
            ? body.release.filter(token => typeof token === 'string' && token !== '')
            : undefined
          const result = await reconcileExtraDirLeases({
            router,
            registry,
            disabledHosts: engine?.disabledHosts,
            ...(release === undefined ? {} : { release }),
          })
          writeJson(res, 200, { ok: true, ...result })
        } catch (error) {
          writeJson(res, 500, { ok: false, error: errorMessageOf(error) })
        }
      },
    },
    // ---- unmount (detach / deregister)
    //
    //   detach      disable + archive sessions; the workspace record survives
    //               so the row stays visible (greyed) and can be re-enabled.
    //               Sessions disappear from grouping surfaces, files are
    //               untouched, and unarchiving restores each position. The
    //               DEFAULT: the only reversible mode.
    //   deregister  detach, then delete the workspace record, so the row goes
    //               from the sidebar AND this panel. Sessions are archived,
    //               never deleted.
    //
    // `forget` is an alias of `deregister`: both remove the record.
    {
      kind: 'exact',
      path: ROUTES.unmount,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        const body = await readJsonBody(req)
        if (refuseJsonBody(res, body)) return
        // A doubled spelling from a tool card or a joined path is repaired
        // before it reaches the mount list and the workspace records: those
        // are keyed by the canonical spelling.
        const workspacePath = unfoldRemoteSpelling(
          typeof body?.workspacePath === 'string' ? body.workspacePath.trim() : '',
        )
        if (workspacePath === '') {
          writeJson(res, 400, { error: 'workspacePath is required' })
          return
        }
        const mode = normalizeUnmountMode(body)
        // Detaching alone must NOT archive: the workspace record survives, so
        // its sessions must keep appearing under it. Archiving follows the
        // "also remove the workspace record" opt-in; an explicit
        // `archiveSessions` still wins.
        const archiveSessions = typeof body?.archiveSessions === 'boolean'
          ? body.archiveSessions
          : mode !== 'detach'
        try {
          const wasMounted = router.disableRoot(workspacePath)
          engine.store.entryStore.disableWorkspace(workspacePath)

          const registry = ctx.get('workspaceRegistry')
          const entity = registry?.list?.().find(candidate => workspaceEntityPath(candidate, registry) === workspacePath)

          // Archiving is the recoverable alternative to deleting: the session
          // files stay on disk and the accounting slot is kept, so unarchiving
          // puts each session back where it was.
          const archived = archiveSessions ? await archiveWorkspaceSessions(registry, entity) : { ok: [], failed: [] }

          let deregistered = false
          if (mode !== 'detach') {
            if (entity !== undefined && typeof registry?.delete === 'function') {
              await registry.delete(entity.id)
              deregistered = true
            }
            // "Also delete the workspace record" means the row goes from the
            // SIDEBAR **and** this panel. The panel's list is driven by the
            // detached mark, so that mark must come down in both places it is
            // kept: the persisted list and the in-memory fence.

            router.enableRoot(workspacePath)
            engine.store.entryStore.enableWorkspace(workspacePath)
          }
          writeJson(res, 200, {
            ok: true,
            mode,
            wasMounted,
            deregistered,
            archived: archived.ok,
            // A session that could not be archived is reported, never silently
            // skipped: it stays visible in the UI and the user should know.
            ...(archived.failed.length === 0 ? {} : { archiveFailed: archived.failed }),
          })
        } catch (error) {
          writeJson(res, 400, {
            error: error instanceof Error ? error.message : String(error),
            ...hostKeyMismatchFields(error),
            ...hostKeyUnpinnedFields(error),
          })
        }
      },
    },
    // ---- enable (re-mount a detached workspace)
    {
      kind: 'exact',
      path: ROUTES.enable,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        const body = await readJsonBody(req)
        if (refuseJsonBody(res, body)) return
        const workspacePath = unfoldRemoteSpelling(
          typeof body?.workspacePath === 'string' ? body.workspacePath.trim() : '',
        )
        if (workspacePath === '') {
          writeJson(res, 400, { error: 'workspacePath is required' })
          return
        }
        const parts = parseRemotePath(workspacePath)
        if (parts === undefined) {
          writeJson(res, 400, { error: `not a remote workspace path: ${JSON.stringify(workspacePath)}` })
          return
        }
        const unarchiveSessions = body?.unarchiveSessions !== false
        try {
          // The directory must still exist on the host, or enabling would
          // produce a workspace that looks served but answers ENOENT.
          await engine.withSftp(parts.alias, async (sftp) => {
            const stats = await withSftpTimeout(sftp, 'stat', parts.remotePath, done => sftp.stat(parts.remotePath, done))
            if (!stats.isDirectory()) throw new Error(`not a directory on ${parts.alias}: ${parts.remotePath}`)
          })
          const mounted = router.addRoot(parts.alias, parts.remotePath)
          engine.store.entryStore.enableWorkspace(workspacePath)

          // Enabling answers "serve this path again", not "create a
          // workspace". The sidebar row is something the user creates by
          // mounting, or that a session creates by running work there; the
          // detached row in this panel is only the plugin's own record of "this
          // path was in use". Re-enabling must not resurrect a workspace entry
          // the user has since deleted — that turned one click into a second,
          // unrequested workspace. If the registry no longer knows the path,
          // enabling still lifts the fence and starts serving; the workspace
          // appears when something actually needs it.
          const registry = ctx.get('workspaceRegistry')
          const entity = registry?.list?.().find(candidate => workspaceEntityPath(candidate, registry) === workspacePath)
          const registered = entity !== undefined
          // Serving the workspace again means serving its whole environment:
          // the extra directories saved into it are not workspace records of
          // their own, so nothing else would bring them back after a detach.
          syncEnvironmentRoots({ router, registry, disabledHosts: engine?.disabledHosts })
          const unarchived = unarchiveSessions && entity !== undefined
            ? await unarchiveWorkspaceSessions(registry, entity)
            : { ok: [], failed: [] }

          writeJson(res, 200, {
            ok: true,
            workspacePath: mounted,
            registered,
            unarchived: unarchived.ok,
            ...(unarchived.failed.length === 0 ? {} : { unarchiveFailed: unarchived.failed }),
          })
        } catch (error) {
          writeJson(res, 400, { error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    // ---- viewing preferences (where a clicked file opens, composer hiding)
    {
      kind: 'exact',
      path: ROUTES.preferences,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        const store = engine?.store?.entryStore
        if (typeof store?.setPreferences !== 'function') {
          writeJson(res, 500, { error: 'viewing preferences are unavailable' })
          return
        }
        const body = await readJsonBody(req)
        if (refuseJsonBody(res, body)) return
        // The same rules the store applies on read, so a body and a hand-edited
        // value can never be judged by two different tables. Both keys are
        // OPTIONAL (the panel saves one at a time); anything else is a stale or
        // hand-written client and is refused rather than silently ignored.
        const verdict = preferencesPatchOf(body)
        if (verdict.ok !== true) {
          writeJson(res, 400, { error: verdict.error })
          return
        }
        try {
          const preferences = store.setPreferences(verdict.patch)
          writeJson(res, 200, { ok: true, preferences })
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    // ---- the command audit, read whole
    //
    // GET rather than "the last fifty on /status" for one reason: the audit tab
    // is the surface that asks "what ran here", and a poll that ships a couple of
    // hundred rows every few seconds would make every idle panel pay for it.
    {
      kind: 'exact',
      path: ROUTES.audit,
      handler: async (req, res) => {
        if (!guard(req, res, 'GET')) return
        const url = new URL(req.url ?? '/', 'http://localhost')
        const rawLimit = queryParam(url, 'limit')
        const parsed = rawLimit === undefined ? undefined : Number.parseInt(rawLimit, 10)
        const retention = engine.audit?.capacity ?? 200
        const limit = Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, retention) : undefined
        const sessionId = (queryParam(url, 'session') ?? '').trim()
        const audit = engine.audit
        const commandLog = engine.commandLog
        if (commandLog !== undefined && typeof commandLog.readRows === 'function') {
          const result = commandLog.readRows({
            limit,
            sessionId: sessionId === '' ? undefined : sessionId,
            retention,
          })
          writeJson(res, 200, {
            entries: result.entries.map(publicAuditRow),
            total: result.total,
            retention,
            sequence: audit?.sequence ?? 0,
            diskBytes: Number.isInteger(commandLog.diskBytes) ? commandLog.diskBytes : AUDIT_DISK_BYTES_DEFAULT,
            ...(result.diskError === undefined ? {} : { diskError: result.diskError }),
            ...(sessionId === '' ? {} : { sessionId }),
          })
          return
        }
        if (audit === undefined || typeof audit.list !== 'function') {
          writeJson(res, 200, { entries: [], total: 0, retention: 200, sequence: 0, diskBytes: AUDIT_DISK_BYTES_DEFAULT })
          return
        }
        const all = sessionId === ''
          ? audit.list()
          : audit.listForSession(sessionId)
        const entries = limit === undefined ? all : all.slice(-limit)
        writeJson(res, 200, {
          entries: entries.map(publicAuditRow),
          total: all.length,
          retention: audit.capacity,
          sequence: audit.sequence,
          diskBytes: AUDIT_DISK_BYTES_DEFAULT,
          ...(sessionId === '' ? {} : { sessionId }),
        })
      },
    },
    // ---- how many commands to keep
    {
      kind: 'exact',
      path: ROUTES.auditSettings,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        const store = engine?.store?.entryStore
        const audit = engine.audit
        if (typeof store?.setAudit !== 'function' || audit === undefined || typeof audit.setCapacity !== 'function') {
          writeJson(res, 500, { error: 'the command audit is unavailable' })
          return
        }
        const body = await readJsonBody(req)
        if (refuseJsonBody(res, body)) return
        const verdict = auditSettingsPatchOf(body)
        if (verdict.ok !== true) {
          writeJson(res, 400, { error: verdict.error })
          return
        }
        try {
          // Store first, ring and disk writer second: a write that fails must
          // not leave the panel showing settings the next start would not honour.
          const stored = store.setAudit(verdict.patch)
          const retention = audit.setCapacity(Number.isInteger(stored?.retention) ? stored.retention : (verdict.patch.retention ?? audit.capacity))
          const diskBytes = Number.isInteger(stored?.diskBytes)
            ? stored.diskBytes
            : (Number.isInteger(verdict.patch.diskBytes) ? verdict.patch.diskBytes : (engine.commandLog?.diskBytes ?? AUDIT_DISK_BYTES_DEFAULT))
          engine.commandLog?.configure?.({ retention, diskBytes })
          const total = typeof engine.commandLog?.readRows === 'function'
            ? engine.commandLog.readRows({ retention }).total
            : audit.list().length
          writeJson(res, 200, { ok: true, retention, diskBytes, sequence: audit.sequence, total })
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), { ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
  ]
}
