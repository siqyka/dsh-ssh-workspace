import {
  API,
  ChevronIcon,
  CloseIcon,
  formatBytes,
  modalLayer,
  requestJson,
} from '@shiqyka/dsh-ssh-workspace'
import * as React from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import {
  EDITOR_FONT_MAX,
  EDITOR_FONT_MIN,
  FIND_MATCH_CAP,
  expectedTokens,
  findMatches,
  fontSizeOf,
  gutterNumbers,
  gutterWidth,
  indentFor,
  insertAtCaret,
  isDirty,
  lineColTarget,
  lineCountCached,
  lineHeightFor,
  lineIndexOf,
  loadEditorEngine,
  movedTokenOnly,
  readWrap,
  revealScrollTop,
  stepMatchIndex,
  takePreload,
  useSelfCorrectingOffset,
  writeWrap,
} from './core.js'
import {
  HighlightLayer,
  highlightEnabled,
  languageOfPath,
} from './highlight.js'
import {
  openTabs,
  panelOwners,
} from './tab-store.js'
import {
  baseNameOf,
} from './pager.js'

export {
  FileEditorPanel,
  revealLineLocation,
}

/**
 * Reveal a 1-based `{ line, col }` target in whichever editor is mounted.
 * The engine selects and centres the line; the textarea fallback selects it
 * and scrolls it into the upper third, or focuses the caret when wrapping
 * (wrapped rows have no fixed pitch to do arithmetic on).
 *
 * @returns {boolean} whether an editor accepted the target.
 */
function revealLineLocation ({ view, textarea, text, location, lineHeight, wrap, findRef }) {
  const target = lineColTarget(text, location?.line, location?.col)
  if (target === null) return false
  if (view !== null && view !== undefined && typeof view.reveal === 'function') {
    view.reveal(target.start, target.end)
    return true
  }
  if (textarea === null || textarea === undefined) return false
  textarea.setSelectionRange?.(target.start, target.end)
  if (wrap !== true) {
    textarea.scrollTop = revealScrollTop(target.line - 1, textarea.clientHeight, lineHeight)
    return true
  }
  // Mirror revealMatch: focusing the area lets the browser scroll the caret
  // into view, then focus returns to the find box when it owns it.
  if (typeof textarea.focus === 'function') {
    textarea.focus()
    const scrolled = textarea.scrollTop
    findRef?.current?.focus?.()
    textarea.scrollTop = scrolled
  }
  return true
}

function FileEditorPanel ({ path: requestedPath, sessionId, t, rect, onClose, onSaved, onDirtyChange, surface = 'preview', inline = false, location, fontSize: fontSizeProp, onFontSize }) {
  // File shown; `requestedPath` only seeds it, then the tab strip decides.
  const [target, setTarget] = React.useState(requestedPath)
  const [tabPaths, setTabPaths] = React.useState(() => openTabs.list(sessionId))
  const [state, setState] = React.useState({
    phase: 'loading',
    // Reset path so switching `target` does not mirror the old tab's state.
    path: '',
    text: '',
    baseText: '',
    baseVersion: '',
    baseRevision: '',
    eol: 'LF',
    // `auto` keeps the disk's ending; explicit choices are what the next save writes.
    eolPolicy: 'auto',
    bom: false,
    truncated: false,
    size: 0,
    error: '',
  })
  const [saving, setSaving] = React.useState(false)
  const [conflict, setConflict] = React.useState(null)
  const [confirmOverwrite, setConfirmOverwrite] = React.useState(false)
  const [notice, setNotice] = React.useState('')
  const [wrap, setWrap] = React.useState(readWrap)
  // Host preference mirrored locally for immediate paint; the text draft is
  // separate so a half-typed number is not clamped mid-keystroke.
  const [fontSize, setFontSize] = React.useState(() => fontSizeOf(fontSizeProp))
  const [fontSizeText, setFontSizeText] = React.useState(() => String(fontSizeOf(fontSizeProp)))
  React.useEffect(() => {
    const next = fontSizeOf(fontSizeProp)
    setFontSize(next)
    setFontSizeText(String(next))
  }, [fontSizeProp])
  const lineHeight = lineHeightFor(fontSize)
  // IME composition needs the textarea's own glyphs back until it commits.
  const [composing, setComposing] = React.useState(false)
  const [requestToken, setRequestToken] = React.useState(0)
  // `index: -1` means the query changed and nothing is selected yet.
  const [find, setFind] = React.useState({ open: false, query: '', caseSensitive: false, index: -1 })
  const findRef = React.useRef(null)
  const textareaRef = React.useRef(null)
  const gutterRef = React.useRef(null)
  const panelRef = React.useRef(null)
  // CodeMirror engine once its chunk arrives; `null` is the textarea editor
  // (before load or after failure), not an error.
  const [engineModule, setEngineModule] = React.useState(null)
  const cmHostRef = React.useRef(null)
  const viewRef = React.useRef(null)
  // Text the engine currently holds, so reloads can push a buffer without
  // echoing the user's own keystrokes back.
  const cmTextRef = React.useRef('')
  // Engine is created once; handlers go through a ref to see current state.
  const handlersRef = React.useRef({})
  const stateRef = React.useRef(state)
  stateRef.current = state
  const wrapRef = React.useRef(wrap)
  wrapRef.current = wrap
  // Measured correction for transformed ancestors; inline panels are laid
  // out by their parent so `null` disables the hook (still called each render).
  const offset = useSelfCorrectingOffset(panelRef, inline ? null : rect)

  const eolDirty = state.phase === 'ready' && state.eolPolicy !== 'auto' && state.eolPolicy !== state.eol
  const dirty = state.phase === 'ready' && (isDirty(state.text, state.baseText) || eolDirty)
  const busy = saving
  const language = React.useMemo(() => languageOfPath(target), [target])
  // Resolved once per render so textarea and layer agree on who paints.
  const highlighting = highlightEnabled({
    phase: state.phase,
    language,
    wrap,
    composing,
    length: state.text.length,
  })

  /**
   * Close without silently discarding typing. No modal confirm here: the
   * panel already sits where the file was; dirty work is guarded by this
   * prompt instead.
   */
  const close = React.useCallback(() => {
    if (busy) return
    if (dirty && typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (window.confirm(t('edit.unsavedPrompt')) !== true) return
    }
    onClose?.()
  }, [busy, dirty, onClose, t])

  // Follow the strip from outside (another panel's tab close) as well as
  // its own clicks, by reading the list from the store.
  React.useEffect(
    () => openTabs.subscribe(sessionId, () => setTabPaths(openTabs.list(sessionId))),
    [sessionId],
  )

  React.useEffect(() => {
    // One panel per (session, surface); inline panels also key by path so
    // opening another tab does not close the one being left.
    const ownerKey = `${sessionId}\u0000${surface}${inline ? `\u0000${requestedPath}` : ''}`
    const handle = { close: () => onClose?.() }
    const previous = panelOwners.get(ownerKey)
    panelOwners.set(ownerKey, handle)
    if (previous !== undefined && previous !== handle) previous.close()
    return () => {
      if (panelOwners.get(ownerKey) === handle) panelOwners.delete(ownerKey)
    }
  }, [sessionId, surface, onClose, inline, requestedPath])

  // A file opened while this panel is up: add it and bring it to the front.
  React.useEffect(() => {
    if (sessionId === '' || requestedPath === '') return
    openTabs.open(sessionId, requestedPath)
    setTabPaths(openTabs.list(sessionId))
    setTarget(requestedPath)
    setState(current => (current.path === requestedPath
      ? current
      : { ...current, phase: 'loading', path: requestedPath, error: '' }))
  }, [requestedPath, sessionId])

  /**
   * Sync the active buffer into the store; called on every state change
   * and before tab switches because a click can precede React's flush.
   */
  const rememberActive = React.useCallback(() => {
    const current = stateRef.current
    if (current.phase !== 'ready' || current.path !== target || target === '') return
    // A pending line-ending conversion is unsaved work even with untouched
    // text; do not drop it here.
    const eolPending = current.eolPolicy !== 'auto' && current.eolPolicy !== current.eol
    if (current.text === current.baseText && !eolPending) {
      openTabs.remember(sessionId, target, null)
      return
    }
    openTabs.remember(sessionId, target, {
      text: current.text,
      baseText: current.baseText,
      baseVersion: current.baseVersion,
      baseRevision: current.baseRevision,
      eol: current.eol,
      eolPolicy: current.eolPolicy,
      bom: current.bom,
      truncated: current.truncated,
      size: current.size,
    })
  }, [sessionId, target])

  React.useEffect(() => {
    rememberActive()
  }, [state, rememberActive])

  /**
   * Paths of dirty tabs: the active tab answers from `state` (it may be a
   * keystroke ahead), others from their drafts (a draft exists only while
   * dirty).
   */
  const dirtyPaths = React.useMemo(() => {
    const paths = new Set()
    for (const tabPath of tabPaths) {
      const dirtyHere = tabPath === target ? dirty : openTabs.draft(sessionId, tabPath) !== null
      if (dirtyHere) paths.add(tabPath)
    }
    return paths
  }, [tabPaths, target, dirty, sessionId])

  // Publish this file's unsaved state so the conversation host's ×/Esc can
  // run the same guard; per file, since tabs are separate views and only
  // inline panels need it.
  React.useEffect(() => {
    if (typeof onDirtyChange !== 'function') return undefined
    onDirtyChange(dirtyPaths.has(target))
    return () => onDirtyChange(false)
  }, [dirtyPaths, onDirtyChange, target])

  // Any tab's draft counts as unsaved work for the strip, not only the
  // active buffer's.
  React.useEffect(() => {
    if (dirtyPaths.size === 0) return undefined
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
    const guard = (event) => {
      event.preventDefault()
      event.returnValue = ''
      return ''
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [dirtyPaths])

  const activateTab = React.useCallback((nextPath) => {
    if (nextPath === target) return
    // Refuse tab switches while a save is in flight: its reply is keyed to
    // the tab it started in.
    if (busy) return
    rememberActive()
    openTabs.activate(sessionId, nextPath)
    setTarget(nextPath)
    setState(current => ({ ...current, phase: 'loading', path: nextPath, error: '' }))
    setConflict(null)
    setConfirmOverwrite(false)
    setNotice('')
    setFind(current => ({ ...current, open: false, index: -1 }))
  }, [busy, rememberActive, sessionId, target])

  const closeTab = React.useCallback((closedPath) => {
    if (busy) return
    const isDirty = closedPath === target ? dirty : openTabs.draft(sessionId, closedPath) !== null
    if (isDirty && typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (window.confirm(t('edit.unsavedPrompt')) !== true) return
    }
    // Capture the active buffer before closing; the store drops its draft.
    if (closedPath === target) rememberActive()
    const nextPath = openTabs.close(sessionId, closedPath)
    // Closing the last tab closes the panel.
    if (nextPath === '') {
      onClose?.()
      return
    }
    // Closing a tab behind the visible one must not reload the active buffer.
    if (closedPath !== target) return
    setTarget(nextPath)
    setState(current => ({ ...current, phase: 'loading', path: nextPath, error: '' }))
    setConflict(null)
    setConfirmOverwrite(false)
    setNotice('')
  }, [busy, dirty, onClose, rememberActive, sessionId, t, target])

  /**
   * Warn before a page unload would discard unsaved text. Bound to `dirty`
   * only so a clean listener never blocks refresh; both `preventDefault()`
   * and `returnValue` are set because browsers need one or the other, and
   * no browser shows the message text.
   */

  // Escape closes and Ctrl/Cmd+S saves only while focus is inside the
  // panel; a global listener would steal Escape from composer or dialogs.
  React.useEffect(() => {
    const node = panelRef.current
    if (node === null) return undefined
    // Focus the editor once it mounts (the engine arrives a render later),
    // hence `engineModule` in the deps.
    const timer = setTimeout(() => {
      const engine = viewRef.current
      if (engine !== null) engine.focus()
      else textareaRef.current?.focus?.()
    }, 0)
    return () => clearTimeout(timer)
  }, [state.phase, engineModule])

  // One load path, driven by `requestToken`, shared by reload and conflict-reload.
  React.useEffect(() => {
    if (target === '') return undefined
    // A stored draft wins over re-reading the file, so switching back keeps
    // unsaved text; only reload clears the draft first.
    const draft = openTabs.draft(sessionId, target)
    if (draft !== null) {
      // Restore draft text, tokens and EOL choice; older drafts default to auto.
      setState({ phase: 'ready', path: target, ...draft, eolPolicy: draft.eolPolicy ?? 'auto' })
      return undefined
    }
    // Start from the body the probe already returned (with its tokens),
    // saving the read the click would otherwise pay for.
    const preloaded = takePreload(sessionId, target)
    if (preloaded !== null) {
      setState({
        phase: 'ready',
        path: target,
        text: preloaded.text,
        baseText: preloaded.text,
        baseVersion: String(preloaded.version ?? ''),
        baseRevision: String(preloaded.revision ?? ''),
        eol: typeof preloaded.eol === 'string' ? preloaded.eol : 'LF',
        eolPolicy: 'auto',
        bom: preloaded.bom === true,
        truncated: false,
        size: Number(preloaded.size ?? 0),
        error: '',
      })
      return undefined
    }
    const controller = new AbortController()
    setState(current => ({ ...current, phase: 'loading', error: '' }))
    const query = new URLSearchParams({ sessionId, path: target })
    requestJson(`${API.readText}?${query.toString()}`, { signal: controller.signal }).then(
      (reply) => {
        if (controller.signal.aborted) return
        if (!reply.ok || reply.data?.ok !== true) {
          setState(current => ({
            ...current,
            phase: 'failed',
            error: typeof reply.data?.error === 'string' ? reply.data.error : `HTTP ${reply.status}`,
          }))
          return
        }
        const text = typeof reply.data.text === 'string' ? reply.data.text : ''
        setState({
          phase: 'ready',
          path: target,
          text,
          baseText: text,
          baseVersion: String(reply.data.version ?? ''),
          baseRevision: String(reply.data.revision ?? ''),
          eol: typeof reply.data.eol === 'string' ? reply.data.eol : 'LF',
          eolPolicy: 'auto',
          bom: reply.data.bom === true,
          truncated: reply.data.truncated === true,
          size: Number(reply.data.size ?? 0),
          error: '',
        })
      },
      (error) => {
        if (controller.signal.aborted) return
        setState(current => ({
          ...current,
          phase: 'failed',
          error: error instanceof Error ? error.message : String(error),
        }))
      },
    )
    return () => controller.abort()
  }, [sessionId, target, requestToken])

  // Fetch the engine only once the buffer is on screen: not before the read
  // (cancelled opens would pay 750 KiB) or in its tick (text would wait
  // behind the parser).
  React.useEffect(() => {
    if (state.phase !== 'ready' || engineModule !== null) return undefined
    let alive = true
    loadEditorEngine().then((engine) => {
      if (alive && engine !== null) setEngineModule(engine)
    })
    return () => { alive = false }
  }, [state.phase, engineModule])

  // Create the view only after the host element renders (`engineModule`
  // non-null), so it never races the element it mounts into.
  React.useEffect(() => {
    const host = cmHostRef.current
    if (engineModule === null || host === null || state.phase !== 'ready') return undefined
    const engine = engineModule.createEditorEngine({
      parent: host,
      doc: stateRef.current.text,
      language: languageOfPath(target),
      indent: indentFor(target),
      path: target,
      wrap: wrapRef.current === true,
      onChange: (text) => {
        cmTextRef.current = text
        setNotice('')
        setState(current => (current.text === text ? current : { ...current, text }))
      },
      // Read via refs: the engine outlives this render and its state closures.
      onSave: () => handlersRef.current.save?.(),
      onFind: () => handlersRef.current.openFind?.(),
      onEscape: () => handlersRef.current.escape?.(),
    })
    viewRef.current = engine
    cmTextRef.current = stateRef.current.text
    engine.focus()
    return () => {
      engine.destroy()
      viewRef.current = null
    }
  }, [engineModule, target, state.phase])

  // Reveal the open target once the buffer is on screen. Declared AFTER the
  // engine-creation effect so React has already assigned `viewRef.current`
  // when both run for the same commit. `state.text` is deliberately NOT a
  // dependency: every keystroke would otherwise yank the selection and the
  // scroll back to the opened line; the live text is read via the state ref.
  // `engineModule` re-runs it when CodeMirror replaces the textarea fallback.
  React.useEffect(() => {
    if (state.phase !== 'ready' || target !== requestedPath) return
    if (!Number.isInteger(location?.line) || location.line < 1) return
    revealLineLocation({
      view: viewRef.current,
      textarea: textareaRef.current,
      text: stateRef.current.text,
      location,
      lineHeight,
      wrap: wrapRef.current === true,
      findRef,
    })
  }, [location?.revision, state.phase, target, engineModule, lineHeight])

  // Push external buffers (load, reload, conflict reload) into the engine,
  // comparing against `cmTextRef` so keystrokes are not re-dispatched and
  // the caret does not jump.
  React.useEffect(() => {
    const engine = viewRef.current
    if (engine === null || state.text === cmTextRef.current) return
    cmTextRef.current = state.text
    engine.setValue(state.text)
  }, [state.text])

  // Wrapping is a view preference, not a document change.
  React.useEffect(() => {
    viewRef.current?.setWrap?.(wrap === true)
  }, [wrap])

  // Gutter scrolls with the text; two scroll ports would desynchronise.
  const syncScroll = React.useCallback(() => {
    const area = textareaRef.current
    const gutter = gutterRef.current
    if (area === null || gutter === null) return
    gutter.scrollTop = area.scrollTop
  }, [])

  // Recomputed from the text so a stale match list cannot span a keystroke.
  const found = React.useMemo(
    () => (state.phase === 'ready'
      ? findMatches(state.text, find.query, { caseSensitive: find.caseSensitive })
      : { matches: [], capped: false }),
    [state.phase, state.text, find.query, find.caseSensitive],
  )

  /**
   * Select one match and scroll it into view. Selection highlights it; the
   * scroll uses arithmetic only with wrapping off, otherwise focuses the
   * area to let the browser scroll the caret, then returns focus to the
   * query box so Enter keeps stepping.
   */
  const revealMatch = React.useCallback((match) => {
    if (match === undefined) return
    const engine = viewRef.current
    if (engine !== null) {
      // CodeMirror owns scrolling and centres the match either way.
      engine.reveal(match.start, match.end)
      return
    }
    const area = textareaRef.current
    if (area === null) return
    area.setSelectionRange(match.start, match.end)
    if (wrap !== true) {
      const line = lineIndexOf(state.text, match.start)
      area.scrollTop = revealScrollTop(line, area.clientHeight, lineHeight)
      return
    }
    if (typeof area.focus === 'function') {
      area.focus()
      const scrolled = area.scrollTop
      findRef.current?.focus?.()
      area.scrollTop = scrolled
    }
  }, [state.text, wrap, lineHeight])

  // Reveal the first match as the query is typed, from the handler rather
  // than an effect: an effect would also fire on text edits and yank the caret.
  const revealFirstOf = React.useCallback((query, caseSensitive) => {
    const next = findMatches(state.text, query, { caseSensitive })
    const first = next.matches[0]
    if (first !== undefined) revealMatch(first)
    return first === undefined ? -1 : 0
  }, [state.text, revealMatch])

  const changeQuery = React.useCallback((value) => {
    setFind(current => ({
      ...current,
      query: value,
      index: revealFirstOf(value, current.caseSensitive),
    }))
  }, [revealFirstOf])

  const toggleFindCase = React.useCallback(() => {
    setFind(current => ({
      ...current,
      caseSensitive: current.caseSensitive !== true,
      index: revealFirstOf(current.query, current.caseSensitive !== true),
    }))
  }, [revealFirstOf])

  /**
   * Open the find bar, seeded from the selected text (single-line only)
   * so Ctrl+F again searches the selection.
   */
  const openFind = React.useCallback(() => {
    const area = textareaRef.current
    const engine = viewRef.current
    const chosen = engine !== null
      ? engine.selectionText()
      : (area !== null && area.selectionEnd > area.selectionStart
        ? state.text.slice(area.selectionStart, area.selectionEnd)
        : '')
    const seed = chosen !== '' && !chosen.includes('\n') ? chosen : find.query
    setFind(current => ({
      ...current,
      open: true,
      query: seed,
      index: seed === '' || seed === find.query ? current.index : revealFirstOf(seed, current.caseSensitive),
    }))
  }, [state.text, find.query, revealFirstOf])

  const closeFind = React.useCallback(() => {
    // Collapse the selection to its end after a find: leaving it selected
    // would make the next typed character replace the match.
    const area = textareaRef.current
    const engine = viewRef.current
    if (engine !== null) engine.collapseSelection()
    else if (area !== null) area.setSelectionRange(area.selectionEnd, area.selectionEnd)
    setFind(current => ({ ...current, open: false, index: -1 }))
    if (engine !== null) engine.focus()
    else area?.focus?.()
  }, [])

  const stepFind = React.useCallback((direction) => {
    const index = stepMatchIndex(found.matches.length, find.index, direction)
    const match = found.matches[index]
    if (match !== undefined) revealMatch(match)
    setFind(current => ({ ...current, index }))
  }, [find.index, found.matches, revealMatch])

  // Focus and select the query box when the bar opens.
  React.useEffect(() => {
    if (find.open !== true) return
    findRef.current?.focus?.()
    findRef.current?.select?.()
  }, [find.open])

  const onFindKeyDown = React.useCallback((event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeFind()
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      stepFind(event.shiftKey ? -1 : 1)
    }
  }, [closeFind, stepFind])

  /**
   * Save the buffer. `overwrite` is the only post-conflict write path and
   * still re-reads current tokens first, so every save stays conditional.
   */
  const save = React.useCallback(async ({ overwrite = false } = {}) => {
    if (state.phase !== 'ready' || saving) return
    if (state.truncated) return
    // Pin the save to this file: the panel may switch tabs while the request
    // is in flight, and the reply must not land in another tab.
    const savingPath = target
    const sent = state.text
    setSaving(true)
    setNotice('')
    // Reads the live "which tab is on screen" answer after an await.
    const stillActive = () => stateRef.current.path === savingPath
    try {
      let tokens = expectedTokens({ version: state.baseVersion, revision: state.baseRevision })
      if (overwrite) {
        // Re-read tokens even after "your version wins": a second change
        // since the 409 is refused like any other conflict.
        const query = new URLSearchParams({ sessionId, path: target })
        const fresh = await requestJson(`${API.readText}?${query.toString()}`)
        if (!fresh.ok || fresh.data?.ok !== true) {
          if (stillActive()) setNotice(typeof fresh.data?.error === 'string' ? fresh.data.error : t('edit.failed'))
          return
        }
        tokens = expectedTokens({ version: String(fresh.data.version ?? ''), revision: String(fresh.data.revision ?? '') })
      }
      // At most two attempts: the second only when the refusal proved the
      // bytes match but the token moved. A second refusal is a real conflict.
      let reply
      for (let attempt = 1; ; attempt += 1) {
        reply = await requestJson(API.writeText, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            path: target,
            text: sent,
            // `auto` keeps the file's current ending; explicit EOL converts.
            eol: state.eolPolicy === 'auto' ? 'auto' : state.eolPolicy,
            bom: state.bom,
            expected: tokens,
          }),
        })
        if (reply.status !== 409 || attempt > 1) break
        const current = reply.data?.current
        if (!movedTokenOnly(current, tokens.revision)) break
        // Token-only move: adopt the new token and save immediately.
        tokens = expectedTokens({
          version: String(current.version ?? ''),
          revision: String(current.revision ?? ''),
        })
      }
      if (reply.status === 409) {
        if (!stillActive()) return
        setConflict({
          version: String(reply.data?.current?.version ?? ''),
          revision: String(reply.data?.current?.revision ?? ''),
        })
        return
      }
      if (!reply.ok || reply.data?.ok !== true) {
        if (stillActive()) {
          setNotice(typeof reply.data?.error === 'string' ? reply.data.error : `${t('edit.saveFailed')} (HTTP ${reply.status})`)
        }
        return
      }
      // The save landed on a tab that is no longer active: rebase its draft
      // on the tokens this save produced instead of clearing it.
      if (!stillActive()) {
        const draft = openTabs.draft(sessionId, savingPath)
        if (draft !== null && draft.text !== sent) {
          openTabs.remember(sessionId, savingPath, {
            ...draft,
            baseText: sent,
            baseVersion: String(reply.data.version ?? ''),
            baseRevision: String(reply.data.revision ?? ''),
            eol: typeof reply.data.eol === 'string' ? reply.data.eol : draft.eol,
            eolPolicy: 'auto',
          })
        } else {
          openTabs.remember(sessionId, savingPath, null)
        }
        onSaved?.(reply.data)
        return
      }
      setConflict(null)
      setConfirmOverwrite(false)
      // Advance only the baseline so text typed during the request survives.
      setState(current => ({
        ...current,
        baseText: sent,
        baseVersion: String(reply.data.version ?? ''),
        baseRevision: String(reply.data.revision ?? ''),
        // Adopt the ending the server actually wrote after auto resolution.
        eol: typeof reply.data.eol === 'string' ? reply.data.eol : current.eol,
        eolPolicy: 'auto',
      }))
      setNotice(t('edit.saved'))
      onSaved?.(reply.data)
    } catch (error) {
      if (stillActive()) {
        setNotice(`${t('edit.saveFailed')}: ${error instanceof Error ? error.message : String(error)}`)
      }
    } finally {
      setSaving(false)
    }
  }, [state, saving, sessionId, target, t, onSaved])

  const reload = React.useCallback(() => {
    setConflict(null)
    setConfirmOverwrite(false)
    setNotice('')
    // Reload clears the draft so the disk copy is shown.
    openTabs.remember(sessionId, target, null)
    setRequestToken(value => value + 1)
  }, [sessionId, target])

  /**
   * Textarea keys: Tab, Shift+Tab, Ctrl/Cmd+F, Ctrl/Cmd+S and Escape; the
   * rest stay with the browser. The listener is scoped to the panel, not
   * document, so composer or dialogs keep their own Escape.
   */
  /**
   * Close the find bar first, then the panel: one layer per Escape press.
   */
  const handleEscape = React.useCallback(() => {
    if (find.open === true) closeFind()
    else close()
  }, [find.open, closeFind, close])

  const onTextareaKeyDown = React.useCallback((event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      handleEscape()
      return
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && (event.key === 'f' || event.key === 'F')) {
      // The browser's find cannot act on this buffer and would match the page.
      event.preventDefault()
      openFind()
      return
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && (event.key === 's' || event.key === 'S')) {
      event.preventDefault()
      void save()
      return
    }
    if (event.key !== 'Tab') return
    event.preventDefault()
    const area = event.currentTarget
    const indent = indentFor(target)
    if (event.shiftKey) {
      // Un-indent removes at most one indent unit from line start; fewer
      // spaces or a tab are left alone rather than half-removed.
      const value = area.value
      const caret = area.selectionStart
      const lineStart = value.lastIndexOf('\n', Math.max(0, caret - 1)) + 1
      let remove = 0
      while (remove < indent.length && value.charAt(lineStart + remove) === ' ') remove += 1
      if (remove === 0) return
      area.setSelectionRange(lineStart, lineStart + remove)
      if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
        const ran = document.execCommand('delete')
        if (ran === true) {
          setState(current => ({ ...current, text: area.value }))
          return
        }
      }
      const next = `${value.slice(0, lineStart)}${value.slice(lineStart + remove)}`
      setState(current => ({ ...current, text: next }))
      return
    }
    // `insertAtCaret` runs the browser's own command so the insert joins
    // undo history; read the DOM value back so caret stays consistent.
    const spliced = insertAtCaret(area, indent)
    setState(current => ({ ...current, text: spliced === undefined ? area.value : spliced }))
  }, [handleEscape, save, target])

  const onChange = React.useCallback((event) => {
    const value = event.target.value
    setState(current => ({ ...current, text: value }))
    setNotice('')
  }, [])

  const toggleWrap = React.useCallback(() => {
    setWrap((current) => {
      const next = current !== true
      writeWrap(next)
      return next
    })
  }, [])

  const changeFontSize = React.useCallback(async (value) => {
    const next = fontSizeOf(value)
    const previous = fontSize
    // Paint immediately; the host store round trip must not lag the field.
    setFontSize(next)
    setFontSizeText(String(next))
    if (typeof onFontSize !== 'function') return
    try {
      const stored = await onFontSize(next)
      // The server's normalized value is authoritative; roll back a
      // rejected or clamped value rather than showing it.
      if (stored === null) {
        setFontSize(previous)
        setFontSizeText(String(previous))
      } else if (stored !== undefined) {
        setFontSize(fontSizeOf(stored))
        setFontSizeText(String(fontSizeOf(stored)))
      }
    } catch {
      setFontSize(previous)
      setFontSizeText(String(previous))
    }
  }, [fontSize, onFontSize])

  // Keep raw typing until a whole in-range pixel is entered; normalize on blur.
  const typeFontSize = React.useCallback((raw) => {
    const text = String(raw ?? '')
    setFontSizeText(text)
    const size = Number(text)
    if (text !== '' && Number.isInteger(size) && size >= EDITOR_FONT_MIN && size <= EDITOR_FONT_MAX) {
      void changeFontSize(size)
    }
  }, [changeFontSize])
  const commitFontSize = React.useCallback(() => {
    const next = fontSizeOf(fontSizeText)
    setFontSizeText(String(next))
    if (next !== fontSize) void changeFontSize(next)
  }, [fontSize, fontSizeText, changeFontSize])

  // Engine reads handlers through the ref so it calls this render's closures.
  handlersRef.current = { save, openFind, closeFind, escape: handleEscape }

  const name = baseNameOf(target)
  // Inline, the panel is the file's view; show the full path since tabs
  // may share a basename.
  const title = inline ? target : t('edit.title', { name })

  // Counter derived from the held index, not recounted from selection.
  const findTotal = found.capped ? `${FIND_MATCH_CAP}+` : String(found.matches.length)
  const findLabel = find.query === ''
    ? ''
    : found.matches.length === 0
      ? t('edit.findNone')
      : t('edit.findCount', { current: (find.index < 0 ? 0 : find.index) + 1, total: findTotal })

  const findBar = find.open !== true || state.phase !== 'ready'
    ? null
    : jsxs('div', { className: 'sshwsp-editor-find', children: [
      jsx('input', {
        ref: findRef,
        className: 'sshwsp-editor-find-input',
        type: 'search',
        value: find.query,
        placeholder: t('edit.findHint'),
        'aria-label': t('edit.find'),
        onChange: (event) => changeQuery(event.target.value),
        onKeyDown: onFindKeyDown,
      }),
      jsx('span', {
        className: 'sshwsp-editor-find-count',
        'aria-live': 'polite',
        children: findLabel,
      }),
      jsx('button', {
        type: 'button',
        className: 'sshwsp-btn sshwsp-editor-find-case',
        'aria-pressed': find.caseSensitive ? 'true' : 'false',
        title: t('edit.findCase'),
        onClick: toggleFindCase,
        children: 'Aa',
      }),
      jsx('button', {
        type: 'button',
        className: 'sshwsp-icon-btn',
        title: t('edit.findPrev'),
        'aria-label': t('edit.findPrev'),
        onClick: () => stepFind(-1),
        // Rotate the icon: a text arrow beside plugin glyphs looks broken.
        children: jsx(ChevronIcon, { style: { transform: 'rotate(180deg)' } }),
      }),
      jsx('button', {
        type: 'button',
        className: 'sshwsp-icon-btn',
        title: t('edit.findNext'),
        'aria-label': t('edit.findNext'),
        onClick: () => stepFind(1),
        children: jsx(ChevronIcon, {}),
      }),
      jsx('button', {
        type: 'button',
        className: 'sshwsp-icon-btn',
        title: t('edit.findClose'),
        'aria-label': t('edit.findClose'),
        onClick: closeFind,
        children: jsx(CloseIcon, {}),
      }),
    ]})

  let body
  if (state.phase === 'loading') {
    body = jsx('div', { className: 'sshwsp-editor-state', children: t('edit.loading') })
  } else if (state.phase === 'failed') {
    body = jsxs('div', { className: 'sshwsp-editor-state sshwsp-editor-state-error', children: [
      jsx('p', { children: t('edit.failed') }),
      jsx('p', { className: 'sshwsp-editor-detail', children: state.error }),
      jsx('button', { type: 'button', className: 'sshwsp-btn', onClick: reload, children: t('edit.reload') }),
    ]})
  } else {
    body = jsxs('div', { className: 'sshwsp-editor-body', children: [
      state.truncated
        ? jsx('p', { className: 'sshwsp-editor-warn', children: t('edit.truncated', { size: formatBytes(state.size) }) })
        : null,
      jsxs('div', { className: 'sshwsp-editor-code', children: [
        // Two editors, one buffer: CodeMirror when loaded, else the pinned
        // textarea fallback (also the pre-upgrade surface).
        engineModule !== null
          ? jsx('div', { className: 'sshwsp-editor-cm', ref: cmHostRef })
          : [
            jsx('pre', {
              className: 'sshwsp-editor-gutter',
              ref: gutterRef,
              'aria-hidden': 'true',
              style: { width: `${gutterWidth(lineCountCached(state.text))}ch` },
              children: gutterNumbers(lineCountCached(state.text)).join('\n'),
            }),
            // Absolutely positioned overlay inside the textarea's box wrapper.
            jsxs('div', {
              className: 'sshwsp-editor-area-box' + (highlighting ? ' sshwsp-editor-area-box-hl' : ''),
              children: [
                highlighting
                  ? jsx(HighlightLayer, { text: state.text, language, areaRef: textareaRef, lineHeight })
                  : null,
                jsx('textarea', {
                  ref: textareaRef,
                  className: 'sshwsp-editor-area' + (wrap ? ' sshwsp-editor-area-wrap' : ''),
                  value: state.text,
                  spellCheck: false,
                  autoComplete: 'off',
                  autoCorrect: 'off',
                  autoCapitalize: 'off',
                  wrap: wrap ? 'soft' : 'off',
                  'aria-label': title,
                  onChange,
                  onKeyDown: onTextareaKeyDown,
                  onScroll: syncScroll,
                  onCompositionStart: () => setComposing(true),
                  onCompositionEnd: () => setComposing(false),
                }),
              ],
            }),
          ],
      ]}),
    ]})
  }

  // Fixed box over the preview body, portalled to `document.body` (via
  // `modalLayer`, just a portal) because transformed ancestors become the
  // containing block for fixed elements and scrolling ancestors clip them.
  // Not a dialog: no backdrop, focus trap or document Escape. Inline
  // panels are normal flex children of the view area, not portalled or
  // measured.
  const shell = jsxs('div', {
    ref: panelRef,
    className: 'sshwsp-editor-panel' + (inline ? ' sshwsp-editor-panel-inline' : ''),
    role: 'group',
    'aria-label': title,
    // One source for text metrics via two custom properties inherited by
    // both editors; position only for the overlay, never inline.
    style: {
      '--sshwsp-font-editor': `${fontSize}px`,
      '--sshwsp-editor-line-height': `${lineHeight}px`,
      ...(inline
        ? {}
        : {
          // Add the measured correction so viewport coordinates land correctly.
          left: `${rect.left + offset.x}px`,
          top: `${rect.top + offset.y}px`,
          width: `${rect.width}px`,
          height: `${rect.height}px`,
        }),
    },
    children: [
      // Tab strip of all files this session opened; inline mode lets the
      // host draw its own tabs.
      inline ? null : jsx('div', { className: 'sshwsp-editor-tabs', role: 'group', 'aria-label': t('edit.tabs'), children: tabPaths.map((tabPath) => jsxs('div', {
        className: 'sshwsp-editor-tab' + (tabPath === target ? ' sshwsp-editor-tab-active' : ''),
        children: [
          jsx('button', {
            type: 'button',
            // Not `role=tab`: no APG keyboard semantics are implemented here;
            // `aria-current` marks the visible file without overpromising.
            'aria-current': tabPath === target ? 'true' : undefined,
            // Disabled during a save because switching would lose the reply's tab.
            disabled: busy,
            className: 'sshwsp-editor-tab-name',
            // Full path as title: basenames can collide.
            title: tabPath,
            onClick: () => activateTab(tabPath),
            children: baseNameOf(tabPath),
          }),
          dirtyPaths.has(tabPath)
            ? jsx('span', { className: 'sshwsp-editor-tab-dirty', 'aria-hidden': 'true' })
            : null,
          jsx('button', {
            type: 'button',
            className: 'sshwsp-editor-tab-close',
            disabled: busy,
            title: t('edit.tabClose'),
            'aria-label': t('edit.tabClose'),
            onClick: () => closeTab(tabPath),
            children: jsx(CloseIcon, { size: 12 }),
          }),
        ],
      })) }),
      // Inline, the host's tab already shows the name; the header appears
      // only when it carries state the tab cannot (unsaved/save notice).
      !inline || dirty || notice !== ''
        ? jsxs('div', { className: 'sshwsp-editor-head', children: [
          inline ? null : jsx('span', { className: 'sshwsp-editor-title', children: title }),
          dirty ? jsx('span', { className: 'sshwsp-editor-dirty', children: t('edit.dirty') }) : null,
          notice !== ''
            ? jsx('span', {
              className: 'sshwsp-editor-notice',
              // Save results are otherwise invisible to a screen reader.
              role: 'status',
              'aria-live': 'polite',
              children: notice,
            })
            : null,
          inline
            ? null
            : jsx('button', {
              type: 'button',
              className: 'sshwsp-icon-btn',
              title: t('edit.close'),
              'aria-label': t('edit.close'),
              onClick: close,
              children: jsx(CloseIcon, {}),
            }),
        ]})
        : null,
      conflict !== null
        ? jsxs('div', {
          className: 'sshwsp-editor-conflict',
          role: 'alertdialog',
          // Without an accessible name the alertdialog announces only "dialog".
          'aria-labelledby': 'sshwsp-editor-conflict-title',
          children: [
            jsx('p', { id: 'sshwsp-editor-conflict-title', className: 'sshwsp-editor-conflict-title', children: t('edit.conflictTitle') }),
          jsx('p', { className: 'sshwsp-editor-detail', children: t('edit.conflictBody') }),
          confirmOverwrite
            ? jsx('p', { className: 'sshwsp-editor-conflict-confirm', children: t('edit.conflictConfirm') })
            : null,
          jsxs('div', { className: 'sshwsp-editor-actions', children: [
            // Reload first and default: it is the only action that cannot
            // lose work; putting overwrite first would trap users.
            jsx('button', {
              type: 'button',
              className: 'sshwsp-btn sshwsp-btn-primary',
              disabled: saving,
              onClick: reload,
              children: t('edit.conflictReload'),
            }),
            confirmOverwrite
              ? jsx('button', {
                type: 'button',
                className: 'sshwsp-btn',
                disabled: saving,
                onClick: () => { void save({ overwrite: true }) },
                children: t('edit.conflictConfirmYes'),
              })
              : jsx('button', {
                type: 'button',
                className: 'sshwsp-btn',
                disabled: saving,
                onClick: () => setConfirmOverwrite(true),
                children: t('edit.conflictOverwrite'),
              }),
          ]}),
        ]})
        : null,
      findBar,
      body,
      jsxs('div', { className: 'sshwsp-editor-foot', children: [
        // Do not claim file facts while another tab's buffer is loading.
        state.phase === 'ready'
          ? jsx('span', { className: 'sshwsp-editor-meta', children: t('edit.lines', { count: lineCountCached(state.text) }) })
          : null,
        // Show the current ending under `auto`, the chosen ending otherwise.
        // Server contract: `eol` is sent per save (`auto` keeps detected).
        state.phase === 'ready'
          ? jsx('select', {
            className: 'sshwsp-editor-meta sshwsp-editor-eol sshwsp-select sshwsp-select-chip',
            title: t('edit.eolHint'),
            'aria-label': t('edit.eolLabel'),
            value: state.eolPolicy,
            onChange: (event) => {
              const eolPolicy = event.target.value === 'LF' || event.target.value === 'CRLF' ? event.target.value : 'auto'
              setState(current => ({ ...current, eolPolicy }))
            },
            children: [
              jsx('option', { value: 'auto', children: `${t('edit.eolAuto')} (${state.eol === 'CRLF' ? 'CRLF' : 'LF'})` }),
              jsx('option', { value: 'LF', children: 'LF' }),
              jsx('option', { value: 'CRLF', children: 'CRLF' }),
            ],
          })
          : null,
        // Font size beside the line-ending control: both text-metric choices;
        // changes only CSS variables, never the document.
        state.phase === 'ready'
          ? jsx('span', {
            className: 'sshwsp-editor-meta sshwsp-editor-font sshwsp-fontsize',
            title: t('edit.fontSizeHint'),
            children: [
              jsx('input', {
                className: 'sshwsp-fontsize-input',
                type: 'number',
                min: EDITOR_FONT_MIN,
                max: EDITOR_FONT_MAX,
                step: 1,
                value: fontSizeText,
                'aria-label': t('edit.fontSizeLabel'),
                onChange: (event) => typeFontSize(event.target.value),
                onBlur: commitFontSize,
                onKeyDown: (event) => { if (event.key === 'Enter') commitFontSize() },
              }),
              jsx('span', { className: 'sshwsp-fontsize-unit', children: 'px' }),
            ],
          })
          : null,
        state.phase === 'ready' && state.bom
          ? jsx('span', { className: 'sshwsp-editor-meta', children: 'BOM' })
          : null,
        jsx('span', { className: 'sshwsp-editor-spacer' }),
        jsx('button', {
          type: 'button',
          className: 'sshwsp-btn sshwsp-editor-wrap',
          'aria-pressed': wrap ? 'true' : 'false',
          title: t('edit.wrapHint'),
          onClick: toggleWrap,
          children: t('edit.wrap'),
        }),
        // Inline mode has no preview to cancel back to; the tab's × closes it.
        inline
          ? null
          : jsx('button', {
            type: 'button',
            className: 'sshwsp-btn',
            disabled: saving || state.phase !== 'ready',
            onClick: close,
            children: t('edit.cancel'),
          }),
        jsx('button', {
          type: 'button',
          className: 'sshwsp-btn sshwsp-btn-primary',
          title: t('edit.saveHint'),
          disabled: saving || state.phase !== 'ready' || state.truncated,
          onClick: () => { void save() },
          children: saving ? t('edit.saving') : t('edit.save'),
        }),
      ]}),
    ],
  })
  return inline ? shell : modalLayer(shell)
}
