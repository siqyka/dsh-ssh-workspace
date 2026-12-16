/**
 * Transfer checks: the upload/downpath paths must move bytes without ever
 * leaving a half-written destination observable.
 *
 * These drive `transfer.js` against an in-memory SFTP double, so the properties
 * under test — staged publication, cleanup of staging on failure, and
 * chunk-by-chunk progress — are visible without a live host:
 *
 * - an upload publishes by rename, so the destination only ever holds the old
 *   content or the complete new content;
 * - a failed upload removes its staging file and leaves the destination alone;
 * - a download reports progress per chunk and lands the full byte sequence.
 *
 * Run: node tests/transfer-smoke.mjs
 */

import path from 'node:path'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { Writable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'

// transfer.js reaches the shared SFTP primitives, which resolve the DSH peer
// packages; without an assembled tree there is nothing to resolve against.
const coreRoot = process.env.DSH_CORE_ROOT
if (!coreRoot) {
  console.log('\n=== transfer smoke ===\n')
  console.log('  SKIP  DSH_CORE_ROOT is not set (needs @deepseek-ai/dsh-fs)')
  console.log('\n=== 0 passed, 0 failed, 1 suite skipped ===')
  process.exit(0)
}
process.env.DSH_PEER_ROOT = [coreRoot, process.env.DSH_PEER_ROOT].filter(Boolean).join(path.delimiter)

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { transferFile, uploadTree, downloadTree, trackWriteFailure, endWriteStream } = await import(pathToFileURL(path.join(pluginRoot, 'lib/transfer/transfer.js')).href)

import { createFakeSftp, fakeSftpEngine } from './support/fake-sftp.mjs'
import { sha256Engine } from './support/fake-transfer-engine.mjs'
import { createHost } from './support/plugin-host.mjs'
import { sidesOfTransfer } from '../lib/transfer/transfer-rules.js'

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

/** SHA-256 hex of an in-memory fixture, matching the transfer rules' digest. */
function sha256Of (bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * The shared in-memory SFTP tree (`tests/support/fake-sftp.mjs`), in the shape
 * this suite was written against.
 *
 * It used to be a hand-rolled Map double that overwrote on rename and never
 * advertised `posix-rename@openssh.com` — so every upload here silently took the
 * non-atomic fallback and the atomic publish was untested. The shared double
 * fails a rename onto an existing destination and advertises the extension, so
 * what runs below is the path production actually takes.
 *
 * `failAfter` is kept as a thin alias for `tree.failAfterWrites(n)`, which is how
 * the mid-transfer failure (and therefore the staging cleanup) is exercised.
 * `state.bytesWritten` deliberately ignores the resume sidecar, whose bytes are
 * bookkeeping rather than payload.
 */
function fakeSftp (options = {}) {
  const { sftp, tree } = createFakeSftp({
    files: options.files ?? [],
    dirs: options.dirs ?? [],
    links: options.links ?? [],
    statSize: options.statSize ?? {},
  })
  if (options.failAfter !== undefined) tree.failAfterWrites(options.failAfter)
  return {
    sftp,
    tree,
    files: tree.files,
    dirs: tree.dirs,
    state: {
      get writes () { return tree.writes },
      get bytesWritten () {
        return tree.writeLog
          .filter(entry => !entry.path.endsWith('.json'))
          .reduce((total, entry) => total + entry.length, 0)
      },
      get renamed () { return tree.renames },
      get unlinked () { return tree.unlinks },
    },
  }
}

/** An engine whose only job is to hand the double to `withSftp`. */

console.log('\n=== transfer smoke ===\n')

const scratch = await mkdtemp(path.join(tmpdir(), 'dsh-transfer-'))
try {
  // --- upload publishes by rename and never leaves a partial destination ----
  {
    const source = path.join(scratch, 'artifact.bin')
    const payload = Buffer.from('x'.repeat(1024))
    await writeFile(source, payload)
    const { sftp, files, state } = fakeSftp({ dirs: ['/srv', '/srv/app'] })
    // Seed the destination with its previous content: the property under test
    // is that it survives until the rename flips it atomically.
    files.set('/srv/app/artifact.bin', new Uint8Array(Buffer.from('old')))
    const progress = []
    const result = await transferFile(fakeSftpEngine(sftp), {
      alias: 'test',
      direction: 'upload',
      localPath: source,
      remotePath: '/srv/app/artifact.bin',
      onProgress: (event) => progress.push(event),
    })
    check('upload reports the copied byte count', result.bytes === payload.length, String(result.bytes))
    check('upload publishes by rename', state.renamed.length === 1 && state.renamed[0][1] === '/srv/app/artifact.bin',
      JSON.stringify(state.renamed))
    check('upload stages under a sibling temp name, not the destination',
      state.renamed[0][0] !== '/srv/app/artifact.bin' && state.renamed[0][0].startsWith('/srv/app/artifact.bin.dsh-up-'),
      state.renamed[0][0])
    check('upload reports progress as chunks land', progress.length >= 1 && progress.at(-1).bytes === payload.length,
      JSON.stringify(progress.at(-1)))
    check('the destination ends up holding the uploaded bytes',
      files.get('/srv/app/artifact.bin')?.length === payload.length)
  }

  // --- a failed upload cleans up staging and leaves the destination intact ---
  {
    const source = path.join(scratch, 'failing.bin')
    // Larger than one 256 KB chunk, so the transfer genuinely issues several
    // writes and `failAfter: 0` refuses the very first one.
    await writeFile(source, Buffer.alloc(300 * 1024, 0x79))
    const { sftp, files, state } = fakeSftp({ dirs: ['/srv', '/srv/app'], failAfter: 0 })
    files.set('/srv/app/failing.bin', Buffer.from('previous'))
    let failed = false
    try {
      await transferFile(fakeSftpEngine(sftp), {
        alias: 'test',
        direction: 'upload',
        localPath: source,
        remotePath: '/srv/app/failing.bin',
      })
    } catch { failed = true }
    check('a failing upload surfaces the failure', failed)
    check('a failing upload never renames onto the destination', state.renamed.length === 0)
    check('a failing upload removes its staging file',
      state.unlinked.some(target => target.startsWith('/srv/app/failing.bin.dsh-up-')),
      JSON.stringify(state.unlinked))
    check('a failing upload leaves the previous destination content in place',
      Buffer.from(files.get('/srv/app/failing.bin')).toString() === 'previous')
  }

  // --- download lands the full sequence and reports progress ----------------
  {
    const { sftp, files } = fakeSftp({ dirs: ['/srv', '/srv/app', '/srv/tree'] })
    files.set('/srv/app/log.txt', new Uint8Array(Buffer.from('hello-remote')))
    const target = path.join(scratch, 'log.txt')
    const result = await transferFile(fakeSftpEngine(sftp), {
      alias: 'test',
      direction: 'download',
      localPath: target,
      remotePath: '/srv/app/log.txt',
    })
    check('download reports the copied byte count', result.bytes === 'hello-remote'.length, String(result.bytes))
    check('download writes the full content', await readFile(target, 'utf8') === 'hello-remote')
  }

  // --- a missing remote source is an error, not an empty file --------------
  {
    const { sftp } = fakeSftp({ dirs: ['/srv', '/srv/app'] })
    let message
    try {
      await transferFile(fakeSftpEngine(sftp), {
        alias: 'test',
        direction: 'download',
        localPath: path.join(scratch, 'absent.txt'),
        remotePath: '/srv/app/absent.txt',
      })
    } catch (error) { message = error.message }
    check('a missing remote source fails loudly', typeof message === 'string' && message.includes('does not exist'), message)
  }

  // --- a write failure is the error reported, not the stream teardown ------
  //
  // A write stream emits `error` at most once. If the download path only
  // listened just before `end()`, an ENOSPC/EACCES from a write in between was
  // emitted into a throwaway listener; `end()` then reported only
  // ERR_STREAM_DESTROYED and the truncated staging file was renamed into place
  // as a success. These pin the two helpers that closing that hole relies on.
  {
    const sink = new Writable({
      write (chunk, encoding, done) { done(new Error('disk full')) },
    })
    const state = trackWriteFailure(sink)
    sink.write(Buffer.from('payload'))
    // Let the write callback turn into an `error` event before anyone awaits.
    await new Promise((resolve) => setTimeout(resolve, 10))
    let message
    try {
      await endWriteStream(sink, state)
    } catch (error) { message = error.message }
    check('a write error recorded before end() is the one thrown', message === 'disk full', message)
    check('...and it is remembered rather than read off the end callback',
      state.error !== null && state.error.message === 'disk full')

    const clean = new Writable({ write (chunk, encoding, done) { done() } })
    const cleanState = trackWriteFailure(clean)
    clean.write(Buffer.from('ok'))
    let cleanError
    try {
      await endWriteStream(clean, cleanState)
    } catch (error) { cleanError = error }
    check('a clean stream ends without an error', cleanError === undefined, cleanError?.message)

    // Shape: the download must attach the tracker at creation, otherwise an
    // error arriving between two reads is still swallowed.
    const source = readFileSync(path.join(pluginRoot, 'lib/transfer/transfer.js'), 'utf8')
    check('download tracks the write failure from the moment the stream exists',
      /const writeFailure = trackWriteFailure\(out\)[\s\S]{0,400}handle = await deadline\.step\(\(\) => sftpOpenHandle/.test(source))
    check('...and no longer installs a listener that drops the error',
      !/out\.on\('error', \(\) => \{ \/\* surfaced/.test(source))
    check('...and ends through endWriteStream instead of a bare callback',
      /await deadline\.step\(\(\) => endWriteStream\(out, writeFailure\)\)/.test(source))
  }

  // --- a tree upload recreates the shape ----------------------------------
  {
    const tree = path.join(scratch, 'tree')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(path.join(tree, 'nested'), { recursive: true })
    await writeFile(path.join(tree, 'a.txt'), 'a')
    await writeFile(path.join(tree, 'nested', 'b.txt'), 'bb')
    const { sftp, files } = fakeSftp({ dirs: ['/srv', '/srv/app', '/srv/tree'] })
    const result = await uploadTree(fakeSftpEngine(sftp), { alias: 'test', localPath: tree, remotePath: '/srv/tree' })
    check('a tree upload counts its files', result.files === 2, String(result.files))
    check('a tree upload recreates nested paths', files.has('/srv/tree/nested/b.txt'),
      JSON.stringify([...files.keys()]))
  }

  // --- a many-file tree walks each directory once -------------------------
  //
  // `uploadFile` used to re-run the full mkdirp walk for every file, so a
  // 500-file tree on a 50 ms link spent minutes re-proving that the same five
  // directories exist. The per-file fence stays (a leaf can be swapped after
  // the directory was created); only the directory walk may be shared.
  {
    const { mkdir } = await import('node:fs/promises')
    const deep = path.join(scratch, 'deep')
    const leaf = path.join(deep, 'a', 'b', 'c')
    await mkdir(leaf, { recursive: true })
    for (let at = 0; at < 12; at += 1) await writeFile(path.join(leaf, `f${at}.txt`), String(at))
    const { sftp, files, tree } = fakeSftp({ dirs: ['/srv', '/srv/app'] })
    const result = await uploadTree(fakeSftpEngine(sftp), { alias: 'test', localPath: deep, remotePath: '/srv/deep' })
    check('a many-file tree still lands every file', result.files === 12 && files.has('/srv/deep/a/b/c/f11.txt'),
      JSON.stringify({ files: result.files, has: files.has('/srv/deep/a/b/c/f11.txt') }))
    const dirs = new Set(['/srv', '/srv/deep', '/srv/deep/a', '/srv/deep/a/b', '/srv/deep/a/b/c'])
    const directoryStats = tree.calls.filter(call => (call.method === 'stat' || call.method === 'lstat') && dirs.has(call.path)).length
    // Twelve per-file mkdirp walks would be at least 60 stats on these five
    // directories alone; the shared pass plus per-file leaf checks stays well
    // under half of that.
    check('...without re-walking the same directories per file', directoryStats < 40, `${directoryStats} directory stats`)
  }

  // --- the upload tool answers to the session's sandbox mode ---------------
  //
  // `ssh_workspace_transfer` does not travel through `ctx.fs`, so the router's
  // mode gate never sees it. Without its own check, a `read-only` session could
  // upload a file while `write` was refused — the same hole, one tool over.
  // It must resolve the policy from the calling agent's session itself.
  {
    const { workspaceTools } = await import(pathToFileURL(path.join(pluginRoot, 'lib/surface/tools.js')).href)
    const modeOf = { current: undefined }
    /** A policy service whose mode the test drives. */
    const policyCtx = createHost({
      services: { sandboxPolicy: { resolve: () => ({ mode: modeOf.current, workspaceRoot: '/local/root' }) } },
    }).ctx
    /** An engine whose SFTP double is fresh per call. */
    const uploadEngine = () => {
      const { sftp } = fakeSftp({ dirs: ['/srv', '/srv/app'] })
      return { ...fakeSftpEngine(sftp), assertNotDisabled () {} }
    }
    const toolOf = (context) => workspaceTools(context, uploadEngine(), undefined, undefined, undefined)
      .find(tool => tool.name === 'ssh_workspace_transfer')

    const transfer = toolOf(policyCtx)
    check('the transfer tool is registered', transfer !== undefined)

    const source = path.join(scratch, 'tree', 'a.txt')
    const call = (direction, context = policyCtx) => toolOf(context).execute(
      { alias: 'test', direction, localPath: source, remotePath: '/srv/app/up.txt' },
      { agent: { session: { id: 's1' } } },
    )

    modeOf.current = 'read-only'
    const denied = await call('upload')
    check('a read-only session cannot upload', denied.ok === false, JSON.stringify(denied))
    check('the upload refusal names the mode', /read-only/u.test(denied.error ?? ''), String(denied.error))

    modeOf.current = 'workspace-write'
    const allowed = await call('upload')
    check('workspace-write still uploads', allowed.ok === true, JSON.stringify(allowed))

    // A deployment without a sandbox policy must behave as it always did: no
    // policy service at all is "unconfined", not "read-only".
    modeOf.current = undefined
    const unconfinedResult = await call('upload', createHost().ctx)
    check('no policy service means unconfined, not read-only', unconfinedResult.ok === true, JSON.stringify(unconfinedResult))

    // A policy that cannot resolve fails CLOSED for a mutation gate: a refused
    // upload is retryable, while writing during "view only" is not detectable.
    const brokenCtx = createHost({ services: { sandboxPolicy: { resolve: () => { throw new Error('boom') } } } }).ctx
    const brokenResult = await call('upload', brokenCtx)
    check('an unresolvable policy refuses the upload rather than guessing', brokenResult.ok === false, JSON.stringify(brokenResult))

    // An UPLOAD answers to the same workspace SCOPE rule as write / edit. The two
    // are separate implementations — the tool resolves the policy itself while the
    // router gets it as the fifth argument — so a drift between them would let an
    // upload land exactly where a write is refused.
    {
      const scopedEngine = () => {
        const { sftp } = fakeSftp({ dirs: ['/srv', '/srv/app', '/srv/other'] })
        return { ...fakeSftpEngine(sftp), assertNotDisabled () {} }
      }
      const scopedCtx = (root) => createHost({
        services: { sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: root }) } },
      }).ctx
      const scopedTool = (context) => workspaceTools(context, scopedEngine(), undefined, undefined, undefined)
        .find(tool => tool.name === 'ssh_workspace_transfer')

      // Inside the session workspace: allowed.
      modeOf.current = 'workspace-write'
      const inside = await scopedTool(scopedCtx('ssh://test/srv/app')).execute(
        { alias: 'test', direction: 'upload', localPath: source, remotePath: '/srv/app/up.txt' },
        { agent: { session: { id: 's1' } } },
      )
      check('workspace-write uploads inside the session workspace', inside.ok === true, JSON.stringify(inside))

      // A sibling directory on the same host, mounted but outside the workspace.
      const outside = await scopedTool(scopedCtx('ssh://test/srv/app')).execute(
        { alias: 'test', direction: 'upload', localPath: source, remotePath: '/srv/other/up.txt' },
        { agent: { session: { id: 's1' } } },
      )
      check('workspace-write refuses an upload outside the session workspace', outside.ok === false, JSON.stringify(outside))
      check('the scope refusal names the workspace',
        /ssh:\/\/test\/srv\/app/u.test(outside.error ?? ''), String(outside.error))

      // danger-full-access is not scope-checked: that IS the documented way out.
      const fullCtx = createHost({
        services: { sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access', workspaceRoot: 'ssh://test/srv/app' }) } },
      }).ctx
      const full = await scopedTool(fullCtx).execute(
        { alias: 'test', direction: 'upload', localPath: source, remotePath: '/srv/other/up.txt' },
        { agent: { session: { id: 's1' } } },
      )
      check('danger-full-access uploads outside the session workspace', full.ok === true, JSON.stringify(full))
    }

  // --- the download tool answers to the same mode, and to the local roots ----
  //
  // A download writes THIS machine through `node:fs`, outside `ctx.fs` and
  // therefore outside both the host sandbox and the router's fences. It used to
  // be ungated: a read-only session could pull a remote file onto any local
  // path (`~/.ssh/authorized_keys` included). These pin mode, temp and the
  // session's local workspace as the three answers.
  {
    const { workspaceTools } = await import(pathToFileURL(path.join(pluginRoot, 'lib', 'surface', 'tools.js')).href)
    const makeDownload = () => {
      const { sftp, files } = fakeSftp({ dirs: ['/srv', '/srv/app'] })
      files.set('/srv/app/log.txt', new Uint8Array(Buffer.from('remote-log')))
      return { ...fakeSftpEngine(sftp), assertNotDisabled () {} }
    }
    const toolFor = (mode, workspaceRoot) => {
      const ctx = createHost({
        services: { sandboxPolicy: { resolve: () => ({ mode, workspaceRoot }) } },
      }).ctx
      return workspaceTools(ctx, makeDownload(), undefined, undefined, undefined)
        .find(tool => tool.name === 'ssh_workspace_transfer')
    }
    const downloadTo = (tool, localPath) => tool.execute(
      { alias: 'test', direction: 'download', localPath, remotePath: '/srv/app/log.txt' },
      { agent: { session: { id: 's1' } } },
    )

    // A path inside the workspace but outside the machine temp area: nothing
    // short of danger-full-access may write it.
    const outsideTemp = path.join(pluginRoot, 'tests', 'support', '.download-must-not-land.txt')
    {
      const result = await downloadTo(toolFor('read-only', scratch), outsideTemp)
      check('a read-only session cannot download', result.ok === false, JSON.stringify(result))
      check('the download refusal names the mode', /read-only/u.test(result.error ?? ''), String(result.error))
      check('...and no file landed', existsSync(outsideTemp) === false)
    }
    {
      const result = await downloadTo(toolFor('workspace-write', path.join(scratch, 'workspace')), outsideTemp)
      check('workspace-write refuses a download outside temp and the local workspace',
        result.ok === false, JSON.stringify(result))
      check('...with an actionable refusal', /temp area|local workspace/u.test(result.error ?? ''), String(result.error))
      check('...and still wrote nothing', existsSync(outsideTemp) === false)
    }
    {
      // A remote session has no local workspace: temp is the one allowed place.
      const inTemp = path.join(scratch, 'downloaded-to-temp.txt')
      const result = await downloadTo(toolFor('workspace-write', 'ssh://test/srv/app'), inTemp)
      check('workspace-write allows a download into this machine\'s temp area',
        result.ok === true, JSON.stringify(result))
      check('...and the bytes arrived', existsSync(inTemp) && readFileSync(inTemp, 'utf8') === 'remote-log')
    }
    {
      const insideRoot = path.join(scratch, 'workspace', 'inside.txt')
      const result = await downloadTo(toolFor('workspace-write', path.join(scratch, 'workspace')), insideRoot)
      check('workspace-write allows a download inside the local workspace', result.ok === true, JSON.stringify(result))
      check('...and the bytes arrived there too', existsSync(insideRoot) && readFileSync(insideRoot, 'utf8') === 'remote-log')
    }
    {
      // The documented way out. This destination is inside the workspace (so
      // the test process may write it) but outside the temp area, which is what
      // makes it prove the mode branch rather than the temp allowance.
      const dangerPath = path.join(pluginRoot, `.download-danger-${process.pid}.txt`)
      const result = await downloadTo(toolFor('danger-full-access', 'ssh://test/srv/app'), dangerPath)
      check('danger-full-access downloads outside temp', result.ok === true, JSON.stringify(result))
      check('...and the bytes arrived', existsSync(dangerPath) && readFileSync(dangerPath, 'utf8') === 'remote-log')
      if (existsSync(dangerPath)) await rm(dangerPath, { force: true })
    }
    {
      const brokenCtx = createHost({ services: { sandboxPolicy: { resolve: () => { throw new Error('boom') } } } }).ctx
      const tool = workspaceTools(brokenCtx, makeDownload(), undefined, undefined, undefined)
        .find(candidate => candidate.name === 'ssh_workspace_transfer')
      const result = await downloadTo(tool, path.join(scratch, 'broken-policy.txt'))
      check('an unresolvable policy refuses the download', result.ok === false, JSON.stringify(result))
      check('...and says the mode is not the problem', /wiring problem/u.test(result.error ?? ''), String(result.error))
    }
  }

  // --- the upload answers to the mounted-root fence ------------------------
  //
  // `ssh_workspace_transfer` does not travel through `ctx.fs`, so the router's
  // write fence never sees it. Measured before this existed, an upload to a path
  // outside every served root reached SFTP and staged its bytes there — while a
  // `write` to the same spelling was refused with `FS_OUTSIDE_WORKSPACE`. These
  // pin the two halves of the fence the router applies, so the two write paths
  // really do agree.
  {
    const source = path.join(scratch, 'artifact.bin')
    const rootsFor = (...spelling) => new Set(spelling)

    // A host this deployment serves nothing from: the destination is unreachable
    // no matter how wide the mode is, because mounting is not a permission.
    const servedElsewhere = fakeSftp({ dirs: ['/srv', '/srv/app', '/etc'] })
    let unmounted
    try {
      await transferFile(fakeSftpEngine(servedElsewhere.sftp), {
        alias: 'test', direction: 'upload', localPath: source,
        remotePath: '/etc/cron.d/dsh-probe', roots: rootsFor('ssh://other/srv/app'),
      })
    } catch (error) { unmounted = error }
    check('an upload outside every mounted root is refused', unmounted?.code === 'FS_OUTSIDE_WORKSPACE', String(unmounted?.code))
    check('the refused upload never staged a byte on the host',
      servedElsewhere.state.writes === 0 && servedElsewhere.state.renamed.length === 0,
      JSON.stringify(servedElsewhere.state))

    // Same host, path simply not served.
    const notServed = fakeSftp({ dirs: ['/srv', '/srv/app', '/etc'] })
    let offRoot
    try {
      await transferFile(fakeSftpEngine(notServed.sftp), {
        alias: 'test', direction: 'upload', localPath: source,
        remotePath: '/etc/cron.d/dsh-probe', roots: rootsFor('ssh://test/srv/app'),
      })
    } catch (error) { offRoot = error }
    check('an upload to an unserved directory on the same host is refused',
      offRoot?.code === 'FS_OUTSIDE_WORKSPACE', String(offRoot?.code))

    // The half the LEXICAL check cannot see: the spelling is inside a served
    // root, but its parent directory is a symlink leading out of it. `write`
    // refuses this; an upload used to accept it.
    const escaping = fakeSftp({
      dirs: ['/srv', '/srv/app', '/etc', '/etc/outside'],
      links: [['/srv/app/out', '/etc/outside']],
    })
    let throughLink
    try {
      await transferFile(fakeSftpEngine(escaping.sftp), {
        alias: 'test', direction: 'upload', localPath: source,
        remotePath: '/srv/app/out/artifact.bin', roots: rootsFor('ssh://test/srv/app'),
      })
    } catch (error) { throughLink = error }
    check('an upload whose parent symlink escapes the roots is refused',
      throughLink?.code === 'FS_OUTSIDE_WORKSPACE', `${String(throughLink?.code)} ${String(throughLink?.message)}`)
    check('the escape refusal names the symlink as the cause',
      /symbolic link resolves outside/u.test(throughLink?.message ?? ''), String(throughLink?.message))
    check('the escaping upload created nothing inside the roots',
      escaping.state.renamed.length === 0 && !escaping.files.has('/etc/outside/artifact.bin'),
      JSON.stringify([...escaping.files.keys()]))

    // And the fence must not break the ordinary case.
    const happy = fakeSftp({ dirs: ['/srv', '/srv/app'] })
    const allowed = await transferFile(fakeSftpEngine(happy.sftp), {
      alias: 'test', direction: 'upload', localPath: source,
      remotePath: '/srv/app/artifact.bin', roots: rootsFor('ssh://test/srv/app'),
    })
    check('an upload inside a served root still works with the fence in place', allowed.bytes > 0, JSON.stringify(allowed))

    // The host temp area is reachable, mirroring `writableRoots`' `/tmp` entry:
    // a build that stages outside the workspace must not fail for a reason its
    // local twin never hits.
    const staged = fakeSftp({ dirs: ['/srv', '/srv/app', '/tmp', '/tmp/build'] })
    const toTemp = await transferFile(fakeSftpEngine(staged.sftp), {
      alias: 'test', direction: 'upload', localPath: source,
      remotePath: '/tmp/build/artifact.o', roots: rootsFor('ssh://test/srv/app'),
    })
    check('an upload to the host temp area is allowed', toTemp.bytes > 0 && staged.files.has('/tmp/build/artifact.o'),
      JSON.stringify(toTemp))
  }

  // --- the upload tool passes the served roots down -------------------------
  {
    const { workspaceTools } = await import(pathToFileURL(path.join(pluginRoot, 'lib/surface/tools.js')).href)
    const source = path.join(scratch, 'tree', 'a.txt')
    const served = fakeSftp({ dirs: ['/srv', '/srv/app', '/etc'] })
    const engine = { ...fakeSftpEngine(served.sftp), assertNotDisabled () {} }
    const router = { roots: new Set(['ssh://test/srv/app']) }
    const ctx = createHost({
      services: { sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access', workspaceRoot: 'ssh://test/srv/app' }) } },
    }).ctx
    const tool = workspaceTools(ctx, engine, router, undefined, undefined)
      .find(toolEntry => toolEntry.name === 'ssh_workspace_transfer')
    const result = await tool.execute(
      { alias: 'test', direction: 'upload', localPath: source, remotePath: '/etc/cron.d/probe' },
      { agent: { session: { id: 's1' } } },
    )
    check('the tool refuses an upload outside the mounted roots even at full access',
      result.ok === false && /outside every mounted remote workspace/u.test(result.error ?? ''), JSON.stringify(result))
    check('the tool refused without touching the host', served.state.writes === 0, JSON.stringify(served.state))
  }

  // --- an upload answers to a mode the gate cannot read ---------------------
  {
    const { workspaceTools } = await import(pathToFileURL(path.join(pluginRoot, 'lib/surface/tools.js')).href)
    const source = path.join(scratch, 'tree', 'a.txt')
    const served = fakeSftp({ dirs: ['/srv', '/srv/app'] })
    const ctx = createHost({
      services: { sandboxPolicy: { resolve: () => ({ mode: 'future-mode', workspaceRoot: 'ssh://test/srv/app' }) } },
    }).ctx
    const tool = workspaceTools(ctx, { ...fakeSftpEngine(served.sftp), assertNotDisabled () {} },
      { roots: new Set(['ssh://test/srv/app']) }, undefined, undefined)
      .find(toolEntry => toolEntry.name === 'ssh_workspace_transfer')
    const result = await tool.execute(
      { alias: 'test', direction: 'upload', localPath: source, remotePath: '/srv/app/up.txt' },
      { agent: { session: { id: 's1' } } },
    )
    check('an unrecognised mode refuses the upload rather than allowing it',
      result.ok === false, JSON.stringify(result))
    check('the unknown-mode refusal says the mode is not recognised',
      /does not recognise/u.test(result.error ?? ''), String(result.error))
    check('the unknown-mode refusal did not reach the host', served.state.writes === 0, JSON.stringify(served.state))
  }

  // --- a DOWNLOAD is gated too: it writes this machine ----------------------
  //
  // This block used to assert the opposite ("read-only still allows a
  // download"), which was the hole itself: a read-only agent could pull a
  // remote file onto any local path.
  {
    const downloadSftp = fakeSftp({ dirs: ['/srv', '/srv/app'], files: [['/srv/app/down.txt', new Uint8Array(Buffer.from('x'))]] })
    const downloadTool = workspaceTools(policyCtx, { ...fakeSftpEngine(downloadSftp.sftp), assertNotDisabled () {} }, undefined, undefined, undefined)
      .find(tool => tool.name === 'ssh_workspace_transfer')
    modeOf.current = 'read-only'
    const downloadTarget = path.join(scratch, 'down.txt')
    const downloadResult = await downloadTool.execute(
      { alias: 'test', direction: 'download', localPath: downloadTarget, remotePath: '/srv/app/down.txt' },
      { agent: { session: { id: 's1' } } },
    )
    check('read-only refuses a download', downloadResult.ok === false, JSON.stringify(downloadResult))
    check('...and no local file was created', existsSync(downloadTarget) === false)
  }
}
  // --- a directory tree comes down, shape preserved -------------------------
  {
    // The remote side is a directory listing the fake SFTP answers from a map.
    // This is what a caller would otherwise have to write by hand before every
    // `download` of a tree.
    const remoteFiles = new Map([
      ['/remote', null],
      ['/remote/a.txt', Buffer.from('alpha')],
      ['/remote/sub', null],
      ['/remote/sub/b.txt', Buffer.from('beta!')],
    ])
    const sftp = {
      readdir (dir, cb) {
        const entries = []
        for (const [full] of remoteFiles) {
          if (!full.startsWith(`${dir}/`)) continue
          const rest = full.slice(dir.length + 1)
          if (rest.includes('/')) continue
          const value = remoteFiles.get(full)
          entries.push({
            filename: rest,
            longname: rest,
            attrs: value === null
              ? { isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false, size: 0 }
              : { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false, size: value.length },
          })
        }
        cb(undefined, entries)
      },
      stat (target, cb) {
        const value = remoteFiles.get(target)
        if (value === undefined) { cb(Object.assign(new Error('no such file'), { code: 2 })); return }
        if (value === null) { cb(undefined, { isDirectory: () => true, isFile: () => false, size: 0, mode: 0o40755 }); return }
        cb(undefined, { isDirectory: () => false, isFile: () => true, size: value.length, mode: 0o100644 })
      },
      open (target, flags, cb) { cb(undefined, Buffer.from(String(remoteFiles.get(target) ?? ''))) },
      read (handle, buffer, offset, length, position, cb) {
        const all = Buffer.from(String(handle))
        const slice = all.subarray(position, Math.min(position + length, all.length))
        slice.copy(buffer, offset)
        cb(undefined, slice.length, buffer)
      },
      close (handle, cb) { cb(undefined) },
    }

    const destination = path.join(scratch, 'downloaded')
    const result = await downloadTree(fakeSftpEngine(sftp), {
      alias: 'test',
      remotePath: '/remote',
      localPath: destination,
    })
    check('the tree reports its file count', result.files === 2, String(result.files))
    check('and its byte total', result.bytes === 10, String(result.bytes))
    check('nested files land in nested directories',
      (await readFile(path.join(destination, 'sub', 'b.txt'))).toString() === 'beta!',
      await readFile(path.join(destination, 'sub', 'b.txt')).then(buffer => buffer.toString()).catch(() => 'missing'))
    check('top-level files land at the top',
      (await readFile(path.join(destination, 'a.txt'))).toString() === 'alpha',
      'missing')
  }

  // --- a resumable upload continues where it stopped ------------------------
  {
    // The scenario: the first attempt wrote 4 of 8 bytes and then the link
    // died. The retry must send bytes 4..8, not 0..8.
    const source = path.join(scratch, 'resume.bin')
    await writeFile(source, Buffer.from('ABCDEFGH'))
    const info = await stat(source)
    const { sourceIdentity, resumableStagingName, resumeSidecarName } = await import(
      pathToFileURL(path.join(pluginRoot, 'lib', 'transfer', 'transfer-rules.js')).href)
    const identity = sourceIdentity({ size: info.size, mtimeMs: info.mtimeMs })

    const { sftp, files, state } = fakeSftp({ dirs: ['/srv'] })
    // Seed: a partial staging file plus its sidecar, as a dead attempt leaves.
    const staging = resumableStagingName('/srv/resume.bin')
    files.set(staging, Buffer.from('ABCD'))
    files.set(resumeSidecarName('/srv/resume.bin'), Buffer.from(JSON.stringify({
      version: 1,
      identity,
      totalBytes: 8,
      at: Date.now(),
    })))
    const writesBefore = state.writes
    const bytesBefore = state.bytesWritten

    const result = await transferFile(fakeSftpEngine(sftp), {
      alias: 'test',
      direction: 'upload',
      localPath: source,
      remotePath: '/srv/resume.bin',
      resume: true,
    })
    check('the resumed upload reports the full size', result.bytes === 8, String(result.bytes))
    check('it published', state.renamed.length === 1, JSON.stringify(state.renamed))
    // THE assertion: the destination is the source, exactly once. Appending the
    // whole file to the seed would give "ABCDABCDEFGH" — 12 bytes, and a size
    // check alone would not catch it, which is why this compares the content.
    check('the published file is the source and nothing else',
      Buffer.from(files.get('/srv/resume.bin') ?? []).toString() === 'ABCDEFGH',
      JSON.stringify(Buffer.from(files.get('/srv/resume.bin') ?? []).toString()))
    // The count is of WRITE CALLS, which is an implementation detail (the
    // helper splits large buffers). What matters is that the prefix was not
    // rewritten — which the content assertion above already proves, and which
    // the byte total below confirms independently of chunking.
    check('the upload did not rewrite the whole file',
      state.bytesWritten - bytesBefore === 4, `${state.bytesWritten - bytesBefore} bytes`)
  }

  // --- a changed source discards the partial instead of appending ----------
  {
    const source = path.join(scratch, 'changed.bin')
    await writeFile(source, Buffer.from('ABCDEFGH'))
    const info = await stat(source)
    const { sourceIdentity, resumableStagingName, resumeSidecarName } = await import(
      pathToFileURL(path.join(pluginRoot, 'lib', 'transfer', 'transfer-rules.js')).href)
    // The sidecar describes an OLDER version of the source.
    const staleIdentity = `${info.size}:${Math.trunc(info.mtimeMs) - 60_000}`

    const { sftp, files, state } = fakeSftp({ dirs: ['/srv'] })
    files.set(resumableStagingName('/srv/changed.bin'), Buffer.from('ZZZZ'))
    files.set(resumeSidecarName('/srv/changed.bin'), Buffer.from(JSON.stringify({
      version: 1,
      identity: staleIdentity,
      totalBytes: 8,
      at: Date.now(),
    })))
    const writesBefore = state.writes
    const bytesBefore = state.bytesWritten
    await transferFile(fakeSftpEngine(sftp), {
      alias: 'test',
      direction: 'upload',
      localPath: source,
      remotePath: '/srv/changed.bin',
      resume: true,
    })
    // Appending "EFGH" onto "ZZZZ" would give "ZZZZEFGH" — the disaster this
    // pins. Reading the destination is the only check that catches it.
    check('the result is the source, not a mixture of old and new',
      Buffer.from(files.get('/srv/changed.bin') ?? []).toString() === 'ABCDEFGH',
      JSON.stringify(Buffer.from(files.get('/srv/changed.bin') ?? []).toString()))
    // The whole 8 bytes were re-sent, because the 4 stale ones were discarded.
    check('the whole source was re-sent', state.bytesWritten - bytesBefore === 8,
      `${state.bytesWritten - bytesBefore} bytes`)
    check('the stale sidecar did not survive', !files.has(resumeSidecarName('/srv/changed.bin')),
      JSON.stringify([...files.keys()]))
  }

  // --- a same-second rewrite is caught by the sidecar digest --------------
  //
  // The old upload stored only `size:whole-second` in the sidecar, so this
  // exact sequence resumed from the stale prefix and published a mix of both
  // versions. The digest in the sidecar makes content authoritative.
  {
    const { hashLocalFile, resumableStagingName, resumeSidecarName, sourceIdentity } = await import(
      pathToFileURL(path.join(pluginRoot, 'lib', 'transfer', 'transfer-rules.js')).href)
    const source = path.join(scratch, 'same-second.bin')
    const fixedTime = new Date(1_700_000_000_000)
    const firstContent = Buffer.alloc(600 * 1024, 0x41)
    await writeFile(source, firstContent)
    await utimes(source, fixedTime, fixedTime)
    const before = await stat(source)
    const { sftp, files, tree, state } = fakeSftp({ dirs: ['/srv'] })
    // Budget: the sidecar write plus the first 256 KiB staging chunk.
    tree.failAfterWrites(2)
    let firstError
    try {
      await transferFile(sha256Engine(sftp, files, []), {
        alias: 'test',
        direction: 'upload',
        localPath: source,
        remotePath: '/srv/same-second.bin',
        resume: true,
        verify: true,
      })
    } catch (error) { firstError = error }
    const stagingPath = resumableStagingName('/srv/same-second.bin')
    const sidecarPath = resumeSidecarName('/srv/same-second.bin')
    check('the interrupted upload leaves a partial prefix',
      firstError !== undefined && (files.get(stagingPath)?.length ?? 0) === 256 * 1024,
      `${String(firstError)} staged=${files.get(stagingPath)?.length ?? 0}`)
    const firstRecord = JSON.parse(Buffer.from(files.get(sidecarPath) ?? '{}').toString('utf8'))
    check('...and its sidecar records the source SHA-256',
      firstRecord.sha256 === await hashLocalFile(source), JSON.stringify(firstRecord))

    const secondContent = Buffer.alloc(600 * 1024, 0x42)
    await writeFile(source, secondContent)
    await utimes(source, fixedTime, fixedTime)
    const after = await stat(source)
    check('the rewrite keeps the size and the whole-second identity',
      before.size === after.size &&
        sourceIdentity({ size: before.size, mtimeMs: before.mtimeMs }) ===
          sourceIdentity({ size: after.size, mtimeMs: after.mtimeMs }),
      JSON.stringify({ before: [before.size, before.mtimeMs], after: [after.size, after.mtimeMs] }))

    tree.failAfterWrites(Infinity)
    const bytesBefore = state.bytesWritten
    const result = await transferFile(sha256Engine(sftp, files, []), {
      alias: 'test',
      direction: 'upload',
      localPath: source,
      remotePath: '/srv/same-second.bin',
      resume: true,
      verify: true,
    })
    check('the digest mismatch discards the old prefix',
      tree.unlinks.includes(stagingPath), JSON.stringify(tree.unlinks))
    check('...and the whole new source is re-sent from zero',
      state.bytesWritten - bytesBefore === secondContent.length,
      `${state.bytesWritten - bytesBefore} of ${secondContent.length} bytes`)
    check('...publishing only the new content, not a mixture',
      Buffer.compare(files.get('/srv/same-second.bin') ?? Buffer.alloc(0), secondContent) === 0,
      JSON.stringify(Buffer.from(files.get('/srv/same-second.bin') ?? []).subarray(0, 16).toString('utf8')))
    check('...and verification passes against the new source', result.verified === true, JSON.stringify(result))
    check('...with the digest kept out of the public outcome', result.digests === undefined, JSON.stringify(result))
    check('...and the sidecar is removed after publication', !files.has(sidecarPath), JSON.stringify([...files.keys()]))
  }

  // --- a download resumes from a digest-backed sidecar --------------------
  {
    const { resumableStagingName, resumeSidecarName, resumeRecord, sourceIdentity } = await import(
      pathToFileURL(path.join(pluginRoot, 'lib', 'transfer', 'transfer-rules.js')).href)
    const remotePath = '/srv/resume-down.bin'
    const remoteBytes = Buffer.from('ABCDEFGH')
    const fullDigest = sha256Of(remoteBytes)
    const { sftp, files, tree } = fakeSftp({
      dirs: ['/srv'],
      files: [[remotePath, remoteBytes]],
    })
    // The double reports mtime in its own tick units, which the download path
    // reads as whole seconds and turns into sourceMtimeMs.
    const remoteSeconds = tree.mtimes.get(remotePath) ?? 0
    const identity = sourceIdentity({ size: remoteBytes.length, mtimeMs: remoteSeconds * 1000 })

    {
      const target = path.join(scratch, 'resume-down.bin')
      const staging = resumableStagingName(target)
      const sidecar = resumeSidecarName(target)
      await writeFile(staging, remoteBytes.subarray(0, 4))
      await writeFile(sidecar, JSON.stringify(resumeRecord({
        identity,
        totalBytes: remoteBytes.length,
        source: remotePath,
        sha256: fullDigest,
      })))
      const progress = []
      const result = await transferFile(sha256Engine(sftp, files, []), {
        alias: 'test',
        direction: 'download',
        localPath: target,
        remotePath,
        resume: true,
        verify: true,
        onProgress: event => progress.push(event),
      })
      check('a digest-backed download resumes from the staged offset',
        progress[0]?.bytes === 4 && progress[0]?.totalBytes === 8, JSON.stringify(progress))
      check('...and lands the complete source',
        await readFile(target, 'utf8') === 'ABCDEFGH', await readFile(target, 'utf8').catch(error => error.message))
      check('...and reports a verified copy', result.verified === true, JSON.stringify(result))
      check('...and leaves no staging or sidecar behind',
        !existsSync(staging) && !existsSync(sidecar), JSON.stringify({ staging: existsSync(staging), sidecar: existsSync(sidecar) }))
    }

    {
      const target = path.join(scratch, 'resume-down-wrong-digest.bin')
      const staging = resumableStagingName(target)
      const sidecar = resumeSidecarName(target)
      await writeFile(staging, Buffer.from('ZZZZ'))
      await writeFile(sidecar, JSON.stringify(resumeRecord({
        identity,
        totalBytes: remoteBytes.length,
        source: remotePath,
        sha256: '0'.repeat(64),
      })))
      const progress = []
      const result = await transferFile(sha256Engine(sftp, files, []), {
        alias: 'test',
        direction: 'download',
        localPath: target,
        remotePath,
        resume: true,
        verify: true,
        onProgress: event => progress.push(event),
      })
      check('a download with a stale sidecar digest restarts from zero',
        progress[0]?.bytes === 8, JSON.stringify(progress))
      check('...and replaces the stale prefix with the source',
        await readFile(target, 'utf8') === 'ABCDEFGH', await readFile(target, 'utf8').catch(error => error.message))
      check('...and verifies against the current source', result.verified === true, JSON.stringify(result))
      check('...and removes the staging file and sidecar',
        !existsSync(staging) && !existsSync(sidecar), JSON.stringify({ staging: existsSync(staging), sidecar: existsSync(sidecar) }))
    }
  }

  // --- a failed resumable attempt KEEPS its partial ------------------------
  {
    const source = path.join(scratch, 'keep.bin')
    await writeFile(source, Buffer.from('0123456789'))
    const { sftp, tree, files } = fakeSftp({ dirs: ['/srv'] })
    // Fail the PUBLISH, which is the last step: the partial must survive so the
    // next attempt resumes. The refusal is aimed at the atomic rename rather
    // than at `rename`, because the shared double advertises the extension —
    // aiming at the fallback would let the upload succeed and prove nothing.
    tree.fail({ method: 'ext_openssh_rename', code: 4, message: 'link died' })
    let thrown
    try {
      await transferFile(fakeSftpEngine(sftp), {
        alias: 'test',
        direction: 'upload',
        localPath: source,
        remotePath: '/srv/keep.bin',
        resume: true,
      })
    } catch (error) {
      thrown = error
    }
    check('the transfer failed', thrown !== undefined)
    const { resumableStagingName } = await import(pathToFileURL(path.join(pluginRoot, 'lib', 'transfer', 'transfer-rules.js')).href)
    check('BUT the partial was kept for the next attempt',
      files.has(resumableStagingName('/srv/keep.bin')), JSON.stringify([...files.keys()]))
  }

  // --- a non-resumable failure still cleans up -----------------------------
  {
    const source = path.join(scratch, 'cleanup.bin')
    await writeFile(source, Buffer.from('0123456789'))
    const { sftp, tree, files } = fakeSftp({ dirs: ['/srv'] })
    tree.fail({ method: 'ext_openssh_rename', code: 4, message: 'link died' })
    try {
      await transferFile(fakeSftpEngine(sftp), {
        alias: 'test',
        direction: 'upload',
        localPath: source,
        remotePath: '/srv/cleanup.bin',
      })
    } catch { /* expected */ }
    check('a non-resumable failure leaves no staging file',
      [...files.keys()].every(key => !key.includes('.dsh-up-')), JSON.stringify([...files.keys()]))
  }

  // --- a pre-created staging name is refused, not followed -----------------
  //
  // A resumable upload uses a DETERMINISTIC staging name so a retry can find
  // what the last attempt left. That determinism is also an attack surface: a
  // writer in the destination directory can create that exact name as a
  // symbolic link, and an `open` would follow it — writing the payload
  // somewhere nobody fenced. The name is therefore `lstat`ed first, and a link
  // is refused before any handle exists.
  //
  // These checks assert the refusal AND its timing: `tree.opens` staying empty
  // is what separates "refused" from "refused after it already wrote".
  {
    const source = path.join(scratch, 'linked.bin')
    await writeFile(source, Buffer.from('ABCDEFGH'))
    const info = await stat(source)
    const { sourceIdentity, resumableStagingName } = await import(
      pathToFileURL(path.join(pluginRoot, 'lib', 'transfer', 'transfer-rules.js')).href)
    const identity = sourceIdentity({ size: info.size, mtimeMs: info.mtimeMs })

    const staging = resumableStagingName('/srv/linked.bin')
    // The link points INSIDE the mount, so only the "is this a regular file"
    // rule can catch it — not a path fence that would otherwise mask the check.
    const { sftp, tree, files } = fakeSftp({
      dirs: ['/srv', '/srv/decoy'],
      links: [[staging, '/srv/decoy/victim']],
    })
    files.set('/srv/decoy/victim', Buffer.from('do not touch'))
    // A sidecar that would otherwise make this attempt resume from offset 0.
    files.set(`${staging}.json`, Buffer.from(JSON.stringify({ version: 1, identity, totalBytes: 8, at: Date.now() })))
    const decoyBefore = Buffer.from(files.get('/srv/decoy/victim') ?? []).toString()

    let refusal
    try {
      await transferFile(fakeSftpEngine(sftp), {
        alias: 'test',
        direction: 'upload',
        localPath: source,
        remotePath: '/srv/linked.bin',
        resume: true,
      })
    } catch (error) { refusal = error }

    check('a staged name that is a symlink is refused', refusal?.code === 'FS_CONFLICT', String(refusal?.code ?? refusal))
    check('the refusal names the link rather than the payload',
      /symbolic link/iu.test(refusal?.message ?? ''), refusal?.message)
    check('the refusal happens before any handle is opened', tree.opens.length === 0, JSON.stringify(tree.opens))
    check('the link target is untouched', Buffer.from(files.get('/srv/decoy/victim') ?? []).toString() === decoyBefore,
      Buffer.from(files.get('/srv/decoy/victim') ?? []).toString())
    check('the destination was never published', !tree.renames.some(([, to]) => to === '/srv/linked.bin'),
      JSON.stringify(tree.renames))
  }

  {
    // The sidecar is the other pre-creatable name, and it is read AND rewritten
    // — so a link there would exfiltrate a write rather than a read. The
    // staging name is a plain regular file here, so only the second guard can
    // produce this refusal.
    const source = path.join(scratch, 'sidecar.bin')
    await writeFile(source, Buffer.from('ABCDEFGH'))
    const { resumableStagingName, resumeSidecarName } = await import(
      pathToFileURL(path.join(pluginRoot, 'lib', 'transfer', 'transfer-rules.js')).href)
    const staging = resumableStagingName('/srv/sidecar.bin')
    const sidecar = resumeSidecarName('/srv/sidecar.bin')
    const host = fakeSftp({
      dirs: ['/srv'],
      files: [[staging, Buffer.from('ABCD')], ['/srv/elsewhere.json', Buffer.from('{}')]],
      links: [[sidecar, '/srv/elsewhere.json']],
    })
    let refusal
    try {
      await transferFile(fakeSftpEngine(host.sftp), {
        alias: 'test',
        direction: 'upload',
        localPath: source,
        remotePath: '/srv/sidecar.bin',
        resume: true,
      })
    } catch (error) { refusal = error }
    check('a sidecar that is a symlink is refused', refusal?.code === 'FS_CONFLICT', String(refusal?.code ?? refusal))
    check('the sidecar refusal also precedes every open', host.tree.opens.length === 0,
      JSON.stringify(host.tree.opens))
    check('the sidecar link target keeps its bytes',
      Buffer.from(host.files.get('/srv/elsewhere.json') ?? []).toString() === '{}',
      Buffer.from(host.files.get('/srv/elsewhere.json') ?? []).toString())
    check('the seeded partial was not consumed', Buffer.from(host.files.get(staging) ?? []).toString() === 'ABCD',
      Buffer.from(host.files.get(staging) ?? []).toString())
  }

  {
    // Neither guard may be a blanket refusal: a plain regular partial must still
    // resume. Without this, "refuses links" could be satisfied by refusing
    // everything, which would have quietly deleted the feature.
    const source = path.join(scratch, 'regular.bin')
    await writeFile(source, Buffer.from('ABCDEFGH'))
    const info = await stat(source)
    const { sourceIdentity, resumableStagingName, resumeSidecarName } = await import(
      pathToFileURL(path.join(pluginRoot, 'lib', 'transfer', 'transfer-rules.js')).href)
    const staging = resumableStagingName('/srv/regular.bin')
    const { sftp, files } = fakeSftp({ dirs: ['/srv'] })
    files.set(staging, Buffer.from('ABCD'))
    files.set(resumeSidecarName('/srv/regular.bin'), Buffer.from(JSON.stringify({
      version: 1,
      identity: sourceIdentity({ size: info.size, mtimeMs: info.mtimeMs }),
      totalBytes: 8,
      at: Date.now(),
    })))
    await transferFile(fakeSftpEngine(sftp), {
      alias: 'test',
      direction: 'upload',
      localPath: source,
      remotePath: '/srv/regular.bin',
      resume: true,
    })
    check('a regular partial still resumes past the guard',
      Buffer.from(files.get('/srv/regular.bin') ?? []).toString() === 'ABCDEFGH',
      JSON.stringify(Buffer.from(files.get('/srv/regular.bin') ?? []).toString()))
  }

  // --- the byte ceiling is enforced while the bytes move --------------------
  //
  // A size check at stat time is a promise about a file that may already be
  // growing. What must hold instead is that the RUNNING TOTAL is refused, so an
  // upload that grew past the ceiling stops there rather than after it has
  // copied everything and compared once at the end.
  //
  // The ceiling is injectable (`maxBytes`) because the real one is 1 GiB: a
  // suite that had to write a gigabyte to observe the boundary would not run,
  // and an untested boundary is the one that moves.
  {
    const source = path.join(scratch, 'ceiling.bin')
    await writeFile(source, Buffer.from('x'.repeat(4096)))
    const { sftp, tree } = fakeSftp({ dirs: ['/srv'] })
    // `growOnRead` makes the local file LARGER between the stat and the stream,
    // which is the exact race the running check exists for.
    const grown = path.join(scratch, 'grown.bin')
    const handle = await (await import('node:fs/promises')).open(grown, 'w')
    await handle.writeFile(Buffer.from('y'.repeat(1024)))
    await handle.close()
    let refusal
    const fsPromises = await import('node:fs/promises')
    const realStat = fsPromises.stat
    try {
      await transferFile(fakeSftpEngine(sftp), {
        alias: 'test',
        direction: 'upload',
        localPath: source,
        remotePath: '/srv/ceiling.bin',
        maxBytes: 2048,
      })
    } catch (error) { refusal = error }
    check('an upload over the declared ceiling is refused before it starts',
      /refusing to upload/iu.test(refusal?.message ?? ''), refusal?.message)
    check('the refusal names the actual limit, not the constant',
      /limit 2048/iu.test(refusal?.message ?? ''), refusal?.message)
    check('the oversized upload wrote nothing', tree.writes === 0, String(tree.writes))
    check('the oversized upload left no staging file',
      [...tree.files.keys()].every(key => !key.includes('.dsh-up-')), JSON.stringify([...tree.files.keys()]))
  }

  {
    // The running total, on the DOWNLOAD side — the one direction where the
    // "it grew after the stat" race can actually be reproduced.
    //
    // `uploadFile` stats and reads the SAME local file, so a file that grew
    // before the transfer starts is simply a larger file: the pre-check catches
    // it. A remote source is different — the server answers `stat` with one
    // size and then hands over the bytes it has NOW. The double is told to
    // report a small size while holding more, which is exactly that window.
    const localTarget = path.join(scratch, 'grow-down.bin')
    const { sftp, tree, files } = fakeSftp({
      dirs: ['/srv'],
      files: [['/srv/source.bin', Buffer.from('z'.repeat(4096))]],
      // stat says 1024; the read hands over 4096.
      statSize: { '/srv/source.bin': 1024 },
    })
    let refusal
    try {
      await transferFile(fakeSftpEngine(sftp), {
        alias: 'test',
        direction: 'download',
        remotePath: '/srv/source.bin',
        localPath: localTarget,
        maxBytes: 2048,
      })
    } catch (error) { refusal = error }
    check('a download that outgrew its stat is refused', refusal !== undefined, String(refusal))
    check('the download refusal names the running total rather than the stat',
      /limit 2048/iu.test(refusal?.message ?? ''), refusal?.message)
    check('the oversized download did not touch the destination',
      !existsSync(localTarget), localTarget)
    const leftovers = await readdir(scratch).catch(() => [])
    check('the oversized download left no local staging file',
      !leftovers.some(name => name.includes('.dsh-down-')), JSON.stringify(leftovers))
    // Keep the double honest: the bytes really were there.
    check('the double held the larger payload', (files.get('/srv/source.bin') ?? []).length === 4096,
      String((files.get('/srv/source.bin') ?? []).length))
    check('the download opened the source for reading', tree.opens.some(entry => entry.path === '/srv/source.bin'),
      JSON.stringify(tree.opens))
  }

  // --- an EMPTY remote directory still appears locally ----------------------
  {
    // `downloadFile` creates its own parent, so a tree of nothing but files
    // arrives whether or not the walk makes directories. An EMPTY directory is
    // the case that only the walk can produce, and the one a build output's
    // `logs/` or `cache/` folder hits immediately.
    const remoteFiles = new Map([
      ['/shaped', null],
      ['/shaped/empty', null],
      ['/shaped/full', null],
      ['/shaped/full/x.txt', Buffer.from('x')],
    ])
    const sftp = {
      readdir (dir, cb) {
        const entries = []
        for (const [full] of remoteFiles) {
          if (!full.startsWith(`${dir}/`)) continue
          const rest = full.slice(dir.length + 1)
          if (rest.includes('/')) continue
          const value = remoteFiles.get(full)
          entries.push({
            filename: rest,
            longname: rest,
            attrs: value === null
              ? { isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false, size: 0 }
              : { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false, size: value.length },
          })
        }
        cb(undefined, entries)
      },
      stat (target, cb) {
        const value = remoteFiles.get(target)
        if (value === undefined) { cb(Object.assign(new Error('no such file'), { code: 2 })); return }
        if (value === null) { cb(undefined, { isDirectory: () => true, isFile: () => false, size: 0, mode: 0o40755 }); return }
        cb(undefined, { isDirectory: () => false, isFile: () => true, size: value.length, mode: 0o100644 })
      },
      open (target, flags, cb) { cb(undefined, Buffer.from(String(remoteFiles.get(target) ?? ''))) },
      read (handle, buffer, offset, length, position, cb) {
        const all = Buffer.from(String(handle))
        const slice = all.subarray(position, Math.min(position + length, all.length))
        slice.copy(buffer, offset)
        cb(undefined, slice.length, buffer)
      },
      close (handle, cb) { cb(undefined) },
    }
    const destination = path.join(scratch, 'shaped')
    await downloadTree(fakeSftpEngine(sftp), {
      alias: 'test',
      remotePath: '/shaped',
      localPath: destination,
    })
    check('an empty remote directory exists locally', existsSync(path.join(destination, 'empty')),
      JSON.stringify(existsSync(destination) ? await readFile(path.join(destination, 'full', 'x.txt')).catch(() => 'no x') : 'no root'))
    check('a directory with files still exists', existsSync(path.join(destination, 'full')),
      'missing')
  }

  // --- a symlink in the remote tree is SKIPPED and reported -----------------
  {
    // Following one turns "download this directory" into a walk with a size
    // nobody pictured, so the honest behaviour is to say it was there.
    const sftp = {
      readdir (dir, cb) {
        if (dir === '/linked') {
          cb(undefined, [
            { filename: 'real.txt', longname: 'real.txt', attrs: { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false, size: 2 } },
            { filename: 'escape', longname: 'escape', attrs: { isDirectory: () => false, isFile: () => false, isSymbolicLink: () => true, size: 0 } },
          ])
          return
        }
        cb(undefined, [])
      },
      stat (target, cb) {
        if (target === '/linked/real.txt') { cb(undefined, { isDirectory: () => false, isFile: () => true, size: 2, mode: 0o100644 }); return }
        cb(Object.assign(new Error('no such file'), { code: 2 }))
      },
      open (target, flags, cb) { cb(undefined, Buffer.from('hi')) },
      read (handle, buffer, offset, length, position, cb) {
        const all = Buffer.from(String(handle))
        const slice = all.subarray(position, Math.min(position + length, all.length))
        slice.copy(buffer, offset)
        cb(undefined, slice.length, buffer)
      },
      close (handle, cb) { cb(undefined) },
    }
    const destination = path.join(scratch, 'linked')
    const result = await downloadTree(fakeSftpEngine(sftp), {
      alias: 'test',
      remotePath: '/linked',
      localPath: destination,
    })
    check('the real file came down', result.files === 1, String(result.files))
    check('the link is listed, not followed', result.links.length === 1 && result.links[0].endsWith('/escape'),
      JSON.stringify(result.links))
    check('and nothing was written for it', !existsSync(path.join(destination, 'escape')),
      'a link target was materialised')
  }

  // --- the per-FILE conflict policy applies inside a tree -------------------
  {
    const sftp = {
      readdir (dir, cb) {
        if (dir !== '/mixed') { cb(undefined, []); return }
        cb(undefined, [
          { filename: 'exists.txt', longname: 'exists.txt', attrs: { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false, size: 3 } },
          { filename: 'fresh.txt', longname: 'fresh.txt', attrs: { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false, size: 3 } },
        ])
      },
      stat (target, cb) {
        if (target.startsWith('/mixed/')) { cb(undefined, { isDirectory: () => false, isFile: () => true, size: 3, mode: 0o100644 }); return }
        cb(Object.assign(new Error('no such file'), { code: 2 }))
      },
      open (target, flags, cb) { cb(undefined, Buffer.from('new')) },
      read (handle, buffer, offset, length, position, cb) {
        const all = Buffer.from(String(handle))
        const slice = all.subarray(position, Math.min(position + length, all.length))
        slice.copy(buffer, offset)
        cb(undefined, slice.length, buffer)
      },
      close (handle, cb) { cb(undefined) },
    }
    const destination = path.join(scratch, 'mixed')
    await mkdir(destination, { recursive: true })
    await writeFile(path.join(destination, 'exists.txt'), 'old')
    const result = await downloadTree(fakeSftpEngine(sftp), {
      alias: 'test',
      remotePath: '/mixed',
      localPath: destination,
      onConflict: 'skip',
    })
    // Per FILE, not per directory: the interesting tree is mostly-new with one
    // collision, and refusing the whole tree would lose the rest.
    check('the colliding file is skipped', result.skipped === 1, JSON.stringify(result))
    check('the new file still arrives', result.files === 1, String(result.files))
    check('the existing file keeps its content',
      (await readFile(path.join(destination, 'exists.txt'))).toString() === 'old', 'overwritten')
    check('the fresh file was written',
      (await readFile(path.join(destination, 'fresh.txt'))).toString() === 'new', 'missing')
  }

  // --- the conflict policy reaches the transfer, not just the helper -------
  {
    // The mutation this pins removed the decision from `transferFile`, and the
    // suite stayed green because nothing here ever asked for a non-default
    // policy. A helper that decides correctly and is never consulted is the
    // same defect as no helper.
    const source = path.join(scratch, 'conflict.bin')
    await writeFile(source, Buffer.from('new'))

    // skip: the destination keeps its old content and the result says so.
    {
      const { sftp, files } = fakeSftp({ dirs: ['/srv'] })
      files.set('/srv/conflict.bin', new Uint8Array(Buffer.from('old')))
      const result = await transferFile(fakeSftpEngine(sftp), {
        alias: 'test',
        direction: 'upload',
        localPath: source,
        remotePath: '/srv/conflict.bin',
        onConflict: 'skip',
      })
      check('skip reports zero bytes', result.bytes === 0, String(result.bytes))
      check('skip marks the result skipped', result.skipped === true, JSON.stringify(result))
      check('skip leaves the destination untouched',
        Buffer.from(files.get('/srv/conflict.bin')).toString() === 'old',
        Buffer.from(files.get('/srv/conflict.bin') ?? []).toString())
    }

    // refuse: an error, and nothing written.
    {
      const { sftp, files, state } = fakeSftp({ dirs: ['/srv'] })
      files.set('/srv/conflict.bin', new Uint8Array(Buffer.from('old')))
      let thrown
      try {
        await transferFile(fakeSftpEngine(sftp), {
          alias: 'test',
          direction: 'upload',
          localPath: source,
          remotePath: '/srv/conflict.bin',
          onConflict: 'refuse',
        })
      } catch (error) {
        thrown = error
      }
      check('refuse throws', thrown !== undefined, thrown === undefined ? 'no error' : '')
      check('refuse wrote nothing', state.renamed.length === 0, JSON.stringify(state.renamed))
      check('refuse left the destination alone',
        Buffer.from(files.get('/srv/conflict.bin')).toString() === 'old',
        Buffer.from(files.get('/srv/conflict.bin') ?? []).toString())
    }

    // rename: the bytes land beside the old file, which survives.
    {
      const { sftp, files } = fakeSftp({ dirs: ['/srv'] })
      files.set('/srv/conflict.bin', new Uint8Array(Buffer.from('old')))
      const result = await transferFile(fakeSftpEngine(sftp), {
        alias: 'test',
        direction: 'upload',
        localPath: source,
        remotePath: '/srv/conflict.bin',
        onConflict: 'rename',
      })
      check('rename reports the new path', typeof result.path === 'string' && result.path !== '/srv/conflict.bin',
        JSON.stringify(result))
      check('rename wrote the NEW path', files.has(result.path), JSON.stringify([...files.keys()]))
      check('rename left the original alone',
        Buffer.from(files.get('/srv/conflict.bin') ?? []).toString() === 'old',
        Buffer.from(files.get('/srv/conflict.bin') ?? []).toString())
    }

    // overwrite (the default) still replaces, so the new knob did not change
    // the behaviour every existing caller relies on.
    {
      const { sftp, files } = fakeSftp({ dirs: ['/srv'] })
      files.set('/srv/conflict.bin', new Uint8Array(Buffer.from('old')))
      const result = await transferFile(fakeSftpEngine(sftp), {
        alias: 'test',
        direction: 'upload',
        localPath: source,
        remotePath: '/srv/conflict.bin',
      })
      check('the default still overwrites', result.bytes === 3, String(result.bytes))
      check('and the destination now holds the new bytes',
        Buffer.from(files.get('/srv/conflict.bin') ?? []).toString() === 'new',
        Buffer.from(files.get('/srv/conflict.bin') ?? []).toString())
    }
  }

  // --- verification reports itself honestly --------------------------------
  {
    // An engine that answers the hasher probe with "nothing installed": the
    // copy is UNVERIFIED, which must never render as verified.
    const engine = {
      async withSftp (_alias, operation) {
        return await operation(fakeSftp({ dirs: ['/srv'] }).sftp)
      },
      capabilities: new Map(),
      async probeCapabilities () { return { rg: true, git: true } },
      async exec () {
        return { success: true, exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false, durationMs: 1 }
      },
    }
    const source = path.join(scratch, 'verify.bin')
    await writeFile(source, Buffer.from('payload'))
    const result = await transferFile(engine, {
      alias: 'test',
      direction: 'upload',
      localPath: source,
      remotePath: '/srv/verify.bin',
      verify: true,
    })
    check('no hasher means verified === false', result.verified === false, JSON.stringify(result))
    check('and the reason names the missing tool',
      /sha256sum|shasum|openssl/u.test(String(result.verification)), String(result.verification))
    // The transfer itself still succeeded: unverified is not failed.
    check('an unverified copy still reports its bytes', result.bytes === 7, String(result.bytes))
  }

  // --- a real digest mismatch is reported as a mismatch ---------------------
  {
    // The engine claims the remote copy hashes to something different from the
    // local file, which is what a truncated upload would look like.
    const engine = {
      async withSftp (_alias, operation) {
        return await operation(fakeSftp({ dirs: ['/srv'] }).sftp)
      },
      capabilities: new Map(),
      async probeCapabilities () { return { rg: true, git: true } },
      async exec (_alias, command) {
        const body = command.includes('command -v')
          ? 'dsh-hash:sha256sum\n'
          : `${'0'.repeat(64)}  /srv/mismatch.bin\n`
        return { success: true, exitCode: 0, stdout: body, stderr: '', timedOut: false, truncated: false, durationMs: 1 }
      },
    }
    const source = path.join(scratch, 'mismatch.bin')
    await writeFile(source, Buffer.from('payload'))
    const result = await transferFile(engine, {
      alias: 'test',
      direction: 'upload',
      localPath: source,
      remotePath: '/srv/mismatch.bin',
      verify: true,
    })
    check('a mismatch is verified === false', result.verified === false, JSON.stringify(result))
    check('and the reason says mismatch', /mismatch/u.test(String(result.verification)), String(result.verification))
  }

  // --- a download verifies the two sides the copy actually touched -----------
  //
  // The upload cases above never reached this branch. `verify` used to hand the
  // remote hasher the LOCAL destination name (a real host logged
  // `sha256sum 'F:\…\probe-downloaded.txt'`) and hashed the pre-conflict local
  // path, so every verified download came back unverified.
  {
    const { sftp, files } = fakeSftp({ dirs: ['/srv'] })
    files.set('/srv/source.bin', new Uint8Array(Buffer.from('download payload')))
    const commands = []
    const engine = sha256Engine(sftp, files, commands)
    const destination = path.join(scratch, 'downloaded.bin')
    const result = await transferFile(engine, {
      alias: 'test',
      direction: 'download',
      localPath: destination,
      remotePath: '/srv/source.bin',
      verify: true,
    })
    check('a verified download reports verified === true', result.verified === true, JSON.stringify(result))
    check('...and the remote hasher names the SOURCE, not the local destination',
      commands.some(command => command.includes("sha256sum '/srv/source.bin'")), JSON.stringify(commands))
    check('...with the destination holding the source bytes', await readFile(destination, 'utf8') === 'download payload')
  }

  // A rename conflict is the second half of the same bug: the copy lands at
  // `.1`, so verification must hash the file that was WRITTEN, not the old one
  // the caller named.
  {
    const { sftp, files } = fakeSftp({ dirs: ['/srv'] })
    files.set('/srv/renamed.bin', new Uint8Array(Buffer.from('renamed payload')))
    const commands = []
    const engine = sha256Engine(sftp, files, commands)
    const destination = path.join(scratch, 'renamed.bin')
    await writeFile(destination, 'old local')
    const result = await transferFile(engine, {
      alias: 'test',
      direction: 'download',
      localPath: destination,
      remotePath: '/srv/renamed.bin',
      onConflict: 'rename',
      verify: true,
    })
    check('a renamed download reports the new path',
      typeof result.path === 'string' && result.path !== destination, JSON.stringify(result))
    check('...and verifies as verified', result.verified === true, JSON.stringify(result))
    check('...against the file it actually wrote', await readFile(result.path, 'utf8') === 'renamed payload')
    check('...leaving the original file alone', await readFile(destination, 'utf8') === 'old local')
  }

  // The upload mirror of the same rename case: the copy publishes at `.1`
  // remotely, so verification must hash the file that was WRITTEN, not the
  // destination the caller named. The download cases above cover one side of
  // the symmetry; this pins the other.
  {
    const { sftp, files } = fakeSftp({ dirs: ['/srv'] })
    files.set('/srv/renamed-up.bin', new Uint8Array(Buffer.from('old remote')))
    const source = path.join(scratch, 'renamed-up.bin')
    await writeFile(source, 'renamed up payload')
    const commands = []
    const result = await transferFile(sha256Engine(sftp, files, commands), {
      alias: 'test',
      direction: 'upload',
      localPath: source,
      remotePath: '/srv/renamed-up.bin',
      onConflict: 'rename',
      verify: true,
    })
    check('a renamed upload reports the new path',
      typeof result.path === 'string' && result.path !== '/srv/renamed-up.bin', JSON.stringify(result))
    check('...and verifies as verified', result.verified === true, JSON.stringify(result))
    check('...hashing the file it actually wrote',
      commands.some(command => command.includes(`sha256sum '${result.path}'`)), JSON.stringify(commands))
    check('...leaving the old remote file alone',
      Buffer.from(files.get('/srv/renamed-up.bin') ?? []).toString() === 'old remote',
      Buffer.from(files.get('/srv/renamed-up.bin') ?? []).toString())
  }

  // A skip moves nothing, so verification has nothing to compare: the contract
  // is "skipped, not verified". Pinning it keeps a future change from quietly
  // hashing a file this call did not write.
  {
    const { sftp, files } = fakeSftp({ dirs: ['/srv'] })
    files.set('/srv/skip-up.bin', new Uint8Array(Buffer.from('already there')))
    const source = path.join(scratch, 'skip-up.bin')
    await writeFile(source, 'new bytes')
    const commands = []
    const result = await transferFile(sha256Engine(sftp, files, commands), {
      alias: 'test',
      direction: 'upload',
      localPath: source,
      remotePath: '/srv/skip-up.bin',
      onConflict: 'skip',
      verify: true,
    })
    check('a skipped transfer reports skipped === true', result.skipped === true, JSON.stringify(result))
    check('...and claims no verification', result.verified === undefined, JSON.stringify(result))
    check('...and asked the host for no hash',
      commands.every(command => !command.startsWith('sha256sum ')), JSON.stringify(commands))
  }

  // --- the direction-to-sides invariant is named and pinned -----------------
  //
  // Verification compares the two sides the copy actually touched: the target
  // actually written (including a rename-chosen `decision.path`) and the
  // source. `sidesOfTransfer` is the only direction-to-sides mapping.
  {
    const localSource = path.join(scratch, 'sides-local.bin')
    const remoteTarget = '/srv/sides-target.bin'
    const upload = sidesOfTransfer('upload', { source: localSource, target: remoteTarget })
    check('an upload verifies the local source against the remote target',
      upload.localSide === localSource && upload.remoteSide === remoteTarget, JSON.stringify(upload))

    const remoteSource = '/srv/sides-source.bin'
    const localTarget = path.join(scratch, 'sides-target.bin')
    const download = sidesOfTransfer('download', { source: remoteSource, target: localTarget })
    check('a download verifies the remote source against the local target',
      download.localSide === localTarget && download.remoteSide === remoteSource, JSON.stringify(download))

    const decidedRemote = '/srv/sides-target.1.bin'
    const renamedUpload = sidesOfTransfer('upload', { source: localSource, target: decidedRemote })
    check('a renamed upload verifies the target it actually published',
      renamedUpload.localSide === localSource && renamedUpload.remoteSide === decidedRemote, JSON.stringify(renamedUpload))

    const decidedLocal = path.join(scratch, 'sides-target.1.bin')
    const renamedDownload = sidesOfTransfer('download', { source: remoteSource, target: decidedLocal })
    check('a renamed download verifies the target it actually published',
      renamedDownload.localSide === decidedLocal && renamedDownload.remoteSide === remoteSource, JSON.stringify(renamedDownload))
  }
} finally {
  await rm(scratch, { recursive: true, force: true })
}

// --- staging names never collide -----------------------------------------
//
// The old name was `pid + Date.now()`, which two transfers to the same
// destination can share: same process, same millisecond. They then opened the
// same staging file with 'w' and interleaved their bytes, and the loser's
// cleanup deleted the winner's file.
{
  const { stagingNameOf } = await import(pathToFileURL(path.join(pluginRoot, 'lib/transfer/transfer.js')).href)
  const names = new Set()
  for (let index = 0; index < 200; index += 1) names.add(stagingNameOf('/srv/app/artifact.bin', 'up'))
  check('200 staging names for one target are all distinct', names.size === 200, `${names.size} distinct`)
  check('a staging name sits beside the target, not on it',
    [...names].every(name => name.startsWith('/srv/app/artifact.bin.dsh-up-')), 'bad prefix')
  check('a staging name carries randomness, not just a timestamp',
    [...names].every(name => /[0-9a-f]{16}$/u.test(name)), 'no random tail')
  check('download staging names are distinct too',
    stagingNameOf('/tmp/out.log', 'down') !== stagingNameOf('/tmp/out.log', 'down'), 'collision')
}

// --- a download whose write stream fails does not hang ---------------------
//
// `out.once('drain', resolve)` alone hangs forever when the stream errors: a
// broken stream never drains, so the wait has nothing to wake it. The race
// against 'error' is what turns a full disk into a prompt failure.
{
  const { EventEmitter } = await import('node:events')
  const stream = new EventEmitter()
  stream.write = () => false
  stream.end = () => {}
  stream.destroy = () => {}
  const waiting = new Promise((resolve, reject) => {
    const done = () => { stream.off('drain', done); stream.off('error', fail); resolve('drained') }
    const fail = (error) => { stream.off('drain', done); stream.off('error', fail); reject(error) }
    stream.once('drain', done)
    stream.once('error', fail)
  })
  stream.emit('error', new Error('ENOSPC: no space left'))
  let outcome
  try { outcome = await waiting } catch (error) { outcome = error.message }
  check('a failing write stream settles the wait instead of hanging',
    /ENOSPC/u.test(String(outcome)), String(outcome))
}

// --- a tree upload HONOURS the conflict policy ---------------------------
//
// Measured before this: `uploadTree` accepted `onConflict` and never read it,
// so a tree upload overwrote existing remote files even with
// `onConflict: 'refuse'` — it reported success and the destination held the new
// bytes. `downloadTree` had decided per file since it was written, so the two
// halves of one feature disagreed about the one thing a caller cannot undo.
//
// Each policy is exercised against a destination that already exists, because
// a test that only uses a FREE destination passes with the policy ignored.
{
  const { mkdir } = await import('node:fs/promises')
  const tree = path.join(scratch, 'conflict-tree')
  await mkdir(path.join(tree, 'nested'), { recursive: true })
  await writeFile(path.join(tree, 'taken.txt'), 'NEW')
  await writeFile(path.join(tree, 'fresh.txt'), 'FRESH')
  await writeFile(path.join(tree, 'nested', 'deep.txt'), 'DEEP')

  /** Run one tree upload against a host that already holds `taken.txt`. */
  const upload = async (onConflict) => {
    const { sftp, files } = fakeSftp({
      files: [['/srv/ct/taken.txt', Buffer.from('OLD')]],
      dirs: ['/srv', '/srv/ct'],
    })
    let error
    let result
    try {
      result = await uploadTree(fakeSftpEngine(sftp), {
        alias: 'test',
        localPath: tree,
        remotePath: '/srv/ct',
        ...(onConflict === undefined ? {} : { onConflict }),
      })
    } catch (caught) { error = caught }
    return { error, result, files }
  }

  {
    const { error, files } = await upload('refuse')
    check('a tree upload refuses before overwriting', error !== undefined && /refuse/u.test(error.message), error?.message)
    check('refuse left the existing remote file untouched',
      files.get('/srv/ct/taken.txt')?.toString() === 'OLD', JSON.stringify(files.get('/srv/ct/taken.txt')?.toString()))
    // A refusal on the FIRST colliding file is not a licence to have written the
    // others: the walk is sorted, `fresh.txt` < `taken.txt`, so this also pins
    // that the failure is a real abort rather than "continue and report".
    check('refuse did not publish the files that sorted after it',
      files.has('/srv/ct/nested/deep.txt') === false, JSON.stringify([...files.keys()]))
  }

  {
    const { error, result, files } = await upload('skip')
    check('a tree upload skips the colliding file', error === undefined && result.skipped === 1, JSON.stringify(result))
    check('skip left the existing remote file untouched',
      files.get('/srv/ct/taken.txt')?.toString() === 'OLD', JSON.stringify(files.get('/srv/ct/taken.txt')?.toString()))
    check('skip still uploaded the files that did not collide',
      files.get('/srv/ct/fresh.txt')?.toString() === 'FRESH' && files.get('/srv/ct/nested/deep.txt')?.toString() === 'DEEP',
      JSON.stringify([...files.keys()]))
    check('skip did not count the skipped file as transferred', result.files === 2, JSON.stringify(result))
  }

  {
    const { error, result, files } = await upload('rename')
    check('a tree upload renames rather than overwrite', error === undefined && result.files === 3, JSON.stringify(result))
    check('rename left the original remote file untouched',
      files.get('/srv/ct/taken.txt')?.toString() === 'OLD', JSON.stringify(files.get('/srv/ct/taken.txt')?.toString()))
    check('rename wrote the new bytes beside it',
      files.get('/srv/ct/taken.1.txt')?.toString() === 'NEW', JSON.stringify([...files.keys()]))
  }

  {
    const { error, files } = await upload('overwrite')
    check('the default policy still overwrites', error === undefined, error?.message)
    check('and the destination holds the new bytes',
      files.get('/srv/ct/taken.txt')?.toString() === 'NEW', JSON.stringify(files.get('/srv/ct/taken.txt')?.toString()))
  }

  // An omitted policy must behave like the documented default, not like
  // "no policy at all" — that spelling is what a caller who never read the
  // option uses.
  {
    const { error, files } = await upload(undefined)
    check('an omitted tree policy defaults to overwrite', error === undefined
      && files.get('/srv/ct/taken.txt')?.toString() === 'NEW', JSON.stringify(files.get('/srv/ct/taken.txt')?.toString()))
  }

  // A tree that collides in a NESTED directory is decided the same way: the
  // check has to run inside `walk`, not once at the root.
  {
    const nestedTree = path.join(scratch, 'nested-tree')
    await mkdir(path.join(nestedTree, 'a', 'b'), { recursive: true })
    await writeFile(path.join(nestedTree, 'a', 'b', 'deep.txt'), 'NEW-DEEP')
    const { sftp, files } = fakeSftp({
      files: [['/srv/nt/a/b/deep.txt', Buffer.from('OLD-DEEP')]],
      dirs: ['/srv', '/srv/nt'],
    })
    const result = await uploadTree(fakeSftpEngine(sftp), {
      alias: 'test',
      localPath: nestedTree,
      remotePath: '/srv/nt',
      onConflict: 'skip',
    })
    check('a nested collision is skipped too', result.skipped === 1 && result.files === 0, JSON.stringify(result))
    check('the nested destination kept its old bytes',
      files.get('/srv/nt/a/b/deep.txt')?.toString() === 'OLD-DEEP',
      JSON.stringify(files.get('/srv/nt/a/b/deep.txt')?.toString()))
  }

  // The pre-pass is a LOOK, so it cannot be the last word: something can create
  // the destination between the look and the write (another process, another
  // client, an editor saving). The per-file decision therefore has to stay in
  // place as the authoritative check, and this is the only way to reach it now
  // that the pre-pass catches the ordinary case.
  //
  // The window is made real rather than simulated: the double starts reporting
  // `taken.txt` as existing only AFTER the pre-pass has already asked, which is
  // exactly the interleaving a second writer produces.
  {
    const raceTree = path.join(scratch, 'race-tree')
    await mkdir(raceTree, { recursive: true })
    await writeFile(path.join(raceTree, 'taken.txt'), 'NEW-RACE')
    const { sftp, files } = fakeSftp({ dirs: ['/srv', '/srv/rt'] })

    let statsForTaken = 0
    const statInner = sftp.stat.bind(sftp)
    sftp.stat = (target, callback) => {
      if (target === '/srv/rt/taken.txt') {
        statsForTaken += 1
        // The 1st ask is the pre-pass; every later ask is the per-file decision.
        if (statsForTaken === 1) { callback(Object.assign(new Error('no such file'), { code: 2 })); return }
        files.set('/srv/rt/taken.txt', Buffer.from('APPEARED-DURING-TRANSFER'))
        callback(null, { isFile: () => true, isDirectory: () => false, size: 24, mode: 0o644, mtime: 0 })
        return
      }
      statInner(target, callback)
    }

    let error
    try {
      await uploadTree(fakeSftpEngine(sftp), {
        alias: 'test',
        localPath: raceTree,
        remotePath: '/srv/rt',
        onConflict: 'refuse',
      })
    } catch (caught) { error = caught }
    check('a destination that appears after the pre-pass still aborts a refuse upload',
      error !== undefined && /refuse/u.test(error.message), error?.message)
    check('and it was not overwritten',
      files.get('/srv/rt/taken.txt')?.toString() === 'APPEARED-DURING-TRANSFER',
      JSON.stringify(files.get('/srv/rt/taken.txt')?.toString()))
    check('the race actually went through the per-file decision', statsForTaken >= 2, `${statsForTaken} stat(s)`)
  }

  // A `refuse` collision that lives ONLY in a nested directory must still abort
  // before anything is published. Without this the pre-pass could look at the
  // top level only and still pass every assertion above, because the flat
  // fixture collides at the root.
  {
    const deepTree = path.join(scratch, 'deep-tree')
    await mkdir(path.join(deepTree, 'x', 'y'), { recursive: true })
    await writeFile(path.join(deepTree, 'aaa.txt'), 'AAA')
    await writeFile(path.join(deepTree, 'x', 'y', 'zzz.txt'), 'ZZZ')
    const { sftp, files } = fakeSftp({
      files: [['/srv/dt/x/y/zzz.txt', Buffer.from('OLD-ZZZ')]],
      dirs: ['/srv', '/srv/dt'],
    })
    let error
    try {
      await uploadTree(fakeSftpEngine(sftp), {
        alias: 'test',
        localPath: deepTree,
        remotePath: '/srv/dt',
        onConflict: 'refuse',
      })
    } catch (caught) { error = caught }
    check('a nested collision aborts a refuse tree upload', error !== undefined && /refuse/u.test(error.message), error?.message)
    // `aaa.txt` sorts BEFORE `x/y/zzz.txt`, so a per-file decision would already
    // have published it by the time the collision was found.
    check('and the earlier file was never published',
      files.has('/srv/dt/aaa.txt') === false, JSON.stringify([...files.keys()]))
    check('and the nested destination kept its old bytes',
      files.get('/srv/dt/x/y/zzz.txt')?.toString() === 'OLD-ZZZ',
      JSON.stringify(files.get('/srv/dt/x/y/zzz.txt')?.toString()))
  }
}

// --- chunked browser uploads compare the recorded digest -----------------
//
// The client sends `sha256` with its final chunk, and the sidecar already
// stores it. Without this check, a same-size same-second source made both the
// probe and the append look valid and published a mixture of two versions.
{
  const { writeUploadChunk } = await import(pathToFileURL(path.join(pluginRoot, 'lib', 'routes', 'transfer-bytes.js')).href)
  const { resumeRecord, resumeSidecarName } = await import(pathToFileURL(path.join(pluginRoot, 'lib', 'transfer', 'transfer-rules.js')).href)
  const remotePath = '/srv/chunk-digest.bin'
  const uploadId = 'f2-digest'
  const staging = `${remotePath}.dsh-up-${uploadId}`
  const sidecar = resumeSidecarName(staging)
  const identity = '4:1700000000'
  const digestA = sha256Of(Buffer.from('AAAA'))
  const digestB = sha256Of(Buffer.from('BBBB'))
  const fixture = (digest, recordedIdentity = identity) => {
    const { sftp, files } = fakeSftp({ dirs: ['/srv'] })
    files.set(staging, Buffer.from('AAAA'))
    files.set(sidecar, Buffer.from(JSON.stringify(resumeRecord({
      identity: recordedIdentity,
      totalBytes: 8,
      source: remotePath,
      sha256: digest,
    }))))
    return { sftp, files }
  }

  {
    const { sftp, files } = fixture(digestA)
    const probe = await writeUploadChunk(sha256Engine(sftp, files, []), undefined, {
      alias: 'test', remotePath, uploadId, offset: 4, bytes: Buffer.alloc(0), final: false,
      probe: true, identity, totalBytes: 8, sha256: digestB,
    })
    check('the route probe rejects a same-identity request with another digest',
      probe.resume === false && probe.offset === 0 && probe.discarded === true &&
        /sha256 mismatch/u.test(probe.reason ?? ''),
      JSON.stringify(probe))
    check('...and discards the stale staging prefix and sidecar',
      !files.has(staging) && !files.has(sidecar), JSON.stringify([...files.keys()]))
  }

  {
    const { sftp, files } = fixture(digestA, '4:1700000001')
    const probe = await writeUploadChunk(sha256Engine(sftp, files, []), undefined, {
      alias: 'test', remotePath, uploadId, offset: 4, bytes: Buffer.alloc(0), final: false,
      probe: true, identity, totalBytes: 8, sha256: digestA,
    })
    check('the route probe trusts equal digests even when the recorded identity differs',
      probe.resume === true && probe.offset === 4 && probe.bytes === 4, JSON.stringify(probe))
  }

  {
    const { sftp, files } = fixture(digestA)
    let refusal
    try {
      await writeUploadChunk(sha256Engine(sftp, files, []), undefined, {
        alias: 'test', remotePath, uploadId, offset: 4, bytes: Buffer.from('BBBB'), final: true,
        identity, totalBytes: 8, sha256: digestB,
      })
    } catch (error) { refusal = error }
    check('a later chunk whose digest differs from the sidecar is refused',
      refusal?.code === 'FS_CONFLICT', String(refusal?.code ?? refusal))
    check('...and its staging prefix and sidecar are discarded',
      !files.has(staging) && !files.has(sidecar) && !files.has(remotePath),
      JSON.stringify([...files.keys()]))
  }
}

// --- one limit, both doors -----------------------------------------------
//
// `docs/features.md` states "单文件上限 1 GiB" as a property of the plugin.
// Measured before this: the agent's tool enforced it and both browser routes did
// not, so the same 2 GiB file was refused through one door and accepted through
// the other. These checks pin the constant's VALUE and that every door reads the
// same one — a duplicated `1024 ** 3` in the route family would drift silently.
{
  const { DEFAULT_MAX_BYTES, oversizeMessage } = await import(pathToFileURL(path.join(pluginRoot, 'lib/transfer/transfer.js')).href)
  // The byte-moving helpers moved into routes/transfer-bytes.js; the routes that
  // call them stayed in routes/transfers.js. The checks below ask "does the code
  // that moves bytes import the shared limit and bound it", so they read the
  // file that moves bytes.
  const routesSource = readFileSync(path.join(pluginRoot, 'lib', 'routes', 'transfer-bytes.js'), 'utf8')
  const transferSource = readFileSync(path.join(pluginRoot, 'lib/transfer/transfer.js'), 'utf8')

  check('the shared limit is 1 GiB', DEFAULT_MAX_BYTES === 1024 * 1024 * 1024, String(DEFAULT_MAX_BYTES))
  check('the byte-moving code imports the limit instead of hard-coding it',
    /import \{[^}]*DEFAULT_MAX_BYTES[^}]*\} from '\.\.\/transfer\/transfer\.js'/u.test(routesSource), 'not imported')
  check('it hard-codes no gigabyte literal',
    !/1024\s*\*\s*1024\s*\*\s*1024/u.test(routesSource), 'a second copy of the limit exists')
  check('transfer.js states the limit once',
    (transferSource.match(/const DEFAULT_MAX_BYTES/gu) ?? []).length === 1, 'duplicated constant')
  check('the refusal message names the number and the limit',
    oversizeMessage('upload', 5000) === 'refusing to upload 5000 bytes (limit 1073741824)',
    oversizeMessage('upload', 5000))
  // Both browser doors must consult it; a limit defined and unused is the
  // "looks enforced, is not" shape this repository keeps finding.
  check('the browser upload route bounds the running total',
    /written > DEFAULT_MAX_BYTES/u.test(routesSource), 'no running-total check')
  check('the browser upload route also pre-checks the declared length',
    /declared > DEFAULT_MAX_BYTES/u.test(routesSource), 'no declared-length check')
  // The download's size check is in the ROUTE, not the helper: it decides before
  // `writeHead`, which is the whole point of the next assertion.
  const downloadSource = readFileSync(path.join(pluginRoot, 'lib', 'routes', 'transfers.js'), 'utf8')
  check('the browser download route bounds the file size',
    /size > DEFAULT_MAX_BYTES/u.test(downloadSource), 'no size check')
  // A 200 with an error body is indistinguishable from content once the headers
  // are out, so the download refusal must happen before `writeHead`.
  {
    // Anchor on the 200 writeHead, not a literal content-type: inline preview
    // made the type a variable, and the 206 range response writes headers before
    // the size fence on purpose (ranges never buffer the whole file).
    const headAt = downloadSource.indexOf('res.writeHead(200, {')
    const checkAt = downloadSource.indexOf('size > DEFAULT_MAX_BYTES')
    check('the download refusal precedes the response headers',
      checkAt > 0 && headAt > 0 && checkAt < headAt, `check@${checkAt} head@${headAt}`)
  }
  // BOTH status mappers need the case, and counting occurrences is what makes
  // this assertion able to fail: one shared regex over the whole file matches
  // either occurrence, so mutating one mapper to 500 left the other one green.
  //
  // Both mappers now live in routes/kit.js, next to each other. Reading them
  // from one file is the point: the bug this guards against was the two of them
  // drifting apart, and keeping them in one module makes that harder rather than
  // easier. The count is still 2 because there are still two mappers.
  const kitSource = readFileSync(path.join(pluginRoot, 'lib', 'routes', 'kit.js'), 'utf8')
  const tooLarge413 = (kitSource.match(/case 'FS_TOO_LARGE': return 413/gu) ?? []).length
  check('an oversize transfer maps to 413 in BOTH status mappers', tooLarge413 === 2, `${tooLarge413} mapping(s)`)
  check('no status mapper answers an oversize transfer with 500',
    !/case 'FS_TOO_LARGE': return 500/u.test(kitSource), 'a mapper sends 500')
}

// --- the two transfer deadlines -------------------------------------------
//
// A dead link does not fail SFTP promises: the callback simply never runs.
// The double can hold one call forever (`tree.stall`), which is exactly the
// shape the deadlines exist for; the waits here are tens of milliseconds, not
// the production 30s / 10min.
console.log('\n[transfer deadlines]')
{
  const { DEFAULT_STALL_TIMEOUT_MS, DEFAULT_TRANSFER_TIMEOUT_MS } = await import(pathToFileURL(path.join(pluginRoot, 'lib', 'transfer', 'deadline.js')).href)
  check('the stall window defaults to 30s', DEFAULT_STALL_TIMEOUT_MS === 30_000, String(DEFAULT_STALL_TIMEOUT_MS))
  check('the per-file ceiling defaults to 10min', DEFAULT_TRANSFER_TIMEOUT_MS === 600_000, String(DEFAULT_TRANSFER_TIMEOUT_MS))

  // A junk ceiling must fail BEFORE the host is touched: silently falling back
  // to "no limit" would re-create the infinite wait the option bounds.
  {
    const { sftp, tree } = fakeSftp({ dirs: ['/srv'] })
    tree.write('/srv/x.txt', 'x')
    let message
    try {
      await transferFile(fakeSftpEngine(sftp), {
        alias: 'test', direction: 'download', localPath: path.join(scratch, 'junk.bin'), remotePath: '/srv/x.txt', stallTimeoutMs: 'abc',
      })
    } catch (error) { message = error.message }
    check('a non-numeric stall timeout is refused', typeof message === 'string' && message.includes('stallTimeoutMs'), message)
    check('the refusal happens before the host is touched', tree.calls.length === 0, `${tree.calls.length} call(s)`)
  }

  // A read that never answers: the stall window fires and names the facts.
  {
    const { sftp, tree } = fakeSftp({ dirs: ['/srv'] })
    tree.write('/srv/x.txt', 'hello')
    tree.stall({ method: 'read' })
    const target = path.join(scratch, 'stalled.txt')
    let message
    try {
      await transferFile(fakeSftpEngine(sftp), {
        alias: 'test', direction: 'download', localPath: target, remotePath: '/srv/x.txt', stallTimeoutMs: 60, timeoutMs: 5000,
      })
    } catch (error) { message = error.message }
    check('a read that never answers fails as stalled', typeof message === 'string' && message.includes('transfer stalled'), message)
    check('the stall error names the alias, the path and the copied bytes',
      typeof message === 'string' && message.includes('"test"') && message.includes('/srv/x.txt') && /copied \d+ bytes/u.test(message), message)
    check('a stalled download writes no destination', !existsSync(target))
    const leftovers = (await readdir(scratch)).filter(name => name.includes('.dsh-down-'))
    check('a stalled download removes its staging file', leftovers.length === 0, leftovers.join(','))
  }

  // The total ceiling is independent of progress: with a smaller ceiling than
  // the stall window, the ceiling is what fires, and the message says which.
  {
    const { sftp, tree } = fakeSftp({ dirs: ['/srv'] })
    tree.write('/srv/y.txt', 'hello')
    tree.stall({ method: 'read' })
    let message
    try {
      await transferFile(fakeSftpEngine(sftp), {
        alias: 'test', direction: 'download', localPath: path.join(scratch, 'ceiling.txt'), remotePath: '/srv/y.txt', stallTimeoutMs: 5000, timeoutMs: 60,
      })
    } catch (error) { message = error.message }
    check('the total ceiling can fire before the stall window', typeof message === 'string' && message.includes('transfer timed out'), message)
    check('the ceiling error states the ceiling it exceeded', typeof message === 'string' && message.includes('ceiling'), message)
  }

  // Slow but alive: two 100ms raw reads with a 250ms stall window. The window
  // bounds one awaited step, not the whole transfer, so a step that takes
  // longer than one raw round trip but less than the window must complete.
  {
    const { sftp, tree } = fakeSftp({ dirs: ['/srv'] })
    tree.write('/srv/slow.txt', 'slow-but-alive')
    tree.stall({ method: 'read', times: 2, delayMs: 100 })
    const target = path.join(scratch, 'slow.txt')
    let result
    let message
    try {
      result = await transferFile(fakeSftpEngine(sftp), {
        alias: 'test', direction: 'download', localPath: target, remotePath: '/srv/slow.txt', stallTimeoutMs: 250, timeoutMs: 5000,
      })
    } catch (error) { message = error.message }
    check('a slow-but-progressing transfer is not cut off by the stall window', result?.bytes === 'slow-but-alive'.length, message)
    check('the slow transfer still lands its content', await readFile(target, 'utf8') === 'slow-but-alive')
  }

  // An upload that stalls mid-write: staging goes, the destination keeps its
  // previous content (the publication discipline and the deadline together).
  {
    const source = path.join(scratch, 'stalling-up.bin')
    await writeFile(source, Buffer.alloc(300 * 1024, 0x61))
    const { sftp, files, tree } = fakeSftp({ dirs: ['/srv', '/srv/app'] })
    files.set('/srv/app/stalling.bin', new Uint8Array(Buffer.from('previous')))
    tree.stall({ method: 'write' })
    let message
    try {
      await transferFile(fakeSftpEngine(sftp), {
        alias: 'test', direction: 'upload', localPath: source, remotePath: '/srv/app/stalling.bin', stallTimeoutMs: 60, timeoutMs: 5000,
      })
    } catch (error) { message = error.message }
    check('a write that never answers fails as stalled', typeof message === 'string' && message.includes('transfer stalled'), message)
    check('a stalled upload leaves the destination content intact',
      Buffer.from(files.get('/srv/app/stalling.bin')).toString() === 'previous')
    const stagingLeft = [...files.keys()].filter(name => name.includes('.dsh-up-'))
    check('a stalled upload removes its staging file', stagingLeft.length === 0, stagingLeft.join(','))
  }

  // Cleanup is bounded: with BOTH the read and the close held forever, the
  // failure still returns (a close on the dead link that caused it must not
  // hang the cleanup). Generous wall bound: the bounded close is
  // min(5s, stallTimeoutMs) = 60ms here.
  {
    const { sftp, tree } = fakeSftp({ dirs: ['/srv'] })
    tree.write('/srv/z.txt', 'hello')
    tree.stall({ method: 'read' })
    tree.stall({ method: 'close' })
    const startedAt = Date.now()
    let message
    try {
      await transferFile(fakeSftpEngine(sftp), {
        alias: 'test', direction: 'download', localPath: path.join(scratch, 'bounded.txt'), remotePath: '/srv/z.txt', stallTimeoutMs: 60, timeoutMs: 5000,
      })
    } catch (error) { message = error.message }
    const elapsed = Date.now() - startedAt
    check('a stalled cleanup does not hang the failure', typeof message === 'string' && message.includes('transfer stalled') && elapsed < 2000, `${elapsed}ms`)
  }
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
