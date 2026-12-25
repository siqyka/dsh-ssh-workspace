const SSH_SCHEME = "ssh";
const REMOTE_RE = /^ssh:\/\/([^/]+)(\/.*)$/u;
function parseRemotePath(path) {
  if (typeof path !== "string" || !path.startsWith(`${SSH_SCHEME}://`)) return void 0;
  const match = REMOTE_RE.exec(path);
  if (match === null) {
    throw new Error(`not a remote workspace path: ${JSON.stringify(path)} — expected ssh://<alias>/<absolute-remote-path>`);
  }
  const [, alias, remotePath] = match;
  return { alias, remotePath: normalizeRemotePath(remotePath) };
}
function isRemotePath(path) {
  return typeof path === "string" && path.startsWith(`${SSH_SCHEME}://`);
}
const NESTED_REMOTE = `/${SSH_SCHEME}://`;
function unfoldRemoteSpelling(path) {
  if (typeof path !== "string" || !path.startsWith(`${SSH_SCHEME}://`)) return path;
  const cut = path.lastIndexOf(NESTED_REMOTE);
  if (cut === -1) return path;
  const tail = path.slice(cut + 1);
  return REMOTE_RE.test(tail) ? tail : path;
}
function normalizeRemotePath(path) {
  if (typeof path !== "string" || path === "") throw new Error("remote path must be a non-empty string");
  if (!path.startsWith("/")) throw new Error(`remote path must be absolute: ${JSON.stringify(path)}`);
  const segments = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return `/${segments.join("/")}`;
}
function formatRemotePath(alias, remotePath) {
  const normalized = normalizeRemotePath(remotePath);
  return `${SSH_SCHEME}://${alias}${normalized}`;
}
function resolveRemoteShellWorkdir(workdir, options = {}) {
  if (typeof workdir !== "string" || workdir === "") return { kind: "local" };
  if (isRemotePath(workdir)) {
    const parts = parseRemotePath(workdir.replace(/\\/gu, "/"));
    return { kind: "remote", workdir: formatRemotePath(parts.alias, parts.remotePath) };
  }
  const sessionCwd = options?.sessionCwd;
  if (typeof sessionCwd !== "string" || !isRemotePath(sessionCwd)) return { kind: "local" };
  if (!workdir.startsWith("/") || workdir.includes("\\")) return { kind: "local" };
  if (typeof options.isLocalPassthrough === "function") {
    let passthrough;
    try {
      passthrough = options.isLocalPassthrough(workdir) === true;
    } catch {
      return { kind: "local" };
    }
    if (passthrough) return { kind: "local" };
  }
  const session = parseRemotePath(sessionCwd);
  return { kind: "remote", workdir: formatRemotePath(session.alias, normalizeRemotePath(workdir)) };
}
function formatRemoteFileUrl(remotePath) {
  const normalized = normalizeRemotePath(remotePath);
  return `file://${normalized.split("/").map(encodeURIComponent).join("/")}`;
}
function isRemotePathUnder(parent, child) {
  const root = normalizeRemotePath(parent);
  const target = normalizeRemotePath(child);
  if (target === root) return true;
  return target.startsWith(root === "/" ? "/" : `${root}/`);
}
function remoteBasename(remotePath) {
  const normalized = normalizeRemotePath(remotePath);
  if (normalized === "/") return "/";
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}
function remoteDirname(remotePath) {
  const normalized = normalizeRemotePath(remotePath);
  if (normalized === "/") return "/";
  const cut = normalized.lastIndexOf("/");
  return cut <= 0 ? "/" : normalized.slice(0, cut);
}
function isInsideAnyRemoteWorkspace(workspacePaths, alias, remotePath) {
  if (workspacePaths === void 0 || workspacePaths === null) return false;
  for (const candidate of workspacePaths) {
    let parsed;
    try {
      parsed = parseRemotePath(candidate);
    } catch {
      continue;
    }
    if (parsed === void 0 || parsed.alias !== alias) continue;
    if (isRemotePathUnder(parsed.remotePath, remotePath)) return true;
  }
  return false;
}
function isDetachedTarget(disabledPaths, servedRoots, alias, remotePath) {
  const target = normalizeRemotePath(remotePath);
  if (!isInsideAnyRemoteWorkspace(disabledPaths, alias, target)) return false;
  return !isInsideAnyRemoteWorkspace(servedRoots, alias, target);
}
function workspaceEntityPath(entity, registry) {
  if (entity === null || typeof entity !== "object") return void 0;
  try {
    if (typeof entity.path === "string") return entity.path;
  } catch {
  }
  let environmentId;
  try {
    environmentId = entity.defaultEnvironmentId;
  } catch {
    return void 0;
  }
  if (typeof environmentId !== "string") return void 0;
  try {
    const environments = registry?.environments;
    const mainDirectory = environments?.mainDirectory;
    if (typeof mainDirectory === "function") {
      const resolved = mainDirectory.call(environments, environmentId);
      if (typeof resolved === "string") return resolved;
    }
  } catch {
  }
  try {
    const environment = registry?.environments?.get?.(environmentId);
    const resourcePath = environment?.resources?.[0]?.path;
    if (typeof resourcePath === "string") return resourcePath;
  } catch {
  }
  return void 0;
}
export {
  formatRemoteFileUrl,
  formatRemotePath,
  isDetachedTarget,
  isInsideAnyRemoteWorkspace,
  isRemotePath,
  isRemotePathUnder,
  normalizeRemotePath,
  parseRemotePath,
  remoteBasename,
  remoteDirname,
  resolveRemoteShellWorkdir,
  unfoldRemoteSpelling,
  workspaceEntityPath
};
