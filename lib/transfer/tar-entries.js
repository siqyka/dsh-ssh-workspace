const TAR_BLOCK = 512;
const TAR_MAX_MEMBER_BYTES = 1024 * 1024 * 1024;
class TarImportError extends Error {
  /**
   * @param {string} message - what is wrong with the archive.
   * @param {string} [member] - the offending member name, when there is one.
   */
  constructor(message, member) {
    super(message);
    this.name = "TarImportError";
    this.code = "EIMPORT";
    if (member !== void 0) this.member = member;
  }
}
function isZeroBlock(block) {
  for (let index = 0; index < block.length; index += 1) {
    if (block[index] !== 0) return false;
  }
  return true;
}
function field(block, start, length) {
  const slice = block.subarray(start, start + length);
  let end = slice.length;
  for (let index = 0; index < slice.length; index += 1) {
    if (slice[index] === 0) {
      end = index;
      break;
    }
  }
  return slice.subarray(0, end).toString("utf8").replace(/ +$/u, "");
}
function numericField(block, start, length) {
  const slice = block.subarray(start, start + length);
  if ((slice[0] & 128) !== 0) {
    let value = 0;
    for (let index = 1; index < slice.length; index += 1) value = value * 256 + slice[index];
    return value;
  }
  const text = field(block, start, length).trim();
  if (text === "") return 0;
  if (!/^[0-7]+$/u.test(text)) return void 0;
  return Number.parseInt(text, 8);
}
function parseTarHeader(block) {
  if (!Buffer.isBuffer(block) || block.length < TAR_BLOCK) throw new TarImportError("a tar header must be a full 512-byte block");
  if (isZeroBlock(block)) return null;
  const size = numericField(block, 124, 12);
  if (size === void 0) throw new TarImportError("a tar member declares an unreadable size");
  if (size > TAR_MAX_MEMBER_BYTES) throw new TarImportError(`a tar member declares ${size} bytes, past the supported maximum`);
  const name = field(block, 0, 100);
  const prefix = field(block, 345, 155);
  const type = String.fromCharCode(block[156] === 0 ? 48 : block[156]);
  return {
    path: prefix === "" ? name : `${prefix}/${name}`,
    size,
    mode: numericField(block, 100, 8) ?? 420,
    mtime: numericField(block, 136, 12) ?? 0,
    type
  };
}
function byteSource(source) {
  const iterator = source[Symbol.asyncIterator]();
  const queue = [];
  let queued = 0;
  let ended = false;
  return {
    async need(count) {
      while (queued < count && ended === false) {
        const next = await iterator.next();
        if (next.done === true) {
          ended = true;
          break;
        }
        const buffer = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
        if (buffer.length === 0) continue;
        queue.push(buffer);
        queued += buffer.length;
      }
      return queued >= count;
    },
    /** Exactly `count` bytes, or a TarImportError. */
    async take(count, what) {
      if (count === 0) return Buffer.alloc(0);
      if (await this.need(count) === false) {
        throw new TarImportError(`the archive ended before ${what ?? "a member"} was complete`);
      }
      const out = Buffer.alloc(count);
      let filled = 0;
      while (filled < count) {
        const head = queue[0];
        const wanted = count - filled;
        if (head.length <= wanted) {
          head.copy(out, filled);
          filled += head.length;
          queued -= head.length;
          queue.shift();
          continue;
        }
        head.copy(out, filled, 0, wanted);
        queue[0] = head.subarray(wanted);
        queued -= wanted;
        filled = count;
      }
      return out;
    },
    async skip(count) {
      let left = count;
      while (left > 0) {
        const step = Math.min(left, 64 * 1024);
        await this.take(step, "padding");
        left -= step;
      }
    }
  };
}
function paddingOf(size) {
  const remainder = size % TAR_BLOCK;
  return remainder === 0 ? 0 : TAR_BLOCK - remainder;
}
function assertMemberPath(name) {
  if (typeof name !== "string" || name === "") throw new TarImportError("the archive contains a member with no name");
  if (name.includes("\0")) throw new TarImportError(`the archive contains a member name with a NUL byte`, name);
  if (name.includes("\\")) throw new TarImportError(`the archive contains a member name with a backslash: ${name}`, name);
  if (name.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(name)) {
    throw new TarImportError(`the archive contains an absolute member path: ${name}`, name);
  }
  for (const segment of name.split("/")) {
    if (segment === "..") throw new TarImportError(`the archive contains a member outside the destination: ${name}`, name);
  }
}
async function* tarEntries(source) {
  const bytes = byteSource(source);
  let longName;
  while (true) {
    if (await bytes.need(TAR_BLOCK) === false) return;
    const block = await bytes.take(TAR_BLOCK, "a header");
    const header = parseTarHeader(block);
    if (header === null) {
      return;
    }
    const bodyPadding = paddingOf(header.size);
    if (header.type === "L") {
      longName = (await bytes.take(header.size, "the long-name header")).toString("utf8").replace(/\0+$/u, "");
      await bytes.skip(bodyPadding);
      continue;
    }
    if (header.type === "x" || header.type === "g") {
      await bytes.skip(header.size + bodyPadding);
      continue;
    }
    const name = longName ?? header.path;
    longName = void 0;
    assertMemberPath(name);
    if (header.type === "5") {
      await bytes.skip(bodyPadding);
      yield { path: name.replace(/\/+$/u, ""), type: "directory", size: 0, mode: header.mode, mtime: header.mtime };
      continue;
    }
    if (header.type === "0") {
      const size = header.size;
      const self = bytes;
      const chunks = (async function* () {
        let left = size;
        while (left > 0) {
          const step = Math.min(left, 64 * 1024);
          left -= step;
          yield await self.take(step, `the body of ${name}`);
        }
      })();
      yield { path: name, type: "file", size, mode: header.mode, mtime: header.mtime, chunks };
      await bytes.skip(bodyPadding);
      continue;
    }
    await bytes.skip(header.size + bodyPadding);
    yield { path: name, type: "other", size: header.size, mode: header.mode, mtime: header.mtime };
  }
}
export {
  TAR_BLOCK,
  TAR_MAX_MEMBER_BYTES,
  TarImportError,
  assertMemberPath,
  parseTarHeader,
  tarEntries
};
