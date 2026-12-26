import { DRAG_MIME, TREE_ROW_SELECTOR, OS_TREE_SELECTOR, OS_PAGE_SELECTOR, OS_DROP_ATTR, COMPOSER_CARD_SELECTOR, COMPOSER_INPUT_SELECTOR, COMPOSER_CHIP_SELECTOR, DROP_CARET_ID } from './selectors.js'
import { remoteTargetOf, remoteDirOf, normalizeRoot } from './index.js'

/** Whether a local spelling names the root itself or a descendant. */
function localPathWithin (root, value) {
  const base = normalizeRoot(root)
  const path = normalizeRoot(value)
  return base !== '' && (path === base || path.startsWith(base + '/'))
}
/**
 * The local directory a blank right-click in the Files tree belongs to: the
 * nearest expanded directory row, else the root. Must be inside a local root;
 * remote trees keep their own header-button path.
 */
function localBlankTargetOf (target) {
  if (!(target instanceof Element)) return null
  // The host nests a directory's children inside its own li, so only the row
  // button is the row gesture; the body and nested list count as blank space.
  const ownRow = target.closest(TREE_ROW_SELECTOR)
  if (ownRow !== null) {
    const ownButton = ownRow.querySelector('button')
    if (ownButton !== null && ownButton.contains(target)) return null
    // Only directory rows own the space below them; other kinds are their own gesture.
    if (ownRow.getAttribute('data-files-entry') !== 'directory') return null
  }
  const body = target.closest('[data-files-body]')
  const tree = target.closest('[data-files-state="tree"]')
  if (body === null || tree === null) return null
  const root = tree.getAttribute('data-files-root')
  if (root === null || root === '' || remoteTargetOf(root) !== null) return null
  const container = treeContainerOf(body)
  if (container === null) return null
  const dirRow = target.closest('li[data-files-entry="directory"][data-files-path]')
  const dir = dirRow === null ? root : dirRow.getAttribute('data-files-path')
  if (dir === null || dir === '' || !localPathWithin(root, dir)) return null
  return { dir, root, sessionId: treeSessionOfContainer(container), container }
}

/**
 * The Files panel a blank right-click belongs to, or null. The PANEL is the
 * boundary, never the document: a document-wide fallback could borrow
 * another (remote) panel's directory. A local panel returns false.
 *
 * @returns {{page: Element, tree: Element, alias: string, dir: string,
 *   root: string|null}|null}
 */
function blankMenuScopeOf (target) {
  if (!(target instanceof Element)) return null
  // No page ancestor means outside every Files panel; no menu to offer.
  const page = target.closest(OS_PAGE_SELECTOR)
  if (page === null) return null
  const inTree = target.closest(OS_TREE_SELECTOR)
  const tree = inTree ?? page.querySelector(OS_TREE_SELECTOR)
  if (tree === null || !page.contains(tree)) return null
  // Must be the same page as the tree, or the menu names another panel's directory.
  const button = page.querySelector('[data-sshwsp-dir]')
  if (button === null) return null
  const alias = button.getAttribute('data-sshwsp-alias')
  const dir = button.getAttribute('data-sshwsp-dir')
  if (alias === null || alias === '' || dir === null || dir === '') return null
  const rootValue = tree.getAttribute('data-files-root')
  return { page, tree, alias, dir, root: rootValue != null && rootValue !== '' ? rootValue : null }
}
/** The main session's composer face: its action channel and session scope. */
function resolveComposerTarget (ctx) {
  try {
    const value = ctx.get?.('uiSession')?.adapter?.current?.getSnapshot?.()
    const actions = value?.props?.inputActions
    const actx = value?.ctx
    if (actions == null || actx == null) return null
    return { actions, actx, sessionId: value.key }
  } catch {
    return null
  }
}

/** The composer session's workspace root, when the sessions store answers. */
function readComposerRoot (ctx, sessionId) {
  try {
    const byId = ctx.get?.('sessions')?.list?.getSnapshot?.()?.byId
    const cwd = sessionId === undefined || sessionId === null ? undefined : byId?.[sessionId]?.cwd
    return typeof cwd === 'string' ? cwd : null
  } catch {
    return null
  }
}

/**
 * Insert every path in one gesture as an @ reference into the composer.
 * This is the ONLY insertion path (row, multi-selection drop, row-menu verb),
 * so target selection and chip shape cannot drift. Target set, composer and
 * focus are each resolved once; focus is requested after the last chip.
 *
 * @returns {boolean} true when at least one reference was inserted.
 */

/**
 * Best-effort focus of the composer that received the insert.
 *
 * ORDER IS THE WHOLE CONTRACT: `editor.focus()` writes Lexical's stored selection
 * to the DOM without focusing, then `input.focus()` gives the box HTML
 * focus without moving the caret. Swapping them lets Lexical's
 * `selectionchange` handler adopt a document-start caret and overwrite the
 * model selection, so the next typed character lands before the path.
 */
function focusSoleComposer (card = null) {
  try {
    // Prefer the card the drop landed on; fall back to the sole visible composer.
    const target = card !== null && card !== undefined && typeof card.querySelector === 'function'
      ? card.querySelector('[data-composer-input]')
      : soleComposerInput()
    if (target === null) return
    const editor = target.__lexicalEditor
    // Write the caret first, then give the box the HTML focus.
    if (typeof editor?.focus === 'function') editor.focus()
    target.focus({ preventScroll: true })
  } catch { /* best-effort */ }
}

/** The composer input element when exactly one is visible, else null. */
function soleComposerInput () {
  const cards = [...document.querySelectorAll(COMPOSER_CARD_SELECTOR)].filter((card) => {
    const rect = card.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  })
  if (cards.length !== 1) return null
  return cards[0].querySelector(COMPOSER_INPUT_SELECTOR)
}

/** A DOM text node, without assuming the global `Node` exists. */
function composerTextNode (node) {
  return node !== null && typeof node === 'object' && node.nodeType === 3
}

/** A DOM element, without assuming the global `Element` exists. */
function composerElement (node) {
  return node !== null && typeof node === 'object' && node.nodeType === 1
}

/** Attribute presence on real and fake nodes alike. */
function composerHasAttribute (node, name) {
  try {
    if (typeof node.hasAttribute === 'function') return node.hasAttribute(name)
    if (typeof node.getAttribute === 'function') return node.getAttribute(name) !== null
  } catch { /* best-effort */ }
  return false
}

/** Children as an array, whether the DOM hands back a NodeList or a fake array. */
function composerChildren (node) {
  const kids = node?.childNodes ?? node?.children
  return kids === null || kids === undefined ? [] : Array.from(kids)
}

/** Is `node` inside (or exactly) `root`? */
function composerContains (root, node) {
  let current = node
  while (current !== null && current !== undefined) {
    if (current === root) return true
    current = current.parentNode ?? null
  }
  return false
}

/**
 * The chip host around a boundary, if any. Chips are atomic in the host's
 * detect projection (one U+FFFC regardless of portal contents), so descending
 * into the portal would miscount visible label text.
 */
function composerChipOf (node) {
  let current = node
  while (current !== null && current !== undefined) {
    if (composerElement(current) && composerHasAttribute(current, 'data-composer-chip')) return current
    current = current.parentNode ?? null
  }
  return null
}

/** Detect length of one rendered node (text; atomic chip; managed br; recurse). */
function composerRenderedLength (node) {
  if (node === null || node === undefined) return 0
  if (composerTextNode(node)) return String(node.data ?? '').length
  if (!composerElement(node)) return 0
  if (composerHasAttribute(node, 'data-composer-chip')) return 1
  const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : ''
  if (tag === 'BR') {
    // Lexical's empty-block placeholder renders a line box but no character.
    return composerHasAttribute(node, 'data-lexical-managed-linebreak') ? 0 : 1
  }
  let at = 0
  for (const child of composerChildren(node)) at += composerRenderedLength(child)
  return at
}

/** Detect length of the children before `offset` in one element. */
function composerChildPrefix (element, offset) {
  const kids = composerChildren(element)
  const raw = Number(offset)
  const limit = Number.isFinite(raw) ? Math.max(0, Math.min(Math.trunc(raw), kids.length)) : 0
  let at = 0
  for (let index = 0; index < limit; index += 1) at += composerRenderedLength(kids[index])
  return at
}

/**
 * Detect length from `block` start to just before `node`, walking sibling
 * chains up to `block` so nested spans count preceding content.
 * Returns null when `node` is not inside `block`.
 */
function composerLengthBeforeNode (block, node) {
  if (block === node) return 0
  if (!composerContains(block, node)) return null
  let at = 0
  let current = node
  while (current !== null && current !== undefined && current !== block) {
    let previous = current.previousSibling
    while (previous !== null && previous !== undefined) {
      at += composerRenderedLength(previous)
      previous = previous.previousSibling
    }
    current = current.parentNode ?? null
  }
  return current === block ? at : null
}

/**
 * Detect length from block start to boundary: block (element + child index),
 * text node (offset), chip (atomic; pointer half decides before/after), br,
 * or element boundary. Returns null when the boundary is outside the block.
 */
function composerLengthBefore (block, boundaryNode, boundaryOffset, clientX) {
  if (block === null || block === undefined || boundaryNode === null || boundaryNode === undefined) return null
  if (!composerContains(block, boundaryNode)) return null
  const chip = composerChipOf(boundaryNode)
  if (chip !== null) {
    const before = composerLengthBeforeNode(block, chip)
    if (before === null) return null
    let rect = null
    try {
      if (typeof chip.getBoundingClientRect === 'function') rect = chip.getBoundingClientRect()
    } catch { /* no geometry: use the left half */ }
    const middle = rect === null ? 0 : Number(rect.left ?? 0) + Number(rect.width ?? 0) / 2
    return before + (Number(clientX) > middle ? 1 : 0)
  }
  if (boundaryNode === block) {
    if (composerTextNode(block)) {
      return Math.min(Math.max(0, Number(boundaryOffset) || 0), String(block.data ?? '').length)
    }
    return composerChildPrefix(block, boundaryOffset)
  }
  const before = composerLengthBeforeNode(block, boundaryNode)
  if (before === null) return null
  if (composerTextNode(boundaryNode)) {
    return before + Math.min(Math.max(0, Number(boundaryOffset) || 0), String(boundaryNode.data ?? '').length)
  }
  if (composerElement(boundaryNode)) return before + composerChildPrefix(boundaryNode, boundaryOffset)
  return before
}

/** The top-level block (paragraph) containing `node`, or null. */
function composerBlockOf (input, node) {
  if (input === null || input === undefined || node === null || node === undefined) return null
  let block = node
  while (block !== null && block !== undefined && block !== input) {
    const parent = block.parentNode ?? null
    if (parent === null) return null
    if (parent === input) return block
    block = parent
  }
  return null
}

/** Detect offset of a DOM boundary in the whole composer; one newline separates top-level blocks and is not a DOM node. */
function composerOffsetOf (input, boundaryNode, boundaryOffset, clientX) {
  if (input === null || input === undefined || boundaryNode === null || boundaryNode === undefined) return null
  const block = composerBlockOf(input, boundaryNode)
  if (block === null) return null
  const blocks = Array.from(input.children ?? input.childNodes ?? [])
  let at = 0
  for (let index = 0; index < blocks.length; index += 1) {
    if (index > 0) at += 1
    if (blocks[index] === block) {
      const within = composerLengthBefore(block, boundaryNode, boundaryOffset, clientX)
      return within === null ? null : at + within
    }
    at += composerRenderedLength(blocks[index])
  }
  return null
}

/** A collapsed Range at a viewport point, or null when the browser cannot answer. */
function caretRangeAt (x, y) {
  try {
    if (typeof document === 'undefined' || document === null) return null
    if (typeof document.caretRangeFromPoint === 'function') return document.caretRangeFromPoint(x, y)
    if (typeof document.caretPositionFromPoint === 'function') {
      const position = document.caretPositionFromPoint(x, y)
      if (position === null || position === undefined) return null
      const range = document.createRange()
      range.setStart(position.offsetNode, position.offset)
      return range
    }
  } catch { /* best-effort; the drop falls back to append */ }
  return null
}

/**
 * Map a dragover/drop event to both a detect offset and the visual range.
 * Returns null on any failure so mapping never breaks insertion; the offset
 * is recomputed on drop because HMR can leave two materializations seeing events.
 */
function dropPointFromEvent (event, card) {
  try {
    if (event === null || event === undefined || card === null || card === undefined) return null
    if (typeof card.querySelector !== 'function') return null
    const input = card.querySelector(COMPOSER_INPUT_SELECTOR)
    if (input === null || input === undefined) return null
    if (input !== soleComposerInput()) return null
    const target = event.target
    if (!composerElement(target) || !composerContains(input, target)) return null
    const range = caretRangeAt(event.clientX, event.clientY)
    if (range === null || range.startContainer === null || range.startContainer === undefined) return null
    if (!composerContains(input, range.startContainer)) return null
    const at = composerOffsetOf(input, range.startContainer, range.startOffset, event.clientX)
    if (at === null) return null
    return { at, range, input }
  } catch {
    return null
  }
}

/** The detect offset for a drop event, or null to use the old append behavior. */
function dropOffsetFromEvent (event, card) {
  const point = dropPointFromEvent(event, card)
  return point === null ? null : point.at
}

/** The one visual drop caret, reused across HMR materializations. */
function dropCaretElement () {
  try {
    if (typeof document === 'undefined' || document.body === null || document.body === undefined) return null
    const existing = typeof document.getElementById === 'function' ? document.getElementById(DROP_CARET_ID) : null
    if (existing !== null && existing !== undefined) return existing
    const node = document.createElement('div')
    node.id = DROP_CARET_ID
    node.setAttribute('aria-hidden', 'true')
    node.style.position = 'fixed'
    node.style.width = '2px'
    node.style.pointerEvents = 'none'
    node.style.zIndex = '1000'
    node.style.background = 'var(--dsw-alias-state-business-primary, #4a9eff)'
    node.style.display = 'none'
    document.body.appendChild(node)
    return node
  } catch {
    return null
  }
}

/** Range rectangle, falling back to the block's line box for all-zero rects. */
function dropCaretRect (point) {
  let rect = null
  try {
    if (typeof point.range.getBoundingClientRect === 'function') rect = point.range.getBoundingClientRect()
  } catch { /* no geometry */ }
  if (rect === null || rect === undefined) return null
  if (Number(rect.width) === 0 && Number(rect.height) === 0 &&
      Number(rect.left) === 0 && Number(rect.top) === 0) {
    const block = composerBlockOf(point.input, point.range.startContainer)
    try {
      if (block !== null && typeof block.getBoundingClientRect === 'function') rect = block.getBoundingClientRect()
    } catch { /* keep the zero rect */ }
  }
  return rect
}

/** Draw the caret at the drop point, clamped to the input's box. */
function showDropCaret (point) {
  const node = dropCaretElement()
  if (node === null) return
  const rect = dropCaretRect(point)
  if (rect === null) {
    hideDropCaret()
    return
  }
  let inputRect = { top: 0, bottom: 0, height: 0 }
  try {
    if (typeof point.input.getBoundingClientRect === 'function') inputRect = point.input.getBoundingClientRect()
  } catch { /* keep the fallback box */ }
  const inputTop = Number(inputRect.top) || 0
  const inputHeight = Number(inputRect.height) || 0
  const rawBottom = Number(inputRect.bottom)
  const inputBottom = Number.isFinite(rawBottom) && rawBottom > inputTop ? rawBottom : inputTop + inputHeight
  const rectTop = Number(rect.top) || 0
  const rectHeight = Number(rect.height) || 2
  const top = Math.min(Math.max(rectTop, inputTop), Math.max(inputTop, inputBottom - 2))
  const height = Math.max(2, Math.min(rectHeight, Math.max(2, inputBottom - top)))
  node.style.left = `${Number(rect.left) || 0}px`
  node.style.top = `${top}px`
  node.style.height = `${height}px`
  node.style.display = 'block'
}

/** Hide the visual drop caret without removing the single shared node. */
function hideDropCaret () {
  try {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return
    const node = document.getElementById(DROP_CARET_ID)
    if (node !== null && node !== undefined && node.style !== null && node.style !== undefined) {
      node.style.display = 'none'
    }
  } catch { /* best-effort */ }
}
/**
 * Pull one remote row down to this machine: a FILE through `download`, a
 * DIRECTORY through `download-tree`. Destination is chosen before the fetch;
 * the transfer is enqueued rather than awaited because the queue owns
 * progress and cancellation.
 *
 * @param {boolean} [isDir] - whether the row is a directory.
 */

function dropFolderNames (folders) {
  const names = folders.map(folder => {
    const name = typeof folder === 'string' ? folder : folder?.name
    return typeof name === 'string' && name !== '' ? name : '?'
  })
  const shown = names.slice(0, 3).join(', ')
  return names.length > 3 ? `${shown}, …` : shown
}

/**
 * Where a system-file drop at `node` would upload. Returns `{alias, dir,
 * highlight}` for a remote tree, `{refusal:'local'}` for a local workspace,
 * or null outside a file panel. The header/path label has no row ancestor,
 * so it maps to the root.
 */
function osDropPlan (node) {
  if (!(node instanceof Element)) return null
  // A dialog may portal a file list; never take over a drag aimed at it.
  if (node.closest('[role="dialog"]') !== null) return null
  const inTree = node.closest(OS_TREE_SELECTOR)
  const page = node.closest(OS_PAGE_SELECTOR)
  const tree = inTree ?? (page === null ? null : page.querySelector(OS_TREE_SELECTOR))
  if (tree === null) return null
  const root = tree.getAttribute('data-files-root')
  if (root === null || root === '') return null
  if (inTree === null) {
    // Header/toolbar is part of the panel but outside the tree; drop maps to root.
    const parts = remoteTargetOf(root)
    if (parts === null) return { refusal: 'local', root }
    return {
      alias: parts.alias,
      dir: parts.remotePath,
      root,
      sessionId: treeSessionOfContainer(tree),
      highlight: dropHighlightOf(null, tree),
    }
  }
  const row = node.closest(TREE_ROW_SELECTOR) // innermost <li data-files-entry>
  const base = row === null ? root : row.getAttribute('data-files-path')
  if (base === null || base === '') return null
  const parts = remoteTargetOf(base)
  // Local workspace has no remote side: refuse explicitly so the host doesn't turn it into an attachment.
  if (parts === null) return { refusal: 'local', root }
  const kind = row === null ? null : row.getAttribute('data-files-entry')
  let dir = parts.remotePath
  if (row !== null && kind !== 'directory') {
    // A file (or non-interactive `other`) row means its parent directory.
    dir = remoteDirOf(parts.remotePath)
  }
  return { alias: parts.alias, dir, root, sessionId: treeSessionOfContainer(tree), highlight: dropHighlightOf(row, tree) }
}

/**
 * The element an OS drop outlines: a row's button, not its li (an expanded li
 * contains the whole subtree); a file row points at its owning directory.
 */
function dropHighlightOf (row, tree) {
  if (row !== null) {
    const kind = row.getAttribute('data-files-entry')
    if (kind === 'directory') return row.querySelector('button') ?? row
    const owner = row.closest('li[data-files-entry="directory"][data-files-path]')
    if (owner !== null) return owner.querySelector('button') ?? owner
  }
  return tree.querySelector(TREE_BODY_SELECTOR) ?? tree
}

/**
 * The DataTransfer of an OS-file drag, or null for an internal drag. `Files`
 * in types is the browser's only "came from outside" marker;
 * `dataTransfer.files` is unreadable during dragover.
 */
function filesTransferOf (event) {
  const transfer = event?.dataTransfer
  if (transfer === null || transfer === undefined) return null
  const types = Array.from(transfer.types ?? [])
  return types.some(type => String(type).toLowerCase() === 'files') ? transfer : null
}

/** Members (files + directories) one dropped tree may expand to; mirrors `PACKED_MAX_MEMBERS`. */
const OS_DROP_TREE_MEMBER_LIMIT = 20_000

/** Count one walked member; false once the tree is over the cap (whole-batch refusal). */
function droppedMemberWithinLimit (state) {
  if (state.overflow) return false
  state.members += 1
  if (state.members > OS_DROP_TREE_MEMBER_LIMIT) state.overflow = true
  return !state.overflow
}

/** Remember every ancestor directory of a file, so only empty dirs need mkdir. */
function markDroppedFileAncestors (state, relPath) {
  let at = relPath
  for (;;) {
    state.hasFiles.add(at)
    const cut = at.lastIndexOf('/')
    if (cut < 0) return
    at = at.slice(0, cut)
  }
}

/** Nesting depth of a relative directory path; shallower dirs are created first. */
function droppedTreeDepth (relPath) {
  return String(relPath).split('/').filter(segment => segment !== '').length
}

/**
 * Chromium hands out at most 100 entries per `readEntries` call, so one call
 * silently drops the rest of a large folder: loop until the reader is empty.
 */
async function readDroppedDirectoryEntries (entry) {
  const reader = entry.createReader()
  const all = []
  for (;;) {
    const batch = await new Promise((resolve, reject) => {
      try {
        reader.readEntries(resolve, reject)
      } catch (err) {
        reject(err)
      }
    })
    if (!Array.isArray(batch) || batch.length === 0) return all
    all.push(...batch)
  }
}

/** Read the File behind one dropped entry, or null when the browser refuses it. */
function readDroppedEntryFile (entry) {
  return new Promise(resolve => {
    try {
      if (typeof entry.file !== 'function') {
        resolve(null)
        return
      }
      entry.file(resolve, () => resolve(null))
    } catch {
      resolve(null)
    }
  })
}

/** Assemble the walker's answer: files, the dirs needing mkdir, skips and the cap. */
function finishDroppedTree (state) {
  const dirs = state.dirs
    .filter(dir => !state.hasFiles.has(dir))
    .sort((a, b) => droppedTreeDepth(a) - droppedTreeDepth(b) || (a < b ? -1 : a > b ? 1 : 0))
  return {
    files: state.files,
    dirs,
    unreadable: state.unreadable,
    folders: state.folders,
    ...(state.overflow ? { overflow: true, limit: OS_DROP_TREE_MEMBER_LIMIT } : {}),
  }
}

/** Walk one dropped directory: files keep their relative path, dirs are collected for mkdir. */
async function walkDroppedDirectory (entry, relPath, state) {
  if (!droppedMemberWithinLimit(state)) return
  state.folders += 1
  state.dirs.push(relPath)
  let children
  try {
    children = await readDroppedDirectoryEntries(entry)
  } catch {
    state.unreadable.push(relPath)
    return
  }
  for (const child of children) {
    if (state.overflow) return
    const childPath = `${relPath}/${child.name}`
    if (child.isDirectory === true) {
      await walkDroppedDirectory(child, childPath, state)
      continue
    }
    if (!droppedMemberWithinLimit(state)) return
    const file = await readDroppedEntryFile(child)
    if (file === null) {
      state.unreadable.push(childPath)
      continue
    }
    state.files.push({ file, relPath: childPath })
    markDroppedFileAncestors(state, relPath)
  }
}

/**
 * Expand an OS drop into the files and directories it carries: directories are
 * flattened into relative paths so the remote side gets the same tree, and
 * only directories with no file descendant are listed for explicit mkdir (a
 * non-empty parent chain is created by the upload's own mkdirp). A missing
 * entry API falls back to the single file the item carries.
 */
async function walkDroppedTree (items, hooks) {
  const extra = hooks ?? {}
  const state = { files: [], dirs: [], unreadable: [], hasFiles: new Set(), members: 0, overflow: false, folders: 0 }
  const list = Array.from(items ?? []).filter(item => item?.kind === 'file')
  if (list.length === 0) {
    for (const file of Array.from(extra.files ?? [])) {
      if (file === null || file === undefined) continue
      if (!droppedMemberWithinLimit(state)) break
      state.files.push({ file, relPath: typeof file.name === 'string' ? file.name : '' })
    }
    return finishDroppedTree(state)
  }
  for (const item of list) {
    if (state.overflow) break
    let entry = null
    try {
      entry = item.webkitGetAsEntry?.() ?? null
    } catch {
      entry = null
    }
    if (entry === null) {
      const file = typeof item.getAsFile === 'function' ? item.getAsFile() : null
      if (file !== null && droppedMemberWithinLimit(state)) {
        state.files.push({ file, relPath: typeof file.name === 'string' ? file.name : '' })
      }
      continue
    }
    if (entry.isDirectory === true) {
      if (state.folders === 0) extra.onDirectory?.()
      await walkDroppedDirectory(entry, entry.name, state)
      continue
    }
    if (!droppedMemberWithinLimit(state)) break
    const file = await readDroppedEntryFile(entry)
    if (file === null) {
      state.unreadable.push(entry.name)
      continue
    }
    state.files.push({ file, relPath: entry.name })
  }
  return finishDroppedTree(state)
}

/** Remove every OS-drop outline, including one left by an older bundle. */
function clearOsDropHighlight () {
  try {
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return
    for (const node of document.querySelectorAll(`[${OS_DROP_ATTR}]`)) {
      if (typeof node.removeAttribute === 'function') node.removeAttribute(OS_DROP_ATTR)
      if (typeof node.style?.removeProperty === 'function') {
        node.style.removeProperty('outline')
        node.style.removeProperty('outline-offset')
      }
    }
  } catch { /* best-effort */ }
}

/** Draw the one OS-drop outline; a new target replaces the previous one. */
function setOsDropHighlight (plan) {
  clearOsDropHighlight()
  const node = plan?.highlight
  if (!(node instanceof Element) || typeof node.style?.setProperty !== 'function') return
  node.setAttribute(OS_DROP_ATTR, '1')
  // A row button keeps the ring inside the row; the tree body keeps it inside the panel.
  const inset = node.hasAttribute('data-files-body') || node.hasAttribute('data-files-state') ? '2px' : '-2px'
  node.style.setProperty('outline', '2px solid var(--dsw-alias-button-info-fill, #4a9eff)')
  node.style.setProperty('outline-offset', inset)
}
const GESTURE_CLAIMS_KEY = '__dshSshWorkspaceGestureClaims__'
const handledGestures = (() => {
  if (typeof WeakSet !== 'function') return null
  const scope = typeof globalThis === 'object' && globalThis !== null ? globalThis : null
  if (scope === null) return new WeakSet()
  const existing = scope[GESTURE_CLAIMS_KEY]
  if (existing instanceof WeakSet) return existing
  const created = new WeakSet()
  try {
    Object.defineProperty(scope, GESTURE_CLAIMS_KEY, {
      value: created,
      configurable: true,
      writable: false,
      enumerable: false,
    })
  } catch {
    return created
  }
  return created
})()

/** True the first time ANY materialization sees `event`; false afterwards. */
function firstClaim (event) {
  if (handledGestures === null) return true
  if (handledGestures.has(event)) return false
  handledGestures.add(event)
  return true
}

/** Parse the multi-row payload carried by a drag, when the closure lost it. */
function dragPayloadFrom (event) {
  try {
    const raw = event.dataTransfer?.getData?.(DRAG_MIME)
    if (typeof raw !== 'string' || raw === '') return null
    const parsed = JSON.parse(raw)
    if (parsed?.v !== 1 || !Array.isArray(parsed.items)) return null
    return parsed
  } catch {
    return null
  }
}

/** A browser text selection left in a tree row by the drag gesture. */
function clearTreeTextSelection () {
  try {
    const selection = typeof window === 'undefined' ? null : window.getSelection?.()
    if (selection === null || selection === undefined || selection.rangeCount === 0) return
    const node = selection.anchorNode
    const element = node !== null && typeof node.closest === 'function' ? node : node?.parentElement
    if (element !== null && element !== undefined && typeof element.closest === 'function' &&
        element.closest(TREE_ROW_SELECTOR) !== null) {
      selection.removeAllRanges()
    }
  } catch { /* best-effort */ }
}

// The Host's Files tree has no row-level seat and no selection state in its
// store, so this plugin decorates rows with its own classes and uses
// document-level capture listeners; host JSX, nodes and React ownership stay
// untouched. Selection state is ours, shaped by the shared `selectReduce`
// (same reducer as the browser tab and directory dialog). Conflict rule: a
// plain click on a directory navigates (host expands it), while Ctrl/Shift
// click only selects; the reducer returns `navigate === null` for modifier
// gestures and this bridge suppresses the host click exactly then.
const TREE_SELECTED_CLASS = 'sshwsp-tree-row-selected'
const TREE_CURSOR_CLASS = 'sshwsp-tree-row-cursor'
const TREE_BODY_SELECTOR = '[data-files-body]'

/** One tree container's selection, keyed by the element itself. */
const treeSelectionStates = new WeakMap()
/** Every tree container seen so far (a WeakMap cannot be iterated). */
const treeSelectionContainers = new Set()
/**
 * Selection a workspace remembers across a tab remount. The host unmounts
 * inactive tab bodies, which would drop the WeakMap state and the Shift-click
 * anchor; keyed by session + root so selections never leak between panels.
 */
const treeSelectionScopes = new Map()
/** The listing model `selectReduce` consumes: path as the id, kind as isDir. */
function treeRowModel (rows) {
  return rows.map(row => ({
    name: row.getAttribute('data-files-path') ?? '',
    isDir: row.getAttribute('data-files-entry') === 'directory',
  }))
}

/** Whether this row can take part in a selection at all. */
function treeRowSelectable (row) {
  const path = row.getAttribute('data-files-path')
  const kind = row.getAttribute('data-files-entry')
  return path !== null && path !== '' && (kind === 'file' || kind === 'directory')
}

/** All selectable rows of one container, in visual order. */
function treeSelectableRows (container) {
  return [...container.querySelectorAll(TREE_ROW_SELECTOR)].filter(treeRowSelectable)
}

/**
 * The workspace root a tree body belongs to. The host puts `data-files-root`
 * on the body's PARENT, so reading it off the body always returned null and a
 * root switch never reset the selection.
 */
function treeRootOfContainer (container) {
  const tree = container.closest('[data-files-state="tree"]') ?? container.parentNode
  const value = tree?.getAttribute?.('data-files-root')
  return value === null || value === undefined || value === '' ? null : value
}

/** The session whose right sidebar holds this tree, or '' when unknown. */
function treeSessionOfContainer (container) {
  const owner = container.closest('[data-sidebar-right-session]')
  const value = owner?.getAttribute?.('data-sidebar-right-session')
  return value === undefined || value === null ? '' : value
}

/** The key a selection survives a remount under: session + root, so two sessions showing one workspace never leak selections. */
function treeScopeKeyOf (container, rootOverride) {
  const root = rootOverride === undefined ? treeRootOfContainer(container) : rootOverride
  if (root === null) return null
  return `${treeSessionOfContainer(container)}\n${root}`
}

/** The path the anchor index points at, so a remount can find the row again. */
function treeAnchorPath (rows, index) {
  if (!Number.isInteger(index) || index < 0 || index >= rows.length) return null
  return rows[index].getAttribute('data-files-path')
}

/**
 * Resolve the remembered anchor path to a row index on screen. The path is the
 * durable identity across remounts; runs before the reducer and before
 * painting so a Shift click landing before re-sync still resolves.
 */
function resolveTreeAnchor (state, rows) {
  if (state.anchorPath === null) return
  const at = rows.findIndex(row => row.getAttribute('data-files-path') === state.anchorPath)
  const anchor = at >= 0 ? at : null
  if (anchor !== state.selection.anchor) state.selection = { ...state.selection, anchor }
}

/** Record one container's selection under its workspace, for a remount. */
function rememberTreeSelection (container, state) {
  const key = state.scopeKey ?? treeScopeKeyOf(container)
  if (key === null) return
  if (state.selection.ids.length === 0) {
    treeSelectionScopes.delete(key)
    return
  }
  treeSelectionScopes.set(key, { ids: state.selection.ids.slice(), anchorPath: state.anchorPath })
}

function applyTreeSelection (container) {
  const state = treeSelectionStates.get(container)
  if (state === undefined) return
  const rows = treeSelectableRows(container)
  // Resolve the anchor here too so paint and the next gesture agree.
  resolveTreeAnchor(state, rows)
  const ids = new Set(state.selection.ids)
  const cursor = state.selection.cursor
  // Rows painted last time but gone now keep classes unless cleared; React
  // may reuse such a node for another path.
  const present = new Set(rows)
  for (const painted of state.painted ?? []) {
    if (present.has(painted)) continue
    painted.classList.remove(TREE_SELECTED_CLASS)
    painted.classList.remove(TREE_CURSOR_CLASS)
    painted.removeAttribute('aria-selected')
  }
  state.painted = rows.slice()
  container.setAttribute('aria-multiselectable', 'true')
  rows.forEach((row, index) => {
    const path = row.getAttribute('data-files-path')
    const selected = ids.has(path)
    const isCursor = cursor !== null && cursor !== undefined && cursor === index
    row.classList.toggle(TREE_SELECTED_CLASS, selected)
    row.classList.toggle(TREE_CURSOR_CLASS, isCursor)
    row.setAttribute('aria-selected', selected ? 'true' : 'false')
    const button = row.querySelector('button')
    if (button !== null) {
      if (isCursor) button.setAttribute('tabindex', '0')
      else if (cursor !== null && cursor !== undefined) button.setAttribute('tabindex', '-1')
      else button.removeAttribute('tabindex')
    }
  })
  // Prune ids against visible rows only (a collapsed directory or deleted file
  // can drop rows); an empty listing may be a not-yet-loaded remount, so wait.
  if (rows.length > 0) {
    const visible = new Set(rows.map(row => row.getAttribute('data-files-path')))
    const kept = state.selection.ids.filter(id => visible.has(id))
    if (kept.length !== state.selection.ids.length) {
      state.selection = { ...state.selection, ids: kept }
    }
  }
}

/** The rows this selection names, as menu-sized items. */
function treeSelectedItems (container) {
  const state = treeSelectionStates.get(container)
  if (state === undefined || state.selection.ids.length === 0) return []
  return treeSelectableRows(container)
    .filter(row => state.selection.ids.includes(row.getAttribute('data-files-path')))
    .map(row => ({
      path: row.getAttribute('data-files-path'),
      isDir: row.getAttribute('data-files-entry') === 'directory',
    }))
}

/**
 * One action's targets, decided by the click and the selection it landed in.
 * The only place choosing "clicked row" vs "selection"; the returned
 * `selection` is what the caller must paint BEFORE opening the menu.
 * @param {{path: string, name?: string, isDir?: boolean}|null} clickedRow
 */
function resolveTargets (clickedRow, selection) {
  if (clickedRow === null || typeof clickedRow !== 'object' || typeof clickedRow.path !== 'string' || clickedRow.path === '') {
    return { targets: [], selection: [], collapsed: false }
  }
  const items = (Array.isArray(selection) ? selection : [])
    .filter(item => item !== null && typeof item === 'object' && typeof item.path === 'string' && item.path !== '')
  const inside = items.some(item => item.path === clickedRow.path)
  if (inside && items.length > 1) {
    return { targets: items.slice(), selection: items.slice(), collapsed: false }
  }
  return {
    targets: [clickedRow],
    selection: [clickedRow],
    collapsed: items.length > 0 && (!inside || items.length > 1),
  }
}

/** One destination for several rows, stated before the picker opens; skipped non-remote rows are counted out loud rather than dropped. */

function treeContainerOf (node) {
  if (!(node instanceof Element)) return null
  const body = node.closest(TREE_BODY_SELECTOR)
  if (body !== null) return body
  const tree = node.closest('[data-files-state="tree"]')
  if (tree === null) return null
  return tree.querySelector(TREE_BODY_SELECTOR)
}

/**
 * Click bridge: one gesture, three outcomes, decided by the shared reducer.
 * The host navigates, so this only SUPPRESSES its click when `selectReduce`
 * returned `navigate: null` (never for plain directory clicks, always for
 * modifier clicks).
 */

function focusTreeCursor (container, index) {
  if (index === null || index === undefined) return
  const rows = treeSelectableRows(container)
  const row = rows[index]
  if (row === undefined) return
  const button = row.querySelector('button')
  if (button !== null && typeof button.focus === 'function') button.focus()
}
export {
  localBlankTargetOf,
  blankMenuScopeOf,
  resolveComposerTarget,
  readComposerRoot,
  focusSoleComposer,
  soleComposerInput,
  composerTextNode,
  composerElement,
  composerHasAttribute,
  composerChildren,
  composerContains,
  composerChipOf,
  composerRenderedLength,
  composerChildPrefix,
  composerLengthBeforeNode,
  composerLengthBefore,
  composerBlockOf,
  composerOffsetOf,
  caretRangeAt,
  dropPointFromEvent,
  dropOffsetFromEvent,
  dropCaretElement,
  dropCaretRect,
  showDropCaret,
  hideDropCaret,
  dropFolderNames,
  osDropPlan,
  dropHighlightOf,
  filesTransferOf,
  walkDroppedTree,
  clearOsDropHighlight,
  setOsDropHighlight,
  GESTURE_CLAIMS_KEY,
  handledGestures,
  firstClaim,
  dragPayloadFrom,
  clearTreeTextSelection,
  TREE_SELECTED_CLASS,
  TREE_CURSOR_CLASS,
  TREE_BODY_SELECTOR,
  treeSelectionStates,
  treeSelectionContainers,
  treeSelectionScopes,
  treeRowModel,
  treeRowSelectable,
  treeSelectableRows,
  treeRootOfContainer,
  treeSessionOfContainer,
  treeScopeKeyOf,
  treeAnchorPath,
  resolveTreeAnchor,
  rememberTreeSelection,
  applyTreeSelection,
  treeSelectedItems,
  resolveTargets,
  treeContainerOf,
  focusTreeCursor,
}
