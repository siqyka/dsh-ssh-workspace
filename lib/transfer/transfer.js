import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, rename, stat, unlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { formatRemotePath, normalizeRemotePath } from "../core/protocol.js";
import { tarStream, zipStream } from "./archive.js";
import { transferDeadline, transferTimeoutsOf } from "./deadline.js";
import { withSftpTimeout } from "../fs/sftp-timeout.js";
import {
  compareDigests,
  decideConflict,
  findRemoteHasher,
  hashLocalFile,
  hashRemoteFile,
  normalizeConflictPolicy,
  parseResumeRecord,
  planResume,
  relativeForRule,
  resumableStagingName,
  resumeRecord,
  resumeSidecarName,
  sidesOfTransfer,
  sourceIdentity,
  treeFilter
} from "./transfer-rules.js";
import {
  assertFencedRealpath,
  assertWithinRemoteRoots,
  DEFAULT_REMOTE_FILE_MODE,
  sftpAssertRegularOrAbsent,
  sftpCloseHandle,
  sftpMkdirp,
  sftpOpenHandle,
  sftpPublishRename,
  sftpReadHandle,
  sftpStatOrNull,
  sftpWriteHandle,
  writeFenceRoots
} from "../fs/remote-fs.js";
const CHUNK_BYTES = 256 * 1024;
const MAX_TRANSFER_CONCURRENCY = 4;
function normalizeTransferConcurrency(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 1;
  return Math.min(MAX_TRANSFER_CONCURRENCY, Math.max(1, Math.floor(parsed)));
}
function contiguousBytesOf(text) {
  if (typeof text !== "string") return void 0;
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" && Number.isInteger(value.contiguousBytes) && value.contiguousBytes >= 0 ? value.contiguousBytes : void 0;
  } catch {
    return void 0;
  }
}
function trackWriteFailure(stream) {
  const state = { error: null };
  stream.on("error", (error) => {
    if (state.error === null) state.error = error instanceof Error ? error : new Error(String(error));
  });
  return state;
}
async function endWriteStream(stream, state) {
  if (state.error !== null) {
    try {
      stream.destroy();
    } catch {
    }
    throw state.error;
  }
  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    stream.once("error", onError);
    stream.end((error) => {
      stream.off("error", onError);
      const failure = error ?? state.error;
      if (failure === null || failure === void 0) resolve();
      else reject(failure);
    });
  });
  if (state.error !== null) throw state.error;
}
function settleWriteStream(stream) {
  if (stream.closed === true) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      stream.off("close", finish);
      stream.off("error", finish);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, 1e3);
    if (typeof timer.unref === "function") timer.unref();
    stream.once("close", finish);
    stream.once("error", finish);
  });
}
function stagingNameOf(target, direction) {
  const token = randomBytes(8).toString("hex");
  return `${String(target).replace(/\/+$/u, "")}.dsh-${direction}-${process.pid}-${Date.now().toString(36)}-${token}`;
}
async function assertLocalRegularOrAbsent(target) {
  const info = await lstat(target).catch((error) => {
    if (error?.code === "ENOENT") return null;
    throw error;
  });
  if (info === null) return null;
  if (info.isSymbolicLink()) throw new Error(`refusing to use "${target}": it is a symbolic link`);
  if (!info.isFile()) throw new Error(`refusing to use "${target}": not a regular file`);
  return info;
}
const DEFAULT_MAX_BYTES = 1024 * 1024 * 1024;
function oversizeMessage(what, bytes, limit = DEFAULT_MAX_BYTES) {
  return `refusing to ${what} ${bytes} bytes (limit ${limit})`;
}
async function fenceUploadTarget(sftp, alias, remotePath, roots, verb = "upload") {
  if (roots === void 0 || roots === null) return;
  const normalized = normalizeRemotePath(remotePath);
  const parts = { alias, remotePath: normalized, displayPath: formatRemotePath(alias, normalized) };
  const fence = writeFenceRoots(roots, parts);
  assertWithinRemoteRoots(fence, parts);
  await assertFencedRealpath(sftp, alias, normalized, fence, { verb });
}
async function transferFile(engine, options) {
  const { alias, direction, localPath, remotePath, roots, signal, onProgress } = options;
  signal?.throwIfAborted?.();
  const timeouts = transferTimeoutsOf(options);
  const policy = normalizeConflictPolicy(options.onConflict);
  const destination = direction === "upload" ? remotePath : localPath;
  const exists = direction === "upload" ? await remoteExists(engine, alias, remotePath, timeouts) : existsSync(localPath);
  const decision = await decideConflict({
    policy,
    exists,
    destination,
    existsAt: direction === "upload" ? async (candidate) => await remoteExists(engine, alias, candidate, timeouts) : async (candidate) => existsSync(candidate)
  });
  if (decision.action === "refuse") throw new Error(decision.note ?? "the destination already exists");
  if (decision.action === "skip") {
    return { bytes: 0, skipped: true, note: decision.note };
  }
  const target = decision.path ?? destination;
  const concurrency = normalizeTransferConcurrency(options.concurrency ?? engine.tuning?.transferConcurrency);
  const result = direction === "upload" ? await uploadFile(engine, { alias, localPath, remotePath: target, roots, signal, onProgress, resume: options.resume === true, verify: options.verify === true, maxBytes: options.maxBytes, concurrency, ...timeouts }) : await downloadFile(engine, { alias, localPath: target, remotePath, signal, onProgress, resume: options.resume === true, verify: options.verify === true, maxBytes: options.maxBytes, concurrency, ...timeouts });
  const outcome = { bytes: result.bytes, ...decision.path === void 0 ? {} : { path: decision.path }, ...decision.note === void 0 ? {} : { note: decision.note } };
  if (options.verify === true) {
    const sides = sidesOfTransfer(direction, { source: direction === "upload" ? localPath : remotePath, target });
    const verified = await verifyTransfer(engine, {
      alias,
      localPath: sides.localSide,
      remotePath: sides.remoteSide,
      signal
    });
    delete verified.digests;
    Object.assign(outcome, verified);
  }
  return outcome;
}
async function remoteExists(engine, alias, remotePath, timeouts = transferTimeoutsOf()) {
  try {
    return await engine.withSftp(alias, async (sftp) => {
      const deadline = transferDeadline(alias, remotePath, timeouts);
      return await deadline.step(() => sftpStatOrNull(sftp, remotePath)) !== null;
    }, { kind: "read" });
  } catch (error) {
    if (error?.transferDeadline === true) throw error;
    return false;
  }
}
async function verifyTransfer(engine, request) {
  const { alias, localPath, remotePath, signal } = request;
  const hasher = await findRemoteHasher(engine, alias, signal);
  if (hasher === void 0) {
    return {
      verified: false,
      verification: "no sha256 tool (sha256sum / shasum / openssl) on the host, so the copy could not be verified",
      digests: { local: void 0, remote: void 0 }
    };
  }
  const remote = await hashRemoteFile(engine, alias, remotePath, hasher, signal);
  const local = await hashLocalFile(localPath, signal);
  const digests = {
    local: typeof local === "string" ? local.toLowerCase() : void 0,
    remote: typeof remote === "string" ? remote.toLowerCase() : void 0
  };
  const verdict = compareDigests(digests.local, digests.remote);
  if (verdict.ok) return { verified: true, digests };
  return { verified: false, verification: verdict.reason, digests };
}
async function setRemoteMtime(sftp, remotePath, mtimeMs) {
  if (typeof mtimeMs !== "number" || !Number.isFinite(mtimeMs) || mtimeMs <= 0) return;
  const seconds = Math.trunc(mtimeMs / 1e3);
  try {
    await new Promise((resolve, reject) => {
      sftp.utimes(remotePath, seconds, seconds, (error) => error ? reject(error) : resolve());
    });
  } catch {
  }
}
async function uploadFile(engine, request) {
  const { alias, localPath, remotePath, roots, signal, onProgress } = request;
  const timeouts = transferTimeoutsOf(request);
  const maxBytes = Number.isFinite(request.maxBytes) ? request.maxBytes : DEFAULT_MAX_BYTES;
  const info = await stat(localPath);
  if (!info.isFile()) throw new Error(`not a regular file: ${localPath}`);
  const total = info.size;
  if (total > maxBytes) throw new Error(oversizeMessage("upload", total, maxBytes));
  const concurrency = normalizeTransferConcurrency(request.concurrency ?? engine.tuning?.transferConcurrency);
  const resumable = request.resume === true;
  const withDigest = resumable && request.verify === true;
  const identity = sourceIdentity({ size: info.size, mtimeMs: info.mtimeMs });
  const staging = resumable ? resumableStagingName(remotePath) : stagingNameOf(remotePath, "up");
  const sidecar = resumable ? resumeSidecarName(remotePath) : void 0;
  let offset = 0;
  let sourceSha256;
  const sidecarBody = (contiguousBytes) => JSON.stringify({
    ...resumeRecord({ identity, totalBytes: total, source: localPath, sha256: sourceSha256 }),
    // The serial path writes strictly in order, so the staged size is already
    // the contiguous prefix; only a parallel attempt needs the extra mark.
    ...concurrency > 1 ? { contiguousBytes } : {}
  });
  await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, remotePath, timeouts);
    await deadline.step(() => fenceUploadTarget(sftp, alias, remotePath, roots));
    if (request.dirEnsured !== true) await deadline.step(() => sftpMkdirp(sftp, remoteParentOf(remotePath), remotePath));
    await deadline.step(() => sftpAssertRegularOrAbsent(sftp, staging, remotePath));
    if (sidecar !== void 0) await deadline.step(() => sftpAssertRegularOrAbsent(sftp, sidecar, sidecar));
    if (!resumable) return;
    const partial = await deadline.step(() => sftpStatOrNull(sftp, staging));
    const recordText = await deadline.step(() => sftpReadTextOrNull(sftp, sidecar));
    const record = parseResumeRecord(recordText);
    sourceSha256 = withDigest ? await hashLocalFile(localPath, signal) : void 0;
    const actualPartial = partial?.size ?? 0;
    const recordedContiguous = contiguousBytesOf(recordText);
    const safePartial = recordedContiguous === void 0 ? actualPartial : Math.min(actualPartial, recordedContiguous);
    const plan = planResume({
      partialBytes: safePartial,
      recordedIdentity: record?.identity,
      currentIdentity: identity,
      totalBytes: total,
      recordedSha256: record?.sha256,
      currentSha256: sourceSha256
    });
    if (plan.resume !== true) {
      if (actualPartial > 0) {
        try {
          await deadline.step(() => sftpUnlink(sftp, staging));
        } catch {
        }
      }
    }
    offset = plan.resume === true ? plan.offset : 0;
    engine.diagnostics?.record("forward", `resume ${plan.resume ? "accepted" : "declined"}: ${plan.reason}`, { alias });
    await deadline.step(() => sftpWriteText(sftp, sidecar, sidecarBody(offset)));
  }, { kind: "write" });
  await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, remotePath, timeouts);
    let handle;
    let written = offset;
    try {
      if (total === 0) {
        handle = await deadline.step(() => sftpOpenHandle(sftp, staging, offset > 0 ? "r+" : "w", remotePath, DEFAULT_REMOTE_FILE_MODE));
      } else if (offset > 0) {
        handle = await deadline.step(() => sftpOpenHandle(sftp, staging, "r+", remotePath, DEFAULT_REMOTE_FILE_MODE));
      } else {
        handle = await deadline.step(() => sftpOpenHandle(sftp, staging, resumable ? "w" : "wx", remotePath, DEFAULT_REMOTE_FILE_MODE));
      }
      if (offset < total) {
        if (concurrency > 1) {
          const local = await open(localPath, "r");
          try {
            await runConcurrentChunks({
              start: offset,
              total,
              concurrency,
              signal,
              runChunk: async (position, length) => {
                if (position + length > maxBytes) throw new Error(oversizeMessage("upload", position + length, maxBytes));
                const buffer = Buffer.allocUnsafe(length);
                const { bytesRead } = await local.read(buffer, 0, length, position);
                if (bytesRead !== length) {
                  throw new Error(`the local source changed during the upload: expected ${length} bytes at offset ${position}, got ${bytesRead}`);
                }
                await deadline.step(() => sftpWriteHandle(sftp, handle, buffer, remotePath, position));
                return length;
              },
              onContiguous: (bytes) => {
                written = bytes;
                deadline.copied = bytes;
                onProgress?.({ bytes, totalBytes: total });
              },
              onGap: async (bytes) => {
                if (sidecar === void 0) return;
                try {
                  await deadline.bounded(() => sftpWriteText(sftp, sidecar, sidecarBody(bytes)));
                } catch (error) {
                  engine.diagnostics?.record("degraded", `could not record the contiguous upload prefix for resume: ${error instanceof Error ? error.message : String(error)}`, { alias });
                }
              }
            });
          } finally {
            try {
              await local.close();
            } catch {
            }
          }
        } else {
          for await (const chunk of createReadStream(localPath, { start: offset, highWaterMark: CHUNK_BYTES })) {
            signal?.throwIfAborted?.();
            if (written + chunk.length > maxBytes) throw new Error(oversizeMessage("upload", written + chunk.length, maxBytes));
            await deadline.step(() => sftpWriteHandle(sftp, handle, chunk, remotePath, written));
            written += chunk.length;
            deadline.copied = written;
            onProgress?.({ bytes: written, totalBytes: total });
          }
        }
      }
      await deadline.step(() => sftpCloseHandle(sftp, handle));
      handle = void 0;
    } catch (error) {
      if (handle !== void 0) {
        try {
          await deadline.bounded(() => sftpCloseHandle(sftp, handle));
        } catch {
        }
      }
      if (!resumable) {
        try {
          await deadline.bounded(() => sftpUnlink(sftp, staging));
        } catch {
        }
      } else if (concurrency > 1) {
        try {
          await deadline.bounded(() => shrinkStagedUpload(sftp, localPath, staging, written));
        } catch {
        }
        try {
          await deadline.bounded(() => sftpWriteText(sftp, sidecar, sidecarBody(written)));
        } catch {
        }
      }
      throw error;
    }
  }, { kind: "write", lane: "transfer" });
  await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, remotePath, timeouts);
    try {
      await deadline.step(() => sftpPublishRename(sftp, staging, remotePath, remotePath));
      await deadline.step(() => setRemoteMtime(sftp, remotePath, info.mtimeMs));
      if (sidecar !== void 0) {
        try {
          await deadline.step(() => sftpUnlink(sftp, sidecar));
        } catch {
        }
      }
    } catch (error) {
      if (!resumable) {
        try {
          await deadline.bounded(() => sftpUnlink(sftp, staging));
        } catch {
        }
      }
      throw error;
    }
  }, { kind: "write" });
  return { bytes: total };
}
async function runConcurrentChunks(options) {
  const { start, total, concurrency, signal, runChunk, onContiguous, onGap } = options;
  let nextOffset = start;
  let prefix = start;
  let recordedPrefix = start;
  const completed = /* @__PURE__ */ new Map();
  const inFlight = /* @__PURE__ */ new Set();
  let failure;
  let stopped = false;
  let eof = false;
  let gapChain = Promise.resolve();
  const dispatch = () => {
    while (!stopped && !eof && signal?.aborted !== true && inFlight.size < concurrency && nextOffset < total) {
      const offset = nextOffset;
      const length = Math.min(CHUNK_BYTES, total - offset);
      nextOffset += length;
      const task = (async () => {
        const bytes = await runChunk(offset, length);
        if (bytes < length) eof = true;
        completed.set(offset, bytes);
        let advanced = false;
        while (completed.has(prefix)) {
          const size = completed.get(prefix);
          completed.delete(prefix);
          if (size <= 0) break;
          prefix += size;
          advanced = true;
        }
        if (advanced) await onContiguous?.(prefix);
        if (completed.size > 0 && prefix !== recordedPrefix) {
          recordedPrefix = prefix;
          const mark = prefix;
          gapChain = gapChain.then(() => onGap?.(mark)).catch(() => {
          });
        }
      })();
      const tracked = task.catch((error) => {
        if (failure === void 0) failure = error;
        stopped = true;
      }).finally(() => {
        inFlight.delete(tracked);
      });
      inFlight.add(tracked);
    }
  };
  while (true) {
    if (signal?.aborted === true) stopped = true;
    dispatch();
    if (inFlight.size === 0) break;
    await Promise.race(inFlight);
  }
  try {
    await gapChain;
  } catch {
  }
  if (failure !== void 0) throw failure;
  if (signal?.aborted === true) signal.throwIfAborted?.();
  return prefix;
}
async function shrinkStagedUpload(sftp, localPath, staging, prefix) {
  const staged = await sftpStatOrNull(sftp, staging);
  if (staged === null) return;
  const size = typeof staged.size === "number" ? staged.size : 0;
  if (size <= prefix) return;
  if (prefix <= 0) {
    await sftpUnlink(sftp, staging);
    return;
  }
  const handle = await sftpOpenHandle(sftp, staging, "w", staging, DEFAULT_REMOTE_FILE_MODE);
  try {
    let position = 0;
    for await (const chunk of createReadStream(localPath, { start: 0, end: prefix - 1, highWaterMark: CHUNK_BYTES })) {
      await sftpWriteHandle(sftp, handle, chunk, staging, position);
      position += chunk.length;
    }
  } finally {
    await sftpCloseHandle(sftp, handle);
  }
}
async function sftpReadTextOrNull(sftp, remotePath) {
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
async function sftpWriteText(sftp, remotePath, body) {
  await sftpAssertRegularOrAbsent(sftp, remotePath, remotePath);
  const handle = await sftpOpenHandle(sftp, remotePath, "w", remotePath);
  try {
    await sftpWriteHandle(sftp, handle, Buffer.from(body, "utf8"), remotePath);
  } finally {
    await sftpCloseHandle(sftp, handle);
  }
}
async function remoteSourceDigest(engine, alias, remotePath, signal) {
  const hasher = await findRemoteHasher(engine, alias, signal);
  if (hasher === void 0) return void 0;
  return await hashRemoteFile(engine, alias, remotePath, hasher, signal);
}
async function downloadFile(engine, request) {
  const { alias, localPath, remotePath, signal, onProgress } = request;
  const timeouts = transferTimeoutsOf(request);
  const maxBytes = Number.isFinite(request.maxBytes) ? request.maxBytes : DEFAULT_MAX_BYTES;
  const concurrency = normalizeTransferConcurrency(request.concurrency ?? engine.tuning?.transferConcurrency);
  const resumable = request.resume === true;
  const withDigest = resumable && request.verify === true;
  const sourceSha256 = withDigest ? await remoteSourceDigest(engine, alias, remotePath, signal) : void 0;
  const staging = resumable ? resumableStagingName(localPath) : stagingNameOf(localPath, "down");
  const sidecar = resumable ? resumeSidecarName(localPath) : void 0;
  await assertLocalRegularOrAbsent(staging);
  if (sidecar !== void 0) await assertLocalRegularOrAbsent(sidecar);
  const sidecarBody = (identity, totalBytes, contiguousBytes) => JSON.stringify({
    ...resumeRecord({ identity, totalBytes, source: remotePath, sha256: sourceSha256 }),
    ...concurrency > 1 ? { contiguousBytes } : {}
  });
  let copied = 0;
  const setup = await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, remotePath, timeouts);
    const info = await deadline.step(() => sftpStatOrNull(sftp, remotePath));
    if (info === null) throw new Error(`remote file does not exist: ${remotePath}`);
    const total2 = typeof info.size === "number" ? info.size : 0;
    if (total2 > maxBytes) throw new Error(oversizeMessage("download", total2, maxBytes));
    const sourceMtimeMs2 = typeof info.mtimeMs === "number" ? info.mtimeMs : (Number(info.mtime) || 0) * 1e3;
    await mkdir(path.dirname(localPath), { recursive: true });
    let offset2 = 0;
    if (resumable) {
      const identity = sourceIdentity({ size: total2, mtimeMs: sourceMtimeMs2 });
      let partialBytes = 0;
      try {
        partialBytes = (await stat(staging)).size;
      } catch {
      }
      let recordText = null;
      try {
        recordText = await readFile(sidecar, "utf8");
      } catch {
      }
      const record = parseResumeRecord(recordText);
      const recordedContiguous = contiguousBytesOf(recordText);
      const safePartial = recordedContiguous === void 0 ? partialBytes : Math.min(partialBytes, recordedContiguous);
      const plan = planResume({
        partialBytes: safePartial,
        recordedIdentity: record?.identity,
        currentIdentity: identity,
        totalBytes: total2,
        recordedSha256: record?.sha256,
        currentSha256: sourceSha256
      });
      if (plan.resume !== true && partialBytes > 0) {
        try {
          await unlink(staging);
        } catch {
        }
      }
      offset2 = plan.resume === true ? plan.offset : 0;
      engine.diagnostics?.record("reverse", `resume ${plan.resume ? "accepted" : "declined"}: ${plan.reason}`, { alias });
      await writeFile(sidecar, sidecarBody(identity, total2, offset2));
    }
    return { total: total2, sourceMtimeMs: sourceMtimeMs2, offset: offset2 };
  }, { kind: "write" });
  const { total, sourceMtimeMs, offset } = setup;
  copied = offset;
  if (offset > 0) onProgress?.({ bytes: copied, totalBytes: total });
  await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, remotePath, timeouts);
    if (concurrency > 1) {
      let localHandle;
      let handle2;
      try {
        localHandle = await open(staging, offset > 0 ? "r+" : "wx");
        handle2 = await deadline.step(() => sftpOpenHandle(sftp, remotePath, "r", remotePath));
        copied = await runConcurrentChunks({
          start: offset,
          total,
          concurrency,
          signal,
          runChunk: async (position, length) => {
            const chunk = await deadline.step(() => sftpReadHandle(sftp, handle2, position, length, remotePath));
            if (chunk.length === 0) return 0;
            if (position + chunk.length > maxBytes) throw new Error(oversizeMessage("download", position + chunk.length, maxBytes));
            await localHandle.write(chunk, 0, chunk.length, position);
            return chunk.length;
          },
          onContiguous: (bytes) => {
            copied = bytes;
            deadline.copied = bytes;
            onProgress?.({ bytes, totalBytes: total });
          }
        });
        for (; ; ) {
          signal?.throwIfAborted?.();
          const chunk = await deadline.step(() => sftpReadHandle(sftp, handle2, copied, CHUNK_BYTES, remotePath));
          if (chunk.length === 0) break;
          if (copied + chunk.length > maxBytes) throw new Error(oversizeMessage("download", copied + chunk.length, maxBytes));
          await localHandle.write(chunk, 0, chunk.length, copied);
          copied += chunk.length;
          deadline.copied = copied;
          onProgress?.({ bytes: copied, totalBytes: total });
        }
        await localHandle.truncate(copied);
        await localHandle.close();
        localHandle = void 0;
        await deadline.step(() => sftpCloseHandle(sftp, handle2));
        handle2 = void 0;
      } catch (error) {
        if (handle2 !== void 0) {
          try {
            await deadline.bounded(() => sftpCloseHandle(sftp, handle2));
          } catch {
          }
        }
        let dropStaging = !resumable;
        if (localHandle !== void 0) {
          let truncated = false;
          if (resumable) {
            try {
              await localHandle.truncate(copied);
              truncated = true;
            } catch {
              dropStaging = true;
            }
          }
          try {
            await localHandle.close();
          } catch {
          }
          if (resumable && truncated && sidecar !== void 0) {
            try {
              await writeFile(sidecar, sidecarBody(sourceIdentity({ size: total, mtimeMs: sourceMtimeMs }), total, copied));
            } catch {
            }
          }
        }
        if (dropStaging) {
          try {
            await unlink(staging);
          } catch {
          }
        }
        throw error;
      }
      return;
    }
    const out = createWriteStream(staging, offset > 0 ? { flags: "r+", start: offset } : { flags: "wx" });
    const writeFailure = trackWriteFailure(out);
    let handle;
    try {
      handle = await deadline.step(() => sftpOpenHandle(sftp, remotePath, "r", remotePath));
      for (; ; ) {
        signal?.throwIfAborted?.();
        if (writeFailure.error !== null) throw writeFailure.error;
        const chunk = await deadline.step(() => sftpReadHandle(sftp, handle, copied, CHUNK_BYTES, remotePath));
        if (chunk.length === 0) break;
        if (copied + chunk.length > maxBytes) throw new Error(oversizeMessage("download", copied + chunk.length, maxBytes));
        copied += chunk.length;
        deadline.copied = copied;
        if (!out.write(chunk)) {
          await deadline.step(() => new Promise((resolve, reject) => {
            const done = () => {
              out.off("drain", done);
              out.off("error", fail);
              resolve();
            };
            const fail = (error) => {
              out.off("drain", done);
              out.off("error", fail);
              reject(error);
            };
            out.once("drain", done);
            out.once("error", fail);
            if (writeFailure.error !== null) fail(writeFailure.error);
          }));
        }
        onProgress?.({ bytes: copied, totalBytes: total });
      }
      await deadline.step(() => sftpCloseHandle(sftp, handle));
      handle = void 0;
      await deadline.step(() => endWriteStream(out, writeFailure));
    } catch (error) {
      if (handle !== void 0) {
        try {
          await deadline.bounded(() => sftpCloseHandle(sftp, handle));
        } catch {
        }
      }
      out.destroy();
      if (!resumable) {
        await settleWriteStream(out);
        try {
          await unlink(staging);
        } catch {
        }
      }
      throw error;
    }
  }, { kind: "write", lane: "transfer" });
  await rename(staging, localPath);
  if (Number.isFinite(sourceMtimeMs) && sourceMtimeMs > 0) {
    try {
      await utimes(localPath, sourceMtimeMs / 1e3, sourceMtimeMs / 1e3);
    } catch {
    }
  }
  if (sidecar !== void 0) {
    try {
      await unlink(sidecar);
    } catch {
    }
  }
  return { bytes: copied };
}
async function uploadTree(engine, options) {
  const { alias, localPath, remotePath, roots, signal, onProgress } = options;
  const timeouts = transferTimeoutsOf(options);
  const policy = normalizeConflictPolicy(options.onConflict);
  const filter = treeFilter(options.exclude);
  let files = 0;
  let bytes = 0;
  let skipped = 0;
  let excluded = 0;
  const assertNoCollisions = async () => {
    if (policy !== "refuse") return;
    const scan = async (from, to) => {
      signal?.throwIfAborted?.();
      const entries = await readdir(from, { withFileTypes: true });
      entries.sort((left, right) => left.name.localeCompare(right.name));
      for (const entry of entries) {
        signal?.throwIfAborted?.();
        const source = path.join(from, entry.name);
        const target = `${to.replace(/\/+$/u, "")}/${entry.name}`;
        if (filter.excluded(relativeForRule(localPath, source), entry.isDirectory())) continue;
        if (entry.isDirectory()) {
          await scan(source, target);
          continue;
        }
        if (!entry.isFile()) continue;
        if (await remoteExists(engine, alias, target, timeouts)) {
          throw new Error(`the destination already exists and the conflict policy is "refuse": ${target}`);
        }
      }
    };
    await scan(localPath, remotePath);
  };
  const ensuredDirs = /* @__PURE__ */ new Set();
  const ensureDir = async (remoteDir) => {
    const normalized = normalizeRemotePath(remoteDir);
    if (ensuredDirs.has(normalized)) return;
    await engine.withSftp(alias, async (sftp) => {
      const deadline = transferDeadline(alias, normalized, timeouts);
      await deadline.step(() => fenceUploadTarget(sftp, alias, normalized, roots, "upload"));
      await deadline.step(() => sftpMkdirp(sftp, normalized, normalized));
    }, { kind: "write" });
    ensuredDirs.add(normalized);
  };
  const walk = async (from, to) => {
    signal?.throwIfAborted?.();
    await ensureDir(to);
    const entries = await readdir(from, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      signal?.throwIfAborted?.();
      const source = path.join(from, entry.name);
      const target = `${to.replace(/\/+$/u, "")}/${entry.name}`;
      if (filter.excluded(relativeForRule(localPath, source), entry.isDirectory())) {
        excluded += 1;
        continue;
      }
      if (entry.isDirectory()) {
        await walk(source, target);
      } else if (entry.isFile()) {
        const decision = await decideConflict({
          policy,
          exists: await remoteExists(engine, alias, target, timeouts),
          destination: target,
          existsAt: async (candidate) => await remoteExists(engine, alias, candidate, timeouts)
        });
        if (decision.action === "refuse") throw new Error(decision.note ?? `the destination already exists: ${target}`);
        if (decision.action === "skip") {
          skipped += 1;
          continue;
        }
        const result = await uploadFile(engine, {
          alias,
          localPath: source,
          remotePath: decision.path ?? target,
          roots,
          signal,
          ...timeouts,
          dirEnsured: ensuredDirs.has(normalizeRemotePath(remoteParentOf(decision.path ?? target)))
        });
        files += 1;
        bytes += result.bytes;
        onProgress?.({ files, bytes, path: entry.name });
      }
    }
  };
  await assertNoCollisions();
  await walk(localPath, remotePath);
  return { files, bytes, skipped, excluded };
}
async function downloadTree(engine, options) {
  const { alias, remotePath, localPath, signal, onProgress } = options;
  signal?.throwIfAborted?.();
  const timeouts = transferTimeoutsOf(options);
  const policy = normalizeConflictPolicy(options.onConflict);
  const filter = treeFilter(options.exclude);
  let files = 0;
  let bytes = 0;
  let skipped = 0;
  let excluded = 0;
  const links = [];
  const listRemote = async (dir) => await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, dir, timeouts);
    const entries = await deadline.step(() => sftpReaddirIrregular(sftp, dir, dir));
    return entries;
  }, { kind: "read" });
  const walk = async (from, to) => {
    signal?.throwIfAborted?.();
    await mkdir(to, { recursive: true });
    const entries = await listRemote(from);
    entries.sort((left, right) => left.filename.localeCompare(right.filename));
    for (const entry of entries) {
      signal?.throwIfAborted?.();
      const source = `${from.replace(/\/+$/u, "")}/${entry.filename}`;
      const target = path.join(to, entry.filename);
      const attrs = entry.attrs ?? {};
      if (typeof attrs.isSymbolicLink === "function" && attrs.isSymbolicLink() === true) {
        links.push(source);
        continue;
      }
      const isDirectory = typeof attrs.isDirectory === "function" && attrs.isDirectory() === true;
      if (filter.excluded(relativeForRule(remotePath, source), isDirectory)) {
        excluded += 1;
        continue;
      }
      if (isDirectory) {
        await walk(source, target);
        continue;
      }
      const decision = await decideConflict({
        policy,
        exists: existsSync(target),
        destination: target,
        existsAt: async (candidate) => existsSync(candidate)
      });
      if (decision.action === "refuse") throw new Error(decision.note ?? `the destination already exists: ${target}`);
      if (decision.action === "skip") {
        skipped += 1;
        continue;
      }
      const written = await downloadFile(engine, {
        alias,
        localPath: decision.path ?? target,
        remotePath: source,
        signal,
        ...timeouts
      });
      files += 1;
      bytes += written.bytes;
      onProgress?.({ files, bytes, path: entry.filename });
    }
  };
  await walk(remotePath, localPath);
  return { files, bytes, skipped, excluded, links };
}
async function downloadTreeAsArchive(engine, options) {
  const { alias, remotePath, signal, onProgress } = options;
  const timeouts = transferTimeoutsOf(options);
  const format = options.format === "tar" ? "tar" : "zip";
  signal?.throwIfAborted?.();
  const filter = treeFilter(options.exclude);
  const links = [];
  let excluded = 0;
  let files = 0;
  let bytes = 0;
  const listRemote = async (dir) => await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, dir, timeouts);
    return await deadline.step(() => sftpReaddirIrregular(sftp, dir, dir));
  }, { kind: "read" });
  const walk = async function* (from, prefix) {
    signal?.throwIfAborted?.();
    const entries = await listRemote(from);
    entries.sort((left, right) => left.filename.localeCompare(right.filename));
    for (const entry of entries) {
      signal?.throwIfAborted?.();
      const source = `${from.replace(/\/+$/u, "")}/${entry.filename}`;
      const relative = prefix === "" ? entry.filename : `${prefix}/${entry.filename}`;
      const attrs = entry.attrs ?? {};
      if (typeof attrs.isSymbolicLink === "function" && attrs.isSymbolicLink() === true) {
        links.push(source);
        continue;
      }
      const isDirectory = typeof attrs.isDirectory === "function" && attrs.isDirectory() === true;
      if (filter.excluded(relativeForRule(remotePath, source), isDirectory)) {
        excluded += 1;
        continue;
      }
      if (isDirectory) {
        yield { path: relative, type: "5", mtime: mtimeSecondsOf(attrs) };
        yield* walk(source, relative);
        continue;
      }
      const size = typeof attrs.size === "number" ? attrs.size : 0;
      files += 1;
      bytes += size;
      yield {
        path: relative,
        size,
        type: "0",
        mtime: mtimeSecondsOf(attrs),
        chunks: readRemoteChunks(engine, alias, source, signal, () => onProgress?.({ files, bytes, path: relative }), timeouts)
      };
    }
  };
  return { stream: format === "tar" ? tarStream(archiveEntries()) : zipStream(archiveEntries()), format };
  async function* archiveEntries() {
    yield* walk(remotePath, "");
    if (links.length === 0 && excluded === 0) return;
    const lines = [
      "This archive was produced by dsh-ssh-workspace.",
      "",
      ...links.length === 0 ? [] : [
        `${links.length} symbolic link(s) were NOT included, because following one`,
        'can turn "download this directory" into an unbounded walk:',
        ...links.map((link) => `  ${link}`),
        ""
      ],
      ...excluded === 0 ? [] : [
        `${excluded} path(s) were skipped by the exclusion rules.`,
        ""
      ]
    ];
    const body = Buffer.from(lines.join("\n"), "utf8");
    yield { path: "SKIPPED.txt", size: body.length, type: "0", mtime: Math.trunc(Date.now() / 1e3), chunks: (async function* () {
      yield body;
    })() };
  }
}
async function downloadTreeAsTar(engine, options) {
  return await downloadTreeAsArchive(engine, { ...options, format: "tar" });
}
function mtimeSecondsOf(attrs) {
  const value = attrs?.mtime;
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : 0;
}
async function* readRemoteChunks(engine, alias, remotePath, signal, onChunk, timeouts = transferTimeoutsOf()) {
  const chunks = await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, remotePath, timeouts);
    const handle = await deadline.step(() => sftpOpenHandle(sftp, remotePath, "r", remotePath));
    const collect = async function* () {
      let position = 0;
      try {
        for (; ; ) {
          signal?.throwIfAborted?.();
          const chunk = await deadline.step(() => sftpReadHandle(sftp, handle, position, CHUNK_BYTES, remotePath));
          if (chunk.length === 0) break;
          position += chunk.length;
          deadline.copied = position;
          yield chunk;
          onChunk?.();
        }
      } finally {
        await deadline.bounded(() => sftpCloseHandle(sftp, handle));
      }
    };
    return collect();
  }, { kind: "read" });
  yield* chunks;
}
function archiveNameOf(remotePath, format) {
  const trimmed = String(remotePath ?? "").replace(/\/+$/u, "");
  const index = trimmed.lastIndexOf("/");
  const base = (index < 0 ? trimmed : trimmed.slice(index + 1)) || "download";
  const safe = base.replaceAll('"', "_").replace(/[\\/:*?<>|]/gu, "_");
  return `${safe}.${format === "tar" ? "tar" : "zip"}`;
}
function tarNameOf(remotePath) {
  return archiveNameOf(remotePath, "tar");
}
async function sftpReaddirIrregular(sftp, dir, displayPath) {
  try {
    const entries = await withSftpTimeout(sftp, "readdir", displayPath, (done) => sftp.readdir(dir, done));
    return Array.isArray(entries) ? entries : [];
  } catch (error) {
    throw new Error(`cannot read remote directory ${displayPath}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
function remoteParentOf(remotePath) {
  const normalized = remotePath.replace(/\/+$/u, "");
  const index = normalized.lastIndexOf("/");
  if (index <= 0) return "/";
  return normalized.slice(0, index);
}
async function sftpUnlink(sftp, target) {
  try {
    await withSftpTimeout(sftp, "unlink", target, (done) => sftp.unlink(target, done));
  } catch {
  }
}
export {
  DEFAULT_MAX_BYTES,
  MAX_TRANSFER_CONCURRENCY,
  archiveNameOf,
  downloadTree,
  downloadTreeAsArchive,
  downloadTreeAsTar,
  endWriteStream,
  fenceUploadTarget,
  normalizeTransferConcurrency,
  oversizeMessage,
  remoteParentOf,
  sftpUnlink,
  stagingNameOf,
  tarNameOf,
  trackWriteFailure,
  transferFile,
  uploadTree
};
