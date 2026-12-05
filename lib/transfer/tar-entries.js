/**
 * Reading a tar stream back into members.
 *
 * `archive.js` WRITES tar (`tarStream`) for the "download as .tar" button; this
 * is the other direction, and it exists because a packed directory transfer has
 * to understand what it received before it agrees to write any of it. Two
 * properties matter and both are enforced here rather than at the call site:
 *
 *  - **A member cannot escape.** The tar format lets a header carry `..`, an
 *    absolute path, or both, and a naive extractor writes outside the
 *    destination — the classic archive traversal. `tarEntries` refuses the whole
 *    archive on the first such member (`EIMPORT`) instead of skipping it, so a
 *    caller never half-writes a tree it cannot vouch for.
 *  - **The byte count is the header's, not the stream's.** A member that ends
 *    early is an error, and a member that says it is longer than it is would
 *    shift every following header. `chunks` yields exactly `size` bytes or
 *    throws.
 *
 * Members are pulled lazily, so the caller decides how much of the stream to
 * consume; the reader never buffers a whole member.
 *
 * Supported: ustar names (with `prefix`), GNU long names (`L`), pax headers
 * (`x` / `g`, skipped), directories (`5`), regular files (`0` / NUL). Links,
 * devices and anything else are reported as `type: 'other'` with their body
 * skipped — a caller counts them instead of pretending the tree is complete.
 *
 * @module @shiqyka/dsh-ssh-workspace/tar-entries
 */

/** Bytes per tar block. */
export const TAR_BLOCK = 512

/** The largest member this reader will describe; larger is a bomb, not a file. */
export const TAR_MAX_MEMBER_BYTES = 1024 * 1024 * 1024

/** A traversal attempt, as one error code the transfer layer reports. */
export class TarImportError extends Error {
  /**
   * @param {string} message - what is wrong with the archive.
   * @param {string} [member] - the offending member name, when there is one.
   */
  constructor (message, member) {
    super(message)
    this.name = 'TarImportError'
    this.code = 'EIMPORT'
    if (member !== undefined) this.member = member
  }
}

/** Whether every byte of a block is zero (the end-of-archive marker). */
function isZeroBlock (block) {
  for (let index = 0; index < block.length; index += 1) {
    if (block[index] !== 0) return false
  }
  return true
}

/** A NUL/space-terminated string field, trimmed. */
function field (block, start, length) {
  const slice = block.subarray(start, start + length)
  let end = slice.length
  for (let index = 0; index < slice.length; index += 1) {
    if (slice[index] === 0) { end = index; break }
  }
  return slice.subarray(0, end).toString('utf8').replace(/ +$/u, '')
}

/** An octal (or base-256) numeric field; `undefined` when unreadable. */
function numericField (block, start, length) {
  const slice = block.subarray(start, start + length)
  // GNU writes values that do not fit 12 octal digits as base-256 with the high
  // bit set on the first byte.
  if ((slice[0] & 0x80) !== 0) {
    let value = 0
    for (let index = 1; index < slice.length; index += 1) value = value * 256 + slice[index]
    return value
  }
  const text = field(block, start, length).trim()
  if (text === '') return 0
  if (!/^[0-7]+$/u.test(text)) return undefined
  return Number.parseInt(text, 8)
}

/**
 * Parse one 512-byte header block.
 *
 * @returns {{path: string, size: number, mode: number, mtime: number, type: string}|null}
 *   the member, or null for the end-of-archive block.
 */
export function parseTarHeader (block) {
  if (!Buffer.isBuffer(block) || block.length < TAR_BLOCK) throw new TarImportError('a tar header must be a full 512-byte block')
  if (isZeroBlock(block)) return null
  const size = numericField(block, 124, 12)
  if (size === undefined) throw new TarImportError('a tar member declares an unreadable size')
  if (size > TAR_MAX_MEMBER_BYTES) throw new TarImportError(`a tar member declares ${size} bytes, past the supported maximum`)
  const name = field(block, 0, 100)
  const prefix = field(block, 345, 155)
  const type = String.fromCharCode(block[156] === 0 ? 0x30 : block[156])
  return {
    path: prefix === '' ? name : `${prefix}/${name}`,
    size,
    mode: numericField(block, 100, 8) ?? 0o644,
    mtime: numericField(block, 136, 12) ?? 0,
    type,
  }
}

/** A pull-based reader over an async iterable of Buffers. */
function byteSource (source) {
  const iterator = source[Symbol.asyncIterator]()
  const queue = []
  let queued = 0
  let ended = false
  return {
    async need (count) {
      while (queued < count && ended === false) {
        const next = await iterator.next()
        if (next.done === true) { ended = true; break }
        const buffer = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value)
        if (buffer.length === 0) continue
        queue.push(buffer)
        queued += buffer.length
      }
      return queued >= count
    },
    /** Exactly `count` bytes, or a TarImportError. */
    async take (count, what) {
      if (count === 0) return Buffer.alloc(0)
      if ((await this.need(count)) === false) {
        throw new TarImportError(`the archive ended before ${what ?? 'a member'} was complete`)
      }
      const out = Buffer.alloc(count)
      let filled = 0
      while (filled < count) {
        const head = queue[0]
        const wanted = count - filled
        if (head.length <= wanted) {
          head.copy(out, filled)
          filled += head.length
          queued -= head.length
          queue.shift()
          continue
        }
        head.copy(out, filled, 0, wanted)
        queue[0] = head.subarray(wanted)
        queued -= wanted
        filled = count
      }
      return out
    },
    async skip (count) {
      let left = count
      while (left > 0) {
        const step = Math.min(left, 64 * 1024)
        await this.take(step, 'padding')
        left -= step
      }
    },
  }
}

/** Padding that rounds a member body up to a block boundary. */
function paddingOf (size) {
  const remainder = size % TAR_BLOCK
  return remainder === 0 ? 0 : TAR_BLOCK - remainder
}

/**
 * Validate a member name: inside the destination, or the archive is refused.
 *
 * @throws {TarImportError} on an absolute path, a `..` segment, or an empty name.
 */
export function assertMemberPath (name) {
  if (typeof name !== 'string' || name === '') throw new TarImportError('the archive contains a member with no name')
  if (name.includes('\0')) throw new TarImportError(`the archive contains a member name with a NUL byte`, name)
  // Tar names are POSIX, but the importer may run on Windows, where a
  // backslash becomes a separator and `..\\outside` escapes the staging
  // directory even though no `/` segment says `..`.
  if (name.includes('\\')) throw new TarImportError(`the archive contains a member name with a backslash: ${name}`, name)
  if (name.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(name)) {
    throw new TarImportError(`the archive contains an absolute member path: ${name}`, name)
  }
  for (const segment of name.split('/')) {
    if (segment === '..') throw new TarImportError(`the archive contains a member outside the destination: ${name}`, name)
  }
}

/**
 * Turn a tar byte stream into members.
 *
 * @param {AsyncIterable<Buffer>} source - the archive bytes.
 * @returns {AsyncGenerator<{path: string, type: 'file'|'directory'|'other', size: number, mode: number, mtime: number, chunks?: AsyncGenerator<Buffer>}>}
 *   members in archive order. A `file` MUST have its `chunks` consumed before
 *   the next member is requested — the reader has one position.
 */
export async function * tarEntries (source) {
  const bytes = byteSource(source)
  let longName
  while (true) {
    if ((await bytes.need(TAR_BLOCK)) === false) return
    const block = await bytes.take(TAR_BLOCK, 'a header')
    const header = parseTarHeader(block)
    if (header === null) {
      // Two zero blocks end an archive, but one is enough to stop: nothing that
      // follows can be a member this reader is willing to trust.
      return
    }
    const bodyPadding = paddingOf(header.size)
    if (header.type === 'L') {
      longName = (await bytes.take(header.size, 'the long-name header')).toString('utf8').replace(/\0+$/u, '')
      await bytes.skip(bodyPadding)
      continue
    }
    if (header.type === 'x' || header.type === 'g') {
      await bytes.skip(header.size + bodyPadding)
      continue
    }
    const name = longName ?? header.path
    longName = undefined
    assertMemberPath(name)
    if (header.type === '5') {
      await bytes.skip(bodyPadding)
      yield { path: name.replace(/\/+$/u, ''), type: 'directory', size: 0, mode: header.mode, mtime: header.mtime }
      continue
    }
    if (header.type === '0') {
      const size = header.size
      const self = bytes
      const chunks = (async function * () {
        let left = size
        while (left > 0) {
          const step = Math.min(left, 64 * 1024)
          left -= step
          yield await self.take(step, `the body of ${name}`)
        }
      })()
      yield { path: name, type: 'file', size, mode: header.mode, mtime: header.mtime, chunks }
      await bytes.skip(bodyPadding)
      continue
    }
    // Links and devices: the body (usually empty) is skipped and the member is
    // reported, so a caller counts what it did not recreate.
    await bytes.skip(header.size + bodyPadding)
    yield { path: name, type: 'other', size: header.size, mode: header.mode, mtime: header.mtime }
  }
}
