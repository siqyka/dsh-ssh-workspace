/**
 * The one reading of a transfer's verification fields.
 *
 * A transfer result reports verification in one of two shapes: a flat
 * `{ verified, verification }` pair (one file) or a packed report
 * `{ mode, matches, detail }` (a tree moved as one archive). Every surface
 * that words the outcome has to agree on which category those fields mean,
 * because the browser queue and the agent tool card describe the same result.
 *
 * The browser half cannot import this module (it is a plain bundle with no
 * ESM), so `lib/client/client.js` mirrors the classification in
 * `transferVerificationNote`; `tests/transfer/transfer-copy-smoke.mjs` pins the two
 * readings to the same categories. It lives in its own core file rather than
 * `lib/core/shared.js` because shared.js only hosts single-expression leaves
 * that three or more modules already call, and this rule is a two-branch
 * reading with its own named vocabulary.
 *
 * @module @shiqyka/dsh-ssh-workspace/transfer-verification
 */

/** The category a transfer's verification fields describe. */
const KINDS = Object.freeze({
  verified: 'verified',
  unverified: 'unverified',
  unverifiedNoReason: 'unverified-no-reason',
  skipped: 'skipped',
  none: 'none',
})

/** A non-empty string, or undefined. */
function textOf (value) {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * Classify one transfer result's verification fields.
 *
 * A skip wins over everything: a skipped transfer moved no bytes, so it was
 * never verified even when a producer leaves a stale `verified` beside it.
 *
 * @param {{verified?: boolean, verification?: string, skipped?: boolean, note?: string}} [value] - the result fields.
 * @returns {{kind: 'verified'|'unverified'|'unverified-no-reason'|'skipped'|'none', reason?: string}} the category and its reason, when one was reported.
 */
export function classifyTransferVerification (value) {
  const result = value ?? {}
  if (result.skipped === true) {
    return { kind: KINDS.skipped, reason: textOf(result.note) }
  }
  if (result.verified === true) return { kind: KINDS.verified }
  if (result.verified === false) {
    const reason = textOf(result.verification)
    return reason === undefined
      ? { kind: KINDS.unverifiedNoReason }
      : { kind: KINDS.unverified, reason }
  }
  return { kind: KINDS.none }
}

/**
 * Flatten a producer's verification report into the fields a published result
 * carries: `{ verified: true }`, `{ verified: false, verification: reason }`,
 * or nothing when the producer did not verify.
 *
 * A packed report's `mode` names HOW the comparison was made (`archive`), not
 * why it failed; publishing it as `verification` would make every surface show
 * a mode token as the reason. The reason sentence says what happened instead.
 *
 * @param {object} [result] - a transfer result with `verified` and optionally `verification`.
 * @returns {{verified?: boolean, verification?: string}} the fields to publish.
 */
export function transferVerificationFields (result) {
  const reported = result?.verified
  if (reported === true) return { verified: true }
  if (reported === false) {
    const classified = classifyTransferVerification({ verified: false, verification: result?.verification })
    return classified.kind === KINDS.unverified
      ? { verified: false, verification: classified.reason }
      : { verified: false }
  }
  if (typeof reported === 'object' && reported !== null) {
    if (reported.matches === true) return { verified: true }
    const detail = textOf(reported.detail)
    return {
      verified: false,
      verification: 'packed archive checksum mismatch: the archive bytes do not match what was sent' +
        (detail === undefined ? '' : ` (${detail})`),
    }
  }
  return {}
}
