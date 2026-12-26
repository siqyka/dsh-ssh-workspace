/**
 * Bridge the Host's `workspaceFiles` Remote service for `ssh://` locations.
 *
 * The sidebar's native file tree (and `dsh-resource://file/session/...` readers)
 * call `ctx.remote.workspaceFiles.list/stat/read/readBytes/changes` with
 * `location = { path }` taken from the Session's `workingDirectory`. For a remote
 * Session that `path` is `ssh://<alias>/<abs>`. Upstream's `WorkspaceFiles`
 * authorizes locations with a local/exec-host `assertAbsolutePath` that checks
 * `/`, `\\` and drive letters only, so `ssh://` locations are refused with
 * `gateway/bad-request` ("path must be an absolute path") before `ctx.fs` is ever
 * consulted.
 *
 * This is a capability bridge, not an upstream workaround, so it lives under
 * `src/fs/` rather than `src/patch/` (outside the `patch-*` upstream contract
 * table). It wraps only own properties on the live `workspaceFiles` instance and
 * delegates to the original prototype methods (bound to the original receiver)
 * for every non-`ssh://` location.
 *
 * Wire compatibility notes (pinned by `typert.host.js` output schemas):
 *
 * - `list` entries carry `type` in `'file' | 'directory' | 'other'` (symlinks
 *   report their destination type, never `'symlink'`).
 * - `stat`/`read`/`readBytes` return `absolutePath` as the canonical `ssh://`
 *   spelling and `version` as a string, so `changes` frames with the same
 *   `absolutePath` match what the client opened.
 * - `changes` yields `{ kind: 'ready' }` then `{ kind: 'change', change }`
 *   frames. Watch setup/transport failures are reported with code
 *   `workspace-file/watch-unsupported`, which the sidebar treats as "watching
 *   unsupported, list still works" instead of failing the row.
 *
 * @module @shiqyka/dsh-ssh-workspace/workspace-files
 */

import { posix as posixPath } from 'node:path'
import { formatRemotePath, isRemotePath, normalizeRemotePath, parseRemotePath, unfoldRemoteSpelling } from '../core/protocol.js'
import { requirePeer } from '../core/peers.js'

/** Seam id recorded through `installSeam`. */
export const WORKSPACE_FILES_SEAM = 'PATCH-workspace-files'

const BRIDGE = Symbol.for('dsh-ssh-workspace.workspace-files-bridge')

const DEFAULT_CONFIG = Object.freeze({
  maxBytes: 2 * 1024 * 1024,
  maxFileBytes: 32 * 1024 * 1024,
  maxLines: 5000,
  maxEntries: 2000,
})

let probedRemoteError = false
let RemoteErrorClass = null

/** @param {string} code @param {string} message @param {object} [details] @param {object} [options] */
function workspaceError (code, message, details = {}, options) {
  if (!probedRemoteError) {
    probedRemoteError = true
    try {
      const loaded = requirePeer('@deepseek-ai/dsh-typert-protocol')
      if (typeof loaded?.RemoteError === 'function') RemoteErrorClass = loaded.RemoteError
    } catch {
      // Bare checkouts and peer-stub trees do not ship dsh-typert-protocol.
      // The structural fallback below still satisfies the Gateway's
      // `remoteErrorOf()` (`isDSHRemoteError === true`), so codes cross intact.
    }
  }
  if (RemoteErrorClass !== null) return new RemoteErrorClass(code, message, details, options)
  const error = new Error(message, options)
  error.name = 'RemoteError'
  error.code = code
  error.details = details
  error.isDSHRemoteError = true
  return error
}

function capOf (service, key) {
  const value = service?.config?.[key]
  return Number.isSafeInteger(value) && value >= 1 ? value : DEFAULT_CONFIG[key]
}

function integerAtLeast (value, min, name) {
  if (!Number.isSafeInteger(value) || value < min) {
    throw workspaceError('gateway/bad-request', `${name} must be a safe integer of at least ${min}`)
  }
  return value
}

/**
 * Return the unfolded `ssh://` location path, or `undefined` for local/other
 * locations that must pass through to the original method untouched.
 * @param {object} location
 */
export function remoteLocationPath (location) {
  if (location === null || typeof location !== 'object' || typeof location.path !== 'string') return undefined
  const unfolded = unfoldRemoteSpelling(location.path)
  return isRemotePath(unfolded) ? unfolded : undefined
}

function parseRemoteSpelling (rawPath) {
  let parsed
  try {
    parsed = parseRemotePath(unfoldRemoteSpelling(rawPath))
  } catch (cause) {
    throw workspaceError('gateway/bad-request', `invalid ssh:// location path: ${String(cause?.message ?? cause)}`, {}, { cause })
  }
  if (parsed === undefined) throw workspaceError('gateway/bad-request', 'path must be a remote ssh:// path', { path: rawPath })
  return {
    alias: parsed.alias,
    remotePath: normalizeRemotePath(parsed.remotePath),
    sshPath: formatRemotePath(parsed.alias, parsed.remotePath),
  }
}

function relativeUnderRoot (root, target) {
  if (root === '/') return target.replace(/^\/+/u, '')
  if (target === root) return ''
  return target.slice(root.length).replace(/^\/+/u, '')
}

function underRoot (root, target) {
  return target === root || target.startsWith(root === '/' ? '/' : `${root}/`)
}

/**
 * Remote workspace roots of one Session that belong to `alias`. The Host's
 * `workspaceFileScope.roots` carries each `ssh://` workspace root verbatim in
 * `rootDir` (its `host` binding is local because SSH mounts ride on `ctx.fs`);
 * the Session cwd is only consulted when no matching root was in `roots`.
 */
export function remoteRootsForAlias (ctx, scope, alias) {
  const found = new Set()
  const addRoot = (candidate) => {
    if (typeof candidate !== 'string' || candidate === '') return
    const unfolded = unfoldRemoteSpelling(candidate)
    if (!isRemotePath(unfolded)) return
    try {
      const parsed = parseRemotePath(unfolded)
      if (parsed !== undefined && parsed.alias === alias) found.add(normalizeRemotePath(parsed.remotePath))
    } catch {
      // Malformed roots cannot authorize anything.
    }
  }
  const scopeRoots = Array.isArray(scope?.roots) ? scope.roots : []
  for (const binding of scopeRoots) addRoot(binding?.rootDir)
  if (found.size === 0 && typeof scope?.sessionId === 'string') {
    try {
      const session = ctx?.sessions?.get?.(scope.sessionId) ?? ctx?.get?.('sessions')?.get?.(scope.sessionId)
      addRoot(session?.header?.cwd)
      const live = ctx?.get?.('workingDirectory')?.get?.(session)
      addRoot(live)
    } catch {
      // Session projection unreadable: leave roots empty (fail closed).
    }
  }
  return [...found]
}

/** Authorize one remote `location` (or `rawPath`) against the Session's roots. */
export function authorizeRemoteWorkspacePath (ctx, scope, location, rawPath = location?.path) {
  if (location?.hostId !== undefined) {
    if (typeof location.hostId !== 'string' || location.hostId.length === 0 || location.hostId.includes('\0')) {
      throw workspaceError('gateway/bad-request', 'hostId must be a non-empty string when provided')
    }
    throw workspaceError('workspace-file/host-not-authorized', `ssh:// locations cannot use execution host "${location.hostId}"`, { host: location.hostId })
  }
  const target = parseRemoteSpelling(rawPath)
  const roots = remoteRootsForAlias(ctx, scope, target.alias)
  const matched = roots.filter(root => underRoot(root, target.remotePath)).sort((a, b) => b.length - a.length)
  if (matched.length === 0) {
    throw workspaceError('workspace-file/outside-workspace', `"${rawPath}" is outside the Session's authorized roots on host "${target.alias}"`, { path: rawPath })
  }
  return { ...target, root: matched[0], relative: relativeUnderRoot(matched[0], target.remotePath) }
}

function hasFsCode (error, code) {
  return typeof error === 'object' && error !== null && error.code === code
}

/** Translate `ctx.fs` error codes into `workspaceFiles` RemoteError codes. */
function rethrowAsWorkspaceError (error, path, limit) {
  if (error?.isDSHRemoteError === true) throw error
  if (hasFsCode(error, 'FS_NOT_FOUND')) throw workspaceError('workspace-file/not-found', `no entry at "${path}"`, { path }, { cause: error })
  if (hasFsCode(error, 'FS_NOT_TEXT')) throw workspaceError('workspace-file/not-text', `"${path}" is not a text file`, { path }, { cause: error })
  if (hasFsCode(error, 'FS_NOT_REGULAR_FILE')) throw workspaceError('workspace-file/not-regular-file', `"${path}" is not a regular file`, { path }, { cause: error })
  if (hasFsCode(error, 'FS_TOO_LARGE')) throw workspaceError('workspace-file/too-large', `"${path}" exceeds the ${String(limit)} byte cap`, { path, limit }, { cause: error })
  throw error
}

async function guardedFs (path, limit, run) {
  try {
    return await run()
  } catch (error) {
    rethrowAsWorkspaceError(error, path, limit)
  }
}

async function locateRemoteFile (fs, auth, signal) {
  const path = auth.sshPath
  const entry = await guardedFs(path, undefined, () => fs.lstat(path, undefined, signal))
  if (entry === undefined || entry === null) throw workspaceError('workspace-file/not-found', `no entry at "${path}"`, { path })
  if (entry.type !== 'file') throw workspaceError('workspace-file/not-regular-file', `"${path}" is a ${String(entry.type)}`, { path, kind: entry.type })
  const target = await guardedFs(path, undefined, () => fs.resolve(path, { signal }))
  const info = await guardedFs(path, undefined, () => fs.stat(target, signal))
  if (info === undefined || info === null) throw workspaceError('workspace-file/not-found', `no entry at "${path}"`, { path })
  if (info.type !== 'file') throw workspaceError('workspace-file/not-regular-file', `"${path}" is a ${String(info.type)}`, { path, kind: info.type })
  return { target, info }
}

function resolvePage (service, range = {}) {
  const maxLines = capOf(service, 'maxLines')
  const offset = range.offset === undefined ? 1 : integerAtLeast(range.offset, 1, 'offset')
  const limit = range.limit === undefined ? maxLines : integerAtLeast(range.limit, 1, 'limit')
  if (limit > maxLines) throw workspaceError('gateway/bad-request', `limit must be at most ${maxLines}`)
  return { offset, limit }
}

function resolveWindow (service, range, path) {
  const maxBytes = capOf(service, 'maxBytes')
  const offset = range.offset === undefined ? 0 : integerAtLeast(range.offset, 0, 'offset')
  const length = range.length === undefined ? maxBytes : integerAtLeast(range.length, 1, 'length')
  if (offset + length > Number.MAX_SAFE_INTEGER) throw workspaceError('gateway/bad-request', 'offset plus length must stay a safe integer')
  if (length > maxBytes) throw workspaceError('workspace-file/too-large', `${length} bytes of "${path}" exceed the ${maxBytes} byte cap`, { path, limit: maxBytes })
  return { offset, length }
}

/** Cut 1-based lines `offset`..`offset + limit - 1` from string chunks (matches upstream `cutPage`). */
async function cutPage (chunks, offset, limit, maxBytes, path) {
  const last = offset + limit - 1
  const lines = []
  let current = ''
  let bytes = 0
  let lineNumber = 1
  const admit = (size) => {
    bytes += size
    if (bytes > maxBytes) throw workspaceError('workspace-file/too-large', `lines ${offset}-${last} of "${path}" exceed the ${maxBytes} byte cap`, { path, limit: maxBytes })
  }
  const complete = () => {
    if (lines.length > 0) admit(1)
    lines.push(current)
    current = ''
  }
  for await (const chunk of chunks) {
    let position = 0
    while (position < chunk.length) {
      if (lineNumber > last) return { text: lines.join('\n'), lines: lines.length, eof: false }
      const newline = chunk.indexOf('\n', position)
      const segment = newline === -1 ? chunk.slice(position) : chunk.slice(position, newline)
      if (lineNumber >= offset) {
        admit(Buffer.byteLength(segment, 'utf8'))
        current += segment
      }
      if (newline === -1) break
      if (lineNumber >= offset) complete()
      lineNumber += 1
      position = newline + 1
    }
  }
  if (current.length > 0) complete()
  return { text: lines.join('\n'), lines: lines.length, eof: true }
}

function statFields (sshPath, info) {
  return {
    absolutePath: sshPath,
    version: String(info.version),
    ...(typeof info.size === 'number' ? { bytes: info.size } : {}),
  }
}

async function listTypeOf (fs, child, signal) {
  const type = child?.type
  if (type === 'file' || type === 'directory' || type === 'other') return type
  if (type !== 'symlink') return 'other'
  try {
    const info = await fs.stat(child.target, signal)
    if (info?.type === 'file' || info?.type === 'directory') return info.type
  } catch {
    // A broken symlink lists as `other`, matching the schema's symlink contract.
  }
  return 'other'
}

function makeListMethod (ctx, service, getFs, originalFn) {
  return async function list (scope, location, signal) {
    const remote = remoteLocationPath(location)
    if (remote === undefined) return originalFn.apply(this, arguments)
    const auth = authorizeRemoteWorkspacePath(ctx, scope, location)
    const fs = getFs()
    const entry = await guardedFs(auth.sshPath, undefined, () => fs.lstat(auth.sshPath, undefined, signal))
    if (entry === undefined || entry === null) throw workspaceError('workspace-file/not-found', `no entry at "${remote}"`, { path: remote })
    const target = await guardedFs(auth.sshPath, undefined, () => fs.resolve(auth.sshPath, { signal }))
    if (entry.type !== 'directory') {
      if (entry.type !== 'symlink') throw workspaceError('workspace-file/not-directory', `"${remote}" is a ${String(entry.type)}`, { path: remote })
      const resolvedInfo = await guardedFs(auth.sshPath, undefined, () => fs.stat(target, signal))
      if (resolvedInfo?.type !== 'directory') throw workspaceError('workspace-file/not-directory', `"${remote}" is not a directory`, { path: remote })
    }
    const children = await guardedFs(auth.sshPath, undefined, () => fs.listDir(target, signal))
    const maxEntries = capOf(service, 'maxEntries')
    const truncated = children.length > maxEntries
    const entries = []
    for (const child of children.slice(0, maxEntries)) {
      const type = await listTypeOf(fs, child, signal)
      entries.push({
        name: String(child?.name ?? ''),
        type,
        ...(type === 'file' && typeof child?.size === 'number' ? { size: child.size } : {}),
      })
    }
    return { path: auth.relative, entries, truncated }
  }
}

function makeStatMethod (ctx, service, getFs, originalFn) {
  return async function stat (scope, location, signal) {
    const remote = remoteLocationPath(location)
    if (remote === undefined) return originalFn.apply(this, arguments)
    const auth = authorizeRemoteWorkspacePath(ctx, scope, location)
    const { info } = await locateRemoteFile(getFs(), auth, signal)
    return statFields(auth.sshPath, info)
  }
}

function makeReadMethod (ctx, service, getFs, originalFn) {
  return async function read (scope, location, range, signal) {
    const remote = remoteLocationPath(location)
    if (remote === undefined) return originalFn.apply(this, arguments)
    const auth = authorizeRemoteWorkspacePath(ctx, scope, location)
    const page = resolvePage(service, range)
    const { target, info } = await locateRemoteFile(getFs(), auth, signal)
    const cut = await guardedFs(auth.sshPath, capOf(service, 'maxBytes'), async () =>
      cutPage(getFs().streamText(target, signal), page.offset, page.limit, capOf(service, 'maxBytes'), auth.sshPath))
    if (cut.text.includes('\0')) throw workspaceError('workspace-file/not-text', `"${auth.sshPath}" contains NUL bytes`, { path: auth.sshPath })
    return { offset: page.offset, ...cut, ...statFields(auth.sshPath, info) }
  }
}

/** Resolve `readBytes` target: `location.path` directly, or relative to `options.baseFile`. */
function resolveByteTarget (ctx, scope, location, options) {
  if (options.baseFile === undefined) return authorizeRemoteWorkspacePath(ctx, scope, location)
  const baseAuth = authorizeRemoteWorkspacePath(ctx, scope, { hostId: location?.hostId, path: unfoldRemoteSpelling(String(options.baseFile)) })
  const relative = String(location?.path ?? '').replace(/\\/g, '/')
  if (relative.length === 0 || relative.startsWith('/') || /^[a-z][a-z\d+.-]*:/iu.test(relative) || relative.includes('\0')) {
    throw workspaceError('gateway/bad-request', 'path must be relative when baseFile is provided')
  }
  const resolvedPosix = posixPath.resolve(posixPath.dirname(baseAuth.remotePath), relative)
  return authorizeRemoteWorkspacePath(ctx, scope, location, formatRemotePath(baseAuth.alias, resolvedPosix))
}

function makeReadBytesMethod (ctx, service, getFs, originalFn) {
  return async function readBytes (scope, location, options, signal) {
    const directRemote = remoteLocationPath(location)
    // When `options.baseFile` is an `ssh://` file, `location.path` is RELATIVE to
    // `baseFile`'s directory (upstream contract) — so `location.path` alone
    // cannot tell us this is a remote call. A non-remote `baseFile` stays local.
    const baseRemote = options?.baseFile === undefined ? undefined : remoteLocationPath({ path: options.baseFile })
    if (directRemote !== undefined && baseRemote === undefined && options?.baseFile !== undefined) {
      return originalFn.apply(this, arguments)
    }
    const remote = directRemote ?? (baseRemote !== undefined ? options.baseFile : undefined)
    if (remote === undefined) return originalFn.apply(this, arguments)
    const opts = options ?? {}
    const auth = resolveByteTarget(ctx, scope, location, opts)
    const fs = getFs()
    const maxFileBytes = capOf(service, 'maxFileBytes')
    const maxBytes = capOf(service, 'maxBytes')
    const window = opts.range === undefined ? undefined : resolveWindow(service, opts.range, remote)
    const { target, info } = await locateRemoteFile(fs, auth, signal)
    if (window !== undefined) {
      const data = await guardedFs(auth.sshPath, maxBytes, () => fs.readByteRange(target, window, signal))
      const eof = info.size === undefined ? data.length < window.length : window.offset + data.length >= info.size
      return { ...statFields(auth.sshPath, info), offset: window.offset, data, eof }
    }
    const data = await guardedFs(auth.sshPath, maxFileBytes, () => fs.readBytes(target, signal, maxFileBytes))
    return { ...statFields(auth.sshPath, info), offset: 0, data, eof: true }
  }
}

function makeChangePayload (fs, auth, signal) {
  return guardedFs(auth.sshPath, undefined, () => fs.stat(auth.target, signal)).then((info) =>
    info !== undefined && info !== null
      ? { absolutePath: auth.sshPath, version: String(info.version) }
      : { absolutePath: auth.sshPath, absent: true })
}

function makeChangesMethod (ctx, service, getFs, originalFn) {
  return async function * changes (scope, location, signal) {
    const remote = remoteLocationPath(location)
    if (remote === undefined) {
      yield* originalFn.apply(this, arguments)
      return
    }
    const auth = authorizeRemoteWorkspacePath(ctx, scope, location)
    const fs = getFs()
    const target = await guardedFs(auth.sshPath, undefined, () => fs.resolve(auth.sshPath, { signal }))
    auth.target = target
    const queue = []
    let wake = null
    let watchError = null
    const push = (item) => { queue.push(item); const resume = wake; wake = null; resume?.() }
    let unwatch
    try {
      unwatch = await fs.watch(target, (cause) => {
        if (cause !== undefined && cause !== null) { watchError = cause; push(null); return }
        push(true)
      }, signal)
    } catch (error) {
      throw workspaceError('workspace-file/watch-unsupported', `cannot watch "${remote}": ${String(error?.message ?? error)}`, { path: remote }, { cause: error })
    }
    const onAbort = () => push(null)
    signal?.addEventListener?.('abort', onAbort, { once: true })
    try {
      yield { kind: 'ready' }
      while (signal?.aborted !== true) {
        while (queue.length > 0) {
          queue.shift()
          if (watchError !== null) {
            throw workspaceError('workspace-file/watch-unsupported', String(watchError?.message ?? watchError), { path: remote }, { cause: watchError })
          }
          if (signal?.aborted === true) return
          yield { kind: 'change', change: await makeChangePayload(fs, auth, signal) }
        }
        if (signal?.aborted === true) return
        await new Promise((resolve) => { wake = resolve })
      }
    } finally {
      signal?.removeEventListener?.('abort', onAbort)
      try { await unwatch?.() } catch { /* watch teardown never fails an aborted reader */ }
    }
  }
}

const WRAPPERS = {
  list: makeListMethod,
  stat: makeStatMethod,
  read: makeReadMethod,
  readBytes: makeReadBytesMethod,
  changes: makeChangesMethod,
}

const ORIGINALS = Symbol.for('dsh-ssh-workspace.workspace-files-originals')

/**
 * Install the `ssh://` wrappers onto a live `workspaceFiles` instance.
 * Non-`ssh://` calls invoke the captured prototype method via `.call(this, ...)`.
 *
 * @param {object} ctx - Cordis context with `get` (and optionally `sessions`).
 * @param {{fs?: object}} [options] - optional `ctx.fs` override (tests).
 * @returns {object|undefined} the wrapped service, or `undefined` when absent.
 */
export function installWorkspaceFilesBridge (ctx, options = {}) {
  let service
  try { service = ctx?.get?.('workspaceFiles') } catch { service = undefined }
  if (service === undefined || service === null || typeof service.list !== 'function') return undefined
  if (service[BRIDGE] !== undefined) return service

  const getFs = options.fs !== undefined
    ? () => options.fs
    : () => { try { return ctx.get('fs') } catch { return undefined } }
  const captured = {}
  for (const name of Object.keys(WRAPPERS)) {
    captured[name] = { fn: service[name], ownDescriptor: Object.getOwnPropertyDescriptor(service, name) }
  }
  Object.defineProperty(service, ORIGINALS, { value: captured, writable: false, configurable: true, enumerable: false })
  Object.defineProperty(service, BRIDGE, { value: true, writable: false, configurable: true, enumerable: false })
  for (const [name, factory] of Object.entries(WRAPPERS)) {
    Object.defineProperty(service, name, {
      value: factory(ctx, service, getFs, captured[name].fn),
      writable: true,
      configurable: true,
      enumerable: false,
    })
  }
  return service
}

/**
 * Remove the bridge and restore each method exactly as found (deleting the own
 * property when it was originally inherited from `WorkspaceFiles.prototype`).
 * @param {object} service - the `workspaceFiles` instance.
 */
export function uninstallWorkspaceFilesBridge (service) {
  if (service === undefined || service === null || service[BRIDGE] === undefined) return
  const captured = service[ORIGINALS] ?? {}
  for (const [name, entry] of Object.entries(captured)) {
    if (entry.ownDescriptor === undefined) delete service[name]
    else Object.defineProperty(service, name, entry.ownDescriptor)
  }
  delete service[ORIGINALS]
  delete service[BRIDGE]
}
