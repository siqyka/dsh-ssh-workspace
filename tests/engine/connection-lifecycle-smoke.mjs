/**
 * Connection lifecycle and request-body termination under a silent peer.
 *
 * P34: an SFTP open that never answers must not hold an alias forever; channel
 * error / close must mark the record broken and surface in diagnostics; one
 * SFTP request must time out on its own.
 * P35: a synchronous `Not connected` is transport loss, so safe reads replay
 * once while writes report `outcome: 'unknown'`; `openChannel` retries only the
 * channel-creation phase.
 * P36: `readJsonBody` settles when the client aborts or closes mid-body.
 *
 * Run: node tests/engine/connection-lifecycle-smoke.mjs
 */

import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '../..')
const supportDir = path.join(here, '..', 'support')

let passed = 0
const failures = []
function check (label, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${label}`)
  } else {
    failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== connection lifecycle smoke ===\n')

const coreRoot = process.env.DSH_CORE_ROOT
let realSsh2 = false
try {
  const ssh2 = createRequire(`${pluginRoot}/package.json`)('ssh2')
  realSsh2 = typeof ssh2.Server === 'function' && typeof ssh2.utils?.generateKeyPairSync === 'function'
} catch {
  realSsh2 = false
}
if (!realSsh2) {
  console.log('  SKIP  no real ssh2 is resolvable from this checkout')
  console.log('\n=== 0 passed, 0 failed, 1 suite skipped ===')
  process.exit(0)
}
if (coreRoot) process.env.DSH_PEER_ROOT = [coreRoot, process.env.DSH_PEER_ROOT].filter(Boolean).join(path.delimiter)

const { startFakeSshServer } = await import(pathToFileURL(path.join(supportDir, 'fake-ssh-server.mjs')).href)
const { HostConfigStore } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'hosts', 'store.js')).href)
const { HostStore } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'hosts', 'hosts.js')).href)
const { SshWorkspaceEngine, isTransportLossError } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'engine', 'engine.js')).href)
const { readJsonBody, BODY_TOO_LARGE } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'routes', 'kit.js')).href)

const cleanups = []
const track = (fn) => { cleanups.push(fn) }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function engineOver (server, tuning = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-connection-lifecycle-'))
  track(() => rmSync(dir, { recursive: true, force: true }))
  const storeFile = path.join(dir, 'hosts.json')
  writeFileSync(storeFile, JSON.stringify({
    version: 1,
    hosts: [{
      alias: 'fake',
      host: '127.0.0.1',
      port: server.port,
      user: 'tester',
      auth: { kind: 'password', password: 'sekret' },
    }],
  }, null, 2), 'utf8')
  const entryStore = new HostConfigStore(storeFile)
  // These cases exercise transport/SFTP lifecycle, not first trust: pin the
  // fake server's key so `acquire` reaches the handshake.
  entryStore.rememberHostKey('fake', {
    host: '127.0.0.1',
    port: server.port,
    keyType: 'ssh-ed25519',
    fingerprint: server.fingerprint,
  })
  const store = new HostStore(path.join(dir, 'no-ssh-config'), entryStore)
  const engine = new SshWorkspaceEngine({
    store,
    reconnect: false,
    sweepIntervalMs: 3_600_000,
    ...tuning,
  })
  track(() => engine.dispose())
  return engine
}

function recordOf (alias, client) {
  return {
    alias,
    client,
    sftp: { on () {}, end () {} },
    streamSftp: undefined,
    idleAt: Date.now(),
    inFlight: 0,
    holds: 0,
    broken: false,
    jumpChain: { close () {} },
    generation: 1,
    createdAt: Date.now(),
    agentForward: false,
    configStamp: undefined,
  }
}

function fakeChannel (exitCode = 0) {
  const channel = new EventEmitter()
  channel.stdout = new EventEmitter()
  channel.stderr = new EventEmitter()
  channel.signal = () => {}
  channel.close = () => {}
  queueMicrotask(() => channel.emit('close', exitCode))
  return channel
}

function scriptedEngine (builders) {
  const engine = new SshWorkspaceEngine({ reconnect: false, sweepIntervalMs: 3_600_000 })
  const queue = [...builders]
  const state = { attempts: 0 }
  engine.acquire = async (alias) => {
    state.attempts += 1
    const build = queue.shift()
    if (build === undefined) throw new Error(`no scripted connection left for ${alias}`)
    const record = build()
    engine.pool.set(alias, record)
    return record
  }
  return { engine, state }
}

// ---------------------------------------------------------------- P34: open timeout
console.log('[P34] SFTP open that never answers is bounded and does not wedge acquire')
{
  const options = { pluginRoot, password: 'sekret', acceptSftp: false }
  const server = await startFakeSshServer(options)
  track(() => server.close())
  const engine = await engineOver(server, { sftpOpenTimeoutMs: 500 })
  const started = Date.now()
  let error
  try {
    await engine.acquire('fake')
  } catch (caught) {
    error = caught
  }
  const elapsed = Date.now() - started
  check('acquire rejects with an identifiable timeout', error?.code === 'SFTP_OPEN_TIMEOUT', String(error?.code))
  check('the timeout message names SFTP and the budget', /SFTP channel open timed out after 500 ms/u.test(error?.message ?? ''), String(error?.message))
  check('the wait is bounded near the configured timeout', elapsed >= 300 && elapsed < 5_000, `elapsed=${elapsed}ms`)
  check('the single-flight slot is cleared after failure', engine.acquiring.size === 0, `acquiring=${engine.acquiring.size}`)
  check('no broken record is left in the pool', engine.pool.size === 0, `pool=${engine.pool.size}`)

  options.acceptSftp = true
  let recovered
  try {
    recovered = await engine.acquire('fake')
  } catch (caught) {
    recovered = caught
  }
  check('the next acquire can reconnect after the timeout', recovered?.broken === false && server.sftpChannels >= 1, recovered instanceof Error ? recovered.message : `sftpChannels=${server.sftpChannels}`)
}

// ---------------------------------------------------------------- P34: channel lifecycle
console.log('\n[P34] SFTP channel error / close mark the record and clear the pool')
{
  const server = await startFakeSshServer({ pluginRoot, password: 'sekret' })
  track(() => server.close())
  const engine = await engineOver(server)
  const record = await engine.acquire('fake')
  record.sftp.emit('error', new Error('sftp exploded'))
  await sleep(20)
  check('an SFTP error marks the record broken', record.broken === true)
  check('an SFTP error removes the record from the pool', engine.pool.get('fake') === undefined)
  check('the SFTP error is recorded in diagnostics',
    engine.diagnostics.list().some(entry => entry.kind === 'degraded' && /SFTP channel error: sftp exploded/u.test(entry.message)),
    JSON.stringify(engine.diagnostics.list().map(entry => entry.message)))
  const next = await engine.withSftp('fake', async (sftp, current) => current, { kind: 'read' })
  check('the next read reconnects on a fresh record', next !== record && next.broken === false && server.connections >= 2,
    `connections=${server.connections}`)
}

console.log('\n[P34] a closed SFTP channel makes the next read reconnect and a write unknown')
{
  const server = await startFakeSshServer({ pluginRoot, password: 'sekret' })
  track(() => server.close())
  const engine = await engineOver(server)
  const record = await engine.acquire('fake')
  record.sftp.emit('close')
  await sleep(20)
  check('a channel close marks the record broken', record.broken === true)
  check('a channel close removes the record from the pool', engine.pool.get('fake') === undefined)
  check('a channel close leaves a disconnect diagnostic',
    engine.diagnostics.list().some(entry => entry.kind === 'disconnect'),
    JSON.stringify(engine.diagnostics.list().map(entry => entry.kind)))
  const fresh = await engine.withSftp('fake', async (sftp, current) => current, { kind: 'read' })
  check('a read after channel close reconnects', fresh !== record && fresh.broken === false)

  let writeError
  try {
    await engine.withSftp('fake', async (sftp, current) => {
      current.sftp.emit('close')
      throw new Error('channel closed mid-write')
    }, { kind: 'write' })
  } catch (caught) {
    writeError = caught
  }
  check('a write on a dead channel is marked outcome unknown', writeError?.outcome === 'unknown', String(writeError?.outcome))
  check('the dead write record is removed from the pool', engine.pool.get('fake') === undefined)
}

console.log('\n[P34] streamChannel timeout clears the in-flight slot and degrades')
{
  const server = await startFakeSshServer({ pluginRoot, password: 'sekret' })
  track(() => server.close())
  const engine = await engineOver(server, { sftpOpenTimeoutMs: 500 })
  const record = await engine.acquire('fake')
  record.client.sftp = () => {}
  const channel = await engine.streamChannel(record)
  check('a stalled stream open degrades to the main channel', channel === record.sftp)
  check('the stream-opening slot is cleared after timeout', record.streamOpening === undefined)
  check('the degraded diagnostic names the timeout',
    engine.diagnostics.list().some(entry => entry.kind === 'degraded' && /stream channel unavailable.*timed out/u.test(entry.message)),
    JSON.stringify(engine.diagnostics.list().map(entry => entry.message)))
}

// ---------------------------------------------------------------- SFTP lanes
console.log('\n[LANE] transfer lane opens lazily, stays separate and is reused')
{
  const server = await startFakeSshServer({ pluginRoot, password: 'sekret' })
  track(() => server.close())
  const engine = await engineOver(server)
  const record = await engine.acquire('fake')
  const channelsBefore = server.sftpChannels
  let controlSeen
  await engine.withSftp('fake', async (sftp, current) => {
    controlSeen = sftp === current.sftp
  }, { kind: 'read' })
  check('withSftp defaults to the control SFTP session', controlSeen === true)
  check('the transfer session is absent until requested', record.transferSftp === undefined && server.sftpChannels === channelsBefore,
    `channels=${server.sftpChannels}`)

  let first
  await engine.withSftp('fake', async (sftp) => { first = sftp }, { kind: 'read', lane: 'transfer' })
  check('lane transfer lazily opens a second SFTP session',
    first !== undefined && first !== record.sftp && record.transferSftp === first && server.sftpChannels === channelsBefore + 1,
    `channels=${server.sftpChannels}`)
  let second
  await engine.withSftp('fake', async (sftp) => { second = sftp }, { kind: 'read', lane: 'transfer' })
  check('the transfer session is reused across operations',
    second === first && server.sftpChannels === channelsBefore + 1, `channels=${server.sftpChannels}`)
  let controlAgain
  await engine.withSftp('fake', async (sftp) => { controlAgain = sftp }, { kind: 'read' })
  check('the control lane still gets the original control session',
    controlAgain === record.sftp && controlAgain !== first)
  check('both lanes release the in-flight counter', record.inFlight === 0, `inFlight=${record.inFlight}`)
}

console.log('\n[LANE] closeRecord ends and clears both SFTP sessions')
{
  const server = await startFakeSshServer({ pluginRoot, password: 'sekret' })
  track(() => server.close())
  const engine = await engineOver(server)
  const record = await engine.acquire('fake')
  await engine.withSftp('fake', async () => {}, { kind: 'read', lane: 'transfer' })
  const control = record.sftp
  const transfer = record.transferSftp
  let controlEnded = false
  let transferEnded = false
  const controlEnd = control.end.bind(control)
  const transferEnd = transfer.end.bind(transfer)
  control.end = (...args) => { controlEnded = true; return controlEnd(...args) }
  transfer.end = (...args) => { transferEnded = true; return transferEnd(...args) }
  engine.closeRecord('fake', record)
  check('closeRecord ends the control SFTP session', controlEnded)
  check('closeRecord ends the transfer SFTP session', transferEnded)
  check('closeRecord clears both channel references',
    record.sftp === undefined && record.transferSftp === undefined)
  await sleep(30)
  check('closing the record closes the SSH connection', server.liveConnections === 0,
    `live=${server.liveConnections}`)
}

console.log('\n[LANE] a transport drop invalidates both sessions and the next use reopens both')
{
  const server = await startFakeSshServer({ pluginRoot, password: 'sekret' })
  track(() => server.close())
  const engine = await engineOver(server)
  const record = await engine.acquire('fake')
  await engine.withSftp('fake', async () => {}, { kind: 'read', lane: 'transfer' })
  const transfer = record.transferSftp
  let controlClosed = false
  let transferClosed = false
  record.sftp.on('close', () => { controlClosed = true })
  transfer.on('close', () => { transferClosed = true })
  server.dropAll()
  await sleep(80)
  check('a dropped transport marks the record broken', record.broken === true)
  check('a dropped transport removes the pooled record', engine.pool.get('fake') === undefined)
  check('both lane sessions close with the transport', controlClosed && transferClosed,
    `control=${controlClosed} transfer=${transferClosed}`)
  const fresh = await engine.withSftp('fake', async (sftp) => sftp, { kind: 'read', lane: 'transfer' })
  const nextRecord = engine.pool.get('fake')
  check('the next transfer reconnects and opens a fresh transfer session',
    nextRecord !== record && fresh !== transfer && nextRecord.transferSftp === fresh)
}

console.log('\n[LANE] a failed transfer-lane open fails explicitly without control fallback')
{
  const server = await startFakeSshServer({ pluginRoot, password: 'sekret' })
  track(() => server.close())
  const engine = await engineOver(server)
  const record = await engine.acquire('fake')
  const control = record.sftp
  record.client.sftp = (callback) => {
    queueMicrotask(() => callback(new Error('subsystem limit reached')))
  }
  let ran = false
  let error
  try {
    await engine.withSftp('fake', async () => { ran = true }, { kind: 'write', lane: 'transfer' })
  } catch (caught) {
    error = caught
  }
  check('a failing transfer-lane open fails the operation explicitly',
    error instanceof Error && /transfer SFTP channel/u.test(error.message), String(error?.message))
  check('the operation never runs on the control session as a fallback', ran === false)
  check('the transfer session stays unset after the failure', record.transferSftp === undefined)
  check('the control session and record stay usable',
    record.sftp === control && record.broken === false && engine.pool.get('fake') === record)
  check('the failed open is reported in diagnostics',
    engine.diagnostics.list().some(entry => entry.kind === 'degraded' && /transfer channel unavailable/u.test(entry.message)),
    JSON.stringify(engine.diagnostics.list().map(entry => entry.message)))
  let controlStill
  await engine.withSftp('fake', async (sftp) => { controlStill = sftp }, { kind: 'read' })
  check('control operations still use the control session', controlStill === control)
  check('the in-flight counter is released after the failed open', record.inFlight === 0,
    `inFlight=${record.inFlight}`)
}

console.log('\n[LANE] a transfer-session error invalidates both lanes')
{
  const server = await startFakeSshServer({ pluginRoot, password: 'sekret' })
  track(() => server.close())
  const engine = await engineOver(server)
  const record = await engine.acquire('fake')
  await engine.withSftp('fake', async () => {}, { kind: 'read', lane: 'transfer' })
  record.transferSftp.emit('error', new Error('transfer sftp exploded'))
  await sleep(30)
  check('a transfer-session error marks the record broken and clears the pool',
    record.broken === true && engine.pool.get('fake') === undefined)
  check('...and releases the control session too', record.sftp === undefined && record.transferSftp === undefined)
  check('...and records a transfer-lane diagnostic',
    engine.diagnostics.list().some(entry => entry.kind === 'degraded' && /SFTP transfer channel error: transfer sftp exploded/u.test(entry.message)),
    JSON.stringify(engine.diagnostics.list().map(entry => entry.message)))
}

// ---------------------------------------------------------------- P35: transport loss
console.log('\n[P35] synchronous Not connected marks the record and replays safe reads once')
{
  const dead = recordOf('h', { exec () { throw new Error('Not connected') }, end () {} })
  const live = recordOf('h', { exec (command, options, callback) { callback(null, fakeChannel(0)) }, end () {} })
  const { engine, state } = scriptedEngine([() => dead, () => live])
  let outcome
  try {
    outcome = await engine.exec('h', 'echo ok', { replay: 'safe' })
  } catch (caught) {
    outcome = caught
  }
  check('the safe command is replayed once', state.attempts === 2, `attempts=${state.attempts}`)
  check('the dead record is marked broken', dead.broken === true)
  check('the replayed command succeeds on the fresh record', outcome?.success === true, JSON.stringify(outcome))
  check('the fresh record stays pooled', engine.pool.get('h') === live)
}

console.log('\n[P35] a write is never replayed on synchronous transport loss')
{
  const dead = recordOf('h', { exec () { throw new Error('Not connected') }, end () {} })
  const { engine, state } = scriptedEngine([() => dead])
  let outcome
  try {
    outcome = await engine.exec('h', 'touch x')
  } catch (caught) {
    outcome = caught
  }
  check('the write ran on one attempt only', state.attempts === 1, `attempts=${state.attempts}`)
  check('the dead record is marked broken', dead.broken === true)
  check('the write outcome is unknown', outcome?.outcome === 'unknown', JSON.stringify(outcome))
  check('the dead write connection is not left pooled', engine.pool.get('h') === undefined)
}

console.log('\n[P35] ordinary command errors are not treated as transport loss')
{
  const healthy = recordOf('h', { exec () { throw new Error('Permission denied') }, end () {} })
  const { engine, state } = scriptedEngine([() => healthy])
  let outcome
  try {
    outcome = await engine.exec('h', 'echo ok', { replay: 'safe' })
  } catch (caught) {
    outcome = { error: caught instanceof Error ? caught.message : String(caught) }
  }
  check('a permission error is not retried', state.attempts === 1, `attempts=${state.attempts}`)
  check('a permission error leaves the record live', healthy.broken === false)
  check('the failure keeps its message', /Permission denied/u.test(outcome.error ?? ''), String(outcome.error))
  check('the transport classifier stays narrow',
    isTransportLossError(new Error('Not connected')) && isTransportLossError(new Error('channel open failure')) &&
      isTransportLossError(new Error('session termination')) && !isTransportLossError(new Error('No such file')))
}

console.log('\n[P35] openChannel retries synchronous transport loss once, then returns a live channel')
{
  const dead = recordOf('h', { exec () { throw new Error('Not connected') }, end () {} })
  const live = recordOf('h', { exec (command, options, callback) { callback(null, fakeChannel(0)) }, end () {} })
  const { engine, state } = scriptedEngine([() => dead, () => live])
  let opened
  try {
    opened = await engine.openChannel('h', 'echo ok')
  } catch (caught) {
    opened = caught
  }
  check('the channel open is retried once', state.attempts === 2, `attempts=${state.attempts}`)
  check('the dead record is marked broken', dead.broken === true)
  check('the returned channel uses the live record', opened?.record === live && typeof opened?.channel?.once === 'function')
  opened?.release?.()
  check('the live hold is released after close', live.holds === 0, `holds=${live.holds}`)
}

console.log('\n[P35] openChannel does not retry an ordinary refusal')
{
  const healthy = recordOf('h', { exec () { throw new Error('administratively prohibited') }, end () {} })
  const { engine, state } = scriptedEngine([() => healthy])
  let error
  try {
    await engine.openChannel('h', 'echo ok')
  } catch (caught) {
    error = caught
  }
  check('the refusal is thrown without a retry', error instanceof Error && state.attempts === 1, `attempts=${state.attempts}`)
  check('the live record stays live and unheld', healthy.broken === false && healthy.holds === 0)
}

// ---------------------------------------------------------------- P34: per-operation timeout
console.log('\n[P34] one SFTP request times out with a uniform error')
if (coreRoot) {
  const { sftpStatOrNull, sftpReadHandle } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'fs', 'remote-fs.js')).href)
  const stuck = { dshSshWorkspaceOperationTimeoutMs: 40, stat () {}, read () {} }
  let statError
  try {
    await sftpStatOrNull(stuck, '/slow')
  } catch (caught) {
    statError = caught
  }
  check('stat rejects within the per-operation timeout', statError !== undefined && /timed out after 40 ms/u.test(statError.message ?? ''), String(statError?.message))
  check('stat timeout is a typed filesystem failure', statError?.code === 'FS_IO_ERROR' && statError?.cause?.code === 'SFTP_TIMEOUT', String(statError?.code))

  let readError
  try {
    await sftpReadHandle(stuck, Buffer.from('h'), 0, 8, '/slow')
  } catch (caught) {
    readError = caught
  }
  check('read rejects within the per-operation timeout', readError !== undefined && /timed out after 40 ms/u.test(readError.message ?? ''), String(readError?.message))
  check('read timeout keeps the timeout cause', readError?.cause?.code === 'SFTP_TIMEOUT', String(readError?.cause?.code))
} else {
  console.log('  SKIP  DSH_CORE_ROOT is not set (needs @deepseek-ai/dsh-fs for remote-fs primitives)')
}

// ---------------------------------------------------------------- P36: body abort/close
console.log('\n[P36] readJsonBody settles when the client disconnects mid-body')
{
  const makeReq = () => {
    const req = new EventEmitter()
    req.resume = () => {}
    return req
  }
  const settleWithin = async (promise) => {
    const timeout = new Promise((resolve) => setTimeout(() => resolve(Symbol.for('body-timeout')), 300))
    return await Promise.race([promise, timeout])
  }

  const abortedReq = makeReq()
  const abortedPromise = readJsonBody(abortedReq)
  abortedReq.emit('data', Buffer.from('{"partial":'))
  abortedReq.emit('aborted')
  check('aborted mid-body resolves null', await settleWithin(abortedPromise) === null)

  const closedReq = makeReq()
  const closedPromise = readJsonBody(closedReq)
  closedReq.emit('data', Buffer.from('{"partial":'))
  closedReq.emit('close')
  check('close mid-body resolves null', await settleWithin(closedPromise) === null)

  const endedReq = makeReq()
  const endedPromise = readJsonBody(endedReq)
  endedReq.emit('data', Buffer.from('{"ok":true}'))
  endedReq.emit('end')
  endedReq.emit('close')
  const endedBody = await endedPromise
  check('a close after end does not overwrite the parsed body', endedBody?.ok === true, JSON.stringify(endedBody))

  const badReq = makeReq()
  const badPromise = readJsonBody(badReq)
  badReq.emit('data', Buffer.from('{"bad":'))
  badReq.emit('end')
  check('invalid JSON still resolves null', await badPromise === null)

  const hugeReq = makeReq()
  const hugePromise = readJsonBody(hugeReq)
  hugeReq.emit('data', Buffer.alloc(4 * 1024 * 1024 + 1))
  check('oversized body still yields BODY_TOO_LARGE', await hugePromise === BODY_TOO_LARGE)

  // The limit is "more than 4 MiB", so exactly 4 MiB is still accepted. The
  // fixture is valid JSON whose byte length is exact (no relying on a charset).
  const exactSize = 4 * 1024 * 1024
  const exactOverhead = Buffer.byteLength('{"pad":""}')
  const exactJson = `{"pad":"${'x'.repeat(exactSize - exactOverhead)}"}`
  check('the exact-cap fixture is exactly 4 MiB',
    Buffer.byteLength(exactJson) === exactSize, String(Buffer.byteLength(exactJson)))
  const exactReq = makeReq()
  const exactPromise = readJsonBody(exactReq)
  exactReq.emit('data', Buffer.from(exactJson))
  exactReq.emit('end')
  const exactBody = await exactPromise
  check('a body of exactly 4 MiB is accepted',
    exactBody?.pad?.length === exactSize - exactOverhead, String(exactBody?.pad?.length))

  // readJsonBody counts the actual bytes it receives and never reads the
  // Content-Length header: a header that lies short cannot admit an over-cap
  // stream, and a header that lies long neither rejects nor stalls a valid body.
  const shortDeclared = makeReq()
  shortDeclared.headers = { 'content-length': '4' }
  const shortDeclaredPromise = readJsonBody(shortDeclared)
  shortDeclared.emit('data', Buffer.alloc(exactSize + 1))
  check('an under-declared Content-Length does not bypass the byte cap',
    await shortDeclaredPromise === BODY_TOO_LARGE)

  const longDeclared = makeReq()
  longDeclared.headers = { 'content-length': String(8 * 1024 * 1024) }
  const longDeclaredPromise = readJsonBody(longDeclared)
  longDeclared.emit('data', Buffer.from('{"ok":true}'))
  longDeclared.emit('end')
  const longDeclaredBody = await longDeclaredPromise
  check('an over-cap Content-Length does not reject a small valid body early',
    longDeclaredBody?.ok === true, JSON.stringify(longDeclaredBody))

  const truncated = makeReq()
  truncated.headers = { 'content-length': '100' }
  const truncatedPromise = readJsonBody(truncated)
  truncated.emit('data', Buffer.from('{"ok":true}'))
  truncated.emit('end')
  const truncatedBody = await truncatedPromise
  check('a body shorter than its declared Content-Length is parsed by its actual bytes',
    truncatedBody?.ok === true, JSON.stringify(truncatedBody))
}

// The transfer lane's parallel chunk budget is opt-in and capped before it
// ever reaches a transfer: absent or non-numeric means the serial path.
{
  const defaults = new SshWorkspaceEngine({ reconnect: false, sweepIntervalMs: 3_600_000 })
  const clamped = new SshWorkspaceEngine({ reconnect: false, sweepIntervalMs: 3_600_000, transferConcurrency: 9 })
  const fractional = new SshWorkspaceEngine({ reconnect: false, sweepIntervalMs: 3_600_000, transferConcurrency: 2.9 })
  const low = new SshWorkspaceEngine({ reconnect: false, sweepIntervalMs: 3_600_000, transferConcurrency: 0 })
  check('engine transfer concurrency defaults to 1',
    defaults.tuning.transferConcurrency === 1, String(defaults.tuning.transferConcurrency))
  check('engine transfer concurrency is clamped to 1..4',
    clamped.tuning.transferConcurrency === 4 && fractional.tuning.transferConcurrency === 2 && low.tuning.transferConcurrency === 1,
    JSON.stringify([clamped.tuning.transferConcurrency, fractional.tuning.transferConcurrency, low.tuning.transferConcurrency]))
  defaults.dispose()
  clamped.dispose()
  fractional.dispose()
  low.dispose()
}

for (const cleanup of cleanups.reverse()) {
  try { await cleanup() } catch { /* cleanup is best-effort */ }
}

console.log(`\n=== ${passed} passed, ${failures.length} failed ===`)
if (failures.length > 0) {
  console.log(failures.map(item => `  FAIL  ${item}`).join('\n'))
}
process.exit(failures.length === 0 ? 0 : 1)
