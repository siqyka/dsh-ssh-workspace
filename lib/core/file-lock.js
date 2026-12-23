import { randomBytes } from "node:crypto";
import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
const LOCK_WAIT_MS = 2e3;
const LOCK_STALE_MS = 1e4;
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
class LockError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = "LockError";
    this.code = "LOCKED";
    this.stale = options.stale === true;
  }
}
function releaseFileLock(lockPath, token) {
  try {
    if (readFileSync(lockPath, "utf8") !== token) return;
  } catch {
    return;
  }
  try {
    unlinkSync(lockPath);
  } catch {
  }
}
function withFileLock(path, write, options = {}) {
  const lockPath = `${path}.lock`;
  const label = typeof options.label === "string" && options.label !== "" ? options.label : "file";
  const waitMs = Number.isFinite(options.waitMs) ? Math.max(0, options.waitMs) : LOCK_WAIT_MS;
  const staleMs = Number.isFinite(options.staleMs) ? Math.max(0, options.staleMs) : LOCK_STALE_MS;
  const deadline = Date.now() + waitMs;
  const token = `${process.pid}-${Date.now()}-${randomBytes(8).toString("hex")}`;
  for (; ; ) {
    let fd;
    try {
      fd = openSync(lockPath, "wx", 384);
      writeFileSync(fd, token, { encoding: "utf8" });
    } catch (error) {
      if (fd !== void 0) {
        try {
          closeSync(fd);
        } catch {
        }
        try {
          unlinkSync(lockPath);
        } catch {
        }
      }
      if (error?.code !== "EEXIST") {
        throw new LockError(
          `cannot lock the ${label} at ${lockPath}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
      let age = 0;
      try {
        age = Date.now() - statSync(lockPath).mtimeMs;
      } catch {
      }
      if (age > staleMs) {
        throw new LockError(
          `the ${label} is locked by a stale lock at ${lockPath}; verify no other DSH instance is writing, then remove that file and retry`,
          { stale: true }
        );
      }
      if (Date.now() >= deadline) {
        throw new LockError(
          `the ${label} is locked at ${lockPath}; another DSH instance is writing. Retry when it finishes.`
        );
      }
      sleepSync(25);
      continue;
    }
    try {
      return write();
    } finally {
      try {
        closeSync(fd);
      } catch {
      }
      releaseFileLock(lockPath, token);
    }
  }
}
export {
  LOCK_STALE_MS,
  LOCK_WAIT_MS,
  LockError,
  withFileLock
};
