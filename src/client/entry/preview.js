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

// Chat `ssh://` links: host MarkdownText treats `ssh:` as a URL and binds click
// only for `http:`/`https:`, so they look clickable but do nothing. We turn
// them into file pills opening the session file resource (`ctx.fs` serves `ssh://`).

/** Chat file-link pure helpers: zero outer scope so tests can lift the slice. */
const CHAT_LINK_CODE_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts', 'json', 'jsonc', 'py', 'sh', 'bash', 'zsh',
  'ps1', 'css', 'scss', 'less', 'html', 'htm', 'vue', 'svelte', 'c', 'cc', 'cpp', 'h', 'hpp', 'java',
  'go', 'rs', 'rb', 'php', 'kt', 'kts', 'swift', 'sql', 'yml', 'yaml', 'toml', 'xml',
])

const CHAT_LINK_ICON_PATHS = {
  code: [
    'M4.67398 4.25061L1.36094 7.86484C1.29085 7.9413 1.29085 8.05866 1.36094 8.13513L4.67398 11.7494',
    'M11.3262 4.25061L14.6392 7.86484C14.7093 7.9413 14.7093 8.05866 14.6392 8.13513L11.3262 11.7494',
    'M9.56222 3.62573L6.43774 12.3743',
  ],
  file: [
    'M3.75275 14.271H12.2473C12.7749 14.271 13.2027 13.8433 13.2027 13.3156V5.91732C13.2027 5.65958 13.0985 5.41276 12.9139 5.23293L9.59477 2.00011C9.4164 1.82636 9.17717 1.72913 8.9282 1.72913H3.75275C3.22511 1.72913 2.79736 2.15686 2.79736 2.68451V13.3156C2.79736 13.8433 3.22511 14.271 3.75275 14.271Z',
    'M8.84888 1.83838V4.94133C8.84888 5.46896 9.2766 5.89671 9.80426 5.89671H13.157',
  ],
}

/** Parse an `ssh://` anchor href into canonical `{ path, line? }`, or null. */
function parseChatRemoteHref (href) {
  if (typeof href !== 'string' || !/^ssh:\/\//iu.test(href)) return null
  const rest = href.slice(6)
  const hashAt = rest.indexOf('#')
  let body = hashAt === -1 ? rest : rest.slice(0, hashAt)
  let line
  if (hashAt !== -1) {
    const match = /^#L(\d+)(?:-L\d+)?$/u.exec(rest.slice(hashAt))
    if (match !== null) line = Number(match[1])
  }
  const suffix = /:(\d+)$/u.exec(body)
  if (suffix !== null) {
    line = Number(suffix[1])
    body = body.slice(0, -suffix[0].length)
  }
  const slash = body.indexOf('/')
  if (slash <= 0 || line !== undefined && (!Number.isSafeInteger(line) || line < 1)) return null
  const alias = body.slice(0, slash)
  if (/[\s\u0000-\u001f\u007f]/u.test(alias)) return null
  let absPath = '/' + body.slice(slash + 1)
  try { absPath = decodeURIComponent(absPath) } catch { /* keep malformed escapes verbatim */ }
  if (/[\u0000-\u001f\u007f]/u.test(absPath)) return null
  const path = `ssh://${alias}${absPath}`
  return line === undefined ? { path } : { path, line }
}

/** Host `sessionFileAddress(sessionId, path)` equivalent for `dsh-resource://file/...`. */
function chatRemoteFileAddress (sessionId, path) {
  const encodeSegment = (segment) => encodeURIComponent(segment).replace(/%3A/giu, ':')
  const normalized = String(path).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
  const encoded = normalized.split('/').map(encodeSegment).join('/')
  return `dsh-resource://file/session/${encodeSegment(String(sessionId))}/${encoded}`
}

/** Label for the pill: custom link text when given, otherwise the file basename. */
function chatRemoteLinkLabel (path, text) {
  const trimmed = typeof text === 'string' ? text.trim() : ''
  if (trimmed !== '' && !/^ssh:\/\//iu.test(trimmed)) return trimmed
  const base = String(path).split('/').pop() ?? ''
  return base !== '' ? base : path
}

/** Icon paths (`code` brackets or `file` page) for one remote path. */
function chatRemoteLinkIconPaths (path) {
  const dot = String(path).lastIndexOf('.')
  const ext = dot === -1 ? '' : String(path).slice(dot + 1).toLowerCase()
  return CHAT_LINK_CODE_EXTENSIONS.has(ext) ? CHAT_LINK_ICON_PATHS.code : CHAT_LINK_ICON_PATHS.file
}

/** Current session id for a chat gesture, or '' when none can be read. */
function activeChatLinkSessionId (ctx, doc) {
  try {
    const key = ctx?.get?.('uiSession')?.adapter?.current?.getSnapshot?.()?.key
    if (typeof key === 'string' && key !== '') return key
  } catch { /* fall through to the DOM sidebar owner */ }
  try {
    const value = doc?.querySelector?.('[data-sidebar-right-session]')?.getAttribute?.('data-sidebar-right-session')
    return typeof value === 'string' ? value : ''
  } catch {
    return ''
  }
}

/** Open one remote target in the host right sidebar, with tab fallback. */
function openChatRemoteLink (ctx, target, { doc, fallbackOpen } = {}) {
  const sessionId = activeChatLinkSessionId(ctx, doc)
  let sidebar
  try { sidebar = ctx?.get?.('sidebarRight') ?? ctx?.sidebarRight } catch { sidebar = undefined }
  if (sessionId !== '' && typeof sidebar?.openResource === 'function') {
    const address = chatRemoteFileAddress(sessionId, target.path)
    try {
      if (target.line !== undefined) sidebar.openResource(address, { params: { line: target.line } })
      else sidebar.openResource(address)
      return true
    } catch (error) {
      console.warn('ssh-workspace: right-sidebar openResource failed for chat link', error)
    }
  }
  if (sessionId !== '' && typeof fallbackOpen === 'function' && fallbackOpen(sessionId, target.path) === true) return true
  console.warn('ssh-workspace: no preview surface available for chat link', target.path)
  return false
}

/** Build the file pill button that replaces a host `<a href="ssh://...">`. */
function buildChatRemoteLinkElement (doc, target, text) {
  const button = doc.createElement('button')
  button.setAttribute('type', 'button')
  button.className = 'sshwsp-chat-file-link'
  button.setAttribute('data-sshwsp-remote-link', '1')
  button.setAttribute('data-sshwsp-remote-path', target.path)
  if (target.line !== undefined) button.setAttribute('data-sshwsp-remote-line', String(target.line))
  button.setAttribute('title', target.line === undefined ? target.path : `${target.path}:${target.line}`)

  const svgNs = 'http://www.w3.org/2000/svg'
  const svg = doc.createElementNS(svgNs, 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('stroke-width', '1.5')
  svg.setAttribute('class', 'sshwsp-chat-file-link-icon')
  for (const d of chatRemoteLinkIconPaths(target.path)) {
    const p = doc.createElementNS(svgNs, 'path')
    p.setAttribute('vector-effect', 'non-scaling-stroke')
    p.setAttribute('d', d)
    p.setAttribute('stroke', 'currentColor')
    svg.appendChild(p)
  }
  button.appendChild(svg)
  button.appendChild(doc.createTextNode(chatRemoteLinkLabel(target.path, text)))
  return button
}

/** True for host-rendered `ssh://` anchors outside this plugin's own chrome. */
function isConvertibleChatLinkAnchor (anchor) {
  if (typeof anchor?.getAttribute !== 'function') return false
  const href = anchor.getAttribute('href')
  if (typeof href !== 'string' || !/^ssh:\/\//iu.test(href)) return false
  const blocked = anchor.closest?.('.sshwsp-panel, .sshwsp-page, .sshwsp-dialog, pre')
  return blocked === null || blocked === undefined
}

/** Convert every convertible `<a href="ssh://...">` under `root`; returns count. */
function decorateChatRemoteLinks (root) {
  if (root === null || root === undefined) return 0
  const doc = root.ownerDocument ?? (typeof document !== 'undefined' ? document : undefined)
  if (doc === undefined) return 0
  const found = []
  if (typeof root.matches === 'function' && root.matches('a[href^="ssh://"]')) found.push(root)
  if (typeof root.querySelectorAll === 'function') found.push(...root.querySelectorAll('a[href^="ssh://"]'))
  let converted = 0
  for (const anchor of found) {
    if (!isConvertibleChatLinkAnchor(anchor)) continue
    const target = parseChatRemoteHref(anchor.getAttribute('href'))
    if (target === null) continue
    const button = buildChatRemoteLinkElement(doc, target, anchor.textContent)
    anchor.replaceWith(button)
    converted += 1
  }
  return converted
}

/**
 * Upgrade `ssh://` links in chat markdown and route clicks to right preview.
 * Uses delegated capture click + MutationObserver so host re-renders of
 * message text stay converted without per-element React bindings.
 */
function installChatRemoteLinkBridge (ctx, options = {}) {
  const doc = options.document ?? (typeof document !== 'undefined' ? document : undefined)
  if (doc === undefined || typeof doc.addEventListener !== 'function' || doc.body === undefined || doc.body === null) {
    return () => {}
  }
  const fallbackOpen = (sessionId, path) => fileView?.open(sessionId, path) ?? false
  const onClick = (event) => {
    const button = event.target?.closest?.('button[data-sshwsp-remote-link]')
    if (button === null || button === undefined) return
    if (event.button !== undefined && event.button !== 0) return
    const path = button.getAttribute('data-sshwsp-remote-path')
    if (typeof path !== 'string' || path === '') return
    const lineRaw = button.getAttribute('data-sshwsp-remote-line')
    const line = lineRaw === null || lineRaw === undefined ? undefined : Number(lineRaw)
    event.preventDefault?.()
    event.stopPropagation?.()
    openChatRemoteLink(ctx, line === undefined ? { path } : { path, line }, { doc, fallbackOpen })
  }
  const win = options.window ?? (typeof window !== 'undefined' ? window : undefined)
  let frame = 0
  const schedule = () => {
    if (typeof win?.requestAnimationFrame !== 'function') {
      decorateChatRemoteLinks(doc.body)
      return
    }
    if (frame !== 0) return
    frame = win.requestAnimationFrame(() => {
      frame = 0
      try { decorateChatRemoteLinks(doc.body) } catch (error) { console.warn('ssh-workspace: chat link upgrade failed', error) }
    })
  }
  let observer = null
  if (typeof win?.MutationObserver === 'function' || typeof MutationObserver === 'function') {
    const Observer = win?.MutationObserver ?? MutationObserver
    observer = new Observer(() => schedule())
    observer.observe(doc.body, { childList: true, subtree: true })
  }
  doc.addEventListener('click', onClick, true)
  schedule()
  return () => {
    if (frame !== 0 && typeof win?.cancelAnimationFrame === 'function') win.cancelAnimationFrame(frame)
    frame = 0
    if (observer !== null) observer.disconnect()
    doc.removeEventListener('click', onClick, true)
  }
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
  chatRemoteFileAddress,
  chatRemoteLinkIconPaths,
  chatRemoteLinkLabel,
  decorateChatRemoteLinks,
  filePreviewDecision,
  fileView,
  installFileView,
  installChatRemoteLinkBridge,
  noteServerCompatibility,
  parseChatRemoteHref,
  pickerShowsFiles,
  saveEditorFontSize,
  savedViewPreferences,
  viewerOf,
}
