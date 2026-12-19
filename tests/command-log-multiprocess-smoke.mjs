/**
 * Two real Node processes appending to one command log at the same time.
 *
 * The single-process suite covers rotation, migration and trimming. This suite
 * checks the property only a second process can prove: the cross-process lock
 * serializes appends and trimming, rows from both writers survive the merge
 * without duplicate ids, and every segment stays valid JSONL under both lids.
 */
import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const load = (relative) => import(pathToFileURL(path.join(ROOT, relative)).href)

let failures = 0
let passes = 0
function check (name, ok, detail = '') {
  if (ok) { passes += 1; console.log(`  PASS  ${name}`) } else { failures += 1; console.log(`  FAIL  ${name}${detail === '' ? '' : ` — ${detail}`}`) }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sshwsp-cmdlog-mp-'))
const directory = path.join(tmpRoot, 'shared')
const diskBytes = 256 * 1024
const retention = 400
const perChild = 320

const {
  CommandLog,
  commandLogPath,
  legacyCommandLogPath,
  segmentPath,
  parseCommandLogLines,
} = await load('lib/engine/command-log.js')
const { CommandAudit } = await load('lib/engine/engine.js')
const { AUDIT_SEGMENTS } = await load('lib/engine/audit-limits.js')
const file = commandLogPath(directory)

function runChild (prefix) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      path.join(ROOT, 'tests/support/command-log-child.mjs'),
      directory,
      prefix,
      String(perChild),
      String(diskBytes),
      String(retention),
    ], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`${prefix} exited ${code}: ${stderr}`))
        return
      }
      try {
        resolve(JSON.parse(stdout.trim().split(/\r?\n/u).at(-1)))
      } catch (error) {
        reject(new Error(`${prefix} returned unreadable output: ${stdout}; ${stderr}`))
      }
    })
  })
}

console.log('\n[two children write the same log concurrently]')
try {
  const results = await Promise.all([runChild('A'), runChild('B')])
  for (const result of results) {
    check(`${result.prefix} wrote all ${perChild} rows`, result.written === perChild)
    check(`${result.prefix} stayed within the disk budget`, result.diskBytes <= diskBytes, String(result.diskBytes))
  }

  const segments = []
  for (let index = 0; index < AUDIT_SEGMENTS; index += 1) {
    let text = ''
    try { text = fs.readFileSync(segmentPath(file, index), 'utf8') } catch { continue }
    segments.push({ index, text })
  }
  const diskRows = segments.flatMap(segment => parseCommandLogLines(segment.text))
  const diskBytesUsed = fs.statSync(file).size + segments
    .filter(segment => segment.index > 0)
    .reduce((sum, segment) => sum + Buffer.byteLength(segment.text, 'utf8'), 0)

  check('at most four segments exist', segments.length <= AUDIT_SEGMENTS, String(segments.length))
  check('every segment is valid JSONL', segments.every(segment => segment.text === '' || segment.text.endsWith('\n')))
  check('bytes stay within the shared budget', diskBytesUsed <= diskBytes, `${diskBytesUsed} > ${diskBytes}`)
  check('rows on disk stay within retention', diskRows.length <= retention, `${diskRows.length} > ${retention}`)
  check('both writers appear in the durable log',
    diskRows.some(row => row.command.startsWith('A-')) && diskRows.some(row => row.command.startsWith('B-')))
  check('durable ids are unique', new Set(diskRows.map(row => row.id)).size === diskRows.length)

  const reader = new CommandLog({ file, audit: new CommandAudit(retention), delayMs: 0, retention, diskBytes })
  const view = reader.readRows({ retention })
  check('a third reader sees the retained window', view.total <= retention && view.total === diskRows.length, `${view.total} vs ${diskRows.length}`)
  check('the merged view is unique by id', new Set(view.entries.map(row => row.id)).size === view.entries.length)
  check('both writers are visible through the reader',
    view.entries.some(row => row.command.startsWith('A-')) && view.entries.some(row => row.command.startsWith('B-')))
  check('the merged view is ordered oldest first',
    view.entries.every((row, index) => index === 0 || Number(view.entries[index - 1].at) <= Number(row.at)))
  check('the lock file was released', !fs.existsSync(`${file}.lock`))
  check('no migration left the legacy document behind', !fs.existsSync(legacyCommandLogPath(file)))
  check('no staging files remain',
    fs.readdirSync(path.dirname(file)).every(name => !name.includes('.tmp-')))
  reader.dispose()
} catch (error) {
  check('the two child processes completed', false, error instanceof Error ? error.message : String(error))
}

try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* best effort */ }

console.log(`\n=== ${passes} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
