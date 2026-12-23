/**
 * Incremental directory transfers: one identity sweep, then only what changed.
 *
 * This is the fallback for a host without `tar`, and its whole value is the
 * claim "a second transfer of an unchanged tree moves no bytes". That claim is
 * only safe if two things hold, and both are tested here rather than assumed:
 *
 *  - **Identity means size AND mtime.** A size-only comparison would skip a
 *    file that changed in place, which is the common case for an editor.
 *  - **A listing that is not the expected shape is a fallback, not a guess.**
 *    `find -printf` is GNU-specific; a host whose `find` prints something else
 *    must produce `{mode: 'per-file'}`, because comparing sizes against
 *    non-mtimes would skip the wrong files.
 *
 * `refuse` is checked before anything is written, exactly as in the packed path.
 *
 * Run: node tests/transfer/transfer-incremental-smoke.mjs
 */

import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const coreRoot = process.env.DSH_CORE_ROOT
if (!coreRoot) {
  console.log('\n=== transfer incremental smoke ===\n')
  console.log('  SKIP  DSH_CORE_ROOT is not set (needs @deepseek-ai/dsh-fs)')
  console.log('\n=== 0 passed, 0 failed, 1 suite skipped ===')
  process.exit(0)
}
process.env.DSH_PEER_ROOT = [coreRoot, process.env.DSH_PEER_ROOT].filter(Boolean).join(path.delimiter)

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const {
  findListingCommand,
  incrementalDownload,
  incrementalUpload,
  parseFindListing,
  transferTree,
} = await import(pathToFileURL(path.join(pluginRoot, 'src/transfer/packed.js')).href)

const { createPackedHost } = await import('../support/packed-host.mjs')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

async function refusal (promise) {
  try { await promise; return undefined } catch (error) { return error }
}

/** One local tree under the case directory. */
async function localTree (files = {}, base = tmpdir()) {
  const root = await mkdtemp(path.join(base, 'dsh-incr-case-'))
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, rel)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
  }
  return root
}

/** One `find -printf '%s %T@ %p\n'` line for an identity. */
function findLine (remotePath, { size, mtimeMs }) {
  return `${size} ${(mtimeMs / 1000).toFixed(6)} ${remotePath}\n`
}

console.log('\n=== transfer incremental smoke ===\n')

const scratch = await mkdtemp(path.join(tmpdir(), 'dsh-incr-cases-'))
try {
  // --- the listing format is the contract --------------------------------
  {
    const listing = parseFindListing('12 1700000000.500000 /srv/src/a.txt\n3 1700000001.000000 /srv/src/b.txt\n', '/srv/src')
    check('a well-formed listing parses', listing instanceof Map && listing.size === 2, String(listing?.size))
    check('the identity is size:mtime in whole seconds', listing.get('/srv/src/a.txt') === '12:1700000000', listing.get('/srv/src/a.txt'))
    check('an empty listing is a real answer, not a miss', parseFindListing('', '/srv/src')?.size === 0, 'expected empty map')
    check('CRLF listings parse too', parseFindListing('1 1.5 /srv/src/a\r\n', '/srv/src')?.size === 1, 'crlf rejected')
    check('a line without size and mtime is not a listing', parseFindListing('a.txt\n', '/srv/src') === null, 'guessed at a bad line')
    check('a path outside the root is not a listing', parseFindListing('1 1.5 /other/a.txt\n', '/srv/src') === null, 'accepted an outside path')
    check('a non-string answer is not a listing', parseFindListing(undefined, '/srv/src') === null, 'accepted undefined')
    const command = findListingCommand('/srv/src/')
    check('the listing command is GNU find', command.includes('-type f -printf') && command.includes("'%s %T@ %p\\n'"), command)
    check('the listing command quotes the root', command.includes("'/srv/src'"), command)
  }

  // --- upload: unchanged files are skipped, changed ones are sent --------
  {
    const local = await localTree({ 'same.txt': 'same', 'changed.txt': 'new' }, scratch)
    const sameInfo = await stat(path.join(local, 'same.txt'))
    const host = createPackedHost({ dirs: ['/srv', '/srv/dest'], files: [['/srv/dest/changed.txt', 'old']] })
    host.listingOverride =
      findLine('/srv/dest/same.txt', sameInfo) +
      '4 1700000000.000000 /srv/dest/changed.txt\n'
    const result = await incrementalUpload(host.engine, { alias: 'incr', localPath: local, remotePath: '/srv/dest' })
    check('an incremental upload reports its mode', result.mode === 'incremental', String(result.mode))
    check('an unchanged file is skipped', result.skipped >= 1, String(result.skipped))
    check('a changed file is sent', result.files === 1, String(result.files))
    check('the changed file landed on the host', host.tree.read('/srv/dest/changed.txt') === 'new')
    check('the skipped file was never sent', host.tree.has('/srv/dest/same.txt') === false, JSON.stringify([...host.files.keys()]))
    check('the host saw one listing and one upload', host.execCommands().filter(cmd => cmd.startsWith('find ')).length === 1, JSON.stringify(host.execCommands()))
    await rm(local, { recursive: true, force: true })
  }

  // --- upload: the destination really carries the SOURCE's mtime --------
  // Before the fix the published file kept the transfer's own clock, so the
  // identity this whole feature is built on could never match: a real host
  // reported `skipped: 0` on every pass. The fake's `find` answer below is
  // computed from what the transfer actually left behind, not from a scripted
  // line, so a missing `utimes` shows up as a second upload of the same file.
  {
    const local = await localTree({ 'timed.txt': 'timed' }, scratch)
    const wanted = new Date('2026-01-02T03:04:05.000Z')
    await utimes(path.join(local, 'timed.txt'), wanted, wanted)
    const host = createPackedHost({ dirs: ['/srv', '/srv/dest'] })
    const first = await incrementalUpload(host.engine, { alias: 'incr', localPath: local, remotePath: '/srv/dest' })
    check('the first pass sent the file', first.files === 1 && first.skipped === 0, JSON.stringify({ files: first.files, skipped: first.skipped }))
    check('the destination was stamped with the source mtime',
      host.tree.mtimes.get('/srv/dest/timed.txt') === wanted.getTime(),
      String(host.tree.mtimes.get('/srv/dest/timed.txt')))
    const second = await incrementalUpload(host.engine, { alias: 'incr', localPath: local, remotePath: '/srv/dest' })
    check('a real second pass skips the file', second.files === 0 && second.skipped === 1, JSON.stringify({ files: second.files, skipped: second.skipped }))
    await rm(local, { recursive: true, force: true })
  }

  // --- upload: refuse is decided before the first write ------------------
  {
    const local = await localTree({ 'a.txt': 'new' }, scratch)
    const host = createPackedHost({ dirs: ['/srv', '/srv/dest'], files: [['/srv/dest/a.txt', 'old']] })
    host.listingOverride = '3 1700000000.000000 /srv/dest/a.txt\n'
    const error = await refusal(incrementalUpload(host.engine, { alias: 'incr', localPath: local, remotePath: '/srv/dest', onConflict: 'refuse' }))
    check('refuse aborts an incremental upload', error !== undefined, String(error))
    check('refuse moved no bytes', host.tree.writes === 0, String(host.tree.writes))
    check('refuse left the remote file untouched', host.tree.read('/srv/dest/a.txt') === 'old')
    await rm(local, { recursive: true, force: true })
  }

  // --- upload: an unusable listing falls back instead of guessing --------
  {
    const local = await localTree({ 'a.txt': 'new' }, scratch)
    const host = createPackedHost({ dirs: ['/srv', '/srv/dest'] })
    host.listingOverride = 'this is not a find listing\n'
    const result = await incrementalUpload(host.engine, { alias: 'incr', localPath: local, remotePath: '/srv/dest' })
    check('an unrecognised listing becomes a per-file transfer', result.mode === 'per-file', JSON.stringify(result))
    check('the fallback wrote nothing itself', host.tree.writes === 0, String(host.tree.writes))
    await rm(local, { recursive: true, force: true })
  }

  // --- upload: a failed listing degrades to per file, except a missing root
  {
    const local = await localTree({ 'a.txt': 'new' }, scratch)
    const failed = createPackedHost({ dirs: ['/srv', '/srv/dest'] })
    failed.findFailure = 'find: permission denied'
    const result = await incrementalUpload(failed.engine, { alias: 'incr', localPath: local, remotePath: '/srv/dest' })
    check('a find that failed is not an empty tree', result.mode === 'per-file', JSON.stringify(result))

    const missing = createPackedHost({ dirs: ['/srv'] })
    missing.findFailure = "find: '/srv/dest': No such file or directory"
    const missingResult = await incrementalUpload(missing.engine, { alias: 'incr', localPath: local, remotePath: '/srv/dest' })
    check('a missing destination root means everything is new', missingResult.mode === 'incremental', JSON.stringify(missingResult))
    check('a missing root still uploads the file', missing.tree.read('/srv/dest/a.txt') === 'new')
    await rm(local, { recursive: true, force: true })
  }

  // --- download: unchanged local files are not fetched again -------------
  {
    const local = await localTree({ 'same.txt': 'same' }, scratch)
    const sameInfo = await stat(path.join(local, 'same.txt'))
    const wanted = new Date(1700000000000 + 123)
    await utimes(path.join(local, 'same.txt'), wanted, wanted)
    const info = await stat(path.join(local, 'same.txt'))
    const host = createPackedHost({ dirs: ['/srv', '/srv/src'], files: [['/srv/src/same.txt', 'same'], ['/srv/src/fresh.txt', 'fresh']] })
    host.listingOverride =
      findLine('/srv/src/same.txt', info) +
      findLine('/srv/src/fresh.txt', { size: 5, mtimeMs: 1700000000000 })
    const result = await incrementalDownload(host.engine, { alias: 'incr', remotePath: '/srv/src', localPath: local })
    check('an incremental download reports its mode', result.mode === 'incremental', String(result.mode))
    check('an unchanged local file is skipped', result.skipped >= 1, String(result.skipped))
    check('the unchanged local file was not rewritten', await readFile(path.join(local, 'same.txt'), 'utf8') === 'same')
    check('a missing local file is fetched', await readFile(path.join(local, 'fresh.txt'), 'utf8') === 'fresh', 'fresh.txt missing')
    check('the download made no per-file stat storm', host.execCommands().length === 1, JSON.stringify(host.execCommands()))
    check('sameInfo is a real stat', typeof sameInfo.size === 'number')
    await rm(local, { recursive: true, force: true })
  }

  // --- download: an unusable listing falls back -------------------------
  {
    const local = await localTree({}, scratch)
    const host = createPackedHost({ dirs: ['/srv', '/srv/src'], files: [['/srv/src/a.txt', 'alpha']] })
    host.listingOverride = 'garbage\n'
    const result = await incrementalDownload(host.engine, { alias: 'incr', remotePath: '/srv/src', localPath: local })
    check('a bad listing degrades a download to per file', result.mode === 'per-file', JSON.stringify(result))
    await rm(local, { recursive: true, force: true })
  }

  // --- exclusions apply to the listing walk -----------------------------
  {
    const local = await localTree({}, scratch)
    const host = createPackedHost({ dirs: ['/srv', '/srv/src'], files: [['/srv/src/keep.txt', 'keep'], ['/srv/src/skip.log', 'log']] })
    host.listingOverride =
      findLine('/srv/src/keep.txt', { size: 4, mtimeMs: 1 }) +
      findLine('/srv/src/skip.log', { size: 3, mtimeMs: 1 })
    const result = await incrementalDownload(host.engine, { alias: 'incr', remotePath: '/srv/src', localPath: local, exclude: ['*.log'] })
    check('an excluded file is counted, not fetched', result.excluded === 1, String(result.excluded))
    check('the excluded file never landed', await readFile(path.join(local, 'skip.log'), 'utf8').then(() => true, () => false) === false, 'skip.log landed')
    check('the included file did land', await readFile(path.join(local, 'keep.txt'), 'utf8') === 'keep')
    await rm(local, { recursive: true, force: true })
  }

  // --- transferTree chooses: packed > incremental > per-file ------------
  {
    const local = await localTree({ 'a.txt': 'alpha' }, scratch)

    const incremental = createPackedHost({ dirs: ['/srv', '/srv/dest'], capabilities: { tar: false } })
    incremental.listingOverride = ''
    const incrementalResult = await transferTree(incremental.engine, { alias: 'incr', direction: 'upload', localPath: local, remotePath: '/srv/dest' })
    check('transferTree uses incremental when the host has no tar', incrementalResult.mode === 'incremental', String(incrementalResult.mode))
    check('the incremental tree transfer moved the file', incremental.tree.read('/srv/dest/a.txt') === 'alpha')

    const brokenListing = createPackedHost({ dirs: ['/srv', '/srv/dest'], capabilities: { tar: false } })
    brokenListing.listingOverride = 'not a listing\n'
    const fallback = await transferTree(brokenListing.engine, { alias: 'incr', direction: 'upload', localPath: local, remotePath: '/srv/dest' })
    check('transferTree falls back to the per-file walk', fallback.mode === 'per-file', String(fallback.mode))
    check('the per-file fallback still moved the file', brokenListing.tree.read('/srv/dest/a.txt') === 'alpha')

    const packedHost = createPackedHost({ dirs: ['/srv', '/srv/dest'], capabilities: { tar: true } })
    const packedResult = await transferTree(packedHost.engine, { alias: 'incr', direction: 'upload', localPath: local, remotePath: '/srv/dest' })
    check('transferTree prefers packed when the host has tar', packedResult.mode === 'packed', String(packedResult.mode))
    await rm(local, { recursive: true, force: true })
  }
} finally {
  await rm(scratch, { recursive: true, force: true })
}

console.log(`\n=== ${passed} passed, ${failures} failed ===\n`)
if (failures > 0) process.exit(1)
