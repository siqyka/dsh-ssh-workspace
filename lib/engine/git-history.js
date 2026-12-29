import { isAbsolute } from "node:path";
import { isRemotePath, parseRemotePath } from "../core/protocol.js";
const GIT_HISTORY_DEFAULT_LIMIT = 20;
const GIT_HISTORY_MAX_LIMIT = 100;
const GIT_HISTORY_TIMEOUT_MS = 15e3;
const GIT_HISTORY_TERMINATE_GRACE_MS = 2e3;
const GIT_LOG_MAX_BYTES = 1024 * 1024;
const GIT_STDERR_MAX_BYTES = 16 * 1024;
const GIT_LOG_FIELD_SEPARATOR = "";
const GIT_LOG_RECORD_SEPARATOR = "\0";
const GIT_LOG_FORMAT = [
  "%H",
  "%h",
  "%ad",
  "%an",
  "%s"
].join("%x1f");
const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u;
function isValidSessionId(value) {
  return typeof value === "string" && SESSION_ID_PATTERN.test(value);
}
function gitLogArgv(limit) {
  const asked = Number.isFinite(limit) ? Math.trunc(limit) : GIT_HISTORY_DEFAULT_LIMIT;
  const count = Math.min(Math.max(1, asked), GIT_HISTORY_MAX_LIMIT);
  return [
    "git",
    "--no-pager",
    "log",
    "-z",
    "--date=short",
    `--pretty=format:${GIT_LOG_FORMAT}`,
    "-n",
    String(count + 1),
    "--"
  ];
}
function normalizeGitHistoryLimit(raw) {
  if (raw === void 0 || raw === null || raw === "") return GIT_HISTORY_DEFAULT_LIMIT;
  const text = String(raw);
  if (!/^\d+$/u.test(text)) return void 0;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < 1) return void 0;
  return Math.min(value, GIT_HISTORY_MAX_LIMIT);
}
function parseGitLog(text, limit) {
  const asked = Number.isFinite(limit) ? Math.trunc(limit) : GIT_HISTORY_DEFAULT_LIMIT;
  const max = Math.min(Math.max(1, asked), GIT_HISTORY_MAX_LIMIT);
  const commits = [];
  let truncated = false;
  if (typeof text !== "string" || text === "") return { commits, truncated };
  for (const record of text.split(GIT_LOG_RECORD_SEPARATOR)) {
    if (record === "") continue;
    const fields = record.split(GIT_LOG_FIELD_SEPARATOR);
    if (fields.length < 5) continue;
    const [sha, shortSha, date, author] = fields;
    const subject = fields.slice(4).join(GIT_LOG_FIELD_SEPARATOR);
    if (typeof sha !== "string" || !/^[0-9a-f]{7,64}$/iu.test(sha)) continue;
    commits.push({
      sha,
      shortSha: typeof shortSha === "string" && shortSha !== "" ? shortSha : sha.slice(0, 7),
      date: typeof date === "string" ? date : "",
      author: typeof author === "string" ? author : "",
      subject
    });
    if (commits.length > max) {
      truncated = true;
      break;
    }
  }
  if (commits.length > max) commits.length = max;
  return { commits, truncated };
}
function classifyGitFailure(stderr) {
  const text = typeof stderr === "string" ? stderr : "";
  if (/not a git repository/iu.test(text)) return { kind: "not-repository", message: "" };
  if (/does not have any commits yet/iu.test(text)) return { kind: "no-commits", message: "" };
  if (/bad default revision/iu.test(text)) return { kind: "no-commits", message: "" };
  return { kind: "failed", message: firstLine(text) };
}
function firstLine(text) {
  for (const line of String(text).split("\n")) {
    const trimmed = line.trim();
    if (trimmed !== "") return trimmed.slice(0, 300);
  }
  return "";
}
function collectedText(reader) {
  if (reader === null || reader === void 0) return { text: "", lossy: false };
  try {
    if (typeof reader.readFrom === "function") {
      const window = reader.readFrom(0);
      return {
        text: typeof window?.text === "string" ? window.text : "",
        lossy: window?.lossy === true
      };
    }
    if (typeof reader.text === "string") return { text: reader.text, lossy: false };
  } catch {
  }
  return { text: "", lossy: false };
}
async function resolveSessionCwd(deps, sessionId) {
  const { sessions, workingDirectory, sessionQuery } = deps ?? {};
  let session;
  try {
    session = sessions?.get?.(sessionId);
  } catch {
    session = void 0;
  }
  if (session !== void 0 && session !== null) {
    try {
      const cwd = workingDirectory?.get?.(session);
      if (typeof cwd === "string" && cwd !== "") return { cwd, session };
    } catch {
    }
    const headerCwd = session.header?.cwd;
    if (typeof headerCwd === "string" && headerCwd !== "") return { cwd: headerCwd, session };
  }
  if (sessionQuery !== void 0 && sessionQuery !== null && typeof sessionQuery.listSessions === "function") {
    try {
      const records = await sessionQuery.listSessions();
      for (const record of Array.isArray(records) ? records : []) {
        if (record?.header?.id !== sessionId) continue;
        const headerCwd = record.header?.cwd;
        if (typeof headerCwd === "string" && headerCwd !== "") return { cwd: headerCwd, session: record };
      }
    } catch {
    }
  }
  return {
    error: {
      code: "session-unavailable",
      message: `Session ${JSON.stringify(sessionId)} has no readable working directory on this Host`
    }
  };
}
function classifyCwd(cwd) {
  if (typeof cwd !== "string" || cwd === "") return "invalid";
  if (isRemotePath(cwd)) {
    try {
      parseRemotePath(cwd);
      return "remote";
    } catch {
      return "invalid";
    }
  }
  return isAbsolute(cwd) ? "local" : "invalid";
}
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}
async function readGitHistory(deps, request) {
  const { subprocess, sessions, workingDirectory, sessionQuery } = deps ?? {};
  const sessionId = typeof request?.sessionId === "string" ? request.sessionId : "";
  if (!isValidSessionId(sessionId)) {
    return { ok: false, code: "bad-session", message: "session must be a Session id" };
  }
  const limit = normalizeGitHistoryLimit(request?.limit);
  if (limit === void 0) {
    return { ok: false, code: "bad-limit", message: `limit must be a positive integer, at most ${GIT_HISTORY_MAX_LIMIT}` };
  }
  if (subprocess === null || subprocess === void 0 || typeof subprocess.spawn !== "function") {
    return {
      ok: false,
      code: "subprocess-unavailable",
      message: "this Host composes no subprocess service, so git cannot be run"
    };
  }
  const resolved = await resolveSessionCwd({ sessions, workingDirectory, sessionQuery }, sessionId);
  if (resolved.error !== void 0) return { ok: false, ...resolved.error };
  const cwd = resolved.cwd;
  const world = classifyCwd(cwd);
  if (world === "invalid") {
    return {
      ok: false,
      code: "invalid-cwd",
      message: `the Session working directory is not an absolute path: ${JSON.stringify(cwd)}`
    };
  }
  const timeout = AbortSignal.timeout(GIT_HISTORY_TIMEOUT_MS);
  let handle;
  try {
    handle = subprocess.spawn({
      argv: gitLogArgv(limit),
      cwd,
      stdio: {
        stdin: "ignore",
        stdout: { maxBytes: GIT_LOG_MAX_BYTES },
        stderr: { maxBytes: GIT_STDERR_MAX_BYTES }
      },
      graceMs: GIT_HISTORY_TERMINATE_GRACE_MS,
      signal: timeout,
      // The panel needs one language: git's diagnostics are matched by text
      // (see classifyGitFailure), and the SSH host may well be non-English.
      // GIT_CONFIG_COUNT=0 keeps a host-level config from changing the output
      // shape, and the prompt/lock switches keep a read from waiting on or
      // touching the repository.
      env: {
        GIT_CONFIG_COUNT: "0",
        GIT_TERMINAL_PROMPT: "0",
        GIT_OPTIONAL_LOCKS: "0",
        LC_ALL: "C",
        LANGUAGE: "C"
      }
    });
  } catch (error) {
    return { ok: false, code: "spawn-failed", message: messageOf(error), cwd, world };
  }
  let outcome;
  try {
    outcome = await handle.done;
  } catch (error) {
    if (timeout.aborted) {
      return { ok: false, code: "timeout", message: `git log timed out after ${GIT_HISTORY_TIMEOUT_MS} ms`, cwd, world };
    }
    return { ok: false, code: "spawn-failed", message: messageOf(error), cwd, world };
  }
  if (timeout.aborted) {
    return { ok: false, code: "timeout", message: `git log timed out after ${GIT_HISTORY_TIMEOUT_MS} ms`, cwd, world };
  }
  const stdout = collectedText(handle.collected?.stdout);
  const stderr = collectedText(handle.collected?.stderr);
  if (outcome?.exitCode === 0) {
    const parsed = parseGitLog(stdout.text, limit);
    return {
      ok: true,
      cwd,
      world,
      commits: parsed.commits,
      // A lossy stdout means the answer is incomplete even when git itself had
      // more to say, so the strip must say "showing recent commits" too.
      truncated: parsed.truncated || stdout.lossy
    };
  }
  const failure = classifyGitFailure(stderr.text);
  if (failure.kind === "not-repository") {
    return { ok: true, cwd, world, commits: [], truncated: false, notRepository: true };
  }
  if (failure.kind === "no-commits") {
    return { ok: true, cwd, world, commits: [], truncated: false };
  }
  return {
    ok: false,
    code: "git-failed",
    message: `git log failed (exit ${outcome?.exitCode ?? "null"})${failure.message === "" ? "" : `: ${failure.message}`}`,
    cwd,
    world
  };
}
export {
  GIT_HISTORY_DEFAULT_LIMIT,
  GIT_HISTORY_MAX_LIMIT,
  GIT_HISTORY_TERMINATE_GRACE_MS,
  GIT_HISTORY_TIMEOUT_MS,
  GIT_LOG_FIELD_SEPARATOR,
  GIT_LOG_FORMAT,
  GIT_LOG_RECORD_SEPARATOR,
  classifyCwd,
  classifyGitFailure,
  collectedText,
  gitLogArgv,
  isValidSessionId,
  normalizeGitHistoryLimit,
  parseGitLog,
  readGitHistory,
  resolveSessionCwd
};
