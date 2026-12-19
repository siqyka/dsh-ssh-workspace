/**
 * Command audit: persistence, retention, rotation, and typing capture.
 *
 * The durable half of the audit is a set of JSONL segments bounded by a user
 * configurable byte budget and the same retention that sizes the ring. This
 * suite covers the line format, normal appends, rotation, strict trimming,
 * legacy migration, cross-instance reads, settings validation and wiring.
 */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
/** `file://` URLs, because a Windows absolute path is not an ESM specifier. */
const load = (relative) => import(pathToFileURL(path.join(ROOT, relative)).href)

let failures = 0
let passes = 0
function check (name, ok, detail = '') {
  if (ok) { passes += 1; console.log(`  PASS  ${name}`) } else { failures += 1; console.log(`  FAIL  ${name}${detail === '' ? '' : ` — ${detail}`}`) }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sshwsp-cmdlog-'))

// The store resolves $DSH_HOME on every call, so pointing it at a scratch
// directory keeps this suite away from the real one.
process.env.DSH_HOME = path.join(tmpRoot, 'home')

const {
  CommandAudit,
  AUDIT_CAPACITY,
  AUDIT_MAX_CAPACITY,
  AUDIT_MIN_CAPACITY,
} = await load('lib/engine/engine.js')
const {
  CommandLog,
  commandLogPath,
  segmentPath,
  legacyCommandLogPath,
  commandLogIndexPath,
  serializeCommandLog,
  parseCommandLog,
  commandLogLine,
  serializeCommandLogLines,
  parseCommandLogLine,
  parseCommandLogLines,
  parseCommandLogLinesWithStats,
  publicAuditRow,
  MAX_LOG_BYTES,
  LOG_VERSION,
} = await load('lib/engine/command-log.js')
const {
  auditRetentionPatchOf,
  auditSettingsPatchOf,
  AUDIT_DISK_BYTES_DEFAULT,
  AUDIT_DISK_BYTES_MAX,
  AUDIT_DISK_BYTES_MIN,
  AUDIT_SEGMENTS,
} = await load('lib/engine/audit-limits.js')
const { TerminalTyping, TYPED_LINE_CHARS } = await load('lib/patch/terminal-typing.js')
const { HostConfigStore } = await load('lib/hosts/store.js')

function row (overrides = {}) {
  const base = {
    seq: 1,
    writerId: 'writer',
    at: 1_700_000_000_000,
    alias: 'box',
    command: 'ls',
    channel: 'exec',
    durationMs: 5,
    exitCode: 0,
    timedOut: false,
    ...overrides,
  }
  return { ...base, id: overrides.id ?? `${base.writerId}:${base.seq}` }
}

/** Read every durable segment directly; memory rows are intentionally excluded. */
function diskRows (file) {
  const rows = []
  for (let index = AUDIT_SEGMENTS - 1; index >= 0; index -= 1) {
    let text = ''
    try { text = fs.readFileSync(segmentPath(file, index), 'utf8') } catch { continue }
    rows.push(...parseCommandLogLines(text))
  }
  return rows
}

function segmentNames (file) {
  const directory = path.dirname(file)
  const base = path.basename(file).replace(/\.jsonl$/u, '')
  return fs.readdirSync(directory).filter(name => name === `${base}.jsonl` || /^dsh-ssh-commands\.\d+\.jsonl$/u.test(name))
}

// ---- the line and legacy document shapes

console.log('\n[the JSONL line round-trips]')
{
  const line = commandLogLine(row({ seq: 7 }))
  check('a line ends with a newline', line.endsWith('\n'))
  check('a line parses back to its row', parseCommandLogLine(line)?.seq === 7)
  check('the version marker is stripped from the row', parseCommandLogLine(line)?.v === undefined)
  check('two lines parse into two rows', parseCommandLogLines(line + commandLogLine(row({ seq: 8 }))).length === 2)
  check('a malformed or torn line is skipped, not guessed', parseCommandLogLine('{ not json') === null)
  check('a blank line is skipped', parseCommandLogLine('   ') === null)
  check('an unknown version is skipped', parseCommandLogLine(JSON.stringify({ v: 99, seq: 1 })) === null)
  check('empty text parses to nothing', parseCommandLogLines('').length === 0)
  const parsed = parseCommandLogLinesWithStats(line + 'not json\n' + commandLogLine(row({ seq: 9 })))
  check('malformed lines are counted, not silently dropped', parsed.rows.length === 2 && parsed.skipped === 1)
  check('the serializer joins lines', serializeCommandLogLines([row({ seq: 1 }), row({ seq: 2 })]).split('\n').filter(Boolean).length === 2)
}

console.log('\n[the legacy document still round-trips]')
{
  const text = JSON.stringify({ version: LOG_VERSION, entries: [row()] })
  check('a legacy document parses back to its rows', parseCommandLog(text).length === 1)
  check('an unknown legacy version is ignored', parseCommandLog(JSON.stringify({ version: 99, entries: [row()] })).length === 0)
  check('a non-array legacy entries field is ignored', parseCommandLog(JSON.stringify({ version: 1, entries: {} })).length === 0)
  check('a torn document is not an error', parseCommandLog('{ not json').length === 0)
  check('the empty legacy document parses to nothing', parseCommandLog('').length === 0)
}

console.log('\n[the legacy byte ceiling drops the OLDEST rows]')
{
  const big = 'x'.repeat(4000)
  const rows = Array.from({ length: 300 }, (_, index) => row({ seq: index + 1, command: `${index} ${big}` }))
  const { text, entries } = serializeCommandLog(rows)
  check('the serialized legacy document fits its ceiling', Buffer.byteLength(text, 'utf8') <= MAX_LOG_BYTES)
  check('...and it dropped rows rather than the shape', entries.length > 0 && entries.length < rows.length)
  check('...keeping the NEWEST', entries[entries.length - 1].seq === 300)
}

console.log('\n[public rows drop internal identity]')
{
  const visible = publicAuditRow(row({ seq: 3, id: 'w:3', writerId: 'w' }))
  check('id is not sent to the panel', visible.id === undefined && visible.writerId === undefined)
  check('the command and sequence stay', visible.seq === 3 && visible.command === 'ls')
}

// ---- the writer

console.log('\n[normal writes append, rotate, and stay bounded]')
{
  const directory = path.join(tmpRoot, 'writer')
  const file = commandLogPath(directory)
  const audit = new CommandAudit(10)
  const log = new CommandLog({ file, audit, delayMs: 0, retention: 10, diskBytes: AUDIT_DISK_BYTES_DEFAULT })

  check('no path disables the writer instead of throwing',
    new CommandLog({ file: undefined, audit, delayMs: 0 }).flush() === false &&
    new CommandLog({ file: undefined, audit, delayMs: 0 }).load().length === 0)

  const first = audit.record(row({ command: 'echo one' }))
  log.enqueue(first)
  check('the first flush appends the active segment', log.flush() === true && fs.existsSync(file))
  check('the active segment parses', parseCommandLogLines(fs.readFileSync(file, 'utf8')).length === 1)
  check('an empty pending queue does not append', log.flush() === false)

  const second = audit.record(row({ command: 'echo two' }))
  log.enqueue(second)
  check('a later row appends instead of replacing',
    log.flush() === true &&
    fs.readFileSync(file, 'utf8') === serializeCommandLogLines([first, second]),
    fs.readFileSync(file, 'utf8'))
  check('the row count is two', diskRows(file).length === 2)
  check('the temp file is gone, not left beside it',
    fs.readdirSync(directory).every(name => !name.includes('.tmp-')))
  if (process.platform !== 'win32') {
    const mode = fs.statSync(file).mode & 0o777
    check('the segment is owner-only', mode === 0o600, `mode ${mode.toString(8)}`)
  }
  check('the segment cache is written beside the log', fs.existsSync(commandLogIndexPath(file)))

  const loaded = new CommandAudit(10)
  loaded.restore(log.load())
  check('load() seeds a fresh ring', loaded.list().length === 2)
  check('...and a fresh writer continues from its OWN sequence',
    loaded.record(row({ command: 'own' }))?.seq === 1)

  const noFile = new CommandLog({ file: undefined, audit, delayMs: 0 })
  check('no path disables the writer instead of throwing',
    noFile.flush() === false && noFile.load().length === 0)

  log.dispose()
}

console.log('\n[rows keep their text through restore, export masks them]')
{
  const audit = new CommandAudit(10)
  const kept = audit.restore([
    row({ seq: 4, command: 'curl -H "Authorization: Bearer sk-live-123" https://x' }),
    row({ seq: 5, sessionId: 's'.repeat(200) }),
    null,
    'nope',
  ])
  check('malformed rows are dropped', kept === 2)
  check('a restored row keeps its text', audit.list()[0].command.includes('sk-live-123'), audit.list()[0].command)
  check('...and the export masks it', !audit.exportText().includes('sk-live-123'), audit.exportText())
  check('a restored session id is bounded', audit.list()[1].sessionId.length === 64)
  check('rows are ordered by writer sequence', audit.list()[0].seq === 4 && audit.list()[1].seq === 5)
  check('the export counts the ring, not the writer sequence', audit.exportText().includes('commands: 2 of 2 in the ring'), audit.exportText())
  check('a limited export still names the ring size', audit.exportText(1).includes('commands: 1 of 2 in the ring'), audit.exportText(1))
}

console.log('\n[series from another writer do not move this writer forward]')
{
  const audit = new CommandAudit(10)
  audit.restore([row({ seq: 900, writerId: 'other', id: 'other:900' }), row({ seq: 2, writerId: 'other', id: 'other:2' })])
  check('restored rows sort by seq for the same writer', audit.list()[0].seq === 2 && audit.list()[1].seq === 900)
  check('this writer starts at one', audit.record(row({ command: 'mine' }))?.seq === 1)
}

console.log('\n[rotation uses four segments and the byte ceiling is strict]')
{
  const directory = path.join(tmpRoot, 'rotation')
  const file = commandLogPath(directory)
  const audit = new CommandAudit(2000)
  const log = new CommandLog({ file, audit, delayMs: 0, retention: 2000, diskBytes: AUDIT_DISK_BYTES_MIN })
  for (let index = 0; index < 560; index += 1) {
    log.enqueue(audit.record(row({ command: `${index} ${'x'.repeat(400)}` })))
  }
  check('a large pending queue flushes', log.flush() === true)
  const names = segmentNames(file)
  check('at most four segments exist', names.length <= AUDIT_SEGMENTS, names.join(','))
  check('the active segment exists', fs.existsSync(file))
  check('rotated segments appeared', fs.existsSync(segmentPath(file, 1)))
  check('the oldest segment was reused rather than growing forever', !fs.existsSync(segmentPath(file, AUDIT_SEGMENTS)))
  check('bytes stay within the configured budget', log.diskUsage() <= AUDIT_DISK_BYTES_MIN, String(log.diskUsage()))
  check('total rows on disk stay within retention', diskRows(file).length <= 2000, String(diskRows(file).length))
  check('the newest row survived', diskRows(file).some(entry => entry.command.startsWith('559 ')))
  check('the oldest rows were dropped', !diskRows(file).some(entry => entry.command.startsWith('0 ')))
  log.dispose()
}

console.log('\n[row retention trims whole segments and rewrites the oldest when needed]')
{
  const directory = path.join(tmpRoot, 'rowtrim')
  const file = commandLogPath(directory)
  const audit = new CommandAudit(10)
  const log = new CommandLog({ file, audit, delayMs: 0, retention: 10, diskBytes: AUDIT_DISK_BYTES_DEFAULT })
  for (let index = 0; index < 35; index += 1) log.enqueue(audit.record(row({ command: `cmd-${index}` })))
  log.flush()
  check('the durable row count is capped at retention', diskRows(file).length === 10, String(diskRows(file).length))
  check('the newest durable row is kept', diskRows(file).at(-1).command === 'cmd-34')
  check('the oldest durable row is dropped', !diskRows(file).some(entry => entry.command === 'cmd-0'))
  check('readRows merges and returns the retained window', log.readRows({ retention: 10 }).entries.length === 10)
  check('a smaller retention trims immediately', log.configure({ retention: 5 }).retention === 5 && diskRows(file).length === 5)
  check('a larger disk budget is accepted', log.configure({ diskBytes: AUDIT_DISK_BYTES_MIN }).diskBytes === AUDIT_DISK_BYTES_MIN)
  log.dispose()
}

console.log('\n[shrinking the budget trims existing rows and bytes]')
{
  const directory = path.join(tmpRoot, 'shrink')
  const file = commandLogPath(directory)
  const audit = new CommandAudit(2000)
  const log = new CommandLog({ file, audit, delayMs: 0, retention: 2000, diskBytes: AUDIT_DISK_BYTES_DEFAULT })
  for (let index = 0; index < 300; index += 1) {
    log.enqueue(audit.record(row({ command: `${index} ${'x'.repeat(3000)}` })))
  }
  log.flush()
  check('the initial write is within its default budget', log.diskUsage() <= AUDIT_DISK_BYTES_DEFAULT, String(log.diskUsage()))
  check('a lower byte budget trims immediately',
    log.configure({ diskBytes: AUDIT_DISK_BYTES_MIN }).diskBytes === AUDIT_DISK_BYTES_MIN &&
      log.diskUsage() <= AUDIT_DISK_BYTES_MIN,
    String(log.diskUsage()))
  check('the byte trim kept more than the row ceiling', diskRows(file).length > 7, String(diskRows(file).length))
  check('a lower row retention trims immediately',
    log.configure({ retention: 7 }).retention === 7 && diskRows(file).length === 7,
    String(diskRows(file).length))
  check('the newest row survives both trims', diskRows(file).at(-1).command.startsWith('299 '))
  log.dispose()
}

console.log('\n[startup trims files written under a larger budget]')
{
  const directory = path.join(tmpRoot, 'startup')
  const file = commandLogPath(directory)
  const writerAudit = new CommandAudit(2000)
  const writer = new CommandLog({ file, audit: writerAudit, delayMs: 0, retention: 2000, diskBytes: AUDIT_DISK_BYTES_DEFAULT })
  for (let index = 0; index < 150; index += 1) {
    writer.enqueue(writerAudit.record(row({ command: `old-${index} ${'y'.repeat(3000)}` })))
  }
  writer.flush()
  writer.dispose()
  const reader = new CommandLog({
    file,
    audit: new CommandAudit(5),
    delayMs: 0,
    retention: 5,
    diskBytes: AUDIT_DISK_BYTES_MIN,
  })
  const loaded = reader.load()
  check('load() applies the current row retention', loaded.length <= 5 && diskRows(file).length <= 5, String(diskRows(file).length))
  check('load() applies the current byte budget', reader.diskUsage() <= AUDIT_DISK_BYTES_MIN, String(reader.diskUsage()))
  check('the newest rows survive startup trimming', diskRows(file).at(-1).command.startsWith('old-149 '))
  reader.dispose()
}

console.log('\n[existing segment permissions are tightened on load]')
{
  const directory = path.join(tmpRoot, 'permissions')
  const file = commandLogPath(directory)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, commandLogLine(row({ command: 'permission' })), 'utf8')
  if (process.platform !== 'win32') fs.chmodSync(file, 0o644)
  const log = new CommandLog({ file, audit: new CommandAudit(10), delayMs: 0, retention: 10, diskBytes: AUDIT_DISK_BYTES_DEFAULT })
  log.load()
  const mode = fs.statSync(file).mode & 0o777
  check('an existing segment is owner-only after load', process.platform === 'win32' || mode === 0o600, `mode ${mode.toString(8)}`)
  log.dispose()
}

console.log('\n[malformed lines and an unreadable disk are reported]')
{
  const directory = path.join(tmpRoot, 'malformed')
  const file = commandLogPath(directory)
  const warnings = []
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, commandLogLine(row({ command: 'ok' })) + '{"seq":2\n', 'utf8')
  const log = new CommandLog({
    file,
    audit: new CommandAudit(10),
    delayMs: 0,
    retention: 10,
    diskBytes: AUDIT_DISK_BYTES_DEFAULT,
    logger: { warn: message => warnings.push(message) },
  })
  check('load() skips the malformed line', log.load().length === 1)
  log.load()
  check('the malformed line is warned about once, not every read',
    warnings.filter(message => message.includes('malformed audit line')).length === 1,
    warnings.join('|'))

  const blockedDirectory = path.join(tmpRoot, 'blocked')
  const blockedFile = commandLogPath(blockedDirectory)
  fs.mkdirSync(path.dirname(blockedFile), { recursive: true })
  fs.mkdirSync(`${blockedFile}.lock`)
  const blockedAudit = new CommandAudit(10)
  blockedAudit.record(row({ command: 'memory-only' }))
  const blocked = new CommandLog({ file: blockedFile, audit: blockedAudit, delayMs: 0, retention: 10, diskBytes: AUDIT_DISK_BYTES_DEFAULT })
  const view = blocked.readRows({ retention: 10 })
  check('a disk read failure is reported as partial', typeof view.diskError === 'string' && view.diskError.length > 0, JSON.stringify(view))
  check('...and the in-memory row is still returned', view.entries.length === 1 && view.entries[0].command === 'memory-only')
  fs.rmdirSync(`${blockedFile}.lock`)
  blocked.dispose()
  log.dispose()
}

console.log('\n[a stale lock warns once and backs off]')
{
  const directory = path.join(tmpRoot, 'stale')
  const file = commandLogPath(directory)
  const warnings = []
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const lock = `${file}.lock`
  fs.writeFileSync(lock, 'old', 'utf8')
  const old = new Date(Date.now() - 60_000)
  fs.utimesSync(lock, old, old)
  const audit = new CommandAudit(10)
  const log = new CommandLog({
    file,
    audit,
    delayMs: 0,
    retention: 10,
    diskBytes: AUDIT_DISK_BYTES_DEFAULT,
    logger: { warn: message => warnings.push(message) },
  })
  log.enqueue(audit.record(row({ command: 'blocked' })))
  check('a stale lock refuses the flush', log.flush() === false)
  check('...without deleting the lock', fs.existsSync(lock))
  check('...and warns once about the stale lock',
    warnings.filter(message => message.includes('stale lock')).length === 1,
    warnings.join('|'))
  check('...and backs off instead of retrying every two seconds', log.retryDelay === 30_000, String(log.retryDelay))
  fs.unlinkSync(lock)
  check('the pending row is written once the lock is gone', log.flush() === true && diskRows(file).length === 1)
  check('a successful flush clears the stale state', log.staleWarned === false && log.retryDelay === 250)
  log.dispose()
}

console.log('\n[a failed batch keeps written rows and drops only the failed tail]')
{
  const directory = path.join(tmpRoot, 'rollback')
  const file = commandLogPath(directory)
  const audit = new CommandAudit(2000)
  const log = new CommandLog({ file, audit, delayMs: 0, retention: 2000, diskBytes: AUDIT_DISK_BYTES_MIN })
  const big = 'z'.repeat(12_000)
  for (let index = 0; index < 6; index += 1) log.enqueue(audit.record(row({ command: `batch-${index} ${big}` })))
  const circular = row({ command: 'bad' })
  circular.self = circular
  log.pending.push(circular)
  check('the batch fails at the malformed row', log.flush() === false)
  check('the rows written before the failure stay on disk', diskRows(file).length === 6, String(diskRows(file).length))
  check('...with no duplicate ids and no wrong-segment truncation',
    new Set(diskRows(file).map(entry => entry.id)).size === 6)
  check('only the failed row remains pending', log.pending.length === 1 && log.pending[0].command === 'bad')
  log.pending.length = 0
  log.flush()
  log.dispose()
}

console.log('\n[reads merge disk rows with another process and deduplicate]')
{
  const directory = path.join(tmpRoot, 'merge')
  const file = commandLogPath(directory)
  const auditA = new CommandAudit(10)
  const auditB = new CommandAudit(10)
  const logA = new CommandLog({ file, audit: auditA, delayMs: 0, retention: 10, diskBytes: AUDIT_DISK_BYTES_DEFAULT })
  const logB = new CommandLog({ file, audit: auditB, delayMs: 0, retention: 10, diskBytes: AUDIT_DISK_BYTES_DEFAULT })
  const a1 = auditA.record(row({ command: 'from-a', at: 1_000 }))
  logA.enqueue(a1)
  logA.flush()
  const b1 = auditB.record(row({ command: 'from-b', at: 2_000 }))
  logB.enqueue(b1)
  logB.flush()
  const view = logA.readRows({ retention: 10 })
  check('both writers are visible in the merged view', view.total === 2, JSON.stringify(view.entries.map(entry => entry.command)))
  check('same id appears once', new Set(view.entries.map(entry => entry.id)).size === 2)
  check('the rows are ordered by time', view.entries[0].command === 'from-a' && view.entries[1].command === 'from-b')
  check('the public view strips identity', logA.readRows({ retention: 10 }).entries.map(publicAuditRow).every(entry => entry.id === undefined && entry.writerId === undefined))
  check('session filtering happens after merge', logA.readRows({ sessionId: 'missing' }).total === 0)
  check('a limited read still reports the full total',
    logA.readRows({ retention: 10, limit: 1 }).total === 2 &&
      logA.readRows({ retention: 10, limit: 1 }).entries.length === 1)
  logA.dispose()
  logB.dispose()
}

console.log('\n[a legacy whole-document file migrates and is removed]')
{
  const directory = path.join(tmpRoot, 'migrate')
  const file = commandLogPath(directory)
  const legacy = legacyCommandLogPath(file)
  fs.mkdirSync(path.dirname(legacy), { recursive: true })
  fs.writeFileSync(legacy, JSON.stringify({ version: 1, entries: [row({ seq: 1, command: 'old-one' }), row({ seq: 2, command: 'old-two' })] }), 'utf8')
  const audit = new CommandAudit(10)
  const log = new CommandLog({ file, audit, delayMs: 0, retention: 10, diskBytes: AUDIT_DISK_BYTES_DEFAULT })
  const loaded = log.load()
  check('legacy rows are loaded into the ring', loaded.length === 2 && loaded[0].command === 'old-one')
  check('the new active segment received them', diskRows(file).length === 2)
  check('the legacy file is removed after success', !fs.existsSync(legacy))
  log.dispose()
}

console.log('\n[a malformed legacy file is left untouched, a partial tail is repaired]')
{
  const directory = path.join(tmpRoot, 'migrate-bad')
  const file = commandLogPath(directory)
  const legacy = legacyCommandLogPath(file)
  fs.mkdirSync(path.dirname(legacy), { recursive: true })
  fs.writeFileSync(legacy, '{ broken', 'utf8')
  const log = new CommandLog({ file, audit: new CommandAudit(10), delayMs: 0, retention: 10, diskBytes: AUDIT_DISK_BYTES_DEFAULT })
  check('a malformed legacy file loads as nothing', log.load().length === 0)
  check('...and stays where it was', fs.existsSync(legacy))
  fs.writeFileSync(file, commandLogLine(row({ command: 'complete' })) + '{"seq":2', 'utf8')
  const repaired = log.load()
  check('a partial trailing line is removed', repaired.length === 1 && fs.readFileSync(file, 'utf8').endsWith('\n'))
  fs.writeFileSync(file, commandLogLine(row({ command: 'complete' })) + commandLogLine(row({ seq: 2, command: 'no-newline' })).slice(0, -1), 'utf8')
  const terminated = log.load()
  check('a complete trailing line without a newline is kept',
    terminated.length === 2 && terminated[1].command === 'no-newline')
  check('...and the file is terminated with a newline', fs.readFileSync(file, 'utf8').endsWith('\n'))
  log.dispose()
}

console.log('\n[a malformed legacy file warns once and still counts toward disk usage]')
{
  const directory = path.join(tmpRoot, 'migrate-warn')
  const file = commandLogPath(directory)
  const legacy = legacyCommandLogPath(file)
  fs.mkdirSync(path.dirname(legacy), { recursive: true })
  fs.writeFileSync(legacy, '{ broken', 'utf8')
  const warnings = []
  const log = new CommandLog({
    file,
    audit: new CommandAudit(10),
    delayMs: 0,
    retention: 10,
    diskBytes: AUDIT_DISK_BYTES_DEFAULT,
    logger: { warn: message => warnings.push(message) },
  })
  log.load()
  log.load()
  check('the malformed legacy file warns once',
    warnings.filter(message => message.includes('malformed legacy command log')).length === 1,
    warnings.join('|'))
  check('...and its bytes still count toward disk usage', log.diskUsage() >= fs.statSync(legacy).size, String(log.diskUsage()))
  log.dispose()
}

// ---- the ring's capacity

console.log('\n[capacity is one number, enforced in one place]')
{
  const audit = new CommandAudit(5)
  for (let index = 0; index < 5; index += 1) audit.record(row({ command: `c${index}` }))
  check('setCapacity trims immediately', audit.setCapacity(2) === 2 && audit.list().length === 2)
  check('...keeping the newest', audit.list()[1].command === 'c4')
  check('a nonsense capacity falls back to the default', audit.setCapacity(0) === AUDIT_CAPACITY)
  check('a capacity above the ceiling falls back too', audit.setCapacity(AUDIT_MAX_CAPACITY + 1) === AUDIT_CAPACITY)
  check('the bounds are the advertised ones', AUDIT_MIN_CAPACITY === 1 && AUDIT_MAX_CAPACITY === 2000)
}

console.log('\n[the settings body is validated, not coerced]')
{
  check('a whole retention passes', auditSettingsPatchOf({ retention: 50 }).ok === true)
  check('...and comes back unchanged', auditSettingsPatchOf({ retention: 50 }).patch.retention === 50)
  check('a float retention is refused', auditSettingsPatchOf({ retention: 5.5 }).ok === false)
  check('a string retention is refused', auditSettingsPatchOf({ retention: '50' }).ok === false)
  check('a missing field is refused', auditSettingsPatchOf({}).ok === false)
  check('below the floor is refused', auditSettingsPatchOf({ retention: 0 }).ok === false)
  check('above the ceiling is refused', auditSettingsPatchOf({ retention: 2001 }).ok === false)
  check('an unknown key is refused, not ignored', auditSettingsPatchOf({ retention: 5, extra: 1 }).ok === false)
  check('a non-object body is refused', auditSettingsPatchOf(null).ok === false)
  check('the retention-only wrapper still works', auditRetentionPatchOf({ retention: 5 }).ok === true && auditRetentionPatchOf({ diskBytes: AUDIT_DISK_BYTES_MIN }).ok === false)
  check('the retention-only wrapper refuses a disk budget beside retention',
    auditRetentionPatchOf({ retention: 5, diskBytes: AUDIT_DISK_BYTES_MIN }).ok === false)
  check('a disk budget in bytes passes', auditSettingsPatchOf({ diskBytes: 1024 * 1024 }).patch.diskBytes === 1024 * 1024)
  check('a disk budget below the floor is refused', auditSettingsPatchOf({ diskBytes: AUDIT_DISK_BYTES_MIN - 1 }).ok === false)
  check('a disk budget above the ceiling is refused', auditSettingsPatchOf({ diskBytes: AUDIT_DISK_BYTES_MAX + 1 }).ok === false)
  check('a float disk budget is refused', auditSettingsPatchOf({ diskBytes: 1.5 }).ok === false)
  check('both settings can travel together', auditSettingsPatchOf({ retention: 20, diskBytes: 512 * 1024 }).ok === true)
  check('the defaults are 200 rows and 4 MiB', AUDIT_CAPACITY === 200 && AUDIT_DISK_BYTES_DEFAULT === 4 * 1024 * 1024)
  check('four segments are the rotation constant', AUDIT_SEGMENTS === 4)
}

// ---- the store's section

console.log('\n[the store keeps both audit settings]')
{
  const store = new HostConfigStore(path.join(tmpRoot, 'store.json'))
  check('a fresh store reports the row default', store.audit().retention === AUDIT_CAPACITY)
  check('...and the disk default', store.audit().diskBytes === AUDIT_DISK_BYTES_DEFAULT)
  check('setAudit keeps a legacy number', store.setAudit(77).retention === 77)
  check('...and a re-read agrees', store.audit().retention === 77)
  check('setAudit updates only the disk budget', store.setAudit({ diskBytes: 512 * 1024 }).diskBytes === 512 * 1024 && store.audit().retention === 77)
  check('setAudit updates both together', store.setAudit({ retention: 40, diskBytes: 1024 * 1024 }).retention === 40)
  check('...and a re-read agrees', store.audit().retention === 40 && store.audit().diskBytes === 1024 * 1024)
  check('an out-of-range row save falls back to the default', store.setAudit(5000).retention === AUDIT_CAPACITY)
  check('an out-of-range disk save falls back to the default', store.setAudit({ diskBytes: 1 }).diskBytes === AUDIT_DISK_BYTES_DEFAULT)
  check('...and the file agrees', store.audit().retention === AUDIT_CAPACITY && store.audit().diskBytes === AUDIT_DISK_BYTES_DEFAULT)
}

// ---- typing capture

console.log('\n[a typed line becomes one row]')
{
  const lines = []
  const typing = new TerminalTyping({ onCommit: line => lines.push(line) })
  typing.feed('ls -la\r')
  check('Enter commits the line', lines.length === 1 && lines[0] === 'ls -la')
  typing.feed('echo hi')
  typing.feed('\r')
  check('a second line commits separately', lines[1] === 'echo hi')
  typing.feed('abc\u007f\u007fd\n')
  check('Backspace removes characters', lines[2] === 'ad', JSON.stringify(lines[2]))
  typing.feed('rm -rf /tmp/x\u0003')
  typing.feed('\r')
  check('Ctrl-C abandons the line', lines.length === 3)
  typing.feed('\u001b[A\u001b')
  typing.feed('\r')
  check('an escape sequence is not typed into the command', lines.length === 3)
  typing.feed('   \r')
  check('an empty line records nothing', lines.length === 3)
  typing.feed('x'.repeat(TYPED_LINE_CHARS + 20) + '\r')
  check('a very long line is capped', lines[3].length === TYPED_LINE_CHARS)
  const broken = new TerminalTyping({ onCommit: () => { throw new Error('nope') } })
  broken.feed('boom\r')
  check('a throwing commit does not escape the keystroke', true)
}

// ---- the wiring

const terminalSource = fs.readFileSync(path.join(ROOT, 'lib/patch/patch-terminal.js'), 'utf8')
const engineSource = fs.readFileSync(path.join(ROOT, 'lib/engine/engine.js'), 'utf8')
const shellSource = fs.readFileSync(path.join(ROOT, 'lib/surface/shell.js'), 'utf8')
const toolsSource = fs.readFileSync(path.join(ROOT, 'lib/surface/tools.js'), 'utf8')
const routesSource = fs.readFileSync(path.join(ROOT, 'lib/routes/workspaces.js'), 'utf8')
const routesTable = fs.readFileSync(path.join(ROOT, 'lib/routes/routes.js'), 'utf8')
const indexSource = fs.readFileSync(path.join(ROOT, 'lib/index.js'), 'utf8')
const panelSource = fs.readFileSync(path.join(ROOT, 'lib/client/client.panel.js'), 'utf8')
const auditPaneSource = fs.readFileSync(path.join(ROOT, 'lib/client/client.panel-audit.js'), 'utf8')
const kernelSource = fs.readFileSync(path.join(ROOT, 'lib/client/client.kernel.js'), 'utf8')
const localeSource = fs.readFileSync(path.join(ROOT, 'lib/client/client.locale.js'), 'utf8')
const statusSource = fs.readFileSync(path.join(ROOT, 'lib/surface/status.js'), 'utf8')
const patchShellSource = fs.readFileSync(path.join(ROOT, 'lib/patch/patch-shell.js'), 'utf8')
const transferSource = fs.readFileSync(path.join(ROOT, 'lib/transfer/packed.js'), 'utf8')
const transferRulesSource = fs.readFileSync(path.join(ROOT, 'lib/transfer/transfer-rules.js'), 'utf8')
const fsShimSource = fs.readFileSync(path.join(ROOT, 'lib/fs/fs-shim.js'), 'utf8')
const entriesSource = fs.readFileSync(path.join(ROOT, 'lib/routes/entries.js'), 'utf8')

console.log('\n[the audit reaches every channel]')
{
  check('the terminal feeds the recorder only after the write was accepted',
    /this\.channel\.write\(data[\s\S]{0,400}?this\.typing\?\.feed\(data\)/u.test(terminalSource))
  check('the terminal records channel "terminal"', /channel: 'terminal'/u.test(terminalSource))
  check('...with the session id from the spec env', /spec\.env\.DSH_SESSION_ID/u.test(terminalSource))
  check('the shell manager records its own runs', /channel: 'shell'/u.test(shellSource))
  check('...after a real run, not on a refusal', /const result = await shell\.run[\s\S]{0,1600}?this\.engine\?\.audit\?\.record/u.test(shellSource))
  check('the exec tool passes its channel, origin and session', /channel: 'exec',\s*\n\s*origin: 'tool',\s*\n\s*sessionId: sessionIdOf\(exec\)/u.test(toolsSource))
  check('background runs get their own channel', /channel: 'background'/u.test(toolsSource))
  check('the refusal rows carry the session too', /refused: true,[\s\S]{0,200}?sessionId: sessionIdOf\(exec\)/u.test(toolsSource))
  check('engine.exec forwards the session to the ring', /sessionId: options\.sessionId/u.test(engineSource))
  check('engine.exec forwards origin to the ring', /origin: options\.origin/u.test(engineSource))
  check('the capability probe marks its origin', /origin: 'probe'/u.test(engineSource))
  check('the shell sweep probe marks its origin', /channel: 'exec',\s*\n\s*origin: 'probe'/u.test(shellSource))
  check('the persistent shell marks its origin', /channel: 'shell',\s*\n\s*origin: 'shell'/u.test(shellSource))
  check('the patch shell marks its origin', /channel: 'shell',\s*\n\s*origin: 'shell'/u.test(patchShellSource))
  check('the terminal marks its origin', /channel: 'terminal',\s*\n\s*origin: 'terminal'/u.test(terminalSource))
  check('transfer commands mark their origin', /origin: 'transfer'/u.test(transferSource) && /origin: 'transfer'/u.test(transferRulesSource))
  check('file deletion marks its origin', /origin: 'fs'/u.test(fsShimSource))
  check('the route probe marks its origin', /origin: 'route'/u.test(entriesSource))
  check('the status schema declares origin', /origin: \{ type: 'string' \}/u.test(statusSource))
}

console.log('\n[the audit is readable, and both settings are writable]')
{
  check('the route table declares the audit read', /audit: '\/api\/dsh-ssh-workspace\/audit'/u.test(routesTable))
  check('...and the settings write', /auditSettings: '\/api\/dsh-ssh-workspace\/audit\/settings'/u.test(routesTable))
  const auditReadBlock = routesSource.slice(routesSource.indexOf('path: ROUTES.audit,'), routesSource.indexOf('path: ROUTES.auditSettings,'))
  check('the read route prefers the merged JSONL view', /commandLog\.readRows\(\{/u.test(auditReadBlock))
  check('...and reports the total row count', /total: result\.total/u.test(auditReadBlock))
  check('...and reports the sequence the ring is on', /sequence: audit\?\.sequence/u.test(auditReadBlock))
  check('...and can filter by session', /sessionId: sessionId === '' \? undefined : sessionId/u.test(auditReadBlock))
  check('...and reports a partial disk read', /diskError/u.test(auditReadBlock))
  check('the fallback computes total before applying the limit',
    /const all = sessionId === ''[\s\S]{0,400}?total: all\.length/u.test(auditReadBlock))
  check('the write route stores BEFORE the ring', /store\.setAudit\(verdict\.patch\)[\s\S]{0,400}?audit\.setCapacity/u.test(routesSource))
  check('...and reconfigures the disk writer', /commandLog\?\.configure\?\.\(\{ retention, diskBytes \}\)/u.test(routesSource))
  check('the status carries the disk usage', /diskBytes:[\s\S]{0,400}?diskUsage:/u.test(routesSource))
  check('a failed read of the audit is reported, not hidden', /could not restore the command log/u.test(indexSource))
  check('the writer is disposed with the plugin', /commandLog\.dispose\(\)/u.test(indexSource))
  check('the ring change enqueues into the log', /commandAudit\.onChange = \(entry\) => \{[\s\S]{0,200}?commandLog\.enqueue\(entry\)/u.test(indexSource))
  check('...and a trim change trims immediately', /commandLog\.trimNow\(\)/u.test(indexSource))
}

console.log('\n[the panel has a tab for it]')
{
  check('the tab list carries the audit', /const PANEL_TABS = \['hosts', 'workspaces', 'audit', 'settings'\]/u.test(panelSource))
  check('the pane renders the rows', /className: 'sshwsp-audit sshwsp-audit-full'/u.test(auditPaneSource))
  check('the panel asks the audit route', /fetchJson\(API\.audit\)/u.test(panelSource))
  check('the tab opens a fifteen-row window, not a fifteen-row log',
    /const AUDIT_LIST_CAP = 15/u.test(auditPaneSource) &&
      /auditVisible\.slice\(\)\.reverse\(\)/u.test(auditPaneSource) &&
      /cap: AUDIT_LIST_CAP,/u.test(auditPaneSource) &&
      !/AUDIT_ROWS_SHOWN/u.test(auditPaneSource),
    'every recorded row stays reachable by scrolling; the window is the only thing that got taller')
  check('the retention is saved through the route', /fetchJson\(API\.auditSettings/u.test(panelSource))
  check('the disk budget is saved through the route', /JSON\.stringify\(\{ diskBytes \}\)/u.test(panelSource))
  check('the pane reads the disk props', /auditDiskMb/u.test(auditPaneSource) && /saveAuditDisk/u.test(auditPaneSource))
  check('the summary uses the merged total, not the ring sequence', /auditTotalValue/u.test(auditPaneSource))
  check('the summary does not fall back to the per-process sequence',
    !/status\.audit\?\.sequence/u.test(auditPaneSource))
  check('the panel surfaces a partial disk read error', /payload\?\.diskError/u.test(panelSource))
  check('the audit table has an origin column', /audit\.col\.origin/u.test(auditPaneSource))
  check('an old row renders as unmarked', /audit\.origin\.unknown/u.test(auditPaneSource))
  check('the kernel names both routes', /audit: '\/api\/dsh-ssh-workspace\/audit'/u.test(kernelSource) && /auditSettings: '\/api\/dsh-ssh-workspace\/audit\/settings'/u.test(kernelSource))
  for (const key of ['audit.tab', 'audit.summary', 'audit.retention', 'audit.disk', 'audit.diskHint', 'audit.empty', 'audit.workspace', 'audit.noWorkspace', 'panel.tabAudit', 'audit.col.origin', 'audit.origin.unknown', 'audit.origin.probe', 'audit.origin.tool']) {
    check(`'${key}' is defined in both dictionaries`,
      (localeSource.match(new RegExp(`'${key.replace(/\./gu, '\\.')}':`, 'gu')) ?? []).length === 2)
  }
  check('the tab label is translated through the id list', /PANEL_TAB_KEYS\[id\]/u.test(panelSource))
}

// ---- done

try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* best effort */ }

console.log(`\n=== ${passes} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
