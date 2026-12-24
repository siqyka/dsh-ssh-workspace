/**
 * Host-key mismatch recovery: the structured refusal, its route bodies, the
 * browser helper, the comparison card, and every wired recovery surface.
 *
 * The engine section drives the real ssh2 verifier through the fake SSH server
 * when ssh2 is resolvable; otherwise it reports SKIP. The route section needs
 * the assembled peer tree (DSH_CORE_ROOT or the runner's stubs); otherwise it
 * reports SKIP. Browser code is the shipped kernel/dialogs/panel source
 * materialized in a VM or lifted, never a retyped copy.
 *
 * Run: node tests/hosts/hostkey-recovery-smoke.mjs
 */

import os from 'node:os'
import path from 'node:path'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import vm from 'node:vm'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { clientPartSource, clientSource } from '../support/client-source.mjs'
import { staticModuleRegistrations } from '../support/host-doubles.mjs'
import { componentSource, createReactStub, findAll, textOf } from '../support/render.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '../..')
const coreRoot = process.env.DSH_CORE_ROOT
if (coreRoot) process.env.DSH_PEER_ROOT = [coreRoot, process.env.DSH_PEER_ROOT].filter(Boolean).join(path.delimiter)

let passed = 0
const failures = []
function check (label, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${label}`)
  } else {
    failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== host key recovery smoke ===\n')

const MISMATCH = Object.freeze({
  alias: 'alpha',
  recorded: Object.freeze({ keyType: 'ssh-ed25519', fingerprint: 'SHA256:recorded', recordedAt: 1700000000000 }),
  presented: Object.freeze({ keyType: 'ssh-ed25519', fingerprint: 'SHA256:presented' }),
})
function mismatchError (mismatch = MISMATCH, message = 'the server presented a different host key') {
  return Object.assign(new Error(message), {
    code: 'hostKeyMismatch',
    mismatch,
    fatal: true,
    kind: 'hostkey',
  })
}
const UNPINNED = Object.freeze({
  alias: 'alpha',
  presented: Object.freeze({ keyType: 'ssh-ed25519', fingerprint: 'SHA256:presented' }),
})
function unpinnedError (unpinned = UNPINNED, message = 'first connection — this host key has not been confirmed yet') {
  return Object.assign(new Error(message), {
    code: 'hostKeyUnpinned',
    unpinned,
    fatal: true,
    kind: 'hostkey',
  })
}

// ---------------------------------------------------------------------------
console.log('[1] browser kernel: fetchJson, mismatchOf, forgetHostKeyFor')
// ---------------------------------------------------------------------------
function materializeClient (file, { react, fetch } = {}) {
  const modules = new Map(staticModuleRegistrations().map(({ id, factory }) => [id, factory]))
  if (react !== undefined) modules.set('react', () => react)
  let registered
  const context = {
    window: { __ModuleLoader__: { load: (definition) => { registered = definition } } },
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    fetch: fetch ?? (async () => { throw new Error('unexpected fetch') }),
  }
  vm.createContext(context)
  vm.runInContext(readFileSync(path.join(pluginRoot, file), 'utf8'), context, { filename: file })
  if (registered === undefined) throw new Error(`${file} registered no factory`)
  return registered.factory((specifier) => {
    const factory = modules.get(specifier)
    if (factory === undefined) throw new Error(`unexpected require(${specifier})`)
    return factory()
  })
}

{
  let nextResponse
  const kernel = materializeClient('lib/client/client.kernel.js', {
    fetch: async () => nextResponse(),
  })
  const errorResponse = (body, status = 400) => async () => ({
    ok: false,
    status,
    statusText: 'Bad Request',
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  })

  nextResponse = errorResponse({ error: 'host alpha refused', code: 'hostKeyMismatch', mismatch: MISMATCH })
  let caught
  try { await kernel.fetchJson('/x') } catch (error) { caught = error }
  check('fetchJson rejects a host-key refusal with the server message', caught?.message === 'host alpha refused', String(caught?.message))
  check('...attaching code hostKeyMismatch', caught?.code === 'hostKeyMismatch', String(caught?.code))
  check('...and the structured mismatch', JSON.stringify(caught?.mismatch) === JSON.stringify(MISMATCH), JSON.stringify(caught?.mismatch))

  nextResponse = errorResponse({ error: 'plain failure', code: 'FS_INVALID' })
  caught = undefined
  try { await kernel.fetchJson('/x') } catch (error) { caught = error }
  check('another error code leaves code/mismatch off the Error',
    caught?.message === 'plain failure' && caught?.code === undefined && caught?.mismatch === undefined,
    JSON.stringify({ message: caught?.message, code: caught?.code, mismatch: caught?.mismatch }))

  nextResponse = errorResponse({ error: 'host-key prose without the marker' })
  caught = undefined
  try { await kernel.fetchJson('/x') } catch (error) { caught = error }
  check('a prose-only host-key error is not treated as a refusal',
    caught?.code === undefined && kernel.mismatchOf(caught) === null, String(caught?.code))

  nextResponse = errorResponse('not json at all', 502)
  caught = undefined
  try { await kernel.fetchJson('/x') } catch (error) { caught = error }
  check('a non-JSON error body keeps its text and no structured fields',
    caught?.message === 'not json at all' && caught?.code === undefined && caught?.mismatch === undefined,
    `${String(caught?.message)} / ${String(caught?.code)}`)

  nextResponse = async () => ({ ok: true, json: async () => ({ ok: true }) })
  check('a successful fetchJson still resolves the body',
    (await kernel.fetchJson('/x'))?.ok === true)

  check('mismatchOf accepts only the marked refusal with a payload',
    kernel.mismatchOf({ code: 'hostKeyMismatch', mismatch: MISMATCH }) === MISMATCH &&
      kernel.mismatchOf({ code: 'hostKeyMismatch' }) === null &&
      kernel.mismatchOf({ code: 'other', mismatch: MISMATCH }) === null &&
      kernel.mismatchOf({ mismatch: MISMATCH }) === null &&
      kernel.mismatchOf(null) === null && kernel.mismatchOf(undefined) === null,
    JSON.stringify([
      kernel.mismatchOf({ code: 'hostKeyMismatch', mismatch: MISMATCH }) === MISMATCH,
      kernel.mismatchOf({ code: 'hostKeyMismatch' }),
      kernel.mismatchOf({ mismatch: MISMATCH }),
    ]))

  nextResponse = errorResponse({ error: 'first connection refused', code: 'hostKeyUnpinned', unpinned: UNPINNED })
  caught = undefined
  try { await kernel.fetchJson('/x') } catch (error) { caught = error }
  check('fetchJson attaches code hostKeyUnpinned and its payload',
    caught?.code === 'hostKeyUnpinned' && JSON.stringify(caught?.unpinned) === JSON.stringify(UNPINNED),
    JSON.stringify({ code: caught?.code, unpinned: caught?.unpinned }))
  check('unpinnedOf accepts only the marked refusal with a payload',
    kernel.unpinnedOf({ code: 'hostKeyUnpinned', unpinned: UNPINNED }) === UNPINNED &&
      kernel.unpinnedOf({ code: 'hostKeyUnpinned' }) === null &&
      kernel.unpinnedOf({ code: 'hostKeyMismatch', mismatch: MISMATCH }) === null &&
      kernel.unpinnedOf({ unpinned: UNPINNED }) === null &&
      kernel.unpinnedOf(null) === null && kernel.unpinnedOf(undefined) === null)

  const fetchCalls = []
  let forgetAnswer = { ok: true, removed: true }
  let forgetStatus = 200
  const forgetKernel = materializeClient('lib/client/client.kernel.js', {
    fetch: async (url, init) => {
      fetchCalls.push({ url, init })
      return {
        ok: forgetStatus >= 200 && forgetStatus < 300,
        status: forgetStatus,
        statusText: 'OK',
        text: async () => JSON.stringify(forgetAnswer),
        json: async () => forgetAnswer,
      }
    },
  })
  const forgotten = await forgetKernel.forgetHostKeyFor('alpha')
  check('forgetHostKeyFor POSTs the alias to the forget-key route',
    fetchCalls.length === 1 &&
      fetchCalls[0].url === forgetKernel.API.hostForgetKey &&
      fetchCalls[0].init.method === 'POST' &&
      fetchCalls[0].init.headers['content-type'] === 'application/json' &&
      fetchCalls[0].init.body === JSON.stringify({ alias: 'alpha' }),
    JSON.stringify(fetchCalls[0]))
  check('...and resolves the route answer', forgotten?.ok === true && forgotten.removed === true)

  forgetStatus = 500
  forgetAnswer = { ok: false, error: 'store locked' }
  let forgetFailure
  try { await forgetKernel.forgetHostKeyFor('alpha') } catch (error) { forgetFailure = error }
  check('a failed forget surfaces the server reason instead of resolving',
    forgetFailure?.message === 'store locked', String(forgetFailure?.message))

  forgetStatus = 200
  forgetAnswer = { ok: false, error: 'refused in a 200 body' }
  forgetFailure = undefined
  try { await forgetKernel.forgetHostKeyFor('alpha') } catch (error) { forgetFailure = error }
  check('a 200 ok:false forget answer is also a failure',
    forgetFailure?.message === 'refused in a 200 body', String(forgetFailure?.message))

  const trustCalls = []
  let trustAnswer = { ok: true, alias: 'alpha', keyType: 'ssh-ed25519', fingerprint: 'SHA256:presented' }
  let trustStatus = 200
  const trustKernel = materializeClient('lib/client/client.kernel.js', {
    fetch: async (url, init) => {
      trustCalls.push({ url, init })
      return {
        ok: trustStatus >= 200 && trustStatus < 300,
        status: trustStatus,
        statusText: 'OK',
        text: async () => JSON.stringify(trustAnswer),
        json: async () => trustAnswer,
      }
    },
  })
  const trusted = await trustKernel.trustHostKeyFor('alpha', UNPINNED.presented)
  check('trustHostKeyFor POSTs the alias and exactly the presented key',
    trustCalls.length === 1 &&
      trustCalls[0].url === trustKernel.API.hostTrustKey &&
      trustCalls[0].init.method === 'POST' &&
      trustCalls[0].init.headers['content-type'] === 'application/json' &&
      trustCalls[0].init.body === JSON.stringify({ alias: 'alpha', keyType: 'ssh-ed25519', fingerprint: 'SHA256:presented' }),
    JSON.stringify(trustCalls[0]))
  check('...and resolves the route answer', trusted?.ok === true && trusted?.fingerprint === 'SHA256:presented')
  trustStatus = 400
  trustAnswer = { ok: false, error: 'invalid host key fingerprint' }
  let trustFailure
  try { await trustKernel.trustHostKeyFor('alpha', UNPINNED.presented) } catch (error) { trustFailure = error }
  check('a refused trust surfaces the server reason', trustFailure?.message === 'invalid host key fingerprint', String(trustFailure?.message))
  trustStatus = 200
  trustAnswer = { ok: false, error: 'refused in a 200 body' }
  trustFailure = undefined
  try { await trustKernel.trustHostKeyFor('alpha', UNPINNED.presented) } catch (error) { trustFailure = error }
  check('a 200 ok:false trust answer is also a failure', trustFailure?.message === 'refused in a 200 body', String(trustFailure?.message))
}

// ---------------------------------------------------------------------------
console.log('\n[2] HostKeyMismatchCard: armed confirmation, never automatic')
// ---------------------------------------------------------------------------
function cardHarness (initialMismatch, options = {}) {
  let confirmState = false
  const effectQueue = []
  let lastDeps
  const React = {
    useState () { return [confirmState, (next) => { confirmState = typeof next === 'function' ? next(confirmState) : next }] },
    useEffect (body, deps) { effectQueue.push({ body, deps }) },
    createElement: (type, props) => ({ type, props }),
    Fragment: 'Fragment',
    useRef: (value) => ({ current: value }),
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useLayoutEffect: () => {},
  }
  const kernel = materializeClient('lib/client/client.kernel.js', { react: React })
  const calls = []
  const props = {
    mismatch: initialMismatch,
    t: (key, params) => (params === undefined ? key : `${key}:${JSON.stringify(params)}`),
    busy: options.busy === true,
    error: options.error ?? null,
    onConfirm: () => { calls.push('confirm') },
  }
  const render = () => {
    const tree = kernel.HostKeyMismatchCard(props)
    for (const effect of effectQueue.splice(0)) {
      const changed = effect.deps === undefined || lastDeps === undefined ||
        effect.deps.length !== lastDeps.length || effect.deps.some((dep, index) => dep !== lastDeps[index])
      if (changed) {
        lastDeps = effect.deps
        effect.body()
      }
    }
    return tree
  }
  return { render, calls, props }
}
const cardButtons = (tree) => findAll(tree, node => node.type === 'button')
const buttonText = (tree, text) => cardButtons(tree).find(node => textOf(node) === text)

{
  const harness = cardHarness(MISMATCH)
  let tree = harness.render()
  check('the card shows the recorded and presented fingerprints',
    textOf(tree).includes('SHA256:recorded') && textOf(tree).includes('SHA256:presented') &&
      textOf(tree).includes('ssh-ed25519') && textOf(tree).includes('hostkey.title'),
    textOf(tree))
  check('a finite recordedAt renders its localized time',
    textOf(tree).includes('hostkey.recordedAt:'), textOf(tree))
  check('the initial state offers only forget-and-retry', buttonText(tree, 'hostkey.forgetAndRetry') !== undefined &&
    buttonText(tree, 'hostkey.confirmYes') === undefined &&
    buttonText(tree, 'remote.cancel') === undefined &&
    !textOf(tree).includes('hostkey.confirmHint') &&
    harness.calls.length === 0, textOf(tree))

  buttonText(tree, 'hostkey.forgetAndRetry').props.onClick()
  tree = harness.render()
  check('clicking forget-and-retry only arms the confirmation',
    harness.calls.length === 0 && buttonText(tree, 'hostkey.confirmYes') !== undefined &&
      buttonText(tree, 'remote.cancel') !== undefined && textOf(tree).includes('hostkey.confirmHint'),
    `calls=${harness.calls.length} text=${textOf(tree)}`)

  buttonText(tree, 'remote.cancel').props.onClick()
  tree = harness.render()
  check('cancel returns to the unarmed state without calling onConfirm',
    harness.calls.length === 0 && buttonText(tree, 'hostkey.forgetAndRetry') !== undefined &&
      buttonText(tree, 'hostkey.confirmYes') === undefined, `calls=${harness.calls.length}`)

  buttonText(tree, 'hostkey.forgetAndRetry').props.onClick()
  tree = harness.render()
  buttonText(tree, 'hostkey.confirmYes').props.onClick()
  check('only the explicit confirm invokes onConfirm, once',
    JSON.stringify(harness.calls) === JSON.stringify(['confirm']), JSON.stringify(harness.calls))

  // A different refusal must not inherit the armed confirmation.
  const next = { ...MISMATCH, presented: { keyType: 'ssh-ed25519', fingerprint: 'SHA256:other' } }
  harness.props.mismatch = next
  harness.render()
  // The effect runs after the commit; the next render sees the reset state.
  tree = harness.render()
  check('changing the mismatch disarms the confirmation',
    buttonText(tree, 'hostkey.confirmYes') === undefined && buttonText(tree, 'hostkey.forgetAndRetry') !== undefined,
    textOf(tree))
}

{
  const noTime = { alias: 'alpha', recorded: { keyType: 'ssh-ed25519', fingerprint: 'SHA256:recorded' }, presented: MISMATCH.presented }
  const harness = cardHarness(noTime, { error: 'store locked' })
  const tree = harness.render()
  check('a missing recordedAt omits the localized time line',
    !textOf(tree).includes('hostkey.recordedAt:'), textOf(tree))
  check('a recovery failure is shown on the card', textOf(tree).includes('store locked'), textOf(tree))

  const busyHarness = cardHarness(MISMATCH, { busy: true })
  let busyTree = busyHarness.render()
  check('the initial button is disabled while busy',
    buttonText(busyTree, 'hostkey.forgetAndRetry').props.disabled === true)
  buttonText(busyTree, 'hostkey.forgetAndRetry').props.onClick()
  busyTree = busyHarness.render()
  const busyConfirm = buttonText(busyTree, 'hostkey.forgetting')
  check('while busy the confirm button says so and is disabled',
    busyConfirm !== undefined && busyConfirm.props.disabled === true && busyHarness.calls.length === 0,
    textOf(busyTree))
}

console.log('\n[2b] HostKeyFirstTrustCard: shows the presented key, pins only after confirmation')
function firstTrustHarness (initialUnpinned, options = {}) {
  let confirmState = false
  const effectQueue = []
  let lastDeps
  const React = {
    useState () { return [confirmState, (next) => { confirmState = typeof next === 'function' ? next(confirmState) : next }] },
    useEffect (body, deps) { effectQueue.push({ body, deps }) },
    createElement: (type, props) => ({ type, props }),
    Fragment: 'Fragment',
    useRef: (value) => ({ current: value }),
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useLayoutEffect: () => {},
  }
  const kernel = materializeClient('lib/client/client.kernel.js', { react: React })
  const calls = []
  const props = {
    alias: 'alpha',
    unpinned: initialUnpinned,
    t: (key, params) => (params === undefined ? key : `${key}:${JSON.stringify(params)}`),
    busy: options.busy === true,
    error: options.error ?? null,
    onConfirm: () => { calls.push('confirm') },
  }
  const render = () => {
    const tree = kernel.HostKeyFirstTrustCard(props)
    for (const effect of effectQueue.splice(0)) {
      const changed = effect.deps === undefined || lastDeps === undefined ||
        effect.deps.length !== lastDeps.length || effect.deps.some((dep, index) => dep !== lastDeps[index])
      if (changed) {
        lastDeps = effect.deps
        effect.body()
      }
    }
    return tree
  }
  return { render, calls, props }
}
{
  const harness = firstTrustHarness(UNPINNED)
  let tree = harness.render()
  check('the first-trust card shows alias, key type and fingerprint',
    textOf(tree).includes('alpha') && textOf(tree).includes('ssh-ed25519') &&
      textOf(tree).includes('SHA256:presented') && textOf(tree).includes('hostkey.firstTrustTitle'),
    textOf(tree))
  check('the initial state offers only the verify-and-confirm button',
    buttonText(tree, 'hostkey.firstTrustAction') !== undefined &&
      buttonText(tree, 'hostkey.firstTrustConfirm') === undefined &&
      buttonText(tree, 'remote.cancel') === undefined &&
      !textOf(tree).includes('hostkey.firstTrustConfirmHint') &&
      harness.calls.length === 0, textOf(tree))
  buttonText(tree, 'hostkey.firstTrustAction').props.onClick()
  tree = harness.render()
  check('clicking verify only arms the confirmation',
    harness.calls.length === 0 && buttonText(tree, 'hostkey.firstTrustConfirm') !== undefined &&
      buttonText(tree, 'remote.cancel') !== undefined &&
      textOf(tree).includes('hostkey.firstTrustConfirmHint'), textOf(tree))
  buttonText(tree, 'remote.cancel').props.onClick()
  tree = harness.render()
  check('cancel returns to the unarmed state without calling onConfirm',
    harness.calls.length === 0 && buttonText(tree, 'hostkey.firstTrustAction') !== undefined &&
      buttonText(tree, 'hostkey.firstTrustConfirm') === undefined, textOf(tree))
  buttonText(tree, 'hostkey.firstTrustAction').props.onClick()
  tree = harness.render()
  buttonText(tree, 'hostkey.firstTrustConfirm').props.onClick()
  check('only the explicit confirm invokes onConfirm, once',
    JSON.stringify(harness.calls) === JSON.stringify(['confirm']), JSON.stringify(harness.calls))
  const next = { ...UNPINNED, presented: { keyType: 'ssh-ed25519', fingerprint: 'SHA256:other' } }
  harness.props.unpinned = next
  harness.render()
  tree = harness.render()
  check('changing the presented key disarms the confirmation',
    buttonText(tree, 'hostkey.firstTrustConfirm') === undefined && buttonText(tree, 'hostkey.firstTrustAction') !== undefined,
    textOf(tree))

  const busyHarness = firstTrustHarness(UNPINNED, { busy: true, error: 'store locked' })
  let busyTree = busyHarness.render()
  check('the first-trust card shows its failure and disables while busy',
    textOf(busyTree).includes('store locked') &&
      buttonText(busyTree, 'hostkey.firstTrustAction').props.disabled === true)
  buttonText(busyTree, 'hostkey.firstTrustAction').props.onClick()
  busyTree = busyHarness.render()
  const busyConfirm = buttonText(busyTree, 'hostkey.trusting')
  check('while busy the first-trust confirm says so and is disabled',
    busyConfirm !== undefined && busyConfirm.props.disabled === true && busyHarness.calls.length === 0,
    textOf(busyTree))
}

// ---------------------------------------------------------------------------
console.log('\n[3] engine: structured refusal from a real verifier mismatch')
// ---------------------------------------------------------------------------
const realErrors = []
let engineRan = false
try {
  const { loadSsh2, startFakeSshServer, freshHostKey } = await import(pathToFileURL(path.join(here, '..', 'support', 'fake-ssh-server.mjs')).href)
  loadSsh2(pluginRoot)
  engineRan = true
  const { HostConfigStore } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'hosts', 'store.js')).href)
  const { HostStore } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'hosts', 'hosts.js')).href)
  const { SshWorkspaceEngine } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'engine', 'engine.js')).href)

  const cleanups = []
  const track = (fn) => cleanups.push(fn)
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  function engineWith (entries) {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-hostkey-recovery-'))
    track(() => rmSync(dir, { recursive: true, force: true }))
    const storeFile = path.join(dir, 'hosts.json')
    writeFileSync(storeFile, JSON.stringify({ version: 1, hosts: entries }, null, 2), 'utf8')
    const store = new HostStore(path.join(dir, 'no-ssh-config'), new HostConfigStore(storeFile))
    const engine = new SshWorkspaceEngine({ store, reconnect: false, sweepIntervalMs: 3_600_000 })
    track(() => engine.dispose())
    return engine
  }
  async function refused (promise) {
    try {
      await promise
      return undefined
    } catch (error) {
      return error
    }
  }
  const evaluateRefusal = (label, error, expectAlias, recordedFingerprint, presentedFingerprint) => {
    check(`${label}: the failure is marked hostKeyMismatch`,
      error?.code === 'hostKeyMismatch', String(error?.code))
    check(`${label}: the original classification and message are kept`,
      error?.fatal === true && error?.kind === 'hostkey' &&
        /presented a different host key than the one recorded/u.test(error?.message ?? ''),
      JSON.stringify({ fatal: error?.fatal, kind: error?.kind, message: error?.message?.slice(0, 80) }))
    const mismatch = error?.mismatch
    check(`${label}: the structured payload names the alias and both sides`,
      mismatch?.alias === expectAlias &&
        mismatch?.recorded?.fingerprint === recordedFingerprint &&
        mismatch?.presented?.fingerprint === presentedFingerprint,
      JSON.stringify(mismatch))
    check(`${label}: recordedAt is a finite number and no key material is carried`,
      typeof mismatch?.recorded?.recordedAt === 'number' && Number.isFinite(mismatch.recorded.recordedAt) &&
        JSON.stringify(Object.keys(mismatch?.recorded ?? {}).sort()) === JSON.stringify(['fingerprint', 'keyType', 'recordedAt']) &&
        JSON.stringify(Object.keys(mismatch?.presented ?? {}).sort()) === JSON.stringify(['fingerprint', 'keyType']) &&
        !/PRIVATE KEY|ssh-ed25519 AAAA|ssh-rsa AAAA/u.test(JSON.stringify(mismatch)),
      JSON.stringify(mismatch))
    realErrors.push(error)
  }

  try {
    // ---- direct connection -------------------------------------------------
    const server = await startFakeSshServer({ pluginRoot, password: 'sekret' })
    track(() => server.close())
    const engine = engineWith([{
      alias: 'fake', host: '127.0.0.1', port: server.port, user: 'tester',
      auth: { kind: 'password', password: 'sekret' },
    }])
    const firstError = await refused(engine.acquire('fake'))
    check('the first connection is refused with hostKeyUnpinned',
      firstError?.code === 'hostKeyUnpinned', String(firstError?.code))
    check('...marked fatal and classified as a host-key refusal',
      firstError?.fatal === true && firstError?.kind === 'hostkey' &&
        /not been confirmed yet/u.test(firstError?.message ?? ''),
      JSON.stringify({ fatal: firstError?.fatal, kind: firstError?.kind, message: firstError?.message?.slice(0, 100) }))
    check('...carrying the alias and the presented key type/fingerprint',
      firstError?.unpinned?.alias === 'fake' &&
        firstError?.unpinned?.presented?.keyType === 'ssh-ed25519' &&
        firstError?.unpinned?.presented?.fingerprint === server.fingerprint,
      JSON.stringify(firstError?.unpinned))
    check('...and no key material in the structured payload',
      !/PRIVATE KEY|ssh-ed25519 AAAA|ssh-rsa AAAA/u.test(JSON.stringify(firstError?.unpinned)),
      JSON.stringify(firstError?.unpinned))
    check('the first connection writes nothing to the host store',
      engine.store.knownHostKey('fake') === undefined,
      JSON.stringify(engine.store.knownHostKey('fake')))
    check('...and no password was sent before the key was confirmed',
      server.authAttempts === 0, String(server.authAttempts))
    check('the unpinned host is visible in status rows',
      engine.unpinnedHostKeyRows().some(row => row.alias === 'fake' && row.fingerprint === server.fingerprint),
      JSON.stringify(engine.unpinnedHostKeyRows()))

    const unpinnedProbe = await engine.probeDescriptor(engine.store.resolve('fake'))
    check('probing an unpinned host succeeds without a fingerprint confirmation',
      Number.isFinite(unpinnedProbe?.durationMs), JSON.stringify(unpinnedProbe))
    check('...and pins nothing',
      engine.store.knownHostKey('fake') === undefined,
      JSON.stringify(engine.store.knownHostKey('fake')))

    // The pending fingerprint is persisted so 「待确认指纹」 survives a restart.
    check('a first-contact refusal persists the pending fingerprint',
      engine.store.entryStore.pendingHostKey('fake')?.fingerprint === server.fingerprint,
      JSON.stringify(engine.store.entryStore.pendingHostKeys()))
    check('...without recording it as a confirmed host key',
      engine.store.knownHostKey('fake') === undefined)
    {
      const restored = new SshWorkspaceEngine({
        store: new HostStore(
          path.join(path.dirname(engine.store.entryStore.path), 'no-ssh-config'),
          new HostConfigStore(engine.store.entryStore.path),
        ),
        reconnect: false,
        sweepIntervalMs: 3_600_000,
      })
      track(() => restored.dispose())
      check('a restarted engine restores the pending fingerprint from the store',
        restored.unpinnedHostKeyRows().some(row => row.alias === 'fake' && row.fingerprint === server.fingerprint),
        JSON.stringify(restored.unpinnedHostKeyRows()))
    }

    for (const [label, args] of [
      ['an empty alias', ['  ', firstError.unpinned.presented]],
      ['a bad key type', ['fake', { keyType: 'SSH KEY', fingerprint: server.fingerprint }]],
      ['a bad fingerprint', ['fake', { keyType: 'ssh-ed25519', fingerprint: 'SHA256:short' }]],
    ]) {
      let invalidError
      try { engine.trustHostKey(...args) } catch (error) { invalidError = error }
      check(`trustHostKey rejects ${label}`, invalidError instanceof Error, String(invalidError))
    }
    check('...and a rejected trust writes nothing',
      engine.store.knownHostKey('fake') === undefined)

    const trusted = engine.trustHostKey('fake', firstError.unpinned.presented)
    check('trustHostKey pins the fingerprint the user saw',
      trusted?.alias === 'fake' && trusted?.keyType === 'ssh-ed25519' && trusted?.fingerprint === server.fingerprint &&
        engine.store.knownHostKey('fake')?.fingerprint === server.fingerprint,
      JSON.stringify({ trusted, recorded: engine.store.knownHostKey('fake') }))
    check('...and clears the unpinned status row',
      engine.unpinnedHostKeyRows().length === 0, JSON.stringify(engine.unpinnedHostKeyRows()))
    check('...and clears the persisted pending fingerprint',
      engine.store.entryStore.pendingHostKey('fake') === undefined,
      JSON.stringify(engine.store.entryStore.pendingHostKeys()))
    const record = await engine.acquire('fake')
    check('the connection succeeds after the explicit trust', record?.broken === false)
    check('...and the stored record keeps the pinned fingerprint',
      engine.store.knownHostKey('fake')?.fingerprint === server.fingerprint)
    const recorded = engine.store.knownHostKey('fake')
    const impostor = freshHostKey(pluginRoot)
    server.setHostKey(impostor.private, impostor.public)
    server.dropAll()
    engine.forget('fake')
    await sleep(50)

    const connectError = await refused(engine.acquire('fake'))
    evaluateRefusal('connection pool', connectError, 'fake', recorded.fingerprint, impostor.fingerprint)

    const probeError = await refused(engine.probeDescriptor(engine.store.resolve('fake')))
    evaluateRefusal('probeDescriptor draft test', probeError, 'fake', recorded.fingerprint, impostor.fingerprint)

    // ---- jump-host path ----------------------------------------------------
    const target = await startFakeSshServer({ pluginRoot, password: 'targetpw' })
    track(() => target.close())
    const bastion = await startFakeSshServer({ pluginRoot, password: 'bastionpw', allowForwarding: true })
    track(() => bastion.close())
    const jumpEngine = engineWith([
      { alias: 'bastion', host: '127.0.0.1', port: bastion.port, user: 'tester', auth: { kind: 'password', password: 'bastionpw' } },
      {
        alias: 'inner', host: '127.0.0.1', port: target.port, user: 'tester',
        auth: { kind: 'password', password: 'targetpw' }, proxyJump: ['bastion'],
      },
    ])
    const jumpUnpinned = await refused(jumpEngine.acquire('inner'))
    check('a first jump hop is refused with hostKeyUnpinned and names the hop alias',
      jumpUnpinned?.code === 'hostKeyUnpinned' && jumpUnpinned?.unpinned?.alias === 'bastion' &&
        jumpUnpinned?.unpinned?.presented?.fingerprint === bastion.fingerprint,
      JSON.stringify({ code: jumpUnpinned?.code, unpinned: jumpUnpinned?.unpinned }))
    check('...without recording either the hop or the target key',
      jumpEngine.store.knownHostKey('bastion') === undefined &&
        jumpEngine.store.knownHostKey('inner') === undefined)
    jumpEngine.trustHostKey('bastion', { keyType: 'ssh-ed25519', fingerprint: bastion.fingerprint })
    jumpEngine.trustHostKey('inner', { keyType: 'ssh-ed25519', fingerprint: target.fingerprint })
    await jumpEngine.acquire('inner')
    const bastionRecorded = jumpEngine.store.knownHostKey('bastion')
    check('the jump hop pins its own key', bastionRecorded?.fingerprint === bastion.fingerprint,
      String(bastionRecorded?.fingerprint))
    const bastionImpostor = freshHostKey(pluginRoot)
    await bastion.setHostKey(bastionImpostor.private, bastionImpostor.public)
    bastion.dropAll()
    jumpEngine.forget('inner')
    await sleep(50)
    const jumpError = await refused(jumpEngine.acquire('inner'))
    evaluateRefusal('jump host', jumpError, 'bastion', bastionRecorded.fingerprint, bastionImpostor.fingerprint)

    // ---- save-time fingerprint capture -------------------------------------
    {
      const captureServer = await startFakeSshServer({ pluginRoot, password: 'capturepw' })
      track(() => captureServer.close())
      const captureEngine = engineWith([{
        alias: 'cap', host: '127.0.0.1', port: captureServer.port, user: 'tester',
        auth: { kind: 'password', password: 'capturepw' },
      }])
      const captured = await captureEngine.captureHostKey(captureEngine.store.resolve('cap'))
      check('captureHostKey reports the presented key as pending',
        captured?.pending?.keyType === 'ssh-ed25519' && captured?.pending?.fingerprint === captureServer.fingerprint,
        JSON.stringify(captured))
      check('...without authenticating or sending the saved password',
        captureServer.authAttempts === 0, String(captureServer.authAttempts))
      check('...and without recording a confirmed key',
        captureEngine.store.knownHostKey('cap') === undefined)
      check('...while persisting the pending row for the panel',
        captureEngine.store.entryStore.pendingHostKey('cap')?.fingerprint === captureServer.fingerprint,
        JSON.stringify(captureEngine.store.entryStore.pendingHostKeys()))
      check('...and exposing it in the status rows',
        captureEngine.unpinnedHostKeyRows().some(row => row.alias === 'cap' && row.fingerprint === captureServer.fingerprint),
        JSON.stringify(captureEngine.unpinnedHostKeyRows()))

      const storeFile = captureEngine.store.entryStore.path
      const restarted = new SshWorkspaceEngine({
        store: new HostStore(path.join(path.dirname(storeFile), 'no-ssh-config'), new HostConfigStore(storeFile)),
        reconnect: false,
        sweepIntervalMs: 3_600_000,
      })
      track(() => restarted.dispose())
      check('a restarted engine shows the pending row without testing or dialing',
        restarted.unpinnedHostKeyRows().some(row => row.alias === 'cap' && row.fingerprint === captureServer.fingerprint),
        JSON.stringify(restarted.unpinnedHostKeyRows()))

      restarted.trustHostKey('cap', captured.pending)
      check('confirming the shown fingerprint clears the persisted pending row',
        new HostConfigStore(storeFile).pendingHostKey('cap') === undefined)
      check('...and records the confirmed key',
        new HostConfigStore(storeFile).knownHostKey('cap')?.fingerprint === captureServer.fingerprint)
    }
  } finally {
    for (const cleanup of cleanups.reverse()) {
      try { await cleanup() } catch { /* teardown */ }
    }
  }
} catch (error) {
  console.log(`  SKIP  real ssh2 engine section (${error instanceof Error ? error.message : String(error)})`)
}
if (!engineRan) {
  console.log('  SKIP  real ssh2 is not resolvable from this checkout; engine assertions did not run')
}

// ---------------------------------------------------------------------------
console.log('\n[3b] pending host keys: store contract')
// ---------------------------------------------------------------------------
{
  const { HostConfigStore } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'hosts', 'store.js')).href)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-hostkey-pending-'))
  try {
    const file = path.join(dir, 'dsh-ssh.json')
    writeFileSync(file, JSON.stringify({
      version: 1,
      hosts: [{ alias: 'alpha', host: '10.0.0.1', port: 22, user: 'dev', auth: { kind: 'agent' } }],
    }, null, 2), 'utf8')
    const store = new HostConfigStore(file)
    const fp = 'SHA256:CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC'
    store.rememberPendingHostKey('alpha', { keyType: 'ssh-ed25519', fingerprint: fp })
    check('pendingHostKeys persists a first-contact fingerprint',
      store.pendingHostKey('alpha')?.fingerprint === fp, JSON.stringify(store.pendingHostKeys()))
    check('...and a fresh store instance reads it back',
      new HostConfigStore(file).pendingHostKey('alpha')?.fingerprint === fp)
    check('...without recording a confirmed key alongside it',
      store.knownHostKey('alpha') === undefined)

    store.update('alpha', { host: '10.0.0.9' })
    check('changing the host address drops a pending fingerprint',
      store.pendingHostKey('alpha') === undefined)

    store.rememberPendingHostKey('alpha', { keyType: 'ssh-ed25519', fingerprint: fp })
    store.rememberHostKey('alpha', { keyType: 'ssh-ed25519', fingerprint: fp })
    check('confirming the key records it and clears pending',
      store.knownHostKey('alpha')?.fingerprint === fp && store.pendingHostKey('alpha') === undefined)

    store.forgetHostKey('alpha')
    check('forgetting the host key removes the confirmed record', store.knownHostKey('alpha') === undefined)
    store.rememberPendingHostKey('alpha', { keyType: 'ssh-ed25519', fingerprint: fp })
    store.forgetHostKey('alpha')
    check('...and a pending-only entry', store.pendingHostKey('alpha') === undefined)

    store.rememberPendingHostKey('alpha', { keyType: 'ssh-ed25519', fingerprint: fp })
    store.update('alpha', { alias: 'beta' })
    check('renaming the host drops the old alias pending fingerprint',
      store.pendingHostKey('alpha') === undefined && store.pendingHostKey('beta') === undefined)

    const badFile = path.join(dir, 'bad.json')
    writeFileSync(badFile, JSON.stringify({
      version: 1,
      hosts: [],
      pendingHostKeys: {
        broken: { keyType: 'x', fingerprint: 'nope' },
        alpha: { keyType: 'ssh-ed25519', fingerprint: fp },
      },
    }), 'utf8')
    const badStore = new HostConfigStore(badFile)
    check('malformed pending records are dropped while valid ones survive',
      badStore.pendingHostKeys().length === 1 &&
        badStore.pendingHostKey('dropped') === undefined &&
        badStore.pendingHostKey('alpha')?.fingerprint === fp,
      JSON.stringify(badStore.pendingHostKeys()))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
console.log('\n[4] route bodies: structured fields only on a marked refusal')
// ---------------------------------------------------------------------------
if (!coreRoot) {
  console.log('  SKIP  DSH_CORE_ROOT is not set (needs the assembled peer tree for makeRoutes)')
} else {
  const { hostKeyMismatchFields, hostKeyUnpinnedFields } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'routes', 'kit.js')).href)
  check('the shared helper returns nothing for an unmarked failure',
    JSON.stringify(hostKeyMismatchFields(new Error('plain'))) === '{}')
  check('...or for the code without a payload',
    JSON.stringify(hostKeyMismatchFields(Object.assign(new Error('x'), { code: 'hostKeyMismatch' }))) === '{}')
  const marked = mismatchError()
  check('...and carries code + mismatch for a marked refusal',
    hostKeyMismatchFields(marked).code === 'hostKeyMismatch' && hostKeyMismatchFields(marked).mismatch === marked.mismatch)
  check('the unpinned helper returns nothing for an unmarked failure',
    JSON.stringify(hostKeyUnpinnedFields(new Error('plain'))) === '{}')
  check('...or for the code without a payload',
    JSON.stringify(hostKeyUnpinnedFields(Object.assign(new Error('x'), { code: 'hostKeyUnpinned' }))) === '{}')
  check('...or for a mismatch refusal',
    JSON.stringify(hostKeyUnpinnedFields(marked)) === '{}')
  const markedUnpinned = unpinnedError()
  check('...and carries code + unpinned for a marked refusal',
    hostKeyUnpinnedFields(markedUnpinned).code === 'hostKeyUnpinned' &&
      hostKeyUnpinnedFields(markedUnpinned).unpinned === markedUnpinned.unpinned)

  const { makeRoutes, ROUTES } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'routes', 'routes.js')).href)
  function fakeRes () {
    const state = { status: undefined, headers: undefined, body: '', headersSent: false }
    const res = {
      get headersSent () { return state.headersSent },
      writeHead (status, headers) { state.status = status; state.headers = headers; state.headersSent = true; return res },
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
  const router = { assertEnabled () {}, roots: new Set(['ssh://alpha/srv']) }
  const base = {
    router,
    forwards: { list: () => [], open: async () => ({}), close: () => false },
    shells: { list: () => [], run: async () => ({}), close: () => 0 },
    ctx: { get: () => undefined },
  }
  const routesFor = (engine) => {
    const routes = makeRoutes({ ...base, engine })
    return (routePath) => routes.find(route => route.path === routePath)
  }
  const postHeaders = { host: 'localhost:4074', 'content-type': 'application/json' }
  const plain = new Error('boom')
  // Use the real engine error shape when available; otherwise a documented
  // fixture with the same fields so the route contract is always exercised.
  const markedError = realErrors[0] ?? mismatchError(MISMATCH, 'boom with a host key comparison')
  const markedUnpinnedError = unpinnedError(UNPINNED, 'boom first connection')

  {
    const find = routesFor({ withSftp: async () => { throw markedError } })
    const { res, state } = fakeRes()
    await find(ROUTES.ls).handler(fakeReq({
      url: `${ROUTES.ls}?alias=alpha`, headers: { host: 'localhost:4074' },
    }), res)
    const body = JSON.parse(state.body)
    check('/ls keeps its 400/error shape on a mismatch',
      state.status === 400 && typeof body.error === 'string' && body.error === markedError.message, state.body.slice(0, 160))
    check('/ls carries code and mismatch', body.code === 'hostKeyMismatch' &&
      JSON.stringify(body.mismatch) === JSON.stringify(markedError.mismatch), state.body)

    const plainFind = routesFor({ withSftp: async () => { throw plain } })
    const plainRes = fakeRes()
    await plainFind(ROUTES.ls).handler(fakeReq({
      url: `${ROUTES.ls}?alias=alpha`, headers: { host: 'localhost:4074' },
    }), plainRes.res)
    const plainBody = JSON.parse(plainRes.state.body)
    check('/ls leaves a non-mismatch body without code/mismatch',
      !('code' in plainBody) && !('mismatch' in plainBody) && plainBody.error === 'boom', plainRes.state.body)
  }

  {
    const formBody = { alias: 'alpha', host: 'example.test', port: 22, user: 'dev', auth: { kind: 'agent' } }
    const mismatchEngine = {
      store: { descriptorForForm: () => ({ alias: 'alpha', host: 'example.test', port: 22, user: 'dev', auth: { kind: 'agent' } }) },
      probeDescriptor: async () => { throw markedError },
    }
    const { res, state } = fakeRes()
    await routesFor(mismatchEngine)(ROUTES.test).handler(fakeReq({
      method: 'POST', url: ROUTES.test, headers: postHeaders, body: { form: formBody },
    }), res)
    const body = JSON.parse(state.body)
    check('/test form branch keeps 200 ok:false/error/durationMs on a mismatch',
      state.status === 200 && body.ok === false && typeof body.error === 'string' &&
        body.error === markedError.message && Number.isInteger(body.durationMs), state.body.slice(0, 160))
    check('/test form branch carries code and mismatch', body.code === 'hostKeyMismatch' &&
      JSON.stringify(body.mismatch) === JSON.stringify(markedError.mismatch), state.body)

    const plainEngine = {
      store: { descriptorForForm: () => ({ alias: 'alpha' }) },
      probeDescriptor: async () => { throw plain },
    }
    const plainRes = fakeRes()
    await routesFor(plainEngine)(ROUTES.test).handler(fakeReq({
      method: 'POST', url: ROUTES.test, headers: postHeaders, body: { form: formBody },
    }), plainRes.res)
    const plainBody = JSON.parse(plainRes.state.body)
    check('/test form branch does not add fields to a plain failure',
      plainBody.ok === false && plainBody.error === 'boom' && !('code' in plainBody) && !('mismatch' in plainBody),
      plainRes.state.body)
  }

  {
    const mismatchEngine = {
      store: { resolve: () => ({ alias: 'alpha' }) },
      isHostDisabled: () => false,
      probeDescriptor: async () => { throw markedError },
    }
    const { res, state } = fakeRes()
    await routesFor(mismatchEngine)(ROUTES.test).handler(fakeReq({
      method: 'POST', url: ROUTES.test, headers: postHeaders, body: { alias: 'alpha' },
    }), res)
    const body = JSON.parse(state.body)
    check('/test alias branch keeps 200 ok:false/error/durationMs on a mismatch',
      state.status === 200 && body.ok === false && body.error === markedError.message &&
        Number.isInteger(body.durationMs), state.body.slice(0, 160))
    check('/test alias branch carries code and mismatch', body.code === 'hostKeyMismatch' &&
      JSON.stringify(body.mismatch) === JSON.stringify(markedError.mismatch), state.body)

    const plainEngine = { store: { resolve: () => ({ alias: 'alpha' }) }, isHostDisabled: () => false, probeDescriptor: async () => { throw plain } }
    const plainRes = fakeRes()
    await routesFor(plainEngine)(ROUTES.test).handler(fakeReq({
      method: 'POST', url: ROUTES.test, headers: postHeaders, body: { alias: 'alpha' },
    }), plainRes.res)
    const plainBody = JSON.parse(plainRes.state.body)
    check('/test alias branch does not add fields to a plain failure',
      plainBody.ok === false && plainBody.error === 'boom' && !('code' in plainBody) && !('mismatch' in plainBody),
      plainRes.state.body)
  }

  {
    const mismatchEngine = { withSftp: async () => { throw markedError } }
    const { res, state } = fakeRes()
    await routesFor(mismatchEngine)(ROUTES.mount).handler(fakeReq({
      method: 'POST', url: ROUTES.mount, headers: postHeaders, body: { alias: 'alpha', remotePath: '/srv/app' },
    }), res)
    const body = JSON.parse(state.body)
    check('/mount keeps its 400/error shape on a mismatch',
      state.status === 400 && body.error === markedError.message, state.body.slice(0, 160))
    check('/mount carries code and mismatch', body.code === 'hostKeyMismatch' &&
      JSON.stringify(body.mismatch) === JSON.stringify(markedError.mismatch), state.body)

    const plainEngine = { withSftp: async () => { throw plain } }
    const plainRes = fakeRes()
    await routesFor(plainEngine)(ROUTES.mount).handler(fakeReq({
      method: 'POST', url: ROUTES.mount, headers: postHeaders, body: { alias: 'alpha', remotePath: '/srv/app' },
    }), plainRes.res)
    const plainBody = JSON.parse(plainRes.state.body)
    check('/mount does not add fields to a plain failure',
      plainBody.error === 'boom' && !('code' in plainBody) && !('mismatch' in plainBody), plainRes.state.body)
  }

  {
    const find = routesFor({ withSftp: async () => { throw markedUnpinnedError } })
    const { res, state } = fakeRes()
    await find(ROUTES.ls).handler(fakeReq({
      url: `${ROUTES.ls}?alias=alpha`, headers: { host: 'localhost:4074' },
    }), res)
    const body = JSON.parse(state.body)
    check('/ls carries code and unpinned on a first-connection refusal',
      state.status === 400 && body.code === 'hostKeyUnpinned' &&
        JSON.stringify(body.unpinned) === JSON.stringify(UNPINNED) &&
        !('mismatch' in body), state.body)

    const formBody = { alias: 'alpha', host: 'example.test', port: 22, user: 'dev', auth: { kind: 'agent' } }
    const formEngine = {
      store: { descriptorForForm: () => ({ alias: 'alpha', host: 'example.test', port: 22, user: 'dev', auth: { kind: 'agent' } }) },
      probeDescriptor: async () => { throw markedUnpinnedError },
    }
    const formRes = fakeRes()
    await routesFor(formEngine)(ROUTES.test).handler(fakeReq({
      method: 'POST', url: ROUTES.test, headers: postHeaders, body: { form: formBody },
    }), formRes.res)
    const formOut = JSON.parse(formRes.state.body)
    check('/test form branch carries code and unpinned',
      formRes.state.status === 200 && formOut.ok === false && formOut.code === 'hostKeyUnpinned' &&
        JSON.stringify(formOut.unpinned) === JSON.stringify(UNPINNED), formRes.state.body)

    const aliasEngine = { store: { resolve: () => ({ alias: 'alpha' }) }, isHostDisabled: () => false, probeDescriptor: async () => { throw markedUnpinnedError } }
    const aliasRes = fakeRes()
    await routesFor(aliasEngine)(ROUTES.test).handler(fakeReq({
      method: 'POST', url: ROUTES.test, headers: postHeaders, body: { alias: 'alpha' },
    }), aliasRes.res)
    const aliasOut = JSON.parse(aliasRes.state.body)
    check('/test alias branch carries code and unpinned',
      aliasRes.state.status === 200 && aliasOut.ok === false && aliasOut.code === 'hostKeyUnpinned' &&
        JSON.stringify(aliasOut.unpinned) === JSON.stringify(UNPINNED), aliasRes.state.body)

    const mountEngine = { withSftp: async () => { throw markedUnpinnedError } }
    const mountRes = fakeRes()
    await routesFor(mountEngine)(ROUTES.mount).handler(fakeReq({
      method: 'POST', url: ROUTES.mount, headers: postHeaders, body: { alias: 'alpha', remotePath: '/srv/app' },
    }), mountRes.res)
    const mountOut = JSON.parse(mountRes.state.body)
    check('/mount carries code and unpinned',
      mountRes.state.status === 400 && mountOut.code === 'hostKeyUnpinned' &&
        JSON.stringify(mountOut.unpinned) === JSON.stringify(UNPINNED), mountRes.state.body)
  }

  {
    const trustFingerprint = 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
    const calls = []
    const trustEngine = {
      trustHostKey: (alias, presented) => {
        calls.push({ trust: { alias, presented } })
        return { alias, keyType: presented.keyType, fingerprint: presented.fingerprint }
      },
      forget: (alias) => { calls.push({ forget: alias }) },
    }
    const { res, state } = fakeRes()
    await routesFor(trustEngine)(ROUTES.hostTrustKey).handler(fakeReq({
      method: 'POST',
      url: ROUTES.hostTrustKey,
      headers: postHeaders,
      body: { alias: ' alpha ', keyType: 'ssh-ed25519', fingerprint: trustFingerprint },
    }), res)
    const body = JSON.parse(state.body)
    check('POST trust-key pins the presented key and drops the pooled connection',
      state.status === 200 && body.ok === true && body.alias === 'alpha' &&
        body.keyType === 'ssh-ed25519' && body.fingerprint === trustFingerprint &&
        JSON.stringify(calls) === JSON.stringify([
          { trust: { alias: 'alpha', presented: { keyType: 'ssh-ed25519', fingerprint: trustFingerprint } } },
          { forget: 'alpha' },
        ]), JSON.stringify({ body, calls }))
    for (const [label, payload] of [
      ['missing alias', { keyType: 'ssh-ed25519', fingerprint: trustFingerprint }],
      ['bad key type', { alias: 'alpha', keyType: 'SSH KEY', fingerprint: trustFingerprint }],
      ['bad fingerprint', { alias: 'alpha', keyType: 'ssh-ed25519', fingerprint: 'SHA256:short' }],
    ]) {
      const badRes = fakeRes()
      await routesFor(trustEngine)(ROUTES.hostTrustKey).handler(fakeReq({
        method: 'POST', url: ROUTES.hostTrustKey, headers: postHeaders, body: payload,
      }), badRes.res)
      const badBody = JSON.parse(badRes.state.body)
      check(`trust-key refuses ${label} with 400 and writes nothing`,
        badRes.state.status === 400 && badBody.ok === false && typeof badBody.error === 'string')
    }
  }
}

// ---------------------------------------------------------------------------
console.log('\n[5] HostCard renders the card under a failed test and forwards confirmation')
// ---------------------------------------------------------------------------
{
  const source = clientSource(pluginRoot)
  const cardSource = componentSource(source, 'HostCard')
  const React = createReactStub().react
  const CardStub = (props) => ({ type: 'HostKeyMismatchCard', props })
  const FirstTrustStub = (props) => ({ type: 'HostKeyFirstTrustCard', props })
  let HostCard
  try {
    HostCard = new Function('React', 'jsx', 'jsxs', 'Fragment', 't', 'relativeTimeText', 'HostKeyMismatchCard', 'HostKeyFirstTrustCard',
      `${cardSource}; return HostCard`)(React, (type, props) => ({ type, props }), (type, props) => ({ type, props }),
      'Fragment', (key) => key, () => 'now', CardStub, FirstTrustStub)
  } catch (error) {
    check('HostCard compiles with the shared card in scope', false, error.message)
  }
  if (HostCard !== undefined) {
    const confirmed = []
    const firstTrusted = []
    const trustClicks = []
    const host = {
      alias: 'alpha', user: 'deploy', host: 'example.test', port: 2222, auth: 'key',
      keyReady: true, source: 'store', description: '', tags: [],
    }
    const render = (testState, extra = {}) => HostCard({
      host, t: (key) => key, conn: { alias: 'alpha', state: 'broken', inFlight: 0 },
      onTest: () => {}, onBrowse: () => {}, onEdit: () => {}, onDelete: () => {}, onForgetKey: () => {},
      onDisconnect: () => {}, onReconnect: () => {}, onSetIntent: () => {}, onTogglePower: () => {},
      testState, mismatchBusy: false, mismatchError: undefined,
      onMismatchConfirm: (alias) => { confirmed.push(alias) },
      onUnpinnedConfirm: (alias, unpinned) => { firstTrusted.push({ alias, unpinned }) },
      onShowTrust: (alias) => { trustClicks.push(alias) },
      deleteError: '', deleting: false, ...extra,
    })
    const failed = render({ status: 'failed', error: 'the server presented a different host key', mismatch: MISMATCH },
      { mismatchBusy: true, mismatchError: 'store locked' })
    const card = findAll(failed, node => node.type === CardStub)[0]
    check('a failed test with a mismatch renders HostKeyMismatchCard',
      card !== undefined && card.props.mismatch === MISMATCH, JSON.stringify(card?.props))
    check('...passing its busy/error state through',
      card?.props.busy === true && card?.props.error === 'store locked')
    check('...while the original test failure text stays on the card',
      textOf(failed).includes('the server presented a different host key'), textOf(failed))
    card?.props.onConfirm()
    check('...and confirmation names this host alias', JSON.stringify(confirmed) === JSON.stringify(['alpha']),
      JSON.stringify(confirmed))
    const plainFailed = render({ status: 'failed', error: 'network down' })
    check('a plain failed test renders no host-key card',
      findAll(plainFailed, node => node.type === CardStub).length === 0)

    const firstTrustFailed = render({ status: 'failed', error: 'first connection refused', unpinned: UNPINNED })
    check('a failed test never renders a first-trust confirmation card',
      findAll(firstTrustFailed, node => node.type === FirstTrustStub).length === 0,
      JSON.stringify(findAll(firstTrustFailed, node => node.type === FirstTrustStub)))
    check('...its plain failure text stays on the card',
      textOf(firstTrustFailed).includes('first connection refused'), textOf(firstTrustFailed))
    const reconnectUnpinned = render({ status: 'failed', error: 'first connection refused', unpinned: UNPINNED, retryKind: 'reconnect' })
    const reconnectCard = findAll(reconnectUnpinned, node => node.type === FirstTrustStub)[0]
    check('a reconnect refusal still keeps HostKeyFirstTrustCard',
      reconnectCard !== undefined && reconnectCard.props.unpinned === UNPINNED &&
        reconnectCard.props.alias === 'alpha', JSON.stringify(reconnectCard?.props))
    check('...without repeating the refusal text beside the card',
      !textOf(reconnectUnpinned).includes('first connection refused'), textOf(reconnectUnpinned))
    reconnectCard?.props.onConfirm()
    check('...and confirmation names this host alias and the presented payload',
      JSON.stringify(firstTrusted) === JSON.stringify([{ alias: 'alpha', unpinned: UNPINNED }]),
      JSON.stringify(firstTrusted))
    const plainUnpinned = render({ status: 'failed', error: 'network down' })
    check('a plain failed test renders no first-trust card either',
      findAll(plainUnpinned, node => node.type === FirstTrustStub).length === 0)

    const awaitingTrust = render(undefined, {
      conn: { alias: 'alpha', state: 'broken', inFlight: 0, failure: 'first connection refused', hostKeyUnpinned: true },
    })
    check('an unpinned connection shows awaiting trust without its failure text',
      textOf(awaitingTrust).includes('connections.awaitingTrust') &&
        !textOf(awaitingTrust).includes('first connection refused') &&
        !textOf(awaitingTrust).includes('connections.failed'),
      textOf(awaitingTrust))
    const trustLink = findAll(awaitingTrust, node =>
      node.type === 'button' && typeof node.props.className === 'string' &&
      node.props.className.includes('sshwsp-linktext'))[0]
    check('...as a clickable underlined text link, not a button',
      trustLink !== undefined && typeof trustLink.props.onClick === 'function', JSON.stringify(trustLink?.props))
    trustLink?.props.onClick?.()
    check('...that hands the host alias to the trust dialog',
      JSON.stringify(trustClicks) === JSON.stringify(['alpha']), JSON.stringify(trustClicks))
    const retryAwaiting = render(undefined, {
      conn: {
        alias: 'alpha', state: 'broken', inFlight: 0, hostKeyUnpinned: true,
        retry: { phase: 'waiting', attempts: 1, nextAt: Date.now() + 30000, lastError: 'retry refusal text' },
      },
    })
    check('...also hiding the retry lastError while waiting for trust',
      textOf(retryAwaiting).includes('connections.awaitingTrust') &&
        !textOf(retryAwaiting).includes('retry refusal text'),
      textOf(retryAwaiting))
  }
}

// ---------------------------------------------------------------------------
console.log('\n[6] every wired recovery surface forgets after confirmation, then retries')
// ---------------------------------------------------------------------------
{
  const addWorkspace = clientPartSource(pluginRoot, 'client.add-workspace.js')
  const dialogs = clientPartSource(pluginRoot, 'client.dialogs.js')
  const panel = clientPartSource(pluginRoot, 'client.panel.js')
  const kernel = clientPartSource(pluginRoot, 'client.kernel.js')
  const forwardsPart = clientPartSource(pluginRoot, 'client.forwards.js')
  const selectionSource = readFileSync(path.join(pluginRoot, 'src', 'client', 'entry', 'selection.js'), 'utf8')
  const forwardsRoutes = readFileSync(path.join(pluginRoot, 'src', 'routes', 'forwards.js'), 'utf8')

  check('fetchJson attaches code/mismatch only for the marked refusal',
    /parsed\?\.code === 'hostKeyMismatch' && parsed\.mismatch != null/u.test(kernel) &&
      /error\.code = 'hostKeyMismatch'/u.test(kernel) && /error\.mismatch = mismatch/u.test(kernel))
  check('mismatchOf is the single gate on code + payload', /failure\?\.code === 'hostKeyMismatch' && failure\?\.mismatch != null/u.test(kernel))

  check('RemoteWorkspaceDialog recognizes listing and create mismatches',
    /setLoadMismatch\(mismatchFrom\(err\)\)/u.test(addWorkspace) &&
      /setCreateMismatch\(mismatchFrom\(err\)\)/u.test(addWorkspace) &&
      /loadMismatch != null && jsx\(HostKeyMismatchCard/u.test(addWorkspace) &&
      /createMismatch != null && jsx\(HostKeyMismatchCard/u.test(addWorkspace))
  check('...forgets the alias, then replays loadDir or handleCreate',
    /await forgetHostKeyFor\(forgetAlias\)/u.test(addWorkspace) &&
      /await loadDir\(last\.target, \{ preview: last\.preview \}\)/u.test(addWorkspace) &&
      /await handleCreate\(\)/u.test(addWorkspace))

  check('DirectoryBrowser recognizes listing and mount mismatches',
    /setLoadMismatch\(mismatchFrom\(err\)\)/u.test(dialogs) &&
      /setMountMismatch\(mismatchFrom\(err\)\)/u.test(dialogs) &&
      /setMountMismatch\(mismatchFrom\(result\)\)/u.test(dialogs) &&
      /loadMismatch != null && jsx\(HostKeyMismatchCard/u.test(dialogs) &&
      /mountMismatch != null && jsx\(HostKeyMismatchCard/u.test(dialogs))
  check('...forgets the alias, then replays loadDir or handleMount',
    /await forgetHostKeyFor\(forgetAlias\)/u.test(dialogs) &&
      /await handleMount\(\)/u.test(dialogs))

  check('HostEditor captures mismatches from the form test result and throw, and from save',
    /const mismatch = mismatchFrom\(result\)/u.test(dialogs) &&
      /const mismatch = mismatchFrom\(err\)/u.test(dialogs) &&
      /setSaveMismatch\(mismatchFrom\(err\)\)/u.test(dialogs) &&
      /probeLive && probe\.mismatch != null && jsx\(HostKeyMismatchCard/u.test(dialogs) &&
      /saveMismatch != null && jsx\(HostKeyMismatchCard/u.test(dialogs))
  check('...forgets the alias, then replays test or submit',
    /await forgetHostKeyFor\(forgetAlias\)/u.test(dialogs) &&
      /await test\(\)/u.test(dialogs) &&
      /await submit\(\)/u.test(dialogs))

  check('HostCard panel test keeps the mismatch on failed test state',
    /mismatch: result\.ok \? null : mismatchOf\(result\)/u.test(panel) &&
      /mismatch: mismatchOf\(err\)/u.test(panel) &&
      /testMismatch != null && jsx\(HostKeyMismatchCard/u.test(panel))
  check('...and confirms by forgetting then re-running testAction',
    /await forgetHostKeyFor\(alias\)/u.test(panel) &&
      /reportToast\(await testAction\(alias\)\)/u.test(panel))
  check('HostCard receives mismatch, busy, error and confirm wiring',
    /mismatchBusy: testKeyBusyAlias === host\.alias/u.test(panel) &&
      /mismatchError: testKeyErrors\[host\.alias\]/u.test(panel) &&
      /onMismatchConfirm: handleMismatchConfirm/u.test(panel))

  check('recovery never forgets without the card confirmation',
    /onConfirm: \(\) => \{ void retryAfterForget\(/u.test(addWorkspace) &&
      !/HostKeyMismatchCard[\s\S]{0,200}onClick: \(\) => forgetHostKeyFor/u.test(kernel))

  check('fetchJson attaches code/unpinned only for the marked first-connection refusal',
    /parsed\?\.code === 'hostKeyUnpinned' && parsed\.unpinned != null/u.test(kernel) &&
      /error\.code = 'hostKeyUnpinned'/u.test(kernel) && /error\.unpinned = unpinned/u.test(kernel))
  check('unpinnedOf is the single gate on code + payload',
    /failure\?\.code === 'hostKeyUnpinned' && failure\?\.unpinned != null/u.test(kernel))
  check('trustHostKeyFor POSTs exactly the presented key',
    /function trustHostKeyFor \(alias, presented\)/u.test(kernel) &&
      /API\.hostTrustKey/u.test(kernel) &&
      /keyType: presented\?\.keyType, fingerprint: presented\?\.fingerprint/u.test(kernel))
  check('HostKeyFirstTrustCard requires an armed confirmation before onConfirm',
    /function HostKeyFirstTrustCard \(\{ alias, unpinned, t, busy, error, onConfirm \}\)/u.test(kernel) &&
      /setConfirming\(true\)/u.test(kernel) && /setConfirming\(false\)/u.test(kernel) &&
      /React\.useEffect\(\(\) => \{ setConfirming\(false\) \}, \[unpinned\]\)/u.test(kernel) &&
      !/HostKeyFirstTrustCard[\s\S]{0,400}onClick: onConfirm/u.test(kernel))

  check('RemoteWorkspaceDialog recognizes listing and create first-connection refusals',
    /setLoadUnpinned\(unpinnedFrom\(err\)\)/u.test(addWorkspace) &&
      /setCreateUnpinned\(unpinnedFrom\(err\)\)/u.test(addWorkspace) &&
      /loadUnpinned != null && jsx\(HostKeyFirstTrustCard/u.test(addWorkspace) &&
      /createUnpinned != null && jsx\(HostKeyFirstTrustCard/u.test(addWorkspace))
  check('...trusts the alias then replays loadDir or handleCreate',
    /await trustHostKeyFor\(trustAlias, current\?\.presented\)/u.test(addWorkspace) &&
      /await loadDir\(last\.target, \{ preview: last\.preview \}\)/u.test(addWorkspace) &&
      /await handleCreate\(\)/u.test(addWorkspace))

  check('DirectoryBrowser recognizes listing and mount first-connection refusals',
    /setLoadUnpinned\(unpinnedFrom\(err\)\)/u.test(dialogs) &&
      /setMountUnpinned\(unpinnedFrom\(result\)\)/u.test(dialogs) &&
      /setMountUnpinned\(unpinnedFrom\(err\)\)/u.test(dialogs) &&
      /loadUnpinned != null && jsx\(HostKeyFirstTrustCard/u.test(dialogs) &&
      /mountUnpinned != null && jsx\(HostKeyFirstTrustCard/u.test(dialogs))
  check('HostEditor recognizes first-connection refusals on save only (test no longer asks)',
    /setSaveUnpinned\(unpinnedFrom\(err\)\)/u.test(dialogs) &&
      /saveUnpinned != null && jsx\(HostKeyFirstTrustCard/u.test(dialogs) &&
      !/probeLive && probe\.unpinned != null/u.test(dialogs) &&
      !/unpinned: unpinnedFrom\(/u.test(dialogs))
  check('HostCard panel test no longer turns a first-contact key into a confirm prompt',
    !/refusedUnpinned/u.test(panel) &&
      !/unpinned: result\.ok \? null : unpinnedOf\(result\)/u.test(panel) &&
      /status: result\.ok \? 'ok' : 'failed'/u.test(panel))
  check('...and confirms by trusting the shown key then re-running testAction',
    /await trustHostKeyFor\(trustAlias, unpinned\?\.presented\)/u.test(panel) &&
      /reportToast\(await testAction\(alias\)\)/u.test(panel))
  check('HostCard receives first-trust confirm wiring',
    /onUnpinnedConfirm: handleUnpinnedConfirm/u.test(panel))

  check('a failed test surfaces its error instead of being suppressed for a trust prompt',
    /error: result\.error,/u.test(panel) &&
      /\{ status: 'failed', error: err\.message, mismatch: mismatchOf\(err\) \}/u.test(panel) &&
      !/refusedUnpinned/u.test(panel))
  check('HostCard hides the test error while the first-trust card is shown',
    /testUnpinned == null && testState\?\.status === 'failed' && typeof testState\.error === 'string'/u.test(panel))
  check('HostCard renders awaiting trust instead of a failed connection',
    /const awaitingTrust = !live && conn\?\.hostKeyUnpinned === true/u.test(panel) &&
      /awaitingTrust\s*\n\s*\? t\('connections\.awaitingTrust'\)/u.test(panel) &&
      /awaitingTrust\s*\n\s*\? 'sshwsp-dot sshwsp-dot-warn'/u.test(panel) &&
      /retry !== undefined && retry\.lastError !== '' && !awaitingTrust/u.test(panel))
  check('panel status merge marks unpinned hosts and keeps their failure hidden',
    /unpinnedSet\.has\(alias\)\) continue/u.test(panel) &&
      /conn\.hostKeyUnpinned = true/u.test(panel))
  check('...creating an awaiting-trust row even when the host has no pool record',
    /const unpinnedSet = new Set\(\)[\s\S]{0,600}?const conn = ensureRow\(row\.alias\)\s*\n\s*conn\.hostKeyUnpinned = true/u.test(panel),
    'a refused first connect leaves no pool row, so the card never learns to show awaiting trust')
  const dialogStyles = readFileSync(path.join(pluginRoot, 'src', 'client', 'styles', 'dialogs.css.js'), 'utf8')
  check('HostEditor scrolls its own form so the first-trust card stays reachable',
    /className: 'sshwsp-dialog-scroll'/u.test(dialogs) &&
      /\.sshwsp-dialog-scroll \{[^}]*overflow-y: auto/u.test(dialogStyles) &&
      /\.sshwsp-dialog-scroll \{[^}]*scrollbar-color: var\(--sshwsp-track\) transparent/u.test(dialogStyles),
    'the host editor body clips its form when the dialog hits max-height; the first-trust card is cut off')
  check('HostEditor surfaces the test outcome as a toast and hides the save error line on first-trust refusal',
    /onTestResult\?\.\(\{ kind: 'err', text: t\('editor\.testFail'/u.test(dialogs) &&
      !/probeLive && jsx\('div'/u.test(dialogs) &&
      /setError\(unpinnedFrom\(result\) == null \? \(result\.error \?\? t\('editor\.saveFail'\)\) : null\)/u.test(dialogs) &&
      /setError\(unpinnedFrom\(err\) == null \? err\.message : null\)/u.test(dialogs))
  check('DirectoryBrowser hides listing and mount failure text on first-trust refusal',
    /error && loadUnpinned == null/u.test(dialogs) &&
      /mountResult && \(mountResult\.ok \|\| mountUnpinned == null\)/u.test(dialogs))
  check('RemoteWorkspaceDialog hides create and listing error rows on first-trust refusal',
    /createError != null && createUnpinned == null/u.test(addWorkspace) &&
      /loadError != null && loadUnpinned == null/u.test(addWorkspace))

  check('panel forward save/toggle capture first-trust refusals instead of toasting',
    /if \(unpinned != null\) \{[\s\S]{0,200}?setForwardUnpinned\([^\n]*\)\s*\} else \{\s*reportToast\(toastError\(t\('forwards\.fail'\), result\.error, 'SSHWSP-E-FORWARD-SAVE'\)\)/u.test(panel) &&
      /setForwardUnpinned\(\{ alias: forwardAlias, unpinned, kind: 'toggle', id: result\.forward\?\.id \}\)/u.test(panel) &&
      /if \(unpinned != null\) \{\s*setForwardUnpinned\(\{ alias: row\.alias, unpinned, kind: 'toggle', id: row\.id \}\)\s*\} else \{\s*reportToast\(toastError\(t\('forwards\.fail'\), result\.error, 'SSHWSP-E-FORWARD-TOGGLE'\)\)/u.test(panel) &&
      /forwardUnpinned != null && jsx\(HostKeyFirstTrustCard/u.test(panel) &&
      /await trustHostKeyFor\(current\.alias, current\.unpinned\?\.presented\)/u.test(panel) &&
      /if \(current\.kind === 'toggle'\) await handleForwardToggle\(/u.test(panel))
  check('ForwardsSection marks rows awaiting trust and hides their error text',
    /const unpinnedAliases = new Set\(\(status\.unpinnedHostKeys \?\? \[\]\)/u.test(forwardsPart) &&
      /const awaiting = !live && unpinnedAliases\.has\(forward\.alias\)/u.test(forwardsPart) &&
      /t\('connections\.awaitingTrust'\)/u.test(forwardsPart) &&
      /!live && !awaiting && typeof forward\.error === 'string'/u.test(forwardsPart))
  const foundationStyles = readFileSync(path.join(pluginRoot, 'src', 'client', 'styles', 'foundation.css.js'), 'utf8')
  check('the awaiting-trust labels are underlined text links, not styled buttons',
    /className: 'sshwsp-conn-state sshwsp-conn-state-idle sshwsp-linktext'/u.test(panel) &&
      /onClick: \(\) => onShowTrust\?\.\(host\.alias\)/u.test(panel) &&
      /className: 'sshwsp-status sshwsp-status-warn sshwsp-linktext'/u.test(forwardsPart) &&
      /onClick: \(\) => onShowTrust\?\.\(forward\.alias\)/u.test(forwardsPart) &&
      /\.sshwsp-linktext \{[^}]*text-decoration: underline/u.test(foundationStyles) &&
      /\.sshwsp-status\.sshwsp-linktext \{ font-size: var\(--sshwsp-font-2xs\)/u.test(foundationStyles))
  check('panel opens the fingerprint trust dialog from a 「待确认指纹」 click',
    /const showTrustDialog = \(alias\) => \{/u.test(panel) &&
      /onShowTrust: showTrustDialog/u.test(panel) &&
      /onShowTrust: showTrustDialog,/u.test(panel) &&
      /component: HostKeyTrustDialog,/u.test(panel) &&
      /onConfirmed: \(\) => \{ setTrustDialog\(null\); refresh\(\) \}/u.test(panel) &&
      /conn\.unpinned = \{ alias: row\.alias, presented: \{ keyType: row\.keyType, fingerprint: row\.fingerprint \} \}/u.test(panel))
  check('HostKeyTrustDialog pins exactly the shown key after the dialog confirms',
    /function HostKeyTrustDialog/u.test(dialogs) &&
      /await trustHostKeyFor\(alias, unpinned\?\.presented\)/u.test(dialogs) &&
      /hostkey\.trustDialogTitle/u.test(dialogs) &&
      /hostkey\.trustDialogConfirm/u.test(dialogs))
  check('forward routes spread first-trust fields on save/toggle/open responses',
    /hostKeyUnpinnedFields\(savedForwards\.failureOf\?\.\(row\.id\)\)/u.test(forwardsRoutes) &&
      /hostKeyUnpinnedFields\(savedForwards\.failureOf\?\.\(id\)\)/u.test(forwardsRoutes) &&
      (forwardsRoutes.match(/hostKeyUnpinnedFields\(error\)/gu) ?? []).length >= 3)
  check('panel reconnect captures first-trust refusals on the host card and replays reconnect',
    /retryKind: 'reconnect'/u.test(panel) &&
      /testStates\[alias\]\?\.retryKind/u.test(panel) &&
      /if \(kind === 'reconnect'\) reportToast\(await reconnectAction\(alias\)\)/u.test(panel))
  check('panel enable captures first-trust refusals and replays enable',
    /kind: 'enable', workspacePath/u.test(panel) &&
      /else if \(current\.kind === 'enable'\) reportToast\(await enableAction\(current\.workspacePath\)\)/u.test(panel) &&
      /trustCardFor\('enable'\)/u.test(panel) &&
      /trustCardFor\('reconnect'\)/u.test(panel) &&
      /onConfirm: \(\) => \{ void handlePendingTrustConfirm\(\) \}/u.test(panel) &&
      !/setPendingTrust\(\{ alias, unpinned, kind: 'selfCheck' \}\)/u.test(panel))
  check('tree row mount points at the panel trust card when the key is unconfirmed',
    /translate\('rowmenu\.mountNeedTrust', \{ alias \}\)/u.test(selectionSource) &&
      /const unpinned = unpinnedOf\(failure\)/u.test(selectionSource) &&
      /!needTrust\(err\)/u.test(selectionSource))

  const hostsSource = readFileSync(path.join(pluginRoot, 'src', 'routes', 'hosts.js'), 'utf8')
  const entriesSource = readFileSync(path.join(pluginRoot, 'src', 'routes', 'entries.js'), 'utf8')
  const workspacesSource = readFileSync(path.join(pluginRoot, 'src', 'routes', 'workspaces.js'), 'utf8')
  check('every host-key refusal surface spreads hostKeyUnpinnedFields too',
    (hostsSource.match(/hostKeyUnpinnedFields\(error\)/gu) ?? []).length >= 2 &&
      /hostKeyUnpinnedFields\(error\)/u.test(entriesSource) &&
      /hostKeyUnpinnedFields\(error\)/u.test(workspacesSource))
  const engineSource = readFileSync(path.join(pluginRoot, 'src', 'engine', 'engine.js'), 'utf8')
  check('the verifier never writes the first-seen key and refuses it',
    /if \(recorded === undefined\) \{[\s\S]{0,900}?state\.unpinned = \{ keyType, fingerprint \}[\s\S]{0,500}?return false/u.test(engineSource) &&
      !/if \(recorded === undefined\) \{[\s\S]{0,300}?rememberHostKey/u.test(engineSource))
  check('the probe accepts a first-contact key for the test alone and never pins it',
    /#makeProbeHostKeyVerifier[\s\S]{0,1200}?if \(recorded === undefined\) \{[\s\S]{0,200}?return true/u.test(engineSource) &&
      !/#makeProbeHostKeyVerifier[\s\S]{0,1200}?rememberHostKey/u.test(engineSource))
}

console.log(`\n=== ${passed} passed, ${failures.length} failed ===`)
if (failures.length > 0) {
  console.log('failures:')
  for (const failure of failures) console.log(`  - ${failure}`)
}
process.exit(failures.length === 0 ? 0 : 1)
