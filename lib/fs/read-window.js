import { withSftpTimeout } from "./sftp-timeout.js";
const READ_CHUNK_BYTES = 256 * 1024;
const READ_WINDOW = 4;
function identityError(error) {
  return error instanceof Error ? error : new Error(String(error));
}
async function readFilling(sftp, handle, at, want, displayPath, wrapError) {
  const buffer = Buffer.allocUnsafe(want);
  let filled = 0;
  while (filled < want) {
    let read;
    try {
      read = await withSftpTimeout(sftp, "read", displayPath, (done) => {
        sftp.read(handle, buffer, filled, want - filled, at + filled, (error, bytes) => {
          if (error !== void 0 && error !== null) done(error);
          else done(null, bytes);
        });
      });
    } catch (error) {
      throw wrapError(error, displayPath);
    }
    const got = read ?? 0;
    if (got === 0) return buffer.subarray(0, filled);
    filled += got;
  }
  return buffer.subarray(0, filled);
}
async function readHandle(sftp, handle, offset, length, displayPath, wrapError = identityError) {
  const chunks = [];
  let position = offset;
  let remaining = length;
  let ended = false;
  while (!ended) {
    const batch = [];
    for (let index = 0; index < READ_WINDOW; index += 1) {
      const want = remaining === void 0 ? READ_CHUNK_BYTES : Math.min(READ_CHUNK_BYTES, remaining);
      if (want <= 0) {
        ended = true;
        break;
      }
      batch.push({ at: position, want });
      position += want;
      if (remaining !== void 0) remaining -= want;
    }
    if (batch.length === 0) break;
    const results = await Promise.all(batch.map(async (item) => {
      try {
        return { want: item.want, buffer: await readFilling(sftp, handle, item.at, item.want, displayPath, wrapError) };
      } catch (error) {
        return { want: item.want, error };
      }
    }));
    for (const result of results) {
      if (result.error !== void 0) throw result.error;
      chunks.push(result.buffer);
      if (result.buffer.length < result.want) ended = true;
    }
  }
  return Buffer.concat(chunks);
}
export {
  READ_CHUNK_BYTES,
  READ_WINDOW,
  readHandle
};
