/**
 * The `ctx.fs` router and its SFTP-backed remote half. `ctx.fs` is one service
 * per process, so this single backend dispatches by path spelling:
 * - `ssh://<alias>/<abs/path>` — the SFTP half in this module;
 * - every other path — the deployment's local backend, unchanged.
 * @module @shiqyka/dsh-ssh-workspace/remote-fs
 */

import { randomBytes } from 'node:crypto'
import {
  formatRemoteFileUrl,
  formatRemotePath,
  isRemotePath,
  normalizeRemotePath,
  parseRemotePath,
  remoteBasename,
  remoteDirname,
  unfoldRemoteSpelling,
} from '../core/protocol.js'

import { requirePeer } from '../core/peers.js'
import { KINDS } from '../core/diagnostics.js'
import { operationOutcomeFor } from '../engine/operation-journal.js'
import { capturePathCount } from './capture-paths.js'
import { extraRemoteRootsOf, sessionExtraRemoteRootsOf, writeModeRefusal, workspaceWriteScopeRefusal } from '../core/mode-gate.js'
import { RemoteWatchRegistry } from './remote-watch.js'
import { readHandle } from './read-window.js'
import { withSftpTimeout } from './sftp-timeout.js'
import { applyPatchHunks } from './hunk-apply.js'
import { clearAliasMetadataCache, dropMetadataCache, readCachedMetadata } from './metadata-cache.js'
import { cachedRootRealpath, clearAliasReadFenceCaches } from './read-fence-cache.js'

const { FsError, FsTargetKey, FsVersion } = requirePeer('@deepseek-ai/dsh-fs')

/** Bytes sampled for the NUL-byte binary check, matching `fs-local`. */
const BINARY_SAMPLE_BYTES = 8192

/** Read/write chunk for SFTP transfers. */
const CHUNK_BYTES = 256 * 1024

/** Cap on the ancestor walk performed when creating a parent directory chain. */
const MAX_MKDIR_DEPTH = 64

/**
 * Authoritative mapping from the `code` a failure carries onto the seam's
 * typed code. The numeric SFTP statuses (2 = SSH_FX_NO_SUCH_FILE,
 * 3 = SSH_FX_PERMISSION_DENIED) and the Node errno strings do not depend on
 * the server's locale, so `code` is preferred over the message text.
 */
const FS_CODE_BY_CODE = new Map([
  [2, 'FS_NOT_FOUND'],
  [3, 'FS_PERMISSION_DENIED'],
  ['ENOENT', 'FS_NOT_FOUND'],
  ['ENOTDIR', 'FS_NOT_FOUND'],
  ['EACCES', 'FS_PERMISSION_DENIED'],
  ['EPERM', 'FS_PERMISSION_DENIED'],
  ['EROFS', 'FS_PERMISSION_DENIED'],
])

/**
 * Last-resort message patterns, consulted only when `code` is absent or not
 * in {@link FS_CODE_BY_CODE}; sshd translates its status text for a
 * non-English locale, which is why the regex never outranks a known `code`.
 */
const FS_CODE_MESSAGE_FALLBACKS = [
  [/no such file/iu, 'FS_NOT_FOUND'],
  [/permission denied/iu, 'FS_PERMISSION_DENIED'],
]

/**
 * Map a raw SFTP/ssh2 failure onto the seam's typed `FsError` code so consumers
 * branch on codes, never message text.
 * @param {unknown} error - the underlying failure.
 * @returns {'FS_NOT_FOUND' | 'FS_PERMISSION_DENIED' | 'FS_IO_ERROR'} the seam code.
 */
export function fsCodeOf (error) {
  const mapped = FS_CODE_BY_CODE.get(error?.code)
  if (mapped !== undefined) return mapped
  const message = typeof error?.message === 'string' ? error.message : ''
  for (const [pattern, fallback] of FS_CODE_MESSAGE_FALLBACKS) {
    if (pattern.test(message)) return fallback
  }
  return 'FS_IO_ERROR'
}

/**
 * Wrap an SFTP failure as an `FsError` naming the verb and display path.
 * @param {unknown} error - underlying failure.
 * @param {string} displayPath - caller-facing path.
 * @returns {Error} the typed error to throw.
 */
function wrap (error, verb, displayPath) {
  if (error instanceof FsError) return error
  const code = fsCodeOf(error)
  const message = error instanceof Error ? error.message : String(error)
  if (code === 'FS_NOT_FOUND') return new FsError(`cannot ${verb} "${displayPath}": not found`, code, { cause: error })
  if (code === 'FS_PERMISSION_DENIED') return new FsError(`cannot ${verb} "${displayPath}": permission denied`, code, { cause: error })
  return new FsError(`cannot ${verb} "${displayPath}": ${message}`, code, { cause: error })
}

/** Error mapper for the windowed reader; errors also carry the verb. */
function readError (error, displayPath) {
  return wrap(error, 'read', displayPath)
}

/** Raise the structured abort error when the signal has fired. */
function throwIfAborted (signal, verb) {
  if (signal?.aborted) throw new FsError(`${verb} aborted`, 'FS_ABORTED')
}

/** Stable version token from remote metadata (no sub-second field over SFTP). */
function versionOf (stats) {
  const ino = stats.ino ?? 0
  const mtime = stats.mtime ?? 0
  return FsVersion(`${ino}:${stats.size}:${mtime}`)
}

/** Classify a remote stat result into the seam's path-type vocabulary. */
function typeOf (stats) {
  if (typeof stats.isDirectory === 'function' && stats.isDirectory()) return 'directory'
  if (typeof stats.isFile === 'function' && stats.isFile()) return 'file'
  return 'other'
}

/** Classify without following the final symlink. */
function linkTypeOf (stats) {
  if (typeof stats.isSymbolicLink === 'function' && stats.isSymbolicLink()) return 'symlink'
  return typeOf(stats)
}

/** POSIX permission bits from remote metadata. */
function modeOf (stats) {
  return typeof stats.mode === 'number' ? stats.mode & 0o777 : undefined
}

/**
 * Mode a new remote file gets when none is named. Explicit 0644 so different
 * server umasks cannot produce different results for the same action.
 */
export const DEFAULT_REMOTE_FILE_MODE = 0o644

/**
 * The `ctx.fs` router: remote targets go over SFTP, everything else delegates
 * unchanged to the local backend.
 */
export class RemoteFileSystem {
  /**
   * Whether the host-local content-capture limit was already reported on this
   * router instance (once per activation, not once per write).
   * @type {boolean}
   */
  #captureLimitNoted = false

  /**
   * Aliases whose chmod failure was already reported; one note per host so a
   * tree copy cannot flood the diagnostics ring.
   * @type {Set<string>}
   */
  #chmodNoted = new Set()

  /**
   * @param {object} [options.baseProto] - prototype carrying the surrounding backend's original methods.
   * @param {object} [options.passthrough] - local-prefix matcher from `passthrough.js`.
   */
  constructor (options) {
    this.engine = options.engine
    this.base = options.base
    this.baseProto = options.baseProto
    this.logger = options.logger
    this.passthrough = options.passthrough ?? { matches: () => false }
    /**
     * Remote workspace roots served by this router. Writes are confined to a
     * mounted root (plus host `/tmp`), the remote counterpart of workspace-write.
     * @type {Set<string>}
     */
    this.roots = new Set()
    /**
     * Short-TTL metadata cache for read paths, keyed `<alias>\0<kind>\0<path>`.
     * Mutations, the symlink fence and the watcher never read through it; every
     * plugin mutation drops the affected entries eagerly.
     * @type {Map<string, {at: number, value: unknown}>}
     */
    this.cache = new Map()
    /** Short-lived read-fence proof and resolved-root caches, cleared on writes/mounts. */
    this.readFenceCache = new Map()
    this.readFenceRootCache = new Map()
    /**
     * Live change watchers, one per remote target, keyed `<alias>\0<normalized
     * path>`. A registry because a target can be watched twice (file tree and
     * workspace); consumers share one poller and the last close stops it.
     * @type {Map<string, object>}
     */
    this.watchRegistry = new RemoteWatchRegistry({
      engine: this.engine,
      invalidate: (parts) => this.invalidateRemote(parts.alias, parts.remotePath),
      observe: (parts) => this.#observeForWatch(parts),
      isDirectory: async (parts) => {
        const stats = await this.#statOrNull(parts)
        return stats !== null && typeOf(stats) === 'directory'
      },
    })
    // Advertise the local backend's confinement fact; remote targets are fenced
    // by `roots` and never consult this value.
    const localMode = this.base?.sandboxMode
    if (localMode !== undefined) {
      Object.defineProperty(this, 'sandboxMode', { value: localMode, enumerable: true, configurable: true })
    }
  }

  /** Register a remote directory as a served workspace root. */
  addRoot (alias, remotePath) {
    const canonical = formatRemotePath(alias, remotePath)
    this.roots.add(canonical)
    // A mount is the opposite of detach: drop any stale mark on this path.
    this.engine?.markWorkspaceDisabled?.(canonical, false)
    // A mount change alters what the alias serves; forget its cached view.
    this.#clearAliasCache(alias)
    return canonical
  }

  /**
   * Stop serving a remote workspace root.
   * @returns {boolean} whether it was registered.
   */
  removeRoot (workspacePath) {
    const spelling = unfoldRemoteSpelling(workspacePath)
    const removed = this.roots.delete(normalizeWorkspace(spelling))
    const parsed = parseRemotePath(spelling)
    if (parsed !== undefined) this.#clearAliasCache(parsed.alias)
    return removed
  }

  /** Every registered remote root, canonical. @returns {string[]} roots. */
  listRoots () {
    return [...this.roots]
  }

  /**
   * Mark one remote workspace detached: every operation inside it is refused.
   * The path is also removed from the served roots so the fence cannot depend on
   * check order.
   * @returns {boolean} whether it had been served.
   */
  disableRoot (workspacePath) {
    const canonical = normalizeWorkspace(workspacePath)
    const wasServed = this.roots.delete(canonical)
    this.engine?.markWorkspaceDisabled?.(canonical, true)
    const parsed = parseRemotePath(unfoldRemoteSpelling(workspacePath))
    if (parsed !== undefined) this.#clearAliasCache(parsed.alias)
    return wasServed
  }

  /** Lift the detached mark from one workspace without mounting it. @returns {boolean} whether a mark was removed. */
  enableRoot (workspacePath) {
    const target = normalizeWorkspace(workspacePath)
    const had = this.engine?.disabledWorkspaces?.has?.(target) === true
    this.engine?.markWorkspaceDisabled?.(target, false)
    return had
  }

  /** Every detached workspace path. @returns {string[]} disabled roots. */
  listDisabled () {
    return [...(this.engine?.disabledWorkspaces ?? [])]
  }

  /**
   * Whether a target lies inside a detached workspace. Public so routes and agent
   * tools can refuse a target before opening their own connection.
   * @returns {boolean} whether the target is inside a detached workspace.
   */
  isDetached (alias, remotePath) {
    return this.engine?.isDisabledTarget?.(alias, remotePath) === true
  }

  /**
   * Refuse a target inside a detached workspace for callers reaching SFTP directly.
   * @throws {FsError} `FS_PERMISSION_DENIED` when detached.
   */
  assertEnabled (alias, remotePath) {
    if (!this.isDetached(alias, remotePath)) return
    // `FS_PERMISSION_DENIED`, not `FS_SANDBOX_DENIED`: this is not sandbox
    // policy, and the host rewrites sandbox denials into a useless escalation hint.
    throw new FsError(
      `cannot access "${formatRemotePath(alias, remotePath)}": the remote workspace is detached (re-enable it in the panel or with ssh_workspace_enable)`,
      'FS_PERMISSION_DENIED',
    )
  }

  /**
   * Drop every cached entry for one workspace path (detach/re-enable changes what
   * the alias serves).
   */
  invalidateWorkspace (workspacePath) {
    const parsed = parseRemotePath(unfoldRemoteSpelling(workspacePath))
    if (parsed === undefined) return
    this.#clearAliasCache(parsed.alias)
  }

  /**
   * Drop cached metadata for one path and its parent (mutations change both);
   * called by the write path, the builtin-fs bridge and the watcher.
   */
  invalidateRemote (alias, remotePath) {
    const normalized = normalizeRemotePath(remotePath)
    this.#dropCached(alias, normalized)
    clearAliasReadFenceCaches(this.readFenceCache, this.readFenceRootCache, alias)
    const parent = remoteDirname(normalized)
    if (parent !== normalized) this.#dropCached(alias, parent)
  }

  /**
   * One remote directory's raw entries through the metadata cache, shared with
   * the builtin-fs bridge's `readdir`.
   * @returns {Promise<Array<object>>} raw SFTP directory entries.
   */
  async listRemoteEntries (alias, remotePath) {
    const normalized = normalizeRemotePath(remotePath)
    return await this.#readdirCached({ alias, remotePath: normalized, displayPath: formatRemotePath(alias, normalized) })
  }

  /** Parse and validate a remote spelling. */
  #parse (path) {
    return remotePartsOf(path)
  }

  /**
   * Whether a call names a host path the caller may read locally. The scheme
   * check comes first: a remote spelling is never diverted to the host.
   * @param {unknown} spelling - the caller's path.
   * @returns {boolean} true when the local backend should answer.
   */
  #isPassthrough (spelling) {
    return typeof spelling === 'string' && !isRemotePath(spelling) && this.passthrough?.matches?.(spelling) === true
  }

  /**
   * The host spelling a passthrough call must use, or undefined. A scheme prefix
   * is stripped so the local backend never receives it; a bare host reference
   * comes back unchanged.
   * @param {unknown} spelling - the caller's path.
   * @returns {string | undefined} the local path, or undefined.
   */
  #localSpelling (spelling) {
    if (typeof spelling !== 'string' || isRemotePath(spelling)) return undefined
    const local = this.passthrough?.localSpelling?.(spelling)
    if (typeof local === 'string' && local !== '') return local
    // Older matchers without `localSpelling` (hot reload) still route by `matches`.
    return this.#isPassthrough(spelling) ? spelling : undefined
  }

  /**
   * The refusal a scheme spelling deserves when the user did not authorize this
   * path: a loud denial, never a silent rewrite into the remote world.
   * @param {unknown} spelling - the caller's path.
   * @returns {FsError | undefined} the error to throw, or undefined without a scheme.
   */
  #unauthorizedScheme (spelling, verb) {
    if (typeof spelling !== 'string' || isRemotePath(spelling)) return undefined
    if (this.passthrough?.isSchemeSpelling?.(spelling) !== true) return undefined
    if (this.passthrough?.matches?.(spelling) === true) return undefined
    const scheme = this.passthrough?.scheme ?? 'local'
    return new FsError(
      `cannot ${verb} "${spelling}": the "${scheme}:" scheme only reads host paths the user configured or referenced with @ ` +
        '(add the prefix to localPassthrough or mention the path in a message)',
      'FS_PERMISSION_DENIED',
    )
  }

  /**
   * The host spelling a remote-miss fallback would read, or undefined. Requires
   * the opt-in flag AND a path the user actually referenced; the spelling tested
   * is the remote path, not the `ssh://` display spelling.
   * @returns {string | undefined} the host path to try, or undefined.
   */
  #fallbackSpelling (parts) {
    if (this.base === undefined) return undefined
    if (this.passthrough?.remoteMissFallback !== true) return undefined
    const remotePath = parts.remotePath
    if (typeof remotePath !== 'string' || remotePath === '') return undefined
    return this.passthrough?.isNamed?.(remotePath) === true ? remotePath : undefined
  }

  /** Resolve the host copy of one fallback spelling, or undefined. */
  async #hostTarget (spelling, signal) {
    try {
      // Strip cwd: the host backend must never see the session's ssh:// root.
      return await this.base.resolve(spelling, { signal, cwd: undefined })
    } catch {
      // Unresolvable host path means the fallback found nothing.
      return undefined
    }
  }

  /** Note appended to text served from the host after a remote miss, so host bytes are never reported as remote bytes. */
  #fallbackNote (text, spelling, scheme) {
    const separator = text === '' || text.endsWith('\n') ? '' : '\n'
    return `${text}${separator}[ssh-workspace] 注意：远端不存在 "${spelling}"，本次内容来自本机回退。` +
      `如需固定读本机，请改用 ${scheme}:${spelling}。\n`
  }

  /** Log one applied fallback. */
  #noteFallback (verb, spelling, display) {
    this.logger?.debug?.(`ssh-workspace: ${verb} fell back to the host copy of ${spelling} (remote ${display} is absent)`)
  }

  /**
   * The miss error, with actionable guidance: if fallback was eligible and the
   * host lacks the file too, both sides lack it and only the explicit scheme
   * prefix can pin a host read; otherwise the path still means remote. The
   * `cannot read "...": not found` shape is kept; guidance is appended.
   * @returns {FsError} the error to throw.
   */
  #missError (parts) {
    const display = parts.displayPath
    const spelling = this.#fallbackSpelling(parts)
    const scheme = this.passthrough?.scheme ?? 'local'
    if (spelling !== undefined) {
      return new FsError(
        `cannot read "${display}": not found — the host copy "${spelling}" is missing as well, ` +
        `so nothing was read from either side. If the file does exist on this machine, spell it ` +
        `explicitly as ${scheme}:${spelling} (that prefix never falls back: it reads the host outright).`,
        'FS_NOT_FOUND',
      )
    }
    if (this.base !== undefined) {
      return new FsError(
        `cannot read "${display}": not found — this path was read on the remote host only. ` +
        `To read a file on THIS machine, spell it ${scheme}:<abs path> (see the remote workspace panel)` +
        `${this.#mentionAdvice()}.`,
        'FS_NOT_FOUND',
      )
    }
    return new FsError(`cannot read "${display}": not found`, 'FS_NOT_FOUND')
  }

  /** Whether pointing the caller at the `@` fallback is honest (bare POSIX mentions are not recorded on Windows). */
  #mentionAdvice () {
    if (this.passthrough?.platform === 'win32') return ''
    return ', or name it with @ in a message and tick "read the host copy when the remote misses"'
  }

  /**
   * The host twin of an absent remote target, or undefined. Returns host
   * metadata so the read verbs become reachable and the host picks its streaming
   * or whole-file path from real numbers.
   * @returns {Promise<{spelling: string, target: object, info: object} | undefined>} the host twin.
   */
  async #hostTwin (parts, signal) {
    const spelling = this.#fallbackSpelling(parts)
    if (spelling === undefined) return undefined
    const target = await this.#hostTarget(spelling, signal)
    if (target === undefined) return undefined
    let info
    try {
      info = await this.base.stat(target, signal)
    } catch {
      return undefined
    }
    if (info === undefined) return undefined
    this.#noteFallback('stat', spelling, parts.displayPath)
    return { spelling, target, info }
  }

  /** Read the host twin of an absent remote file as annotated text, or undefined. */
  async #hostText (parts, signal) {
    const twin = await this.#hostTwin(parts, signal)
    if (twin === undefined) return undefined
    const text = await this.base.readText(twin.target, signal)
    this.#noteFallback('read', twin.spelling, parts.displayPath)
    return this.#fallbackNote(text, twin.spelling, this.passthrough?.scheme ?? 'local')
  }

  /**
   * The detached-workspace fence, called first in every remote operation so a
   * detached workspace refuses before any SSH round trip.
   * @throws {FsError} `FS_PERMISSION_DENIED` when the target is inside a detached workspace.
   */
  #assertEnabled (parts) {
    if (this.engine?.isDisabledTarget?.(parts.alias, parts.remotePath) !== true) return
    // Not a sandbox policy: the host's escalation hint cannot help here.
    throw new FsError(
      `cannot access "${parts.displayPath}": the remote workspace is detached (re-enable it in the panel or with ssh_workspace_enable)`,
      'FS_PERMISSION_DENIED',
    )
  }

  /** @inheritdoc */
  async resolve (path, opts) {
    throwIfAborted(opts?.signal, 'resolve')
    if (path.trim().length === 0) throw new FsError('file_path must be a non-empty string', 'FS_NOT_FOUND')
    const unauthorized = this.#unauthorizedScheme(path, 'resolve')
    if (unauthorized !== undefined) throw unauthorized
    if (this.#isPassthrough(path)) {
      const local = this.#localSpelling(path)
      if (this.base === undefined) throw new FsError(`cannot resolve "${path}": no local filesystem backend is mounted`, 'FS_IO_ERROR')
      // Strip the remote cwd: handing it back would route this patched method
      // into itself and recurse until stack overflow.
      const localOpts = opts === undefined ? undefined : { ...opts, cwd: undefined }
      return await this.base.resolve(local ?? path, localOpts)
    }
    if (isRemotePath(path) || isRemotePath(opts?.cwd ?? '')) {
      // A bare path inherits its remote identity from the cwd.
      const parts = this.#parse(remoteSourceOf(path, opts?.cwd))
      return { targetKey: FsTargetKey(parts.targetKey), displayPath: parts.displayPath }
    }
    if (this.base === undefined) throw new FsError(`cannot resolve "${path}": no local filesystem backend is mounted`, 'FS_IO_ERROR')
    return await this.base.resolve(path, opts)
  }

  /**
   * The target's `ssh://` spelling (not the bare remote path) as the Host records
   * project directories: since DSH 0.3.0 `attachSession` validates the recorded
   * cwd with `realpath`/`stat` against Workspace paths, and a bare POSIX path
   * fails to resolve. Execution-world commands still use bare remote paths.
   * @inheritdoc
   */
  processPath (target) {
    const display = String(target?.targetKey ?? target?.displayPath ?? '')
    if (isRemotePath(display)) return this.#parse(display).displayPath
    if (this.base !== undefined) return this.base.processPath(target)
    return display
  }

  /** @inheritdoc */
  processPathFromHostPath (hostPath) {
    return this.base?.processPathFromHostPath(hostPath)
  }

  /** @inheritdoc */
  fileUrl (target) {
    const display = displayOf(target)
    if (isRemotePath(display)) {
      // Canonical `file:` URI of the remote execution world; consumers derive
      // `/`-joined relative paths from `new URL().pathname`.
      return formatRemoteFileUrl(this.#parse(display).remotePath)
    }
    return this.base?.fileUrl(target)
  }

  /** @inheritdoc */
  contains (parent, child) {
    const parentPath = String(parent?.targetKey ?? '')
    const childPath = String(child?.targetKey ?? '')
    if (isRemotePath(parentPath) || isRemotePath(childPath)) {
      if (!isRemotePath(parentPath) || !isRemotePath(childPath)) return false
      const root = this.#parse(parentPath)
      const target = this.#parse(childPath)
      if (root.alias !== target.alias) return false
      return target.remotePath === root.remotePath || target.remotePath.startsWith(root.remotePath === '/' ? '/' : `${root.remotePath}/`)
    }
    return this.base?.contains(parent, child) ?? false
  }

  /** @inheritdoc */
  async stat (target, signal) {
    throwIfAborted(signal, 'stat')
    const display = displayOf(target)
    if (!isRemotePath(display)) return await this.base.stat(target, signal)
    const parts = this.#parse(display)
    this.#assertEnabled(parts)
    const stats = await this.#statCached(parts)
    throwIfAborted(signal, 'stat')
    if (stats === null) {
      // The remote side has no such file. Only when the user opted into the
      // fallback and pointed at this path: answer with the host twin.
      const twin = await this.#hostTwin(parts, signal)
      return twin === undefined ? undefined : twin.info
    }
    return { version: versionOf(stats), type: typeOf(stats), size: stats.size }
  }

  /** @inheritdoc */
  async lstat (path, opts, signal) {
    throwIfAborted(signal, 'lstat')
    const unauthorized = this.#unauthorizedScheme(path, 'lstat')
    if (unauthorized !== undefined) throw unauthorized
    if (this.#isPassthrough(path)) {
      if (this.base === undefined) throw new FsError(`cannot lstat "${path}": no local filesystem backend is mounted`, 'FS_IO_ERROR')
      // Strip the remote cwd (same recursion reason as `resolve`) and scheme
      // (a `local:` prefix is intent, not a path component).
      const localOpts = opts === undefined ? undefined : { ...opts, cwd: undefined }
      const local = this.#localSpelling(path) ?? path
      return await this.base.lstat(local, localOpts, signal)
    }
    // A path that is remote itself, or bare with a remote `cwd`, must be
    // answered here; handing it back to the patch router recurses forever.
    if (isRemotePath(path) || isRemotePath(opts?.cwd ?? '')) {
      const parts = this.#parse(remoteSourceOf(path, opts?.cwd))
      this.#assertEnabled(parts)
      const stats = await this.#lstatCached(parts)
      if (stats === null) {
        // Metadata may fall back to the host twin (so read verbs become
        // reachable); `readdir` stays remote-only.
        const twin = await this.#hostTwin(parts, signal)
        if (twin === undefined) return undefined
        return {
          version: twin.info.version,
          type: twin.info.type,
          size: twin.info.size,
        }
      }
      return { version: versionOf(stats), type: linkTypeOf(stats), size: stats.size }
    }
    return await this.base.lstat(path, opts, signal)
  }

  /** @inheritdoc */
  async readText (target, signal) {
    const display = displayOf(target)
    if (!isRemotePath(display)) return await this.base.readText(target, signal)
    const parts = this.#parse(display)
    this.#assertEnabled(parts)
    throwIfAborted(signal, 'read')
    const stats = await this.#statCached(parts)
    if (stats === null) {
      // Remote-first, host-second: only for a pointed-at path with the
      // fallback enabled. The note keeps host bytes from reading as remote bytes.
      const text = await this.#hostText(parts, signal)
      if (text !== undefined) return text
      throw this.#missError(parts)
    }
    if (typeOf(stats) !== 'file') throw new FsError(`cannot read "${display}": not a regular file`, 'FS_NOT_REGULAR_FILE')
    const raw = await this.#readWhole(parts, stats.size)
    throwIfAborted(signal, 'read')
    if (raw.subarray(0, BINARY_SAMPLE_BYTES).includes(0)) throw new FsError(`cannot read "${display}": binary file`, 'FS_NOT_TEXT')
    return decodeUtf8(raw, 'read', display)
  }

  /**
   * Stream one remote text file as decoded chunks in file order via the
   * connection's dedicated streaming channel, so early stops and incremental
   * scans never hold the whole file. One connection pin covers the iteration.
   * Text semantics match {@link readText}: regular file, NUL sample, strict UTF-8.
   */
  streamText (target, signal) {
    const display = displayOf(target)
    if (!isRemotePath(display)) return this.base.streamText(target, signal)
    const parts = this.#parse(display)
    // Refused before the generator is built so a detached workspace rejects at call time.
    try {
      this.#assertEnabled(parts)
    } catch (error) {
      return Promise.reject(error)
    }
    const engine = this.engine
    // Private names stay in scope inside the nested generator.
    const router = this
    async function * generate () {
      throwIfAborted(signal, 'read')
      const record = await engine.acquire(parts.alias)
      record.idleAt = Date.now()
      record.inFlight += 1
      const sftp = await engine.streamChannel(record)
      let handle
      let absent = false
      try {
        const stats = await router.#statCached(parts)
        throwIfAborted(signal, 'read')
        if (stats === null) {
          absent = true
        } else if (typeOf(stats) !== 'file') {
          throw new FsError(`cannot read "${display}": not a regular file`, 'FS_NOT_REGULAR_FILE')
        } else {
          handle = await openHandle(sftp, parts.remotePath, 'r', display)
          const decoder = new TextDecoder('utf-8', { fatal: true })
          const knownSize = Number.isFinite(stats.size) ? stats.size : undefined
          let position = 0
          let sampled = 0
          while (true) {
            throwIfAborted(signal, 'read')
            if (knownSize !== undefined && position >= knownSize) break
            const want = knownSize === undefined ? CHUNK_BYTES : Math.min(CHUNK_BYTES, knownSize - position)
            const chunk = await readChunk(sftp, handle, position, want, display)
            if (chunk.length === 0) break
            position += chunk.length
            if (sampled < BINARY_SAMPLE_BYTES) {
              const sample = chunk.subarray(0, Math.min(chunk.length, BINARY_SAMPLE_BYTES - sampled))
              if (sample.includes(0)) throw new FsError(`cannot read "${display}": binary file`, 'FS_NOT_TEXT')
              sampled += sample.length
            }
            yield decodeUtf8Stream(decoder, chunk, 'read', display)
            if (chunk.length < want) break
          }
          yield decodeUtf8Stream(decoder, undefined, 'read', display)
        }
      } finally {
        if (handle !== undefined) await closeHandle(sftp, handle)
        record.inFlight -= 1
        record.idleAt = Date.now()
      }
      if (!absent) return
      // The connection pin is released before any host fallback read.
      const twin = await router.#hostTwin(parts, signal)
      if (twin === undefined) throw router.#missError(parts)
      const hostChunks = await router.base.streamText(twin.target, signal)
      for await (const chunk of hostChunks) {
        throwIfAborted(signal, 'read')
        yield chunk
      }
      router.#noteFallback('read', twin.spelling, parts.displayPath)
      yield router.#fallbackNote('', twin.spelling, router.passthrough?.scheme ?? 'local')
    }
    return Promise.resolve(generate())
  }

  /** @inheritdoc */
  async readBytes (target, signal, maxBytes) {
    const display = displayOf(target)
    if (!isRemotePath(display)) return await this.base.readBytes(target, signal, maxBytes)
    const parts = this.#parse(display)
    this.#assertEnabled(parts)
    throwIfAborted(signal, 'read')
    const stats = await this.#statCached(parts)
    if (stats === null) {
      // Bytes must NOT be annotated: `read_image` sniffs magic bytes. The debug
      // log records the origin instead.
      const twin = await this.#hostTwin(parts, signal)
      if (twin !== undefined) {
        const data = await this.base.readBytes(twin.target, signal, maxBytes)
        this.#noteFallback('readBytes', twin.spelling, parts.displayPath)
        return data
      }
      throw this.#missError(parts)
    }
    if (typeOf(stats) !== 'file') throw new FsError(`cannot read "${display}": not a regular file`, 'FS_NOT_REGULAR_FILE')
    if (typeof maxBytes === 'number' && stats.size > maxBytes) {
      throw new FsError(`cannot read "${display}": ${stats.size} bytes exceeds the ${maxBytes}-byte limit`, 'FS_TOO_LARGE')
    }
    return await this.#readWhole(parts, stats.size)
  }

  /** @inheritdoc */
  async readByteRange (target, range, signal) {
    const display = displayOf(target)
    if (!isRemotePath(display)) return await this.base.readByteRange(target, range, signal)
    const parts = this.#parse(display)
    this.#assertEnabled(parts)
    throwIfAborted(signal, 'read')
    if (range.length === 0) return new Uint8Array(0)
    return await this.engine.withSftp(parts.alias, async (sftp) => {
      const handle = await openHandle(sftp, parts.remotePath, 'r', display)
      try {
        return await readHandle(sftp, handle, range.offset, range.length, display, readError)
      } finally {
        await closeHandle(sftp, handle)
      }
    })
  }

  /** @inheritdoc */
  async listDir (target, signal) {
    const display = displayOf(target)
    if (!isRemotePath(display)) return await this.base.listDir(target, signal)
    const parts = this.#parse(display)
    this.#assertEnabled(parts)
    throwIfAborted(signal, 'list')
    const stats = await this.#statCached(parts)
    if (stats === null) throw new FsError(`cannot list "${display}": not found`, 'FS_NOT_FOUND')
    if (typeOf(stats) !== 'directory') throw new FsError(`cannot list "${display}": not a directory`, 'FS_NOT_DIRECTORY')
    const entries = await this.#readdirCached(parts)
    throwIfAborted(signal, 'list')
    const result = []
    for (const entry of entries) {
      throwIfAborted(signal, 'list')
      const childRemote = joinRemote(parts.remotePath, entry.filename)
      const childDisplay = formatRemotePath(parts.alias, childRemote)
      // SFTP readdir ships entry attributes; only a server omitting `attrs`
      // falls back to a per-entry cached stat.
      const childStats = entry.attrs ?? await this.#statCached({ alias: parts.alias, remotePath: childRemote })
      result.push({
        name: entry.filename,
        type: childStats === null ? 'other' : typeOf(childStats),
        target: { targetKey: FsTargetKey(childDisplay), displayPath: childDisplay },
        ...(childStats !== null ? { version: versionOf(childStats) } : {}),
        ...(childStats !== null && typeOf(childStats) === 'file' ? { size: childStats.size } : {}),
      })
    }
    // Deterministic order: the tree draws the list as it arrives and must match
    // on every machine.
    return result.sort(compareEntries)
  }

  /**
   * The mode the router enforces for one mutation: the per-call policy when
   * present (the only carrier of a session override), else the deployment default
   * the backend advertises.
   * @param {{mode?: string, workspaceRoot?: string, additionalWritableRoots?: string[]} | undefined} sandboxPolicy - the per-call policy.
   * @returns {{mode: string, workspaceRoot?: string, additionalWritableRoots?: string[]} | undefined} the effective policy.
   */
  #writeModeOf (sandboxPolicy) {
    const fromCall = sandboxPolicy?.mode
    if (typeof fromCall === 'string' && fromCall !== '') {
      // Session-granted extra directories ride along with the per-call policy;
      // `#assertWritable` reads them through `extraRemoteRootsOf`. The backend
      // fallback below has no session, so it carries no extra roots.
      const extras = sandboxPolicy?.additionalWritableRoots
      return {
        mode: fromCall,
        workspaceRoot: typeof sandboxPolicy?.workspaceRoot === 'string' ? sandboxPolicy.workspaceRoot : undefined,
        ...(Array.isArray(extras) ? { additionalWritableRoots: [...extras] } : {}),
      }
    }
    const fromBackend = this.base?.sandboxMode
    return typeof fromBackend === 'string' && fromBackend !== '' ? { mode: fromBackend } : undefined
  }

  /**
   * The remote write fence in three halves: mode (`FS_SANDBOX_DENIED`, unknown
   * modes refuse), scope (`workspace-write` confines to the session workspace
   * root, host `/tmp` and the session's granted extra directories, also
   * `FS_SANDBOX_DENIED`), and reachability
   * (`FS_OUTSIDE_WORKSPACE` when no served root covers the target).
   * @param {{mode?: string, workspaceRoot?: string, additionalWritableRoots?: string[]} | undefined} sandboxPolicy - the per-call policy.
   * @throws {FsError} `FS_SANDBOX_DENIED` or `FS_OUTSIDE_WORKSPACE`.
   */
  #assertWritable (parts, sandboxPolicy) {
    this.#assertEnabled(parts)
    const policy = this.#writeModeOf(sandboxPolicy)
    const mode = policy?.mode
    const modeRefusal = writeModeRefusal(mode, parts.displayPath)
    if (modeRefusal !== undefined) throw new FsError(modeRefusal, 'FS_SANDBOX_DENIED')
    // `workspace-write` is a containment promise: the local backend enforces it
    // through `workspaceRoot` (the session's `ssh://` cwd), so the same scope
    // comparison must happen here or a session could write a sibling root.
    // Session other directories come from the plugin's environment reader by
    // `sessionId` (model writes) as well as the per-call policy (panel writes).
    const policyExtras = extraRemoteRootsOf(policy)
    const sessionExtras = sessionExtraRemoteRootsOf(undefined, sandboxPolicy?.sessionId, policy?.workspaceRoot)
    const mergedExtras = sessionExtras.length === 0 ? policyExtras : [...new Set([...policyExtras, ...sessionExtras])]
    const scopeRefusal = workspaceWriteScopeRefusal(mode, policy?.workspaceRoot, parts, mergedExtras)
    if (scopeRefusal !== undefined) throw new FsError(scopeRefusal, 'FS_SANDBOX_DENIED')
    assertWithinRemoteRoots(writeFenceRoots(this.roots, parts), parts)
  }

  /**
   * Report once that the Host's whole-file capture could not read a remote path.
   * `dsh-workspace-changes` captures via `node:fs` at `ctx.fs.processPath(target)`
   * (the bare remote spelling); `fs-shim.js` serves that once a directory is
   * learned from executed commands. Only report when nothing is learned yet;
   * after that a miss is ordinary and must not become a permanent alarm.
   */
  #noteHostLocalCapture (parts) {
    if (this.#captureLimitNoted) return
    this.#captureLimitNoted = true
    if (capturePathCount() > 0) {
      // A learned path lets the bridge answer; a specific miss is only a debug
      // line, not a degradation.
      this.logger?.debug?.('ssh-workspace: the change tracker read a remote path outside every learned capture prefix')
      return
    }
    this.engine?.diagnostics?.record(
      KINDS.degraded,
      'the Changes panel cannot show before/after text for remote edits yet: dsh-workspace-changes captures whole files with node:fs at the bare remote path ctx.fs.processPath() returns, and no remote command has run in this session, so the bridge has not learned which host that path belongs to. Run a command (or edit a file) and the capture starts working. git still lists the changed files in the meantime.',
      { alias: parts.alias },
    )
  }

  /**
   * Record a chmod the server refused. The write still succeeded (failing it
   * would be wrong), but the file kept the server's mode; one note per alias.
   */
  #noteChmodFailure (parts, target, error) {
    if (this.#chmodNoted.has(parts.alias)) return
    this.#chmodNoted.add(parts.alias)
    this.engine?.diagnostics?.record(
      KINDS.degraded,
      `the remote host refused chmod on "${target}" (${error instanceof Error ? error.message : String(error)}); the write itself succeeded, but the file keeps the permissions the server chose instead of the requested mode.`,
      { alias: parts.alias },
    )
  }

  /** @inheritdoc */
  async writeText (target, content, expected, signal, sandboxPolicy) {
    const display = displayOf(target)
    if (!isRemotePath(display)) return await this.base.writeText(target, content, expected, signal, sandboxPolicy)
    const parts = this.#parse(display)
    this.#assertWritable(parts, sandboxPolicy)
    throwIfAborted(signal, 'write')
    this.#noteHostLocalCapture(parts)
    const existing = await this.#statOrNull(parts)
    if (existing !== null && typeOf(existing) !== 'file') throw new FsError(`cannot write "${display}": not a regular file`, 'FS_NOT_REGULAR_FILE')
    if (expected?.kind === 'replaceIfVersion') {
      if (existing === null) throw new FsError(`cannot write "${display}": file no longer exists`, 'FS_STALE_VERSION')
      if (versionOf(existing) !== expected.version) throw new FsError(`cannot write "${display}": file changed since it was read`, 'FS_STALE_VERSION')
    } else if (expected?.kind === 'createIfAbsent' && existing !== null) {
      throw new FsError(`cannot overwrite existing "${display}" without reading it first`, 'FS_NOT_OBSERVED')
    }
    const before = existing === null ? null : await this.#readTextOrNull(parts)
    await this.#publish(parts, Buffer.from(content, 'utf8'), modeOf(existing ?? {}) )
    const after = await this.#statOrNull(parts)
    return {
      operation: existing === null ? 'create' : 'update',
      version: after === null ? FsVersion(`missing:${display}`) : versionOf(after),
      before,
      after: normalizeLineEndings(content),
    }
  }

  /**
   * Write one file from caller-encoded bytes. Same fences and version checks as
   * {@link RemoteFileSystem#writeText}; needed by the editor so a UTF-16 file is
   * not converted to UTF-8 on its first save.
   */
  async writeTextBytes (target, buffer, expected, signal, sandboxPolicy) {
    const display = displayOf(target)
    if (!isRemotePath(display)) {
      // A non-remote target here is a routing mistake, not a fallback.
      throw new FsError(`cannot write bytes to "${display}": not a remote path`, 'FS_INVALID')
    }
    const parts = this.#parse(display)
    this.#assertWritable(parts, sandboxPolicy)
    throwIfAborted(signal, 'write')
    this.#noteHostLocalCapture(parts)
    const existing = await this.#statOrNull(parts)
    if (existing !== null && typeOf(existing) !== 'file') throw new FsError(`cannot write "${display}": not a regular file`, 'FS_NOT_REGULAR_FILE')
    if (expected?.kind === 'replaceIfVersion') {
      if (existing === null) throw new FsError(`cannot write "${display}": file no longer exists`, 'FS_STALE_VERSION')
      if (versionOf(existing) !== expected.version) throw new FsError(`cannot write "${display}": file changed since it was read`, 'FS_STALE_VERSION')
    } else if (expected?.kind === 'createIfAbsent' && existing !== null) {
      throw new FsError(`cannot overwrite existing "${display}" without reading it first`, 'FS_NOT_OBSERVED')
    }
    await this.#publish(parts, buffer, modeOf(existing ?? {}))
    const after = await this.#statOrNull(parts)
    return {
      operation: existing === null ? 'create' : 'update',
      version: after === null ? FsVersion(`missing:${display}`) : versionOf(after),
    }
  }

  /**
   * @inheritdoc
   * `sandboxPolicy` is the FIFTH argument: dropping it would discard a session's
   * `read-only` override for edits while honouring it for writes.
   */
  async editText (target, edit, expected, signal, sandboxPolicy) {
    const display = displayOf(target)
    if (!isRemotePath(display)) return await this.base.editText(target, edit, expected, signal, sandboxPolicy)
    const parts = this.#parse(display)
    this.#assertWritable(parts, sandboxPolicy)
    throwIfAborted(signal, 'edit')
    this.#noteHostLocalCapture(parts)
    const existing = await this.#statOrNull(parts)
    if (existing === null) throw new FsError(`cannot edit "${display}": file changed since it was read`, 'FS_STALE_VERSION')
    if (typeOf(existing) !== 'file') throw new FsError(`cannot edit "${display}": not a regular file`, 'FS_NOT_REGULAR_FILE')
    // The Host contract carries `{ version }`; earlier callers passed the bare
    // version string, so both shapes are accepted rather than comparing the
    // token with the wrong object and refusing every guarded edit.
    const wanted = typeof expected === 'string' ? expected : expected?.version
    if (wanted !== undefined && wanted !== null && versionOf(existing) !== wanted) {
      throw new FsError(`cannot edit "${display}": file changed since it was read`, 'FS_STALE_VERSION')
    }
    const raw = await this.#readWhole(parts)
    if (raw.includes(0)) throw new FsError(`cannot edit "${display}": binary file`, 'FS_NOT_TEXT')
    const decoded = decodeUtf8(raw, 'edit', display)
    const original = normalizeLineEndings(decoded)
    const edited = applyLiteralEdit(original, edit.oldString, edit.newString, edit.replaceAll, display)
    const content = restoreLineEndings(edited.content, detectLineEndings(decoded))
    await this.#publish(parts, Buffer.from(content, 'utf8'), modeOf(existing))
    const after = await this.#statOrNull(parts)
    return {
      version: after === null ? FsVersion(`missing:${display}`) : versionOf(after),
      before: original,
      after: edited.content,
    }
  }

  /**
   * @inheritdoc
   * A binary or invalid-UTF-8 file is `FS_NOT_TEXT`; the version guard runs
   * before reading or matching, and the stored line endings are restored.
   */
  async patchText (target, hunks, expected, signal, sandboxPolicy) {
    const display = displayOf(target)
    if (!isRemotePath(display)) return await this.#localPatch(target, hunks, expected, signal, sandboxPolicy)
    const parts = this.#parse(display)
    this.#assertWritable(parts, sandboxPolicy)
    throwIfAborted(signal, 'patch')
    this.#noteHostLocalCapture(parts)
    const existing = await this.#requireFile(parts, expected?.version, 'patch')
    throwIfAborted(signal, 'patch')
    const decoded = await this.#readTextForEdit(parts, 'patch')
    const original = normalizeLineEndings(decoded)
    const after = patchTextOrThrow(display, original, hunks)
    throwIfAborted(signal, 'patch')
    const content = restoreLineEndings(after, detectLineEndings(decoded))
    await this.#publish(parts, Buffer.from(content, 'utf8'), modeOf(existing))
    const stats = await this.#statOrNull(parts)
    return {
      version: stats === null ? FsVersion(`missing:${display}`) : versionOf(stats),
      before: original,
      after,
    }
  }

  /**
   * @inheritdoc
   * `writeTextBytes` already implements the exact byte-write contract: the
   * guards, the fences and the `{ operation, version }` outcome.
   */
  async writeBytes (target, data, expected, signal, sandboxPolicy) {
    if (!isRemotePath(displayOf(target)) && typeof this.base?.writeBytes === 'function') {
      return await this.base.writeBytes(target, data, expected, signal, sandboxPolicy)
    }
    return await this.writeTextBytes(target, Buffer.from(data), expected, signal, sandboxPolicy)
  }

  /**
   * @inheritdoc
   * `sandboxPolicy` is the FOURTH argument here: dropping it would discard a
   * session's `read-only` override for deletes.
   */
  async deleteFile (target, expected, signal, sandboxPolicy) {
    const display = displayOf(target)
    if (!isRemotePath(display)) return await this.#localDelete(target, expected, signal, sandboxPolicy)
    const parts = this.#parse(display)
    this.#assertWritable(parts, sandboxPolicy)
    throwIfAborted(signal, 'delete')
    this.#noteHostLocalCapture(parts)
    await this.#requireFile(parts, expected?.version, 'delete')
    const before = await this.#readTextOrNull(parts)
    await this.#unlinkFenced(parts, 'delete', signal)
    this.invalidateRemote(parts.alias, parts.remotePath)
    return { before }
  }

  /**
   * @inheritdoc
   * Both targets must be writable on this side; a cross-world move is refused
   * with `FS_IO_ERROR` (the transfer tool owns that path, and
   * `FS_SANDBOX_DENIED` would make the Host offer an escalation that cannot help).
   */
  async moveFile (source, destination, options = {}, signal, sandboxPolicy) {
    const sourceDisplay = displayOf(source)
    const destDisplay = displayOf(destination)
    const sourceRemote = isRemotePath(sourceDisplay)
    const destRemote = isRemotePath(destDisplay)
    if (!sourceRemote && !destRemote) return await this.#localMove(source, destination, options, signal, sandboxPolicy)
    if (!sourceRemote || !destRemote) throw crossWorldMoveError(sourceDisplay, destDisplay)
    const srcParts = this.#parse(sourceDisplay)
    const dstParts = this.#parse(destDisplay)
    if (srcParts.alias === dstParts.alias && srcParts.remotePath === dstParts.remotePath) {
      throw new FsError(`cannot move "${sourceDisplay}" to itself`, 'FS_SAME_TARGET')
    }
    this.#assertWritable(srcParts, sandboxPolicy)
    this.#assertWritable(dstParts, sandboxPolicy)
    throwIfAborted(signal, 'move')
    this.#noteHostLocalCapture(srcParts)
    this.#noteHostLocalCapture(dstParts)
    return await this.#moveRemote(srcParts, dstParts, options, signal)
  }

  /**
   * Publish the source's text (optionally patched) at the destination, then
   * remove the source. A published destination whose source stayed is a final
   * outcome, not an exception: the outcome reports `sourceDeleted: false`.
   */
  async #moveRemote (srcParts, dstParts, options, signal) {
    const srcExisting = await this.#requireFile(srcParts, options?.expectedSource?.version, 'move')
    const decoded = await this.#readTextForEdit(srcParts, 'move')
    const sourceBefore = normalizeLineEndings(decoded)
    const crlf = detectLineEndings(decoded)
    // Precheck the source's parent chain before any byte lands at the
    // destination: after the publish only the source removal remains.
    await this.#assertFencedParent(srcParts, 'move')
    const dstExisting = await this.#writeTarget(dstParts, options?.expectedDestination)
    const destBefore = dstExisting === null ? null : await this.#readTextOrNull(dstParts)
    const after = moveTextOrThrow(srcParts.displayPath, sourceBefore, options?.hunks)
    throwIfAborted(signal, 'move')
    await this.#publish(dstParts, Buffer.from(restoreLineEndings(after, crlf), 'utf8'), modeOf(srcExisting))
    const destination = await this.#destinationOutcome(dstParts, dstExisting, destBefore, after)
    const sourceFailure = await this.#removeMoveSource(srcParts)
    if (sourceFailure === null) return { sourceBefore, destination, sourceDeleted: true }
    return { sourceBefore, destination, sourceDeleted: false, sourceFailure }
  }

  /** The destination half of a move outcome, statting the published version. */
  async #destinationOutcome (parts, existing, before, after) {
    const stats = await this.#statOrNull(parts)
    return {
      operation: existing === null ? 'create' : 'update',
      version: stats === null ? FsVersion(`missing:${parts.displayPath}`) : versionOf(stats),
      before,
      after,
    }
  }

  /**
   * Observe one remote file or directory's direct entries. SFTP has no portable
   * change notification, so this polls: one stat or readdir per interval,
   * compared with the previous snapshot. A directory reports additions, changes
   * and removals; a file (or absent path) reports only itself. The first snapshot
   * initializes, so an unobservable target rejects.
   */
  // `async` for parity: a pre-aborted signal rejects, never throws synchronously.
  async watch (target, changed, signal) {
    signal?.throwIfAborted?.()
    const display = displayOf(target)
    if (!isRemotePath(display)) return this.base.watch(target, changed, signal)
    const parts = this.#parse(display)
    try {
      this.#assertEnabled(parts)
    } catch (error) {
      return Promise.reject(error)
    }
    return await this.watchRegistry.watch(parts, changed, signal)
  }

  /**
   * How many underlying watchers are live per remote target; consumers are
   * reported separately because sharing is the point.
   */
  watchTargets () {
    return this.watchRegistry.targets()
  }

  /**
   * The number of live underlying watchers for one target (0 or 1).
   * @returns {number} 0 when none is live, else 1.
   */
  watchTargetCount (alias, remotePath) {
    return this.watchRegistry.countFor(alias, remotePath)
  }

  /**
   * One comparable snapshot of a target for the polling watcher. Never reads the
   * metadata cache: a cached snapshot compared with itself would report
   * "unchanged" forever.
   */
  async #observeForWatch (parts) {
    return await this.engine.withSftp(parts.alias, async (sftp) => {
      const stats = await statOrNull(sftp, parts.remotePath)
      if (stats === null) return { kind: 'absent' }
      if (typeOf(stats) !== 'directory') return { kind: 'file', version: versionOf(stats) }
      let entries
      try {
        entries = await readdir(sftp, parts.remotePath, parts.displayPath)
      } catch (error) {
        // The directory vanished between stat and listing: a change, not a failure.
        if (fsCodeOf(error) === 'FS_NOT_FOUND') return { kind: 'absent' }
        throw error
      }
      const snapshot = new Map()
      for (const entry of entries) snapshot.set(entry.filename, versionOf(entry.attrs ?? {}))
      return { kind: 'directory', snapshot }
    })
  }

  /** Stat a remote path, returning null when it is absent. */
  async #statOrNull (parts) {
    return await this.engine.withSftp(parts.alias, async (sftp) => await statOrNull(sftp, parts.remotePath))
  }

  /** lstat a remote path, returning null when it is absent. */
  async #lstatOrNull (parts) {
    return await this.engine.withSftp(parts.alias, async (sftp) => await lstatOrNull(sftp, parts.remotePath))
  }

  /** Stat through the metadata cache (read paths only). */
  async #statCached (parts) {
    return await readCachedMetadata(this.cache, parts.alias, 'stat', parts.remotePath, async () => await this.#statOrNull(parts))
  }

  /** lstat through the metadata cache (read paths only). */
  async #lstatCached (parts) {
    return await readCachedMetadata(this.cache, parts.alias, 'lstat', parts.remotePath, async () => await this.#lstatOrNull(parts))
  }

  /** Readdir through the metadata cache (read paths only). */
  async #readdirCached (parts) {
    return await readCachedMetadata(this.cache, parts.alias, 'readdir', parts.remotePath, async () =>
      await this.engine.withSftp(parts.alias, async (sftp) => await readdir(sftp, parts.remotePath, parts.displayPath)))
  }

  /** Drop every cached kind for one path. */
  #dropCached (alias, remotePath) {
    dropMetadataCache(this.cache, alias, remotePath)
  }

  /** Drop every cached entry of one host (mount/unmount). */
  #clearAliasCache (alias) {
    clearAliasMetadataCache(this.cache, alias)
    clearAliasReadFenceCaches(this.readFenceCache, this.readFenceRootCache, alias)
  }

  /**
   * Read a whole remote file as bytes, optionally capped to a size snapshot
   * already obtained by a pure read (`readText` / `readBytes`). Write baselines
   * must keep the uncapped form so a concurrent append is never truncated.
   */
  async #readWhole (parts, knownSize) {
    return await this.engine.withSftp(parts.alias, async (sftp) => {
      const handle = await openHandle(sftp, parts.remotePath, 'r', parts.displayPath)
      try {
        return await readHandle(sftp, handle, 0, knownSize, parts.displayPath, readError)
      } finally {
        await closeHandle(sftp, handle)
      }
    })
  }

  /** Read a whole remote text file, or null when unreadable/non-text. */
  async #readTextOrNull (parts) {
    try {
      const raw = await this.#readWhole(parts)
      if (raw.subarray(0, BINARY_SAMPLE_BYTES).includes(0)) return null
      return normalizeLineEndings(decodeUtf8(raw, 'read', parts.displayPath))
    } catch {
      // A best-effort diff basis: failure must never block the write.
      return null
    }
  }

  /**
   * Stat one target under the seam's version guard: absence and a version
   * mismatch both report `FS_STALE_VERSION` (the caller's observation is stale,
   * not the path missing), and a non-regular entry `FS_NOT_REGULAR_FILE`.
   * @returns {Promise<object>} the current remote metadata.
   */
  async #requireFile (parts, expectedVersion, verb) {
    const existing = await this.#statOrNull(parts)
    if (existing === null) throw new FsError(`cannot ${verb} "${parts.displayPath}": file changed since it was read`, 'FS_STALE_VERSION')
    if (typeOf(existing) !== 'file') throw new FsError(`cannot ${verb} "${parts.displayPath}": not a regular file`, 'FS_NOT_REGULAR_FILE')
    if (expectedVersion !== undefined && expectedVersion !== null && versionOf(existing) !== expectedVersion) {
      throw new FsError(`cannot ${verb} "${parts.displayPath}": file changed since it was read`, 'FS_STALE_VERSION')
    }
    return existing
  }

  /** Read one remote file as strict UTF-8 text, refusing binary bytes with `FS_NOT_TEXT`. */
  async #readTextForEdit (parts, verb) {
    const raw = await this.#readWhole(parts)
    if (raw.includes(0)) throw new FsError(`cannot ${verb} "${parts.displayPath}": binary file`, 'FS_NOT_TEXT')
    return decodeUtf8(raw, verb, parts.displayPath)
  }

  /** Resolve the parent chain's realpath: an intermediate symlink must not steer a mutation outside the roots. */
  async #assertFencedParent (parts, verb) {
    await this.engine.withSftp(parts.alias, async (sftp) => {
      await assertFencedRealpath(sftp, parts.alias, parts.remotePath, writeFenceRoots(this.roots, parts), { includeLeaf: false, verb })
    }, { kind: 'write' })
  }

  /**
   * Check a write destination against the caller's write intent. Mirrors the
   * Host's `writeTarget`: a non-regular entry refuses, `createIfAbsent` refuses
   * an existing target with `FS_NOT_OBSERVED`, `replaceIfVersion` refuses a
   * missing or changed target with `FS_STALE_VERSION`.
   * @returns {Promise<object | null>} the existing metadata, or null when absent.
   */
  async #writeTarget (parts, expected) {
    const existing = await this.#statOrNull(parts)
    if (existing !== null && typeOf(existing) !== 'file') {
      throw new FsError(`cannot write "${parts.displayPath}": not a regular file`, 'FS_NOT_REGULAR_FILE')
    }
    if (expected?.kind === 'replaceIfVersion') {
      if (existing === null) throw new FsError(`cannot write "${parts.displayPath}": file no longer exists`, 'FS_STALE_VERSION')
      if (versionOf(existing) !== expected.version) throw new FsError(`cannot write "${parts.displayPath}": file changed since it was read`, 'FS_STALE_VERSION')
    } else if (expected?.kind === 'createIfAbsent' && existing !== null) {
      throw new FsError(`cannot overwrite existing "${parts.displayPath}" without reading it first`, 'FS_NOT_OBSERVED')
    }
    return existing
  }

  /** Remove one remote file in a fenced write session; failures are thrown, never swallowed. */
  async #unlinkFenced (parts, verb, signal) {
    await this.engine.withSftp(parts.alias, async (sftp) => {
      await assertFencedRealpath(sftp, parts.alias, parts.remotePath, writeFenceRoots(this.roots, parts), { includeLeaf: false, verb })
      throwIfAborted(signal, verb)
      await unlinkStrict(sftp, parts.remotePath, parts.displayPath, verb)
    }, { kind: 'write' })
  }

  /**
   * Remove the move's source after its destination published. The destination
   * stays either way: a failure becomes the outcome's `sourceFailure` instead of
   * an exception, and only the two denial codes keep their identity.
   */
  async #removeMoveSource (parts) {
    try {
      await this.#unlinkFenced(parts, 'move', undefined)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { code: moveSourceFailureCode(error), message }
    }
    this.invalidateRemote(parts.alias, parts.remotePath)
    return null
  }

  /** Hand a local patch to the surrounding backend; a missing method is a loud refusal. */
  async #localPatch (target, hunks, expected, signal, sandboxPolicy) {
    if (typeof this.base?.patchText === 'function') {
      return await this.base.patchText(target, hunks, expected, signal, sandboxPolicy)
    }
    throw new FsError(`cannot patch "${displayOf(target)}": the local filesystem backend does not implement patchText()`, 'FS_IO_ERROR')
  }

  /** Hand a local delete to the surrounding backend; a missing method is a loud refusal. */
  async #localDelete (target, expected, signal, sandboxPolicy) {
    if (typeof this.base?.deleteFile === 'function') {
      return await this.base.deleteFile(target, expected, signal, sandboxPolicy)
    }
    throw new FsError(`cannot delete "${displayOf(target)}": the local filesystem backend does not implement deleteFile()`, 'FS_IO_ERROR')
  }

  /** Hand a local-to-local move to the surrounding backend; a missing method is a loud refusal. */
  async #localMove (source, destination, options, signal, sandboxPolicy) {
    if (typeof this.base?.moveFile === 'function') {
      return await this.base.moveFile(source, destination, options, signal, sandboxPolicy)
    }
    throw new FsError(`cannot move "${displayOf(source)}": the local filesystem backend does not implement moveFile()`, 'FS_IO_ERROR')
  }

  /**
   * Publish content atomically: stage a sibling temp file, then rename it over
   * the target, so readers see the old or new file, never a partial write. Takes
   * bytes so the caller's encoding (e.g. UTF-16) is preserved.
   */
  async #publish (parts, buffer, mode) {
    const parent = remoteDirname(parts.remotePath)
    const token = randomBytes(8).toString('hex')
    const stagingDir = joinRemote(parent, `.dsh-tmp-${token}`)
    const stagingFile = joinRemote(stagingDir, remoteBasename(parts.remotePath))
    const journal = this.engine?.operations
    const record = journal?.begin?.({ kind: 'replace', target: parts.displayPath })
    let failure
    try {
      await this.engine.withSftp(parts.alias, async (sftp) => {
        // Rename is safe against a symlinked final component, but an intermediate
        // directory link would steer staging outside the fence: check the real
        // path first. Host temp counts as a root for the same reason as the mount fence.
        await assertFencedRealpath(sftp, parts.alias, parts.remotePath, writeFenceRoots(this.roots, parts))
        await mkdirp(sftp, stagingDir, parts.displayPath)
        let handle
        try {
          const dirFailure = await chmodStrict(sftp, stagingDir, 0o700)
          if (dirFailure !== null) this.#noteChmodFailure(parts, stagingDir, dirFailure)
          handle = await openHandle(sftp, stagingFile, 'wx', parts.displayPath, DEFAULT_REMOTE_FILE_MODE)
          await writeHandle(sftp, handle, buffer, parts.displayPath)
          await closeHandle(sftp, handle)
          handle = undefined
          // Always chmod the staging file: `open` mode is subject to the server's
          // umask, and the answer must be the same on every server.
          const fileFailure = await chmodStrict(sftp, stagingFile, mode ?? DEFAULT_REMOTE_FILE_MODE)
          if (fileFailure !== null) this.#noteChmodFailure(parts, stagingFile, fileFailure)
          await publishRename(sftp, stagingFile, parts.remotePath, true)
        } catch (error) {
          if (handle !== undefined) await closeHandle(sftp, handle).catch(() => {})
          await removeStrict(sftp, stagingDir).catch(() => {})
          throw wrap(error, 'write', parts.displayPath)
        }
        await removeStrict(sftp, stagingDir).catch(() => {})
      }, { kind: 'write' })
    } catch (error) {
      failure = error
      throw error
    } finally {
      if (record !== undefined) {
        journal?.settle?.(record, failure === undefined ? 'committed' : operationOutcomeFor(failure), failure)
      }
      // Any outcome may change the target or parent shape (including a failed
      // fallback publish); forget both unconditionally.
      this.invalidateRemote(parts.alias, parts.remotePath)
    }
  }
}

/** The caller-facing display path of a target. */
function displayOf (target) {
  if (typeof target === 'string') return target
  return String(target?.displayPath ?? target?.targetKey ?? '')
}

/**
 * Listing order: directories first, then names. Case-insensitive with a
 * case-sensitive tie-break so the order is total, and compared by code unit
 * (never `localeCompare`, which is ICU-dependent) so truncation cuts agree.
 */
export function compareEntries (left, right) {
  const leftDir = left?.type === 'directory'
  const rightDir = right?.type === 'directory'
  if (leftDir !== rightDir) return leftDir ? -1 : 1
  const a = String(left?.name ?? '')
  const b = String(right?.name ?? '')
  const foldedLeft = a.toLowerCase()
  const foldedRight = b.toLowerCase()
  if (foldedLeft < foldedRight) return -1
  if (foldedLeft > foldedRight) return 1
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

/**
 * Parse one `ssh://` spelling into the parts every remote operation routes on;
 * module-level because the builtin-fs bridge classifies the same spellings.
 * @throws {FsError} `FS_NOT_FOUND` when the spelling is not a remote target.
 */
export function remotePartsOf (path) {
  // Repair doubled spellings from the builtin-fs bridge and fs seam.
  const parsed = parseRemotePath(unfoldRemoteSpelling(path))
  if (parsed === undefined) throw new FsError(`not a remote path: ${JSON.stringify(path)}`, 'FS_NOT_FOUND')
  const displayPath = formatRemotePath(parsed.alias, parsed.remotePath)
  return {
    ...parsed,
    displayPath,
    targetKey: displayPath,
    workspacePath: `${'ssh'}://${parsed.alias}${rootOf(parsed.remotePath)}`,
  }
}

/**
 * Whether a remote target lies inside one of the registered remote roots.
 * @returns {boolean} true when a root on the same host contains the target.
 */
export function isWithinRemoteRoots (roots, parts) {
  for (const root of roots) {
    const parsed = parseRemotePath(root)
    if (parsed === undefined || parsed.alias !== parts.alias) continue
    if (parts.remotePath === parsed.remotePath || parts.remotePath.startsWith(parsed.remotePath === '/' ? '/' : `${parsed.remotePath}/`)) return true
  }
  return false
}

/**
 * The root set a write fence consults: every served root plus the host's `/tmp`,
 * matching the local `writableRoots(policy)` which lists a constant `/tmp`.
 * Widening is lexical (no round trip) and only for a host already served by this
 * deployment: a host with no mounted root stays unreachable even under
 * `danger-full-access`.
 */
export function writeFenceRoots (roots, parts) {
  let servesHost = false
  for (const root of roots) {
    const parsed = parseRemotePath(root)
    if (parsed !== undefined && parsed.alias === parts.alias) { servesHost = true; break }
  }
  if (!servesHost) return roots
  const spelling = formatRemotePath(parts.alias, '/tmp')
  if (roots.has(spelling)) return roots
  const widened = new Set(roots)
  widened.add(spelling)
  return widened
}

/**
 * Enforce the remote write fence.
 *
 * @throws {FsError} `FS_OUTSIDE_WORKSPACE` when no root covers the target.
 */
export function assertWithinRemoteRoots (roots, parts) {
  if (isWithinRemoteRoots(roots, parts)) return
  // Not `FS_SANDBOX_DENIED`: the host would rewrite it into an escalation hint,
  // but raising permissions cannot mount a directory.
  throw new FsError(
    `cannot write "${parts.displayPath}": outside every mounted remote workspace (mount it first with ssh_workspace_mount)`,
    'FS_OUTSIDE_WORKSPACE',
  )
}

/**
 * Enforce the remote fence against the filesystem's real shape: lexical checks
 * cannot see symlinks, so an existing intermediate dir (or the leaf for
 * writes) must `realpath` inside a same-alias root. Roots resolve the same way.
 * Nonexistent paths are fine; an unresolved existing component raises
 * `FS_NOT_FOUND`.
 * @param {boolean} [options.includeLeaf] - resolve the target itself too (default true); false starts at the parent.
 * @param {string} [options.verb] - word for the error message (default 'write').
 * @throws {FsError} `FS_OUTSIDE_WORKSPACE` on escape, `FS_NOT_FOUND` when unresolved.
 */
export async function assertFencedRealpath (sftp, alias, remotePath, roots, options = {}) {
  const displayPath = formatRemotePath(alias, remotePath)
  const verb = typeof options.verb === 'string' && options.verb !== '' ? options.verb : 'write'
  // A resolved escape is the mount fence catching a link, not a sandbox-policy
  // denial: `FS_OUTSIDE_WORKSPACE` keeps the message accurate.
  const denied = (reason) => new FsError(`cannot ${verb} "${displayPath}": ${reason}`, 'FS_OUTSIDE_WORKSPACE')
  const candidates = []
  for (const root of roots) {
    const parsed = parseRemotePath(root)
    if (parsed === undefined || parsed.alias !== alias) continue
    const base = parsed.remotePath
    if (remotePath === base || remotePath.startsWith(base === '/' ? '/' : `${base}/`)) candidates.push(base)
  }
  if (candidates.length === 0) {
    throw denied('outside every mounted remote workspace (mount it first with ssh_workspace_mount)')
  }
  const resolvedRoots = []
  for (const candidate of candidates) {
    const resolved = options.rootCache instanceof Map
      ? await cachedRootRealpath(options.rootCache, alias, candidate, () => realpathOrNull(sftp, candidate))
      : await realpathOrNull(sftp, candidate)
    resolvedRoots.push(resolved ?? candidate)
  }
  const insideResolvedRoots = (resolved) => resolvedRoots.some(root => resolved === root || resolved.startsWith(root === '/' ? '/' : `${root}/`))
  const start = options.includeLeaf === false ? remoteDirname(remotePath) : normalizeRemotePath(remotePath)
  if (verb === 'read' && options.includeLeaf !== false) {
    // Existing read targets resolve in one realpath round trip; the ancestor
    // walk below remains the fallback for a target that does not exist yet.
    let resolved
    try {
      resolved = await realpathStrict(sftp, start)
    } catch (error) {
      if (fsCodeOf(error) !== 'FS_NOT_FOUND') {
        throw new FsError(`cannot ${verb} "${displayPath}": not found`, 'FS_NOT_FOUND', { cause: error })
      }
      resolved = null
    }
    if (resolved !== null) {
      if (!insideResolvedRoots(resolved)) throw denied('a symbolic link resolves outside every mounted remote workspace')
      return
    }
  }
  const anchor = await deepestExistingAncestor(sftp, start)
  if (anchor === null) {
    // Nothing exists along the path. A delete is a no-op; a write will create
    // missing levels, which cannot pass through a link that is not there.
    if (options.includeLeaf === false) return
    throw new FsError(`cannot ${verb} "${displayPath}": not found`, 'FS_NOT_FOUND')
  }
  let anchorReal
  try {
    anchorReal = await realpathStrict(sftp, anchor)
  } catch (error) {
    throw new FsError(`cannot ${verb} "${displayPath}": not found`, 'FS_NOT_FOUND', { cause: error })
  }
  if (!insideResolvedRoots(anchorReal)) {
    throw denied('a symbolic link resolves outside every mounted remote workspace')
  }
}

/** The remote root prefix of a path (`/a/b` → `/a`). */
function rootOf (remotePath) {
  const normalized = normalizeRemotePath(remotePath)
  const segments = normalized.split('/').filter(segment => segment !== '')
  return segments.length === 0 ? '/' : `/${segments[0]}`
}

/** Canonicalize a workspace path spelling. */
function normalizeWorkspace (path) {
  // A doubled spelling from the Host folds to its innermost target before it
  // becomes a root identity; otherwise the same directory would be registered
  // under two spellings and the fence would disagree with the mount list.
  const parsed = parseRemotePath(unfoldRemoteSpelling(path))
  if (parsed === undefined) return String(path)
  return formatRemotePath(parsed.alias, parsed.remotePath)
}

/**
 * The remote spelling a bare path-resolution call operates on: a relative name
 * extends the cwd's remote path, a bare absolute name addresses the remote
 * host's root. Used by resolve/lstat and the workspace-file preview for `@`
 * mentions.
 * @param {string} path - the caller's path.
 * @param {string | undefined} cwd - the caller's base; remote when taken.
 */
function remoteSourceOf (path, cwd) {
  // Repair a doubled `ssh://` spelling produced by the Host's browser-side path
  // helper joining a Session directory to a path it does not consider absolute.
  const spelling = unfoldRemoteSpelling(path)
  if (isRemotePath(spelling)) return spelling
  if (typeof spelling === 'string' && spelling.startsWith('/')) {
    const parsed = parseRemotePath(cwd)
    if (parsed !== undefined) return formatRemotePath(parsed.alias, spelling)
  }
  return joinRemote(cwd, spelling)
}

/** Join a POSIX path, tolerating a missing or remote base. */
function joinRemote (base, name) {
  if (isRemotePath(name)) return name
  if (name.startsWith('/')) return name
  let alias
  let directory
  if (typeof base === 'string' && base !== '') {
    const parsed = parseRemotePath(base)
    if (parsed !== undefined) {
      alias = parsed.alias
      directory = parsed.remotePath
    } else {
      directory = base
    }
  }
  const joined = normalizeRemotePath(`${directory ?? '/'}/${name}`)
  return alias === undefined ? joined : formatRemotePath(alias, joined)
}

/** Decode strict UTF-8, raising the seam's not-text error. */
function decodeUtf8 (buffer, verb, displayPath) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    throw new FsError(`cannot ${verb} "${displayPath}": invalid UTF-8 text`, 'FS_NOT_TEXT')
  }
}

/** Incremental strict-UTF-8 decode; `undefined` chunk flushes the decoder. */
function decodeUtf8Stream (decoder, chunk, verb, displayPath) {
  try {
    return chunk === undefined ? decoder.decode() : decoder.decode(chunk, { stream: true })
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    throw new FsError(`cannot ${verb} "${displayPath}": invalid UTF-8 text`, 'FS_NOT_TEXT')
  }
}

/** Collapse CRLF to LF — the canonical in-memory form. */
function normalizeLineEndings (content) {
  return content.replaceAll('\r\n', '\n')
}

/** Detect a file's dominant line-ending style. */
function detectLineEndings (raw) {
  const sample = raw.slice(0, 4096)
  const crlf = sample.split('\r\n').length - 1
  return crlf > sample.split('\n').length - 1 - crlf ? 'CRLF' : 'LF'
}

/** Convert LF-normalized content back to the original style. */
function restoreLineEndings (content, lineEndings) {
  return lineEndings === 'LF' ? content : normalizeLineEndings(content).split('\n').join('\r\n')
}

/** Count non-overlapping occurrences of `needle`. */
function countOccurrences (content, needle) {
  let count = 0
  let index = 0
  while (true) {
    const found = content.indexOf(needle, index)
    if (found === -1) return count
    count += 1
    index = found + needle.length
  }
}

/** Apply one literal search/replace over LF-normalized content. */
function applyLiteralEdit (content, oldString, newString, replaceAll, displayPath) {
  const oldNorm = normalizeLineEndings(oldString ?? '')
  if (oldNorm.length === 0) throw new FsError('old_string must be a non-empty string', 'FS_EDIT_NOT_FOUND')
  const newNorm = normalizeLineEndings(newString ?? '')
  const replacements = countOccurrences(content, oldNorm)
  if (replacements === 0) throw new FsError(`old_string was not found in "${displayPath}"`, 'FS_EDIT_NOT_FOUND')
  if (replaceAll !== true && replacements > 1) {
    throw new FsError(`old_string matched ${replacements} times in "${displayPath}"; provide a more specific old_string or set replace_all to true`, 'FS_AMBIGUOUS_EDIT')
  }
  return { content: content.split(oldNorm).join(newNorm), replacements }
}

/**
 * Apply parsed hunks to LF-normalized text; an unmatched hunk is the seam's
 * structured `FS_PATCH_MISMATCH`, naming the hunk line and match stage.
 */
function patchTextOrThrow (displayPath, before, hunks) {
  const result = applyPatchHunks(before, hunks)
  if (result.ok) return result.after
  throw new FsError(
    `cannot patch "${displayPath}": hunk at patch line ${result.failure.hunkLineNumber} (${result.failure.stage}) does not match`,
    'FS_PATCH_MISMATCH',
  )
}

/** Apply a move's optional hunks; an omitted or empty list moves the text verbatim. */
function moveTextOrThrow (displayPath, before, hunks) {
  if (!Array.isArray(hunks) || hunks.length === 0) return before
  return patchTextOrThrow(displayPath, before, hunks)
}

/** A move between the host world and a remote workspace: the transfer tool owns it. */
function crossWorldMoveError (sourceDisplay, destDisplay) {
  return new FsError(
    `cannot move "${sourceDisplay}" to "${destDisplay}": moving between the host and a remote workspace is not supported here; use ssh_workspace_transfer`,
    'FS_IO_ERROR',
  )
}

/** The seam code a failed source removal reports: only the two denials keep their identity. */
function moveSourceFailureCode (error) {
  const code = typeof error?.code === 'string' ? error.code : fsCodeOf(error)
  if (code === 'FS_SANDBOX_DENIED' || code === 'FS_PERMISSION_DENIED') return code
  return 'FS_IO_ERROR'
}

// --- promisified SFTP primitives ------------------------------------------
// Callbacks are adapted here so FsError handling stays out of call sites.

/** Stat following symlinks; null when absent. */
async function statOrNull (sftp, path) {
  try {
    return await withSftpTimeout(sftp, 'stat', path, done => sftp.stat(path, done))
  } catch (error) {
    if (error?.code === 'SFTP_TIMEOUT') throw wrap(error, 'stat', path)
    if (fsCodeOf(error) === 'FS_NOT_FOUND') return null
    throw error
  }
}

/** Stat without following the final symlink; null when absent. */
async function lstatOrNull (sftp, path) {
  try {
    return await withSftpTimeout(sftp, 'lstat', path, done => sftp.lstat(path, done))
  } catch (error) {
    if (error?.code === 'SFTP_TIMEOUT') throw wrap(error, 'lstat', path)
    if (fsCodeOf(error) === 'FS_NOT_FOUND') return null
    throw error
  }
}

/**
 * Refuse a staging/sidecar path that is a symlink or non-file. Deterministic
 * upload names are predictable enough to pre-create as links; checking before
 * the open is the available defence (the check/open race remains).
 */
export async function sftpAssertRegularOrAbsent (sftp, path, displayPath = path) {
  const info = await lstatOrNull(sftp, path)
  if (info === null) return null
  if (typeof info.isSymbolicLink === 'function' && info.isSymbolicLink()) {
    throw new FsError(`refusing to use "${displayPath}": it is a symbolic link`, 'FS_CONFLICT')
  }
  if (typeof info.isFile === 'function' && !info.isFile()) {
    throw new FsError(`refusing to use "${displayPath}": not a regular file`, 'FS_CONFLICT')
  }
  return info
}

/** `realpath`; any failure means the caller cannot trust the spelling. */
async function realpathStrict (sftp, path) {
  try {
    const resolved = await withSftpTimeout(sftp, 'realpath', path, done => sftp.realpath(path, done))
    if (typeof resolved !== 'string' || resolved === '') throw new Error(`realpath returned no path for ${path}`)
    return resolved
  } catch (error) {
    if (error?.code === 'SFTP_TIMEOUT') throw wrap(error, 'realpath', path)
    throw error
  }
}

/** `realpath`, or null when the server cannot resolve the path. */
async function realpathOrNull (sftp, path) {
  try {
    const resolved = await withSftpTimeout(sftp, 'realpath', path, done => sftp.realpath(path, done))
    return typeof resolved === 'string' && resolved !== '' ? resolved : null
  } catch (error) {
    if (error?.code === 'SFTP_TIMEOUT') throw wrap(error, 'realpath', path)
    return null
  }
}

/**
 * The deepest existing path at or above `remotePath`, or null when even the
 * root cannot be observed.
 * @returns {Promise<string | null>} the anchor, or null.
 */
async function deepestExistingAncestor (sftp, remotePath) {
  let current = normalizeRemotePath(remotePath)
  while (true) {
    if (await lstatOrNull(sftp, current) !== null) return current
    if (current === '/') return null
    current = remoteDirname(current)
  }
}

/** List one directory's raw entries. */
async function readdir (sftp, path, displayPath) {
  try {
    const list = await withSftpTimeout(sftp, 'readdir', displayPath, done => sftp.readdir(path, done))
    return list ?? []
  } catch (error) {
    throw wrap(error, 'list', displayPath)
  }
}

/** Open a remote file handle, mapping failures to typed errors. */
async function openHandle (sftp, path, flags, displayPath, mode) {
  try {
    return await withSftpTimeout(sftp, 'open', displayPath, done => {
      if (mode === undefined) sftp.open(path, flags, done)
      else sftp.open(path, flags, { mode }, done)
    })
  } catch (error) {
    throw wrap(error, 'open', displayPath)
  }
}

/** Close a handle, swallowing close-time errors (the operation already ended). */
async function closeHandle (sftp, handle) {
  if (handle === undefined || handle === null) return
  // A close that never answers must not hang the caller; the original
  // contract swallows close-time failures, and a timeout is one of them.
  try {
    await withSftpTimeout(sftp, 'close', undefined, done => sftp.close(handle, done))
  } catch { /* close is best-effort after the operation already settled */ }
}

/**
 * The windowed reader with this module's error mapping. `fs-shim.js` drives
 * the SFTP primitives directly, so this stays exported and names path and verb.
 * @param {any} sftp - the SFTP channel.
 * @param {any} handle - the open file handle.
 * @param {number} offset - starting byte.
 * @param {number | undefined} length - byte cap, or undefined for the whole file.
 * @param {string} displayPath - caller-facing path.
 * @returns {Promise<Buffer>} the bytes read.
 */
async function sftpReadHandle (sftp, handle, offset, length, displayPath) {
  return await readHandle(sftp, handle, offset, length, displayPath, readError)
}

/** Write a whole buffer to an open handle. */
async function writeHandle (sftp, handle, buffer, displayPath, startAt = 0) {
  // `startAt` makes uploads resumable: without it an appended tail overwrote the
  // already-uploaded prefix.
  const base = Number.isFinite(startAt) && startAt > 0 ? startAt : 0
  let position = 0
  while (position < buffer.length) {
    const length = Math.min(CHUNK_BYTES, buffer.length - position)
    let written
    try {
      await withSftpTimeout(sftp, 'write', displayPath, done => {
        sftp.write(handle, buffer, position, length, base + position, (error) => {
          if (error !== undefined && error !== null) done(error)
          else done(null, length)
        })
      })
      written = length
    } catch (error) {
      throw wrap(error, 'write', displayPath)
    }
    position += written
  }
}

/** Read one chunk from a handle at `position`; empty at end of file. */
async function readChunk (sftp, handle, position, length, displayPath) {
  const buffer = Buffer.allocUnsafe(length)
  try {
    const read = await withSftpTimeout(sftp, 'read', displayPath, done => {
      sftp.read(handle, buffer, 0, length, position, (error, bytes) => {
        if (error !== undefined && error !== null) done(error)
        else done(null, bytes)
      })
    })
    return buffer.subarray(0, read ?? 0)
  } catch (error) {
    throw wrap(error, 'read', displayPath)
  }
}

/** Create a directory (single level), ignoring an existing one. */
async function mkdirStrict (sftp, path, displayPath, mode) {
  try {
    await withSftpTimeout(sftp, 'mkdir', displayPath, done => {
      const callback = (error) => {
        if (error === undefined || error === null) {
          done(null)
          return
        }
        // Already exists is success for our purposes.
        if (error.code === 4 && /exists/iu.test(error.message ?? '')) {
          done(null)
          return
        }
        done(wrap(error, 'mkdir', displayPath))
      }
      if (mode === undefined) sftp.mkdir(path, callback)
      else sftp.mkdir(path, { mode }, callback)
    })
  } catch (error) {
    throw wrap(error, 'mkdir', displayPath)
  }
}

/** Create a directory chain, tolerating existing intermediate levels. */
async function mkdirp (sftp, path, displayPath, mode) {
  const normalized = normalizeRemotePath(path)
  if (normalized === '/') return
  const segments = normalized.split('/').filter(segment => segment !== '')
  let current = ''
  let depth = 0
  for (const segment of segments) {
    current += `/${segment}`
    depth += 1
    if (depth > MAX_MKDIR_DEPTH) throw new FsError(`cannot create "${displayPath}": path is nested more than ${MAX_MKDIR_DEPTH} levels`, 'FS_IO_ERROR')
    const existing = await statOrNull(sftp, current)
    if (existing !== null) {
      if (typeOf(existing) !== 'directory') throw new FsError(`cannot create "${displayPath}": "${current}" is not a directory`, 'FS_NOT_DIRECTORY')
      continue
    }
    await mkdirStrict(sftp, current, displayPath, mode)
  }
}

/** Rename, mapping failures to a typed error. */
async function renameStrict (sftp, from, to) {
  try {
    await withSftpTimeout(sftp, 'rename', to, done => sftp.rename(from, to, done))
  } catch (error) {
    if (error?.code === 'SFTP_TIMEOUT') throw wrap(error, 'rename', to)
    throw error
  }
}

/**
 * Publish a staged file over its destination. Plain SFTP `rename` fails when
 * the destination exists on OpenSSH, so overwrite needs
 * `posix-rename@openssh.com`. Without it, move the destination to a unique
 * backup first, then rename the staged file in; if the second rename fails,
 * restore the backup and report the preserved path rather than losing both.
 * @param {boolean} replace - whether the destination may already exist.
 * @throws {Error} when no strategy publishes the file.
 */
async function publishRename (sftp, from, to, replace) {
  const extensions = sftp?._extensions
  const supportsPosixRename = typeof sftp.ext_openssh_rename === 'function'
    && extensions !== undefined
    && extensions['posix-rename@openssh.com'] !== undefined
  if (supportsPosixRename) {
    try {
      await withSftpTimeout(sftp, 'rename', to, done => sftp.ext_openssh_rename(from, to, done))
    } catch (error) {
      if (error?.code === 'SFTP_TIMEOUT') throw wrap(error, 'rename', to)
      throw error
    }
    return
  }
  try {
    await renameStrict(sftp, from, to)
    return
  } catch (error) {
    if (!replace) throw error
    // Only take the fallback when the destination is PROVEN to exist: a dead
    // connection or permission error is not a blocking destination.
    const existing = await statOrNull(sftp, to)
    if (existing === null) throw error
    const backup = `${to}.dsh-bak-${randomBytes(6).toString('hex')}`
    await renameStrict(sftp, to, backup)
    try {
      await renameStrict(sftp, from, to)
    } catch (publishError) {
      try {
        await renameStrict(sftp, backup, to)
      } catch (restoreError) {
        const failure = new Error(
          `${publishError instanceof Error ? publishError.message : String(publishError)}; ` +
          `the previous file is preserved at "${backup}" but could not be restored: ` +
          `${restoreError instanceof Error ? restoreError.message : String(restoreError)}`,
        )
        failure.cause = publishError
        throw failure
      }
      throw publishError
    }
    await unlinkOrNull(sftp, backup)
  }
}

/**
 * Remove one remote file, treating "not there" as success. Cleanup runs in a
 * `finally` and must not mask the failure already being reported.
 */
async function unlinkOrNull (sftp, path) {
  try {
    await withSftpTimeout(sftp, 'unlink', path, done => sftp.unlink(path, done))
    return true
  } catch (error) {
    // A timeout is reported as "not removed" (false), never as "already
    // absent"; the cleanup caller already distinguishes the two.
    return false
  }
}

/** Remove one remote file, mapping any failure to a typed error (never silent). */
async function unlinkStrict (sftp, path, displayPath, verb) {
  try {
    await withSftpTimeout(sftp, 'unlink', path, done => sftp.unlink(path, done))
  } catch (error) {
    throw wrap(error, verb, displayPath)
  }
}

/** chmod that reports a refusal instead of silently accepting it. */
async function chmodStrict (sftp, path, mode) {
  if (typeof sftp.chmod !== 'function') return new Error('the server has no chmod extension')
  try {
    await withSftpTimeout(sftp, 'chmod', path, done => sftp.chmod(path, mode, done))
    return null
  } catch (error) {
    // The caller decides what a refusal means; losing bytes over chmod is
    // never right.
    return error?.code === 'SFTP_TIMEOUT' ? wrap(error, 'chmod', path) : error
  }
}

/** Best-effort recursive removal of a staging directory. */
async function removeStrict (sftp, path) {
  let entries
  try {
    entries = await withSftpTimeout(sftp, 'readdir', path, done => sftp.readdir(path, done))
  } catch (error) {
    throw wrap(error, 'remove', path)
  }
  const files = (entries ?? []).filter(entry => {
    if (typeof entry.attrs?.isDirectory === 'function' && entry.attrs.isDirectory()) return false
    return true
  })
  for (const file of files) {
    try {
      await withSftpTimeout(sftp, 'unlink', path, done => sftp.unlink(`${path}/${file.filename}`, done))
    } catch (error) {
      throw wrap(error, 'remove', path)
    }
  }
  try {
    await withSftpTimeout(sftp, 'rmdir', path, done => sftp.rmdir(path, done))
  } catch (error) {
    throw wrap(error, 'remove', path)
  }
}

export { normalizeRemotePath, formatRemotePath, remoteDirname, remoteBasename, isRemotePath }

// Exported because the HTTP text routes need the same codec the seam applies:
// a different line-ending/BOM rule on read vs edit corrupts a save.
export { applyLiteralEdit, decodeUtf8, detectLineEndings, normalizeLineEndings, restoreLineEndings }

// Export the SFTP primitives for the builtin-fs bridge (`fs-shim.js`) and
// `publishRename` so the atomic-replace fallback can be driven directly in tests.
export {
  closeHandle as sftpCloseHandle,
  lstatOrNull as sftpLstatOrNull,
  mkdirp as sftpMkdirp,
  mkdirStrict as sftpMkdirStrict,
  openHandle as sftpOpenHandle,
  publishRename as sftpPublishRename,
  readdir as sftpReaddir,
  realpathStrict as sftpRealpathStrict,
  renameStrict as sftpRenameStrict,
  sftpReadHandle,
  statOrNull as sftpStatOrNull,
  unlinkOrNull as sftpUnlinkOrNull,
  writeHandle as sftpWriteHandle,
}
