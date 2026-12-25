import { randomBytes } from "node:crypto";
import { connect, createServer } from "node:net";
import { KINDS } from "../core/diagnostics.js";
function requirePort(value, label, options = {}) {
  const min = options.allowZero === true ? 0 : 1;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > 65535) {
    throw new Error(`${label} must be an integer between ${min} and 65535`);
  }
  return value;
}
function normalizedHost(value, fallback) {
  if (typeof value !== "string" || value.trim() === "") return fallback;
  return value.trim();
}
function listenOn(server, host, port, allowFallback) {
  const attempt = (candidate) => new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ host, port: candidate, exclusive: true });
  });
  return attempt(port).catch((error) => {
    if (allowFallback && error?.code === "EADDRINUSE") return attempt(0);
    throw error;
  });
}
function boundPort(entry) {
  const address = entry.server?.address?.();
  if (address !== null && typeof address === "object" && typeof address.port === "number") return address.port;
  return entry.remotePort;
}
async function probeLocalPort(host, port) {
  const server = createServer();
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.once("listening", resolve);
      server.listen({ host, port, exclusive: true });
    });
    return { ok: true };
  } catch (error) {
    const code = typeof error?.code === "string" ? error.code : void 0;
    return { ok: false, ...code === void 0 ? {} : { code }, message: error instanceof Error ? error.message : String(error) };
  } finally {
    try {
      server.close();
    } catch {
    }
  }
}
class ForwardManager {
  /**
   * @param {object} [options.logger] - Cordis logger, when available.
   * @param {(entry: object, reason: string) => void} [options.onClosed] - called
   *   after a listener is torn down for any reason. A saved mapping uses this to
   *   record that its tunnel is gone (connection loss, reopen, disposal) without
   *   the manager having to know about the store.
   */
  constructor(options) {
    this.engine = options.engine;
    this.logger = options.logger;
    this.onClosed = typeof options.onClosed === "function" ? options.onClosed : void 0;
    this.forwards = /* @__PURE__ */ new Map();
    this.counter = 0;
    this.disposed = false;
  }
  /**
   * Open (or reuse) one local→remote forward.
   *
   * @param {number} [options.localPort] - local port; default the remote port
   *   with an ephemeral fallback when busy; 0 requests an ephemeral port.
   * @param {string} [options.remoteHost] - host the SSH server dials (default 127.0.0.1).
   * @param {string} [options.localHost] - local interface to bind (default 127.0.0.1).
   * @param {string} [options.id] - stable id to file this listener under. A
   *   saved mapping passes its stored id so the panel can join runtime state
   *   onto the saved row; without one an ephemeral `fwd-N` is minted.
   * @param {boolean} [options.strictLocalPort] - refuse to fall back to an
   *   ephemeral port. Required for a saved mapping: the stored URL names the
   *   local port, so silently binding another one would make it wrong.
   */
  async open(alias, options = {}) {
    if (this.disposed) throw new Error("ssh-workspace engine is disposed");
    const target = typeof alias === "string" ? alias.trim() : "";
    if (target === "") throw new Error("alias is required");
    const remotePort = requirePort(options.remotePort, "remotePort");
    const remoteHost = normalizedHost(options.remoteHost, "127.0.0.1");
    const localHost = normalizedHost(options.localHost, "127.0.0.1");
    const explicitLocal = typeof options.localPort === "number";
    const localPort = explicitLocal ? requirePort(options.localPort, "localPort", { allowZero: true }) : void 0;
    const stableId = typeof options.id === "string" && options.id.trim() !== "" ? options.id.trim() : void 0;
    const strict = options.strictLocalPort === true;
    for (const entry2 of this.forwards.values()) {
      if (entry2.alias !== target || entry2.remoteHost !== remoteHost || entry2.remotePort !== remotePort) continue;
      if (stableId !== void 0 && entry2.id !== stableId) continue;
      return { ...this.#describe(entry2), reused: true };
    }
    if (stableId !== void 0) {
      const previous = this.forwards.get(stableId);
      if (previous !== void 0) this.#teardown(previous, "reopened under the same saved id");
    }
    const record = await this.engine.acquire(target);
    this.counter += 1;
    const entry = {
      id: stableId ?? `fwd-${this.counter}`,
      alias: target,
      record,
      remoteHost,
      remotePort,
      localHost,
      server: void 0,
      sockets: /* @__PURE__ */ new Set(),
      connections: 0,
      state: "open",
      detachClose: void 0
    };
    const server = createServer((socket) => {
      this.#accept(entry, socket);
    });
    entry.server = server;
    try {
      await listenOn(server, localHost, localPort ?? remotePort, localPort === void 0 && !strict);
    } catch (error) {
      try {
        server.close();
      } catch {
      }
      if (error?.code === "EADDRINUSE") {
        throw new Error(`local port ${localPort ?? remotePort} on ${localHost} is already in use`);
      }
      if (error?.code === "EACCES") {
        throw new Error(`local port ${localPort ?? remotePort} on ${localHost} is not bindable (permission denied or reserved by the system)`);
      }
      throw error instanceof Error ? error : new Error(String(error));
    }
    record.holds = (record.holds ?? 0) + 1;
    const onClose = () => {
      this.#teardownWhere((entry2) => entry2.record === record, "SSH connection closed");
    };
    record.client.once("close", onClose);
    entry.detachClose = () => {
      try {
        record.client.off("close", onClose);
      } catch {
      }
    };
    this.forwards.set(entry.id, entry);
    const description = this.#describe(entry);
    this.logger?.info?.(`ssh-workspace: forwarding ${description.localHost}:${description.localPort} → ${target}:${remoteHost}:${remotePort}`);
    this.engine?.diagnostics?.record(KINDS.forward, `forwarding ${description.localHost}:${description.localPort} → ${remoteHost}:${remotePort}`, { alias: entry.alias });
    return description;
  }
  /**
   * Close one forward and release its local port.
   *
   * @returns {boolean} whether the id named an open forward.
   */
  close(id) {
    const entry = this.forwards.get(String(id));
    if (entry === void 0) return false;
    this.#teardown(entry, "closed by caller");
    return true;
  }
  /**
   * Close every forward riding one host, and report how many went.
   *
   * Called when the host's SSH connection is dropped on purpose. The connection
   * already emits `close`, so this is belt-and-braces — but it is the *only*
   * path that tears the tunnels down deterministically: an ssh2 client that is
   * replaced, destroyed without emitting, or faked in a test would otherwise
   * leave listeners bound to a record nobody owns. Requirement: dropping the
   * SSH connection takes its port forwards with it.
   *
   * Closing a forward never touches the connection itself, so the reverse
   * direction (closing a tunnel must not disconnect the host) stays true by
   * construction: this only ever decrements `holds`.
   *
   */
  closeForAlias(alias, reason = "SSH connection closed") {
    const target = typeof alias === "string" ? alias.trim() : "";
    if (target === "") return 0;
    const doomed = [...this.forwards.values()].filter((entry) => entry.alias === target);
    for (const entry of doomed) this.#teardown(entry, reason);
    return doomed.length;
  }
  /** Describe every open forward. @returns {object[]} descriptions. */
  list() {
    return [...this.forwards.values()].map((entry) => this.#describe(entry));
  }
  /** Close every forward; the manager is unusable afterwards. */
  dispose() {
    this.disposed = true;
    for (const entry of [...this.forwards.values()]) this.#teardown(entry, "plugin unloaded");
  }
  /**
   * Handle one accepted connection: dial it through the forward's own
   * connection and splice the two duplex streams together.
   */
  #accept(entry, socket) {
    if (entry.state !== "open") {
      socket.destroy();
      return;
    }
    entry.sockets.add(socket);
    entry.connections += 1;
    let channel;
    socket.once("close", () => {
      entry.connections -= 1;
      entry.sockets.delete(socket);
      try {
        channel?.destroy?.();
      } catch {
      }
    });
    socket.on("error", () => {
    });
    Promise.resolve(this.engine.acquire(entry.alias)).then((record) => {
      if (socket.destroyed) return;
      if (entry.state !== "open" || record !== entry.record) {
        socket.destroy();
        return;
      }
      record.client.forwardOut(
        socket.remoteAddress ?? "127.0.0.1",
        socket.remotePort ?? 0,
        entry.remoteHost,
        entry.remotePort,
        (error, stream) => {
          if (error !== void 0 && error !== null) {
            socket.destroy();
            return;
          }
          channel = stream;
          if (socket.destroyed) {
            try {
              stream.destroy?.();
            } catch {
            }
            return;
          }
          socket.pipe(stream).pipe(socket);
          socket.on("error", () => {
            try {
              stream.destroy?.();
            } catch {
            }
          });
          stream.on("error", () => socket.destroy());
          stream.on("close", () => socket.destroy());
        }
      );
    }).catch(() => {
      socket.destroy();
    });
  }
  /** Tear down every forward matching a predicate. */
  #teardownWhere(predicate, reason) {
    for (const entry of [...this.forwards.values()]) {
      if (predicate(entry)) this.#teardown(entry, reason);
    }
  }
  /** Tear down one forward: stop listening, drop sockets, release the hold. */
  #teardown(entry, reason) {
    if (entry.state !== "open") return;
    entry.state = "closed";
    this.forwards.delete(entry.id);
    try {
      entry.server.close();
    } catch {
    }
    for (const socket of entry.sockets) {
      try {
        socket.destroy();
      } catch {
      }
    }
    entry.sockets.clear();
    entry.detachClose?.();
    if (typeof entry.record?.holds === "number") entry.record.holds = Math.max(0, entry.record.holds - 1);
    this.logger?.info?.(`ssh-workspace: forward ${entry.id} (${entry.alias}:${entry.remotePort}) closed: ${reason}`);
    this.engine?.diagnostics?.record(KINDS.forward, `forward ${entry.id} closed: ${reason}`, { alias: entry.alias });
    try {
      this.onClosed?.(entry, reason);
    } catch {
    }
  }
  /** The caller-facing description of one forward. */
  #describe(entry) {
    return {
      id: entry.id,
      alias: entry.alias,
      state: entry.state,
      localHost: entry.localHost,
      localPort: boundPort(entry),
      remoteHost: entry.remoteHost,
      remotePort: entry.remotePort,
      connections: entry.connections,
      reused: false
    };
  }
}
function joinForwards(saved, live) {
  const byId = /* @__PURE__ */ new Map();
  for (const entry of live) byId.set(entry.id, entry);
  const rows = [];
  const claimed = /* @__PURE__ */ new Set();
  for (const item of saved.items ?? []) {
    const runtime = byId.get(item.id);
    if (runtime !== void 0) claimed.add(item.id);
    rows.push({
      ...item,
      persisted: true,
      live: runtime !== void 0,
      // The port the listener actually holds is the stored port unless the row
      // was opened without one.
      ...runtime === void 0 ? { connections: 0 } : { localPort: runtime.localPort, connections: runtime.connections }
    });
  }
  for (const entry of live) {
    if (claimed.has(entry.id)) continue;
    rows.push({
      id: entry.id,
      alias: entry.alias,
      remoteHost: entry.remoteHost,
      remotePort: entry.remotePort,
      localHost: entry.localHost,
      localPort: entry.localPort,
      enabled: true,
      persisted: false,
      live: true,
      connections: entry.connections
    });
  }
  return rows;
}
function isExposedBind(host) {
  const value = String(host ?? "").trim().toLowerCase();
  if (value === "" || value === "localhost" || value === "::1" || value === "[::1]") return false;
  if (value === "127.0.0.1" || value === "127.1") return false;
  if (/^127\.\d+\.\d+\.\d+$/u.test(value)) return false;
  return true;
}
class ReverseForwardManager {
  /**
   * @param {object} [options.logger] - Cordis logger, when available.
   * @param {(entry: object, reason: string) => void} [options.onClosed] - called
   *   after a listener is cancelled for any reason.
   */
  constructor(options) {
    this.engine = options.engine;
    this.logger = options.logger;
    this.onClosed = typeof options.onClosed === "function" ? options.onClosed : void 0;
    this.forwards = /* @__PURE__ */ new Map();
    this.counter = 0;
    this.disposed = false;
  }
  /**
   * Ask the remote host to listen, forwarding each connection to a local port.
   *
   * @param {string} [options.remoteHost] - remote interface to bind (default 127.0.0.1).
   * @param {string} [options.localHost] - local host to dial (default 127.0.0.1).
   */
  async open(alias, options = {}) {
    if (this.disposed) throw new Error("ssh-workspace reverse-forward manager is disposed");
    const target = typeof alias === "string" ? alias.trim() : "";
    if (target === "") throw new Error("alias is required");
    const localPort = requirePort(options.localPort, "localPort");
    const remotePort = requirePort(options.remotePort, "remotePort", { allowZero: true });
    const remoteHost = normalizedHost(options.remoteHost, "127.0.0.1");
    const localHost = normalizedHost(options.localHost, "127.0.0.1");
    const stableId = typeof options.id === "string" && options.id.trim() !== "" ? options.id.trim() : void 0;
    for (const entry2 of this.forwards.values()) {
      if (entry2.alias === target && entry2.localHost === localHost && entry2.localPort === localPort && entry2.remoteHost === remoteHost && entry2.remotePort === remotePort) {
        return { ...this.#describe(entry2), reused: true };
      }
    }
    if (stableId !== void 0) {
      const previous = this.forwards.get(stableId);
      if (previous !== void 0) this.#teardown(previous, "reopened under the same saved id");
    }
    const record = await this.engine.acquire(target);
    this.counter += 1;
    const entry = {
      id: stableId ?? `rfwd-${this.counter}`,
      alias: target,
      record,
      localHost,
      localPort,
      remoteHost,
      remotePort,
      /** The port the SERVER actually bound (differs from remotePort when 0 was asked). */
      boundRemotePort: remotePort,
      sockets: /* @__PURE__ */ new Set(),
      connections: 0,
      state: "opening",
      cancel: void 0
    };
    const bound = await new Promise((resolve, reject) => {
      const onError = (error) => reject(error instanceof Error ? error : new Error(String(error)));
      record.client.once("error", onError);
      record.client.forwardIn(remoteHost, remotePort, (error, assignedPort) => {
        record.client.off("error", onError);
        if (error !== void 0 && error !== null) {
          reject(new Error(`the remote host refused to listen on ${remoteHost}:${remotePort}: ${error.message ?? String(error)}`));
          return;
        }
        resolve(typeof assignedPort === "number" && assignedPort > 0 ? assignedPort : remotePort);
      });
    }).catch((error) => {
      throw error;
    });
    entry.boundRemotePort = bound;
    entry.state = "open";
    record.holds = (record.holds ?? 0) + 1;
    const onTcp = (details, accept, reject) => {
      if (entry.state !== "open") {
        try {
          reject();
        } catch {
        }
        return;
      }
      const upstream = connect({ host: localHost, port: localPort });
      const socket = accept();
      entry.sockets.add(socket);
      entry.connections += 1;
      socket.on("close", () => {
        entry.sockets.delete(socket);
      });
      upstream.once("connect", () => {
        socket.pipe(upstream).pipe(socket);
      });
      upstream.once("error", () => {
        try {
          socket.close();
        } catch {
        }
        try {
          upstream.destroy();
        } catch {
        }
      });
      socket.on("error", () => {
        try {
          upstream.destroy();
        } catch {
        }
      });
      socket.on("close", () => {
        try {
          upstream.destroy();
        } catch {
        }
      });
    };
    record.client.on("tcp connection", onTcp);
    entry.cancel = () => {
      try {
        record.client.off("tcp connection", onTcp);
      } catch {
      }
      try {
        record.client.unforwardIn?.(remoteHost, entry.boundRemotePort, () => {
        });
      } catch {
      }
    };
    this.forwards.set(entry.id, entry);
    const onConnectionClose = () => {
      this.closeForAlias(target, "SSH connection closed");
    };
    try {
      record.client.once("close", onConnectionClose);
    } catch {
    }
    entry.detachClose = () => {
      try {
        record.client.off("close", onConnectionClose);
      } catch {
      }
    };
    const description = this.#describe(entry);
    this.logger?.info?.(`ssh-workspace: reverse-forwarding ${entry.remoteHost}:${entry.boundRemotePort} on ${target} → ${localHost}:${localPort}`);
    this.engine?.diagnostics?.record(
      KINDS.forward,
      `reverse-forwarding ${entry.remoteHost}:${entry.boundRemotePort} on ${target} → ${localHost}:${localPort}${isExposedBind(entry.remoteHost) ? " (exposed beyond the remote host)" : ""}`,
      { alias: entry.alias }
    );
    return description;
  }
  /**
   * Close one reverse forward and release its remote listener.
   *
   * @returns {boolean} whether the id named an open forward.
   */
  close(id) {
    const entry = this.forwards.get(String(id));
    if (entry === void 0) return false;
    this.#teardown(entry, "closed by caller");
    return true;
  }
  /**
   * Close every reverse forward riding one host.
   *
   */
  closeForAlias(alias, reason = "SSH connection closed") {
    const target = typeof alias === "string" ? alias.trim() : "";
    if (target === "") return 0;
    const doomed = [...this.forwards.values()].filter((entry) => entry.alias === target);
    for (const entry of doomed) this.#teardown(entry, reason);
    return doomed.length;
  }
  /** Describe every open reverse forward. @returns {object[]} descriptions. */
  list() {
    return [...this.forwards.values()].map((entry) => this.#describe(entry));
  }
  /** Close every reverse forward; the manager is unusable afterwards. */
  dispose() {
    this.disposed = true;
    for (const entry of [...this.forwards.values()]) this.#teardown(entry, "plugin unloaded");
  }
  /** The public shape of one entry. */
  #describe(entry) {
    return {
      id: entry.id,
      alias: entry.alias,
      direction: "reverse",
      localHost: entry.localHost,
      localPort: entry.localPort,
      remoteHost: entry.remoteHost,
      // What the SERVER bound, which is the only number that can be dialed when
      // 0 was requested.
      remotePort: entry.boundRemotePort,
      requestedRemotePort: entry.remotePort,
      state: entry.state,
      connections: entry.connections,
      exposed: isExposedBind(entry.remoteHost)
    };
  }
  /** Tear one entry down once. */
  #teardown(entry, reason) {
    if (entry.state === "closed") return;
    entry.state = "closed";
    this.forwards.delete(entry.id);
    try {
      entry.cancel?.();
    } catch {
    }
    try {
      entry.detachClose?.();
    } catch {
    }
    if (typeof entry.record?.holds === "number") entry.record.holds = Math.max(0, entry.record.holds - 1);
    for (const socket of entry.sockets) {
      try {
        socket.close?.();
      } catch {
      }
    }
    entry.sockets.clear();
    this.logger?.info?.(`ssh-workspace: reverse forward ${entry.id} closed (${reason})`);
    try {
      this.onClosed?.(entry, reason);
    } catch {
    }
  }
}
const REASON_CONNECTION = "SSH connection closed";
const REASON_DISPOSED = "plugin unloaded";
function newForwardId() {
  return `fwd-${randomBytes(4).toString("hex")}`;
}
function requireSavedPort(value, label) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${label} must be an integer between 1 and 65535`);
  }
  return value;
}
function savedForwardMissing(id) {
  return Object.assign(new Error(`saved forward ${JSON.stringify(id)} does not exist`), { code: "FORWARD_NOT_FOUND" });
}
function savedUpdateEntry(previous, input) {
  const alias = typeof input?.alias === "string" && input.alias.trim() !== "" ? input.alias.trim() : previous.alias;
  const remotePort = input?.remotePort === void 0 ? previous.remotePort : requireSavedPort(input.remotePort, "remotePort");
  const localPort = input?.localPort === void 0 ? previous.localPort : requireSavedPort(input.localPort, "localPort");
  return {
    id: previous.id,
    alias,
    remoteHost: input?.remoteHost === void 0 ? previous.remoteHost : normalizedHost(input.remoteHost, "127.0.0.1"),
    remotePort,
    localHost: input?.localHost === void 0 ? previous.localHost : normalizedHost(input.localHost, "127.0.0.1"),
    localPort,
    enabled: input?.open === void 0 ? previous.enabled === true : input.open !== false,
    autoStart: input?.autoStart === void 0 ? previous.autoStart === true : input.autoStart === true,
    ...previous.createdAt === void 0 ? {} : { createdAt: previous.createdAt }
  };
}
class SavedForwardManager {
  /**
   * @param {object} [options.logger] - Cordis logger, when available.
   */
  constructor(options) {
    this.forwards = options.forwards;
    this.store = options.store;
    this.logger = options.logger;
    this.failures = /* @__PURE__ */ new Map();
    this.failureDetails = /* @__PURE__ */ new Map();
    this.autoStaring = false;
    this.updating = /* @__PURE__ */ new Set();
  }
  /** Every forward row: saved mappings joined with live listeners. */
  list() {
    let saved;
    try {
      saved = this.store.forwards();
    } catch (error) {
      this.logger?.warn?.(`ssh-workspace: could not read saved forwards: ${error instanceof Error ? error.message : String(error)}`);
      saved = { settings: { autoStart: false }, items: [] };
    }
    if (typeof saved.settings?.migrationError === "string") {
      this.logger?.warn?.(`ssh-workspace: could not persist the one-time forward autoStart migration: ${saved.settings.migrationError}`);
    }
    const rows = joinForwards(saved, this.forwards.list());
    return rows.map((row) => {
      const failure = this.failures.get(row.id);
      return failure === void 0 ? row : { ...row, error: failure };
    });
  }
  /** The saved preferences. @returns {{autoStart: boolean}} the settings. */
  settings() {
    try {
      return this.store.forwards().settings;
    } catch {
      return { autoStart: false };
    }
  }
  /**
   * Store the auto-start preference.
   *
   * @param {boolean} autoStart - whether enabled mappings open on startup.
   */
  setAutoStart(autoStart) {
    return { autoStart: this.store.setForwardAutoStart(autoStart === true) };
  }
  /**
   * Change one mapping's per-row auto-start flag without touching its listener.
   *
   * @param {string} id - the saved mapping id.
   * @param {boolean} autoStart - open this row on startup and reconnect.
   * @returns {object} the row after the write.
   */
  setRowAutoStart(id, autoStart) {
    const target = typeof id === "string" ? id.trim() : "";
    if (target === "" || this.#savedEntry(target) === void 0) throw savedForwardMissing(id);
    this.store.setForwardAutoStartOf(target, autoStart === true);
    return this.rowById(target);
  }
  /**
   * Save a new mapping, optionally opening it immediately.
   *
   * The local port is checked before anything is written: a mapping that cannot
   * bind should not be left in the store looking healthy.
   *
   * @param {boolean} [input.open] - open the tunnel now (default true).
   * @throws {Error} when the mapping is invalid or the local port is busy.
   */
  async create(input) {
    const alias = typeof input?.alias === "string" ? input.alias.trim() : "";
    if (alias === "") throw new Error("alias is required");
    const remotePort = requireSavedPort(input?.remotePort, "remotePort");
    const localPort = requireSavedPort(input?.localPort, "localPort");
    const entry = {
      id: newForwardId(),
      alias,
      remoteHost: typeof input?.remoteHost === "string" && input.remoteHost.trim() !== "" ? input.remoteHost.trim() : "127.0.0.1",
      remotePort,
      localPort,
      localHost: typeof input?.localHost === "string" && input.localHost.trim() !== "" ? input.localHost.trim() : "127.0.0.1",
      enabled: input?.open !== false,
      autoStart: input?.autoStart === true,
      createdAt: Date.now()
    };
    const probe = await probeLocalPort(entry.localHost, entry.localPort);
    if (!probe.ok) {
      throw new Error(probe.code === "EADDRINUSE" ? `local port ${entry.localPort} on ${entry.localHost} is already in use` : `local port ${entry.localPort} on ${entry.localHost} cannot be bound (${probe.code ?? "unknown error"})`);
    }
    this.store.putForward(entry);
    if (entry.enabled) {
      try {
        await this.openById(entry.id, { strict: true });
      } catch (error) {
        this.failures.set(entry.id, error instanceof Error ? error.message : String(error));
        this.failureDetails.set(entry.id, error);
      }
    }
    return this.rowById(entry.id);
  }
  /**
   * Replace one saved mapping in a small transaction: close, probe, save, reopen.
   *
   * The stored intent decides whether the new configuration is opened unless
   * the request names `open`. When the new configuration cannot bind, the old
   * row is restored and its tunnel reopened where it was running; both failures
   * stay on the thrown error so the caller can report them honestly.
   *
   * @param {string} id - the saved mapping id.
   * @param {object} input - replacement fields; omitted fields keep their old value.
   * @returns {Promise<object>} the row after the update.
   * @throws {Error} carrying `forward`, `restored` and `restoreError` on rollback.
   */
  async update(id, input) {
    const target = typeof id === "string" ? id.trim() : "";
    const previous = this.#savedEntry(target);
    if (previous === void 0) throw savedForwardMissing(id);
    if (this.updating.has(target)) {
      throw Object.assign(new Error(`saved forward ${JSON.stringify(target)} is already being updated`), { code: "FORWARD_BUSY" });
    }
    this.updating.add(target);
    try {
      const next = savedUpdateEntry(previous, input);
      const wasLive = this.forwards.list().some((entry) => entry.id === previous.id);
      if (wasLive) this.forwards.close(previous.id);
      const probe = await probeLocalPort(next.localHost, next.localPort);
      if (!probe.ok) {
        const reason = probe.code === "EADDRINUSE" ? `local port ${next.localPort} on ${next.localHost} is already in use` : `local port ${next.localPort} on ${next.localHost} cannot be bound (${probe.code ?? "unknown error"})`;
        throw await this.#oldConfigRestored(previous, wasLive, false, new Error(reason));
      }
      try {
        this.store.putForward(next);
      } catch (error) {
        throw await this.#oldConfigRestored(previous, wasLive, false, error);
      }
      if (next.enabled) {
        try {
          await this.openById(next.id, { strict: true });
        } catch (error) {
          throw await this.#oldConfigRestored(previous, wasLive, true, error);
        }
      } else {
        this.failures.delete(next.id);
        this.failureDetails.delete(next.id);
      }
      return this.rowById(next.id);
    } finally {
      this.updating.delete(target);
    }
  }
  /**
   * Open one saved mapping's listener.
   *
   * @param {boolean} [options.strict] - refuse an ephemeral fallback (default true).
   * @throws {Error} when the mapping is missing or the listener cannot bind.
   */
  async openById(id, options = {}) {
    const entry = this.#savedEntry(id);
    if (entry === void 0) throw new Error(`saved forward ${JSON.stringify(id)} does not exist`);
    try {
      await this.forwards.open(entry.alias, {
        id: entry.id,
        remotePort: entry.remotePort,
        remoteHost: entry.remoteHost,
        localHost: entry.localHost,
        localPort: entry.localPort,
        // A saved mapping pins its local port: the stored URL names it.
        strictLocalPort: options.strict !== false
      });
      this.failures.delete(entry.id);
      this.failureDetails.delete(entry.id);
      this.store.setForwardEnabled(entry.id, true);
    } catch (error) {
      this.failures.set(entry.id, error instanceof Error ? error.message : String(error));
      this.failureDetails.set(entry.id, error);
      throw error;
    }
    return this.rowById(entry.id);
  }
  /**
   * Close one saved mapping's listener but keep the mapping and its `enabled`
   * flag as the user set it.
   *
   * Closing a saved forward means "stop the tunnel", not "forget it"; the panel
   * has a separate delete for the latter.
   *
   */
  closeById(id) {
    const entry = this.#savedEntry(id);
    if (entry === void 0) throw new Error(`saved forward ${JSON.stringify(id)} does not exist`);
    this.forwards.close(entry.id);
    this.store.setForwardEnabled(entry.id, false);
    this.failures.delete(entry.id);
    this.failureDetails.delete(entry.id);
    return this.rowById(entry.id);
  }
  /**
   * Turn off every tunnel on one host the way the panel's own row button does.
   *
   * A host disconnect is a deliberate user action, so the tunnels it takes down
   * must be left in the state a manual close leaves them in: intent off, no
   * recorded failure. Reaching for `ForwardManager.closeForAlias()` instead
   * keeps the intent on and records "SSH connection closed", which the panel
   * renders as a red "connection lost" line — telling the user something broke
   * when they asked for it. The two paths stay distinct because the difference
   * is the point: an unplanned drop is explained, a deliberate one is not.
   *
   * Transient tunnels (opened by the agent tool) have no stored intent to
   * clear, so closing their listener is all there is to do.
   *
   */
  closeAlias(alias) {
    const target = typeof alias === "string" ? alias.trim() : "";
    if (target === "") return 0;
    let closed = 0;
    for (const row of this.list()) {
      if (row.alias !== target) continue;
      if (row.persisted !== true) {
        if (this.forwards.close(row.id) === true) closed += 1;
        continue;
      }
      const wasLive = row.live === true;
      try {
        this.closeById(row.id);
      } catch {
      }
      if (wasLive) closed += 1;
    }
    return closed;
  }
  /**
   * Forget a saved mapping, closing its listener first.
   *
   * @returns {boolean} whether a mapping was removed.
   */
  remove(id) {
    this.forwards.close(String(id));
    this.failures.delete(String(id));
    this.failureDetails.delete(String(id));
    return this.store.deleteForward(String(id));
  }
  /**
   * Save an already-live transient forward under a new mapping.
   *
   * The agent tools open tunnels with ephemeral ids and no local port of their
   * own choosing. Persisting one takes the port the OS actually bound, so the
   * saved row describes the tunnel that exists rather than a guess.
   *
   * @throws {Error} when the id names no live forward.
   */
  remember(liveId) {
    const live = this.forwards.list().find((entry2) => entry2.id === String(liveId));
    if (live === void 0) throw new Error(`forward ${JSON.stringify(liveId)} is not open`);
    const entry = {
      id: newForwardId(),
      alias: live.alias,
      remoteHost: live.remoteHost,
      remotePort: live.remotePort,
      localHost: live.localHost,
      localPort: live.localPort,
      enabled: true,
      createdAt: Date.now()
    };
    this.store.putForward(entry);
    this.forwards.close(String(liveId));
    void this.openById(entry.id, { strict: true }).catch((error) => {
      this.failures.set(entry.id, error instanceof Error ? error.message : String(error));
      this.failureDetails.set(entry.id, error);
    });
    return this.rowById(entry.id);
  }
  /**
   * Open every saved mapping marked auto-start whose intent is "on".
   *
   * Runs serially and never throws: a startup that failed because one host is
   * unreachable would be worse than a tunnel that did not come back. Each
   * failure is recorded for the panel and logged once.
   *
   */
  async autoStart() {
    if (this.autoStaring) return { opened: 0, failed: [] };
    let saved;
    try {
      saved = this.store.forwards();
    } catch {
      return { opened: 0, failed: [] };
    }
    const wanted = saved.items.filter((entry) => entry.enabled && entry.autoStart === true);
    if (wanted.length === 0) return { opened: 0, failed: [] };
    this.autoStaring = true;
    let opened = 0;
    const failed = [];
    try {
      for (const entry of wanted) {
        try {
          await this.openById(entry.id, { strict: true });
          opened += 1;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          failed.push({ id: entry.id, error: message });
          this.logger?.warn?.(`ssh-workspace: could not auto-open forward ${entry.id} (${entry.alias}:${entry.remotePort}): ${message}`);
        }
      }
    } finally {
      this.autoStaring = false;
    }
    if (opened > 0) this.logger?.info?.(`ssh-workspace: auto-opened ${opened} saved port forward(s)`);
    return { opened, failed };
  }
  /**
   * Whether one host has a saved tunnel whose intent is still "on".
   *
   * Read by the engine's reconnect loop: the listener died with the connection,
   * so nothing pins the host any more, but the stored intent says the user still
   * wants that tunnel — which is the definition of "worth redialing".
   *
   * @returns {boolean} true when at least one enabled mapping names this host.
   */
  hasEnabled(alias) {
    const target = typeof alias === "string" ? alias.trim() : "";
    if (target === "") return false;
    try {
      return this.store.forwards().items.some((entry) => entry.alias === target && entry.enabled);
    } catch {
      return false;
    }
  }
  /**
   * Re-open the saved tunnels of one host whose listener died with its
   * connection, keeping each row's stored intent.
   *
   * Called after a background reconnect. Without it the SSH link would come
   * back while every saved mapping still showed "connection lost" until the user
   * clicked each one — the reconnect would have fixed the transport and nothing
   * they were actually using.
   *
   * Only rows whose intent is still "on" and that opted into auto-start are
   * opened, serial like `autoStart` (several tunnels share one pooled
   * connection), and a failure is recorded on the row rather than thrown: the
   * connection itself is up and must stay up.
   *
   */
  async reopenEnabled(alias) {
    const target = typeof alias === "string" ? alias.trim() : "";
    if (target === "") return { opened: 0, failed: [] };
    let saved;
    try {
      saved = this.store.forwards();
    } catch {
      return { opened: 0, failed: [] };
    }
    const wanted = saved.items.filter((entry) => entry.alias === target && entry.enabled && entry.autoStart === true);
    if (wanted.length === 0) return { opened: 0, failed: [] };
    const open = this.forwards.list();
    let opened = 0;
    const failed = [];
    for (const entry of wanted) {
      if (open.some((live) => live.id === entry.id)) continue;
      try {
        await this.openById(entry.id, { strict: true });
        opened += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failed.push({ id: entry.id, error: message });
      }
    }
    if (opened > 0) this.logger?.info?.(`ssh-workspace: restored ${opened} port forward(s) on ${target} after reconnecting`);
    return { opened, failed };
  }
  /**
   * Record that a listener disappeared on its own, so the panel can explain it.
   *
   * Wired to `ForwardManager`'s `onClosed`: a connection drop is the one case
   * where the stored intent stays "on" while no tunnel exists, and the user
   * needs to see why.
   *
   */
  noteClosed(entry, reason) {
    if (reason !== REASON_CONNECTION && reason !== REASON_DISPOSED) return;
    try {
      if (this.store.forwards().items.some((item) => item.id === entry.id)) {
        this.failures.set(entry.id, reason);
        this.failureDetails.delete(entry.id);
      }
    } catch {
    }
  }
  /**
   * Put the previous record back after a failed update and try to reopen it.
   *
   * @param {object} previous - the row as it was before the update.
   * @param {boolean} wasLive - whether its listener existed before the update.
   * @param {boolean} stored - whether the new record reached the store.
   * @param {Error} failure - the error that triggered the rollback.
   * @returns {Promise<Error>} the error to throw, carrying both outcomes.
   */
  async #oldConfigRestored(previous, wasLive, stored, failure) {
    let restored = true;
    let restoreError;
    if (stored) {
      try {
        this.store.putForward({ ...previous });
      } catch (error2) {
        restored = false;
        restoreError = error2 instanceof Error ? error2.message : String(error2);
      }
    }
    if (restored && (previous.enabled === true || wasLive)) {
      try {
        await this.openById(previous.id, { strict: true });
      } catch (error2) {
        restoreError = error2 instanceof Error ? error2.message : String(error2);
      }
    } else if (restored) {
      this.failures.delete(previous.id);
      this.failureDetails.delete(previous.id);
    }
    let message = failure instanceof Error ? failure.message : String(failure);
    if (!restored) message += `; the previous configuration could not be restored (${restoreError ?? "unknown error"})`;
    else if (restoreError !== void 0) message += `; the previous configuration was restored but its tunnel could not be reopened: ${restoreError}`;
    else message += "; the previous configuration was restored";
    const error = new Error(message);
    if (failure?.code !== void 0) error.code = failure.code;
    if (failure?.unpinned !== void 0) error.unpinned = failure.unpinned;
    error.cause = failure;
    error.forward = this.rowById(previous.id);
    error.restored = restored;
    error.rolledBack = true;
    if (restoreError !== void 0) error.restoreError = restoreError;
    return error;
  }
  /** One saved entry straight from the store, or undefined. */
  #savedEntry(id) {
    const target = typeof id === "string" ? id.trim() : "";
    if (target === "") return void 0;
    try {
      return this.store.forwards().items.find((entry) => entry.id === target);
    } catch {
      return void 0;
    }
  }
  /** One joined row, or a bare row when the store no longer holds it. */
  rowById(id) {
    return this.list().find((row) => row.id === String(id)) ?? { id: String(id), persisted: false, live: false };
  }
  /**
   * The raw failure recorded for one saved forward, when it exists.
   *
   * @param {string} id - the saved forward id.
   * @returns {Error|undefined} the recorded error object, not just its message.
   */
  failureOf(id) {
    return this.failureDetails.get(String(id));
  }
}
export {
  ForwardManager,
  ReverseForwardManager,
  SavedForwardManager,
  isExposedBind,
  joinForwards,
  normalizedHost,
  probeLocalPort,
  requirePort
};
