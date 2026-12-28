import { readFile, stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { requirePeer } from "../core/peers.js";
import { describeChain } from "../hosts/hosts.js";
import { Diagnostics, KINDS, maskText } from "../core/diagnostics.js";
import { HostStore, expandHome } from "../hosts/hosts.js";
import { isDetachedTarget, normalizeRemotePath, parseRemotePath } from "../core/protocol.js";
import { ReconnectScheduler } from "./reconnect.js";
import { enrichConnectError } from "./connect-errors.js";
import { probedTools } from "../report/capabilities.js";
import { isValidHostKeyType, shellQuote } from "../core/shared.js";
import { CommandAudit } from "./command-audit.js";
import { DEFAULTS, tuningOf, ftpCodeOf, isTransportLossError, channelExecOptions, runRemoteCommand, isAgentForwardingRefusal, hostKeyTypeOf, hostKeyFingerprint, hostKeyMismatchError, hostKeyUnpinnedError, markOutcomeUnknown, resolveAgentPath, agentIsReachable } from "./engine-helpers.js";
import { CommandAudit as CommandAudit2, AUDIT_ORIGINS } from "./command-audit.js";
import { AUDIT_CAPACITY, AUDIT_MAX_CAPACITY, AUDIT_MIN_CAPACITY } from "./audit-limits.js";
import { redactCommand } from "../core/diagnostics.js";
import { DEFAULTS as DEFAULTS2, ftpCodeOf as ftpCodeOf2, agentIsReachable as agentIsReachable2, isAgentForwardingRefusal as isAgentForwardingRefusal2, channelExecOptions as channelExecOptions2, isTransportLossError as isTransportLossError2, runRemoteCommand as runRemoteCommand2, tuningOf as tuningOf2, hostKeyTypeOf as hostKeyTypeOf2, hostKeyFingerprint as hostKeyFingerprint2, hostKeyMismatchError as hostKeyMismatchError2, hostKeyUnpinnedError as hostKeyUnpinnedError2, markOutcomeUnknown as markOutcomeUnknown2, resolveAgentPath as resolveAgentPath2 } from "./engine-helpers.js";
let SshClient;
let ssh2LoadError;
try {
  SshClient = requirePeer("ssh2", { kind: "dependency" }).Client;
} catch (error) {
  ssh2LoadError = error;
}
function createSshClient() {
  if (typeof SshClient !== "function") {
    throw ssh2LoadError ?? new Error("ssh-workspace: ssh2 is not available");
  }
  return new SshClient();
}
function openSftpChannel(client, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const error = new Error(`SFTP channel open timed out after ${timeoutMs} ms`);
      error.code = "SFTP_OPEN_TIMEOUT";
      reject(error);
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    try {
      client.sftp((error, sftp) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error !== void 0 && error !== null) reject(error);
        else resolve(sftp);
      });
    } catch (error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    }
  });
}
class SshWorkspaceEngine {
  /**
   * @param {object} [options.logger] - a Cordis logger, when available.
   * @param {object} [options.reconnect] - background-reconnect policy overrides, or `false` to disable background retry.
   * @param {number} [options.transferConcurrency] - parallel chunks per single-file transfer, clamped to 1–4 (default 1).
   */
  constructor(options = {}) {
    this.store = options.store ?? new HostStore();
    this.logger = options.logger;
    const rawTransferConcurrency = Number(options.transferConcurrency);
    this.tuning = {
      idleTimeoutMs: tuningOf(options.idleTimeoutMs, DEFAULTS.idleTimeoutMs),
      connectTimeoutMs: tuningOf(options.connectTimeoutMs, DEFAULTS.connectTimeoutMs),
      keepaliveIntervalMs: tuningOf(options.keepaliveIntervalMs, DEFAULTS.keepaliveIntervalMs),
      keepaliveCountMax: tuningOf(options.keepaliveCountMax, DEFAULTS.keepaliveCountMax),
      sweepIntervalMs: tuningOf(options.sweepIntervalMs, DEFAULTS.sweepIntervalMs),
      sftpOpenTimeoutMs: tuningOf(options.sftpOpenTimeoutMs, DEFAULTS.sftpOpenTimeoutMs),
      sftpOperationTimeoutMs: tuningOf(options.sftpOperationTimeoutMs, DEFAULTS.sftpOperationTimeoutMs),
      // One is the historical serial path; four is the hard parallel ceiling.
      transferConcurrency: Number.isFinite(rawTransferConcurrency) ? Math.min(4, Math.max(1, Math.floor(rawTransferConcurrency))) : 1
    };
    this.pool = /* @__PURE__ */ new Map();
    this.failures = /* @__PURE__ */ new Map();
    this.generations = /* @__PURE__ */ new Map();
    this.acquiring = /* @__PURE__ */ new Map();
    this.acquiringControls = /* @__PURE__ */ new Map();
    this.autoConnectPending = /* @__PURE__ */ new Set();
    this.keyCache = /* @__PURE__ */ new Map();
    this.capabilities = /* @__PURE__ */ new Map();
    this.environments = /* @__PURE__ */ new Map();
    this.fs = void 0;
    this.disabledWorkspaces = /* @__PURE__ */ new Set();
    this.disabledHosts = /* @__PURE__ */ new Set();
    this.hostAborts = /* @__PURE__ */ new Map();
    this.diagnostics = options.diagnostics ?? new Diagnostics();
    this.audit = options.audit ?? new CommandAudit();
    this.upstreamWorkarounds = [];
    this.seams = [];
    this.ownership = void 0;
    this.wantedChecks = [];
    this.keepAliveChecks = [];
    this.onReconnected = void 0;
    this.disposed = false;
    this.unpinnedHostKeys = /* @__PURE__ */ new Map();
    this.hostKeyEpochs = /* @__PURE__ */ new Map();
    try {
      for (const row of this.store.pendingHostKeys?.() ?? []) {
        this.unpinnedHostKeys.set(row.alias, {
          keyType: row.keyType,
          fingerprint: row.fingerprint,
          at: row.at ?? Date.now()
        });
      }
    } catch {
    }
    this.reconnector = options.reconnect === false ? void 0 : new ReconnectScheduler({
      attempt: (alias, signal) => {
        const existing = this.pool.get(alias);
        if (existing !== void 0 && existing.broken !== true) return existing;
        return this.#backgroundConnect(alias, signal);
      },
      isWanted: (alias) => this.#isWanted(alias),
      // The restore hook runs on the success path even when a foreground
      // operation healed the host and this attempt reused its record.
      // `reopenEnabled` is idempotent, so running it on every success is safe.
      onRestored: (alias) => {
        this.onReconnected?.(alias);
      },
      diagnostics: this.diagnostics,
      tuning: typeof options.reconnect === "object" && options.reconnect !== null ? options.reconnect : void 0,
      ...typeof options.reconnectClock === "function" ? { now: options.reconnectClock } : {}
    });
    this.sweeper = setInterval(() => {
      this.sweep();
    }, this.tuning.sweepIntervalMs);
    if (typeof this.sweeper.unref === "function") this.sweeper.unref();
  }
  /**
   * Whether the user switched this host off.
   * @param {string} alias - host alias.
   * @returns {boolean} true when the host is disabled.
   */
  isHostDisabled(alias) {
    return this.disabledHosts.has(alias);
  }
  /**
   * Mark one host as switched off (or back on) in the admission set; the
   * disabler that owns its resources tears them down and calls this.
   * @param {string} alias - host alias.
   * @param {boolean} disabled - true to refuse every operation.
   */
  setHostDisabled(alias, disabled) {
    if (disabled) this.disabledHosts.add(alias);
    else this.disabledHosts.delete(alias);
  }
  /** Seed the admission set, e.g. from the store at boot. @param {string[]} aliases - disabled hosts. */
  setDisabledHosts(aliases) {
    this.disabledHosts = new Set(aliases);
  }
  /**
   * Refuse an operation against a host the user switched off.
   * @param {string} alias - host alias.
   * @throws {Error} with code `HOST_DISABLED` when disabled.
   */
  assertHostEnabled(alias) {
    if (!this.isHostDisabled(alias)) return;
    const error = new Error(`host ${JSON.stringify(alias)} is switched off; switch it on before using it`);
    error.code = "HOST_DISABLED";
    throw error;
  }
  /** Abort every command/channel this engine opened for one host. @returns {number} how many were aborted. */
  abortHost(alias) {
    const set = this.hostAborts.get(alias);
    if (set === void 0) return 0;
    for (const controller of [...set]) {
      try {
        controller.abort(new Error(`host ${JSON.stringify(alias)} was switched off`));
      } catch {
      }
    }
    return set.size;
  }
  /**
   * Register one operation under its alias and combine the caller's signal with
   * the one the engine aborts on host switch-off.
   * @param {string} alias - host alias.
   * @param {AbortSignal} [external] - the caller's cancellation.
   * @returns {{signal: AbortSignal, end: Function}} the combined signal and release.
   */
  #beginHostOperation(alias, external) {
    this.assertHostEnabled(alias);
    const controller = new AbortController();
    const listeners = [];
    if (external !== void 0 && external !== null) {
      if (external.aborted === true) controller.abort(external.reason);
      else {
        const forward = () => controller.abort(external.reason);
        external.addEventListener?.("abort", forward, { once: true });
        listeners.push([external, forward]);
      }
    }
    let set = this.hostAborts.get(alias);
    if (set === void 0) {
      set = /* @__PURE__ */ new Set();
      this.hostAborts.set(alias, set);
    }
    set.add(controller);
    let ended = false;
    return {
      signal: controller.signal,
      end: () => {
        if (ended) return;
        ended = true;
        for (const [signal, listener] of listeners) signal.removeEventListener?.("abort", listener);
        const current = this.hostAborts.get(alias);
        if (current === void 0) return;
        current.delete(controller);
        if (current.size === 0) this.hostAborts.delete(alias);
      }
    };
  }
  attachFileSystem(fs) {
    this.fs = fs;
  }
  /** Take the detached-workspace set from the store. */
  setDisabledWorkspaces(workspacePaths) {
    this.disabledWorkspaces = new Set(workspacePaths);
    for (const path of this.disabledWorkspaces) this.fs?.invalidateWorkspace?.(path);
  }
  /** Mark one remote workspace detached, or lift the mark. */
  markWorkspaceDisabled(workspacePath, disabled) {
    const target = String(workspacePath);
    if (disabled === true) this.disabledWorkspaces.add(target);
    else this.disabledWorkspaces.delete(target);
    this.fs?.invalidateWorkspace?.(target);
  }
  /**
   * Whether a remote target lies inside a detached workspace. A path still
   * covered by another mounted root (nested workspace) is served, so the fence
   * applies only when no served root covers the path.
   * @returns {boolean} true when the target must be refused.
   */
  isDisabledTarget(alias, remotePath) {
    if (this.disabledWorkspaces.size === 0) return false;
    return isDetachedTarget(this.disabledWorkspaces, this.fs?.listRoots?.() ?? [], alias, remotePath);
  }
  /**
   * The host-key verifier for one alias as the connect path would install it.
   * Exposed as a seam because the trust decision lives in `#connect` and is
   * otherwise only reachable through a real ssh2 server.
   * @returns {(key: Buffer) => boolean} the verifier; a refusal records details on `overrides.state`.
   */
  verifierForTest(alias, overrides = {}) {
    const resolved = {
      alias,
      host: overrides.host ?? "example.invalid",
      port: overrides.port ?? 22,
      user: overrides.user ?? "tester"
    };
    return this.#makeHostKeyVerifier(resolved, overrides.state ?? { mismatch: void 0, unpinned: void 0 });
  }
  /** Hosts that were dialed but whose key has not been confirmed yet. */
  unpinnedHostKeyRows() {
    return [...this.unpinnedHostKeys.entries()].map(([alias, value]) => ({ alias, ...value }));
  }
  /**
   * Remember a first-contact fingerprint in memory AND in the store, so the
   * panel shows 「待确认指纹」 immediately and again after a restart. A store
   * write failure must never turn a refusal into a crash: the in-memory row
   * still serves this session.
   */
  #rememberPendingHostKey(alias, presented) {
    const at = Date.now();
    const row = { keyType: presented.keyType, fingerprint: presented.fingerprint, at };
    this.unpinnedHostKeys.set(alias, row);
    try {
      if (typeof this.store.rememberPendingHostKey === "function") {
        const written = this.store.rememberPendingHostKey(alias, row);
        if (written === void 0) {
          this.diagnostics.record(
            KINDS.degraded,
            `could not persist the pending host key for ${alias}: the store rejected ${row.keyType} ${row.fingerprint}`,
            { alias }
          );
        }
      }
    } catch (error) {
      this.diagnostics.record(
        KINDS.degraded,
        `could not persist the pending host key for ${alias}: ${error instanceof Error ? error.message : String(error)}`,
        { alias }
      );
    }
  }
  /**
   * Drop a pending first-contact fingerprint from memory and the store. Called
   * when the key is confirmed, mismatched, or the host key is forgotten.
   */
  #forgetPendingHostKey(alias) {
    const had = this.unpinnedHostKeys.delete(alias);
    if (!had) return;
    try {
      this.store.forgetPendingHostKey?.(alias);
    } catch (error) {
      this.diagnostics.record(
        KINDS.degraded,
        `could not clear the persisted pending host key for ${alias}: ${error instanceof Error ? error.message : String(error)}`,
        { alias }
      );
    }
  }
  /** The current trust-state generation for one alias. */
  #hostKeyEpochOf(alias) {
    return this.hostKeyEpochs.get(alias) ?? 0;
  }
  /** Invalidate in-flight fingerprint captures for one alias. */
  #bumpHostKeyEpoch(alias) {
    this.hostKeyEpochs.set(alias, this.#hostKeyEpochOf(alias) + 1);
  }
  /**
   * The pending fingerprint for one alias from memory or the persisted store.
   * Trust only ever confirms a key the server actually presented, so a missing
   * row is a refusal rather than a manual-entry path.
   * @returns {{keyType: string, fingerprint: string} | undefined} the pending key.
   */
  #pendingHostKeyFor(alias) {
    const memory = this.unpinnedHostKeys.get(alias);
    if (memory !== void 0) return { keyType: memory.keyType, fingerprint: memory.fingerprint };
    try {
      const stored = this.store.pendingHostKey?.(alias);
      if (stored !== void 0 && stored !== null) return { keyType: stored.keyType, fingerprint: stored.fingerprint };
    } catch (error) {
      this.diagnostics.record(
        KINDS.degraded,
        `could not read the pending host key for ${alias}: ${error instanceof Error ? error.message : String(error)}`,
        { alias }
      );
    }
    return void 0;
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
  trustHostKey(alias, presented) {
    if (typeof alias !== "string" || alias.trim() === "") {
      const error = new Error("alias is required");
      error.code = "HOST_KEY_INVALID";
      throw error;
    }
    const name = alias.trim();
    const keyType = presented?.keyType;
    const fingerprint = presented?.fingerprint;
    if (!isValidHostKeyType(keyType)) {
      const error = new Error(`invalid host key type ${JSON.stringify(keyType)}`);
      error.code = "HOST_KEY_INVALID";
      throw error;
    }
    if (typeof fingerprint !== "string" || !/^SHA256:[A-Za-z0-9+/]{43}$/u.test(fingerprint)) {
      const error = new Error(`invalid host key fingerprint ${JSON.stringify(fingerprint)}`);
      error.code = "HOST_KEY_INVALID";
      throw error;
    }
    const pending = this.#pendingHostKeyFor(name);
    if (pending === void 0) {
      const error = new Error(
        `host ${JSON.stringify(name)} has no pending host key to confirm; connect to the host first so its fingerprint can be shown`
      );
      error.code = "HOST_KEY_NOT_PENDING";
      this.diagnostics.record(KINDS.hostKey, `host key trust refused for ${name}: no pending fingerprint exists`, { alias: name });
      throw error;
    }
    if (pending.keyType !== keyType || pending.fingerprint !== fingerprint) {
      const error = new Error(
        `the host key offered for ${JSON.stringify(name)} (${keyType} ${fingerprint}) does not match the pending fingerprint (${pending.keyType} ${pending.fingerprint})`
      );
      error.code = "HOST_KEY_PENDING_MISMATCH";
      this.diagnostics.record(
        KINDS.hostKey,
        `host key trust refused for ${name}: the offered key does not match the pending fingerprint`,
        { alias: name }
      );
      throw error;
    }
    let host;
    let port;
    try {
      const resolved = this.store.resolve(name);
      if (typeof resolved?.host === "string" && resolved.host !== "") host = resolved.host;
      if (Number.isInteger(resolved?.port)) port = resolved.port;
    } catch (error) {
      this.diagnostics.record(
        KINDS.degraded,
        `pinned the host key for ${name} without a host/port: the alias could not be resolved (${error instanceof Error ? error.message : String(error)})`,
        { alias: name }
      );
    }
    this.store.rememberHostKey(name, {
      ...host === void 0 ? {} : { host },
      ...port === void 0 ? {} : { port },
      keyType,
      fingerprint
    });
    this.#bumpHostKeyEpoch(name);
    this.unpinnedHostKeys.delete(name);
    if (typeof this.store.forgetPendingHostKey === "function") {
      try {
        this.store.forgetPendingHostKey(name);
      } catch (error) {
        this.diagnostics.record(
          KINDS.degraded,
          `pinned the host key for ${name}, but could not clear the pending row: ${error instanceof Error ? error.message : String(error)}`,
          { alias: name }
        );
      }
    }
    this.diagnostics.record(KINDS.hostKey, `host key for ${name} pinned (${keyType} ${fingerprint})`, { alias: name });
    return { alias: name, keyType, fingerprint };
  }
  /**
   * Forget the recorded host key for one alias and drop any pending
   * first-contact fingerprint as well (the store removes both in one write;
   * the in-memory status row is cleared here).
   * @returns {boolean} whether any host-key record was removed.
   */
  forgetHostKey(alias) {
    const name = String(alias);
    this.#bumpHostKeyEpoch(name);
    const removed = this.store.forgetHostKey(name);
    this.unpinnedHostKeys.delete(alias);
    this.diagnostics.record(
      KINDS.hostKey,
      removed ? `host key for ${name} forgotten` : `host key for ${name} was already absent; nothing to forget`,
      { alias: name }
    );
    return removed;
  }
  /**
   * The last failed connect attempt per host, as `{alias, error}` rows sorted
   * by alias (stable status payload).
   * @returns {Array<{alias: string, error: string}>}
   */
  failureRows() {
    return [...this.failures.entries()].map(([alias, error]) => ({ alias, error: String(error) })).sort((left, right) => left.alias.localeCompare(right.alias));
  }
  /**
   * Record the fate of one upstream workaround where status and panel can serve
   * it (the workaround modules cannot reach the user through `ctx.logger`).
   * @param {string} id - stable workaround id (e.g. `UPSTREAM-1-…`).
   */
  noteUpstreamWorkaround(id, verdict) {
    const probe = String(verdict?.probe ?? "");
    this.upstreamWorkarounds.push({
      id: String(id),
      probe,
      detail: String(verdict?.detail ?? ""),
      at: Date.now()
    });
    if (probe === "fixed") {
      this.diagnostics.record(KINDS.upstream, `${id}: no longer needed — delete it (${verdict?.detail ?? ""})`);
    } else if (probe === "unprobeable") {
      this.diagnostics.record(KINDS.upstream, `${id}: cannot judge this Host, re-check after the next upgrade (${verdict?.detail ?? ""})`);
    }
  }
  /**
   * Record the fate of one Host seam takeover: `installed`, `absent` (the
   * composition does not mount that service) or `failed` (service present but
   * shape changed, so the feature silently is not installed). Only `failed`
   * records an event; the other two are normal startup.
   */
  noteSeam(id, state, detail) {
    const verdict = state === "installed" || state === "absent" ? state : "failed";
    this.seams.push({
      id: String(id),
      state: verdict,
      detail: String(detail ?? ""),
      at: Date.now()
    });
    if (verdict === "failed") {
      this.diagnostics.record(KINDS.seam, `${id}: not installed — ${String(detail ?? "the Host shape changed")}`);
    }
  }
  /**
   * The current connection generation for an alias. A generation counts
   * successful connects; consumers compare it to detect that the transport died
   * and whatever ran before the boundary may still be running on the host.
   */
  generationOf(alias) {
    const record = this.pool.get(alias);
    const generation = this.generations.get(alias) ?? 0;
    return {
      generation,
      connected: record !== void 0 && record.broken !== true,
      since: record?.createdAt,
      // An earlier generation is gone: report a new session, not continuity.
      previousLost: generation > 1 && (record === void 0 || record.broken === true)
    };
  }
  /**
   * A human sentence for one alias's generation state, shared by the status
   * tool and the panel so both say the same thing.
   */
  describeGeneration(alias) {
    const state = this.generationOf(alias);
    if (state.generation === 0) return "never connected in this session";
    if (state.connected) {
      return state.generation === 1 ? "connected (first generation)" : `connected (generation ${state.generation}); anything started before the reconnect may still be running on the host`;
    }
    return `generation ${state.generation} is gone; the next connection starts generation ${state.generation + 1}`;
  }
  /**
   * Refuse a target inside a detached workspace.
   * @throws {Error} when the target is inside a detached workspace.
   */
  assertNotDisabled(alias, remotePath) {
    if (!this.isDisabledTarget(alias, remotePath)) return;
    throw new Error(`cannot access ssh://${alias}${normalizeRemotePath(remotePath)}: the remote workspace is detached (re-enable it in the panel or with ssh_workspace_enable)`);
  }
  /** Drop every pooled connection and stop the sweeper. */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.sweeper);
    for (const alias of [...this.acquiringControls.keys()]) this.abortAcquire(alias);
    this.autoConnectPending?.clear?.();
    this.reconnector?.dispose();
    for (const [alias, record] of this.pool) this.closeRecord(alias, record);
    this.pool.clear();
  }
  /** Close connections idle beyond the configured threshold. */
  sweep() {
    const cutoff = Date.now() - this.tuning.idleTimeoutMs;
    for (const [alias, record] of [...this.pool]) {
      if (record.inFlight !== 0 || record.holds !== 0 || record.idleAt >= cutoff) continue;
      let keep = false;
      for (const check of this.keepAliveChecks) {
        try {
          if (check(alias) === true) {
            keep = true;
            break;
          }
        } catch {
        }
      }
      if (!keep) this.closeRecord(alias, record);
    }
  }
  /** Register one extra reason a pooled connection may bypass the idle sweep. */
  addKeepAliveCheck(check) {
    if (typeof check === "function") this.keepAliveChecks.push(check);
  }
  /**
   * Bind one main SFTP channel to its record. A channel error is reported and
   * treated as a transport loss; `end` / `close` only act while the record
   * still owns this exact channel, so an old close cannot hurt a replacement.
   */
  #attachSftpLifecycle(alias, record, sftp) {
    const drop = () => {
      if (record.sftp !== sftp) return;
      record.sftp = void 0;
      record.broken = true;
      this.closeRecord(alias, record);
    };
    sftp.on?.("error", (error) => {
      if (record.sftp !== sftp) return;
      const message = error instanceof Error ? error.message : String(error);
      this.diagnostics.record(KINDS.degraded, `SFTP channel error: ${message}`, { alias });
      drop();
    });
    sftp.on?.("end", drop);
    sftp.on?.("close", drop);
  }
  /** Close one pooled record, leaving any replacement record alone. */
  closeRecord(alias, record) {
    const wasLive = this.pool.get(alias) === record;
    if (wasLive) this.pool.delete(alias);
    this.capabilities.delete(alias);
    this.environments.delete(alias);
    if (wasLive && record.broken === true) {
      this.diagnostics.record(KINDS.disconnect, "connection closed after a transport error", { alias });
    }
    const sftp = record.sftp;
    const streamSftp = record.streamSftp;
    const transferSftp = record.transferSftp;
    record.sftp = void 0;
    record.streamSftp = void 0;
    record.transferSftp = void 0;
    try {
      sftp?.end?.();
    } catch {
    }
    try {
      streamSftp?.end?.();
    } catch {
    }
    try {
      transferSftp?.end?.();
    } catch {
    }
    try {
      record.client.end();
    } catch {
    }
    try {
      record.jumpChain?.close?.();
    } catch {
    }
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
  abortAcquire(alias) {
    const target = String(alias);
    const hadPending = this.acquiring.has(target) || this.autoConnectPending?.has(target) === true;
    this.autoConnectPending?.delete(target);
    this.acquiring.delete(target);
    const control = this.acquiringControls.get(target);
    this.acquiringControls.delete(target);
    if (control !== void 0) {
      clearTimeout(control.timer);
      try {
        control.controller.abort();
      } catch {
      }
    }
    return hadPending;
  }
  /** Drop the pooled connection because its configuration changed; next use reconnects. */
  forget(alias) {
    this.#bumpHostKeyEpoch(String(alias));
    this.abortAcquire(alias);
    this.reconnector?.cancel(alias, "the host entry changed or the connection was dropped on purpose");
    this.failures.delete(alias);
    const record = this.pool.get(alias);
    if (record !== void 0) this.closeRecord(alias, record);
  }
  /**
   * Whether anything on this host still needs its connection: a mounted root,
   * a held forward/stream, or a registered intent that outlives the socket.
   * @returns {boolean} true when a mounted root or held resource needs it.
   */
  #isWanted(alias) {
    for (const root of this.fs?.listRoots?.() ?? []) {
      if (parseRemotePath(root)?.alias === alias) return true;
    }
    for (const [, record] of this.pool) {
      if (record.alias === alias && (record.holds ?? 0) > 0) return true;
    }
    for (const check of this.wantedChecks) {
      try {
        if (check(alias) === true) return true;
      } catch {
      }
    }
    return false;
  }
  /** Register one extra reason a host may still need its connection. */
  addWantedCheck(check) {
    if (typeof check === "function") this.wantedChecks.push(check);
  }
  /**
   * One attempt made by the background loop. The descriptor is rebuilt from the
   * store each time so edits are picked up. A descriptor-level failure is
   * marked `fatal` to stop the loop; transport/auth failures stay retryable.
   */
  async #backgroundConnect(alias, signal) {
    try {
      await this.connectConfig(this.store.resolve(alias));
    } catch (error) {
      const fatal = error instanceof Error ? error : new Error(String(error));
      fatal.fatal = true;
      throw fatal;
    }
    const record = await this.acquire(alias, { background: true, signal });
    this.logger?.info?.(`ssh-workspace: reconnected to ${alias}`);
    return record;
  }
  /**
   * Build the ssh2 connect configuration for one host record.
   * @returns {Promise<object>} ssh2 `ConnectConfig`.
   * @throws {Error} when key auth names a missing or unreadable key.
   */
  async connectConfig(resolved) {
    const config = {
      host: resolved.host,
      port: resolved.port,
      username: resolved.user,
      readyTimeout: this.tuning.connectTimeoutMs,
      keepaliveInterval: this.tuning.keepaliveIntervalMs,
      keepaliveCountMax: this.tuning.keepaliveCountMax,
      tryKeyboard: true
    };
    if (resolved.compress === true) config.compress = true;
    const auth = resolved.auth ?? { kind: "agent" };
    if (auth.kind === "password") {
      if (typeof auth.password !== "string" || auth.password === "") {
        throw new Error(`host ${JSON.stringify(resolved.alias)} uses password auth but the store holds no password`);
      }
      config.password = auth.password;
    } else if (auth.kind === "agent") {
      const agentPath = resolveAgentPath(auth.agentPath);
      if (agentPath === void 0) {
        throw new Error(`host ${JSON.stringify(resolved.alias)} uses agent auth but no ssh-agent is available (set SSH_AUTH_SOCK or configure an agent path)`);
      }
      config.agent = agentPath;
    } else {
      const keyPath = expandHome(auth.keyPath ?? "");
      if (keyPath === "") {
        throw new Error(`host ${JSON.stringify(resolved.alias)}: private key not found at ${JSON.stringify(auth.keyPath ?? "(unset)")}`);
      }
      let info;
      try {
        info = await stat(keyPath);
      } catch (error) {
        if (error?.code === "ENOENT") {
          throw new Error(`host ${JSON.stringify(resolved.alias)}: private key not found at ${JSON.stringify(auth.keyPath ?? "(unset)")}`);
        }
        throw error;
      }
      const cached = this.keyCache.get(keyPath);
      if (cached !== void 0 && cached.mtimeMs === info.mtimeMs && cached.size === info.size && cached.ctimeMs === info.ctimeMs) {
        config.privateKey = cached.content;
      } else {
        const content = await readFile(keyPath, "utf8");
        this.keyCache.set(keyPath, { mtimeMs: info.mtimeMs, size: info.size, ctimeMs: info.ctimeMs, content });
        config.privateKey = content;
      }
      if (typeof auth.passphrase === "string" && auth.passphrase !== "") config.passphrase = auth.passphrase;
    }
    if (resolved.agentForward === true && config.agent === void 0) {
      const agentPath = resolveAgentPath();
      if (agentPath !== void 0) config.agent = agentPath;
    }
    return config;
  }
  /**
   * Host-key verifier: explicit first trust, then pin. A key with no record is
   * refused and reported for confirmation (nothing is written automatically);
   * after the user confirms it, only the same fingerprint passes, otherwise the
   * handshake fails with both fingerprints in the error.
   */
  #makeHostKeyVerifier(resolved, state) {
    return (key) => {
      const blob = Buffer.isBuffer(key) ? key : Buffer.from(String(key), "utf8");
      const keyType = hostKeyTypeOf(blob);
      const fingerprint = hostKeyFingerprint(blob);
      let recorded;
      try {
        recorded = this.store.knownHostKey(resolved.alias);
      } catch (error) {
        const failure = new Error(
          `host ${JSON.stringify(resolved.alias)}: the recorded host key could not be read, so the connection was refused (${error instanceof Error ? error.message : String(error)})`,
          { cause: error }
        );
        failure.fatal = true;
        state.error = failure;
        this.diagnostics.record(KINDS.degraded, failure.message, { alias: resolved.alias });
        return false;
      }
      if (recorded === void 0) {
        state.unpinned = { keyType, fingerprint };
        this.#rememberPendingHostKey(resolved.alias, { keyType, fingerprint });
        this.diagnostics.record(
          KINDS.degraded,
          `host key for ${resolved.alias} is not confirmed yet (${keyType} ${fingerprint}); confirm the fingerprint in the remote-workspace panel before connecting`,
          { alias: resolved.alias }
        );
        return false;
      }
      if (recorded.fingerprint === fingerprint) {
        this.#forgetPendingHostKey(resolved.alias);
        return true;
      }
      state.mismatch = { recorded, presented: { keyType, fingerprint } };
      this.#forgetPendingHostKey(resolved.alias);
      return false;
    };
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
  #makeProbeHostKeyVerifier(resolved, state, options = {}) {
    return (key) => {
      const blob = Buffer.isBuffer(key) ? key : Buffer.from(String(key), "utf8");
      const fingerprint = hostKeyFingerprint(blob);
      let recorded;
      try {
        recorded = this.store.knownHostKey(resolved.alias);
      } catch (error) {
        const failure = new Error(
          `host ${JSON.stringify(resolved.alias)}: the recorded host key could not be read, so the probe was refused (${error instanceof Error ? error.message : String(error)})`,
          { cause: error }
        );
        failure.fatal = true;
        state.error = failure;
        return false;
      }
      if (recorded === void 0) {
        if (options.refuseUnrecorded === true) {
          state.unpinned = { keyType: hostKeyTypeOf(blob), fingerprint };
          return false;
        }
        state.presented = { keyType: hostKeyTypeOf(blob), fingerprint };
        return true;
      }
      if (recorded.fingerprint === fingerprint) return true;
      state.mismatch = { recorded, presented: { keyType: hostKeyTypeOf(blob), fingerprint } };
      return false;
    };
  }
  /**
   * Connect configuration for a handshake-only probe. It carries no password,
   * private key, passphrase, agent or keyboard-interactive answer: a test must
   * never send credentials to a host whose key the user has not confirmed.
   * @param {object} resolved - the descriptor being probed.
   * @returns {object} ssh2 `ConnectConfig` limited to the handshake.
   */
  #probeConfig(resolved) {
    return {
      host: resolved.host,
      port: resolved.port,
      username: resolved.user,
      readyTimeout: this.tuning.connectTimeoutMs
    };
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
  async probeDescriptor(resolved) {
    this.assertHostEnabled(resolved?.alias);
    const epoch = this.#hostKeyEpochOf(resolved.alias);
    const config = this.#probeConfig(resolved);
    const hostKey = { mismatch: void 0, unpinned: void 0, presented: void 0 };
    config.hostVerifier = this.#makeProbeHostKeyVerifier(resolved, hostKey);
    const chain = await this.#openJumpChain(resolved, void 0, { probe: true });
    if (chain.sock !== void 0) config.sock = chain.sock;
    const started = Date.now();
    try {
      const client = await this.#dial(config, resolved, hostKey, void 0, { handshakeOnly: true });
      const durationMs = Date.now() - started;
      try {
        client.destroy();
      } catch {
      }
      if (hostKey.presented !== void 0) {
        this.#rememberProbedHostKey(resolved, epoch, hostKey.presented);
      }
      return { durationMs };
    } finally {
      try {
        chain.close?.();
      } catch {
      }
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
  #rememberProbedHostKey(resolved, epoch, presented) {
    let current;
    try {
      current = this.store.resolve(resolved.alias);
    } catch {
      return;
    }
    if (current.host !== resolved.host || current.port !== resolved.port) {
      this.diagnostics.record(
        KINDS.hostKey,
        `discarded the probed host key for ${resolved.alias} (${presented.keyType} ${presented.fingerprint}): the host address changed while the test was in flight`,
        { alias: resolved.alias }
      );
      return;
    }
    const stale = this.#captureStaleReason(resolved, epoch);
    if (stale !== void 0) {
      this.diagnostics.record(
        KINDS.hostKey,
        `discarded the probed host key for ${resolved.alias} (${presented.keyType} ${presented.fingerprint}): ${stale}`,
        { alias: resolved.alias }
      );
      return;
    }
    this.#rememberPendingHostKey(resolved.alias, presented);
  }
  /**
   * Why a fingerprint capture that started before the host state changed must
   * not write its pending row any more. A user who confirmed the key (or
   * deleted/edited/switched off the host) while the dial was in flight must not
   * see the stale fingerprint reappear as unconfirmed.
   * @returns {string | undefined} the reason to discard, or undefined when write is still valid.
   */
  #captureStaleReason(resolved, epoch) {
    const alias = resolved.alias;
    if (this.disposed) return "the engine was disposed while the fingerprint capture was in flight";
    if (this.#hostKeyEpochOf(alias) !== epoch) {
      return "the host key was trusted, forgotten or the host was edited while the fingerprint capture was in flight";
    }
    if (this.isHostDisabled(alias)) return "the host was switched off while the fingerprint capture was in flight";
    let known;
    try {
      known = this.store.knownHostKey(alias);
    } catch (error) {
      return `the recorded host key could not be read (${error instanceof Error ? error.message : String(error)})`;
    }
    if (known !== void 0) return "the host key was recorded while the fingerprint capture was in flight";
    let current;
    try {
      current = this.store.resolve(alias);
    } catch (error) {
      return `the host no longer resolves (${error instanceof Error ? error.message : String(error)})`;
    }
    if (current.host !== resolved.host || current.port !== resolved.port) {
      return "the host address changed while the fingerprint capture was in flight";
    }
    return void 0;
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
  async captureHostKey(resolved) {
    this.assertHostEnabled(resolved?.alias);
    const epoch = this.#hostKeyEpochOf(resolved.alias);
    let recorded;
    try {
      recorded = this.store.knownHostKey(resolved.alias);
    } catch (error) {
      return { unreachable: error instanceof Error ? error.message : String(error) };
    }
    if (recorded !== void 0) {
      this.#forgetPendingHostKey(resolved.alias);
      return { recorded: true };
    }
    const config = {
      host: resolved.host,
      port: resolved.port,
      username: resolved.user,
      readyTimeout: this.tuning.connectTimeoutMs,
      tryKeyboard: true
    };
    const hostKey = { mismatch: void 0, unpinned: void 0 };
    config.hostVerifier = (key) => {
      const blob = Buffer.isBuffer(key) ? key : Buffer.from(String(key), "utf8");
      hostKey.unpinned = { keyType: hostKeyTypeOf(blob), fingerprint: hostKeyFingerprint(blob) };
      return false;
    };
    let chain;
    try {
      chain = await this.#openJumpChain(resolved);
    } catch (error) {
      return { unreachable: error instanceof Error ? error.message : String(error) };
    }
    if (chain.sock !== void 0) config.sock = chain.sock;
    try {
      await this.#dial(config, resolved, hostKey);
      return { unreachable: "the server presented no host key" };
    } catch (error) {
      if (error?.code === "hostKeyUnpinned" && hostKey.unpinned !== void 0) {
        const stale = this.#captureStaleReason(resolved, epoch);
        if (stale !== void 0) {
          this.diagnostics.record(
            KINDS.degraded,
            `discarded the captured host key for ${resolved.alias} (${hostKey.unpinned.keyType} ${hostKey.unpinned.fingerprint}): ${stale}`,
            { alias: resolved.alias }
          );
          return { discarded: stale };
        }
        this.#rememberPendingHostKey(resolved.alias, hostKey.unpinned);
        return { pending: { keyType: hostKey.unpinned.keyType, fingerprint: hostKey.unpinned.fingerprint } };
      }
      if (error?.code === "hostKeyMismatch" && error.mismatch !== void 0) {
        return { mismatch: error.mismatch };
      }
      return { unreachable: error instanceof Error ? error.message : String(error) };
    } finally {
      try {
        chain.close?.();
      } catch {
      }
    }
  }
  /**
   * Connect (or reuse) the pooled connection for an alias.
   * @param {boolean} [options.background] - this call is the reconnect loop.
   */
  async acquire(alias, options = {}) {
    if (this.disposed) throw new Error("ssh-workspace engine is disposed");
    options.signal?.throwIfAborted?.();
    this.assertHostEnabled(alias);
    const existing = this.pool.get(alias);
    if (existing !== void 0 && !existing.broken) {
      if (existing.configStamp !== void 0 && existing.configStamp !== this.store.configStamp()) {
        this.diagnostics.record(
          KINDS.disconnect,
          "connection closed because the SSH config changed on disk; the next operation reconnects with the new settings",
          { alias }
        );
        this.closeRecord(alias, existing);
      } else {
        return existing;
      }
    } else if (existing !== void 0) {
      this.closeRecord(alias, existing);
    }
    const pending = this.acquiring.get(alias);
    if (pending !== void 0) return await this.#joinAcquire(pending, options.signal);
    const { controller, timer, forwardAbort } = this.#acquireController(alias, options.signal);
    const task = this.#connect(alias, controller.signal);
    this.acquiring.set(alias, task);
    this.acquiringControls.set(alias, { controller, timer });
    try {
      return await task;
    } catch (error) {
      this.#acquireFailed(alias, error, options.background === true);
      throw error;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener?.("abort", forwardAbort);
      if (this.acquiring.get(alias) === task) this.acquiring.delete(alias);
      if (this.acquiringControls.get(alias)?.controller === controller) this.acquiringControls.delete(alias);
    }
  }
  /** Await an existing in-flight acquire while still honouring this caller's abort signal. */
  async #joinAcquire(pending, signal) {
    if (signal === void 0 || typeof signal.addEventListener !== "function") return await pending;
    return await new Promise((resolve, reject) => {
      const onAbort = () => {
        signal.removeEventListener("abort", onAbort);
        reject(signal.reason ?? Object.assign(new Error("connection attempt aborted"), { name: "AbortError" }));
      };
      if (signal.aborted === true) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      pending.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        }
      );
    });
  }
  /** Build the engine-owned controller and overall deadline for one fresh acquire task. */
  #acquireController(alias, externalSignal) {
    const controller = new AbortController();
    const forwardAbort = () => {
      controller.abort(externalSignal?.reason);
    };
    if (externalSignal !== void 0) {
      if (externalSignal.aborted === true) forwardAbort();
      else externalSignal.addEventListener?.("abort", forwardAbort, { once: true });
    }
    const budgetMs = Math.max(this.tuning.connectTimeoutMs * 4, 6e4);
    const timer = setTimeout(() => {
      const timeout = new Error(`connection attempt to ${JSON.stringify(alias)} timed out after ${budgetMs} ms`);
      timeout.code = "ETIMEDOUT";
      controller.abort(timeout);
    }, budgetMs);
    if (typeof timer.unref === "function") timer.unref();
    return { controller, timer, forwardAbort };
  }
  /** Record a real acquire failure (never a deliberate abort) and arm background recovery. */
  #acquireFailed(alias, error, background) {
    if (error?.name === "AbortError") return;
    this.failures.set(alias, error instanceof Error ? error.message : String(error));
    if (background) return;
    const kind = typeof error?.kind === "string" ? error.kind : "unknown";
    const headline = String(error instanceof Error ? error.message : error).split("\n")[0];
    this.diagnostics.record(KINDS.connectFailed, `connect failed (${kind}): ${headline}`, { alias });
    if (this.reconnector !== void 0 && error?.fatal !== true) {
      this.reconnector.noteLost(alias, error instanceof Error ? error.message : String(error));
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
  #dial(config, resolved, hostKey, signal, options = {}) {
    return new Promise((resolve, reject) => {
      const candidate = createSshClient();
      let settled = false;
      const handshakeOnly = options.handshakeOnly === true;
      const detachAbort = () => signal?.removeEventListener?.("abort", onAbort);
      const fail = (error) => {
        if (settled) return;
        settled = true;
        detachAbort();
        try {
          candidate.destroy();
        } catch {
        }
        if (hostKey.error !== void 0) {
          reject(hostKey.error);
          return;
        }
        if (hostKey.unpinned !== void 0) {
          reject(hostKeyUnpinnedError(resolved.alias, resolved, hostKey.unpinned, error));
          return;
        }
        if (hostKey.mismatch !== void 0) {
          reject(hostKeyMismatchError(resolved.alias, resolved, hostKey.mismatch, error));
          return;
        }
        if (error?.name === "AbortError") {
          reject(error);
          return;
        }
        reject(enrichConnectError(resolved.alias, resolved, error, this.tuning.connectTimeoutMs));
      };
      const onAbort = () => {
        if (signal?.reason instanceof Error) {
          fail(signal.reason);
          return;
        }
        const aborted = new Error(`connection attempt to ${JSON.stringify(resolved.alias)} was aborted`);
        aborted.name = "AbortError";
        fail(aborted);
      };
      if (signal?.aborted === true) {
        onAbort();
        return;
      }
      signal?.addEventListener?.("abort", onAbort, { once: true });
      if (handshakeOnly) {
        candidate.once("handshake", () => {
          if (settled) return;
          settled = true;
          detachAbort();
          try {
            candidate.destroy();
          } catch {
          }
          resolve(candidate);
        });
      }
      candidate.once("ready", () => {
        if (settled) return;
        settled = true;
        detachAbort();
        resolve(candidate);
      });
      if (!handshakeOnly) {
        candidate.on("keyboard-interactive", (name, instructions, lang, prompts, finish) => {
          if (config.password !== void 0 && prompts.length > 0 && prompts.every((prompt) => /password/iu.test(prompt.prompt))) {
            finish(prompts.map(() => config.password));
            return;
          }
          fail(new Error(`authentication failed (keyboard-interactive): ${prompts.map((prompt) => prompt.prompt.trim()).join(", ") || "unsupported challenge"}`));
        });
      }
      candidate.on("error", fail);
      try {
        candidate.connect(config);
      } catch (error) {
        fail(error);
      }
    });
  }
  /** Establish one new connection plus its SFTP channel. */
  async #connect(alias, signal) {
    signal?.throwIfAborted?.();
    const resolved = this.store.resolve(alias);
    const config = await this.connectConfig(resolved);
    const chain = await this.#openJumpChain(resolved, signal);
    let client;
    try {
      if (config.agent !== void 0 && resolved.auth?.kind !== "agent") {
        if (!await agentIsReachable(config.agent)) {
          config.agent = void 0;
          this.logger?.info?.(`ssh-workspace: ${alias} asks for agent forwarding but no agent is reachable; commands run without it`);
        }
      }
      if (chain.sock !== void 0) config.sock = chain.sock;
      const hostKey = { mismatch: void 0, unpinned: void 0 };
      config.hostVerifier = this.#makeHostKeyVerifier(resolved, hostKey);
      client = await this.#dial(config, resolved, hostKey, signal);
    } catch (error) {
      try {
        chain.close();
      } catch {
      }
      throw error;
    }
    this.generations.set(alias, (this.generations.get(alias) ?? 0) + 1);
    const record = {
      alias,
      client,
      sftp: void 0,
      streamSftp: void 0,
      transferSftp: void 0,
      idleAt: Date.now(),
      inFlight: 0,
      holds: 0,
      broken: false,
      jumpChain: chain,
      generation: this.generations.get(alias),
      createdAt: Date.now(),
      agentForward: resolved.agentForward === true,
      // Stamp taken after `resolve()` so a file changing between the two steps
      // cannot leave the record believing it is current.
      configStamp: this.store.configStamp()
    };
    client.on("error", () => {
      record.broken = true;
    });
    client.on("close", () => {
      record.broken = true;
      if (this.pool.get(alias) !== record) return;
      this.reconnector?.noteLost(alias, "transport lost");
    });
    try {
      record.sftp = await openSftpChannel(client, this.tuning.sftpOpenTimeoutMs);
      record.sftp.dshSshWorkspaceOperationTimeoutMs = this.tuning.sftpOperationTimeoutMs;
      this.#attachSftpLifecycle(alias, record, record.sftp);
    } catch (error) {
      this.closeRecord(alias, record);
      const detail = error instanceof Error ? error.message : String(error);
      const wrapped = error?.code === "SFTP_OPEN_TIMEOUT" ? new Error(`host ${JSON.stringify(alias)}: ${detail}. The SSH connection itself worked, but the server did not answer the SFTP subsystem request in time`) : new Error(`host ${JSON.stringify(alias)}: could not open an SFTP channel: ${detail}. The SSH connection itself worked, so the server most likely does not enable the sftp subsystem — check "Subsystem sftp" (e.g. internal-sftp) in the host's sshd_config`);
      if (typeof error?.code === "string") wrapped.code = error.code;
      throw wrapped;
    }
    this.pool.set(alias, record);
    this.failures.delete(alias);
    this.reconnector?.noteConnected(alias);
    try {
      this.store.entryStore?.noteHostUsed?.(alias);
    } catch {
    }
    this.logger?.info?.(`ssh-workspace: connected to ${alias} (${resolved.user}@${resolved.host}:${resolved.port})`);
    const route = chain.hops.length === 0 ? "" : ` via ${chain.hops.map((hop) => `${hop.alias === hop.host ? "" : `${hop.alias} = `}${hop.host}:${hop.port}`).join(" → ")}`;
    this.diagnostics.record(
      KINDS.connect,
      `connected to ${resolved.user}@${resolved.host}:${resolved.port}${route}`,
      { alias }
    );
    return record;
  }
  /**
   * Build the jump chain for one descriptor, returning the stream to dial on.
   * Each hop authenticates and pins its own host key under its own alias; a hop
   * with a changed key is refused even if the target's key is fine. Credentials
   * are never reused across hops. Every hop is resolved before dialing so a bad
   * hop does not leave authenticated sessions behind.
   */
  async #openJumpChain(resolved, signal, options = {}) {
    signal?.throwIfAborted?.();
    const probe = options?.probe === true;
    const chain = resolved.jump;
    if (chain?.kind !== "chain" || chain.hops.length === 0) {
      return { hops: [], description: "direct connection", close: () => {
      } };
    }
    const plan = [];
    for (const hop of chain.hops) {
      plan.push(this.#resolveJumpHop(hop, chain));
    }
    const opened = [];
    let sock;
    const closeAll = () => {
      for (const hop of [...opened].reverse()) {
        try {
          hop.client.end();
        } catch {
        }
      }
    };
    try {
      for (let index = 0; index < plan.length; index += 1) {
        signal?.throwIfAborted?.();
        const hop = plan[index];
        const hopConfig = await this.connectConfig(hop);
        signal?.throwIfAborted?.();
        if (sock !== void 0) hopConfig.sock = sock;
        const hopKeyState = { mismatch: void 0, unpinned: void 0 };
        hopConfig.hostVerifier = probe ? this.#makeProbeHostKeyVerifier({ ...hop }, hopKeyState, { refuseUnrecorded: true }) : this.#makeHostKeyVerifier({ ...hop }, hopKeyState);
        const hopClient = await this.#dialJumpHop(hop, hopConfig, hopKeyState, signal, probe);
        opened.push({ client: hopClient, alias: hop.alias, host: hop.host, port: hop.port, user: hop.user });
        if (!probe) {
          this.diagnostics.record(
            KINDS.connect,
            `jump hop ${hop.alias} connected (${hop.user}@${hop.host}:${hop.port})`,
            { alias: resolved.alias }
          );
        }
        const next = index + 1 < plan.length ? { host: plan[index + 1].host, port: plan[index + 1].port } : { host: resolved.host, port: resolved.port };
        sock = await this.#openJumpTunnel(hopClient, hop, next, signal);
      }
      return {
        sock,
        // Each hop reports the alias the user wrote plus its resolved address:
        // the alias alone loses the dialed port.
        hops: opened.map((entry) => ({
          alias: entry.alias,
          host: entry.host,
          port: entry.port,
          user: entry.user
        })),
        description: describeChain(chain),
        close: () => {
          try {
            sock?.destroy?.();
          } catch {
          }
          closeAll();
        }
      };
    } catch (error) {
      try {
        sock?.destroy?.();
      } catch {
      }
      for (const hop of [...opened].reverse()) {
        try {
          hop.client.destroy();
        } catch {
        }
      }
      throw error;
    }
  }
  /**
   * Handshake one bastion client. Besides ssh2's `readyTimeout`, honours the
   * caller's `signal` and a premature socket close so a dead hop cannot leave
   * `#openJumpChain` (and therefore `engine.acquiring`) pending.
   */
  async #dialJumpHop(hop, hopConfig, hopKeyState, signal, probe) {
    return new Promise((resolve, reject) => {
      const candidate = createSshClient();
      let settled = false;
      const onAbort = () => {
        const error = new Error(`jump hop ${JSON.stringify(hop.alias)} connection aborted`);
        error.name = "AbortError";
        fail(error);
      };
      const cleanup = () => {
        signal?.removeEventListener?.("abort", onAbort);
      };
      const fail = (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          candidate.destroy();
        } catch {
        }
        if (hopKeyState.error !== void 0) {
          reject(hopKeyState.error);
          return;
        }
        if (hopKeyState.unpinned !== void 0) {
          if (probe) {
            this.#rememberPendingHostKey(hop.alias, hopKeyState.unpinned);
          }
          reject(hostKeyUnpinnedError(hop.alias, hop, hopKeyState.unpinned, error));
          return;
        }
        if (hopKeyState.mismatch !== void 0) {
          reject(hostKeyMismatchError(hop.alias, hop, hopKeyState.mismatch, error));
          return;
        }
        reject(error instanceof Error ? error : new Error(String(error)));
      };
      if (signal?.aborted === true) {
        onAbort();
        return;
      }
      signal?.addEventListener?.("abort", onAbort, { once: true });
      candidate.once("ready", () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(candidate);
      });
      candidate.once("close", () => {
        if (!settled) fail(new Error(`jump hop ${JSON.stringify(hop.alias)} closed before handshake completed`));
      });
      candidate.on("keyboard-interactive", (name, instructions, lang, prompts, finish) => {
        if (hopConfig.password !== void 0 && prompts.length > 0 && prompts.every((prompt) => /password/iu.test(prompt.prompt))) {
          finish(prompts.map(() => hopConfig.password));
          return;
        }
        fail(new Error(`authentication to jump hop ${JSON.stringify(hop.alias)} failed (keyboard-interactive): ${prompts.map((prompt) => prompt.prompt.trim()).join(", ") || "unsupported challenge"}`));
      });
      candidate.on("error", (error) => {
        if (settled) this.logger?.warn?.(`ssh-workspace: jump hop ${hop.alias} errored: ${error.message ?? String(error)}`);
        else fail(error);
      });
      try {
        candidate.connect(hopConfig);
      } catch (error) {
        fail(error);
      }
    });
  }
  /**
   * Open one `direct-tcpip` tunnel with a deadline, abort handling and hop-drop
   * detection. ssh2 gives `forwardOut` no timeout of its own: a bastion that
   * stalls on the channel-open request (or drops without answering it) used to
   * hang the whole `acquire` forever, pinning the host in "connecting".
   */
  async #openJumpTunnel(hopClient, hop, next, signal) {
    const timeoutMs = this.tuning.connectTimeoutMs;
    return new Promise((resolve, reject) => {
      let settled = false;
      const label = `jump hop ${JSON.stringify(hop.alias)} could not open a channel to ${next.host}:${next.port}`;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener?.("abort", onAbort);
        hopClient.removeListener("close", onClose);
        hopClient.removeListener("error", onError);
      };
      const fail = (detail, code) => {
        if (settled) return;
        settled = true;
        cleanup();
        const error = new Error(`${label}: ${detail}`);
        if (code !== void 0) {
          error.code = code;
          if (code === "ABORT_ERR") error.name = "AbortError";
        }
        reject(error);
      };
      const onAbort = () => {
        const reason = signal?.reason;
        if (reason instanceof Error && reason.name !== "AbortError") {
          if (settled) return;
          settled = true;
          cleanup();
          reject(reason);
          return;
        }
        fail("aborted", "ABORT_ERR");
      };
      const onClose = () => fail("the hop connection closed before the tunnel opened");
      const onError = () => {
      };
      const timer = setTimeout(() => {
        fail(`timed out after ${timeoutMs} ms waiting for the bastion's channel-open answer`);
      }, timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
      if (signal?.aborted === true) {
        onAbort();
        return;
      }
      signal?.addEventListener?.("abort", onAbort, { once: true });
      hopClient.once("close", onClose);
      hopClient.once("error", onError);
      try {
        hopClient.forwardOut("127.0.0.1", 0, next.host, next.port, (error, stream) => {
          if (settled) {
            try {
              stream?.destroy?.();
            } catch {
            }
            return;
          }
          if (error !== void 0 && error !== null) {
            fail(error.message ?? String(error));
          } else {
            settled = true;
            cleanup();
            resolve(stream);
          }
        });
      } catch (error) {
        fail(error?.message ?? String(error));
      }
    });
  }
  /**
   * Resolve one parsed hop to the descriptor `#openJumpChain` will dial.
   *
   * Registered hosts keep their stored auth and host key. A custom hop absent
   * from the store and `~/.ssh/config` has no credentials to inherit, so it is
   * dialed with SSH Agent auth only using the explicit `user` (`user@host`, port
   * defaulting to 22): a missing user is refused rather than guessed.
   */
  #resolveJumpHop(hop, chain) {
    let hopResolved;
    try {
      hopResolved = this.store.resolve(hop.host);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/^unknown SSH host /u.test(message)) {
        throw new Error(`ProxyJump hop ${JSON.stringify(hop.host)} (${describeChain(chain)}): ${message}`);
      }
      const token = `${hop.user === void 0 ? "" : `${hop.user}@`}${hop.host}${hop.port === void 0 ? "" : `:${hop.port}`}`;
      if (hop.user === void 0) {
        throw new Error(`ProxyJump hop ${JSON.stringify(token)} (${describeChain(chain)}) is not registered in the host store or ~/.ssh/config; custom hops need an explicit user (user@host or user@host:port) and use SSH Agent auth only (create a host entry for password or key auth)`);
      }
      const port = hop.port ?? 22;
      return {
        alias: `${hop.host}:${port}`,
        host: hop.host,
        port,
        user: hop.user,
        auth: { kind: "agent" },
        source: "jump-custom"
      };
    }
    return {
      ...hopResolved,
      // `user@` / `:port` in the chain override the resolved entry.
      ...hop.user === void 0 ? {} : { user: hop.user },
      ...hop.port === void 0 ? {} : { port: hop.port }
    };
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
  async withSftp(alias, operation, options = {}) {
    const replayable = options.kind !== "write";
    if (options.lane !== void 0 && options.lane !== "control" && options.lane !== "transfer") {
      throw new Error(`unknown SFTP lane ${JSON.stringify(options.lane)}; expected "control" or "transfer"`);
    }
    const lane = options.lane === "transfer" ? "transfer" : "control";
    let lastError;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const record = await this.acquire(alias);
      record.idleAt = Date.now();
      record.inFlight += 1;
      try {
        const sftp = lane === "transfer" ? await this.transferChannel(record) : record.sftp;
        return await operation(sftp, record);
      } catch (error) {
        lastError = error;
        if (!record.broken) throw error;
        this.closeRecord(alias, record);
        if (!replayable) {
          this.diagnostics.record(KINDS.disconnect, `connection lost during a write; the remote outcome is unknown: ${error instanceof Error ? error.message : String(error)}`, { alias });
          throw markOutcomeUnknown(error);
        }
        this.diagnostics.record(KINDS.reconnect, `reconnecting after a transport error: ${error instanceof Error ? error.message : String(error)}`, { alias });
      } finally {
        record.inFlight -= 1;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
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
  async transferChannel(record) {
    if (record.transferSftp !== void 0) return record.transferSftp;
    let opening = record.transferOpening;
    if (opening === void 0) {
      opening = openSftpChannel(record.client, this.tuning.sftpOpenTimeoutMs);
      record.transferOpening = opening;
    }
    let channel;
    try {
      channel = await opening;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.diagnostics.record(KINDS.degraded, `transfer channel unavailable: ${reason}`, { alias: record.alias });
      const wrapped = new Error(`host ${JSON.stringify(record.alias)}: could not open the transfer SFTP channel: ${reason}`);
      if (typeof error?.code === "string") wrapped.code = error.code;
      throw wrapped;
    } finally {
      if (record.transferOpening === opening) record.transferOpening = void 0;
    }
    if (record.broken || this.pool.get(record.alias) !== record) {
      try {
        channel.end?.();
      } catch {
      }
      throw new Error(`host ${JSON.stringify(record.alias)}: the connection closed while the transfer SFTP channel was opening`);
    }
    channel.dshSshWorkspaceOperationTimeoutMs = this.tuning.sftpOperationTimeoutMs;
    const drop = () => {
      if (record.transferSftp !== channel) return;
      record.transferSftp = void 0;
      record.broken = true;
      this.closeRecord(record.alias, record);
    };
    channel.on?.("error", (error) => {
      if (record.transferSftp !== channel) return;
      const message = error instanceof Error ? error.message : String(error);
      this.diagnostics.record(KINDS.degraded, `SFTP transfer channel error: ${message}`, { alias: record.alias });
      drop();
    });
    channel.on?.("end", drop);
    channel.on?.("close", () => {
      if (record.transferSftp !== channel) return;
      this.diagnostics.record(KINDS.degraded, "SFTP transfer channel closed unexpectedly", { alias: record.alias });
      drop();
    });
    record.transferSftp = channel;
    return channel;
  }
  /**
   * The record's dedicated SFTP channel for streaming reads, opened lazily. A
   * failing open degrades to the shared channel; a stream channel that closes is
   * dropped so the next reader reopens it.
   */
  async streamChannel(record) {
    if (record.streamSftp !== void 0) return record.streamSftp;
    let opening = record.streamOpening;
    if (opening === void 0) {
      opening = openSftpChannel(record.client, this.tuning.sftpOpenTimeoutMs);
      record.streamOpening = opening;
    }
    let channel;
    try {
      channel = await opening;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.diagnostics.record(KINDS.degraded, `stream channel unavailable; large reads share the main SFTP channel: ${reason}`, { alias: record.alias });
      return record.sftp;
    } finally {
      if (record.streamOpening === opening) record.streamOpening = void 0;
    }
    channel.dshSshWorkspaceOperationTimeoutMs = this.tuning.sftpOperationTimeoutMs;
    const forget = () => {
      if (record.streamSftp === channel) record.streamSftp = void 0;
    };
    channel.on?.("close", forget);
    channel.on?.("error", (error) => {
      forget();
      const reason = error instanceof Error ? error.message : String(error);
      this.diagnostics.record(KINDS.degraded, `stream channel error; large reads share the main SFTP channel: ${reason}`, { alias: record.alias });
      try {
        channel.end?.();
      } catch {
      }
    });
    record.streamSftp = channel;
    return channel;
  }
  /**
   * Remote paths usable as writable scratch space for atomic publication;
   * `/tmp` matches the local backend's writable-root policy.
   */
  static get stagingRoot() {
    return "/tmp";
  }
  /**
   * Probe which optional remote tools a host has, plus its environment facts
   * (shell, locale, disk, inotify limit) in one round trip. Interpretation lives
   * in `capabilities.js`; the probe never throws and never caches an all-unknown
   * result. Output is matched by line prefix so paths or locale text cannot
   * produce false positives.
   * @param {AbortSignal} [options.signal] - caller cancellation.
   */
  async probeCapabilities(alias, options = {}) {
    const cached = this.capabilities.get(alias);
    if (cached !== void 0 && options.refresh !== true) return cached;
    const result = {};
    for (const tool of probedTools()) result[tool] = void 0;
    const toolSweep = probedTools().map((tool) => `command -v ${tool} >/dev/null 2>&1 && printf 'dsh-tool:%s\\n' ${tool}`).join("; ");
    const script = [
      "set +e",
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
      `printf 'dsh-probe-done\\n'`
    ].join("; ");
    try {
      const outcome = await this.exec(alias, script, { timeoutMs: 15e3, signal: options.signal, replay: "safe", origin: "probe" });
      if (outcome.success !== true && outcome.exitCode !== 0) return result;
      if (!outcome.stdout.includes("dsh-probe-done")) return result;
      const lines = outcome.stdout.split(/\r?\n/u);
      const present = /* @__PURE__ */ new Set();
      const environment = {};
      for (const line of lines) {
        if (line.startsWith("dsh-tool:")) {
          present.add(line.slice("dsh-tool:".length).trim());
          continue;
        }
        if (!line.startsWith("dsh-env:")) continue;
        const rest = line.slice("dsh-env:".length);
        const separator = rest.indexOf(":");
        if (separator < 0) continue;
        const key = rest.slice(0, separator);
        const value = rest.slice(separator + 1).trim();
        if (value === "") continue;
        if (key === "tar") {
          environment.tar = value;
          continue;
        }
        if (key === "shell" || key === "locale") environment[key] = value;
        else if (key === "disk" || key === "watch") {
          const parsed = Number.parseInt(value, 10);
          if (Number.isFinite(parsed)) environment[key === "disk" ? "diskFreeKb" : "inotifyWatches"] = parsed;
        }
      }
      for (const tool of probedTools()) result[tool] = present.has(tool);
      if (result.tar === true && !/\b(GNU tar|bsdtar)\b/iu.test(String(environment.tar ?? ""))) result.tar = false;
      this.capabilities.set(alias, result);
      this.environments.set(alias, environment);
      return result;
    } catch {
      return result;
    }
  }
  /** The environment facts from the last successful probe, if any. */
  environmentOf(alias) {
    return this.environments.get(alias);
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
  async exec(alias, command, options = {}) {
    const started = Date.now();
    if (options.signal?.aborted === true) {
      return {
        success: false,
        exitCode: null,
        timedOut: false,
        stdout: "",
        stderr: "",
        truncated: false,
        durationMs: 0,
        error: "command aborted by the caller"
      };
    }
    const budget = options.timeoutMs === 0 ? 0 : Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 6e4;
    const maxBytes = Number.isFinite(options.maxOutputBytes) && options.maxOutputBytes > 0 ? options.maxOutputBytes : 2 * 1024 * 1024;
    const replayable = options.replay === "safe";
    const prefix = options.cwd === void 0 || options.cwd === "" ? "" : `cd ${shellQuote(options.cwd)} && `;
    let operation;
    try {
      operation = this.#beginHostOperation(alias, options.signal);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (options.audit !== false) {
        this.audit?.record({
          at: started,
          alias,
          command,
          channel: options.channel ?? "exec",
          origin: options.origin,
          durationMs: Date.now() - started,
          exitCode: null,
          timedOut: false,
          refused: true,
          ...typeof options.cwd === "string" && options.cwd !== "" ? { cwd: options.cwd } : {},
          ...typeof options.sessionId === "string" && options.sessionId !== "" ? { sessionId: options.sessionId } : {},
          error: message
        });
      }
      return {
        success: false,
        exitCode: null,
        timedOut: false,
        stdout: "",
        stderr: "",
        truncated: false,
        durationMs: Date.now() - started,
        error: message,
        refused: true
      };
    }
    const signal = operation.signal;
    let outcome;
    let attempts = 0;
    try {
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        attempts = attempt;
        const record = await this.acquire(alias);
        record.idleAt = Date.now();
        record.inFlight += 1;
        let producedOutput;
        try {
          ({ outcome, producedOutput } = await runRemoteCommand(record.client, `${prefix}${command}`, {
            budget,
            maxBytes,
            signal,
            started,
            // Per-channel agent forwarding; inert when the connection has no agent.
            agentForward: record.agentForward === true
          }));
        } finally {
          record.inFlight -= 1;
          record.idleAt = Date.now();
        }
        const lost = outcome.success !== true && outcome.timedOut !== true && signal.aborted !== true && (record.broken || outcome.transportLost === true);
        if (!lost) break;
        record.broken = true;
        this.closeRecord(alias, record);
        if (!(attempt === 1 && replayable && producedOutput !== true)) {
          outcome = { ...outcome, outcome: "unknown" };
          break;
        }
      }
    } finally {
      operation.end();
    }
    if (options.audit !== false) {
      this.audit?.record({
        at: started,
        alias,
        command,
        channel: options.channel ?? "exec",
        origin: options.origin,
        durationMs: Date.now() - started,
        exitCode: outcome?.exitCode ?? null,
        timedOut: outcome?.timedOut === true,
        ...outcome?.outcome === "unknown" ? { outcomeUnknown: true } : {},
        ...typeof options.cwd === "string" && options.cwd !== "" ? { cwd: options.cwd } : {},
        ...typeof options.sessionId === "string" && options.sessionId !== "" ? { sessionId: options.sessionId } : {},
        ...typeof outcome?.error === "string" && outcome.error !== "" ? { error: outcome.error } : {},
        // A replay that actually ran twice is worth a note: the count is what
        // tells a reader the side effect could have happened twice.
        ...attempts > 1 ? { error: `${outcome?.error ?? "transport lost"}; replayed once (attempt ${attempts})` } : {}
      });
    }
    return outcome;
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
  async execStream(alias, options = {}) {
    const command = typeof options.command === "string" ? options.command : "";
    if (command === "") throw new Error("execStream needs a command");
    const started = Date.now();
    const prefix = options.cwd === void 0 || options.cwd === "" ? "" : `cd ${shellQuote(options.cwd)} && `;
    const { channel, release } = await this.openChannel(alias, `${prefix}${command}`, { signal: options.signal });
    let stderrText = "";
    const STDERR_TAIL = 16 * 1024;
    try {
      channel.stderr?.on?.("data", (chunk) => {
        stderrText = (stderrText + chunk.toString("utf8")).slice(-STDERR_TAIL);
      });
    } catch {
    }
    const budget = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 0;
    let timer;
    let timedOut = false;
    if (budget > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        try {
          channel.close();
        } catch {
        }
      }, budget);
      timer.unref?.();
    }
    let exitCode;
    let exitSeen = false;
    let settled = false;
    let resolveResult;
    let rejectResult;
    const done = new Promise((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });
    const stdout = new Readable({
      read() {
        try {
          channel.resume?.();
        } catch {
        }
      },
      destroy(error, callback) {
        try {
          channel.close?.();
        } catch {
        }
        callback(error);
      }
    });
    channel.on?.("data", (chunk) => {
      if (settled === true) return;
      let accepted = false;
      try {
        accepted = stdout.push(chunk);
      } catch {
        accepted = false;
      }
      if (accepted !== true) {
        try {
          channel.pause?.();
        } catch {
        }
      }
    });
    channel.stderr?.on?.("error", () => {
    });
    channel.on?.("error", (error) => {
      if (exitSeen !== true) {
        try {
          stdout.destroy(error instanceof Error ? error : new Error(String(error)));
        } catch {
        }
      }
    });
    channel.on?.("exit", (code) => {
      exitSeen = true;
      exitCode = typeof code === "number" ? code : void 0;
    });
    const settle = () => {
      if (settled === true) return;
      settled = true;
      if (timer !== void 0) clearTimeout(timer);
      try {
        stdout.push(null);
      } catch {
      }
      release();
      if (options.audit !== false) {
        try {
          this.audit?.record({
            at: started,
            alias,
            command,
            channel: options.channel ?? "exec",
            origin: options.origin,
            durationMs: Date.now() - started,
            exitCode: typeof exitCode === "number" ? exitCode : null,
            timedOut,
            ...typeof options.cwd === "string" && options.cwd !== "" ? { cwd: options.cwd } : {},
            ...exitCode === void 0 ? { outcomeUnknown: true } : {}
          });
        } catch {
        }
      }
      if (timedOut === true) {
        rejectResult(new Error(`the remote command was terminated after ${budget} ms`));
        return;
      }
      if (typeof exitCode !== "number") {
        rejectResult(new Error("the connection was lost before the remote command reported an exit status"));
        return;
      }
      resolveResult({ exitCode });
    };
    channel.once?.("close", settle) ?? channel.on?.("close", settle);
    let terminated = false;
    const terminate = () => {
      if (terminated === true) return;
      terminated = true;
      try {
        channel.close();
      } catch {
      }
      settle();
    };
    if (options.signal?.aborted === true) terminate();
    return {
      stdout,
      stderrTail: () => stderrText,
      result: () => done,
      terminate
    };
  }
  /**
   * Open a long-lived exec channel and hold the pooled connection for it
   * (`holds` keeps the idle sweeper from reaping it). The caller owns the raw
   * channel and must call `release()`; a transport death closes it and fires
   * `onClose`.
   * @param {Function} [options.onClose] - called once when the channel closes for any reason.
   */
  async openChannel(alias, command, options = {}) {
    let lastError;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const record = await this.acquire(alias);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        record.holds = Math.max(0, record.holds - 1);
        record.idleAt = Date.now();
      };
      let operation;
      try {
        operation = this.#beginHostOperation(alias, options.signal);
      } catch (error) {
        release();
        throw error;
      }
      record.holds += 1;
      record.idleAt = Date.now();
      record.inFlight += 1;
      let channel;
      try {
        channel = await new Promise((resolve, reject) => {
          const callback = (error, opened) => {
            if (error !== void 0 && error !== null) reject(error);
            else resolve(opened);
          };
          if (options.pty !== void 0 && options.pty !== false) record.client.exec(command, channelExecOptions(record, { pty: options.pty }), callback);
          else record.client.exec(command, channelExecOptions(record), callback);
        });
      } catch (error) {
        record.inFlight -= 1;
        const transportLost = isTransportLossError(error);
        if (transportLost) {
          record.broken = true;
          this.closeRecord(alias, record);
        }
        release();
        operation.end();
        lastError = error;
        if (transportLost && attempt === 1) continue;
        throw error;
      }
      record.inFlight -= 1;
      record.idleAt = Date.now();
      let closed = false;
      const finish = () => {
        if (closed) return;
        closed = true;
        operation.end();
        release();
        try {
          options.onClose?.();
        } catch {
        }
      };
      if (typeof channel.once === "function") channel.once("close", finish);
      else if (typeof channel.on === "function") channel.on("close", finish);
      const onAbort = () => {
        try {
          channel.close();
        } catch {
        }
        finish();
      };
      if (operation.signal.aborted === true) onAbort();
      else operation.signal.addEventListener("abort", onAbort, { once: true });
      return {
        channel,
        record,
        release: () => {
          try {
            operation.signal.removeEventListener?.("abort", onAbort);
          } catch {
          }
          finish();
        }
      };
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}
export {
  AUDIT_CAPACITY,
  AUDIT_MAX_CAPACITY,
  AUDIT_MIN_CAPACITY,
  AUDIT_ORIGINS,
  CommandAudit2 as CommandAudit,
  DEFAULTS2 as ENGINE_DEFAULTS,
  SshWorkspaceEngine,
  agentIsReachable2 as agentIsReachable,
  channelExecOptions2 as channelExecOptions,
  ftpCodeOf2 as ftpCodeOf,
  hostKeyFingerprint2 as hostKeyFingerprint,
  hostKeyMismatchError2 as hostKeyMismatchError,
  hostKeyTypeOf2 as hostKeyTypeOf,
  hostKeyUnpinnedError2 as hostKeyUnpinnedError,
  isAgentForwardingRefusal2 as isAgentForwardingRefusal,
  isTransportLossError2 as isTransportLossError,
  markOutcomeUnknown2 as markOutcomeUnknown,
  redactCommand,
  resolveAgentPath2 as resolveAgentPath,
  runRemoteCommand2 as runRemoteCommand,
  shellQuote,
  tuningOf2 as tuningOf
};
