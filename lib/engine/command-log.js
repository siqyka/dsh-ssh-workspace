import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  statSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
  writeSync
} from "node:fs";
import * as path from "node:path";
import { writeFileAtomic } from "../core/atomic-write.js";
import { KINDS } from "../core/diagnostics.js";
import { withFileLock } from "../core/file-lock.js";
import {
  AUDIT_CAPACITY,
  AUDIT_DISK_BYTES_DEFAULT,
  AUDIT_DISK_BYTES_MAX,
  AUDIT_DISK_BYTES_MIN,
  AUDIT_LINE_MAX_BYTES,
  AUDIT_MAX_CAPACITY,
  AUDIT_MIN_CAPACITY,
  AUDIT_PENDING_MAX,
  AUDIT_SEGMENTS
} from "./audit-limits.js";
const COMMAND_LOG_DIR = "dsh-ssh-workspace";
const COMMAND_LOG_FILE = "dsh-ssh-commands.jsonl";
const LEGACY_COMMAND_LOG_FILE = "dsh-ssh-commands.json";
const COMMAND_LOG_INDEX_FILE = "dsh-ssh-commands.index.json";
const MAX_LOG_BYTES = 512 * 1024;
const LOG_FLUSH_DELAY_MS = 500;
const LOG_VERSION = 1;
function commandLogPath(home) {
  if (typeof home !== "string" || home.trim() === "") return void 0;
  return path.join(home, COMMAND_LOG_DIR, COMMAND_LOG_FILE);
}
function segmentPath(file, index) {
  const base = baseOf(file);
  return index === 0 ? `${base}.jsonl` : `${base}.${index}.jsonl`;
}
function legacyCommandLogPath(file) {
  return `${baseOf(file)}.json`;
}
function commandLogIndexPath(file) {
  return `${baseOf(file)}.index.json`;
}
function baseOf(file) {
  if (file.endsWith(".jsonl")) return file.slice(0, -".jsonl".length);
  if (file.endsWith(".json")) return file.slice(0, -".json".length);
  return file;
}
function commandLogLine(row) {
  return `${JSON.stringify({ ...row, v: LOG_VERSION })}
`;
}
function serializeCommandLogLines(rows) {
  return rows.map(commandLogLine).join("");
}
function parseCommandLogLine(line) {
  if (typeof line !== "string" || line.trim() === "") return null;
  try {
    const parsed = JSON.parse(line);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (parsed.v !== void 0 && parsed.v !== LOG_VERSION) return null;
    const { v, ...row } = parsed;
    void v;
    return row;
  } catch {
    return null;
  }
}
function parseCommandLogLinesWithStats(text) {
  if (typeof text !== "string" || text === "") return { rows: [], skipped: 0 };
  const rows = [];
  let skipped = 0;
  for (const line of text.split(/\r?\n/u)) {
    if (line.trim() === "") continue;
    const row = parseCommandLogLine(line);
    if (row === null) skipped += 1;
    else rows.push(row);
  }
  return { rows, skipped };
}
function parseCommandLogLines(text) {
  return parseCommandLogLinesWithStats(text).rows;
}
function serializeCommandLog(entries) {
  let rows = Array.isArray(entries) ? entries : [];
  for (; ; ) {
    const text = JSON.stringify({ version: LOG_VERSION, entries: rows });
    if (Buffer.byteLength(text, "utf8") <= MAX_LOG_BYTES || rows.length <= 1) return { text, entries: rows };
    rows = rows.slice(Math.max(1, Math.ceil(rows.length / 10)));
  }
}
function parseCommandLog(text) {
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    if (parsed.version !== LOG_VERSION) return [];
    if (!Array.isArray(parsed.entries)) return [];
    return parsed.entries;
  } catch {
    return parseCommandLogLines(text);
  }
}
function rowKey(row) {
  if (typeof row?.id === "string" && row.id !== "") return row.id;
  if (row !== null && typeof row === "object") {
    const writerId = typeof row.writerId === "string" && row.writerId !== "" ? row.writerId : "legacy";
    const seq = Number.isFinite(row.seq) ? Math.max(0, Math.round(row.seq)) : 0;
    return `${writerId}:${seq}`;
  }
  return JSON.stringify(row);
}
function compareRows(left, right) {
  const at = (Number(left.at) || 0) - (Number(right.at) || 0);
  if (at !== 0) return at;
  const writer = String(left.writerId ?? "").localeCompare(String(right.writerId ?? ""));
  if (writer !== 0) return writer;
  return (Number(left.seq) || 0) - (Number(right.seq) || 0);
}
function mergeCommandLogRows(existing, current, limit) {
  const rows = /* @__PURE__ */ new Map();
  for (const row of [...existing, ...current]) {
    if (row === null || typeof row !== "object") continue;
    rows.set(rowKey(row), row);
  }
  const merged = [...rows.values()].sort(compareRows);
  return Number.isInteger(limit) && limit > 0 ? merged.slice(-limit) : merged;
}
function fileSize(file) {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}
function publicAuditRow(row) {
  if (row === null || typeof row !== "object") return row;
  const { id: _id, writerId: _writerId, v: _v, ...rest } = row;
  void _id;
  void _writerId;
  void _v;
  return rest;
}
class CommandLog {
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
  constructor(options) {
    this.file = options?.file;
    this.audit = options?.audit;
    this.logger = options?.logger;
    this.diagnostics = options?.diagnostics;
    this.delayMs = Number.isFinite(options?.delayMs) ? Math.max(0, options.delayMs) : LOG_FLUSH_DELAY_MS;
    this.retention = normalizeRetention(options?.retention, this.audit?.capacity);
    this.diskBytes = normalizeDiskBytes(options?.diskBytes);
    this.pending = [];
    this.timer = void 0;
    this.disposed = false;
    this.lastError = void 0;
    this.retryDelay = 250;
    this.staleWarned = false;
    this.warned = /* @__PURE__ */ new Set();
  }
  /** Queue one record; the ring's onChange hands us the complete row. */
  enqueue(entry) {
    if (this.disposed || this.file === void 0) return;
    if (entry === null || typeof entry !== "object") return;
    const lineBytes = Buffer.byteLength(commandLogLine(entry), "utf8");
    if (lineBytes > AUDIT_LINE_MAX_BYTES) {
      this.warn(`dropped an audit row larger than ${AUDIT_LINE_MAX_BYTES} bytes`);
      return;
    }
    this.pending.push({ ...entry });
    if (this.pending.length > AUDIT_PENDING_MAX) {
      this.pending.splice(0, this.pending.length - AUDIT_PENDING_MAX);
      this.warn(`the audit pending queue exceeded ${AUDIT_PENDING_MAX}; dropped the oldest row`);
    }
    this.schedule();
  }
  /** Queue one debounced write. */
  schedule() {
    if (this.disposed || this.file === void 0 || this.timer !== void 0) return;
    this.timer = setTimeout(() => {
      this.timer = void 0;
      this.flush();
    }, this.delayMs);
    this.timer.unref?.();
  }
  /** Schedule a retry after a failed flush, preserving pending rows. */
  scheduleRetry() {
    if (this.disposed || this.file === void 0 || this.timer !== void 0) return;
    const delay = this.retryDelay;
    this.retryDelay = Math.min(3e4, this.retryDelay < 1e3 ? 1e3 : this.retryDelay * 2);
    this.timer = setTimeout(() => {
      this.timer = void 0;
      this.flush();
    }, delay);
    this.timer.unref?.();
  }
  /** Read all disk rows (migrating a legacy document first when present). */
  load() {
    if (this.file === void 0) return [];
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 448 });
      const rows = withFileLock(this.file, () => {
        this.cleanupTempsLocked();
        this.enforcePermissionsLocked();
        this.migrateLegacyLocked();
        this.repairTailLocked();
        const stats = this.segmentStatsLocked();
        const trimmed = this.trimLocked(stats);
        this.writeIndexLocked(trimmed.stats);
        return this.readAllRowsLocked();
      }, { label: "command audit" });
      this.lastError = void 0;
      this.staleWarned = false;
      return rows;
    } catch (error) {
      if (error?.code !== "ENOENT") {
        const message = error instanceof Error ? error.message : String(error);
        this.lastError = message;
        if (error?.code === "LOCKED" && error?.stale === true) this.noteStale(message);
        else this.warn(`could not read the command log: ${message}`);
      }
      return [];
    }
  }
  /** Append pending rows, rotate, and enforce both ceilings in one lock. */
  flush() {
    if (this.disposed || this.file === void 0 || this.audit === void 0) return false;
    if (this.timer !== void 0) {
      clearTimeout(this.timer);
      this.timer = void 0;
    }
    let wrote = false;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 448 });
      withFileLock(this.file, () => {
        this.cleanupTempsLocked();
        let changed = this.migrateLegacyLocked();
        changed = this.repairTailLocked() || changed;
        const rows = this.pending.slice();
        if (rows.length > 0) {
          let written = 0;
          try {
            written = this.appendRowsLocked(rows);
          } catch (error) {
            const done = Number.isInteger(error?.written) ? error.written : 0;
            try {
              this.repairTailLocked();
            } catch {
            }
            if (done > 0) this.pending.splice(0, done);
            throw error;
          }
          if (written > 0) {
            wrote = true;
            changed = true;
            this.pending.splice(0, written);
          }
        }
        const trimmed = this.trimLocked(this.segmentStatsLocked());
        changed = trimmed.changed || changed;
        if (changed) this.writeIndexLocked(trimmed.stats);
      }, { label: "command audit" });
      this.lastError = void 0;
      this.retryDelay = 250;
      this.staleWarned = false;
      return wrote;
    } catch (error) {
      this.handleWriteError(error, "could not write the command log");
      return false;
    }
  }
  /** Apply a new retention/disk budget and trim immediately. */
  configure(patch = {}) {
    if (Object.prototype.hasOwnProperty.call(patch, "retention")) {
      this.retention = normalizeRetention(patch.retention, this.retention);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "diskBytes")) {
      this.diskBytes = normalizeDiskBytes(patch.diskBytes);
    }
    this.trimNow();
    return { retention: this.retention, diskBytes: this.diskBytes };
  }
  /** Enforce both ceilings now, even when no new rows are pending. */
  trimNow() {
    if (this.disposed || this.file === void 0) return false;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 448 });
      const changed = withFileLock(this.file, () => {
        this.cleanupTempsLocked();
        const migrated = this.migrateLegacyLocked();
        const repaired = this.repairTailLocked();
        const trimmed = this.trimLocked(this.segmentStatsLocked());
        if (migrated || repaired || trimmed.changed) this.writeIndexLocked(trimmed.stats);
        return trimmed.changed || migrated || repaired;
      }, { label: "command audit" });
      this.lastError = void 0;
      this.retryDelay = 250;
      this.staleWarned = false;
      return changed;
    } catch (error) {
      this.handleWriteError(error, "could not trim the command log", { retry: false });
      return false;
    }
  }
  /** Merge disk segments with this process's ring and return the public view. */
  readRows(options = {}) {
    const retention = normalizeRetention(options.retention, this.retention);
    const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : void 0;
    const sessionId = typeof options.sessionId === "string" && options.sessionId !== "" ? options.sessionId : void 0;
    let diskRows = [];
    let diskError;
    if (this.file !== void 0) {
      try {
        diskRows = withFileLock(this.file, () => this.readAllRowsLocked(), { label: "command audit" });
      } catch (error) {
        diskError = error instanceof Error ? error.message : String(error);
        this.warn(`could not read the command log: ${diskError}`);
      }
    }
    const memoryRows = typeof this.audit?.list === "function" ? this.audit.list() : [];
    const merged = mergeCommandLogRows(diskRows, memoryRows, retention);
    const filtered = sessionId === void 0 ? merged : merged.filter((row) => row.sessionId === sessionId);
    const total = filtered.length;
    return {
      entries: limit === void 0 ? filtered : filtered.slice(-limit),
      total,
      ...diskError === void 0 ? {} : { diskError }
    };
  }
  /** Total bytes occupied by the segments plus an unmigrated legacy file. */
  diskUsage() {
    if (this.file === void 0) return 0;
    let total = 0;
    for (let index = 0; index < AUDIT_SEGMENTS; index += 1) total += fileSize(segmentPath(this.file, index));
    return total + fileSize(legacyCommandLogPath(this.file));
  }
  /** Cancel a pending flush, write what is there, and stop listening. */
  dispose() {
    if (this.disposed) return;
    if (this.timer !== void 0) {
      clearTimeout(this.timer);
      this.timer = void 0;
    }
    this.flush();
    if (this.pending.length > 0) this.flush();
    if (this.pending.length > 0) this.warn(`disposed with ${this.pending.length} unwritten audit row(s)`);
    this.disposed = true;
    if (this.timer !== void 0) {
      clearTimeout(this.timer);
      this.timer = void 0;
    }
  }
  /** Append rows to the active segment, rotating when it reaches one quarter. */
  appendRowsLocked(rows) {
    const active = segmentPath(this.file, 0);
    const segmentBytes = Math.max(1, Math.floor(this.diskBytes / AUDIT_SEGMENTS));
    let activeSize = fileSize(active);
    let fd;
    let written = 0;
    const closeFd = () => {
      if (fd === void 0) return;
      const current = fd;
      fd = void 0;
      try {
        fsyncSync(current);
      } finally {
        closeSync(current);
      }
    };
    try {
      for (const row of rows) {
        const line = commandLogLine(row);
        if (activeSize >= segmentBytes) {
          closeFd();
          this.rotateLocked();
          activeSize = 0;
        }
        if (fd === void 0) fd = openSync(active, "a", 384);
        writeAllSync(fd, line);
        activeSize += Buffer.byteLength(line, "utf8");
        written += 1;
        if (activeSize >= segmentBytes) {
          closeFd();
          this.rotateLocked();
          activeSize = 0;
        }
      }
      closeFd();
      return written;
    } catch (error) {
      try {
        closeFd();
      } catch {
      }
      if (error !== null && typeof error === "object") error.written = written;
      throw error;
    }
  }
  /** Delete `.3`, shift `.2 -> .3`, `.1 -> .2`, active -> `.1`, create empty active. */
  rotateLocked() {
    const replace = (from, to) => {
      if (!existsSync(from)) return;
      try {
        unlinkSync(to);
      } catch {
      }
      renameSync(from, to);
    };
    const oldest = segmentPath(this.file, AUDIT_SEGMENTS - 1);
    try {
      unlinkSync(oldest);
    } catch {
    }
    for (let index = AUDIT_SEGMENTS - 2; index >= 1; index -= 1) {
      replace(segmentPath(this.file, index), segmentPath(this.file, index + 1));
    }
    const active = segmentPath(this.file, 0);
    if (existsSync(active) && fileSize(active) > 0) replace(active, segmentPath(this.file, 1));
    writeFileSync(active, "", { encoding: "utf8", mode: 384 });
  }
  /** Read every segment oldest-first, deduplicated by id. */
  readAllRowsLocked() {
    const rows = /* @__PURE__ */ new Map();
    for (let index = AUDIT_SEGMENTS - 1; index >= 0; index -= 1) {
      const target = segmentPath(this.file, index);
      const segment = this.readSegmentFileLocked(target);
      if (segment === void 0) continue;
      for (const row of segment.rows) rows.set(rowKey(row), row);
    }
    return [...rows.values()].sort(compareRows);
  }
  /** Read one segment, reporting malformed lines once per file size. */
  readSegmentFileLocked(target) {
    let text;
    try {
      text = readFileSync(target, "utf8");
    } catch {
      return void 0;
    }
    const { rows, skipped } = parseCommandLogLinesWithStats(text);
    const bytes = Buffer.byteLength(text, "utf8");
    if (skipped > 0) {
      this.warnOnce(
        `bad-lines:${target}:${bytes}`,
        `skipped ${skipped} malformed audit line(s) in ${path.basename(target)}`
      );
    }
    return { rows, bytes };
  }
  /** Read the segment cache; only mismatched sizes are parsed again. */
  readIndexLocked() {
    try {
      const parsed = JSON.parse(readFileSync(commandLogIndexPath(this.file), "utf8"));
      if (parsed === null || typeof parsed !== "object" || parsed.version !== LOG_VERSION || !Array.isArray(parsed.segments)) return void 0;
      return parsed;
    } catch {
      return void 0;
    }
  }
  /** Segment sizes and row counts, trusting the index only when sizes match. */
  segmentStatsLocked() {
    const cached = this.readIndexLocked();
    const stats = [];
    for (let index = 0; index < AUDIT_SEGMENTS; index += 1) {
      const target = segmentPath(this.file, index);
      let size;
      try {
        size = statSync(target).size;
      } catch {
        continue;
      }
      const entry = cached?.segments?.find((item) => item?.index === index);
      if (entry !== void 0 && entry.bytes === size && Number.isInteger(entry.rows) && entry.rows >= 0) {
        stats.push({ index, path: target, bytes: size, rowCount: entry.rows, rows: void 0 });
        continue;
      }
      const segment = this.readSegmentFileLocked(target);
      if (segment === void 0) continue;
      stats.push({ index, path: target, bytes: segment.bytes, rowCount: segment.rows.length, rows: segment.rows });
    }
    return stats;
  }
  /** Rows of a cached segment, reading it only when its rows were not scanned. */
  rowsOfLocked(segment) {
    if (Array.isArray(segment.rows)) return segment.rows;
    const file = this.readSegmentFileLocked(segment.path);
    return file === void 0 ? [] : file.rows;
  }
  /** Enforce bytes and rows, deleting whole old segments before rewriting one. */
  trimLocked(initialStats) {
    const bytes = this.trimBytesLocked(initialStats ?? this.segmentStatsLocked());
    const rows = this.trimRowsLocked(bytes.stats);
    return { changed: bytes.changed || rows.changed, stats: rows.stats };
  }
  /** Drop old segments until the byte ceiling holds, rewriting active last. */
  trimBytesLocked(initialStats) {
    let stats = initialStats;
    let changed = false;
    for (; ; ) {
      const totalBytes = stats.reduce((sum, segment) => sum + segment.bytes, 0);
      if (totalBytes <= this.diskBytes) break;
      const oldest = stats.filter((segment) => segment.index > 0 && segment.bytes > 0).sort((left, right) => right.index - left.index)[0];
      if (oldest !== void 0) {
        unlinkSync(oldest.path);
        stats = stats.filter((segment) => segment !== oldest);
        changed = true;
        continue;
      }
      const active = stats.find((segment) => segment.index === 0);
      if (active === void 0) break;
      const rows = this.rowsFittingBytes(this.rowsOfLocked(active));
      this.rewriteSegmentLocked(0, rows);
      stats = this.replaceStatsLocked(stats, active, rows);
      changed = true;
      break;
    }
    return { changed, stats };
  }
  /** Drop rows beyond the retention ceiling, whole old segments first. */
  trimRowsLocked(initialStats) {
    let stats = initialStats;
    let changed = false;
    for (; ; ) {
      const totalRows = stats.reduce((sum, segment) => sum + segment.rowCount, 0);
      if (totalRows <= this.retention) break;
      const excess = totalRows - this.retention;
      const oldest = stats.filter((segment) => segment.index > 0 && segment.rowCount > 0).sort((left, right) => right.index - left.index)[0];
      if (oldest !== void 0) {
        if (oldest.rowCount <= excess) {
          unlinkSync(oldest.path);
          stats = stats.filter((segment) => segment !== oldest);
        } else {
          const rows2 = this.rowsOfLocked(oldest).slice(excess);
          this.rewriteSegmentLocked(oldest.index, rows2);
          stats = this.replaceStatsLocked(stats, oldest, rows2);
        }
        changed = true;
        continue;
      }
      const active = stats.find((segment) => segment.index === 0);
      if (active === void 0) break;
      const rows = this.rowsOfLocked(active);
      const kept = rows.length > excess ? rows.slice(excess) : [];
      this.rewriteSegmentLocked(0, kept);
      stats = this.replaceStatsLocked(stats, active, kept);
      changed = true;
      continue;
    }
    return { changed, stats };
  }
  /** Update one stats entry after a rewrite, removing it when it is gone. */
  replaceStatsLocked(stats, segment, rows) {
    if (rows.length === 0) return stats.filter((item) => item !== segment);
    segment.rows = rows;
    segment.rowCount = rows.length;
    segment.bytes = fileSize(segment.path);
    return stats;
  }
  /** Keep the newest rows whose serialized JSONL fits the disk budget. */
  rowsFittingBytes(rows) {
    let total = 0;
    let first = rows.length;
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const bytes = Buffer.byteLength(commandLogLine(rows[index]), "utf8");
      if (total + bytes > this.diskBytes) break;
      total += bytes;
      first = index;
    }
    return rows.slice(first);
  }
  /** Atomically replace one segment, or remove it when it has no rows. */
  rewriteSegmentLocked(index, rows) {
    const target = segmentPath(this.file, index);
    if (rows.length === 0) {
      try {
        unlinkSync(target);
      } catch {
      }
      return;
    }
    writeFileAtomic(target, serializeCommandLogLines(rows), { mode: 384 });
  }
  /** Migrate the legacy whole-document file, idempotently, under the lock. */
  migrateLegacyLocked() {
    const legacy = legacyCommandLogPath(this.file);
    if (!existsSync(legacy)) return false;
    let text;
    try {
      text = readFileSync(legacy, "utf8");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.warnOnce(`legacy-read:${legacy}:${fileSize(legacy)}`, `could not read the legacy command log: ${message}`);
      return false;
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.warnOnce(`legacy-malformed:${legacy}:${Buffer.byteLength(text, "utf8")}`, `left the malformed legacy command log at ${legacy} untouched`);
      return false;
    }
    if (parsed === null || typeof parsed !== "object" || parsed.version !== LOG_VERSION || !Array.isArray(parsed.entries)) {
      this.warnOnce(`legacy-unknown:${legacy}:${Buffer.byteLength(text, "utf8")}`, `left the legacy command log at ${legacy} untouched: unknown or malformed document`);
      return false;
    }
    const existing = new Set(this.readAllRowsLocked().map(rowKey));
    const rows = [];
    for (const raw of parsed.entries) {
      if (raw === null || typeof raw !== "object") continue;
      const seq = Number.isFinite(raw.seq) ? Math.max(0, Math.round(raw.seq)) : 0;
      const writerId = typeof raw.writerId === "string" && raw.writerId !== "" ? raw.writerId : "legacy";
      const id = typeof raw.id === "string" && raw.id !== "" ? raw.id : `${writerId}:${seq}`;
      if (existing.has(id)) {
        this.warn(`skipped a duplicate audit row while migrating ${legacy}: ${id}`);
        continue;
      }
      existing.add(id);
      rows.push({ ...raw, seq, writerId, id });
    }
    if (rows.length > 0) this.appendRowsLocked(rows);
    try {
      unlinkSync(legacy);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.warnOnce(`legacy-unlink:${legacy}:${fileSize(legacy)}`, `could not remove the migrated legacy command log: ${message}`);
      return false;
    }
    return true;
  }
  /** Repair only the active segment's tail; rotated segments are immutable. */
  repairTailLocked() {
    const target = segmentPath(this.file, 0);
    let size;
    try {
      size = statSync(target).size;
    } catch {
      return false;
    }
    if (size === 0) return false;
    let fd;
    try {
      fd = openSync(target, "r");
      const last = Buffer.alloc(1);
      readSync(fd, last, 0, 1, size - 1);
      if (last[0] === 10) return false;
    } catch {
      return false;
    } finally {
      if (fd !== void 0) {
        try {
          closeSync(fd);
        } catch {
        }
      }
    }
    let text;
    try {
      text = readFileSync(target, "utf8");
    } catch {
      return false;
    }
    const cut = text.lastIndexOf("\n") + 1;
    const tail = text.slice(cut);
    if (parseCommandLogLine(tail) !== null) {
      appendFileSync(target, "\n", { encoding: "utf8", mode: 384 });
      return true;
    }
    truncateSync(target, Buffer.byteLength(text.slice(0, cut), "utf8"));
    this.warn(`trimmed a partial trailing line from ${path.basename(target)}`);
    return true;
  }
  /** Remove staging files left by an interrupted atomic rewrite. */
  cleanupTempsLocked() {
    const directory = path.dirname(this.file);
    const base = path.basename(baseOf(this.file));
    let names;
    try {
      names = readdirSync(directory);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.startsWith(`${base}.`) || !name.includes(".tmp-")) continue;
      try {
        unlinkSync(path.join(directory, name));
      } catch {
      }
    }
  }
  /** Best-effort segment cache; a failed cache write never fails the audit. */
  writeIndexLocked(stats) {
    try {
      const current = stats ?? this.segmentStatsLocked();
      const segments = current.map((segment) => ({ index: segment.index, bytes: segment.bytes, rows: segment.rowCount }));
      writeFileAtomic(commandLogIndexPath(this.file), JSON.stringify({ version: LOG_VERSION, segments }), { mode: 384 });
    } catch (error) {
      this.warn(`could not write the command log index: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  /** Tighten existing segment and directory permissions on startup. */
  enforcePermissionsLocked() {
    try {
      chmodSync(path.dirname(this.file), 448);
    } catch {
    }
    for (let index = 0; index < AUDIT_SEGMENTS; index += 1) {
      try {
        chmodSync(segmentPath(this.file, index), 384);
      } catch {
      }
    }
  }
  /** Warn once per diagnostic key. */
  warnOnce(key, message) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.warn(message);
  }
  /** A stale lock needs manual attention, not a two-second warning loop. */
  noteStale(message) {
    if (this.staleWarned) return;
    this.staleWarned = true;
    this.warn(`the command log is locked by a stale lock: ${message}`);
  }
  /** Report a write failure, backing off (longer for a stale lock). */
  handleWriteError(error, prefix, options = {}) {
    const message = error instanceof Error ? error.message : String(error);
    this.lastError = message;
    if (error?.code === "LOCKED" && error?.stale === true) {
      this.noteStale(message);
      this.retryDelay = 3e4;
    } else {
      this.warn(`${prefix}: ${message}`);
    }
    if (options.retry !== false) this.scheduleRetry();
  }
  warn(message) {
    try {
      this.logger?.warn?.(`ssh-workspace: ${message}`);
    } catch {
    }
    try {
      this.diagnostics?.record?.(KINDS.degraded, message);
    } catch {
    }
  }
}
function writeAllSync(fd, text) {
  const buffer = Buffer.from(text, "utf8");
  let offset = 0;
  while (offset < buffer.length) {
    const count = writeSync(fd, buffer, offset, buffer.length - offset);
    if (!Number.isInteger(count) || count <= 0) throw new Error("short write while appending the command log");
    offset += count;
  }
}
function normalizeRetention(value, fallback) {
  if (Number.isInteger(value) && value >= AUDIT_MIN_CAPACITY && value <= AUDIT_MAX_CAPACITY) return value;
  if (Number.isInteger(fallback) && fallback >= AUDIT_MIN_CAPACITY && fallback <= AUDIT_MAX_CAPACITY) return fallback;
  return AUDIT_CAPACITY;
}
function normalizeDiskBytes(value) {
  if (Number.isInteger(value) && value >= AUDIT_DISK_BYTES_MIN && value <= AUDIT_DISK_BYTES_MAX) return value;
  return AUDIT_DISK_BYTES_DEFAULT;
}
export {
  COMMAND_LOG_DIR,
  COMMAND_LOG_FILE,
  COMMAND_LOG_INDEX_FILE,
  CommandLog,
  LEGACY_COMMAND_LOG_FILE,
  LOG_FLUSH_DELAY_MS,
  LOG_VERSION,
  MAX_LOG_BYTES,
  commandLogIndexPath,
  commandLogLine,
  commandLogPath,
  legacyCommandLogPath,
  mergeCommandLogRows,
  parseCommandLog,
  parseCommandLogLine,
  parseCommandLogLines,
  parseCommandLogLinesWithStats,
  publicAuditRow,
  segmentPath,
  serializeCommandLog,
  serializeCommandLogLines
};
