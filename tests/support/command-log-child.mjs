/**
 * Child process for the multi-process command log test.
 *
 * Writes `count` retained rows through the real CommandLog, flushing in
 * batches so two processes contend for the same lock and rotation sequence.
 */
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const load = (relative) => import(pathToFileURL(path.join(ROOT, relative)).href)

const [directory, prefix, countText, diskBytesText, retentionText] = process.argv.slice(2)
const count = Number.parseInt(countText, 10)
const diskBytes = Number.parseInt(diskBytesText, 10)
const retention = Number.parseInt(retentionText, 10)

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

async function flushUntilDone (log) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (log.flush() === true || log.pending.length === 0) return
    await sleep(50)
  }
  throw new Error('flush did not finish while another process held the lock')
}

async function main () {
  const { CommandAudit } = await load('src/engine/engine.js')
  const { CommandLog, commandLogPath } = await load('src/engine/command-log.js')
  const audit = new CommandAudit(retention)
  const log = new CommandLog({
    file: commandLogPath(directory),
    audit,
    delayMs: 0,
    retention,
    diskBytes,
  })
  for (let index = 0; index < count; index += 1) {
    const entry = audit.record({
      command: `${prefix}-${index}-${'x'.repeat(300)}`,
      // Interleave the two writers in time so both survive the row ceiling.
      at: 1_700_000_000_000 + index * 2 + (prefix === 'A' ? 0 : 1),
      alias: 'box',
    })
    log.enqueue(entry)
    if ((index + 1) % 64 === 0) await flushUntilDone(log)
  }
  await flushUntilDone(log)
  const view = log.readRows({ retention })
  log.dispose()
  console.log(JSON.stringify({
    prefix,
    written: count,
    rowsRead: view.total,
    diskBytes: log.diskUsage(),
  }))
}

try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.stack : String(error))
  process.exit(1)
}
