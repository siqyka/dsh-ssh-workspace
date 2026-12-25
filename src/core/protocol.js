/**
 * Shared vocabulary for the remote-workspace plugin: host records, the
 * `ssh://` target grammar, and the config store shape.
 *
 * @module @shiqyka/dsh-ssh-workspace/protocol
 */

/** The URI scheme that identifies a remote target on the filesystem seam. */
const SSH_SCHEME = 'ssh'

/**
 * The canonical spelling of one remote target.
 *
 * `displayPath` is `ssh://<alias>/<remote-absolute-path>`; `targetKey` adds the
 * POSIX-normalized path so `..` segments and trailing slashes share one
 * identity. The alias is a DNS-ish label and can never contain `/`, so the
 * authority split is unambiguous.
 */
const REMOTE_RE = /^ssh:\/\/([^/]+)(\/.*)$/u

/**
 * Parse a remote target spelling.
 *
 * @param {string} path - a candidate `ssh://alias/abs/path` string.
 * @returns {{alias: string, remotePath: string} | undefined} the parts, or
 *   `undefined` when `path` is not a remote target at all.
 * @throws {Error} when the string uses the `ssh://` scheme but names no alias
 *   or no absolute remote path — a caller error worth reporting, not ignoring.
 */
export function parseRemotePath (path) {
  if (typeof path !== 'string' || !path.startsWith(`${SSH_SCHEME}://`)) return undefined
  const match = REMOTE_RE.exec(path)
  if (match === null) {
    throw new Error(`not a remote workspace path: ${JSON.stringify(path)} — expected ssh://<alias>/<absolute-remote-path>`)
  }
  const [, alias, remotePath] = match
  return { alias, remotePath: normalizeRemotePath(remotePath) }
}

/**
 * Whether a path names a remote target.
 *
 * @param {string} path - candidate path.
 * @returns {boolean} true for any `ssh://` spelling, valid or not.
 */
export function isRemotePath (path) {
  return typeof path === 'string' && path.startsWith(`${SSH_SCHEME}://`)
}

/** A second `ssh://` sitting INSIDE an already-remote path: `…/ssh://…`. */
const NESTED_REMOTE = `/${SSH_SCHEME}://`

/**
 * Collapse a remote spelling that carries another remote spelling inside it.
 * The Host's browser-side path helper treats `ssh://` as relative and joins it
 * to the Session directory, producing `ssh://box/srv/app/ssh://box/srv/app/a.ts`.
 * Only a spelling whose REMOTE PATH carries a nested `/ssh://` is touched; the
 * LAST such marker decides. Its tail wins when it is a complete
 * `ssh://<alias>/<absolute-path>` spelling (even for another host); otherwise
 * the whole spelling returns unchanged (e.g. `…/ssh://` or
 * `…/ssh://other/x/ssh://bad`), so a malformed error reaches
 * {@link parseRemotePath} with its own text.
 *
 * @param {string} path - the caller's path.
 * @returns {string} the innermost remote spelling, or `path` unchanged.
 */
export function unfoldRemoteSpelling (path) {
  if (typeof path !== 'string' || !path.startsWith(`${SSH_SCHEME}://`)) return path
  const cut = path.lastIndexOf(NESTED_REMOTE)
  if (cut === -1) return path
  const tail = path.slice(cut + 1)
  return REMOTE_RE.test(tail) ? tail : path
}

/**
 * Normalize a remote POSIX path: collapse `.` segments and resolve `..`
 * lexically, preserving a leading `/` (no remote round-trip).
 *
 * @param {string} path - remote absolute path.
 * @returns {string} the normalized absolute path.
 * @throws {Error} when the path is not absolute.
 */
export function normalizeRemotePath (path) {
  if (typeof path !== 'string' || path === '') throw new Error('remote path must be a non-empty string')
  if (!path.startsWith('/')) throw new Error(`remote path must be absolute: ${JSON.stringify(path)}`)
  const segments = []
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return `/${segments.join('/')}`
}

/**
 * Build the canonical remote spelling for one target.
 *
 * @param {string} alias - host alias.
 * @param {string} remotePath - remote absolute path.
 * @returns {string} `ssh://<alias>/<normalized path>`.
 */
export function formatRemotePath (alias, remotePath) {
  const normalized = normalizeRemotePath(remotePath)
  return `${SSH_SCHEME}://${alias}${normalized}`
}

/**
 * Decide which world one shell spec's `workdir` runs in.
 *
 * The Host's bash / pwsh tools resolve the model-supplied `workdir` in the
 * Host's own platform dialect before the shell seam ever sees it: a bare POSIX
 * absolute path such as `/srv/other` stays `/srv/other`, and a relative path is
 * joined with `node:path.sep`, so on a Windows Host `sub` under `ssh://box/ws`
 * arrives as `ssh://box/ws\sub`. An executor that only recognised an `ssh://`
 * prefix would send both to the LOCAL machine: the first would run on Windows
 * against a remote path, the second would fail inside the remote shell on the
 * literal backslash, even though the session works on `sessionCwd`'s host.
 *
 * Rules, in order:
 *   1. no string `workdir` → local (the Host tools always resolve `undefined`
 *      first; a direct caller passing nothing keeps the previous behaviour);
 *   2. an `ssh://` spelling → remote, after folding Windows separators (`\` →
 *      `/`); a malformed `ssh://` still throws from `parseRemotePath`;
 *   3. no `ssh://` `sessionCwd` → local (a local session, or an unowned call);
 *   4. only a bare POSIX absolute path (leading `/`, no `\`) can name a remote
 *      directory: relative names, drive letters, UNC and `local:` spellings
 *      stay local;
 *   5. a configured local-passthrough prefix wins over the session host — the
 *      user explicitly asked for that tree to be served locally;
 *   6. everything else is the same absolute path on the session's host, with
 *      `.` / `..` resolved lexically.
 *
 * @param {unknown} workdir - the spec's resolved workdir.
 * @param {{sessionCwd?: string, isLocalPassthrough?: (candidate: string) => boolean}} [options]
 *   - `sessionCwd`: the session header cwd (`ssh://` for a remote session);
 *   - `isLocalPassthrough`: the live passthrough matcher (`buildPassthrough().matches`).
 * @returns {{kind: 'local'} | {kind: 'remote', workdir: string}} the verdict.
 */
export function resolveRemoteShellWorkdir (workdir, options = {}) {
  if (typeof workdir !== 'string' || workdir === '') return { kind: 'local' }
  if (isRemotePath(workdir)) {
    const parts = parseRemotePath(workdir.replace(/\\/gu, '/'))
    return { kind: 'remote', workdir: formatRemotePath(parts.alias, parts.remotePath) }
  }
  const sessionCwd = options?.sessionCwd
  if (typeof sessionCwd !== 'string' || !isRemotePath(sessionCwd)) return { kind: 'local' }
  if (!workdir.startsWith('/') || workdir.includes('\\')) return { kind: 'local' }
  if (typeof options.isLocalPassthrough === 'function') {
    let passthrough
    try {
      passthrough = options.isLocalPassthrough(workdir) === true
    } catch {
      // A matcher that cannot answer must not reroute a tree the user may have
      // configured as local; the conservative reading is "local", matching the
      // matcher's own fail-closed default.
      return { kind: 'local' }
    }
    if (passthrough) return { kind: 'local' }
  }
  const session = parseRemotePath(sessionCwd)
  return { kind: 'remote', workdir: formatRemotePath(session.alias, normalizeRemotePath(workdir)) }
}

/**
 * Encode one remote path as the canonical `file:` URI of the remote world
 * (POSIX `pathToFileURL`: separators literal, other reserved/non-ASCII
 * characters percent-encoded), so `new URL(url).pathname` yields `/`-joined
 * answers on every host platform.
 *
 * @param {string} remotePath - remote absolute path.
 * @returns {string} `file://` + the encoded remote absolute path.
 */
export function formatRemoteFileUrl (remotePath) {
  const normalized = normalizeRemotePath(remotePath)
  return `file://${normalized.split('/').map(encodeURIComponent).join('/')}`
}

/**
 * Whether `child` is `parent` or lies strictly beneath it, by remote POSIX
 * path semantics. The comparison is purely lexical over normalized paths, which
 * is the correct answer for the containment question the sandbox fence asks.
 *
 * @param {string} parent - containing remote path.
 * @param {string} child - candidate descendant.
 * @returns {boolean} whether `child` is inside `parent`.
 */
export function isRemotePathUnder (parent, child) {
  const root = normalizeRemotePath(parent)
  const target = normalizeRemotePath(child)
  if (target === root) return true
  return target.startsWith(root === '/' ? '/' : `${root}/`)
}

/** POSIX basename of a remote path. */
export function remoteBasename (remotePath) {
  const normalized = normalizeRemotePath(remotePath)
  if (normalized === '/') return '/'
  return normalized.slice(normalized.lastIndexOf('/') + 1)
}

/** POSIX dirname of a remote path. */
export function remoteDirname (remotePath) {
  const normalized = normalizeRemotePath(remotePath)
  if (normalized === '/') return '/'
  const cut = normalized.lastIndexOf('/')
  return cut <= 0 ? '/' : normalized.slice(0, cut)
}

/**
 * Whether one remote target lies inside any given remote workspace path. A
 * malformed spelling in the list is skipped rather than throwing: this runs on
 * the hot path of every remote operation.
 *
 * @param {Iterable<string>} workspacePaths - canonical `ssh://` workspace paths.
 * @param {string} alias - the target's host alias.
 * @param {string} remotePath - the target's absolute remote path.
 * @returns {boolean} true when some entry on the same host contains the target.
 */
export function isInsideAnyRemoteWorkspace (workspacePaths, alias, remotePath) {
  if (workspacePaths === undefined || workspacePaths === null) return false
  for (const candidate of workspacePaths) {
    let parsed
    try {
      parsed = parseRemotePath(candidate)
    } catch {
      continue
    }
    if (parsed === undefined || parsed.alias !== alias) continue
    if (isRemotePathUnder(parsed.remotePath, remotePath)) return true
  }
  return false
}

/**
 * Whether one remote target must be refused because its workspace is detached.
 * A detached root still contained by a MOUNTED root is served by that outer
 * root, so ordinary nesting (a detached child under a mounted parent) still
 * lists its files. `servedRoots` is what turns a name into a fence.
 *
 * @param {Iterable<string>} disabledPaths - detached workspace paths.
 * @param {Iterable<string>} servedRoots - roots still being served.
 * @param {string} alias - the target's host alias.
 * @param {string} remotePath - the target's absolute remote path.
 * @returns {boolean} true when the target must be refused.
 */
export function isDetachedTarget (disabledPaths, servedRoots, alias, remotePath) {
  const target = normalizeRemotePath(remotePath)
  if (!isInsideAnyRemoteWorkspace(disabledPaths, alias, target)) return false
  return !isInsideAnyRemoteWorkspace(servedRoots, alias, target)
}

/**
 * Resolve the directory one workspace record names, across the Host's two
 * record shapes: domain v2 carries the path directly (`entity.path`), while
 * domain v3 names a default environment whose main directory is the path
 * (`entity.defaultEnvironmentId` → `registry.environments`). Never throws:
 * a record whose environment cannot be read is simply unresolved.
 *
 * @param {object} entity - a workspace entity (or plain record).
 * @param {object} [registry] - the workspace registry, for the v3 shape.
 * @returns {string|undefined} the workspace path, or `undefined` when it
 *   cannot be resolved.
 */
export function workspaceEntityPath (entity, registry) {
  if (entity === null || typeof entity !== 'object') return undefined
  try {
    if (typeof entity.path === 'string') return entity.path
  } catch { /* an unreadable v2 getter means the path is unavailable */ }
  let environmentId
  try {
    environmentId = entity.defaultEnvironmentId
  } catch {
    return undefined
  }
  if (typeof environmentId !== 'string') return undefined
  try {
    const environments = registry?.environments
    const mainDirectory = environments?.mainDirectory
    if (typeof mainDirectory === 'function') {
      const resolved = mainDirectory.call(environments, environmentId)
      if (typeof resolved === 'string') return resolved
    }
  } catch { /* fall through to the environment's resource tuple */ }
  try {
    const environment = registry?.environments?.get?.(environmentId)
    const resourcePath = environment?.resources?.[0]?.path
    if (typeof resourcePath === 'string') return resourcePath
  } catch { /* an unreadable environment is unresolved, not fatal */ }
  return undefined
}
