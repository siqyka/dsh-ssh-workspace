/**
 * Bridge tests for `ctx.workspaceFiles` (`src/fs/workspace-files.js`).
 *
 * Pure in-memory fakes only: no `@deepseek-ai/*` import, no network, no real SSH,
 * so the suite runs identically on a bare checkout and a real-peer tree.
 *
 * Run: node tests/fs/workspace-files-bridge-smoke.mjs
 */

import assert from 'node:assert/strict'
import { installWorkspaceFilesBridge, uninstallWorkspaceFilesBridge } from '../../src/fs/workspace-files.js'

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${String(detail)}`}`)
  }
}

async function rejectsCode (fn, code) {
  try {
    await fn()
    return { ok: false, detail: 'resolved instead of rejecting' }
  } catch (error) {
    if (error?.code !== code) return { ok: false, detail: `code=${String(error?.code)} message=${String(error?.message)}` }
    if (error?.isDSHRemoteError !== true) return { ok: false, detail: 'missing isDSHRemoteError structural marker' }
    if (typeof error?.details !== 'object' || error.details === null) return { ok: false, detail: 'missing details object' }
    return { ok: true }
  }
}

class FakeWorkspaceFiles {
  constructor () {
    this.config = { maxBytes: 64, maxFileBytes: 128, maxLines: 10, maxEntries: 50 }
    this.delegated = []
  }

  list (scope, location, signal) {
    this.delegated.push(['list', scope, location, signal, this])
    return { delegated: 'list' }
  }

  stat (scope, location, signal) {
    this.delegated.push(['stat', scope, location, signal, this])
    return { delegated: 'stat' }
  }

  read (scope, location, range, signal) {
    this.delegated.push(['read', scope, location, range, signal, this])
    return { delegated: 'read' }
  }

  readBytes (scope, location, options, signal) {
    this.delegated.push(['readBytes', scope, location, options, signal, this])
    return { delegated: 'readBytes' }
  }

  async * changes (scope, location, signal) {
    this.delegated.push(['changes', scope, location, signal, this])
    yield { kind: 'ready' }
  }
}

function makeFakeFs (initialFiles = {}) {
  const nodes = new Map()
  for (const [path, spec] of Object.entries(initialFiles)) {
    const type = spec.type ?? (typeof spec === 'string' || spec.bytes !== undefined || spec.text !== undefined ? 'file' : 'directory')
    const text = typeof spec === 'string' ? spec : (spec.text ?? '')
    const bytes = typeof spec === 'string' ? Buffer.from(spec, 'utf8') : (spec.bytes ?? Buffer.from(text, 'utf8'))
    nodes.set(path, { type, text, bytes, size: type === 'file' ? (spec.size ?? bytes.length) : undefined, ...(spec.resolveTo ? { resolveTo: spec.resolveTo } : {}) })
  }
  const watchers = new Map()
  let unwatchCalls = 0
  const listDirCalls = []
  const fs = {
    nodes,
    watchers,
    listDirCalls,
    get unwatchCalls () { return unwatchCalls },
    setWatchResult (fn) { fs.watchImpl = fn },
    async lstat (path) {
      const node = nodes.get(path)
      if (node === undefined) return undefined
      return { version: `v-${node.bytes.length}`, type: node.type, size: node.size }
    },
    async resolve (path) {
      const node = nodes.get(path)
      return { targetKey: path, displayPath: node?.resolveTo ?? path }
    },
    async stat (target) {
      const key = typeof target === 'string' ? target : (target.targetKey ?? target.displayPath)
      const node = nodes.get(key)
      if (node === undefined) return undefined
      return { version: `v-${node.bytes.length}`, type: node.type, size: node.size }
    },
    async listDir (target) {
      const dir = target.targetKey ?? target.displayPath
      listDirCalls.push(dir)
      const prefix = dir === '/' ? '/' : `${dir}/`
      const names = []
      for (const key of nodes.keys()) {
        if (!key.startsWith(prefix) || key === dir) continue
        const rest = key.slice(prefix.length)
        if (rest === '' || rest.includes('/')) continue
        names.push(key)
      }
      return Promise.all(names.sort().map(async (key) => {
        const node = nodes.get(key)
        const name = key.slice(prefix.length)
        const item = { name, type: node.type, target: { targetKey: key, displayPath: key } }
        if (node.type === 'file') item.size = node.size
        return item
      }))
    },
    async * streamText (target) {
      const key = target.targetKey ?? target.displayPath
      const node = nodes.get(key)
      const text = node?.text ?? ''
      // Emit 5-char chunks so newlines split across chunk boundaries in tests.
      for (let i = 0; i < text.length; i += 5) yield text.slice(i, i + 5)
    },
    async readByteRange (target, window) {
      const key = target.targetKey ?? target.displayPath
      const node = nodes.get(key)
      const bytes = node?.bytes ?? Buffer.alloc(0)
      return bytes.subarray(window.offset, window.offset + window.length)
    },
    async readBytes (target, signal, maxBytes) {
      const key = target.targetKey ?? target.displayPath
      const node = nodes.get(key)
      const bytes = node?.bytes ?? Buffer.alloc(0)
      if (bytes.length > maxBytes) {
        const error = new Error('too large')
        error.code = 'FS_TOO_LARGE'
        throw error
      }
      return bytes
    },
    async watch (target, cb, signal) {
      const key = target.targetKey ?? target.displayPath
      if (fs.watchImpl !== undefined) return fs.watchImpl(target, cb, signal)
      watchers.set(key, cb)
      return async () => { unwatchCalls += 1; watchers.delete(key) }
    },
  }
  return fs
}

function makeScope (roots = ['ssh://box/srv/app']) {
  return { sessionId: 's1', roots: roots.map(rootDir => ({ host: { kind: 'local' }, rootDir })) }
}

console.log('\n=== workspace-files bridge smoke ===')

console.log('\n[1] non-ssh:// locations pass straight through to the original methods')
{
  const fakeFs = makeFakeFs({ 'ssh://box/srv/app': { type: 'directory' } })
  const service = new FakeWorkspaceFiles()
  const ctx = { get: (name) => name === 'workspaceFiles' ? service : fakeFs }
  const handle = installWorkspaceFilesBridge(ctx, { fs: fakeFs })
  check('install returns the service instance', handle === service)
  check('install is idempotent', installWorkspaceFilesBridge(ctx, { fs: fakeFs }) === service)
  check('method arities match the Host signatures', service.list.length === 3 && service.stat.length === 3 && service.read.length === 4 && service.readBytes.length === 4 && service.changes.length === 3)

  const scope = makeScope()
  const signal = new AbortController().signal
  const calls = [
    await service.list(scope, { path: '/local/dir' }, signal),
    await service.stat(scope, { path: 'C:\\local\\a.ts' }, signal),
    await service.read(scope, { path: '/local/a.ts' }, { offset: 3 }, signal),
    await service.readBytes(scope, { path: '/local/a.bin' }, undefined, signal),
  ]
  check('all four call methods return the original result untouched',
    calls.every((r, i) => r.delegated === ['list', 'stat', 'read', 'readBytes'][i]), JSON.stringify(calls))
  check('original methods ran on the service receiver and got the exact args',
    service.delegated.length === 4 && service.delegated.every(entry => entry.at(-1) === service), JSON.stringify(service.delegated.length))
  check('non-remote readBytes forwards undefined options untouched', service.delegated[3][3] === undefined)

  const frames = []
  for await (const frame of service.changes(scope, { path: '/local/dir' }, signal)) frames.push(frame)
  check('non-remote changes yields the original generator frames', frames.length === 1 && frames[0].kind === 'ready')
  check('original changes recorded one delegation', service.delegated.filter(e => e[0] === 'changes').length === 1)

  uninstallWorkspaceFilesBridge(service)
  uninstallWorkspaceFilesBridge(service)
  check('uninstall removes every own method property', ['list', 'stat', 'read', 'readBytes', 'changes'].every(n => Object.getOwnPropertyDescriptor(service, n) === undefined))
  const afterUninstall = await service.list(scope, { path: '/local/x' }, signal)
  check('after uninstall prototype list still runs', afterUninstall.delegated === 'list')
  uninstallWorkspaceFilesBridge(undefined)
  check('uninstall of undefined is a no-op', true)
}

console.log('\n[2] remote authorization refuses paths outside Session remote roots')
{
  const fakeFs = makeFakeFs({
    'ssh://box/srv/app': { type: 'directory' },
    'ssh://box/srv/app/a.txt': 'hello',
    'ssh://box/srv/app-evil/x.txt': 'evil',
    'ssh://box/etc/passwd': 'root',
    'ssh://other/srv/other': { type: 'directory' },
  })
  const service = new FakeWorkspaceFiles()
  installWorkspaceFilesBridge({ get: (n) => n === 'workspaceFiles' ? service : fakeFs }, { fs: fakeFs })
  const scope = makeScope(['ssh://box/srv/app', 'ssh://other/srv/other'])

  check('path outside root is refused with outside-workspace',
    (await rejectsCode(() => service.stat(scope, { path: 'ssh://box/etc/passwd' }, new AbortController().signal), 'workspace-file/outside-workspace')).ok)
  check('string-prefix sibling is NOT accepted as inside root',
    (await rejectsCode(() => service.stat(scope, { path: 'ssh://box/srv/app-evil/x.txt' }, new AbortController().signal), 'workspace-file/outside-workspace')).ok)
  check('cross-alias path is refused',
    (await rejectsCode(() => service.stat(scope, { path: 'ssh://box/srv/other' }, new AbortController().signal), 'workspace-file/outside-workspace')).ok)
  check('empty hostId is bad-request',
    (await rejectsCode(() => service.stat(scope, { path: 'ssh://box/srv/app/a.txt', hostId: '' }), 'gateway/bad-request')).ok)
  check('non-local hostId on ssh:// location is host-not-authorized',
    (await rejectsCode(() => service.stat(scope, { path: 'ssh://box/srv/app/a.txt', hostId: 'exec-7' }), 'workspace-file/host-not-authorized')).ok)
  check('malformed ssh:// path is bad-request',
    (await rejectsCode(() => service.stat(scope, { path: 'ssh://' }), 'gateway/bad-request')).ok)

  const st = await service.stat(scope, { path: 'ssh://box/srv/app/a.txt' }, new AbortController().signal)
  check('exact root boundary and children inside root are allowed', st.bytes === 5 && st.absolutePath === 'ssh://box/srv/app/a.txt')
  uninstallWorkspaceFilesBridge(service)
}

console.log('\n[3] list: schema-clean types, relative path, symlink resolution, cap, errors')
{
  const fakeFs = makeFakeFs({
    'ssh://box/srv/app': { type: 'directory' },
    'ssh://box/srv/app/a.txt': 'hello',
    'ssh://box/srv/app/src': { type: 'directory' },
    'ssh://box/srv/app/src/index.ts': 'export {}',
    'ssh://box/srv/app/dirlink': { type: 'symlink', resolveTo: 'ssh://box/srv/app/src' },
    'ssh://box/srv/app/filelink': { type: 'symlink', resolveTo: 'ssh://box/srv/app/a.txt' },
    'ssh://box/srv/app/broken': { type: 'symlink', resolveTo: 'ssh://box/srv/app/missing' },
    'ssh://box/srv/app/pipe': { type: 'fifo' },
    'ssh://box/srv/app/file': 'x',
  })
  // Symlink targets for stat(child.target) live under `resolveTo`; route stat by resolveTo.
  const baseStat = fakeFs.stat.bind(fakeFs)
  fakeFs.stat = async (target) => {
    const key = target.targetKey ?? target.displayPath
    const node = fakeFs.nodes.get(key)
    return baseStat(node?.resolveTo ?? key)
  }
  const service = new FakeWorkspaceFiles()
  installWorkspaceFilesBridge({ get: (n) => n === 'workspaceFiles' ? service : fakeFs }, { fs: fakeFs })
  const scope = makeScope()

  const root = await service.list(scope, { path: 'ssh://box/srv/app' }, new AbortController().signal)
  const byName = Object.fromEntries(root.entries.map(e => [e.name, e]))
  check('root list reports path="" and no truncated flag when under cap', root.path === '' && root.truncated === false)
  check('regular file entry keeps size and file type', byName['a.txt']?.type === 'file' && byName['a.txt']?.size === 5)
  check('directory entry has type directory without size', byName.src?.type === 'directory' && !('size' in byName.src))
  check('symlink to directory reports destination type directory', byName.dirlink?.type === 'directory')
  check('symlink to file reports destination type file', byName.filelink?.type === 'file')
  check('broken symlink and unknown special file report other', byName.broken?.type === 'other' && byName.pipe?.type === 'other')
  check('every entry type is in the Host zod enum (never "symlink")',
    root.entries.every(e => e.type === 'file' || e.type === 'directory' || e.type === 'other'))

  const nested = await service.list(scope, { path: 'ssh://box/srv/app/ssh://box/srv/app/src' }, new AbortController().signal)
  check('nested ssh:// spelling produced by host path joining unfolds to real subdir',
    nested.path === 'src' && nested.entries.length === 1 && nested.entries[0].name === 'index.ts')

  service.config.maxEntries = 2
  const capped = await service.list(scope, { path: 'ssh://box/srv/app' }, new AbortController().signal)
  check('maxEntries cap slices entries and sets truncated', capped.entries.length === 2 && capped.truncated === true)
  service.config.maxEntries = 50

  check('missing directory reports workspace-file/not-found',
    (await rejectsCode(() => service.list(scope, { path: 'ssh://box/srv/app/nope' }), 'workspace-file/not-found')).ok)
  check('file passed to list reports workspace-file/not-directory',
    (await rejectsCode(() => service.list(scope, { path: 'ssh://box/srv/app/file' }), 'workspace-file/not-directory')).ok)
  check('symlink resolving to file passed to list reports not-directory',
    (await rejectsCode(() => service.list(scope, { path: 'ssh://box/srv/app/filelink' }), 'workspace-file/not-directory')).ok)
  uninstallWorkspaceFilesBridge(service)
}

console.log('\n[4] stat/read/readBytes: errors, paging, byte windows and baseFile')
{
  const longText = Array.from({ length: 8 }, (_, i) => `line-${i + 1}`).join('\n')
  const fakeFs = makeFakeFs({
    'ssh://box/srv/app': { type: 'directory' },
    'ssh://box/srv/app/a.txt': `${longText}\n`,
    'ssh://box/srv/app/sub': { type: 'directory' },
    'ssh://box/srv/app/sub/b.txt': 'abcdef',
    'ssh://box/srv/app/sub/a.txt': 'xyz',
    'ssh://box/srv/app/nul.txt': { type: 'file', text: 'a\0b', bytes: Buffer.from('a\0b') },
    'ssh://box/srv/app/bin': { type: 'symlink', resolveTo: 'ssh://box/srv/app/a.txt' },
  })
  const service = new FakeWorkspaceFiles()
  installWorkspaceFilesBridge({ get: (n) => n === 'workspaceFiles' ? service : fakeFs }, { fs: fakeFs })
  const scope = makeScope()

  const full = await service.read(scope, { path: 'ssh://box/srv/app/a.txt' }, undefined, new AbortController().signal)
  check('read defaults to offset 1 and joins lines without trailing newline',
    full.offset === 1 && full.lines === 8 && full.eof === true && full.text === longText)
  const slice = await service.read(scope, { path: 'ssh://box/srv/app/a.txt' }, { offset: 2, limit: 1 }, new AbortController().signal)
  check('read slices offset 2 limit 1 with eof=false', slice.offset === 2 && slice.text === 'line-2' && slice.lines === 1 && slice.eof === false)
  check('read limit above config maxLines is gateway/bad-request',
    (await rejectsCode(() => service.read(scope, { path: 'ssh://box/srv/app/a.txt' }, { limit: 99 }), 'gateway/bad-request')).ok)
  check('read offset 0 is gateway/bad-request',
    (await rejectsCode(() => service.read(scope, { path: 'ssh://box/srv/app/a.txt' }, { offset: 0 }), 'gateway/bad-request')).ok)
  check('read containing NUL refuses with workspace-file/not-text',
    (await rejectsCode(() => service.read(scope, { path: 'ssh://box/srv/app/nul.txt' }, {}), 'workspace-file/not-text')).ok)
  check('read on symlink refuses with workspace-file/not-regular-file',
    (await rejectsCode(() => service.read(scope, { path: 'ssh://box/srv/app/bin' }, {}), 'workspace-file/not-regular-file')).ok)

  const whole = await service.readBytes(scope, { path: 'ssh://box/srv/app/sub/b.txt' }, undefined, new AbortController().signal)
  check('readBytes with undefined options returns full Uint8Array at offset 0 eof=true',
    whole.offset === 0 && whole.eof === true && whole.data instanceof Uint8Array && Buffer.from(whole.data).toString('utf8') === 'abcdef')
  const win = await service.readBytes(scope, { path: 'ssh://box/srv/app/sub/b.txt' }, { range: { offset: 1, length: 3 } }, new AbortController().signal)
  check('readBytes window returns slice offset=1 and eof=false',
    win.offset === 1 && Buffer.from(win.data).toString('utf8') === 'bcd' && win.eof === false)
  check('readBytes window above maxBytes refuses with too-large and details.limit',
    (await rejectsCode(() => service.readBytes(scope, { path: 'ssh://box/srv/app/sub/b.txt' }, { range: { length: 999 } }), 'workspace-file/too-large')).ok)

  const rel = await service.readBytes(scope, { path: 'a.txt' }, { baseFile: 'ssh://box/srv/app/sub/b.txt' }, new AbortController().signal)
  check('baseFile resolves relative location.path inside baseFile directory', rel.bytes === 3 && rel.data instanceof Uint8Array)
  const escapeAttempt = await rejectsCode(() => service.readBytes(scope, { path: '../../etc/passwd' }, { baseFile: 'ssh://box/srv/app/sub/b.txt' }), 'workspace-file/outside-workspace')
  check('baseFile escape outside workspace root is refused with outside-workspace', escapeAttempt.ok, escapeAttempt.detail)
  const absoluteAttempt = await rejectsCode(() => service.readBytes(scope, { path: '/srv/app/a.txt' }, { baseFile: 'ssh://box/srv/app/sub/b.txt' }), 'gateway/bad-request')
  check('absolute location.path together with baseFile is gateway/bad-request', absoluteAttempt.ok, absoluteAttempt.detail)
  uninstallWorkspaceFilesBridge(service)
}

console.log('\n[5] session cwd fallback, changes stream and watch failure codes')
{
  const fakeFs = makeFakeFs({
    'ssh://box/srv/app': { type: 'directory' },
    'ssh://box/srv/app/f.txt': { text: 'hi', bytes: Buffer.from('hi') },
  })
  const service = new FakeWorkspaceFiles()
  const sessions = new Map([['s2', { header: { cwd: 'ssh://box/srv/app' } }]])
  const ctx = { sessions: { get: (id) => sessions.get(id) }, get: (n) => n === 'workspaceFiles' ? service : fakeFs }
  installWorkspaceFilesBridge(ctx, { fs: fakeFs })

  const fallbackScope = { sessionId: 's2', roots: [] }
  const st = await service.stat(fallbackScope, { path: 'ssh://box/srv/app/f.txt' }, new AbortController().signal)
  check('when scope.roots has no remote root, session header.cwd root authorizes child', st.bytes === 2)
  check('fallback roots still refuse outside cwd',
    (await rejectsCode(() => service.stat(fallbackScope, { path: 'ssh://box/etc/passwd' }, new AbortController().signal), 'workspace-file/outside-workspace')).ok)

  const controller = new AbortController()
  const seen = []
  const reading = (async () => {
    for await (const frame of service.changes(makeScope(), { path: 'ssh://box/srv/app/f.txt' }, controller.signal)) {
      seen.push(frame)
      if (seen.length === 3) controller.abort()
    }
  })()
  await new Promise(r => setTimeout(r, 20))
  check('changes yields ready frame first', seen[0]?.kind === 'ready')
  fakeFs.watchers.get('ssh://box/srv/app/f.txt')?.(undefined)
  await new Promise(r => setTimeout(r, 20))
  check('watch notification yields schema-valid change frame with version',
    seen[1]?.kind === 'change' && typeof seen[1]?.change?.version === 'string' && seen[1].change.absolutePath === 'ssh://box/srv/app/f.txt',
    JSON.stringify(seen))
  fakeFs.nodes.delete('ssh://box/srv/app/f.txt')
  fakeFs.watchers.get('ssh://box/srv/app/f.txt')?.(undefined)
  await reading
  check('absent change frame matches schema (absent: true) and abort closes stream cleanly',
    seen[2]?.kind === 'change' && seen[2]?.change?.absent === true && fakeFs.unwatchCalls === 1, JSON.stringify({ seen, calls: fakeFs.unwatchCalls }))

  fakeFs.setWatchResult(async () => { throw new Error('sftp ext watch unsupported') })
  const watchFailure = await rejectsCode(async () => {
    for await (const _ of service.changes(makeScope(), { path: 'ssh://box/srv/app' }, new AbortController().signal)) { void _ }
  }, 'workspace-file/watch-unsupported')
  check('watch setup failure throws watch-unsupported so sidebar degrades silently instead of failing row', watchFailure.ok, watchFailure.detail)
  uninstallWorkspaceFilesBridge(service)
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
if (failures > 0) process.exit(1)
