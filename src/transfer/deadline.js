/**
 * The two deadlines one transfer answers to, and the step runner that enforces
 * them.
 *
 * A dead SSH link does not fail the SFTP promises parked on it: the socket is
 * gone, the pooled connection may already have been re-established, and the
 * awaited read/write simply never settles. A per-operation timeout is therefore
 * the only thing that turns "the link died" into an error a caller can act on.
 *
 * Two bounds are needed, and neither replaces the other:
 *
 *  - the STALL window bounds one awaited transfer step. A step that settles
 *    (success or status error alike) proves the link is alive, and the next
 *    step gets a fresh window, so a slow-but-moving transfer is never cut off
 *    (a step that internally issues several SFTP requests is bounded as a
 *    whole, which the 30s default leaves ample room for);
 *  - the TOTAL ceiling bounds one file whatever its progress, so a link that
 *    trickles a few bytes forever still ends.
 *
 * The runner is used by the transfer paths (`transfer.js`) and by the browser
 * routes that stream a request body into SFTP or an SFTP handle into a
 * response (`routes/transfer-bytes.js`) — one implementation, so the two
 * cannot disagree about what a timeout means.
 *
 * @module @shiqyka/dsh-ssh-workspace/transfer/deadline
 */

/**
 * The default stall window: a transfer with no SFTP response at all for this
 * long is declared stalled and fails.
 *
 * 30s is about ten times a healthy 256 KB chunk round trip even on a slow
 * link, so a live-but-slow transfer never trips it, while a dead one is cut
 * off almost immediately. Callers can tune it for very fat or very thin pipes.
 *
 * @type {number}
 */
export const DEFAULT_STALL_TIMEOUT_MS = 30 * 1000

/**
 * The default total ceiling for ONE file, whatever its progress.
 *
 * 10 minutes covers ~60 GB at 100 MB/s and ~600 MB at 1 MB/s, while still
 * ending a wedged transfer inside one working session. A tree transfer budgets
 * it per file, not for the whole walk.
 *
 * @type {number}
 */
export const DEFAULT_TRANSFER_TIMEOUT_MS = 10 * 60 * 1000

/**
 * How long a cleanup step may take once a transfer has already failed.
 *
 * Closing a handle or removing a staging file on the dead link that caused the
 * failure must not hang the cleanup itself, so it gets a short fixed bound
 * rather than the transfer's own deadlines.
 */
const CLEANUP_BOUND_MS = 5 * 1000

/**
 * Parse one deadline option: absent means the default, and junk is refused
 * loudly.
 *
 * A silently-ignored `timeoutMs: 'abc'` would re-create exactly the infinite
 * wait the caller was trying to bound, so a value that cannot be a positive
 * number of milliseconds is an error, not a fallback.
 *
 * @param {unknown} value - the caller-supplied value.
 * @param {number} fallback - the default when the value is absent.
 * @param {string} label - the option name, for the error message.
 * @returns {number} a positive millisecond value.
 * @throws {Error} when the value is present but not a positive number.
 */
function positiveMsOf (value, fallback, label) {
  if (value === undefined || value === null || value === '') return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive number of milliseconds, got ${JSON.stringify(value)}`)
  }
  return parsed
}

/**
 * The validated deadline pair for one transfer request.
 *
 * @param {{stallTimeoutMs?: unknown, timeoutMs?: unknown}} [options] - the caller's raw values.
 * @returns {{stallTimeoutMs: number, timeoutMs: number}} the pair to hand to {@link transferDeadline}.
 * @throws {Error} when a value is present but not a positive number.
 */
export function transferTimeoutsOf (options = {}) {
  return {
    stallTimeoutMs: positiveMsOf(options?.stallTimeoutMs, DEFAULT_STALL_TIMEOUT_MS, 'stallTimeoutMs'),
    timeoutMs: positiveMsOf(options?.timeoutMs, DEFAULT_TRANSFER_TIMEOUT_MS, 'timeoutMs'),
  }
}

/** A short human duration: whole seconds, never "0s". */
function secondsOf (ms) {
  return `${Math.max(1, Math.round(ms / 1000))}s`
}

/**
 * One transfer's deadlines, as a step runner.
 *
 * `step` races ONE awaited operation against both deadlines. The stall window
 * restarts for every step (a settled operation is progress, whatever its
 * answer), while the total ceiling is measured from this deadline's creation.
 * `copied` is a plain property the transfer loop keeps current, so a failure
 * reports the honest byte count. `bounded` is the cleanup twin: it resolves
 * (never rejects) after a short fixed bound, so closing a handle or unlinking a
 * staging file on the dead link that caused the failure cannot hang.
 *
 * The timers are deliberately NOT unref'd: while a transfer is in flight it IS
 * the process's pending work, and an unref'd deadline would let a bare script
 * exit before the watchdog ever fired (measured: exactly that).
 *
 * @param {string} alias - host alias, for the error message.
 * @param {string} displayPath - the remote path, for the error message.
 * @param {{stallTimeoutMs: number, timeoutMs: number}} timeouts - the validated pair.
 * @returns {{copied: number, step: (run: () => Promise<unknown>) => Promise<unknown>, bounded: (run: () => Promise<unknown>) => Promise<unknown>}}
 */
export function transferDeadline (alias, displayPath, timeouts) {
  const { stallTimeoutMs, timeoutMs } = timeouts
  const startedAt = Date.now()
  const where = `${JSON.stringify(alias)} ${displayPath}`
  const state = { copied: 0 }
  // Tagged so a caller that treats every failure as "the file is absent"
  // (the conflict probe does) can tell a dead link from an ordinary refusal.
  const deadlineError = (message) => Object.assign(new Error(message), { transferDeadline: true })
  const stalledError = () => deadlineError(
    `transfer stalled: no progress for ${secondsOf(stallTimeoutMs)} on ${where} (copied ${state.copied} bytes)`,
  )
  const totalError = () => deadlineError(
    `transfer timed out: exceeded the ${secondsOf(timeoutMs)} ceiling on ${where} (copied ${state.copied} bytes)`,
  )
  return {
    get copied () { return state.copied },
    set copied (value) { if (Number.isFinite(value) && value >= 0) state.copied = value },
    async step (run) {
      const totalLeft = startedAt + timeoutMs - Date.now()
      if (totalLeft <= 0) throw totalError()
      const totalWins = totalLeft <= stallTimeoutMs
      const budget = totalWins ? totalLeft : stallTimeoutMs
      let timer
      try {
        return await new Promise((resolve, reject) => {
          timer = setTimeout(() => { reject(totalWins ? totalError() : stalledError()) }, budget)
          // `run` starts on a microtask so a synchronous throw becomes a
          // rejection instead of escaping the executor.
          Promise.resolve().then(run).then(resolve, reject)
        })
      } finally {
        clearTimeout(timer)
      }
    },
    async bounded (run) {
      let timer
      const runPromise = Promise.resolve().then(run)
      // The late-rejection silencer: when the bound wins the race (the normal
      // dead-link case), the run's own rejection still lands later, and an
      // unhandled rejection would kill the process. A side branch marks it
      // handled without changing what the race awaits.
      runPromise.catch(() => {})
      try {
        return await Promise.race([
          runPromise,
          new Promise((resolve) => { timer = setTimeout(resolve, Math.min(CLEANUP_BOUND_MS, stallTimeoutMs)) }),
        ])
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
