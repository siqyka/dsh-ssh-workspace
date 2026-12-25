/**
 * Take over the live `ctx.shell` so commands whose workdir names a remote
 * target run on the remote host. The shell seam allows ONE executor per
 * context, so this patches that instance (`execute` as an own property) and
 * forwards every other spec to the original method.
 *
 * A workdir reaches the seam in one of three shapes:
 *   - `ssh://<alias>/<abs>`, including the Windows-separator spelling the Host
 *     produces when it joins a relative path (`ssh://box/ws\sub`), normalised
 *     to `/` before the remote shell sees it;
 *   - a bare POSIX absolute path from a remote session, resolved against the
 *     session host, EXCEPT a tree the configured local passthrough claims;
 *   - anything else (local Windows paths, relative names, `local:` spellings)
 *     goes to the local executor untouched.
 *
 * The remote half reuses `engine.acquire()` (the pooled ssh2 connection) and
 * returns a `ShellProcess` handle: live status/exitCode/signal fields,
 * non-consuming `observed` readers, `done` that never rejects, `kill()`, and a
 * `result()` carrying the foreground projection. Output stays in a per-stream
 * tail window like the local collector.
 *
 * A remote command runs with the remote login user's full permissions; the
 * local file sandbox does not cross SSH. `sandboxPolicy` is therefore applied
 * as refusal only: a `read-only` spec is rejected (see `mode-gate.js`), other
 * modes run unchanged, and the model-facing announcement says so.
 *
 * Audit: this path bypasses `engine.exec()`, so it records its own row (one
 * per run that opened a channel) with the caller's command, remote workdir,
 * `channel: 'shell'`, and the spec's `DSH_SESSION_ID`.
 *
 * @module @shiqyka/dsh-ssh-workspace/patch-shell
 */

import { StringDecoder } from 'node:string_decoder'
import { isRemotePath, parseRemotePath, resolveRemoteShellWorkdir } from '../core/protocol.js'
import { learnCaptureSpelling } from '../fs/capture-paths.js'
import { channelExecOptions } from '../engine/engine.js'
import { ByteWindow } from '../core/byte-window.js'
import { remoteEnvEntries } from '../core/remote-env.js'
import { shellQuote } from '../core/shared.js'
import { assertRemoteCommandAllowed, specModeOf } from '../core/mode-gate.js'

/** Instance marker proving this module already patched the service. */
export const INSTALLED = Symbol.for('dsh-ssh-workspace.shell-installed')

/** Per-stream tail window when the spec declares none. */
const DEFAULT_WINDOW_BYTES = 64 * 1024

/**
 * Grace between a kill request and dropping the connection anyway. A healthy
 * ssh2 channel reports `close` right after the request; this bounds the wait
 * when the transport is already dead, so a handle cannot hang a foreground
 * call or pin a job as running forever.
 */
const KILL_GRACE_MS = 5000

/**
 * The session that asked, when the spec carries one. The id travels in
 * `DSH_SESSION_ID` in either `env` (caller) or `dshEnv` (tool layer).
 *
 * @param {object} [spec] - a resolved execution spec.
 * @returns {string | undefined} the session id, or undefined when unowned.
 */
function sessionIdOfSpec (spec) {
  for (const source of [spec?.env, spec?.dshEnv]) {
    if (source === null || typeof source !== 'object') continue
    const value = source.DSH_SESSION_ID
    if (typeof value === 'string' && value !== '') return value
  }
  return undefined
}

/**
 * The `ssh://` session directory a shell spec belongs to, when one can be read.
 *
 * The per-call sandbox policy already carries the session's workspace root,
 * which for a remote session is the header cwd. A spec that only names its
 * owner (through `DSH_SESSION_ID` in `env` / `dshEnv`, or
 * `sandboxPolicy.sessionId`) falls back to the live sessions service, so a
 * bash / pwsh call still routes to the right host when the policy shape omits
 * `workspaceRoot` or carries a localised one.
 *
 * @param {object} [spec] - the resolved execution spec.
 * @param {object} [sessions] - the live `sessions` service, when mounted.
 * @returns {string | undefined} the `ssh://` session cwd, or undefined.
 */
function sessionCwdOfSpec (spec, sessions) {
  const workspaceRoot = spec?.sandboxPolicy?.workspaceRoot
  if (typeof workspaceRoot === 'string' && isRemotePath(workspaceRoot)) return workspaceRoot
  const policySessionId = spec?.sandboxPolicy?.sessionId
  const owner = sessionIdOfSpec(spec) ?? (
    typeof policySessionId === 'string' && policySessionId !== '' ? policySessionId : undefined
  )
  if (owner === undefined || typeof sessions?.get !== 'function') return undefined
  try {
    const cwd = sessions.get(owner)?.header?.cwd
    return typeof cwd === 'string' && isRemotePath(cwd) ? cwd : undefined
  } catch {
    // A session that cannot be read (disposed store, malformed record) leaves
    // the spec to the local executor; a routing decision must not throw.
    return undefined
  }
}

/**
 * Which executor one shell spec goes to: the local one, or one remote host.
 * The workdir rules live in {@link resolveRemoteShellWorkdir}; this adds the
 * parsed remote parts the router needs, so callers (and tests) can assert the
 * exact target without duplicating the spelling rules.
 *
 * @param {object} spec - the resolved execution spec.
 * @param {{sessionCwd?: string, isLocalPassthrough?: (candidate: string) => boolean}} [options] - routing context.
 * @returns {{kind: 'local'} | {kind: 'remote', workdir: string, alias: string, remotePath: string}} the target.
 * @throws {Error} when the workdir is a malformed `ssh://` spelling (see {@link parseRemotePath}).
 */
export function resolveShellExecutionTarget (spec, options = {}) {
  if (spec === null || typeof spec !== 'object') return { kind: 'local' }
  const verdict = resolveRemoteShellWorkdir(spec.workdir, options)
  if (verdict.kind !== 'remote') return { kind: 'local' }
  const parts = parseRemotePath(verdict.workdir)
  return { kind: 'remote', workdir: verdict.workdir, alias: parts.alias, remotePath: parts.remotePath }
}

/**
 * A per-stream output window. Offsets callers hold are BYTE offsets, so the
 * window counts bytes rather than UTF-16 code units.
 *
 * @param {number} cap - retained bytes per stream; 0 means unbounded.
 * @returns {{push: Function, readFrom: Function, final: Function}} the window.
 */
function makeWindow (cap) {
  const tail = new ByteWindow(cap > 0 ? cap : undefined)
  return {
    push: chunk => tail.push(chunk),
    readFrom: fromByte => tail.readFrom(fromByte),
    final: () => tail.finalize(),
  }
}

/** The per-stream window budget a resolved spec declares. */
function windowCap (spec) {
  const declared = Number(spec?.stdoutMaxBytes)
  return Number.isFinite(declared) && declared > 0 ? declared : DEFAULT_WINDOW_BYTES
}

/**
 * The remote shell script one spec runs: environment re-exports (DSH_* facts
 * through `dshEnv`), the workdir change, then the caller's command verbatim.
 * POSIX syntax by contract — the remote side is not PowerShell.
 *
 * @param {object} spec - a resolved execution spec (workdir remote).
 * @param {{remotePath: string}} parts - the parsed workdir.
 * @returns {string} the script handed to the remote login shell.
 */
function remoteScript (spec, parts) {
  const assignments = remoteEnvEntries(spec.env, spec.dshEnv)
    .map(([key, value]) => `export ${key}=${shellQuote(value)}`)
  const prelude = assignments.length > 0 ? `${assignments.join('; ')}; ` : ''
  return `${prelude}cd ${shellQuote(parts.remotePath)} && ${spec.command}`
}

/**
 * A settled handle for a remote run that never produced a process (connect
 * failed, or aborted before start): `done` fulfills, the failure note is
 * readable from stderr, and `result()` rejects (aborts settle as `aborted`).
 *
 * @param {object} spec - the resolved execution spec.
 * @param {{note?: string, error?: Error, aborted?: boolean}} failure - the outcome.
 * @returns {object} a contract-shaped process handle.
 */
function settledHandle (spec, failure) {
  const stdout = makeWindow(0)
  const stderr = makeWindow(0)
  if (typeof failure.note === 'string' && failure.note !== '') stderr.push(failure.note)
  let stdoutOffset = 0
  let stderrOffset = 0
  return {
    status: 'killed',
    exitCode: null,
    signal: null,
    observed: { stdout, stderr },
    done: Promise.resolve(),
    readOutput: () => {
      const out = stdout.readFrom(stdoutOffset)
      const err = stderr.readFrom(stderrOffset)
      stdoutOffset = out.nextOffset
      stderrOffset = err.nextOffset
      const separator = out.text.length > 0 && !out.text.endsWith('\n') ? '\n' : ''
      return {
        delta: out.text + (err.text.length > 0 ? `${separator}[stderr]\n${err.text}` : ''),
        lossy: out.lossy || err.lossy,
      }
    },
    kill: () => false,
    result: () => failure.error === undefined
      ? Promise.resolve({
        exitCode: null,
        signal: null,
        timedOut: false,
        aborted: failure.aborted === true,
        timeoutMs: spec.timeoutMs,
        stdout: { text: '', truncated: false },
        stderr: stderr.final(),
      })
      : Promise.reject(failure.error),
  }
}

/**
 * The remote half of the shell seam: one `ssh://` workdir spec, one command
 * on the named host, one live handle.
 */
class RemoteShellRouter {
  /**
   * @param {object} options - install options.
   * @param {import('../engine/engine.js').SshWorkspaceEngine} options.engine - live SSH engine.
   * @param {object} [options.logger] - a Cordis logger, when available.
   */
  constructor ({ engine, logger }) {
    this.engine = engine
    this.logger = logger
  }

  /**
   * Run one resolved spec on the remote host. The returned handle settles on
   * infrastructure failures and never rejects; `done` settles once with exit
   * facts; `onExpiry: 'kill'` arms this executor's deadline while `'none'`
   * leaves expiry to the caller (the jobs registry).
   *
   * @param {object} spec - a resolved execution spec whose workdir is remote.
   * @returns {Promise<object>} the live process handle.
   * @throws {Error} when the workdir uses the scheme but names no usable target.
   */
  async execute (spec) {
    const parts = parseRemotePath(spec.workdir)
    // A detached workspace runs nothing. Refused before the script is built so
    // the caller sees the workspace state rather than a shell failure.
    this.engine.assertNotDisabled(parts.alias, parts.remotePath)
    // A `read-only` session must not run arbitrary commands here either. The
    // bash/pwsh tools resolve the per-call policy and stamp it on the spec, but
    // the local executor is the only thing that would ACT on it by wrapping the
    // command in a kernel sandbox — and that wrap cannot cross SSH. So the check
    // has to happen here, in the half that replaces the local executor.
    assertRemoteCommandAllowed(specModeOf(spec), 'run a remote command', `ssh://${parts.alias}${parts.remotePath}`)
    const script = remoteScript(spec, parts)

    if (spec.signal?.aborted === true) return settledHandle(spec, { aborted: true })

    const startedAt = Date.now()
    const sessionId = sessionIdOfSpec(spec)
    // One row per run, whoever settles it first. Nothing is recorded until a
    // channel exists: an aborted call, a dead connection and a mode refusal all
    // mean the command never reached the host, and a log that claims otherwise
    // is worse than a gap.
    let audited = false
    const auditRun = (facts) => {
      if (audited) return
      audited = true
      const audit = this.engine?.audit
      if (audit === undefined || audit === null || typeof audit.record !== 'function') return
      try {
        audit.record({
          at: startedAt,
          alias: parts.alias,
          // The caller's command, not `remoteScript`'s wrapper: the environment
          // re-exports and the `cd` prefix are how it ran, not what was asked.
          command: typeof spec.command === 'string' ? spec.command : '',
          cwd: parts.remotePath,
          channel: 'shell',
          origin: 'shell',
          durationMs: Date.now() - startedAt,
          exitCode: typeof facts.exitCode === 'number' ? facts.exitCode : null,
          timedOut: facts.timedOut === true,
          ...(facts.error === undefined ? {} : { error: facts.error }),
          ...(sessionId === undefined ? {} : { sessionId }),
        })
      } catch { /* the audit never fails the command it describes */ }
    }

    const cap = windowCap(spec)
    const stdout = makeWindow(cap)
    const stderr = makeWindow(cap)
    const outDecoder = new StringDecoder('utf8')
    const errDecoder = new StringDecoder('utf8')

    let settled = false
    let timedOut = false
    let aborted = false
    let killedByUs = false
    let providerFailure
    let record
    let stream
    let timer
    let killGrace
    let stdoutOffset = 0
    let stderrOffset = 0
    let resultPromise
    let resolveDone
    const done = new Promise((resolve) => { resolveDone = resolve })

    /** One-time teardown: timers, the abort listener, and the in-flight slot. */
    const release = () => {
      if (timer !== undefined) clearTimeout(timer)
      if (killGrace !== undefined) clearTimeout(killGrace)
      spec.signal?.removeEventListener?.('abort', onAbort)
      if (record !== undefined) {
        record.inFlight -= 1
        record.idleAt = Date.now()
      }
    }

    /** Stamp exit facts and fulfill `done` (exactly once). */
    const settleWith = (code, signalName) => {
      if (settled) return
      settled = true
      stdout.push(outDecoder.end())
      stderr.push(errDecoder.end())
      proc.exitCode = typeof code === 'number' ? code : null
      proc.signal = typeof signalName === 'string' && signalName !== ''
        ? signalName
        : killedByUs ? 'KILL' : null
      proc.status = killedByUs || proc.signal !== null ? 'killed' : 'completed'
      if (stream !== undefined) auditRun({ exitCode: proc.exitCode, timedOut })
      release()
      resolveDone()
    }

    /** The infrastructure-failure path: note on stderr, `result()` rejects. */
    const fail = (error) => {
      if (settled) return
      settled = true
      providerFailure = error
      let detail = 'unprintable provider failure'
      try {
        detail = String(error?.message ?? error)
      } catch { /* unprintable */ }
      stdout.push(outDecoder.end())
      stderr.push(`${errDecoder.end()}ssh exec failed before reporting an outcome: ${detail}`)
      proc.status = 'killed'
      if (stream !== undefined) auditRun({ exitCode: null, timedOut, error: detail })
      release()
      resolveDone()
    }

    /**
     * Request termination of the remote command. The channel gets an explicit
     * KILL signal and is closed; a grace timer drops the whole connection if
     * `close` never arrives, so the handle cannot hang.
     */
    const requestTermination = () => {
      if (stream !== undefined) {
        try { stream.signal('KILL') } catch { /* channel gone */ }
        try { stream.close() } catch { /* channel gone */ }
      }
      if (killGrace === undefined) {
        killGrace = setTimeout(() => {
          if (settled || record === undefined) return
          record.broken = true
          this.engine.closeRecord(parts.alias, record)
        }, KILL_GRACE_MS)
        if (typeof killGrace.unref === 'function') killGrace.unref()
      }
    }

    function onAbort () {
      aborted = true
      kill()
    }

    function kill () {
      if (proc.status !== 'running') return false
      killedByUs = true
      proc.status = 'killed'
      requestTermination()
      return true
    }

    const proc = {
      status: 'running',
      exitCode: null,
      signal: null,
      observed: { stdout, stderr },
      done,
      readOutput: () => {
        const out = stdout.readFrom(stdoutOffset)
        const err = stderr.readFrom(stderrOffset)
        stdoutOffset = out.nextOffset
        stderrOffset = err.nextOffset
        const separator = out.text.length > 0 && !out.text.endsWith('\n') ? '\n' : ''
        return {
          delta: out.text + (err.text.length > 0 ? `${separator}[stderr]\n${err.text}` : ''),
          lossy: out.lossy || err.lossy,
        }
      },
      kill,
      result: () => {
        resultPromise ??= done.then(() => {
          if (providerFailure !== undefined) throw providerFailure
          return {
            exitCode: proc.exitCode,
            signal: proc.signal,
            timedOut,
            aborted: aborted && !timedOut,
            timeoutMs: spec.timeoutMs,
            stdout: stdout.final(),
            stderr: stderr.final(),
          }
        })
        return resultPromise
      },
    }

    if (spec.onExpiry === 'kill') {
      const budget = Number.isFinite(spec.timeoutMs) && spec.timeoutMs > 0 ? spec.timeoutMs : 120_000
      timer = setTimeout(() => {
        timedOut = true
        kill()
      }, budget)
      if (typeof timer.unref === 'function') timer.unref()
    }
    if (spec.signal !== undefined && spec.signal !== null) {
      spec.signal.addEventListener('abort', onAbort, { once: true })
    }

    try {
      record = await this.engine.acquire(parts.alias)
    } catch (error) {
      fail(error)
      return proc
    }
    record.idleAt = Date.now()
    record.inFlight += 1

    // A deadline or abort that fired while the connection was being
    // established settles the handle without ever sending the command.
    if (proc.status !== 'running') {
      if (!settled) settleWith(null, null)
      return proc
    }

    try {
      stream = await new Promise((resolve, reject) => {
        // channelExecOptions expresses the host's agent-forwarding wish on
        // this command channel; ssh2 keeps it inert without a connection agent.
        record.client.exec(script, channelExecOptions(record), (error, channel) => {
          if (error !== undefined && error !== null) reject(error)
          else resolve(channel)
        })
      })
    } catch (error) {
      fail(error)
      return proc
    }

    if (proc.status !== 'running') {
      // Killed during the exec round-trip: close the fresh channel; its close
      // event (or the grace timer) settles the handle.
      requestTermination()
    }

    stream.on('data', (chunk) => { stdout.push(outDecoder.write(chunk)) })
    stream.stderr.on('data', (chunk) => { stderr.push(errDecoder.write(chunk)) })
    stream.on('close', (code, signalName) => {
      if (settled) return
      // ssh2 leaves `code` as `undefined` unless an exit-status or exit-signal
      // arrived, so BOTH null and undefined mean "the command never reported".
      // Testing `code === null` alone let a dropped transport settle as a
      // successful completion with `exitCode: null`.
      if (!killedByUs && code == null && (signalName === null || signalName === undefined)) {
        // No exit status and no signal: the channel died with the transport.
        fail(new Error('ssh-workspace: the SSH connection dropped before the command reported an exit status'))
        return
      }
      settleWith(code, signalName)
    })
    stream.on('error', (error) => { fail(error) })
    stream.end(spec.stdin !== undefined ? String(spec.stdin) : undefined)

    this.logger?.debug?.(`ssh-workspace: exec on ${parts.alias} in ${parts.remotePath}`)
    return proc
  }
}

/**
 * Install the remote half onto the live `ctx.shell` service.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 * @param {object} options - install options.
 * @param {import('../engine/engine.js').SshWorkspaceEngine} options.engine - live SSH engine.
 * @param {object} [options.logger] - a Cordis logger, when available.
 * @param {{matches?: (candidate: string) => boolean}} [options.passthrough] - live
 *   local-path passthrough matcher; a bare POSIX `workdir` it claims stays local.
 * @returns {RemoteShellRouter | undefined} the router, or undefined when no `shell` service is mounted.
 * @throws {Error} when the mounted executor has no `execute()` to wrap.
 */

export function installRemoteShell (ctx, options) {
  const target = ctx.get('shell')
  if (target === undefined || target === null) return undefined
  if (target[INSTALLED] !== undefined) return target[INSTALLED]

  const originalExecute = target.execute
  if (typeof originalExecute !== 'function') {
    throw new Error('ssh-workspace: the mounted ctx.shell service has no execute() to wrap')
  }
  const local = originalExecute.bind(target)
  const router = new RemoteShellRouter(options)
  // The sessions service is optional: a composition without it still routes
  // from `sandboxPolicy.workspaceRoot` alone. A throwing `ctx.get` (disposed
  // fiber, host without service lookup) simply means "no fallback cwd".
  let sessions
  try {
    sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
  } catch {
    // A throwing `ctx.get` (disposed fiber, host without service lookup) means
    // "no sessions fallback"; routing still works from `workspaceRoot` alone.
    sessions = undefined
  }
  const execute = function (spec) {
    const target = resolveShellExecutionTarget(spec, {
      sessionCwd: sessionCwdOfSpec(spec, sessions),
      isLocalPassthrough: (candidate) => options.passthrough?.matches?.(candidate) === true,
    })
    if (target.kind === 'remote') {
      // A command is the moment this session demonstrates where it actually
      // works. Remembering that directory is what lets the Host's own
      // change-tracker capture (a bare remote path, see capture-paths.js) find
      // the file again; nothing here authorizes a read, the shim still checks
      // the mounted root.
      const routed = { ...spec, workdir: target.workdir }
      learnCaptureSpelling(routed.workdir, {
        generationOf: (alias) => options.engine?.generationOf?.(alias)?.generation ?? 0,
      })
      return router.execute(routed)
    }
    return local(spec)
  }
  Object.defineProperty(target, 'execute', { value: execute, writable: true, configurable: true, enumerable: false })
  Object.defineProperty(target, INSTALLED, { value: router, writable: false, configurable: true, enumerable: false })
  options.logger?.info?.('ssh-workspace: took over ctx.shell for ssh:// workdirs')
  return router
}

/**
 * Undo {@link installRemoteShell}, restoring the original `execute`.
 *
 * @param {object | undefined} target - the patched service instance.
 * @returns {void}
 */
export function uninstallRemoteShell (target) {
  if (target === undefined || target === null) return
  if (target[INSTALLED] === undefined) return
  if (Object.hasOwn(target, 'execute')) delete target.execute
  delete target[INSTALLED]
}
