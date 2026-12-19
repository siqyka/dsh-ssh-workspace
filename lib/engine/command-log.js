/**
 * The command audit on disk: append-only JSONL segments with fixed rotation.
 *
 * The ring in `engine.js` answers "what ran on this machine since the plugin
 * started". This module is the durable half: one active JSONL segment plus
 * three rotated segments, all bounded by a row limit and a user-configurable
 * byte budget.
 *
 * The important properties:
 *
 *  - normal writes APPEND lines under one cross-process lock, never replace
 *    the whole document;
 *  - four segments at most (`dsh-ssh-commands.jsonl`, `.1.jsonl` … `.3.jsonl`),
 *    rotating oldest-first and dropping the oldest segment;
 *  - both limits are strict after every flush: bytes <= diskBytes (default
 *    4 MiB) and rows <= retention. Byte trimming drops whole old segments
 *    first; row trimming drops whole old segments first and only atomically
 *    rewrites the oldest segment when its row count exceeds the excess;
 *  - every row has an `id` (`writerId:seq`) so reads merge this process's ring
 *    with other processes' segments without duplicates.
 *
 * Failure is never the command's problem: the pending queue survives a failed
 * flush and retries with backoff. A legacy `dsh-ssh-commands.json` is migrated
 * on load/first flush and removed only after the new lines are durable.
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import * as path from 'node:path'
import { writeFileAtomic } from '../core/atomic-write.js'
import { KINDS } from '../core/diagnostics.js'
import { withFileLock } from '../core/file-lock.js'
import {
  AUDIT_CAPACITY,
  AUDIT_DISK_BYTES_DEFAULT,
  AUDIT_DISK_BYTES_MAX,
  AUDIT_DISK_BYTES_MIN,
  AUDIT_LINE_MAX_BYTES,
  AUDIT_MAX_CAPACITY,
  AUDIT_MIN_CAPACITY,
  AUDIT_PENDING_MAX,
  AUDIT_SEGMENTS,
} from './audit-limits.js'

/** Directory under `$DSH_HOME` that holds this plugin's state. */
export const COMMAND_LOG_DIR = 'dsh-ssh-workspace'

/** Active segment file name within that directory. */
export const COMMAND_LOG_FILE = 'dsh-ssh-commands.jsonl'

/** Legacy whole-document file name, read only for migration. */
export const LEGACY_COMMAND_LOG_FILE = 'dsh-ssh-commands.json'

/** Segment cache file name. */
export const COMMAND_LOG_INDEX_FILE = 'dsh-ssh-commands.index.json'

/** Legacy document ceiling, kept for the old serializer/tests. */
export const MAX_LOG_BYTES = 512 * 1024

/** Debounce window: a burst of commands writes once, not once per command. */
export const LOG_FLUSH_DELAY_MS = 500

/** The document's shape version. */
export const LOG_VERSION = 1

/** Where the active command log lives for one DSH home. */
export function commandLogPath (home) {
  if (typeof home !== 'string' || home.trim() === '') return undefined
  return path.join(home, COMMAND_LOG_DIR, COMMAND_LOG_FILE)
}

/** Path of a JSONL segment: 0 is active, 1..3 are rotated newest to oldest. */
export function segmentPath (file, index) {
  const base = baseOf(file)
  return index === 0 ? `${base}.jsonl` : `${base}.${index}.jsonl`
}

/** The legacy single-document path beside the JSONL segments. */
export function legacyCommandLogPath (file) {
  return `${baseOf(file)}.json`
}

/** The optional segment cache path. */
export function commandLogIndexPath (file) {
  return `${baseOf(file)}.index.json`
}

/** Strip the active or legacy suffix to get the common base path. */
function baseOf (file) {
  if (file.endsWith('.jsonl')) return file.slice(0, -'.jsonl'.length)
  if (file.endsWith('.json')) return file.slice(0, -'.json'.length)
  return file
}

/** Serialize one row as a JSONL line. */
export function commandLogLine (row) {
  return `${JSON.stringify({ ...row, v: LOG_VERSION })}\n`
}

/** Serialize rows as JSONL text. */
export function serializeCommandLogLines (rows) {
  return rows.map(commandLogLine).join('')
}

/** Parse one JSONL line, or null when it is blank/malformed/unknown. */
export function parseCommandLogLine (line) {
  if (typeof line !== 'string' || line.trim() === '') return null
  try {
    const parsed = JSON.parse(line)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    if (parsed.v !== undefined && parsed.v !== LOG_VERSION) return null
    const { v, ...row } = parsed
    void v
    return row
  } catch {
    return null
  }
}

/** Parse JSONL text, skipping blank and malformed lines. */
export function parseCommandLogLines (text) {
  if (typeof text !== 'string' || text === '') return []
  const rows = []
  for (const line of text.split(/\r?\n/u)) {
    const row = parseCommandLogLine(line)
    if (row !== null) rows.push(row)
  }
  return rows
}

/**
 * Serialize the legacy whole-document form, trimming oldest rows to fit.
 * Kept for migration compatibility and the pre-JSONL tests.
 */
export function serializeCommandLog (entries) {
  let rows = Array.isArray(entries) ? entries : []
  for (;;) {
    const text = JSON.stringify({ version: LOG_VERSION, entries: rows })
    if (Buffer.byteLength(text, 'utf8') <= MAX_LOG_BYTES || rows.length <= 1) return { text, entries: rows }
    rows = rows.slice(Math.max(1, Math.ceil(rows.length / 10)))
  }
}

/**
 * Parse the legacy whole-document form. A malformed document is "no rows".
 */
export function parseCommandLog (text) {
  try {
    const parsed = JSON.parse(text)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return []
    if (parsed.version !== LOG_VERSION) return []
    if (!Array.isArray(parsed.entries)) return []
    return parsed.entries
  } catch {
    // A caller may hand us JSONL; the line parser is the honest fallback.
    return parseCommandLogLines(text)
  }
}

/** Stable identity for one row. */
function rowKey (row) {
  if (typeof row?.id === 'string' && row.id !== '') return row.id
  if (row !== null && typeof row === 'object') {
    const writerId = typeof row.writerId === 'string' && row.writerId !== '' ? row.writerId : 'legacy'
    const seq = Number.isFinite(row.seq) ? Math.max(0, Math.round(row.seq)) : 0
    return `${writerId}:${seq}`
  }
  return JSON.stringify(row)
}

/** Order rows by timestamp, writer, then per-writer sequence. */
function compareRows (left, right) {
  const at = (Number(left.at) || 0) - (Number(right.at) || 0)
  if (at !== 0) return at
  const writer = String(left.writerId ?? '').localeCompare(String(right.writerId ?? ''))
  if (writer !== 0) return writer
  return (Number(left.seq) || 0) - (Number(right.seq) || 0)
}

/**
 * Merge rows from disk with the rows this process holds, deduplicated by id.
 * `current` rows win when the same id appears in both.
 */
export function mergeCommandLogRows (existing, current, limit) {
  const rows = new Map()
  for (const row of [...existing, ...current]) {
    if (row === null || typeof row !== 'object') continue
    rows.set(rowKey(row), row)
  }
  const merged = [...rows.values()].sort(compareRows)
  return Number.isInteger(limit) && limit > 0 ? merged.slice(-limit) : merged
}

/** Last known file size, or 0 when the file does not exist. */
function fileSize (file) {
  try { return statSync(file).size } catch { return 0 }
}

/** Strip internal identity and version keys before a row leaves the plugin. */
export function publicAuditRow (row) {
  if (row === null || typeof row !== 'object') return row
  const { id: _id, writerId: _writerId, v: _v, ...rest } = row
  void _id
  void _writerId
  void _v
  return rest
}

/** The writer. */
export class CommandLog {
  /**
   * @param {object} options
   * @param {string|undefined} options.file - active JSONL path; undefined disables it.
   * @param {{ list: (limit?: number) => object[], capacity?: number, sequence?: number, onChange?: Function }} options.audit
   * @param {{ warn?: (message: string) => void }} [options.logger]
   * @param {{ record?: (kind: string, message: string) => void }} [options.diagnostics]
   * @param {number} [options.delayMs]
   * @param {number} [options.retention]
   * @param {number} [options.diskBytes]
   */
  constructor (options) {
    this.file = options?.file
    this.audit = options?.audit
    this.logger = options?.logger
    this.diagnostics = options?.diagnostics
    this.delayMs = Number.isFinite(options?.delayMs) ? Math.max(0, options.delayMs) : LOG_FLUSH_DELAY_MS
    this.retention = normalizeRetention(options?.retention, this.audit?.capacity)
    this.diskBytes = normalizeDiskBytes(options?.diskBytes)
    /** @type {object[]} */
    this.pending = []
    /** @type {NodeJS.Timeout|undefined} */
    this.timer = undefined
    this.disposed = false
    this.lastError = undefined
    this.retryDelay = 250
  }

  /** Queue one record; the ring's onChange hands us the complete row. */
  enqueue (entry) {
    if (this.disposed || this.file === undefined) return
    if (entry === null || typeof entry !== 'object') return
    const lineBytes = Buffer.byteLength(commandLogLine(entry), 'utf8')
    if (lineBytes > AUDIT_LINE_MAX_BYTES) {
      this.warn(`dropped an audit row larger than ${AUDIT_LINE_MAX_BYTES} bytes`)
      return
    }
    this.pending.push({ ...entry })
    if (this.pending.length > AUDIT_PENDING_MAX) {
      this.pending.splice(0, this.pending.length - AUDIT_PENDING_MAX)
      this.warn(`the audit pending queue exceeded ${AUDIT_PENDING_MAX}; dropped the oldest row`)
    }
    this.schedule()
  }

  /** Queue one debounced write. */
  schedule () {
    if (this.disposed || this.file === undefined || this.timer !== undefined) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.flush()
    }, this.delayMs)
    this.timer.unref?.()
  }

  /** Schedule a retry after a failed flush, preserving pending rows. */
  scheduleRetry () {
    if (this.disposed || this.file === undefined || this.timer !== undefined) return
    const delay = this.retryDelay
    this.retryDelay = this.retryDelay < 1000 ? 1000 : 2000
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.flush()
    }, delay)
    this.timer.unref?.()
  }

  /** Read all disk rows (migrating a legacy document first when present). */
  load () {
    if (this.file === undefined) return []
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 })
      return withFileLock(this.file, () => {
        this.cleanupTempsLocked()
        this.migrateLegacyLocked()
        this.repairTailLocked()
        return this.readAllRowsLocked()
      }, { label: 'command audit' })
    } catch (error) {
      if (error?.code !== 'ENOENT') this.warn(`could not read the command log: ${error instanceof Error ? error.message : String(error)}`)
      return []
    }
  }

  /** Append pending rows, rotate, and enforce both ceilings in one lock. */
  flush () {
    if (this.disposed || this.file === undefined || this.audit === undefined) return false
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    let wrote = false
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 })
      withFileLock(this.file, () => {
        this.cleanupTempsLocked()
        let changed = this.migrateLegacyLocked()
        changed = this.repairTailLocked() || changed
        const rows = this.pending.slice()
        if (rows.length > 0) {
          const before = fileSize(segmentPath(this.file, 0))
          try {
            if (this.appendRowsLocked(rows)) {
              wrote = true
              changed = true
            }
          } catch (error) {
            // Roll back a partial append so the retained pending rows can be
            // retried without turning into duplicates on disk.
            try {
              if (existsSync(segmentPath(this.file, 0))) truncateSync(segmentPath(this.file, 0), before)
            } catch { /* best effort rollback */ }
            throw error
          }
        }
        if (wrote) this.pending.splice(0, rows.length)
        changed = this.trimLocked() || changed
        if (changed) this.writeIndexLocked()
      }, { label: 'command audit' })
      this.lastError = undefined
      this.retryDelay = 250
      return wrote
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
      this.warn(`could not write the command log: ${this.lastError}`)
      this.scheduleRetry()
      return false
    }
  }

  /** Apply a new retention/disk budget and trim immediately. */
  configure (patch = {}) {
    if (Object.prototype.hasOwnProperty.call(patch, 'retention')) {
      this.retention = normalizeRetention(patch.retention, this.retention)
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'diskBytes')) {
      this.diskBytes = normalizeDiskBytes(patch.diskBytes)
    }
    this.trimNow()
    return { retention: this.retention, diskBytes: this.diskBytes }
  }

  /** Enforce both ceilings now, even when no new rows are pending. */
  trimNow () {
    if (this.disposed || this.file === undefined) return false
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 })
      const changed = withFileLock(this.file, () => {
        this.cleanupTempsLocked()
        this.migrateLegacyLocked()
        this.repairTailLocked()
        const trimmed = this.trimLocked()
        if (trimmed) this.writeIndexLocked()
        return trimmed
      }, { label: 'command audit' })
      this.lastError = undefined
      return changed
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
      this.warn(`could not trim the command log: ${this.lastError}`)
      return false
    }
  }

  /** Merge disk segments with this process's ring and return the public view. */
  readRows (options = {}) {
    const retention = normalizeRetention(options.retention, this.retention)
    const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : undefined
    const sessionId = typeof options.sessionId === 'string' && options.sessionId !== '' ? options.sessionId : undefined
    let diskRows = []
    if (this.file !== undefined) {
      try {
        diskRows = withFileLock(this.file, () => this.readAllRowsLocked(), { label: 'command audit' })
      } catch (error) {
        this.warn(`could not read the command log: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const memoryRows = typeof this.audit?.list === 'function' ? this.audit.list() : []
    const merged = mergeCommandLogRows(diskRows, memoryRows, retention)
    const filtered = sessionId === undefined ? merged : merged.filter(row => row.sessionId === sessionId)
    const total = filtered.length
    return { entries: limit === undefined ? filtered : filtered.slice(-limit), total }
  }

  /** Total bytes currently occupied by the four segments. */
  diskUsage () {
    if (this.file === undefined) return 0
    let total = 0
    for (let index = 0; index < AUDIT_SEGMENTS; index += 1) total += fileSize(segmentPath(this.file, index))
    return total
  }

  /** Cancel a pending flush, write what is there, and stop listening. */
  dispose () {
    if (this.disposed) return
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    this.flush()
    this.disposed = true
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  /** Append rows to the active segment, rotating when it reaches one quarter. */
  appendRowsLocked (rows) {
    const active = segmentPath(this.file, 0)
    const segmentBytes = Math.max(1, Math.floor(this.diskBytes / AUDIT_SEGMENTS))
    let activeSize = fileSize(active)
    let wrote = false
    for (const row of rows) {
      const line = commandLogLine(row)
      if (activeSize >= segmentBytes) {
        this.rotateLocked()
        activeSize = 0
      }
      const fd = openSync(active, 'a', 0o600)
      try {
        writeSync(fd, line)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      activeSize += Buffer.byteLength(line, 'utf8')
      wrote = true
      if (activeSize >= segmentBytes) {
        this.rotateLocked()
        activeSize = 0
      }
    }
    return wrote
  }

  /** Delete `.3`, shift `.2 -> .3`, `.1 -> .2`, active -> `.1`, create empty active. */
  rotateLocked () {
    const replace = (from, to) => {
      if (!existsSync(from)) return
      try { unlinkSync(to) } catch { /* target absent */ }
      renameSync(from, to)
    }
    const oldest = segmentPath(this.file, AUDIT_SEGMENTS - 1)
    try { unlinkSync(oldest) } catch { /* absent is fine */ }
    for (let index = AUDIT_SEGMENTS - 2; index >= 1; index -= 1) {
      replace(segmentPath(this.file, index), segmentPath(this.file, index + 1))
    }
    const active = segmentPath(this.file, 0)
    if (existsSync(active) && fileSize(active) > 0) replace(active, segmentPath(this.file, 1))
    writeFileSync(active, '', { encoding: 'utf8', mode: 0o600 })
  }

  /** Read every segment oldest-first, deduplicated by id. */
  readAllRowsLocked () {
    const rows = new Map()
    for (let index = AUDIT_SEGMENTS - 1; index >= 0; index -= 1) {
      const target = segmentPath(this.file, index)
      let text
      try { text = readFileSync(target, 'utf8') } catch { continue }
      for (const row of parseCommandLogLines(text)) rows.set(rowKey(row), row)
    }
    return [...rows.values()].sort(compareRows)
  }

  /** Read every segment as `{index, path, exists, bytes, rows}` for trimming. */
  scanSegmentsLocked () {
    const stats = []
    for (let index = 0; index < AUDIT_SEGMENTS; index += 1) {
      const target = segmentPath(this.file, index)
      let text
      try { text = readFileSync(target, 'utf8') } catch { continue }
      stats.push({ index, path: target, exists: true, bytes: Buffer.byteLength(text, 'utf8'), rows: parseCommandLogLines(text) })
    }
    return stats
  }

  /** Enforce bytes and rows, deleting whole old segments before rewriting one. */
  trimLocked () {
    let changed = false
    for (;;) {
      const stats = this.scanSegmentsLocked()
      const totalBytes = stats.reduce((sum, segment) => sum + segment.bytes, 0)
      if (totalBytes <= this.diskBytes) break
      const oldest = stats.filter(segment => segment.index > 0 && segment.bytes > 0).sort((left, right) => right.index - left.index)[0]
      if (oldest !== undefined) {
        unlinkSync(oldest.path)
        changed = true
        continue
      }
      const active = stats.find(segment => segment.index === 0)
      if (active === undefined) break
      const rows = this.rowsFittingBytes(active.rows)
      this.rewriteSegmentLocked(0, rows)
      changed = true
      break
    }
    for (;;) {
      const stats = this.scanSegmentsLocked()
      const totalRows = stats.reduce((sum, segment) => sum + segment.rows.length, 0)
      if (totalRows <= this.retention) break
      const excess = totalRows - this.retention
      const oldest = stats.filter(segment => segment.index > 0 && segment.rows.length > 0).sort((left, right) => right.index - left.index)[0]
      if (oldest !== undefined) {
        if (oldest.rows.length <= excess) unlinkSync(oldest.path)
        else this.rewriteSegmentLocked(oldest.index, oldest.rows.slice(excess))
        changed = true
        continue
      }
      const active = stats.find(segment => segment.index === 0)
      if (active === undefined) break
      this.rewriteSegmentLocked(0, active.rows.length > excess ? active.rows.slice(excess) : [])
      changed = true
      break
    }
    return changed
  }

  /** Keep the newest rows whose serialized JSONL fits the disk budget. */
  rowsFittingBytes (rows) {
    let kept = rows.slice()
    while (kept.length > 0 && Buffer.byteLength(serializeCommandLogLines(kept), 'utf8') > this.diskBytes) {
      kept = kept.slice(1)
    }
    return kept
  }

  /** Atomically replace one segment, or remove it when it has no rows. */
  rewriteSegmentLocked (index, rows) {
    const target = segmentPath(this.file, index)
    if (rows.length === 0) {
      try { unlinkSync(target) } catch { /* absent */ }
      return
    }
    writeFileAtomic(target, serializeCommandLogLines(rows), { mode: 0o600 })
  }

  /** Migrate the legacy whole-document file, idempotently, under the lock. */
  migrateLegacyLocked () {
    const legacy = legacyCommandLogPath(this.file)
    if (!existsSync(legacy)) return false
    let text
    try { text = readFileSync(legacy, 'utf8') } catch (error) {
      this.warn(`could not read the legacy command log: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
    let parsed
    try { parsed = JSON.parse(text) } catch {
      this.warn(`left the malformed legacy command log at ${legacy} untouched`)
      return false
    }
    if (parsed === null || typeof parsed !== 'object' || parsed.version !== LOG_VERSION || !Array.isArray(parsed.entries)) {
      this.warn(`left the legacy command log at ${legacy} untouched: unknown or malformed document`)
      return false
    }
    const existing = new Set(this.scanSegmentsLocked().flatMap(segment => segment.rows.map(rowKey)))
    const rows = []
    for (const raw of parsed.entries) {
      if (raw === null || typeof raw !== 'object') continue
      const seq = Number.isFinite(raw.seq) ? Math.max(0, Math.round(raw.seq)) : 0
      const writerId = typeof raw.writerId === 'string' && raw.writerId !== '' ? raw.writerId : 'legacy'
      const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : `${writerId}:${seq}`
      if (existing.has(id)) {
        this.warn(`skipped a duplicate audit row while migrating ${legacy}: ${id}`)
        continue
      }
      existing.add(id)
      rows.push({ ...raw, seq, writerId, id })
    }
    if (rows.length > 0) this.appendRowsLocked(rows)
    try {
      unlinkSync(legacy)
    } catch (error) {
      this.warn(`could not remove the migrated legacy command log: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
    this.trimLocked()
    return true
  }

  /** Truncate a trailing partial line left by a process killed mid-write. */
  repairTailLocked () {
    let changed = false
    for (let index = 0; index < AUDIT_SEGMENTS; index += 1) {
      const target = segmentPath(this.file, index)
      let text
      try { text = readFileSync(target, 'utf8') } catch { continue }
      if (text === '' || text.endsWith('\n')) continue
      const cut = text.lastIndexOf('\n') + 1
      truncateSync(target, Buffer.byteLength(text.slice(0, cut), 'utf8'))
      this.warn(`trimmed a partial trailing line from ${path.basename(target)}`)
      changed = true
    }
    return changed
  }

  /** Remove staging files left by an interrupted atomic rewrite. */
  cleanupTempsLocked () {
    const directory = path.dirname(this.file)
    const base = path.basename(baseOf(this.file))
    let names
    try { names = readdirSync(directory) } catch { return }
    for (const name of names) {
      if (!name.startsWith(`${base}.`) || !name.includes('.tmp-')) continue
      try { unlinkSync(path.join(directory, name)) } catch { /* already gone */ }
    }
  }

  /** Best-effort segment cache; a failed cache write never fails the audit. */
  writeIndexLocked () {
    try {
      const stats = this.scanSegmentsLocked().map(segment => ({ index: segment.index, bytes: segment.bytes, rows: segment.rows.length }))
      writeFileAtomic(commandLogIndexPath(this.file), JSON.stringify({ version: LOG_VERSION, segments: stats }), { mode: 0o600 })
    } catch (error) {
      this.warn(`could not write the command log index: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  warn (message) {
    try {
      this.logger?.warn?.(`ssh-workspace: ${message}`)
    } catch { /* logging never fails the caller */ }
    try {
      this.diagnostics?.record?.(KINDS.degraded, message)
    } catch { /* diagnostics must never fail the caller */ }
  }
}

/** Normalize a retention value against the shared bounds. */
function normalizeRetention (value, fallback) {
  if (Number.isInteger(value) && value >= AUDIT_MIN_CAPACITY && value <= AUDIT_MAX_CAPACITY) return value
  if (Number.isInteger(fallback) && fallback >= AUDIT_MIN_CAPACITY && fallback <= AUDIT_MAX_CAPACITY) return fallback
  return AUDIT_CAPACITY
}

/** Normalize a disk budget against the shared bounds. */
function normalizeDiskBytes (value) {
  if (Number.isInteger(value) && value >= AUDIT_DISK_BYTES_MIN && value <= AUDIT_DISK_BYTES_MAX) return value
  return AUDIT_DISK_BYTES_DEFAULT
}
