import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../core/atomic-write.js";
import { LockError, withFileLock as withCoreFileLock } from "../core/file-lock.js";
import { VAULT_ERROR, VAULT_UNAVAILABLE, createSecretVault } from "./secret-vault.js";
import { DEFAULT_PREFERENCES, DEFAULT_TRANSFER_POLICY, EDITOR_FONT_MAX, EDITOR_FONT_MIN, FILE_VIEW_MODES, TRANSFER_POLICIES, clampFontSize, preferencesOf } from "./preferences.js";
import { normalizeLocalToolGroups } from "../core/tool-groups.js";
import { isValidHostKeyType } from "../core/shared.js";
import { checkJumpChain, normalizeJumpChain, parseJumpChain } from "./ssh-config.js";
import {
  AUDIT_CAPACITY,
  AUDIT_DISK_BYTES_DEFAULT,
  AUDIT_DISK_BYTES_MAX,
  AUDIT_DISK_BYTES_MIN,
  AUDIT_MAX_CAPACITY,
  AUDIT_MIN_CAPACITY
} from "../engine/audit-limits.js";
const DEFAULT_AUDIT_RETENTION = AUDIT_CAPACITY;
import { DEFAULT_PREFERENCES as DEFAULT_PREFERENCES2, EDITOR_FONT_MAX as EDITOR_FONT_MAX2, EDITOR_FONT_MIN as EDITOR_FONT_MIN2, FILE_VIEW_MODES as FILE_VIEW_MODES2, clampFontSize as clampFontSize2, fontSizeInRange, preferencesOf as preferencesOf2 } from "./preferences.js";
import { VAULT_ERROR as VAULT_ERROR2, VAULT_UNAVAILABLE as VAULT_UNAVAILABLE2, createSecretVault as createSecretVault2 } from "./secret-vault.js";
function dshHome() {
  const home = process.env.DSH_HOME;
  return typeof home === "string" && home !== "" ? home : join(homedir(), ".dsh");
}
function workspaceDir() {
  return join(dshHome(), "dsh-ssh-workspace");
}
function vaultDataDir() {
  return join(workspaceDir(), "vault");
}
function storePath() {
  return join(workspaceDir(), "dsh-ssh.json");
}
function legacyStorePath() {
  return join(dshHome(), "dsh-ssh.json");
}
function storeError(message, code) {
  return Object.assign(new Error(message), { code });
}
const VAULT_AVAILABILITY_TTL_MS = 3e4;
function errorMessageOf(error) {
  return error instanceof Error ? error.message : String(error);
}
const STORE_INVALID = "STORE_INVALID";
const STORE_CONFLICT = "STORE_CONFLICT";
const STORE_UNREADABLE = "STORE_UNREADABLE";
function withFileLock(path, write) {
  try {
    return withCoreFileLock(path, write, { label: "host store" });
  } catch (error) {
    if (error instanceof LockError) throw storeError(error.message, STORE_UNREADABLE);
    throw error;
  }
}
const ALIAS_PATTERN = /^[^\s/\\*?"]+$/u;
function validateAlias(alias) {
  if (typeof alias !== "string" || alias === "") return "alias is required";
  if (alias.length > 64) return "alias must be at most 64 characters";
  if (alias.startsWith("-")) return 'alias must not start with "-"';
  if (!ALIAS_PATTERN.test(alias)) return "alias must not contain whitespace, slashes, quotes, or wildcards";
  return void 0;
}
function validateHostEntry(entry) {
  const problems = [];
  const aliasError = validateAlias(entry?.alias);
  if (aliasError !== void 0) problems.push(aliasError);
  if (typeof entry?.host !== "string" || entry.host.trim() === "") problems.push("host is required");
  if (!Number.isInteger(entry?.port) || entry.port < 1 || entry.port > 65535) problems.push("port must be an integer between 1 and 65535");
  if (typeof entry?.user !== "string" || entry.user.trim() === "") problems.push("user is required");
  const auth = entry?.auth;
  if (auth?.kind === "key") {
    if (!isNonEmptyString(auth.keyPath)) problems.push("a private key path is required for key auth");
  } else if (auth?.kind !== "password" && auth?.kind !== "agent") {
    problems.push("auth kind must be one of key, password, agent");
  }
  for (const flag of ["agentForward", "compress"]) {
    if (entry?.[flag] !== void 0 && typeof entry[flag] !== "boolean") problems.push(`${flag} must be a boolean when present`);
  }
  if (entry?.defaultDir !== void 0) {
    const defaultDirError = defaultDirProblem(entry.defaultDir);
    if (defaultDirError !== void 0) problems.push(defaultDirError);
  }
  const jumpProblem = jumpChainProblem(entry?.proxyJump, entry?.alias);
  if (jumpProblem !== void 0) problems.push(`proxyJump: ${jumpProblem}`);
  return problems;
}
function jumpChainProblem(value, alias) {
  try {
    const verdict = checkJumpChain(parseJumpChain(value), alias);
    return verdict.ok === true ? void 0 : verdict.error;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
function normalizeStoredJump(value, alias) {
  try {
    return normalizeJumpChain(value, alias);
  } catch (error) {
    throw storeError(`proxyJump: ${error instanceof Error ? error.message : String(error)}`, STORE_INVALID);
  }
}
function defaultDirProblem(value) {
  if (typeof value !== "string" || !value.startsWith("/")) {
    return 'defaultDir must be an absolute remote path starting with "/"';
  }
  if (/[\u0000-\u001f\u007f]/u.test(value)) return "defaultDir must not contain control characters";
  return void 0;
}
function normalizeDefaultDir(value) {
  if (typeof value !== "string") throw storeError("defaultDir must be a string", STORE_INVALID);
  const dir = value.trim();
  if (dir === "") return "";
  const problem = defaultDirProblem(dir);
  if (problem !== void 0) throw storeError(problem, STORE_INVALID);
  return dir;
}
function isNonEmptyString(value) {
  return typeof value === "string" && value !== "";
}
function normalizeAuthForStore(auth) {
  if (auth?.kind === "key") return { kind: "key", keyPath: String(auth.keyPath ?? "").trim() };
  if (auth?.kind === "password") return { kind: "password" };
  const normalized = { kind: "agent" };
  if (isNonEmptyString(auth?.agentPath)) normalized.agentPath = auth.agentPath.trim();
  return normalized;
}
function requiredSecret(auth, current) {
  if (auth?.kind === "password") {
    const password = isNonEmptyString(auth.password) ? auth.password : current?.password;
    if (!isNonEmptyString(password)) throw storeError("a password is required for password auth", STORE_INVALID);
    return { password };
  }
  if (auth?.kind === "key") {
    const passphrase = isNonEmptyString(auth.passphrase) ? auth.passphrase : current?.passphrase;
    return isNonEmptyString(passphrase) ? { passphrase } : {};
  }
  return {};
}
function buildEntry(payload) {
  const now = Date.now();
  const alias = String(payload?.alias ?? "").trim();
  const entry = {
    alias,
    host: String(payload?.host ?? "").trim(),
    port: Number.isInteger(payload?.port) ? payload.port : 22,
    user: String(payload?.user ?? "").trim(),
    auth: normalizeAuthForStore(payload?.auth),
    proxyJump: payload?.proxyJump === void 0 ? [] : normalizeStoredJump(payload.proxyJump, alias),
    // Tags are a user-visible index, not free text: the panel's search box and
    // the agent tool both match against them, so `['prod ', 'prod']` must not
    // become two entries that show as one label. Trimmed, blank-dropped and
    // de-duplicated here — the save route normalizes too, and this is the half
    // that also covers a store file written by hand.
    tags: normalizeTags(payload?.tags),
    createdAt: now,
    updatedAt: now
  };
  const description = typeof payload?.description === "string" ? normalizeDescription(payload.description) : "";
  if (description !== "") entry.description = description;
  const defaultDir = payload?.defaultDir === void 0 ? "" : normalizeDefaultDir(payload.defaultDir);
  if (defaultDir !== "") entry.defaultDir = defaultDir;
  if (payload?.agentForward === true) entry.agentForward = true;
  if (payload?.compress === true) entry.compress = true;
  return entry;
}
function mergeAuth(currentAuth, patch) {
  const kind = patch?.kind;
  if (kind !== currentAuth?.kind) {
    if (kind === "key" && !isNonEmptyString(patch.keyPath)) throw storeError("switching to key auth requires a key path", STORE_INVALID);
    return normalizeAuthForStore(patch);
  }
  if (kind === "password") return { kind: "password" };
  return normalizeAuthForStore(patch);
}
function mergeEntry(current, patch) {
  const merged = { ...current };
  if (patch?.alias !== void 0) merged.alias = String(patch.alias).trim();
  if (patch?.host !== void 0) merged.host = String(patch.host).trim();
  if (Number.isInteger(patch?.port)) merged.port = patch.port;
  if (patch?.user !== void 0) merged.user = String(patch.user).trim();
  if (patch?.auth !== void 0) merged.auth = mergeAuth(current.auth, patch.auth);
  if (patch?.description !== void 0) {
    const description = normalizeDescription(patch.description);
    if (description === "") delete merged.description;
    else merged.description = description;
  }
  if (patch?.defaultDir !== void 0) {
    const defaultDir = normalizeDefaultDir(patch.defaultDir);
    if (defaultDir === "") delete merged.defaultDir;
    else merged.defaultDir = defaultDir;
  }
  if (patch?.tags !== void 0) merged.tags = normalizeTags(patch.tags);
  const storedJump = merged.proxyJump;
  const jumpInput = patch?.proxyJump !== void 0 ? patch.proxyJump : typeof storedJump === "string" ? storedJump.split(",").map((item) => item.trim()).filter((item) => item !== "") : storedJump ?? [];
  merged.proxyJump = normalizeStoredJump(jumpInput, merged.alias);
  for (const flag of ["agentForward", "compress"]) {
    if (typeof patch?.[flag] === "boolean") {
      if (patch[flag]) merged[flag] = true;
      else delete merged[flag];
    }
  }
  return merged;
}
const MAX_TAGS = 7;
const MAX_DESCRIPTION_CHARS = 70;
function normalizeDescription(value) {
  return [...String(value ?? "").trim()].slice(0, MAX_DESCRIPTION_CHARS).join("");
}
function normalizeTags(value) {
  if (value === void 0 || value === null) return [];
  if (!Array.isArray(value)) throw storeError("tags must be an array of strings", STORE_INVALID);
  return [...new Set(
    value.filter((tag) => typeof tag === "string").flatMap((tag) => tag.split(/[,，]/u)).map((tag) => tag.trim()).filter((tag) => tag !== "")
  )].slice(0, MAX_TAGS);
}
function hostEntriesOf(document) {
  const hosts = document?.hosts;
  if (!Array.isArray(hosts)) return [];
  return hosts.filter((entry) => entry !== null && typeof entry === "object" && typeof entry.alias === "string" && entry.alias !== "");
}
function disabledAliasesOf(document) {
  const section = document?.disabledAliases;
  if (!Array.isArray(section)) return [];
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const value of section) {
    if (typeof value !== "string") continue;
    const alias = value.trim();
    if (alias === "" || seen.has(alias)) continue;
    seen.add(alias);
    out.push(alias);
  }
  return out;
}
function secretsOf(document) {
  const section = document?.secrets;
  if (section === null || typeof section !== "object" || Array.isArray(section)) return {};
  return { ...section };
}
function vaultSectionOf(document) {
  const section = document?.vault;
  const mode = section?.mode === "os" ? "os" : "file";
  const backend = typeof section?.backend === "string" && section.backend !== "" ? section.backend : void 0;
  return backend === void 0 ? { mode } : { mode, backend };
}
function recentOf(document) {
  const section = document?.recent;
  if (section === null || typeof section !== "object" || Array.isArray(section)) return {};
  const out = {};
  for (const [alias, value] of Object.entries(section)) {
    if (alias === "") continue;
    if (typeof value === "number" && Number.isFinite(value) && value > 0) out[alias] = value;
  }
  return out;
}
const MAX_RECENT = 100;
function autoConnectHostsOf(document) {
  const section = document?.autoConnect;
  if (!Array.isArray(section)) return [];
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const candidate of section) {
    if (typeof candidate !== "string") continue;
    const alias = candidate.trim();
    if (alias === "" || seen.has(alias)) continue;
    seen.add(alias);
    out.push(alias);
  }
  return out;
}
function knownHostsOf(document) {
  const section = document?.knownHosts;
  if (section === null || typeof section !== "object" || Array.isArray(section)) return {};
  return { ...section };
}
function pendingHostKeysOf(document) {
  const section = document?.pendingHostKeys;
  if (section === null || typeof section !== "object" || Array.isArray(section)) return {};
  return { ...section };
}
function normalizePendingHostKey(alias, record) {
  if (typeof alias !== "string" || alias === "") return void 0;
  if (record === null || typeof record !== "object" || Array.isArray(record)) return void 0;
  const keyType = isValidHostKeyType(record.keyType) ? record.keyType : "";
  const fingerprint = typeof record.fingerprint === "string" && /^SHA256:[A-Za-z0-9+/]{43}$/u.test(record.fingerprint) ? record.fingerprint : "";
  if (keyType === "" || fingerprint === "") return void 0;
  return { alias, keyType, fingerprint, ...Number.isFinite(record.at) ? { at: record.at } : {} };
}
function isStoredPort(value) {
  return Number.isInteger(value) && value >= 1 && value <= 65535;
}
function normalizeForwardEntry(candidate) {
  if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) return void 0;
  const id = typeof candidate.id === "string" ? candidate.id.trim() : "";
  const alias = typeof candidate.alias === "string" ? candidate.alias.trim() : "";
  if (id === "" || alias === "") return void 0;
  if (!isStoredPort(candidate.remotePort) || !isStoredPort(candidate.localPort)) return void 0;
  return {
    id,
    alias,
    remoteHost: typeof candidate.remoteHost === "string" && candidate.remoteHost !== "" ? candidate.remoteHost : "127.0.0.1",
    remotePort: candidate.remotePort,
    localHost: typeof candidate.localHost === "string" && candidate.localHost !== "" ? candidate.localHost : "127.0.0.1",
    localPort: candidate.localPort,
    enabled: candidate.enabled !== false,
    autoStart: candidate.autoStart === true,
    ...Number.isFinite(candidate.createdAt) ? { createdAt: candidate.createdAt } : {}
  };
}
function forwardsOf(document) {
  const section = document?.forwards;
  if (section === null || typeof section !== "object" || Array.isArray(section)) {
    return { settings: { autoStart: false, autoStartMigrated: false }, items: [] };
  }
  const settings = section.settings !== null && typeof section.settings === "object" && !Array.isArray(section.settings) ? section.settings : {};
  const legacyAutoStart = settings.autoStart === true;
  const migrated = settings.autoStartMigrated === true;
  const items = Array.isArray(section.items) ? section.items.map((candidate) => {
    const entry = normalizeForwardEntry(candidate);
    if (entry === void 0) return void 0;
    return migrated || typeof candidate?.autoStart === "boolean" ? entry : { ...entry, autoStart: legacyAutoStart };
  }).filter((entry) => entry !== void 0) : [];
  return {
    settings: { autoStart: legacyAutoStart, autoStartMigrated: migrated },
    items
  };
}
function nextForwardSection(document) {
  const section = forwardsOf(document);
  return {
    settings: { ...section.settings, autoStartMigrated: true },
    items: section.items
  };
}
function passthroughOf(document) {
  const section = document?.passthrough;
  if (section === null || typeof section !== "object" || Array.isArray(section)) {
    return { scheme: void 0, remoteMissFallback: void 0 };
  }
  const scheme = typeof section.scheme === "string" && section.scheme.trim() !== "" ? section.scheme.trim() : void 0;
  return {
    scheme,
    remoteMissFallback: typeof section.remoteMissFallback === "boolean" ? section.remoteMissFallback : void 0
  };
}
function normalizeDisabledPath(candidate) {
  if (typeof candidate !== "string") return void 0;
  const trimmed = candidate.trim();
  if (!trimmed.startsWith("ssh://") || trimmed.length <= "ssh://".length) return void 0;
  return trimmed;
}
function workspacesOf(document) {
  const section = document?.workspaces;
  if (section === null || typeof section !== "object" || Array.isArray(section)) return { disabled: [] };
  const listed = Array.isArray(section.disabled) ? section.disabled : [];
  const disabled = [];
  const seen = /* @__PURE__ */ new Set();
  for (const entry of listed) {
    const path = normalizeDisabledPath(entry);
    if (path === void 0 || seen.has(path)) continue;
    seen.add(path);
    disabled.push(path);
  }
  return { disabled };
}
class HostConfigStore {
  /** Cached result of the OS-vault probe; `/status` is polled, spawns are not. */
  #vaultProbe = void 0;
  constructor(path, codec) {
    this.path = path ?? storePath();
    this.legacyPath = path === void 0 ? legacyStorePath() : void 0;
    this.codec = codec ?? new SecretCodec();
  }
  /**
   * Every stored entry, in file order.
   *
   * @throws {Error} when the file exists but cannot be read as a document.
   */
  load() {
    const document = this.#readDocument();
    const hosts = Array.isArray(document.hosts) ? document.hosts : [];
    return hosts.filter((entry) => entry !== null && typeof entry === "object" && typeof entry.alias === "string" && entry.alias !== "");
  }
  /**
   * Find one entry by alias.
   *
   * @returns {object | undefined} the entry, when stored.
   */
  find(alias) {
    return this.load().find((entry) => entry.alias === alias);
  }
  /**
   * Create one entry.
   *
   * @throws {Error} on validation failure or an alias collision.
   */
  create(payload) {
    const entry = buildEntry(payload);
    const problems = validateHostEntry(entry);
    if (problems.length > 0) throw storeError(problems.join("; "), STORE_INVALID);
    const secret = requiredSecret(payload?.auth, void 0);
    this.#withDocumentLock((existing) => {
      const entries = hostEntriesOf(existing);
      if (entries.some((current) => current.alias === entry.alias)) {
        throw storeError(`host ${JSON.stringify(payload?.alias)} already exists in the store`, STORE_CONFLICT);
      }
      return {
        hosts: [...entries, entry],
        secrets: this.#withSecret(secretsOf(existing), entry.alias, secret)
      };
    });
    return entry;
  }
  /**
   * Update one entry.
   *
   * @throws {Error} when the entry is missing or the result is invalid.
   */
  update(alias, patch) {
    let updated;
    this.#withDocumentLock((existing) => {
      const entries = hostEntriesOf(existing);
      const index = entries.findIndex((entry) => entry.alias === alias);
      if (index === -1) {
        throw storeError(`host ${JSON.stringify(alias)} is not in the editable store (it may come from ~/.ssh/config)`, STORE_INVALID);
      }
      const merged = mergeEntry(entries[index], patch);
      const problems = validateHostEntry(merged);
      if (problems.length > 0) throw storeError(problems.join("; "), STORE_INVALID);
      updated = { ...merged, updatedAt: Date.now() };
      if (merged.alias !== alias && entries.some((entry, i) => i !== index && entry.alias === merged.alias)) {
        throw storeError(`alias ${JSON.stringify(merged.alias)} is already taken`, STORE_CONFLICT);
      }
      const previous = this.secretFor(alias);
      const secret = patch?.auth === void 0 ? previous ?? {} : requiredSecret(patch.auth, previous);
      const next = entries.slice();
      next[index] = updated;
      const section = secretsOf(existing);
      if (merged.alias !== alias) delete section[alias];
      const pending = pendingHostKeysOf(existing);
      if (merged.alias !== alias) delete pending[alias];
      else if (entries[index].host !== merged.host || entries[index].port !== merged.port) delete pending[merged.alias];
      return { hosts: next, secrets: this.#withSecret(section, merged.alias, secret), pendingHostKeys: pending };
    });
    return updated;
  }
  /**
   * Remove one entry.
   *
   * @returns {boolean} true when an entry was removed.
   * @throws {Error} when the alias is not stored.
   */
  delete(alias) {
    this.#withDocumentLock((existing) => {
      const entries = hostEntriesOf(existing);
      const next = entries.filter((entry) => entry.alias !== alias);
      if (next.length === entries.length) {
        throw storeError(`host ${JSON.stringify(alias)} is not in the editable store`, STORE_INVALID);
      }
      const secrets = secretsOf(existing);
      delete secrets[alias];
      const pending = pendingHostKeysOf(existing);
      delete pending[alias];
      return { hosts: next, secrets, pendingHostKeys: pending };
    });
    return true;
  }
  /**
   * The decrypted secret stored for one alias, when there is one.
   *
   * @returns {{password?: string, passphrase?: string} | undefined} the plaintext secret.
   * @throws {Error} when the stored value cannot be decrypted with the current key.
   */
  secretFor(alias) {
    const raw = this.#secretsSection()[alias];
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return void 0;
    const codec = this.codec;
    const secret = {};
    try {
      if (isNonEmptyString(raw.password)) secret.password = codec.decrypt(raw.password);
      if (isNonEmptyString(raw.passphrase)) secret.passphrase = codec.decrypt(raw.passphrase);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const code = error?.code === VAULT_UNAVAILABLE ? VAULT_UNAVAILABLE : STORE_UNREADABLE;
      throw storeError(`cannot read the stored secret for host ${JSON.stringify(alias)}: ${reason}`, code);
    }
    return Object.keys(secret).length > 0 ? secret : void 0;
  }
  /**
   * Encrypt every secret still stored as plaintext on an entry (the format
   * before this module grew a codec) and move it into the `secrets` section.
   *
   * Runs once at startup, best-effort: a file this plugin cannot understand is
   * left alone rather than clobbered.
   *
   */
  encryptStoredSecrets() {
    let migrated = 0;
    this.#withDocumentLock((existing) => {
      const entries = hostEntriesOf(existing);
      const secrets = secretsOf(existing);
      const next = entries.map((entry) => {
        const auth = entry.auth;
        if (auth === null || typeof auth !== "object") return entry;
        const password = isNonEmptyString(auth.password) ? auth.password : void 0;
        const passphrase = isNonEmptyString(auth.passphrase) ? auth.passphrase : void 0;
        if (password === void 0 && passphrase === void 0) return entry;
        const secret = { ...secrets[entry.alias] ?? {} };
        if (password !== void 0) secret.password = password;
        if (passphrase !== void 0) secret.passphrase = passphrase;
        secrets[entry.alias] = secret;
        migrated += 1;
        return { ...entry, auth: normalizeAuthForStore(auth) };
      });
      if (migrated === 0) return void 0;
      return { hosts: next, secrets: this.#encryptSection(secrets) };
    });
    return migrated;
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
  vaultStatus(options = {}) {
    const mode = vaultSectionOf(this.#readDocument()).mode;
    const probe = this.#availability(options.refresh === true);
    return {
      mode,
      ...typeof probe.backend === "string" ? { backend: probe.backend } : {},
      available: probe.ok === true,
      ...typeof probe.reason === "string" && probe.reason !== "" ? { reason: probe.reason } : {}
    };
  }
  /**
   * Move the master key into the OS vault and delete the key file.
   *
   * Runs entirely under the store lock: check availability → keep the existing
   * (or freshly generated) file key → write it to the vault → read it back and
   * compare byte-for-byte → record `vault.mode = 'os'` → remove the key file.
   * Any failure leaves file mode with the key file untouched (or restored).
   */
  enableVault() {
    mkdirSync(dirname(this.path), { recursive: true, mode: 448 });
    withFileLock(this.path, () => {
      const current = vaultSectionOf(this.#readDocument());
      if (current.mode === "os") return;
      const vault = this.codec.vault;
      const probe = vault.available();
      if (probe?.ok !== true) {
        throw storeError(`the OS credential vault is not available: ${probe?.reason ?? "unknown reason"}`, VAULT_UNAVAILABLE);
      }
      const key = this.codec.ensureFileKey();
      const keyFile = this.codec.keyFilePath();
      vault.set(key);
      let readBack;
      try {
        readBack = vault.get();
      } catch (error) {
        try {
          vault.delete();
        } catch {
        }
        throw storeError(`the OS credential vault could not read the key back: ${errorMessageOf(error)}`, VAULT_UNAVAILABLE);
      }
      if (!Buffer.isBuffer(readBack) || !readBack.equals(key)) {
        try {
          vault.delete();
        } catch {
        }
        throw storeError("the OS credential vault returned a different key than the one written; the store stays in file mode and the key file is kept", VAULT_ERROR);
      }
      this.#commit({ vault: { mode: "os", backend: probe.backend, updatedAt: Date.now() } });
      try {
        rmSync(keyFile, { force: true });
      } catch (error) {
        this.#commit({ vault: { mode: "file", updatedAt: Date.now() } });
        try {
          vault.delete();
        } catch {
        }
        throw storeError(`could not remove the secret key file ${keyFile}: ${errorMessageOf(error)}; the store stays in file mode`, VAULT_ERROR);
      }
      this.codec.adoptKey("os", key);
    });
    return this.vaultStatus({ refresh: true });
  }
  /**
   * Move the master key back to the key file and drop the OS entry.
   *
   * Writes the key file atomically (0600), verifies the read-back, removes the
   * OS entry, then records `vault.mode = 'file'`. A vault delete failure keeps
   * OS mode and reports it instead of claiming a half-done migration.
   */
  disableVault() {
    mkdirSync(dirname(this.path), { recursive: true, mode: 448 });
    withFileLock(this.path, () => {
      const current = vaultSectionOf(this.#readDocument());
      if (current.mode !== "os") return;
      const vault = this.codec.vault;
      let key;
      try {
        key = this.codec.vaultKeyForMigration();
      } catch (error) {
        throw storeError(`the OS credential vault could not provide the master key: ${errorMessageOf(error)}`, VAULT_UNAVAILABLE);
      }
      const target = this.codec.path;
      mkdirSync(dirname(target), { recursive: true, mode: 448 });
      writeFileAtomic(target, `${key.toString("base64")}
`, { mode: 384 });
      try {
        chmodSync(target, 384);
      } catch {
      }
      const restored = Buffer.from(readFileSync(target, "utf8").trim(), "base64");
      if (!restored.equals(key)) {
        try {
          rmSync(target, { force: true });
        } catch {
        }
        throw storeError("the restored key file did not read back identically; the store stays on the OS vault", VAULT_ERROR);
      }
      try {
        vault.delete();
      } catch (error) {
        try {
          rmSync(target, { force: true });
        } catch {
        }
        throw storeError(`the OS credential vault could not remove its entry: ${errorMessageOf(error)}; the store stays on the OS vault`, VAULT_ERROR);
      }
      try {
        this.#commit({ vault: { mode: "file", updatedAt: Date.now() } });
      } catch (error) {
        try {
          vault.set(key);
        } catch {
        }
        throw error;
      }
      this.codec.adoptKey("file", key);
    });
    return this.vaultStatus();
  }
  /** Probe the vault adapter, caching the answer for a short window. */
  #availability(refresh) {
    const now = Date.now();
    if (!refresh && this.#vaultProbe !== void 0 && now - this.#vaultProbe.at < VAULT_AVAILABILITY_TTL_MS) {
      return this.#vaultProbe.result;
    }
    let result;
    try {
      result = this.codec.vault.available();
    } catch (error) {
      result = { ok: false, backend: this.codec.vault?.backend, reason: `credential vault probe failed: ${errorMessageOf(error)}` };
    }
    if (result === null || typeof result !== "object") result = { ok: false, backend: this.codec.vault?.backend, reason: "credential vault probe returned no result" };
    this.#vaultProbe = { at: now, result };
    return result;
  }
  /**
   * Write the whole file atomically (staging file + rename), replacing the
   * host list with `entries`. Use {@link mutateHosts} when concurrent writers
   * must merge; the LIST here comes from the caller's earlier read.
   */
  save(entries) {
    this.#writeDocument({ hosts: entries });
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
  mutateHosts(transform) {
    let written = [];
    this.#withDocumentLock((existing) => {
      const current = Array.isArray(existing.hosts) ? existing.hosts : [];
      const next = transform(current.map((entry) => ({ ...entry })));
      if (!Array.isArray(next)) throw new Error("mutateHosts: the transform must return an array");
      written = next;
      return { hosts: next };
    });
    return written;
  }
  /**
   * The stored host-key record for one alias, when one was recorded.
   *
   * @returns {{host?: string, port?: number, keyType: string, fingerprint: string, recordedAt?: number} | undefined} the record.
   */
  knownHostKey(alias) {
    const record = this.#knownHostsSection()[alias];
    if (record === null || typeof record !== "object" || Array.isArray(record)) return void 0;
    if (typeof record.fingerprint !== "string" || record.fingerprint === "") return void 0;
    return {
      ...typeof record.host === "string" && record.host !== "" ? { host: record.host } : {},
      ...Number.isInteger(record.port) ? { port: record.port } : {},
      keyType: typeof record.keyType === "string" && record.keyType !== "" ? record.keyType : "unknown",
      fingerprint: record.fingerprint,
      ...Number.isFinite(record.recordedAt) ? { recordedAt: record.recordedAt } : {}
    };
  }
  /**
   * The fingerprints a server presented on first contact that the user has not
   * confirmed yet, restored on boot so 「待确认指纹」 survives a DSH restart.
   *
   * @returns {Array<{alias: string, keyType: string, fingerprint: string, at?: number}>} pending rows.
   */
  pendingHostKeys() {
    const section = pendingHostKeysOf(this.#readDocument());
    const rows = [];
    for (const [alias, record] of Object.entries(section)) {
      const normalized = normalizePendingHostKey(alias, record);
      if (normalized !== void 0) rows.push(normalized);
    }
    return rows;
  }
  /**
   * The pending (unconfirmed) host-key record for one alias, when present.
   * @returns {{alias: string, keyType: string, fingerprint: string, at?: number} | undefined} the row.
   */
  pendingHostKey(alias) {
    return this.pendingHostKeys().find((row) => row.alias === alias);
  }
  /**
   * Remember a fingerprint the server presented on first contact, before the
   * user has confirmed it. Confirming (`rememberHostKey`) or forgetting
   * (`forgetHostKey`) removes the pending entry in the same locked write.
   */
  rememberPendingHostKey(alias, record) {
    const normalized = normalizePendingHostKey(alias, record);
    if (normalized === void 0) return void 0;
    const entry = { ...normalized, at: Number.isFinite(record?.at) ? record.at : Date.now() };
    this.#withDocumentLock((existing) => {
      const section = pendingHostKeysOf(existing);
      section[alias] = entry;
      return { pendingHostKeys: section };
    });
    return entry;
  }
  /**
   * Drop the pending fingerprint for one alias.
   * @returns {boolean} whether a pending entry was removed.
   */
  forgetPendingHostKey(alias) {
    let removed = false;
    this.#withDocumentLock((existing) => {
      const section = pendingHostKeysOf(existing);
      if (section[alias] === void 0) return void 0;
      delete section[alias];
      removed = true;
      return { pendingHostKeys: section };
    });
    return removed;
  }
  /**
   * The alias → last-used map, newest first is NOT implied: callers sort.
   *
   * @returns {Record<string, number>} alias → epoch milliseconds.
   */
  recentHosts() {
    try {
      return recentOf(this.#readDocument());
    } catch {
      return {};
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
  autoConnectHosts() {
    try {
      return autoConnectHostsOf(this.#readDocument());
    } catch {
      return [];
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
  setAutoConnect(alias, enabled) {
    const target = typeof alias === "string" ? alias.trim() : "";
    if (target === "") return this.autoConnectHosts();
    let result = [];
    this.#withDocumentLock((existing) => {
      const current = autoConnectHostsOf(existing);
      const has = current.includes(target);
      const want = enabled === true;
      if (has === want) {
        result = current;
        return void 0;
      }
      const next = want ? [...current, target] : current.filter((name) => name !== target);
      result = next;
      return { autoConnect: next };
    });
    return result;
  }
  /**
   * Whether one stored host is switched on. Absent means ON (opt-out), so
   * pre-existing stores keep every host enabled.
   *
   * @param {string} alias - host alias.
   * @returns {boolean} true unless the entry says `enabled: false`.
   */
  isHostEnabled(alias) {
    const target = typeof alias === "string" ? alias.trim() : "";
    if (target === "") return true;
    try {
      const stored = this.find(target);
      if (stored !== void 0) return stored.enabled !== false;
    } catch {
      return true;
    }
    try {
      return !disabledAliasesOf(this.#readDocument()).includes(target);
    } catch {
      return true;
    }
  }
  /**
   * The ~/.ssh/config aliases the power switch is holding off.
   *
   * @returns {string[]} the stored list, normalized.
   */
  disabledAliases() {
    try {
      return disabledAliasesOf(this.#readDocument());
    } catch {
      return [];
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
  setHostEnabled(alias, enabled) {
    const target = typeof alias === "string" ? alias.trim() : "";
    const want = enabled === true;
    let written = want;
    this.#withDocumentLock((existing) => {
      const entries = hostEntriesOf(existing);
      const index = entries.findIndex((entry2) => entry2.alias === target);
      if (index === -1) {
        const current2 = disabledAliasesOf(existing);
        const listed = current2.includes(target);
        if (listed === !want) {
          written = want;
          return void 0;
        }
        written = want;
        return { disabledAliases: want ? current2.filter((alias2) => alias2 !== target) : [...current2, target] };
      }
      const current = entries[index];
      const isOn = current.enabled !== false;
      if (isOn === want) {
        written = want;
        return void 0;
      }
      const entry = { ...current, updatedAt: Date.now() };
      if (want) delete entry.enabled;
      else entry.enabled = false;
      const next = entries.slice();
      next[index] = entry;
      written = want;
      return { hosts: next };
    });
    return written;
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
  noteHostUsed(alias, at) {
    const target = typeof alias === "string" ? alias.trim() : "";
    if (target === "") return;
    const when = typeof at === "number" && Number.isFinite(at) ? at : Date.now();
    try {
      this.#withDocumentLock((existing) => {
        const section = recentOf(existing);
        section[target] = when;
        const entries = Object.entries(section).sort((left, right) => right[1] - left[1]);
        const next = {};
        for (const [name, value] of entries.slice(0, MAX_RECENT)) next[name] = value;
        return { recent: next };
      });
    } catch {
    }
  }
  /**
   * Record the host key observed on a first connection (TOFU).
   *
   */
  rememberHostKey(alias, record) {
    const entry = {
      ...typeof record?.host === "string" && record.host !== "" ? { host: record.host } : {},
      ...Number.isInteger(record?.port) ? { port: record.port } : {},
      keyType: isValidHostKeyType(record?.keyType) ? record.keyType : "unknown",
      fingerprint: String(record?.fingerprint ?? ""),
      recordedAt: Date.now()
    };
    this.#withDocumentLock((existing) => {
      const section = knownHostsOf(existing);
      section[alias] = entry;
      const pending = pendingHostKeysOf(existing);
      delete pending[alias];
      return { knownHosts: section, pendingHostKeys: pending };
    });
  }
  /**
   * Drop the recorded host key for one alias; the next connection re-records
   * (and thereby re-trusts) whatever the server presents.
   *
   * @returns {boolean} whether a record was removed.
   */
  forgetHostKey(alias) {
    let removed = false;
    this.#withDocumentLock((existing) => {
      const section = knownHostsOf(existing);
      const pending = pendingHostKeysOf(existing);
      const hadKnown = section[alias] !== void 0;
      const hadPending = pending[alias] !== void 0;
      if (!hadKnown && !hadPending) return void 0;
      if (hadKnown) {
        delete section[alias];
        removed = true;
      }
      if (hadPending) delete pending[alias];
      removed = true;
      return { knownHosts: section, pendingHostKeys: pending };
    });
    return removed;
  }
  /**
   * The saved port-forward section.
   *
   * Read failures degrade to the empty section: a store this plugin cannot
   * parse must not take the whole panel down with it, and the caller only ever
   * uses this to repopulate the UI.
   *
   */
  forwards() {
    try {
      const current = forwardsOf(this.#readDocument());
      if (current.settings.autoStartMigrated === true) return current;
      try {
        let snapshot;
        this.#withDocumentLock((existing) => {
          const section = forwardsOf(existing);
          if (section.settings.autoStartMigrated === true) {
            snapshot = section;
            return void 0;
          }
          snapshot = { settings: { ...section.settings, autoStartMigrated: true }, items: section.items };
          return { forwards: snapshot };
        });
        return snapshot ?? current;
      } catch (error) {
        return {
          settings: {
            ...current.settings,
            autoStartMigrated: true,
            migrationError: error instanceof Error ? error.message : String(error)
          },
          items: current.items
        };
      }
    } catch {
      return { settings: { autoStart: false, autoStartMigrated: false }, items: [] };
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
  putForward(entry) {
    const normalized = normalizeForwardEntry(entry);
    if (normalized === void 0) throw storeError("putForward: id, alias, localPort and remotePort are required", STORE_INVALID);
    let written = [];
    this.#withDocumentLock((existing) => {
      const section = nextForwardSection(existing);
      const index = section.items.findIndex((item) => item.id === normalized.id);
      const items = section.items.slice();
      if (index === -1) {
        items.push({ ...normalized, createdAt: normalized.createdAt ?? Date.now() });
      } else {
        const previous = items[index];
        items[index] = {
          ...previous,
          ...normalized,
          // An edit keeps the row's identity and its original timestamp.
          createdAt: normalized.createdAt ?? previous.createdAt ?? Date.now()
        };
      }
      written = items;
      return { forwards: { settings: section.settings, items } };
    });
    return written;
  }
  /**
   * Remove one saved forward.
   *
   * @returns {boolean} whether a record was removed.
   */
  deleteForward(id) {
    let removed = false;
    this.#withDocumentLock((existing) => {
      const section = nextForwardSection(existing);
      const items = section.items.filter((item) => item.id !== id);
      if (items.length === section.items.length) return void 0;
      removed = true;
      return { forwards: { settings: section.settings, items } };
    });
    return removed;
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
  setForwardEnabled(id, enabled) {
    let found = false;
    this.#withDocumentLock((existing) => {
      const section = nextForwardSection(existing);
      const index = section.items.findIndex((item) => item.id === id);
      if (index === -1) return void 0;
      found = true;
      const items = section.items.slice();
      items[index] = { ...items[index], enabled: enabled === true };
      return { forwards: { settings: section.settings, items } };
    });
    return found;
  }
  /**
   * Set the auto-start-tunnels preference.
   *
   * @param {boolean} autoStart - whether enabled forwards open on startup.
   */
  setForwardAutoStart(autoStart) {
    const value = autoStart === true;
    this.#withDocumentLock((existing) => {
      const section = nextForwardSection(existing);
      return { forwards: { settings: { ...section.settings, autoStart: value }, items: section.items } };
    });
    return value;
  }
  /**
   * Change one saved forward's per-row auto-start flag.
   *
   * @returns {boolean} whether the entry existed.
   */
  setForwardAutoStartOf(id, autoStart) {
    let found = false;
    this.#withDocumentLock((existing) => {
      const section = nextForwardSection(existing);
      const index = section.items.findIndex((item) => item.id === id);
      if (index === -1) return void 0;
      found = true;
      const items = section.items.slice();
      items[index] = { ...items[index], autoStart: autoStart === true };
      return { forwards: { settings: section.settings, items } };
    });
    return found;
  }
  /**
   * The saved local-passthrough settings.
   *
   * Read failures degrade to the empty section, exactly like `forwards()`: the
   * caller then falls back to the plugin configuration defaults, which is the
   * behaviour of a store that has never been written to.
   *
   */
  passthroughSettings() {
    try {
      return passthroughOf(this.#readDocument());
    } catch {
      return { scheme: void 0, remoteMissFallback: void 0 };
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
  setPassthroughSettings(patch = {}) {
    let written = passthroughOf({});
    this.#withDocumentLock((existing) => {
      const current = passthroughOf(existing);
      const next = {
        scheme: patch?.scheme === void 0 ? current.scheme : typeof patch.scheme === "string" && patch.scheme.trim() !== "" ? patch.scheme.trim() : void 0,
        remoteMissFallback: patch?.remoteMissFallback === void 0 ? current.remoteMissFallback : patch.remoteMissFallback === true
      };
      written = next;
      if (next.scheme === current.scheme && next.remoteMissFallback === current.remoteMissFallback) return void 0;
      return {
        passthrough: {
          ...next.scheme !== void 0 ? { scheme: next.scheme } : {},
          ...next.remoteMissFallback !== void 0 ? { remoteMissFallback: next.remoteMissFallback } : {}
        }
      };
    });
    return written;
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
  preferences() {
    try {
      return preferencesOf(this.#readDocument());
    } catch {
      return { ...DEFAULT_PREFERENCES, localToolGroups: [...DEFAULT_PREFERENCES.localToolGroups] };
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
  setPreferences(patch = {}) {
    let written = { ...DEFAULT_PREFERENCES };
    this.#withDocumentLock((existing) => {
      const current = preferencesOf(existing);
      const next = {
        fileView: patch?.fileView === void 0 ? current.fileView : FILE_VIEW_MODES.includes(patch.fileView) ? patch.fileView : DEFAULT_PREFERENCES.fileView,
        showFiles: patch?.showFiles === void 0 ? current.showFiles : patch.showFiles === true,
        hideComposer: patch?.hideComposer === void 0 ? current.hideComposer : patch.hideComposer !== false,
        editorFontSize: patch?.editorFontSize === void 0 ? current.editorFontSize : clampFontSize(patch.editorFontSize),
        transferPolicy: patch?.transferPolicy === void 0 ? current.transferPolicy : TRANSFER_POLICIES.includes(patch.transferPolicy) ? patch.transferPolicy : DEFAULT_TRANSFER_POLICY,
        // The store is tolerant like the other keys: unknown group ids are
        // dropped and an empty selection (all groups off) is kept as chosen.
        localToolGroups: patch?.localToolGroups === void 0 ? current.localToolGroups : normalizeLocalToolGroups(patch.localToolGroups)
      };
      written = next;
      if (next.fileView === current.fileView && next.showFiles === current.showFiles && next.hideComposer === current.hideComposer && next.editorFontSize === current.editorFontSize && next.transferPolicy === current.transferPolicy && next.localToolGroups.length === current.localToolGroups.length && next.localToolGroups.every((group, index) => group === current.localToolGroups[index])) return void 0;
      return { preferences: next };
    });
    return written;
  }
  /**
   * `audit` section, normalized: read failures degrade to the default so a
   * damaged store cannot stop startup; values stay within the ring's bounds.
   *
   * @returns {{retention: number, diskBytes: number}} the section.
   */
  audit() {
    let retention = DEFAULT_AUDIT_RETENTION;
    let diskBytes = AUDIT_DISK_BYTES_DEFAULT;
    try {
      const section = this.#readDocument()?.audit;
      const rawRetention = section !== null && typeof section === "object" ? section.retention : void 0;
      const rawDiskBytes = section !== null && typeof section === "object" ? section.diskBytes : void 0;
      if (Number.isInteger(rawRetention) && rawRetention >= AUDIT_MIN_CAPACITY && rawRetention <= AUDIT_MAX_CAPACITY) retention = rawRetention;
      if (Number.isInteger(rawDiskBytes) && rawDiskBytes >= AUDIT_DISK_BYTES_MIN && rawDiskBytes <= AUDIT_DISK_BYTES_MAX) diskBytes = rawDiskBytes;
    } catch {
    }
    return { retention, diskBytes };
  }
  /**
   * Store audit settings (a full section, a partial patch, or a bare number
   * for retention-only callers). Invalid values fall back to defaults, matching
   * {@link audit}.
   *
   * @param {number|{retention?: number, diskBytes?: number}} input - the new value.
   * @returns {{retention: number, diskBytes: number}} the stored section.
   */
  setAudit(input) {
    const current = this.audit();
    const patch = typeof input === "number" ? { retention: input } : input !== null && typeof input === "object" && !Array.isArray(input) ? input : {};
    const nextRetention = Number.isInteger(patch.retention) && patch.retention >= AUDIT_MIN_CAPACITY && patch.retention <= AUDIT_MAX_CAPACITY ? patch.retention : Object.prototype.hasOwnProperty.call(patch, "retention") ? DEFAULT_AUDIT_RETENTION : current.retention;
    const nextDiskBytes = Number.isInteger(patch.diskBytes) && patch.diskBytes >= AUDIT_DISK_BYTES_MIN && patch.diskBytes <= AUDIT_DISK_BYTES_MAX ? patch.diskBytes : Object.prototype.hasOwnProperty.call(patch, "diskBytes") ? AUDIT_DISK_BYTES_DEFAULT : current.diskBytes;
    this.#withDocumentLock((existing) => {
      const current2 = existing !== null && typeof existing === "object" && existing.audit !== null && typeof existing.audit === "object" ? existing.audit : {};
      if (current2.retention === nextRetention && current2.diskBytes === nextDiskBytes) return void 0;
      return { audit: { ...current2, retention: nextRetention, diskBytes: nextDiskBytes } };
    });
    return { retention: nextRetention, diskBytes: nextDiskBytes };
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
  workspaces() {
    try {
      return workspacesOf(this.#readDocument());
    } catch {
      return { disabled: [] };
    }
  }
  /**
   * Whether one workspace path is recorded as detached.
   *
   * @returns {boolean} whether the path is in the disabled list.
   */
  isWorkspaceDisabled(workspacePath) {
    const target = normalizeDisabledPath(workspacePath);
    if (target === void 0) return false;
    return this.workspaces().disabled.includes(target);
  }
  /**
   * Add one workspace path to the disabled list.
   *
   * Idempotent and append-only, so a double click cannot record the same
   * workspace twice. The whole read-modify-write runs under the shared file
   * lock, so two DSH instances cannot discard each other's section.
   *
   */
  disableWorkspace(workspacePath) {
    const target = normalizeDisabledPath(workspacePath);
    if (target === void 0) throw new Error(`disableWorkspace: not a remote workspace path: ${JSON.stringify(workspacePath)}`);
    let written = [];
    this.#withDocumentLock((existing) => {
      const section = workspacesOf(existing);
      const disabled = section.disabled.includes(target) ? section.disabled : [...section.disabled, target];
      written = disabled;
      if (disabled === section.disabled) return void 0;
      return { workspaces: { disabled } };
    });
    if (written.length === 0) written = [...this.workspaces().disabled];
    return written;
  }
  /**
   * Remove one workspace path from the disabled list.
   *
   * @returns {boolean} whether an entry was removed.
   */
  enableWorkspace(workspacePath) {
    const target = normalizeDisabledPath(workspacePath);
    if (target === void 0) return false;
    let removed = false;
    this.#withDocumentLock((existing) => {
      const section = workspacesOf(existing);
      const disabled = section.disabled.filter((entry) => entry !== target);
      if (disabled.length === section.disabled.length) return void 0;
      removed = true;
      return { workspaces: { disabled } };
    });
    return removed;
  }
  /**
   * Write the document atomically (staging file + rename), merging one patch
   * so sections this plugin does not own survive. Read-modify-write runs under
   * {@link withFileLock}, so concurrent instances serialize.
   */
  #writeDocument(patch) {
    mkdirSync(dirname(this.path), { recursive: true, mode: 448 });
    withFileLock(this.path, () => {
      this.#commit(patch);
    });
  }
  /**
   * Run a patch builder against the document as it exists under the lock.
   * Returning `undefined` skips the write entirely (and mtime stays unchanged).
   *
   * @param {(existing: object) => object | undefined} buildPatch - maps the locked document to a patch, or undefined to skip.
   */
  #withDocumentLock(buildPatch) {
    mkdirSync(dirname(this.path), { recursive: true, mode: 448 });
    withFileLock(this.path, () => {
      const patch = buildPatch(this.#readDocument());
      if (patch === void 0) return;
      this.#commit(patch);
    });
  }
  /**
   * Merge one patch onto the on-disk document and replace it atomically.
   *
   * Callers own any locking; this only performs the staging-file write and the
   * rename that publishes it.
   *
   */
  #commit(patch) {
    const existing = this.#readDocument();
    const document = { ...existing, version: existing.version ?? 1, ...patch };
    writeFileAtomic(this.path, `${JSON.stringify(document, null, 2)}
`, { mode: 384 });
  }
  /** The `knownHosts` section of the document, as a mutable copy. */
  #knownHostsSection() {
    const section = knownHostsOf(this.#readDocument());
    return { ...section };
  }
  /** The `secrets` section of the document, as a mutable copy. */
  #secretsSection() {
    const section = secretsOf(this.#readDocument());
    return { ...section };
  }
  /** Return a copy of a secrets section with one alias' plaintext secret set. */
  #withSecret(section, alias, secret) {
    const next = { ...section };
    if (Object.keys(secret).length === 0) delete next[alias];
    else next[alias] = secret;
    return this.#encryptSection(next);
  }
  /**
   * Encrypt every plaintext value in a secrets section, leaving ciphertext
   * untouched (so a re-save cannot double-encrypt).
   */
  #encryptSection(section) {
    const next = {};
    for (const [alias, secret] of Object.entries(section)) {
      if (secret === null || typeof secret !== "object" || Array.isArray(secret)) continue;
      const encrypted = {};
      if (isNonEmptyString(secret.password)) encrypted.password = this.codec.encrypt(secret.password);
      if (isNonEmptyString(secret.passphrase)) encrypted.passphrase = this.codec.encrypt(secret.passphrase);
      if (Object.keys(encrypted).length > 0) next[alias] = encrypted;
    }
    return next;
  }
  /**
   * Read the raw document. A missing or empty file is an empty document; an
   * existing but unreadable one is an error, so a save can never silently
   * clobber content this plugin failed to understand.
   */
  #readDocument() {
    let readPath = this.path;
    if (!existsSync(readPath) && this.legacyPath !== void 0 && existsSync(this.legacyPath)) {
      readPath = this.legacyPath;
    }
    if (!existsSync(readPath)) {
      this.codec.setMode("file");
      return {};
    }
    const raw = readFileSync(readPath, "utf8");
    if (raw.trim() === "") {
      this.codec.setMode("file");
      return {};
    }
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw storeError(`host store file ${readPath} is not valid JSON; fix or remove it before editing hosts here`, STORE_UNREADABLE);
    }
    if (data === null || typeof data !== "object" || Array.isArray(data)) {
      throw storeError(`host store file ${readPath} does not contain a JSON object; fix or remove it before editing hosts here`, STORE_UNREADABLE);
    }
    this.codec.setMode(vaultSectionOf(data).mode);
    return data;
  }
}
const PREFIX = "enc:v1:";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_READ_ATTEMPTS = 50;
const KEY_READ_WAIT_MS = 10;
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function keyPath() {
  return join(workspaceDir(), "dsh-ssh.key");
}
function legacyKeyPath() {
  return join(dshHome(), "dsh-ssh.key");
}
function isEncrypted(value) {
  return typeof value === "string" && value.startsWith(PREFIX);
}
class SecretCodec {
  constructor(options = {}) {
    this.path = options.path ?? keyPath();
    this.legacyPath = options.path === void 0 ? legacyKeyPath() : void 0;
    this.vault = options.vault ?? createSecretVault({ dataDir: vaultDataDir() });
    this.mode = "file";
    this.key = void 0;
  }
  /**
   * Switch the key source. The cached key is forgotten on a change: the same
   * bytes live in the new place, but a stale cache would hide a missing key.
   */
  setMode(mode) {
    const next = mode === "os" ? "os" : "file";
    if (next === this.mode) return;
    this.mode = next;
    this.key = void 0;
  }
  /** Cache `key` as the key for `mode`; used right after a completed migration. */
  adoptKey(mode, key) {
    this.mode = mode === "os" ? "os" : "file";
    this.key = key;
  }
  /** The file-mode key, creating it on first use; for explicit migration. */
  ensureFileKey() {
    return this.#loadFileKey();
  }
  /** The key the OS vault holds; throws the fail-closed error when missing. */
  vaultKeyForMigration() {
    const key = this.#loadVaultKey();
    this.key = key;
    return key;
  }
  /** The key file path currently in use (the legacy root when it still holds it). */
  keyFilePath() {
    if (this.legacyPath !== void 0 && !existsSync(this.path) && existsSync(this.legacyPath)) return this.legacyPath;
    return this.path;
  }
  /**
   * Encrypt one secret. Empty values and already-encrypted values pass through
   * (the latter so a re-save cannot double-encrypt).
   *
   * @returns {string | undefined} ciphertext, or undefined for an empty value.
   */
  encrypt(value) {
    if (typeof value !== "string" || value === "") return void 0;
    if (isEncrypted(value)) return value;
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.#loadKey(), iv);
    const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
  }
  /**
   * Decrypt one stored secret. Plaintext (a legacy store, or an ssh-config
   * value) is returned as-is.
   *
   * @throws {Error} when the value is ciphertext this key cannot open.
   */
  decrypt(value) {
    if (typeof value !== "string" || value === "") return void 0;
    if (!isEncrypted(value)) return value;
    const raw = Buffer.from(value.slice(PREFIX.length), "base64");
    if (raw.length <= IV_BYTES + TAG_BYTES) {
      throw new Error(`stored secret is not a valid ${PREFIX} value`);
    }
    const iv = raw.subarray(0, IV_BYTES);
    const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const body = raw.subarray(IV_BYTES + TAG_BYTES);
    const key = this.#loadKey();
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
    } catch {
      throw new Error(`cannot decrypt the stored secret: key file ${this.path} does not match the key it was written with`);
    }
  }
  /** Read and validate one key file. */
  #keyFrom(path) {
    const key = Buffer.from(readFileSync(path, "utf8").trim(), "base64");
    if (key.length !== KEY_BYTES) {
      throw new Error(`secret key file ${path} does not hold a ${KEY_BYTES}-byte key; restore the original file, or delete it and re-save the affected hosts`);
    }
    return key;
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
  #keyWhenComplete(path) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return this.#keyFrom(path);
      } catch (error) {
        if (attempt >= KEY_READ_ATTEMPTS) throw error;
        sleepSync(KEY_READ_WAIT_MS);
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
  #loadKey() {
    if (this.key !== void 0) return this.key;
    if (this.mode === "os") {
      const key = this.#loadVaultKey();
      this.key = key;
      return key;
    }
    return this.#loadFileKey();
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
  #loadVaultKey() {
    let key;
    try {
      key = this.vault?.get?.();
    } catch (error) {
      throw storeError(`the OS credential vault could not provide the master key: ${errorMessageOf(error)}`, VAULT_UNAVAILABLE);
    }
    if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
      throw storeError("the OS credential vault holds no usable master key; restore it through the OS vault, or switch back to file mode while the vault is available", VAULT_UNAVAILABLE);
    }
    return key;
  }
  /** Read the key from its file, or generate one on first use. */
  #loadFileKey() {
    let readPath = this.path;
    if (!existsSync(readPath) && this.legacyPath !== void 0 && existsSync(this.legacyPath)) {
      readPath = this.legacyPath;
    }
    if (existsSync(readPath)) {
      const key2 = this.#keyWhenComplete(readPath);
      this.key = key2;
      return key2;
    }
    const key = randomBytes(KEY_BYTES);
    mkdirSync(dirname(this.path), { recursive: true, mode: 448 });
    try {
      writeFileSync(this.path, `${key.toString("base64")}
`, { encoding: "utf8", mode: 384, flag: "wx" });
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const existing = this.#keyWhenComplete(this.path);
      this.key = existing;
      return existing;
    }
    try {
      chmodSync(this.path, 384);
    } catch {
    }
    this.key = key;
    return key;
  }
}
export {
  DEFAULT_AUDIT_RETENTION,
  DEFAULT_PREFERENCES2 as DEFAULT_PREFERENCES,
  EDITOR_FONT_MAX2 as EDITOR_FONT_MAX,
  EDITOR_FONT_MIN2 as EDITOR_FONT_MIN,
  FILE_VIEW_MODES2 as FILE_VIEW_MODES,
  HostConfigStore,
  SecretCodec,
  VAULT_ERROR2 as VAULT_ERROR,
  VAULT_UNAVAILABLE2 as VAULT_UNAVAILABLE,
  clampFontSize2 as clampFontSize,
  createSecretVault2 as createSecretVault,
  fontSizeInRange,
  forwardsOf,
  isEncrypted,
  keyPath,
  passthroughOf,
  preferencesOf2 as preferencesOf,
  workspacesOf
};
