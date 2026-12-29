import { lstat, mkdir, open, realpath, rename, rm, stat, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve as resolveLocal } from "node:path";
import { formatRemotePath, isRemotePath, normalizeRemotePath, parseRemotePath, remoteDirname, unfoldRemoteSpelling } from "../core/protocol.js";
import { isWithinLocalRoot, mutationNameRefusal, renameTargetPath, rootMutationRefusal } from "../transfer/transfer-rules.js";
import { readGitHistory } from "../engine/git-history.js";
import { readGitStatus } from "../engine/git-status.js";
import { sessionPolicyOf, writeModeDenialReason, writeModeRefusal } from "../core/mode-gate.js";
import { withOperationJournal } from "../engine/operation-journal.js";
import { KINDS } from "../core/diagnostics.js";
import { shellQuote } from "../core/shared.js";
import {
  assertWithinRemoteRoots,
  compareEntries,
  isWithinRemoteRoots,
  sftpLstatOrNull,
  sftpMkdirStrict,
  sftpReaddir,
  sftpRealpathStrict,
  sftpRenameStrict,
  sftpStatOrNull,
  writeFenceRoots
} from "../fs/remote-fs.js";
import { withSftpTimeout } from "../fs/sftp-timeout.js";
import { codedError, hostKeyMismatchFields, hostKeyUnpinnedFields, queryParam, readJsonBody, refuseJsonBody, statusForActionError, trimmedParam, writeJson } from "./kit.js";
import { ROUTES } from "./routes.js";
function mutationFailure(error) {
  const body = {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    code: error?.code,
    ...hostKeyMismatchFields(error),
    ...hostKeyUnpinnedFields(error)
  };
  if (typeof error?.readOnlyReason === "string") body.readOnlyReason = error.readOnlyReason;
  return body;
}
function sftpRealpath(sftp, target) {
  return withSftpTimeout(sftp, "realpath", target, (done) => sftp.realpath(target, (err, resolved) => {
    if (err) done(err);
    else if (typeof resolved !== "string" || !resolved.startsWith("/")) done(new Error(`realpath did not return an absolute path: ${String(resolved)}`));
    else done(null, resolved);
  }));
}
const LS_DEFAULT_LIMIT = 500;
const LS_MAX_LIMIT = 2e3;
function parseLimit(raw) {
  if (raw === void 0) return LS_DEFAULT_LIMIT;
  if (!/^\d+$/u.test(raw)) return void 0;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) return void 0;
  return Math.min(value, LS_MAX_LIMIT);
}
function isTruthyFlag(value) {
  if (value === true) return true;
  if (typeof value !== "string") return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}
const compareForTruncation = compareEntries;
const LS_DIRS_MARKER = "__dsh_ssh_ws_dirs__";
const LS_DIRS_TIMEOUT_MS = 1e4;
const LS_FOLD_MAX_DEPTH = 16;
function dirsListingCommand(path, limit) {
  const dirLine = path === "" ? "dir=$(pwd -P) || exit 1" : `dir=${shellQuote(path)}`;
  return [
    dirLine,
    `if [ ! -d "$dir" ] || [ ! -r "$dir" ] || [ ! -x "$dir" ]; then printf '%s fallback\\n' ${LS_DIRS_MARKER} >&2; exit 0; fi`,
    "w=0",
    'test -w "$dir" && w=1',
    "export LC_ALL=C",
    // A single-child chain is drawn as ONE row (`project/src/app`); the fold
    // runs HERE inside the single round trip. `find -type d` uses lstat, so a
    // symlink to a directory is never folded (it could leave the directory or
    // loop); the depth cap bounds real chains. Any doubt stops the fold.
    'root="$dir"',
    'prefix=""',
    "depth=0",
    'while [ "$depth" -lt ' + LS_FOLD_MAX_DEPTH + " ]; do",
    '  found=$(find "$dir" -mindepth 1 -maxdepth 1 -type d 2>/dev/null)',
    '  [ -n "$found" ] || break',
    `  [ "$(printf '%s\\n' "$found" | wc -l)" -eq 1 ] || break`,
    '  prefix="$prefix${found##*/}/"',
    '  dir="$found"',
    "  depth=$((depth + 1))",
    "done",
    // The path echoed back is the directory the CALLER asked for, not the end of
    // the chain: it is the listing's identity, and mounting or reloading has to
    // name the place the user opened.
    'export LS_DIR="$root"',
    // The folded row goes through the SAME filter as a real listing (it ends in
    // `/`, so it passes), which keeps one place deciding what a row looks like.
    'if [ "$depth" -gt 0 ]; then',
    `  printf '%s/\\n' "\${prefix%/}"`,
    "else",
    // `-p` appends `/` to directories only, so symlinks (which the SFTP route
    // also treats as non-enterable) and files never reach the parser. `-a`
    // keeps dot-directories, which the SFTP listing has always included.
    '  ls -1ap "$dir" 2>/dev/null',
    "fi | awk -v lim=" + limit + ' -v w="$w" -v mark=' + LS_DIRS_MARKER + " '",
    '  $0 == "./" || $0 == "../" { next }',
    '  substr($0, length($0)) != "/" { next }',
    "  { total += 1; if (total <= lim) print substr($0, 1, length($0) - 1) }",
    '  END { printf "%s %d %d %s\\n", mark, total, w, ENVIRON["LS_DIR"] > "/dev/stderr" }',
    "'"
  ].join("\n");
}
function parseDirsListing(outcome, limit) {
  if (outcome === null || typeof outcome !== "object") return null;
  if (outcome.exitCode !== 0) return null;
  const stderr = typeof outcome.stderr === "string" ? outcome.stderr : "";
  const pattern = new RegExp(`^${LS_DIRS_MARKER} (\\d+) ([01]) (/.*)$`, "u");
  let meta;
  for (const line of stderr.split("\n")) {
    const match = pattern.exec(line.trim());
    if (match !== null) meta = match;
  }
  if (meta === null || meta === void 0) return null;
  const total = Number(meta[1]);
  if (!Number.isSafeInteger(total) || total < 0) return null;
  const names = (typeof outcome.stdout === "string" ? outcome.stdout : "").split("\n").filter((name) => name !== "");
  if (names.length > limit || names.length > total) return null;
  return { names, total, path: meta[3], writable: meta[2] === "1" };
}
async function listDirectoriesInOneRoundTrip(engine, alias, path, limit) {
  let outcome;
  try {
    outcome = await engine.exec(alias, dirsListingCommand(path, limit), {
      timeoutMs: LS_DIRS_TIMEOUT_MS,
      replay: "safe",
      // A listing is a UI read, like `sftp.readdir` — which never appears in the
      // audit either. Recording it would push a multi-line script into the ring
      // on every keystroke of the pickers and bury the commands a user actually
      // asked for.
      audit: false
    });
  } catch {
    return null;
  }
  return parseDirsListing(outcome, limit);
}
function serviceOf(ctx, name) {
  if (ctx === void 0 || ctx === null) return void 0;
  try {
    const viaGet = typeof ctx.get === "function" ? ctx.get(name) : void 0;
    if (viaGet !== void 0 && viaGet !== null) return viaGet;
  } catch {
  }
  try {
    return ctx[name];
  } catch {
    return void 0;
  }
}
function mutationContextOf(ctx, body) {
  const sessions = serviceOf(ctx, "sessions");
  let session;
  try {
    const id = typeof body?.sessionId === "string" ? body.sessionId : "";
    if (id !== "" && typeof sessions?.get === "function") {
      session = sessions.get(id);
    } else if (typeof body?.root === "string" && body.root !== "" && typeof sessions?.list === "function") {
      session = sessions.list().find((candidate) => sameWorkspaceRoot(candidate?.header?.cwd, body.root));
    }
  } catch {
  }
  const policy = sessionPolicyOf(ctx, session);
  let mode = policy?.mode;
  if (mode === void 0 || mode === null) {
    const projections = serviceOf(ctx, "sessionProjections");
    try {
      const override = projections?.stateOf?.(session, "sandboxMode");
      if (typeof override === "string" && override !== "") mode = override;
    } catch {
    }
  }
  return { session, policy, mode };
}
function sameWorkspaceRoot(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  if (left === right) return true;
  if (!isAbsolute(left) || !isAbsolute(right)) return false;
  const a = resolveLocal(left);
  const b = resolveLocal(right);
  if (a === b) return true;
  return process.platform === "win32" && a.toLowerCase() === b.toLowerCase();
}
function assertMutationAllowed(ctx, body, target, verb) {
  const resolved = mutationContextOf(ctx, body);
  const refusal = writeModeRefusal(resolved.mode, target, verb);
  if (refusal !== void 0) {
    const suffix = resolved.policy?.unresolved === true && typeof resolved.policy.reason === "string" ? ` (the session policy could not be resolved: ${resolved.policy.reason})` : "";
    const error = codedError(refusal + suffix, "FS_SANDBOX_DENIED");
    const reason = writeModeDenialReason(resolved.mode);
    if (reason !== void 0) error.readOnlyReason = reason;
    throw error;
  }
  if (resolved.session === void 0) {
    throw codedError(
      `cannot ${verb} "${target}": the server could not identify the session that owns this workspace, so it cannot prove the target is inside one. Open this workspace from a session (the session id or its workspace root is required), then retry.`,
      "FS_PERMISSION_DENIED"
    );
  }
  return resolved;
}
function requireRemoteParts(target) {
  if (typeof target !== "string" || target === "") throw codedError("path is required", "FS_INVALID");
  const spelling = unfoldRemoteSpelling(target);
  let parsed;
  try {
    parsed = parseRemotePath(spelling);
  } catch (error) {
    throw codedError(error instanceof Error ? error.message : String(error), "FS_INVALID");
  }
  if (parsed === void 0) throw codedError(`not a remote path: ${JSON.stringify(spelling)}`, "FS_INVALID");
  return { ...parsed, displayPath: spelling };
}
function isMountedRootItself(roots, parts) {
  if (!(roots instanceof Set)) return false;
  for (const root of roots) {
    const parsed = parseRemotePath(unfoldRemoteSpelling(root));
    if (parsed !== void 0 && parsed.alias === parts.alias && parsed.remotePath === parts.remotePath) return true;
  }
  return false;
}
function assertRemoteFence(router, parts) {
  if (router === void 0 || router === null || !(router.roots instanceof Set)) {
    throw codedError("cannot mutate a remote path: the filesystem router is not mounted", "FS_PERMISSION_DENIED");
  }
  router.assertEnabled?.(parts.alias, parts.remotePath);
  if (isMountedRootItself(router.roots, parts)) {
    throw codedError("the workspace root itself cannot be renamed or deleted", "FS_PERMISSION_DENIED");
  }
  assertWithinRemoteRoots(writeFenceRoots(router.roots, parts), parts);
}
async function assertRemoteParentFenced(sftp, router, parts) {
  const parent = remoteDirname(parts.remotePath);
  const resolved = await sftpRealpathStrict(sftp, parent);
  const resolvedParts = {
    alias: parts.alias,
    remotePath: normalizeRemotePath(resolved),
    displayPath: formatRemotePath(parts.alias, resolved)
  };
  assertWithinRemoteRoots(writeFenceRoots(router.roots, resolvedParts), resolvedParts);
}
function unlinkRemote(sftp, target) {
  return withSftpTimeout(sftp, "unlink", target, (done) => sftp.unlink(target, done)).catch((error) => {
    throw codedError(`cannot delete "${target}": ${error.message ?? String(error)}`, "FS_IO_ERROR");
  });
}
function rmdirRemote(sftp, target) {
  return withSftpTimeout(sftp, "rmdir", target, (done) => sftp.rmdir(target, done)).catch((error) => {
    throw codedError(`cannot delete "${target}": ${error.message ?? String(error)}`, "FS_IO_ERROR");
  });
}
function openRemoteFile(sftp, target, flags, displayPath) {
  return withSftpTimeout(sftp, "open", displayPath, (done) => sftp.open(target, flags, done)).catch((error) => {
    throw codedError(`cannot create "${displayPath}": ${error.message ?? String(error)}`, "FS_IO_ERROR");
  });
}
function closeRemoteFile(sftp, handle, displayPath) {
  return withSftpTimeout(sftp, "close", displayPath, (done) => sftp.close(handle, done)).catch((error) => {
    throw codedError(`cannot create "${displayPath}": ${error.message ?? String(error)}`, "FS_IO_ERROR");
  });
}
function auditCreated(engine, displayPath, alias) {
  try {
    engine?.diagnostics?.record?.(KINDS.write, `created ${displayPath}`, { alias });
  } catch {
  }
}
function auditMutation(engine, verb, target) {
  const path = typeof target === "string" && target !== "" ? target : "(no path)";
  try {
    engine?.diagnostics?.record?.(KINDS.write, `${verb} ${path}`, {});
  } catch {
  }
}
async function removeRemoteTree(sftp, target, displayPath) {
  const info = await sftpLstatOrNull(sftp, target);
  if (info === null) throw codedError(`remote entry does not exist: ${displayPath}`, "FS_NOT_FOUND");
  const isLink = typeof info.isSymbolicLink === "function" && info.isSymbolicLink();
  const isDir = typeof info.isDirectory === "function" && info.isDirectory();
  if (isLink || !isDir) {
    await unlinkRemote(sftp, target);
    return;
  }
  const entries = await sftpReaddir(sftp, target, displayPath);
  for (const entry of entries) {
    const child = target === "/" ? `/${entry.filename}` : `${target}/${entry.filename}`;
    await removeRemoteTree(sftp, child, displayPath);
  }
  await rmdirRemote(sftp, target);
}
async function mkdirRemoteEntry(engine, router, ctx, body) {
  const parent = requireRemoteParts(body?.path);
  const nameRefusal = mutationNameRefusal(body?.name);
  if (nameRefusal !== void 0) throw codedError(nameRefusal, "FS_INVALID");
  const childPath = normalizeRemotePath(`${parent.remotePath}/${body.name}`);
  const child = {
    alias: parent.alias,
    remotePath: childPath,
    displayPath: formatRemotePath(parent.alias, childPath)
  };
  assertMutationAllowed(ctx, body, child.displayPath, "create a folder");
  assertRemoteFence(router, child);
  return await engine.withSftp(parent.alias, async (sftp) => {
    await assertRemoteParentFenced(sftp, router, child);
    const parentInfo = await sftpStatOrNull(sftp, parent.remotePath);
    if (parentInfo === null) throw codedError(`remote directory does not exist: ${parent.displayPath}`, "FS_NOT_FOUND");
    const isDirectory = typeof parentInfo.isDirectory === "function" && parentInfo.isDirectory();
    if (!isDirectory) throw codedError(`cannot create "${child.displayPath}": "${parent.displayPath}" is not a directory`, "FS_NOT_DIRECTORY");
    const collision = await sftpLstatOrNull(sftp, childPath);
    if (collision !== null) throw codedError(`target already exists: ${child.displayPath}`, "EEXIST");
    try {
      await sftpMkdirStrict(sftp, childPath, child.displayPath);
    } catch (error) {
      throw codedError(`cannot create "${child.displayPath}": ${error instanceof Error ? error.message : String(error)}`, "FS_IO_ERROR");
    }
    return { path: child.displayPath, created: true };
  }, { kind: "write" });
}
async function mkdirLocalEntry(engine, router, ctx, body) {
  void engine;
  void router;
  const target = requireLocalTarget(body?.path);
  const nameRefusal = mutationNameRefusal(body?.name);
  if (nameRefusal !== void 0) throw codedError(nameRefusal, "FS_INVALID");
  const owner = assertMutationAllowed(ctx, body, target, "create a folder");
  const root = localRootOf(owner);
  if (!isWithinLocalRoot(root, target)) {
    throw codedError(`cannot create a folder in "${target}": outside the session workspace ${root}`, "FS_OUTSIDE_WORKSPACE");
  }
  const child = join(target, body.name);
  if (!isWithinLocalRoot(root, child)) {
    throw codedError(`cannot create a folder in "${target}": outside the session workspace ${root}`, "FS_OUTSIDE_WORKSPACE");
  }
  let realRoot;
  let realParent;
  try {
    realRoot = await realpath(root);
  } catch (error) {
    throw codedError(`cannot create "${child}": the workspace root is not readable: ${error instanceof Error ? error.message : String(error)}`, "FS_IO_ERROR");
  }
  try {
    realParent = await realpath(target);
  } catch (error) {
    if (error?.code === "ENOENT") throw codedError(`local directory does not exist: ${target}`, "FS_NOT_FOUND");
    throw codedError(`cannot create "${child}": ${error instanceof Error ? error.message : String(error)}`, "FS_IO_ERROR");
  }
  if (!isWithinLocalRoot(realRoot, realParent)) {
    throw codedError(`cannot create "${child}": its directory resolves outside ${realRoot}`, "FS_OUTSIDE_WORKSPACE");
  }
  let parentInfo;
  try {
    parentInfo = await stat(target);
  } catch (error) {
    if (error?.code === "ENOENT") throw codedError(`local directory does not exist: ${target}`, "FS_NOT_FOUND");
    throw codedError(`cannot create "${child}": ${error instanceof Error ? error.message : String(error)}`, "FS_IO_ERROR");
  }
  if (typeof parentInfo.isDirectory !== "function" || !parentInfo.isDirectory()) {
    throw codedError(`cannot create "${child}": "${target}" is not a directory`, "FS_NOT_DIRECTORY");
  }
  let collision;
  try {
    collision = await lstat(child);
  } catch (error) {
    if (error?.code !== "ENOENT") throw codedError(`cannot create "${child}": ${error instanceof Error ? error.message : String(error)}`, "FS_IO_ERROR");
  }
  if (collision !== void 0) throw codedError(`target already exists: ${child}`, "EEXIST");
  try {
    await mkdir(child);
  } catch (error) {
    throw codedError(`cannot create "${child}": ${error instanceof Error ? error.message : String(error)}`, "FS_IO_ERROR");
  }
  return { path: child, created: true };
}
async function createFileRemoteEntry(engine, router, ctx, body) {
  const parent = requireRemoteParts(body?.path);
  const nameRefusal = mutationNameRefusal(body?.name);
  if (nameRefusal !== void 0) throw codedError(nameRefusal, "FS_INVALID");
  const childPath = normalizeRemotePath(`${parent.remotePath}/${body.name}`);
  const child = {
    alias: parent.alias,
    remotePath: childPath,
    displayPath: formatRemotePath(parent.alias, childPath)
  };
  assertMutationAllowed(ctx, body, child.displayPath, "create a file");
  assertRemoteFence(router, child);
  return await engine.withSftp(parent.alias, async (sftp) => {
    await assertRemoteParentFenced(sftp, router, child);
    const parentInfo = await sftpStatOrNull(sftp, parent.remotePath);
    if (parentInfo === null) throw codedError(`remote directory does not exist: ${parent.displayPath}`, "FS_NOT_FOUND");
    const isDirectory = typeof parentInfo.isDirectory === "function" && parentInfo.isDirectory();
    if (!isDirectory) throw codedError(`cannot create "${child.displayPath}": "${parent.displayPath}" is not a directory`, "FS_NOT_DIRECTORY");
    const collision = await sftpLstatOrNull(sftp, childPath);
    if (collision !== null) throw codedError(`target already exists: ${child.displayPath}`, "EEXIST");
    const handle = await openRemoteFile(sftp, childPath, "wx", child.displayPath);
    await closeRemoteFile(sftp, handle, child.displayPath);
    auditCreated(engine, child.displayPath, parent.alias);
    return { path: child.displayPath, created: true };
  }, { kind: "write" });
}
async function createFileLocalEntry(engine, router, ctx, body) {
  void router;
  const target = requireLocalTarget(body?.path);
  const nameRefusal = mutationNameRefusal(body?.name);
  if (nameRefusal !== void 0) throw codedError(nameRefusal, "FS_INVALID");
  const child = join(target, body.name);
  const owner = assertMutationAllowed(ctx, body, child, "create a file");
  const root = localRootOf(owner);
  if (!isWithinLocalRoot(root, target)) {
    throw codedError(`cannot create a file in "${target}": outside the session workspace ${root}`, "FS_OUTSIDE_WORKSPACE");
  }
  if (!isWithinLocalRoot(root, child)) {
    throw codedError(`cannot create a file in "${target}": outside the session workspace ${root}`, "FS_OUTSIDE_WORKSPACE");
  }
  let realRoot;
  let realParent;
  try {
    realRoot = await realpath(root);
  } catch (error) {
    throw codedError(`cannot create "${child}": the workspace root is not readable: ${error instanceof Error ? error.message : String(error)}`, "FS_IO_ERROR");
  }
  try {
    realParent = await realpath(target);
  } catch (error) {
    if (error?.code === "ENOENT") throw codedError(`local directory does not exist: ${target}`, "FS_NOT_FOUND");
    throw codedError(`cannot create "${child}": ${error instanceof Error ? error.message : String(error)}`, "FS_IO_ERROR");
  }
  if (!isWithinLocalRoot(realRoot, realParent)) {
    throw codedError(`cannot create "${child}": its directory resolves outside ${realRoot}`, "FS_OUTSIDE_WORKSPACE");
  }
  let parentInfo;
  try {
    parentInfo = await stat(target);
  } catch (error) {
    if (error?.code === "ENOENT") throw codedError(`local directory does not exist: ${target}`, "FS_NOT_FOUND");
    throw codedError(`cannot create "${child}": ${error instanceof Error ? error.message : String(error)}`, "FS_IO_ERROR");
  }
  if (typeof parentInfo.isDirectory !== "function" || !parentInfo.isDirectory()) {
    throw codedError(`cannot create "${child}": "${target}" is not a directory`, "FS_NOT_DIRECTORY");
  }
  let collision;
  try {
    collision = await lstat(child);
  } catch (error) {
    if (error?.code !== "ENOENT") throw codedError(`cannot create "${child}": ${error instanceof Error ? error.message : String(error)}`, "FS_IO_ERROR");
  }
  if (collision !== void 0) throw codedError(`target already exists: ${child}`, "EEXIST");
  let handle;
  try {
    handle = await open(child, "wx");
  } catch (error) {
    throw codedError(`cannot create "${child}": ${error instanceof Error ? error.message : String(error)}`, "FS_IO_ERROR");
  }
  try {
    await handle.close();
  } catch (error) {
    throw codedError(`cannot create "${child}": ${error instanceof Error ? error.message : String(error)}`, "FS_IO_ERROR");
  }
  auditCreated(engine, child, "local");
  return { path: child, created: true };
}
function remotePathWithin(source, candidate) {
  const base = normalizeRemotePath(source);
  const path = normalizeRemotePath(candidate);
  return path === base || path.startsWith(base === "/" ? "/" : `${base}/`);
}
function remoteRenameDestination(parts, body) {
  const targetDir = body?.toDir === void 0 ? void 0 : requireRemoteParts(body.toDir);
  if (targetDir !== void 0 && targetDir.alias !== parts.alias) {
    throw codedError("cannot move a remote entry to another host", "FS_INVALID");
  }
  const dirPath = targetDir === void 0 ? remoteDirname(parts.remotePath) : targetDir.remotePath;
  const destinationPath = normalizeRemotePath(`${dirPath}/${body.newName}`);
  return {
    targetDir,
    destinationPath,
    destinationParts: {
      alias: parts.alias,
      remotePath: destinationPath,
      displayPath: formatRemotePath(parts.alias, destinationPath)
    }
  };
}
function assertRemoteDirectoryFence(router, parts) {
  if (router === void 0 || router === null || !(router.roots instanceof Set)) {
    throw codedError("cannot mutate a remote path: the filesystem router is not mounted", "FS_PERMISSION_DENIED");
  }
  router.assertEnabled?.(parts.alias, parts.remotePath);
  assertWithinRemoteRoots(writeFenceRoots(router.roots, parts), parts);
}
async function assertRemoteMoveDestination(sftp, router, targetDir, destinationParts) {
  const info = await sftpStatOrNull(sftp, targetDir.remotePath);
  if (info === null) throw codedError(`remote directory does not exist: ${targetDir.displayPath}`, "FS_NOT_FOUND");
  if (typeof info.isDirectory !== "function" || !info.isDirectory()) {
    throw codedError(`cannot move into "${targetDir.displayPath}": not a directory`, "FS_NOT_DIRECTORY");
  }
  await assertRemoteParentFenced(sftp, router, destinationParts);
}
async function renameRemoteEntry(engine, router, ctx, body) {
  const parts = requireRemoteParts(body?.path);
  const newName = body?.newName;
  const nameRefusal = mutationNameRefusal(newName);
  if (nameRefusal !== void 0) throw codedError(nameRefusal, "FS_INVALID");
  assertMutationAllowed(ctx, body, parts.displayPath, "rename");
  assertRemoteFence(router, parts);
  const { targetDir, destinationPath, destinationParts } = remoteRenameDestination(parts, body);
  if (isMountedRootItself(router.roots, destinationParts)) {
    throw codedError("the workspace root itself cannot be renamed or deleted", "FS_PERMISSION_DENIED");
  }
  if (destinationPath !== parts.remotePath && remotePathWithin(parts.remotePath, destinationPath)) {
    throw codedError(`cannot move "${parts.displayPath}" into itself`, "FS_INVALID");
  }
  if (targetDir !== void 0) {
    assertMutationAllowed(ctx, body, targetDir.displayPath, "move into");
    assertRemoteDirectoryFence(router, targetDir);
  }
  return await engine.withSftp(parts.alias, async (sftp) => {
    await assertRemoteParentFenced(sftp, router, parts);
    if (targetDir !== void 0) await assertRemoteMoveDestination(sftp, router, targetDir, destinationParts);
    const existing = await sftpLstatOrNull(sftp, parts.remotePath);
    if (existing === null) throw codedError(`remote entry does not exist: ${parts.displayPath}`, "FS_NOT_FOUND");
    const collision = await sftpLstatOrNull(sftp, destinationPath);
    if (collision !== null) throw codedError(`target already exists: ${formatRemotePath(parts.alias, destinationPath)}`, "EEXIST");
    try {
      await sftpRenameStrict(sftp, parts.remotePath, destinationPath);
    } catch (error) {
      throw codedError(
        `cannot rename "${parts.displayPath}" to "${newName}": ${error instanceof Error ? error.message : String(error)}`,
        "FS_IO_ERROR"
      );
    }
    return { path: parts.displayPath, renamedTo: formatRemotePath(parts.alias, destinationPath) };
  }, { kind: "write" });
}
async function deleteRemoteEntry(engine, router, ctx, body) {
  const parts = requireRemoteParts(body?.path);
  assertMutationAllowed(ctx, body, parts.displayPath, "delete");
  assertRemoteFence(router, parts);
  return await engine.withSftp(parts.alias, async (sftp) => {
    await assertRemoteParentFenced(sftp, router, parts);
    const info = await sftpLstatOrNull(sftp, parts.remotePath);
    if (info === null) throw codedError(`remote entry does not exist: ${parts.displayPath}`, "FS_NOT_FOUND");
    const isDir = typeof info.isDirectory === "function" && info.isDirectory() && !(typeof info.isSymbolicLink === "function" && info.isSymbolicLink());
    await removeRemoteTree(sftp, parts.remotePath, parts.displayPath);
    return { path: parts.displayPath, deleted: true, kind: isDir ? "directory" : "file" };
  }, { kind: "write" });
}
function localRenameDestination(target, body, root) {
  const targetDir = body?.toDir === void 0 ? dirname(target) : requireLocalTarget(body.toDir);
  const destination = renameTargetPath(targetDir, body.newName);
  if (!isWithinLocalRoot(root, destination)) {
    throw codedError(`cannot move "${target}" outside the session workspace ${root}`, "FS_OUTSIDE_WORKSPACE");
  }
  return { targetDir, destination };
}
async function assertLocalMoveDestination(realRoot, targetDir, destination) {
  let info;
  try {
    info = await lstat(targetDir);
  } catch (error) {
    if (error?.code === "ENOENT") throw codedError(`cannot move into "${targetDir}": not found`, "FS_NOT_FOUND");
    throw error;
  }
  if (typeof info.isDirectory !== "function" || !info.isDirectory()) {
    throw codedError(`cannot move into "${targetDir}": not a directory`, "FS_NOT_DIRECTORY");
  }
  await assertLocalParentInside(realRoot, destination);
}
async function renameLocalEntry(engine, router, ctx, body) {
  void engine;
  void router;
  const target = requireLocalTarget(body?.path);
  const owner = assertMutationAllowed(ctx, body, target, "rename");
  const root = localRootOf(owner);
  const nameRefusal = mutationNameRefusal(body?.newName);
  if (nameRefusal !== void 0) throw codedError(nameRefusal, "FS_INVALID");
  if (!isWithinLocalRoot(root, target)) {
    throw codedError(`cannot rename "${target}": outside the session workspace ${root}`, "FS_OUTSIDE_WORKSPACE");
  }
  const rootRefusal = rootMutationRefusal(root, target);
  if (rootRefusal !== void 0) throw codedError(rootRefusal, "FS_PERMISSION_DENIED");
  const { targetDir, destination } = localRenameDestination(target, body, root);
  if (body?.toDir !== void 0) assertMutationAllowed(ctx, body, targetDir, "move into");
  if (destination !== target && isWithinLocalRoot(target, destination)) {
    throw codedError(`cannot move "${target}" into itself`, "FS_INVALID");
  }
  const realRoot = await realpath(root);
  await assertLocalParentInside(realRoot, target);
  if (body?.toDir !== void 0) await assertLocalMoveDestination(realRoot, targetDir, destination);
  const info = await lstat(target);
  if (typeof info.isSymbolicLink !== "function" || !info.isSymbolicLink()) {
    const realTarget = await realpath(target);
    if (!isWithinLocalRoot(realRoot, realTarget)) {
      throw codedError(`cannot rename "${target}": the resolved path is outside ${root}`, "FS_OUTSIDE_WORKSPACE");
    }
  }
  let collision;
  try {
    collision = await lstat(destination);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  if (collision !== void 0) throw codedError(`target already exists: ${destination}`, "EEXIST");
  try {
    await rename(target, destination);
  } catch (error) {
    throw codedError(
      `cannot rename "${target}" to "${body.newName}": ${error instanceof Error ? error.message : String(error)}`,
      "FS_IO_ERROR"
    );
  }
  return { path: target, renamedTo: destination };
}
async function deleteLocalEntry(engine, router, ctx, body) {
  void engine;
  void router;
  const target = requireLocalTarget(body?.path);
  const owner = assertMutationAllowed(ctx, body, target, "delete");
  const root = localRootOf(owner);
  if (!isWithinLocalRoot(root, target)) {
    throw codedError(`cannot delete "${target}": outside the session workspace ${root}`, "FS_OUTSIDE_WORKSPACE");
  }
  const rootRefusal = rootMutationRefusal(root, target);
  if (rootRefusal !== void 0) throw codedError(rootRefusal, "FS_PERMISSION_DENIED");
  const realRoot = await realpath(root);
  await assertLocalParentInside(realRoot, target);
  const info = await lstat(target);
  const isLink = typeof info.isSymbolicLink === "function" && info.isSymbolicLink();
  if (isLink) {
    await unlink(target);
    return { path: target, deleted: true, kind: "symlink" };
  }
  const realTarget = await realpath(target);
  if (!isWithinLocalRoot(realRoot, realTarget)) {
    throw codedError(`cannot delete "${target}": the resolved path is outside ${root}`, "FS_OUTSIDE_WORKSPACE");
  }
  if (typeof info.isDirectory === "function" && info.isDirectory()) {
    await rm(target, { recursive: true, force: false });
    return { path: target, deleted: true, kind: "directory" };
  }
  await unlink(target);
  return { path: target, deleted: true, kind: "file" };
}
function requireLocalTarget(target) {
  if (typeof target !== "string" || target === "") throw codedError("path is required", "FS_INVALID");
  if (isRemotePath(target)) throw codedError("path is a remote target, not a local one", "FS_INVALID");
  if (!isAbsolute(target)) throw codedError("path must be absolute", "FS_INVALID");
  return target;
}
function localRootOf(owner) {
  const root = owner?.policy?.workspaceRoot ?? (typeof owner?.session?.header?.cwd === "string" ? owner.session.header.cwd : void 0);
  if (typeof root !== "string" || root === "") {
    throw codedError("cannot determine the session workspace root; local rename/delete is disabled", "FS_PERMISSION_DENIED");
  }
  if (isRemotePath(root)) {
    throw codedError("the session workspace is remote; a local path cannot belong to it", "FS_PERMISSION_DENIED");
  }
  return root;
}
async function assertLocalParentInside(realRoot, target) {
  const realParent = await realpath(dirname(target));
  if (!isWithinLocalRoot(realRoot, realParent)) {
    throw codedError(`cannot mutate "${target}": its directory resolves outside ${realRoot}`, "FS_OUTSIDE_WORKSPACE");
  }
}
function entryRoutes({ engine, router, ctx, guard, noteWrite }) {
  const noteMutation = (outcome) => {
    if (typeof outcome?.path === "string") noteWrite?.(void 0, outcome.path);
    if (typeof outcome?.renamedTo === "string") noteWrite?.(void 0, outcome.renamedTo);
  };
  return [
    {
      kind: "exact",
      path: ROUTES.ls,
      handler: async (req, res) => {
        if (!guard(req, res, "GET")) return;
        const url = new URL(req.url ?? "/", "http://localhost");
        const alias = queryParam(url, "alias");
        let path = queryParam(url, "path") ?? "";
        if (alias === void 0 || alias === "") {
          writeJson(res, 400, { error: "alias query parameter is required" });
          return;
        }
        if (path !== "" && !path.startsWith("/")) {
          writeJson(res, 400, { error: `path must be absolute: ${JSON.stringify(path)}` });
          return;
        }
        const limit = parseLimit(queryParam(url, "limit"));
        if (limit === void 0) {
          writeJson(res, 400, { error: `limit must be a positive integer, at most ${LS_MAX_LIMIT}` });
          return;
        }
        const dirsOnly = queryParam(url, "dirs");
        if (dirsOnly !== void 0 && dirsOnly !== "1") {
          writeJson(res, 400, { error: "dirs must be 1 when present" });
          return;
        }
        const withWritable = isTruthyFlag(queryParam(url, "withWritable"));
        const isUploadable = (target) => {
          try {
            return isWithinRemoteRoots(writeFenceRoots(router.roots, { alias }), { alias, remotePath: target });
          } catch {
            return true;
          }
        };
        try {
          if (dirsOnly === "1") {
            const fast = await listDirectoriesInOneRoundTrip(engine, alias, path, limit);
            if (fast !== null) {
              path = fast.path;
              writeJson(res, 200, {
                path,
                // Names only: the pickers render an icon and a name, and the
                // listing above deliberately fetched nothing else. Size and
                // mtime of a directory row were never shown to anyone.
                entries: fast.names.map((name) => ({ name, type: "directory", size: 0, mtime: 0 })),
                total: fast.total,
                truncated: fast.total > fast.names.length,
                limit,
                writable: withWritable ? fast.writable : null,
                uploadable: isUploadable(path)
              });
              return;
            }
          }
          const listing = await engine.withSftp(alias, async (sftp) => {
            if (path === "") path = await sftpRealpath(sftp, ".");
            const raw = await withSftpTimeout(sftp, "readdir", path, (done) => sftp.readdir(path, done));
            const all = raw.map((entry) => ({
              name: entry.filename,
              type: entry.attrs.isDirectory() ? "directory" : entry.attrs.isSymbolicLink() ? "symlink" : "file",
              size: entry.attrs.size,
              mtime: entry.attrs.mtime
            })).filter((entry) => dirsOnly !== "1" || entry.type === "directory");
            if (all.length <= limit) return { entries: all, total: all.length, truncated: false };
            const kept = all.slice().sort(compareForTruncation).slice(0, limit);
            return { entries: kept, total: all.length, truncated: true };
          });
          let writable = null;
          if (withWritable) {
            writable = true;
            try {
              const probe = await engine.exec(alias, `test -w ${shellQuote(path)}`, { timeoutMs: 1e4, replay: "safe", origin: "route" });
              if (probe.exitCode !== null) writable = probe.exitCode === 0;
            } catch {
            }
          }
          writeJson(res, 200, {
            path,
            entries: listing.entries,
            total: listing.total,
            truncated: listing.truncated,
            limit,
            writable,
            uploadable: isUploadable(path)
          });
        } catch (error) {
          writeJson(res, 400, { error: error instanceof Error ? error.message : String(error), ...hostKeyMismatchFields(error), ...hostKeyUnpinnedFields(error) });
        }
      }
    },
    // ---- recent commits of one Session's working directory
    //
    // Read-only, with only a Session id and a row limit: the directory comes
    // from the Host's Session record, never the caller. A non-repository is a
    // 200 state, not an error; other failures are 400 with the readable message.
    {
      kind: "exact",
      path: ROUTES.gitHistory,
      handler: async (req, res) => {
        if (!guard(req, res, "GET")) return;
        const url = new URL(req.url ?? "/", "http://localhost");
        const service = (name) => {
          try {
            return ctx?.get?.(name);
          } catch {
            return void 0;
          }
        };
        const result = await readGitHistory(
          {
            subprocess: service("subprocess"),
            sessions: service("sessions"),
            workingDirectory: service("workingDirectory"),
            sessionQuery: service("sessionQuery")
          },
          {
            sessionId: queryParam(url, "session"),
            limit: queryParam(url, "limit")
          }
        );
        if (result.ok !== true) {
          writeJson(res, 400, { error: result.message, code: result.code });
          return;
        }
        writeJson(res, 200, {
          commits: result.commits,
          truncated: result.truncated === true,
          ...result.notRepository === true ? { notRepository: true } : {},
          // The directory the rows came from. Shown as a tooltip at most; it is
          // the same value the Session already reports everywhere else.
          cwd: result.cwd,
          world: result.world
        });
      }
    },
    // ---- working-tree status for the native file tree
    //
    // Read-only and root-fenced: the browser may name a tree root, but only
    // one inside the Session's workspace (or an additional directory the Host
    // already grants it). A non-repository is a 200 unavailable state; runtime
    // failures are recorded in diagnostics and leave the file tree untouched.
    {
      kind: "exact",
      path: ROUTES.gitStatus,
      handler: async (req, res) => {
        if (!guard(req, res, "GET")) return;
        const url = new URL(req.url ?? "/", "http://localhost");
        const service = (name) => {
          try {
            return ctx?.get?.(name);
          } catch {
            return void 0;
          }
        };
        const result = await readGitStatus(
          {
            subprocess: service("subprocess"),
            sessions: service("sessions"),
            workingDirectory: service("workingDirectory"),
            sessionQuery: service("sessionQuery"),
            diagnostics: engine?.diagnostics,
            sessionPolicy: (session) => sessionPolicyOf(ctx, session)
          },
          {
            sessionId: queryParam(url, "session"),
            root: queryParam(url, "root")
          }
        );
        if (result.ok !== true) {
          writeJson(res, 400, { error: result.message, code: result.code });
          return;
        }
        writeJson(res, 200, result);
      }
    },
    // ---- the mutation mode, for enabling/disabling the UI
    {
      kind: "exact",
      path: ROUTES.mutationPolicy,
      handler: async (req, res) => {
        if (!guard(req, res, "GET")) return;
        const url = new URL(req.url ?? "/", "http://localhost");
        const sessionId = trimmedParam(url, "sessionId");
        const root = trimmedParam(url, "root");
        const resolved = mutationContextOf(ctx, { sessionId, root });
        const denial = writeModeDenialReason(resolved.mode);
        writeJson(res, 200, {
          sessionId: resolved.session?.id ?? null,
          sessionFound: resolved.session !== void 0,
          mode: resolved.mode ?? null,
          readOnly: denial !== void 0,
          // A boolean alone cannot tell "the user chose read-only" from "this
          // plugin cannot read the mode"; the panel's copy needs the difference.
          readOnlyReason: denial ?? null,
          modeRecognised: denial !== "unrecognised-mode"
        });
      }
    },
    // ---- rename one entry (remote or local)
    {
      kind: "exact",
      path: ROUTES.rename,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        try {
          const remote = isRemotePath(body?.path);
          const outcome = await withOperationJournal(engine, { kind: "rename", target: body?.path }, () => remote ? renameRemoteEntry(engine, router, ctx, body) : renameLocalEntry(engine, router, ctx, body));
          auditMutation(engine, "renamed", typeof outcome?.path === "string" ? `${outcome.path} -> ${outcome?.renamedTo ?? body?.newName ?? "?"}` : body?.path);
          if (remote) noteMutation(outcome);
          writeJson(res, 200, { ok: true, ...outcome });
        } catch (error) {
          auditMutation(engine, "refused to rename", body?.path);
          writeJson(res, statusForActionError(error, 500), mutationFailure(error));
        }
      }
    },
    // ---- delete one entry (remote or local)
    {
      kind: "exact",
      path: ROUTES.deleteEntry,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        try {
          const remote = isRemotePath(body?.path);
          const outcome = await withOperationJournal(engine, { kind: "delete", target: body?.path }, () => remote ? deleteRemoteEntry(engine, router, ctx, body) : deleteLocalEntry(engine, router, ctx, body));
          auditMutation(engine, "removed", typeof outcome?.path === "string" ? outcome.path : body?.path);
          if (remote) noteMutation(outcome);
          writeJson(res, 200, { ok: true, ...outcome });
        } catch (error) {
          auditMutation(engine, "refused to remove", body?.path);
          writeJson(res, statusForActionError(error, 500), mutationFailure(error));
        }
      }
    },
    // ---- create one directory (remote or local)
    {
      kind: "exact",
      path: ROUTES.mkdir,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        try {
          const remote = isRemotePath(body?.path);
          const outcome = await withOperationJournal(engine, { kind: "mkdir", target: body?.path }, () => remote ? mkdirRemoteEntry(engine, router, ctx, body) : mkdirLocalEntry(engine, router, ctx, body));
          auditMutation(engine, "made directory", typeof outcome?.path === "string" ? outcome.path : body?.path);
          if (remote) noteMutation(outcome);
          writeJson(res, 200, { ok: true, ...outcome });
        } catch (error) {
          auditMutation(engine, "refused to make directory", body?.path);
          writeJson(res, statusForActionError(error, 500), mutationFailure(error));
        }
      }
    },
    // ---- create one empty file (remote or local)
    {
      kind: "exact",
      path: ROUTES.createFile,
      handler: async (req, res) => {
        if (!guard(req, res, "POST")) return;
        const body = await readJsonBody(req);
        if (refuseJsonBody(res, body)) return;
        try {
          const remote = isRemotePath(body?.path);
          const outcome = await withOperationJournal(engine, { kind: "create", target: body?.path, detail: body?.name }, () => remote ? createFileRemoteEntry(engine, router, ctx, body) : createFileLocalEntry(engine, router, ctx, body));
          if (remote) noteMutation(outcome);
          writeJson(res, 200, { ok: true, ...outcome });
        } catch (error) {
          writeJson(res, statusForActionError(error, 500), mutationFailure(error));
        }
      }
    }
  ];
}
export {
  LS_FOLD_MAX_DEPTH,
  assertLocalParentInside,
  assertMutationAllowed,
  assertRemoteFence,
  dirsListingCommand,
  entryRoutes,
  localRootOf,
  mutationContextOf,
  parseDirsListing,
  requireLocalTarget,
  requireRemoteParts
};
