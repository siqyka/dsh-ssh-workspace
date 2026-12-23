import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  formatRemotePath,
  isRemotePath,
  isRemotePathUnder,
  normalizeRemotePath,
  parseRemotePath,
  remoteDirname
} from "../core/protocol.js";
import { channelExecOptions } from "../engine/engine.js";
import { learnCaptureSpelling } from "../fs/capture-paths.js";
import { ByteWindow } from "../core/byte-window.js";
import { remoteEnvEntries } from "../core/remote-env.js";
import { shellQuote } from "../core/shared.js";
import { BRIDGE } from "./patch-projection.js";
const INSTALLED = /* @__PURE__ */ Symbol.for("dsh-ssh-workspace.subprocess-installed");
const MIRROR_ROOT = "/tmp";
const MAX_TIMER_DELAY_MS = 2147483647;
const KILL_GRACE_MS = 5e3;
const MIRROR_DIR_KEYS = /* @__PURE__ */ new Set(["GIT_OBJECT_DIRECTORY"]);
const MIRROR_PARENT_KEYS = /* @__PURE__ */ new Set(["GIT_INDEX_FILE"]);
const PATH_PRELUDE = 'export PATH="$HOME/.local/bin:$HOME/bin:$PATH"';
const INSTALL_HINTS = {
  git: "ssh-workspace: git is not installed on this remote host — install git there to track workspace changes",
  rg: 'ssh-workspace: ripgrep (rg) is not installed on this remote host — install ripgrep there (e.g. "sudo apt install ripgrep" or "brew install ripgrep"), or search through the shell tool'
};
function hostPathKey(value) {
  const forward = value.replaceAll("\\", "/");
  return process.platform === "win32" ? forward.toLowerCase() : forward;
}
let cachedTmpBase;
function hostTmpBase() {
  if (cachedTmpBase === void 0) {
    try {
      cachedTmpBase = hostPathKey(realpathSync(tmpdir()));
    } catch {
      cachedTmpBase = hostPathKey(tmpdir());
    }
  }
  return cachedTmpBase;
}
function mirrorRelativeOf(hostPath) {
  if (typeof hostPath !== "string" || hostPath === "") return void 0;
  const base = hostTmpBase();
  const key = hostPathKey(hostPath);
  if (!key.startsWith(base)) return void 0;
  const rest = key.slice(base.length);
  if (rest !== "" && !rest.startsWith("/")) return void 0;
  if (rest === "" || rest === "/") return void 0;
  return rest;
}
function firstSegmentOf(relative) {
  const segment = relative.split("/")[1];
  return segment === void 0 || segment === "" ? void 0 : segment;
}
const mirrorAliases = /* @__PURE__ */ new Map();
function learnMirrorAlias(alias, hostPath) {
  if (typeof alias !== "string" || alias === "") return;
  const relative = mirrorRelativeOf(hostPath);
  if (relative === void 0) return;
  const segment = firstSegmentOf(relative);
  if (segment === void 0) return;
  if (!mirrorAliases.has(segment)) mirrorAliases.set(segment, alias);
}
function forgetMirrorAlias(hostPath) {
  const relative = mirrorRelativeOf(hostPath);
  if (relative === void 0) return;
  if (relative.split("/").length !== 2) return;
  const segment = firstSegmentOf(relative);
  if (segment === void 0) return;
  mirrorAliases.delete(segment);
}
function remoteMirrorPath(hostPath, alias) {
  const relative = mirrorRelativeOf(hostPath);
  if (relative === void 0) return void 0;
  if (alias !== void 0) learnMirrorAlias(alias, hostPath);
  return `${MIRROR_ROOT}${relative}`;
}
function mirrorTargetOf(hostPath) {
  const relative = mirrorRelativeOf(hostPath);
  if (relative === void 0) return void 0;
  const segment = firstSegmentOf(relative);
  if (segment === void 0) return void 0;
  const alias = mirrorAliases.get(segment);
  if (alias === void 0) return void 0;
  return { alias, remotePath: `${MIRROR_ROOT}${relative}` };
}
function remoteCommandFor(argv0) {
  const base = argv0.split(/[/\\]/u).pop() ?? argv0;
  const stem = base.toLowerCase().endsWith(".exe") ? base.slice(0, -4) : base;
  const lower = stem.toLowerCase();
  if (lower === "git") return "git";
  if (lower === "rg" || lower.endsWith("-rg") || lower.endsWith("_rg")) return "rg";
  throw new Error(`ssh-workspace: cannot run ${JSON.stringify(argv0)} with a remote cwd — only git and ripgrep (rg) are supported over the remote subprocess bridge`);
}
const SANDBOX_RUNNER_MARKERS = ["dsh-sandbox-windows-acl", "dsh-sandbox-local", "dsh-sandbox/"];
const POSIX_SANDBOX_LAUNCHERS = /* @__PURE__ */ new Set(["landlock-run", "bwrap", "sandbox-exec"]);
const NODE_PROGRAMS = /* @__PURE__ */ new Set(["node", "node.exe", "node64", "node64.exe"]);
function basenameOf(token) {
  return String(token).split(/[/\\]/u).pop()?.toLowerCase() ?? "";
}
function isRunnerFront(front) {
  const base = basenameOf(front);
  if (NODE_PROGRAMS.has(base)) return true;
  if (base === "electron" || base === "electron.exe") return true;
  const hostExecutable = typeof process.execPath === "string" ? basenameOf(process.execPath) : "";
  return hostExecutable !== "" && base === hostExecutable;
}
function unwrapSandboxArgv(argv) {
  if (!Array.isArray(argv) || argv.length < 3) return argv;
  const front = typeof argv[0] === "string" ? argv[0] : "";
  if (front === "") return argv;
  const posixLauncher = POSIX_SANDBOX_LAUNCHERS.has(basenameOf(front));
  const windowsLauncher = isRunnerFront(front);
  if (!posixLauncher && !windowsLauncher) return argv;
  if (windowsLauncher) {
    const sepIndex = argv.indexOf("--");
    const head = sepIndex === -1 ? argv : argv.slice(0, sepIndex);
    const marked = head.some((token) => typeof token === "string" && SANDBOX_RUNNER_MARKERS.some((marker) => token.toLowerCase().includes(marker)));
    if (!marked) return argv;
  }
  const sep = argv.indexOf("--");
  if (sep <= 0 || sep + 1 >= argv.length) return argv;
  return argv.slice(sep + 1);
}
function routesToRemoteCommand(argv) {
  const unwrapped = unwrapSandboxArgv(argv);
  if (!Array.isArray(unwrapped) || typeof unwrapped[0] !== "string") return false;
  try {
    remoteCommandFor(unwrapped[0]);
    return true;
  } catch {
    return false;
  }
}
function installHintOf(command) {
  return INSTALL_HINTS[command] ?? `ssh-workspace: ${command} is not installed on this remote host`;
}
const PLAIN_ROUTE_REASONS = Object.freeze({
  NOT_A_PATH: "not-a-path",
  NOT_POSIX_ABSOLUTE: "not-posix-absolute",
  UNPARSABLE: "unparsable",
  EXISTS_LOCALLY: "exists-locally",
  NO_MOUNTED_ROOT: "no-mounted-root",
  AMBIGUOUS_ROOT: "ambiguous-root",
  HOST_UNAVAILABLE: "host-unavailable"
});
const PLAIN_ROUTE_MEMORY = 128;
function localRoute(reason, extra) {
  return { kind: "local", reason, ...extra ?? {} };
}
function narrowToSameHost(matches, hostIdentity) {
  if (typeof hostIdentity !== "function") return void 0;
  let identity;
  let deepest;
  for (const match of matches) {
    let current;
    try {
      current = hostIdentity(match.alias);
    } catch {
      return void 0;
    }
    if (typeof current !== "string" || current === "") return void 0;
    if (identity === void 0) identity = current;
    else if (identity !== current) return void 0;
    if (deepest === void 0 || match.remotePath.length > deepest.remotePath.length) deepest = match;
  }
  return deepest;
}
function resolvePlainRemoteRoute(cwd, context = {}) {
  const existsLocally = typeof context.existsLocally === "function" ? context.existsLocally : existsSync;
  const hostRefusal = typeof context.hostRefusal === "function" ? context.hostRefusal : () => void 0;
  if (typeof cwd !== "string" || cwd === "") return localRoute(PLAIN_ROUTE_REASONS.NOT_A_PATH);
  if (!cwd.startsWith("/") || cwd.includes("\\") || /^[A-Za-z]:/u.test(cwd)) {
    return localRoute(PLAIN_ROUTE_REASONS.NOT_POSIX_ABSOLUTE);
  }
  let normalized;
  try {
    normalized = normalizeRemotePath(cwd);
  } catch {
    return localRoute(PLAIN_ROUTE_REASONS.UNPARSABLE);
  }
  let exists = true;
  try {
    exists = existsLocally(normalized) === true;
  } catch {
    exists = true;
  }
  if (exists) return localRoute(PLAIN_ROUTE_REASONS.EXISTS_LOCALLY);
  const roots = context.roots;
  if (roots === void 0 || roots === null) return localRoute(PLAIN_ROUTE_REASONS.NO_MOUNTED_ROOT);
  const matches = [];
  for (const spelling of roots) {
    let parsed;
    try {
      parsed = parseRemotePath(spelling);
    } catch {
      continue;
    }
    if (parsed === void 0) continue;
    if (!isRemotePathUnder(parsed.remotePath, normalized)) continue;
    if (matches.some((match2) => match2.alias === parsed.alias && match2.remotePath === parsed.remotePath)) continue;
    matches.push({ alias: parsed.alias, remotePath: parsed.remotePath });
  }
  if (matches.length === 0) return localRoute(PLAIN_ROUTE_REASONS.NO_MOUNTED_ROOT);
  if (matches.length > 1) {
    const narrowed = narrowToSameHost(matches, context.hostIdentity);
    if (narrowed === void 0) {
      return localRoute(PLAIN_ROUTE_REASONS.AMBIGUOUS_ROOT, {
        candidates: matches.map((match2) => formatRemotePath(match2.alias, match2.remotePath))
      });
    }
    matches.splice(0, matches.length, narrowed);
  }
  const [match] = matches;
  let refusal;
  try {
    refusal = hostRefusal(match.alias, normalized);
  } catch (error) {
    refusal = `the host state could not be read: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (typeof refusal === "string" && refusal !== "") {
    return localRoute(PLAIN_ROUTE_REASONS.HOST_UNAVAILABLE, {
      alias: match.alias,
      detail: refusal,
      candidates: [formatRemotePath(match.alias, match.remotePath)]
    });
  }
  return {
    kind: "remote",
    alias: match.alias,
    remotePath: normalized,
    displayPath: formatRemotePath(match.alias, normalized),
    root: formatRemotePath(match.alias, match.remotePath)
  };
}
function translateArgValue(value, parts) {
  if (typeof value !== "string" || !isRemotePath(value) || typeof parts.root !== "string") return value;
  let parsed;
  let root;
  try {
    parsed = parseRemotePath(value);
    root = parseRemotePath(parts.root);
  } catch {
    return value;
  }
  if (parsed.alias !== root.alias) return value;
  if (!isRemotePathUnder(root.remotePath, parsed.remotePath)) return value;
  return parsed.remotePath;
}
const GIT_PATH_OPTIONS = /* @__PURE__ */ new Set(["-C", "--git-dir", "--work-tree"]);
function translateArgv(argv, parts, command) {
  if (command !== "git" || typeof parts.root !== "string") return argv;
  const translated = argv.slice(0);
  let inPathspecs = false;
  for (let index = 1; index < translated.length; index += 1) {
    const value = translated[index];
    if (typeof value !== "string") continue;
    if (value === "--") {
      inPathspecs = true;
      continue;
    }
    if (inPathspecs) {
      translated[index] = translateArgValue(value, parts);
      continue;
    }
    if (GIT_PATH_OPTIONS.has(value)) {
      if (index + 1 < translated.length) {
        translated[index + 1] = translateArgValue(translated[index + 1], parts);
        index += 1;
      }
      continue;
    }
    const equals = value.indexOf("=");
    if (equals > 0 && GIT_PATH_OPTIONS.has(value.slice(0, equals))) {
      translated[index] = `${value.slice(0, equals)}=${translateArgValue(value.slice(equals + 1), parts)}`;
    }
  }
  return translated;
}
function translatePathValue(value, alias, mkdirs, kind) {
  if (typeof value !== "string" || value === "") return value;
  if (isRemotePath(value)) {
    try {
      return parseRemotePath(value).remotePath;
    } catch {
      return value;
    }
  }
  const mirror = remoteMirrorPath(value, alias);
  if (mirror === void 0) return value;
  if (kind === "dir") mkdirs.add(mirror);
  if (kind === "file") mkdirs.add(remoteDirname(mirror));
  return mirror;
}
function translateEnvValue(key, value, alias, mkdirs) {
  if (typeof value !== "string") return String(value);
  if (key === "GIT_ALTERNATE_OBJECT_DIRECTORIES") {
    if (isRemotePath(value) || mirrorRelativeOf(value) !== void 0) {
      return translatePathValue(value, alias, mkdirs, "dir");
    }
    const separator = value.includes(";") ? ";" : ":";
    return value.split(separator).filter((part) => part !== "").map((part) => translatePathValue(part, alias, mkdirs, "dir")).join(":");
  }
  if (MIRROR_DIR_KEYS.has(key)) return translatePathValue(value, alias, mkdirs, "dir");
  if (MIRROR_PARENT_KEYS.has(key)) return translatePathValue(value, alias, mkdirs, "file");
  return translatePathValue(value, alias, mkdirs, "none");
}
function buildScript(spec, parts, command, argv, mkdirs) {
  const segments = [];
  for (const [key, value] of remoteEnvEntries(spec.env)) {
    segments.push(`export ${key}=${shellQuote(translateEnvValue(key, value, parts.alias, mkdirs))}`);
  }
  segments.push(PATH_PRELUDE);
  let script = `${segments.join("; ")}; `;
  if (mkdirs.size > 0) {
    script += `mkdir -p ${[...mkdirs].sort().map(shellQuote).join(" ")} && `;
  }
  const forwarded = translateArgv(argv, parts, command);
  const args = forwarded.slice(1).map(shellQuote).join(" ");
  const invocation = args === "" ? `exec ${shellQuote(command)}` : `exec ${shellQuote(command)} ${args}`;
  script += `cd ${shellQuote(parts.remotePath)} && { command -v ${shellQuote(command)} >/dev/null 2>&1 || { echo ${shellQuote(installHintOf(command))} >&2; exit 127; }; ${invocation}; }`;
  return script;
}
function collectModeOf(mode, where) {
  if (mode === void 0 || mode === null || mode === "ignore") return { collect: false };
  if (typeof mode === "object") {
    return { collect: true, maxBytes: Number.isFinite(mode.maxBytes) ? mode.maxBytes : void 0 };
  }
  throw new Error(`ssh-workspace: stdio.${where} mode ${JSON.stringify(mode)} is not supported for a remote ssh:// subprocess`);
}
function stdinPayloadOf(mode) {
  if (mode === void 0 || mode === null || mode === "ignore") return void 0;
  if (typeof mode === "object" && "data" in mode) return mode.data;
  throw new Error(`ssh-workspace: stdio.stdin mode ${JSON.stringify(mode)} is not supported for a remote ssh:// subprocess`);
}
class RemoteSubprocessRouter {
  /**
   * @param {object} [options.logger] - a Cordis logger, when available.
   */
  constructor({ engine, logger }) {
    this.engine = engine;
    this.logger = logger;
    this.plainRoutes = /* @__PURE__ */ new Map();
  }
  /**
   * Every mounted remote root, or `undefined` when none can be known.
   *
   * The router attached to the engine is the authority; the builtin bridge
   * state is the fallback for an activation order where the subprocess half
   * arrived first. A deployment with no mounted workspace answers `undefined`
   * (or an empty set), and no plain path is ever diverted there — which is the
   * pre-existing behavior.
   *
   */
  remoteRoots() {
    for (const router of [this.engine?.fs, globalThis[BRIDGE]?.router]) {
      if (router !== null && router !== void 0 && router.roots instanceof Set) return router.roots;
    }
    return void 0;
  }
  /**
   * The MACHINE one alias points at, so "two roots" can be told apart from
   * "two names for one machine".
   *
   * `resolve()` is the same lookup the connect path and the host refusal use,
   * read here only for the address: the user decides whether two aliases are
   * the same account, and the port whether they are the same daemon. Nothing
   * is dialled and no secret leaves the store; an unknown or unreadable alias
   * answers `undefined`, which keeps the caller's ambiguity intact.
   *
   * @param {string} alias - host alias.
   * @returns {string | undefined} `user@host:port`, or undefined when unknown.
   */
  hostIdentityOf(alias) {
    const store = this.engine?.store;
    if (store === null || store === void 0 || typeof store.resolve !== "function") return void 0;
    try {
      const config = store.resolve(alias);
      if (config === null || typeof config !== "object") return void 0;
      const user = typeof config.user === "string" && config.user !== "" ? config.user : void 0;
      const host = typeof config.host === "string" && config.host !== "" ? config.host.toLowerCase() : void 0;
      const port = Number.isInteger(config.port) ? config.port : 22;
      if (user === void 0 || host === void 0) return void 0;
      return `${user}@${host}:${port}`;
    } catch {
      return void 0;
    }
  }
  /**
   * The routing verdict for one plain cwd, with its diagnostic side effects.
   *
   */
  plainRouteFor(cwd) {
    const decision = resolvePlainRemoteRoute(cwd, {
      roots: this.remoteRoots(),
      hostRefusal: (alias, remotePath) => this.#hostRefusal(alias, remotePath),
      hostIdentity: (alias) => this.hostIdentityOf(alias)
    });
    this.#rememberPlainRoute(cwd, decision);
    return decision;
  }
  /**
   * Why one mounted root's host cannot host a command right now, if it cannot.
   *
   * @returns {string | undefined} a human-readable refusal, or undefined.
   */
  #hostRefusal(alias, remotePath) {
    const engine = this.engine;
    if (engine === null || engine === void 0) return void 0;
    try {
      if (typeof engine.isDisabledTarget === "function" && engine.isDisabledTarget(alias, remotePath) === true) {
        return "the remote workspace is detached";
      }
    } catch (error) {
      return `the workspace state could not be read: ${error instanceof Error ? error.message : String(error)}`;
    }
    const store = engine.store;
    if (store === null || store === void 0 || typeof store.resolve !== "function") return void 0;
    try {
      store.resolve(alias);
      return void 0;
    } catch (error) {
      return `the host is not resolvable: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  /**
   * Keep one plain-path decision and report the ones a user must be able to see.
   *
   * Only two verdicts are warnings: "ambiguous" and "host unavailable" are the
   * cases where a remote world was plausible and was deliberately withheld. A
   * path that exists locally, or one under no root at all, is the ordinary
   * local case and would otherwise flood the log on every local git/rg call.
   *
   * `ctx.logger` does not reach a user in this deployment (diagnostics.js), so
   * the same sentence is also recorded on the engine's diagnostics ring, which
   * `ssh_workspace_status` and the panel's status route serve.
   *
   */
  #rememberPlainRoute(cwd, decision) {
    const key = `${decision.kind}\0${decision.reason ?? ""}\0${typeof cwd === "string" ? cwd : ""}`;
    if (this.plainRoutes.has(key)) return;
    if (this.plainRoutes.size >= PLAIN_ROUTE_MEMORY) {
      const oldest = this.plainRoutes.keys().next().value;
      if (oldest !== void 0) this.plainRoutes.delete(oldest);
    }
    this.plainRoutes.set(key, decision);
    if (decision.kind === "remote") {
      this.logger?.debug?.(`ssh-workspace: routing plain path ${JSON.stringify(cwd)} to ${decision.displayPath} (mounted root ${decision.root})`);
      return;
    }
    if (decision.reason !== PLAIN_ROUTE_REASONS.AMBIGUOUS_ROOT && decision.reason !== PLAIN_ROUTE_REASONS.HOST_UNAVAILABLE) return;
    const message = decision.reason === PLAIN_ROUTE_REASONS.AMBIGUOUS_ROOT ? `ssh-workspace: not routing plain path ${JSON.stringify(cwd)} to a remote host — it is under more than one mounted root (${(decision.candidates ?? []).join(", ")}); keeping the local subprocess behavior so an ambiguity can never reach a destructive command` : `ssh-workspace: not routing plain path ${JSON.stringify(cwd)} to ${(decision.candidates ?? [])[0] ?? "a remote host"} — ${decision.detail ?? "the host is not usable"}; keeping the local subprocess behavior`;
    this.logger?.warn?.(message);
    try {
      this.engine?.diagnostics?.record?.("degraded", message, { alias: decision.alias });
    } catch {
    }
  }
  /**
   * Spawn one remote process.
   *
   * Follows the seam's lifecycle rules: validation failures and unsupported
   * modes throw synchronously (before any connection work), the handle is
   * returned synchronously, and infrastructure failures settle it — `done`
   * resolves with exit facts or rejects with the provider failure, never the
   * other way around.
   *
   * @param {{alias: string, remotePath: string, displayPath?: string, root?: string}} [route]
   *   - the routing verdict, when the cwd is a plain path admitted by
   *   {@link resolvePlainRemoteRoute}; omitted for an `ssh://` cwd.
   * @throws {Error} on an invalid spec, an unsupported stdio/control mode, or
   *   an executable outside the git/ripgrep whitelist.
   */
  spawn(spec, route) {
    if (spec === null || typeof spec !== "object") throw new Error("ssh-workspace: subprocess spec must be an object");
    const argv = unwrapSandboxArgv(spec.argv);
    if (!Array.isArray(argv) || argv.length === 0 || typeof argv[0] !== "string" || argv[0].trim() === "") {
      throw new Error("ssh-workspace: subprocess spec is invalid: argv[0] must be a non-empty string");
    }
    if (!Number.isFinite(spec.graceMs) || spec.graceMs <= 0 || spec.graceMs > MAX_TIMER_DELAY_MS) {
      throw new Error(`ssh-workspace: subprocess spec is invalid: graceMs must be a finite number in (0, ${MAX_TIMER_DELAY_MS}]`);
    }
    if (spec.signal?.aborted === true) {
      let reason = "aborted";
      try {
        reason = String(spec.signal.reason ?? reason);
      } catch {
      }
      throw new Error(`aborted before spawn: ${reason}`);
    }
    if (spec.control !== void 0 && spec.control !== null) {
      throw new Error("ssh-workspace: spec.control is not supported for a remote ssh:// subprocess");
    }
    const parts = route ?? parseRemotePath(spec.cwd);
    this.engine.assertNotDisabled(parts.alias, parts.remotePath);
    const command = remoteCommandFor(argv[0]);
    const stdoutMode = collectModeOf(spec.stdio?.stdout, "stdout");
    const stderrMode = collectModeOf(spec.stdio?.stderr, "stderr");
    const stdinPayload = stdinPayloadOf(spec.stdio?.stdin);
    const mkdirs = /* @__PURE__ */ new Set();
    const script = buildScript(spec, parts, command, argv, mkdirs);
    const alias = parts.alias;
    const collected = {};
    const stdoutTail = stdoutMode.collect ? new ByteWindow(stdoutMode.maxBytes) : void 0;
    const stderrTail = stderrMode.collect ? new ByteWindow(stderrMode.maxBytes) : void 0;
    if (stdoutTail !== void 0) collected.stdout = stdoutTail;
    if (stderrTail !== void 0) collected.stderr = stderrTail;
    let settled = false;
    let killedByUs = false;
    let terminationMode;
    let lastSignal;
    let record;
    let stream;
    let killLadder;
    let killGrace;
    let resolveDone;
    let rejectDone;
    const done = new Promise((resolve, reject) => {
      resolveDone = resolve;
      rejectDone = reject;
    });
    void done.catch(() => {
    });
    const release = () => {
      if (killLadder !== void 0) clearTimeout(killLadder);
      if (killGrace !== void 0) clearTimeout(killGrace);
      spec.signal?.removeEventListener?.("abort", onAbort);
      if (record !== void 0) {
        record.inFlight -= 1;
        record.idleAt = Date.now();
      }
    };
    const settle = (code, signalName) => {
      if (settled) return;
      settled = true;
      stdoutTail?.seal();
      stderrTail?.seal();
      const exitCode = typeof code === "number" ? code : null;
      const endSignal = typeof signalName === "string" && signalName !== "" ? signalName : killedByUs ? lastSignal ?? "KILL" : null;
      release();
      resolveDone({ exitCode, signal: endSignal });
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      let detail = "unprintable provider failure";
      try {
        detail = String(error?.message ?? error);
      } catch {
      }
      stderrTail?.push(`ssh-workspace: ssh exec failed before reporting an outcome: ${detail}
`);
      stdoutTail?.seal();
      stderrTail?.seal();
      release();
      rejectDone(error instanceof Error ? error : new Error(String(error)));
    };
    const signalKill = () => {
      lastSignal = "KILL";
      try {
        stream?.signal("KILL");
      } catch {
      }
      try {
        stream?.close();
      } catch {
      }
      if (killGrace === void 0) {
        killGrace = setTimeout(() => {
          if (settled) return;
          if (record !== void 0) {
            record.broken = true;
            this.engine.closeRecord(record.alias, record);
          }
          settle(null, null);
        }, KILL_GRACE_MS);
        if (typeof killGrace.unref === "function") killGrace.unref();
      }
    };
    const requestTermination = (hard) => {
      killedByUs = true;
      if (hard === true) terminationMode = "hard";
      terminationMode ??= "soft";
      lastSignal = terminationMode === "hard" ? "KILL" : "TERM";
      if (stream === void 0) return;
      if (terminationMode === "hard") {
        signalKill();
        return;
      }
      try {
        stream.signal("TERM");
      } catch {
      }
      if (killLadder === void 0) {
        killLadder = setTimeout(() => {
          signalKill();
        }, spec.graceMs);
        if (typeof killLadder.unref === "function") killLadder.unref();
      }
    };
    function onAbort() {
      requestTermination(true);
    }
    const waitForExit = (signal) => {
      if (signal?.aborted === true) return Promise.reject(new Error("wait aborted"));
      return new Promise((resolve, reject) => {
        const onWaitAbort = () => {
          cleanup();
          reject(new Error("wait aborted"));
        };
        const cleanup = () => signal?.removeEventListener?.("abort", onWaitAbort);
        signal?.addEventListener?.("abort", onWaitAbort, { once: true });
        done.then(() => {
          cleanup();
          resolve();
        }, () => {
          cleanup();
          resolve();
        });
      });
    };
    const handle = {
      stdin: void 0,
      stdout: void 0,
      stderr: void 0,
      control: void 0,
      collected,
      done,
      terminate: () => {
        if (settled) return false;
        requestTermination(false);
        return true;
      },
      terminateForHostExit: () => {
        requestTermination(true);
      },
      waitForExit
    };
    if (spec.signal !== void 0 && spec.signal !== null && typeof spec.signal.addEventListener === "function") {
      spec.signal.addEventListener("abort", onAbort, { once: true });
    }
    void (async () => {
      try {
        record = await this.engine.acquire(alias);
      } catch (error) {
        if (killedByUs) settle(null, null);
        else fail(error);
        return;
      }
      record.idleAt = Date.now();
      record.inFlight += 1;
      if (killedByUs) {
        settle(null, null);
        return;
      }
      try {
        stream = await new Promise((resolve, reject) => {
          record.client.exec(script, channelExecOptions(record), (error, channel) => {
            if (error !== void 0 && error !== null) reject(error);
            else resolve(channel);
          });
        });
      } catch (error) {
        fail(error);
        return;
      }
      if (settled) {
        try {
          stream.close();
        } catch {
        }
        return;
      }
      stream.on("data", (chunk) => {
        stdoutTail?.push(chunk);
      });
      stream.stderr.on("data", (chunk) => {
        stderrTail?.push(chunk);
      });
      stream.on("close", (code, signalName) => {
        if (settled) return;
        if (!killedByUs && (code === null || code === void 0) && (signalName === null || signalName === void 0)) {
          fail(new Error("ssh-workspace: the SSH connection dropped before the process reported an exit status"));
          return;
        }
        settle(code, signalName);
      });
      stream.on("error", (error) => {
        fail(error);
      });
      if (killedByUs) requestTermination(terminationMode === "hard");
      stream.end(stdinPayload);
      this.logger?.debug?.(`ssh-workspace: spawned ${command} on ${alias} in ${parts.remotePath}`);
    })();
    return handle;
  }
}
function installRemoteSubprocess(ctx, options) {
  const target = ctx.get("subprocess");
  if (target === void 0 || target === null) return void 0;
  if (target[INSTALLED] !== void 0) return target[INSTALLED];
  const originalSpawn = target.spawn;
  if (typeof originalSpawn !== "function") {
    throw new Error("ssh-workspace: the mounted ctx.subprocess service has no spawn() to wrap");
  }
  const local = originalSpawn.bind(target);
  const router = new RemoteSubprocessRouter(options);
  const spawn = function(spec) {
    if (spec !== null && typeof spec === "object") {
      if (isRemotePath(spec.cwd)) {
        learnCaptureSpelling(spec.cwd, {
          generationOf: (alias) => options.engine?.generationOf?.(alias)?.generation ?? 0
        });
        return router.spawn(spec);
      }
      const decision = router.plainRouteFor(spec.cwd);
      if (decision.kind === "remote" && routesToRemoteCommand(spec.argv)) return router.spawn(spec, decision);
    }
    return local(spec);
  };
  Object.defineProperty(target, "spawn", { value: spawn, writable: true, configurable: true, enumerable: false });
  Object.defineProperty(target, INSTALLED, { value: router, writable: false, configurable: true, enumerable: false });
  options.logger?.info?.("ssh-workspace: took over ctx.subprocess for ssh:// cwds and uniquely-mounted plain paths");
  return router;
}
function uninstallRemoteSubprocess(target) {
  if (target === void 0 || target === null) return;
  if (target[INSTALLED] === void 0) return;
  if (Object.hasOwn(target, "spawn")) delete target.spawn;
  delete target[INSTALLED];
}
export {
  ByteWindow,
  INSTALLED,
  PLAIN_ROUTE_REASONS,
  forgetMirrorAlias,
  installRemoteSubprocess,
  mirrorTargetOf,
  remoteMirrorPath,
  resolvePlainRemoteRoute,
  uninstallRemoteSubprocess,
  unwrapSandboxArgv
};
