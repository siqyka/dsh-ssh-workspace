/**
 * SSH engine: one persistent ssh2 connection per host alias, plus the
 * promisified SFTP surface the remote filesystem backend builds on.
 * Host keys are TOFU: the SHA256 fingerprint is stored and a differing key is
 * refused with both fingerprints named. A lazy second SFTP channel keeps
 * streaming reads from queuing stats and listings.
 *
 * @module @shiqyka/dsh-ssh-workspace/engine
 */

import { readFile, stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { requirePeer } from '../core/peers.js'
import { describeChain } from '../hosts/hosts.js'
import { Diagnostics, KINDS, maskText } from '../core/diagnostics.js'
import { HostStore, expandHome } from '../hosts/hosts.js'
import { isDetachedTarget, normalizeRemotePath, parseRemotePath } from '../core/protocol.js'
import { ReconnectScheduler } from './reconnect.js'
import { enrichConnectError } from './connect-errors.js'
import { probedTools } from '../report/capabilities.js'
import { isValidHostKeyType, shellQuote } from '../core/shared.js'
import { CommandAudit } from './command-audit.js'
import { DEFAULTS, tuningOf, ftpCodeOf, isTransportLossError, channelExecOptions, runRemoteCommand, isAgentForwardingRefusal, hostKeyTypeOf, hostKeyFingerprint, hostKeyMismatchError, hostKeyUnpinnedError, markOutcomeUnknown, resolveAgentPath, agentIsReachable } from './engine-helpers.js'
export { CommandAudit, AUDIT_ORIGINS } from './command-audit.js'
export { AUDIT_CAPACITY, AUDIT_MAX_CAPACITY, AUDIT_MIN_CAPACITY } from './audit-limits.js'
export { redactCommand } from '../core/diagnostics.js'
export { DEFAULTS as ENGINE_DEFAULTS, ftpCodeOf, agentIsReachable, isAgentForwardingRefusal, channelExecOptions, isTransportLossError, runRemoteCommand, tuningOf, hostKeyTypeOf, hostKeyFingerprint, hostKeyMismatchError, hostKeyUnpinnedError, markOutcomeUnknown, resolveAgentPath } from './engine-helpers.js'

// `ssh2` is this plugin's own dependency, not a Host peer: a missing tree is a
// dependency problem, not a Host problem (see ROLES in peers.js).
let SshClient
let ssh2LoadError
try {
  SshClient = requirePeer('ssh2', { kind: 'dependency' }).Client
} catch (error) {
  // Recorded by the activation probe; connecting reports the original failure.
  ssh2LoadError = error
}

/** Construct one ssh2 client, or throw the real load failure. */
function createSshClient () {
  if (typeof SshClient !== 'function') {
    throw ssh2LoadError ?? new Error('ssh-workspace: ssh2 is not available')
  }
  return new SshClient()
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
 * The live remote-target engine: owns the host store, the connection pool and
 * one SFTP channel per host, kept open because the filesystem backend issues
 * many small operations per tool call.
 */
export class SshWorkspaceEngine {
  /**
   * @param {object} [options.logger] - a Cordis logger, when available.
   * @param {object} [options.reconnect] - background-reconnect policy overrides, or `false` to disable background retry.
   * @param {number} [options.transferConcurrency] - parallel chunks per single-file transfer, clamped to 1–4 (default 1).
   */
  constructor (options = {}) {
    this.store = options.store ?? new HostStore()
    this.logger = options.logger
    const rawTransferConcurrency = Number(options.transferConcurrency)
    this.tuning = {
      idleTimeoutMs: tuningOf(options.idleTimeoutMs, DEFAULTS.idleTimeoutMs),
      connectTimeoutMs: tuningOf(options.connectTimeoutMs, DEFAULTS.connectTimeoutMs),
      keepaliveIntervalMs: tuningOf(options.keepaliveIntervalMs, DEFAULTS.keepaliveIntervalMs),
      keepaliveCountMax: tuningOf(options.keepaliveCountMax, DEFAULTS.keepaliveCountMax),
      sweepIntervalMs: tuningOf(options.sweepIntervalMs, DEFAULTS.sweepIntervalMs),
      sftpOpenTimeoutMs: tuningOf(options.sftpOpenTimeoutMs, DEFAULTS.sftpOpenTimeoutMs),
      sftpOperationTimeoutMs: tuningOf(options.sftpOperationTimeoutMs, DEFAULTS.sftpOperationTimeoutMs),
      // One is the historical serial path; four is the hard parallel ceiling.
      transferConcurrency: Number.isFinite(rawTransferConcurrency)
        ? Math.min(4, Math.max(1, Math.floor(rawTransferConcurrency)))
        : 1,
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
    /** @type {Map<string, {controller: AbortController, timer: object}>} alias → cancel handle for `acquiring`. */
    this.acquiringControls = new Map()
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
     * Hosts whose key was shown on a first connection but not confirmed:
     * the connection was refused; surfaced in status instead of a silent log.
     * Seeded from the store's persisted `pendingHostKeys` so 「待确认指纹」
     * survives a DSH restart, and written through on every new pending key.
     * @type {Map<string, {keyType: string, fingerprint: string, at: number}>}
     */
    this.unpinnedHostKeys = new Map()
    /**
     * Per-alias generation of the host-key trust state. A capture that started
     * before a trust, forget or host edit must not write its stale fingerprint
     * back as pending when it finishes.
     * @type {Map<string, number>}
     */
    this.hostKeyEpochs = new Map()
    try {
      for (const row of this.store.pendingHostKeys?.() ?? []) {
        this.unpinnedHostKeys.set(row.alias, {
          keyType: row.keyType,
          fingerprint: row.fingerprint,
          at: row.at ?? Date.now(),
        })
      }
    } catch { /* an unreadable pending section starts empty, not fatal */ }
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
    return this.#makeHostKeyVerifier(resolved, overrides.state ?? { mismatch: undefined, unpinned: undefined })
  }

  /** Hosts that were dialed but whose key has not been confirmed yet. */
  unpinnedHostKeyRows () {
    return [...this.unpinnedHostKeys.entries()].map(([alias, value]) => ({ alias, ...value }))
  }

  /**
   * Remember a first-contact fingerprint in memory AND in the store, so the
   * panel shows 「待确认指纹」 immediately and again after a restart. A store
   * write failure must never turn a refusal into a crash: the in-memory row
   * still serves this session.
   */
  #rememberPendingHostKey (alias, presented) {
    const at = Date.now()
    const row = { keyType: presented.keyType, fingerprint: presented.fingerprint, at }
    this.unpinnedHostKeys.set(alias, row)
    try {
      if (typeof this.store.rememberPendingHostKey === 'function') {
        const written = this.store.rememberPendingHostKey(alias, row)
        if (written === undefined) {
          this.diagnostics.record(
            KINDS.degraded,
            `could not persist the pending host key for ${alias}: the store rejected ${row.keyType} ${row.fingerprint}`,
            { alias },
          )
        }
      }
    } catch (error) {
      // Bookkeeping must not fail a connection, but a failed write is still a
      // weakened trust state the status surfaces have to show.
      this.diagnostics.record(
        KINDS.degraded,
        `could not persist the pending host key for ${alias}: ${error instanceof Error ? error.message : String(error)}`,
        { alias },
      )
    }
  }

  /**
   * Drop a pending first-contact fingerprint from memory and the store. Called
   * when the key is confirmed, mismatched, or the host key is forgotten.
   */
  #forgetPendingHostKey (alias) {
    const had = this.unpinnedHostKeys.delete(alias)
    if (!had) return
    try {
      this.store.forgetPendingHostKey?.(alias)
    } catch (error) {
      this.diagnostics.record(
        KINDS.degraded,
        `could not clear the persisted pending host key for ${alias}: ${error instanceof Error ? error.message : String(error)}`,
        { alias },
      )
    }
  }

  /** The current trust-state generation for one alias. */
  #hostKeyEpochOf (alias) {
    return this.hostKeyEpochs.get(alias) ?? 0
  }

  /** Invalidate in-flight fingerprint captures for one alias. */
  #bumpHostKeyEpoch (alias) {
    this.hostKeyEpochs.set(alias, this.#hostKeyEpochOf(alias) + 1)
  }

  /**
   * The pending fingerprint for one alias from memory or the persisted store.
   * Trust only ever confirms a key the server actually presented, so a missing
   * row is a refusal rather than a manual-entry path.
   * @returns {{keyType: string, fingerprint: string} | undefined} the pending key.
   */
  #pendingHostKeyFor (alias) {
    const memory = this.unpinnedHostKeys.get(alias)
    if (memory !== undefined) return { keyType: memory.keyType, fingerprint: memory.fingerprint }
    try {
      const stored = this.store.pendingHostKey?.(alias)
      if (stored !== undefined && stored !== null) return { keyType: stored.keyType, fingerprint: stored.fingerprint }
    } catch (error) {
      this.diagnostics.record(
        KINDS.degraded,
        `could not read the pending host key for ${alias}: ${error instanceof Error ? error.message : String(error)}`,
        { alias },
      )
    }
    return undefined
  }

  /**
   * Pin the host key the user explicitly confirmed in the panel. Only the
   * key type and fingerprint the browser displayed are recorded; nothing is
   * dialed here, and a later connection still compares the presented key with
   * this record (a different key becomes a hostKeyMismatch refusal).
   *
   * @param {string} alias - the host alias the confirmation names.
   * @param {{keyType: string, fingerprint: string}} presented - the key the user saw.
   * @returns {{alias: string, keyType: string, fingerprint: string}} the recorded identity.
   */
  trustHostKey (alias, presented) {
    if (typeof alias !== 'string' || alias.trim() === '') {
      const error = new Error('alias is required')
      error.code = 'HOST_KEY_INVALID'
      throw error
    }
    const name = alias.trim()
    const keyType = presented?.keyType
    const fingerprint = presented?.fingerprint
    if (!isValidHostKeyType(keyType)) {
      const error = new Error(`invalid host key type ${JSON.stringify(keyType)}`)
      error.code = 'HOST_KEY_INVALID'
      throw error
    }
    if (typeof fingerprint !== 'string' || !/^SHA256:[A-Za-z0-9+/]{43}$/u.test(fingerprint)) {
      const error = new Error(`invalid host key fingerprint ${JSON.stringify(fingerprint)}`)
      error.code = 'HOST_KEY_INVALID'
      throw error
    }
    const pending = this.#pendingHostKeyFor(name)
    if (pending === undefined) {
      const error = new Error(
        `host ${JSON.stringify(name)} has no pending host key to confirm; connect to the host first so its fingerprint can be shown`,
      )
      error.code = 'HOST_KEY_NOT_PENDING'
      this.diagnostics.record(KINDS.hostKey, `host key trust refused for ${name}: no pending fingerprint exists`, { alias: name })
      throw error
    }
    if (pending.keyType !== keyType || pending.fingerprint !== fingerprint) {
      const error = new Error(
        `the host key offered for ${JSON.stringify(name)} (${keyType} ${fingerprint}) does not match the pending fingerprint (${pending.keyType} ${pending.fingerprint})`,
      )
      error.code = 'HOST_KEY_PENDING_MISMATCH'
      this.diagnostics.record(
        KINDS.hostKey,
        `host key trust refused for ${name}: the offered key does not match the pending fingerprint`,
        { alias: name },
      )
      throw error
    }
    let host
    let port
    try {
      const resolved = this.store.resolve(name)
      if (typeof resolved?.host === 'string' && resolved.host !== '') host = resolved.host
      if (Number.isInteger(resolved?.port)) port = resolved.port
    } catch (error) {
      // An unresolvable alias still records the key identity; the missing
      // address is booked as a degraded state instead of silently dropped.
      this.diagnostics.record(
        KINDS.degraded,
        `pinned the host key for ${name} without a host/port: the alias could not be resolved (${error instanceof Error ? error.message : String(error)})`,
        { alias: name },
      )
    }
    this.store.rememberHostKey(name, {
      ...(host === undefined ? {} : { host }),
      ...(port === undefined ? {} : { port }),
      keyType,
      fingerprint,
    })
    this.#bumpHostKeyEpoch(name)
    this.unpinnedHostKeys.delete(name)
    if (typeof this.store.forgetPendingHostKey === 'function') {
      try {
        this.store.forgetPendingHostKey(name)
      } catch (error) {
        // `rememberHostKey` also clears pending for real stores; a stub store
        // that cannot clear it must not undo a successful pin.
        this.diagnostics.record(
          KINDS.degraded,
          `pinned the host key for ${name}, but could not clear the pending row: ${error instanceof Error ? error.message : String(error)}`,
          { alias: name },
        )
      }
    }
    this.diagnostics.record(KINDS.hostKey, `host key for ${name} pinned (${keyType} ${fingerprint})`, { alias: name })
    return { alias: name, keyType, fingerprint }
  }

  /**
   * Forget the recorded host key for one alias and drop any pending
   * first-contact fingerprint as well (the store removes both in one write;
   * the in-memory status row is cleared here).
   * @returns {boolean} whether any host-key record was removed.
   */
  forgetHostKey (alias) {
    const name = String(alias)
    this.#bumpHostKeyEpoch(name)
    const removed = this.store.forgetHostKey(name)
    this.unpinnedHostKeys.delete(alias)
    this.diagnostics.record(
      KINDS.hostKey,
      removed
        ? `host key for ${name} forgotten`
        : `host key for ${name} was already absent; nothing to forget`,
      { alias: name },
    )
    return removed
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
    for (const alias of [...this.acquiringControls.keys()]) this.abortAcquire(alias)
    this.autoConnectPending?.clear?.()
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
    const transferSftp = record.transferSftp
    // Clear before ending so the lifecycle listeners see a stale channel and
    // do not re-enter closeRecord for this deliberate teardown.
    record.sftp = undefined
    record.streamSftp = undefined
    record.transferSftp = undefined
    try { sftp?.end?.() } catch { /* channel already gone */ }
    try { streamSftp?.end?.() } catch { /* channel already gone */ }
    try { transferSftp?.end?.() } catch { /* channel already gone */ }
    try { record.client.end() } catch { /* socket already gone */ }
    // Hops are separate connections; closing the target does not close them.
    try { record.jumpChain?.close?.() } catch { /* already gone */ }
  }

  /**
   * Cancel an in-flight pooled dial (or a boot auto-connect entry still queued
   * behind an earlier dial) for one alias, without touching its pool record.
   * Slots are removed BEFORE aborting so the dying attempt's `finally` cannot
   * clear a newer slot and a later acquire dials fresh settings immediately.
   *
   * @param {string} alias - host alias.
   * @returns {boolean} true when an in-flight dial or queued entry was present.
   */
  abortAcquire (alias) {
    const target = String(alias)
    const hadPending = this.acquiring.has(target) || this.autoConnectPending?.has(target) === true
    this.autoConnectPending?.delete(target)
    this.acquiring.delete(target)
    const control = this.acquiringControls.get(target)
    this.acquiringControls.delete(target)
    if (control !== undefined) {
      clearTimeout(control.timer)
      try { control.controller.abort() } catch { /* teardown must not throw on abort */ }
    }
    return hadPending
  }

  /** Drop the pooled connection because its configuration changed; next use reconnects. */
  forget (alias) {
    // A host edit or delete invalidates any fingerprint capture still in flight.
    this.#bumpHostKeyEpoch(String(alias))
    // A dial started under the OLD descriptor must not keep holding the
    // `connecting` badge or make future acquires join its stale socket.
    this.abortAcquire(alias)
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
   * Host-key verifier: explicit first trust, then pin. A key with no record is
   * refused and reported for confirmation (nothing is written automatically);
   * after the user confirms it, only the same fingerprint passes, otherwise the
   * handshake fails with both fingerprints in the error.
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
        // First contact is a decision for the user, not for the verifier.
        // Nothing is written to the store here; the browser shows this
        // fingerprint and pins exactly it through `trustHostKey`.
        state.unpinned = { keyType, fingerprint }
        this.#rememberPendingHostKey(resolved.alias, { keyType, fingerprint })
        this.diagnostics.record(
          KINDS.degraded,
          `host key for ${resolved.alias} is not confirmed yet (${keyType} ${fingerprint}); confirm the fingerprint in the remote-workspace panel before connecting`,
          { alias: resolved.alias },
        )
        return false
      }
      if (recorded.fingerprint === fingerprint) {
        // A key that is now on record no longer needs the warning.
        this.#forgetPendingHostKey(resolved.alias)
        return true
      }
      state.mismatch = { recorded, presented: { keyType, fingerprint } }
      // A recorded key exists and the host now presents another one: any
      // pending first-contact row is stale and must not linger beside it.
      this.#forgetPendingHostKey(resolved.alias)
      return false
    }
  }

  /**
   * Verifier for a probe: a test only answers whether the host is reachable
   * and never pins anything. A key with no record is accepted for this probe
   * alone (trusting a key stays an explicit panel action) and reported through
   * `state.presented` so the caller can offer 「待确认指纹」 for a saved host; a
   * key disagreeing with an existing record is still refused, because that is
   * a changed host key, not a first-contact question. With `refuseUnrecorded`,
   * a probe-mode jump hop refuses its unconfirmed key before any credential is
   * sent and records it in `state.unpinned`.
   * @param {object} resolved - the descriptor being probed.
   * @param {{mismatch?: object, unpinned?: object, presented?: object}} state - receives the presented/refused key details.
   * @param {{refuseUnrecorded?: boolean}} [options] - refuse first contact without pinning.
   * @returns {(key: Buffer) => boolean} the verifier.
   */
  #makeProbeHostKeyVerifier (resolved, state, options = {}) {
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
        if (options.refuseUnrecorded === true) {
          // Probe-mode jump hops authenticate with their own credentials, so a
          // first-contact hop must be refused before those credentials leave
          // this machine.
          state.unpinned = { keyType: hostKeyTypeOf(blob), fingerprint }
          return false
        }
        // Test only: accept without pinning, but hand the fingerprint back so
        // a saved host can show it as pending (see `#rememberProbedHostKey`).
        state.presented = { keyType: hostKeyTypeOf(blob), fingerprint }
        return true
      }
      if (recorded.fingerprint === fingerprint) return true
      state.mismatch = { recorded, presented: { keyType: hostKeyTypeOf(blob), fingerprint } }
      return false
    }
  }

  /**
   * Connect configuration for a handshake-only probe. It carries no password,
   * private key, passphrase, agent or keyboard-interactive answer: a test must
   * never send credentials to a host whose key the user has not confirmed.
   * @param {object} resolved - the descriptor being probed.
   * @returns {object} ssh2 `ConnectConfig` limited to the handshake.
   */
  #probeConfig (resolved) {
    return {
      host: resolved.host,
      port: resolved.port,
      username: resolved.user,
      readyTimeout: this.tuning.connectTimeoutMs,
    }
  }

  /**
   * Dial one ad-hoc descriptor through the SSH handshake and hang up. The
   * editor's "test" checks the fields on screen; nothing is pooled or pinned,
   * no user authentication happens (a test proves reachability and host-key
   * state, not that a password or key is valid), and a changed recorded key
   * still refuses the probe. A jump hop's own credentials are used only after
   * that hop's key is confirmed.
   * @param {object} resolved - a descriptor, shaped as `store.resolve` builds one.
   * @returns {Promise<{durationMs: number}>} how long the handshake took.
   */
  async probeDescriptor (resolved) {
    // A probe dials the host too: a switched-off host must not answer "test".
    this.assertHostEnabled(resolved?.alias)
    const epoch = this.#hostKeyEpochOf(resolved.alias)
    const config = this.#probeConfig(resolved)
    const hostKey = { mismatch: undefined, unpinned: undefined, presented: undefined }
    config.hostVerifier = this.#makeProbeHostKeyVerifier(resolved, hostKey)
    // A saved alias can go through a jump chain: the probe opens it with the
    // never-pin rule for the hops and closes it as soon as the test ends. A hop
    // still authenticates (the target can only be reached through it), but only
    // after its own key is confirmed.
    const chain = await this.#openJumpChain(resolved, undefined, { probe: true })
    if (chain.sock !== undefined) config.sock = chain.sock
    const started = Date.now()
    try {
      const client = await this.#dial(config, resolved, hostKey, undefined, { handshakeOnly: true })
      const durationMs = Date.now() - started
      try { client.destroy() } catch { /* already closed */ }
      if (hostKey.presented !== undefined) {
        this.#rememberProbedHostKey(resolved, epoch, hostKey.presented)
      }
      return { durationMs }
    } finally {
      try { chain.close?.() } catch { /* already closed */ }
    }
  }

  /**
   * After a successful probe of an unrecorded key, remember the presented
   * fingerprint as pending (memory + store) so 「待确认指纹」 appears on a saved
   * host without waiting for a failed connect. A form draft has no stored alias
   * to attach a row to, and a host changed while the probe was in flight must
   * not receive the old address's fingerprint; both cases simply skip the row.
   * @param {object} resolved - the descriptor that was probed.
   * @param {number} epoch - the host-key generation when the probe started.
   * @param {{keyType: string, fingerprint: string}} presented - the key the server showed.
   */
  #rememberProbedHostKey (resolved, epoch, presented) {
    let current
    try {
      current = this.store.resolve(resolved.alias)
    } catch {
      return // draft or removed alias: no stored host to show the row on
    }
    // Compare the probed address with the stored one: a renamed or re-addressed
    // host must not inherit the key just shown for the old address.
    if (current.host !== resolved.host || current.port !== resolved.port) {
      this.diagnostics.record(
        KINDS.hostKey,
        `discarded the probed host key for ${resolved.alias} (${presented.keyType} ${presented.fingerprint}): the host address changed while the test was in flight`,
        { alias: resolved.alias },
      )
      return
    }
    const stale = this.#captureStaleReason(resolved, epoch)
    if (stale !== undefined) {
      this.diagnostics.record(
        KINDS.hostKey,
        `discarded the probed host key for ${resolved.alias} (${presented.keyType} ${presented.fingerprint}): ${stale}`,
        { alias: resolved.alias },
      )
      return
    }
    this.#rememberPendingHostKey(resolved.alias, presented)
  }

  /**
   * Why a fingerprint capture that started before the host state changed must
   * not write its pending row any more. A user who confirmed the key (or
   * deleted/edited/switched off the host) while the dial was in flight must not
   * see the stale fingerprint reappear as unconfirmed.
   * @returns {string | undefined} the reason to discard, or undefined when write is still valid.
   */
  #captureStaleReason (resolved, epoch) {
    const alias = resolved.alias
    if (this.disposed) return 'the engine was disposed while the fingerprint capture was in flight'
    if (this.#hostKeyEpochOf(alias) !== epoch) {
      return 'the host key was trusted, forgotten or the host was edited while the fingerprint capture was in flight'
    }
    if (this.isHostDisabled(alias)) return 'the host was switched off while the fingerprint capture was in flight'
    let known
    try {
      known = this.store.knownHostKey(alias)
    } catch (error) {
      return `the recorded host key could not be read (${error instanceof Error ? error.message : String(error)})`
    }
    if (known !== undefined) return 'the host key was recorded while the fingerprint capture was in flight'
    let current
    try {
      current = this.store.resolve(alias)
    } catch (error) {
      return `the host no longer resolves (${error instanceof Error ? error.message : String(error)})`
    }
    if (current.host !== resolved.host || current.port !== resolved.port) {
      return 'the host address changed while the fingerprint capture was in flight'
    }
    return undefined
  }

  /**
   * Read the host key a server presents, for a host with no confirmed key yet,
   * without authenticating. Used right after a host is saved so the panel can
   * show 「待确认指纹」 immediately instead of waiting for the user to press
   * "Test" or connect.
   *
   * The verifier refuses the key, which aborts the handshake before user
   * authentication — no saved password leaves this machine — and the presented
   * key type/fingerprint is remembered as a pending row (memory + store).
   * A host that already has a recorded key is left untouched.
   *
   * Never throws for an unreachable host: the save already succeeded, and a
   * fingerprint is a convenience, not a condition of saving.
   *
   * @param {object} resolved - a descriptor shaped as `store.resolve` builds one.
   * @returns {Promise<{pending?: {keyType: string, fingerprint: string}, recorded?: true, mismatch?: object, unreachable?: string, discarded?: string}>}
   */
  async captureHostKey (resolved) {
    this.assertHostEnabled(resolved?.alias)
    const epoch = this.#hostKeyEpochOf(resolved.alias)
    let recorded
    try {
      recorded = this.store.knownHostKey(resolved.alias)
    } catch (error) {
      return { unreachable: error instanceof Error ? error.message : String(error) }
    }
    if (recorded !== undefined) {
      // A confirmed key needs no pending row; drop any stale one.
      this.#forgetPendingHostKey(resolved.alias)
      return { recorded: true }
    }
    // No credential is configured on purpose: the verifier refuses the key
    // before user authentication, so this dial cannot send a password even if
    // the local auth setup is incomplete or broken.
    const config = {
      host: resolved.host,
      port: resolved.port,
      username: resolved.user,
      readyTimeout: this.tuning.connectTimeoutMs,
      tryKeyboard: true,
    }
    const hostKey = { mismatch: undefined, unpinned: undefined }
    config.hostVerifier = (key) => {
      const blob = Buffer.isBuffer(key) ? key : Buffer.from(String(key), 'utf8')
      hostKey.unpinned = { keyType: hostKeyTypeOf(blob), fingerprint: hostKeyFingerprint(blob) }
      // Refuse before user authentication: the fingerprint is all we need.
      return false
    }
    let chain
    try {
      // Hops go through the ordinary verifier: an unconfirmed hop records its
      // own pending row and refuses before authenticating to the target.
      chain = await this.#openJumpChain(resolved)
    } catch (error) {
      return { unreachable: error instanceof Error ? error.message : String(error) }
    }
    if (chain.sock !== undefined) config.sock = chain.sock
    try {
      await this.#dial(config, resolved, hostKey)
      return { unreachable: 'the server presented no host key' }
    } catch (error) {
      if (error?.code === 'hostKeyUnpinned' && hostKey.unpinned !== undefined) {
        const stale = this.#captureStaleReason(resolved, epoch)
        if (stale !== undefined) {
          this.diagnostics.record(
            KINDS.degraded,
            `discarded the captured host key for ${resolved.alias} (${hostKey.unpinned.keyType} ${hostKey.unpinned.fingerprint}): ${stale}`,
            { alias: resolved.alias },
          )
          return { discarded: stale }
        }
        this.#rememberPendingHostKey(resolved.alias, hostKey.unpinned)
        return { pending: { keyType: hostKey.unpinned.keyType, fingerprint: hostKey.unpinned.fingerprint } }
      }
      if (error?.code === 'hostKeyMismatch' && error.mismatch !== undefined) {
        return { mismatch: error.mismatch }
      }
      return { unreachable: error instanceof Error ? error.message : String(error) }
    } finally {
      try { chain.close?.() } catch { /* already closed */ }
    }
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
    if (pending !== undefined) return await this.#joinAcquire(pending, options.signal)
    const { controller, timer, forwardAbort } = this.#acquireController(alias, options.signal)
    const task = this.#connect(alias, controller.signal)
    this.acquiring.set(alias, task)
    this.acquiringControls.set(alias, { controller, timer })
    try {
      return await task
    } catch (error) {
      this.#acquireFailed(alias, error, options.background === true)
      throw error
    } finally {
      clearTimeout(timer)
      options.signal?.removeEventListener?.('abort', forwardAbort)
      if (this.acquiring.get(alias) === task) this.acquiring.delete(alias)
      if (this.acquiringControls.get(alias)?.controller === controller) this.acquiringControls.delete(alias)
    }
  }

  /** Await an existing in-flight acquire while still honouring this caller's abort signal. */
  async #joinAcquire (pending, signal) {
    if (signal === undefined || typeof signal.addEventListener !== 'function') return await pending
    return await new Promise((resolve, reject) => {
      const onAbort = () => {
        signal.removeEventListener('abort', onAbort)
        reject(signal.reason ?? Object.assign(new Error('connection attempt aborted'), { name: 'AbortError' }))
      }
      if (signal.aborted === true) { onAbort(); return }
      signal.addEventListener('abort', onAbort, { once: true })
      pending.then(
        (value) => { signal.removeEventListener('abort', onAbort); resolve(value) },
        (error) => { signal.removeEventListener('abort', onAbort); reject(error) },
      )
    })
  }

  /** Build the engine-owned controller and overall deadline for one fresh acquire task. */
  #acquireController (alias, externalSignal) {
    const controller = new AbortController()
    const forwardAbort = () => { controller.abort(externalSignal?.reason) }
    if (externalSignal !== undefined) {
      if (externalSignal.aborted === true) forwardAbort()
      else externalSignal.addEventListener?.('abort', forwardAbort, { once: true })
    }
    // Bounds multi-hop chains whose per-hop timeouts alone could add up (and
    // callers that pass no signal/deadline of their own at all).
    const budgetMs = Math.max(this.tuning.connectTimeoutMs * 4, 60_000)
    const timer = setTimeout(() => {
      const timeout = new Error(`connection attempt to ${JSON.stringify(alias)} timed out after ${budgetMs} ms`)
      timeout.code = 'ETIMEDOUT'
      controller.abort(timeout)
    }, budgetMs)
    if (typeof timer.unref === 'function') timer.unref()
    return { controller, timer, forwardAbort }
  }

  /** Record a real acquire failure (never a deliberate abort) and arm background recovery. */
  #acquireFailed (alias, error, background) {
    // Deliberate cancellation is not a failure and must not paint the card red.
    if (error?.name === 'AbortError') return
    this.failures.set(alias, error instanceof Error ? error.message : String(error))
    if (background) return
    const kind = typeof error?.kind === 'string' ? error.kind : 'unknown'
    const headline = String(error instanceof Error ? error.message : error).split('\n')[0]
    this.diagnostics.record(KINDS.connectFailed, `connect failed (${kind}): ${headline}`, { alias })
    // Hand a failed foreground acquire to the background loop so recovery
    // does not depend on the next user action; never retry fatal failures.
    if (this.reconnector !== undefined && error?.fatal !== true) {
      this.reconnector.noteLost(alias, error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * Dial one ssh2 connection with the engine's handshake rules (shared by real
   * connects and probes so "test" exercises the same handshake rules). With
   * `handshakeOnly`, the connection resolves the moment the SSH handshake and
   * host-key verification finish and is destroyed before ssh2 can even request
   * the `ssh-userauth` service, so no authentication attempt leaves the machine.
   * @param {object} config - a complete ssh2 `ConnectConfig`, verifier included.
   * @param {object} resolved - the descriptor, for error messages.
   * @param {{mismatch?: object}} hostKey - the slot the verifier writes a refusal into.
   * @param {AbortSignal} [signal] - the caller's cancellation.
   * @param {{handshakeOnly?: boolean}} [options] - stop after the handshake.
   * @returns {Promise<object>} the ready client, or a rejection.
   */
  #dial (config, resolved, hostKey, signal, options = {}) {
    return new Promise((resolve, reject) => {
      const candidate = createSshClient()
      let settled = false
      const handshakeOnly = options.handshakeOnly === true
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
        if (hostKey.unpinned !== undefined) {
          reject(hostKeyUnpinnedError(resolved.alias, resolved, hostKey.unpinned, error))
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
        // Preserve an explicit abort reason (e.g. overall budget timeout with
        // code ETIMEDOUT); a plain abort() carries the default AbortError.
        if (signal?.reason instanceof Error) {
          fail(signal.reason)
          return
        }
        const aborted = new Error(`connection attempt to ${JSON.stringify(resolved.alias)} was aborted`)
        aborted.name = 'AbortError'
        fail(aborted)
      }
      if (signal?.aborted === true) {
        onAbort()
        return
      }
      signal?.addEventListener?.('abort', onAbort, { once: true })
      if (handshakeOnly) {
        candidate.once('handshake', () => {
          if (settled) return
          settled = true
          detachAbort()
          // Destroy synchronously inside this event: ssh2 calls
          // `proto.service('ssh-userauth')` right after emitting it, and a
          // still-open socket would let that request go out.
          try { candidate.destroy() } catch { /* already closed */ }
          resolve(candidate)
        })
      }
      candidate.once('ready', () => {
        if (settled) return
        settled = true
        detachAbort()
        resolve(candidate)
      })
      if (!handshakeOnly) {
        candidate.on('keyboard-interactive', (name, instructions, lang, prompts, finish) => {
          // Answer a keyboard-interactive password challenge only when it matches.
          if (config.password !== undefined && prompts.length > 0 && prompts.every(prompt => /password/iu.test(prompt.prompt))) {
            finish(prompts.map(() => config.password))
            return
          }
          fail(new Error(`authentication failed (keyboard-interactive): ${prompts.map(prompt => prompt.prompt.trim()).join(', ') || 'unsupported challenge'}`))
        })
      }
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
    let client
    try {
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
      const hostKey = { mismatch: undefined, unpinned: undefined }
      config.hostVerifier = this.#makeHostKeyVerifier(resolved, hostKey)
      client = await this.#dial(config, resolved, hostKey, signal)
    } catch (error) {
      // The target never entered the pool to own `chain` (closeRecord only runs
      // on pooled records): close the bastion sessions opened for this attempt,
      // or a failed target dial leaks live hop connections indefinitely.
      try { chain.close() } catch { /* already closed */ }
      throw error
    }

    /** @type {object} */
    // `holds` counts long-lived consumers (port forwards) so the sweeper keeps
    // the connection; `generation` lets a reconnect be reported as a new
    // generation, not continuity of remote processes. See `generationOf`.
    this.generations.set(alias, (this.generations.get(alias) ?? 0) + 1)
    // Mirror the host's forwarding wish for per-channel opens; SFTP stays
    // without it.
    const record = { alias, client, sftp: undefined, streamSftp: undefined, transferSftp: undefined, idleAt: Date.now(), inFlight: 0, holds: 0, broken: false, jumpChain: chain, generation: this.generations.get(alias), createdAt: Date.now(), agentForward: resolved.agentForward === true,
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
  async #openJumpChain (resolved, signal, options = {}) {
    signal?.throwIfAborted?.()
    const probe = options?.probe === true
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
      plan.push(this.#resolveJumpHop(hop, chain))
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
        signal?.throwIfAborted?.()
        if (sock !== undefined) hopConfig.sock = sock
        const hopKeyState = { mismatch: undefined, unpinned: undefined }
        hopConfig.hostVerifier = probe
          ? this.#makeProbeHostKeyVerifier({ ...hop }, hopKeyState, { refuseUnrecorded: true })
          : this.#makeHostKeyVerifier({ ...hop }, hopKeyState)
        const hopClient = await this.#dialJumpHop(hop, hopConfig, hopKeyState, signal, probe)
        opened.push({ client: hopClient, alias: hop.alias, host: hop.host, port: hop.port, user: hop.user })
        if (!probe) {
          this.diagnostics.record(
            KINDS.connect,
            `jump hop ${hop.alias} connected (${hop.user}@${hop.host}:${hop.port})`,
            { alias: resolved.alias },
          )
        }
        // Open the tunnel toward the next hop's resolved address, or the target's
        // after the last hop.
        const next = index + 1 < plan.length
          ? { host: plan[index + 1].host, port: plan[index + 1].port }
          // The LAST hop resolves the target's name, as the bastion sees it.
          : { host: resolved.host, port: resolved.port }
        sock = await this.#openJumpTunnel(hopClient, hop, next, signal)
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
   * Handshake one bastion client. Besides ssh2's `readyTimeout`, honours the
   * caller's `signal` and a premature socket close so a dead hop cannot leave
   * `#openJumpChain` (and therefore `engine.acquiring`) pending.
   */
  async #dialJumpHop (hop, hopConfig, hopKeyState, signal, probe) {
    return new Promise((resolve, reject) => {
      const candidate = createSshClient()
      let settled = false
      const onAbort = () => {
        const error = new Error(`jump hop ${JSON.stringify(hop.alias)} connection aborted`)
        error.name = 'AbortError'
        fail(error)
      }
      const cleanup = () => {
        signal?.removeEventListener?.('abort', onAbort)
      }
      const fail = (error) => {
        if (settled) return
        settled = true
        cleanup()
        try { candidate.destroy() } catch { /* already closed */ }
        if (hopKeyState.error !== undefined) {
          reject(hopKeyState.error)
          return
        }
        if (hopKeyState.unpinned !== undefined) {
          if (probe) {
            // The hop's key was refused before any credential left this
            // machine; remember the fingerprint it showed so the panel
            // offers 「待确认指纹」 for the hop after a failed test.
            this.#rememberPendingHostKey(hop.alias, hopKeyState.unpinned)
          }
          reject(hostKeyUnpinnedError(hop.alias, hop, hopKeyState.unpinned, error))
          return
        }
        if (hopKeyState.mismatch !== undefined) {
          reject(hostKeyMismatchError(hop.alias, hop, hopKeyState.mismatch, error))
          return
        }
        reject(error instanceof Error ? error : new Error(String(error)))
      }
      if (signal?.aborted === true) {
        onAbort()
        return
      }
      signal?.addEventListener?.('abort', onAbort, { once: true })
      candidate.once('ready', () => {
        if (settled) return
        settled = true
        cleanup()
        resolve(candidate)
      })
      candidate.once('close', () => {
        if (!settled) fail(new Error(`jump hop ${JSON.stringify(hop.alias)} closed before handshake completed`))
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
  }

  /**
   * Open one `direct-tcpip` tunnel with a deadline, abort handling and hop-drop
   * detection. ssh2 gives `forwardOut` no timeout of its own: a bastion that
   * stalls on the channel-open request (or drops without answering it) used to
   * hang the whole `acquire` forever, pinning the host in "connecting".
   */
  async #openJumpTunnel (hopClient, hop, next, signal) {
    const timeoutMs = this.tuning.connectTimeoutMs
    return new Promise((resolve, reject) => {
      let settled = false
      const label = `jump hop ${JSON.stringify(hop.alias)} could not open a channel to ${next.host}:${next.port}`
      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener?.('abort', onAbort)
        hopClient.removeListener('close', onClose)
        hopClient.removeListener('error', onError)
      }
      const fail = (detail, code) => {
        if (settled) return
        settled = true
        cleanup()
        const error = new Error(`${label}: ${detail}`)
        if (code !== undefined) {
          error.code = code
          if (code === 'ABORT_ERR') error.name = 'AbortError'
        }
        reject(error)
      }
      const onAbort = () => {
        const reason = signal?.reason
        if (reason instanceof Error && reason.name !== 'AbortError') {
          if (settled) return
          settled = true
          cleanup()
          reject(reason)
          return
        }
        fail('aborted', 'ABORT_ERR')
      }
      const onClose = () => fail('the hop connection closed before the tunnel opened')
      const onError = () => { /* the close event or callback reports the failure */ }
      const timer = setTimeout(() => {
        fail(`timed out after ${timeoutMs} ms waiting for the bastion's channel-open answer`)
      }, timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
      if (signal?.aborted === true) {
        onAbort()
        return
      }
      signal?.addEventListener?.('abort', onAbort, { once: true })
      hopClient.once('close', onClose)
      hopClient.once('error', onError)
      try {
        hopClient.forwardOut('127.0.0.1', 0, next.host, next.port, (error, stream) => {
          if (settled) {
            // Late answer after timeout/abort: never hand out a stream nobody owns.
            try { stream?.destroy?.() } catch { /* already gone */ }
            return
          }
          if (error !== undefined && error !== null) {
            fail(error.message ?? String(error))
          } else {
            settled = true
            cleanup()
            resolve(stream)
          }
        })
      } catch (error) {
        fail(error?.message ?? String(error))
      }
    })
  }

  /**
   * Resolve one parsed hop to the descriptor `#openJumpChain` will dial.
   *
   * Registered hosts keep their stored auth and host key. A custom hop absent
   * from the store and `~/.ssh/config` has no credentials to inherit, so it is
   * dialed with SSH Agent auth only using the explicit `user` (`user@host`, port
   * defaulting to 22): a missing user is refused rather than guessed.
   */
  #resolveJumpHop (hop, chain) {
    let hopResolved
    try {
      hopResolved = this.store.resolve(hop.host)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!/^unknown SSH host /u.test(message)) {
        throw new Error(`ProxyJump hop ${JSON.stringify(hop.host)} (${describeChain(chain)}): ${message}`)
      }
      const token = `${hop.user === undefined ? '' : `${hop.user}@`}${hop.host}${hop.port === undefined ? '' : `:${hop.port}`}`
      if (hop.user === undefined) {
        throw new Error(`ProxyJump hop ${JSON.stringify(token)} (${describeChain(chain)}) is not registered in the host store or ~/.ssh/config; custom hops need an explicit user (user@host or user@host:port) and use SSH Agent auth only (create a host entry for password or key auth)`)
      }
      const port = hop.port ?? 22
      return {
        alias: `${hop.host}:${port}`,
        host: hop.host,
        port,
        user: hop.user,
        auth: { kind: 'agent' },
        source: 'jump-custom',
      }
    }
    return {
      ...hopResolved,
      // `user@` / `:port` in the chain override the resolved entry.
      ...(hop.user === undefined ? {} : { user: hop.user }),
      ...(hop.port === undefined ? {} : { port: hop.port }),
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
   * @param {'control'|'transfer'} [options.lane] - which SFTP session to use:
   *   the shared control session (default) or the lazily opened transfer
   *   session reserved for large byte streams.
   */
  async withSftp (alias, operation, options = {}) {
    const replayable = options.kind !== 'write'
    if (options.lane !== undefined && options.lane !== 'control' && options.lane !== 'transfer') {
      throw new Error(`unknown SFTP lane ${JSON.stringify(options.lane)}; expected "control" or "transfer"`)
    }
    const lane = options.lane === 'transfer' ? 'transfer' : 'control'
    let lastError
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const record = await this.acquire(alias)
      record.idleAt = Date.now()
      record.inFlight += 1
      try {
        const sftp = lane === 'transfer' ? await this.transferChannel(record) : record.sftp
        return await operation(sftp, record)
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
   * The record's dedicated transfer-lane SFTP session, opened lazily.
   *
   * Unlike `streamChannel`, a failing open never degrades to the control
   * session: a byte transfer must not quietly share the browse/control
   * session, so the failure is reported and thrown. The session is reused by
   * later transfers on the same connection; an error or unexpected close
   * invalidates the whole record (and with it both lanes), so a write whose
   * reply was lost keeps the "outcome unknown" classification.
   */
  async transferChannel (record) {
    if (record.transferSftp !== undefined) return record.transferSftp
    // Single-flight: concurrent transfers open and share exactly one channel.
    let opening = record.transferOpening
    if (opening === undefined) {
      opening = openSftpChannel(record.client, this.tuning.sftpOpenTimeoutMs)
      record.transferOpening = opening
    }
    let channel
    try {
      channel = await opening
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      this.diagnostics.record(KINDS.degraded, `transfer channel unavailable: ${reason}`, { alias: record.alias })
      const wrapped = new Error(`host ${JSON.stringify(record.alias)}: could not open the transfer SFTP channel: ${reason}`)
      if (typeof error?.code === 'string') wrapped.code = error.code
      throw wrapped
    } finally {
      if (record.transferOpening === opening) record.transferOpening = undefined
    }
    // The record may have been closed or marked broken while the open was in
    // flight; never hand out a channel belonging to a dead connection.
    if (record.broken || this.pool.get(record.alias) !== record) {
      try { channel.end?.() } catch { /* channel already gone */ }
      throw new Error(`host ${JSON.stringify(record.alias)}: the connection closed while the transfer SFTP channel was opening`)
    }
    channel.dshSshWorkspaceOperationTimeoutMs = this.tuning.sftpOperationTimeoutMs
    const drop = () => {
      if (record.transferSftp !== channel) return
      record.transferSftp = undefined
      record.broken = true
      this.closeRecord(record.alias, record)
    }
    channel.on?.('error', (error) => {
      if (record.transferSftp !== channel) return
      const message = error instanceof Error ? error.message : String(error)
      this.diagnostics.record(KINDS.degraded, `SFTP transfer channel error: ${message}`, { alias: record.alias })
      drop()
    })
    channel.on?.('end', drop)
    channel.on?.('close', () => {
      if (record.transferSftp !== channel) return
      this.diagnostics.record(KINDS.degraded, 'SFTP transfer channel closed unexpectedly', { alias: record.alias })
      drop()
    })
    record.transferSftp = channel
    return channel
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
 * Quote one argument for a POSIX shell; implementation lives in `shared.js` so
 * modules that only build command strings need not import the engine.
 */
export { shellQuote }
