/**
 * Pure text updates following OpenAI Codex rust-v0.158.0 NormalizeToLf
 * behavior, ported one-to-one from `@deepseek-ai/dsh-fs-patch/src/apply.ts`
 * (`applyHunks`). The host package cannot be imported at runtime (peers are
 * never installed), so the patch seam carries the same algorithm here: a
 * failed search returns the first unmatched hunk, successful nonempty output
 * ends in LF, and all searches use the original text.
 *
 * Copyright 2025 OpenAI. Apache-2.0 portions and modification notice:
 * this file adapts the matching passes and cursor semantics to the remote
 * filesystem's `FsError` contract.
 *
 * Zero dependencies, zero IO: only string and array work.
 * @module @shiqyka/dsh-ssh-workspace/hunk-apply
 */

/** Unicode whitespace test, matching the host's `\p{White_Space}` class. */
const WHITE_SPACE = /\p{White_Space}/u

/**
 * Trim whitespace at one or both ends of a line.
 * @param {string} value - the line to trim.
 * @param {boolean} leading - also trim the start of the line.
 * @returns {string} the trimmed line.
 */
function trimWhitespace (value, leading) {
  let start = 0
  let end = value.length
  if (leading) {
    while (start < end && WHITE_SPACE.test(value.charAt(start))) start++
  }
  while (end > start && WHITE_SPACE.test(value.charAt(end - 1))) end--
  return value.slice(start, end)
}

/**
 * Fold typographic dashes, quotes and special spaces to ASCII (Codex's
 * punctuation-normalized matching pass).
 * @param {string} value - the line to normalize.
 * @returns {string} the normalized line.
 */
function normalizePunctuation (value) {
  return trimWhitespace(value, true)
    .replace(/[\u2010-\u2015\u2212]/gu, '-')
    .replace(/[\u2018-\u201B]/gu, "'")
    .replace(/[\u201C-\u201F]/gu, '"')
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/gu, ' ')
}

/** Match passes in order: exact, trim end, trim both ends, normalize punctuation. */
const MATCH_PASSES = [
  (value) => value,
  (value) => trimWhitespace(value, false),
  (value) => trimWhitespace(value, true),
  normalizePunctuation,
]

/**
 * Locate `pattern` in `lines` from the cursor, or at the tail for an EOF hunk.
 * NormalizeToLf checks only the tail candidate for EOF, even before the cursor.
 * @param {readonly string[]} lines - the original lines.
 * @param {readonly string[]} pattern - lines to find.
 * @param {number} start - cursor into `lines`.
 * @param {boolean} eof - whether the hunk follows `*** End of File`.
 * @returns {number | undefined} the match index, or undefined.
 */
function seekSequence (lines, pattern, start, eof) {
  if (pattern.length === 0) return start
  if (pattern.length > lines.length) return undefined
  const last = lines.length - pattern.length
  const first = eof ? last : start
  for (const normalize of MATCH_PASSES) {
    const expected = pattern.map(normalize)
    for (let index = first; index <= last; index++) {
      if (expected.every((line, offset) => normalize(lines[index + offset]) === line)) return index
    }
  }
  return undefined
}

/**
 * Find one hunk's old lines, retrying once without a trailing empty sentinel.
 * @param {readonly string[]} original - the original lines.
 * @param {Array<string>} oldLines - the hunk's old lines.
 * @param {Array<string>} newLines - the hunk's new lines (kept in step on retry).
 * @param {number} lineIndex - sequential cursor.
 * @param {boolean} isEndOfFile - whether the hunk follows `*** End of File`.
 * @returns {{ found: number, oldLength: number, newLines: Array<string> } | undefined} the match.
 */
function locateHunk (original, oldLines, newLines, lineIndex, isEndOfFile) {
  let pattern = oldLines
  let replacement = newLines
  let found = seekSequence(original, pattern, lineIndex, isEndOfFile)
  if (found === undefined && pattern.at(-1) === '') {
    pattern = pattern.slice(0, -1)
    if (replacement.at(-1) === '') replacement = replacement.slice(0, -1)
    found = seekSequence(original, pattern, lineIndex, isEndOfFile)
  }
  if (found === undefined) return undefined
  return { found, oldLength: pattern.length, newLines: replacement }
}

/**
 * Apply parsed hunks to LF-normalized text without I/O or input mutation.
 * All searches use the original text; a failed search returns no partial text.
 * Successful nonempty output ends in LF, including initially unterminated text.
 * @param {string} before - text normalized by the caller; CR characters receive no line-ending handling.
 * @param {readonly Array<object>} hunks - ordered hunks from `parsePatch`; EOF searches follow NormalizeToLf tail semantics.
 * @returns {{ ok: true, after: string } | { ok: false, failure: { hunkLineNumber: number, stage: 'context' | 'oldLines', searchStart: number, pattern: string[] } }} new text or the first unmatched hunk.
 */
export function applyPatchHunks (before, hunks) {
  const original = before.split('\n')
  if (original.at(-1) === '') original.pop()
  const replacements = []
  let lineIndex = 0

  for (const hunk of hunks) {
    if (hunk.context !== undefined) {
      const pattern = [hunk.context]
      const found = seekSequence(original, pattern, lineIndex, false)
      if (found === undefined) {
        return { ok: false, failure: { hunkLineNumber: hunk.lineNumber, stage: 'context', searchStart: lineIndex, pattern } }
      }
      lineIndex = found + 1
    }
    if (hunk.oldLines.length === 0) {
      const start = original.at(-1) === '' ? original.length - 1 : original.length
      replacements.push({ start, oldLength: 0, newLines: hunk.newLines })
      continue
    }

    const located = locateHunk(original, hunk.oldLines, hunk.newLines, lineIndex, hunk.isEndOfFile)
    if (located === undefined) {
      return {
        ok: false,
        failure: { hunkLineNumber: hunk.lineNumber, stage: 'oldLines', searchStart: lineIndex, pattern: [...hunk.oldLines] },
      }
    }
    replacements.push({ start: located.found, oldLength: located.oldLength, newLines: located.newLines })
    lineIndex = located.found + located.oldLength
  }

  // Stable ordering also preserves patch order for insertions at the same source index.
  replacements.sort((left, right) => left.start - right.start)
  let lines = original
  for (const replacement of replacements.reverse()) {
    lines = [
      ...lines.slice(0, replacement.start),
      ...replacement.newLines,
      ...lines.slice(replacement.start + replacement.oldLength),
    ]
  }
  if (lines.at(-1) !== '') lines.push('')
  return { ok: true, after: lines.join('\n') }
}
