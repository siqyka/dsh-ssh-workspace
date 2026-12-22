/**
 * Capability groups for the SSH workspace tools in LOCAL DSH sessions.
 *
 * `ssh://` sessions always receive every tool. A local session only receives
 * the tools in the groups the user enabled. All five groups are switched by
 * the user independently; the default selection is the `entry` group only
 * (discover hosts, mount, run remote commands, check status), and unchecking
 * everything leaves a local session with no SSH tools at all. `ssh://`
 * sessions are never filtered.
 *
 * The table is deliberately dependency-free: both the host's preference rules
 * and the tool registration paths read it, and the client mirrors the group
 * order in its settings panel.
 *
 * @module @shiqyka/dsh-ssh-workspace/tool-groups
 */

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

/** Default local-session selection: the entry group only. */
export const DEFAULT_LOCAL_TOOL_GROUPS = Object.freeze(['entry'])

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
 * Unknown ids are dropped, duplicates are removed, and the result follows the
 * panel order. An empty array is a real choice (all groups off) and stays
 * empty; only a non-array value degrades to the default. Writes go through
 * {@link validateLocalToolGroups} first.
 *
 * @param {unknown} value - stored or requested groups.
 * @returns {string[]} canonical group ids.
 */
export function normalizeLocalToolGroups (value) {
  if (!Array.isArray(value)) return [...DEFAULT_LOCAL_TOOL_GROUPS]
  const chosen = new Set(value.filter(id => typeof id === 'string' && LOCAL_TOOL_GROUP_IDS.includes(id)))
  return LOCAL_TOOL_GROUP_IDS.filter(id => chosen.has(id))
}

/**
 * Strict validation for a preference write: unknown ids and non-arrays are
 * refused instead of silently normalised. Every group is optional, so an
 * empty list (no local SSH tools) is valid.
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
  return { ok: true, value: normalizeLocalToolGroups(value) }
}

/**
 * Whether one tool should be visible in a local session with these groups.
 *
 * An unknown tool is hidden, and no group is implicitly enabled: the caller's
 * list is the user's complete choice (possibly empty).
 *
 * @param {string} name - tool name.
 * @param {unknown} enabledGroups - enabled group ids.
 * @returns {boolean} true when visible in a local session.
 */
export function localToolEnabled (name, enabledGroups) {
  const group = groupOfTool(name)
  if (group === undefined) return false
  return Array.isArray(enabledGroups) && enabledGroups.includes(group)
}
