/**
 * Bounded command audit ring: what this plugin actually ran.
 *
 * Extracted from `engine.js` so the connection class stays under the
 * 2000-line source limit.
 */

import { randomUUID } from 'node:crypto'
import { redactCommand } from '../core/diagnostics.js'
import { AUDIT_CAPACITY, AUDIT_MAX_CAPACITY, AUDIT_MIN_CAPACITY } from './audit-limits.js'

// ---------------------------------------------------------------------------
// Command audit: what this plugin actually ran
// ---------------------------------------------------------------------------
//
// The engine that decides a command may run records that it did. This is a
// RECORD, not a sandbox: the plugin cannot confine a remote command running as
// the login user. It is a separate ring from diagnostics so event bursts and
// command bursts cannot flush each other. Redaction happens on export
// (`exportText`, support bundle), not on write; output is not recorded.

/** Entries kept. Enough for a session's worth of work, small enough to export. */
export { AUDIT_CAPACITY, AUDIT_MAX_CAPACITY, AUDIT_MIN_CAPACITY } from './audit-limits.js'

// Re-exported so callers that treat command redaction as part of the audit need
// not know it moved.
export { redactCommand }

/** Longest command retained; the rest is truncated with a marker. */
const MAX_COMMAND_CHARS = 400

/** Longest error string retained. */
const MAX_ERROR_CHARS = 200

/** Longest session id retained. Ids from the Host are slugs, not sentences. */
const MAX_SESSION_CHARS = 64

/** Where an audited command came from; a bounded vocabulary, never free text. */
export const AUDIT_ORIGINS = ['probe', 'tool', 'background', 'shell', 'terminal', 'transfer', 'fs', 'route', 'test', 'other']

/** Normalize an origin, falling back to the channel when one is explicit. */
function normalizeOrigin (value, channel) {
  if (typeof value === 'string' && AUDIT_ORIGINS.includes(value)) return value
  if (channel === 'shell' || channel === 'terminal' || channel === 'background') return channel
  return 'other'
}


/** Cut a string to a bound, marking truncation. */
function bounded (value, limit) {
  const text = String(value ?? '')
  if (text.length <= limit) return text
  return `${text.slice(0, limit - 3)}...`
}

/**
 * One audited command.
 *
 * @typedef {object} AuditEntry
 * @property {number} seq - monotonic id; survives ring eviction.
 * @property {number} at - epoch ms when the run STARTED.
 * @property {string} alias - host alias.
 * @property {string} command - redacted, bounded command line.
 * @property {string} [cwd] - remote working directory, when given.
 * @property {'exec'|'shell'|'terminal'|'background'} channel - how it ran.
 * @property {'probe'|'tool'|'background'|'shell'|'terminal'|'transfer'|'fs'|'route'|'test'|'other'} [origin] - which caller asked for it.
 * @property {number} durationMs - wall clock.
 * @property {number|null} exitCode - the status, or null when unknown.
 * @property {boolean} timedOut - whether the budget expired.
 * @property {boolean} [outcomeUnknown] - the connection died; it may have run.
 * @property {string} [error] - redacted failure text.
 * @property {boolean} [refused] - the mode gate refused it, so nothing ran.
 * @property {string} [sessionId] - the conversation that asked, when known.
 */

/**
 * The bounded audit ring: plain objects, and `record()` never throws because a
 * log that can fail the command it describes is worse than no log.
 */
export class CommandAudit {
  /** @param {number} [capacity] - entries to keep. */
  constructor (capacity = AUDIT_CAPACITY) {
    /** @type {AuditEntry[]} */
    this.entries = []
    this.capacity = Number.isInteger(capacity) && capacity > 0 ? capacity : AUDIT_CAPACITY
    /** Monotonic counter kept outside the array so `seq` keeps increasing after eviction. */
    this.sequence = 0
    /** Identity of this process's writer; `id` is unique across processes with it. */
    this.writerId = randomUUID()
    /**
     * Called after every retained change (record, capacity, restore, clear);
     * callbacks run in try/catch so a broken writer cannot fail a command.
     * The argument is the newly recorded entry, or undefined for other changes.
     * @type {((entry?: AuditEntry) => void) | undefined}
     */
    this.onChange = undefined
  }

  #changed (entry) {
    try {
      this.onChange?.(entry)
    } catch { /* the log never fails the command it describes */ }
  }

  /**
   * Append one command. The command is stored raw (it is the user's own record)
   * and masked only at exports; length bounds still apply.
   */
  record (entry) {
    try {
      this.sequence += 1
      const stored = {
        seq: this.sequence,
        id: `${this.writerId}:${this.sequence}`,
        writerId: this.writerId,
        at: Number.isFinite(entry?.at) ? entry.at : Date.now(),
        alias: String(entry?.alias ?? ''),
        command: bounded(entry?.command, MAX_COMMAND_CHARS),
        channel: entry?.channel === 'shell' || entry?.channel === 'terminal' || entry?.channel === 'background' ? entry.channel : 'exec',
        origin: normalizeOrigin(entry?.origin, entry?.channel),
        durationMs: Number.isFinite(entry?.durationMs) ? Math.max(0, Math.round(entry.durationMs)) : 0,
        exitCode: typeof entry?.exitCode === 'number' ? entry.exitCode : null,
        timedOut: entry?.timedOut === true,
      }
      if (typeof entry?.cwd === 'string' && entry.cwd !== '') stored.cwd = bounded(entry.cwd, 200)
      if (typeof entry?.sessionId === 'string' && entry.sessionId !== '') stored.sessionId = bounded(entry.sessionId, MAX_SESSION_CHARS)
      if (entry?.outcomeUnknown === true) stored.outcomeUnknown = true
      if (entry?.refused === true) stored.refused = true
      if (typeof entry?.error === 'string' && entry.error !== '') stored.error = bounded(entry.error, MAX_ERROR_CHARS)
      this.entries.push(stored)
      if (this.entries.length > this.capacity) this.entries.splice(0, this.entries.length - this.capacity)
      this.#changed(stored)
      return stored
    } catch {
      return undefined
    }
  }

  /**
   * Change how many entries are kept, trimming immediately; the only writer of
   * `capacity` so the retention setting and the ring cannot drift.
   * @returns {number} the capacity actually in force.
   */
  setCapacity (capacity) {
    const next = Number.isInteger(capacity) && capacity >= AUDIT_MIN_CAPACITY && capacity <= AUDIT_MAX_CAPACITY
      ? capacity
      : AUDIT_CAPACITY
    this.capacity = next
    if (this.entries.length > next) this.entries.splice(0, this.entries.length - next)
    this.#changed()
    return next
  }

  /**
   * Seed the ring from persisted rows through the same field bounds as live
   * ones (the file is external input); redaction is not re-applied here.
   * @param {unknown} rows - parsed `entries`, expected to be an array.
   * @returns {number} how many survived validation.
   */
  restore (rows) {
    if (!Array.isArray(rows)) return 0
    const kept = []
    const seen = new Set()
    let ownSequence = 0
    for (const row of rows) {
      if (row === null || typeof row !== 'object') continue
      const seq = Number.isFinite(row.seq) ? Math.max(0, Math.round(row.seq)) : 0
      const writerId = typeof row.writerId === 'string' && row.writerId !== '' ? row.writerId : 'legacy'
      const id = typeof row.id === 'string' && row.id !== '' ? row.id : `${writerId}:${seq}`
      if (seen.has(id)) continue
      seen.add(id)
      const stored = {
        seq,
        id,
        writerId,
        at: Number.isFinite(row.at) ? row.at : Date.now(),
        alias: String(row.alias ?? ''),
        command: bounded(row.command, MAX_COMMAND_CHARS),
        channel: row.channel === 'shell' || row.channel === 'terminal' || row.channel === 'background' ? row.channel : 'exec',
        durationMs: Number.isFinite(row.durationMs) ? Math.max(0, Math.round(row.durationMs)) : 0,
        exitCode: typeof row.exitCode === 'number' ? row.exitCode : null,
        timedOut: row.timedOut === true,
      }
      if (typeof row.cwd === 'string' && row.cwd !== '') stored.cwd = bounded(row.cwd, 200)
      if (typeof row.origin === 'string' && AUDIT_ORIGINS.includes(row.origin)) stored.origin = row.origin
      else if (stored.channel === 'shell' || stored.channel === 'terminal' || stored.channel === 'background') stored.origin = stored.channel
      if (typeof row.sessionId === 'string' && row.sessionId !== '') stored.sessionId = bounded(row.sessionId, MAX_SESSION_CHARS)
      if (row.outcomeUnknown === true) stored.outcomeUnknown = true
      if (row.refused === true) stored.refused = true
      if (typeof row.error === 'string' && row.error !== '') stored.error = bounded(row.error, MAX_ERROR_CHARS)
      kept.push(stored)
      if (writerId === this.writerId) ownSequence = Math.max(ownSequence, seq)
    }
    kept.sort((left, right) => {
      const at = (Number(left.at) || 0) - (Number(right.at) || 0)
      if (at !== 0) return at
      const writer = String(left.writerId).localeCompare(String(right.writerId))
      if (writer !== 0) return writer
      return left.seq - right.seq
    })
    this.entries = kept.slice(-this.capacity)
    // Continue this writer's own sequence; another process's seq values must
    // not make this process reuse or leap over its own ids.
    this.sequence = ownSequence
    return this.entries.length
  }

  /** Retained entries oldest first, as copies. @returns {AuditEntry[]} */
  list (limit) {
    const all = this.entries.map(entry => ({ ...entry }))
    if (typeof limit === 'number' && limit > 0) return all.slice(-limit)
    return all
  }

  /** Rows for one host only, as copies (oldest first). */
  listFor (alias, limit) {
    const rows = this.entries.filter(entry => entry.alias === alias).map(entry => ({ ...entry }))
    if (typeof limit === 'number' && limit > 0) return rows.slice(-limit)
    return rows
  }

  /**
   * Rows one conversation asked for; the session id is the join key because a
   * workspace is a set of sessions and one host can carry several workspaces.
   * @param {string} sessionId - the conversation's id.
   * @param {number} [limit] - newest N.
   * @returns {AuditEntry[]} copies, oldest first.
   */
  listForSession (sessionId, limit) {
    const rows = this.entries.filter(entry => entry.sessionId === sessionId).map(entry => ({ ...entry }))
    if (typeof limit === 'number' && limit > 0) return rows.slice(-limit)
    return rows
  }

  /**
   * Portable text form for the diagnostic report. This is the masking boundary:
   * the ring keeps raw commands, anything leaving the machine is redacted.
   */
  exportText (limit = 50) {
    const entries = this.list(limit)
    if (entries.length === 0) return 'no remote commands recorded'
    const lines = [`commands: ${entries.length} of ${this.entries.length} in the ring`, '']
    for (const entry of entries) {
      const when = new Date(entry.at).toISOString()
      const status = entry.refused === true
        ? 'refused'
        : entry.outcomeUnknown === true
          ? 'outcome unknown'
          : entry.timedOut
            ? 'timed out'
            : `exit ${entry.exitCode === null ? 'null' : entry.exitCode}`
      const where = entry.cwd === undefined ? '' : ` (cwd ${redactCommand(entry.cwd)})`
      lines.push(`#${entry.seq} ${when} ${entry.alias} ${entry.channel} ${entry.origin ?? 'unmarked'} ${status} ${entry.durationMs}ms${where}`)
      lines.push(`  ${redactCommand(entry.command)}`)
      if (entry.error !== undefined) lines.push(`  error: ${redactCommand(entry.error)}`)
    }
    return lines.join('\n')
  }

  /** Drop everything. */
  clear () {
    this.entries.length = 0
    this.#changed()
  }
}
