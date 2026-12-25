/**
 * Edit-workspace "add folder" flow: slot occupant, remote folder dialog mode
 * and the pure helpers both rest on.
 *
 * The edit-workspace dialog renders `workspace.dialogs.directoryFlow`
 * unconditionally with the standard `DirectoryFlowOwnerProps` (`open`, `busy`,
 * `onPicked`, `onCancel`, `onError`). The plugin occupies that hole at
 * `FLOW_PRIORITY` and has to decide, without being told, whether the workspace
 * being edited is remote or local:
 *
 *   - remote rows (`ssh://...` in `li > span:nth-child(2)[title]`): straight to
 *     `RemoteWorkspaceDialog` in `add-folder` mode — no chooser, no workspace
 *     name, `register: false` + `leaseToken` and no `title`;
 *   - local rows: the composed `directory.browser` factory, unchanged;
 *   - unreadable or empty rows: fail closed (`onError` once, no picker).
 *
 * The DOM identity read and the fail-closed error run in an effect, never in
 * the render body, and the mount payload is built by a pure function the
 * server contract names (`register: false`, `leaseToken`, no `title`).
 *
 * Run: node tests/client/edit-workspace-flow-smoke.mjs
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { clientPartSource, clientRegion } from '../support/client-source.mjs'
import { compile, componentSource, findAll, textOf } from '../support/render.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '../..')
const flowSource = clientPartSource(pluginRoot, 'client.add-workspace.js')
const bundleSource = clientPartSource(pluginRoot, 'client.js')
const kernelSource = clientPartSource(pluginRoot, 'client.kernel.js')
const localeSource = clientPartSource(pluginRoot, 'client.locale.js')

let passed = 0
let failures = 0
function check (name, condition, detail) {
  if (condition) {
    passed += 1
    console.log(`  PASS  ${name}`)
  } else {
    failures += 1
    console.log(`  FAIL  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== edit-workspace folder flow smoke ===\n')

// ---------------------------------------------------------------------------
// The pure helpers, lifted from the shipped chunk and executed
// ---------------------------------------------------------------------------
console.log('[the pure helpers]')

// `document` is injected so `readEditingFolderTitles` can be driven without a DOM.
let queriedSelector = null
const fakeDocument = {
  querySelectorAll (selector) {
    queriedSelector = selector
    return [
      { getAttribute: () => '/home/u/proj' },
      { getAttribute: () => 'ssh://box/srv/app' },
    ]
  },
}

const helperSource = clientRegion(pluginRoot, {
  text: flowSource,
  start: '    function listingWritable (data) {',
  end: '    /**\n     * Remote branch: name + host + directory picker',
})
if (helperSource === '') throw new Error('the add-workspace chunk no longer carries the add-folder helpers')

const helpers = new Function('document', `${helperSource}
return {
  EDIT_PROJECT_FOLDER_SELECTOR,
  readEditingFolderTitles,
  classifyEditingFolderPaths,
  normalizePickedFolderPath,
  needsFolderScopeConfirm,
  buildAddFolderMountBody,
  scopeFolderTarget,
  newLeaseToken,
  listingWritable,
}`)(fakeDocument)

check('the DOM query reads only the second direct span\'s title',
  helpers.EDIT_PROJECT_FOLDER_SELECTOR === 'li[data-project-folder] > span:nth-child(2)[title]' &&
    flowSource.includes("li[data-project-folder] > span:nth-child(2)[title]"),
  helpers.EDIT_PROJECT_FOLDER_SELECTOR)
{
  const titles = helpers.readEditingFolderTitles()
  check('reading the dialog rows returns their paths',
    Array.isArray(titles) && titles[0] === '/home/u/proj' && titles[1] === 'ssh://box/srv/app')
  check('...through the narrow selector, never a broad [title] query',
    queriedSelector === 'li[data-project-folder] > span:nth-child(2)[title]' && !/\[data-project-folder\] \[title\]/u.test(flowSource))
}

check('all-local rows classify as local',
  helpers.classifyEditingFolderPaths(['/home/u/a', '/home/u/b']) === 'local')
check('any ssh:// row classifies as remote',
  helpers.classifyEditingFolderPaths(['/home/u/a', 'ssh://box/home']) === 'remote' &&
    helpers.classifyEditingFolderPaths(['ssh://box/home']) === 'remote')
check('an empty, missing or non-array list is unknown (fail-closed)',
  helpers.classifyEditingFolderPaths([]) === 'unknown' &&
    helpers.classifyEditingFolderPaths(null) === 'unknown' &&
    helpers.classifyEditingFolderPaths(undefined) === 'unknown' &&
    helpers.classifyEditingFolderPaths('ssh://box/a') === 'unknown' &&
    helpers.classifyEditingFolderPaths(['', '']) === 'unknown',
  'an unreadable list must never be guessed as local')

check('a picked path loses its trailing slash',
  helpers.normalizePickedFolderPath('ssh://box/a/') === 'ssh://box/a' &&
    helpers.normalizePickedFolderPath('ssh://box/a//') === 'ssh://box/a' &&
    helpers.normalizePickedFolderPath('/home/u/') === '/home/u' &&
    helpers.normalizePickedFolderPath('  /home  ') === '/home')
check('...while root and the bare alias stay intact',
  helpers.normalizePickedFolderPath('/') === '/' &&
    helpers.normalizePickedFolderPath('ssh://box') === 'ssh://box' &&
    helpers.normalizePickedFolderPath('') === '' &&
    helpers.normalizePickedFolderPath(null) === '')
check('normalization never introduces the display `@` spelling',
  !helpers.normalizePickedFolderPath('ssh://box/a/').includes('@'))

check('root is never confirmed — it is refused outright',
  helpers.needsFolderScopeConfirm('/', ['/home']) === false &&
    helpers.needsFolderScopeConfirm('ssh://box/', ['ssh://box/home']) === false &&
    helpers.needsFolderScopeConfirm('ssh://box', ['ssh://box/home']) === false)
check('adding a parent of an existing folder asks for confirmation',
  helpers.needsFolderScopeConfirm('ssh://box/home', ['ssh://box/home/user']) === true)
check('adding a child of an existing folder asks for confirmation',
  helpers.needsFolderScopeConfirm('ssh://box/home/user', ['ssh://box/home']) === true)
check('an unrelated sibling folder does not ask',
  helpers.needsFolderScopeConfirm('ssh://box/home/a', ['ssh://box/home/b']) === false)
check('an exact repeat is not "broad" (the outer dialog dedups it)',
  helpers.needsFolderScopeConfirm('ssh://box/home', ['ssh://box/home']) === false &&
    helpers.needsFolderScopeConfirm('ssh://box/home', ['ssh://box/home/']) === false)
check('another host is not an overlap',
  helpers.needsFolderScopeConfirm('ssh://box/home', ['ssh://other/home']) === false)
check('local paths compare on path alone',
  helpers.needsFolderScopeConfirm('/home', ['/home/user']) === true &&
    helpers.needsFolderScopeConfirm('/home/a', ['/home/b']) === false)
check('a bare POSIX target is spelled with its host before comparing',
  helpers.scopeFolderTarget('box', '/home') === 'ssh://box/home' &&
    helpers.needsFolderScopeConfirm(helpers.scopeFolderTarget('box', '/home'), ['ssh://box/home/user']) === true)

{
  const body = helpers.buildAddFolderMountBody({ alias: 'box', target: '/home/u', leaseToken: 'lease-token-1' })
  check('the add-folder payload is alias + remotePath + register:false + leaseToken',
    JSON.stringify(body) === JSON.stringify({ alias: 'box', remotePath: '/home/u', register: false, leaseToken: 'lease-token-1' }),
    JSON.stringify(body))
  check('...and carries no `title` key at all', !Object.prototype.hasOwnProperty.call(body, 'title'))
  const noToken = helpers.buildAddFolderMountBody({ alias: 'box', target: '/home/u', leaseToken: '' })
  check('...omitting an empty lease token instead of sending a blank one',
    !Object.prototype.hasOwnProperty.call(noToken, 'leaseToken') && noToken.register === false)
  check('the helper is what the dialog posts', /buildAddFolderMountBody\(\{ alias, target, leaseToken \}\)/u.test(flowSource))
}

{
  const token = helpers.newLeaseToken()
  check('a lease token matches the server\'s accepted alphabet and length',
    /^[A-Za-z0-9_-]{8,80}$/u.test(token), token)
  check('...and distinct dialog instances get distinct tokens', helpers.newLeaseToken() !== token)
}

// ---------------------------------------------------------------------------
// A small stateful hook harness: enough React to run effects, state updates
// and promise-driven re-renders without a DOM (render.mjs deliberately does
// not reconcile; this suite needs the effect -> setState -> re-render loop)
// ---------------------------------------------------------------------------
function createPage (options = {}) {
  const hooks = []
  const queue = []
  const runEffects = options.runEffects !== false
  let index = 0
  let dirty = false
  let component = null
  let props = null
  let tree = null

  const sameDeps = (a, b) => Array.isArray(a) && Array.isArray(b) &&
    a.length === b.length && a.every((dep, i) => Object.is(dep, b[i]))
  const slotAt = (make) => {
    const i = index
    index += 1
    if (hooks.length <= i) hooks[i] = make()
    return hooks[i]
  }
  const react = {
    useState (initial) {
      const slot = slotAt(() => ({ value: typeof initial === 'function' ? initial() : initial }))
      const set = (next) => {
        const value = typeof next === 'function' ? next(slot.value) : next
        if (!Object.is(value, slot.value)) {
          slot.value = value
          dirty = true
        }
      }
      return [slot.value, set]
    },
    useRef (initial) { return slotAt(() => ({ current: initial })) },
    useCallback (fn, deps) {
      const slot = slotAt(() => ({ value: fn, deps }))
      if (!sameDeps(slot.deps, deps)) { slot.value = fn; slot.deps = deps }
      return slot.value
    },
    useMemo (fn, deps) {
      const slot = slotAt(() => ({ value: fn(), deps }))
      if (!sameDeps(slot.deps, deps)) { slot.value = fn(); slot.deps = deps }
      return slot.value
    },
    useEffect (body, deps) {
      const slot = slotAt(() => ({ deps: undefined, cleanup: null, body }))
      const changed = slot.deps === undefined || deps === undefined || !sameDeps(slot.deps, deps)
      if (!changed) return
      slot.deps = deps
      slot.body = body
      queue.push(slot)
    },
    useLayoutEffect (body, deps) { react.useEffect(body, deps) },
    useId () {
      const slot = slotAt(() => ({ id: 'r' + hooks.length }))
      return slot.id
    },
    createElement (type, elementProps) { return { type, props: elementProps ?? {} } },
    Fragment: 'Fragment',
  }

  const settle = async () => {
    for (let pass = 0; pass < 80; pass += 1) {
      index = 0
      dirty = false
      tree = component(props)
      if (runEffects) {
        for (const slot of queue.splice(0)) {
          if (typeof slot.cleanup === 'function') slot.cleanup()
          const out = slot.body()
          slot.cleanup = typeof out === 'function' ? out : null
        }
      } else {
        queue.length = 0
      }
      for (let tick = 0; tick < 60; tick += 1) await Promise.resolve()
      if (!dirty && queue.length === 0) return tree
    }
    throw new Error('stateful render did not settle')
  }

  return {
    react,
    async mount (nextComponent, nextProps) {
      component = nextComponent
      props = nextProps
      return settle()
    },
    async act (fn) {
      const result = fn()
      if (result != null && typeof result.then === 'function') await result
      for (let tick = 0; tick < 60; tick += 1) await Promise.resolve()
      return settle()
    },
    async unmount () {
      for (const slot of hooks) {
        if (slot !== null && typeof slot === 'object' && typeof slot.cleanup === 'function') {
          slot.cleanup()
          slot.cleanup = null
        }
      }
      for (let tick = 0; tick < 60; tick += 1) await Promise.resolve()
    },
    tree: () => tree,
  }
}

/** Assemble the shippable EditProjectDirectoryFlow with injected helpers. */
function directoryFlowComponent (page, injected = {}) {
  const stubDialog = function RemoteWorkspaceDialog () { return null }
  return compile(flowSource, 'EditProjectDirectoryFlow', {
    react: page.react,
    inject: {
      newLeaseToken: helpers.newLeaseToken,
      classifyEditingFolderPaths: helpers.classifyEditingFolderPaths,
      normalizePickedFolderPath: helpers.normalizePickedFolderPath,
      readEditingFolderTitles: helpers.readEditingFolderTitles,
      RemoteWorkspaceDialog: stubDialog,
      ...injected,
    },
  })
}
const stubRemoteDialog = function RemoteWorkspaceDialog () { return null }

// ---------------------------------------------------------------------------
// The occupant: local workspace delegates to the composed factory
// ---------------------------------------------------------------------------
console.log('\n[the slot occupant: local workspace]')
{
  const page = createPage()
  const calls = { factory: [], picked: [], errors: [], cancels: 0, reconcile: 0 }
  const marker = { type: 'factory-marker', props: {} }
  const component = directoryFlowComponent(page)
  const tree = await page.mount(component, {
    open: true,
    busy: false,
    onPicked: (value) => calls.picked.push(value),
    onCancel: () => { calls.cancels += 1 },
    onError: (message) => calls.errors.push(message),
    renderFactorySlot: (name, ownerProps, slotOptions) => {
      calls.factory.push({ name, ownerProps, slotOptions })
      return marker
    },
    localFlow: () => null,
    pick: async () => null,
    t: (key) => key,
    reconcileLeases: () => { calls.reconcile += 1 },
    readFolderTitles: () => ['/home/u/proj', '/home/u/other'],
  })

  check('a local workspace renders the composed directory.browser factory',
    tree === marker && calls.factory.length === 1 && calls.factory[0].name === 'directory.browser')
  check('...with open/busy and the owner callbacks passed through',
    calls.factory[0]?.ownerProps.open === true &&
      calls.factory[0]?.ownerProps.busy === false &&
      typeof calls.factory[0]?.ownerProps.onPicked === 'function' &&
      typeof calls.factory[0]?.ownerProps.onCancel === 'function' &&
      typeof calls.factory[0]?.ownerProps.onError === 'function')
  check('...and the factory-only fallback option', calls.factory[0]?.slotOptions?.fallback === null)

  const factoryPicked = calls.factory[0].ownerProps.onPicked
  factoryPicked('ssh://box/home')
  check('a local pick refuses an ssh:// path',
    calls.errors[calls.errors.length - 1] === 'Local workspace only accepts local folders' &&
      calls.picked.length === 0,
    JSON.stringify(calls.errors))
  factoryPicked('/home/u/other/')
  check('...and normalizes + forwards a local folder',
    calls.picked.length === 1 && calls.picked[0] === '/home/u/other', JSON.stringify(calls.picked))
  check('opening the flow triggers a lease reconcile', calls.reconcile === 1)
  await page.unmount()
  check('unmounting the occupant triggers a lease reconcile', calls.reconcile === 2)
  check('the occupant never went through AddChooser',
    !componentSource(flowSource, 'EditProjectDirectoryFlow').includes('AddChooser'))
}

// ---------------------------------------------------------------------------
// The occupant: remote workspace goes straight to the remote folder dialog
// ---------------------------------------------------------------------------
console.log('\n[the slot occupant: remote workspace]')
{
  const page = createPage()
  const calls = { picked: [], errors: [], cancels: 0, reconcile: 0, factory: 0 }
  const component = directoryFlowComponent(page, { RemoteWorkspaceDialog: stubRemoteDialog })
  const tree = await page.mount(component, {
    open: true,
    busy: false,
    onPicked: (value) => calls.picked.push(value),
    onCancel: () => { calls.cancels += 1 },
    onError: (message) => calls.errors.push(message),
    renderFactorySlot: () => { calls.factory += 1; return null },
    localFlow: () => null,
    pick: async () => null,
    t: (key) => key,
    reconcileLeases: () => { calls.reconcile += 1 },
    readFolderTitles: () => ['ssh://box/home/user', '/not/a/row'],
  })

  check('a remote workspace renders the remote folder dialog directly', tree?.type === stubRemoteDialog)
  check('...in add-folder mode with a valid lease token',
    tree?.props?.mode === 'add-folder' && /^[A-Za-z0-9_-]{8,80}$/u.test(tree?.props?.leaseToken ?? ''),
    String(tree?.props?.leaseToken))
  check('...receiving the dialog\'s existing folder rows',
    Array.isArray(tree?.props?.existingFolderPaths) &&
      tree.props.existingFolderPaths[0] === 'ssh://box/home/user' &&
      tree.props.existingFolderPaths.length === 2)
  check('...without rendering the local factory or the chooser',
    calls.factory === 0 && tree?.type !== 'factory-marker')

  const remotePicked = tree.props.onPicked
  remotePicked('ssh://box/srv/new/')
  check('a remote pick is normalized before onPicked',
    calls.picked.length === 1 && calls.picked[0] === 'ssh://box/srv/new', JSON.stringify(calls.picked))
  check('...never in the display `@` spelling', !calls.picked[0].includes('@'))
  remotePicked('/home/u/local')
  check('a remote pick refuses a non-ssh:// path',
    calls.picked.length === 1 &&
      calls.errors[calls.errors.length - 1] === 'Remote folder pick must be an ssh:// path',
    JSON.stringify(calls.errors))
}

// ---------------------------------------------------------------------------
// Identity is decided in an effect, and fail-closed when it cannot be read
// ---------------------------------------------------------------------------
console.log('\n[identity decision: effect only, fail-closed]')
{
  const page = createPage({ runEffects: false })
  const errors = []
  const component = directoryFlowComponent(page)
  const tree = await page.mount(component, {
    open: true,
    busy: false,
    onPicked: () => {},
    onCancel: () => {},
    onError: (message) => errors.push(message),
    renderFactorySlot: () => ({ type: 'never', props: {} }),
    localFlow: () => null,
    pick: async () => null,
    t: (key) => key,
    readFolderTitles: () => [],
  })
  check('render itself never calls onError (the decision waits for the effect)',
    tree === null && errors.length === 0)
}
{
  const page = createPage()
  const errors = []
  const calls = { factory: 0, picked: 0, cancels: 0 }
  const component = directoryFlowComponent(page)
  const tree = await page.mount(component, {
    open: true,
    busy: false,
    onPicked: () => { calls.picked += 1 },
    onCancel: () => { calls.cancels += 1 },
    onError: (message) => errors.push(message),
    renderFactorySlot: () => { calls.factory += 1; return { type: 'factory', props: {} } },
    localFlow: () => null,
    pick: async () => '/should-not-be-used',
    t: (key) => key,
    readFolderTitles: () => [],
  })
  check('an unreadable folder list fails closed with exactly one onError',
    tree === null && errors.length === 1 && errors[0] === '无法识别工作区类型',
    `${errors.length}: ${JSON.stringify(errors)}`)
  check('...without opening the local factory, the picker or a remote dialog',
    calls.factory === 0 && calls.picked === 0)
  check('...and the same open never reports twice', errors.length === 1)
  check('the source guards the report with a once-per-open ref',
    /reportedRef\.current !== true/u.test(flowSource) && /reportedRef\.current = true/u.test(flowSource))
}
{
  const page = createPage()
  const errors = []
  const component = directoryFlowComponent(page)
  const tree = await page.mount(component, {
    open: false,
    busy: false,
    onPicked: () => {},
    onCancel: () => {},
    onError: (message) => errors.push(message),
    renderFactorySlot: () => ({ type: 'factory', props: {} }),
    localFlow: () => null,
    pick: async () => null,
    t: (key) => key,
    readFolderTitles: () => [],
  })
  check('a closed flow renders null and reports nothing', tree === null && errors.length === 0)
}

// ---------------------------------------------------------------------------
// The occupant: local fallback when the composed factory is absent
// ---------------------------------------------------------------------------
console.log('\n[the slot occupant: local fallbacks]')
{
  const page = createPage()
  const picked = []
  const component = directoryFlowComponent(page)
  await page.mount(component, {
    open: true,
    busy: false,
    onPicked: (value) => picked.push(value),
    onCancel: () => {},
    onError: () => {},
    localFlow: () => null,
    pick: async () => '/picked/from/native/',
    t: (key) => key,
    readFolderTitles: () => ['/home/u/proj'],
  })
  check('with no factory and no browse flow, the native picker result reaches onPicked',
    picked.length === 1 && picked[0] === '/picked/from/native', JSON.stringify(picked))
}
{
  const page = createPage()
  const BrowseStub = function BrowseDirectoryFlow () { return null }
  const component = directoryFlowComponent(page)
  const tree = await page.mount(component, {
    open: true,
    busy: false,
    onPicked: () => {},
    onCancel: () => {},
    onError: () => {},
    localFlow: () => ({ component: BrowseStub, props: { listDirectory: () => {} } }),
    pick: async () => null,
    t: (key) => key,
    readFolderTitles: () => ['/home/u/proj'],
  })
  check('with no factory, the installed browse flow is rendered instead',
    tree?.type === BrowseStub && tree?.props?.open === true && typeof tree?.props?.onPicked === 'function')
}

// ---------------------------------------------------------------------------
// RemoteWorkspaceDialog in add-folder mode, driven through its real handlers
// ---------------------------------------------------------------------------
console.log('\n[RemoteWorkspaceDialog: add-folder mode]')

const tKey = (key, params) => (params === undefined ? key : `${key}(${Object.values(params).join(',')})`)

function dialogDeps (page, options = {}) {
  const calls = { fetch: [], marks: 0, picked: [], created: [], cancels: 0, a11y: [] }
  let listing = { entries: [], path: '/home', writable: true, total: 0, truncated: false }
  let mountResult = { ok: true, workspacePath: 'ssh://box/home' }
  let mountFailure = null
  const hostsResponse = options.hosts ?? [{ alias: 'box', enabled: true }]

  const fetchJson = async (url, init) => {
    calls.fetch.push({ url, init })
    // A test may answer a request itself (or throw for one directory); an
    // undefined answer falls through to the default stub below.
    if (typeof options.fetch === 'function') {
      const custom = await options.fetch(url, init)
      if (custom !== undefined) return custom
    }
    if (url === '/api/hosts') return { hosts: hostsResponse }
    if (url === '/api/mount') {
      if (mountFailure !== null) throw mountFailure
      return mountResult
    }
    if (url.startsWith('/api/ls')) return listing
    throw new Error(`unexpected fetch: ${url}`)
  }
  const inject = {
    API: { hosts: '/api/hosts', ls: '/api/ls', mount: '/api/mount' },
    fetchJson,
    listingWritable: helpers.listingWritable,
    normalizePickedFolderPath: helpers.normalizePickedFolderPath,
    buildAddFolderMountBody: helpers.buildAddFolderMountBody,
    needsFolderScopeConfirm: helpers.needsFolderScopeConfirm,
    scopeFolderTarget: helpers.scopeFolderTarget,
    refreshRemoteWorkspaceMarks: () => { calls.marks += 1 },
    HostKeyMismatchCard: () => null,
    HostKeyFirstTrustCard: () => null,
    forgetHostKeyFor: async () => {},
    trustHostKeyFor: async () => {},
    BROWSE_LIST_LIMIT: 200,
    pickerShowsFiles: () => false,
    sortPickerEntries: (entries) => entries ?? [],
    childDirectoryPath: (parent, name) => `${parent === '/' ? '' : parent}/${name}`,
    directoryPath: (value) => value,
    directoryDraft: (value) => value,
    modalLayer: (node) => node,
    narrowDirectoryEntries: (listingRows) => listingRows ?? [],
    ArrowLeftIcon: () => null,
    CloseIcon: () => null,
    FolderIcon: () => null,
    FileIcon: () => null,
    RemoteMarkIcon: () => null,
    backdropDismiss: () => ({}),
    useDialogA11y: (a11yOptions) => {
      calls.a11y.push(a11yOptions)
      return { bodyRef: { current: null }, props: {}, titleId: 'dialog-title' }
    },
    usePathDraftPreview: () => '',
  }
  const component = compile(flowSource, 'RemoteWorkspaceDialog', { react: page.react, inject })
  return {
    component,
    calls,
    setListing: (next) => { listing = next },
    setMountResult: (next) => { mountResult = next },
    setMountFailure: (next) => { mountFailure = next },
  }
}

function primaryButtons (tree) {
  return findAll(tree, element => element.type === 'button' &&
    typeof element.props.className === 'string' &&
    element.props.className.includes('sshwsp-btn-primary'))
}
function submitButton (tree) {
  return primaryButtons(tree).find(button => button.props.title !== undefined)
}
function buttonByLabel (tree, label) {
  return findAll(tree, element => element.type === 'button' && element.props.children === label)[0]
}
function mountBodies (deps) {
  return deps.calls.fetch.filter(call => call.url === '/api/mount').map(call => JSON.parse(call.init.body))
}

{
  const page = createPage()
  const deps = dialogDeps(page)
  const tree = await page.mount(deps.component, {
    t: tKey,
    busy: false,
    onCancel: () => { deps.calls.cancels += 1 },
    onCreated: (value) => { deps.calls.created.push(value) },
    mode: 'add-folder',
    leaseToken: 'lease-token-1',
    existingFolderPaths: [],
    onPicked: (value) => { deps.calls.picked.push(value) },
  })

  const heading = findAll(tree, element => element.type === 'h2')[0]
  check('the add-folder dialog is titled "Add remote folder"',
    heading?.props?.children === 'editFolder.remoteTitle', String(heading?.props?.children))
  check('...and its a11y label matches',
    deps.calls.a11y[deps.calls.a11y.length - 1]?.label === 'editFolder.remoteTitle')
  check('...and it explains the writable + immediate-on-save boundary',
    textOf(tree).includes('editFolder.remoteDesc'))
  check('the workspace name input is hidden in add-folder mode',
    findAll(tree, element => element.type === 'input' &&
      (element.props.placeholder === 'remote.namePlaceholder' || element.props.className === 'sshwsp-input')).length === 0)
  check('the name field source is still present behind the !isAddFolder guard',
    /!isAddFolder && jsxs\('div', \{ className: 'sshwsp-field'/u.test(flowSource) &&
      flowSource.includes("t('remote.namePlaceholder')"))
  check('the submit button reads "Add folder"',
    submitButton(tree)?.props?.children === 'editFolder.remoteAdd',
    String(submitButton(tree)?.props?.children))

  await page.act(() => submitButton(page.tree()).props.onClick())
  const bodies = mountBodies(deps)
  check('submitting posts exactly one add-folder mount',
    bodies.length === 1 &&
      JSON.stringify(bodies[0]) === JSON.stringify({ alias: 'box', remotePath: '/home', register: false, leaseToken: 'lease-token-1' }),
    JSON.stringify(bodies))
  check('...with no `title` in the payload', bodies.length === 1 && !('title' in bodies[0]))
  check('...and hands the canonical workspace path to onPicked',
    deps.calls.picked.length === 1 && deps.calls.picked[0] === 'ssh://box/home', JSON.stringify(deps.calls.picked))
  check('...without calling onCreated', deps.calls.created.length === 0)
  check('...and skipping the workspace mark refresh', deps.calls.marks === 0)
}

{
  // The default mode must stay byte-for-byte the old behaviour.
  const page = createPage()
  const deps = dialogDeps(page)
  const tree = await page.mount(deps.component, {
    t: tKey,
    busy: false,
    onCancel: () => {},
    onCreated: (value) => { deps.calls.created.push(value) },
  })
  const heading = findAll(tree, element => element.type === 'h2')[0]
  check('the default mode keeps the new-workspace title and a11y label',
    heading?.props?.children === 'remote.title' && deps.calls.a11y[0]?.label === 'remote.title')
  const nameInput = findAll(tree, element => element.type === 'input' && element.props.placeholder === 'remote.namePlaceholder')[0]
  check('the default mode still renders the workspace name input', nameInput !== undefined)
  check('the default submit button still reads "Create workspace"',
    submitButton(tree)?.props?.children === 'remote.create')
  await page.act(() => nameInput.props.onChange({ target: { value: 'My Workspace' } }))
  await page.act(() => submitButton(page.tree()).props.onClick())
  const bodies = mountBodies(deps)
  check('the default mode still posts { alias, remotePath, title, register: true }',
    bodies.length === 1 &&
      JSON.stringify(bodies[0]) === JSON.stringify({ alias: 'box', remotePath: '/home', title: 'My Workspace', register: true }),
    JSON.stringify(bodies))
  check('...refreshes the workspace marks after success', deps.calls.marks === 1)
  check('...and calls onCreated with the mounted path',
    deps.calls.created.length === 1 && deps.calls.created[0] === 'ssh://box/home')
}

// ---------------------------------------------------------------------------
// A host's saved default directory and the name that follows the directory
// ---------------------------------------------------------------------------
console.log('\n[RemoteWorkspaceDialog: default directory and name following]')

function lsCallsOf (deps) {
  return deps.calls.fetch.filter(call => call.url.startsWith('/api/ls')).map(call => call.url)
}
function nameInputOf (tree) {
  return findAll(tree, element => element.type === 'input' && element.props.placeholder === 'remote.namePlaceholder')[0]
}
function pathInputOf (tree) {
  return findAll(tree, element => element.type === 'input' && element.props['aria-label'] === 'remote.path')[0]
}
function lsListing (dir, overrides = {}) {
  return { entries: [], path: dir, writable: true, total: 0, truncated: false, ...overrides }
}
function encodeDir (dir) {
  return `path=${encodeURIComponent(dir)}`
}
async function navigateTo (page, dir) {
  const current = pathInputOf(page.tree())
  await page.act(() => current.props.onChange({ target: { value: dir } }))
  await page.act(() => pathInputOf(page.tree()).props.onKeyDown({ key: 'Enter', preventDefault: () => {} }))
}
const dialogProps = { busy: false, onCancel: () => {}, onCreated: () => {} }

{
  // A host with a default directory: it is listed first, never the login dir.
  const page = createPage()
  const deps = dialogDeps(page, {
    hosts: [{ alias: 'box', enabled: true, defaultDir: '/srv/app' }],
    fetch: (url) => url.startsWith('/api/ls') && url.includes(encodeDir('/srv/app'))
      ? lsListing('/srv/app')
      : undefined,
  })
  const tree = await page.mount(deps.component, { t: tKey, ...dialogProps })
  const calls = lsCallsOf(deps)
  check('a host with defaultDir opens that directory first, not the login directory',
    calls.length === 1 && calls[0].includes(encodeDir('/srv/app')), JSON.stringify(calls))
  check('...and the workspace name follows its basename',
    nameInputOf(tree)?.props?.value === 'app', String(nameInputOf(tree)?.props?.value))
}
{
  // A default directory that cannot be listed falls back to the login dir and
  // says so; the dialog stays usable.
  const page = createPage()
  const deps = dialogDeps(page, {
    hosts: [{ alias: 'box', enabled: true, defaultDir: '/missing' }],
    fetch: (url) => {
      if (!url.startsWith('/api/ls')) return undefined
      if (url.includes(encodeDir('/missing'))) throw new Error('FS_NOT_FOUND: no such directory')
      return lsListing('/home/user')
    },
  })
  const tree = await page.mount(deps.component, { t: tKey, ...dialogProps })
  const calls = lsCallsOf(deps)
  check('an unreadable defaultDir falls back to the login directory',
    calls.length === 2 && calls[0].includes(encodeDir('/missing')) && !calls[1].includes('path='),
    JSON.stringify(calls))
  check('...with a note naming the directory it could not open',
    textOf(tree).includes('remote.defaultDirFallback(/missing)'), textOf(tree).slice(0, 300))
  check('...and the dialog lands on the login directory, still usable',
    pathInputOf(tree)?.props?.value === '/home/user', String(pathInputOf(tree)?.props?.value))
}
{
  // No defaultDir (a ~/.ssh/config host carries none either): the login
  // directory start is unchanged.
  const page = createPage()
  const deps = dialogDeps(page)
  const tree = await page.mount(deps.component, { t: tKey, ...dialogProps })
  const calls = lsCallsOf(deps)
  check('a host without defaultDir still starts at the login directory',
    calls.length === 1 && !calls[0].includes('path='), JSON.stringify(calls))
  check('...with no fallback note', !textOf(tree).includes('remote.defaultDirFallback'))
}
{
  // The name follows the directory until the user types.
  const page = createPage()
  const deps = dialogDeps(page, {
    fetch: (url) => {
      if (!url.startsWith('/api/ls')) return undefined
      if (url.includes(encodeDir('/srv/app'))) return lsListing('/srv/app')
      if (url.includes(encodeDir('/'))) return lsListing('/')
      return undefined
    },
  })
  const tree = await page.mount(deps.component, { t: tKey, ...dialogProps })
  check('an untouched name starts as the login directory basename',
    nameInputOf(tree)?.props?.value === 'home', String(nameInputOf(tree)?.props?.value))
  await navigateTo(page, '/srv/app')
  check('choosing another directory updates an untouched name',
    nameInputOf(page.tree())?.props?.value === 'app', String(nameInputOf(page.tree())?.props?.value))
  await page.act(() => nameInputOf(page.tree()).props.onChange({ target: { value: 'My App' } }))
  await navigateTo(page, '/home')
  check('a name the user typed is never overwritten by a later directory change',
    nameInputOf(page.tree())?.props?.value === 'My App', String(nameInputOf(page.tree())?.props?.value))
  await navigateTo(page, '/')
  check('...even when the directory becomes the root',
    nameInputOf(page.tree())?.props?.value === 'My App', String(nameInputOf(page.tree())?.props?.value))
}
{
  // Untouched name at the root takes the host alias.
  const page = createPage()
  const deps = dialogDeps(page, {
    fetch: (url) => url.startsWith('/api/ls') && url.includes(encodeDir('/')) ? lsListing('/') : undefined,
  })
  await page.mount(deps.component, { t: tKey, ...dialogProps })
  await navigateTo(page, '/')
  check('at the filesystem root the untouched name falls back to the host alias',
    nameInputOf(page.tree())?.props?.value === 'box', String(nameInputOf(page.tree())?.props?.value))
}
{
  // Host switch: an untouched name follows the new host's directory; a name
  // the user typed survives the switch.
  const page = createPage()
  const deps = dialogDeps(page, {
    hosts: [
      { alias: 'box', enabled: true, defaultDir: '/srv/app' },
      { alias: 'other', enabled: true, defaultDir: '/opt/tools' },
    ],
    fetch: (url) => {
      if (!url.startsWith('/api/ls')) return undefined
      if (url.includes(encodeDir('/srv/app'))) return lsListing('/srv/app')
      if (url.includes(encodeDir('/opt/tools'))) return lsListing('/opt/tools')
      return undefined
    },
  })
  await page.mount(deps.component, { t: tKey, ...dialogProps })
  const firstSelect = findAll(page.tree(), element => element.type === 'select' && element.props.value === 'box')[0]
  await page.act(() => firstSelect.props.onChange({ target: { value: 'other' } }))
  check('switching hosts opens the other host defaultDir',
    lsCallsOf(deps).some(url => url.includes(encodeDir('/opt/tools'))), JSON.stringify(lsCallsOf(deps)))
  check('...and an untouched name follows it',
    nameInputOf(page.tree())?.props?.value === 'tools', String(nameInputOf(page.tree())?.props?.value))
  await page.act(() => nameInputOf(page.tree()).props.onChange({ target: { value: 'Kept' } }))
  const backSelect = findAll(page.tree(), element => element.type === 'select' && element.props.value === 'other')[0]
  await page.act(() => backSelect.props.onChange({ target: { value: 'box' } }))
  check('...while a typed name survives a host switch',
    nameInputOf(page.tree())?.props?.value === 'Kept', String(nameInputOf(page.tree())?.props?.value))
}

{
  // Failure stays inside the dialog; the outer owner hears nothing.
  const page = createPage()
  const deps = dialogDeps(page)
  deps.setMountFailure(new Error('no such directory'))
  await page.mount(deps.component, {
    t: tKey,
    busy: false,
    onCancel: () => { deps.calls.cancels += 1 },
    onCreated: (value) => { deps.calls.created.push(value) },
    mode: 'add-folder',
    leaseToken: 'lease-token-1',
    existingFolderPaths: [],
    onPicked: (value) => { deps.calls.picked.push(value) },
  })
  await page.act(() => submitButton(page.tree()).props.onClick())
  check('a failed add-folder mount stays in the dialog with its own error text',
    textOf(page.tree()).includes('editFolder.remoteAddFail(no such directory)'),
    textOf(page.tree()).slice(0, 400))
  check('...calling neither onPicked nor onCreated nor onCancel',
    deps.calls.picked.length === 0 && deps.calls.created.length === 0 && deps.calls.cancels === 0)
  check('...and keeping the mark refresh untouched', deps.calls.marks === 0)
}

{
  // Root is refused before any request.
  const page = createPage()
  const deps = dialogDeps(page)
  deps.setListing({ entries: [], path: '/', writable: true, total: 0, truncated: false })
  const tree = await page.mount(deps.component, {
    t: tKey,
    busy: false,
    onCancel: () => {},
    onCreated: () => {},
    mode: 'add-folder',
    leaseToken: 'lease-token-1',
    existingFolderPaths: [],
    onPicked: () => { deps.calls.picked.push('picked') },
  })
  const submit = submitButton(tree)
  check('a root target disables the add-folder submit button', submit?.props?.disabled === true)
  check('...and states why next to the selection',
    textOf(tree).includes('editFolder.rootForbidden'))
  check('...even though the directory reports writable', textOf(tree).includes('editFolder.remotePicked(/'))
  await page.act(() => submit.props.onClick())
  check('clicking a disabled root submit posts nothing',
    mountBodies(deps).length === 0 && deps.calls.picked.length === 0)
}

{
  // An ancestor of an existing folder asks once, inline.
  const page = createPage()
  const deps = dialogDeps(page)
  await page.mount(deps.component, {
    t: tKey,
    busy: false,
    onCancel: () => {},
    onCreated: () => {},
    mode: 'add-folder',
    leaseToken: 'lease-token-1',
    existingFolderPaths: ['ssh://box/home/user'],
    onPicked: (value) => { deps.calls.picked.push(value) },
  })
  await page.act(() => submitButton(page.tree()).props.onClick())
  check('a scope-widening target does not mount on the first click',
    mountBodies(deps).length === 0 && deps.calls.picked.length === 0)
  check('...and shows the inline confirmation instead of window.confirm',
    textOf(page.tree()).includes('editFolder.scopeConfirm') &&
      buttonByLabel(page.tree(), 'editFolder.scopeConfirmOk') !== undefined &&
      buttonByLabel(page.tree(), 'editFolder.scopeCancel') !== undefined &&
      !/window\.confirm/u.test(flowSource))
  await page.act(() => buttonByLabel(page.tree(), 'editFolder.scopeCancel').props.onClick())
  check('...cancel clears the confirmation without mounting',
    mountBodies(deps).length === 0 &&
      !textOf(page.tree()).includes('editFolder.scopeConfirm('))
  await page.act(() => submitButton(page.tree()).props.onClick())
  check('...so a second click asks again', mountBodies(deps).length === 0)
  await page.act(() => buttonByLabel(page.tree(), 'editFolder.scopeConfirmOk').props.onClick())
  const bodies = mountBodies(deps)
  check('...and "add anyway" performs the mount',
    bodies.length === 1 && bodies[0].register === false && bodies[0].remotePath === '/home')
  check('...then reports the canonical path to onPicked',
    deps.calls.picked.length === 1 && deps.calls.picked[0] === 'ssh://box/home')
}

// Real host lifecycle: the lazy slot wrapper returns null on every picker close
// (`open: false`), unmounting the inner flow BEFORE the outer Edit dialog saves
// its pending rows. Lease tokens must survive that inner unmount and only be
// released when the outer dialog itself closes (after save, or on cancel).
// ---------------------------------------------------------------------------
console.log('\n[the outer slot wrapper owns lease tokens across picker closes]')
{
  const StubLazyFlow = function StubLazyFlow () { return null }
  const SlotComponentFor = (page) => {
    page.react.Suspense = function Suspense () {}
    return compile(bundleSource, 'EditProjectFlowSlot', {
      react: page.react,
      inject: { LazyEditProjectDirectoryFlow: StubLazyFlow },
    })
  }
  const MAIN = 'ssh://qiyk/home/qiyk/proj'
  const EXTRA_A = 'ssh://qiyk/home/sw'
  const EXTRA_B = 'ssh://qiyk/home/docs'
  const EXTRA_C = 'ssh://qiyk/home/cancelled'

  // In-memory stand-in for the server's lease table + router.roots semantics:
  // a root in tokensByRoot is kept while committed OR holding >=1 live token,
  // and syncEnvironmentRoots re-mounts anything committed.
  const makeLeaseServer = () => {
    const routerRoots = new Set([MAIN])
    const tokensByRoot = new Map()
    const committed = new Set()
    const calls = []
    const reconcile = (options) => {
      const release = Array.isArray(options?.release) ? options.release.filter(Boolean) : []
      calls.push({ release })
      for (const set of tokensByRoot.values()) {
        for (const token of release) set.delete(token)
      }
      for (const [root, set] of [...tokensByRoot.entries()]) {
        if (committed.has(root) || set.size > 0) continue
        routerRoots.delete(root)
        tokensByRoot.delete(root)
      }
      for (const root of committed) routerRoots.add(root)
      return Promise.resolve({})
    }
    return {
      routerRoots,
      committed,
      reconcile,
      releases: () => calls.filter(call => call.release.length > 0).map(call => call.release),
      mountUnder (root, token) {
        routerRoots.add(root)
        if (!tokensByRoot.has(root)) tokensByRoot.set(root, new Set())
        tokensByRoot.get(root).add(token)
      },
    }
  }

  const mountInner = async (outerPage, slotComp, ownerProps, server) => {
    const tree = await outerPage.mount(slotComp, { ...ownerProps, open: true })
    const innerProps = tree?.props?.children?.props ?? {}
    const innerPage = createPage()
    const innerComp = directoryFlowComponent(innerPage, { RemoteWorkspaceDialog: stubRemoteDialog })
    const innerTree = await innerPage.mount(innerComp, {
      ...innerProps,
      reconcileLeases: server.reconcile,
      readFolderTitles: () => [MAIN],
      onPicked: () => {},
      onCancel: () => {},
      onError: () => {},
    })
    return {
      innerPage,
      registeredBySlot: typeof innerProps.registerLeaseToken === 'function',
      token: innerTree?.props?.leaseToken,
      async closeFromHost () {
        await innerPage.unmount()
        await outerPage.mount(slotComp, { ...ownerProps, open: false })
      },
    }
  }

  // Save path: two folders picked in two separate picker openings, inner
  // unmounts on each pick, then outer closes AFTER resources committed.
  {
    const server = makeLeaseServer()
    const outerPage = createPage()
    const slotComp = SlotComponentFor(outerPage)
    const ownerProps = { open: false, busy: false, reconcileLeases: server.reconcile }
    const closedTree = await outerPage.mount(slotComp, ownerProps)
    const first = await mountInner(outerPage, slotComp, ownerProps, server)
    check('slot wrapper renders nothing when closed, and gives the open inner flow token registration',
      closedTree === null && first.registeredBySlot && typeof first.token === 'string')

    server.mountUnder(EXTRA_A, first.token)
    await first.closeFromHost()
    check('picking a folder and closing the inner flow does NOT release its lease before save',
      server.routerRoots.has(EXTRA_A) && server.releases().length === 0)

    const second = await mountInner(outerPage, slotComp, ownerProps, server)
    server.mountUnder(EXTRA_B, second.token)
    await second.closeFromHost()
    check('picking a second folder in the same dialog keeps both folders mounted and mints distinct tokens',
      second.token !== first.token && server.routerRoots.has(EXTRA_A) && server.routerRoots.has(EXTRA_B) &&
        server.releases().length === 0)

    server.committed.add(EXTRA_A)
    server.committed.add(EXTRA_B)
    await outerPage.unmount()
    check('closing the outer dialog after save releases every collected token once and keeps saved roots',
      server.releases().length === 1 &&
        server.releases()[0].includes(first.token) &&
        server.releases()[0].includes(second.token) &&
        server.routerRoots.has(EXTRA_A) && server.routerRoots.has(EXTRA_B),
      JSON.stringify(server.releases()))
  }

  // Cancel path: picked folder is held while the dialog is open, then reclaimed
  // promptly when the outer dialog closes without committing it.
  {
    const server = makeLeaseServer()
    const outerPage = createPage()
    const slotComp = SlotComponentFor(outerPage)
    const ownerProps = { open: false, busy: false, reconcileLeases: server.reconcile }
    await outerPage.mount(slotComp, ownerProps)
    const picked = await mountInner(outerPage, slotComp, ownerProps, server)
    server.mountUnder(EXTRA_C, picked.token)
    await picked.closeFromHost()
    check('an unsaved folder stays mounted while the outer dialog is still open',
      server.routerRoots.has(EXTRA_C))
    await outerPage.unmount()
    check('closing the outer dialog without saving releases its tokens and reclaims the unsaved root',
      server.releases().length === 1 && !server.routerRoots.has(EXTRA_C))
  }
}

// ---------------------------------------------------------------------------
// Shipped wiring: apply registers the hole, boot lazy-loads the occupant
// ---------------------------------------------------------------------------
console.log('\n[the shipped wiring]')
{
  check('the new hole is occupied at FLOW_PRIORITY',
    bundleSource.includes("slots.inject('workspace.dialogs.directoryFlow'") &&
      bundleSource.includes("name: 'workspace.dialogs.directoryFlow'") &&
      /priority: FLOW_PRIORITY/u.test(bundleSource) &&
      bundleSource.includes('EditProjectFlowSlot'))
  check('the injected reconcile calls the lease route with JSON (empty by default, release tokens on close)',
    bundleSource.includes('API.extraDirLeasesReconcile') &&
      bundleSource.includes("JSON.stringify(release.length > 0 ? { release } : {})") &&
      kernelSource.includes("extraDirLeasesReconcile: '/api/dsh-ssh-workspace/extra-dir-leases/reconcile'"))
  check('the lazy slot wrapper keeps the standard flow-hole contract',
    bundleSource.includes('function EditProjectFlowSlot (props)') &&
      bundleSource.includes("if (props.open !== true) return null") &&
      bundleSource.includes('EditProjectFlowSlot.sshwspFlowSlot = true') &&
      bundleSource.includes('registerLeaseToken'))
  check('the edit-workspace occupant is exported from the add-workspace chunk and marked',
    /EditProjectDirectoryFlow,/u.test(flowSource) && flowSource.includes('EditProjectDirectoryFlow.sshwspFlowSlot = true'))
  check('the occupant compiles as a named function declaration (renderable by tests)',
    /    function EditProjectDirectoryFlow \(props\) \{/u.test(flowSource))
  check('add-folder portals its backdrop above the host Edit dialog (z-index 1000)',
    flowSource.includes("const backdropClass = isAddFolder ? 'sshwsp-backdrop sshwsp-backdrop-nested' : 'sshwsp-backdrop'") &&
      flowSource.includes('className: backdropClass, ...backdropDismiss(dismissBackdrop)'))
  const stylesPart = clientPartSource(pluginRoot, 'client.styles.js')
  check('the nested backdrop layer is defined above the host modal and menu tiers',
    stylesPart.includes('--sshwsp-z-nested: 1300;') &&
      /\.sshwsp-backdrop-nested\s*\{\s*z-index:\s*var\(--sshwsp-z-nested\)\s*;?\s*\}/u.test(stylesPart))
  check('Escape is stopped on the capture path even while the dialog is busy',
    /event\.key === 'Escape'\)\s*\{[^}]*event\.stopPropagation\(\)\s*\n\s*if \(busyRef\.current\) return/u.test(bundleSource))
}

// ---------------------------------------------------------------------------
// Locale keys: both dictionaries carry the new copy
// ---------------------------------------------------------------------------
console.log('\n[locale keys]')
{
  const zhKeys = [
    'editFolder.remoteTitle',
    'editFolder.remoteDesc',
    'editFolder.remoteAdd',
    'editFolder.remoteAdding',
    'editFolder.remoteAddFail',
    'editFolder.remotePicked',
    'editFolder.rootForbidden',
    'editFolder.scopeConfirm',
    'editFolder.scopeConfirmOk',
    'editFolder.scopeCancel',
  ]
  for (const key of zhKeys) {
    const definitions = localeSource.split(`'${key}':`).length - 1
    check(`${key} is defined in both locales`, definitions === 2, `found ${definitions} definition(s)`)
  }
  check('the failure text keeps its {msg} placeholder in both locales',
    (localeSource.match(/'editFolder\.remoteAddFail': '[^']*\{msg\}'/gu) ?? []).length === 2)
  check('the scope confirmation keeps its {path} placeholder in both locales',
    (localeSource.match(/'editFolder\.scopeConfirm': '[^']*\{path\}/gu) ?? []).length === 2)
  check('the existing remote.* workspace copy is untouched',
    localeSource.includes("'remote.title': '新建远程工作区'") &&
      localeSource.includes("'remote.create': '创建工作区'") &&
      localeSource.includes("'editFolder.remoteTitle': '添加远程文件夹'") &&
      localeSource.includes("'editFolder.remoteTitle': 'Add remote folder'"))
  const defaultDirKeys = [
    'editor.defaultDir',
    'editor.defaultDirHint',
    'editor.defaultDirBrowse',
    'editor.defaultDirNeedAlias',
    'editor.badDefaultDir',
    'remote.defaultDirFallback',
    'browser.pick',
    'browser.pickedPick',
  ]
  for (const key of defaultDirKeys) {
    const definitions = localeSource.split(`'${key}':`).length - 1
    check(`${key} is defined in both locales`, definitions === 2, `found ${definitions} definition(s)`)
  }
  check('the default-directory fallback note keeps its {path} placeholder in both locales',
    (localeSource.match(/'remote\.defaultDirFallback': '[^']*\{path\}/gu) ?? []).length === 2)
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
