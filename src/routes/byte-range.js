/**
 * Byte-window maths for the preview routes, with no dependencies so it can be
 * tested without an SSH engine.
 *
 * @module @shiqyka/dsh-ssh-workspace/routes/byte-range
 */

/** One byte window a single request may pull. */
export const MAX_RANGE_BYTES = 16 * 1024 * 1024

/** Media types the preview actually renders. */
const MEDIA_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  json: 'application/json; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
}

/**
 * The media type a byte route should answer with.
 *
 * Octet-stream is right for a save dialog and wrong for a preview: a browser
 * will not paint an `<img>` typed octet-stream.
 *
 * @param {string} path - file path.
 * @returns {string} a media type.
 */
export function mediaTypeOfPath (path) {
  const name = String(path ?? '').toLowerCase()
  const dot = name.lastIndexOf('.')
  const extension = dot < 0 ? '' : name.slice(dot + 1)
  return MEDIA_TYPES[extension] ?? 'application/octet-stream'
}

/** Media types that can execute or embed active content in a browser. */
const ACTIVE_TYPES = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'text/xml',
  'application/xml',
  'text/javascript',
  'application/javascript',
  'application/ecmascript',
  'text/ecmascript',
])

/** Extensions that are active even when a caller declares a different type. */
const ACTIVE_EXTENSIONS = new Set(['html', 'htm', 'xhtml', 'svg', 'xml', 'xsl', 'xslt', 'js', 'mjs', 'cjs'])

/** CSP for an HTML document that is explicitly previewed. */
export const SANDBOX_CSP = "sandbox; default-src 'none'; img-src * data: blob:; style-src * 'unsafe-inline'; font-src * data:; media-src * data: blob:"

/** The base media type, without parameters. */
function baseTypeOf (value) {
  return String(value ?? '').split(';', 1)[0].trim().toLowerCase()
}

/** Whether a declared or inferred media type is active content. */
export function isActiveContentType (value) {
  const type = baseTypeOf(value)
  return ACTIVE_TYPES.has(type) || type.endsWith('+xml')
}

/** The extension of a path, lower-case, without the dot. */
function extensionOf (path) {
  const name = String(path ?? '').toLowerCase()
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1)
}

/**
 * Decide how one download/preview response may be delivered.
 *
 * Active content is never offered inline: the route shares the plugin's
 * origin, so an HTML/SVG document with script would be able to call the
 * management routes. A harmless image or text file keeps the requested
 * inline disposition.
 *
 * @param {string} path - the source path, used when no type was declared.
 * @param {string} declaredType - caller-supplied `type`, may be empty.
 * @param {boolean} inline - whether the caller asked for inline.
 * @returns {{contentType: string, disposition: 'inline'|'attachment', active: boolean}}
 */
export function contentPolicyFor (path, declaredType, inline) {
  const inferred = mediaTypeOfPath(path)
  const contentType = String(declaredType ?? '').trim() === '' ? inferred : String(declaredType).trim()
  const active = isActiveContentType(contentType) ||
    isActiveContentType(inferred) ||
    ACTIVE_EXTENSIONS.has(extensionOf(path))
  return {
    contentType,
    disposition: inline === true && !active ? 'inline' : 'attachment',
    active,
  }
}

/**
 * Parse one `Range` header against a known size.
 *
 * Only the single-range form is served: a browser asks for exactly one window
 * when it seeks, and multipart/byteranges is a parser with no preview payoff.
 *
 * @param {string|undefined} header - the request header.
 * @param {number} size - file size.
 * @returns {{start: number, end: number}|null|'invalid'} the window, null for
 *   "no range", or 'invalid' to refuse with 416.
 */
export function parseByteRange (header, size) {
  if (typeof header !== 'string' || header.trim() === '') return null
  if (!Number.isFinite(size) || size <= 0) return 'invalid'
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim())
  if (match === null) return 'invalid'
  const [, rawStart, rawEnd] = match
  if (rawStart === '' && rawEnd === '') return 'invalid'
  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid'
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(rawStart)
  const end = rawEnd === '' ? size - 1 : Number(rawEnd)
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return 'invalid'
  return { start, end: Math.min(end, size - 1) }
}
