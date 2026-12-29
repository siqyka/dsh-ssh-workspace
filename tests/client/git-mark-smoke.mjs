/**
 * File-tree Git status badges, driven through the REAL marks chunk.
 *
 * Run: node tests/client/git-mark-smoke.mjs
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { unfoldRemoteSpelling } from '../../src/core/protocol.js'
import { makeTreeDom } from '../support/tree-dom.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '../..')
const marksSource = readFileSync(path.join(pluginRoot, 'lib', 'client', 'client.marks.js'), 'utf8')

let passed = 0
let failed = 0
function check (label, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${label}`)
    return
  }
  failed += 1
  console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
}

console.log('\n=== git mark smoke ===\n')

const titles = Object.freeze({
  'gitMark.M': '已修改',
  'gitMark.A': '新增',
  'gitMark.D': '已删除',
  'gitMark.R': '已重命名',
  'gitMark.U': '未跟踪',
  'gitMark.!': '冲突',
})

const settle = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve() }

function makeWorld (options = {}) {
  const dom = makeTreeDom()
  let now = 1_000_000
  let nextTimer = 1
  const timers = new Map()
  class ClockDate extends Date {
    static now () { return now }
  }
  const setTimer = (fn, ms = 0, every = null) => {
    const id = nextTimer
    nextTimer += 1
    timers.set(id, { id, fn, at: now + Math.max(0, Number(ms) || 0), every })
    return id
  }
  const clearTimer = id => { timers.delete(id) }
  dom.window.setTimeout = (fn, ms) => setTimer(fn, ms)
  dom.window.clearTimeout = clearTimer
  dom.window.setInterval = (fn, ms) => setTimer(fn, ms, Math.max(1, Number(ms) || 0))
  dom.window.clearInterval = clearTimer
  dom.window.addEventListener = (name, fn) => {
    const list = dom.window.listeners.get(name) ?? []
    list.push(fn)
    dom.window.listeners.set(name, list)
  }
  dom.window.removeEventListener = () => {}
  dom.window.listeners = new Map()
  dom.window.fire = (name) => { for (const fn of dom.window.listeners.get(name) ?? []) fn() }
  dom.document.visibilityState = options.visibility ?? 'visible'

  const fetchCalls = []
  let responder = options.responder ?? (() => Promise.resolve({ ok: true, available: true, entries: [] }))
  const bundle = {
    API: { gitStatus: '/api/dsh-ssh-workspace/git-status', status: '/api/dsh-ssh-workspace/status' },
    fetchJson: (url) => {
      if (!url.startsWith(bundle.API.gitStatus)) {
        return Promise.resolve({ workspaces: [], disabled: [], disabledHosts: [], unconfirmedHosts: [] })
      }
      fetchCalls.push(url)
      return responder(url)
    },
    TREE_ROW_SELECTOR: '[data-files-entry][data-files-path]',
    unfoldRemoteSpelling,
    rowReferenceKind: () => null,
    REMOTE_MARK_VIEWBOX: '10.5 6.25 11.5 15',
  }
  const requireStub = (specifier) => {
    if (specifier === '@shiqyka/dsh-ssh-workspace') return bundle
    throw new Error(`unexpected require: ${specifier}`)
  }

  const context = vm.createContext({
    window: dom.window,
    document: dom.document,
    Element: class {},
    Node: class {},
    MutationObserver: dom.MutationObserver,
    console,
    Date: ClockDate,
    Map, Set, WeakMap, Symbol, Object, Array, String, Number, Boolean, Math, JSON, RegExp, Error,
    setTimeout: dom.window.setTimeout,
    clearTimeout: dom.window.clearTimeout,
    setInterval: dom.window.setInterval,
    clearInterval: dom.window.clearInterval,
    requestAnimationFrame: dom.window.requestAnimationFrame,
    globalThis: {},
  })
  context.globalThis = context
  let registration = null
  context.window.__ModuleLoader__ = { load: reg => { registration = reg } }
  vm.runInContext(marksSource, context, { filename: 'client.marks.js' })
  const exports = registration.factory(requireStub)
  const locale = options.titles === null
    ? {}
    : {
        bind: (namespace) => (key) => {
          if (namespace !== 'dsh-ssh-workspace') return key
          return options.titles?.[key] ?? titles[key] ?? key
        },
      }
  const ctx = { locale, on: () => {}, effect: () => {}, get: () => undefined }

  const tree = dom.make({
    tag: 'aside',
    attrs: { 'data-files-state': 'tree', 'data-files-root': options.root ?? 'ssh://box/repo' },
  })
  const owner = dom.make({
    tag: 'div',
    attrs: { 'data-sidebar-right-session': options.session ?? 'sess-1' },
    children: [{ tag: 'div', children: [] }],
  })
  owner.appendChild(tree)
  dom.document.body.appendChild(owner)
  if (options.hiddenTree === true) tree.setAttribute('hidden', '')

  let cleanup = null
  const world = {
    dom,
    exports,
    ctx,
    tree,
    owner,
    fetchCalls,
    setResponder (fn) { responder = fn },
    install () { cleanup = exports.installRemoteWorkspaceMarks(ctx) },
    stop () { if (cleanup !== null) cleanup(); cleanup = null },
    advance (ms) {
      const target = now + ms
      for (;;) {
        const due = [...timers.values()]
          .filter(timer => timer.at <= target)
          .sort((a, b) => a.at - b.at || a.id - b.id)[0]
        if (due === undefined) break
        now = due.at
        if (due.every !== null) due.at = now + due.every
        else timers.delete(due.id)
        due.fn()
      }
      now = target
    },
    runPass () {
      exports.scheduleRemoteMarks()
      world.advance(200)
      dom.raf()
    },
    settle,
  }
  return world
}

function addRow (world, { path: rowPath, entry = 'file', accessory = true }) {
  const li = world.dom.make({
    tag: 'li',
    attrs: { 'data-files-entry': entry, 'data-files-path': rowPath },
  })
  const rowDiv = world.dom.make({ tag: 'div', attrs: { class: 'row' } })
  const action = world.dom.make({ tag: 'button', attrs: { class: 'action' } })
  rowDiv.appendChild(action)
  let accessoryEl = null
  if (accessory) {
    accessoryEl = world.dom.make({ tag: 'div', attrs: { class: 'X_accessory' } })
    rowDiv.appendChild(accessoryEl)
  }
  li.appendChild(rowDiv)
  world.tree.appendChild(li)
  return { li, rowDiv, action, accessory: accessoryEl, path: rowPath }
}

function markIn (row) {
  return row.querySelector('[data-sshwsp-git-mark]')
}

function accessoryIn (row) {
  return row.querySelectorAll('div').find(div => String(div.getAttribute('class') ?? div.className).includes('_accessory')) ?? null
}

console.log('[remote tree: first pass, path normalization and idempotence]')
{
  const world = makeWorld({
    responder: () => Promise.resolve({
      ok: true,
      available: true,
      entries: [
        { path: 'src/a.js', status: 'M' },
        { path: 'src/b.js', status: 'U' },
        { path: 'no-accessory.txt', status: 'D' },
        { path: 'space file.txt', status: 'R' },
        { path: 'other/c.js', status: 'A' },
      ],
    }),
  })
  const a = addRow(world, { path: 'ssh://box/repo/src/a.js' })
  const b = addRow(world, { path: 'ssh://box/repo/ssh://box/repo/src/b.js' })
  const directory = addRow(world, { path: 'ssh://box/repo/src', entry: 'directory' })
  const outside = addRow(world, { path: 'ssh://box/other/c.js' })
  const fallback = addRow(world, { path: 'ssh://box/repo/no-accessory.txt', accessory: false })
  const spaced = addRow(world, { path: 'ssh://box/repo/space file.txt' })
  world.install()
  await settle()

  check('one initial status request is sent', world.fetchCalls.length === 1, String(world.fetchCalls.length))
  const url = world.fetchCalls[0] ?? ''
  check('...with the Session and tree root', url.includes('session=sess-1') && url.includes('root=ssh%3A%2F%2Fbox%2Frepo'), url)

  const markA = markIn(a.li)
  check('a modified file badge is inserted into the accessory', markA !== null && markA.parentNode === accessoryIn(a.li), markA === null ? 'no mark' : String(markA.parentNode?.className))
  check('...with the status letter and localized title', markA?.textContent === 'M' && markA?.getAttribute('title') === '已修改')
  check('...and the semantic class and idempotence attribute', markA !== null && markA.className.includes('sshwsp-git-mark-modified') && markA.getAttribute('data-sshwsp-git-mark') === '1' && markA.getAttribute('data-sshwsp-git-status') === 'M')

  const markB = markIn(b.li)
  check('a doubled remote spelling is unfolded before lookup', markB?.textContent === 'U' && markB?.getAttribute('title') === '未跟踪')
  check('a directory row has no badge', markIn(directory.li) === null)
  check('a row outside the tree root has no badge', markIn(outside.li) === null)
  const markFallback = markIn(fallback.li)
  check('a row without an accessory gets a badge at its end', markFallback !== null && markFallback.parentNode === fallback.li && markFallback.textContent === 'D')
  check('a path with a space is matched', markIn(spaced.li)?.textContent === 'R')
  check('the host action stays the first child of the row', a.rowDiv.children[0] === a.action && fallback.li.children[0] === fallback.rowDiv)

  const beforeNode = markA
  world.runPass()
  await settle()
  check('a repeated decoration pass sends no request', world.fetchCalls.length === 1, String(world.fetchCalls.length))
  check('...and keeps the same mark node and text', markIn(a.li) === beforeNode && beforeNode.textContent === 'M')

  world.advance(10000)
  await settle()
  check('the 10 second timer refreshes the visible root', world.fetchCalls.length === 2, String(world.fetchCalls.length))
  check('...without replacing the mark node', markIn(a.li) === beforeNode)
  world.stop()
}

console.log('[row changes: one second debounce and two second throttle]')
{
  let entries = [{ path: 'a.txt', status: 'M' }]
  const world = makeWorld({ responder: () => Promise.resolve({ ok: true, available: true, entries }) })
  const a = addRow(world, { path: 'ssh://box/repo/a.txt' })
  world.install()
  await settle()
  check('initial row is marked', markIn(a.li)?.textContent === 'M')
  entries = [...entries, { path: 'new.txt', status: 'A' }]
  const added = addRow(world, { path: 'ssh://box/repo/new.txt' })
  world.runPass()
  world.advance(500)
  await settle()
  check('a row change is not requested inside the one second debounce', world.fetchCalls.length === 1, String(world.fetchCalls.length))
  world.advance(2000)
  await settle()
  check('...and is requested after debounce/throttle', world.fetchCalls.length === 2, String(world.fetchCalls.length))
  check('...and the new row is decorated', markIn(added.li)?.textContent === 'A')
  world.stop()
}

console.log('[in-flight merge and trailing refresh]')
{
  const world = makeWorld({ responder: () => Promise.resolve({ ok: true, available: true, entries: [] }) })
  const first = addRow(world, { path: 'ssh://box/repo/a.txt' })
  world.install()
  await settle()
  const pending = []
  world.setResponder(() => new Promise(resolve => { pending.push(resolve) }))
  addRow(world, { path: 'ssh://box/repo/b.txt' })
  world.runPass()
  world.advance(2000)
  await settle()
  check('a dirty row change starts one request', world.fetchCalls.length === 2, String(world.fetchCalls.length))
  addRow(world, { path: 'ssh://box/repo/c.txt' })
  world.runPass()
  world.advance(1000)
  await settle()
  check('another row change while in flight does not start a second request', world.fetchCalls.length === 2, String(world.fetchCalls.length))
  pending[0]({
    ok: true,
    available: true,
    entries: [{ path: 'a.txt', status: 'M' }, { path: 'b.txt', status: 'A' }, { path: 'c.txt', status: 'U' }],
  })
  await settle()
  world.advance(2000)
  await settle()
  check('after the in-flight request finishes the trailing refresh runs once', world.fetchCalls.length === 3, String(world.fetchCalls.length))
  if (pending[1] !== undefined) {
    pending[1]({ ok: true, available: true, entries: [{ path: 'a.txt', status: 'M' }, { path: 'b.txt', status: 'A' }, { path: 'c.txt', status: 'U' }] })
    await settle()
  }
  check('all three rows end up decorated', markIn(first.li)?.textContent === 'M' && world.tree.querySelectorAll('[data-sshwsp-git-mark]').length === 3)
  world.stop()
}

console.log('[failures clear badges and back off 30 seconds]')
{
  let shouldFail = false
  const world = makeWorld({
    responder: () => shouldFail
      ? Promise.reject(new Error('network down'))
      : Promise.resolve({ ok: true, available: true, entries: [{ path: 'a.txt', status: 'M' }] }),
  })
  const row = addRow(world, { path: 'ssh://box/repo/a.txt' })
  world.install()
  await settle()
  check('the initial badge is present', markIn(row.li)?.textContent === 'M')
  shouldFail = true
  world.advance(10000)
  await settle()
  check('a failed poll clears the old badge', markIn(row.li) === null)
  check('...and the failure request was sent', world.fetchCalls.length === 2)
  world.advance(10000)
  await settle()
  check('the 20 second tick is blocked by the 30 second backoff', world.fetchCalls.length === 2, String(world.fetchCalls.length))
  world.advance(20000)
  await settle()
  check('the backoff retry fires after 30 seconds', world.fetchCalls.length === 3, String(world.fetchCalls.length))
  world.stop()
}

console.log('[visibility, hidden tree, locale fallback and cleanup]')
{
  const hiddenPage = makeWorld({ visibility: 'hidden' })
  addRow(hiddenPage, { path: 'ssh://box/repo/a.txt' })
  hiddenPage.install()
  await settle()
  check('a hidden page sends no request', hiddenPage.fetchCalls.length === 0, String(hiddenPage.fetchCalls.length))
  hiddenPage.dom.document.visibilityState = 'visible'
  hiddenPage.dom.document.dispatch('visibilitychange', {})
  await settle()
  check('returning to visible refreshes', hiddenPage.fetchCalls.length === 1, String(hiddenPage.fetchCalls.length))
  hiddenPage.stop()

  const hiddenTree = makeWorld({ hiddenTree: true })
  addRow(hiddenTree, { path: 'ssh://box/repo/a.txt' })
  hiddenTree.install()
  await settle()
  check('a hidden file tree sends no request', hiddenTree.fetchCalls.length === 0, String(hiddenTree.fetchCalls.length))
  hiddenTree.stop()

  const noLocale = makeWorld({ titles: null, responder: () => Promise.resolve({ ok: true, available: true, entries: [{ path: 'a.txt', status: 'M' }] }) })
  const row = addRow(noLocale, { path: 'ssh://box/repo/a.txt' })
  noLocale.install()
  await settle()
  check('a missing locale still uses the built-in Chinese tooltip', markIn(row.li)?.getAttribute('title') === '已修改')
  noLocale.stop()
  check('cleanup removes our own badge', markIn(row.li) === null)
}

console.log('[root switch and Windows local path]')
{
  let root = 'ssh://box/repo'
  const world = makeWorld({
    root,
    responder: (url) => Promise.resolve({
      ok: true,
      available: true,
      entries: url.includes(encodeURIComponent('ssh://box/repo2'))
        ? [{ path: 'x.txt', status: 'A' }]
        : [{ path: 'old.txt', status: 'M' }],
    }),
  })
  const oldRow = addRow(world, { path: 'ssh://box/repo/old.txt' })
  world.install()
  await settle()
  check('the old root is decorated', markIn(oldRow.li)?.textContent === 'M')
  root = 'ssh://box/repo2'
  world.tree.setAttribute('data-files-root', root)
  oldRow.li.setAttribute('data-files-path', 'ssh://box/repo2/x.txt')
  world.runPass()
  await settle()
  check('a root switch requests the new root', world.fetchCalls.length === 2 && world.fetchCalls[1].includes(encodeURIComponent('ssh://box/repo2')), JSON.stringify(world.fetchCalls))
  check('...and replaces the old status on the row', markIn(oldRow.li)?.textContent === 'A')
  world.stop()

  const local = makeWorld({
    root: 'C:\\Work\\Repo',
    responder: () => Promise.resolve({ ok: true, available: true, entries: [{ path: 'Sub/File.txt', status: 'R' }] }),
  })
  const caseRow = addRow(local, { path: 'c:\\work\\repo\\sub\\file.txt' })
  const outsideRow = addRow(local, { path: 'C:\\Work\\Repo2\\other.txt' })
  local.install()
  await settle()
  check('Windows local comparison is case-insensitive', markIn(caseRow.li)?.textContent === 'R', JSON.stringify(caseRow.li.getAttribute('data-files-path')))
  check('a sibling root is not matched', markIn(outsideRow.li) === null)
  local.stop()
}

console.log(`\n=== ${passed} passed, ${failed} failed ===`)
process.exit(failed === 0 ? 0 : 1)
