import * as React from 'react'
import { jsx, jsxs, Fragment } from 'react/jsx-runtime'
import {
  addPathsToTask,
  notifyUser,
} from './composer-bridge.js'
import {
  TransferQueuePanel,
  useTransferQueue,
} from './queue.js'
import {
  copyRowPath,
  queueTreeUploads,
  requestRowDelete,
  requestRowMove,
  requestRowNewFile,
  requestRowNewFolder,
  requestRowRename,
  transferPolicyOf,
  uploadTreeRow,
} from './selection.js'
import {
  downloadRows,
  reduceTree,
} from './tree-selection.js'
import {
  translate,
} from './apply.js'
import {
  COMPOSER_CARD_SELECTOR,
  DRAG_MIME,
  DownloadIcon,
  FLOW_MENU_WIDTH,
  MENU_GLYPH_PATHS,
  OS_TREE_SELECTOR,
  TASK_MENU_ATTR,
  TRAY_ARROW_PATHS,
  TREE_ROW_SELECTOR,
  TransferProgressIcon,
  blankMenuScopeOf,
  clearOsDropHighlight,
  clearTreeTextSelection,
  createMenuSeparator,
  dragPayloadFrom,
  dropFolderNames,
  dropOffsetFromEvent,
  dropPointFromEvent,
  entryNameOf,
  filesTransferOf,
  firstClaim,
  hideDropCaret,
  localBlankTargetOf,
  mentionToken,
  mutationPolicyOf,
  nextMenuIndex,
  osDropPlan,
  remoteDirOf,
  remoteTargetOf,
  resolveTargets,
  rowOfPath,
  rowReferenceKind,
  setOsDropHighlight,
  showDropCaret,
  toastError,
  transferQueueProgress,
  treeContainerOf,
  treeRootOf,
  treeSelectableRows,
  treeSessionOfContainer,
  treeSelectedItems,
  walkDroppedTree,
} from './bindings.js'

export {
  FilePanelTransferActions,
  closeTaskMenu,
  installTreeDragBridge,
  installTreeMenuBridge,
  renderMenuDom,
}

/**
 * Expand one OS drop (files and folders) into the remote tree. The walk is
 * async because a folder's entries are read asynchronously; the drop event
 * itself was already claimed synchronously by the caller.
 *
 * @param {{alias: string, dir: string, root?: string, sessionId?: string}} plan - drop destination.
 * @param {Array<object>} items - DataTransferItemList entries.
 * @param {Array<File>} files - DataTransfer.files, the fallback when items are absent.
 */
async function dropTreeInto (plan, items, files) {
  const walked = await walkDroppedTree(items, {
    files,
    onDirectory: () => notifyUser(translate('osdrop.expanding'), 'muted'),
  })
  if (walked.overflow === true) {
    // A partial tree would leave half the folder on the host: refuse the whole
    // gesture and say how big the limit is.
    notifyUser(toastError(
      translate('osdrop.tooMany', { limit: walked.limit }),
      plan.dir,
      'SSHWSP-E-OSDROP-TREE',
    ))
    return
  }
  if (walked.files.length === 0 && walked.dirs.length === 0) {
    if (walked.unreadable.length > 0) {
      notifyUser(toastError(
        translate('osdrop.foldersSkipped', {
          names: dropFolderNames(walked.unreadable),
          reason: translate('osdrop.unreadable'),
        }),
        walked.unreadable,
        'SSHWSP-E-OSDROP-FOLDER',
      ))
    }
    return
  }
  await queueTreeUploads(plan.alias, plan.dir, walked.files, {
    dirs: walked.dirs,
    skipped: walked.unreadable,
    expanded: walked.folders,
  }, { root: plan.root, sessionId: plan.sessionId })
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

/** The directory row under a drag event, or null. */
function directoryDropTarget (target) {
  if (!(target instanceof Element)) return null
  const row = target.closest(TREE_ROW_SELECTOR)
  if (row === null || rowReferenceKind(row) !== 'directory') return null
  const path = row.getAttribute('data-files-path')
  if (path === null || path === '') return null
  return { row, path, highlight: row.querySelector('button') ?? row }
}

/** A directory row may receive a move only from the same tree/session. */
function canMoveTreeDrop (payload, row) {
  const root = treeRootOf(row)
  if (payload?.root !== undefined && payload?.root !== null && root !== null && payload.root !== root) return false
  const container = treeContainerOf(row)
  const sessionId = container === null ? '' : treeSessionOfContainer(container)
  if (typeof payload?.sessionId === 'string' && payload.sessionId !== '' && sessionId !== '' && payload.sessionId !== sessionId) return false
  return true
}

/** Edge hot-zone width in px, and the scroll speed range at the very edge, in px per step. */
const TREE_AUTOSCROLL_EDGE = 48
const TREE_AUTOSCROLL_MIN_SPEED = 4
const TREE_AUTOSCROLL_MAX_SPEED = 22
/** A drag that stops firing dragover (it left the browser window) ends its auto-scroll. */
const TREE_AUTOSCROLL_INACTIVITY_MS = 500

/**
 * Pure edge auto-scroll decision for the files tree: the integer scrollTop
 * delta for a pointer at `clientY` over `container`, or 0 when the pointer is
 * outside the container, mid-list, or the container is already scrolled fully
 * in that direction. Speed grows as the pointer digs into the hot zone, so a
 * pointer resting near the zone border crawls while one at the very edge races.
 */
function treeAutoScrollDelta (container, clientY) {
  if (container === null || typeof container.getBoundingClientRect !== 'function') return 0
  const rect = container.getBoundingClientRect()
  if (rect === null || typeof rect.top !== 'number' || typeof rect.bottom !== 'number') return 0
  const speed = fromEdge => Math.round(TREE_AUTOSCROLL_MIN_SPEED +
    (TREE_AUTOSCROLL_MAX_SPEED - TREE_AUTOSCROLL_MIN_SPEED) * (1 - fromEdge / TREE_AUTOSCROLL_EDGE))
  const fromTop = clientY - rect.top
  if (fromTop >= 0 && fromTop <= TREE_AUTOSCROLL_EDGE) {
    return container.scrollTop > 0 ? -speed(fromTop) : 0
  }
  const fromBottom = rect.bottom - clientY
  if (fromBottom >= 0 && fromBottom <= TREE_AUTOSCROLL_EDGE) {
    return container.scrollTop < container.scrollHeight - container.clientHeight ? speed(fromBottom) : 0
  }
  return 0
}

/**
 * Delegated drag listeners: tree rows out, composer card in. Returns a detach
 * function; `firstClaim` covers superseded instances (HMR, second factory).
 */
function installTreeDragBridge (ctx) {
  if (typeof document === 'undefined') return () => {}

  let autoScroll = null

  const stopTreeAutoScroll = () => {
    const state = autoScroll
    autoScroll = null
    if (state !== null && state.frame !== 0 && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(state.frame)
    }
  }

  const stepTreeAutoScroll = () => {
    const state = autoScroll
    if (state === null) return
    // Chromium keeps firing dragover every 100-350ms even for a resting
    // pointer, so a live drag refreshes `seen` continuously; a drag that
    // ended outside the page (dragend swallowed) goes quiet instead, and
    // the loop must not scroll behind the user's back.
    if (Date.now() - state.seen > TREE_AUTOSCROLL_INACTIVITY_MS) {
      stopTreeAutoScroll()
      return
    }
    const delta = treeAutoScrollDelta(state.container, state.clientY)
    if (delta === 0) {
      stopTreeAutoScroll()
      return
    }
    state.container.scrollTop += delta
    if (typeof requestAnimationFrame === 'function') state.frame = requestAnimationFrame(stepTreeAutoScroll)
  }

  const updateTreeAutoScroll = (event) => {
    const target = event.target
    const container = target instanceof Element ? treeContainerOf(target) : null
    // An OS drag only scrolls once the pointer sits on a real tree
    // destination; an internal drag scrolls anywhere inside the body, so a
    // long run of file rows cannot block the way to an offscreen folder.
    if (container === null || (filesTransferOf(event) !== null && osDropPlan(target) === null)) {
      stopTreeAutoScroll()
      return
    }
    const fresh = autoScroll === null
    if (fresh) autoScroll = { frame: 0 }
    autoScroll.container = container
    autoScroll.clientY = event.clientY
    autoScroll.seen = Date.now()
    // One synchronous step answers the first edge hit even where no rAF
    // exists; the frame loop then keeps the list moving while the pointer
    // rests on the edge.
    container.scrollTop += treeAutoScrollDelta(container, event.clientY)
    if (fresh && typeof requestAnimationFrame === 'function') {
      autoScroll.frame = requestAnimationFrame(stepTreeAutoScroll)
    }
  }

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
    const sessionId = container === null ? '' : treeSessionOfContainer(container)
    const payload = { v: 1, items, root: treeRootOf(row), ...(sessionId === '' ? {} : { sessionId }) }
    dragPayload = payload
    const transfer = event.dataTransfer
    if (transfer !== null) {
      transfer.setData(DRAG_MIME, JSON.stringify(payload))
      transfer.effectAllowed = 'copyMove'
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
    updateTreeAutoScroll(event)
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
    const directory = directoryDropTarget(event.target)
    if (directory !== null && canMoveTreeDrop(dragPayload, directory.row)) {
      event.preventDefault()
      event.stopPropagation()
      setDropCard(null)
      setOsDropHighlight({ highlight: directory.highlight })
      hideDropCaret()
      if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move'
      return
    }
    clearOsDropHighlight()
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
    stopTreeAutoScroll()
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
      const items = Array.from(transfer.items ?? [])
      const files = Array.from(transfer.files ?? [])
      if (items.length === 0 && files.length === 0) return
      // Folder entries are read asynchronously; the drop is claimed above so
      // the host never sees it while the tree is being walked.
      void dropTreeInto(plan, items, files)
      return
    }
    const payload = dragPayload ?? dragPayloadFrom(event)
    dragPayload = null
    setDropCard(null)
    hideDropCaret()
    if (payload === null || !Array.isArray(payload.items) || payload.items.length === 0) return
    const directory = directoryDropTarget(event.target)
    if (directory !== null && canMoveTreeDrop(payload, directory.row)) {
      event.preventDefault()
      event.stopPropagation()
      clearOsDropHighlight()
      const container = treeContainerOf(directory.row)
      const sessionId = typeof payload.sessionId === 'string' && payload.sessionId !== ''
        ? payload.sessionId
        : (container === null ? undefined : treeSessionOfContainer(container))
      void requestRowMove({ items: payload.items, toDir: directory.path, root: payload.root, sessionId })
      return
    }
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
    stopTreeAutoScroll()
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
    stopTreeAutoScroll()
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
