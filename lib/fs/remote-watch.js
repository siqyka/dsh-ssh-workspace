import { normalizeRemotePath } from "../core/protocol.js";
import { shellQuote } from "../core/shared.js";
import { KINDS } from "../core/diagnostics.js";
import { watchFailureVerdict, watchRecoveryDelay } from "../engine/reconnect.js";
import { requirePeer } from "../core/peers.js";
const { FsError } = requirePeer("@deepseek-ai/dsh-fs");
const WATCH_POLL_INTERVAL_MS = 2e3;
const WATCH_SLOW_INTERVAL_MS = 5e3;
const WATCH_MAX_INTERVAL_MS = 1e4;
const WATCH_START_MAX_RETRIES = 5;
const WATCH_QUIET_ROUNDS = 15;
const WATCH_MAX_ENTRIES = 64;
function tooManyWatches() {
  return new FsError(
    `cannot watch more than ${WATCH_MAX_ENTRIES} remote targets at once: close a workspace or a folder you no longer have open to free a slot`,
    "FS_TOO_MANY"
  );
}
class RemoteWatchRegistry {
  constructor(host) {
    this.#host = host;
    this.watches = /* @__PURE__ */ new Map();
  }
  /** @type {{engine: object, invalidate: Function, observe: Function, isDirectory: Function}} */
  #host;
  /**
   * Subscribe to one target, sharing the underlying watcher with every other
   * subscriber of the same target.
   *
   * Consumers are fanned out once per observed change: the first time a path is
   * watched opens the watcher, later callers join it, and closing one caller
   * must not silence the others. The returned close is reference-counted — the
   * last one stops the watcher.
   *
   * @returns {Promise<Function>} async close for this consumer only.
   */
  async watch(parts, changed, signal) {
    const key = `${parts.alias}\0${normalizeRemotePath(parts.remotePath)}`;
    let entry = this.watches.get(key);
    if (entry === void 0 && this.watches.size >= WATCH_MAX_ENTRIES) {
      throw tooManyWatches();
    }
    if (entry === void 0) {
      entry = {
        key,
        parts,
        /** @type {Set<object>} */
        consumers: /* @__PURE__ */ new Set(),
        controller: new AbortController(),
        /** @type {{mode: 'push'|'poll', close?: Function}} */
        live: { mode: "poll", close: void 0 },
        closed: false,
        degraded: false,
        closePromise: void 0,
        start: void 0
      };
      entry.notify = (error) => this.#notifyShared(entry, error);
      this.watches.set(key, entry);
      entry.start = this.#openSharedWatch(entry);
      void entry.start.catch(() => {
        entry.closed = true;
        if (this.watches.get(key) === entry) this.watches.delete(key);
        entry.controller.abort();
        for (const consumer2 of entry.consumers) {
          consumer2.active = false;
          try {
            consumer2.signal?.removeEventListener?.("abort", consumer2.onAbort);
          } catch {
          }
        }
        entry.consumers.clear();
      });
    }
    const consumer = { changed, signal, active: true, onAbort: void 0 };
    entry.consumers.add(consumer);
    const release = () => {
      if (consumer.active !== true) return false;
      consumer.active = false;
      entry.consumers.delete(consumer);
      try {
        signal?.removeEventListener?.("abort", consumer.onAbort);
      } catch {
      }
      return entry.consumers.size === 0;
    };
    consumer.onAbort = () => {
      if (release()) void this.#stopSharedWatch(entry);
    };
    signal?.addEventListener?.("abort", consumer.onAbort, { once: true });
    try {
      if (signal?.aborted === true) throw new FsError("watch aborted", "FS_ABORTED");
      await this.#waitForSharedStart(entry, signal);
    } catch (error) {
      if (release()) void this.#stopSharedWatch(entry);
      throw error;
    }
    return async () => {
      if (release()) await this.#stopSharedWatch(entry);
    };
  }
  /**
   * Wait for a shared watcher to finish initialization, but stop waiting only
   * for THIS consumer when its signal fires.
   *
   * The underlying start belongs to the entry, not to a caller: aborting one
   * consumer must not cancel a watcher another consumer is waiting on.
   *
   */
  #waitForSharedStart(entry, signal) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        try {
          signal?.removeEventListener?.("abort", aborted);
        } catch {
        }
        callback(value);
      };
      const aborted = () => finish(reject, new FsError("watch aborted", "FS_ABORTED"));
      if (signal?.aborted === true) {
        aborted();
        return;
      }
      signal?.addEventListener?.("abort", aborted, { once: true });
      entry.start.then(() => finish(resolve), (error) => finish(reject, error));
    });
  }
  /**
   * Establish the one underlying watcher for an entry.
   *
   * This is the old `watch` body, lifted out so every subscriber shares it:
   * capability probe, push-or-poll preference, the single `live` slot and the
   * push→poll degradation all happen once per target. All callbacks and the
   * abort signal belong to the entry, never to a consumer.
   *
   */
  async #openSharedWatch(entry) {
    const { parts } = entry;
    const signal = entry.controller.signal;
    const invalidate = () => this.#host.invalidate(parts);
    const capabilities = await this.#host.engine.probeCapabilities(parts.alias);
    if (entry.closed) return;
    const recovery = (error) => watchFailureVerdict({
      connected: this.#host.engine.generationOf?.(parts.alias)?.connected === true,
      loop: this.#host.engine.reconnector?.stateOf?.(parts.alias),
      error
    });
    const live = entry.live;
    const closeLive = async () => {
      const handle = live.close;
      live.close = void 0;
      if (handle !== void 0) {
        try {
          await handle();
        } catch {
        }
      }
    };
    const install = async (mode, close) => {
      if (entry.closed) {
        try {
          await close();
        } catch {
        }
        return;
      }
      await closeLive();
      if (entry.closed) {
        try {
          await close();
        } catch {
        }
        return;
      }
      live.mode = mode;
      live.close = close;
    };
    const startPolling = async () => {
      try {
        const close = await startRemoteWatch(this.#host, parts, entry.notify, signal, invalidate, recovery);
        await install("poll", close);
      } catch (error) {
        if (signal.aborted !== true) {
          this.#host.engine?.diagnostics?.record(KINDS.degraded, `polling watcher could not start: ${error instanceof Error ? error.message : String(error)}`, { alias: parts.alias });
        }
        throw error;
      }
    };
    if (capabilities.inotifywait === true) {
      let closePush;
      try {
        closePush = await startPushWatch(this.#host, parts, entry.notify, signal, invalidate, () => {
          if (entry.closed || entry.degraded) return;
          entry.degraded = true;
          this.#host.engine?.diagnostics?.record(KINDS.degraded, "inotifywait watcher ended; fell back to polling", { alias: parts.alias });
          void startPolling().catch(() => {
          });
        });
      } catch {
        closePush = void 0;
      }
      if (closePush !== void 0) await install("push", closePush);
    }
    if (live.close === void 0 && entry.closed !== true) await startPolling();
  }
  /**
   * Fan a change out to every live consumer of an entry, exactly once each.
   *
   * A failure is different: the underlying watcher is finished, so the entry is
   * stopped and unregistered before the error reaches consumers — the seam's
   * contract treats an Error as final and the caller closes in response.
   *
   * @param {unknown} [error] - a final failure, or undefined for a change.
   */
  #notifyShared(entry, error) {
    if (entry.closed) return;
    if (error !== void 0) {
      const consumers = [...entry.consumers];
      entry.consumers.clear();
      for (const consumer of consumers) {
        consumer.active = false;
        try {
          consumer.signal?.removeEventListener?.("abort", consumer.onAbort);
        } catch {
        }
      }
      void this.#stopSharedWatch(entry);
      for (const consumer of consumers) {
        try {
          consumer.changed(error);
        } catch {
        }
      }
      return;
    }
    for (const consumer of [...entry.consumers]) {
      if (consumer.active !== true) continue;
      try {
        consumer.changed();
      } catch {
      }
    }
  }
  /**
   * Stop an entry's underlying watcher and forget the registry row.
   *
   * Idempotent: concurrent closes and the failure path can race, and the
   * channel/timer must be released exactly once. Only the last consumer calls
   * this, so a close never affects another subscriber.
   *
   */
  #stopSharedWatch(entry) {
    if (entry.closePromise !== void 0) return entry.closePromise;
    entry.closePromise = (async () => {
      entry.closed = true;
      if (this.watches.get(entry.key) === entry) this.watches.delete(entry.key);
      entry.controller.abort();
      const handle = entry.live.close;
      entry.live.close = void 0;
      if (handle !== void 0) {
        try {
          await handle();
        } catch {
        }
      }
    })();
    return entry.closePromise;
  }
  /**
   * Stop every watcher on one host.
   *
   * Switching a host off means the tree must stop refreshing from it: a watcher
   * that survives would keep a dead channel open (or worse, reconnect when the
   * host comes back without the user's click). Every consumer on the target is
   * dropped, not just the last one, because "the host is off" is not one
   * subscriber's decision.
   *
   * @param {string} alias - host alias.
   * @returns {number} how many watched targets were stopped.
   */
  closeForAlias(alias) {
    let closed = 0;
    for (const entry of [...this.watches.values()]) {
      if (entry.parts.alias !== alias) continue;
      for (const consumer of entry.consumers) {
        consumer.active = false;
        try {
          consumer.signal?.removeEventListener?.("abort", consumer.onAbort);
        } catch {
        }
      }
      entry.consumers.clear();
      void this.#stopSharedWatch(entry);
      closed += 1;
    }
    return closed;
  }
  /**
   * How many underlying watchers are live per target, and who is sharing one.
   *
   * Sharing is only useful if it can be observed: "the tree refreshes twice"
   * and "two pollers hold two connections" are the same fact.
   *
   */
  targets() {
    const targets = [];
    for (const entry of this.watches.values()) {
      targets.push({
        alias: entry.parts.alias,
        remotePath: entry.parts.remotePath,
        displayPath: entry.parts.displayPath,
        consumers: entry.consumers.size,
        watchers: entry.live.close === void 0 ? 0 : 1,
        mode: entry.live.close === void 0 ? null : entry.live.mode,
        opening: entry.live.close === void 0 && entry.closed !== true
      });
    }
    return targets;
  }
  /**
   * The number of live underlying watchers for one target (0 or 1).
   *
   * @returns {number} 0 when no live watcher is installed, else 1.
   */
  countFor(alias, remotePath) {
    const entry = this.watches.get(`${alias}\0${normalizeRemotePath(remotePath)}`);
    return entry?.live.close === void 0 ? 0 : 1;
  }
}
async function startPushWatch(host, parts, changed, signal, invalidate, onError) {
  const engine = host.engine;
  if (typeof engine.openChannel !== "function") return void 0;
  const quoted = shellQuote(parts.remotePath);
  let isDirectory = false;
  try {
    isDirectory = await host.isDirectory(parts) === true;
  } catch {
    return void 0;
  }
  const command = isDirectory ? `inotifywait -m -r -e create,modify,delete,move,attrib --format 'dsh-change' ${quoted} 2>/dev/null` : `inotifywait -m -e create,modify,delete,move,attrib --format 'dsh-change' ${quoted} 2>/dev/null`;
  let opened;
  try {
    opened = await engine.openChannel(parts.alias, command, { signal });
  } catch {
    return void 0;
  }
  let live = false;
  let closed = false;
  let buffered = "";
  const { channel } = opened;
  const report = () => {
    try {
      invalidate?.();
    } catch {
    }
    try {
      changed();
    } catch {
    }
  };
  const onData = (chunk) => {
    if (closed) return;
    buffered += chunk.toString("utf8");
    if (!buffered.includes("dsh-change")) return;
    buffered = buffered.slice(buffered.lastIndexOf("dsh-change") + "dsh-change".length);
    report();
  };
  const onStderr = () => {
  };
  let endedEarly = false;
  const onClose = () => {
    if (!live) {
      endedEarly = true;
      return;
    }
    if (closed) return;
    closed = true;
    try {
      onError?.(new Error("inotifywait watch ended"));
    } catch {
    }
  };
  if (typeof channel.on === "function") channel.on("data", onData);
  if (typeof channel.stderr?.on === "function") channel.stderr.on("data", onStderr);
  if (typeof channel.once === "function") channel.once("close", onClose);
  else if (typeof channel.on === "function") channel.on("close", onClose);
  await new Promise((resolve) => setTimeout(resolve, 150));
  if (endedEarly || closed) return void 0;
  live = true;
  return async () => {
    closed = true;
    try {
      channel.close();
    } catch {
    }
    opened.release();
  };
}
async function startRemoteWatch(host, parts, changed, signal, invalidate, recovery) {
  const engine = host.engine;
  const aborted = () => signal?.aborted === true;
  if (aborted()) throw new FsError("watch aborted", "FS_ABORTED");
  const observe = () => host.observe(parts);
  let previous;
  for (let attempt = 0; ; attempt += 1) {
    try {
      previous = await observe();
      break;
    } catch (error) {
      const verdict = recovery?.(error) ?? { retry: false, reason: "no recovery policy" };
      if (verdict.retry !== true || attempt >= WATCH_START_MAX_RETRIES || aborted()) throw error;
      engine?.diagnostics?.record(
        KINDS.degraded,
        `change watcher could not start (attempt ${attempt + 1}): ${verdict.reason}`,
        { alias: parts.alias }
      );
      await new Promise((resolve) => {
        setTimeout(resolve, watchRecoveryDelay(attempt + 1));
      });
      if (aborted()) throw new FsError("watch aborted", "FS_ABORTED");
    }
  }
  if (aborted()) throw new FsError("watch aborted", "FS_ABORTED");
  let closed = false;
  let timer;
  let failures = 0;
  let outageReported = false;
  let interval = WATCH_POLL_INTERVAL_MS;
  let quietRounds = 0;
  const stop = () => {
    closed = true;
    if (timer !== void 0) {
      clearTimeout(timer);
      timer = void 0;
    }
  };
  const schedule = () => {
    timer = setTimeout(() => {
      tick();
    }, interval);
    if (typeof timer.unref === "function") timer.unref();
  };
  async function tick() {
    if (closed) return;
    if (aborted()) {
      stop();
      return;
    }
    let next;
    try {
      next = await observe();
    } catch (error) {
      if (closed) return;
      const verdict = recovery?.(error) ?? { retry: false, reason: "no recovery policy" };
      if (verdict.retry !== true) {
        stop();
        changed(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      failures += 1;
      interval = watchRecoveryDelay(failures);
      if (!outageReported) {
        outageReported = true;
        engine?.diagnostics?.record(
          KINDS.degraded,
          `change watcher paused: ${verdict.reason}; it will rescan when the connection returns`,
          { alias: parts.alias }
        );
      }
      if (!closed) schedule();
      return;
    }
    if (closed) return;
    if (failures > 0) {
      failures = 0;
      outageReported = false;
      quietRounds = 0;
      interval = WATCH_POLL_INTERVAL_MS;
      previous = next;
      try {
        invalidate?.();
      } catch {
      }
      try {
        changed();
      } catch {
      }
      schedule();
      return;
    }
    if (!sameObservation(previous, next)) {
      previous = next;
      quietRounds = 0;
      interval = WATCH_POLL_INTERVAL_MS;
      try {
        invalidate?.();
      } catch {
      }
      try {
        changed();
      } catch {
      }
    } else {
      quietRounds += 1;
      if (quietRounds === WATCH_QUIET_ROUNDS) interval = WATCH_SLOW_INTERVAL_MS;
      else if (quietRounds === WATCH_QUIET_ROUNDS * 2) interval = WATCH_MAX_INTERVAL_MS;
    }
    if (!closed) schedule();
  }
  schedule();
  return async () => {
    stop();
  };
}
function sameObservation(left, right) {
  if (left.kind !== right.kind) return false;
  if (left.kind === "file") return left.version === right.version;
  if (left.kind === "directory") {
    if (left.snapshot.size !== right.snapshot.size) return false;
    for (const [name, version] of left.snapshot) {
      if (right.snapshot.get(name) !== version) return false;
    }
    return true;
  }
  return true;
}
export {
  RemoteWatchRegistry
};
