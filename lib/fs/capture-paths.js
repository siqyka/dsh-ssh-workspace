/**
 * Remember the remote directories this session actually works in, keyed by the
 * BARE remote spelling a Host subsystem will ask for.
 *
 * ## Why this exists
 *
 * `@deepseek-ai/dsh-workspace-changes` builds the per-file before/after text of
 * the Changes panel with its own `captureFile()`: it opens a path with
 * `node:fs`. Before DSH 0.3.0 that path came from `ctx.fs.processPath(target)`,
 * which answered the BARE remote spelling (`/home/dev/proj/a.ts`); since 0.3.0
 * `processPath()` answers the `ssh://` identity instead, because the Host
 * records it as a Session's `cwd` and validates Workspace membership against it
 * (see `RemoteFileSystem.processPath`). Both spellings still reach this table:
 * the bare one through a git cwd the subprocess bridge routed remotely, and the
 * `ssh://` one directly. `fs-shim.js` redirects `ssh://` spellings on its own,
 * so the bare namespace is what this table completes — without it the Host's
 * open answered ENOENT on both sides of an edit: `sameCapture()` called the two
 * absent reads equal and the record was dropped from the Changes list without a
 * trace (see `RemoteFileSystem`'s `#noteHostLocalCapture`).
 *
 * Reading a bare `/home/dev/proj/a.ts` from the Host process is not wrong in
 * principle — it is the right path, asked in the wrong namespace. This table
 * is the missing piece of the namespace: it remembers "commands for this
 * workspace run with cwd `/home/dev/proj` on `box`", which is enough for the
 * shim to serve that spelling over SFTP.
 *
 * ## What it is not
 *
 * Not an authorization. A hit only says "this spelling is a remote path on
 * that host"; `fs-shim.js` still requires the target to sit inside a mounted
 * workspace root and still refuses a detached workspace. A miss is the
 * ordinary answer for every local path, and the caller falls through to the
 * builtin untouched.
 *
 * Not for `$DSH_HOME`: the local DSH home (sessions, credentials, plugin state)
 * is the Host's own storage, never a remote namespace. A prefix that equals it,
 * lies inside it, or covers it is never learned, and a lookup for a path inside
 * it always answers "not remote" — the builtin local namespace owns that tree.
 *
 * Not durable state: process-wide, in memory, and bounded. A reconnect makes
 * the remembered prefixes stale (the session described a connection that is
 * gone), so entries carry the connection generation they were learned in and a
 * later generation drops them. The table never shrinks on its own otherwise —
 * a workspace that keeps running keeps its entry.
 *
 * @module @shiqyka/dsh-ssh-workspace/capture-paths
 */

import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import { normalizeRemotePath, parseRemotePath, remoteDirname } from '../core/protocol.js'

/**
 * The local `$DSH_HOME` as a normalized POSIX spelling, or undefined when the
 * configured home cannot be one (a Windows path).
 *
 * Resolved on every call rather than cached: the value is an environment
 * decision, and a test or a supervisor may change it while the process lives.
 * The resolution mirrors the Host's own rule (`resolveDshHome` runs
 * `resolve(expandHomePath(selected))`): `~` and `~/` expand to the user home
 * and a relative value resolves against the process cwd, so the guard protects
 * the tree the Host actually uses. After that a non-POSIX-absolute spelling (a
 * drive letter, a Windows path) yields undefined: the bare namespace this
 * table answers is POSIX-only, so no remote spelling could collide with it.
 *
 * @param {NodeJS.ProcessEnv} [env] - environment map, defaults to process.env.
 * @param {string} [home] - user home directory, defaults to homedir().
 * @returns {string | undefined} the normalized home, when POSIX-absolute.
 */
function dshHomeSpelling (env = process.env, home = homedir()) {
  const configured = env?.DSH_HOME
  const raw = typeof configured === 'string' && configured.trim() !== ''
    ? configured
    : join(home, '.dsh')
  if (typeof raw !== 'string' || raw === '' || raw.startsWith('ssh://')) return undefined
  const expanded = raw === '~'
    ? home
    : (raw.startsWith('~/') || raw.startsWith('~\\') ? join(home, raw.slice(2)) : raw)
  if (expanded.includes('\\')) return undefined
  let absolute
  if (expanded.startsWith('/')) {
    // POSIX-absolute: normalizeRemotePath collapses `.` and `..` the same way
    // `resolve()` would on a POSIX host, and the bare namespace is POSIX-only,
    // so honoring the spelling on every platform can only over-guard.
    absolute = expanded
  } else {
    // A relative value (or an unexpanded `~user` spelling) resolves against the
    // process cwd, as the Host's own `resolve()` does. On Windows that lands on
    // a drive path, which the POSIX-only table can never shadow.
    try {
      absolute = resolve(expanded)
    } catch {
      return undefined
    }
    if (!absolute.startsWith('/')) return undefined
  }
  try {
    return normalizeRemotePath(absolute)
  } catch {
    return undefined
  }
}

/**
 * The home's physical spelling when it is a symlink, cached per lexical path.
 *
 * The Host may reach the same directory through its resolved path while
 * `$DSH_HOME` is spelled with a symlink; matching only the lexical spelling
 * would leave that alias unguarded. Only successful resolutions are cached, so
 * a home that is created after the first lookup is still noticed.
 */
const PHYSICAL_HOME_CACHE = new Map()

/** @param {string} lexical - the normalized POSIX spelling of the home. */
function physicalHomeSpelling (lexical) {
  const cached = PHYSICAL_HOME_CACHE.get(lexical)
  if (cached !== undefined) return cached
  let physical = null
  try {
    const real = realpathSync(lexical)
    if (typeof real === 'string' && real.startsWith('/') && !real.includes('\\')) {
      physical = normalizeRemotePath(real)
    }
  } catch {
    physical = null
  }
  if (physical !== null) {
    if (PHYSICAL_HOME_CACHE.size >= 32) PHYSICAL_HOME_CACHE.clear()
    PHYSICAL_HOME_CACHE.set(lexical, physical)
  }
  return physical
}

/**
 * Every spelling the guard must protect: the lexical `$DSH_HOME` and, when it
 * resolves through a symlink, its physical spelling too. Empty when the home is
 * not POSIX-absolute.
 *
 * @returns {string[]} normalized POSIX spellings, possibly empty.
 */
function protectedHomes () {
  const lexical = dshHomeSpelling()
  if (lexical === undefined) return []
  const physical = physicalHomeSpelling(lexical)
  if (physical !== null && physical !== lexical) return [lexical, physical]
  return [lexical]
}

/** Whether `candidate` is the home itself or lies inside it. */
function insideHome (candidate, home) {
  if (candidate === home) return true
  if (home === '/') return candidate.startsWith('/')
  return candidate.startsWith(`${home}/`)
}

/** Whether `candidate` is the home itself or one of its ancestors. */
function coversHome (candidate, home) {
  if (candidate === home) return true
  if (home === '/') return false
  return home.startsWith(`${candidate}/`)
}

/**
 * One process-wide table, so a plugin reload rebinds the live engine instead of
 * growing a second copy (and so the shim and the shell/subprocess patches —
 * separate modules, one process — see the same entries).
 */
const REGISTRY = Symbol.for('dsh-ssh-workspace.capture-paths')

/**
 * Prefixes remembered per host.
 *
 * A session learns one workspace directory per command it runs, and they are
 * almost always the same one; the cap exists so a long-lived session that
 * `cd`s around a monorepo cannot grow the table without bound. Oldest-first
 * eviction, like the diagnostics ring.
 */
const MAX_PREFIXES_PER_ALIAS = 16

/** @returns {{byAlias: Map<string, Map<string, {generation: number, learnedAt: number}>>}} */
function registry () {
  const existing = globalThis[REGISTRY]
  if (existing !== undefined) return existing
  const created = { byAlias: new Map() }
  globalThis[REGISTRY] = created
  return created
}

/**
 * Whether a spelling can be a learned remote path at all.
 *
 * Deliberately the same lexical rule the subprocess bridge uses for plain
 * paths: POSIX absolute, no backslash, no drive letter. A Windows path never
 * matches, which is the whole point — the table only answers for the remote
 * namespace.
 *
 * @param {unknown} candidate - the caller's path.
 * @returns {boolean} true when it could be a remote absolute path.
 */
function looksRemoteAbsolute (candidate) {
  return typeof candidate === 'string' &&
    candidate.startsWith('/') &&
    !candidate.includes('\\') &&
    !/^[A-Za-z]:/u.test(candidate)
}

/**
 * Remember one directory (and its parent) as this session's remote cwd.
 *
 * The parent is included because the change tracker reads a whole workspace,
 * not just the cwd: a sibling file under the workspace root has to answer too.
 * Registering the cwd alone would restore before/after text for files directly
 * under it and leave every sibling still absent.
 *
 * First learn wins for one prefix: a later learn of the same path can only
 * refresh the generation stamp, never move an alias that another host already
 * claimed. Two hosts genuinely working in the same absolute path are
 * disambiguated at lookup time (see {@link captureTargetOf}), not here.
 *
 * @param {string} alias - the SSH host alias the path belongs to.
 * @param {string} remotePath - the remote directory, POSIX absolute.
 * @param {number} [generation] - the connection generation it was learned in.
 * @returns {void}
 */
export function learnCapturePath (alias, remotePath, generation = 0) {
  if (typeof alias !== 'string' || alias === '' || !looksRemoteAbsolute(remotePath)) return
  let normalized
  try {
    normalized = normalizeRemotePath(remotePath)
  } catch {
    return
  }
  const table = registry()
  let entries = table.byAlias.get(alias)
  if (entries === undefined) {
    entries = new Map()
    table.byAlias.set(alias, entries)
  }
  const stamp = Number.isInteger(generation) && generation > 0 ? generation : 0
  // HARD RAIL: the Host keeps its sessions, credentials and plugin state under
  // `$DSH_HOME`. A prefix equal to, inside, or above it must never be learned:
  // a workspace mounted at `ssh://box/root` teaches `/root` through the parent
  // rule below, and every bare `node:fs` call under `/root/.dsh` would then be
  // answered over SFTP — the Host's own session storage read as ENOENT from
  // the other machine and writes refused by the capture-only bridge.
  const homes = protectedHomes()
  for (const candidate of [normalized, remoteDirname(normalized)]) {
    if (candidate === '/' || candidate === '.') continue
    if (homes.some(home => insideHome(candidate, home) || coversHome(candidate, home))) continue
    const known = entries.get(candidate)
    if (known !== undefined) {
      // Same prefix, same claim: keep first-learn-wins and only let a newer
      // generation stamp in, so the staleness rule below can still retire it.
      if (stamp > known.generation) known.generation = stamp
      continue
    }
    entries.set(candidate, { generation: stamp, learnedAt: Date.now() })
  }
  while (entries.size > MAX_PREFIXES_PER_ALIAS) {
    const oldest = entries.keys().next()
    if (oldest.done === true) break
    entries.delete(oldest.value)
  }
}

/**
 * The remote target a bare path spells, when this session learned it.
 *
 * Longest prefix wins. Two hosts claiming the SAME prefix is ambiguity, and the
 * answer is to read NOTHING rather than possibly the other machine's file: a
 * wrong read would put another host's contents into a diff. The risk note in
 * the feature's task book is explicit about that preference, and ENOENT is also
 * exactly what happened before this table existed.
 *
 * @param {unknown} localPath - the builtin call's path.
 * @param {{generationOf?: (alias: string) => number}} [options] - how to ask the
 *   live engine for the current generation, so stale prefixes can be dropped.
 * @returns {{alias: string, remotePath: string, prefix: string} | undefined}
 *   the remote target, or undefined when nothing (unambiguously) matches.
 */
export function captureTargetOf (localPath, options = {}) {
  if (!looksRemoteAbsolute(localPath)) return undefined
  let normalized
  try {
    normalized = normalizeRemotePath(localPath)
  } catch {
    return undefined
  }
  // HARD RAIL: never answer for a path inside `$DSH_HOME`, whatever the table
  // says. An entry learned before the home existed (or by an older build that
  // did not have this guard) must not shadow the Host's own storage; the
  // caller falls through to the builtin local answer, which is the correct
  // namespace for `$DSH_HOME`.
  if (protectedHomes().some(home => insideHome(normalized, home))) return undefined
  const table = registry()
  const generationOf = typeof options.generationOf === 'function' ? options.generationOf : () => 0
  let best
  let ambiguous = false
  for (const [alias, entries] of table.byAlias) {
    for (const [prefix, stamped] of entries) {
      if (normalized !== prefix && !normalized.startsWith(`${prefix}/`)) continue
      // A prefix remembered on a connection that is gone describes a session
      // that no longer exists; drop it instead of answering from it.
      const current = Number(generationOf(alias)) || 0
      if (stamped.generation > 0 && current > 0 && current !== stamped.generation) {
        entries.delete(prefix)
        continue
      }
      if (best === undefined) {
        best = { alias, prefix }
        ambiguous = false
        continue
      }
      if (prefix.length > best.prefix.length) {
        best = { alias, prefix }
        ambiguous = false
        continue
      }
      if (prefix.length === best.prefix.length && alias !== best.alias) ambiguous = true
    }
  }
  if (best === undefined || ambiguous) return undefined
  return { alias: best.alias, remotePath: normalized, prefix: best.prefix }
}

/**
 * Remember the remote cwd of one `ssh://` command spelling.
 *
 * The one entry point the shell and subprocess patches call: it takes the
 * caller's spelling unchanged, parses it (a non-remote spelling is simply not
 * remembered), and stamps the connection generation the command is about to
 * run in.
 *
 * @param {unknown} spelling - the command's `workdir`/`cwd`, usually `ssh://…`.
 * @param {{generationOf?: (alias: string) => number}} [options] - the live
 *   engine's generation counter, when there is one.
 * @returns {void}
 */
export function learnCaptureSpelling (spelling, options = {}) {
  if (typeof spelling !== 'string' || spelling === '') return
  let parts
  try {
    parts = parseRemotePath(spelling)
  } catch {
    return
  }
  if (parts === undefined) return
  const generationOf = typeof options.generationOf === 'function' ? options.generationOf : () => 0
  learnCapturePath(parts.alias, parts.remotePath, Number(generationOf(parts.alias)) || 0)
}

/**
 * Every remembered alias with its prefixes, for the status surfaces and tests.
 *
 * @returns {Array<{alias: string, prefixes: string[], generation: number}>} the
 *   table as plain data, newest alias last.
 */
export function captureRegistrations () {
  const out = []
  for (const [alias, entries] of registry().byAlias) {
    let generation = 0
    for (const stamped of entries.values()) generation = Math.max(generation, stamped.generation)
    out.push({ alias, prefixes: [...entries.keys()], generation })
  }
  return out
}

/**
 * How many prefixes are remembered in total — the test for "has anything been
 * learned yet", which decides whether a capture miss is a degradation.
 *
 * @returns {number} the number of remembered prefixes.
 */
export function capturePathCount () {
  let total = 0
  for (const entries of registry().byAlias.values()) total += entries.size
  return total
}

/**
 * Drop every prefix remembered for one host (a removal, or a reconnect).
 *
 * @param {string} alias - the SSH host alias.
 * @returns {void}
 */
export function forgetCaptureAlias (alias) {
  registry().byAlias.delete(alias)
}

/**
 * Empty the whole table. Only tests need this: a process-wide table otherwise
 * leaks state between suites in the same run.
 *
 * @returns {void}
 */
export function resetCapturePaths () {
  registry().byAlias.clear()
}
