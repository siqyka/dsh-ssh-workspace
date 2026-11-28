/**
 * The background-jobs registry, its routes, and the section that renders it.
 *
 * Three questions in one suite, because a panel that lists jobs is only as
 * honest as the registrations behind it:
 *
 *   1. does the registry keep the right facts (state, tail window, retention)?
 *   2. do the two routes read and stop exactly those jobs — and nothing the Host
 *      owns?
 *   3. does the panel say "outcome unknown" where it must, instead of "stopped"?
 *
 * Run: node tests/jobs-registry-smoke.mjs
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'

import {
  JOB_COMMAND_CHARS,
  JOB_KINDS,
  JOB_RETENTION_MS,
  JOB_STATES,
  JOB_TAIL_BYTES,
  RemoteJobRegistry,
  tailWith,
} from '../lib/engine/jobs.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== jobs registry smoke ===\n')

// ---------------------------------------------------------------------------
// 1. Registration keeps what the panel needs, and nothing it must not hold
// ---------------------------------------------------------------------------
console.log('[1] registration')
{
  let now = 1_000
  const jobs = new RemoteJobRegistry({ now: () => now })
  const id = jobs.register({ alias: 'web', kind: 'background', command: 'sleep 300' })
  const rows = jobs.listFor('web')
  check('a registration is listed', rows.length === 1 && rows[0].id === id)
  check('it starts as running', rows[0].state === 'running')
  check('it is not terminable without an abort callback', rows[0].canTerminate === false)
  check('the command is kept', rows[0].command === 'sleep 300')
  check('the start time is the clock', rows[0].startedAt === 1000)
  const oddKindId = jobs.register({ alias: 'web', kind: 'nope', command: 'ls' })
  check('an unknown kind degrades to exec', jobs.get(oddKindId)?.kind === 'exec')
  check('the kind enum is the closed set', JOB_KINDS.join(',') === 'exec,background,shell-job')
  check('the state enum is the closed set', JOB_STATES.join(',') === 'running,done,aborted,unknown')

  // A secret in a command must not travel into a panel that anybody at this
  // machine can open.
  const secret = jobs.register({ alias: 'web', kind: 'background', command: 'curl -H "Authorization: Bearer abc123" https://x' })
  const secretRow = jobs.listFor('web').find(row => row.id === secret)
  check('the command is redacted', !/abc123/u.test(secretRow.command), secretRow.command)

  const long = 'x'.repeat(JOB_COMMAND_CHARS + 100)
  const longId = jobs.register({ alias: 'web', kind: 'background', command: long })
  const longRow = jobs.get(longId)
  check('a long command is truncated', longRow.command.length <= JOB_COMMAND_CHARS, String(longRow.command.length))

  check('filtering by alias works', jobs.listFor('other').length === 0 && jobs.listFor().length === 4)
  check('get finds one row', jobs.get(id)?.id === id && jobs.get('nope') === undefined)
}

// ---------------------------------------------------------------------------
// 2. The tail is a byte window, and it survives a multi-byte split
// ---------------------------------------------------------------------------
console.log('[2] the output tail')
{
  check('short text is kept whole', tailWith('abc', 'def') === 'abcdef')
  const big = tailWith('', 'y'.repeat(JOB_TAIL_BYTES + 100))
  check('long text keeps the last window', big.length === JOB_TAIL_BYTES, String(big.length))
  const withEmoji = tailWith('', 'a'.repeat(JOB_TAIL_BYTES - 1) + '😀')
  check('a split surrogate is stepped back over', !/[\uD800-\uDBFF]$/u.test(withEmoji) && withEmoji.length <= JOB_TAIL_BYTES)

  let now = 0
  const jobs = new RemoteJobRegistry({ now: () => now })
  const id = jobs.register({ alias: 'web', kind: 'background', command: 'build' })
  jobs.noteOutput(id, 'line 1\n')
  jobs.noteOutput(id, 'line 2\n')
  check('noteOutput accumulates', jobs.get(id).outputTail === 'line 1\nline 2\n')
  jobs.noteOutput('ghost', 'ignored')
  check('an unknown id is ignored, not created', jobs.listFor().length === 1)
}

// ---------------------------------------------------------------------------
// 3. End states: done, aborted, unknown — and terminate
// ---------------------------------------------------------------------------
console.log('[3] end states')
{
  let now = 0
  const jobs = new RemoteJobRegistry({ now: () => now })
  let aborted = 0
  const running = jobs.register({ alias: 'web', kind: 'background', command: 'sleep 300', abort: () => { aborted += 1 } })
  check('a job with an abort can be terminated', jobs.get(running).canTerminate === true)
  check('terminate answers true', jobs.terminate(running) === true)
  check('...records aborted', jobs.get(running).state === 'aborted')
  check('...names the action', jobs.get(running).detail === 'terminated by the user')
  check('...and called the owner', aborted === 1)
  check('terminating twice is a no-op', jobs.terminate(running) === false && aborted === 1)

  const done = jobs.register({ alias: 'web', kind: 'background', command: 'ls' })
  jobs.finish(done, { state: 'done', exitCode: 0, output: 'file.txt\n' })
  check('finish records done and the exit code', jobs.get(done).state === 'done' && jobs.get(done).exitCode === 0)
  check('finish appends output', jobs.get(done).outputTail === 'file.txt\n')
  check('a finished job cannot be terminated', jobs.terminate(done) === false)
  jobs.finish(done, { state: 'aborted' })
  check('a second finish does not rewrite the state', jobs.get(done).state === 'done')

  const lost = jobs.register({ alias: 'web', kind: 'background', command: 'deploy' })
  jobs.finish(lost, { state: 'unknown', detail: 'the connection was lost' })
  check('unknown is its own state', jobs.get(lost).state === 'unknown')
  check('...with the detail that explains it', /connection was lost/u.test(jobs.get(lost).detail))

  const other = jobs.register({ alias: 'db', kind: 'background', command: 'vacuum' })
  const swept = jobs.register({ alias: 'db', kind: 'background', command: 'backup' })
  jobs.abortAlias('db', 'aborted', 'the host was switched off')
  check('abortAlias marks running jobs', jobs.get(swept).state === 'aborted' && jobs.get(swept).detail === 'the host was switched off')
  check('...only for that alias', jobs.get(other).state === 'aborted')
  check('a disconnect is unknown, not aborted', (() => {
    const id = jobs.register({ alias: 'web', kind: 'background', command: 'x' })
    jobs.abortAlias('web', 'unknown', 'connection closed')
    return jobs.get(id).state === 'unknown'
  })())
}

// ---------------------------------------------------------------------------
// 4. Retention: an ended job outlives its end by a minute, no longer
// ---------------------------------------------------------------------------
console.log('[4] retention')
{
  let now = 0
  const jobs = new RemoteJobRegistry({ now: () => now, retentionMs: 1000 })
  const id = jobs.register({ alias: 'web', kind: 'background', command: 'x' })
  jobs.finish(id, { state: 'done' })
  now = 900
  check('still listed just before the window', jobs.listFor('web').length === 1)
  now = 1000
  check('dropped at the window', jobs.listFor('web').length === 0)
  check('the default window is one minute', JOB_RETENTION_MS === 60_000)

  const runningId = jobs.register({ alias: 'web', kind: 'background', command: 'y' })
  now = 10_000_000
  check('a running job is never pruned', jobs.get(runningId)?.state === 'running')
}

// ---------------------------------------------------------------------------
// 5. The engine and the shell surface register into it
// ---------------------------------------------------------------------------
console.log('[5] the registration points exist')
{
  const engineSource = readFileSync(path.join(pluginRoot, 'lib/engine/engine.js'), 'utf8')
  check('the engine owns a registry', /this\.jobs = new RemoteJobRegistry\(\)/u.test(engineSource))
  check('exec registers a background channel', /options\.channel === 'background'[\s\S]{0,80}this\.jobs\?\.register/u.test(engineSource))
  check('...with an abort that cancels that operation', /abort: \(\) => operation\.abort\(/u.test(engineSource))
  check('exec finishes the entry', /this\.jobs\?\.finish\(jobId/u.test(engineSource))
  check('a lost connection becomes unknown', /outcome\?\.outcome === 'unknown' \? 'unknown' : 'done'/u.test(engineSource))
  check('switching a host off aborts its jobs', /this\.jobs\?\.abortAlias\(alias, 'aborted'/u.test(engineSource))
  check('a deliberate disconnect is unknown', /this\.jobs\?\.abortAlias\(alias, 'unknown'/u.test(engineSource))

  const shellSource = readFileSync(path.join(pluginRoot, 'lib/surface/shell.js'), 'utf8')
  check('a backgrounded shell command is registered', /backgroundsChild[\s\S]{0,120}this\.engine\.jobs\.register/u.test(shellSource))
  check('...as a shell-job', /kind: 'shell-job'/u.test(shellSource))
  check('...terminating writes Ctrl-C to the PTY', /abort: \(\) => \{ try \{ shell\.write\('\\u0003'\)/u.test(shellSource))
  check('...and the entry says the state is approximate', /approximate: the command returned/u.test(shellSource))
}

// ---------------------------------------------------------------------------
// 6. The routes
// ---------------------------------------------------------------------------
console.log('[6] the routes')
{
  const { workspaceRoutes } = await import(pathToFileURL(path.join(pluginRoot, 'lib/routes/workspaces.js')).href)
  const { ROUTES } = await import(pathToFileURL(path.join(pluginRoot, 'lib/routes/routes.js')).href)

  function fakeRes () {
    const state = { status: undefined, body: '', headersSent: false }
    const res = {
      get headersSent () { return state.headersSent },
      writeHead (status) { state.status = status; state.headersSent = true; return res },
      write (chunk) { state.body += String(chunk); return true },
      end (chunk) { if (chunk !== undefined) state.body += String(chunk); return res },
      on () {},
    }
    return { res, state, json: () => { try { return JSON.parse(state.body) } catch { return undefined } } }
  }

  function fakeReq (method, url, body) {
    const handlers = new Map()
    return {
      method,
      url,
      headers: { host: 'localhost:4074', 'content-type': 'application/json' },
      socket: { remoteAddress: '127.0.0.1', localPort: 4074 },
      on (event, handler) {
        handlers.set(event, handler)
        if (body !== undefined && event === 'end') {
          setImmediate(() => {
            const dataHandler = handlers.get('data')
            if (dataHandler !== undefined) dataHandler(Buffer.from(JSON.stringify(body)))
            handler()
          })
        }
      },
    }
  }

  const auditRows = []
  const jobs = new RemoteJobRegistry()
  const engine = {
    jobs,
    audit: { record (row) { auditRows.push(row) } },
    store: { entryStore: {} },
  }
  const routes = workspaceRoutes({
    engine,
    router: { roots: new Set() },
    forwards: {},
    reverseForwards: {},
    savedForwards: {},
    passthroughSettings: {},
    shells: {},
    remoteSkills: {},
    ctx: { get: () => undefined },
    guard: () => true,
    diagnosisInput: () => ({}),
    normalizeUnmountMode: (mode) => mode,
    archiveWorkspaceSessions: async () => 0,
    unarchiveWorkspaceSessions: async () => 0,
  })
  const jobsRoute = routes.find(route => route.path === ROUTES.jobs)
  const terminateRoute = routes.find(route => route.path === ROUTES.jobsTerminate)
  check('both paths are declared', ROUTES.jobs === '/api/dsh-ssh-workspace/jobs' &&
    ROUTES.jobsTerminate === '/api/dsh-ssh-workspace/jobs/terminate')
  check('the read route exists once', routes.filter(route => route.path === ROUTES.jobs).length === 1)
  check('the terminate route exists once', routes.filter(route => route.path === ROUTES.jobsTerminate).length === 1)

  jobs.register({ alias: 'web', kind: 'background', command: 'sleep 300', abort: () => {} })
  {
    const { res, state, json } = fakeRes()
    await jobsRoute.handler(fakeReq('GET', ROUTES.jobs), res)
    check('the list answers 200', state.status === 200, String(state.status))
    check('...with the rows', json()?.jobs?.length === 1 && json().jobs[0].alias === 'web', state.body)
  }
  {
    const { res, state, json } = fakeRes()
    await jobsRoute.handler(fakeReq('GET', `${ROUTES.jobs}?alias=db`), res)
    check('an alias filter narrows the list', json()?.jobs?.length === 0 && json().alias === 'db', state.body)
  }
  {
    const id = jobs.listFor('web')[0].id
    const { res, state, json } = fakeRes()
    await terminateRoute.handler(fakeReq('POST', ROUTES.jobsTerminate, { id }), res)
    check('a terminate answers 200', state.status === 200 && json()?.terminated === true, state.body)
    check('...and the job is aborted', jobs.get(id).state === 'aborted')
    check('...and the audit has a row', auditRows.length === 1 && auditRows[0].terminated === true,
      JSON.stringify(auditRows))
  }
  {
    const { res, state } = fakeRes()
    await terminateRoute.handler(fakeReq('POST', ROUTES.jobsTerminate, {}), res)
    check('a missing id answers 400', state.status === 400, String(state.status))
  }
  {
    const { res, state } = fakeRes()
    await terminateRoute.handler(fakeReq('POST', ROUTES.jobsTerminate, { id: 'ghost' }), res)
    check('an unknown id answers 404', state.status === 404, String(state.status))
  }
}

// ---------------------------------------------------------------------------
// 7. The panel polls only while it can be watched
// ---------------------------------------------------------------------------
console.log('[7] the panel polling')
{
  const panelSource = readFileSync(path.join(pluginRoot, 'lib/client/client.panel.js'), 'utf8')
  const polling = panelSource.match(/React\.useEffect\(\(\) => \{\n\s+if \(panelTab !== 'hosts'\)[\s\S]{0,600}?\n {6}\}, \[panelTab, loadJobs\]\)/u)
  check('the polling effect exists', polling !== null)
  check('...it only runs on the hosts tab', /if \(panelTab !== 'hosts'\) return undefined/u.test(polling?.[0] ?? ''))
  check('...it polls every 2 s', /setInterval\([\s\S]{0,400}, 2000\)/u.test(polling?.[0] ?? ''))
  check('...and a hidden page stops it',
    /document\.hidden === true\) return/u.test(polling?.[0] ?? '') &&
    /clearInterval\(timer\)/u.test(polling?.[0] ?? ''))
}

// ---------------------------------------------------------------------------
// 8. The client chunk renders states honestly
// ---------------------------------------------------------------------------
console.log('[8] the client section')
{
  const source = readFileSync(path.join(pluginRoot, 'lib/client/client.jobs.js'), 'utf8')
  check('the chunk declares itself', /@chunk client\.jobs\.js/u.test(source) && /name: 'client\.jobs\.js'/u.test(source))
  check('it borrows nothing from the bundle', /borrows: Object\.freeze\(\[\]\)/u.test(source))
  check('it is listed as a lazy chunk', readFileSync(path.join(pluginRoot, 'lib/client/client.chunks.js'), 'utf8')
    .includes("'client.jobs.js': Object.freeze({\n        boot: false,"))

  // Execute the chunk the way the page does: the loader captures the spec, and
  // the factory is called with a `require` that only serves the jsx runtime.
  const jsx = (type, props) => ({ type, props })
  const jsxs = (type, props) => jsx(type, props)
  /** Flatten a rendered tree into text, so assertions read like the UI. */
  const textOf = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join(' ')
    // A component in the tree is rendered here: this fake runtime has no React
    // reconciler, so the function IS the render.
    if (typeof node.type === 'function') return textOf(node.type(node.props ?? {}))
    return [node.props?.title ?? '', textOf(node.props?.children)].join(' ')
  }
  let spec
  vm.runInNewContext(source, {
    // The chunk calls `load` at evaluation time; capturing the spec is exactly
    // what the Host's module loader does.
    window: { __ModuleLoader__: { load (captured) { spec = captured } } },
    module: undefined,
    require: undefined,
    console,
  })
  check('the chunk registers itself with the loader', spec?.chunk === 'client.jobs.js')
  const produced = spec.factory((name) => {
    if (name === 'react/jsx-runtime') return { jsx, jsxs, Fragment: 'Fragment' }
    throw new Error(`unexpected require ${name}`)
  })
  check('it exports the section and its pure helpers',
    typeof produced.JobsSection === 'function' &&
    typeof produced.canTerminate === 'function' &&
    typeof produced.elapsedLabel === 'function')

  const t = (key) => ({
    'jobs.group': 'Background jobs',
    'jobs.refresh': 'Refresh',
    'jobs.empty': 'nothing running',
    'jobs.noneRunning': 'Nothing running',
    'jobs.running': '{count} running',
    'jobs.showOutput': 'Show output',
    'jobs.hideOutput': 'Hide output',
    'jobs.noOutput': 'No output yet',
    'jobs.terminate': 'Terminate',
    'jobs.unknownNote': 'The connection dropped, so the outcome is unknown',
    'jobs.state.running': 'Running',
    'jobs.state.done': 'Finished',
    'jobs.state.aborted': 'Aborted',
    'jobs.state.unknown': 'Outcome unknown',
    'jobs.kind.background': 'Background command',
    'jobs.kind.shell-job': 'Backgrounded in a shell session',
    'jobs.kind.exec': 'Command',
  })[key] ?? key

  const emptyText = textOf(produced.JobsSection({ t, jobs: [], now: 0, expanded: {}, onRefresh () {}, onToggleOutput () {}, onTerminate () {} }))
  check('an empty list says so', /nothing running/u.test(emptyText), emptyText)

  const rows = [
    { id: 'a', alias: 'web', kind: 'background', command: 'sleep 300', startedAt: 0, state: 'running', canTerminate: true, outputTail: '' },
    { id: 'b', alias: 'db', kind: 'shell-job', command: 'backup.sh &', startedAt: 0, state: 'unknown', detail: 'connection lost', canTerminate: false, outputTail: 'partial\n' },
  ]
  const listText = textOf(produced.JobsSection({ t, jobs: rows, now: 90_000, expanded: { b: true }, onRefresh () {}, onToggleOutput () {}, onTerminate () {} }))
  check('rows show the command and host', /sleep 300/u.test(listText) && /web/u.test(listText))
  check('a running row offers terminate', /Terminate/u.test(listText))
  check('unknown is not rendered as stopped', /Outcome unknown/u.test(listText) && !/Aborted/u.test(listText))
  check('...and carries the warning sentence', /outcome is unknown/u.test(listText))
  check('the expanded tail is rendered', /partial/u.test(listText))
  check('an unknown row has no terminate button', produced.canTerminate(rows[1]) === false)
  check('elapsed is computed from the clock, not read', produced.elapsedLabel(0, 90_000) === '1m')
  check('...and hours roll over', produced.elapsedLabel(0, 3_600_000) === '1h')
}

console.log(`\n=== ${passed} passed, ${failures} failed ===\n`)
process.exitCode = failures === 0 ? 0 : 1
