/**
 * Background reconnect for a dropped SSH connection.
 *
 * ## Why this exists
 *
 * A one-shot retry inside an operation (see `engine.withSftp`) is enough when a
 * link hiccups for a second: the operation that noticed the death opens a new
 * connection and replays. It is not enough for the way a laptop is actually
 * used — closing the lid, moving from Wi-Fi to a hotspot, or re-establishing a
 * VPN leaves the Host holding a dead socket with no user action to trigger the
 * next attempt. The user comes back to a tree that says "connection lost" until
 * they click something, even though the network has been back for ten minutes.
 *
 * ## Why it is a separate module
 *
 * The interesting part is the policy — how long to wait, when to stop, what the
 * UI can honestly say — and policy is what must be testable without an SSH
 * server. Nothing here imports ssh2; time and randomness are injectable so a
 * suite can drive minutes of backoff in microseconds.
 *
 * The watcher's retry ladder is at the bottom of this file. Both ladders answer
 * "how hard do we hammer a host that just refused us" with pure policy and an
 * injectable clock, and the watcher's verdict reads the scheduler's `loop.phase`
 * — so they belong together, readable against each other.
 *
 * ## The stop rules matter more than the delay ladder
 *
 *  - Retry only while something still WANTS the connection: a mounted root, a
 *    held port forward, or a persistent shell. Nothing wants an idle pooled
 *    socket, and a background loop for one would dial a host nobody is looking
 *    at. `isWanted` is re-checked before every attempt, so closing the last
 *    consumer stops the loop instead of leaving it running.
 *  - Never give up while `maxAttempts` is 0 (the default). A laptop shut for an
 *    hour must find a live connection when it wakes; a bounded ladder would
 *    have exhausted itself long before.
 *  - Log sparsely: the diagnostics ring holds 40 entries, and an outage that
 *    lasts an afternoon would otherwise flush everything worth reading.
 *
 * @module @shiqyka/dsh-ssh-workspace/reconnect
 */

import { KINDS } from '../core/diagnostics.js'
import { positive } from '../core/shared.js'

/** Default policy; every entry is overridable through the constructor. */
export const RECONNECT_DEFAULTS = Object.freeze({
  baseDelayMs: 1_000,
  maxDelayMs: 60_000,
  /** 0 means "keep trying while the alias is wanted". */
  maxAttempts: 0,
  /** Fraction of the delay that may be shaved off at random, to spread retries. */
  jitter: 0.2,
})

/** A positive finite number from the options, falling back otherwise. */
export { positive }

/** A non-negative integer from the options, falling back otherwise. */
function nonNegativeInteger (value, fallback) {
  return Number.isInteger(value) && value >= 0 ? value : fallback
}

/** A 0..1 ratio from the options, falling back otherwise. */
function ratio (value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : fallback
}

/**
 * Exponential-backoff driver for one alias at a time, several aliases in total.
 *
 * Every entry is a small state machine the status surfaces can read directly:
 * `waiting` (a timer is armed), `connecting` (an attempt is in flight), and
 * `gave-up` (a bounded ladder ran out, or nothing wanted the host any more).
 * The entry is the only place a client learns "attempt 4, next in 12s", so the
 * panel never has to infer progress from a sequence of events.
 */
export class ReconnectScheduler {
  /**
   * @param {(alias: string) => boolean} [options.isWanted] - whether the alias still needs a connection.
   */
  constructor (options = {}) {
    if (typeof options.attempt !== 'function') {
      throw new Error('ReconnectScheduler requires an attempt(alias) function')
    }
    this.attempt = options.attempt
    this.isWanted = typeof options.isWanted === 'function' ? options.isWanted : () => true
    this.onRestored = typeof options.onRestored === 'function' ? options.onRestored : undefined
    this.diagnostics = options.diagnostics
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
    this.random = typeof options.random === 'function' ? options.random : Math.random
    this.setTimer = typeof options.setTimeout === 'function' ? options.setTimeout : setTimeout
    this.clearTimer = typeof options.clearTimeout === 'function' ? options.clearTimeout : clearTimeout
    const tuning = options.tuning ?? {}
    this.tuning = {
      baseDelayMs: positive(tuning.baseDelayMs, RECONNECT_DEFAULTS.baseDelayMs),
      maxDelayMs: positive(tuning.maxDelayMs, RECONNECT_DEFAULTS.maxDelayMs),
      maxAttempts: nonNegativeInteger(tuning.maxAttempts, RECONNECT_DEFAULTS.maxAttempts),
      jitter: ratio(tuning.jitter, RECONNECT_DEFAULTS.jitter),
    }
    if (this.tuning.maxDelayMs < this.tuning.baseDelayMs) this.tuning.maxDelayMs = this.tuning.baseDelayMs
    /** @type {Map<string, object>} alias → live entry. */
    this.entries = new Map()
    /** @type {Set<AbortController>} in-flight attempts, so dispose can cancel them. */
    this.inflight = new Set()
    this.disposed = false
  }

  /**
   * The delay before attempt `attempt` (1-based).
   *
   * Jitter is applied DOWNWARD only, so the configured ceiling is a real
   * ceiling: a 60s cap that occasionally waits 72s is not a cap.
   *
   * @param {number} attempt - 1-based attempt number.
   * @returns {number} milliseconds to wait.
   */
  delayFor (attempt) {
    const exponent = Math.max(0, attempt - 1)
    const raw = Math.min(this.tuning.maxDelayMs, this.tuning.baseDelayMs * (2 ** exponent))
    return Math.max(1, Math.round(raw * (1 - this.random() * this.tuning.jitter)))
  }

  /**
   * A pooled connection closed without anyone asking.
   *
   * Idempotent: `close` can fire more than once for one socket, and a second
   * schedule would double the timers without making the reconnect faster.
   *
   * @returns {boolean} whether a background loop was started.
   */
  noteLost (alias, reason = 'the SSH connection closed') {
    const target = String(alias)
    if (this.disposed) return false
    if (this.entries.has(target)) return false
    if (!this.#wanted(target)) return false
    const entry = {
      alias: target,
      phase: 'waiting',
      attempts: 0,
      nextAt: 0,
      lastError: '',
      reason: String(reason),
      since: this.now(),
      timer: undefined,
    }
    this.entries.set(target, entry)
    this.diagnostics?.record(KINDS.disconnect, `connection lost; retrying in the background (${reason})`, { alias: target })
    this.#arm(entry)
    return true
  }

  /** Arm the timer for the entry's next attempt. */
  #arm (entry) {
    entry.attempts += 1
    entry.phase = 'waiting'
    entry.stopReason = undefined
    const delay = this.delayFor(entry.attempts)
    entry.nextAt = this.now() + delay
    entry.timer = this.setTimer(() => { this.#fire(entry) }, delay)
    if (typeof entry.timer?.unref === 'function') entry.timer.unref()
  }

  /**
   * Run one attempt, then either clear the entry or re-arm it.
   *
   * The entry is looked up by identity before every state change: a manual
   * retry, a deliberate disconnect, or a fresh schedule replaces the map value,
   * and a stale in-flight attempt must not overwrite the newer state.
   */
  #fire (entry) {
    if (this.entries.get(entry.alias) !== entry) return
    entry.timer = undefined
    entry.phase = 'connecting'
    entry.stopReason = undefined
    entry.nextAt = 0
    const controller = new AbortController()
    entry.controller = controller
    this.inflight.add(controller)
    Promise.resolve()
      .then(() => this.attempt(entry.alias, controller.signal))
      .then(() => {
        if (this.entries.get(entry.alias) !== entry) return
        this.entries.delete(entry.alias)
        if (this.disposed) return
        this.diagnostics?.record(KINDS.reconnect, `reconnected after ${entry.attempts} attempt(s)`, { alias: entry.alias })
        try { this.onRestored?.(entry.alias) } catch { /* a restore hook must not break the retry loop */ }
      }, (error) => {
        if (this.entries.get(entry.alias) !== entry) return
        entry.lastError = error instanceof Error ? error.message : String(error)
        // A non-retryable failure (unknown alias, unreadable key, refused host
        // key) fails identically every time. Waiting cannot fix it, and an
        // attempt per minute forever would only bury the entries worth reading.
        const fatal = error?.fatal === true
        const exhausted = this.tuning.maxAttempts > 0 && entry.attempts >= this.tuning.maxAttempts
        const stillWanted = this.#wanted(entry.alias)
        // First attempts are the ones a reader can act on, then every fifth:
        // an all-afternoon outage must not flush the 40-entry ring.
        if (entry.attempts <= 3 || entry.attempts % 5 === 0 || exhausted || fatal || !stillWanted) {
          this.diagnostics?.record(KINDS.reconnect, `reconnect attempt ${entry.attempts} failed: ${entry.lastError}`, { alias: entry.alias })
        }
        if (fatal || exhausted || !stillWanted) {
          entry.phase = 'gave-up'
          entry.stopReason = fatal ? 'fatal' : exhausted ? 'exhausted' : 'unwanted'
          this.diagnostics?.record(KINDS.degraded, fatal
            ? `background reconnect stopped: ${entry.lastError}`
            : exhausted
              ? `background reconnect stopped after ${entry.attempts} attempt(s): ${entry.lastError}`
              : 'background reconnect stopped: nothing on this host needs the connection any more', { alias: entry.alias })
          return
        }
        this.#arm(entry)
      })
      .finally(() => {
        this.inflight.delete(controller)
        if (entry.controller === controller) entry.controller = undefined
      })
  }

  /**
   * Attempt now, ignoring the backoff, on explicit user request.
   *
   * A manual retry is allowed even when `isWanted` says no: the user naming the
   * host is the strongest possible statement of intent. A failure re-arms the
   * normal loop rather than leaving the panel showing a stuck spinner.
   *
   */
  async retryNow (alias) {
    const target = String(alias)
    if (this.disposed) throw new Error('the reconnect scheduler is disposed')
    const previous = this.entries.get(target)
    if (previous !== undefined) {
      if (previous.timer !== undefined) this.clearTimer(previous.timer)
      this.entries.delete(target)
      // A previous attempt already in flight must stop dialing too; its
      // handlers are identity-guarded so its late result cannot overwrite us.
      try { previous.controller?.abort() } catch { /* already aborted */ }
    }
    const entry = {
      alias: target,
      phase: 'connecting',
      attempts: 1,
      nextAt: 0,
      lastError: '',
      reason: 'manual retry',
      since: this.now(),
      timer: undefined,
      stopReason: undefined,
    }
    const controller = new AbortController()
    entry.controller = controller
    this.entries.set(target, entry)
    this.inflight.add(controller)
    try {
      await this.attempt(target, controller.signal)
      if (!this.disposed) {
        try { this.onRestored?.(target) } catch { /* see #fire */ }
      }
      // Identity-guarded: a cancel or a newer manual retry owns the slot now.
      if (this.entries.get(target) === entry) this.entries.delete(target)
      return { ok: true }
    } catch (error) {
      entry.lastError = error instanceof Error ? error.message : String(error)
      if (!this.disposed && this.entries.get(target) === entry) {
        const wanted = this.#wanted(target)
        entry.phase = wanted ? 'waiting' : 'gave-up'
        entry.stopReason = wanted ? undefined : 'unwanted'
        if (entry.phase === 'waiting') this.#arm(entry)
      }
      // Background loops keep their non-throwing contract, but a manual retry
      // must hand the ORIGINAL error back so the route can forward the
      // structured host-key fields (code/unpinned/mismatch) to the browser.
      return {
        ok: false,
        error: entry.lastError,
        failure: error,
        ...(typeof error?.code === 'string' ? { code: error.code } : {}),
        ...(error?.unpinned !== undefined ? { unpinned: error.unpinned } : {}),
        ...(error?.mismatch !== undefined ? { mismatch: error.mismatch } : {}),
      }
    } finally {
      this.inflight.delete(controller)
      if (entry.controller === controller) entry.controller = undefined
    }
  }

  /**
   * Somebody connected successfully. Clear a `gave-up` row so a later manual
   * or on-demand connection does not leave the panel reporting a dead host.
   *
   */
  noteConnected (alias) {
    const entry = this.entries.get(String(alias))
    if (entry !== undefined && entry.phase === 'gave-up') this.entries.delete(String(alias))
  }

  /**
   * Stop retrying one alias, because the disconnect was deliberate.
   *
   * @returns {boolean} whether an entry was cancelled.
   */
  cancel (alias, reason = 'cancelled') {
    const target = String(alias)
    const entry = this.entries.get(target)
    if (entry === undefined) return false
    if (entry.timer !== undefined) this.clearTimer(entry.timer)
    // Delete from the map BEFORE aborting so the in-flight attempt's handlers
    // (which re-check identity) do not re-arm or overwrite the cancelled slot.
    this.entries.delete(target)
    try { entry.controller?.abort() } catch { /* already aborted */ }
    this.diagnostics?.record(KINDS.disconnect, `background reconnect cancelled (${reason})`, { alias: target })
    return true
  }

  /**
   * The public view of one entry, or undefined when nothing is scheduled.
   *
   */
  stateOf (alias) {
    return this.#publicEntry(this.entries.get(String(alias)))
  }

  /** Every live entry, oldest first. @returns {object[]} public entries. */
  list () {
    return [...this.entries.values()].map(entry => this.#publicEntry(entry))
  }

  /** Stop every loop; the scheduler is unusable afterwards. */
  dispose () {
    this.disposed = true
    for (const entry of this.entries.values()) {
      if (entry.timer !== undefined) this.clearTimer(entry.timer)
      try { entry.controller?.abort() } catch { /* already aborted */ }
    }
    for (const controller of this.inflight) {
      try { controller.abort() } catch { /* already aborted */ }
    }
    this.inflight.clear()
    this.entries.clear()
  }

  /** `isWanted` may touch the filesystem seam; a throw must not look like "no". */
  #wanted (alias) {
    try {
      return this.isWanted(alias) === true
    } catch {
      return false
    }
  }

  /** Strip the timer handle so a caller cannot clear it by accident. */
  #publicEntry (entry) {
    if (entry === undefined) return undefined
    return {
      alias: entry.alias,
      phase: entry.phase,
      attempts: entry.attempts,
      nextAt: entry.nextAt,
      lastError: entry.lastError,
      reason: entry.reason,
      since: entry.since,
      stopReason: entry.stopReason,
    }
  }
}

// ---------------------------------------------------------------------------
// When a failed observation is worth retrying
// ---------------------------------------------------------------------------
//
// This is the watcher's half of the same policy the scheduler above implements
// for connections: a retry ladder that must not give up on a transport accident,
// and must not paper over a real failure either. The watcher's verdict is a
// question about the scheduler's state (`loop.phase`), so the two sit together.
//
// ## The defect the verdict exists for
//
// The remote watcher polled, and a failed poll was reported to the consumer as a
// fatal error — which the seam's contract defines as "I am finished, close me".
// That is right for a permission denial on a healthy connection, and
// catastrophically wrong for a dropped SSH link: the poll fails *because the
// transport is gone*, the watcher stops, and nothing ever starts it again.
//
// The visible symptom is a file tree that silently freezes. Worse, it is the
// shape the host cannot diagnose: `dsh-client-ui-sidebar-files` reacts to a
// watch failure by marking the row and never retrying, and it swallows the
// `watch-unsupported` code outright — so the tree simply stops refreshing with
// no message at all. "My edits stopped showing up" is the report, and by then
// the cause (a Wi-Fi blip an hour ago) is long out of the diagnostics ring.
//
// ## The rule
//
// Retry only when BOTH are true:
//
//  - the connection is not currently up, so the failure is plausibly the
//    transport's; and
//  - something is actively trying to bring it back (a reconnect loop that has
//    not given up).
//
// Everything else is a real failure and must reach the consumer:
//
//  - a healthy connection that fails to stat/read is a logic error — the path
//    was deleted, permissions changed — and retrying would hide it forever;
//  - a dead connection with no loop running (nothing mounted wants it, the loop
//    was cancelled, or it gave up) will never heal on its own, and pretending
//    to watch would be the silent freeze this module exists to remove.

/** Default retry policy for a watcher whose poll hit a dead transport. */
export const WATCH_RECOVERY_DEFAULTS = Object.freeze({
  baseDelayMs: 1_000,
  maxDelayMs: 30_000,
})

/**
 * Decide whether one failed observation is worth retrying.
 *
 * Kept pure and separate from the watcher so the decision can be executed in a
 * test rather than inferred from source text: the interesting cases are the two
 * "no" branches, and a suite that greps for `if (connected)` proves nothing
 * about which way the branch actually got taken.
 *
 */
export function watchFailureVerdict (state) {
  const loop = state?.loop
  // `gave-up` is a terminal phase: the loop is still in the map so the panel can
  // say why it stopped, but nothing is being attempted any more.
  const recovering = loop !== undefined && loop !== null && loop.phase !== 'gave-up'
  if (state?.connected === true) {
    return { retry: false, reason: 'the connection is healthy, so this is not a transport accident' }
  }
  if (!recovering) {
    return { retry: false, reason: 'nothing is trying to bring the connection back' }
  }
  return { retry: true, reason: 'the connection is down and the background reconnect loop is working on it' }
}

/**
 * The delay before retrying observation `failure` (1-based).
 *
 * Exponential with a ceiling, and deliberately WITHOUT jitter: watches of many
 * paths on one host are all woken by the same reconnect, and spreading them
 * would smear one recovery into a burst of listings anyway — they share the
 * connection, so their polls queue regardless.
 *
 * @param {number} failure - 1-based count of consecutive failures.
 * @returns {number} milliseconds to wait.
 */
export function watchRecoveryDelay (failure, tuning = {}) {
  const base = positive(tuning.baseDelayMs, WATCH_RECOVERY_DEFAULTS.baseDelayMs)
  const cap = positive(tuning.maxDelayMs, WATCH_RECOVERY_DEFAULTS.maxDelayMs)
  const ceiling = Math.max(base, cap)
  const exponent = Math.min(Math.max(Math.trunc(failure) - 1, 0), 20)
  return Math.min(base * 2 ** exponent, ceiling)
}
