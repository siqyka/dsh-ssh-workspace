/**
 * Plugin contract tests: the Host-shape table driven through three
 * implantations.
 *
 * A seam is only as safe as the shape it was written against. The table in
 * `src/core/host-shapes.js` declares those shapes; this suite proves that a
 * broken seam is caught and NAMED, under every composition the plugin can meet:
 *
 *   minimal-host       in-process stand-ins (no peer packages needed)
 *   peer-stubs         the generated stub tree the plugin's logic tests use
 *   real-composition   a real Cordis Context built from `DSH_CORE_ROOT`
 *
 * The third section prints a `SKIP` line when the host tree is not real, which
 * makes the whole suite `partial` under `tests/run.mjs` — never a pass. A
 * damaged tree (`broken`) is a failure, not a skip.
 *
 * Run: node tests/core/seam-contracts-smoke.mjs
 */

import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { HOST_SHAPES, SHAPE_KEYS, detectHostGeneration, probeShape, probeShapes, shapesOf } from '../../src/core/host-shapes.js'
import { installPeerStubs } from '../peer-stubs.mjs'
import { TREE_MODE, assertHostShapes, conformingServices, describeTree } from '../support/peer-mode.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '../..')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${label}`)
  } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

/** Seams in table order, derived from the table (never a hand-written list). */
const SEAMS = [...new Set(SHAPE_KEYS.map(key => HOST_SHAPES[key].seam))]
const FS_KEYS = shapesOf('PATCH-fs')
const NON_FS_KEYS = SHAPE_KEYS.filter(key => HOST_SHAPES[key].service !== 'fs')
const UPSTREAM_KEYS = shapesOf('UPSTREAM-1')
const REAL_REQUIREMENTS = ['@deepseek-ai/cordis', '@deepseek-ai/dsh-fs', '@deepseek-ai/dsh-tools']

/**
 * The generation rule for UPSTREAM-1: a registry satisfies the contract when
 * its detected generation names a table whose probe is `ok`. `detectHostGeneration`
 * never infers a generation from a missing key, so an empty registry is not a pass.
 */
function upstreamContractOk (registry) {
  const detected = detectHostGeneration(registry)
  if (detected.generation === 'unprobeable') return false
  const key = `sessionProjections.${detected.registryKey}`
  return probeShape(key, registry).state === 'ok'
}

/** Print the per-seam contract matrix for one composition. */
function printMatrix (label, bySeam) {
  console.log(`\n  ${label}`)
  for (const seam of SEAMS) {
    const bucket = bySeam[seam]
    if (bucket === undefined) {
      console.log(`    ${seam.padEnd(24)} MISSING FROM SUMMARY`)
      continue
    }
    console.log(`    ${seam.padEnd(24)} total=${bucket.total} ok=${bucket.ok} mismatch=${bucket.mismatch} unprobeable=${bucket.unprobeable}`)
  }
}

// ---------------------------------------------------------------------------
// [1] the implanter registry itself
// ---------------------------------------------------------------------------
const IMPLANTERS = [
  { id: 'minimal-host', run: runMinimalHost },
  { id: 'peer-stubs', run: runPeerStubs },
  { id: 'real-composition', run: runRealComposition },
]

console.log('\n=== seam contracts smoke ===')
console.log('\n[1] the implanter registry declares the three implantations')

check('implanters are exactly minimal-host, peer-stubs, real-composition',
  IMPLANTERS.length === 3 && IMPLANTERS.map(entry => entry.id).join(',') === 'minimal-host,peer-stubs,real-composition',
  JSON.stringify(IMPLANTERS.map(entry => entry.id)))
check('every implanter is runnable', IMPLANTERS.every(entry => typeof entry.run === 'function'))
check('every declared shape key belongs to a non-empty seam',
  SHAPE_KEYS.every(key => typeof HOST_SHAPES[key].seam === 'string' && HOST_SHAPES[key].seam !== ''),
  JSON.stringify(SHAPE_KEYS.filter(key => !HOST_SHAPES[key].seam)))
check('every seam has at least one shape key', SEAMS.every(seam => shapesOf(seam).length > 0), JSON.stringify(SEAMS))

for (const [index, implanter] of IMPLANTERS.entries()) {
  console.log(`\n[${index + 2}] ${implanter.id}`)
  await implanter.run()
}

// ---------------------------------------------------------------------------
// [2] minimal-host: the in-process conforming stand-ins
// ---------------------------------------------------------------------------
function runMinimalHost () {
  const services = conformingServices()
  const resolver = service => services[service]
  const result = assertHostShapes('minimal-host', resolver, { allowUnprobeable: false, check })
  check('minimal-host: the whole table is ok', result.ok === true)
  check('minimal-host: every key is ok and none is unverified',
    result.verdicts.filter(verdict => verdict.state === 'ok').length === SHAPE_KEYS.length && result.unverified.length === 0,
    JSON.stringify(result.unverified.map(verdict => verdict.key)))
  check('minimal-host: bySeam covers every seam', SEAMS.every(seam => result.bySeam[seam]?.total === shapesOf(seam).length),
    JSON.stringify(result.bySeam))

  for (const seam of SEAMS.filter(entry => entry !== 'UPSTREAM-1')) {
    const probed = probeShapes(shapesOf(seam), resolver)
    check(`minimal-host: seam ${seam} probes ok`, probed.ok === true, probed.detail)
  }

  const legacy = conformingServices()
  legacy.sessionProjections = { registrations: new Map() }
  const modern = conformingServices()
  modern.sessionProjections = { viewCells: new Map() }
  check('minimal-host: a registrations-only registry satisfies UPSTREAM-1',
    detectHostGeneration(legacy.sessionProjections).generation === '0.2.x' && upstreamContractOk(legacy.sessionProjections),
    JSON.stringify(detectHostGeneration(legacy.sessionProjections)))
  check('minimal-host: a viewCells-only registry satisfies UPSTREAM-1',
    detectHostGeneration(modern.sessionProjections).generation === '0.3.0' && upstreamContractOk(modern.sessionProjections),
    JSON.stringify(detectHostGeneration(modern.sessionProjections)))
  check('minimal-host: an empty registry is not a generation and does not pass UPSTREAM-1',
    detectHostGeneration({}).generation === 'unprobeable' && upstreamContractOk({}) === false)
  check('minimal-host: a registry with both Maps passes UPSTREAM-1', upstreamContractOk(services.sessionProjections))

  printMatrix('minimal-host per-seam contract matrix', result.bySeam)

  for (const key of SHAPE_KEYS) {
    const mutated = mutateOne(key)
    const outcome = assertHostShapes('mutation', service => mutated[service], { quiet: true })
    const verdict = outcome.verdicts.find(entry => entry.key === key)
    const seam = HOST_SHAPES[key].seam
    const mismatched = outcome.verdicts.filter(entry => entry.state === 'mismatch')
    check(`minimal-host mutation ${key} is caught on ${seam}`,
      outcome.ok === false && verdict?.state === 'mismatch' && mismatched.length === 1 &&
        outcome.bySeam[seam]?.mismatch === 1,
      JSON.stringify({ state: verdict?.state, mismatched: mismatched.map(entry => entry.key), bySeam: outcome.bySeam[seam] }))
  }
}

/** A fresh conforming set with exactly one key's subject made malformed. */
function mutateOne (key) {
  const services = conformingServices()
  const shape = HOST_SHAPES[key]
  const subject = services[shape.service]
  const field = key.split('.')[1]
  if (shape.service === 'sessionProjections') subject[field] = {}
  else subject[field] = function () {}
  return services
}

// ---------------------------------------------------------------------------
// [3] peer-stubs: the generated stub tree
// ---------------------------------------------------------------------------
function runPeerStubs () {
  const base = mkdtempSync(path.join(tmpdir(), 'dsh-seam-stubs-'))
  try {
    const stubRoot = installPeerStubs(base)
    const tree = describeTree(stubRoot, REAL_REQUIREMENTS)
    check('peer-stubs: describeTree reports stub mode', tree.mode === TREE_MODE.STUB, JSON.stringify(tree))
    const stubSource = readFileSync(path.join(stubRoot, '@deepseek-ai', 'dsh-fs', 'index.cjs'), 'utf8')
    check('peer-stubs: the generated dsh-fs marks itself __dshStub', stubSource.includes('__dshStub: true'))

    const requireFromStubs = createRequire(path.join(stubRoot, 'noop.cjs'))
    const { FileSystem } = requireFromStubs('@deepseek-ai/dsh-fs')
    const stubFs = new FileSystem({}, 'fs')
    const resolver = service => service === 'fs' ? stubFs : undefined

    const fsResult = assertHostShapes('peer-stubs PATCH-fs', resolver, { shapes: FS_KEYS, check })
    check('peer-stubs: all 8 fs shapes are ok',
      fsResult.ok === true && fsResult.verdicts.every(verdict => verdict.state === 'ok') && fsResult.bySeam['PATCH-fs']?.ok === 8,
      JSON.stringify(fsResult.bySeam))

    const allResult = assertHostShapes('peer-stubs all', resolver, { allowUnprobeable: true })
    const unverifiedKeys = allResult.unverified.map(verdict => verdict.key).sort()
    check('peer-stubs: no shape mismatched', allResult.verdicts.every(verdict => verdict.state !== 'mismatch'),
      JSON.stringify(allResult.verdicts.filter(verdict => verdict.state === 'mismatch').map(verdict => verdict.key)))
    check('peer-stubs: exactly the 14 non-fs keys are unverified',
      allResult.unverified.length === NON_FS_KEYS.length && unverifiedKeys.join(',') === [...NON_FS_KEYS].sort().join(','),
      JSON.stringify(unverifiedKeys))
    check('peer-stubs: PATCH-fs has 8 ok keys', allResult.bySeam['PATCH-fs']?.ok === 8, JSON.stringify(allResult.bySeam['PATCH-fs']))
    check('peer-stubs: fs seam is fully verified', allResult.bySeam['PATCH-fs']?.unprobeable === 0)

    let refused = false
    try {
      stubFs.writeText()
    } catch (error) {
      refused = /stub/u.test(error instanceof Error ? error.message : String(error))
    }
    check('peer-stubs: calling a stub method refuses loudly with "stub" in the message', refused)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// [4] real-composition: a real Cordis Context from DSH_CORE_ROOT
// ---------------------------------------------------------------------------
async function runRealComposition () {
  const tree = describeTree(process.env.DSH_CORE_ROOT, REAL_REQUIREMENTS)
  if (tree.mode === TREE_MODE.BROKEN) {
    check('real-composition: the DSH tree is installed but cannot be loaded', false, tree.reason)
    return
  }
  if (tree.mode !== TREE_MODE.REAL) {
    console.log(`  SKIP real-composition: ${tree.reason}`)
    return
  }

  const requireFromCore = createRequire(path.join(tree.root, 'noop.cjs'))
  const { Context, Service } = requireFromCore('@deepseek-ai/cordis')
  const { FileSystem } = requireFromCore('@deepseek-ai/dsh-fs')
  const services = conformingServices()
  const app = new Context()
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-seam-home-'))
  const previousHome = process.env.DSH_HOME
  const previousPeerRoot = process.env.DSH_PEER_ROOT
  process.env.DSH_HOME = home
  process.env.DSH_PEER_ROOT = [tree.root, previousPeerRoot].filter(Boolean).join(path.delimiter)
  let fiber
  try {
    await app.plugin(makeToolsClass(Service))
    const registry = app.get('tools')
    await app.plugin(makeFileSystemClass(FileSystem), {})
    for (const name of ['sandbox', 'workspaceFiles', 'shell', 'subprocess', 'ptcRuntime', 'terminalController', 'sessionProjections']) {
      await app.plugin(makeServiceClass(Service, name, services[name]), {})
    }

    const pre = assertHostShapes('real-composition pre-apply', service => app.get(service), { allowUnprobeable: true })
    check('real-composition: no shape mismatched before the plugin mounted', pre.ok === true,
      JSON.stringify(pre.verdicts.filter(verdict => verdict.state === 'mismatch').map(verdict => verdict.key)))
    check('real-composition: the fs seam has 8 ok keys',
      pre.bySeam['PATCH-fs']?.ok === 8 && pre.bySeam['PATCH-fs']?.mismatch === 0,
      JSON.stringify(pre.bySeam['PATCH-fs']))
    const generation = detectHostGeneration(app.get('sessionProjections'))
    check('real-composition: UPSTREAM-1 generation is detectable', generation.generation !== 'unprobeable', JSON.stringify(generation))
    printMatrix('real-composition pre-apply matrix', pre.bySeam)
    for (const seam of SEAMS) {
      const bucket = pre.bySeam[seam]
      console.log(`  real-composition seam ${seam}: ok=${bucket.ok} unprobeable=${bucket.unprobeable} mismatch=${bucket.mismatch}`)
    }

    const plugin = await import(pathToFileURL(path.join(pluginRoot, 'src/index.js')).href)
    fiber = app.plugin(plugin, { enabled: true, announceToAgent: false })
    await fiber
    await new Promise(resolve => setTimeout(resolve, 50))

    const statusTool = registry.registered.get('ssh_workspace_status')
    check('real-composition: ssh_workspace_status is registered', statusTool !== undefined)
    if (statusTool === undefined) return
    const status = await statusTool.execute({}, {})
    const seams = Array.isArray(status.seams) ? status.seams : []
    check('real-composition: no seam reported a shape failure',
      seams.length > 0 && seams.every(entry => entry.state !== 'failed'),
      JSON.stringify(seams.filter(entry => entry.state === 'failed')))
    const fsSeam = seams.find(entry => entry.id === 'PATCH-fs')
    check('real-composition: PATCH-fs installed and its detail records shape ok',
      fsSeam?.state === 'installed' && typeof fsSeam.detail === 'string' && fsSeam.detail.includes('shape ok'),
      JSON.stringify(fsSeam))
    console.log(`  real-composition: ${seams.length} seam record(s): ${seams.map(entry => `${entry.id}=${entry.state}`).join(', ')}`)
  } finally {
    if (fiber !== undefined) await fiber.dispose()
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    if (previousPeerRoot === undefined) delete process.env.DSH_PEER_ROOT
    else process.env.DSH_PEER_ROOT = previousPeerRoot
    rmSync(home, { recursive: true, force: true })
  }
}

/** A fresh Cordis Service class publishing the stand-in's methods on `name`. */
function makeServiceClass (Service, name, standIn) {
  return class ConformingService extends Service {
    constructor (ctx) {
      super(ctx, name)
      Object.assign(this, standIn)
    }
  }
}

/** The minimal tools registry the plugin's `inject: ['tools']` needs. */
function makeToolsClass (Service) {
  return class StubTools extends Service {
    constructor (ctx) {
      super(ctx, 'tools')
      this.registered = new Map()
    }

    register (definition) {
      if (this.registered.has(definition.name)) throw new Error(`tool "${definition.name}" is already registered`)
      if (definition.output === undefined || typeof definition.output.render !== 'function') {
        throw new TypeError(`tool "${definition.name}" must declare output { schema, render }`)
      }
      this.registered.set(definition.name, definition)
      return () => { this.registered.delete(definition.name) }
    }
  }
}

/** A FileSystem subclass whose method signatures mirror `HOST_SHAPES`. */
function makeFileSystemClass (FileSystem) {
  return class LocalFileSystem extends FileSystem {
    constructor (ctx, config) {
      super(ctx, 'fs')
      this.config = config ?? {}
      this.calls = []
      Object.defineProperty(this, 'sandboxMode', { value: 'workspace-write', enumerable: true, configurable: true })
    }

    async resolve (p, options) {
      this.calls.push(['resolve', p])
      return { targetKey: `local:${p}`, displayPath: String(p) }
    }

    processPath (target) { return String(target?.targetKey ?? '') }
    processPathFromHostPath (p) { return p }
    fileUrl (target) { return `file:///${this.processPath(target)}` }
    contains () { return true }
    async stat (target, signal) { return { version: 'v1', type: 'file', size: 0 } }
    async lstat (target, options) { return { version: 'v1', type: 'file' } }
    async readText () { return '' }
    async streamText () { return (async function * () {})() }
    async readBytes () { return new Uint8Array() }
    async readByteRange () { return new Uint8Array() }
    async listDir () { return [] }

    async writeText (target, content, expected, signal, sandboxPolicy) {
      return { operation: 'update', version: 'v2', before: '', after: '' }
    }

    async editText (target, edit, expected, signal, sandboxPolicy) { return { version: 'v2', before: '', after: '' } }
    async patchText (target, hunks, expected, signal, sandboxPolicy) { return { version: 'v2', before: '', after: '' } }
    async deleteFile (target, expected, signal, sandboxPolicy) { return { version: 'v2', before: '', after: '' } }
    async moveFile (source, destination, options, signal, sandboxPolicy) { return { version: 'v2', before: '', after: '' } }
    watch () { return Promise.reject(new Error('unsupported')) }
  }
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
if (failures > 0) process.exit(1)
