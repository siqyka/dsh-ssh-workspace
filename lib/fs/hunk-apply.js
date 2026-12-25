const WHITE_SPACE = new RegExp("\\p{White_Space}", "u");
function trimWhitespace(value, leading) {
  let start = 0;
  let end = value.length;
  if (leading) {
    while (start < end && WHITE_SPACE.test(value.charAt(start))) start++;
  }
  while (end > start && WHITE_SPACE.test(value.charAt(end - 1))) end--;
  return value.slice(start, end);
}
function normalizePunctuation(value) {
  return trimWhitespace(value, true).replace(/[\u2010-\u2015\u2212]/gu, "-").replace(/[\u2018-\u201B]/gu, "'").replace(/[\u201C-\u201F]/gu, '"').replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/gu, " ");
}
const MATCH_PASSES = [
  (value) => value,
  (value) => trimWhitespace(value, false),
  (value) => trimWhitespace(value, true),
  normalizePunctuation
];
function seekSequence(lines, pattern, start, eof) {
  if (pattern.length === 0) return start;
  if (pattern.length > lines.length) return void 0;
  const last = lines.length - pattern.length;
  const first = eof ? last : start;
  for (const normalize of MATCH_PASSES) {
    const expected = pattern.map(normalize);
    for (let index = first; index <= last; index++) {
      if (expected.every((line, offset) => normalize(lines[index + offset]) === line)) return index;
    }
  }
  return void 0;
}
function locateHunk(original, oldLines, newLines, lineIndex, isEndOfFile) {
  let pattern = oldLines;
  let replacement = newLines;
  let found = seekSequence(original, pattern, lineIndex, isEndOfFile);
  if (found === void 0 && pattern.at(-1) === "") {
    pattern = pattern.slice(0, -1);
    if (replacement.at(-1) === "") replacement = replacement.slice(0, -1);
    found = seekSequence(original, pattern, lineIndex, isEndOfFile);
  }
  if (found === void 0) return void 0;
  return { found, oldLength: pattern.length, newLines: replacement };
}
function applyPatchHunks(before, hunks) {
  const original = before.split("\n");
  if (original.at(-1) === "") original.pop();
  const replacements = [];
  let lineIndex = 0;
  for (const hunk of hunks) {
    if (hunk.context !== void 0) {
      const pattern = [hunk.context];
      const found = seekSequence(original, pattern, lineIndex, false);
      if (found === void 0) {
        return { ok: false, failure: { hunkLineNumber: hunk.lineNumber, stage: "context", searchStart: lineIndex, pattern } };
      }
      lineIndex = found + 1;
    }
    if (hunk.oldLines.length === 0) {
      const start = original.at(-1) === "" ? original.length - 1 : original.length;
      replacements.push({ start, oldLength: 0, newLines: hunk.newLines });
      continue;
    }
    const located = locateHunk(original, hunk.oldLines, hunk.newLines, lineIndex, hunk.isEndOfFile);
    if (located === void 0) {
      return {
        ok: false,
        failure: { hunkLineNumber: hunk.lineNumber, stage: "oldLines", searchStart: lineIndex, pattern: [...hunk.oldLines] }
      };
    }
    replacements.push({ start: located.found, oldLength: located.oldLength, newLines: located.newLines });
    lineIndex = located.found + located.oldLength;
  }
  replacements.sort((left, right) => left.start - right.start);
  let lines = original;
  for (const replacement of replacements.reverse()) {
    lines = [
      ...lines.slice(0, replacement.start),
      ...replacement.newLines,
      ...lines.slice(replacement.start + replacement.oldLength)
    ];
  }
  if (lines.at(-1) !== "") lines.push("");
  return { ok: true, after: lines.join("\n") };
}
export {
  applyPatchHunks
};
