import {
  notifyUser,
} from './composer-bridge.js'
import {
  enqueueDownloadsInto,
} from './queue.js'
import {
  downloadTreeRow,
  openRowActionDialog,
  resolveDownloadConflicts,
} from './selection.js'
import {
  closeTaskMenu,
  installTreeDragBridge,
  installTreeMenuBridge,
} from './file-panel-actions.js'
import {
  filePreviewDecision,
  fileView,
  installChatSshLinkBridge,
  savedViewPreferences,
} from './preview.js'
import {
  translate,
} from './apply.js'
import {
  SELECTION_EMPTY,
  TREE_BODY_SELECTOR,
  TREE_ROW_SELECTOR,
  applyTreeSelection,
  entryNameOf,
  focusTreeCursor,
  lastPreviewDecision,
  pickDirTarget,
  rememberTreeSelection,
  remoteTargetOf,
  resolveTreeAnchor,
  selectReduce,
  setLastPreviewDecision,
  toastError,
  treeAnchorPath,
  treeContainerOf,
  treeRootOfContainer,
  treeRowModel,
  treeRowSelectable,
  treeScopeKeyOf,
  treeSelectableRows,
  treeSelectionContainers,
  treeSelectionScopes,
  treeSelectionStates,
  treeSessionOfContainer,
} from './bindings.js'

export {
  downloadRows,
  installComposerBridges,
  reduceTree,
  setTreeSelection,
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
  setLastPreviewDecision({
    at: Date.now(),
    path: row.getAttribute('data-files-path'),
    kind: row.getAttribute('data-files-entry'),
    decision,
    fileView: savedViewPreferences.fileView,
    slotReady: fileView !== undefined,
    sessionId,
    claimed: false,
  })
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
  const disposers = [installTreeDragBridge(ctx), installTreeMenuBridge(ctx), installTreeSelectionBridge(ctx), installChatSshLinkBridge(ctx)]
  return () => {
    for (const dispose of disposers) {
      try { dispose() } catch { /* detach is best-effort */ }
    }
    closeTaskMenu()
  }
}
