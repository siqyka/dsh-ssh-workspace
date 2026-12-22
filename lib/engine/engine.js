/**
 * SSH engine: one persistent ssh2 connection per host alias, plus the
 * promisified SFTP surface the remote filesystem backend builds on.
 * Host keys are TOFU: the SHA256 fingerprint is stored and a differing key is
 * refused with both fingerprints named. A lazy second SFTP channel keeps
 * streaming reads from queuing stats and listings.
 *
 * @module @shiqyka/dsh-ssh-workspace/engine
 */

import { createHash, randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { requirePeer } from '../core/peers.js'
import { describeChain } from '../hosts/hosts.js'
import { Diagnostics, KINDS, maskText, redactCommand } from '../core/diagnostics.js'
import { HostStore, expandHome } from '../hosts/hosts.js'
import { AUDIT_CAPACITY, AUDIT_MAX_CAPACITY, AUDIT_MIN_CAPACITY } from './audit-limits.js'
import { isDetachedTarget, normalizeRemotePath, parseRemotePath } from '../core/protocol.js'
import { ReconnectScheduler } from './reconnect.js'
import { enrichConnectError } from './connect-errors.js'
import { probedTools } from '../report/capabilities.js'
import { shellQuote } from '../core/shared.js'
import { positive } from '../core/shared.js'

// `ssh2` is this plugin's own dependency, not a Host peer: a missing tree is a
// dependency problem, not a Host problem (see ROLES in peers.js).
const { Client, createAgent } = requirePeer('ssh2', { kind: 'dependency' })

/** Engine defaults; every entry is overridable through the constructor. */
const DEFAULTS = {
  idleTimeoutMs: 30 * 60_000,
  connectTimeoutMs: 15_000,
  keepaliveIntervalMs: 15_000,
  keepaliveCountMax: 3,
  sweepIntervalMs: 60_000,
  sftpOpenTimeoutMs: 15_000,
  sftpOperationTimeoutMs: 30_000,
}

/** Take a positive finite number from the options, falling back otherwise. */
const tuningOf = positive

/** Translate a raw ssh2/SFTP failure into a stable `code` we can branch on. */
function ftpCodeOf (error) {
  const code = error?.code
  // ssh2 surfaces SFTP status codes numerically; 2 is NO_SUCH_FILE.
  if (code === 2 || error?.message?.includes('No such file')) return 'ENOENT'
  if (code === 4 || error?.message?.includes('Failure')) return 'EIO'
  if (code === 3 || error?.message?.includes('Permission denied')) return 'EACCES'
  if (typeof code === 'string') return code
  return 'EIO'
}

/**
 * Open one SFTP channel with a deadline. ssh2 never cancels an in-flight
 * `sftp` request, so the late callback is ignored after the timer fires; the
 * caller closes the client, which tears the pending request down.
 * @param {any} client - the ready ssh2 client.
 * @param {number} timeoutMs - positive deadline in milliseconds.
 * @returns {Promise<any>} the SFTP channel.
 */
function openSftpChannel (client, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      const error = new Error(`SFTP channel open timed out after ${timeoutMs} ms`)
      error.code = 'SFTP_OPEN_TIMEOUT'
      reject(error)
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    try {
      client.sftp((error, sftp) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error !== undefined && error !== null) reject(error)
        else resolve(sftp)
      })
    } catch (error) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    }
  })
}

/**
 * Whether an error says the SSH transport itself is gone, rather than an
 * ordinary server-side refusal. Kept deliberately narrow so business errors
 * (permission denied, no such file) never mark a live connection broken.
 * @param {unknown} error - the failure to classify.
 * @returns {boolean} true for a transport-loss message.
 */
export function isTransportLossError (error) {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /not connected|channel open failure|session termination/iu.test(message)
}

/**
 * The live remote-target engine: owns the host store, the connection pool and
 * one SFTP channel per host, kept open because the filesystem backend issues
 * many small operations per tool call.
 */
export class SshWorkspaceEngine {
  /**
   * @param {object} [options.logger] - a Cordis logger, when available.
   * @param {object} [options.reconnect] - background-reconnect policy overrides, or `false` to disable background retry.
   */
  constructor (options = {}) {
    this.store = options.store ?? new HostStore()
    this.logger = options.logger
    this.tuning = {
      idleTimeoutMs: tuningOf(options.idleTimeoutMs, DEFAULTS.idleTimeoutMs),
      connectTimeoutMs: tuningOf(options.connectTimeoutMs, DEFAULTS.connectTimeoutMs),
      keepaliveIntervalMs: tuningOf(options.keepaliveIntervalMs, DEFAULTS.keepaliveIntervalMs),
      keepaliveCountMax: tuningOf(options.keepaliveCountMax, DEFAULTS.keepaliveCountMax),
      sweepIntervalMs: tuningOf(options.sweepIntervalMs, DEFAULTS.sweepIntervalMs),
      sftpOpenTimeoutMs: tuningOf(options.sftpOpenTimeoutMs, DEFAULTS.sftpOpenTimeoutMs),
      sftpOperationTimeoutMs: tuningOf(options.sftpOperationTimeoutMs, DEFAULTS.sftpOperationTimeoutMs),
    }
    /** @type {Map<string, object>} alias → live connection record. */
    this.pool = new Map()
    /**
     * The message of the last failed connect attempt, per alias. A failed
     * connect leaves no pooled record, so this is the only place status can say
     * an attempt was tried; cleared on success and by `forget`.
     * @type {Map<string, string>}
     */
    this.failures = new Map()
    /**
     * How many times each alias has connected, ever. Lives outside the pooled
     * record because the record is replaced on reconnect.
     * @type {Map<string, number>}
     */
    this.generations = new Map()
    /** @type {Map<string, Promise<object>>} alias → in-flight acquire. */
    this.acquiring = new Map()
    /**
     * Aliases the boot auto-connect restore queued or is dialing, so `/status`
     * reports "connecting" from the first poll.
     * @type {Set<string>}
     */
    this.autoConnectPending = new Set()
    /** @type {Map<string, { mtimeMs: number, size: number, ctimeMs: number, content: string }>} */
    this.keyCache = new Map()
    /**
     * Capability probes cached per host; cleared when a record closes so a
     * reconnect re-probes the current host state.
     * @type {Map<string, Record<string, boolean|undefined>>}
     */
    this.capabilities = new Map()
    /**
     * Environment facts from the same probe round trip as {@link capabilities},
     * cached and invalidated together.
     * @type {Map<string, import('../report/capabilities.js').RemoteEnvironment>}
     */
    this.environments = new Map()
    /** @type {import('../fs/remote-fs.js').RemoteFileSystem | undefined} */
    this.fs = undefined
    /**
     * Remote workspaces the user unloaded: closed for every operation in every
     * seam, while the SSH connection stays usable. Lives on the engine because
     * shell and subprocess never inspect the filesystem router.
     * @type {Set<string>}
     */
    this.disabledWorkspaces = new Set()
    /**
     * Hosts the user switched off with the panel's power switch: `acquire`
     * refuses them and the disabler tears down their resources. Seeded from the
     * store at boot so a switched-off host stays off across a restart.
     * @type {Set<string>}
     */
    this.disabledHosts = new Set()
    /**
     * In-flight operations per alias, so switching a host off aborts them
     * instead of waiting for a long `exec` to finish.
     * @type {Map<string, Set<AbortController>>}
     */
    this.hostAborts = new Map()
    /**
     * Recent notable events for the status tool and panel. Kept here because
     * `ctx.logger` reaches no user-visible exporter in this deployment.
     * @type {Diagnostics}
     */
    this.diagnostics = options.diagnostics ?? new Diagnostics()
    /**
     * A bounded record of remote commands; separate from {@link diagnostics} so
     * an event burst cannot flush commands, or vice versa.
     * @type {CommandAudit}
     */
    this.audit = options.audit ?? new CommandAudit()
    /**
     * Current-state verdicts for upstream workarounds, separate from the event
     * log; a reader can check for obsolete patches without catching an event.
     * @type {Array<{id: string, probe: string, detail: string, at: number}>}
     */
    this.upstreamWorkarounds = []
    /**
     * One entry per Host seam takeover; separate from {@link upstreamWorkarounds}
     * ("can I delete a patch?" vs "did my takeover land?").
     * @type {Array<{id: string, state: 'installed'|'absent'|'failed', detail: string, at: number}>}
     */
    this.seams = []
    /**
     * Snapshot of the last session-ownership re-claim (see `ownership.js`), or
     * `undefined` before the first measurement (distinct from a measured zero).
     * @type {{at: number, scanned: number, reclaimed: number, pending: number, skipped: string[], degraded: string|null, failures: Array<{path: string, sessionId: string, reason: string}>}|undefined}
     */
    this.ownership = undefined
    /** Extra "is this host still wanted?" predicates. @type {Array<(alias: string) => boolean>} */
    this.wantedChecks = []
    /**
     * Extra predicates that exempt a connection from the idle sweep. Separate
     * from `wantedChecks`: a host may be worth redialing after a drop yet still
     * safe to reclaim after a quiet period.
     * @type {Array<(alias: string) => boolean>}
     */
    this.keepAliveChecks = []
    /**
     * Called after the background loop restores a connection, never after a
     * foreground `acquire` (so ordinary connects do not reopen disabled tunnels).
     * @type {((alias: string, record: object) => void)|undefined}
     */
    this.onReconnected = undefined
    this.disposed = false
    /**
     * Hosts whose key was accepted but could not be recorded, so it was not
     * actually pinned; surfaced in status instead of a silent log.
     * @type {Map<string, {keyType: string, fingerprint: string, at: number}>}
     */
    this.unpinnedHostKeys = new Map()
    /**
     * Background retry for a connection that died while idle. `isWanted` avoids
     * dialing a host with no mounted root, held forward or persistent shell.
     */
    this.reconnector = options.reconnect === false
      ? undefined
      : new ReconnectScheduler({
        attempt: (alias, signal) => {
          // A foreground operation may have healed the host while the timer was
          // armed; do not dial a second socket for the same alias.
          const existing = this.pool.get(alias)
          if (existing !== undefined && existing.broken !== true) return existing
          return this.#backgroundConnect(alias, signal)
        },
        isWanted: alias => this.#isWanted(alias),
        // The restore hook runs on the success path even when a foreground
        // operation healed the host and this attempt reused its record.
        // `reopenEnabled` is idempotent, so running it on every success is safe.
        onRestored: alias => { this.onReconnected?.(alias) },
        diagnostics: this.diagnostics,
        tuning: typeof options.reconnect === 'object' && options.reconnect !== null ? options.reconnect : undefined,
        ...(typeof options.reconnectClock === 'function' ? { now: options.reconnectClock } : {}),
      })
    this.sweeper = setInterval(() => { this.sweep() }, this.tuning.sweepIntervalMs)
    if (typeof this.sweeper.unref === 'function') this.sweeper.unref()
  }

  /**
   * Whether the user switched this host off.
   * @param {string} alias - host alias.
   * @returns {boolean} true when the host is disabled.
   */
  isHostDisabled (alias) {
    return this.disabledHosts.has(alias)
  }

  /**
   * Mark one host as switched off (or back on) in the admission set; the
   * disabler that owns its resources tears them down and calls this.
   * @param {string} alias - host alias.
   * @param {boolean} disabled - true to refuse every operation.
   */
  setHostDisabled (alias, disabled) {
    if (disabled) this.disabledHosts.add(alias)
    else this.disabledHosts.delete(alias)
  }

  /** Seed the admission set, e.g. from the store at boot. @param {string[]} aliases - disabled hosts. */
  setDisabledHosts (aliases) {
    this.disabledHosts = new Set(aliases)
  }

  /**
   * Refuse an operation against a host the user switched off.
   * @param {string} alias - host alias.
   * @throws {Error} with code `HOST_DISABLED` when disabled.
   */
  assertHostEnabled (alias) {
    if (!this.isHostDisabled(alias)) return
    const error = new Error(`host ${JSON.stringify(alias)} is switched off; switch it on before using it`)
    error.code = 'HOST_DISABLED'
    throw error
  }

  /** Abort every command/channel this engine opened for one host. @returns {number} how many were aborted. */
  abortHost (alias) {
    const set = this.hostAborts.get(alias)
    if (set === undefined) return 0
    for (const controller of [...set]) {
      try { controller.abort(new Error(`host ${JSON.stringify(alias)} was switched off`)) } catch { /* already aborted */ }
    }
    return set.size
  }

  /**
   * Register one operation under its alias and combine the caller's signal with
   * the one the engine aborts on host switch-off.
   * @param {string} alias - host alias.
   * @param {AbortSignal} [external] - the caller's cancellation.
   * @returns {{signal: AbortSignal, end: Function}} the combined signal and release.
   */
  #beginHostOperation (alias, external) {
    this.assertHostEnabled(alias)
    const controller = new AbortController()
    /** @type {Array<[AbortSignal, Function]>} */
    const listeners = []
    if (external !== undefined && external !== null) {
      if (external.aborted === true) controller.abort(external.reason)
      else {
        const forward = () => controller.abort(external.reason)
        external.addEventListener?.('abort', forward, { once: true })
        listeners.push([external, forward])
      }
    }
    let set = this.hostAborts.get(alias)
    if (set === undefined) {
      set = new Set()
      this.hostAborts.set(alias, set)
    }
    set.add(controller)
    let ended = false
    return {
      signal: controller.signal,
      end: () => {
        if (ended) return
        ended = true
        for (const [signal, listener] of listeners) signal.removeEventListener?.('abort', listener)
        const current = this.hostAborts.get(alias)
        if (current === undefined) return
        current.delete(controller)
        if (current.size === 0) this.hostAborts.delete(alias)
      },
    }
  }

  attachFileSystem (fs) {
    this.fs = fs
  }

  /** Take the detached-workspace set from the store. */
  setDisabledWorkspaces (workspacePaths) {
    this.disabledWorkspaces = new Set(workspacePaths)
    // Detaching or re-enabling a workspace changes what the alias serves, so
    // any cached metadata under it must not survive the switch.
    for (const path of this.disabledWorkspaces) this.fs?.invalidateWorkspace?.(path)
  }

  /** Mark one remote workspace detached, or lift the mark. */
  markWorkspaceDisabled (workspacePath, disabled) {
    const target = String(workspacePath)
    if (disabled === true) this.disabledWorkspaces.add(target)
    else this.disabledWorkspaces.delete(target)
    this.fs?.invalidateWorkspace?.(target)
  }

  /**
   * Whether a remote target lies inside a detached workspace. A path still
   * covered by another mounted root (nested workspace) is served, so the fence
   * applies only when no served root covers the path.
   * @returns {boolean} true when the target must be refused.
   */
  isDisabledTarget (alias, remotePath) {
    if (this.disabledWorkspaces.size === 0) return false
    return isDetachedTarget(this.disabledWorkspaces, this.fs?.listRoots?.() ?? [], alias, remotePath)
  }

  /**
   * The host-key verifier for one alias as the connect path would install it.
   * Exposed as a seam because the trust decision lives in `#connect` and is
   * otherwise only reachable through a real ssh2 server.
   * @returns {(key: Buffer) => boolean} the verifier; a refusal records details on `overrides.state`.
   */
  verifierForTest (alias, overrides = {}) {
    const resolved = {
      alias,
      host: overrides.host ?? 'example.invalid',
      port: overrides.port ?? 22,
      user: overrides.user ?? 'tester',
    }
    return this.#makeHostKeyVerifier(resolved, overrides.state ?? { mismatch: undefined })
  }

  /** Hosts whose key was accepted without being pinned. */
  unpinnedHostKeyRows () {
    return [...this.unpinnedHostKeys.entries()].map(([alias, value]) => ({ alias, ...value }))
  }

  /**
   * The last failed connect attempt per host, as `{alias, error}` rows sorted
   * by alias (stable status payload).
   * @returns {Array<{alias: string, error: string}>}
   */
  failureRows () {
    return [...this.failures.entries()]
      .map(([alias, error]) => ({ alias, error: String(error) }))
      .sort((left, right) => left.alias.localeCompare(right.alias))
  }

  /**
   * Record the fate of one upstream workaround where status and panel can serve
   * it (the workaround modules cannot reach the user through `ctx.logger`).
   * @param {string} id - stable workaround id (e.g. `UPSTREAM-1-…`).
   */
  noteUpstreamWorkaround (id, verdict) {
    const probe = String(verdict?.probe ?? '')
    this.upstreamWorkarounds.push({
      id: String(id),
      probe,
      detail: String(verdict?.detail ?? ''),
      at: Date.now(),
    })
    // Only states that demand action get an event; the normal startup states
    // would push the one that matters out of the bounded ring.
    if (probe === 'fixed') {
      this.diagnostics.record(KINDS.upstream, `${id}: no longer needed — delete it (${verdict?.detail ?? ''})`)
    } else if (probe === 'unprobeable') {
      this.diagnostics.record(KINDS.upstream, `${id}: cannot judge this Host, re-check after the next upgrade (${verdict?.detail ?? ''})`)
    }
  }

  /**
   * Record the fate of one Host seam takeover: `installed`, `absent` (the
   * composition does not mount that service) or `failed` (service present but
   * shape changed, so the feature silently is not installed). Only `failed`
   * records an event; the other two are normal startup.
   */
  noteSeam (id, state, detail) {
    const verdict = state === 'installed' || state === 'absent' ? state : 'failed'
    this.seams.push({
      id: String(id),
      state: verdict,
      detail: String(detail ?? ''),
      at: Date.now(),
    })
    if (verdict === 'failed') {
      this.diagnostics.record(KINDS.seam, `${id}: not installed — ${String(detail ?? 'the Host shape changed')}`)
    }
  }

  /**
   * The current connection generation for an alias. A generation counts
   * successful connects; consumers compare it to detect that the transport died
   * and whatever ran before the boundary may still be running on the host.
   */
  generationOf (alias) {
    const record = this.pool.get(alias)
    const generation = this.generations.get(alias) ?? 0
    return {
      generation,
      connected: record !== undefined && record.broken !== true,
      since: record?.createdAt,
      // An earlier generation is gone: report a new session, not continuity.
      previousLost: generation > 1 && (record === undefined || record.broken === true),
    }
  }

  /**
   * A human sentence for one alias's generation state, shared by the status
   * tool and the panel so both say the same thing.
   */
  describeGeneration (alias) {
    const state = this.generationOf(alias)
    if (state.generation === 0) return 'never connected in this session'
    if (state.connected) {
      return state.generation === 1
        ? 'connected (first generation)'
        : `connected (generation ${state.generation}); anything started before the reconnect may still be running on the host`
    }
    return `generation ${state.generation} is gone; the next connection starts generation ${state.generation + 1}`
  }

  /**
   * Refuse a target inside a detached workspace.
   * @throws {Error} when the target is inside a detached workspace.
   */
  assertNotDisabled (alias, remotePath) {
    if (!this.isDisabledTarget(alias, remotePath)) return
    throw new Error(`cannot access ssh://${alias}${normalizeRemotePath(remotePath)}: the remote workspace is detached (re-enable it in the panel or with ssh_workspace_enable)`)
  }

  /** Drop every pooled connection and stop the sweeper. */
  dispose () {
    if (this.disposed) return
    this.disposed = true
    clearInterval(this.sweeper)
    this.reconnector?.dispose()
    for (const [alias, record] of this.pool) this.closeRecord(alias, record)
    this.pool.clear()
  }

  /** Close connections idle beyond the configured threshold. */
  sweep () {
    const cutoff = Date.now() - this.tuning.idleTimeoutMs
    for (const [alias, record] of [...this.pool]) {
      if (record.inFlight !== 0 || record.holds !== 0 || record.idleAt >= cutoff) continue
      // A host the user switched on must survive the sweep: an auto-connected
      // host reclaimed after thirty quiet minutes would make boot restore look
      // broken. A throwing predicate must not abort the whole sweep.
      let keep = false
      for (const check of this.keepAliveChecks) {
        try {
          if (check(alias) === true) { keep = true; break }
        } catch { /* a broken check must not pin every host */ }
      }
      if (!keep) this.closeRecord(alias, record)
    }
  }

  /** Register one extra reason a pooled connection may bypass the idle sweep. */
  addKeepAliveCheck (check) {
    if (typeof check === 'function') this.keepAliveChecks.push(check)
  }

  /**
   * Bind one main SFTP channel to its record. A channel error is reported and
   * treated as a transport loss; `end` / `close` only act while the record
   * still owns this exact channel, so an old close cannot hurt a replacement.
   */
  #attachSftpLifecycle (alias, record, sftp) {
    const drop = () => {
      if (record.sftp !== sftp) return
      record.sftp = undefined
      record.broken = true
      this.closeRecord(alias, record)
    }
    sftp.on?.('error', (error) => {
      if (record.sftp !== sftp) return
      const message = error instanceof Error ? error.message : String(error)
      this.diagnostics.record(KINDS.degraded, `SFTP channel error: ${message}`, { alias })
      drop()
    })
    sftp.on?.('end', drop)
    sftp.on?.('close', drop)
  }

  /** Close one pooled record, leaving any replacement record alone. */
  closeRecord (alias, record) {
    // Whether this was the live record decides the pool update and whether the
    // close is worth reporting (a replaced record was already reported).
    const wasLive = this.pool.get(alias) === record
    if (wasLive) this.pool.delete(alias)
    // A new connection means the cached capability probe no longer holds.
    this.capabilities.delete(alias)
    this.environments.delete(alias)
    if (wasLive && record.broken === true) {
      this.diagnostics.record(KINDS.disconnect, 'connection closed after a transport error', { alias })
    }
    const sftp = record.sftp
    const streamSftp = record.streamSftp
    // Clear before ending so the lifecycle listeners see a stale channel and
    // do not re-enter closeRecord for this deliberate teardown.
    record.sftp = undefined
    record.streamSftp = undefined
    try { sftp?.end?.() } catch { /* channel already gone */ }
    try { streamSftp?.end?.() } catch { /* channel already gone */ }
    try { record.client.end() } catch { /* socket already gone */ }
    // Hops are separate connections; closing the target does not close them.
    try { record.jumpChain?.close?.() } catch { /* already gone */ }
  }

  /** Drop the pooled connection because its configuration changed; next use reconnects. */
  forget (alias) {
    // A deliberate disconnect / config edit cancels background retry: retrying
    // the old descriptor would fight the edit, and the close handler is
    // identity-guarded.
    this.reconnector?.cancel(alias, 'the host entry changed or the connection was dropped on purpose')
    // A deliberate disconnect makes the previous failure irrelevant.
    this.failures.delete(alias)
    const record = this.pool.get(alias)
    if (record !== undefined) this.closeRecord(alias, record)
  }

  /**
   * Whether anything on this host still needs its connection: a mounted root,
   * a held forward/stream, or a registered intent that outlives the socket.
   * @returns {boolean} true when a mounted root or held resource needs it.
   */
  #isWanted (alias) {
    for (const root of this.fs?.listRoots?.() ?? []) {
      if (parseRemotePath(root)?.alias === alias) return true
    }
    // `holds` counts open port forwards and pinned streaming consumers.
    for (const [, record] of this.pool) {
      if (record.alias === alias && (record.holds ?? 0) > 0) return true
    }
    // Consumers torn down by the drop no longer show in `holds`, but their
    // intent survives; registered from lib/index.js to keep the engine decoupled.
    for (const check of this.wantedChecks) {
      try {
        if (check(alias) === true) return true
      } catch { /* a broken check must not turn into "not wanted" */ }
    }
    return false
  }

  /** Register one extra reason a host may still need its connection. */
  addWantedCheck (check) {
    if (typeof check === 'function') this.wantedChecks.push(check)
  }

  /**
   * One attempt made by the background loop. The descriptor is rebuilt from the
   * store each time so edits are picked up. A descriptor-level failure is
   * marked `fatal` to stop the loop; transport/auth failures stay retryable.
   */
  async #backgroundConnect (alias, signal) {
    try {
      await this.connectConfig(this.store.resolve(alias))
    } catch (error) {
      const fatal = error instanceof Error ? error : new Error(String(error))
      fatal.fatal = true
      throw fatal
    }
    const record = await this.acquire(alias, { background: true, signal })
    // Never call `onReconnected` here: the restore hook runs from the
    // scheduler's success path, whether or not this attempt dialed.
    this.logger?.info?.(`ssh-workspace: reconnected to ${alias}`)
    return record
  }

  /**
   * Build the ssh2 connect configuration for one host record.
   * @returns {Promise<object>} ssh2 `ConnectConfig`.
   * @throws {Error} when key auth names a missing or unreadable key.
   */
  async connectConfig (resolved) {
    /** @type {Record<string, unknown>} */
    const config = {
      host: resolved.host,
      port: resolved.port,
      username: resolved.user,
      readyTimeout: this.tuning.connectTimeoutMs,
      keepaliveInterval: this.tuning.keepaliveIntervalMs,
      keepaliveCountMax: this.tuning.keepaliveCountMax,
      tryKeyboard: true,
    }
    // Opt-in compress is a connection-level ssh2 option. `agentForward` is
    // deliberately NOT set here: connect-level forwarding hard-throws without an
    // agent and would apply to every channel, including read-only SFTP. Command
    // channels request it themselves (see channelExecOptions).
    if (resolved.compress === true) config.compress = true
    const auth = resolved.auth ?? { kind: 'agent' }
    if (auth.kind === 'password') {
      if (typeof auth.password !== 'string' || auth.password === '') {
        throw new Error(`host ${JSON.stringify(resolved.alias)} uses password auth but the store holds no password`)
      }
      config.password = auth.password
    } else if (auth.kind === 'agent') {
      const agentPath = resolveAgentPath(auth.agentPath)
      if (agentPath === undefined) {
        throw new Error(`host ${JSON.stringify(resolved.alias)} uses agent auth but no ssh-agent is available (set SSH_AUTH_SOCK or configure an agent path)`)
      }
      config.agent = agentPath
    } else {
      const keyPath = expandHome(auth.keyPath ?? '')
      if (keyPath === '') {
        throw new Error(`host ${JSON.stringify(resolved.alias)}: private key not found at ${JSON.stringify(auth.keyPath ?? '(unset)')}`)
      }
      let info
      try {
        info = await stat(keyPath)
      } catch (error) {
        if (error?.code === 'ENOENT') {
          throw new Error(`host ${JSON.stringify(resolved.alias)}: private key not found at ${JSON.stringify(auth.keyPath ?? '(unset)')}`)
        }
        throw error
      }
      const cached = this.keyCache.get(keyPath)
      if (cached !== undefined
        && cached.mtimeMs === info.mtimeMs
        && cached.size === info.size
        && cached.ctimeMs === info.ctimeMs) {
        config.privateKey = cached.content
      } else {
        const content = await readFile(keyPath, 'utf8')
        this.keyCache.set(keyPath, { mtimeMs: info.mtimeMs, size: info.size, ctimeMs: info.ctimeMs, content })
        config.privateKey = content
      }
      if (typeof auth.passphrase === 'string' && auth.passphrase !== '') config.passphrase = auth.passphrase
    }
    // A forwarding host needs an agent on the connection; key/password auth
    // only notes the endpoint here and `#connect` checks reachability.
    if (resolved.agentForward === true && config.agent === undefined) {
      const agentPath = resolveAgentPath()
      if (agentPath !== undefined) config.agent = agentPath
    }
    return config
  }

  /**
   * Host-key verifier: trust on first use, then pin. The first key seen for an
   * alias is recorded and accepted; afterwards only the same fingerprint passes,
   * otherwise the handshake fails with both fingerprints in the error.
   */
  #makeHostKeyVerifier (resolved, state) {
    return (key) => {
      const blob = Buffer.isBuffer(key) ? key : Buffer.from(String(key), 'utf8')
      const keyType = hostKeyTypeOf(blob)
      const fingerprint = hostKeyFingerprint(blob)
      let recorded
      try {
        recorded = this.store.knownHostKey(resolved.alias)
      } catch (error) {
        // Unreadable is not unpinned: refuse rather than re-run TOFU blind.
        const failure = new Error(
          `host ${JSON.stringify(resolved.alias)}: the recorded host key could not be read, so the connection was refused ` +
          `(${error instanceof Error ? error.message : String(error)})`,
          { cause: error },
        )
        failure.fatal = true
        state.error = failure
        this.diagnostics.record(KINDS.degraded, failure.message, { alias: resolved.alias })
        return false
      }
      if (recorded === undefined) {
        try {
          this.store.rememberHostKey(resolved.alias, { host: resolved.host, port: resolved.port, keyType, fingerprint })
          this.logger?.info?.(`ssh-workspace: recorded host key for ${resolved.alias} (${keyType} ${fingerprint})`)
        } catch (error) {
          // The connection still succeeds, but the unpinned state must be
          // visible in status, not silently logged.
          this.diagnostics.record(KINDS.degraded, `host key NOT pinned: could not write it to the host store (${error instanceof Error ? error.message : String(error)}). The next connection will trust this key again on first use.`, { alias: resolved.alias })
          state.unpinned = { keyType, fingerprint }
          this.unpinnedHostKeys.set(resolved.alias, { keyType, fingerprint, at: Date.now() })
        }
        return true
      }
      if (recorded.fingerprint === fingerprint) {
        // A key that is now on record no longer needs the warning.
        this.unpinnedHostKeys.delete(resolved.alias)
        return true
      }
      state.mismatch = { recorded, presented: { keyType, fingerprint } }
      return false
    }
  }

  /**
   * Verifier for a probe: refuses a key disagreeing with the record and writes
   * nothing. Pinning is what a real connection does; an unknown key is accepted
   * here, but a saved password is never sent to an unpinned host.
   * @param {object} resolved - the descriptor being probed.
   * @param {{mismatch?: object}} state - receives the refusal details.
   * @returns {(key: Buffer) => boolean} the verifier.
   */
  #makeProbeHostKeyVerifier (resolved, state) {
    return (key) => {
      const blob = Buffer.isBuffer(key) ? key : Buffer.from(String(key), 'utf8')
      const fingerprint = hostKeyFingerprint(blob)
      let recorded
      try {
        recorded = this.store.knownHostKey(resolved.alias)
      } catch (error) {
        const failure = new Error(
          `host ${JSON.stringify(resolved.alias)}: the recorded host key could not be read, so the probe was refused ` +
          `(${error instanceof Error ? error.message : String(error)})`,
          { cause: error },
        )
        failure.fatal = true
        state.error = failure
        return false
      }
      if (recorded === undefined) {
        // Never send a saved password to an unpinned host from a probe.
        if (resolved.auth?.kind === 'password') {
          const failure = new Error(
            `host ${JSON.stringify(resolved.alias)}: the host key is not pinned yet, so the probe will not send the saved password. ` +
            'Connect once to record the key, then test it.',
          )
          failure.fatal = true
          state.error = failure
          return false
        }
        return true
      }
      if (recorded.fingerprint === fingerprint) return true
      state.mismatch = { recorded, presented: { keyType: hostKeyTypeOf(blob), fingerprint } }
      return false
    }
  }

  /**
   * Dial one ad-hoc descriptor and hang up. The editor's "test" checks the
   * fields on screen; nothing is pooled or pinned, and a changed recorded key
   * still refuses the probe.
   * @param {object} resolved - a descriptor, shaped as `store.resolve` builds one.
   * @returns {Promise<{durationMs: number}>} how long the handshake took.
   */
  async probeDescriptor (resolved) {
    // A probe dials the host too: a switched-off host must not answer "test".
    this.assertHostEnabled(resolved?.alias)
    const config = await this.connectConfig(resolved)
    const hostKey = { mismatch: undefined }
    config.hostVerifier = this.#makeProbeHostKeyVerifier(resolved, hostKey)
    const started = Date.now()
    const client = await this.#dial(config, resolved, hostKey)
    const durationMs = Date.now() - started
    try { client.destroy() } catch { /* already closed */ }
    return { durationMs }
  }

  /**
   * Connect (or reuse) the pooled connection for an alias.
   * @param {boolean} [options.background] - this call is the reconnect loop.
   */
  async acquire (alias, options = {}) {
    if (this.disposed) throw new Error('ssh-workspace engine is disposed')
    options.signal?.throwIfAborted?.()
    // Every connection passes here: a switched-off host must not even reuse a
    // pooled socket.
    this.assertHostEnabled(alias)
    const existing = this.pool.get(alias)
    if (existing !== undefined && !existing.broken) {
      // `~/.ssh/config` may have changed on disk. Close the record but do not
      // `forget()`: the reconnect loop must keep trying for a mounted root.
      // The next operation dials with the current config.
      if (existing.configStamp !== undefined && existing.configStamp !== this.store.configStamp()) {
        this.diagnostics.record(
          KINDS.disconnect,
          'connection closed because the SSH config changed on disk; the next operation reconnects with the new settings',
          { alias },
        )
        this.closeRecord(alias, existing)
      } else {
        return existing
      }
    } else if (existing !== undefined) {
      this.closeRecord(alias, existing)
    }
    const pending = this.acquiring.get(alias)
    if (pending !== undefined) return await pending
    const task = this.#connect(alias, options.signal)
    this.acquiring.set(alias, task)
    try {
      return await task
    } catch (error) {
      // Remember the failure before any retry decision: it is the only status
      // channel for a fatal failure that arms no loop row.
      this.failures.set(alias, error instanceof Error ? error.message : String(error))
      // Foreground failures are a status transition; background attempts and
      // caller aborts are handled elsewhere.
      if (options.background !== true && error?.name !== 'AbortError' && options.signal?.aborted !== true) {
        const kind = typeof error?.kind === 'string' ? error.kind : 'unknown'
        const headline = String(error instanceof Error ? error.message : error).split('\n')[0]
        this.diagnostics.record(KINDS.connectFailed, `connect failed (${kind}): ${headline}`, { alias })
      }
      // Hand a failed foreground acquire to the background loop so recovery
      // does not depend on the next user action; never retry fatal failures.
      if (options.background !== true && this.reconnector !== undefined && error?.fatal !== true) {
        this.reconnector.noteLost(alias, error instanceof Error ? error.message : String(error))
      }
      throw error
    } finally {
      if (this.acquiring.get(alias) === task) this.acquiring.delete(alias)
    }
  }

  /**
   * Dial one ssh2 connection with the engine's handshake rules (shared by real
   * connects and probes so "test" exercises the same path as a real connection).
   * @param {object} config - a complete ssh2 `ConnectConfig`, verifier included.
   * @param {object} resolved - the descriptor, for error messages.
   * @param {{mismatch?: object}} hostKey - the slot the verifier writes a refusal into.
   * @returns {Promise<object>} the ready client, or a rejection.
   */
  #dial (config, resolved, hostKey, signal) {
    return new Promise((resolve, reject) => {
      const candidate = new Client()
      let settled = false
      const detachAbort = () => signal?.removeEventListener?.('abort', onAbort)
      const fail = (error) => {
        if (settled) return
        settled = true
        detachAbort()
        try { candidate.destroy() } catch { /* already closed */ }
        if (hostKey.error !== undefined) {
          reject(hostKey.error)
          return
        }
        if (hostKey.mismatch !== undefined) {
          reject(hostKeyMismatchError(resolved.alias, resolved, hostKey.mismatch, error))
          return
        }
        // A caller abort is not a connect failure.
        if (error?.name === 'AbortError') {
          reject(error)
          return
        }
        // Everything else gets the standard connect-error enrichment.
        reject(enrichConnectError(resolved.alias, resolved, error, this.tuning.connectTimeoutMs))
      }
      const onAbort = () => {
        const aborted = new Error(`connection attempt to ${JSON.stringify(resolved.alias)} was aborted`)
        aborted.name = 'AbortError'
        fail(aborted)
      }
      if (signal?.aborted === true) {
        onAbort()
        return
      }
      signal?.addEventListener?.('abort', onAbort, { once: true })
      candidate.once('ready', () => {
        if (settled) return
        settled = true
        detachAbort()
        resolve(candidate)
      })
      candidate.on('keyboard-interactive', (name, instructions, lang, prompts, finish) => {
        // Answer a keyboard-interactive password challenge only when it matches.
        if (config.password !== undefined && prompts.length > 0 && prompts.every(prompt => /password/iu.test(prompt.prompt))) {
          finish(prompts.map(() => config.password))
          return
        }
        fail(new Error(`authentication failed (keyboard-interactive): ${prompts.map(prompt => prompt.prompt.trim()).join(', ') || 'unsupported challenge'}`))
      })
      // Keep an error listener past the handshake: ssh2 may emit a second error.
      candidate.on('error', fail)
      try {
        candidate.connect(config)
      } catch (error) {
        fail(error)
      }
    })
  }

  /** Establish one new connection plus its SFTP channel. */
  async #connect (alias, signal) {
    signal?.throwIfAborted?.()
    const resolved = this.store.resolve(alias)
    const config = await this.connectConfig(resolved)
    // Each hop is its own SSH connection chained through forwarded TCP channels,
    // tied to this record's lifetime (see `closeRecord`).
    const chain = await this.#openJumpChain(resolved, signal)
    // An agent attached only for forwarding must answer before joining; a dead
    // Pageant would otherwise replace the real auth error. Agent AUTH still
    // wants its endpoint regardless.
    if (config.agent !== undefined && resolved.auth?.kind !== 'agent') {
      if (!await agentIsReachable(config.agent)) {
        // Inert, not fatal: the command channels simply open without the flag.
        config.agent = undefined
        this.logger?.info?.(`ssh-workspace: ${alias} asks for agent forwarding but no agent is reachable; commands run without it`)
      }
    }
    if (chain.sock !== undefined) config.sock = chain.sock
    // A refused host key is recorded here because ssh2's transport error cannot
    // carry the details.
    const hostKey = { mismatch: undefined }
    config.hostVerifier = this.#makeHostKeyVerifier(resolved, hostKey)
    const client = await this.#dial(config, resolved, hostKey, signal)

    /** @type {object} */
    // `holds` counts long-lived consumers (port forwards) so the sweeper keeps
    // the connection; `generation` lets a reconnect be reported as a new
    // generation, not continuity of remote processes. See `generationOf`.
    this.generations.set(alias, (this.generations.get(alias) ?? 0) + 1)
    // Mirror the host's forwarding wish for per-channel opens; SFTP stays
    // without it.
    const record = { alias, client, sftp: undefined, streamSftp: undefined, idleAt: Date.now(), inFlight: 0, holds: 0, broken: false, jumpChain: chain, generation: this.generations.get(alias), createdAt: Date.now(), agentForward: resolved.agentForward === true,
      // Stamp taken after `resolve()` so a file changing between the two steps
      // cannot leave the record believing it is current.
      configStamp: this.store.configStamp() }
    client.on('error', () => { record.broken = true })
    client.on('close', () => {
      record.broken = true
      // The pool slot distinguishes unplanned death from local teardown: every
      // deliberate path removes the slot before ending the client.
      if (this.pool.get(alias) !== record) return
      this.reconnector?.noteLost(alias, 'transport lost')
    })
    try {
      record.sftp = await openSftpChannel(client, this.tuning.sftpOpenTimeoutMs)
      record.sftp.dshSshWorkspaceOperationTimeoutMs = this.tuning.sftpOperationTimeoutMs
      this.#attachSftpLifecycle(alias, record, record.sftp)
    } catch (error) {
      this.closeRecord(alias, record)
      const detail = error instanceof Error ? error.message : String(error)
      const wrapped = error?.code === 'SFTP_OPEN_TIMEOUT'
        ? new Error(`host ${JSON.stringify(alias)}: ${detail}. The SSH connection itself worked, but the server did not answer the SFTP subsystem request in time`)
        : new Error(`host ${JSON.stringify(alias)}: could not open an SFTP channel: ${detail}. The SSH connection itself worked, so the server most likely does not enable the sftp subsystem — check "Subsystem sftp" (e.g. internal-sftp) in the host's sshd_config`)
      if (typeof error?.code === 'string') wrapped.code = error.code
      throw wrapped
    }
    this.pool.set(alias, record)
    // A live socket means the last failure is over.
    this.failures.delete(alias)
    // A live connection retires a `gave-up` background retry row.
    this.reconnector?.noteConnected(alias)
    // Note "used" only after a successful connect; a chain failing at hop two
    // does not count as using the target.
    try { this.store.entryStore?.noteHostUsed?.(alias) } catch { /* bookkeeping */ }
    this.logger?.info?.(`ssh-workspace: connected to ${alias} (${resolved.user}@${resolved.host}:${resolved.port})`)
    // Describe the route the chain actually opened (alias + host + port), not
    // just the target, so a skipped bastion is distinguishable.
    const route = chain.hops.length === 0
      ? ''
      : ` via ${chain.hops.map(hop => `${hop.alias === hop.host ? '' : `${hop.alias} = `}${hop.host}:${hop.port}`).join(' → ')}`
    this.diagnostics.record(
      KINDS.connect,
      `connected to ${resolved.user}@${resolved.host}:${resolved.port}${route}`,
      { alias },
    )
    return record
  }

  /**
   * Build the jump chain for one descriptor, returning the stream to dial on.
   * Each hop authenticates and pins its own host key under its own alias; a hop
   * with a changed key is refused even if the target's key is fine. Credentials
   * are never reused across hops. Every hop is resolved before dialing so a bad
   * hop does not leave authenticated sessions behind.
   */
  async #openJumpChain (resolved, signal) {
    signal?.throwIfAborted?.()
    const chain = resolved.jump
    /** Nothing to build: the overwhelming majority of hosts. */
    if (chain?.kind !== 'chain' || chain.hops.length === 0) {
      return { hops: [], description: 'direct connection', close: () => {} }
    }
    // Resolve every hop before dialing: unresolved ports inherit the referenced
    // host's port, and the next hop's real address must be known before the
    // tunnel is opened. Failing early also avoids leaking authenticated hops.
    /** @type {Array<{alias: string, user: string, host: string, port: number, auth: object, agentForward?: boolean, compress?: boolean}>} */
    const plan = []
    for (const hop of chain.hops) {
      let hopResolved
      try {
        hopResolved = this.store.resolve(hop.host)
      } catch (error) {
        throw new Error(`ProxyJump hop ${JSON.stringify(hop.host)} (${describeChain(chain)}): ${error instanceof Error ? error.message : String(error)}`)
      }
      plan.push({
        ...hopResolved,
        // `user@` / `:port` in the chain override the resolved entry.
        ...(hop.user === undefined ? {} : { user: hop.user }),
        ...(hop.port === undefined ? {} : { port: hop.port }),
      })
    }
    /** @type {Array<{client: any, alias: string}>} */
    const opened = []
    /** @type {any} */
    let sock
    const closeAll = () => {
      for (const hop of [...opened].reverse()) {
        try { hop.client.end() } catch { /* already gone */ }
      }
    }
    try {
      for (let index = 0; index < plan.length; index += 1) {
        signal?.throwIfAborted?.()
        const hop = plan[index]
        const hopConfig = await this.connectConfig(hop)
        if (sock !== undefined) hopConfig.sock = sock
        const hopKeyState = { mismatch: undefined }
        hopConfig.hostVerifier = this.#makeHostKeyVerifier({ ...hop }, hopKeyState)
        const hopClient = await new Promise((resolve, reject) => {
          const candidate = new Client()
          let settled = false
          const fail = (error) => {
            if (settled) return
            settled = true
            try { candidate.destroy() } catch { /* already closed */ }
            if (hopKeyState.mismatch !== undefined) {
              reject(hostKeyMismatchError(hop.alias, hop, hopKeyState.mismatch, error))
              return
            }
            reject(error instanceof Error ? error : new Error(String(error)))
          }
          candidate.once('ready', () => {
            if (settled) return
            settled = true
            resolve(candidate)
          })
          candidate.on('keyboard-interactive', (name, instructions, lang, prompts, finish) => {
            if (hopConfig.password !== undefined && prompts.length > 0 && prompts.every(prompt => /password/iu.test(prompt.prompt))) {
              finish(prompts.map(() => hopConfig.password))
              return
            }
            fail(new Error(`authentication to jump hop ${JSON.stringify(hop.alias)} failed (keyboard-interactive): ${prompts.map(prompt => prompt.prompt.trim()).join(', ') || 'unsupported challenge'}`))
          })
          // An error after 'ready' belongs to the hop's lifetime, not this
          // handshake.
          candidate.on('error', (error) => {
            if (settled) this.logger?.warn?.(`ssh-workspace: jump hop ${hop.alias} errored: ${error.message ?? String(error)}`)
            else fail(error)
          })
          try {
            candidate.connect(hopConfig)
          } catch (error) {
            fail(error)
          }
        })
        opened.push({ client: hopClient, alias: hop.alias, host: hop.host, port: hop.port, user: hop.user })
        this.diagnostics.record(
          KINDS.connect,
          `jump hop ${hop.alias} connected (${hop.user}@${hop.host}:${hop.port})`,
          { alias: resolved.alias },
        )
        // Open the tunnel toward the next hop's resolved address, or the target's
        // after the last hop.
        const next = index + 1 < plan.length
          ? { host: plan[index + 1].host, port: plan[index + 1].port }
          // The LAST hop resolves the target's name, as the bastion sees it.
          : { host: resolved.host, port: resolved.port }
        sock = await new Promise((resolve, reject) => {
          hopClient.forwardOut('127.0.0.1', 0, next.host, next.port, (error, stream) => {
            if (error !== undefined && error !== null) {
              reject(new Error(`jump hop ${JSON.stringify(hop.alias)} could not open a channel to ${next.host}:${next.port}: ${error.message ?? String(error)}`))
            } else resolve(stream)
          })
        })
      }
      return {
        sock,
        // Each hop reports the alias the user wrote plus its resolved address:
        // the alias alone loses the dialed port.
        hops: opened.map(entry => ({
          alias: entry.alias,
          host: entry.host,
          port: entry.port,
          user: entry.user,
        })),
        description: describeChain(chain),
        close: () => {
          // The stream rides the LAST hop, so destroy it before that hop ends.
          try { sock?.destroy?.() } catch { /* already gone */ }
          closeAll()
        },
      }
    } catch (error) {
      // Destroy a half-built chain so a failed attempt leaks no authenticated
      // bastion sessions; `destroy()` avoids FIN-WAIT lingering.
      try { sock?.destroy?.() } catch { /* already gone */ }
      for (const hop of [...opened].reverse()) {
        try { hop.client.destroy() } catch { /* already gone */ }
      }
      throw error
    }
  }

  /**
   * Run one SFTP operation against a live connection, reconnecting once when the
   * transport dies. Replay is safe only for READS (a lost write reply may mean
   * the write committed). The caller declares the class: `'read'` (default)
   * replays once; `'write'` closes the dead record and surfaces the failure,
   * with the outcome marked unknown.
   * @template T
   * @param {'read'|'write'} [options.kind] - replay class; 'read' by default.
   */
  async withSftp (alias, operation, options = {}) {
    const replayable = options.kind !== 'write'
    let lastError
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const record = await this.acquire(alias)
      record.idleAt = Date.now()
      record.inFlight += 1
      try {
        return await operation(record.sftp, record)
      } catch (error) {
        lastError = error
        // Replay only when the transport died, never for a logic error on a
        // healthy connection.
        if (!record.broken) throw error
        // Close before recording the retry so the diagnostic log stays in
        // chronological order.
        this.closeRecord(alias, record)
        if (!replayable) {
          // A write may have landed: report the unknown outcome, not a retry.
          this.diagnostics.record(KINDS.disconnect, `connection lost during a write; the remote outcome is unknown: ${error instanceof Error ? error.message : String(error)}`, { alias })
          throw markOutcomeUnknown(error)
        }
        this.diagnostics.record(KINDS.reconnect, `reconnecting after a transport error: ${error instanceof Error ? error.message : String(error)}`, { alias })
      } finally {
        record.inFlight -= 1
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError))
  }

  /**
   * The record's dedicated SFTP channel for streaming reads, opened lazily. A
   * failing open degrades to the shared channel; a stream channel that closes is
   * dropped so the next reader reopens it.
   */
  async streamChannel (record) {
    if (record.streamSftp !== undefined) return record.streamSftp
    // Single-flight: concurrent readers open and share exactly one channel,
    // rather than leaking an unreferenced second channel.
    let opening = record.streamOpening
    if (opening === undefined) {
      opening = openSftpChannel(record.client, this.tuning.sftpOpenTimeoutMs)
      record.streamOpening = opening
    }
    let channel
    try {
      channel = await opening
    } catch (error) {
      // Degrading is correct, but record why so "large files are slow" is
      // traceable.
      const reason = error instanceof Error ? error.message : String(error)
      this.diagnostics.record(KINDS.degraded, `stream channel unavailable; large reads share the main SFTP channel: ${reason}`, { alias: record.alias })
      return record.sftp
    } finally {
      // Clear the in-flight slot on both outcomes; a rejected open must not be
      // cached.
      if (record.streamOpening === opening) record.streamOpening = undefined
    }
    channel.dshSshWorkspaceOperationTimeoutMs = this.tuning.sftpOperationTimeoutMs
    const forget = () => {
      if (record.streamSftp === channel) record.streamSftp = undefined
    }
    channel.on?.('close', forget)
    channel.on?.('error', (error) => {
      forget()
      const reason = error instanceof Error ? error.message : String(error)
      this.diagnostics.record(KINDS.degraded, `stream channel error; large reads share the main SFTP channel: ${reason}`, { alias: record.alias })
      try { channel.end?.() } catch { /* channel already gone */ }
    })
    record.streamSftp = channel
    return channel
  }

  /**
   * Remote paths usable as writable scratch space for atomic publication;
   * `/tmp` matches the local backend's writable-root policy.
   */
  static get stagingRoot () {
    return '/tmp'
  }

  /**
   * Probe which optional remote tools a host has, plus its environment facts
   * (shell, locale, disk, inotify limit) in one round trip. Interpretation lives
   * in `capabilities.js`; the probe never throws and never caches an all-unknown
   * result. Output is matched by line prefix so paths or locale text cannot
   * produce false positives.
   * @param {AbortSignal} [options.signal] - caller cancellation.
   */
  async probeCapabilities (alias, options = {}) {
    const cached = this.capabilities.get(alias)
    if (cached !== undefined && options.refresh !== true) return cached
    /** @type {Record<string, boolean|undefined>} */
    const result = {}
    for (const tool of probedTools()) result[tool] = undefined
    // Each marker is printed only when the tool resolved; `set +e` keeps a
    // missing utility from aborting a shell configured with `errexit`.
    const toolSweep = probedTools()
      .map(tool => `command -v ${tool} >/dev/null 2>&1 && printf 'dsh-tool:%s\\n' ${tool}`)
      .join('; ')
    const script = [
      'set +e',
      toolSweep,
      // Report the login shell itself: csh/fish would break POSIX syntax.
      `printf 'dsh-env:shell:%s\\n' "\${SHELL:-}"`,
      `printf 'dsh-env:locale:%s\\n' "\${LC_ALL:-\${LC_CTYPE:-\${LANG:-}}}"`,
      // `-P` forces the portable single-line format so the field index is stable.
      `printf 'dsh-env:disk:%s\\n' "$(df -Pk . 2>/dev/null | awk 'NR==2{print $4}')"`,
      `printf 'dsh-env:watch:%s\\n' "$(cat /proc/sys/fs/inotify/max_user_watches 2>/dev/null)"`,
      // tar --version distinguishes GNU/bsdtar from BusyBox tar, which rejects
      // the GNU argument shapes the packed transfer path uses.
      `printf 'dsh-env:tar:%s\\n' "$(tar --version 2>/dev/null | head -n 1)"`,
      `printf 'dsh-probe-done\\n'`,
    ].join('; ')
    try {
      // Read-only by construction, so replay after a lost connection is safe.
      const outcome = await this.exec(alias, script, { timeoutMs: 15_000, signal: options.signal, replay: 'safe', origin: 'probe' })
      if (outcome.success !== true && outcome.exitCode !== 0) return result
      // Without the completion marker, absent lines are not trustworthy.
      if (!outcome.stdout.includes('dsh-probe-done')) return result
      const lines = outcome.stdout.split(/\r?\n/u)
      const present = new Set()
      /** @type {import('../report/capabilities.js').RemoteEnvironment} */
      const environment = {}
      for (const line of lines) {
        if (line.startsWith('dsh-tool:')) {
          present.add(line.slice('dsh-tool:'.length).trim())
          continue
        }
        if (!line.startsWith('dsh-env:')) continue
        const rest = line.slice('dsh-env:'.length)
        const separator = rest.indexOf(':')
        if (separator < 0) continue
        const key = rest.slice(0, separator)
        const value = rest.slice(separator + 1).trim()
        if (value === '') continue
        if (key === 'tar') { environment.tar = value; continue }
        if (key === 'shell' || key === 'locale') environment[key] = value
        else if (key === 'disk' || key === 'watch') {
          const parsed = Number.parseInt(value, 10)
          if (Number.isFinite(parsed)) environment[key === 'disk' ? 'diskFreeKb' : 'inotifyWatches'] = parsed
        }
      }
      // The completion marker makes an absent line meaningful.
      for (const tool of probedTools()) result[tool] = present.has(tool)
      // `command -v tar` is not enough: BusyBox answers it but rejects GNU
      // argument shapes.
      if (result.tar === true && !/\b(GNU tar|bsdtar)\b/iu.test(String(environment.tar ?? ''))) result.tar = false
      // Never cache an all-unknown result: one bad probe would last the session.
      this.capabilities.set(alias, result)
      this.environments.set(alias, environment)
      return result
    } catch {
      return result
    }
  }

  /** The environment facts from the last successful probe, if any. */
  environmentOf (alias) {
    return this.environments.get(alias)
  }

  /**
   * Run one shell command on a remote host. A transport death is replayed once
   * only for a caller-declared read-only command and only before any output:
   * "no output" is not proof the command did not run. Everything else reports
   * `outcome: 'unknown'` rather than risking a duplicate side effect.
   * @param {number} [options.timeoutMs] - wall-clock budget; `0` means none.
   * @param {boolean} [options.audit] - `false` excludes read-only housekeeping from the audit ring.
   * @param {string} [options.origin] - audit source label; unknown values fall back to the channel.
   * @param {AbortSignal} [options.signal] - caller cancellation.
   */
  async exec (alias, command, options = {}) {
    const started = Date.now()
    // Checked before `acquire`: a cancelled command must not dial a host.
    if (options.signal?.aborted === true) {
      return {
        success: false,
        exitCode: null,
        timedOut: false,
        stdout: '',
        stderr: '',
        truncated: false,
        durationMs: 0,
        error: 'command aborted by the caller',
      }
    }
    // `0` means no wall-clock budget; unset still defaults to 60 s.
    const budget = options.timeoutMs === 0
      ? 0
      : Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 60_000
    const maxBytes = Number.isFinite(options.maxOutputBytes) && options.maxOutputBytes > 0 ? options.maxOutputBytes : 2 * 1024 * 1024
    const replayable = options.replay === 'safe'
    const prefix = options.cwd === undefined || options.cwd === '' ? '' : `cd ${shellQuote(options.cwd)} && `
    // Register under the alias so host switch-off aborts it and a disabled host
    // refuses without dialing; the combined signal forwards caller aborts.
    let operation
    try {
      operation = this.#beginHostOperation(alias, options.signal)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (options.audit !== false) {
        this.audit?.record({
          at: started,
          alias,
          command,
          channel: options.channel ?? 'exec',
          origin: options.origin,
          durationMs: Date.now() - started,
          exitCode: null,
          timedOut: false,
          refused: true,
          ...(typeof options.cwd === 'string' && options.cwd !== '' ? { cwd: options.cwd } : {}),
          ...(typeof options.sessionId === 'string' && options.sessionId !== '' ? { sessionId: options.sessionId } : {}),
          error: message,
        })
      }
      return {
        success: false,
        exitCode: null,
        timedOut: false,
        stdout: '',
        stderr: '',
        truncated: false,
        durationMs: Date.now() - started,
        error: message,
        refused: true,
      }
    }
    const signal = operation.signal
    let outcome
    let attempts = 0
    try {
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        attempts = attempt
        const record = await this.acquire(alias)
        record.idleAt = Date.now()
        record.inFlight += 1
        let producedOutput
        try {
          ({ outcome, producedOutput } = await runRemoteCommand(record.client, `${prefix}${command}`, {
            budget,
            maxBytes,
            signal,
            started,
            // Per-channel agent forwarding; inert when the connection has no agent.
            agentForward: record.agentForward === true,
          }))
        } finally {
          record.inFlight -= 1
          record.idleAt = Date.now()
        }
        // ssh2 marks the record broken before the channel closes and settles
        // the run, so the flag is reliable here.
        const lost = outcome.success !== true
          && outcome.timedOut !== true
          && signal.aborted !== true
          && (record.broken || outcome.transportLost === true)
        if (!lost) break
        record.broken = true
        this.closeRecord(alias, record)
        // Replay a declared read-only command only on the first attempt and
        // before any output.
        if (!(attempt === 1 && replayable && producedOutput !== true)) {
          outcome = { ...outcome, outcome: 'unknown' }
          break
        }
      }
    } finally {
      operation.end()
    }
    // Audit the command as the caller wrote it; cwd travels separately. A
    // replayed run is recorded once, with a note that it may have run twice.
    if (options.audit !== false) {
      this.audit?.record({
        at: started,
        alias,
        command,
        channel: options.channel ?? 'exec',
        origin: options.origin,
        durationMs: Date.now() - started,
        exitCode: outcome?.exitCode ?? null,
        timedOut: outcome?.timedOut === true,
        ...(outcome?.outcome === 'unknown' ? { outcomeUnknown: true } : {}),
        ...(typeof options.cwd === 'string' && options.cwd !== '' ? { cwd: options.cwd } : {}),
        ...(typeof options.sessionId === 'string' && options.sessionId !== '' ? { sessionId: options.sessionId } : {}),
        ...(typeof outcome?.error === 'string' && outcome.error !== '' ? { error: outcome.error } : {}),
        // A replay that actually ran twice is worth a note: the count is what
        // tells a reader the side effect could have happened twice.
        ...(attempts > 1 ? { error: `${outcome?.error ?? 'transport lost'}; replayed once (attempt ${attempts})` } : {}),
      })
    }
    return outcome
  }

  /**
   * Run one command and hand its STDOUT over as a byte stream (e.g. `tar`
   * output larger than any buffer). A nonzero exit resolves with `{exitCode}`;
   * a missing exit status rejects so truncated output cannot look finished.
   * The pooled connection is held until the stream ends or `terminate()`;
   * backpressure pauses the channel for a slow consumer. Stderr is kept as a
   * 16 KiB tail.
   * @param {string} alias - the host alias.
   * @param {{command: string, cwd?: string, signal?: AbortSignal, timeoutMs?: number, audit?: boolean, channel?: string, origin?: string}} options
   * @returns {Promise<{stdout: import('node:stream').Readable, stderrTail: () => string, result: () => Promise<{exitCode: number}>, terminate: () => void}>}
   */
  async execStream (alias, options = {}) {
    const command = typeof options.command === 'string' ? options.command : ''
    if (command === '') throw new Error('execStream needs a command')
    const started = Date.now()
    const prefix = options.cwd === undefined || options.cwd === '' ? '' : `cd ${shellQuote(options.cwd)} && `
    const { channel, release } = await this.openChannel(alias, `${prefix}${command}`, { signal: options.signal })

    /** The last 16 KiB of stderr; older bytes are dropped, which is the point. */
    let stderrText = ''
    const STDERR_TAIL = 16 * 1024
    try {
      channel.stderr?.on?.('data', (chunk) => {
        stderrText = (stderrText + chunk.toString('utf8')).slice(-STDERR_TAIL)
      })
    } catch { /* a channel without a stderr stream keeps an empty tail */ }

    // Timeout behaves like terminate; the caller's signal closes the channel
    // through `openChannel`.
    const budget = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 0
    let timer
    let timedOut = false
    if (budget > 0) {
      timer = setTimeout(() => {
        timedOut = true
        try { channel.close() } catch { /* already gone */ }
      }, budget)
      timer.unref?.()
    }

    let exitCode
    let exitSeen = false
    let settled = false
    let resolveResult
    let rejectResult
    const done = new Promise((resolve, reject) => { resolveResult = resolve; rejectResult = reject })

    const stdout = new Readable({
      read () {
        // The consumer asked for more: let the channel push again.
        try { channel.resume?.() } catch { /* closed */ }
      },
      destroy (error, callback) {
        try { channel.close?.() } catch { /* already gone */ }
        callback(error)
      },
    })
    channel.on?.('data', (chunk) => {
      if (settled === true) return
      let accepted = false
      try { accepted = stdout.push(chunk) } catch { accepted = false }
      if (accepted !== true) {
        try { channel.pause?.() } catch { /* closed */ }
      }
    })
    channel.stderr?.on?.('error', () => { /* the tail is best effort */ })
    channel.on?.('error', (error) => {
      // A channel error before the exit status is a lost connection.
      if (exitSeen !== true) {
        try { stdout.destroy(error instanceof Error ? error : new Error(String(error))) } catch { /* closed */ }
      }
    })
    channel.on?.('exit', (code) => {
      exitSeen = true
      exitCode = typeof code === 'number' ? code : undefined
    })
    const settle = () => {
      if (settled === true) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      // End the stream when the channel ends, even with unread data.
      try { stdout.push(null) } catch { /* already ended */ }
      release()
      if (options.audit !== false) {
        try {
          this.audit?.record({
            at: started,
            alias,
            command,
            channel: options.channel ?? 'exec',
            origin: options.origin,
            durationMs: Date.now() - started,
            exitCode: typeof exitCode === 'number' ? exitCode : null,
            timedOut,
            ...(typeof options.cwd === 'string' && options.cwd !== '' ? { cwd: options.cwd } : {}),
            ...(exitCode === undefined ? { outcomeUnknown: true } : {}),
          })
        } catch { /* the log never fails the command it describes */ }
      }
      if (timedOut === true) {
        rejectResult(new Error(`the remote command was terminated after ${budget} ms`))
        return
      }
      if (typeof exitCode !== 'number') {
        rejectResult(new Error('the connection was lost before the remote command reported an exit status'))
        return
      }
      resolveResult({ exitCode })
    }
    channel.once?.('close', settle) ?? channel.on?.('close', settle)

    let terminated = false
    const terminate = () => {
      if (terminated === true) return
      terminated = true
      try { channel.close() } catch { /* already gone */ }
      // A channel that already closed may never emit `close` again; settle now
      // so `result()` cannot hang.
      settle()
    }
    if (options.signal?.aborted === true) terminate()

    return {
      stdout,
      stderrTail: () => stderrText,
      result: () => done,
      terminate,
    }
  }

  /**
   * Open a long-lived exec channel and hold the pooled connection for it
   * (`holds` keeps the idle sweeper from reaping it). The caller owns the raw
   * channel and must call `release()`; a transport death closes it and fires
   * `onClose`.
   * @param {Function} [options.onClose] - called once when the channel closes for any reason.
   */
  async openChannel (alias, command, options = {}) {
    let lastError
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const record = await this.acquire(alias)
      let released = false
      const release = () => {
        if (released) return
        released = true
        record.holds = Math.max(0, record.holds - 1)
        record.idleAt = Date.now()
      }
      // Track the channel for host switch-off and combine signals.
      let operation
      try {
        operation = this.#beginHostOperation(alias, options.signal)
      } catch (error) {
        release()
        throw error
      }
      // Pin the connection before the channel exists so a sweep cannot close it.
      record.holds += 1
      record.idleAt = Date.now()
      record.inFlight += 1
      let channel
      try {
        channel = await new Promise((resolve, reject) => {
          const callback = (error, opened) => {
            if (error !== undefined && error !== null) reject(error)
            else resolve(opened)
          }
          // A PTY makes the remote end a terminal (echo, line buffering, window
          // size). Both arms use channelExecOptions so agent forwarding stays per
          // channel.
          if (options.pty !== undefined && options.pty !== false) record.client.exec(command, channelExecOptions(record, { pty: options.pty }), callback)
          else record.client.exec(command, channelExecOptions(record), callback)
        })
      } catch (error) {
        record.inFlight -= 1
        const transportLost = isTransportLossError(error)
        if (transportLost) {
          record.broken = true
          this.closeRecord(alias, record)
        }
        release()
        operation.end()
        lastError = error
        // The channel was never created, so retrying cannot duplicate a side
        // effect. Only a transport-loss failure gets the one retry.
        if (transportLost && attempt === 1) continue
        throw error
      }
      record.inFlight -= 1
      record.idleAt = Date.now()
      let closed = false
      const finish = () => {
        if (closed) return
        closed = true
        operation.end()
        release()
        try { options.onClose?.() } catch { /* a throwing consumer must not leak the hold */ }
      }
      if (typeof channel.once === 'function') channel.once('close', finish)
      else if (typeof channel.on === 'function') channel.on('close', finish)
      const onAbort = () => {
        try { channel.close() } catch { /* channel already gone */ }
        finish()
      }
      if (operation.signal.aborted === true) onAbort()
      else operation.signal.addEventListener('abort', onAbort, { once: true })
      return {
        channel,
        record,
        release: () => {
          try { operation.signal.removeEventListener?.('abort', onAbort) } catch { /* already gone */ }
          finish()
        },
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError))
  }
}

/**
 * Channel options for one exec/shell open. Agent forwarding is requested on the
 * channel (ssh2 only honours it there, and only with a connection agent); the
 * read-only SFTP paths never route through here.
 * @param {object} [extra] - caller options (e.g. `{ pty }`).
 */
export function channelExecOptions (record, extra = {}) {
  const options = { ...extra }
  if (record?.agentForward === true) options.agentForward = true
  return options
}

/**
 * Run one command over an established client, collecting bounded output.
 * Resolves (never rejects) with the outcome and whether any output arrived,
 * which decides replayability: a command that produced output has run.
 * @param {any} client - the ssh2 client to run on.
 * @param {string} command - the shell command (already prefixed with `cd`).
 */
function runRemoteCommand (client, command, options) {
  const { budget, maxBytes, signal, started, agentForward } = options
  return new Promise((resolve) => {
    // An already aborted signal must not open a channel: the abort listener
    // below only fires on a future edge.
    if (signal?.aborted === true) {
      resolve({
        outcome: {
          success: false,
          exitCode: null,
          timedOut: false,
          stdout: '',
          stderr: '',
          truncated: false,
          durationMs: Date.now() - started,
          error: 'command aborted by the caller',
        },
        producedOutput: false,
      })
      return
    }
    // `client.exec` can throw synchronously (a dead socket answers "Not
    // connected" that way); convert it into an ordinary outcome so there is one
    // failure shape at this seam.
    const failSync = (error) => resolve({
      outcome: {
        success: false,
        exitCode: null,
        timedOut: false,
        stdout: '',
        stderr: '',
        truncated: false,
        durationMs: Date.now() - started,
        error: error instanceof Error ? (error.message ?? String(error)) : String(error),
        ...(isTransportLossError(error) ? { transportLost: true } : {}),
      },
      producedOutput: false,
    })
    // Always pass an object, never `undefined`: ssh2 only substitutes `{}` when
    // the second argument is a function, and `undefined` reaches
    // `opts.allowHalfOpen` and throws synchronously.
    const wanted = agentForward === true ? { agentForward: true } : {}

    // Retry once without forwarding: `AllowAgentForwarding no` makes sshd reject
    // `auth-agent-req`, and ssh2 reports it as a channel-open error. The command
    // matters more than the extra.
    let forwardingRefused = false
    const open = (openOptions, firstAttempt) => {
      let settledOpen = false
      const settleOpen = (error, stream) => {
        if (settledOpen) return
        settledOpen = true
        if (error !== undefined && error !== null) {
          if (firstAttempt && openOptions.agentForward === true && isAgentForwardingRefusal(error)) {
            forwardingRefused = true
            open({}, false)
            return
          }
          resolve({
            outcome: {
              success: false,
              exitCode: null,
              timedOut: false,
              stdout: '',
              stderr: '',
              truncated: false,
              durationMs: Date.now() - started,
              error: error.message ?? String(error),
              ...(isTransportLossError(error) ? { transportLost: true } : {}),
            },
            producedOutput: false,
          })
          return
        }
        const stdout = { decoder: new StringDecoder('utf8'), text: '', bytes: 0, truncated: false }
        const stderr = { decoder: new StringDecoder('utf8'), text: '', bytes: 0, truncated: false }
        let producedOutput = false
        let timedOut = false
        let settled = false
        // Every settle path releases the abort listener; `close` was once the
        // only one, leaking the closure for the signal's lifetime.
        let detachAbort = () => {}
        const finish = (outcome) => {
          if (settled) return
          settled = true
          detachAbort()
          if (timer !== undefined) clearTimeout(timer)
          resolve({
            outcome: {
              ...outcome,
              stdout: finalizeOutput(stdout),
              stderr: finalizeOutput(stderr),
              truncated: stdout.truncated || stderr.truncated,
              durationMs: Date.now() - started,
              ...(forwardingRefused ? { forwardingRefused: true } : {}),
            },
            producedOutput,
          })
        }
        // `budget === 0` means no deadline; a zero timer would kill a background
        // job on the next tick.
        const timer = budget > 0 ? setTimeout(() => {
          timedOut = true
          try { stream.signal('KILL') } catch { /* channel gone */ }
          try { stream.close() } catch { /* channel gone */ }
          finish({
            success: false,
            exitCode: null,
            timedOut: true,
            error: `command timed out after ${budget} ms`,
          })
        }, budget) : undefined
        const abort = () => {
          try { stream.signal('KILL') } catch { /* channel gone */ }
          try { stream.close() } catch { /* channel gone */ }
          finish({
            success: false,
            exitCode: null,
            timedOut: false,
            error: 'command aborted by the caller',
          })
        }
        signal?.addEventListener('abort', abort, { once: true })
        detachAbort = () => signal?.removeEventListener?.('abort', abort)
        stream.on('data', (chunk) => {
          if (chunk.length > 0) producedOutput = true
          appendCapped(stdout, chunk, maxBytes)
        })
        stream.stderr.on('data', (chunk) => {
          if (chunk.length > 0) producedOutput = true
          appendCapped(stderr, chunk, maxBytes)
        })
        stream.on('close', (code) => {
          finish({
            success: code === 0,
            exitCode: typeof code === 'number' ? code : null,
            timedOut,
            ...(typeof code !== 'number' ? { error: 'connection lost before the command reported an exit status', transportLost: true } : {}),
          })
        })
        stream.on('error', (streamError) => {
          finish({
            success: false,
            exitCode: null,
            timedOut: false,
            error: streamError.message ?? String(streamError),
            ...(isTransportLossError(streamError) ? { transportLost: true } : {}),
          })
        })
      }
      try {
        client.exec(command, openOptions, settleOpen)
      } catch (error) {
        // See `failSync`: a sync throw is not a rejected promise and is not
        // retried.
        settledOpen = true
        failSync(error)
      }
    }
    open(wanted, true)
  })
}

/**
 * Recognise an ssh2 refusal about agent forwarding rather than the channel
 * itself: ssh2 reports both the same way, so only the forwarding-specific
 * message ("Unable to request agent forwarding") should be retried without it.
 * @returns {boolean} true when retrying without forwarding is the right move.
 */
function isAgentForwardingRefusal (error) {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /agent forwarding/u.test(message) && !/connection|socket|session channel|administratively prohibited/u.test(message)
}

/**
 * Append one chunk up to a byte cap, marking truncation once. The persistent
 * StringDecoder keeps multi-byte characters intact across chunks.
 */
function appendCapped (target, chunk, maxBytes) {
  if (target.truncated) return
  const remaining = maxBytes - target.bytes
  if (chunk.length > remaining) {
    target.text += target.decoder.write(chunk.subarray(0, Math.max(0, remaining)))
    // Flush any partial UTF-8 sequence before the marker: the decoder would
    // otherwise silently drop the tail bytes on truncation.
    target.text += target.decoder.end()
    target.text += '…[output truncated]'
    target.truncated = true
    return
  }
  target.bytes += chunk.length
  target.text += target.decoder.write(chunk)
}

/** Flush a stream's decoder tail at settle time; truncated streams keep their marker. */
function finalizeOutput (target) {
  if (!target.truncated) target.text += target.decoder.end()
  return target.text
}

/**
 * The algorithm name of an SSH public key blob (`string algorithm-name` +
 * `string key-data` framing).
 * @param {Buffer} blob - the raw public key blob.
 * @returns {string} the algorithm name, or 'unknown' on odd framing.
 */
function hostKeyTypeOf (blob) {
  if (!Buffer.isBuffer(blob) || blob.length < 8) return 'unknown'
  const length = blob.readUInt32BE(0)
  if (length <= 0 || length > blob.length - 4) return 'unknown'
  return blob.subarray(4, 4 + length).toString('utf8')
}

/** OpenSSH-style SHA256 fingerprint (`SHA256:` + unpadded base64), comparable with `ssh-keygen -lf`. @param {Buffer} blob - the raw public key blob. */
function hostKeyFingerprint (blob) {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/u, '')}`
}

/**
 * Refusal for a host key differing from the recorded one, naming both
 * fingerprints. The structured half carries the comparison for the browser's
 * recovery card; it never carries key material.
 */
function hostKeyMismatchError (alias, resolved, mismatch, cause) {
  const { recorded, presented } = mismatch
  const where = `${resolved.user}@${resolved.host}:${resolved.port}`
  const when = Number.isFinite(recorded.recordedAt) ? ` (recorded ${new Date(recorded.recordedAt).toISOString()})` : ''
  const error = new Error(
    `host ${JSON.stringify(alias)} (${where}): the server presented a different host key than the one recorded on first connect.\n`
    + `recorded: ${recorded.keyType} ${recorded.fingerprint}${when}\n`
    + `presented: ${presented.keyType} ${presented.fingerprint}\n`
    + 'If this host was reinstalled or its key was legitimately rotated, use "forget host key" for this host in the remote-workspace panel and connect again. '
    + 'If you did not expect a key change, treat it as a possible man-in-the-middle and do not proceed.',
    { cause },
  )
  // A refused host key is fatal: retrying would hammer the server uninvited.
  error.fatal = true
  // Same classification as enriched connect failures.
  error.kind = 'hostkey'
  error.code = 'hostKeyMismatch'
  error.mismatch = {
    alias,
    recorded: {
      keyType: recorded.keyType,
      fingerprint: recorded.fingerprint,
      ...(Number.isFinite(recorded.recordedAt) ? { recordedAt: recorded.recordedAt } : {}),
    },
    presented: {
      keyType: presented.keyType,
      fingerprint: presented.fingerprint,
    },
  }
  return error
}

/**
 * Quote one argument for a POSIX shell; implementation lives in `shared.js` so
 * modules that only build command strings need not import the engine.
 */
export { shellQuote }

/**
 * Tag a failure whose remote effect is unknown (e.g. a transport death during
 * write): the staged rename may have landed, so callers must say "check before
 * retrying".
 * @template {unknown} T
 * @param {T} error - the failure to tag.
 */
function markOutcomeUnknown (error) {
  if (error !== null && typeof error === 'object') error.outcome = 'unknown'
  return error
}

/** Resolve the ssh-agent endpoint for agent auth, or undefined when unavailable. */
function resolveAgentPath (configured) {
  if (typeof configured === 'string' && configured !== '') return configured
  const sock = process.env.SSH_AUTH_SOCK
  if (sock !== undefined && sock !== '') return sock
  if (process.platform === 'win32') return 'pageant'
  return undefined
}

/**
 * Ask an agent endpoint whether it actually answers. `resolveAgentPath` is a
 * name resolver (Windows always answers `pageant`), and ssh2 does not validate
 * until auth, where a dead agent's error replaces the real failure. A hung
 * agent times out and is treated as unreachable.
 * @returns {Promise<boolean>} true when the agent answered.
 */
async function agentIsReachable (agentPath) {
  let agent
  try {
    agent = createAgent(agentPath)
  } catch {
    // An unusable endpoint (a path that is not a socket) throws here.
    return false
  }
  if (typeof agent?.getIdentities !== 'function') return false
  return await new Promise((resolve) => {
    let settled = false
    const done = (reachable) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(reachable)
    }
    const timer = setTimeout(() => done(false), 2_000)
    timer.unref?.()
    try {
      agent.getIdentities((error, keys) => done(error === undefined || error === null ? Array.isArray(keys) : false))
    } catch {
      done(false)
    }
  })
}

export { DEFAULTS as ENGINE_DEFAULTS, ftpCodeOf, agentIsReachable, isAgentForwardingRefusal }

// ---------------------------------------------------------------------------
// Command audit: what this plugin actually ran
// ---------------------------------------------------------------------------
//
// The engine that decides a command may run records that it did. This is a
// RECORD, not a sandbox: the plugin cannot confine a remote command running as
// the login user. It is a separate ring from diagnostics so event bursts and
// command bursts cannot flush each other. Redaction happens on export
// (`exportText`, support bundle), not on write; output is not recorded.

/** Entries kept. Enough for a session's worth of work, small enough to export. */
export { AUDIT_CAPACITY, AUDIT_MAX_CAPACITY, AUDIT_MIN_CAPACITY } from './audit-limits.js'

// Re-exported so callers that treat command redaction as part of the audit need
// not know it moved.
export { redactCommand }

/** Longest command retained; the rest is truncated with a marker. */
const MAX_COMMAND_CHARS = 400

/** Longest error string retained. */
const MAX_ERROR_CHARS = 200

/** Longest session id retained. Ids from the Host are slugs, not sentences. */
const MAX_SESSION_CHARS = 64

/** Where an audited command came from; a bounded vocabulary, never free text. */
export const AUDIT_ORIGINS = ['probe', 'tool', 'background', 'shell', 'terminal', 'transfer', 'fs', 'route', 'test', 'other']

/** Normalize an origin, falling back to the channel when one is explicit. */
function normalizeOrigin (value, channel) {
  if (typeof value === 'string' && AUDIT_ORIGINS.includes(value)) return value
  if (channel === 'shell' || channel === 'terminal' || channel === 'background') return channel
  return 'other'
}


/** Cut a string to a bound, marking truncation. */
function bounded (value, limit) {
  const text = String(value ?? '')
  if (text.length <= limit) return text
  return `${text.slice(0, limit - 3)}...`
}

/**
 * One audited command.
 *
 * @typedef {object} AuditEntry
 * @property {number} seq - monotonic id; survives ring eviction.
 * @property {number} at - epoch ms when the run STARTED.
 * @property {string} alias - host alias.
 * @property {string} command - redacted, bounded command line.
 * @property {string} [cwd] - remote working directory, when given.
 * @property {'exec'|'shell'|'terminal'|'background'} channel - how it ran.
 * @property {'probe'|'tool'|'background'|'shell'|'terminal'|'transfer'|'fs'|'route'|'test'|'other'} [origin] - which caller asked for it.
 * @property {number} durationMs - wall clock.
 * @property {number|null} exitCode - the status, or null when unknown.
 * @property {boolean} timedOut - whether the budget expired.
 * @property {boolean} [outcomeUnknown] - the connection died; it may have run.
 * @property {string} [error] - redacted failure text.
 * @property {boolean} [refused] - the mode gate refused it, so nothing ran.
 * @property {string} [sessionId] - the conversation that asked, when known.
 */

/**
 * The bounded audit ring: plain objects, and `record()` never throws because a
 * log that can fail the command it describes is worse than no log.
 */
export class CommandAudit {
  /** @param {number} [capacity] - entries to keep. */
  constructor (capacity = AUDIT_CAPACITY) {
    /** @type {AuditEntry[]} */
    this.entries = []
    this.capacity = Number.isInteger(capacity) && capacity > 0 ? capacity : AUDIT_CAPACITY
    /** Monotonic counter kept outside the array so `seq` keeps increasing after eviction. */
    this.sequence = 0
    /** Identity of this process's writer; `id` is unique across processes with it. */
    this.writerId = randomUUID()
    /**
     * Called after every retained change (record, capacity, restore, clear);
     * callbacks run in try/catch so a broken writer cannot fail a command.
     * The argument is the newly recorded entry, or undefined for other changes.
     * @type {((entry?: AuditEntry) => void) | undefined}
     */
    this.onChange = undefined
  }

  #changed (entry) {
    try {
      this.onChange?.(entry)
    } catch { /* the log never fails the command it describes */ }
  }

  /**
   * Append one command. The command is stored raw (it is the user's own record)
   * and masked only at exports; length bounds still apply.
   */
  record (entry) {
    try {
      this.sequence += 1
      const stored = {
        seq: this.sequence,
        id: `${this.writerId}:${this.sequence}`,
        writerId: this.writerId,
        at: Number.isFinite(entry?.at) ? entry.at : Date.now(),
        alias: String(entry?.alias ?? ''),
        command: bounded(entry?.command, MAX_COMMAND_CHARS),
        channel: entry?.channel === 'shell' || entry?.channel === 'terminal' || entry?.channel === 'background' ? entry.channel : 'exec',
        origin: normalizeOrigin(entry?.origin, entry?.channel),
        durationMs: Number.isFinite(entry?.durationMs) ? Math.max(0, Math.round(entry.durationMs)) : 0,
        exitCode: typeof entry?.exitCode === 'number' ? entry.exitCode : null,
        timedOut: entry?.timedOut === true,
      }
      if (typeof entry?.cwd === 'string' && entry.cwd !== '') stored.cwd = bounded(entry.cwd, 200)
      if (typeof entry?.sessionId === 'string' && entry.sessionId !== '') stored.sessionId = bounded(entry.sessionId, MAX_SESSION_CHARS)
      if (entry?.outcomeUnknown === true) stored.outcomeUnknown = true
      if (entry?.refused === true) stored.refused = true
      if (typeof entry?.error === 'string' && entry.error !== '') stored.error = bounded(entry.error, MAX_ERROR_CHARS)
      this.entries.push(stored)
      if (this.entries.length > this.capacity) this.entries.splice(0, this.entries.length - this.capacity)
      this.#changed(stored)
      return stored
    } catch {
      return undefined
    }
  }

  /**
   * Change how many entries are kept, trimming immediately; the only writer of
   * `capacity` so the retention setting and the ring cannot drift.
   * @returns {number} the capacity actually in force.
   */
  setCapacity (capacity) {
    const next = Number.isInteger(capacity) && capacity >= AUDIT_MIN_CAPACITY && capacity <= AUDIT_MAX_CAPACITY
      ? capacity
      : AUDIT_CAPACITY
    this.capacity = next
    if (this.entries.length > next) this.entries.splice(0, this.entries.length - next)
    this.#changed()
    return next
  }

  /**
   * Seed the ring from persisted rows through the same field bounds as live
   * ones (the file is external input); redaction is not re-applied here.
   * @param {unknown} rows - parsed `entries`, expected to be an array.
   * @returns {number} how many survived validation.
   */
  restore (rows) {
    if (!Array.isArray(rows)) return 0
    const kept = []
    const seen = new Set()
    let ownSequence = 0
    for (const row of rows) {
      if (row === null || typeof row !== 'object') continue
      const seq = Number.isFinite(row.seq) ? Math.max(0, Math.round(row.seq)) : 0
      const writerId = typeof row.writerId === 'string' && row.writerId !== '' ? row.writerId : 'legacy'
      const id = typeof row.id === 'string' && row.id !== '' ? row.id : `${writerId}:${seq}`
      if (seen.has(id)) continue
      seen.add(id)
      const stored = {
        seq,
        id,
        writerId,
        at: Number.isFinite(row.at) ? row.at : Date.now(),
        alias: String(row.alias ?? ''),
        command: bounded(row.command, MAX_COMMAND_CHARS),
        channel: row.channel === 'shell' || row.channel === 'terminal' || row.channel === 'background' ? row.channel : 'exec',
        durationMs: Number.isFinite(row.durationMs) ? Math.max(0, Math.round(row.durationMs)) : 0,
        exitCode: typeof row.exitCode === 'number' ? row.exitCode : null,
        timedOut: row.timedOut === true,
      }
      if (typeof row.cwd === 'string' && row.cwd !== '') stored.cwd = bounded(row.cwd, 200)
      if (typeof row.origin === 'string' && AUDIT_ORIGINS.includes(row.origin)) stored.origin = row.origin
      else if (stored.channel === 'shell' || stored.channel === 'terminal' || stored.channel === 'background') stored.origin = stored.channel
      if (typeof row.sessionId === 'string' && row.sessionId !== '') stored.sessionId = bounded(row.sessionId, MAX_SESSION_CHARS)
      if (row.outcomeUnknown === true) stored.outcomeUnknown = true
      if (row.refused === true) stored.refused = true
      if (typeof row.error === 'string' && row.error !== '') stored.error = bounded(row.error, MAX_ERROR_CHARS)
      kept.push(stored)
      if (writerId === this.writerId) ownSequence = Math.max(ownSequence, seq)
    }
    kept.sort((left, right) => {
      const at = (Number(left.at) || 0) - (Number(right.at) || 0)
      if (at !== 0) return at
      const writer = String(left.writerId).localeCompare(String(right.writerId))
      if (writer !== 0) return writer
      return left.seq - right.seq
    })
    this.entries = kept.slice(-this.capacity)
    // Continue this writer's own sequence; another process's seq values must
    // not make this process reuse or leap over its own ids.
    this.sequence = ownSequence
    return this.entries.length
  }

  /** Retained entries oldest first, as copies. @returns {AuditEntry[]} */
  list (limit) {
    const all = this.entries.map(entry => ({ ...entry }))
    if (typeof limit === 'number' && limit > 0) return all.slice(-limit)
    return all
  }

  /** Rows for one host only, as copies (oldest first). */
  listFor (alias, limit) {
    const rows = this.entries.filter(entry => entry.alias === alias).map(entry => ({ ...entry }))
    if (typeof limit === 'number' && limit > 0) return rows.slice(-limit)
    return rows
  }

  /**
   * Rows one conversation asked for; the session id is the join key because a
   * workspace is a set of sessions and one host can carry several workspaces.
   * @param {string} sessionId - the conversation's id.
   * @param {number} [limit] - newest N.
   * @returns {AuditEntry[]} copies, oldest first.
   */
  listForSession (sessionId, limit) {
    const rows = this.entries.filter(entry => entry.sessionId === sessionId).map(entry => ({ ...entry }))
    if (typeof limit === 'number' && limit > 0) return rows.slice(-limit)
    return rows
  }

  /**
   * Portable text form for the diagnostic report. This is the masking boundary:
   * the ring keeps raw commands, anything leaving the machine is redacted.
   */
  exportText (limit = 50) {
    const entries = this.list(limit)
    if (entries.length === 0) return 'no remote commands recorded'
    const lines = [`commands: ${entries.length} of ${this.entries.length} in the ring`, '']
    for (const entry of entries) {
      const when = new Date(entry.at).toISOString()
      const status = entry.refused === true
        ? 'refused'
        : entry.outcomeUnknown === true
          ? 'outcome unknown'
          : entry.timedOut
            ? 'timed out'
            : `exit ${entry.exitCode === null ? 'null' : entry.exitCode}`
      const where = entry.cwd === undefined ? '' : ` (cwd ${redactCommand(entry.cwd)})`
      lines.push(`#${entry.seq} ${when} ${entry.alias} ${entry.channel} ${entry.origin ?? 'unmarked'} ${status} ${entry.durationMs}ms${where}`)
      lines.push(`  ${redactCommand(entry.command)}`)
      if (entry.error !== undefined) lines.push(`  error: ${redactCommand(entry.error)}`)
    }
    return lines.join('\n')
  }

  /** Drop everything. */
  clear () {
    this.entries.length = 0
    this.#changed()
  }
}
