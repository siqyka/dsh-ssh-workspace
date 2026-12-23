import { KINDS } from "../core/diagnostics.js";
import { formatRemotePath, normalizeRemotePath, parseRemotePath } from "../core/protocol.js";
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
    this.engineOf = options.engine;
    this.rootsOf = options.roots;
    this.logger = options.logger;
    this.diagnostics = options.diagnostics;
    this.cache = /* @__PURE__ */ new Map();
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
    }, { once: true });
  }
  /**
   * Drop every cached discovery and ask the Host to rebuild its catalog.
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
      this.cache.set(key, { at: Date.now(), candidates: candidates.list, complete });
      this.lastDiscovery = { alias: parts.alias, at: Date.now(), skills: candidates.list.length, skipped: candidates.skipped, complete };
      this.diagnostics?.record?.(KINDS.remoteSkills, `remote skills: ${candidates.list.length} from ${parts.alias}, ${candidates.skipped} skipped`, { alias: parts.alias });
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
   * One discovery pass over every configured root of one host.
   *
   */
  async #discover(host, parts, signal) {
    const engine = this.engineOf();
    if (engine === void 0 || typeof engine.withSftp !== "function") return { list: [], skipped: 0, complete: true };
    const deadline = Date.now() + host.timeoutMs;
    const collected = [];
    let skipped = 0;
    let complete = true;
    for (const root of host.roots) {
      if (signal?.aborted === true) throw signal.reason;
      if (Date.now() > deadline) {
        complete = false;
        break;
      }
      if (collected.length >= host.maxSkills) break;
      const rootDisplay = formatRemotePath(parts.alias, joinRemotePath(parts.remotePath, root));
      const rootParts = parseRemotePath(rootDisplay);
      if (rootParts === void 0) continue;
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
  parseFrontmatter,
  parseMapping,
  parseSkillText
};
