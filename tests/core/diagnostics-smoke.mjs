/**
 * The bounded event log behind the status surfaces.
 *
 * Two properties matter and neither is obvious from reading the class:
 *
 *  - **bounded**: a session left open for days reconnects many times, and a log
 *    that grows per event is a slow leak in the Host process. The oldest
 *    entries must fall off, and the NEWEST must survive — an off-by-one that
 *    dropped the newest would hide the event that just happened.
 *  - **infallible**: every call site is already inside a failure path, so a
 *    record that could throw would turn "connection dropped" into "connection
 *    dropped and the diagnostic threw".
 *
 * The suite also pins the reason this module exists at all: `ctx.logger.debug`
 * is not observable in this Host, so removing this log in favour of a `debug()`
 * call would remove the only reachable history rather than relocate it.
 *
 * Run: node tests/core/diagnostics-smoke.mjs
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const { Diagnostics, CAPACITY, KINDS, SCHEMA_VERSION } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'core', 'diagnostics.js')).href)
const { parseCompilerDiagnostics, redactDiagnosticMessage } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'core', 'compiler-diagnostics.js')).href)

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== diagnostics smoke ===\n')

// ------------------------------------------------------------- basic recording
console.log('[entries are recorded and read back]')

const log = new Diagnostics()
check('a fresh log is empty', log.list().length === 0, JSON.stringify(log.list()))

log.record(KINDS.connect, 'connected to user@host:22', { alias: 'box' })
check('one entry after one record', log.list().length === 1, String(log.list().length))

const [entry] = log.list()
check('the entry carries its kind', entry.kind === 'connect', entry.kind)
check('the entry carries its message', entry.message === 'connected to user@host:22', entry.message)
check('the entry carries the alias when given one', entry.alias === 'box', String(entry.alias))
check('the entry carries a millisecond timestamp', Number.isInteger(entry.at) && entry.at > 0, String(entry.at))

log.record(KINDS.connect, 'no alias here')
check('an entry without an alias omits the field entirely', log.list()[1].alias === undefined, String(log.list()[1].alias))

// ---------------------------------------------------------------- bounded size
console.log('\n[bounded: the newest survive, the oldest fall off]')

const small = new Diagnostics(3)
for (const n of [1, 2, 3, 4, 5]) small.record(KINDS.connect, `event ${n}`)
const kept = small.list()
check('capacity is honoured', kept.length === 3, String(kept.length))
check('the oldest entries are the ones dropped', kept[0].message === 'event 3', kept[0].message)
check('the newest entry is retained', kept[kept.length - 1].message === 'event 5', kept[kept.length - 1].message)
check(
  'a log of exactly capacity does not drop anything',
  (() => {
    const exact = new Diagnostics(2)
    exact.record(KINDS.connect, 'a')
    exact.record(KINDS.connect, 'b')
    return exact.list().length === 2 && exact.list()[0].message === 'a'
  })()
)
check('the default capacity is a positive integer', Number.isInteger(CAPACITY) && CAPACITY > 0, String(CAPACITY))

// ------------------------------------------------------------------- read API
console.log('\n[reading cannot corrupt the log]')

const guard = new Diagnostics()
guard.record(KINDS.connect, 'original')
const copy = guard.list()
copy[0].message = 'mutated by caller'
check('list() hands out copies, so a caller cannot rewrite history', guard.list()[0].message === 'original', guard.list()[0].message)
check('list(limit) keeps the newest N', (() => {
  const tail = new Diagnostics()
  for (const n of [1, 2, 3, 4]) tail.record(KINDS.connect, `e${n}`)
  const lastTwo = tail.list(2)
  return lastTwo.length === 2 && lastTwo[0].message === 'e3' && lastTwo[1].message === 'e4'
})())
check('clear() empties the log', (() => { guard.clear(); return guard.list().length === 0 })())

// ------------------------------------------------------------------ infallible
console.log('\n[recording never throws]')

check('an unusable message argument does not throw', (() => {
  const risky = new Diagnostics()
  const circular = {}
  circular.self = circular
  try {
    risky.record(KINDS.connect, circular)
    risky.record(KINDS.connect, Symbol('weird'))
    risky.record(undefined, undefined, { alias: 42 })
    return true
  } catch { return false }
})())
check('a bad capacity falls back to a usable log', (() => {
  for (const bad of [0, -5, 1.5, 'nope', null, undefined]) {
    const log = new Diagnostics(bad)
    if (!(Number.isInteger(log.capacity) && log.capacity > 0)) return false
  }
  return true
})())

// ------------------------------------------------------------------- the kinds
console.log('\n[the kind vocabulary is closed]')

check('every advertised kind is a non-empty string', Object.values(KINDS).every(kind => typeof kind === 'string' && kind !== ''))
check(
  'the kinds cover connecting, dropping, degrading and forwarding',
  ['connect', 'disconnect', 'reconnect', 'degraded', 'forward'].every(kind => Object.values(KINDS).includes(kind)),
  JSON.stringify(Object.values(KINDS))
)
check(
  'an upstream workaround verdict is its own kind, not squeezed into `degraded`',
  KINDS.upstream === 'upstream', String(KINDS.upstream)
)
// The mirror of the assert above, and the same reason: a seam that failed to
// install is a disabled feature, not an "it degraded" — a reader that greps
// `degraded` for capability loss must not find connection noise mixed in.
check(
  'a host seam verdict is its own kind, not squeezed into `degraded`',
  KINDS.seam === 'seam', String(KINDS.seam)
)

// --------------------------------------------- why a debug() call is not enough
console.log('\n[the Host drops logger.debug, so this log is the reachable one]')

// Guard the reasoning, not the mechanism: if a future Host starts exporting
// debug, this assertion telling us to reconsider is better than silently
// keeping a redundant surface. It is pinned against the SOURCE of the engine,
// which must record through this module rather than assert observability.
const engineSource = readFileSync(path.join(pluginRoot, 'src', 'engine', 'engine.js'), 'utf8')
check(
  'the engine records connection events into this log',
  // Whitespace-tolerant on purpose: the call is wrapped across lines, and this
  // assertion is about the fact being recorded, not about how it is laid out.
  /diagnostics\.record\(\s*KINDS\.connect/u.test(engineSource)
)
check(
  'the engine does not rely on logger.debug for connection events',
  !/logger\?\.debug\?\.\([^)]*connected/.test(engineSource)
)
// Every kind in the vocabulary must have a real producer, or the constant is
// advertising an event that never happens.
check(
  'every kind in the vocabulary is actually recorded somewhere',
  (() => {
    const sources = ['engine/engine.js', 'fs/remote-fs.js', 'forward/forward.js', 'surface/ownership.js', 'surface/remote-skills.js', 'routes/text.js']
      .map(file => readFileSync(path.join(pluginRoot, 'src', file), 'utf8'))
      .join('\n')
    return Object.entries(KINDS).every(([name]) => new RegExp(`KINDS\\.${name}\\b`).test(sources))
  })()
)

// -------------------------------------- the upstream verdict reaches a surface
// The whole reason `KINDS.upstream` exists: `patch-projection.js` used to report
// its verdict with `logger.info`, which in this Host lands in a ring buffer
// nothing reads. Asserting the module's return value alone would NOT catch that
// regression coming back — the value was always correct, it just went nowhere.
// So this drives the real engine and the real status feed end to end.
console.log('\n[an obsolete workaround reaches the status surfaces]')

{
  const { SshWorkspaceEngine } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'engine', 'engine.js')).href)
  const engine = new SshWorkspaceEngine({})

  check('a fresh engine reports no workaround verdicts', engine.upstreamWorkarounds.length === 0)

  engine.noteUpstreamWorkaround('UPSTREAM-9-test-fixed', { probe: 'fixed', detail: 'the Host schema accepts it' })
  check('a fixed verdict is retained on the engine', engine.upstreamWorkarounds.length === 1)
  check('...with its id, probe and detail intact',
    engine.upstreamWorkarounds[0].id === 'UPSTREAM-9-test-fixed' &&
    engine.upstreamWorkarounds[0].probe === 'fixed' &&
    engine.upstreamWorkarounds[0].detail === 'the Host schema accepts it')
  check('...and is recorded as an event, so it is visible chronologically too',
    engine.diagnostics.list().some(entry => entry.kind === 'upstream' && /UPSTREAM-9-test-fixed/u.test(entry.message)),
    JSON.stringify(engine.diagnostics.list()))
  check('...and the event says DELETE, not merely "changed"',
    /delete/u.test(engine.diagnostics.list().find(entry => entry.kind === 'upstream')?.message ?? ''))

  engine.noteUpstreamWorkaround('UPSTREAM-8-test-unprobeable', { probe: 'unprobeable', detail: 'registrations is not a Map' })
  check('an unprobeable verdict is retained and warned about, not swallowed',
    engine.upstreamWorkarounds.some(entry => entry.id === 'UPSTREAM-8-test-unprobeable' && entry.probe === 'unprobeable') &&
    engine.diagnostics.list().some(entry => /cannot judge/u.test(entry.message)),
    JSON.stringify(engine.diagnostics.list().map(entry => entry.message)))

  const before = engine.diagnostics.list().length
  engine.noteUpstreamWorkaround('UPSTREAM-7-test-broken', { probe: 'broken', detail: 'still rejects ssh://' })
  engine.noteUpstreamWorkaround('UPSTREAM-7-test-pending', { probe: 'pending', detail: 'not registered yet' })
  check('the normal states are retained but do NOT flood the bounded log',
    engine.upstreamWorkarounds.length === 4 && engine.diagnostics.list().length === before,
    `${engine.diagnostics.list().length} events, ${engine.upstreamWorkarounds.length} verdicts`)
  check('a verdict never carries a log-only shape (no functions, no undefined)',
    engine.upstreamWorkarounds.every(entry =>
      typeof entry.id === 'string' && typeof entry.probe === 'string' &&
      typeof entry.detail === 'string' && Number.isInteger(entry.at)))

  engine.dispose()
}

// The status tool must SERVE the field, not just compute it. Asserted against
// source because the tool needs a live ctx.fs to construct; the shape check
// above already proved the engine side of the join.
{
  const toolsSource = readFileSync(path.join(pluginRoot, 'src', 'surface', 'tools.js'), 'utf8')
  const renderSource = readFileSync(path.join(pluginRoot, 'src', 'surface', 'status.js'), 'utf8')
  const routesSource = readFileSync(path.join(pluginRoot, 'src', 'routes', 'routes.js'), 'utf8')
  check('ssh_workspace_status returns the verdicts', /upstreamWorkarounds: \(engine\.upstreamWorkarounds/u.test(toolsSource))
  check('the panel status route returns them too', /upstreamWorkarounds: engine\.upstreamWorkarounds/u.test(routesSource))
  check('the status tool surfaces an obsolete patch in its rendered text', /OBSOLETE/u.test(renderSource))
  check('...and the unprobeable state as well',
    /workaround\.probe === 'unprobeable'/u.test(renderSource), 'no unprobeable branch in the renderer')

  // The join itself: a verdict computed but never handed to the engine is
  // exactly the regression this whole change exists to prevent (it was
  // `logger.info` before). Nothing below the wiring would notice it going away.
  const indexSource = readFileSync(path.join(pluginRoot, 'src', 'index.js'), 'utf8')
  check('src/index.js hands the projection verdict to the engine',
    /engine\.noteUpstreamWorkaround\(installed\.id/u.test(indexSource),
    'installProjectionRelaxation() returns probe/detail but nothing records them')
}

// ------------------------------------- a seam that did not install reaches the user
//
// The mirror image of the block above, and the reason it is its own KIND: "our
// patch is obsolete, delete it" is good news with a cleanup task, while "our
// wrapper never installed" is a documented feature that is silently gone. The
// three states also have to stay distinguishable — `absent` is the ordinary
// startup of a composition that does not mount the service, and calling that a
// failure would put the status dot red on a correct deployment.
console.log('\n[a seam that did not install is reported, an absent one is not]')

{
  const { SshWorkspaceEngine } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'engine', 'engine.js')).href)
  const { diagnose } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'report', 'report.js')).href)
  const engine = new SshWorkspaceEngine({})

  check('a fresh engine reports no seam verdicts', engine.seams.length === 0)

  engine.noteSeam('PATCH-sandbox', 'installed')
  check('an installed seam is retained', engine.seams.length === 1 && engine.seams[0].state === 'installed')
  check('...without an event, because a working takeover is not news',
    engine.diagnostics.list().length === 0, JSON.stringify(engine.diagnostics.list()))

  engine.noteSeam('PATCH-ptc', 'absent', 'ctx.ptcRuntime is not mounted')
  check('an absent seam is retained as its own state, not folded into failure',
    engine.seams.some(entry => entry.id === 'PATCH-ptc' && entry.state === 'absent'))
  check('...and is NOT warned about: a composition without that service is correct',
    engine.diagnostics.list().length === 0, JSON.stringify(engine.diagnostics.list()))

  engine.noteSeam('PATCH-terminal', 'failed', 'the mounted ctx.subprocess service has no spawnTerminal() to wrap')
  check('a failed seam records a `seam` event, so it is visible chronologically',
    engine.diagnostics.list().some(entry => entry.kind === 'seam' && /PATCH-terminal/u.test(entry.message)),
    JSON.stringify(engine.diagnostics.list()))
  check('...and the event carries the reason, not just the id',
    /no spawnTerminal\(\)/u.test(engine.diagnostics.list().find(entry => entry.kind === 'seam')?.message ?? ''))

  const report = diagnose({ pluginVersion: '1', seams: engine.seams })
  check('the diagnosis turns a failed seam into an ERROR finding',
    report.findings.some(finding => finding.id === 'seam:PATCH-terminal' && finding.state === 'error'),
    JSON.stringify(report.findings))
  check('...and does not count `absent` or `installed` as problems',
    report.findings.filter(finding => String(finding.id).startsWith('seam:')).length === 1,
    JSON.stringify(report.findings))
  check('the finding says the feature is disabled, not merely that a patch is stale',
    /disabled/u.test(report.findings.find(finding => String(finding.id).startsWith('seam:'))?.detail ?? ''))

  engine.dispose()
}

// Again served, not just computed: the tool and the route have to hand the table
// over, or a reader sees the same quiet startup for a clean deployment and for a
// wrapper that never installed.
{
  const toolsSource = readFileSync(path.join(pluginRoot, 'src', 'surface', 'tools.js'), 'utf8')
  const renderSource = readFileSync(path.join(pluginRoot, 'src', 'surface', 'status.js'), 'utf8')
  const routesSource = readFileSync(path.join(pluginRoot, 'src', 'routes', 'routes.js'), 'utf8')
  const bundleSource = readFileSync(path.join(pluginRoot, 'src', 'report', 'report.js'), 'utf8')
  const indexSource = readFileSync(path.join(pluginRoot, 'src', 'index.js'), 'utf8')
  check('ssh_workspace_status returns the seam table', /seams: \(engine\.seams/u.test(toolsSource))
  check('the panel status route returns it too', /seams: engine\.seams/u.test(routesSource))
  check('the diagnostic report has a section for it', /## host seams/u.test(bundleSource))
  check('the status text spells out a failed seam', /SEAM NOT INSTALLED/u.test(renderSource))
  // The install sites must go through the recorder, or the table stays empty on
  // every real startup — the exact failure this table exists to catch.
  check('every patch install site records its verdict',
    ['PATCH-fs', 'PATCH-sandbox', 'PATCH-shell', 'PATCH-subprocess', 'PATCH-ptc', 'PATCH-terminal', 'PATCH-shell-discovery']
      .every(id => new RegExp(`'${id}',`, 'u').test(indexSource)),
    'an install site bypasses installSeam()')
}


console.log('\n[seq and the shareable report]')

// An outage is read as a sequence, and the ring drops its oldest entries. A
// position-in-array is therefore useless for ordering: the numbers must keep
// increasing across evictions.
{
  const log = new Diagnostics(3)
  for (let index = 0; index < 6; index += 1) log.record(KINDS.connect, `event ${index}`)
  const kept = log.list()
  check('the ring keeps only its capacity', kept.length === 3, String(kept.length))
  check('seq keeps increasing after eviction',
    kept.map(entry => entry.seq).join(',') === '4,5,6', JSON.stringify(kept.map(entry => entry.seq)))
  check('the newest entry has the highest seq',
    kept.at(-1).seq === 6, String(kept.at(-1).seq))
  check('a gap is visible: the report says how many were recorded',
    log.exportText().includes('entries: 3 of 6 recorded'), log.exportText().split('\n')[1])
}

console.log('\n[a shared report must not leak secrets]')

{
  const log = new Diagnostics(10)
  log.record(KINDS.degraded, 'could not read /home/alice/.ssh/id_ed25519')
  log.record(KINDS.connect, 'password=hunter2 rejected')
  log.record(KINDS.connect, 'could not write /Users/alice/project')
  log.record(KINDS.connect, 'ok', { alias: 'alice-laptop' })
  const text = log.exportText()

  check('the report names its schema version', text.includes(`schemaVersion: ${SCHEMA_VERSION}`), text.split('\n')[0])
  check('the local username is masked', !text.includes('alice/.ssh'), text)
  check('the private key path is masked', !/id_ed25519/u.test(text), text)
  check('a password value is masked', !text.includes('hunter2'), text)
  // "alice-laptop" → "al***p": enough to correlate two events from the same
  // host, not enough to identify the machine.
  check('the alias is shortened, not dropped',
    /al\*\*\*p/u.test(text), text)
  check('the redaction is on by default', !text.includes('hunter2') && text.includes('<redacted>'), text)
}

console.log('\n[the report is plain text, not a serialised object]')

{
  const log = new Diagnostics(5)
  log.record(KINDS.connect, 'connected to box.example:22')
  const text = log.exportText()
  check('the report has no JSON braces', !text.trimStart().startsWith('{') && !text.includes('":'), text)
  check('every event is numbered', text.includes('#1'), text)
  check('the timestamp is ISO, so two machines can be compared',
    /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/u.test(text), text)
}

// ------------------------------------------------------- compiler diagnostics
console.log('\n[compiler diagnostics: GCC/Clang colon formats]')

{
  const parsed = parseCompilerDiagnostics([
    "src/main.c:12:5: error: 'x' undeclared",
    "/home/dev/my proj/a.c:7: warning: unused variable 'y' [-Wunused-variable]",
    'C:\\work\\main.cpp:3:9: warning: conversion from double to int [-Wconversion]',
    'src/fatal.c:1:2: fatal error: missing.h: No such file or directory',
    'src/note.c:9:1: note: declared here',
    'src/nocol.c:9: error: boom without a column',
    'src/remark.c:4:3: remark: something informational',
    'src/plain.c:4:3: info: informational text',
    'ssh://devbox/srv/app/a.c:5:6: error: remote failure',
    '   src/lead.c:1:1: error: indented output',
  ].join('\n'))

  check('gcc/clang: every diagnostic is parsed', parsed.diagnostics.length === 10, String(parsed.diagnostics.length))
  check('gcc/clang: plain output is not unparsed noise', parsed.unparsed.length === 0, JSON.stringify(parsed.unparsed))
  const [main, spaced, windows, fatal, note, nocol, remark, info, remote, lead] = parsed.diagnostics
  check('gcc/clang: path, line and column are extracted',
    main.path === 'src/main.c' && main.line === 12 && main.col === 5,
    JSON.stringify(main))
  check('gcc/clang: message is extracted', main.message === "'x' undeclared", main.message)
  check('gcc/clang: severity is normalized', main.severity === 'error' && main.openable === false, JSON.stringify(main))
  check('a diagnostic without a -W option omits the code key', !('code' in main), JSON.stringify(main))
  check('an unopenable diagnostic omits the target key', !('target' in main), JSON.stringify(main))
  check('a path with spaces stays intact', spaced.path === '/home/dev/my proj/a.c', spaced.path)
  check('a no-column diagnostic omits the col key', !('col' in spaced) && spaced.line === 7, JSON.stringify(spaced))
  check('a trailing -W option becomes the code', spaced.code === '-Wunused-variable', String(spaced.code))
  check('a Windows drive path is preserved', windows.path === 'C:\\work\\main.cpp' && windows.col === 9 && windows.code === '-Wconversion', JSON.stringify(windows))
  check('fatal error is normalized to error severity', fatal.severity === 'error' && fatal.message === 'missing.h: No such file or directory', JSON.stringify(fatal))
  check('note severity is preserved', note.severity === 'note', note.severity)
  check('a line-only diagnostic has no col key', nocol.path === 'src/nocol.c' && nocol.line === 9 && !('col' in nocol), JSON.stringify(nocol))
  check('remark maps onto the info vocabulary', remark.severity === 'info', remark.severity)
  check('info severity is preserved', info.severity === 'info', info.severity)
  check('an ssh:// path stays in the raw path', remote.path === 'ssh://devbox/srv/app/a.c' && remote.line === 5 && remote.col === 6, JSON.stringify(remote))
  check('leading whitespace is tolerated', lead.path === 'src/lead.c' && lead.line === 1, JSON.stringify(lead))
}

console.log('\n[compiler diagnostics: ANSI, CRLF and tsc formats]')
{
  const ansi = parseCompilerDiagnostics('\u001b[01msrc/ansi.c:2:3: error: bad\u001b[0m\r\nsrc/crlf.c:4: warning: careful\r\n')
  check('ANSI escapes and CRLF are stripped', ansi.diagnostics.length === 2, String(ansi.diagnostics.length))
  check('the ANSI-wrapped diagnostic keeps its path and message',
    ansi.diagnostics[0].path === 'src/ansi.c' && ansi.diagnostics[0].message === 'bad',
    JSON.stringify(ansi.diagnostics[0]))
  check('the CRLF diagnostic keeps its path and line',
    ansi.diagnostics[1].path === 'src/crlf.c' && ansi.diagnostics[1].line === 4 && ansi.diagnostics[1].severity === 'warning',
    JSON.stringify(ansi.diagnostics[1]))

  const tsc = parseCompilerDiagnostics([
    "src/app.ts(12,5): error TS2345: Argument of type 'string' is not assignable.",
    'src/app.ts:12:5 - error TS2345: Argument of type string',
    'src/app.ts(20,1): warning TS6133: declared but never read',
    'src/app.ts:30:2 - note TS1005: something to note',
  ].join('\n'))
  check('tsc: pretty and non-pretty diagnostics are parsed', tsc.diagnostics.length === 4, String(tsc.diagnostics.length))
  const [pretty, plain, warning, tscNote] = tsc.diagnostics
  check('tsc pretty form: path, line, col, severity and code',
    pretty.path === 'src/app.ts' && pretty.line === 12 && pretty.col === 5 && pretty.severity === 'error' && pretty.code === 'TS2345',
    JSON.stringify(pretty))
  check('tsc pretty form: message excludes the code prefix', pretty.message === "Argument of type 'string' is not assignable.", pretty.message)
  check('tsc non-pretty form: path, line, col, severity and code',
    plain.path === 'src/app.ts' && plain.line === 12 && plain.col === 5 && plain.severity === 'error' && plain.code === 'TS2345',
    JSON.stringify(plain))
  check('tsc warning keeps its severity and code', warning.severity === 'warning' && warning.code === 'TS6133', JSON.stringify(warning))
  check('tsc note keeps its severity', tscNote.severity === 'note' && tscNote.code === 'TS1005', JSON.stringify(tscNote))
}

console.log('\n[compiler diagnostics: conservatism and invalid candidates]')
{
  const noisy = parseCompilerDiagnostics([
    '2024-01-02 12:00:00 build started',
    'src/foo.c:12: unused',
    'foo:12',
    'error: something failed without a location',
    '[1/2] Linking C executable main',
  ].join('\n'))
  check('ordinary log lines produce no diagnostics', noisy.diagnostics.length === 0, JSON.stringify(noisy.diagnostics))
  check('ordinary log lines do not fill unparsed', noisy.unparsed.length === 0, JSON.stringify(noisy.unparsed))

  const invalid = parseCompilerDiagnostics('src/a.c:0:3: error: zero line\nsrc/b.c:2:-1: error: negative col\nsrc/c.c:3:1: error: ok\n')
  check('an invalid line/col is rejected, valid neighbors survive',
    invalid.diagnostics.length === 1 && invalid.diagnostics[0].path === 'src/c.c',
    JSON.stringify(invalid.diagnostics))
  check('rejected candidates land in unparsed',
    invalid.unparsed.length === 2 && invalid.unparsed[0].includes('src/a.c:0:3') && invalid.unparsed[1].includes('src/b.c:2:-1'),
    JSON.stringify(invalid.unparsed))

  const many = Array.from({ length: 30 }, (_entry, index) => `src/f${index}.c:${index + 1}:1: error: e${index}`).join('\n')
  const capped = parseCompilerDiagnostics(many, { maxDiagnostics: 2 })
  check('maxDiagnostics caps the diagnostics array', capped.diagnostics.length === 2, String(capped.diagnostics.length))
  check('maxDiagnostics keeps the first entries', capped.diagnostics[0].path === 'src/f0.c' && capped.diagnostics[1].path === 'src/f1.c', JSON.stringify(capped.diagnostics))
  check('over-budget diagnostic-like lines go to unparsed, bounded at 20',
    capped.unparsed.length === 20 && capped.unparsed[0].includes('src/f2.c'),
    String(capped.unparsed.length))
  const clamped = parseCompilerDiagnostics(many, { maxDiagnostics: 0 })
  check('maxDiagnostics is clamped to at least 1', clamped.diagnostics.length === 1, String(clamped.diagnostics.length))

  const limited = parseCompilerDiagnostics('a.c:1:1: error: one\nb.c:2:2: error: two\n', { maxInputLines: 1 })
  check('maxInputLines stops scanning after the budget',
    limited.diagnostics.length === 1 && limited.diagnostics[0].path === 'a.c',
    JSON.stringify(limited.diagnostics))

  const long = parseCompilerDiagnostics(`a.c:1:1: error: ${'x'.repeat(300)}`, { maxMessageChars: 20 })
  check('an overlong message is truncated to the limit with an ellipsis',
    long.diagnostics[0].message.length === 20 && long.diagnostics[0].message.endsWith('…'),
    `${long.diagnostics[0].message.length} ${long.diagnostics[0].message}`)
  const defaultLong = parseCompilerDiagnostics(`a.c:1:1: error: ${'y'.repeat(500)}`)
  check('the default message cap is 240 characters', defaultLong.diagnostics[0].message.length === 240, String(defaultLong.diagnostics[0].message.length))

  let safe = true
  for (const bad of [null, undefined, 42, {}, [], Symbol('x')]) {
    const result = parseCompilerDiagnostics(bad)
    if (!Array.isArray(result.diagnostics) || result.diagnostics.length !== 0 ||
      !Array.isArray(result.unparsed) || result.unparsed.length !== 0) safe = false
  }
  check('non-string input returns an empty result without throwing', safe)
}

console.log('\n[compiler diagnostics: credential redaction keeps source paths]')
{
  const parsed = parseCompilerDiagnostics(
    'src/a.c:1:1: error: TOKEN=abc123 password=secret Authorization: Bearer topsecret123 fetch /home/alice/src/a.c?token=qqq failed',
  )
  const text = parsed.diagnostics[0].message
  check('assigned tokens and passwords are redacted',
    !text.includes('abc123') && !text.includes('secret ') && text.includes('TOKEN=<redacted>') && text.includes('password=<redacted>'),
    text)
  check('bearer tokens and query tokens are redacted',
    !text.includes('topsecret123') && !text.includes('qqq') && text.includes('Authorization: <redacted>') && text.includes('?token=<redacted>'),
    text)
  check('home directory paths in the message are NOT masked', text.includes('/home/alice/src/a.c'), text)
  const direct = redactDiagnosticMessage('password=hunter2 at /home/alice/f.c')
  check('redactDiagnosticMessage redacts secrets but keeps the path',
    direct.includes('password=<redacted>') && direct.includes('/home/alice/f.c') && !direct.includes('hunter2'),
    direct)
}

console.log('\n[compiler diagnostics: resolvePath contract]')
{
  const seen = []
  const resolved = parseCompilerDiagnostics(
    'src/a.c:3:4: warning: w [-Wfoo]\nsrc/b.c:5: error: e\n',
    {
      resolvePath: (rawPath, meta) => {
        seen.push({ rawPath, meta })
        if (rawPath === 'src/a.c') return { path: 'mapped/a.c', openable: true, target: 'ssh://box/mapped/a.c' }
        return 'string-mapped'
      },
    },
  )
  const [first, second] = resolved.diagnostics
  check('resolvePath receives rawPath and item metadata',
    seen.length === 2 && seen[0].rawPath === 'src/a.c' && seen[0].meta.line === 3 && seen[0].meta.col === 4 &&
      seen[0].meta.severity === 'warning' && seen[0].meta.code === '-Wfoo',
    JSON.stringify(seen))
  check('an object result with openable+target makes the item openable',
    first.path === 'mapped/a.c' && first.openable === true && first.target === 'ssh://box/mapped/a.c',
    JSON.stringify(first))
  check('a string result rewrites the path but stays non-openable',
    second.path === 'string-mapped' && second.openable === false && !('target' in second),
    JSON.stringify(second))

  const shapeLine = 'src/x.c:1:1: error: x'
  const noTarget = parseCompilerDiagnostics(shapeLine, { resolvePath: () => ({ openable: true }) }).diagnostics[0]
  check('openable without a target stays non-openable', noTarget.openable === false && !('target' in noTarget), JSON.stringify(noTarget))
  const emptyTarget = parseCompilerDiagnostics(shapeLine, { resolvePath: () => ({ openable: true, target: '' }) }).diagnostics[0]
  check('an empty target stays non-openable', emptyTarget.openable === false && !('target' in emptyTarget), JSON.stringify(emptyTarget))
  const emptyPath = parseCompilerDiagnostics(shapeLine, { resolvePath: () => ({ path: '', openable: true, target: 'ssh://box/x' }) }).diagnostics[0]
  check('an empty resolved path keeps the raw path, target still applies',
    emptyPath.path === 'src/x.c' && emptyPath.openable === true && emptyPath.target === 'ssh://box/x',
    JSON.stringify(emptyPath))
  const throwing = parseCompilerDiagnostics(shapeLine, { resolvePath: () => { throw new Error('boom') } }).diagnostics[0]
  check('a throwing resolver falls back to the raw non-openable entry',
    throwing.path === 'src/x.c' && throwing.openable === false && !('target' in throwing),
    JSON.stringify(throwing))
  const nulled = parseCompilerDiagnostics(shapeLine, { resolvePath: () => null }).diagnostics[0]
  check('a null resolver result keeps the raw entry', nulled.path === 'src/x.c' && nulled.openable === false, JSON.stringify(nulled))
  const plain = parseCompilerDiagnostics(shapeLine).diagnostics[0]
  check('without a resolver the item stays raw and non-openable',
    plain.path === 'src/x.c' && plain.openable === false && !('target' in plain),
    JSON.stringify(plain))
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
