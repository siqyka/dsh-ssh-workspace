import { normalizeRemotePath } from "../core/protocol.js";
const METADATA_TTL_MS = 1500;
const METADATA_MAX_ENTRIES = 1024;
const KINDS = ["stat", "lstat", "readdir"];
function metadataKey(alias, kind, remotePath) {
  return `${alias}\0${kind}\0${normalizeRemotePath(remotePath)}`;
}
function isSymbolicLink(stats) {
  return typeof stats?.isSymbolicLink === "function" && stats.isSymbolicLink() === true;
}
function trim(cache, maxEntries) {
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next();
    if (oldest.done === true) return;
    cache.delete(oldest.value);
  }
}
async function readCachedMetadata(cache, alias, kind, remotePath, load) {
  const normalized = normalizeRemotePath(remotePath);
  const key = metadataKey(alias, kind, normalized);
  const now = Date.now();
  const entry = cache.get(key);
  if (entry !== void 0 && now - entry.at < METADATA_TTL_MS) return await entry.value;
  if (entry !== void 0) cache.delete(key);
  if (kind === "stat") {
    const lstatEntry = cache.get(metadataKey(alias, "lstat", normalized));
    if (lstatEntry !== void 0 && Date.now() - lstatEntry.at < METADATA_TTL_MS) {
      let stats;
      try {
        stats = await lstatEntry.value;
      } catch {
        stats = void 0;
      }
      if (stats !== void 0 && (stats === null || !isSymbolicLink(stats))) {
        cache.set(key, lstatEntry);
        return stats;
      }
    }
  }
  const value = load();
  const record = { at: Date.now(), value };
  cache.set(key, record);
  if (kind === "lstat") {
    value.then((stats) => {
      if (stats === null || stats === void 0 || isSymbolicLink(stats)) return;
      const statKey = metadataKey(alias, "stat", normalized);
      const existing = cache.get(statKey);
      if (existing === void 0 || Date.now() - existing.at >= METADATA_TTL_MS) cache.set(statKey, record);
      trim(cache, METADATA_MAX_ENTRIES);
    }, () => {
    });
  }
  trim(cache, METADATA_MAX_ENTRIES);
  try {
    return await value;
  } catch (error) {
    if (cache.get(key)?.value === value) cache.delete(key);
    throw error;
  }
}
function dropMetadataCache(cache, alias, remotePath) {
  for (const kind of KINDS) cache.delete(metadataKey(alias, kind, remotePath));
}
function clearAliasMetadataCache(cache, alias) {
  const prefix = `${alias}\0`;
  for (const key of [...cache.keys()]) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
}
export {
  METADATA_MAX_ENTRIES,
  METADATA_TTL_MS,
  clearAliasMetadataCache,
  dropMetadataCache,
  metadataKey,
  readCachedMetadata
};
