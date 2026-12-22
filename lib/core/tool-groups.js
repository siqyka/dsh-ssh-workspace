/**
 * Capability groups for the SSH workspace tools in LOCAL DSH sessions.
 *
 * `ssh://` sessions always receive every tool. A local session only receives
 * the tools in the groups the user enabled, with one hard rule: the `entry`
 * group is always on, so a local session can still discover hosts, mount a
 * remote folder, run a remote command and check status. Every optional group
 * is off by default to keep the local tool list small.
 *
 * The table is deliberately dependency-free: both the host's preference rules
 * and the tool registration paths read it, and the client mirrors the group
 * order in its settings panel.
 *
 * @module @shiqyka/dsh-ssh-workspace/tool-groups
 */

/** The one group that cannot be switched off. */
export const REQUIRED_LOCAL_TOOL_GROUP = 'entry'

/** Every selectable group, in the order the panel presents them. */
export const LOCAL_TOOL_GROUP_IDS = Object.freeze(['entry', 'workspace', 'shell', 'transfer', 'forward'])

/** Groups mapped to the tools each one contributes. */
export const TOOL_GROUPS = Object.freeze({
  entry: Object.freeze({ tools: Object.freeze(['ssh_workspace_hosts', 'ssh_workspace_mount', 'ssh_workspace_exec', 'ssh_workspace_status']) }),
  workspace: Object.freeze({ tools: Object.freeze(['ssh_workspace_unmount', 'ssh_workspace_enable']) }),
  shell: Object.freeze({ tools: Object.freeze(['ssh_workspace_shell']) }),
  transfer: Object.freeze({ tools: Object.freeze(['ssh_workspace_transfer']) }),
  forward: Object.freeze({ tools: Object.freeze(['ssh_workspace_forward', 'ssh_workspace_unforward', 'ssh_workspace_reverse_forward']) }),
})

/** Default local-session selection: the required entry group only. */
export const DEFAULT_LOCAL_TOOL_GROUPS = Object.freeze([REQUIRED_LOCAL_TOOL_GROUP])

/**
 * The group a tool belongs to, or undefined for an unknown tool name.
 *
 * @param {string} name - a `ssh_workspace_*` tool name.
 * @returns {string|undefined} group id.
 */
export function groupOfTool (name) {
  for (const id of LOCAL_TOOL_GROUP_IDS) {
    if (TOOL_GROUPS[id].tools.includes(name)) return id
  }
  return undefined
}

/**
 * Canonicalise a groups list read from storage or a request.
 *
 * Unknown ids are dropped, duplicates are removed, the result follows the
 * panel order, and the required `entry` group is always present. This is the
 * tolerant reader: bad saved data degrades to the default instead of breaking
 * plugin activation. Writes go through {@link validateLocalToolGroups} first.
 *
 * @param {unknown} value - stored or requested groups.
 * @returns {string[]} canonical group ids.
 */
export function normalizeLocalToolGroups (value) {
  if (!Array.isArray(value)) return [...DEFAULT_LOCAL_TOOL_GROUPS]
  const chosen = new Set(value.filter(id => typeof id === 'string' && LOCAL_TOOL_GROUP_IDS.includes(id)))
  chosen.add(REQUIRED_LOCAL_TOOL_GROUP)
  return LOCAL_TOOL_GROUP_IDS.filter(id => chosen.has(id))
}

/**
 * Strict validation for a preference write: unknown ids, non-arrays and a
 * missing required group are refused instead of silently normalised.
 *
 * @param {unknown} value - requested group ids.
 * @returns {{ok: true, value: string[]} | {ok: false, error: string}} verdict.
 */
export function validateLocalToolGroups (value) {
  if (!Array.isArray(value)) {
    return { ok: false, error: 'localToolGroups must be an array of group ids' }
  }
  for (const id of value) {
    if (typeof id !== 'string' || !LOCAL_TOOL_GROUP_IDS.includes(id)) {
      return { ok: false, error: `localToolGroups contains an unknown group ${JSON.stringify(id) ?? String(id)}` }
    }
  }
  if (!value.includes(REQUIRED_LOCAL_TOOL_GROUP)) {
    return { ok: false, error: `localToolGroups must include the required group "${REQUIRED_LOCAL_TOOL_GROUP}"` }
  }
  return { ok: true, value: normalizeLocalToolGroups(value) }
}

/**
 * Whether one tool should be visible in a local session with these groups.
 *
 * The required group is always visible even when the supplied list is stale or
 * malformed; an unknown tool is hidden rather than silently offered by default.
 *
 * @param {string} name - tool name.
 * @param {unknown} enabledGroups - enabled group ids.
 * @returns {boolean} true when visible in a local session.
 */
export function localToolEnabled (name, enabledGroups) {
  const group = groupOfTool(name)
  if (group === undefined) return false
  if (group === REQUIRED_LOCAL_TOOL_GROUP) return true
  return Array.isArray(enabledGroups) && enabledGroups.includes(group)
}
