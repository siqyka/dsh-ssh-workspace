/**
 * Lexical parser for compiler diagnostics (GCC/Clang and tsc).
 *
 * Pure text processing with zero imports: it never executes a command, reads
 * a file, or touches the network. Callers inject `resolvePath` to attribute a
 * raw path to a session workspace; an unattributed path keeps its raw spelling
 * and is marked non-openable.
 *
 * ## Why message redaction is local
 *
 * `diagnostics.js` `redactCommand` ends with `maskText`, which rewrites
 * `/home/alice/...` into `/home/<user>/...`. A compiler message routinely
 * quotes the source path the user must open, so masking it would make the
 * diagnostic unreadable. Only the credential rules of the shared redaction
 * (assignments, flags, Authorization headers, Bearer tokens and token query
 * parameters) are copied here; home directories stay untouched.
 *
 * @module @shiqyka/dsh-ssh-workspace/compiler-diagnostics
 */

/** Inline ANSI SGR escapes emitted around colored compiler locations. */
const ANSI_RE = /\x1b\[[0-9;]*m/gu

/** tsc pretty output: `path(line,col): error TS1234: message`. */
const TSC_PRETTY_RE = /^(.+)\((-?\d+),(-?\d+)\):\s*(error|warning|note|info)\s+(TS\d+):\s+(.+)$/u

/** tsc `--pretty false`: `path:line:col - error TS1234: message`. */
const TSC_PLAIN_RE = /^(.+):(-?\d+):(-?\d+)\s+-\s+(error|warning|note|info)\s+(TS\d+):\s+(.+)$/u

/** GCC/Clang with a column: `path:line:col: severity: message`. */
const GCC_COL_RE = /^(.+):(-?\d+):(-?\d+):\s*(fatal error|error|warning|note|info|remark):\s+(.+)$/u

/** GCC/Clang without a column: `path:line: severity: message`. */
const GCC_LINE_RE = /^(.+):(-?\d+):\s*(fatal error|error|warning|note|info|remark):\s+(.+)$/u

/** A trailing GCC/Clang option such as `[-Wunused-variable]`. */
const GCC_CODE_RE = /\[(-W[^\]\s]+)\]\s*$/u

const DEFAULT_MAX_DIAGNOSTICS = 200
const MAX_DIAGNOSTICS_CEILING = 1000
const DEFAULT_MAX_MESSAGE_CHARS = 240
const MAX_MESSAGE_CHARS_CEILING = 10000
const DEFAULT_MAX_INPUT_LINES = 20000
const MAX_INPUT_LINES_CEILING = 1000000
const UNPARSED_LIMIT = 20
const UNPARSED_TEXT_CHARS = 240

/**
 * Redact credential-shaped text from a diagnostic message.
 *
 * Mirrors the credential rules of `redactCommand` but omits `maskText`, because
 * the message usually names the source file and masking `/home/<user>/...`
 * would erase the location the diagnostic is about.
 *
 * @param {unknown} message - raw message text.
 * @returns {string} the message with secret values replaced by `<redacted>`.
 */
export function redactDiagnosticMessage (message) {
  let text = String(message ?? '')
  // An explicit assignment: `TOKEN=abc`, `DB_PASSWORD=secret`, quoted or bare.
  text = text.replace(
    /([A-Za-z0-9_-]*(?:password|passwd|passphrase|secret|token|api[_-]?key))(\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s;|&]+)/giu,
    (_match, name, separator) => `${name}${separator}<redacted>`,
  )
  // A flag whose next token is the value: `--password secret`, `--token=abc`.
  text = text.replace(
    /(--?(?:password|passwd|passphrase|token|api-key|apikey)[=\s])(?:"[^"]*"|'[^']*'|[^\s;|&]+)/giu,
    (_match, flag) => `${flag}<redacted>`,
  )
  // Authorization header: `<scheme> <value>` before the generic header rule, so
  // the scheme is consumed with the token instead of leaving the token behind.
  text = text.replace(
    /(authorization\s*:\s*)(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]+/giu,
    (_match, header) => `${header}<redacted>`,
  )
  text = text.replace(
    /(authorization\s*:\s*)(?:"[^"]*"|'[^']*'|[^\s;|&]+)/giu,
    (_match, header) => `${header}<redacted>`,
  )
  // A bare bearer token anywhere in the message.
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gu, 'Bearer <redacted>')
  // A token-shaped query parameter.
  text = text.replace(
    /([?&](?:token|access_token|api_key|apikey|key|signature|sig)=)[^&\s]+/giu,
    (_match, prefix) => `${prefix}<redacted>`,
  )
  return text
}

/**
 * Clamp an option to a finite integer inside `[min, max]`.
 *
 * @param {unknown} value - caller-supplied option.
 * @param {number} fallback - value used when the option is absent or not a number.
 * @param {number} min - inclusive lower bound.
 * @param {number} max - inclusive upper bound.
 * @returns {number} the clamped integer.
 */
function clampInteger (value, fallback, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

/**
 * Normalize parser options, deriving safe defaults from anything unreadable.
 *
 * @param {unknown} options - raw options argument.
 * @returns {{maxDiagnostics: number, maxMessageChars: number, maxInputLines: number, resolvePath: Function | undefined}} settings.
 */
function normalizeOptions (options) {
  const source = options !== null && typeof options === 'object' ? options : {}
  return {
    maxDiagnostics: clampInteger(source.maxDiagnostics, DEFAULT_MAX_DIAGNOSTICS, 1, MAX_DIAGNOSTICS_CEILING),
    maxMessageChars: clampInteger(source.maxMessageChars, DEFAULT_MAX_MESSAGE_CHARS, 1, MAX_MESSAGE_CHARS_CEILING),
    maxInputLines: clampInteger(source.maxInputLines, DEFAULT_MAX_INPUT_LINES, 1, MAX_INPUT_LINES_CEILING),
    resolvePath: typeof source.resolvePath === 'function' ? source.resolvePath : undefined,
  }
}

/**
 * Truncate text to a character budget, ending with an ellipsis when cut.
 *
 * @param {string} text - input text.
 * @param {number} limit - maximum resulting length.
 * @returns {string} the text, shortened when it exceeded `limit`.
 */
function truncateText (text, limit) {
  if (typeof text !== 'string' || limit <= 0) return ''
  if (text.length <= limit) return text
  return limit === 1 ? '…' : `${text.slice(0, limit - 1)}…`
}

/**
 * Parse a line/column token into a positive safe integer.
 *
 * @param {string | undefined} raw - captured digit string.
 * @returns {number | undefined} the value, or undefined for `0`, negatives or
 *   values beyond safe integer precision.
 */
function positiveSafeInteger (raw) {
  if (typeof raw !== 'string' || !/^-?\d+$/u.test(raw)) return undefined
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1) return undefined
  return value
}

/**
 * Collapse a raw severity onto the four-level vocabulary.
 *
 * @param {string} raw - captured severity.
 * @returns {'error' | 'warning' | 'note' | 'info'} normalized severity.
 */
function normalizeSeverity (raw) {
  if (raw === 'fatal error' || raw === 'error') return 'error'
  if (raw === 'warning') return 'warning'
  if (raw === 'note') return 'note'
  if (raw === 'info' || raw === 'remark') return 'info'
  return 'error'
}

/**
 * Split one GCC/Clang match into a candidate, extracting `-W...` codes.
 *
 * @param {string} rawPath - captured path.
 * @param {string} lineRaw - captured line token.
 * @param {string | undefined} colRaw - captured column token, if present.
 * @param {string} severity - captured severity.
 * @param {string} rawMessage - captured message.
 * @returns {object} candidate with optional keys omitted when absent.
 */
function gccCandidate (rawPath, lineRaw, colRaw, severity, rawMessage) {
  const message = rawMessage.trimEnd()
  const code = GCC_CODE_RE.exec(message)
  return {
    rawPath,
    lineRaw,
    ...(colRaw === undefined ? {} : { colRaw }),
    severity,
    ...(code === null ? {} : { code: code[1] }),
    message,
  }
}

/**
 * Match one cleaned output line against the supported diagnostic formats.
 *
 * @param {string} line - line with ANSI escapes stripped and leading spaces removed.
 * @returns {{rawPath: string, lineRaw: string, colRaw?: string, severity: string, code?: string, message: string} | undefined}
 *   the candidate, or undefined for ordinary output.
 */
function matchDiagnosticLine (line) {
  const pretty = TSC_PRETTY_RE.exec(line)
  if (pretty !== null) {
    return { rawPath: pretty[1], lineRaw: pretty[2], colRaw: pretty[3], severity: pretty[4], code: pretty[5], message: pretty[6] }
  }
  const plain = TSC_PLAIN_RE.exec(line)
  if (plain !== null) {
    return { rawPath: plain[1], lineRaw: plain[2], colRaw: plain[3], severity: plain[4], code: plain[5], message: plain[6] }
  }
  const withCol = GCC_COL_RE.exec(line)
  if (withCol !== null) {
    return gccCandidate(withCol[1], withCol[2], withCol[3], withCol[4], withCol[5])
  }
  const withoutCol = GCC_LINE_RE.exec(line)
  if (withoutCol !== null) {
    return gccCandidate(withoutCol[1], withoutCol[2], undefined, withoutCol[3], withoutCol[4])
  }
  return undefined
}

/**
 * Apply an injected path resolver to a parsed diagnostic in place.
 *
 * A string result only rewrites `path`; only an object explicitly carrying
 * `openable: true` and a non-empty `target` makes the item openable. Anything
 * else leaves it non-openable and without a `target` key.
 *
 * @param {object} item - diagnostic being built.
 * @param {Function | undefined} resolvePath - caller hook `(rawPath, itemMeta)`.
 * @returns {object} the same item, resolved when possible.
 */
function applyResolution (item, resolvePath) {
  if (typeof resolvePath !== 'function') return item
  let resolved
  try {
    resolved = resolvePath(item.path, item)
  } catch {
    return item
  }
  if (typeof resolved === 'string') {
    if (resolved !== '') item.path = resolved
    return item
  }
  if (resolved === null || typeof resolved !== 'object') return item
  if (typeof resolved.path === 'string' && resolved.path !== '') item.path = resolved.path
  if (resolved.openable === true && typeof resolved.target === 'string' && resolved.target !== '') {
    item.openable = true
    item.target = resolved.target
  }
  return item
}

/**
 * Build one final diagnostic from a matched candidate.
 *
 * @param {object} candidate - output of {@link matchDiagnosticLine}.
 * @param {{maxMessageChars: number, resolvePath: Function | undefined}} settings - normalized options.
 * @returns {object | undefined} the diagnostic, or undefined when line/column is invalid.
 */
function buildDiagnostic (candidate, settings) {
  const line = positiveSafeInteger(candidate.lineRaw)
  if (line === undefined) return undefined
  let col
  if (candidate.colRaw !== undefined) {
    col = positiveSafeInteger(candidate.colRaw)
    if (col === undefined) return undefined
  }
  const normalized = redactDiagnosticMessage(String(candidate.message).replace(/[\r\n]+/gu, ' ').trim())
  const item = {
    path: candidate.rawPath.trim(),
    line,
    ...(col === undefined ? {} : { col }),
    severity: normalizeSeverity(candidate.severity),
    message: truncateText(normalized, settings.maxMessageChars),
    ...(candidate.code === undefined ? {} : { code: candidate.code }),
    openable: false,
  }
  return applyResolution(item, settings.resolvePath)
}

/** Strip ANSI SGR color escapes from one line. */
function stripAnsi (line) {
  return line.replace(ANSI_RE, '')
}

/** Record one candidate line that was rejected or over budget. */
function recordUnparsed (unparsed, line) {
  if (unparsed.length >= UNPARSED_LIMIT) return
  unparsed.push(truncateText(line.trim(), UNPARSED_TEXT_CHARS))
}

/**
 * Parse compiler diagnostics out of captured command output.
 *
 * Supported forms: GCC/Clang `path:line[:col]: severity: message` (with a
 * trailing `[-W...]` option captured as `code`), and tsc both
 * `path(line,col): severity TSxxxx: message` and
 * `path:line:col - severity TSxxxx: message`. Ordinary log lines never match.
 *
 * @param {unknown} text - combined stdout/stderr text.
 * @param {object} [options] - parser limits and path resolver.
 * @param {number} [options.maxDiagnostics=200] - diagnostics cap, clamped to 1..1000.
 * @param {number} [options.maxMessageChars=240] - per-message character cap.
 * @param {number} [options.maxInputLines=20000] - number of leading lines scanned.
 * @param {(rawPath: string, itemMeta: object) => (string | {path?: string, target?: string, openable?: boolean} | null | undefined)} [options.resolvePath]
 *   path attribution hook; an object result requires `openable: true` plus a
 *   non-empty `target` to make the diagnostic openable.
 * @returns {{diagnostics: object[], unparsed: string[]}} parsed diagnostics and
 *   up to 20 rejected or over-budget diagnostic-looking lines.
 */
export function parseCompilerDiagnostics (text, options = {}) {
  if (typeof text !== 'string' || text === '') return { diagnostics: [], unparsed: [] }
  const settings = normalizeOptions(options)
  const lines = text.split('\n')
  const limit = Math.min(lines.length, settings.maxInputLines)
  const diagnostics = []
  const unparsed = []
  for (let index = 0; index < limit; index += 1) {
    const line = stripAnsi(lines[index].replace(/\r$/u, '')).replace(/^\s+/u, '')
    if (line === '') continue
    const candidate = matchDiagnosticLine(line)
    if (candidate === undefined) continue
    if (diagnostics.length >= settings.maxDiagnostics) {
      recordUnparsed(unparsed, line)
      continue
    }
    const diagnostic = buildDiagnostic(candidate, settings)
    if (diagnostic === undefined) {
      recordUnparsed(unparsed, line)
      continue
    }
    diagnostics.push(diagnostic)
  }
  return { diagnostics, unparsed }
}
