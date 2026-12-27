/**
 * System-file drops onto DSH's own Files tree: the SHIPPED target resolver runs
 * against a DOM double shaped like the host's rows, and the document-capture
 * wiring is pinned at the source so a browser drop never reaches the host's
 * attachment intake.
 *
 * Run: node tests/client/tree-os-drop-smoke.mjs
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { clientSource } from '../support/client-source.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '../..')
const source = clientSource(pluginRoot)

let passed = 0
const failures = []
function check (name, condition, detail) {
  if (condition) { passed += 1; console.log(`  PASS  ${name}`) } else {
    failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== tree os drop smoke ===\n')

function functionText (name) {
  // An `async function name (` also matches the plain pattern five characters
  // in; taking the async spelling first keeps the `async` in the slice, or a
  // lifted body with `await` inside stops parsing.
  const asyncAt = source.indexOf(`async function ${name} (`)
  const start = asyncAt >= 0 ? asyncAt : source.indexOf(`function ${name} (`)
  if (start < 0) throw new Error(`client.js does not define ${name}()`)
  const open = source.indexOf('{', start)
  let depth = 0
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`unbalanced braces in ${name}()`)
}

// ---- a small DOM double ----------------------------------------------------

/** Parse the selector subset these functions actually use. */
function selectorParts (selector) {
  return String(selector).split(',').map(part => {
    const tag = /^[a-zA-Z][\w-]*/u.exec(part)?.[0]?.toLowerCase() ?? null
    const attrs = []
    const attrRe = /\[([\w-]+)(?:="([^"]*)")?\]/gu
    for (const match of part.matchAll(attrRe)) attrs.push({ name: match[1], value: match[2] ?? null })
    return { tag, attrs }
  })
}

function selectorMatches (element, selector) {
  return selectorParts(selector).some(part => {
    if (part.tag !== null && element.tagName.toLowerCase() !== part.tag) return false
    for (const attr of part.attrs) {
      const value = element.getAttribute(attr.name)
      if (value === null) return false
      if (attr.value !== null && value !== attr.value) return false
    }
    return true
  })
}

class FakeElement {
  constructor (tagName, attrs = {}, children = []) {
    this.tagName = tagName.toUpperCase()
    this.attributes = new Map(Object.entries(attrs).map(([key, value]) => [key, String(value)]))
    this.children = []
    this.parentNode = null
    const properties = new Map()
    this.style = {
      setProperty (name, value) { properties.set(name, String(value)) },
      removeProperty (name) { properties.delete(name) },
      getPropertyValue (name) { return properties.get(name) ?? '' },
    }
    for (const child of children) this.append(child)
  }

  getAttribute (name) { return this.attributes.has(name) ? this.attributes.get(name) : null }
  setAttribute (name, value) { this.attributes.set(name, String(value)) }
  hasAttribute (name) { return this.attributes.has(name) }
  removeAttribute (name) { this.attributes.delete(name) }

  append (...children) {
    for (const child of children) {
      child.parentNode = this
      this.children.push(child)
    }
    return this
  }

  contains (node) {
    if (node === this) return true
    return this.children.some(child => child.contains(node))
  }

  closest (selector) {
    let node = this
    while (node !== null) {
      if (selectorMatches(node, selector)) return node
      node = node.parentNode
    }
    return null
  }

  querySelectorAll (selector) {
    const found = []
    const walk = (node) => {
      for (const child of node.children) {
        if (selectorMatches(child, selector)) found.push(child)
        walk(child)
      }
    }
    walk(this)
    return found
  }

  querySelector (selector) { return this.querySelectorAll(selector)[0] ?? null }
}

class FakeDocument {
  constructor () {
    this.body = new FakeElement('body')
    this.created = []
  }

  querySelectorAll (selector) {
    const found = []
    if (selectorMatches(this.body, selector)) found.push(this.body)
    for (const child of this.body.querySelectorAll(selector)) found.push(child)
    return found
  }

  querySelector (selector) { return this.querySelectorAll(selector)[0] ?? null }

  createElement (tagName) {
    const node = new FakeElement(tagName)
    this.created.push(node)
    return node
  }
}

function makeDirectory (document, remotePath, options = {}) {
  const li = new FakeElement('li', { 'data-files-entry': 'directory', 'data-files-path': remotePath })
  const expanded = options.expanded === true || (options.children?.length ?? 0) > 0
  const button = new FakeElement('button', { 'aria-expanded': String(expanded) })
  li.append(button)
  if (expanded) {
    const ul = new FakeElement('ul')
    for (const child of options.children ?? []) ul.append(child.li)
    li.append(ul)
    return { li, button, ul }
  }
  return { li, button, ul: null }
}

function makeFileLike (document, kind, remotePath) {
  const li = new FakeElement('li', { 'data-files-entry': kind, 'data-files-path': remotePath })
  const button = new FakeElement('button')
  li.append(button)
  return { li, button }
}

/** A dropped file entry: `file()` answers the File-like the browser would hand over. */
function fakeFileEntry (name, size = 1) {
  const value = { name, size, lastModified: 1 }
  return {
    isDirectory: false,
    name,
    fileValue: value,
    file: (resolve) => resolve(value),
  }
}

/**
 * A dropped directory entry whose reader answers in batches, like Chromium's
 * 100-entry cap; looping `readEntries` to empty is what keeps a big folder whole.
 */
function fakeDirectoryEntry (name, children = [], batch = 100) {
  return {
    isDirectory: true,
    name,
    createReader () {
      let at = 0
      return {
        readEntries (resolve) {
          const slice = children.slice(at, at + batch)
          at += slice.length
          resolve(slice)
        },
      }
    },
  }
}

/** One DataTransferItem double for an entry (or a missing entry, for the legacy path). */
function fakeItem (entry, fileValue) {
  return {
    kind: 'file',
    webkitGetAsEntry: () => entry,
    getAsFile: () => fileValue ?? entry?.fileValue ?? null,
  }
}

function makeTree (root, rows = [], options = {}) {
  const document = new FakeDocument()
  const attrs = { 'data-files-state': 'tree' }
  if (root !== null) attrs['data-files-root'] = root
  const tree = new FakeElement('div', attrs)
  const body = new FakeElement('div', { 'data-files-body': '1' })
  tree.append(body)
  for (const row of rows) body.append(row)
  // The host wraps the tree in the panel page; its header carries the path
  // label. Both are the same drop destination, so the double keeps that shape.
  const page = new FakeElement('div', { 'data-files-page': '1' })
  const header = new FakeElement('div')
  const label = new FakeElement('span', { 'data-path-label': '1' })
  header.append(label)
  const content = new FakeElement('div')
  content.append(tree)
  page.append(header, content)
  document.body.append(page)
  return { document, tree, body, page, header, label }
}

function planText (plan) {
  if (plan === null || plan === undefined) return 'null'
  return JSON.stringify({
    alias: plan.alias,
    dir: plan.dir,
    refusal: plan.refusal,
    root: plan.root,
    highlight: plan.highlight?.tagName ?? null,
  })
}

function makeApi (document, overrides = {}) {
  const calls = { enqueues: [], notices: [] }
  const translate = (key, params) => key + (params === undefined ? '' : ':' + JSON.stringify(params))
  const notifyUser = (input) => { calls.notices.push(input) }
  const toastError = (text, detail, code) => ({ text, detail, code })
  const enqueueUploads = overrides.enqueueUploads ?? ((alias, dir, files) => {
    calls.enqueues.push({ alias, dir, files })
    return { accepted: files, rejected: [] }
  })
  const oversizeTransferText = (rejected) => 'oversize:' + rejected.map(file => file.name).join(',')
  // The policy gate runs before anything is queued; the decision logic itself
  // is driven by transfer-conflict-smoke against the real code.
  const decideUploadOnConflict = overrides.decideUploadOnConflict ?? (async () => ({}))
  const fetchImpl = overrides.fetch ?? (async () => ({ ok: true, status: 200 }))
  const savedViewPreferences = overrides.savedViewPreferences ?? { transferPolicy: 'ask' }
  const API = {
    mkdir: '/api/dsh-ssh-workspace/mkdir',
    transferProbe: '/api/dsh-ssh-workspace/transfer-probe',
  }
  const factory = new Function(
    'Element', 'document', 'translate', 'notifyUser', 'toastError', 'enqueueUploads',
    'oversizeTransferText', 'decideUploadOnConflict', 'fetch', 'API', 'savedViewPreferences',
    `
    const OS_TREE_SELECTOR = '[data-files-state="tree"]'
    const OS_PAGE_SELECTOR = '[data-files-page]'
    const TREE_ROW_SELECTOR = '[data-files-entry][data-files-path]'
    const TREE_BODY_SELECTOR = '[data-files-body]'
    const OS_DROP_ATTR = 'data-sshwsp-osdrop'
    const OS_DROP_TREE_MEMBER_LIMIT = 20000
    ${functionText('unfoldRemoteSpelling')}
    ${functionText('remoteTargetOf')}
    ${functionText('remoteDirOf')}
    ${functionText('joinRemoteDir')}
    ${functionText('relativeDirOf')}
    ${functionText('dropFolderNames')}
    ${functionText('uploadEntryOf')}
    ${functionText('transferPolicyOf')}
    ${functionText('droppedTreeFolders')}
    ${functionText('treeUploadNote')}
    ${functionText('uploadProbeGroups')}
    ${functionText('mkdirRemoteDir')}
    ${functionText('ensureDroppedDirs')}
    ${functionText('queueTreeUploads')}
    ${functionText('osDropPlan')}
    ${functionText('treeSessionOfContainer')}
    ${functionText('dropHighlightOf')}
    ${functionText('filesTransferOf')}
    ${functionText('droppedMemberWithinLimit')}
    ${functionText('markDroppedFileAncestors')}
    ${functionText('droppedTreeDepth')}
    ${functionText('readDroppedDirectoryEntries')}
    ${functionText('readDroppedEntryFile')}
    ${functionText('finishDroppedTree')}
    ${functionText('walkDroppedDirectory')}
    ${functionText('walkDroppedTree')}
    ${functionText('dropTreeInto')}
    ${functionText('clearOsDropHighlight')}
    ${functionText('setOsDropHighlight')}
    return { osDropPlan, dropHighlightOf, filesTransferOf, walkDroppedTree, dropTreeInto, queueTreeUploads, dropFolderNames, setOsDropHighlight, clearOsDropHighlight }
    `,
  )
  const api = factory(
    FakeElement, document, translate, notifyUser, toastError, enqueueUploads,
    oversizeTransferText, decideUploadOnConflict, fetchImpl, API, savedViewPreferences,
  )
  return { api, calls }
}

// ---- target resolution -----------------------------------------------------

console.log('[the target directory, including nested host rows]')
{
  const folded = makeDirectory(null, 'ssh://dev/home/dev/project')
  const tree = makeTree('ssh://dev/home/dev', [folded.li])
  const { api } = makeApi(tree.document)
  const plan = api.osDropPlan(folded.button)
  check('a folded directory row is its own destination',
    plan?.alias === 'dev' && plan?.dir === '/home/dev/project',
    planText(plan))
  check('...and its row button is the highlight',
    plan?.highlight === folded.button,
    String(plan?.highlight?.tagName))
}

{
  const expanded = makeDirectory(null, 'ssh://dev/home/dev/dir', { expanded: true })
  const tree = makeTree('ssh://dev/home/dev', [expanded.li])
  const { api } = makeApi(tree.document)
  const plan = api.osDropPlan(expanded.ul)
  check('blank space under an expanded directory belongs to that directory, not the root',
    plan?.dir === '/home/dev/dir',
    planText(plan))
  check('...and the outline is the owning row button, not the whole li',
    plan?.highlight === expanded.button,
    String(plan?.highlight?.tagName))
}

{
  const childFile = makeFileLike(null, 'file', 'ssh://dev/home/dev/dir/a.txt')
  const expanded = makeDirectory(null, 'ssh://dev/home/dev/dir', { children: [childFile] })
  const tree = makeTree('ssh://dev/home/dev', [expanded.li])
  const { api } = makeApi(tree.document)
  const plan = api.osDropPlan(childFile.button)
  check('a child file row uploads beside that file (its parent directory)',
    plan?.dir === '/home/dev/dir',
    planText(plan))
  check('...and highlights the parent directory row',
    plan?.highlight === expanded.button,
    String(plan?.highlight?.tagName))
}

{
  const childDir = makeDirectory(null, 'ssh://dev/home/dev/dir/sub', { expanded: true })
  const expanded = makeDirectory(null, 'ssh://dev/home/dev/dir', { children: [childDir] })
  const tree = makeTree('ssh://dev/home/dev', [expanded.li])
  const { api } = makeApi(tree.document)
  const plan = api.osDropPlan(childDir.button)
  check('a nested directory row uploads into that directory',
    plan?.dir === '/home/dev/dir/sub',
    planText(plan))
  check('...and highlights its own button',
    plan?.highlight === childDir.button,
    String(plan?.highlight?.tagName))
}

{
  const other = makeFileLike(null, 'other', 'ssh://dev/home/dev/dir/socket')
  const expanded = makeDirectory(null, 'ssh://dev/home/dev/dir', { children: [other] })
  const tree = makeTree('ssh://dev/home/dev', [expanded.li])
  const { api } = makeApi(tree.document)
  const plan = api.osDropPlan(other.button)
  check('the non-interactive `other` row means its parent directory',
    plan?.dir === '/home/dev/dir',
    planText(plan))
}

{
  const tree = makeTree('ssh://dev/home/dev')
  const { api } = makeApi(tree.document)
  const plan = api.osDropPlan(tree.body)
  check('the tree body itself is the workspace root',
    plan?.dir === '/home/dev' && plan?.highlight === tree.body,
    planText(plan))
}

{
  // The path label and the toolbar sit in the page header, OUTSIDE the tree
  // body. A drop there still belongs to this panel, so it goes to the tree root
  // rather than falling through to the composer attachment handler.
  const tree = makeTree('ssh://dev/home/dev')
  const { api } = makeApi(tree.document)
  const plan = api.osDropPlan(tree.label)
  check('the panel header is the tree root, not the composer',
    plan?.dir === '/home/dev' && plan?.alias === 'dev',
    planText(plan))
  check('...and outlines the tree body, which is what it targets',
    plan?.highlight === tree.body,
    String(plan?.highlight?.tagName))
  const loose = api.osDropPlan(tree.header)
  check('the whole header band resolves the same way',
    loose?.dir === '/home/dev',
    planText(loose))
}

{
  // A dialog can be portalled anywhere; a drop aimed at it must keep the
  // host's behaviour instead of being swallowed by this panel.
  const tree = makeTree('ssh://dev/home/dev')
  const { api } = makeApi(tree.document)
  const dialog = new FakeElement('div', { role: 'dialog' })
  const inner = new FakeElement('div')
  dialog.append(inner)
  tree.page.append(dialog)
  check('a drop inside a dialog is not claimed by the tree',
    api.osDropPlan(inner) === null)
}

{
  const tree = makeTree('ssh://dev/home/dev')
  const { api } = makeApi(tree.document)
  const outside = new FakeElement('div')
  tree.document.body.append(outside)
  const plan = api.osDropPlan(outside)
  check('outside the file panel is not intercepted', plan === null, planText(plan))
}

{
  // A page whose tree has not mounted yet has no root to resolve against.
  const page = new FakeElement('div', { 'data-files-page': '1' })
  const header = new FakeElement('span', { 'data-path-label': '1' })
  page.append(header)
  const document = new FakeDocument()
  document.body.append(page)
  const { api } = makeApi(document)
  check('a header with no tree behind it resolves nothing',
    api.osDropPlan(header) === null)
}

{
  const missingRoot = new FakeElement('div', { 'data-files-state': 'tree' })
  const emptyRoot = new FakeElement('div', { 'data-files-state': 'tree', 'data-files-root': '' })
  const document = new FakeDocument()
  document.body.append(missingRoot, emptyRoot)
  const { api } = makeApi(document)
  check('a missing root is not resolved', api.osDropPlan(missingRoot) === null)
  check('an empty root is not resolved', api.osDropPlan(emptyRoot) === null)
}

{
  const localRoot = 'F:\\project'
  const localTree = makeTree(localRoot, [
    makeFileLike(null, 'file', `${localRoot}\\a.txt`).li,
  ])
  const { api, calls } = makeApi(localTree.document)
  const target = localTree.body.querySelector('[data-files-entry="file"]')
  const plan = api.osDropPlan(target)
  check('a local workspace is refused explicitly, not turned into a composer attachment',
    plan?.refusal === 'local' && plan?.root === localRoot,
    planText(plan))
  check('...and resolving a target queues nothing', calls.enqueues.length === 0)
}

// ---- the gesture's content -------------------------------------------------

console.log('\n[files versus folders]')
{
  const fake = new FakeElement('div')
  const labelled = { dataTransfer: { types: ['Files'] } }
  const lower = { dataTransfer: { types: ['files'] } }
  const text = { dataTransfer: { types: ['text/plain'] } }
  const none = {}
  const api = makeApi(new FakeDocument()).api
  check('`Files` is recognized', api.filesTransferOf(labelled) === labelled.dataTransfer)
  check('the comparison is case-insensitive', api.filesTransferOf(lower) === lower.dataTransfer)
  check('a plain text drag is not an OS drop', api.filesTransferOf(text) === null)
  check('an event without dataTransfer is not an OS drop', api.filesTransferOf(none) === null)
  void fake
  void none
}

console.log('\n[walking a dropped tree]')
{
  const api = makeApi(new FakeDocument()).api
  const tree = fakeDirectoryEntry('src', [
    fakeFileEntry('a.txt', 5),
    fakeDirectoryEntry('sub', [
      fakeFileEntry('b.txt', 6),
      fakeDirectoryEntry('deep', [fakeFileEntry('c.txt', 7)]),
    ]),
    fakeDirectoryEntry('empty', []),
  ])
  const walked = await api.walkDroppedTree([fakeItem(tree)])
  check('a nested folder keeps its relative path on every file',
    JSON.stringify(walked.files.map(entry => entry.relPath)) ===
      JSON.stringify(['src/a.txt', 'src/sub/b.txt', 'src/sub/deep/c.txt']),
    JSON.stringify(walked.files.map(entry => entry.relPath)))
  check('...and only the directory with no file descendant is listed for mkdir',
    JSON.stringify(walked.dirs) === JSON.stringify(['src/empty']),
    JSON.stringify(walked.dirs))
  check('...while the expanded-folder count covers every directory',
    walked.folders === 4, String(walked.folders))
  check('...and nothing is reported unreadable',
    walked.unreadable.length === 0 && walked.overflow !== true,
    JSON.stringify({ unreadable: walked.unreadable, overflow: walked.overflow }))
}

{
  const api = makeApi(new FakeDocument()).api
  const plain = fakeFileEntry('a.txt', 3)
  const walked = await api.walkDroppedTree([fakeItem(plain)])
  check('a plain file keeps its own name as the relative path',
    walked.files.length === 1 && walked.files[0]?.relPath === 'a.txt' && walked.dirs.length === 0,
    JSON.stringify(walked.files.map(entry => entry.relPath)))

  const legacy = { kind: 'file', webkitGetAsEntry: () => null, getAsFile: () => ({ name: 'b.txt', size: 2 }) }
  const fallback = await api.walkDroppedTree([legacy])
  check('a missing entry API degrades to a single file, not a crash',
    fallback.files.length === 1 && fallback.files[0]?.relPath === 'b.txt',
    JSON.stringify(fallback.files.map(entry => entry.relPath)))

  const throws = { kind: 'file', webkitGetAsEntry: () => { throw new Error('entry unavailable') }, getAsFile: () => ({ name: 'c.txt', size: 1 }) }
  const degraded = await api.walkDroppedTree([throws])
  check('a throwing entry API also degrades to a single file',
    degraded.files.length === 1 && degraded.files[0]?.relPath === 'c.txt')
}

{
  const api = makeApi(new FakeDocument()).api
  const many = Array.from({ length: 250 }, (_, index) => fakeFileEntry(`f${index}.txt`, 1))
  const walked = await api.walkDroppedTree([fakeItem(fakeDirectoryEntry('big', many, 100))])
  check('readEntries is looped to empty: 250 children in 100-entry batches are all kept',
    walked.files.length === 250 && walked.files.at(-1)?.relPath === 'big/f249.txt',
    JSON.stringify({ count: walked.files.length, last: walked.files.at(-1)?.relPath }))
}

{
  const api = makeApi(new FakeDocument()).api
  const many = Array.from({ length: 20001 }, (_, index) => fakeFileEntry(`f${index}.txt`, 1))
  const walked = await api.walkDroppedTree([fakeItem(fakeDirectoryEntry('huge', many, 1000))])
  check('a tree over the 20,000-member cap is flagged whole, never truncated',
    walked.overflow === true && walked.limit === 20000,
    JSON.stringify({ overflow: walked.overflow, limit: walked.limit, files: walked.files.length }))
}

{
  const mkdirs = []
  const document = new FakeDocument()
  const { api, calls } = makeApi(document, {
    fetch: async (url, init) => {
      mkdirs.push(JSON.parse(init.body))
      return { ok: true, status: 200 }
    },
  })
  const many = Array.from({ length: 20001 }, (_, index) => fakeFileEntry(`f${index}.txt`, 1))
  const plan = { alias: 'dev', dir: '/home/dev/dir', root: 'ssh://dev/home/dev/dir', sessionId: 's1' }
  await api.dropTreeInto(plan, [fakeItem(fakeDirectoryEntry('huge', many, 1000))], [])
  check('a drop over the cap is refused as ONE notice and queues nothing',
    calls.notices.filter(notice => notice?.code === 'SSHWSP-E-OSDROP-TREE').length === 1 &&
      calls.notices.some(notice => notice?.text === 'osdrop.tooMany:{"limit":20000}') &&
      calls.enqueues.length === 0 && mkdirs.length === 0,
    JSON.stringify({ notices: calls.notices, enqueues: calls.enqueues.length, mkdirs: mkdirs.length }))
}

{
  const mkdirs = []
  const document = new FakeDocument()
  const { api, calls } = makeApi(document, {
    fetch: async (url, init) => {
      mkdirs.push(JSON.parse(init.body))
      return { ok: true, status: 200 }
    },
  })
  const plan = { alias: 'dev', dir: '/home/dev/dir', root: 'ssh://dev/home/dev/dir', sessionId: 's1' }
  const tree = fakeDirectoryEntry('src', [
    fakeFileEntry('a.txt', 5),
    fakeDirectoryEntry('empty', []),
  ])
  await api.dropTreeInto(plan, [fakeItem(tree)], [])
  check('a dropped folder lands in the queue with its relative path and one mkdir for the empty dir',
    calls.enqueues.length === 1 && calls.enqueues[0].dir === '/home/dev/dir' &&
      calls.enqueues[0].files.length === 1 && calls.enqueues[0].files[0].relPath === 'src/a.txt' &&
      mkdirs.length === 2 && mkdirs[0].name === 'src' && mkdirs[0].path === 'ssh://dev/home/dev/dir' &&
      mkdirs[1].name === 'empty' && mkdirs[1].path === 'ssh://dev/home/dev/dir/src' &&
      mkdirs[0].root === 'ssh://dev/home/dev/dir' && mkdirs[0].sessionId === 's1',
    JSON.stringify({ enqueues: calls.enqueues, mkdirs }))
  check('...and the folder walk announces itself once',
    calls.notices.length === 1 && calls.notices[0] === 'osdrop.expanding',
    JSON.stringify(calls.notices))
}

// ---- the one upload queue ---------------------------------------------------

console.log('\n[queueing and the oversize refusal]')
{
  // Run the REAL enqueueUploads (not a stub) so dropping relativeDirOf or
  // putting a slash into `name` turns this suite red.
  const queuedItems = []
  const jobCalls = []
  const buildQueue = new Function(
    'splitOversizeFiles', 'enqueueTransferItems', 'randomHexId', 'runUploadJob', 'postFileInChunks', 'translate', 'notifyUser',
    `
    ${functionText('joinRemoteDir')}
    ${functionText('relativeDirOf')}
    ${functionText('uploadEntryOf')}
    ${functionText('enqueueUploads')}
    return { enqueueUploads }
    `,
  )
  const { enqueueUploads: realEnqueue } = buildQueue(
    (files) => ({ accepted: files, rejected: [] }),
    (items) => queuedItems.push(...items),
    () => 'id-1',
    (args) => { jobCalls.push(args) },
    async () => ({}),
    (key) => key,
    () => {},
  )
  realEnqueue('dev', '/app', [
    { file: { name: 'main.js', size: 12, lastModified: 3 }, relPath: 'src/util/main.js' },
    { file: { name: 'readme.md', size: 4, lastModified: 5 }, relPath: 'src/readme.md' },
  ])
  check('enqueueUploads gives nested files a remotePath under their relative directory',
    queuedItems.length === 2 &&
      queuedItems[0].remotePath === '/app/src/util/main.js' &&
      queuedItems[0].dir === '/app/src/util' &&
      queuedItems[1].remotePath === '/app/src/readme.md',
    JSON.stringify(queuedItems.map(item => ({ remotePath: item.remotePath, dir: item.dir }))))
  check('...while name stays a single base segment (no slash reaches the route)',
    queuedItems.every(item => item.name === item.file.name && !item.name.includes('/') && !item.name.includes('\\')),
    JSON.stringify(queuedItems.map(item => item.name)))
  queuedItems[0].run({ attempts: 1, resume: false, progress: () => {}, isCancelled: () => false, isPaused: () => false })
  check('...and the upload job posts chunks to that relative parent directory',
    jobCalls.length === 1 && jobCalls[0].dir === '/app/src/util' && jobCalls[0].alias === 'dev',
    JSON.stringify(jobCalls))

  const rootItems = []
  const buildRootQueue = new Function(
    'splitOversizeFiles', 'enqueueTransferItems', 'randomHexId', 'runUploadJob', 'postFileInChunks', 'translate', 'notifyUser',
    `
    ${functionText('joinRemoteDir')}
    ${functionText('relativeDirOf')}
    ${functionText('uploadEntryOf')}
    ${functionText('enqueueUploads')}
    return { enqueueUploads }
    `,
  )
  buildRootQueue((files) => ({ accepted: files, rejected: [] }), (items) => rootItems.push(...items), () => 'id-2', () => {}, async () => ({}), (key) => key, () => {})
    .enqueueUploads('dev', '/', [{ file: { name: 'a.txt', size: 1 }, relPath: 'folder/a.txt' }])
  check('dropping at the root never produces a double slash',
    rootItems[0].remotePath === '/folder/a.txt' && rootItems[0].dir === '/folder',
    JSON.stringify(rootItems))
}
{
  const document = new FakeDocument()
  const { api, calls } = makeApi(document)
  const fileA = { name: 'a.txt' }
  const fileB = { name: 'b.txt' }
  const split = await api.queueTreeUploads('dev', '/home/dev/dir', [fileA, fileB])
  check('one call queues the whole batch', split.accepted.length === 2)
  check('...with the exact host, directory and files',
    calls.enqueues.length === 1 &&
    calls.enqueues[0].alias === 'dev' &&
    calls.enqueues[0].dir === '/home/dev/dir' &&
    calls.enqueues[0].files.length === 2,
    JSON.stringify(calls.enqueues))
}

{
  const rejected = [{ name: 'too-big.bin' }]
  const accepted = [{ name: 'ok.txt' }]
  const document = new FakeDocument()
  const { api, calls } = makeApi(document, {
    enqueueUploads: (alias, dir, files) => {
      calls.enqueues.push({ alias, dir, files })
      return { accepted, rejected }
    },
  })
  await api.queueTreeUploads('dev', '/home/dev/dir', [accepted[0], rejected[0]])
  check('the enqueue is called once', calls.enqueues.length === 1)
  check('...and a rejected file produces one oversize notice',
    calls.notices.length === 1 && calls.notices[0].text.startsWith('oversize:too-big.bin'),
    JSON.stringify(calls.notices))
}

console.log('\n[the dropped tree: mkdir, relative paths and the policy hint]')
{
  const mkdirs = []
  const { api, calls } = makeApi(new FakeDocument(), {
    fetch: async (url, init) => {
      mkdirs.push({ url, ...JSON.parse(init.body) })
      return { ok: true, status: 200 }
    },
  })
  await api.queueTreeUploads('dev', '/home/dev/dir', [], { dirs: ['empty'], skipped: [], expanded: 1 })
  check('an empty folder is created with exactly one /mkdir',
    mkdirs.length === 1 && mkdirs[0].url === '/api/dsh-ssh-workspace/mkdir' &&
      mkdirs[0].path === 'ssh://dev/home/dev/dir' && mkdirs[0].name === 'empty',
    JSON.stringify(mkdirs))
  check('...and nothing was queued, so the expansion is the whole notice',
    calls.enqueues.length === 0 && calls.notices.length === 1 &&
      calls.notices[0] === 'osdrop.folders:{"n":1}',
    JSON.stringify(calls.notices))
}

{
  const mkdirs = []
  const { api, calls } = makeApi(new FakeDocument(), {
    fetch: async (url, init) => {
      mkdirs.push({ url, ...JSON.parse(init.body) })
      return { ok: false, status: 409 }
    },
  })
  await api.queueTreeUploads('dev', '/home/dev/dir', [], { dirs: ['empty'], skipped: [], expanded: 1 })
  check('a directory that already exists (409) is not reported as a failure',
    mkdirs.length === 1 && calls.notices.length === 1 &&
      calls.notices[0] === 'osdrop.folders:{"n":1}',
    JSON.stringify(calls.notices))
}

{
  const { api, calls } = makeApi(new FakeDocument(), {
    fetch: async () => ({ ok: false, status: 500 }),
  })
  await api.queueTreeUploads('dev', '/home/dev/dir', [], { dirs: ['empty'], skipped: [], expanded: 1 })
  check('a mkdir failure other than 409 is reported as the batch notice',
    calls.notices.length === 1 && calls.notices[0].text.startsWith('osdrop.mkdirFailed') &&
      calls.notices[0].code === 'SSHWSP-E-OSDROP-MKDIR',
    JSON.stringify(calls.notices))
}

{
  const mkdirs = []
  const notes = []
  const { api, calls } = makeApi(new FakeDocument(), {
    fetch: async (url, init) => {
      mkdirs.push(JSON.parse(init.body))
      return { ok: true, status: 200 }
    },
    enqueueUploads: (alias, dir, files, note) => {
      notes.push({ alias, dir, files, note })
      return { accepted: files, rejected: [] }
    },
  })
  const walked = await api.walkDroppedTree([fakeItem(fakeDirectoryEntry('src', [
    fakeFileEntry('a.txt', 5),
    fakeDirectoryEntry('sub', [fakeDirectoryEntry('empty', [])]),
  ]))])
  await api.queueTreeUploads('dev', '/home/dev/dir', walked.files, {
    dirs: walked.dirs, skipped: walked.unreadable, expanded: walked.folders,
  })
  check('the nested relative path reaches the queue intact',
    notes.length === 1 && notes[0].files.length === 1 && notes[0].files[0].relPath === 'src/a.txt',
    JSON.stringify(notes.map(entry => entry.files)))
  check('a nested empty folder is created with its missing parent first, each once',
    JSON.stringify(mkdirs.map(body => `${body.path}|${body.name}`)) ===
      JSON.stringify([
        'ssh://dev/home/dev/dir|src',
        'ssh://dev/home/dev/dir/src|sub',
        'ssh://dev/home/dev/dir/src/sub|empty',
      ]),
    JSON.stringify(mkdirs))
  check('the opening note names the expanded folders and the current policy',
    notes[0].note.startsWith('osdrop.folders:{"n":3}') && notes[0].note.endsWith('queue.ask'),
    notes[0].note)
  check('...and the oversize precheck was never needed for an empty rejection',
    calls.notices.length === 0,
    JSON.stringify(calls.notices))
}

{
  const notes = []
  const { api } = makeApi(new FakeDocument(), {
    savedViewPreferences: { transferPolicy: 'overwrite' },
    enqueueUploads: (alias, dir, files, note) => {
      notes.push(note)
      return { accepted: files, rejected: [] }
    },
  })
  await api.queueTreeUploads('dev', '/home/dev/dir',
    [{ file: { name: 'a.txt', size: 1 }, relPath: 'src/a.txt' }],
    { dirs: [], skipped: [], expanded: 1 })
  check('an overwrite policy says so in the opening note instead of hard-coding it',
    notes.length === 1 && notes[0].includes('queue.overwrite') && !notes[0].includes('queue.ask'),
    JSON.stringify(notes))
}

{
  const big1 = { name: 'big1.bin', size: 2 * 1024 * 1024 * 1024 }
  const big2 = { name: 'big2.bin', size: 2 * 1024 * 1024 * 1024 }
  const small = { name: 'ok.txt', size: 10 }
  const { api, calls } = makeApi(new FakeDocument(), {
    enqueueUploads: (alias, dir, files) => {
      const accepted = []
      const rejected = []
      for (const entry of files) {
        const file = entry.file ?? entry
        if (file.size > 1024 * 1024 * 1024) rejected.push(file)
        else accepted.push(file)
      }
      return { accepted, rejected }
    },
  })
  await api.queueTreeUploads('dev', '/home/dev/dir', [
    { file: big1, relPath: 'src/big1.bin' },
    { file: small, relPath: 'src/ok.txt' },
    { file: big2, relPath: 'src/big2.bin' },
  ], { dirs: [], skipped: [], expanded: 1 })
  check('every oversize file in the tree is listed in ONE refusal',
    calls.notices.length === 1 &&
      calls.notices[0].text === 'oversize:big1.bin,big2.bin' &&
      calls.notices[0].code === 'SSHWSP-E-TRANSFER-SIZE',
    JSON.stringify(calls.notices))
}

console.log('\n[the refusal rides on the batch toast, never beside it]')
{
  const notes = []
  const document = new FakeDocument()
  const { api, calls } = makeApi(document, {
    enqueueUploads: (alias, dir, files, note) => {
      notes.push({ alias, dir, files, note })
      return { accepted: files, rejected: [] }
    },
  })
  const folder = { name: 'album' }
  const fileA = { name: 'a.txt' }
  await api.queueTreeUploads('dev', '/home/dev/dir', [fileA], [folder])
  check('the refused folder is handed to the ONE enqueue as a note',
    notes.length === 1 && typeof notes[0].note === 'string' && notes[0].note.includes('album'),
    JSON.stringify(notes))
  check('...and it does NOT open a second toast of its own',
    calls.notices.length === 0,
    JSON.stringify(calls.notices))
  check('the note names the skipped folder, not the dropped one',
    notes[0].note.startsWith('osdrop.foldersSkipped'),
    notes[0].note)
  check('...and it carries the reason next to the names',
    notes[0].note.includes('"reason":"osdrop.unreadable"'),
    notes[0].note)
}

{
  const notes = []
  const document = new FakeDocument()
  const { api } = makeApi(document, {
    enqueueUploads: (alias, dir, files, note) => {
      notes.push(note)
      return { accepted: files, rejected: [] }
    },
  })
  await api.queueTreeUploads('dev', '/home/dev/dir', [{ name: 'a.txt' }])
  check('a drop without folders carries no note at all',
    notes.length === 1 && notes[0] === '',
    JSON.stringify(notes))
}

console.log('\n[the ask policy gates the one queue]')
{
  const decisions = []
  const document = new FakeDocument()
  const { api, calls } = makeApi(document, {
    decideUploadOnConflict: async (alias, dir, files) => {
      decisions.push({ alias, dir, files: files.map(entry => entry.file?.name ?? entry.name) })
      return {}
    },
  })
  await api.queueTreeUploads('dev', '/home/dev/dir', [{ name: 'a.txt' }, { name: 'b.txt' }])
  check('the decision is asked once, with the whole batch, before the enqueue',
    decisions.length === 1 && decisions[0].dir === '/home/dev/dir' &&
      JSON.stringify(decisions[0].files) === JSON.stringify(['a.txt', 'b.txt']) &&
      calls.enqueues.length === 1,
    JSON.stringify({ decisions, enqueues: calls.enqueues.length }))
}

{
  const document = new FakeDocument()
  const { api, calls } = makeApi(document, {
    decideUploadOnConflict: async () => ({ cancelled: true }),
  })
  await api.queueTreeUploads('dev', '/home/dev/dir', [{ name: 'a.txt' }])
  check('a cancelled collision question queues nothing',
    calls.enqueues.length === 0 && calls.notices.length === 1,
    JSON.stringify({ enqueues: calls.enqueues.length, notices: calls.notices }))
}

{
  const document = new FakeDocument()
  const { api, calls } = makeApi(document, {
    decideUploadOnConflict: async () => ({ skipNames: new Set(['a.txt']) }),
  })
  await api.queueTreeUploads('dev', '/home/dev/dir', [{ name: 'a.txt' }, { name: 'b.txt' }])
  check('a skipped collision drops that one file from the batch',
    calls.enqueues.length === 1 &&
      JSON.stringify(calls.enqueues[0].files.map(entry => entry.file?.name ?? entry.name)) === JSON.stringify(['b.txt']),
    JSON.stringify(calls.enqueues))
}

{
  // The tree walk happens outside onDrop so the drop event is claimed
  // synchronously; these pin the pieces a silent regression would lose.
  const onDrop = source.slice(
    source.indexOf('      const onDrop = (event) => {'),
    source.indexOf('      const onDragLeave = (event) => {'),
  )
  const drop = functionText('dropTreeInto')
  check('the drop hands the transfer to the tree walker',
    onDrop.includes('dropTreeInto(plan') && drop.includes('walkDroppedTree('),
    'the walker is the only folder expansion path')
  check('a tree over the member cap is refused whole, before any queue call',
    drop.includes('walked.overflow === true') && drop.includes('SSHWSP-E-OSDROP-TREE') &&
      drop.includes("translate('osdrop.tooMany'") &&
      drop.indexOf('walked.overflow === true') < drop.indexOf('queueTreeUploads('),
    'a partial tree would leave half the folder on the host')
  check('the walker announces itself while a folder is expanded',
    drop.includes("translate('osdrop.expanding')") && drop.includes('onDirectory'),
    'a large folder would otherwise look like a drop that did nothing')
  check('the mixed drop passes files, folders and target context to the one queue call',
    drop.includes('queueTreeUploads(plan.alias, plan.dir, walked.files, {') &&
      drop.includes('dirs: walked.dirs') && drop.includes('skipped: walked.unreadable') &&
      drop.includes('root: plan.root') && drop.includes('sessionId: plan.sessionId'),
    'the skipped folders and empty dirs have to reach the batch sentence')
  check('a drop with only unreadable entries still says what was skipped',
    drop.includes("translate('osdrop.foldersSkipped'") && drop.includes('SSHWSP-E-OSDROP-FOLDER'),
    'nothing queued must not mean nothing said')
  check('a drop outside the tree is never walked',
    onDrop.indexOf('if (plan === null) return') < onDrop.indexOf('dropTreeInto(plan'),
    'the host keeps drags that are not aimed at the file tree')
}

console.log('\n[folder names]')
{
  const api = makeApi(new FakeDocument()).api
  const names = api.dropFolderNames([
    { name: 'one' }, { name: 'two' }, { name: 'three' }, { name: 'four' },
  ])
  check('four folders are summarized with three names and an ellipsis',
    names === 'one, two, three, \u2026',
    names)
  check('unreadable relative paths are summarized the same way',
    api.dropFolderNames(['src/a.txt', 'src/b.txt']) === 'src/a.txt, src/b.txt')
}

// ---- the document-capture wiring -------------------------------------------

console.log('\n[the bridge brings the OS branch before the internal payload]')
{
  const onDragOver = source.slice(
    source.indexOf('      const onDragOver = (event) => {'),
    source.indexOf('      const onDrop = (event) => {'),
  )
  const onDrop = source.slice(
    source.indexOf('      const onDrop = (event) => {'),
    source.indexOf('      const onDragLeave = (event) => {'),
  )
  const onDragEnd = source.slice(
    source.indexOf('      const onDragEnd = (event) => {'),
    source.indexOf('      document.addEventListener(\'dragstart\'', source.indexOf('      const onDragEnd = (event) => {')),
  )
  const onDragEnter = source.slice(
    source.indexOf('      const onDragEnter = (event) => {'),
    source.indexOf('      const onDragOver = (event) => {'),
  )
  const onDragLeave = source.slice(
    source.indexOf('      const onDragLeave = (event) => {'),
    source.indexOf('      const onDragEnd = (event) => {'),
  )

  check('dragover reads the OS transfer before the internal payload guard',
    onDragOver.includes('const transfer = filesTransferOf(event)') &&
    onDragOver.indexOf('const transfer = filesTransferOf(event)') < onDragOver.indexOf('if (dragPayload === null)'),
    'the OS branch must not be gated by a stale internal payload')
  check('drop reads the OS transfer before the internal payload',
    onDrop.includes('const transfer = filesTransferOf(event)') &&
    onDrop.indexOf('const transfer = filesTransferOf(event)') < onDrop.indexOf('const payload ='),
    'the host attachment must never see a tree drop')
  const osDragOver = onDragOver.slice(0, onDragOver.indexOf('if (dragPayload === null)'))
  const osDrop = onDrop.slice(0, onDrop.indexOf('const payload ='))
  check('the OS branches stop the document event',
    /event\.preventDefault\(\)[\s\S]*event\.stopPropagation\(\)/u.test(osDragOver) &&
    /event\.preventDefault\(\)[\s\S]*event\.stopPropagation\(\)/u.test(osDrop),
    'preventDefault/stopPropagation are the two halves of the capture contract')
  check('the OS branches never call the composer inserter',
    !osDragOver.includes('addPathsToTask') && !osDrop.includes('addPathsToTask'),
    'composer insertion is a different gesture')
  check('dragover advertises a copy',
    onDragOver.includes("transfer.dropEffect = 'copy'"),
    'the OS branch must claim the drop')
  check('the local refusal runs before any queue call',
    onDrop.indexOf("plan.refusal === 'local'") >= 0 &&
    onDrop.indexOf('dropTreeInto(plan') > onDrop.indexOf("plan.refusal === 'local'"),
    'a local tree must never upload')
  check('a stale OS highlight is cleared by dragleave and dragend',
    onDragLeave.includes('clearOsDropHighlight()') &&
    onDragEnd.includes('clearOsDropHighlight()'),
    'a dismissed drag must not leave an outline behind')
  check('dragenter is registered and removed in capture phase',
    source.includes("document.addEventListener('dragenter', onDragEnter, true)") &&
    source.includes("document.removeEventListener('dragenter', onDragEnter, true)"),
    'a non-paired listener outlives the materialization')
  check('dragleave is registered and removed in capture phase',
    source.includes("document.addEventListener('dragleave', onDragLeave, true)") &&
    source.includes("document.removeEventListener('dragleave', onDragLeave, true)"),
    'a non-paired listener outlives the materialization')
  check('dragenter kills stale internal state before deciding the target',
    onDragEnter.includes('dragPayload = null') &&
    onDragEnter.includes('osDropPlan(event.target)'),
    'an OS gesture must not inherit an internal payload')
}

console.log('\n[the picker and the drop share one enqueue]')
{
  const upload = functionText('uploadTreeRow')
  check('the row picker routes through queueTreeUploads',
    upload.includes('queueTreeUploads(parts.alias, dir, files)'))
  check('...instead of its own split/enqueue copy',
    !upload.includes('enqueueUploads('),
    'the picker and the drop must not report oversize differently')
  const helper = source.indexOf('function queueTreeUploads (')
  const header = source.indexOf('function FilePanelTransferActions (props)')
  check('the shared upload helper lives outside the header component slice',
    helper >= 0 && header > helper,
    'tree-transfer-smoke pins that the header has no upload intake')
}

console.log('\n[one implementation of the folder test]')
{
  const walker = functionText('walkDroppedTree')
  check('webkitGetAsEntry is mentioned exactly once in the client source',
    (source.match(/webkitGetAsEntry/gu) ?? []).length === 1,
    `${(source.match(/webkitGetAsEntry/gu) ?? []).length} occurrences`)
  check('...and it is inside the walker', walker.includes('webkitGetAsEntry'))
  check('the member cap matches PACKED_MAX_MEMBERS (20,000)',
    source.includes('const OS_DROP_TREE_MEMBER_LIMIT = 20_000'),
    'a drifted cap would refuse trees the packed transfer accepts')
  check('the tree OS selector is one constant',
    (source.match(/const OS_TREE_SELECTOR/gu) ?? []).length === 1)
  check('the OS highlight marker is one constant',
    (source.match(/const OS_DROP_ATTR/gu) ?? []).length === 1)
}

console.log('\n[highlight ownership]')
{
  const folder = makeDirectory(null, 'ssh://dev/home/dev/one', { expanded: true })
  const other = makeDirectory(null, 'ssh://dev/home/dev/two', { expanded: true })
  const tree = makeTree('ssh://dev/home/dev', [folder.li, other.li])
  const { api } = makeApi(tree.document)
  const first = api.osDropPlan(folder.button)
  const second = api.osDropPlan(other.button)
  api.setOsDropHighlight(first)
  check('the target carries the marker and an inline outline',
    folder.button.hasAttribute('data-sshwsp-osdrop') &&
    folder.button.style.getPropertyValue('outline').startsWith('2px solid'),
    JSON.stringify({ attr: folder.button.hasAttribute('data-sshwsp-osdrop'), outline: folder.button.style.getPropertyValue('outline') }))
  api.setOsDropHighlight(second)
  check('a new target clears the previous outline',
    !folder.button.hasAttribute('data-sshwsp-osdrop') &&
    other.button.hasAttribute('data-sshwsp-osdrop'))
  api.clearOsDropHighlight()
  check('clearing removes the marker and the inline style',
    !other.button.hasAttribute('data-sshwsp-osdrop') &&
    other.button.style.getPropertyValue('outline') === '' &&
    other.button.style.getPropertyValue('outline-offset') === '')
}

console.log('\n[the OS drag also auto-scrolls the tree edges]')
{
  const onDragOver = source.slice(
    source.indexOf('      const onDragOver = (event) => {'),
    source.indexOf('      const onDrop = (event) => {'),
  )
  const onDrop = source.slice(
    source.indexOf('      const onDrop = (event) => {'),
    source.indexOf('      const onDragLeave = (event) => {'),
  )
  const onDragEnd = source.slice(
    source.indexOf('      const onDragEnd = (event) => {'),
    source.indexOf('      document.addEventListener(\'dragstart\'', source.indexOf('      const onDragEnd = (event) => {')),
  )

  check('dragover asks for the auto-scroll before any branch claims the gesture',
    onDragOver.includes('updateTreeAutoScroll(event)') &&
    onDragOver.indexOf('updateTreeAutoScroll(event)') < onDragOver.indexOf('const transfer = filesTransferOf(event)'),
    'the edge scroll must work for internal drags over plain rows too')
  check('the auto-scroll reads the pointer container through the shared tree lookup',
    source.includes('const container = target instanceof Element ? treeContainerOf(target) : null'),
    'the scrollable body is the only thing that may scroll')
  check('an OS drag outside every tree destination stops the scrolling',
    /filesTransferOf\(event\) !== null && osDropPlan\(target\) === null/u.test(source),
    'the host keeps drags that are not aimed at the file tree')
  check('a quiet drag stops itself after half a second',
    source.includes('const TREE_AUTOSCROLL_INACTIVITY_MS = 500') &&
    source.includes('Date.now() - state.seen > TREE_AUTOSCROLL_INACTIVITY_MS'),
    'Chromium fires dragover every 100-350ms for a resting pointer, so 500ms means the drag is gone')
  check('drop, dragend and the disposer each stop the auto-scroll',
    onDrop.includes('stopTreeAutoScroll()') &&
    onDragEnd.includes('stopTreeAutoScroll()') &&
    /return \(\) => \{\s*\n\s*stopTreeAutoScroll\(\)/u.test(source),
    'a stopped drag must not scroll behind the user\'s back')
}

console.log(`\n=== ${passed} passed, ${failures.length} failed ===`)
if (failures.length > 0) {
  console.log('\nfailures:')
  for (const failure of failures) console.log(`  - ${failure}`)
}
process.exit(failures.length === 0 ? 0 : 1)
