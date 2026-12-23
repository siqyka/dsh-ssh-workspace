import fsPromises from "node:fs/promises";
import nodePath from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { formatRemotePath, isRemotePath, normalizeRemotePath, parseRemotePath, remoteDirname, unfoldRemoteSpelling } from "../core/protocol.js";
import { captureTargetOf } from "./capture-paths.js";
import { forgetMirrorAlias, mirrorTargetOf, remoteMirrorPath } from "../patch/patch-subprocess.js";
import { shellQuote } from "../core/shared.js";
import { withSftpTimeout } from "./sftp-timeout.js";
import {
  assertFencedRealpath,
  assertWithinRemoteRoots,
  DEFAULT_REMOTE_FILE_MODE,
  isWithinRemoteRoots,
  remotePartsOf,
  sftpCloseHandle,
  sftpLstatOrNull,
  sftpMkdirp,
  sftpMkdirStrict,
  sftpOpenHandle,
  sftpReadHandle,
  sftpStatOrNull,
  sftpWriteHandle
} from "./remote-fs.js";
const BRIDGED = ["mkdir", "stat", "lstat", "realpath", "copyFile", "open", "rm", "readdir", "readFile"];
const CAPTURE_READ_LIMIT = 256 * 1024;
const BRIDGE = /* @__PURE__ */ Symbol.for("dsh-ssh-workspace.fs-shim");
const ERRNO_OF = {
  FS_NOT_FOUND: "ENOENT",
  FS_PERMISSION_DENIED: "EACCES",
  FS_NOT_DIRECTORY: "ENOTDIR",
  FS_SANDBOX_DENIED: "EPERM",
  FS_OUTSIDE_WORKSPACE: "EPERM",
  FS_IO_ERROR: "EIO"
};
const COPYFILE_EXCL = 1;
const OPEN_READ_CHUNK = 256 * 1024;
const WINDOWS_ABSOLUTE_RE = /^([A-Za-z]:[\\/]|\\\\)/u;
const READ_OPEN_FLAGS = /* @__PURE__ */ new Set(["r", "rs"]);
function builtinError(error, syscall, path) {
  const source = error instanceof Error ? error : new Error(String(error));
  const wrapped = new Error(source.message, { cause: source });
  wrapped.code = ERRNO_OF[source.code] ?? (typeof source.code === "string" ? source.code : "EIO");
  wrapped.syscall = syscall;
  wrapped.path = path;
  return wrapped;
}
function notFoundError(syscall, path) {
  const error = new Error(`ENOENT: no such file or directory, ${syscall} '${path}'`);
  error.code = "ENOENT";
  error.errno = -2;
  error.syscall = syscall;
  error.path = path;
  return error;
}
function existsError(syscall, path) {
  const error = new Error(`EEXIST: file already exists, ${syscall} '${path}'`);
  error.code = "EEXIST";
  error.errno = -17;
  error.syscall = syscall;
  error.path = path;
  return error;
}
function tooLargeError(syscall, path) {
  const error = new Error(`EFBIG: file too large, ${syscall} '${path}'`);
  error.code = "EFBIG";
  error.errno = -27;
  error.syscall = syscall;
  error.path = path;
  return error;
}
function assertNotDetached(parts, syscall, path, state) {
  if (state.router?.isDetached?.(parts.alias, parts.remotePath) !== true) return;
  const error = new Error(`EPERM: the remote workspace is detached, ${syscall} '${path}'`);
  error.code = "EPERM";
  error.errno = -1;
  error.syscall = syscall;
  error.path = path;
  throw error;
}
function statsOf(attrs, bigint) {
  const asNumber = (value) => {
    const number = typeof value === "number" && Number.isFinite(value) ? value : 0;
    return bigint === true ? BigInt(Math.trunc(number)) : number;
  };
  const asDate = (seconds) => new Date((typeof seconds === "number" ? seconds : 0) * 1e3);
  const flag = (name) => typeof attrs?.[name] === "function" ? () => attrs[name]() : () => false;
  const mtime = attrs?.mtime ?? 0;
  const atime = attrs?.atime ?? 0;
  return {
    size: asNumber(attrs?.size),
    mode: asNumber(attrs?.mode),
    uid: asNumber(attrs?.uid),
    gid: asNumber(attrs?.gid),
    ino: asNumber(attrs?.ino),
    dev: asNumber(attrs?.dev),
    nlink: asNumber(attrs?.nlink),
    atime: asDate(atime),
    mtime: asDate(mtime),
    ctime: asDate(mtime),
    birthtime: asDate(mtime),
    atimeMs: asNumber(atime * 1e3),
    mtimeMs: asNumber(mtime * 1e3),
    ctimeMs: asNumber(mtime * 1e3),
    birthtimeMs: asNumber(mtime * 1e3),
    isFile: flag("isFile"),
    isDirectory: flag("isDirectory"),
    isSymbolicLink: flag("isSymbolicLink"),
    isBlockDevice: flag("isBlockDevice"),
    isCharacterDevice: flag("isCharacterDevice"),
    isFIFO: flag("isFIFO"),
    isSocket: flag("isSocket")
  };
}
async function mkdirRemote(path, options, state) {
  const parts = remotePartsOf(path);
  const recursive = options?.recursive === true;
  const mode = typeof options?.mode === "number" ? options.mode : void 0;
  try {
    assertNotDetached(parts, "mkdir", path, state);
    await state.engine.withSftp(parts.alias, async (sftp) => {
      if (isWithinRemoteRoots(state.router.roots, parts)) {
        if (recursive) await sftpMkdirp(sftp, parts.remotePath, parts.displayPath, mode);
        else {
          if (await sftpStatOrNull(sftp, parts.remotePath) !== null) throw existsError("mkdir", path);
          await sftpMkdirStrict(sftp, parts.remotePath, parts.displayPath, mode);
        }
        return;
      }
      const existing = await sftpStatOrNull(sftp, parts.remotePath);
      if (existing !== null && typeof existing.isDirectory === "function" && existing.isDirectory()) return;
      assertWithinRemoteRoots(state.router.roots, parts);
    });
    state.router.invalidateRemote(parts.alias, parts.remotePath);
  } catch (error) {
    throw builtinError(error, "mkdir", path);
  }
}
function liveRecord(state, alias) {
  const record = state.engine?.pool?.get?.(alias);
  if (record === void 0 || record.broken === true) return void 0;
  return record;
}
function assumedDirectoryStats(bigint) {
  const zero = bigint === true ? 0n : 0;
  const epoch = /* @__PURE__ */ new Date(0);
  const yes = () => true;
  const no = () => false;
  return {
    size: zero,
    mode: zero,
    uid: zero,
    gid: zero,
    ino: zero,
    dev: zero,
    nlink: zero,
    atime: epoch,
    mtime: epoch,
    ctime: epoch,
    birthtime: epoch,
    atimeMs: zero,
    mtimeMs: zero,
    ctimeMs: zero,
    birthtimeMs: zero,
    isFile: no,
    isDirectory: yes,
    isSymbolicLink: no,
    isBlockDevice: no,
    isCharacterDevice: no,
    isFIFO: no,
    isSocket: no
  };
}
function coversMountedRoot(state, parts) {
  try {
    return isWithinRemoteRoots(state.router.roots, parts);
  } catch {
    return false;
  }
}
async function statRemote(path, options, state) {
  const parts = remotePartsOf(path);
  try {
    if (liveRecord(state, parts.alias) === void 0) {
      if (coversMountedRoot(state, parts)) return assumedDirectoryStats(options?.bigint === true);
      throw notFoundError("stat", path);
    }
    const attrs = await state.engine.withSftp(parts.alias, async (sftp) => await sftpStatOrNull(sftp, parts.remotePath));
    if (attrs === null) throw notFoundError("stat", path);
    return statsOf(attrs, options?.bigint === true);
  } catch (error) {
    throw builtinError(error, "stat", path);
  }
}
async function lstatRemote(path, options, state) {
  const parts = remotePartsOf(path);
  try {
    if (liveRecord(state, parts.alias) === void 0) {
      if (coversMountedRoot(state, parts)) return assumedDirectoryStats(options?.bigint === true);
      throw notFoundError("lstat", path);
    }
    const attrs = await state.engine.withSftp(parts.alias, async (sftp) => await sftpLstatOrNull(sftp, parts.remotePath));
    if (attrs === null) throw notFoundError("lstat", path);
    return statsOf(attrs, options?.bigint === true);
  } catch (error) {
    throw builtinError(error, "lstat", path);
  }
}
async function realpathRemote(path, options, state) {
  const parts = remotePartsOf(path);
  try {
    if (liveRecord(state, parts.alias) !== void 0 || coversMountedRoot(state, parts)) return parts.displayPath;
    throw notFoundError("realpath", path);
  } catch (error) {
    throw builtinError(error, "realpath", path);
  }
}
async function readdirRemote(path, options, state) {
  if (options?.recursive === true) {
    const unsupported = new Error(`ENOTSUP: recursive readdir is not supported for ssh:// paths, readdir '${path}'`);
    unsupported.code = "ENOTSUP";
    throw builtinError(unsupported, "readdir", path);
  }
  const withFileTypes = options?.withFileTypes === true;
  const encoding = typeof options === "string" ? options : typeof options?.encoding === "string" ? options.encoding : "utf8";
  try {
    const parts = remotePartsOf(path);
    assertNotDetached(parts, "readdir", path, state);
    const entries = await state.router.listRemoteEntries(parts.alias, parts.remotePath);
    if (withFileTypes) return entries.map((entry) => direntOf(path, entry.filename, entry.attrs));
    if (encoding === "buffer") return entries.map((entry) => Buffer.from(entry.filename));
    if (encoding === "utf8" || encoding === "utf-8") return entries.map((entry) => entry.filename);
    return entries.map((entry) => Buffer.from(entry.filename).toString(encoding));
  } catch (error) {
    throw builtinError(error, "readdir", path);
  }
}
function direntOf(parentPath, name, attrs) {
  const flag = (method) => typeof attrs?.[method] === "function" ? () => attrs[method]() === true : () => false;
  return {
    name,
    parentPath,
    isFile: flag("isFile"),
    isDirectory: flag("isDirectory"),
    isSymbolicLink: flag("isSymbolicLink"),
    isBlockDevice: flag("isBlockDevice"),
    isCharacterDevice: flag("isCharacterDevice"),
    isFIFO: flag("isFIFO"),
    isSocket: flag("isSocket")
  };
}
async function readRemoteWhole(parts, state) {
  assertNotDetached(parts, "read", parts.displayPath, state);
  return await state.engine.withSftp(parts.alias, async (sftp) => {
    const handle = await sftpOpenHandle(sftp, parts.remotePath, "r", parts.displayPath);
    try {
      return await sftpReadHandle(sftp, handle, 0, void 0, parts.displayPath);
    } finally {
      await sftpCloseHandle(sftp, handle);
    }
  });
}
async function readFileRemote(path, options, state) {
  try {
    const bytes = await readRemoteWhole(remotePartsOf(path), state);
    const encoding = typeof options === "string" ? options : options?.encoding;
    return encoding ? bytes.toString(encoding) : bytes;
  } catch (error) {
    throw builtinError(error, "readFile", path);
  }
}
async function putRemoteBytes(alias, remotePath, bytes, state, options) {
  const displayPath = formatRemotePath(alias, remotePath);
  assertNotDetached({ alias, remotePath, displayPath }, "copyFile", displayPath, state);
  await state.engine.withSftp(alias, async (sftp) => {
    if (options.fenced) await assertFencedRealpath(sftp, alias, remotePath, state.router.roots);
    await sftpMkdirp(sftp, remoteDirname(remotePath), displayPath);
    const handle = await sftpOpenHandle(sftp, remotePath, "w", displayPath, DEFAULT_REMOTE_FILE_MODE);
    try {
      await sftpWriteHandle(sftp, handle, bytes, displayPath);
    } finally {
      await sftpCloseHandle(sftp, handle);
    }
  }, { kind: "write" });
  state.router.invalidateRemote(alias, remotePath);
}
async function copyFileRemote(source, destination, mode, state) {
  if (typeof source !== "string" || typeof destination !== "string") {
    const error = new Error("copyFile requires source and destination path strings");
    error.code = "EINVAL";
    throw builtinError(error, "copyFile", String(source));
  }
  const sourceIsRemote = isRemotePath(source);
  try {
    const sourceParts = sourceIsRemote ? remotePartsOf(source) : void 0;
    const bytes = sourceParts !== void 0 ? await readRemoteWhole(sourceParts, state) : await fsPromises.readFile(source);
    if (isRemotePath(destination)) {
      const parts = remotePartsOf(destination);
      await putRemoteBytes(parts.alias, parts.remotePath, bytes, state, { fenced: true });
      return;
    }
    if (typeof mode === "number" && (mode & COPYFILE_EXCL) === COPYFILE_EXCL) {
      let exists = true;
      try {
        await state.originals.stat(destination);
      } catch {
        exists = false;
      }
      if (exists) throw existsError("copyfile", destination);
    }
    await fsPromises.writeFile(destination, bytes);
    const alias = sourceParts !== void 0 ? sourceParts.alias : mirrorTargetOf(destination)?.alias;
    if (alias !== void 0) {
      const mirror = remoteMirrorPath(destination, alias);
      if (mirror !== void 0) await putRemoteBytes(alias, mirror, bytes, state, { fenced: false });
    }
  } catch (error) {
    throw builtinError(error, "copyFile", source);
  }
}
async function openRemote(path, flags, mode, state) {
  const readOnly = typeof flags === "number" ? flags === 0 : READ_OPEN_FLAGS.has(String(flags ?? "r"));
  if (!readOnly) {
    const error = new Error(`cannot open "${path}": only read-only opens are bridged for remote ssh:// targets`);
    error.code = "EINVAL";
    throw builtinError(error, "open", path);
  }
  const parts = remotePartsOf(path);
  try {
    assertNotDetached(parts, "open", path, state);
    const record = await state.engine.acquire(parts.alias);
    record.idleAt = Date.now();
    return await readHandleOn(record, parts, path);
  } catch (error) {
    throw builtinError(error, "open", path);
  }
}
async function readHandleOn(record, parts, path, options = {}) {
  const readLimit = Number.isFinite(options.readLimit) ? options.readLimit : void 0;
  const remoteHandle = await sftpOpenHandle(record.sftp, parts.remotePath, "r", parts.displayPath);
  record.inFlight += 1;
  let position = 0;
  let closed = false;
  const fstat = async () => {
    try {
      return await withSftpTimeout(record.sftp, "fstat", path, (done) => record.sftp.fstat(remoteHandle, done));
    } catch (error) {
      throw builtinError(error, "fstat", path);
    }
  };
  return {
    async stat(options2) {
      return statsOf(await fstat(), options2?.bigint === true);
    },
    async read(buffer, offset = 0, length = buffer.length, at = null) {
      const want = Math.max(0, Math.min(length, OPEN_READ_CHUNK));
      const from = at === null || at === void 0 ? position : at;
      let bytesRead;
      try {
        const read = await withSftpTimeout(record.sftp, "read", path, (done) => {
          record.sftp.read(remoteHandle, buffer, offset, want, from, (error, bytes) => {
            if (error !== void 0 && error !== null) done(error);
            else done(null, bytes);
          });
        });
        bytesRead = read ?? 0;
      } catch (error) {
        throw builtinError(error, "read", path);
      }
      if (at === null || at === void 0) position = from + bytesRead;
      return { bytesRead, buffer };
    },
    async readFile() {
      if (readLimit !== void 0) {
        const attrs = await fstat();
        if (typeof attrs?.size === "number" && attrs.size > readLimit) throw tooLargeError("read", path);
      }
      return await sftpReadHandle(record.sftp, remoteHandle, 0, void 0, parts.displayPath);
    },
    async close() {
      if (closed) return;
      closed = true;
      await sftpCloseHandle(record.sftp, remoteHandle);
      record.inFlight -= 1;
      record.idleAt = Date.now();
    }
  };
}
function capturePartsOf(localPath, state) {
  const target = captureTargetOf(localPath, {
    generationOf: (alias) => Number(state.engine?.generationOf?.(alias)?.generation) || 0
  });
  if (target === void 0) return void 0;
  const parts = {
    alias: target.alias,
    remotePath: target.remotePath,
    displayPath: formatRemotePath(target.alias, target.remotePath)
  };
  return coversMountedRoot(state, parts) ? parts : void 0;
}
async function captureStats(parts, localPath, options, state, follow, syscall) {
  try {
    const record = liveRecord(state, parts.alias);
    if (record === void 0) return assumedDirectoryStats(options?.bigint === true);
    const attrs = await (follow ? sftpStatOrNull(record.sftp, parts.remotePath) : sftpLstatOrNull(record.sftp, parts.remotePath));
    if (attrs === null) throw notFoundError(syscall, localPath);
    return statsOf(attrs, options?.bigint === true);
  } catch (error) {
    throw builtinError(error, syscall, localPath);
  }
}
async function captureOpenRemote(parts, localPath, flags, mode, state) {
  const readOnly = typeof flags === "number" ? flags === 0 : READ_OPEN_FLAGS.has(String(flags ?? "r"));
  if (!readOnly) {
    const error = new Error(`cannot open "${localPath}": only read-only opens are bridged for learned remote paths`);
    error.code = "EINVAL";
    throw builtinError(error, "open", localPath);
  }
  try {
    assertNotDetached(parts, "open", parts.displayPath, state);
    const record = liveRecord(state, parts.alias);
    if (record === void 0) throw notFoundError("open", localPath);
    record.idleAt = Date.now();
    return await readHandleOn(record, parts, localPath, { readLimit: CAPTURE_READ_LIMIT });
  } catch (error) {
    throw builtinError(error, "open", localPath);
  }
}
async function captureReadFile(parts, localPath, options, state) {
  try {
    assertNotDetached(parts, "read", parts.displayPath, state);
    const record = liveRecord(state, parts.alias);
    if (record === void 0) throw notFoundError("open", localPath);
    const attrs = await sftpStatOrNull(record.sftp, parts.remotePath);
    if (attrs === null) throw notFoundError("open", localPath);
    if (typeof attrs.size === "number" && attrs.size > CAPTURE_READ_LIMIT) throw tooLargeError("read", localPath);
    const handle = await sftpOpenHandle(record.sftp, parts.remotePath, "r", parts.displayPath);
    let bytes;
    try {
      bytes = await sftpReadHandle(record.sftp, handle, 0, void 0, parts.displayPath);
    } finally {
      await sftpCloseHandle(record.sftp, handle);
    }
    const encoding = typeof options === "string" ? options : options?.encoding;
    return encoding ? bytes.toString(encoding) : bytes;
  } catch (error) {
    if (error?.code === "EFBIG") throw error;
    throw builtinError(error, "readFile", localPath);
  }
}
async function rmRemote(path, options, state) {
  if (isRemotePath(path)) {
    const parts = remotePartsOf(path);
    try {
      assertNotDetached(parts, "rm", path, state);
      assertWithinRemoteRoots(state.router.roots, parts);
      await state.engine.withSftp(parts.alias, async (sftp) => await assertFencedRealpath(sftp, parts.alias, parts.remotePath, state.router.roots, { includeLeaf: false, verb: "delete" }));
      const outcome = await state.engine.exec(parts.alias, `rm -rf -- ${shellQuote(parts.remotePath)}`, { origin: "fs" });
      if (!outcome.success) {
        throw new Error(outcome.stderr.trim() || outcome.error || `rm exited with code ${outcome.exitCode}`);
      }
      state.router.invalidateRemote(parts.alias, parts.remotePath);
    } catch (error) {
      throw builtinError(error, "rm", path);
    }
    return;
  }
  const target = mirrorTargetOf(path);
  if (target !== void 0) {
    try {
      const outcome = await state.engine.exec(target.alias, `rm -rf -- ${shellQuote(target.remotePath)}`, { origin: "fs" });
      if (!outcome.success) {
        state.logger?.warn?.(`ssh-workspace: could not remove remote scratch "${target.remotePath}" on ${target.alias}: ${outcome.stderr.trim() || outcome.error || outcome.exitCode}`);
      }
    } catch (error) {
      state.logger?.warn?.(`ssh-workspace: could not remove remote scratch "${target.remotePath}" on ${target.alias}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  try {
    const result = await state.originals.rm(path, options);
    if (target !== void 0) forgetMirrorAlias(path);
    return result;
  } catch (error) {
    throw builtinError(error, "rm", path);
  }
}
function tryParseRemotePath(spelling) {
  try {
    return parseRemotePath(unfoldRemoteSpelling(spelling));
  } catch {
    return void 0;
  }
}
function resolveRemoteSpelling(args, entry, state) {
  if (!args.some((arg) => isRemotePath(arg))) return void 0;
  let alias;
  let remotePath;
  let localReset;
  for (const arg of args) {
    if (typeof arg !== "string" || arg === "") continue;
    if (state.passthrough?.matches?.(arg) === true) {
      localReset = state.passthrough?.localSpelling?.(arg) ?? arg;
      continue;
    }
    if (isRemotePath(arg)) {
      const parsed = tryParseRemotePath(arg);
      if (parsed === void 0) return void 0;
      alias = parsed.alias;
      remotePath = parsed.remotePath;
      localReset = void 0;
      continue;
    }
    if (localReset !== void 0) {
      localReset = entry.resolve(localReset, arg);
      continue;
    }
    if (arg.startsWith("/")) {
      if (alias === void 0) continue;
      remotePath = normalizeRemotePath(arg);
      continue;
    }
    if (WINDOWS_ABSOLUTE_RE.test(arg)) {
      localReset = arg;
      continue;
    }
    if (alias === void 0) continue;
    remotePath = normalizeRemotePath(`${remotePath}/${arg}`);
  }
  if (localReset !== void 0) return entry.resolve(localReset);
  if (alias === void 0 || remotePath === void 0) return void 0;
  return formatRemotePath(alias, remotePath);
}
function joinRemoteSpelling(args) {
  const [first] = args;
  if (!isRemotePath(first)) return void 0;
  const parsed = tryParseRemotePath(first);
  if (parsed === void 0) return void 0;
  const tail = args.slice(1).filter((arg) => typeof arg === "string" && arg !== "").join("/");
  return tail === "" ? formatRemotePath(parsed.alias, parsed.remotePath) : formatRemotePath(parsed.alias, `${parsed.remotePath}/${tail}`);
}
function relativeRemoteSpelling(from, to, posixRelative, state) {
  const fromRemote = isRemotePath(from);
  const toRemote = isRemotePath(to);
  if (!fromRemote && !toRemote) return void 0;
  if (fromRemote && toRemote) {
    const base = tryParseRemotePath(from);
    const target = tryParseRemotePath(to);
    if (base === void 0 || target === void 0) return void 0;
    if (base.alias !== target.alias) return String(to);
    return posixRelative(base.remotePath, target.remotePath);
  }
  if (state.passthrough?.matches?.(to) === true) return to;
  if (fromRemote && typeof to === "string" && to.startsWith("/")) {
    const base = tryParseRemotePath(from);
    if (base === void 0) return void 0;
    return posixRelative(base.remotePath, to);
  }
  return typeof to === "string" ? to : void 0;
}
function installPathPatches(state) {
  const posixRelative = nodePath.posix.relative;
  const seen = /* @__PURE__ */ new Set();
  const entries = [];
  for (const surface of [nodePath, nodePath.win32, nodePath.posix]) {
    if (surface === void 0 || surface === null || seen.has(surface)) continue;
    seen.add(surface);
    entries.push({
      surface,
      isAbsolute: surface.isAbsolute,
      resolve: surface.resolve,
      join: surface.join,
      relative: surface.relative
    });
  }
  state.pathPatches = entries;
  for (const entry of entries) {
    const { surface } = entry;
    surface.isAbsolute = function isAbsolute(candidate) {
      if (isRemotePath(candidate)) return true;
      return entry.isAbsolute(candidate);
    };
    surface.resolve = function resolve(...args) {
      const remote = resolveRemoteSpelling(args, entry, state);
      return remote ?? entry.resolve.apply(surface, args);
    };
    surface.join = function join(...args) {
      const remote = joinRemoteSpelling(args);
      return remote ?? entry.join.apply(surface, args);
    };
    surface.relative = function relative(from, to) {
      const remote = relativeRemoteSpelling(from, to, posixRelative, state);
      return remote ?? entry.relative.call(surface, from, to);
    };
  }
}
const REMOTE_IMPLS = {
  mkdir: (args, state) => mkdirRemote(args[0], args[1], state),
  stat: (args, state) => statRemote(args[0], args[1], state),
  lstat: (args, state) => lstatRemote(args[0], args[1], state),
  readdir: (args, state) => readdirRemote(args[0], args[1], state),
  realpath: (args, state) => realpathRemote(args[0], args[1], state),
  open: (args, state) => openRemote(args[0], args[1], args[2], state),
  readFile: (args, state) => readFileRemote(args[0], args[1], state)
};
function installBuiltinBridge({ engine, router, logger, passthrough }) {
  const existing = globalThis[BRIDGE];
  if (existing !== void 0) {
    existing.engine = engine;
    existing.router = router;
    existing.logger = logger;
    existing.passthrough = passthrough;
    return existing;
  }
  const state = { engine, router, logger, passthrough, originals: {}, pathPatches: [], republish: syncBuiltinESMExports };
  for (const name of BRIDGED) {
    const original = fsPromises[name];
    if (typeof original !== "function") continue;
    state.originals[name] = original;
    fsPromises[name] = function(...args) {
      const primary = args[0];
      if (name === "copyFile") {
        if (typeof primary === "string" && isRemotePath(primary) || typeof args[1] === "string" && isRemotePath(args[1])) {
          return copyFileRemote(primary, args[1], args[2], state);
        }
        return original.apply(fsPromises, args);
      }
      if (typeof primary !== "string") return original.apply(fsPromises, args);
      if (name === "rm") {
        if (isRemotePath(primary) || mirrorTargetOf(primary) !== void 0) return rmRemote(primary, args[1], state);
        return original.apply(fsPromises, args);
      }
      if (!isRemotePath(primary)) {
        const capture = capturePartsOf(primary, state);
        if (capture !== void 0) {
          if (name === "stat") return captureStats(capture, primary, args[1], state, true, "stat");
          if (name === "lstat") return captureStats(capture, primary, args[1], state, false, "lstat");
          if (name === "open") return captureOpenRemote(capture, primary, args[1], args[2], state);
          if (name === "readFile") return captureReadFile(capture, primary, args[1], state);
        }
        return original.apply(fsPromises, args);
      }
      const impl = REMOTE_IMPLS[name];
      if (impl === void 0) return original.apply(fsPromises, args);
      return impl(args, state);
    };
  }
  installPathPatches(state);
  syncBuiltinESMExports();
  globalThis[BRIDGE] = state;
  logger?.info?.(`ssh-workspace: bridged node:fs/promises (${Object.keys(state.originals).join(", ")}) and node:path spellings for ssh:// targets`);
  return state;
}
function uninstallBuiltinBridge() {
  const state = globalThis[BRIDGE];
  if (state === void 0) return;
  for (const [name, original] of Object.entries(state.originals)) fsPromises[name] = original;
  for (const entry of state.pathPatches) {
    entry.surface.isAbsolute = entry.isAbsolute;
    entry.surface.resolve = entry.resolve;
    entry.surface.join = entry.join;
    entry.surface.relative = entry.relative;
  }
  syncBuiltinESMExports();
  delete globalThis[BRIDGE];
}
export {
  installBuiltinBridge,
  uninstallBuiltinBridge
};
