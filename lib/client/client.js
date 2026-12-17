window.__ModuleLoader__.load({
  id: '@shiqyka/dsh-ssh-workspace',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const { createPortal } = require('react-dom')
    const { jsx, jsxs, Fragment } = require('react/jsx-runtime')

    // =========================================================================
    // Map of this file
    // =========================================================================
    //
    // This bundle holds the API table and behavior installed during `apply`:
    // file-tree and composer bridges, and the transfer queue. Data and
    // gesture-only behavior live in sibling chunks fetched via `require.async`.
    //
    // Boot chunks load in manifest batches: kernel, icons, locale, styles, queue,
    // selection, marks. `client.chunks.js` is fetched first; each chunk declares
    // `borrows` (names exported at the bottom of this file) and `after`
    // dependencies, which scripts/client-map.mjs --check-deps verifies against
    // the actual code. tests/support/free-names.mjs and client-chunk-smoke.mjs
    // enforce the borrow/export contract.
    //
    // `client.fileview.js` also loads in `apply`: the first file click can beat
    // a lazy fetch. Its HTML preview runs scripts by default. Other chunks load
    // on demand: dialogs, panel, add-workspace, transfer-queue, history, editor;
    // the panel also lazy-loads forwards and panel-audit.
    // Editing this entry bumps the chunk URL revision so the host reloads it.
    //
    // Each section below has a `// ====` banner; keep these entries in matching
    // order (checked by scripts/client-map.mjs and client-shape-smoke).
    //
    //   1. The stateless bottom layer, loaded in apply (all of it; in the chunk)
    //   2. Locale, loaded in apply (the bindings; the tables are in the chunk)
    //   3. Stylesheet, loaded in apply
    //   4. SVG Icons, loaded in apply
    //   5. Dialogs, loaded on demand (host editor / directory picker / report)
    //   6. Main panel, loaded on demand (the dashboard itself)
    //   7. Add-workspace flow, loaded on demand (the picker occupants)
    //   8. Panel icon (sidebar row glyph)
    //   9. Panel page wrapper
    //  10. Remote-workspace marks, loaded in apply (the decoration; the pass is in the chunk)
    //  11. Composer file bridge (drag / right-click → @ reference)
    //  12. Transfer queue (batch uploads, progress overlay, cancellation)
    //  13. Transfers from DSH's own file tree (row rename / delete)
    //  14. File-panel header actions
    //  15. Host file tree: Windows-style multi-select
    //  16. Change-request tab: recent commit history
    //  17. Preview in conversation (the file view tab; the view itself is in the chunk)
    //  18. Plugin apply
    //
    // =========================================================================

    // =========================================================================
    // The stateless bottom layer, loaded in apply
    // =========================================================================
    //
    // The seam is one-way: `client.kernel.js` borrows nothing from this file,
    // while this file's stubs are filled by `loadBootChunks()` before `apply`
    // registers any slot. The manifest fetches first because its data decides
    // the load order of every other boot chunk.
    const chunksModule = () => require.async('./client.chunks.js')
    const kernelModule = () => require.async('./client.kernel.js')
    let API = undefined

    let BROWSE_LIST_LIMIT = undefined
    let COMPOSER_CARD_SELECTOR = undefined

    let DELETE_COUNT_LIMIT = undefined
    let DRAG_MIME = undefined
    let FLOW_MENU_WIDTH = undefined

    let FLOW_MENU_WIDTH_ROOMY = undefined
    let FLOW_PRIORITY = undefined

    let FORGE_TAB_GRACE_MS = undefined
    let FORGE_TAB_KEYS = undefined
    let FORGE_TAB_SHADOW_PRIORITY = undefined
    let MENU_GLYPH_PATHS = undefined
    let OS_TREE_SELECTOR = undefined
    let PANEL_ID = undefined
    let PANEL_ORDER = undefined
    let PATH_PREVIEW_DEBOUNCE_MS = undefined
    let TASK_MENU_ATTR = undefined
    let TOAST_DISMISS_MS = undefined
    let TREE_BODY_SELECTOR = undefined
    let TREE_ROW_SELECTOR = undefined
    let absentForgeHook = undefined
    let applyTreeSelection = undefined
    let backdropDismiss = undefined
    let blankMenuScopeOf = undefined
    let capabilityNotes = undefined
    let childDirectoryPath = undefined

    let clearOsDropHighlight = undefined

    let clearTreeTextSelection = undefined
    let countDeleteContents = undefined

    let createMenuSeparator = undefined
    let createOperationController = undefined
    let createSessionCatchUp = undefined
    let directoryDraft = undefined
    let directoryPath = undefined
    let draftDirectoryTarget = undefined

    let dropFolderNames = undefined
    let dragPayloadFrom = undefined

    let dropOffsetFromEvent = undefined
    let dropPointFromEvent = undefined

    let entryNameOf = undefined
    let fetchJson = undefined
    let fetchReportText = undefined
    let filesTransferOf = undefined

    let firstClaim = undefined
    let focusSoleComposer = undefined

    let focusTreeCursor = undefined
    let focusableWithin = undefined

    let focusedElement = undefined
    let forgeFaceOf = undefined
    let forgeHookCache = undefined
    let formatBytes = undefined
    let hasSlotTabHook = undefined

    let hideDropCaret = undefined

    let identity = undefined

    let isForgeTabEntry = undefined
    let isNetworkFailure = undefined
    let isUsableForgeSplit = undefined

    let joinLocalPath = undefined
    let localBlankTargetOf = undefined
    let makeLocalPicker = undefined
    let mentionToken = undefined
    let modalLayer = undefined
    let mutationPolicyOf = undefined
    let narrowDirectoryEntries = undefined
    let sortPickerEntries = undefined
    let nextMenuIndex = undefined

    let normalizeRoot = undefined
    let officialTranslateSeat = undefined
    let osDropPlan = undefined
    let pickDirTarget = undefined
    let pickFileTarget = undefined
    let pickLocalFiles = undefined
    let postFileInChunks = undefined
    let postUploadChunk = undefined

    let randomHexId = undefined

    let readComposerRoot = undefined
    let readResponseBlob = undefined

    let referenceFor = undefined
    let refreshFilesPanel = undefined

    let rememberTreeSelection = undefined

    let remoteDirOf = undefined
    let remoteTargetOf = undefined

    let renameAnchorOf = undefined
    let requestJson = undefined
    let hasForwardingDirectoryFlow = undefined
    let resolveBrowseFlow = undefined

    let resolveComposerTarget = undefined
    let resolveTargets = undefined
    let resolveTreeAnchor = undefined

    let responseErrorText = undefined
    let rowOfPath = undefined

    let rowReferenceKind = undefined
    let saveViaAnchor = undefined

    let selectToastDetail = undefined

    let setOsDropHighlight = undefined

    let showDropCaret = undefined
    let splitDroppedFolders = undefined
    let splitForgeFace = undefined
    let streamIntoHandle = undefined
    let subscribeTransferActionsSlot = undefined
    let subscribeTransferQueue = undefined
    let toastActionOf = undefined
    let toastCopyText = undefined

    let toastError = undefined
    let toastModel = undefined
    let transferActionsSlotListeners = undefined

    let transferCancelledError = undefined

    let transferPausedError = undefined
    let transferQueueListeners = undefined

    let transferQueueWorkers = undefined

    let treeAnchorPath = undefined

    let treeContainerOf = undefined

    let treeRootOf = undefined
    let treeRootOfContainer = undefined

    let treeRowModel = undefined

    let treeRowSelectable = undefined
    let treeScopeKeyOf = undefined

    let treeSelectableRows = undefined

    let treeSelectedItems = undefined

    let treeSelectionContainers = undefined
    let treeSelectionScopes = undefined

    let treeSelectionStates = undefined
    let treeSessionOfContainer = undefined
    let unfoldRemoteSpelling = undefined
    // =========================================================================
    // Locale, loaded in apply
    // =========================================================================
    const localeModule = () => require.async('./client.locale.js')
    let NS = 'dsh-ssh-workspace'
    let zh = {}
    let en = {}
    let applyParams = (text) => text
    let makeTranslate = () => (key) => key
    let relativeTimeText = () => ''
    let provenanceText = () => undefined

    // =========================================================================
    // Stylesheet, loaded in apply
    // =========================================================================
    // Awaited in `apply`: rendering before CSS arrives flashes unstyled.
    const stylesModule = () => require.async('./client.styles.js')
    let injectStyles = () => {}

    // =========================================================================
    // SVG Icons, loaded in apply
    // =========================================================================
    // Boot-loaded because sidebar, file-tree menu, and workspace decoration
    // read these glyphs before any lazy load can run.
    const iconsModule = () => require.async('./client.icons.js')
    let REMOTE_MARK_VIEWBOX = ''
    let RemoteMarkIcon = () => null
    let ServerIcon = () => null
    let FolderIcon = () => null
    let FileIcon = () => null
    let GlobeIcon = () => null
    let ArrowLeftIcon = () => null
    let CloseIcon = () => null
    let PauseIcon = () => null
    let PlayIcon = () => null
    let RefreshIcon = () => null
    let ChevronIcon = () => null
    let TRAY_BASE_PATH = ''
    let TRAY_ARROW_PATHS = {}
    let DownloadIcon = () => null
    let UploadIcon = () => null
    let TransferProgressIcon = () => null
    let GitHubIcon = () => null
    let ExternalLinkIcon = () => null

    /**
     * Dialog dismissal/focus behavior. Backdrop dismissal requires the press to
     * both start and end there: `click` alone fires when a text selection drag
     * ends on the backdrop. The element-owned flag resets on each pointerdown,
     * so a missed pointerup outside the window cannot leave it armed; only the
     * primary button arms it (right-click never fires `click`), while release
     * stays ungated because touch/pen may report `button === -1`.
     *
     * @param {() => void} close dismissal, carrying its own busy guard.
     */
    function useDialogA11y (options) {
      const bodyRef = React.useRef(null)
      const titleId = React.useId()
      // The element that opened the dialog is where focus must go back to.
      const openerRef = React.useRef(null)
      const closeRef = React.useRef(options.onClose)
      closeRef.current = options.onClose
      const busyRef = React.useRef(options.busy === true)
      busyRef.current = options.busy === true

      React.useEffect(() => {
        openerRef.current = document.activeElement
        const body = bodyRef.current
        // Move focus INTO the dialog: the first focusable control, or the body
        // itself so a screen reader announces the dialog rather than the page.
        const focusables = focusableWithin(body)
        if (focusables.length > 0) focusables[0].focus()
        else body?.focus?.()
        return () => {
          // Return focus on close, unless the opener is gone (a row that was
          // deleted while its dialog was open, or a re-render that replaced it).
          const opener = openerRef.current
          if (opener !== null && typeof opener.focus === 'function' && document.contains(opener)) opener.focus()
        }
      }, [])

      React.useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            // A dialog that is mid-request must not be dismissed by Esc: the
            // POST would continue with nothing on screen to explain it.
            if (busyRef.current) return
            event.stopPropagation()
            closeRef.current()
            return
          }
          if (event.key !== 'Tab') return
          // The trap: Tab from the last control wraps to the first, Shift+Tab
          // from the first wraps to the last.
          const focusables = focusableWithin(bodyRef.current)
          if (focusables.length === 0) return
          const first = focusables[0]
          const last = focusables[focusables.length - 1]
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault()
            last.focus()
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault()
            first.focus()
          }
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => document.removeEventListener('keydown', onKeyDown, true)
      }, [])

      return {
        bodyRef,
        props: {
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': options.label,
          'aria-labelledby': titleId,
        },
        titleId,
      }
    }

    /** Keyboard navigation and focus behavior for a menu popover. */
    function useMenuKeyboard (options) {
      const menuRef = React.useRef(null)
      const closeRef = React.useRef(options.onClose)
      closeRef.current = options.onClose

      /** The enabled menu items currently in the popover, in visual order. */
      const enabledItems = () => {
        const menu = menuRef.current
        if (menu === null || typeof menu.querySelectorAll !== 'function') return []
        return [...menu.querySelectorAll('[role="menuitem"]:not([disabled])')]
      }

      React.useEffect(() => {
        // Focus the first item on open, so the menu is usable without Tab.
        // Guarded on `open`: the popover is only rendered once its position is
        // known, so the mount-time effect would otherwise find nothing to focus.
        if (!options.open) return
        enabledItems()[0]?.focus?.()
      }, [options.open, options.items])

      React.useEffect(() => {
        const onKeyDown = (event) => {
          const items = enabledItems()
          if (items.length === 0) return
          const current = items.indexOf(document.activeElement)
          // Only claim a key when the menu actually owns focus, or when focus
          // has not reached an item yet; otherwise the panel's own handlers
          // (and any other popover) keep working.
          if (current < 0 && document.activeElement !== menuRef.current) return
          if (event.key === 'Tab') {
            // Tab is not part of the menu pattern; close rather than letting
            // focus escape into the page behind it.
            event.preventDefault()
            closeRef.current()
            return
          }
          const next = nextMenuIndex(event.key, current, items.length)
          if (next === null) return
          event.preventDefault()
          items[next].focus()
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => document.removeEventListener('keydown', onKeyDown, true)
      }, [])

      return menuRef
    }

    // =========================================================================
    // Dialogs, loaded on demand
    // =========================================================================
    // Chunks get this module's exports through `require(packageId)`, so their
    // dependencies are exported at the bottom of this file. Suspense fallbacks
    // keep a failed lazy chunk from taking down the whole panel.
    const dialogsModule = () => require.async('./client.dialogs.js')
    const lazyDialog = (name) => React.lazy(async () => {
      const loaded = await dialogsModule()
      return { default: loaded[name] }
    })

    /** Render a dialog, or nothing while its chunk is arriving (or after it failed). */
    function DialogSlot ({ component: Component, ...props }) {
      return jsx(React.Suspense, { fallback: null, children: jsx(Component, props) })
    }

    const HostEditor = lazyDialog('HostEditor')
    const DirectoryBrowser = lazyDialog('DirectoryBrowser')
    const HostPowerDialog = lazyDialog('HostPowerDialog')
    const ReportDialog = lazyDialog('ReportDialog')

    // Pure picker helpers are boot-loaded: render paths need real values before
    // any dialog chunk arrives, and chunks borrow rather than duplicate them.

    /**
     * Debounce directory changes in the picker draft; re-listing is an SFTP
     * round trip, while filtering the current directory happens locally.
     */
    function usePathDraftPreview ({ draft, currentDir, listing, loadDir }) {
      const [fragment, setFragment] = React.useState('')
      React.useEffect(() => {
        const target = draftDirectoryTarget(draft, currentDir)
        if (target === null) {
          setFragment('')
          return undefined
        }
        // Same directory: only filter locally. Even an exact existing name is
        // not entered until an explicit trailing slash, Enter, or double click;
        // auto-entering would jump away before the user sees the narrowed parent.
        if (!target.refresh) {
          setFragment(target.fragment)
          return undefined
        }
        // Another directory. Wait for the pause, then ask once; the answer sets
        // `currentDir`, which re-runs this effect with the new directory.
        const timer = setTimeout(() => {
          loadDir(target.dir, { preview: true })
        }, PATH_PREVIEW_DEBOUNCE_MS)
        return () => clearTimeout(timer)
      }, [draft, currentDir, listing, loadDir])
      return fragment
    }

    // =========================================================================
    // Main panel, loaded on demand
    // =========================================================================
    const panelModule = () => require.async('./client.panel.js')
    const LazyRemoteWorkspacePanel = React.lazy(async () => {
      const loaded = await panelModule()
      return { default: loaded.RemoteWorkspacePanel }
    })

    /** The `main` slot occupant: the panel, or nothing until its chunk arrives. */
    function PanelSlot (props) {
      return jsx(React.Suspense, { fallback: null, children: jsx(LazyRemoteWorkspacePanel, props) })
    }

    // =========================================================================
    // Add-workspace flow, loaded on demand (the picker occupants)
    // =========================================================================
    let lastTriggerRect = null

    function trackTriggerRects () {
      if (typeof document === 'undefined') return () => {}
      const onMouseDown = (event) => {
        const target = event.target
        if (!(target instanceof Element)) return
        const button = target.closest('button')
        if (button === null) return
        const rect = button.getBoundingClientRect()
        if (rect.width === 0 && rect.height === 0) return
        lastTriggerRect = { left: rect.left, right: rect.right, top: rect.top, at: Date.now() }
      }
      document.addEventListener('mousedown', onMouseDown, true)
      // Returned, because a document-level listener is not owned by any
      // ctx.effect: without this, every hot reload / re-apply stacked another
      // capture listener and every mousedown ran all of them.
      return () => document.removeEventListener('mousedown', onMouseDown, true)
    }
    /** Fixed position for the chooser popover, next to the flow trigger. */
    function flowMenuPosition (anchorEl, sheetWidth = FLOW_MENU_WIDTH) {
      const width = Number.isFinite(sheetWidth) ? sheetWidth : FLOW_MENU_WIDTH
      const viewportW = window.innerWidth
      const viewportH = window.innerHeight
      const trigger = lastTriggerRect !== null && Date.now() - lastTriggerRect.at < 3000 ? lastTriggerRect : null
      let base
      if (trigger !== null) {
        base = { left: trigger.right + 8, top: trigger.top }
      } else {
        const parentRect = anchorEl?.parentElement?.getBoundingClientRect?.()
        base = parentRect != null && parentRect.width > 0
          ? { left: parentRect.right + 8, top: parentRect.top + 56 }
          : { left: (viewportW - FLOW_MENU_WIDTH) / 2, top: 96 }
      }
      return {
        left: Math.min(Math.max(8, base.left), Math.max(8, viewportW - width - 8)),
        top: Math.min(Math.max(8, base.top), Math.max(8, viewportH - 180)),
      }
    }

    /**
     * Lazy add-workspace flow. The picker always renders its closed slot, so
     * `FlowSlot` must not instantiate the lazy component until `open` is true.
     */
    const addWorkspaceModule = () => require.async('./client.add-workspace.js')
    const LazyAddWorkspaceFlow = React.lazy(async () => {
      const loaded = await addWorkspaceModule()
      return { default: loaded.AddWorkspaceFlow }
    })

    function FlowSlot (props) {
      if (props.open !== true) return null
      return jsx(React.Suspense, { fallback: null, children: jsx(LazyAddWorkspaceFlow, props) })
    }
    // Marker lets client.kernel.js skip this registration when detecting
    // forwarders, so only the shipped occupant is counted.
    FlowSlot.sshwspFlowSlot = true

    // =========================================================================
    // Panel icon (sidebar row glyph)
    // =========================================================================
    function RemoteWorkspaceIcon ({ size, active }) {
      return React.createElement(ServerIcon, { size, 'data-dsh-panel-entry': 'ssh-workspace' })
    }

    // =========================================================================
    // Panel page wrapper
    // =========================================================================
    function RemoteWorkspacePage ({ translate, ctx }) {
      return jsx('div', { 'data-dsh-plugin': 'ssh-workspace', style: { height: '100%' }, children:
        jsx(PanelSlot, { t: translate, ctx }),
      })
    }

    // =========================================================================
    // Remote-workspace marks, loaded in apply
    // =========================================================================
    //
    // Boot-loaded: the MutationObserver must be installed before first paint,
    // or the undecorated workspace visibly flickers on the second frame.
    const marksModule = () => require.async('./client.marks.js')
    let installRemoteWorkspaceMarks = () => {}
    let refreshRemoteWorkspaceMarks = async () => {}
    let syncRemoteWorkspaceMarks = () => {}
    // Declared for the boot publication pass; an implicit global would break
    // under strict mode.
    let scheduleRemoteMarks = () => {}
    /** Which alias a session's workspace lives on (see the marks chunk). */
    let aliasOfSession = () => ''

    // =========================================================================
    // Composer file bridge (drag / right-click → @ reference)
    // =========================================================================
    function addPathsToTask (ctx, items, root, card = null, at = null) {
      const target = resolveComposerTarget(ctx)
      if (target === null) {
        notifyUser(toastError(translate('mention.noComposer'), 'no visible composer input', 'SSHWSP-E-MENTION-COMPOSER'))
        return false
      }
      // Relative only when the tree stands on the composer's own root; any
      // other spelling stays absolute, which the Host resolves as it stands.
      const rootKey = normalizeRoot(root)
      const base = rootKey !== '' && rootKey === normalizeRoot(readComposerRoot(ctx, target.sessionId)) ? root : null
      const seen = new Set()
      const wanted = []
      for (const item of Array.isArray(items) ? items : []) {
        if (item === null || typeof item !== 'object' || typeof item.path !== 'string' || item.path === '') continue
        if (seen.has(item.path)) continue
        seen.add(item.path)
        wanted.push({ path: item.path, isDir: item.isDir === true })
      }
      if (wanted.length === 0) return false
      // `at` positions only the first reference attempt; later chips use the
      // live caret after the previous chip. Zero is valid; null means unset.
      let pendingAt = at !== null && Number.isInteger(at) && at >= 0 ? at : null
      let added = 0
      const failures = []
      for (const item of wanted) {
        const mention = mentionToken(item.path, base, item.isDir)
        if (mention === null) {
          failures.push({ name: entryNameOf(item.path), reason: 'unrepresentable' })
          continue
        }
        const reference = referenceFor(item.path, mention, item.isDir)
        let baseSpan = null
        try {
          baseSpan = target.actions.captureInsertion()
        } catch {
          baseSpan = null
        }
        // Only the first attempt consumes `at`. The span must be built once and
        // reused by the text fallback: re-capturing after a rejected chip would
        // read the post-drag caret (the document end) and quietly undo the point.
        const span = pendingAt === null || baseSpan === null
          ? baseSpan
          : { draftRev: baseSpan.draftRev, start: pendingAt, end: pendingAt }
        const usedAt = pendingAt !== null
        let applied = false
        try {
          applied = target.actx.bail(target.actx, 'slash/input-insert-reference', { reference, span }) === true
        } catch {
          applied = false
        }
        if (!applied) {
          try {
            applied = target.actions.insertText(`${mention} `, span) !== false
          } catch {
            applied = false
          }
        }
        if (usedAt) pendingAt = null
        if (applied) added += 1
        else failures.push({ name: entryNameOf(item.path), reason: 'insert' })
      }
      if (added > 0) focusSoleComposer(card)
      if (failures.length === 0) return true
      const names = failures.slice(0, 3).map(item => item.name).join('、')
      if (added === 0) {
        const unrepresentable = failures.every(item => item.reason === 'unrepresentable')
        notifyUser(toastError(
          translate(unrepresentable ? 'mention.unrepresentable' : 'mention.insertFail'),
          names,
          unrepresentable ? 'SSHWSP-E-MENTION-PATH' : 'SSHWSP-E-MENTION-INSERT',
        ))
        return false
      }
      notifyUser(translate('mention.addedPartly', { added, failed: failures.length, names }), 'muted')
      return true
    }

   let domToastTimer = null
    /** The node the shared timer currently belongs to. */
    let domToastOwner = null
    /** Monotonic id for detail panels (`aria-controls` needs a real id). */
    let toastIdSeq = 0

    /** A translated toast label, or the key itself outside the app shell. */
    function toastLabel (key) {
      try {
        return typeof translate === 'function' ? translate(key) : key
      } catch {
        return key
      }
    }
    /** One action button inside the toast's action row. */
    function toastActionButton (action) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'sshwsp-toast-action'
      button.setAttribute('data-toast-action', action)
      button.textContent = toastLabel(`toast.${action}`)
      return button
    }

    /**
     * Build the fixed child structure once, so retries rewrite the same node
     * instead of replacing it with a second toast.
     */
    function toastParts (el) {
      if (el.__sshwspToastParts !== undefined) return el.__sshwspToastParts
      const line = document.createElement('span')
      line.className = 'sshwsp-toast-line'
      const actions = document.createElement('div')
      actions.className = 'sshwsp-toast-actions'
      const details = toastActionButton('details')
      const copy = toastActionButton('copy')
      const retry = toastActionButton('retry')
      details.setAttribute('aria-expanded', 'false')
      const panel = document.createElement('div')
      panel.className = 'sshwsp-toast-detail'
      panel.hidden = true
      panel.id = `sshwsp-toast-detail-${toastIdSeq += 1}`
      details.setAttribute('aria-controls', panel.id)
      const code = document.createElement('span')
      code.className = 'sshwsp-toast-detail-code'
      code.hidden = true
      const pre = document.createElement('pre')
      panel.appendChild(code)
      panel.appendChild(pre)
      const status = document.createElement('span')
      status.className = 'sshwsp-toast-status'
      status.setAttribute('aria-live', 'polite')
      actions.appendChild(details)
      actions.appendChild(copy)
      actions.appendChild(retry)
      el.appendChild(line)
      el.appendChild(actions)
      el.appendChild(panel)
      el.appendChild(status)
      const parts = { line, actions, details, copy, retry, panel, code, pre, status }
      el.__sshwspToastParts = parts
      return parts
    }

    /** The single paint path for first show, retry, and transfer outcome. */
    function renderToast (el, model) {
      const parts = toastParts(el)
      const failure = model.kind === 'err'
      el.className = `sshwsp-toast sshwsp-toast-${failure ? 'err' : model.kind === 'ok' ? 'ok' : 'muted'}`
      el.setAttribute('role', failure ? 'alert' : 'status')
      el.setAttribute('data-toast-kind', model.kind)
      el.tabIndex = 0
      parts.line.textContent = model.text
      parts.actions.hidden = !failure
      const hasDetail = model.code !== '' || model.detail !== ''
      parts.details.hidden = !failure || !hasDetail
      parts.copy.hidden = !failure
      // No safe replay, no button. A disabled Retry would still tell the user
      // the action is somehow retryable and merely unavailable right now.
      parts.retry.hidden = typeof model.retry !== 'function'
      parts.retry.disabled = false
      parts.details.setAttribute('aria-expanded', 'false')
      parts.panel.hidden = true
      parts.code.textContent = model.code === '' ? '' : `[${model.code}]`
      parts.code.hidden = model.code === ''
      parts.pre.textContent = model.detail === '' ? toastLabel('toast.noDetail') : model.detail
      parts.status.textContent = ''
      el.__sshwspToastModel = model
      el.__sshwspToastRetrying = false
      el.__sshwspToastDismissed = false
    }
    async function copyToast (el) {
      const parts = toastParts(el)
      const model = el.__sshwspToastModel
      let clipboard = null
      try {
        if (typeof navigator !== 'undefined' && navigator !== null) clipboard = navigator.clipboard
      } catch {
        clipboard = null
      }
      try {
        if (clipboard === undefined || clipboard === null || typeof clipboard.writeText !== 'function') {
          throw new Error('clipboard unavailable')
        }
        await clipboard.writeText(toastCopyText(model))
        parts.status.textContent = toastLabel('toast.copied')
      } catch {
        // Reveal the panel BEFORE selecting: a Selection inside a hidden
        // subtree is created but never painted, so the user would see a
        // "selected, press Ctrl+C" message with nothing visibly selected.
        parts.details.setAttribute('aria-expanded', 'true')
        parts.panel.hidden = false
        const selected = selectToastDetail(parts.panel)
        parts.status.textContent = selected
          ? toastLabel('toast.copyFallback')
          : toastLabel('toast.copyFallbackUnselected')
      }
    }

    /** Toggle the raw diagnostic panel. The clock is deliberately untouched. */
    function toggleToastDetails (el) {
      const parts = toastParts(el)
      const opening = parts.panel.hidden === true
      parts.panel.hidden = !opening
      parts.details.setAttribute('aria-expanded', opening ? 'true' : 'false')
    }

    /**
     * Replay a retryable failure in place. The dismissal clock is not restarted,
     * so retrying does not grant a second full viewing window.
     */
    async function retryToast (el) {
      if (el.__sshwspToastRetrying === true) return
      const model = el.__sshwspToastModel
      if (model === undefined || typeof model.retry !== 'function') return
      const parts = toastParts(el)
      el.__sshwspToastRetrying = true
      parts.retry.disabled = true
      parts.status.textContent = toastLabel('toast.retrying')
      try {
        const next = await model.retry()
        if (el.__sshwspToastDismissed === true) return
        if (next === null || next === undefined) {
          parts.status.textContent = ''
          return
        }
        renderToast(el, toastModel(next))
      } catch (err) {
        if (el.__sshwspToastDismissed === true) return
        renderToast(el, toastModel(toastError(toastLabel('toast.retryFail'), err, model.code, model.retry)))
      } finally {
        el.__sshwspToastRetrying = false
        if (el.__sshwspToastDismissed !== true) {
          const current = toastParts(el)
          current.retry.disabled = false
        }
      }
    }

    /** Remove the toast, restoring focus only if the user had entered it. */
    function dismissToast (el, returnFocus) {
      if (el.__sshwspToastDismissed === true) return
      el.__sshwspToastDismissed = true
      if (domToastOwner === el) {
        if (domToastTimer !== null) clearTimeout(domToastTimer)
        domToastTimer = null
        domToastOwner = null
      }
      if (typeof document !== 'undefined') {
        const active = document.activeElement
        const inside = active === el || (typeof el.contains === 'function' && el.contains(active))
        if (inside) {
          if (returnFocus !== null && returnFocus !== undefined &&
              typeof returnFocus.focus === 'function' && returnFocus.isConnected !== false) {
            returnFocus.focus()
          } else if (typeof el.blur === 'function') {
            el.blur()
          }
        }
      }
      el.remove()
    }

    /**
     * Make a toast dismissible and self-expiring. Hover pauses the timer, and a
     * failure must not steal focus from the user's current input.
     *
     * @param {HTMLElement} el - the notice node, already in the document.
     */
    function armToast (el, returnFocus = null) {
      const parts = toastParts(el)
      el.__sshwspToastReturnFocus = returnFocus
      const dismiss = () => dismissToast(el, returnFocus)
      const schedule = () => {
        if (domToastTimer !== null) clearTimeout(domToastTimer)
        domToastOwner = el
        domToastTimer = setTimeout(dismiss, TOAST_DISMISS_MS)
      }

      el.addEventListener('click', (event) => {
        const action = toastActionOf(event.target)
        if (action !== null) {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          if (typeof event.stopPropagation === 'function') event.stopPropagation()
          const name = action.getAttribute('data-toast-action')
          if (name === 'details') toggleToastDetails(el)
          else if (name === 'copy') copyToast(el)
          else if (name === 'retry') retryToast(el)
          return
        }
        if (event.target === el || event.target === parts.line) dismiss()
      })
      el.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          dismiss()
          return
        }
        // Enter belongs to the root only: a button inside handles its own
        // Enter by producing a click, which the branch above routes by action.
        if (event.key === 'Enter' && event.target === el) {
          event.preventDefault()
          dismiss()
        }
      })
      el.addEventListener('mouseenter', () => {
        if (domToastOwner === el && domToastTimer !== null) {
          clearTimeout(domToastTimer)
          domToastTimer = null
        }
      })
      el.addEventListener('mouseleave', () => {
        if (el.__sshwspToastDismissed === true) return
        schedule()
      })
      schedule()
    }

    /**
     * Show a toast for any gesture, including the React panel.
     *
     * @param {'ok'|'err'|'muted'} [kind] - success, failure, or neither.
     */
    function notifyUser (input, kind) {
      if (typeof document === 'undefined' || input == null) return
      const model = toastModel(input, kind)
      if (model.text === '' && model.detail === '') return
      const active = focusedElement()
      let returnFocus = active
      for (const stale of document.querySelectorAll('.sshwsp-toast[data-sshwsp-toast]')) {
        const inside = active !== null &&
          (active === stale || (typeof stale.contains === 'function' && stale.contains(active)))
        if (inside) {
          const oldReturn = stale.__sshwspToastReturnFocus
          if (oldReturn !== null && oldReturn !== undefined &&
              typeof oldReturn.focus === 'function' && oldReturn.isConnected !== false) {
            returnFocus = oldReturn
            oldReturn.focus()
          } else {
            returnFocus = null
          }
        }
        stale.remove()
      }
      const el = document.createElement('div')
      el.setAttribute('data-sshwsp-toast', '1')
      el.className = 'sshwsp-toast'
      renderToast(el, model)
      document.body.appendChild(el)
      armToast(el, returnFocus)
    }

    /**
     * A transfer notice and its outcome share one element, edited in place:
     * separate toasts would flicker and reset each other's dismissal timer.
     *
     * @returns {{text: (line: string) => void, done: (line: string|object, kind?: 'ok'|'err') => void, failed: (line: string) => void}}
     *   the live handle.
     */
    function transferNotice (text) {
      const inert = { text: () => {}, done: () => {}, failed: () => {} }
      if (typeof document === 'undefined' || text == null) return inert
      for (const stale of document.querySelectorAll('.sshwsp-toast[data-sshwsp-toast]')) stale.remove()
      const el = document.createElement('div')
      el.setAttribute('data-sshwsp-toast', '1')
      el.className = 'sshwsp-toast'
      renderToast(el, toastModel({ kind: 'muted', text }))
      document.body.appendChild(el)
      let closed = false
      const turnInto = (input, kind) => {
        if (closed) return
        closed = true
        const fallback = typeof input === 'string' ? 'ok' : undefined
        if (el.isConnected === false) {
          // Another notice replaced this element while the transfer ran. The
          // RESULT still has to be visible; re-rendering a detached node would
          // silently drop it.
          notifyUser(input, kind ?? fallback)
          return
        }
        const model = toastModel(input, kind ?? fallback)
        renderToast(el, model)
        armToast(el, model.kind === 'err' ? focusedElement() : null)
      }
      return {
        text: (line) => { if (!closed && line != null) el.__sshwspToastParts.line.textContent = String(line) },
        done: (input, kind) => turnInto(input, kind),
        failed: (input) => turnInto(input, 'err'),
      }
    }

    // =========================================================================
    // Transfer queue (batch uploads, progress overlay, cancellation)
    // =========================================================================
    //
    // One store and scheduler own all browser transfers: at most 1 per host
    // (shared SFTP channel and pooled connection) and 2 total. `queueReduce` is
    // pure so tests can drive it; the driver owns effects and must not duplicate
    // the drain rules from `queueDrain`.
    //
    // Show a percentage only when total bytes are known; directory archives
    // report bytes only. A running cancel sets a flag checked between chunks,
    // then sends the upload route's `abort` to remove the staged part. Do not
    // AbortController the POST: it may already have landed, and cleanup needs
    // the live connection.

    // ---- selection state machine, loaded in apply
    //
    // Pure reducer in `client.selection.js` (borrows nothing); tree wiring
    // stays here because it observes gesture timing.
    const selectionModule = () => require.async('./client.selection.js')
    let SELECTION_EMPTY = Object.freeze({ ids: Object.freeze([]), anchor: null, cursor: null, navigate: null })
    let selectionRange = (rows, from, to) => []
    let selectReduce = (state) => state

    // ---- queue state machine, loaded in apply
    //
    // Pure reducer, awaited in `apply` before any slot registers because the
    // popover and Files-panel action bar call these rules on transfer start.
    const queueModule = () => require.async('./client.queue.js')
    let TRANSFER_QUEUE_LIMIT_TOTAL = 2
    let TRANSFER_QUEUE_LIMIT_PER_HOST = 1
    let TRANSFER_QUEUE_UPLOAD_LIMIT = 1024 * 1024 * 1024
    let queueReduce = () => ({ items: [] })
    let queueDrain = () => []
    let queueItemPercent = () => null
    let orderedTransferQueueItems = (items) => items
    let transferQueueActiveCount = () => 0
    let transferQueueIsTerminal = () => false
    let transferQueueNextSpeed = (item) => item
    let transferQueueProgress = (items) => ({ direction: null, percent: null, live: false, done: 0, total: 0 })
    let truncateTransferName = (name) => name
    let splitOversizeFiles = (files) => ({ accepted: files, rejected: [] })

    // ---- queue runtime (clock, workers, notices, subscriptions)

    /** The one store. Replaced wholesale, so a snapshot reference is stable. */
    let transferQueueState = { items: [] }
    let transferQueueSeq = 0
    /** The live toast for the current batch, if one is on screen. */
    let transferQueueNotice = null
    /** Upload success re-lists DSH's panel, at most this often. */
    let transferQueueRefreshTimer = null

    /** Current store, for `useSyncExternalStore`. */
    function transferQueueSnapshot () {
      return transferQueueState
    }

    /** The React seat: one snapshot, one subscription, no local counters. */
    function useTransferQueue () {
      return React.useSyncExternalStore(subscribeTransferQueue, transferQueueSnapshot, transferQueueSnapshot)
    }

    function transferQueueEmit (next) {
      if (next === transferQueueState) return
      transferQueueState = next
      for (const listener of transferQueueListeners) {
        try { listener() } catch { /* a subscriber must not break the queue */ }
      }
      syncTransferQueueNotice()
    }

    function transferQueueDispatch (action) {
      transferQueueEmit(queueReduce(transferQueueState, action))
      pumpTransferQueue()
    }

    function nextTransferId () {
      transferQueueSeq += 1
      return `transfer-${transferQueueSeq}`
    }

    /** The opening sentence for one item. */
    function transferQueueOpeningText (item) {
      if (item.direction === 'upload') return translate('transfer.uploadingName', { name: item.name })
      if (item.isDir === true) return translate('transfer.dirDownloading', { name: item.name })
      return translate('transfer.downloading', { name: item.name })
    }

    /** The failure sentence for one item: the direction names the verb. */
    function transferQueueFailureText (item) {
      const prefix = item.direction === 'upload' ? translate('transfer.uploadFail') : translate('transfer.downloadFail')
      return item.error === null || item.error === undefined || item.error === ''
        ? prefix
        : `${prefix}: ${item.error}`
    }

    /**
     * One closing sentence for a batch; per-file toasts would reset each
     * other's dismissal clock and hide the most important result first.
     */
    function transferQueueSummary (tracked) {
      const done = tracked.filter(item => item.status === 'done')
      const failed = tracked.filter(item => item.status === 'failed')
      const cancelled = tracked.filter(item => item.status === 'cancelled')
      if (tracked.length === 1) {
        const item = tracked[0]
        if (item.status === 'done') {
          return { line: typeof item.note === 'string' && item.note !== '' ? item.note : transferQueueOpeningText(item), kind: 'ok' }
        }
        if (item.status === 'failed') {
          return {
            line: transferQueueFailureText(item),
            kind: 'err',
            code: item.direction === 'upload' ? 'SSHWSP-E-TRANSFER-UPLOAD' : 'SSHWSP-E-TRANSFER-DOWNLOAD',
            detail: item.error,
          }
        }
        return { line: translate('queue.summaryCancelledOnly', { count: 1 }), kind: 'ok' }
      }
      const bytes = tracked.reduce((sum, item) => sum + (Number.isFinite(item.bytesDone) ? item.bytesDone : 0), 0)
      if (failed.length > 0) {
        return {
          line: cancelled.length > 0
            ? translate('queue.summaryPartialCancel', { done: done.length, failed: failed.length, cancelled: cancelled.length })
            : translate('queue.summaryPartial', { done: done.length, failed: failed.length }),
          kind: 'err',
          code: 'SSHWSP-E-TRANSFER-BATCH',
          detail: failed.map(item => ({ name: item.name, error: item.error })),
        }
      }
      if (cancelled.length > 0) {
        return { line: translate('queue.summaryCancelled', { done: done.length, cancelled: cancelled.length }), kind: 'ok' }
      }
      // Any anchor-path item means the page handed bytes over but cannot see
      // whether they were saved. A batch that included one cannot claim the
      // rest were "transferred" either.
      if (done.some(item => item.started === true)) {
        return { line: translate('queue.summaryStarted', { count: done.length }), kind: 'ok' }
      }
      return { line: translate('queue.summaryDone', { count: done.length, size: formatBytes(bytes) }), kind: 'ok' }
    }

    /** Start (or extend) the one toast for the current batch. */
    function openTransferQueueNotice (items, opening, note) {
      const first = items[0]
      const tail = typeof note === 'string' ? note : ''
      if (transferQueueNotice !== null) {
        for (const item of items) transferQueueNotice.ids.add(item.id)
        // A second enqueue while the batch is still running adds its own note
        // instead of replacing the earlier one: both refer to the same gesture
        // and the result sentence is the only place either of them is read.
        if (tail !== '') {
          transferQueueNotice.note = transferQueueNotice.note === ''
            ? tail
            : `${transferQueueNotice.note} · ${tail}`
        }
        return
      }
      // `opening` is the caller's own sentence when the count has a subject:
      // "已加入队列 3 项" says which verb accepted them, where the generic queue
      // line would leave the reader to work that out from the rows below.
      const line = typeof opening === 'string' && opening !== ''
        ? opening
        : items.length === 1
          ? transferQueueOpeningText(first)
          : translate('transfer.batchQueued', { count: items.length })
      transferQueueNotice = { handle: transferNotice(line), ids: new Set(items.map(item => item.id)), line, note: tail }
    }

    /** Rewrite the batch toast while it is running; turn it into the result. */
    function syncTransferQueueNotice () {
      const notice = transferQueueNotice
      if (notice === null) return
      const tracked = transferQueueState.items.filter(item => notice.ids.has(item.id))
      const active = tracked.filter(item => !transferQueueIsTerminal(item.status))
      if (active.length > 0) {
        const line = tracked.length === 1 ? transferQueueOpeningText(tracked[0]) : translate('transfer.batchQueued', { count: active.length })
        if (line !== notice.line) {
          notice.line = line
          notice.handle.text(line)
        }
        return
      }
      transferQueueNotice = null
      const summary = transferQueueSummary(tracked)
      // The refusal that rode in on the same gesture is part of the result, not
      // a toast of its own: the batch sentence is what stays on screen.
      notice.handle.done({
        kind: summary.kind,
        text: notice.note === '' ? summary.line : `${summary.line} · ${notice.note}`,
        code: summary.code,
        detail: summary.detail,
      }, summary.kind)
    }

    /**
     * Queue items and start whatever fits.
     *
     * The notice opens BEFORE the dispatch so the first state change already
     * has a node to rewrite; the driver then flips it to the result when the
     * last tracked item settles.
     *
     * @param {string} [opening] - the caller's own opening sentence.
     */
    function enqueueTransferItems (items, opening, note) {
      if (!Array.isArray(items) || items.length === 0) return []
      const prepared = items.map(item => ({ ...item, id: nextTransferId() }))
      openTransferQueueNotice(prepared, opening, note)
      transferQueueDispatch({ type: 'enqueue', items: prepared, at: Date.now() })
      return prepared.map(item => item.id)
    }

    /**
     * Start running items lacking a worker. Workers are keyed by id so cancel
     * can reach one item, and removed on settle so a dispatch cannot start twice.
     */
    function pumpTransferQueue () {
      for (const item of transferQueueState.items) {
        if (item.status !== 'running' || transferQueueWorkers.has(item.id)) continue
        if (typeof item.run !== 'function') continue
        // A cancellation recorded before this worker got its first turn is
        // still a cancellation: start it already flagged, so the first chunk
        // check stops an upload the user retired while it was queued.
        const worker = { cancelRequested: item.cancelRequested === true, pauseRequested: false }
        transferQueueWorkers.set(item.id, worker)
        const ctx = {
          isCancelled: () => worker.cancelRequested,
          isPaused: () => worker.pauseRequested,
          resume: item.resumed === true,
          // A retry is not the first attempt: the transport probes the staged
          // prefix and asks the host to verify the source hash at the end.
          attempts: Number.isInteger(item.attempts) && item.attempts > 0 ? item.attempts : 0,
          progress: makeTransferProgressReporter(item.id),
          setTotal: (bytesTotal) => transferQueueDispatch({ type: 'total', id: item.id, bytesTotal, at: Date.now() }),
        }
        Promise.resolve()
          .then(() => item.run(ctx))
          .then((result) => {
            transferQueueWorkers.delete(item.id)
            transferQueueDispatch({ type: 'settle', id: item.id, status: 'done', bytes: result?.bytes, note: result?.note, started: result?.started === true, at: Date.now() })
          })
          .catch((err) => {
            transferQueueWorkers.delete(item.id)
            if (err?.cancelled === true) {
              transferQueueDispatch({ type: 'cancelled', id: item.id, at: Date.now() })
              return
            }
            if (err?.paused === true) {
              // The worker stopped between chunks and left the staged part in
              // place. A cancel that arrived while it was pausing wins: the
              // chunk sender already sent the abort in that case.
              if (worker.cancelRequested) {
                transferQueueDispatch({ type: 'cancelled', id: item.id, at: Date.now() })
                return
              }
              transferQueueDispatch({ type: 'pauseAck', id: item.id, at: Date.now() })
              return
            }
            const message = err instanceof Error ? err.message : String(err)
            transferQueueDispatch({ type: 'settle', id: item.id, status: 'failed', error: message, at: Date.now() })
          })
      }
    }

    /**
     * Throttle progress reports to 1% of a known total (64 KiB floor) or 200 ms;
     * chunk-by-chunk dispatches would rerender the overlay needlessly.
     */
    function makeTransferProgressReporter (id) {
      let lastBytes = 0
      let lastAt = 0
      return (bytesDone) => {
        if (!Number.isFinite(bytesDone)) return
        const now = Date.now()
        const item = transferQueueState.items.find(entry => entry.id === id)
        if (item === undefined) return
        const total = typeof item.bytesTotal === 'number' && Number.isFinite(item.bytesTotal) ? item.bytesTotal : null
        const step = total === null || total <= 0 ? 256 * 1024 : Math.max(total / 100, 64 * 1024)
        if (bytesDone - lastBytes < step && now - lastAt < 200) return
        lastBytes = bytesDone
        lastAt = now
        transferQueueDispatch({ type: 'progress', id, bytesDone, at: now })
      }
    }

    /**
     * Cancel immediately when queued, or flag a running worker so it aborts the
     * upload and removes its staged `.dsh-up-*` part before settling.
     */
    function cancelTransferQueueItem (id) {
      const item = transferQueueState.items.find(entry => entry.id === id)
      if (item === undefined || transferQueueIsTerminal(item.status)) return
      if (item.status === 'running' || item.status === 'pausing') {
        const worker = transferQueueWorkers.get(id)
        if (worker !== undefined) worker.cancelRequested = true
      }
      // A paused upload has no live worker to send the abort, and its staged
      // part is still on the host. Remove it here so cancelling a paused row
      // does not leave a .dsh-up-* file behind.
      if (item.status === 'paused' && item.direction === 'upload' && typeof item.uploadId === 'string') {
        void postUploadChunk({
          alias: item.alias,
          path: typeof item.dir === 'string' ? item.dir : '',
          name: item.name,
          uploadId: item.uploadId,
          offset: 0,
          data: '',
          final: false,
          abort: true,
        }).catch(() => { /* best effort, like a cancelled worker */ })
      }
      transferQueueDispatch({ type: 'cancel', id, at: Date.now() })
    }

    /**
     * Ask a running item to stop at the next chunk boundary.
     *
     * Queued items pause immediately; a running one releases its slot only
     * after its worker acknowledges, so we do not claim it stopped mid-write.
     */
    function pauseTransferQueueItem (id) {
      const item = transferQueueState.items.find(entry => entry.id === id)
      if (item === undefined || transferQueueIsTerminal(item.status) || item.status === 'paused' || item.status === 'pausing') return
      if (item.status === 'running') {
        const worker = transferQueueWorkers.get(id)
        if (worker !== undefined) worker.pauseRequested = true
      }
      transferQueueDispatch({ type: 'pause', id, at: Date.now() })
    }

    /** Put a paused item back in the queue, in its original arrival order. */
    function resumeTransferQueueItem (id) {
      transferQueueDispatch({ type: 'resume', id, at: Date.now() })
    }

    /** Queue a failed item again; the retry re-runs the conflict decision. */
    function retryTransferQueueItem (id) {
      transferQueueDispatch({ type: 'retry', id, at: Date.now() })
    }

    /** Drop every settled item; running ones stay. */
    function clearFinishedTransfers () {
      transferQueueDispatch({ type: 'clear', at: Date.now() })
    }

    // ---- uploads

    /**
     * Queue local files into one remote directory. Returns the split so callers
     * can render oversize refusals inline or via notifyUser without duplicating
     * the split rules.
     */
    function enqueueUploads (alias, dir, files, note, onConflict, renameTo) {
      const split = splitOversizeFiles(files)
      if (split.accepted.length === 0) return split
      enqueueTransferItems(split.accepted.map(file => {
        // One id for the whole item, not one per attempt: the staged part is
        // named after it, so a pause and a retry can find the bytes already
        // sent. The identity is the source's own signature (size + mtime); the
        // host refuses a prefix written for a different file.
        const uploadId = randomHexId(32)
        const identity = `${Number(file.size) || 0}:${Math.trunc(Number(file.lastModified) || 0)}`
        // A rename the user typed in the conflict dialog is the destination
        // name for every chunk of this item. Files without an entry keep their
        // own name and let the engine's conflict rule pick one.
        const chosen = renameTo instanceof Map ? renameTo.get(file.name) : undefined
        const targetName = typeof chosen === 'string' && chosen !== '' ? chosen : undefined
        const destName = targetName ?? file.name
        return {
          direction: 'upload',
          alias,
          remotePath: dir === '/' ? `/${destName}` : `${dir}/${destName}`,
          name: file.name,
          dir,
          uploadId,
          identity,
          bytesTotal: typeof file.size === 'number' ? file.size : null,
          isDir: false,
          file,
          run: (ctx) => runUploadJob({ alias, dir, file, ctx, uploadId, identity, onConflict, targetName }),
        }
      }), undefined, note)
      return split
    }

    /** One upload, over the chunked transport that can report and stop. */
    async function runUploadJob ({ alias, dir, file, ctx, uploadId, identity, onConflict, targetName }) {
      const startedAt = Date.now()
      try {
        const { parsed, restarted } = await postFileInChunks(alias, dir, file, {
          uploadId,
          identity,
          ...(typeof targetName === 'string' && targetName !== '' ? { targetName } : {}),
          // The conflict dialog's answer, when one was given: the server
          // re-decides at publication, so a destination that changed while
          // the chunks were in flight still follows the policy the user
          // picked, not a snapshot taken before the first byte.
          onConflict,
          attempt: ctx.attempts,
          resume: ctx.resume === true,
          onProgress: (bytes) => ctx.progress(bytes),
          isCancelled: () => ctx.isCancelled(),
          isPaused: () => ctx.isPaused(),
        })
        // The SERVER's byte count, not the local file's: it is what actually
        // landed, so a short write cannot be reported as a full upload.
        const landed = typeof parsed?.bytes === 'number' && Number.isFinite(parsed.bytes) ? parsed.bytes : file.size
        nudgeFilesPanel()
        const verdict = transferVerificationNote(parsed)
        const base = translate('transfer.doneUpload', { name: file.name, size: formatBytes(landed) })
        // A rename the server picked (policy "rename") must be visible in the
        // row: "uploaded a.txt" about a copy that landed as a.1.txt is exactly
        // the surprise this policy exists to remove.
        const expected = dir === '/' ? `/${file.name}` : `${dir}/${file.name}`
        const renamedTo = typeof parsed?.remotePath === 'string' && parsed.remotePath !== '' && parsed.remotePath !== expected
          ? parsed.remotePath.split('/').pop()
          : null
        // A retry that found a changed source restarted from zero; say so,
        // because the byte count alone would look like a normal upload.
        const restartNote = typeof restarted === 'string' && restarted !== ''
          ? translate('queue.restarted', { reason: restarted })
          : null
        const parts = [
          base,
          renamedTo === null ? null : translate('transfer.renamedNote', { name: renamedTo }),
          restartNote,
          verdict,
        ].filter(part => part !== null)
        return {
          bytes: landed,
          note: parts.join(' · '),
        }
      } catch (err) {
        if (err?.cancelled === true) {
          // The page-side streaming helpers only know "stop"; the queue knows
          // whether that stop was a pause or a cancel.
          if (ctx.isPaused() && !ctx.isCancelled()) throw transferPausedError()
          throw err
        }
        // A pause is a state change, not a failed transfer: wrapping it would
        // turn the acknowledgement into a failure row the resume button
        // cannot reach.
        if (err?.paused === true) throw err
        // A death on the wire is described by WHEN it died, not by the
        // browser's four words; a refusal the server answered is already a
        // sentence and passes through unchanged.
        throw new Error(describeNetworkError(err, startedAt))
      }
    }

    /** Ask DSH's file panel to re-read, coalescing a batch into one reload. */
    function nudgeFilesPanel () {
      if (transferQueueRefreshTimer !== null) return
      transferQueueRefreshTimer = setTimeout(() => {
        transferQueueRefreshTimer = null
        refreshFilesPanel()
      }, 500)
    }

    // ---- downloads

    /**
     * Queue one download whose destination was chosen during the click's
     * transient activation, before the first network await spends it.
     *
     * @param {object} job - alias / remotePath / suggestedName / isDir and target.
     */
    function enqueueDownloadJob (job) {
      return enqueueDownloadJobs([job])[0]
    }

    /**
     * Queue a whole batch in one enqueue so every selected row appears queued
     * at once instead of one frame per predecessor settling.
     */
    function enqueueDownloadJobs (jobs, opening) {
      if (!Array.isArray(jobs) || jobs.length === 0) return []
      return enqueueTransferItems(jobs.map(job => ({
        direction: 'download',
        alias: job.alias,
        remotePath: job.remotePath,
        name: job.suggestedName,
        bytesTotal: null,
        isDir: job.isDir === true,
        sessionId: job.sessionId,
        run: (ctx) => runDownloadJob({ ...job, ctx }),
      })), opening)
    }

    /**
     * Queue several downloads that all land in ONE chosen folder. The
     * destination is asked for once at the gesture and every item inherits it.
     */
    function enqueueDownloadsInto (items, folder, opening, onConflict) {
      if (!Array.isArray(items) || items.length === 0) return []
      return enqueueDownloadJobs(items.map(item => ({
        alias: item.alias,
        remotePath: item.remotePath,
        suggestedName: item.suggestedName,
        isDir: item.isDir === true,
        sessionId: item.sessionId,
        // Exactly one of the three travels: the handle path writes through the
        // page, the path path writes on the host, and "unsupported" leaves the
        // per-item save dialog as the only honest fallback.
        folder: folder?.kind === 'handle' ? folder.handle : null,
        localDir: folder?.kind === 'path' ? folder.path : null,
        target: folder?.kind === 'handle' || folder?.kind === 'path' ? null : { kind: 'unsupported' },
        // The conflict gate's answer, when one was given; the route applies
        // it again at publication, so a name that appeared while an earlier
        // item was copying is still handled by the policy the user picked.
        onConflict: typeof onConflict === 'string' && onConflict !== '' ? onConflict : null,
      })), opening)
    }

    /**
     * One download: file or directory archive, into a handle or the browser's
     * own flow. Only a file response has a `content-length` total; directory
     * archives report bytes only.
     */
    async function runDownloadJob ({ alias, remotePath, suggestedName, isDir, sessionId, target = null, folder = null, localDir = null, onConflict = null, ctx }) {
      const startedAt = Date.now()
      try {
        // A plain local directory has the HOST write the bytes and serves the
        // whole batch; it is the only destination working without the File
        // System Access API.
        if (typeof localDir === 'string' && localDir !== '') {
          const localPath = joinLocalPath(localDir, suggestedName)
          const payload = {
            alias,
            direction: 'download',
            localPath,
            remotePath,
            ...(typeof sessionId === 'string' && sessionId !== '' ? { sessionId } : {}),
            // A directory row means "copy the whole folder here", which the
            // route now supports in both directions.
            ...(isDir ? { recursive: true } : {}),
            // The conflict gate's answer: applied by the route at publication
            // (rename picks the free name there; skip leaves the destination
            // alone and reports it). Absent means no gate ran — the copy
            // keeps the behaviour it had before the policy existed.
            ...(typeof onConflict === 'string' && onConflict !== '' ? { onConflict } : {}),
            // A pause keeps the partial file and its sidecar; resuming asks
            // the host to continue from the recorded prefix and to verify
            // only when this is a retry.
            ...(isDir ? {} : { resume: true, verify: ctx.attempts > 0, onConflict: typeof onConflict === 'string' && onConflict !== '' ? onConflict : 'overwrite' }),
          }
          // The route answers only when the LAST byte lands, so progress is
          // indeterminate (bytes only). Cancellation must be polled because
          // the promise settles only after the whole tree is copied; aborting
          // is also what tells the HOST to stop via `abortOnClientGone`.
          const controller = typeof AbortController === 'function' ? new AbortController() : null
          const stop = () => { try { controller?.abort() } catch { /* already gone */ } }
          let pausedByUser = false
          const poll = typeof setInterval === 'function'
            ? setInterval(() => {
                if (ctx.isCancelled()) stop()
                else if (ctx.isPaused()) { pausedByUser = true; stop() }
              }, 150)
            : null
          let parsed
          try {
            parsed = await fetchJson(API.transfer, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload),
              ...(controller === null ? {} : { signal: controller.signal }),
            })
          } catch (err) {
            if (controller !== null && controller.signal.aborted) {
              throw pausedByUser ? transferPausedError() : transferCancelledError()
            }
            throw err
          } finally {
            if (poll !== null) clearInterval(poll)
          }
          if (ctx.isCancelled()) throw transferCancelledError()
          if (ctx.isPaused()) throw transferPausedError()
          const bytes = typeof parsed?.bytes === 'number' && Number.isFinite(parsed.bytes) ? parsed.bytes : 0
          ctx.progress(bytes)
          nudgeFilesPanel()
          const verdict = transferVerificationNote(parsed)
          const base = translate('transfer.doneDownload', { name: suggestedName, size: formatBytes(bytes) })
          // A rename the server picked (policy "rename") must be visible in
          // the row: "downloaded a.txt" about a file that landed as a.1.txt is
          // the silent surprise this policy exists to remove.
          const renamedTo = typeof parsed?.path === 'string' && parsed.path !== ''
            ? String(parsed.path).split(/[\\/]/u).pop()
            : null
          return {
            bytes,
            note: [base, renamedTo === null ? null : translate('transfer.renamedNote', { name: renamedTo }), verdict]
              .filter(part => part !== null)
              .join(' · '),
          }
        }
        // The raw download route has no JSON body to carry the queue state, so
        // its request is cancelled through this controller. Without it a slow
        // or stalled body ignored the stop button until the next chunk arrived.
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        const stop = () => { try { controller?.abort() } catch { /* already gone */ } }
        const poll = typeof setInterval === 'function'
          ? setInterval(() => {
              if (ctx.isCancelled() || ctx.isPaused()) stop()
            }, 150)
          : null
        try {
          const route = isDir ? API.downloadTree : API.download
          const query = `?alias=${encodeURIComponent(alias)}&path=${encodeURIComponent(remotePath)}`
          const response = await fetch(`${route}${query}`, controller === null ? undefined : { signal: controller.signal })
          if (!response.ok) throw new Error(await responseErrorText(response))
          const declared = Number(response.headers.get('content-length'))
          if (Number.isFinite(declared) && declared > 0) ctx.setTotal(declared)
          if (folder !== null && folder !== undefined) {
            const handle = await folder.getFileHandle(suggestedName, { create: true })
            const bytes = await streamIntoHandle(handle, response, (count) => ctx.progress(count), () => ctx.isCancelled() || ctx.isPaused(), controller?.signal)
            return { bytes, note: translate('transfer.doneDownload', { name: suggestedName, size: formatBytes(bytes) }) }
          }
          if (target !== null && target !== undefined && target.kind === 'handle') {
            const bytes = await streamIntoHandle(target.handle, response, (count) => ctx.progress(count), () => ctx.isCancelled() || ctx.isPaused(), controller?.signal)
            return { bytes, note: translate('transfer.doneDownload', { name: suggestedName, size: formatBytes(bytes) }) }
          }
          const blob = await readResponseBlob(response, (count) => ctx.progress(count), () => ctx.isCancelled() || ctx.isPaused(), controller?.signal)
          saveViaAnchor(blob, suggestedName)
          // The browser owns the save from here on, so the claim stops at "started".
          return {
            bytes: blob.size,
            started: true,
            note: translate('transfer.downloadStarted', { name: suggestedName, size: formatBytes(blob.size) }),
          }
        } catch (err) {
          if (controller !== null && controller.signal.aborted) {
            if (ctx.isPaused() && !ctx.isCancelled()) throw transferPausedError()
            throw transferCancelledError()
          }
          throw err
        } finally {
          if (poll !== null) clearInterval(poll)
        }
      } catch (err) {
        if (err?.cancelled === true) {
          // The page-side streaming helpers only know "stop"; the queue knows
          // whether that stop was a pause or a cancel.
          if (ctx.isPaused() && !ctx.isCancelled()) throw transferPausedError()
          throw err
        }
        // A pause is a state change, not a failed transfer: wrapping it would
        // turn the acknowledgement into a failure row the resume button
        // cannot reach.
        if (err?.paused === true) throw err
        throw new Error(describeNetworkError(err, startedAt))
      }
    }
    function transferVerificationNote (parsed) {
      // The bundle has no ESM, so this mirrors classifyTransferVerification in
      // lib/core/transfer-verification.js; tests/transfer-copy-smoke pins the
      // two readings to the same categories. A skip moved nothing, so it is
      // never reported as verified.
      if (parsed?.skipped === true) {
        const note = typeof parsed.note === 'string' && parsed.note !== ''
          ? parsed.note
          : translate('queue.skippedExists')
        return translate('queue.skipped', { note })
      }
      if (parsed?.verified === true) return translate('queue.verified')
      if (parsed?.verified !== false) return null
      const reason = typeof parsed.verification === 'string' && parsed.verification !== '' ? parsed.verification : null
      return reason === null ? translate('queue.unverifiedNoReason') : translate('queue.unverified', { reason })
    }

    // ---- shared picker

    /** The one-sentence refusal for files the picker should not have accepted. */
    function oversizeTransferText (rejected) {
      return translate('queue.oversize', {
        limit: formatBytes(TRANSFER_QUEUE_UPLOAD_LIMIT),
        names: rejected.map(file => (file?.name ?? '?')).join(', '),
      })
    }
    // ---- the popover, loaded on demand
    // The queue store stays in this bundle because the Files panel subscribes
    // before the lazy queue popover chunk has loaded.
    const TransferQueuePanel = React.lazy(async () => {
      const loaded = await require.async('./client.transfer-queue.js')
      return { default: loaded.TransferQueuePanel }
    })

    // ---- host capability: is the Files panel action bar present?

    /**
     * Track whether the host declares `sidebar.right.tab.files.actions`.
     * An absent slot injects silently, so a grace period after `apply` marks a
     * still-pending wait `missing` for the main panel to report.
     */
    let transferActionsSlotState = 'pending'
    function transferActionsSlotSnapshot () {
      return transferActionsSlotState
    }
    function useTransferActionsSlot () {
      return React.useSyncExternalStore(subscribeTransferActionsSlot, transferActionsSlotSnapshot, transferActionsSlotSnapshot)
    }

    function setTransferActionsSlotState (state) {
      if (transferActionsSlotState === state) return
      transferActionsSlotState = state
      for (const listener of transferActionsSlotListeners) {
        try { listener() } catch { /* a subscriber must not break the panel */ }
      }
    }

    // =========================================================================
    // Transfers from DSH's own file tree
    // =========================================================================
    //
    // Give DSH's own Files-panel rows the same upload/download actions as the
    // remote panel, so remote files always have a way in and out.

    async function copyRowPath (absPath) {
      if (navigator.clipboard?.writeText === undefined) {
        notifyUser(toastError(translate('rowmenu.copyUnavailable'), 'navigator.clipboard.writeText is unavailable', 'SSHWSP-E-CLIPBOARD'))
        return false
      }
      try {
        await navigator.clipboard.writeText(absPath)
        notifyUser(translate('rowmenu.copied'), 'ok')
        return true
      } catch (err) {
        notifyUser(toastError(translate('rowmenu.copyUnavailable'), err, 'SSHWSP-E-CLIPBOARD'))
        return false
      }
    }

    /**
     * Mount a row's directory as a workspace via the same route as the browser
     * dialog. `register: true` keeps the user's explicit mount across restarts.
     */
    async function mountRowAsRoot (alias, remotePath) {
      try {
        const result = await fetchJson(API.mount, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ alias, remotePath, register: true }),
        })
        if (result?.ok === true) {
          notifyUser(translate('rowmenu.mountOk', { path: result.workspacePath ?? remotePath }), 'ok')
          return true
        }
        notifyUser(toastError(translate('rowmenu.mountFail'), result?.error ?? 'unknown', 'SSHWSP-E-MOUNT'))
        return false
      } catch (err) {
        notifyUser(toastError(translate('rowmenu.mountFail'), err, 'SSHWSP-E-MOUNT'))
        return false
      }
    }
    async function downloadTreeRow (absPath, isDir = false) {
      const parts = remoteTargetOf(absPath)
      if (parts === null) {
        notifyUser(toastError(translate('transfer.notRemote'), absPath, 'SSHWSP-E-TRANSFER-TARGET'))
        return
      }
      const name = parts.remotePath.replace(/\/+$/u, '').split('/').pop() ?? ''
      const label = name === '' ? parts.remotePath : name
      // A folder becomes a .zip (the route's default), not a .tar: the tar was
      // a correct archive that Windows cannot open without extra software.
      const suggested = isDir ? `${label}.zip` : label
      // FIRST await, so activation is still intact — see `pickFileTarget`.
      const target = await pickFileTarget(suggested)
      if (target.kind === 'canceled') return
      enqueueDownloadJob({
        alias: parts.alias,
        remotePath: parts.remotePath,
        suggestedName: suggested,
        isDir,
        target,
      })
    }

    // ---- the ask policy's decisions (probe, dialog, and the queue intake)
    // tests/transfer-conflict-smoke.mjs lifts this DOM-free region with its
    // probes and dialog injected.
    /**
     * Stored policy: `ask` probes and prompts, `overwrite` copies silently.
     * Read from cached preferences because upload runs after any /status reply.
     */
    function transferPolicyOf () {
      return savedViewPreferences.transferPolicy === 'overwrite' ? 'overwrite' : 'ask'
    }

    /** Mirrors the server's probe cap; a batch beyond it is not probed. */
    const TRANSFER_PROBE_NAME_CAP = 500

    /**
     * Ask which names exist in a remote directory; null on probe failure so
     * the transfer proceeds without a dialog rather than being blocked.
     */
    async function probeRemoteTakenNames (alias, dir, names) {
      try {
        const parsed = await fetchJson(API.transferProbe, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ direction: 'upload', alias, dir, names }),
        })
        if (parsed?.ok !== true || !Array.isArray(parsed?.existing)) return null
        return parsed.existing.filter(name => typeof name === 'string')
      } catch {
        return null
      }
    }

    /** Probe taken names in a host-chosen local directory path; null on failure. */
    async function probeLocalTakenNames (dir, names, sessionId) {
      try {
        const parsed = await fetchJson(API.transferProbe, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ direction: 'download', dir, names, ...(sessionId ? { sessionId } : {}) }),
        })
        if (parsed?.ok !== true || !Array.isArray(parsed?.existing)) return null
        return parsed.existing.filter(name => typeof name === 'string')
      } catch {
        return null
      }
    }

    /**
     * Which names a handle already holds. `getFileHandle` without `create` only
     * reads; NotFound means free, TypeMismatch counts as taken, and any other
     * refusal returns null so the download falls back to proceeding unchecked.
     */
    async function probeHandleTakenNames (folder, names) {
      const taken = []
      for (const name of names) {
        try {
          await folder.getFileHandle(name)
          taken.push(name)
        } catch (err) {
          if (err?.name === 'NotFoundError') continue
          if (err?.name === 'TypeMismatchError') {
            // A DIRECTORY with that name: the copy would land inside it or
            // fail, so it counts as taken either way.
            taken.push(name)
            continue
          }
          return null
        }
      }
      return taken
    }

    /**
     * First free `name.N` before the extension so the file keeps its type;
     * bounded because an unbounded loop could hang the batch.
     */
    async function firstFreeHandleName (folder, name) {
      const dot = name.lastIndexOf('.')
      for (let n = 1; n <= 1000; n += 1) {
        const candidate = dot > 0 ? `${name.slice(0, dot)}.${n}${name.slice(dot)}` : `${name}.${n}`
        try {
          await folder.getFileHandle(candidate)
        } catch {
          return candidate
        }
      }
      return `${name}.${Date.now().toString(36)}`
    }

    /**
     * Turn the rename dialog's fields into per-file destination names.
     *
     * An empty or untouched field means "use the outside rule": the item
     * travels unchanged with `onConflict: 'rename'`, so the engine's freeName
     * picks name.1, name.2… at publication. A typed name must be a legal
     * single segment, must not repeat another typed name or another file's
     * name in this batch, and must not already exist in the destination.
     * A failed probe lets the item through: the engine's rename policy still
     * keeps a late collision from overwriting anything.
     *
     * @returns {Promise<{renameTo?: Map<string, string>, error?: string}>}
     */
    async function resolveUploadRenamePlan (alias, dir, conflicting, inputs, batchNames = conflicting) {
      const renameTo = new Map()
      const used = new Set()
      const batch = new Set(batchNames.map(name => String(name).trim()))
      for (let index = 0; index < conflicting.length; index += 1) {
        const original = conflicting[index]
        const typed = Array.isArray(inputs) ? inputs[index] : undefined
        const name = typeof typed === 'string' ? typed.trim() : ''
        // Empty or unchanged: the outside rename rule handles this file.
        if (name === '' || name === original) continue
        const refusal = localNameRefusal(name)
        if (refusal !== undefined) {
          return { error: translate('transfer.conflictRenameInvalid', { name, reason: refusal }), name }
        }
        if (used.has(name) || batch.has(name)) {
          return { error: translate('transfer.conflictRenameClash', { name }), name }
        }
        used.add(name)
        renameTo.set(original, name)
      }
      if (renameTo.size > 0) {
        const taken = await probeRemoteTakenNames(alias, dir, [...renameTo.values()])
        if (Array.isArray(taken) && taken.length > 0) {
          return { error: translate('transfer.conflictRenameExists', { name: taken[0] }), name: taken[0] }
        }
      }
      return { renameTo }
    }

    /**
     * Resolve the upload conflict policy: return `onConflict`, names to skip,
     * or cancelled. An unanswered probe leaves the batch unchanged.
     *
     * A rename answer asks for the per-file names first: the rename dialog's
     * untouched fields fall back to the engine's own rename rule, and typed
     * names travel as `renameTo`.
     *
     * @returns {Promise<{cancelled?: true, onConflict?: string, skipNames?: Set<string>, renameTo?: Map<string, string>}>}
     */
    async function decideUploadOnConflict (alias, dir, files) {
      if (transferPolicyOf() !== 'ask') return {}
      const names = files.map(file => file.name)
      if (names.length === 0 || names.length > TRANSFER_PROBE_NAME_CAP) return {}
      const taken = await probeRemoteTakenNames(alias, dir, names)
      if (taken === null) return {}
      const conflicting = names.filter(name => taken.includes(name))
      if (conflicting.length === 0) return {}
      const action = await openTransferConflictDialog({ direction: 'upload', names: conflicting })
      if (action === null) return { cancelled: true }
      if (action === 'skip') return { skipNames: new Set(conflicting) }
      if (action === 'rename') {
        const renameTo = await openTransferRenameDialog({ alias, dir, names: conflicting, batchNames: names })
        if (renameTo === null) return { cancelled: true }
        return renameTo instanceof Map && renameTo.size > 0
          ? { onConflict: 'rename', renameTo }
          : { onConflict: 'rename' }
      }
      return { onConflict: action }
    }

    /**
     * Resolve the download conflict policy. Handles probe and rename on the
     * client; paths probe and let the server rename at publication. `skippedAll`
     * stays distinct from `cancelled` so their toasts do not blur intent.
     *
     * @param {Array<object>} items - download batch.
     * @param {{kind: 'handle'|'path'|'canceled'|'unsupported', handle?: object, path?: string}} folder - destination.
     * @returns {Promise<{cancelled?: true, skippedAll?: true, items: Array<object>, onConflict?: string, note?: string}>}
     */
    async function resolveDownloadConflicts (items, folder) {
      if (transferPolicyOf() !== 'ask') return { items }
      const names = items.map(item => item.suggestedName)
      if (names.length === 0 || names.length > TRANSFER_PROBE_NAME_CAP) return { items }
      let taken = null
      if (folder?.kind === 'handle') taken = await probeHandleTakenNames(folder.handle, names)
      else if (folder?.kind === 'path') taken = await probeLocalTakenNames(folder.path, names, items[0]?.sessionId)
      if (taken === null) return { items }
      const takenSet = new Set(taken)
      const conflicting = items.filter(item => takenSet.has(item.suggestedName))
      if (conflicting.length === 0) return { items }
      const action = await openTransferConflictDialog({ direction: 'download', names: conflicting.map(item => item.suggestedName) })
      if (action === null) return { cancelled: true, items: [] }
      if (action === 'overwrite') return { items, onConflict: 'overwrite' }
      if (action === 'skip') {
        const kept = items.filter(item => !takenSet.has(item.suggestedName))
        if (kept.length === 0) return { cancelled: true, skippedAll: true, items: [] }
        return { items: kept, note: translate('transfer.conflictSkippedNote', { count: items.length - kept.length }) }
      }
      if (folder?.kind === 'handle') {
        // Rename on the handle path is settled HERE, name by name, because
        // the queue's write step only knows the filename it was handed.
        const out = []
        for (const item of items) {
          if (!takenSet.has(item.suggestedName)) { out.push(item); continue }
          out.push({ ...item, suggestedName: await firstFreeHandleName(folder.handle, item.suggestedName) })
        }
        return { items: out, note: translate('transfer.conflictRenamedNote', { count: conflicting.length }) }
      }
      return { items, onConflict: 'rename' }
    }

    /**
     * Queue local files for paths without an inline error surface (row picker,
     * OS drop), so both split, queue, and report oversize refusals identically.
     */
    async function queueTreeUploads (alias, dir, files, skippedFolders) {
      const skipped = Array.isArray(skippedFolders) ? skippedFolders : []
      // The policy gate runs before anything is queued: its answers are about
      // WHICH files travel, not about how the queue treats the ones that do.
      const decision = await decideUploadOnConflict(alias, dir, files)
      if (decision.cancelled === true) {
        notifyUser(translate('transfer.conflictCanceled'), 'muted')
        return { accepted: [], rejected: [] }
      }
      let accepted = files
      let conflictNote = ''
      if (decision.skipNames instanceof Set && decision.skipNames.size > 0) {
        accepted = files.filter(file => !decision.skipNames.has(file.name))
        if (accepted.length === 0) {
          notifyUser(translate('transfer.conflictSkippedAll', { count: files.length }), 'muted')
          return { accepted: [], rejected: [] }
        }
        conflictNote = translate('transfer.conflictSkippedNote', { count: files.length - accepted.length })
      }
      const folderNote = skipped.length === 0
        ? ''
        : translate('osdrop.foldersSkipped', { names: dropFolderNames(skipped) })
      const note = [folderNote, conflictNote].filter(part => part !== '').join(' · ')
      const split = enqueueUploads(alias, dir, accepted, note, decision.onConflict, decision.renameTo)
      if (split.rejected.length > 0) {
        notifyUser(toastError(oversizeTransferText(split.rejected), split.rejected, 'SSHWSP-E-TRANSFER-SIZE'))
      }
      return split
    }
    // ---- the ask policy's decisions end
    function uploadTreeRow (absPath, isDir) {
      const parts = remoteTargetOf(absPath)
      if (parts === null) {
        notifyUser(toastError(translate('transfer.notRemote'), absPath, 'SSHWSP-E-TRANSFER-TARGET'))
        return
      }
      const dir = isDir ? parts.remotePath : remoteDirOf(parts.remotePath)
      pickLocalFiles((files) => {
        void queueTreeUploads(parts.alias, dir, files)
      })
    }

    /**
     * Describe a thrown `fetch` failure. Fetch rejects only for transport
     * errors; HTTP refusals arrive as Responses, so loose message matching
     * covers engine differences.
     *
     * @returns {string} network wording or the original message.
     */
    function describeNetworkError (err, startedAt) {
      const message = err instanceof Error ? err.message : String(err)
      if (!isNetworkFailure(err)) return message
      const elapsed = Math.max(0, Date.now() - startedAt)
      const seconds = elapsed < 10_000 ? (elapsed / 1000).toFixed(1) : String(Math.round(elapsed / 1000))
      const sentence = translate(elapsed < 1500 ? 'transfer.networkFailFast' : 'transfer.networkFail', { seconds })
      // Appended here rather than by each caller: the fact belongs to the
      // request, and two call sites spelling it separately is exactly how the
      // panel and the toast drifted apart before.
      return err?.retried === true ? `${sentence}${translate('transfer.retried')}` : sentence
    }

    /**
     * Client-side name rules. The server re-validates with the authoritative
     * module; this copy answers pre-flight dialog feedback before a round-trip.
     */
    function localNameRefusal (name) {
      if (typeof name !== 'string' || name === '') return translate('rowmenu.renameEmpty')
      if (name.trim() === '') return translate('rowmenu.renameEmpty')
      if (name === '.' || name === '..') return translate('rowmenu.renameInvalid')
      if (name.includes('/') || name.includes('\\')) return translate('rowmenu.renameSeparator')
      return undefined
    }

    /** The same one-segment rule, worded for the create prompts. */
    function entryNameRefusal (name) {
      if (typeof name !== 'string' || name === '') return translate('rowmenu.createEmpty')
      if (name.trim() === '') return translate('rowmenu.createEmpty')
      if (name === '.' || name === '..') return translate('rowmenu.createInvalid')
      if (name.includes('/') || name.includes('\\')) return translate('rowmenu.createSeparator')
      return undefined
    }

    /**
     * The session's mutation mode, for disabling the two destructive actions
     * before the user clicks them. A failed lookup answers null: the server
     * still refuses at the boundary, so an unknown mode is not an escalation.
     *
     * @returns {Promise<string|null>} `read-only`, another mode, or null.
     */
    let rowActionNode = null
    let rowActionCleanup = null
    let rowActionOperations = null

    function closeRowAction () {
      rowActionOperations?.cancel()
      if (rowActionCleanup !== null) {
        try { rowActionCleanup() } catch { /* already detached */ }
        rowActionCleanup = null
      }
      if (rowActionNode !== null) {
        rowActionNode.remove()
        rowActionNode = null
      }
    }

    /** The one lightweight overlay both destructive row actions use. */
    function openRowActionDialog (options) {
      closeRowAction()
      if (rowActionOperations === null) rowActionOperations = createOperationController()
      const operation = rowActionOperations.begin()
      const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const backdrop = document.createElement('div')
      backdrop.className = 'sshwsp-backdrop'
      backdrop.setAttribute('data-sshwsp-row-action', '1')
      const dialog = document.createElement('div')
      dialog.className = 'sshwsp-dialog sshwsp-dialog-narrow'
      dialog.setAttribute('role', 'dialog')
      dialog.setAttribute('aria-modal', 'true')
      const titleId = 'sshwsp-row-action-title'
      dialog.setAttribute('aria-labelledby', titleId)
      // Same head as the component dialogs: a title and a close button. The row
      // verb dialog is built imperatively because the row menu owns it, but it is
      // still a dialog of this family — a plain title bar left it with one exit
      // (the footer's cancel) while every React dialog has two.
      const head = document.createElement('div')
      head.className = 'sshwsp-dlg-head'
      const title = document.createElement('h2')
      title.id = titleId
      title.textContent = options.title
      const closeButton = document.createElement('button')
      closeButton.type = 'button'
      closeButton.className = 'sshwsp-icon-btn'
      closeButton.setAttribute('aria-label', translate('dialog.close'))
      const closeGlyph = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      closeGlyph.setAttribute('width', '14')
      closeGlyph.setAttribute('height', '14')
      closeGlyph.setAttribute('viewBox', '0 0 24 24')
      closeGlyph.setAttribute('fill', 'none')
      closeGlyph.setAttribute('stroke', 'currentColor')
      closeGlyph.setAttribute('stroke-width', '2')
      closeGlyph.setAttribute('stroke-linecap', 'round')
      closeGlyph.setAttribute('aria-hidden', 'true')
      const closePath = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      closePath.setAttribute('d', 'M6 6l12 12M18 6L6 18')
      closeGlyph.append(closePath)
      closeButton.append(closeGlyph)
      head.append(title, closeButton)
      const body = document.createElement('div')
      body.className = 'sshwsp-form'
      const error = document.createElement('div')
      error.className = 'sshwsp-error'
      error.setAttribute('role', 'alert')
      error.hidden = true
      const footer = document.createElement('div')
      footer.className = 'sshwsp-dialog-footer'
      const cancel = document.createElement('button')
      cancel.type = 'button'
      cancel.className = 'sshwsp-btn'
      cancel.textContent = translate('editor.cancel')
      const submit = document.createElement('button')
      submit.type = 'button'
      submit.className = 'sshwsp-btn sshwsp-btn-primary'
      submit.textContent = options.submitLabel
      footer.append(cancel, submit)
      body.appendChild(options.buildBody())
      body.appendChild(error)
      dialog.append(head, body, footer)
      backdrop.appendChild(dialog)
      document.body.appendChild(backdrop)
      rowActionNode = backdrop
      const isCurrent = () => operation.isCurrent() && rowActionNode === backdrop

      const showError = (text) => {
        if (!isCurrent()) return
        error.textContent = text
        error.hidden = text === ''
      }
      const setBusy = (busy) => {
        submit.disabled = busy
        cancel.disabled = busy
        if (busy) submit.textContent = options.busyLabel ?? options.submitLabel
        else submit.textContent = options.submitLabel
      }
      const close = () => {
        if (!isCurrent()) return
        closeRowAction()
        opener?.focus?.()
      }
      const run = async () => {
        showError('')
        setBusy(true)
        try {
          const failure = await options.onSubmit(operation.signal)
          if (!isCurrent()) return
          if (failure !== undefined && failure !== null && failure !== '') {
            showError(failure)
            return
          }
          close()
        } catch (err) {
          showError(err instanceof Error ? err.message : String(err))
        } finally {
          if (isCurrent()) {
            setBusy(false)
            operation.end()
          }
        }
      }
      closeButton.addEventListener('click', close)
      cancel.addEventListener('click', close)
      submit.addEventListener('click', () => { void run() })
      backdrop.addEventListener('mousedown', (event) => {
        if (event.target === backdrop) close()
      })
      const onKey = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          close()
          return
        }
        if (event.key === 'Tab') {
          // A two-button dialog: keep Tab inside it, wrapping at the ends.
          const items = [cancel, submit].filter(button => !button.disabled)
          if (items.length === 0) return
          const at = items.indexOf(document.activeElement)
          event.preventDefault()
          const next = event.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at + 1 >= items.length ? 0 : at + 1)
          items[next].focus()
        }
      }
      document.addEventListener('keydown', onKey, true)
      rowActionCleanup = () => document.removeEventListener('keydown', onKey, true)
      const focusable = options.focusNode ?? cancel
      focusable.focus?.()
      const setTitle = (text) => { title.textContent = text }
      return { showError, setBusy, setTitle, close, dialog }
    }

    /**
     * Imperative conflict dialog for the queue's ask policy; shares the
     * row-action slot so dialogs cannot stack. Cancel gets initial focus
     * because every other choice mutates existing files.
     *
     * @param {{direction: 'upload'|'download', names: string[]}} request
     * @returns {Promise<'overwrite'|'skip'|'rename'|null>}
     */
    function openTransferConflictDialog (request) {
      return new Promise((resolve) => {
        closeRowAction()
        if (rowActionOperations === null) rowActionOperations = createOperationController()
        const operation = rowActionOperations.begin()
        const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
        const backdrop = document.createElement('div')
        backdrop.className = 'sshwsp-backdrop'
        backdrop.setAttribute('data-sshwsp-row-action', '1')
        const dialog = document.createElement('div')
        dialog.className = 'sshwsp-dialog sshwsp-dialog-narrow'
        dialog.setAttribute('role', 'dialog')
        dialog.setAttribute('aria-modal', 'true')
        const titleId = 'sshwsp-conflict-title'
        dialog.setAttribute('aria-labelledby', titleId)
        const head = document.createElement('div')
        head.className = 'sshwsp-dlg-head'
        const title = document.createElement('h2')
        title.id = titleId
        title.textContent = translate('transfer.conflictTitle', { count: request.names.length })
        const closeButton = document.createElement('button')
        closeButton.type = 'button'
        closeButton.className = 'sshwsp-icon-btn'
        closeButton.setAttribute('aria-label', translate('dialog.close'))
        const closeGlyph = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
        closeGlyph.setAttribute('width', '14')
        closeGlyph.setAttribute('height', '14')
        closeGlyph.setAttribute('viewBox', '0 0 24 24')
        closeGlyph.setAttribute('fill', 'none')
        closeGlyph.setAttribute('stroke', 'currentColor')
        closeGlyph.setAttribute('stroke-width', '2')
        closeGlyph.setAttribute('stroke-linecap', 'round')
        closeGlyph.setAttribute('aria-hidden', 'true')
        const closePath = document.createElementNS('http://www.w3.org/2000/svg', 'path')
        closePath.setAttribute('d', 'M6 6l12 12M18 6L6 18')
        closeGlyph.append(closePath)
        closeButton.append(closeGlyph)
        head.append(title, closeButton)
        const body = document.createElement('div')
        body.className = 'sshwsp-form'
        const lead = document.createElement('div')
        lead.className = 'sshwsp-field-label'
        lead.textContent = translate('transfer.conflictBody')
        const names = document.createElement('div')
        names.className = 'sshwsp-field-hint'
        // Same listing shape as the batch-download dialog: five names and a
        // count, because the answer is a policy for the whole batch, not a
        // per-file decision.
        const shown = request.names.slice(0, 5).join('、')
        const more = request.names.length > 5 ? ' ' + translate('rowmenu.deleteMore', { count: request.names.length - 5 }) : ''
        names.textContent = shown + more
        const hint = document.createElement('div')
        hint.className = 'sshwsp-field-hint'
        hint.textContent = translate('transfer.conflictRenameHint')
        body.append(lead, names, hint)
        const footer = document.createElement('div')
        footer.className = 'sshwsp-dialog-footer'
        const cancel = document.createElement('button')
        cancel.type = 'button'
        cancel.className = 'sshwsp-btn'
        cancel.textContent = translate('editor.cancel')
        const answer = (action) => {
          if (!operation.isCurrent()) return
          closeRowAction()
          opener?.focus?.()
          resolve(action)
        }
        const buttons = [['overwrite', 'sshwsp-btn sshwsp-btn-primary'], ['skip', 'sshwsp-btn'], ['rename', 'sshwsp-btn']]
          .map(([action, className]) => {
            const button = document.createElement('button')
            button.type = 'button'
            button.className = className
            button.textContent = translate(`transfer.conflict${action === 'overwrite' ? 'Overwrite' : action === 'skip' ? 'Skip' : 'Rename'}`)
            button.addEventListener('click', () => answer(action))
            return button
          })
        footer.append(cancel, ...buttons)
        dialog.append(head, body, footer)
        backdrop.appendChild(dialog)
        document.body.appendChild(backdrop)
        rowActionNode = backdrop
        closeButton.addEventListener('click', () => answer(null))
        cancel.addEventListener('click', () => answer(null))
        backdrop.addEventListener('mousedown', (event) => {
          if (event.target === backdrop) answer(null)
        })
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            answer(null)
            return
          }
          if (event.key === 'Tab') {
            const items = [cancel, ...buttons]
            const at = items.indexOf(document.activeElement)
            event.preventDefault()
            const next = event.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at + 1 >= items.length ? 0 : at + 1)
            items[next].focus()
          }
        }
        document.addEventListener('keydown', onKey, true)
        rowActionCleanup = () => document.removeEventListener('keydown', onKey, true)
        cancel.focus()
      })
    }

    /**
     * Per-file rename dialog for the upload conflict's Rename answer.
     *
     * Every colliding file starts with its own name in an editable field, in
     * the batch's order. Editing a field asks for that name; leaving it empty
     * or unchanged lets the existing outside rule (name.1, name.2… chosen by
     * the engine at publication) handle that file. Enter walks to the next
     * field, and on the last one submits — the quick path for editing the
     * batch in order. Cancel, Esc and the backdrop abort the whole batch.
     *
     * @param {{alias: string, dir: string, names: string[], batchNames?: string[]}} request
     * @returns {Promise<Map<string, string>|null>} custom names by original name, or null when cancelled.
     */
    function openTransferRenameDialog (request) {
      return new Promise((resolve) => {
        closeRowAction()
        if (rowActionOperations === null) rowActionOperations = createOperationController()
        const operation = rowActionOperations.begin()
        const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
        const backdrop = document.createElement('div')
        backdrop.className = 'sshwsp-backdrop'
        backdrop.setAttribute('data-sshwsp-row-action', '1')
        const dialog = document.createElement('div')
        dialog.className = 'sshwsp-dialog sshwsp-dialog-narrow'
        dialog.setAttribute('role', 'dialog')
        dialog.setAttribute('aria-modal', 'true')
        const titleId = 'sshwsp-upload-rename-title'
        dialog.setAttribute('aria-labelledby', titleId)
        const head = document.createElement('div')
        head.className = 'sshwsp-dlg-head'
        const title = document.createElement('h2')
        title.id = titleId
        title.textContent = translate('transfer.renameTitle')
        const closeButton = document.createElement('button')
        closeButton.type = 'button'
        closeButton.className = 'sshwsp-icon-btn'
        closeButton.setAttribute('aria-label', translate('dialog.close'))
        const closeGlyph = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
        closeGlyph.setAttribute('width', '14')
        closeGlyph.setAttribute('height', '14')
        closeGlyph.setAttribute('viewBox', '0 0 24 24')
        closeGlyph.setAttribute('fill', 'none')
        closeGlyph.setAttribute('stroke', 'currentColor')
        closeGlyph.setAttribute('stroke-width', '2')
        closeGlyph.setAttribute('stroke-linecap', 'round')
        closeGlyph.setAttribute('aria-hidden', 'true')
        const closePath = document.createElementNS('http://www.w3.org/2000/svg', 'path')
        closePath.setAttribute('d', 'M6 6l12 12M18 6L6 18')
        closeGlyph.append(closePath)
        closeButton.append(closeGlyph)
        head.append(title, closeButton)
        const body = document.createElement('div')
        body.className = 'sshwsp-form'
        const lead = document.createElement('div')
        lead.className = 'sshwsp-field-label'
        lead.textContent = translate('transfer.renameBody')
        const list = document.createElement('div')
        list.className = 'sshwsp-rename-list'
        const inputs = request.names.map((original) => {
          const field = document.createElement('label')
          field.className = 'sshwsp-field'
          const label = document.createElement('span')
          label.className = 'sshwsp-field-label'
          label.textContent = translate('transfer.renameOriginal', { name: original })
          const input = document.createElement('input')
          input.className = 'sshwsp-input'
          input.type = 'text'
          input.value = original
          input.spellcheck = false
          input.setAttribute('aria-label', translate('transfer.renameInput', { name: original }))
          input.addEventListener('input', () => { error.hidden = true })
          field.append(label, input)
          list.appendChild(field)
          return input
        })
        const hint = document.createElement('div')
        hint.className = 'sshwsp-field-hint'
        hint.textContent = translate('transfer.renameHint')
        const error = document.createElement('div')
        error.className = 'sshwsp-error'
        error.setAttribute('role', 'alert')
        error.hidden = true
        body.append(lead, list, hint, error)
        const footer = document.createElement('div')
        footer.className = 'sshwsp-dialog-footer'
        const cancel = document.createElement('button')
        cancel.type = 'button'
        cancel.className = 'sshwsp-btn'
        cancel.textContent = translate('editor.cancel')
        const confirmButton = document.createElement('button')
        confirmButton.type = 'button'
        confirmButton.className = 'sshwsp-btn sshwsp-btn-primary'
        confirmButton.textContent = translate('transfer.renameConfirm')
        footer.append(cancel, confirmButton)
        dialog.append(head, body, footer)
        backdrop.appendChild(dialog)
        document.body.appendChild(backdrop)
        rowActionNode = backdrop

        // Show at most three rename rows; the rest scroll inside the list.
        // Measure the laid-out rows (offset* ignores the dialog's opening
        // scale animation) so font scaling and the short-viewport padding
        // rules still leave exactly three fields visible.
        const fitRenameList = () => {
          if (list.children.length <= 3) {
            list.style.maxHeight = ''
            return
          }
          const first = list.children[0]
          const third = list.children[2]
          const span = third.offsetTop + third.offsetHeight - first.offsetTop
          if (span > 0) list.style.maxHeight = `${span}px`
        }
        fitRenameList()
        window.addEventListener('resize', fitRenameList)

        let busy = false
        let settled = false
        const finish = (value) => {
          if (settled || !operation.isCurrent()) return
          settled = true
          closeRowAction()
          opener?.focus?.()
          resolve(value)
        }
        const showError = (text) => {
          if (settled) return
          error.textContent = text
          error.hidden = text === ''
        }
        const submit = async () => {
          if (busy || settled) return
          busy = true
          confirmButton.disabled = true
          cancel.disabled = true
          closeButton.disabled = true
          showError('')
          try {
            const plan = await resolveUploadRenamePlan(request.alias, request.dir, request.names, inputs.map(input => input.value), request.batchNames ?? request.names)
            if (settled || !operation.isCurrent()) return
            if (plan.error !== undefined) {
              showError(plan.error)
              // A rejected custom name is the field the user most likely
              // wants to fix; fall back to the first one when no name matches.
              const bad = plan.name === undefined ? undefined : inputs.find(input => input.value.trim() === plan.name)
              ;(bad ?? inputs[0])?.focus?.()
              return
            }
            finish(plan.renameTo)
          } catch (err) {
            showError(err instanceof Error ? err.message : String(err))
          } finally {
            if (!settled && operation.isCurrent()) {
              busy = false
              confirmButton.disabled = false
              cancel.disabled = false
              closeButton.disabled = false
            }
          }
        }
        closeButton.addEventListener('click', () => finish(null))
        cancel.addEventListener('click', () => finish(null))
        confirmButton.addEventListener('click', () => { void submit() })
        backdrop.addEventListener('mousedown', (event) => {
          if (event.target === backdrop) finish(null)
        })
        inputs.forEach((input, index) => {
          input.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' || busy) return
            event.preventDefault()
            if (index + 1 < inputs.length) {
              inputs[index + 1].focus()
              inputs[index + 1].select?.()
            } else {
              void submit()
            }
          })
        })
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            finish(null)
            return
          }
          if (event.key === 'Tab') {
            const items = [...inputs, cancel, confirmButton].filter(button => !button.disabled)
            if (items.length === 0) return
            const at = items.indexOf(document.activeElement)
            event.preventDefault()
            const next = event.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at + 1 >= items.length ? 0 : at + 1)
            items[next]?.focus?.()
          }
        }
        document.addEventListener('keydown', onKey, true)
        rowActionCleanup = () => {
          document.removeEventListener('keydown', onKey, true)
          window.removeEventListener('resize', fitRenameList)
        }
        inputs[0]?.focus?.()
        inputs[0]?.select?.()
      })
    }

    /**
     * Rename a live row in place; fall back to the modal when the row is gone
     * or the caller has only a path.
     */
    function requestRowRename (request) {
      const row = request.row
      if (row instanceof Element && document.contains(row)) {
        if (openInlineRename(row, request)) return
      }
      requestRowRenameDialog(request)
    }

    /**
     * What an inline rename edit means, as a pure answer. Empty or unchanged
     * input cancels; an invalid name refuses and keeps the editor open;
     * anything else commits.
     *
     * @param {string} original - the name the row had when the editor opened.
     */
    function inlineRenameDecision (original, typed) {
      const name = typeof typed === 'string' ? typed.trim() : ''
      if (name === '' || name === original) return 'cancel'
      return localNameRefusal(name) === undefined ? 'commit' : 'refuse'
    }
    /** The one live inline editor, if any. */
    let inlineRenameNode = null

    /** Close the inline editor without committing anything. */
    function closeInlineRename () {
      if (inlineRenameNode === null) return
      const node = inlineRenameNode
      inlineRenameNode = null
      node.remove()
    }

    /**
     * Open the inline rename editor. It portals to `document.body` because
     * React owns the host row and would drop injected children (and nesting an
     * input inside the row's button is invalid); a fixed overlay survives
     * re-renders.
     *
     * @returns {boolean} false means the caller falls back to the modal.
     */
    function openInlineRename (row, request) {
      closeInlineRename()
      const original = typeof request.name === 'string' && request.name !== '' ? request.name : entryNameOf(request.path)
      const anchor = renameAnchorOf(row)
      if (typeof anchor?.getBoundingClientRect !== 'function') return false
      const box = anchor.getBoundingClientRect()
      const input = document.createElement('input')
      input.className = 'sshwsp-inline-rename'
      input.type = 'text'
      input.value = original
      input.setAttribute('aria-label', translate('rowmenu.rename'))
      input.spellcheck = false
      input.style.left = `${Math.round(box.left)}px`
      input.style.top = `${Math.round(box.top)}px`
      input.style.width = `${Math.max(80, Math.round(box.width))}px`
      input.style.height = `${Math.max(18, Math.round(box.height))}px`
      document.body.appendChild(input)
      inlineRenameNode = input

      let settled = false
      const settle = () => {
        if (settled) return false
        settled = true
        return true
      }

      /** Commit the typed name: one route call, one refresh, one notice. */
      const commit = async (name) => {
        try {
          await fetchJson(API.rename, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: request.path, newName: name, root: request.root ?? undefined, sessionId: request.sessionId ?? undefined }),
          })
        } catch (err) {
          // The editor is gone by now; the failure is a toast, not a modal.
          // Re-opening the field would be friendlier, but it would also mean
          // the user's next Escape lands somewhere they did not expect.
          notifyUser(toastError(describeRenameFailure(err), err, 'SSHWSP-E-RENAME'))
          return
        }
        refreshFilesPanel()
        notifyUser(translate('rowmenu.renamed'), 'ok')
      }

      const finish = (mode) => {
        if (!settle()) return
        const typed = input.value.trim()
        closeInlineRename()
        if (mode === 'commit') void commit(typed)
      }

      input.addEventListener('keydown', (event) => {
        // The tree's own key handler ignores events inside an input, but
        // stopping here also keeps the dialog-level Escape from closing a
        // panel behind the editor.
        event.stopPropagation()
        if (event.key === 'Enter') {
          event.preventDefault()
          const decision = inlineRenameDecision(original, input.value)
          if (decision === 'refuse') {
            // Stay in the editor: the name is wrong, the user is still typing.
            input.setAttribute('aria-invalid', 'true')
            input.title = localNameRefusal(input.value.trim()) ?? ''
            return
          }
          finish(decision)
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          finish('cancel')
        }
      })
      // Blur commits a real change and cancels anything else — the rule
      // Better Sidebar uses, and the one that makes "click elsewhere" safe.
      input.addEventListener('blur', () => {
        const decision = inlineRenameDecision(original, input.value)
        finish(decision === 'commit' ? 'commit' : 'cancel')
      })
      setTimeout(() => { input.focus(); input.select() }, 0)
      return true
    }

    /**
     * The rename prompt as a modal: one prefilled, selected input.
     */
    function requestRowRenameDialog (request) {
      const original = typeof request.name === 'string' && request.name !== '' ? request.name : entryNameOf(request.path)
      const input = document.createElement('input')
      input.className = 'sshwsp-input'
      input.type = 'text'
      input.value = original
      input.setAttribute('aria-label', translate('rowmenu.rename'))
      input.spellcheck = false
      const hint = document.createElement('div')
      hint.className = 'sshwsp-field-hint'
      hint.textContent = translate('rowmenu.renameHint')
      const layer = openRowActionDialog({
        title: translate('rowmenu.renameTitle'),
        submitLabel: translate('rowmenu.rename'),
        busyLabel: translate('rowmenu.renaming'),
        focusNode: input,
        buildBody: () => {
          const stack = document.createElement('div')
          stack.className = 'sshwsp-field'
          stack.append(input, hint)
          return stack
        },
        onSubmit: async () => {
          const name = input.value
          const refusal = localNameRefusal(name)
          if (refusal !== undefined) return refusal
          if (name === original) return undefined
          try {
            await fetchJson(API.rename, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ path: request.path, newName: name, root: request.root ?? undefined, sessionId: request.sessionId ?? undefined }),
            })
          } catch (err) {
            return describeRenameFailure(err)
          }
          refreshFilesPanel()
          notifyUser(translate('rowmenu.renamed'), 'ok')
          return undefined
        },
      })
      // Blur cancels unless focus moved INTO the dialog's own buttons: clicking
      // "Rename" blurs the input first, and cancelling on that blur would make
      // the submit button impossible to click.
      input.addEventListener('blur', () => {
        setTimeout(() => {
          if (rowActionNode === null) return
          if (rowActionNode.contains(document.activeElement)) return
          layer.close()
        }, 0)
      })
      // Enter submits from the one field.
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          layer.dialog.querySelector('.sshwsp-btn-primary')?.click()
        }
      })
      setTimeout(() => { input.select() }, 0)
    }

    /**
     * New-folder prompt. Client refusal keeps the field open; the server
     * re-validates at the route boundary.
     */
    function requestRowNewFolder (request) {
      const input = document.createElement('input')
      input.className = 'sshwsp-input'
      input.type = 'text'
      input.placeholder = translate('rowmenu.newFolder')
      input.setAttribute('aria-label', translate('rowmenu.newFolder'))
      input.spellcheck = false
      const hint = document.createElement('div')
      hint.className = 'sshwsp-field-hint'
      hint.textContent = translate('rowmenu.newFolderHint')
      const layer = openRowActionDialog({
        title: translate('rowmenu.newFolderTitle'),
        submitLabel: translate('rowmenu.newFolder'),
        busyLabel: translate('rowmenu.creating'),
        focusNode: input,
        buildBody: () => {
          const stack = document.createElement('div')
          stack.className = 'sshwsp-field'
          stack.append(input, hint)
          return stack
        },
        onSubmit: async () => {
          const name = input.value
          const refusal = entryNameRefusal(name)
          if (refusal !== undefined) return refusal
          let data
          try {
            data = await fetchJson(API.mkdir, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ path: request.path, name, root: request.root ?? undefined, sessionId: request.sessionId ?? undefined }),
            })
          } catch (err) {
            return describeNewFolderFailure(err)
          }
          refreshFilesPanel()
          selectCreatedRow(data?.path, request)
          notifyUser(translate('rowmenu.created'), 'ok')
          return undefined
        },
      })
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          layer.dialog.querySelector('.sshwsp-btn-primary')?.click()
        }
      })
      setTimeout(() => { input.focus() }, 0)
    }

    /**
     * New-file prompt, deliberately separate from the folder prompt: routes,
     * collision handling, and copy differ; the server re-validates everything.
     */
    function requestRowNewFile (request) {
      const input = document.createElement('input')
      input.className = 'sshwsp-input'
      input.type = 'text'
      input.placeholder = translate('rowmenu.newFile')
      input.setAttribute('aria-label', translate('rowmenu.newFile'))
      input.spellcheck = false
      const hint = document.createElement('div')
      hint.className = 'sshwsp-field-hint'
      hint.textContent = translate('rowmenu.newFileHint')
      const layer = openRowActionDialog({
        title: translate('rowmenu.newFileTitle'),
        submitLabel: translate('rowmenu.newFile'),
        busyLabel: translate('rowmenu.creatingFile'),
        focusNode: input,
        buildBody: () => {
          const stack = document.createElement('div')
          stack.className = 'sshwsp-field'
          stack.append(input, hint)
          return stack
        },
        onSubmit: async () => {
          const name = input.value
          const refusal = entryNameRefusal(name)
          if (refusal !== undefined) return refusal
          let data
          try {
            data = await fetchJson(API.createFile, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ path: request.path, name, root: request.root ?? undefined, sessionId: request.sessionId ?? undefined }),
            })
          } catch (err) {
            return describeNewFileFailure(err)
          }
          refreshFilesPanel()
          selectCreatedRow(data?.path, request)
          notifyUser(translate('rowmenu.fileCreated'), 'ok')
          return undefined
        },
      })
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          layer.dialog.querySelector('.sshwsp-btn-primary')?.click()
        }
      })
      setTimeout(() => { input.focus() }, 0)
    }

    /**
     * Select and focus a newly created row. The host re-lists asynchronously,
     * so poll a bounded number of frames; if the row never appears, leave
     * selection untouched.
     */
    function selectCreatedRow (targetPath, request) {
      const wanted = remoteTargetOf(targetPath)?.remotePath ?? targetPath
      if (typeof wanted !== 'string' || wanted === '') return
      const wantedKey = normalizeRoot(wanted)
      const source = request?.row
      const declared = request?.container
      const container = declared instanceof Element && document.contains(declared)
        ? declared
        : source instanceof Element && document.contains(source) ? treeContainerOf(source) : null
      if (container === null) return
      let tries = 0
      const timer = setInterval(() => {
        tries += 1
        const rows = treeSelectableRows(container)
        const at = rows.findIndex(row => {
          const path = row.getAttribute('data-files-path')
          return path === wanted || path === targetPath || normalizeRoot(path) === wantedKey
        })
        if (at >= 0) {
          clearInterval(timer)
          const path = rows[at].getAttribute('data-files-path')
          setTreeSelection(container, { ids: [path], anchor: at, cursor: at, navigate: null }, rows)
          rows[at].scrollIntoView?.({ block: 'nearest' })
          rows[at].querySelector('button')?.focus?.()
          return
        }
        if (tries >= 15) clearInterval(timer)
      }, 100)
    }

    /** Turn a mkdir failure into a sentence a user can act on. */
    function describeNewFolderFailure (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (/already exists|EEXIST/u.test(message)) return translate('rowmenu.targetExists')
      return `${translate('rowmenu.createFail')}: ${message}`
    }

    /** Turn a create-file failure into a sentence a user can act on. */
    function describeNewFileFailure (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (/already exists|EEXIST/u.test(message)) return translate('rowmenu.targetExists')
      return `${translate('rowmenu.createFileFail')}: ${message}`
    }

    /** Turn a rename failure into a sentence a user can act on. */
    function describeRenameFailure (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (/already exists|EEXIST/u.test(message)) return translate('rowmenu.targetExists')
      return `${translate('rowmenu.renameFail')}: ${message}`
    }
    async function requestRowDelete (request) {
      const items = Array.isArray(request.items) ? request.items : []
      if (items.length === 0) return
      const hasDirectory = items.some(item => item.isDir === true)
      const singleDir = items.length === 1 && items[0].isDir === true
      // Everything the selection alone can answer, answered now.
      const titleNow = items.length > 1
        ? translate('rowmenu.deleteMany', { count: items.length })
        : singleDir
          ? translate('rowmenu.deleteOneDirAll')
          : translate('rowmenu.deleteOneFile')

      const list = document.createElement('div')
      list.className = 'sshwsp-field'
      const shown = items.slice(0, 5).map(item => item.name ?? entryNameOf(item.path)).join('、')
      const more = items.length > 5 ? ' ' + translate('rowmenu.deleteMore', { count: items.length - 5 }) : ''
      const names = document.createElement('div')
      names.className = 'sshwsp-field-hint'
      names.textContent = shown + more
      list.appendChild(names)
      // Build count lines up front so the dialog does not grow under the pointer.
      const counted = document.createElement('div')
      counted.className = 'sshwsp-field-hint'
      const partial = document.createElement('div')
      partial.className = 'sshwsp-field-hint'
      const capped = document.createElement('div')
      capped.className = 'sshwsp-field-hint'
      if (hasDirectory) {
        counted.textContent = translate('rowmenu.deleteCountPending')
        list.append(counted, partial, capped)
      }
      const warning = document.createElement('div')
      warning.className = 'sshwsp-warn'
      warning.textContent = hasDirectory
        ? `${translate('rowmenu.deleteDirWarning')} ${translate('rowmenu.deleteIrreversible')}`
        : translate('rowmenu.deleteIrreversible')
      list.appendChild(warning)

      let closed = false
      const dialog = openRowActionDialog({
        title: titleNow,
        submitLabel: translate('rowmenu.delete'),
        busyLabel: translate('rowmenu.deleting'),
        buildBody: () => list,
        onSubmit: async () => {
          let done = 0
          let firstError = ''
          for (const item of items) {
            try {
              await fetchJson(API.deleteEntry, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ path: item.path, root: request.root ?? undefined, sessionId: request.sessionId ?? undefined }),
              })
              done += 1
            } catch (err) {
              if (firstError === '') firstError = err instanceof Error ? err.message : String(err)
            }
          }
          closed = true
          refreshFilesPanel()
          if (done === items.length) {
            notifyUser(translate('rowmenu.deleteDone', { count: done }), 'ok')
            return undefined
          }
          notifyUser(toastError(translate('rowmenu.deletePartial', { done, failed: items.length - done }), firstError, 'SSHWSP-E-DELETE'))
          return `${translate('rowmenu.deleteFail')}: ${firstError}`
        },
      })
      if (!hasDirectory) return

      /** Paint the counts known so far into the two lines that were reserved. */
      const paint = (counts) => {
        if (closed) return
        const filesShown = counts.truncated ? `${DELETE_COUNT_LIMIT}+` : String(counts.files)
        counted.textContent = counts.localUnknown
          ? translate('rowmenu.deleteCountLocal')
          : translate('rowmenu.deleteCounts', { dirs: counts.dirs, files: filesShown })
        partial.textContent = counts.failed ? translate('rowmenu.deleteCountFailed') : ''
        capped.textContent = counts.truncated ? translate('rowmenu.deleteCountTruncated', { limit: DELETE_COUNT_LIMIT }) : ''
        // A single directory's size title is final only once the walk ends.
        if (singleDir && !counts.localUnknown) {
          dialog.setTitle?.(counts.files === 0 && !counts.truncated
            ? translate('rowmenu.deleteOneEmptyDir')
            : translate('rowmenu.deleteOneDir', { count: filesShown }))
        }
      }
      const counts = await countDeleteContents(items, paint)
      paint(counts)
    }

    // =========================================================================
    // File-panel header actions
    // =========================================================================

    /**
     * Transfer-queue entry for DSH's Files panel. Renders only for remote
     * listings (local rows have nothing to transfer) and stays visible when
     * empty so users can find it; active state is shown by its glyph. It also
     * publishes the shown directory because the delegated right-click handler
     * receives no props.
     */
    function FilePanelTransferActions (props) {
      const absolutePath = typeof props?.absolutePath === 'string' ? props.absolutePath : ''
      const t = props?.t ?? translate
      const remote = remoteTargetOf(absolutePath)
      const queue = useTransferQueue()
      const [queueOpen, setQueueOpen] = React.useState(false)
      const [anchor, setAnchor] = React.useState({ top: 56, right: 16 })
      const queueButtonRef = React.useRef(null)
      // The popover is anchored to the button in viewport coordinates and
      // recomputed on resize and scroll: the Files panel can be collapsed or a
      // neighbouring pane can push it sideways while the overlay is open.
      React.useLayoutEffect(() => {
        if (!queueOpen) return undefined
        const measure = () => {
          const rect = queueButtonRef.current?.getBoundingClientRect?.()
          if (rect === undefined || rect === null) {
            setAnchor({ top: 56, right: 16 })
            return
          }
          const top = Math.min(Math.max(8, rect.bottom + 6), Math.max(8, window.innerHeight - 120))
          const right = Math.max(8, window.innerWidth - rect.right)
          setAnchor({ top, right })
        }
        measure()
        window.addEventListener('resize', measure)
        window.addEventListener('scroll', measure, true)
        return () => {
          window.removeEventListener('resize', measure)
          window.removeEventListener('scroll', measure, true)
        }
      }, [queueOpen])
      const progress = transferQueueProgress(queue.items)
      const activeCount = progress.active
      // The mark carries state; the accessible name carries the count for both
      // tooltip and screen reader: "Show transfer progress (3)".
      const label = activeCount > 0 ? t('queue.openCount', { count: activeCount }) : t('queue.open')

      // Local listings have no alias to carry; never show another session's queue.
      if (remote === null) return null

      return jsxs(Fragment, { children: [
        jsx('button', {
          ref: queueButtonRef,
          type: 'button',
          className: 'sshwsp-fileaction sshwsp-fileaction-queue' + (activeCount > 0 ? ' sshwsp-fileaction-queue-active' : ''),
          title: label,
          'aria-label': label,
          'aria-expanded': queueOpen ? 'true' : 'false',
          // This button is the only header element knowing both alias and
          // remote path; publish them for the document-wide right-click handler.
          'data-sshwsp-dir': remote.remotePath,
          'data-sshwsp-alias': remote.alias,
          onClick: () => setQueueOpen(open => !open),
          children: activeCount > 0
            ? React.createElement(TransferProgressIcon, {
                size: 16,
                direction: progress.direction,
                percent: progress.percent,
                live: progress.live,
              })
            : React.createElement(DownloadIcon),
        }),
        queueOpen && jsx(React.Suspense, {
          fallback: null,
          children: jsx(TransferQueuePanel, { anchor, onClose: () => setQueueOpen(false), t }),
        }),
      ]})
    }

    let taskMenuEl = null
    let taskMenuDispose = null
    /** The element that opened the row menu; focus returns there on close. */
    let taskMenuOpener = null

    /** Tear the row menu down and detach its listeners. */
    function closeTaskMenu () {
      if (taskMenuEl !== null) {
        taskMenuEl.remove()
        taskMenuEl = null
      }
      if (taskMenuDispose !== null) {
        taskMenuDispose()
        taskMenuDispose = null
      }
      // WAI-ARIA menu pattern: return focus to the opener instead of dropping
      // keyboard users at the top of the document.
      const opener = taskMenuOpener
      taskMenuOpener = null
      if (opener !== null && typeof opener.focus === 'function' && document.contains(opener)) opener.focus()
    }

    /**
     * Every row-menu mark in one table; the tray pair wins name collisions.
     * A missing name falls back to `file`, so keep the union complete.
     */
    function menuGlyphTable () {
      return { ...MENU_GLYPH_PATHS, ...TRAY_ARROW_PATHS }
    }
    /**
     * One distinct mark per row-menu verb; shared file marks made actions look
     * alike. `file` remains the fallback for an unknown kind.
     */
    function createMenuIcon (kind = 'file') {
      const SVG_NS = 'http://www.w3.org/2000/svg'
      const svg = document.createElementNS(SVG_NS, 'svg')
      svg.setAttribute('viewBox', '0 0 16 16')
      svg.setAttribute('width', '16')
      svg.setAttribute('height', '16')
      svg.setAttribute('fill', 'none')
      svg.setAttribute('stroke', 'currentColor')
      svg.setAttribute('stroke-width', '1.5')
      svg.setAttribute('stroke-linecap', 'round')
      svg.setAttribute('stroke-linejoin', 'round')
      svg.setAttribute('aria-hidden', 'true')
      const paths = menuGlyphTable()[kind] ?? MENU_GLYPH_PATHS.file
      for (const d of paths) {
        const path = document.createElementNS(SVG_NS, 'path')
        path.setAttribute('d', d)
        svg.appendChild(path)
      }
      return svg
    }
    function createTransferItem ({ label, disabled = false, onSelect, reason, glyph = 'file' }) {
      const item = document.createElement('button')
      item.type = 'button'
      item.className = 'sshwsp-menuitem'
      item.setAttribute('role', 'menuitem')
      if (disabled) item.disabled = true
      if (typeof reason === 'string' && reason !== '') item.title = reason
      const icon = document.createElement('span')
      icon.className = 'sshwsp-menuitem-icon'
      icon.appendChild(createMenuIcon(glyph))
      const textWrap = document.createElement('span')
      textWrap.className = 'sshwsp-menuitem-text'
      const title = document.createElement('span')
      title.className = 'sshwsp-menuitem-title'
      title.textContent = label
      textWrap.appendChild(title)
      item.append(icon, textWrap)
      if (!disabled) {
        item.addEventListener('click', () => {
          closeTaskMenu()
          onSelect()
        })
      }
      return item
    }

    /**
     * The row-menu verbs a session's write policy can disable.
     *
     * One list, because the model and the late DOM pass gate the same four; two
     * lists would drift the day a fifth destructive verb arrives.
     */
    const POLICY_GATED_ROW_IDS = ['new-file', 'new-folder', 'rename', 'delete']

    /**
     * Why a write verb is disabled, or null when allowed. `policy === null`
     * means not answered yet: open the menu immediately and gate it later.
     *
     * @param {{readOnly?: boolean, sessionFound?: boolean} | null | undefined} policy
     * @param {boolean} localPath
     * @returns {{disabled: boolean, reason: string} | null}
     */
    function policyGate (policy, localPath) {
      if (policy === null || policy === undefined) return null
      if (policy.readOnly === true) {
        // Distinguish an unreadable mode from a real read-only session.
        return {
          disabled: true,
          reason: translate(policy.readOnlyReason === 'unrecognised-mode' ? 'rowmenu.unrecognisedMode' : 'rowmenu.readonly'),
        }
      }
      if (localPath && policy.sessionFound !== true) return { disabled: true, reason: translate('rowmenu.localRootUnknown') }
      return null
    }

    /**
     * Pure row-menu model: descriptors in display order, each with its action.
     * Starts no requests; `renderMenuDom` is the only renderer.
     *
     * @param {object} input - ctx, absPath, isDir, root, sessionId, selection, policy.
     * @returns {object[]} menu descriptors.
     */
    function rowMenuModel ({ ctx, absPath, isDir, root, sessionId, selection, policy = null }) {
      const clickedRow = { path: absPath, name: entryNameOf(absPath), isDir }
      const targets = resolveTargets(clickedRow, selection?.items).targets
      const addable = targets.some(item => mentionToken(item.path, root, item.isDir) !== null)
      const remote = remoteTargetOf(absPath)
      const downloadable = targets.filter(item => remoteTargetOf(item.path) !== null)
      const gate = policyGate(policy, remote === null)
      const gated = (entry) => (gate === null ? entry : { ...entry, disabled: true, reason: gate.reason })
      const items = [
        {
          id: 'add-to-task',
          label: translate('mention.addToTask'),
          glyph: 'addToTask',
          disabled: !addable,
          reason: addable ? '' : translate('mention.unrepresentable'),
          run: () => addPathsToTask(ctx, targets, root),
        },
      ]
      // Omit Download for purely local targets rather than showing a disabled
      // verb that can never apply; mixed selections retain it for remote rows.
      if (downloadable.length > 0) {
        items.push({
          id: 'download',
          label: translate('transfer.download'),
          glyph: 'download',
          separatorBefore: true,
          run: () => { void downloadRows(downloadable, ctx, sessionId) },
        })
      }
      if (remote !== null) {
        items.push({
          id: 'upload',
          label: translate('transfer.upload'),
          glyph: 'upload',
          // The subtitle says what THIS build will do about a name collision,
          // so it follows the stored policy instead of naming one behaviour.
          reason: `${isDir ? absPath : remoteDirOf(absPath)} · ${translate(transferPolicyOf() === 'overwrite' ? 'queue.overwrite' : 'queue.ask')}`,
          run: () => uploadTreeRow(absPath, isDir),
        })
        items.push({
          id: 'copy-path',
          label: translate('rowmenu.copyPath'),
          glyph: 'copy',
          reason: absPath,
          run: () => { void copyRowPath(absPath) },
        })
      }
      const destructive = []
      // Directory rows on both local and remote sides get create verbs; the
      // route already branches on the path spelling.
      if (isDir) {
        destructive.push(gated({
          id: 'new-file',
          label: translate('rowmenu.newFile'),
          glyph: 'newFile',
          run: () => requestRowNewFile({ path: absPath, root, sessionId, row: rowOfPath(absPath) }),
        }))
        destructive.push(gated({
          id: 'new-folder',
          label: translate('rowmenu.newFolder'),
          glyph: 'newFolder',
          run: () => requestRowNewFolder({ path: absPath, root, sessionId, row: rowOfPath(absPath) }),
        }))
      }
      destructive.push(gated({
        id: 'rename',
        label: translate('rowmenu.rename'),
        glyph: 'rename',
        run: () => requestRowRename({ path: absPath, name: entryNameOf(absPath), root, sessionId, row: rowOfPath(absPath) }),
      }))
      destructive.push(gated({
        id: 'delete',
        label: translate('rowmenu.delete'),
        glyph: 'delete',
        danger: true,
        // The whole resolved target set, not one path: the confirmation names the
        // count, the kind and the subtree, and this model has already decided
        // which rows that is.
        run: () => { void requestRowDelete({ items: targets, root, sessionId }) },
      }))
      destructive[0].separatorBefore = true
      return [...items, ...destructive]
    }

    /**
     * The blank-area menu as data: new file, new folder, copy path. `target`
     * carries the directory, root, and session so renderers never read state
     * back from the DOM.
     *
     * @param {{target: object, policy?: object|null}} input
     * @returns {object[]} descriptors matching `rowMenuModel`.
     */
    function blankMenuModel ({ target, policy = null }) {
      const { dir, root, sessionId, container } = target
      const gate = policyGate(policy, true)
      const gated = (entry) => (gate === null ? entry : { ...entry, disabled: true, reason: gate.reason })
      return [
        gated({
          id: 'new-file',
          label: translate('rowmenu.newFile'),
          glyph: 'newFile',
          run: () => requestRowNewFile({ path: dir, root, sessionId, row: null, container }),
        }),
        gated({
          id: 'new-folder',
          label: translate('rowmenu.newFolder'),
          glyph: 'newFolder',
          run: () => requestRowNewFolder({ path: dir, root, sessionId, row: null, container }),
        }),
        {
          id: 'copy-path',
          label: translate('rowmenu.copyPath'),
          glyph: 'copy',
          reason: dir,
          run: () => { void copyRowPath(dir) },
        },
      ]
    }

    /**
     * Draw a menu model, returning nodes keyed by id so a late policy answer
     * disables items in place without rebuilding the menu under the pointer.
     *
     * @param {object[]} model
     * @returns {{el: HTMLElement, nodes: Map<string, HTMLElement>}}
     */
    function renderMenuDom (model, x, y) {
      const nodes = new Map()
      const el = openMenuAt(x, y, (menu) => {
        for (const entry of model) {
          if (entry.separatorBefore === true) menu.appendChild(createMenuSeparator())
          const node = createTransferItem({
            label: entry.label,
            glyph: entry.glyph,
            disabled: entry.disabled === true,
            reason: entry.reason,
            onSelect: entry.run,
          })
          nodes.set(entry.id, node)
          menu.appendChild(node)
        }
      })
      return { el, nodes }
    }

    /** The attribute the HOST draws on its own menu element. */
    const CONTEXT_MENU_ATTR = 'data-context-menu'
    /** How long a mutation-policy answer is trusted, in milliseconds. */
    const POLICY_TTL_MS = 30_000

    /**
     * Mutation-policy answers keyed by session and root. A menu cannot wait on
     * the host's 1s resolve budget for a round trip; stale is safe because the
     * server still refuses and the next open refreshes it.
     */
    const policyCache = new Map()

    /** Bound cache growth across long sessions; entries are one round trip each. */
    const POLICY_CACHE_MAX = 32

    /** Deduplicate concurrent lookups for the same cache key. */
    const policyPending = new Map()

    /** @param {{sessionId?: string, root?: string} | null | undefined} claim */
    function policyKeyOf (claim) {
      if (claim === null || claim === undefined) return null
      // Claims without a session are still cacheable by root; a missing both
      // resolves to no session and shares one answer.
      const sessionId = typeof claim.sessionId === 'string' ? claim.sessionId : ''
      const root = typeof claim.root === 'string' ? claim.root : ''
      return `${sessionId}|${root}`
    }

    /** Cached policy answer, or null when absent or expired. */
    function cachedPolicyOf (claim) {
      const key = policyKeyOf(claim)
      if (key === null) return null
      const hit = policyCache.get(key)
      if (hit === undefined) return null
      if (Date.now() - hit.at > POLICY_TTL_MS) {
        policyCache.delete(key)
        return null
      }
      // Move the hit to LRU's warm end but keep its original timestamp, so TTL
      // stays absolute and frequent opens cannot preserve a stale answer.
      policyCache.delete(key)
      policyCache.set(key, hit)
      return hit.policy
    }

    /** Fresh cached policy or one host lookup; failures are not cached. */
    function policyOf (claim) {
      const cached = cachedPolicyOf(claim)
      if (cached !== null) return Promise.resolve(cached)
      const key = policyKeyOf(claim)
      const inFlight = key === null ? undefined : policyPending.get(key)
      if (inFlight !== undefined) return inFlight
      const run = mutationPolicyOf(claim).then((policy) => {
        if (policy !== null && key !== null) {
          // Map iteration follows insertion order, so the head is the LRU entry.
          if (policyCache.size >= POLICY_CACHE_MAX) {
            const oldest = policyCache.keys().next()
            if (oldest.done !== true) policyCache.delete(oldest.value)
          }
          policyCache.delete(key)
          policyCache.set(key, { policy, at: Date.now() })
        }
        return policy
      }).finally(() => {
        // Only if this run is still the one in flight: a newer claim for the
        // same key must not have its entry dropped by a settling older one.
        if (key !== null && policyPending.get(key) === run) policyPending.delete(key)
      })
      if (key !== null) policyPending.set(key, run)
      return run
    }

    /**
     * Draw the tree menu with this plugin's one renderer (not the host's
     * `ctx.contextMenus` chrome), so local and remote gestures look identical.
     *
     * @returns {{el: HTMLElement, nodes: Map<string, HTMLElement>}}
     */
    function openTreeMenu (model, x, y) {
      return renderMenuDom(model, x, y)
    }

    /**
     * Place a measured menu at the pointer without letting it leave the viewport.
     *
     * Opening upward/leftward when the pointer is near an edge keeps the menu
     * next to the click; when neither side has room, the corner is clamped back
     * inside the 8px margin so no menu item is pushed off-screen.
     *
     * @returns {{left: number, top: number}}
     */
    function placeMenuAt (x, y, width, height, viewportW, viewportH) {
      const margin = 8
      const right = viewportW - margin
      const bottom = viewportH - margin
      const left = x + width <= right ? x : (x - width >= margin ? x - width : Math.max(margin, right - width))
      const top = y + height <= bottom ? y : (y - height >= margin ? y - height : Math.max(margin, bottom - height))
      return { left, top }
    }

    /**
     * Open one plugin menu at the pointer, clamped to the viewport.
     *
     * Owns focus, keyboard, dismissal, and focus restoration for every caller.
     */
    function openMenuAt (x, y, fill) {
      closeTaskMenu()
      const el = document.createElement('div')
      el.className = 'sshwsp-flowmenu'
      el.setAttribute('role', 'menu')
      el.setAttribute(TASK_MENU_ATTR, '1')
      if (typeof fill === 'function') fill(el)
      document.body.appendChild(el)
      // Measure the mounted menu, not a fixed guess: menus range from a
      // three-item row menu to eight items, so a hard-coded reserve below the
      // pointer can push the lower entries past the viewport edge.
      const box = el.getBoundingClientRect()
      const sheetWidth = box.width > 0 ? box.width : FLOW_MENU_WIDTH
      const sheetHeight = box.height > 0 ? box.height : Math.max(120, el.children.length * 34 + 8)
      const spot = placeMenuAt(x, y, sheetWidth, sheetHeight, window.innerWidth, window.innerHeight)
      el.style.left = `${spot.left}px`
      el.style.top = `${spot.top}px`
      taskMenuEl = el
      taskMenuOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const firstEnabled = () => [...el.querySelectorAll('[role="menuitem"]:not([disabled])')]
      firstEnabled()[0]?.focus?.()

      const onDown = (event) => {
        const target = event.target
        if (target instanceof Node && el.contains(target)) return
        closeTaskMenu()
      }
      const onKey = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          closeTaskMenu()
          return
        }
        if (event.key === 'Tab') {
          event.preventDefault()
          closeTaskMenu()
          return
        }
        const items = firstEnabled()
        if (items.length === 0) return
        const current = items.indexOf(document.activeElement)
        if (current < 0 && !el.contains(document.activeElement)) return
        const next = nextMenuIndex(event.key, current, items.length)
        if (next === null) return
        event.preventDefault()
        items[next].focus()
      }
      const onDisplace = (event) => {
        // A scrollable menu scrolling its own overflow is not the page moving
        // out from under it; only displacement outside the menu closes it.
        const target = event?.target
        if (target instanceof Node && el.contains(target)) return
        closeTaskMenu()
      }
      document.addEventListener('mousedown', onDown, true)
      document.addEventListener('keydown', onKey, true)
      document.addEventListener('scroll', onDisplace, true)
      window.addEventListener('resize', onDisplace)
      window.addEventListener('blur', onDisplace)
      taskMenuDispose = () => {
        document.removeEventListener('mousedown', onDown, true)
        document.removeEventListener('keydown', onKey, true)
        document.removeEventListener('scroll', onDisplace, true)
        window.removeEventListener('resize', onDisplace)
        window.removeEventListener('blur', onDisplace)
      }
      return el
    }

    /** Open the row menu at the pointer, clamped to the viewport. */
    function openTaskMenu (ctx, absPath, isDir, root, x, y, sessionId, selection) {
      const claim = { sessionId, root }
      const model = rowMenuModel({ ctx, absPath, isDir, root, sessionId, selection })
      const drawn = openTreeMenu(model, x, y)
      // The mode is asked for asynchronously, and the items are DISABLED when it
      // turns out to be read-only: offering an action and then refusing it on
      // click is not "disabled", it is "broke". A lookup that fails leaves them
      // enabled; the server's refusal is still the boundary.
      void policyOf(claim).then(policy => {
        const gate = policyGate(policy, remoteTargetOf(absPath) === null)
        if (gate === null) return
        for (const id of POLICY_GATED_ROW_IDS) {
          const node = drawn.nodes.get(id)
          if (node === undefined) continue
          node.disabled = true
          node.title = gate.reason
        }
      })
    }
    /**
     * Local blank-space menu for a target already fenced by `localBlankTargetOf`:
     * create file/folder or copy path. Creation shares the dialogs and local
     * route branch used by directory rows.
     */
    function openLocalBlankMenu (ctx, target, x, y) {
      const { sessionId, root } = target
      const model = blankMenuModel({ target })
      const drawn = openTreeMenu(model, x, y)
      // Only CREATION is gated. The policy lookup is fire-and-forget so opening
      // the menu never waits on a request; a failed lookup leaves the items
      // enabled, and the server's refusal is still the boundary.
      void policyOf({ sessionId, root }).then(policy => {
        const gate = policyGate(policy, true)
        if (gate === null) return
        for (const id of ['new-file', 'new-folder']) {
          const node = drawn.nodes.get(id)
          if (node === undefined) continue
          node.disabled = true
          node.title = gate.reason
        }
      })
    }
    let dragPayload = null
    let dropCard = null

    /** Highlight the composer card under a carried path (inline style; React never owns it). */
    function setDropCard (card) {
      if (dropCard === card) return
      if (dropCard !== null) {
        dropCard.style.removeProperty('outline')
        dropCard.style.removeProperty('outline-offset')
      }
      dropCard = card
      if (card !== null) {
        card.style.setProperty('outline', '2px dashed var(--dsw-alias-button-info-fill, #4a9eff)')
        card.style.setProperty('outline-offset', '2px')
      }
    }

    /**
     * Delegated drag listeners: tree rows out, composer card in. Returns a detach
     * function; `firstClaim` covers superseded instances (HMR, second factory).
     */
    function installTreeDragBridge (ctx) {
      if (typeof document === 'undefined') return () => {}

      const onDragStart = (event) => {
        if (!firstClaim(event)) return
        const target = event.target
        if (!(target instanceof Element)) return
        const row = target.closest(TREE_ROW_SELECTOR)
        const kind = row === null ? null : rowReferenceKind(row)
        if (row === null || kind === null) return
        const path = row.getAttribute('data-files-path')
        if (path === null || path === '') return
        const container = treeContainerOf(row)
        const clicked = { path, name: entryNameOf(path), isDir: kind === 'directory' }
        const resolved = resolveTargets(clicked, container === null ? [] : treeSelectedItems(container))
        if (resolved.collapsed && container !== null) {
          const rows = treeSelectableRows(container)
          const index = rows.indexOf(row)
          if (index >= 0) reduceTree(container, { type: 'point', index, ctrl: false, shift: false, append: false })
        }
        const items = resolved.targets.map(item => ({ path: item.path, isDir: item.isDir === true }))
        const payload = { v: 1, items, root: treeRootOf(row) }
        dragPayload = payload
        const transfer = event.dataTransfer
        if (transfer !== null) {
          transfer.setData(DRAG_MIME, JSON.stringify(payload))
          transfer.effectAllowed = 'copy'
        }
      }

      const onDragEnter = (event) => {
        if (!firstClaim(event)) return
        if (filesTransferOf(event) === null) return
        // A new OS gesture must kill any stale internal payload from a drag
        // that ended without dragend; otherwise the composer branch could
        // claim it.
        dragPayload = null
        setDropCard(null)
        hideDropCaret()
        const plan = osDropPlan(event.target)
        if (plan === null) {
          clearOsDropHighlight()
          return
        }
        event.preventDefault()
        event.stopPropagation() // suppress the host's "drop files here" overlay
        setOsDropHighlight(plan)
      }

      const onDragOver = (event) => {
        if (!firstClaim(event)) return
        const transfer = filesTransferOf(event)
        if (transfer !== null) {
          const plan = osDropPlan(event.target)
          if (plan === null) {
            clearOsDropHighlight()
            return
          }
          event.preventDefault()
          event.stopPropagation()
          transfer.dropEffect = 'copy'
          setOsDropHighlight(plan)
          return
        }
        if (dragPayload === null) {
          hideDropCaret()
          return
        }
        const target = event.target
        const card = target instanceof Element ? target.closest(COMPOSER_CARD_SELECTOR) : null
        setDropCard(card)
        if (card === null) {
          hideDropCaret()
          return
        }
        // The caret is a hint, not an edit: dragover only paints it; drop
        // recomputes the same mapping from the event that actually lands.
        const point = dropPointFromEvent(event, card)
        if (point === null) hideDropCaret()
        else showDropCaret(point)
        event.preventDefault()
        event.stopPropagation()
        if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'copy'
      }

      const onDrop = (event) => {
        // Claimed before any state is touched: a stale instance's listener may
        // run first and clear its own payload, but only one materialization
        // gets to insert.
        if (!firstClaim(event)) return
        const transfer = filesTransferOf(event)
        if (transfer !== null) {
          const plan = osDropPlan(event.target)
          dragPayload = null
          setDropCard(null)
          hideDropCaret()
          clearOsDropHighlight()
          if (plan === null) return // outside the tree: the host keeps it
          event.preventDefault() // never let the browser open the file
          event.stopPropagation() // never let the host attach it
          if (plan.refusal === 'local') {
            notifyUser(toastError(translate('osdrop.local'), plan.root, 'SSHWSP-E-OSDROP-LOCAL'))
            return
          }
          const files = Array.from(transfer.files ?? [])
          if (files.length === 0) return
          const split = splitDroppedFolders(transfer, files)
          if (split.files.length > 0) {
            // The refusal rides on the batch toast, not beside it: one toast at
            // a time is the rule, so a second sentence opened here would erase
            // the upload's own line a moment later (or be erased by it).
            void queueTreeUploads(plan.alias, plan.dir, split.files, split.folders)
          } else if (split.folders.length > 0) {
            // Nothing was queued, so there is no batch to carry the note — the
            // refusal is the whole outcome and stands on its own.
            notifyUser(toastError(
              translate('osdrop.folders', { names: dropFolderNames(split.folders) }),
              split.folders.map(file => file.name),
              'SSHWSP-E-OSDROP-FOLDER',
            ))
          }
          return
        }
        const payload = dragPayload ?? dragPayloadFrom(event)
        dragPayload = null
        setDropCard(null)
        hideDropCaret()
        if (payload === null || !Array.isArray(payload.items) || payload.items.length === 0) return
        const target = event.target
        const card = target instanceof Element ? target.closest(COMPOSER_CARD_SELECTOR) : null
        if (card === null) return
        event.preventDefault()
        event.stopPropagation()
        // Recompute from the drop event, never reuse a dragover cache: HMR can
        // leave dragover and drop in different materializations.
        const at = dropOffsetFromEvent(event, card)
        addPathsToTask(ctx, payload.items, payload.root, card, at)
      }

      const onDragLeave = (event) => {
        if (filesTransferOf(event) === null) return
        const related = event.relatedTarget
        if (related instanceof Element && related.closest(OS_TREE_SELECTOR) !== null) return
        clearOsDropHighlight()
      }

      const onDragEnd = (event) => {
        // Not claimed: every instance must clear its own carried payload, and
        // clearing is idempotent. A drag from a row can leave a text selection
        // in that row; the caret belongs to the composer, not the filename.
        dragPayload = null
        setDropCard(null)
        hideDropCaret()
        clearOsDropHighlight()
        clearTreeTextSelection()
        void event
      }

      document.addEventListener('dragstart', onDragStart, true)
      document.addEventListener('dragenter', onDragEnter, true)
      document.addEventListener('dragover', onDragOver, true)
      document.addEventListener('dragleave', onDragLeave, true)
      document.addEventListener('drop', onDrop, true)
      document.addEventListener('dragend', onDragEnd, true)

      return () => {
        document.removeEventListener('dragstart', onDragStart, true)
        document.removeEventListener('dragenter', onDragEnter, true)
        document.removeEventListener('dragover', onDragOver, true)
        document.removeEventListener('dragleave', onDragLeave, true)
        document.removeEventListener('drop', onDrop, true)
        document.removeEventListener('dragend', onDragEnd, true)
      }
    }

    /** Delegated right-click listener: the row menu. Returns a detach function. */
    function installTreeMenuBridge (ctx) {
      if (typeof document === 'undefined') return () => {}
      /**
       * Open the row menu. Shared by pointer and keyboard paths so keyboard
       * menus anchor at the row rather than the viewport's top-left corner.
       */
      const openForRow = (row, event) => {
        const kind = rowReferenceKind(row)
        if (kind === null) return false
        const path = row.getAttribute('data-files-path')
        if (path === null || path === '') return false
        const box = typeof row.getBoundingClientRect === 'function' ? row.getBoundingClientRect() : null
        const x = event?.clientX ?? (box === null ? 8 : box.left + 12)
        const y = event?.clientY ?? (box === null ? 8 : box.top + 12)
        // Right-click is a selection gesture before a menu gesture: feed the
        // same point reducer (including Ctrl/Shift) as a primary click so a
        // multi-row selection stays intact only when the row is already in it.
        const container = treeContainerOf(row)
        if (container !== null) {
          const rows = treeSelectableRows(container)
          const index = rows.indexOf(row)
          if (index >= 0) {
            reduceTree(container, {
              type: 'point',
              index,
              ctrl: event?.ctrlKey === true || event?.metaKey === true,
              shift: event?.shiftKey === true,
              append: (event?.ctrlKey === true || event?.metaKey === true) && event?.shiftKey === true,
            })
          }
        }
        const selected = container === null ? [] : treeSelectedItems(container)
        // Always pass selection; `resolveTargets` alone decides row vs. batch.
        openTaskMenu(ctx, path, kind === 'directory', treeRootOf(row), x, y, undefined, { items: selected })
        return true
      }

      /**
       * Open the menu for the directory a Files panel is showing, using the
       * alias/path published by its transfer button. Lookup is bounded to the
       * enclosing panel; outside one, keep the browser's menu.
       */
      const openForBlank = (event, target) => {
        const scope = blankMenuScopeOf(target)
        if (scope === null) return false
        // Menu actions all parse the `ssh://` spelling; handing them the bare
        // remote path would read as a LOCAL path on the composing machine.
        const absPath = `ssh://${scope.alias}${scope.dir.startsWith('/') ? scope.dir : `/${scope.dir}`}`
        openTaskMenu(ctx, absPath, true, scope.root, event.clientX, event.clientY)
        return true
      }

      const onContextMenu = (event) => {
        if (!firstClaim(event)) return
        const target = event.target
        if (!(target instanceof Element)) return
        // A right-click inside ANY menu is not a menu gesture: ours would close
        // and reopen, and the host's would reopen over itself. Both attributes
        // are checked because each renderer marks its own element.
        if (target.closest(`[${TASK_MENU_ATTR}], [${CONTEXT_MENU_ATTR}]`) !== null) {
          closeTaskMenu()
          return
        }
        const row = target.closest(TREE_ROW_SELECTOR)
        if (row !== null) {
          const rowButton = row.querySelector('button')
          const onButton = rowButton !== null && rowButton.contains(target)
          // The nested list of an expanded directory is blank space for that
          // directory, not part of the row's own clickable area.
          const nestedBlank = !onButton && row.getAttribute('data-files-entry') === 'directory'
          if (!nestedBlank) {
            if (!openForRow(row, event)) return
            event.preventDefault()
            event.stopPropagation()
            return
          }
        }
        // Local tree uses its resolved target; remote tree uses the header path.
        const local = localBlankTargetOf(target)
        if (local !== null) {
          openLocalBlankMenu(ctx, local, event.clientX, event.clientY)
          event.preventDefault()
          event.stopPropagation()
          return
        }
        if (!openForBlank(event, target)) return
        event.preventDefault()
        event.stopPropagation()
      }

      /**
       * Keyboard path for the row menu, which is otherwise mouse-only:
       * F2/Delete row verbs plus ContextMenu / Shift+F10 for the menu itself.
       */
      const onKeyDown = (event) => {
        if (event.key === 'F2' || event.key === 'Delete') {
          // Do not fire row shortcuts while typing in an input.
          const target = event.target
          if (!(target instanceof Element)) return
          if (target.closest('input, textarea, [contenteditable="true"]') !== null) return
          const row = target.closest(TREE_ROW_SELECTOR) ?? (document.activeElement instanceof Element ? document.activeElement.closest(TREE_ROW_SELECTOR) : null)
          if (row === null) return
          const kind = rowReferenceKind(row)
          const path = row.getAttribute('data-files-path')
          if (kind === null || path === null || path === '') return
          const root = treeRootOf(row)
          event.preventDefault()
          event.stopPropagation()
          void policyOf({ root }).then((policy) => {
            if (policy?.readOnly === true) {
              notifyUser(toastError(translate('rowmenu.readonly'), root, 'SSHWSP-E-READONLY'))
              return
            }
            if (policy !== null && policy.sessionFound !== true && remoteTargetOf(path) === null) {
              notifyUser(toastError(translate('rowmenu.localRootUnknown'), path, 'SSHWSP-E-LOCAL-ROOT'))
              return
            }
            if (event.key === 'F2') {
              requestRowRename({ path, name: entryNameOf(path), root, row })
              return
            }
            // Collapse through the shared reducer before reading, so Delete
            // targets the same set the row menu would act on.
            const container = treeContainerOf(row)
            if (container !== null) {
              const rows = treeSelectableRows(container)
              const index = rows.indexOf(row)
              if (index >= 0) reduceTree(container, { type: 'point', index, ctrl: false, shift: false, append: false })
            }
            const resolved = resolveTargets(
              { path, name: entryNameOf(path), isDir: kind === 'directory' },
              container === null ? [] : treeSelectedItems(container),
            )
            void requestRowDelete({ items: resolved.targets, root })
          })
          return
        }
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
        const target = event.target
        if (!(target instanceof Element)) return
        const row = target.closest(TREE_ROW_SELECTOR)
        if (row === null) return
        if (!openForRow(row, null)) return
        event.preventDefault()
        event.stopPropagation()
      }

      document.addEventListener('contextmenu', onContextMenu, true)
      document.addEventListener('keydown', onKeyDown, true)
      return () => {
        document.removeEventListener('contextmenu', onContextMenu, true)
        document.removeEventListener('keydown', onKeyDown, true)
      }
    }

    // =========================================================================
    // Host file tree: Windows-style multi-select
    // =========================================================================
    /** A row whose click this bridge itself produced, to let it through once. */
    let treeClickBypass = null
    /** Set one container's selection, repaint it, and remember it. */
    function setTreeSelection (container, selection, rows) {
      const state = treeStateOf(container)
      state.selection = {
        ids: Array.isArray(selection.ids) ? selection.ids.slice() : [],
        anchor: selection.anchor ?? null,
        cursor: selection.cursor ?? null,
        navigate: selection.navigate ?? null,
      }
      state.anchorPath = treeAnchorPath(rows, state.selection.anchor)
      applyTreeSelection(container)
      rememberTreeSelection(container, state)
    }

    /** This container's state, created on first use (and restored after a remount). */
    function treeStateOf (container) {
      let state = treeSelectionStates.get(container)
      if (state === undefined) {
        const key = treeScopeKeyOf(container)
        const remembered = key === null ? undefined : treeSelectionScopes.get(key)
        state = {
          selection: remembered === undefined
            ? SELECTION_EMPTY
            : { ids: remembered.ids.slice(), anchor: null, cursor: null, navigate: null },
          root: treeRootOfContainer(container),
          scopeKey: key,
          anchorPath: remembered?.anchorPath ?? null,
          painted: [],
        }
        treeSelectionStates.set(container, state)
        treeSelectionContainers.add(container)
      }
      return state
    }

    /** Re-read one container after the host re-rendered it. */
    function syncTreeContainer (container) {
      const state = treeStateOf(container)
      const root = treeRootOfContainer(container)
      if (root !== state.root) {
        // A different workspace in the same panel: the old rows are gone, so
        // the old claims are gone with them. Neither the root being left nor a
        // stale memory for the root being entered may repaint rows the user
        // did not select in this visit.
        const previousKey = state.scopeKey ?? treeScopeKeyOf(container, state.root)
        const nextKey = treeScopeKeyOf(container, root)
        if (previousKey !== null && previousKey !== nextKey) treeSelectionScopes.delete(previousKey)
        if (nextKey !== null) treeSelectionScopes.delete(nextKey)
        state.root = root
        state.scopeKey = nextKey
        state.selection = SELECTION_EMPTY
        state.anchorPath = null
      }
      applyTreeSelection(container)
    }

    /** Apply one action and repaint; returns the reducer's answer. */
    function reduceTree (container, action) {
      const state = treeStateOf(container)
      const rows = treeSelectableRows(container)
      // Resolve the anchor before reducing: a Shift click can beat the scheduled
      // re-sync that turns the anchor path into an index.
      resolveTreeAnchor(state, rows)
      const result = selectReduce(state.selection, { ...action, rows: treeRowModel(rows) })
      setTreeSelection(container, result, rows)
      return result
    }

    /** Open one row the way a click would, without this bridge eating it. */
    function activateTreeRow (row) {
      const button = row.querySelector('button')
      if (button === null) return
      treeClickBypass = row
      try { button.click() } finally {
        // `click()` is synchronous; clear the flag even if the host never ran.
        if (treeClickBypass === row) treeClickBypass = null
      }
    }
    function requestBatchDownload (chosen, skipped, ctx, sessionId) {
      const body = document.createElement('div')
      const subtitle = document.createElement('div')
      subtitle.className = 'sshwsp-field-label'
      subtitle.textContent = translate('transfer.downloadTargetSubtitle', { count: chosen.length })
      const names = document.createElement('div')
      names.className = 'sshwsp-field-hint'
      const shown = chosen.slice(0, 5).map(item => entryNameOf(item.path)).join('、')
      const more = chosen.length > 5 ? ' ' + translate('rowmenu.deleteMore', { count: chosen.length - 5 }) : ''
      names.textContent = shown + more
      body.append(subtitle, names)
      if (skipped > 0) {
        const note = document.createElement('div')
        note.className = 'sshwsp-warn'
        note.textContent = translate('transfer.skippedLocal', { count: skipped })
        body.appendChild(note)
      }
      openRowActionDialog({
        title: translate('transfer.downloadTargetTitle'),
        submitLabel: translate('transfer.chooseTarget'),
        busyLabel: translate('transfer.chooseTarget'),
        buildBody: () => body,
        // Picker is the FIRST await: the opening click is the activation the
        // native chooser needs; an earlier round trip would spend it.
        onSubmit: async () => {
          const folder = await pickDirTarget(ctx)
          if (folder.kind === 'canceled') {
            // Cancel is not a failure: muted notice, and the dialog still closes.
            notifyUser(translate('transfer.pickCanceled'), 'muted')
            return undefined
          }
          const items = chosen.map(item => {
            const parts = remoteTargetOf(item.path)
            const name = parts.remotePath.replace(/\/+$/u, '').split('/').pop() ?? item.path
            return {
              alias: parts.alias,
              remotePath: parts.remotePath,
              suggestedName: item.isDir === true ? `${name}.zip` : name,
              isDir: item.isDir === true,
              sessionId,
            }
          })
          // Policy runs after destination selection: it may skip, rename, or
          // attach an explicit conflict answer for publication.
          const gate = await resolveDownloadConflicts(items, folder)
          if (gate.cancelled === true) {
            notifyUser(translate(gate.skippedAll === true ? 'transfer.conflictSkippedAll' : 'transfer.conflictCanceled',
              gate.skippedAll === true ? { count: items.length } : {}), 'muted')
            return undefined
          }
          const queued = skipped > 0
            ? translate('transfer.downloadQueuedSkipped', { count: gate.items.length, skipped })
            : translate('transfer.downloadQueued', { count: gate.items.length })
          const opening = [queued, gate.note].filter(part => part !== undefined && part !== '').join(' · ')
          enqueueDownloadsInto(gate.items, folder, opening, gate.onConflict)
          return undefined
        },
      })
    }

    /**
     * Single download entry point for menu, keyboard, and resolveTargets so
     * all paths act on one set. A lone remote row saves per-file; batches ask
     * once for a destination folder.
     */
    async function downloadRows (items, ctx, sessionId) {
      const all = Array.isArray(items) ? items : []
      if (all.length === 0) return
      const chosen = all.filter(item => remoteTargetOf(item.path) !== null)
      if (chosen.length === 0) {
        notifyUser(toastError(translate('transfer.notRemote'), all, 'SSHWSP-E-TRANSFER-TARGET'))
        return
      }
      const skipped = all.length - chosen.length
      if (chosen.length === 1 && skipped === 0) {
        await downloadTreeRow(chosen[0].path, chosen[0].isDir === true)
        return
      }
      requestBatchDownload(chosen, skipped, ctx, sessionId)
    }

    // ---- delegated gestures ------------------------------------------------
    function onTreeSelectClick (event) {
      const target = event.target
      if (!(target instanceof Element)) return
      const row = target.closest(TREE_ROW_SELECTOR)
      const container = treeContainerOf(row ?? target)
      if (container === null) return
      if (row === null || !treeRowSelectable(row)) {
        // Empty space inside the tree, or a row that cannot be selected: the
        // click still means "start over".
        if (row === null) {
          const state = treeSelectionStates.get(container)
          if (state !== undefined && state.selection.ids.length > 0) reduceTree(container, { type: 'blank' })
        }
        return
      }
      if (treeClickBypass === row) {
        treeClickBypass = null
        return
      }
      const rows = treeSelectableRows(container)
      const index = rows.indexOf(row)
      if (index < 0) return
      const result = reduceTree(container, {
        type: 'row',
        index,
        ctrl: event.ctrlKey === true || event.metaKey === true,
        shift: event.shiftKey === true,
        append: (event.ctrlKey === true || event.metaKey === true) && event.shiftKey === true,
      })
      if (result.navigate === null || result.navigate === undefined) {
        // The reducer declined to navigate: selection owns this gesture.
        event.preventDefault()
        event.stopPropagation()
        return
      }
      // Viewing preference can route a plain file click to the conversation's
      // file tab; claim it in capture so the host never opens its preview.
      // Modified clicks bypass the reducer here and remain the host escape.
      const decision = filePreviewDecision({
        path: row.getAttribute('data-files-path'),
        kind: row.getAttribute('data-files-entry'),
        ctrl: event.ctrlKey === true,
        shift: event.shiftKey === true,
        alt: event.altKey === true,
        fileView: savedViewPreferences.fileView,
      })
      const sessionId = treeSessionOfContainer(container)
      lastPreviewDecision = {
        at: Date.now(),
        path: row.getAttribute('data-files-path'),
        kind: row.getAttribute('data-files-entry'),
        decision,
        fileView: savedViewPreferences.fileView,
        slotReady: fileView !== undefined,
        sessionId,
        claimed: false,
      }
      if (decision === 'pane' && (fileView?.open(sessionId, row.getAttribute('data-files-path')) ?? false)) {
        lastPreviewDecision.claimed = true
        event.preventDefault()
        event.stopPropagation()
      }
    }

    /** Keyboard: the same rules as the tab and the dialog, on the host's rows. */
    function onTreeSelectKey (event) {
      const active = document.activeElement
      if (!(active instanceof Element)) return
      if (active.closest('input, textarea, [contenteditable="true"]') !== null) return
      const row = active.closest(TREE_ROW_SELECTOR)
      const container = treeContainerOf(row ?? active)
      if (container === null) return
      const known = treeSelectionStates.get(container) !== undefined
      if (!known && row === null) return
      const state = treeStateOf(container)
      const rows = treeSelectableRows(container)
      if (rows.length === 0) return
      const ctrl = event.ctrlKey === true || event.metaKey === true
      const shift = event.shiftKey === true

      if (event.key === ' ') {
        // Space must not fire click (which this bridge turns into selection);
        // Enter is the open gesture.
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        // First arrow selects the focused row only; later arrows step. Running
        // `move` on the first press would advance twice and skip a row.
        if (state.selection.cursor === null || state.selection.cursor === undefined) {
          if (row === null) return
          const index = rows.indexOf(row)
          if (index < 0) return
          event.preventDefault()
          event.stopPropagation()
          setTreeSelection(container, { ids: [rows[index].getAttribute('data-files-path')], anchor: index, cursor: index }, rows)
          return
        }
        event.preventDefault()
        event.stopPropagation()
        const result = reduceTree(container, {
          type: 'move',
          delta: event.key === 'ArrowDown' ? 1 : -1,
          focusOnly: ctrl && !shift,
          extend: shift,
        })
        focusTreeCursor(container, result.cursor)
        return
      }
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        event.stopPropagation()
        const result = reduceTree(container, {
          type: 'to',
          end: event.key === 'End',
          focusOnly: ctrl && !shift,
          extend: shift,
        })
        focusTreeCursor(container, result.cursor)
        return
      }
      if ((event.key === 'a' || event.key === 'A') && ctrl) {
        event.preventDefault()
        event.stopPropagation()
        reduceTree(container, { type: 'selectAll' })
        return
      }
      if (event.key === 'Escape') {
        if (state.selection.ids.length === 0) return
        // Caught here so the host's own Escape (close a panel, blur a field)
        // still answers when there is nothing selected to clear.
        event.preventDefault()
        event.stopPropagation()
        reduceTree(container, { type: 'escape' })
        return
      }
      if (event.key === 'Enter') {
        if (row === null) return
        event.preventDefault()
        event.stopPropagation()
        setTreeSelection(container, { ...state.selection, cursor: rows.indexOf(row) }, rows)
        // Enter must honour the file-view preference before activateTreeRow
        // bypasses this bridge and lets the host open its preview.
        const decision = filePreviewDecision({
          path: row.getAttribute('data-files-path'),
          kind: row.getAttribute('data-files-entry'),
          ctrl,
          shift,
          alt: event.altKey === true,
          fileView: savedViewPreferences.fileView,
        })
        if (decision === 'pane' && (fileView?.open(treeSessionOfContainer(container), row.getAttribute('data-files-path')) ?? false)) return
        activateTreeRow(row)
      }
      // Everything else (F2, Delete, ContextMenu, Shift+F10) belongs to the row
      // menu bridge, which listens on the same document.
    }

    /**
     * Adopt every mounted tree even if it predates this bundle (so the first
     * click does not discover it undecorated), re-read known ones, and forget
     * detached containers.
     */
    function syncAllTreeContainers () {
      for (const container of [...document.querySelectorAll(TREE_BODY_SELECTOR)]) {
        treeStateOf(container)
      }
      for (const container of [...treeSelectionContainers]) {
        if (!document.contains(container)) {
          treeSelectionContainers.delete(container)
          continue
        }
        try { syncTreeContainer(container) } catch { /* one tree must not break another */ }
      }
    }

    /**
     * Install the tree-selection bridge. The MutationObserver survives host
     * re-renders that replace rows when directories expand.
     */
    function installTreeSelectionBridge (ctx) {
      if (typeof document === 'undefined') return () => {}
      let frame = 0
      const schedule = () => {
        if (frame !== 0) return
        frame = window.requestAnimationFrame(() => {
          frame = 0
          try { syncAllTreeContainers() } catch { /* decoration must never break the app */ }
        })
      }
      const touchesTree = (record) => {
        if (record.target instanceof Element && record.target.closest(TREE_BODY_SELECTOR) !== null) return true
        for (const node of record.addedNodes) {
          if (node instanceof Element && (node.matches(TREE_ROW_SELECTOR) || node.querySelector(TREE_ROW_SELECTOR) !== null)) return true
        }
        return false
      }
      let observer = null
      if (typeof MutationObserver !== 'undefined') {
        observer = new MutationObserver((records) => {
          if (records.some(touchesTree)) schedule()
        })
        observer.observe(document.body, { childList: true, subtree: true })
      }
      document.addEventListener('click', onTreeSelectClick, true)
      document.addEventListener('keydown', onTreeSelectKey, true)

      // A probe pass: the tree may already be on screen when this loads.
      schedule()
      void ctx
      return () => {
        if (frame !== 0) window.cancelAnimationFrame(frame)
        if (observer !== null) observer.disconnect()
        document.removeEventListener('click', onTreeSelectClick, true)
        document.removeEventListener('keydown', onTreeSelectKey, true)

      }
    }

    let composerBridgesInstalled = false

    /**
     * Install drag/right-click gestures once per materialization; reloaded
     * bodies get a fresh flag, so handlers also use the shared claim set.
     */
    function installComposerBridges (ctx) {
      if (composerBridgesInstalled) return () => {}
      composerBridgesInstalled = true
      const disposers = [installTreeDragBridge(ctx), installTreeMenuBridge(ctx), installTreeSelectionBridge(ctx)]
      return () => {
        for (const dispose of disposers) {
          try { dispose() } catch { /* detach is best-effort */ }
        }
        closeTaskMenu()
      }
    }

    // =========================================================================
    // Change-request tab: recent commit history
    // =========================================================================
    let forgeTabShadowDisposers = null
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
          forgeTabShadowDisposers = null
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
    let lastPreviewDecision = null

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


    // =========================================================================
    // Plugin apply
    // =========================================================================
    let translate = makeTranslate(zh)

    const inject = ['slots', 'locale']

    /**
     * Load boot chunks in manifest-declared order and replace the stub bindings.
     * `client.chunks.js` names `after` edges and `borrows`; `bootLevels()` makes
     * batches, each fetched concurrently and published before the next. Assign
     * each chunk's exports after arrival so bindings get real values, not the
     * bottom-of-file stubs. Let failures reject loudly: a swallowed failure
     * would register an unstyled/broken panel.
     */
    async function loadBootChunks () {
      // Fetch the manifest first: this bundle cannot know load order before reading it.
      const { CHUNKS, bootLevels, unmetBorrows } = await chunksModule()

      // Host requires static `require.async('./client.<name>.js')` calls, so this
      // table must be hand-written; `--check-deps` keeps it aligned with the manifest.
      const fetchers = new Map([
        ['client.kernel.js', kernelModule],
        ['client.icons.js', iconsModule],
        ['client.locale.js', localeModule],
        ['client.styles.js', stylesModule],
        ['client.queue.js', queueModule],
        ['client.selection.js', selectionModule],
        ['client.marks.js', marksModule],
      ])

      const loaded = new Map()
      for (const level of bootLevels(CHUNKS)) {
        // Check borrows before fetching; this is the tripwire for bad manifest order.
        for (const name of level) {
          const missing = unmetBorrows(name, CHUNKS, module.exports)
          if (missing.length > 0) noteChunkBorrow(name, missing)
        }
        const modules = await Promise.all(level.map((name) => {
          const fetcher = fetchers.get(name)
          if (fetcher === undefined) throw new Error(`chunk manifest names a chunk with no fetcher: ${name}`)
          return fetcher()
        }))
        level.forEach((name, index) => {
          loaded.set(name, modules[index])
          Object.assign(module.exports, modules[index])
        })
      }

      const kernel = loaded.get('client.kernel.js')
      const icons = loaded.get('client.icons.js')
      // Every name below must also appear in `client.kernel.js`'s own
      // `Object.assign(exports, {…})`. A name the kernel defines but forgets to
      // export arrives as `undefined` here, and nothing complains until a caller
      // invokes it — that is how "sortPickerEntries is not a function" surfaced
      // from the directory pickers. The file-preview suite diffs these two lists.
      ;({
        API, BROWSE_LIST_LIMIT, COMPOSER_CARD_SELECTOR, DELETE_COUNT_LIMIT,
        DRAG_MIME, FLOW_MENU_WIDTH, FLOW_MENU_WIDTH_ROOMY, FLOW_PRIORITY,
        FORGE_TAB_GRACE_MS, FORGE_TAB_KEYS, FORGE_TAB_SHADOW_PRIORITY,
        MENU_GLYPH_PATHS, OS_TREE_SELECTOR, PANEL_ID, PANEL_ORDER,
        PATH_PREVIEW_DEBOUNCE_MS, TASK_MENU_ATTR, TOAST_DISMISS_MS,
        TREE_BODY_SELECTOR, TREE_ROW_SELECTOR, absentForgeHook,
        applyTreeSelection, backdropDismiss, blankMenuScopeOf, capabilityNotes,
        childDirectoryPath, clearOsDropHighlight, clearTreeTextSelection,
        countDeleteContents, createMenuSeparator, createOperationController, createSessionCatchUp,
        directoryDraft, directoryPath, draftDirectoryTarget, dragPayloadFrom,
        dropFolderNames,
        dropOffsetFromEvent, dropPointFromEvent, entryNameOf, fetchJson,
        fetchReportText, filesTransferOf, firstClaim, focusSoleComposer,
        focusTreeCursor, focusableWithin, focusedElement, forgeFaceOf,
        forgeHookCache, formatBytes, hasSlotTabHook, hideDropCaret, identity,
        isForgeTabEntry, isNetworkFailure, isUsableForgeSplit, joinLocalPath,
        localBlankTargetOf, makeLocalPicker, mentionToken, modalLayer,
        mutationPolicyOf, narrowDirectoryEntries, sortPickerEntries,
        nextMenuIndex, normalizeRoot,
        officialTranslateSeat, osDropPlan, pickDirTarget, pickFileTarget,
        pickLocalFiles, postFileInChunks, postUploadChunk, randomHexId,
        readComposerRoot, readResponseBlob, referenceFor, refreshFilesPanel,
        rememberTreeSelection, remoteDirOf, remoteTargetOf, renameAnchorOf,
        requestJson,
        hasForwardingDirectoryFlow, resolveBrowseFlow, resolveComposerTarget, resolveTargets,
        resolveTreeAnchor, responseErrorText, rowOfPath, rowReferenceKind,
        saveViaAnchor, selectToastDetail, setOsDropHighlight, showDropCaret,
        splitDroppedFolders, splitForgeFace, streamIntoHandle,
        subscribeTransferActionsSlot, subscribeTransferQueue, toastActionOf,
        toastCopyText, toastError, toastModel, transferActionsSlotListeners,
        transferCancelledError, transferPausedError, transferQueueListeners,
        transferQueueWorkers, treeAnchorPath, treeContainerOf, treeRootOf,
        treeRootOfContainer, treeRowModel, treeRowSelectable, treeScopeKeyOf,
        treeSelectableRows, treeSelectedItems, treeSelectionContainers,
        treeSelectionScopes, treeSelectionStates, treeSessionOfContainer,
        unfoldRemoteSpelling,
      } = kernel)

      // `REMOTE_MARK_VIEWBOX` is a value read when marks initialize, not a lazy
      // component; `client.marks.js` names icons in `after` so marks never build
      // with an empty viewBox and draw every path outside the visible box.
      ;({
        REMOTE_MARK_VIEWBOX, RemoteMarkIcon, ServerIcon, FolderIcon, FileIcon, GlobeIcon,
        ArrowLeftIcon, CloseIcon, PauseIcon, PlayIcon, RefreshIcon, ChevronIcon, TRAY_BASE_PATH,
        TRAY_ARROW_PATHS, DownloadIcon, UploadIcon, TransferProgressIcon, GitHubIcon, ExternalLinkIcon,
      } = icons)

      // The rest of the boot set. `marks` is in a batch of its own (it names the
      // kernel and the icons in `after`); the other four borrow nothing, so they
      // were fetched alongside the kernel and the icons above.
      const locale = loaded.get('client.locale.js')
      const styles = loaded.get('client.styles.js')
      const queue = loaded.get('client.queue.js')
      const selection = loaded.get('client.selection.js')
      const marks = loaded.get('client.marks.js')
      ;({ NS, zh, en, applyParams, makeTranslate, relativeTimeText, provenanceText } = locale)
      ;({ injectStyles } = styles)
      ;({
        TRANSFER_QUEUE_LIMIT_TOTAL, TRANSFER_QUEUE_LIMIT_PER_HOST, TRANSFER_QUEUE_UPLOAD_LIMIT,
        queueReduce, queueDrain, queueItemPercent, orderedTransferQueueItems,
        splitOversizeFiles, transferQueueActiveCount, transferQueueIsTerminal,
        transferQueueNextSpeed, transferQueueProgress, truncateTransferName,
      } = queue)
      ;({ SELECTION_EMPTY, selectReduce, selectionRange } = selection)
      ;({
        installRemoteWorkspaceMarks, refreshRemoteWorkspaceMarks,
        syncRemoteWorkspaceMarks, scheduleRemoteMarks, aliasOfSession,
      } = marks)
    }

    /**
     * Report a boot chunk whose borrowed name was not published in time: log
     * and set `data-sshwsp-chunk-error` for manual diagnosis, but do not throw
     * because a late `require` read can still recover. A stand-in value is not
     * `undefined` and cannot be detected here, so manifest order guarantees it.
     */
    function noteChunkBorrow (name, missing) {
      const line = `[ssh-workspace] chunk ${name} borrowed ${missing.join(', ')} before it was provided`
      console.error(line)
      if (typeof document !== 'undefined') {
        document.documentElement.setAttribute('data-sshwsp-chunk-error', line)
      }
    }

    async function apply (ctx) {
      await loadBootChunks()
      // `translate` closes over the table that has just arrived.
      translate = makeTranslate(zh)
      injectStyles()
      const detachTriggerRects = trackTriggerRects()
      const detachMarks = installRemoteWorkspaceMarks(ctx)
      const detachBridges = installComposerBridges(ctx)
      refreshRemoteWorkspaceMarks()
      // The click bridge decides SYNCHRONOUSLY, so the viewing preference is
      // read once here rather than on the first click — a lazy read would send
      // that click to the host preview and only then learn it should not have.
      // The panel republishes after every save, and every later `/status` it
      // fetches is applied too (see the panel chunk).
      void fetchJson(API.status)
        .then((status) => { applyPreferences(status?.preferences); noteServerCompatibility(status) })
        .catch(() => { /* no status yet: keep the pre-feature defaults */ })
      // A page that was already open when this plugin was disabled keeps a
      // session list from before the repair; see the catch-up section.
      const sessionCatchUp = createSessionCatchUp(ctx)
      sessionCatchUp.start()

      // Register locale dictionaries, then bind the host seat and layer
      // `{name}` expansion on top. Registration MUST go through ctx.effect:
      // otherwise teardown leaves the previous dictionary registered, the next
      // materialize's register throws, and bind() silently serves stale strings.
      const registerDictionaries = () => {
        try {
          return ctx.locale?.register?.(NS, { zh, en }) ?? (() => {})
        } catch {
          return () => {}
        }
      }
      // `ctx.effect` is the documented owner for a disposable side effect, but
      // this plugin targets several host builds; fall back to a direct call so a
      // host without `effect` still gets dictionaries (just without teardown).
      if (typeof ctx.effect === 'function') {
        ctx.effect(registerDictionaries, 'ssh-workspace: locale dictionaries')
      } else {
        registerDictionaries()
      }

      try {
        const bound = ctx.locale?.bind?.(NS)
        if (bound !== undefined) {
          // A bound seat can answer with the key itself when the active
          // language lacks an entry (or when it serves a stale dictionary).
          // Fall back to the local zh table so a missing key degrades to
          // readable Chinese instead of leaking the namespace path into the UI.
          translate = (key, params) => {
            const out = bound(key)
            return out === undefined || out === null || out === key
              ? applyParams(zh[key] ?? key, params)
              : applyParams(out, params)
          }
        }
      } catch { /* locale unavailable — keep the zh fallback */ }

      const slots = ctx.slots

      // Sidebar row.
      slots.inject('sidebar.panellist', () => slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: PANEL_ORDER,
        label: () => translate('entry.label'),
      }, RemoteWorkspaceIcon))

      // Main page. `ctx` travels with the injected props because the directory
      // browser's batch download needs the plugin container for the host's
      // folder chooser; without it the dialog throws during render and the
      // whole slot blanks.
      slots.inject('main', () => slots.register({
        name: 'main',
        key: PANEL_ID,
        inject: () => ({ translate, ctx }),
      }, RemoteWorkspacePage))

      // Transfer-queue header action. The slot's `absolutePath` is republished
      // for the blank-space menu. The callback firing is the only proof this
      // build declares the slot; the grace timer turns silence into a notice.
      slots.inject('sidebar.right.tab.files.actions', () => {
        setTransferActionsSlotState('ready')
        return slots.register({
          name: 'sidebar.right.tab.files.actions',
          id: `${PANEL_ID}-transfers`,
          inject: () => ({ t: translate }),
        }, FilePanelTransferActions)
      })
      const transferActionsProbe = setTimeout(() => {
        if (transferActionsSlotState === 'pending') setTransferActionsSlotState('missing')
      }, 4000)

      // Document-preview Edit button. Unlike the Files slot, it receives the
      // Session-scoped `absolutePath` of one file (`ssh://` for remote, plain
      // for local), matching the routes' own two-worlds spelling. No probe:
      // many previewed files are legitimately non-editable.
      slots.inject('sidebar.right.tab.document.actions', () => slots.register({
        name: 'sidebar.right.tab.document.actions',
        id: `${PANEL_ID}-edit`,
        inject: () => ({
          t: translate,
          ctx,
          // Read at render time: a save updates `savedViewPreferences` without
          // waiting for the next polling round trip.
          fontSize: savedViewPreferences.editorFontSize,
          onFontSize: (size) => saveEditorFontSize(size),
        }),
      }, FileEditActionSlot))

      // Shadow both directory-picker holes (inject waits out late declarations
      // or replacements). Do NOT call `uiWorkspace.pickDirectory()` first: on
      // this deployment it needs a native capability while shadowing the working
      // in-app browser. Instead render the installed browse occupant, falling
      // back to the picker bridge; `localFlow` is per hole.
      const flowInject = (hole) => () => ({
        pick: makeLocalPicker(ctx),
        localFlow: () => resolveBrowseFlow(ctx, hole),
        // Whether the shipped occupant in this hole delegates to the composed
        // `directory.browser` factory (DSH >= 0.2.3). The component receives
        // the standard `renderFactorySlot` prop and can render that factory.
        forwarder: () => hasForwardingDirectoryFlow(ctx, hole),
        t: translate,
      })
      slots.inject('conversation.hero.workspace.directoryFlow', () => slots.inject('sidebar.workspaces.directoryFlow', function* () {
        yield slots.register({
          name: 'conversation.hero.workspace.directoryFlow',
          priority: FLOW_PRIORITY,
          inject: flowInject('conversation.hero.workspace.directoryFlow'),
        }, FlowSlot)
        yield slots.register({
          name: 'sidebar.workspaces.directoryFlow',
          priority: FLOW_PRIORITY,
          inject: flowInject('sidebar.workspaces.directoryFlow'),
        }, FlowSlot)
      }))

      // File views are installed in apply because the first click can beat a
      // lazy fetch; the chunk receives `slots` and the bound translator.
      void installFileView(slots)

      // Shadow each known official key (FORGE_TAB_KEYS) at lower priority: the
      // cell picks ours, which renders the official panel from the raw entry.
      // The title seat stays official. A keyed cell dispatches only a matching
      // key, so shadow both `0.2.x` and `0.3.0` keys. The disposer is stored at
      // module level so the component's fail-safe can also withdraw it.
      slots.inject('sidebar.right.pane.tab', () => {
        const disposers = []
        for (const key of FORGE_TAB_KEYS) {
          disposers.push(slots.register({
            name: 'sidebar.right.pane.tab',
            key,
            priority: FORGE_TAB_SHADOW_PRIORITY,
            inject: () => ({ ourT: translate, sshWorkspaceCtx: ctx, ourForgeKey: key }),
          }, ForgeTabWithHistory))
        }
        forgeTabShadowDisposers = disposers
        return () => {
          if (forgeTabShadowDisposers === disposers) forgeTabShadowDisposers = null
          for (const dispose of disposers) dispose()
        }
      })

      // Diagnostic hook, deliberately tiny: the two decisions this plugin has
      // to make synchronously (claim a tree click, dim a host-off row) leave no
      // event behind, so a browser console is the only place they can be read.
      // Remove once the "does nothing" reports are settled.
      globalThis.__sshwspProbe = () => ({
        preferences: { ...savedViewPreferences },
        slotReady: fileView !== undefined,
        preview: fileView?.probe(),
        lastClick: lastPreviewDecision,
        marks: globalThis.__sshwspMarks?.(),
      })

      // Cordis unmounts a plugin by calling the disposer `apply` returns. The
      // document-level gesture listeners are not owned by any ctx.effect, so
      // without this they would outlive the materialization that installed
      // them and every later one would stack on top.
      return () => {
        clearTimeout(transferActionsProbe)
        sessionCatchUp.stop()
        detachBridges()
        detachTriggerRects()
        detachMarks?.()
        fileView?.release()
      }
    }

    // The chunks reach back through these. `require('<plugin id>')` from a chunk
    // returns this object (tests/client-chunk-smoke.mjs), so every name a chunk
    // destructures has to be listed here — a missing one is a ReferenceError at
    // the moment a user opens a dialog, not at load.
    Object.assign(exports, {
      API,
      // ...and the viewing-preference half: the panel chunk publishes each
      // saved value through `applyPreferences` so the click bridge (which must
      // decide synchronously) sees it without a reload.
      applyPreferences,
      noteServerCompatibility,
      pickerShowsFiles,
      filePreviewDecision,
    viewerOf,
      CloseIcon,
      FolderIcon,
      // Glyphs borrowed by chunks. Every borrowed name must be listed here;
      // tests/client-deps-smoke.mjs enforces completeness.
      FileIcon,
      GitHubIcon,
      ExternalLinkIcon,
      PauseIcon,
      PlayIcon,
      capabilityNotes,
      backdropDismiss,
      modalLayer,
      useDialogA11y,
      PATH_PREVIEW_DEBOUNCE_MS,
      draftDirectoryTarget,
      narrowDirectoryEntries,
      sortPickerEntries,
      childDirectoryPath,
      directoryPath,
      directoryDraft,
      usePathDraftPreview,
      // ...and the picker's listing cap, which is a constant both halves read.
      BROWSE_LIST_LIMIT,
      // ...these are for the change-request history chunk.
      fetchJson,
      // ...and this one is for the file editor chunk: a status-aware request,
      // because a 409 is a state to recover from rather than an error to show.
      requestJson,
      ChevronIcon,
      RefreshIcon,
      // ...and these are for the transfer-queue chunk.
      DownloadIcon,
      TransferProgressIcon,
      UploadIcon,
      cancelTransferQueueItem,
      clearFinishedTransfers,
      formatBytes,
      orderedTransferQueueItems,
      pauseTransferQueueItem,
      queueItemPercent,
      resumeTransferQueueItem,
      retryTransferQueueItem,
      transferQueueIsTerminal,
      truncateTransferName,
      useTransferQueue,
      // ...and these are for the panel chunk: route table, dialogs, queue entry,
      // and mark repaint after status polls. HostCard lives in that chunk.
      fetchReportText,
      RemoteMarkIcon,
      DialogSlot,
      HostEditor,
      DirectoryBrowser,
      HostPowerDialog,
      ReportDialog,
      notifyUser,
      toastError,
      useTransferActionsSlot,
      syncRemoteWorkspaceMarks,
      refreshRemoteWorkspaceMarks,
      // ...and the three names the marks chunk itself borrows. They stayed here
      // because the composer bridge reads them too.
      REMOTE_MARK_VIEWBOX,
      TREE_ROW_SELECTOR,
      rowReferenceKind,
      // The marks chunk also repairs the path it dresses: a Host surface may
      // render a spelling joined to the Session directory (see
      // `unfoldRemoteSpelling`), and the label must not repeat the prefix.
      unfoldRemoteSpelling,
      // ...and these are for the add-workspace chunk.
      ArrowLeftIcon,
      GlobeIcon,
      useMenuKeyboard,
      FLOW_MENU_WIDTH_ROOMY,
      flowMenuPosition,
      // ...and these are the locale helpers. `client.panel.js` renders an age
      // and a freshness line with them; the dictionaries themselves are not
      // handed out, because nothing outside `apply` should be reading a table.
      relativeTimeText,
      provenanceText,
      // Exported for contract tests: category parity with the agent tool card.
      transferVerificationNote,
    })

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
