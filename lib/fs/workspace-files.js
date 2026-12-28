import { posix as posixPath } from "node:path";
import { formatRemotePath, isRemotePath, normalizeRemotePath, parseRemotePath, unfoldRemoteSpelling } from "../core/protocol.js";
import { requirePeer } from "../core/peers.js";
const WORKSPACE_FILES_SEAM = "PATCH-workspace-files";
const BRIDGE = /* @__PURE__ */ Symbol.for("dsh-ssh-workspace.workspace-files-bridge");
const DEFAULT_CONFIG = Object.freeze({
  maxBytes: 2 * 1024 * 1024,
  maxFileBytes: 32 * 1024 * 1024,
  maxLines: 5e3,
  maxEntries: 2e3
});
const SEARCH_DEFAULTS = Object.freeze({ maxResults: 512, maxEntries: 1e5, timeoutMs: 3e4 });
const VCS_NAMES = /* @__PURE__ */ new Set([".git", ".svn", ".hg", ".bzr", ".jj", ".sl"]);
const IGNORE_FILE_MAX_BYTES = 256 * 1024;
let probedRemoteError = false;
let RemoteErrorClass = null;
function workspaceError(code, message, details = {}, options) {
  if (!probedRemoteError) {
    probedRemoteError = true;
    try {
      const loaded = requirePeer("@deepseek-ai/dsh-typert-protocol");
      if (typeof loaded?.RemoteError === "function") RemoteErrorClass = loaded.RemoteError;
    } catch {
    }
  }
  if (RemoteErrorClass !== null) return new RemoteErrorClass(code, message, details, options);
  const error = new Error(message, options);
  error.name = "RemoteError";
  error.code = code;
  error.details = details;
  error.isDSHRemoteError = true;
  return error;
}
function capOf(service, key) {
  const value = service?.config?.[key];
  return Number.isSafeInteger(value) && value >= 1 ? value : DEFAULT_CONFIG[key];
}
function searchCapOf(service, key) {
  const value = service?.config?.search?.[key];
  return Number.isSafeInteger(value) && value >= 1 ? value : SEARCH_DEFAULTS[key];
}
function integerAtLeast(value, min, name) {
  if (!Number.isSafeInteger(value) || value < min) {
    throw workspaceError("gateway/bad-request", `${name} must be a safe integer of at least ${min}`);
  }
  return value;
}
function remoteLocationPath(location) {
  if (location === null || typeof location !== "object" || typeof location.path !== "string") return void 0;
  const unfolded = unwrapNestedRemoteSpelling(unfoldRemoteSpelling(location.path));
  return isRemotePath(unfolded) ? unfolded : void 0;
}
function unwrapNestedRemoteSpelling(spelling) {
  if (!isRemotePath(spelling)) return spelling;
  let current = spelling;
  let inner = current.indexOf("ssh://", 6);
  while (inner !== -1) {
    current = current.slice(inner);
    inner = current.indexOf("ssh://", 6);
  }
  return current;
}
function parseRemoteSpelling(rawPath) {
  let parsed;
  try {
    parsed = parseRemotePath(unwrapNestedRemoteSpelling(unfoldRemoteSpelling(rawPath)));
  } catch (cause) {
    throw workspaceError("gateway/bad-request", `invalid ssh:// location path: ${String(cause?.message ?? cause)}`, {}, { cause });
  }
  if (parsed === void 0) throw workspaceError("gateway/bad-request", "path must be a remote ssh:// path", { path: rawPath });
  return {
    alias: parsed.alias,
    remotePath: normalizeRemotePath(parsed.remotePath),
    sshPath: formatRemotePath(parsed.alias, parsed.remotePath)
  };
}
function relativeUnderRoot(root, target) {
  if (root === "/") return target.replace(/^\/+/u, "");
  if (target === root) return "";
  return target.slice(root.length).replace(/^\/+/u, "");
}
function underRoot(root, target) {
  return target === root || target.startsWith(root === "/" ? "/" : `${root}/`);
}
function remoteRootsForAlias(ctx, scope, alias) {
  const found = /* @__PURE__ */ new Set();
  const addRoot = (candidate) => {
    if (typeof candidate !== "string" || candidate === "") return;
    const unfolded = unfoldRemoteSpelling(candidate);
    if (!isRemotePath(unfolded)) return;
    try {
      const parsed = parseRemotePath(unfolded);
      if (parsed !== void 0 && parsed.alias === alias) found.add(normalizeRemotePath(parsed.remotePath));
    } catch {
    }
  };
  const scopeRoots = Array.isArray(scope?.roots) ? scope.roots : [];
  for (const binding of scopeRoots) addRoot(binding?.rootDir);
  if (found.size === 0 && typeof scope?.sessionId === "string") {
    try {
      const session = ctx?.sessions?.get?.(scope.sessionId) ?? ctx?.get?.("sessions")?.get?.(scope.sessionId);
      addRoot(session?.header?.cwd);
      const live = ctx?.get?.("workingDirectory")?.get?.(session);
      addRoot(live);
    } catch {
    }
  }
  return [...found];
}
function authorizeRemoteWorkspacePath(ctx, scope, location, rawPath = location?.path) {
  if (location?.hostId !== void 0) {
    if (typeof location.hostId !== "string" || location.hostId.length === 0 || location.hostId.includes("\0")) {
      throw workspaceError("gateway/bad-request", "hostId must be a non-empty string when provided");
    }
    throw workspaceError("workspace-file/host-not-authorized", `ssh:// locations cannot use execution host "${location.hostId}"`, { host: location.hostId });
  }
  const target = parseRemoteSpelling(rawPath);
  const roots = remoteRootsForAlias(ctx, scope, target.alias);
  const matched = roots.filter((root) => underRoot(root, target.remotePath)).sort((a, b) => b.length - a.length);
  if (matched.length === 0) {
    throw workspaceError("workspace-file/outside-workspace", `"${rawPath}" is outside the Session's authorized roots on host "${target.alias}"`, { path: rawPath });
  }
  return { ...target, root: matched[0], relative: relativeUnderRoot(matched[0], target.remotePath) };
}
function hasFsCode(error, code) {
  return typeof error === "object" && error !== null && error.code === code;
}
function rethrowAsWorkspaceError(error, path, limit) {
  if (error?.isDSHRemoteError === true) throw error;
  if (hasFsCode(error, "FS_NOT_FOUND")) throw workspaceError("workspace-file/not-found", `no entry at "${path}"`, { path }, { cause: error });
  if (hasFsCode(error, "FS_NOT_TEXT")) throw workspaceError("workspace-file/not-text", `"${path}" is not a text file`, { path }, { cause: error });
  if (hasFsCode(error, "FS_NOT_REGULAR_FILE")) throw workspaceError("workspace-file/not-regular-file", `"${path}" is not a regular file`, { path }, { cause: error });
  if (hasFsCode(error, "FS_TOO_LARGE")) throw workspaceError("workspace-file/too-large", `"${path}" exceeds the ${String(limit)} byte cap`, { path, limit }, { cause: error });
  throw error;
}
async function guardedFs(path, limit, run) {
  try {
    return await run();
  } catch (error) {
    rethrowAsWorkspaceError(error, path, limit);
  }
}
async function locateRemoteFile(fs, auth, signal) {
  const path = auth.sshPath;
  const entry = await guardedFs(path, void 0, () => fs.lstat(path, void 0, signal));
  if (entry === void 0 || entry === null) throw workspaceError("workspace-file/not-found", `no entry at "${path}"`, { path });
  if (entry.type !== "file") throw workspaceError("workspace-file/not-regular-file", `"${path}" is a ${String(entry.type)}`, { path, kind: entry.type });
  const target = await guardedFs(path, void 0, () => fs.resolve(path, { signal }));
  const info = await guardedFs(path, void 0, () => fs.stat(target, signal));
  if (info === void 0 || info === null) throw workspaceError("workspace-file/not-found", `no entry at "${path}"`, { path });
  if (info.type !== "file") throw workspaceError("workspace-file/not-regular-file", `"${path}" is a ${String(info.type)}`, { path, kind: info.type });
  return { target, info };
}
function resolvePage(service, range = {}) {
  const maxLines = capOf(service, "maxLines");
  const offset = range.offset === void 0 ? 1 : integerAtLeast(range.offset, 1, "offset");
  const limit = range.limit === void 0 ? maxLines : integerAtLeast(range.limit, 1, "limit");
  if (limit > maxLines) throw workspaceError("gateway/bad-request", `limit must be at most ${maxLines}`);
  return { offset, limit };
}
function resolveWindow(service, range, path) {
  const maxBytes = capOf(service, "maxBytes");
  const offset = range.offset === void 0 ? 0 : integerAtLeast(range.offset, 0, "offset");
  const length = range.length === void 0 ? maxBytes : integerAtLeast(range.length, 1, "length");
  if (offset + length > Number.MAX_SAFE_INTEGER) throw workspaceError("gateway/bad-request", "offset plus length must stay a safe integer");
  if (length > maxBytes) throw workspaceError("workspace-file/too-large", `${length} bytes of "${path}" exceed the ${maxBytes} byte cap`, { path, limit: maxBytes });
  return { offset, length };
}
function createPageCutter(offset, limit, maxBytes, path) {
  const last = offset + limit - 1;
  const lines = [];
  let current = "";
  let bytes = 0;
  let lineNumber = 1;
  let stopped = false;
  const admit = (size) => {
    bytes += size;
    if (bytes > maxBytes) throw workspaceError("workspace-file/too-large", `lines ${offset}-${last} of "${path}" exceed the ${maxBytes} byte cap`, { path, limit: maxBytes });
  };
  const complete = () => {
    if (lines.length > 0) admit(1);
    lines.push(current);
    current = "";
  };
  return {
    get stopped() {
      return stopped;
    },
    consume(chunk) {
      let position = 0;
      while (position < chunk.length) {
        if (lineNumber > last) {
          stopped = true;
          return;
        }
        const newline = chunk.indexOf("\n", position);
        const segment = newline === -1 ? chunk.slice(position) : chunk.slice(position, newline);
        if (lineNumber >= offset) {
          admit(Buffer.byteLength(segment, "utf8"));
          current += segment;
        }
        if (newline === -1) break;
        if (lineNumber >= offset) complete();
        lineNumber += 1;
        position = newline + 1;
      }
    },
    finish() {
      if (!stopped && current.length > 0) complete();
      return { text: lines.join("\n"), lines: lines.length, eof: !stopped };
    }
  };
}
async function cutPage(chunks, offset, limit, maxBytes, path) {
  const cutter = createPageCutter(offset, limit, maxBytes, path);
  for await (const chunk of await chunks) {
    cutter.consume(chunk);
    if (cutter.stopped) break;
  }
  return cutter.finish();
}
function statFields(sshPath, info) {
  return {
    absolutePath: sshPath,
    version: String(info.version),
    ...typeof info.size === "number" ? { bytes: info.size } : {}
  };
}
async function listTypeOf(fs, child, signal) {
  const type = child?.type;
  if (type === "file" || type === "directory" || type === "other") return type;
  if (type !== "symlink") return "other";
  try {
    const info = await fs.stat(child.target, signal);
    if (info?.type === "file" || info?.type === "directory") return info.type;
  } catch {
  }
  return "other";
}
async function resolveDirectoryTarget(fs, auth, signal) {
  const entry = await guardedFs(auth.sshPath, void 0, () => fs.lstat(auth.sshPath, void 0, signal));
  if (entry === void 0 || entry === null) throw workspaceError("workspace-file/not-found", `no entry at "${auth.sshPath}"`, { path: auth.sshPath });
  const target = await guardedFs(auth.sshPath, void 0, () => fs.resolve(auth.sshPath, { signal }));
  if (entry.type !== "directory") {
    if (entry.type !== "symlink") throw workspaceError("workspace-file/not-directory", `"${auth.sshPath}" is a ${String(entry.type)}`, { path: auth.sshPath });
    const resolvedInfo = await guardedFs(auth.sshPath, void 0, () => fs.stat(target, signal));
    if (resolvedInfo?.type !== "directory") throw workspaceError("workspace-file/not-directory", `"${auth.sshPath}" is not a directory`, { path: auth.sshPath });
  }
  return target;
}
function makeListMethod(ctx, service, getFs, originalFn) {
  return async function list(scope, location, signal) {
    const remote = remoteLocationPath(location);
    if (remote === void 0) return originalFn.apply(this, arguments);
    const auth = authorizeRemoteWorkspacePath(ctx, scope, location);
    const fs = getFs();
    const target = await resolveDirectoryTarget(fs, auth, signal);
    const children = await guardedFs(auth.sshPath, void 0, () => fs.listDir(target, signal));
    const maxEntries = capOf(service, "maxEntries");
    const truncated = children.length > maxEntries;
    const entries = [];
    for (const child of children.slice(0, maxEntries)) {
      const type = await listTypeOf(fs, child, signal);
      entries.push({
        name: String(child?.name ?? ""),
        type,
        ...type === "file" && typeof child?.size === "number" ? { size: child.size } : {}
      });
    }
    return { path: auth.relative, entries, truncated };
  };
}
function makeStatMethod(ctx, service, getFs, originalFn) {
  return async function stat(scope, location, signal) {
    const remote = remoteLocationPath(location);
    if (remote === void 0) return originalFn.apply(this, arguments);
    const auth = authorizeRemoteWorkspacePath(ctx, scope, location);
    const { info } = await locateRemoteFile(getFs(), auth, signal);
    return statFields(auth.sshPath, info);
  };
}
function makeReadMethod(ctx, service, getFs, originalFn) {
  return async function read(scope, location, range, signal) {
    const remote = remoteLocationPath(location);
    if (remote === void 0) return originalFn.apply(this, arguments);
    const auth = authorizeRemoteWorkspacePath(ctx, scope, location);
    const page = resolvePage(service, range);
    const { target, info } = await locateRemoteFile(getFs(), auth, signal);
    const maxBytes = capOf(service, "maxBytes");
    let cut;
    if (page.offset === 1 && typeof info.size === "number" && info.size <= maxBytes) {
      cut = await guardedFs(auth.sshPath, maxBytes, async () => {
        const data = await getFs().readByteRange(target, { offset: 0, length: info.size }, signal);
        let text;
        try {
          text = new TextDecoder("utf-8", { fatal: true }).decode(data);
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          throw workspaceError("workspace-file/not-text", `"${auth.sshPath}" is not a text file`, { path: auth.sshPath }, { cause: error });
        }
        const cutter = createPageCutter(page.offset, page.limit, maxBytes, auth.sshPath);
        cutter.consume(text);
        return cutter.finish();
      });
    } else {
      cut = await guardedFs(auth.sshPath, maxBytes, async () => cutPage(getFs().streamText(target, signal), page.offset, page.limit, maxBytes, auth.sshPath));
    }
    if (cut.text.includes("\0")) throw workspaceError("workspace-file/not-text", `"${auth.sshPath}" contains NUL bytes`, { path: auth.sshPath });
    return { offset: page.offset, ...cut, ...statFields(auth.sshPath, info) };
  };
}
function resolveByteTarget(ctx, scope, location, options) {
  if (options.baseFile === void 0) return authorizeRemoteWorkspacePath(ctx, scope, location);
  const baseAuth = authorizeRemoteWorkspacePath(ctx, scope, { hostId: location?.hostId, path: unfoldRemoteSpelling(String(options.baseFile)) });
  const relative = String(location?.path ?? "").replace(/\\/g, "/");
  if (relative.length === 0 || relative.startsWith("/") || /^[a-z][a-z\d+.-]*:/iu.test(relative) || relative.includes("\0")) {
    throw workspaceError("gateway/bad-request", "path must be relative when baseFile is provided");
  }
  const resolvedPosix = posixPath.resolve(posixPath.dirname(baseAuth.remotePath), relative);
  return authorizeRemoteWorkspacePath(ctx, scope, location, formatRemotePath(baseAuth.alias, resolvedPosix));
}
function makeReadBytesMethod(ctx, service, getFs, originalFn) {
  return async function readBytes(scope, location, options, signal) {
    const directRemote = remoteLocationPath(location);
    const baseRemote = options?.baseFile === void 0 ? void 0 : remoteLocationPath({ path: options.baseFile });
    if (directRemote !== void 0 && baseRemote === void 0 && options?.baseFile !== void 0) {
      return originalFn.apply(this, arguments);
    }
    const remote = directRemote ?? (baseRemote !== void 0 ? options.baseFile : void 0);
    if (remote === void 0) return originalFn.apply(this, arguments);
    const opts = options ?? {};
    const auth = resolveByteTarget(ctx, scope, location, opts);
    const fs = getFs();
    const maxFileBytes = capOf(service, "maxFileBytes");
    const maxBytes = capOf(service, "maxBytes");
    const window = opts.range === void 0 ? void 0 : resolveWindow(service, opts.range, remote);
    const { target, info } = await locateRemoteFile(fs, auth, signal);
    if (window !== void 0) {
      const data2 = await guardedFs(auth.sshPath, maxBytes, () => fs.readByteRange(target, window, signal));
      const eof = info.size === void 0 ? data2.length < window.length : window.offset + data2.length >= info.size;
      return { ...statFields(auth.sshPath, info), offset: window.offset, data: data2, eof };
    }
    const data = await guardedFs(auth.sshPath, maxFileBytes, () => fs.readBytes(target, signal, maxFileBytes));
    return { ...statFields(auth.sshPath, info), offset: 0, data, eof: true };
  };
}
function makeChangePayload(fs, auth, signal) {
  return guardedFs(auth.sshPath, void 0, () => fs.stat(auth.target, signal)).then((info) => info !== void 0 && info !== null ? { absolutePath: auth.sshPath, version: String(info.version) } : { absolutePath: auth.sshPath, absent: true });
}
function makeChangesMethod(ctx, service, getFs, originalFn) {
  return async function* changes(scope, location, signal) {
    const remote = remoteLocationPath(location);
    if (remote === void 0) {
      yield* originalFn.apply(this, arguments);
      return;
    }
    const auth = authorizeRemoteWorkspacePath(ctx, scope, location);
    const fs = getFs();
    const target = await guardedFs(auth.sshPath, void 0, () => fs.resolve(auth.sshPath, { signal }));
    auth.target = target;
    const queue = [];
    let wake = null;
    let watchError = null;
    const push = (item) => {
      queue.push(item);
      const resume = wake;
      wake = null;
      resume?.();
    };
    let unwatch;
    try {
      unwatch = await fs.watch(target, (cause) => {
        if (cause !== void 0 && cause !== null) {
          watchError = cause;
          push(null);
          return;
        }
        push(true);
      }, signal);
    } catch (error) {
      throw workspaceError("workspace-file/watch-unsupported", `cannot watch "${remote}": ${String(error?.message ?? error)}`, { path: remote }, { cause: error });
    }
    const onAbort = () => push(null);
    signal?.addEventListener?.("abort", onAbort, { once: true });
    try {
      yield { kind: "ready" };
      while (signal?.aborted !== true) {
        while (queue.length > 0) {
          queue.shift();
          if (watchError !== null) {
            throw workspaceError("workspace-file/watch-unsupported", String(watchError?.message ?? watchError), { path: remote }, { cause: watchError });
          }
          if (signal?.aborted === true) return;
          yield { kind: "change", change: await makeChangePayload(fs, auth, signal) };
        }
        if (signal?.aborted === true) return;
        await new Promise((resolve) => {
          wake = resolve;
        });
      }
    } finally {
      signal?.removeEventListener?.("abort", onAbort);
      try {
        await unwatch?.();
      } catch {
      }
    }
  };
}
function globBodyToRegex(body) {
  let out = "";
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === "*") {
      if (body[i + 1] === "*") {
        i += 1;
        if (body[i + 1] === "/") {
          out += "(?:.*/)?";
          i += 1;
        } else out += ".*";
      } else out += "[^/]*";
    } else if (ch === "?") out += "[^/]";
    else out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return out;
}
function parseIgnoreRules(baseRel, text) {
  const rules = [];
  for (const rawLine of String(text).split(/\r?\n/u)) {
    const line = rawLine.replace(/\s+$/u, "");
    if (line === "" || line.startsWith("#")) continue;
    const negate = line.startsWith("!");
    let body = negate ? line.slice(1) : line.replace(/^\\(?=[#!])/u, "");
    const dirOnly = body.endsWith("/");
    if (dirOnly) body = body.slice(0, -1);
    const anchored = body.startsWith("/") || body.includes("/");
    if (body.startsWith("/")) body = body.slice(1);
    if (body === "") continue;
    rules.push({ baseRel, negate, dirOnly, anchored, re: new RegExp(`^${globBodyToRegex(body)}$`, "u") });
  }
  return rules;
}
function isGitIgnored(relPath, isDir, rules) {
  const slash = relPath.lastIndexOf("/");
  const name = slash === -1 ? relPath : relPath.slice(slash + 1);
  let ignored = false;
  for (const rule of rules) {
    const candidate = rule.anchored ? rule.baseRel === "" ? relPath : relPath.startsWith(`${rule.baseRel}/`) ? relPath.slice(rule.baseRel.length + 1) : null : name;
    if (candidate !== null && (!rule.dirOnly || isDir) && rule.re.test(candidate)) ignored = !rule.negate;
  }
  return ignored;
}
function excludedByPath(rel, name, excludedPaths) {
  for (const raw of excludedPaths) {
    const value = raw.replace(/\/+$/u, "");
    if (value === "") continue;
    if (value.includes("/")) {
      if (rel === value || rel.startsWith(`${value}/`)) return true;
    } else if (name === value) return true;
  }
  return false;
}
async function readIgnoreFile(fs, child, signal) {
  try {
    const bytes = await fs.readBytes(child.target, signal, IGNORE_FILE_MAX_BYTES);
    return Buffer.from(bytes).toString("utf8");
  } catch {
    return "";
  }
}
async function readGitInfoExclude(fs, rootTarget, signal) {
  try {
    const gitEntry = (await fs.listDir(rootTarget, signal)).find((child) => child?.name === ".git" && child?.type === "directory");
    if (gitEntry === void 0) return "";
    const infoEntry = (await fs.listDir(gitEntry.target, signal)).find((child) => child?.name === "info" && child?.type === "directory");
    if (infoEntry === void 0) return "";
    const excludeEntry = (await fs.listDir(infoEntry.target, signal)).find((child) => child?.name === "exclude" && child?.type === "file");
    return excludeEntry === void 0 ? "" : await readIgnoreFile(fs, excludeEntry, signal);
  } catch {
    return "";
  }
}
function createSearchCollector(spec) {
  const needle = spec.query.toLowerCase();
  const byPath = spec.query.includes("/");
  const entries = /* @__PURE__ */ new Map();
  let listed = 0;
  const admit = (path, type) => {
    const name = path.slice(path.lastIndexOf("/") + 1);
    if ((byPath ? path : name).toLowerCase().includes(needle)) entries.set(path, { path, type });
  };
  return {
    collect(path) {
      if (listed === spec.maxEntries) return false;
      admit(path, "file");
      let end = path.lastIndexOf("/");
      while (end > 0) {
        admit(path.slice(0, end), "directory");
        end = path.lastIndexOf("/", end - 1);
      }
      listed += 1;
      return true;
    },
    finish(incomplete) {
      const matches = [...entries.values()].sort((a, b) => a.path.split("/").length - b.path.split("/").length || (a.path < b.path ? -1 : 1));
      return { matches: matches.slice(0, spec.maxResults), truncated: matches.length > spec.maxResults, incomplete };
    }
  };
}
async function scanSearchDirectory(fs, item, spec, signal, collector) {
  const label = item.rel === "" ? spec.rootSshPath : `${spec.rootSshPath}/${item.rel}`;
  const children = await guardedFs(label, void 0, () => fs.listDir(item.target, signal));
  children.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const rules = [...item.rules];
  if (spec.respectGitignore) {
    const ignoreChild = children.find((child) => child?.name === ".gitignore" && child?.type === "file");
    if (ignoreChild !== void 0) rules.push(...parseIgnoreRules(item.rel, await readIgnoreFile(fs, ignoreChild, signal)));
  }
  const next = [];
  for (const child of children) {
    const name = String(child?.name ?? "");
    if (name === "" || name === "." || name === ".." || name.includes("/") || VCS_NAMES.has(name)) continue;
    if (!spec.includeHidden && name.startsWith(".")) continue;
    const type = child?.type;
    if (type !== "file" && type !== "directory") continue;
    const rel = item.rel === "" ? name : `${item.rel}/${name}`;
    if (excludedByPath(rel, name, spec.excludedPaths)) continue;
    if (spec.respectGitignore && isGitIgnored(rel, type === "directory", rules)) continue;
    if (type === "directory") next.push({ rel, target: child.target, rules });
    else if (!collector.collect(rel)) return { next, stopped: true };
  }
  return { next, stopped: false };
}
async function runRemoteSearch(fs, rootTarget, spec, signal) {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Error("search timeout")), spec.timeoutMs);
  const combined = signal === void 0 ? timeout.signal : AbortSignal.any([signal, timeout.signal]);
  const checkAbort = () => {
    if (timeout.signal.aborted) {
      throw workspaceError("workspace-file/search-failed", "Workspace file search timed out; narrow the workspace or increase search.timeoutMs", {});
    }
    combined.throwIfAborted();
  };
  try {
    let rootRules = [];
    if (spec.respectGitignore) rootRules = parseIgnoreRules("", await readGitInfoExclude(fs, rootTarget, combined));
    const collector = createSearchCollector(spec);
    const queue = [{ rel: "", target: rootTarget, rules: rootRules }];
    let incomplete = false;
    while (queue.length > 0) {
      checkAbort();
      const scan = await scanSearchDirectory(fs, queue.shift(), spec, combined, collector);
      if (scan.stopped) {
        incomplete = true;
        break;
      }
      queue.push(...scan.next);
    }
    checkAbort();
    return collector.finish(incomplete);
  } finally {
    clearTimeout(timer);
  }
}
function makeSearchMethod(ctx, service, getFs, originalFn) {
  return async function search(scope, location, request, signal) {
    const remote = remoteLocationPath(location);
    if (remote === void 0 || typeof request?.query !== "string") return originalFn.apply(this, arguments);
    const query = request.query.trim();
    if (query.length === 0) throw workspaceError("gateway/bad-request", "query must not be blank", {});
    signal?.throwIfAborted?.();
    const auth = authorizeRemoteWorkspacePath(ctx, scope, location);
    const spec = {
      rootSshPath: auth.sshPath,
      query,
      excludedPaths: Array.isArray(request.excludedPaths) ? request.excludedPaths.filter((p) => typeof p === "string" && p !== "") : [],
      includeHidden: request.includeHidden === true,
      respectGitignore: request.respectGitignore === true,
      maxResults: searchCapOf(service, "maxResults"),
      maxEntries: searchCapOf(service, "maxEntries"),
      timeoutMs: searchCapOf(service, "timeoutMs")
    };
    const fs = getFs();
    const rootTarget = await resolveDirectoryTarget(fs, auth, signal);
    return runRemoteSearch(fs, rootTarget, spec, signal);
  };
}
const WRAPPERS = {
  list: makeListMethod,
  stat: makeStatMethod,
  read: makeReadMethod,
  readBytes: makeReadBytesMethod,
  changes: makeChangesMethod,
  search: makeSearchMethod
};
const ORIGINALS = /* @__PURE__ */ Symbol.for("dsh-ssh-workspace.workspace-files-originals");
function installWorkspaceFilesBridge(ctx, options = {}) {
  let service;
  try {
    service = ctx?.get?.("workspaceFiles");
  } catch {
    service = void 0;
  }
  if (service === void 0 || service === null || typeof service.list !== "function") return void 0;
  if (service[BRIDGE] !== void 0) return service;
  const getFs = options.fs !== void 0 ? () => options.fs : () => {
    try {
      return ctx.get("fs");
    } catch {
      return void 0;
    }
  };
  const captured = {};
  for (const name of Object.keys(WRAPPERS)) {
    captured[name] = { fn: service[name], ownDescriptor: Object.getOwnPropertyDescriptor(service, name) };
  }
  Object.defineProperty(service, ORIGINALS, { value: captured, writable: false, configurable: true, enumerable: false });
  Object.defineProperty(service, BRIDGE, { value: true, writable: false, configurable: true, enumerable: false });
  for (const [name, factory] of Object.entries(WRAPPERS)) {
    Object.defineProperty(service, name, {
      value: factory(ctx, service, getFs, captured[name].fn),
      writable: true,
      configurable: true,
      enumerable: false
    });
  }
  return service;
}
function uninstallWorkspaceFilesBridge(service) {
  if (service === void 0 || service === null || service[BRIDGE] === void 0) return;
  const captured = service[ORIGINALS] ?? {};
  for (const [name, entry] of Object.entries(captured)) {
    if (entry.ownDescriptor === void 0) delete service[name];
    else Object.defineProperty(service, name, entry.ownDescriptor);
  }
  delete service[ORIGINALS];
  delete service[BRIDGE];
}
export {
  WORKSPACE_FILES_SEAM,
  authorizeRemoteWorkspacePath,
  installWorkspaceFilesBridge,
  remoteLocationPath,
  remoteRootsForAlias,
  uninstallWorkspaceFilesBridge,
  unwrapNestedRemoteSpelling
};
