/**
 * Git operations for one Session's working directory: stage, unstage, discard,
 * commit.
 *
 * This is the WRITE half of the "recent commits" strip (its read half is
 * lib/git-history.js). Both halves run through `ctx.subprocess`, which is the
 * seam this plugin took over for `ssh://` working directories, so a remote
 * workspace runs git on the SSH host and a local one runs it here — spelled the
 * same way, gated the same way.
 *
 * What makes it safe to expose behind a button:
 *
 *  - **Four operations, no argv from the request.** Each op maps to one fixed
 *    argv (see {@link gitOpsArgv}); the only variable parts are validated paths
 *    (always after `--`) and, for `commit`, exactly one `-m` argument. There is
 *    no `--force`, no `--hard`, no `-c`, no shell involved.
 *  - **The working directory comes from the Session record**, never from the
 *    request (see lib/git-history.js `resolveSessionCwd`), so the caller cannot
 *    aim git at a directory of their choosing.
 *  - **Paths are normalized first and fenced after.** A path is joined onto the
 *    session's working directory, collapsed lexically (`..` cannot climb out),
 *    and then re-checked against that root — and, under `workspace-write`,
 *    against the session workspace through the same helper the file routes use.
 *  - **`discard` is irreversible, so it is the one op that needs
 *    `confirm: true`.** Restoring tracked files to their last commit cannot be
 *    undone by this plugin (`git restore` has already overwritten the bytes), so
 *    a missing flag is a refusal rather than an assumed yes.
 *
 * Failures are structured values, never throws: git's own stderr last line is
 * the `detail` (bounded), and the route turns the `code` into a status. A
 * directory that is not a repository is a STATE (`notRepository: true`), the
 * same answer the history strip gives, not an error page.
 *
 * The environment deliberately does NOT set `GIT_CONFIG_COUNT=0` (unlike the
 * read half): a commit needs the user's `user.name` / `user.email`, and this
 * plugin has no business overriding the remote host's git identity. When git
 * reports a missing identity anyway, that is its own code so the panel can say
 * "configure git on the remote host" instead of showing a raw fatal line.
 *
 * @module @shiqyka/dsh-ssh-workspace/git-ops
 */

import { isAbsolute, relative as relativeLocal, resolve as resolveLocalPath, sep } from 'node:path'
import { formatRemotePath, isRemotePath, normalizeRemotePath, parseRemotePath } from '../core/protocol.js'
import { isWithinLocalRoot } from '../transfer/transfer-rules.js'
import { workspaceWriteScopeRefusal, writeModeDenialReason, writeModeRefusal } from '../core/mode-gate.js'
import { classifyGitFailure } from './git-history.js'

/** How long one git operation may take before it is abandoned. */
export const GIT_OPS_TIMEOUT_MS = 30_000

/** Grace between a termination request and dropping the transport. */
export const GIT_OPS_TERMINATE_GRACE_MS = 2_000

/** How many paths one request may carry. */
export const GIT_OPS_MAX_PATHS = 500

/** Ceiling for one path spelling, in characters. */
export const GIT_OPS_MAX_PATH_LENGTH = 4096

/** Ceiling for a commit message, in characters. */
export const GIT_COMMIT_MESSAGE_MAX = 500

/** Captured stdout ceiling: one operation's own summary cannot approach this. */
const GIT_OPS_MAX_BYTES = 1024 * 1024

/** Captured stderr ceiling — only the last line is ever surfaced. */
const GIT_OPS_STDERR_MAX_BYTES = 16 * 1024

/** Every operation this module implements, in the order the panel shows them. */
export const GIT_OP_NAMES = Object.freeze(['stage', 'unstage', 'discard', 'commit'])

/**
 * The fixed argv for one operation.
 *
 * Paths always follow a literal `--`, so a file called `--force` is a file.
 * `-m` is followed by exactly one argument, so a message that looks like an
 * option cannot become one (and `normalizeCommitMessage` refuses a leading `-`
 * anyway). `--no-pager` keeps a host with a pager configured from blocking on
 * a terminal that is not there.
 *
 * @param {string} op - one of {@link GIT_OP_NAMES}.
 * @param {string[]} paths - validated pathspecs, relative to the working directory.
 * @param {string} [message] - the commit message, already normalized.
 * @returns {string[]} argv with `git` at index 0.
 */
export function gitOpsArgv (op, paths, message) {
  const spec = Array.isArray(paths) ? paths : []
  switch (op) {
    case 'stage':
      return ['git', '--no-pager', 'add', '--', ...spec]
    case 'unstage':
      return ['git', '--no-pager', 'restore', '--staged', '--', ...spec]
    case 'discard':
      return ['git', '--no-pager', 'restore', '--', ...spec]
    case 'commit':
      return ['git', '--no-pager', 'commit', '-m', typeof message === 'string' ? message : '']
    default:
      // A programming error, not a request answer: the route checks the op
      // against GIT_OP_NAMES before calling, so this branch is unreachable from
      // JSON and throwing here keeps it that way.
      throw new Error(`unknown git operation: ${JSON.stringify(op)}`)
  }
}

/**
 * Normalize a commit message.
 *
 * Trims as a whole (a message of spaces is empty), collapses CRLF to LF so the
 * same text is one commit on every host, allows interior newlines (multi-line
 * messages are ordinary git), and refuses a leading `-` — argv already puts the
 * message after `-m`, but a value that reads like an option should never reach
 * the process at all.
 *
 * @returns {{message: string}|{error: string}} the message, or why it is unusable.
 */
export function normalizeCommitMessage (raw) {
  if (typeof raw !== 'string') return { error: 'a commit message is required' }
  const message = raw.replace(/\r\n?/gu, '\n').trim()
  if (message === '') return { error: 'a commit message cannot be empty' }
  if (message.length > GIT_COMMIT_MESSAGE_MAX) {
    return { error: `a commit message cannot be longer than ${GIT_COMMIT_MESSAGE_MAX} characters` }
  }
  if (message.startsWith('-')) return { error: 'a commit message cannot start with "-"' }
  return { message }
}

/** One path spelling as it must be refused, or undefined when it is acceptable. */
function pathShapeRefusal (raw) {
  if (typeof raw !== 'string' || raw === '') return 'every path must be a non-empty string'
  if (raw.length > GIT_OPS_MAX_PATH_LENGTH) return `a path cannot be longer than ${GIT_OPS_MAX_PATH_LENGTH} characters`
  if (raw.includes('\0')) return 'a path cannot contain a NUL byte'
  if (raw.includes('\n') || raw.includes('\r')) return 'a path cannot contain a line break'
  if (raw.startsWith('-')) return 'a path cannot start with "-"'
  if (isAbsolute(raw) || raw.startsWith('/')) {
    return 'paths must be relative to the Session working directory'
  }
  return undefined
}

/** Whether `child` is `parent` or lies beneath it, for POSIX remote paths. */
function isUnderRemoteRoot (parent, child) {
  if (child === parent) return true
  return child.startsWith(parent === '/' ? '/' : `${parent}/`)
}

/** The pathspec for `target`, relative to `root`, as git spells it. */
function remoteSpec (root, target) {
  if (target === root) return '.'
  return root === '/' ? target.slice(1) : target.slice(root.length + 1)
}

/**
 * Validate and normalize the request's paths for one working directory.
 *
 * The result carries git's own spelling (relative to the working directory), so
 * argv never contains the absolute remote path and the same code works for a
 * local directory.
 *
 * @returns {{paths: string[]}|{error: {code: string, message: string}}} the validated paths.
 */
export function resolveGitPaths (cwd, world, rawPaths, mode, scopeRoot) {
  if (!Array.isArray(rawPaths) || rawPaths.length === 0) {
    return { error: { code: 'bad-paths', message: 'paths must be a non-empty array' } }
  }
  if (rawPaths.length > GIT_OPS_MAX_PATHS) {
    return { error: { code: 'bad-paths', message: `at most ${GIT_OPS_MAX_PATHS} paths may be sent at once` } }
  }
  const everything = rawPaths.filter(raw => raw === '.')
  if (everything.length > 1) {
    return { error: { code: 'bad-paths', message: 'duplicate paths are not sent twice' } }
  }
  if (everything.length === 1 && rawPaths.length > 1) {
    return { error: { code: 'bad-paths', message: 'the whole workspace (".") has to stand alone in paths' } }
  }
  if (everything.length === 1) {
    // `.` means the working directory itself — the one spelling that is legal
    // and not a child. It is the toolbar's "everything" button.
    if (world === 'remote') {
      const parts = parseRemotePath(cwd)
      const refusal = workspaceWriteScopeRefusal(mode, scopeRoot, {
        alias: parts.alias,
        remotePath: parts.remotePath,
        displayPath: formatRemotePath(parts.alias, parts.remotePath),
      })
      if (refusal !== undefined) return { error: { code: 'workspace-scope', message: refusal } }
    }
    return { paths: ['.'] }
  }

  const paths = []
  const seen = new Set()
  for (const raw of rawPaths) {
    const shape = pathShapeRefusal(raw)
    if (shape !== undefined) return { error: { code: 'bad-paths', message: `${shape}: ${JSON.stringify(raw)}` } }
    if (world === 'remote') {
      const parts = parseRemotePath(cwd)
      let target
      try {
        target = normalizeRemotePath(`${parts.remotePath}/${raw}`)
      } catch {
        return { error: { code: 'bad-paths', message: `not a usable path: ${JSON.stringify(raw)}` } }
      }
      // `normalizeRemotePath` collapses `..`, which would silently turn an
      // escape attempt into the root — so containment is checked on the
      // collapsed result, and a path that collapsed back to the root is refused
      // unless it was literally `.` (handled above).
      if (target === parts.remotePath || !isUnderRemoteRoot(parts.remotePath, target)) {
        return {
          error: {
            code: 'outside-workspace',
            message: `"${raw}" is outside the Session working directory ${cwd}`,
          },
        }
      }
      const refusal = workspaceWriteScopeRefusal(mode, scopeRoot, {
        alias: parts.alias,
        remotePath: target,
        displayPath: formatRemotePath(parts.alias, target),
      })
      if (refusal !== undefined) return { error: { code: 'workspace-scope', message: refusal } }
      const spec = remoteSpec(parts.remotePath, target)
      if (!seen.has(spec)) {
        seen.add(spec)
        paths.push(spec)
      }
      continue
    }
    const target = resolveLocalPath(cwd, raw)
    if (!isWithinLocalRoot(cwd, target)) {
      // Only reachable under danger-full-access or an absent policy: the mode
      // fence below runs first for the modes that have a root.
      return { error: { code: 'outside-workspace', message: `"${raw}" is outside the Session working directory ${cwd}` } }
    }
    const spec = relativeLocal(cwd, target).split(sep).join('/')
    if (spec === '' || spec === '.') {
      return { error: { code: 'bad-paths', message: `"${raw}" does not name a path inside the working directory` } }
    }
    if (!seen.has(spec)) {
      seen.add(spec)
      paths.push(spec)
    }
  }
  return { paths }
}

/** One message from an unknown thrown value. */
function messageOf (error) {
  return error instanceof Error ? error.message : String(error)
}

/** The last non-empty line of git's stderr, bounded. */
export function lastLine (text) {
  const lines = String(text ?? '').split('\n')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const trimmed = lines[index].trim()
    if (trimmed !== '') return trimmed.slice(0, 500)
  }
  return ''
}

/** The first non-empty line of git's stdout, bounded — the one-line summary. */
function firstLine (text) {
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim()
    if (trimmed !== '') return trimmed.slice(0, 300)
  }
  return ''
}

/**
 * Whether git's stderr says the host has no identity to commit with.
 *
 * Matched by text because that is the only signal git gives; `LC_ALL=C` in the
 * spawn environment is what keeps these phrases English on a localized host.
 *
 */
export function isIdentityFailure (stderr) {
  const text = typeof stderr === 'string' ? stderr : ''
  return /please tell me who you are/iu.test(text) ||
    /author identity unknown/iu.test(text) ||
    /unable to auto-detect email address/iu.test(text) ||
    /empty ident name/iu.test(text)
}

/**
 * Whether git's stderr says there was nothing to commit.
 *
 * Not a failure: the toolbar is idempotent, and "nothing to commit" is the
 * answer when the user clicks commit twice.
 *
 */
export function isNothingToCommit (stderr) {
  return /nothing to commit/iu.test(typeof stderr === 'string' ? stderr : '')
}

/** Normalize collected-output readers into text, tolerating provider shapes. */
function collectedText (reader) {
  if (reader === null || reader === undefined) return { text: '', lossy: false }
  try {
    if (typeof reader.readFrom === 'function') {
      const window = reader.readFrom(0)
      return {
        text: typeof window?.text === 'string' ? window.text : '',
        lossy: window?.lossy === true,
      }
    }
    if (typeof reader.text === 'string') return { text: reader.text, lossy: false }
  } catch { /* reader unavailable — report no output */ }
  return { text: '', lossy: false }
}

/**
 * Run one git operation.
 *
 * @param {{subprocess?: object, cwd: string, world: 'remote'|'local', mode?: string, scopeRoot?: string, audit?: (entry: object) => void}} deps
 *   the resolved execution context: the subprocess seam, the Session's working
 *   directory (resolved by the caller from the Session record), its world, the
 *   effective sandbox mode, the workspace-write scope root, and an audit sink.
 * @param {{op: string, paths?: string[], message?: string, confirm?: boolean}} request
 *   the request body, already JSON-parsed.
 * @returns {Promise<object>} the structured result: `{ok: true, …}` or `{ok: false, code, message, …}`.
 */
export async function runGitOp (deps, request) {
  const { subprocess, cwd, world, mode, scopeRoot, audit } = deps ?? {}
  const op = typeof request?.op === 'string' ? request.op : ''
  const paths = Array.isArray(request?.paths) ? request.paths : undefined
  const recordedPaths = paths === undefined ? 0 : paths.length
  const refuse = (code, message, extra = {}) => {
    try {
      audit?.({
        command: `git ${op === '' ? '(no operation)' : op} -- ${recordedPaths} path(s)`,
        channel: 'git',
        cwd: typeof cwd === 'string' ? cwd : '',
        refused: true,
        error: message,
      })
    } catch { /* a log that can fail the operation it describes is worse than none */ }
    return { ok: false, code, message, ...extra }
  }

  if (!GIT_OP_NAMES.includes(op)) {
    return refuse('bad-op', `op must be one of ${GIT_OP_NAMES.join(', ')}`)
  }
  const modeRefusal = writeModeRefusal(mode, `git ${op}`, 'run')
  if (modeRefusal !== undefined) {
    const reason = writeModeDenialReason(mode)
    return refuse('mode-denied', modeRefusal, reason === undefined ? {} : { readOnlyReason: reason })
  }
  if (typeof cwd !== 'string' || cwd === '' || (world !== 'remote' && world !== 'local')) {
    return refuse('invalid-cwd', 'the Session working directory is not a usable path')
  }
  if (subprocess === null || subprocess === undefined || typeof subprocess.spawn !== 'function') {
    return refuse('subprocess-unavailable', 'this Host composes no subprocess service, so git cannot be run')
  }
  if (op === 'commit' && request?.confirm === false) {
    // Listed before the confirm requirement below only so the intent is clear:
    // commit never requires a confirmation, discard always does.
    return refuse('bad-confirm', 'commit does not take a confirmation flag')
  }
  if (op === 'discard' && request?.confirm !== true) {
    return refuse(
      'confirm-required',
      'discard restores tracked files to their last commit and cannot be undone by this plugin, so it needs confirm: true',
    )
  }

  let argv
  if (op === 'commit') {
    const normalized = normalizeCommitMessage(request?.message)
    if (normalized.error !== undefined) return refuse('bad-message', normalized.error)
    argv = gitOpsArgv(op, [], normalized.message)
  } else {
    const resolved = resolveGitPaths(cwd, world, paths, mode, scopeRoot)
    if (resolved.error !== undefined) return refuse(resolved.error.code, resolved.error.message)
    argv = gitOpsArgv(op, resolved.paths)
  }

  const timeout = AbortSignal.timeout(GIT_OPS_TIMEOUT_MS)
  let handle
  try {
    handle = subprocess.spawn({
      argv,
      cwd,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: GIT_OPS_MAX_BYTES },
        stderr: { maxBytes: GIT_OPS_STDERR_MAX_BYTES },
      },
      graceMs: GIT_OPS_TERMINATE_GRACE_MS,
      signal: timeout,
      // NO GIT_CONFIG_COUNT here: commit needs the user's identity, which lives
      // in the host's own git config. The rest still applies — a write must not
      // wait on a credential prompt or leave optional lock files behind, and
      // the diagnostics this module matches by text must be English.
      env: {
        GIT_TERMINAL_PROMPT: '0',
        GIT_OPTIONAL_LOCKS: '0',
        LC_ALL: 'C',
        LANGUAGE: 'C',
      },
    })
  } catch (error) {
    return refuse('spawn-failed', messageOf(error))
  }

  let outcome
  try {
    outcome = await handle.done
  } catch (error) {
    if (timeout.aborted) {
      return refuse('timeout', `git ${op} timed out after ${GIT_OPS_TIMEOUT_MS} ms`)
    }
    return refuse('spawn-failed', messageOf(error))
  }
  const stdout = collectedText(handle.collected?.stdout)
  const stderr = collectedText(handle.collected?.stderr)
  const exitCode = outcome?.exitCode
  const failed = timeout.aborted || (typeof exitCode === 'number' && exitCode !== 0)
  const output = firstLine(stdout.text)

  try {
    audit?.({
      command: `git ${op === 'commit' ? 'commit' : `${op} -- ${argv.length - 4} path(s)`}`,
      channel: 'git',
      cwd,
      exitCode: typeof exitCode === 'number' ? exitCode : null,
      timedOut: timeout.aborted,
      ...(failed ? { refused: false, error: lastLine(stderr.text) } : {}),
    })
  } catch { /* see refuse() */ }

  if (timeout.aborted) {
    return { ok: false, code: 'timeout', message: `git ${op} timed out after ${GIT_OPS_TIMEOUT_MS} ms`, cwd, world }
  }
  if (typeof exitCode !== 'number' || exitCode === 0) {
    return {
      ok: true,
      op,
      cwd,
      world,
      output,
      ...(stdout.lossy ? { truncated: true } : {}),
    }
  }

  const detail = lastLine(stderr.text)
  const failure = classifyGitFailure(stderr.text)
  if (failure.kind === 'not-repository') {
    // A state, not an error: the panel says "this directory is not a git
    // repository" in one grey line, exactly like the history strip does.
    return { ok: true, op, cwd, world, output, notRepository: true }
  }
  if (op === 'commit' && isNothingToCommit(stderr.text)) {
    return { ok: true, op, cwd, world, output, nothingToCommit: true }
  }
  if (op === 'commit' && isIdentityFailure(stderr.text)) {
    return {
      ok: false,
      code: 'git-identity',
      message: 'git on this host has no user.name / user.email to commit with — set them there ' +
        '(`git config --global user.name …` and `user.email …`), then commit again',
      detail,
      cwd,
      world,
    }
  }
  return {
    ok: false,
    code: 'git-failed',
    message: `git ${op} failed (exit ${exitCode})${detail === '' ? '' : `: ${detail}`}`,
    detail,
    cwd,
    world,
  }
}

/**
 * Whether a value is a remote spelling this module can fence.
 *
 * Exported so the route can classify a Session's working directory once and
 * reuse the answer for the response body.
 *
 * @param {string} cwd - the Session working directory.
 * @returns {boolean} true for a well-formed `ssh://` path.
 */
export function isRemoteCwd (cwd) {
  if (typeof cwd !== 'string' || !isRemotePath(cwd)) return false
  try {
    parseRemotePath(cwd)
    return true
  } catch {
    return false
  }
}
