/**
 * Reading a tar stream back into members, and refusing what cannot be trusted.
 *
 * `tar-entries.js` is the import half of the archive support, and it exists for
 * one reason: a packed transfer must understand what it received before it
 * agrees to write any of it. Two properties carry that:
 *
 *  - **A member cannot escape the destination.** `..`, an absolute path, a drive
 *    letter, a NUL — and, the one P17 was filed for, a BACKSLASH: tar names are
 *    POSIX, but the importer may run on Windows where `path.join` turns
 *    `..\outside` into a parent-directory hop that no `/` segment reveals.
 *  - **The byte count is the header's.** A member that ends early must be an
 *    error, because silently accepting it shifts every following header.
 *
 * The refusal is the WHOLE archive, not the offending member: a caller must
 * never half-write a tree it cannot vouch for. That is asserted directly, since
 * "the bad member was skipped" is the wrong-but-green behaviour.
 *
 * The writer is in `archive.js` and has its own suite (`archive-smoke`); this
 * one round-trips through it so the bytes are the plugin's own, not hand-built.
 *
 * Run: node tests/core/tar-entries-smoke.mjs
 */

import { Readable } from 'node:stream'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== tar entries smoke ===\n')

const {
  TAR_BLOCK,
  TAR_MAX_MEMBER_BYTES,
  TarImportError,
  assertMemberPath,
  parseTarHeader,
  tarEntries,
} = await import(pathToFileURL(path.join(pluginRoot, 'src/transfer/tar-entries.js')).href)
const { tarHeader, tarStream } = await import(
  pathToFileURL(path.join(pluginRoot, 'src/transfer/archive.js')).href
)

/** Run `source` through the reader and return `{members, error}`. */
async function readAll (source) {
  const members = []
  try {
    for await (const member of tarEntries(source)) {
      const record = { path: member.path, type: member.type, size: member.size, mode: member.mode }
      if (member.chunks !== undefined) {
        const parts = []
        for await (const chunk of member.chunks) parts.push(chunk)
        record.body = Buffer.concat(parts).toString('utf8')
      }
      members.push(record)
    }
    return { members, error: undefined }
  } catch (error) {
    return { members, error }
  }
}

/** A stream of one buffer, as the transfer layer hands one over. */
const streamOf = bytes => Readable.from([Buffer.from(bytes)])

/** The bytes the plugin's own writer produces for these entries. */
async function archiveOf (entries) {
  const chunks = []
  for await (const chunk of tarStream(entries)) chunks.push(chunk)
  return Buffer.concat(chunks)
}

/** A single hand-built header, for the shapes the writer refuses to produce. */
const headerFor = (overrides) => tarHeader({ path: 'x', size: 0, mode: 0o644, mtime: 0, type: '0', ...overrides })

// ---------------------------------------------------------------------------
console.log('[1] a well-formed archive round-trips')
// ---------------------------------------------------------------------------
{
  const bytes = await archiveOf([
    { path: 'dir/', type: '5', mode: 0o755, mtime: 0 },
    { path: 'dir/a.txt', type: '0', size: 5, mode: 0o644, mtime: 0, chunks: Readable.from([Buffer.from('alpha')]) },
    { path: 'dir/b.txt', type: '0', size: 4, mode: 0o640, mtime: 0, chunks: Readable.from([Buffer.from('beta')]) },
  ])
  const { members, error } = await readAll(streamOf(bytes))
  check('the archive reads without error', error === undefined, String(error))
  check('every member is reported, in archive order',
    members.map(member => member.path).join(',') === 'dir,dir/a.txt,dir/b.txt',
    members.map(member => member.path).join(','))
  check('a directory is a directory', members[0].type === 'directory')
  check('a directory carries no size', members[0].size === 0)
  check('a file keeps its bytes', members[1].body === 'alpha')
  check('a file keeps its mode', members[2].mode === 0o640, members[2].mode.toString(8))
  check('the directory mode survives too', members[0].mode === 0o755, members[0].mode.toString(8))
}

// ---------------------------------------------------------------------------
console.log('[2] a member that would escape the destination is refused')
// ---------------------------------------------------------------------------
// Each case is a whole-archive refusal: `error` set AND nothing yielded after
// the offending member, because a half-written tree is the outcome the check
// exists to prevent.
for (const [label, name] of [
  ['a parent hop', '../outside.txt'],
  ['a parent hop in the middle', 'a/../../outside.txt'],
  ['an absolute path', '/etc/passwd'],
  ['a drive letter', 'C:/Windows/win.ini'],
  ['a drive letter with a backslash', 'C:\\Windows\\win.ini'],
  ['a backslash parent hop (the Windows shape)', '..\\outside.txt'],
  ['a backslash path with no `..` at all', 'a\\b\\c.txt'],
]) {
  let error
  try {
    assertMemberPath(name)
  } catch (caught) {
    error = caught
  }
  check(`${label} is refused`, error instanceof TarImportError, String(error))
  check(`...with the EIMPORT code and the member named`,
    error?.code === 'EIMPORT' && error?.member === name, String(error?.member))
}
check('a nested name is accepted', (assertMemberPath('a/b/c.txt'), true) === true)
check('a dot-relative name is accepted', (assertMemberPath('./a/b.txt'), true) === true)
// A KNOWN residual, pinned so it is a decision rather than a surprise: a
// drive-RELATIVE name (`D:evil.txt`, no separator after the colon) is not an
// absolute path, and the importer resolves every member under its staging
// directory with `path.join`, so it lands as a literal `D:evil.txt` INSIDE the
// staging tree rather than on drive D. Nothing escapes; the member is simply
// uncreatable on Windows, so the write fails loudly at that member. Tightening
// this would mean refusing names the POSIX tar format permits.
check('a drive-relative name is not treated as absolute',
  (() => { try { assertMemberPath('D:evil.txt'); return true } catch { return false } })())
check('an empty name is refused', (() => {
  try { assertMemberPath(''); return false } catch { return true }
})())
check('a NUL byte in the name is refused', (() => {
  try { assertMemberPath('a\0b'); return false } catch (error) { return error.member === 'a\0b' }
})())
check('a non-string name is refused', (() => {
  try { assertMemberPath(undefined); return false } catch { return true }
})())

// ---------------------------------------------------------------------------
console.log('[3] the archive is refused as a whole, before anything is written')
// ---------------------------------------------------------------------------
{
  // A hand-built archive whose SECOND member escapes. The first one is valid,
  // so "everything before the bad member" is exactly the half-written tree a
  // per-member skip would produce.
  const good = await archiveOf([
    { path: 'ok.txt', type: '0', size: 2, mode: 0o644, mtime: 0, chunks: Readable.from([Buffer.from('hi')]) },
  ])
  const evilBody = Buffer.from('pwn')
  const evilHeader = tarHeader({ path: 'evil/../../escape.txt', size: evilBody.length, mode: 0o644, mtime: 0, type: '0' })
  const bytes = Buffer.concat([good.subarray(0, good.length - TAR_BLOCK * 2), evilHeader, evilBody,
    Buffer.alloc(TAR_BLOCK - (evilBody.length % TAR_BLOCK))])
  const { members, error } = await readAll(streamOf(bytes))
  check('the traversal archive is refused', error instanceof TarImportError, String(error))
  check('...and the error names the member', String(error?.member).includes('escape.txt'), String(error?.member))
  check('...and the reader stopped at it', members.length === 1, `${members.length} yielded`)
}

// ---------------------------------------------------------------------------
console.log('[4] the byte count is the header\'s, not the stream\'s')
// ---------------------------------------------------------------------------
{
  // Declares 10 bytes, carries 4, and then the stream ENDS. Accepting it would
  // hand the caller four bytes where it promised ten and, in a longer archive,
  // shift every following header by six bytes and turn the rest into noise.
  const bytes = Buffer.concat([headerFor({ path: 'short.txt', size: 10 }), Buffer.from('abcd')])
  const { error } = await readAll(streamOf(bytes))
  check('a member that ends early is an error', error instanceof TarImportError, String(error))
  check('...and the message says which member', String(error?.message).includes('short.txt'), String(error?.message))
}
{
  // A stream that stops in the middle of a header block. The reader treats a
  // partial block as the end of the archive and stops WITHOUT an error — there
  // is no member to describe, and the alternative (inventing one) is worse.
  // A truncated archive is therefore NOT caught here; it is caught one layer up,
  // by `execStream`, which rejects when the host's exit status never arrives
  // (`packed.js`: "a stream that stopped is not a stream that finished"). This
  // assertion pins that division of labour rather than pretending otherwise.
  const partial = headerFor({ path: 'torn.txt', size: 4 }).subarray(0, 200)
  const { members, error } = await readAll(streamOf(partial))
  check('a torn header yields no member', members.length === 0, String(members.length))
  check('...and is not reported as a member-shaped error',
    error === undefined, String(error))
}

// ---------------------------------------------------------------------------
console.log('[4b] the streaming reader agrees with the packed path about truncation')
// ---------------------------------------------------------------------------
{
  // The property the layer above depends on: a body that arrives short is an
  // error HERE, so `packedDownload` never has to guess whether a half-received
  // archive was complete. Asserted on a member whose body is cut mid-way with
  // more archive bytes promised after it.
  const bytes = Buffer.concat([
    headerFor({ path: 'cut.txt', size: 2000 }),
    Buffer.alloc(600, 0x61),
  ])
  const { error } = await readAll(streamOf(bytes))
  check('a body cut mid-way is refused rather than padded with nothing',
    error instanceof TarImportError, String(error))
}
{
  // The declared size is absurd: a bomb is refused from the header, before a
  // single body byte is read.
  const bytes = Buffer.concat([headerFor({ path: 'big.bin', size: TAR_MAX_MEMBER_BYTES + 1 }), Buffer.alloc(TAR_BLOCK)])
  const { error } = await readAll(streamOf(bytes))
  check('a member past the supported maximum is refused',
    error instanceof TarImportError && /maximum/u.test(String(error?.message)), String(error?.message))
}

// ---------------------------------------------------------------------------
console.log('[5] the header fields')
// ---------------------------------------------------------------------------
{
  const block = headerFor({ path: 'a/b.txt', size: 100, mode: 0o600, mtime: 1_700_000_000 })
  const parsed = parseTarHeader(block)
  check('the name is read back', parsed.path === 'a/b.txt', parsed.path)
  check('the size is read as OCTAL, not decimal', parsed.size === 100, String(parsed.size))
  check('the mode is read back', parsed.mode === 0o600, parsed.mode.toString(8))
  check('the mtime is read back', parsed.mtime === 1_700_000_000, String(parsed.mtime))
  check('a regular file is type 0', parsed.type === '0')
}
check('a zero block is the end of the archive', (() => {
  return parseTarHeader(Buffer.alloc(TAR_BLOCK)) === null
})())
check('a short block is refused', (() => {
  try { parseTarHeader(Buffer.alloc(TAR_BLOCK - 1)); return false } catch (error) { return error instanceof TarImportError }
})())
{
  // A long path spills into `prefix`, and the reader joins the two with a slash.
  // ustar is the format the writer emits, so this is the ordinary long-name path.
  const long = `${'d'.repeat(90)}/${'f'.repeat(90)}.txt`
  const parsed = parseTarHeader(headerFor({ path: long, size: 1 }))
  check('a long path is carried in prefix+name and rejoins exactly', parsed.path === long,
    `${parsed.path.length} vs ${long.length}`)
}

// ---------------------------------------------------------------------------
console.log('[6] member kinds this reader does not recreate')
// ---------------------------------------------------------------------------
{
  // Links and devices are REPORTED with their body skipped, so a caller can
  // count what it did not recreate instead of pretending the tree is complete.
  const bytes = Buffer.concat([
    headerFor({ path: 'link', size: 0, type: '2' }),
    headerFor({ path: 'after.txt', size: 2 }),
    Buffer.from('hi'),
    Buffer.alloc(TAR_BLOCK),
    Buffer.alloc(TAR_BLOCK * 2),
  ])
  const { members, error } = await readAll(streamOf(bytes))
  check('an unsupported member type is reported, not thrown', error === undefined, String(error))
  check('...as type "other"', members[0]?.type === 'other', members[0]?.type)
  check('...and the reader continues to the next member',
    members[1]?.path === 'after.txt' && members[1]?.body === 'hi')
}
{
  // A GNU long-name header (`L`) carries the next member's real name.
  const longName = `${'x'.repeat(150)}/file.txt`
  const body = Buffer.from(longName, 'utf8')
  const padding = TAR_BLOCK - (body.length % TAR_BLOCK)
  const bytes = Buffer.concat([
    headerFor({ path: '././@LongLink', size: body.length, type: 'L' }),
    body,
    Buffer.alloc(padding),
    headerFor({ path: 'truncated-name', size: 2 }),
    Buffer.from('ok'),
    Buffer.alloc(TAR_BLOCK),
    Buffer.alloc(TAR_BLOCK * 2),
  ])
  const { members, error } = await readAll(streamOf(bytes))
  check('a GNU long name overrides the short one', error === undefined, String(error))
  check('...so the member carries the long path', members[0]?.path === longName, members[0]?.path)
}
{
  // A pax header (`x`) is metadata about the next member; this reader skips it
  // entirely rather than interpreting keys it does not implement.
  const pax = Buffer.from('30 mtime=1700000000.000000000\n', 'utf8')
  const padding = TAR_BLOCK - (pax.length % TAR_BLOCK)
  const bytes = Buffer.concat([
    headerFor({ path: 'PaxHeader', size: pax.length, type: 'x' }),
    pax,
    Buffer.alloc(padding),
    headerFor({ path: 'real.txt', size: 2 }),
    Buffer.from('hi'),
    Buffer.alloc(TAR_BLOCK),
    Buffer.alloc(TAR_BLOCK * 2),
  ])
  const { members } = await readAll(streamOf(bytes))
  check('a pax header is skipped and does not become a member',
    members.length === 1 && members[0].path === 'real.txt',
    members.map(member => member.path).join(','))
}
{
  // One zero block is enough to stop: nothing after it can be trusted.
  const bytes = Buffer.concat([
    headerFor({ path: 'first.txt', size: 2 }),
    Buffer.from('hi'),
    Buffer.alloc(TAR_BLOCK),
    headerFor({ path: 'ignored.txt', size: 2 }),
    Buffer.from('no'),
  ])
  const { members } = await readAll(streamOf(bytes))
  check('reading stops at the end-of-archive block',
    members.length === 1 && members[0].path === 'first.txt',
    members.map(member => member.path).join(','))
}

// ---------------------------------------------------------------------------
console.log('[7] a member body is streamed, not buffered whole')
// ---------------------------------------------------------------------------
{
  // The reader hands out chunks so a caller decides how much to consume. A
  // 1 MiB member must arrive in pieces, and reading only the first piece must
  // leave the reader able to skip the rest correctly.
  const body = Buffer.alloc(1024 * 1024, 0x61)
  const bytes = Buffer.concat([
    headerFor({ path: 'big.txt', size: body.length }),
    body,
    Buffer.alloc(TAR_BLOCK),
    Buffer.alloc(TAR_BLOCK * 2),
  ])
  let chunkCount = 0
  let total = 0
  for await (const member of tarEntries(streamOf(bytes))) {
    for await (const chunk of member.chunks) {
      chunkCount += 1
      total += chunk.length
    }
  }
  check('a 1 MiB body arrives in several chunks', chunkCount > 1, String(chunkCount))
  check('...totalling exactly the declared size', total === body.length, String(total))
}

// ---------------------------------------------------------------------------
console.log('[8] the constants the transfer layer shares')
// ---------------------------------------------------------------------------
check('a block is 512 bytes', TAR_BLOCK === 512, String(TAR_BLOCK))
check('the member ceiling is 1 GiB', TAR_MAX_MEMBER_BYTES === 1024 * 1024 * 1024,
  String(TAR_MAX_MEMBER_BYTES))
check('the import code is the one the transfer layer reports',
  new TarImportError('x').code === 'EIMPORT')

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
