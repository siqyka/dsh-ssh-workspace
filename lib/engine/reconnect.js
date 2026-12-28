import { KINDS } from "../core/diagnostics.js";
import { positive } from "../core/shared.js";
const RECONNECT_DEFAULTS = Object.freeze({
  baseDelayMs: 1e3,
  maxDelayMs: 6e4,
  /** 0 means "keep trying while the alias is wanted". */
  maxAttempts: 0,
  /** Fraction of the delay that may be shaved off at random, to spread retries. */
  jitter: 0.2
});
function nonNegativeInteger(value, fallback) {
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}
function ratio(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : fallback;
}
class ReconnectScheduler {
  /**
   * @param {(alias: string) => boolean} [options.isWanted] - whether the alias still needs a connection.
   */
  constructor(options = {}) {
    if (typeof options.attempt !== "function") {
      throw new Error("ReconnectScheduler requires an attempt(alias) function");
    }
    this.attempt = options.attempt;
    this.isWanted = typeof options.isWanted === "function" ? options.isWanted : () => true;
    this.onRestored = typeof options.onRestored === "function" ? options.onRestored : void 0;
    this.diagnostics = options.diagnostics;
    this.now = typeof options.now === "function" ? options.now : () => Date.now();
    this.random = typeof options.random === "function" ? options.random : Math.random;
    this.setTimer = typeof options.setTimeout === "function" ? options.setTimeout : setTimeout;
    this.clearTimer = typeof options.clearTimeout === "function" ? options.clearTimeout : clearTimeout;
    const tuning = options.tuning ?? {};
    this.tuning = {
      baseDelayMs: positive(tuning.baseDelayMs, RECONNECT_DEFAULTS.baseDelayMs),
      maxDelayMs: positive(tuning.maxDelayMs, RECONNECT_DEFAULTS.maxDelayMs),
      maxAttempts: nonNegativeInteger(tuning.maxAttempts, RECONNECT_DEFAULTS.maxAttempts),
      jitter: ratio(tuning.jitter, RECONNECT_DEFAULTS.jitter)
    };
    if (this.tuning.maxDelayMs < this.tuning.baseDelayMs) this.tuning.maxDelayMs = this.tuning.baseDelayMs;
    this.entries = /* @__PURE__ */ new Map();
    this.inflight = /* @__PURE__ */ new Set();
    this.disposed = false;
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
  delayFor(attempt) {
    const exponent = Math.max(0, attempt - 1);
    const raw = Math.min(this.tuning.maxDelayMs, this.tuning.baseDelayMs * 2 ** exponent);
    return Math.max(1, Math.round(raw * (1 - this.random() * this.tuning.jitter)));
  }
  /**
   * A pooled connection closed without anyone asking.
   *
   * Idempotent: `close` can fire more than once for one socket, and a second
   * schedule would double the timers without making the reconnect faster.
   *
   * @returns {boolean} whether a background loop was started.
   */
  noteLost(alias, reason = "the SSH connection closed") {
    const target = String(alias);
    if (this.disposed) return false;
    if (this.entries.has(target)) return false;
    if (!this.#wanted(target)) return false;
    const entry = {
      alias: target,
      phase: "waiting",
      attempts: 0,
      nextAt: 0,
      lastError: "",
      reason: String(reason),
      since: this.now(),
      timer: void 0
    };
    this.entries.set(target, entry);
    this.diagnostics?.record(KINDS.disconnect, `connection lost; retrying in the background (${reason})`, { alias: target });
    this.#arm(entry);
    return true;
  }
  /** Arm the timer for the entry's next attempt. */
  #arm(entry) {
    entry.attempts += 1;
    entry.phase = "waiting";
    entry.stopReason = void 0;
    const delay = this.delayFor(entry.attempts);
    entry.nextAt = this.now() + delay;
    entry.timer = this.setTimer(() => {
      this.#fire(entry);
    }, delay);
    if (typeof entry.timer?.unref === "function") entry.timer.unref();
  }
  /**
   * Run one attempt, then either clear the entry or re-arm it.
   *
   * The entry is looked up by identity before every state change: a manual
   * retry, a deliberate disconnect, or a fresh schedule replaces the map value,
   * and a stale in-flight attempt must not overwrite the newer state.
   */
  #fire(entry) {
    if (this.entries.get(entry.alias) !== entry) return;
    entry.timer = void 0;
    entry.phase = "connecting";
    entry.stopReason = void 0;
    entry.nextAt = 0;
    const controller = new AbortController();
    entry.controller = controller;
    this.inflight.add(controller);
    Promise.resolve().then(() => this.attempt(entry.alias, controller.signal)).then(() => {
      if (this.entries.get(entry.alias) !== entry) return;
      this.entries.delete(entry.alias);
      if (this.disposed) return;
      this.diagnostics?.record(KINDS.reconnect, `reconnected after ${entry.attempts} attempt(s)`, { alias: entry.alias });
      try {
        this.onRestored?.(entry.alias);
      } catch {
      }
    }, (error) => {
      if (this.entries.get(entry.alias) !== entry) return;
      entry.lastError = error instanceof Error ? error.message : String(error);
      const fatal = error?.fatal === true;
      const exhausted = this.tuning.maxAttempts > 0 && entry.attempts >= this.tuning.maxAttempts;
      const stillWanted = this.#wanted(entry.alias);
      if (entry.attempts <= 3 || entry.attempts % 5 === 0 || exhausted || fatal || !stillWanted) {
        this.diagnostics?.record(KINDS.reconnect, `reconnect attempt ${entry.attempts} failed: ${entry.lastError}`, { alias: entry.alias });
      }
      if (fatal || exhausted || !stillWanted) {
        entry.phase = "gave-up";
        entry.stopReason = fatal ? "fatal" : exhausted ? "exhausted" : "unwanted";
        this.diagnostics?.record(KINDS.degraded, fatal ? `background reconnect stopped: ${entry.lastError}` : exhausted ? `background reconnect stopped after ${entry.attempts} attempt(s): ${entry.lastError}` : "background reconnect stopped: nothing on this host needs the connection any more", { alias: entry.alias });
        return;
      }
      this.#arm(entry);
    }).finally(() => {
      this.inflight.delete(controller);
      if (entry.controller === controller) entry.controller = void 0;
    });
  }
  /**
   * Attempt now, ignoring the backoff, on explicit user request.
   *
   * A manual retry is allowed even when `isWanted` says no: the user naming the
   * host is the strongest possible statement of intent. A failure re-arms the
   * normal loop rather than leaving the panel showing a stuck spinner.
   *
   */
  async retryNow(alias) {
    const target = String(alias);
    if (this.disposed) throw new Error("the reconnect scheduler is disposed");
    const previous = this.entries.get(target);
    if (previous !== void 0) {
      if (previous.timer !== void 0) this.clearTimer(previous.timer);
      this.entries.delete(target);
      try {
        previous.controller?.abort();
      } catch {
      }
    }
    const entry = {
      alias: target,
      phase: "connecting",
      attempts: 1,
      nextAt: 0,
      lastError: "",
      reason: "manual retry",
      since: this.now(),
      timer: void 0,
      stopReason: void 0
    };
    const controller = new AbortController();
    entry.controller = controller;
    this.entries.set(target, entry);
    this.inflight.add(controller);
    try {
      await this.attempt(target, controller.signal);
      if (!this.disposed) {
        try {
          this.onRestored?.(target);
        } catch {
        }
      }
      if (this.entries.get(target) === entry) this.entries.delete(target);
      return { ok: true };
    } catch (error) {
      entry.lastError = error instanceof Error ? error.message : String(error);
      if (!this.disposed && this.entries.get(target) === entry) {
        const wanted = this.#wanted(target);
        entry.phase = wanted ? "waiting" : "gave-up";
        entry.stopReason = wanted ? void 0 : "unwanted";
        if (entry.phase === "waiting") this.#arm(entry);
      }
      return {
        ok: false,
        error: entry.lastError,
        failure: error,
        ...typeof error?.code === "string" ? { code: error.code } : {},
        ...error?.unpinned !== void 0 ? { unpinned: error.unpinned } : {},
        ...error?.mismatch !== void 0 ? { mismatch: error.mismatch } : {}
      };
    } finally {
      this.inflight.delete(controller);
      if (entry.controller === controller) entry.controller = void 0;
    }
  }
  /**
   * Somebody connected successfully. Clear a `gave-up` row so a later manual
   * or on-demand connection does not leave the panel reporting a dead host.
   *
   */
  noteConnected(alias) {
    const entry = this.entries.get(String(alias));
    if (entry !== void 0 && entry.phase === "gave-up") this.entries.delete(String(alias));
  }
  /**
   * Stop retrying one alias, because the disconnect was deliberate.
   *
   * @returns {boolean} whether an entry was cancelled.
   */
  cancel(alias, reason = "cancelled") {
    const target = String(alias);
    const entry = this.entries.get(target);
    if (entry === void 0) return false;
    if (entry.timer !== void 0) this.clearTimer(entry.timer);
    this.entries.delete(target);
    try {
      entry.controller?.abort();
    } catch {
    }
    this.diagnostics?.record(KINDS.disconnect, `background reconnect cancelled (${reason})`, { alias: target });
    return true;
  }
  /**
   * The public view of one entry, or undefined when nothing is scheduled.
   *
   */
  stateOf(alias) {
    return this.#publicEntry(this.entries.get(String(alias)));
  }
  /** Every live entry, oldest first. @returns {object[]} public entries. */
  list() {
    return [...this.entries.values()].map((entry) => this.#publicEntry(entry));
  }
  /** Stop every loop; the scheduler is unusable afterwards. */
  dispose() {
    this.disposed = true;
    for (const entry of this.entries.values()) {
      if (entry.timer !== void 0) this.clearTimer(entry.timer);
      try {
        entry.controller?.abort();
      } catch {
      }
    }
    for (const controller of this.inflight) {
      try {
        controller.abort();
      } catch {
      }
    }
    this.inflight.clear();
    this.entries.clear();
  }
  /** `isWanted` may touch the filesystem seam; a throw must not look like "no". */
  #wanted(alias) {
    try {
      return this.isWanted(alias) === true;
    } catch {
      return false;
    }
  }
  /** Strip the timer handle so a caller cannot clear it by accident. */
  #publicEntry(entry) {
    if (entry === void 0) return void 0;
    return {
      alias: entry.alias,
      phase: entry.phase,
      attempts: entry.attempts,
      nextAt: entry.nextAt,
      lastError: entry.lastError,
      reason: entry.reason,
      since: entry.since,
      stopReason: entry.stopReason
    };
  }
}
const WATCH_RECOVERY_DEFAULTS = Object.freeze({
  baseDelayMs: 1e3,
  maxDelayMs: 3e4
});
function watchFailureVerdict(state) {
  const loop = state?.loop;
  const recovering = loop !== void 0 && loop !== null && loop.phase !== "gave-up";
  if (state?.connected === true) {
    return { retry: false, reason: "the connection is healthy, so this is not a transport accident" };
  }
  if (!recovering) {
    return { retry: false, reason: "nothing is trying to bring the connection back" };
  }
  return { retry: true, reason: "the connection is down and the background reconnect loop is working on it" };
}
function watchRecoveryDelay(failure, tuning = {}) {
  const base = positive(tuning.baseDelayMs, WATCH_RECOVERY_DEFAULTS.baseDelayMs);
  const cap = positive(tuning.maxDelayMs, WATCH_RECOVERY_DEFAULTS.maxDelayMs);
  const ceiling = Math.max(base, cap);
  const exponent = Math.min(Math.max(Math.trunc(failure) - 1, 0), 20);
  return Math.min(base * 2 ** exponent, ceiling);
}
export {
  RECONNECT_DEFAULTS,
  ReconnectScheduler,
  WATCH_RECOVERY_DEFAULTS,
  positive,
  watchFailureVerdict,
  watchRecoveryDelay
};
