/**
 * The conversation's file view: one tab per opened file.
 *
 * Loaded in `apply`, not lazily, because the first file click can arrive before
 * a chunk fetch would finish. Borrows `API` and `requestJson` from the bundle
 * (live at `exports` evaluation time); `slots`, `translate` and the editor come
 * through `host` because `translate` is rebound and the editor arrives later.
 */

window.__ModuleLoader__.load({
  id: '@shiqyka/dsh-ssh-workspace',
  chunk: 'client.fileview.js',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    /** @chunk client.fileview.js */
    const CHUNK = Object.freeze({
      name: 'client.fileview.js',
      borrows: Object.freeze(['API', 'requestJson']),
    })

    Object.defineProperty(exports, 'CHUNK', { value: CHUNK })
    const React = require('react')
    const { jsx, jsxs } = require('react/jsx-runtime')
    const { API, requestJson } = require('@shiqyka/dsh-ssh-workspace')

    /**
     * The font-size list shared by the file view and editor. Persisted once
     * (`preferences.editorFontSize`); publishes only DOC tokens, never the
     * shared chrome scale, which must keep its size when text grows. 12 is the
     * historic default.
     */
    const DOC_FONT_MIN = 10
    const DOC_FONT_MAX = 30
    function clampFontSize (value) {
      const size = Number(value)
      if (!Number.isFinite(size)) return 12
      return Math.min(DOC_FONT_MAX, Math.max(DOC_FONT_MIN, Math.round(size)))
    }
    function fontTokensOf (value) {
      const size = clampFontSize(value)
      return {
        '--sshwsp-font-doc': `${size + 2}px`,
        '--sshwsp-font-doc-sm': `${size + 1}px`,
        '--sshwsp-font-doc-lg': `${size + 6}px`,
        '--sshwsp-font-doc-code': `${size}px`,
        '--sshwsp-font-editor': `${size}px`,
        '--sshwsp-editor-line-height': `${Math.round(size * 1.5)}px`,
      }
    }
    exports.fontTokensOf = fontTokensOf

    /**
     * Install the file view for one plugin instance.
     *
     * @param {object} host - the bundle's live handles (`slots`, `translate`, `editor`).
     * @returns {object} the controller the bundle forwards to.
     */
    function installFileView (host) {
      const slots = host.slots
    const { isPreviewablePath, isDocumentPath, previewNameOf, fileTabName, fileTabIdOf, viewerOf, aliasOfSession } = host
    /** The bundle's menu renderer: this chunk owns WHAT, the bundle owns HOW. */
    const showMenu = host.menu?.show ?? (() => {})

    /** Verdicts already known: `sessionId\0path` -> `'text'` | `'binary'`. */
    const sniffedKinds = new Map()

    /**
     * Ask the bytes what a file is, once: a 4 KiB probe classified by encoding and
     * NUL bytes, not suffix. Cached per session+path because the answer cannot
     * change while the tab is open. Failure returns `'text'`: a failed probe is
     * not evidence of binary content.
     *
     * @returns {Promise<'text' | 'binary'>} the verdict.
     */
    function probeFile (path, sessionId) {
      const key = `${sessionId}\u0000${path}`
      const known = sniffedKinds.get(key)
      if (known !== undefined) return Promise.resolve(known)
      const query = new URLSearchParams({ path, sniff: '1' })
      if (typeof sessionId === 'string' && sessionId !== '') query.set('sessionId', sessionId)
      return requestJson(`${API.readText}?${query.toString()}`)
        .then((body) => (body?.kind === 'binary' ? 'binary' : 'text'))
        .catch(() => 'text')
        .then((kind) => {
          sniffedKinds.set(key, kind)
          return kind
        })
    }

    /** A file the bytes proved binary: say so, and say where it can open. */
    function BinaryNote ({ path, t }) {
      return jsxs('div', { className: 'sshwsp-filepane-note', role: 'status', children: [
        jsx('span', { children: t('preview.binaryFile') }),
        jsx('code', { className: 'sshwsp-filepane-reason', children: previewNameOf(path) }),
        jsx('span', { children: t('preview.binaryHint') }),
      ] })
    }

    /** The alias a workspace-spelled path names, or ''. */
    function aliasOfPath (value) {
      const match = /^ssh:\/\/([^/]+)\//u.exec(String(value ?? ''))
      return match === null ? '' : match[1]
    }

    /**
     * The alias behind one file: the remote path carries its host, else the
     * session's alias. '' means a LOCAL target, served from disk.
     */
    function aliasFor (path, sessionId) {
      const fromPath = aliasOfPath(path)
      if (fromPath !== '') return fromPath
      return typeof host.aliasOfSession === 'function' ? host.aliasOfSession(sessionId) : ''
    }

    /** A byte URL for either world: alias when known, session otherwise. */
    function byteUrlOf (base, path, sessionId, extra = {}) {
      const query = new URLSearchParams({ path, ...extra })
      const alias = aliasFor(path, sessionId)
      if (alias !== '') query.set('alias', alias)
      else if (typeof sessionId === 'string' && sessionId !== '') query.set('sessionId', sessionId)
      return `${base}?${query.toString()}`
    }

    /**
     * Resolve `./img.png` (or `../a/b.png`) against the document's directory
     * with a POSIX `/` walk: `node:path` is unavailable here and its win32 form
     * would be wrong.
     *
     * @returns {string} an absolute remote path, or '' when unusable.
     */
    function resolveRelativePath (documentPath, value) {
      const base = String(documentPath).replace(/[^/]*$/u, '')
      const parts = value.startsWith('/') ? [] : base.split('/').filter(segment => segment !== '')
      const suffix = value.startsWith('/') ? value : value
      for (const segment of suffix.split('/')) {
        if (segment === '' || segment === '.') continue
        if (segment === '..') { parts.pop(); continue }
        parts.push(segment)
      }
      return `/${parts.join('/')}`
    }

    /**
     * Map one Markdown image reference to a byte URL on the plugin route.
     * Absolute URLs, `data:` and unknown aliases pass through unchanged; a
     * relative reference is resolved against the document and streamed via the
     * download route so the browser can show remote bytes.
     */
    /**
     * Viewer categories live in the bundle (`viewerOf`), which answers clicks
     * synchronously before this chunk loads.
     */

    function imageResolverFor (documentPath, sessionId) {
      return (value) => {
        const raw = String(value ?? '').trim()
        if (raw === '') return undefined
        if (/^[a-z][a-z0-9+.-]*:/iu.test(raw) || raw.startsWith('//')) return raw
        const absolute = resolveRelativePath(documentPath, raw)
        if (absolute === '') return undefined
        const alias = aliasFor(absolute, sessionId)
        if (alias === '' && (typeof sessionId !== 'string' || sessionId === '')) return undefined
        return byteUrlOf(API.download, absolute, sessionId, { inline: '1' })
      }
    }
      const translate = (key, params) => host.translate(key, params)

      /**
       * Read the editor live: `client.editor.js` arrives on first use.
       */
      const Editor = (props) => {
        const Component = host.editor()
        return Component === undefined ? null : jsx(Component, props)
      }

    /**
     * What the browser really computed for the open document, so missing tokens,
     * stale stylesheets and specificity losses can be told apart.
     *
     * @returns {object|null} the evidence, or null when nothing is mounted.
     */
    function styleEvidence () {
      if (typeof document === 'undefined') return null
      // Only the active view is rendered; `found` says what was on screen, so a
      // chat view's null must not read as "the styles are missing".
      const selectors = ['.sshwsp-filepane', '[data-sshwsp-filepane]', '.sshwsp-md', '[data-sshwsp-md]']
      const found = Object.fromEntries(selectors.map(selector => [selector, document.querySelectorAll(selector).length]))
      const root = document.querySelector('.sshwsp-filepane') ??
        document.querySelector('[data-sshwsp-filepane]') ??
        document.querySelector('.sshwsp-md') ??
        document.querySelector('[data-sshwsp-md]')
      if (root === null || root === undefined) return { found, root: null }
      const computed = window.getComputedStyle(root)
      const read = (name) => computed.getPropertyValue(name).trim()
      const pre = root.querySelector('.sshwsp-md-pre')
      const cell = root.querySelector('.sshwsp-md-table td, .sshwsp-md-table th')
      const inlineCode = root.querySelector('.sshwsp-md-code-inline')
      return {
        found,
        root: { tag: root.tagName.toLowerCase(), className: String(root.className ?? '') },
        tokens: {
          text: read('--sshwsp-text'),
          border: read('--sshwsp-border'),
          surface2: read('--sshwsp-surface-2'),
        },
        painted: {
          color: computed.color,
          preBackground: pre === null ? null : window.getComputedStyle(pre).backgroundColor,
          preBorderRadius: pre === null ? null : window.getComputedStyle(pre).borderRadius,
          cellBorder: cell === null ? null : window.getComputedStyle(cell).borderBottomColor,
          inlineCodeBackground: inlineCode === null ? null : window.getComputedStyle(inlineCode).backgroundColor,
        },
        stylesheets: [...document.querySelectorAll('style[data-plugin-css]')]
          .map(tag => tag.dataset.pluginCss ?? ''),
        hasMarkdownCss: [...document.querySelectorAll('style[data-plugin-css]')]
          .some(tag => (tag.textContent ?? '').includes('.sshwsp-md-code-inline')),
      }
    }

    // =========================================================================
    // Preview in conversation (the file view tab)
    // =========================================================================
    // A file clicked in the file tree opens either in the host's document
    // preview (`sidebar`) or here (`conversation`). The tree bridge decides
    // synchronously, so the preference is cached at boot and republished after
    // every panel save.
    //
    // The view is one more tab in `conversation.view`, registered lazily while
    // at least one file is open and scoped per session. State is not persisted:
    // a reload closes every preview.

    // The whitelist and tab-name rules live in the bundle because the click
    // bridge must answer synchronously, before this chunk has loaded.

    /** The renderer chunk, fetched the first time a document is opened. */
    const markdownModule = () => require.async('./client.markdown.js')

    /**
     * Render cap. The read route returns up to 2 MiB, but parsing all of it on the
     * main thread stalls visibly; the tail is cut with a note and source mode
     * still has the whole file.
     */
    const DOCUMENT_RENDER_LIMIT = 400 * 1024

    // The host's Markdown component relies on CSS modules this chunk cannot
    // import, so the document is rendered by the plugin's own chunk and sheet,
    // which copies the host's type ladder.

    /**
     * A remote file painted by the browser: image, video, audio or PDF via the
     * byte route with `inline=1`, which returns the real media type and supports
     * Range for seeking and embedding.
     */
    function MediaPreview ({ path, sessionId, kind, t }) {
      const alias = aliasFor(path, sessionId)
      const [failed, setFailed] = React.useState(false)
      const [reason, setReason] = React.useState('')
      if (alias === '' && (typeof sessionId !== 'string' || sessionId === '')) {
        return jsx('p', { className: 'sshwsp-filepane-note', role: 'status', children: t('preview.mediaNoAlias') })
      }
      const source = byteUrlOf(API.download, path, sessionId, { inline: '1' })
      if (failed) {
        // Ask the route why it failed: 404 (moved), 403 (host off) and 415 call
        // for different repairs.
        return jsxs('div', { className: 'sshwsp-filepane-note', role: 'status', children: [
          jsx('span', { children: t('preview.mediaFailed') }),
          reason === '' ? null : jsx('code', { className: 'sshwsp-filepane-reason', children: reason }),
        ] })
      }
      const onError = () => {
        setFailed(true)
        requestJson(byteUrlOf(API.download, path, sessionId, { inline: '1' }), { method: 'GET' })
          .then((body) => {
            const text = typeof body?.error === 'string' ? body.error : ''
            if (text !== '') setReason(text)
          })
          .catch(() => {})
      }
      if (kind === 'image') {
        return jsx('div', { className: 'sshwsp-media sshwsp-media-image', children:
          jsx('img', { src: source, alt: previewNameOf(path), onError, decoding: 'async' }) })
      }
      if (kind === 'video') {
        return jsx('div', { className: 'sshwsp-media sshwsp-media-video', children:
          jsx('video', { src: source, controls: true, preload: 'metadata', onError }) })
      }
      if (kind === 'audio') {
        return jsx('div', { className: 'sshwsp-media sshwsp-media-audio', children:
          jsx('audio', { src: source, controls: true, preload: 'metadata', onError }) })
      }
      return jsx('div', { className: 'sshwsp-media sshwsp-media-pdf', children:
        jsx('embed', { src: source, type: 'application/pdf', onError }) })
    }

    /**
     * One HTML document in an iframe. Scripts are allowed by default; a visible
     * banner states the trade-off and the toggle re-sandboxes the frame. The frame
     * never receives this app's origin.
     */
    function HtmlPreview ({ path, sessionId, t }) {
      const alias = aliasFor(path, sessionId)
      const [unlocked, setUnlocked] = React.useState(true)
      if (alias === '' && (typeof sessionId !== 'string' || sessionId === '')) {
        return jsx('p', { className: 'sshwsp-filepane-note', role: 'status', children: t('preview.htmlNoAlias') })
      }
      const source = byteUrlOf(API.html, path, sessionId)
      return jsxs('div', { className: 'sshwsp-htmlview', children: [
        jsxs('div', { className: 'sshwsp-htmlview-bar', children: [
          jsx('span', {
            className: 'sshwsp-htmlview-note',
            children: unlocked ? t('preview.htmlUnlocked') : t('preview.htmlSandboxed'),
          }),
          jsx('button', {
            type: 'button',
            className: 'sshwsp-btn sshwsp-htmlview-toggle',
            'aria-pressed': unlocked ? 'true' : 'false',
            onClick: () => setUnlocked(current => !current),
            children: unlocked ? t('preview.htmlLock') : t('preview.htmlUnlock'),
          }),
        ] }),
        // Sandbox flags are fixed at navigation, so the key forces a remount
        // when the toggle changes them.
        jsx('iframe', {
          key: unlocked ? 'unlocked' : 'sandboxed',
          className: 'sshwsp-htmlview-frame',
          title: previewNameOf(path),
          src: source,
          sandbox: unlocked ? 'allow-scripts allow-forms allow-popups' : '',
          referrerPolicy: 'no-referrer',
        }),
      ] })
    }

    /**
     * One Markdown file, read through the same route as the editor and rendered by
     * the markdown chunk, fetched in parallel with the text.
     */
    function DocumentPreview ({ path, sessionId: givenSessionId, t }) {
      const [documentModule, setDocumentModule] = React.useState(null)
      const [chunkError, setChunkError] = React.useState('')
      const [state, setState] = React.useState({ phase: 'loading', text: '', clipped: false, error: '' })
      const sessionId = givenSessionId

      React.useEffect(() => {
        let alive = true
        markdownModule().then((loaded) => {
          if (alive) setDocumentModule(loaded)
        }, (error) => {
          // Show a chunk-load failure instead of a forever spinner.
          if (alive) setChunkError(error instanceof Error ? error.message : String(error))
        })
        return () => { alive = false }
      }, [])

      React.useEffect(() => {
        if (sessionId === '' || path === '') return undefined
        const controller = new AbortController()
        setState({ phase: 'loading', text: '', clipped: false, error: '' })
        const query = new URLSearchParams({ sessionId, path })
        requestJson(`${API.readText}?${query.toString()}`, { signal: controller.signal }).then(
          (reply) => {
            if (controller.signal.aborted) return
            if (!reply.ok || reply.data?.ok !== true) {
              setState({
                phase: 'failed',
                text: '',
                clipped: false,
                error: typeof reply.data?.error === 'string' ? reply.data.error : `HTTP ${reply.status}`,
              })
              return
            }
            const text = typeof reply.data.text === 'string' ? reply.data.text : ''
            const clipped = text.length > DOCUMENT_RENDER_LIMIT
            setState({ phase: 'ready', text: clipped ? text.slice(0, DOCUMENT_RENDER_LIMIT) : text, clipped, error: '' })
          },
          (error) => {
            if (controller.signal.aborted) return
            setState({ phase: 'failed', text: '', clipped: false, error: error instanceof Error ? error.message : String(error) })
          },
        )
        return () => controller.abort()
      }, [path, sessionId])

      if (chunkError !== '' || state.phase === 'failed') {
        return jsx('div', {
          className: 'sshwsp-filepane-note sshwsp-filepane-error',
          role: 'status',
          children: chunkError !== '' ? chunkError : state.error,
        })
      }
      if (state.phase === 'loading' || documentModule === null) {
        return jsx('div', { className: 'sshwsp-filepane-note', role: 'status', children: t('preview.loading') })
      }
      const Document = documentModule.MarkdownDocument
      return jsxs('div', { className: 'sshwsp-docpane', children: [
        state.clipped
          ? jsx('p', { className: 'sshwsp-filepane-note', role: 'status', children: t('preview.clipped') })
          : null,
        jsx(Document, { text: state.text, t, imgSrc: imageResolverFor(path, sessionId) }),
      ] })
    }

    /** The cached viewing preferences (see `applyPreferences`). */
    let fileViewPreferences = { fileView: 'sidebar', showFiles: false, hideComposer: true }

    /**
     * Open file tabs, in open order. `conversation.view` is a plugin-wide list
     * drawn in every conversation's strip, so entries are keyed by PATH (the file
     * is the identity) and the session only picks the filesystem. Clicking the
     * same file again focuses its existing tab.
     */
    const openFileTabs = new Map() // path -> disposer

    /**
     * The file each session opened last; what the probe reports and close falls
     * back from when the view never saw a session id.
     */
    const activeFileTabs = new Map() // sessionId -> path

    /**
     * Unsaved buffers, keyed `${sessionId}\u0000${path}`. The editor owns the
     * bytes; this is only the "has unsaved work" bit the tab's × and Esc need.
     */
    const dirtyFileTabs = new Set()

    /**
     * The last file-tree click the bridge inspected, kept for
     * `globalThis.__sshwspProbe` (diagnostic only).
     */
    let lastPreviewDecision = null

    /**
     * How many of our file views are mounted. The host renders only the active
     * view; a counter because the next mount may overlap the previous one by a
     * frame. Declared before `applyPreferences` (which reads it) to avoid its TDZ.
     */
    let mountedFileViews = 0

    /**
     * Normalize and publish the viewing preferences on boot, after every panel
     * save, and on each `/status` read. Normalizing here keeps a stale reply from
     * putting the bridge in a mode outside the two known ones.
     *
     * @param {{fileView?: unknown, showFiles?: unknown, hideComposer?: unknown}} [next] - the settings.
     */
    function applyPreferences (next) {
      const settings = {
        fileView: next?.fileView === 'conversation' ? 'conversation' : 'sidebar',
        showFiles: next?.showFiles === true,
        hideComposer: next?.hideComposer !== false,
      }
      if (
        settings.fileView === fileViewPreferences.fileView &&
        settings.showFiles === fileViewPreferences.showFiles &&
        settings.hideComposer === fileViewPreferences.hideComposer
      ) return
      fileViewPreferences = settings
      // The checkbox can flip while a file is open, so re-decide the composer here.
      applyComposerHiding()
      // Switching back to sidebar closes open file tabs: keeping them is not wanted.
      if (settings.fileView === 'sidebar' && openFileTabs.size > 0) closeEveryFileTab()
    }

    /**
     * Hide or show the host's sticky composer seat while a file view is open. The
     * seat is the sticky/fixed ancestor of the composer card, so the whole band
     * (card, fade mask, padding) goes away rather than just the input.
     */
    function applyComposerHiding () {
      if (typeof document === 'undefined') return
      const hide = mountedFileViews > 0 && fileViewPreferences.hideComposer === true
      const card = document.querySelector('[data-composer-card]')
      const target = composerSeatOf(card)
      if (target === null) return
      for (const node of document.querySelectorAll('[data-sshwsp-composer-off]')) {
        if (node !== target) node.removeAttribute('data-sshwsp-composer-off')
      }
      if (hide) target.setAttribute('data-sshwsp-composer-off', '')
      else target.removeAttribute('data-sshwsp-composer-off')
      // The composer band changed without a resize the scrollport would observe.
      if (typeof remeasureFilePanes === 'function') remeasureFilePanes()
    }

    /**
     * Ask the mounted file pane to measure itself again; set by
     * `useFilePaneHeight`, null while no file view is mounted.
     */
    let remeasureFilePanes = null

    /**
     * The host's composer seat: `[data-composer-seat]` if marked, else the nearest
     * sticky/fixed ancestor of the input card, found by walking up rather than
     * trusting CSS module class names.
     *
     * @returns {Element|null} the element to hide.
     */
    function composerSeatOf (card) {
      if (card === null || card === undefined || typeof window === 'undefined') return null
      // The host landmark survives layout changes; the walk is the fallback for a
      // build without it.
      const marked = card.closest('[data-composer-seat]')
      if (marked !== null && marked !== undefined) return marked
      let node = card.parentElement
      let fallback = card.parentElement
      while (node !== null && node !== document.body) {
        const position = window.getComputedStyle(node).position
        if (position === 'sticky' || position === 'fixed') return node
        fallback = node
        node = node.parentElement
      }
      return fallback
    }

    let registerFileTab = null

    /**
     * Register a tab for one file, once. `label` is a function so language changes
     * do not re-register; the path travels via `inject` because two tabs can share
     * a base name.
     *
     * @returns {boolean} whether the file now has a tab.
     */
    function ensureFileTab (path) {
      if (openFileTabs.has(path)) return true
      if (typeof registerFileTab !== 'function') return false
      const dispose = registerFileTab(path)
      if (typeof dispose !== 'function') return false
      openFileTabs.set(path, dispose)
      ensureFileTabDecoration()
      return true
    }

    /**
     * Which files each session has open, whether or not its tabs are mounted. A
     * `conversation.view` registration is plugin-wide, so tabs would otherwise
     * follow the user into every session. `openFileTabs` holds only the current
     * session's entries; switching away disposes them but keeps this roster, and
     * switching back re-registers the same paths.
     */
    const sessionOpenFiles = new Map()

    /** The Session whose file tabs are currently registered ('' = none yet). */
    let registeredSessionId = ''

    /**
     * Point the tab roster at one session: dispose current registrations but keep
     * this roster, then re-register the target session's files.
     *
     * @param {string} sessionId - the session that is now on screen.
     */
    function adoptSession (sessionId) {
      if (sessionId === '' || sessionId === registeredSessionId) return
      registeredSessionId = sessionId
      for (const [path, dispose] of [...openFileTabs]) {
        openFileTabs.delete(path)
        try { dispose() } catch { /* the owner may have collapsed the seat */ }
      }
      for (const path of sessionOpenFiles.get(sessionId) ?? []) ensureFileTab(path)
      ensureFileTabDecoration()
    }

    /** The last landmark element found; null until a conversation mounts. */
    let cachedSessionRoot = null

    /**
     * Read the session id from the host's `[data-conversation-session]` landmark.
     * Cached because this runs on every conversation mutation; only a replaced
     * shell pays for the lookup.
     *
     * @returns {string} the session id, or '' before a conversation renders.
     */
    function currentSessionId () {
      if (typeof document === 'undefined') return ''
      const root = cachedSessionRoot !== null && cachedSessionRoot.isConnected === true
        ? cachedSessionRoot
        : document.querySelector('[data-conversation-session]')
      cachedSessionRoot = root ?? null
      const id = root?.getAttribute('data-conversation-session') ?? ''
      return typeof id === 'string' ? id : ''
    }

    /** Follow the open Session, so the tab strip shows that Session's files. */
    function syncSessionTabs () {
      // Fast path: nothing open anywhere, so there is no roster to re-point.
      if (sessionOpenFiles.size === 0 && openFileTabs.size === 0) return
      const sessionId = currentSessionId()
      if (sessionId === '') return
      adoptSession(sessionId)
    }

    /**
     * Watch for a session switch via two signals: an attribute change when the
     * shell stays mounted, or a childList change when the shell is replaced
     * (e.g. workspace switch). Coalesced into one animation frame; the steady
     * state costs one cached attribute read because `syncSessionTabs` returns
     * early when nothing is open.
     *
     * @returns {() => void} the detach function.
     */
    function watchConversationSession () {
      if (typeof document === 'undefined' || typeof MutationObserver !== 'function') return () => {}
      let frame = 0
      const run = () => {
        frame = 0
        try { syncSessionTabs() } catch { /* a host without the landmark is fine */ }
      }
      const schedule = () => {
        if (frame !== 0) return
        frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(run) : setTimeout(run, 0)
      }
      const observer = new MutationObserver(schedule)
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-conversation-session'],
        childList: true,
        subtree: true,
      })
      schedule()
      return () => {
        observer.disconnect()
        if (frame !== 0) {
          if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
          if (typeof clearTimeout === 'function') clearTimeout(frame)
        }
      }
    }

    /**
     * Remember one open file for a session, in open order.
     */
    function rememberSessionFile (sessionId, path) {
      if (sessionId === '' || path === '') return
      const paths = sessionOpenFiles.get(sessionId)
      if (paths === undefined) {
        sessionOpenFiles.set(sessionId, [path])
        return
      }
      if (!paths.includes(path)) paths.push(path)
    }

    /** Forget one file in every Session (a close is a close wherever it happens). */
    function forgetSessionFile (path) {
      for (const [sessionId, paths] of [...sessionOpenFiles]) {
        const next = paths.filter(open => open !== path)
        if (next.length === 0) sessionOpenFiles.delete(sessionId)
        else if (next.length !== paths.length) sessionOpenFiles.set(sessionId, next)
      }
    }

    /**
     * Dispose registered tab handles but keep the roster: the host may re-declare
     * the seat or switch workspaces, and the next seat re-registers what was open.
     */
    function deregisterFileTabs () {
      for (const dispose of [...openFileTabs.values()]) {
        try { dispose() } catch { /* the owner may have collapsed the seat first */ }
      }
      openFileTabs.clear()
      registeredSessionId = ''
      ensureFileTabDecoration()
    }

    /** Drop every file tab (preference switched to the sidebar, or teardown). */
    function closeEveryFileTab () {
      deregisterFileTabs()
      activeFileTabs.clear()
      dirtyFileTabs.clear()
      sessionOpenFiles.clear()
    }

    /**
     * The single teardown `apply` returns: drop tabs, decoration observer, menu
     * and tooltip.
     */
    function releaseFileView () {
      closeEveryFileTab()
      registerFileTab = null
      tabMenuDetach?.()
      tabMenuDetach = null
      tabTipDetach?.()
      tabTipDetach = null
    }

    /** Open one file in its own conversation tab; false when no tab can exist. */
    function openFilePreview (sessionId, path) {
      if (typeof sessionId !== 'string' || sessionId === '') return false
      // Gate on the VIEWER, not the text whitelist: media has no text to read
      // and still opens; `binary` is rejected here.
      const viewer = viewerOf(path)
      if (viewer === 'binary') return false
      // `unknown` still opens: the bytes decide later, and need a session to probe.
      if (viewer === 'unknown' && typeof sessionId !== 'string') return false
      // Media is painted from a byte URL and needs an alias or a session. A local
      // workspace with neither stays with the host, which owns local files.
      if (viewer !== 'text' && viewer !== 'markdown') {
        const alias = aliasFor(path, sessionId)
        // A local workspace has a session to fence the read against, so claim it.
        if (alias === '' && (typeof sessionId !== 'string' || sessionId === '')) return false
      }
      // Tabs belong to the session on screen: adopt it before registering.
      adoptSession(sessionId)
      if (!ensureFileTab(path)) return false
      rememberSessionFile(sessionId, path)
      activeFileTabs.set(sessionId, path)
      activateFileTab(path)
      return true
    }

    /** Close one file's tab; `sessionId` is only the fallback conversation. */
    function closeFilePreview (path, sessionId) {
      const dispose = openFileTabs.get(path)
      if (dispose === undefined) return false
      openFileTabs.delete(path)
      try { dispose() } catch { /* the seat may already be gone */ }
      forgetSessionFile(path)
      for (const [id, open] of [...activeFileTabs]) {
        if (open === path) activeFileTabs.delete(id)
      }
      for (const key of [...dirtyFileTabs]) {
        if (key.endsWith(`\u0000${path}`)) dirtyFileTabs.delete(key)
      }
      ensureFileTabDecoration()
      // Prefer another open file over Chat so closing one of several tabs keeps the
      // file row; only the last close returns to the conversation.
      const remaining = [...openFileTabs.keys()]
      const openView = liveOpenView
      if (typeof openView === 'function' && typeof sessionId === 'string' && sessionId !== '') {
        const next = remaining.length > 0 ? remaining[remaining.length - 1] : null
        try {
          if (next === null) openView('chat', '')
          else {
            activeFileTabs.set(sessionId, next)
            activateFileTab(next)
          }
        } catch { /* an older host may not offer it */ }
      }
      return true
    }

    /**
     * The one file a tab label stands for, when exactly one matches. Fallback for
     * the frame before decoration stamps a path; ambiguous duplicate names return
     * undefined rather than closing the wrong file.
     */
    function pathOfTabLabel (text) {
      const name = String(text ?? '').replace(/\s*×\s*$/u, '').trim()
      if (name === '') return undefined
      const matches = [...openFileTabs.keys()].filter(path => fileTabName(path) === name)
      return matches.length === 1 ? matches[0] : undefined
    }

    /**
     * Close several file tabs, asking ONCE for the unsaved ones. Any refusal
     * cancels the whole batch.
     *
     * @returns {number} how many tabs were closed.
     */
    function closeTabs (paths, sessionId) {
      const list = [...new Set(paths)].filter(path => openFileTabs.has(path))
      if (list.length === 0) return 0
      // No session landmark means no id to key the dirty set by; fall back to
      // "any session has this path dirty" rather than discarding unsaved text.
      const isDirty = (path) => sessionId === ''
        ? [...dirtyFileTabs].some(key => key.endsWith(`\u0000${path}`))
        : isFileDirty(sessionId, path)
      const dirty = list.filter(path => isDirty(path))
      if (dirty.length > 0 && typeof window !== 'undefined' && typeof window.confirm === 'function') {
        const prompt = dirty.length === 1
          ? translate('edit.unsavedPrompt')
          : translate('preview.tabsUnsaved', { count: String(dirty.length) })
        if (window.confirm(prompt) !== true) return 0
      }
      for (const path of list) closeFilePreview(path, sessionId)
      return list.length
    }

    /** Close one file tab, with the same single-prompt rule as a batch. */
    function closeTab (path, sessionId) { return closeTabs([path], sessionId) }

    /** The marker the decoration pass stamps: the one exact tab handle. */
    const FILE_TAB_SELECTOR = '[data-conversation-tabs] [role="tab"]'

    /**
     * The context menu for one file tab. The host draws none on conversation tabs,
     * so the browser's default menu would appear. The marker
     * `data-sshwsp-tab-path` is both claim and idempotency guard; the label lookup
     * is only a first-frame fallback for a unique name. Verbs stay scoped to
     * marked file tabs.
     */
    /**
     * Which files the two batch verbs would take, from the session's roster. Pure
     * so the order rule is testable without a DOM: the roster is in open order,
     * host render order, with overflow at the right-hand end. A path not yet in
     * the list is treated as newest.
     *
     * @returns {{others: string[], right: string[]}} the two batches.
     */
    function fileBatchFor (paths, path) {
      // Not in the list means opened in the same tick; tabs append, so it is newest.
      const list = paths.includes(path) ? [...paths] : [...paths, path]
      const index = list.indexOf(path)
      return {
        others: list.filter(value => value !== path),
        right: index >= 0 ? list.slice(index + 1) : [],
      }
    }

    function openTabMenuAt (target, event) {
      const button = target.closest(FILE_TAB_SELECTOR)
      if (button === null) return false
      const marked = button.getAttribute('data-sshwsp-tab-path')
      const path = typeof marked === 'string' && marked !== ''
        ? marked
        : pathOfTabLabel(button.textContent ?? '')
      if (typeof path !== 'string' || path === '') return false
      const strip = button.closest('[data-conversation-tabs]')
      const sessionId = strip?.closest('[data-conversation-session]')?.getAttribute('data-conversation-session') ?? ''
      // Use the ROSTER, not the strip: a tab folded into the host's "more views"
      // overflow is still open but carries no marker. Open order equals strip
      // order, so "to the right" still means what it looks like.
      const roster = sessionOpenFiles.get(sessionId) ?? []
      const stamped = [...(strip?.querySelectorAll('[role="tab"][data-sshwsp-tab-path]') ?? [])]
        .map(node => node.getAttribute('data-sshwsp-tab-path'))
        .filter(value => typeof value === 'string' && value !== '')
      const paths = roster.length > 0 ? [...roster] : stamped
      const { others, right } = fileBatchFor(paths, path)
      showMenu([
        {
          id: 'filetab.close',
          label: translate('tabmenu.close'),
          glyph: 'file',
          run: () => { closeTab(path, sessionId) },
        },
        {
          id: 'filetab.closeOthers',
          label: translate('tabmenu.closeOthers'),
          glyph: 'file',
          disabled: others.length === 0,
          run: () => { closeTabs(others, sessionId) },
        },
        {
          id: 'filetab.closeRight',
          label: translate('tabmenu.closeRight'),
          glyph: 'file',
          disabled: right.length === 0,
          run: () => { closeTabs(right, sessionId) },
        },
      ], event.clientX, event.clientY)
      event.preventDefault()
      event.stopPropagation()
      return true
    }

    /**
     * Install the tab context menu. Capture phase, because the strip's own click
     * handling must not see a right-click we handled; non-file tabs are left alone
     * so the browser menu still works there.
     */
    function installTabMenu () {
      if (typeof document === 'undefined') return () => {}
      const onContextMenu = (event) => {
        const target = event.target
        if (!(target instanceof Element)) return
        if (target.closest(`[data-context-menu], [data-sshwsp-flowmenu]`) !== null) return
        openTabMenuAt(target, event)
      }
      document.addEventListener('contextmenu', onContextMenu, true)
      return () => document.removeEventListener('contextmenu', onContextMenu, true)
    }

    /** Detach for the tab menu, installed lazily on the first open. */
    let tabMenuDetach = null

    /** Detach for the tab tooltip, installed with the first open. */
    let tabTipDetach = null

    /**
     * A hover label for file tabs, drawn here instead of the browser's `title`:
     * the OS tooltip is a dark box that cannot be styled for the host's chrome.
     * Shows after a 320 ms delay and flips above the tab when the strip is low.
     */
    function installTabTip () {
      if (typeof document === 'undefined') return () => {}
      let tip = null
      let timer = null
      let anchor = null
      // Start to the right of the pointer so the box never covers the name.
      let pointerX = null

      const hide = () => {
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        anchor = null
        tip?.remove()
        tip = null
        document.body?.removeAttribute('data-sshwsp-tab-hover')
      }

      const show = (button) => {
        const path = button.getAttribute('data-sshwsp-tab-path')
        if (path === null || path === '') return
        if (tip === null) {
          tip = document.createElement('div')
          tip.className = 'sshwsp-tabtip sshwsp-tokens'
          tip.setAttribute('role', 'tooltip')
          document.body.appendChild(tip)
        }
        tip.textContent = displayPathOf(path)
        // Measured after setting text; keep the label inside the window.
        const box = button.getBoundingClientRect()
        const own = tip.getBoundingClientRect()
        const near = pointerX === null ? box.left + box.width / 2 : pointerX + 14
        const left = Math.min(Math.max(8, near), window.innerWidth - own.width - 8)
        // Under the tab by default; flips above only when it would leave the viewport.
        const below = box.bottom + 8
        const top = below + own.height <= window.innerHeight - 8 ? below : box.top - own.height - 8
        tip.style.left = `${Math.round(left)}px`
        tip.style.top = `${Math.round(Math.max(8, top))}px`
      }

      const over = (event) => {
        const target = event.target
        if (!(target instanceof Element)) return
        const button = target.closest('[role="tab"][data-sshwsp-tab-path]')
        if (button === null || button === anchor) return
        // The host also tooltips truncated labels (its React Tooltip primitive), so
        // stop pointerover in capture to prevent the host bubble without affecting
        // the click. This only works for synthesized pointerenter; pointerout can
        // still trigger it, hence the body attribute below.
        if (event.pointerType === 'mouse' || event.pointerType === undefined) event.stopPropagation()
        pointerX = event.clientX
        hide()
        // Second gate: while a file tab is hovered, CSS hides any host tooltip
        // bubble that still opened from a synthesized pointerenter.
        document.body?.setAttribute('data-sshwsp-tab-hover', '')
        anchor = button
        timer = setTimeout(() => {
          timer = null
          if (anchor === button) show(button)
        }, 320)
      }

      const out = (event) => {
        if (anchor === null) return
        const target = event.target
        if (!(target instanceof Element)) return
        if (target.closest('[role="tab"][data-sshwsp-tab-path]') !== anchor) return
        const next = event.relatedTarget
        if (next instanceof Node && anchor.contains(next)) return
        hide()
      }

      // Track pointer only while anchored; the pointer rarely sits 320 ms still.
      const moved = (event) => {
        if (anchor !== null) pointerX = event.clientX
      }

      document.addEventListener('pointerover', over, true)
      document.addEventListener('pointerout', out, true)
      document.addEventListener('pointermove', moved, true)
      // Any scroll or resize moves the tab under a fixed label, so hide it.
      window.addEventListener('scroll', hide, true)
      window.addEventListener('resize', hide)
      return () => {
        document.removeEventListener('pointerover', over, true)
        document.removeEventListener('pointerout', out, true)
        document.removeEventListener('pointermove', moved, true)
        window.removeEventListener('scroll', hide, true)
        window.removeEventListener('resize', hide)
        hide()
      }
    }

    /** One key for one buffer's unsaved state. */
    function fileDirtyKey (sessionId, path) { return `${sessionId}\u0000${path}` }

    /**
     * Publish one buffer's unsaved state for the tab's × and Esc handler, which run
     * outside the editor.
     */
    function setFileDirty (sessionId, path, dirty) {
      if (typeof sessionId !== 'string' || sessionId === '' || path === '') return
      const key = fileDirtyKey(sessionId, path)
      if (dirty === true) dirtyFileTabs.add(key)
      else dirtyFileTabs.delete(key)
    }

    /** Whether that buffer has unsaved work. */
    function isFileDirty (sessionId, path) {
      return dirtyFileTabs.has(fileDirtyKey(sessionId, path))
    }

    /**
     * The label a tab button carries, without the plugin-appended × and directory
     * tail siblings. `textContent` would glue them onto the name and break
     * matching; walking direct children avoids suffix-stripping the tail.
     *
     * @returns {string} the host's label.
     */
    function tabTextOf (element) {
      const parts = []
      for (const node of element.childNodes) {
        // Duck-typed rather than `instanceof Element` for cross-realm tabs.
        if (typeof node.hasAttribute === 'function' &&
          (node.hasAttribute('data-sshwsp-tab-dir') || node.hasAttribute('data-sshwsp-tab-close'))) continue
        parts.push(node.textContent ?? '')
      }
      return parts.join('').replace(/\s*×\s*$/u, '').trim()
    }

    /** `CSS.escape` where the host has it, a quoted-attribute fallback where not. */
    function cssEscape (value) {
      if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value)
      return String(value).replace(/["\\]/gu, '\\$&')
    }

    /**
     * One spelling for a path the user reads: the `ssh://` prefix keeps forward
     * slashes with a POSIX path behind it; Windows paths become backslashes.
     *
     * @returns {string} the path to display.
     */
    function displayPathOf (path) {
      const raw = String(path)
      const remote = /^(ssh:\/\/[^/]+)(\/.*)$/u.exec(raw)
      if (remote !== null) return remote[1] + remote[2].replace(/\\/gu, '/')
      if (/^[A-Za-z]:/u.test(raw) || raw.startsWith('\\\\') || raw.includes('\\')) {
        return raw.replace(/\//gu, '\\')
      }
      return raw
    }

    /** Path segments, splitting both separators (remote POSIX, local Windows). */
    function tabSegmentsOf (path) {
      return String(path).replace(/[?#].*$/u, '').replace(/[/\\]+$/u, '')
        .split(/[/\\]+/u)
        .filter(segment => segment !== '')
    }

    /**
     * The dim directory tail a colliding tab carries, e.g. `…\api`: the shortest
     * suffix that tells same-named open files apart. The bare name stays the tab
     * text; the tail is a separate span so it can ellipsis on its own and
     * disappears when the twin closes.
     *
     * @returns {string} the tail, or '' when the name is unique.
     */
    function tabDirTailFor (path) {
      const name = fileTabName(path)
      const roster = sessionOpenFiles.get(registeredSessionId) ?? [...openFileTabs.keys()]
      const twins = roster.filter(other => other !== path && fileTabName(other) === name)
      if (twins.length === 0) return ''
      const mine = tabSegmentsOf(path)
      // The tail is made of DIRECTORIES: the file name is already on the tab.
      const parents = mine.slice(0, -1)
      const shown = displayPathOf(path)
      const separator = shown.includes('\\') && !shown.startsWith('ssh://') ? '\\' : '/'
      for (let depth = 1; depth <= parents.length; depth += 1) {
        const candidate = parents.slice(-depth).join(separator)
        const clash = twins.some((other) => {
          const theirs = tabSegmentsOf(other).slice(0, -1)
          return theirs.length >= depth && theirs.slice(-depth).join(separator) === candidate
        })
        if (!clash) return `…${separator}${candidate}`
      }
      return ''
    }

    /**
     * Click the `index`-th element matching `selector` with text `label`.
     * Same-named tabs are pixel-equal; registration order matches host render
     * order, so the n-th match is the n-th file.
     */
    function clickNthByText (selector, label, index) {
      let seen = 0
      for (const element of document.querySelectorAll(selector)) {
        if (tabTextOf(element) !== label) continue
        if (seen === index) {
          element.click()
          return true
        }
        seen += 1
      }
      return false
    }

    /**
     * The host's view switcher, captured from the mounted view's props, so the
     * DOM-level × can return the session to Chat after the last close.
     */
    let liveOpenView = null

    /**
     * Make one file's tab the active conversation view by clicking the host's own
     * tab element: that handler activates the view AND records the choice on the
     * session store. Retries for a few frames because registration renders
     * asynchronously; the stamped marker is tried first, then a unique label. If
     * the tab is folded into the narrow-window "more views" menu, opens that menu
     * and clicks its entry. Never clicks blind; a miss leaves the tab to the user.
     */
    function activateFileTab (path, attempt = 0) {
      try {
        const marked = document.querySelector(`[role="tab"][data-sshwsp-tab-path="${cssEscape(path)}"]`)
        if (marked !== null) {
          marked.click()
          return
        }
        const label = fileTabName(path)
        const index = [...openFileTabs.keys()].filter(open => fileTabName(open) === label).indexOf(path)
        if (index >= 0 && clickNthByText('[role="tab"]', label, index)) return
        const row = document.querySelector('[data-conversation-tabs]')
        if (row !== null) {
          if (attempt >= 10 && clickNthByText('[role="menuitem"]', label, index)) return
          if (attempt === 10) {
            const more = row.parentElement?.querySelector('[aria-haspopup="menu"]')
            if (more !== undefined && more !== null) more.click()
          }
        }
        if (attempt < 40) window.setTimeout(() => { activateFileTab(path, attempt + 1) }, 30)
      } catch { /* a host without the tab leaves the choice to the user */ }
    }

    /**
     * Fixed width every file tab takes, and the slice the × owns. Fixed rather
     * than content-sized so the row does not reflow as files open and close; the
     * close room keeps the label off the ×.
     */
    const FILE_TAB_WIDTH = 132
    const FILE_TAB_CLOSE_ROOM = 22

    /**
     * Where file tabs sit in the strip: after every built-in view (Chat 0,
     * Trajectory 10, Lineage/Stats 40). An entry without an order sorts as 0,
     * which would put file tabs between Chat and Trajectory.
     */
    const FILE_TAB_ORDER = 100

    /**
     * Mark the host's tabs for our files and give each a ×: the host draws no close
     * affordance, and the marker doubles as idempotency guard and activation
     * handle for duplicate base names. Reads only module-level state, so it can
     * run from a MutationObserver without a React render.
     */
    function decorateFileTabs () {
      const strip = document.querySelector('[data-conversation-tabs]')
      if (strip === null || openFileTabs.size === 0) {
        // No file tab: never leave the composer hidden, even if the host rebuilt
        // the seat after the last close.
        applyComposerHiding()
        return
      }
      // A rebuilt conversation root hides its landmark from the attribute observer.
      syncSessionTabs()
      const seen = new Map()
      for (const button of strip.querySelectorAll('[role="tab"]')) {
        const text = tabTextOf(button)
        const candidates = [...openFileTabs.keys()].filter(path => fileTabName(path) === text)
        if (candidates.length === 0) continue
        const at = seen.get(text) ?? 0
        seen.set(text, at + 1)
        const path = candidates[at]
        if (path === undefined) continue
        button.setAttribute('data-sshwsp-tab-path', path)
        // Never set `title`: the browser's dark tooltip fights the host chrome.
        // The open pane already names the file in its header.
        button.removeAttribute('title')
        const tail = tabDirTailFor(path)
        const labelNode = button.firstElementChild
        labelNode?.removeAttribute('title')
        if (labelNode !== null && labelNode !== undefined && !labelNode.hasAttribute('data-sshwsp-tab-close')) {
          Object.assign(labelNode.style, {
            display: 'inline-block',
            verticalAlign: 'bottom',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            // The name keeps its place; a collision tail gets the leftover space,
            // a unique name may use the whole tab.
            maxWidth: tail === '' ? '100%' : '56%',
          })
        }
        const previousTail = button.querySelector('[data-sshwsp-tab-dir]')
        if (tail === '') {
          previousTail?.remove()
        } else {
          const tailNode = previousTail ?? document.createElement('span')
          if (previousTail === null) {
            tailNode.setAttribute('data-sshwsp-tab-dir', '')
            if (labelNode !== null && labelNode !== undefined) labelNode.insertAdjacentElement('afterend', tailNode)
            else button.appendChild(tailNode)
          }
          if (tailNode.textContent !== tail) tailNode.textContent = tail
          Object.assign(tailNode.style, {
            display: 'inline-block',
            verticalAlign: 'bottom',
            // Ellipsis must eat the LEFT edge: the tail's end distinguishes twins.
            direction: 'rtl',
            textAlign: 'left',
            maxWidth: '38%',
            marginLeft: '6px',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontSize: '12px',
            color: 'var(--dsw-alias-label-secondary, currentColor)',
          })
        }
        // Pinned width and × stop the row wrapping/reflowing when files open and
        // close; padding reserves the space the × sits in.
        Object.assign(button.style, {
          position: 'relative',
          boxSizing: 'border-box',
          flex: `0 0 ${FILE_TAB_WIDTH}px`,
          width: `${FILE_TAB_WIDTH}px`,
          minWidth: `${FILE_TAB_WIDTH}px`,
          maxWidth: `${FILE_TAB_WIDTH}px`,
          paddingRight: `${FILE_TAB_CLOSE_ROOM}px`,
        })
        if (button.querySelector('[data-sshwsp-tab-close]') !== null) continue
        const close = document.createElement('span')
        close.setAttribute('data-sshwsp-tab-close', '')
        close.setAttribute('role', 'button')
        close.setAttribute('aria-label', translate('preview.tabClose'))
        close.setAttribute('title', translate('preview.tabClose'))
        close.textContent = '×'
        Object.assign(close.style, {
          position: 'absolute',
          right: '4px',
          top: '50%',
          transform: 'translateY(-50%)',
          padding: '0 2px',
          color: 'var(--dsw-alias-label-secondary, currentColor)',
          fontSize: '12px',
          lineHeight: '1',
          cursor: 'pointer',
        })
        close.addEventListener('click', (event) => {
          event.preventDefault()
          event.stopPropagation()
          // One close path for × and context menu: dirty prompt and view rule stay shared.
          closeTab(path, stripSessionId(strip))
        })
        button.appendChild(close)
      }
      // A rebuilt seat can drop the composer attribute: re-decide after decorating.
      applyComposerHiding()
    }

    /** The session a tab strip belongs to, from the host's own landmark. */
    function stripSessionId (strip) {
      return strip.closest('[data-conversation-session]')?.getAttribute('data-conversation-session') ?? ''
    }

    /** The decoration pass's observer, while at least one file tab exists. */
    let fileTabDecoration = null

    /**
     * Keep the × on file tabs across React re-renders via a MutationObserver. The
     * pass is idempotent (the marker guards it), installed only while file tabs
     * exist, and gives up when the last tab closes.
     *
     * @returns {() => void} the observer's detach function.
     */
    function installFileTabDecoration () {
      const decorate = () => {
        try { decorateFileTabs() } catch { /* decoration is cosmetic, never load-bearing */ }
      }
      let strip = null
      let stripObserver = null
      const attach = () => {
        // A connected cached strip IS the answer; querying the whole document on
        // every streaming mutation was measurable work for no new information.
        if (strip !== null && strip.isConnected === true) return
        const next = document.querySelector('[data-conversation-tabs]')
        if (next === strip) return
        stripObserver?.disconnect?.()
        stripObserver = null
        strip = next
        if (strip === null) return
        stripObserver = new MutationObserver(decorate)
        // No `characterData`: writing our own nodes' text would re-enter the
        // observer. React replaces label nodes rather than editing text in place.
        stripObserver.observe(strip, { childList: true, subtree: true })
        decorate()
      }
      const rootObserver = new MutationObserver(attach)
      rootObserver.observe(document.documentElement, { childList: true, subtree: true })
      attach()
      return () => {
        rootObserver.disconnect()
        stripObserver?.disconnect?.()
      }
    }

    /** Start or stop the decoration pass to match the open tab set. */
    function ensureFileTabDecoration () {
      if (openFileTabs.size > 0 && tabMenuDetach === null) tabMenuDetach = installTabMenu()
      if (openFileTabs.size > 0 && tabTipDetach === null) tabTipDetach = installTabTip()
      if (openFileTabs.size === 0) {
        fileTabDecoration?.()
        fileTabDecoration = null
        return
      }
      if (fileTabDecoration !== null) return
      if (typeof document === 'undefined') return
      fileTabDecoration = installFileTabDecoration()
    }

    /**
     * One file, filling the conversation area. The view is IN FLOW (the tab's
     * content), not an overlay. `filePath` arrives via `inject` so duplicate base
     * names still identify the right file; the session comes from props or the
     * body landmark.
     */
    /**
     * Size the file view to the conversation's scrollport rather than its content
     * height, so the pane scrolls inside and the footer stays put. Measured in JS
     * because the scrollport and sticky composer seat are host-owned boxes.
     * A new path re-measures.
     */
    function useFilePaneHeight (rootRef, path) {
      React.useEffect(() => {
        const node = rootRef.current
        if (node === null) return undefined
        const scroller = node.closest('[data-conversation-scroll]')
        if (scroller === null) return undefined
        let frame = 0
        const observedBands = new Set()
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { schedule() }) : null
        const apply = () => {
          frame = 0
          const scrollRect = scroller.getBoundingClientRect()
          const paneRect = node.getBoundingClientRect()
          // Normally the top of the scrollport; count anything the host puts above.
          const top = Math.max(scrollRect.top, paneRect.top)
          const floor = scrollRect.top + scroller.clientHeight
          // The composer may be in flow, sticky, overlaid or hidden. Its top edge
          // bounds the pane; the seat is preferred, the card is the fallback.
          const seat = scroller.querySelector('[data-composer-seat]')
            ?? document.querySelector('[data-composer-seat]')
          const card = scroller.querySelector('[data-composer-card]')
            ?? document.querySelector('[data-composer-card]')
          let limit = floor
          for (const band of [seat, card]) {
            if (band === null) continue
            const rect = band.getBoundingClientRect()
            if (rect.height > 0 && rect.top > top && rect.top < floor) {
              limit = rect.top
              break
            }
          }
          // Floor 180 keeps a not-yet-laid-out shell from collapsing; the ceiling
          // caps at the scrollport; the guard stops settled panes re-rendering.
          const height = Math.max(180, Math.round(Math.min(scroller.clientHeight, limit - top)))
          if (node.style.height !== `${height}px`) node.style.height = `${height}px`
          // Watch bands that exist now, so a composer recreated later is tracked too.
          if (observer !== null) {
            observer.observe(scroller)
            for (const band of [seat, card]) {
              if (band !== null && !observedBands.has(band)) {
                observedBands.add(band)
                observer.observe(band)
              }
            }
          }
        }
        const schedule = () => {
          if (frame !== 0) return
          frame = typeof requestAnimationFrame === 'function'
            ? requestAnimationFrame(apply)
            : setTimeout(apply, 0)
        }
        // The composer toggle resizes the pane without a resize event (see applyComposerHiding).
        remeasureFilePanes = schedule
        schedule()
        if (typeof window !== 'undefined') window.addEventListener('resize', schedule)
        // The composer mounts a beat after a session transition; two re-measures cover it.
        const timers = typeof setTimeout === 'function' ? [setTimeout(schedule, 120), setTimeout(schedule, 480)] : []
        return () => {
          if (frame !== 0) {
            if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
            if (typeof clearTimeout === 'function') clearTimeout(frame)
          }
          for (const timer of timers) clearTimeout(timer)
          if (observer !== null) observer.disconnect()
          if (remeasureFilePanes === schedule) remeasureFilePanes = null
          if (typeof window !== 'undefined') window.removeEventListener('resize', schedule)
          node.style.height = ''
        }
      }, [rootRef, path])
    }

    /**
     * Document-switch glyphs drawn here rather than borrowed from the icons
     * chunk: tiny marks whose `currentColor` follows the button state.
     */
    function PreviewGlyph () {
      return jsxs('svg', {
        width: 11, height: 11, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
        children: [
          jsx('path', { d: 'M1.4 8S3.7 3.6 8 3.6 14.6 8 14.6 8 12.3 12.4 8 12.4 1.4 8 1.4 8Z' }),
          jsx('circle', { cx: 8, cy: 8, r: 1.9 }),
        ],
      })
    }

    /** The `</>` mark for source mode: two chevrons and no slash (it crowds at 11px). */
    function SourceGlyph () {
      return jsx('svg', {
        width: 11, height: 11, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
        children: jsx('path', { d: 'M5.6 4.4 2.4 8l3.2 3.6M10.4 4.4 13.6 8l-3.2 3.6' }),
      })
    }

    function ConversationFileView (props) {
      const t = props.t
      const filePath = typeof props.filePath === 'string' ? props.filePath : ''
      const givenSessionId = typeof props.sessionId === 'string'
        ? props.sessionId
        : (typeof props.session?.id === 'string' ? props.session.id : '')
      // Font size is the persisted viewing preference: paint the local copy, then
      // let the store correct it. The separate text state keeps half-typed numbers
      // from being clamped on every keystroke.
      const [fontSize, setFontSize] = React.useState(() => clampFontSize(props.fontSize))
      const [fontSizeText, setFontSizeText] = React.useState(() => String(clampFontSize(props.fontSize)))
      React.useEffect(() => {
        const next = clampFontSize(props.fontSize)
        setFontSize(next)
        setFontSizeText(String(next))
      }, [props.fontSize])
      const fontTokens = React.useMemo(() => fontTokensOf(fontSize), [fontSize])
      const changeFontSize = React.useCallback(async (value) => {
        const next = clampFontSize(value)
        const previous = fontSize
        setFontSize(next)
        setFontSizeText(String(next))
        if (typeof props.onFontSize !== 'function') return
        try {
          const stored = await props.onFontSize(next)
          if (stored === null) {
            setFontSize(previous)
            setFontSizeText(String(previous))
          } else if (stored !== undefined) {
            setFontSize(clampFontSize(stored))
            setFontSizeText(String(clampFontSize(stored)))
          }
        } catch {
          setFontSize(previous)
          setFontSizeText(String(previous))
        }
      }, [fontSize, props.onFontSize])
      const typeFontSize = React.useCallback((raw) => {
        const text = String(raw ?? '')
        setFontSizeText(text)
        const size = Number(text)
        if (text !== '' && Number.isInteger(size) && size >= DOC_FONT_MIN && size <= DOC_FONT_MAX) {
          void changeFontSize(size)
        }
      }, [changeFontSize])
      const commitFontSize = React.useCallback(() => {
        const next = clampFontSize(fontSizeText)
        setFontSizeText(String(next))
        if (next !== fontSize) void changeFontSize(next)
      }, [fontSize, fontSizeText, changeFontSize])
      const rootRef = React.useRef(null)
      const [hostSessionId, setHostSessionId] = React.useState('')
      const sessionId = givenSessionId !== '' ? givenSessionId : hostSessionId
      React.useEffect(() => {
        if (givenSessionId !== '' || hostSessionId !== '' || rootRef.current === null) return
        const host = rootRef.current.closest('[data-conversation-session]')
        const id = host?.getAttribute('data-conversation-session') ?? ''
        if (id !== '') setHostSessionId(id)
      }, [givenSessionId, hostSessionId])

      // Mount/unmount is exactly "this file is the open view" (the host renders
      // only the active view), so the counter hides the sticky composer beneath it.
      React.useEffect(() => {
        mountedFileViews += 1
        applyComposerHiding()
        // The seat may be recreated a frame later; re-apply after mount.
        const frame = typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame(() => { applyComposerHiding() })
          : 0
        return () => {
          if (frame !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
          mountedFileViews = Math.max(0, mountedFileViews - 1)
          applyComposerHiding()
        }
      }, [])

      // Keep the host's view switcher in a module binding for the DOM-level ×.
      const openView = props.openView
      React.useEffect(() => {
        if (typeof openView !== 'function') return undefined
        liveOpenView = openView
        return () => { if (liveOpenView === openView) liveOpenView = null }
      }, [openView])

      // Publish dirty state to the module map for the tab's × and Esc; keep a
      // local copy because the map is not reactive for the preview switch button.
      const [dirty, setDirty] = React.useState(() => isFileDirty(sessionId, filePath))
      const onDirtyChange = React.useCallback((value) => {
        const next = value === true
        setDirty(next)
        setFileDirty(sessionId, filePath, next)
      }, [sessionId, filePath])

      // The viewer registry decides how the file opens; `unknown` is sniffed async.
      const [viewer, setViewer] = React.useState(() => viewerOf(filePath))
      const [sniffing, setSniffing] = React.useState(() => viewerOf(filePath) === 'unknown')
      React.useEffect(() => {
        const initial = viewerOf(filePath)
        if (initial !== 'unknown') {
          setViewer(initial)
          setSniffing(false)
          return undefined
        }
        let live = true
        setSniffing(true)
        probeFile(filePath, sessionId).then((kind) => {
          if (!live) return
          setViewer(kind)
          setSniffing(false)
        })
        return () => { live = false }
      }, [filePath, sessionId])
      const isDocument = viewer === 'markdown' || viewer === 'html'
      const isMedia = viewer === 'image' || viewer === 'video' || viewer === 'audio' || viewer === 'pdf'
      const [mode, setMode] = React.useState(() => (isDocument ? 'preview' : 'source'))
      const [modeNotice, setModeNotice] = React.useState('')
      const showPreview = isDocument && mode === 'preview'

      // Esc closes this tab like its ×, unless a modal dialog is open or focus is
      // inside the editor's own find bar.
      const requestClose = React.useCallback(() => {
        if (isFileDirty(sessionId, filePath) && typeof window !== 'undefined' && typeof window.confirm === 'function') {
          if (window.confirm(t('edit.unsavedPrompt')) !== true) return
        }
        closeFilePreview(filePath, sessionId)
      }, [filePath, sessionId, t])
      React.useEffect(() => {
        if (filePath === '') return undefined
        const onKeyDown = (event) => {
          if (event.key !== 'Escape' || event.defaultPrevented) return
          if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) return
          if (document.activeElement !== null && document.activeElement.closest('.sshwsp-editor-panel') !== null) return
          requestClose()
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => document.removeEventListener('keydown', onKeyDown, true)
      }, [filePath, requestClose])

      // The footer belongs to the pane; size it to the view area.
      useFilePaneHeight(rootRef, filePath)

      if (filePath === '') return null

      // Two modes for documents, source only otherwise. The bar sits in flow, not
      // over the text. A dirty buffer keeps the preview button but refuses the
      // switch with a notice, because preview reads the file from disk.
      const modes = isDocument
        ? jsxs('div', { className: 'sshwsp-filepane-bar', children: [
            modeNotice === ''
              ? null
              : jsx('span', { className: 'sshwsp-filepane-modehint', role: 'status', children: modeNotice }),
            jsx('div', { className: 'sshwsp-docmodes', role: 'group', 'aria-label': t('preview.modes'), children: [
              jsx('button', {
                type: 'button',
                className: 'sshwsp-docmode' + (mode === 'preview' ? ' sshwsp-docmode-on' : ''),
                'data-mode': 'preview',
                'aria-pressed': mode === 'preview' ? 'true' : 'false',
                'aria-disabled': dirty ? 'true' : undefined,
                title: dirty ? t('preview.dirtyBlocked') : t('preview.modePreviewHint'),
                onClick: () => {
                  if (dirty) {
                    setModeNotice(t('preview.dirtyBlocked'))
                    return
                  }
                  setModeNotice('')
                  setMode('preview')
                },
                children: [
                  jsx(PreviewGlyph, {}),
                  jsx('span', { children: t('preview.modePreview') }),
                ],
              }),
              jsx('button', {
                type: 'button',
                className: 'sshwsp-docmode' + (mode === 'source' ? ' sshwsp-docmode-on' : ''),
                'data-mode': 'source',
                'aria-pressed': mode === 'source' ? 'true' : 'false',
                title: t('preview.modeSourceHint'),
                onClick: () => {
                  setModeNotice('')
                  setMode('source')
                },
                children: [
                  jsx(SourceGlyph, {}),
                  jsx('span', { children: t('preview.modeSource') }),
                ],
              }),
            ] }),
            // Font size sits to the right so it is visible in either mode; writes
            // the persisted preference and its tokens apply to preview and editor.
            jsx('span', {
              className: 'sshwsp-editor-font sshwsp-filepane-font sshwsp-fontsize',
              title: t('edit.fontSizeHint'),
              children: [
                jsx('input', {
                  className: 'sshwsp-fontsize-input',
                  type: 'number',
                  min: DOC_FONT_MIN,
                  max: DOC_FONT_MAX,
                  step: 1,
                  value: fontSizeText,
                  'aria-label': t('edit.fontSizeLabel'),
                  onChange: (event) => typeFontSize(event.target.value),
                  onBlur: commitFontSize,
                  onKeyDown: (event) => { if (event.key === 'Enter') commitFontSize() },
                }),
                jsx('span', { className: 'sshwsp-fontsize-unit', children: 'px' }),
              ],
            }),
          ] })
        : null

      return jsx('section', {
        ref: rootRef,
        className: 'sshwsp-filepane sshwsp-tokens',
        style: fontTokens,
        'data-sshwsp-filepane': '1',
        'data-sshwsp-mode': sniffing ? 'sniffing' : (isMedia ? viewer : (isDocument ? mode : 'source')),
        'data-sshwsp-viewer': viewer,
        'aria-label': t('preview.title'),
        children: [
          jsxs('div', { className: 'sshwsp-filepane-head', children: [
            jsx('span', {
              className: 'sshwsp-filepane-name',
              title: displayPathOf(filePath),
              children: fileTabName(filePath),
            }),
            jsx('button', {
              type: 'button',
              className: 'sshwsp-filepane-close',
              'aria-label': t('preview.tabClose'),
              title: t('preview.tabClose'),
              onClick: () => closeFilePreview(filePath, sessionId),
              children: '×',
            }),
          ] }),
          modes,
          jsx('div', { className: 'sshwsp-filepane-body', children:
            sniffing
              ? jsx('div', { className: 'sshwsp-filepane-note', role: 'status', children: t('preview.sniffing') })
              : viewer === 'binary'
                ? jsx(BinaryNote, { path: filePath, t })
                : isMedia
              ? jsx(MediaPreview, { path: filePath, sessionId, kind: viewer, t })
              : showPreview
                ? (viewer === 'html'
                    ? jsx(HtmlPreview, { path: filePath, sessionId, t })
                    : jsx(DocumentPreview, { path: filePath, sessionId, t }))
                : jsx(React.Suspense, { fallback: jsx('div', { className: 'sshwsp-filepane-note', role: 'status', children: t('preview.loading') }), children:
                    jsx(Editor, {
                      path: filePath,
                      sessionId,
                      t,
                      fontSize,
                      onFontSize: changeFontSize,
                      inline: true,
                      surface: 'conversation',
                      onClose: requestClose,
                      onDirtyChange,
                    }),
                  }),
          }),
        ],
      })
    }
      // The seat: one registered entry per open file, disposed with the declaration.
      slots.inject('conversation.view', () => {
        registerFileTab = (path) => slots.register({
          name: 'conversation.view',
          id: fileTabIdOf(path),
          order: FILE_TAB_ORDER,
          label: () => fileTabName(path),
          inject: (sessionId) => ({
            t: translate,
            filePath: path,
            sessionId,
            fontSize: host.editorFontSize?.(),
            onFontSize: host.saveEditorFontSize,
          }),
        }, ConversationFileView)
        const stopSessionWatch = watchConversationSession()
        return () => {
          stopSessionWatch()
          registerFileTab = null
          // The host disposed every entry in this seat; handles are dead but the
          // roster stays, so the next seat puts the open files back.
          deregisterFileTabs()
        }
      })

      return {
        open: openFilePreview,
        close: closeFilePreview,
        closeTab,
        closeTabs,
        pathOfTabLabel,
        applyPreferences,
        applyComposerHiding,
        isPreviewablePath,
        previewNameOf,
        probe: () => ({
          preferences: { ...fileViewPreferences },
          openFiles: [...openFileTabs.keys()],
          openSessions: [...sessionOpenFiles.entries()].map(([id, paths]) => [id, [...paths]]),
          registeredSession: registeredSessionId,
          dirtyFiles: [...dirtyFileTabs],
          lastClick: lastPreviewDecision,
          styles: styleEvidence(),
        }),
        release: releaseFileView,
      }
    }

    exports.installFileView = installFileView
    return module.exports
  },
})
