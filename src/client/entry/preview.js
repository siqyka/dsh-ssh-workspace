import * as React from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import {
  renderMenuDom,
} from './file-panel-actions.js'
import {
  translate,
} from './apply.js'
import {
  API,
  FORGE_TAB_GRACE_MS,
  absentForgeHook,
  aliasOfSession,
  fetchJson,
  forgeFaceOf,
  forgeHookCache,
  forgeTabShadowDisposers,
  hasSlotTabHook,
  identity,
  isForgeTabEntry,
  isUsableForgeSplit,
  officialTranslateSeat,
  setForgeTabShadowDisposers,
  splitForgeFace,
} from './bindings.js'

// =========================================================================
// Change-request tab: recent commit history
// =========================================================================
function resolveForgeTab (ctx, key) {
  let entries
  try {
    entries = ctx?.slots?.entries?.('sidebar.right.pane.tab') ?? []
  } catch {
    // A missing or reshaped registry is "no official panel", never a crash
    // inside the sidebar layout.
    return null
  }
  for (const entry of entries) {
    if (!isForgeTabEntry(entry, key)) continue
    // Identity catches this materialization; the marker catches a shadow
    // from an earlier one, avoiding recursive wrapper rendering after HMR.
    if (entry.component === ForgeTabWithHistory || entry.component.sshwspForgeShadow === true) continue
    try {
      if (typeof ctx.slots?.isLive === 'function' && ctx.slots.isLive(entry) !== true) continue
    } catch { /* no liveness view — take the registration as live */ }
    return entry
  }
  return null
}

/**
 * Whether an official entry is renderable. 0.2.x carries an inject face and
 * is judged by `isUsableForgeSplit`; 0.3.0's thin shell has no face by
 * design, so that split machinery must not judge it.
 *
 * @param {object|null} entry
 * @param {string} sessionId
 * @returns {boolean}
 */
function isUsableOfficial (entry, sessionId) {
  if (entry === null || entry === undefined) return false
  if (typeof entry.inject !== 'function') return true
  return isUsableForgeSplit(splitForgeFace(forgeFaceOf(entry, sessionId)))
}
/**
 * Wrap one selector source as a hook: the renderer hands an observableHook
 * and the panel calls `usePanel(selector)`, so a snapshot would throw on
 * first call. Identity stays stable across renders to avoid resubscription.
 */
function forgeHookFor (source) {
  if (source === null || source === undefined) return absentForgeHook
  let hook = forgeHookCache.get(source)
  if (hook === undefined) {
    const subscribe = typeof source.subscribe === 'function'
      ? (notify) => source.subscribe(notify)
      : () => () => {}
    const getSnapshot = typeof source.getSnapshot === 'function'
      ? () => source.getSnapshot()
      : () => undefined
    hook = function useForgeSource (selector) {
      const snapshot = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
      return (typeof selector === 'function' ? selector : identity)(snapshot)
    }
    forgeHookCache.set(source, hook)
  }
  return hook
}

function ForgeTabWithHistory (props) {
  const { ourT, sshWorkspaceCtx: ctx, ourForgeKey, ...officialProps } = props
  const copy = typeof ourT === 'function' ? ourT : (key) => key
  const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
  const official = resolveForgeTab(ctx, ourForgeKey)
  // 0.3.0's review body is a thin seat-props shell; split rules are 0.2.x only.
  const shellShape = official !== null && typeof official.inject !== 'function'
  const split = official === null || shellShape
    ? null
    : splitForgeFace(forgeFaceOf(official, sessionId))
  // Check the official inject face and the seat's tab hook separately; the
  // fail-safe below treats them differently.
  const faceUsable = official !== null && (shellShape || isUsableForgeSplit(split))
  // 0.3.0 shell calls the seat's factory-slot renderer; 0.2.x uses its face.
  const usable = faceUsable && hasSlotTabHook(props) &&
    (shellShape === false || typeof props.renderFactorySlot === 'function')
  // Hand the official panel its own copy seat (different namespace).
  const officialCopy = official === null ? null : officialTranslateSeat(ctx, official)
  // Selector hooks, not snapshot values (see forgeHookFor).
  const usePanel = forgeHookFor(split?.hooks.panel)
  const useHost = forgeHookFor(split?.hooks.host)
  const useLocale = forgeHookFor(split?.hooks.locale)

  // Fail safe for an incompatible upgrade: if no usable official entry
  // appears within the grace period, withdraw the shadow so the cell
  // returns to the official occupant (or the sidebar's error notice).
  // A missing SEAT hook does NOT withdraw: the official entry would crash
  // in the same place, so keeping our readable line is the better failure.
  React.useEffect(() => {
    if (faceUsable) return undefined
    const timer = setTimeout(() => {
      const current = resolveForgeTab(ctx, ourForgeKey)
      if (isUsableOfficial(current, sessionId)) return
      const disposers = forgeTabShadowDisposers
      if (disposers === null) return
      setForgeTabShadowDisposers(null)
      for (const dispose of disposers) {
        try { dispose() } catch { /* already gone */ }
      }
    }, FORGE_TAB_GRACE_MS)
    return () => clearTimeout(timer)
  }, [faceUsable, ctx, sessionId, ourForgeKey])

  return jsxs('div', { className: 'sshwsp-cr-split sshwsp-tokens', children: [
    jsx('div', {
      className: 'sshwsp-cr-official',
      children: usable
        ? shellShape
          ? jsx(official.component, {
            ...officialProps,
            // LAST on purpose: the official copy seat must win over
            // whatever the seat kit happened to carry (the shell entry
            // declares no namespace, so this is usually a no-op).
            ...(officialCopy === null ? {} : { t: officialCopy }),
          })
          : jsx(official.component, {
            ...officialProps,
            usePanel,
            useHost,
            useLocale,
            ...split.rest,
            // LAST on purpose: the official copy seat must win over
            // whatever the seat kit or the official inject face carried.
            ...(officialCopy === null ? {} : { t: officialCopy }),
          })
        : jsx('p', { className: 'sshwsp-cr-history-state', children: copy('history.missingPanel') }),
    }),
    jsx(React.Suspense, { fallback: null, children: jsx(CommitHistorySection, { sessionId, t: copy }) }),
  ]})
}

/**
 * Marks our registration for later module instances and the fail-safe. Set
 * on the function because the slot core drops unknown registration options.
 */
ForgeTabWithHistory.sshwspForgeShadow = true

// ---- the strip, loaded on demand
// Only the appendix is lazy. The shadow itself stays here so a failed chunk
// cannot leave the change-request tab empty.
const CommitHistorySection = React.lazy(async () => {
  const loaded = await require.async('./client.history.js')
  return { default: loaded.CommitHistorySection }
})

// ---- the file editor, loaded on demand
// Lazy preview Edit button carries its panel; a failed chunk costs the
// button but leaves the preview usable.
const FileEditAction = React.lazy(async () => {
  const loaded = await require.async('./client.editor.js')
  return { default: loaded.FileEditAction }
})

/**
 * The lazy button needs its own Suspense boundary: the host slot renderer
 * has only an error boundary, so a raw React.lazy occupant suspends and
 * renders empty with no error. Null fallback avoids a one-frame spinner
 * flicker in the single-row header.
 */
function FileEditActionSlot (props) {
  return jsx(React.Suspense, { fallback: null, children: jsx(FileEditAction, props) })
}

// Same chunk instance as the sidebar editor, sharing its tab/draft store
// and CodeMirror engine.
const ConversationFileEditor = React.lazy(async () => {
  const loaded = await require.async('./client.editor.js')
  return { default: loaded.FileEditorPanel }
})

// =========================================================================
// Preview in conversation (the file view tab)
// =========================================================================
//
// File-view state and rendering live in `client.fileview.js`. This bundle
// keeps synchronous predicates and the last preference because the tree
// bridge must decide whether to claim a click in the same tick. The seam is
// one-way: `installFileView` passes slots, translate, and editor getters.
const fileViewModule = () => require.async('./client.fileview.js')

// Chunk revisions follow THIS file's metadata, so a chunk-only change keeps
// the old URL. Editing this entry publishes a new revision; leave real bytes
// here rather than only a timestamp, and use a forced reload (Ctrl+Shift+R)
// if a style change still appears stale.
/** The installed chunk, or undefined until `apply` has fetched it. */
let fileView = undefined

/**
 * Last synchronous tree-click decision, recorded for `__sshwspProbe()` so
 * click routing can be diagnosed without a reload.
 */

/** The viewing preferences the last `/status` (or save reply) published. */
let savedViewPreferences = { fileView: 'sidebar', showFiles: false, hideComposer: true, editorFontSize: 12, transferPolicy: 'ask' }

/**
 * Mirrors lib/hosts/preferences.js; both chunks read the size synchronously
 * here, and a hand-edited `/status` must not publish an unplaceable size.
 */
const EDITOR_FONT_MIN = 10
const EDITOR_FONT_MAX = 30
function clampFontSize (value) {
  const size = Number(value)
  if (!Number.isFinite(size)) return 12
  return Math.min(EDITOR_FONT_MAX, Math.max(EDITOR_FONT_MIN, Math.round(size)))
}

/**
 * The extension whitelist the file view will show. The bridge decides
 * before reading bytes, so unknown files keep the host preview.
 */
const PREVIEW_TEXT_EXTENSIONS = new Set([
  'c', 'cc', 'cfg', 'cjs', 'conf', 'cpp', 'cs', 'css', 'csv', 'go', 'gradle',
  'h', 'hpp', 'htm', 'html', 'ini', 'java', 'js', 'json', 'jsonc', 'jsx',
  'bat', 'cmd', 'cts', 'kt', 'kts', 'less', 'lua', 'md', 'mdx', 'markdown', 'mjs', 'php', 'plist', 'reg', 'mts',
  'properties', 'proto', 'ps1', 'psm1', 'py', 'rb', 'rs', 'sass', 'scss',
  'sh', 'sql', 'svelte', 'swift', 'toml', 'ts', 'tsx', 'txt', 'vb', 'vue',
  'xml', 'yaml', 'yml', 'zsh',
])

/** Extensionless names conventionally treated as text/Markdown. */
const PREVIEW_TEXT_NAMES = new Set([
  'changelog', 'dockerfile', 'gemfile', 'license', 'makefile', 'procfile',
  'rakefile', 'readme',
])

/**
 * Known-binary suffixes skip the byte sniff and never open as text.
 * Unlisted suffixes stay `unknown` and get sniffed, so new text extensions
 * need no client change.
 */
const PREVIEW_BINARY_EXTENSIONS = new Set([
  '7z', 'avi', 'bin', 'bmp', 'doc', 'docx', 'dll', 'dylib', 'eot', 'epub',
  'exe', 'flac', 'gif', 'gz', 'ico', 'img', 'iso', 'jar', 'jpeg', 'jpg', 'm4a', 'm4v',
  'mkv', 'mov', 'mp3', 'mp4', 'mpeg', 'mpg', 'odp', 'ods', 'odt', 'ogg',
  'ogv', 'otf', 'pdf', 'png', 'ppt', 'pptx', 'rar', 'so', 'tar', 'tgz',
  'ttf', 'wav', 'webm', 'webp', 'woff', 'woff2', 'xls', 'xlsx', 'xz', 'zip',
])

/** Last path segment with case preserved, for tab labels. */
function fileTabName (path) {
  const clean = String(path).replace(/[?#].*$/u, '').replace(/[/\\]+$/u, '')
  const at = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
  return at < 0 ? clean : clean.slice(at + 1)
}

/** The last path segment, lowercased, with any query/fragment noise trimmed. */
function previewNameOf (path) {
  return fileTabName(path).toLowerCase()
}

/** Whether the file view can show this absolute path as text. */
function isPreviewablePath (path) {
  if (typeof path !== 'string' || path === '') return false
  const name = previewNameOf(path)
  if (name === '') return false
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return PREVIEW_TEXT_NAMES.has(name)
  return PREVIEW_TEXT_EXTENSIONS.has(name.slice(dot + 1))
}

// `mdx` stays source: it carries JSX, which the renderer escapes.
const PREVIEW_DOCUMENT_EXTENSIONS = new Set(['md', 'markdown', 'mdown', 'mkd'])
const PREVIEW_DOCUMENT_NAMES = new Set(['changelog', 'readme'])

/** Whether this path opens as a rendered Markdown document. */
function isDocumentPath (path) {
  if (typeof path !== 'string' || path === '') return false
  const name = previewNameOf(path)
  if (name === '') return false
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return PREVIEW_DOCUMENT_NAMES.has(name)
  return PREVIEW_DOCUMENT_EXTENSIONS.has(name.slice(dot + 1))
}

/** Suffix families the viewer knows. */
const VIEWER_FAMILIES = [
  ['markdown', /\.(?:md|markdown|mdown|mkd)$/u],
  ['html', /\.(?:html?|xhtml)$/u],
  ['image', /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|svg)$/u],
  ['video', /\.(?:mp4|m4v|webm|mov|mkv|ogv)$/u],
  ['audio', /\.(?:mp3|wav|ogg|m4a|flac)$/u],
  ['pdf', /\.pdf$/u],
]

/**
 * Single viewer classification shared by the chunk and click bridge.
 * Editable kinds still open at source; media kinds have no source mode.
 *
 * @returns {'markdown'|'html'|'image'|'video'|'audio'|'pdf'|'text'|'binary'|'unknown'}
 */
function viewerOf (path) {
  if (typeof path !== 'string' || path === '') return 'binary'
  const name = previewNameOf(path)
  for (const [kind, pattern] of VIEWER_FAMILIES) {
    if (pattern.test(name)) return kind
  }
  if (isPreviewablePath(path)) return 'text'
  const dot = name.lastIndexOf('.')
  if (dot > 0 && PREVIEW_BINARY_EXTENSIONS.has(name.slice(dot + 1))) return 'binary'
  // Not text by name, not binary by name: the bytes decide. The suffix
  // tables are a fast path, never the rule.
  return 'unknown'
}

/**
 * Features this client needs from the running server process. Without this
 * check, an older process surfaces as missing files or refused byte routes.
 */
const REQUIRED_SERVER_FEATURES = ['byte-range', 'html-rewrite', 'local-bytes', 'sniff']

/** Whether the running server is older than this client (set by /status). */
let staleServer = false

/** Compare published server features with requirements; true means restart. */
function noteServerCompatibility (status) {
  const features = Array.isArray(status?.features) ? status.features : []
  // A server too old to publish the list is exactly the case this guards.
  const missing = REQUIRED_SERVER_FEATURES.filter((name) => !features.includes(name))
  staleServer = missing.length > 0
  if (staleServer) {
    console.warn('[dsh-ssh-workspace] the running DSH server is older than this client; restart DSH (missing: '
      + (missing.length === 0 ? 'no feature list at all' : missing.join(', ')) + ')')
  }
  return staleServer
}

/**
 * Whether the directory pickers list files as read-only context rows. Read
 * at listing time so a saved preference applies on the next open.
 */
function pickerShowsFiles () {
  return savedViewPreferences.showFiles === true
}

/**
 * Normalize preferences from `/status` or a save reply, cache them for the
 * synchronous click bridge, and hand the same object to the chunk.
 */
function applyPreferences (next) {
  const mode = next?.fileView === 'conversation' ? 'conversation' : 'sidebar'
  const size = clampFontSize(next?.editorFontSize)
  const settings = {
    fileView: mode,
    showFiles: next?.showFiles === true,
    hideComposer: next?.hideComposer !== false,
    // Mirrored from lib/hosts/preferences.js. The store validates too; this
    // read is for a hand-edited /status or an older host that sends no value.
    editorFontSize: size,
    // Mirrored from lib/hosts/preferences.js, like the size above: an
    // older host that ships no value must not freeze the policy at
    // "overwrite", which is the one behaviour this key exists to avoid.
    transferPolicy: next?.transferPolicy === 'overwrite' ? 'overwrite' : 'ask',
  }
  savedViewPreferences = settings
  fileView?.applyPreferences(settings)
  return settings
}

/**
 * Persist editor font size via the preferences route. `/status` is the
 * source of truth; return the stored value so the editor can roll back a
 * painted size the server normalized or refused.
 */
async function saveEditorFontSize (value) {
  const size = clampFontSize(value)
  try {
    const result = await fetchJson(API.preferences, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ editorFontSize: size }),
    })
    if (result?.ok === false) return null
    const stored = result?.preferences === undefined
      ? size
      : applyPreferences(result.preferences).editorFontSize
    return stored
  } catch {
    return null
  }
}

/**
 * Pure decision for which side opens a tree file gesture. Modifier clicks
 * remain Windows-style selection and keep the host preview as escape hatch.
 *
 * @returns {'pane'|'host'} which side owns the gesture.
 */
function filePreviewDecision ({ path, kind, ctrl = false, shift = false, alt = false, fileView: mode = savedViewPreferences.fileView } = {}) {
  if (mode !== 'conversation') return 'host'
  if (kind !== 'file') return 'host'
  if (ctrl === true || shift === true || alt === true) return 'host'
  // Claimed when the plugin has a VIEWER for it, not only when it is text:
  // a PNG, a video or a PDF opens in the conversation too. An unknown
  // binary keeps the host preview, which at least offers "open in app".
  return viewerOf(path) === 'binary' ? 'host' : 'pane'
}
/**
 * Stable opaque id stored on the session for a file view entry. FNV-1a plus
 * path length avoids putting long paths in preferences and separates
 * collisions within a path length without a registry.
 */
function fileTabIdOf (path) {
  let hash = 2166136261
  for (let i = 0; i < path.length; i += 1) {
    hash ^= path.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `sshwsp-file-${(hash >>> 0).toString(36)}-${path.length.toString(36)}`
}

/**
 * Parse an `ssh://<alias>/<abs>` link href into a remote path and optional
 * line. Host Markdown only binds clicks on http(s) anchors, so the click
 * bridge below owns plain left clicks on `ssh://` anchors.
 *
 * @param {unknown} href raw `href` attribute value.
 * @returns {{ path: string, line?: number } | null}
 */
function parseChatSshLinkHref (href) {
  if (typeof href !== 'string' || href.slice(0, 6).toLowerCase() !== 'ssh://') return null
  const hashAt = href.indexOf('#')
  const body = hashAt < 0 ? href.slice(6) : href.slice(6, hashAt)
  const slash = body.indexOf('/')
  if (slash <= 0) return null
  const alias = body.slice(0, slash)
  if (!/^[^\s/?#@]+$/u.test(alias)) return null
  const suffix = /:(\d+)(?::\d+|-\d+)?$/u.exec(body.slice(slash))
  const rawPath = suffix === null ? body.slice(slash) : body.slice(slash).slice(0, -suffix[0].length)
  const hashLine = hashAt < 0 ? null : /^L(\d+)/u.exec(href.slice(hashAt + 1))
  const rawLine = hashLine !== null ? Number(hashLine[1]) : (suffix === null ? null : Number(suffix[1]))
  let pathname
  try {
    pathname = decodeURIComponent(rawPath).replace(/\\/g, '/')
  } catch {
    return null
  }
  if (pathname.length === 0 || /[\u0000-\u001f\u007f]/u.test(pathname)) return null
  const hasLine = rawLine !== null && Number.isSafeInteger(rawLine) && rawLine >= 1
  return { path: `ssh://${alias}${pathname}`, ...(hasLine ? { line: rawLine } : {}) }
}

/** Build the host's `dsh-resource://file/session/...` address for a path. */
function chatLinkFileAddress (sessionId, path) {
  const encodePart = (part) => encodeURIComponent(part).replace(/%3A/giu, ':')
  const normalized = path.replace(/\\/g, '/').replace(/^(?:\.\/)+/u, '')
  const segments = normalized.split('/').map(encodePart).join('/')
  return `dsh-resource://file/session/${encodePart(sessionId)}/${segments}`
}

/** Current chat session id, with the right sidebar's owning session as fallback. */
function chatLinkSessionId (ctx) {
  try {
    const key = ctx?.get?.('uiSession')?.adapter?.current?.getSnapshot?.()?.key
    if (typeof key === 'string' && key !== '') return key
  } catch { /* fall back to the sidebar's owning session */ }
  try {
    const value = document.querySelector('[data-sidebar-right-session]')?.getAttribute('data-sidebar-right-session')
    return typeof value === 'string' ? value : ''
  } catch {
    return ''
  }
}

/** Open one parsed link in the host right preview, falling back to a plugin file tab. */
function openChatSshLink (ctx, target, sessionId) {
  if (sessionId === '') return false
  let sidebarRight
  try {
    sidebarRight = ctx?.get?.('sidebarRight')
  } catch {
    sidebarRight = undefined
  }
  if (typeof sidebarRight?.openResource === 'function') {
    try {
      const address = chatLinkFileAddress(sessionId, target.path)
      if (target.line === undefined) sidebarRight.openResource(address)
      else sidebarRight.openResource(address, { params: { line: target.line } })
      return true
    } catch (error) {
      console.warn('ssh-workspace: right preview failed for chat ssh:// link, trying conversation file tab', error)
    }
  }
  return fileView?.open(sessionId, target.path, target.line === undefined ? undefined : { line: target.line }) === true
}

/**
 * Claim plain left clicks on `a[href^="ssh://"]` without rewriting DOM or CSS:
 * the host renders the anchor, the plugin only supplies the missing click action.
 */
function installChatSshLinkBridge (ctx) {
  if (typeof document === 'undefined') return () => {}
  const onClick = (event) => {
    if (event.defaultPrevented === true) return
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const anchor = typeof event.target?.closest === 'function' ? event.target.closest('a') : null
    const target = parseChatSshLinkHref(anchor?.getAttribute?.('href'))
    if (target === null) return
    const sessionId = chatLinkSessionId(ctx)
    if (sessionId === '') return
    event.preventDefault()
    event.stopPropagation()
    if (!openChatSshLink(ctx, target, sessionId)) {
      console.warn('ssh-workspace: could not open ssh:// link in right preview', target.path)
    }
  }
  document.addEventListener('click', onClick, true)
  return () => { document.removeEventListener('click', onClick, true) }
}

/**
 * Fetch and install the chunk, then apply the saved preference.
 */
async function installFileView (slots) {
  const loaded = await fileViewModule().catch(() => undefined)
  if (loaded === undefined) {
    // Leave `fileView` undefined on load failure so clicks keep host preview.
    return
  }
  fileView = loaded.installFileView({
    slots,
    translate: (key, params) => translate(key, params),
    editor: () => ConversationFileEditor,
    editorFontSize: () => savedViewPreferences.editorFontSize,
    saveEditorFontSize: (size) => saveEditorFontSize(size),
    isPreviewablePath,
    isDocumentPath,
    viewerOf,
    previewNameOf,
    fileTabName,
    fileTabIdOf,
    aliasOfSession: (sessionId) => aliasOfSession(sessionId),
    menu: { show: (model, x, y) => renderMenuDom(model, x, y) },
  })
  fileView.applyPreferences(savedViewPreferences)
}

export {
  ConversationFileEditor,
  FileEditActionSlot,
  ForgeTabWithHistory,
  applyPreferences,
  chatLinkFileAddress,
  filePreviewDecision,
  fileView,
  installChatSshLinkBridge,
  installFileView,
  noteServerCompatibility,
  openChatSshLink,
  parseChatSshLinkHref,
  pickerShowsFiles,
  saveEditorFontSize,
  savedViewPreferences,
  viewerOf,
}
