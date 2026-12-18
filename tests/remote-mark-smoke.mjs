/**
 * Does the sidebar mark survive a stale borrow?
 *
 * `client.marks.js` builds the remote-workspace glyph from a viewBox it borrows
 * from the icons chunk. That borrow used to be a destructure at factory time,
 * which freezes whatever the bundle exported at the moment the chunk was
 * materialized. When the chunk was materialized before the icons published, the
 * frozen value was `''` — and an svg with an empty viewBox draws its paths
 * outside a 16-unit box, so the sidebar showed a squashed sliver instead of the
 * mark (reported twice as "the remote workspace mark is broken again").
 *
 * This suite runs the REAL chunk against a small fake DOM and a fake bundle for
 * both orders, then pins the three behaviours that make the failure impossible:
 * reads happen at call time, an empty borrow falls back to the literal box, and
 * the mark keeps the size it was given.
 *
 * The marks chunk also borrows `unfoldRemoteSpelling`, and the browser copy of
 * that rule lives in `client.kernel.js` — hand-written, with no build step to
 * keep it in sync. The suite lifts the kernel function out of the shipped chunk
 * and runs the shared vector table against it and the Node version, so the
 * label repair below executes the mirror the page actually uses.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { unfoldRemoteSpelling as nodeUnfoldRemoteSpelling } from '../lib/core/protocol.js'
import { clientPartSource, clientRegion } from './support/client-source.mjs'
import { UNFOLD_VECTORS } from './support/unfold-vectors.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
const marksSource = readFileSync(path.join(pluginRoot, 'lib', 'client', 'client.marks.js'), 'utf8')
const iconsSource = readFileSync(path.join(pluginRoot, 'lib', 'client', 'client.icons.js'), 'utf8')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== remote mark smoke ===')

// The kernel chunk's mirror of `unfoldRemoteSpelling`, evaluated from the
// shipped text. An empty string means the marker moved, which must fail loudly.
let kernelUnfoldRemoteSpelling
let kernelUnfoldProblem
try {
  const lifted = clientRegion(pluginRoot, {
    start: '    function unfoldRemoteSpelling (absPath) {',
    end: "    /**\n     * Copy one row's remote path to the clipboard",
    text: clientPartSource(pluginRoot, 'client.kernel.js'),
  })
  if (lifted === '') throw new Error('the kernel chunk no longer contains the mirror')
  kernelUnfoldRemoteSpelling = new Function(`${lifted}; return unfoldRemoteSpelling`)()
} catch (error) {
  kernelUnfoldProblem = error instanceof Error ? error.message : String(error)
}
check('the kernel chunk ships an unfoldRemoteSpelling mirror', typeof kernelUnfoldRemoteSpelling === 'function', kernelUnfoldProblem)
if (typeof kernelUnfoldRemoteSpelling === 'function') {
  for (const vector of UNFOLD_VECTORS) {
    const browser = kernelUnfoldRemoteSpelling(vector.input)
    const node = nodeUnfoldRemoteSpelling(vector.input)
    check(`the kernel mirror matches the Node rule: ${vector.label}`,
      browser === node && node === vector.expected,
      `kernel=${JSON.stringify(browser)} node=${JSON.stringify(node)} expected=${JSON.stringify(vector.expected)}`)
  }
}

// ---------------------------------------------------------------- fake DOM --
const SVG_NS = 'http://www.w3.org/2000/svg'

class FakeNode {
  constructor (tagName, attrs = {}) {
    this.tagName = tagName
    this.nodeType = 1
    this.attributes = new Map(Object.entries(attrs))
    this.childNodes = []
    this.parentNode = null
    this.style = {}
    this.textContent = ''
    this.className = ''
  }

  getAttribute (name) { return this.attributes.has(name) ? this.attributes.get(name) : null }
  setAttribute (name, value) { this.attributes.set(name, String(value)) }
  hasAttribute (name) { return this.attributes.has(name) }
  removeAttribute (name) { this.attributes.delete(name) }

  get firstElementChild () { return this.childNodes.find(node => node.nodeType === 1) ?? null }
  get firstChild () { return this.childNodes[0] ?? null }
  get previousElementSibling () {
    if (this.parentNode === null) return null
    const siblings = this.parentNode.childNodes
    const index = siblings.indexOf(this)
    for (let at = index - 1; at >= 0; at -= 1) if (siblings[at].nodeType === 1) return siblings[at]
    return null
  }

  appendChild (child) { child.parentNode = this; this.childNodes.push(child); return child }
  after (node) {
    const siblings = this.parentNode === null ? [] : this.parentNode.childNodes
    const index = siblings.indexOf(this)
    if (index === -1) return
    node.parentNode = this.parentNode
    siblings.splice(index + 1, 0, node)
  }
  remove () {
    if (this.parentNode === null) return
    const siblings = this.parentNode.childNodes
    const index = siblings.indexOf(this)
    if (index !== -1) siblings.splice(index, 1)
    this.parentNode = null
  }

  matches (selector) { return matchSelector(this, selector) }
  closest (selector) {
    let node = this
    while (node !== null) {
      if (matchSelector(node, selector)) return node
      node = node.parentNode
    }
    return null
  }
  querySelector (selector) { return this.querySelectorAll(selector)[0] ?? null }
  querySelectorAll (selector) {
    const found = []
    const walk = node => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue
        if (matchSelector(child, selector)) found.push(child)
        walk(child)
      }
    }
    walk(this)
    return found
  }
}

/** The four selectors the pass actually uses, plus the two attribute forms. */
function matchSelector (node, selector) {
  if (node.nodeType !== 1) return false
  const trimmed = selector.trim()
  if (trimmed === 'svg[data-sshwsp-mark]') return node.tagName === 'svg' && node.hasAttribute('data-sshwsp-mark')
  if (trimmed === 'svg:not([data-sshwsp-mark])') return node.tagName === 'svg' && !node.hasAttribute('data-sshwsp-mark')
  const keyPrefix = /^\[data-row-key\^="([^"]*)"\]$/.exec(trimmed)
  if (keyPrefix !== null) return (node.getAttribute('data-row-key') ?? '').startsWith(keyPrefix[1])
  if (trimmed === '[role="menu"] button[role="menuitem"]') return false
  if (trimmed === 'button[aria-haspopup="menu"]') return false
  if (trimmed === '[class*="_hoverPath"]') return false
  if (trimmed === '[class*="_directory"]') return String(node.className ?? '').includes('_directory')
  if (trimmed === '[data-path-label]') return node.hasAttribute('data-path-label')
  if (trimmed === '[data-files-entry][data-files-path]') return false
  return false
}

// ------------------------------------------------------------- fake bundle --
function makeWorld (bundleValues) {
  const row = new FakeNode('div', { 'data-row-key': 'workspace:ws-1' })
  row.textContent = 'proj'
  const host = new FakeNode('div')
  const glyph = new FakeNode('svg', { width: '16', height: '16', class: 'dsh-icon' })
  host.appendChild(glyph)
  row.appendChild(host)

  // The Host's own file-panel header (a `PathLabel`): the directory segment is
  // one text node, the name another. Its directory is the DOUBLED spelling — the
  // Session directory joined to a path the Host did not consider absolute — so
  // the pass has something to repair as well as something to dress.
  const doubled = 'ssh://qiyk/home/q/proj/ssh://qiyk/home/q/proj/'
  const label = new FakeNode('div', { 'data-path-label': '' })
  const directory = new FakeNode('span')
  directory.className = '_directory'
  directory.childNodes = [{ nodeType: 3, data: doubled }]
  label.appendChild(directory)

  const document = {
    body: new FakeNode('body'),
    querySelectorAll: selector => {
      if (selector.startsWith('[data-row-key^="workspace:"]')) return [row]
      if (selector === '[data-path-label]') return [label]
      return []
    },
    createElementNS: (ns, tag) => new FakeNode(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
    visibilityState: 'visible',
  }
  const window = {
    setTimeout: (fn) => { fn(); return 1 },
    clearTimeout: () => {},
    requestAnimationFrame: (fn) => { fn(); return 1 },
    cancelAnimationFrame: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
  }
  const bundle = { ...bundleValues }
  const requireStub = specifier => {
    if (specifier === '@shiqyka/dsh-ssh-workspace') return bundle
    throw new Error(`unexpected require: ${specifier}`)
  }

  const context = vm.createContext({
    window, document, Element: FakeNode, Node: FakeNode, MutationObserver: class { observe () {} disconnect () {} },
    console, Date, Map, Set, WeakMap, Symbol, Object, Array, String, Number, Boolean, Math, JSON, RegExp, Error,
    setTimeout: window.setTimeout, clearTimeout: window.clearTimeout,
    requestAnimationFrame: window.requestAnimationFrame,
    globalThis: {},
  })
  context.globalThis = context
  let registration = null
  context.window.__ModuleLoader__ = { load: reg => { registration = reg } }
  vm.runInContext(marksSource, context, { filename: 'client.marks.js' })
  const exports = registration.factory(requireStub)
  const ctx = { slots: { inject: () => {}, register: () => {} }, on: () => {}, effect: () => {} }
  return { exports, bundle, host, glyph, row, label, directory, ctx }
}

function runPass (world) {
  world.exports.installRemoteWorkspaceMarks(world.ctx)
  world.exports.syncRemoteWorkspaceMarks([{ id: 'ws-1', path: 'ssh://qiyk/home/q/proj', title: 'proj' }], [], [])
}

function insertedMark (host) {
  return host.childNodes.find(node => node.nodeType === 1 && node.tagName === 'svg' && node.hasAttribute('data-sshwsp-mark')) ?? null
}

const FALLBACK = '10.5 6.25 11.5 15'

// 1. The borrow arrives empty (the shipped bug): the fallback box must be used.
{
  const world = makeWorld({ API: { status: '/status' }, fetchJson: async () => ({}), TREE_ROW_SELECTOR: 'x', rowReferenceKind: () => null, REMOTE_MARK_VIEWBOX: '' })
  runPass(world)
  const mark = insertedMark(world.host)
  check('an empty borrow still draws the full mark', mark !== null, 'no mark inserted')
  check('the fallback box is the shared one', mark?.getAttribute('viewBox') === FALLBACK, mark?.getAttribute('viewBox'))
  check('the replaced glyph is hidden', world.glyph.style.display === 'none', world.glyph.style.display)
  check('the mark keeps the glyph width', mark?.getAttribute('width') === '16', mark?.getAttribute('width'))
  check('the mark keeps the glyph class', mark?.getAttribute('class') === 'dsh-icon', mark?.getAttribute('class'))
  check('the mark cannot be squeezed by a long title', mark?.style.flexShrink === '0', mark?.style.flexShrink)
}

// 2. The borrow is live: the shared constant wins over the literal.
{
  const world = makeWorld({ API: { status: '/status' }, fetchJson: async () => ({}), TREE_ROW_SELECTOR: 'x', rowReferenceKind: () => null, REMOTE_MARK_VIEWBOX: '0 0 16 16' })
  runPass(world)
  const mark = insertedMark(world.host)
  check('a live borrow is used as-is', mark?.getAttribute('viewBox') === '0 0 16 16', mark?.getAttribute('viewBox'))
}

// 3. Reads happen at CALL time, not at factory time: filling the bundle after
//    the chunk was materialized must still reach the mark.
{
  const world = makeWorld({ API: { status: '/status' }, fetchJson: async () => ({}), TREE_ROW_SELECTOR: 'x', rowReferenceKind: () => null, REMOTE_MARK_VIEWBOX: '' })
  world.bundle.REMOTE_MARK_VIEWBOX = '0 0 16 16'
  runPass(world)
  const mark = insertedMark(world.host)
  check('a late publish reaches the mark', mark?.getAttribute('viewBox') === '0 0 16 16', mark?.getAttribute('viewBox'))
}

// 3b. A doubled spelling in the Host's own path label is repaired before it is
//     dressed. The Host joins a path it does not consider absolute to the
//     Session directory, so the label can arrive as `ssh://box/root/` twice;
//     dressing THAT with the alias separator would present a wrong path as if
//     it were deliberate.
{
  const world = makeWorld({
    API: { status: '/status' },
    fetchJson: async () => ({}),
    TREE_ROW_SELECTOR: 'x',
    rowReferenceKind: () => null,
    REMOTE_MARK_VIEWBOX: '',
    unfoldRemoteSpelling: kernelUnfoldRemoteSpelling ?? nodeUnfoldRemoteSpelling,
  })
  runPass(world)
  const text = world.directory.childNodes[0].data
  check('a doubled directory collapses to one spelling', text === 'ssh://qiyk@/home/q/proj/', text)
  check('...and the label carries exactly one ssh:// prefix',
    (text.match(/ssh:\/\//gu) ?? []).length === 1, text)
}

// 4. The chunk must not copy the borrows at factory time again.
check('the chunk reads the bundle through a call-time accessor', /const bundle = \(\) => require\('@shiqyka\/dsh-ssh-workspace'\)/.test(marksSource))
check('no destructure of the bundle at factory time', !/const \{[^}]*\}\s*=\s*require\('@shiqyka\/dsh-ssh-workspace'\)/.test(marksSource))

// 5. The fallback literal must stay the same box the icons chunk draws in.
{
  const iconsViewBox = /const REMOTE_MARK_VIEWBOX = '([^']+)'/.exec(iconsSource)?.[1]
  check('the fallback equals the icons viewBox', iconsViewBox === FALLBACK, `${iconsViewBox} vs ${FALLBACK}`)
  check('the fallback is used by the mark', /mark\.setAttribute\('viewBox', markViewBox\(\)\)/.test(marksSource))
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
