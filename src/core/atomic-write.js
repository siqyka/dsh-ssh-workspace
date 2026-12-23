/**
 * Atomic text replacement for the plugin's JSON state files.
 *
 * A staging file in the same directory plus `rename` is the strongest
 * guarantee the local filesystem offers: a reader sees either the old document
 * or the new one, never a half-written file. The staging name is random so a
 * pre-created file or link at a guessable name cannot become the write target.
 *
 * @module @shiqyka/dsh-ssh-workspace/core/atomic-write
 */

import { randomBytes } from 'node:crypto'
import { chmodSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'

/**
 * Replace one file atomically with `text`.
 *
 * The caller owns any cross-process locking; this only performs the staging
 * write and the rename that publishes it.
 *
 * @param {string} file - destination path.
 * @param {string} text - complete file contents.
 * @param {{mode?: number}} [options]
 */
export function writeFileAtomic (file, text, options = {}) {
  const mode = Number.isInteger(options.mode) ? options.mode : 0o600
  const temp = `${file}.tmp-${randomBytes(6).toString('hex')}`
  try {
    writeFileSync(temp, text, { encoding: 'utf8', mode })
    renameSync(temp, file)
    // The rename carries the staging mode onto a fresh file; an existing file
    // keeps whatever mode it had, so tighten it once here. Best-effort: win32
    // and some network filesystems may not honor it.
    try { chmodSync(file, mode) } catch { /* mode unsupported here */ }
  } catch (error) {
    try { unlinkSync(temp) } catch { /* never created or already gone */ }
    throw error
  }
}
