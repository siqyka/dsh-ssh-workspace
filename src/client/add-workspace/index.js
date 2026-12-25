
import * as React from 'react'
import { jsx, jsxs, Fragment } from 'react/jsx-runtime'
import {
  API,
  fetchJson,
  HostKeyMismatchCard,
  HostKeyFirstTrustCard,
  forgetHostKeyFor,
  trustHostKeyFor,
  BROWSE_LIST_LIMIT,
  FLOW_MENU_WIDTH_ROOMY,
  flowMenuPosition,
  ArrowLeftIcon,
  CloseIcon,
  FolderIcon,
  FileIcon,
  pickerShowsFiles,
  sortPickerEntries,
  RemoteMarkIcon,
  backdropDismiss,
  childDirectoryPath,
  directoryDraft,
  directoryPath,
  modalLayer,
  narrowDirectoryEntries,
  refreshRemoteWorkspaceMarks,
  useDialogA11y,
  useMenuKeyboard,
  usePathDraftPreview,
} from '@shiqyka/dsh-ssh-workspace'

/** @chunk client.add-workspace.js */
const CHUNK = Object.freeze({
  name: 'client.add-workspace.js',
  borrows: Object.freeze([
    'API',
    'fetchJson',
    'HostKeyMismatchCard',
    'HostKeyFirstTrustCard',
    'forgetHostKeyFor',
    'trustHostKeyFor',
    'BROWSE_LIST_LIMIT',
    'FLOW_MENU_WIDTH_ROOMY',
    'flowMenuPosition',
    'ArrowLeftIcon',
    'CloseIcon',
    'FolderIcon',
    'FileIcon',
    'pickerShowsFiles',
    'sortPickerEntries',
    'RemoteMarkIcon',
    'backdropDismiss',
    'childDirectoryPath',
    'directoryDraft',
    'directoryPath',
    'modalLayer',
    'narrowDirectoryEntries',
    'refreshRemoteWorkspaceMarks',
    'useDialogA11y',
    'useMenuKeyboard',
    'usePathDraftPreview',
  ]),
})



// The add-workspace flow: the local/remote chooser, the remote chooser
// (name + host + directory picker, then mount), and the occupant that drives
// both.
//
// This is 427 lines that only exist while someone is adding a workspace, and
// the two directory pickers inside it are the heaviest part — the remote
// branch lists a directory over SFTP before it can render a single row.
//
// The occupant is NOT fetched at boot: the workspace picker renders its
// directoryFlow hole unconditionally and this component returns null while
// it is closed, so the main bundle keeps a `FlowSlot` that returns that same
// null and only mounts this chunk once `open` is true.
//
// `flowMenuPosition` stays in the main bundle even though only the chooser
// calls it: it reads `lastTriggerRect`, which the apply-time mousedown
// listener writes. A copy here would read a stale module-level binding.

// =========================================================================
// Add-workspace flow
// =========================================================================
// The chooser (first step) and the remote branch (second step). Both are
// rendered by `AddWorkspaceFlow`, which the main bundle mounts only once
// the hole is open.
function AddChooser ({ busy, picking, onLocal, onRemote, onCancel, t }) {
  const anchorRef = React.useRef(null)
  const [pos, setPos] = React.useState(null)
  const disabled = busy || picking

  const rows = [
    {
      key: 'local',
      icon: FolderIcon,
      title: picking ? t('remote.loading') : t('add.local'),
      desc: t('add.localDesc'),
      onClick: onLocal,
    },
    {
      key: 'remote',
      icon: RemoteMarkIcon,
      title: t('add.remote'),
      desc: t('add.remoteDesc'),
      onClick: onRemote,
    },
  ]

  // One ref serves both the outside-click test and the keyboard walk.
  const popoverRef = useMenuKeyboard({ open: pos !== null, items: rows.length, onClose: onCancel })

  React.useLayoutEffect(() => {
    const place = () => setPos(flowMenuPosition(anchorRef.current, FLOW_MENU_WIDTH_ROOMY))
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [])

  React.useEffect(() => {
    const onDown = (event) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (popoverRef.current?.contains(target) === true) return
      if (anchorRef.current?.contains(target) === true) return
      onCancel()
    }
    const onKey = (event) => {
      if (event.key === 'Escape') onCancel()
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [onCancel, popoverRef])

  return jsxs(Fragment, { children: [
    jsx('span', { ref: anchorRef, style: { position: 'absolute', width: 0, height: 0, pointerEvents: 'none' } }),
    pos !== null && modalLayer(jsx('div', {
      ref: popoverRef,
      className: 'sshwsp-flowmenu sshwsp-flowmenu-roomy',
      role: 'menu',
      style: { left: pos.left, top: pos.top },
      children: rows.map((row, index) =>
        jsxs('button', {
          key: row.key,
          type: 'button',
          role: 'menuitem',
          // A screen reader announces "item 1 of 3" only when the set size
          // and the position are both stated. `role="menu"` alone makes
          // assistive tech guess, and it guesses from whatever is currently
          // rendered — which for a popover is easy to get wrong. Both
          // attributes are 1-based; `aria-setsize` is the whole list, not
          // the number of enabled items.
          'aria-setsize': rows.length,
          'aria-posinset': index + 1,
          className: 'sshwsp-menuitem',
          disabled,
          onClick: row.onClick,
          children: [
            jsx('span', { className: 'sshwsp-menuitem-icon', children: React.createElement(row.icon, { size: 16 }) }),
            jsxs('span', { className: 'sshwsp-menuitem-text', children: [
              jsx('span', { className: 'sshwsp-menuitem-title', children: row.title }),
              jsx('span', { className: 'sshwsp-menuitem-desc', children: row.desc }),
            ]}),
          ],
        })
      ),
    })),
  ]})
}

/**
 * Read the tri-state write verdict out of a listing reply. `null` means "not
 * judged" — the default browse answer or an older server that omits the
 * field — never "unwritable".
 */
function listingWritable (data) {
  if (data?.writable === true) return true
  if (data?.writable === false) return false
  return null
}

// -------------------------------------------------------------------------
// Add-folder helpers (edit-workspace dialog's remote directory branch)
// -------------------------------------------------------------------------
// The host's `EditProjectDialog` renders each folder row as
// `li[data-project-folder]` whose FIRST direct child is the icon span and whose
// SECOND direct child is `<span title={path}>` carrying the raw resource path.
// The unavailable badge inside the row brings its own `title` (an explanation,
// not a path), so the query must stay this narrow: any wider selector would
// classify a local workspace as remote on the badge text alone.
const EDIT_PROJECT_FOLDER_SELECTOR = 'li[data-project-folder] > span:nth-child(2)[title]'

/** Original folder paths of the workspace being edited, read from the dialog DOM. */
function readEditingFolderTitles () {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return []
  return Array.from(document.querySelectorAll(EDIT_PROJECT_FOLDER_SELECTOR), element => element.getAttribute('title'))
}

/**
 * Which world the folder rows name. Fail-closed: no rows at all is `unknown`,
 * never "local" — guessing local would open the local picker for a workspace
 * whose identity could not be read and hand the owner a path from the wrong
 * world.
 */
function classifyEditingFolderPaths (titles) {
  if (!Array.isArray(titles) || titles.length === 0) return 'unknown'
  const paths = titles.filter(title => typeof title === 'string' && title !== '')
  if (paths.length === 0) return 'unknown'
  return paths.some(title => title.startsWith('ssh://')) ? 'remote' : 'local'
}

/**
 * Canonical picked spelling: no trailing slash (root excepted), no doubled
 * slash inside the path, scheme preserved. `ssh://box/a/` and `ssh://box/a`
 * name the same folder, so `onPicked` must never receive them as two paths.
 */
function normalizePickedFolderPath (value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (trimmed === '') return ''
  const remote = trimmed.startsWith('ssh://')
  const body = (remote ? trimmed.slice('ssh://'.length) : trimmed).replace(/\/{2,}/gu, '/')
  const stripped = body.replace(/\/+$/u, '')
  const rest = stripped === '' && body.startsWith('/') ? '/' : stripped
  return remote ? `ssh://${rest}` : rest
}

/** Split a picked path into its world key (host-scoped for remote) and path. */
function splitFolderPath (value) {
  const normalized = normalizePickedFolderPath(value)
  if (normalized.startsWith('ssh://')) {
    const rest = normalized.slice('ssh://'.length)
    const slash = rest.indexOf('/')
    return {
      world: `ssh:${slash < 0 ? rest : rest.slice(0, slash)}`,
      path: slash < 0 ? '/' : rest.slice(slash),
    }
  }
  return { world: 'local', path: normalized === '' ? '/' : normalized }
}

/** Whether `ancestor` is `candidate` or one of its parents. Root covers all. */
function folderPathContains (ancestor, candidate) {
  if (ancestor === '/') return true
  return candidate === ancestor || candidate.startsWith(`${ancestor}/`)
}

/**
 * Whether adding `target` hands the session write scope over a directory the
 * edited workspace already lists (an ancestor or a descendant on the same
 * host). An exact repeat is not "broad" — the outer dialog's `addPicked` dedups
 * by exact path. A root target is refused outright, never confirmed here.
 */
function needsFolderScopeConfirm (target, existingFolderPaths) {
  const next = splitFolderPath(target)
  if (next.path === '/' || normalizePickedFolderPath(target) === '') return false
  if (!Array.isArray(existingFolderPaths)) return false
  return existingFolderPaths.some((existing) => {
    const current = splitFolderPath(existing)
    if (current.world !== next.world) return false
    if (current.path === next.path) return false
    return folderPathContains(next.path, current.path) || folderPathContains(current.path, next.path)
  })
}

/**
 * The remote picker works on a bare POSIX path plus a selected host; spell it
 * as the `ssh://<alias>/<path>` identity the dialog's folder rows carry so the
 * overlap check compares like with like (including the host).
 */
function scopeFolderTarget (alias, target) {
  if (typeof target !== 'string' || target === '') return ''
  if (target.startsWith('ssh://')) return target
  const withSlash = target.startsWith('/') ? target : `/${target}`
  return typeof alias === 'string' && alias !== '' ? `ssh://${alias}${withSlash}` : withSlash
}

/**
 * Mount payload for the add-folder mode: an unregistered root (`register:
 * false`) held by this dialog's lease token, and NO `title` — the operation
 * adds a directory to the workspace being edited, it registers no new one.
 */
function buildAddFolderMountBody ({ alias, target, leaseToken }) {
  const body = { alias, remotePath: target, register: false }
  if (typeof leaseToken === 'string' && leaseToken !== '') body.leaseToken = leaseToken
  return body
}

/** Random lease token: URL/JSON safe, 8–80 chars, stable for one dialog instance. */
function newLeaseToken () {
  const cryptoApi = globalThis.crypto
  if (cryptoApi != null && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID()
  return `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
}

/**
 * Remote branch: name + host + directory picker, then mount. The mount
 * route registers the workspace under the typed name *before* the owner
 * adopts the path, so adoption resolves the existing record instead of
 * creating a duplicate under a derived title.
 */
function RemoteWorkspaceDialog ({
  t, busy, onCancel, onCreated,
  mode = 'new-workspace', leaseToken, existingFolderPaths = [], onPicked,
}) {
  const isAddFolder = mode === 'add-folder'
  const [hosts, setHosts] = React.useState(null)
  const [hostsError, setHostsError] = React.useState(null)
  const [alias, setAlias] = React.useState('')
  const [name, setName] = React.useState('')
  // Once the user types a name themselves the directory stops rewriting it.
  const [nameTouched, setNameTouched] = React.useState(false)
  // The saved default directory that could not be listed; shown beside the
  // login-directory fallback the dialog actually opened.
  const [defaultDirFallback, setDefaultDirFallback] = React.useState(null)
  const [path, setPath] = React.useState(null)
  // The rows the host returned for `path`; what the chooser renders is
  // these narrowed by the typed fragment (same contract as the browser
  // dialog, both go through `usePathDraftPreview`).
  const [listing, setListing] = React.useState(null)
  // Set when the server capped the listing, so the chooser can admit that
  // the directory the user wants may simply not be in the list.
  const [truncation, setTruncation] = React.useState(null)
  // Tri-state: `true` = writable, `false` = not, `null` = not judged yet
  // (browsing never probes; the verdict is a second, non-blocking request).
  const [writable, setWritable] = React.useState(null)
  // Explains a failed verdict request, so the disabled create button is
  // never a dead end: the hint names the reason and offers a retry.
  const [writableError, setWritableError] = React.useState(null)
  const [loading, setLoading] = React.useState(false)
  const [loadError, setLoadError] = React.useState(null)
  const [creating, setCreating] = React.useState(false)
  const [createError, setCreateError] = React.useState(null)
  // A host-key refusal keeps its structured comparison apart from the
  // message: the card needs both fingerprints, and only the confirmed
  // action may forget the recorded key.
  const [loadMismatch, setLoadMismatch] = React.useState(null)
  const [loadUnpinned, setLoadUnpinned] = React.useState(null)
  const [loadKeyBusy, setLoadKeyBusy] = React.useState(false)
  const [loadKeyError, setLoadKeyError] = React.useState(null)
  const [createMismatch, setCreateMismatch] = React.useState(null)
  const [createUnpinned, setCreateUnpinned] = React.useState(null)
  const [createKeyBusy, setCreateKeyBusy] = React.useState(false)
  const [createKeyError, setCreateKeyError] = React.useState(null)
  // Inline second confirmation for a directory whose scope overlaps (or
  // contains) folders the edited workspace already lists.
  const [confirmBroad, setConfirmBroad] = React.useState(false)
  // Read the structured comparison inline rather than through a module
  // helper: tests lift this component out of its chunk with a fixed stub
  // set, so only names the component itself defines may sit on plain paths.
  const mismatchFrom = (failure) => (failure?.code === 'hostKeyMismatch' && failure?.mismatch != null ? failure.mismatch : null)
  const unpinnedFrom = (failure) => (failure?.code === 'hostKeyUnpinned' && failure?.unpinned != null ? failure.unpinned : null)
  // What the last listing asked for, so recovery re-runs that same target
  // (a failed preview must not silently become a reload of the old directory).
  const lastLoadRef = React.useRef({ target: null, preview: false })
  // The row the user PICKED, as a full path — the workspace root that will
  // be created. Single click picks, double click still enters; without this
  // the only way to create a workspace at a subdirectory was to enter it and
  // then create at the directory you were standing in. One path, not a set:
  // this dialog creates exactly one workspace.
  const [picked, setPicked] = React.useState(null)
  const loadSeq = React.useRef(0)
  const writableUrlRef = React.useRef('')

  React.useEffect(() => {
    let cancelled = false
    fetchJson(API.hosts)
      .then((data) => {
        if (cancelled) return
        const list = data.hosts ?? []
        setHosts(list)
        if (list.length > 0) setAlias(list[0].alias)
      })
      .catch((err) => { if (!cancelled) setHostsError(err.message) })
    return () => { cancelled = true }
  }, [])

  // Same rule as the browser dialog: the chooser may point the workspace at
  // a directory the capped listing never shows, so the path is editable.
  const [pathDraft, setPathDraft] = React.useState('')
  // A host switch must not carry the previous host's path (or a pending
  // preview of it) across: those rows and that draft belong to the old
  // alias, and the new host's login directory is about to arrive. Runs
  // before the listing effect below for exactly that reason.
  React.useEffect(() => {
    setPathDraft('')
    setPath(null)
    setListing(null)
    setPicked(null)
    setWritable(null)
    setWritableError(null)
    setLoadMismatch(null)
    setLoadUnpinned(null)
    setLoadKeyError(null)
    setCreateMismatch(null)
    setCreateUnpinned(null)
    setCreateKeyError(null)
    setDefaultDirFallback(null)
  }, [alias])

  /**
   * Ask for the write verdict after the entries are already on screen. Never
   * awaited by the listing, so a slow probe delays nothing. `loadSeq` discards
   * an answer for a directory the user has already left; there is no polling,
   * timer or cache — at most one extra request per listing, re-sent only when
   * the user retries.
   */
  const probeWritable = React.useCallback((url, seq) => {
    writableUrlRef.current = url
    fetchJson(url).then((data) => {
      if (seq !== loadSeq.current) return
      const verdict = listingWritable(data)
      if (verdict === null) {
        setWritable(null)
        return
      }
      setWritable(verdict)
      setWritableError(null)
    }, (err) => {
      if (seq !== loadSeq.current) return
      setWritable(null)
      setWritableError(err instanceof Error ? err.message : String(err))
    })
  }, [])

  /** Retry the verdict in place; the current sequence guards the answer. */
  const recheckWritability = () => {
    if (writableUrlRef.current === '') return
    setWritableError(null)
    probeWritable(writableUrlRef.current, loadSeq.current)
  }

  const loadDir = React.useCallback(async (target, options = {}) => {
    if (alias === '') return 'stale'
    const preview = options.preview === true
    const seq = ++loadSeq.current
    // A new listing invalidates the pick: the row it named may not be in the
    // answer, and creating at a directory the list no longer shows is the
    // one failure this state must never produce.
    setPicked(null)
    // Only a NAVIGATION publishes the target before the answer; a preview
    // must not point "create workspace" at a path still being typed.
    if (!preview && typeof target === 'string' && target !== '') {
      const dir = directoryPath(target)
      setPath(dir)
      // Same contract as the browser dialog: the slash marks "inside".
      setPathDraft(directoryDraft(dir))
    }
    lastLoadRef.current = { target, preview }
    setLoading(true)
    setLoadError(null)
    setTruncation(null)
    setWritable(null)
    setWritableError(null)
    setLoadMismatch(null)
    setLoadUnpinned(null)
    setLoadKeyError(null)
    if (!preview) setListing(null)
    try {
      const query = typeof target === 'string' && target !== '' ? `&path=${encodeURIComponent(target)}` : ''
      // `dirs=1`: the chooser can create a workspace only from a
      // directory, so the server filters before applying the cap and the
      // totals below count the rows that are actually shown. With "show
      // files" on, the request drops it: files become context rows and the
      // cap counts both kinds, directories first.
      const listingQuery = pickerShowsFiles() ? '' : '&dirs=1'
      const requestUrl = `${API.ls}?alias=${encodeURIComponent(alias)}${query}&limit=${BROWSE_LIST_LIMIT}${listingQuery}`
      const data = await fetchJson(requestUrl)
      if (seq !== loadSeq.current) return 'stale'
      setListing(sortPickerEntries(data.entries))
      // Truncation matters MORE here than in the browser dialog: this list
      // is how the user picks the workspace root, and a directory missing
      // from it is a workspace they cannot create.
      setTruncation(data.truncated === true
        ? { total: typeof data.total === 'number' ? data.total : 0 }
        : null)
      const shown = typeof data.path === 'string' && data.path !== '' ? data.path : target
      if (typeof shown === 'string' && shown !== '') {
        const dir = directoryPath(shown)
        setPath(dir)
        if (!preview) setPathDraft(directoryDraft(dir))
      }
      const verdict = listingWritable(data)
      setWritable(verdict)
      // An unjudged listing asks for the verdict separately, so the entries
      // on screen are not held back by the probe. A server that already
      // answered a boolean needs no second request.
      if (verdict === null) probeWritable(`${requestUrl}&withWritable=1`, seq)
      return 'ok'
    } catch (err) {
      if (seq !== loadSeq.current) return 'stale'
      setLoadError(err.message)
      setLoadMismatch(mismatchFrom(err))
      setLoadUnpinned(unpinnedFrom(err))
      return 'failed'
    } finally {
      if (seq === loadSeq.current) setLoading(false)
    }
  }, [alias, probeWritable])

  const fragment = usePathDraftPreview({ draft: pathDraft, currentDir: path, listing, loadDir })
  const entries = narrowDirectoryEntries(listing, fragment)

  // The first directory is the host's saved default when it has one. A stored
  // path that no longer lists (deleted, unreadable, another account) falls
  // back to the login directory once, with a note, so it can never strand the
  // dialog; a host without a default keeps the login-directory start.
  React.useEffect(() => {
    let cancelled = false
    const start = async () => {
      if (alias === '') return
      const host = (hosts ?? []).find(item => item.alias === alias)
      const stored = typeof host?.defaultDir === 'string' ? host.defaultDir.trim() : ''
      const preferred = stored.startsWith('/') ? stored : ''
      if (preferred === '') {
        setDefaultDirFallback(null)
        await loadDir(null)
        return
      }
      const outcome = await loadDir(preferred)
      if (cancelled || outcome === 'stale') return
      if (outcome === 'ok') {
        setDefaultDirFallback(null)
        return
      }
      setDefaultDirFallback(preferred)
      await loadDir(null)
    }
    void start()
    return () => { cancelled = true }
  }, [loadDir, hosts, alias])

  const handleEntry = (entry) => {
    if (path == null) return
    loadDir(childDirectoryPath(path, entry.name))
  }

  // What "create" acts on: the picked row when there is one, else the
  // directory being listed. Derived, never stored — a stored root would
  // survive a refresh that removed the row it named.
  const target = picked ?? path

  // The workspace name follows the selected directory until the user types in
  // the name field; from then on their spelling wins, including across a host
  // switch. The root has no basename, so it falls back to the host alias.
  const suggestedName = (() => {
    if (typeof target !== 'string' || target === '') return ''
    const trimmed = target.replace(/\/+$/u, '')
    if (trimmed === '') return alias
    const cut = trimmed.lastIndexOf('/')
    const base = cut >= 0 ? trimmed.slice(cut + 1) : trimmed
    return base === '' ? alias : base
  })()
  React.useEffect(() => {
    if (isAddFolder || nameTouched || suggestedName === '') return
    setName(suggestedName)
  }, [isAddFolder, nameTouched, suggestedName])

  // A confirmation names one target; moving the pick invalidates it, or the
  // second click would mount a directory the user never confirmed.
  React.useEffect(() => { setConfirmBroad(false) }, [target])

  // Root is never addable as an additional directory: `workspace-write` would
  // hand the session the whole host. The server enforces the same rule; the
  // dialog refuses to even submit it.
  const forbiddenTarget = isAddFolder && normalizePickedFolderPath(target ?? '') === '/'

  const handleUp = () => {
    if (path == null) return
    // Same normalization as the browser dialog: a typed trailing slash is
    // not a segment.
    const dir = path.replace(/\/+$/u, '') || '/'
    if (dir === '/') return
    const idx = dir.lastIndexOf('/')
    loadDir(idx <= 0 ? '/' : dir.slice(0, idx))
  }

  const mountRemote = async () => {
    setCreating(true)
    setCreateError(null)
    setCreateMismatch(null)
    setCreateUnpinned(null)
    setCreateKeyError(null)
    try {
      const result = await fetchJson(API.mount, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(isAddFolder
          ? buildAddFolderMountBody({ alias, target, leaseToken })
          : { alias, remotePath: target, title: name.trim(), register: true }),
      })
      if (!result.ok) throw new Error(result.error ?? 'unknown')
      if (isAddFolder) {
        // Adding a folder registers nothing, so there is no new mark to fold
        // in: hand the canonical spelling to the owner, which closes the flow.
        const added = normalizePickedFolderPath(result.workspacePath)
        const accept = typeof onPicked === 'function' ? onPicked : onCreated
        if (typeof accept === 'function') accept(added)
        return
      }
      // Fold the fresh registration into the mark source so the row DSH is
      // about to render already wears the remote mark.
      refreshRemoteWorkspaceMarks()
      // Stays disabled while the owner adopts the workspace.
      onCreated(result.workspacePath)
    } catch (err) {
      setCreateError(t(isAddFolder ? 'editFolder.remoteAddFail' : 'remote.createFail', { msg: err.message }))
      setCreateMismatch(mismatchFrom(err))
      setCreateUnpinned(unpinnedFrom(err))
      setCreating(false)
    }
  }

  const handleCreate = async () => {
    if (isAddFolder) {
      // A root target is refused above, so it never reaches the confirmation.
      if (forbiddenTarget) return
      if (!confirmBroad && needsFolderScopeConfirm(scopeFolderTarget(alias, target), existingFolderPaths)) {
        setConfirmBroad(true)
        return
      }
    }
    await mountRemote()
  }

  const confirmBroadAdd = async () => {
    setConfirmBroad(false)
    await mountRemote()
  }

  /**
   * Recover a refused host key: forget the recorded key the user confirmed,
   * then replay only the operation that failed. A failed forget or replay
   * stays on the card as its reason; nothing is retried behind the user's back.
   */
  const retryAfterForget = async (kind) => {
    const setBusy = kind === 'load' ? setLoadKeyBusy : setCreateKeyBusy
    const setFailure = kind === 'load' ? setLoadKeyError : setCreateKeyError
    const current = kind === 'load' ? loadMismatch : createMismatch
    setBusy(true)
    setFailure(null)
    try {
      const forgetAlias = typeof current?.alias === 'string' && current.alias !== '' ? current.alias : alias
      await forgetHostKeyFor(forgetAlias)
      if (kind === 'load') {
        setLoadMismatch(null)
        const last = lastLoadRef.current
        await loadDir(last.target, { preview: last.preview })
      } else {
        setCreateMismatch(null)
        await mountRemote()
      }
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  /**
   * Pin the fingerprint the user confirmed on first connect, then replay the
   * failed listing or create. A trust failure stays on its card.
   */
  const retryAfterTrust = async (kind) => {
    const setBusy = kind === 'load' ? setLoadKeyBusy : setCreateKeyBusy
    const setFailure = kind === 'load' ? setLoadKeyError : setCreateKeyError
    const current = kind === 'load' ? loadUnpinned : createUnpinned
    setBusy(true)
    setFailure(null)
    try {
      const trustAlias = typeof current?.alias === 'string' && current.alias !== '' ? current.alias : alias
      await trustHostKeyFor(trustAlias, current?.presented)
      if (kind === 'load') {
        setLoadUnpinned(null)
        const last = lastLoadRef.current
        await loadDir(last.target, { preview: last.preview })
      } else {
        setCreateUnpinned(null)
        await mountRemote()
      }
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  // `writable !== true`: an unjudged directory must block creation just like
  // an unwritable one, so a workspace never mounts on a guess.
  const createDisabled = creating || busy || alias === '' || path == null || loading || loadError != null || writable !== true || forbiddenTarget

  // The create POST must not be abandoned mid-flight; `busy` belongs to the
  // owner and covers the workspace it is adopting.
  const dismissBackdrop = () => { if (!creating && !busy) onCancel() }

  const dialog = useDialogA11y({
    onClose: onCancel,
    busy: creating || busy,
    label: t(isAddFolder ? 'editFolder.remoteTitle' : 'remote.title'),
  })
  const backdropClass = isAddFolder ? 'sshwsp-backdrop sshwsp-backdrop-nested' : 'sshwsp-backdrop'
  return modalLayer(jsxs('div', { className: backdropClass, ...backdropDismiss(dismissBackdrop), children: [
    jsxs('div', { className: 'sshwsp-dialog sshwsp-dialog-fill', ...dialog.props, ref: dialog.bodyRef, tabIndex: -1, onClick: (e) => e.stopPropagation(), children: [
      jsxs('div', { className: 'sshwsp-dlg-head', children: [
        jsx('h2', { id: dialog.titleId, children: t(isAddFolder ? 'editFolder.remoteTitle' : 'remote.title') }),
        jsx('button', {
          className: 'sshwsp-icon-btn',
          'aria-label': t('dialog.close'),
          onClick: onCancel,
          children: React.createElement(CloseIcon, { size: 14 }),
        }),
      ]}),
      jsxs('div', { className: 'sshwsp-dialog-body', children: [
        jsxs('div', { className: 'sshwsp-form', children: [
          isAddFolder && jsx('div', { className: 'sshwsp-field-hint', children: t('editFolder.remoteDesc') }),
          !isAddFolder && jsxs('div', { className: 'sshwsp-field', children: [
            jsx('span', { className: 'sshwsp-field-label', children: t('remote.name') }),
            jsx('input', {
              className: 'sshwsp-input',
              value: name,
              placeholder: t('remote.namePlaceholder'),
              disabled: creating,
              onChange: (e) => { setNameTouched(true); setName(e.target.value) },
            }),
          ]}),
          jsxs('div', { className: 'sshwsp-field', children: [
            jsx('span', { className: 'sshwsp-field-label', children: t('remote.host') }),
            jsxs('div', { style: { position: 'relative', display: 'flex', alignItems: 'center' }, children: [
              // The plugin's own remote mark, not a globe: this picker is the
              // plugin's, and every remote thing in it already wears that mark.
              jsx('span', {
                className: 'sshwsp-select-adorn',
                children: React.createElement(RemoteMarkIcon, { size: 16 }),
              }),
              jsx('select', {
                className: 'sshwsp-select',
                style: { paddingLeft: 30 },
                value: alias,
                disabled: hosts == null || creating || (hosts ?? []).every(host => host.enabled === false),
                onChange: (e) => setAlias(e.target.value),
                children: (hosts ?? []).filter(host => host.enabled !== false).map((host) => jsx('option', { key: host.alias, value: host.alias, children: host.alias })),
              }),
              hosts != null && hosts.length > 0 && hosts.every(host => host.enabled === false) &&
                jsx('div', { className: 'sshwsp-empty-detail', children: t('hosts.allOff') }),
            ]}),
          ]}),
          jsxs('div', { className: 'sshwsp-field', children: [
            jsx('span', { className: 'sshwsp-field-label', children: t('remote.dir') }),
            jsxs('div', { className: 'sshwsp-pathbar', children: [
              jsx('button', {
                className: 'sshwsp-icon-btn',
                'aria-label': t('remote.up'),
                disabled: path == null || path === '/' || creating,
                onClick: handleUp,
                children: React.createElement(ArrowLeftIcon, { size: 14 }),
              }),
              jsx('input', {
                className: 'sshwsp-pathbar-path sshwsp-path-input',
                'aria-label': t('remote.path'),
                value: pathDraft,
                placeholder: '/',
                spellCheck: false,
                autoComplete: 'off',
                disabled: creating,
                onChange: (e) => setPathDraft(e.target.value),
                onKeyDown: (e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    const next = pathDraft.trim()
                    // Same contract as the browser dialog: the preview
                    // follows the draft, and Enter still forces a listing so
                    // a typo answers with an error instead of silence.
                    if (next.startsWith('/') && directoryPath(next) !== path) loadDir(directoryPath(next))
                    else setPathDraft(directoryDraft(path ?? ''))
                  } else if (e.key === 'Escape') setPathDraft(directoryDraft(path ?? ''))
                },
                // No `onBlur` reset: rows are entered by double click, and
                // the first click blurs the input — un-filtering there would
                // move the row out from under the second click.
              }),
            ]}),
            jsx('div', { className: 'sshwsp-dirlist-hint', children: t('remote.enterHint') }),
          ]}),
        ]}),
        path != null && !loading && loadError == null && writable === false && jsx('div', { className: 'sshwsp-warn', children: t('remote.notWritable') }),
        path != null && !loading && loadError == null && writable === null && writableError === null && jsx('div', { className: 'sshwsp-field-hint', children: t('remote.writableChecking') }),
        path != null && !loading && loadError == null && writable === null && writableError !== null && jsxs('div', { className: 'sshwsp-warn', children: [
          jsx('div', { children: t('remote.writableUnknown', { msg: writableError }) }),
          jsx('button', { className: 'sshwsp-btn', onClick: recheckWritability, children: t('remote.retry') }),
        ]}),
        truncation != null && jsx('div', { className: 'sshwsp-warn', role: 'status', children: t('remote.truncated', { total: truncation.total }) }),
        createError != null && createUnpinned == null && jsx('div', { className: 'sshwsp-warn', children: createError }),
        defaultDirFallback !== null && jsx('div', { className: 'sshwsp-warn', role: 'status', children: t('remote.defaultDirFallback', { path: defaultDirFallback }) }),
        loadMismatch != null && jsx(HostKeyMismatchCard, {
          mismatch: loadMismatch,
          t,
          busy: loadKeyBusy,
          error: loadKeyError,
          onConfirm: () => { void retryAfterForget('load') },
        }),
        createMismatch != null && jsx(HostKeyMismatchCard, {
          mismatch: createMismatch,
          t,
          busy: createKeyBusy || creating,
          error: createKeyError,
          onConfirm: () => { void retryAfterForget('create') },
        }),
        loadUnpinned != null && jsx(HostKeyFirstTrustCard, {
          alias: loadUnpinned.alias ?? alias,
          unpinned: loadUnpinned,
          t,
          busy: loadKeyBusy,
          error: loadKeyError,
          onConfirm: () => { void retryAfterTrust('load') },
        }),
        createUnpinned != null && jsx(HostKeyFirstTrustCard, {
          alias: createUnpinned.alias ?? alias,
          unpinned: createUnpinned,
          t,
          busy: createKeyBusy || creating,
          error: createKeyError,
          onConfirm: () => { void retryAfterTrust('create') },
        }),
        jsx('div', { className: 'sshwsp-dirlist', children:
          hostsError != null
            ? jsx('div', { className: 'sshwsp-empty', children: t('remote.hostsFail', { msg: hostsError }) })
            : hosts != null && hosts.length === 0
              ? jsx('div', { className: 'sshwsp-empty', children: t('panel.empty') })
              : loading && listing == null
                ? jsx('div', { className: 'sshwsp-empty', children: t('remote.loading') })
                : loadError != null && loadUnpinned == null
                  ? jsx('div', { className: 'sshwsp-empty', children: t('remote.loadError', { msg: loadError }) })
                  : (entries?.length ?? 0) === 0
                    ? jsx('div', { className: 'sshwsp-empty', children: fragment === '' ? t('remote.empty') : t('remote.noMatch') })
                    : entries.map((entry) => {
                        // Same two gestures as the browse dialog: a single
                        // click PICKS the row as the workspace root, a double
                        // click enters it, and a keyboard activation (the
                        // `detail === 0` click React sends) picks — pressing
                        // Enter again on the picked row enters it, so the
                        // path exists without a pointer.
                        //
                        // A FILE row is context, not a choice: a workspace
                        // root must be a directory, so the row carries no
                        // handler and cannot become the create target.
                        if (entry.type !== 'directory') {
                          return jsx('div', {
                            key: entry.name,
                            className: 'sshwsp-entry sshwsp-entry-file',
                            title: t('browser.fileHint'),
                            children: [
                              jsx('span', { className: 'sshwsp-entry-icon', children: React.createElement(FileIcon) }),
                              jsx('span', { className: 'sshwsp-entry-name', children: entry.name }),
                            ],
                          })
                        }
                        const full = path == null ? null : childDirectoryPath(path, entry.name)
                        const isPicked = full !== null && full === picked
                        return jsxs('button', {
                          key: entry.name,
                          type: 'button',
                          className: isPicked
                            ? 'sshwsp-entry sshwsp-entry-dir sshwsp-entry-picked'
                            : 'sshwsp-entry sshwsp-entry-dir',
                          'aria-current': isPicked ? 'true' : undefined,
                          disabled: creating,
                          onClick: (event) => {
                            if (event.detail === 0 && isPicked) { handleEntry(entry); return }
                            setPicked(full)
                          },
                          onDoubleClick: () => handleEntry(entry),
                          children: [
                            jsx('span', { className: 'sshwsp-entry-icon', children: React.createElement(FolderIcon) }),
                            jsx('span', { className: 'sshwsp-entry-name', children: entry.name }),
                          ],
                        })
                      })
        }),
        // The root is stated in words, not only in a tooltip and a highlight:
        // picking a row changes what the button does while the path bar keeps
        // showing the directory being listed, and those two disagreeing
        // silently is how a workspace lands somewhere the user did not mean.
        // It sits UNDER the list, next to the button it names — above the
        // rows it was a caption the eye skipped on the way to the listing.
        isAddFolder && forbiddenTarget && jsx('div', { className: 'sshwsp-warn', children: t('editFolder.rootForbidden') }),
        isAddFolder && confirmBroad && jsxs('div', { className: 'sshwsp-warn', role: 'alert', children: [
          jsx('div', { children: t('editFolder.scopeConfirm', { path: target ?? '' }) }),
          jsxs('div', { className: 'sshwsp-form-row', children: [
            jsx('button', { className: 'sshwsp-btn', disabled: creating, onClick: () => setConfirmBroad(false), children: t('editFolder.scopeCancel') }),
            jsx('button', { className: 'sshwsp-btn sshwsp-btn-primary', disabled: creating, onClick: () => { void confirmBroadAdd() }, children: t('editFolder.scopeConfirmOk') }),
          ]}),
        ]}),
        target != null && jsx('div', { className: 'sshwsp-picked', children: isAddFolder ? t('editFolder.remotePicked', { path: target }) : t('remote.picked', { path: target }) }),
      ]}),
      jsxs('div', { className: 'sshwsp-dialog-footer', children: [
        jsx('button', { className: 'sshwsp-btn', disabled: creating, onClick: onCancel, children: t('remote.cancel') }),
        jsx('button', {
          className: 'sshwsp-btn sshwsp-btn-primary',
          disabled: createDisabled,
          onClick: handleCreate,
          // Names the directory this click will actually register — the
          // picked row if there is one, otherwise the listed directory.
          title: target ?? undefined,
          children: creating
            ? (isAddFolder ? t('editFolder.remoteAdding') : t('remote.creating'))
            : (isAddFolder ? t('editFolder.remoteAdd') : t('remote.create')),
        }),
      ]}),
    ]}),
  ]}))
}

/**
 * Occupant of `sidebar.workspaces.directoryFlow` and
 * `conversation.hero.workspace.directoryFlow`. The first step is a local /
 * remote chooser: local renders the installed in-app browser
 * ({@link resolveBrowseFlow}) and falls back to the native picker bridge
 * when this deployment has none; remote opens
 * {@link RemoteWorkspaceDialog} and mounts the chosen directory before
 * handing the canonical `ssh://` path to the owner.
 */
function AddWorkspaceFlow ({ open, busy, onPicked, onCancel, onError, pick, localFlow, forwarder, renderFactorySlot, t }) {
  const [mode, setMode] = React.useState('choose')
  const [picking, setPicking] = React.useState(false)

  React.useEffect(() => {
    if (!open) {
      setMode('choose')
      setPicking(false)
    }
  }, [open])

  // Resolved on every render, but cached per registration (see
  // resolveBrowseFlow): a fresh component type or listing callback per
  // frame would reset the browser instead of painting it. Only the local
  // mode needs it, and the owner's `open` conversation (open / busy /
  // onPicked / onCancel) is passed through unchanged, so the dialog closes,
  // commits and reports exactly as the shipped occupant's would.
  const browse = mode === 'local' && typeof localFlow === 'function' ? localFlow() : null
  // DSH >= 0.2.3 composes the pickers through a slot factory: the hole holds
  // `DirectoryFlowOutlet`, which forwards to the `directory.browser` factory
  // (browse or native, whichever this Host resolved). The shipped occupant
  // is shadowed by this plugin, so the local branch renders that same
  // factory itself — through the renderer-provided `renderFactorySlot` — in
  // the exact shape the outlet would hand it.
  const viaFactory = typeof forwarder === 'function' && forwarder() === true &&
    typeof renderFactorySlot === 'function'

  const handleLocal = async () => {
    // Prefer the installed in-app browser: it is the only local picking
    // surface that works when the composed directoryPicker serves `browse`
    // alone (`pick()` needs `native`).
    if (typeof localFlow === 'function' && localFlow() !== null) {
      setMode('local')
      return
    }
    if (viaFactory) {
      setMode('local')
      return
    }
    setPicking(true)
    try {
      const picked = await pick()
      if (typeof picked === 'string' && picked !== '') onPicked(picked)
      else onCancel()
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err))
    } finally {
      setPicking(false)
    }
  }

  if (!open) return null
  if (browse !== null) {
    return React.createElement(browse.component, {
      ...browse.props,
      open: true,
      busy,
      onPicked,
      onCancel,
      onError,
    })
  }
  if (mode === 'local' && viaFactory) {
    return renderFactorySlot(
      'directory.browser',
      { open: true, busy, onPicked, onCancel, onError },
      { fallback: null },
    )
  }
  if (mode === 'remote') {
    return React.createElement(RemoteWorkspaceDialog, {
      t,
      busy,
      onCancel,
      onCreated: (workspacePath) => onPicked(workspacePath),
    })
  }
  return React.createElement(AddChooser, {
    t,
    busy,
    picking,
    onLocal: handleLocal,
    onRemote: () => setMode('remote'),
    onCancel,
  })
}

/**
 * Occupant of `workspace.dialogs.directoryFlow` — the "+ add folder" flow of
 * the edit-workspace dialog. The flow owner props carry no workspace identity,
 * so the dialog's folder rows are the single piece of evidence: their second
 * direct span carries the raw path and any `ssh://` row means the workspace is
 * remote. An unreadable or empty list is fail-closed (`onError` once), never a
 * guess: an unknown workspace must not open the local picker.
 *
 * Remote: straight to {@link RemoteWorkspaceDialog} in `add-folder` mode (no
 * chooser, no workspace name). Local: the composed `directory.browser` factory
 * exactly as the shipped outlet renders it, falling back to the installed
 * browse flow or the native picker bridge on hosts without a factory.
 */
function EditProjectDirectoryFlow (props) {
  const {
    open, busy, onPicked, onCancel, onError, renderFactorySlot,
    pick, localFlow, t, reconcileLeases, readFolderTitles, registerLeaseToken,
  } = props
  const [identity, setIdentity] = React.useState(null)
  const [fallbackLocal, setLocalFallback] = React.useState(false)
  const [browseFlow, setBrowseFlow] = React.useState(null)
  const folderTitlesRef = React.useRef([])
  const reportedRef = React.useRef(false)
  const wasOpenRef = React.useRef(false)
  const factoryEmptyRef = React.useRef(false)
  const leaseTokenRef = React.useRef(null)
  // When an outer slot wrapper (EditProjectFlowSlot) holds and releases lease
  // tokens, this component's unmount is NOT the end of the outer dialog: it
  // unmounts on every picker close, including the close right after a pick.
  const releaseLocallyRef = React.useRef(typeof registerLeaseToken !== 'function')
  releaseLocallyRef.current = typeof registerLeaseToken !== 'function'
  if (leaseTokenRef.current === null) leaseTokenRef.current = newLeaseToken()

  // Lease reconciliation is best-effort everywhere it is triggered: it only
  // reclaims mounts nobody kept, so a failed request must never block a picker.
  // Releasing this flow's own token on close is what makes a cancelled folder
  // leave on that reconcile instead of lingering for the full TTL.
  const reconcile = (releaseToken = false) => {
    try {
      if (typeof reconcileLeases !== 'function') return
      const options = releaseToken ? { release: [leaseTokenRef.current] } : undefined
      const pending = reconcileLeases(options)
      if (pending != null && typeof pending.catch === 'function') {
        pending.catch((err) => { console.warn('ssh-workspace: lease reconcile failed', err) })
      }
    } catch (err) {
      console.warn('ssh-workspace: lease reconcile failed', err)
    }
  }

  // Teardown is the one signal both "save" and "cancel" leave behind: the
  // edit dialog unmounts this occupant either way, and an unsaved pending
  // mount must not outlive the dialog. Saved folders live in environment
  // resources, so dropping this token cannot unmount them.
  React.useEffect(() => {
    const onPageHide = () => {
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function' && typeof Blob !== 'undefined') {
          navigator.sendBeacon(API.extraDirLeasesReconcile, new Blob(['{}'], { type: 'application/json' }))
        }
      } catch (err) {
        console.warn('ssh-workspace: pagehide lease reconcile failed', err)
      }
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', onPageHide)
    }
    return () => {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('pagehide', onPageHide)
      }
      if (releaseLocallyRef.current) reconcile(true)
    }
  }, [])

  React.useEffect(() => {
    if (open !== true) {
      reportedRef.current = false
      folderTitlesRef.current = []
      setIdentity(null)
      setLocalFallback(false)
      setBrowseFlow(null)
      if (wasOpenRef.current) {
        wasOpenRef.current = false
        if (releaseLocallyRef.current) reconcile(true)
        leaseTokenRef.current = newLeaseToken()
      }
      return
    }
    wasOpenRef.current = true
    if (typeof registerLeaseToken === 'function') registerLeaseToken(leaseTokenRef.current)
    reconcile()
    const titles = typeof readFolderTitles === 'function' ? readFolderTitles() : readEditingFolderTitles()
    folderTitlesRef.current = Array.isArray(titles) ? titles.filter(title => typeof title === 'string' && title !== '') : []
    const next = classifyEditingFolderPaths(folderTitlesRef.current)
    setIdentity(next)
    if (next === 'unknown' && reportedRef.current !== true) {
      // Once per open: the owner closes the flow on onError, and a second
      // report would fight the first one's error row.
      reportedRef.current = true
      if (typeof onError === 'function') onError('无法识别工作区类型')
    }
  }, [open])

  const handlePickedLocal = (value) => {
    const path = normalizePickedFolderPath(value)
    if (path.startsWith('ssh://')) {
      if (typeof onError === 'function') onError('Local workspace only accepts local folders')
      return
    }
    if (path !== '' && typeof onPicked === 'function') onPicked(path)
  }

  const handlePickedRemote = (value) => {
    const path = normalizePickedFolderPath(value)
    if (!path.startsWith('ssh://')) {
      if (typeof onError === 'function') onError('Remote folder pick must be an ssh:// path')
      return
    }
    if (typeof onPicked === 'function') onPicked(path)
  }

  // Local fallback when the composed factory is absent (an older host) or
  // came back empty: the installed in-app browse flow first, then the native
  // picker bridge — the same order `AddWorkspaceFlow` uses.
  React.useEffect(() => {
    if (open !== true || identity !== 'local') return
    if (typeof renderFactorySlot === 'function' && !fallbackLocal) return
    const resolved = typeof localFlow === 'function' ? localFlow() : null
    if (resolved !== null && resolved !== undefined) {
      setBrowseFlow(resolved)
      return
    }
    let active = true
    setBrowseFlow(null)
    Promise.resolve()
      .then(() => (typeof pick === 'function' ? pick() : null))
      .then((picked) => {
        if (!active) return
        if (typeof picked === 'string' && picked !== '') handlePickedLocal(picked)
        else if (typeof onCancel === 'function') onCancel()
      })
      .catch((err) => {
        if (active && typeof onError === 'function') onError(err instanceof Error ? err.message : String(err))
      })
    return () => { active = false }
  }, [open, identity, fallbackLocal])

  // A factory that renders nothing means this host has no local picker to
  // show: drop to the fallback next frame instead of leaving an empty flow.
  React.useEffect(() => {
    if (open === true && identity === 'local' && !fallbackLocal && factoryEmptyRef.current) setLocalFallback(true)
  }, [open, identity, fallbackLocal])

  if (open !== true || identity === null || identity === 'unknown') return null
  if (identity === 'local') {
    if (typeof renderFactorySlot === 'function' && !fallbackLocal) {
      const factory = renderFactorySlot(
        'directory.browser',
        { open: true, busy: Boolean(busy), onPicked: handlePickedLocal, onCancel, onError },
        { fallback: null },
      )
      factoryEmptyRef.current = factory == null
      if (factory != null) return factory
    }
    if (browseFlow !== null) {
      return React.createElement(browseFlow.component, {
        ...browseFlow.props,
        open: true,
        busy,
        onPicked: handlePickedLocal,
        onCancel,
        onError,
      })
    }
    return null
  }
  return React.createElement(RemoteWorkspaceDialog, {
    mode: 'add-folder',
    t,
    busy,
    leaseToken: leaseTokenRef.current,
    existingFolderPaths: folderTitlesRef.current,
    onCancel,
    onPicked: handlePickedRemote,
  })
}
EditProjectDirectoryFlow.sshwspFlowSlot = true

export {
  CHUNK,
  AddChooser,
  RemoteWorkspaceDialog,
  AddWorkspaceFlow,
  EditProjectDirectoryFlow,
  EDIT_PROJECT_FOLDER_SELECTOR,
  readEditingFolderTitles,
  classifyEditingFolderPaths,
  normalizePickedFolderPath,
  needsFolderScopeConfirm,
  buildAddFolderMountBody,
}
