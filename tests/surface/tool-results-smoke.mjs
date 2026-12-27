/**
 * Every tool's RESULT must survive the Host's output-schema enforcement.
 *
 * ## The gap this closes
 *
 * `tool-schemas-smoke.mjs` does two things: it compares each `execute`'s
 * TOP-LEVEL returned keys against the top-level declared ones, and it renders
 * hand-written ideal values. Both leave the same blind spot, twice over:
 *
 *  - a nested field (`events[].seq`, `hosts[].jump`) is invisible to a
 *    top-level key comparison;
 *  - a runtime payload cannot appear in a hand-written value, so the thing that
 *    actually broke — the store's raw rows — was never rendered or validated.
 *
 * So `ssh_workspace_status` shipped with `events[].seq` undeclared and
 * `ssh_workspace_hosts` shipped returning the raw store rows, and the suite
 * stayed green. This file runs the REAL `execute` of every tool that can be
 * given realistic collaborators without a live host, then validates the result
 * against the REAL output schema — including the projection step, because the
 * Host rejects a value that cannot be losslessly projected BEFORE it checks any
 * property.
 *
 * Runs on a bare checkout: the peer stubs are enough, and `DSH_CORE_ROOT` is
 * pointed at the generated stub root by `run.mjs`.
 */

import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createHost } from '../support/plugin-host.mjs'

// `lib/core/peers.js` searches `DSH_PEER_ROOT`; `run.mjs` supplies the root it built
// as `DSH_CORE_ROOT`. Bridge them before the first `lib/` import, because
// `remote-fs.js` resolves its peers at module load. Every peer-consuming suite
// does the same thing for the same reason.
const coreRoot = process.env.DSH_CORE_ROOT
if (coreRoot) process.env.DSH_PEER_ROOT = [coreRoot, process.env.DSH_PEER_ROOT].filter(Boolean).join(path.delimiter)

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const passes = []
const failures = []
function check (name, condition, detail) {
  if (condition) {
    passes.push(name)
    console.log(`  PASS  ${name}`)
  } else {
    failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log(`\n=== tool result conformance (${pluginRoot}) ===\n`)

const { workspaceTools, defineTool, drainProjectionDrops, mapExecDiagnosticPath } = await import(pathToFileURL(path.join(pluginRoot, 'src/surface/tools.js')).href)
const { SshWorkspaceEngine } = await import(pathToFileURL(path.join(pluginRoot, 'src/engine/engine.js')).href)
const { RemoteFileSystem } = await import(pathToFileURL(path.join(pluginRoot, 'src/fs/remote-fs.js')).href)
const { Diagnostics } = await import(pathToFileURL(path.join(pluginRoot, 'src/core/diagnostics.js')).href)
const { CommandAudit } = await import(pathToFileURL(path.join(pluginRoot, 'src/engine/engine.js')).href)
const { ShellManager } = await import(pathToFileURL(path.join(pluginRoot, 'src/surface/shell.js')).href)
const { projectValue, validateValue } = await import(pathToFileURL(path.join(pluginRoot, 'src/core/tool-schema.js')).href)

// ---------------------------------------------------------------------------
// A store whose listing() returns rows with EVERY field the real HostStore
// produces, including the ones no schema used to declare. This is the shape the
// issue's `hosts` failure came from, so it must be exercised as data, not as a
// hand-written literal.
// ---------------------------------------------------------------------------
const storeRows = [
  {
    alias: 'prod-db-01',
    host: '10.0.0.11',
    port: 22,
    user: 'alice',
    auth: 'key',
    keyReady: true,
    source: 'ssh-config',
    tags: [],
    agentForward: false,
    compress: false,
    lastUsedAt: 1_760_000_000_000,
    // The audit rows an ssh-config host carries. `jump` is the other field the
    // issue named; it is built by the engine, not the store, so it is covered
    // separately below where a connection record is available.
    unsupported: [
      { keyword: 'localforward', value: '8080 localhost:80', verdict: 'lost', detail: 'no local tunnel is created' },
    ],
  },
  {
    alias: 'bastion',
    host: 'bastion.example',
    port: 2222,
    user: 'ops',
    auth: 'agent',
    keyReady: true,
    source: 'store',
    description: 'the jump host',
    tags: ['infra', 'shared'],
    agentForward: true,
    compress: true,
  },
]

const store = {
  listing: () => ({ rows: storeRows, skipped: [] }),
  rows: () => storeRows,
  entry: () => undefined,
  entryStore: { disableWorkspace: () => true },
}

const engine = new SshWorkspaceEngine({ store })
// Real rings with content: an EMPTY ring hides exactly the field that broke.
engine.diagnostics = new Diagnostics(10)
engine.diagnostics.record('connect', 'connected to prod-db-01')
engine.diagnostics.record('degraded', 'inotifywait is missing; polling instead')
engine.diagnostics.record('forward', 'opened a forward')
engine.audit = new CommandAudit(10)
engine.audit.record({
  alias: 'prod-db-01',
  command: 'systemctl restart api',
  channel: 'exec',
  durationMs: 42,
  exitCode: 0,
  timedOut: false,
})
engine.audit.record({
  alias: 'bastion',
  command: 'rm -rf /tmp/cache',
  channel: 'shell',
  durationMs: 900,
  exitCode: null,
  timedOut: true,
  outcomeUnknown: true,
  cwd: '/srv/app',
  error: 'the SSH connection dropped before the process reported an exit status',
})

const router = new RemoteFileSystem({ engine })
// Through the real API, not the internal set: `addRoot` canonicalizes and clears
// a stale detach mark, and `disableRoot` is what the unmount tool calls.
router.addRoot('prod-db-01', '/srv/app')
router.disableRoot('ssh://bastion/opt/old')

const forwards = {
  list: () => [{
    id: 'fwd-1',
    alias: 'prod-db-01',
    localHost: '127.0.0.1',
    localPort: 5173,
    remoteHost: '127.0.0.1',
    remotePort: 5173,
    connections: 2,
  }],
  open: async () => ({}),
  close: () => false,
}

const reverseForwards = {
  list: () => [{
    id: 'rwd-1',
    alias: 'bastion',
    localHost: '127.0.0.1',
    localPort: 3000,
    remoteHost: '127.0.0.1',
    remotePort: 41000,
    requestedRemotePort: 41000,
    exposed: false,
    connections: 0,
  }],
}

// A REAL `ShellManager`, with its two maps populated directly. Hand-writing the
// rows instead would defeat the purpose: the defect being guarded against is in
// `ShellManager.list()` itself (`startedIn: start?.cwd`, `undefined` when the
// start record is gone), and a literal in the test cannot reproduce what a
// producer will do. Populating the maps makes `list()` run for real.
const shells = new ShellManager({ engine: { closeShellChannel: () => {} } })
shells.shells.set('prod-db-01\u0000default', { alive: true })
shells.starts.set('prod-db-01\u0000default', { cwd: '/srv/app', reopens: 2 })
// A CLOSED session whose start record is already gone: the legitimate case that
// makes `startedIn` unknowable.
shells.shells.set('bastion\u0000scratch', { alive: false })

const ctx = createHost({ config: {} }).ctx
const tools = workspaceTools(ctx, engine, router, forwards, shells, reverseForwards)

check(
  'all 11 ssh_workspace_* tools declare host: independent',
  tools.length === 11 && tools.every(tool => tool.name.startsWith('ssh_workspace_') && tool.host === 'independent'),
  JSON.stringify(tools.map(tool => [tool.name, tool.host])),
)

// ---------------------------------------------------------------------------
// Run every tool that can be executed here, and check its result.
// ---------------------------------------------------------------------------
const byName = new Map(tools.map(tool => [tool.name, tool]))

/**
 * Execute one tool and assert its result conforms, reporting drops as failures.
 *
 * The important assertion is the FIRST one, and it is not derived from the value
 * the test receives: `lib/surface/tools.js` projects every result before returning it, so
 * re-projecting that value would find zero drops by construction and prove
 * nothing. What the test reads instead is the wrapper's own record of what it
 * had to discard. A field the schema forgot therefore fails here even though the
 * user's call succeeded.
 *
 * @param {string} name - tool name.
 * @param {object} args - its arguments.
 * @param {string} label - what scenario this is, for the assertion names.
 */
async function conforms (name, args, label) {
  const tool = byName.get(name)
  if (tool === undefined) {
    check(`${name} exists`, false)
    return
  }
  // Discard anything a previous scenario left behind, so one tool's drop cannot
  // be reported as another's, and so a drop cannot hide by being drained twice.
  drainProjectionDrops()
  let value
  try {
    value = await tool.execute(args, {})
  } catch (error) {
    check(`${name} ${label}: execute does not throw`, false, error instanceof Error ? error.message : String(error))
    return
  }
  // (1) The observer's view: did the wrapper have to discard anything?
  const recorded = drainProjectionDrops()
  check(`${name} ${label}: nothing had to be projected away`,
    recorded.length === 0,
    recorded.map(entry => `${entry.path} (${entry.reason})`).join('; '))

  const schema = tool.output.schema

  // (2) The Host's first step, replayed on what the wrapper actually returned: it
  // must already be a fixed point. This is a weaker but independent check — it
  // would catch a wrapper that dropped nothing yet handed back a shape the schema
  // still refuses (for example an `undefined` the wrapper never visited).
  const projection = projectValue(schema, value)
  const drops = projection.dropped.map(entry => `${entry.path} (${entry.reason})`)
  check(`${name} ${label}: the returned value is already a fixed point of its schema`, drops.length === 0, drops.join('; '))

  // (3) The Host's second step: every declared property must match.
  const errors = validateValue(schema, projection.value)
  check(`${name} ${label}: projected result satisfies its schema`, errors.length === 0, errors.join('; '))

  // (4) The renderer must survive the projected value, because a throwing render
  // breaks the RESULT rather than the call.
  try {
    const blocks = tool.output.render(args, projection.value)
    check(`${name} ${label}: render() returns content blocks`,
      Array.isArray(blocks) && blocks.length > 0 && blocks.every(block => typeof block.text === 'string'))
  } catch (error) {
    check(`${name} ${label}: render() does not throw`, false, error instanceof Error ? error.message : String(error))
  }
}

console.log('[ssh_workspace_hosts: real store rows]')
await conforms('ssh_workspace_hosts', {}, 'unfiltered')
await conforms('ssh_workspace_hosts', { query: 'bastion' }, 'filtered')

console.log('\n[ssh_workspace_hosts: nothing to show, and something unreadable]')
{
  // An EMPTY listing and a FAILED one are different answers, and both must
  // conform. The unreadable case is the one that carries `skipped`/`storeError`.
  const emptyEngine = new SshWorkspaceEngine({ store: { listing: () => ({ rows: [], skipped: [] }), rows: () => [], entry: () => undefined } })
  const emptyRouter = new RemoteFileSystem({ engine: emptyEngine })
  const emptyTools = workspaceTools({ get: () => undefined, config: {} }, emptyEngine, emptyRouter, forwards, shells, reverseForwards)
  const emptyHosts = emptyTools.find(tool => tool.name === 'ssh_workspace_hosts')
  const value = await emptyHosts.execute({}, {})
  const errors = validateValue(emptyHosts.output.schema, projectValue(emptyHosts.output.schema, value).value)
  check('an empty host list still conforms', errors.length === 0, errors.join('; '))

  const brokenEngine = new SshWorkspaceEngine({ store: {
    listing: () => ({ rows: [], skipped: [{ reason: 'the entry needs a ProxyCommand' }], storeError: 'EACCES' }),
    rows: () => [],
    entry: () => undefined,
  } })
  const brokenTools = workspaceTools({ get: () => undefined, config: {} }, brokenEngine, new RemoteFileSystem({ engine: brokenEngine }), forwards, shells, reverseForwards)
  const brokenHosts = brokenTools.find(tool => tool.name === 'ssh_workspace_hosts')
  const brokenValue = await brokenHosts.execute({}, {})
  const brokenProjection = projectValue(brokenHosts.output.schema, brokenValue)
  check('an unreadable store reports skipped and storeError without dropping them',
    brokenProjection.dropped.length === 0 &&
    brokenValue.skipped?.length === 1 &&
    brokenValue.storeError === 'EACCES',
    JSON.stringify(brokenProjection.dropped))
  const brokenErrors = validateValue(brokenHosts.output.schema, brokenProjection.value)
  check('an unreadable store still conforms', brokenErrors.length === 0, brokenErrors.join('; '))
  emptyEngine.dispose()
  brokenEngine.dispose()
}

console.log('\n[ssh_workspace_status: real ring and pool shapes]')
{
  // The pool record: the issue reported six events, each rejected for `seq`.
  // A ring with entries is therefore mandatory here — an empty one would have
  // passed before the fix and proves nothing.
  engine.pool.set('prod-db-01', { broken: false, inFlight: 0, generation: 2 })
  engine.pool.set('bastion', { broken: true, inFlight: 3, generation: 1 })
}

await conforms('ssh_workspace_status', {}, 'connected and broken hosts')

// The bundle and the diagnosis used to gather the world separately: two
// snapshots moments apart in one reply. One listing call is the observable
// contract; the provenance must describe that same instant.
{
  let listingCalls = 0
  const original = store.listing
  store.listing = () => { listingCalls += 1; return original() }
  const value = await byName.get('ssh_workspace_status').execute({}, {})
  store.listing = original
  check('status gathers the world exactly once', listingCalls === 1, String(listingCalls))
  check('...and carries provenance for the cached sections',
    value.provenance?.capabilities?.kind === 'live' && typeof value.provenance?.connections?.at === 'number',
    JSON.stringify(value.provenance))
  check('...even though both the bundle and the diagnosis rendered it',
    typeof value.supportBundle === 'string' && typeof value.diagnosis?.text === 'string')
}

console.log('\n[ssh_workspace_unmount / enable: failure paths]')
await conforms('ssh_workspace_unmount', { workspacePath: 'ssh://prod-db-01/srv/app' }, 'detach')
await conforms('ssh_workspace_enable', { workspacePath: 'ssh://prod-db-01/srv/app' }, 're-enable')

console.log('\n[a finished background job renders too]')
{
  // `startBackgroundExec` returns a different shape from `engine.exec`, and it
  // is the one path where the schema's `jobId` branch matters.
  const execTool = byName.get('ssh_workspace_exec')
  const errors = validateValue(execTool.output.schema, {
    success: true,
    exitCode: null,
    timedOut: false,
    stdout: '',
    stderr: '',
    truncated: false,
    durationMs: 12,
    jobId: 'bash-abc123',
  })
  check('a background job result conforms', errors.length === 0, errors.join('; '))
}

console.log('\n[a promoted foreground job conforms and renders its promotion]')
{
  const execTool = byName.get('ssh_workspace_exec')
  const promoted = {
    success: true,
    exitCode: null,
    timedOut: false,
    stdout: '',
    stderr: '',
    truncated: false,
    durationMs: 25,
    jobId: 'bash-promoted',
    promoted: true,
  }
  const errors = validateValue(execTool.output.schema, promoted)
  check('a promoted foreground result conforms', errors.length === 0, errors.join('; '))
  const projection = projectValue(execTool.output.schema, promoted)
  check('a promoted result projects without dropping promoted',
    projection.dropped.length === 0 && projection.value.promoted === true,
    JSON.stringify(projection.dropped))
  const renderedText = execTool.output.render({}, projection.value).map(block => block.text).join('\n')
  check('a promoted result render names the job and the promotion',
    renderedText.includes('bash-promoted') && /promoted/i.test(renderedText) && renderedText.includes('job_output'),
    renderedText)
  const background = { ...promoted, jobId: 'job-bg', promoted: undefined }
  const backgroundErrors = validateValue(execTool.output.schema, background)
  check('the promoted field stays optional for background jobs', backgroundErrors.length === 0, backgroundErrors.join('; '))
  const backgroundText = execTool.output.render({}, background).map(block => block.text).join('\n')
  check('an explicit background render does not claim promotion',
    backgroundText.includes('job-bg') && !/promoted/i.test(backgroundText),
    backgroundText)
}

console.log('\n[an undeclared field is caught, not silently shipped]')
{
  // The suites above read the wrapper's drop RECORD. If that record were never
  // written, every "nothing had to be projected away" assertion would pass for
  // the wrong reason. This drives the wrapper with a deliberately mis-declared
  // tool, carrying exactly the two shapes the issue reported: an undeclared key
  // and a key present with `undefined`.
  drainProjectionDrops()
  const drifting = defineTool({
    name: 'test_drift',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { kept: { type: 'string', required: true } } },
      render: (_args, value) => [{ type: 'text', text: String(value.kept) }],
    },
    async execute () {
      return { kept: 'x', surprise: 1, alsoSurprise: undefined }
    },
  })
  const returned = await drifting.execute({}, {})
  check('the wrapper still keeps the call alive', returned.kept === 'x', JSON.stringify(returned))
  check('and discards the undeclared field', returned.surprise === undefined, JSON.stringify(returned))
  const recorded = drainProjectionDrops()
  check('the wrapper RECORDS what it discarded',
    recorded.length === 2 && recorded.every(entry => entry.tool === 'test_drift'),
    JSON.stringify(recorded))
  check('and names the paths, so a failure points at the producer',
    recorded.map(entry => entry.path).sort().join(',') === 'alsoSurprise,surprise',
    JSON.stringify(recorded))
  check('draining empties the record, so one scenario cannot satisfy another',
    drainProjectionDrops().length === 0)
}

console.log('\n[the projection primitives still detect, in isolation]')
{
  // The block above proves the WRAPPER records drops. This one proves the
  // primitives underneath still detect them: if `projectValue` stopped noticing
  // an undeclared key, the wrapper would record nothing and every suite above
  // would pass while silently shipping the original bug.
  const schema = {
    type: 'object',
    additionalProperties: false,
    properties: { a: { type: 'string', required: true } },
  }
  const projection = projectValue(schema, { a: 'x', surprise: 1 })
  check('projectValue reports an undeclared key',
    projection.dropped.length === 1 && projection.dropped[0].path === 'surprise',
    JSON.stringify(projection.dropped))
  check('projectValue drops it', projection.value.surprise === undefined)

  const undefinedProjection = projectValue(schema, { a: undefined })
  check('projectValue reports an undefined value as unreachable in JSON',
    undefinedProjection.dropped.some(entry => entry.reason.includes('undefined')),
    JSON.stringify(undefinedProjection.dropped))

  const nested = validateValue(
    { type: 'object', additionalProperties: false, properties: { rows: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { id: { type: 'integer', required: true } } } } } },
    { rows: [{ id: 1, extra: true }] })
  check('validateValue reports a nested undeclared key',
    nested.some(line => line.includes('rows[0].extra')),
    JSON.stringify(nested))
}

// ---------------------------------------------------------------------------
// FF/30: compiler diagnostics and the diagnostic path mapping boundary
// ---------------------------------------------------------------------------
console.log('\n[mapExecDiagnosticPath: attribution stays inside mounted roots]')
{
  const roots = ['ssh://devbox/srv/app', 'ssh://other/srv/other']
  const base = { alias: 'devbox', roots }
  const mapped = (result, expectedPath, expectedTarget) =>
    result.path === expectedPath && result.openable === true && result.target === expectedTarget
  const unmapped = (result, expectedPath) =>
    result.path === expectedPath && result.openable === false && !('target' in result)

  const inside = mapExecDiagnosticPath('/srv/app/src/a.c', base)
  check('an absolute path inside a mounted root maps to an openable ssh:// target',
    mapped(inside, 'ssh://devbox/srv/app/src/a.c', 'ssh://devbox/srv/app/src/a.c'), JSON.stringify(inside))

  const outside = mapExecDiagnosticPath('/etc/passwd', base)
  check('an absolute path outside mounted roots stays unopenable with no target',
    unmapped(outside, '/etc/passwd'), JSON.stringify(outside))

  const lexical = mapExecDiagnosticPath('/srv/app/src/../ok.c', base)
  check('a .. that stays inside the root still opens',
    mapped(lexical, 'ssh://devbox/srv/app/ok.c', 'ssh://devbox/srv/app/ok.c'),
    JSON.stringify(lexical))
  const escaped = mapExecDiagnosticPath('/srv/app/../../etc/passwd', base)
  check('a .. that escapes the root becomes unopenable',
    unmapped(escaped, '/srv/app/../../etc/passwd'), JSON.stringify(escaped))

  const sshInside = mapExecDiagnosticPath('ssh://devbox/srv/app/src/a.c', base)
  check('an ssh:// spelling inside a root maps to its canonical target',
    mapped(sshInside, 'ssh://devbox/srv/app/src/a.c', 'ssh://devbox/srv/app/src/a.c'), JSON.stringify(sshInside))
  const sshEscaped = mapExecDiagnosticPath('ssh://devbox/srv/app/../../etc/passwd', base)
  check('an ssh:// spelling whose .. escapes the root stays unopenable',
    unmapped(sshEscaped, 'ssh://devbox/srv/app/../../etc/passwd'), JSON.stringify(sshEscaped))
  const crossHost = mapExecDiagnosticPath('ssh://other/srv/other/a.c', base)
  check('a cross-host ssh:// spelling is never guessed openable',
    unmapped(crossHost, 'ssh://other/srv/other/a.c'), JSON.stringify(crossHost))
  const sameHostOutsideRoot = mapExecDiagnosticPath('ssh://devbox/opt/x.c', base)
  check('an ssh:// spelling outside the same host roots is unopenable',
    unmapped(sameHostOutsideRoot, 'ssh://devbox/opt/x.c'), JSON.stringify(sameHostOutsideRoot))
  const malformed = mapExecDiagnosticPath('ssh://devbox', base)
  check('a malformed ssh:// spelling is rejected safely', unmapped(malformed, 'ssh://devbox'), JSON.stringify(malformed))

  const relative = mapExecDiagnosticPath('a.c', { ...base, cwd: '/srv/app/src' })
  check('a relative path resolves against the exec cwd, keeping its raw spelling',
    relative.path === 'a.c' && relative.openable === true && relative.target === 'ssh://devbox/srv/app/src/a.c',
    JSON.stringify(relative))
  const relativeEscape = mapExecDiagnosticPath('../../etc/passwd', { ...base, cwd: '/srv/app/src' })
  check('a relative path escaping the mounted root stays unopenable',
    unmapped(relativeEscape, '../../etc/passwd'), JSON.stringify(relativeEscape))
  const sshCwd = mapExecDiagnosticPath('src/a.c', { ...base, cwd: 'ssh://devbox/srv/app' })
  check('an ssh:// exec cwd on the same host resolves relative paths',
    sshCwd.openable === true && sshCwd.target === 'ssh://devbox/srv/app/src/a.c', JSON.stringify(sshCwd))
  const sessionRelative = mapExecDiagnosticPath('b.c', { alias: 'devbox', roots, sessionCwd: 'ssh://devbox/srv/app' })
  check('the session cwd is the fallback base for relative paths',
    sessionRelative.openable === true && sessionRelative.target === 'ssh://devbox/srv/app/b.c', JSON.stringify(sessionRelative))
  const otherHostCwd = mapExecDiagnosticPath('x.c', { ...base, cwd: 'ssh://other/srv/other' })
  check('an exec cwd on another host is not used as a base',
    unmapped(otherHostCwd, 'x.c'), JSON.stringify(otherHostCwd))
  const noBase = mapExecDiagnosticPath('b.c', base)
  check('a relative path without any cwd base is unopenable', unmapped(noBase, 'b.c'), JSON.stringify(noBase))

  let passthroughSeen = []
  const passthrough = {
    matches (spelling) {
      passthroughSeen.push(spelling)
      return spelling === 'local:C:\\work\\a.c' || spelling === 'C:\\work\\b.c' || spelling === 'C:/src/c.c'
    },
    localSpelling: spelling => spelling.startsWith('local:') ? spelling.slice('local:'.length) : spelling,
  }
  const localCtx = { ...base, passthrough }
  const localScheme = mapExecDiagnosticPath('local:C:\\work\\a.c', localCtx)
  check('a matched local: scheme opens at its local spelling',
    mapped(localScheme, 'C:\\work\\a.c', 'C:\\work\\a.c'), JSON.stringify(localScheme))
  const drive = mapExecDiagnosticPath('C:\\work\\b.c', localCtx)
  check('a matched Windows drive path opens as itself',
    mapped(drive, 'C:\\work\\b.c', 'C:\\work\\b.c'), JSON.stringify(drive))
  const forward = mapExecDiagnosticPath('C:/src/c.c', localCtx)
  check('a forward-slash drive path is checked through the same passthrough',
    forward.openable === true && forward.target === 'C:/src/c.c', JSON.stringify(forward))
  const unlisted = mapExecDiagnosticPath('C:\\work\\unlisted.c', localCtx)
  check('an unmatched local path stays unopenable', unmapped(unlisted, 'C:\\work\\unlisted.c'), JSON.stringify(unlisted))
  const schemeUnlisted = mapExecDiagnosticPath('local:C:\\work\\unlisted.c', localCtx)
  check('an unmatched local: spelling stays unopenable',
    unmapped(schemeUnlisted, 'local:C:\\work\\unlisted.c'), JSON.stringify(schemeUnlisted))
  check('passthrough.matches received the exact spellings', passthroughSeen.includes('local:C:\\work\\a.c') && passthroughSeen.includes('C:\\work\\b.c'),
    JSON.stringify(passthroughSeen))
  const noPassthrough = mapExecDiagnosticPath('C:\\work\\b.c', base)
  check('a drive path without passthrough configured is unopenable',
    unmapped(noPassthrough, 'C:\\work\\b.c'), JSON.stringify(noPassthrough))
  const throwingPassthrough = { matches () { throw new Error('boom') } }
  const thrown = mapExecDiagnosticPath('C:\\work\\b.c', { ...base, passthrough: throwingPassthrough })
  check('a throwing passthrough.matches fails closed',
    unmapped(thrown, 'C:\\work\\b.c'), JSON.stringify(thrown))
  const truthyPassthrough = { matches: () => 'yes' }
  const nonBoolean = mapExecDiagnosticPath('C:\\work\\b.c', { ...base, passthrough: truthyPassthrough })
  check('only a literal true from passthrough.matches opens a local path',
    unmapped(nonBoolean, 'C:\\work\\b.c'), JSON.stringify(nonBoolean))

  let localChecks = 0
  const alwaysLocal = { matches: () => { localChecks += 1; return true }, localSpelling: s => s }
  const absoluteOutside = mapExecDiagnosticPath('/etc/passwd', { ...base, passthrough: alwaysLocal })
  check('an absolute POSIX path is judged as remote, never as local passthrough',
    unmapped(absoluteOutside, '/etc/passwd') && localChecks === 0, `${JSON.stringify(absoluteOutside)} checks=${localChecks}`)

  const junkRoots = mapExecDiagnosticPath('/srv/app/x.c', { alias: 'devbox', roots: ['not-a-remote', 'ssh://bad', 'ssh://devbox/srv/app'] })
  check('malformed root entries are skipped rather than doing harm',
    junkRoots.openable === true && junkRoots.target === 'ssh://devbox/srv/app/x.c', JSON.stringify(junkRoots))
  const noRoots = mapExecDiagnosticPath('/srv/app/x.c', { alias: 'devbox', roots: 'nope' })
  check('a non-array roots value attributes nothing', unmapped(noRoots, '/srv/app/x.c'), JSON.stringify(noRoots))
  const empty = mapExecDiagnosticPath('', base)
  check('an empty path is unopenable and has no target', unmapped(empty, ''), JSON.stringify(empty))
}

console.log('\n[ssh_workspace_exec: diagnostics round-trip through execute and schema]')
{
  const roots = ['ssh://devbox/srv/app']
  let execResult = {
    success: false,
    exitCode: 1,
    timedOut: false,
    stdout: '[1/2] Building\n',
    stderr: [
      "src/main.c:12:5: error: 'x' undeclared",
      "/home/dev/my proj/a.c:7: warning: unused variable 'y' [-Wunused-variable]",
      'C:\\work\\local.c:2:1: error: local passthrough',
      'src/util.c:3:1: note: declared here',
    ].join('\n'),
    truncated: false,
    durationMs: 7,
  }
  let execCalls = 0
  const stubEngine = {
    audit: { record () {} },
    assertNotDisabled () {},
    async exec () {
      execCalls += 1
      return execResult
    },
  }
  const passthrough = {
    matches: spelling => spelling.startsWith('C:\\'),
    localSpelling: spelling => spelling,
  }
  const stubRouter = { listRoots: () => roots, passthrough }
  const workingDirectory = { get: () => 'ssh://devbox/srv/app' }
  const stubCtx = {
    config: {},
    get: name => (name === 'workingDirectory' ? workingDirectory : undefined),
  }
  const stubTools = workspaceTools(stubCtx, stubEngine, stubRouter, { list: () => [] }, { list: () => [] })
  const execTool = stubTools.find(tool => tool.name === 'ssh_workspace_exec')
  const exec = { agent: { session: { id: 'sess-1', header: { cwd: 'ssh://devbox/srv/app' } } } }

  drainProjectionDrops()
  const value = await execTool.execute({ alias: 'devbox', command: 'make', cwd: '/srv/app' }, exec)
  check('execTool returned without throwing', value?.success === false && value.exitCode === 1, JSON.stringify(value?.error))
  const drops = drainProjectionDrops()
  check('diagnostics projection drops nothing', drops.length === 0, JSON.stringify(drops))
  check('the compiler output becomes four diagnostics',
    Array.isArray(value.diagnostics) && value.diagnostics.length === 4,
    JSON.stringify(value.diagnostics))
  const [first, second, third, fourth] = value.diagnostics ?? []
  check('a relative gcc diagnostic maps into the mounted root',
    first?.path === 'src/main.c' && first.line === 12 && first.col === 5 && first.severity === 'error' &&
      first.openable === true && first.target === 'ssh://devbox/srv/app/src/main.c',
    JSON.stringify(first))
  check('an out-of-root absolute diagnostic keeps its text without a target',
    second?.path === '/home/dev/my proj/a.c' && second.line === 7 && second.severity === 'warning' &&
      second.code === '-Wunused-variable' && second.openable === false && !('target' in (second ?? {})),
    JSON.stringify(second))
  check('a passthrough-approved local diagnostic opens at its local path',
    third?.path === 'C:\\work\\local.c' && third.openable === true && third.target === 'C:\\work\\local.c',
    JSON.stringify(third))
  check('a note diagnostic maps too',
    fourth?.path === 'src/util.c' && fourth.line === 3 && fourth.severity === 'note' &&
      fourth.openable === true && fourth.target === 'ssh://devbox/srv/app/src/util.c',
    JSON.stringify(fourth))

  const schema = execTool.output.schema
  const projection = projectValue(schema, value)
  check('the returned value is already a fixed point of the output schema',
    projection.dropped.length === 0, JSON.stringify(projection.dropped))
  const schemaErrors = validateValue(schema, projection.value)
  check('the diagnostics-bearing result satisfies the output schema',
    schemaErrors.length === 0, schemaErrors.join('; '))
  check('diagnostics is declared as an optional schema property',
    schema.properties?.diagnostics?.type === 'array' &&
      !schema.required?.includes('diagnostics') &&
      schema.properties.diagnostics.required !== true)

  const rendered = execTool.output.render({}, projection.value)
  const renderedText = rendered.map(block => block.text).join('\n')
  check('render() stays a plain text block list',
    Array.isArray(rendered) && rendered.every(block => block.type === 'text' && typeof block.text === 'string'),
    JSON.stringify(rendered))
  check('render() appends a diagnostic list with targets and raw paths',
    renderedText.includes('diagnostics (4):') &&
      renderedText.includes('- [error] ssh://devbox/srv/app/src/main.c:12:5 \'x\' undeclared') &&
      renderedText.includes('- [warning] /home/dev/my proj/a.c:7 unused variable') &&
      renderedText.includes('- [error] C:\\work\\local.c:2:1 local passthrough'),
    renderedText)
  check('render() does not fabricate markdown links', !renderedText.includes(']('), renderedText)

  execResult = {
    success: true,
    exitCode: 0,
    timedOut: false,
    stdout: '12:30:00 build ok\nsrc/foo.c:12: unused\n',
    stderr: '',
    truncated: false,
    durationMs: 3,
  }
  const clean = await execTool.execute({ alias: 'devbox', command: 'true' }, exec)
  check('ordinary output returns diagnostics: []',
    Array.isArray(clean.diagnostics) && clean.diagnostics.length === 0,
    JSON.stringify(clean.diagnostics))
  const cleanText = execTool.output.render({}, clean).map(block => block.text).join('\n')
  check('render() leaves a diagnostic-free result unchanged',
    cleanText.includes('[exit code: 0]') && cleanText.includes('stdout:\n12:30:00 build ok') && !cleanText.includes('diagnostics ('),
    cleanText)

  const unfilled = {
    success: false,
    exitCode: null,
    timedOut: false,
    stdout: '',
    stderr: '',
    truncated: false,
    durationMs: 0,
    error: 'refused',
  }
  check('a refusal result without diagnostics satisfies the schema',
    validateValue(schema, unfilled).length === 0, validateValue(schema, unfilled).join('; '))
  const job = {
    success: true,
    exitCode: null,
    timedOut: false,
    stdout: '',
    stderr: '',
    truncated: false,
    durationMs: 12,
    jobId: 'job-1',
    promoted: true,
  }
  check('a background job result without diagnostics satisfies the schema',
    validateValue(schema, job).length === 0, validateValue(schema, job).join('; '))
  const jobText = execTool.output.render({}, job).map(block => block.text).join('\n')
  check('a background job render still names the job', jobText.includes('job-1') && jobText.includes('job_output'), jobText)

  // The read-only refusal path returns before engine.exec, so its result has no
  // diagnostics key at all and must still pass schema validation.
  let refusedExecCalls = 0
  const refusedEngine = {
    audit: { record () {} },
    assertNotDisabled () {},
    async exec () { refusedExecCalls += 1; return execResult },
  }
  const readOnlyCtx = {
    config: {},
    get: name => {
      if (name === 'sandboxPolicy') return { resolve: () => ({ mode: 'read-only' }) }
      return undefined
    },
  }
  const refusedTools = workspaceTools(readOnlyCtx, refusedEngine, stubRouter, { list: () => [] }, { list: () => [] })
  const refusedTool = refusedTools.find(tool => tool.name === 'ssh_workspace_exec')
  const refusal = await refusedTool.execute({ alias: 'devbox', command: 'make' }, exec)
  check('a read-only session refusal runs nothing and carries no diagnostics',
    refusal.success === false && refusedExecCalls === 0 && !('diagnostics' in refusal),
    JSON.stringify(refusal))
  check('the refusal result still satisfies the output schema',
    validateValue(refusedTool.output.schema, refusal).length === 0,
    validateValue(refusedTool.output.schema, refusal).join('; '))
  const refusalText = refusedTool.output.render({}, refusal).map(block => block.text).join('\n')
  check('a refusal renders its error text',
    refusalText.includes('cannot run a remote command') && refusalText.includes('read-only') && !refusalText.includes('diagnostics ('),
    refusalText)
}

engine.dispose()
console.log(`\n=== ${passes.length} passed, ${failures.length} failed ===`)
if (failures.length > 0) {
  console.log('\nfailures:')
  for (const failure of failures) console.log(`  - ${failure}`)
}
process.exit(failures.length === 0 ? 0 : 1)
