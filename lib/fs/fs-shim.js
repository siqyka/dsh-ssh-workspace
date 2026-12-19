/**
 * Bridge the Host's own builtin calls onto remote targets.
 *
 * `ctx.fs` covers the filesystem seam, but some Host subsystems use builtins
 * directly — on a new session's cwd, before any agent exists: the Session
 * controller `mkdir`s the project dir, the Workspace registry `realpath`s /
 * `stat`s it, the Session service checks `path.isAbsolute(cwd)`. On an `ssh://`
 * cwd, fs calls land on the host (Windows resolves the spelling against process
 * cwd, `:` makes it uncreatable → session create ENOENT) and the path check
 * rejects the header as relative — no platform parser roots a bare `ssh://`
 * (`win32` sees a two-letter pseudo-device with no colon, `posix` a relative
 * first segment).
 *
 * Call sites import builtins BY NAME, so replacing module properties is not
 * enough: an ESM importer's named bindings point at the builtin's ESM facade,
 * and `syncBuiltinESMExports()` republishes the swaps there — even for modules
 * loaded before this plugin ran.
 *
 * `node:path` spellings around a remote cwd are bridged too: `resolve`/`join`
 * fold `ssh://` args into canonical remote spellings (args left of an absolute
 * one are swallowed as node does; a Windows-absolute arg resets to local),
 * `relative` is POSIX-relative across remote operands, `isAbsolute` accepts
 * the scheme. Change-tracking bridges: `copyFile` reads a remote source over
 * SFTP and mirrors a host-scratch destination onto its owning host, `open(path,
 * 'r')` returns an SFTP-backed FileHandle, `rm` of a learned scratch dir also
 * deletes its remote twin. `readdir` serves the Host's `@file` completion,
 * which scans a remote session's cwd through the compiled-against builtin.
 *
 * Only `ssh://` spellings (and learned scratch mirrors) are diverted; anything
 * else forwards unchanged. Remote reads are unfenced as on `ctx.fs`; mutations
 * (`mkdir`, `copyFile` onto `ssh://`, `rm` of `ssh://`) obey the mounted-root
 * fence, while scratch-mirror cleanup is exempt — it only touches the staging
 * root the plugin created.
 *
 * @module @shiqyka/dsh-ssh-workspace/fs-shim
 */

import fsPromises from 'node:fs/promises'
import nodePath from 'node:path'
import { syncBuiltinESMExports } from 'node:module'

import { formatRemotePath, isRemotePath, normalizeRemotePath, parseRemotePath, remoteDirname, unfoldRemoteSpelling } from '../core/protocol.js'
import { captureTargetOf } from './capture-paths.js'
import { forgetMirrorAlias, mirrorTargetOf, remoteMirrorPath } from '../patch/patch-subprocess.js'
import { shellQuote } from '../core/shared.js'
import {
  assertFencedRealpath,
  assertWithinRemoteRoots,
  DEFAULT_REMOTE_FILE_MODE,
  isWithinRemoteRoots,
  remotePartsOf,
  sftpCloseHandle,
  sftpLstatOrNull,
  sftpMkdirp,
  sftpMkdirStrict,
  sftpOpenHandle,
  sftpReadHandle,
  sftpStatOrNull,
  sftpWriteHandle,
} from './remote-fs.js'

/** Builtin fs functions the bridge takes over. */
const BRIDGED = ['mkdir', 'stat', 'lstat', 'realpath', 'copyFile', 'open', 'rm', 'readdir', 'readFile']

/**
 * `readFile` of a learned bare remote path is capped at this size.
 *
 * The Host's change tracker reads a whole file into memory to diff it; a large
 * file would be a slow transfer for a diff nobody asked to see, and the
 * tracker already treats a failure here as "absent". Refusing with `EFBIG` is
 * the answer that keeps it honest: a partial read would silently produce a
 * diff of the first N bytes, which is worse than no diff.
 */
const CAPTURE_READ_LIMIT = 256 * 1024

/** Process-wide bridge state, so a reload rebinds instead of double-patching. */
const BRIDGE = Symbol.for('dsh-ssh-workspace.fs-shim')

/** Seam error code → the errno code builtin-fs callers branch on. */
const ERRNO_OF = {
  FS_NOT_FOUND: 'ENOENT',
  FS_PERMISSION_DENIED: 'EACCES',
  FS_NOT_DIRECTORY: 'ENOTDIR',
  FS_SANDBOX_DENIED: 'EPERM',
  FS_OUTSIDE_WORKSPACE: 'EPERM',
  FS_IO_ERROR: 'EIO',
}

/**
 * Why this bridge does NOT consult the sandbox mode, stated once.
 *
 * These are the HOST's own `node:fs/promises` calls (Session controller creating
 * a cwd, Workspace registry indexing, change tracker staging bytes). Their local
 * counterparts are equally unfenced: the sandbox lives in `ctx.fs`
 * (`SandboxedFileSystem`) and shell executors, not the builtin module. Fencing
 * only the remote spelling would be inconsistent AND break Host bookkeeping in
 * `read-only` — a new session's dir could never be created, the refusal surfacing
 * as a generic EPERM from a call the Host expects to succeed.
 *
 * Model-facing mutations take a different path (`ctx.fs` → `remote-fs.js` →
 * `mode-gate.js:writeModeRefusal`, or the plugin's tools), which DO carry policy.
 * Fencing here would not even be CORRECT: `base.sandboxMode` is the deployment
 * default, so a session switched to `read-only` by a `sandbox/mode` event is
 * invisible here — it would miss the restriction or apply the default over an
 * override. The mounted-root fence below stays unconditional: it is a
 * reachability rule, not a permission, so it holds for every caller. It uses the
 * RAW served-root set, not the write fence's temp-widened one — this bridge stages
 * nothing on the host's behalf (the snapshot mirror writes its remote `/tmp`
 * copy unfenced on purpose), so widening would add reach without serving callers.
 */

/** `fs.constants.COPYFILE_EXCL`, which copyFile callers may OR into `mode`. */
const COPYFILE_EXCL = 1

/** Largest single SFTP read the bridged FileHandle will issue. */
const OPEN_READ_CHUNK = 256 * 1024

/** Windows-absolute spellings (`C:\…`, `\\server\share`). */
const WINDOWS_ABSOLUTE_RE = /^([A-Za-z]:[\\/]|\\\\)/u

/** Open flags accepted for a remote target — read-only, in string form. */
const READ_OPEN_FLAGS = new Set(['r', 'rs'])

/**
 * Re-raise a seam failure as the builtin-shaped error callers expect: the
 * message is preserved, `code` becomes the matching errno, and the original
 * error stays reachable as `cause`.
 *
 * @param {unknown} error - the failure from the remote half.
 * @param {string} path - the caller's path spelling.
 * @returns {Error} the error to throw from the bridge.
 */
function builtinError (error, syscall, path) {
  const source = error instanceof Error ? error : new Error(String(error))
  const wrapped = new Error(source.message, { cause: source })
  wrapped.code = ERRNO_OF[source.code] ?? (typeof source.code === 'string' ? source.code : 'EIO')
  wrapped.syscall = syscall
  wrapped.path = path
  return wrapped
}

/**
 * Build node's missing-entry error for one operation.
 *
 * @param {string} path - the caller's path spelling.
 */
function notFoundError (syscall, path) {
  const error = new Error(`ENOENT: no such file or directory, ${syscall} '${path}'`)
  error.code = 'ENOENT'
  error.errno = -2
  error.syscall = syscall
  error.path = path
  return error
}

/**
 * Build node's already-exists error for one operation.
 *
 * @param {string} path - the caller's path spelling.
 */
function existsError (syscall, path) {
  const error = new Error(`EEXIST: file already exists, ${syscall} '${path}'`)
  error.code = 'EEXIST'
  error.errno = -17
  error.syscall = syscall
  error.path = path
  return error
}

/**
 * Build node's too-large error for a capture read that exceeds the bridge's cap.
 *
 * The change tracker treats a failed capture as "absent", so the important
 * property is that it FAILS rather than returns a truncated buffer: a diff of
 * the first 256 KiB would look like a real edit that never happened.
 *
 * @param {string} syscall - the operation that exceeded the cap.
 * @param {string} path - the caller's path spelling.
 */
function tooLargeError (syscall, path) {
  const error = new Error(`EFBIG: file too large, ${syscall} '${path}'`)
  error.code = 'EFBIG'
  error.errno = -27
  error.syscall = syscall
  error.path = path
  return error
}

/**
 * Refuse a target inside a detached workspace, in builtin error shape.
 *
 * Which bridges are fenced is a deliberate split, not an oversight:
 * `stat`/`lstat`/`realpath` stay open because DSH's workspace registry uses
 * them as IDENTITY probes — it `realpath`s and `stat`s every session cwd to
 * decide whether a session still belongs to its workspace, and a failure
 * there (as opposed to a definite miss) makes it prune the session from the
 * workspace's accounting. Detaching a workspace must not silently rewrite its
 * membership.
 *
 * Everything that reads CONTENT or changes anything is fenced: `readdir`,
 * `open`, `mkdir`, `rm`, and a remote `copyFile` destination.
 *
 * @param {string} path - the caller's path spelling.
 * @throws {Error} an `EPERM` error when the target is inside a detached workspace.
 */
function assertNotDetached (parts, syscall, path, state) {
  if (state.router?.isDetached?.(parts.alias, parts.remotePath) !== true) return
  const error = new Error(`EPERM: the remote workspace is detached, ${syscall} '${path}'`)
  error.code = 'EPERM'
  error.errno = -1
  error.syscall = syscall
  error.path = path
  throw error
}

/**
 * Project one SFTP attribute record into the shape of a builtin `Stats`.
 *
 * SFTP carries no `dev`/`ino`, and no change time beyond the mtime — the absent
 * fields are reported as zero rather than invented, which is also what makes
 * them unusable for identity comparison, the conservative outcome.
 *
 * @param {boolean} bigint - whether the caller asked for bigint fields.
 */
function statsOf (attrs, bigint) {
  const asNumber = (value) => {
    const number = typeof value === 'number' && Number.isFinite(value) ? value : 0
    return bigint === true ? BigInt(Math.trunc(number)) : number
  }
  const asDate = (seconds) => new Date((typeof seconds === 'number' ? seconds : 0) * 1000)
  const flag = (name) => typeof attrs?.[name] === 'function' ? () => attrs[name]() : () => false
  const mtime = attrs?.mtime ?? 0
  const atime = attrs?.atime ?? 0
  return {
    size: asNumber(attrs?.size),
    mode: asNumber(attrs?.mode),
    uid: asNumber(attrs?.uid),
    gid: asNumber(attrs?.gid),
    ino: asNumber(attrs?.ino),
    dev: asNumber(attrs?.dev),
    nlink: asNumber(attrs?.nlink),
    atime: asDate(atime),
    mtime: asDate(mtime),
    ctime: asDate(mtime),
    birthtime: asDate(mtime),
    atimeMs: asNumber(atime * 1000),
    mtimeMs: asNumber(mtime * 1000),
    ctimeMs: asNumber(mtime * 1000),
    birthtimeMs: asNumber(mtime * 1000),
    isFile: flag('isFile'),
    isDirectory: flag('isDirectory'),
    isSymbolicLink: flag('isSymbolicLink'),
    isBlockDevice: flag('isBlockDevice'),
    isCharacterDevice: flag('isCharacterDevice'),
    isFIFO: flag('isFIFO'),
    isSocket: flag('isSocket'),
  }
}

/**
 * `mkdir` for a remote target: create the chain, or the single level, obeying
 * the mounted-root fence.
 *
 * Outside every root nothing is ever created — but a directory that is already
 * there still satisfies the caller's "ensure this exists" intent, so it is
 * accepted and the fence only rejects a path that would have to be created.
 *
 * @param {string} path - the caller's `ssh://` path.
 */
async function mkdirRemote (path, options, state) {
  const parts = remotePartsOf(path)
  const recursive = options?.recursive === true
  const mode = typeof options?.mode === 'number' ? options.mode : undefined
  try {
    assertNotDetached(parts, 'mkdir', path, state)
    await state.engine.withSftp(parts.alias, async (sftp) => {
      if (isWithinRemoteRoots(state.router.roots, parts)) {
        if (recursive) await sftpMkdirp(sftp, parts.remotePath, parts.displayPath, mode)
        else {
          if (await sftpStatOrNull(sftp, parts.remotePath) !== null) throw existsError('mkdir', path)
          await sftpMkdirStrict(sftp, parts.remotePath, parts.displayPath, mode)
        }
        return
      }
      const existing = await sftpStatOrNull(sftp, parts.remotePath)
      if (existing !== null && typeof existing.isDirectory === 'function' && existing.isDirectory()) return
      assertWithinRemoteRoots(state.router.roots, parts)
    })
    // A created directory changes its parent listing.
    state.router.invalidateRemote(parts.alias, parts.remotePath)
  } catch (error) {
    throw builtinError(error, 'mkdir', path)
  }
}

/**
 * The pooled connection for an alias, when one is already up.
 *
 * Deliberately does NOT go through `engine.acquire()`: acquiring connects. The
 * three identity probes below (`stat`, `lstat`, `realpath`) are called by the
 * Host on its own initiative — the Workspace registry stats every session cwd
 * and workspace root while indexing, and the sidebar asks each workspace for
 * its status as it renders. Answering those by connecting meant that merely
 * STARTING DSH opened an SSH connection to every configured host, which is
 * exactly the state the user did not leave the app in.
 *
 * @returns {object | undefined} a usable record, or undefined when none is up.
 */
function liveRecord (state, alias) {
  const record = state.engine?.pool?.get?.(alias)
  if (record === undefined || record.broken === true) return undefined
  return record
}

/**
 * A synthetic directory `Stats` for an identity probe with no connection.
 *
 * Only ever returned for a path inside a mounted workspace root, which the
 * plugin itself verified as a directory when it was mounted. The Host uses
 * these probes to decide whether a workspace still belongs to its sessions;
 * refusing to answer (ENOENT) would make it prune that membership, while
 * connecting to answer truthfully is the behaviour being removed.
 *
 * @param {boolean} bigint - whether the caller asked for bigint fields.
 */
function assumedDirectoryStats (bigint) {
  const zero = bigint === true ? 0n : 0
  const epoch = new Date(0)
  const yes = () => true
  const no = () => false
  return {
    size: zero, mode: zero, uid: zero, gid: zero, ino: zero, dev: zero, nlink: zero,
    atime: epoch, mtime: epoch, ctime: epoch, birthtime: epoch,
    atimeMs: zero, mtimeMs: zero, ctimeMs: zero, birthtimeMs: zero,
    isFile: no, isDirectory: yes, isSymbolicLink: no,
    isBlockDevice: no, isCharacterDevice: no, isFIFO: no, isSocket: no,
  }
}

/**
 * Whether a target is the root of — or inside — a workspace this plugin serves.
 *
 * @returns {boolean} true when the path is accounted for by a mounted root.
 */
function coversMountedRoot (state, parts) {
  try {
    return isWithinRemoteRoots(state.router.roots, parts)
  } catch {
    return false
  }
}

/**
 * `stat` for a remote target, following the final symlink.
 *
 * @param {string} path - the caller's `ssh://` path.
 */
async function statRemote (path, options, state) {
  const parts = remotePartsOf(path)
  try {
    if (liveRecord(state, parts.alias) === undefined) {
      if (coversMountedRoot(state, parts)) return assumedDirectoryStats(options?.bigint === true)
      throw notFoundError('stat', path)
    }
    const attrs = await state.engine.withSftp(parts.alias, async (sftp) => await sftpStatOrNull(sftp, parts.remotePath))
    if (attrs === null) throw notFoundError('stat', path)
    return statsOf(attrs, options?.bigint === true)
  } catch (error) {
    throw builtinError(error, 'stat', path)
  }
}

/**
 * `lstat` for a remote target, leaving the final symlink unresolved.
 *
 * @param {string} path - the caller's `ssh://` path.
 */
async function lstatRemote (path, options, state) {
  const parts = remotePartsOf(path)
  try {
    if (liveRecord(state, parts.alias) === undefined) {
      if (coversMountedRoot(state, parts)) return assumedDirectoryStats(options?.bigint === true)
      throw notFoundError('lstat', path)
    }
    const attrs = await state.engine.withSftp(parts.alias, async (sftp) => await sftpLstatOrNull(sftp, parts.remotePath))
    if (attrs === null) throw notFoundError('lstat', path)
    return statsOf(attrs, options?.bigint === true)
  } catch (error) {
    throw builtinError(error, 'lstat', path)
  }
}

/**
 * `realpath` for a remote target.
 *
 * Returns the canonical `ssh://<alias>/<normalized path>` spelling — the same
 * one mounting and session headers use — rather than asking the server for its
 * own realpath. Identity here is the seam's lexical canon by design
 * (protocol.js), and a server-side spelling such as `/export/home/...` would
 * not compare equal to the workspace the user registered.
 *
 * No round trip: the answer is lexical, so probing existence first would buy
 * nothing and — before this was a pure answer — connected to the host on every
 * identity check the Host makes at boot.
 *
 * @param {string} path - the caller's `ssh://` path.
 * @param {object} [options] - builtin realpath options (encoding is ignored).
 */
async function realpathRemote (path, options, state) {
  const parts = remotePartsOf(path)
  try {
    if (liveRecord(state, parts.alias) !== undefined || coversMountedRoot(state, parts)) return parts.displayPath
    throw notFoundError('realpath', path)
  } catch (error) {
    throw builtinError(error, 'realpath', path)
  }
}

/**
 * `readdir` for a remote target.
 *
 * Answers both node shapes: bare entry names, and — the one the Host's `@file`
 * completion provider asks for — `Dirent`-like records. A record's type
 * predicates read the entry's own attributes, which is what a local `readdir`
 * reports: a symlink is a symlink, never the file or directory it points at,
 * so a directory symlink is never descended into.
 *
 * @param {string} path - the caller's `ssh://` path.
 */
async function readdirRemote (path, options, state) {
  if (options?.recursive === true) {
    const unsupported = new Error(`ENOTSUP: recursive readdir is not supported for ssh:// paths, readdir '${path}'`)
    unsupported.code = 'ENOTSUP'
    throw builtinError(unsupported, 'readdir', path)
  }
  const withFileTypes = options?.withFileTypes === true
  const encoding = typeof options === 'string' ? options : (typeof options?.encoding === 'string' ? options.encoding : 'utf8')
  try {
    const parts = remotePartsOf(path)
    assertNotDetached(parts, 'readdir', path, state)
    const entries = await state.router.listRemoteEntries(parts.alias, parts.remotePath)
    if (withFileTypes) return entries.map((entry) => direntOf(path, entry.filename, entry.attrs))
    if (encoding === 'buffer') return entries.map((entry) => Buffer.from(entry.filename))
    if (encoding === 'utf8' || encoding === 'utf-8') return entries.map((entry) => entry.filename)
    return entries.map((entry) => Buffer.from(entry.filename).toString(encoding))
  } catch (error) {
    throw builtinError(error, 'readdir', path)
  }
}

/**
 * Project one directory entry into the shape of a builtin `Dirent`.
 *
 * @param {string} parentPath - the directory spelling the caller listed.
 */
function direntOf (parentPath, name, attrs) {
  const flag = (method) => typeof attrs?.[method] === 'function' ? () => attrs[method]() === true : () => false
  return {
    name,
    parentPath,
    isFile: flag('isFile'),
    isDirectory: flag('isDirectory'),
    isSymbolicLink: flag('isSymbolicLink'),
    isBlockDevice: flag('isBlockDevice'),
    isCharacterDevice: flag('isCharacterDevice'),
    isFIFO: flag('isFIFO'),
    isSocket: flag('isSocket'),
  }
}

/**
 * Read a whole remote file as bytes. Reads are unfenced, exactly as they are
 * on `ctx.fs`.
 *
 * @returns {Promise<Buffer>} the file bytes.
 */
async function readRemoteWhole (parts, state) {
  assertNotDetached(parts, 'read', parts.displayPath, state)
  return await state.engine.withSftp(parts.alias, async (sftp) => {
    const handle = await sftpOpenHandle(sftp, parts.remotePath, 'r', parts.displayPath)
    try {
      return await sftpReadHandle(sftp, handle, 0, undefined, parts.displayPath)
    } finally {
      await sftpCloseHandle(sftp, handle)
    }
  })
}

/**
 * `readFile` for an `ssh://` target: the whole file, in the caller's encoding.
 *
 * @param {string} path - the caller's `ssh://` path.
 * @param {object | string} [options] - builtin readFile options (encoding).
 */
async function readFileRemote (path, options, state) {
  try {
    const bytes = await readRemoteWhole(remotePartsOf(path), state)
    const encoding = typeof options === 'string' ? options : options?.encoding
    return encoding ? bytes.toString(encoding) : bytes
  } catch (error) {
    throw builtinError(error, 'readFile', path)
  }
}

/**
 * Write bytes to one remote path, creating the parent chain.
 *
 * @param {{fenced: boolean}} options - whether the mounted-root fence applies.
 */
async function putRemoteBytes (alias, remotePath, bytes, state, options) {
  const displayPath = formatRemotePath(alias, remotePath)
  // A write into a detached workspace is refused up front, before any SFTP
  // work — the caller-facing answer is that the workspace is off, not that the
  // parent directory could not be created.
  assertNotDetached({ alias, remotePath, displayPath }, 'copyFile', displayPath, state)
  await state.engine.withSftp(alias, async (sftp) => {
    // The fence is lexical first and real-shaped second: a link at any level —
    // final component included, which an open-for-write would follow — must
    // not steer the bytes outside a mounted root.
    if (options.fenced) await assertFencedRealpath(sftp, alias, remotePath, state.router.roots)
    await sftpMkdirp(sftp, remoteDirname(remotePath), displayPath)
    const handle = await sftpOpenHandle(sftp, remotePath, 'w', displayPath, DEFAULT_REMOTE_FILE_MODE)
    try {
      await sftpWriteHandle(sftp, handle, bytes, displayPath)
    } finally {
      await sftpCloseHandle(sftp, handle)
    }
  }, { kind: 'write' })
  // The write changed the file's metadata and its parent listing.
  state.router.invalidateRemote(alias, remotePath)
}

/**
 * `copyFile` for the remote flows: a remote source is read over SFTP, and the
 * destination — remote, plain local, or host scratch — is written from those
 * bytes. A host-scratch destination (under the temp root the change tracker
 * stages in) is additionally mirrored onto the remote `/tmp` of the host that
 * owns the source, because the staged copy is what a remote git is pointed at
 * through `GIT_INDEX_FILE`.
 *
 * @param {string} source - source path (at least one side is remote).
 */
async function copyFileRemote (source, destination, mode, state) {
  if (typeof source !== 'string' || typeof destination !== 'string') {
    const error = new Error('copyFile requires source and destination path strings')
    error.code = 'EINVAL'
    throw builtinError(error, 'copyFile', String(source))
  }
  const sourceIsRemote = isRemotePath(source)
  try {
    // One folded parse feeds both the read and the mirror host: a doubled
    // spelling names the same target the fs seam folds to, so reading from one
    // host while staging the mirror on another would put the bytes on the
    // wrong machine.
    const sourceParts = sourceIsRemote ? remotePartsOf(source) : undefined
    const bytes = sourceParts !== undefined
      ? await readRemoteWhole(sourceParts, state)
      : await fsPromises.readFile(source)
    if (isRemotePath(destination)) {
      const parts = remotePartsOf(destination)
      await putRemoteBytes(parts.alias, parts.remotePath, bytes, state, { fenced: true })
      return
    }
    if (typeof mode === 'number' && (mode & COPYFILE_EXCL) === COPYFILE_EXCL) {
      let exists = true
      try {
        await state.originals.stat(destination)
      } catch {
        exists = false
      }
      if (exists) throw existsError('copyfile', destination)
    }
    await fsPromises.writeFile(destination, bytes)
    const alias = sourceParts !== undefined ? sourceParts.alias : mirrorTargetOf(destination)?.alias
    if (alias !== undefined) {
      const mirror = remoteMirrorPath(destination, alias)
      // Trust boundary: this mirror write is deliberately unfenced because it
      // is not user input — `remoteMirrorPath` only ever answers a path under
      // the staging root for a scratch directory this plugin itself learned (a
      // change-tracker mkdtemp, or the owning host of an ssh:// source), and
      // the whole point is to stage change-tracker copies where the remote git
      // reads them, outside every mounted workspace root.
      if (mirror !== undefined) await putRemoteBytes(alias, mirror, bytes, state, { fenced: false })
    }
  } catch (error) {
    throw builtinError(error, 'copyFile', source)
  }
}

/**
 * `open` for a remote target: read-only, returning an SFTP-backed FileHandle
 * with the pieces the change tracker's file capture consumes — `stat`, `read`
 * (single, capped), `readFile`, `close`.
 *
 * The pooled connection is pinned for the handle's lifetime (`inFlight`), so
 * the idle sweeper cannot drop the SFTP channel under an open file.
 *
 * @param {string} path - the caller's `ssh://` path.
 * @param {number} [mode] - creation mode (unused; reads only).
 */
async function openRemote (path, flags, mode, state) {
  const readOnly = typeof flags === 'number' ? flags === 0 : READ_OPEN_FLAGS.has(String(flags ?? 'r'))
  if (!readOnly) {
    const error = new Error(`cannot open "${path}": only read-only opens are bridged for remote ssh:// targets`)
    error.code = 'EINVAL'
    throw builtinError(error, 'open', path)
  }
  const parts = remotePartsOf(path)
  try {
    assertNotDetached(parts, 'open', path, state)
    const record = await state.engine.acquire(parts.alias)
    record.idleAt = Date.now()
    return await readHandleOn(record, parts, path)
  } catch (error) {
    throw builtinError(error, 'open', path)
  }
}

/**
 * Open one remote file for reading on an ALREADY pooled connection, and return
 * the SFTP-backed `FileHandle` the change tracker consumes.
 *
 * Shared by the `ssh://` open (which acquires first: the caller asserted the
 * target, so dialling is the documented behaviour) and the learned bare-path
 * capture read (which must never dial — see {@link captureOpenRemote}). One
 * builder, so the two handles cannot drift in `read` capping or lifetime
 * pinning.
 *
 * @param {object} record - a live pool record (its `sftp` channel is used).
 * @param {{alias: string, remotePath: string, displayPath: string}} parts - the target.
 * @param {string} path - the caller-visible spelling, for errors.
 * @param {{readLimit?: number}} [options] - a byte cap `readFile()` must refuse.
 * @returns {Promise<object>} the read-only handle.
 */
async function readHandleOn (record, parts, path, options = {}) {
  const readLimit = Number.isFinite(options.readLimit) ? options.readLimit : undefined
  const remoteHandle = await sftpOpenHandle(record.sftp, parts.remotePath, 'r', parts.displayPath)
  record.inFlight += 1
  let position = 0
  let closed = false
  const fstat = () => new Promise((resolve, reject) => {
    record.sftp.fstat(remoteHandle, (error, attrs) => {
      if (error !== undefined && error !== null) reject(builtinError(error, 'fstat', path))
      else resolve(attrs)
    })
  })
  return {
    async stat (options) {
      return statsOf(await fstat(), options?.bigint === true)
    },
    async read (buffer, offset = 0, length = buffer.length, at = null) {
      const want = Math.max(0, Math.min(length, OPEN_READ_CHUNK))
      const from = at === null || at === undefined ? position : at
      const bytesRead = await new Promise((resolve, reject) => {
        record.sftp.read(remoteHandle, buffer, offset, want, from, (error, read) => {
          if (error !== undefined && error !== null) reject(builtinError(error, 'read', path))
          else resolve(read ?? 0)
        })
      })
      if (at === null || at === undefined) position = from + bytesRead
      return { bytesRead, buffer }
    },
    async readFile () {
      if (readLimit !== undefined) {
        const attrs = await fstat()
        if (typeof attrs?.size === 'number' && attrs.size > readLimit) throw tooLargeError('read', path)
      }
      return await sftpReadHandle(record.sftp, remoteHandle, 0, undefined, parts.displayPath)
    },
    async close () {
      if (closed) return
      closed = true
      await sftpCloseHandle(record.sftp, remoteHandle)
      record.inFlight -= 1
      record.idleAt = Date.now()
    },
  }
}

/**
 * The remote target one BARE path spells, when this session learned it AND the
 * target is still inside a mounted root.
 *
 * The mounted-root test is here, not in `capture-paths.js`, on purpose: the
 * table is a namespace mapping, and reachability is the shim's rule (a hit is
 * never an authorization). A path that matches a learned prefix but falls
 * outside every mounted root returns undefined, which routes the call back to
 * the builtin exactly as before — the local-world answer.
 *
 * @param {string} localPath - the builtin call's path.
 * @param {object} state - the live bridge state.
 * @returns {{alias: string, remotePath: string, displayPath: string} | undefined}
 */
function capturePartsOf (localPath, state) {
  const target = captureTargetOf(localPath, {
    generationOf: (alias) => Number(state.engine?.generationOf?.(alias)?.generation) || 0,
  })
  if (target === undefined) return undefined
  const parts = {
    alias: target.alias,
    remotePath: target.remotePath,
    displayPath: formatRemotePath(target.alias, target.remotePath),
  }
  return coversMountedRoot(state, parts) ? parts : undefined
}

/**
 * `stat`/`lstat` over a learned bare path.
 *
 * With no live connection the answer is the same synthetic directory the
 * `ssh://` identity probe gives — the workspace was verified as a directory
 * when it was mounted, and connecting just to answer a `stat` is the behaviour
 * the probe rules removed. With a live connection the server's truth wins.
 *
 * @param {object} parts - the captured target.
 * @param {string} localPath - the caller's spelling, for errors and stat props.
 * @param {object} [options] - builtin stat options (`bigint`).
 * @param {object} state - the live bridge state.
 * @param {boolean} follow - whether the final symlink is followed.
 * @param {string} syscall - `stat` or `lstat`.
 */
async function captureStats (parts, localPath, options, state, follow, syscall) {
  try {
    const record = liveRecord(state, parts.alias)
    if (record === undefined) return assumedDirectoryStats(options?.bigint === true)
    const attrs = await (follow ? sftpStatOrNull(record.sftp, parts.remotePath) : sftpLstatOrNull(record.sftp, parts.remotePath))
    if (attrs === null) throw notFoundError(syscall, localPath)
    return statsOf(attrs, options?.bigint === true)
  } catch (error) {
    throw builtinError(error, syscall, localPath)
  }
}

/**
 * `open` over a learned bare path.
 *
 * Never acquires: a capture is a read the Host performs on its own initiative
 * while rendering the Changes panel, and dialling a host to answer it is
 * exactly what "identity probes must not connect" forbids. Without a live
 * connection the honest answer is ENOENT — the same answer the record got
 * before this bridge existed, so nothing regresses.
 */
async function captureOpenRemote (parts, localPath, flags, mode, state) {
  const readOnly = typeof flags === 'number' ? flags === 0 : READ_OPEN_FLAGS.has(String(flags ?? 'r'))
  if (!readOnly) {
    const error = new Error(`cannot open "${localPath}": only read-only opens are bridged for learned remote paths`)
    error.code = 'EINVAL'
    throw builtinError(error, 'open', localPath)
  }
  try {
    assertNotDetached(parts, 'open', parts.displayPath, state)
    const record = liveRecord(state, parts.alias)
    if (record === undefined) throw notFoundError('open', localPath)
    record.idleAt = Date.now()
    return await readHandleOn(record, parts, localPath, { readLimit: CAPTURE_READ_LIMIT })
  } catch (error) {
    throw builtinError(error, 'open', localPath)
  }
}

/**
 * `readFile` over a learned bare path, capped so a diff never runs on a
 * truncated buffer.
 *
 * @param {object} parts - the captured target.
 * @param {string} localPath - the caller's spelling.
 * @param {object} [options] - builtin readFile options (encoding).
 * @param {object} state - the live bridge state.
 */
async function captureReadFile (parts, localPath, options, state) {
  try {
    assertNotDetached(parts, 'read', parts.displayPath, state)
    const record = liveRecord(state, parts.alias)
    if (record === undefined) throw notFoundError('open', localPath)
    const attrs = await sftpStatOrNull(record.sftp, parts.remotePath)
    if (attrs === null) throw notFoundError('open', localPath)
    if (typeof attrs.size === 'number' && attrs.size > CAPTURE_READ_LIMIT) throw tooLargeError('read', localPath)
    const handle = await sftpOpenHandle(record.sftp, parts.remotePath, 'r', parts.displayPath)
    let bytes
    try {
      bytes = await sftpReadHandle(record.sftp, handle, 0, undefined, parts.displayPath)
    } finally {
      await sftpCloseHandle(record.sftp, handle)
    }
    const encoding = typeof options === 'string' ? options : options?.encoding
    return encoding ? bytes.toString(encoding) : bytes
  } catch (error) {
    if (error?.code === 'EFBIG') throw error
    throw builtinError(error, 'readFile', localPath)
  }
}

/**
 * `rm` for the remote flows.
 *
 * An `ssh://` target is removed on its host (fenced). A local path under a
 * learned scratch root — the change tracker's `mkdtemp` directory — is removed
 * locally as asked, and its remote mirror is removed best-effort: the scratch
 * is invisible to the user, and leaking it on the host would be the surprise.
 *
 * @param {string} path - the caller's path spelling.
 */
async function rmRemote (path, options, state) {
  if (isRemotePath(path)) {
    const parts = remotePartsOf(path)
    try {
      assertNotDetached(parts, 'rm', path, state)
      assertWithinRemoteRoots(state.router.roots, parts)
      // `rm -rf` removes through intermediate path components; if one of them
      // is a link out of the fence the deletion would land outside it. The
      // final component itself may be a link — deleting the link is exactly
      // what rm does — so only the parent chain is resolved.
      await state.engine.withSftp(parts.alias, async (sftp) =>
        await assertFencedRealpath(sftp, parts.alias, parts.remotePath, state.router.roots, { includeLeaf: false, verb: 'delete' }))
      const outcome = await state.engine.exec(parts.alias, `rm -rf -- ${shellQuote(parts.remotePath)}`, { origin: 'fs' })
      if (!outcome.success) {
        throw new Error(outcome.stderr.trim() || outcome.error || `rm exited with code ${outcome.exitCode}`)
      }
      // The removal changed the target and its parent listing.
      state.router.invalidateRemote(parts.alias, parts.remotePath)
    } catch (error) {
      throw builtinError(error, 'rm', path)
    }
    return
  }
  const target = mirrorTargetOf(path)
  if (target !== undefined) {
    try {
      const outcome = await state.engine.exec(target.alias, `rm -rf -- ${shellQuote(target.remotePath)}`, { origin: 'fs' })
      if (!outcome.success) {
        state.logger?.warn?.(`ssh-workspace: could not remove remote scratch "${target.remotePath}" on ${target.alias}: ${outcome.stderr.trim() || outcome.error || outcome.exitCode}`)
      }
    } catch (error) {
      state.logger?.warn?.(`ssh-workspace: could not remove remote scratch "${target.remotePath}" on ${target.alias}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  try {
    const result = await state.originals.rm(path, options)
    // The scratch directory is gone for good; drop its learned alias entry
    // so the registry does not grow with every snapshot round.
    if (target !== undefined) forgetMirrorAlias(path)
    return result
  } catch (error) {
    throw builtinError(error, 'rm', path)
  }
}

/**
 * Parse a spelling the `isRemotePath` prefix test accepted, or `undefined`
 * when its shape is not a remote workspace path — a bare `ssh://<alias>` with
 * no path, say.
 *
 * The path shims are a compatibility layer over functions that never throw,
 * and callers legitimately walk spellings upward past the alias level: a
 * workspace-path walker climbs `join(current, '.git')` until the bare alias
 * fails to probe and the walk ends. Treating that ordinary input as a caller
 * error would abort runs a local workspace completes, so an unparseable
 * spelling answers `undefined` and the call defers to the native
 * implementation — the behavior before these shims existed.
 *
 * A doubled spelling from the Host is folded first, the same repair the fs
 * seam's parser applies, so `resolve` / `join` / `relative` act on the target
 * the caller meant instead of splitting it at the outer alias.
 *
 * @returns {{alias: string, remotePath: string} | undefined} the parts, or
 *   undefined when the spelling does not parse.
 */
function tryParseRemotePath (spelling) {
  try {
    return parseRemotePath(unfoldRemoteSpelling(spelling))
  } catch {
    return undefined
  }
}

/**
 * `resolve` for a remote spelling, or `undefined` when the call is purely
 * local and the original implementation should run.
 *
 * The fold follows node's semantics — arguments to the left of an absolute
 * argument are swallowed — with `ssh://` establishing a remote base, a POSIX
 * absolute argument replacing the remote path on the same alias, relative
 * segments appending, and a Windows-absolute argument resetting to the local
 * world.
 *
 * @param {string[]} args - the caller's arguments.
 * @param {object} state - the live bridge state, including local-passthrough.
 * @returns {string | undefined} the resolved spelling, or undefined to defer.
 */
function resolveRemoteSpelling (args, entry, state) {
  if (!args.some(arg => isRemotePath(arg))) return undefined
  let alias
  let remotePath
  let localReset
  for (const arg of args) {
    if (typeof arg !== 'string' || arg === '') continue
    // A host path under a configured local prefix keeps its local meaning
    // even when an ssh:// cwd precedes it. This must run before the POSIX
    // absolute branch below, which would otherwise fold it onto the remote
    // alias (the attachment ENOENT this feature fixes).
    if (state.passthrough?.matches?.(arg) === true) {
      // A `local:/x` spelling stands for the host path `/x`; the scheme is a
      // declaration of intent, never part of the path. Keeping it would make
      // node resolve it as a relative segment under the cwd.
      localReset = state.passthrough?.localSpelling?.(arg) ?? arg
      continue
    }
    if (isRemotePath(arg)) {
      const parsed = tryParseRemotePath(arg)
      if (parsed === undefined) return undefined
      alias = parsed.alias
      remotePath = parsed.remotePath
      localReset = undefined
      continue
    }
    if (localReset !== undefined) {
      localReset = entry.resolve(localReset, arg)
      continue
    }
    if (arg.startsWith('/')) {
      if (alias === undefined) continue
      remotePath = normalizeRemotePath(arg)
      continue
    }
    if (WINDOWS_ABSOLUTE_RE.test(arg)) {
      localReset = arg
      continue
    }
    if (alias === undefined) continue
    remotePath = normalizeRemotePath(`${remotePath}/${arg}`)
  }
  if (localReset !== undefined) return entry.resolve(localReset)
  if (alias === undefined || remotePath === undefined) return undefined
  return formatRemotePath(alias, remotePath)
}

/**
 * `join` for a remote spelling, or `undefined` when the first argument is not
 * remote and the original implementation should run.
 *
 * @param {string[]} args - the caller's arguments.
 * @returns {string | undefined} the joined spelling, or undefined to defer.
 */
function joinRemoteSpelling (args) {
  const [first] = args
  if (!isRemotePath(first)) return undefined
  const parsed = tryParseRemotePath(first)
  if (parsed === undefined) return undefined
  const tail = args.slice(1).filter(arg => typeof arg === 'string' && arg !== '').join('/')
  return tail === ''
    ? formatRemotePath(parsed.alias, parsed.remotePath)
    : formatRemotePath(parsed.alias, `${parsed.remotePath}/${tail}`)
}

/**
 * `relative` across remote operands, or `undefined` when neither side is
 * remote and the original implementation should run.
 *
 * Remote operands on the same host answer with a POSIX-relative path — which
 * is what a caller displaying workspace-relative results needs — and mixed
 * operands answer with the right-hand operand unchanged.
 *
 * @param {Function} posixRelative - the captured POSIX `relative`.
 * @param {object} state - the live bridge state, including local-passthrough.
 * @returns {string | undefined} the relative spelling, or undefined to defer.
 */
function relativeRemoteSpelling (from, to, posixRelative, state) {
  const fromRemote = isRemotePath(from)
  const toRemote = isRemotePath(to)
  if (!fromRemote && !toRemote) return undefined
  if (fromRemote && toRemote) {
    const base = tryParseRemotePath(from)
    const target = tryParseRemotePath(to)
    if (base === undefined || target === undefined) return undefined
    if (base.alias !== target.alias) return String(to)
    return posixRelative(base.remotePath, target.remotePath)
  }
  // Mixed operands already answer with the right-hand path. A host prefix
  // keeps that answer raw instead of being relative to the remote root.
  if (state.passthrough?.matches?.(to) === true) return to
  if (fromRemote && typeof to === 'string' && to.startsWith('/')) {
    const base = tryParseRemotePath(from)
    if (base === undefined) return undefined
    return posixRelative(base.remotePath, to)
  }
  return typeof to === 'string' ? to : undefined
}

/**
 * Patch the `node:path` spellings the Host computes around a remote cwd.
 *
 * The surfaces patched are the default export object and the `win32`/`posix`
 * namespaces; on Win32 the first two are one object and on POSIX the first and
 * last are, so duplicates are collapsed before any assignment. The POSIX
 * `relative` is captured before any patching, so the bridged `relative` can
 * compare remote paths with the real POSIX implementation.
 *
 */
function installPathPatches (state) {
  const posixRelative = nodePath.posix.relative
  const seen = new Set()
  const entries = []
  for (const surface of [nodePath, nodePath.win32, nodePath.posix]) {
    if (surface === undefined || surface === null || seen.has(surface)) continue
    seen.add(surface)
    entries.push({
      surface,
      isAbsolute: surface.isAbsolute,
      resolve: surface.resolve,
      join: surface.join,
      relative: surface.relative,
    })
  }
  state.pathPatches = entries
  for (const entry of entries) {
    const { surface } = entry
    surface.isAbsolute = function isAbsolute (candidate) {
      if (isRemotePath(candidate)) return true
      return entry.isAbsolute(candidate)
    }
    surface.resolve = function resolve (...args) {
      const remote = resolveRemoteSpelling(args, entry, state)
      return remote ?? entry.resolve.apply(surface, args)
    }
    surface.join = function join (...args) {
      const remote = joinRemoteSpelling(args)
      return remote ?? entry.join.apply(surface, args)
    }
    surface.relative = function relative (from, to) {
      const remote = relativeRemoteSpelling(from, to, posixRelative, state)
      return remote ?? entry.relative.call(surface, from, to)
    }
  }
}

/** The per-name remote implementations, keyed by bridged fs function. */
const REMOTE_IMPLS = {
  mkdir: (args, state) => mkdirRemote(args[0], args[1], state),
  stat: (args, state) => statRemote(args[0], args[1], state),
  lstat: (args, state) => lstatRemote(args[0], args[1], state),
  readdir: (args, state) => readdirRemote(args[0], args[1], state),
  realpath: (args, state) => realpathRemote(args[0], args[1], state),
  open: (args, state) => openRemote(args[0], args[1], args[2], state),
  readFile: (args, state) => readFileRemote(args[0], args[1], state),
}

/**
 * Patch the Host's builtins so `ssh://` targets are served by the engine.
 *
 * Idempotent per process: a second call (a plugin reload) only rebinds the live
 * engine and router the existing wrappers close over.
 *
 * @param {object} [options.logger] - a Cordis logger, when available.
 * @param {object} [options.passthrough] - local-prefix matcher from
 *   `passthrough.js`; updated on a plugin reload.
 */
export function installBuiltinBridge ({ engine, router, logger, passthrough }) {
  const existing = globalThis[BRIDGE]
  if (existing !== undefined) {
    existing.engine = engine
    existing.router = router
    existing.logger = logger
    existing.passthrough = passthrough
    return existing
  }
  const state = { engine, router, logger, passthrough, originals: {}, pathPatches: [], republish: syncBuiltinESMExports }
  for (const name of BRIDGED) {
    const original = fsPromises[name]
    if (typeof original !== 'function') continue
    state.originals[name] = original
    fsPromises[name] = function (...args) {
      const primary = args[0]
      if (name === 'copyFile') {
        if ((typeof primary === 'string' && isRemotePath(primary)) || (typeof args[1] === 'string' && isRemotePath(args[1]))) {
          return copyFileRemote(primary, args[1], args[2], state)
        }
        return original.apply(fsPromises, args)
      }
      if (typeof primary !== 'string') return original.apply(fsPromises, args)
      if (name === 'rm') {
        if (isRemotePath(primary) || mirrorTargetOf(primary) !== undefined) return rmRemote(primary, args[1], state)
        return original.apply(fsPromises, args)
      }
      if (!isRemotePath(primary)) {
        // A BARE remote path this session actually worked in — the spelling the
        // Host's own `captureFile()` asks for (`ctx.fs.processPath()` answers
        // the remote path, not the `ssh://` one). Only the four read-shaped
        // calls are diverted; anything else keeps its local behavior, which is
        // also what a path outside every learned prefix and mounted root gets.
        const capture = capturePartsOf(primary, state)
        if (capture !== undefined) {
          if (name === 'stat') return captureStats(capture, primary, args[1], state, true, 'stat')
          if (name === 'lstat') return captureStats(capture, primary, args[1], state, false, 'lstat')
          if (name === 'open') return captureOpenRemote(capture, primary, args[1], args[2], state)
          if (name === 'readFile') return captureReadFile(capture, primary, args[1], state)
        }
        return original.apply(fsPromises, args)
      }
      const impl = REMOTE_IMPLS[name]
      if (impl === undefined) return original.apply(fsPromises, args)
      return impl(args, state)
    }
  }
  installPathPatches(state)
  // Republishes the swapped functions onto the builtins' ESM facades, which are
  // the bindings every already-loaded `import ... from 'node:fs/promises'` and
  // `import { isAbsolute } from 'node:path'` in the Host resolves through.
  syncBuiltinESMExports()
  globalThis[BRIDGE] = state
  logger?.info?.(`ssh-workspace: bridged node:fs/promises (${Object.keys(state.originals).join(', ')}) and node:path spellings for ssh:// targets`)
  return state
}

/**
 * Undo {@link installBuiltinBridge}, restoring the builtin functions.
 *
 */
export function uninstallBuiltinBridge () {
  const state = globalThis[BRIDGE]
  if (state === undefined) return
  for (const [name, original] of Object.entries(state.originals)) fsPromises[name] = original
  for (const entry of state.pathPatches) {
    entry.surface.isAbsolute = entry.isAbsolute
    entry.surface.resolve = entry.resolve
    entry.surface.join = entry.join
    entry.surface.relative = entry.relative
  }
  syncBuiltinESMExports()
  delete globalThis[BRIDGE]
}
