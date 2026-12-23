import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../core/atomic-write.js";
const STATE_DIR = "dsh-ssh-workspace";
const JOURNAL_DIR = "operations";
const OPERATION_JOURNAL_MAX = 200;
const REFUSED_CODES = /* @__PURE__ */ new Set([
  "FS_INVALID",
  "FS_PERMISSION_DENIED",
  "FS_OUTSIDE_WORKSPACE",
  "FS_NOT_FOUND",
  "FS_NOT_REGULAR_FILE",
  "FS_TOO_LARGE",
  "FS_STALE_VERSION",
  "FS_SANDBOX_DENIED",
  "FS_CONFLICT"
]);
function operationJournalDir(home) {
  return join(home, STATE_DIR, JOURNAL_DIR);
}
function bounded(value, max = 400) {
  const text = String(value ?? "");
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}
function operationId() {
  return `${Date.now().toString(36)}-${process.pid}-${randomBytes(6).toString("hex")}`;
}
function operationOutcomeFor(error) {
  return REFUSED_CODES.has(error?.code) ? "failed" : "unknown";
}
class OperationJournal {
  /**
   * @param {{dir?: string, logger?: object, max?: number}} [options]
   */
  constructor(options = {}) {
    this.dir = typeof options.dir === "string" && options.dir !== "" ? options.dir : void 0;
    this.logger = options.logger;
    this.max = Number.isInteger(options.max) && options.max > 0 ? options.max : OPERATION_JOURNAL_MAX;
    this.records = [];
  }
  /** Read any operation files left by a crashed process and mark them unknown. */
  recover() {
    if (this.dir === void 0) return 0;
    let names;
    try {
      names = readdirSync(this.dir).filter((name) => name.endsWith(".json"));
    } catch {
      return 0;
    }
    let recovered = 0;
    for (const name of names) {
      const file = join(this.dir, name);
      try {
        const record = JSON.parse(readFileSync(file, "utf8"));
        if (record?.phase === "prepared") {
          this.records.unshift({
            ...record,
            phase: "unknown",
            recoveredAt: Date.now(),
            error: "the process ended before this operation reported an outcome"
          });
          recovered += 1;
        }
      } catch {
      }
      try {
        unlinkSync(file);
      } catch {
      }
    }
    this.#trim();
    return recovered;
  }
  /**
   * Record the start of one operation.
   *
   * The caller keeps the returned record and passes it to {@link settle}. A
   * write failure is reported but never fails the operation it describes.
   */
  begin({ kind, target, detail } = {}) {
    const record = {
      id: operationId(),
      pid: process.pid,
      kind: bounded(kind, 40),
      target: bounded(target),
      ...detail === void 0 ? {} : { detail: bounded(detail, 200) },
      phase: "prepared",
      startedAt: Date.now(),
      updatedAt: Date.now()
    };
    this.records.unshift(record);
    this.#trim();
    this.#write(record);
    return record;
  }
  /**
   * Record the outcome of one operation and remove its in-flight file.
   *
   * @param {object} record - the object returned by {@link begin}.
   * @param {'committed'|'failed'|'unknown'} outcome
   * @param {unknown} [error]
   */
  settle(record, outcome, error) {
    if (record === void 0 || record === null) return;
    record.phase = outcome;
    record.updatedAt = Date.now();
    if (error !== void 0) {
      record.error = bounded(error instanceof Error ? error.message : String(error), 400);
    }
    this.#write(record);
    this.#remove(record);
  }
  /** A snapshot for status surfaces. */
  list(limit) {
    const rows = this.records.map((record) => ({ ...record }));
    return Number.isInteger(limit) && limit > 0 ? rows.slice(0, limit) : rows;
  }
  /** Keep the in-memory list bounded. */
  #trim() {
    if (this.records.length > this.max) this.records.length = this.max;
  }
  /** Write one record atomically; failure is diagnostic, not operational. */
  #write(record) {
    if (this.dir === void 0) return;
    try {
      mkdirSync(this.dir, { recursive: true, mode: 448 });
      writeFileAtomic(join(this.dir, `${record.id}.json`), `${JSON.stringify(record)}
`, { mode: 384 });
    } catch (error) {
      this.logger?.warn?.(`ssh-workspace: could not write the operation journal: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  /** Remove one settled record file. */
  #remove(record) {
    if (this.dir === void 0) return;
    try {
      unlinkSync(join(this.dir, `${record.id}.json`));
    } catch {
    }
  }
}
async function withOperationJournal(engine, spec, run) {
  const journal = engine?.operations;
  if (journal === void 0 || typeof journal.begin !== "function") return await run();
  const record = journal.begin(spec);
  try {
    const result = await run();
    journal.settle(record, "committed");
    return result;
  } catch (error) {
    journal.settle(record, operationOutcomeFor(error), error);
    throw error;
  }
}
export {
  OPERATION_JOURNAL_MAX,
  OperationJournal,
  operationJournalDir,
  operationOutcomeFor,
  withOperationJournal
};
