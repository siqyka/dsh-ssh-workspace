import { normalizeRemotePath, parseRemotePath } from "../core/protocol.js";
const READ_FENCE_TTL_MS = 1500;
const ROOT_REALPATH_TTL_MS = 3e4;
const READ_FENCE_MAX_ENTRIES = 256;
const ROOT_REALPATH_MAX_ENTRIES = 256;
function trim(cache, maxEntries) {
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next();
    if (oldest.done === true) return;
    cache.delete(oldest.value);
  }
}
function readFenceKey(alias, remotePath, roots) {
  const normalized = normalizeRemotePath(remotePath);
  const candidates = [];
  for (const root of roots ?? []) {
    const parsed = parseRemotePath(root);
    if (parsed === void 0 || parsed.alias !== alias) continue;
    const base = parsed.remotePath;
    if (normalized === base || normalized.startsWith(base === "/" ? "/" : `${base}/`)) candidates.push(base);
  }
  candidates.sort();
  return `${alias}\0${normalized}\0${candidates.join("")}`;
}
async function cachedReadFence(cache, key, run) {
  const now = Date.now();
  const entry = cache.get(key);
  if (entry !== void 0 && (entry.at === 0 || now - entry.at < READ_FENCE_TTL_MS)) return await entry.value;
  if (entry !== void 0) cache.delete(key);
  const value = run();
  const record = { at: 0, value };
  cache.set(key, record);
  trim(cache, READ_FENCE_MAX_ENTRIES);
  try {
    const result = await value;
    if (cache.get(key) === record) record.at = Date.now();
    return result;
  } catch (error) {
    if (cache.get(key) === record) cache.delete(key);
    throw error;
  }
}
async function cachedRootRealpath(cache, alias, candidate, load) {
  const key = `${alias}\0${candidate}`;
  const now = Date.now();
  const entry = cache.get(key);
  if (entry !== void 0 && now - entry.at < ROOT_REALPATH_TTL_MS) return entry.value;
  if (entry !== void 0) cache.delete(key);
  const value = await load();
  if (typeof value === "string" && value !== "") {
    cache.set(key, { at: Date.now(), value });
    trim(cache, ROOT_REALPATH_MAX_ENTRIES);
  }
  return value;
}
function clearAliasReadFenceCaches(readFenceCache, rootCache, alias) {
  const prefix = `${alias}\0`;
  for (const cache of [readFenceCache, rootCache]) {
    if (!(cache instanceof Map)) continue;
    for (const key of [...cache.keys()]) {
      if (key.startsWith(prefix)) cache.delete(key);
    }
  }
}
export {
  READ_FENCE_TTL_MS,
  ROOT_REALPATH_TTL_MS,
  cachedReadFence,
  cachedRootRealpath,
  clearAliasReadFenceCaches,
  readFenceKey
};
