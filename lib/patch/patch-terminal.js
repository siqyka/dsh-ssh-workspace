/**
 * Remote PTY terminals: route the harness's terminal primitive to an SSH host.
 *
 * The harness's persistent-shell feature calls `ctx.subprocess.spawnTerminal`,
 * which is LOCAL (node-pty). A shell with an `ssh://` cwd must instead open an
 * SSH PTY channel whose handle satisfies the harness contract (`output`,
 * `write`, `resize`, `done`, `inspectForeground`, `signalForeground`,
 * `terminate`). On a POSIX host it starts the host's own interactive shell
 * family from a whitelist (`bash -l`, `zsh -l`, …), falling back to `sh -l`.
 * `inspectForeground()` has no cheap remote equivalent: returning `undefined`
 * selects the harness's output-silence fallback rather than a wrong answer.
 *
 * A remote PTY is unconfined execution, so `read-only` refuses it at the one
 * point BOTH paths converge: `terminal_open` reaches `spawnTerminal` through
 * `ctx.terminals`, while the sidebar's browser terminal calls
 * `dsh-api-terminal-controller` directly. Both stamp `DSH_SESSION_ID` into
 * `spec.env`, from which the session is resolved. The gate has two halves:
 * {@link RemoteTerminalRouter.spawnTerminal} refuses the open, and
 * {@link RemoteTerminalHandle.write} re-reads the mode per write so narrowing
 * to `read-only` stops keystrokes immediately (control bytes such as SIGINT
 * stay allowed, or "view only" could not stop its own shell).
 *
 * @module @shiqyka/dsh-ssh-workspace/patch-terminal
 */

import { PassThrough } from 'node:stream'

import { assertRemoteCommandAllowed, sessionPolicyOf } from '../core/mode-gate.js'
import { isRemotePath } from '../core/protocol.js'
import { unwrapSandboxArgv } from './patch-subprocess.js'
import { shellArgsFor, shellsRouterFor } from '../surface/shell.js'
import { shellQuote as quote } from '../core/shared.js'
import { TerminalTyping } from './terminal-typing.js'

/** Marker property carrying the router installed on a service instance. */
const INSTALLED = Symbol.for('@shiqyka/dsh-ssh-workspace/terminal-installed')

/** How recently bytes must have moved for a remote terminal to report `busy`. */
const ACTIVITY_WINDOW_MS = 10_000

/**
 * How long `terminate()` waits for the peer's CHANNEL_CLOSE before dropping the
 * channel locally. The handle's own promises are settled immediately; this only
 * releases the ssh2 channel record of a peer that never answers.
 */
const TERMINATE_RELEASE_MS = 250

/** Marker property carrying the original `spawnTerminal` an install replaced. */
const ORIGINAL = Symbol.for('@shiqyka/dsh-ssh-workspace/terminal-original')

/**
 * A promise plus its settling functions. `Promise.withResolvers()` landed in
 * Node 22 and this plugin declares `engines.node >= 20`, so the shape is
 * reproduced with the same result.
 *
 * @returns {{promise: Promise<unknown>, resolve: Function, reject: Function}}
 *   the deferred promise and its settle functions.
 */
function deferred () {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/**
 * The remote shell to start for a requested local shell. A shell discovered on
 * that host is used by its exact path (the picker already verified it); other
 * argv maps by DIALECT to a probed name guarded by `command -v`, settling on
 * `sh -l`. Only shells the host reported are trusted; names come from a
 * whitelist, never from the spec.
 *
 * Known residue: matching discovered answers by FAMILY serves a request naming
 * this machine's binary, while a family the host never reported keeps `sh -l`
 * (the host's default login shell is not inferred). Windows dialects start
 * only when the host reported them.
 */
function remoteShellCommand (argv, router, alias) {
  // `dsh-terminal-bash` sandbox-confines the local argv before handing it to
  // `spawnTerminal`, so `workspace-write` sessions arrive as
  // `[landlock-run, …grants, '--', /bin/bash, …]`. Judging the shell family by
  // that first element would read "landlock-run" and fall back to `sh`, which
  // is exactly what the picker says the user did NOT choose. Unwrap the same
  // launchers `patch-subprocess` does before reading `argv[0]`.
  const unwrapped = unwrapSandboxArgv(argv)
  const first = Array.isArray(unwrapped) && typeof unwrapped[0] === 'string' ? unwrapped[0] : ''
  // The discovered profile wins by FAMILY, and it brings its own args: the Host's
  // `-i` / `-NoProfile` are that machine's dialect, not this one's. Matching by
  // family rather than by exact path is what keeps a sandbox-wrapped or
  // local-spelled argv (`C:\Program Files\Git\bin\bash.exe`) serving the host's
  // discovered `bash`; the path used to start is always the HOST's.
  // FF/20: an EXACT path is a deliberate pick from the host's own menu. The
  // picker lists host paths, so this is the only unambiguous signal that the
  // user chose; a host that was never asked answers nothing here and falls
  // through to the login shell.
  const exact = alias === undefined ? undefined : router?.exactShellProfile?.(alias, first)
  if (exact !== undefined) return `exec ${[quote(exact.path), ...shellArgsFor(exact.path)].join(' ')}`
  //
  // "Open a terminal without picking one" should run the host's DEFAULT shell,
  // not this machine's: `argv` here is the local resolveShell's answer. The
  // cache is read synchronously (the menu's answer, if the menu was ever
  // opened); no probe is issued from the open path.
  const loginShell = alias === undefined ? undefined : router?.loginShell?.(alias)
  if (loginShell !== undefined) return `exec ${[quote(loginShell), ...shellArgsFor(loginShell)].join(' ')}`
  //
  // Nothing discovered: keep the previous family mapping, which at least gives
  // the host's bash/zsh when this machine's default names one. `requestedPath`
  // is unused beyond this comment on purpose — the harness carries the pick in
  // argv, so there is no separate field to consult (FF/20).
  const discovered = alias === undefined ? undefined : router?.shellProfile(alias, first)
  if (discovered !== undefined) return `exec ${[quote(discovered.path), ...shellArgsFor(discovered.path)].join(' ')}`
  const file = first.split(/[/\\]/u).pop() ?? ''
  const stem = (file.toLowerCase().endsWith('.exe') ? file.slice(0, -4) : file).toLowerCase()
  /** Shell families whose `-l` login spelling is the same as the local one. */
  const dialect = { bash: 'bash', zsh: 'zsh', fish: 'fish', ksh: 'ksh', tcsh: 'tcsh', csh: 'csh' }[stem]
  if (dialect === undefined) return 'exec sh -l'
  return `if command -v ${dialect} >/dev/null 2>&1; then exec ${dialect} -l; else exec sh -l; fi`
}

/**
 * One remote terminal: an SSH PTY channel exposed as the handle shape that
 * `dsh-terminal-bash` drives.
 */
class RemoteTerminalHandle {
  /**
   * @param {object} options.channel - the open ssh2 channel (a PTY).
   * @param {Function} [options.modeReader] - resolves the session's current sandbox
   *   policy: a mode string, or the resolved policy object (so an unresolvable
   *   policy can be reported as such rather than as a mode the user chose).
   * @param {string} [options.target] - the `ssh://` target, for refusal messages.
   */
  constructor (options) {
    this.alias = options.alias
    this.channel = options.channel
    this.logger = options.logger
    this.modeReader = options.modeReader
    this.target = options.target
    /**
     * Best-effort record of what was typed (see terminal-typing.js). Optional:
     * a handle built without an audit simply does not capture.
     */
    this.typing = options.typing
    /** Local pid stand-in: a remote PTY has no local pid. */
    this.pid = -1
    /** Terminal output stream; the harness pipes this into its emulator. */
    this.output = new PassThrough()
    this.exited = false
    this.closed = false
    /** Whether `output`/`done` have settled; both settle at most once. */
    this.settled = false
    /** Whether the peer confirmed the channel close (ssh2's 'close' event). */
    this.channelClosed = false
    this.outcome = deferred()
    this.done = this.outcome.promise
    // A transport failure rejects `done`, and a rejected promise with no
    // handler would take the whole host process down. Every real consumer still
    // observes the rejection; this only keeps "nobody is listening yet" from
    // being fatal.
    this.done.catch(() => {})
    // Activity bookkeeping for the harness's retention monitor (see
    // inspectActivity): the last time bytes moved in either direction, and a
    // revision that changes whenever they do.
    this.activityAt = Date.now()
    this.activityRevision = 1
    // The engine's own close handler also releases the hold, so this wrapper
    // must release at most once.
    const releaseOnce = options.release
    let released = false
    this.release = () => {
      if (released) return
      released = true
      releaseOnce()
    }
    this.channel.on('data', (chunk) => { this.#onData(chunk) })
    this.channel.stderr?.on?.('data', (chunk) => { this.#onData(chunk) })
    this.channel.once('close', (code, signal) => { this.#onClose(code, signal) })
    this.channel.once('error', (error) => { this.#fail(error) })
  }

  /** Whether the remote PTY has not yet reported its exit. */
  get running () {
    return !this.exited
  }

  /**
   * Forward one chunk of terminal bytes to the output stream.
   *
   * @param {Buffer|string} chunk - raw terminal bytes.
   */
  #onData (chunk) {
    if (this.exited) return
    this.activityAt = Date.now()
    this.activityRevision += 1
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
    if (!this.output.write(bytes)) {
      // The harness drains on its own schedule; pausing would need flow control
      // back into ssh2, which a channel does not expose. Buffering is bounded by
      // the harness's own scrollback cap, so letting PassThrough queue is right.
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
  #settle (outcome = {}) {
    if (this.settled) return
    this.settled = true
    this.exited = true
    const failure = outcome.error
    // End — never `destroy(error)` — the output stream: the harness reads it in
    // a `for await`, and a destroyed stream would raise an 'error' event on a
    // PassThrough that may have no reader yet (the allocation-failure path
    // terminates a handle before any emulator exists), which crashes the host.
    // The failure travels on `done`, which is where the harness looks for it.
    try { this.output.end() } catch { /* the stream was already torn down */ }
    this.release()
    if (failure === undefined) {
      this.outcome.resolve({
        exitCode: typeof outcome.exitCode === 'number' ? outcome.exitCode : null,
        signal: typeof outcome.signal === 'string' ? outcome.signal : null,
      })
    } else {
      this.outcome.reject(failure)
    }
  }

  /**
   * Settle the terminal when the channel closes.
   *
   * @param {number|null} code - exit status, null when the channel died.
   * @param {string|null} signal - exit signal, when one was reported.
   */
  #onClose (code, signal) {
    this.channelClosed = true
    this.#settle({
      exitCode: typeof code === 'number' ? code : null,
      signal: typeof signal === 'string' ? signal : null,
    })
  }

  /**
   * Settle the terminal on a transport failure.
   *
   * @param {unknown} error - the failure.
   */
  #fail (error) {
    const failure = error instanceof Error ? error : new Error(String(error))
    this.#settle({ error: failure })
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
  async write (data) {
    if (this.settled || this.closed) throw new Error('terminal process has exited')
    const controlOnly = typeof data === 'string' && /^[\u0000-\u001f]*$/u.test(data)
    if (!controlOnly) {
      // The mode is re-read per write (see the class docs): a shell opened under
      // `workspace-write` and narrowed to `read-only` afterwards must stop taking
      // commands immediately.
      assertRemoteCommandAllowed(this.modeReader?.(), 'send input to a remote terminal', this.target)
    }
    // ssh2's Channel._write() drops the callback without calling it when the
    // channel is not `open` (`if (outgoing.state !== 'open') return;`), which
    // would leave this promise pending forever — and the harness runs EVERY
    // terminal operation through one serialized queue, so a single pending
    // promise stops output, input and later attachments for this terminal.
    // Refuse instead: an unprovable accept is reported, never awaited.
    const state = this.channel?.outgoing?.state
    if (state !== undefined && state !== 'open') {
      throw new Error('terminal channel is no longer open')
    }
    await new Promise((resolve, reject) => {
      this.channel.write(data, (error) => {
        if (error !== undefined && error !== null) reject(error)
        else resolve()
      })
    })
    // AFTER the accept, never before: bytes the mode gate refused never reached
    // the shell, so they must not appear as a command that ran.
    this.typing?.feed(data)
    this.activityAt = Date.now()
    this.activityRevision += 1
  }

  /**
   * Resize the remote PTY. `ssh2.Channel.setWindow` takes no callback and
   * returns nothing, so awaiting it would wedge the controller's serialized
   * operation queue; a window change is advisory and fire-and-forget.
   *
   * @returns {Promise<void>} resolves as soon as the change was handed to ssh2.
   */
  async resize (cols, rows) {
    if (this.settled || this.closed) return
    const state = this.channel?.outgoing?.state
    if (state !== undefined && state !== 'open') {
      return
    }
    try {
      this.channel.setWindow(rows, cols, 0, 0)
    } catch (error) {
      // A window change that cannot be sent must not fail the attachment: the
      // terminal still works at its previous size.
      this.logger?.warn?.(`ssh-workspace: remote terminal resize failed: ${String(error?.message ?? error)}`)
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
  async inspectForeground () {
    return undefined
  }

  /**
   * Report terminal activity for the harness's unattended-retention monitor:
   * recently moved bytes → `busy`; quiet → `unknown` (do not close); exited →
   * `idle`. The revision advances on every output/input event.
   */
  async inspectActivity () {
    if (this.exited) return { state: 'idle', revision: this.activityRevision }
    const quietMs = Date.now() - this.activityAt
    return {
      state: quietMs < ACTIVITY_WINDOW_MS ? 'busy' : 'unknown',
      revision: this.activityRevision,
    }
  }

  /**
   * Deliver a signal to the terminal's foreground process as the conventional
   * PTY byte (`\x03` SIGINT, `\x1c` SIGQUIT); other signals are refused rather
   * than silently ignored.
   *
   * @throws {Error} for a signal a terminal cannot express.
   */
  async signalForeground (signal) {
    if (this.exited) throw new Error('terminal process has exited')
    if (signal === 'SIGINT') {
      await this.write('\u0003')
      return this.pid
    }
    if (signal === 'SIGQUIT') {
      await this.write('\u001c')
      return this.pid
    }
    if (signal === 'SIGTERM' || signal === 'SIGKILL' || signal === 'SIGHUP') {
      // Closing the channel makes the remote shell receive SIGHUP, which is the
      // closest available behaviour; terminate() is the documented path.
      await this.terminate()
      return this.pid
    }
    throw new Error(`signal ${signal} is not expressible over an SSH PTY`)
  }

  /**
   * Close the terminal and release its connection hold. Do not wait for the
   * peer's CHANNEL_CLOSE: settle the handle's promises at once and give the
   * peer a short grace period before dropping the channel locally.
   */
  async terminate () {
    if (this.closed) return
    this.closed = true
    try { this.channel.close() } catch { /* channel already gone */ }
    this.#settle({ exitCode: null, signal: null })
    if (!this.channelClosed) {
      const timer = setTimeout(() => {
        if (this.channelClosed) return
        try { this.channel.destroy?.() } catch { /* channel already gone */ }
      }, TERMINATE_RELEASE_MS)
      timer.unref?.()
    }
  }
}

/**
 * Router that opens remote PTYs and falls back to the local primitive.
 */
export class RemoteTerminalRouter {
  constructor (options) {
    this.engine = options.engine
    this.ctx = options.ctx
    this.logger = options.logger
    // The discovered shell inventory, shared with the picker when both halves
    // are installed (`lib/shell.js` keys it by engine). Only READ here,
    // and only for an already-settled answer.
    this.router = options.router
    /**
     * Terminals this router opened, so switching a host off can close them.
     * Weak bookkeeping (the caller owns the handle); an entry removes itself
     * when the handle settles.
     *
     * @type {Set<object>}
     */
    this.handles = new Set()
  }

  /**
   * Close every remote terminal this router opened on one host: a live terminal
   * is command execution and must not outlive a switched-off host.
   *
   * @param {string} alias - host alias.
   * @returns {number} how many terminals were asked to close.
   */
  closeForAlias (alias) {
    let closed = 0
    for (const handle of [...this.handles]) {
      if (handle.alias !== alias) continue
      closed += 1
      try { void handle.terminate?.() } catch { /* the handle is already gone */ }
    }
    return closed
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
  #typingFor (alias, spec) {
    const audit = this.engine?.audit
    if (audit === undefined || audit === null || typeof audit.record !== 'function') return undefined
    const sessionId = typeof spec?.env?.DSH_SESSION_ID === 'string' && spec.env.DSH_SESSION_ID !== ''
      ? spec.env.DSH_SESSION_ID
      : undefined
    return new TerminalTyping({
      onCommit: (line) => {
        audit.record({
          at: Date.now(),
          alias,
          command: line,
          channel: 'terminal',
          origin: 'terminal',
          durationMs: 0,
          exitCode: null,
          timedOut: false,
          ...(sessionId === undefined ? {} : { sessionId }),
        })
      },
    })
  }

  async spawnTerminal (spec) {
    const parts = parseRemoteCwd(spec?.cwd)
    if (parts === undefined) throw new Error('ssh-workspace: spawnTerminal needs an ssh:// cwd')
    this.engine.assertNotDisabled(parts.alias, parts.remotePath)
    this.engine.assertHostEnabled?.(parts.alias)
    // A remote PTY is unconfined command execution: the shell it starts runs as
    // the remote login user. Under `read-only` that is exactly the mutation the
    // mode forbids, so it is refused before a connection is opened.
    assertRemoteCommandAllowed(
      sessionPolicyOf(this.ctx, sessionOfSpec(this.ctx, spec)),
      'open a remote terminal',
      `ssh://${parts.alias}${parts.remotePath}`,
    )
    const cols = Number.isFinite(spec?.cols) && spec.cols > 0 ? Math.floor(spec.cols) : 80
    const rows = Number.isFinite(spec?.rows) && spec.rows > 0 ? Math.floor(spec.rows) : 24
    const term = typeof spec?.terminalType === 'string' && spec.terminalType !== '' ? spec.terminalType : 'xterm-256color'
    //
    // The user picks a shell by name in the sidebar; upstream always executed
    // `sh -l` remotely, so picking "bash" still landed in `sh`. Prefer the exact
    // path the picker listed for THIS host when it is one the discovery saw, and
    // otherwise start the same shell family by name (whitelist), falling back to
    // `sh -l`. The lookup is synchronous and never probes: opening a terminal
    // must not turn into a surprise round trip on a host whose menu was never
    // opened.
    const router = this.router ?? shellsRouterFor(this.engine)
    const shellCommand = remoteShellCommand(spec?.argv, router, parts.alias)
    const command = parts.remotePath === '/' ? shellCommand : `cd ${quote(parts.remotePath)} && ${shellCommand}`
    //
    // `spec.signal` bounds the ALLOCATION, not the terminal. The browser
    // terminal's per-request signal aborts as soon as that RPC settles, so
    // scope it to the opening phase; the SSH channel closes when it aborts.
    const opening = new AbortController()
    const forwardAbort = () => {
      opening.abort(spec?.signal?.reason)
    }
    if (spec?.signal?.aborted === true) forwardAbort()
    else spec?.signal?.addEventListener?.('abort', forwardAbort, { once: true })
    let opened
    try {
      opened = await this.engine.openChannel(parts.alias, command, {
        signal: opening.signal,
        pty: { cols, rows, term },
      })
    } catch (error) {
      throw error
    } finally {
      spec?.signal?.removeEventListener?.('abort', forwardAbort)
    }
    this.logger?.info?.(`ssh-workspace: opened remote terminal on ${parts.alias} in ${parts.remotePath}`)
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
      typing: this.#typingFor(parts.alias, spec),
    })
    // Track until the handle settles, so a host switch-off can close it. The
    // settle callback is attached here rather than in the handle so this router
    // owns its own bookkeeping and the handle stays unaware of who watches it.
    this.handles.add(handle)
    const forget = () => { this.handles.delete(handle) }
    handle.done.then(forget, forget)
    return handle
  }
}

/**
 * Resolve the session that asked for a terminal, from the spec's environment.
 *
 * Both terminal callers stamp `DSH_SESSION_ID`, but a spec built by hand (or by
 * a future backend) may not. An absent id yields no session, and the mode then
 * falls back to the deployment default rather than being guessed from the cwd.
 *
 * @returns {object | undefined} the session, when one can be found.
 */
function sessionOfSpec (ctx, spec) {
  const id = spec?.env?.DSH_SESSION_ID
  if (typeof id !== 'string' || id === '') return undefined
  const agents = ctx?.get?.('agents') ?? ctx?.agents
  if (agents === undefined || agents === null || typeof agents.get !== 'function') return undefined
  try {
    return agents.get(id)?.session
  } catch {
    return undefined
  }
}

/**
 * Split an `ssh://alias/path` working directory.
 *
 * @returns {{alias: string, remotePath: string} | undefined} the parts, or undefined when local.
 */
function parseRemoteCwd (value) {
  if (!isRemotePath(value)) return undefined
  const match = /^ssh:\/\/([^/]+)(\/.*)?$/u.exec(value)
  if (match === null) return undefined
  return { alias: match[1], remotePath: match[2] !== undefined && match[2] !== '' ? match[2] : '/' }
}

/**
 * Install the remote terminal half onto the live `ctx.subprocess` service.
 * Independent of {@link installRemoteSubprocess}.
 *
 * @param {object} [options.logger] - a Cordis logger, when available.
 * @returns {RemoteTerminalRouter | undefined} the router, or undefined when no `subprocess` service is mounted.
 * @throws {Error} when the mounted service has no `spawnTerminal()` to wrap.
 */
export function installRemoteTerminal (ctx, options) {
  const target = ctx.get('subprocess')
  if (target === undefined || target === null) return undefined
  if (target[INSTALLED] !== undefined) return target[INSTALLED]

  const originalSpawnTerminal = target.spawnTerminal
  if (typeof originalSpawnTerminal !== 'function') {
    throw new Error('ssh-workspace: the mounted ctx.subprocess service has no spawnTerminal() to wrap')
  }
  const local = originalSpawnTerminal.bind(target)
  const router = new RemoteTerminalRouter({ ...options, ctx })
  const spawnTerminal = function (spec) {
    const remote = spec !== null && typeof spec === 'object' && isRemotePath(spec.cwd)
    if (remote) {
      return router.spawnTerminal(spec)
    }
    return local(spec)
  }
  Object.defineProperty(target, 'spawnTerminal', { value: spawnTerminal, writable: true, configurable: true, enumerable: false })
  Object.defineProperty(target, INSTALLED, { value: router, writable: false, configurable: true, enumerable: false })
  // Remember the original so uninstall restores the real method: when the
  // service carried its own `spawnTerminal`, deleting the wrapper would leave
  // the instance without one at all.
  Object.defineProperty(target, ORIGINAL, { value: originalSpawnTerminal, writable: false, configurable: true, enumerable: false })
  options.logger?.info?.('ssh-workspace: took over ctx.subprocess.spawnTerminal for ssh:// cwds')
  return router
}

/**
 * Undo {@link installRemoteTerminal}, restoring the original `spawnTerminal`.
 *
 */
export function uninstallRemoteTerminal (target) {
  if (target === undefined || target === null) return
  if (target[INSTALLED] === undefined) return
  const original = target[ORIGINAL]
  if (original !== undefined) {
    Object.defineProperty(target, 'spawnTerminal', { value: original, writable: true, configurable: true, enumerable: false })
    delete target[ORIGINAL]
  } else if (Object.hasOwn(target, 'spawnTerminal')) {
    delete target.spawnTerminal
  }
  delete target[INSTALLED]
}
