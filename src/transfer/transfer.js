/**
 * Move file bytes between this machine and a remote host without putting them
 * through the model.
 *
 * The plugin already has two ways to touch remote files: the `ssh://` file
 * tools run one file at a time through the filesystem seam, and
 * `ssh_workspace_exec` runs a shell. Neither moves a file's bytes efficiently —
 * a file tool forces the content through the conversation, and a shell needs a
 * quoting-safe base64 pipeline the model has to get right. A development
 * workflow constantly hits the gap: push a build artifact up, pull a log or a
 * generated asset down.
 *
 * Both directions stream in chunks, so a large file costs bounded memory. An
 * upload stages into a sibling temp name and renames on completion, so a reader
 * never observes a half-written file — the same publication discipline the
 * filesystem half uses for `write`.
 *
 * @module @shiqyka/dsh-ssh-workspace/transfer
 */

import { randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { formatRemotePath, normalizeRemotePath } from '../core/protocol.js'
import { tarStream, zipStream } from './archive.js'
import { transferDeadline, transferTimeoutsOf } from './deadline.js'
import { withSftpTimeout } from '../fs/sftp-timeout.js'
import {
  compareDigests, decideConflict, findRemoteHasher, hashLocalFile, hashRemoteFile,
  normalizeConflictPolicy, parseResumeRecord, planResume, relativeForRule, resumableStagingName,
  resumeRecord, resumeSidecarName, sidesOfTransfer, sourceIdentity, treeFilter,
} from './transfer-rules.js'
import {
  assertFencedRealpath,
  assertWithinRemoteRoots,
  DEFAULT_REMOTE_FILE_MODE,
  sftpAssertRegularOrAbsent,
  sftpCloseHandle,
  sftpMkdirp,
  sftpOpenHandle,
  sftpPublishRename,
  sftpReadHandle,
  sftpStatOrNull,
  sftpWriteHandle,
  writeFenceRoots,
} from '../fs/remote-fs.js'

/** SFTP read chunk, matching the filesystem half's own transfer size. */
const CHUNK_BYTES = 256 * 1024

/** Hard ceiling for parallel chunks within one single-file transfer. */
export const MAX_TRANSFER_CONCURRENCY = 4

/**
 * Validate a transfer concurrency value: absent and unusable values mean the
 * serial path (1); numeric values are floored and clamped to 1–4.
 *
 * @param {unknown} value - configured or per-call concurrency.
 * @returns {number} an integer in [1, 4].
 */
export function normalizeTransferConcurrency (value) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return 1
  return Math.min(MAX_TRANSFER_CONCURRENCY, Math.max(1, Math.floor(parsed)))
}

/**
 * The contiguous-prefix mark stored beside the source identity in an upload
 * resume sidecar. `parseResumeRecord` deliberately ignores unknown fields, so
 * this is read separately; an absent or malformed mark falls back to the
 * staged file's size, preserving the serial resume path.
 */
function contiguousBytesOf (text) {
  if (typeof text !== 'string') return undefined
  try {
    const value = JSON.parse(text)
    return value !== null && typeof value === 'object' && Number.isInteger(value.contiguousBytes) && value.contiguousBytes >= 0
      ? value.contiguousBytes
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Remember the first error a write stream reports.
 *
 * A stream emits `error` once, and a listener attached after that emission never
 * hears about it. The download path used to attach a throwaway listener at
 * creation and the real one only just before `end()`: an ENOSPC / EACCES from a
 * write in between was swallowed, `end()` then reported only
 * `ERR_STREAM_DESTROYED`, and the truncated staging file was renamed into place
 * as a success. Capture the failure at creation instead, and keep it for every
 * later step to check.
 *
 * @param {import('node:stream').Writable} stream
 * @returns {{error: Error | null}}
 */
export function trackWriteFailure (stream) {
  const state = { error: null }
  stream.on('error', (error) => {
    // The first failure is the real one; later emissions are its fallout.
    if (state.error === null) state.error = error instanceof Error ? error : new Error(String(error))
  })
  return state
}

/**
 * End a write stream and resolve only when everything it was given reached disk.
 *
 * `end(cb)`'s callback argument is not a success report: on a stream that was
 * already destroyed it is `ERR_STREAM_DESTROYED`, while the cause that destroyed
 * it is only visible in the earlier `error` event. Both are checked here.
 *
 * @param {import('node:stream').Writable} stream
 * @param {{error: Error | null}} state - from {@link trackWriteFailure}.
 * @returns {Promise<void>}
 */
export async function endWriteStream (stream, state) {
  if (state.error !== null) {
    try { stream.destroy() } catch { /* already destroyed */ }
    throw state.error
  }
  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error)
    stream.once('error', onError)
    stream.end((error) => {
      stream.off('error', onError)
      const failure = error ?? state.error
      if (failure === null || failure === undefined) resolve()
      else reject(failure)
    })
  })
  // An error emitted after the end callback is still a failure to publish.
  if (state.error !== null) throw state.error
}

/**
 * Resolve once a destroyed write stream has actually released its file.
 *
 * `createWriteStream` opens asynchronously. A transfer that fails on its first
 * chunk therefore reaches its cleanup while the open is still in flight: the
 * removal runs against a path that does not exist yet, and the file is created
 * a moment later — orphaned, with nothing left to collect it. Waiting for
 * `close` is what makes "the staging file is gone" a fact rather than a race.
 *
 * The caller destroys the stream first and then awaits this. That order is
 * safe because `close` is emitted asynchronously — at the earliest on the next
 * tick — so a listener attached in the same turn still sees it. A stream that
 * never opened never emits it, which is what the timeout covers.
 *
 * @param {import('node:stream').Writable} stream
 * @returns {Promise<void>}
 */
function settleWriteStream (stream) {
  if (stream.closed === true) return Promise.resolve()
  return new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      stream.off('close', finish)
      stream.off('error', finish)
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, 1000)
    if (typeof timer.unref === 'function') timer.unref()
    stream.once('close', finish)
    stream.once('error', finish)
    // A stream that never opened has no fd and no pending work; it still
    // emits `close`, but if it does not, the timer above covers it.
  })
}

/**
 * A staging name that two concurrent transfers cannot share.
 *
 * The old name was `pid + Date.now().toString(36)`. Two uploads to the same
 * destination started in the same millisecond — the panel's upload button
 * double-clicked, or a tree upload running beside a single-file upload — got
 * the SAME staging path, opened it `'w'`, and interleaved their bytes; worse,
 * the loser's failure cleanup deleted the file the winner was still writing.
 *
 * A random suffix makes a collision improbable; `'wx'` (O_EXCL) makes it
 * impossible to act on one silently. The two halves are complementary on
 * purpose: randomness avoids the retry, exclusivity turns a rare collision into
 * a retry instead of corruption.
 *
 */
export function stagingNameOf (target, direction) {
  const token = randomBytes(8).toString('hex')
  return `${String(target).replace(/\/+$/u, '')}.dsh-${direction}-${process.pid}-${Date.now().toString(36)}-${token}`
}

/** Refuse a local staging/sidecar path that is a symlink or a non-file. */
async function assertLocalRegularOrAbsent (target) {
  const info = await lstat(target).catch((error) => {
    if (error?.code === 'ENOENT') return null
    throw error
  })
  if (info === null) return null
  if (info.isSymbolicLink()) throw new Error(`refusing to use "${target}": it is a symbolic link`)
  if (!info.isFile()) throw new Error(`refusing to use "${target}": not a regular file`)
  return info
}

/**
 * Refuse a single transfer larger than this.
 *
 * Exported because the browser's two raw routes (`POST /upload`, `GET
 * /download`) move the same bytes through a different door, and `docs/
 * features.md` states "单文件上限 1 GiB" as a property of the PLUGIN. Measured
 * before this was shared: both browser routes were unbounded, so a 4 GiB file
 * was refused by the agent's tool and accepted by the panel — the limit was
 * true of one path and false of the documentation that described all of them.
 */
export const DEFAULT_MAX_BYTES = 1024 * 1024 * 1024

/** The message every oversize refusal uses, so the two doors phrase it alike. */
export function oversizeMessage (what, bytes, limit = DEFAULT_MAX_BYTES) {
  return `refusing to ${what} ${bytes} bytes (limit ${limit})`
}

/**
 * The reachability fence for one upload destination, shared with the filesystem
 * half.
 *
 * Why the upload path needs it AT ALL: `ssh_workspace_transfer` does not travel
 * through `ctx.fs`, so the router's write fence never sees it. Measured before
 * this existed, an upload whose parent directory was a symlink pointing outside
 * every mounted root landed its bytes there happily, while `write` to the same
 * spelling was refused with `FS_OUTSIDE_WORKSPACE` — the divergence the docs
 * promise does not exist ("两条写路径不会分叉"). Both halves of the router's
 * fence are therefore applied here: the lexical mounted-root check, and the
 * server `realpath` check that catches the link the lexical one cannot see.
 *
 * Both halves are consulted against {@link writeFenceRoots}, so the host's temp
 * area is reachable exactly as it is for `write` — the local sandbox lists a
 * constant `/tmp` in `writableRoots`, and a build artifact staged in `/tmp`
 * must not fail for a reason its local twin never hits.
 *
 * The fence is SKIPPED when no root set is supplied. That is not a hole: the
 * root set is the deployment's answer to "which directories do we serve", and a
 * caller that cannot answer it is using this module as the plain byte-mover it
 * also is (the unit tests, and any future non-workspace caller). Every
 * production caller — the agent tool and the browser's upload route — passes the
 * router's live `roots`, which is what makes the two write paths agree.
 *
 * Policy (the sandbox MODE and the session's SCOPE) is deliberately NOT decided
 * here: the tool owns it, and the browser route is a user action that answers to
 * the mounted-root fence only. Splitting it this way keeps one implementation of
 * each question instead of two that must not drift.
 *
 * @param {string} [verb] - the word for the message (default 'upload').
 * @returns {Promise<void>} resolves when the destination is reachable.
 * @throws {import('../fs/remote-fs.js').FsError} `FS_OUTSIDE_WORKSPACE` otherwise.
 */
export async function fenceUploadTarget (sftp, alias, remotePath, roots, verb = 'upload') {
  if (roots === undefined || roots === null) return
  const normalized = normalizeRemotePath(remotePath)
  const parts = { alias, remotePath: normalized, displayPath: formatRemotePath(alias, normalized) }
  const fence = writeFenceRoots(roots, parts)
  assertWithinRemoteRoots(fence, parts)
  await assertFencedRealpath(sftp, alias, normalized, fence, { verb })
}

/**
 * Copy one file up (local → remote) or down (remote → local).
 *
 * When both `resume` and `verify` are enabled, each attempt hashes the source
 * once before staging so the resume sidecar records its SHA-256; the next
 * attempt hashes the current source and lets the digest decide, catching a
 * same-second rewrite the size:mtime identity cannot see. That costs one extra
 * full read of the source per attempt, paid only when both options are on.
 * The digest is captured at this attempt's staging point rather than reused
 * from a previous verification: a successful transfer deletes its sidecar, and
 * keeping one around to carry that digest would leave a permanent litter file.
 *
 * @param {'upload'|'download'} options.direction - which way the bytes move.
 * @param {Function} [options.onProgress] - called with `{bytes, totalBytes}` as chunks land.
 * @param {'overwrite'|'skip'|'rename'|'refuse'} [options.onConflict] - what to do when the destination exists.
 */
export async function transferFile (engine, options) {
  const { alias, direction, localPath, remotePath, roots, signal, onProgress } = options
  signal?.throwIfAborted?.()
  // Validated before anything moves: a mistyped ceiling is an error, not a
  // silently unbounded transfer (see deadline.js).
  const timeouts = transferTimeoutsOf(options)
  const policy = normalizeConflictPolicy(options.onConflict)

  // The conflict decision happens BEFORE any byte moves, and it needs the
  // destination's state — which is remote for an upload and local for a
  // download. Doing it here (rather than inside the two branches) keeps the
  // policy in one place; the branches only learn whether to proceed.
  const destination = direction === 'upload' ? remotePath : localPath
  const exists = direction === 'upload'
    ? await remoteExists(engine, alias, remotePath, timeouts)
    : existsSync(localPath)
  const decision = await decideConflict({
    policy,
    exists,
    destination,
    existsAt: direction === 'upload'
      ? async candidate => await remoteExists(engine, alias, candidate, timeouts)
      : async candidate => existsSync(candidate),
  })
  if (decision.action === 'refuse') throw new Error(decision.note ?? 'the destination already exists')
  if (decision.action === 'skip') {
    return { bytes: 0, skipped: true, note: decision.note }
  }
  const target = decision.path ?? destination
  const concurrency = normalizeTransferConcurrency(options.concurrency ?? engine.tuning?.transferConcurrency)

  const result = direction === 'upload'
    ? await uploadFile(engine, { alias, localPath, remotePath: target, roots, signal, onProgress, resume: options.resume === true, verify: options.verify === true, maxBytes: options.maxBytes, concurrency, ...timeouts })
    : await downloadFile(engine, { alias, localPath: target, remotePath, signal, onProgress, resume: options.resume === true, verify: options.verify === true, maxBytes: options.maxBytes, concurrency, ...timeouts })

  /** @type {object} */
  const outcome = { bytes: result.bytes, ...(decision.path === undefined ? {} : { path: decision.path }), ...(decision.note === undefined ? {} : { note: decision.note }) }

  if (options.verify === true) {
    // Verification compares the two sides the copy actually touched; the
    // direction-to-sides invariant lives in `sidesOfTransfer`.
    const sides = sidesOfTransfer(direction, { source: direction === 'upload' ? localPath : remotePath, target })
    const verified = await verifyTransfer(engine, {
      alias,
      localPath: sides.localSide,
      remotePath: sides.remoteSide,
      signal,
    })
    // Digests are internal evidence (resume bookkeeping, diagnostics), not part
    // of the public transfer outcome a tool card renders.
    delete verified.digests
    Object.assign(outcome, verified)
  }
  return outcome
}

/**
 * Does the remote path exist?
 *
 * A stat that fails for ANY reason is treated as "does not exist": a permission
 * error on the parent would otherwise turn a conflict check into a failed
 * transfer, and the write itself will report the real problem.
 *
 * @returns {Promise<boolean>} whether something is there.
 */
async function remoteExists (engine, alias, remotePath, timeouts = transferTimeoutsOf()) {
  try {
    return await engine.withSftp(alias, async (sftp) => {
      const deadline = transferDeadline(alias, remotePath, timeouts)
      return (await deadline.step(() => sftpStatOrNull(sftp, remotePath))) !== null
    }, { kind: 'read' })
  } catch (error) {
    // A deadline firing is not "the file is absent": answering false would
    // silently turn a dead link into an overwrite decision. Every other
    // failure keeps the historical answer (the write itself reports it).
    if (error?.transferDeadline === true) throw error
    return false
  }
}

/**
 * Hash both sides and compare.
 *
 * A transfer that could not be verified is NOT a failed transfer — the bytes
 * moved and the caller can use the file. It is an UNVERIFIED one, and the result
 * says so with a reason. Reporting it as failure would be worse: a host without
 * `sha256sum` would then make every transfer look broken.
 *
 * The two sides are chosen by the caller through {@link sidesOfTransfer}; this
 * function does not decide which path is local and which is remote.
 * Both digests are returned on success and failure alike (each side is
 * `undefined` when it could not be hashed), so a caller can keep the content
 * evidence instead of discarding it after the boolean comparison.
 */
async function verifyTransfer (engine, request) {
  // `direction` is deliberately NOT taken here: which of the two paths names
  // the local side and which the remote one is the CALLER's fact (it knows the
  // conflict decision), and a re-derived one here is how the bug above returned.
  const { alias, localPath, remotePath, signal } = request
  const hasher = await findRemoteHasher(engine, alias, signal)
  if (hasher === undefined) {
    return {
      verified: false,
      verification: 'no sha256 tool (sha256sum / shasum / openssl) on the host, so the copy could not be verified',
      digests: { local: undefined, remote: undefined },
    }
  }
  const remote = await hashRemoteFile(engine, alias, remotePath, hasher, signal)
  const local = await hashLocalFile(localPath, signal)
  const digests = {
    local: typeof local === 'string' ? local.toLowerCase() : undefined,
    remote: typeof remote === 'string' ? remote.toLowerCase() : undefined,
  }
  const verdict = compareDigests(digests.local, digests.remote)
  if (verdict.ok) return { verified: true, digests }
  return { verified: false, verification: verdict.reason, digests }
}

/**
 * Local → remote, staged then renamed.
 *
 * @returns {Promise<{bytes: number}>} bytes copied.
 */
/**
 * Stamp a published remote file with its source's mtime.
 *
 * The incremental fast path decides "unchanged" by comparing `size:mtime`
 * (see `sourceIdentity`). A copy whose destination carries the transfer's own
 * clock can never look unchanged, so every later pass re-sends every file and
 * the feature reports `skipped: 0` forever — measured on a real host, both
 * directions, before this call existed.
 *
 * Best effort on purpose: a server that refuses `setstat` still received the
 * bytes, and the only cost of the refusal is a transfer that is repeated later.
 *
 * @param {object} sftp - the open SFTP session.
 * @param {string} remotePath - the published destination.
 * @param {number} mtimeMs - the source file's mtime in milliseconds.
 */
async function setRemoteMtime (sftp, remotePath, mtimeMs) {
  if (typeof mtimeMs !== 'number' || !Number.isFinite(mtimeMs) || mtimeMs <= 0) return
  const seconds = Math.trunc(mtimeMs / 1000)
  try {
    await new Promise((resolve, reject) => {
      sftp.utimes(remotePath, seconds, seconds, (error) => (error ? reject(error) : resolve()))
    })
  } catch { /* the destination still holds the right bytes */ }
}

async function uploadFile (engine, request) {
  const { alias, localPath, remotePath, roots, signal, onProgress } = request
  const timeouts = transferTimeoutsOf(request)
  // The ceiling is injectable for the same reason the clock is: a suite cannot
  // write a gigabyte to watch the running total refuse it, and an untested
  // boundary is the one that moves. Callers that say nothing get the constant.
  const maxBytes = Number.isFinite(request.maxBytes) ? request.maxBytes : DEFAULT_MAX_BYTES
  const info = await stat(localPath)
  if (!info.isFile()) throw new Error(`not a regular file: ${localPath}`)
  const total = info.size
  if (total > maxBytes) throw new Error(oversizeMessage('upload', total, maxBytes))
  const concurrency = normalizeTransferConcurrency(request.concurrency ?? engine.tuning?.transferConcurrency)
  const resumable = request.resume === true
  const withDigest = resumable && request.verify === true
  const identity = sourceIdentity({ size: info.size, mtimeMs: info.mtimeMs })
  // A resumable upload uses a DETERMINISTIC staging name so a retry finds what
  // the last attempt left; everything that conflicts with that (a source that
  // changed, a partial of unknown origin, a partial bigger than the source) is
  // refused by `planResume`, which is why the determinism is safe.
  const staging = resumable ? resumableStagingName(remotePath) : stagingNameOf(remotePath, 'up')
  const sidecar = resumable ? resumeSidecarName(remotePath) : undefined
  let offset = 0
  let sourceSha256
  const sidecarBody = (contiguousBytes) => JSON.stringify({
    ...resumeRecord({ identity, totalBytes: total, source: localPath, sha256: sourceSha256 }),
    // The serial path writes strictly in order, so the staged size is already
    // the contiguous prefix; only a parallel attempt needs the extra mark.
    ...(concurrency > 1 ? { contiguousBytes } : {}),
  })

  // Control lane: fence, metadata and the resume decision stay on the shared
  // browse/control session; only the byte stream uses the transfer session.
  await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, remotePath, timeouts)
    // Fence BEFORE any remote write: the destination must be reachable on this
    // deployment, and its real shape must stay inside that reach. Doing it here
    // rather than in the caller is what makes the two write paths agree — the
    // router runs the same pair of checks inside its own publication step.
    await deadline.step(() => fenceUploadTarget(sftp, alias, remotePath, roots))
    // A tree upload already created (and fenced) this parent once; the fence
    // above still runs per file, but re-walking every path segment with a stat
    // was the dominant round-trip cost of a many-file upload.
    if (request.dirEnsured !== true) await deadline.step(() => sftpMkdirp(sftp, remoteParentOf(remotePath), remotePath))
    // A destination-directory attacker can pre-create the deterministic name
    // as a link. Refuse it before any open follows it.
    await deadline.step(() => sftpAssertRegularOrAbsent(sftp, staging, remotePath))
    if (sidecar !== undefined) await deadline.step(() => sftpAssertRegularOrAbsent(sftp, sidecar, sidecar))
    if (!resumable) return
    const partial = await deadline.step(() => sftpStatOrNull(sftp, staging))
    const recordText = await deadline.step(() => sftpReadTextOrNull(sftp, sidecar))
    const record = parseResumeRecord(recordText)
    // Resume+verify pays one extra full read of the local source here: this
    // attempt's digest is both the resume decision's evidence and the value
    // recorded in the sidecar for the next attempt.
    sourceSha256 = withDigest ? await hashLocalFile(localPath, signal) : undefined
    const actualPartial = partial?.size ?? 0
    const recordedContiguous = contiguousBytesOf(recordText)
    // A parallel attempt can leave a hole with bytes beyond it; never let the
    // staged size alone claim that tail as a prefix.
    const safePartial = recordedContiguous === undefined ? actualPartial : Math.min(actualPartial, recordedContiguous)
    const plan = planResume({
      partialBytes: safePartial,
      recordedIdentity: record?.identity,
      currentIdentity: identity,
      totalBytes: total,
      recordedSha256: record?.sha256,
      currentSha256: sourceSha256,
    })
    if (plan.resume !== true) {
      // The old partial belongs to a source this attempt is not sending, so
      // it is not a prefix of anything: drop it rather than leave an
      // unappendable file beside the destination forever.
      if (actualPartial > 0) {
        try { await deadline.step(() => sftpUnlink(sftp, staging)) } catch { /* already gone */ }
      }
    }
    offset = plan.resume === true ? plan.offset : 0
    engine.diagnostics?.record('forward', `resume ${plan.resume ? 'accepted' : 'declined'}: ${plan.reason}`, { alias })
    await deadline.step(() => sftpWriteText(sftp, sidecar, sidecarBody(offset)))
  }, { kind: 'write' })

  // Transfer lane: the byte stream runs on the dedicated SFTP session.
  await engine.withSftp(alias, async (sftp) => {
    // Every awaited SFTP step below runs under this transfer's two deadlines
    // (see deadline.js): a dead link parks an SFTP promise forever. The
    // cleanup paths use the bounded twin, so they cannot hang either.
    const deadline = transferDeadline(alias, remotePath, timeouts)
    let handle
    let written = offset
    try {
      if (total === 0) {
        // An empty source: create the staging file and publish it, so the
        // destination is replaced by an empty file rather than left alone.
        handle = await deadline.step(() => sftpOpenHandle(sftp, staging, offset > 0 ? 'r+' : 'w', remotePath, DEFAULT_REMOTE_FILE_MODE))
      } else if (offset > 0) {
        // `r+` keeps the existing bytes: opening `w` here would truncate the
        // partial this whole path exists to preserve.
        handle = await deadline.step(() => sftpOpenHandle(sftp, staging, 'r+', remotePath, DEFAULT_REMOTE_FILE_MODE))
      } else {
        // 'wx' for the random (non-resumable) name: fail rather than overwrite
        // a staging file another transfer is writing. The deterministic name is
        // opened 'w' when restarting, because discarding the old partial is the
        // decision `planResume` already made.
        handle = await deadline.step(() => sftpOpenHandle(sftp, staging, resumable ? 'w' : 'wx', remotePath, DEFAULT_REMOTE_FILE_MODE))
      }
      if (offset < total) {
        if (concurrency > 1) {
          const local = await open(localPath, 'r')
          try {
            await runConcurrentChunks({
              start: offset,
              total,
              concurrency,
              signal,
              runChunk: async (position, length) => {
                // `total` was the size when the transfer began. A source that
                // grew since then must not sail past the same ceiling.
                if (position + length > maxBytes) throw new Error(oversizeMessage('upload', position + length, maxBytes))
                const buffer = Buffer.allocUnsafe(length)
                const { bytesRead } = await local.read(buffer, 0, length, position)
                if (bytesRead !== length) {
                  throw new Error(`the local source changed during the upload: expected ${length} bytes at offset ${position}, got ${bytesRead}`)
                }
                // The offset matters: without it the tail overwrites the
                // prefix the partial file already holds.
                await deadline.step(() => sftpWriteHandle(sftp, handle, buffer, remotePath, position))
                return length
              },
              onContiguous: (bytes) => {
                written = bytes
                deadline.copied = bytes
                onProgress?.({ bytes, totalBytes: total })
              },
              onGap: async (bytes) => {
                if (sidecar === undefined) return
                try {
                  // A bounded write: recording the safe prefix must never hold
                  // the transfer's cleanup hostage to a dead link.
                  await deadline.bounded(() => sftpWriteText(sftp, sidecar, sidecarBody(bytes)))
                } catch (error) {
                  engine.diagnostics?.record('degraded', `could not record the contiguous upload prefix for resume: ${error instanceof Error ? error.message : String(error)}`, { alias })
                }
              },
            })
          } finally {
            try { await local.close() } catch { /* read handle already closed */ }
          }
        } else {
          for await (const chunk of createReadStream(localPath, { start: offset, highWaterMark: CHUNK_BYTES })) {
            signal?.throwIfAborted?.()
            // `total` was the size when the transfer began. A source that grew
            // since then must not sail past the same ceiling a stable source is
            // held to.
            if (written + chunk.length > maxBytes) throw new Error(oversizeMessage('upload', written + chunk.length, maxBytes))
            // The offset matters: without it the tail overwrites the prefix the
            // partial file already holds, producing a right-length wrong-content
            // file that only a checksum can catch.
            await deadline.step(() => sftpWriteHandle(sftp, handle, chunk, remotePath, written))
            written += chunk.length
            deadline.copied = written
            onProgress?.({ bytes: written, totalBytes: total })
          }
        }
      }
      await deadline.step(() => sftpCloseHandle(sftp, handle))
      handle = undefined
    } catch (error) {
      if (handle !== undefined) { try { await deadline.bounded(() => sftpCloseHandle(sftp, handle)) } catch { /* already gone */ } }
      // A RESUMABLE upload keeps its partial on failure: that is the whole
      // point of the feature. A random-named one removes it, because nothing
      // can ever resume into a name it will never pick again.
      if (!resumable) {
        try { await deadline.bounded(() => sftpUnlink(sftp, staging)) } catch { /* staging never created */ }
      } else if (concurrency > 1) {
        // A parallel attempt may have landed chunks after a hole; keep the
        // staged file at the contiguous prefix so a resume cannot skip it.
        try { await deadline.bounded(() => shrinkStagedUpload(sftp, localPath, staging, written)) } catch { /* the resume mark keeps the prefix safe */ }
        try { await deadline.bounded(() => sftpWriteText(sftp, sidecar, sidecarBody(written))) } catch { /* a stale sidecar can only resume earlier */ }
      }
      throw error
    }
  }, { kind: 'write', lane: 'transfer' })

  // Control lane again: publication metadata and cleanup.
  await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, remotePath, timeouts)
    try {
      // Publish last: until the rename the destination keeps its old content.
      await deadline.step(() => sftpPublishRename(sftp, staging, remotePath, remotePath))
      await deadline.step(() => setRemoteMtime(sftp, remotePath, info.mtimeMs))
      if (sidecar !== undefined) {
        // The sidecar outlives the staging file by a moment; a stale one would
        // describe a partial that no longer exists, which `planResume` treats
        // as "nothing staged" anyway, but leaving it would be litter.
        try { await deadline.step(() => sftpUnlink(sftp, sidecar)) } catch { /* already gone */ }
      }
    } catch (error) {
      if (!resumable) {
        try { await deadline.bounded(() => sftpUnlink(sftp, staging)) } catch { /* staging never created */ }
      }
      throw error
    }
  }, { kind: 'write' })
  return { bytes: total }
}

/**
 * Run one file's chunks with at most `concurrency` requests in flight.
 *
 * Chunks are issued at consecutive offsets derived from `start`, so no two
 * requests overlap. `onContiguous` sees only the unbroken prefix of completed
 * chunks: an out-of-order completion never advances the reported byte count.
 * The first failure stops new dispatches, waits for in-flight requests to
 * settle, and is rethrown; an abort behaves the same way before throwing its
 * reason. A short or empty chunk marks EOF so no further offsets are issued.
 *
 * @returns {Promise<number>} the contiguous byte offset reached.
 */
async function runConcurrentChunks (options) {
  const { start, total, concurrency, signal, runChunk, onContiguous, onGap } = options
  let nextOffset = start
  let prefix = start
  let recordedPrefix = start
  const completed = new Map()
  const inFlight = new Set()
  let failure
  let stopped = false
  let eof = false
  let gapChain = Promise.resolve()

  const dispatch = () => {
    while (!stopped && !eof && signal?.aborted !== true && inFlight.size < concurrency && nextOffset < total) {
      const offset = nextOffset
      const length = Math.min(CHUNK_BYTES, total - offset)
      nextOffset += length
      const task = (async () => {
        const bytes = await runChunk(offset, length)
        if (bytes < length) eof = true
        completed.set(offset, bytes)
        let advanced = false
        while (completed.has(prefix)) {
          const size = completed.get(prefix)
          completed.delete(prefix)
          if (size <= 0) break
          prefix += size
          advanced = true
        }
        if (advanced) await onContiguous?.(prefix)
        // Only an open hole needs a durable mark: without one the staged size
        // alone could describe bytes that sit past the hole as a prefix.
        if (completed.size > 0 && prefix !== recordedPrefix) {
          recordedPrefix = prefix
          const mark = prefix
          gapChain = gapChain.then(() => onGap?.(mark)).catch(() => {})
        }
      })()
      const tracked = task.catch((error) => {
        if (failure === undefined) failure = error
        stopped = true
      }).finally(() => { inFlight.delete(tracked) })
      inFlight.add(tracked)
    }
  }

  while (true) {
    if (signal?.aborted === true) stopped = true
    dispatch()
    if (inFlight.size === 0) break
    await Promise.race(inFlight)
  }
  // Await gap marks so a late sidecar write cannot land after publication.
  try { await gapChain } catch { /* onGap reports its own failures */ }
  if (failure !== undefined) throw failure
  if (signal?.aborted === true) signal.throwIfAborted?.()
  return prefix
}

/**
 * Rewrite a parallel upload's staging file down to its contiguous prefix.
 *
 * Out-of-order chunks can leave bytes beyond a failed hole. The sidecar's
 * contiguous mark already prevents that tail from being trusted, but trimming
 * the file keeps the ordinary "staged size is the prefix" rule true for the
 * next attempt. Runs under the caller's bounded cleanup, so a dead link cannot
 * hold the failure open.
 */
async function shrinkStagedUpload (sftp, localPath, staging, prefix) {
  const staged = await sftpStatOrNull(sftp, staging)
  if (staged === null) return
  const size = typeof staged.size === 'number' ? staged.size : 0
  if (size <= prefix) return
  if (prefix <= 0) {
    await sftpUnlink(sftp, staging)
    return
  }
  // Re-open with 'w' truncates; the prefix is then copied from the same local
  // source so the staging file holds no hole.
  const handle = await sftpOpenHandle(sftp, staging, 'w', staging, DEFAULT_REMOTE_FILE_MODE)
  try {
    let position = 0
    for await (const chunk of createReadStream(localPath, { start: 0, end: prefix - 1, highWaterMark: CHUNK_BYTES })) {
      await sftpWriteHandle(sftp, handle, chunk, staging, position)
      position += chunk.length
    }
  } finally {
    await sftpCloseHandle(sftp, handle)
  }
}

/**
 * Read a small remote text file, or null.
 *
 */
async function sftpReadTextOrNull (sftp, remotePath) {
  const info = await sftpAssertRegularOrAbsent(sftp, remotePath, remotePath)
  if (info === null) return null
  const handle = await sftpOpenHandle(sftp, remotePath, 'r', remotePath)
  try {
    const chunks = []
    let position = 0
    for (;;) {
      const chunk = await sftpReadHandle(sftp, handle, position, 64 * 1024, remotePath)
      if (chunk.length === 0) break
      chunks.push(chunk)
      position += chunk.length
      // A sidecar is a few hundred bytes; anything past this is not one.
      if (position > 1024 * 1024) break
    }
    return Buffer.concat(chunks).toString('utf8')
  } finally {
    await sftpCloseHandle(sftp, handle)
  }
}

/**
 * Write a small remote text file, replacing it.
 *
 * @returns {Promise<void>} resolves when written.
 */
async function sftpWriteText (sftp, remotePath, body) {
  await sftpAssertRegularOrAbsent(sftp, remotePath, remotePath)
  const handle = await sftpOpenHandle(sftp, remotePath, 'w', remotePath)
  try {
    await sftpWriteHandle(sftp, handle, Buffer.from(body, 'utf8'), remotePath)
  } finally {
    await sftpCloseHandle(sftp, handle)
  }
}

/**
 * The remote source's SHA-256 when the host can hash it.
 *
 * A missing hasher or a failed hash is `undefined`, not an error: the copy can
 * still proceed on its identity record and verification reports the missing
 * tool separately.
 *
 * @returns {Promise<string|undefined>} the lowercase hex digest, or undefined.
 */
async function remoteSourceDigest (engine, alias, remotePath, signal) {
  const hasher = await findRemoteHasher(engine, alias, signal)
  if (hasher === undefined) return undefined
  return await hashRemoteFile(engine, alias, remotePath, hasher, signal)
}

/**
 * Remote → local, staged then renamed.
 *
 * Reads to EOF rather than trusting the stat-time size, so a file that grows
 * while it is being pulled is copied in full instead of truncated.
 *
 * @returns {Promise<{bytes: number}>} bytes copied.
 */
async function downloadFile (engine, request) {
  const { alias, localPath, remotePath, signal, onProgress } = request
  const timeouts = transferTimeoutsOf(request)
  // Same injectable ceiling as the upload half (see `uploadFile`).
  const maxBytes = Number.isFinite(request.maxBytes) ? request.maxBytes : DEFAULT_MAX_BYTES
  const concurrency = normalizeTransferConcurrency(request.concurrency ?? engine.tuning?.transferConcurrency)
  const resumable = request.resume === true
  const withDigest = resumable && request.verify === true
  // Resume+verify pays one extra full read of the remote source per attempt,
  // before staging, so the sidecar records the digest this attempt's bytes
  // came from. The hasher probe and hash run outside the SFTP callback so no
  // SFTP channel is held while an exec channel hashes the source.
  const sourceSha256 = withDigest ? await remoteSourceDigest(engine, alias, remotePath, signal) : undefined
  // A resumable download uses a DETERMINISTIC local staging name and a sidecar
  // beside it. The sidecar records the REMOTE source identity, not a local one:
  // the bytes that may be appended are a prefix of the remote file, and a
  // remote file that changed (size or mtime) makes the local tail meaningless.
  const staging = resumable ? resumableStagingName(localPath) : stagingNameOf(localPath, 'down')
  const sidecar = resumable ? resumeSidecarName(localPath) : undefined
  await assertLocalRegularOrAbsent(staging)
  if (sidecar !== undefined) await assertLocalRegularOrAbsent(sidecar)
  // A parallel download can leave bytes beyond a hole in the local staging
  // file; the sidecar records the contiguous mark so a later attempt never
  // trusts that tail as a prefix. The serial path writes in order, so its
  // staged size is already the prefix and the field stays absent.
  const sidecarBody = (identity, totalBytes, contiguousBytes) => JSON.stringify({
    ...resumeRecord({ identity, totalBytes, source: remotePath, sha256: sourceSha256 }),
    ...(concurrency > 1 ? { contiguousBytes } : {}),
  })
  let copied = 0
  // Control lane: remote metadata and the local resume decision.
  const setup = await engine.withSftp(alias, async (sftp) => {
    // Same two deadlines as the upload half: every awaited SFTP step (and the
    // local backpressure wait, which a broken stream never settles) is raced
    // against them, and the cleanup close is bounded.
    const deadline = transferDeadline(alias, remotePath, timeouts)
    const info = await deadline.step(() => sftpStatOrNull(sftp, remotePath))
    if (info === null) throw new Error(`remote file does not exist: ${remotePath}`)
    const total = typeof info.size === 'number' ? info.size : 0
    if (total > maxBytes) throw new Error(oversizeMessage('download', total, maxBytes))
    // The remote source's clock, kept for the local copy: the incremental
    // download compares `size:mtime` on this machine, so a local file stamped
    // with the download time can never match its source.
    const sourceMtimeMs = typeof info.mtimeMs === 'number' ? info.mtimeMs : (Number(info.mtime) || 0) * 1000
    await mkdir(path.dirname(localPath), { recursive: true })
    let offset = 0
    if (resumable) {
      const identity = sourceIdentity({ size: total, mtimeMs: sourceMtimeMs })
      let partialBytes = 0
      try { partialBytes = (await stat(staging)).size } catch { /* nothing staged */ }
      let recordText = null
      try { recordText = await readFile(sidecar, 'utf8') } catch { /* no sidecar */ }
      const record = parseResumeRecord(recordText)
      const recordedContiguous = contiguousBytesOf(recordText)
      const safePartial = recordedContiguous === undefined ? partialBytes : Math.min(partialBytes, recordedContiguous)
      const plan = planResume({
        partialBytes: safePartial,
        recordedIdentity: record?.identity,
        currentIdentity: identity,
        totalBytes: total,
        recordedSha256: record?.sha256,
        currentSha256: sourceSha256,
      })
      if (plan.resume !== true && partialBytes > 0) {
        // A partial from a different source is not a prefix of this one.
        try { await unlink(staging) } catch { /* already gone */ }
      }
      offset = plan.resume === true ? plan.offset : 0
      engine.diagnostics?.record('reverse', `resume ${plan.resume ? 'accepted' : 'declined'}: ${plan.reason}`, { alias })
      // Rewriting the record is what makes the next attempt describe THIS
      // source; a stale sidecar would keep vouching for the bytes just dropped.
      await writeFile(sidecar, sidecarBody(identity, total, offset))
    }
    return { total, sourceMtimeMs, offset }
  }, { kind: 'write' })
  const { total, sourceMtimeMs, offset } = setup
  copied = offset
  if (offset > 0) onProgress?.({ bytes: copied, totalBytes: total })

  // Transfer lane: only the remote byte reads use the dedicated session.
  await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, remotePath, timeouts)
    if (concurrency > 1) {
      let localHandle
      let handle
      try {
        localHandle = await open(staging, offset > 0 ? 'r+' : 'wx')
        handle = await deadline.step(() => sftpOpenHandle(sftp, remotePath, 'r', remotePath))
        copied = await runConcurrentChunks({
          start: offset,
          total,
          concurrency,
          signal,
          runChunk: async (position, length) => {
            const chunk = await deadline.step(() => sftpReadHandle(sftp, handle, position, length, remotePath))
            if (chunk.length === 0) return 0
            // The remote stat is only the opening claim; enforce the ceiling
            // on bytes actually read.
            if (position + chunk.length > maxBytes) throw new Error(oversizeMessage('download', position + chunk.length, maxBytes))
            await localHandle.write(chunk, 0, chunk.length, position)
            return chunk.length
          },
          onContiguous: (bytes) => {
            copied = bytes
            deadline.copied = bytes
            onProgress?.({ bytes, totalBytes: total })
          },
        })
        // A file that grew after the stat: the serial path reads to EOF, so
        // the tail past the stat size is copied too.
        for (;;) {
          signal?.throwIfAborted?.()
          const chunk = await deadline.step(() => sftpReadHandle(sftp, handle, copied, CHUNK_BYTES, remotePath))
          if (chunk.length === 0) break
          if (copied + chunk.length > maxBytes) throw new Error(oversizeMessage('download', copied + chunk.length, maxBytes))
          await localHandle.write(chunk, 0, chunk.length, copied)
          copied += chunk.length
          deadline.copied = copied
          onProgress?.({ bytes: copied, totalBytes: total })
        }
        // Drop any out-of-order tail written past the contiguous prefix.
        await localHandle.truncate(copied)
        await localHandle.close()
        localHandle = undefined
        await deadline.step(() => sftpCloseHandle(sftp, handle))
        handle = undefined
      } catch (error) {
        if (handle !== undefined) { try { await deadline.bounded(() => sftpCloseHandle(sftp, handle)) } catch { /* already gone */ } }
        let dropStaging = !resumable
        if (localHandle !== undefined) {
          // A resumable parallel download keeps only the contiguous prefix;
          // if the local file cannot be trimmed, drop it rather than let a
          // hole look like a prefix on the next attempt.
          let truncated = false
          if (resumable) {
            try { await localHandle.truncate(copied); truncated = true } catch { dropStaging = true }
          }
          try { await localHandle.close() } catch { /* already closed */ }
          if (resumable && truncated && sidecar !== undefined) {
            try {
              await writeFile(sidecar, sidecarBody(sourceIdentity({ size: total, mtimeMs: sourceMtimeMs }), total, copied))
            } catch { /* a stale mark can only resume earlier */ }
          }
        }
        if (dropStaging) { try { await unlink(staging) } catch { /* staging never created */ } }
        throw error
      }
      return
    }
    // 'wx' for a fresh start so two downloads to the same path cannot share a
    // staging file; 'r+' at the recorded offset when continuing, because 'w'
    // would truncate exactly the prefix this path exists to keep.
    const out = createWriteStream(staging, offset > 0 ? { flags: 'r+', start: offset } : { flags: 'wx' })
    // Attached at CREATION: an error that lands while no one is waiting is
    // otherwise emitted into the void, and `end()` only reports that the stream
    // was destroyed, not why.
    const writeFailure = trackWriteFailure(out)
    let handle
    try {
      handle = await deadline.step(() => sftpOpenHandle(sftp, remotePath, 'r', remotePath))
      for (;;) {
        signal?.throwIfAborted?.()
        if (writeFailure.error !== null) throw writeFailure.error
        const chunk = await deadline.step(() => sftpReadHandle(sftp, handle, copied, CHUNK_BYTES, remotePath))
        if (chunk.length === 0) break
        // The remote stat is only the opening claim. Enforce the ceiling on
        // the bytes actually read, closing the grow-after-stat gap on this
        // side just as the upload loop does.
        if (copied + chunk.length > maxBytes) throw new Error(oversizeMessage('download', copied + chunk.length, maxBytes))
        copied += chunk.length
        deadline.copied = copied
        if (!out.write(chunk)) {
          // Race the drain against the stream failing: `once('drain')` alone
          // hangs forever when the write stream errors (a full disk, a removed
          // directory), because a broken stream never drains. The recorded
          // failure covers an error that arrived before these listeners did.
          await deadline.step(() => new Promise((resolve, reject) => {
            const done = () => { out.off('drain', done); out.off('error', fail); resolve() }
            const fail = (error) => { out.off('drain', done); out.off('error', fail); reject(error) }
            out.once('drain', done)
            out.once('error', fail)
            if (writeFailure.error !== null) fail(writeFailure.error)
          }))
        }
        onProgress?.({ bytes: copied, totalBytes: total })
      }
      await deadline.step(() => sftpCloseHandle(sftp, handle))
      handle = undefined
      await deadline.step(() => endWriteStream(out, writeFailure))
    } catch (error) {
      if (handle !== undefined) { try { await deadline.bounded(() => sftpCloseHandle(sftp, handle)) } catch { /* already gone */ } }
      out.destroy()
      // A resumable download keeps its partial AND its sidecar: the pause or the
      // connection break is precisely what the next attempt is meant to resume
      // from. A random-named staging can never be found again, so it goes.
      if (!resumable) {
        // WAIT for the stream to settle first. `createWriteStream` opens its
        // file asynchronously, so a failure on the very first chunk — exactly
        // what the byte ceiling produces — reaches this line before the fd
        // exists: the unlink below then sees ENOENT, and the file appears a
        // tick later, orphaned. Destroying is not enough; the stream has to
        // reach `close` before the removal is meaningful.
        await settleWriteStream(out)
        try { await unlink(staging) } catch { /* staging never created */ }
      }
      throw error
    }
  }, { kind: 'write', lane: 'transfer' })

  await rename(staging, localPath)
  // Same reasoning as `setRemoteMtime`, on this side: the incremental
  // download's identity is the REMOTE file's `size:mtime`, so the local copy
  // must carry that mtime or it will be fetched again on every pass.
  if (Number.isFinite(sourceMtimeMs) && sourceMtimeMs > 0) {
    try { await utimes(localPath, sourceMtimeMs / 1000, sourceMtimeMs / 1000) } catch { /* best effort */ }
  }
  if (sidecar !== undefined) {
    try { await unlink(sidecar) } catch { /* already gone */ }
  }
  return { bytes: copied }
}

/**
 * Copy a local directory tree up, preserving its shape.
 *
 * @param {Function} [options.onProgress] - called per file with `{files, bytes, path}`.
 */
export async function uploadTree (engine, options) {
  const { alias, localPath, remotePath, roots, signal, onProgress } = options
  // Budgeted PER FILE, not for the whole walk: a tree is many files, and one
  // slow file must not consume the ceiling of the ones after it.
  const timeouts = transferTimeoutsOf(options)
  // The conflict policy was ACCEPTED and then never used here, so a tree upload
  // overwrote existing remote files regardless of `onConflict: 'refuse'` —
  // measured: the destination came back holding the new bytes and the transfer
  // reported success. The mirror function (`downloadTree`) had always decided
  // per file, so the two halves of one feature disagreed about the one thing a
  // caller cannot repair after the fact.
  const policy = normalizeConflictPolicy(options.onConflict)
  // The exclusion rules are compiled ONCE per transfer and consulted by the
  // same relative-path shape in both directions (see `transfer-rules.js` for why
  // the matching is not written twice).
  const filter = treeFilter(options.exclude)
  let files = 0
  let bytes = 0
  let skipped = 0
  let excluded = 0

  /**
   * A `refuse` tree upload must decide BEFORE it writes anything.
   *
   * `refuse` is documented as "fail before writing anything" — that promise is
   * what a script relies on when it says "do not touch this directory". A
   * per-file decision cannot keep it for a TREE: the walk publishes each file as
   * it goes, so a collision in the last directory leaves every earlier file
   * already renamed into place, and the transfer then reports failure. Measured:
   * `taken.txt` kept its old bytes, but `fresh.txt` and `nested/deep.txt` had
   * already landed.
   *
   * So `refuse` gets a pre-pass that only LOOKS. It costs one `stat` per file —
   * the same probe the per-file decision would have made anyway — and it is
   * skipped entirely for the other policies, which are defined to make progress
   * per file.
   *
   * @returns {Promise<void>} resolves when nothing collides.
   * @throws {Error} naming the first collision, when one exists.
   */
  const assertNoCollisions = async () => {
    if (policy !== 'refuse') return
    const scan = async (from, to) => {
      signal?.throwIfAborted?.()
      const entries = await readdir(from, { withFileTypes: true })
      entries.sort((left, right) => left.name.localeCompare(right.name))
      for (const entry of entries) {
        signal?.throwIfAborted?.()
        const source = path.join(from, entry.name)
        const target = `${to.replace(/\/+$/u, '')}/${entry.name}`
        // An EXCLUDED path is never written, so it can never collide. Without
        // this, `refuse` would report a collision for a file the same transfer
        // was about to skip — the pre-pass and the walk must agree about which
        // files are in scope, or the promise "fail before writing anything"
        // turns into "fail over something I would not have written".
        if (filter.excluded(relativeForRule(localPath, source), entry.isDirectory())) continue
        if (entry.isDirectory()) {
          await scan(source, target)
          continue
        }
        if (!entry.isFile()) continue
        if (await remoteExists(engine, alias, target, timeouts)) {
          throw new Error(`the destination already exists and the conflict policy is "refuse": ${target}`)
        }
      }
    }
    await scan(localPath, remotePath)
  }

  // Every directory is fenced and created ONCE per tree, not once per file.
  // `uploadFile` still runs the per-file fence (a link at the leaf can appear
  // between the two calls); it only skips the mkdirp this set proves is done.
  const ensuredDirs = new Set()
  const ensureDir = async (remoteDir) => {
    const normalized = normalizeRemotePath(remoteDir)
    if (ensuredDirs.has(normalized)) return
    await engine.withSftp(alias, async (sftp) => {
      const deadline = transferDeadline(alias, normalized, timeouts)
      // The directory itself is fenced before it is created: a tree whose root
      // lies outside every served workspace must not leave even an empty
      // directory behind, and a single-file tree would otherwise only be caught
      // once its first file is written.
      await deadline.step(() => fenceUploadTarget(sftp, alias, normalized, roots, 'upload'))
      await deadline.step(() => sftpMkdirp(sftp, normalized, normalized))
    }, { kind: 'write' })
    ensuredDirs.add(normalized)
  }

  const walk = async (from, to) => {
    signal?.throwIfAborted?.()
    await ensureDir(to)
    const entries = await readdir(from, { withFileTypes: true })
    // Stable order keeps a repeated upload from reshuffling its own progress.
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      signal?.throwIfAborted?.()
      const source = path.join(from, entry.name)
      const target = `${to.replace(/\/+$/u, '')}/${entry.name}`
      // Excluded BEFORE the directory is created or the file is decided: a
      // directory that is filtered out must leave nothing behind on the host,
      // which is the whole difference between "excluded" and "uploaded empty".
      if (filter.excluded(relativeForRule(localPath, source), entry.isDirectory())) {
        excluded += 1
        continue
      }
      if (entry.isDirectory()) {
        await walk(source, target)
      } else if (entry.isFile()) {
        // Same shape as `downloadTree`: the decision is taken per FILE, against
        // the remote destination, before any byte of that file moves.
        const decision = await decideConflict({
          policy,
          exists: await remoteExists(engine, alias, target, timeouts),
          destination: target,
          existsAt: async candidate => await remoteExists(engine, alias, candidate, timeouts),
        })
        if (decision.action === 'refuse') throw new Error(decision.note ?? `the destination already exists: ${target}`)
        if (decision.action === 'skip') {
          skipped += 1
          continue
        }
        const result = await uploadFile(engine, {
          alias,
          localPath: source,
          remotePath: decision.path ?? target,
          roots,
          signal,
          ...timeouts,
          dirEnsured: ensuredDirs.has(normalizeRemotePath(remoteParentOf(decision.path ?? target))),
        })
        files += 1
        bytes += result.bytes
        onProgress?.({ files, bytes, path: entry.name })
      }
    }
  }
  await assertNoCollisions()
  await walk(localPath, remotePath)
  return { files, bytes, skipped, excluded }
}

/**
 * Copy a REMOTE directory tree down, preserving its shape.
 *
 * The mirror of {@link uploadTree}, and it exists for the same reason: "pull the
 * build output" and "grab the logs directory" are as common as pushing a file,
 * and doing it one file at a time means the caller has to enumerate the tree
 * first — which is exactly the work a transfer tool should do.
 *
 * ## What it deliberately does NOT do
 *
 *  - It does not follow symlinks. A remote tree may contain a link to `/` or to
 *    another tree, and following one turns "download this directory" into an
 *    unbounded walk with a destination nobody pictured. Links are SKIPPED and
 *    counted, so the result says they were there.
 *  - It does not delete local files that the remote tree lacks. This is a copy,
 *    not a sync; a `--delete`-shaped operation against a local directory is how
 *    a download removes work the user did locally.
 *
 * ## Conflict handling
 *
 * Delegated to the same policy the single-file path uses, applied per FILE.
 * A per-directory decision would be wrong: the interesting case is a tree where
 * most files are new and one collides.
 *
 * @param {Function} [options.onProgress] - called per file with `{files, bytes, path}`.
 */
export async function downloadTree (engine, options) {
  const { alias, remotePath, localPath, signal, onProgress } = options
  signal?.throwIfAborted?.()
  const timeouts = transferTimeoutsOf(options)
  const policy = normalizeConflictPolicy(options.onConflict)
  const filter = treeFilter(options.exclude)
  let files = 0
  let bytes = 0
  let skipped = 0
  let excluded = 0
  /** @type {string[]} */
  const links = []

  /** One directory listing, via SFTP. */
  const listRemote = async (dir) => await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, dir, timeouts)
    const entries = await deadline.step(() => sftpReaddirIrregular(sftp, dir, dir))
    return entries
  }, { kind: 'read' })

  const walk = async (from, to) => {
    signal?.throwIfAborted?.()
    await mkdir(to, { recursive: true })
    const entries = await listRemote(from)
    // Stable order keeps a repeated download from reshuffling its own progress,
    // and makes a partial failure reproducible.
    entries.sort((left, right) => left.filename.localeCompare(right.filename))
    for (const entry of entries) {
      signal?.throwIfAborted?.()
      const source = `${from.replace(/\/+$/u, '')}/${entry.filename}`
      const target = path.join(to, entry.filename)
      const attrs = entry.attrs ?? {}
      // A symlink is REPORTED, never followed. `isSymbolicLink` is only present
      // when the server's attrs say so; anything unknown is treated as a file
      // and will fail loudly on read rather than silently fanning out.
      if (typeof attrs.isSymbolicLink === 'function' && attrs.isSymbolicLink() === true) {
        links.push(source)
        continue
      }
      const isDirectory = typeof attrs.isDirectory === 'function' && attrs.isDirectory() === true
      // Excluded BEFORE the local directory is created: a filtered-out
      // directory must not appear on this machine as an empty folder.
      if (filter.excluded(relativeForRule(remotePath, source), isDirectory)) {
        excluded += 1
        continue
      }
      if (isDirectory) {
        await walk(source, target)
        continue
      }
      const decision = await decideConflict({
        policy,
        exists: existsSync(target),
        destination: target,
        existsAt: async candidate => existsSync(candidate),
      })
      if (decision.action === 'refuse') throw new Error(decision.note ?? `the destination already exists: ${target}`)
      if (decision.action === 'skip') {
        skipped += 1
        continue
      }
      const written = await downloadFile(engine, {
        alias,
        localPath: decision.path ?? target,
        remotePath: source,
        signal,
        ...timeouts,
      })
      files += 1
      bytes += written.bytes
      onProgress?.({ files, bytes, path: entry.filename })
    }
  }
  await walk(remotePath, localPath)
  return { files, bytes, skipped, excluded, links }
}

/**
 * Stream a REMOTE directory tree as ONE archive.
 *
 * Why this exists beside {@link downloadTree}: a browser cannot be handed a
 * local directory. The panel's folder row therefore had no working download at
 * all — the menu item was disabled with "downloading a whole directory is not
 * supported yet" — while the agent's tool already could, so the capability was
 * true of the model and false of the person clicking. An archive is one file,
 * which is the shape the browser's download flow understands.
 *
 * The bytes are produced as they are read: nothing is staged on disk, so a
 * multi-gigabyte tree costs bounded memory here too.
 *
 * ## Why ZIP is the default and tar is the fallback
 *
 * The first version answered every directory download with a `.tar`, which is
 * a correct archive and the wrong deliverable: Windows cannot open it without
 * extra software, and a user who asked for a folder got a file their machine
 * refused. ZIP is opened natively by every desktop OS, so it is what the
 * route produces unless something says otherwise.
 *
 * `format: 'tar'` remains reachable for the reason it always existed: a tar
 * stream is trivially inspectable, it is what the agent-side tooling already
 * understands, and it is the honest fallback if deflate ever has to go away.
 * The choice is made by the CALLER (the route reads it from the request), not
 * by a probe of the remote host: the archive is built here, on this machine,
 * so this machine's capabilities are the ones that matter — and they do not
 * vary per host.
 *
 * ## What the archive contains, and what it does not
 *
 *  - Entry paths are relative to the directory being downloaded, so exploding
 *    the archive produces `myproject/src/index.ts` rather than an absolute path.
 *  - Symlinks are SKIPPED and named in the result, exactly as `downloadTree`
 *    does: an entry pointing at `/` is how "download this folder" becomes an
 *    archive that overwrites someone's machine.
 *  - Conflict rules do not apply — an archive cannot collide with anything at
 *    the moment it is written. `exclude` does apply, and is the same list.
 *
 * @param {'zip'|'tar'} [options.format] - archive format (default 'zip').
 * @returns {Promise<{stream: AsyncGenerator<Buffer>, format: 'zip'|'tar'}>} the archive bytes.
 */
export async function downloadTreeAsArchive (engine, options) {
  const { alias, remotePath, signal, onProgress } = options
  const timeouts = transferTimeoutsOf(options)
  const format = options.format === 'tar' ? 'tar' : 'zip'
  signal?.throwIfAborted?.()
  const filter = treeFilter(options.exclude)
  const links = []
  let excluded = 0
  let files = 0
  let bytes = 0

  const listRemote = async (dir) => await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, dir, timeouts)
    return await deadline.step(() => sftpReaddirIrregular(sftp, dir, dir))
  }, { kind: 'read' })

  /**
   * Walk the tree, yielding one archive entry at a time.
   *
   * The generator is what makes this streaming: a caller's first byte leaves
   * after the ROOT listing, not after the whole tree has been enumerated.
   */
  const walk = async function * (from, prefix) {
    signal?.throwIfAborted?.()
    const entries = await listRemote(from)
    entries.sort((left, right) => left.filename.localeCompare(right.filename))
    for (const entry of entries) {
      signal?.throwIfAborted?.()
      const source = `${from.replace(/\/+$/u, '')}/${entry.filename}`
      const relative = prefix === '' ? entry.filename : `${prefix}/${entry.filename}`
      const attrs = entry.attrs ?? {}
      if (typeof attrs.isSymbolicLink === 'function' && attrs.isSymbolicLink() === true) {
        links.push(source)
        continue
      }
      const isDirectory = typeof attrs.isDirectory === 'function' && attrs.isDirectory() === true
      if (filter.excluded(relativeForRule(remotePath, source), isDirectory)) {
        excluded += 1
        continue
      }
      if (isDirectory) {
        yield { path: relative, type: '5', mtime: mtimeSecondsOf(attrs) }
        yield * walk(source, relative)
        continue
      }
      // Size and content come from the SAME stat, so a file that grows between
      // the two would otherwise declare one length and deliver another — the
      // archive would be corrupt rather than merely stale.
      const size = typeof attrs.size === 'number' ? attrs.size : 0
      files += 1
      bytes += size
      yield {
        path: relative,
        size,
        type: '0',
        mtime: mtimeSecondsOf(attrs),
        chunks: readRemoteChunks(engine, alias, source, signal, () => onProgress?.({ files, bytes, path: relative }), timeouts),
      }
    }
  }

  // The stream is BYTES, not entries: the writer is what turns the walk into an
  // archive, and returning entries here would leave every caller to remember
  // that step. Measured — the route wrote them straight into the response and
  // the browser received `[object Object]` in 512-byte chunks.
  //
  // The counts (`files`, `bytes`, `links`, `excluded`) are not returned at all:
  // they reach their final values only after the last entry is consumed, so a
  // snapshot taken at open time would report zero for a tree that was just
  // archived. What the user must not lose is the SKIPPED note (below), which
  // travels inside the archive where it cannot be missed.
  return { stream: format === 'tar' ? tarStream(archiveEntries()) : zipStream(archiveEntries()), format }

  /**
   * The archive: the walk's entries, then a note when anything was left out.
   *
   * The note is an entry INSIDE the archive rather than a response header,
   * because a response header has to be decided before the first byte and the
   * links are only known after the last one. Dropping them silently is the
   * failure this repository keeps finding: an archive that looks complete and
   * is not. Written last, so it is the final thing a person sees when the
   * extraction lists its contents.
   */
  async function * archiveEntries () {
    yield * walk(remotePath, '')
    if (links.length === 0 && excluded === 0) return
    const lines = [
      'This archive was produced by dsh-ssh-workspace.',
      '',
      ...(links.length === 0 ? [] : [
        `${links.length} symbolic link(s) were NOT included, because following one`,
        'can turn "download this directory" into an unbounded walk:',
        ...links.map(link => `  ${link}`),
        '',
      ]),
      ...(excluded === 0 ? [] : [
        `${excluded} path(s) were skipped by the exclusion rules.`,
        '',
      ]),
    ]
    const body = Buffer.from(lines.join('\n'), 'utf8')
    yield { path: 'SKIPPED.txt', size: body.length, type: '0', mtime: Math.trunc(Date.now() / 1000), chunks: (async function * () { yield body })() }
  }
}

/**
 * Stream a REMOTE directory tree as one TAR archive.
 *
 * Kept as the named entry point the earlier callers and suites use; it is the
 * `format: 'tar'` case of {@link downloadTreeAsArchive}.
 *
 * @returns {Promise<{stream: AsyncGenerator<Buffer>, format: 'tar'}>} the archive bytes.
 */
export async function downloadTreeAsTar (engine, options) {
  return await downloadTreeAsArchive(engine, { ...options, format: 'tar' })
}

/** An entry's mtime in whole seconds, or 0 when the server did not say. */
function mtimeSecondsOf (attrs) {
  const value = attrs?.mtime
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0
}

/**
 * Read one remote file as an async iterable of Buffers.
 *
 * Kept separate from the walk so the tar writer never learns about SFTP: it
 * receives a byte iterable whose length is already declared, and enforces the
 * match itself.
 *
 * @returns {AsyncGenerator<Buffer>} the bytes.
 */
async function * readRemoteChunks (engine, alias, remotePath, signal, onChunk, timeouts = transferTimeoutsOf()) {
  const chunks = await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, remotePath, timeouts)
    const handle = await deadline.step(() => sftpOpenHandle(sftp, remotePath, 'r', remotePath))
    const collect = async function * () {
      let position = 0
      try {
        for (;;) {
          signal?.throwIfAborted?.()
          const chunk = await deadline.step(() => sftpReadHandle(sftp, handle, position, CHUNK_BYTES, remotePath))
          if (chunk.length === 0) break
          position += chunk.length
          deadline.copied = position
          yield chunk
          onChunk?.()
        }
      } finally {
        await deadline.bounded(() => sftpCloseHandle(sftp, handle))
      }
    }
    return collect()
  }, { kind: 'read' })
  yield * chunks
}

/**
 * The default name for a directory's archive.
 *
 * The trailing segment of the remote path, with characters a filesystem would
 * refuse replaced — the same conservatism `basenameOf` applies to a single file.
 *
 * @param {'zip'|'tar'} [format] - archive format (default 'zip').
 */
export function archiveNameOf (remotePath, format) {
  const trimmed = String(remotePath ?? '').replace(/\/+$/u, '')
  const index = trimmed.lastIndexOf('/')
  const base = (index < 0 ? trimmed : trimmed.slice(index + 1)) || 'download'
  const safe = base.replaceAll('"', '_').replace(/[\\/:*?<>|]/gu, '_')
  return `${safe}.${format === 'tar' ? 'tar' : 'zip'}`
}

/**
 * The default name for a directory's TAR archive.
 *
 * Kept as the named helper the earlier callers use; it is the `tar` case of
 * {@link archiveNameOf}.
 *
 */
export function tarNameOf (remotePath) {
  return archiveNameOf(remotePath, 'tar')
}

/**
 * Read a remote directory, tolerating entries whose attrs are missing.
 *
 * `sftpReaddir` exists for the filesystem half and throws on a missing
 * directory; this wraps it so the transfer path reports "the remote directory
 * does not exist" as a sentence rather than as an SFTP status code.
 *
 */
async function sftpReaddirIrregular (sftp, dir, displayPath) {
  try {
    const entries = await withSftpTimeout(sftp, 'readdir', displayPath, done => sftp.readdir(dir, done))
    return Array.isArray(entries) ? entries : []
  } catch (error) {
    throw new Error(`cannot read remote directory ${displayPath}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** The remote parent of a remote path, without a trailing slash. */
export function remoteParentOf (remotePath) {
  const normalized = remotePath.replace(/\/+$/u, '')
  const index = normalized.lastIndexOf('/')
  if (index <= 0) return '/'
  return normalized.slice(0, index)
}

/** Unlink a remote path, ignoring a missing file. */
export async function sftpUnlink (sftp, target) {
  try {
    await withSftpTimeout(sftp, 'unlink', target, done => sftp.unlink(target, done))
  } catch { /* cleanup tolerates a missing file and a stalled request */ }
}
