import { createHash, randomBytes } from "node:crypto";
import { open, lstat, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  formatRemotePath,
  isRemotePath,
  isRemotePathUnder,
  normalizeRemotePath,
  parseRemotePath,
  unfoldRemoteSpelling
} from "../core/protocol.js";
import { KINDS } from "../core/diagnostics.js";
import { writeModeDenialReason } from "../core/mode-gate.js";
import { isWithinLocalRoot } from "../transfer/transfer-rules.js";
import { SNIFF_BYTES, sniffTextBytes } from "./text-sniff.js";
import {
  applyLiteralEdit,
  assertFencedRealpath,
  assertWithinRemoteRoots,
  detectLineEndings,
  normalizeLineEndings,
  restoreLineEndings,
  writeFenceRoots
} from "../fs/remote-fs.js";
import { cachedReadFence, readFenceKey } from "../fs/read-fence-cache.js";
import {
  PAGE_BYTES,
  SAMPLE_BYTES,
  decodeBody,
  decodePage,
  decodeTruncated,
  encodeBody,
  fileFormatOf,
  isWritableEncoding
} from "./text-encoding.js";
import { codedError, hostKeyMismatchFields, hostKeyUnpinnedFields, queryParam, readJsonBody, refuseJsonBody, statusForActionError, trimmedParam, writeJson } from "./kit.js";
import { resolveLocalRead } from "./boundary.js";
import { ROUTES } from "./routes.js";
import {
  assertLocalParentInside,
  assertMutationAllowed,
  assertRemoteFence,
  localRootOf,
  mutationContextOf,
  requireLocalTarget,
  requireRemoteParts
} from "./entries.js";
const EDIT_MAX_BYTES = 2 * 1024 * 1024;
const PRELOAD_MAX_BYTES = 64 * 1024;
const EOL_POLICIES = /* @__PURE__ */ new Set(["auto", "LF", "CRLF"]);
function digestOf(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}
function staleError(current) {
  const error = codedError("the file changed on disk since it was opened", "FS_STALE_VERSION");
  error.current = current;
  return error;
}
function tooLarge(target, bytes) {
  return codedError(
    `cannot save "${target}": ${bytes} bytes exceeds the ${EDIT_MAX_BYTES}-byte editing limit`,
    "FS_TOO_LARGE"
  );
}
function localVersionOf(stats) {
  return `${stats.ino ?? 0}:${stats.size}:${Math.round(stats.mtimeMs ?? 0)}`;
}
function assertReadable(ctx, body, target) {
  const resolved = mutationContextOf(ctx, body);
  if (resolved.session === void 0) {
    throw codedError(
      `cannot read "${target}": the server could not identify the session that owns this workspace, so it cannot prove the target is inside one. Open this workspace from a session, then retry.`,
      "FS_PERMISSION_DENIED"
    );
  }
  return resolved;
}
function assertRemoteTextFence(router, parts) {
  if (router === void 0 || router === null || !(router.roots instanceof Set)) {
    throw codedError("cannot reach a remote path: the filesystem router is not mounted", "FS_PERMISSION_DENIED");
  }
  router.assertEnabled?.(parts.alias, parts.remotePath);
  assertWithinRemoteRoots(writeFenceRoots(router.roots, parts), parts);
}
async function assertRemoteReadRealpath(router, parts) {
  const engine = router?.engine;
  if (engine === void 0 || typeof engine.withSftp !== "function") {
    throw codedError("cannot reach a remote path: the filesystem router is not mounted", "FS_PERMISSION_DENIED");
  }
  const cache = router.readFenceCache ?? (router.readFenceCache = /* @__PURE__ */ new Map());
  const rootCache = router.readFenceRootCache ?? (router.readFenceRootCache = /* @__PURE__ */ new Map());
  const key = readFenceKey(parts.alias, parts.remotePath, router.roots);
  await cachedReadFence(cache, key, async () => {
    await engine.withSftp(parts.alias, async (sftp) => {
      await assertFencedRealpath(sftp, parts.alias, parts.remotePath, router.roots, { verb: "read", rootCache });
    }, { kind: "read" });
  });
}
function requireExpected(body) {
  const expected = body?.expected;
  if (expected === null || typeof expected !== "object" || Array.isArray(expected)) {
    throw codedError("expected is required: send the version and revision the editor opened", "FS_INVALID");
  }
  const version = expected.version;
  const revision = expected.revision;
  if (typeof version !== "string" || version === "") {
    throw codedError("expected.version must be a non-empty string", "FS_INVALID");
  }
  if (typeof revision !== "string" || revision === "") {
    throw codedError("expected.revision must be a non-empty string", "FS_INVALID");
  }
  return { version, revision };
}
function requireEol(value) {
  if (value === void 0 || value === null) return "auto";
  if (typeof value !== "string" || !EOL_POLICIES.has(value)) {
    throw codedError(`eol must be one of ${[...EOL_POLICIES].join(", ")}`, "FS_INVALID");
  }
  return value;
}
function requireBomFlag(value) {
  if (value === void 0 || value === null) return void 0;
  if (typeof value !== "boolean") throw codedError("bom must be a boolean", "FS_INVALID");
  return value;
}
function encodeText(text, eol, bom, encoding) {
  const restored = restoreLineEndings(text, eol);
  return encodeBody(restored, encoding, bom);
}
async function remoteStatOf(router, parts, signal) {
  const info = await router.stat({ targetKey: parts.displayPath, displayPath: parts.displayPath }, signal);
  if (info === void 0) throw codedError(`remote entry does not exist: ${parts.displayPath}`, "FS_NOT_FOUND");
  if (info.type !== "file") throw codedError(`cannot read "${parts.displayPath}": not a regular file`, "FS_NOT_REGULAR_FILE");
  return info;
}
async function localStatOf(target) {
  const info = await stat(target).catch((error) => {
    if (error?.code === "ENOENT") throw codedError(`entry does not exist: ${target}`, "FS_NOT_FOUND");
    throw error;
  });
  if (!info.isFile()) throw codedError(`cannot read "${target}": not a regular file`, "FS_NOT_REGULAR_FILE");
  return info;
}
async function readRemoteRaw(router, parts, limit, signal) {
  const info = await remoteStatOf(router, parts, signal);
  if (info.size > limit) {
    const head = await router.readByteRange({ targetKey: parts.displayPath, displayPath: parts.displayPath }, { offset: 0, length: limit }, signal);
    return { raw: Buffer.from(head), truncated: true, size: info.size, version: info.version };
  }
  const raw = await router.readBytes({ targetKey: parts.displayPath, displayPath: parts.displayPath }, signal, limit);
  return { raw: Buffer.from(raw), truncated: false, size: info.size, version: info.version };
}
async function readLocalRaw(target, limit) {
  const info = await localStatOf(target);
  const wanted = Math.min(info.size, limit);
  const handle = await open(target, "r");
  try {
    const buffer = Buffer.allocUnsafe(wanted);
    let filled = 0;
    while (filled < wanted) {
      const { bytesRead } = await handle.read(buffer, filled, wanted - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return { raw: buffer.subarray(0, filled), truncated: info.size > limit, size: info.size, version: localVersionOf(info) };
  } finally {
    await handle.close().catch(() => {
    });
  }
}
async function readRemoteRange(router, parts, offset, length, signal) {
  const info = await remoteStatOf(router, parts, signal);
  const raw = Buffer.from(await router.readByteRange(
    { targetKey: parts.displayPath, displayPath: parts.displayPath },
    { offset, length },
    signal
  ));
  return { raw, size: info.size, version: info.version };
}
async function readLocalRange(target, offset, length) {
  const info = await localStatOf(target);
  const wanted = Math.max(0, Math.min(length, info.size - offset));
  if (wanted === 0) return { raw: Buffer.alloc(0), size: info.size, version: localVersionOf(info) };
  const handle = await open(target, "r");
  try {
    const buffer = Buffer.allocUnsafe(wanted);
    let filled = 0;
    while (filled < wanted) {
      const { bytesRead } = await handle.read(buffer, filled, wanted - filled, offset + filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return { raw: buffer.subarray(0, filled), size: info.size, version: localVersionOf(info) };
  } finally {
    await handle.close().catch(() => {
    });
  }
}
function describeRead(raw, truncated, size, version, displayPath) {
  const format = fileFormatOf(raw, { truncated });
  if (format.reason !== void 0) throw notTextError(displayPath, format);
  const decoded = truncated ? decodeTruncated(raw, format.encoding) : decodeBody(raw, format.encoding);
  return {
    text: normalizeLineEndings(decoded),
    // Detected on the DECODED text rather than the raw bytes, because that is
    // what `editText` does: one function deciding "what are this file's line
    // endings" for both paths is the only way a save through the editor and a
    // save through the `edit` tool can agree about the same file.
    eol: detectLineEndings(decoded),
    encoding: format.encoding,
    bom: format.bom,
    // A truncated read describes a PREFIX, so a hash of it would claim a whole
    // file it never saw. Null rather than a misleading token: the write route
    // requires a string, so a truncated buffer cannot be saved at all.
    revision: truncated ? null : digestOf(raw),
    version,
    size,
    truncated
  };
}
async function probeRemote(router, parts, signal, mode) {
  const info = await router.stat({ targetKey: parts.displayPath, displayPath: parts.displayPath }, signal);
  if (info === void 0) throw codedError(`remote entry does not exist: ${parts.displayPath}`, "FS_NOT_FOUND");
  if (info.type !== "file") return { editable: false, reason: "not-file", size: info.size, version: info.version };
  const readonly = readOnlyReason(mode);
  if (readonly !== void 0) return { editable: false, reason: readonly, size: info.size, version: info.version };
  const wanted = info.size <= PRELOAD_MAX_BYTES ? info.size : SAMPLE_BYTES;
  const raw = wanted === 0 ? Buffer.alloc(0) : Buffer.from(await router.readByteRange({ targetKey: parts.displayPath, displayPath: parts.displayPath }, { offset: 0, length: wanted }, signal));
  const shape = probeShape(raw, info.size);
  if (shape.editable !== true || wanted !== info.size) return { ...shape, version: info.version };
  return { ...shape, version: info.version, preload: preloadOf(raw, info.size, info.version, parts.displayPath) };
}
async function probeLocal(target, mode) {
  const info = await stat(target).catch((error) => {
    if (error?.code === "ENOENT") throw codedError(`entry does not exist: ${target}`, "FS_NOT_FOUND");
    throw error;
  });
  if (!info.isFile()) return { editable: false, reason: "not-file", size: info.size, version: localVersionOf(info) };
  const readonly = readOnlyReason(mode);
  if (readonly !== void 0) return { editable: false, reason: readonly, size: info.size, version: localVersionOf(info) };
  const wanted = Math.min(info.size, info.size <= PRELOAD_MAX_BYTES ? info.size : SAMPLE_BYTES);
  const buffer = Buffer.allocUnsafe(wanted);
  let filled = 0;
  if (wanted > 0) {
    const handle = await open(target, "r");
    try {
      while (filled < wanted) {
        const { bytesRead } = await handle.read(buffer, filled, wanted - filled, filled);
        if (bytesRead === 0) break;
        filled += bytesRead;
      }
    } finally {
      await handle.close().catch(() => {
      });
    }
  }
  const version = localVersionOf(info);
  const shape = probeShape(buffer.subarray(0, filled), info.size);
  if (shape.editable !== true || wanted !== info.size) return { ...shape, version };
  return { ...shape, version, preload: preloadOf(buffer.subarray(0, filled), info.size, version, target) };
}
function preloadOf(raw, size, version, displayPath) {
  try {
    const read = describeRead(raw, false, size, version, displayPath);
    return {
      text: read.text,
      eol: read.eol,
      encoding: read.encoding,
      bom: read.bom,
      revision: read.revision,
      version,
      size
    };
  } catch {
    return void 0;
  }
}
function readOnlyReason(mode) {
  return writeModeDenialReason(mode);
}
function probeShape(raw, size) {
  const format = fileFormatOf(raw, { truncated: raw.length < size });
  if (format.reason !== void 0) return { editable: false, reason: format.reason, size };
  if (size > EDIT_MAX_BYTES) {
    return { editable: false, reason: "too-large", paged: true, encoding: format.encoding, size };
  }
  if (!isWritableEncoding(format.encoding)) {
    return { editable: false, reason: "not-encodable", encoding: format.encoding, size };
  }
  return { editable: true, reason: null, encoding: format.encoding, size };
}
function notTextError(displayPath, format) {
  const what = format.reason === "binary" ? `binary file (a NUL byte in the first ${SAMPLE_BYTES} bytes)` : "neither UTF-8 nor GB18030 text";
  return codedError(`cannot read "${displayPath}": ${what}`, "FS_NOT_TEXT");
}
async function pageOutcome({ describe, statOnce, readRange, offset, encoding, eol }) {
  const info = await statOnce();
  const size = info.size;
  let at = Number.isInteger(offset) ? offset : 0;
  at = Math.max(0, Math.min(at, size));
  let known = encoding;
  let endings = eol;
  if (known === void 0 || endings === void 0) {
    const head = await readRange(0, Math.min(SAMPLE_BYTES, size));
    const format = fileFormatOf(head, { truncated: size > SAMPLE_BYTES });
    if (format.reason !== void 0) throw notTextError(describe, format);
    if (known === void 0) known = format.encoding;
    if (endings === void 0) endings = detectLineEndings(decodeTruncated(head, format.encoding));
  }
  if ((known === "utf16le" || known === "utf16be") && at % 2 !== 0) at -= 1;
  const wanted = Math.min(PAGE_BYTES, Math.max(0, size - at));
  const raw = wanted > 0 ? await readRange(at, wanted) : Buffer.alloc(0);
  const page = decodePage(raw, known, { first: at === 0 });
  const nextOffset = at + page.consumed;
  return {
    paged: true,
    text: normalizeLineEndings(page.text),
    encoding: known,
    eol: endings,
    offset: at,
    nextOffset,
    pageBytes: PAGE_BYTES,
    // `partial` rather than `truncated`: this page is part of a file the caller
    // can page through, not a head that was all we were willing to send.
    partial: nextOffset < size,
    revision: null,
    version: info.version,
    size
  };
}
function remoteSpellingOf(target, owner, roots) {
  const spelling = unfoldRemoteSpelling(target);
  if (isRemotePath(spelling)) return spelling;
  if (typeof spelling !== "string" || !spelling.startsWith("/")) return spelling;
  const normalized = normalizeRemotePath(spelling);
  const own = remoteRootOf(owner);
  if (own !== void 0 && isRemotePathUnder(own.remotePath, normalized)) {
    return formatRemotePath(own.alias, normalized);
  }
  const aliases = /* @__PURE__ */ new Set();
  for (const root of roots ?? []) {
    const candidate = unfoldRemoteSpelling(root);
    if (!isRemotePath(candidate)) continue;
    let parts;
    try {
      parts = parseRemotePath(candidate);
    } catch {
      continue;
    }
    if (parts === void 0) continue;
    if (isRemotePathUnder(parts.remotePath, normalized)) aliases.add(parts.alias);
  }
  if (aliases.size !== 1) return target;
  const [alias] = aliases;
  return formatRemotePath(alias, normalized);
}
function remoteRootOf(owner) {
  const root = owner?.policy?.workspaceRoot ?? (typeof owner?.session?.header?.cwd === "string" ? owner.session.header.cwd : void 0);
  const spelling = unfoldRemoteSpelling(root);
  if (typeof spelling !== "string" || !isRemotePath(spelling)) return void 0;
  try {
    return parseRemotePath(spelling);
  } catch {
    return void 0;
  }
}
async function contextFor(ctx, router, body, verb, target) {
  const owner = verb === "read" ? assertReadable(ctx, body, target) : assertMutationAllowed(ctx, body, target, verb);
  const resolved = remoteSpellingOf(target, owner, router?.roots);
  if (isRemotePath(resolved)) {
    const parts = requireRemoteParts(resolved);
    assertRemoteTextFence(router, parts);
    if (verb === "read") await assertRemoteReadRealpath(router, parts);
    return { owner, target: resolved, parts, remote: true };
  }
  const local = requireLocalTarget(resolved);
  const root = localRootOf(owner);
  if (!isWithinLocalRoot(root, local)) {
    throw codedError(`cannot ${verb} "${local}": outside the session workspace ${root}`, "FS_OUTSIDE_WORKSPACE");
  }
  if (verb === "read") {
    const read = await resolveLocalRead(ctx, { sessionId: owner.session?.id, path: local });
    return { owner, root, local: read.absolute, remote: false };
  }
  await assertLocalWriteFence(root, local);
  return { owner, root, local, remote: false };
}
async function assertLocalWriteFence(root, target) {
  const realRoot = await realpath(root);
  await assertLocalParentInside(realRoot, target);
  const info = await lstat(target).catch(() => void 0);
  if (info === void 0) return;
  if (info.isSymbolicLink()) {
    const realTarget2 = await realpath(target);
    if (!isWithinLocalRoot(realRoot, realTarget2)) {
      throw codedError(`cannot write "${target}": the resolved path is outside ${root}`, "FS_OUTSIDE_WORKSPACE");
    }
    return;
  }
  if (!info.isFile()) throw codedError(`cannot write "${target}": not a regular file`, "FS_NOT_REGULAR_FILE");
  const realTarget = await realpath(target);
  if (!isWithinLocalRoot(realRoot, realTarget)) {
    throw codedError(`cannot write "${target}": the resolved path is outside ${root}`, "FS_OUTSIDE_WORKSPACE");
  }
}
async function publishLocal(target, buffer, mode) {
  const staging = join(dirname(target), `.${basename(target)}.dsh-tmp-${randomBytes(6).toString("hex")}`);
  try {
    await writeFile(staging, buffer, mode === void 0 ? void 0 : { mode });
    await rename(staging, target);
  } catch (error) {
    await unlink(staging).catch(() => {
    });
    throw error;
  }
}
async function saveText({ engine, router, ctx, body, verb, build, noteWrite }) {
  const target = typeof body?.path === "string" ? body.path : "";
  if (target === "") throw codedError("path is required", "FS_INVALID");
  const expected = requireExpected(body);
  const eolPolicy = requireEol(body?.eol);
  const bomFlag = requireBomFlag(body?.bom);
  const context = await contextFor(ctx, router, body, verb, target);
  const signal = void 0;
  if (typeof body?.text === "string" && Buffer.byteLength(body.text, "utf8") > EDIT_MAX_BYTES) {
    throw tooLarge(target, Buffer.byteLength(body.text, "utf8"));
  }
  const current = context.remote ? await readRemoteRaw(router, context.parts, EDIT_MAX_BYTES + 1, signal) : await readLocalRaw(context.local, EDIT_MAX_BYTES + 1);
  if (current.truncated) throw tooLarge(target, current.size);
  if (current.version !== expected.version) {
    const revision2 = current.truncated ? null : digestOf(current.raw);
    throw staleError({ version: current.version, revision: revision2 });
  }
  const currentRevision = digestOf(current.raw);
  if (currentRevision !== expected.revision) {
    throw staleError({ version: current.version, revision: currentRevision });
  }
  const described = describeRead(current.raw, false, current.size, current.version, target);
  const nextText = build(described.text);
  const eol = eolPolicy === "auto" ? described.eol : eolPolicy;
  const bom = bomFlag === void 0 ? described.bom : bomFlag;
  const buffer = encodeText(nextText, eol, bom, described.encoding);
  if (buffer.length > EDIT_MAX_BYTES) throw tooLarge(target, buffer.length);
  if (context.remote) {
    if (described.encoding === "utf8") {
      await router.writeText(
        { targetKey: context.parts.displayPath, displayPath: context.parts.displayPath },
        buffer.toString("utf8"),
        { kind: "replaceIfVersion", version: current.version },
        signal,
        context.owner.policy
      );
    } else {
      await router.writeTextBytes(
        { targetKey: context.parts.displayPath, displayPath: context.parts.displayPath },
        buffer,
        { kind: "replaceIfVersion", version: current.version },
        signal,
        context.owner.policy
      );
    }
  } else {
    await assertLocalWriteFence(context.root, context.local);
    const info = await stat(context.local).catch(() => void 0);
    await publishLocal(context.local, buffer, info?.mode);
  }
  if (context.remote) noteWrite?.(context.parts?.alias, context.target);
  const after = context.remote ? await readRemoteRaw(router, context.parts, EDIT_MAX_BYTES + 1, signal) : await readLocalRaw(context.local, EDIT_MAX_BYTES + 1);
  if (after.truncated) throw tooLarge(target, after.size);
  const revision = digestOf(after.raw);
  auditWrite(engine, context, target, buffer.length, `saved ${buffer.length} bytes`);
  return { path: context.remote ? context.target : target, version: after.version, revision, bytes: buffer.length, eol, bom };
}
function auditWrite(engine, context, target, bytes, outcome) {
  const alias = context.remote ? context.parts.alias : "local";
  try {
    engine?.diagnostics?.record?.(KINDS.write, `${outcome} to ${target}`, { alias });
  } catch {
  }
}
function auditRefusal(engine, body, error) {
  const target = typeof body?.path === "string" ? body.path : "(no path)";
  const reason = error instanceof Error ? error.message : String(error);
  try {
    engine?.diagnostics?.record?.(KINDS.write, `refused to save ${target}: ${reason}`, {});
  } catch {
  }
}
const PAGE_ENCODINGS = /* @__PURE__ */ new Set(["utf8", "utf16le", "utf16be", "gb18030"]);
function textRoutes({ engine, router, ctx, guard, noteWrite }) {
  const readLimitOf = (url) => {
    const raw = queryParam(url, "maxBytes");
    if (raw === void 0 || raw === "") return EDIT_MAX_BYTES;
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed <= 0) return void 0;
    return Math.min(parsed, EDIT_MAX_BYTES);
  };
  const pageOffsetOf = (url) => {
    const raw = queryParam(url, "offset");
    if (raw === void 0 || raw === "") return void 0;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
  };
  const pageEncodingOf = (url) => {
    const raw = trimmedParam(url, "encoding");
    if (raw === "") return void 0;
    return PAGE_ENCODINGS.has(raw) ? raw : null;
  };
  const pageEolOf = (url) => {
    const raw = trimmedParam(url, "eol");
    if (raw === "") return void 0;
    return raw === "LF" || raw === "CRLF" ? raw : null;
  };
  return [
    // ---- read one text file (with the tokens a save will need)
    {
      kind: "exact",
      path: ROUTES.readText,
      handler: async (req, res) => {
        if (!guard(req, res, "GET")) return;
        const url = new URL(req.url ?? "/", "http://localhost");
        const target = trimmedParam(url, "path");
        const limit = readLimitOf(url);
        if (target === "") {
          writeJson(res, 400, { error: "path query parameter is required" });
          return;
        }
        if (limit === void 0) {
          writeJson(res, 400, { error: `maxBytes must be a positive integer, at most ${EDIT_MAX_BYTES}` });
          return;
        }
        const selector = { sessionId: trimmedParam(url, "sessionId") || void 0, root: trimmedParam(url, "root") || void 0 };
        const probing = trimmedParam(url, "probe") === "1";
        const sniffing = trimmedParam(url, "sniff") === "1";
        const offset = pageOffsetOf(url);
        if (offset === null) {
          writeJson(res, 400, { error: "offset must be a non-negative integer" });
          return;
        }
        const encoding = pageEncodingOf(url);
        if (encoding === null) {
          writeJson(res, 400, { error: `encoding must be one of ${[...PAGE_ENCODINGS].join(", ")}` });
          return;
        }
        const eol = pageEolOf(url);
        if (eol === null) {
          writeJson(res, 400, { error: "eol must be LF or CRLF" });
          return;
        }
        try {
          const context = await contextFor(ctx, router, selector, "read", target);
          const resolvedPath = context.remote ? context.target : target;
          if (sniffing) {
            const head = context.remote ? (await readRemoteRange(router, context.parts, 0, SNIFF_BYTES, void 0)).raw : (await readLocalRange(context.local, 0, SNIFF_BYTES)).raw;
            const verdict = sniffTextBytes(head);
            writeJson(res, 200, {
              ok: true,
              path: resolvedPath,
              kind: verdict.kind,
              encoding: verdict.encoding,
              head: verdict.kind === "binary" ? head.toString("base64") : void 0,
              bytes: head.length
            });
            return;
          }
          if (probing) {
            const probe = context.remote ? await probeRemote(router, context.parts, void 0, context.owner.mode) : await probeLocal(context.local, context.owner.mode);
            writeJson(res, 200, { ok: true, path: resolvedPath, probe: true, ...probe, maxBytes: EDIT_MAX_BYTES });
            return;
          }
          if (offset !== void 0) {
            const outcome = await pageOutcome({
              describe: resolvedPath,
              statOnce: async () => context.remote ? remoteStatOf(router, context.parts, void 0) : localStatOf(context.local),
              readRange: async (at, length) => context.remote ? (await readRemoteRange(router, context.parts, at, length, void 0)).raw : (await readLocalRange(context.local, at, length)).raw,
              offset,
              encoding,
              eol
            });
            writeJson(res, 200, { ok: true, path: resolvedPath, ...outcome, maxBytes: EDIT_MAX_BYTES });
            return;
          }
          const current = context.remote ? await readRemoteRaw(router, context.parts, limit, void 0) : await readLocalRaw(context.local, limit);
          const described = describeRead(current.raw, current.truncated, current.size, current.version, resolvedPath);
          writeJson(res, 200, { ok: true, path: resolvedPath, ...described, maxBytes: EDIT_MAX_BYTES });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            code: error?.code,
            ...hostKeyMismatchFields(error),
            ...hostKeyUnpinnedFields(error)
          });
        }
      }
    },
    // ---- save the whole buffer
    {
      kind: "exact",
      path: ROUTES.writeText,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        try {
          if (typeof body?.text !== "string") throw codedError("text must be a string", "FS_INVALID");
          const outcome = await saveText({ engine, router, ctx, body, verb: "write", build: () => body.text, noteWrite });
          writeJson(res, 200, { ok: true, ...outcome });
        } catch (error) {
          auditRefusal(engine, body, error);
          writeStaleOrError(res, error);
        }
      }
    },
    // ---- replace one literal occurrence inside the file
    //
    // No UI drives this yet; it exists because the `edit` tool's semantics are
    // the ones a "replace this line" affordance would need, and expressing them
    // once here keeps a future caller from re-deriving them in the browser.
    {
      kind: "exact",
      path: ROUTES.editText,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        try {
          const edit = body?.edit;
          if (edit === null || typeof edit !== "object" || Array.isArray(edit)) {
            throw codedError("edit must be an object with oldText and newText", "FS_INVALID");
          }
          if (typeof edit.oldText !== "string" || edit.oldText === "") {
            throw codedError("edit.oldText must be a non-empty string", "FS_INVALID");
          }
          if (typeof edit.newText !== "string") throw codedError("edit.newText must be a string", "FS_INVALID");
          if (edit.replaceAll !== void 0 && edit.replaceAll !== null && typeof edit.replaceAll !== "boolean") {
            throw codedError("edit.replaceAll must be a boolean", "FS_INVALID");
          }
          const outcome = await saveText({
            engine,
            router,
            ctx,
            body,
            verb: "edit",
            build: (current) => applyLiteralEdit(current, edit.oldText, edit.newText, edit.replaceAll === true, String(body?.path ?? "")).content,
            noteWrite
          });
          writeJson(res, 200, { ok: true, ...outcome });
        } catch (error) {
          auditRefusal(engine, body, error);
          writeStaleOrError(res, error);
        }
      }
    }
  ];
}
function writeStaleOrError(res, error) {
  if (error?.code === "FS_STALE_VERSION") {
    writeJson(res, 409, {
      ok: false,
      error: "stale",
      code: "FS_STALE_VERSION",
      current: error.current ?? null
    });
    return;
  }
  writeJson(res, statusForActionError(error, 500), {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    code: error?.code,
    ...hostKeyMismatchFields(error),
    ...hostKeyUnpinnedFields(error),
    ...typeof error?.readOnlyReason === "string" ? { readOnlyReason: error.readOnlyReason } : {}
  });
}
export {
  EDIT_MAX_BYTES,
  PRELOAD_MAX_BYTES,
  textRoutes
};
