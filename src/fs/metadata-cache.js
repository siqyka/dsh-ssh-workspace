/**
 * Short-TTL metadata cache for the remote filesystem read path.
 *
 * `stat` and `lstat` share one entry only when `lstat` has already shown the
 * final component is not a symbolic link. `stat` follows links while `lstat`
 * does not, so sharing in the other direction could turn a link into the thing
 * it points at and weaken every fence that relies on `lstat`.
 *
 * @module @shiqyka/dsh-ssh-workspace/fs/metadata-cache
 */

import { normalizeRemotePath } from '../core/protocol.js'

/** TTL of the read-path metadata cache; below the watch poll interval. */
export const METADATA_TTL_MS = 1500

/** Cap on cached metadata entries; the oldest entry is evicted beyond it. */
export const METADATA_MAX_ENTRIES = 1024

const KINDS = ['stat', 'lstat', 'readdir']

/** Cache key for one metadata kind and normalized remote path. */
export function metadataKey (alias, kind, remotePath) {
  return `${alias}\u0000${kind}\u0000${normalizeRemotePath(remotePath)}`
}

function isSymbolicLink (stats) {
  return typeof stats?.isSymbolicLink === 'function' && stats.isSymbolicLink() === true
}

function trim (cache, maxEntries) {
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next()
    if (oldest.done === true) return
    cache.delete(oldest.value)
  }
}

/**
 * Serve one metadata read through the short-TTL cache; only read paths use it
 * and failures are never cached. A successful `lstat` of a non-symlink also
 * answers the matching `stat` without another round trip.
 * @template T
 * @param {Map<string, {at: number, value: Promise<T>}>} cache
 * @param {string} alias
 * @param {'stat'|'lstat'|'readdir'} kind
 * @param {string} remotePath
 * @param {() => Promise<T>} load
 * @returns {Promise<T>}
 */
export async function readCachedMetadata (cache, alias, kind, remotePath, load) {
  const normalized = normalizeRemotePath(remotePath)
  const key = metadataKey(alias, kind, normalized)
  const now = Date.now()
  const entry = cache.get(key)
  if (entry !== undefined && now - entry.at < METADATA_TTL_MS) return await entry.value
  if (entry !== undefined) cache.delete(key)

  if (kind === 'stat') {
    const lstatEntry = cache.get(metadataKey(alias, 'lstat', normalized))
    if (lstatEntry !== undefined && Date.now() - lstatEntry.at < METADATA_TTL_MS) {
      let stats
      try {
        stats = await lstatEntry.value
      } catch {
        // A failed lstat says nothing about stat; fall through to a live stat.
        stats = undefined
      }
      if (stats !== undefined && (stats === null || !isSymbolicLink(stats))) {
        cache.set(key, lstatEntry)
        return stats
      }
    }
  }

  // Cache the in-flight PROMISE so concurrent callers share one round trip.
  const value = load()
  const record = { at: Date.now(), value }
  cache.set(key, record)
  if (kind === 'lstat') {
    // Propagate a non-symlink result to the stat key; symlinks and failures
    // stay on their own keys so the two lookups cannot contaminate each other.
    value.then((stats) => {
      if (stats === null || stats === undefined || isSymbolicLink(stats)) return
      const statKey = metadataKey(alias, 'stat', normalized)
      const existing = cache.get(statKey)
      if (existing === undefined || Date.now() - existing.at >= METADATA_TTL_MS) cache.set(statKey, record)
      trim(cache, METADATA_MAX_ENTRIES)
    }, () => { /* the consumer of `value` reports the failure; propagation is best effort */ })
  }
  trim(cache, METADATA_MAX_ENTRIES)
  try {
    return await value
  } catch (error) {
    // Never cache a rejection: later readers must retry the live path.
    if (cache.get(key)?.value === value) cache.delete(key)
    throw error
  }
}

/** Drop every cached kind for one path. */
export function dropMetadataCache (cache, alias, remotePath) {
  for (const kind of KINDS) cache.delete(metadataKey(alias, kind, remotePath))
}

/** Drop every cached entry of one host (mount/unmount). */
export function clearAliasMetadataCache (cache, alias) {
  const prefix = `${alias}\u0000`
  for (const key of [...cache.keys()]) {
    if (key.startsWith(prefix)) cache.delete(key)
  }
}
