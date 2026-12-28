/**
 * Short-lived caches for the remote read fence.
 *
 * The realpath a read fence proves and the root spellings it compares against
 * change only when the filesystem is mutated. Keeping successful results for a
 * short window removes repeated serial SFTP round trips while leaving every
 * denial path live and uncached. Entries are dropped by `invalidateRemote` and
 * by mount changes so a write can never be hidden behind a previous proof.
 *
 * @module @shiqyka/dsh-ssh-workspace/fs/read-fence-cache
 */

import { normalizeRemotePath, parseRemotePath } from '../core/protocol.js'

/** TTL of one read-fence proof; matches the metadata cache window. */
export const READ_FENCE_TTL_MS = 1500

/** TTL of a resolved mounted-root realpath; roots change only on mount edits. */
export const ROOT_REALPATH_TTL_MS = 30000

const READ_FENCE_MAX_ENTRIES = 256
const ROOT_REALPATH_MAX_ENTRIES = 256

function trim (cache, maxEntries) {
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next()
    if (oldest.done === true) return
    cache.delete(oldest.value)
  }
}

/**
 * Cache key for one read-fence proof: host, normalized target and the sorted
 * candidate-root fingerprint. The fingerprint includes only same-alias roots
 * that lexically cover the target, matching `assertFencedRealpath`.
 */
export function readFenceKey (alias, remotePath, roots) {
  const normalized = normalizeRemotePath(remotePath)
  const candidates = []
  for (const root of roots ?? []) {
    const parsed = parseRemotePath(root)
    if (parsed === undefined || parsed.alias !== alias) continue
    const base = parsed.remotePath
    if (normalized === base || normalized.startsWith(base === '/' ? '/' : `${base}/`)) candidates.push(base)
  }
  candidates.sort()
  return `${alias}\u0000${normalized}\u0000${candidates.join('\u0001')}`
}

/**
 * Single-flight wrapper with a short success TTL. The in-flight promise is
 * shared by concurrent callers; failures are never cached.
 * @template T
 */
export async function cachedReadFence (cache, key, run) {
  const now = Date.now()
  const entry = cache.get(key)
  if (entry !== undefined && (entry.at === 0 || now - entry.at < READ_FENCE_TTL_MS)) return await entry.value
  if (entry !== undefined) cache.delete(key)
  const value = run()
  const record = { at: 0, value }
  cache.set(key, record)
  trim(cache, READ_FENCE_MAX_ENTRIES)
  try {
    const result = await value
    if (cache.get(key) === record) record.at = Date.now()
    return result
  } catch (error) {
    if (cache.get(key) === record) cache.delete(key)
    throw error
  }
}

/**
 * Resolve one mounted root with a short TTL, caching only successful answers.
 * @returns {Promise<string | null>}
 */
export async function cachedRootRealpath (cache, alias, candidate, load) {
  const key = `${alias}\u0000${candidate}`
  const now = Date.now()
  const entry = cache.get(key)
  if (entry !== undefined && now - entry.at < ROOT_REALPATH_TTL_MS) return entry.value
  if (entry !== undefined) cache.delete(key)
  const value = await load()
  if (typeof value === 'string' && value !== '') {
    cache.set(key, { at: Date.now(), value })
    trim(cache, ROOT_REALPATH_MAX_ENTRIES)
  }
  return value
}

/** Drop both fence caches for one host (mount changes and every remote mutation). */
export function clearAliasReadFenceCaches (readFenceCache, rootCache, alias) {
  const prefix = `${alias}\u0000`
  for (const cache of [readFenceCache, rootCache]) {
    if (!(cache instanceof Map)) continue
    for (const key of [...cache.keys()]) {
      if (key.startsWith(prefix)) cache.delete(key)
    }
  }
}
