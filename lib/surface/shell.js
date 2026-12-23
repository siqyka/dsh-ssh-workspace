import { StringDecoder } from "node:string_decoder";
import { escapeRegExp, shellQuote } from "../core/shared.js";
import { isRemotePath, parseRemotePath } from "../core/protocol.js";
let markerSequence = 0;
const DEFAULT_TIMEOUT_MS = 6e4;
const MAX_BUFFER_BYTES = 1024 * 1024;
class RemoteShell {
  /**
   * @param {object} options.channel - the open ssh2 channel.
   */
  constructor(options) {
    this.alias = options.alias;
    this.key = options.key;
    this.channel = options.channel;
    const releaseOnce = options.release;
    let released = false;
    this.release = () => {
      if (released) return;
      released = true;
      releaseOnce();
    };
    this.logger = options.logger;
    this.closed = false;
    this.decoder = new StringDecoder("utf8");
    this.buffer = "";
    this.pending = void 0;
    this.generation = 0;
    this.abandoned = false;
    this.channel.on("data", (chunk) => {
      this.#onData(chunk);
    });
    this.channel.stderr?.on?.("data", (chunk) => {
      this.#onData(chunk);
    });
    this.channel.once("close", () => {
      this.#onClose();
    });
  }
  /** Whether the session can still run commands. */
  get alive() {
    return !this.closed;
  }
  /**
   * Append decoded output and, when the completion marker arrives, settle.
   * The marker is `<marker><code><marker>`; the echoed `printf` line shows `%s`
   * where the digits belong, so only the real completion matches.
   *
   * @param {Buffer|string} chunk - raw terminal bytes.
   */
  #onData(chunk) {
    const text = typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    this.buffer += text;
    if (this.buffer.length > MAX_BUFFER_BYTES) {
      this.buffer = this.buffer.slice(this.buffer.length - MAX_BUFFER_BYTES);
    }
    const pending = this.pending;
    if (pending === void 0) return;
    const marker = escapeRegExp(pending.marker);
    const match = new RegExp(`${marker}(-?\\d+)${marker}`, "u").exec(this.buffer);
    if (match === null) return;
    const raw = this.buffer.slice(0, match.index);
    this.buffer = "";
    this.pending = void 0;
    clearTimeout(pending.timer);
    pending.resolve({ raw, exitCode: Number.parseInt(match[1], 10) });
  }
  /** Fail the pending send when the transport dies. */
  #onClose() {
    this.closed = true;
    const pending = this.pending;
    this.pending = void 0;
    if (pending !== void 0) {
      clearTimeout(pending.timer);
      pending.reject(new Error("the remote shell closed (connection dropped or session ended)"));
    }
    this.release();
    this.logger?.debug?.(`ssh-workspace: remote shell ${this.key} closed`);
  }
  /**
   * Run one command and collect its output up to the exit marker.
   *
   * @param {string} command - the command line (POSIX shell syntax).
   */
  async run(command, options = {}) {
    if (this.closed) throw new Error("the remote shell is closed; open a new session");
    if (this.pending !== void 0) throw new Error("the remote shell is still running another command; wait for it or open a second session");
    if (this.abandoned) await this.#resynchronise(options);
    markerSequence += 1;
    const marker = `__DSH_WS_${process.pid}_${Date.now().toString(36)}_${markerSequence}__`;
    const script = `${command}
printf '\\n${marker}%s${marker}\\n' "$?"
`;
    const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
    const settled = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending?.marker !== marker) return;
        this.pending = void 0;
        this.abandoned = true;
        this.generation += 1;
        reject(new Error(`the remote shell did not answer within ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending = { marker, resolve, reject, timer };
    });
    const onAbort = () => {
      const pending = this.pending;
      if (pending?.marker !== marker) return;
      this.pending = void 0;
      clearTimeout(pending.timer);
      this.abandoned = true;
      this.generation += 1;
      pending.reject(new Error("the remote shell command was cancelled"));
    };
    if (options.signal !== void 0 && options.signal !== null && typeof options.signal.addEventListener === "function") {
      if (options.signal.aborted === true) onAbort();
      else options.signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      this.channel.write(script);
    } catch (error) {
      this.pending = void 0;
      throw error;
    }
    try {
      const completion = await settled;
      return { output: stripEcho(completion.raw), exitCode: completion.exitCode };
    } finally {
      options.signal?.removeEventListener?.("abort", onAbort);
    }
  }
  /**
   * Drain a session whose previous command was abandoned mid-run. The
   * abandoned command's output and its own completion marker are still in
   * flight and must not settle the next send. A barrier command prints a fresh
   * marker; everything before it is discarded. A session that does not answer
   * stays abandoned, and the next send tries again.
   */
  async #resynchronise(options = {}) {
    markerSequence += 1;
    const barrier = `__DSH_WS_RESYNC_${process.pid}_${Date.now().toString(36)}_${markerSequence}__`;
    const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending?.marker !== barrier) return;
        this.pending = void 0;
        reject(new Error(`the remote shell did not answer the resynchronisation barrier within ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending = { marker: barrier, resolve, reject, timer };
      try {
        this.channel.write(`printf '
${barrier}%s${barrier}
' 0
`);
      } catch (error) {
        this.pending = void 0;
        clearTimeout(timer);
        reject(error);
      }
    }).then(() => {
      this.abandoned = false;
    }, (error) => {
      throw error;
    });
  }
  /** Close the session and release its connection hold. */
  close() {
    if (this.closed) return;
    this.closed = true;
    const pending = this.pending;
    this.pending = void 0;
    if (pending !== void 0) {
      clearTimeout(pending.timer);
      pending.reject(new Error("the remote shell was closed"));
    }
    try {
      this.channel.close();
    } catch {
    }
    this.release();
  }
}
function stripEcho(text) {
  const normalized = text.replace(/\r\n/gu, "\n");
  const newline = normalized.indexOf("\n");
  if (newline < 0) return normalized.trim();
  return normalized.slice(newline + 1).trim();
}
class ShellManager {
  constructor(options) {
    this.engine = options.engine;
    this.logger = options.logger;
    this.shells = /* @__PURE__ */ new Map();
    this.opening = /* @__PURE__ */ new Map();
    this.starts = /* @__PURE__ */ new Map();
    this.disposed = false;
  }
  /**
   * Open (or reuse) a persistent shell for one host.
   *
   * @param {string} [options.session] - session name; distinct names get distinct shells.
   */
  async open(alias, options = {}) {
    if (this.disposed) throw new Error("the shell manager is disposed; no new sessions can be opened");
    const name = typeof options.session === "string" && options.session.trim() !== "" ? options.session.trim() : "default";
    const key = `${alias}\0${name}`;
    const existing = this.shells.get(key);
    if (existing !== void 0 && existing.alive) return existing;
    if (existing !== void 0) this.shells.delete(key);
    const inFlight = this.opening.get(key);
    if (inFlight !== void 0) return await inFlight;
    const requested = typeof options.cwd === "string" && options.cwd !== "" ? options.cwd : void 0;
    const remembered = this.starts.get(key);
    const cwd = requested ?? remembered?.cwd;
    const reopened = remembered !== void 0;
    const command = cwd === void 0 ? "sh -l" : `cd ${shellQuote(cwd)} && exec sh -l`;
    const opening = (async () => {
      const opened = await this.engine.openChannel(alias, command, {
        signal: options.signal,
        // A real terminal: the remote shell echoes and keeps `$?` usable. 80x24
        // is the conventional default; nothing in this flow resizes.
        pty: { cols: 80, rows: 24, term: "xterm-256color" }
      });
      const shell = new RemoteShell({
        alias,
        key,
        channel: opened.channel,
        release: opened.release,
        logger: this.logger
      });
      if (this.disposed) {
        shell.close();
        throw new Error("the shell manager was disposed while the session was opening");
      }
      this.shells.set(key, shell);
      this.starts.set(key, {
        cwd,
        openedAt: remembered?.openedAt ?? Date.now(),
        reopens: (remembered?.reopens ?? 0) + (reopened ? 1 : 0)
      });
      this.logger?.info?.(reopened ? `ssh-workspace: reopened remote shell ${name} on ${alias}${cwd === void 0 ? "" : ` in ${cwd}`} after the previous one ended` : `ssh-workspace: opened remote shell ${name} on ${alias}`);
      return shell;
    })();
    this.opening.set(key, opening);
    try {
      return await opening;
    } finally {
      this.opening.delete(key);
    }
  }
  /**
   * Run one command in a host's persistent shell, opening it when needed.
   *
   * @param {string} command - POSIX shell command.
   */
  async run(alias, command, options = {}) {
    const started = Date.now();
    const key = `${alias}\0${typeof options.session === "string" && options.session.trim() !== "" ? options.session.trim() : "default"}`;
    const reused = this.shells.has(key) && this.shells.get(key).alive;
    const shell = await this.open(alias, options);
    const result = await shell.run(command, { timeoutMs: options.timeoutMs, signal: options.signal });
    try {
      this.engine?.audit?.record({
        at: started,
        alias,
        command,
        channel: "shell",
        origin: "shell",
        durationMs: Date.now() - started,
        exitCode: typeof result?.exitCode === "number" ? result.exitCode : null,
        timedOut: result?.timedOut === true,
        ...typeof options.sessionId === "string" && options.sessionId !== "" ? { sessionId: options.sessionId } : {},
        ...typeof this.starts.get(key)?.cwd === "string" ? { cwd: this.starts.get(key).cwd } : {},
        ...typeof result?.error === "string" && result.error !== "" ? { error: result.error } : {}
      });
    } catch {
    }
    const start = this.starts.get(key);
    return {
      ...result,
      reused,
      cwd: start?.cwd,
      reopened: reused !== true && (start?.reopens ?? 0) > 0
    };
  }
  /**
   * Close one session, or every session for one host.
   *
   */
  close(alias, session) {
    let closed = 0;
    for (const [key, shell] of [...this.shells]) {
      const [shellAlias, shellName] = key.split("\0");
      if (shellAlias !== alias) continue;
      if (session !== void 0 && shellName !== session) continue;
      shell.close();
      this.shells.delete(key);
      this.starts.delete(key);
      closed += 1;
    }
    return closed;
  }
  /** Describe every live session. */
  list() {
    return [...this.shells.entries()].map(([key, shell]) => {
      const [alias, session] = key.split("\0");
      const start = this.starts.get(key);
      return {
        alias,
        session,
        alive: shell.alive,
        // The directory the session was STARTED in. Deliberately not called
        // "cwd": the remote shell's current directory is not observable from
        // here, and a field named `cwd` would be read as one.
        //
        // Omitted when unknown rather than set to `undefined`: a key that EXISTS
        // with an undefined value has no JSON form, so the Host rejects the whole
        // status result as "not lossless JSON" before it can check anything. The
        // start record is dropped on close, so a closed session legitimately has
        // no answer here.
        ...typeof start?.cwd === "string" ? { startedIn: start.cwd } : {},
        reopens: start?.reopens ?? 0
      };
    });
  }
  /** Close every session; called when the plugin unloads. */
  dispose() {
    this.disposed = true;
    for (const shell of [...this.shells.values()]) shell.close();
    this.shells.clear();
    this.starts.clear();
    this.opening.clear();
  }
}
const SWEEP_DONE = "dsh-shells-done";
const SWEEP_LINE = /^dsh-shell:([^:]+):(.*)$/u;
const SHELL_NAME = /^[A-Za-z0-9._+-]+$/u;
const DEFAULT_SHELL_CANDIDATES = ["zsh", "bash", "fish", "sh", "dash", "ksh", "pwsh"];
const SWEEP_TIMEOUT_MS = 1e4;
const ROUTERS = /* @__PURE__ */ new WeakMap();
function shellKind(token) {
  const text = String(token ?? "");
  const name = text.split(/[/\\]/u).pop() ?? "";
  return name.toLowerCase().endsWith(".exe") ? name.slice(0, -4).toLowerCase() : name.toLowerCase();
}
function baseName(token) {
  const text = String(token ?? "");
  const name = text.split(/[/\\]/u).pop() ?? "";
  return name.toLowerCase().endsWith(".exe") ? name.slice(0, -4) : name;
}
function shellArgsFor(shellPath) {
  const kind = shellKind(shellPath);
  if (kind === "cmd") return [];
  if (kind === "pwsh" || kind === "powershell") return ["-NoLogo"];
  return ["-l"];
}
function normalizeCandidates(configured) {
  const source = Array.isArray(configured) ? configured : DEFAULT_SHELL_CANDIDATES;
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const raw of [...source, "sh"]) {
    if (typeof raw !== "string") continue;
    const name = raw.trim();
    if (name === "" || !SHELL_NAME.test(name)) continue;
    if (name.toLowerCase().endsWith(".exe")) continue;
    const kind = name.toLowerCase();
    if (seen.has(kind)) continue;
    seen.add(kind);
    out.push(name);
  }
  return out;
}
function buildShellSweepScript(candidates) {
  const lines = ["set +e"];
  for (const name of candidates) {
    const quoted = shellQuote(name);
    lines.push(`command -v ${quoted} >/dev/null 2>&1 && printf 'dsh-shell:%s:%s\\n' ${quoted} "$(command -v ${quoted})"`);
  }
  lines.push(`printf 'dsh-shell:login:%s\\n' "\${SHELL:-}"`);
  lines.push(`printf '${SWEEP_DONE}\\n'`);
  return lines.join("; ");
}
function parseShellSweep(stdout) {
  const text = String(stdout ?? "");
  if (!text.includes(SWEEP_DONE)) {
    throw new Error(`ssh-workspace: the remote shell sweep produced no ${SWEEP_DONE} marker, so its answer is unknown`);
  }
  let login = "";
  const found = [];
  for (const raw of text.split(/\r?\n/u)) {
    const match = SWEEP_LINE.exec(raw.trim());
    if (match === null) continue;
    const [, name, value] = match;
    const shellPath = value.trim();
    if (shellPath === "") continue;
    if (!shellPath.startsWith("/") || /\s/u.test(shellPath)) continue;
    if (name === "login") login = shellPath;
    else found.push(shellPath);
  }
  const ordered = login === "" ? found : [login, ...found];
  const seen = /* @__PURE__ */ new Set();
  const profiles = [];
  for (const shellPath of ordered) {
    const kind = shellKind(shellPath);
    if (kind === "" || seen.has(kind)) continue;
    seen.add(kind);
    profiles.push({ path: shellPath, name: baseName(shellPath), args: shellArgsFor(shellPath), login: shellPath === login });
  }
  if (profiles.length === 0) {
    throw new Error("ssh-workspace: the remote shell sweep completed but named no shell");
  }
  return profiles;
}
class RemoteShellsRouter {
  constructor(options) {
    this.engine = options.engine;
    this.ctx = options.ctx;
    this.logger = options.logger;
    this.probes = /* @__PURE__ */ new Map();
    this.answers = /* @__PURE__ */ new Map();
  }
  /**
   * The cache key for one host right now.
   *
   */
  keyOf(alias) {
    const generation = typeof this.engine?.generationOf === "function" ? this.engine.generationOf(alias)?.generation ?? 0 : 0;
    return `${alias}\0${generation}`;
  }
  /**
   * The verified shells for one host, probing at most once per generation.
   * Concurrent callers share the in-flight promise; a failed probe is NOT
   * kept, so the next caller retries.
   *
   * @param {AbortSignal} [options.signal] - caller cancellation.
   * @throws {Error} when the host cannot be asked, or answered incompletely.
   */
  async discover(alias, options = {}) {
    const key = this.keyOf(alias);
    const cached = this.probes.get(key);
    if (cached !== void 0) return cached;
    this.#retireOtherGenerations(alias, key);
    const probe = this.#probe(alias, options);
    this.probes.set(key, probe);
    try {
      const profiles = await probe;
      this.answers.set(key, profiles);
      return profiles;
    } catch (error) {
      if (this.probes.get(key) === probe) this.probes.delete(key);
      this.answers.delete(key);
      throw error;
    }
  }
  /**
   * Drop every entry for this alias except the current generation's.
   *
   * @param {string} keep - the key that must survive.
   */
  #retireOtherGenerations(alias, keep) {
    const prefix = `${alias}\0`;
    for (const store of [this.probes, this.answers]) {
      for (const key of store.keys()) {
        if (key !== keep && key.startsWith(prefix)) store.delete(key);
      }
    }
  }
  /**
   * The verified profile for an argv[0], from the settled cache only.
   * Synchronous and never probing: this runs on the terminal-open path, where
   * a never-asked host must not cause a round trip. "Not found" keeps the
   * previous behaviour.
   *
   * @param {string} token - the argv[0] a caller asked to run.
   * @returns {{path: string, name: string, args: string[]} | undefined} the profile.
   */
  shellProfile(alias, token) {
    if (typeof token !== "string" || token === "") return void 0;
    const list = this.answers.get(this.keyOf(alias));
    if (list === void 0 || list.length === 0) return void 0;
    const wanted = shellKind(token);
    return list.find((profile) => shellKind(profile.path) === wanted);
  }
  /**
   * The account's login shell, from the settled cache only — the same rules as
   * {@link shellProfile}: synchronous, never probing, undefined for a host
   * that was never asked.
   *
   * @param {string} alias - host alias.
   * @returns {string | undefined} the absolute path, or undefined when unknown.
   */
  loginShell(alias) {
    const list = this.answers.get(this.keyOf(alias));
    if (list === void 0 || list.length === 0) return void 0;
    return list.find((profile) => profile.login === true)?.path;
  }
  /**
   * A profile whose path is EXACTLY the one asked for, from the settled cache.
   * Exact match only: the picker hands back host paths, and family matching
   * would let the local default argv read as a deliberate choice.
   *
   * @param {string} alias - host alias.
   * @param {string} path - the requested shell path.
   * @returns {{path: string, name: string, args: string[], login: boolean} | undefined} the profile.
   */
  exactShellProfile(alias, path) {
    if (typeof path !== "string" || path === "") return void 0;
    const list = this.answers.get(this.keyOf(alias));
    if (list === void 0 || list.length === 0) return void 0;
    return list.find((profile) => profile.path === path);
  }
  /**
   * Which host (if any) one session's working directory names. Reads the
   * `workingDirectory` projection rather than resolving it: `get()` is
   * synchronous and side-effect free, while `ensure()` does I/O and can REWRITE
   * the session's cwd (`dsh-working-directory/lib/index.js:140-148`).
   *
   * @returns {{alias: string, remotePath: string} | undefined} the remote parts.
   */
  remoteCwdOf(agent) {
    const provider = this.ctx?.get?.("workingDirectory");
    let cwd;
    if (provider !== void 0 && typeof provider.get === "function" && agent?.session !== void 0) {
      try {
        cwd = provider.get(agent.session);
      } catch {
        cwd = void 0;
      }
    }
    if (typeof cwd !== "string") cwd = agent?.session?.header?.cwd;
    if (!isRemotePath(cwd)) return void 0;
    try {
      const parts = parseRemotePath(cwd);
      return parts === void 0 ? void 0 : { alias: parts.alias, remotePath: parts.remotePath };
    } catch {
      return void 0;
    }
  }
  /**
   * One round trip: ask the host, then parse.
   *
   */
  async #probe(alias, options) {
    const candidates = normalizeCandidates(options.candidates);
    const script = buildShellSweepScript(candidates);
    const outcome = await this.engine.exec(alias, script, {
      timeoutMs: SWEEP_TIMEOUT_MS,
      signal: options.signal,
      // `command -v` and reading `$SHELL` are read-only by construction, the
      // same class as the capability probe, so a lost connection may replay it.
      replay: "safe",
      channel: "exec",
      origin: "probe"
    });
    if (outcome?.success !== true && outcome?.exitCode !== 0) {
      throw new Error(`ssh-workspace: the remote shell sweep on ${alias} failed (${outcome?.error ?? `exit ${String(outcome?.exitCode)}`})`);
    }
    return parseShellSweep(outcome?.stdout);
  }
}
function shellsRouterFor(engine) {
  let router = ROUTERS.get(engine);
  if (router === void 0) {
    router = new RemoteShellsRouter({ engine });
    ROUTERS.set(engine, router);
  }
  return router;
}
const INSTALLED = /* @__PURE__ */ Symbol.for("@shiqyka/dsh-ssh-workspace/shell-discovery-installed");
const ORIGINAL = /* @__PURE__ */ Symbol.for("@shiqyka/dsh-ssh-workspace/shell-discovery-original");
function installShellDiscovery(ctx, options = {}) {
  const target = ctx.get("terminalController");
  if (target === void 0 || target === null) return void 0;
  if (target[INSTALLED] !== void 0) return target[INSTALLED];
  if (typeof target.shells !== "function") {
    throw new Error("ssh-workspace: the mounted ctx.terminalController has no shells() to wrap");
  }
  const engine = options.engine;
  const router = options.router ?? shellsRouterFor(engine);
  router.ctx = ctx;
  if (options.logger !== void 0) router.logger = options.logger;
  const original = target.shells;
  const localShells = original.bind(target);
  const shells = async function(agent, signal) {
    const cwd = router.remoteCwdOf(agent);
    if (cwd === void 0) return localShells(agent, signal);
    engine.assertNotDisabled(cwd.alias, cwd.remotePath);
    return router.discover(cwd.alias, { signal, candidates: target.config?.shellCandidates });
  };
  Object.defineProperty(target, "shells", { value: shells, writable: true, configurable: true, enumerable: false });
  Object.defineProperty(target, INSTALLED, { value: router, writable: false, configurable: true, enumerable: false });
  Object.defineProperty(target, ORIGINAL, { value: original, writable: false, configurable: true, enumerable: false });
  options.logger?.info?.("ssh-workspace: the shell picker answers from the remote host for ssh:// sessions");
  return router;
}
function uninstallShellDiscovery(target) {
  if (target === void 0 || target === null) return;
  if (target[INSTALLED] === void 0) return;
  const original = target[ORIGINAL];
  if (original !== void 0) {
    Object.defineProperty(target, "shells", { value: original, writable: true, configurable: true, enumerable: false });
  } else if (Object.hasOwn(target, "shells")) {
    delete target.shells;
  }
  delete target[INSTALLED];
  delete target[ORIGINAL];
}
export {
  RemoteShellsRouter,
  ShellManager,
  installShellDiscovery,
  normalizeCandidates,
  parseShellSweep,
  shellArgsFor,
  shellsRouterFor,
  uninstallShellDiscovery
};
