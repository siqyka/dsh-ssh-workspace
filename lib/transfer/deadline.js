const DEFAULT_STALL_TIMEOUT_MS = 30 * 1e3;
const DEFAULT_TRANSFER_TIMEOUT_MS = 10 * 60 * 1e3;
const CLEANUP_BOUND_MS = 5 * 1e3;
function positiveMsOf(value, fallback, label) {
  if (value === void 0 || value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive number of milliseconds, got ${JSON.stringify(value)}`);
  }
  return parsed;
}
function transferTimeoutsOf(options = {}) {
  return {
    stallTimeoutMs: positiveMsOf(options?.stallTimeoutMs, DEFAULT_STALL_TIMEOUT_MS, "stallTimeoutMs"),
    timeoutMs: positiveMsOf(options?.timeoutMs, DEFAULT_TRANSFER_TIMEOUT_MS, "timeoutMs")
  };
}
function secondsOf(ms) {
  return `${Math.max(1, Math.round(ms / 1e3))}s`;
}
function transferDeadline(alias, displayPath, timeouts) {
  const { stallTimeoutMs, timeoutMs } = timeouts;
  const startedAt = Date.now();
  const where = `${JSON.stringify(alias)} ${displayPath}`;
  const state = { copied: 0 };
  const deadlineError = (message) => Object.assign(new Error(message), { transferDeadline: true });
  const stalledError = () => deadlineError(
    `transfer stalled: no progress for ${secondsOf(stallTimeoutMs)} on ${where} (copied ${state.copied} bytes)`
  );
  const totalError = () => deadlineError(
    `transfer timed out: exceeded the ${secondsOf(timeoutMs)} ceiling on ${where} (copied ${state.copied} bytes)`
  );
  return {
    get copied() {
      return state.copied;
    },
    set copied(value) {
      if (Number.isFinite(value) && value >= 0) state.copied = value;
    },
    async step(run) {
      const totalLeft = startedAt + timeoutMs - Date.now();
      if (totalLeft <= 0) throw totalError();
      const totalWins = totalLeft <= stallTimeoutMs;
      const budget = totalWins ? totalLeft : stallTimeoutMs;
      let timer;
      try {
        return await new Promise((resolve, reject) => {
          timer = setTimeout(() => {
            reject(totalWins ? totalError() : stalledError());
          }, budget);
          Promise.resolve().then(run).then(resolve, reject);
        });
      } finally {
        clearTimeout(timer);
      }
    },
    async bounded(run) {
      let timer;
      const runPromise = Promise.resolve().then(run);
      runPromise.catch(() => {
      });
      try {
        return await Promise.race([
          runPromise,
          new Promise((resolve) => {
            timer = setTimeout(resolve, Math.min(CLEANUP_BOUND_MS, stallTimeoutMs));
          })
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
  };
}
export {
  DEFAULT_STALL_TIMEOUT_MS,
  DEFAULT_TRANSFER_TIMEOUT_MS,
  transferDeadline,
  transferTimeoutsOf
};
