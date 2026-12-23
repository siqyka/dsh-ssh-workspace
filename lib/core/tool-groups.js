const LOCAL_TOOL_GROUP_IDS = Object.freeze(["entry", "workspace", "shell", "transfer", "forward"]);
const TOOL_GROUPS = Object.freeze({
  entry: Object.freeze({ tools: Object.freeze(["ssh_workspace_hosts", "ssh_workspace_mount", "ssh_workspace_exec", "ssh_workspace_status"]) }),
  workspace: Object.freeze({ tools: Object.freeze(["ssh_workspace_unmount", "ssh_workspace_enable"]) }),
  shell: Object.freeze({ tools: Object.freeze(["ssh_workspace_shell"]) }),
  transfer: Object.freeze({ tools: Object.freeze(["ssh_workspace_transfer"]) }),
  forward: Object.freeze({ tools: Object.freeze(["ssh_workspace_forward", "ssh_workspace_unforward", "ssh_workspace_reverse_forward"]) })
});
const DEFAULT_LOCAL_TOOL_GROUPS = Object.freeze([]);
function groupOfTool(name) {
  for (const id of LOCAL_TOOL_GROUP_IDS) {
    if (TOOL_GROUPS[id].tools.includes(name)) return id;
  }
  return void 0;
}
function normalizeLocalToolGroups(value) {
  if (!Array.isArray(value)) return [...DEFAULT_LOCAL_TOOL_GROUPS];
  const chosen = new Set(value.filter((id) => typeof id === "string" && LOCAL_TOOL_GROUP_IDS.includes(id)));
  return LOCAL_TOOL_GROUP_IDS.filter((id) => chosen.has(id));
}
function validateLocalToolGroups(value) {
  if (!Array.isArray(value)) {
    return { ok: false, error: "localToolGroups must be an array of group ids" };
  }
  for (const id of value) {
    if (typeof id !== "string" || !LOCAL_TOOL_GROUP_IDS.includes(id)) {
      return { ok: false, error: `localToolGroups contains an unknown group ${JSON.stringify(id) ?? String(id)}` };
    }
  }
  return { ok: true, value: normalizeLocalToolGroups(value) };
}
function localToolEnabled(name, enabledGroups) {
  const group = groupOfTool(name);
  if (group === void 0) return false;
  return Array.isArray(enabledGroups) && enabledGroups.includes(group);
}
export {
  DEFAULT_LOCAL_TOOL_GROUPS,
  LOCAL_TOOL_GROUP_IDS,
  TOOL_GROUPS,
  groupOfTool,
  localToolEnabled,
  normalizeLocalToolGroups,
  validateLocalToolGroups
};
