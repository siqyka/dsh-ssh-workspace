const KINDS = Object.freeze({
  verified: "verified",
  unverified: "unverified",
  unverifiedNoReason: "unverified-no-reason",
  skipped: "skipped",
  none: "none"
});
function textOf(value) {
  return typeof value === "string" && value !== "" ? value : void 0;
}
function classifyTransferVerification(value) {
  const result = value ?? {};
  if (result.skipped === true) {
    return { kind: KINDS.skipped, reason: textOf(result.note) };
  }
  if (result.verified === true) return { kind: KINDS.verified };
  if (result.verified === false) {
    const reason = textOf(result.verification);
    return reason === void 0 ? { kind: KINDS.unverifiedNoReason } : { kind: KINDS.unverified, reason };
  }
  return { kind: KINDS.none };
}
function transferVerificationFields(result) {
  const reported = result?.verified;
  if (reported === true) return { verified: true };
  if (reported === false) {
    const classified = classifyTransferVerification({ verified: false, verification: result?.verification });
    return classified.kind === KINDS.unverified ? { verified: false, verification: classified.reason } : { verified: false };
  }
  if (typeof reported === "object" && reported !== null) {
    if (reported.matches === true) return { verified: true };
    const detail = textOf(reported.detail);
    return {
      verified: false,
      verification: "packed archive checksum mismatch: the archive bytes do not match what was sent" + (detail === void 0 ? "" : ` (${detail})`)
    };
  }
  return {};
}
export {
  classifyTransferVerification,
  transferVerificationFields
};
