/**
 * The archive writers, verified against independent readers.
 *
 * The tar writer, the exclude rules and the zip writer all live in
 * `src/transfer/archive.js`, and they share one lesson: a hand-written
 * encoder checked by another hand-written decoder proves only that the two
 * agree. So both sections decode with a real tool when one is available —
 * `python -m tarfile` for tar, `zipfile` for zip — and the earlier suite
 * headings below keep the byte-level traps (decimal vs octal size fields,
 * endianness, CRC-32, data descriptors) that motivated each assertion.
 *
 * Run: node tests/transfer/archive-smoke.mjs
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeSftpEngineFromTree } from '../support/fake-sftp.mjs'
import { clientSource } from '../support/client-source.mjs'
import { createHash, randomBytes } from 'node:crypto'

let totalPassed = 0
let totalFailures = 0

// ---------------------------------------------------------------------------
// archive-smoke.mjs
// ---------------------------------------------------------------------------
await (async () => {
/**
 * Behaviour checks for the archive writer and the exclude rules.
 *
 * ## Why these two modules share a suite
 *
 * They are the two pieces `downloadTreeAsTar` is built from, and neither is
 * reachable through a route without a live host: the tar writer is pure, and the
 * rule matcher is pure. Testing them here means the failure modes that matter —
 * a header field written as decimal instead of octal, a rule that matches a
 * substring instead of a segment — are caught without an SSH server.
 *
 * ## The tar fixture is checked against a REAL reader
 *
 * A hand-written tar writer whose verification is another hand-written parser
 * proves only that the two agree. The assertions below therefore ALSO decode with
 * `python -m tarfile` when a Python interpreter is available, and say so when it
 * is not. That is not decoration: the first version of the tar writer wrote the size
 * field in DECIMAL, every byte-level assertion here passed, and the archive was
 * unreadable — `tar -tvf` said "Unrecognized archive format".
 *
 * Run: node tests/transfer/archive-smoke.mjs
 */
const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '../..')

const { BLOCK, splitTarName, tarHeader, tarPadding, tarStream } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'transfer', 'archive.js')).href)
const { globToRegExp, relativeForRule, treeFilter } = await import(pathToFileURL(path.join(pluginRoot, 'src', 'transfer', 'transfer-rules.js')).href)
// The toast helpers are lifted from the shipped bundle by a shared harness so
// this suite and `client-shape-smoke` drive the SAME code rather than two
// retyped copies.
const { liftToasts, makeToastDom } = await import(pathToFileURL(path.join(pluginRoot, 'tests', 'support', 'toast-dom.mjs')).href)
// `transfer.js` reaches the shared SFTP primitives, which resolve the DSH peer
// packages — so only the part of this suite that drives `downloadTreeAsTar`
// needs an assembled tree. The tar writer and the rule matcher are pure and run
// everywhere, which is the whole reason they are separate modules.
const coreRoot = process.env.DSH_CORE_ROOT
let downloadTreeAsTar
let tarNameOf
if (coreRoot !== undefined && coreRoot !== '') {
  process.env.DSH_PEER_ROOT = [coreRoot, process.env.DSH_PEER_ROOT].filter(Boolean).join(path.delimiter)
  const transfer = await import(pathToFileURL(path.join(pluginRoot, 'src', 'transfer', 'transfer.js')).href)
  downloadTreeAsTar = transfer.downloadTreeAsTar
  tarNameOf = transfer.tarNameOf
}

let passed = 0
const failures = []
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

/** Collect an entire archive into one buffer. */
async function collect (entries) {
  const parts = []
  for await (const chunk of tarStream(entries())) parts.push(chunk)
  return Buffer.concat(parts)
}

/**
 * Read the numeric field of a header the way a tar reader does: octal.
 *
 * Deliberately NOT `parseInt(text)` — that would accept a decimal field and hide
 * the bug this suite exists to catch.
 */
function octalField (block, offset, width) {
  const text = block.subarray(offset, offset + width).toString('ascii').replace(/\0.*$/su, '').trim()
  return text === '' ? 0 : Number.parseInt(text, 8)
}

console.log('\n=== archive smoke ===\n')

// --------------------------------------------------------------- the header
console.log('[tar headers]')

{
  const block = tarHeader({ path: 'a.txt', size: 1234, mtime: 1700000000, mode: 0o644 })
  check('a header is exactly one 512-byte block', block.length === BLOCK, String(block.length))
  check('the name field holds the path', block.subarray(0, 5).toString('utf8') === 'a.txt')
  // THE assertion this suite exists for: 1234 octal, not the decimal string
  // "00000001234" (which reads as octal 668).
  check('the size field is OCTAL', octalField(block, 124, 12) === 1234,
    JSON.stringify(block.subarray(124, 136).toString('ascii')))
  check('...and not the decimal spelling of the same digits',
    block.subarray(124, 136).toString('ascii') === '00000002322\0',
    JSON.stringify(block.subarray(124, 136).toString('ascii')))
  check('the mtime field is octal', octalField(block, 136, 12) === 1700000000,
    JSON.stringify(block.subarray(136, 148).toString('ascii')))
  check('the mode field is octal', octalField(block, 100, 8) === 0o644,
    JSON.stringify(block.subarray(100, 108).toString('ascii')))
  check('the typeflag says regular file', block.subarray(156, 157).toString('ascii') === '0')
  check('the magic is ustar', block.subarray(257, 262).toString('ascii') === 'ustar')
  check('the ustar version is 00', block.subarray(263, 265).toString('ascii') === '00')
  let sum = 0
  const scratch = Buffer.from(block)
  scratch.fill(0x20, 148, 156)
  for (const byte of scratch) sum += byte
  check('the checksum field matches a recomputation',
    Number.parseInt(block.subarray(148, 154).toString('ascii'), 8) === sum,
    `${block.subarray(148, 154).toString('ascii')} vs ${sum.toString(8)}`)
  check('the checksum is terminated by NUL and space',
    block[154] === 0 && block[155] === 0x20, JSON.stringify([block[154], block[155]]))
}

{
  const block = tarHeader({ path: 'sub', type: '5', mode: 0o755 })
  check('a directory header carries typeflag 5', block.subarray(156, 157).toString('ascii') === '5')
  check('a directory declares size 0', octalField(block, 124, 12) === 0)
}

// ------------------------------------------------------------ long names
console.log('\n[long names split into prefix and name]')

{
  const short = splitTarName('a/b.txt')
  check('a short path stays in `name`', short.prefix === '' && short.name === 'a/b.txt', JSON.stringify(short))
  const deep = `${'d'.repeat(60)}/${'e'.repeat(60)}/${'f'.repeat(60)}.txt`
  const split = splitTarName(deep)
  check('a long path is split at a separator',
    `${split.prefix}/${split.name}` === deep, JSON.stringify(split))
  check('the name half fits in 100 bytes', Buffer.byteLength(split.name, 'utf8') <= 100, String(split.name.length))
  check('the prefix half fits in 155 bytes', Buffer.byteLength(split.prefix, 'utf8') <= 155, String(split.prefix.length))
  // A single segment longer than 100 bytes cannot be split at all; silently
  // truncating it would produce an archive that explodes into the wrong file.
  let refused = false
  try {
    splitTarName(`${'x'.repeat(300)}.txt`)
  } catch { refused = true }
  check('a path that cannot be represented is REFUSED, not truncated', refused)
}

// -------------------------------------------------------------- streaming
console.log('\n[the stream]')

{
  const archive = await collect(async function * () {
    yield { path: 'keep.txt', size: 11, type: '0', mtime: 1, chunks: (async function * () { yield Buffer.from('hello world') })() }
  })
  check('the archive ends on a 512-byte boundary', archive.length % BLOCK === 0, String(archive.length))
  check('the payload follows the header', archive.subarray(BLOCK, BLOCK + 11).toString('utf8') === 'hello world')
  check('the end-of-archive marker is two zero blocks',
    archive.subarray(archive.length - 2 * BLOCK).every(byte => byte === 0))
}

{
  // A file whose content is NOT a multiple of 512 must be padded, or every
  // following header lands at the wrong offset.
  const archive = await collect(async function * () {
    yield { path: 'a', size: 3, type: '0', chunks: (async function * () { yield Buffer.from([1, 2, 3]) })() }
    yield { path: 'b', size: 3, type: '0', chunks: (async function * () { yield Buffer.from([4, 5, 6]) })() }
  })
  const second = archive.subarray(BLOCK * 2, BLOCK * 3)
  check('a short file is padded to the block boundary',
    second.subarray(0, 1).toString('utf8') === 'b', JSON.stringify(second.subarray(0, 8).toString('utf8')))
  check('the padding is zero bytes', archive.subarray(BLOCK + 3, BLOCK * 2).every(byte => byte === 0))
  check('tarPadding rounds up', tarPadding(1) === 511 && tarPadding(512) === 0 && tarPadding(513) === 511)
}

{
  // A declared size that the content does not match would corrupt the archive,
  // so it must fail loudly rather than emit a short entry.
  let failed = false
  try {
    await collect(async function * () {
      yield { path: 'short', size: 10, type: '0', chunks: (async function * () { yield Buffer.from('abc') })() }
    })
  } catch { failed = true }
  check('a short entry is REFUSED', failed)

  let tooLong = false
  try {
    await collect(async function * () {
      yield { path: 'long', size: 2, type: '0', chunks: (async function * () { yield Buffer.from('abc') })() }
    })
  } catch { tooLong = true }
  check('an over-long entry is REFUSED', tooLong)
}

// -------------------------------------------------- the real reader
console.log('\n[a real tar reader agrees]')

/** A python command, or undefined when none is installed. */
function pythonCommand () {
  for (const candidate of ['python', 'python3']) {
    try {
      execFileSync(candidate, ['-c', 'pass'], { stdio: 'ignore' })
      return candidate
    } catch { /* try the next spelling */ }
  }
  return undefined
}

const python = pythonCommand()
if (python === undefined) {
  console.log('  SKIP  no python interpreter, so the archive is not decoded by a real reader')
} else {
  const scratch = await mkdtemp(path.join(tmpdir(), 'dsh-archive-'))
  try {
    const archive = await collect(async function * () {
      yield { path: 'dir', type: '5', mtime: 1700000000 }
      yield { path: 'dir/hello.txt', size: 5, type: '0', mtime: 1700000000, chunks: (async function * () { yield Buffer.from('hello') })() }
      yield { path: 'empty.txt', size: 0, type: '0', mtime: 1700000000 }
      yield { path: 'pad.bin', size: 3, type: '0', mtime: 1700000000, chunks: (async function * () { yield Buffer.from([1, 2, 3]) })() }
    })
    const file = path.join(scratch, 'probe.tar')
    await writeFile(file, archive)
    const script = [
      'import sys, tarfile',
      `t = tarfile.open(r"${file}")`,
      'for m in t.getmembers():',
      '    print(m.name, m.size, "dir" if m.isdir() else "file", oct(m.mode))',
      'print(t.extractfile("dir/hello.txt").read().decode())',
    ].join('\n')
    const out = execFileSync(python, ['-c', script], { encoding: 'utf8' })
    const lines = out.trim().split('\n')
    check('python reads every entry', lines.length === 5, JSON.stringify(lines))
    check('...with the right names and kinds',
      lines[0].startsWith('dir 0 dir') && lines[1].startsWith('dir/hello.txt 5 file'),
      JSON.stringify(lines.slice(0, 2)))
    check('...and the right content', lines[4] === 'hello', JSON.stringify(lines[4]))
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

// ------------------------------------------------------------- the rules
console.log('\n[exclude rules]')

{
  const filter = treeFilter(['node_modules', '*.log', '!keep.log', 'build/output', 'tmp/'])
  const cases = [
    ['node_modules', true, true],
    ['node_modules/x/y.js', false, true],
    ['src/a.log', false, true],
    ['keep.log', false, false],
    // An ANCHORED rule must exclude its own path, not only the files under it:
    // otherwise the walk descends into the excluded directory and copies its
    // contents, and only the leaf files happen to be filtered out.
    ['build/output', true, true],
    ['build/output/z', false, true],
    ['build/other', false, false],
    ['tmp', true, true],
    ['tmp', false, false],
    // `tmp/` is dir-only, so a FILE named `tmp` survives while a directory of
    // that name anywhere in the tree — including below another directory — is
    // excluded. Testing only the top-level case would miss the segment rule.
    ['src/tmp/x', true, true],
    ['src/tmp', true, true],
  ]
  for (const [subject, isDir, expected] of cases) {
    check(`${subject} (${isDir ? 'dir' : 'file'}) is ${expected ? 'excluded' : 'kept'}`,
      filter.excluded(subject, isDir) === expected, String(filter.excluded(subject, isDir)))
  }
}

{
  // Last match wins: a re-include written BEFORE the rule it excepts is
  // superseded, which is what makes the order meaningful rather than decorative.
  const reversed = treeFilter(['!keep.log', '*.log'])
  check('a re-include written before its exclude is superseded',
    reversed.excluded('keep.log', false) === true)
  check('an empty rule list excludes nothing', treeFilter([]).excluded('anything', false) === false)
  check('an undefined rule list excludes nothing', treeFilter(undefined).excluded('anything', false) === false)
  check('a single rule string is accepted', treeFilter('*.tmp').excluded('a.tmp', false) === true)
  check('a blank rule is ignored rather than matching everything', treeFilter(['', '  ']).excluded('a', false) === false)
}

{
  // A rule is a glob, not a regular expression: `.` must be literal.
  check('a dot in a rule is literal', globToRegExp('a.b').test('axb') === false)
  check('...and matches the literal dot', globToRegExp('a.b').test('a.b') === true)
  check('a single star does not cross a separator', globToRegExp('*.log').test('a/b.log') === false)
  check('a double star crosses separators', globToRegExp('**/dist').test('a/b/dist') === true)
  check('...and also matches at the root', globToRegExp('**/dist').test('dist') === true)
  check('a question mark is literal, not a wildcard', globToRegExp('a?b').test('axb') === false)
}

{
  check('a Windows path is relativised with forward slashes',
    relativeForRule('C:\\work\\tree', 'C:\\work\\tree\\src\\a.ts') === 'src/a.ts',
    relativeForRule('C:\\work\\tree', 'C:\\work\\tree\\src\\a.ts'))
  check('a POSIX path is relativised the same way',
    relativeForRule('/srv/tree', '/srv/tree/src/a.ts') === 'src/a.ts')
}

// ------------------------------------------------- the archive of a tree
console.log('\n[downloadTreeAsTar]')

if (downloadTreeAsTar === undefined) {
  // Not a skip of the whole suite: everything above ran. This block is named so
  // a reader can see exactly which evidence is missing and what supplies it.
  console.log('  SKIP  DSH_CORE_ROOT is not set (the archive-of-a-tree checks need @deepseek-ai/dsh-fs)')
} else {

{
  const dirs = new Map([
    ['/srv/project', [
      { name: 'src', dir: true },
      { name: 'README.md', size: 5 },
      { name: 'build', dir: true },
      { name: 'link', link: true },
    ]],
    ['/srv/project/src', [{ name: 'index.ts', size: 3 }]],
    ['/srv/project/build', [{ name: 'out.js', size: 2 }]],
  ])
  const files = new Map([
    ['/srv/project/README.md', Buffer.from('hello')],
    ['/srv/project/src/index.ts', Buffer.from('abc')],
    ['/srv/project/build/out.js', Buffer.from('xy')],
  ])
  const { stream } = await downloadTreeAsTar(fakeSftpEngineFromTree({ dirs, files }), {
    alias: 'test',
    remotePath: '/srv/project',
    exclude: ['build'],
  })
  // The stream carries BYTES. Asserting that here rather than letting
  // `Buffer.concat` throw turns "the route wrote [object Object] in 512-byte
  // chunks" from a crashed suite into a named failure — a crash reports nothing
  // about what was wrong, and a reverse-verification run reads it as "not
  // covered".
  const parts = []
  for await (const chunk of stream) parts.push(chunk)
  const notBuffers = parts.filter(chunk => !Buffer.isBuffer(chunk)).length
  check('the archive stream yields Buffers, not tar entry objects', notBuffers === 0, `${notBuffers} non-Buffer chunk(s)`)
  const archive = Buffer.concat(parts)

  // Walk the archive the way a reader does: header, skip size+padding.
  const names = []
  for (let offset = 0; offset + BLOCK <= archive.length;) {
    const block = archive.subarray(offset, offset + BLOCK)
    if (block.every(byte => byte === 0)) break
    const name = block.subarray(0, 100).toString('utf8').replace(/\0.*$/su, '')
    const prefix = block.subarray(345, 500).toString('utf8').replace(/\0.*$/su, '')
    const size = octalField(block, 124, 12)
    names.push(prefix === '' ? name : `${prefix}/${name}`)
    offset += BLOCK + size + tarPadding(size)
  }

  check('the root directory is not itself an entry', !names.includes('') && !names.includes('project'), JSON.stringify(names))
  check('entry paths are relative to the downloaded directory',
    names.includes('README.md') && names.includes('src/index.ts'), JSON.stringify(names))
  check('a directory is an entry', names.includes('src/') || names.includes('src'), JSON.stringify(names))
  check('an excluded directory is absent', !names.some(name => name.startsWith('build')), JSON.stringify(names))
  check('a symlink is not an entry at all', !names.includes('link') && !names.includes('link/'), JSON.stringify(names))
  // The skip has to be REPORTED, or the archive silently misrepresents the tree.
  check('the skips are reported inside the archive', names.includes('SKIPPED.txt'), JSON.stringify(names))
}

{
  // Nothing skipped, nothing excluded: no note.
  const dirs = new Map([['/srv/plain', [{ name: 'a.txt', size: 1 }]]])
  const files = new Map([['/srv/plain/a.txt', Buffer.from('x')]])
  const { stream } = await downloadTreeAsTar(fakeSftpEngineFromTree({ dirs, files }), { alias: 'test', remotePath: '/srv/plain' })
  const archive = Buffer.concat(await (async () => {
    const parts = []
    for await (const chunk of stream) parts.push(chunk)
    return parts
  })())
  check('a complete archive carries no SKIPPED note',
    archive.subarray(0, 100).toString('utf8').startsWith('a.txt'))
}

{
  // An EXCLUSION alone must produce the note, and the note must say how many
  // paths it was. Without this the walk could ignore the rules entirely and the
  // tree-names assertion above would still pass on a fixture that happens to
  // have no `build` directory.
  const dirs = new Map([
    ['/srv/only', [
      { name: 'keep.txt', size: 1 },
      { name: 'build', dir: true },
    ]],
    ['/srv/only/build', [{ name: 'out.js', size: 1 }]],
  ])
  const files = new Map([
    ['/srv/only/keep.txt', Buffer.from('k')],
    ['/srv/only/build/out.js', Buffer.from('o')],
  ])
  const { stream } = await downloadTreeAsTar(fakeSftpEngineFromTree({ dirs, files }), {
    alias: 'test',
    remotePath: '/srv/only',
    exclude: ['build'],
  })
  const archive = Buffer.concat(await (async () => {
    const parts = []
    for await (const chunk of stream) parts.push(chunk)
    return parts
  })())
  const text = archive.toString('utf8')
  check('an exclusion alone still produces the note', text.includes('SKIPPED.txt'))
  check('the note states how many paths were skipped', /1 path\(s\) were skipped/u.test(text),
    JSON.stringify(text.slice(text.indexOf('were skipped') - 40, text.indexOf('were skipped') + 20)))
  check('the excluded file is not in the archive', !text.includes('build/out.js'))
}

{
  check('the archive is named after the directory', tarNameOf('/srv/project') === 'project.tar', tarNameOf('/srv/project'))
  check('a trailing slash does not produce an empty name', tarNameOf('/srv/project/') === 'project.tar', tarNameOf('/srv/project/'))
  check('a colon is replaced, because the name becomes a local filename',
    tarNameOf('/srv/a:b').includes('_'), tarNameOf('/srv/a:b'))
}
}

// ------------------------------------------------------ completion notices
console.log('\n[the completion notice is ONE element, edited in place]')

{
  const client = clientSource(pluginRoot)

  /**
   * Lift the toast helpers out of the bundle and run the REAL `transferNotice`
   * against a fake DOM.
   *
   * This is the assertion that matters, and the source-text checks below are
   * only its shadow: "the handle exists" is satisfied by a handle nobody uses,
   * and by an implementation that appends a SECOND node. The behaviour that
   * distinguishes a correct one is that the in-flight node and the outcome node
   * are the SAME object, so its dismissal timer starts when the outcome is
   * known — not when the transfer began.
   *
   * The fake DOM records the DELAY too. Since the 2026-11 change a failure
   * expires as well, so "a timer was armed" no longer says everything: when it
   * fires is the point.
   */
  function makeDom () {
    const dom = makeToastDom()
    return Object.assign(dom, { transferNotice: dom.build(client).transferNotice })
  }

  {
    const dom = makeDom()
    const handle = dom.transferNotice('Uploading a.zip…')
    check('opening a transfer creates exactly one node', dom.nodes.length === 1, String(dom.nodes.length))
    const live = dom.nodes[0]
    check('...which says it is working', live.querySelector('.sshwsp-toast-line').textContent === 'Uploading a.zip…', live.querySelector('.sshwsp-toast-line').textContent)
    handle.done('Uploaded a.zip (1.0 KB)')
    check('finishing does NOT add a second node', dom.nodes.length === 1, String(dom.nodes.length))
    check('...it edits the same one', live.querySelector('.sshwsp-toast-line').textContent === 'Uploaded a.zip (1.0 KB)', live.querySelector('.sshwsp-toast-line').textContent)
    check('...and only NOW starts the dismissal timer', dom.timers.length === 1, String(dom.timers.length))
    check('...marking it as a success', live.className.includes('sshwsp-toast-ok'), live.className)
  }

  {
    const dom = makeDom()
    const handle = dom.transferNotice('Uploading b.zip…')
    handle.failed('Upload failed: no space left')
    const node = dom.nodes[0]
    check('a failure turns the same node into an error', node.querySelector('.sshwsp-toast-line').textContent === 'Upload failed: no space left', node.querySelector('.sshwsp-toast-line').textContent)
    check('...with role="alert", because it must interrupt', node.getAttribute('role') === 'alert', node.getAttribute('role'))
    // The window is seven seconds for BOTH kinds now. The old rule kept failures
    // until clicked; a single-slot toast made a sticky failure hide the message
    // that followed it, so the permanence went and the wording stayed.
    check('...and it also expires, on the one seven-second window',
      dom.timers.length === 1 && dom.timers[0].ms === 7000,
      `${dom.timers.length} timer(s), ms=${dom.timers.map(timer => timer.ms).join(',')}`)
    check('...and it is focusable for keyboard dismissal', node.tabIndex === 0, String(node.tabIndex))
  }

  {
    const dom = makeDom()
    const handle = dom.transferNotice('Uploading c.zip…')
    handle.text('Uploading c.zip… 40%')
    check('the in-flight line can be updated in place',
      dom.nodes[0].querySelector('.sshwsp-toast-line').textContent === 'Uploading c.zip… 40%', dom.nodes[0].querySelector('.sshwsp-toast-line').textContent)
    handle.done('Uploaded c.zip')
    handle.done('Uploaded c.zip AGAIN')
    check('a second outcome does not overwrite the first',
      dom.nodes[0].querySelector('.sshwsp-toast-line').textContent === 'Uploaded c.zip', dom.nodes[0].querySelector('.sshwsp-toast-line').textContent)
    check('...and does not re-arm the timer', dom.timers.length === 1, String(dom.timers.length))
  }

  // The source checks below say WHERE the handle is used; the behaviour above
  // says what using it means.
  check('a transfer handle exists', /function transferNotice \(/u.test(client))
  check('the queue turns the in-flight notice into the result, in place',
    /notice\.handle\.done\(\{[^}]*summary\.kind/u.test(client) &&
      /notice\.handle\.text\(line\)/u.test(client))
  // One toast owner: the queue opens the notice once per batch, and no upload
  // path opens a competing `notifyUser` progress line — that second toast is
  // exactly what resets the batch notice's dismissal clock.
  const noticeSection = client.slice(
    client.indexOf('function openTransferQueueNotice ('),
    client.indexOf('\n    /**', client.indexOf('function openTransferQueueNotice (')),
  )
  check('the transfer batch opens exactly one notice',
    (client.match(/transferNotice\(/gu) ?? []).length === 1,
    `${(client.match(/transferNotice\(/gu) ?? []).length} call(s)`)
  check('...and it does not open a second, competing toast',
    noticeSection.includes('transferNotice(') && !noticeSection.includes('notifyUser('),
    `${(noticeSection.match(/notifyUser\(/gu) ?? []).length} notifyUser call(s)`)
  check('a download reports its size', /translate\('transfer\.doneDownload', \{ name: [^)]*size:/u.test(client))
  // The upload's completion line must name the SERVER's byte count, and the
  // assertion is about the VALUE that reaches the message rather than about
  // the expression existing: `formatBytes(file.size)` and `formatBytes(landed)`
  // differ by a few characters and by everything the user reads.
  check('the upload reads the server\'s byte count',
    /const landed = typeof parsed\?\.bytes === 'number' && Number\.isFinite\(parsed\.bytes\) \? parsed\.bytes : file\.size/u.test(client))
  check('...and the queue\'s completion line names it',
    /const base = translate\('transfer\.doneUpload', \{ name: file\.name, size: formatBytes\(landed\) \}\)/u.test(client) &&
      /note: parts\.join\(' · '\)/u.test(client))
  check('the directory browser no longer hosts the queue inside its modal',
    !/TransferQueueInline/u.test(client) && !/sshwsp-queueinline/u.test(client))
  // A transfer belongs to the plugin, not to the directory the user happens to
  // be looking at. The dialog is browse-only now; the queue still lives in the
  // Files panel and survives navigating and closing the modal.
  check('navigating does not discard the transfer queue',
    !/setTransferDone\(null\)/u.test(client) &&
      /function TransferQueuePanel[\s\S]{0,120}?useTransferQueue\(\)/u.test(client))
}

// ------------------------------------------------- where a download lands
console.log('\n[a download reports a save only when it can see one]')

{
  const client = clientSource(pluginRoot)

  /** Lift one top-level `async function` out of the bundle by brace matching. */
  function lift (name) {
    const start = client.indexOf(`async function ${name} (`)
    if (start < 0) throw new Error(`client.js does not define ${name}()`)
    let depth = 0
    for (let i = client.indexOf('{', start); i < client.length; i += 1) {
      if (client[i] === '{') depth += 1
      else if (client[i] === '}') {
        depth -= 1
        if (depth === 0) {
          // eslint-disable-next-line no-new-func
          return new Function('window', `${client.slice(start, i + 1)}; return ${name}`)
        }
      }
    }
    throw new Error(`unbalanced braces in ${name}()`)
  }

  const pickFileTarget = lift('pickFileTarget')({})

  // The three outcomes must stay apart. "You cancelled" and "this browser
  // cannot ask" lead to opposite next steps, and collapsing them into a falsy
  // return is exactly how a cancel gets reported as a failure — or worse, a
  // failure gets silently treated as a cancel.
  const unsupported = await pickFileTarget('a.txt')
  check('no picker means "unsupported", not an error',
    unsupported.kind === 'unsupported', JSON.stringify(unsupported))

  const handle = { name: 'a.txt' }
  const picked = await lift('pickFileTarget')({ showSaveFilePicker: async () => handle })('a.txt')
  check('a chosen destination comes back as a handle',
    picked.kind === 'handle' && picked.handle === handle, JSON.stringify(picked.kind))

  const canceled = await lift('pickFileTarget')({
    showSaveFilePicker: async () => { const err = new Error('closed'); err.name = 'AbortError'; throw err },
  })('a.txt')
  check('closing the picker is "canceled", a distinct outcome',
    canceled.kind === 'canceled', JSON.stringify(canceled))

  const refused = await lift('pickFileTarget')({
    showSaveFilePicker: async () => { const err = new Error('denied'); err.name = 'SecurityError'; throw err },
  })('a.txt')
  check('a refusal is NOT reported as a cancel',
    refused.kind === 'unsupported', JSON.stringify(refused))

  // The ordering claim is the whole point of asking first: the picker needs the
  // activation the click granted, and the first network `await` spends it. A
  // source check is the only way to see it, and it is worth having because the
  // alternative is a bug that shows up only on large files.
  const rowStart = client.indexOf('async function downloadTreeRow (')
  if (rowStart < 0) throw new Error('client.js does not define downloadTreeRow()')
  let rowEnd = -1
  let depth = 0
  for (let i = client.indexOf('{', rowStart); i < client.length; i += 1) {
    if (client[i] === '{') depth += 1
    else if (client[i] === '}') {
      depth -= 1
      if (depth === 0) { rowEnd = i + 1; break }
    }
  }
  if (rowEnd < 0) throw new Error('unbalanced braces in downloadTreeRow()')
  const row = client.slice(rowStart, rowEnd)
  const pickAt = row.indexOf('await pickFileTarget(')
  const firstAt = row.indexOf('await ')
  check('the destination is chosen BEFORE the request is made',
    pickAt >= 0 && firstAt === pickAt, `pick@${pickAt} first@${firstAt}`)
  check('a cancelled picker transfers no bytes at all',
    row.includes("if (target.kind === 'canceled') return"), 'the cancel branch is missing')

  /** A writable double that records writes and whether it was closed. */
  function makeWritable () {
    const state = { chunks: [], closed: false, aborted: false }
    state.write = async (chunk) => { state.chunks.push(chunk) }
    state.close = async () => { state.closed = true }
    state.abort = async () => { state.aborted = true }
    return state
  }

  const streamIntoHandle = lift('streamIntoHandle')({})

  {
    const writable = makeWritable()
    const seen = []
    const response = new Response(new Uint8Array([1, 2, 3, 4, 5]))
    const written = await streamIntoHandle(
      { createWritable: async () => writable },
      response,
      (bytes) => { seen.push(bytes) },
    )
    check('the reported size is what the DISK accepted', written === 5, String(written))
    check('...and the writable is closed, which is what publishes it', writable.closed === true)
    check('...with progress reported as a running count',
      seen.length > 0 && seen[seen.length - 1] === 5, JSON.stringify(seen))
  }

  {
    // A failed write must ABORT: closing a short file publishes a truncated
    // download under the name the user chose, which reads as success.
    const writable = makeWritable()
    writable.write = async () => { throw new Error('disk full') }
    let threw = false
    try {
      await streamIntoHandle({ createWritable: async () => writable }, new Response(new Uint8Array([1, 2, 3])))
    } catch { threw = true }
    check('a failed write throws', threw)
    check('...and ABORTS instead of closing a short file', writable.aborted === true && writable.closed === false,
      `aborted=${writable.aborted} closed=${writable.closed}`)
  }

  // The anchor path can never know whether the file was saved, so it must not
  // claim it. Both locales have to carry the honest wording, because the
  // fallback is what most Chromium builds actually use inside a sandboxed frame.
  const startedLines = [...client.matchAll(/'transfer\.downloadStarted': '([^']*)'/gu)].map(match => match[1])
  check('both locales define the "started" wording', startedLines.length === 2, `${startedLines.length}`)
  check('neither claims the file was saved',
    startedLines.every(line => !/已下载|Downloaded/u.test(line)), JSON.stringify(startedLines))
  check('the fallback says who chooses the location',
    /浏览器/u.test(startedLines[0] ?? '') && /browser/iu.test(startedLines[1] ?? ''), JSON.stringify(startedLines))
}


  totalPassed += passed
  totalFailures += failures.length
})()

// ---------------------------------------------------------------------------
// zip-smoke.mjs
// ---------------------------------------------------------------------------
await (async () => {
/**
 * Verify the zip writer against a REAL reader.
 *
 * The lesson from the tar writer is repeated here because it applies twice over: a
 * hand-written writer whose verification is another hand-written parser proves
 * only that the two agree. The first tar writer wrote its size field in decimal,
 * every byte-level assertion passed, and every real archiver rejected the
 * result. A zip has MORE of those traps — the endianness of every field, the
 * CRC-32 that readers check before they will show any content, the data
 * descriptor that only matters because we stream.
 *
 * So this script builds archives with `src/transfer/archive.js` and then opens them with
 * Python's `zipfile`, which is an independent implementation that verifies CRCs
 * on read. If Python is unavailable the script still checks structure, and says
 * loudly that the real-reader half did not run.
 *
 * Run: node tests/zip-smoke.mjs
 */
const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '../..')
const { crc32Update, dosDateTime, zipStream, localHeader, centralHeader, dataDescriptor, zip64Extra } = await import(
  pathToFileURL(path.join(pluginRoot, 'src', 'transfer', 'archive.js')).href
)

let passed = 0
const failures = []
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

/** Collect a whole archive into one buffer. */
async function collect (entries) {
  const parts = []
  for await (const chunk of zipStream(entries())) parts.push(chunk)
  return Buffer.concat(parts)
}

/** An async iterable of the given buffers. */
async function * chunksOf (parts) {
  for (const part of parts) yield part
}

/** One file entry with real bytes. */
function fileEntry (name, parts, mtime = 1700000000) {
  const size = parts.reduce((total, part) => total + part.length, 0)
  return { path: name, size, mtime, type: '0', chunks: chunksOf(parts) }
}

console.log('\n=== zip smoke ===\n')

// ------------------------------------------------------------------- CRC-32
console.log('[CRC-32]')
// The canonical check value for "123456789" is 0xCBF43926. A wrong polynomial
// or a missing final XOR produces a plausible-looking but wrong number, which
// is exactly why this constant is quoted in the CRC literature.
check('crc32("123456789") === 0xCBF43926', crc32Update(0, Buffer.from('123456789')) === 0xcbf43926)
check('crc32("") === 0', crc32Update(0, Buffer.alloc(0)) === 0)
// Incremental across chunk boundaries must equal one-shot: the writer folds the
// checksum chunk by chunk as the bytes stream, so this is load-bearing.
{
  const whole = Buffer.from('the quick brown fox jumps over the lazy dog')
  const once = crc32Update(0, whole)
  let rolling = 0
  for (let index = 0; index < whole.length; index += 7) {
    rolling = crc32Update(rolling, whole.subarray(index, index + 7))
  }
  check('CRC folded per chunk equals one-shot', rolling === once, `${rolling} vs ${once}`)
}

// --------------------------------------------------------------- DOS datetime
console.log('\n[DOS date and time]')
{
  // 1980-01-01T00:00:00Z is the format's epoch: date = year<<9 | month<<5 | day.
  const epoch = dosDateTime(Date.UTC(1980, 0, 1) / 1000)
  check('1980-01-01 encodes as month 1 day 1 year 0', epoch.date === ((1 << 5) | 1), String(epoch.date))
  check('1980-01-01 has a zero time field', epoch.time === 0)
  // A time before the epoch cannot be represented and must NOT wrap around into
  // a future date, which is what a raw subtraction would do.
  const ancient = dosDateTime(Date.UTC(1970, 0, 1) / 1000)
  check('pre-1980 clamps to the epoch instead of wrapping', ancient.date === ((1 << 5) | 1) && ancient.time === 0)
  // Seconds are stored in units of two, so 58 becomes 29.
  const timed = dosDateTime(Date.UTC(2020, 5, 15, 12, 30, 58) / 1000)
  check('seconds are stored divided by two', (timed.time & 0x1f) === 29, String(timed.time & 0x1f))
}

// ---------------------------------------------------------- header structure
console.log('\n[header structure]')
{
  const header = localHeader({ name: Buffer.from('a.txt'), directory: false, descriptor: true, zip64: false, mtime: 0 })
  check('local header is 30 bytes', header.length === 30, String(header.length))
  check('local signature is PK\\x03\\x04', header.readUInt32LE(0) === 0x04034b50)
  // Bit 3 is the whole streaming premise: without it a reader expects the CRC
  // and sizes in this header, finds zeros, and treats the entry as empty.
  check('descriptor flag (bit 3) is set', (header.readUInt16LE(6) & 0x0008) !== 0)
  check('UTF-8 flag (bit 11) is set', (header.readUInt16LE(6) & 0x0800) !== 0)

  const dir = localHeader({ name: Buffer.from('d/'), directory: true, descriptor: false, zip64: false, mtime: 0 })
  check('a directory entry uses method 0 (stored)', dir.readUInt16LE(8) === 0)
}

// ------------------------------------------------------- data descriptor
console.log('\n[data descriptor bytes]')

/** Locate the end-of-central-directory record by signature. */
function eocdOffsetOf (buffer) {
  const floor = Math.max(0, buffer.length - 65_557)
  for (let at = buffer.length - 22; at >= floor; at -= 1) {
    if (buffer.readUInt32LE(at) === 0x06054b50) return at
  }
  throw new Error('no end-of-central-directory record')
}

/** Parse the central directory of an archive this writer produced. */
function readCentralDirectory (buffer) {
  const eocd = eocdOffsetOf(buffer)
  const count = buffer.readUInt16LE(eocd + 10)
  const cdOffset = buffer.readUInt32LE(eocd + 16)
  const entries = []
  let at = cdOffset
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw new Error(`central entry ${index} has the wrong signature at ${at}`)
    const nameLength = buffer.readUInt16LE(at + 28)
    const extraLength = buffer.readUInt16LE(at + 30)
    const commentLength = buffer.readUInt16LE(at + 32)
    entries.push({
      flags: buffer.readUInt16LE(at + 8),
      method: buffer.readUInt16LE(at + 10),
      crc: buffer.readUInt32LE(at + 16),
      compressed: buffer.readUInt32LE(at + 20),
      uncompressed: buffer.readUInt32LE(at + 24),
      localOffset: buffer.readUInt32LE(at + 42),
      name: buffer.subarray(at + 46, at + 46 + nameLength).toString('utf8'),
    })
    at += 46 + nameLength + extraLength + commentLength
  }
  return { eocd, cdOffset, entries }
}

/** Parse one local file header. */
function readLocalHeader (buffer, offset) {
  if (buffer.readUInt32LE(offset) !== 0x04034b50) throw new Error(`no local file header at ${offset}`)
  const nameLength = buffer.readUInt16LE(offset + 26)
  const extraLength = buffer.readUInt16LE(offset + 28)
  return {
    version: buffer.readUInt16LE(offset + 4),
    flags: buffer.readUInt16LE(offset + 6),
    method: buffer.readUInt16LE(offset + 8),
    crc: buffer.readUInt32LE(offset + 14),
    compressed: buffer.readUInt32LE(offset + 18),
    uncompressed: buffer.readUInt32LE(offset + 22),
    name: buffer.subarray(offset + 30, offset + 30 + nameLength).toString('utf8'),
    dataOffset: offset + 30 + nameLength + extraLength,
  }
}

/**
 * Read a data descriptor in either legal shape: the signature is optional.
 * Widths come from the caller because bit 3 makes the central directory the
 * authority for whether the entry is zip64.
 */
function readDescriptor (buffer, offset, zip64 = false) {
  const signed = buffer.readUInt32LE(offset) === 0x08074b50
  const body = signed ? offset + 4 : offset
  const crc = buffer.readUInt32LE(body)
  const compressed = zip64 ? Number(buffer.readBigUInt64LE(body + 4)) : buffer.readUInt32LE(body + 4)
  const uncompressed = zip64 ? Number(buffer.readBigUInt64LE(body + 12)) : buffer.readUInt32LE(body + 8)
  const length = (signed ? 4 : 0) + 4 + (zip64 ? 16 : 8)
  return { signed, crc, compressed, uncompressed, length, next: offset + length }
}

{
  const first = Buffer.from('descriptor payload '.repeat(8))
  const second = Buffer.from('second entry bytes')
  const zip = await collect(async function * () {
    yield fileEntry('first.txt', [first])
    yield fileEntry('second.txt', [second])
  })
  const central = readCentralDirectory(zip)
  check('the central directory lists both file entries', central.entries.length === 2, String(central.entries.length))

  const firstLocal = readLocalHeader(zip, central.entries[0].localOffset)
  check('the first local header starts the archive', central.entries[0].localOffset === 0)
  check('a streamed file sets flag bit 3 (data descriptor)', (firstLocal.flags & 0x0008) !== 0, `flags=0x${firstLocal.flags.toString(16)}`)
  check('...and leaves CRC and sizes zero in the local header',
    firstLocal.crc === 0 && firstLocal.compressed === 0 && firstLocal.uncompressed === 0,
    `${firstLocal.crc}/${firstLocal.compressed}/${firstLocal.uncompressed}`)

  const firstCentral = central.entries[0]
  const firstDescriptorAt = firstLocal.dataOffset + firstCentral.compressed
  check('the descriptor carries the optional 0x08074b50 signature',
    zip.readUInt32LE(firstDescriptorAt) === 0x08074b50, `0x${zip.readUInt32LE(firstDescriptorAt).toString(16)}`)
  const firstDescriptor = readDescriptor(zip, firstDescriptorAt)
  check('the descriptor CRC matches the source bytes and the central directory',
    firstDescriptor.crc === crc32Update(0, first) && firstDescriptor.crc === firstCentral.crc,
    `${firstDescriptor.crc} vs ${crc32Update(0, first)} / ${firstCentral.crc}`)
  check('the descriptor compressed size matches the bytes written',
    firstDescriptor.compressed === firstCentral.compressed,
    `${firstDescriptor.compressed} vs ${firstCentral.compressed}`)
  check('the descriptor uncompressed size matches the source length',
    firstDescriptor.uncompressed === first.length && firstDescriptor.uncompressed === firstCentral.uncompressed,
    `${firstDescriptor.uncompressed} vs ${first.length} / ${firstCentral.uncompressed}`)
  check('a non-zip64 descriptor is 16 bytes including its signature', firstDescriptor.length === 16, String(firstDescriptor.length))
  check('the next local header begins right after the descriptor',
    firstDescriptor.next === central.entries[1].localOffset &&
      zip.readUInt32LE(firstDescriptor.next) === 0x04034b50,
    `descriptor end ${firstDescriptor.next}, next local ${central.entries[1].localOffset}`)

  const secondLocal = readLocalHeader(zip, central.entries[1].localOffset)
  const secondDescriptor = readDescriptor(zip, secondLocal.dataOffset + central.entries[1].compressed)
  check('the last descriptor ends exactly at the central directory',
    secondDescriptor.next === central.cdOffset && zip.readUInt32LE(secondDescriptor.next) === 0x02014b50,
    `descriptor end ${secondDescriptor.next}, central directory ${central.cdOffset}`)

  // Non-descriptor path: zipStream uses it only for directory entries. This
  // writer streams every file, so it never writes a CRC/size into a local
  // header — a non-descriptor header keeps bit 3 clear and the values at zero,
  // and the central directory carries the truth.
  const plain = localHeader({ name: Buffer.from('plain.txt'), directory: false, descriptor: false, zip64: false, mtime: 0 })
  check('a non-descriptor local header keeps bit 3 clear',
    (plain.readUInt16LE(6) & 0x0008) === 0, `flags=0x${plain.readUInt16LE(6).toString(16)}`)
  check('...and this writer leaves CRC/sizes for the central directory',
    plain.readUInt32LE(14) === 0 && plain.readUInt32LE(18) === 0 && plain.readUInt32LE(22) === 0)
}

// ---------------------------------------------------- ZIP64 descriptor shape
console.log('\n[ZIP64 descriptor shape]')
{
  const header = localHeader({ name: Buffer.from('big.bin'), directory: false, descriptor: true, zip64: true, mtime: 0 })
  check('a zip64 entry announces version 45', header.readUInt16LE(4) === 45, String(header.readUInt16LE(4)))
  check('...still sets flag bit 3', (header.readUInt16LE(6) & 0x0008) !== 0)
  check('...and declares no local extra field: the 8-byte widths live in the descriptor',
    header.readUInt16LE(28) === 0, String(header.readUInt16LE(28)))

  const descriptor = dataDescriptor(0x12345678, 0x100000001, 0x200000002, true)
  check('a zip64 descriptor is 24 bytes including its signature', descriptor.length === 24, String(descriptor.length))
  check('...with CRC at 4 and the 8-byte compressed size at 8',
    descriptor.readUInt32LE(0) === 0x08074b50 &&
      descriptor.readUInt32LE(4) === 0x12345678 &&
      descriptor.readBigUInt64LE(8) === 0x100000001n,
    `${descriptor.readUInt32LE(0).toString(16)} ${descriptor.readUInt32LE(4).toString(16)} ${descriptor.readBigUInt64LE(8)}`)
  check('...and the 8-byte uncompressed size at 16',
    descriptor.readBigUInt64LE(16) === 0x200000002n, String(descriptor.readBigUInt64LE(16)))

  const small = dataDescriptor(0x12345678, 0x100, 0x200, false)
  check('a non-zip64 descriptor keeps 4-byte sizes',
    small.length === 16 && small.readUInt32LE(8) === 0x100 && small.readUInt32LE(12) === 0x200)

  // The fixed central-directory fields are replaced by 0xffffffff sentinels
  // when they overflow, and the real 8-byte values move into zip64Extra.
  const central = centralHeader({
    name: Buffer.from('big.bin'), crc: 0x12345678, compressed: 0x100000001, uncompressed: 0x200000002,
    offset: 0xffffffff, directory: false, zip64: true, mtime: 0,
  })
  check('the central directory writes the 0xffffffff sentinels',
    central.readUInt32LE(20) === 0xffffffff && central.readUInt32LE(24) === 0xffffffff && central.readUInt32LE(42) === 0xffffffff)
  check('...and carries the real values in the zip64 extra field',
    central.includes(zip64Extra({ compressed: 0x100000001, uncompressed: 0x200000002, offset: 0xffffffff })))
}

// ------------------------------------------------------- external readers
console.log('\n[against Python zipfile]')
const scratch = await mkdtemp(path.join(tmpdir(), 'dsh-zip-'))

/** A Python interpreter that can import zipfile, or undefined. */
function pythonWithZipfile () {
  for (const candidate of ['python', 'python3']) {
    try {
      execFileSync(candidate, ['-c', 'import zipfile'], { stdio: 'pipe' })
      return candidate
    } catch { /* try the next spelling */ }
  }
  return undefined
}

/** True when a real `unzip` is installed. */
function unzipAvailable () {
  const probe = spawnSync('unzip', ['-v'], { encoding: 'utf8' })
  return probe.error === undefined && probe.status === 0
}

const python = pythonWithZipfile()
const pythonAvailable = python !== undefined

try {
  // ------------------------------------- a descriptor without the optional signature
  console.log('\n[a descriptor without the optional signature]')
  {
    const payload = Buffer.from('unsigned descriptor payload\n')
    const zip = await collect(async function * () { yield fileEntry('unsigned.txt', [payload]) })
    const central = readCentralDirectory(zip)
    const local = readLocalHeader(zip, central.entries[0].localOffset)
    const descriptorAt = local.dataOffset + central.entries[0].compressed
    const signed = readDescriptor(zip, descriptorAt)
    check('the writer emits the signature by default', signed.signed === true)

    // The format allows the signature to be omitted. Strip those four bytes
    // and repair the one absolute offset that points past them (the EOCD's
    // start of central directory), producing a legal unsigned-descriptor zip.
    const cdOffset = zip.readUInt32LE(eocdOffsetOf(zip) + 16)
    const unsignedZip = Buffer.concat([zip.subarray(0, descriptorAt), zip.subarray(descriptorAt + 4)])
    unsignedZip.writeUInt32LE(cdOffset - 4, eocdOffsetOf(unsignedZip) + 16)
    const repaired = readCentralDirectory(unsignedZip)
    const repairedLocal = readLocalHeader(unsignedZip, repaired.entries[0].localOffset)
    const unsignedDescriptor = readDescriptor(unsignedZip, repairedLocal.dataOffset + repaired.entries[0].compressed)
    check('the test parser reads an unsigned descriptor',
      unsignedDescriptor.signed === false &&
        unsignedDescriptor.crc === crc32Update(0, payload) &&
        unsignedDescriptor.compressed === repaired.entries[0].compressed &&
        unsignedDescriptor.uncompressed === payload.length,
      JSON.stringify(unsignedDescriptor))
    check('...and lands exactly on the central directory afterwards',
      unsignedDescriptor.next === repaired.cdOffset &&
        unsignedZip.readUInt32LE(repaired.cdOffset) === 0x02014b50,
      `descriptor end ${unsignedDescriptor.next}, central directory ${repaired.cdOffset}`)

    if (python === undefined) {
      console.log('  SKIP  no Python with zipfile — the unsigned-descriptor archive was not read by an external tool')
    } else {
      const unsignedPath = path.join(scratch, 'unsigned-descriptor.zip')
      await writeFile(unsignedPath, unsignedZip)
      const script = [
        'import sys, zipfile',
        'path = sys.argv[1]',
        'with zipfile.ZipFile(path) as archive:',
        '    bad = archive.testzip()',
        '    data = archive.read("unsigned.txt")',
        '    print("OK" if bad is None and len(data) == int(sys.argv[2]) else "BAD")',
      ].join('\n')
      let output = ''
      let readError
      try {
        output = execFileSync(python, ['-c', script, unsignedPath, String(payload.length)], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
      } catch (error) {
        readError = String(error.stderr ?? error.message)
      }
      check('Python zipfile accepts a descriptor without the signature',
        readError === undefined && output === 'OK', readError ?? output)
    }
  }

  // ------------------------------------- complete multi-file archive
  console.log('\n[against Python zipfile: complete archive]')
  {
    const readme = Buffer.from('hello archive\n')
    const deep = Buffer.from('deep\n')
    const random = randomBytes(60_000)
    const repeated = Buffer.from('repeat block '.repeat(5000))
    const expected = new Map([
      ['project/readme.txt', readme],
      ['project/empty.txt', Buffer.alloc(0)],
      ['project/子目录/数据.bin', random],
      ['project/repeat.txt', repeated],
      ['project/nested/deep/file.txt', deep],
    ])
    const archive = await collect(async function * () {
      yield { path: 'project/', type: '5', mtime: 1700000000 }
      yield fileEntry('project/readme.txt', [readme])
      yield fileEntry('project/empty.txt', [])
      yield fileEntry('project/子目录/数据.bin', [random.subarray(0, 25_000), random.subarray(25_000)])
      yield fileEntry('project/repeat.txt', [repeated.subarray(0, 40_000), repeated.subarray(40_000)])
      yield fileEntry('project/nested/deep/file.txt', [deep])
    })
    const archivePath = path.join(scratch, 'tree.zip')
    await writeFile(archivePath, archive)
    console.log(`  (built a ${archive.length}-byte archive)`)

    if (!pythonAvailable) {
      console.log('  SKIP  no Python with zipfile — the real-reader half did NOT run')
    } else {
      const script = `
import hashlib, json, sys, zipfile
path = sys.argv[1]
result = {"names": [], "errors": [], "contents": {}, "testzip": None}
with zipfile.ZipFile(path) as archive:
    bad = archive.testzip()
    result["testzip"] = bad
    if bad is not None:
        result["errors"].append("CRC mismatch in " + bad)
    for info in archive.infolist():
        result["names"].append(info.filename)
        if not info.is_dir():
            data = archive.read(info.filename)
            result["contents"][info.filename] = {
                "len": len(data),
                "crc": info.CRC,
                "sha256": hashlib.sha256(data).hexdigest(),
            }
print(json.dumps(result))
`
      const scriptPath = path.join(scratch, 'inspect.py')
      await writeFile(scriptPath, script)
      let parsed
      let readError
      try {
        const output = execFileSync(python, [scriptPath, archivePath], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
        parsed = JSON.parse(output)
      } catch (error) {
        readError = String(error.stderr ?? error.message)
      }

      check('a real reader opens the archive', readError === undefined, readError)
      if (parsed !== undefined) {
        check('zipfile.testzip() returns None', parsed.testzip === null, String(parsed.testzip))
        check('no entry fails its CRC check', parsed.errors.length === 0, parsed.errors.join('; '))
        check('every entry is present', parsed.names.length === 6, parsed.names.join(','))
        check('directory entry keeps its trailing slash', parsed.names.includes('project/'))
        check('nested UTF-8 name survives', parsed.names.includes('project/子目录/数据.bin'), parsed.names.join(','))
        check('small file has the right length', parsed.contents['project/readme.txt']?.len === 14, JSON.stringify(parsed.contents['project/readme.txt']))
        check('empty file is a real zero-length entry', parsed.contents['project/empty.txt']?.len === 0)
        for (const [name, bytes] of expected) {
          const actual = parsed.contents[name]
          const expectedHash = createHash('sha256').update(bytes).digest('hex')
          check(`reader content matches the source bytes for ${name}`,
            actual?.len === bytes.length && actual?.sha256 === expectedHash,
            `${actual?.len} bytes, sha256 ${actual?.sha256 ?? 'missing'}`)
        }
        // The CRC the READER reports must equal the one this writer computed over
        // the source bytes. Python already verified it on read (testzip), but
        // comparing the numbers catches a writer that reports a right CRC for the
        // wrong bytes.
        const readerCrc = parsed.contents['project/readme.txt']?.crc
        check('reader CRC matches the source bytes', readerCrc === crc32Update(0, readme), `${readerCrc}`)
      }
    }

    console.log('\n[system unzip -t]')
    if (!unzipAvailable()) {
      if (process.env.CI === 'true' || process.env.CI === '1') {
        check('unzip is available in CI', false, 'unzip -v failed; the external unzip -t reader must run in CI')
      } else {
        console.log('  SKIP  unzip is not installed, skipping unzip -t external check')
      }
    } else {
      const result = spawnSync('unzip', ['-t', archivePath], { encoding: 'utf8' })
      const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
      check('unzip -t exits with status 0', result.status === 0,
        `status=${String(result.status)}${result.error === undefined ? '' : ` error=${result.error.message}`} ${output.split('\n').slice(0, 4).join(' | ')}`)
    }

    console.log('\n[empty entry uses store, not an invalid empty deflate stream]')
    {
      const methods = new Map()
      let offset = 0
      while ((offset = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), offset)) !== -1) {
        const nameLength = archive.readUInt16LE(offset + 28)
        const extraLength = archive.readUInt16LE(offset + 30)
        const commentLength = archive.readUInt16LE(offset + 32)
        methods.set(archive.subarray(offset + 46, offset + 46 + nameLength).toString('utf8'), archive.readUInt16LE(offset + 10))
        offset += 46 + nameLength + extraLength + commentLength
      }
      check('empty file is stored (method 0), readable by strict zip tools', methods.get('project/empty.txt') === 0,
        JSON.stringify([...methods]))
      check('non-empty files still use deflate (method 8)', methods.get('project/readme.txt') === 8 &&
        methods.get('project/repeat.txt') === 8, JSON.stringify([...methods]))
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

// ------------------------------------------------------------- stored vs deflate
console.log('\n[compression]')
{
  // Highly compressible input must actually get smaller, or "deflate" is a lie
  // and the archive is a stored one wearing method 8.
  const repeat = Buffer.from('a'.repeat(200_000))
  const archive = await collect(async function * () {
    yield fileEntry('a.txt', [repeat])
  })
  check('compressible data is deflated', archive.length < 5_000, `${archive.length} bytes`)
  // A deflate stream can expand slightly on incompressible input; what must NOT
  // happen is silent truncation. The bytes have to be genuinely random for this
  // to mean anything: the first version of this check used `(i * 37) % 256`,
  // which is periodic and deflates to 2 KB — it passed the "deflated" assertion
  // and told us nothing about the incompressible case.
  const incompressible = randomBytes(120_000)
  const packing = await collect(async function * () {
    yield fileEntry('b.bin', [incompressible])
  })
  check('incompressible data is preserved, not truncated', packing.length >= incompressible.length, `${packing.length} vs ${incompressible.length}`)
}

// ------------------------------------------------------------ declared size
console.log('\n[declared size enforcement]')
{
  // A source that delivers fewer bytes than it declared is a corrupt archive,
  // not a short entry: every following header would land at the wrong offset.
  let threw
  try {
    const bad = { path: 'short.bin', size: 100, mtime: 0, type: '0', chunks: chunksOf([Buffer.alloc(10)]) }
    await collect(async function * () { yield bad })
  } catch (error) {
    threw = error
  }
  check('a short entry throws instead of emitting a corrupt archive', threw !== undefined)

  let overThrew
  try {
    const over = { path: 'long.bin', size: 10, mtime: 0, type: '0', chunks: chunksOf([Buffer.alloc(500)]) }
    await collect(async function * () { yield over })
  } catch (error) {
    overThrew = error
  }
  check('an over-long entry throws too', overThrew !== undefined)
}

  totalPassed += passed
  totalFailures += failures.length
})()

console.log(`\n=== ${totalPassed} passed, ${totalFailures} failed ===`)
if (totalFailures > 0) {
  console.log('\nfailures:')
  process.exit(1)
}
