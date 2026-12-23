import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { shellQuote } from "../core/shared.js";
const REMOTE_HASHERS = Object.freeze([
  { name: "sha256sum", command: "sha256sum" },
  { name: "shasum", command: "shasum -a 256" },
  { name: "openssl", command: "openssl dgst -sha256 -r" }
]);
function digestOfHasherOutput(stdout) {
  const text = String(stdout ?? "").trim();
  if (text === "") return void 0;
  const first = text.split(/\s+/u)[0];
  return /^[0-9a-f]{64}$/iu.test(first) ? first.toLowerCase() : void 0;
}
async function hashLocalFile(filePath, signal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath, { highWaterMark: 256 * 1024 })) {
    signal?.throwIfAborted?.();
    hash.update(chunk);
  }
  return hash.digest("hex");
}
async function findRemoteHasher(engine, alias, signal) {
  const script = REMOTE_HASHERS.map((entry) => `command -v ${entry.command.split(" ")[0]} >/dev/null 2>&1 && printf 'dsh-hash:%s\\n' ${shellQuote(entry.name)}`).join("; ");
  const outcome = await engine.exec(alias, `set +e; ${script}`, {
    timeoutMs: 15e3,
    replay: "safe",
    signal,
    channel: "exec",
    origin: "transfer"
  });
  if (outcome?.success !== true) return void 0;
  const reported = new Set((outcome.stdout ?? "").split("\n").map((line) => line.trim()).filter((line) => line.startsWith("dsh-hash:")).map((line) => line.slice("dsh-hash:".length)));
  return REMOTE_HASHERS.find((entry) => reported.has(entry.name));
}
async function hashRemoteFile(engine, alias, remotePath, hasher, signal) {
  const outcome = await engine.exec(alias, `${hasher.command} ${shellQuote(remotePath)}`, {
    timeoutMs: 3e5,
    replay: "safe",
    signal,
    channel: "exec",
    origin: "transfer"
  });
  if (outcome?.success !== true) return void 0;
  return digestOfHasherOutput(outcome.stdout);
}
function compareDigests(expected, actual) {
  if (typeof expected !== "string" || expected === "") {
    return { ok: false, reason: "the source could not be hashed, so there is nothing to compare against" };
  }
  if (typeof actual !== "string" || actual === "") {
    return { ok: false, reason: "the destination could not be hashed, so the copy is unverified" };
  }
  if (expected.toLowerCase() !== actual.toLowerCase()) {
    return { ok: false, reason: `checksum mismatch: source ${expected}, destination ${actual}` };
  }
  return { ok: true };
}
function sidesOfTransfer(direction, { source, target }) {
  if (direction === "upload") return { localSide: source, remoteSide: target };
  if (direction === "download") return { localSide: target, remoteSide: source };
  throw new Error(`unknown transfer direction: ${String(direction)}`);
}
function sourceIdentity(stats) {
  const size = Number.isFinite(stats?.size) ? stats.size : -1;
  const seconds = Number.isFinite(stats?.mtimeMs) ? Math.floor(stats.mtimeMs / 1e3) : -1;
  return `${size}:${seconds}`;
}
function resumableStagingName(target) {
  return `${String(target).replace(/\/+$/u, "")}.dsh-up-partial`;
}
function resumeSidecarName(target) {
  return `${resumableStagingName(target)}.json`;
}
function resumeDigestChanged(recordedSha256, currentSha256) {
  if (typeof recordedSha256 !== "string" || recordedSha256 === "") return void 0;
  if (typeof currentSha256 !== "string" || currentSha256 === "") return void 0;
  return recordedSha256.toLowerCase() !== currentSha256.toLowerCase();
}
function planResume(options) {
  const partial = Number.isFinite(options.partialBytes) ? options.partialBytes : 0;
  const total = Number.isFinite(options.totalBytes) ? options.totalBytes : 0;
  if (partial <= 0) return { resume: false, offset: 0, reason: "nothing staged yet" };
  if (partial > total) {
    return { resume: false, offset: 0, reason: "the staged file is larger than the source, so it is not a prefix of it" };
  }
  const digestChanged = resumeDigestChanged(options.recordedSha256, options.currentSha256);
  if (digestChanged === true) {
    return { resume: false, offset: 0, reason: "the source content changed (sha256 mismatch) even though size and mtime read the same" };
  }
  if (digestChanged === void 0) {
    if (typeof options.recordedIdentity !== "string" || options.recordedIdentity === "") {
      return { resume: false, offset: 0, reason: "there is no record of which source the staged bytes came from" };
    }
    if (options.recordedIdentity !== options.currentIdentity) {
      return { resume: false, offset: 0, reason: "the source changed since the staged bytes were written" };
    }
  }
  if (partial === total) {
    return { resume: true, offset: partial, reason: "the staged file is already the full size; only publishing remains" };
  }
  return { resume: true, offset: partial, reason: "the staged bytes are a prefix of the same source" };
}
function resumeRecord(options) {
  return {
    version: 1,
    identity: String(options.identity),
    totalBytes: Number.isFinite(options.totalBytes) ? options.totalBytes : 0,
    ...typeof options.source === "string" ? { source: options.source } : {},
    ...typeof options.sha256 === "string" && options.sha256 !== "" ? { sha256: options.sha256 } : {},
    at: Date.now()
  };
}
function parseResumeRecord(text) {
  if (text === null || text === void 0) return void 0;
  let value;
  try {
    value = JSON.parse(typeof text === "string" ? text : String(text));
  } catch {
    return void 0;
  }
  if (value === null || typeof value !== "object") return void 0;
  if (value.version !== 1) return void 0;
  if (typeof value.identity !== "string" || value.identity === "") return void 0;
  return {
    identity: value.identity,
    totalBytes: Number.isFinite(value.totalBytes) ? value.totalBytes : 0,
    ...typeof value.sha256 === "string" && value.sha256 !== "" ? { sha256: value.sha256 } : {}
  };
}
const CONFLICT_POLICIES = Object.freeze(["overwrite", "skip", "rename", "refuse"]);
const DEFAULT_CONFLICT_POLICY = "overwrite";
function normalizeConflictPolicy(value) {
  const text = String(value ?? "").trim().toLowerCase();
  return CONFLICT_POLICIES.includes(text) ? text : DEFAULT_CONFLICT_POLICY;
}
async function decideConflict(options) {
  const policy = normalizeConflictPolicy(options.policy);
  if (options.exists !== true) return { action: "proceed" };
  if (policy === "skip") {
    return {
      action: "skip",
      note: `the destination already exists and the conflict policy is "skip": ${options.destination ?? ""}`.trim()
    };
  }
  if (policy === "refuse") {
    return {
      action: "refuse",
      note: `the destination already exists and the conflict policy is "refuse": ${options.destination ?? ""}`.trim()
    };
  }
  if (policy === "rename") {
    const free = await freeName(options.destination ?? "", options.existsAt);
    return {
      action: "proceed",
      path: free,
      note: `the destination already existed, so this copy was written to ${free}`
    };
  }
  return { action: "proceed" };
}
async function freeName(destination, existsAt) {
  const target = String(destination ?? "");
  if (typeof existsAt !== "function") {
    const dot2 = target.lastIndexOf(".");
    const stamp = Date.now().toString(36);
    return dot2 > target.lastIndexOf("/") && dot2 > target.lastIndexOf("\\") ? `${target.slice(0, dot2)}.${stamp}${target.slice(dot2)}` : `${target}.${stamp}`;
  }
  const dot = target.lastIndexOf(".");
  const slash = Math.max(target.lastIndexOf("/"), target.lastIndexOf("\\"));
  const stem = dot > slash + 1 ? target.slice(0, dot) : target;
  const suffix = dot > slash + 1 ? target.slice(dot) : "";
  for (let index = 1; index <= 1e3; index += 1) {
    const candidate = `${stem}.${index}${suffix}`;
    if (await existsAt(candidate) !== true) return candidate;
  }
  return `${stem}.${Date.now().toString(36)}${suffix}`;
}
function compileRule(rule) {
  const source = String(rule ?? "").trim();
  let body = source;
  let include = false;
  if (body.startsWith("!")) {
    include = true;
    body = body.slice(1);
  }
  const dirOnly = body.endsWith("/");
  if (dirOnly) body = body.replace(/\/+$/u, "");
  body = body.replace(/^\.\//u, "").replace(/^\/+/u, "");
  const anchored = body.includes("/");
  const pattern = globToRegExp(body);
  return {
    include,
    source,
    test(path, isDir) {
      if (dirOnly && !isDir) return false;
      const clean = String(path ?? "").replace(/^\/+/u, "").replace(/\/+$/u, "");
      if (anchored) {
        if (pattern.test(clean)) return true;
        let cut = clean.lastIndexOf("/");
        while (cut > 0) {
          if (pattern.test(clean.slice(0, cut))) return true;
          cut = clean.lastIndexOf("/", cut - 1);
        }
        return false;
      }
      for (const segment of clean.split("/")) {
        if (pattern.test(segment)) return true;
      }
      return false;
    }
  };
}
function globToRegExp(glob) {
  let out = "";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === "*") {
      if (glob[index + 1] === "*") {
        if (glob[index + 2] === "/") {
          out += "(?:.*/)?";
          index += 2;
        } else {
          out += ".*";
          index += 1;
        }
      } else {
        out += "[^/]*";
      }
      continue;
    }
    out += char.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  }
  return new RegExp(`^${out}$`, "u");
}
function treeFilter(rules) {
  const list = (Array.isArray(rules) ? rules : rules === void 0 || rules === null ? [] : [rules]).map((rule) => String(rule ?? "").trim()).filter((rule) => rule !== "" && rule !== "!");
  const compiled = list.map(compileRule);
  return {
    rules: list,
    /**
     * Should this relative path be skipped?
     *
     * @param {string} path - path relative to the transfer root, `/`-separated.
     * @param {boolean} [isDir] - whether it is a directory.
     * @returns {boolean} true when the path is excluded.
     */
    excluded(path, isDir = false) {
      if (compiled.length === 0) return false;
      let verdict;
      for (const rule of compiled) {
        if (rule.test(path, isDir)) verdict = !rule.include;
      }
      return verdict === true;
    }
  };
}
function relativeForRule(root, absolute) {
  const from = String(root).replace(/\\/gu, "/").replace(/\/+$/u, "");
  const to = String(absolute).replace(/\\/gu, "/");
  if (to === from) return "";
  if (!to.startsWith(`${from}/`)) return to.replace(/^\/+/u, "");
  return to.slice(from.length + 1);
}
const MAX_NAME_LENGTH = 255;
function mutationNameRefusal(newName) {
  if (typeof newName !== "string") return "a new name is required";
  if (newName === "") return "the new name cannot be empty";
  if (newName.trim() === "") return "the new name cannot be only whitespace";
  if (newName === "." || newName === "..") return 'the new name cannot be "." or ".."';
  if (newName.includes("/") || newName.includes("\\")) return "the new name must be a single path segment";
  if (newName.includes("\0")) return "the new name cannot contain a NUL byte";
  if (newName.length > MAX_NAME_LENGTH) return `the new name cannot be longer than ${MAX_NAME_LENGTH} characters`;
  return void 0;
}
function isWithinLocalRoot(root, target) {
  if (typeof root !== "string" || typeof target !== "string") return false;
  const base = resolve(root);
  const candidate = resolve(target);
  const rel = relative(base, candidate);
  if (rel === "") return true;
  if (isAbsolute(rel)) return false;
  const first = rel.split(sep)[0];
  return first !== "..";
}
function rootMutationRefusal(root, target) {
  const base = resolve(root);
  const candidate = resolve(target);
  if (candidate === base) return "the workspace root itself cannot be renamed or deleted";
  return void 0;
}
function deletionSummary(count, hasDirectory) {
  const n = Number.isInteger(count) && count > 0 ? count : 0;
  const items = `${n} item${n === 1 ? "" : "s"}`;
  return hasDirectory ? `Delete ${items}? Directories are removed with everything inside them, including subdirectories. This cannot be undone.` : `Delete ${items}? This cannot be undone.`;
}
function renameTargetPath(parent, newName) {
  return join(parent, newName);
}
export {
  CONFLICT_POLICIES,
  DEFAULT_CONFLICT_POLICY,
  MAX_NAME_LENGTH,
  REMOTE_HASHERS,
  compareDigests,
  decideConflict,
  deletionSummary,
  digestOfHasherOutput,
  findRemoteHasher,
  freeName,
  globToRegExp,
  hashLocalFile,
  hashRemoteFile,
  isWithinLocalRoot,
  mutationNameRefusal,
  normalizeConflictPolicy,
  parseResumeRecord,
  planResume,
  relativeForRule,
  renameTargetPath,
  resumableStagingName,
  resumeDigestChanged,
  resumeRecord,
  resumeSidecarName,
  rootMutationRefusal,
  sidesOfTransfer,
  sourceIdentity,
  treeFilter
};
