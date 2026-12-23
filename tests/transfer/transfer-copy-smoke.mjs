/**
 * One verification result, one category — on every surface that words it.
 *
 * A transfer's verification fields are read in three places that cannot share
 * code today: the Node helper `classifyTransferVerification`, the browser
 * bundle's `transferVerificationNote` (plain bundle, no ESM), and the agent
 * tool's `render`. They may word the outcome differently on purpose (the tool
 * card is English, the queue is localized), but they must agree on what the
 * fields MEAN. This suite feeds one sample table to all three and pins the
 * category each reports, so a branch added to one side only turns this red.
 *
 * No live host is needed: the browser bundle is materialized from its shipped
 * factory with the shared React stand-ins; without `apply`, its `translate`
 * is the identity function, so `transferVerificationNote` returns the
 * translation KEY, which is the stable category token. Real copy lives in the
 * locale chunk and is checked separately.
 *
 * Run: node tests/transfer/transfer-copy-smoke.mjs
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'

import { staticModuleRegistrations } from '../support/host-doubles.mjs'

// The peer bridge `tests/run.mjs` supplies for every peer-consuming suite.
const coreRoot = process.env.DSH_CORE_ROOT
if (coreRoot) process.env.DSH_PEER_ROOT = [coreRoot, process.env.DSH_PEER_ROOT].filter(Boolean).join(path.delimiter)

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '../..')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== transfer copy contract ===')

const { classifyTransferVerification, transferVerificationFields } = await import(
  pathToFileURL(path.join(pluginRoot, 'src', 'core', 'transfer-verification.js')).href
)

/**
 * Materialize one client registration from its shipped source.
 *
 * @param {string} file - path relative to the plugin root.
 * @param {Function} require - the factory's require.
 * @returns {object} the module exports.
 */
function materialize (file, require) {
  const collected = []
  const context = {
    window: { __ModuleLoader__: { load: (registration) => collected.push(registration) } },
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    queueMicrotask,
  }
  vm.createContext(context)
  vm.runInContext(readFileSync(path.join(pluginRoot, file), 'utf8'), context, { filename: file })
  if (collected.length !== 1) throw new Error(`${file} registered ${collected.length} module(s), expected 1`)
  return collected[0].factory(require)
}

// ---- the real browser bundle ----
const reactModules = new Map(staticModuleRegistrations().map(({ id, factory }) => [id, factory]))
const bundle = materialize('lib/client/client.js', (specifier) => {
  const factory = reactModules.get(specifier)
  if (factory === undefined) throw new Error(`unexpected bundle require(${specifier})`)
  return factory()
})
check('the shipped bundle exports transferVerificationNote for this contract',
  typeof bundle.transferVerificationNote === 'function', typeof bundle.transferVerificationNote)

// ---- the real locale chunk ----
const locale = materialize('lib/client/client.locale.js', (specifier) => {
  throw new Error(`unexpected locale require(${specifier})`)
})
const zhT = locale.makeTranslate(locale.zh)
const enT = locale.makeTranslate(locale.en)

// ---- the real agent tool ----
const { workspaceTools } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'surface', 'tools.js')).href)
const { SshWorkspaceEngine } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'engine', 'engine.js')).href)
const { RemoteFileSystem } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'fs', 'remote-fs.js')).href)
const engine = new SshWorkspaceEngine({})
const router = new RemoteFileSystem({ engine })
const forwards = { list: () => [], open: async () => ({}), close: () => false }
const shells = { list: () => [], run: async () => ({}), close: () => 0 }
const tools = workspaceTools({ get: () => undefined }, engine, router, forwards, shells)
const transferTool = tools.find(tool => tool.name === 'ssh_workspace_transfer')
check('the real transfer tool declares an output render', typeof transferTool?.output?.render === 'function')

/** Read the category out of the browser's returned translation key. */
function browserKind (note) {
  if (note === null || note === undefined) return 'none'
  if (note === 'queue.verified') return 'verified'
  if (note === 'queue.unverified') return 'unverified'
  if (note === 'queue.unverifiedNoReason') return 'unverified-no-reason'
  if (note === 'queue.skipped') return 'skipped'
  return `unexpected:${String(note)}`
}

/** Read the category out of the tool card's rendered text. */
function renderKind (rendered) {
  if (rendered.includes(' — skipped: ')) return 'skipped'
  if (rendered.includes(' (sha256 verified)')) return 'verified'
  const marker = ' (unverified: '
  const at = rendered.indexOf(marker)
  if (at < 0) return 'none'
  const reason = rendered.slice(at + marker.length, rendered.endsWith(')') ? -1 : undefined)
  return reason === 'no reason reported' ? 'unverified-no-reason' : 'unverified'
}

const samples = [
  ['verified', { verified: true }, 'verified'],
  ['false+reason', { verified: false, verification: 'checksum mismatch: source aa, destination bb' }, 'unverified'],
  ['false without reason', { verified: false }, 'unverified-no-reason'],
  ['skipped+note', { skipped: true, note: 'the destination already exists: /srv/a.txt' }, 'skipped'],
  ['skipped without note', { skipped: true }, 'skipped'],
  ['skipped with an empty note', { skipped: true, note: '' }, 'skipped'],
  ['all undefined', { verified: undefined, verification: undefined, skipped: undefined, note: undefined }, 'none'],
  ['packed mode name shape', { verified: false, verification: 'archive' }, 'unverified'],
  ['skip wins over a stale verified', { skipped: true, note: 'kept the destination', verified: true }, 'skipped'],
]

console.log('\n[1] one sample table, three surfaces, one category')
for (const [label, value, expected] of samples) {
  const coreKind = classifyTransferVerification(value).kind
  const browser = browserKind(bundle.transferVerificationNote(value))
  const rendered = transferTool.output.render({}, { ok: true, bytes: 1, ...value })[0]?.text ?? ''
  const toolKind = renderKind(rendered)
  check(`${label}: core classifies as ${expected}`, coreKind === expected, coreKind)
  check(`${label}: browser classifies as ${expected}`, browser === expected, browser)
  check(`${label}: tool card classifies as ${expected}`, toolKind === expected, `${toolKind} from ${JSON.stringify(rendered)}`)
  check(`${label}: all three agree`, coreKind === browser && browser === toolKind,
    `core=${coreKind} browser=${browser} tool=${toolKind}`)
}

console.log('\n[2] the tool card words its existing categories unchanged')
const renderOf = (value) => transferTool.output.render({}, { ok: true, bytes: 1, ...value })[0]?.text ?? ''
check('verified wording is unchanged', renderOf({ verified: true }) === 'transferred 1 bytes (sha256 verified)',
  renderOf({ verified: true }))
check('unverified with reason wording is unchanged',
  renderOf({ verified: false, verification: 'checksum mismatch: source aa, destination bb' }) ===
    'transferred 1 bytes (unverified: checksum mismatch: source aa, destination bb)',
  renderOf({ verified: false, verification: 'checksum mismatch: source aa, destination bb' }))
check('unverified without reason keeps the old fallback',
  renderOf({ verified: false }) === 'transferred 1 bytes (unverified: no reason reported)',
  renderOf({ verified: false }))
check('skipped with note wording is unchanged',
  renderOf({ skipped: true, note: 'already there' }) === 'transferred 1 bytes — skipped: already there',
  renderOf({ skipped: true, note: 'already there' }))
check('skipped without note keeps the destination-exists fallback',
  renderOf({ skipped: true }) === 'transferred 1 bytes — skipped: the destination already exists',
  renderOf({ skipped: true }))
check('no verification prints no suffix', renderOf({}) === 'transferred 1 bytes', renderOf({}))

console.log('\n[3] a reported reason reaches the browser note unchanged')
// The identity translate in [1] cannot expose placeholders; drive the real
// locale formatter with the params the browser passes for each key.
check('verified key exists in both locales',
  typeof locale.zh['queue.verified'] === 'string' && typeof locale.en['queue.verified'] === 'string')
check('unverified reason key interpolates in zh',
  zhT('queue.unverified', { reason: 'checksum mismatch: a / b' }) === '未校验：checksum mismatch: a / b',
  zhT('queue.unverified', { reason: 'checksum mismatch: a / b' }))
check('unverified reason key interpolates in en',
  enT('queue.unverified', { reason: 'checksum mismatch: a / b' }) === 'Unverified: checksum mismatch: a / b',
  enT('queue.unverified', { reason: 'checksum mismatch: a / b' }))

console.log('\n[4] no-reason and skipped copy are honest and bilingual')
check('zh no-reason copy drops the SHA-256 tool attribution',
  zhT('queue.unverifiedNoReason') === '未校验（未报告原因）', zhT('queue.unverifiedNoReason'))
check('en no-reason copy drops the SHA-256 tool attribution',
  enT('queue.unverifiedNoReason') === 'Unverified (no reason reported)', enT('queue.unverifiedNoReason'))
check('neither no-reason copy mentions a tool or the host',
  !/SHA-256|工具|host|tool/iu.test(zhT('queue.unverifiedNoReason')) &&
    !/SHA-256|工具|host|tool/iu.test(enT('queue.unverifiedNoReason')))
check('the skipped key exists in both locales',
  typeof locale.zh['queue.skipped'] === 'string' && typeof locale.en['queue.skipped'] === 'string')
check('zh skipped note interpolates', zhT('queue.skipped', { note: 'the destination already exists: /a' }) ===
  '已跳过：the destination already exists: /a', zhT('queue.skipped', { note: 'the destination already exists: /a' }))
check('en skipped note interpolates', enT('queue.skipped', { note: 'the destination already exists: /a' }) ===
  'Skipped: the destination already exists: /a', enT('queue.skipped', { note: 'the destination already exists: /a' }))
check('zh skipped fallback says the destination already exists',
  zhT('queue.skipped', { note: zhT('queue.skippedExists') }) === '已跳过：目标已存在',
  zhT('queue.skipped', { note: zhT('queue.skippedExists') }))
check('en skipped fallback says the destination already exists',
  enT('queue.skipped', { note: enT('queue.skippedExists') }) === 'Skipped: the destination already exists',
  enT('queue.skipped', { note: enT('queue.skippedExists') }))

console.log('\n[5] a packed report publishes a reason, never the bare mode name')
const packedMismatch = transferVerificationFields({
  verified: { mode: 'archive', matches: false, detail: 'the whole tar archive is compared, not each file' },
})
check('matches:false publishes verified:false', packedMismatch.verified === false, JSON.stringify(packedMismatch))
check('the reason is a sentence, not the mode token',
  typeof packedMismatch.verification === 'string' && packedMismatch.verification !== 'archive' &&
    /checksum mismatch/u.test(packedMismatch.verification), packedMismatch.verification)
check('the render of a real packed mismatch never prints (unverified: archive)',
  !renderOf(packedMismatch).includes('(unverified: archive)') && renderOf(packedMismatch).includes('(unverified: '),
  renderOf(packedMismatch))
const packedMatch = transferVerificationFields({ verified: { mode: 'archive', matches: true } })
check('matches:true publishes verified:true without leaking the mode name',
  packedMatch.verified === true && packedMatch.verification === undefined, JSON.stringify(packedMatch))
check('flat verified passes through', JSON.stringify(transferVerificationFields({ verified: true })) === '{"verified":true}')
check('flat unverified passes its reason through',
  JSON.stringify(transferVerificationFields({ verified: false, verification: 'no hash tool' })) ===
    '{"verified":false,"verification":"no hash tool"}')
check('flat unverified without a reason omits verification',
  JSON.stringify(transferVerificationFields({ verified: false })) === '{"verified":false}')
check('an unverified result with no verification report publishes nothing',
  JSON.stringify(transferVerificationFields({})) === '{}')

const routeSource = readFileSync(path.join(pluginRoot, 'src', 'routes', 'transfers.js'), 'utf8')
check('the recursive download JSON branch passes verification through the same normalizer',
  routeSource.includes('...transferVerificationFields(result),'))

if (failures > 0) {
  console.log('\nfailures:')
  console.log(`  ${failures} assertion(s) failed`)
}
console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures > 0 ? 1 : 0)
