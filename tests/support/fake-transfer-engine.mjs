/**
 * The engine double the transfer suite uses to answer verification in either
 * direction.
 *
 * It serves bytes over an in-memory SFTP tree and answers the remote
 * `sha256sum` by hashing the in-memory file it was asked about. The commands
 * are recorded because WHICH path the remote hasher is handed is half of the
 * contract under test: a download must ask about the remote source, not about
 * the local destination name.
 *
 * @module tests/support/fake-transfer-engine
 */

import { createHash } from 'node:crypto'

/**
 * Undo the single-quote wrapping a transfer's remote command uses.
 *
 * This mirrors `shellQuote`'s own spelling (an embedded `'` is written `'\''`)
 * instead of importing it on purpose: the double must stay independent of the
 * production quoter, so changing the quoter's shape fails this double rather
 * than silently making both agree.
 *
 * @param {string} argument - the shell-quoted argument.
 * @returns {string|undefined} the unquoted path, or undefined when the argument
 *   is not single-quoted.
 */
export function unquoteSingleQuoted (argument) {
  if (typeof argument !== 'string' || !argument.startsWith("'") || !argument.endsWith("'")) return undefined
  return argument.slice(1, -1).replaceAll("'\\''", "'")
}

/**
 * An engine that can answer a transfer's verification in either direction:
 * SFTP for the bytes, and a `sha256sum` that hashes the in-memory file it was
 * asked about.
 *
 * @param {object} sftp - the SFTP double handed to `withSftp`.
 * @param {Map<string, Buffer|Uint8Array>} files - the in-memory remote files.
 * @param {string[]} commands - receives every exec'd command.
 * @returns {object} the engine double.
 */
export function sha256Engine (sftp, files, commands) {
  const ok = (stdout) => ({ success: true, exitCode: 0, stdout, stderr: '', timedOut: false, truncated: false, durationMs: 1 })
  return {
    async withSftp (_alias, operation) { return await operation(sftp) },
    capabilities: new Map(),
    async probeCapabilities () { return { rg: true, git: true } },
    async exec (_alias, command) {
      commands.push(command)
      if (command.includes('command -v')) return ok('dsh-hash:sha256sum\n')
      const argument = command.startsWith('sha256sum ') ? command.slice('sha256sum '.length) : undefined
      const name = unquoteSingleQuoted(argument)
      const body = name === undefined ? undefined : files.get(name)
      if (body === undefined) {
        return { success: false, exitCode: 1, stdout: '', stderr: 'No such file or directory', timedOut: false, truncated: false, durationMs: 1 }
      }
      return ok(`${createHash('sha256').update(body).digest('hex')}  ${name}\n`)
    },
  }
}
