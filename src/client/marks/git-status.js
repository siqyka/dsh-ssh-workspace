/**
 * File-tree Git status badges.
 *
 * The host renders file rows with an empty `div.accessory` cell on the right,
 * but exposes no slot to fill it. This module decorates that cell from the
 * outside, just like the remote-workspace marks beside it: host nodes are
 * never removed or reordered, and forgetting a row simply leaves it plain.
 *
 * Requests belong to the marks chunk's existing lifecycle. A root is polled
 * only while its file tree is visible and the page is visible; the server
 * merges in-flight reads while all caching and throttling stay here.
 */

const bundle = () => require('@shiqyka/dsh-ssh-workspace')

const MARK_ATTR = 'data-sshwsp-git-mark'
const MARK_STATUS_ATTR = 'data-sshwsp-git-status'
const MARK_SELECTOR = `[${MARK_ATTR}]`
const TREE_SELECTOR = '[data-files-state="tree"]'
const SESSION_ATTR = 'data-sidebar-right-session'

const POLL_MS = 10000
const THROTTLE_MS = 2000
const ROWS_DEBOUNCE_MS = 1000
const BACKOFF_MS = 30000

const STATUS_LETTERS = new Set(['M', 'A', 'D', 'R', 'U', '!'])
const STATUS_CLASS = Object.freeze({
  M: 'modified',
  A: 'added',
  D: 'deleted',
  R: 'renamed',
  U: 'untracked',
  '!': 'conflict',
})
const FALLBACK_TITLES = Object.freeze({
  M: '已修改',
  A: '新增',
  D: '已删除',
  R: '已重命名',
  U: '未跟踪',
  '!': '冲突',
})
const LOCALE_NAMESPACE = 'dsh-ssh-workspace'

/** Installed state. One module instance serves one app apply. */
let installed = false
let marksCtx = undefined
let states = new Map()
let ticker = 0
let removeListeners = () => {}

/** Read the live bundle through require so a stale preload cannot freeze it. */
function liveBundle () {
  try { return bundle() } catch { return undefined }
}

function setTimer (fn, ms) {
  if (typeof window === 'undefined' || typeof window.setTimeout !== 'function') return 0
  return window.setTimeout(fn, ms)
}

function clearTimer (id) {
  if (id === 0 || id === null || id === undefined) return
  if (typeof window === 'undefined' || typeof window.clearTimeout !== 'function') return
  window.clearTimeout(id)
}

function pageVisible () {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden'
}

function treeVisible (tree) {
  if (tree === null || tree === undefined) return false
  if (tree.hasAttribute?.('hidden') === true) return false
  if (typeof tree.getClientRects === 'function') {
    try { return tree.getClientRects().length > 0 } catch { /* fall through */ }
  }
  if (typeof tree.offsetParent !== 'undefined') return tree.offsetParent !== null
  return true
}

function titleOf (status) {
  try {
    const t = marksCtx?.locale?.bind?.(LOCALE_NAMESPACE)
    if (typeof t === 'function') {
      const text = t(`gitMark.${status}`)
      if (typeof text === 'string' && text !== '' && text !== `gitMark.${status}`) return text
    }
  } catch { /* locale is optional for decoration */ }
  return FALLBACK_TITLES[status] ?? status
}

function unfoldPath (value) {
  if (typeof value !== 'string') return ''
  const unfold = liveBundle()?.unfoldRemoteSpelling
  if (typeof unfold !== 'function') return value
  try { return unfold(value) } catch { return value }
}

function normalizedPath (value) {
  return unfoldPath(value).replace(/\\/gu, '/')
}

function windowsRoot (base) {
  return /^[A-Za-z]:\//u.test(base) || base.startsWith('//')
}

function absoluteLike (value) {
  return value.startsWith('/') || /^[A-Za-z]:\//u.test(value) || value.startsWith('ssh://')
}

function entryKey (relPath, windows) {
  const cleaned = String(relPath).replace(/\\/gu, '/').replace(/^(?:\.\/)+/u, '').replace(/^\/+/u, '')
  if (cleaned === '' || cleaned.endsWith('/')) return null
  return windows ? cleaned.toLowerCase() : cleaned
}

/**
 * Relative POSIX path of one host row under a tree root, or null when the
 * row does not belong to this root. Display spelling is unfolded first.
 */
function relativePathOf (rowPath, root) {
  const path = normalizedPath(rowPath)
  const rawRoot = normalizedPath(root)
  if (path === '' || rawRoot === '') return null
  const trimRoot = rawRoot.replace(/\/+$/u, '')
  const base = trimRoot === '' ? '/' : trimRoot
  const windows = windowsRoot(base)
  const left = windows ? path.toLowerCase() : path
  const right = windows ? base.toLowerCase() : base
  if (left === right) return null
  if (right === '/') {
    if (!left.startsWith('/')) return null
    const key = entryKey(path.slice(1), windows)
    return key === null ? null : { key }
  }
  const prefix = `${right}/`
  if (left.startsWith(prefix)) {
    const key = entryKey(path.slice(base.length + 1), windows)
    return key === null ? null : { key }
  }
  if (!absoluteLike(left)) {
    const key = entryKey(path, windows)
    return key === null ? null : { key }
  }
  // Some host surfaces hand the tree a bare remote path beneath an
  // `ssh://alias/root` root. Compare only the remote path portion.
  if (base.startsWith('ssh://')) {
    const slash = base.indexOf('/', 'ssh://'.length)
    const remoteBase = slash === -1 ? '/' : base.slice(slash)
    const remotePrefix = remoteBase === '/' ? '/' : `${remoteBase}/`
    if (left.startsWith(remotePrefix)) {
      const cut = remoteBase === '/' ? 1 : remoteBase.length + 1
      const key = entryKey(path.slice(cut), windows)
      return key === null ? null : { key }
    }
  }
  return null
}

function treeInfo (tree) {
  const root = tree?.getAttribute?.('data-files-root')
  if (typeof root !== 'string' || root === '') return null
  let owner = null
  try { owner = typeof tree.closest === 'function' ? tree.closest(`[${SESSION_ATTR}]`) : null } catch { owner = null }
  const sessionId = owner?.getAttribute?.(SESSION_ATTR)
  if (typeof sessionId !== 'string' || sessionId === '') return null
  return { root, sessionId, key: `${sessionId}\n${root}` }
}

function treeContainers () {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return []
  try { return [...document.querySelectorAll(TREE_SELECTOR)] } catch { return [] }
}

function rowSelector () {
  return liveBundle()?.TREE_ROW_SELECTOR ?? '[data-files-entry][data-files-path]'
}

function rowsOf (tree) {
  try { return [...tree.querySelectorAll(rowSelector())] } catch { return [] }
}

function rowSignature (tree) {
  return rowsOf(tree)
    .map(row => `${row.getAttribute('data-files-entry') ?? ''}\u0000${row.getAttribute('data-files-path') ?? ''}`)
    .join('\u0001')
}

function setAttr (node, name, value) {
  if (node.getAttribute(name) !== value) node.setAttribute(name, value)
}

function removeMark (row) {
  let guard = 0
  while (guard < 16) {
    guard += 1
    let mark = null
    try { mark = row.querySelector?.(MARK_SELECTOR) ?? null } catch { mark = null }
    if (mark === null || typeof mark.remove !== 'function') break
    mark.remove()
  }
}

function accessoryOf (row) {
  try {
    const nodes = row.querySelectorAll?.('div') ?? []
    for (const node of nodes) {
      const className = String(node.getAttribute?.('class') ?? node.className ?? '')
      if (className.includes('_accessory')) return node
    }
  } catch { return null }
  return null
}

function markClassOf (status) {
  return `sshwsp-git-mark sshwsp-git-mark-${STATUS_CLASS[status] ?? 'unknown'}`
}

function updateMark (mark, status, title) {
  setAttr(mark, MARK_ATTR, '1')
  setAttr(mark, MARK_STATUS_ATTR, status)
  const className = markClassOf(status)
  setAttr(mark, 'class', className)
  if (mark.className !== className) mark.className = className
  setAttr(mark, 'title', title)
  setAttr(mark, 'aria-label', title)
  if (mark.textContent !== status) mark.textContent = status
}

function createMark (status, title) {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null
  const mark = document.createElement('span')
  updateMark(mark, status, title)
  return mark
}

function badgeRow (row, status) {
  const title = titleOf(status)
  let mark = null
  try { mark = row.querySelector?.(MARK_SELECTOR) ?? null } catch { mark = null }
  if (mark === null) {
    const created = createMark(status, title)
    if (created === null) return
    const target = accessoryOf(row) ?? row
    target.appendChild(created)
    return
  }
  updateMark(mark, status, title)
}

function decorateTree (tree, state) {
  const rows = rowsOf(tree)
  for (const row of rows) {
    if (row.getAttribute('data-files-entry') !== 'file') {
      removeMark(row)
      continue
    }
    const rowPath = row.getAttribute('data-files-path')
    const relative = typeof rowPath === 'string' ? relativePathOf(rowPath, state.root) : null
    const status = relative === null ? undefined : state.entries.get(relative.key)
    if (typeof status !== 'string' || !STATUS_LETTERS.has(status)) removeMark(row)
    else badgeRow(row, status)
  }
}

function stateFor (info) {
  let state = states.get(info.key)
  if (state === undefined) {
    state = {
      key: info.key,
      root: info.root,
      sessionId: info.sessionId,
      entries: new Map(),
      rowSignature: null,
      visible: false,
      inFlight: false,
      pending: false,
      dirty: false,
      loaded: false,
      lastStartAt: 0,
      failureUntil: 0,
      dirtyTimer: 0,
      throttleTimer: 0,
      failureTimer: 0,
      alive: true,
    }
    states.set(info.key, state)
  }
  return state
}

function disposeState (state) {
  state.alive = false
  clearTimer(state.dirtyTimer)
  clearTimer(state.throttleTimer)
  clearTimer(state.failureTimer)
  state.dirtyTimer = 0
  state.throttleTimer = 0
  state.failureTimer = 0
}

function applyToTrees (key, state) {
  for (const tree of treeContainers()) {
    const info = treeInfo(tree)
    if (info !== null && info.key === key) decorateTree(tree, state)
  }
}

function clearTreeBadges () {
  for (const tree of treeContainers()) {
    for (const row of rowsOf(tree)) removeMark(row)
  }
}

function scheduleFailureRetry (state) {
  clearTimer(state.failureTimer)
  state.failureTimer = setTimer(() => {
    state.failureTimer = 0
    requestRefresh(state, 'retry')
  }, BACKOFF_MS)
}

function applyStatusPayload (state, payload) {
  const windows = windowsRoot(normalizedPath(state.root).replace(/\/+$/u, '') || '/')
  const entries = new Map()
  const list = Array.isArray(payload?.entries) ? payload.entries : []
  for (const entry of list) {
    if (entry === null || typeof entry !== 'object') continue
    const status = entry.status
    if (typeof status !== 'string' || !STATUS_LETTERS.has(status)) continue
    const key = entryKey(entry.path, windows)
    if (key !== null) entries.set(key, status)
  }
  state.entries = entries
  state.loaded = true
  state.failureUntil = 0
  clearTimer(state.failureTimer)
  state.failureTimer = 0
  applyToTrees(state.key, state)
}

function failState (state) {
  state.entries = new Map()
  state.loaded = true
  state.failureUntil = Date.now() + BACKOFF_MS
  applyToTrees(state.key, state)
  scheduleFailureRetry(state)
}

async function fetchState (state) {
  const live = liveBundle()
  if (typeof live?.fetchJson !== 'function' || typeof live?.API?.gitStatus !== 'string') {
    throw new Error('git status API unavailable')
  }
  const query = `?session=${encodeURIComponent(state.sessionId)}&root=${encodeURIComponent(state.root)}`
  const payload = await live.fetchJson(`${live.API.gitStatus}${query}`)
  if (!installed || !state.alive || states.get(state.key) !== state) return
  if (payload?.ok !== true || payload?.available !== true) {
    failState(state)
    return
  }
  applyStatusPayload(state, payload)
}

function finishRefresh (state) {
  state.inFlight = false
  if (state.pending) {
    state.pending = false
    requestRefresh(state, 'pending')
  }
}

function serverRefresh (state) {
  state.inFlight = true
  state.pending = false
  state.lastStartAt = Date.now()
  fetchState(state)
    .catch(() => { if (state.alive) failState(state) })
    .finally(() => { finishRefresh(state) })
}

function throttleRefresh (state, now) {
  if (state.pending) return
  state.pending = true
  const wait = Math.max(0, state.lastStartAt + THROTTLE_MS - now)
  clearTimer(state.throttleTimer)
  state.throttleTimer = setTimer(() => {
    state.throttleTimer = 0
    if (!state.alive) return
    state.pending = false
    requestRefresh(state, 'throttle')
  }, wait)
}

function requestRefresh (state, reason) {
  if (!installed || state === undefined || !state.alive) return
  if (!pageVisible() || !state.visible) return
  const now = Date.now()
  if (state.inFlight) {
    state.pending = true
    return
  }
  if (now < state.failureUntil) return
  if (state.lastStartAt > 0 && now - state.lastStartAt < THROTTLE_MS) {
    throttleRefresh(state, now)
    return
  }
  clearTimer(state.throttleTimer)
  state.throttleTimer = 0
  serverRefresh(state)
}

function scheduleRowRefresh (state) {
  if (!state.dirty || state.dirtyTimer !== 0) return
  state.dirtyTimer = setTimer(() => {
    state.dirtyTimer = 0
    if (!state.alive || !state.dirty) return
    if (!pageVisible() || !state.visible) return
    state.dirty = false
    requestRefresh(state, 'rows')
  }, ROWS_DEBOUNCE_MS)
}

function updateStateForTree (state, tree) {
  const signature = rowSignature(tree)
  if (state.rowSignature === null) {
    state.rowSignature = signature
    requestRefresh(state, 'appear')
    return
  }
  if (signature !== state.rowSignature) {
    state.rowSignature = signature
    state.dirty = true
    scheduleRowRefresh(state)
  }
}

function stopTicker () {
  if (ticker === 0) return
  if (typeof window !== 'undefined' && typeof window.clearInterval === 'function') {
    window.clearInterval(ticker)
  }
  ticker = 0
}

function tick () {
  if (!installed) return
  if (!pageVisible()) {
    stopTicker()
    return
  }
  passGitStatusMarks()
  for (const state of states.values()) {
    if (state.visible) requestRefresh(state, 'poll')
  }
}

function ensureTicker () {
  if (!installed || typeof window === 'undefined' || typeof window.setInterval !== 'function') return
  const anyVisible = pageVisible() && [...states.values()].some(state => state.visible)
  if (!anyVisible) {
    stopTicker()
    return
  }
  if (ticker !== 0) return
  ticker = window.setInterval(tick, POLL_MS)
}

function pruneStates (seen) {
  for (const [key, state] of states) {
    if (seen.has(key)) continue
    disposeState(state)
    states.delete(key)
  }
}

/**
 * Discover visible file trees, reconcile their badge rows, and let the state
 * machine schedule its single coalesced refresh. Safe to call on every marks
 * pass: repeated decoration is a no-op and never starts a network request.
 */
function passGitStatusMarks () {
  if (!installed) return
  const seen = new Set()
  for (const tree of treeContainers()) {
    const info = treeInfo(tree)
    if (info === null) {
      for (const row of rowsOf(tree)) removeMark(row)
      continue
    }
    const state = stateFor(info)
    const wasVisible = state.visible
    const hadTree = state.rowSignature !== null
    state.visible = treeVisible(tree)
    seen.add(info.key)
    decorateTree(tree, state)
    updateStateForTree(state, tree)
    if (hadTree && !wasVisible && state.visible) requestRefresh(state, 'visible')
  }
  pruneStates(seen)
  ensureTicker()
}

function refreshAll (reason) {
  passGitStatusMarks()
  for (const state of states.values()) {
    if (!state.visible || !pageVisible()) continue
    if (state.dirty) {
      state.dirty = false
      clearTimer(state.dirtyTimer)
      state.dirtyTimer = 0
    }
    requestRefresh(state, reason)
  }
  ensureTicker()
}

function onWake () {
  if (!installed) return
  if (pageVisible()) refreshAll('wake')
  else stopTicker()
}

function installListeners () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {}
  const onVisibility = () => onWake()
  window.addEventListener('focus', onWake)
  document.addEventListener('visibilitychange', onVisibility)
  return () => {
    window.removeEventListener('focus', onWake)
    document.removeEventListener('visibilitychange', onVisibility)
  }
}

/** Start the file-tree status decoration and its timers. */
function installGitStatusMarks (ctx) {
  if (installed) stopGitStatusMarks()
  marksCtx = ctx
  installed = true
  states = new Map()
  removeListeners = installListeners()
  passGitStatusMarks()
  ensureTicker()
  return stopGitStatusMarks
}

/** Stop timers/listeners and drop our own badge nodes. */
function stopGitStatusMarks () {
  if (!installed) return
  installed = false
  stopTicker()
  for (const state of states.values()) disposeState(state)
  states = new Map()
  try { removeListeners() } catch { /* teardown best effort */ }
  removeListeners = () => {}
  clearTreeBadges()
  marksCtx = undefined
}

export {
  installGitStatusMarks,
  stopGitStatusMarks,
  passGitStatusMarks,
  refreshAll as refreshGitStatusMarks,
  relativePathOf,
  applyStatusPayload,
  POLL_MS,
  THROTTLE_MS,
  ROWS_DEBOUNCE_MS,
  BACKOFF_MS,
}
