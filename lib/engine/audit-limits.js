const AUDIT_CAPACITY = 200;
const AUDIT_MIN_CAPACITY = 1;
const AUDIT_MAX_CAPACITY = 2e3;
const AUDIT_DISK_BYTES_DEFAULT = 4 * 1024 * 1024;
const AUDIT_DISK_BYTES_MIN = 256 * 1024;
const AUDIT_DISK_BYTES_MAX = 64 * 1024 * 1024;
const AUDIT_SEGMENTS = 4;
const AUDIT_LINE_MAX_BYTES = 16 * 1024;
const AUDIT_PENDING_MAX = AUDIT_MAX_CAPACITY;
function auditSettingsPatchOf(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "body must be a JSON object" };
  }
  const unknown = Object.keys(body).filter((key) => key !== "retention" && key !== "diskBytes");
  if (unknown.length > 0) return { ok: false, error: `unknown field: ${unknown[0]}` };
  const hasRetention = Object.prototype.hasOwnProperty.call(body, "retention");
  const hasDiskBytes = Object.prototype.hasOwnProperty.call(body, "diskBytes");
  if (!hasRetention && !hasDiskBytes) {
    return { ok: false, error: "at least one of retention or diskBytes is required" };
  }
  const patch = {};
  if (hasRetention) {
    const retention = body.retention;
    if (!Number.isInteger(retention)) return { ok: false, error: "retention must be a whole number" };
    if (retention < AUDIT_MIN_CAPACITY || retention > AUDIT_MAX_CAPACITY) {
      return { ok: false, error: `retention must be between ${AUDIT_MIN_CAPACITY} and ${AUDIT_MAX_CAPACITY}` };
    }
    patch.retention = retention;
  }
  if (hasDiskBytes) {
    const diskBytes = body.diskBytes;
    if (!Number.isInteger(diskBytes)) return { ok: false, error: "diskBytes must be a whole number" };
    if (diskBytes < AUDIT_DISK_BYTES_MIN || diskBytes > AUDIT_DISK_BYTES_MAX) {
      return { ok: false, error: `diskBytes must be between ${AUDIT_DISK_BYTES_MIN} and ${AUDIT_DISK_BYTES_MAX}` };
    }
    patch.diskBytes = diskBytes;
  }
  return { ok: true, patch };
}
function auditRetentionPatchOf(body) {
  if (body !== null && typeof body === "object" && !Array.isArray(body)) {
    const unknown = Object.keys(body).filter((key) => key !== "retention");
    if (unknown.length > 0) return { ok: false, error: `unknown field: ${unknown[0]}` };
  }
  const verdict = auditSettingsPatchOf(body);
  if (!verdict.ok) return verdict;
  if (verdict.patch.retention === void 0) return { ok: false, error: "retention must be a whole number" };
  return { ok: true, retention: verdict.patch.retention };
}
export {
  AUDIT_CAPACITY,
  AUDIT_DISK_BYTES_DEFAULT,
  AUDIT_DISK_BYTES_MAX,
  AUDIT_DISK_BYTES_MIN,
  AUDIT_LINE_MAX_BYTES,
  AUDIT_MAX_CAPACITY,
  AUDIT_MIN_CAPACITY,
  AUDIT_PENDING_MAX,
  AUDIT_SEGMENTS,
  auditRetentionPatchOf,
  auditSettingsPatchOf
};
