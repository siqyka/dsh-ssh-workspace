import { KINDS } from "../core/diagnostics.js";
import { formatRemotePath, isRemotePath, normalizeRemotePath, parseRemotePath, unfoldRemoteSpelling } from "../core/protocol.js";
import { assertFencedRealpath, isWithinRemoteRoots } from "../fs/remote-fs.js";
import { sftpCloseHandle, sftpOpenHandle, sftpReaddir, sftpReadHandle, sftpStatOrNull } from "../fs/remote-fs.js";
const PROVIDER_NAME = "ssh-workspace-remote-skills";
const REMOTE_SKILL_RANK = 250;
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const REMOTE_SKILL_LIMITS = Object.freeze({
  roots: Object.freeze([".dsh/skills", ".agents/skills"]),
  /** Entries listed per root. Far below `LS_MAX_LIMIT` (2000): a skill root is small. */
  maxEntries: 200,
  /** Candidates kept across every root of one host. */
  maxSkills: 32,
  /** Bytes of one SKILL.md; larger files are skipped, never truncated. */
  maxBytes: 64 * 1024,
  /** Wall clock for one discovery pass. */
  timeoutMs: 5e3,
  /** How long a completed discovery is reused. Expiry only; nothing polls. */
  ttlMs: 5 * 60 * 1e3
});
function normalizeRemoteSkillsConfig(raw, options = {}) {
  const hosts = /* @__PURE__ */ new Map();
  const source = raw !== null && typeof raw === "object" ? raw : {};
  const configured = source.hosts !== null && typeof source.hosts === "object" ? source.hosts : {};
  for (const [alias, value] of Object.entries(configured)) {
    if (alias === "" || alias === "*" || /[*?]/u.test(alias)) {
      options.logger?.warn?.(`ssh-workspace: remoteSkills host ${JSON.stringify(alias)} ignored — wildcards would auto-trust every host`);
      continue;
    }
    const entry = value !== null && typeof value === "object" ? value : {};
    const roots = Array.isArray(entry.roots) && entry.roots.length > 0 ? entry.roots.filter((root) => typeof root === "string" && root.trim() !== "").map((root) => root.trim()) : [...REMOTE_SKILL_LIMITS.roots];
    hosts.set(alias, {
      alias,
      roots,
      maxEntries: positiveInteger(entry.maxEntries, REMOTE_SKILL_LIMITS.maxEntries),
      maxSkills: positiveInteger(entry.maxSkills, REMOTE_SKILL_LIMITS.maxSkills),
      maxBytes: positiveInteger(entry.maxBytes, REMOTE_SKILL_LIMITS.maxBytes),
      timeoutMs: positiveInteger(entry.timeoutMs, REMOTE_SKILL_LIMITS.timeoutMs)
    });
  }
  return { enabled: source.enabled === true, hosts };
}
function positiveInteger(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}
const USER_DIR_UNSAFE = /[*?[\]\u0000-\u001f\u007f]/u;
const USER_DIR_DRIVE = /^[A-Za-z]:/u;
function normalizeUserSkillDirs(raw, options = {}) {
  if (!Array.isArray(raw)) return [];
  const kept = [];
  for (const entry of raw) {
    if (typeof entry !== "string" || entry.trim() === "") {
      options.logger?.warn?.(`ssh-workspace: remoteUserSkillDirs entry ${JSON.stringify(entry)} ignored — it must be a non-empty directory name relative to the login user's HOME`);
      continue;
    }
    const dir = entry.trim();
    const refused = dir.startsWith("/") || dir.startsWith("~") || USER_DIR_DRIVE.test(dir) || dir.split("/").includes("..") || USER_DIR_UNSAFE.test(dir);
    if (refused) {
      options.logger?.warn?.(`ssh-workspace: remoteUserSkillDirs entry ${JSON.stringify(entry)} ignored — it must be relative to HOME, without "..", "~", a drive letter, wildcards or control characters`);
      continue;
    }
    kept.push(dir);
  }
  return kept;
}
function parseMapping(text) {
  const lines = text.split("\n").map((line) => line.replace(/\r$/u, ""));
  const result = {};
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.trim() === "" || line.trimStart().startsWith("#")) {
      index += 1;
      continue;
    }
    const entry = /^([A-Za-z0-9_.-]+):(?:[ \t]+(.*))?$/u.exec(line);
    if (entry === null) {
      index += 1;
      continue;
    }
    const key = entry[1];
    const inline = entry[2] === void 0 ? "" : entry[2].trim();
    index += 1;
    const indented = [];
    while (index < lines.length && (lines[index].trim() === "" || /^[ \t]/u.test(lines[index]))) {
      indented.push(lines[index]);
      index += 1;
    }
    if (/^[|>][-+]?$/u.test(inline)) {
      const folded = inline.startsWith(">");
      const kept = indented.map((item) => item.replace(/^[ \t]+/u, ""));
      while (kept.length > 0 && kept[kept.length - 1] === "") kept.pop();
      result[key] = folded ? kept.join(" ").replace(/[ \t]+/gu, " ").trim() : kept.join("\n");
      continue;
    }
    if (inline === "" && indented.length > 0) {
      result[key] = parseMapping(indented.join("\n"));
      continue;
    }
    result[key] = scalarOf(inline);
  }
  return result;
}
function scalarOf(raw) {
  if (raw === "") return "";
  const quoted = /^(['"])(.*)\1$/u.exec(raw);
  if (quoted !== null) return quoted[2];
  const lowered = raw.toLowerCase();
  if (lowered === "true" || lowered === "yes" || lowered === "on") return true;
  if (lowered === "false" || lowered === "no" || lowered === "off") return false;
  return raw;
}
function parseFrontmatter(raw) {
  const firstLineEnd = raw.indexOf("\n");
  if (firstLineEnd < 0) return void 0;
  if (raw.slice(0, firstLineEnd).replace(/\r$/u, "") !== "---") return void 0;
  let lineStart = firstLineEnd + 1;
  let closing;
  while (lineStart <= raw.length) {
    const nextNewline = raw.indexOf("\n", lineStart);
    const lineEnd = nextNewline < 0 ? raw.length : nextNewline;
    if (raw.slice(lineStart, lineEnd).replace(/\r$/u, "") === "---") {
      closing = { start: lineStart, bodyStart: nextNewline < 0 ? raw.length : nextNewline + 1 };
      break;
    }
    if (nextNewline < 0) return void 0;
    lineStart = nextNewline + 1;
  }
  if (closing === void 0) return void 0;
  return { data: parseMapping(raw.slice(firstLineEnd + 1, closing.start)), body: raw.slice(closing.bodyStart) };
}
function invocationOf(data) {
  for (const [legacy, canonical] of [["disableModelInvocation", "disable-model-invocation"], ["modelInvocable", "disable-model-invocation"], ["userInvocable", "user-invocable"]]) {
    if (Object.hasOwn(data, legacy)) throw new Error(`frontmatter field "${legacy}" is unsupported; use "${canonical}"`);
  }
  const disableModel = booleanField(data, "disable-model-invocation");
  const userInvocable = booleanField(data, "user-invocable");
  return { modelInvocable: disableModel !== true, userInvocable: userInvocable !== false };
}
function booleanField(data, key) {
  if (!Object.hasOwn(data, key)) return void 0;
  const value = data[key];
  if (typeof value === "boolean") return value;
  if (value === 1 || value === "1") return true;
  if (value === 0 || value === "0") return false;
  throw new TypeError(`frontmatter field "${key}" must be a boolean`);
}
function parseSkillText(raw, displayPath, logger) {
  const parsed = parseFrontmatter(raw);
  if (parsed === void 0) {
    logger?.warn?.(`ssh-workspace: remote skill ${displayPath} ignored: missing YAML frontmatter`);
    return void 0;
  }
  const name = parsed.data.name;
  const description = parsed.data.description;
  if (typeof name !== "string" || typeof description !== "string" || description === "") {
    logger?.warn?.(`ssh-workspace: remote skill ${displayPath} ignored: frontmatter requires name and description`);
    return void 0;
  }
  if (!SKILL_NAME.test(name)) {
    logger?.warn?.(`ssh-workspace: remote skill ${displayPath} ignored: invalid skill name ${JSON.stringify(name)}`);
    return void 0;
  }
  let invocation;
  try {
    invocation = invocationOf(parsed.data);
  } catch (error) {
    logger?.warn?.(`ssh-workspace: remote skill ${displayPath} ignored: ${error instanceof Error ? error.message : String(error)}`);
    return void 0;
  }
  const whenToUse = typeof parsed.data.whenToUse === "string" && parsed.data.whenToUse !== "" ? parsed.data.whenToUse : void 0;
  return {
    name,
    description,
    ...whenToUse === void 0 ? {} : { whenToUse },
    invocation,
    content: parsed.body.trim()
  };
}
async function readTextCapped(sftp, remotePath, displayPath, maxBytes) {
  const stats = await sftpStatOrNull(sftp, remotePath);
  if (stats === null) return void 0;
  if (typeof stats.size === "number" && stats.size > maxBytes) return void 0;
  const handle = await sftpOpenHandle(sftp, remotePath, "r", displayPath);
  try {
    const buffer = await sftpReadHandle(sftp, handle, 0, maxBytes + 1, displayPath);
    if (buffer.length > maxBytes) return void 0;
    if (buffer.subarray(0, Math.min(buffer.length, 8192)).includes(0)) return void 0;
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      return void 0;
    }
  } finally {
    await sftpCloseHandle(sftp, handle);
  }
}
function joinRemotePath(base, name) {
  if (name.startsWith("/")) return normalizeRemotePath(name);
  return normalizeRemotePath(`${base}/${name}`);
}
class RemoteSkillsProvider {
  constructor(options) {
    const normalized = normalizeRemoteSkillsConfig(options.config, { logger: options.logger });
    this.name = PROVIDER_NAME;
    this.enabled = normalized.enabled;
    this.hosts = normalized.hosts;
    this.userDirs = normalizeUserSkillDirs(options.userDirs, { logger: options.logger });
    this.engineOf = options.engine;
    this.rootsOf = options.roots;
    this.logger = options.logger;
    this.diagnostics = options.diagnostics;
    this.cache = /* @__PURE__ */ new Map();
    this.homeByAlias = /* @__PURE__ */ new Map();
    this.lastDiscovery = void 0;
    this.control = void 0;
  }
  /**
   * Take the registration's control handle, so `invalidate()` can be forwarded.
   *
   */
  attach(control) {
    this.control = control;
    control?.signal?.addEventListener?.("abort", () => {
      this.cache.clear();
      this.homeByAlias.clear();
    }, { once: true });
  }
  /**
   * Drop every cached discovery and ask the Host to rebuild its catalog.
   *
   * The HOME cache survives: HOME does not change because a skill was written.
   *
   */
  invalidate() {
    this.cache.clear();
    try {
      this.control?.invalidate?.();
    } catch {
    }
  }
  /**
   * Report a successful remote write, so the next skill lookup can see it.
   *
   * `remotePath` accepts the `ssh://alias/path` spelling (its own alias wins;
   * this is what the mutation routes hand over) or a bare absolute remote path
   * paired with `alias` (what the transfer routes have). The write is matched
   * against the roots THIS provider actually scans for the alias — the
   * workspace roots of every cwd it currently holds cached, plus the user
   * roots once HOME is known — so an ordinary workspace write never clears the
   * catalog. Before the first discovery there is nothing cached to invalidate,
   * which is why an unknown HOME is not probed here either: a probe is a real
   * exec round trip, and a write path must stay synchronous and cheap.
   *
   * @returns {boolean} true when the cache was invalidated.
   */
  noteWrite(alias, remotePath) {
    if (!this.enabled) return false;
    let target = typeof remotePath === "string" ? remotePath : "";
    let targetAlias = typeof alias === "string" ? alias : "";
    if (isRemotePath(target)) {
      let parsed;
      try {
        parsed = parseRemotePath(unfoldRemoteSpelling(target));
      } catch {
        return false;
      }
      if (parsed === void 0) return false;
      targetAlias = parsed.alias;
      target = parsed.remotePath;
    }
    if (targetAlias === "" || target === "" || !target.startsWith("/")) return false;
    const roots = this.#invalidationRootsOf(targetAlias);
    if (roots.length === 0) return false;
    try {
      if (!isWithinRemoteRoots(new Set(roots), { alias: targetAlias, remotePath: normalizeRemotePath(target) })) return false;
    } catch {
      return false;
    }
    this.invalidate();
    return true;
  }
  /**
   * Every absolute remote path this provider would scan for one alias right
   * now: the workspace roots of each cached cwd, plus the user roots when HOME
   * is already known. This is the single match source for `noteWrite`, kept in
   * step with `#rootSpecs` by construction (same `host.roots` / `userDirs`).
   *
   * @returns {string[]} `ssh://alias/path` root spellings.
   */
  #invalidationRootsOf(alias) {
    const host = this.hosts.get(alias);
    if (host === void 0) return [];
    const roots = [];
    for (const entry of this.cache.values()) {
      if (entry.alias !== alias) continue;
      let cwdParts;
      try {
        cwdParts = parseRemotePath(entry.cwd);
      } catch {
        continue;
      }
      if (cwdParts === void 0) continue;
      for (const root of host.roots) {
        roots.push(formatRemotePath(alias, joinRemotePath(cwdParts.remotePath, root)));
      }
    }
    const home = this.homeByAlias.get(alias);
    if (home !== void 0 && this.userDirs.length > 0) {
      for (const dir of this.userDirs) {
        roots.push(formatRemotePath(alias, joinRemotePath(normalizeRemotePath(home), dir)));
      }
    }
    return roots;
  }
  /**
   * The login user's HOME for one alias, probed once and cached.
   *
   * The probe is a read-only command and is replayable, so a connection retry
   * can never repeat a side effect. A probe that fails or answers anything
   * without a leading `/` is refused with a diagnostic and NOT cached: the
   * next pass retries, so a host that recovered does not stay degraded for the
   * plugin's lifetime. There is deliberately no fallback to guessing HOME.
   *
   * @returns {Promise<string | undefined>} the absolute HOME, or undefined.
   */
  async #homeOf(alias) {
    const known = this.homeByAlias.get(alias);
    if (known !== void 0) return known;
    const engine = this.engineOf();
    if (engine === void 0 || typeof engine.exec !== "function") {
      this.diagnostics?.record?.(KINDS.degraded, `remote user skill roots unavailable on ${alias}: the engine offers no command channel to probe $HOME`, { alias });
      return void 0;
    }
    try {
      const outcome = await engine.exec(alias, `printf '%s' "$HOME"`, { timeoutMs: 1e4, replay: "safe" });
      const home = typeof outcome?.stdout === "string" ? outcome.stdout.trim() : "";
      if (!home.startsWith("/")) throw new Error(`$HOME probe answered ${JSON.stringify(home.slice(0, 64))}, not an absolute path`);
      this.homeByAlias.set(alias, home);
      return home;
    } catch (error) {
      this.diagnostics?.record?.(KINDS.degraded, `remote user skill roots unavailable on ${alias}: ${error instanceof Error ? error.message : String(error)}`, { alias });
      return void 0;
    }
  }
  /**
   * Discover remote skill summaries for one lookup.
   *
   */
  async list(options = {}) {
    if (!this.enabled) return { candidates: [], complete: true };
    const cwd = typeof options.cwd === "string" ? options.cwd : "";
    const parts = parseRemotePath(cwd);
    if (parts === void 0) return { candidates: [], complete: true };
    const host = this.hosts.get(parts.alias);
    if (host === void 0) return { candidates: [], complete: true };
    if (!isWithinRemoteRoots(new Set(this.rootsOf()), parts)) return { candidates: [], complete: true };
    const key = `${parts.alias} ${cwd}`;
    const cached = this.cache.get(key);
    if (cached !== void 0 && Date.now() - cached.at < REMOTE_SKILL_LIMITS.ttlMs) {
      return { candidates: cached.candidates, complete: cached.complete };
    }
    try {
      const candidates = await this.#discover(host, parts, options.signal);
      const complete = candidates.complete;
      this.cache.set(key, { at: Date.now(), candidates: candidates.list, complete, alias: parts.alias, cwd });
      this.lastDiscovery = { alias: parts.alias, at: Date.now(), skills: candidates.list.length, skipped: candidates.skipped, complete };
      const userNote = this.userDirs.length > 0 && this.homeByAlias.has(parts.alias) ? ` (with user roots: ${this.userDirs.join(", ")})` : "";
      this.diagnostics?.record?.(KINDS.remoteSkills, `remote skills: ${candidates.list.length} from ${parts.alias}, ${candidates.skipped} skipped${userNote}`, { alias: parts.alias });
      return { candidates: candidates.list, complete };
    } catch (error) {
      if (options.signal?.aborted === true) throw error;
      this.diagnostics?.record?.(KINDS.degraded, `remote skills unavailable: ${error instanceof Error ? error.message : String(error)}`, { alias: parts.alias });
      this.lastDiscovery = { alias: parts.alias, at: Date.now(), skills: 0, skipped: 0, complete: false };
      return { candidates: [], complete: false };
    }
  }
  /**
   * Load one candidate's body, re-verifying the fence first.
   *
   * The read path in `remote-fs.js` has NO write fence (`assertWithinRemoteRoots`
   * is consulted only by `#assertWritable`), so a symlink planted on the remote
   * host would otherwise be followed out of the workspace by a plain read. This
   * is where that is prevented, not in the discovery pass: discovery reads only
   * the candidate's own SKILL.md, and `get()` is what a model can trigger.
   *
   * @returns {Promise<object | undefined>} the full skill, or undefined.
   */
  async get(candidate, options = {}) {
    const locator = candidate?.locator;
    if (locator === void 0 || locator === null) return void 0;
    const engine = this.engineOf();
    if (engine === void 0 || typeof engine.withSftp !== "function") return void 0;
    const roots = new Set(this.rootsOf());
    for (const userRoot of this.#userFenceRootsOf(locator.alias)) roots.add(userRoot);
    try {
      return await engine.withSftp(locator.alias, async (sftp) => {
        await assertFencedRealpath(sftp, locator.alias, locator.remotePath, roots, { verb: "read", includeLeaf: true });
        const raw = await readTextCapped(sftp, locator.remotePath, locator.displayPath, locator.maxBytes);
        if (raw === void 0) return void 0;
        const parsed = parseSkillText(raw, locator.displayPath, this.logger);
        if (parsed === void 0) return void 0;
        return {
          name: parsed.name,
          description: parsed.description,
          ...parsed.whenToUse === void 0 ? {} : { whenToUse: parsed.whenToUse },
          invocation: parsed.invocation,
          source: "remote",
          provider: PROVIDER_NAME,
          resourceBase: { kind: "directory", path: locator.directoryDisplay },
          path: locator.displayPath,
          content: parsed.content
        };
      }, { kind: "read" });
    } catch (error) {
      this.diagnostics?.record?.(KINDS.degraded, `remote skill ${locator.displayPath} unavailable: ${error instanceof Error ? error.message : String(error)}`, { alias: locator.alias });
      return void 0;
    }
  }
  /**
   * One discovery pass over every configured root of one host: the session
   * cwd's workspace roots first, then the configured user roots under HOME.
   *
   */
  async #discover(host, parts, signal) {
    const engine = this.engineOf();
    if (engine === void 0 || typeof engine.withSftp !== "function") return { list: [], skipped: 0, complete: true };
    const deadline = Date.now() + host.timeoutMs;
    const collected = [];
    let skipped = 0;
    let complete = true;
    for (const rootParts of await this.#rootSpecs(host, parts)) {
      if (signal?.aborted === true) throw signal.reason;
      if (Date.now() > deadline) {
        complete = false;
        break;
      }
      if (collected.length >= host.maxSkills) break;
      const rootDisplay = formatRemotePath(rootParts.alias, rootParts.remotePath);
      try {
        const found = await engine.withSftp(parts.alias, async (sftp) => {
          return await this.#scanRoot({ sftp, host, rootDisplay, rootParts, remaining: host.maxSkills - collected.length, signal, deadline });
        }, { kind: "read" });
        collected.push(...found.list);
        skipped += found.skipped;
        if (!found.complete) complete = false;
      } catch (error) {
        if (signal?.aborted === true) throw error;
        complete = false;
        this.logger?.warn?.(`ssh-workspace: remote skill root ${rootDisplay} skipped: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { list: collected.slice(0, host.maxSkills), skipped, complete };
  }
  /**
   * The root list one discovery pass scans, in order: the workspace roots of
   * the session cwd (unchanged), then each configured user root resolved under
   * the login user's HOME. This is the single source both `#discover` and the
   * `noteWrite` match consult, so a root that is scanned is always a root that
   * can invalidate.
   *
   * A degraded HOME probe disables ONLY the user roots; the workspace roots
   * are scanned regardless, and the degradation is diagnosed by `#homeOf`.
   * The pass still reports `complete: true` in that case on purpose: the Host
   * keeps its previous catalog for an incomplete observation, so answering
   * incomplete would freeze FRESH workspace skills behind a probe that has
   * nothing to do with them. The honest record of the degraded user roots is
   * the diagnostic, not a completeness downgrade.
   *
   * @returns {Promise<object[]>} parsed root parts, workspace roots first.
   */
  async #rootSpecs(host, parts) {
    const specs = [];
    for (const root of host.roots) {
      const rootDisplay = formatRemotePath(parts.alias, joinRemotePath(parts.remotePath, root));
      const rootParts = parseRemotePath(rootDisplay);
      if (rootParts === void 0) continue;
      specs.push(rootParts);
    }
    if (this.userDirs.length > 0) {
      const home = await this.#homeOf(parts.alias);
      if (home !== void 0) {
        for (const dir of this.userDirs) {
          const rootDisplay = formatRemotePath(parts.alias, joinRemotePath(normalizeRemotePath(home), dir));
          const rootParts = parseRemotePath(rootDisplay);
          if (rootParts === void 0) continue;
          specs.push(rootParts);
        }
      }
    }
    return specs;
  }
  /**
   * The user roots one alias's read fence admits: each configured directory
   * under the probed HOME, and nothing wider. HOME itself is deliberately NOT
   * a root — opting into one directory must not expose the rest of the account.
   * Unknown HOME contributes nothing: a locator under a user root cannot exist
   * before a discovery pass probed it.
   *
   * @returns {string[]} `ssh://alias/path` fence root spellings.
   */
  #userFenceRootsOf(alias) {
    const host = alias === void 0 || alias === null ? void 0 : this.hosts.get(alias);
    if (host === void 0 || this.userDirs.length === 0) return [];
    const home = this.homeByAlias.get(alias);
    if (home === void 0) return [];
    return this.userDirs.map((dir) => formatRemotePath(alias, joinRemotePath(normalizeRemotePath(home), dir)));
  }
  /**
   * Scan one skill root for directory bundles and flat Markdown files.
   *
   */
  async #scanRoot(options) {
    const { sftp, host, rootDisplay, rootParts, remaining, signal, deadline } = options;
    let entries;
    try {
      entries = await sftpReaddir(sftp, rootParts.remotePath, rootDisplay);
    } catch (error) {
      if (isAbsent(error)) return { list: [], skipped: 0, complete: true };
      throw error;
    }
    const list = [];
    let skipped = 0;
    let complete = true;
    for (const entry of entries.slice(0, host.maxEntries).sort((left, right) => String(left.filename).localeCompare(String(right.filename)))) {
      if (signal?.aborted === true) throw signal.reason;
      if (list.length >= remaining) break;
      if (Date.now() > deadline) {
        complete = false;
        break;
      }
      const name = String(entry.filename ?? "");
      if (name === "" || name.startsWith(".")) continue;
      const isDirectory = entry.attrs?.isDirectory?.() === true;
      const isFile = entry.attrs?.isFile?.() === true;
      if (!isDirectory && !isFile) continue;
      if (!isDirectory && !name.endsWith(".md")) continue;
      const entryRemote = joinRemotePath(rootParts.remotePath, name);
      const fileRemote = isDirectory ? joinRemotePath(entryRemote, "SKILL.md") : entryRemote;
      const directoryRemote = isDirectory ? entryRemote : rootParts.remotePath;
      const displayPath = formatRemotePath(rootParts.alias, fileRemote);
      const directoryDisplay = formatRemotePath(rootParts.alias, directoryRemote);
      let raw;
      try {
        raw = await readTextCapped(sftp, fileRemote, displayPath, host.maxBytes);
      } catch (error) {
        if (isAbsent(error)) {
          skipped += 1;
          continue;
        }
        throw error;
      }
      if (raw === void 0) {
        skipped += 1;
        continue;
      }
      const parsed = parseSkillText(raw, displayPath, this.logger);
      if (parsed === void 0) {
        skipped += 1;
        continue;
      }
      list.push({
        name: parsed.name,
        description: parsed.description,
        ...parsed.whenToUse === void 0 ? {} : { whenToUse: parsed.whenToUse },
        invocation: parsed.invocation,
        provider: PROVIDER_NAME,
        source: "remote",
        rank: REMOTE_SKILL_RANK,
        locator: {
          alias: rootParts.alias,
          remotePath: fileRemote,
          displayPath,
          directoryDisplay,
          maxBytes: host.maxBytes
        },
        resourceBase: { kind: "directory", path: directoryDisplay },
        path: displayPath
      });
    }
    if (entries.length > host.maxEntries) complete = false;
    return { list, skipped, complete };
  }
  /**
   * A snapshot for the status surfaces.
   *
   */
  describe() {
    return {
      enabled: this.enabled,
      hosts: [...this.hosts.keys()].sort(),
      ...this.lastDiscovery === void 0 ? {} : { last: { ...this.lastDiscovery } }
    };
  }
}
function isAbsent(error) {
  const code = error?.code;
  return code === "FS_NOT_FOUND" || code === "FS_NOT_DIRECTORY" || code === 2;
}
export {
  PROVIDER_NAME,
  REMOTE_SKILL_LIMITS,
  REMOTE_SKILL_RANK,
  RemoteSkillsProvider,
  normalizeRemoteSkillsConfig,
  normalizeUserSkillDirs,
  parseFrontmatter,
  parseMapping,
  parseSkillText
};
