const READ_ONLY = "read-only";
const KNOWN_WRITE_MODES = Object.freeze(/* @__PURE__ */ new Set([READ_ONLY, "workspace-write", "danger-full-access"]));
function isRemoteTempPath(remotePath) {
  return remotePath === "/tmp" || remotePath.startsWith("/tmp/");
}
function writeModeRefusal(mode, target, verb = "write") {
  if (mode === void 0 || mode === null || mode === "") return void 0;
  if (mode === "danger-full-access" || mode === "workspace-write") return void 0;
  if (mode === READ_ONLY) {
    return `cannot ${verb} "${target}": file access denied under ${READ_ONLY} mode`;
  }
  return `cannot ${verb} "${target}": the session sandbox mode is "${String(mode)}", which this plugin does not recognise — the mutation was refused rather than run unconfined, because the local sandbox treats any mode outside {read-only, workspace-write, danger-full-access} as the strictest answer. This is not a mode you can switch to fix it; set the session to one of the three recognised modes.`;
}
function writeModeDenialReason(mode) {
  if (mode === void 0 || mode === null || mode === "") return void 0;
  if (mode === "danger-full-access" || mode === "workspace-write") return void 0;
  return mode === READ_ONLY ? "read-only" : "unrecognised-mode";
}
function sessionModeOf(ctx, session, parent) {
  return sessionPolicyOf(ctx, session, parent)?.mode;
}
function resolvePolicyService(ctx) {
  if (ctx === void 0 || ctx === null) return void 0;
  try {
    const viaGet = typeof ctx.get === "function" ? ctx.get("sandboxPolicy") : void 0;
    if (viaGet !== void 0 && viaGet !== null) return viaGet;
  } catch {
  }
  try {
    return ctx.sandboxPolicy;
  } catch {
    return void 0;
  }
}
function sessionPolicyOf(ctx, session, parent) {
  const policy = resolvePolicyService(ctx);
  if (policy === void 0 || policy === null || typeof policy.resolve !== "function") return void 0;
  try {
    const request = {};
    if (session !== void 0 && session !== null) request.session = session;
    if (typeof parent === "symbol") request.parent = parent;
    const resolved = policy.resolve(request);
    const mode = typeof resolved?.mode === "string" ? resolved.mode : READ_ONLY;
    const root = typeof resolved?.workspaceRoot === "string" && resolved.workspaceRoot !== "" ? resolved.workspaceRoot : void 0;
    const declaredExtras = resolved?.additionalWritableRoots;
    const declared = Array.isArray(declaredExtras) ? declaredExtras.filter((entry) => typeof entry === "string") : [];
    const sessionExtras = sessionExtraRemoteRootsOf(session, session?.id, root);
    const extras = [.../* @__PURE__ */ new Set([...declared, ...sessionExtras])];
    return {
      mode,
      ...root === void 0 ? {} : { workspaceRoot: root },
      ...extras.length === 0 ? {} : { additionalWritableRoots: extras }
    };
  } catch (error) {
    return {
      mode: READ_ONLY,
      unresolved: true,
      reason: error instanceof Error ? error.message : String(error)
    };
  }
}
function specModeOf(spec) {
  const mode = spec?.sandboxPolicy?.mode;
  return typeof mode === "string" && mode !== "" ? mode : void 0;
}
function remoteReadOnlyMessage(action, target, trouble) {
  const where = typeof target === "string" && target !== "" ? ` on ${target}` : "";
  if (typeof trouble?.reason === "string" && trouble.reason !== "") {
    return `cannot ${action}${where}: the session's sandbox policy could not be resolved (${trouble.reason}), so this remote command was refused rather than run unconfined. This is a wiring problem, not a mode you chose — switching the session mode will not help. The resolver needs the workspace path to read as absolute, which for an ssh:// workspace depends on the plugin's node:path patch having been installed at load time. Reading still works through read / glob / grep / ops_* (they use SFTP and need no command).`;
  }
  return `cannot ${action}${where}: the session sandbox mode is "${READ_ONLY}" and a remote command cannot be confined — the local file sandbox (bwrap / seatbelt / an ACL-restricted token) does not cross an SSH connection, so the remote command would run as the remote login user with that user's full permissions. Reading still works through read / glob / grep / ops_* (they use SFTP and need no command). To run commands here, switch this session to workspace-write or danger-full-access.`;
}
function workspaceWriteScopeRefusal(mode, scopeRoot, parts, extraRoots = []) {
  if (mode !== "workspace-write") return void 0;
  if (scopeRoot === void 0 || scopeRoot === null || scopeRoot === "") return void 0;
  const root = remotePartsOfSpelling(scopeRoot);
  if (root === void 0) return void 0;
  const target = normalizeRemoteSpelling(parts.remotePath);
  const granted = normalizedExtraRemoteRoots(extraRoots);
  if (root.alias !== parts.alias) {
    if (granted.some((extra) => extra.alias === parts.alias && isUnderRemoteRoot(extra.remotePath, target))) {
      return void 0;
    }
    return `cannot write "${parts.displayPath}": file access denied under workspace-write mode — this session's workspace is on host "${root.alias}", not on "${parts.alias}". With a tool that accepts \`sandbox_permissions\` (such as write/edit/apply_patch), retry this exact call once with \`sandbox_permissions: "danger-full-access"\` and a \`justification\` (approved for that one call only; the session stays in workspace-write). To keep writing here under workspace-write, add a directory on host "${parts.alias}" in Edit workspace and save and mount it. Either way the target must still be inside a MOUNTED workspace root on that host (mount one with ssh_workspace_mount; a mount alone is not a workspace-write directory grant).`;
  }
  if (isRemoteTempPath(target)) return void 0;
  if (isUnderRemoteRoot(root.remotePath, target)) return void 0;
  if (granted.some((extra) => extra.alias === root.alias && isUnderRemoteRoot(extra.remotePath, target))) {
    return void 0;
  }
  return `cannot write "${parts.displayPath}": file access denied under workspace-write mode — the session workspace is "${scopeRoot}", and workspace-write only permits writing inside it. With a tool that accepts \`sandbox_permissions\` (such as write/edit/apply_patch), retry this same call once with \`sandbox_permissions: "danger-full-access"\` and a \`justification\` (approved for that one call only; the session stays in workspace-write). To grant workspace-write access persistently, add this directory in Edit workspace, save and mount it. Either way the target must still be inside a MOUNTED workspace root (mount it with ssh_workspace_mount if it is not mounted yet; a mount alone is not a workspace-write directory grant). If you just added this directory in Edit workspace, save and mount it for this session to authorise it.`;
}
let activeRemoteSessionDirectories;
function otherRemoteDirectoriesOf(resourcePaths, scopeRoots, isUsable) {
  const scopes = (Array.isArray(scopeRoots) ? scopeRoots : []).map((value) => remotePartsOfSpelling(value)).filter((parts) => parts !== void 0);
  if (scopes.length === 0 || !Array.isArray(resourcePaths)) return [];
  const seen = /* @__PURE__ */ new Set();
  const candidates = [];
  for (const value of resourcePaths) {
    const parts = remotePartsOfSpelling(value);
    if (parts === void 0 || parts.remotePath === "/") continue;
    if (scopes.some((scope) => scope.alias === parts.alias && isUnderRemoteRoot(scope.remotePath, parts.remotePath))) continue;
    const key = `${parts.alias}\0${parts.remotePath}`;
    if (seen.has(key)) continue;
    if (typeof isUsable === "function" && isUsable(parts) !== true) continue;
    seen.add(key);
    candidates.push(parts);
  }
  const kept = candidates.filter((candidate, index) => !candidates.some(
    (other, otherIndex) => otherIndex !== index && other.alias === candidate.alias && isUnderRemoteRoot(other.remotePath, candidate.remotePath)
  ));
  return kept.map((parts) => `ssh://${parts.alias}${parts.remotePath}`);
}
function sessionCwdOf(workingDirectory, session, fallbackRoot) {
  try {
    const cwd = workingDirectory?.get?.(session);
    if (typeof cwd === "string" && cwd !== "") return cwd;
  } catch {
  }
  if (typeof session?.header?.cwd === "string" && session.header.cwd !== "") return session.header.cwd;
  return typeof fallbackRoot === "string" && fallbackRoot !== "" ? fallbackRoot : void 0;
}
function recordedEnvironmentIdOf(projections, session) {
  if (projections === void 0 || session === void 0) return void 0;
  try {
    const state = projections.stateOf?.(session, "environment");
    const id = typeof state === "string" ? state : state?.id;
    return typeof id === "string" && id !== "" ? id : void 0;
  } catch {
    return void 0;
  }
}
function defaultEnvironmentIdOf(registry, session) {
  try {
    const id = registry?.resolveBySession?.(session.id)?.defaultEnvironmentId;
    if (typeof id === "string" && id !== "") return id;
  } catch {
  }
  try {
    const entity = registry?.list?.().find((item) => Array.isArray(item?.sessionIds) && item.sessionIds.includes(session.id));
    const id = entity?.defaultEnvironmentId;
    return typeof id === "string" && id !== "" ? id : void 0;
  } catch {
    return void 0;
  }
}
function followedEnvironmentIdOf(options, session) {
  const recorded = recordedEnvironmentIdOf(options.projections, session);
  if (recorded !== void 0) return recorded;
  const own = defaultEnvironmentIdOf(options.registry, session);
  if (own !== void 0) return own;
  if (session.header?.origin === "subagent" && typeof session.header.parentSession === "string") {
    try {
      const creatorSession = options.agents?.get?.(session.header.parentSession)?.session;
      return recordedEnvironmentIdOf(options.projections, creatorSession);
    } catch {
      return void 0;
    }
  }
  return void 0;
}
function makeRemoteSessionDirectories(options = {}) {
  const { registry, isUsable } = options;
  const sessions = options.sessions;
  const forSessionInner = (session, fallbackRoot) => {
    if (session === void 0 || session === null) return [];
    const cwd = sessionCwdOf(options.workingDirectory, session, fallbackRoot);
    if (remotePartsOfSpelling(cwd) === void 0) return [];
    const id = followedEnvironmentIdOf(options, session);
    if (id === void 0) return [];
    let resources;
    try {
      const environment = registry?.environments?.get?.(id);
      resources = Array.isArray(environment?.resources) ? environment.resources.map((r) => r?.path) : [];
    } catch {
      return [];
    }
    return otherRemoteDirectoriesOf(resources, [cwd, session.header?.cwd], isUsable);
  };
  return {
    forSession: (session, fallbackRoot) => {
      try {
        return forSessionInner(session, fallbackRoot);
      } catch {
        return [];
      }
    },
    forSessionId: (sessionId, fallbackRoot) => {
      if (typeof sessionId !== "string" || sessionId === "") return [];
      let session;
      try {
        session = sessions?.get?.(sessionId);
      } catch {
        session = void 0;
      }
      try {
        return session === void 0 ? [] : forSessionInner(session, fallbackRoot);
      } catch {
        return [];
      }
    }
  };
}
function installRemoteSessionDirectories(directories) {
  const previous = activeRemoteSessionDirectories;
  activeRemoteSessionDirectories = directories;
  return () => {
    if (activeRemoteSessionDirectories === directories) activeRemoteSessionDirectories = previous;
  };
}
function sessionExtraRemoteRootsOf(session, sessionId, scopeRoot) {
  const active = activeRemoteSessionDirectories;
  if (active === void 0) return [];
  try {
    const roots = session !== void 0 && session !== null ? active.forSession(session, scopeRoot) : active.forSessionId(sessionId, scopeRoot);
    return normalizedExtraRemoteRoots(roots).map((parts) => `ssh://${parts.alias}${parts.remotePath}`);
  } catch {
    return [];
  }
}
function otherDirectoriesPromptText(directories, hostExtraRoots = []) {
  if (!Array.isArray(directories) || directories.length === 0) return "";
  const alreadyListed = new Set(Array.isArray(hostExtraRoots) ? hostExtraRoots : []);
  const missing = directories.filter((entry) => !alreadyListed.has(entry));
  return missing.length === 0 ? "" : `Other directories of this session: ${JSON.stringify(missing)}.`;
}
function writeScopeRootOf(policy) {
  const root = policy?.workspaceRoot;
  if (typeof root !== "string" || root === "") return void 0;
  return remotePartsOfSpelling(root) === void 0 ? void 0 : root;
}
function extraRemoteRootsOf(policy) {
  const declared = policy?.additionalWritableRoots;
  const roots = normalizedExtraRemoteRoots(Array.isArray(declared) ? declared : []);
  return roots.map((parts) => `ssh://${parts.alias}${parts.remotePath}`);
}
function normalizedExtraRemoteRoots(extraRoots) {
  if (!Array.isArray(extraRoots)) return [];
  const seen = /* @__PURE__ */ new Set();
  const roots = [];
  for (const entry of extraRoots) {
    const parts = remotePartsOfSpelling(entry);
    if (parts === void 0 || parts.remotePath === "/") continue;
    const key = `${parts.alias}\0${parts.remotePath}`;
    if (seen.has(key)) continue;
    seen.add(key);
    roots.push(parts);
  }
  return roots;
}
function remotePartsOfSpelling(value) {
  if (typeof value !== "string" || !value.startsWith("ssh://")) return void 0;
  const match = /^ssh:\/\/([^/]+)(\/.*)?$/u.exec(value);
  if (match === null) return void 0;
  return { alias: match[1], remotePath: normalizeRemoteSpelling(match[2]) };
}
function normalizeRemoteSpelling(raw) {
  const segments = [];
  for (const segment of String(raw ?? "/").split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return `/${segments.join("/")}`;
}
function isUnderRemoteRoot(parent, child) {
  if (child === parent) return true;
  return child.startsWith(parent === "/" ? "/" : `${parent}/`);
}
function assertRemoteCommandAllowed(mode, action, target) {
  const resolved = typeof mode === "object" && mode !== null ? mode : void 0;
  const effective = resolved !== void 0 ? resolved.mode : mode;
  const trouble = resolved?.unresolved === true ? { reason: resolved.reason } : void 0;
  if (effective === void 0 || effective === null || effective === "") return;
  if (effective !== READ_ONLY && KNOWN_WRITE_MODES.has(effective)) return;
  throw new Error(effective === READ_ONLY ? remoteReadOnlyMessage(action, target, trouble) : remoteUnknownModeMessage(action, target, effective));
}
function remoteUnknownModeMessage(action, target, mode) {
  const where = typeof target === "string" && target !== "" ? ` on ${target}` : "";
  return `cannot ${action}${where}: the session sandbox mode is "${String(mode)}", which this plugin does not recognise — the remote command was refused rather than run unconfined, because the local sandbox confines any mode outside {read-only, workspace-write, danger-full-access} rather than treating it as full access. Set the session to one of the three recognised modes. Reading still works through read / glob / grep / ops_*.`;
}
export {
  READ_ONLY,
  assertRemoteCommandAllowed,
  extraRemoteRootsOf,
  installRemoteSessionDirectories,
  makeRemoteSessionDirectories,
  otherDirectoriesPromptText,
  otherRemoteDirectoriesOf,
  remoteReadOnlyMessage,
  remoteUnknownModeMessage,
  sessionExtraRemoteRootsOf,
  sessionModeOf,
  sessionPolicyOf,
  specModeOf,
  workspaceWriteScopeRefusal,
  writeModeDenialReason,
  writeModeRefusal,
  writeScopeRootOf
};
