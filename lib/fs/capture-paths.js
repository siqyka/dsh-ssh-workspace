import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { normalizeRemotePath, parseRemotePath, remoteDirname } from "../core/protocol.js";
function dshHomeSpelling(env = process.env, home = homedir()) {
  const configured = env?.DSH_HOME;
  const raw = typeof configured === "string" && configured.trim() !== "" ? configured : join(home, ".dsh");
  if (typeof raw !== "string" || raw === "" || raw.startsWith("ssh://")) return void 0;
  const expanded = raw === "~" ? home : raw.startsWith("~/") || raw.startsWith("~\\") ? join(home, raw.slice(2)) : raw;
  if (expanded.includes("\\")) return void 0;
  let absolute;
  if (expanded.startsWith("/")) {
    absolute = expanded;
  } else {
    try {
      absolute = resolve(expanded);
    } catch {
      return void 0;
    }
    if (!absolute.startsWith("/")) return void 0;
  }
  try {
    return normalizeRemotePath(absolute);
  } catch {
    return void 0;
  }
}
const PHYSICAL_HOME_CACHE = /* @__PURE__ */ new Map();
function physicalHomeSpelling(lexical) {
  const cached = PHYSICAL_HOME_CACHE.get(lexical);
  if (cached !== void 0) return cached;
  let physical = null;
  try {
    const real = realpathSync(lexical);
    if (typeof real === "string" && real.startsWith("/") && !real.includes("\\")) {
      physical = normalizeRemotePath(real);
    }
  } catch {
    physical = null;
  }
  if (physical !== null) {
    if (PHYSICAL_HOME_CACHE.size >= 32) PHYSICAL_HOME_CACHE.clear();
    PHYSICAL_HOME_CACHE.set(lexical, physical);
  }
  return physical;
}
function protectedHomes() {
  const lexical = dshHomeSpelling();
  if (lexical === void 0) return [];
  const physical = physicalHomeSpelling(lexical);
  if (physical !== null && physical !== lexical) return [lexical, physical];
  return [lexical];
}
function insideHome(candidate, home) {
  if (candidate === home) return true;
  if (home === "/") return candidate.startsWith("/");
  return candidate.startsWith(`${home}/`);
}
function coversHome(candidate, home) {
  if (candidate === home) return true;
  if (home === "/") return false;
  return home.startsWith(`${candidate}/`);
}
const REGISTRY = /* @__PURE__ */ Symbol.for("dsh-ssh-workspace.capture-paths");
const MAX_PREFIXES_PER_ALIAS = 16;
function registry() {
  const existing = globalThis[REGISTRY];
  if (existing !== void 0) return existing;
  const created = { byAlias: /* @__PURE__ */ new Map() };
  globalThis[REGISTRY] = created;
  return created;
}
function looksRemoteAbsolute(candidate) {
  return typeof candidate === "string" && candidate.startsWith("/") && !candidate.includes("\\") && !/^[A-Za-z]:/u.test(candidate);
}
function learnCapturePath(alias, remotePath, generation = 0) {
  if (typeof alias !== "string" || alias === "" || !looksRemoteAbsolute(remotePath)) return;
  let normalized;
  try {
    normalized = normalizeRemotePath(remotePath);
  } catch {
    return;
  }
  const table = registry();
  let entries = table.byAlias.get(alias);
  if (entries === void 0) {
    entries = /* @__PURE__ */ new Map();
    table.byAlias.set(alias, entries);
  }
  const stamp = Number.isInteger(generation) && generation > 0 ? generation : 0;
  const homes = protectedHomes();
  for (const candidate of [normalized, remoteDirname(normalized)]) {
    if (candidate === "/" || candidate === ".") continue;
    if (homes.some((home) => insideHome(candidate, home) || coversHome(candidate, home))) continue;
    const known = entries.get(candidate);
    if (known !== void 0) {
      if (stamp > known.generation) known.generation = stamp;
      continue;
    }
    entries.set(candidate, { generation: stamp, learnedAt: Date.now() });
  }
  while (entries.size > MAX_PREFIXES_PER_ALIAS) {
    const oldest = entries.keys().next();
    if (oldest.done === true) break;
    entries.delete(oldest.value);
  }
}
function captureTargetOf(localPath, options = {}) {
  if (!looksRemoteAbsolute(localPath)) return void 0;
  let normalized;
  try {
    normalized = normalizeRemotePath(localPath);
  } catch {
    return void 0;
  }
  if (protectedHomes().some((home) => insideHome(normalized, home))) return void 0;
  const table = registry();
  const generationOf = typeof options.generationOf === "function" ? options.generationOf : () => 0;
  let best;
  let ambiguous = false;
  for (const [alias, entries] of table.byAlias) {
    for (const [prefix, stamped] of entries) {
      if (normalized !== prefix && !normalized.startsWith(`${prefix}/`)) continue;
      const current = Number(generationOf(alias)) || 0;
      if (stamped.generation > 0 && current > 0 && current !== stamped.generation) {
        entries.delete(prefix);
        continue;
      }
      if (best === void 0) {
        best = { alias, prefix };
        ambiguous = false;
        continue;
      }
      if (prefix.length > best.prefix.length) {
        best = { alias, prefix };
        ambiguous = false;
        continue;
      }
      if (prefix.length === best.prefix.length && alias !== best.alias) ambiguous = true;
    }
  }
  if (best === void 0 || ambiguous) return void 0;
  return { alias: best.alias, remotePath: normalized, prefix: best.prefix };
}
function learnCaptureSpelling(spelling, options = {}) {
  if (typeof spelling !== "string" || spelling === "") return;
  let parts;
  try {
    parts = parseRemotePath(spelling);
  } catch {
    return;
  }
  if (parts === void 0) return;
  const generationOf = typeof options.generationOf === "function" ? options.generationOf : () => 0;
  learnCapturePath(parts.alias, parts.remotePath, Number(generationOf(parts.alias)) || 0);
}
function captureRegistrations() {
  const out = [];
  for (const [alias, entries] of registry().byAlias) {
    let generation = 0;
    for (const stamped of entries.values()) generation = Math.max(generation, stamped.generation);
    out.push({ alias, prefixes: [...entries.keys()], generation });
  }
  return out;
}
function capturePathCount() {
  let total = 0;
  for (const entries of registry().byAlias.values()) total += entries.size;
  return total;
}
function forgetCaptureAlias(alias) {
  registry().byAlias.delete(alias);
}
function resetCapturePaths() {
  registry().byAlias.clear();
}
export {
  capturePathCount,
  captureRegistrations,
  captureTargetOf,
  forgetCaptureAlias,
  learnCapturePath,
  learnCaptureSpelling,
  resetCapturePaths
};
