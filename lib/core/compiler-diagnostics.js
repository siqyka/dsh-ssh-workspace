const ANSI_RE = /\x1b\[[0-9;]*m/gu;
const TSC_PRETTY_RE = /^(.+)\((-?\d+),(-?\d+)\):\s*(error|warning|note|info)\s+(TS\d+):\s+(.+)$/u;
const TSC_PLAIN_RE = /^(.+):(-?\d+):(-?\d+)\s+-\s+(error|warning|note|info)\s+(TS\d+):\s+(.+)$/u;
const GCC_COL_RE = /^(.+):(-?\d+):(-?\d+):\s*(fatal error|error|warning|note|info|remark):\s+(.+)$/u;
const GCC_LINE_RE = /^(.+):(-?\d+):\s*(fatal error|error|warning|note|info|remark):\s+(.+)$/u;
const GCC_CODE_RE = /\[(-W[^\]\s]+)\]\s*$/u;
const DEFAULT_MAX_DIAGNOSTICS = 200;
const MAX_DIAGNOSTICS_CEILING = 1e3;
const DEFAULT_MAX_MESSAGE_CHARS = 240;
const MAX_MESSAGE_CHARS_CEILING = 1e4;
const DEFAULT_MAX_INPUT_LINES = 2e4;
const MAX_INPUT_LINES_CEILING = 1e6;
const UNPARSED_LIMIT = 20;
const UNPARSED_TEXT_CHARS = 240;
function redactDiagnosticMessage(message) {
  let text = String(message ?? "");
  text = text.replace(
    /([A-Za-z0-9_-]*(?:password|passwd|passphrase|secret|token|api[_-]?key))(\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s;|&]+)/giu,
    (_match, name, separator) => `${name}${separator}<redacted>`
  );
  text = text.replace(
    /(--?(?:password|passwd|passphrase|token|api-key|apikey)[=\s])(?:"[^"]*"|'[^']*'|[^\s;|&]+)/giu,
    (_match, flag) => `${flag}<redacted>`
  );
  text = text.replace(
    /(authorization\s*:\s*)(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]+/giu,
    (_match, header) => `${header}<redacted>`
  );
  text = text.replace(
    /(authorization\s*:\s*)(?:"[^"]*"|'[^']*'|[^\s;|&]+)/giu,
    (_match, header) => `${header}<redacted>`
  );
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gu, "Bearer <redacted>");
  text = text.replace(
    /([?&](?:token|access_token|api_key|apikey|key|signature|sig)=)[^&\s]+/giu,
    (_match, prefix) => `${prefix}<redacted>`
  );
  return text;
}
function clampInteger(value, fallback, min, max) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}
function normalizeOptions(options) {
  const source = options !== null && typeof options === "object" ? options : {};
  return {
    maxDiagnostics: clampInteger(source.maxDiagnostics, DEFAULT_MAX_DIAGNOSTICS, 1, MAX_DIAGNOSTICS_CEILING),
    maxMessageChars: clampInteger(source.maxMessageChars, DEFAULT_MAX_MESSAGE_CHARS, 1, MAX_MESSAGE_CHARS_CEILING),
    maxInputLines: clampInteger(source.maxInputLines, DEFAULT_MAX_INPUT_LINES, 1, MAX_INPUT_LINES_CEILING),
    resolvePath: typeof source.resolvePath === "function" ? source.resolvePath : void 0
  };
}
function truncateText(text, limit) {
  if (typeof text !== "string" || limit <= 0) return "";
  if (text.length <= limit) return text;
  return limit === 1 ? "…" : `${text.slice(0, limit - 1)}…`;
}
function positiveSafeInteger(raw) {
  if (typeof raw !== "string" || !/^-?\d+$/u.test(raw)) return void 0;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) return void 0;
  return value;
}
function normalizeSeverity(raw) {
  if (raw === "fatal error" || raw === "error") return "error";
  if (raw === "warning") return "warning";
  if (raw === "note") return "note";
  if (raw === "info" || raw === "remark") return "info";
  return "error";
}
function gccCandidate(rawPath, lineRaw, colRaw, severity, rawMessage) {
  const message = rawMessage.trimEnd();
  const code = GCC_CODE_RE.exec(message);
  return {
    rawPath,
    lineRaw,
    ...colRaw === void 0 ? {} : { colRaw },
    severity,
    ...code === null ? {} : { code: code[1] },
    message
  };
}
function matchDiagnosticLine(line) {
  const pretty = TSC_PRETTY_RE.exec(line);
  if (pretty !== null) {
    return { rawPath: pretty[1], lineRaw: pretty[2], colRaw: pretty[3], severity: pretty[4], code: pretty[5], message: pretty[6] };
  }
  const plain = TSC_PLAIN_RE.exec(line);
  if (plain !== null) {
    return { rawPath: plain[1], lineRaw: plain[2], colRaw: plain[3], severity: plain[4], code: plain[5], message: plain[6] };
  }
  const withCol = GCC_COL_RE.exec(line);
  if (withCol !== null) {
    return gccCandidate(withCol[1], withCol[2], withCol[3], withCol[4], withCol[5]);
  }
  const withoutCol = GCC_LINE_RE.exec(line);
  if (withoutCol !== null) {
    return gccCandidate(withoutCol[1], withoutCol[2], void 0, withoutCol[3], withoutCol[4]);
  }
  return void 0;
}
function applyResolution(item, resolvePath) {
  if (typeof resolvePath !== "function") return item;
  let resolved;
  try {
    resolved = resolvePath(item.path, item);
  } catch {
    return item;
  }
  if (typeof resolved === "string") {
    if (resolved !== "") item.path = resolved;
    return item;
  }
  if (resolved === null || typeof resolved !== "object") return item;
  if (typeof resolved.path === "string" && resolved.path !== "") item.path = resolved.path;
  if (resolved.openable === true && typeof resolved.target === "string" && resolved.target !== "") {
    item.openable = true;
    item.target = resolved.target;
  }
  return item;
}
function buildDiagnostic(candidate, settings) {
  const line = positiveSafeInteger(candidate.lineRaw);
  if (line === void 0) return void 0;
  let col;
  if (candidate.colRaw !== void 0) {
    col = positiveSafeInteger(candidate.colRaw);
    if (col === void 0) return void 0;
  }
  const normalized = redactDiagnosticMessage(String(candidate.message).replace(/[\r\n]+/gu, " ").trim());
  const item = {
    path: candidate.rawPath.trim(),
    line,
    ...col === void 0 ? {} : { col },
    severity: normalizeSeverity(candidate.severity),
    message: truncateText(normalized, settings.maxMessageChars),
    ...candidate.code === void 0 ? {} : { code: candidate.code },
    openable: false
  };
  return applyResolution(item, settings.resolvePath);
}
function stripAnsi(line) {
  return line.replace(ANSI_RE, "");
}
function recordUnparsed(unparsed, line) {
  if (unparsed.length >= UNPARSED_LIMIT) return;
  unparsed.push(truncateText(line.trim(), UNPARSED_TEXT_CHARS));
}
function parseCompilerDiagnostics(text, options = {}) {
  if (typeof text !== "string" || text === "") return { diagnostics: [], unparsed: [] };
  const settings = normalizeOptions(options);
  const lines = text.split("\n");
  const limit = Math.min(lines.length, settings.maxInputLines);
  const diagnostics = [];
  const unparsed = [];
  for (let index = 0; index < limit; index += 1) {
    const line = stripAnsi(lines[index].replace(/\r$/u, "")).replace(/^\s+/u, "");
    if (line === "") continue;
    const candidate = matchDiagnosticLine(line);
    if (candidate === void 0) continue;
    if (diagnostics.length >= settings.maxDiagnostics) {
      recordUnparsed(unparsed, line);
      continue;
    }
    const diagnostic = buildDiagnostic(candidate, settings);
    if (diagnostic === void 0) {
      recordUnparsed(unparsed, line);
      continue;
    }
    diagnostics.push(diagnostic);
  }
  return { diagnostics, unparsed };
}
export {
  parseCompilerDiagnostics,
  redactDiagnosticMessage
};
