/**
 * The bounds shared by the command audit, the store, and the panel — one
 * module so the ring, store and panel cannot disagree and so the store does
 * not import the engine (a cycle).
 */

/** Entries kept by default. Enough for a session's work, small enough to export. */
export const AUDIT_CAPACITY = 200

/** Smallest retention a user may choose. */
export const AUDIT_MIN_CAPACITY = 1

/** Largest retention a user may choose; the on-disk cap holds regardless. */
export const AUDIT_MAX_CAPACITY = 2000

/** Disk budget for the command log, in bytes. */
export const AUDIT_DISK_BYTES_DEFAULT = 4 * 1024 * 1024

/** Smallest disk budget a user may choose. */
export const AUDIT_DISK_BYTES_MIN = 256 * 1024

/** Largest disk budget a user may choose. */
export const AUDIT_DISK_BYTES_MAX = 64 * 1024 * 1024

/** Fixed number of JSONL segments: one active segment plus three rotated ones. */
export const AUDIT_SEGMENTS = 4

/** Largest single JSONL line accepted; normal rows are well below this. */
export const AUDIT_LINE_MAX_BYTES = 16 * 1024

/** Pending writes kept in memory before the oldest is dropped. */
export const AUDIT_PENDING_MAX = AUDIT_MAX_CAPACITY

/**
 * Validate one `{ retention?, diskBytes? }` body from the panel. Unknown keys
 * are refused rather than ignored, so a stale or hand-written client cannot
 * rewrite a value the user did not choose.
 *
 * @param {unknown} body - the parsed JSON body.
 * @returns {{ok: true, patch: {retention?: number, diskBytes?: number}} | {ok: false, error: string}}
 */
export function auditSettingsPatchOf (body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'body must be a JSON object' }
  }
  const unknown = Object.keys(body).filter(key => key !== 'retention' && key !== 'diskBytes')
  if (unknown.length > 0) return { ok: false, error: `unknown field: ${unknown[0]}` }
  const hasRetention = Object.prototype.hasOwnProperty.call(body, 'retention')
  const hasDiskBytes = Object.prototype.hasOwnProperty.call(body, 'diskBytes')
  if (!hasRetention && !hasDiskBytes) {
    return { ok: false, error: 'at least one of retention or diskBytes is required' }
  }
  const patch = {}
  if (hasRetention) {
    const retention = body.retention
    if (!Number.isInteger(retention)) return { ok: false, error: 'retention must be a whole number' }
    if (retention < AUDIT_MIN_CAPACITY || retention > AUDIT_MAX_CAPACITY) {
      return { ok: false, error: `retention must be between ${AUDIT_MIN_CAPACITY} and ${AUDIT_MAX_CAPACITY}` }
    }
    patch.retention = retention
  }
  if (hasDiskBytes) {
    const diskBytes = body.diskBytes
    if (!Number.isInteger(diskBytes)) return { ok: false, error: 'diskBytes must be a whole number' }
    if (diskBytes < AUDIT_DISK_BYTES_MIN || diskBytes > AUDIT_DISK_BYTES_MAX) {
      return { ok: false, error: `diskBytes must be between ${AUDIT_DISK_BYTES_MIN} and ${AUDIT_DISK_BYTES_MAX}` }
    }
    patch.diskBytes = diskBytes
  }
  return { ok: true, patch }
}

/**
 * Validate one legacy `{ retention }` body; accepts only a retention and
 * refuses every other key.
 *
 * @param {unknown} body - the parsed JSON body.
 * @returns {{ok: true, retention: number} | {ok: false, error: string}}
 */
export function auditRetentionPatchOf (body) {
  if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
    const unknown = Object.keys(body).filter(key => key !== 'retention')
    if (unknown.length > 0) return { ok: false, error: `unknown field: ${unknown[0]}` }
  }
  const verdict = auditSettingsPatchOf(body)
  if (!verdict.ok) return verdict
  if (verdict.patch.retention === undefined) return { ok: false, error: 'retention must be a whole number' }
  return { ok: true, retention: verdict.patch.retention }
}
