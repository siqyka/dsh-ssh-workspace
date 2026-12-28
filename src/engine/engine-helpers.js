/**
 * SSH engine helpers: connection defaults, exec/shell channel options, bounded
 * command output, host-key fingerprints and agent reachability.
 *
 * Extracted from `engine.js` so the main connection class stays under the
 * 2000-line source limit; these helpers carry no module-level mutable state.
 */

import { createHash } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import { requirePeer } from '../core/peers.js'
import { positive } from '../core/shared.js'

// `ssh2` is this plugin's own dependency, not a Host peer: a missing tree is a
// dependency problem, not a Host problem (see ROLES in peers.js).
let createAgentImpl
let ssh2LoadError
try {
  createAgentImpl = requirePeer('ssh2', { kind: 'dependency' }).createAgent
} catch (error) {
  ssh2LoadError = error
}

/** Engine defaults; every entry is overridable through the constructor. */
const DEFAULTS = {
  idleTimeoutMs: 30 * 60_000,
  connectTimeoutMs: 15_000,
  keepaliveIntervalMs: 15_000,
  keepaliveCountMax: 3,
  sweepIntervalMs: 60_000,
  sftpOpenTimeoutMs: 15_000,
  sftpOperationTimeoutMs: 30_000,
}

/** Take a positive finite number from the options, falling back otherwise. */
const tuningOf = positive

/** Translate a raw ssh2/SFTP failure into a stable `code` we can branch on. */
function ftpCodeOf (error) {
  const code = error?.code
  // ssh2 surfaces SFTP status codes numerically; 2 is NO_SUCH_FILE.
  if (code === 2 || error?.message?.includes('No such file')) return 'ENOENT'
  if (code === 4 || error?.message?.includes('Failure')) return 'EIO'
  if (code === 3 || error?.message?.includes('Permission denied')) return 'EACCES'
  if (typeof code === 'string') return code
  return 'EIO'
}
/**
 * Whether an error says the SSH transport itself is gone, rather than an
 * ordinary server-side refusal. Kept deliberately narrow so business errors
 * (permission denied, no such file) never mark a live connection broken.
 * @param {unknown} error - the failure to classify.
 * @returns {boolean} true for a transport-loss message.
 */
export function isTransportLossError (error) {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /not connected|channel open failure|session termination/iu.test(message)
}
/**
 * Channel options for one exec/shell open. Agent forwarding is requested on the
 * channel (ssh2 only honours it there, and only with a connection agent); the
 * read-only SFTP paths never route through here.
 * @param {object} [extra] - caller options (e.g. `{ pty }`).
 */
export function channelExecOptions (record, extra = {}) {
  const options = { ...extra }
  if (record?.agentForward === true) options.agentForward = true
  return options
}

/**
 * Run one command over an established client, collecting bounded output.
 * Resolves (never rejects) with the outcome and whether any output arrived,
 * which decides replayability: a command that produced output has run.
 * @param {any} client - the ssh2 client to run on.
 * @param {string} command - the shell command (already prefixed with `cd`).
 */
function runRemoteCommand (client, command, options) {
  const { budget, maxBytes, signal, started, agentForward } = options
  return new Promise((resolve) => {
    // An already aborted signal must not open a channel: the abort listener
    // below only fires on a future edge.
    if (signal?.aborted === true) {
      resolve({
        outcome: {
          success: false,
          exitCode: null,
          timedOut: false,
          stdout: '',
          stderr: '',
          truncated: false,
          durationMs: Date.now() - started,
          error: 'command aborted by the caller',
        },
        producedOutput: false,
      })
      return
    }
    // `client.exec` can throw synchronously (a dead socket answers "Not
    // connected" that way); convert it into an ordinary outcome so there is one
    // failure shape at this seam.
    const failSync = (error) => resolve({
      outcome: {
        success: false,
        exitCode: null,
        timedOut: false,
        stdout: '',
        stderr: '',
        truncated: false,
        durationMs: Date.now() - started,
        error: error instanceof Error ? (error.message ?? String(error)) : String(error),
        ...(isTransportLossError(error) ? { transportLost: true } : {}),
      },
      producedOutput: false,
    })
    // Always pass an object, never `undefined`: ssh2 only substitutes `{}` when
    // the second argument is a function, and `undefined` reaches
    // `opts.allowHalfOpen` and throws synchronously.
    const wanted = agentForward === true ? { agentForward: true } : {}

    // Retry once without forwarding: `AllowAgentForwarding no` makes sshd reject
    // `auth-agent-req`, and ssh2 reports it as a channel-open error. The command
    // matters more than the extra.
    let forwardingRefused = false
    const open = (openOptions, firstAttempt) => {
      let settledOpen = false
      const settleOpen = (error, stream) => {
        if (settledOpen) return
        settledOpen = true
        if (error !== undefined && error !== null) {
          if (firstAttempt && openOptions.agentForward === true && isAgentForwardingRefusal(error)) {
            forwardingRefused = true
            open({}, false)
            return
          }
          resolve({
            outcome: {
              success: false,
              exitCode: null,
              timedOut: false,
              stdout: '',
              stderr: '',
              truncated: false,
              durationMs: Date.now() - started,
              error: error.message ?? String(error),
              ...(isTransportLossError(error) ? { transportLost: true } : {}),
            },
            producedOutput: false,
          })
          return
        }
        const stdout = { decoder: new StringDecoder('utf8'), text: '', bytes: 0, truncated: false }
        const stderr = { decoder: new StringDecoder('utf8'), text: '', bytes: 0, truncated: false }
        let producedOutput = false
        let timedOut = false
        let settled = false
        // Every settle path releases the abort listener; `close` was once the
        // only one, leaking the closure for the signal's lifetime.
        let detachAbort = () => {}
        const finish = (outcome) => {
          if (settled) return
          settled = true
          detachAbort()
          if (timer !== undefined) clearTimeout(timer)
          resolve({
            outcome: {
              ...outcome,
              stdout: finalizeOutput(stdout),
              stderr: finalizeOutput(stderr),
              truncated: stdout.truncated || stderr.truncated,
              durationMs: Date.now() - started,
              ...(forwardingRefused ? { forwardingRefused: true } : {}),
            },
            producedOutput,
          })
        }
        // `budget === 0` means no deadline; a zero timer would kill a background
        // job on the next tick.
        const timer = budget > 0 ? setTimeout(() => {
          timedOut = true
          try { stream.signal('KILL') } catch { /* channel gone */ }
          try { stream.close() } catch { /* channel gone */ }
          finish({
            success: false,
            exitCode: null,
            timedOut: true,
            error: `command timed out after ${budget} ms`,
          })
        }, budget) : undefined
        const abort = () => {
          try { stream.signal('KILL') } catch { /* channel gone */ }
          try { stream.close() } catch { /* channel gone */ }
          finish({
            success: false,
            exitCode: null,
            timedOut: false,
            error: 'command aborted by the caller',
          })
        }
        signal?.addEventListener('abort', abort, { once: true })
        detachAbort = () => signal?.removeEventListener?.('abort', abort)
        stream.on('data', (chunk) => {
          if (chunk.length > 0) producedOutput = true
          appendCapped(stdout, chunk, maxBytes)
        })
        stream.stderr.on('data', (chunk) => {
          if (chunk.length > 0) producedOutput = true
          appendCapped(stderr, chunk, maxBytes)
        })
        stream.on('close', (code) => {
          finish({
            success: code === 0,
            exitCode: typeof code === 'number' ? code : null,
            timedOut,
            ...(typeof code !== 'number' ? { error: 'connection lost before the command reported an exit status', transportLost: true } : {}),
          })
        })
        stream.on('error', (streamError) => {
          finish({
            success: false,
            exitCode: null,
            timedOut: false,
            error: streamError.message ?? String(streamError),
            ...(isTransportLossError(streamError) ? { transportLost: true } : {}),
          })
        })
      }
      try {
        client.exec(command, openOptions, settleOpen)
      } catch (error) {
        // See `failSync`: a sync throw is not a rejected promise and is not
        // retried.
        settledOpen = true
        failSync(error)
      }
    }
    open(wanted, true)
  })
}

/**
 * Recognise an ssh2 refusal about agent forwarding rather than the channel
 * itself: ssh2 reports both the same way, so only the forwarding-specific
 * message ("Unable to request agent forwarding") should be retried without it.
 * @returns {boolean} true when retrying without forwarding is the right move.
 */
function isAgentForwardingRefusal (error) {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /agent forwarding/u.test(message) && !/connection|socket|session channel|administratively prohibited/u.test(message)
}

/**
 * Append one chunk up to a byte cap, marking truncation once. The persistent
 * StringDecoder keeps multi-byte characters intact across chunks.
 */
function appendCapped (target, chunk, maxBytes) {
  if (target.truncated) return
  const remaining = maxBytes - target.bytes
  if (chunk.length > remaining) {
    target.text += target.decoder.write(chunk.subarray(0, Math.max(0, remaining)))
    // Flush any partial UTF-8 sequence before the marker: the decoder would
    // otherwise silently drop the tail bytes on truncation.
    target.text += target.decoder.end()
    target.text += '…[output truncated]'
    target.truncated = true
    return
  }
  target.bytes += chunk.length
  target.text += target.decoder.write(chunk)
}

/** Flush a stream's decoder tail at settle time; truncated streams keep their marker. */
function finalizeOutput (target) {
  if (!target.truncated) target.text += target.decoder.end()
  return target.text
}

/**
 * The algorithm name of an SSH public key blob (`string algorithm-name` +
 * `string key-data` framing).
 * @param {Buffer} blob - the raw public key blob.
 * @returns {string} the algorithm name, or 'unknown' on odd framing.
 */
function hostKeyTypeOf (blob) {
  if (!Buffer.isBuffer(blob) || blob.length < 8) return 'unknown'
  const length = blob.readUInt32BE(0)
  if (length <= 0 || length > blob.length - 4) return 'unknown'
  return blob.subarray(4, 4 + length).toString('utf8')
}

/** OpenSSH-style SHA256 fingerprint (`SHA256:` + unpadded base64), comparable with `ssh-keygen -lf`. @param {Buffer} blob - the raw public key blob. */
function hostKeyFingerprint (blob) {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/u, '')}`
}

/**
 * Refusal for a host key differing from the recorded one, naming both
 * fingerprints. The structured half carries the comparison for the browser's
 * recovery card; it never carries key material.
 */
function hostKeyMismatchError (alias, resolved, mismatch, cause) {
  const { recorded, presented } = mismatch
  const where = `${resolved.user}@${resolved.host}:${resolved.port}`
  const when = Number.isFinite(recorded.recordedAt) ? ` (recorded ${new Date(recorded.recordedAt).toISOString()})` : ''
  const error = new Error(
    `host ${JSON.stringify(alias)} (${where}): the server presented a different host key than the one recorded on first connect.\n`
    + `recorded: ${recorded.keyType} ${recorded.fingerprint}${when}\n`
    + `presented: ${presented.keyType} ${presented.fingerprint}\n`
    + 'If this host was reinstalled or its key was legitimately rotated, use "forget host key" for this host in the remote-workspace panel and connect again. '
    + 'If you did not expect a key change, treat it as a possible man-in-the-middle and do not proceed.',
    { cause },
  )
  // A refused host key is fatal: retrying would hammer the server uninvited.
  error.fatal = true
  // Same classification as enriched connect failures.
  error.kind = 'hostkey'
  error.code = 'hostKeyMismatch'
  error.mismatch = {
    alias,
    recorded: {
      keyType: recorded.keyType,
      fingerprint: recorded.fingerprint,
      ...(Number.isFinite(recorded.recordedAt) ? { recordedAt: recorded.recordedAt } : {}),
    },
    presented: {
      keyType: presented.keyType,
      fingerprint: presented.fingerprint,
    },
  }
  return error
}

/**
 * Refusal for a host key that has never been confirmed for this alias. First
 * contact no longer trusts and records the key automatically; the browser
 * shows the presented fingerprint and the user pins it explicitly. The
 * structured half carries the presented key type/fingerprint only, never key
 * material.
 */
function hostKeyUnpinnedError (alias, resolved, presented, cause) {
  const where = `${resolved.user}@${resolved.host}:${resolved.port}`
  const error = new Error(
    `host ${JSON.stringify(alias)} (${where}): first connection — this host key has not been confirmed yet.\n`
    + `presented: ${presented.keyType} ${presented.fingerprint}\n`
    + 'Verify this fingerprint (for example with "ssh-keygen -lf") against the remote host, confirm it in the remote-workspace panel, then connect again. '
    + 'Nothing was recorded and the connection was refused.',
    { cause },
  )
  // An unconfirmed key is fatal: retrying would hammer the server uninvited.
  error.fatal = true
  error.kind = 'hostkey'
  error.code = 'hostKeyUnpinned'
  error.unpinned = {
    alias,
    presented: {
      keyType: presented.keyType,
      fingerprint: presented.fingerprint,
    },
  }
  return error
}
/**
 * Tag a failure whose remote effect is unknown (e.g. a transport death during
 * write): the staged rename may have landed, so callers must say "check before
 * retrying".
 * @template {unknown} T
 * @param {T} error - the failure to tag.
 */
function markOutcomeUnknown (error) {
  if (error !== null && typeof error === 'object') error.outcome = 'unknown'
  return error
}

/** Resolve the ssh-agent endpoint for agent auth, or undefined when unavailable. */
function resolveAgentPath (configured) {
  if (typeof configured === 'string' && configured !== '') return configured
  const sock = process.env.SSH_AUTH_SOCK
  if (sock !== undefined && sock !== '') return sock
  if (process.platform === 'win32') return 'pageant'
  return undefined
}

/**
 * Ask an agent endpoint whether it actually answers. `resolveAgentPath` is a
 * name resolver (Windows always answers `pageant`), and ssh2 does not validate
 * until auth, where a dead agent's error replaces the real failure. A hung
 * agent times out and is treated as unreachable.
 * @returns {Promise<boolean>} true when the agent answered.
 */
async function agentIsReachable (agentPath) {
  let agent
  try {
    if (typeof createAgentImpl !== 'function') throw ssh2LoadError ?? new Error('ssh-workspace: ssh2 is not available')
    agent = createAgentImpl(agentPath)
  } catch {
    // An unusable endpoint (a path that is not a socket) throws here.
    return false
  }
  if (typeof agent?.getIdentities !== 'function') return false
  return await new Promise((resolve) => {
    let settled = false
    const done = (reachable) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(reachable)
    }
    const timer = setTimeout(() => done(false), 2_000)
    timer.unref?.()
    try {
      agent.getIdentities((error, keys) => done(error === undefined || error === null ? Array.isArray(keys) : false))
    } catch {
      done(false)
    }
  })
}


export { DEFAULTS, tuningOf, ftpCodeOf, runRemoteCommand, isAgentForwardingRefusal, hostKeyTypeOf, hostKeyFingerprint, hostKeyMismatchError, hostKeyUnpinnedError, markOutcomeUnknown, resolveAgentPath, agentIsReachable }
