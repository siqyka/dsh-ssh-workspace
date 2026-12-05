/**
 * Environment variables the remote execution halves may re-export.
 *
 * A remote shell script is not a local spawn: every entry becomes an `export`
 * line in a command string, so forwarding "every valid name" turns any ambient
 * secret into remote process state and audit text. The policy is therefore an
 * allowlist, shared by the shell and subprocess bridges so the two channels
 * cannot drift.
 *
 * The prefixes cover the facts these bridges actually need: DSH session
 * metadata, Git selectors/locale controls used by the host tools, and the
 * terminal colour hints a command may consult. Everything else is omitted.
 *
 * @module @shiqyka/dsh-ssh-workspace/core/remote-env
 */

/** Prefixes whose variables are safe to re-export as a group. */
const REMOTE_ENV_PREFIXES = Object.freeze(['DSH_', 'GIT_', 'LC_'])

/** Exact names that are not covered by a prefix. */
const REMOTE_ENV_NAMES = Object.freeze(new Set([
  'LANG',
  'LANGUAGE',
  'TERM',
  'COLORTERM',
  'NO_COLOR',
  'FORCE_COLOR',
  'CLICOLOR',
  'CLICOLOR_FORCE',
]))

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/u

/**
 * Whether one environment variable may cross the SSH boundary.
 *
 * @param {string} name - the variable name.
 * @returns {boolean} true when the name is in the explicit policy.
 */
export function isRemoteEnvName (name) {
  if (typeof name !== 'string' || !ENV_NAME_RE.test(name)) return false
  if (REMOTE_ENV_NAMES.has(name)) return true
  return REMOTE_ENV_PREFIXES.some(prefix => name.startsWith(prefix))
}

/**
 * Collect the allowed entries from one or more environment objects.
 *
 * `undefined` values are omitted rather than stringified: Node's local spawn
 * treats them as "leave unset", and a remote `export KEY='undefined'` is the
 * opposite. Later sources win in iteration order, matching object layering.
 *
 * @param {...(object | undefined | null)} sources - environment objects.
 * @returns {Array<[string, unknown]>} allowed key/value pairs.
 */
export function remoteEnvEntries (...sources) {
  const entries = []
  for (const source of sources) {
    if (source === undefined || source === null || typeof source !== 'object') continue
    for (const [key, value] of Object.entries(source)) {
      if (value === undefined) continue
      if (!isRemoteEnvName(key)) continue
      entries.push([key, value])
    }
  }
  return entries
}
