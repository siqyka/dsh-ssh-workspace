/**
 * Read-only Git working-tree status for one file-tree root.
 *
 * This is a sibling of `git-history.js`, not a subcommand of it: history reads
 * commits for the Session directory, while this serves the file tree's current
 * status for a root the browser is allowed to show. The command is fixed and
 * read-only; the working directory is either the Session's own directory or a
 * root proven to live inside the Session's workspace (or an additional
 * directory the Host already grants it). Nothing from the request is ever
 * passed as a git argument.
 *
 * @module @shiqyka/dsh-ssh-workspace/git-status
 */

import { resolve as resolveLocal, sep } from 'node:path'
import { classifyCwd, classifyGitFailure, collectedText, isValidSessionId, resolveSessionCwd } from './git-history.js'
import { formatRemotePath, parseRemotePath } from '../core/protocol.js'
import { KINDS } from '../core/diagnostics.js'

/** Local git status budget: a working tree read must not stall the tree. */
export const GIT_STATUS_LOCAL_TIMEOUT_MS = 3_000

/** Remote git status budget: SSH adds a round trip and sometimes a slow host. */
export const GIT_STATUS_REMOTE_TIMEOUT_MS = 10_000

/** Grace between a termination request and dropping the transport. */
export const GIT_STATUS_TERMINATE_GRACE_MS = 2_000

/** Captured stdout ceiling. A larger answer is truncated rather than unbounded. */
export const GIT_STATUS_MAX_BYTES = 1024 * 1024

/** Captured stderr ceiling — only the first diagnostic line is surfaced. */
const GIT_STATUS_STDERR_MAX_BYTES = 16 * 1024

/** Captured prefix ceiling — `git rev-parse --show-prefix` is one path. */
const GIT_STATUS_PREFIX_MAX_BYTES = 4 * 1024

/** Maximum parsed entries returned to one file-tree root. */
export const GIT_STATUS_MAX_ENTRIES = 5000

/** Fixed git status argv. The only variable part of a read is the cwd. */
export function gitStatusArgv () {
  return [
    'git',
    '--no-pager',
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=normal',
  ]
}

/** Read-only prefix of the tree root inside its repository. */
export function gitStatusPrefixArgv () {
  return [
    'git',
    '--no-pager',
    '-c',
    'core.quotePath=false',
    'rev-parse',
    '--show-prefix',
  ]
}

const CONFLICT_CODES = new Set(['DD', 'AA', 'UU', 'AU', 'UA', 'DU', 'UD'])
const STATUS_LETTERS = Object.freeze({
  M: 'M',
  A: 'A',
  D: 'D',
  R: 'R',
  C: 'A',
  T: 'M',
})

/**
 * Map one porcelain XY pair to the single badge letter.
 *
 * Conflicts win over everything; untracked files are `U`; otherwise the
 * worktree column speaks first and the index column answers when it is blank.
 */
function statusLetterOf (xy) {
  if (CONFLICT_CODES.has(xy)) return '!'
  if (xy === '??') return 'U'
  const worktree = xy[1]
  const index = xy[0]
  const significant = worktree !== ' ' ? worktree : index
  return STATUS_LETTERS[significant] ?? null
}

/**
 * Parse `git status --porcelain=v1 -z` output.
 *
 * In `-z` form every record is NUL-terminated. A rename or copy record is
 * followed by one independent old-path record; consuming it is essential,
 * or the old path is misread as a status line. Untracked directories arrive
 * as `?? dir/` and are skipped because they have no file row to decorate.
 *
 * @param {string} text - raw stdout.
 * @param {number} [maxEntries] - maximum entries to return.
 * @returns {{entries: Array<{path: string, status: string}>, truncated: boolean}}
 */
export function parsePorcelainStatus (text, maxEntries = GIT_STATUS_MAX_ENTRIES) {
  const cap = Number.isFinite(maxEntries) ? Math.max(0, Math.trunc(maxEntries)) : GIT_STATUS_MAX_ENTRIES
  const entries = []
  let truncated = false
  if (typeof text !== 'string' || text === '') return { entries, truncated }
  const records = text.split('\u0000')
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i]
    if (record === '') continue
    if (record.length < 4 || record[2] !== ' ') continue
    const xy = record.slice(0, 2)
    const path = record.slice(3)
    if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') {
      i += 1
    }
    if (path === '') continue
    if (xy === '??' && path.endsWith('/')) continue
    const status = statusLetterOf(xy)
    if (status === null) continue
    if (entries.length >= cap) {
      truncated = true
      break
    }
    entries.push({ path, status })
  }
  return { entries, truncated }
}

/** Whether a stderr text says git itself is missing, not that the directory is fine. */
function looksLikeNoGit (text) {
  return /git(?::\s*)?(?:command\s+)?not\s+found|command not found|not recognized as an internal or external command|No such file or directory.*\bgit\b/iu.test(text)
}

/** The hardened environment shared by both read-only git spawns. */
function gitReadEnv () {
  return {
    GIT_CONFIG_COUNT: '0',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    LC_ALL: 'C',
    LANGUAGE: 'C',
  }
}

/**
 * Strip the repository prefix from porcelain paths and keep only entries
 * beneath the tree root. This replaces `git status --relative`, which real git
 * does not implement; `--relative` belongs to diff, not status.
 */
function relativizeEntries (parsed, prefix, maxEntries = GIT_STATUS_MAX_ENTRIES) {
  const cap = Number.isFinite(maxEntries) ? Math.max(0, Math.trunc(maxEntries)) : GIT_STATUS_MAX_ENTRIES
  const normalized = prefix === '' ? '' : (prefix.endsWith('/') ? prefix : `${prefix}/`)
  if (normalized === '') {
    if (parsed.entries.length <= cap) return parsed
    return { entries: parsed.entries.slice(0, cap), truncated: true }
  }
  const entries = []
  let truncated = parsed.truncated === true
  for (const entry of parsed.entries) {
    if (!entry.path.startsWith(normalized)) continue
    const relative = entry.path.slice(normalized.length)
    if (relative === '' || relative.endsWith('/')) continue
    if (entries.length >= cap) {
      truncated = true
      break
    }
    entries.push({ path: relative, status: entry.status })
  }
  return { entries, truncated }
}

/** Resolve the spawn root to a canonical spelling without changing its world. */
function normalizedRootOf (root, world) {
  if (world === 'remote') {
    const parts = parseRemotePath(root)
    return formatRemotePath(parts.alias, parts.remotePath)
  }
  return resolveLocal(root)
}

/** Whether `candidate` is the same as, or inside, `allowedRoot`. */
function rootWithin (allowedRoot, candidate) {
  if (typeof allowedRoot !== 'string' || allowedRoot === '') return false
  const allowedWorld = classifyCwd(allowedRoot)
  const candidateWorld = classifyCwd(candidate)
  if (allowedWorld === 'invalid' || allowedWorld !== candidateWorld) return false
  if (allowedWorld === 'remote') {
    const base = parseRemotePath(allowedRoot)
    const target = parseRemotePath(candidate)
    if (base.alias !== target.alias) return false
    if (base.remotePath === target.remotePath) return true
    const prefix = base.remotePath === '/' ? '/' : `${base.remotePath}/`
    return target.remotePath.startsWith(prefix)
  }
  const base = resolveLocal(allowedRoot)
  const target = resolveLocal(candidate)
  const fold = value => process.platform === 'win32' ? value.toLowerCase() : value
  const left = fold(base)
  const right = fold(target)
  if (left === right) return true
  const prefix = left.endsWith(sep) ? left : `${left}${sep}`
  return right.startsWith(prefix)
}

/** Every root the Session's policy (plus its own directory) permits. */
function allowedRootsOf (resolved, policy) {
  const roots = []
  const add = (value) => {
    if (typeof value === 'string' && value !== '' && !roots.includes(value)) roots.push(value)
  }
  add(resolved.cwd)
  add(resolved.session?.header?.cwd)
  add(policy?.workspaceRoot)
  for (const extra of Array.isArray(policy?.additionalWritableRoots) ? policy.additionalWritableRoots : []) {
    add(extra)
  }
  return roots
}

/** Record one unavailable read in the diagnostics ring; never throw. */
function noteUnavailable (deps, root, world, reason, detail) {
  try {
    let alias
    if (world === 'remote') {
      try { alias = parseRemotePath(root).alias } catch { alias = undefined }
    }
    const suffix = typeof detail === 'string' && detail !== '' ? `: ${detail}` : ''
    deps?.diagnostics?.record?.(KINDS.degraded, `git status unavailable for ${root} (${reason})${suffix}`, alias === undefined ? {} : { alias })
  } catch { /* diagnostics must never fail the read */ }
}

/** Build the unavailable response shared by every failure branch. */
function unavailable (root, world, reason, extra = {}) {
  return {
    ok: true,
    available: false,
    world,
    root,
    ...(reason === undefined ? {} : { reason }),
    ...extra,
  }
}

/** Record the diagnostic and return the unavailable result. */
function degraded (deps, root, world, reason, detail) {
  noteUnavailable(deps, root, world, reason, detail)
  return unavailable(root, world, reason)
}

/** Spawn one fixed read-only git command and collect its result. Never throws. */
async function spawnRead (subprocess, argv, cwd, timeout, stdoutMaxBytes) {
  try {
    const handle = subprocess.spawn({
      argv,
      cwd,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: stdoutMaxBytes },
        stderr: { maxBytes: GIT_STATUS_STDERR_MAX_BYTES },
      },
      graceMs: GIT_STATUS_TERMINATE_GRACE_MS,
      signal: timeout,
      env: gitReadEnv(),
    })
    let outcome
    try {
      outcome = await handle.done
    } catch (error) {
      return { error, outcome: undefined, stdout: collectedText(handle.collected?.stdout), stderr: collectedText(handle.collected?.stderr) }
    }
    return { error: undefined, outcome, stdout: collectedText(handle.collected?.stdout), stderr: collectedText(handle.collected?.stderr) }
  } catch (error) {
    return { error, outcome: undefined, stdout: { text: '', lossy: false }, stderr: { text: '', lossy: false } }
  }
}

/** Map a spawn/done error to the status contract's reason and diagnostic. */
function readErrorResult (deps, root, world, timeoutMs, read) {
  if (read.error === undefined) return null
  if (read.error instanceof Error && read.error.name === 'TimeoutError') {
    return degraded(deps, root, world, 'timeout', `git status timed out after ${timeoutMs} ms`)
  }
  const reason = read.error?.code === 'ENOENT' ? 'no-git' : 'error'
  const detail = read.error instanceof Error ? read.error.message : String(read.error)
  return degraded(deps, root, world, reason, detail)
}

/** Read the tree root's prefix inside its repository, or the result to return. */
async function readPrefix (deps, root, spawnRoot, world, timeoutMs, timeout) {
  const { subprocess } = deps ?? {}
  const read = await spawnRead(subprocess, gitStatusPrefixArgv(), spawnRoot, timeout, GIT_STATUS_PREFIX_MAX_BYTES)
  if (read.error !== undefined) {
    if (timeout.aborted) return degraded(deps, root, world, 'timeout', `git status timed out after ${timeoutMs} ms`)
    return readErrorResult(deps, root, world, timeoutMs, read)
  }
  if (timeout.aborted) return degraded(deps, root, world, 'timeout', `git status timed out after ${timeoutMs} ms`)
  if (read.outcome?.exitCode === 0) {
    if (read.stdout.lossy) return degraded(deps, root, world, 'output-limit', 'git prefix output exceeded the capture limit')
    return { prefix: read.stdout.text.trim().replace(/\\/gu, '/') }
  }
  const failure = classifyGitFailure(read.stderr.text)
  if (failure.kind === 'not-repository') return unavailable(root, world, undefined, { notRepository: true })
  if (failure.kind === 'no-commits') return { prefix: '' }
  const reason = looksLikeNoGit(read.stderr.text) ? 'no-git' : 'error'
  const detail = failure.message !== '' ? failure.message : `git rev-parse failed (exit ${read.outcome?.exitCode ?? 'null'})`
  return degraded(deps, root, world, reason, detail)
}

/** Run the status read after the tree root's repository prefix is known. */
async function readStatus (deps, root, spawnRoot, world, timeoutMs, timeout, prefix) {
  const { subprocess } = deps ?? {}
  const read = await spawnRead(subprocess, gitStatusArgv(), spawnRoot, timeout, GIT_STATUS_MAX_BYTES)
  if (read.error !== undefined) {
    if (timeout.aborted) return degraded(deps, root, world, 'timeout', `git status timed out after ${timeoutMs} ms`)
    return readErrorResult(deps, root, world, timeoutMs, read)
  }
  if (timeout.aborted) return degraded(deps, root, world, 'timeout', `git status timed out after ${timeoutMs} ms`)
  const stdout = read.stdout
  const stderr = read.stderr
  if (read.outcome?.exitCode === 0) {
    const parsed = parsePorcelainStatus(stdout.text, Number.MAX_SAFE_INTEGER)
    const relative = relativizeEntries(parsed, prefix)
    return {
      ok: true,
      available: true,
      world,
      root,
      at: Date.now(),
      truncated: relative.truncated || stdout.lossy,
      entries: relative.entries,
    }
  }
  if (stdout.lossy) {
    return degraded(deps, root, world, 'output-limit', 'git status output exceeded the capture limit')
  }
  const failure = classifyGitFailure(stderr.text)
  if (failure.kind === 'not-repository') {
    return unavailable(root, world, undefined, { notRepository: true })
  }
  if (failure.kind === 'no-commits') {
    return {
      ok: true,
      available: true,
      world,
      root,
      at: Date.now(),
      truncated: false,
      entries: [],
    }
  }
  const reason = looksLikeNoGit(stderr.text) ? 'no-git' : 'error'
  const detail = failure.message !== ''
    ? failure.message
    : `git status failed (exit ${read.outcome?.exitCode ?? 'null'})`
  return degraded(deps, root, world, reason, detail)
}

/** Run both read-only git commands and map the result. Never throws. */
async function runGitStatus (deps, root, spawnRoot, world, timeoutMs) {
  const { subprocess } = deps ?? {}
  if (subprocess === null || subprocess === undefined || typeof subprocess.spawn !== 'function') {
    return degraded(deps, root, world, 'error', 'no subprocess service')
  }
  const timeout = AbortSignal.timeout(timeoutMs)
  const prefix = await readPrefix(deps, root, spawnRoot, world, timeoutMs, timeout)
  if (prefix.ok !== undefined) return prefix
  return readStatus(deps, root, spawnRoot, world, timeoutMs, timeout, prefix.prefix)
}

/** In-flight reads keyed by world + root. Results are never cached. */
const inFlightStatusReads = new Map()

/**
 * Read one file-tree root's working-tree status.
 *
 * The request may name a `root`; it must be the Session's working directory or
 * live inside the Session's workspace root / additional writable directories.
 * Invalid ownership is a structured `{ok: false}` refusal and never reaches
 * git. Runtime failures are `{ok: true, available: false, ...}` so the file
 * tree can silently drop badges.
 *
 * @param {object} deps - service seams and a policy resolver.
 * @param {{sessionId?: string, root?: string}} request - browser parameters.
 */
export async function readGitStatus (deps, request) {
  const { sessions, workingDirectory, sessionQuery, sessionPolicy, diagnostics } = deps ?? {}
  const sessionId = typeof request?.sessionId === 'string' ? request.sessionId : ''
  if (!isValidSessionId(sessionId)) {
    return { ok: false, code: 'bad-session', message: 'session must be a Session id' }
  }
  const resolved = await resolveSessionCwd({ sessions, workingDirectory, sessionQuery }, sessionId)
  if (resolved.error !== undefined) return { ok: false, ...resolved.error }

  const rawRoot = request?.root
  let root
  if (rawRoot === undefined || rawRoot === null || rawRoot === '') root = resolved.cwd
  else if (typeof rawRoot === 'string') root = rawRoot
  else return { ok: false, code: 'bad-root', message: 'root must be a path string' }

  const world = classifyCwd(root)
  if (world === 'invalid') {
    return { ok: false, code: 'bad-root', message: `root is not an absolute path or ssh:// path: ${JSON.stringify(root)}` }
  }

  let policy
  try {
    policy = typeof sessionPolicy === 'function' ? sessionPolicy(resolved.session) : undefined
  } catch { policy = undefined }
  const allowedRoots = allowedRootsOf(resolved, policy)
  if (!allowedRoots.some(candidate => rootWithin(candidate, root))) {
    return {
      ok: false,
      code: 'ROOT_OUTSIDE_SESSION',
      message: `root ${JSON.stringify(root)} is outside this Session's workspace`,
    }
  }

  const spawnRoot = normalizedRootOf(root, world)
  const key = `${world}\u0000${spawnRoot}`
  const existing = inFlightStatusReads.get(key)
  if (existing !== undefined) return existing
  const timeoutMs = world === 'remote' ? GIT_STATUS_REMOTE_TIMEOUT_MS : GIT_STATUS_LOCAL_TIMEOUT_MS
  const pending = runGitStatus({ subprocess: deps?.subprocess, diagnostics }, root, spawnRoot, world, timeoutMs)
    .finally(() => {
      if (inFlightStatusReads.get(key) === pending) inFlightStatusReads.delete(key)
    })
  inFlightStatusReads.set(key, pending)
  return pending
}
