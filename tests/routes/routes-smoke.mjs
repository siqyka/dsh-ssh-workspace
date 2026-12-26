/**
 * Route-level checks for the transfer/download surface. The download and
 * upload routes re-apply the loopback/write fences outside ctx.fs; these tests
 * drive registered handlers with request/responses doubles, no server or host.
 *
 * Run: node tests/routes/routes-smoke.mjs
 */

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { routeSource } from '../support/route-source.mjs'
import { reaches } from '../support/module-graph.mjs'
import { createServer as createHttpServer, request as httpRequest } from 'node:http'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createHost } from '../support/plugin-host.mjs'
import { fakeUploadEngine } from '../support/fake-upload-sftp.mjs'
import { clientSource } from '../support/client-source.mjs'
import { resolveRemoteTarget } from '../../src/routes/remote-target.js'
import { accessRefusal, resolveAllowLan } from '../../src/routes/kit.js'
import { hostRoutes } from '../../src/routes/hosts.js'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

// The fence checks the deepest existing ancestor, so the fixture pre-creates only
// /srv; deeper directories are still created, which is what mkdirs checks.
const mountedEngine = (files, dirs = new Set()) => fakeUploadEngine(files, new Set(['/srv', ...dirs]))

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== routes smoke ===\n')

// ---------------------------------------------------------------------------
// Bare-identifier audit (runs even when the DSH tree is absent)
//
// The route family needs @deepseek-ai/dsh-fs and skips on a plain checkout;
// this reads the source and proves every SFTP helper is imported or declared.
// ---------------------------------------------------------------------------
{
  const source = routeSource(pluginRoot)
  const declared = new Set()
  const imported = new Set()
  for (const m of source.matchAll(/\bimport\s*\{([^}]+)\}\s*from/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim()
      if (name) imported.add(name)
    }
  }
  for (const m of source.matchAll(/\bimport\s+(\w+)\s+from/g)) imported.add(m[1])
  for (const m of source.matchAll(/\b(?:function|class)\s+(\w+)/g)) declared.add(m[1])
  for (const m of source.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=/g)) declared.add(m[1])

  const requiredHelpers = [
    'remoteParentOf', 'sftpUnlink', 'sftpMkdirp', 'sftpOpenHandle',
    'sftpReadHandle', 'sftpCloseHandle', 'sftpPublishRename', 'sftpStatOrNull',
  ]
  const missing = requiredHelpers.filter((helper) => {
    const used = new RegExp(`\\b${helper}\\s*\\(`).test(source)
    if (!used) return false
    return !(declared.has(helper) || imported.has(helper))
  })
  for (const helper of missing) {
    check(`the route family can resolve ${helper}()`, false, 'called but neither declared nor imported')
  }
  if (missing.length === 0) {
    check('every SFTP helper the transfer routes call is imported', true)
  }
}

// The route family resolves the DSH peer packages; the suite needs the
// assembled tree even though it never opens a connection.
//
// Dependency direction: the route layer must not reach the engine module.
// Importing the engine evaluates requirePeer('ssh2'), opens the host store and
// schedules reconnects. The walk is transitive because the bug was transitive.
// ---------------------------------------------------------------------------
{
  const routeDir = path.join(pluginRoot, 'src', 'routes')
  const entries = readdirSync(routeDir).filter(name => name.endsWith('.js')).map(name => path.join(routeDir, name))
  check('there is a route family to walk', entries.length >= 5, String(entries.length))
  const result = reaches(entries, path.join(pluginRoot, 'src', 'engine', 'engine.js'))
  check('the route layer does not reach lib/engine/engine.js',
    !result.reachable,
    result.chain === null ? '' : result.chain.map(file => path.relative(pluginRoot, file)).join(' -> '))
  // An unresolvable specifier is itself a finding; skipping it could "prove" anything.
  check('...and every internal import it walked resolved to a file',
    result.missing.length === 0, JSON.stringify(result.missing.slice(0, 4)))
}

// ---------------------------------------------------------------------------
// Provenance travels with the status payload
// ---------------------------------------------------------------------------
// Asserted against SOURCE: this suite skips without an assembled tree, and a skip
// is where "the payload stopped carrying its ages" would go unnoticed.
{
  const source = routeSource(pluginRoot)
  // Anchor on the exact property name AND the call: a renamed field would still
  // satisfy "a call exists" while the panel reads status.provenance and renders nothing.
  check('the status route ships a field literally named `provenance`',
    /^\s{8,}provenance: statusProvenance\(\{/mu.test(source),
    'no `provenance:` field')
  check('...computed from the probe cache, not a constant',
    /oldestProbe\(engine\)/u.test(source), 'no oldestProbe call')
  // The panel reads status.provenance.capabilities; a rename would leave it empty.
  const client = clientSource(pluginRoot)
  check('...under the name the panel reads',
    /status\.provenance\?\.capabilities/u.test(client), 'panel reads a different field')
}

// ---------------------------------------------------------------------------
// The byte routes' target splitter repairs a doubled spelling
// ---------------------------------------------------------------------------
{
  const doubled = resolveRemoteTarget('', 'ssh://box/srv/app/ssh://other/x/a.ts')
  check('a doubled ssh:// target folds to its innermost host and path',
    doubled?.alias === 'other' && doubled?.remotePath === '/x/a.ts', JSON.stringify(doubled))
  const explicit = resolveRemoteTarget('given', 'ssh://box/srv/app/ssh://other/x/a.ts')
  check('...and an explicit alias still wins over the folded prefix',
    explicit?.alias === 'given' && explicit?.remotePath === '/x/a.ts', JSON.stringify(explicit))
  check('a broken prefix is still a bad request after folding',
    resolveRemoteTarget('qiyk', 'ssh://broken') === undefined)
}

const coreRoot = process.env.DSH_CORE_ROOT
if (!coreRoot) {
  console.log('  SKIP  DSH_CORE_ROOT is not set (needs @deepseek-ai/dsh-fs)')
  console.log(`\n=== ${passed} passed, ${failures} failed, 1 suite skipped ===`)
  process.exit(failures === 0 ? 0 : 1)
}
process.env.DSH_PEER_ROOT = [coreRoot, process.env.DSH_PEER_ROOT].filter(Boolean).join(path.delimiter)

// ---------------------------------------------------------------------------
// The dynamic half: the routes load with ssh2 unresolvable
//
// A resolve hook refuses ssh2, then imports the route family. Uses
// module.registerHooks (Node >= 22.15); on Node 20 the probe reports that it
// did not run instead of claiming proof.
// ---------------------------------------------------------------------------
{
  const probeDir = mkdtempSync(path.join(os.tmpdir(), 'sshwsp-routes-'))
  try {
    const script = path.join(probeDir, 'probe.mjs')
    writeFileSync(script, `
import module from 'node:module'
if (typeof module.registerHooks !== 'function') {
  console.log('dynamic: skipped (module.registerHooks is unavailable on this Node)')
  process.exit(0)
}
module.registerHooks({
  resolve (specifier, context, nextResolve) {
    if (specifier === 'ssh2') throw new Error('ssh2 must not be loaded while importing the route layer')
    return nextResolve(specifier, context)
  },
})
const { makeRoutes } = await import(process.env.SSHWSP_ROUTES_URL)
console.log('routes loaded with ssh2 unresolvable:', typeof makeRoutes)
`, 'utf8')
    const run = spawnSync(process.execPath, [script], {
      encoding: 'utf8',
      env: { ...process.env, SSHWSP_ROUTES_URL: pathToFileURL(path.join(pluginRoot, 'src/routes/routes.js')).href },
    })
    const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
    const reason = output.split('\n').find(line => /ssh2|ERR_|Error:/u.test(line)) ?? output.trim().split('\n').slice(-2).join(' | ')
    if (output.includes('dynamic: skipped')) {
      console.log('  NOTE  the dynamic no-ssh2 probe did not run (Node without module.registerHooks)')
    } else {
      check('the route family imports in a process where ssh2 refuses to resolve',
        run.status === 0 && output.includes('routes loaded with ssh2 unresolvable: function'),
        reason)
    }
  } finally {
    rmSync(probeDir, { recursive: true, force: true })
  }
}

const { makeRoutes, ROUTES } = await import(pathToFileURL(path.join(pluginRoot, 'src/routes/routes.js')).href)

/** A response double that records what the handler wrote. */
function fakeRes () {
  const state = { status: undefined, headers: undefined, body: '', headersSent: false }
  const res = {
    get headersSent () { return state.headersSent },
    writeHead (status, headers) {
      state.status = status
      state.headers = headers
      state.headersSent = true
      return res
    },
    write (chunk) { state.body += String(chunk); return true },
    end (chunk) { if (chunk !== undefined) state.body += String(chunk); return res },
    on () {},
  }
  return { res, state }
}

/**
 * A request double carrying the fields the fence reads. body arrives through
 * data/end events so the handler's real JSON parsing runs.
 */
function fakeReq (options = {}) {
  const url = new URL(options.url ?? '/', 'http://localhost')
  const handlers = new Map()
  return {
    method: options.method ?? 'GET',
    url: options.url ?? '/',
    headers: options.headers ?? {},
    socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1', localPort: options.localPort ?? 4074 },
    on (event, handler) {
      handlers.set(event, handler)
      if (options.body !== undefined && event === 'end') {
        // Deliver asynchronously so readers attach both listeners before data arrives.
        setImmediate(() => {
          const dataHandler = handlers.get('data')
          if (dataHandler !== undefined) dataHandler(Buffer.from(JSON.stringify(options.body)))
          handler()
        })
      }
    },
  }
}

console.log('\n=== routes smoke ===\n')

const engine = mountedEngine(new Map([
  ['/srv/report.txt', Buffer.from('hello from the remote host')],
]), new Set(['/srv/subdir']))
const forwards = { list: () => [], open: async () => ({}), close: () => false }
const shells = { list: () => [], run: async () => ({}), close: () => 0 }

// The fence needs the target inside a mounted root; routes mount the fake host's
// /srv so valid requests prove the fence passes, not merely that they avoid 403.
const mountedRouter = (roots = ['ssh://a/srv']) => ({
  roots: new Set(roots),
  listRoots: () => roots.slice(),
  listDisabled: () => [],
  assertEnabled () {},
})
const routes = makeRoutes({ engine, router: mountedRouter(), forwards, shells, ctx: { get: () => undefined } })
const download = routes.find(route => route.path === ROUTES.download)

check('the download route is registered', download !== undefined)
check('the transfer route is registered', routes.some(route => route.path === ROUTES.transfer))

{
  const { res, state } = fakeRes()
  await download.handler(fakeReq({ remoteAddress: '10.0.0.5' }), res)
  check('a non-loopback request is refused', state.status === 403, String(state.status))
}

{
  const { res, state } = fakeRes()
  await download.handler(fakeReq({ headers: { host: 'evil.example:4074' } }), res)
  check('a rebinding Host header is refused', state.status === 403, String(state.status))
}

{
  const { res, state } = fakeRes()
  await download.handler(fakeReq({ method: 'POST', headers: { host: 'localhost:4074' } }), res)
  check('a non-GET method is refused', state.status === 405, String(state.status))
}

{
  const { res, state } = fakeRes()
  await download.handler(fakeReq({ url: `${ROUTES.download}?alias=a`, headers: { host: 'localhost:4074' } }), res)
  check('a missing path is refused', state.status === 400, String(state.status))
}

{
  const { res, state } = fakeRes()
  await download.handler(fakeReq({
    url: `${ROUTES.download}?alias=a&path=${encodeURIComponent('/srv/report.txt')}`,
    headers: { host: 'localhost:4074' },
  }), res)
  check('a valid request streams the file', state.status === 200, String(state.status))
  check('the body is the remote content', state.body === 'hello from the remote host', JSON.stringify(state.body))
  check('the response declares a download disposition',
    String(state.headers?.['content-disposition'] ?? '').includes('attachment'), JSON.stringify(state.headers?.['content-disposition']))
  check('the file handle is closed after streaming', engine.state.closed === engine.state.opened && engine.state.opened > 0,
    `opened=${engine.state.opened} closed=${engine.state.closed}`)
  // An open download must pin the connection past idleTimeoutMs: withSftp alone
  // releases inFlight when the callback returns, before the generator's reads finish.
  check('the connection is pinned while the stream is live',
    engine.state.holdsDuringStream >= 1, String(engine.state.holdsDuringStream))
  check('the pin is released once the stream ends',
    (engine.state.record?.holds ?? -1) === 0, String(engine.state.record?.holds))
}

// --- download: a file name node refuses to put in a header ----------------
//
// res.writeHead throws ERR_INVALID_CHAR for non-Latin-1 header values, and a remote
// UTF-8 name is exactly that. A response double accepts anything, so this block
// uses a real http server and lets node reject the header.
{
  const name = 'dzfp_20260602_戚盈凯_发票.pdf'
  const payload = Buffer.from('%PDF-1.4\n% remote invoice\n')
  const files = new Map([[`/srv/${name}`, payload]])
  const localEngine = mountedEngine(files)
  const localRoutes = makeRoutes({ engine: localEngine, router: mountedRouter(), forwards, shells, ctx: { get: () => undefined } })
  const route = localRoutes.find(entry => entry.path === ROUTES.download)
  const server = createHttpServer((req, res) => {
    // The handler must answer its own failures; a throw here is the bug.
    route.handler(req, res).catch(() => { try { res.writeHead(599); res.end() } catch { /* closed */ } })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  try {
    const result = await httpGetOnce(port, `/download?alias=a&path=${encodeURIComponent(`/srv/${name}`)}`)
    check('a non-ASCII name downloads instead of throwing ERR_INVALID_CHAR',
      result.status === 200, `status=${result.status} body=${result.body.toString('utf8').slice(0, 160)}`)
    check('the bytes arrive whole', result.body.equals(payload),
      `${result.body.length} of ${payload.length}`)
    const disposition = String(result.headers['content-disposition'] ?? '')
    check('every byte of the disposition is ASCII',
      /^[\x20-\x7e]*$/u.test(disposition), JSON.stringify(disposition))
    const star = /filename\*=UTF-8''([^;]+)/u.exec(disposition)?.[1]
    check('the real name travels in the extended form',
      star !== undefined && decodeURIComponent(star) === name, String(star))
    const plain = /filename="([^"]*)"/u.exec(disposition)?.[1]
    check('the ASCII fallback keeps the extension',
      /^[\x20-\x7e]*[.]pdf$/u.test(plain ?? ''), String(plain))
  } finally {
    await new Promise(resolve => server.close(resolve))
  }

  // A remote name with CRLF must not inject a header line; either a refusal or a 200
  // without a line break is safe.
  const hostile = 'evil\r\nx-injected: yes.txt'
  files.set(`/srv/${hostile}`, Buffer.from('x'))
  const server2 = createHttpServer((req, res) => {
    route.handler(req, res).catch(() => { try { res.writeHead(599); res.end() } catch { /* closed */ } })
  })
  await new Promise(resolve => server2.listen(0, '127.0.0.1', resolve))
  const port2 = server2.address().port
  try {
    const result = await httpGetOnce(port2, `/download?alias=a&path=${encodeURIComponent(`/srv/${hostile}`)}`)
    const disposition = String(result.headers['content-disposition'] ?? '')
    check('a CRLF in the remote name never reaches the headers',
      result.status !== 200 || (!/[\r\n]/u.test(disposition) && /^[\x20-\x7e]*$/u.test(disposition)),
      `status=${result.status} disposition=${JSON.stringify(disposition)}`)
    check('the two halves of the name are not run together',
      result.status !== 200 || /evil__x-injected/u.test(disposition),
      `status=${result.status} disposition=${JSON.stringify(disposition)}`)
  } finally {
    await new Promise(resolve => server2.close(resolve))
  }
}

/**
 * One GET against a live server, collecting status, headers and body.
 * @returns {Promise<{ status: number, headers: object, body: Buffer }>} the reply.
 */
function httpGetOnce (port, urlPath) {
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      host: '127.0.0.1',
      port,
      path: urlPath,
      method: 'GET',
      headers: { host: `localhost:${port}`, connection: 'close' },
    }, (response) => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }))
      response.on('error', reject)
    })
    request.on('error', reject)
    request.end()
  })
}

{
  const { res, state } = fakeRes()
  await download.handler(fakeReq({
    url: `${ROUTES.download}?alias=a&path=${encodeURIComponent('/srv/missing.txt')}`,
    headers: { host: 'localhost:4074' },
  }), res)
  // A 2xx would make the browser save the JSON error as a file; the status is the
  // only channel the download flow honours.
  check('a missing remote file is NOT answered with 2xx', state.status !== 200 && state.status !== 204,
    String(state.status))
  check('a missing remote file answers 404', state.status === 404, String(state.status))
  check('a missing remote file still explains itself', JSON.parse(state.body).error !== undefined, state.body)
}

{
  // A directory target is a bad request, not a server failure.
  const { res, state } = fakeRes()
  await download.handler(fakeReq({
    url: `${ROUTES.download}?alias=a&path=${encodeURIComponent('/srv/subdir')}`,
    headers: { host: 'localhost:4074' },
  }), res)
  check('download of a directory answers 400', state.status === 400, String(state.status))
}

// --- download-tree (the archive route) ------------------------------------
// A browser cannot be handed a folder, so the archive route accepts a directory
// and refuses a plain file, which the single-file route would accept.
// would arrive as a tar the user did not ask for.
const downloadTree = routes.find(route => route.path === ROUTES.downloadTree)
check('the directory-archive route is registered', downloadTree !== undefined)

{
  const { res, state } = fakeRes()
  await downloadTree.handler(fakeReq({ remoteAddress: '10.0.0.5' }), res)
  check('a non-loopback archive request is refused', state.status === 403, String(state.status))
}

{
  const { res, state } = fakeRes()
  await downloadTree.handler(fakeReq({ headers: { host: 'evil.example:4074' } }), res)
  check('a rebinding Host is refused for the archive route', state.status === 403, String(state.status))
}

{
  const { res, state } = fakeRes()
  await downloadTree.handler(fakeReq({ method: 'POST', headers: { host: 'localhost:4074' } }), res)
  check('a non-GET archive request is refused', state.status === 405, String(state.status))
}

{
  const { res, state } = fakeRes()
  await downloadTree.handler(fakeReq({ url: `${ROUTES.downloadTree}?alias=a`, headers: { host: 'localhost:4074' } }), res)
  check('an archive request without a path is refused', state.status === 400, String(state.status))
}

{
  const { res, state } = fakeRes()
  await downloadTree.handler(fakeReq({
    url: `${ROUTES.downloadTree}?alias=a&path=${encodeURIComponent('/srv/missing')}`,
    headers: { host: 'localhost:4074' },
  }), res)
  check('a missing remote directory answers 404', state.status === 404, String(state.status))
}

{
  // A FILE through the archive route: the status must say so, since once headers
  // are out the only signal left is a truncated archive.
  const { res, state } = fakeRes()
  await downloadTree.handler(fakeReq({
    url: `${ROUTES.downloadTree}?alias=a&path=${encodeURIComponent('/srv/report.txt')}`,
    headers: { host: 'localhost:4074' },
  }), res)
  check('a plain file is refused by the archive route', state.status === 400, String(state.status))
  check('...and the refusal names the route that does handle it',
    String(JSON.parse(state.body).error ?? '').includes('/download'), state.body)
}

// --- transfer-probe (the read-only half of the "ask" policy) ---------------
// The probe asks which names are taken; a path escaping the directory would turn
// it into an existence oracle. The fence check also consults mounted roots.
const probe = routes.find(route => route.path === ROUTES.transferProbe)
check('the transfer-probe route is registered', probe !== undefined)

{
  const { res, state } = fakeRes()
  await probe.handler(fakeReq({ remoteAddress: '10.0.0.5', method: 'POST' }), res)
  check('a non-loopback probe is refused', state.status === 403, String(state.status))
}

{
  const { res, state } = fakeRes()
  await probe.handler(fakeReq({ method: 'GET', headers: { host: 'localhost:4074' } }), res)
  check('a non-POST probe is refused', state.status === 405, String(state.status))
}

{
  const json = (body) => fakeReq({
    method: 'POST',
    headers: { host: 'localhost:4074', 'content-type': 'application/json' },
    body,
  })
  const post = async (body) => {
    const { res, state } = fakeRes()
    await probe.handler(json(body), res)
    return state
  }

  check('a probe without a direction is refused', (await post({ dir: '/srv', names: [] })).status === 400)
  check('a probe with a bogus direction is refused', (await post({ direction: 'sideways', dir: '/srv', names: [] })).status === 400)
  check('a probe without a dir is refused', (await post({ direction: 'upload', names: [] })).status === 400)
  check('a probe without names is refused', (await post({ direction: 'upload', dir: '/srv' })).status === 400)
  check('a probe with non-string names is refused', (await post({ direction: 'upload', dir: '/srv', names: [42] })).status === 400)
  for (const hostile of ['../escape.txt', 'a/b.txt', 'a\\b.txt', '..', '.']) {
    const state = await post({ direction: 'upload', alias: 'a', dir: '/srv', names: [hostile] })
    check(`a probe name ${JSON.stringify(hostile)} is refused as a path escape`, state.status === 400,
      `status=${state.status} body=${state.body}`)
  }
  {
    const state = await post({ direction: 'upload', alias: 'a', dir: '/srv', names: Array.from({ length: 501 }, (_, i) => `f${i}`) })
    check('a probe over the name cap is refused', state.status === 400,
      `status=${state.status} body=${state.body}`)
  }

  // The empty question is legal and must look like success, not a skipped validation.
  {
    const state = await post({ direction: 'upload', alias: 'a', dir: '/srv', names: [] })
    const body = JSON.parse(state.body)
    check('a probe with no names answers an empty list', state.status === 200 && body.ok === true && Array.isArray(body.existing) && body.existing.length === 0,
      `${state.status} ${state.body}`)
  }

  // The engine serves /srv/report.txt and /srv/subdir, so one readdir answers a
  // taken file, a taken directory and an absent name — in the request's order.
  {
    const state = await post({ direction: 'upload', alias: 'a', dir: '/srv', names: ['absent.txt', 'subdir', 'report.txt'] })
    const body = JSON.parse(state.body)
    check('an upload probe answers the taken names', state.status === 200 && JSON.stringify(body.existing) === JSON.stringify(['subdir', 'report.txt']),
      `${state.status} ${state.body}`)
  }

  check('an upload probe without an alias is refused', (await post({ direction: 'upload', dir: '/srv', names: ['x'] })).status === 400)
  check('an upload probe with a relative dir is refused', (await post({ direction: 'upload', alias: 'a', dir: 'srv', names: ['x'] })).status === 400)

  // A missing directory is the caller's to notice: the probe reports 404 up front.
  {
    const state = await post({ direction: 'upload', alias: 'a', dir: '/srv/missing', names: ['x'] })
    check('an upload probe against a missing directory answers 404', state.status === 404,
      `status=${state.status} body=${state.body}`)
  }

  // Local paths are fenced by the owning session; with no session there is no owner and no answer.
  {
    const state = await post({ direction: 'download', sessionId: 's-none', dir: '.', names: ['x'] })
    check('a download probe without the owning session is refused', state.status === 403,
      `status=${state.status} body=${state.body}`)
  }
}

// --- transfer-probe: the mounted-roots fence still applies ----------------
// A probe is a read about a WRITE destination, so it consults the same
// assertEnabled as the upload rather than becoming a host-wide name oracle.
{
  const assertCalls = []
  const fencedRouter = {
    roots: new Set(['ssh://a/srv']),
    listRoots: () => ['ssh://a/srv'],
    listDisabled: () => [],
    assertEnabled (alias, target) {
      assertCalls.push([alias, target])
      if (target === '/etc') throw Object.assign(new Error('outside the mounts'), { code: 'FS_PERMISSION_DENIED' })
    },
  }
  const fencedRoutes = makeRoutes({
    engine: mountedEngine(new Map([['/srv/report.txt', Buffer.from('x')]])),
    router: fencedRouter, forwards, shells, ctx: { get: () => undefined },
  })
  const fencedProbe = fencedRoutes.find(route => route.path === ROUTES.transferProbe)
  const post = async (body) => {
    const { res, state } = fakeRes()
    await fencedProbe.handler(fakeReq({
      method: 'POST',
      headers: { host: 'localhost:4074', 'content-type': 'application/json' },
      body,
    }), res)
    return state
  }
  const refused = await post({ direction: 'upload', alias: 'a', dir: '/etc', names: ['cron'] })
  check('an upload probe outside the mounted roots is refused', refused.status === 403,
    `status=${refused.status} body=${refused.body}`)
  const allowed = await post({ direction: 'upload', alias: 'a', dir: '/srv', names: ['report.txt'] })
  check('the in-roots probe is answered', allowed.status === 200 && JSON.parse(allowed.body).existing.length === 1,
    `${allowed.status} ${allowed.body}`)
  check('...and the fence saw exactly the directory the probe asked about',
    JSON.stringify(assertCalls) === JSON.stringify([['a', '/etc'], ['a', '/srv']]),
    JSON.stringify(assertCalls))
}

// --- upload ---------------------------------------------------------------
const upload = routes.find(route => route.path === ROUTES.upload)
check('the upload route is registered', upload !== undefined)

{
  const { res, state } = fakeRes()
  await upload.handler(fakeReq({ remoteAddress: '10.0.0.5', method: 'POST' }), res)
  check('a non-loopback upload is refused', state.status === 403, String(state.status))
}

{
  const { res, state } = fakeRes()
  await upload.handler(fakeReq({ method: 'POST', headers: { host: 'evil.example:4074' } }), res)
  check('a rebinding Host header is refused for upload', state.status === 403, String(state.status))
}

{
  const { res, state } = fakeRes()
  await upload.handler(fakeReq({ method: 'GET', headers: { host: 'localhost:4074' } }), res)
  check('a non-POST upload is refused', state.status === 405, String(state.status))
}

{
  const { res, state } = fakeRes()
  await upload.handler(fakeReq({
    method: 'POST',
    url: `${ROUTES.upload}?alias=a&path=${encodeURIComponent('/srv')}`,
    headers: { host: 'localhost:4074', 'content-type': 'application/octet-stream' },
  }), res)
  check('an upload without a name is refused', state.status === 400, String(state.status))
}

{
  // A name carrying a separator would escape the directory being browsed.
  for (const hostile of ['../escape.txt', 'a/b.txt', 'a\\b.txt', '..', '.']) {
    const { res, state } = fakeRes()
    await upload.handler(fakeReq({
      method: 'POST',
      url: `${ROUTES.upload}?alias=a&path=${encodeURIComponent('/srv')}&name=${encodeURIComponent(hostile)}`,
      headers: { host: 'localhost:4074', 'content-type': 'application/octet-stream' },
    }), res)
    check(`the name ${JSON.stringify(hostile)} is refused as a path escape`, state.status === 400,
      `status=${state.status} body=${state.body}`)
  }
}

// --- upload: the CSRF premise is the media type ---------------------------
// /upload carries raw bytes, so it demands application/octet-stream like other POST
// routes demand JSON — a cross-site form cannot send it.
{
  // An otherwise VALID request (loopback, right Host/method/name) with the wrong
  // media type, so a refusal cannot be explained by anything else.
  const url = `${ROUTES.upload}?alias=a&path=${encodeURIComponent('/srv/app')}&name=notes.txt`
  for (const [label, contentType] of [
    ['missing content-type', null],
    ['text/plain (a form is allowed to send this)', 'text/plain'],
    ['application/x-www-form-urlencoded', 'application/x-www-form-urlencoded'],
    ['multipart/form-data', 'multipart/form-data; boundary=x'],
    ['application/json (the JSON guard is not the raw guard)', 'application/json'],
  ]) {
    const files = new Map()
    const localEngine = mountedEngine(files)
    const localRoutes = makeRoutes({
      engine: localEngine, router: mountedRouter(), forwards, shells, ctx: { get: () => undefined },
    })
    const localUpload = localRoutes.find(route => route.path === ROUTES.upload)
    const { res, state } = fakeRes()
    await localUpload.handler(fakeUploadReq({
      url,
      chunks: [Buffer.from('attacker bytes')],
      contentType,
    }), res)
    check(`an upload with ${label} is refused with 415`, state.status === 415, `status=${state.status} body=${state.body}`)
    check(`an upload with ${label} writes NO bytes`, files.size === 0, `files=${[...files.keys()].join(',')}`)
    // Refused before the first remote call: no staging file and no directory.
    check(`an upload with ${label} never reached SFTP`,
      localEngine.state.opened === 0 && localEngine.state.mkdirs.length === 0,
      `opened=${localEngine.state.opened} mkdirs=${localEngine.state.mkdirs.length}`)
  }

  // Control: the same request with the right type succeeds.
  const files = new Map()
  const localEngine = mountedEngine(files)
  const localRoutes = makeRoutes({
    engine: localEngine, router: mountedRouter(), forwards, shells, ctx: { get: () => undefined },
  })
  const localUpload = localRoutes.find(route => route.path === ROUTES.upload)
  const { res, state } = fakeRes()
  await localUpload.handler(fakeUploadReq({
    url,
    chunks: [Buffer.from('legitimate bytes')],
  }), res)
  check('the same request with application/octet-stream succeeds', state.status === 200, `status=${state.status} body=${state.body}`)
  check('the accepted upload actually wrote its bytes', files.size === 1, `files=${[...files.keys()].join(',')}`)
}

/**
 * A request double carrying a streamable body. The handler consumes
 * for await (const chunk of req), so this exposes an async iterator.
 */
function fakeUploadReq ({ url, host = 'localhost:4074', chunks, method = 'POST', contentType = 'application/octet-stream', remoteAddress = '127.0.0.1' }) {
  let index = 0
  return {
    method,
    url,
    // null sends no Content-Type; a default parameter would turn undefined into the accepted type.
    headers: contentType === null ? { host } : { host, 'content-type': contentType },
    socket: { remoteAddress, localPort: 4074 },
    on () {},
    [Symbol.asyncIterator] () {
      return {
        async next () {
          if (index >= chunks.length) return { done: true, value: undefined }
          const value = chunks[index]
          index += 1
          return { done: false, value }
        },
      }
    },
  }
}

// --- upload: the write path itself ---------------------------------------
// The refusals above never reach SFTP; these drive bytes in, staged, renamed, with mkdir.
{
  const files = new Map()
  const localEngine = mountedEngine(files)
  const uploadNotes = []
  const localRoutes = makeRoutes({
    engine: localEngine, router: mountedRouter(), forwards, shells, ctx: { get: () => undefined },
    noteWrite: (alias, remotePath) => uploadNotes.push(`${alias} ${remotePath}`),
  })
  const localUpload = localRoutes.find(route => route.path === ROUTES.upload)
  const { res, state } = fakeRes()
  await localUpload.handler(fakeUploadReq({
    url: `${ROUTES.upload}?alias=a&path=${encodeURIComponent('/srv/app')}&name=${encodeURIComponent('artifact.bin')}`,
    chunks: [Buffer.from('hello '), Buffer.from('remote')],
  }), res)
  const body = JSON.parse(state.body)
  check('a real upload succeeds', body.ok === true, state.body)
  check('a real upload reports the byte count', body.bytes === 'hello remote'.length, String(body.bytes))
  check('a real upload publishes by rename onto the destination',
    localEngine.state.renamed.length === 1 && localEngine.state.renamed[0][1] === '/srv/app/artifact.bin',
    JSON.stringify(localEngine.state.renamed))
  check('a real upload stages under a sibling temp name, not the destination',
    localEngine.state.renamed.length === 1 && localEngine.state.renamed[0][0] !== '/srv/app/artifact.bin',
    JSON.stringify(localEngine.state.renamed[0] ?? null))
  check('a real upload creates the destination directory',
    localEngine.state.mkdirs.includes('/srv/app'), JSON.stringify(localEngine.state.mkdirs))
  check('the destination ends up holding the uploaded bytes',
    files.get('/srv/app/artifact.bin')?.toString() === 'hello remote',
    String(files.get('/srv/app/artifact.bin')))
  check('the upload answers with the resolved remote path',
    body.remotePath === '/srv/app/artifact.bin', String(body.remotePath))
  check('...and the landed upload is reported to noteWrite with the host alias',
    uploadNotes.length === 1 && uploadNotes[0] === 'a /srv/app/artifact.bin', JSON.stringify(uploadNotes))
}

// --- upload: an empty file is still a real upload -------------------------
// A zero-byte file must still be staged, published and reported as bytes: 0, so
// for await over an empty stream cannot skip the publish step.
{
  const files = new Map()
  const emptyEngine = mountedEngine(files)
  const emptyRoutes = makeRoutes({
    engine: emptyEngine, router: mountedRouter(), forwards, shells, ctx: { get: () => undefined },
  })
  const emptyUpload = emptyRoutes.find(route => route.path === ROUTES.upload)
  const { res, state } = fakeRes()
  await emptyUpload.handler(fakeUploadReq({
    url: `${ROUTES.upload}?alias=a&path=${encodeURIComponent('/srv/app')}&name=${encodeURIComponent('empty.txt')}`,
    chunks: [],
  }), res)
  const body = JSON.parse(state.body)
  check('a zero-byte upload succeeds', body.ok === true && body.bytes === 0, state.body)
  check('a zero-byte upload reports the destination path',
    body.remotePath === '/srv/app/empty.txt', String(body.remotePath))
  check('a zero-byte upload still publishes by rename',
    emptyEngine.state.renamed.length === 1 && emptyEngine.state.renamed[0][1] === '/srv/app/empty.txt',
    JSON.stringify(emptyEngine.state.renamed))
  check('a zero-byte upload leaves an empty file at the destination',
    files.get('/srv/app/empty.txt')?.length === 0, String(files.get('/srv/app/empty.txt')?.length))
}

// --- upload: the chunked JSON transport -----------------------------------
// The desktop shell's dsh-app://app/ origin drops raw Blob bodies, so bytes travel
// base64-encoded in bounded JSON chunks. These pin APPEND semantics: chunk 2 must
// add to chunk 1 rather than replace it.
const chunkRoute = routes.find(route => route.path === ROUTES.uploadChunk)
check('the chunked upload route is registered', chunkRoute !== undefined)

async function postChunk (route, body, chunks = []) {
  const { res, state } = fakeRes()
  await route.handler(fakeReq({
    method: 'POST',
    url: ROUTES.uploadChunk,
    headers: { host: 'localhost:4074', 'content-type': 'application/json' },
    body,
  }), res)
  return state
}
{
  const files = new Map()
  const chunkEngine = mountedEngine(files)
  const chunkNotes = []
  const chunkRoutes = makeRoutes({ engine: chunkEngine, router: mountedRouter(), forwards, shells, ctx: { get: () => undefined }, noteWrite: (alias, remotePath) => chunkNotes.push(`${alias} ${remotePath}`) })
  const route = chunkRoutes.find(entry => entry.path === ROUTES.uploadChunk)
  const dir = '/srv/chunked'
  const name = 'three-chunks.bin'
  const uploadId = 'a'.repeat(32)
  const parts = [Buffer.from('abc'), Buffer.from('de'), Buffer.from('fghi')]
  let offset = 0
  for (const [index, part] of parts.entries()) {
    const state = await postChunk(route, {
      alias: 'a',
      path: dir,
      name,
      uploadId,
      offset,
      data: Buffer.from(part).toString('base64'),
      final: index === parts.length - 1,
    })
    check(`chunk ${index} is accepted`, JSON.parse(state.body).ok === true, state.body)
    offset += part.length
  }
  check('the chunks are concatenated in order, not overwritten',
    files.get(`${dir}/${name}`)?.toString() === 'abcdefghi', String(files.get(`${dir}/${name}`)))
  check('the chunked upload publishes exactly once',
    chunkEngine.state.renamed.length === 1 && chunkEngine.state.renamed[0][1] === `${dir}/${name}`,
    JSON.stringify(chunkEngine.state.renamed))
  check('...and the publish is reported to noteWrite, but the intermediate chunks are not',
    chunkNotes.length === 1 && chunkNotes[0] === `a ${dir}/${name}`, JSON.stringify(chunkNotes))
  check('the first chunk truncates any previous attempt for the same id',
    chunkEngine.state.openFlags[0]?.flags === 'w', String(chunkEngine.state.openFlags[0]?.flags))
  check('later chunks reopen the staging file for appending',
    chunkEngine.state.openFlags.slice(1).every(entry => entry.flags === 'r+'),
    JSON.stringify(chunkEngine.state.openFlags.slice(1)))
  check('a zero-byte file still lands when sent as one empty chunk', await (async () => {
    const emptyFile = await postChunk(route, {
      alias: 'a', path: dir, name: 'empty.bin', uploadId: 'b'.repeat(32), offset: 0, data: '', final: true,
    })
    return JSON.parse(emptyFile.body).ok === true && files.get(`${dir}/empty.bin`)?.length === 0
  })() === true)
  check('a chunk whose staging file is gone is refused, not written mid-file', await (async () => {
    const missing = await postChunk(route, {
      alias: 'a', path: dir, name: 'orphan.bin', uploadId: 'c'.repeat(32), offset: 0, data: '', final: false,
    })
    const second = await postChunk(route, {
      alias: 'a', path: dir, name: 'orphan.bin', uploadId: 'd'.repeat(32), offset: 3, data: 'AAAA', final: false,
    })
    return JSON.parse(missing.body).ok === true && JSON.parse(second.body).ok !== true
  })() === true)
  check('an abort removes the staged part and publishes nothing', await (async () => {
    const before = chunkEngine.state.unlinked.length
    const abort = await postChunk(route, {
      alias: 'a', path: dir, name: 'aborted.bin', uploadId: 'e'.repeat(32), offset: 0, data: '', final: false, abort: true,
    })
    return JSON.parse(abort.body).aborted === true && chunkEngine.state.unlinked.length >= before + 1 &&
      !files.has(`${dir}/aborted.bin`)
  })() === true)
  for (const [label, body] of [
    ['a name with a separator', { name: '../escape.txt' }],
    ['a non-hex upload id', { uploadId: '../../etc' }],
    ['an offset past the size limit', { offset: 2 * 1024 * 1024 * 1024 }],
    ['a non-integer offset', { offset: 1.5 }],
    ['data that is not base64', { data: 'not base64 !!!' }],
  ]) {
    const state = await postChunk(route, {
      alias: 'a', path: dir, name: 'x.bin', uploadId: 'f'.repeat(32), offset: 0, data: '', final: false, ...body,
    })
    check(`the chunked route refuses ${label}`, state.status === 400, `status=${state.status} ${state.body}`)
  }
}

// --- upload: the host's whole-request deadline ----------------------------
// The web server's requestTimeout (300 s) bounds receiving the ENTIRE request, not
// idleness; the route raises it while a body arrives and restores it afterwards.
// These assert the window: raised on arrival, restored after, never left raised.
{
  const server = { requestTimeout: 300_000, setTimeout () {} }
  const gated = makeRoutes({
    engine: mountedEngine(new Map()),
    router: mountedRouter(),
    forwards,
    shells,
    ctx: createHost({ services: { webServer: { server } } }).ctx,
  })
  const gatedUpload = gated.find(route => route.path === ROUTES.upload)
  const ask = (name) => `${ROUTES.upload}?alias=a&path=${encodeURIComponent('/srv/app')}&name=${encodeURIComponent(name)}`

  {
    const { res, state } = fakeRes()
    // The window opens synchronously at the handler's top, before the body is awaited.
    const running = gatedUpload.handler(fakeUploadReq({ url: ask('big.bin'), chunks: [Buffer.from('x')] }), res)
    check('an upload raises the host request deadline while its body is arriving',
      server.requestTimeout === 7_200_000, String(server.requestTimeout))
    await running
    check('the raised deadline is restored when that upload ends',
      server.requestTimeout === 300_000, String(server.requestTimeout))
    check('raising the deadline does not disturb the upload itself',
      JSON.parse(state.body).ok === true, state.body)
  }

  {
    // Two overlapping uploads: the deadline stays raised until BOTH finish, or the
    // second hits a five-minute limit mid-body. Gated bodies force real interleaving.
    let openFirst
    let openSecond
    const firstGate = new Promise((resolve) => { openFirst = resolve })
    const secondGate = new Promise((resolve) => { openSecond = resolve })
    const gatedReq = (url, gate) => {
      let sent = false
      return {
        method: 'POST',
        url,
        headers: { host: 'localhost:4074', 'content-type': 'application/octet-stream' },
        socket: { remoteAddress: '127.0.0.1', localPort: 4074 },
        on () {},
        [Symbol.asyncIterator] () {
          return {
            async next () {
              if (sent) return { done: true, value: undefined }
              sent = true
              await gate
              return { done: false, value: Buffer.from('x') }
            },
          }
        },
      }
    }
    const first = gatedUpload.handler(gatedReq(ask('one.bin'), firstGate), fakeRes().res)
    const second = gatedUpload.handler(gatedReq(ask('two.bin'), secondGate), fakeRes().res)
    openFirst()
    await first
    check('the deadline stays raised while a second upload is still open',
      server.requestTimeout === 7_200_000, String(server.requestTimeout))
    openSecond()
    await second
    check('the deadline is restored once the last upload ends',
      server.requestTimeout === 300_000, String(server.requestTimeout))
  }

  {
    // Read the primary source: Node puts the http.Server on every accepted socket,
    // so the route raises the deadline from the response alone instead of guessing
    // at a host service field.
    const socketServer = { requestTimeout: 300_000, setTimeout () {} }
    const { res, state } = fakeRes()
    res.socket = { server: socketServer }
    const viaSocket = makeRoutes({
      engine: mountedEngine(new Map()),
      router: mountedRouter(),
      forwards,
      shells,
      ctx: { get: () => undefined },
    }).find(route => route.path === ROUTES.upload)
    const running = viaSocket.handler(fakeUploadReq({ url: ask('sock.bin'), chunks: [Buffer.from('s')] }), res)
    check('the deadline is raised from the response socket alone',
      socketServer.requestTimeout === 7_200_000, String(socketServer.requestTimeout))
    await running
    check('...and restored on that same server',
      socketServer.requestTimeout === 300_000, String(socketServer.requestTimeout))
    check('...while the upload still succeeds',
      JSON.parse(state.body).ok === true, state.body)
  }

  {
    // Never write a number over a disabled deadline (0): that would impose a limit
    // that was deliberately absent, turning a working deployment into a failing one.
    const disabled = { requestTimeout: 0, setTimeout () {} }
    const routesFor = makeRoutes({
      engine: mountedEngine(new Map()),
      router: mountedRouter(),
      forwards,
      shells,
      ctx: createHost({ services: { webServer: { server: disabled } } }).ctx,
    }).find(route => route.path === ROUTES.upload)
    await routesFor.handler(fakeUploadReq({ url: ask('x.bin'), chunks: [Buffer.from('x')] }), fakeRes().res)
    check('a host with the deadline disabled keeps it disabled',
      disabled.requestTimeout === 0, String(disabled.requestTimeout))
  }

  {
    // No web server service (route mounted elsewhere) must still serve the upload.
    const headless = makeRoutes({
      engine: mountedEngine(new Map()),
      router: mountedRouter(),
      forwards,
      shells,
      ctx: { get: () => undefined },
    }).find(route => route.path === ROUTES.upload)
    const { res, state } = fakeRes()
    await headless.handler(fakeUploadReq({ url: ask('y.bin'), chunks: [Buffer.from('y')] }), res)
    check('an upload still succeeds when the web server service is unavailable',
      JSON.parse(state.body).ok === true, state.body)
  }

  check('the deadline is restored to the host value at the end of the block',
    server.requestTimeout === 300_000, String(server.requestTimeout))
}

{
  // A MULTI-CHUNK upload must land its bytes end to end.
  //
  // sftpWriteHandle defaults its offset to 0, and the upload loop used to omit it,
  // so every chunk overwrote the previous one while answering {ok: true}. Tiny
  // equal-length chunks hid this; the payload uses distinct chunks of unequal length.
  const files = new Map()
  const localEngine = mountedEngine(files)
  const localRoutes = makeRoutes({
    engine: localEngine, router: mountedRouter(), forwards, shells, ctx: { get: () => undefined },
  })
  const localUpload = localRoutes.find(route => route.path === ROUTES.upload)
  const { res, state } = fakeRes()
  const chunks = [Buffer.from('AAAA'), Buffer.from('BBBBBBBBB'), Buffer.from('CC')]
  const expected = Buffer.concat(chunks).toString()
  await localUpload.handler(fakeUploadReq({
    url: `${ROUTES.upload}?alias=a&path=${encodeURIComponent('/srv/app')}&name=multi.bin`,
    chunks,
  }), res)
  const body = JSON.parse(state.body)
  check('a multi-chunk upload reports the full byte count', body.bytes === expected.length, String(body.bytes))
  check('a multi-chunk upload keeps EVERY chunk, not just the last',
    files.get('/srv/app/multi.bin')?.toString() === expected,
    JSON.stringify(String(files.get('/srv/app/multi.bin'))))
  // Each chunk must be written at its own offset; asserting positions names the
  // defect even if a future implementation appends instead of seeking.
  const positions = (localEngine.state.writes ?? []).map(entry => entry.position)
  check('each chunk is written at its own offset, starting at 0',
    positions.length === 3 && positions[0] === 0 && positions[1] === 4 && positions[2] === 13,
    JSON.stringify(positions))
}

{
  // A root-level destination must not produce a doubled slash.
  const files = new Map()
  const localEngine = mountedEngine(files)
  const localRoutes = makeRoutes({
    engine: localEngine, router: mountedRouter(), forwards, shells, ctx: { get: () => undefined },
  })
  const localUpload = localRoutes.find(route => route.path === ROUTES.upload)
  const { res, state } = fakeRes()
  await localUpload.handler(fakeUploadReq({
    url: `${ROUTES.upload}?alias=a&path=${encodeURIComponent('/')}&name=top.txt`,
    chunks: [Buffer.from('x')],
  }), res)
  // /top.txt is outside /srv; the refusal quoting ssh://a/top.txt proves the join
  // produced one slash rather than a doubled one.
  const rootBody = JSON.parse(state.body)
  check('an upload into the remote root is refused as outside the mount',
    state.status === 403, `${state.status} ${state.body}`)
  check('...and the refusal quotes the joined path, not a doubled slash',
    String(rootBody.error).includes('ssh://a/top.txt') && !String(rootBody.error).includes('ssh://a//top.txt'),
    state.body)
}

// --- the browser's upload answers to the mounted-root fence ----------------
// The panel posts directly to /upload, outside ctx.fs, so without this fence it
// could write where the model's write is refused. It checks mounted roots then the
// server realpath before staging a byte; session mode policy is absent because
// this is a user action.
{
  const servedDirs = new Set(['/srv', '/srv/app', '/etc', '/tmp', '/tmp/build'])
  const inRoots = new Map()
  const inRootsEngine = mountedEngine(inRoots, servedDirs)
  const fencedRoutes = makeRoutes({
    engine: inRootsEngine,
    router: { assertEnabled () {}, roots: new Set(['ssh://a/srv/app']) },
    forwards, shells, ctx: { get: () => undefined },
  })
  const upload = fencedRoutes.find(route => route.path === ROUTES.upload)
  {
    const { res, state } = fakeRes()
    await upload.handler(fakeUploadReq({
      url: `${ROUTES.upload}?alias=a&path=${encodeURIComponent('/etc/cron.d')}&name=dsh-probe`,
      chunks: [Buffer.from('escape')],
    }), res)
    const body = JSON.parse(state.body)
    check('the browser cannot upload to a directory outside every mounted root',
      body.ok === false && /outside every mounted remote workspace/u.test(body.error ?? ''), state.body)
    check('the refused browser upload staged nothing',
      inRootsEngine.state.opened === 0 && inRootsEngine.state.renamed.length === 0,
      JSON.stringify(inRootsEngine.state))
    check('the refused browser upload created no directory',
      inRootsEngine.state.mkdirs.length === 0, JSON.stringify(inRootsEngine.state.mkdirs))
  }
  {
    // The host temp area stays reachable, matching write, so staging a build
    // artifact outside the workspace succeeds as it does locally.
    const { res, state } = fakeRes()
    await upload.handler(fakeUploadReq({
      url: `${ROUTES.upload}?alias=a&path=${encodeURIComponent('/tmp/build')}&name=artifact.o`,
      chunks: [Buffer.from('staged')],
    }), res)
    check('the browser can upload into the host temp area',
      JSON.parse(state.body).ok === true && inRoots.get('/tmp/build/artifact.o')?.toString() === 'staged',
      state.body)
  }
  {
    // And the ordinary in-workspace upload still works with the fence in place.
    const { res, state } = fakeRes()
    await upload.handler(fakeUploadReq({
      url: `${ROUTES.upload}?alias=a&path=${encodeURIComponent('/srv/app')}&name=ok.txt`,
      chunks: [Buffer.from('y')],
    }), res)
    check('an in-workspace browser upload succeeds with the fence in place',
      JSON.parse(state.body).ok === true, state.body)
  }
  {
    // Staging names once used pid-Date.now() with 'w', so same-millisecond uploads
    // shared a staging path and cleanup deleted the winner's file. Both halves are
    // asserted: randomness alone still collides without O_EXCL, and O_EXCL without
    // randomness turns a common case into a failure.
    const { res, state } = fakeRes()
    await upload.handler(fakeUploadReq({
      url: `${ROUTES.upload}?alias=a&path=${encodeURIComponent('/srv/app')}&name=staged.txt`,
      chunks: [Buffer.from('z')],
    }), res)
    const opened = inRootsEngine.state.openFlags ?? []
    const stagingOpen = opened.find(entry => entry.target.startsWith('/srv/app/staged.txt.'))
    check('the upload opens a sibling staging name, never the destination',
      stagingOpen !== undefined && stagingOpen.target.startsWith('/srv/app/staged.txt.dsh-up-'),
      JSON.stringify(opened))
    check('the upload opens its staging file with wx (O_EXCL)',
      stagingOpen?.flags === 'wx', JSON.stringify(stagingOpen))
    check('the staging name carries a random suffix, not just a timestamp',
      // The token is pid-<base36 time>-<16 hex>; the spelling fails if the timestamp-only form returns.
      /\.dsh-up-\d+-[0-9a-z]+-[0-9a-f]{16}$/u.test(stagingOpen?.target ?? ''),
      String(stagingOpen?.target))
  }
}

// --- the reverse-forward TOOL is registered and wired ---------------------
// Without this, a manager reachable from the browser but not the agent is half a
// feature; unregistering the tool would otherwise leave every route assertion green.
{
  const { workspaceTools } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'surface', 'tools.js')).href)
  const reverseStub = { list: () => [], open: async () => ({ id: 'rfwd-9' }), close: () => true }
  const withReverse = workspaceTools({ get: () => undefined }, engine, {}, forwards, undefined, reverseStub)
  const names = withReverse.map(tool => tool.name)
  check('the agent is offered ssh_workspace_reverse_forward',
    names.includes('ssh_workspace_reverse_forward'), JSON.stringify(names))

  // Without the manager the tool is ABSENT, not present-and-broken.
  const withoutReverse = workspaceTools({ get: () => undefined }, engine, {}, forwards, undefined, undefined)
  check('no reverse tool is offered when the manager is absent',
    !withoutReverse.map(tool => tool.name).includes('ssh_workspace_reverse_forward'),
    JSON.stringify(withoutReverse.map(tool => tool.name)))

  // unforward has to accept a reverse id: the local manager declines it.
  const unforward = withReverse.find(tool => tool.name === 'ssh_workspace_unforward')
  const closed = await unforward.execute({ id: 'rfwd-9' }, {})
  check('ssh_workspace_unforward falls through to the reverse manager',
    closed.ok === true && closed.closed === true, JSON.stringify(closed))
}

// --- reverse forwards through the SAME two routes -------------------------
// ssh -R reuses /forward and /unforward with direction: 'reverse'. These prove the
// route maps the request, reports what it cannot honour, and closes a remote
// listener by its rfwd- id.
{
  const calls = []
  const reverseForwards = {
    list: () => [{ id: 'rfwd-1', alias: 'a', localHost: '127.0.0.1', localPort: 9000, remoteHost: '127.0.0.1', remotePort: 9100, requestedRemotePort: 0, exposed: false, connections: 0 }],
    open: async (alias, options) => {
      calls.push({ alias, options })
      return { id: 'rfwd-1', alias, localHost: options.localHost ?? '127.0.0.1', localPort: options.localPort, remoteHost: options.remoteHost ?? '127.0.0.1', remotePort: 9100, requestedRemotePort: options.remotePort, exposed: (options.remoteHost ?? '127.0.0.1') !== '127.0.0.1', connections: 0 }
    },
    close: (id) => id === 'rfwd-1',
  }
  const reverseRoutes = makeRoutes({
    engine, router: mountedRouter(), forwards: { list: () => [], open: async () => ({}), close: () => false }, reverseForwards, shells, ctx: { get: () => undefined },
  })
  const find = (routePath) => reverseRoutes.find(route => route.path === routePath)
  const postTo = async (routePath, body) => {
    const route = find(routePath)
    const { res, state } = fakeRes()
    await route.handler(fakeReq({ method: 'POST', url: routePath, headers: { host: 'localhost:4074', 'content-type': 'application/json' }, body }), res)
    return { status: state.status, body: state.body === '' ? undefined : JSON.parse(state.body) }
  }

  {
    const state = await postTo(ROUTES.forward, { alias: 'a', direction: 'reverse', localPort: 9000, remotePort: 0 })
    check('POST /forward with direction=reverse reaches the reverse manager',
      calls.length === 1 && calls[0].alias === 'a' && calls[0].options.localPort === 9000 && calls[0].options.remotePort === 0,
      JSON.stringify(calls))
    check('and the reply carries the forward it opened',
      state.status === 200 && state.body?.ok === true && state.body?.forward?.id === 'rfwd-1',
      JSON.stringify(state))
  }

  {
    // remotePort 0 lets the HOST pick; localPort 0 has nothing to dial. Naming the
    // missing one is the difference between an actionable message and "invalid request".
    const state = await postTo(ROUTES.forward, { alias: 'a', direction: 'reverse', remotePort: 0 })
    check('a reverse request without localPort is refused',
      state.body?.ok === false && /localPort/iu.test(String(state.body?.error ?? '')),
      JSON.stringify(state))
  }

  {
    const state = await postTo(ROUTES.forward, { alias: 'a', direction: 'reverse', localPort: 9000, remotePort: 70000 })
    check('a reverse request with an impossible port is refused',
      state.body?.ok === false && /65535/u.test(String(state.body?.error ?? '')),
      JSON.stringify(state))
  }

  {
    const state = await postTo(ROUTES.unforward, { id: 'rfwd-1' })
    check('POST /unforward closes a remote listener by its rfwd- id',
      state.status === 200 && state.body?.ok === true && state.body?.closed === true,
      JSON.stringify(state))
  }

  {
    // Without the manager the route must say so, not silently report success.
    const noReverse = makeRoutes({ engine, router: mountedRouter(), forwards: { list: () => [], open: async () => ({}), close: () => false }, shells, ctx: { get: () => undefined } })
    const route = noReverse.find(candidate => candidate.path === ROUTES.forward)
    const { res, state } = fakeRes()
    await route.handler(fakeReq({ method: 'POST', url: ROUTES.forward, headers: { host: 'localhost:4074', 'content-type': 'application/json' }, body: { alias: 'a', direction: 'reverse', localPort: 9000, remotePort: 0 } }), res)
    state.body = state.body === '' ? undefined : JSON.parse(state.body)
    check('a build without the reverse manager refuses instead of pretending',
      state.body?.ok === false && /unavailable/u.test(String(state.body?.error ?? '')),
      JSON.stringify(state))
  }
}

// --- saved forwards -------------------------------------------------------
// These are the browser's control surface for stored mappings: a mapping with no
// fixed local port, or a page toggling a tunnel, would be a real hole.
{
  const { SavedForwardManager } = await import(pathToFileURL(path.join(pluginRoot, 'src/forward/forward.js')).href)
  const { ForwardManager } = await import(pathToFileURL(path.join(pluginRoot, 'src/forward/forward.js')).href)
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { HostConfigStore } = await import(pathToFileURL(path.join(pluginRoot, 'src/hosts/store.js')).href)

  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-routes-forwards-'))
  try {
    const store = new HostConfigStore(path.join(dir, 'dsh-ssh.json'))
    /** A live manager whose engine double never accepts anything. */
    const forwards = new ForwardManager({ engine: { async acquire () { throw new Error('no connection in this test') } } })
    const saved = new SavedForwardManager({ forwards, store })
    const savedRoutes = makeRoutes({
      engine, router: mountedRouter(), forwards, savedForwards: saved, shells, ctx: { get: () => undefined },
    })
    const find = (routePath) => savedRoutes.find(route => route.path === routePath)

    check('the saved-forward routes are registered',
      [ROUTES.forwardSave, ROUTES.forwardToggle, ROUTES.forwardDelete, ROUTES.forwardRemember, ROUTES.forwardProbe, ROUTES.forwardSettings]
        .every(routePath => find(routePath) !== undefined),
      JSON.stringify(savedRoutes.map(route => route.path)))

    // Status needs a root list from the router; this suite has no real one.
    const statusRoute = find(ROUTES.status)
    {
      const { res, state } = fakeRes()
      const statusRoutes = makeRoutes({
        engine: { ...engine, pool: new Map() },
        router: { roots: new Set(['ssh://a/srv']), listRoots: () => [], listDisabled: () => [], assertEnabled () {} },
        forwards,
        savedForwards: saved,
        shells,
        ctx: { get: () => undefined },
      })
      await statusRoutes.find(route => route.path === ROUTES.status).handler(
        fakeReq({ url: ROUTES.status, headers: { host: 'localhost:4074' } }), res)
      const body = JSON.parse(state.body)
      check('status reports the saved forward rows', Array.isArray(body.forwardRows), JSON.stringify(Object.keys(body)))
      check('status reports the auto-start preference', body.forwardSettings?.autoStart === false, JSON.stringify(body.forwardSettings))
    }
    {
      const { res, state } = fakeRes()
      const statusRoutes = makeRoutes({
        engine: {
          ...engine,
          pool: new Map(),
          unpinnedHostKeyRows: () => [{ alias: 'alpha', keyType: 'ssh-ed25519', fingerprint: 'SHA256:abc' }],
          store: { entryStore: { path: fileURLToPath(import.meta.url) } },
          commandLog: { file: fileURLToPath(import.meta.url) },
        },
        router: { roots: new Set(['ssh://a/srv']), listRoots: () => [], listDisabled: () => [], assertEnabled () {} },
        forwards,
        savedForwards: saved,
        shells,
        ctx: { get: () => undefined },
      })
      await statusRoutes.find(route => route.path === ROUTES.status).handler(
        fakeReq({ url: ROUTES.status, headers: { host: 'localhost:4074' } }), res)
      const body = JSON.parse(state.body)
      const row = (body.unpinnedHostKeys ?? [])[0]
      check('status ships hosts whose first-contact key awaits confirmation',
        Array.isArray(body.unpinnedHostKeys) && body.unpinnedHostKeys.length === 1 &&
          row?.alias === 'alpha' && row?.keyType === 'ssh-ed25519' && row?.fingerprint === 'SHA256:abc',
        JSON.stringify(body.unpinnedHostKeys))
      check('status reports the real on-disk paths of the store and the active command log',
        body.storePath === realpathSync(fileURLToPath(import.meta.url)) &&
          body.audit?.file === realpathSync(fileURLToPath(import.meta.url)),
        JSON.stringify({ storePath: body.storePath, file: body.audit?.file }))
    }
    {
      // Hosts without a confirmed key on record (forgotten or only pending)
      // travel to the browser so their workspaces dim until confirmation.
      const { res, state } = fakeRes()
      const statusRoutes = makeRoutes({
        engine: {
          ...engine,
          pool: new Map(),
          store: {
            listing: () => ({ rows: [{ alias: 'confirmed' }, { alias: 'forgotten' }, { alias: 'pending' }] }),
            knownHostKey: alias => alias === 'confirmed'
              ? { alias, keyType: 'ssh-ed25519', fingerprint: 'SHA256:abc' }
              : undefined,
          },
        },
        router: { roots: new Set(), listRoots: () => [], listDisabled: () => [], assertEnabled () {} },
        forwards,
        savedForwards: saved,
        shells,
        ctx: { get: () => undefined },
      })
      await statusRoutes.find(route => route.path === ROUTES.status).handler(
        fakeReq({ url: ROUTES.status, headers: { host: 'localhost:4074' } }), res)
      const body = JSON.parse(state.body)
      check('status names hosts without a confirmed host key so their workspaces can dim',
        JSON.stringify([...(body.unconfirmedHosts ?? [])].sort()) === JSON.stringify(['forgotten', 'pending']),
        JSON.stringify(body.unconfirmedHosts))
    }

    // A session row carries only its id, so /status must ship membership; without it
    // the group header greys while every session under it stays live.
    {
      const { res, state } = fakeRes()
      const statusRoutes = makeRoutes({
        engine: { ...engine, pool: new Map() },
        router: { listRoots: () => [], listDisabled: () => ['ssh://box/srv/off'] },
        forwards,
        savedForwards: saved,
        shells,
        ctx: createHost({
          services: {
            workspaceRegistry: {
              list: () => [
                { id: 'ws-off', path: 'ssh://box/srv/off', title: 'off', sessionIds: ['s1', 's2'] },
                { id: 'ws-on', path: 'ssh://box/srv/on', title: 'on', sessionIds: ['s3'] },
                // A registry entry with no membership array must not crash the route.
                { id: 'ws-bare', path: 'ssh://box/srv/bare', title: 'bare' },
              ],
            },
          },
        }).ctx,
      })
      await statusRoutes.find(route => route.path === ROUTES.status).handler(
        fakeReq({ url: ROUTES.status, headers: { host: 'localhost:4074' } }), res)
      const body = JSON.parse(state.body)
      const byId = new Map((body.workspaces ?? []).map(ws => [ws.id, ws]))
      check('status ships the session membership of every workspace',
        JSON.stringify(byId.get('ws-off')?.sessionIds) === JSON.stringify(['s1', 's2']),
        JSON.stringify(byId.get('ws-off')))
      check('...coerced to strings, because session rows are keyed by text',
        (byId.get('ws-on')?.sessionIds ?? []).every(id => typeof id === 'string'),
        JSON.stringify(byId.get('ws-on')))
      check('...and an absent membership degrades to an empty list, not undefined',
        Array.isArray(byId.get('ws-bare')?.sessionIds), JSON.stringify(byId.get('ws-bare')))
    }

    // Fences on every new POST endpoint.
    for (const routePath of [ROUTES.forwardSave, ROUTES.forwardToggle, ROUTES.forwardDelete, ROUTES.forwardRemember, ROUTES.forwardSettings]) {
      const route = find(routePath)
      const { res, state } = fakeRes()
      await route.handler(fakeReq({ method: 'POST', remoteAddress: '10.0.0.5', headers: { 'content-type': 'application/json' } }), res)
      check(`${routePath} refuses a non-loopback request`, state.status === 403, String(state.status))

      const { res: res2, state: state2 } = fakeRes()
      await route.handler(fakeReq({ method: 'POST', headers: { host: 'evil.example:4074', 'content-type': 'application/json' } }), res2)
      check(`${routePath} refuses a rebinding Host header`, state2.status === 403, String(state2.status))

      const { res: res3, state: state3 } = fakeRes()
      await route.handler(fakeReq({ method: 'POST', headers: { host: 'localhost:4074', 'content-type': 'text/plain' } }), res3)
      check(`${routePath} requires a JSON content type`, state3.status === 415, String(state3.status))
    }

    // A saved mapping must name a fixed local port.
    {
      const { res, state } = fakeRes()
      await find(ROUTES.forwardSave).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { alias: 'a', remotePort: 5173, localPort: 0 },
      }), res)
      const body = JSON.parse(state.body)
      check('a saved mapping with localPort 0 is refused', body.ok === false && typeof body.error === 'string', state.body)
      check('the refusal explains the port range', String(body.error).includes('1 and 65535'), String(body.error))
      check('nothing was stored for the refused mapping', store.forwards().items.length === 0)
    }

    // Deleting an id that is not stored reports false rather than throwing.
    {
      const { res, state } = fakeRes()
      await find(ROUTES.forwardDelete).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { id: 'fwd-missing' },
      }), res)
      const body = JSON.parse(state.body)
      check('deleting an unknown saved id reports false', body.ok === true && body.deleted === false, state.body)
    }

    // The settings route stores the preference and ignores everything else.
    {
      const { res, state } = fakeRes()
      await find(ROUTES.forwardSettings).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { autoStart: true, nonsense: 'ignored' },
      }), res)
      const body = JSON.parse(state.body)
      check('the settings route stores autoStart', body.ok === true && body.settings?.autoStart === true, state.body)
      check('the preference reached the store', store.forwards().settings.autoStart === true)
      check('an unknown setting did not reach the document',
        JSON.parse(readFileSync(path.join(dir, 'dsh-ssh.json'), 'utf8')).forwards.settings.nonsense === undefined)
    }

    // The probe validates its input before binding anything.
    {
      const { res, state } = fakeRes()
      await find(ROUTES.forwardProbe).handler(fakeReq({
        url: `${ROUTES.forwardProbe}?localPort=0`, headers: { host: 'localhost:4074' },
      }), res)
      check('the probe refuses port 0', state.status === 400, String(state.status))
    }
    {
      const { res, state } = fakeRes()
      await find(ROUTES.forwardProbe).handler(fakeReq({
        url: `${ROUTES.forwardProbe}?localHost=127.0.0.1&localPort=1`, headers: { host: 'localhost:4074' },
      }), res)
      const body = JSON.parse(state.body)
      check('the probe answers with a verdict', body.ok === true && typeof body.available === 'boolean', state.body)
      if (body.available === false) {
        check('an unavailable port comes with an explanation', typeof body.error === 'string' && body.error !== '', state.body)
      }
    }

    // A first-connection refusal on save/toggle keeps its structured fields.
    {
      const { createServer } = await import('node:net')
      const localPort = await new Promise((resolve, reject) => {
        const probe = createServer()
        probe.once('error', reject)
        probe.listen(0, '127.0.0.1', () => {
          const port = probe.address().port
          probe.close(() => resolve(port))
        })
      })
      const unpinnedPayload = {
        alias: 'alpha',
        presented: { keyType: 'ssh-ed25519', fingerprint: 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
      }
      const refusal = Object.assign(new Error('first connection — this host key has not been confirmed yet.'), {
        code: 'hostKeyUnpinned',
        unpinned: unpinnedPayload,
      })
      const unpinnedStore = new HostConfigStore(path.join(dir, 'unpinned.json'))
      const unpinnedForwards = new ForwardManager({ engine: { async acquire () { throw refusal } } })
      const unpinnedSaved = new SavedForwardManager({ forwards: unpinnedForwards, store: unpinnedStore })
      const unpinnedRoutes = makeRoutes({
        engine, router: mountedRouter(), forwards: unpinnedForwards, savedForwards: unpinnedSaved, shells, ctx: { get: () => undefined },
      })
      const saveRes = fakeRes()
      await unpinnedRoutes.find(route => route.path === ROUTES.forwardSave).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { alias: 'alpha', remotePort: 22, localPort },
      }), saveRes.res)
      const saveBody = JSON.parse(saveRes.state.body)
      check('a saved forward refused for an unconfirmed key carries code and unpinned',
        saveBody.ok === true && saveBody.code === 'hostKeyUnpinned' &&
          JSON.stringify(saveBody.unpinned) === JSON.stringify(unpinnedPayload) &&
          typeof saveBody.forward?.error === 'string', saveRes.state.body)
      const toggleRes = fakeRes()
      await unpinnedRoutes.find(route => route.path === ROUTES.forwardToggle).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { id: saveBody.forward?.id, enabled: true },
      }), toggleRes.res)
      const toggleBody = JSON.parse(toggleRes.state.body)
      check('toggling it on carries code and unpinned too',
        toggleBody.ok === false && toggleBody.code === 'hostKeyUnpinned' &&
          JSON.stringify(toggleBody.unpinned) === JSON.stringify(unpinnedPayload), toggleRes.state.body)
      unpinnedForwards.dispose()
    }

    forwards.dispose()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// --- detach / enable ------------------------------------------------------
// Detach (the default) must keep the workspace record; a session that could not
// be archived must be reported rather than silently dropped.
{
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { HostConfigStore } = await import(pathToFileURL(path.join(pluginRoot, 'src/hosts/store.js')).href)

  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-routes-detach-'))
  try {
    const store = new HostConfigStore(path.join(dir, 'dsh-ssh.json'))
    const calls = { disabled: [], enabled: [], archived: [], unarchived: [], deleted: [], created: 0 }
    const record = { id: 'ws-1', path: 'ssh://alpha/home/dev/proj', title: 'proj', sessionIds: ['s1', 's2'] }
    // Mutable: the "enable must not create a workspace" case needs a registry missing the path.
    const records = [record]
    const registry = {
      list: () => records.slice(),
      async archiveSession (id) {
        calls.archived.push(id)
        // A busy session is refused by the registry; the route still archives the others.
        if (id === 's2') throw new Error('the session is active (turn)')
      },
      async unarchiveSession (id) { calls.unarchived.push(id) },
      async delete (id) { calls.deleted.push(id) },
      async createCanonical () { calls.created += 1; return record },
    }
    const fakeRouter = {
      listRoots: () => [],
      listDisabled: () => calls.disabled,
      disableRoot (path) { calls.disabled.push(path); return true },
      enableRoot (path) { calls.enabled.push(path); return true },
      addRoot (alias, remotePath) { return `ssh://${alias}${remotePath}` },
      assertEnabled () {},
    }
    // engine.store.entryStore is where the route persists the disabled list.
    const routeEngine = {
      ...engine,
      pool: new Map(),
      store: { entryStore: store },
      assertNotDisabled () {},
      async withSftp (_alias, fn) { return await fn({ stat: (_path, cb) => cb(undefined, { isDirectory: () => true }) }) },
    }
    const detachRoutes = makeRoutes({
      engine: routeEngine, router: fakeRouter, forwards: { list: () => [], open: async () => ({}), close: () => false },
      ctx: createHost({ services: { workspaceRegistry: registry } }).ctx,
    })
    const findDetach = (routePath) => detachRoutes.find(route => route.path === routePath)

    check('the unmount and enable routes are registered',
      findDetach(ROUTES.unmount) !== undefined && findDetach(ROUTES.enable) !== undefined,
      JSON.stringify(detachRoutes.map(route => route.path)))

    // Default mode is detach: the record must survive.
    {
      const { res, state } = fakeRes()
      await findDetach(ROUTES.unmount).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { workspacePath: record.path },
      }), res)
      const body = JSON.parse(state.body)
      check('unmount defaults to the detach mode', body.mode === 'detach', state.body)
      check('detach keeps the workspace record', body.deregistered === false, state.body)
      // Detach keeps the record, so the sidebar group and its sessions stay.
      check('detach archives nothing, so the kept group stays populated',
        body.archived.length === 0, state.body)
      check('detach reports no archive failures either',
        body.archiveFailed === undefined, state.body)
      check('detach persisted the disabled list', store.isWorkspaceDisabled(record.path))
      check('detach removed the workspace from the served roots', calls.disabled.includes(record.path))
    }

    // An explicit deregister removes the record too, but still no session files.
    // Deleting the record clears the sidebar row and the persisted detached mark,
    // otherwise the panel keeps offering Enable for a workspace that no longer exists.
    {
      calls.enabled.length = 0
      // Pre-mark it detached so the assertion can tell "cleared" from "never set".
      store.disableWorkspace(record.path)
      const { res, state } = fakeRes()
      await findDetach(ROUTES.unmount).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { workspacePath: record.path, mode: 'deregister' },
      }), res)
      const body = JSON.parse(state.body)
      check('the deregister mode removes the workspace record', body.deregistered === true, state.body)
      check('deregister reached registry.delete', calls.deleted.includes('ws-1'), JSON.stringify(calls.deleted))
      check('deregister still only archived (never deleted) sessions', body.archived.length === 1, state.body)
      check('deregister clears the persisted mark, so the panel row goes too',
        !store.isWorkspaceDisabled(record.path))
      check('deregister lifts the runtime fence, so nothing refuses a gone workspace',
        calls.enabled.includes(record.path), JSON.stringify(calls.enabled))
    }

    // forget is the legacy spelling of the same mode and must not drift from deregister.
    {
      calls.enabled.length = 0
      store.disableWorkspace(record.path)
      const { res, state } = fakeRes()
      await findDetach(ROUTES.unmount).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { workspacePath: record.path, mode: 'forget' },
      }), res)
      const body = JSON.parse(state.body)
      check('forget is normalized to the deregister mode', body.mode === 'deregister', state.body)
      check('forget removes the workspace record', body.deregistered === true, state.body)
      check('forget clears the persisted disabled mark', !store.isWorkspaceDisabled(record.path))
      check('forget lifts the runtime fence too', calls.enabled.includes(record.path), JSON.stringify(calls.enabled))
    }

    // An explicit archiveSessions overrides the mode default, making the default
    // a policy rather than a hard rule.
    {
      const before = calls.archived.length
      const { res, state } = fakeRes()
      await findDetach(ROUTES.unmount).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { workspacePath: record.path, mode: 'detach', archiveSessions: true },
      }), res)
      const body = JSON.parse(state.body)
      check('an explicit archiveSessions:true archives even on detach',
        calls.archived.length === before + 2 && body.archived.length === 1, state.body)
      check('...and the failure is still reported', body.archiveFailed?.length === 1, state.body)
    }

    // archiveSessions: false on deregister keeps sessions visible even though the row goes.
    {
      const before = calls.archived.length
      const { res } = fakeRes()
      await findDetach(ROUTES.unmount).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { workspacePath: record.path, mode: 'deregister', archiveSessions: false },
      }), res)
      check('archiveSessions:false archives nothing even on deregister',
        calls.archived.length === before, JSON.stringify(calls.archived))
    }

    // The legacy boolean spelling still maps onto the new modes.
    {
      const { res, state } = fakeRes()
      await findDetach(ROUTES.unmount).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { workspacePath: record.path, deregister: true },
      }), res)
      check('deregister:true still means the deregister mode', JSON.parse(state.body).mode === 'deregister', state.body)
    }

    // Enable re-mounts and unarchives.
    {
      const { res, state } = fakeRes()
      await findDetach(ROUTES.enable).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { workspacePath: record.path },
      }), res)
      const body = JSON.parse(state.body)
      check('enable answers ok', body.ok === true, state.body)
      check('enable mounted the workspace again', body.workspacePath === record.path, state.body)
      check('enable cleared the disabled list', !store.isWorkspaceDisabled(record.path))
      check('enable unarchived the workspace sessions', calls.unarchived.length >= 2, JSON.stringify(calls.unarchived))
      check('enable reports the workspace as registered', body.registered === true, state.body)
    }

    // Enable must NOT create a workspace record: only an explicit mount or running
    // work should. Otherwise Enable resurrected a workspace nobody asked for.
    //
    // A doubled spelling (the Host joined an ssh:// path to the Session
    // directory) folds before the mount list, the detached mark and the
    // registry lookup — otherwise the same workspace would be addressed twice.
    {
      calls.disabled.length = 0
      calls.enabled.length = 0
      const doubled = `ssh://alpha/home/dev/proj/ssh://alpha/home/dev/proj`
      const { res: unmountRes, state: unmountState } = fakeRes()
      await findDetach(ROUTES.unmount).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { workspacePath: doubled },
      }), unmountRes)
      check('unmount folds a doubled workspacePath before disabling it',
        JSON.parse(unmountState.body).ok === true && calls.disabled.includes(record.path) &&
          store.isWorkspaceDisabled(record.path), JSON.stringify({ body: unmountState.body, disabled: calls.disabled }))
      const { res: enableRes, state: enableState } = fakeRes()
      await findDetach(ROUTES.enable).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { workspacePath: doubled },
      }), enableRes)
      const enabled = JSON.parse(enableState.body)
      check('enable folds a doubled workspacePath before mounting and matching the record',
        enabled.ok === true && enabled.workspacePath === record.path && enabled.registered === true &&
          !store.isWorkspaceDisabled(record.path),
        JSON.stringify({ body: enableState.body, enabledCalls: calls.enabled }))
    }

    {
      records.length = 0
      const { res, state } = fakeRes()
      await findDetach(ROUTES.enable).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { workspacePath: record.path },
      }), res)
      const body = JSON.parse(state.body)
      check('enable serves a path the registry forgot', body.ok === true, state.body)
      check('enable creates no workspace record', calls.created === 0, String(calls.created))
      check('...and reports the workspace as unregistered', body.registered === false, state.body)
      check('...and unarchives nothing, since there is no record to restore into',
        body.unarchived.length === 0, state.body)
      records.push(record)
    }

    // A non-remote path is refused outright on enable.
    {
      const { res, state } = fakeRes()
      await findDetach(ROUTES.enable).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { workspacePath: 'C:/Users/dev/proj' },
      }), res)
      check('enable refuses a local path', state.status === 400, String(state.status))
    }

    // Fences on both new routes.
    for (const routePath of [ROUTES.unmount, ROUTES.enable]) {
      const { res, state } = fakeRes()
      await findDetach(routePath).handler(fakeReq({ method: 'POST', remoteAddress: '10.0.0.5', headers: { 'content-type': 'application/json' } }), res)
      check(`${routePath} refuses a non-loopback request`, state.status === 403, String(state.status))
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// --- test connection / disconnect ------------------------------------------
// Two guarantees: dropping the connection takes its port forwards with it, and a
// successful "test" proves the host answers then releases it — never doubles as
// "connect". The second is checked by the alias being ABSENT from the pool.
{
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { HostConfigStore } = await import(pathToFileURL(path.join(pluginRoot, 'src/hosts/store.js')).href)
  const { ForwardManager } = await import(pathToFileURL(path.join(pluginRoot, 'src/forward/forward.js')).href)

  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-routes-probe-'))
  try {
    const store = new HostConfigStore(path.join(dir, 'dsh-ssh.json'))

    // A pool double: acquire inserts and forget removes, as the routes do.
    const pool = new Map()
    let acquireCalls = 0
    let probeCalls = 0
    const makeRecord = (holds = 0) => ({ alias: 'alpha', client: { end () {}, once () {}, off () {} }, holds, inFlight: 0, idleAt: Date.now(), broken: false })
    const forgets = []
    const probeEngine = {
      pool,
      store: {
        entryStore: store,
        resolve: (alias) => ({ alias, host: '127.0.0.1', port: 22, user: 'dev', auth: { kind: 'agent' } }),
      },
      capabilities: new Map(),
      async acquire (alias) {
        acquireCalls += 1
        const existing = pool.get(alias)
        if (existing !== undefined) return existing
        const record = makeRecord()
        pool.set(alias, record)
        return record
      },
      async probeDescriptor () { probeCalls += 1; return { durationMs: 5 } },
      forget (alias) { forgets.push(alias); pool.delete(alias) },
      assertNotDisabled () {},
      async withSftp (_alias, fn) { return await fn({ stat: (_p, cb) => cb(undefined, { isDirectory: () => true }) }) },
    }

    // A forward manager tied to the pool record so hold bookkeeping runs for real.
    const forwardsReal = new ForwardManager({ engine: probeEngine })
    const probeRoutes = makeRoutes({
      engine: probeEngine,
      router: { assertEnabled () {} },
      forwards: forwardsReal,
      ctx: { get: () => undefined },
    })
    const findProbe = (routePath) => probeRoutes.find(route => route.path === routePath)
    check('the test and disconnect routes are registered',
      findProbe(ROUTES.test) !== undefined && findProbe(ROUTES.hostDisconnect) !== undefined)

    // --- test is only a probe: nothing pooled, nothing pinned, no replay ---
    {
      pool.clear()
      forgets.length = 0
      acquireCalls = 0
      probeCalls = 0
      const { res, state } = fakeRes()
      await findProbe(ROUTES.test).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { alias: 'alpha' },
      }), res)
      const body = JSON.parse(state.body)
      check('a successful test answers ok', body.ok === true, state.body)
      check('a successful test reports the handshake time', Number.isInteger(body.durationMs), state.body)
      check('a successful test reports that the probe kept nothing', body.released === true, state.body)
      check('a successful test leaves the pool empty', pool.size === 0, String(pool.size))
      check('a successful test probes without acquiring or forgetting a pooled connection',
        probeCalls === 1 && acquireCalls === 0 && forgets.length === 0,
        `probes=${probeCalls} acquires=${acquireCalls} forgets=${JSON.stringify(forgets)}`)
    }

    // A test must not touch a connection an open forward holds.
    {
      pool.clear()
      forgets.length = 0
      acquireCalls = 0
      const record = makeRecord()
      pool.set('alpha', record)
      // Pin it the way a real forward does.
      record.holds = 1
      const { res, state } = fakeRes()
      await findProbe(ROUTES.test).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { alias: 'alpha' },
      }), res)
      const body = JSON.parse(state.body)
      check('a test still answers ok while a forward holds the connection', body.ok === true, state.body)
      check('a held connection survives the probe', pool.has('alpha') === true && record.holds === 1)
      check('...and a probe never acquires or forgets it',
        acquireCalls === 0 && forgets.length === 0, `acquires=${acquireCalls} forgets=${JSON.stringify(forgets)}`)
    }

    // A connection the user already had open is left alone as well.
    {
      pool.clear()
      forgets.length = 0
      acquireCalls = 0
      pool.set('alpha', makeRecord())
      const { res, state } = fakeRes()
      await findProbe(ROUTES.test).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { alias: 'alpha' },
      }), res)
      const body = JSON.parse(state.body)
      check('a pre-existing connection survives the probe', body.ok === true && pool.has('alpha') === true, state.body)
      check('a pre-existing connection is neither acquired nor forgotten',
        acquireCalls === 0 && forgets.length === 0, `acquires=${acquireCalls} forgets=${JSON.stringify(forgets)}`)
    }

    // --- disconnect takes the forwards with it ----------------------------
    {
      pool.clear()
      // A saved row is not needed: a live tunnel is what matters here.
      const record = makeRecord()
      pool.set('alpha', record)
      const opened = await forwardsReal.open('alpha', { remotePort: 8080, localPort: 0 })
      check('a forward is live before the disconnect', forwardsReal.list().length === 1, JSON.stringify(forwardsReal.list()))
      check('the forward pinned the connection', record.holds === 1, String(record.holds))

      const { res, state } = fakeRes()
      await findProbe(ROUTES.hostDisconnect).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { alias: 'alpha' },
      }), res)
      const body = JSON.parse(state.body)
      check('disconnect answers ok', body.ok === true, state.body)
      check('disconnect reports the connection gone', body.disconnected === true, state.body)
      check('disconnect reports how many forwards it closed', body.closedForwards === 1, state.body)
      check('disconnect removed the forward', forwardsReal.list().length === 0, JSON.stringify(forwardsReal.list()))
      check('disconnect released the hold', record.holds === 0, String(record.holds))
      check('disconnect dropped the pooled connection', pool.size === 0, String(pool.size))
      check('the local port is free again', await new Promise((resolve) => {
        const probe = createServer(() => {})
        probe.once('error', () => resolve(false))
        probe.listen(opened.localPort, '127.0.0.1', () => { probe.close(() => resolve(true)) })
      }) === true, String(opened.localPort))
    }

    // --- a deliberate disconnect leaves saved tunnels like a manual close --
    // With saved mappings present the route must not take the unplanned-drop path,
    // which would leave the row enabled and a red "connection lost" line.
    {
      const { SavedForwardManager } = await import(pathToFileURL(path.join(pluginRoot, 'src/forward/forward.js')).href)
      pool.clear()
      const record = makeRecord()
      pool.set('alpha', record)
      const savedForwards = new SavedForwardManager({ forwards: forwardsReal, store })
      forwardsReal.onClosed = (entry, reason) => { savedForwards.noteClosed(entry, reason) }

      const port = await new Promise((resolve) => {
        const server = createServer(() => {})
        server.listen(0, '127.0.0.1', () => {
          const bound = server.address().port
          server.close(() => resolve(bound))
        })
      })
      store.putForward({ id: 'fwd-route', alias: 'alpha', remotePort: 8080, localPort: port, enabled: true })
      await savedForwards.openById('fwd-route')
      check('a saved tunnel is live before the route disconnect',
        savedForwards.list().find(row => row.id === 'fwd-route')?.live === true,
        JSON.stringify(savedForwards.list()))

      const routesWithSaved = makeRoutes({
        engine: probeEngine,
        router: { assertEnabled () {} },
        forwards: forwardsReal,
        savedForwards,
        ctx: { get: () => undefined },
      })
      const { res, state } = fakeRes()
      await routesWithSaved.find(route => route.path === ROUTES.hostDisconnect).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { alias: 'alpha' },
      }), res)
      const body = JSON.parse(state.body)
      const row = savedForwards.list().find(entry => entry.id === 'fwd-route')
      check('the route reports the tunnel it closed', body.closedForwards === 1, state.body)
      check('a deliberate route disconnect stops the listener', row?.live === false, JSON.stringify(row))
      check('a deliberate route disconnect turns the intent off', row?.enabled === false, JSON.stringify(row))
      check('a deliberate route disconnect records no failure', row?.error === undefined, JSON.stringify(row?.error))
      savedForwards.closeAlias('alpha')
      store.deleteForward('fwd-route')
      // Intentionally not disposed: the block below keeps using it.
      forwardsReal.onClosed = undefined
    }

    // --- closing a forward must NOT disconnect the host -------------------
    // A tunnel going away is not a reason to drop the connection; both actions
    // touch the same record, so a refactor must not route one through the other.
    {
      pool.clear()
      const record = makeRecord()
      pool.set('alpha', record)
      const opened = await forwardsReal.open('alpha', { remotePort: 8081, localPort: 0 })
      forwardsReal.close(opened.id)
      check('closing a forward releases its hold', record.holds === 0, String(record.holds))
      check('closing a forward keeps the host connected', pool.has('alpha') === true)
      forwardsReal.dispose()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// --- allowLan default: derived from the webserver bind address --------------
// The plugin used to pass `config.allowLan === true`, so a deployment already
// bound to a LAN interface answered 403 to every panel request unless the
// operator remembered the switch. `resolveAllowLan` is the pure decision:
// explicit true/false wins; otherwise the bind address decides. The plugin
// must actually consult it (a source check: the wiring lives in an inject
// callback this suite never runs).
{
  const cases = [
    ['explicit true wins over a loopback bind', { configAllowLan: true, bindHost: '127.0.0.1' }, true],
    ['explicit true wins over an unreadable bind', { configAllowLan: true }, true],
    ['explicit false wins over a wildcard bind', { configAllowLan: false, bindHost: '0.0.0.0' }, false],
    ['explicit false wins over an interface bind', { configAllowLan: false, bindHost: '192.168.1.5' }, false],
    ['a non-boolean config value is unset', { configAllowLan: 'true', bindHost: '0.0.0.0' }, true],
    ['a non-boolean config value does not enable a loopback bind', { configAllowLan: 1, bindHost: '127.0.0.1' }, false],
    ['unset follows 0.0.0.0', { bindHost: '0.0.0.0' }, true],
    ['unset follows ::', { bindHost: '::' }, true],
    ['whitespace and IPv6 brackets are normalized', { bindHost: '  [::]  ' }, true],
    ['unset follows a concrete IPv4 interface', { bindHost: '192.168.1.5' }, true],
    ['unset follows a private IPv4 interface', { bindHost: '10.0.0.3' }, true],
    ['unset follows a bracketed IPv6 interface with a zone', { bindHost: '[fe80::1%eth0]' }, true],
    ['unset follows a bare IPv6 interface with a zone', { bindHost: 'fe80::1%eth0' }, true],
    ['127.0.0.1 is loopback', { bindHost: '127.0.0.1' }, false],
    ['127.1.2.3 is loopback (127/8)', { bindHost: '127.1.2.3' }, false],
    ['::1 is loopback', { bindHost: '::1' }, false],
    ['::ffff:127.0.0.1 is loopback', { bindHost: '::ffff:127.0.0.1' }, false],
    ['::ffff:127.4.5.6 is loopback', { bindHost: '::ffff:127.4.5.6' }, false],
    ['localhost is loopback', { bindHost: 'localhost' }, false],
    ['localhost normalization is case-insensitive', { bindHost: '  LOCALHOST  ' }, false],
    ['an empty bind host stays loopback', { bindHost: '' }, false],
    ['a missing bind host stays loopback', {}, false],
    ['a non-string bind host stays loopback', { bindHost: 4074 }, false],
    ['a hostname is not an interface literal', { bindHost: 'panel.lan' }, false],
    ['an invalid bind host stays loopback', { bindHost: '999.1.1.1' }, false],
  ]
  for (const [label, input, expected] of cases) {
    check(`resolveAllowLan: ${label}`, resolveAllowLan(input) === expected, String(resolveAllowLan(input)))
  }
  const indexSource = readFileSync(path.join(pluginRoot, 'src', 'index.js'), 'utf8')
  check('src/index.js derives allowLan through resolveAllowLan',
    /allowLan: resolveAllowLan\(\{ configAllowLan: config\.allowLan, bindHost: readWebServerBindHost\(webServer\) \}\)/u.test(indexSource),
    'the route deps no longer derive the switch from the bind host')
  check('...and reads webServer.host through the safe helper',
    /const host = webServer\?\.host/u.test(indexSource),
    'the bind host must be read from the public getter, guarded for string values')
  check('...and no longer hard-codes config.allowLan === true',
    !/allowLan: config\.allowLan === true/u.test(indexSource),
    '`allowLan: config.allowLan === true` is the line that forced LAN deployments off')
}

// --- allowLan: the LAN-deployment fence ------------------------------------
// allowLan admits this machine's own LAN addresses besides loopback, but the remote
// address must still be loopback or private (public is refused) and the Host header
// must name this server to keep anti-rebinding. The default wording stays historical.
{
  const doubles = () => ({
    engine: { pool: new Map(), store: { rows: () => [] } },
    router: { roots: new Set(['ssh://a/srv']), listRoots: () => [], listDisabled: () => [], assertEnabled () {} },
    forwards: { list: () => [] },
    shells: { list: () => [] },
    ctx: { get: () => undefined },
  })

  // The engine can serve a file, so downloads prove the fence PASSES and bytes flow.
  const lanEngine = Object.assign(mountedEngine(new Map([
    ['/srv/report.txt', Buffer.from('hello from the remote host')],
  ])), { pool: new Map() })
  const lanRoutes = makeRoutes({
    ...doubles(),
    engine: lanEngine,
    allowLan: true,
    allowedHosts: ['Panel.LAN', ' panel2.lan '],
  })
  const lanStatus = lanRoutes.find(route => route.path === ROUTES.status)
  const lanDownload = lanRoutes.find(route => route.path === ROUTES.download)
  const lanUpload = lanRoutes.find(route => route.path === ROUTES.upload)

  const realHosts = Object.values(os.networkInterfaces()).flat()
    .filter(entry => entry?.internal === false && typeof entry?.address === 'string' && entry.address !== '')
    .map(entry => (entry.address.includes(':') ? `[${entry.address.toLowerCase()}]:4074` : `${entry.address.toLowerCase()}:4074`))

  // A private origin with a configured extra Host passes; the value is normalized.
  {
    const { res, state } = fakeRes()
    await lanStatus.handler(fakeReq({ remoteAddress: '192.168.1.244', headers: { host: 'panel.lan:4074' } }), res)
    check('allowLan admits a private origin with a configured Host', state.status === 200, `${state.status} ${state.body}`)
  }
  // The machine's own interface address is a valid Host by construction.
  if (realHosts.length > 0) {
    const { res, state } = fakeRes()
    await lanStatus.handler(fakeReq({ remoteAddress: '10.66.0.7', headers: { host: realHosts[0] } }), res)
    check(`allowLan admits the machine's own interface Host (${realHosts[0]})`, state.status === 200, `${state.status} ${state.body}`)
  } else {
    check("allowLan admits the machine's own interface Host", true, 'no non-internal interface on this machine — case not exercisable')
  }
  // All private address classes are admitted: RFC1918, mapped IPv4, IPv6 ULA and link-local.
  for (const [address, label] of [
    ['10.0.0.5', 'RFC1918'],
    ['172.16.5.5', 'RFC1918 172.16/12'],
    ['::ffff:192.168.9.9', 'mapped IPv4'],
    ['fd12:3456:789a::1', 'IPv6 ULA'],
    ['fe80::1%eth0', 'IPv6 link-local'],
  ]) {
    const { res, state } = fakeRes()
    await lanStatus.handler(fakeReq({ remoteAddress: address, headers: { host: 'panel2.lan:4074' } }), res)
    check(`allowLan admits a ${label} origin`, state.status === 200, `${state.status} ${state.body}`)
  }
  // A wrong Host is still refused, distinguishably from the origin refusal.
  {
    const { res, state } = fakeRes()
    await lanStatus.handler(fakeReq({ remoteAddress: '192.168.1.244', headers: { host: 'evil.example:4074' } }), res)
    check('allowLan still refuses a rebinding Host header', state.status === 403, String(state.status))
    check('...naming the Host header as the cause', JSON.parse(state.body).error.includes('unexpected Host header'), state.body)
  }
  // A Host naming a DIFFERENT private address is not this server.
  {
    const { res, state } = fakeRes()
    await lanStatus.handler(fakeReq({ remoteAddress: '192.168.1.244', headers: { host: '192.168.1.1:4074' } }), res)
    check('allowLan refuses a Host that names another machine', state.status === 403, String(state.status))
  }
  // A public origin is refused even with a perfect Host, and the reason says so.
  {
    const { res, state } = fakeRes()
    await lanStatus.handler(fakeReq({ remoteAddress: '8.8.8.8', headers: { host: 'panel.lan:4074' } }), res)
    check('allowLan still refuses a public origin', state.status === 403, String(state.status))
    check('...naming the address class as the cause',
      JSON.parse(state.body).error.includes('neither loopback nor a private network address'), state.body)
  }
  // The byte-streaming routes apply the same verdict with their terse wording.
  {
    const { res, state } = fakeRes()
    await lanDownload.handler(fakeReq({
      url: `${ROUTES.download}?alias=a&path=${encodeURIComponent('/srv/report.txt')}`,
      remoteAddress: '192.168.1.244',
      headers: { host: 'panel.lan:4074' },
    }), res)
    check('allowLan lets a LAN browser download', state.status === 200, `${state.status} ${state.body}`)
    check('...the body is the remote content', state.body === 'hello from the remote host', JSON.stringify(state.body))
  }
  {
    const { res, state } = fakeRes()
    await lanDownload.handler(fakeReq({ remoteAddress: '192.168.1.244', headers: { host: 'evil.example:4074' } }), res)
    check('allowLan download still refuses a rebinding Host', state.status === 403 && state.body === '{"error":"forbidden"}',
      `${state.status} ${state.body}`)
  }
  {
    // fakeReq has no body iterator, so the handler used to fail past the fence with
    // "req is not async iterable" and still answer 200. Real bytes make 200 meaningful.
    const { res, state } = fakeRes()
    await lanUpload.handler(fakeUploadReq({
      url: `${ROUTES.upload}?alias=a&path=${encodeURIComponent('/srv')}&name=x.txt`,
      host: 'panel.lan:4074',
      chunks: [Buffer.from('lan bytes')],
    }), res)
    check('allowLan upload passes the fence (route proceeds)', state.status === 200, `${state.status} ${state.body}`)
    check('...and writes the uploaded bytes', JSON.parse(state.body).ok === true && JSON.parse(state.body).bytes === 9,
      state.body)
  }
  {
    const { res, state } = fakeRes()
    await lanUpload.handler(fakeReq({
      method: 'POST',
      url: `${ROUTES.upload}?alias=a&path=${encodeURIComponent('/srv')}&name=x.txt`,
      remoteAddress: '8.8.8.8',
      headers: { host: 'panel.lan:4074' },
    }), res)
    check('allowLan upload still refuses a public origin', state.status === 403, String(state.status))
  }

  // Default mode: the wording the loopback fence has always answered with.
  const plainRoutes = makeRoutes(doubles())
  const plainStatus = plainRoutes.find(route => route.path === ROUTES.status)
  const plainDownload = plainRoutes.find(route => route.path === ROUTES.download)
  {
    const { res, state } = fakeRes()
    await plainStatus.handler(fakeReq({ remoteAddress: '192.168.1.244', headers: { host: 'panel.lan:4074' } }), res)
    check('default mode refuses a LAN origin with the historical wording',
      state.status === 403 && state.body === '{"error":"forbidden: loopback-only"}', `${state.status} ${state.body}`)
  }
  {
    const { res, state } = fakeRes()
    await plainStatus.handler(fakeReq({ remoteAddress: '127.0.0.1', headers: { host: 'evil.example:4074' } }), res)
    check('default mode refuses a rebinding Host with the historical wording',
      state.status === 403 && state.body === `{"error":"forbidden: unexpected Host header \\"evil.example:4074\\""}`,
      `${state.status} ${state.body}`)
  }
  {
    const { res, state } = fakeRes()
    await plainStatus.handler(fakeReq({ url: ROUTES.status, headers: { host: 'localhost:4074' } }), res)
    check('default mode still serves a loopback request', state.status === 200, `${state.status} ${state.body}`)
  }
  {
    const { res, state } = fakeRes()
    await plainDownload.handler(fakeReq({ remoteAddress: '192.168.1.244', headers: { host: 'panel.lan:4074' } }), res)
    check('default download keeps its terse refusal for a LAN origin',
      state.status === 403 && state.body === '{"error":"forbidden"}', `${state.status} ${state.body}`)
  }
}

// --- allowLan: the interface list is cached for a short TTL ---------------
// `serverHostCandidates` used to call `os.networkInterfaces()` on every LAN
// request. The list changes rarely, so the decision caches it for 30 seconds;
// a stale entry is still the machine's own address, never an attacker's.
{
  const originalNetworkInterfaces = os.networkInterfaces
  const originalDateNow = Date.now
  let now = originalDateNow() + 60_000
  let calls = 0
  try {
    os.networkInterfaces = () => {
      calls += 1
      return { eth0: [{ address: '10.1.2.3', internal: false, family: 'IPv4' }] }
    }
    Date.now = () => now
    const policy = { allowLan: true, allowedHosts: [] }
    const req = {
      socket: { localPort: 4074, remoteAddress: '10.1.2.9' },
      headers: { host: '10.1.2.3:4074' },
    }
    check('allowLan admits the interface Host from a fresh read',
      accessRefusal(req, policy) === undefined, JSON.stringify(accessRefusal(req, policy)))
    check('...which read the interface list once', calls === 1, String(calls))
    check('a request within the TTL reuses the cached list',
      accessRefusal(req, policy) === undefined && calls === 1, String(calls))
    now += 29_999
    check('the last millisecond inside the TTL still reuses it',
      accessRefusal(req, policy) === undefined && calls === 1, String(calls))
    now += 1
    check('a request after the TTL refreshes the list',
      accessRefusal(req, policy) === undefined && calls === 2, String(calls))
  } finally {
    os.networkInterfaces = originalNetworkInterfaces
    Date.now = originalDateNow
  }
}

// --- the error contract: a failure is a status, not a 200 with ok:false ---
// Routes once mixed 200 + { ok: false } with 4xx, forcing callers to inspect the
// response, the JSON and both ok flags. These pin the uniform status contract.
{
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { HostConfigStore } = await import(pathToFileURL(path.join(pluginRoot, 'src/hosts/store.js')).href)

  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-routes-contract-'))
  try {
    const store = new HostConfigStore(path.join(dir, 'dsh-ssh.json'))
    const contractEngine = {
      pool: new Map(),
      store: { entryStore: store, sshConfigAliases: () => [] },
      capabilities: new Map(),
      forget () {},
      assertNotDisabled () {},
      async acquire () { throw Object.assign(new Error('host unreachable'), { code: 'EHOSTUNREACH' }) },
      async withSftp () { throw Object.assign(new Error('no such file'), { code: 'FS_NOT_FOUND' }) },
    }
    // One owned session so the transfer route resolves a path inside its root and
    // only then reaches the remote read that answers 404.
    const session = { id: 's-contract', header: { cwd: dir } }
    const sessions = { get: (id) => (id === session.id ? session : undefined), list: () => [session] }
    const contractRoutes = makeRoutes({
      engine: contractEngine,
      router: { assertEnabled () {}, roots: new Set(['ssh://a/srv']) },
      forwards: { list: () => [], open: async () => { throw new Error('cannot bind') }, close: () => false },
      shells,
      ctx: { get: (name) => (name === 'sessions' ? sessions : undefined) },
    })
    const findRoute = (routePath) => contractRoutes.find(route => route.path === routePath)

    // A duplicate alias is the caller's to fix: 409, not 200.
    {
      const { res, state } = fakeRes()
      await findRoute(ROUTES.hostSave).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { alias: 'alpha', host: '10.0.0.1', user: 'dev', auth: { kind: 'agent' } },
      }), res)
      const body = JSON.parse(state.body)
      check('saving a new host succeeds with 200', state.status === 200 && body.ok === true, `${state.status} ${state.body}`)
      const { res: res2, state: state2 } = fakeRes()
      await findRoute(ROUTES.hostSave).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { alias: 'alpha', host: '10.0.0.2', user: 'dev', auth: { kind: 'agent' } },
      }), res2)
      check('saving a duplicate alias answers 409, not 200',
        state2.status === 409, `${state2.status} ${state2.body}`)
      check('the duplicate is still explained in the body',
        JSON.parse(state2.body).error.includes('already exists'), state2.body)
    }

    // A form the store rejects is the caller's to fix too: 400.
    {
      const { res, state } = fakeRes()
      await findRoute(ROUTES.hostSave).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { alias: 'beta', host: '', user: 'dev', auth: { kind: 'agent' } },
      }), res)
      check('an invalid host form answers 400, not 200', state.status === 400, `${state.status} ${state.body}`)
      check('...and says what was wrong', typeof JSON.parse(state.body).error === 'string', state.body)
    }

    // Tags were stored, searched and matched but this route dropped the field.
    {
      const { res, state } = fakeRes()
      await findRoute(ROUTES.hostSave).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: {
          alias: 'gamma', host: '10.0.0.3', user: 'dev', auth: { kind: 'agent' },
          tags: ['  prod  ', 'prod', '', 'db', 42],
        },
      }), res)
      check('saving a host with tags succeeds', state.status === 200, `${state.status} ${state.body}`)
      const rows = contractEngine.store.entryStore.load()
      const saved = rows.find(row => row.alias === 'gamma')
      check('the tags survive the save route', Array.isArray(saved?.tags) && saved.tags.length === 2,
        JSON.stringify(saved?.tags))
      check('...trimmed and de-duplicated, with non-strings dropped',
        JSON.stringify(saved?.tags) === JSON.stringify(['prod', 'db']), JSON.stringify(saved?.tags))
      check('...and a blank list is stored as an empty array, not omitted',
        Array.isArray(rows.find(row => row.alias === 'alpha')?.tags),
        JSON.stringify(rows.find(row => row.alias === 'alpha')?.tags))

      // Editing an existing host must persist tag changes too — `mergeEntry`
      // used to copy every field except `tags`, so an edit silently kept the
      // old list while reporting success.
      await findRoute(ROUTES.hostSave).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: {
          originalAlias: 'gamma', alias: 'gamma', host: '10.0.0.3', user: 'dev',
          auth: { kind: 'agent' }, tags: [' staging ', 'staging', 'edge'],
        },
      }), fakeRes().res)
      const edited = contractEngine.store.entryStore.load().find(row => row.alias === 'gamma')
      check('editing a host persists the new tags to disk',
        JSON.stringify(edited?.tags) === '["staging","edge"]', JSON.stringify(edited?.tags))
      await findRoute(ROUTES.hostSave).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: {
          originalAlias: 'gamma', alias: 'gamma', host: '10.0.0.3', user: 'dev',
          auth: { kind: 'agent' },
        },
      }), fakeRes().res)
      const kept = contractEngine.store.entryStore.load().find(row => row.alias === 'gamma')
      check('an edit that omits tags keeps the stored tags',
        JSON.stringify(kept?.tags) === '["staging","edge"]', JSON.stringify(kept?.tags))

      await findRoute(ROUTES.hostSave).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: {
          originalAlias: 'gamma', alias: 'gamma', host: '10.0.0.3', user: 'dev',
          auth: { kind: 'agent' }, tags: ['789，test888', 'prod, db'],
          description: `  ${'备'.repeat(80)}  `,
        },
      }), fakeRes().res)
      const normalized = contractEngine.store.entryStore.load().find(row => row.alias === 'gamma')
      check('a tag string containing ASCII or full-width commas is split into separate tags',
        JSON.stringify(normalized?.tags) === '["789","test888","prod","db"]', JSON.stringify(normalized?.tags))
      check('a note longer than 70 characters is trimmed and capped to 70 code points',
        normalized?.description === '备'.repeat(70), String(normalized?.description?.length))
      await findRoute(ROUTES.hostSave).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: {
          originalAlias: 'gamma', alias: 'gamma', host: '10.0.0.3', user: 'dev',
          auth: { kind: 'agent' }, tags: ['t1', 't2，t3', 't4', 't5', 't6', 't7', 't8', 't9'],
        },
      }), fakeRes().res)
      const capped = contractEngine.store.entryStore.load().find(row => row.alias === 'gamma')
      check('tags are capped at the first 7 unique values on save',
        JSON.stringify(capped?.tags) === '["t1","t2","t3","t4","t5","t6","t7"]', JSON.stringify(capped?.tags))
    }

    // Saving a host captures the presented fingerprint (handshake only) so the
    // panel can offer 「待确认指纹」 without the user pressing "Test". The save
    // itself already succeeded: an unreachable host must not turn into an error.
    {
      const FP = 'SHA256:DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD'
      const captured = []
      const captureEngine = {
        ...contractEngine,
        store: {
          ...contractEngine.store,
          entry: (alias) => contractEngine.store.entryStore.find(alias),
          resolve: (alias) => ({ alias, host: '10.0.0.9', port: 22, user: 'dev', auth: { kind: 'agent' } }),
        },
        captureHostKey: async (resolved) => {
          captured.push(resolved)
          return { pending: { keyType: 'ssh-ed25519', fingerprint: FP } }
        },
      }
      const captureRoutes = makeRoutes({
        engine: captureEngine,
        router: { assertEnabled () {}, roots: new Set(['ssh://a/srv']) },
        forwards: { list: () => [], open: async () => { throw new Error('cannot bind') }, close: () => false },
        shells,
        ctx: { get: () => undefined },
      })
      const { res, state } = fakeRes()
      await captureRoutes.find(route => route.path === ROUTES.hostSave).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { alias: 'delta', host: '10.0.0.9', user: 'dev', auth: { kind: 'agent' } },
      }), res)
      const body = JSON.parse(state.body)
      check('saving a host captures the presented fingerprint and reports it as pending',
        state.status === 200 && body.ok === true && body.hostKey?.state === 'pending' &&
          body.hostKey?.keyType === 'ssh-ed25519' && body.hostKey?.fingerprint === FP,
        `${state.status} ${state.body}`)
      check('...using the saved host descriptor',
        captured.length === 1 && captured[0].alias === 'delta' && captured[0].host === '10.0.0.9',
        JSON.stringify(captured))

      const captureDiagnostics = []
      const failingEngine = {
        ...captureEngine,
        diagnostics: { record: (kind, message, detail) => captureDiagnostics.push({ kind, message, detail }) },
        captureHostKey: async () => ({ unreachable: 'connect refused' }),
      }
      const failingRoutes = makeRoutes({
        engine: failingEngine,
        router: { assertEnabled () {}, roots: new Set(['ssh://a/srv']) },
        forwards: { list: () => [], open: async () => { throw new Error('cannot bind') }, close: () => false },
        shells,
        ctx: { get: () => undefined },
      })
      const { res: failRes, state: failState } = fakeRes()
      await failingRoutes.find(route => route.path === ROUTES.hostSave).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { alias: 'epsilon', host: '10.0.0.10', user: 'dev', auth: { kind: 'agent' } },
      }), failRes)
      const failBody = JSON.parse(failState.body)
      check('...and a failing fingerprint capture does not fail the save',
        failState.status === 200 && failBody.ok === true && !('hostKey' in failBody) &&
          contractEngine.store.entryStore.load().some(row => row.alias === 'epsilon'),
        `${failState.status} ${failState.body}`)
      check('...and the capture failure reason is recorded in diagnostics',
        captureDiagnostics.some(entry => entry.kind === 'degraded' &&
          entry.detail?.alias === 'epsilon' && /connect refused/u.test(entry.message)),
        JSON.stringify(captureDiagnostics))

      const slowDiagnostics = []
      const slowEngine = {
        ...captureEngine,
        diagnostics: { record: (kind, message, detail) => slowDiagnostics.push({ kind, message, detail }) },
        // Never settles: the save must return once its short wait is over.
        captureHostKey: () => new Promise(() => {}),
      }
      const slowRoutes = makeRoutes({
        engine: slowEngine,
        router: { assertEnabled () {}, roots: new Set(['ssh://a/srv']) },
        forwards: { list: () => [], open: async () => { throw new Error('cannot bind') }, close: () => false },
        shells,
        ctx: { get: () => undefined },
      })
      const saveStarted = Date.now()
      const { res: slowRes, state: slowState } = fakeRes()
      await slowRoutes.find(route => route.path === ROUTES.hostSave).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { alias: 'zeta', host: '10.0.0.11', user: 'dev', auth: { kind: 'agent' } },
      }), slowRes)
      const saveElapsed = Date.now() - saveStarted
      const slowBody = JSON.parse(slowState.body)
      check('a slow fingerprint capture does not block the save response',
        slowState.status === 200 && slowBody.ok === true && saveElapsed < 5_000,
        `${slowState.status} ${saveElapsed}ms ${slowState.body}`)
      check('...and the still-running capture is recorded in diagnostics',
        slowDiagnostics.some(entry => entry.kind === 'host-key' &&
          entry.detail?.alias === 'zeta' && /still running/u.test(entry.message)),
        JSON.stringify(slowDiagnostics))
    }

    // A key the engine refuses (no matching pending row / different key) is a
    // 4xx, not a 200: the browser must not believe the pin succeeded.
    {
      const rejections = [
        ['HOST_KEY_NOT_PENDING', 'no pending host key for this host', 409],
        ['HOST_KEY_PENDING_MISMATCH', 'the presented host key differs from the pending one', 409],
      ]
      for (const [code, message, expectedStatus] of rejections) {
        const refusingEngine = {
          ...contractEngine,
          trustHostKey: () => { throw Object.assign(new Error(message), { code }) },
        }
        const refusingRoutes = makeRoutes({
          engine: refusingEngine,
          router: { assertEnabled () {}, roots: new Set(['ssh://a/srv']) },
          forwards: { list: () => [], open: async () => { throw new Error('cannot bind') }, close: () => false },
          shells,
          ctx: { get: () => undefined },
        })
        const { res, state } = fakeRes()
        await refusingRoutes.find(route => route.path === ROUTES.hostTrustKey).handler(fakeReq({
          method: 'POST',
          headers: { host: 'localhost:4074', 'content-type': 'application/json' },
          body: { alias: 'alpha-store', keyType: 'ssh-ed25519', fingerprint: 'SHA256:EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE' },
        }), res)
        const body = JSON.parse(state.body)
        check(`trust-key maps ${code} to ${expectedStatus}, not 200`,
          state.status === expectedStatus && body.ok === false && body.error === message,
          `${state.status} ${state.body}`)
      }
    }

    // The scheduler returns background failures as values; the route must still
    // carry the original host-key fields so the browser can show its error card.
    {
      const unpinned = {
        alias: 'alpha-store',
        keyType: 'ssh-ed25519',
        fingerprint: 'SHA256:FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF',
      }
      const engineError = Object.assign(new Error('host key is not confirmed yet'), {
        code: 'hostKeyUnpinned',
        unpinned,
      })
      const reconnectEngine = {
        ...contractEngine,
        reconnector: {
          retryNow: async () => ({
            ok: false,
            error: engineError.message,
            failure: engineError,
            code: engineError.code,
            unpinned: engineError.unpinned,
          }),
        },
      }
      const reconnectRoutes = makeRoutes({
        engine: reconnectEngine,
        router: { assertEnabled () {}, roots: new Set(['ssh://a/srv']) },
        forwards: { list: () => [], open: async () => { throw new Error('cannot bind') }, close: () => false },
        shells,
        ctx: { get: () => undefined },
      })
      const { res, state } = fakeRes()
      await reconnectRoutes.find(route => route.path === ROUTES.hostReconnect).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { alias: 'alpha-store' },
      }), res)
      const body = JSON.parse(state.body)
      check('reconnect forwards an unconfirmed host key as code and unpinned',
        state.status === 502 && body.ok === false && body.code === 'hostKeyUnpinned' &&
          JSON.stringify(body.unpinned) === JSON.stringify(unpinned) &&
          typeof body.durationMs === 'number',
        `${state.status} ${state.body}`)
    }

    // A host shadowed by a ~/.ssh/config Host block is not the store's to remove or edit:
    // deleting it made the host reappear as an ssh-config row, and editing it silently
    // changed what every other ssh client resolves.
    {
      const realAliases = contractEngine.store.sshConfigAliases
      contractEngine.store.sshConfigAliases = () => ['alpha']
      try {
        const { res, state } = fakeRes()
        await findRoute(ROUTES.hostDelete).handler(fakeReq({
          method: 'POST',
          headers: { host: 'localhost:4074', 'content-type': 'application/json' },
          body: { alias: 'alpha' },
        }), res)
        const body = JSON.parse(state.body)
        check('deleting a host that ~/.ssh/config also defines answers 409',
          state.status === 409, `${state.status} ${state.body}`)
        check('...and points at the config file instead',
          /~\/\.ssh\/config/u.test(body.error) && /Host block/u.test(body.error), state.body)
        check('...and the store record survives the refusal',
          contractEngine.store.entryStore.load().some(row => row.alias === 'alpha'),
          JSON.stringify(contractEngine.store.entryStore.load().map(row => row.alias)))

        const { res: editRes, state: editState } = fakeRes()
        await findRoute(ROUTES.hostSave).handler(fakeReq({
          method: 'POST',
          headers: { host: 'localhost:4074', 'content-type': 'application/json' },
          body: { originalAlias: 'alpha', alias: 'alpha', host: '10.0.0.77', user: 'dev', auth: { kind: 'agent' } },
        }), editRes)
        check('editing a store record whose alias is in ~/.ssh/config answers 409',
          editState.status === 409, `${editState.status} ${editState.body}`)
        check('...and the edit did not reach the store',
          contractEngine.store.entryStore.load().find(row => row.alias === 'alpha')?.host !== '10.0.0.77',
          JSON.stringify(contractEngine.store.entryStore.load().find(row => row.alias === 'alpha')))

        // Renaming away from the shadowing alias is the way out, and it works.
        const { res: renameRes, state: renameState } = fakeRes()
        await findRoute(ROUTES.hostSave).handler(fakeReq({
          method: 'POST',
          headers: { host: 'localhost:4074', 'content-type': 'application/json' },
          body: { originalAlias: 'alpha', alias: 'alpha-store', host: '10.0.0.77', user: 'dev', auth: { kind: 'agent' } },
        }), renameRes)
        check('renaming the record to a free alias is allowed',
          renameState.status === 200, `${renameState.status} ${renameState.body}`)
        check('...and the record moved rather than forking',
          contractEngine.store.entryStore.load().some(row => row.alias === 'alpha-store') &&
          !contractEngine.store.entryStore.load().some(row => row.alias === 'alpha'),
          JSON.stringify(contractEngine.store.entryStore.load().map(row => row.alias)))
      } finally {
        contractEngine.store.sshConfigAliases = realAliases
      }
    }

    // The 「开机自动连接」 box is only an intent marker: the route writes the flag
    // without dialing or tearing down (it once reused reconnect/disconnect).
    {
      const intentRoute = findRoute(ROUTES.hostIntent)
      check('the intent route exists', intentRoute !== undefined)
      const mark = async (body) => {
        const { res, state } = fakeRes()
        await intentRoute.handler(fakeReq({
          method: 'POST',
          headers: { host: 'localhost:4074', 'content-type': 'application/json' },
          body,
        }), res)
        return { status: state.status, body: JSON.parse(state.body) }
      }

      const on = await mark({ alias: 'alpha-store', enabled: true })
      check('marking a host answers 200 and echoes the intent',
        on.status === 200 && on.body.ok === true && on.body.enabled === true, `${on.status} ${JSON.stringify(on.body)}`)
      check('...and the intent is persisted',
        JSON.stringify(contractEngine.store.entryStore.autoConnectHosts()) === '["alpha-store"]',
        JSON.stringify(contractEngine.store.entryStore.autoConnectHosts()))
      check('...without opening a connection (no dial, no pool record)',
        contractEngine.pool.size === 0, String(contractEngine.pool.size))

      contractEngine.autoConnectPending = new Set(['alpha-store'])
      const off = await mark({ alias: 'alpha-store', enabled: false })
      check('clearing the mark answers 200 and clears the intent',
        off.status === 200 && JSON.stringify(contractEngine.store.entryStore.autoConnectHosts()) === '[]',
        `${off.status} ${JSON.stringify(contractEngine.store.entryStore.autoConnectHosts())}`)
      check('...and drops a queued boot auto-connect entry from status.connecting',
        contractEngine.autoConnectPending.has('alpha-store') === false)
      delete contractEngine.autoConnectPending

      {
        // Disconnecting a host with NO pooled socket yet must also tear down any
        // in-flight dial / boot-queue slot via engine.forget(), or it stays
        // showing 连接中… forever after the user disconnected it.
        let forgetCalls = 0
        const realForget = contractEngine.forget
        contractEngine.forget = () => { forgetCalls += 1 }
        try {
          const { res, state } = fakeRes()
          await findRoute(ROUTES.hostDisconnect).handler(fakeReq({
            method: 'POST',
            headers: { host: 'localhost:4074', 'content-type': 'application/json' },
            body: { alias: 'alpha-store' },
          }), res)
          const body = JSON.parse(state.body)
          check('disconnecting a not-yet-pooled host answers ok and calls engine.forget to cancel in-flight dials',
            state.status === 200 && body.ok === true && body.disconnected === false && forgetCalls === 1,
            `${state.status} ${state.body} forgetCalls=${forgetCalls}`)
        } finally {
          contractEngine.forget = realForget
        }
      }

      // Enabling an alias nothing defines would fail on every start; the route refuses it.
      const unknown = await mark({ alias: 'nobody', enabled: true })
      check('marking an unknown host answers 404', unknown.status === 404, `${unknown.status} ${JSON.stringify(unknown.body)}`)
      check('...and nothing was written',
        JSON.stringify(contractEngine.store.entryStore.autoConnectHosts()) === '[]',
        JSON.stringify(contractEngine.store.entryStore.autoConnectHosts()))

      const empty = await mark({ alias: '   ', enabled: true })
      check('a blank alias answers 400', empty.status === 400, `${empty.status} ${JSON.stringify(empty.body)}`)
    }

    // 「测试」 posts the UNSAVED form and must answer about it without writing; saving
    // first would make test destructive.
    {
      const seen = []
      const probeEngine = {
        ...contractEngine,
        store: {
          ...contractEngine.store,
          descriptorForForm: (form) => {
            seen.push(form)
            return { alias: form.alias === '' ? '(unsaved host)' : form.alias, host: form.host, port: form.port, user: form.user, auth: form.auth }
          },
        },
        probeDescriptor: async () => ({ durationMs: 12 }),
      }
      const probeRoutes = makeRoutes({
        engine: probeEngine,
        router: { assertEnabled () {}, roots: new Set(['ssh://a/srv']) },
        forwards: { list: () => [], open: async () => { throw new Error('cannot bind') }, close: () => false },
        shells,
        ctx: { get: () => undefined },
      })
      const probeRoute = probeRoutes.find(route => route.path === ROUTES.test)
      const form = { alias: '', host: '10.0.0.9', port: 2222, user: 'dev', auth: { kind: 'agent' } }
      const { res, state } = fakeRes()
      await probeRoute.handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { form },
      }), res)
      const body = JSON.parse(state.body)
      check('testing an unsaved form answers 200 with ok', state.status === 200 && body.ok === true, `${state.status} ${state.body}`)
      check('...and reports the handshake time', body.durationMs === 12, state.body)
      check('...and says the connection was released, not kept', body.released === true, state.body)
      check('...and the descriptor came from the FORM, not from an alias', seen.length === 1 && seen[0].host === '10.0.0.9',
        JSON.stringify(seen))

      const failing = {
        ...probeEngine,
        probeDescriptor: async () => { throw new Error('All configured authentication methods failed') },
      }
      const failingRoutes = makeRoutes({
        engine: failing,
        router: { assertEnabled () {}, roots: new Set(['ssh://a/srv']) },
        forwards: { list: () => [], open: async () => { throw new Error('cannot bind') }, close: () => false },
        shells,
        ctx: { get: () => undefined },
      })
      const { res: failRes, state: failState } = fakeRes()
      await failingRoutes.find(route => route.path === ROUTES.test).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { form },
      }), failRes)
      const failBody = JSON.parse(failState.body)
      check('a form that cannot be dialed answers ok:false, not an error status',
        failState.status === 200 && failBody.ok === false, `${failState.status} ${failState.body}`)
      check('...with the transport\'s own message',
        /All configured authentication/u.test(failBody.error ?? ''), failState.body)
    }

    // A transport failure is not the caller's fault: 502.
    {
      const { res, state } = fakeRes()
      await findRoute(ROUTES.forward).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { alias: 'alpha', remotePort: 8080 },
      }), res)
      check('a host that cannot be reached answers 502, not 200',
        state.status === 502, `${state.status} ${state.body}`)
      check('...and still explains itself', typeof JSON.parse(state.body).error === 'string', state.body)
    }

    // A transfer that cannot read the file is a 404 (the file is absent).
    {
      const { res, state } = fakeRes()
      await findRoute(ROUTES.transfer).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { alias: 'alpha', direction: 'download', sessionId: 's-contract', localPath: path.join(dir, 'out.bin'), remotePath: '/srv/x' },
      }), res)
      check('a missing remote file in a transfer answers 404, not 200',
        state.status === 404, `${state.status} ${state.body}`)
    }

    // The probe against the real session disk: the session root fences what it may
    // answer about. The destination is a SUBFOLDER because a target that IS the root
    // has its parent outside the root and is refused by the writing route.
    const sub = path.join(dir, 'sub')
    mkdirSync(sub)
    writeFileSync(path.join(sub, 'probe-taken.txt'), 'already here')
    {
      const { res, state } = fakeRes()
      await findRoute(ROUTES.transferProbe).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { direction: 'download', sessionId: 's-contract', dir: 'sub', names: ['probe-absent.txt', 'probe-taken.txt'] },
      }), res)
      const body = JSON.parse(state.body)
      check('a download probe answers the names the disk has', state.status === 200 && body.ok === true &&
        JSON.stringify(body.existing) === JSON.stringify(['probe-taken.txt']),
        `${state.status} ${state.body}`)
    }
    {
      const { res, state } = fakeRes()
      await findRoute(ROUTES.transferProbe).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { direction: 'download', sessionId: 's-contract', dir: '../elsewhere', names: ['anything'] },
      }), res)
      check('a download probe outside the session root is refused', state.status === 403,
        `status=${state.status} body=${state.body}`)
    }

    // Success keeps its shape: 200 with ok:true.
    {
      const { res, state } = fakeRes()
      await findRoute(ROUTES.hostDisconnect).handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body: { alias: 'alpha' },
      }), res)
      check('a successful disconnect is 200 + ok:true',
        state.status === 200 && JSON.parse(state.body).ok === true, `${state.status} ${state.body}`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}


// --- the directory listing route -------------------------------------------
// This route once returned every entry unchecked. These pin the cap, the accounting
// that makes truncation visible, and refusal of a nonsense limit.
{
  const makeListingEngine = (entries) => {
    const calls = { limits: [], execs: [] }
    return {
      calls,
      async withSftp (_alias, work) {
        return await work({
          readdir (target, callback) {
            calls.limits.push(target)
            callback(null, entries.map(entry => ({
              filename: entry.name,
              attrs: {
                size: entry.size ?? 0,
                mtime: 1,
                isDirectory: () => entry.type === 'directory',
                isSymbolicLink: () => entry.type === 'symlink',
              },
            })))
          },
          realpath (_target, callback) { callback(null, '/home/dev') },
        })
      },
      async exec (_alias, command, options) {
        calls.execs.push({ command, options })
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }
  }
  const big = []
  for (let i = 0; i < 700; i += 1) big.push({ name: `file-${String(i).padStart(4, '0')}.txt`, type: 'file' })
  big.push({ name: 'zdir', type: 'directory' })
  const listingEngine = makeListingEngine(big)
  const listingRoutes = makeRoutes({
    engine: listingEngine,
    router: mountedRouter(),
    forwards: { list: () => [], open: async () => ({}), close: () => false },
    shells,
    ctx: { get: () => undefined },
  })
  const ls = listingRoutes.find(route => route.path === ROUTES.ls)
  check('the ls route is registered', ls !== undefined)

  const lsRequest = async (query) => {
    const { res, state } = fakeRes()
    await ls.handler(fakeReq({ url: `${ROUTES.ls}?alias=a${query}`, headers: { host: 'localhost:4074' } }), res)
    return { state, body: JSON.parse(state.body) }
  }

  {
    const { state, body } = await lsRequest('&path=%2Fhome%2Fdev%2Fbig')
    check('a large directory is capped at the default limit', body.entries.length === 500, String(body.entries.length))
    check('the cap is announced, not silent', body.truncated === true, String(body.truncated))
    check('the response carries the true total', body.total === 701, String(body.total))
    check('the response echoes the limit it applied', body.limit === 500, String(body.limit))
    check('a capped listing still answers 200', state.status === 200, String(state.status))
    check('a browse response leaves writability unjudged', body.writable === null, String(body.writable))
  }

  {
    const { body } = await lsRequest('&path=%2Fhome%2Fdev%2Fbig&limit=3')
    check('an explicit limit is honoured', body.entries.length === 3, String(body.entries.length))
    // Directories survive the cut: the picker needs them to navigate.
    check('directories are kept ahead of files when truncating',
      body.entries.some(entry => entry.name === 'zdir'), JSON.stringify(body.entries.map(e => e.name)))
  }

  {
    const { state } = await lsRequest('&path=%2Fhome%2Fdev%2Fbig&limit=abc')
    check('a non-numeric limit is refused rather than coerced', state.status === 400, String(state.status))
  }

  {
    const { state } = await lsRequest('&path=%2Fhome%2Fdev%2Fbig&limit=0')
    check('a zero limit is refused', state.status === 400, String(state.status))
  }

  {
    const { body } = await lsRequest('&path=%2Fhome%2Fdev%2Fbig&limit=99999')
    check('a limit above the ceiling is clamped, not accepted', body.limit === 2000, String(body.limit))
  }

  // dirs=1 filters on the SERVER and BEFORE the cap: otherwise files consume the
  // budget while total misreports what the picker can use.
  {
    const { state, body } = await lsRequest('&path=%2Fhome%2Fdev%2Fbig&dirs=1')
    check('dirs=1 answers 200', state.status === 200, String(state.status))
    check('dirs=1 returns directories and nothing else',
      body.entries.length === 1 && body.entries[0].name === 'zdir',
      JSON.stringify(body.entries.map(entry => entry.name)))
    check('...and its total counts directories, not the files it dropped',
      body.total === 1, String(body.total))
    check('...so a directory list under the cap is never "truncated"',
      body.truncated === false, String(body.truncated))
  }

  {
    // The cap applies to the filtered set: files must not consume a directory-only budget.
    const { body } = await lsRequest('&path=%2Fhome%2Fdev%2Fbig&dirs=1&limit=1')
    check('dirs=1 caps the directories, not the files behind them',
      body.entries.length === 1 && body.entries[0].name === 'zdir',
      JSON.stringify(body.entries.map(entry => entry.name)))
  }

  {
    const { state } = await lsRequest('&path=%2Fhome%2Fdev%2Fbig&dirs=0')
    check('dirs=0 is refused rather than read as false', state.status === 400, String(state.status))
  }

  {
    const { state } = await lsRequest('&path=%2Fhome%2Fdev%2Fbig&dirs=abc')
    check('a non-numeric dirs is refused', state.status === 400, String(state.status))
  }
  check('browse listings never run a write probe',
    listingEngine.calls.execs.every(call => !call.command.startsWith('test -w ')),
    JSON.stringify(listingEngine.calls.execs.map(call => call.command.slice(0, 20))))

  // The pickers list via ONE exec, not SFTP readdir (which stats every entry and can
  // time out on 25k entries). The fast path is used only when the answer shape matches;
  // anything else falls back to the SFTP route.
  {
    const runListing = async (query, outcome, sftpEntries, probe) => {
      const calls = { sftp: 0, exec: [], probes: [] }
      const listingEngine = {
        async withSftp (_alias, work) {
          calls.sftp += 1
          return await work({
            readdir (target, callback) {
              callback(null, (sftpEntries ?? []).map(entry => ({
                filename: entry.name,
                attrs: {
                  size: 0,
                  mtime: 1,
                  isDirectory: () => entry.type === 'directory',
                  isSymbolicLink: () => entry.type === 'symlink',
                },
              })))
            },
            realpath (_target, callback) { callback(null, '/home/dev') },
          })
        },
        async exec (_alias, command, options) {
          // The fallback's own test -w probe is a different command.
          if (command.startsWith('test -w ')) {
            calls.probes.push({ command, options })
            return probe ?? { exitCode: 0, stdout: '', stderr: '' }
          }
          calls.exec.push({ command, options })
          return outcome
        },
      }
      const routes = makeRoutes({
        engine: listingEngine,
        router: mountedRouter(),
        forwards: { list: () => [], open: async () => ({}), close: () => false },
        shells,
        ctx: { get: () => undefined },
      })
      const { res, state } = fakeRes()
      await routes.find(route => route.path === ROUTES.ls).handler(
        fakeReq({ url: `${ROUTES.ls}?alias=a${query}`, headers: { host: 'localhost:4074' } }), res)
      return { state, body: JSON.parse(state.body), calls }
    }

    const meta = (total, writable, path) => `__dsh_ssh_ws_dirs__ ${total} ${writable} ${path}\n`

    {
      const { body, calls } = await runListing(
        '&path=%2Fhome%2Fdev%2Fproject&dirs=1&limit=2',
        { exitCode: 0, stdout: 'alpha\nbeta\n', stderr: meta(2, 1, '/home/dev/project') },
      )
      check('a dirs=1 listing uses one exec and no SFTP channel',
        calls.exec.length === 1 && calls.sftp === 0, `exec=${calls.exec.length} sftp=${calls.sftp}`)
      check('...the command carries the quoted path and the cap',
        calls.exec[0].command.includes("dir='/home/dev/project'") && calls.exec[0].command.includes('lim=2'),
        calls.exec[0].command.slice(0, 120))
      check('...and is read-only, replayable and kept out of the audit',
        calls.exec[0].options.replay === 'safe' && calls.exec[0].options.audit === false,
        JSON.stringify(calls.exec[0].options))
      check('...the names arrive as directory rows',
        body.entries.length === 2 && body.entries.every(entry => entry.type === 'directory') &&
          body.entries.map(entry => entry.name).join() === 'alpha,beta',
        JSON.stringify(body.entries))
      check('...with the totals the remote reported and writability left unjudged',
        body.path === '/home/dev/project' && body.total === 2 && body.truncated === false && body.writable === null,
        JSON.stringify({ path: body.path, total: body.total, truncated: body.truncated, writable: body.writable }))
      check('...without paying for a write probe on the browse path',
        calls.probes.length === 0 && calls.exec.length === 1,
        `exec=${calls.exec.length} probes=${calls.probes.length}`)
    }

    {
      const { body, calls } = await runListing(
        '&path=%2Fhome%2Fdev%2Fproject&dirs=1&limit=2&withWritable=1',
        { exitCode: 0, stdout: 'alpha\nbeta\n', stderr: meta(2, 1, '/home/dev/project') },
      )
      check('withWritable=1 makes the fast path report its writability marker',
        body.writable === true && calls.exec.length === 1 && calls.probes.length === 0,
        JSON.stringify({ writable: body.writable, exec: calls.exec.length, probes: calls.probes.length }))
    }

    {
      const { body, calls } = await runListing(
        '&path=%2Fhome%2Fdev%2Fproject&dirs=1&withWritable=YES',
        { exitCode: 0, stdout: 'alpha\n', stderr: meta(1, 0, '/home/dev/project') },
      )
      check('...the flag is case-insensitive and a 0 marker reports unwritable',
        body.writable === false && calls.exec.length === 1,
        JSON.stringify({ writable: body.writable, exec: calls.exec.length }))
    }

    {
      const { body, calls } = await runListing(
        '&path=%2Fhome%2Fdev%2Fproject&dirs=1&withWritable=abc',
        { exitCode: 0, stdout: 'alpha\n', stderr: meta(1, 1, '/home/dev/project') },
      )
      check('an unrecognised withWritable spelling keeps the fast path unjudged',
        body.writable === null && calls.exec.length === 1 && calls.probes.length === 0,
        JSON.stringify({ writable: body.writable, probes: calls.probes.length }))
    }

    {
      const { body } = await runListing(
        '&path=%2Fhome%2Fdev%2Fproject&dirs=1&withWritable=false',
        { exitCode: 0, stdout: 'alpha\n', stderr: meta(1, 1, '/home/dev/project') },
      )
      check('an explicit false-y withWritable spelling is off too',
        body.writable === null, String(body.writable))
    }

    {
      const { body } = await runListing(
        '&path=%2Ftmp&dirs=1&limit=2',
        { exitCode: 0, stdout: 'a\nb\n', stderr: meta(3508, 1, '/tmp') },
      )
      check('the cap is applied remotely and truncation is announced',
        body.entries.length === 2 && body.total === 3508 && body.truncated === true,
        JSON.stringify({ entries: body.entries.length, total: body.total, truncated: body.truncated }))
    }

    {
      const { body, calls } = await runListing(
        '&path=%2Fhome%2Fdev%2Fproject&limit=2&withWritable=abc',
        { exitCode: 127, stdout: '', stderr: 'sh: awk: not found\n' },
        [{ name: 'only-sftp', type: 'directory' }],
      )
      check('a misspelled withWritable keeps the SFTP fallback off too',
        body.writable === null && calls.probes.length === 0,
        JSON.stringify({ writable: body.writable, probes: calls.probes.length }))
    }

    {
      // A folded chain is ONE row whose name carries the slashes; splitting it would break the picker.
      const { body, calls } = await runListing(
        '&path=%2Fhome%2Fdev%2Fproject&dirs=1',
        { exitCode: 0, stdout: 'src/app\n', stderr: meta(1, 1, '/home/dev/project') },
      )
      check('a folded chain is one row, not one row per level',
        body.entries.length === 1 && body.entries[0].name === 'src/app' && body.entries[0].type === 'directory',
        JSON.stringify(body.entries))
      check('...and the listing still names the directory the caller asked for',
        body.path === '/home/dev/project', body.path)
      // Folding must happen remotely in the same round trip, not via per-level listings.
      const script = calls.exec[0].command
      check('the fold runs inside that single command',
        script.includes('-mindepth 1 -maxdepth 1 -type d') && script.includes('prefix=') &&
          script.includes('depth=$((depth + 1))'),
        script.slice(0, 200))
      check('...bounded, so a pathological chain cannot spin', script.includes('[ "$depth" -lt 16 ]'))
      check('...stopping the first time a level offers a choice',
        script.includes('wc -l)" -eq 1 ] || break'), script.slice(0, 300))
      check('...and emitting the chain as the row, with no trailing slash',
        script.includes('printf \'%s/\\n\' "${prefix%/}"'), script.slice(0, 300))
      // find -type d uses lstat so symlinked directories are never folded (a loop would fold forever).
      check('...and only real directories fold, so a symlink cannot walk out',
        script.includes('-type d') && !/find "\$dir"[^\n]*-type l/u.test(script))
      check('...with the marker echoing the root, not the end of the chain',
        script.includes('root="$dir"') && script.includes('export LS_DIR="$root"'))
    }

    {
      const { body, calls } = await runListing(
        '&dirs=1&limit=2',
        { exitCode: 0, stdout: '\n', stderr: meta(0, 1, '/home/dev') },
      )
      check('the login directory is resolved by the same round trip',
        body.path === '/home/dev' && calls.exec[0].command.includes('pwd -P'),
        `${body.path} / ${calls.exec[0].command.slice(0, 60)}`)
    }

    {
      // Non-POSIX login shell, missing awk or failed ls all fall back to SFTP.
      const { body, calls } = await runListing(
        '&path=%2Fhome%2Fdev%2Fproject&dirs=1',
        { exitCode: 127, stdout: '', stderr: 'sh: awk: not found\n' },
        [{ name: 'from-sftp', type: 'directory' }],
      )
      check('a failed fast path falls back to the SFTP listing',
        calls.sftp === 1 && body.entries.length === 1 && body.entries[0].name === 'from-sftp',
        JSON.stringify(body.entries))
      check('...and the browse fallback runs no write probe and answers null',
        body.writable === null && calls.probes.length === 0 && calls.exec.length === 1,
        JSON.stringify({ writable: body.writable, probes: calls.probes.length, exec: calls.exec.length }))
    }

    {
      const { body, calls } = await runListing(
        '&path=%2Fhome%2Fdev%2Fproject&limit=2&withWritable=1',
        { exitCode: 127, stdout: '', stderr: 'sh: awk: not found\n' },
        [{ name: 'only-sftp', type: 'directory' }],
        { exitCode: 0, stdout: '', stderr: '' },
      )
      check('withWritable=1 probes the SFTP fallback with the existing test -w command',
        body.writable === true && calls.sftp === 1 && calls.probes.length === 1 &&
          calls.probes[0].command === "test -w '/home/dev/project'",
        JSON.stringify({ writable: body.writable, probes: calls.probes }))
      check('...keeping the probe\'s timeout, replay and audit origin',
        calls.probes[0]?.options?.timeoutMs === 10000 && calls.probes[0]?.options?.replay === 'safe' &&
          calls.probes[0]?.options?.origin === 'route',
        JSON.stringify(calls.probes[0]?.options))
    }

    {
      const { body, calls } = await runListing(
        '&path=%2Fhome%2Fdev%2Fproject&limit=2&withWritable=on',
        { exitCode: 127, stdout: '', stderr: 'sh: awk: not found\n' },
        [{ name: 'only-sftp', type: 'directory' }],
        { exitCode: 1, stdout: '', stderr: '' },
      )
      check('a non-zero test -w reports the directory unwritable',
        body.writable === false && calls.probes.length === 1, String(body.writable))
    }

    {
      const { body } = await runListing(
        '&path=%2Fhome%2Fdev%2Fproject&limit=2&withWritable=true',
        { exitCode: 127, stdout: '', stderr: 'sh: awk: not found\n' },
        [{ name: 'only-sftp', type: 'directory' }],
        { exitCode: null, stdout: '', stderr: '' },
      )
      check('a probe that could not run fails open as writable', body.writable === true,
        String(body.writable))
    }

    {
      const { body, calls } = await runListing(
        '&path=%2Fhome%2Fdev%2Fnoread&dirs=1',
        { exitCode: 0, stdout: '', stderr: '__dsh_ssh_ws_dirs__ fallback\n' },
        [{ name: 'still-listed', type: 'directory' }],
      )
      check('...and so does the script\'s own fallback for an unlistable directory',
        calls.sftp === 1 && body.entries[0].name === 'still-listed', JSON.stringify(body.entries))
    }

    {
      // More names than the directory holds is not an accepted shape; fall back to SFTP.
      const { calls } = await runListing(
        '&path=%2Fhome%2Fdev%2Fproject&dirs=1&limit=5',
        { exitCode: 0, stdout: 'a\nb\nc\n', stderr: meta(2, 1, '/home/dev/project') },
        [{ name: 'sftp-wins', type: 'directory' }],
      )
      check('a listing whose counts do not add up is not trusted',
        calls.sftp === 1, `sftp=${calls.sftp}`)
    }

    // There is one listing, of DIRECTORIES: file rows were removed because the picker
    // can only enter directories. all is gone too — an unknown flag must not be
    // silently ignored.
    {
      const { body } = await runListing(
        '&path=%2Fhome%2Fdev%2Fproject&dirs=1&limit=4',
        { exitCode: 0, stdout: 'src\ndocs\n', stderr: meta(2, 1, '/home/dev/project') },
      )
      check('every row a dirs=1 listing returns is a directory',
        body.entries.length === 2 && body.entries.every(entry => entry.type === 'directory'),
        JSON.stringify(body.entries))
    }
  }

  {
    // A small directory must not report truncation; a warning that always fires is ignored.
    const small = makeListingEngine([{ name: 'a.txt', type: 'file' }, { name: 'd', type: 'directory' }])
    const smallRoutes = makeRoutes({
      engine: small,
      router: mountedRouter(),
      forwards: { list: () => [], open: async () => ({}), close: () => false },
      shells,
      ctx: { get: () => undefined },
    })
    const { res, state } = fakeRes()
    await smallRoutes.find(route => route.path === ROUTES.ls).handler(
      fakeReq({ url: `${ROUTES.ls}?alias=a&path=%2Fhome%2Fdev%2Fsmall`, headers: { host: 'localhost:4074' } }), res)
    const body = JSON.parse(state.body)
    check('a directory under the cap is not reported as truncated', body.truncated === false, String(body.truncated))
    check('an untruncated listing still reports its total', body.total === 2, String(body.total))
    check('an untruncated listing is returned whole', body.entries.length === 2, String(body.entries.length))
  }
}

// ---------------------------------------------------------------------------
// Every route answers with a fully composed plugin
//
// /status once called schemeRules() without importing it: 276 green
// assertions coexisted with a route that returned a bare 400. Fully populated
// deps make a missing import impossible to hide behind an undefined dependency.
// ---------------------------------------------------------------------------

{
  const full = makeRoutes({
    engine: Object.assign(mountedEngine(new Map(), new Set()), {
      store: { listing: () => ({ rows: [], skipped: [] }), rows: () => [] },
      pool: new Map(),
      generations: new Map(),
      generationOf: () => ({ generation: 0 }),
      describeGeneration: () => '',
    }),
    router: {
      listRoots: () => [],
      listDisabled: () => [],
      roots: [],
      readdir: async () => [],
      lstat: async () => ({ isDirectory: () => true, isFile: () => false }),
    },
    forwards: { list: () => [], open: async () => ({}), close: () => false },
    reverseForwards: { list: () => [], open: async () => ({}), close: () => false },
    savedForwards: { list: () => [], settings: () => ({ autoStart: false }) },
    passthroughSettings: { settings: () => ({ enabled: true, scheme: 'local' }), warning: () => null },
    shells: { list: () => [], run: async () => ({}), close: () => 0 },
    remoteSkills: { describe: () => ({ hosts: [] }) },
    ctx: { get: () => undefined },
  })

  const expected = Object.keys(ROUTES).length
  check('every route is registered with a handler',
    full.length === expected && full.every(route => typeof route.handler === 'function'),
    `${full.length} route(s), expected ${expected}`)

  // A GET with no parameters is the cheapest request each route can receive; 400s
  // are fine, but a throw becomes an empty 400 at the Host and tells the user nothing.
  const threw = []
  for (const route of full) {
    const { res } = fakeRes()
    try {
      await route.handler(fakeReq({ url: route.path, headers: { host: 'localhost:4074' } }), res)
    } catch (error) {
      threw.push(`${route.path} -> ${error.message}`)
    }
  }
  check('no route throws when every dependency is composed', threw.length === 0,
    threw.join(' | '))

  // `/status` carries the credential-vault state; without a credential store it
  // degrades to file mode with a reason instead of omitting the field.
  {
    const { res, state } = fakeRes()
    const statusRoute = full.find(route => route.path === ROUTES.status)
    await statusRoute.handler(fakeReq({ url: ROUTES.status, headers: { host: 'localhost:4074' } }), res)
    const body = JSON.parse(state.body)
    check('/status ships the vault state', state.status === 200 && body.vault?.mode === 'file' && body.vault?.available === false,
      `${state.status} ${JSON.stringify(body.vault)}`)
    check('the vault state carries no key material',
      Object.keys(body.vault ?? {}).every(field => ['mode', 'backend', 'available', 'reason'].includes(field)),
      JSON.stringify(body.vault))
  }
}

// ---------------------------------------------------------------------------
// Credential vault route: report state, enable/disable, refuse bad actions
// ---------------------------------------------------------------------------

console.log('\n=== vault route smoke ===\n')

{
  const calls = []
  const vaultStore = {
    state: { mode: 'file', available: true, backend: 'test-vault' },
    vaultStatus () { return { ...this.state } },
    enableVault () {
      calls.push('enable')
      this.state = { mode: 'os', available: true, backend: 'test-vault' }
      return this.state
    },
    disableVault () {
      calls.push('disable')
      this.state = { mode: 'file', available: true, backend: 'test-vault' }
      return this.state
    },
  }
  const vaultEngine = {
    store: { entryStore: vaultStore },
    pool: new Map(),
    capabilities: new Map(),
    disabledHosts: new Set(),
    audit: { list: () => [], capacity: 200 },
  }
  const vaultRoutes = makeRoutes({
    engine: vaultEngine,
    router: mountedRouter(),
    forwards,
    shells,
    ctx: { get: () => undefined },
  })
  const vaultRoute = vaultRoutes.find(route => route.path === ROUTES.vault)
  check('the credential vault route is registered', vaultRoute !== undefined)

  const get = async () => {
    const { res, state } = fakeRes()
    await vaultRoute.handler(fakeReq({ url: ROUTES.vault, headers: { host: 'localhost:4074' } }), res)
    return state
  }
  const post = async (body, headers = {}) => {
    const { res, state } = fakeRes()
    await vaultRoute.handler(fakeReq({
      url: ROUTES.vault,
      method: 'POST',
      headers: { host: 'localhost:4074', 'content-type': 'application/json', ...headers },
      body,
    }), res)
    return state
  }

  const initial = await get()
  const initialBody = JSON.parse(initial.body)
  check('GET /vault reports file mode and availability',
    initial.status === 200 && initialBody.vault?.mode === 'file' && initialBody.vault?.available === true,
    `${initial.status} ${initial.body}`)
  check('GET /vault returns only the safe vault fields',
    Object.keys(initialBody.vault ?? {}).every(field => ['mode', 'backend', 'available', 'reason'].includes(field)),
    JSON.stringify(initialBody.vault))

  check('a POST with a bogus action is refused as 400', (await post({ action: 'rotate' })).status === 400)
  check('a POST without an action is refused as 400', (await post({})).status === 400)
  check('...and neither bogus action reaches the store', calls.length === 0, JSON.stringify(calls))

  const enabled = await post({ action: 'enable' })
  const enabledBody = JSON.parse(enabled.body)
  check('POST enable succeeds and answers OS mode',
    enabled.status === 200 && enabledBody.ok === true && enabledBody.vault?.mode === 'os' && calls.includes('enable'),
    `${enabled.status} ${enabled.body}`)
  check('the enable reply carries no key material',
    Object.keys(enabledBody.vault ?? {}).every(field => ['mode', 'backend', 'available', 'reason'].includes(field)),
    JSON.stringify(enabledBody.vault))

  const disabled = await post({ action: 'disable' })
  const disabledBody = JSON.parse(disabled.body)
  check('POST disable succeeds and answers file mode',
    disabled.status === 200 && disabledBody.ok === true && disabledBody.vault?.mode === 'file' && calls.includes('disable'),
    `${disabled.status} ${disabled.body}`)

  // A failing migration: the answer is an error, the message is redacted, and
  // the current vault state still travels beside it.
  vaultStore.state = { mode: 'os', available: true, backend: 'test-vault' }
  const failingDisable = () => {
    throw Object.assign(new Error('vault rejected password=hunter2'), { code: 'VAULT_UNAVAILABLE' })
  }
  vaultStore.disableVault = failingDisable
  const failed = await post({ action: 'disable' })
  const failedBody = JSON.parse(failed.body)
  check('a failed vault action answers ok:false with the failure status',
    failed.status === 503 && failedBody.ok === false, `${failed.status} ${failed.body}`)
  check('the failure message is redacted', /password=<redacted>/u.test(failedBody.error ?? '') && !failed.body.includes('hunter2'),
    failedBody.error)
  check('the failure reply still carries the current vault state', failedBody.vault?.mode === 'os')

  {
    const { res, state } = fakeRes()
    await vaultRoute.handler(fakeReq({ url: ROUTES.vault, remoteAddress: '10.0.0.9', headers: { host: 'localhost:4074' } }), res)
    check('the vault route refuses a non-loopback request', state.status === 403, String(state.status))
  }
  {
    const { res, state } = fakeRes()
    await vaultRoute.handler(fakeReq({ url: ROUTES.vault, method: 'PUT', headers: { host: 'localhost:4074' } }), res)
    check('the vault route refuses an unsupported method', state.status === 405, String(state.status))
  }
  {
    const { res, state } = fakeRes()
    await vaultRoute.handler(fakeReq({
      url: ROUTES.vault,
      method: 'POST',
      headers: { host: 'localhost:4074', 'content-type': 'text/plain' },
      body: { action: 'enable' },
    }), res)
    check('the vault route refuses a non-JSON POST', state.status === 415, String(state.status))
  }
}

// ---------------------------------------------------------------------------
// Host default directory: store shape, validation and save-route plumbing
// ---------------------------------------------------------------------------
console.log('\n[host defaultDir]')

{
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { HostConfigStore } = await import(pathToFileURL(path.join(pluginRoot, 'src/hosts/store.js')).href)
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-routes-defaultdir-'))
  try {
    const store = new HostConfigStore(path.join(dir, 'dsh-ssh.json'))
    const base = { alias: 'box', host: '10.0.0.1', user: 'dev', auth: { kind: 'agent' } }
    const created = store.create({ ...base, defaultDir: '  /srv/app  ' })
    check('a host stores a trimmed defaultDir', created.defaultDir === '/srv/app', JSON.stringify(created))
    const kept = store.update('box', { user: 'ops' })
    check('an update that omits defaultDir keeps it', kept.defaultDir === '/srv/app', JSON.stringify(kept))
    const replaced = store.update('box', { defaultDir: '/data' })
    check('an explicit defaultDir replaces the saved one', replaced.defaultDir === '/data', JSON.stringify(replaced))
    const cleared = store.update('box', { defaultDir: '   ' })
    check('a blank defaultDir clears the field',
      cleared.defaultDir === undefined && !Object.hasOwn(cleared, 'defaultDir'), JSON.stringify(cleared))
    let relative = ''
    try { store.update('box', { defaultDir: 'srv/app' }) } catch (error) { relative = error.message }
    check('a relative defaultDir is refused', /absolute remote path/u.test(relative), relative)
    let control = ''
    try { store.update('box', { defaultDir: '/srv/app\nrm -rf /' }) } catch (error) { control = error.message }
    check('a defaultDir with a control character is refused', /control characters/u.test(control), control)
    check('...and the refused values left the stored entry alone',
      store.find('box')?.defaultDir === undefined, JSON.stringify(store.find('box')))
    let createdBad = ''
    try { store.create({ ...base, alias: 'bad', defaultDir: 'relative' }) } catch (error) { createdBad = error.message }
    check('a create with a relative defaultDir is refused', /absolute remote path/u.test(createdBad), createdBad)
    let createdControl = ''
    try { store.create({ ...base, alias: 'bad2', defaultDir: '/srv/\u0007x' }) } catch (error) { createdControl = error.message }
    check('a create with a control character is refused', /control characters/u.test(createdControl), createdControl)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

{
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { HostConfigStore } = await import(pathToFileURL(path.join(pluginRoot, 'src/hosts/store.js')).href)
  const { describeChain, parseJumpChain } = await import(pathToFileURL(path.join(pluginRoot, 'src/hosts/hosts.js')).href)
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-routes-defaultdir-save-'))
  try {
    const store = new HostConfigStore(path.join(dir, 'dsh-ssh.json'))
    const rowsOf = () => store.load().map(entry => ({
      alias: entry.alias,
      host: entry.host,
      port: entry.port,
      user: entry.user,
      auth: entry.auth?.kind ?? 'agent',
      keyReady: true,
      source: 'store',
      enabled: true,
      tags: entry.tags ?? [],
      agentForward: entry.agentForward === true,
      compress: entry.compress === true,
      ...(() => {
        const chain = parseJumpChain(entry.proxyJump)
        return chain.kind === 'chain' ? { jumpDescription: describeChain(chain) } : {}
      })(),
    }))
    const engine = {
      pool: new Map(),
      store: {
        entryStore: store,
        sshConfigAliases: () => [],
        entry: (alias) => store.find(alias),
        rows: rowsOf,
      },
      capabilities: new Map(),
      forget () {},
      assertNotDisabled () {},
      async acquire () { throw Object.assign(new Error('host unreachable'), { code: 'EHOSTUNREACH' }) },
      async withSftp () { throw Object.assign(new Error('no such file'), { code: 'FS_NOT_FOUND' }) },
    }
    const routes = makeRoutes({
      engine,
      router: { assertEnabled () {}, roots: new Set(['ssh://a/srv']) },
      forwards: { list: () => [], open: async () => ({}), close: () => false },
      shells,
      ctx: { get: () => undefined },
    })
    const saveRoute = routes.find(route => route.path === ROUTES.hostSave)
    const listRoute = routes.find(route => route.path === ROUTES.hosts)
    const post = async (body) => {
      const { res, state } = fakeRes()
      await saveRoute.handler(fakeReq({
        method: 'POST',
        headers: { host: 'localhost:4074', 'content-type': 'application/json' },
        body,
      }), res)
      return state
    }
    const base = { alias: 'box', host: '10.0.0.5', user: 'dev', auth: { kind: 'agent' } }
    const saved = await post({ ...base, defaultDir: ' /srv/app ' })
    check('the save route accepts a valid defaultDir',
      saved.status === 200 && store.find('box')?.defaultDir === '/srv/app', `${saved.status} ${saved.body}`)
    const updating = { ...base, originalAlias: 'box' }
    const rejected = await post({ ...updating, defaultDir: 'srv/app' })
    const rejectedBody = JSON.parse(rejected.body)
    check('the save route rejects a relative defaultDir with 400',
      rejected.status === 400, `${rejected.status} ${rejected.body}`)
    check('...and says why', /absolute remote path/u.test(rejectedBody.error ?? ''), rejected.body)
    check('...leaving the saved defaultDir untouched',
      store.find('box')?.defaultDir === '/srv/app', JSON.stringify(store.find('box')))
    const rejectedControl = await post({ ...updating, defaultDir: '/srv/app\nx' })
    check('the save route rejects a control character in defaultDir',
      rejectedControl.status === 400, `${rejectedControl.status} ${rejectedControl.body}`)
    // An older client that never sends the field must not clear it.
    const legacy = await post(updating)
    check('a save without the field keeps the stored defaultDir',
      legacy.status === 200 && store.find('box')?.defaultDir === '/srv/app',
      `${legacy.status} ${JSON.stringify(store.find('box'))}`)
    const cleared = await post({ ...updating, defaultDir: '' })
    check('an explicit empty defaultDir clears it through the route',
      cleared.status === 200 && store.find('box')?.defaultDir === undefined,
      `${cleared.status} ${JSON.stringify(store.find('box'))}`)
    await post({ ...updating, defaultDir: '/srv/app' })
    const { res: listRes, state: listState } = fakeRes()
    await listRoute.handler(fakeReq({ url: ROUTES.hosts, headers: { host: 'localhost:4074' } }), listRes)
    const listBody = JSON.parse(listState.body)
    check('GET /hosts carries the saved defaultDir for the editor and dialog',
      listState.status === 200 && listBody.hosts?.find(row => row.alias === 'box')?.defaultDir === '/srv/app',
      `${listState.status} ${listState.body}`)

    // Jump chain through the save route: canonical array, shared validation on
    // create and update, and a description for the host card.
    const chainBase = { alias: 'chainbox', host: '10.0.0.6', user: 'dev', auth: { kind: 'agent' } }
    const chainSaved = await post({ ...chainBase, proxyJump: ['  jumpA ', ' deploy@jumpB:2222 ', ''] })
    check('the save route stores a normalized proxyJump string array',
      chainSaved.status === 200 &&
        JSON.stringify(store.find('chainbox')?.proxyJump) === JSON.stringify(['jumpA', 'deploy@jumpB:2222']),
      `${chainSaved.status} ${JSON.stringify(store.find('chainbox'))}`)
    const chainList = fakeRes()
    await listRoute.handler(fakeReq({ url: ROUTES.hosts, headers: { host: 'localhost:4074' } }), chainList.res)
    const chainRow = JSON.parse(chainList.state.body).hosts?.find(row => row.alias === 'chainbox')
    check('GET /hosts carries proxyJump for the editor and a jumpDescription for the card',
      JSON.stringify(chainRow?.proxyJump) === JSON.stringify(['jumpA', 'deploy@jumpB:2222']) &&
        chainRow?.jumpDescription === 'via jumpA → deploy@jumpB:2222',
      JSON.stringify(chainRow))
    check('a direct host carries no jumpDescription',
      JSON.parse(chainList.state.body).hosts?.find(row => row.alias === 'box')?.jumpDescription === undefined,
      `${listState.status} ${chainList.state.body}`)

    for (const [label, hops, pattern] of [
      ['self-reference', ['chainbox'], /itself/u],
      ['duplicate', ['jumpA', 'jumpA:2222'], /twice/u],
      ['more than 8 hops', Array.from({ length: 9 }, (_, i) => `h${i}`), /8/u],
      ['none mixed into hops', ['jumpA', 'none'], /none/u],
      ['a malformed hop', ['jumpA:ssh'], /not a port number/u],
    ]) {
      const refused = await post({ ...chainBase, originalAlias: 'chainbox', proxyJump: hops })
      check(`the save route rejects ${label} with 400 naming the reason`,
        refused.status === 400 && pattern.test(JSON.parse(refused.body).error ?? ''),
        `${refused.status} ${refused.body}`)
    }
    const nonArray = await post({ ...chainBase, originalAlias: 'chainbox', proxyJump: 'jumpA' })
    check('a non-array proxyJump answers 400',
      nonArray.status === 400 && /array of strings/u.test(JSON.parse(nonArray.body).error ?? ''),
      `${nonArray.status} ${nonArray.body}`)
    check('a refused chain leaves the stored chain untouched',
      JSON.stringify(store.find('chainbox')?.proxyJump) === JSON.stringify(['jumpA', 'deploy@jumpB:2222']),
      JSON.stringify(store.find('chainbox')?.proxyJump))
    const kept = await post({ ...chainBase, originalAlias: 'chainbox' })
    check('an edit that omits proxyJump keeps the stored chain',
      kept.status === 200 &&
        JSON.stringify(store.find('chainbox')?.proxyJump) === JSON.stringify(['jumpA', 'deploy@jumpB:2222']),
      `${kept.status} ${JSON.stringify(store.find('chainbox')?.proxyJump)}`)
    const jumpCleared = await post({ ...chainBase, originalAlias: 'chainbox', proxyJump: ['none'] })
    check("['none'] clears the chain to an empty array",
      jumpCleared.status === 200 && JSON.stringify(store.find('chainbox')?.proxyJump) === '[]',
      `${jumpCleared.status} ${JSON.stringify(store.find('chainbox')?.proxyJump)}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log('\n[local-browse: read-only local directory listing for private-key picking]')
{
  const browseRoute = hostRoutes({ engine: {}, guard: () => true }).find(route => route.path === ROUTES.localBrowse)
  check('GET local-browse is registered on the hosts router', browseRoute !== undefined)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-local-browse-'))
  try {
    mkdirSync(path.join(dir, '.ssh'))
    writeFileSync(path.join(dir, '.ssh', 'id_ed25519'), 'test-key-material-not-read')
    writeFileSync(path.join(dir, 'readme.txt'), 'notes')

    const runGet = async (query) => {
      const { res, state } = fakeRes()
      await browseRoute.handler(fakeReq({ url: `${ROUTES.localBrowse}${query}` }), res)
      return { status: state.status, body: state.body === '' ? null : JSON.parse(state.body) }
    }

    const listed = await runGet(`?path=${encodeURIComponent(dir)}`)
    check('listing a local directory returns 200 with dot-directories and files carrying full paths',
      listed.status === 200 && listed.body.ok === true && listed.body.path === dir &&
        listed.body.entries.some(row => row.name === '.ssh' && row.directory === true && row.path === path.join(dir, '.ssh')) &&
        listed.body.entries.some(row => row.name === 'readme.txt' && row.directory === false && row.path === path.join(dir, 'readme.txt')),
      JSON.stringify(listed))

    const fileTarget = await runGet(`?path=${encodeURIComponent(path.join(dir, '.ssh', 'id_ed25519'))}`)
    check('passing a key FILE path opens its containing directory and lists the key',
      fileTarget.status === 200 && fileTarget.body.path === path.join(dir, '.ssh') &&
        fileTarget.body.entries.some(row => row.name === 'id_ed25519' && row.directory === false),
      JSON.stringify(fileTarget))

    const homeTarget = await runGet(`?path=${encodeURIComponent('~')}`)
    check('~ expands to the machine home directory',
      homeTarget.status === 200 && homeTarget.body.path === os.homedir(), JSON.stringify(homeTarget.body?.path))

    const relative = await runGet(`?path=${encodeURIComponent('relative/path')}`)
    check('a non-absolute local path is refused with 400', relative.status === 400 && typeof relative.body.error === 'string',
      `${relative.status} ${JSON.stringify(relative.body)}`)

    let guarded = false
    const gated = hostRoutes({ engine: {}, guard: () => { guarded = true; return false } }).find(route => route.path === ROUTES.localBrowse)
    const { res: gateRes, state: gateState } = fakeRes()
    await gated.handler(fakeReq({ url: ROUTES.localBrowse }), gateRes)
    check('the local-browse handler calls the access guard first and writes nothing when it refuses',
      guarded === true && gateState.status === undefined && gateState.body === '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
