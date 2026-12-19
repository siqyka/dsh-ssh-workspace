/**
 * Fast paths for directory transfers: one tar stream, or one identity sweep.
 *
 * `uploadTree` / `downloadTree` move a tree one file at a time, and each file
 * costs a handful of SFTP round trips. On a 200–300 ms link a directory of a
 * few thousand files therefore takes tens of minutes, almost none of it moving
 * bytes. This module adds two other ways to do the same job, and the per-file
 * walk stays the fallback:
 *
 *  - **packed** — the remote host has `tar`. Upload: the local tree is packed
 *    into a tar stream, written once to a staging file beside the destination,
 *    and unpacked by the host's own `tar`; download: `tar -cf -` on the host and
 *    a local unpack. One stream each way instead of four round trips per file.
 *  - **incremental** — no `tar`. Still one file at a time, but ONE command
 *    first lists every remote file as `size mtime path`, and files whose
 *    identity matches the local side are skipped. The second run of a synced
 *    tree costs one command instead of one transfer per file.
 *
 * What does NOT change:
 *
 *  - **The conflict policy still decides per file, before anything is written.**
 *    A packed transfer knows its whole member list up front, which is what makes
 *    `refuse` ("fail before writing anything") keep its promise for a tree — the
 *    decision is taken for every member before the first byte moves.
 *  - **Nothing can leave the destination.** Packed download members are
 *    validated by `tarEntries` before they are written; packed upload members
 *    come from our own walk and are re-rooted under the destination.
 *  - **A stream that stopped is not a stream that finished.** `execStream`
 *    rejects when the exit status never arrives, and a half-received archive is
 *    never unpacked.
 *  - **Resume is not supported in packed mode**, and the result says
 *    `resumeSupported: false` rather than silently ignoring the flag.
 *
 * Two hard ceilings keep a hostile or accidental archive from filling a disk:
 * {@link PACKED_MAX_MEMBERS} members and {@link PACKED_MAX_BYTES} unpacked
 * bytes. Exceeding either aborts the transfer and removes the staging files.
 *
 * @module @shiqyka/dsh-ssh-workspace/packed-transfer
 */

import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'

import { normalizeRemotePath } from '../core/protocol.js'
import { shellQuote } from '../core/shared.js'
import {
  assertFencedRealpath,
  sftpCloseHandle,
  sftpMkdirp,
  sftpOpenHandle,
  sftpStatOrNull,
  sftpUnlinkOrNull,
  sftpWriteHandle,
} from '../fs/remote-fs.js'
import { tarStream } from './archive.js'
import { transferDeadline, transferTimeoutsOf } from './deadline.js'
import { tarEntries } from './tar-entries.js'
import { DEFAULT_MAX_BYTES, downloadTree, fenceUploadTarget, remoteParentOf, transferFile, uploadTree } from './transfer.js'
import {
  decideConflict,
  freeName,
  normalizeConflictPolicy,
  relativeForRule,
  sourceIdentity,
  treeFilter,
} from './transfer-rules.js'

/** Members one packed transfer may carry. */
export const PACKED_MAX_MEMBERS = 20_000

/** Unpacked bytes one packed transfer may carry (four times the single-file cap). */
export const PACKED_MAX_BYTES = DEFAULT_MAX_BYTES * 4

/** How long one remote `tar` invocation may take before it is abandoned. */
export const PACKED_COMMAND_TIMEOUT_MS = 30 * 60_000

/** The three behaviours a tree transfer can report. */
export const TREE_MODES = Object.freeze(['packed', 'incremental', 'per-file'])

/**
 * Which fast path a recursive transfer should use.
 *
 * `tar` decides packed. Incremental is the fallback because it is never WORSE
 * than per-file (one extra command, and its result is what a per-file walk would
 * have learned the slow way); the caller still falls back to per-file when the
 * host's `find` does not produce the shape this module understands — see
 * {@link parseFindListing}.
 *
 * @param {{requested?: string, capabilities?: object}} options - the caller's
 *   preference and the probed capability map.
 * @returns {'packed'|'incremental'|'per-file'} the mode to use.
 */
export function chooseTreeMode (options = {}) {
  const requested = options.requested
  if (requested === 'per-file' || requested === 'packed' || requested === 'incremental') {
    if (requested === 'packed' && options.capabilities?.tar !== true) {
      // Asking for packed on a host without tar is a caller mistake worth
      // reporting, but not worth failing a transfer over: the honest answer is
      // the fallback, and the mode field says so.
      return 'incremental'
    }
    return requested
  }
  return options.capabilities?.tar === true ? 'packed' : 'incremental'
}

/** A short token for one staging name. */
function stagingToken () {
  return randomBytes(6).toString('hex')
}

/** One remote stat, or null. */
async function remoteInfo (engine, alias, remotePath) {
  try {
    return await engine.withSftp(alias, async (sftp) => await sftpStatOrNull(sftp, remotePath), { kind: 'read' })
  } catch {
    return null
  }
}

/** `mkdir -p` one remote directory (fenced by the engine's own SFTP wrapper). */
async function ensureRemoteDir (engine, alias, remotePath) {
  await engine.withSftp(alias, async (sftp) => { await sftpMkdirp(sftp, remotePath, remotePath) }, { kind: 'write' })
}

/** Run one remote command and return its collected outcome; throws on failure. */
async function remoteCommand (engine, alias, command, what) {
  const outcome = await engine.exec(alias, command, { timeoutMs: PACKED_COMMAND_TIMEOUT_MS, channel: 'transfer', origin: 'transfer' })
  if (outcome?.exitCode !== 0) {
    const detail = String(outcome?.stderr ?? '').trim().split('\n').pop() ?? ''
    throw new Error(`${what} failed (exit ${outcome?.exitCode ?? 'null'})${detail === '' ? '' : `: ${detail}`}`)
  }
  return outcome
}

/** Write an async iterable of Buffers to one new remote file. */
async function writeRemoteStream (engine, alias, remotePath, chunks, signal, timeouts = transferTimeoutsOf()) {
  return await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, remotePath, timeouts)
    const handle = await deadline.step(() => sftpOpenHandle(sftp, remotePath, 'wx', remotePath))
    let written = 0
    try {
      for await (const chunk of chunks) {
        signal?.throwIfAborted?.()
        await deadline.step(() => sftpWriteHandle(sftp, handle, chunk, remotePath, written))
        written += chunk.length
        deadline.copied = written
      }
    } finally {
      await deadline.bounded(() => sftpCloseHandle(sftp, handle))
    }
    return written
  }, { kind: 'write' })
}

/**
 * The POSIX mode one packed member carries.
 *
 * A tar entry's mode is not decoration: `tar -xf` applies it verbatim on the
 * receiving host, so a directory member without an execute bit produces a tree
 * that nobody — including the same transfer's later steps — can walk into.
 *
 * Windows cannot supply that bit. Node there reports `0o666` for every regular
 * file and `0o444` for a read-only one, for directories as well, so passing the
 * bits through wrote `drw-rw-r--` directories to the host: the nested files
 * became unreachable, `rm -rf` refused them, and a "successful" packed upload
 * had silently half-landed. Measured on a Linux host.
 *
 * Windows therefore sends the conventional pair, and a POSIX source is trusted
 * except for the one bit whose absence breaks traversal. This is a copy, not a
 * `tar -p` restore: ownership, setuid/setgid, and exact modes are not preserved.
 *
 * @param {import('node:fs').Stats} info - the local entry's stats.
 * @param {boolean} directory - whether the member is a directory.
 * @returns {number} the mode to write into the tar header.
 */
function memberModeOf (info, directory) {
  if (process.platform === 'win32') return directory ? 0o755 : 0o644
  const base = info.mode & 0o777
  return directory ? (base | 0o100) : base
}

/**
 * Walk a local tree into the member list a packed upload needs.
 *
 * Directories are included even when empty (a packed transfer that dropped them
 * would not reproduce the tree). Symlinks and special files are counted, not
 * followed: the per-file path skips them too, and following one turns "upload
 * this directory" into an unbounded walk.
 */
async function collectLocalMembers (localPath, filter, signal) {
  const members = []
  let links = 0
  let excluded = 0
  const walk = async (dir, rel) => {
    signal?.throwIfAborted?.()
    const entries = await readdir(dir, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      signal?.throwIfAborted?.()
      const source = path.join(dir, entry.name)
      const memberRel = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (filter.excluded(memberRel, entry.isDirectory())) {
        excluded += 1
        continue
      }
      const info = await lstat(source)
      if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) {
        links += 1
        continue
      }
      if (info.isDirectory()) {
        members.push({ rel: memberRel, type: 'directory', size: 0, mode: memberModeOf(info, true), mtime: info.mtimeMs, local: source })
        await walk(source, memberRel)
        continue
      }
      members.push({ rel: memberRel, type: 'file', size: info.size, mode: memberModeOf(info, false), mtime: info.mtimeMs, local: source })
    }
  }
  await walk(localPath, '')
  return { members, links, excluded }
}

/**
 * Apply the conflict policy to every member BEFORE any byte moves.
 *
 * This is the packed counterpart of `uploadTree`'s pre-pass, and it returns the
 * decisions rather than acting on them: `refuse` has to be able to stop the
 * whole transfer with nothing written, which means the caller decides when the
 * first byte is allowed to move.
 *
 * @returns {Promise<{skipped: number, kept: object[]}>} the members to pack.
 */
async function decideMembers (engine, alias, members, { policy, destinationOf }) {
  const kept = []
  let skipped = 0
  for (const member of members) {
    const destination = destinationOf(member.rel)
    if (member.type !== 'file') {
      // A directory MERGES into an existing one (that is what a copy means), but
      // a file sitting where a directory has to go is a collision no policy can
      // repair, so it is always refused.
      const info = await remoteInfo(engine, alias, destination)
      if (info !== null && typeof info.isDirectory === 'function' && info.isDirectory() !== true) {
        throw new Error(`a file already exists where the tree needs a directory: ${destination}`)
      }
      kept.push(member)
      continue
    }
    const info = await remoteInfo(engine, alias, destination)
    const decision = await decideConflict({
      policy,
      exists: info !== null,
      destination,
      existsAt: async candidate => (await remoteInfo(engine, alias, candidate)) !== null,
    })
    if (decision.action === 'refuse') throw new Error(decision.note ?? `the destination already exists: ${destination}`)
    if (decision.action === 'skip') {
      skipped += 1
      continue
    }
    if (typeof decision.path === 'string' && decision.path !== destination) {
      // A renamed member: the packed archive carries the NEW spelling, so the
      // extraction writes it where the decision said.
      kept.push({ ...member, rel: member.rel.split('/').slice(0, -1).concat([path.posix.basename(decision.path)]).join('/') })
      continue
    }
    kept.push(member)
  }
  return { skipped, kept }
}

/**
 * Upload one directory as a single tar stream.
 *
 * @returns {Promise<{mode: 'packed', files: number, bytes: number, skipped: number, excluded: number, links: number, verified?: object, resumeSupported: false}>}
 */
export async function packedUpload (engine, options) {
  const { alias, localPath, remotePath, roots, signal, onProgress, verify } = options
  const policy = normalizeConflictPolicy(options.onConflict)
  const filter = treeFilter(options.exclude)
  const root = normalizeRemotePath(remotePath)
  const collected = await collectLocalMembers(localPath, filter, signal)
  if (collected.members.length > PACKED_MAX_MEMBERS) {
    throw new Error(`the tree has ${collected.members.length} entries; a packed transfer is limited to ${PACKED_MAX_MEMBERS} — transfer it in parts`)
  }
  const totalBytes = collected.members.reduce((sum, member) => sum + (member.type === 'file' ? member.size : 0), 0)
  if (totalBytes > PACKED_MAX_BYTES) {
    throw new Error(`the tree is ${totalBytes} bytes unpacked; a packed transfer is limited to ${PACKED_MAX_BYTES} — transfer it in parts`)
  }

  const destinationOf = rel => `${root.replace(/\/+$/u, '')}/${rel}`
  const decided = await decideMembers(engine, alias, collected.members, { policy, destinationOf })
  const staging = `${remoteParentOf(root)}/.dsh-up-${stagingToken()}.tar`
  const hash = createHash('sha256')
  let written = 0
  try {
    if (roots instanceof Set) {
      await engine.withSftp(alias, async (sftp) => {
        await fenceUploadTarget(sftp, alias, root, roots, 'upload')
      }, { kind: 'write' })
    }
    await ensureRemoteDir(engine, alias, remoteParentOf(root))
    // One pass: the archive is hashed as it is written, so verification costs
    // nothing extra locally.
    const hashing = async function * (source) {
      for await (const chunk of source) {
        hash.update(chunk)
        written += chunk.length
        onProgress?.({ bytes: written })
        yield chunk
      }
    }
    await writeRemoteStream(engine, alias, staging, hashing(tarStream(membersToEntries(decided.kept))), signal, transferTimeoutsOf(options))
    let verified
    if (verify === true) {
      const remote = await remoteCommand(engine, alias, `sha256sum ${shellQuote(staging)}`, 'hashing the archive')
      const remoteDigest = String(remote?.stdout ?? '').trim().split(/\s+/u)[0] ?? ''
      verified = {
        mode: 'archive',
        matches: remoteDigest === hash.digest('hex'),
        detail: 'the whole tar archive is compared, not each file',
      }
      if (verified.matches !== true) throw new Error('the archive arrived with different bytes than were sent')
    }
    await ensureRemoteDir(engine, alias, root)
    // One command: unpack the staged archive into the destination. `tar` only
    // ever sees the staging path and the destination root, both quoted here.
    await remoteCommand(engine, alias, `tar -xf ${shellQuote(staging)} -C ${shellQuote(root)}`, 'unpacking the archive')
    return {
      mode: 'packed',
      files: decided.kept.filter(member => member.type === 'file').length,
      bytes: totalBytes,
      skipped: decided.skipped,
      excluded: collected.excluded,
      links: collected.links,
      resumeSupported: false,
      ...(verified === undefined ? {} : { verified }),
    }
  } finally {
    try { await engine.withSftp(alias, async (sftp) => { await sftpUnlinkOrNull(sftp, staging) }, { kind: 'write' }) } catch { /* staging may never have existed */ }
  }
}

/** Turn member descriptors into the entry iterable `tarStream` consumes. */
function * membersToEntries (members, onFile) {
  for (const member of members) {
    if (member.type === 'directory') {
      yield { path: `${member.rel}/`, type: '5', mode: member.mode, mtime: Math.trunc(member.mtime / 1000) }
      continue
    }
    onFile?.()
    yield {
      path: member.rel,
      type: '0',
      size: member.size,
      mode: member.mode,
      mtime: Math.trunc(member.mtime / 1000),
      chunks: createReadStream(member.local, { highWaterMark: 256 * 1024 }),
    }
  }
}

/**
 * Download one directory from a single tar stream.
 *
 * The archive is unpacked into a LOCAL staging directory first, then members are
 * placed into the destination under the conflict policy — so `refuse` can still
 * abort with the destination untouched, and `skip` / `rename` can be decided
 * without a second remote round trip per file.
 */
export async function packedDownload (engine, options) {
  const { alias, remotePath, localPath, roots, signal, onProgress, verify } = options
  const policy = normalizeConflictPolicy(options.onConflict)
  const filter = treeFilter(options.exclude)
  const root = normalizeRemotePath(remotePath)
  const staging = `${localPath}.dsh-down-${stagingToken()}`
  const hash = createHash('sha256')
  let membersSeen = 0
  let unpackedBytes = 0
  let links = 0
  let excluded = 0
  /** @type {Array<{rel: string, type: string, size: number, mode: number}>} */
  const unpacked = []
  let stream
  try {
    if (roots instanceof Set) {
      await engine.withSftp(alias, async (sftp) => {
        await assertFencedRealpath(sftp, alias, root, roots, { verb: 'download' })
      }, { kind: 'read' })
    }
    await mkdir(staging, { recursive: true })
    stream = await engine.execStream(alias, {
      command: `tar -cf - -C ${shellQuote(root)} .`,
      channel: 'transfer',
      origin: 'transfer',
      signal,
    })
    // One pass: hash what arrives, unpack it, and count it. The reader rejects a
    // traversal member before anything is written from it.
    const hashed = (async function * () {
      for await (const chunk of stream.stdout) {
        hash.update(chunk)
        yield chunk
      }
    })()
    for await (const member of tarEntries(hashed)) {
      membersSeen += 1
      if (membersSeen > PACKED_MAX_MEMBERS) throw new Error(`the archive has more than ${PACKED_MAX_MEMBERS} members`)
      const rel = member.path.replace(/^\.\//u, '')
      if (rel === '' || rel === '.') continue
      if (filter.excluded(rel, member.type === 'directory')) {
        excluded += 1
        if (member.type === 'file') { for await (const _chunk of member.chunks) { /* drain */ } }
        continue
      }
      const target = path.join(staging, rel)
      if (member.type === 'directory') {
        await mkdir(target, { recursive: true, mode: member.mode === 0 ? 0o755 : member.mode })
        unpacked.push({ rel, type: 'directory', size: 0, mode: member.mode })
        continue
      }
      if (member.type !== 'file') {
        links += 1
        continue
      }
      unpackedBytes += member.size
      if (unpackedBytes > PACKED_MAX_BYTES) {
        throw new Error(`the archive unpacks to more than ${PACKED_MAX_BYTES} bytes`)
      }
      await mkdir(path.dirname(target), { recursive: true })
      const handle = await open(target, 'w', member.mode === 0 ? 0o644 : member.mode)
      try {
        for await (const chunk of member.chunks) await handle.write(chunk)
      } finally {
        await handle.close()
      }
      onProgress?.({ files: unpacked.length, bytes: unpackedBytes })
      unpacked.push({ rel, type: 'file', size: member.size, mode: member.mode })
    }
    await stream.result()
    if (verify === true) {
      const remote = await remoteCommand(engine, alias, `tar -cf - -C ${shellQuote(root)} . | sha256sum`, 'hashing the archive')
      const remoteDigest = String(remote?.stdout ?? '').trim().split(/\s+/u)[0] ?? ''
      if (remoteDigest !== hash.digest('hex')) throw new Error('the archive arrived with different bytes than the host sent')
    }

    // Decisions are taken over the finished staging tree, before one file is
    // moved: `refuse` must be able to leave the destination untouched.
    const plan = []
    let skipped = 0
    for (const member of unpacked) {
      const target = path.join(localPath, member.rel)
      const existing = await stat(target).catch(() => undefined)
      const decision = await decideConflict({
        policy,
        exists: existing !== undefined,
        destination: target,
        existsAt: async candidate => (await stat(candidate).catch(() => undefined)) !== undefined,
      })
      if (decision.action === 'refuse') throw new Error(decision.note ?? `the destination already exists: ${target}`)
      if (decision.action === 'skip') {
        if (member.type === 'file') skipped += 1
        continue
      }
      plan.push({ member, target: decision.path ?? target })
    }
    await mkdir(localPath, { recursive: true })
    let files = 0
    for (const { member, target } of plan) {
      if (member.type === 'directory') {
        await mkdir(target, { recursive: true, mode: member.mode === 0 ? 0o755 : member.mode })
        continue
      }
      await mkdir(path.dirname(target), { recursive: true })
      const source = path.join(staging, member.rel)
      try {
        await rename(source, target)
      } catch (error) {
        // A destination on another filesystem cannot be renamed into; a copy is
        // the only answer then. Anything else is a real failure.
        if (error?.code !== 'EXDEV') throw error
        await copyFile(source, target)
      }
      files += 1
    }
    return {
      mode: 'packed',
      files,
      bytes: unpackedBytes,
      skipped,
      excluded,
      links,
      resumeSupported: false,
    }
  } finally {
    try { stream?.terminate() } catch { /* already settled */ }
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Parse the one `find` listing that makes an incremental upload possible.
 *
 * The format is GNU-specific (`-printf '%s %T@ %p\n'`), and the handling of a
 * host whose `find` prints something else is deliberate: return `null`, which
 * the caller turns into "fall back to per-file". Guessing would mean comparing
 * sizes against mtimes that are not mtimes.
 *
 * @returns {Map<string, string>|null} absolute path → `size:mtimeMs`, or null
 *   when the output is not the expected shape.
 */
export function parseFindListing (text, root) {
  if (typeof text !== 'string') return null
  const normalizedRoot = normalizeRemotePath(root)
  const map = new Map()
  for (const line of text.split(/\r?\n/u)) {
    if (line === '') continue
    const match = /^(\d+) (\d+(?:\.\d+)?) (\/.*)$/u.exec(line)
    if (match === null) return null
    const [, sizeText, mtimeText, remotePath] = match
    if (!remotePath.startsWith(`${normalizedRoot}/`)) return null
    const mtimeMs = Math.trunc(Number.parseFloat(mtimeText) * 1000)
    if (!Number.isFinite(mtimeMs)) return null
    // The SAME formatter the local side uses: `find` reports float seconds while
    // a local stat reports milliseconds, and building the two sides separately
    // is how they drift apart (the identity is second-granular on purpose — see
    // `sourceIdentity`).
    map.set(remotePath, sourceIdentity({ size: Number(sizeText), mtimeMs }))
  }
  return map
}

/** The `find` command one incremental transfer runs, as one shell line. */
export function findListingCommand (root) {
  return `find ${shellQuote(normalizeRemotePath(root))} -type f -printf '%s %T@ %p\\n'`
}

/**
 * Upload with one identity sweep: files whose size and mtime already match are
 * not sent again.
 *
 * @returns {Promise<{mode: 'incremental', files: number, bytes: number, skipped: number, excluded: number, links: number}|{mode: 'per-file'}>}
 *   `{mode: 'per-file'}` when the host's `find` did not produce the expected
 *   shape, so the caller can run the ordinary walk.
 */
export async function incrementalUpload (engine, options) {
  const { alias, localPath, remotePath, signal, onProgress } = options
  const policy = normalizeConflictPolicy(options.onConflict)
  const filter = treeFilter(options.exclude)
  const root = normalizeRemotePath(remotePath)
  const outcome = await engine.exec(alias, findListingCommand(root), { timeoutMs: 120_000, channel: 'transfer', origin: 'transfer' })
  // A missing root is not a shape problem: `find` exits nonzero and stderr says
  // so, and an empty map is the right answer (everything is new).
  if (outcome?.exitCode !== 0 && !/No such file or directory/u.test(String(outcome?.stderr ?? ''))) return { mode: 'per-file' }
  const listing = parseFindListing(String(outcome?.stdout ?? ''), root)
  if (listing === null) return { mode: 'per-file' }

  const collected = await collectLocalMembers(localPath, filter, signal)
  // `refuse` still has to fail before writing anything: check every changed file
  // for an existing destination first.
  const changed = []
  let skipped = 0
  for (const member of collected.members) {
    if (member.type !== 'file') continue
    const destination = `${root.replace(/\/+$/u, '')}/${member.rel}`
    if (listing.get(destination) === sourceIdentity({ size: member.size, mtimeMs: member.mtime })) {
      skipped += 1
      continue
    }
    changed.push({ member, destination })
  }
  if (policy === 'refuse') {
    for (const { destination } of changed) {
      if ((await remoteInfo(engine, alias, destination)) !== null) {
        throw new Error(`the destination already exists and the conflict policy is "refuse": ${destination}`)
      }
    }
  }
  let files = 0
  let bytes = 0
  for (const { member, destination } of changed) {
    signal?.throwIfAborted?.()
    const result = await transferFile(engine, {
      alias,
      direction: 'upload',
      localPath: member.local,
      remotePath: destination,
      roots: options.roots,
      signal,
      onConflict: options.onConflict,
      stallTimeoutMs: options.stallTimeoutMs,
      timeoutMs: options.timeoutMs,
    })
    if (result.skipped === true) {
      skipped += 1
      continue
    }
    files += 1
    bytes += result.bytes
    onProgress?.({ files, bytes })
  }
  return {
    mode: 'incremental',
    files,
    bytes,
    skipped,
    excluded: collected.excluded,
    links: collected.links,
  }
}

/**
 * Download with one identity sweep (the mirror of {@link incrementalUpload}).
 *
 * @returns {Promise<{mode: 'incremental', files: number, bytes: number, skipped: number, excluded: number, links: string[]}|{mode: 'per-file'}>}
 */
export async function incrementalDownload (engine, options) {
  const { alias, remotePath, localPath, signal, onProgress } = options
  const filter = treeFilter(options.exclude)
  const root = normalizeRemotePath(remotePath)
  const outcome = await engine.exec(alias, findListingCommand(root), { timeoutMs: 120_000, channel: 'transfer', origin: 'transfer' })
  if (outcome?.exitCode !== 0) return { mode: 'per-file' }
  const listing = parseFindListing(String(outcome?.stdout ?? ''), root)
  if (listing === null) return { mode: 'per-file' }

  let files = 0
  let bytes = 0
  let skipped = 0
  let excluded = 0
  const sorted = [...listing.keys()].sort()
  for (const remoteFile of sorted) {
    signal?.throwIfAborted?.()
    const rel = remoteFile.slice(root.replace(/\/+$/u, '').length + 1)
    if (filter.excluded(rel, false)) {
      excluded += 1
      continue
    }
    const target = path.join(localPath, rel)
    const existing = await stat(target).catch(() => undefined)
    if (existing !== undefined && existing.isFile() &&
      sourceIdentity({ size: existing.size, mtimeMs: existing.mtimeMs }) === listing.get(remoteFile)) {
      skipped += 1
      continue
    }
    const result = await transferFile(engine, {
      alias,
      direction: 'download',
      localPath: target,
      remotePath: remoteFile,
      signal,
      onConflict: options.onConflict,
      stallTimeoutMs: options.stallTimeoutMs,
      timeoutMs: options.timeoutMs,
    })
    if (result.skipped === true) {
      skipped += 1
      continue
    }
    files += 1
    bytes += result.bytes
    onProgress?.({ files, bytes })
  }
  return { mode: 'incremental', files, bytes, skipped, excluded, links: [] }
}

/**
 * Link a caller's signal to a controller this backend owns.
 *
 * The backend must be able to abort a transfer by itself, but the caller's
 * signal remains authoritative. One controller sees both reasons, so every
 * mode receives the same signal shape.
 */
function linkedSignal (external) {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (external?.aborted === true) controller.abort()
  else external?.addEventListener?.('abort', onAbort, { once: true })
  return {
    signal: controller.signal,
    abort: () => controller.abort(),
    dispose: () => external?.removeEventListener?.('abort', onAbort),
  }
}

/**
 * Describe the backend a recursive transfer should use.
 *
 * This is the FF/22 M2.2 interface: `probe` answers the capability facts,
 * `uploadTree` / `downloadTree` run one direction on the selected mode,
 * `run` follows the caller's direction, and `abort` cancels through the same
 * signal every backend receives. Mode selection is unchanged from FF/15.
 *
 * @returns {Promise<{
 *   mode: 'packed'|'incremental'|'per-file',
 *   direction: 'upload'|'download',
 *   capabilities: object|undefined,
 *   probe: () => object|undefined,
 *   uploadTree: Function,
 *   downloadTree: Function,
 *   run: () => Promise<object>,
 *   abort: () => void,
 *   dispose: () => void,
 * }>} the selected backend.
 */
export async function selectTreeBackend (engine, options) {
  const direction = options.direction === 'download' ? 'download' : 'upload'
  let capabilities
  try {
    capabilities = await engine.probeCapabilities?.(options.alias)
  } catch {
    capabilities = undefined
  }
  const mode = chooseTreeMode({ requested: options.mode, capabilities })
  const link = linkedSignal(options.signal)
  const runOptions = { ...options, signal: link.signal }

  const runMode = async (wanted, wantedDirection = direction) => {
    const runWith = { ...runOptions, direction: wantedDirection }
    if (wanted === 'packed') {
      return wantedDirection === 'upload' ? await packedUpload(engine, runWith) : await packedDownload(engine, runWith)
    }
    if (wanted === 'incremental') {
      const result = wantedDirection === 'upload'
        ? await incrementalUpload(engine, runWith)
        : await incrementalDownload(engine, runWith)
      if (result.mode !== 'per-file') return result
    }
    const result = wantedDirection === 'upload'
      ? await uploadTree(engine, runWith)
      : await downloadTree(engine, runWith)
    return { ...result, mode: 'per-file' }
  }

  return {
    mode,
    direction,
    capabilities,
    probe: () => capabilities,
    uploadTree: () => runMode(mode, 'upload'),
    downloadTree: () => runMode(mode, 'download'),
    run: () => runMode(mode, direction),
    abort: link.abort,
    dispose: link.dispose,
  }
}

/**
 * Move one directory between the two worlds, choosing a fast path.
 *
 * This remains the front door the `ssh_workspace_transfer` tool calls for
 * `recursive: true`; it is a thin wrapper over {@link selectTreeBackend} so
 * the same result shape and error semantics are preserved.
 *
 * @returns {Promise<object>} the transfer result, always carrying `mode`.
 */
export async function transferTree (engine, options) {
  const backend = await selectTreeBackend(engine, options)
  try {
    return await backend.run()
  } finally {
    backend.dispose()
  }
}
