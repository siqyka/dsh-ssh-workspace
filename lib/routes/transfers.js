import { existsSync } from "node:fs";
import { join } from "node:path";
import { formatRemotePath, normalizeRemotePath, sftpReaddir, sftpStatOrNull } from "../fs/remote-fs.js";
import { withOperationJournal } from "../engine/operation-journal.js";
import { DEFAULT_MAX_BYTES, archiveNameOf, downloadTree, downloadTreeAsArchive, oversizeMessage, transferFile, uploadTree } from "../transfer/transfer.js";
import { abortOnClientGone, codedError, hostKeyMismatchFields, hostKeyUnpinnedFields, readJsonBody, refuseJsonBody, statusForActionError, statusForDownloadError, trimmedParam, writeJson } from "./kit.js";
import { basenameOf, contentDispositionValue, openLocalRead, openRemoteRead, readLocalSlice, readRemoteSlice, readUploadText, writeRemoteFromRequest, writeUploadChunk, writeUploadText } from "./transfer-bytes.js";
import { isRemotePath } from "../core/protocol.js";
import { transferVerificationFields } from "../core/transfer-verification.js";
import { ROUTES } from "./routes.js";
import { MAX_RANGE_BYTES, SANDBOX_CSP, contentPolicyFor, parseByteRange } from "./byte-range.js";
import { resolveRemoteTarget } from "./remote-target.js";
import { resolveLocalDestination, resolveLocalRead, resolveLocalSource, resolveRemoteRead } from "./boundary.js";
function transferRoutes({ engine, router, guard, guardRaw, openUploadWindow, ctx, noteWrite }) {
  const PROBE_MAX_NAMES = 500;
  function probeNamesOf(body) {
    if (!Array.isArray(body?.names)) return { ok: false, error: "names must be an array" };
    const names = [];
    for (const raw of body.names) {
      if (typeof raw !== "string") return { ok: false, error: "names must be strings" };
      const name = raw.trim();
      if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
        return { ok: false, error: `names must be single path segments: ${JSON.stringify(raw)}` };
      }
      names.push(name);
    }
    if (names.length > PROBE_MAX_NAMES) {
      return { ok: false, error: `names is capped at ${PROBE_MAX_NAMES}` };
    }
    return { ok: true, names };
  }
  async function openByteSource(url, req) {
    const rawAlias = trimmedParam(url, "alias");
    const rawPath = trimmedParam(url, "path");
    const sessionId = trimmedParam(url, "sessionId");
    if (rawPath === "") throw codedError("path is required", "FS_INVALID");
    if (!isRemotePath(rawPath) && rawAlias === "") {
      const { absolute, size } = await resolveLocalRead(ctx, { sessionId, path: rawPath });
      const handle2 = openLocalRead(absolute, size);
      return {
        size,
        chunks: handle2.chunks,
        close: handle2.close,
        namePath: rawPath,
        readSlice: (offset, length) => readLocalSlice(absolute, { offset, length })
      };
    }
    const target = resolveRemoteTarget(rawAlias, rawPath);
    if (target === void 0) throw codedError("alias and path are required", "FS_INVALID");
    const timeouts = transferTimeoutsFromQuery(url);
    const handle = await openRemoteRead(engine, target.alias, target.remotePath, router, timeouts);
    return {
      size: handle.size,
      chunks: handle.chunks,
      close: handle.close,
      namePath: target.remotePath,
      readSlice: (offset, length) => readRemoteSlice(engine, target.alias, target.remotePath, { offset, length }, router, timeouts)
    };
  }
  return [
    // ---- move a file between this machine and a host
    {
      kind: "exact",
      path: ROUTES.transfer,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const alias = typeof body?.alias === "string" ? body.alias.trim() : "";
        const direction = body?.direction === "download" ? "download" : body?.direction === "upload" ? "upload" : "";
        let localPath = typeof body?.localPath === "string" ? body.localPath.trim() : "";
        const remotePath = typeof body?.remotePath === "string" ? body.remotePath.trim() : "";
        const sessionId = typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
        const root = typeof body?.root === "string" ? body.root.trim() : "";
        if (alias === "") {
          writeJson(res, 400, { error: "alias is required" });
          return;
        }
        if (direction === "") {
          writeJson(res, 400, { error: "direction must be upload or download" });
          return;
        }
        if (localPath === "") {
          writeJson(res, 400, { error: "localPath is required" });
          return;
        }
        if (remotePath === "") {
          writeJson(res, 400, { error: "remotePath is required" });
          return;
        }
        try {
          router.assertEnabled(alias, remotePath);
          const timeouts = transferTimeoutsFromBody(body);
          const recursive = body?.recursive === true;
          localPath = direction === "upload" ? (await resolveLocalSource(ctx, { sessionId, root, path: localPath, allowDirectory: recursive })).absolute : (await resolveLocalDestination(ctx, { sessionId, root, path: localPath })).absolute;
          const signal = abortOnClientGone(res);
          if (recursive && direction === "download") {
            const result2 = await withOperationJournal(engine, { kind: "transfer-tree", target: remotePath, detail: direction }, () => downloadTree(engine, {
              alias,
              localPath,
              remotePath,
              signal,
              onConflict: body?.onConflict,
              ...timeouts
            }));
            writeJson(res, 200, {
              ok: true,
              bytes: result2.bytes,
              files: result2.files,
              ...result2.skipped === 0 ? {} : { skippedFiles: result2.skipped },
              ...result2.excluded === 0 ? {} : { excludedPaths: result2.excluded },
              ...result2.links.length === 0 ? {} : { skippedLinks: result2.links },
              // The browser shows the same verdict on a downloaded tree as on
              // a single file; a packed comparison's mode token is flattened
              // into a real reason before it reaches the page.
              ...transferVerificationFields(result2)
            });
            return;
          }
          const result = await withOperationJournal(engine, {
            kind: recursive ? "transfer-tree" : "transfer",
            target: remotePath,
            detail: direction
          }, () => recursive && direction === "upload" ? uploadTree(engine, { alias, localPath, remotePath, roots: router.roots, onConflict: body?.onConflict, ...timeouts }) : transferFile(engine, {
            alias,
            direction,
            localPath,
            remotePath,
            roots: router.roots,
            signal,
            onConflict: body?.onConflict,
            verify: body?.verify === true,
            resume: body?.resume === true,
            ...timeouts
          }));
          writeJson(res, 200, {
            ok: true,
            bytes: result.bytes,
            ...result.files !== void 0 ? { files: result.files } : {},
            ...result.skipped === void 0 ? {} : { skipped: result.skipped },
            ...result.path === void 0 ? {} : { path: result.path },
            ...result.note === void 0 ? {} : { note: result.note },
            ...result.verified === void 0 ? {} : { verified: result.verified },
            ...result.verification === void 0 ? {} : { verification: result.verification }
          });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            ...hostKeyMismatchFields(error),
            ...hostKeyUnpinnedFields(error)
          });
        }
      }
    },
    // ---- which of a batch's names are already taken at the destination
    //
    // The read-only half of the "ask" transfer policy. The upload branch reads
    // the REMOTE directory once (SFTP readdir answers every name in one round
    // trip, where one stat per name would be N of them); the download branch
    // answers about a folder on THIS machine, fenced by the same
    // session-root rule the writing route applies. Both answer with the
    // request's own order, so the dialog can list the collisions as given.
    {
      kind: "exact",
      path: ROUTES.transferProbe,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const direction = body?.direction === "upload" ? "upload" : body?.direction === "download" ? "download" : "";
        if (direction === "") {
          writeJson(res, 400, { error: "direction must be upload or download" });
          return;
        }
        const dir = typeof body?.dir === "string" ? body.dir.trim() : "";
        if (dir === "") {
          writeJson(res, 400, { error: "dir is required" });
          return;
        }
        const names = probeNamesOf(body);
        if (!names.ok) {
          writeJson(res, 400, { error: names.error });
          return;
        }
        if (names.names.length === 0) {
          writeJson(res, 200, { ok: true, existing: [] });
          return;
        }
        try {
          let existing;
          if (direction === "upload") {
            const alias = typeof body?.alias === "string" ? body.alias.trim() : "";
            if (alias === "") {
              writeJson(res, 400, { error: "alias is required" });
              return;
            }
            if (!dir.startsWith("/")) {
              writeJson(res, 400, { error: `dir must be absolute: ${JSON.stringify(dir)}` });
              return;
            }
            router.assertEnabled(alias, dir);
            const remoteDir = normalizeRemotePath(dir);
            const taken = new Set(
              (await engine.withSftp(alias, async (sftp) => await sftpReaddir(sftp, remoteDir, formatRemotePath(alias, remoteDir)))).map((entry) => entry.filename)
            );
            existing = names.names.filter((name) => taken.has(name));
          } else {
            const sessionId = typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
            const root = typeof body?.root === "string" ? body.root.trim() : "";
            const { absolute } = await resolveLocalDestination(ctx, { sessionId, root, path: dir });
            existing = names.names.filter((name) => existsSync(join(absolute, name)));
          }
          writeJson(res, 200, { ok: true, existing });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            ...hostKeyMismatchFields(error),
            ...hostKeyUnpinnedFields(error)
          });
        }
      }
    },
    // ---- stream one remote file to the browser
    //
    // Separate from `transfer` on purpose: that route moves a file to a path on
    // THIS machine (a tool-shaped, JSON answer), while the browser needs the
    // bytes themselves. Streaming them out keeps a download from being decoded
    // into a JSON string, which would inflate it and cap it at the body limit.
    {
      kind: "exact",
      path: ROUTES.download,
      handler: async (req, res) => {
        if (!guardRaw(req, res, "GET")) return;
        const url = new URL(req.url ?? "/", "http://localhost");
        try {
          const { size, chunks, close, namePath, readSlice } = await openByteSource(url, req);
          const inline = trimmedParam(url, "inline") === "1";
          const declared = trimmedParam(url, "type");
          const policy = contentPolicyFor(namePath, declared, inline);
          const contentType = policy.contentType;
          const range = parseByteRange(req.headers?.range, size);
          if (range === "invalid") {
            await close();
            res.setHeader("content-range", `bytes */${size}`);
            writeJson(res, 416, { error: "unsatisfiable range" });
            return;
          }
          if (range !== null) {
            await close();
            const window = Math.min(MAX_RANGE_BYTES, range.end - range.start + 1);
            const slice = await readSlice(range.start, window);
            res.writeHead(206, {
              "content-type": contentType,
              "content-length": String(slice.buffer.length),
              "content-range": `bytes ${range.start}-${range.start + slice.buffer.length - 1}/${size}`,
              "accept-ranges": "bytes",
              "cache-control": "no-store",
              "content-disposition": contentDispositionValue(policy.disposition, basenameOf(namePath)),
              ...policy.active ? { "content-security-policy": SANDBOX_CSP } : {}
            });
            res.end(slice.buffer);
            return;
          }
          if (policy.disposition !== "inline" && size > DEFAULT_MAX_BYTES) {
            await close();
            writeJson(res, 413, { error: oversizeMessage("download", size) });
            return;
          }
          res.writeHead(200, {
            "content-type": contentType,
            "content-length": String(size),
            "accept-ranges": "bytes",
            "cache-control": "no-store",
            "content-disposition": contentDispositionValue(policy.disposition, basenameOf(namePath)),
            ...policy.active ? { "content-security-policy": SANDBOX_CSP } : {}
          });
          let cancelled = false;
          const onClose = () => {
            cancelled = true;
          };
          req.once?.("close", onClose);
          res.once?.("close", onClose);
          try {
            for await (const chunk of chunks) {
              if (cancelled) break;
              if (!res.write(chunk)) {
                await new Promise((resolve) => {
                  const done = () => {
                    res.off?.("drain", done);
                    resolve();
                  };
                  res.once("drain", done);
                  res.once("close", done);
                });
              }
            }
          } finally {
            req.off?.("close", onClose);
            res.off?.("close", onClose);
            await close();
          }
          res.end();
        } catch (error) {
          if (!res.headersSent) {
            writeJson(res, statusForDownloadError(error), {
              error: error instanceof Error ? error.message : String(error),
              ...hostKeyMismatchFields(error),
              ...hostKeyUnpinnedFields(error)
            });
            return;
          }
          res.end();
        }
      }
    },
    // ---- stream a whole remote DIRECTORY to the browser as one archive
    //
    // The panel's folder row used to say "downloading a whole directory is not
    // supported yet" while the agent's own tool could do it: the capability was
    // true of the model and false of the person clicking. A browser cannot be
    // handed a directory, so the shape that works is an archive — one file, one
    // download flow, produced as it is read rather than staged on disk first.
    //
    // ZIP is the default because it is what the downloading machine can open
    // without extra software; `?format=tar` asks for the tar stream instead.
    {
      kind: "exact",
      path: ROUTES.downloadTree,
      handler: async (req, res) => {
        if (!guardRaw(req, res, "GET")) return;
        const url = new URL(req.url ?? "/", "http://localhost");
        const target = resolveRemoteTarget(trimmedParam(url, "alias"), trimmedParam(url, "path"));
        if (target === void 0) {
          writeJson(res, 400, { error: "alias and path are required" });
          return;
        }
        const { alias, remotePath } = target;
        const exclude = url.searchParams.getAll("exclude").flatMap((value) => value.split(","));
        const format = url.searchParams.get("format") === "tar" ? "tar" : "zip";
        try {
          router?.assertEnabled?.(alias, remotePath);
          const kind = await engine.withSftp(alias, async (sftp) => {
            await resolveRemoteRead(sftp, alias, remotePath, router?.roots);
            const info = await sftpStatOrNull(sftp, remotePath);
            if (info === null) throw codedError(`remote path does not exist: ${remotePath}`, "FS_NOT_FOUND");
            return typeof info.isDirectory === "function" && info.isDirectory() ? "directory" : "file";
          }, { kind: "read" });
          if (kind !== "directory") {
            writeJson(res, 400, { error: `not a directory: ${remotePath} — use /download for a single file` });
            return;
          }
          const archive = await downloadTreeAsArchive(engine, { alias, remotePath, exclude, format });
          res.writeHead(200, {
            "content-type": archive.format === "tar" ? "application/x-tar" : "application/zip",
            // No `content-length`: the archive is streamed as the tree is read,
            // so its size is unknown until the last entry. Chunked is the honest
            // answer, and the browser's progress is then "indeterminate" — which
            // the client states instead of drawing a fake percentage.
            "content-disposition": contentDispositionValue("attachment", archiveNameOf(remotePath, archive.format)),
            "cache-control": "no-store"
          });
          let cancelled = false;
          const onClose = () => {
            cancelled = true;
          };
          req.once?.("close", onClose);
          res.once?.("close", onClose);
          try {
            for await (const chunk of archive.stream) {
              if (cancelled) break;
              if (!res.write(chunk)) {
                await new Promise((resolve) => {
                  const done = () => {
                    res.off?.("drain", done);
                    res.off?.("close", done);
                    resolve();
                  };
                  res.once("drain", done);
                  res.once("close", done);
                });
              }
            }
          } finally {
            req.off?.("close", onClose);
            res.off?.("close", onClose);
          }
          res.end();
        } catch (error) {
          if (!res.headersSent) {
            writeJson(res, statusForDownloadError(error), {
              error: error instanceof Error ? error.message : String(error),
              ...hostKeyMismatchFields(error),
              ...hostKeyUnpinnedFields(error)
            });
            return;
          }
          res.destroy?.(error instanceof Error ? error : new Error(String(error)));
        }
      }
    },
    // ---- receive one CHUNK of a file, as JSON
    //
    // The desktop shell serves this plugin's pages from `dsh-app://app/`, and a
    // request whose body is a `File`/`Blob` never reaches a handler there: the
    // network service fails the load with `net::ERR_UNEXPECTED` — the message
    // the panel showed as `上传失败: 请求在 0 秒后中断` — before any handler runs,
    // which is why the failure looks instantaneous and why the server logged
    // nothing. A JSON body is the transport every other action in this plugin
    // already uses and it demonstrably survives that scheme, so the same bytes
    // travel base64-encoded, a bounded chunk per request.
    //
    // Deliberately STATELESS: the client names its own upload (`uploadId`) and
    // the staging path is derived from it, so a chunk may arrive on any
    // connection without a server-side table — the pool is free to hand each
    // request a different SFTP channel.
    {
      kind: "exact",
      path: ROUTES.uploadChunk,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        const alias = typeof body?.alias === "string" ? body.alias.trim() : "";
        const dir = typeof body?.path === "string" ? body.path.trim() : "";
        const name = typeof body?.name === "string" ? body.name.trim() : "";
        const uploadId = typeof body?.uploadId === "string" ? body.uploadId.trim() : "";
        const offset = body?.offset;
        const data = typeof body?.data === "string" ? body.data : "";
        const probe = body?.probe === true;
        const identity = typeof body?.identity === "string" ? body.identity.trim() : "";
        const totalBytes = body?.totalBytes;
        const sha256 = typeof body?.sha256 === "string" ? body.sha256.trim().toLowerCase() : "";
        if (alias === "" || dir === "" || name === "") {
          writeJson(res, 400, { error: "alias, path and name are required" });
          return;
        }
        if (name.includes("/") || name.includes("\\") || name === "." || name === "..") {
          writeJson(res, 400, { error: "name must be a single path segment" });
          return;
        }
        if (!/^[0-9a-f]{16,48}$/u.test(uploadId)) {
          writeJson(res, 400, { error: "uploadId must be 16-48 hexadecimal characters" });
          return;
        }
        if (identity !== "" && (identity.length > 160 || !/^[0-9A-Za-z:._-]+$/u.test(identity))) {
          writeJson(res, 400, { error: "identity must be a short source identity string" });
          return;
        }
        if (sha256 !== "" && !/^[0-9a-f]{64}$/u.test(sha256)) {
          writeJson(res, 400, { error: "sha256 must be 64 hexadecimal characters" });
          return;
        }
        if (probe) {
          if (!Number.isInteger(totalBytes) || totalBytes < 0 || totalBytes > DEFAULT_MAX_BYTES) {
            writeJson(res, 400, { error: "probe requires totalBytes within the size limit" });
            return;
          }
        } else {
          if (!Number.isInteger(offset) || offset < 0 || offset > DEFAULT_MAX_BYTES) {
            writeJson(res, 400, { error: "offset must be a non-negative integer within the size limit" });
            return;
          }
          if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(data)) {
            writeJson(res, 400, { error: "data must be base64" });
            return;
          }
        }
        const bytes = data === "" ? Buffer.alloc(0) : Buffer.from(data, "base64");
        const remotePath = dir === "/" ? `/${name}` : `${dir.replace(/\/+$/u, "")}/${name}`;
        try {
          const result = await writeUploadChunk(engine, router, {
            alias,
            remotePath,
            uploadId,
            offset: probe ? 0 : offset,
            bytes,
            final: body?.final === true,
            abort: body?.abort === true,
            probe,
            identity,
            totalBytes: Number.isInteger(totalBytes) ? totalBytes : void 0,
            sha256,
            verify: body?.verify === true,
            onConflict: body?.onConflict
          });
          if (result?.published === true && typeof result?.remotePath === "string") noteWrite?.(alias, result.remotePath);
          writeJson(res, 200, { ok: true, ...result });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            ...hostKeyMismatchFields(error),
            ...hostKeyUnpinnedFields(error)
          });
        }
      }
    },
    // ---- receive one file from the browser and write it to the host
    //
    // The browser posts the raw bytes as the request body (application/
    // octet-stream) rather than multipart: one file per request keeps the
    // streaming simple and avoids a multipart parser in the bundler-loaded
    // client. `path` names the remote directory, `name` the file inside it.
    {
      kind: "exact",
      path: ROUTES.upload,
      handler: async (req, res) => {
        if (!guardRaw(req, res, "POST")) return;
        const url = new URL(req.url ?? "/", "http://localhost");
        const alias = trimmedParam(url, "alias");
        const dir = trimmedParam(url, "path");
        const name = trimmedParam(url, "name");
        if (alias === "" || dir === "" || name === "") {
          writeJson(res, 400, { error: "alias, path and name are required" });
          return;
        }
        if (name.includes("/") || name.includes("\\") || name === "." || name === "..") {
          writeJson(res, 400, { error: "name must be a single path segment" });
          return;
        }
        const remotePath = dir === "/" ? `/${name}` : `${dir.replace(/\/+$/u, "")}/${name}`;
        const releaseWindow = openUploadWindow(res);
        try {
          const written = await writeRemoteFromRequest(engine, alias, remotePath, req, router, transferTimeoutsFromQuery(url));
          noteWrite?.(alias, remotePath);
          writeJson(res, 200, { ok: true, bytes: written, remotePath });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            ...hostKeyMismatchFields(error),
            ...hostKeyUnpinnedFields(error)
          });
        } finally {
          releaseWindow();
        }
      }
    }
  ];
}
function transferTimeoutsFromQuery(url) {
  const timeouts = {};
  const stall = url.searchParams.get("stallTimeoutMs");
  if (stall !== null && stall !== "") timeouts.stallTimeoutMs = stall;
  const total = url.searchParams.get("timeoutMs");
  if (total !== null && total !== "") timeouts.timeoutMs = total;
  return timeouts;
}
function transferTimeoutsFromBody(body) {
  const timeouts = {};
  if (body?.stallTimeoutMs !== void 0) timeouts.stallTimeoutMs = body.stallTimeoutMs;
  if (body?.timeoutMs !== void 0) timeouts.timeoutMs = body.timeoutMs;
  return timeouts;
}
export {
  transferRoutes
};
