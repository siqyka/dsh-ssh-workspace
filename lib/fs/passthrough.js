import nodePath from "node:path";
import { homedir } from "node:os";
const DEFAULT_PASSTHROUGH = ["$DSH_HOME/attachments", "$DSH_HOME/plugins"];
const DEFAULT_LOCAL_SCHEME = "local";
const HOST_REFERENCE_CAP = 256;
const SCHEMES_IN_USE = Object.freeze([
  {
    name: "ssh",
    group: "remote syntax",
    // Not merely "taken": `ssh://` is classified before any local prefix is
    // considered, so accepting it would make the setting a silent no-op.
    reason: "it is the remote workspace scheme and is classified before a local prefix is even considered"
  },
  {
    name: "file",
    group: "emitted by this plugin",
    // `formatRemoteFileUrl` writes `file:///srv/x` for a REMOTE path. If `file:`
    // were the local prefix, the same spelling would be read on this machine
    // while the tree shows it as remote — one spelling in two meanings.
    reason: "this plugin writes file:/// URIs for remote paths, so the same spelling would mean two different machines"
  },
  {
    name: "sftp",
    group: "emitted by this plugin",
    // The most natural way for a user to spell a remote path. Stripping it
    // leaves `host` as the first path segment and quietly names a local
    // directory that may well exist.
    reason: "sftp://host/path is the natural way to spell a remote path, and stripping it would silently name a local directory"
  },
  {
    name: "dsh-app",
    group: "emitted by this plugin",
    // The desktop shell's origin (`dsh-app://app/…`); stripped it becomes
    // `/app/…`, which can genuinely exist.
    reason: "it is the desktop shell origin, and stripping it would leave /app/… as a real local path"
  },
  {
    name: "http",
    group: "URL scheme",
    reason: "it is the scheme forwarded addresses and intranet services are written with"
  },
  {
    name: "https",
    group: "URL scheme",
    reason: "it is the scheme every web address is written with"
  },
  {
    name: "ws",
    group: "URL scheme",
    reason: "it is the scheme a WebSocket endpoint is written with"
  },
  {
    name: "wss",
    group: "URL scheme",
    reason: "it is the scheme a secure WebSocket endpoint is written with"
  },
  {
    name: "data",
    group: "browser semantics",
    reason: "it is a browser data URI and has no path after the scheme"
  },
  {
    name: "blob",
    group: "browser semantics",
    reason: "it is a browser object URL and names nothing on disk"
  },
  {
    name: "about",
    group: "browser semantics",
    reason: "it is a browser-internal scheme and names nothing on disk"
  },
  {
    name: "javascript",
    group: "browser semantics",
    // Security-adjacent: a scheme that executes must never be configurable
    // into a path prefix that the panel then prints back to the user.
    reason: "it executes code in a browser and must never be claimed by a path setting"
  },
  {
    name: "mailto",
    group: "browser semantics",
    reason: "it addresses a mail recipient, not a path"
  }
]);
const RESERVED_SCHEMES = new Set(SCHEMES_IN_USE.map((entry) => entry.name));
const MIN_SCHEME_LENGTH = 3;
const SCHEME_NAME_PATTERN = "^[a-z][a-z0-9+.-]*$";
const SCHEME_NAME_RE = new RegExp(SCHEME_NAME_PATTERN, "u");
const SCHEME_TOKEN_RE = /^([A-Za-z][A-Za-z0-9+.-]*):(\/{0,3})([\s\S]*)$/u;
const AT_GLUED_BEFORE_RE = /[A-Za-z0-9_.\-\\/]$/u;
const AT_QUOTED_RE = /@("[^"]*")/gu;
const AT_STOP_CHARS = "，。；：！？、）】》」』";
const AT_PLAIN_RE = new RegExp(`@([^\\s"${AT_STOP_CHARS}]+)`, "gu");
const AT_TRAILING_PUNCTUATION_RE = /[.,;!?)\]}]+$/u;
const POSIX_ABSOLUTE_RE = /^\/(?!\/)/u;
const DRIVE_ABSOLUTE_RE = /^[A-Za-z]:[\\/]/u;
const UNC_ABSOLUTE_RE = /^\\\\[^\\]/u;
const DSH_HOME_TOKEN_RE = /\$(?:DSH_HOME(?![A-Za-z0-9_])|\{DSH_HOME\})/gu;
const UNKNOWN_VAR_RE = /\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\})/u;
function looksLocalAbsolute(spelling) {
  if (typeof spelling !== "string" || spelling === "") return false;
  if (spelling.startsWith("ssh://")) return false;
  return POSIX_ABSOLUTE_RE.test(spelling) || DRIVE_ABSOLUTE_RE.test(spelling) || UNC_ABSOLUTE_RE.test(spelling);
}
function isWindowsHostPath(spelling) {
  if (typeof spelling !== "string" || spelling === "") return false;
  if (spelling.startsWith("ssh://")) return false;
  return DRIVE_ABSOLUTE_RE.test(spelling) || UNC_ABSOLUTE_RE.test(spelling);
}
function isPosixHostPath(spelling) {
  return typeof spelling === "string" && spelling !== "" && POSIX_ABSOLUTE_RE.test(spelling) && !spelling.startsWith("ssh://");
}
function hostReferencePathsInText(text, options = {}) {
  const platform = options.platform ?? process.platform;
  const scheme = normalizeScheme(options.scheme) ?? DEFAULT_LOCAL_SCHEME;
  const accepts = platform === "win32" ? isWindowsHostPath : isPosixHostPath;
  const acceptsEither = (spelling) => parseLocalScheme(spelling, scheme) !== void 0 || accepts(spelling);
  if (typeof text !== "string" || text === "") return [];
  const found = [];
  const seen = /* @__PURE__ */ new Set();
  const remember = (raw) => {
    const spelling = raw.trim().replace(/[\\/]+$/u, "");
    if (!acceptsEither(spelling)) return;
    const key = platform === "win32" ? spelling.toUpperCase() : spelling;
    if (seen.has(key)) return;
    seen.add(key);
    found.push(spelling);
  };
  for (const match of text.matchAll(AT_QUOTED_RE)) remember((match[1] ?? "").slice(1, -1));
  for (const match of text.matchAll(AT_PLAIN_RE)) {
    const at = match.index + match[0].indexOf("@");
    if (at > 0 && AT_GLUED_BEFORE_RE.test(text.charAt(at - 1))) continue;
    const token = (match[1] ?? "").replace(AT_TRAILING_PUNCTUATION_RE, "");
    remember(token);
  }
  return found;
}
function normalizeLocalSpelling(spelling) {
  if (typeof spelling !== "string" || spelling === "") return "";
  let normalized = nodePath.normalize(spelling);
  const root = nodePath.parse(normalized).root;
  while (normalized.length > root.length && /[\\/]$/u.test(normalized)) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}
function dshHomeOf(options) {
  const env = options.env ?? process.env;
  const configured = env?.DSH_HOME;
  if (typeof configured === "string" && configured.trim() !== "") return configured;
  return nodePath.join(options.home ?? homedir(), ".dsh");
}
function expandPrefix(entry, context) {
  if (typeof entry !== "string") {
    context.warn("localPassthrough entries must be strings; ignoring a non-string entry");
    return void 0;
  }
  let value = entry.trim();
  if (value === "") {
    context.warn("localPassthrough contains an empty entry; ignoring it");
    return void 0;
  }
  if (value.startsWith("~")) {
    if (value === "~") {
      value = context.home;
    } else if (value.startsWith("~/") || value.startsWith("~\\")) {
      value = nodePath.join(context.home, value.slice(2));
    } else {
      context.warn(`localPassthrough: ignoring "${entry}": only a leading ~ or ~/ is supported`);
      return void 0;
    }
  }
  value = value.replace(DSH_HOME_TOKEN_RE, () => context.dshHome);
  if (UNKNOWN_VAR_RE.test(value)) {
    context.warn(`localPassthrough: ignoring "${entry}": unsupported environment variable`);
    return void 0;
  }
  if (!looksLocalAbsolute(value)) {
    context.warn(`localPassthrough: ignoring "${entry}": prefixes must be absolute local paths`);
    return void 0;
  }
  const normalized = normalizeLocalSpelling(value);
  if (normalized === "") {
    context.warn(`localPassthrough: ignoring "${entry}": the path normalizes to empty`);
    return void 0;
  }
  if (samePath(normalized, normalizeLocalSpelling(context.dshHome), context.platform)) {
    context.warn(`localPassthrough: refusing the whole DSH home "${entry}"; name a subdirectory instead`);
    return void 0;
  }
  return normalized;
}
function samePath(left, right, platform) {
  return compareSpelling(left, platform) === compareSpelling(right, platform);
}
function compareSpelling(spelling, platform = process.platform) {
  return platform === "win32" ? spelling.toLowerCase() : spelling;
}
function isPathSeparator(character, platform = process.platform) {
  if (character === "/") return true;
  return platform === "win32" && character.charCodeAt(0) === 92;
}
function isWithinPrefix(candidate, prefix, platform) {
  const left = compareSpelling(candidate, platform);
  const right = compareSpelling(prefix, platform);
  if (left === right) return true;
  if (!left.startsWith(right)) return false;
  if (right !== "" && isPathSeparator(right.charAt(right.length - 1), platform)) return true;
  return isPathSeparator(left.charAt(right.length), platform);
}
function schemeRefusal(value) {
  if (typeof value !== "string") {
    return { ok: false, code: "not-a-string", message: "a scheme name must be a string" };
  }
  const candidate = value.trim().toLowerCase();
  if (candidate === "") return { ok: false, code: "empty", message: "a scheme name cannot be empty" };
  if (!SCHEME_NAME_RE.test(candidate)) {
    return {
      ok: false,
      code: "invalid-syntax",
      message: 'only lowercase letters, digits and "+", "-", "." are allowed, and it must start with a letter'
    };
  }
  if (candidate.length < MIN_SCHEME_LENGTH) {
    return {
      ok: false,
      code: "too-short",
      message: `at least ${MIN_SCHEME_LENGTH} characters are required (one character would collide with a Windows drive letter such as c:/x)`
    };
  }
  if (RESERVED_SCHEMES.has(candidate)) {
    const entry = SCHEMES_IN_USE.find((item) => item.name === candidate);
    return {
      ok: false,
      code: "reserved",
      name: candidate,
      message: `"${candidate}" is already in use: ${entry.reason}`
    };
  }
  return { ok: true, scheme: candidate };
}
function normalizeScheme(value) {
  const refusal = schemeRefusal(value);
  return refusal.ok ? refusal.scheme : void 0;
}
function schemeRules(platform = process.platform) {
  return {
    minLength: MIN_SCHEME_LENGTH,
    pattern: SCHEME_NAME_PATTERN,
    // The scheme NAME is always folded (`Local:` is `local:` — see
    // `normalizeScheme`); the PATH behind it follows the platform, exactly as
    // `compareSpelling` does.
    caseInsensitiveName: true,
    caseInsensitivePath: platform === "win32",
    reserved: SCHEMES_IN_USE
  };
}
function parseLocalScheme(spelling, scheme = DEFAULT_LOCAL_SCHEME) {
  if (typeof spelling !== "string") return void 0;
  const name = normalizeScheme(scheme) ?? DEFAULT_LOCAL_SCHEME;
  if (spelling.length <= name.length || spelling.charAt(name.length) !== ":") return void 0;
  if (spelling.slice(0, name.length).toLowerCase() !== name) return void 0;
  let rest = spelling.slice(name.length + 1);
  let slashes = 0;
  while (slashes < 3 && rest.charAt(slashes) === "/") slashes += 1;
  rest = rest.slice(slashes);
  if (slashes > 0 && !DRIVE_ABSOLUTE_RE.test(rest) && !UNC_ABSOLUTE_RE.test(rest)) rest = `/${rest}`;
  return looksLocalAbsolute(rest) ? rest : void 0;
}
function buildPassthrough(value, options = {}) {
  const warn = typeof options.warn === "function" ? options.warn : () => {
  };
  let entries;
  if (value === void 0) {
    entries = DEFAULT_PASSTHROUGH;
  } else if (value === false) {
    entries = [];
  } else if (typeof value === "string") {
    entries = [value];
  } else if (Array.isArray(value)) {
    entries = value;
  } else {
    warn("localPassthrough must be a string, an array of strings, or false; treating it as empty");
    entries = [];
  }
  const dshHome = dshHomeOf(options);
  const home = options.home ?? homedir();
  const platform = options.platform ?? process.platform;
  const prefixes = [];
  for (const entry of entries) {
    const expanded = expandPrefix(entry, { dshHome, home, platform, warn });
    if (expanded !== void 0 && !prefixes.includes(expanded)) prefixes.push(expanded);
  }
  const enabled = prefixes.length > 0;
  const normalizedDshHome = normalizeLocalSpelling(dshHome);
  let schemeName = DEFAULT_LOCAL_SCHEME;
  if (options.scheme !== void 0) {
    const configured = normalizeScheme(options.scheme);
    if (configured === void 0) {
      warn(`localPassthrough: refusing configured scheme ${JSON.stringify(options.scheme)}; using "${DEFAULT_LOCAL_SCHEME}"`);
    } else {
      schemeName = configured;
    }
  }
  let missFallback = options.remoteMissFallback === true;
  const references = [];
  const referenceKeys = /* @__PURE__ */ new Set();
  const tableOf = (spelling, viaScheme) => {
    const normalized = normalizeLocalSpelling(spelling);
    if (normalized === "") return void 0;
    if (isWithinPrefix(normalized, normalizedDshHome, platform)) return void 0;
    const key = compareSpelling(normalized, platform);
    const existing = references.find((entry2) => entry2.key === key);
    if (existing !== void 0) {
      if (existing.viaScheme && !viaScheme) existing.viaScheme = false;
      return void 0;
    }
    if (references.length >= HOST_REFERENCE_CAP) {
      const evicted = references.shift();
      referenceKeys.delete(evicted.key);
    }
    const entry = { key, spelling: normalized, viaScheme };
    references.push(entry);
    referenceKeys.add(key);
    return entry;
  };
  const withinAny = (candidate, list) => list.some((entry) => isWithinPrefix(candidate, entry.spelling, platform));
  const withinBare = (candidate) => references.some((entry) => entry.viaScheme !== true && isWithinPrefix(candidate, entry.spelling, platform));
  const localOf = (spelling) => {
    const parsed = parseLocalScheme(spelling, schemeName);
    if (parsed !== void 0) return parsed;
    if (typeof spelling !== "string" || spelling === "") return void 0;
    if (platform === "win32" ? !isWindowsHostPath(spelling) : !isPosixHostPath(spelling)) return void 0;
    return spelling;
  };
  const matcher = {
    prefixes,
    enabled,
    /** The bare door: Windows drive/UNC paths the user named with @. */
    get hostReferences() {
      return references.map((entry) => entry.spelling);
    },
    /** The live scheme name. */
    get scheme() {
      return schemeName;
    },
    /**
     * The platform whose path rules this matcher was built for.
     *
     * Exposed so the `@` extractor can apply the same rule the matcher does
     * instead of re-reading `process.platform`: a matcher pinned to another
     * platform (tests, and any future cross-host use) would otherwise accept a
     * mention it then refuses to route.
     */
    get platform() {
      return platform;
    },
    /** Whether a remote miss may be retried against the host copy. */
    get remoteMissFallback() {
      return missFallback;
    },
    /**
     * Record one `@` mention.
     *
     * The platform decides which bare spelling counts as a host path, because
     * the same text means different things on either side of the fence: a
     * POSIX host may have a relative file literally named `F:\\x`, and the
     * remote POSIX world has no drive letters at all. A scheme mention is
     * accepted on either platform — it carries its own intent.
     *
     * @returns {boolean} whether a new reference was recorded.
     */
    addHostReference(spelling) {
      if (!enabled || typeof spelling !== "string" || spelling === "") return false;
      const schemeSpelling = parseLocalScheme(spelling, schemeName);
      if (schemeSpelling !== void 0) return tableOf(schemeSpelling, true) !== void 0;
      const accepted = platform === "win32" ? isWindowsHostPath(spelling) : isPosixHostPath(spelling);
      if (!accepted) return false;
      return tableOf(spelling, false) !== void 0;
    },
    /**
     * Decide whether one call goes to the host backend.
     *
     * @param {unknown} spelling - the caller's path.
     * @returns {boolean} true when the local backend should answer.
     */
    matches(spelling) {
      if (!enabled || typeof spelling !== "string" || spelling === "") return false;
      const stripped = parseLocalScheme(spelling, schemeName);
      if (stripped !== void 0) {
        const candidate2 = normalizeLocalSpelling(stripped);
        if (candidate2 === "") return false;
        if (prefixes.some((prefix) => isWithinPrefix(candidate2, prefix, platform))) return true;
        return withinAny(candidate2, references);
      }
      if (!looksLocalAbsolute(spelling)) return false;
      const candidate = normalizeLocalSpelling(spelling);
      if (candidate === "") return false;
      if (prefixes.some((prefix) => isWithinPrefix(candidate, prefix, platform))) return true;
      if (platform !== "win32" || !isWindowsHostPath(spelling)) return false;
      return withinBare(candidate);
    },
    /**
     * Whether the user pointed at this path at all, through any door.
     *
     * This is the ONLY gate the remote-miss fallback accepts: without it a
     * `read('/etc/passwd')` that missed remotely would probe the host, which is
     * exactly the self-authorization the lexical rule exists to prevent.
     *
     * @param {unknown} spelling - the caller's path.
     * @returns {boolean} true when the path was named by config or by the user.
     */
    isNamed(spelling) {
      if (!enabled || typeof spelling !== "string" || spelling === "") return false;
      const candidate = normalizeLocalSpelling(localOf(spelling) ?? spelling);
      if (candidate === "") return false;
      if (prefixes.some((prefix) => isWithinPrefix(candidate, prefix, platform))) return true;
      return withinAny(candidate, references);
    },
    /**
     * The host spelling to hand to the local backend, or undefined.
     *
     * A scheme spelling is stripped, so the backend never sees `local:`; a bare
     * reference is returned as typed.
     *
     * @param {unknown} spelling - the caller's path.
     * @returns {string | undefined} the local path, or undefined.
     */
    localSpelling(spelling) {
      if (matcher.matches(spelling) !== true) return void 0;
      return parseLocalScheme(spelling, schemeName) ?? spelling;
    },
    /**
     * Whether this spelling is written with the local scheme at all.
     *
     * Lets a caller tell "not a scheme spelling" (keep the remote meaning) from
     * "a scheme spelling nobody authorized" (refuse loudly instead of quietly
     * rewriting it into a remote path the caller never asked for).
     *
     * @param {unknown} spelling - the caller's path.
     * @returns {boolean} true when the spelling carries the scheme.
     */
    isSchemeSpelling(spelling) {
      return parseLocalScheme(spelling, schemeName) !== void 0;
    },
    /**
     * Apply the settings the panel saved.
     *
     * Both values are validated before either is stored, so the three seams
     * never see a scheme from one setting and a flag from another. An invalid
     * scheme falls back to the default rather than keeping a value that no
     * longer parses.
     *
     */
    configure(patch = {}) {
      const requested = patch?.scheme === void 0 ? schemeName : normalizeScheme(patch.scheme);
      const nextScheme = requested ?? DEFAULT_LOCAL_SCHEME;
      if (patch?.scheme !== void 0 && requested === void 0) {
        warn(`localPassthrough: refusing scheme ${JSON.stringify(patch.scheme)}; falling back to "${DEFAULT_LOCAL_SCHEME}"`);
      }
      const nextFallback = patch?.remoteMissFallback === void 0 ? missFallback : patch.remoteMissFallback === true;
      schemeName = nextScheme;
      missFallback = nextFallback;
      return { scheme: schemeName, remoteMissFallback: missFallback };
    }
  };
  return matcher;
}
function settingsError(message) {
  return Object.assign(new Error(message), { code: "STORE_INVALID" });
}
class PassthroughSettings {
  /**
   * @param {string} [options.defaults.scheme] - the configured default scheme.
   * @param {boolean} [options.defaults.remoteMissFallback] - the configured default flag.
   * @param {object} [options.logger] - Cordis logger, when available.
   */
  constructor(options) {
    this.store = options.store;
    this.matcher = options.matcher;
    this.logger = options.logger;
    this.defaults = {
      scheme: normalizeScheme(options.defaults?.scheme) ?? DEFAULT_LOCAL_SCHEME,
      remoteMissFallback: options.defaults?.remoteMissFallback === true
    };
  }
  /**
   * The settings in force, as the panel should render them.
   *
   * A store that cannot be read degrades to the configured defaults rather
   * than throwing: the panel would otherwise lose the whole status view over a
   * damaged optional section.
   *
   */
  settings() {
    let stored;
    try {
      stored = this.store.passthroughSettings();
    } catch (error) {
      this.logger?.warn?.(`ssh-workspace: could not read the local-passthrough settings: ${error instanceof Error ? error.message : String(error)}`);
      stored = { scheme: void 0, remoteMissFallback: void 0 };
    }
    return {
      scheme: normalizeScheme(stored.scheme) ?? this.matcher?.scheme ?? this.defaults.scheme,
      remoteMissFallback: stored.remoteMissFallback ?? this.matcher?.remoteMissFallback ?? this.defaults.remoteMissFallback,
      enabled: this.matcher?.enabled === true
    };
  }
  /**
   * Apply the settings back to the live matcher at activation time.
   *
   * Called once per plugin activation, BEFORE any seam is installed, so the
   * first filesystem call already sees the saved values rather than the
   * configured ones.
   *
   */
  activate() {
    const current = this.settings();
    this.matcher?.configure?.({ scheme: current.scheme, remoteMissFallback: current.remoteMissFallback });
    const stale = this.warning();
    if (stale !== null) {
      this.logger?.warn?.(`ssh-workspace: the saved local scheme ${JSON.stringify(stale.stored)} is not usable (${stale.code}); "${stale.effective}:" is in force until it is saved again`);
    }
    return current;
  }
  /**
   * The saved-but-unusable value, when there is one.
   *
   * Reading never rewrites the store: the user's file is theirs, and a
   * downgrade that fixes itself on the next read would hide the very change the
   * user needs to confirm. Only a save writes through, which is why the panel
   * asks for one.
   *
   * @returns {{stored: string, effective: string, code: string, message: string} | null} the warning.
   */
  warning() {
    let stored;
    try {
      stored = this.store.passthroughSettings();
    } catch {
      return null;
    }
    const name = stored.scheme;
    if (typeof name !== "string") return null;
    if (normalizeScheme(name) !== void 0) return null;
    const refusal = schemeRefusal(name);
    return {
      stored: name,
      effective: this.matcher?.scheme ?? this.defaults.scheme,
      code: refusal.ok ? "unusable" : refusal.code,
      message: refusal.ok ? "the saved prefix is no longer usable" : refusal.message
    };
  }
  /**
   * Validate, persist, then apply.
   *
   * The order is deliberate: an invalid scheme is refused before anything is
   * written, and a write that fails leaves the live matcher untouched — so the
   * panel can never show a value the seams are not actually using.
   *
   * @throws {Error} with code STORE_INVALID when the scheme is not usable.
   */
  apply(patch = {}) {
    const next = {};
    if (patch?.scheme !== void 0) {
      const refusal = schemeRefusal(patch.scheme);
      if (!refusal.ok) {
        throw settingsError(`"${typeof patch.scheme === "string" ? patch.scheme.trim() : String(patch.scheme)}" is not a usable local scheme: ${refusal.message}`);
      }
      next.scheme = refusal.scheme;
    }
    if (patch?.remoteMissFallback !== void 0) next.remoteMissFallback = patch.remoteMissFallback === true;
    if (Object.keys(next).length === 0) return this.settings();
    this.store.setPassthroughSettings(next);
    const applied = this.matcher?.configure?.(next) ?? { scheme: this.defaults.scheme, remoteMissFallback: this.defaults.remoteMissFallback };
    return { ...applied, enabled: this.matcher?.enabled === true };
  }
}
export {
  DEFAULT_LOCAL_SCHEME,
  DEFAULT_PASSTHROUGH,
  MIN_SCHEME_LENGTH,
  PassthroughSettings,
  SCHEMES_IN_USE,
  SCHEME_NAME_PATTERN,
  buildPassthrough,
  hostReferencePathsInText,
  isPosixHostPath,
  isWindowsHostPath,
  looksLocalAbsolute,
  normalizeLocalSpelling,
  normalizeScheme,
  parseLocalScheme,
  schemeRefusal,
  schemeRules
};
