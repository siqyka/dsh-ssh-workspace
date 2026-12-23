/**
 * Packed directory transfers: one tar stream each way.
 *
 * The per-file walk this replaces is correct and slow. What a fast path can
 * quietly get wrong is everything the slow path got right on the way through,
 * so this suite is written around those properties rather than around "the
 * bytes arrived":
 *
 *  - **`refuse` still fails before a single byte is written.** A tree transfer
 *    knows its whole member list up front, so the conflict decision is taken for
 *    every member first; the test asserts the host saw no write at all.
 *  - **Nothing can leave the destination.** A download archive with a `../`
 *    member aborts, and the destination stays untouched.
 *  - **A half-received archive is never unpacked**, and the staging files are
 *    removed whether the transfer succeeded or not.
 *  - **Verification compares the ARCHIVE**, and says so, because that is a
 *    weaker claim than "every file matches" and must not be mistaken for it.
 *
 * The host double (`tests/support/packed-host.mjs`) unpacks the real archive
 * with the plugin's own reader, so "the tree arrived" is asserted against the
 * bytes that were sent.
 *
 * Run: node tests/transfer/transfer-packed-smoke.mjs
 */

import { mkdir, mkdtemp, readdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const coreRoot = process.env.DSH_CORE_ROOT
if (!coreRoot) {
  console.log('\n=== transfer packed smoke ===\n')
  console.log('  SKIP  DSH_CORE_ROOT is not set (needs @deepseek-ai/dsh-fs)')
  console.log('\n=== 0 passed, 0 failed, 1 suite skipped ===')
  process.exit(0)
}
process.env.DSH_PEER_ROOT = [coreRoot, process.env.DSH_PEER_ROOT].filter(Boolean).join(path.delimiter)

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const {
  PACKED_MAX_BYTES,
  PACKED_MAX_MEMBERS,
  TREE_MODES,
  chooseTreeMode,
  packedDownload,
  packedUpload,
  transferTree,
} = await import(pathToFileURL(path.join(pluginRoot, 'src/transfer/packed.js')).href)

const { createPackedHost, manyMemberArchive } = await import('../support/packed-host.mjs')
const { tarHeader } = await import(pathToFileURL(path.join(pluginRoot, 'src/transfer/archive.js')).href)

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

/** Resolve with the rejection, or undefined — for "this must throw" checks. */
async function refusal (promise) {
  try { await promise; return undefined } catch (error) { return error }
}

/** A throwaway local tree seeded with `{ relPath: content }`. */
async function localTree (files = {}, base = tmpdir()) {
  const root = await mkdtemp(path.join(base, 'dsh-packed-case-'))
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, rel)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
  }
  return root
}

/** Names in one local directory, for "no staging was left behind" checks. */
async function names (directory) {
  return new Set(await readdir(directory).catch(() => []))
}

console.log('\n=== transfer packed smoke ===\n')

const scratch = await mkdtemp(path.join(tmpdir(), 'dsh-packed-cases-'))
/** Every local tree this suite makes lives here, so a staging sibling has one home. */
const caseTree = (files = {}) => localTree(files, scratch)
try {
  // --- upload: one stream, then the host unpacks it ------------------------
  {
    const local = await caseTree({ 'a.txt': 'alpha', 'sub/b.txt': 'beta' })
    const host = createPackedHost({ dirs: ['/srv', '/srv/dest'] })
    const result = await packedUpload(host.engine, { alias: 'packed', localPath: local, remotePath: '/srv/dest' })
    check('an upload reports the packed mode', result.mode === 'packed', String(result.mode))
    check('an upload counts files, not directories', result.files === 2, String(result.files))
    check('an upload reports the unpacked byte count', result.bytes === 'alpha'.length + 'beta'.length, String(result.bytes))
    check('an upload says resume is not supported in packed mode', result.resumeSupported === false, String(result.resumeSupported))
    check('the destination holds the uploaded file', host.tree.read('/srv/dest/a.txt') === 'alpha')
    check('the destination holds the nested file', host.tree.read('/srv/dest/sub/b.txt') === 'beta')
    check('the empty local tree produced no stray members', host.extractedMembers.every(name => !name.includes('.dsh-up-')), JSON.stringify(host.extractedMembers))
    check('the upload issued exactly one unpack command', host.execCommands().filter(cmd => cmd.startsWith('tar -xf')).length === 1, JSON.stringify(host.execCommands()))
    const leftovers = [...host.files.keys()].filter(file => file.includes('.dsh-up-'))
    check('the staging archive is removed after a successful unpack', leftovers.length === 0, JSON.stringify(leftovers))
    check('the double saw no command it did not expect', host.unknown.length === 0, JSON.stringify(host.unknown))
    await rm(local, { recursive: true, force: true })
  }

  // --- upload: empty directories are part of the tree ----------------------
  {
    const local = await localTree({ 'full.txt': 'x' })
    await mkdir(path.join(local, 'empty'), { recursive: true })
    const host = createPackedHost({ dirs: ['/srv', '/srv/dest'] })
    await packedUpload(host.engine, { alias: 'packed', localPath: local, remotePath: '/srv/dest' })
    check('an empty directory survives the packed transfer', host.tree.isDir('/srv/dest/empty'), JSON.stringify([...host.dirs]))
    check('the archive carries the directory member too', host.extractedMembers.includes('empty'), JSON.stringify(host.extractedMembers))
    // `tar -xf` applies the member mode verbatim, so a directory member without
    // an execute bit produces a tree nobody can walk into. Measured on a real
    // host before the fix: a Windows upload sent `0o666` for every member and
    // the nested files became unreachable.
    const directoryModes = host.extractedModes.filter(member => member.type === 'directory')
    check('every directory member is traversable', directoryModes.length > 0 && directoryModes.every(member => (member.mode & 0o100) !== 0),
      JSON.stringify(directoryModes.map(member => [member.path, member.mode.toString(8)])))
    if (process.platform === 'win32') {
      const fileModes = host.extractedModes.filter(member => member.type === 'file')
      check('a Windows upload sends the conventional pair, not 0o666',
        directoryModes.every(member => member.mode === 0o755) && fileModes.every(member => member.mode === 0o644),
        JSON.stringify(host.extractedModes.map(member => [member.path, member.mode.toString(8)])))
    }
    await rm(local, { recursive: true, force: true })
  }

  // --- refuse: nothing is written, including the staging archive -----------
  {
    const local = await caseTree({ 'a.txt': 'new', 'b.txt': 'new' })
    const host = createPackedHost({ dirs: ['/srv', '/srv/dest'], files: [['/srv/dest/a.txt', 'old']] })
    const error = await refusal(packedUpload(host.engine, { alias: 'packed', localPath: local, remotePath: '/srv/dest', onConflict: 'refuse' }))
    check('refuse aborts a packed upload', error !== undefined, String(error))
    check('refuse names the conflicting destination', /already exists/u.test(String(error?.message)) && String(error?.message).includes('/srv/dest/a.txt'), String(error?.message))
    check('refuse moved no bytes to the host', host.tree.writes === 0, String(host.tree.writes))
    check('refuse left no staging archive', [...host.files.keys()].every(file => !file.includes('.dsh-up-')), JSON.stringify([...host.files.keys()]))
    check('refuse left the existing file untouched', host.tree.read('/srv/dest/a.txt') === 'old')
    await rm(local, { recursive: true, force: true })
  }

  // --- skip: the file is not packed at all --------------------------------
  {
    const local = await caseTree({ 'keep.txt': 'same', 'skip.txt': 'later' })
    const host = createPackedHost({ dirs: ['/srv', '/srv/dest'], files: [['/srv/dest/skip.txt', 'earlier']] })
    const result = await packedUpload(host.engine, { alias: 'packed', localPath: local, remotePath: '/srv/dest', onConflict: 'skip' })
    check('skip counts the skipped member', result.skipped === 1, String(result.skipped))
    check('skip does not pack the skipped member', !host.extractedMembers.includes('skip.txt'), JSON.stringify(host.extractedMembers))
    check('skip leaves the existing file alone', host.tree.read('/srv/dest/skip.txt') === 'earlier')
    check('skip still packs everything else', host.tree.read('/srv/dest/keep.txt') === 'same')
    await rm(local, { recursive: true, force: true })
  }

  // --- rename: the archive carries the new spelling -----------------------
  {
    const local = await caseTree({ 'taken.txt': 'mine' })
    const host = createPackedHost({ dirs: ['/srv', '/srv/dest'], files: [['/srv/dest/taken.txt', 'theirs']] })
    const result = await packedUpload(host.engine, { alias: 'packed', localPath: local, remotePath: '/srv/dest', onConflict: 'rename' })
    check('rename keeps the original file', host.tree.read('/srv/dest/taken.txt') === 'theirs')
    const renamed = host.paths().filter(file => file.startsWith('/srv/dest/taken') && file !== '/srv/dest/taken.txt')
    check('rename writes the copy under a free name', renamed.length === 1 && host.tree.read(renamed[0]) === 'mine', JSON.stringify(renamed))
    check('rename counts the renamed file as transferred', result.files === 1, String(result.files))
    await rm(local, { recursive: true, force: true })
  }

  // --- a broken remote tar is reported, not retried per file --------------
  {
    const local = await caseTree({ 'a.txt': 'alpha' })
    const host = createPackedHost({ dirs: ['/srv', '/srv/dest'] })
    host.extractFailure = 'tar: unrecognized option'
    const error = await refusal(packedUpload(host.engine, { alias: 'packed', localPath: local, remotePath: '/srv/dest' }))
    check('a failing remote tar surfaces as an error', error !== undefined, String(error))
    check('the error names the failing step', /unpacking the archive failed/u.test(String(error?.message)), String(error?.message))
    check('the error carries the last stderr line', String(error?.message).includes('unrecognized option'), String(error?.message))
    check('a failed unpack still removes the staging archive', [...host.files.keys()].every(file => !file.includes('.dsh-up-')), JSON.stringify([...host.files.keys()]))
    await rm(local, { recursive: true, force: true })
  }

  // --- verify: the ARCHIVE is compared, and the result says so ------------
  {
    const local = await caseTree({ 'a.txt': 'alpha' })
    const host = createPackedHost({ dirs: ['/srv', '/srv/dest'] })
    const result = await packedUpload(host.engine, { alias: 'packed', localPath: local, remotePath: '/srv/dest', verify: true })
    check('verify reports the archive mode', result.verified?.mode === 'archive', JSON.stringify(result.verified))
    check('verify passes when both digests agree', result.verified?.matches === true, JSON.stringify(result.verified))
    check('verify says the whole archive was compared', /whole tar archive/u.test(String(result.verified?.detail)), String(result.verified?.detail))

    const brokenHost = createPackedHost({ dirs: ['/srv', '/srv/dest'] })
    brokenHost.digestOverride = '0'.repeat(64)
    const error = await refusal(packedUpload(brokenHost.engine, { alias: 'packed', localPath: local, remotePath: '/srv/dest', verify: true }))
    check('a digest mismatch aborts the upload', error !== undefined, String(error))
    check('a digest mismatch is reported as different bytes', /different bytes/u.test(String(error?.message)), String(error?.message))
    check('a digest mismatch leaves the destination unwritten', brokenHost.tree.has('/srv/dest/a.txt') === false, JSON.stringify([...brokenHost.files.keys()]))
    await rm(local, { recursive: true, force: true })
  }

  // --- the ceilings are refusals, not partial transfers -------------------
  {
    const local = await localTree({ 'sparse.bin': '' })
    // A sparse file: `stat` reports the size without the disk cost, which is all
    // the ceiling check reads.
    await truncate(path.join(local, 'sparse.bin'), PACKED_MAX_BYTES + 1)
    const host = createPackedHost({ dirs: ['/srv', '/srv/dest'] })
    const error = await refusal(packedUpload(host.engine, { alias: 'packed', localPath: local, remotePath: '/srv/dest' }))
    check('a tree over the byte ceiling is refused before any write', error !== undefined && /limited to/u.test(String(error?.message)), String(error?.message))
    check('the byte ceiling names the cap', String(error?.message).includes(String(PACKED_MAX_BYTES)), String(error?.message))
    check('a refused tree touched the host zero times', host.tree.writes === 0 && host.execCommands().length === 0, `${host.tree.writes}/${host.execCommands().length}`)
    await rm(local, { recursive: true, force: true })
  }

  // --- download: one stream, unpacked locally, then placed ---------------
  {
    const destination = await caseTree({})
    const host = createPackedHost({
      dirs: ['/srv', '/srv/src'],
      files: [['/srv/src/a.txt', 'alpha'], ['/srv/src/sub/b.txt', 'beta']],
    })
    const result = await packedDownload(host.engine, { alias: 'packed', remotePath: '/srv/src', localPath: destination })
    check('a download reports the packed mode', result.mode === 'packed', String(result.mode))
    check('a download counts the files it placed', result.files === 2, String(result.files))
    check('a download lands the file in the destination', await readFile(path.join(destination, 'a.txt'), 'utf8') === 'alpha')
    check('a download lands the nested file', await readFile(path.join(destination, 'sub', 'b.txt'), 'utf8') === 'beta')
    check('a download issued one stream command', host.streamCommands().length === 1, JSON.stringify(host.streamCommands()))
    check('the local staging directory is gone', ![...await names(scratch)].some(name => name.includes('.dsh-down-')), JSON.stringify([...await names(scratch)]))
    await rm(destination, { recursive: true, force: true })
  }

  // --- download refuse keeps the destination untouched -------------------
  {
    const destination = await caseTree({ 'a.txt': 'old' })
    const host = createPackedHost({ dirs: ['/srv', '/srv/src'], files: [['/srv/src/a.txt', 'new']] })
    const error = await refusal(packedDownload(host.engine, { alias: 'packed', remotePath: '/srv/src', localPath: destination, onConflict: 'refuse' }))
    check('refuse aborts a packed download', error !== undefined, String(error))
    check('refuse left the local file untouched', await readFile(path.join(destination, 'a.txt'), 'utf8') === 'old')
    check('refuse left no local staging directory', ![...await names(scratch)].some(name => name.includes('.dsh-down-')), JSON.stringify([...await names(scratch)]))
    await rm(destination, { recursive: true, force: true })
  }

  // --- download skip keeps the local file -------------------------------
  {
    const destination = await caseTree({ 'a.txt': 'old' })
    const host = createPackedHost({ dirs: ['/srv', '/srv/src'], files: [['/srv/src/a.txt', 'new'], ['/srv/src/b.txt', 'fresh']] })
    const result = await packedDownload(host.engine, { alias: 'packed', remotePath: '/srv/src', localPath: destination, onConflict: 'skip' })
    check('skip counts the skipped download member', result.skipped === 1, String(result.skipped))
    check('skip leaves the local file alone', await readFile(path.join(destination, 'a.txt'), 'utf8') === 'old')
    check('skip still writes the new file', await readFile(path.join(destination, 'b.txt'), 'utf8') === 'fresh')
    await rm(destination, { recursive: true, force: true })
  }

  // --- download verify compares the archive the host sent ---------------
  {
    const destination = await caseTree({})
    const host = createPackedHost({ dirs: ['/srv', '/srv/src'], files: [['/srv/src/a.txt', 'alpha']] })
    const result = await packedDownload(host.engine, { alias: 'packed', remotePath: '/srv/src', localPath: destination, verify: true })
    check('a verified download moved the file', await readFile(path.join(destination, 'a.txt'), 'utf8') === 'alpha')
    check('a verified download reports no error', result.files === 1, String(result.files))

    const broken = createPackedHost({ dirs: ['/srv', '/srv/src'], files: [['/srv/src/a.txt', 'alpha']] })
    broken.digestOverride = '0'.repeat(64)
    const error = await refusal(packedDownload(broken.engine, { alias: 'packed', remotePath: '/srv/src', localPath: destination, verify: true, onConflict: 'overwrite' }))
    check('a download digest mismatch aborts', error !== undefined, String(error))
    check('a download digest mismatch says the host bytes differed', /different bytes/u.test(String(error?.message)), String(error?.message))
    await rm(destination, { recursive: true, force: true })
  }

  // --- a traversal member aborts the whole download ----------------------
  {
    const destination = await caseTree({})
    const host = createPackedHost({ dirs: ['/srv', '/srv/src'] })
    host.streamSource = () => Buffer.concat([tarHeader({ path: '../escape.txt', size: 3, mode: 0o644, mtime: 0 }), Buffer.from('bad'), Buffer.alloc(512 - 3), Buffer.alloc(1024)])
    const error = await refusal(packedDownload(host.engine, { alias: 'packed', remotePath: '/srv/src', localPath: destination }))
    check('a traversal member is refused', error !== undefined, String(error))
    check('the traversal refusal names the member', String(error?.message).includes('escape.txt'), String(error?.message))
    check('nothing was written from a rejected archive', (await names(destination)).size === 0, JSON.stringify([...await names(destination)]))
    await rm(destination, { recursive: true, force: true })
  }

  // --- the member ceiling applies to an archive the host sends -----------
  {
    const destination = await caseTree({})
    const host = createPackedHost({ dirs: ['/srv', '/srv/src'] })
    const archive = await manyMemberArchive(PACKED_MAX_MEMBERS + 1)
    host.streamSource = () => archive
    const error = await refusal(packedDownload(host.engine, { alias: 'packed', remotePath: '/srv/src', localPath: destination }))
    check('an archive over the member ceiling is refused', error !== undefined && /more than/u.test(String(error?.message)), String(error?.message))
    check('the member ceiling names the cap', String(error?.message).includes(String(PACKED_MAX_MEMBERS)), String(error?.message))
    check('an over-ceiling archive leaves no staging directory', ![...await names(scratch)].some(name => name.includes('.dsh-down-')), JSON.stringify([...await names(scratch)]))
    await rm(destination, { recursive: true, force: true })
  }

  // --- progress is reported on both directions ---------------------------
  {
    const local = await caseTree({ 'a.txt': 'aaa', 'b.txt': 'bbb' })
    const host = createPackedHost({ dirs: ['/srv', '/srv/dest'] })
    const events = []
    await packedUpload(host.engine, { alias: 'packed', localPath: local, remotePath: '/srv/dest', onProgress: event => events.push(event) })
    check('an upload reports byte progress', events.length >= 1 && events.at(-1).bytes > 0, JSON.stringify(events.at(-1)))
    await rm(local, { recursive: true, force: true })

    const destination = await caseTree({})
    const source = createPackedHost({ dirs: ['/srv', '/srv/src'], files: [['/srv/src/a.txt', 'aaa']] })
    const fileEvents = []
    await packedDownload(source.engine, { alias: 'packed', remotePath: '/srv/src', localPath: destination, onProgress: event => fileEvents.push(event) })
    check('a download reports byte progress per file', fileEvents.length >= 1 && fileEvents.at(-1).bytes === 3, JSON.stringify(fileEvents.at(-1)))
    await rm(destination, { recursive: true, force: true })
  }

  // --- the mounted-root fence, on both directions ------------------------
  //
  // A fast path is exactly where a fence gets forgotten: the per-file walk
  // checked every member, the packed path hands one command to `tar` and has to
  // re-establish the same guarantee on the ROOT instead. Two things must hold,
  // and neither is about the archive's contents:
  //
  //  - a root outside every mount is refused before `tar` ever runs, and
  //  - a root inside the mount whose link resolves outside it is refused too,
  //    because the lexical check cannot see a symlink.
  {
    const local = await caseTree({ 'a.txt': 'alpha' })
    const host = createPackedHost({ dirs: ['/srv', '/srv/dest', '/srv/elsewhere'] })
    const error = await refusal(packedUpload(host.engine, {
      alias: 'packed',
      localPath: local,
      remotePath: '/srv/elsewhere',
      roots: new Set(['ssh://packed/srv/dest']),
    }))
    check('a packed upload outside the mount is refused', error?.code === 'FS_OUTSIDE_WORKSPACE', String(error?.code ?? error))
    check('the refusal is about the mount, not the sandbox mode', !/sandbox/iu.test(error?.message ?? ''), error?.message)
    check('a refused packed upload ran no remote command',
      host.execCommands().length === 0 && host.streamCommands().length === 0,
      JSON.stringify([host.execCommands(), host.streamCommands()]))
    check('a refused packed upload wrote nothing', host.files.size === 0 && !host.tree.has('/srv/elsewhere/a.txt'),
      JSON.stringify([...host.files.keys()]))
    await rm(local, { recursive: true, force: true })
  }

  {
    // The link is INSIDE the mounted root and points outside it. Every spelling
    // of the destination is legal; only the resolved shape is not.
    const local = await caseTree({ 'a.txt': 'alpha' })
    const host = createPackedHost({
      dirs: ['/srv', '/srv/dest', '/srv/outside'],
      links: [['/srv/dest/sneaky', '/srv/outside']],
    })
    const error = await refusal(packedUpload(host.engine, {
      alias: 'packed',
      localPath: local,
      remotePath: '/srv/dest/sneaky',
      roots: new Set(['ssh://packed/srv/dest']),
    }))
    check('a link that resolves out of the mount is refused', error?.code === 'FS_OUTSIDE_WORKSPACE', String(error?.code ?? error))
    check('the link refusal names the symbolic link', /symbolic link/iu.test(error?.message ?? ''), error?.message)
    check('a link-refused upload ran no remote command', host.execCommands().length === 0, JSON.stringify(host.execCommands()))
    check('a link-refused upload left the target empty', !host.tree.has('/srv/outside/a.txt'))
    await rm(local, { recursive: true, force: true })
  }

  {
    // Same fence, download direction: the source tree must live inside a mount
    // before a single byte is pulled from it.
    const destination = await caseTree({})
    const host = createPackedHost({ dirs: ['/srv', '/srv/dest', '/srv/outside'] })
    const error = await refusal(packedDownload(host.engine, {
      alias: 'packed',
      remotePath: '/srv/outside',
      localPath: destination,
      roots: new Set(['ssh://packed/srv/dest']),
    }))
    check('a packed download outside the mount is refused', error?.code === 'FS_OUTSIDE_WORKSPACE', String(error?.code ?? error))
    check('a refused packed download ran no remote command',
      host.streamCommands().length === 0 && host.execCommands().length === 0,
      JSON.stringify([host.streamCommands(), host.execCommands()]))
    check('a refused packed download created no files', (await names(destination)).size === 0, JSON.stringify([...(await names(destination))]))
    await rm(destination, { recursive: true, force: true })
  }

  {
    // And the fence is not a blanket refusal: with no root set supplied the
    // module keeps its unit-call behaviour, which the suites above rely on.
    const local = await caseTree({ 'a.txt': 'alpha' })
    const host = createPackedHost({ dirs: ['/srv', '/srv/dest'] })
    const result = await packedUpload(host.engine, { alias: 'packed', localPath: local, remotePath: '/srv/dest' })
    check('without a root set the packed upload still runs', result.mode === 'packed', String(result.mode))
    await rm(local, { recursive: true, force: true })
  }

  // --- mode selection is one function, not a branch in the caller --------
  {
    check('the mode vocabulary is pinned', TREE_MODES.join(',') === 'packed,incremental,per-file', TREE_MODES.join(','))
    check('tar picks packed by default', chooseTreeMode({ capabilities: { tar: true } }) === 'packed')
    check('no tar picks incremental by default', chooseTreeMode({ capabilities: { tar: false } }) === 'incremental')
    check('an unknown answer picks incremental', chooseTreeMode({ capabilities: {} }) === 'incremental')
    check('an explicit per-file request is honoured', chooseTreeMode({ requested: 'per-file', capabilities: { tar: true } }) === 'per-file')
    check('asking for packed without tar falls back honestly', chooseTreeMode({ requested: 'packed', capabilities: { tar: false } }) === 'incremental')
    check('an explicit incremental request is honoured', chooseTreeMode({ requested: 'incremental', capabilities: { tar: true } }) === 'incremental')
  }

  // --- transferTree routes to packed and reports the mode ----------------
  {
    const local = await caseTree({ 'a.txt': 'alpha' })
    const host = createPackedHost({ dirs: ['/srv', '/srv/dest'] })
    const result = await transferTree(host.engine, { alias: 'packed', direction: 'upload', localPath: local, remotePath: '/srv/dest' })
    check('transferTree reports the mode it used', result.mode === 'packed', String(result.mode))
    check('transferTree moved the tree', host.tree.read('/srv/dest/a.txt') === 'alpha')
    await rm(local, { recursive: true, force: true })
  }
} finally {
  await rm(scratch, { recursive: true, force: true })
}

console.log(`\n=== ${passed} passed, ${failures} failed ===\n`)
if (failures > 0) process.exit(1)
