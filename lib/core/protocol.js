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
 *
 * The Host's browser-side path helper decides "absolute" with a lexical
 * POSIX/Windows test (`@deepseek-ai/dsh-util-workspace-path` and the copies of
 * it inlined into each client bundle) that knows nothing about this plugin's
 * scheme. Any surface that hands it an `ssh://` spelling therefore gets it
 * joined to the Session directory: `ssh://box/srv/app` + `ssh://box/srv/app/a.ts`
 * becomes `ssh://box/srv/app/ssh://box/srv/app/a.ts`. That doubled spelling is
 * what reaches this seam from a file preview, a tool card's link or a `@file`
 * mention, and it names nothing on the host.
 *
 * The repair is lexical and narrow: only a spelling whose REMOTE PATH carries a
 * nested `/ssh://` is touched. The LAST such marker decides. Its tail wins when
 * it is a complete `ssh://<alias>/<absolute-path>` spelling — even when it
 * names a different host — because the Host's join is literal, so the tail is
 * the path the caller meant. Otherwise the whole spelling comes back unchanged:
 * a tail naming no alias or no path (`…/ssh://` or `…/ssh://other`), and a
 * malformed multi-level tail such as `…/ssh://other/x/ssh://bad` whose innermost
 * tail is `ssh://bad`, are not folded to some longer tail that would still
 * carry an `ssh://`. Earlier candidates are deliberately not tried for the same
 * reason. A bare path, a single spelling and a non-string are also unchanged,
 * so a genuinely malformed caller error still reaches {@link parseRemotePath}
 * carrying its own text.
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
 * lexically, preserving a leading `/`. Lexical resolution is deliberate — the
 * seam resolves identity without a remote round-trip, exactly as `fs-local`
 * does for a missing target's suffix.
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
 * Encode one remote path as the canonical `file:` URI of the remote world.
 *
 * The remote execution world is POSIX, so this mirrors `pathToFileURL` on a
 * POSIX platform: separators stay literal and every other reserved or
 * non-ASCII character is percent-encoded, segment by segment. Callers that
 * derive paths from `new URL(url).pathname` — the DSH workspace-file service
 * does — get `/`-joined answers on every host platform.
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
 * Whether one remote target lies inside any of the given remote workspace paths.
 *
 * Every entry is parsed, so a malformed spelling in the list is skipped rather
 * than making the whole check throw: this runs on the hot path of every remote
 * operation, and one bad entry must not turn into a blanket denial.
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
 *
 * Detaching is about paths nothing serves any more, not about directory names.
 * A detached root that a MOUNTED root still contains is served by that outer
 * root, so refusing it would break a workspace the user never detached: the
 * ordinary nesting is `/home/me/project` mounted with `/home/me/project/plugin`
 * mounted too and later detached, and the parent's tree still lists the child.
 *
 * Two lists, both canonical `ssh://` paths: the detached ones and the ones still
 * served. The second is what turns a name into a fence.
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
