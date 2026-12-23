import { DEFAULT_MAX_BYTES, fenceUploadTarget, oversizeMessage, remoteParentOf, sftpUnlink, stagingNameOf } from "../transfer/transfer.js";
import { transferDeadline, transferTimeoutsOf } from "../transfer/deadline.js";
import { isWithinLocalRoot } from "../transfer/transfer-rules.js";
import {
  compareDigests,
  decideConflict,
  findRemoteHasher,
  hashRemoteFile,
  normalizeConflictPolicy,
  parseResumeRecord,
  planResume,
  resumeDigestChanged,
  resumeRecord,
  resumeSidecarName
} from "../transfer/transfer-rules.js";
import { createReadStream } from "node:fs";
import { sftpAssertRegularOrAbsent, sftpCloseHandle, sftpMkdirp, sftpOpenHandle, sftpPublishRename, sftpReadHandle, sftpStatOrNull, sftpWriteHandle } from "../fs/remote-fs.js";
import { resolveRemoteRead } from "./boundary.js";
function openLocalRead(absolute, size, window = {}) {
  const start = Number.isFinite(window.start) && window.start > 0 ? window.start : 0;
  const end = Number.isFinite(window.end) && window.end >= start ? window.end : Math.max(0, size - 1);
  const stream = createReadStream(absolute, { start, end });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    stream.destroy();
  };
  async function* generate() {
    try {
      for await (const chunk of stream) yield chunk;
    } finally {
      await close();
    }
  }
  return { size, chunks: generate(), close };
}
async function readLocalSlice(absolute, window = {}) {
  const offset = Number.isFinite(window.offset) && window.offset > 0 ? window.offset : 0;
  const wanted = Number.isFinite(window.length) && window.length > 0 ? window.length : 0;
  const { size } = await import("node:fs/promises").then((fs) => fs.stat(absolute));
  const end = wanted > 0 ? Math.min(size, offset + wanted) : size;
  const parts = [];
  for await (const chunk of createReadStream(absolute, { start: offset, end: Math.max(offset, end - 1) })) {
    parts.push(chunk);
  }
  return { buffer: Buffer.concat(parts), size };
}
import { codedError } from "./kit.js";
async function readRemoteSlice(engine, alias, remotePath, window = {}, router, timeouts = {}) {
  const offset = Number.isFinite(window.offset) && window.offset > 0 ? window.offset : 0;
  const wanted = Number.isFinite(window.length) && window.length > 0 ? window.length : 0;
  return await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, remotePath, transferTimeoutsOf(timeouts));
    await deadline.step(() => resolveRemoteRead(sftp, alias, remotePath, router?.roots));
    const info = await deadline.step(() => sftpStatOrNull(sftp, remotePath));
    if (info === null) throw codedError(`remote file does not exist: ${remotePath}`, "FS_NOT_FOUND");
    if (typeof info.isDirectory === "function" && info.isDirectory()) {
      throw codedError(`not a file: ${remotePath}`, "FS_NOT_REGULAR_FILE");
    }
    const size = typeof info.size === "number" ? info.size : 0;
    const end = wanted > 0 ? Math.min(size, offset + wanted) : size;
    const parts = [];
    const handle = await deadline.step(() => sftpOpenHandle(sftp, remotePath, "r", remotePath));
    try {
      let position = offset;
      while (position < end) {
        const chunk = await deadline.step(() => sftpReadHandle(sftp, handle, position, Math.min(64 * 1024, end - position), remotePath));
        if (chunk.length === 0) break;
        parts.push(chunk);
        position += chunk.length;
        deadline.copied = position;
      }
    } finally {
      await deadline.bounded(() => sftpCloseHandle(sftp, handle));
    }
    return { buffer: Buffer.concat(parts), size };
  });
}
async function writeRemoteFromRequest(engine, alias, remotePath, req, router, timeouts = {}) {
  router?.assertEnabled?.(alias, remotePath);
  const declared = Number(req.headers?.["content-length"]);
  if (Number.isFinite(declared) && declared > DEFAULT_MAX_BYTES) {
    throw codedError(oversizeMessage("upload", declared), "FS_TOO_LARGE");
  }
  return await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, remotePath, transferTimeoutsOf(timeouts));
    await deadline.step(() => fenceUploadTarget(sftp, alias, remotePath, router?.roots));
    await deadline.step(() => sftpMkdirp(sftp, remoteParentOf(remotePath), remotePath));
    const staging = stagingNameOf(remotePath, "up");
    let handle;
    let written = 0;
    try {
      handle = await deadline.step(() => sftpOpenHandle(sftp, staging, "wx", remotePath));
      for await (const chunk of req) {
        const offset = written;
        written += chunk.length;
        if (written > DEFAULT_MAX_BYTES) throw codedError(oversizeMessage("upload", written), "FS_TOO_LARGE");
        await deadline.step(() => sftpWriteHandle(sftp, handle, chunk, remotePath, offset));
        deadline.copied = written;
      }
      await deadline.step(() => sftpCloseHandle(sftp, handle));
      handle = void 0;
      await deadline.step(() => sftpPublishRename(sftp, staging, remotePath, remotePath));
      return written;
    } catch (error) {
      if (handle !== void 0) {
        try {
          await deadline.bounded(() => sftpCloseHandle(sftp, handle));
        } catch {
        }
      }
      try {
        await deadline.bounded(() => sftpUnlink(sftp, staging));
      } catch {
      }
      throw error;
    }
  }, { kind: "write" });
}
async function writeUploadChunk(engine, router, request) {
  const { alias, remotePath, uploadId, offset, bytes, final, abort } = request;
  router?.assertEnabled?.(alias, remotePath);
  if (request.probe !== true && offset + bytes.length > DEFAULT_MAX_BYTES) {
    throw codedError(oversizeMessage("upload", offset + bytes.length), "FS_TOO_LARGE");
  }
  const staging = `${remotePath.replace(/\/+$/u, "")}.dsh-up-${uploadId}`;
  const sidecar = resumeSidecarName(staging);
  const hasIdentity = typeof request.identity === "string" && request.identity !== "";
  const hasSha256 = typeof request.sha256 === "string" && request.sha256 !== "";
  const outcome = await engine.withSftp(alias, async (sftp) => {
    await fenceUploadTarget(sftp, alias, remotePath, router?.roots);
    await sftpAssertRegularOrAbsent(sftp, staging, staging);
    await sftpAssertRegularOrAbsent(sftp, sidecar, sidecar);
    if (request.probe === true) {
      const staged = await sftpStatOrNull(sftp, staging);
      const record = parseResumeRecord(await readUploadText(sftp, sidecar));
      const plan = planResume({
        partialBytes: staged?.size ?? 0,
        recordedIdentity: record?.identity,
        currentIdentity: request.identity,
        totalBytes: Number.isInteger(request.totalBytes) ? request.totalBytes : 0,
        recordedSha256: record?.sha256,
        currentSha256: request.sha256
      });
      if (plan.resume !== true && (staged?.size ?? 0) > 0) {
        try {
          await sftpUnlink(sftp, staging);
        } catch {
        }
        try {
          await sftpUnlink(sftp, sidecar);
        } catch {
        }
      }
      return {
        bytes: plan.resume === true ? plan.offset : 0,
        offset: plan.resume === true ? plan.offset : 0,
        resume: plan.resume === true,
        reason: plan.reason,
        ...plan.resume === true ? {} : { discarded: (staged?.size ?? 0) > 0 }
      };
    }
    if (abort === true) {
      try {
        await sftpUnlink(sftp, staging);
      } catch {
      }
      try {
        await sftpUnlink(sftp, sidecar);
      } catch {
      }
      return { aborted: true };
    }
    await sftpMkdirp(sftp, remoteParentOf(remotePath), remotePath);
    const decide = async () => await decideConflict({
      policy: normalizeConflictPolicy(request.onConflict),
      exists: await sftpStatOrNull(sftp, remotePath) !== null,
      destination: remotePath,
      existsAt: async (candidate) => await sftpStatOrNull(sftp, candidate) !== null
    });
    if (offset === 0) {
      const decision2 = await decide();
      if (decision2.action === "skip") return { bytes: 0, skipped: true, note: decision2.note };
      if (decision2.action === "refuse") throw new Error(decision2.note ?? "the destination already exists");
    }
    if (offset > 0) {
      const info = await sftpStatOrNull(sftp, staging);
      if (info === null) throw codedError(`${remotePath}.dsh-up-${uploadId} has gone — start the upload again`, "FS_NOT_FOUND");
      if (typeof info.size === "number" && info.size !== offset) {
        throw codedError(`the staged upload holds ${info.size} bytes, not ${offset} — start the upload again`, "FS_CONFLICT");
      }
      if (hasIdentity || hasSha256) {
        const record = parseResumeRecord(await readUploadText(sftp, sidecar));
        if (record === void 0 && hasIdentity) throw codedError("the staged upload has no identity record — start the upload again", "FS_NOT_FOUND");
        const digestChanged = resumeDigestChanged(record?.sha256, request.sha256);
        const changed = digestChanged === void 0 ? hasIdentity && record?.identity !== request.identity : digestChanged;
        if (changed) {
          try {
            await sftpUnlink(sftp, staging);
          } catch {
          }
          try {
            await sftpUnlink(sftp, sidecar);
          } catch {
          }
          throw codedError("the source changed since the staged bytes were written — start the upload again", "FS_CONFLICT");
        }
      }
    }
    if (hasIdentity) {
      await writeUploadText(sftp, sidecar, JSON.stringify(resumeRecord({
        identity: request.identity,
        totalBytes: Number.isInteger(request.totalBytes) ? request.totalBytes : 0,
        source: remotePath,
        sha256: request.sha256
      })));
    }
    if (bytes.length > 0 || offset === 0) {
      const handle = await sftpOpenHandle(sftp, staging, offset === 0 ? "w" : "r+", remotePath);
      try {
        if (bytes.length > 0) await sftpWriteHandle(sftp, handle, bytes, remotePath, offset);
      } finally {
        await sftpCloseHandle(sftp, handle);
      }
    } else {
    }
    if (final !== true) return { bytes: offset + bytes.length };
    const decision = await decide();
    if (decision.action === "skip") {
      try {
        await sftpUnlink(sftp, staging);
      } catch {
      }
      try {
        await sftpUnlink(sftp, sidecar);
      } catch {
      }
      return { bytes: offset + bytes.length, skipped: true, note: decision.note };
    }
    if (decision.action === "refuse") throw new Error(decision.note ?? "the destination already exists");
    const publishTo = decision.path ?? remotePath;
    if (publishTo !== remotePath) await fenceUploadTarget(sftp, alias, publishTo, router?.roots);
    await sftpPublishRename(sftp, staging, publishTo, remotePath);
    try {
      await sftpUnlink(sftp, sidecar);
    } catch {
    }
    return {
      bytes: offset + bytes.length,
      published: true,
      remotePath: publishTo,
      // Verification runs AFTER this sftp callback returns: hashing the remote
      // file needs an exec channel, and holding a write channel while opening
      // another one is a needless constraint on the engine's pool.
      ...request.verify === true && typeof request.sha256 === "string" && request.sha256 !== "" ? { verifyDigest: request.sha256, verifyPath: publishTo } : {}
    };
  }, { kind: "write" });
  const { verifyDigest, verifyPath, ...result } = outcome;
  if (typeof verifyDigest !== "string") return result;
  const hasher = await findRemoteHasher(engine, alias);
  if (hasher === void 0) {
    return { ...result, verified: false, verification: "no sha256 tool (sha256sum / shasum / openssl) on the host, so the copy could not be verified" };
  }
  const actual = await hashRemoteFile(engine, alias, verifyPath, hasher);
  const verdict = compareDigests(verifyDigest, actual);
  return verdict.ok ? { ...result, verified: true } : { ...result, verified: false, verification: verdict.reason };
}
async function readUploadText(sftp, remotePath) {
  const info = await sftpAssertRegularOrAbsent(sftp, remotePath, remotePath);
  if (info === null) return null;
  const handle = await sftpOpenHandle(sftp, remotePath, "r", remotePath);
  try {
    const chunks = [];
    let position = 0;
    for (; ; ) {
      const chunk = await sftpReadHandle(sftp, handle, position, 64 * 1024, remotePath);
      if (chunk.length === 0) break;
      chunks.push(chunk);
      position += chunk.length;
      if (position > 1024 * 1024) break;
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    await sftpCloseHandle(sftp, handle);
  }
}
async function writeUploadText(sftp, remotePath, body) {
  await sftpAssertRegularOrAbsent(sftp, remotePath, remotePath);
  const handle = await sftpOpenHandle(sftp, remotePath, "w", remotePath);
  try {
    await sftpWriteHandle(sftp, handle, Buffer.from(body, "utf8"), remotePath);
  } finally {
    await sftpCloseHandle(sftp, handle);
  }
}
async function openRemoteRead(engine, alias, remotePath, router, timeouts = {}) {
  router?.assertEnabled?.(alias, remotePath);
  return await engine.withSftp(alias, async (sftp, record) => {
    const deadline = transferDeadline(alias, remotePath, transferTimeoutsOf(timeouts));
    await deadline.step(() => resolveRemoteRead(sftp, alias, remotePath, router?.roots));
    const info = await deadline.step(() => sftpStatOrNull(sftp, remotePath));
    if (info === null) throw codedError(`remote file does not exist: ${remotePath}`, "FS_NOT_FOUND");
    if (typeof info.isDirectory === "function" && info.isDirectory()) {
      throw codedError(`not a file: ${remotePath}`, "FS_NOT_REGULAR_FILE");
    }
    const size = typeof info.size === "number" ? info.size : 0;
    let held = record !== void 0 && record !== null && typeof record.holds === "number";
    if (held) {
      record.holds += 1;
      record.idleAt = Date.now();
    }
    const releaseHold = () => {
      if (!held) return;
      held = false;
      record.holds = Math.max(0, record.holds - 1);
      record.idleAt = Date.now();
    };
    let handle;
    try {
      handle = await deadline.step(() => sftpOpenHandle(sftp, remotePath, "r", remotePath));
    } catch (error) {
      releaseHold();
      throw error;
    }
    let position = 0;
    let closed = false;
    const closeOnce = async () => {
      if (closed) return;
      closed = true;
      try {
        await deadline.bounded(() => sftpCloseHandle(sftp, handle));
      } catch {
      }
      releaseHold();
    };
    async function* generate() {
      try {
        for (; ; ) {
          const chunk = await deadline.step(() => sftpReadHandle(sftp, handle, position, 256 * 1024, remotePath));
          if (chunk.length === 0) break;
          position += chunk.length;
          deadline.copied = position;
          yield chunk;
        }
      } finally {
        await closeOnce();
      }
    }
    return { size, chunks: generate(), close: closeOnce };
  });
}
function basenameOf(remotePath) {
  const trimmed = String(remotePath).replace(/\/+$/u, "");
  const index = trimmed.lastIndexOf("/");
  return (index < 0 ? trimmed : trimmed.slice(index + 1)).replaceAll('"', "_") || "download";
}
function contentDispositionValue(type, name) {
  const clean = String(name ?? "").replace(/[\u0000-\u001f\u007f]/gu, "_");
  const fallback = clean.replace(/[^\x20-\x7e]/gu, "_").replace(/["\\]/gu, "_") || "download";
  if (fallback === clean) return `${type}; filename="${fallback}"`;
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encodeRfc5987(clean)}`;
}
function encodeRfc5987(value) {
  let encoded;
  try {
    encoded = encodeURIComponent(value);
  } catch {
    encoded = encodeURIComponent(value.replace(/[\ud800-\udfff]/gu, "_"));
  }
  return encoded.replace(/['()*]/gu, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}
export {
  basenameOf,
  contentDispositionValue,
  encodeRfc5987,
  openLocalRead,
  openRemoteRead,
  readLocalSlice,
  readRemoteSlice,
  readUploadText,
  writeRemoteFromRequest,
  writeUploadChunk,
  writeUploadText
};
