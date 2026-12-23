/**
 * Short-lived journal for filesystem writes whose outcome may be unknown.
 *
 * The plugin already refuses to claim "failed" for an operation whose request
 * may have reached the host. This journal makes that honesty survivable across
 * a crash: `begin` writes a `prepared` record, `settle` records the outcome and
 * removes the file, and `recover` turns any leftover `prepared` record into
 * `unknown` for the current session.
 *
 * One file per operation, named by a random id, keeps concurrent processes
 * apart without a shared document or a lock. Completed records are removed;
 * only in-flight records survive a crash, which is exactly the set worth
 * investigating.
 *
 * @module @shiqyka/dsh-ssh-workspace/engine/operation-journal
 */

import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from '../core/atomic-write.js'

/** State-directory name shared with the command audit. */
const STATE_DIR = 'dsh-ssh-workspace'

/** Subdirectory holding one file per in-flight operation. */
const JOURNAL_DIR = 'operations'

/** How many recovered/in-memory rows a journal keeps for inspection. */
export const OPERATION_JOURNAL_MAX = 200

/** Error codes that mean "refused before anything was written". */
const REFUSED_CODES = new Set([
  'FS_INVALID',
  'FS_PERMISSION_DENIED',
  'FS_OUTSIDE_WORKSPACE',
  'FS_NOT_FOUND',
  'FS_NOT_REGULAR_FILE',
  'FS_TOO_LARGE',
  'FS_STALE_VERSION',
  'FS_SANDBOX_DENIED',
  'FS_CONFLICT',
])

/** The journal directory for one DSH home. */
export function operationJournalDir (home) {
  return join(home, STATE_DIR, JOURNAL_DIR)
}

/** A bounded string, so one path cannot dominate the journal. */
function bounded (value, max = 400) {
  const text = String(value ?? '')
  return text.length <= max ? text : `${text.slice(0, max)}…`
}

/** A unique id for one operation file. */
function operationId () {
  return `${Date.now().toString(36)}-${process.pid}-${randomBytes(6).toString('hex')}`
}

/**
 * Whether a failure is known to have happened before any effect.
 *
 * Anything else — a dropped connection, a timeout, a server error — may have
 * applied, so it is journaled as `unknown` rather than `failed`.
 */
export function operationOutcomeFor (error) {
  return REFUSED_CODES.has(error?.code) ? 'failed' : 'unknown'
}

/** The journal. */
export class OperationJournal {
  /**
   * @param {{dir?: string, logger?: object, max?: number}} [options]
   */
  constructor (options = {}) {
    this.dir = typeof options.dir === 'string' && options.dir !== '' ? options.dir : undefined
    this.logger = options.logger
    this.max = Number.isInteger(options.max) && options.max > 0 ? options.max : OPERATION_JOURNAL_MAX
    /** @type {object[]} recovered and in-flight records, newest first. */
    this.records = []
  }

  /** Read any operation files left by a crashed process and mark them unknown. */
  recover () {
    if (this.dir === undefined) return 0
    let names
    try {
      names = readdirSync(this.dir).filter(name => name.endsWith('.json'))
    } catch {
      return 0
    }
    let recovered = 0
    for (const name of names) {
      const file = join(this.dir, name)
      try {
        const record = JSON.parse(readFileSync(file, 'utf8'))
        if (record?.phase === 'prepared') {
          this.records.unshift({
            ...record,
            phase: 'unknown',
            recoveredAt: Date.now(),
            error: 'the process ended before this operation reported an outcome',
          })
          recovered += 1
        }
      } catch { /* a damaged journal file is not an operation */ }
      try { unlinkSync(file) } catch { /* already gone */ }
    }
    this.#trim()
    return recovered
  }

  /**
   * Record the start of one operation.
   *
   * The caller keeps the returned record and passes it to {@link settle}. A
   * write failure is reported but never fails the operation it describes.
   */
  begin ({ kind, target, detail } = {}) {
    const record = {
      id: operationId(),
      pid: process.pid,
      kind: bounded(kind, 40),
      target: bounded(target),
      ...(detail === undefined ? {} : { detail: bounded(detail, 200) }),
      phase: 'prepared',
      startedAt: Date.now(),
      updatedAt: Date.now(),
    }
    this.records.unshift(record)
    this.#trim()
    this.#write(record)
    return record
  }

  /**
   * Record the outcome of one operation and remove its in-flight file.
   *
   * @param {object} record - the object returned by {@link begin}.
   * @param {'committed'|'failed'|'unknown'} outcome
   * @param {unknown} [error]
   */
  settle (record, outcome, error) {
    if (record === undefined || record === null) return
    record.phase = outcome
    record.updatedAt = Date.now()
    if (error !== undefined) {
      record.error = bounded(error instanceof Error ? error.message : String(error), 400)
    }
    this.#write(record)
    this.#remove(record)
  }

  /** A snapshot for status surfaces. */
  list (limit) {
    const rows = this.records.map(record => ({ ...record }))
    return Number.isInteger(limit) && limit > 0 ? rows.slice(0, limit) : rows
  }

  /** Keep the in-memory list bounded. */
  #trim () {
    if (this.records.length > this.max) this.records.length = this.max
  }

  /** Write one record atomically; failure is diagnostic, not operational. */
  #write (record) {
    if (this.dir === undefined) return
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      writeFileAtomic(join(this.dir, `${record.id}.json`), `${JSON.stringify(record)}\n`, { mode: 0o600 })
    } catch (error) {
      this.logger?.warn?.(`ssh-workspace: could not write the operation journal: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Remove one settled record file. */
  #remove (record) {
    if (this.dir === undefined) return
    try { unlinkSync(join(this.dir, `${record.id}.json`)) } catch { /* already gone */ }
  }
}

/**
 * Run one write under the journal, if an engine carries one.
 *
 * @template T
 * @param {object} engine - the SSH engine (may have `operations`).
 * @param {{kind: string, target: string, detail?: string}} spec
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
export async function withOperationJournal (engine, spec, run) {
  const journal = engine?.operations
  if (journal === undefined || typeof journal.begin !== 'function') return await run()
  const record = journal.begin(spec)
  try {
    const result = await run()
    journal.settle(record, 'committed')
    return result
  } catch (error) {
    journal.settle(record, operationOutcomeFor(error), error)
    throw error
  }
}
