const MAX_RANGE_BYTES = 16 * 1024 * 1024;
const MEDIA_TYPES = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  ogv: "video/ogg",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  flac: "audio/flac",
  pdf: "application/pdf",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  json: "application/json; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8"
};
function mediaTypeOfPath(path) {
  const name = String(path ?? "").toLowerCase();
  const dot = name.lastIndexOf(".");
  const extension = dot < 0 ? "" : name.slice(dot + 1);
  return MEDIA_TYPES[extension] ?? "application/octet-stream";
}
const ACTIVE_TYPES = /* @__PURE__ */ new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "text/xml",
  "application/xml",
  "text/javascript",
  "application/javascript",
  "application/ecmascript",
  "text/ecmascript"
]);
const ACTIVE_EXTENSIONS = /* @__PURE__ */ new Set(["html", "htm", "xhtml", "svg", "xml", "xsl", "xslt", "js", "mjs", "cjs"]);
const SANDBOX_CSP = "sandbox; default-src 'none'; img-src * data: blob:; style-src * 'unsafe-inline'; font-src * data:; media-src * data: blob:";
function baseTypeOf(value) {
  return String(value ?? "").split(";", 1)[0].trim().toLowerCase();
}
function isActiveContentType(value) {
  const type = baseTypeOf(value);
  return ACTIVE_TYPES.has(type) || type.endsWith("+xml");
}
function extensionOf(path) {
  const name = String(path ?? "").toLowerCase();
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1);
}
function contentPolicyFor(path, declaredType, inline) {
  const inferred = mediaTypeOfPath(path);
  const contentType = String(declaredType ?? "").trim() === "" ? inferred : String(declaredType).trim();
  const active = isActiveContentType(contentType) || isActiveContentType(inferred) || ACTIVE_EXTENSIONS.has(extensionOf(path));
  return {
    contentType,
    disposition: inline === true && !active ? "inline" : "attachment",
    active
  };
}
function parseByteRange(header, size) {
  if (typeof header !== "string" || header.trim() === "") return null;
  if (!Number.isFinite(size) || size <= 0) return "invalid";
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim());
  if (match === null) return "invalid";
  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return "invalid";
  if (rawStart === "") {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return "invalid";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(rawStart);
  const end = rawEnd === "" ? size - 1 : Number(rawEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return "invalid";
  return { start, end: Math.min(end, size - 1) };
}
export {
  MAX_RANGE_BYTES,
  SANDBOX_CSP,
  contentPolicyFor,
  isActiveContentType,
  mediaTypeOfPath,
  parseByteRange
};
