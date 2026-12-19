/**
 * The client chunk declarations, checked without a Host.
 *
 * `lib/client/client.js` is one hand-written bundle and every other client part
 * is a sibling chunk fetched with `require.async`. No build step generates the
 * module graph, so the declarations are hand-written too: each chunk's `CHUNK`
 * constant says what it borrows from the bundle, and `client.chunks.js` says
 * which chunks load at boot and which must be published first. This suite is the
 * always-on check that those declarations still describe the code.
 *
 * It runs with or without `DSH_CORE_ROOT`: everything here reads source and
 * evaluates the manifest chunk, which needs no Host. `client-chunk-smoke` keeps
 * the half that needs the real `@deepseek-ai/dsh-client-modules`: that a chunk
 * can actually reach the bundle, and that `apply` fetches the boot set.
 *
 * The checks, in one place because they all answer "can a chunk get the name it
 * is about to read":
 *
 *   1. every chunk declares, and the declaration names its own file;
 *   2. the declared borrows are exactly the names the code actually reads
 *      (destructured at factory time, or read through `require` at call time);
 *   3. every borrowed name has a provider — the bundle's exports block, or
 *      another chunk;
 *   4. the boot graph is solvable, and a provider's batch is strictly earlier
 *      than the borrower's;
 *   5. the bundle loads by declaration (no hand-written batch sequence, no
 *      `republishBootNames`), and its fetcher table names exactly the manifest's
 *      chunks;
 *   6. the tripwire reports a borrow that is still `undefined`, and the known
 *      limit (a value-shaped stand-in) is stated rather than implied;
 *   7. no chunk uses a bundle name it never carried across, and no chunk
 *      destructures a name the bundle does not export (the two bugs the split
 *      shipped, both silent until a user opened the right dialog);
 *   8. the shared checker's own verdict;
 *   9. the two areas mounted into the panel RENDER from their props — a name
 *      that is neither defined nor borrowed is invisible to 1-7, and that is
 *      exactly how the first cut of the port-forward split lost `forwardUrlOf`.
 */

import path from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import {
  GENERATED_FILES,
  MANIFEST_FILE,
  bundleExportedNames,
  bundleFetchers,
  bundleSource,
  checkClientDeps,
  chunkDeclaration,
  chunkMarker,
  clientChunkFiles,
  clientSource,
  lateBorrows,
  loaderTargets,
  providedNames,
  readManifest,
  seamBorrows,
} from '../scripts/client-deps.mjs'
import { bundleBorrows, bundleNames, seamNames, unboundBorrows, unexportedBorrows } from './support/free-names.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
void pluginRoot

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== client dependency declarations ===')

const files = clientChunkFiles()
const bundle = bundleSource()
const verdict = checkClientDeps()
const manifest = readManifest()

// ---------------------------------------------------------------------------
// [1] every chunk declares, in its own file
// ---------------------------------------------------------------------------
console.log('\n[1] every chunk declares what it owes the module system')
check('there are hand-written chunks to check', files.length >= 10, files.join(', '))
check('the manifest chunk is not counted as a borrower', !files.includes(MANIFEST_FILE), MANIFEST_FILE)
check('the generated editor engine is excluded', GENERATED_FILES.has('client.editor-engine.js'))

for (const file of files) {
  const source = clientSource(file)
  const declaration = chunkDeclaration(source)
  check(`${file}: declares a CHUNK constant`, declaration !== null,
    'no `const CHUNK = Object.freeze({ name, borrows })`')
  if (declaration === null) continue
  check(`${file}: the declaration names this file`, declaration.name === file, declaration.name)
  check(`${file}: the header carries the @chunk marker`, chunkMarker(source) === file, chunkMarker(source))
}

// ---------------------------------------------------------------------------
// [2] the declaration matches what the code reads
// ---------------------------------------------------------------------------
// The bug this catches: a chunk destructures one more name than it declares, the
// loader orders it before the provider's batch, and the copy it holds is the
// bundle's stand-in for the life of the page. Nothing throws — the glyph is just
// missing.
console.log('\n[2] the declared borrows are the names the code reads')
for (const file of files) {
  const source = clientSource(file)
  const declaration = chunkDeclaration(source)
  if (declaration === null) continue
  const actual = [...seamBorrows(source), ...lateBorrows(source)]
  const undeclared = actual.filter((name) => !declaration.borrows.includes(name))
  const phantom = declaration.borrows.filter((name) => !actual.includes(name))
  check(`${file}: declares every name it reads`, undeclared.length === 0, undeclared.join(', '))
  check(`${file}: declares no name it does not read`, phantom.length === 0, phantom.join(', '))
}
// The declarations exist for a reason: a chunk that reads nothing is a leaf and
// must not pretend otherwise.
const borrowers = files.filter((file) => seamBorrows(clientSource(file)).length > 0 || lateBorrows(clientSource(file)).length > 0)
check('some chunks do borrow (otherwise the checks above are vacuous)', borrowers.length >= 5, borrowers.join(', '))

// ---------------------------------------------------------------------------
// [3] every borrowed name has a provider
// ---------------------------------------------------------------------------
console.log('\n[3] every borrowed name is provided by someone')
const exported = new Set(bundleExportedNames(bundle))
const providedBy = new Map()
for (const file of files) {
  for (const name of providedNames(clientSource(file))) {
    if (!providedBy.has(name)) providedBy.set(name, file)
  }
}
check('the bundle exports names to its chunks', exported.size > 0, String(exported.size))
const unprovided = []
for (const file of files) {
  const declaration = chunkDeclaration(clientSource(file))
  for (const name of declaration?.borrows ?? []) {
    if (!exported.has(name) && !providedBy.has(name)) unprovided.push(`${file}: ${name}`)
  }
}
check('every borrow resolves to the bundle or a chunk', unprovided.length === 0, unprovided.join('; '))

// ---------------------------------------------------------------------------
// [4] the boot graph
// ---------------------------------------------------------------------------
console.log('\n[4] the boot order comes from the declarations')
check('the manifest chunk materializes', manifest !== null, 'no registration')
const CHUNKS = manifest?.CHUNKS ?? {}
const declared = Object.keys(CHUNKS)
const boot = declared.filter((name) => CHUNKS[name]?.boot !== false)
const lazy = declared.filter((name) => CHUNKS[name]?.boot === false)
check('the boot set is declared', boot.length >= 7, boot.join(', '))
for (const file of declared) {
  check(`${file}: is a real chunk file`, files.includes(file), 'declared in the manifest but not on disk')
  check(`${file}: says whether it is boot or lazy`, typeof CHUNKS[file]?.boot === 'boolean', String(CHUNKS[file]?.boot))
}
for (const file of boot) {
  check(`${file}: uses only real dependency edges`,
    (CHUNKS[file]?.after ?? []).every((dependency) => Object.prototype.hasOwnProperty.call(CHUNKS, dependency)),
    (CHUNKS[file]?.after ?? []).join(', '))
}
// The lazy entries are the panel's two areas: the point of declaring them is
// that a reader sees what they borrow without reading 2,700 lines of panel, and
// that `bootLevels()` is told to leave them alone.
check('the panel areas are declared lazy',
  ['client.forwards.js', 'client.panel-audit.js'].every((name) => lazy.includes(name)), lazy.join(', '))
for (const file of lazy) {
  check(`${file}: a lazy chunk declares no ordering`, (CHUNKS[file]?.after ?? []).length === 0,
    (CHUNKS[file]?.after ?? []).join(', '))
  check(`${file}: a lazy chunk is fetched by the part that shows it`,
    [...files, 'client.js'].some((part) => clientSource(part).includes(`require.async('./${file}')`)),
    'declared lazy, but no require.async names it')
}
let levels = []
let levelsError
try {
  levels = manifest?.bootLevels(CHUNKS) ?? []
} catch (error) {
  levelsError = error
}
check('the boot graph is solvable', levelsError === undefined, levelsError?.message)
check('...with more than one batch (so the ordering is doing something)', levels.length >= 2,
  levels.map((level) => `[${level.join()}]`).join(' '))
const levelOf = new Map()
levels.forEach((level, index) => { for (const name of level) levelOf.set(name, index) })
for (const file of boot) {
  for (const borrow of CHUNKS[file]?.borrows ?? []) {
    const owner = providedBy.get(borrow)
    if (owner === undefined || owner === file || !levelOf.has(owner)) continue
    check(`${file}: is fetched after ${owner} (it borrows ${borrow})`,
      levelOf.get(owner) < levelOf.get(file),
      `batches: ${owner}=${levelOf.get(owner)} ${file}=${levelOf.get(file)}`)
  }
}
// The two failure modes the manifest has to refuse rather than paper over.
const throws = (fn) => { try { fn(); return false } catch { return true } }
check('an unknown dependency edge is refused',
  throws(() => manifest.bootLevels({ 'a.js': { boot: true, after: ['nope.js'] } })), 'bootLevels accepted it')
check('a cycle is refused',
  throws(() => manifest.bootLevels({ 'a.js': { boot: true, after: ['b.js'] }, 'b.js': { boot: true, after: ['a.js'] } })),
  'bootLevels accepted it')

// ---------------------------------------------------------------------------
// [5] the bundle loads by declaration, not by memory
// ---------------------------------------------------------------------------
console.log('\n[5] the bundle asks the manifest instead of keeping a sequence')
check('the bundle fetches the manifest first',
  /const chunksModule = \(\) => require\.async\('\.\/client\.chunks\.js'\)/u.test(bundle),
  'no chunksModule declaration')
check('loadBootChunks destructures the manifest',
  /const \{ CHUNKS, bootLevels, unmetBorrows \} = await chunksModule\(\)/u.test(bundle),
  'the bundle does not read CHUNKS/bootLevels/unmetBorrows')
check('...and loops over its batches', /for \(const level of bootLevels\(CHUNKS\)\)/u.test(bundle))
check('the hand-written republish list is gone',
  !/function republishBootNames/u.test(bundle) && !/republishBootNames\(\)/u.test(bundle),
  'republishBootNames still exists')
check('the hand-written batch sequence is gone',
  !/const \[locale, styles, queue, selection, marks\] = await Promise\.all/u.test(bundle),
  'the old Promise.all sequence is still there')
const fetchers = bundleFetchers(bundle)
const loaderTargetsByLoader = loaderTargets(bundle)
check('the fetcher table names chunks', fetchers.length > 0, String(fetchers.length))
for (const entry of fetchers) {
  check(`${entry.chunk}: the fetcher table points at the loader that fetches it`,
    loaderTargetsByLoader.get(entry.loader) === entry.chunk,
    `${entry.loader} fetches ${loaderTargetsByLoader.get(entry.loader)}`)
}
check('the fetcher table and the manifest name the same BOOT chunks',
  fetchers.map((entry) => entry.chunk).sort().join(',') === [...boot].sort().join(','),
  `fetchers=${JSON.stringify(fetchers.map((entry) => entry.chunk))} manifest=${JSON.stringify(boot)}`)
check('...and a lazy chunk is not in it',
  lazy.every((name) => !fetchers.some((entry) => entry.chunk === name)),
  'a lazy chunk would be fetched at boot')
check('every boot chunk is published after it arrives',
  /Object\.assign\(module\.exports, modules\[index\]\)/u.test(bundle),
  'the batch loop does not publish what it fetched')

// ---------------------------------------------------------------------------
// [6] the runtime tripwire
// ---------------------------------------------------------------------------
console.log('\n[6] a borrow that arrives undefined is reported, not swallowed')
if (manifest !== null) {
  const table = { 'p.js': { boot: true, after: [], borrows: ['API', 'MISSING'] } }
  const unmet = (published) => manifest.unmetBorrows('p.js', table, published)
  check('a published name is not reported', unmet({ API: {} }).join(',') === 'MISSING', unmet({ API: {} }).join(','))
  check('an undefined name is reported', unmet({ API: {} }).includes('MISSING'))
  check('a missing exports object reports every borrow', unmet(undefined).length === 2, unmet(undefined).join(','))
  // The documented limit, asserted rather than hidden: a value-shaped stand-in
  // is not `undefined`, so this function cannot see it. The declared order is
  // the guarantee for those names, and the marks chunk carries a fallback.
  check('a value-shaped stand-in is NOT visible here (stated limit)',
    unmet({ API: {}, MISSING: '' }).length === 0, 'unmetBorrows grew a value check: update the docs')
  check('the tripwire exists in the bundle',
    /data-sshwsp-chunk-error/u.test(bundle) && /function noteChunkBorrow/u.test(bundle),
    'no noteChunkBorrow / data attribute')
  check('the tripwire is called before a batch is fetched',
    /unmetBorrows\(name, CHUNKS, module\.exports\)/u.test(bundle), 'the batch loop never asks')
}

// ---------------------------------------------------------------------------
// [7] every chunk carries across every bundle name it borrows
// ---------------------------------------------------------------------------
// The bug this exists for, twice over: `client.dialogs.js` called `fetchJson`
// three times without destructuring it, and then reached for
// `BROWSE_LIST_LIMIT` — a constant that was not even exported yet. Both were
// invisible until a user opened the directory picker, because an undeclared
// identifier is a load-time nothing and a run-time ReferenceError.
//
// The question is narrow on purpose: does a chunk name something the main
// bundle declares, without either destructuring it from the bundle or declaring
// it locally? That needs no scope analysis, and over-approximating it can only
// hide a bug.
console.log('\n[7] every chunk carries what it borrows')
const available = bundleNames(bundle)
check('the bundle makes names available to its chunks', available.size > 0, String(available.size))
check('the exports block is smaller than "everything declared"', exported.size > 0 && exported.size < available.size,
  `${exported.size} exported of ${available.size} declared — equal would mean the check below cannot fail`)
for (const file of files) {
  const source = clientSource(file)
  // A chunk that borrows nothing is a leaf (`client.styles.js` is CSS text,
  // `client.icons.js` is glyph factories). It has nothing to carry across, so
  // demanding a seam of it would push an empty destructuring into a file that
  // does not need one. The rule is about borrowers only.
  const borrowed = bundleBorrows(source, available)
  const seam = seamNames(source)
  // A chunk whose only bundle reads are the ones its own seam binds looks like a
  // leaf to the tokenizer (the destructuring declares those names locally). The
  // seam itself is the borrow, so the branch is on both signals.
  if (borrowed.size === 0 && seam.size === 0) {
    check(`${file}: is a leaf, so it needs no seam`, true)
    continue
  }
  check(`${file}: reaches the bundle through the documented seam`,
    seam.size > 0, `borrows ${borrowed.size} name(s) with no destructuring from the package id`)
  const unbound = unboundBorrows(source, available)
  check(`${file}: carries every bundle name it borrows`, unbound.length === 0,
    `used but neither destructured nor declared: ${unbound.join(', ')}`)
  const unexported = unexportedBorrows(source, exported)
  check(`${file}: every name it destructures is really exported`, unexported.length === 0,
    `destructured but the bundle's exports block does not list: ${unexported.join(', ')}`)
}

// ---------------------------------------------------------------------------
// [9] the areas mounted into the panel render from their props alone
// ---------------------------------------------------------------------------
// The declarations above say which BUNDLE names a chunk reaches for. They say
// nothing about a name the chunk used but did not define and did not borrow —
// and that is the failure this split actually produced: the port-forward area
// called `forwardUrlOf` while the helper had stayed behind in the panel. It is
// a load-time nothing and a render-time ReferenceError, invisible to a static
// list of borrows, so the component is CALLED here with a representative prop
// set and the jsx runtime stubbed to plain objects.
console.log('\n[9] the mounted areas render from their props alone')
{
  /**
   * Evaluate one chunk's factory and call one of its exported components.
   *
   * @param {string} file - chunk file name.
   * @param {string} exportName - the component to call.
   * @param {object} props - a representative prop set.
   * @returns {{ value?: unknown, error?: Error }} the result, or why it threw.
   */
  function renderChunkComponent (file, exportName, props) {
    let registered = null
    const window = { __ModuleLoader__: { load: (definition) => { registered = definition } } }
    const context = vm.createContext({ window, console, Object })
    vm.runInContext(readFileSync(path.join(pluginRoot, 'lib', 'client', file), 'utf8'), context, { filename: file })
    if (registered === null) return { error: new Error(`${file} registered no factory`) }
    let component
    try {
      const module = registered.factory((name) => {
        if (name !== 'react/jsx-runtime') throw new Error(`unexpected require ${name}`)
        const jsx = (type, value) => ({ type, props: value })
        return { jsx, jsxs: jsx, Fragment: 'Fragment' }
      })
      component = module[exportName]
    } catch (error) {
      return { error }
    }
    if (typeof component !== 'function') return { error: new Error(`${file} exports no ${exportName}`) }
    try {
      return { value: component(props) }
    } catch (error) {
      return { error }
    }
  }

  const t = (key) => `t:${key}`
  const CappedList = (props) => ({ type: 'CappedList', props })
  const forwards = renderChunkComponent('client.forwards.js', 'ForwardsSection', {
    t,
    status: {
      forwardSettings: { autoStart: true },
      forwardRows: [
        { id: 'f1', alias: 'box', localHost: '127.0.0.1', localPort: 5173, remoteHost: '127.0.0.1', remotePort: 5173, live: true, persisted: true, enabled: true, connections: 2 },
        { id: 'f2', alias: 'box', localHost: '127.0.0.1', localPort: 8080, remoteHost: '127.0.0.1', remotePort: 80, live: false, persisted: true, enabled: true, error: 'connection lost' },
        { id: 'f3', alias: 'box', localHost: '127.0.0.1', localPort: 9000, remoteHost: '127.0.0.1', remotePort: 9000, live: false, persisted: false },
      ],
    },
    hosts: [{ alias: 'box' }],
    enabledHosts: [{ alias: 'box' }],
    forwardAlias: 'box',
    forwardRemotePort: '5173',
    forwardLocalPort: '',
    forwardBusy: false,
    portCheck: { state: 'free' },
    forwardRowBusy: 'f1',
    forwardDeleteId: 'f2',
    setForwardAlias: () => {},
    setForwardRemotePort: () => {},
    setForwardLocalPort: () => {},
    setPortCheck: () => {},
    setForwardDeleteId: () => {},
    handleAutoStart: () => {},
    handleForward: () => {},
    checkForwardPort: () => {},
    handleForwardToggle: () => {},
    handleForwardRemember: () => {},
    handleForwardDelete: () => {},
    handleUnforward: () => {},
    CappedList,
  })
  check('the port-forward area renders', forwards.error === undefined, String(forwards.error))
  const forwardsText = forwards.error === undefined ? JSON.stringify(forwards.value) : ''
  check('...with the form and the saved row', forwardsText.includes('sshwsp-forward-new') && forwardsText.includes('sshwsp-forward-row'), forwards.error?.message ?? '')
  check('...and the live row gets its local URL', forwardsText.includes('http://127.0.0.1:5173'), 'forwardUrlOf did not come along with the move')

  const audit = renderChunkComponent('client.panel-audit.js', 'AuditPane', {
    t,
    status: {
      audit: { retention: 200, sequence: 12, diskBytes: 4 * 1024 * 1024, diskUsage: 4096 },
      workspaces: [{ path: '/w/one', title: 'One', sessionIds: ['s1'] }],
      events: [{ at: Date.now(), kind: 'fs', message: 'saved' }],
    },
    auditRows: [
      { sessionId: 's1', command: 'ls', alias: 'box', origin: 'tool', at: Date.now(), exitCode: 0 },
      { command: 'probe', alias: 'box', origin: 'probe', at: Date.now(), timedOut: true },
      { command: 'old', alias: 'box', at: Date.now(), exitCode: 0 },
    ],
    auditTotal: 12,
    auditBusy: false,
    auditError: undefined,
    auditWorkspace: '',
    auditRetention: null,
    auditDiskMb: null,
    auditSaveBusy: false,
    setAuditWorkspace: () => {},
    setAuditRetention: () => {},
    setAuditDiskMb: () => {},
    saveAuditRetention: () => {},
    saveAuditDisk: () => {},
    loadAudit: () => {},
    copyAuditCommand: () => {},
    workspaceTitleOf: (value) => value,
    CappedList,
  })
  check('the audit tab renders', audit.error === undefined, String(audit.error))
  const auditText = audit.error === undefined ? JSON.stringify(audit.value) : ''
  check('...the table and its window', auditText.includes('sshwsp-audit sshwsp-audit-full') && auditText.includes('"cap":15'), 'the capped table did not render')
  check('...the workspace filter and the events ring',
    auditText.includes('sshwsp-audit-toolbar') && auditText.includes('sshwsp-event-list'), 'a section went missing with the move')
  check('...the source column names each row and marks legacy rows',
    auditText.includes('t:audit.col.origin') &&
      auditText.includes('t:audit.origin.tool') &&
      auditText.includes('t:audit.origin.probe') &&
      auditText.includes('t:audit.origin.unknown'),
    'the origin column or its labels did not render')
}

// ---------------------------------------------------------------------------
// the verdict from the shared checker, reported once
// ---------------------------------------------------------------------------
console.log('\n[8] the shared checker agrees')
check('scripts/client-deps reports no problem', verdict.ok,
  verdict.problems.map((problem) => `${problem.file}: ${problem.message}`).join('; '))

if (failures > 0) {
  console.log('\nfailures:')
  console.log(`  ${failures} assertion(s) failed`)
}
console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures > 0 ? 1 : 0)
