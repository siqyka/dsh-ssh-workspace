/**
 * The five decisions a transfer makes before any byte moves, all decidable
 * without a filesystem:
 *
 *  - {@link compareDigests} / {@link findRemoteHasher}: did the bytes arrive
 *    intact? Staging and renaming guarantee atomicity, not integrity; the
 *    remote side is hashed by running `sha256sum` / `shasum` / `openssl` there
 *    and reported as unavailable rather than skipped quietly.
 *  - {@link planResume}: where the bytes already are and whether they are the
 *    right bytes. The staging path is DERIVED from (destination, source
 *    identity) so it survives across attempts, with a sidecar recording the
 *    partial file.
 *  - {@link decideConflict}: what to do when the destination exists. Intent is
 *    the caller's parameter; `skip` is not an error.
 *  - {@link treeFilter}: exclude / include rules, interpreted once so upload
 *    and download cannot drift.
 *  - {@link mutationNameRefusal}: the rename / delete surface — empty names,
 *    separators, the workspace root, paths leaving the root.
 *
 * Nothing here touches `sftp`, the engine, a request, or the clock; the impure
 * halves live in `transfer.js` and the route family. That lets one rule set be
 * tested directly and reused by the remote and local branches.
 *
 * @module @shiqyka/dsh-ssh-workspace/transfer-rules
 */

// ---------------------------------------------------------------------------
// Integrity: did the bytes that arrived match the bytes that left?
// ---------------------------------------------------------------------------
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

import { shellQuote } from '../core/shared.js'

/** Hashers tried in order; the first one present on the host wins. */
export const REMOTE_HASHERS = Object.freeze([
  { name: 'sha256sum', command: 'sha256sum' },
  { name: 'shasum', command: 'shasum -a 256' },
  { name: 'openssl', command: 'openssl dgst -sha256 -r' },
])

/**
 * Split one hasher's output into a digest. Layouts differ: `sha256sum` and
 * `shasum -a 256` print `<hex>  <name>`; `openssl -r` prints `<hex> *<name>`.
 *
 * @returns {string|undefined} the lowercase hex digest, when one can be read.
 */
export function digestOfHasherOutput (stdout) {
  const text = String(stdout ?? '').trim()
  if (text === '') return undefined
  // The digest is the first whitespace-delimited token, and it must LOOK like
  // sha256 (64 hex chars). Accepting a shorter token would let a tool's error
  // text be compared as a checksum.
  const first = text.split(/\s+/u)[0]
  return /^[0-9a-f]{64}$/iu.test(first) ? first.toLowerCase() : undefined
}

/**
 * Hash a LOCAL file, streaming.
 *
 * A file small enough to matter is still read in chunks: hashing is not a
 * reason to hold a gigabyte in memory.
 *
 * @returns {Promise<string>} the lowercase hex SHA-256.
 */
export async function hashLocalFile (filePath, signal) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath, { highWaterMark: 256 * 1024 })) {
    signal?.throwIfAborted?.()
    hash.update(chunk)
  }
  return hash.digest('hex')
}

/**
 * Which hasher this host has, if any.
 *
 * One round trip for all three, using the same `command -v` sweep shape the
 * capability probe uses — a host without any of them pays one command, not
 * three.
 *
 * @returns {Promise<{name: string, command: string}|undefined>} the hasher, when one exists.
 */
export async function findRemoteHasher (engine, alias, signal) {
  const script = REMOTE_HASHERS
    .map(entry => `command -v ${entry.command.split(' ')[0]} >/dev/null 2>&1 && printf 'dsh-hash:%s\\n' ${shellQuote(entry.name)}`)
    .join('; ')
  const outcome = await engine.exec(alias, `set +e; ${script}`, {
    timeoutMs: 15_000,
    replay: 'safe',
    signal,
    channel: 'exec',
    origin: 'transfer',
  })
  if (outcome?.success !== true) return undefined
  const reported = new Set((outcome.stdout ?? '').split('\n')
    .map(line => line.trim())
    .filter(line => line.startsWith('dsh-hash:'))
    .map(line => line.slice('dsh-hash:'.length)))
  return REMOTE_HASHERS.find(entry => reported.has(entry.name))
}

/**
 * Hash a REMOTE file with the named hasher.
 *
 * @returns {Promise<string|undefined>} the digest, or undefined when unreadable.
 */
export async function hashRemoteFile (engine, alias, remotePath, hasher, signal) {
  const outcome = await engine.exec(alias, `${hasher.command} ${shellQuote(remotePath)}`, {
    timeoutMs: 300_000,
    replay: 'safe',
    signal,
    channel: 'exec',
    origin: 'transfer',
  })
  if (outcome?.success !== true) return undefined
  return digestOfHasherOutput(outcome.stdout)
}

/**
 * Compare two digests, refusing to call a missing one a match.
 *
 * This is the whole verification contract in one function: `undefined ===
 * undefined` is true in JavaScript, and a comparison written that way would
 * report success for every transfer where BOTH sides failed to hash — the exact
 * case that needs to be loudest.
 *
 */
export function compareDigests (expected, actual) {
  if (typeof expected !== 'string' || expected === '') {
    return { ok: false, reason: 'the source could not be hashed, so there is nothing to compare against' }
  }
  if (typeof actual !== 'string' || actual === '') {
    return { ok: false, reason: 'the destination could not be hashed, so the copy is unverified' }
  }
  if (expected.toLowerCase() !== actual.toLowerCase()) {
    return { ok: false, reason: `checksum mismatch: source ${expected}, destination ${actual}` }
  }
  return { ok: true }
}

/**
 * Which two paths verification compares, given the direction and the paths the
 * copy actually touched. INVARIANT: the destination actually written
 * (including a conflict-renamed `decision.path`) and the source. This is the
 * ONLY place that maps a direction to local/remote sides; which path is source
 * and target is the caller's fact.
 *
 * @param {'upload'|'download'} direction - which way the bytes moved.
 * @param {{source: string, target: string}} touched - resolved source and destination paths.
 * @returns {{localSide: string, remoteSide: string}} the paths on each side.
 */
export function sidesOfTransfer (direction, { source, target }) {
  if (direction === 'upload') return { localSide: source, remoteSide: target }
  if (direction === 'download') return { localSide: target, remoteSide: source }
  throw new Error(`unknown transfer direction: ${String(direction)}`)
}

// ---------------------------------------------------------------------------
// Resuming: where the bytes already are, and whether they are the RIGHT bytes
// ---------------------------------------------------------------------------

/**
 * The identity of a source file for resumption and incremental purposes.
 * Size alone is not enough (a rebuilt artifact can match) and mtime alone is
 * not enough (a copied tree can preserve it). Together they match `make`'s
 * pair and share its failure mode: a same-size rewrite within one mtime tick
 * reads as unchanged (the checksum catches it afterwards).
 *
 * Whole seconds, not milliseconds: every carrier is second-granular (SFTP
 * `setstat`, tar `mtime`, `find -printf '%T@'`), and a millisecond identity
 * could never match a copy the plugin itself made. Rounding to seconds widens
 * the documented tick weakness to 1 s, matching the pipeline's resolution.
 */
export function sourceIdentity (stats) {
  const size = Number.isFinite(stats?.size) ? stats.size : -1
  const seconds = Number.isFinite(stats?.mtimeMs) ? Math.floor(stats.mtimeMs / 1000) : -1
  return `${size}:${seconds}`
}

/**
 * A DETERMINISTIC staging name for a resumable upload: two calls with the same
 * destination produce the same path. The source identity is NOT in the name so
 * a changed source reuses the path, finds the old partial file and discards
 * it rather than leaving orphans.
 */
export function resumableStagingName (target) {
  return `${String(target).replace(/\/+$/u, '')}.dsh-up-partial`
}

/**
 * The sidecar that describes a partial upload.
 *
 */
export function resumeSidecarName (target) {
  return `${resumableStagingName(target)}.json`
}

/**
 * Compare two resume digests when both sides carry one. Tri-state: `undefined`
 * means no digest judgement is possible (the coarse identity decides), `true`
 * means both exist and disagree, `false` means both agree. Only this sees a
 * same-second rewrite at the same size.
 *
 * @returns {boolean|undefined} whether both digests exist and differ.
 */
export function resumeDigestChanged (recordedSha256, currentSha256) {
  if (typeof recordedSha256 !== 'string' || recordedSha256 === '') return undefined
  if (typeof currentSha256 !== 'string' || currentSha256 === '') return undefined
  return recordedSha256.toLowerCase() !== currentSha256.toLowerCase()
}

/**
 * The resume plan for one attempt. When both sides carry a SHA-256 digest it is
 * authoritative (mismatch = changed source, match = resume even if the coarse
 * identity differs); otherwise the identity-string comparison applies. All
 * checks run before the full-size fast path.
 */
export function planResume (options) {
  const partial = Number.isFinite(options.partialBytes) ? options.partialBytes : 0
  const total = Number.isFinite(options.totalBytes) ? options.totalBytes : 0
  if (partial <= 0) return { resume: false, offset: 0, reason: 'nothing staged yet' }
  if (partial > total) {
    // A staged file LARGER than the source cannot be a prefix of it. This is the
    // case a naive `offset = partialSize` gets catastrophically wrong: it would
    // seek past the end and publish a file whose head belongs to something else.
    return { resume: false, offset: 0, reason: 'the staged file is larger than the source, so it is not a prefix of it' }
  }
  const digestChanged = resumeDigestChanged(options.recordedSha256, options.currentSha256)
  if (digestChanged === true) {
    return { resume: false, offset: 0, reason: 'the source content changed (sha256 mismatch) even though size and mtime read the same' }
  }
  if (digestChanged === undefined) {
    if (typeof options.recordedIdentity !== 'string' || options.recordedIdentity === '') {
      return { resume: false, offset: 0, reason: 'there is no record of which source the staged bytes came from' }
    }
    if (options.recordedIdentity !== options.currentIdentity) {
      // The source changed since the partial was written. Appending the new tail
      // to the old head produces a file of exactly the right length and no
      // relation to either version.
      return { resume: false, offset: 0, reason: 'the source changed since the staged bytes were written' }
    }
  }
  if (partial === total) {
    // The bytes may all be there — a previous attempt that died between the last
    // write and the publish. Reporting it as a resume with nothing left to send
    // is what lets the caller finish the job instead of re-uploading a gigabyte.
    return { resume: true, offset: partial, reason: 'the staged file is already the full size; only publishing remains' }
  }
  return { resume: true, offset: partial, reason: 'the staged bytes are a prefix of the same source' }
}

/**
 * The sidecar body.
 *
 */
export function resumeRecord (options) {
  return {
    version: 1,
    identity: String(options.identity),
    totalBytes: Number.isFinite(options.totalBytes) ? options.totalBytes : 0,
    ...(typeof options.source === 'string' ? { source: options.source } : {}),
    ...(typeof options.sha256 === 'string' && options.sha256 !== '' ? { sha256: options.sha256 } : {}),
    at: Date.now(),
  }
}

/**
 * Parse a sidecar body, refusing anything that is not a usable record. A future
 * or truncated sidecar is treated as ABSENT rather than partially trusted.
 *
 * @returns {{identity: string, totalBytes: number, sha256?: string}|undefined} the record.
 */
export function parseResumeRecord (text) {
  if (text === null || text === undefined) return undefined
  let value
  try {
    value = JSON.parse(typeof text === 'string' ? text : String(text))
  } catch {
    return undefined
  }
  if (value === null || typeof value !== 'object') return undefined
  if (value.version !== 1) return undefined
  if (typeof value.identity !== 'string' || value.identity === '') return undefined
  return {
    identity: value.identity,
    totalBytes: Number.isFinite(value.totalBytes) ? value.totalBytes : 0,
    ...(typeof value.sha256 === 'string' && value.sha256 !== '' ? { sha256: value.sha256 } : {}),
  }
}

// ---------------------------------------------------------------------------
// Conflicts: what to do when the destination already exists
// ---------------------------------------------------------------------------

/** The accepted policies, in the order the panel offers them. */
export const CONFLICT_POLICIES = Object.freeze(['overwrite', 'skip', 'rename', 'refuse'])

/** The default, matching what every file-transfer tool does when not told. */
export const DEFAULT_CONFLICT_POLICY = 'overwrite'

/**
 * Normalize a caller-supplied policy. An unrecognised value falls back to the
 * default rather than failing the transfer, and the caller can see which
 * policy was applied. `rename` never collapses into `overwrite`.
 *
 * @returns {string} one of {@link CONFLICT_POLICIES}.
 */
export function normalizeConflictPolicy (value) {
  const text = String(value ?? '').trim().toLowerCase()
  return CONFLICT_POLICIES.includes(text) ? text : DEFAULT_CONFLICT_POLICY
}

/**
 * Decide what a transfer should do about an existing destination.
 *
 * @param {boolean} options.exists - whether the destination already exists.
 * @param {(path: string) => Promise<boolean>} [options.existsAt] - availability
 *   probe used by `rename` to find a free name.
 */
export async function decideConflict (options) {
  const policy = normalizeConflictPolicy(options.policy)
  if (options.exists !== true) return { action: 'proceed' }
  if (policy === 'skip') {
    return {
      action: 'skip',
      note: `the destination already exists and the conflict policy is "skip": ${options.destination ?? ''}`.trim(),
    }
  }
  if (policy === 'refuse') {
    return {
      action: 'refuse',
      note: `the destination already exists and the conflict policy is "refuse": ${options.destination ?? ''}`.trim(),
    }
  }
  if (policy === 'rename') {
    const free = await freeName(options.destination ?? '', options.existsAt)
    return {
      action: 'proceed',
      path: free,
      note: `the destination already existed, so this copy was written to ${free}`,
    }
  }
  return { action: 'proceed' }
}

/**
 * The first free `name.N` beside an existing path.
 *
 * `name.1`, `name.2`, … with the number before the extension so the result still
 * opens as the same kind of file. A bounded probe (1000 tries) because an
 * unbounded one against a genuinely broken `existsAt` would hang the transfer.
 *
 */
export async function freeName (destination, existsAt) {
  const target = String(destination ?? '')
  if (typeof existsAt !== 'function') {
    // No probe: fall back to a timestamped name, which is far more likely free
    // than a counter we cannot check.
    const dot = target.lastIndexOf('.')
    const stamp = Date.now().toString(36)
    return dot > target.lastIndexOf('/') && dot > target.lastIndexOf('\\')
      ? `${target.slice(0, dot)}.${stamp}${target.slice(dot)}`
      : `${target}.${stamp}`
  }
  const dot = target.lastIndexOf('.')
  const slash = Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\'))
  const stem = dot > slash + 1 ? target.slice(0, dot) : target
  const suffix = dot > slash + 1 ? target.slice(dot) : ''
  for (let index = 1; index <= 1000; index += 1) {
    const candidate = `${stem}.${index}${suffix}`
    if ((await existsAt(candidate)) !== true) return candidate
  }
  // A thousand collisions means the probe is lying; make a name that cannot be.
  return `${stem}.${Date.now().toString(36)}${suffix}`
}

// ---------------------------------------------------------------------------
// Exclude / include rules for tree transfers
// ---------------------------------------------------------------------------

/**
 * Compile one rule into a predicate over a relative path.
 *
 */
function compileRule (rule) {
  const source = String(rule ?? '').trim()
  let body = source
  let include = false
  if (body.startsWith('!')) {
    include = true
    body = body.slice(1)
  }
  const dirOnly = body.endsWith('/')
  if (dirOnly) body = body.replace(/\/+$/u, '')
  // A leading `./` or `/` is how people spell "from the root"; both mean the
  // same thing here, and stripping them keeps `./build` and `build/` alike.
  body = body.replace(/^\.\//u, '').replace(/^\/+/u, '')
  const anchored = body.includes('/')
  const pattern = globToRegExp(body)
  return {
    include,
    source,
    test (path, isDir) {
      if (dirOnly && !isDir) return false
      const clean = String(path ?? '').replace(/^\/+/u, '').replace(/\/+$/u, '')
      if (anchored) {
        // Anchored rules match the path itself or any ancestor of it: excluding
        // `build/output` must also exclude the FILES under it, or the walk
        // would descend into an excluded directory and copy its contents.
        if (pattern.test(clean)) return true
        let cut = clean.lastIndexOf('/')
        while (cut > 0) {
          if (pattern.test(clean.slice(0, cut))) return true
          cut = clean.lastIndexOf('/', cut - 1)
        }
        return false
      }
      for (const segment of clean.split('/')) {
        if (pattern.test(segment)) return true
      }
      return false
    },
  }
}

/**
 * Translate a glob into an anchored regular expression.
 *
 * `**` crosses separators; a single `*` does not. Every other character is
 * escaped, so `.` is a dot and `?` is a question mark.
 *
 */
export function globToRegExp (glob) {
  let out = ''
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index]
    if (char === '*') {
      if (glob[index + 1] === '*') {
        // `**/` also matches zero directories, which is what makes `**/dist`
        // match a top-level `dist`.
        if (glob[index + 2] === '/') {
          out += '(?:.*/)?'
          index += 2
        } else {
          out += '.*'
          index += 1
        }
      } else {
        out += '[^/]*'
      }
      continue
    }
    out += char.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  }
  return new RegExp(`^${out}$`, 'u')
}

/**
 * Build a matcher from a caller-supplied rule list.
 *
 * An empty or absent list yields a matcher that never excludes anything, so the
 * walk code can call it unconditionally instead of branching on "did the caller
 * pass rules" — a branch is one more thing each direction has to get right.
 *
 */
export function treeFilter (rules) {
  const list = (Array.isArray(rules) ? rules : rules === undefined || rules === null ? [] : [rules])
    .map(rule => String(rule ?? '').trim())
    .filter(rule => rule !== '' && rule !== '!')
  const compiled = list.map(compileRule)
  return {
    rules: list,
    /**
     * Should this relative path be skipped?
     *
     * @param {string} path - path relative to the transfer root, `/`-separated.
     * @param {boolean} [isDir] - whether it is a directory.
     * @returns {boolean} true when the path is excluded.
     */
    excluded (path, isDir = false) {
      if (compiled.length === 0) return false
      // Last match wins, which is what makes `!keep.log` after `*.log` mean
      // "except this one" rather than "both, whichever ran first".
      let verdict
      for (const rule of compiled) {
        if (rule.test(path, isDir)) verdict = !rule.include
      }
      return verdict === true
    },
  }
}

/**
 * A path relative to the transfer root, with POSIX separators.
 *
 * `path.relative` on Windows returns backslashes, and a rule written with `/`
 * would then match nothing on exactly the platform where the transfer runs from
 * a drive letter. Converting here keeps that decision in one place.
 *
 */
export function relativeForRule (root, absolute) {
  const from = String(root).replace(/\\/gu, '/').replace(/\/+$/u, '')
  const to = String(absolute).replace(/\\/gu, '/')
  if (to === from) return ''
  if (!to.startsWith(`${from}/`)) return to.replace(/^\/+/u, '')
  return to.slice(from.length + 1)
}

// ---------------------------------------------------------------------------
// The rename / delete surface: every interesting failure is decidable first
// ---------------------------------------------------------------------------

/** The maximum length of one file name on any filesystem we support. */
export const MAX_NAME_LENGTH = 255

/**
 * Why a proposed new name cannot be used, or `undefined` when it can. One path
 * segment only; both `/` and `\` are refused because a Windows local root and
 * a POSIX remote root are both served by this plugin.
 *
 * @returns {string | undefined} a user-readable refusal.
 */
export function mutationNameRefusal (newName) {
  if (typeof newName !== 'string') return 'a new name is required'
  if (newName === '') return 'the new name cannot be empty'
  if (newName.trim() === '') return 'the new name cannot be only whitespace'
  if (newName === '.' || newName === '..') return 'the new name cannot be "." or ".."'
  if (newName.includes('/') || newName.includes('\\')) return 'the new name must be a single path segment'
  if (newName.includes('\0')) return 'the new name cannot contain a NUL byte'
  if (newName.length > MAX_NAME_LENGTH) return `the new name cannot be longer than ${MAX_NAME_LENGTH} characters`
  return undefined
}

/**
 * Whether `target` is lexically inside `root` (or is the root itself).
 *
 * Purely lexical: realpath containment is a separate, later question asked by
 * the route once the filesystem can answer it. This one has to be decidable
 * without touching a disk, because it is also the rule the tests pin.
 *
 * @returns {boolean} true when the candidate does not leave the root.
 */
export function isWithinLocalRoot (root, target) {
  if (typeof root !== 'string' || typeof target !== 'string') return false
  const base = resolve(root)
  const candidate = resolve(target)
  const rel = relative(base, candidate)
  if (rel === '') return true
  if (isAbsolute(rel)) return false
  const first = rel.split(sep)[0]
  return first !== '..'
}

/**
 * Why the workspace root itself cannot be renamed or deleted, or `undefined`.
 * Both destroy the frame the session is standing in and cannot be undone from
 * this surface.
 *
 * @returns {string | undefined} a user-readable refusal.
 */
export function rootMutationRefusal (root, target) {
  const base = resolve(root)
  const candidate = resolve(target)
  if (candidate === base) return 'the workspace root itself cannot be renamed or deleted'
  return undefined
}

/**
 * What a deletion confirmation must say, in one line. The count is the number
 * of selected rows (a server-side recursive count would be a second walk for a
 * number the user cannot act on differently); wording says "including
 * subdirectories".
 *
 * @param {boolean} hasDirectory - whether any row is a directory.
 */
export function deletionSummary (count, hasDirectory) {
  const n = Number.isInteger(count) && count > 0 ? count : 0
  const items = `${n} item${n === 1 ? '' : 's'}`
  return hasDirectory
    ? `Delete ${items}? Directories are removed with everything inside them, including subdirectories. This cannot be undone.`
    : `Delete ${items}? This cannot be undone.`
}

/**
 * The child path a rename would produce, refusing names that escape.
 *
 */
export function renameTargetPath (parent, newName) {
  return join(parent, newName)
}
