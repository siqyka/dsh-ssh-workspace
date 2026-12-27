import { createDeflateRaw } from "node:zlib";
const BLOCK = 512;
const END_OF_ARCHIVE = Buffer.alloc(BLOCK * 2);
function splitTarName(path) {
  const name = Buffer.byteLength(path, "utf8");
  if (name <= 100) return { prefix: "", name: path };
  for (let index = path.lastIndexOf("/", Math.min(path.length - 1, 155)); index > 0; index = path.lastIndexOf("/", index - 1)) {
    const prefix = path.slice(0, index);
    const rest = path.slice(index + 1);
    if (Buffer.byteLength(prefix, "utf8") <= 155 && Buffer.byteLength(rest, "utf8") <= 100) {
      return { prefix, name: rest };
    }
    if (index <= 1) break;
  }
  throw new Error(`path too long for a tar entry (ustar allows 155+100 bytes): ${path}`);
}
function tarHeader(entry) {
  const { prefix, name } = splitTarName(entry.path);
  const header = Buffer.alloc(BLOCK, 0);
  header.write(name, 0, 100, "utf8");
  writeOctal(header, 100, 8, (entry.mode ?? 420) & 4095);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, Math.max(0, Math.trunc(entry.size ?? 0)));
  writeOctal(header, 136, 12, Math.max(0, Math.trunc(entry.mtime ?? 0)));
  header.write(entry.type ?? "0", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  header.write(prefix, 345, 155, "utf8");
  header.fill(32, 148, 156);
  let sum = 0;
  for (const byte of header) sum += byte;
  const checksum = sum.toString(8).padStart(6, "0");
  header.write(`${checksum}\0 `, 148, 8, "ascii");
  return header;
}
function writeOctal(header, offset, width, value) {
  const digits = Math.max(0, Math.trunc(value)).toString(8);
  const padded = digits.padStart(width - 1, "0").slice(-(width - 1));
  header.write(padded, offset, width - 1, "ascii");
  header.writeUInt8(0, offset + width - 1);
}
function tarPadding(bytes) {
  const remainder = bytes % BLOCK;
  return remainder === 0 ? 0 : BLOCK - remainder;
}
async function* tarStream(entries) {
  for await (const entry of entries) {
    const isDirectory = entry.type === "5";
    const size = isDirectory ? 0 : entry.size ?? 0;
    yield tarHeader({
      path: isDirectory && !entry.path.endsWith("/") ? `${entry.path}/` : entry.path,
      size,
      mode: entry.mode ?? (isDirectory ? 493 : 420),
      mtime: entry.mtime,
      type: entry.type ?? "0"
    });
    if (isDirectory || size === 0) continue;
    let written = 0;
    if (entry.chunks !== void 0) {
      for await (const chunk of entry.chunks) {
        if (chunk.length === 0) continue;
        written += chunk.length;
        if (written > size) {
          throw new Error(`tar entry ${entry.path} produced more bytes than its declared size ${size}`);
        }
        yield chunk;
      }
    }
    if (written !== size) {
      throw new Error(`tar entry ${entry.path} produced ${written} bytes but declared ${size}`);
    }
    const padding = tarPadding(size);
    if (padding > 0) yield Buffer.alloc(padding, 0);
  }
  yield END_OF_ARCHIVE;
}
const LOCAL_SIG = 67324752;
const CENTRAL_SIG = 33639248;
const EOCD_SIG = 101010256;
const ZIP64_EOCD_SIG = 101075792;
const ZIP64_LOCATOR_SIG = 117853008;
const DESCRIPTOR_SIG = 134695760;
const U32_MAX = 4294967295;
const FLAG_DESCRIPTOR = 8;
const FLAG_UTF8 = 2048;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
const VERSION_DEFAULT = 20;
const VERSION_ZIP64 = 45;
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 3988292384 ^ value >>> 1 : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();
function crc32Update(crc, chunk) {
  let value = (crc ^ 4294967295) >>> 0;
  for (let index = 0; index < chunk.length; index += 1) {
    value = (CRC_TABLE[(value ^ chunk[index]) & 255] ^ value >>> 8) >>> 0;
  }
  return (value ^ 4294967295) >>> 0;
}
function dosDateTime(epochSeconds) {
  const seconds = Number.isFinite(epochSeconds) ? Math.trunc(epochSeconds) : 0;
  const when = new Date(Math.max(0, seconds) * 1e3);
  const year = when.getUTCFullYear();
  if (year < 1980) return { time: 0, date: 1 << 5 | 1 };
  return {
    time: when.getUTCHours() << 11 | when.getUTCMinutes() << 5 | when.getUTCSeconds() >> 1,
    date: Math.min(year, 2107) - 1980 << 9 | when.getUTCMonth() + 1 << 5 | when.getUTCDate()
  };
}
function zip64Extra(values) {
  const parts = [];
  if (values.uncompressed !== void 0) {
    const field = Buffer.alloc(8);
    field.writeBigUInt64LE(BigInt(values.uncompressed), 0);
    parts.push(field);
  }
  if (values.compressed !== void 0) {
    const field = Buffer.alloc(8);
    field.writeBigUInt64LE(BigInt(values.compressed), 0);
    parts.push(field);
  }
  if (values.offset !== void 0) {
    const field = Buffer.alloc(8);
    field.writeBigUInt64LE(BigInt(values.offset), 0);
    parts.push(field);
  }
  if (parts.length === 0) return Buffer.alloc(0);
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(4);
  header.writeUInt16LE(1, 0);
  header.writeUInt16LE(body.length, 2);
  return Buffer.concat([header, body]);
}
function localHeader(options) {
  const header = Buffer.alloc(30);
  const { time, date } = dosDateTime(options.mtime);
  header.writeUInt32LE(LOCAL_SIG, 0);
  header.writeUInt16LE(options.zip64 === true ? VERSION_ZIP64 : VERSION_DEFAULT, 4);
  header.writeUInt16LE(FLAG_UTF8 | (options.descriptor === true ? FLAG_DESCRIPTOR : 0), 6);
  header.writeUInt16LE(options.directory === true || options.stored === true ? METHOD_STORE : METHOD_DEFLATE, 8);
  header.writeUInt16LE(time, 10);
  header.writeUInt16LE(date, 12);
  header.writeUInt32LE(0, 14);
  header.writeUInt32LE(0, 18);
  header.writeUInt32LE(0, 22);
  header.writeUInt16LE(options.name.length, 26);
  header.writeUInt16LE(0, 28);
  return header;
}
function dataDescriptor(crc, compressed, uncompressed, zip64) {
  const header = Buffer.alloc(zip64 === true ? 24 : 16);
  header.writeUInt32LE(DESCRIPTOR_SIG, 0);
  header.writeUInt32LE(crc >>> 0, 4);
  if (zip64 === true) {
    header.writeBigUInt64LE(BigInt(compressed), 8);
    header.writeBigUInt64LE(BigInt(uncompressed), 16);
  } else {
    header.writeUInt32LE(compressed >>> 0, 8);
    header.writeUInt32LE(uncompressed >>> 0, 12);
  }
  return header;
}
function centralHeader(entry) {
  const overflowUncompressed = entry.uncompressed >= U32_MAX;
  const overflowCompressed = entry.compressed >= U32_MAX;
  const overflowOffset = entry.offset >= U32_MAX;
  const extra = zip64Extra({
    uncompressed: overflowUncompressed ? entry.uncompressed : void 0,
    compressed: overflowCompressed ? entry.compressed : void 0,
    offset: overflowOffset ? entry.offset : void 0
  });
  const header = Buffer.alloc(46);
  header.writeUInt32LE(CENTRAL_SIG, 0);
  header.writeUInt16LE(3 << 8 | VERSION_ZIP64, 4);
  header.writeUInt16LE(entry.zip64 === true ? VERSION_ZIP64 : VERSION_DEFAULT, 6);
  header.writeUInt16LE(FLAG_UTF8 | (entry.directory === true ? 0 : FLAG_DESCRIPTOR), 8);
  header.writeUInt16LE(entry.directory === true || entry.stored === true ? METHOD_STORE : METHOD_DEFLATE, 10);
  const { time, date } = dosDateTime(entry.mtime);
  header.writeUInt16LE(time, 12);
  header.writeUInt16LE(date, 14);
  header.writeUInt32LE(entry.crc >>> 0, 16);
  header.writeUInt32LE(overflowCompressed ? U32_MAX : entry.compressed >>> 0, 20);
  header.writeUInt32LE(overflowUncompressed ? U32_MAX : entry.uncompressed >>> 0, 24);
  header.writeUInt16LE(entry.name.length, 28);
  header.writeUInt16LE(extra.length, 30);
  header.writeUInt16LE(0, 32);
  header.writeUInt16LE(0, 34);
  header.writeUInt16LE(0, 36);
  header.writeUInt32LE(entry.directory === true ? (16877 << 16 | 16) >>> 0 : 33188 << 16 >>> 0, 38);
  header.writeUInt32LE(overflowOffset ? U32_MAX : entry.offset >>> 0, 42);
  return Buffer.concat([header, entry.name, extra]);
}
async function* deflateChunks(source, state) {
  const deflate = createDeflateRaw();
  let failure;
  const pump = (async () => {
    try {
      for await (const chunk of source) {
        if (chunk.length === 0) continue;
        state.crc = crc32Update(state.crc, chunk);
        state.read += chunk.length;
        if (!deflate.write(chunk)) await new Promise((resolve) => {
          deflate.once("drain", resolve);
        });
      }
      deflate.end();
    } catch (error) {
      failure = error;
      deflate.destroy();
    }
  })();
  try {
    for await (const chunk of deflate) yield chunk;
  } catch (error) {
    if (failure === void 0) throw error;
  } finally {
    deflate.destroy();
    await pump.catch(() => {
    });
  }
  if (failure !== void 0) throw failure;
}
async function* zipStream(entries) {
  const central = [];
  let total = 0;
  const emit = async function* (buffer) {
    total += buffer.length;
    yield buffer;
  };
  for await (const entry of entries) {
    const isDirectory = entry.type === "5";
    const path = isDirectory && !entry.path.endsWith("/") ? `${entry.path}/` : entry.path;
    const name = Buffer.from(path, "utf8");
    const offset = total;
    const mtime = entry.mtime ?? 0;
    if (isDirectory) {
      yield* emit(localHeader({ name, directory: true, descriptor: false, zip64: false, mtime }));
      yield* emit(name);
      central.push({ name, crc: 0, compressed: 0, uncompressed: 0, offset, directory: true, zip64: false, mtime });
      continue;
    }
    const declared = typeof entry.size === "number" && entry.size > 0 ? entry.size : 0;
    const stored = declared === 0;
    const zip64 = declared >= U32_MAX;
    yield* emit(localHeader({ name, directory: false, descriptor: true, zip64, stored, mtime }));
    yield* emit(name);
    let crc = 0;
    let read = 0;
    let compressed = 0;
    if (entry.chunks !== void 0 && declared > 0) {
      const state = { crc: 0, read: 0 };
      for await (const chunk of deflateChunks(entry.chunks, state)) {
        compressed += chunk.length;
        yield* emit(chunk);
      }
      crc = state.crc;
      read = state.read;
    }
    if (read !== declared) {
      throw new Error(`zip entry ${path} produced ${read} bytes but declared ${declared}`);
    }
    yield* emit(dataDescriptor(crc, compressed, declared, zip64));
    central.push({ name, crc, compressed, uncompressed: declared, offset, directory: false, zip64, stored, mtime });
  }
  const start = total;
  for (const entry of central) {
    const record = centralHeader(entry);
    yield* emit(record);
  }
  const directorySize = total - start;
  const needsZip64 = central.length >= 65535 || start >= U32_MAX || directorySize >= U32_MAX;
  if (needsZip64) {
    const eocd64Offset = total;
    const record = Buffer.alloc(56);
    record.writeUInt32LE(ZIP64_EOCD_SIG, 0);
    record.writeBigUInt64LE(44n, 4);
    record.writeUInt16LE(3 << 8 | VERSION_ZIP64, 12);
    record.writeUInt16LE(VERSION_ZIP64, 14);
    record.writeUInt32LE(0, 16);
    record.writeUInt32LE(0, 20);
    record.writeBigUInt64LE(BigInt(central.length), 24);
    record.writeBigUInt64LE(BigInt(central.length), 32);
    record.writeBigUInt64LE(BigInt(directorySize), 40);
    record.writeBigUInt64LE(BigInt(start), 48);
    yield* emit(record);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(ZIP64_LOCATOR_SIG, 0);
    locator.writeUInt32LE(0, 4);
    locator.writeBigUInt64LE(BigInt(eocd64Offset), 8);
    locator.writeUInt32LE(1, 16);
    yield* emit(locator);
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(needsZip64 ? 65535 : central.length, 8);
  eocd.writeUInt16LE(needsZip64 ? 65535 : central.length, 10);
  eocd.writeUInt32LE(needsZip64 ? U32_MAX : directorySize, 12);
  eocd.writeUInt32LE(needsZip64 ? U32_MAX : start, 16);
  eocd.writeUInt16LE(0, 20);
  yield* emit(eocd);
}
export {
  BLOCK,
  centralHeader,
  crc32Update,
  dataDescriptor,
  dosDateTime,
  localHeader,
  splitTarName,
  tarHeader,
  tarPadding,
  tarStream,
  zip64Extra,
  zipStream
};
