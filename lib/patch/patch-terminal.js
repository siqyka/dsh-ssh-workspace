import { PassThrough } from "node:stream";
import { assertRemoteCommandAllowed, sessionPolicyOf } from "../core/mode-gate.js";
import { isRemotePath } from "../core/protocol.js";
import { unwrapSandboxArgv } from "./patch-subprocess.js";
import { shellArgsFor, shellsRouterFor } from "../surface/shell.js";
import { shellQuote as quote } from "../core/shared.js";
import { TerminalTyping } from "./terminal-typing.js";
const INSTALLED = /* @__PURE__ */ Symbol.for("@shiqyka/dsh-ssh-workspace/terminal-installed");
const ACTIVITY_WINDOW_MS = 1e4;
const TERMINATE_RELEASE_MS = 250;
const ORIGINAL = /* @__PURE__ */ Symbol.for("@shiqyka/dsh-ssh-workspace/terminal-original");
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
function remoteShellCommand(argv, router, alias) {
  const unwrapped = unwrapSandboxArgv(argv);
  const first = Array.isArray(unwrapped) && typeof unwrapped[0] === "string" ? unwrapped[0] : "";
  const exact = alias === void 0 ? void 0 : router?.exactShellProfile?.(alias, first);
  if (exact !== void 0) return `exec ${[quote(exact.path), ...shellArgsFor(exact.path)].join(" ")}`;
  const loginShell = alias === void 0 ? void 0 : router?.loginShell?.(alias);
  if (loginShell !== void 0) return `exec ${[quote(loginShell), ...shellArgsFor(loginShell)].join(" ")}`;
  const discovered = alias === void 0 ? void 0 : router?.shellProfile(alias, first);
  if (discovered !== void 0) return `exec ${[quote(discovered.path), ...shellArgsFor(discovered.path)].join(" ")}`;
  const file = first.split(/[/\\]/u).pop() ?? "";
  const stem = (file.toLowerCase().endsWith(".exe") ? file.slice(0, -4) : file).toLowerCase();
  const dialect = { bash: "bash", zsh: "zsh", fish: "fish", ksh: "ksh", tcsh: "tcsh", csh: "csh" }[stem];
  if (dialect === void 0) return "exec sh -l";
  return `if command -v ${dialect} >/dev/null 2>&1; then exec ${dialect} -l; else exec sh -l; fi`;
}
class RemoteTerminalHandle {
  /**
   * @param {object} options.channel - the open ssh2 channel (a PTY).
   * @param {Function} [options.modeReader] - resolves the session's current sandbox
   *   policy: a mode string, or the resolved policy object (so an unresolvable
   *   policy can be reported as such rather than as a mode the user chose).
   * @param {string} [options.target] - the `ssh://` target, for refusal messages.
   */
  constructor(options) {
    this.alias = options.alias;
    this.channel = options.channel;
    this.logger = options.logger;
    this.modeReader = options.modeReader;
    this.target = options.target;
    this.typing = options.typing;
    this.pid = -1;
    this.output = new PassThrough();
    this.exited = false;
    this.closed = false;
    this.settled = false;
    this.channelClosed = false;
    this.outcome = deferred();
    this.done = this.outcome.promise;
    this.done.catch(() => {
    });
    this.activityAt = Date.now();
    this.activityRevision = 1;
    const releaseOnce = options.release;
    let released = false;
    this.release = () => {
      if (released) return;
      released = true;
      releaseOnce();
    };
    this.channel.on("data", (chunk) => {
      this.#onData(chunk);
    });
    this.channel.stderr?.on?.("data", (chunk) => {
      this.#onData(chunk);
    });
    this.channel.once("close", (code, signal) => {
      this.#onClose(code, signal);
    });
    this.channel.once("error", (error) => {
      this.#fail(error);
    });
  }
  /** Whether the remote PTY has not yet reported its exit. */
  get running() {
    return !this.exited;
  }
  /**
   * Forward one chunk of terminal bytes to the output stream.
   *
   * @param {Buffer|string} chunk - raw terminal bytes.
   */
  #onData(chunk) {
    if (this.exited) return;
    this.activityAt = Date.now();
    this.activityRevision += 1;
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    if (!this.output.write(bytes)) {
    }
  }
  /**
   * Settle the handle exactly once: end the output stream and resolve or reject
   * `done`. Waiting for ssh2's 'close' event is unsafe (it waits for the peer to
   * confirm), which would leave the harness's cleanup and owner record pending.
   *
   * @param {{exitCode?: number|null, signal?: string|null, error?: Error}} [outcome]
   *   the terminal's ending.
   */
  #settle(outcome = {}) {
    if (this.settled) return;
    this.settled = true;
    this.exited = true;
    const failure = outcome.error;
    try {
      this.output.end();
    } catch {
    }
    this.release();
    if (failure === void 0) {
      this.outcome.resolve({
        exitCode: typeof outcome.exitCode === "number" ? outcome.exitCode : null,
        signal: typeof outcome.signal === "string" ? outcome.signal : null
      });
    } else {
      this.outcome.reject(failure);
    }
  }
  /**
   * Settle the terminal when the channel closes.
   *
   * @param {number|null} code - exit status, null when the channel died.
   * @param {string|null} signal - exit signal, when one was reported.
   */
  #onClose(code, signal) {
    this.channelClosed = true;
    this.#settle({
      exitCode: typeof code === "number" ? code : null,
      signal: typeof signal === "string" ? signal : null
    });
  }
  /**
   * Settle the terminal on a transport failure.
   *
   * @param {unknown} error - the failure.
   */
  #fail(error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    this.#settle({ error: failure });
  }
  /**
   * Write input into the terminal. This is the SECOND half of the terminal
   * gate: re-read the mode per write so a PTY narrowed to `read-only` while
   * open stops accepting keystrokes. Control bytes stay exempt so the user can
   * still interrupt a running command.
   *
   * @returns {Promise<void>} resolves once the channel accepted the bytes.
   * @throws {Error} when the session's mode forbids driving this terminal.
   */
  async write(data) {
    if (this.settled || this.closed) throw new Error("terminal process has exited");
    const controlOnly = typeof data === "string" && /^[\u0000-\u001f]*$/u.test(data);
    if (!controlOnly) {
      assertRemoteCommandAllowed(this.modeReader?.(), "send input to a remote terminal", this.target);
    }
    const state = this.channel?.outgoing?.state;
    if (state !== void 0 && state !== "open") {
      throw new Error("terminal channel is no longer open");
    }
    await new Promise((resolve, reject) => {
      this.channel.write(data, (error) => {
        if (error !== void 0 && error !== null) reject(error);
        else resolve();
      });
    });
    this.typing?.feed(data);
    this.activityAt = Date.now();
    this.activityRevision += 1;
  }
  /**
   * Resize the remote PTY. `ssh2.Channel.setWindow` takes no callback and
   * returns nothing, so awaiting it would wedge the controller's serialized
   * operation queue; a window change is advisory and fire-and-forget.
   *
   * @returns {Promise<void>} resolves as soon as the change was handed to ssh2.
   */
  async resize(cols, rows) {
    if (this.settled || this.closed) return;
    const state = this.channel?.outgoing?.state;
    if (state !== void 0 && state !== "open") {
      return;
    }
    try {
      this.channel.setWindow(rows, cols, 0, 0);
    } catch (error) {
      this.logger?.warn?.(`ssh-workspace: remote terminal resize failed: ${String(error?.message ?? error)}`);
    }
  }
  /**
   * Report no foreground information.
   *
   * A remote channel cannot read the host's process table cheaply, and a wrong
   * answer would make the harness wait out its whole readiness timeout. `undefined`
   * selects its output-silence fallback, which is correct.
   *
   * @returns {Promise<undefined>} always undefined.
   */
  async inspectForeground() {
    return void 0;
  }
  /**
   * Report terminal activity for the harness's unattended-retention monitor:
   * recently moved bytes → `busy`; quiet → `unknown` (do not close); exited →
   * `idle`. The revision advances on every output/input event.
   */
  async inspectActivity() {
    if (this.exited) return { state: "idle", revision: this.activityRevision };
    const quietMs = Date.now() - this.activityAt;
    return {
      state: quietMs < ACTIVITY_WINDOW_MS ? "busy" : "unknown",
      revision: this.activityRevision
    };
  }
  /**
   * Deliver a signal to the terminal's foreground process as the conventional
   * PTY byte (`\x03` SIGINT, `\x1c` SIGQUIT); other signals are refused rather
   * than silently ignored.
   *
   * @throws {Error} for a signal a terminal cannot express.
   */
  async signalForeground(signal) {
    if (this.exited) throw new Error("terminal process has exited");
    if (signal === "SIGINT") {
      await this.write("");
      return this.pid;
    }
    if (signal === "SIGQUIT") {
      await this.write("");
      return this.pid;
    }
    if (signal === "SIGTERM" || signal === "SIGKILL" || signal === "SIGHUP") {
      await this.terminate();
      return this.pid;
    }
    throw new Error(`signal ${signal} is not expressible over an SSH PTY`);
  }
  /**
   * Close the terminal and release its connection hold. Do not wait for the
   * peer's CHANNEL_CLOSE: settle the handle's promises at once and give the
   * peer a short grace period before dropping the channel locally.
   */
  async terminate() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.channel.close();
    } catch {
    }
    this.#settle({ exitCode: null, signal: null });
    if (!this.channelClosed) {
      const timer = setTimeout(() => {
        if (this.channelClosed) return;
        try {
          this.channel.destroy?.();
        } catch {
        }
      }, TERMINATE_RELEASE_MS);
      timer.unref?.();
    }
  }
}
class RemoteTerminalRouter {
  constructor(options) {
    this.engine = options.engine;
    this.ctx = options.ctx;
    this.logger = options.logger;
    this.router = options.router;
    this.handles = /* @__PURE__ */ new Set();
  }
  /**
   * Close every remote terminal this router opened on one host: a live terminal
   * is command execution and must not outlive a switched-off host.
   *
   * @param {string} alias - host alias.
   * @returns {number} how many terminals were asked to close.
   */
  closeForAlias(alias) {
    let closed = 0;
    for (const handle of [...this.handles]) {
      if (handle.alias !== alias) continue;
      closed += 1;
      try {
        void handle.terminate?.();
      } catch {
      }
    }
    return closed;
  }
  /**
   * Open one terminal, remotely when the cwd is an `ssh://` workspace. The mode
   * gate lives HERE because this is the one point both terminal paths converge
   * on; the session identity travels in `spec.env.DSH_SESSION_ID`, which both
   * callers set.
   *
   * @throws {Error} when the session's mode forbids running a command here.
   */
  /**
   * The keystroke recorder for one terminal, when there is an audit to feed.
   * `exitCode` is null and `durationMs` 0: keystrokes carry no status.
   *
   * @returns {TerminalTyping|undefined} the recorder, or undefined without an audit.
   */
  #typingFor(alias, spec) {
    const audit = this.engine?.audit;
    if (audit === void 0 || audit === null || typeof audit.record !== "function") return void 0;
    const sessionId = typeof spec?.env?.DSH_SESSION_ID === "string" && spec.env.DSH_SESSION_ID !== "" ? spec.env.DSH_SESSION_ID : void 0;
    return new TerminalTyping({
      onCommit: (line) => {
        audit.record({
          at: Date.now(),
          alias,
          command: line,
          channel: "terminal",
          origin: "terminal",
          durationMs: 0,
          exitCode: null,
          timedOut: false,
          ...sessionId === void 0 ? {} : { sessionId }
        });
      }
    });
  }
  async spawnTerminal(spec) {
    const parts = parseRemoteCwd(spec?.cwd);
    if (parts === void 0) throw new Error("ssh-workspace: spawnTerminal needs an ssh:// cwd");
    this.engine.assertNotDisabled(parts.alias, parts.remotePath);
    this.engine.assertHostEnabled?.(parts.alias);
    assertRemoteCommandAllowed(
      sessionPolicyOf(this.ctx, sessionOfSpec(this.ctx, spec)),
      "open a remote terminal",
      `ssh://${parts.alias}${parts.remotePath}`
    );
    const cols = Number.isFinite(spec?.cols) && spec.cols > 0 ? Math.floor(spec.cols) : 80;
    const rows = Number.isFinite(spec?.rows) && spec.rows > 0 ? Math.floor(spec.rows) : 24;
    const term = typeof spec?.terminalType === "string" && spec.terminalType !== "" ? spec.terminalType : "xterm-256color";
    const router = this.router ?? shellsRouterFor(this.engine);
    const shellCommand = remoteShellCommand(spec?.argv, router, parts.alias);
    const command = parts.remotePath === "/" ? shellCommand : `cd ${quote(parts.remotePath)} && ${shellCommand}`;
    const opening = new AbortController();
    const forwardAbort = () => {
      opening.abort(spec?.signal?.reason);
    };
    if (spec?.signal?.aborted === true) forwardAbort();
    else spec?.signal?.addEventListener?.("abort", forwardAbort, { once: true });
    let opened;
    try {
      opened = await this.engine.openChannel(parts.alias, command, {
        signal: opening.signal,
        pty: { cols, rows, term }
      });
    } catch (error) {
      throw error;
    } finally {
      spec?.signal?.removeEventListener?.("abort", forwardAbort);
    }
    this.logger?.info?.(`ssh-workspace: opened remote terminal on ${parts.alias} in ${parts.remotePath}`);
    const handle = new RemoteTerminalHandle({
      alias: parts.alias,
      channel: opened.channel,
      release: opened.release,
      logger: this.logger,
      // Resolved per write, not once: a session switched to `read-only` while
      // this PTY is open must stop accepting commands immediately. The whole
      // resolved policy travels (not just the mode) so a POLICY THAT CANNOT BE
      // RESOLVED is reported as the wiring problem it is, rather than being
      // flattened into a plausible "the mode is read-only".
      modeReader: () => sessionPolicyOf(this.ctx, sessionOfSpec(this.ctx, spec)),
      target: `ssh://${parts.alias}${parts.remotePath}`,
      typing: this.#typingFor(parts.alias, spec)
    });
    this.handles.add(handle);
    const forget = () => {
      this.handles.delete(handle);
    };
    handle.done.then(forget, forget);
    return handle;
  }
}
function sessionOfSpec(ctx, spec) {
  const id = spec?.env?.DSH_SESSION_ID;
  if (typeof id !== "string" || id === "") return void 0;
  const agents = ctx?.get?.("agents") ?? ctx?.agents;
  if (agents === void 0 || agents === null || typeof agents.get !== "function") return void 0;
  try {
    return agents.get(id)?.session;
  } catch {
    return void 0;
  }
}
function parseRemoteCwd(value) {
  if (!isRemotePath(value)) return void 0;
  const match = /^ssh:\/\/([^/]+)(\/.*)?$/u.exec(value);
  if (match === null) return void 0;
  return { alias: match[1], remotePath: match[2] !== void 0 && match[2] !== "" ? match[2] : "/" };
}
function installRemoteTerminal(ctx, options) {
  const target = ctx.get("subprocess");
  if (target === void 0 || target === null) return void 0;
  if (target[INSTALLED] !== void 0) return target[INSTALLED];
  const originalSpawnTerminal = target.spawnTerminal;
  if (typeof originalSpawnTerminal !== "function") {
    throw new Error("ssh-workspace: the mounted ctx.subprocess service has no spawnTerminal() to wrap");
  }
  const local = originalSpawnTerminal.bind(target);
  const router = new RemoteTerminalRouter({ ...options, ctx });
  const spawnTerminal = function(spec) {
    const remote = spec !== null && typeof spec === "object" && isRemotePath(spec.cwd);
    if (remote) {
      return router.spawnTerminal(spec);
    }
    return local(spec);
  };
  Object.defineProperty(target, "spawnTerminal", { value: spawnTerminal, writable: true, configurable: true, enumerable: false });
  Object.defineProperty(target, INSTALLED, { value: router, writable: false, configurable: true, enumerable: false });
  Object.defineProperty(target, ORIGINAL, { value: originalSpawnTerminal, writable: false, configurable: true, enumerable: false });
  options.logger?.info?.("ssh-workspace: took over ctx.subprocess.spawnTerminal for ssh:// cwds");
  return router;
}
function uninstallRemoteTerminal(target) {
  if (target === void 0 || target === null) return;
  if (target[INSTALLED] === void 0) return;
  const original = target[ORIGINAL];
  if (original !== void 0) {
    Object.defineProperty(target, "spawnTerminal", { value: original, writable: true, configurable: true, enumerable: false });
    delete target[ORIGINAL];
  } else if (Object.hasOwn(target, "spawnTerminal")) {
    delete target.spawnTerminal;
  }
  delete target[INSTALLED];
}
export {
  RemoteTerminalRouter,
  installRemoteTerminal,
  uninstallRemoteTerminal
};
