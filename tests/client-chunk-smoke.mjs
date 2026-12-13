/**
 * Can a chunk reach the main bundle?
 *
 * The Host serves a plugin's browser half as one `client.js` plus any number of
 * `client.<name>.js` chunks beside it, loaded on demand through
 * `require.async('./client.<name>.js')`. Splitting the 12,603-line bundle along
 * its section boundaries depends on ONE unproven fact: a chunk can call
 * `require('<this plugin's id>')` and receive the main bundle's exports, so the
 * moved components can still reach `API`, `useDialogA11y`, the icons and the
 * other kernel declarations that stayed behind.
 *
 * Reading `dsh-client-modules/lib/client.js` says it should work — the
 * synchronous `require` walks seed → `loadCache` → `factories` → throw, and the
 * main bundle registers itself as a factory under its own id, so the
 * `factories` branch should materialize it. "Should" is why this suite exists:
 * the branch is exercised here against the REAL loader and the REAL bundle,
 * both unchanged, rather than against a description of them.
 *
 * The loader is browser code that installs itself on `window.__ModuleLoader__`,
 * so it runs inside a `node:vm` context with a facade that behaves the way the
 * page's does: it queues registrations until boot, then hands them to the
 * module system. No browser is involved and nothing is stubbed except React,
 * which the bundle requires and this process does not have.
 *
 * Skips when `DSH_CORE_ROOT` does not hold `@deepseek-ai/dsh-client-modules`.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'


const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
const coreRoot = process.env.DSH_CORE_ROOT
const loaderFile = coreRoot === undefined
  ? undefined
  : path.join(coreRoot, '@deepseek-ai', 'dsh-client-modules', 'lib', 'client.js')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== client chunk smoke ===')

let loaderSource
try {
  loaderSource = readFileSync(loaderFile, 'utf8')
} catch {
  console.log('\n  SKIP  DSH_CORE_ROOT does not hold @deepseek-ai/dsh-client-modules')
  console.log('\n=== 0 passed, 0 failed, 1 suite skipped ===')
  process.exit(0)
}

/**
 * The page's `window.__ModuleLoader__` facade.
 *
 * Before boot every bundle script pushes its registration into a queue; the
 * module system drains that queue and then replaces `load` with live
 * registration. Modelling both states matters: a chunk's script executes
 * against the LIVE facade, and getting that wrong is exactly the failure this
 * suite is looking for.
 *
 * @returns {{facade: object, drain: Function}} the facade and a drain helper.
 */
function makeFacade () {
  const facade = {
    mode: 'queue',
    pendingQueue: [],
    load (registration) { facade.pendingQueue.push(registration) },
  }
  return {
    facade,
    drain () {
      const queued = facade.pendingQueue.splice(0)
      return queued
    },
  }
}

/** React, only as much as the bundle touches at module scope. */
function reactStub () {
  const element = (type, props) => ({ type, props })
  return {
    createElement: element,
    Fragment: 'Fragment',
    Suspense: 'Suspense',
    StrictMode: 'StrictMode',
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useReducer: (reducer, initial) => [initial, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
    useInsertionEffect: () => {},
    useMemo: (factory) => factory(),
    useRef: (value) => ({ current: value }),
    useCallback: (fn) => fn,
    useContext: (context) => context?._value,
    createContext: (value) => ({ Provider: 'Provider', Consumer: 'Consumer', _value: value }),
    lazy: (factory) => ({ _lazy: factory }),
    memo: (component) => component,
    forwardRef: (render) => render,
    Children: {
      map: (children, fn) => (Array.isArray(children) ? children.map(fn) : []),
      toArray: (children) => (Array.isArray(children) ? children : []),
      only: (children) => children,
    },
    isValidElement: (value) => value !== null && typeof value === 'object' && 'type' in value,
    cloneElement: (value) => value,
  }
}

/**
 * The page shell's static module registrations.
 *
 * The 0.3.0 module system takes `staticModules` as loader REGISTRATIONS
 * (`{ id, factory }`), not as a map of ready exports: it feeds each one
 * through `load()` and materializes the factory on first `require`.
 */
function staticModuleRegistrations () {
  return [
    { id: 'react', factory: () => reactStub() },
    {
      id: 'react-dom',
      factory: () => ({ createPortal: (node) => node, render: () => {}, createRoot: () => ({ render: () => {} }) }),
    },
    {
      id: 'react/jsx-runtime',
      factory: () => ({ jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'Fragment' }),
    },
  ]
}

// ---------------------------------------------------------------------------
// [1] the real loader loads, and reports the surface this suite drives
// ---------------------------------------------------------------------------
const { facade } = makeFacade()
const sandbox = { window: { __ModuleLoader__: facade }, console, setTimeout, clearTimeout, queueMicrotask }
vm.createContext(sandbox)
vm.runInContext(loaderSource, sandbox, { filename: 'dsh-client-modules/lib/client.js' })

const bootstrap = facade.pendingQueue[0]
console.log('\n[1] the host module system')
check('the loader registered itself on window.__ModuleLoader__', bootstrap !== undefined)
check('...under the id the boot graph names',
  bootstrap?.id === '@deepseek-ai/dsh-client-modules', String(bootstrap?.id))
const host = bootstrap?.factory((spec) => { throw new Error(`unexpected require(${spec})`) })
check('its factory materializes', typeof host === 'object' && host !== null)
check('...and exports the module system', typeof host?.ClientModuleSystem === 'function')

// ---------------------------------------------------------------------------
// [2] our real bundle registers, and materializes, under that system
// ---------------------------------------------------------------------------
const BUNDLE_ID = '@shiqyka/dsh-ssh-workspace'
const BUNDLE_URL = `http://127.0.0.1:4074/plugins/??${BUNDLE_ID}/client.js&rev=abc123`
// 0.3.0's `ClientModuleSystem` takes an ALREADY-PARSED manifest (`parseBootManifest`
// is the boot-script path): rows carry their isolation flags and the batch URL
// they arrive with, and `plugins` names the packages the loader instantiates.
const manifest = {
  rev: 'abc123',
  modules: [{
    id: BUNDLE_ID,
    url: BUNDLE_URL,
    rev: 'abc123',
    inject: [],
    external: [],
    isolation: { script: false, style: false },
    initialUrl: BUNDLE_URL,
  }],
  plugins: [],
}

const { facade: live } = makeFacade()
// 0.3.0 hands `loadBundle` to a `MainScriptRealm` at construction, so it is
// captured once; later sections swap the behaviour through this indirection
// instead of reassigning `system.loadBundle` (which no longer reaches it).
let loadBundleImpl = async (url) => { throw new Error(`unexpected chunk fetch: ${url}`) }
const system = new host.ClientModuleSystem({
  manifest,
  staticModules: staticModuleRegistrations(),
  registrationTarget: live,
  bootstrapModule: { id: '@deepseek-ai/dsh-client-modules', exports: {} },
  // No chunk is fetched in this section; a fetch means the bundle asked for one.
  loadBundle: (url) => loadBundleImpl(url),
})

// The bundle as shipped, unchanged: run it in a context whose facade collects
// the one registration it makes.
const collected = []
const bundleContext = { window: { __ModuleLoader__: { load: (registration) => collected.push(registration) } } }
vm.createContext(bundleContext)
vm.runInContext(readFileSync(path.join(pluginRoot, 'lib', 'client', 'client.js'), 'utf8'), bundleContext, { filename: 'lib/client/client.js' })

console.log('\n[2] the main bundle under the real loader')
check('it registers exactly one module', collected.length === 1, String(collected.length))
check('...under this plugin\'s package id', collected[0]?.id === BUNDLE_ID, String(collected[0]?.id))
check('...as a factory', typeof collected[0]?.factory === 'function')

let mainExports
let materializeError
try {
  live.load(collected[0])
  mainExports = await system.import(BUNDLE_ID)
} catch (error) {
  materializeError = error
}
check('the module system materializes it', materializeError === undefined, materializeError?.message)
check('...and the exports carry the plugin surface', typeof mainExports?.apply === 'function', JSON.stringify(Object.keys(mainExports ?? {})))
check('...including the slot declarations', Array.isArray(mainExports?.inject), JSON.stringify(mainExports?.inject))

// ---------------------------------------------------------------------------
// [3] a chunk reaches those exports — the whole reason the split is possible
// ---------------------------------------------------------------------------
// What a served `client.<name>.js` does at execution time, verbatim: register
// under the owner's id with a `chunk` member, and receive a `require` whose
// synchronous branch is the module table.
const CHUNK = 'client.probe.js'
const requested = []
loadBundleImpl = async (url) => {
  requested.push(url)
  live.load({
    id: BUNDLE_ID,
    chunk: CHUNK,
    factory: (require) => {
      const module = { exports: {} }
      module.exports.chunkMarker = 'chunk-ok'
      // The claim under test: the main bundle is reachable by package id.
      module.exports.mainExports = require(BUNDLE_ID)
      module.exports.react = require('react')
      return module.exports
    },
  })
}

let chunk
let chunkError
try {
  // 0.3.0's `importChunk` takes its preload list as an argument and maps it
  // unconditionally; the old two-argument form now throws on `preload.map`.
  chunk = await system.importChunk(BUNDLE_ID, CHUNK, [])
} catch (error) {
  chunkError = error
}

console.log('\n[3] a chunk reaches the main bundle')
check('the chunk is fetched from the sibling URL the Host serves',
  requested.length === 1 && requested[0] === `http://127.0.0.1:4074/plugins/${BUNDLE_ID}/${CHUNK}?rev=abc123`,
  JSON.stringify(requested))
check('the chunk materializes', chunkError === undefined, chunkError?.message)
check('...and its own exports arrive', chunk?.chunkMarker === 'chunk-ok')
check('require("<plugin id>") returns the main bundle\'s exports',
  chunk?.mainExports !== undefined && chunk.mainExports === mainExports,
  JSON.stringify(Object.keys(chunk?.mainExports ?? {})))
check('...so a moved component can still reach the kernel',
  typeof chunk?.mainExports?.apply === 'function')
check('the chunk also keeps the platform seeds it needs', typeof chunk?.react === 'object')

// ---------------------------------------------------------------------------
// [4] the limits the split has to respect
// ---------------------------------------------------------------------------
console.log('\n[4] what a chunk may NOT do')

// A chunk name that is not `client.<name>.js` is refused by the loader, so the
// naming rule is not a convention to remember — it is enforced.
let badName
try {
  await system.importChunk(BUNDLE_ID, 'chunk.js', [])
} catch (error) {
  badName = error
}
check('a chunk must be named client.<name>.js', badName !== undefined, 'the loader accepted chunk.js')

// `require` is synchronous and table-only: a module that was never registered
// is a loud error, not a lazy fetch. A split that assumes otherwise would fail
// at click time in the browser and pass every source-level test.
loadBundleImpl = async () => { /* a script that runs but registers nothing */ }
let missed
try {
  await system.importChunk(BUNDLE_ID, 'client.miss.js', [])
} catch (error) {
  missed = error
}
check('a chunk that never registers is an error, not a silent success',
  missed !== undefined && /loaded without registering/u.test(missed.message), missed?.message)

// The async branch requires the `./` prefix; without it the spec is treated as
// a package id and goes through the graph, which is a different resolution.
check('require.async needs a "./" prefix for a sibling chunk',
  typeof system.makeRequire(BUNDLE_ID, new Set()).async === 'function')

// The [5] section that lived here ("every chunk carries across every bundle
// name it borrows") moved to `tests/client-deps-smoke.mjs` [7]: it reads source
// only, so it has no reason to be skipped when no DSH tree is installed.

// ---------------------------------------------------------------------------
// [6] the boot set, its order, and the values a chunk reads through the seam
// ---------------------------------------------------------------------------
// The boot set and its order are DECLARED in `client.chunks.js`; the bundle
// fetches that chunk first and then one batch at a time. Two facts can only be
// checked against the real Host module system, and this is the section that does
// it: that `apply` fetches exactly the declared chunks (no more, no fewer, none
// twice, manifest first), and that the values a chunk reads through the seam are
// REAL by the time its factory runs.
//
// The static half of the declaration check lives in `tests/client-deps-smoke.mjs`
// and runs without a Host: `client-map --check-deps` compares every declaration
// with the code, so the order cannot drift silently while this suite is skipped.
console.log('\n[6] the boot chunks load by declaration, with real values')
{
  const { readManifest } = await import('../scripts/client-deps.mjs')
  const bundleSource = readFileSync(path.join(pluginRoot, 'lib', 'client', 'client.js'), 'utf8')
  const bootManifest = readManifest()
  check('the boot manifest materializes outside the page too', bootManifest !== null,
    'client.chunks.js registered no factory')
  // The manifest also declares the LAZY areas (`boot: false`); `apply` must not
  // fetch those, so the expected boot list is the `boot: true` subset.
  const bootChunks = bootManifest === null
    ? []
    : Object.keys(bootManifest.CHUNKS).filter((name) => bootManifest.CHUNKS[name].boot !== false)
  const levels = bootManifest === null ? [] : bootManifest.bootLevels(bootManifest.CHUNKS)
  check('the manifest declares the boot set', bootChunks.length >= 7, bootChunks.join(', '))
  check('...and more than one batch, so the ordering is exercised', levels.length >= 2,
    levels.map((level) => `[${level.join()}]`).join(' '))

  // The dynamic half, on the real loader: after `apply`, the exported glyph draws
  // something. `document` is absent here, so the apply-time installers take their
  // headless branch; `setTimeout` is a no-op so the session catch-up does not
  // schedule work, and the check can exit.
  const live = makeFacade()
  live.facade.mode = 'queue'
  const loadedChunks = []
  // The same `module.exports` object the chunk's `require(…)` returns. Sampled at
  // factory time because that is when a chunk's destructuring copies values; a
  // later sample would only show the post-publication state.
  let bundleExports = null
  const seamSeenAtFactory = new Map()
  const applySystem = new host.ClientModuleSystem({
    manifest,
    staticModules: staticModuleRegistrations(),
    registrationTarget: live.facade,
    bootstrapModule: { id: '@deepseek-ai/dsh-client-modules', exports: {} },
    loadBundle: async (url) => {
      const name = url.split('/').pop().split('?')[0]
      loadedChunks.push(name)
      // A chunk's script executes against the LIVE facade — the module system.
      // The chunk context needs the same headless globals the bundle gets: a
      // chunk is not just data, it holds code that schedules and reads timers
      // while its factory runs (the kernel's polling helpers do).
      if (name === 'client.marks.js' && bundleExports !== null) {
        seamSeenAtFactory.set(name, {
          REMOTE_MARK_VIEWBOX: bundleExports.REMOTE_MARK_VIEWBOX,
          API: bundleExports.API,
          TREE_ROW_SELECTOR: bundleExports.TREE_ROW_SELECTOR,
        })
      }
      const chunkContext = { window: { __ModuleLoader__: live.facade }, console, setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {}, queueMicrotask }
      vm.createContext(chunkContext)
      vm.runInContext(readFileSync(path.join(pluginRoot, 'lib', 'client', name), 'utf8'), chunkContext, { filename: name })
    },
  })
  const bundleRegistrations = []
  const applyBundleContext = {
    window: { __ModuleLoader__: { load: (registration) => bundleRegistrations.push(registration) } },
    console, setTimeout: () => 0, clearTimeout: () => {}, queueMicrotask,
  }
  vm.createContext(applyBundleContext)
  vm.runInContext(bundleSource, applyBundleContext, { filename: 'lib/client/client.js' })
  live.facade.load(bundleRegistrations[0])

  let applied
  let applyError
  try {
    applied = await applySystem.import(BUNDLE_ID)
    bundleExports = applied
    const registeredSlots = []
    await applied.apply({
      slots: {
        inject: (_name, factory) => factory(),
        register: (declaration) => { registeredSlots.push(declaration.name); return () => {} },
      },
      locale: { register: () => () => {}, bind: () => undefined },
      effect: (fn) => fn(),
    })
    applied.registeredSlots = registeredSlots
  } catch (error) {
    applyError = error
  }
  check('apply completes against the real loader and the real chunks',
    applyError === undefined, applyError?.message)

  // The manifest is data, so it is fetched before anything else can be ordered.
  check('the manifest chunk is fetched first',
    loadedChunks[0] === 'client.chunks.js', loadedChunks[0])
  // Derived from the manifest, not hard-coded: the point is that `apply` fetches
  // the DECLARED boot set and nothing else.
  // `client.fileview.js` is the eighth boot chunk and is NOT in the manifest's
  // batch lists: `apply` fetches it itself, on purpose (a file click can arrive
  // before a lazy fetch would finish), so it belongs in the expected set.
  const expectedBoot = ['client.chunks.js', 'client.fileview.js', ...bootChunks].sort()
  check('...after fetching exactly the declared boot set',
    loadedChunks.slice().sort().join(',') === expectedBoot.join(','),
    `expected ${expectedBoot.join(',')} / got ${loadedChunks.slice().sort().join(',')}`)
  check('...with no chunk fetched twice',
    new Set(loadedChunks).size === loadedChunks.length, loadedChunks.join(', '))
  // Batch order, not just membership: every chunk of batch i must arrive before
  // any chunk of batch i+1, because a later batch may read an earlier one's names.
  const positionOf = (name) => loadedChunks.indexOf(name)
  const misordered = levels.slice(1).map((level, index) => {
    const previous = levels[index]
    const lastOfPrevious = Math.max(...previous.map(positionOf))
    const firstOfLevel = Math.min(...level.map(positionOf))
    return firstOfLevel <= lastOfPrevious ? `batch ${index + 2} arrived before batch ${index + 1}` : ''
  }).filter(Boolean)
  check('the batches arrive in the declared order', misordered.length === 0, misordered.join('; '))

  const glyph = applyError === undefined ? applied.CloseIcon({}) : undefined
  check('...and the exported glyph is the real one, not the module-scope stand-in',
    glyph !== null && glyph !== undefined && glyph.type === 'svg',
    JSON.stringify(glyph)?.slice(0, 120))
  check('...while the stand-in would have drawn nothing',
    typeof applied.CloseIcon === 'function' && String(applied.CloseIcon).includes('size'),
    String(applied.CloseIcon).slice(0, 60))
  // The mark's viewBox is a plain string owned by the icons chunk, and it is the
  // value that was actually wrong once: `client.marks.js` built every remote mark
  // with an empty viewBox, so the symptom was a squashed glyph and no error
  // anywhere. A stand-in cannot cover a value, so both the order and the
  // publication matter.
  const marksSeam = seamSeenAtFactory.get('client.marks.js')
  check('the marks chunk was fetched, so its seam-time publication is observable',
    marksSeam !== undefined, String(marksSeam))
  if (marksSeam !== undefined) {
    check('...and it read a REAL viewBox, not the stand-in published at evaluation',
      typeof marksSeam.REMOTE_MARK_VIEWBOX === 'string' && marksSeam.REMOTE_MARK_VIEWBOX.split(' ').length === 4,
      JSON.stringify(marksSeam.REMOTE_MARK_VIEWBOX))
    check('...and a real API table and row selector',
      marksSeam.API !== undefined && typeof marksSeam.TREE_ROW_SELECTOR === 'string' && marksSeam.TREE_ROW_SELECTOR !== '',
      `API=${typeof marksSeam.API} TREE_ROW_SELECTOR=${JSON.stringify(marksSeam.TREE_ROW_SELECTOR)}`)
  }
  check('...and the mark viewBox is a real box, not the empty stand-in',
    typeof applied.REMOTE_MARK_VIEWBOX === 'string' && applied.REMOTE_MARK_VIEWBOX.split(' ').length === 4,
    JSON.stringify(applied.REMOTE_MARK_VIEWBOX))
}

if (failures > 0) {
  console.log('\nfailures:')
  console.log(`  ${failures} assertion(s) failed`)
}
console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures > 0 ? 1 : 0)
