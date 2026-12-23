/**
 * The Host's own file capture must reach a remote file. The change tracker
 * opens a BARE remote path (`/home/dev/proj/a.ts`) for a remote cwd; this
 * suite pins the learned-namespace fix (`lib/fs/capture-paths.js`) and the
 * contract around it: before learning both captures are absent, after learning
 * the text is exactly the file's bytes, captures never dial, the mounted-root
 * and detached fences still apply, and only bytes under the cap enter a diff.
 *
 * Run: node tests/fs/capture-bridge-smoke.mjs
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createFakeSftp } from '../support/fake-sftp.mjs'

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

console.log('\n=== capture bridge smoke ===\n')

// `remote-fs.js` resolves `@deepseek-ai/dsh-fs` through requirePeer. The runner
// points DSH_CORE_ROOT at a peer root (the generated stubs when the assembly is
// not present); locally this file can be run directly, so reproduce that here.
if (process.env.DSH_CORE_ROOT) {
  process.env.DSH_PEER_ROOT = [process.env.DSH_CORE_ROOT, process.env.DSH_PEER_ROOT]
    .filter(Boolean)
    .join(path.delimiter)
}

const fsPromises = (await import('node:fs/promises')).default
const { RemoteFileSystem } = await import(pathToFileURL(path.join(pluginRoot, 'src/fs/remote-fs.js')).href)
const { installBuiltinBridge, uninstallBuiltinBridge } = await import(pathToFileURL(path.join(pluginRoot, 'src/fs/fs-shim.js')).href)
const { installRemoteShell, uninstallRemoteShell } = await import(pathToFileURL(path.join(pluginRoot, 'src/patch/patch-shell.js')).href)
const { installRemoteSubprocess, uninstallRemoteSubprocess } = await import(pathToFileURL(path.join(pluginRoot, 'src/patch/patch-subprocess.js')).href)
const {
  capturePathCount,
  captureTargetOf,
  forgetCaptureAlias,
  learnCapturePath,
  resetCapturePaths,
} = await import(pathToFileURL(path.join(pluginRoot, 'src/fs/capture-paths.js')).href)

const ALIAS = 'capbox'
const ROOT = '/home/dev/proj'
const WORKSPACE = `ssh://${ALIAS}${ROOT}`
const FILE = `${ROOT}/src/a.ts`
const SIBLING = `${ROOT}/README.md`
const CONTENT = 'export const a = 1\n'
const README = '# project\n'

/**
 * An engine over `fake-sftp`, with the two facts the capture path needs: a
 * `pool` of live records (so a read can use the channel without acquiring) and
 * a `generationOf()` counter. `acquire` is counted rather than implemented —
 * counting its calls IS the assertion "this capture dialled".
 */
function makeEngine ({ live = true, generation = 1, disabled = false, files = {} } = {}) {
  const { sftp } = createFakeSftp({ files })
  const calls = { acquire: 0, withSftp: 0 }
  const notes = []
  const record = { alias: ALIAS, sftp, broken: false, inFlight: 0, holds: 0, idleAt: Date.now() }
  const pool = new Map()
  if (live) pool.set(ALIAS, record)
  const engine = {
    pool,
    notes,
    calls,
    record,
    generation: generation,
    async acquire () {
      calls.acquire += 1
      if (!live) throw new Error('this capture must not dial')
      return record
    },
    async withSftp (_alias, operation) {
      calls.withSftp += 1
      if (!live) throw new Error('this capture must not dial')
      return await operation(sftp, record)
    },
    generationOf (alias) { return { alias, generation: engine.generation } },
    isDisabledTarget: () => disabled,
    async assertNotDisabled () {},
    diagnostics: { record (kind, message, detail) { notes.push({ kind, message, detail }) }, emit () {} },
  }
  return { engine, calls, notes }
}

/** A router instance the bridge's fences can consult, over one mounted root. */
function makeRouter (engine) {
  const router = Object.create(RemoteFileSystem.prototype)
  router.engine = engine
  router.roots = new Set([WORKSPACE])
  router.cache = new Map()
  return router
}

/**
 * The shape of `captureFile()`: one whole-file read, with ENOENT as "absent".
 * Emulating it (rather than calling the plugin's own helpers) keeps the test
 * honest about what the Host actually does.
 */
async function captureFile (target) {
  let handle
  try {
    handle = await fsPromises.open(target, 'r')
    const stats = await handle.stat()
    const buffer = Buffer.alloc(stats.size)
    await handle.read(buffer, 0, stats.size, 0)
    return { kind: 'text', text: buffer.toString('utf8') }
  } catch (error) {
    if (error?.code === 'ENOENT') return { kind: 'absent' }
    throw error
  } finally {
    await handle?.close?.().catch(() => {})
  }
}

/** `sameCapture()` from the Host: two absent captures compare equal. */
function sameCapture (left, right) {
  return left.kind === right.kind && (left.kind === 'absent' || left.text === right.text)
}

const quietLogger = { debug () {}, info () {}, warn () {} }

const home = mkdtempSync(path.join(tmpdir(), 'dsh-ws-capture-'))
try {
  // ---------------------------------------------------------------------
  // 1. The bug: with nothing learned, the Host's capture of a bare remote
  //    path is absent on both sides, and the two absents compare equal — the
  //    record is dropped. Nothing dialled, and nothing may.
  // ---------------------------------------------------------------------
  {
    resetCapturePaths()
    const { engine, calls } = makeEngine({ live: false, files: { [FILE]: CONTENT } })
    installBuiltinBridge({ engine, router: makeRouter(engine), logger: quietLogger })
    try {
      const before = await captureFile(FILE)
      const after = await captureFile(FILE)
      check('with nothing learned, a bare remote path captures as absent',
        before.kind === 'absent' && after.kind === 'absent', JSON.stringify([before, after]))
      check('...so both sides compare equal and the record is dropped (the reported bug)',
        sameCapture(before, after) === true)
      check('...and the capture did not dial the host', calls.acquire === 0 && calls.withSftp === 0,
        `acquire=${calls.acquire} withSftp=${calls.withSftp}`)
      check('...nor did it learn anything on its own', capturePathCount() === 0, String(capturePathCount()))
    } finally {
      uninstallBuiltinBridge()
    }
  }

  // ---------------------------------------------------------------------
  // 2. A shell command in an ssh:// workdir teaches the bridge that bare
  //    paths under it belong to that host, and the capture then serves the
  //    real bytes — without acquiring a connection.
  // ---------------------------------------------------------------------
  {
    resetCapturePaths()
    const { engine, calls } = makeEngine({ files: { [FILE]: CONTENT, [SIBLING]: README } })
    const shellService = {
      async execute () { throw new Error('the command itself is not what this check is about') },
    }
    installRemoteShell({ get: (name) => (name === 'shell' ? shellService : undefined) }, { engine, logger: quietLogger })
    try {
      // A failed command still ran in that workdir: the learning happens before
      // the command is executed.
      await shellService.execute({ workdir: WORKSPACE, command: 'true', argv: ['true'] }).catch(() => {})
      check('a command in an ssh:// workdir teaches the capture table',
        capturePathCount() > 0, JSON.stringify(captureTargetOf(FILE)))
      const target = captureTargetOf(FILE)
      check('...mapping the bare path to the right host and path',
        target?.alias === ALIAS && target?.remotePath === FILE, JSON.stringify(target))
      check('...including the parent directory, so siblings answer too',
        captureTargetOf(SIBLING)?.remotePath === SIBLING, JSON.stringify(captureTargetOf(SIBLING)))

      // The command itself may dial (a real run connects); the CAPTURES below
      // must not add to that count. Taking the baseline here is what makes the
      // assertion about the capture, not about the command.
      const baseline = calls.acquire
      installBuiltinBridge({ engine, router: makeRouter(engine), logger: quietLogger })
      try {
        const before = await captureFile(FILE)
        const sibling = await captureFile(SIBLING)
        check('the capture now returns the file text', before.kind === 'text' && before.text === CONTENT,
          JSON.stringify(before))
        check('...byte-for-byte, not a re-encoded approximation',
          before.kind === 'text' && Buffer.from(before.text, 'utf8').equals(Buffer.from(CONTENT, 'utf8')))
        check('...and a sibling under the workspace root too', sibling.kind === 'text' && sibling.text === README,
          JSON.stringify(sibling))
        check('the capture acquired nothing', calls.acquire === baseline, `acquire=${calls.acquire} baseline=${baseline}`)
        check('...and opened no second channel beyond the pooled one', calls.withSftp === 0,
          `withSftp=${calls.withSftp}`)
        check('an open handle reports the file size', await (async () => {
          const handle = await fsPromises.open(FILE, 'r')
          try {
            const stats = await handle.stat()
            return stats.size === Buffer.byteLength(CONTENT) && stats.isFile() === true
          } finally { await handle.close() }
        })().catch(() => false))
        check('an opened handle can read the text back', await (async () => {
          const handle = await fsPromises.open(FILE, 'r')
          try { return (await handle.readFile()).toString('utf8') === CONTENT } finally { await handle.close() }
        })().catch(() => false))
        const absent = await captureFile(`${ROOT}/src/missing.ts`)
        check('a path under the learned prefix that does not exist is still absent, not invented',
          absent.kind === 'absent', JSON.stringify(absent))
      } finally {
        uninstallBuiltinBridge()
      }
    } finally {
      uninstallRemoteShell(shellService)
    }
  }

  // ---------------------------------------------------------------------
  // 3. The subprocess half registers the same thing (git runs there, and its
  //    `-C ssh://…` cwd is a different call site from the shell one).
  // ---------------------------------------------------------------------
  {
    resetCapturePaths()
    const { engine } = makeEngine({ files: { [FILE]: CONTENT } })
    const subprocessService = {
      spawn () { throw new Error('the spawn itself is not what this check is about') },
    }
    installRemoteSubprocess({ get: (name) => (name === 'subprocess' ? subprocessService : undefined) }, { engine, logger: quietLogger })
    try {
      // The spec is deliberately minimally valid: the learning happens before
      // the router validates or runs anything, and the throw afterwards is this
      // double having no channel — not a learning failure.
      try { subprocessService.spawn({ cwd: WORKSPACE, argv: ['git', 'status'], graceMs: 1000 }) } catch { /* expected */ }
      check('an ssh:// subprocess cwd is learned too', captureTargetOf(FILE)?.alias === ALIAS,
        JSON.stringify(captureTargetOf(FILE)))
    } finally {
      uninstallRemoteSubprocess(subprocessService)
    }
  }

  // ---------------------------------------------------------------------
  // 4. No live connection: the identity probe answers without connecting, and
  //    the content read is a plain ENOENT. Neither may dial — a capture runs
  //    while the Host renders a panel, not because the user asked for a host.
  // ---------------------------------------------------------------------
  {
    resetCapturePaths()
    learnCapturePath(ALIAS, ROOT, 0)
    const { engine, calls } = makeEngine({ live: false, files: { [FILE]: CONTENT } })
    installBuiltinBridge({ engine, router: makeRouter(engine), logger: quietLogger })
    try {
      let stats
      let statCode
      try { stats = await fsPromises.stat(FILE) } catch (error) { statCode = error?.code }
      check('with no live connection, stat answers a synthetic directory',
        stats?.isDirectory?.() === true, statCode === undefined ? 'no stats' : String(statCode))
      let code
      try { await fsPromises.readFile(FILE) } catch (error) { code = error?.code }
      check('...while a content read is ENOENT', code === 'ENOENT', String(code))
      let openCode
      try { await fsPromises.open(FILE, 'r') } catch (error) { openCode = error?.code }
      check('...and an open is ENOENT too', openCode === 'ENOENT', String(openCode))
      check('none of those dialled', calls.acquire === 0 && calls.withSftp === 0,
        `acquire=${calls.acquire} withSftp=${calls.withSftp}`)
    } finally {
      uninstallBuiltinBridge()
    }
  }

  // ---------------------------------------------------------------------
  // 5. A learned prefix is a namespace, not reach: the mounted-root fence and
  //    the detached-workspace fence still decide what may be read.
  // ---------------------------------------------------------------------
  {
    resetCapturePaths()
    learnCapturePath(ALIAS, ROOT, 0)
    {
      // Learning the cwd also learns its parent, so this path matches a
      // learned prefix — but it is outside every mounted root.
      const { engine, calls } = makeEngine({ files: { '/home/dev/other/x.ts': 'x\n' } })
      installBuiltinBridge({ engine, router: makeRouter(engine), logger: quietLogger })
      try {
        let code
        try { await fsPromises.readFile('/home/dev/other/x.ts') } catch (error) { code = error?.code }
        check('a learned prefix outside every mounted root is not read', code === 'ENOENT', String(code))
        check('...and it did not dial for it', calls.acquire === 0 && calls.withSftp === 0,
          `acquire=${calls.acquire} withSftp=${calls.withSftp}`)
      } finally {
        uninstallBuiltinBridge()
      }
    }
    {
      const { engine } = makeEngine({ disabled: true, files: { [FILE]: CONTENT } })
      installBuiltinBridge({ engine, router: makeRouter(engine), logger: quietLogger })
      try {
        let code
        try { await fsPromises.readFile(FILE) } catch (error) { code = error?.code }
        check('a detached workspace refuses the capture read (EPERM)', code === 'EPERM', String(code))
        let openCode
        try { await fsPromises.open(FILE, 'r') } catch (error) { openCode = error?.code }
        check('...and the open too', openCode === 'EPERM', String(openCode))
      } finally {
        uninstallBuiltinBridge()
      }
    }
  }

  // ---------------------------------------------------------------------
  // 6. Size cap: a file over 256 KiB opens fine, but a whole-file read refuses
  //    with EFBIG rather than giving the diff a truncated buffer.
  // ---------------------------------------------------------------------
  {
    resetCapturePaths()
    learnCapturePath(ALIAS, ROOT, 0)
    const big = Buffer.alloc(256 * 1024 + 1, 0x61)
    const atLimit = Buffer.alloc(256 * 1024, 0x62)
    const { engine } = makeEngine({
      files: { [`${ROOT}/big.ts`]: big, [`${ROOT}/limit.ts`]: atLimit },
    })
    installBuiltinBridge({ engine, router: makeRouter(engine), logger: quietLogger })
    try {
      const oversize = await (async () => {
        const handle = await fsPromises.open(`${ROOT}/big.ts`, 'r')
        try {
          const stats = await handle.stat()
          let code
          try { await handle.readFile() } catch (error) { code = error?.code }
          return { size: stats.size, code }
        } finally { await handle.close() }
      })().catch(() => ({ absent: true }))
      check('a file over the cap opens successfully', oversize.size === big.length, JSON.stringify(oversize))
      check('...but reading it whole is EFBIG', oversize.code === 'EFBIG', String(oversize.code))
      let directCode
      try { await fsPromises.readFile(`${ROOT}/big.ts`) } catch (error) { directCode = error?.code }
      check('readFile of an oversized file refuses the same way', directCode === 'EFBIG', String(directCode))
      const ok = await fsPromises.readFile(`${ROOT}/limit.ts`).catch(() => undefined)
      check('a file at the cap still reads', ok?.length === atLimit.length && ok.length === 256 * 1024,
        String(ok?.length))
    } finally {
      uninstallBuiltinBridge()
    }
  }

  // ---------------------------------------------------------------------
  // 7. Local paths are untouched — the bridge's regression floor is that a
  //    local read is byte-identical to the builtin's.
  // ---------------------------------------------------------------------
  {
    resetCapturePaths()
    const localFile = path.join(home, 'local.txt')
    const localBytes = Buffer.from([0x68, 0x69, 0x0a, 0xff, 0x00])
    writeFileSync(localFile, localBytes)
    const { engine, calls } = makeEngine({ files: { [FILE]: CONTENT } })
    installBuiltinBridge({ engine, router: makeRouter(engine), logger: quietLogger })
    try {
      const bytes = await fsPromises.readFile(localFile)
      check('a local read is byte-identical with the bridge installed',
        Buffer.compare(bytes, localBytes) === 0, bytes.toString('hex'))
      const text = await fsPromises.readFile(localFile, 'utf8')
      check('...and honors the requested encoding', text === localBytes.toString('utf8'))
      const stats = await fsPromises.stat(localFile)
      check('a local stat is served by the builtin', stats.isFile() === true && stats.size === localBytes.length)
      check('local traffic never touched the remote engine', calls.acquire === 0 && calls.withSftp === 0,
        `acquire=${calls.acquire} withSftp=${calls.withSftp}`)
    } finally {
      uninstallBuiltinBridge()
    }
  }

  // ---------------------------------------------------------------------
  // 8. Generation: a prefix learned on a connection that is gone is stale, and
  //    answering from it could read another session's file. Drop it instead.
  // ---------------------------------------------------------------------
  {
    resetCapturePaths()
    const { engine, calls } = makeEngine({ generation: 1, files: { [FILE]: CONTENT } })
    learnCapturePath(ALIAS, ROOT, 1)
    installBuiltinBridge({ engine, router: makeRouter(engine), logger: quietLogger })
    try {
      check('a prefix learned in the live generation answers',
        (await captureFile(FILE)).kind === 'text')
      engine.generation = 2
      const stale = await captureFile(FILE)
      check('after a reconnect, the stale prefix no longer answers', stale.kind === 'absent',
        JSON.stringify(stale))
      check('...and the stale entry is gone from the table',
        captureTargetOf(FILE) === undefined, JSON.stringify(captureTargetOf(FILE)))
      check('...without dialling to re-check it', calls.acquire === 0, `acquire=${calls.acquire}`)
    } finally {
      uninstallBuiltinBridge()
    }
  }

  // ---------------------------------------------------------------------
  // 9. Ambiguity: two hosts claiming the same absolute prefix must read
  //    NOTHING. A wrong guess would put another machine's file into a diff.
  // ---------------------------------------------------------------------
  {
    resetCapturePaths()
    const { engine, calls } = makeEngine({ files: { [FILE]: CONTENT } })
    learnCapturePath(ALIAS, ROOT, 0)
    learnCapturePath('otherbox', ROOT, 0)
    installBuiltinBridge({ engine, router: makeRouter(engine), logger: quietLogger })
    try {
      check('a path claimed by two hosts maps to neither', captureTargetOf(FILE) === undefined,
        JSON.stringify(captureTargetOf(FILE)))
      const capture = await captureFile(FILE)
      check('...so the capture stays absent rather than guessing', capture.kind === 'absent',
        JSON.stringify(capture))
      check('...and does not dial either host', calls.acquire === 0, `acquire=${calls.acquire}`)
      forgetCaptureAlias('otherbox')
      check('dropping one claim restores an unambiguous answer',
        captureTargetOf(FILE)?.alias === ALIAS, JSON.stringify(captureTargetOf(FILE)))
    } finally {
      uninstallBuiltinBridge()
    }
  }

  // ---------------------------------------------------------------------
  // 10. Diagnostics: the degradation is only reported while the table is empty.
  //     Once a path is learned, a capture miss is ordinary and must not be an
  //     event — a permanent alarm for a panel that works is its own bug.
  // ---------------------------------------------------------------------
  {
    const notesFor = async (learn) => {
      resetCapturePaths()
      if (learn) learnCapturePath(ALIAS, ROOT, 0)
      const notes = []
      const engine = {
        diagnostics: { record: (kind, message, detail) => notes.push({ kind, message, detail }) },
        withSftp: async () => { throw new Error('this double has no SFTP') },
        async assertNotDisabled () {},
        isDisabledTarget: () => false,
      }
      const router = new RemoteFileSystem({ engine })
      router.addRoot(ALIAS, ROOT)
      const target = { targetKey: `ssh://${ALIAS}${ROOT}/notes.txt`, displayPath: `ssh://${ALIAS}${ROOT}/notes.txt` }
      const policy = { mode: 'danger-full-access', workspaceRoot: WORKSPACE }
      await router.writeText(target, 'x', undefined, undefined, policy).catch(() => {})
      return notes
    }
    const empty = await notesFor(false)
    check('with an empty capture table, a remote write reports the one-time degradation',
      empty.length === 1 && empty[0]?.kind === 'degraded', JSON.stringify(empty))
    check('...and says what the user should do (run a command)', /run a command/ui.test(String(empty[0]?.message)),
      String(empty[0]?.message))
    const learned = await notesFor(true)
    check('once a path is learned, the same write reports no degradation',
      learned.length === 0, JSON.stringify(learned))
  }

  // ---------------------------------------------------------------------
  // 11. copyFile with doubled spellings: the source's bytes and the mirror's
  //     host must come from the SAME folded parse. Reading from the inner host
  //     while staging the change-tracker mirror on the outer one would put the
  //     bytes on a machine that cannot use them.
  // ---------------------------------------------------------------------
  {
    const aliases = []
    const { sftp, tree } = createFakeSftp({
      files: { '/home/dev/proj/src/a.ts': 'from the inner host\n' },
      dirs: ['/home/dev/proj', '/home/dev/proj/src'],
    })
    const engine = {
      async withSftp (alias, work) {
        aliases.push(alias)
        return await work(sftp, { alias })
      },
      isDisabledTarget: () => false,
      diagnostics: { record () {} },
    }
    // A real instance: the write path invalidates metadata through a private
    // method, which an object built with `Object.create` cannot call.
    const router = new RemoteFileSystem({ engine })
    router.roots.add('ssh://otherbox/home/dev/proj')
    const realTmp = realpathSync(tmpdir())
    const scratch = mkdtempSync(path.join(realTmp, 'dsh-ws-mirror-'))
    const destination = path.join(scratch, 'staged.txt')
    const doubledSource = `ssh://${ALIAS}${ROOT}/ssh://otherbox/home/dev/proj/src/a.ts`
    const doubledDestination = `ssh://${ALIAS}${ROOT}/ssh://otherbox/home/dev/proj/dst.txt`
    installBuiltinBridge({ engine, router, logger: quietLogger })
    try {
      await fsPromises.copyFile(doubledSource, destination)
      check('a doubled remote source reads by its innermost host',
        aliases.length >= 2 && aliases.every(alias => alias === 'otherbox'), JSON.stringify(aliases))
      check('...and the local copy holds the inner host bytes',
        await fsPromises.readFile(destination, 'utf8') === 'from the inner host\n')
      const relative = path.relative(realTmp, destination).split(path.sep).join('/')
      // The mirror table lowercases host paths on Windows, as the plugin does.
      const mirrorPath = `/tmp/${process.platform === 'win32' ? relative.toLowerCase() : relative}`
      check('...and the scratch mirror lands on that same inner host',
        tree.has(mirrorPath) && tree.read(mirrorPath) === 'from the inner host\n',
        JSON.stringify({ mirrorPath, calls: tree.calls.slice(-8) }))

      const localSource = path.join(scratch, 'local.txt')
      writeFileSync(localSource, 'from the host\n')
      const before = aliases.length
      await fsPromises.copyFile(localSource, doubledDestination)
      const targetAliases = aliases.slice(before)
      check('a doubled remote destination writes to its innermost host',
        targetAliases.length === 1 && targetAliases[0] === 'otherbox', JSON.stringify(targetAliases))
      check('...and lands at the folded remote path',
        tree.has('/home/dev/proj/dst.txt') && tree.read('/home/dev/proj/dst.txt') === 'from the host\n')
    } finally {
      uninstallBuiltinBridge()
      rmSync(scratch, { recursive: true, force: true })
    }
  }
} finally {
  uninstallBuiltinBridge()
  resetCapturePaths()
  rmSync(home, { recursive: true, force: true })
}

// ---------------------------------------------------------------------
// 13. $DSH_HOME is a hard rail: the learned table is a remote namespace and
//     the local DSH home (sessions, credentials, plugin state) is never part
//     of it. A workspace mounted at `ssh://box/root` must not teach `/root`,
//     and an entry that still covers `$DSH_HOME` must never answer for it.
// ---------------------------------------------------------------------
console.log('\n[$DSH_HOME hard rail]')
{
  resetCapturePaths()
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = '/srv/dsh-home'
  try {
    // A workspace at ssh://box/srv/dsh-home (the home itself).
    learnCapturePath(ALIAS, '/srv/dsh-home', 0)
    check('the home itself is never learned', capturePathCount() === 0, String(capturePathCount()))

    // A workspace at ssh://box/srv (an ancestor of the home): the parent rule
    // would have learned /srv and `/srv/dsh-home` from the cwd itself.
    learnCapturePath(ALIAS, '/srv', 0)
    check('an ancestor that covers the home is never learned',
      capturePathCount() === 0, String(capturePathCount()))

    // The concrete accident: ssh://box/root teaches `/root` through its own cwd
    // and through the parent rule.
    process.env.DSH_HOME = '/root/.dsh'
    learnCapturePath(ALIAS, '/root', 0)
    check('a workspace at /root never teaches /root', capturePathCount() === 0, String(capturePathCount()))
    check('...so the default DSH home cannot be bridged',
      captureTargetOf('/root/.dsh/sessions/x.jsonl', { generationOf: () => 0 }) === undefined)

    // A workspace inside the home must not be learned either.
    process.env.DSH_HOME = '/srv/dsh-home'
    learnCapturePath(ALIAS, '/srv/dsh-home/plugins', 0)
    check('a workspace inside the home is never learned', capturePathCount() === 0, String(capturePathCount()))

    // The lookup rail: force entries into the table as an older build could
    // have left them, then prove captureTargetOf refuses to answer for the home.
    globalThis[Symbol.for('dsh-ssh-workspace.capture-paths')].byAlias.set(ALIAS, new Map([
      ['/srv', { generation: 0, learnedAt: Date.now() }],
    ]))
    check('a stale prefix above the home does not answer for the home',
      captureTargetOf('/srv/dsh-home/sessions/x.jsonl', { generationOf: () => 0 }) === undefined,
      JSON.stringify(captureTargetOf('/srv/dsh-home/sessions/x.jsonl', { generationOf: () => 0 })))
    check('...nor for the home itself',
      captureTargetOf('/srv/dsh-home', { generationOf: () => 0 }) === undefined)
    check('...while a sibling outside the home still answers',
      captureTargetOf('/srv/other/a.ts', { generationOf: () => 0 })?.alias === ALIAS,
      JSON.stringify(captureTargetOf('/srv/other/a.ts', { generationOf: () => 0 })))

    // A home that is not POSIX-absolute (Windows layout) leaves the rule inert
    // rather than crashing or matching a prefix that cannot be its own.
    process.env.DSH_HOME = 'C:\\Users\\me\\.dsh'
    resetCapturePaths()
    learnCapturePath(ALIAS, ROOT, 0)
    check('a non-POSIX home does not break ordinary learning',
      captureTargetOf(FILE, { generationOf: () => 0 })?.alias === ALIAS,
      JSON.stringify(captureTargetOf(FILE, { generationOf: () => 0 })))

    // A path-normalized spelling of the home is the same home.
    process.env.DSH_HOME = '/srv/dsh-home/'
    resetCapturePaths()
    learnCapturePath(ALIAS, '/srv/dsh-home', 0)
    check('a trailing slash on DSH_HOME still guards the same tree',
      capturePathCount() === 0)
    check('...and a dotted spelling of the home cannot slip past the lookup',
      captureTargetOf('/srv/dsh-home/./sessions/x.jsonl', { generationOf: () => 0 }) === undefined)

    // The Host resolves a configured home with `resolve(expandHomePath(x))`, so
    // `~/.dsh2` and a relative value must guard where the Host actually lands.
    // Only a POSIX host can land on a POSIX spelling; on Windows the same
    // spellings resolve to a drive path and the rule stays deliberately inert.
    if (process.platform !== 'win32') {
      const userHome = homedir()

      process.env.DSH_HOME = '~/.dsh2'
      resetCapturePaths()
      learnCapturePath(ALIAS, `${userHome}/.dsh2/plugins`, 0)
      check('a tilde in DSH_HOME guards the expanded home',
        capturePathCount() === 0, String(capturePathCount()))
      learnCapturePath(ALIAS, `${userHome}/other`, 0)
      check('...without blocking an unrelated workspace under the same user home',
        captureTargetOf(`${userHome}/other/a.ts`, { generationOf: () => 0 })?.alias === ALIAS)
      check('...while the ancestor of the home is still never learned',
        capturePathCount() === 1, String(capturePathCount()))

      process.env.DSH_HOME = '~'
      resetCapturePaths()
      learnCapturePath(ALIAS, userHome, 0)
      check("DSH_HOME='~' guards the user home itself",
        capturePathCount() === 0, String(capturePathCount()))

      process.env.DSH_HOME = 'relative/dsh-home'
      resetCapturePaths()
      learnCapturePath(ALIAS, path.resolve('relative/dsh-home'), 0)
      check('a relative DSH_HOME guards the cwd-resolved home',
        capturePathCount() === 0, String(capturePathCount()))

      delete process.env.DSH_HOME
      resetCapturePaths()
      learnCapturePath(ALIAS, userHome, 0)
      check('with DSH_HOME unset the default ~/.dsh guards the user home',
        capturePathCount() === 0, String(capturePathCount()))

      // A symlinked home is reached by its physical spelling too.
      const scratch = mkdtempSync(path.join(tmpdir(), 'capture-home-'))
      try {
        const physicalHome = path.join(scratch, 'real-home')
        const linkHome = path.join(scratch, 'link-home')
        mkdirSync(physicalHome)
        symlinkSync(physicalHome, linkHome, 'dir')
        const physical = realpathSync(physicalHome)
        process.env.DSH_HOME = linkHome
        resetCapturePaths()
        learnCapturePath(ALIAS, physical, 0)
        check('a symlinked DSH_HOME also guards its physical spelling',
          capturePathCount() === 0, String(capturePathCount()))
        globalThis[Symbol.for('dsh-ssh-workspace.capture-paths')].byAlias.set(ALIAS, new Map([
          [physical, { generation: 0, learnedAt: Date.now() }],
        ]))
        check('...and captureTargetOf refuses a stale prefix at the physical spelling',
          captureTargetOf(`${physical}/sessions/x.jsonl`, { generationOf: () => 0 }) === undefined)
      } finally {
        rmSync(scratch, { recursive: true, force: true })
      }
    } else {
      // The Windows equivalents of the POSIX checks above: the same spellings
      // resolve to a drive path, which the POSIX-only bare table can never
      // shadow, so ordinary learning and lookup keep working.
      for (const spelling of ['~/.dsh2', 'relative/dsh-home', '~']) {
        process.env.DSH_HOME = spelling
        resetCapturePaths()
        learnCapturePath(ALIAS, ROOT, 0)
        check(`DSH_HOME=${JSON.stringify(spelling)} resolves to a Windows path and leaves the guard inert`,
          capturePathCount() === 2, String(capturePathCount()))
        check(`...so ordinary capture lookup still answers for ${JSON.stringify(spelling)}`,
          captureTargetOf(FILE, { generationOf: () => 0 })?.alias === ALIAS)
      }
      delete process.env.DSH_HOME
      resetCapturePaths()
      learnCapturePath(ALIAS, ROOT, 0)
      check('with DSH_HOME unset the default Windows home leaves the guard inert',
        capturePathCount() === 2, String(capturePathCount()))
      check('...so ordinary capture lookup still answers',
        captureTargetOf(FILE, { generationOf: () => 0 })?.alias === ALIAS)
    }

    // A home of `/` is the whole POSIX tree: every candidate lies inside it,
    // so nothing can be learned and no stale prefix may answer.
    process.env.DSH_HOME = '/'
    resetCapturePaths()
    learnCapturePath(ALIAS, ROOT, 0)
    check("DSH_HOME='/' protects the whole POSIX tree from learning",
      capturePathCount() === 0, String(capturePathCount()))
    globalThis[Symbol.for('dsh-ssh-workspace.capture-paths')].byAlias.set(ALIAS, new Map([
      [ROOT, { generation: 0, learnedAt: Date.now() }],
    ]))
    check("...and captureTargetOf refuses a stale prefix inside it",
      captureTargetOf(FILE, { generationOf: () => 0 }) === undefined)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    resetCapturePaths()
  }
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
