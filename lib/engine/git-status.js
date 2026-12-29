import { resolve as resolveLocal, sep } from "node:path";
import { classifyCwd, classifyGitFailure, collectedText, isValidSessionId, resolveSessionCwd } from "./git-history.js";
import { formatRemotePath, parseRemotePath } from "../core/protocol.js";
import { KINDS } from "../core/diagnostics.js";
const GIT_STATUS_LOCAL_TIMEOUT_MS = 3e3;
const GIT_STATUS_REMOTE_TIMEOUT_MS = 1e4;
const GIT_STATUS_TERMINATE_GRACE_MS = 2e3;
const GIT_STATUS_MAX_BYTES = 1024 * 1024;
const GIT_STATUS_STDERR_MAX_BYTES = 16 * 1024;
const GIT_STATUS_PREFIX_MAX_BYTES = 4 * 1024;
const GIT_STATUS_MAX_ENTRIES = 5e3;
function gitStatusArgv() {
  return [
    "git",
    "--no-pager",
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=normal"
  ];
}
function gitStatusPrefixArgv() {
  return [
    "git",
    "--no-pager",
    "-c",
    "core.quotePath=false",
    "rev-parse",
    "--show-prefix"
  ];
}
const CONFLICT_CODES = /* @__PURE__ */ new Set(["DD", "AA", "UU", "AU", "UA", "DU", "UD"]);
const STATUS_LETTERS = Object.freeze({
  M: "M",
  A: "A",
  D: "D",
  R: "R",
  C: "A",
  T: "M"
});
function statusLetterOf(xy) {
  if (CONFLICT_CODES.has(xy)) return "!";
  if (xy === "??") return "U";
  const worktree = xy[1];
  const index = xy[0];
  const significant = worktree !== " " ? worktree : index;
  return STATUS_LETTERS[significant] ?? null;
}
function parsePorcelainStatus(text, maxEntries = GIT_STATUS_MAX_ENTRIES) {
  const cap = Number.isFinite(maxEntries) ? Math.max(0, Math.trunc(maxEntries)) : GIT_STATUS_MAX_ENTRIES;
  const entries = [];
  let truncated = false;
  if (typeof text !== "string" || text === "") return { entries, truncated };
  const records = text.split("\0");
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (record === "") continue;
    if (record.length < 4 || record[2] !== " ") continue;
    const xy = record.slice(0, 2);
    const path = record.slice(3);
    if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") {
      i += 1;
    }
    if (path === "") continue;
    if (xy === "??" && path.endsWith("/")) continue;
    const status = statusLetterOf(xy);
    if (status === null) continue;
    if (entries.length >= cap) {
      truncated = true;
      break;
    }
    entries.push({ path, status });
  }
  return { entries, truncated };
}
function looksLikeNoGit(text) {
  return /git(?::\s*)?(?:command\s+)?not\s+found|command not found|not recognized as an internal or external command|No such file or directory.*\bgit\b/iu.test(text);
}
function gitReadEnv() {
  return {
    GIT_CONFIG_COUNT: "0",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    LC_ALL: "C",
    LANGUAGE: "C"
  };
}
function relativizeEntries(parsed, prefix, maxEntries = GIT_STATUS_MAX_ENTRIES) {
  const cap = Number.isFinite(maxEntries) ? Math.max(0, Math.trunc(maxEntries)) : GIT_STATUS_MAX_ENTRIES;
  const normalized = prefix === "" ? "" : prefix.endsWith("/") ? prefix : `${prefix}/`;
  if (normalized === "") {
    if (parsed.entries.length <= cap) return parsed;
    return { entries: parsed.entries.slice(0, cap), truncated: true };
  }
  const entries = [];
  let truncated = parsed.truncated === true;
  for (const entry of parsed.entries) {
    if (!entry.path.startsWith(normalized)) continue;
    const relative = entry.path.slice(normalized.length);
    if (relative === "" || relative.endsWith("/")) continue;
    if (entries.length >= cap) {
      truncated = true;
      break;
    }
    entries.push({ path: relative, status: entry.status });
  }
  return { entries, truncated };
}
function normalizedRootOf(root, world) {
  if (world === "remote") {
    const parts = parseRemotePath(root);
    return formatRemotePath(parts.alias, parts.remotePath);
  }
  return resolveLocal(root);
}
function rootWithin(allowedRoot, candidate) {
  if (typeof allowedRoot !== "string" || allowedRoot === "") return false;
  const allowedWorld = classifyCwd(allowedRoot);
  const candidateWorld = classifyCwd(candidate);
  if (allowedWorld === "invalid" || allowedWorld !== candidateWorld) return false;
  if (allowedWorld === "remote") {
    const base2 = parseRemotePath(allowedRoot);
    const target2 = parseRemotePath(candidate);
    if (base2.alias !== target2.alias) return false;
    if (base2.remotePath === target2.remotePath) return true;
    const prefix2 = base2.remotePath === "/" ? "/" : `${base2.remotePath}/`;
    return target2.remotePath.startsWith(prefix2);
  }
  const base = resolveLocal(allowedRoot);
  const target = resolveLocal(candidate);
  const fold = (value) => process.platform === "win32" ? value.toLowerCase() : value;
  const left = fold(base);
  const right = fold(target);
  if (left === right) return true;
  const prefix = left.endsWith(sep) ? left : `${left}${sep}`;
  return right.startsWith(prefix);
}
function allowedRootsOf(resolved, policy) {
  const roots = [];
  const add = (value) => {
    if (typeof value === "string" && value !== "" && !roots.includes(value)) roots.push(value);
  };
  add(resolved.cwd);
  add(resolved.session?.header?.cwd);
  add(policy?.workspaceRoot);
  for (const extra of Array.isArray(policy?.additionalWritableRoots) ? policy.additionalWritableRoots : []) {
    add(extra);
  }
  return roots;
}
function noteUnavailable(deps, root, world, reason, detail) {
  try {
    let alias;
    if (world === "remote") {
      try {
        alias = parseRemotePath(root).alias;
      } catch {
        alias = void 0;
      }
    }
    const suffix = typeof detail === "string" && detail !== "" ? `: ${detail}` : "";
    deps?.diagnostics?.record?.(KINDS.degraded, `git status unavailable for ${root} (${reason})${suffix}`, alias === void 0 ? {} : { alias });
  } catch {
  }
}
function unavailable(root, world, reason, extra = {}) {
  return {
    ok: true,
    available: false,
    world,
    root,
    ...reason === void 0 ? {} : { reason },
    ...extra
  };
}
function degraded(deps, root, world, reason, detail) {
  noteUnavailable(deps, root, world, reason, detail);
  return unavailable(root, world, reason);
}
async function spawnRead(subprocess, argv, cwd, timeout, stdoutMaxBytes) {
  try {
    const handle = subprocess.spawn({
      argv,
      cwd,
      stdio: {
        stdin: "ignore",
        stdout: { maxBytes: stdoutMaxBytes },
        stderr: { maxBytes: GIT_STATUS_STDERR_MAX_BYTES }
      },
      graceMs: GIT_STATUS_TERMINATE_GRACE_MS,
      signal: timeout,
      env: gitReadEnv()
    });
    let outcome;
    try {
      outcome = await handle.done;
    } catch (error) {
      return { error, outcome: void 0, stdout: collectedText(handle.collected?.stdout), stderr: collectedText(handle.collected?.stderr) };
    }
    return { error: void 0, outcome, stdout: collectedText(handle.collected?.stdout), stderr: collectedText(handle.collected?.stderr) };
  } catch (error) {
    return { error, outcome: void 0, stdout: { text: "", lossy: false }, stderr: { text: "", lossy: false } };
  }
}
function readErrorResult(deps, root, world, timeoutMs, read) {
  if (read.error === void 0) return null;
  if (read.error instanceof Error && read.error.name === "TimeoutError") {
    return degraded(deps, root, world, "timeout", `git status timed out after ${timeoutMs} ms`);
  }
  const reason = read.error?.code === "ENOENT" ? "no-git" : "error";
  const detail = read.error instanceof Error ? read.error.message : String(read.error);
  return degraded(deps, root, world, reason, detail);
}
async function readPrefix(deps, root, spawnRoot, world, timeoutMs, timeout) {
  const { subprocess } = deps ?? {};
  const read = await spawnRead(subprocess, gitStatusPrefixArgv(), spawnRoot, timeout, GIT_STATUS_PREFIX_MAX_BYTES);
  if (read.error !== void 0) {
    if (timeout.aborted) return degraded(deps, root, world, "timeout", `git status timed out after ${timeoutMs} ms`);
    return readErrorResult(deps, root, world, timeoutMs, read);
  }
  if (timeout.aborted) return degraded(deps, root, world, "timeout", `git status timed out after ${timeoutMs} ms`);
  if (read.outcome?.exitCode === 0) {
    if (read.stdout.lossy) return degraded(deps, root, world, "output-limit", "git prefix output exceeded the capture limit");
    return { prefix: read.stdout.text.trim().replace(/\\/gu, "/") };
  }
  const failure = classifyGitFailure(read.stderr.text);
  if (failure.kind === "not-repository") return unavailable(root, world, void 0, { notRepository: true });
  if (failure.kind === "no-commits") return { prefix: "" };
  const reason = looksLikeNoGit(read.stderr.text) ? "no-git" : "error";
  const detail = failure.message !== "" ? failure.message : `git rev-parse failed (exit ${read.outcome?.exitCode ?? "null"})`;
  return degraded(deps, root, world, reason, detail);
}
async function readStatus(deps, root, spawnRoot, world, timeoutMs, timeout, prefix) {
  const { subprocess } = deps ?? {};
  const read = await spawnRead(subprocess, gitStatusArgv(), spawnRoot, timeout, GIT_STATUS_MAX_BYTES);
  if (read.error !== void 0) {
    if (timeout.aborted) return degraded(deps, root, world, "timeout", `git status timed out after ${timeoutMs} ms`);
    return readErrorResult(deps, root, world, timeoutMs, read);
  }
  if (timeout.aborted) return degraded(deps, root, world, "timeout", `git status timed out after ${timeoutMs} ms`);
  const stdout = read.stdout;
  const stderr = read.stderr;
  if (read.outcome?.exitCode === 0) {
    const parsed = parsePorcelainStatus(stdout.text, Number.MAX_SAFE_INTEGER);
    const relative = relativizeEntries(parsed, prefix);
    return {
      ok: true,
      available: true,
      world,
      root,
      at: Date.now(),
      truncated: relative.truncated || stdout.lossy,
      entries: relative.entries
    };
  }
  if (stdout.lossy) {
    return degraded(deps, root, world, "output-limit", "git status output exceeded the capture limit");
  }
  const failure = classifyGitFailure(stderr.text);
  if (failure.kind === "not-repository") {
    return unavailable(root, world, void 0, { notRepository: true });
  }
  if (failure.kind === "no-commits") {
    return {
      ok: true,
      available: true,
      world,
      root,
      at: Date.now(),
      truncated: false,
      entries: []
    };
  }
  const reason = looksLikeNoGit(stderr.text) ? "no-git" : "error";
  const detail = failure.message !== "" ? failure.message : `git status failed (exit ${read.outcome?.exitCode ?? "null"})`;
  return degraded(deps, root, world, reason, detail);
}
async function runGitStatus(deps, root, spawnRoot, world, timeoutMs) {
  const { subprocess } = deps ?? {};
  if (subprocess === null || subprocess === void 0 || typeof subprocess.spawn !== "function") {
    return degraded(deps, root, world, "error", "no subprocess service");
  }
  const timeout = AbortSignal.timeout(timeoutMs);
  const prefix = await readPrefix(deps, root, spawnRoot, world, timeoutMs, timeout);
  if (prefix.ok !== void 0) return prefix;
  return readStatus(deps, root, spawnRoot, world, timeoutMs, timeout, prefix.prefix);
}
const inFlightStatusReads = /* @__PURE__ */ new Map();
async function readGitStatus(deps, request) {
  const { sessions, workingDirectory, sessionQuery, sessionPolicy, diagnostics } = deps ?? {};
  const sessionId = typeof request?.sessionId === "string" ? request.sessionId : "";
  if (!isValidSessionId(sessionId)) {
    return { ok: false, code: "bad-session", message: "session must be a Session id" };
  }
  const resolved = await resolveSessionCwd({ sessions, workingDirectory, sessionQuery }, sessionId);
  if (resolved.error !== void 0) return { ok: false, ...resolved.error };
  const rawRoot = request?.root;
  let root;
  if (rawRoot === void 0 || rawRoot === null || rawRoot === "") root = resolved.cwd;
  else if (typeof rawRoot === "string") root = rawRoot;
  else return { ok: false, code: "bad-root", message: "root must be a path string" };
  const world = classifyCwd(root);
  if (world === "invalid") {
    return { ok: false, code: "bad-root", message: `root is not an absolute path or ssh:// path: ${JSON.stringify(root)}` };
  }
  let policy;
  try {
    policy = typeof sessionPolicy === "function" ? sessionPolicy(resolved.session) : void 0;
  } catch {
    policy = void 0;
  }
  const allowedRoots = allowedRootsOf(resolved, policy);
  if (!allowedRoots.some((candidate) => rootWithin(candidate, root))) {
    return {
      ok: false,
      code: "ROOT_OUTSIDE_SESSION",
      message: `root ${JSON.stringify(root)} is outside this Session's workspace`
    };
  }
  const spawnRoot = normalizedRootOf(root, world);
  const key = `${world}\0${spawnRoot}`;
  const existing = inFlightStatusReads.get(key);
  if (existing !== void 0) return existing;
  const timeoutMs = world === "remote" ? GIT_STATUS_REMOTE_TIMEOUT_MS : GIT_STATUS_LOCAL_TIMEOUT_MS;
  const pending = runGitStatus({ subprocess: deps?.subprocess, diagnostics }, root, spawnRoot, world, timeoutMs).finally(() => {
    if (inFlightStatusReads.get(key) === pending) inFlightStatusReads.delete(key);
  });
  inFlightStatusReads.set(key, pending);
  return pending;
}
export {
  GIT_STATUS_LOCAL_TIMEOUT_MS,
  GIT_STATUS_MAX_BYTES,
  GIT_STATUS_MAX_ENTRIES,
  GIT_STATUS_REMOTE_TIMEOUT_MS,
  GIT_STATUS_TERMINATE_GRACE_MS,
  gitStatusArgv,
  gitStatusPrefixArgv,
  parsePorcelainStatus,
  readGitStatus
};
