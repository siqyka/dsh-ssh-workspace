/**
 * FX/13 stage-one latency budgets, driven against the in-memory SFTP double.
 *
 * The point of every assertion here is a round trip that no longer happens:
 * a directory listing that does not stat the same path twice, a file read
 * that does not ask the server for metadata it already has, a 2 MiB first
 * page read through the read window, and a probe + body pair that shares one
 * read fence. The same suite also pins the behaviour that must not change:
 * symlink lstat/stat isolation, the write baseline, and page-one text semantics.
 *
 * Run: node tests/fs/open-latency-smoke.mjs
 */

import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createHost } from '../support/plugin-host.mjs'
import { createFakeSftp, fakeSftpEngine } from '../support/fake-sftp.mjs'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${String(detail)}`}`)
  }
}

console.log('\n=== open latency smoke ===\n')

const coreRoot = process.env.DSH_CORE_ROOT
if (!coreRoot) {
  console.log('  SKIP  DSH_CORE_ROOT is not set (needs @deepseek-ai/dsh-fs)')
  console.log(`\n=== ${passed} passed, ${failures} failed, 1 suite skipped ===`)
  process.exit(failures === 0 ? 0 : 1)
}
process.env.DSH_PEER_ROOT = [coreRoot, process.env.DSH_PEER_ROOT].filter(Boolean).join(path.delimiter)

const { RemoteFileSystem } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'fs', 'remote-fs.js')).href)
const { installWorkspaceFilesBridge } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'fs', 'workspace-files.js')).href)
const { makeRoutes, ROUTES } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'routes', 'routes.js')).href)

const ALIAS = 'box'
const ROOT = 'ssh://box/srv/app'
const inside = (relative) => `${ROOT}/${relative}`
const targetOf = (relative) => ({ targetKey: inside(relative), displayPath: inside(relative) })
const signal = new AbortController().signal

class FakeWorkspaceFiles {
  constructor (maxBytes = 2 * 1024 * 1024) {
    this.config = {
      maxBytes,
      maxFileBytes: 32 * 1024 * 1024,
      maxLines: 5000,
      maxEntries: 2000,
      search: { maxResults: 50, maxEntries: 100, timeoutMs: 5000 },
    }
  }

  list () { return Promise.reject(new Error('the remote bridge should not delegate this list')) }
  stat () { return Promise.reject(new Error('the remote bridge should not delegate this stat')) }
  read () { return Promise.reject(new Error('the remote bridge should not delegate this read')) }
  readBytes () { return Promise.reject(new Error('the remote bridge should not delegate this readBytes')) }
  changes () { throw new Error('the remote bridge should not delegate changes') }
  search () { return Promise.reject(new Error('the remote bridge should not delegate this search')) }
}

function makeScope (roots = [ROOT]) {
  return { sessionId: 's-rw', roots: roots.map(rootDir => ({ host: { kind: 'local' }, rootDir })) }
}

/**
 * A fake SFTP channel whose selected callbacks can be delayed, plus the
 * counters the round-trip budgets need. `readRounds` counts how many
 * disjoint waves of concurrent `read` calls were issued.
 */
function wrappedSftp (sftp, { delayMs = 0 } = {}) {
  const stats = { reads: 0, readRounds: 0, activeReads: 0 }
  const delayed = new Set(['stat', 'lstat', 'readdir', 'realpath', 'read'])
  const proxy = new Proxy(sftp, {
    get (target, property) {
      if (typeof property !== 'string') return target[property]
      const value = target[property]
      if (typeof value !== 'function') return value
      if (property === 'read') {
        return (handle, buffer, offset, length, position, callback) => {
          stats.reads += 1
          if (stats.activeReads === 0) stats.readRounds += 1
          stats.activeReads += 1
          const answer = (error, bytes, buf) => {
            stats.activeReads -= 1
            callback(error, bytes, buf)
          }
          const run = () => value.call(target, handle, buffer, offset, length, position, answer)
          if (delayMs > 0) setTimeout(run, delayMs)
          else run()
        }
      }
      if (delayMs > 0 && delayed.has(property)) {
        return (...args) => {
          const callback = args.pop()
          setTimeout(() => value.call(target, ...args, callback), delayMs)
        }
      }
      return (...args) => value.call(target, ...args)
    },
  })
  return { sftp: proxy, stats }
}

function makeRouter (options = {}) {
  const double = createFakeSftp({
    files: options.files ?? {},
    dirs: ['/srv', '/srv/app', ...(options.dirs ?? [])],
    links: options.links ?? [],
  })
  const { sftp, stats } = wrappedSftp(double.sftp, { delayMs: options.delayMs ?? 0 })
  const base = fakeSftpEngine(sftp)
  const engine = {
    ...base,
    async acquire (alias) {
      return { alias, idleAt: Date.now(), inFlight: 0 }
    },
    async streamChannel () {
      return sftp
    },
  }
  const router = new RemoteFileSystem({ engine })
  router.addRoot(ALIAS, '/srv/app')
  return { router, engine, tree: double.tree, stats }
}

function installService (router, maxBytes) {
  const service = new FakeWorkspaceFiles(maxBytes)
  installWorkspaceFilesBridge(
    { get: (name) => name === 'workspaceFiles' ? service : router },
    { fs: router },
  )
  return service
}

function fakeRes () {
  const state = { status: undefined, body: '', headers: {} }
  const res = {
    get headersSent () { return state.status !== undefined },
    writeHead (status, headers) { state.status = status; state.headers = headers ?? {}; return res },
    write (chunk) { state.body += String(chunk); return true },
    end (chunk) { if (chunk !== undefined) state.body += String(chunk); return res },
    on () {},
  }
  return { res, state }
}

function makeRouteHarness (router, engine) {
  const sessions = [
    { id: 's-rw', header: { cwd: ROOT }, mode: 'workspace-write' },
  ]
  const ctx = createHost({
    services: {
      sessions: {
        get: id => sessions.find(entry => entry.id === id),
        list: () => sessions,
      },
      sandboxPolicy: {
        resolve: ({ session }) => ({
          mode: session?.mode ?? 'workspace-write',
          workspaceRoot: session?.header?.cwd ?? '/fallback',
        }),
      },
    },
  }).ctx
  return makeRoutes({ engine, router, ctx, allowLan: false, allowedHosts: [] })
}

async function getRoute (routes, routePath, params) {
  const route = routes.find(entry => entry.path === routePath)
  if (route === undefined) throw new Error(`no route ${routePath}`)
  const query = Object.entries(params)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&')
  const url = `${routePath}?${query}`
  const { res, state } = fakeRes()
  await route.handler({
    method: 'GET',
    url,
    headers: { host: 'localhost:13333' },
    socket: { remoteAddress: '127.0.0.1', localPort: 13333 },
    on () {},
  }, res)
  let json
  try { json = JSON.parse(state.body) } catch { json = undefined }
  return { ...state, json }
}

async function rejectCode (operation) {
  try {
    await operation()
    return undefined
  } catch (error) {
    return error?.code ?? `threw: ${error?.message}`
  }
}

// ---------------------------------------------------------------------------
// 1. Directory listing: cold ≤ 2 metadata/readdir requests, warm 0 stat/lstat.
// ---------------------------------------------------------------------------
{
  const { router, tree } = makeRouter({
    files: { '/srv/app/a.txt': 'a\n', '/srv/app/sub/b.txt': 'b\n' },
  })
  const service = installService(router)
  const scope = makeScope()

  tree.reset()
  const cold = await service.list(scope, { path: ROOT }, signal)
  const metadata = tree.calls.filter(call => call.method === 'stat' || call.method === 'lstat' || call.method === 'readdir')
  check('cold directory list issues at most two metadata/readdir requests', metadata.length <= 2,
    tree.calls.map(call => call.method).join(','))
  check('cold directory list returns the files and directories',
    cold.entries.some(entry => entry.name === 'a.txt' && entry.type === 'file') &&
      cold.entries.some(entry => entry.name === 'sub' && entry.type === 'directory'),
    JSON.stringify(cold.entries))

  tree.reset()
  const warm = await service.list(scope, { path: ROOT }, signal)
  const warmMeta = tree.calls.filter(call => call.method === 'stat' || call.method === 'lstat')
  check('re-listing within the metadata TTL issues no stat/lstat', warmMeta.length === 0,
    tree.calls.map(call => call.method).join(','))
  check('re-listing within the metadata TTL issues no readdir either',
    !tree.calls.some(call => call.method === 'readdir'),
    tree.calls.map(call => call.method).join(','))
  check('warm directory list still returns the same entries', warm.entries.length === cold.entries.length)
}

// ---------------------------------------------------------------------------
// 2. locateRemoteFile cold ≤ 1 metadata read; following streamText adds no
//    uncached stat and one exact read (no trailing EOF read).
// ---------------------------------------------------------------------------
{
  const { router, tree } = makeRouter({ files: { '/srv/app/notes.md': '0123456789' } })
  const service = installService(router)
  const scope = makeScope()

  tree.reset()
  const info = await service.stat(scope, { path: inside('notes.md') }, signal)
  const metadata = tree.calls.filter(call => call.method === 'stat' || call.method === 'lstat')
  check('locateRemoteFile issues at most one stat/lstat', metadata.length <= 1,
    tree.calls.map(call => call.method).join(','))
  check('locateRemoteFile reports the file size', info.bytes === 10, JSON.stringify(info))

  tree.reset()
  let streamed = ''
  for await (const chunk of await router.streamText(targetOf('notes.md'), signal)) streamed += chunk
  const extraMeta = tree.calls.filter(call => call.method === 'stat' || call.method === 'lstat')
  const reads = tree.calls.filter(call => call.method === 'read')
  check('streamText after locateRemoteFile issues no extra uncached stat/lstat', extraMeta.length === 0,
    tree.calls.map(call => call.method).join(','))
  check('streamText for a known 10-byte file issues exactly one read (no trailing empty read)',
    reads.length === 1 && streamed === '0123456789', `reads=${reads.length} text=${JSON.stringify(streamed)}`)
}

// ---------------------------------------------------------------------------
// 3. readBytes on a known 10 KiB file sends one sftp.read request.
// ---------------------------------------------------------------------------
{
  const content = 'x'.repeat(10 * 1024)
  const { router, tree } = makeRouter({ files: { '/srv/app/ten.txt': content } })
  tree.reset()
  const data = await router.readBytes(targetOf('ten.txt'), signal)
  const reads = tree.calls.filter(call => call.method === 'read')
  check('readBytes for a 10 KiB file issues exactly one sftp.read',
    reads.length === 1 && data.length === content.length, `reads=${reads.length} bytes=${data.length}`)
}

// ---------------------------------------------------------------------------
// 4. 2 MiB workspace read first page: one read window, ≤ 3 READ rounds.
// ---------------------------------------------------------------------------
{
  const size = 2 * 1024 * 1024
  const { router, tree, stats } = makeRouter({
    files: { '/srv/app/big.txt': 'a'.repeat(size) },
    delayMs: 2,
  })
  const service = installService(router, size)
  const scope = makeScope()
  tree.reset()
  const page = await service.read(scope, { path: inside('big.txt') }, undefined, signal)
  check('2 MiB first page returns the whole text as one line',
    page.lines === 1 && page.eof === true && page.text.length === size,
    `lines=${page.lines} eof=${page.eof} chars=${page.text?.length}`)
  check('2 MiB first page READ batches stay at or below three rounds',
    stats.readRounds > 0 && stats.readRounds <= 3,
    `rounds=${stats.readRounds} reads=${stats.reads}`)
}

// ---------------------------------------------------------------------------
// 5. Concurrent probe=1 + body share one read fence; an escaping symlink is
//    still refused by the route.
// ---------------------------------------------------------------------------
{
  const { router, engine, tree } = makeRouter({
    files: { '/srv/app/note.txt': 'hello\n' },
    delayMs: 5,
  })
  const routes = makeRouteHarness(router, engine)
  tree.reset()
  const [probe, body] = await Promise.all([
    getRoute(routes, ROUTES.readText, { sessionId: 's-rw', path: inside('note.txt'), probe: '1' }),
    getRoute(routes, ROUTES.readText, { sessionId: 's-rw', path: inside('note.txt') }),
  ])
  check('concurrent probe and body both succeed',
    probe.status === 200 && probe.json?.ok === true && body.status === 200 && body.json?.text === 'hello\n',
    `probe=${probe.status} body=${body.status} bodyText=${JSON.stringify(body.json?.text)}`)
  const fenceCalls = tree.calls.filter(call => call.method === 'lstat' || call.method === 'realpath')
  check('concurrent probe + body share the read fence (≤ 3 lstat/realpath requests)',
    fenceCalls.length > 0 && fenceCalls.length <= 3,
    tree.calls.map(call => call.method).join(','))
}
{
  const { router, engine } = makeRouter({
    files: { '/outside/secret.txt': 'secret\n' },
    links: [['/srv/app/escape.txt', '/outside/secret.txt']],
  })
  const routes = makeRouteHarness(router, engine)
  const refused = await getRoute(routes, ROUTES.readText, { sessionId: 's-rw', path: inside('escape.txt') })
  check('a read through an escaping symlink is refused with FS_OUTSIDE_WORKSPACE',
    refused.status === 403 && refused.json?.code === 'FS_OUTSIDE_WORKSPACE',
    `${refused.status} ${refused.body}`)
}

// ---------------------------------------------------------------------------
// 6. Symlink lstat/stat cache isolation: link-to-dir, broken link, link-to-file.
// ---------------------------------------------------------------------------
async function symlinkTypes (statFirst) {
  const { router } = makeRouter({
    files: { '/srv/app/file.txt': 'file\n' },
    dirs: ['/srv/app/dir'],
    links: [
      ['/srv/app/linkdir', '/srv/app/dir'],
      ['/srv/app/bad', '/srv/app/missing'],
      ['/srv/app/linkfile', '/srv/app/file.txt'],
    ],
  })
  const pairs = []
  for (const name of ['linkdir', 'bad', 'linkfile']) {
    if (statFirst) {
      const stat = await router.stat(targetOf(name), signal)
      const lstat = await router.lstat(inside(name), undefined, signal)
      pairs.push([name, stat?.type, lstat?.type])
    } else {
      const lstat = await router.lstat(inside(name), undefined, signal)
      const stat = await router.stat(targetOf(name), signal)
      pairs.push([name, stat?.type, lstat?.type])
    }
  }
  return pairs
}
for (const statFirst of [false, true]) {
  const order = statFirst ? 'stat-first' : 'lstat-first'
  const pairs = await symlinkTypes(statFirst)
  check(`${order}: lstat reports all three links as symlinks`,
    pairs.every(([, , lstatType]) => lstatType === 'symlink'), JSON.stringify(pairs))
  const byName = new Map(pairs.map(([name, statType]) => [name, statType]))
  check(`${order}: stat follows linkdir to a directory`, byName.get('linkdir') === 'directory', JSON.stringify(pairs))
  check(`${order}: stat follows linkfile to a file`, byName.get('linkfile') === 'file', JSON.stringify(pairs))
  check(`${order}: stat reports a broken link as absent`, byName.get('bad') === undefined, JSON.stringify(pairs))
}

// ---------------------------------------------------------------------------
// 7. Write baselines read the whole grown file, not the cached stat size.
// ---------------------------------------------------------------------------
{
  const { router, tree } = makeRouter({ files: { '/srv/app/w.txt': '0123456789' } })
  const target = targetOf('w.txt')
  await router.readText(target, signal)
  tree.write('/srv/app/w.txt', '0123456789abcdefghij')
  const outcome = await router.writeText(target, 'new\n', undefined, undefined,
    { mode: 'workspace-write', workspaceRoot: ROOT })
  check('writeText baseline keeps the full externally grown text',
    outcome.before === '0123456789abcdefghij', JSON.stringify(outcome.before))
  check('writeText still writes the requested content', tree.read('/srv/app/w.txt') === 'new\n')
}

// ---------------------------------------------------------------------------
// 8. Page-one fast path matches the streaming cutter and keeps its refusals.
// ---------------------------------------------------------------------------
{
  const fixtures = [
    { name: 'CRLF page', content: 'one\r\ntwo\r\nthree\r\n', range: { offset: 1, limit: 2 } },
    { name: 'LF page', content: 'one\ntwo\nthree\n', range: { offset: 1, limit: 2 } },
    { name: 'no trailing newline', content: 'one\ntwo\nthree', range: { offset: 2, limit: 2 } },
  ]
  for (const fixture of fixtures) {
    const size = Buffer.byteLength(fixture.content, 'utf8')
    const fast = makeRouter({ files: { '/srv/app/f.txt': fixture.content } })
    const streaming = makeRouter({ files: { '/srv/app/f.txt': fixture.content } })
    const fastService = installService(fast.router, size + 1024)
    const streamService = installService(streaming.router, size - 1)
    const scope = makeScope()
    const a = await fastService.read(scope, { path: inside('f.txt') }, fixture.range, signal)
    const b = await streamService.read(scope, { path: inside('f.txt') }, fixture.range, signal)
    check(`page-one fast path matches the streaming cutter (${fixture.name})`,
      a.text === b.text && a.lines === b.lines && a.eof === b.eof,
      `fast=${JSON.stringify(a)} stream=${JSON.stringify(b)}`)
  }

  const empty = makeRouter({ files: { '/srv/app/empty.txt': '' } })
  const emptyService = installService(empty.router, 1024)
  const emptyPage = await emptyService.read(makeScope(), { path: inside('empty.txt') }, undefined, signal)
  check('page-one fast path handles an empty file',
    emptyPage.text === '' && emptyPage.lines === 0 && emptyPage.eof === true,
    JSON.stringify(emptyPage))

  const bad = makeRouter({
    files: {
      '/srv/app/latin.txt': Buffer.from([0xFF, 0xFF, 0x2E]),
      '/srv/app/nul.txt': Buffer.from('a\0b'),
    },
  })
  const badService = installService(bad.router, 1024)
  const scope = makeScope()
  check('page-one fast path refuses invalid UTF-8 as not-text',
    await rejectCode(() => badService.read(scope, { path: inside('latin.txt') }, undefined, signal)) === 'workspace-file/not-text')
  check('page-one fast path refuses NUL bytes as not-text',
    await rejectCode(() => badService.read(scope, { path: inside('nul.txt') }, undefined, signal)) === 'workspace-file/not-text')

  const hugeLine = makeRouter({ files: { '/srv/app/wide.txt': 'x'.repeat(64) } })
  const hugeService = installService(hugeLine.router, 16)
  check('a single line larger than maxBytes still reports too-large',
    await rejectCode(() => hugeService.read(scope, { path: inside('wide.txt') }, { offset: 1, limit: 1 }, signal)) === 'workspace-file/too-large')
}

// ---------------------------------------------------------------------------
// 9. invalidateRemote drops the read-fence proof so a new escape is refused.
// ---------------------------------------------------------------------------
{
  const { router, engine, tree } = makeRouter({
    files: { '/srv/app/move.txt': 'inside\n', '/outside/secret.txt': 'secret\n' },
  })
  const routes = makeRouteHarness(router, engine)
  const first = await getRoute(routes, ROUTES.readText, { sessionId: 's-rw', path: inside('move.txt') })
  check('ordinary read succeeds before the path is replaced by an escaping link',
    first.status === 200 && first.json?.text === 'inside\n', first.body)
  tree.link('/srv/app/move.txt', '/outside/secret.txt')
  router.invalidateRemote(ALIAS, '/srv/app/move.txt')
  const second = await getRoute(routes, ROUTES.readText, { sessionId: 's-rw', path: inside('move.txt') })
  check('invalidateRemote clears the read-fence proof and refuses the new escape',
    second.status === 403 && second.json?.code === 'FS_OUTSIDE_WORKSPACE',
    `${second.status} ${second.body}`)
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
