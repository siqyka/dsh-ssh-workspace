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
function sessionModeOf(ctx, session) {
  return sessionPolicyOf(ctx, session)?.mode;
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
function sessionPolicyOf(ctx, session) {
  const policy = resolvePolicyService(ctx);
  if (policy === void 0 || policy === null || typeof policy.resolve !== "function") return void 0;
  try {
    const resolved = policy.resolve(session === void 0 || session === null ? {} : { session });
    const mode = typeof resolved?.mode === "string" ? resolved.mode : READ_ONLY;
    const root = typeof resolved?.workspaceRoot === "string" && resolved.workspaceRoot !== "" ? resolved.workspaceRoot : void 0;
    return root === void 0 ? { mode } : { mode, workspaceRoot: root };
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
function workspaceWriteScopeRefusal(mode, scopeRoot, parts) {
  if (mode !== "workspace-write") return void 0;
  if (scopeRoot === void 0 || scopeRoot === null || scopeRoot === "") return void 0;
  const root = remotePartsOfSpelling(scopeRoot);
  if (root === void 0) return void 0;
  const target = normalizeRemoteSpelling(parts.remotePath);
  if (root.alias !== parts.alias) {
    return `cannot write "${parts.displayPath}": file access denied under workspace-write mode — this session's workspace is on host "${root.alias}", not on "${parts.alias}". With a tool that accepts \`sandbox_permissions\` (such as write/edit/apply_patch), retry this exact call once with \`sandbox_permissions: "danger-full-access"\` and a \`justification\` (approved for that one call only; the session stays in workspace-write). The target must still be inside a MOUNTED workspace root on that host (mount one with ssh_workspace_mount).`;
  }
  if (isRemoteTempPath(target)) return void 0;
  if (!isUnderRemoteRoot(root.remotePath, target)) {
    return `cannot write "${parts.displayPath}": file access denied under workspace-write mode — the session workspace is "${scopeRoot}", and workspace-write only permits writing inside it. With a tool that accepts \`sandbox_permissions\` (such as write/edit/apply_patch), retry this same call once with \`sandbox_permissions: "danger-full-access"\` and a \`justification\` (approved for that one call only; the session stays in workspace-write). Either way the target must still be inside a MOUNTED workspace root (mount it with ssh_workspace_mount if it is not mounted yet).`;
  }
  return void 0;
}
function writeScopeRootOf(policy) {
  const root = policy?.workspaceRoot;
  if (typeof root !== "string" || root === "") return void 0;
  return remotePartsOfSpelling(root) === void 0 ? void 0 : root;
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
  remoteReadOnlyMessage,
  remoteUnknownModeMessage,
  sessionModeOf,
  sessionPolicyOf,
  specModeOf,
  workspaceWriteScopeRefusal,
  writeModeDenialReason,
  writeModeRefusal,
  writeScopeRootOf
};
