/**
 * `engine.execStream`: a command whose stdout IS the payload.
 *
 * `exec` buffers and settles, which is right for a probe and wrong for "pipe a
 * directory through tar": the output may be gigabytes and must start arriving
 * while the command runs. The stream has to keep `exec`'s honesty, though, and
 * that is what this suite pins:
 *
 *  - bytes arrive in order, and a slow consumer pauses the channel (backpressure
 *    is the connection's business, not the heap's);
 *  - a NONZERO exit is a result, not an exception — the consumer decides;
 *  - a close WITHOUT an exit status rejects, because a truncated stream that
 *    looked finished would be unpacked as if it were complete;
 *  - the pooled connection is held for the whole stream and released exactly
 *    once, by the close or by `terminate()`, never both;
 *  - stderr is a bounded TAIL (16 KiB), available at any moment;
 *  - `cwd` becomes a `cd`, and an already-aborted signal never lets the command
 *    start.
 *
 * Run: node tests/engine/exec-stream-smoke.mjs
 */

import { EventEmitter } from 'node:events'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { fakeChannelEngine } from '../support/fake-channel-engine.mjs'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${label}`)
  } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

const { SshWorkspaceEngine, runRemoteCommand } = await import(pathToFileURL(path.join(pluginRoot, 'src/engine/engine.js')).href)

console.log('\n=== exec stream smoke ===\n')

/**
 * A channel double that behaves like ssh2's: stdout via `data`, stderr on its
 * own stream, `exit(code)` before `close()`, and pause/resume counted.
 *
 * The counters are the evidence for backpressure: a suite cannot see a real
 * socket's window, but it can see that the code paused the channel when the
 * consumer stopped reading.
 */
function fakeChannel () {
  const channel = new EventEmitter()
  channel.stderr = new EventEmitter()
  channel.state = { paused: 0, resumed: 0, closed: 0, ended: false }
  channel.pause = () => { channel.state.paused += 1 }
  channel.resume = () => { channel.state.resumed += 1 }
  channel.close = () => {
    channel.state.closed += 1
    channel.state.ended = true
    channel.emit('close')
  }
  channel.finish = (code, chunks = []) => {
    for (const chunk of chunks) channel.emit('data', Buffer.from(chunk))
    if (code !== undefined) channel.emit('exit', code, null)
    channel.state.ended = true
    channel.emit('close')
  }
  return channel
}

/** An engine whose one host hands out the prepared channel. */
function engineOver (channel) {
  const { engine, opens } = fakeChannelEngine([{ channel, release: () => { channel.state.released = (channel.state.released ?? 0) + 1 } }])
  const instance = Object.create(SshWorkspaceEngine.prototype)
  // Only the streaming path is under test; `openChannel` is the double's.
  instance.openChannel = engine.openChannel
  instance.audit = { entries: [], record (entry) { this.entries.push(entry) } }
  return { instance, opens, channel }
}

// ---------------------------------------------------------------------------
// [1] Bytes, in order, and the settle
// ---------------------------------------------------------------------------
await (async () => {
  console.log('[1] the stream carries the command\'s bytes')
  const channel = fakeChannel()
  const { instance } = engineOver(channel)
  const stream = await instance.execStream('dev', { command: 'tar -cf - -C /srv .' })
  const chunks = []
  const consumed = (async () => {
    for await (const chunk of stream.stdout) chunks.push(chunk.toString())
  })()
  channel.finish(0, ['a'.repeat(700), 'b'.repeat(700)])
  await consumed
  const result = await stream.result()
  check('every chunk arrives', chunks.join('').length === 1400, String(chunks.join('').length))
  // The async iterator may coalesce adjacent pushes, so order is asserted on the
  // concatenation: 700 a-bytes followed by 700 b-bytes.
  check('...in the order the channel emitted them', chunks.join('') === `${'a'.repeat(700)}${'b'.repeat(700)}`,
    JSON.stringify(chunks.map(c => c.length)))
  check('a zero exit resolves with its code', result.exitCode === 0, JSON.stringify(result))
  check('the connection hold is released once', channel.state.released === 1, String(channel.state.released))
  check('the audit row is one exec entry', instance.audit.entries.length === 1 && instance.audit.entries[0].channel === 'exec',
    JSON.stringify(instance.audit.entries))
})()
// ---------------------------------------------------------------------------
// [2] A nonzero exit is a result
// ---------------------------------------------------------------------------
await (async () => {
  console.log('\n[2] a nonzero exit is a result, not a throw')
  const channel = fakeChannel()
  const { instance } = engineOver(channel)
  const stream = await instance.execStream('dev', { command: 'tar -cf - .' })
  stream.stdout.resume()
  channel.stderr.emit('data', Buffer.from('tar: ./locked: Cannot open\n'))
  channel.finish(2)
  const result = await stream.result()
  check('exit 2 resolves with its code', result.exitCode === 2, JSON.stringify(result))
  check('stderr is available as a tail', /Cannot open/u.test(stream.stderrTail()), stream.stderrTail())
  check('...and the audit row carries the exit code', instance.audit.entries[0]?.exitCode === 2,
    JSON.stringify(instance.audit.entries[0]))
})()

// ---------------------------------------------------------------------------
// [3] No exit status means the bytes stopped, not that they finished
// ---------------------------------------------------------------------------
await (async () => {
  console.log('\n[3] a close without an exit status rejects')
  const channel = fakeChannel()
  const { instance } = engineOver(channel)
  const stream = await instance.execStream('dev', { command: 'tar -cf - .' })
  stream.stdout.resume()
  channel.emit('data', Buffer.from('partial'))
  channel.emit('close')
  let error
  try { await stream.result() } catch (caught) { error = caught }
  check('the result promise rejects', error instanceof Error, String(error))
  check('...and says the connection was lost', /connection was lost/u.test(String(error?.message)), String(error?.message))
  check('...the audit row is marked outcome-unknown', instance.audit.entries[0]?.outcomeUnknown === true,
    JSON.stringify(instance.audit.entries[0]))
  check('...and the hold was given back anyway', channel.state.released === 1, String(channel.state.released))
})()

// ---------------------------------------------------------------------------
// [4] terminate()
// ---------------------------------------------------------------------------
await (async () => {
  console.log('\n[4] terminate closes the channel and settles once')
  const channel = fakeChannel()
  const { instance } = engineOver(channel)
  const stream = await instance.execStream('dev', { command: 'tar -cf - .' })
  stream.stdout.resume()
  stream.terminate()
  stream.terminate()
  let error
  try { await stream.result() } catch (caught) { error = caught }
  check('terminate closes the channel', channel.state.closed >= 1, String(channel.state.closed))
  check('...settles the result (it cannot hang)', error instanceof Error, String(error))
  check('...releases the hold exactly once', channel.state.released === 1, String(channel.state.released))
  const after = channel.state.released
  channel.state.ended = true
  channel.emit('close')
  check('...and a later close does not release it twice', channel.state.released === after, String(channel.state.released))
})()

// ---------------------------------------------------------------------------
// [5] stderr is a bounded tail
// ---------------------------------------------------------------------------
await (async () => {
  console.log('\n[5] stderr keeps only its tail')
  const channel = fakeChannel()
  const { instance } = engineOver(channel)
  const stream = await instance.execStream('dev', { command: 'tar -cf - .' })
  stream.stdout.resume()
  channel.stderr.emit('data', Buffer.from('x'.repeat(20 * 1024)))
  channel.stderr.emit('data', Buffer.from('LAST LINE\n'))
  channel.finish(0)
  await stream.result()
  const tail = stream.stderrTail()
  check('the tail is bounded at 16 KiB', tail.length <= 16 * 1024, String(tail.length))
  check('...and keeps the newest bytes', tail.endsWith('LAST LINE\n') === true, JSON.stringify(tail.slice(-20)))
  check('...having dropped the oldest', tail.startsWith('x') === false || tail.length === 16 * 1024, String(tail.length))
})()

// ---------------------------------------------------------------------------
// [6] cwd, audit switch, and the pre-aborted signal
// ---------------------------------------------------------------------------
await (async () => {
  console.log('\n[6] the open spec')
  const channel = fakeChannel()
  const { instance, opens } = engineOver(channel)
  const stream = await instance.execStream('dev', { command: 'tar -cf - .', cwd: '/srv/out dir', channel: 'transfer', audit: false })
  stream.stdout.resume()
  channel.finish(0)
  await stream.result()
  check('cwd becomes a quoted cd prefix', opens[0]?.command === "cd '/srv/out dir' && tar -cf - .", String(opens[0]?.command))
  check('without cwd there is no prefix', await (async () => {
    const second = fakeChannel()
    const { instance: other, opens: otherOpens } = engineOver(second)
    const stream2 = await other.execStream('dev', { command: 'true' })
    stream2.stdout.resume()
    second.finish(0)
    await stream2.result()
    return otherOpens[0]?.command === 'true'
  })())
  check('audit: false writes no row', instance.audit.entries.length === 0, JSON.stringify(instance.audit.entries))

  const aborted = fakeChannel()
  const { instance: abortEngine } = engineOver(aborted)
  const controller = new AbortController()
  controller.abort()
  const third = await abortEngine.execStream('dev', { command: 'tar -cf - .', signal: controller.signal })
  let abortError
  try { await third.result() } catch (caught) { abortError = caught }
  check('an aborted signal closes the channel instead of running the command',
    aborted.state.closed >= 1 && abortError instanceof Error, String(aborted.state.closed))
})()

// ---------------------------------------------------------------------------
// [7] Backpressure reaches the channel
// ---------------------------------------------------------------------------
await (async () => {
  console.log('\n[7] a consumer that stops reading pauses the channel')
  const channel = fakeChannel()
  const { instance } = engineOver(channel)
  const stream = await instance.execStream('dev', { command: 'tar -cf - .' })
  // Push more than the readable's high-water mark without reading anything.
  for (let index = 0; index < 40; index += 1) channel.emit('data', Buffer.alloc(64 * 1024, index))
  check('the channel was paused', channel.state.paused >= 1, String(channel.state.paused))
  // Reading asks the stream for more, which is what resumes the channel.
  const first = stream.stdout.read()
  check('reading again resumed it', channel.state.resumed >= 1, String(channel.state.resumed))
  channel.finish(0)
  let drained = first?.length ?? 0
  for await (const chunk of stream.stdout) drained += chunk.length
  check('nothing was dropped while paused', drained === 40 * 64 * 1024, String(drained))
  await stream.result()
})()

// ---------------------------------------------------------------------------
// [8] Output truncation at a multi-byte character boundary
// ---------------------------------------------------------------------------
await (async () => {
  console.log('\n[8] the 2 MiB output cap keeps its marker even inside a multi-byte character')
  const MAX = 2 * 1024 * 1024
  const MARKER = '…[output truncated]'
  const channel = fakeChannel()
  const client = {
    exec (command, options, callback) { callback(undefined, channel) },
  }
  const pending = runRemoteCommand(client, 'cat payload', {
    budget: 0,
    maxBytes: MAX,
    signal: undefined,
    started: Date.now(),
    agentForward: false,
  })
  // '你' is three bytes, and 2 MiB (2097152) leaves a 2-byte remainder, so the
  // cap lands inside a character on purpose.
  channel.finish(0, ['你'.repeat(700_000)])
  const { outcome } = await pending
  const fullChars = Math.floor(MAX / 3)
  check('the output is marked truncated', outcome.truncated === true)
  check('...and ends with the truncation marker',
    outcome.stdout.endsWith(MARKER), JSON.stringify(outcome.stdout.slice(-40)))
  check('...the valid prefix before the cut is intact',
    outcome.stdout.startsWith('你'.repeat(fullChars)), String(outcome.stdout.length))
  // StringDecoder.end() flushes the incomplete sequence as U+FFFD, so the tail
  // is a visible replacement character rather than silently dropped bytes.
  check('...and the cut character is flushed as one replacement character before the marker',
    outcome.stdout === `${'你'.repeat(fullChars)}\uFFFD${MARKER}`,
    JSON.stringify(outcome.stdout.slice(-(MARKER.length + 4))))
})()

await (async () => {
  console.log('\n[8b] a cap that lands on a character boundary needs no replacement')
  const channel = fakeChannel()
  const client = {
    exec (command, options, callback) { callback(undefined, channel) },
  }
  const pending = runRemoteCommand(client, 'cat payload', {
    budget: 0,
    maxBytes: 6,
    signal: undefined,
    started: Date.now(),
    agentForward: false,
  })
  channel.finish(0, ['你你你你'])
  const { outcome } = await pending
  check('an aligned cap keeps exactly the complete characters',
    outcome.stdout === '你你…[output truncated]', JSON.stringify(outcome.stdout))
})()

// ---------------------------------------------------------------------------
// [9] Connection death after partial output: unknown outcome, visible in audit
// ---------------------------------------------------------------------------
await (async () => {
  console.log('\n[9] a command that dies after producing output reports an unknown outcome')
  const channel = fakeChannel()
  const instance = new SshWorkspaceEngine({ reconnect: false })
  const auditRows = []
  instance.audit = { record (entry) { auditRows.push(entry) } }
  const record = {
    alias: 'dev',
    client: {
      exec (command, options, callback) {
        callback(undefined, channel)
        setImmediate(() => channel.finish(undefined, ['partial output']))
      },
      end () {},
    },
    sftp: { on () {}, end () {} },
    streamSftp: undefined,
    idleAt: Date.now(),
    inFlight: 0,
    holds: 0,
    broken: false,
    jumpChain: { close () {} },
  }
  instance.acquire = async () => {
    instance.pool.set('dev', record)
    return record
  }
  const outcome = await instance.exec('dev', 'make build')
  check('the command result is marked unknown', outcome?.outcome === 'unknown', JSON.stringify(outcome))
  check('...it does not claim success', outcome?.success === false, String(outcome?.success))
  check('...the partial output is kept for diagnosis',
    outcome?.stdout === 'partial output', JSON.stringify(outcome?.stdout))
  check('...the audit row carries outcomeUnknown', auditRows.length === 1 && auditRows[0].outcomeUnknown === true,
    JSON.stringify(auditRows))
  check('...and the transport death reaches the diagnostics ring',
    instance.diagnostics.list().some(entry => entry.kind === 'disconnect'),
    JSON.stringify(instance.diagnostics.list().map(entry => entry.kind)))
  instance.dispose()
})()

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
