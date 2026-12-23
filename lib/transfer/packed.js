import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { normalizeRemotePath } from "../core/protocol.js";
import { shellQuote } from "../core/shared.js";
import {
  assertFencedRealpath,
  sftpCloseHandle,
  sftpMkdirp,
  sftpOpenHandle,
  sftpStatOrNull,
  sftpUnlinkOrNull,
  sftpWriteHandle
} from "../fs/remote-fs.js";
import { tarStream } from "./archive.js";
import { transferDeadline, transferTimeoutsOf } from "./deadline.js";
import { tarEntries } from "./tar-entries.js";
import { DEFAULT_MAX_BYTES, downloadTree, fenceUploadTarget, remoteParentOf, transferFile, uploadTree } from "./transfer.js";
import {
  decideConflict,
  freeName,
  normalizeConflictPolicy,
  relativeForRule,
  sourceIdentity,
  treeFilter
} from "./transfer-rules.js";
const PACKED_MAX_MEMBERS = 2e4;
const PACKED_MAX_BYTES = DEFAULT_MAX_BYTES * 4;
const PACKED_COMMAND_TIMEOUT_MS = 30 * 6e4;
const TREE_MODES = Object.freeze(["packed", "incremental", "per-file"]);
function chooseTreeMode(options = {}) {
  const requested = options.requested;
  if (requested === "per-file" || requested === "packed" || requested === "incremental") {
    if (requested === "packed" && options.capabilities?.tar !== true) {
      return "incremental";
    }
    return requested;
  }
  return options.capabilities?.tar === true ? "packed" : "incremental";
}
function stagingToken() {
  return randomBytes(6).toString("hex");
}
async function remoteInfo(engine, alias, remotePath) {
  try {
    return await engine.withSftp(alias, async (sftp) => await sftpStatOrNull(sftp, remotePath), { kind: "read" });
  } catch {
    return null;
  }
}
async function ensureRemoteDir(engine, alias, remotePath) {
  await engine.withSftp(alias, async (sftp) => {
    await sftpMkdirp(sftp, remotePath, remotePath);
  }, { kind: "write" });
}
async function remoteCommand(engine, alias, command, what) {
  const outcome = await engine.exec(alias, command, { timeoutMs: PACKED_COMMAND_TIMEOUT_MS, channel: "transfer", origin: "transfer" });
  if (outcome?.exitCode !== 0) {
    const detail = String(outcome?.stderr ?? "").trim().split("\n").pop() ?? "";
    throw new Error(`${what} failed (exit ${outcome?.exitCode ?? "null"})${detail === "" ? "" : `: ${detail}`}`);
  }
  return outcome;
}
async function writeRemoteStream(engine, alias, remotePath, chunks, signal, timeouts = transferTimeoutsOf()) {
  return await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, remotePath, timeouts);
    const handle = await deadline.step(() => sftpOpenHandle(sftp, remotePath, "wx", remotePath));
    let written = 0;
    try {
      for await (const chunk of chunks) {
        signal?.throwIfAborted?.();
        await deadline.step(() => sftpWriteHandle(sftp, handle, chunk, remotePath, written));
        written += chunk.length;
        deadline.copied = written;
      }
    } finally {
      await deadline.bounded(() => sftpCloseHandle(sftp, handle));
    }
    return written;
  }, { kind: "write" });
}
function memberModeOf(info, directory) {
  if (process.platform === "win32") return directory ? 493 : 420;
  const base = info.mode & 511;
  return directory ? base | 64 : base;
}
async function collectLocalMembers(localPath, filter, signal) {
  const members = [];
  let links = 0;
  let excluded = 0;
  const walk = async (dir, rel) => {
    signal?.throwIfAborted?.();
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      signal?.throwIfAborted?.();
      const source = path.join(dir, entry.name);
      const memberRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (filter.excluded(memberRel, entry.isDirectory())) {
        excluded += 1;
        continue;
      }
      const info = await lstat(source);
      if (info.isSymbolicLink() || !info.isFile() && !info.isDirectory()) {
        links += 1;
        continue;
      }
      if (info.isDirectory()) {
        members.push({ rel: memberRel, type: "directory", size: 0, mode: memberModeOf(info, true), mtime: info.mtimeMs, local: source });
        await walk(source, memberRel);
        continue;
      }
      members.push({ rel: memberRel, type: "file", size: info.size, mode: memberModeOf(info, false), mtime: info.mtimeMs, local: source });
    }
  };
  await walk(localPath, "");
  return { members, links, excluded };
}
async function decideMembers(engine, alias, members, { policy, destinationOf }) {
  const kept = [];
  let skipped = 0;
  for (const member of members) {
    const destination = destinationOf(member.rel);
    if (member.type !== "file") {
      const info2 = await remoteInfo(engine, alias, destination);
      if (info2 !== null && typeof info2.isDirectory === "function" && info2.isDirectory() !== true) {
        throw new Error(`a file already exists where the tree needs a directory: ${destination}`);
      }
      kept.push(member);
      continue;
    }
    const info = await remoteInfo(engine, alias, destination);
    const decision = await decideConflict({
      policy,
      exists: info !== null,
      destination,
      existsAt: async (candidate) => await remoteInfo(engine, alias, candidate) !== null
    });
    if (decision.action === "refuse") throw new Error(decision.note ?? `the destination already exists: ${destination}`);
    if (decision.action === "skip") {
      skipped += 1;
      continue;
    }
    if (typeof decision.path === "string" && decision.path !== destination) {
      kept.push({ ...member, rel: member.rel.split("/").slice(0, -1).concat([path.posix.basename(decision.path)]).join("/") });
      continue;
    }
    kept.push(member);
  }
  return { skipped, kept };
}
async function packedUpload(engine, options) {
  const { alias, localPath, remotePath, roots, signal, onProgress, verify } = options;
  const policy = normalizeConflictPolicy(options.onConflict);
  const filter = treeFilter(options.exclude);
  const root = normalizeRemotePath(remotePath);
  const collected = await collectLocalMembers(localPath, filter, signal);
  if (collected.members.length > PACKED_MAX_MEMBERS) {
    throw new Error(`the tree has ${collected.members.length} entries; a packed transfer is limited to ${PACKED_MAX_MEMBERS} — transfer it in parts`);
  }
  const totalBytes = collected.members.reduce((sum, member) => sum + (member.type === "file" ? member.size : 0), 0);
  if (totalBytes > PACKED_MAX_BYTES) {
    throw new Error(`the tree is ${totalBytes} bytes unpacked; a packed transfer is limited to ${PACKED_MAX_BYTES} — transfer it in parts`);
  }
  const destinationOf = (rel) => `${root.replace(/\/+$/u, "")}/${rel}`;
  const decided = await decideMembers(engine, alias, collected.members, { policy, destinationOf });
  const staging = `${remoteParentOf(root)}/.dsh-up-${stagingToken()}.tar`;
  const hash = createHash("sha256");
  let written = 0;
  try {
    if (roots instanceof Set) {
      await engine.withSftp(alias, async (sftp) => {
        await fenceUploadTarget(sftp, alias, root, roots, "upload");
      }, { kind: "write" });
    }
    await ensureRemoteDir(engine, alias, remoteParentOf(root));
    const hashing = async function* (source) {
      for await (const chunk of source) {
        hash.update(chunk);
        written += chunk.length;
        onProgress?.({ bytes: written });
        yield chunk;
      }
    };
    await writeRemoteStream(engine, alias, staging, hashing(tarStream(membersToEntries(decided.kept))), signal, transferTimeoutsOf(options));
    let verified;
    if (verify === true) {
      const remote = await remoteCommand(engine, alias, `sha256sum ${shellQuote(staging)}`, "hashing the archive");
      const remoteDigest = String(remote?.stdout ?? "").trim().split(/\s+/u)[0] ?? "";
      verified = {
        mode: "archive",
        matches: remoteDigest === hash.digest("hex"),
        detail: "the whole tar archive is compared, not each file"
      };
      if (verified.matches !== true) throw new Error("the archive arrived with different bytes than were sent");
    }
    await ensureRemoteDir(engine, alias, root);
    await remoteCommand(engine, alias, `tar -xf ${shellQuote(staging)} -C ${shellQuote(root)}`, "unpacking the archive");
    return {
      mode: "packed",
      files: decided.kept.filter((member) => member.type === "file").length,
      bytes: totalBytes,
      skipped: decided.skipped,
      excluded: collected.excluded,
      links: collected.links,
      resumeSupported: false,
      ...verified === void 0 ? {} : { verified }
    };
  } finally {
    try {
      await engine.withSftp(alias, async (sftp) => {
        await sftpUnlinkOrNull(sftp, staging);
      }, { kind: "write" });
    } catch {
    }
  }
}
function* membersToEntries(members, onFile) {
  for (const member of members) {
    if (member.type === "directory") {
      yield { path: `${member.rel}/`, type: "5", mode: member.mode, mtime: Math.trunc(member.mtime / 1e3) };
      continue;
    }
    onFile?.();
    yield {
      path: member.rel,
      type: "0",
      size: member.size,
      mode: member.mode,
      mtime: Math.trunc(member.mtime / 1e3),
      chunks: createReadStream(member.local, { highWaterMark: 256 * 1024 })
    };
  }
}
async function packedDownload(engine, options) {
  const { alias, remotePath, localPath, roots, signal, onProgress, verify } = options;
  const policy = normalizeConflictPolicy(options.onConflict);
  const filter = treeFilter(options.exclude);
  const root = normalizeRemotePath(remotePath);
  const staging = `${localPath}.dsh-down-${stagingToken()}`;
  const hash = createHash("sha256");
  let membersSeen = 0;
  let unpackedBytes = 0;
  let links = 0;
  let excluded = 0;
  const unpacked = [];
  let stream;
  try {
    if (roots instanceof Set) {
      await engine.withSftp(alias, async (sftp) => {
        await assertFencedRealpath(sftp, alias, root, roots, { verb: "download" });
      }, { kind: "read" });
    }
    await mkdir(staging, { recursive: true });
    stream = await engine.execStream(alias, {
      command: `tar -cf - -C ${shellQuote(root)} .`,
      channel: "transfer",
      origin: "transfer",
      signal
    });
    const hashed = (async function* () {
      for await (const chunk of stream.stdout) {
        hash.update(chunk);
        yield chunk;
      }
    })();
    for await (const member of tarEntries(hashed)) {
      membersSeen += 1;
      if (membersSeen > PACKED_MAX_MEMBERS) throw new Error(`the archive has more than ${PACKED_MAX_MEMBERS} members`);
      const rel = member.path.replace(/^\.\//u, "");
      if (rel === "" || rel === ".") continue;
      if (filter.excluded(rel, member.type === "directory")) {
        excluded += 1;
        if (member.type === "file") {
          for await (const _chunk of member.chunks) {
          }
        }
        continue;
      }
      const target = path.join(staging, rel);
      if (member.type === "directory") {
        await mkdir(target, { recursive: true, mode: member.mode === 0 ? 493 : member.mode });
        unpacked.push({ rel, type: "directory", size: 0, mode: member.mode });
        continue;
      }
      if (member.type !== "file") {
        links += 1;
        continue;
      }
      unpackedBytes += member.size;
      if (unpackedBytes > PACKED_MAX_BYTES) {
        throw new Error(`the archive unpacks to more than ${PACKED_MAX_BYTES} bytes`);
      }
      await mkdir(path.dirname(target), { recursive: true });
      const handle = await open(target, "w", member.mode === 0 ? 420 : member.mode);
      try {
        for await (const chunk of member.chunks) await handle.write(chunk);
      } finally {
        await handle.close();
      }
      onProgress?.({ files: unpacked.length, bytes: unpackedBytes });
      unpacked.push({ rel, type: "file", size: member.size, mode: member.mode });
    }
    await stream.result();
    if (verify === true) {
      const remote = await remoteCommand(engine, alias, `tar -cf - -C ${shellQuote(root)} . | sha256sum`, "hashing the archive");
      const remoteDigest = String(remote?.stdout ?? "").trim().split(/\s+/u)[0] ?? "";
      if (remoteDigest !== hash.digest("hex")) throw new Error("the archive arrived with different bytes than the host sent");
    }
    const plan = [];
    let skipped = 0;
    for (const member of unpacked) {
      const target = path.join(localPath, member.rel);
      const existing = await stat(target).catch(() => void 0);
      const decision = await decideConflict({
        policy,
        exists: existing !== void 0,
        destination: target,
        existsAt: async (candidate) => await stat(candidate).catch(() => void 0) !== void 0
      });
      if (decision.action === "refuse") throw new Error(decision.note ?? `the destination already exists: ${target}`);
      if (decision.action === "skip") {
        if (member.type === "file") skipped += 1;
        continue;
      }
      plan.push({ member, target: decision.path ?? target });
    }
    await mkdir(localPath, { recursive: true });
    let files = 0;
    for (const { member, target } of plan) {
      if (member.type === "directory") {
        await mkdir(target, { recursive: true, mode: member.mode === 0 ? 493 : member.mode });
        continue;
      }
      await mkdir(path.dirname(target), { recursive: true });
      const source = path.join(staging, member.rel);
      try {
        await rename(source, target);
      } catch (error) {
        if (error?.code !== "EXDEV") throw error;
        await copyFile(source, target);
      }
      files += 1;
    }
    return {
      mode: "packed",
      files,
      bytes: unpackedBytes,
      skipped,
      excluded,
      links,
      resumeSupported: false
    };
  } finally {
    try {
      stream?.terminate();
    } catch {
    }
    await rm(staging, { recursive: true, force: true }).catch(() => {
    });
  }
}
function parseFindListing(text, root) {
  if (typeof text !== "string") return null;
  const normalizedRoot = normalizeRemotePath(root);
  const map = /* @__PURE__ */ new Map();
  for (const line of text.split(/\r?\n/u)) {
    if (line === "") continue;
    const match = /^(\d+) (\d+(?:\.\d+)?) (\/.*)$/u.exec(line);
    if (match === null) return null;
    const [, sizeText, mtimeText, remotePath] = match;
    if (!remotePath.startsWith(`${normalizedRoot}/`)) return null;
    const mtimeMs = Math.trunc(Number.parseFloat(mtimeText) * 1e3);
    if (!Number.isFinite(mtimeMs)) return null;
    map.set(remotePath, sourceIdentity({ size: Number(sizeText), mtimeMs }));
  }
  return map;
}
function findListingCommand(root) {
  return `find ${shellQuote(normalizeRemotePath(root))} -type f -printf '%s %T@ %p\\n'`;
}
async function incrementalUpload(engine, options) {
  const { alias, localPath, remotePath, signal, onProgress } = options;
  const policy = normalizeConflictPolicy(options.onConflict);
  const filter = treeFilter(options.exclude);
  const root = normalizeRemotePath(remotePath);
  const outcome = await engine.exec(alias, findListingCommand(root), { timeoutMs: 12e4, channel: "transfer", origin: "transfer" });
  if (outcome?.exitCode !== 0 && !/No such file or directory/u.test(String(outcome?.stderr ?? ""))) return { mode: "per-file" };
  const listing = parseFindListing(String(outcome?.stdout ?? ""), root);
  if (listing === null) return { mode: "per-file" };
  const collected = await collectLocalMembers(localPath, filter, signal);
  const changed = [];
  let skipped = 0;
  for (const member of collected.members) {
    if (member.type !== "file") continue;
    const destination = `${root.replace(/\/+$/u, "")}/${member.rel}`;
    if (listing.get(destination) === sourceIdentity({ size: member.size, mtimeMs: member.mtime })) {
      skipped += 1;
      continue;
    }
    changed.push({ member, destination });
  }
  if (policy === "refuse") {
    for (const { destination } of changed) {
      if (await remoteInfo(engine, alias, destination) !== null) {
        throw new Error(`the destination already exists and the conflict policy is "refuse": ${destination}`);
      }
    }
  }
  let files = 0;
  let bytes = 0;
  for (const { member, destination } of changed) {
    signal?.throwIfAborted?.();
    const result = await transferFile(engine, {
      alias,
      direction: "upload",
      localPath: member.local,
      remotePath: destination,
      roots: options.roots,
      signal,
      onConflict: options.onConflict,
      stallTimeoutMs: options.stallTimeoutMs,
      timeoutMs: options.timeoutMs
    });
    if (result.skipped === true) {
      skipped += 1;
      continue;
    }
    files += 1;
    bytes += result.bytes;
    onProgress?.({ files, bytes });
  }
  return {
    mode: "incremental",
    files,
    bytes,
    skipped,
    excluded: collected.excluded,
    links: collected.links
  };
}
async function incrementalDownload(engine, options) {
  const { alias, remotePath, localPath, signal, onProgress } = options;
  const filter = treeFilter(options.exclude);
  const root = normalizeRemotePath(remotePath);
  const outcome = await engine.exec(alias, findListingCommand(root), { timeoutMs: 12e4, channel: "transfer", origin: "transfer" });
  if (outcome?.exitCode !== 0) return { mode: "per-file" };
  const listing = parseFindListing(String(outcome?.stdout ?? ""), root);
  if (listing === null) return { mode: "per-file" };
  let files = 0;
  let bytes = 0;
  let skipped = 0;
  let excluded = 0;
  const sorted = [...listing.keys()].sort();
  for (const remoteFile of sorted) {
    signal?.throwIfAborted?.();
    const rel = remoteFile.slice(root.replace(/\/+$/u, "").length + 1);
    if (filter.excluded(rel, false)) {
      excluded += 1;
      continue;
    }
    const target = path.join(localPath, rel);
    const existing = await stat(target).catch(() => void 0);
    if (existing !== void 0 && existing.isFile() && sourceIdentity({ size: existing.size, mtimeMs: existing.mtimeMs }) === listing.get(remoteFile)) {
      skipped += 1;
      continue;
    }
    const result = await transferFile(engine, {
      alias,
      direction: "download",
      localPath: target,
      remotePath: remoteFile,
      signal,
      onConflict: options.onConflict,
      stallTimeoutMs: options.stallTimeoutMs,
      timeoutMs: options.timeoutMs
    });
    if (result.skipped === true) {
      skipped += 1;
      continue;
    }
    files += 1;
    bytes += result.bytes;
    onProgress?.({ files, bytes });
  }
  return { mode: "incremental", files, bytes, skipped, excluded, links: [] };
}
function linkedSignal(external) {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (external?.aborted === true) controller.abort();
  else external?.addEventListener?.("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    abort: () => controller.abort(),
    dispose: () => external?.removeEventListener?.("abort", onAbort)
  };
}
async function selectTreeBackend(engine, options) {
  const direction = options.direction === "download" ? "download" : "upload";
  let capabilities;
  try {
    capabilities = await engine.probeCapabilities?.(options.alias);
  } catch {
    capabilities = void 0;
  }
  const mode = chooseTreeMode({ requested: options.mode, capabilities });
  const link = linkedSignal(options.signal);
  const runOptions = { ...options, signal: link.signal };
  const runMode = async (wanted, wantedDirection = direction) => {
    const runWith = { ...runOptions, direction: wantedDirection };
    if (wanted === "packed") {
      return wantedDirection === "upload" ? await packedUpload(engine, runWith) : await packedDownload(engine, runWith);
    }
    if (wanted === "incremental") {
      const result2 = wantedDirection === "upload" ? await incrementalUpload(engine, runWith) : await incrementalDownload(engine, runWith);
      if (result2.mode !== "per-file") return result2;
    }
    const result = wantedDirection === "upload" ? await uploadTree(engine, runWith) : await downloadTree(engine, runWith);
    return { ...result, mode: "per-file" };
  };
  return {
    mode,
    direction,
    capabilities,
    probe: () => capabilities,
    uploadTree: () => runMode(mode, "upload"),
    downloadTree: () => runMode(mode, "download"),
    run: () => runMode(mode, direction),
    abort: link.abort,
    dispose: link.dispose
  };
}
async function transferTree(engine, options) {
  const backend = await selectTreeBackend(engine, options);
  try {
    return await backend.run();
  } finally {
    backend.dispose();
  }
}
export {
  PACKED_COMMAND_TIMEOUT_MS,
  PACKED_MAX_BYTES,
  PACKED_MAX_MEMBERS,
  TREE_MODES,
  chooseTreeMode,
  findListingCommand,
  incrementalDownload,
  incrementalUpload,
  packedDownload,
  packedUpload,
  parseFindListing,
  selectTreeBackend,
  transferTree
};
