import { posix } from "node:path";
function remoteDirOf(path) {
  const slash = path.lastIndexOf("/");
  return slash <= 0 ? "/" : path.slice(0, slash);
}
function rewriteHtmlReferences(html, documentPath, byteUrl) {
  const source = String(html ?? "");
  const baseDir = remoteDirOf(String(documentPath ?? "/"));
  const resolve = (value) => {
    const reference = String(value ?? "").trim();
    if (reference === "") return value;
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/iu.test(reference)) return value;
    if (reference.startsWith("/")) return byteUrl(posix.normalize(reference));
    const joined = posix.normalize(posix.join(baseDir, reference));
    return byteUrl(joined.startsWith("/") ? joined : `/${joined}`);
  };
  return source.replace(
    /\b(src|href|poster)\s*=\s*(?:"([^"]*)"|'([^']*)')/giu,
    (whole, attribute, doubleQuoted, singleQuoted) => {
      const value = doubleQuoted ?? singleQuoted ?? "";
      const next = resolve(value);
      return next === value ? whole : `${attribute}="${next}"`;
    }
  ).replace(
    /url\(\s*(['"]?)([^'")]+)\1\s*\)/giu,
    (whole, quote, value) => {
      const next = resolve(value);
      return next === value ? whole : `url(${quote}${next}${quote})`;
    }
  );
}
export {
  remoteDirOf,
  rewriteHtmlReferences
};
