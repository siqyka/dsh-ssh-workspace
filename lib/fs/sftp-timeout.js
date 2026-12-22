/**
 * Per-operation deadline for one SFTP request.
 *
 * The engine stamps its configured timeout onto each SFTP channel; a channel
 * from a fake or a standalone unit test without the stamp uses the documented
 * default. Every request has an upper bound so a silent server cannot hang a
 * `ctx.fs` call forever. Transfer deadlines still apply on top; whichever
 * fires first wins.
 *
 * @module @shiqyka/dsh-ssh-workspace/fs/sftp-timeout
 */

/** Default deadline for one SFTP request, aligned with the transfer stall. */
export const DEFAULT_SFTP_OPERATION_TIMEOUT_MS = 30_000

/** Property the engine sets on each SFTP channel to carry its tuning. */
export const SFTP_OPERATION_TIMEOUT_PROPERTY = 'dshSshWorkspaceOperationTimeoutMs'

/**
 * Read the positive per-operation deadline from one channel, falling back to
 * the default for missing or invalid values.
 * @param {any} sftp - the SFTP channel.
 * @returns {number} deadline in milliseconds.
 */
export function sftpOperationTimeoutMs (sftp) {
  const value = sftp?.[SFTP_OPERATION_TIMEOUT_PROPERTY]
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : DEFAULT_SFTP_OPERATION_TIMEOUT_MS
}

/**
 * Build the uniform timeout error for an SFTP request.
 * @param {string} operation - verb (`stat`, `read`, ...).
 * @param {number} timeoutMs - the deadline that fired.
 * @param {string} [path] - caller-facing path, when known.
 * @returns {Error} an error with `code: 'SFTP_TIMEOUT'`.
 */
export function sftpTimeoutError (operation, timeoutMs, path) {
  const where = typeof path === 'string' && path !== '' ? ` (${path})` : ''
  const error = new Error(`SFTP ${operation} timed out after ${timeoutMs} ms${where}`)
  error.code = 'SFTP_TIMEOUT'
  return error
}

/**
 * Wrap one callback-style SFTP call with a deadline. The late callback is
 * ignored after the timer fires; the underlying request cannot be cancelled
 * by ssh2, but the caller stops waiting and the engine tears the channel down
 * when the transport is marked broken.
 * @template T
 * @param {any} sftp - the SFTP channel (carries the timeout stamp).
 * @param {string} operation - verb for the timeout message.
 * @param {string} [path] - caller-facing path, when known.
 * @param {(done: (error: any, value?: T) => void) => void} invoke - starts the request.
 * @returns {Promise<T>} the request result.
 */
export function withSftpTimeout (sftp, operation, path, invoke) {
  const timeoutMs = sftpOperationTimeoutMs(sftp)
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(sftpTimeoutError(operation, timeoutMs, path))
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    const done = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error !== undefined && error !== null) reject(error)
      else resolve(value)
    }
    try {
      invoke(done)
    } catch (error) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    }
  })
}
