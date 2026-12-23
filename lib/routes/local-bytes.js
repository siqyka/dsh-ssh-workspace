import { lstat, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { isWithinLocalRoot } from "../transfer/transfer-rules.js";
import { codedError } from "./kit.js";
import { localRootOf, mutationContextOf, requireLocalTarget } from "./entries.js";
async function resolveLocalRead(ctx, request) {
  const owner = mutationContextOf(ctx, { sessionId: request.sessionId, path: request.path });
  if (owner.session === void 0) {
    throw codedError("cannot read a local file without the session that owns it", "FS_PERMISSION_DENIED");
  }
  const root = localRootOf(owner);
  const target = isAbsolute(request.path) ? request.path : resolve(root, request.path);
  const local = requireLocalTarget(target);
  if (!isWithinLocalRoot(root, local)) {
    throw codedError(`cannot read "${local}": outside the session workspace ${root}`, "FS_OUTSIDE_WORKSPACE");
  }
  const absolute = await realpath(local);
  if (!isWithinLocalRoot(root, absolute)) {
    throw codedError(`cannot read "${local}": it resolves outside ${root}`, "FS_OUTSIDE_WORKSPACE");
  }
  const info = await stat(absolute);
  if (typeof info.isDirectory === "function" && info.isDirectory()) {
    throw codedError(`not a file: ${local}`, "FS_NOT_REGULAR_FILE");
  }
  return { absolute, size: info.size };
}
async function resolveLocalSource(ctx, request) {
  const owner = mutationContextOf(ctx, { sessionId: request.sessionId, root: request.root, path: request.path });
  if (owner.session === void 0) {
    throw codedError("cannot transfer a local path without the session that owns it", "FS_PERMISSION_DENIED");
  }
  const root = localRootOf(owner);
  const target = isAbsolute(request.path) ? request.path : resolve(root, request.path);
  const local = requireLocalTarget(target);
  if (!isWithinLocalRoot(root, local)) {
    throw codedError(`cannot transfer "${local}": outside the session workspace ${root}`, "FS_OUTSIDE_WORKSPACE");
  }
  const absolute = await realpath(local);
  if (!isWithinLocalRoot(root, absolute)) {
    throw codedError(`cannot transfer "${local}": it resolves outside ${root}`, "FS_OUTSIDE_WORKSPACE");
  }
  const info = await stat(absolute);
  const isDirectory = typeof info.isDirectory === "function" && info.isDirectory();
  if (!info.isFile() && !(request.allowDirectory === true && isDirectory)) {
    throw codedError(`cannot transfer "${local}": not a regular ${request.allowDirectory === true ? "file or directory" : "file"}`, "FS_NOT_REGULAR_FILE");
  }
  return { absolute, size: info.size, isDirectory };
}
async function resolveLocalDestination(ctx, request) {
  const owner = mutationContextOf(ctx, { sessionId: request.sessionId, root: request.root, path: request.path });
  if (owner.session === void 0) {
    throw codedError("cannot transfer to a local path without the session that owns it", "FS_PERMISSION_DENIED");
  }
  const root = localRootOf(owner);
  const target = isAbsolute(request.path) ? request.path : resolve(root, request.path);
  const local = requireLocalTarget(target);
  if (!isWithinLocalRoot(root, local)) {
    throw codedError(`cannot transfer "${local}": outside the session workspace ${root}`, "FS_OUTSIDE_WORKSPACE");
  }
  const realRoot = await realpath(root);
  const realParent = await realpath(dirname(local));
  if (!isWithinLocalRoot(realRoot, realParent)) {
    throw codedError(`cannot transfer "${local}": its directory resolves outside ${root}`, "FS_OUTSIDE_WORKSPACE");
  }
  const existing = await lstat(local).catch(() => void 0);
  if (existing?.isSymbolicLink?.() === true) {
    const realTarget = await realpath(local);
    if (!isWithinLocalRoot(realRoot, realTarget)) {
      throw codedError(`cannot transfer "${local}": it resolves outside ${root}`, "FS_OUTSIDE_WORKSPACE");
    }
  }
  return { absolute: local };
}
export {
  resolveLocalDestination,
  resolveLocalRead,
  resolveLocalSource
};
