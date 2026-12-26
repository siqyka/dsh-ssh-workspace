/**
 * The Host shape table, driven in every state it can report.
 *
 * `lib/core/host-shapes.js` exists because a seam could report `installed`
 * while the method it wrapped had changed shape — the method still exists, its
 * name is the same, and the argument this plugin passes is no longer the one the
 * Host reads. Nothing throws, nothing is logged, and the feature is gone.
 *
 * A table alone would be a comment with more typing. This suite therefore
 * refuses to trust it:
 *
 *  - every key is probed against a subject that HAS the shape → `ok`;
 *  - every key is probed against one that has a DIFFERENT shape → `mismatch`;
 *  - every key is probed against a service that is not mounted → `unprobeable`;
 *  - `installSeam()` is driven in all of its fates, including "shape differs →
 *    failed and the service was never touched";
 *  - the table is compared with the installer's own call sites, so a seam that
 *    declares no shape (or a key that belongs to no seam) is red;
 *  - the generated peer stub is imported and probed through the SAME table, so
 *    the stand-in cannot describe an arity the plugin would refuse.
 *
 * Run: node tests/core/host-shapes-smoke.mjs
 */

import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { installPeerStubs, stubMethods } from '../peer-stubs.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '../..')
const requireFrom = createRequire(import.meta.url)

const {
  HOST_GENERATIONS, HOST_SHAPES, SHAPE_KEYS, SHAPE_STATE, declaredParameters, detectHostGeneration, parameterCount,
  probeShape, probeShapes, shapesOf,
} = await import(pathToFileURL(path.join(pluginRoot, 'src/core/host-shapes.js')).href)
const { installSeam } = await import(pathToFileURL(path.join(pluginRoot, 'src/core/seams.js')).href)

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== host shapes smoke ===')

// ---------------------------------------------------------------------------
// [1] the table itself
// ---------------------------------------------------------------------------
console.log('\n[1] the table is complete and every entry is well formed')

// The CLAIM SET is pinned, not derived: `SHAPE_KEYS` is what the table happens
// to contain, and a suite that only iterates it proves nothing when a claim is
// deleted — the loop simply runs one fewer time and stays green. Editing this
// list is the acknowledgement that a seam's contract changed.
const EXPECTED_SHAPE_KEYS = [
  'fs.writeText.sandboxPolicy',
  'fs.editText.sandboxPolicy',
  'fs.writeBytes.sandboxPolicy',
  'fs.patchText.sandboxPolicy',
  'fs.deleteFile.sandboxPolicy',
  'fs.moveFile.sandboxPolicy',
  'fs.resolve.cwd',
  'fs.lstat.cwd',
  'sandbox.confine.policy',
  'workspaceFiles.list.location',
  'workspaceFiles.stat.location',
  'workspaceFiles.read.range',
  'workspaceFiles.readBytes.options',
  'workspaceFiles.changes.location',
  'workspaceFiles.search.location',
  'shell.execute.spec',
  'subprocess.spawn.spec',
  'subprocess.spawnTerminal.spec',
  'ptcRuntime.resolve.request',
  'terminalController.shells.agent',
  'sessionProjections.registrations',
  'sessionProjections.viewCells',
]
check('the table declares exactly the pinned claim set',
  SHAPE_KEYS.length === EXPECTED_SHAPE_KEYS.length &&
    EXPECTED_SHAPE_KEYS.every(key => SHAPE_KEYS.includes(key)),
  `declared=${JSON.stringify(SHAPE_KEYS)}`)

check('the table declares at least one shape', SHAPE_KEYS.length > 0, String(SHAPE_KEYS.length))
const malformed = []
for (const key of SHAPE_KEYS) {
  const shape = HOST_SHAPES[key]
  if (typeof shape.service !== 'string' || shape.service === '') malformed.push(`${key}: service`)
  if (typeof shape.probe !== 'function') malformed.push(`${key}: probe`)
  if (typeof shape.expect !== 'function') malformed.push(`${key}: expect`)
  if (typeof shape.detail !== 'string' || shape.detail === '') malformed.push(`${key}: detail`)
  if (typeof shape.seam !== 'string' || shape.seam === '') malformed.push(`${key}: seam`)
  if (shape.stub !== undefined) {
    if (typeof shape.stub.package !== 'string' || typeof shape.stub.export !== 'string' ||
        typeof shape.stub.method !== 'string' || !Number.isInteger(shape.stub.arity)) malformed.push(`${key}: stub`)
  }
}
check('every entry carries service / probe / expect / detail / seam', malformed.length === 0, malformed.join(', '))

// The table is only useful for seams that actually install. Reading the call
// sites (rather than keeping a second list here) is what makes a NEW seam
// without shapes a red build instead of a convention.
const indexSource = requireFrom('node:fs').readFileSync(path.join(pluginRoot, 'src/index.js'), 'utf8')
const installedSeams = new Set([...indexSource.matchAll(/installSeam\(\s*'([^']+)'/gu)].map(match => match[1]))
check('the installer names the seams it installs', installedSeams.size >= 5, [...installedSeams].join(', '))
const shapeless = [...installedSeams].filter(id => shapesOf(id).length === 0)
check('every installed seam declares at least one shape', shapeless.length === 0, shapeless.join(', '))
const stubbable = SHAPE_KEYS.filter(key => HOST_SHAPES[key].stub !== undefined)
check('...and at least one shape is exercisable through the generated stub', stubbable.length > 0, String(stubbable.length))

// ---------------------------------------------------------------------------
// [2] the arity reader: defaults and rest parameters are where .length lies
// ---------------------------------------------------------------------------
console.log('\n[2] parameterCount reads what the source declares')

check('a plain function counts its parameters', parameterCount(function (a, b, c, d, e) {}) === 5,
  String(parameterCount(function (a, b, c, d, e) {})))
check('a defaulted 5th parameter still counts as declared',
  parameterCount(function (a, b, c, d, e = {}) {}) === 5,
  String(parameterCount(function (a, b, c, d, e = {}) {})))
check('...whereas Function.length would report 4',
  (function (a, b, c, d, e = {}) {}).length === 4, String((function (a, b, c, d, e = {}) {}).length))
check('a rest parameter is honestly unknowable', parameterCount(function (...args) {}) === null,
  String(parameterCount(function (...args) {})))
check('a native function is unknowable', parameterCount(Math.max) === null, String(parameterCount(Math.max)))
check('a one-parameter arrow counts one', parameterCount(value => value) === 1, String(parameterCount(value => value)))
check('a method shorthand is read the same way',
  parameterCount({ resolve (path, options) {} }.resolve) === 2,
  String(parameterCount({ resolve (path, options) {} }.resolve)))
check('commas inside a default value do not split the list',
  parameterCount(function (a, b = { x: 1, y: 2 }, c) {}) === 3,
  String(parameterCount(function (a, b = { x: 1, y: 2 }, c) {})))
check('...nor commas inside a string', parameterCount(function (a, b = 'x,y', c) {}) === 3,
  String(parameterCount(function (a, b = 'x,y', c) {})))
check('a non-function has no arity', parameterCount(undefined) === null, String(parameterCount(undefined)))

// ---------------------------------------------------------------------------
// [2b] a Cordis-proxied method: no source text, but .length is a lower bound
// ---------------------------------------------------------------------------
console.log('\n[2b] declaredParameters survives the Host\'s traceable proxy')

/** Every service method on a live Host arrives through this shape. */
function proxied (fn) {
  return new Proxy(fn, { apply: (target, thisArg, args) => Reflect.apply(target, thisArg, args) })
}
const fiveParam = proxied(function writeText (target, content, expected, signal, sandboxPolicy) {})
check('a proxy hides the source text', Function.prototype.toString.call(fiveParam).includes('[native code]'),
  Function.prototype.toString.call(fiveParam))
const proxiedCount = declaredParameters(fiveParam)
check('...but the declared count is still read as a lower bound',
  proxiedCount?.count === 5 && proxiedCount?.exact === false, JSON.stringify(proxiedCount))
check('...and a readable source is exact',
  JSON.stringify(declaredParameters(function (a, b, c, d, e) {})) === JSON.stringify({ count: 5, exact: true }),
  JSON.stringify(declaredParameters(function (a, b, c, d, e) {})))
check('a defaulted parameter stays unknowable through the proxy',
  declaredParameters(proxied(function (a, b, c, d, e = {}) {}))?.count === 4 &&
    declaredParameters(proxied(function (a, b, c, d, e = {}) {}))?.exact === false,
  JSON.stringify(declaredParameters(proxied(function (a, b, c, d, e = {}) {}))))

{
  // The whole regression: every seam said `shape unprobeable` because every
  // Host method is proxied, so nothing installed and a new session in a remote
  // workspace failed inside the Host's own `mkdir`. A proxied 5-parameter
  // writeText must read as ok, not unprobeable.
  const subject = { writeText: proxied(function (target, content, expected, signal, sandboxPolicy) {}) }
  const verdict = probeShape('fs.writeText.sandboxPolicy', subject)
  check('a proxied method satisfies the shape it declares', verdict.state === SHAPE_STATE.ok,
    `${verdict.state}: ${verdict.detail}`)
}
{
  // A lower bound BELOW the requirement is not proof of a mismatch: the missing
  // parameters may be defaults, and the plugin must not disable the seam on it.
  const short = { writeText: proxied(function (target, content) {}) }
  const verdict = probeShape('fs.writeText.sandboxPolicy', short)
  check('a proxied shorter method is unprobeable, not a mismatch', verdict.state === SHAPE_STATE.unprobeable,
    `${verdict.state}: ${verdict.detail}`)
  check('...and its detail says why a lower bound proves nothing',
    verdict.detail.includes('lower bound') || verdict.detail.includes('proves nothing'), verdict.detail)
}
{
  // An unreadable shape with NO lower bound at all (rest-only) is the same
  // answer: unknown, never a confident mismatch.
  const restOnly = { writeText: proxied(function (...args) {}) }
  const verdict = probeShape('fs.writeText.sandboxPolicy', restOnly)
  check('a rest-only method is unprobeable', verdict.state === SHAPE_STATE.unprobeable,
    `${verdict.state}: ${verdict.detail}`)
}

// ---------------------------------------------------------------------------
// [3] a subject that HAS every shape → ok
// ---------------------------------------------------------------------------
console.log('\n[3] every shape key passes against a matching service')

/** Services that satisfy every key in the table, one method each. */
const conforming = {
  fs: {
    writeText (target, content, expected, signal, sandboxPolicy) {},
    editText (target, edit, expected, signal, sandboxPolicy) {},
    writeBytes (target, data, expected, signal, sandboxPolicy) {},
    patchText (target, hunks, expected, signal, sandboxPolicy) {},
    deleteFile (target, expected, signal, sandboxPolicy) {},
    moveFile (source, destination, options, signal, sandboxPolicy) {},
    resolve (path, options) {},
    lstat (path, options) {},
  },
  sandbox: { confine (argv, policy, signal) {} },
  workspaceFiles: {
    list (scope, location, signal) {},
    stat (scope, location, signal) {},
    read (scope, location, range, signal) {},
    readBytes (scope, location, options, signal) {},
    changes (scope, location, signal) {},
    search (scope, location, request, signal) {},
  },
  shell: { execute (spec) {} },
  subprocess: { spawn (spec) {}, spawnTerminal (spec) {} },
  ptcRuntime: { resolve (request) {} },
  terminalController: { shells (agent, signal) {} },
  sessionProjections: { registrations: new Map(), viewCells: new Map() },
}
const conformingResolver = (service) => conforming[service]

const unexpected = EXPECTED_SHAPE_KEYS
  .map(key => probeShape(key, conformingResolver))
  .filter(verdict => verdict.state !== SHAPE_STATE.ok)
check('every key is ok against a conforming service', unexpected.length === 0,
  unexpected.map(verdict => `${verdict.key}=${verdict.state}`).join(', '))
// Printed as well as asserted: the point of the table is that a reader can see
// WHAT each seam was checked against, and a green run is where that evidence is
// otherwise invisible.
console.log(`  verdicts: ${EXPECTED_SHAPE_KEYS.map(key => `${key}=${probeShape(key, conformingResolver).state}`).join(', ')}`)

// ---------------------------------------------------------------------------
// [4] a subject with a DIFFERENT shape → mismatch, never ok
// ---------------------------------------------------------------------------
console.log('\n[4] every shape key fails against a service with a different shape')

/** The same services, with the method each key names reduced to arity 0. */
function differentSubject (key) {
  const [service, method] = key.split('.')
  const subject = { ...conforming[service] }
  if (key === 'sessionProjections.registrations') subject.registrations = {}
  else if (key === 'sessionProjections.viewCells') subject.viewCells = {}
  else subject[method] = function () {}
  return subject
}
const misread = []
for (const key of EXPECTED_SHAPE_KEYS) {
  const verdict = probeShape(key, () => differentSubject(key))
  if (verdict.state !== SHAPE_STATE.mismatch) misread.push(`${key}=${verdict.state}`)
  // The message has to name the expectation, or the reader cannot tell what
  // changed in the Host.
  else if (typeof HOST_SHAPES[key]?.detail === 'string' && !verdict.detail.includes(HOST_SHAPES[key].detail)) {
    misread.push(`${key}=detail did not name the rule`)
  }
}
check('every key reports mismatch against a changed shape', misread.length === 0, misread.join(', '))

// ---------------------------------------------------------------------------
// [5] an unmounted service → unprobeable, and that is NOT success
// ---------------------------------------------------------------------------
console.log('\n[5] an unreadable service is unprobeable, not ok')

const unreadable = SHAPE_KEYS
  .map(key => probeShape(key, () => undefined))
  .filter(verdict => verdict.state !== SHAPE_STATE.unprobeable)
check('every key is unprobeable when its service is not mounted', unreadable.length === 0,
  unreadable.map(verdict => `${verdict.key}=${verdict.state}`).join(', '))
check('...and an unreadable shape does not slip through as ok',
  probeShapes(['fs.writeText.sandboxPolicy'], () => undefined).ok === false)

// ---------------------------------------------------------------------------
// [6] installSeam: the four fates
// ---------------------------------------------------------------------------
console.log('\n[6] installSeam records the fate and refuses only a proven mismatch')

/** A minimal engine that records what a seam reported. */
function fakeEngine () {
  const seams = []
  return { seams, noteSeam (id, state, detail) { seams.push({ id, state, detail: String(detail ?? '') }) } }
}
const quietLogger = { warn: () => {}, info: () => {}, debug: () => {} }

{
  const engine = fakeEngine()
  let installed = false
  const router = installSeam({
    engine,
    logger: quietLogger,
    id: 'PATCH-fs',
    absent: 'not mounted',
    install: () => { installed = true; return { router: true } },
    shapes: ['fs.writeText.sandboxPolicy'],
    resolve: conformingResolver,
  })
  check('a conforming shape installs', installed && router?.router === true, JSON.stringify(engine.seams))
  check('...and is recorded as installed with the shape it verified',
    engine.seams.length === 1 && engine.seams[0].state === 'installed' && engine.seams[0].detail.includes('shape ok'),
    JSON.stringify(engine.seams))
}

{
  const engine = fakeEngine()
  let installed = false
  const router = installSeam({
    engine,
    logger: quietLogger,
    id: 'PATCH-fs',
    absent: 'not mounted',
    install: () => { installed = true; return {} },
    shapes: ['fs.writeText.sandboxPolicy'],
    resolve: () => differentSubject('fs.writeText.sandboxPolicy'),
  })
  check('a changed shape refuses the install', router === undefined && installed === false)
  check('...records failed', engine.seams.length === 1 && engine.seams[0].state === 'failed', JSON.stringify(engine.seams))
  check('...and the detail names the mismatch',
    engine.seams[0].detail.includes('mismatch') && engine.seams[0].detail.includes(HOST_SHAPES['fs.writeText.sandboxPolicy'].detail),
    engine.seams[0].detail)
}

{
  const engine = fakeEngine()
  let installed = false
  const router = installSeam({
    engine,
    logger: quietLogger,
    id: 'PATCH-fs',
    absent: 'not mounted',
    install: () => { installed = true; return { router: true } },
    shapes: ['fs.writeText.sandboxPolicy'],
    resolve: () => undefined,
  })
  check('an unreadable shape still installs — "cannot tell" is not "broken"', installed && router?.router === true,
    JSON.stringify(engine.seams))
  check('...records installed with an "unverified" detail a reader can grep for',
    engine.seams[0]?.state === 'installed' && engine.seams[0].detail.includes('shape unverified') &&
      engine.seams[0].detail.includes('unprobeable'),
    JSON.stringify(engine.seams))
}

{
  const engine = fakeEngine()
  const router = installSeam({
    engine, logger: quietLogger, id: 'PATCH-shell', absent: 'ctx.shell is not mounted', install: () => undefined,
  })
  check('an unmounted service is absent, not failed',
    router === undefined && engine.seams[0]?.state === 'absent' && engine.seams[0].detail === 'ctx.shell is not mounted',
    JSON.stringify(engine.seams))
}

{
  const engine = fakeEngine()
  let cleaned = false
  const router = installSeam({
    engine,
    logger: quietLogger,
    id: 'PATCH-shell',
    absent: 'not mounted',
    install: () => { throw new Error('no execute() to wrap') },
    shapes: ['shell.execute.spec'],
    resolve: conformingResolver,
    onFailedInstall: () => { cleaned = true },
  })
  check('a throwing install is failed, not an activation error', router === undefined && engine.seams[0]?.state === 'failed',
    JSON.stringify(engine.seams))
  check('...and the half-installed wrapper is removed', cleaned === true)
}

// ---------------------------------------------------------------------------
// [7] the generated peer stub uses the same table
// ---------------------------------------------------------------------------
console.log('\n[7] the generated peer stub is built from the table')

const generated = stubMethods('@deepseek-ai/dsh-fs', 'FileSystem')
check('the stub generator produced the fs methods', generated.size >= 2, [...generated.keys()].join(', '))

const temporary = mkdtempSync(path.join(tmpdir(), 'sshwsp-shapes-'))
try {
  const stubRoot = installPeerStubs(temporary)
  const requireFromStub = createRequire(path.join(stubRoot, 'noop.cjs'))
  const { FileSystem } = requireFromStub('@deepseek-ai/dsh-fs')
  check('the stub FileSystem materializes', typeof FileSystem === 'function')
  const instance = new FileSystem()
  const stubbedKeys = SHAPE_KEYS.filter(key => {
    const stub = HOST_SHAPES[key].stub
    return stub !== undefined && stub.package === '@deepseek-ai/dsh-fs' && stub.export === 'FileSystem'
  })
  const drifted = stubbedKeys
    .map(key => probeShape(key, instance))
    .filter(verdict => verdict.state !== SHAPE_STATE.ok)
  check('every generated method satisfies the shape that generated it', drifted.length === 0,
    drifted.map(verdict => `${verdict.key}=${verdict.state}: ${verdict.detail}`).join('; '))
  // The stub is a stand-in, not an implementation: a call is a loud refusal.
  let refused
  try {
    instance.writeText({}, '', undefined, undefined, undefined)
  } catch (error) {
    refused = error
  }
  check('...and calling a generated method refuses instead of pretending',
    refused !== undefined && /stub/u.test(refused.message), refused?.message)
} finally {
  rmSync(temporary, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// [8] the generation table and its single detection entry
// ---------------------------------------------------------------------------
console.log('\n[8] HOST_GENERATIONS is newest-first and detectHostGeneration never guesses')

const PINNED_GENERATIONS = ['0.3.0', '0.2.x']
check('HOST_GENERATIONS lists the pinned generations newest to oldest',
  HOST_GENERATIONS.length === PINNED_GENERATIONS.length &&
    PINNED_GENERATIONS.every((id, index) => HOST_GENERATIONS[index]?.id === id),
  JSON.stringify(HOST_GENERATIONS.map(generation => generation.id)))
check('every generation carries a non-empty registryKey',
  HOST_GENERATIONS.every(generation => typeof generation.registryKey === 'string' && generation.registryKey !== ''),
  JSON.stringify(HOST_GENERATIONS.map(generation => generation.registryKey)))

const modernGeneration = HOST_GENERATIONS.find(generation => generation.id === '0.3.0')
const legacyGeneration = HOST_GENERATIONS.find(generation => generation.id === '0.2.x')
check('0.3.0 names viewCells with an erased def whose wire viewSchema/view/summary are readable',
  modernGeneration?.registryKey === 'viewCells' &&
    modernGeneration?.defShape?.stateSchema === 'absent (erased)' &&
    modernGeneration?.defShape?.wire?.viewSchema === 'readable' &&
    modernGeneration?.defShape?.wire?.view === 'readable' &&
    modernGeneration?.defShape?.wire?.summary === 'readable',
  JSON.stringify(modernGeneration))
check('0.2.x names registrations and keeps stateSchema and wire.viewSchema readable',
  legacyGeneration?.registryKey === 'registrations' &&
    legacyGeneration?.defShape?.stateSchema === 'readable' &&
    legacyGeneration?.defShape?.wire?.viewSchema === 'readable',
  JSON.stringify(legacyGeneration))

check('only viewCells is detected as 0.3.0',
  detectHostGeneration({ viewCells: new Map() }).generation === '0.3.0',
  JSON.stringify(detectHostGeneration({ viewCells: new Map() })))
check('only registrations is detected as 0.2.x',
  detectHostGeneration({ registrations: new Map() }).generation === '0.2.x',
  JSON.stringify(detectHostGeneration({ registrations: new Map() })))
check('both tables present is 0.2.x: registrations wins in production',
  detectHostGeneration({ registrations: new Map(), viewCells: new Map() }).generation === '0.2.x',
  JSON.stringify(detectHostGeneration({ registrations: new Map(), viewCells: new Map() })))

const UNREADABLE_REGISTRIES = [
  ['empty object', {}],
  ['non-Map tables', { registrations: {}, viewCells: [] }],
  ['null', null],
  ['undefined', undefined],
  ['number', 42],
  ['string', 'viewCells'],
]
const guessed = UNREADABLE_REGISTRIES.filter(([, registry]) => {
  const detected = detectHostGeneration(registry)
  return detected.generation !== 'unprobeable' || typeof detected.reason !== 'string' || detected.reason === ''
})
check('no readable table or a non-object registry is unprobeable with a reason, never an inferred generation',
  guessed.length === 0, guessed.map(([label]) => label).join(', '))

if (failures > 0) {
  console.log('\nfailures:')
  console.log(`  ${failures} assertion(s) failed`)
}
console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures > 0 ? 1 : 0)
