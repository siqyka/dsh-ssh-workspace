/**
 * Durable, editable host store.
 *
 * Shared `dsh-ssh.json` (`{ version: 1, hosts: [...] }`) with DSH's SSH tooling;
 * unknown fields survive rewrites. Own sections: `knownHosts`, `pendingHostKeys`,
 * `secrets`, `forwards`, `workspaces`, `disabledAliases` (~/.ssh/config switch
 * state; that file is never rewritten), `preferences`, `autoConnect`.
 *
 * Store and key live in `$DSH_HOME/dsh-ssh-workspace/` (legacy `$DSH_HOME`
 * paths stay readable). Secrets are AES-256-GCM under an owner-only random
 * key, decrypted only to configure a connection, never returned to the browser.
 *
 * @module @shiqyka/dsh-ssh-workspace/store
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { writeFileAtomic } from '../core/atomic-write.js'
import { LockError, withFileLock as withCoreFileLock } from '../core/file-lock.js'
import { VAULT_ERROR, VAULT_UNAVAILABLE, createSecretVault } from './secret-vault.js'
import { DEFAULT_PREFERENCES, DEFAULT_TRANSFER_POLICY, EDITOR_FONT_MAX, EDITOR_FONT_MIN, FILE_VIEW_MODES, TRANSFER_POLICIES, clampFontSize, preferencesOf } from './preferences.js'
import { normalizeLocalToolGroups } from '../core/tool-groups.js'
import { isValidHostKeyType } from '../core/shared.js'
import { checkJumpChain, normalizeJumpChain, parseJumpChain } from './ssh-config.js'
import {
  AUDIT_CAPACITY,
  AUDIT_DISK_BYTES_DEFAULT,
  AUDIT_DISK_BYTES_MAX,
  AUDIT_DISK_BYTES_MIN,
  AUDIT_MAX_CAPACITY,
  AUDIT_MIN_CAPACITY,
} from '../engine/audit-limits.js'

/**
 * Retention assumed when the store has never been written, or when what it holds
 * is not a number the ring accepts. The ring's own default, for one source.
 */
export const DEFAULT_AUDIT_RETENTION = AUDIT_CAPACITY

// Re-exported so callers keep reaching the preference rules through the store
// (they are one subject), while the rules themselves stay dependency-free for
// the HTTP route and the tests to import without the peer packages.
export { DEFAULT_PREFERENCES, EDITOR_FONT_MAX, EDITOR_FONT_MIN, FILE_VIEW_MODES, clampFontSize, fontSizeInRange, preferencesOf } from './preferences.js'
export { VAULT_ERROR, VAULT_UNAVAILABLE, createSecretVault } from './secret-vault.js'

/**
 * The DSH home the store and its key file both live under.
 *
 * One resolver, because the two files must agree: a key written beside one
 * `$DSH_HOME` and read beside another is indistinguishable from a lost key, and
 * the error it produces ("does not match the key it was written with") sends the
 * reader looking for a key rotation that never happened.
 *
 */
function dshHome () {
  const home = process.env.DSH_HOME
  return typeof home === 'string' && home !== '' ? home : join(homedir(), '.dsh')
}

/**
 * The plugin-private subdirectory under `$DSH_HOME`.
 *
 * The editable store, its key and the command audit file all live here so they
 * sit together and stay out of the root `$DSH_HOME` namespace that DSH itself
 * owns. Created on first write; older installs that still keep their files in
 * the root are read through the legacy fallbacks below.
 */
function workspaceDir () {
  return join(dshHome(), 'dsh-ssh-workspace')
}

/**
 * Private scratch directory for OS-vault state (the Windows DPAPI blob).
 * Kept apart from the key file: it holds a wrapped key, never the key itself.
 */
function vaultDataDir () {
  return join(workspaceDir(), 'vault')
}

/**
 * Absolute path the host store is WRITTEN to (the new, private location).
 *
 * Reads also consult {@link legacyStorePath} so an install created by an older
 * version keeps working without a manual file move; the first write migrates
 * the document to this path.
 */
function storePath () {
  return join(workspaceDir(), 'dsh-ssh.json')
}

/** Absolute path the older releases kept the store at (read-only fallback). */
function legacyStorePath () {
  return join(dshHome(), 'dsh-ssh.json')
}

/**
 * A store failure carrying WHY it failed: HTTP status depends on whether the
 * caller can fix the request (4xx) or the store is unusable (5xx). Callers
 * branch on `code`; message text is for the user.
 *
 * @param {string} code - STORE_INVALID / STORE_CONFLICT / STORE_UNREADABLE.
 * @returns {Error} the error to throw.
 */
function storeError (message, code) {
  return Object.assign(new Error(message), { code })
}

/** How long a vault availability probe may answer `/status` polls. */
const VAULT_AVAILABILITY_TTL_MS = 30_000

/** One-line reason text from a thrown value, without stack noise. */
function errorMessageOf (error) {
  return error instanceof Error ? error.message : String(error)
}

/** The request asked for something the store cannot express. */
const STORE_INVALID = 'STORE_INVALID'
/** The request collides with what is already stored. */
const STORE_CONFLICT = 'STORE_CONFLICT'
/** The stored document itself cannot be used. */
const STORE_UNREADABLE = 'STORE_UNREADABLE'

/**
 * Run `write` under the shared cross-process file lock.
 *
 * The lock protocol lives in `core/file-lock.js`; this wrapper only maps its
 * refusal to the store's own error code, which is what the panel and the
 * routes already branch on.
 */
function withFileLock (path, write) {
  try {
    return withCoreFileLock(path, write, { label: 'host store' })
  } catch (error) {
    if (error instanceof LockError) throw storeError(error.message, STORE_UNREADABLE)
    throw error
  }
}

/** Aliases travel through paths and shells; keep them boring. */
const ALIAS_PATTERN = /^[^\s/\\*?"]+$/u

/**
 * Validate one alias.
 *
 * @returns {string | undefined} the problem, or undefined when valid.
 */
function validateAlias (alias) {
  if (typeof alias !== 'string' || alias === '') return 'alias is required'
  if (alias.length > 64) return 'alias must be at most 64 characters'
  if (alias.startsWith('-')) return 'alias must not start with "-"'
  if (!ALIAS_PATTERN.test(alias)) return 'alias must not contain whitespace, slashes, quotes, or wildcards'
  return undefined
}

/**
 * Validate a complete store entry (after normalization).
 *
 * @returns {string[]} human-readable problems; empty when valid.
 */
function validateHostEntry (entry) {
  const problems = []
  const aliasError = validateAlias(entry?.alias)
  if (aliasError !== undefined) problems.push(aliasError)
  if (typeof entry?.host !== 'string' || entry.host.trim() === '') problems.push('host is required')
  if (!Number.isInteger(entry?.port) || entry.port < 1 || entry.port > 65535) problems.push('port must be an integer between 1 and 65535')
  if (typeof entry?.user !== 'string' || entry.user.trim() === '') problems.push('user is required')
  const auth = entry?.auth
  if (auth?.kind === 'key') {
    if (!isNonEmptyString(auth.keyPath)) problems.push('a private key path is required for key auth')
  } else if (auth?.kind !== 'password' && auth?.kind !== 'agent') {
    // Password auth carries no secret on the entry any more, so its presence is
    // checked where the secret is resolved (see requiredSecret).
    problems.push('auth kind must be one of key, password, agent')
  }
  for (const flag of ['agentForward', 'compress']) {
    if (entry?.[flag] !== undefined && typeof entry[flag] !== 'boolean') problems.push(`${flag} must be a boolean when present`)
  }
  if (entry?.defaultDir !== undefined) {
    const defaultDirError = defaultDirProblem(entry.defaultDir)
    if (defaultDirError !== undefined) problems.push(defaultDirError)
  }
  // A hand-written store entry may keep the legacy string spelling, so the
  // writer validates through the same parser the engine uses rather than the
  // array-only rule applied to form submissions.
  const jumpProblem = jumpChainProblem(entry?.proxyJump, entry?.alias)
  if (jumpProblem !== undefined) problems.push(`proxyJump: ${jumpProblem}`)
  return problems
}

/** Why a stored `proxyJump` is unusable, or undefined when it is fine. */
function jumpChainProblem (value, alias) {
  try {
    const verdict = checkJumpChain(parseJumpChain(value), alias)
    return verdict.ok === true ? undefined : verdict.error
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** Normalize a payload's `proxyJump` to the canonical array, or STORE_INVALID. */
function normalizeStoredJump (value, alias) {
  try {
    return normalizeJumpChain(value, alias)
  } catch (error) {
    throw storeError(`proxyJump: ${error instanceof Error ? error.message : String(error)}`, STORE_INVALID)
  }
}

/**
 * Why a `defaultDir` value is unusable, or undefined when it is fine.
 *
 * Only a remote absolute POSIX path is accepted: the field names a directory
 * on the host and is sent to listings unchanged, so a relative path (a local
 * accident) or a control character (a newline would break any command built
 * from it) is refused rather than stored.
 */
function defaultDirProblem (value) {
  if (typeof value !== 'string' || !value.startsWith('/')) {
    return 'defaultDir must be an absolute remote path starting with "/"'
  }
  if (/[\u0000-\u001f\u007f]/u.test(value)) return 'defaultDir must not contain control characters'
  return undefined
}

/**
 * Normalize one `defaultDir` input: '' clears the field, anything else is
 * trimmed and must then be a remote absolute POSIX path.
 *
 * @throws {Error} STORE_INVALID when the value is not a usable remote path.
 */
function normalizeDefaultDir (value) {
  if (typeof value !== 'string') throw storeError('defaultDir must be a string', STORE_INVALID)
  const dir = value.trim()
  if (dir === '') return ''
  const problem = defaultDirProblem(dir)
  if (problem !== undefined) throw storeError(problem, STORE_INVALID)
  return dir
}

/** True when the value is a string with content. */
function isNonEmptyString (value) {
  return typeof value === 'string' && value !== ''
}

/**
 * Normalize an auth patch into the stored shape.
 *
 * The shape is deliberately secret-free: `password` and `passphrase` live
 * encrypted in the document's `secrets` section, so an entry only records
 * *which* method a host uses and its non-secret inputs.
 *
 */
function normalizeAuthForStore (auth) {
  if (auth?.kind === 'key') return { kind: 'key', keyPath: String(auth.keyPath ?? '').trim() }
  if (auth?.kind === 'password') return { kind: 'password' }
  const normalized = { kind: 'agent' }
  if (isNonEmptyString(auth?.agentPath)) normalized.agentPath = auth.agentPath.trim()
  return normalized
}

/**
 * Resolve the secret one auth patch stores. A blank field keeps the stored
 * secret (never returned to the browser); switching to password auth cannot
 * carry a secret across, so a password is required up front.
 *
 * @param {{password?: string, passphrase?: string} | undefined} current - stored secret.
 * @throws {Error} when password auth has no password.
 */
function requiredSecret (auth, current) {
  if (auth?.kind === 'password') {
    const password = isNonEmptyString(auth.password) ? auth.password : current?.password
    if (!isNonEmptyString(password)) throw storeError('a password is required for password auth', STORE_INVALID)
    return { password }
  }
  if (auth?.kind === 'key') {
    const passphrase = isNonEmptyString(auth.passphrase) ? auth.passphrase : current?.passphrase
    return isNonEmptyString(passphrase) ? { passphrase } : {}
  }
  return {}
}

/** Build a fresh store entry from an editor payload. */
function buildEntry (payload) {
  const now = Date.now()
  const alias = String(payload?.alias ?? '').trim()
  const entry = {
    alias,
    host: String(payload?.host ?? '').trim(),
    port: Number.isInteger(payload?.port) ? payload.port : 22,
    user: String(payload?.user ?? '').trim(),
    auth: normalizeAuthForStore(payload?.auth),
    proxyJump: payload?.proxyJump === undefined
      ? []
      : normalizeStoredJump(payload.proxyJump, alias),
    // Tags are a user-visible index, not free text: the panel's search box and
    // the agent tool both match against them, so `['prod ', 'prod']` must not
    // become two entries that show as one label. Trimmed, blank-dropped and
    // de-duplicated here — the save route normalizes too, and this is the half
    // that also covers a store file written by hand.
    tags: normalizeTags(payload?.tags),
    createdAt: now,
    updatedAt: now,
  }
  const description = typeof payload?.description === 'string' ? normalizeDescription(payload.description) : ''
  if (description !== '') entry.description = description
  // Optional, so an entry that never set a default directory stays
  // byte-identical to one written by an older version.
  const defaultDir = payload?.defaultDir === undefined ? '' : normalizeDefaultDir(payload.defaultDir)
  if (defaultDir !== '') entry.defaultDir = defaultDir
  // Transport options are opt-in: absent means the ssh2 default, so an entry
  // that never set them stays byte-identical to one written by an older version.
  if (payload?.agentForward === true) entry.agentForward = true
  if (payload?.compress === true) entry.compress = true
  return entry
}

/**
 * Merge an auth patch onto a stored auth record.
 *
 * Only the secret-free shape is merged here; the secret half is resolved
 * separately by {@link requiredSecret}, because it no longer lives on the
 * entry. A blank agent path is meaningful (use the default agent), so it clears.
 */
function mergeAuth (currentAuth, patch) {
  const kind = patch?.kind
  if (kind !== currentAuth?.kind) {
    if (kind === 'key' && !isNonEmptyString(patch.keyPath)) throw storeError('switching to key auth requires a key path', STORE_INVALID)
    return normalizeAuthForStore(patch)
  }
  if (kind === 'password') return { kind: 'password' }
  return normalizeAuthForStore(patch)
}

/** Merge an editor patch onto an existing entry, preserving unknown fields. */
function mergeEntry (current, patch) {
  const merged = { ...current }
  if (patch?.alias !== undefined) merged.alias = String(patch.alias).trim()
  if (patch?.host !== undefined) merged.host = String(patch.host).trim()
  if (Number.isInteger(patch?.port)) merged.port = patch.port
  if (patch?.user !== undefined) merged.user = String(patch.user).trim()
  if (patch?.auth !== undefined) merged.auth = mergeAuth(current.auth, patch.auth)
  if (patch?.description !== undefined) {
    const description = normalizeDescription(patch.description)
    if (description === '') delete merged.description
    else merged.description = description
  }
  // Absent means "leave it alone": an older caller that never sends the field
  // must keep the saved directory. A blank string clears it.
  if (patch?.defaultDir !== undefined) {
    const defaultDir = normalizeDefaultDir(patch.defaultDir)
    if (defaultDir === '') delete merged.defaultDir
    else merged.defaultDir = defaultDir
  }
  // Absent keeps the stored tags (an unrelated edit must not wipe them);
  // an explicit array replaces and normalizes them, [] clears them.
  if (patch?.tags !== undefined) merged.tags = normalizeTags(patch.tags)
  // Absent keeps the stored chain; any write normalizes to the string array,
  // so a hand-written legacy string becomes an array on the next save.
  const storedJump = merged.proxyJump
  const jumpInput = patch?.proxyJump !== undefined
    ? patch.proxyJump
    : typeof storedJump === 'string'
      ? storedJump.split(',').map(item => item.trim()).filter(item => item !== '')
      : (storedJump ?? [])
  merged.proxyJump = normalizeStoredJump(jumpInput, merged.alias)
  // The editor always posts a boolean, so an unchecked box clears the flag
  // rather than leaving the previous value behind.
  for (const flag of ['agentForward', 'compress']) {
    if (typeof patch?.[flag] === 'boolean') {
      if (patch[flag]) merged[flag] = true
      else delete merged[flag]
    }
  }
  return merged
}

/** Maximum number of tags kept per host; editor save caps to the same count. */
const MAX_TAGS = 7

/** Maximum note length in Unicode code points; the editor input also caps at 70. */
const MAX_DESCRIPTION_CHARS = 70

function normalizeDescription (value) {
  return [...String(value ?? '').trim()].slice(0, MAX_DESCRIPTION_CHARS).join('')
}

/**
 * Normalize a tags list the same way on create and update: string entries only,
 * further split on ASCII or full-width commas so a single pasted `"a，b"` entry
 * cannot stick two tags together; trimmed, blanks dropped, de-duplicated and
 * capped at the first 7 tags. A non-array non-null value is a caller bug, not
 * an instruction to erase tags.
 */
function normalizeTags (value) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw storeError('tags must be an array of strings', STORE_INVALID)
  return [...new Set(
    value
      .filter(tag => typeof tag === 'string')
      .flatMap(tag => tag.split(/[,，]/u))
      .map(tag => tag.trim())
      .filter(tag => tag !== ''),
  )].slice(0, MAX_TAGS)
}

/**
 * The `hosts` array of a document, filtered to usable entries.
 *
 */
function hostEntriesOf (document) {
  const hosts = document?.hosts
  if (!Array.isArray(hosts)) return []
  return hosts.filter(entry => entry !== null && typeof entry === 'object' && typeof entry.alias === 'string' && entry.alias !== '')
}

/**
 * The `secrets` section of a document, as a plain object copy.
 */
/**
 * The `disabledAliases` section: `~/.ssh/config` hosts switched off. That file
 * is never rewritten, so switch state lives here as a list.
 *
 * @param {Record<string, unknown> | null} [document] - the parsed store.
 * @returns {string[]} trimmed, de-duplicated aliases in stored order.
 */
function disabledAliasesOf (document) {
  const section = document?.disabledAliases
  if (!Array.isArray(section)) return []
  const seen = new Set()
  const out = []
  for (const value of section) {
    if (typeof value !== 'string') continue
    const alias = value.trim()
    if (alias === '' || seen.has(alias)) continue
    seen.add(alias)
    out.push(alias)
  }
  return out
}

function secretsOf (document) {
  const section = document?.secrets
  if (section === null || typeof section !== 'object' || Array.isArray(section)) return {}
  return { ...section }
}

/**
 * The `vault` section of the document: where the master key lives.
 *
 * Missing or unreadable means the historical file mode, so an older store
 * keeps working unchanged. Only `mode` and `backend` are meaningful.
 *
 * @returns {{mode: 'file'|'os', backend?: string}} the normalized section.
 */
function vaultSectionOf (document) {
  const section = document?.vault
  const mode = section?.mode === 'os' ? 'os' : 'file'
  const backend = typeof section?.backend === 'string' && section.backend !== '' ? section.backend : undefined
  return backend === undefined ? { mode } : { mode, backend }
}

/**
 * Alias → last-used timestamp. A separate section (not a host field) because
 * `~/.ssh/config` hosts have no entry to write to; capped at `MAX_RECENT`
 * since it grows with use and only drives a sort order.
 *
 * @returns {Record<string, number>} alias → epoch milliseconds.
 */
function recentOf (document) {
  const section = document?.recent
  if (section === null || typeof section !== 'object' || Array.isArray(section)) return {}
  /** @type {Record<string, number>} */
  const out = {}
  for (const [alias, value] of Object.entries(section)) {
    if (alias === '') continue
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) out[alias] = value
  }
  return out
}

/** How many aliases the `recent` section keeps. */
const MAX_RECENT = 100

/**
 * Aliases the user turned on for boot-time restore. A top-level array (like
 * `recent`) so `~/.ssh/config` hosts can carry the intent; unreadable data
 * degrades to empty rather than making the store unreadable.
 *
 * @returns {string[]} aliases, deduplicated, in stored order.
 */
function autoConnectHostsOf (document) {
  const section = document?.autoConnect
  if (!Array.isArray(section)) return []
  const out = []
  const seen = new Set()
  for (const candidate of section) {
    if (typeof candidate !== 'string') continue
    const alias = candidate.trim()
    if (alias === '' || seen.has(alias)) continue
    seen.add(alias)
    out.push(alias)
  }
  return out
}

/**
 * The `knownHosts` section of a document, as a plain object copy.
 *
 */
function knownHostsOf (document) {
  const section = document?.knownHosts
  if (section === null || typeof section !== 'object' || Array.isArray(section)) return {}
  return { ...section }
}

/**
 * The `pendingHostKeys` section of a document, as a plain object copy.
 *
 * Holds fingerprints a server presented on first contact that the user has
 * NOT confirmed yet. Persisting them is what lets the panel show 「待确认指纹」
 * after a DSH restart without dialing the host again; confirming moves the
 * entry into `knownHosts` and drops it from here.
 */
function pendingHostKeysOf (document) {
  const section = document?.pendingHostKeys
  if (section === null || typeof section !== 'object' || Array.isArray(section)) return {}
  return { ...section }
}

/**
 * Normalize one stored pending host-key record, or `undefined` when unusable.
 * Only the key type and SHA256 fingerprint are kept: the record is the
 * identity the user is asked to compare, never key material.
 */
function normalizePendingHostKey (alias, record) {
  if (typeof alias !== 'string' || alias === '') return undefined
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return undefined
  const keyType = isValidHostKeyType(record.keyType) ? record.keyType : ''
  const fingerprint = typeof record.fingerprint === 'string' && /^SHA256:[A-Za-z0-9+/]{43}$/u.test(record.fingerprint)
    ? record.fingerprint
    : ''
  if (keyType === '' || fingerprint === '') return undefined
  return { alias, keyType, fingerprint, ...(Number.isFinite(record.at) ? { at: record.at } : {}) }
}

/** A port number a forward may name; 0 is not storable (it is a request, not a fact). */
function isStoredPort (value) {
  return Number.isInteger(value) && value >= 1 && value <= 65535
}

/**
 * Normalize one stored forward entry, or `undefined` when it is unusable.
 *
 * A saved mapping names a concrete local port: persisting "whatever the OS gave
 * me" would make the saved URL wrong on the next start, so an entry without a
 * fixed local port is dropped rather than silently drifting.
 *
 * @param {unknown} candidate - the raw stored record.
 */
function normalizeForwardEntry (candidate) {
  if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) return undefined
  const id = typeof candidate.id === 'string' ? candidate.id.trim() : ''
  const alias = typeof candidate.alias === 'string' ? candidate.alias.trim() : ''
  if (id === '' || alias === '') return undefined
  if (!isStoredPort(candidate.remotePort) || !isStoredPort(candidate.localPort)) return undefined
  return {
    id,
    alias,
    remoteHost: typeof candidate.remoteHost === 'string' && candidate.remoteHost !== '' ? candidate.remoteHost : '127.0.0.1',
    remotePort: candidate.remotePort,
    localHost: typeof candidate.localHost === 'string' && candidate.localHost !== '' ? candidate.localHost : '127.0.0.1',
    localPort: candidate.localPort,
    enabled: candidate.enabled !== false,
    autoStart: candidate.autoStart === true,
    ...(Number.isFinite(candidate.createdAt) ? { createdAt: candidate.createdAt } : {}),
  }
}

/**
 * The `forwards` section of a document, normalized.
 *
 * Shape: `{ settings: { autoStart: boolean, autoStartMigrated: boolean }, items: entry[] }`.
 * Until the one-time migration marker is set, the old global `settings.autoStart`
 * is folded into every row that has no explicit per-row value, so a store
 * written by an older release reads as the user left it. Anything this module
 * cannot read degrades to the default empty section rather than throwing — a
 * damaged forward list must not make the host store unreadable.
 *
 */
export function forwardsOf (document) {
  const section = document?.forwards
  if (section === null || typeof section !== 'object' || Array.isArray(section)) {
    return { settings: { autoStart: false, autoStartMigrated: false }, items: [] }
  }
  const settings = section.settings !== null && typeof section.settings === 'object' && !Array.isArray(section.settings)
    ? section.settings
    : {}
  const legacyAutoStart = settings.autoStart === true
  const migrated = settings.autoStartMigrated === true
  const items = Array.isArray(section.items)
    ? section.items.map((candidate) => {
        const entry = normalizeForwardEntry(candidate)
        if (entry === undefined) return undefined
        return migrated || typeof candidate?.autoStart === 'boolean'
          ? entry
          : { ...entry, autoStart: legacyAutoStart }
      }).filter(entry => entry !== undefined)
    : []
  return {
    settings: { autoStart: legacyAutoStart, autoStartMigrated: migrated },
    items,
  }
}

/**
 * The section a mutator writes back: every row already carries an explicit
 * `autoStart`, and the section carries the migration marker so a later read
 * cannot fold the legacy global flag over values the user has since set.
 */
function nextForwardSection (document) {
  const section = forwardsOf(document)
  return {
    settings: { ...section.settings, autoStartMigrated: true },
    items: section.items,
  }
}

/**
 * Normalized `passthrough` section: `{ scheme: string, remoteMissFallback: boolean }`.
 * This is the runtime truth (config is only the first default); `scheme:
 * undefined` is preserved so "user chose local" differs from "never chose".
 * Unreadable data degrades to the empty section.
 */
export function passthroughOf (document) {
  const section = document?.passthrough
  if (section === null || typeof section !== 'object' || Array.isArray(section)) {
    return { scheme: undefined, remoteMissFallback: undefined }
  }
  // The scheme is validated where it is USED (`normalizeScheme` in
  // passthrough.js), not here: the store keeps what was saved so a future
  // version that accepts a name this one rejects can still read it back.
  const scheme = typeof section.scheme === 'string' && section.scheme.trim() !== ''
    ? section.scheme.trim()
    : undefined
  return {
    scheme,
    remoteMissFallback: typeof section.remoteMissFallback === 'boolean' ? section.remoteMissFallback : undefined,
  }
}

/**
 * Normalize one `ssh://` workspace path for the disabled list; only remote
 * workspace spellings are accepted.
 *
 * @param {unknown} candidate - the raw stored path.
 */
function normalizeDisabledPath (candidate) {
  if (typeof candidate !== 'string') return undefined
  const trimmed = candidate.trim()
  if (!trimmed.startsWith('ssh://') || trimmed.length <= 'ssh://'.length) return undefined
  return trimmed
}

/**
 * Normalized `workspaces` section (`{ disabled: string[] }`). Unreadable data
 * degrades to empty — the safe answer to "was this disabled?" is "no".
 */
export function workspacesOf (document) {
  const section = document?.workspaces
  if (section === null || typeof section !== 'object' || Array.isArray(section)) return { disabled: [] }
  const listed = Array.isArray(section.disabled) ? section.disabled : []
  const disabled = []
  const seen = new Set()
  for (const entry of listed) {
    const path = normalizeDisabledPath(entry)
    if (path === undefined || seen.has(path)) continue
    seen.add(path)
    disabled.push(path)
  }
  return { disabled }
}

/**
 * The editable host store behind `$DSH_HOME/dsh-ssh.json`.
 */
export class HostConfigStore {
  /** Cached result of the OS-vault probe; `/status` is polled, spawns are not. */
  #vaultProbe = undefined

  constructor (path, codec) {
    // An explicit path (tests, alternate installs) is used verbatim with no
    // legacy fallback. Only the default location migrates from the old root.
    this.path = path ?? storePath()
    this.legacyPath = path === undefined ? legacyStorePath() : undefined
    this.codec = codec ?? new SecretCodec()
  }

  /**
   * Every stored entry, in file order.
   *
   * @throws {Error} when the file exists but cannot be read as a document.
   */
  load () {
    const document = this.#readDocument()
    const hosts = Array.isArray(document.hosts) ? document.hosts : []
    return hosts.filter(entry => entry !== null && typeof entry === 'object' && typeof entry.alias === 'string' && entry.alias !== '')
  }

  /**
   * Find one entry by alias.
   *
   * @returns {object | undefined} the entry, when stored.
   */
  find (alias) {
    return this.load().find(entry => entry.alias === alias)
  }

  /**
   * Create one entry.
   *
   * @throws {Error} on validation failure or an alias collision.
   */
  create (payload) {
    const entry = buildEntry(payload)
    const problems = validateHostEntry(entry)
    if (problems.length > 0) throw storeError(problems.join('; '), STORE_INVALID)
    const secret = requiredSecret(payload?.auth, undefined)
    // The collision check and the append both run against the document as it
    // is under the lock, so a concurrent create in another process cannot be
    // overwritten by this one.
    this.#withDocumentLock((existing) => {
      const entries = hostEntriesOf(existing)
      if (entries.some(current => current.alias === entry.alias)) {
        throw storeError(`host ${JSON.stringify(payload?.alias)} already exists in the store`, STORE_CONFLICT)
      }
      return {
        hosts: [...entries, entry],
        secrets: this.#withSecret(secretsOf(existing), entry.alias, secret),
      }
    })
    return entry
  }

  /**
   * Update one entry.
   *
   * @throws {Error} when the entry is missing or the result is invalid.
   */
  update (alias, patch) {
    /** @type {object | undefined} */
    let updated
    this.#withDocumentLock((existing) => {
      // The snapshot, the merge, the validation and the secret all happen
      // against the SAME document. Computing any of them before the lock let
      // two processes start from one version and write back two different
      // results, with the later writer silently dropping the earlier edit.
      const entries = hostEntriesOf(existing)
      const index = entries.findIndex(entry => entry.alias === alias)
      if (index === -1) {
        throw storeError(`host ${JSON.stringify(alias)} is not in the editable store (it may come from ~/.ssh/config)`, STORE_INVALID)
      }
      const merged = mergeEntry(entries[index], patch)
      const problems = validateHostEntry(merged)
      if (problems.length > 0) throw storeError(problems.join('; '), STORE_INVALID)
      updated = { ...merged, updatedAt: Date.now() }
      if (merged.alias !== alias && entries.some((entry, i) => i !== index && entry.alias === merged.alias)) {
        throw storeError(`alias ${JSON.stringify(merged.alias)} is already taken`, STORE_CONFLICT)
      }
      const previous = this.secretFor(alias)
      const secret = patch?.auth === undefined
        ? (previous ?? {})
        : requiredSecret(patch.auth, previous)
      const next = entries.slice()
      next[index] = updated
      // A blank secret field keeps what is stored; a rename moves the secret
      // with the entry so the old alias does not keep a copy behind.
      const section = secretsOf(existing)
      if (merged.alias !== alias) delete section[alias]
      // A pending fingerprint belongs to the old alias too: after a rename the
      // new alias has no confirmed key yet, so the save flow captures it fresh.
      const pending = pendingHostKeysOf(existing)
      if (merged.alias !== alias) delete pending[alias]
      // A host key belongs to an address, not an alias: changing the host or
      // port makes the pending fingerprint a claim about another machine.
      else if (entries[index].host !== merged.host || entries[index].port !== merged.port) delete pending[merged.alias]
      return { hosts: next, secrets: this.#withSecret(section, merged.alias, secret), pendingHostKeys: pending }
    })
    return updated
  }

  /**
   * Remove one entry.
   *
   * @returns {boolean} true when an entry was removed.
   * @throws {Error} when the alias is not stored.
   */
  delete (alias) {
    this.#withDocumentLock((existing) => {
      const entries = hostEntriesOf(existing)
      const next = entries.filter(entry => entry.alias !== alias)
      if (next.length === entries.length) {
        throw storeError(`host ${JSON.stringify(alias)} is not in the editable store`, STORE_INVALID)
      }
      const secrets = secretsOf(existing)
      delete secrets[alias]
      const pending = pendingHostKeysOf(existing)
      delete pending[alias]
      return { hosts: next, secrets, pendingHostKeys: pending }
    })
    return true
  }

  /**
   * The decrypted secret stored for one alias, when there is one.
   *
   * @returns {{password?: string, passphrase?: string} | undefined} the plaintext secret.
   * @throws {Error} when the stored value cannot be decrypted with the current key.
   */
  secretFor (alias) {
    const raw = this.#secretsSection()[alias]
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
    const codec = this.codec
    /** @type {{password?: string, passphrase?: string}} */
    const secret = {}
    try {
      if (isNonEmptyString(raw.password)) secret.password = codec.decrypt(raw.password)
      if (isNonEmptyString(raw.passphrase)) secret.passphrase = codec.decrypt(raw.passphrase)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      // A missing OS-vault key must stay recognizable by its own code: it is an
      // unavailable vault, not a corrupt store, and callers branch on that.
      const code = error?.code === VAULT_UNAVAILABLE ? VAULT_UNAVAILABLE : STORE_UNREADABLE
      throw storeError(`cannot read the stored secret for host ${JSON.stringify(alias)}: ${reason}`, code)
    }
    return Object.keys(secret).length > 0 ? secret : undefined
  }

  /**
   * Encrypt every secret still stored as plaintext on an entry (the format
   * before this module grew a codec) and move it into the `secrets` section.
   *
   * Runs once at startup, best-effort: a file this plugin cannot understand is
   * left alone rather than clobbered.
   *
   */
  encryptStoredSecrets () {
    let migrated = 0
    this.#withDocumentLock((existing) => {
      const entries = hostEntriesOf(existing)
      const secrets = secretsOf(existing)
      const next = entries.map(entry => {
        const auth = entry.auth
        if (auth === null || typeof auth !== 'object') return entry
        const password = isNonEmptyString(auth.password) ? auth.password : undefined
        const passphrase = isNonEmptyString(auth.passphrase) ? auth.passphrase : undefined
        if (password === undefined && passphrase === undefined) return entry
        const secret = { ...(secrets[entry.alias] ?? {}) }
        if (password !== undefined) secret.password = password
        if (passphrase !== undefined) secret.passphrase = passphrase
        secrets[entry.alias] = secret
        migrated += 1
        return { ...entry, auth: normalizeAuthForStore(auth) }
      })
      // Nothing to migrate: skip the write so an already-migrated store keeps
      // its mtime and is not rewritten on every startup.
      if (migrated === 0) return undefined
      return { hosts: next, secrets: this.#encryptSection(secrets) }
    })
    return migrated
  }

  /**
   * Credential-vault state for `/status` and the settings page.
   *
   * Never carries the key, ciphertext, or platform command output. The
   * availability probe is cached briefly because `/status` is polled every few
   * seconds and each probe spawns a platform command.
   *
   * @param {{refresh?: boolean}} [options] - bypass the probe cache.
   */
  vaultStatus (options = {}) {
    const mode = vaultSectionOf(this.#readDocument()).mode
    const probe = this.#availability(options.refresh === true)
    return {
      mode,
      ...(typeof probe.backend === 'string' ? { backend: probe.backend } : {}),
      available: probe.ok === true,
      ...(typeof probe.reason === 'string' && probe.reason !== '' ? { reason: probe.reason } : {}),
    }
  }

  /**
   * Move the master key into the OS vault and delete the key file.
   *
   * Runs entirely under the store lock: check availability → keep the existing
   * (or freshly generated) file key → write it to the vault → read it back and
   * compare byte-for-byte → record `vault.mode = 'os'` → remove the key file.
   * Any failure leaves file mode with the key file untouched (or restored).
   */
  enableVault () {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
    withFileLock(this.path, () => {
      const current = vaultSectionOf(this.#readDocument())
      if (current.mode === 'os') return
      const vault = this.codec.vault
      const probe = vault.available()
      if (probe?.ok !== true) {
        throw storeError(`the OS credential vault is not available: ${probe?.reason ?? 'unknown reason'}`, VAULT_UNAVAILABLE)
      }
      const key = this.codec.ensureFileKey()
      const keyFile = this.codec.keyFilePath()
      vault.set(key)
      let readBack
      try {
        readBack = vault.get()
      } catch (error) {
        try { vault.delete() } catch { /* the key file is still the source of truth in file mode */ }
        throw storeError(`the OS credential vault could not read the key back: ${errorMessageOf(error)}`, VAULT_UNAVAILABLE)
      }
      if (!Buffer.isBuffer(readBack) || !readBack.equals(key)) {
        try { vault.delete() } catch { /* the key file is still the source of truth in file mode */ }
        throw storeError('the OS credential vault returned a different key than the one written; the store stays in file mode and the key file is kept', VAULT_ERROR)
      }
      this.#commit({ vault: { mode: 'os', backend: probe.backend, updatedAt: Date.now() } })
      try {
        rmSync(keyFile, { force: true })
      } catch (error) {
        // Put the document back first: with the key file still present, file
        // mode is the only state that can decrypt; the vault copy is dropped.
        this.#commit({ vault: { mode: 'file', updatedAt: Date.now() } })
        try { vault.delete() } catch { /* duplicate of a key that still has a file */ }
        throw storeError(`could not remove the secret key file ${keyFile}: ${errorMessageOf(error)}; the store stays in file mode`, VAULT_ERROR)
      }
      this.codec.adoptKey('os', key)
    })
    return this.vaultStatus({ refresh: true })
  }

  /**
   * Move the master key back to the key file and drop the OS entry.
   *
   * Writes the key file atomically (0600), verifies the read-back, removes the
   * OS entry, then records `vault.mode = 'file'`. A vault delete failure keeps
   * OS mode and reports it instead of claiming a half-done migration.
   */
  disableVault () {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
    withFileLock(this.path, () => {
      const current = vaultSectionOf(this.#readDocument())
      if (current.mode !== 'os') return
      const vault = this.codec.vault
      let key
      try {
        key = this.codec.vaultKeyForMigration()
      } catch (error) {
        throw storeError(`the OS credential vault could not provide the master key: ${errorMessageOf(error)}`, VAULT_UNAVAILABLE)
      }
      const target = this.codec.path
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
      writeFileAtomic(target, `${key.toString('base64')}\n`, { mode: 0o600 })
      try { chmodSync(target, 0o600) } catch { /* mode unsupported here */ }
      const restored = Buffer.from(readFileSync(target, 'utf8').trim(), 'base64')
      if (!restored.equals(key)) {
        try { rmSync(target, { force: true }) } catch { /* the OS vault still holds the key */ }
        throw storeError('the restored key file did not read back identically; the store stays on the OS vault', VAULT_ERROR)
      }
      try {
        vault.delete()
      } catch (error) {
        try { rmSync(target, { force: true }) } catch { /* OS vault still holds the key */ }
        throw storeError(`the OS credential vault could not remove its entry: ${errorMessageOf(error)}; the store stays on the OS vault`, VAULT_ERROR)
      }
      try {
        this.#commit({ vault: { mode: 'file', updatedAt: Date.now() } })
      } catch (error) {
        // The document still says OS mode but the vault entry is gone: put the
        // key back so the two halves agree again, then report the failure.
        try { vault.set(key) } catch { /* the restored key file remains as a fallback */ }
        throw error
      }
      this.codec.adoptKey('file', key)
    })
    return this.vaultStatus()
  }

  /** Probe the vault adapter, caching the answer for a short window. */
  #availability (refresh) {
    const now = Date.now()
    if (!refresh && this.#vaultProbe !== undefined && now - this.#vaultProbe.at < VAULT_AVAILABILITY_TTL_MS) {
      return this.#vaultProbe.result
    }
    let result
    try {
      result = this.codec.vault.available()
    } catch (error) {
      result = { ok: false, backend: this.codec.vault?.backend, reason: `credential vault probe failed: ${errorMessageOf(error)}` }
    }
    if (result === null || typeof result !== 'object') result = { ok: false, backend: this.codec.vault?.backend, reason: 'credential vault probe returned no result' }
    this.#vaultProbe = { at: now, result }
    return result
  }

  /**
   * Write the whole file atomically (staging file + rename), replacing the
   * host list with `entries`. Use {@link mutateHosts} when concurrent writers
   * must merge; the LIST here comes from the caller's earlier read.
   */
  save (entries) {
    this.#writeDocument({ hosts: entries })
  }

  /**
   * Read, transform and write the host list inside one locked critical section.
   *
   * This is the cross-process-safe way to edit hosts: the snapshot handed to
   * `transform` is the one the lock protects, so two DSH instances adding a
   * host concurrently both survive. {@link save} cannot offer that, because its
   * `entries` argument was read before the lock was taken.
   *
   */
  mutateHosts (transform) {
    let written = []
    this.#withDocumentLock((existing) => {
      const current = Array.isArray(existing.hosts) ? existing.hosts : []
      const next = transform(current.map(entry => ({ ...entry })))
      if (!Array.isArray(next)) throw new Error('mutateHosts: the transform must return an array')
      written = next
      return { hosts: next }
    })
    return written
  }

  /**
   * The stored host-key record for one alias, when one was recorded.
   *
   * @returns {{host?: string, port?: number, keyType: string, fingerprint: string, recordedAt?: number} | undefined} the record.
   */
  knownHostKey (alias) {
    const record = this.#knownHostsSection()[alias]
    if (record === null || typeof record !== 'object' || Array.isArray(record)) return undefined
    if (typeof record.fingerprint !== 'string' || record.fingerprint === '') return undefined
    return {
      ...(typeof record.host === 'string' && record.host !== '' ? { host: record.host } : {}),
      ...(Number.isInteger(record.port) ? { port: record.port } : {}),
      keyType: typeof record.keyType === 'string' && record.keyType !== '' ? record.keyType : 'unknown',
      fingerprint: record.fingerprint,
      ...(Number.isFinite(record.recordedAt) ? { recordedAt: record.recordedAt } : {}),
    }
  }

  /**
   * The fingerprints a server presented on first contact that the user has not
   * confirmed yet, restored on boot so 「待确认指纹」 survives a DSH restart.
   *
   * @returns {Array<{alias: string, keyType: string, fingerprint: string, at?: number}>} pending rows.
   */
  pendingHostKeys () {
    const section = pendingHostKeysOf(this.#readDocument())
    const rows = []
    for (const [alias, record] of Object.entries(section)) {
      const normalized = normalizePendingHostKey(alias, record)
      if (normalized !== undefined) rows.push(normalized)
    }
    return rows
  }

  /**
   * The pending (unconfirmed) host-key record for one alias, when present.
   * @returns {{alias: string, keyType: string, fingerprint: string, at?: number} | undefined} the row.
   */
  pendingHostKey (alias) {
    return this.pendingHostKeys().find(row => row.alias === alias)
  }

  /**
   * Remember a fingerprint the server presented on first contact, before the
   * user has confirmed it. Confirming (`rememberHostKey`) or forgetting
   * (`forgetHostKey`) removes the pending entry in the same locked write.
   */
  rememberPendingHostKey (alias, record) {
    const normalized = normalizePendingHostKey(alias, record)
    if (normalized === undefined) return undefined
    const entry = { ...normalized, at: Number.isFinite(record?.at) ? record.at : Date.now() }
    this.#withDocumentLock((existing) => {
      const section = pendingHostKeysOf(existing)
      section[alias] = entry
      return { pendingHostKeys: section }
    })
    return entry
  }

  /**
   * Drop the pending fingerprint for one alias.
   * @returns {boolean} whether a pending entry was removed.
   */
  forgetPendingHostKey (alias) {
    let removed = false
    this.#withDocumentLock((existing) => {
      const section = pendingHostKeysOf(existing)
      if (section[alias] === undefined) return undefined
      delete section[alias]
      removed = true
      return { pendingHostKeys: section }
    })
    return removed
  }

  /**
   * The alias → last-used map, newest first is NOT implied: callers sort.
   *
   * @returns {Record<string, number>} alias → epoch milliseconds.
   */
  recentHosts () {
    try {
      // `#readDocument()`, NOT `load()`: `load()` returns the entries ARRAY (it
      // is the host list), so reading the recent section through it silently
      // produced an empty map while the document held a perfectly good one.
      // That is the failure mode this accessor exists to avoid — "recent order
      // never applies" with nothing to point at.
      return recentOf(this.#readDocument())
    } catch {
      // An unreadable store must not break a listing that otherwise works; the
      // sort order degrades to "file order", which is what it was before this
      // feature existed.
      return {}
    }
  }

  /**
   * The aliases the user switched on, in stored order.
   *
   * Read through `#readDocument()` (not `load()`) so a damaged section degrades
   * to "restore nothing" instead of breaking the host listing.
   *
   * @returns {string[]} aliases with a persisted auto-connect intent.
   */
  autoConnectHosts () {
    try {
      return autoConnectHostsOf(this.#readDocument())
    } catch {
      return []
    }
  }

  /**
   * Set or clear one host's persisted auto-connect intent. Unchanged values
   * skip the write so polling does not touch mtime.
   *
   * @param {string} alias - host alias.
   * @param {boolean} enabled - true to persist, false to clear.
   * @returns {string[]} the resulting alias list.
   */
  setAutoConnect (alias, enabled) {
    const target = typeof alias === 'string' ? alias.trim() : ''
    if (target === '') return this.autoConnectHosts()
    /** @type {string[]} */
    let result = []
    this.#withDocumentLock((existing) => {
      const current = autoConnectHostsOf(existing)
      const has = current.includes(target)
      const want = enabled === true
      if (has === want) {
        result = current
        return undefined
      }
      const next = want ? [...current, target] : current.filter(name => name !== target)
      result = next
      return { autoConnect: next }
    })
    return result
  }

  /**
   * Whether one stored host is switched on. Absent means ON (opt-out), so
   * pre-existing stores keep every host enabled.
   *
   * @param {string} alias - host alias.
   * @returns {boolean} true unless the entry says `enabled: false`.
   */
  isHostEnabled (alias) {
    const target = typeof alias === 'string' ? alias.trim() : ''
    if (target === '') return true
    try {
      const stored = this.find(target)
      // A store entry carries the flag itself. A ~/.ssh/config host has no
      // entry, so `find` answering "nothing" means "ask the list", not "on".
      if (stored !== undefined) return stored.enabled !== false
    } catch {
      return true
    }
    try {
      return !disabledAliasesOf(this.#readDocument()).includes(target)
    } catch {
      return true
    }
  }

  /**
   * The ~/.ssh/config aliases the power switch is holding off.
   *
   * @returns {string[]} the stored list, normalized.
   */
  disabledAliases () {
    try {
      return disabledAliasesOf(this.#readDocument())
    } catch {
      return []
    }
  }

  /**
   * Switch one host on or off. Store entries get `enabled: false` (removed
   * when re-enabled, so enabled entries stay byte-identical to old stores);
   * `~/.ssh/config` hosts use the document-level `disabledAliases` list.
   *
   * @param {string} alias - host alias.
   * @param {boolean} enabled - true to enable.
   * @returns {boolean} the stored value.
   * @throws {Error} when the alias is not in the editable store.
   */
  setHostEnabled (alias, enabled) {
    const target = typeof alias === 'string' ? alias.trim() : ''
    const want = enabled === true
    let written = want
    this.#withDocumentLock((existing) => {
      const entries = hostEntriesOf(existing)
      const index = entries.findIndex(entry => entry.alias === target)
      if (index === -1) {
        // Not ours to edit: remember the decision instead of writing a flag no
        // listing would read.
        const current = disabledAliasesOf(existing)
        const listed = current.includes(target)
        if (listed === !want) {
          written = want
          return undefined
        }
        written = want
        return { disabledAliases: want ? current.filter(alias => alias !== target) : [...current, target] }
      }
      const current = entries[index]
      const isOn = current.enabled !== false
      if (isOn === want) {
        written = want
        return undefined
      }
      const entry = { ...current, updatedAt: Date.now() }
      if (want) delete entry.enabled
      else entry.enabled = false
      const next = entries.slice()
      next[index] = entry
      written = want
      return { hosts: next }
    })
    return written
  }

  /**
   * Note that a host was used, for the panel's "recent first" order.
   *
   * Deliberately not awaited by its callers: a connection that succeeded must
   * not fail because a bookkeeping write failed, and the sort order of a list
   * is not worth blocking a handshake on. A failure is swallowed for the same
   * reason — the alternative is a dialog about a timestamp.
   *
   */
  noteHostUsed (alias, at) {
    const target = typeof alias === 'string' ? alias.trim() : ''
    if (target === '') return
    const when = typeof at === 'number' && Number.isFinite(at) ? at : Date.now()
    try {
      this.#withDocumentLock((existing) => {
        const section = recentOf(existing)
        section[target] = when
        // Drop the oldest beyond the cap: this section exists to order a list,
        // and an unbounded map would grow for the life of the profile.
        const entries = Object.entries(section).sort((left, right) => right[1] - left[1])
        /** @type {Record<string, number>} */
        const next = {}
        for (const [name, value] of entries.slice(0, MAX_RECENT)) next[name] = value
        return { recent: next }
      })
    } catch { /* bookkeeping must never surface */ }
  }

  /**
   * Record the host key observed on a first connection (TOFU).
   *
   */
  rememberHostKey (alias, record) {
    const entry = {
      ...(typeof record?.host === 'string' && record.host !== '' ? { host: record.host } : {}),
      ...(Number.isInteger(record?.port) ? { port: record.port } : {}),
      keyType: isValidHostKeyType(record?.keyType) ? record.keyType : 'unknown',
      fingerprint: String(record?.fingerprint ?? ''),
      recordedAt: Date.now(),
    }
    this.#withDocumentLock((existing) => {
      const section = knownHostsOf(existing)
      section[alias] = entry
      // The key is confirmed now: any pending first-contact entry for the same
      // alias is stale and must not show up as 「待确认指纹」 again.
      const pending = pendingHostKeysOf(existing)
      delete pending[alias]
      return { knownHosts: section, pendingHostKeys: pending }
    })
  }

  /**
   * Drop the recorded host key for one alias; the next connection re-records
   * (and thereby re-trusts) whatever the server presents.
   *
   * @returns {boolean} whether a record was removed.
   */
  forgetHostKey (alias) {
    let removed = false
    this.#withDocumentLock((existing) => {
      const section = knownHostsOf(existing)
      const pending = pendingHostKeysOf(existing)
      const hadKnown = section[alias] !== undefined
      const hadPending = pending[alias] !== undefined
      if (!hadKnown && !hadPending) return undefined
      if (hadKnown) {
        delete section[alias]
        removed = true
      }
      // A forgotten key is not trusted anywhere: clear any pending first-contact
      // fingerprint too so the panel cannot keep offering an outdated one.
      if (hadPending) delete pending[alias]
      removed = true
      return { knownHosts: section, pendingHostKeys: pending }
    })
    return removed
  }

  /**
   * The saved port-forward section.
   *
   * Read failures degrade to the empty section: a store this plugin cannot
   * parse must not take the whole panel down with it, and the caller only ever
   * uses this to repopulate the UI.
   *
   */
  forwards () {
    try {
      const current = forwardsOf(this.#readDocument())
      if (current.settings.autoStartMigrated === true) return current
      // The one-time migration writes a marker, so it must run under the file
      // lock: two DSH instances opening the same old store must not both decide
      // the marker is missing. The fast path above keeps settled stores from
      // taking the lock on every status poll.
      try {
        let snapshot
        this.#withDocumentLock((existing) => {
          const section = forwardsOf(existing)
          if (section.settings.autoStartMigrated === true) {
            snapshot = section
            return undefined
          }
          snapshot = { settings: { ...section.settings, autoStartMigrated: true }, items: section.items }
          return { forwards: snapshot }
        })
        return snapshot ?? current
      } catch (error) {
        // Keep the list readable and leave the reason on the payload instead of
        // pretending the store has no forwards when only the marker write failed.
        return {
          settings: {
            ...current.settings,
            autoStartMigrated: true,
            migrationError: error instanceof Error ? error.message : String(error),
          },
          items: current.items,
        }
      }
    } catch {
      return { settings: { autoStart: false, autoStartMigrated: false }, items: [] }
    }
  }

  /**
   * Insert or replace one saved forward inside the locked critical section.
   *
   * Matching is by `id`, so a caller that edits a mapping's ports updates the
   * record it means instead of appending a duplicate.
   *
   * @param {object} entry - the entry to store (validated by the caller).
   */
  putForward (entry) {
    const normalized = normalizeForwardEntry(entry)
    if (normalized === undefined) throw storeError('putForward: id, alias, localPort and remotePort are required', STORE_INVALID)
    let written = []
    this.#withDocumentLock((existing) => {
      const section = nextForwardSection(existing)
      const index = section.items.findIndex(item => item.id === normalized.id)
      const items = section.items.slice()
      if (index === -1) {
        items.push({ ...normalized, createdAt: normalized.createdAt ?? Date.now() })
      } else {
        const previous = items[index]
        items[index] = {
          ...previous,
          ...normalized,
          // An edit keeps the row's identity and its original timestamp.
          createdAt: normalized.createdAt ?? previous.createdAt ?? Date.now(),
        }
      }
      written = items
      return { forwards: { settings: section.settings, items } }
    })
    return written
  }

  /**
   * Remove one saved forward.
   *
   * @returns {boolean} whether a record was removed.
   */
  deleteForward (id) {
    let removed = false
    this.#withDocumentLock((existing) => {
      const section = nextForwardSection(existing)
      const items = section.items.filter(item => item.id !== id)
      if (items.length === section.items.length) return undefined
      removed = true
      return { forwards: { settings: section.settings, items } }
    })
    return removed
  }

  /**
   * Change the saved on/off intent of one forward.
   *
   * The intent is what the user asked for; whether a listener is actually
   * bound right now is runtime state owned by the ForwardManager. Keeping them
   * apart is what lets the panel show "open" only when a tunnel really exists.
   *
   * @returns {boolean} whether the entry existed.
   */
  setForwardEnabled (id, enabled) {
    let found = false
    this.#withDocumentLock((existing) => {
      const section = nextForwardSection(existing)
      const index = section.items.findIndex(item => item.id === id)
      if (index === -1) return undefined
      found = true
      const items = section.items.slice()
      items[index] = { ...items[index], enabled: enabled === true }
      return { forwards: { settings: section.settings, items } }
    })
    return found
  }

  /**
   * Set the auto-start-tunnels preference.
   *
   * @param {boolean} autoStart - whether enabled forwards open on startup.
   */
  setForwardAutoStart (autoStart) {
    const value = autoStart === true
    this.#withDocumentLock((existing) => {
      const section = nextForwardSection(existing)
      return { forwards: { settings: { ...section.settings, autoStart: value }, items: section.items } }
    })
    return value
  }

  /**
   * Change one saved forward's per-row auto-start flag.
   *
   * @returns {boolean} whether the entry existed.
   */
  setForwardAutoStartOf (id, autoStart) {
    let found = false
    this.#withDocumentLock((existing) => {
      const section = nextForwardSection(existing)
      const index = section.items.findIndex(item => item.id === id)
      if (index === -1) return undefined
      found = true
      const items = section.items.slice()
      items[index] = { ...items[index], autoStart: autoStart === true }
      return { forwards: { settings: section.settings, items } }
    })
    return found
  }

  /**
   * The saved local-passthrough settings.
   *
   * Read failures degrade to the empty section, exactly like `forwards()`: the
   * caller then falls back to the plugin configuration defaults, which is the
   * behaviour of a store that has never been written to.
   *
   */
  passthroughSettings () {
    try {
      return passthroughOf(this.#readDocument())
    } catch {
      return { scheme: undefined, remoteMissFallback: undefined }
    }
  }

  /**
   * Store the local-passthrough settings.
   *
   * Only the keys the caller names are changed, so the panel can save the
   * scheme without touching the fallback flag (and the other way around). A
   * value equal to what is stored skips the write entirely — the lock section
   * returns undefined, which leaves the file's mtime alone.
   *
   */
  setPassthroughSettings (patch = {}) {
    let written = passthroughOf({})
    this.#withDocumentLock((existing) => {
      const current = passthroughOf(existing)
      const next = {
        scheme: patch?.scheme === undefined ? current.scheme : (typeof patch.scheme === 'string' && patch.scheme.trim() !== '' ? patch.scheme.trim() : undefined),
        remoteMissFallback: patch?.remoteMissFallback === undefined ? current.remoteMissFallback : patch.remoteMissFallback === true,
      }
      written = next
      if (next.scheme === current.scheme && next.remoteMissFallback === current.remoteMissFallback) return undefined
      return {
        passthrough: {
          ...(next.scheme !== undefined ? { scheme: next.scheme } : {}),
          ...(next.remoteMissFallback !== undefined ? { remoteMissFallback: next.remoteMissFallback } : {}),
        },
      }
    })
    return written
  }

  /**
   * The browser panel's viewing preferences.
   *
   * Read failures degrade to the defaults, exactly like `forwards()`: the
   * caller then behaves as a store that has never been written to, which is the
   * pre-feature behaviour.
   *
   * @returns {{fileView: 'sidebar'|'conversation', showFiles: boolean, hideComposer: boolean, editorFontSize: number, transferPolicy: 'overwrite'|'ask', localToolGroups: string[]}} the settings.
   */
  preferences () {
    try {
      return preferencesOf(this.#readDocument())
    } catch {
      return { ...DEFAULT_PREFERENCES, localToolGroups: [...DEFAULT_PREFERENCES.localToolGroups] }
    }
  }

  /**
   * Store viewing preferences, changing only the keys the caller names.
   * Unchanged values skip the write; unknown keys are ignored here (the HTTP
   * route rejects them first).
   *
   * @param {{fileView?: string, showFiles?: boolean, hideComposer?: boolean, editorFontSize?: number, transferPolicy?: string, localToolGroups?: string[]}} [patch] - settings to change.
   * @returns {{fileView: 'sidebar'|'conversation', showFiles: boolean, hideComposer: boolean, editorFontSize: number, transferPolicy: 'overwrite'|'ask', localToolGroups: string[]}} the stored result.
   */
  setPreferences (patch = {}) {
    let written = { ...DEFAULT_PREFERENCES }
    this.#withDocumentLock((existing) => {
      const current = preferencesOf(existing)
      const next = {
        fileView: patch?.fileView === undefined
          ? current.fileView
          : (FILE_VIEW_MODES.includes(patch.fileView) ? patch.fileView : DEFAULT_PREFERENCES.fileView),
        showFiles: patch?.showFiles === undefined ? current.showFiles : patch.showFiles === true,
        hideComposer: patch?.hideComposer === undefined ? current.hideComposer : patch.hideComposer !== false,
        editorFontSize: patch?.editorFontSize === undefined
          ? current.editorFontSize
          : clampFontSize(patch.editorFontSize),
        transferPolicy: patch?.transferPolicy === undefined
          ? current.transferPolicy
          : (TRANSFER_POLICIES.includes(patch.transferPolicy) ? patch.transferPolicy : DEFAULT_TRANSFER_POLICY),
        // The store is tolerant like the other keys: unknown group ids are
        // dropped and an empty selection (all groups off) is kept as chosen.
        localToolGroups: patch?.localToolGroups === undefined
          ? current.localToolGroups
          : normalizeLocalToolGroups(patch.localToolGroups),
      }
      written = next
      if (next.fileView === current.fileView && next.showFiles === current.showFiles &&
        next.hideComposer === current.hideComposer && next.editorFontSize === current.editorFontSize &&
        next.transferPolicy === current.transferPolicy &&
        next.localToolGroups.length === current.localToolGroups.length &&
        next.localToolGroups.every((group, index) => group === current.localToolGroups[index])) return undefined
      return { preferences: next }
    })
    return written
  }

  /**
   * `audit` section, normalized: read failures degrade to the default so a
   * damaged store cannot stop startup; values stay within the ring's bounds.
   *
   * @returns {{retention: number, diskBytes: number}} the section.
   */
  audit () {
    let retention = DEFAULT_AUDIT_RETENTION
    let diskBytes = AUDIT_DISK_BYTES_DEFAULT
    try {
      const section = this.#readDocument()?.audit
      const rawRetention = section !== null && typeof section === 'object' ? section.retention : undefined
      const rawDiskBytes = section !== null && typeof section === 'object' ? section.diskBytes : undefined
      if (Number.isInteger(rawRetention) && rawRetention >= AUDIT_MIN_CAPACITY && rawRetention <= AUDIT_MAX_CAPACITY) retention = rawRetention
      if (Number.isInteger(rawDiskBytes) && rawDiskBytes >= AUDIT_DISK_BYTES_MIN && rawDiskBytes <= AUDIT_DISK_BYTES_MAX) diskBytes = rawDiskBytes
    } catch { /* unreadable store → the default */ }
    return { retention, diskBytes }
  }

  /**
   * Store audit settings (a full section, a partial patch, or a bare number
   * for retention-only callers). Invalid values fall back to defaults, matching
   * {@link audit}.
   *
   * @param {number|{retention?: number, diskBytes?: number}} input - the new value.
   * @returns {{retention: number, diskBytes: number}} the stored section.
   */
  setAudit (input) {
    const current = this.audit()
    const patch = typeof input === 'number' ? { retention: input } : (input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {})
    const nextRetention = Number.isInteger(patch.retention) && patch.retention >= AUDIT_MIN_CAPACITY && patch.retention <= AUDIT_MAX_CAPACITY
      ? patch.retention
      : (Object.prototype.hasOwnProperty.call(patch, 'retention') ? DEFAULT_AUDIT_RETENTION : current.retention)
    const nextDiskBytes = Number.isInteger(patch.diskBytes) && patch.diskBytes >= AUDIT_DISK_BYTES_MIN && patch.diskBytes <= AUDIT_DISK_BYTES_MAX
      ? patch.diskBytes
      : (Object.prototype.hasOwnProperty.call(patch, 'diskBytes') ? AUDIT_DISK_BYTES_DEFAULT : current.diskBytes)
    this.#withDocumentLock((existing) => {
      const current = existing !== null && typeof existing === 'object' && existing.audit !== null && typeof existing.audit === 'object'
        ? existing.audit
        : {}
      if (current.retention === nextRetention && current.diskBytes === nextDiskBytes) return undefined
      return { audit: { ...current, retention: nextRetention, diskBytes: nextDiskBytes } }
    })
    return { retention: nextRetention, diskBytes: nextDiskBytes }
  }

  /**
   * The `workspaces` section: which remote workspaces the user detached.
   *
   * Read failures degrade to the empty section. A store this plugin cannot
   * parse must not take the whole panel down with it, and "nothing is
   * disabled" is the safe fallback: the worst case is re-mounting a workspace
   * the user had unloaded, never losing access to one.
   *
   */
  workspaces () {
    try {
      return workspacesOf(this.#readDocument())
    } catch {
      return { disabled: [] }
    }
  }

  /**
   * Whether one workspace path is recorded as detached.
   *
   * @returns {boolean} whether the path is in the disabled list.
   */
  isWorkspaceDisabled (workspacePath) {
    const target = normalizeDisabledPath(workspacePath)
    if (target === undefined) return false
    return this.workspaces().disabled.includes(target)
  }

  /**
   * Add one workspace path to the disabled list.
   *
   * Idempotent and append-only, so a double click cannot record the same
   * workspace twice. The whole read-modify-write runs under the shared file
   * lock, so two DSH instances cannot discard each other's section.
   *
   */
  disableWorkspace (workspacePath) {
    const target = normalizeDisabledPath(workspacePath)
    if (target === undefined) throw new Error(`disableWorkspace: not a remote workspace path: ${JSON.stringify(workspacePath)}`)
    let written = []
    this.#withDocumentLock((existing) => {
      const section = workspacesOf(existing)
      const disabled = section.disabled.includes(target) ? section.disabled : [...section.disabled, target]
      written = disabled
      if (disabled === section.disabled) return undefined
      return { workspaces: { disabled } }
    })
    if (written.length === 0) written = [...this.workspaces().disabled]
    return written
  }

  /**
   * Remove one workspace path from the disabled list.
   *
   * @returns {boolean} whether an entry was removed.
   */
  enableWorkspace (workspacePath) {
    const target = normalizeDisabledPath(workspacePath)
    if (target === undefined) return false
    let removed = false
    this.#withDocumentLock((existing) => {
      const section = workspacesOf(existing)
      const disabled = section.disabled.filter(entry => entry !== target)
      if (disabled.length === section.disabled.length) return undefined
      removed = true
      return { workspaces: { disabled } }
    })
    return removed
  }

  /**
   * Write the document atomically (staging file + rename), merging one patch
   * so sections this plugin does not own survive. Read-modify-write runs under
   * {@link withFileLock}, so concurrent instances serialize.
   */
  #writeDocument (patch) {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
    // The re-read has to happen INSIDE the lock: merging onto a document read
    // before another process's write would discard that write even though the
    // rename itself is atomic.
    withFileLock(this.path, () => { this.#commit(patch) })
  }

  /**
   * Run a patch builder against the document as it exists under the lock.
   * Returning `undefined` skips the write entirely (and mtime stays unchanged).
   *
   * @param {(existing: object) => object | undefined} buildPatch - maps the locked document to a patch, or undefined to skip.
   */
  #withDocumentLock (buildPatch) {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
    withFileLock(this.path, () => {
      const patch = buildPatch(this.#readDocument())
      if (patch === undefined) return
      this.#commit(patch)
    })
  }

  /**
   * Merge one patch onto the on-disk document and replace it atomically.
   *
   * Callers own any locking; this only performs the staging-file write and the
   * rename that publishes it.
   *
   */
  #commit (patch) {
    const existing = this.#readDocument()
    const document = { ...existing, version: existing.version ?? 1, ...patch }
    writeFileAtomic(this.path, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 })
  }

  /** The `knownHosts` section of the document, as a mutable copy. */
  #knownHostsSection () {
    const section = knownHostsOf(this.#readDocument())
    return { ...section }
  }

  /** The `secrets` section of the document, as a mutable copy. */
  #secretsSection () {
    const section = secretsOf(this.#readDocument())
    return { ...section }
  }

  /** Return a copy of a secrets section with one alias' plaintext secret set. */
  #withSecret (section, alias, secret) {
    const next = { ...section }
    if (Object.keys(secret).length === 0) delete next[alias]
    else next[alias] = secret
    return this.#encryptSection(next)
  }

  /**
   * Encrypt every plaintext value in a secrets section, leaving ciphertext
   * untouched (so a re-save cannot double-encrypt).
   */
  #encryptSection (section) {
    const next = {}
    for (const [alias, secret] of Object.entries(section)) {
      if (secret === null || typeof secret !== 'object' || Array.isArray(secret)) continue
      const encrypted = {}
      if (isNonEmptyString(secret.password)) encrypted.password = this.codec.encrypt(secret.password)
      if (isNonEmptyString(secret.passphrase)) encrypted.passphrase = this.codec.encrypt(secret.passphrase)
      if (Object.keys(encrypted).length > 0) next[alias] = encrypted
    }
    return next
  }

  /**
   * Read the raw document. A missing or empty file is an empty document; an
   * existing but unreadable one is an error, so a save can never silently
   * clobber content this plugin failed to understand.
   */
  #readDocument () {
    // Prefer the private path. Before the first write an older install keeps
    // its document in the legacy root location; reading it there (and writing
    // it to the new path on the first save) migrates without losing hosts.
    let readPath = this.path
    if (!existsSync(readPath) && this.legacyPath !== undefined && existsSync(this.legacyPath)) {
      readPath = this.legacyPath
    }
    if (!existsSync(readPath)) {
      this.codec.setMode('file')
      return {}
    }
    const raw = readFileSync(readPath, 'utf8')
    if (raw.trim() === '') {
      this.codec.setMode('file')
      return {}
    }
    let data
    try {
      data = JSON.parse(raw)
    } catch {
      throw storeError(`host store file ${readPath} is not valid JSON; fix or remove it before editing hosts here`, STORE_UNREADABLE)
    }
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      throw storeError(`host store file ${readPath} does not contain a JSON object; fix or remove it before editing hosts here`, STORE_UNREADABLE)
    }
    // The codec's key source follows the document so a store switched to the OS
    // vault (in this or another process) decrypts through the vault.
    this.codec.setMode(vaultSectionOf(data).mode)
    return data
  }
}

// ---------------------------------------------------------------------------
// At-rest encryption for the secrets this store holds
// ---------------------------------------------------------------------------
//
// Secrets use AES-256-GCM under a random 32-byte key in its own owner-only
// file (`dsh-ssh-workspace/dsh-ssh.key`). Writer and key share one home (new
// `$DSH_HOME/dsh-ssh-workspace/`, legacy root read for migration): a key read
// beside another home is indistinguishable from a lost key.
// Ciphertext spelling `enc:v1:<base64(iv | tag | ciphertext)>`; values without
// the prefix pass through unchanged, so legacy plaintext stores and plaintext
// `~/.ssh/config` passwords keep working until migration rewrites them.
/** Ciphertext marker; bump the version when the layout changes. */
const PREFIX = 'enc:v1:'

const KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16

/**
 * How long to wait for another process's key write to finish.
 *
 * The write is 45 bytes; the entire window it covers is a single `write(2)`
 * after an `open(2)`. Fifty attempts ten milliseconds apart is half a second —
 * orders of magnitude more than the write needs, and short enough that a
 * genuinely truncated file still reports as corrupt instead of hanging.
 */
const KEY_READ_ATTEMPTS = 50
const KEY_READ_WAIT_MS = 10

/**
 * Block for `ms` without spinning. `#loadKey` is synchronous by contract, so
 * the retry for another process's half-written key file cannot `await`;
 * `Atomics.wait` is the portable sleep.
 *
 * @param {number} ms
 */
function sleepSync (ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** Absolute path the secret key is WRITTEN to (sibling of the new store). */
export function keyPath () {
  return join(workspaceDir(), 'dsh-ssh.key')
}

/** Absolute path the older releases kept the key at (read-only fallback). */
function legacyKeyPath () {
  return join(dshHome(), 'dsh-ssh.key')
}

/**
 * True when a stored value carries this module's ciphertext spelling.
 *
 * @returns {boolean} true when it is ciphertext written by {@link SecretCodec#encrypt}.
 */
export function isEncrypted (value) {
  return typeof value === 'string' && value.startsWith(PREFIX)
}

/**
 * Encrypt / decrypt stored secrets under one key.
 *
 * The key is read once and cached for the process lifetime. A missing key file
 * is created on first use; an unreadable or wrongly sized one is an error
 * rather than a silent regeneration, because a fresh key would make every
 * already-stored ciphertext undecryptable.
 */
export class SecretCodec {
  constructor (options = {}) {
    this.path = options.path ?? keyPath()
    // Only the default location falls back to the old root key. An explicit
    // path (tests, foreign keys) is used verbatim.
    this.legacyPath = options.path === undefined ? legacyKeyPath() : undefined
    // The OS vault adapter; only consulted while `mode` is `'os'`.
    this.vault = options.vault ?? createSecretVault({ dataDir: vaultDataDir() })
    /** `'file'` (historical default) or `'os'` (key held by the OS vault). */
    this.mode = 'file'
    /** @type {Buffer | undefined} */
    this.key = undefined
  }

  /**
   * Switch the key source. The cached key is forgotten on a change: the same
   * bytes live in the new place, but a stale cache would hide a missing key.
   */
  setMode (mode) {
    const next = mode === 'os' ? 'os' : 'file'
    if (next === this.mode) return
    this.mode = next
    this.key = undefined
  }

  /** Cache `key` as the key for `mode`; used right after a completed migration. */
  adoptKey (mode, key) {
    this.mode = mode === 'os' ? 'os' : 'file'
    this.key = key
  }

  /** The file-mode key, creating it on first use; for explicit migration. */
  ensureFileKey () {
    return this.#loadFileKey()
  }

  /** The key the OS vault holds; throws the fail-closed error when missing. */
  vaultKeyForMigration () {
    const key = this.#loadVaultKey()
    this.key = key
    return key
  }

  /** The key file path currently in use (the legacy root when it still holds it). */
  keyFilePath () {
    if (this.legacyPath !== undefined && !existsSync(this.path) && existsSync(this.legacyPath)) return this.legacyPath
    return this.path
  }

  /**
   * Encrypt one secret. Empty values and already-encrypted values pass through
   * (the latter so a re-save cannot double-encrypt).
   *
   * @returns {string | undefined} ciphertext, or undefined for an empty value.
   */
  encrypt (value) {
    if (typeof value !== 'string' || value === '') return undefined
    if (isEncrypted(value)) return value
    const iv = randomBytes(IV_BYTES)
    const cipher = createCipheriv('aes-256-gcm', this.#loadKey(), iv)
    const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
  }

  /**
   * Decrypt one stored secret. Plaintext (a legacy store, or an ssh-config
   * value) is returned as-is.
   *
   * @throws {Error} when the value is ciphertext this key cannot open.
   */
  decrypt (value) {
    if (typeof value !== 'string' || value === '') return undefined
    if (!isEncrypted(value)) return value
    const raw = Buffer.from(value.slice(PREFIX.length), 'base64')
    if (raw.length <= IV_BYTES + TAG_BYTES) {
      throw new Error(`stored secret is not a valid ${PREFIX} value`)
    }
    const iv = raw.subarray(0, IV_BYTES)
    const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES)
    const body = raw.subarray(IV_BYTES + TAG_BYTES)
    // Resolve the key OUTSIDE the try: a missing OS-vault key must surface as
    // VAULT_UNAVAILABLE, not be flattened into "this key does not match".
    const key = this.#loadKey()
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(tag)
      return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
    } catch {
      throw new Error(`cannot decrypt the stored secret: key file ${this.path} does not match the key it was written with`)
    }
  }

  /** Read and validate one key file. */
  #keyFrom (path) {
    const key = Buffer.from(readFileSync(path, 'utf8').trim(), 'base64')
    if (key.length !== KEY_BYTES) {
      throw new Error(`secret key file ${path} does not hold a ${KEY_BYTES}-byte key; restore the original file, or delete it and re-save the affected hosts`)
    }
    return key
  }

  /**
   * Read one key file, waiting out a write still in flight: `wx` is an
   * exclusive CREATE, not an atomic PUBLISH, so a reader can see zero bytes in
   * the gap. A short bounded wait closes it; if the file is still short after
   * that it really is corrupt.
   *
   * @param {string} path - the key file.
   * @returns {Buffer} the validated key.
   */
  #keyWhenComplete (path) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return this.#keyFrom(path)
      } catch (error) {
        if (attempt >= KEY_READ_ATTEMPTS) throw error
        sleepSync(KEY_READ_WAIT_MS)
      }
    }
  }

  /**
   * The process-wide key: read from disk, or generated and saved on first use.
   * Creation is exclusive (`wx`); the loser reads the winner's file and retries
   * briefly while it is still being written.
   *
   * @returns {Buffer} the 32-byte key.
   */
  #loadKey () {
    if (this.key !== undefined) return this.key
    if (this.mode === 'os') {
      const key = this.#loadVaultKey()
      this.key = key
      return key
    }
    return this.#loadFileKey()
  }

  /**
   * Fail-closed read of the key from the OS vault.
   *
   * Never creates a key file and never falls back to file mode: the document
   * says the vault is authoritative, and a fresh key would make every stored
   * ciphertext undecryptable.
   *
   * @returns {Buffer} the 32-byte master key.
   */
  #loadVaultKey () {
    let key
    try {
      key = this.vault?.get?.()
    } catch (error) {
      throw storeError(`the OS credential vault could not provide the master key: ${errorMessageOf(error)}`, VAULT_UNAVAILABLE)
    }
    if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
      throw storeError('the OS credential vault holds no usable master key; restore it through the OS vault, or switch back to file mode while the vault is available', VAULT_UNAVAILABLE)
    }
    return key
  }

  /** Read the key from its file, or generate one on first use. */
  #loadFileKey () {
    // Read the new key first; an older install keeps it in the legacy root.
    // Reading it there decrypts the migrated document's ciphertext. We never
    // copy or regenerate it here: a fresh key would make every already-stored
    // ciphertext undecryptable, so the legacy key stays the source of truth
    // until the user deliberately moves it.
    let readPath = this.path
    if (!existsSync(readPath) && this.legacyPath !== undefined && existsSync(this.legacyPath)) {
      readPath = this.legacyPath
    }
    if (existsSync(readPath)) {
      // Not `#keyFrom`: this file may exist because another process created it
      // a microsecond ago and has not written its bytes yet. Both readers go
      // through the same bounded wait — the previous code only retried on the
      // `EEXIST` path, so a reader that arrived on THIS path saw the empty file
      // and reported it as corruption.
      const key = this.#keyWhenComplete(readPath)
      this.key = key
      return key
    }
    const key = randomBytes(KEY_BYTES)
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
    try {
      writeFileSync(this.path, `${key.toString('base64')}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      // Another process won the create. Read its key, waiting out a write that
      // is still in flight rather than calling a half-written file corrupt.
      const existing = this.#keyWhenComplete(this.path)
      this.key = existing
      return existing
    }
    // The mode above only applies to a fresh file; tighten an existing one too.
    // Best-effort: win32 (and some network filesystems) may not honor it.
    try { chmodSync(this.path, 0o600) } catch { /* mode unsupported here */ }
    this.key = key
    return key
  }
}
