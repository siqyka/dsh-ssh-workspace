/**
 * A small cross-process lock for the plugin's JSON state files.
 *
 * The host store and the command audit both write a whole document beside
 * another process that may be doing the same. The lock is a sibling
 * `${path}.lock` created with `wx` (atomic on POSIX and Windows), carrying a
 * unique owner token. It is deliberately FAIL CLOSED: a lock that cannot be
 * acquired is a refusal, never permission to write unlocked.
 *
 * A stale lock is not removed automatically. Without an atomic
 * compare-and-delete primitive two contenders can both decide a lock is stale
 * and the slower one then deletes the winner's fresh lock. The error names the
 * file so an operator can remove a lock left by a crashed process after
 * checking that no writer is alive.
 *
 * @module @shiqyka/dsh-ssh-workspace/core/file-lock
 */

import { randomBytes } from 'node:crypto'
import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'

/** Default time to wait for a busy lock before refusing. */
export const LOCK_WAIT_MS = 2_000

/** A lock older than this is reported as stale and left in place. */
export const LOCK_STALE_MS = 10_000

/** Block without spinning, matching the rest of the synchronous writers. */
function sleepSync (ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** A lock refusal, carrying a machine-readable code and whether it is stale. */
export class LockError extends Error {
  constructor (message, options = {}) {
    super(message)
    this.name = 'LockError'
    this.code = 'LOCKED'
    this.stale = options.stale === true
  }
}

/**
 * Remove the lock only when it still carries OUR token.
 *
 * @param {string} lockPath - the sibling lock file.
 * @param {string} token - the token written at acquisition.
 */
function releaseFileLock (lockPath, token) {
  try {
    if (readFileSync(lockPath, 'utf8') !== token) return
  } catch {
    return
  }
  try { unlinkSync(lockPath) } catch { /* already gone */ }
}

/**
 * Run `write` while holding an exclusive sibling lock on `path`.
 *
 * @template T
 * @param {string} path - the file to protect.
 * @param {() => T} write - the critical section.
 * @param {{label?: string, waitMs?: number, staleMs?: number}} [options]
 * @returns {T} whatever `write` returned.
 * @throws {LockError} when the lock cannot be acquired.
 */
export function withFileLock (path, write, options = {}) {
  const lockPath = `${path}.lock`
  const label = typeof options.label === 'string' && options.label !== '' ? options.label : 'file'
  const waitMs = Number.isFinite(options.waitMs) ? Math.max(0, options.waitMs) : LOCK_WAIT_MS
  const staleMs = Number.isFinite(options.staleMs) ? Math.max(0, options.staleMs) : LOCK_STALE_MS
  const deadline = Date.now() + waitMs
  const token = `${process.pid}-${Date.now()}-${randomBytes(8).toString('hex')}`
  for (;;) {
    let fd
    try {
      fd = openSync(lockPath, 'wx', 0o600)
      writeFileSync(fd, token, { encoding: 'utf8' })
    } catch (error) {
      if (fd !== undefined) {
        try { closeSync(fd) } catch { /* already closed */ }
        try { unlinkSync(lockPath) } catch { /* already gone */ }
      }
      if (error?.code !== 'EEXIST') {
        throw new LockError(
          `cannot lock the ${label} at ${lockPath}: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
      let age = 0
      try {
        age = Date.now() - statSync(lockPath).mtimeMs
      } catch { /* vanished between open and stat: retry immediately */ }
      if (age > staleMs) {
        throw new LockError(
          `the ${label} is locked by a stale lock at ${lockPath}; ` +
          'verify no other DSH instance is writing, then remove that file and retry',
          { stale: true },
        )
      }
      if (Date.now() >= deadline) {
        throw new LockError(
          `the ${label} is locked at ${lockPath}; another DSH instance is writing. Retry when it finishes.`,
        )
      }
      sleepSync(25)
      continue
    }
    try {
      return write()
    } finally {
      try { closeSync(fd) } catch { /* already closed */ }
      releaseFileLock(lockPath, token)
    }
  }
}
