/**
 * Connect-failure classification and the enrichment the engine wraps it in.
 *
 * The engine used to pass ssh2's raw transport errors straight through, so a
 * real outage (an overlay tunnel rebooting, leaving a host briefly
 * unreachable) surfaced as one opaque line: no host, no stage, no advice.
 * This suite pins the three layers of the fix:
 *
 * 1. THE MAPPING (`classifyConnectError`): every errno and message shape ssh2
 *    and the OS actually emit must land on its documented kind. A stand-in
 *    cannot prove this: the strings and codes ARE the contract.
 * 2. THE ENRICHMENT (`enrichConnectError`): the host-key refusal format the
 *    plugin already had (`host "alias" (user@host:port): …` + hint), the raw
 *    error preserved as `cause`, and a timeout naming how long it waited.
 * 3. THE WIRING: the host-key refusal keeps priority over the enrichment
 *    (asserted against the engine source, since a real mismatch needs a live
 *    server with a changed key), and a REAL engine acquire against a closed
 *    loopback port rejects with the enriched error AND leaves a
 *    `connect-failed` entry in the diagnostics ring the status surfaces read.
 *
 * Run: node tests/engine/connect-errors-smoke.mjs
 */

import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const { CONNECT_ERROR_KINDS, classifyConnectError, enrichConnectError } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'engine', 'connect-errors.js')).href)

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== connect errors smoke ===\n')

// ------------------------------------------------------------ kind vocabulary
console.log('[the kind vocabulary is a closed, stable set]')
{
  const kinds = Object.values(CONNECT_ERROR_KINDS)
  check('every advertised kind is a non-empty string', kinds.every(kind => typeof kind === 'string' && kind !== ''))
  check('the documented kinds all exist',
    ['timeout', 'refused', 'dns', 'unreachable', 'reset', 'protocol', 'auth', 'hostkey', 'unknown']
      .every(kind => kinds.includes(kind)), JSON.stringify(kinds))
}

// ------------------------------------------------------------ classification
console.log('\n[the ssh2/OS error shapes map to their documented kinds]')
{
  const kindOf = (error) => classifyConnectError(error).kind

  // The ready timeout's message contains "handshake" yet must NOT classify as
  // protocol: it is ssh2's own give-up timer, not a broken exchange.
  check('the ready-timeout message classifies as timeout',
    kindOf(new Error('Timed out while waiting for handshake')) === CONNECT_ERROR_KINDS.timeout,
    JSON.stringify(classifyConnectError(new Error('Timed out while waiting for handshake'))))
  check('the same message with ssh2\'s client-timeout level classifies as timeout',
    kindOf(Object.assign(new Error('Timed out while waiting for handshake'), { level: 'client-timeout' })) === CONNECT_ERROR_KINDS.timeout)
  check('an ETIMEDOUT socket error classifies as timeout',
    kindOf({ code: 'ETIMEDOUT', message: 'connect ETIMEDOUT 10.8.8.32:22' }) === CONNECT_ERROR_KINDS.timeout)
  check('ECONNREFUSED classifies as refused',
    kindOf({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:2222' }) === CONNECT_ERROR_KINDS.refused)
  check('ENOTFOUND classifies as dns',
    kindOf({ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND nope.example' }) === CONNECT_ERROR_KINDS.dns)
  check('a temporary DNS failure (EAI_AGAIN) classifies as dns too',
    kindOf({ code: 'EAI_AGAIN', message: 'getaddrinfo EAI_AGAIN nope.example' }) === CONNECT_ERROR_KINDS.dns)
  check('ssh2\'s wrapped resolver error (level client-dns) classifies as dns even without a code',
    kindOf(Object.assign(new Error("Error while looking up IPv4 address for 'nope.example': getaddrinfo ENOTFOUND nope.example"), { level: 'client-dns' })) === CONNECT_ERROR_KINDS.dns)
  check('EHOSTUNREACH classifies as unreachable',
    kindOf({ code: 'EHOSTUNREACH', message: 'connect EHOSTUNREACH 10.0.0.1:22' }) === CONNECT_ERROR_KINDS.unreachable)
  check('ENETUNREACH classifies as unreachable',
    kindOf({ code: 'ENETUNREACH', message: 'connect ENETUNREACH 10.0.0.1:22' }) === CONNECT_ERROR_KINDS.unreachable)
  check('ECONNRESET classifies as reset',
    kindOf({ code: 'ECONNRESET', message: 'read ECONNRESET' }) === CONNECT_ERROR_KINDS.reset)
  check('ECONNABORTED classifies as reset',
    kindOf({ code: 'ECONNABORTED', message: 'connect ECONNABORTED 10.0.0.1:22' }) === CONNECT_ERROR_KINDS.reset)
  check('"All configured authentication methods failed" classifies as auth',
    kindOf(new Error('All configured authentication methods failed')) === CONNECT_ERROR_KINDS.auth)
  check('the engine\'s keyboard-interactive failure classifies as auth',
    kindOf(new Error('authentication failed (keyboard-interactive): Password:')) === CONNECT_ERROR_KINDS.auth)
  // Host key must beat protocol: the raw fatal error carries level handshake.
  check('the raw host-key fatal error classifies as hostkey',
    kindOf(Object.assign(new Error('Host denied (verification failed)'), { level: 'handshake' })) === CONNECT_ERROR_KINDS.hostkey)
  check('"Key exchange failed" classifies as protocol',
    kindOf(Object.assign(new Error('Key exchange failed'), { level: 'handshake' })) === CONNECT_ERROR_KINDS.protocol)
  check('an unmatched message classifies as unknown and echoes the raw text',
    (() => {
      const { kind, summary } = classifyConnectError(new Error('something odd happened'))
      return kind === CONNECT_ERROR_KINDS.unknown && summary === 'something odd happened'
    })())
  check('a non-Error thrown value classifies as unknown without throwing',
    (() => {
      try {
        const { kind, summary } = classifyConnectError(undefined)
        return kind === CONNECT_ERROR_KINDS.unknown && summary === 'the connection failed'
      } catch { return false }
    })())
}

// ------------------------------------------------------------ enrichment
console.log('\n[the enrichment reads like the host-key refusal]')
{
  const refused = enrichConnectError('box', { user: 'me', host: '10.0.0.2', port: 2222 },
    Object.assign(new Error('connect ECONNREFUSED 10.0.0.2:2222'), { code: 'ECONNREFUSED' }))
  const lines = refused.message.split('\n')
  check('the first line names the alias and the exact endpoint',
    lines[0] === 'host "box" (me@10.0.0.2:2222): the server actively refused the connection on that port', lines[0])
  check('the hint follows on its own line', lines.length === 2 && lines[1].length > 0)
  check('the raw error is preserved as cause', refused.cause?.code === 'ECONNREFUSED')
  check('the classification is a property, not parsed text', refused.kind === CONNECT_ERROR_KINDS.refused)

  const timed = enrichConnectError('box', { user: 'me', host: 'h.example', port: 22 },
    Object.assign(new Error('Timed out while waiting for handshake'), { level: 'client-timeout' }), 15_000)
  check('a timeout states how long the engine waited', timed.message.includes('(waited 15s)'), timed.message.split('\n')[0])

  const bare = enrichConnectError('box', undefined, new Error('boom'))
  check('a missing descriptor does not print undefined@undefined',
    !bare.message.includes('undefined@undefined'), bare.message.split('\n')[0])
  check('a missing descriptor still classifies', bare.kind === CONNECT_ERROR_KINDS.unknown)
}

// ------------------------------------------------------------ wiring
console.log('\n[the engine wiring]')
{
  const source = [
    readFileSync(path.join(pluginRoot, 'src', 'engine', 'engine.js'), 'utf8'),
    readFileSync(path.join(pluginRoot, 'src', 'engine', 'engine-helpers.js'), 'utf8'),
  ].join('\n')
  const mismatchAt = source.indexOf('if (hostKey.mismatch !== undefined)')
  const enrichAt = source.indexOf('reject(enrichConnectError(')
  check('the host-key refusal branch exists and precedes the enrichment',
    mismatchAt > 0 && enrichAt > mismatchAt, `mismatch@${mismatchAt} enrich@${enrichAt}`)
  check('the host-key refusal carries the hostkey classification',
    /error\.kind = 'hostkey'/.test(source))
  check('the abort path is excluded from the enrichment',
    /error\?\.name === 'AbortError'/.test(source))
}

// A REAL dial: the one shape a stand-in cannot prove is that acquire() records
// the classified failure where the status surfaces read it.
console.log('\n[a real acquire records the classified failure]')
{
  const require = createRequire(path.join(pluginRoot, 'package.json'))
  let realSsh2 = false
  try {
    const ssh2 = require('ssh2')
    realSsh2 = typeof ssh2.Server === 'function'
  } catch { realSsh2 = false }
  if (!realSsh2) {
    console.log('  SKIP  no real ssh2 is resolvable from this checkout (the peer stub cannot dial)')
  } else {
    const { SshWorkspaceEngine } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'engine', 'engine.js')).href)
    const { HostConfigStore } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'hosts', 'store.js')).href)
    const { HostStore } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'hosts', 'hosts.js')).href)
    // A port that was just bound and released: guaranteed closed on loopback,
    // so the dial gets a real ECONNREFUSED instead of a timeout.
    const server = net.createServer()
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = server.address().port
    await new Promise((resolve) => server.close(resolve))
    const dir = mkdtempSync(path.join(tmpdir(), 'dsh-connect-errors-'))
    const engine = (() => {
      const storeFile = path.join(dir, 'hosts.json')
      writeFileSync(storeFile, JSON.stringify({
        version: 1,
        hosts: [{ alias: 'closed', host: '127.0.0.1', port, user: 'tester', auth: { kind: 'password', password: 'sekret' } }],
      }), 'utf8')
      const store = new HostStore(path.join(dir, 'no-ssh-config'), new HostConfigStore(storeFile))
      return new SshWorkspaceEngine({ store, reconnect: false, connectTimeoutMs: 3000 })
    })()
    try {
      let caught
      try { await engine.acquire('closed') } catch (error) { caught = error }
      check('a refused dial rejects with the enriched headline',
        typeof caught?.message === 'string' && new RegExp(`^host "closed" \\(tester@127\\.0\\.0\\.1:${port}\\): the server actively refused`, 'u').test(caught.message),
        caught?.message?.split('\n')[0])
      check('...carrying kind refused', caught?.kind === CONNECT_ERROR_KINDS.refused, String(caught?.kind))
      check('...and the raw ssh2 error as cause', caught?.cause?.code === 'ECONNREFUSED', String(caught?.cause?.code))
      const events = engine.diagnostics.entries.filter(event => event.kind === 'connect-failed')
      check('the failure is one connect-failed event in the diagnostics ring',
        events.length === 1, JSON.stringify(events.map(event => event.message)))
      check('...naming the host and the classified kind',
        events[0]?.message.startsWith('connect failed (refused): host "closed"'), events[0]?.message)
      check('...and the panel-facing failure row carries the same message',
        engine.failureRows().some(row => row.alias === 'closed' && row.error === caught.message))
    } finally {
      engine.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
