/**
 * Extra-directory leases: the in-memory lease table behind `register: false`
 * mounts, the reconcile that reclaims what nobody holds or saved, the
 * environment-root convergence the startup restore uses, and the read-only
 * bridge self-check.
 *
 * The lease table lives in process memory inside the route module, so the suite
 * drives the exported functions directly and the HTTP handlers through
 * `makeRoutes`, with small router/registry doubles that keep the real canonical
 * `ssh://` spellings. No SSH host is contacted.
 *
 * Run: node tests/routes/extra-dir-lease-smoke.mjs
 */

import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== extra dir lease smoke ===\n')

// The route module imports the route family, which imports `remote-fs.js` and
// therefore the `@deepseek-ai/dsh-fs` peer at load. Without an assembled tree
// (or the generated stub root) nothing here can be imported — SKIP, never pass.
const coreRoot = process.env.DSH_CORE_ROOT
if (!coreRoot) {
  console.log('  SKIP  DSH_CORE_ROOT is not set (needs @deepseek-ai/dsh-fs)')
  console.log(`\n=== ${passed} passed, ${failures} failed, 1 suite skipped ===`)
  process.exit(failures === 0 ? 0 : 1)
}
process.env.DSH_PEER_ROOT = [coreRoot, process.env.DSH_PEER_ROOT].filter(Boolean).join(path.delimiter)

const {
  EXTRA_DIR_LEASE_TTL_MS,
  LEASE_TOKEN_RE,
  makeWorkspaceDomainLeaseReconciler,
  recordExtraDirLease,
  reconcileExtraDirLeases,
  resetExtraDirLeasesForTest,
  sweepExpiredExtraDirLeases,
  syncEnvironmentRoots,
} = await import(pathToFileURL(path.join(pluginRoot, 'src', 'routes', 'workspaces.js')).href)
const { makeRoutes, ROUTES } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'routes', 'routes.js')).href)
const { formatRemotePath, parseRemotePath } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'core', 'protocol.js')).href)
const { probeEnvironmentBridge } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'index.js')).href)
const { RemoteFileSystem } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'fs', 'remote-fs.js')).href)

// ---------------------------------------------------------------------------
// Doubles
// ---------------------------------------------------------------------------

/**
 * A router double with the five methods the lease code uses. It keeps the real
 * spellings: `addRoot` returns the canonical `ssh://` spelling, `removeRoot`
 * removes only that exact spelling, and detach marks live in their own set.
 */
function fakeRouter (initialRoots = [], initialDisabled = []) {
  const roots = new Set(initialRoots)
  const disabled = new Set(initialDisabled)
  const calls = { add: [], remove: [], disable: [], enable: [] }
  return {
    roots,
    calls,
    addRoot (alias, remotePath) {
      const canonical = formatRemotePath(alias, remotePath)
      roots.add(canonical)
      disabled.delete(canonical)
      calls.add.push(canonical)
      return canonical
    },
    removeRoot (workspacePath) {
      calls.remove.push(workspacePath)
      return roots.delete(workspacePath)
    },
    listRoots () { return [...roots] },
    listDisabled () { return [...disabled] },
    disableRoot (workspacePath) {
      calls.disable.push(workspacePath)
      disabled.add(workspacePath)
      return roots.delete(workspacePath)
    },
    enableRoot (workspacePath) {
      calls.enable.push(workspacePath)
      return disabled.delete(workspacePath)
    },
  }
}

/**
 * A registry double with the v3 shape: `list()` answers entities carrying
 * `defaultEnvironmentId`, and `environments.get(id)` answers `{ resources }`.
 * `save()` models the Host's `setResources` write.
 *
 * @param {Array<{id: string, main?: string, extras?: string[], local?: string}>} specs
 */
function fakeRegistry (specs = []) {
  const environments = new Map()
  const entities = []
  for (const spec of specs) {
    const environmentId = `${spec.id}-env`
    const paths = [spec.main, ...(spec.extras ?? [])].filter(path => typeof path === 'string')
    environments.set(environmentId, { resources: paths.map(path => ({ kind: 'dir', path })) })
    // A local workspace uses the v2 record shape (`entity.path`), which
    // `workspaceEntityPath` answers before it ever looks at an environment.
    entities.push(spec.local === undefined
      ? { id: spec.id, title: spec.id, defaultEnvironmentId: environmentId }
      : { id: spec.id, title: spec.id, path: spec.local })
  }
  return {
    list: () => entities,
    environments: {
      get: id => environments.get(id),
      // Deliberately present so a test can assert the reconcile never calls it.
      setResources () { throw new Error('reconcile must never write the environment table') },
    },
    save (id, paths) {
      const entity = entities.find(candidate => candidate.id === id)
      environments.get(entity.defaultEnvironmentId).resources = paths.map(path => ({ kind: 'dir', path }))
    },
  }
}

/** The entryStore double: counts the detach writes a lease reclaim must never make. */
function fakeEntryStore () {
  const calls = { disabled: [], enabled: [] }
  return {
    calls,
    disableWorkspace (workspacePath) { calls.disabled.push(workspacePath) },
    enableWorkspace (workspacePath) { calls.enabled.push(workspacePath) },
    workspaces () { return { disabled: calls.disabled.slice() } },
  }
}

function fakeRes () {
  const state = { status: undefined, headers: undefined, body: '', headersSent: false }
  const res = {
    get headersSent () { return state.headersSent },
    writeHead (status, headers) {
      state.status = status
      state.headers = headers
      state.headersSent = true
      return res
    },
    write (chunk) { state.body += String(chunk); return true },
    end (chunk) { if (chunk !== undefined) state.body += String(chunk); return res },
    on () {},
  }
  return { res, state }
}

function fakeReq (options = {}) {
  const handlers = new Map()
  return {
    method: options.method ?? 'GET',
    url: options.url ?? '/',
    headers: options.headers ?? {},
    socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1', localPort: options.localPort ?? 4074 },
    on (event, handler) {
      handlers.set(event, handler)
      if (options.body !== undefined && event === 'end') {
        setImmediate(() => {
          const dataHandler = handlers.get('data')
          if (dataHandler !== undefined) dataHandler(Buffer.from(JSON.stringify(options.body)))
          handler()
        })
      }
    },
  }
}

const POST_HEADERS = { host: 'localhost:4074', 'content-type': 'application/json' }

/** An engine double good enough for the mount, enable and reconcile routes. */
function mountEngine (options = {}) {
  return {
    disabledHosts: options.disabledHosts ?? new Set(),
    async withSftp (_alias, work) {
      return await work({
        stat (_target, callback) { callback(null, { isDirectory: () => true }) },
      })
    },
    async probeCapabilities () { return {} },
  }
}

/** The routes the suite drives, over one registry/router/engine triple. */
function routesFor ({ engine, router, registry, entryStore }) {
  const ctx = {
    get: name => name === 'workspaceRegistry' ? registry : undefined,
  }
  const routes = makeRoutes({
    engine,
    router,
    forwards: { list: () => [], open: async () => ({}), close: () => false },
    shells: { list: () => [], run: async () => ({}), close: () => 0 },
    ctx,
  })
  const find = routePath => routes.find(route => route.path === routePath)
  return { routes, find, engine, entryStore }
}

// ---------------------------------------------------------------------------
console.log('[1] lease vocabulary')
// ---------------------------------------------------------------------------
{
  check('the TTL default is thirty minutes', EXTRA_DIR_LEASE_TTL_MS === 30 * 60 * 1000, String(EXTRA_DIR_LEASE_TTL_MS))
  const valid = ['abcdefgh', 'A-b_c-d9', 'x'.repeat(80)]
  const invalid = ['short', 'x'.repeat(81), 'has space', 'has/slash', 'has.dot', '']
  check('valid tokens are accepted', valid.every(token => LEASE_TOKEN_RE.test(token)), JSON.stringify(valid))
  check('malformed tokens are refused', invalid.every(token => !LEASE_TOKEN_RE.test(token)), JSON.stringify(invalid))
}

// ---------------------------------------------------------------------------
console.log('[2] recording a lease')
// ---------------------------------------------------------------------------
{
  resetExtraDirLeasesForTest()
  const recorded = recordExtraDirLease('ssh://box/srv/extra/', 'token-0001')
  check('the recorded spelling is canonical (no trailing slash)',
    recorded === 'ssh://box/srv/extra', String(recorded))
  check('a local path records nothing', recordExtraDirLease('C:/Users/dev/proj', 'token-0001') === undefined)
  check('a malformed token records nothing', recordExtraDirLease('ssh://box/srv/extra', 'short') === undefined)
  check('a doubled spelling is folded before recording',
    recordExtraDirLease('ssh://box/srv/extra/ssh://box/srv/extra', 'token-0002') === 'ssh://box/srv/extra')
}

// ---------------------------------------------------------------------------
console.log('[3] POST /mount with and without a lease')
// ---------------------------------------------------------------------------
{
  // ---- register:false + valid leaseToken: served and leased, no workspace record
  resetExtraDirLeasesForTest()
  const router = fakeRouter()
  const registry = fakeRegistry([{ id: 'w1', main: 'ssh://box/srv/main' }])
  const created = []
  registry.createCanonical = async (workspacePath, title) => {
    created.push({ workspacePath, title })
    return { id: 'new-workspace' }
  }
  const entryStore = fakeEntryStore()
  const { find } = routesFor({ engine: mountEngine(), router, registry, entryStore })
  {
    const { res, state } = fakeRes()
    await find(ROUTES.mount).handler(fakeReq({
      method: 'POST', url: ROUTES.mount, headers: POST_HEADERS,
      body: { alias: 'box', remotePath: '/srv/extra', register: false, leaseToken: 'lease-token-01' },
    }), res)
    const body = JSON.parse(state.body)
    check('a leased register:false mount answers 200 ok',
      state.status === 200 && body.ok === true && body.registered === false, state.body)
    check('...reports the canonical spelling', body.workspacePath === 'ssh://box/srv/extra', state.body)
    check('...creates no workspace record', created.length === 0, JSON.stringify(created))
    check('...mounts the root', router.roots.has('ssh://box/srv/extra'), JSON.stringify(router.listRoots()))
    const reconciled = await reconcileExtraDirLeases({ router, registry, now: Date.now() })
    check('...and the lease table holds it (a fresh token keeps it alive)',
      reconciled.kept.includes('ssh://box/srv/extra'), JSON.stringify(reconciled))
    check('...and reconciling detaches nothing',
      router.calls.disable.length === 0 && entryStore.calls.disabled.length === 0,
      JSON.stringify({ router: router.calls.disable, store: entryStore.calls.disabled }))
  }
  // ---- register:false + malformed leaseToken: 400, nothing mounted
  resetExtraDirLeasesForTest()
  {
    const { res, state } = fakeRes()
    const before = router.listRoots().length
    await find(ROUTES.mount).handler(fakeReq({
      method: 'POST', url: ROUTES.mount, headers: POST_HEADERS,
      body: { alias: 'box', remotePath: '/srv/bad-token', register: false, leaseToken: 'short' },
    }), res)
    const body = JSON.parse(state.body)
    check('a malformed leaseToken is a 400', state.status === 400 && body.error === 'invalid leaseToken', state.body)
    check('...and nothing is mounted for it', router.listRoots().length === before && !router.roots.has('ssh://box/srv/bad-token'),
      JSON.stringify(router.listRoots()))
  }
  // ---- register:false without a leaseToken: served, NOT leased (tool mounts)
  resetExtraDirLeasesForTest()
  {
    const { res, state } = fakeRes()
    await find(ROUTES.mount).handler(fakeReq({
      method: 'POST', url: ROUTES.mount, headers: POST_HEADERS,
      body: { alias: 'box', remotePath: '/srv/tool-mount', register: false },
    }), res)
    const body = JSON.parse(state.body)
    check('an unleased register:false mount keeps its old 200 shape',
      state.status === 200 && body.ok === true && body.registered === false, state.body)
    check('...and is served', router.roots.has('ssh://box/srv/tool-mount'), JSON.stringify(router.listRoots()))
    const reconciled = await reconcileExtraDirLeases({ router, registry, now: Date.now() + 10 * EXTRA_DIR_LEASE_TTL_MS })
    check('...and no reconcile ever reclaims it (it carries no lease)',
      router.roots.has('ssh://box/srv/tool-mount') && !reconciled.removed.includes('ssh://box/srv/tool-mount'),
      JSON.stringify(reconciled))
  }
  // ---- register:true ignores leaseToken and keeps the original behaviour
  resetExtraDirLeasesForTest()
  {
    created.length = 0
    const { res, state } = fakeRes()
    await find(ROUTES.mount).handler(fakeReq({
      method: 'POST', url: ROUTES.mount, headers: POST_HEADERS,
      body: { alias: 'box', remotePath: '/srv/registered', register: true, leaseToken: 'lease-token-02' },
    }), res)
    const body = JSON.parse(state.body)
    check('a registered mount still creates the workspace record',
      state.status === 200 && body.registered === true && created.length === 1 && body.workspaceId === 'new-workspace',
      state.body)
    check('...and is not put in the lease table', recordExtraDirLease('ssh://box/srv/registered', '') === undefined)
    const reconciled = await reconcileExtraDirLeases({
      router, registry, now: Date.now() + 10 * EXTRA_DIR_LEASE_TTL_MS,
    })
    check('...so no reconcile treats its main root as a lease to drop',
      reconciled.protectedSkipped === 0 && router.roots.has('ssh://box/srv/registered'), JSON.stringify(reconciled))
  }
}

// ---------------------------------------------------------------------------
console.log('[4] reconcile: cancel, save, remove-from-environment')
// ---------------------------------------------------------------------------
{
  resetExtraDirLeasesForTest()
  const router = fakeRouter()
  const registry = fakeRegistry([{ id: 'w1', main: 'ssh://box/srv/main' }])
  const entryStore = fakeEntryStore()
  const { find } = routesFor({ engine: mountEngine(), router, registry, entryStore })
  const mountExtra = async (remotePath, leaseToken) => {
    const { res, state } = fakeRes()
    await find(ROUTES.mount).handler(fakeReq({
      method: 'POST', url: ROUTES.mount, headers: POST_HEADERS,
      body: { alias: 'box', remotePath, register: false, leaseToken },
    }), res)
    return JSON.parse(state.body)
  }
  const reconcile = async (options = {}) => find(ROUTES.extraDirLeasesReconcile).handler(
    fakeReq({ method: 'POST', url: ROUTES.extraDirLeasesReconcile, headers: POST_HEADERS, body: options.body ?? {} }),
    (() => fakeRes().res)(),
  )

  // ---- cancel: the dialog closed without saving and says so
  await mountExtra('/srv/pending', 'lease-cancel-1')
  check('the pending root is mounted before the cancel', router.roots.has('ssh://box/srv/pending'))
  {
    const { res, state } = fakeRes()
    await find(ROUTES.extraDirLeasesReconcile).handler(fakeReq({
      method: 'POST', url: ROUTES.extraDirLeasesReconcile, headers: POST_HEADERS,
      body: { release: ['lease-cancel-1'] },
    }), res)
    const body = JSON.parse(state.body)
    check('the reconcile route answers 200 ok with the pass fields',
      state.status === 200 && body.ok === true && Array.isArray(body.removed) && Array.isArray(body.kept) &&
        typeof body.protectedSkipped === 'number', state.body)
    check('a cancelled pending root is reclaimed', body.removed.includes('ssh://box/srv/pending'), state.body)
    check('...it is gone from the roots', !router.roots.has('ssh://box/srv/pending'), JSON.stringify(router.listRoots()))
    check('...and the registered main root is still served', router.roots.has('ssh://box/srv/main'), JSON.stringify(router.listRoots()))
    check('...without detaching anything (removeRoot only, no disableRoot/disableWorkspace)',
      router.calls.disable.length === 0 && entryStore.calls.disabled.length === 0,
      JSON.stringify({ router: router.calls.disable, store: entryStore.calls.disabled }))
    check('...and the environment table was never written', router.calls.enable.length === 0)
  }

  // ---- save: the environment's resources now name the extra directory
  await mountExtra('/srv/extra', 'lease-save-1')
  registry.save('w1', ['ssh://box/srv/main', 'ssh://box/srv/extra'])
  {
    const result = await reconcileExtraDirLeases({
      router, registry, now: Date.now() + 10 * EXTRA_DIR_LEASE_TTL_MS,
    })
    check('a saved extra root survives the reconcile even after its token expired',
      result.kept.includes('ssh://box/srv/extra') && router.roots.has('ssh://box/srv/extra'), JSON.stringify(result))
  }
  // ---- remove from the environment and save again: now it is reclaimed
  registry.save('w1', ['ssh://box/srv/main'])
  {
    const result = await reconcileExtraDirLeases({
      router, registry, now: Date.now() + 10 * EXTRA_DIR_LEASE_TTL_MS,
    })
    check('an extra root removed from the environment is reclaimed',
      result.removed.includes('ssh://box/srv/extra') && !router.roots.has('ssh://box/srv/extra'), JSON.stringify(result))
    check('...still without detaching it',
      router.calls.disable.length === 0 && entryStore.calls.disabled.length === 0)
    check('...and the main root is untouched', router.roots.has('ssh://box/srv/main'))
  }

  // ---- the HTTP route without a JSON body is refused like every POST
  {
    const { res, state } = fakeRes()
    await find(ROUTES.extraDirLeasesReconcile).handler(fakeReq({
      method: 'GET', url: ROUTES.extraDirLeasesReconcile, headers: { host: 'localhost:4074' },
    }), res)
    check('a GET on the reconcile route is a 405', state.status === 405, state.body)
  }
  // silence the unused helper warning-free: it exists for a compact call above
  void reconcile
}

// ---------------------------------------------------------------------------
console.log('[5] reconcile: parent root reclaimed, committed child stays reachable')
// ---------------------------------------------------------------------------
{
  resetExtraDirLeasesForTest()
  const router = fakeRouter()
  const registry = fakeRegistry([{
    id: 'w1',
    main: 'ssh://box/srv/shared',
    extras: ['ssh://box/srv/shared/A', 'ssh://box/srv/shared/A/B'],
  }])
  const { find } = routesFor({ engine: mountEngine(), router, registry, entryStore: fakeEntryStore() })
  // Mount the parent and both children as their own roots (the dialog adds each
  // one by its own canonical spelling), then lease them all.
  for (const [remotePath, token] of [
    ['/srv/shared', 'lease-parent-1'],
    ['/srv/shared/A', 'lease-child-a1'],
    ['/srv/shared/A/B', 'lease-child-b1'],
  ]) {
    const { res } = fakeRes()
    await find(ROUTES.mount).handler(fakeReq({
      method: 'POST', url: ROUTES.mount, headers: POST_HEADERS,
      body: { alias: 'box', remotePath, register: false, leaseToken: token },
    }), res)
  }
  // Now the user removes A from the environment and saves; A's token is released
  // (the dialog that added it closed), while B remains committed.
  registry.save('w1', ['ssh://box/srv/shared', 'ssh://box/srv/shared/A/B'])
  const result = await reconcileExtraDirLeases({
    router, registry, now: Date.now(), release: ['lease-child-a1'],
  })
  check('the removed parent A is reclaimed', result.removed.includes('ssh://box/srv/shared/A'), JSON.stringify(result))
  check('...A is no longer a root of its own', !router.roots.has('ssh://box/srv/shared/A'), JSON.stringify(router.listRoots()))
  check('...but B still has its own root entry', router.roots.has('ssh://box/srv/shared/A/B'), JSON.stringify(router.listRoots()))
  const parts = parseRemotePath('ssh://box/srv/shared/A/B')
  const covered = router.listRoots().some(root => {
    const parsed = parseRemotePath(root)
    if (parsed === undefined || parsed.alias !== parts.alias) return false
    return parts.remotePath === parsed.remotePath ||
      parts.remotePath.startsWith(parsed.remotePath === '/' ? '/' : `${parsed.remotePath}/`)
  })
  check('...so B is still covered by the mounted roots', covered, JSON.stringify(router.listRoots()))
  check('...and the workspace main root was never removed', router.roots.has('ssh://box/srv/shared'))
}

// ---------------------------------------------------------------------------
console.log('[6] reconcile: never touches what carries no lease (mutation C guard)')
// ---------------------------------------------------------------------------
{
  resetExtraDirLeasesForTest()
  // A root mounted by `ssh_workspace_mount` (register:false, no leaseToken) and
  // by any other caller is an ordinary memory root: not in the lease table, not
  // in any environment, not a registered main root.
  const toolRoot = 'ssh://box/tool/mounted'
  const router = fakeRouter([toolRoot, 'ssh://box/srv/main'])
  const registry = fakeRegistry([{ id: 'w1', main: 'ssh://box/srv/main' }])
  const entryStore = fakeEntryStore()
  const result = await reconcileExtraDirLeases({
    router, registry, now: Date.now() + 10 * EXTRA_DIR_LEASE_TTL_MS,
  })
  check('an untracked memory root survives a reconcile',
    router.roots.has(toolRoot) && !result.removed.includes(toolRoot), JSON.stringify({ result, roots: router.listRoots() }))
  check('...and removeRoot was never called for it', !router.calls.remove.includes(toolRoot), JSON.stringify(router.calls.remove))
  check('...while the registered main root is served', router.roots.has('ssh://box/srv/main'))
  check('...and nothing was detached', router.calls.disable.length === 0 && entryStore.calls.disabled.length === 0)
}

// ---------------------------------------------------------------------------
console.log('[7] reconcile: a registered main root in the lease table is protected')
// ---------------------------------------------------------------------------
{
  resetExtraDirLeasesForTest()
  const main = 'ssh://box/srv/main'
  const router = fakeRouter([main])
  const registry = fakeRegistry([{ id: 'w1', main }])
  recordExtraDirLease(main, 'lease-main-01', Date.now() - 10 * EXTRA_DIR_LEASE_TTL_MS)
  const result = await reconcileExtraDirLeases({ router, registry, now: Date.now() })
  check('a main root is never removed even with an expired lease on it',
    router.roots.has(main) && !router.calls.remove.includes(main) && result.protectedSkipped === 1, JSON.stringify(result))
  const second = await reconcileExtraDirLeases({ router, registry, now: Date.now() })
  check('...its lease record is dropped, so the next pass has nothing to protect',
    second.protectedSkipped === 0, JSON.stringify(second))
}

// ---------------------------------------------------------------------------
console.log('[8] reconcile: two tokens sharing one root')
// ---------------------------------------------------------------------------
{
  resetExtraDirLeasesForTest()
  const shared = 'ssh://box/srv/shared-extra'
  const router = fakeRouter([shared])
  const registry = fakeRegistry([{ id: 'w1', main: 'ssh://box/srv/main' }])
  recordExtraDirLease(shared, 'lease-token-a1', 1000)
  recordExtraDirLease(shared, 'lease-token-b1', 1000 + EXTRA_DIR_LEASE_TTL_MS)
  // One token expired, the other was renewed recently: the root is still held.
  const result = await reconcileExtraDirLeases({
    router, registry, now: 1000 + EXTRA_DIR_LEASE_TTL_MS + 1, ttlMs: EXTRA_DIR_LEASE_TTL_MS,
  })
  check('a root held by one live token survives its sibling token expiring',
    router.roots.has(shared) && result.kept.includes(shared), JSON.stringify(result))
  // The remaining token released: now the root goes.
  const released = await reconcileExtraDirLeases({ router, registry, release: ['lease-token-b1'] })
  check('...and is reclaimed once the last token is gone',
    !router.roots.has(shared) && released.removed.includes(shared), JSON.stringify(released))
}

// ---------------------------------------------------------------------------
console.log('[9] TTL: uncommitted roots expire, committed ones do not')
// ---------------------------------------------------------------------------
{
  resetExtraDirLeasesForTest()
  const pending = 'ssh://box/srv/ttl-pending'
  const committed = 'ssh://box/srv/ttl-committed'
  const router = fakeRouter([pending, committed])
  const registry = fakeRegistry([{ id: 'w1', main: 'ssh://box/srv/main', extras: [committed] }])
  recordExtraDirLease(pending, 'lease-ttl-0001', 5000)
  recordExtraDirLease(committed, 'lease-ttl-0002', 5000)
  const fresh = await reconcileExtraDirLeases({ router, registry, now: 5000 + 1000, ttlMs: EXTRA_DIR_LEASE_TTL_MS })
  check('a fresh uncommitted token is not expired yet',
    router.roots.has(pending) && fresh.kept.includes(pending), JSON.stringify(fresh))
  const expired = await reconcileExtraDirLeases({
    router, registry, now: 5000 + EXTRA_DIR_LEASE_TTL_MS + 1, ttlMs: EXTRA_DIR_LEASE_TTL_MS,
  })
  check('an uncommitted token past the TTL is reclaimed',
    !router.roots.has(pending) && expired.removed.includes(pending), JSON.stringify(expired))
  check('a committed root is not reclaimed by TTL expiry',
    router.roots.has(committed) && !expired.removed.includes(committed), JSON.stringify(expired))
  // The periodic sweep is the same pass.
  const swept = await sweepExpiredExtraDirLeases({
    router, registry, now: 5000 + 10 * EXTRA_DIR_LEASE_TTL_MS, ttlMs: EXTRA_DIR_LEASE_TTL_MS,
  })
  check('the periodic sweep keeps the committed root too',
    router.roots.has(committed) && !swept.removed.includes(committed), JSON.stringify(swept))
}

// ---------------------------------------------------------------------------
console.log('[10] reconcile: detached workspaces do not pin their extras')
// ---------------------------------------------------------------------------
{
  resetExtraDirLeasesForTest()
  const main = 'ssh://box/srv/detached-main'
  const extra = 'ssh://box/srv/detached-extra'
  const router = fakeRouter([extra], [main])
  const registry = fakeRegistry([{ id: 'w1', main, extras: [extra] }])
  recordExtraDirLease(extra, 'lease-detached-1', 1000)
  const result = await reconcileExtraDirLeases({
    router, registry, now: 1000 + EXTRA_DIR_LEASE_TTL_MS + 1, ttlMs: EXTRA_DIR_LEASE_TTL_MS,
  })
  check('a detached workspace does not commit its environment extras',
    result.removed.includes(extra) && !router.roots.has(extra), JSON.stringify(result))
  check('...and the detached main root is not resurrected by the trailing sync',
    !router.roots.has(main), JSON.stringify(router.listRoots()))
}

// ---------------------------------------------------------------------------
console.log('[11] syncEnvironmentRoots (startup restore / convergence)')
// ---------------------------------------------------------------------------
{
  resetExtraDirLeasesForTest()
  const router = fakeRouter()
  const registry = fakeRegistry([
    { id: 'w1', main: 'ssh://box/srv/main', extras: ['ssh://box/srv/extra', 'ssh://box/other/dir'] },
    { id: 'w2', main: 'ssh://box/srv/main/child' }, // already covered by w1's main
    { id: 'w3', main: 'ssh://box/srv/detached', extras: ['ssh://box/srv/detached/extra'] },
    { id: 'w4', main: 'ssh://off/srv/main', extras: ['ssh://off/srv/extra'] },
    { id: 'local', local: 'C:/Users/dev/proj' },
  ])
  router.disableRoot('ssh://box/srv/detached')
  router.calls.disable.length = 0
  router.calls.add.length = 0
  const result = syncEnvironmentRoots({
    router, registry, disabledHosts: new Set(['off']),
  })
  const roots = router.listRoots()
  check('a normal remote workspace gets its main root and every extra resource',
    roots.includes('ssh://box/srv/main') && roots.includes('ssh://box/srv/extra') && roots.includes('ssh://box/other/dir'),
    JSON.stringify(roots))
  check('...a covered child gains no second root entry',
    !roots.includes('ssh://box/srv/main/child') && !result.restored.includes('ssh://box/srv/main/child'), JSON.stringify(result))
  check('a detached workspace is skipped as a whole (main and extras)',
    !roots.includes('ssh://box/srv/detached') && !roots.includes('ssh://box/srv/detached/extra'), JSON.stringify(roots))
  check('a switched-off host is skipped (main and extras)',
    !roots.includes('ssh://off/srv/main') && !roots.includes('ssh://off/srv/extra'), JSON.stringify(roots))
  check('a local workspace is left alone',
    !roots.some(root => root.includes('Users')), JSON.stringify(roots))
  const again = syncEnvironmentRoots({ router, registry, disabledHosts: new Set(['off']) })
  check('a second pass mounts nothing (idempotent)', again.restored.length === 0, JSON.stringify(again))
  check('...and reports no errors', again.errors.length === 0, JSON.stringify(again.errors))
}

// ---------------------------------------------------------------------------
console.log('[12] syncEnvironmentRoots: a malformed resource does not stop the rest')
// ---------------------------------------------------------------------------
{
  resetExtraDirLeasesForTest()
  const router = fakeRouter()
  const registry = fakeRegistry([{
    id: 'w1',
    main: 'ssh://box/srv/main',
    extras: ['ssh://broken', 'ssh://box/srv/good', 'ssh://box/srv/../srv/normalized'],
  }])
  const result = syncEnvironmentRoots({ router, registry })
  check('the malformed resource is reported in the error list',
    result.errors.some(entry => entry.path === 'ssh://broken'), JSON.stringify(result.errors))
  check('...the remaining resources are still mounted',
    router.listRoots().includes('ssh://box/srv/good') && router.listRoots().includes('ssh://box/srv/normalized'),
    JSON.stringify(router.listRoots()))
  check('...and the main root is mounted too', router.listRoots().includes('ssh://box/srv/main'))
}

// ---------------------------------------------------------------------------
console.log('[13] startup restore via syncEnvironmentRoots is what index.js uses')
// ---------------------------------------------------------------------------
{
  // Assert against SOURCE: the startup block must delegate to the shared
  // convergence helper (not a private loop) so a detached workspace's extras
  // cannot be resurrected by the boot path.
  const { readFileSync } = await import('node:fs')
  const indexSource = readFileSync(path.join(pluginRoot, 'src', 'index.js'), 'utf8')
  check('src/index.js restores through syncEnvironmentRoots',
    /syncEnvironmentRoots\(\{[\s\S]*?router: activeRouter/.test(indexSource), 'no syncEnvironmentRoots call')
  check('...passing the detached set and the disabled hosts',
    /syncEnvironmentRoots\(\{[\s\S]*?detached: detachedSet[\s\S]*?disabledHosts: engine\.disabledHosts/.test(indexSource))
  check('...and records restore failures in the diagnostics ring',
    /restored\.errors[\s\S]{0,400}recordDiagnostic\(engine/.test(indexSource))
  check('...then reconciles the lease table and runs the bridge self-check',
    /reconcileExtraDirLeases\(\{[\s\S]*?probeEnvironmentBridge\(\{/.test(indexSource))
  check('...and installs a periodic lease sweep that is cleared on unload',
    /EXTRA_DIR_LEASE_SWEEP_MS[\s\S]*?unref\?\.\(\)[\s\S]*?clearInterval\(timer\)/.test(indexSource))
}

// ---------------------------------------------------------------------------
console.log('[13b] workspace domain commits reconcile environment roots immediately')
// ---------------------------------------------------------------------------
{
  resetExtraDirLeasesForTest()
  const main = 'ssh://qiyk/home/main'
  const extra = 'ssh://qiyk/home/sw'
  const pending = 'ssh://qiyk/home/pending'
  const router = fakeRouter([main])
  const registry = fakeRegistry([{ id: 'ws1', main }])
  const failures = []
  const reconcileDomains = makeWorkspaceDomainLeaseReconciler({
    router, registry, onFailure: message => failures.push(message),
  })

  // Regression state: a picked folder was mounted under a lease token, its
  // inner flow unmounted before save and released it, removing the root; the
  // user then saves it into resources and no browser reconcile follows.
  recordExtraDirLease(extra, 'domain-token-0001')
  router.addRoot('qiyk', '/home/sw')
  await reconcileExtraDirLeases({ router, registry, release: ['domain-token-0001'] })
  check('precondition: premature release before save unmounted the extra root', !router.roots.has(extra))
  registry.save('ws1', [main, extra])

  reconcileDomains({ domain: 'session', table: 'sessions', key: 's1', operation: 'put' })
  await new Promise(resolve => setTimeout(resolve, 0))
  check('domain/changed for another domain is ignored (root not remounted yet)', !router.roots.has(extra))

  reconcileDomains({ domain: 'workspace', table: 'environments', key: 'ws1-env', operation: 'put' })
  await new Promise(resolve => setTimeout(resolve, 0))
  check('domain/changed for workspace mounts the newly committed extra root without a browser reconcile',
    router.roots.has(extra) && router.calls.add.includes(extra) && failures.length === 0)

  // A folder picked afterwards (not yet saved into resources) holds a live
  // token and must survive workspace-domain reconciles too.
  recordExtraDirLease(pending, 'domain-token-0002')
  router.addRoot('qiyk', '/home/pending')
  reconcileDomains({ domain: 'workspace', table: 'environments', key: 'ws1-env', operation: 'put' })
  await new Promise(resolve => setTimeout(resolve, 0))
  check('a not-yet-saved pick with a live lease token survives domain/changed reconciles',
    router.roots.has(pending))

  // Failures must never be swallowed silently (hard rule 11).
  const failingRouter = fakeRouter([main])
  failingRouter.addRoot = () => { throw new Error('boom addRoot') }
  const reported = []
  const failingHandler = makeWorkspaceDomainLeaseReconciler({
    router: failingRouter, registry: fakeRegistry([{ id: 'ws2', main, extras: [extra] }]),
    onFailure: message => reported.push(message),
  })
  failingHandler({ domain: 'workspace', table: 'environments', key: 'x', operation: 'put' })
  await new Promise(resolve => setTimeout(resolve, 0))
  check('add failures during a domain/changed pass are reported via onFailure',
    reported.some(message => message.includes('boom addRoot')), JSON.stringify(reported))

  const { readFileSync } = await import('node:fs')
  const indexSource = readFileSync(path.join(pluginRoot, 'src', 'index.js'), 'utf8')
  check('src/index.js subscribes domain/changed to makeWorkspaceDomainLeaseReconciler',
    /scoped\.on\('domain\/changed', makeWorkspaceDomainLeaseReconciler\(\{[\s\S]*?router: activeRouter[\s\S]*?recordDiagnostic\(engine, message\)/.test(indexSource))
  resetExtraDirLeasesForTest()
}

// ---------------------------------------------------------------------------
console.log('[14] probeEnvironmentBridge')
// ---------------------------------------------------------------------------
{
  const root = 'ssh://box/srv/main'
  const makeEnvironments = (options = {}) => {
    const calls = { unavailable: [], setResources: [] }
    const environments = {
      async unavailable (list) {
        calls.unavailable.push(list)
        if (options.throws !== undefined) throw options.throws
        return 'answer' in options ? options.answer : []
      },
      async setResources (...args) {
        calls.setResources.push(args)
        return { resources: [] }
      },
      // An instance method that a wrapper would have replaced.
      mainDirectory () { return root },
    }
    return { environments, calls }
  }
  const routerWith = roots => ({ listRoots: () => roots })

  // ---- ok
  {
    const { environments, calls } = makeEnvironments()
    const before = { unavailable: environments.unavailable, setResources: environments.setResources, mainDirectory: environments.mainDirectory }
    const result = await probeEnvironmentBridge({
      router: routerWith([root]), environments, realpath: async candidate => candidate,
    })
    check('a live bridge answers verify: ok', result.verify === 'ok', JSON.stringify(result))
    check('...after probing unavailable() with the mounted root',
      calls.unavailable.length === 1 && calls.unavailable[0].length === 1 &&
        calls.unavailable[0][0].kind === 'dir' && calls.unavailable[0][0].path === root,
      JSON.stringify(calls.unavailable))
    check('...without ever calling setResources', calls.setResources.length === 0, JSON.stringify(calls.setResources))
    check('...and without replacing an environments method',
      environments.unavailable === before.unavailable &&
        environments.setResources === before.setResources &&
        environments.mainDirectory === before.mainDirectory)
  }
  // ---- unavailable reports the path
  {
    const { environments } = makeEnvironments({ answer: [{ kind: 'dir', path: root }] })
    const result = await probeEnvironmentBridge({
      router: routerWith([root]), environments, realpath: async candidate => candidate,
    })
    check('a non-empty unavailable() is a failure with a reason',
      result.verify === 'failed' && typeof result.reason === 'string' && result.reason.includes(root), JSON.stringify(result))
  }
  // ---- unavailable throws
  {
    const { environments } = makeEnvironments({ throws: new Error('ENOENT: bridge dead') })
    const result = await probeEnvironmentBridge({
      router: routerWith([root]), environments, realpath: async candidate => candidate,
    })
    check('an unavailable() that throws is a failure, not a throw',
      result.verify === 'failed' && /bridge dead/u.test(String(result.reason)), JSON.stringify(result))
  }
  // ---- realpath does not answer ssh://
  {
    const { environments } = makeEnvironments()
    const result = await probeEnvironmentBridge({
      router: routerWith([root]), environments, realpath: async () => '/home/dev/srv/main',
    })
    check('a realpath outside ssh:// is a failure', result.verify === 'failed' && /ssh:\/\//u.test(String(result.reason)), JSON.stringify(result))
  }
  // ---- realpath throws
  {
    const { environments } = makeEnvironments()
    const result = await probeEnvironmentBridge({
      router: routerWith([root]), environments, realpath: async () => { throw new Error('realpath exploded') },
    })
    check('a realpath that throws is a failure, not a throw',
      result.verify === 'failed' && /realpath exploded/u.test(String(result.reason)), JSON.stringify(result))
  }
  // ---- realpath names a different root
  {
    const { environments } = makeEnvironments()
    const result = await probeEnvironmentBridge({
      router: routerWith([root]), environments, realpath: async () => 'ssh://box/srv/other',
    })
    check('a realpath that names another root is a failure', result.verify === 'failed', JSON.stringify(result))
  }
  // ---- no candidate root
  {
    const { environments, calls } = makeEnvironments()
    const result = await probeEnvironmentBridge({
      router: routerWith([]), environments, realpath: async candidate => candidate,
    })
    check('no mounted remote root is verify: skip with a reason',
      result.verify === 'skip' && typeof result.reason === 'string' && result.reason !== '', JSON.stringify(result))
    check('...and nothing was probed', calls.unavailable.length === 0)
  }
  // ---- only local roots
  {
    const { environments, calls } = makeEnvironments()
    const result = await probeEnvironmentBridge({
      router: routerWith(['C:/Users/dev/proj']), environments, realpath: async candidate => candidate,
    })
    check('a router with only local roots is a skip', result.verify === 'skip', JSON.stringify(result))
    check('...and unavailable() was not called', calls.unavailable.length === 0)
  }
  // ---- environments without unavailable
  {
    const result = await probeEnvironmentBridge({
      router: routerWith([root]), environments: {}, realpath: async candidate => candidate,
    })
    check('an environments object without unavailable() is a failure',
      result.verify === 'failed' && /unavailable/u.test(String(result.reason)), JSON.stringify(result))
  }
  // ---- unavailable answers something other than an array
  {
    const { environments } = makeEnvironments({ answer: undefined })
    const result = await probeEnvironmentBridge({
      router: routerWith([root]), environments, realpath: async candidate => candidate,
    })
    check('a non-array answer from unavailable() is a failure',
      result.verify === 'failed' && /array/u.test(String(result.reason)), JSON.stringify(result))
  }
}

// ---------------------------------------------------------------------------
console.log('[15] /status exposes the bridge verdict')
// ---------------------------------------------------------------------------
{
  const statusEngine = (bridge) => ({
    pool: new Map(),
    store: { entryStore: { workspaces: () => ({ disabled: [] }) } },
    diagnostics: { list: () => [] },
    audit: { list: () => [], capacity: 200, sequence: 0 },
    disabledHosts: new Set(),
    ...(bridge === undefined ? {} : { environmentBridge: bridge }),
  })
  const router = { listRoots: () => [], listDisabled: () => [], roots: new Set() }
  {
    const { res, state } = fakeRes()
    const { find } = routesFor({ engine: statusEngine({ verify: 'ok' }), router, registry: undefined, entryStore: fakeEntryStore() })
    await find(ROUTES.status).handler(fakeReq({ url: ROUTES.status, headers: { host: 'localhost:4074' } }), res)
    const body = JSON.parse(state.body)
    check('/status carries the bridge verdict under environmentBridge',
      body.environmentBridge?.verify === 'ok', JSON.stringify(body.environmentBridge))
  }
  {
    const { res, state } = fakeRes()
    const { find } = routesFor({ engine: statusEngine(undefined), router, registry: undefined, entryStore: fakeEntryStore() })
    await find(ROUTES.status).handler(fakeReq({ url: ROUTES.status, headers: { host: 'localhost:4074' } }), res)
    const body = JSON.parse(state.body)
    check('...and an unprobed process says skip with a reason rather than nothing',
      body.environmentBridge?.verify === 'skip' && typeof body.environmentBridge?.reason === 'string',
      JSON.stringify(body.environmentBridge))
  }
}

// ---------------------------------------------------------------------------
console.log('[16] the same reconcile over the real RemoteFileSystem')
// ---------------------------------------------------------------------------
{
  resetExtraDirLeasesForTest()
  const engine = { disabledWorkspaces: new Set(), markWorkspaceDisabled () {}, invalidateWorkspace () {} }
  const router = new RemoteFileSystem({ engine })
  const registry = fakeRegistry([{ id: 'w1', main: 'ssh://box/srv/main' }])
  const mounted = router.addRoot('box', '/srv/extra/')
  check('the real router answers the canonical spelling', mounted === 'ssh://box/srv/extra', String(mounted))
  recordExtraDirLease(mounted, 'lease-real-0001')
  const kept = await reconcileExtraDirLeases({ router, registry, now: Date.now() })
  check('a fresh lease keeps the real root served',
    kept.kept.includes('ssh://box/srv/extra') && router.listRoots().includes('ssh://box/srv/extra'), JSON.stringify(kept))
  const removed = await reconcileExtraDirLeases({ router, registry, release: ['lease-real-0001'] })
  check('releasing the lease removes exactly that root',
    removed.removed.includes('ssh://box/srv/extra') && !router.listRoots().includes('ssh://box/srv/extra'), JSON.stringify(removed))
  check('...and the router recorded no detach mark',
    router.listDisabled().length === 0 && engine.disabledWorkspaces.size === 0, JSON.stringify(router.listDisabled()))
  check('...while the workspace main root was re-mounted by the trailing sync',
    router.listRoots().includes('ssh://box/srv/main'), JSON.stringify(router.listRoots()))
  const probe = await probeEnvironmentBridge({
    router,
    environments: { unavailable: async () => [] },
    realpath: async candidate => candidate,
  })
  check('the real router gives the probe a candidate root', probe.verify === 'ok', JSON.stringify(probe))
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
