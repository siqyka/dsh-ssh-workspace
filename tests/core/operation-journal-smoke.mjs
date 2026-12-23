/**
 * The journal that makes "outcome unknown" survive a crash.
 *
 * The plugin already refuses to claim "failed" for a write whose request may
 * have reached the host (that is what `replay-smoke` pins). A refusal to name
 * an outcome is only honest if it is still there after the process dies with
 * the request in flight, so `OperationJournal` writes a `prepared` record
 * before the operation, settles it after, and turns any leftover `prepared`
 * record into `unknown` on the next start.
 *
 * Three properties decide whether that is real or decorative:
 *
 *  - **A settled operation leaves nothing behind**, or the next start reports a
 *    crash that did not happen.
 *  - **A refused operation is `failed`, not `unknown`** — a code from the
 *    "nothing was written" family is a fact, and reporting it as unknown makes
 *    the honest case indistinguishable from the dangerous one.
 *  - **A missing journal never fails the operation it describes.** The journal
 *    is diagnostic; a read-only home or a full disk must not break a write.
 *
 * Run: node tests/core/operation-journal-smoke.mjs
 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== operation journal smoke ===\n')

const {
  OPERATION_JOURNAL_MAX,
  OperationJournal,
  operationJournalDir,
  operationOutcomeFor,
  withOperationJournal,
} = await import(pathToFileURL(path.join(pluginRoot, 'src/engine/operation-journal.js')).href)

const scratch = mkdtempSync(path.join(tmpdir(), 'dsh-sshwsp-journal-'))
const journalDir = (name) => path.join(scratch, name)

try {
  // -------------------------------------------------------------------------
  console.log('[1] the directory is a known place under the DSH home')
  // -------------------------------------------------------------------------
  check('the journal sits under the plugin state directory',
    operationJournalDir('/home/me/.dsh').replaceAll('\\', '/') ===
      '/home/me/.dsh/dsh-ssh-workspace/operations',
    operationJournalDir('/home/me/.dsh'))

  // -------------------------------------------------------------------------
  console.log('[2] begin writes a prepared record and settle removes it')
  // -------------------------------------------------------------------------
  {
    const dir = journalDir('basic')
    const journal = new OperationJournal({ dir })
    const record = journal.begin({ kind: 'write', target: '/srv/app/a.txt' })
    check('the record is prepared', record.phase === 'prepared', record.phase)
    check('...and carries the kind and target',
      record.kind === 'write' && record.target === '/srv/app/a.txt')
    check('...and is on disk while it is in flight',
      existsSync(path.join(dir, `${record.id}.json`)), JSON.stringify(readdirSync(dir)))

    journal.settle(record, 'committed')
    check('settling removes the in-flight file', !existsSync(path.join(dir, `${record.id}.json`)))
    check('...and the in-memory record says committed', record.phase === 'committed')
    check('...with no error text', record.error === undefined)
  }

  // -------------------------------------------------------------------------
  console.log('[3] a refusal is failed, anything else is unknown')
  // -------------------------------------------------------------------------
  // This table IS the honesty policy: the left column is "we know nothing was
  // written", the right column is "it may have applied".
  for (const code of [
    'FS_INVALID',
    'FS_PERMISSION_DENIED',
    'FS_OUTSIDE_WORKSPACE',
    'FS_NOT_FOUND',
    'FS_NOT_REGULAR_FILE',
    'FS_TOO_LARGE',
    'FS_STALE_VERSION',
    'FS_SANDBOX_DENIED',
    'FS_CONFLICT',
  ]) {
    check(`${code} is a refusal, so the outcome is failed`,
      operationOutcomeFor(Object.assign(new Error('x'), { code })) === 'failed', code)
  }
  for (const code of ['ETIMEDOUT', 'ECONNRESET', 'FS_NOT_OBSERVED', 'EACCES', undefined]) {
    check(`${code ?? 'no code'} may have applied, so the outcome is unknown`,
      operationOutcomeFor(Object.assign(new Error('x'), { code })) === 'unknown', String(code))
  }
  check('a thrown non-Error is not treated as a refusal',
    operationOutcomeFor(undefined) === 'unknown' && operationOutcomeFor('boom') === 'unknown')

  // -------------------------------------------------------------------------
  console.log('[4] recover turns a leftover prepared record into unknown')
  // -------------------------------------------------------------------------
  {
    const dir = journalDir('recover')
    // A crashed process: it wrote `prepared` and never came back.
    const crashed = new OperationJournal({ dir })
    const record = crashed.begin({ kind: 'delete', target: '/srv/app/gone.txt' })
    // ...and a settled one that reused the same directory must not resurrect.
    const settled = new OperationJournal({ dir })
    const done = settled.begin({ kind: 'mkdir', target: '/srv/app/new' })
    settled.settle(done, 'committed')

    const next = new OperationJournal({ dir })
    const recovered = next.recover()
    check('exactly one operation is recovered', recovered === 1, String(recovered))
    const row = next.list()[0]
    check('the recovered row is unknown, not failed', row?.phase === 'unknown', String(row?.phase))
    check('...it keeps what it was doing',
      row?.kind === 'delete' && row?.target === '/srv/app/gone.txt', JSON.stringify(row))
    check('...and says why', /ended before/u.test(String(row?.error)), String(row?.error))
    check('...with a recovery timestamp', Number.isFinite(row?.recoveredAt))
    check('the journal directory is empty afterwards',
      readdirSync(dir).filter(name => name.endsWith('.json')).length === 0,
      JSON.stringify(readdirSync(dir)))
    check('a second recover finds nothing', next.recover() === 0)
    check('the settled operation was not reported', next.list().length === 1,
      String(next.list().length))
    check('the crashed id is the one recovered', row?.id === record.id)
  }

  // -------------------------------------------------------------------------
  console.log('[5] a damaged record is not an operation, and does not block recovery')
  // -------------------------------------------------------------------------
  {
    const dir = journalDir('damaged')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'torn.json'), '{ not json')
    writeFileSync(path.join(dir, 'notes.txt'), 'not a journal file')
    const live = new OperationJournal({ dir })
    live.begin({ kind: 'write', target: '/srv/app/live.txt' })
    const next = new OperationJournal({ dir })
    check('a torn file is skipped rather than thrown', (() => {
      try { return next.recover() === 1 } catch { return false }
    })(), String(next.list().length))
    check('the real record is still recovered', next.list()[0]?.phase === 'unknown')
  }

  // -------------------------------------------------------------------------
  console.log('[6] withOperationJournal wraps a write')
  // -------------------------------------------------------------------------
  {
    const dir = journalDir('wrap')
    const engine = { operations: new OperationJournal({ dir }) }
    const value = await withOperationJournal(engine, { kind: 'write', target: '/x' }, async () => 'result')
    check('a successful write returns its value', value === 'result')
    check('...and leaves nothing in flight', readdirSync(dir).filter(n => n.endsWith('.json')).length === 0)
    check('...and the record says committed', engine.operations.list()[0]?.phase === 'committed')
  }
  {
    const dir = journalDir('wrap-refused')
    const engine = { operations: new OperationJournal({ dir }) }
    let error
    try {
      await withOperationJournal(engine, { kind: 'delete', target: '/y' }, async () => {
        throw Object.assign(new Error('outside the workspace'), { code: 'FS_OUTSIDE_WORKSPACE' })
      })
    } catch (caught) {
      error = caught
    }
    check('a refused write propagates its error', String(error?.message) === 'outside the workspace')
    check('...and is journaled as failed, not unknown',
      engine.operations.list()[0]?.phase === 'failed', engine.operations.list()[0]?.phase)
    check('...and leaves nothing in flight',
      readdirSync(dir).filter(n => n.endsWith('.json')).length === 0)
  }
  {
    const dir = journalDir('wrap-dropped')
    const engine = { operations: new OperationJournal({ dir }) }
    let error
    try {
      await withOperationJournal(engine, { kind: 'write', target: '/z' }, async () => {
        throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' })
      })
    } catch (caught) {
      error = caught
    }
    check('a dropped connection propagates too', String(error?.message) === 'connection reset')
    check('...but is journaled as unknown',
      engine.operations.list()[0]?.phase === 'unknown', engine.operations.list()[0]?.phase)
    check('...with the reason recorded',
      /connection reset/u.test(String(engine.operations.list()[0]?.error)),
      String(engine.operations.list()[0]?.error))
  }
  {
    // The journal is diagnostic: no journal, or one that cannot write, must not
    // fail the operation it describes. This is why `withOperationJournal` reads
    // `engine.operations` instead of requiring it.
    const plain = await withOperationJournal({}, { kind: 'write', target: '/x' }, async () => 'ok')
    check('an engine with no journal still runs the write', plain === 'ok')

    const broken = {
      operations: {
        begin: () => { throw new Error('no disk') },
      },
    }
    let error
    try {
      await withOperationJournal(broken, { kind: 'write', target: '/x' }, async () => 'ran')
    } catch (caught) {
      error = caught
    }
    check('a journal whose begin throws does not hide the failure', String(error?.message) === 'no disk')
  }
  {
    // A journal directory that cannot be created is warned about, not thrown:
    // the operation it describes is more important than the note about it.
    const warnings = []
    const unwritable = new OperationJournal({
      dir: path.join(scratch, 'nope', '\0bad'),
      logger: { warn: (message) => warnings.push(message) },
    })
    const record = unwritable.begin({ kind: 'write', target: '/srv/app/a.txt' })
    check('an unwritable journal still returns a record', record?.phase === 'prepared')
    check('...and warns once instead of throwing', warnings.length === 1, JSON.stringify(warnings))
    check('...naming what could not be written', /could not write the operation journal/u.test(warnings[0]), warnings[0])
    writable: {
      unwritable.settle(record, 'committed')
      check('settling an unwritable journal does not throw', true)
    }
  }

  // -------------------------------------------------------------------------
  console.log('[7] the in-memory list is bounded')
  // -------------------------------------------------------------------------
  {
    const journal = new OperationJournal({ max: 5 })
    for (let index = 0; index < 12; index += 1) journal.begin({ kind: 'write', target: `/srv/app/${index}` })
    check('the list keeps at most its maximum', journal.list().length === 5, String(journal.list().length))
    check('...and it is the NEWEST that survive', journal.list()[0].target === '/srv/app/11',
      journal.list()[0].target)
  }
  check('the default ceiling is 200', OPERATION_JOURNAL_MAX === 200, String(OPERATION_JOURNAL_MAX))
  {
    const journal = new OperationJournal()
    journal.begin({ kind: 'write', target: '/x' })
    check('a journal with no directory keeps the record in memory',
      journal.list().length === 1 && journal.list()[0].phase === 'prepared')
    check('...and recover is a no-op', journal.recover() === 0)
  }

  // -------------------------------------------------------------------------
  console.log('[8] the paths in a record are bounded')
  // -------------------------------------------------------------------------
  {
    // One hostile path must not dominate the journal, and the journal is read
    // by surfaces that print it.
    const journal = new OperationJournal()
    const record = journal.begin({ kind: 'w'.repeat(200), target: '/x'.repeat(1000), detail: 'd'.repeat(500) })
    check('a long kind is truncated', record.kind.length < 60, String(record.kind.length))
    check('a long target is truncated', record.target.length <= 401, String(record.target.length))
    check('...and says it was cut', record.target.endsWith('…'), record.target.slice(-3))
    check('a long detail is truncated too', record.detail.length <= 201, String(record.detail.length))
  }

  // -------------------------------------------------------------------------
  console.log('[9] the write paths that carry a journal')
  // -------------------------------------------------------------------------
  {
    // The journal exists to describe writes. A journal nothing calls is the
    // failure FF/22 M2.3 was filed about, so the callers are asserted here.
    const { readFileSync } = await import('node:fs')
    const routeSources = ['src/routes/entries.js', 'src/routes/transfers.js', 'src/routes/transfer-bytes.js']
      .map(rel => readFileSync(path.join(pluginRoot, rel), 'utf8')).join('\n')
    const hits = (routeSources.match(/withOperationJournal\(/gu) ?? []).length
    check('the routes journal their writes', hits >= 3, `${hits} call(s)`)
    // The journal is composed in `lib/index.js` (the plugin's assembly point),
    // not inside the engine: the engine is constructed before the state home is
    // known, and the recovery has to happen once per plugin load rather than
    // once per host connection.
    const indexSource = readFileSync(path.join(pluginRoot, 'src/index.js'), 'utf8')
    check('the plugin composes one journal over the state home',
      /new OperationJournal\(\{ dir: operationJournalDir\(stateHome\)/u.test(indexSource))
    check('...attaches it to the engine the routes read',
      /engine\.operations = operations/u.test(indexSource))
    check('...and recovers before any route can run',
      indexSource.indexOf('operations.recover()') < indexSource.indexOf('engine.operations = operations'))
    check('...warning about recovered operations rather than hiding them',
      /recovered \$\{recovered\} filesystem operation/u.test(indexSource))
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
