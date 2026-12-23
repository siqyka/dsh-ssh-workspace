const REMOTE_ENV_PREFIXES = Object.freeze(["DSH_", "GIT_", "LC_"]);
const REMOTE_ENV_NAMES = Object.freeze(/* @__PURE__ */ new Set([
  "LANG",
  "LANGUAGE",
  "TERM",
  "COLORTERM",
  "NO_COLOR",
  "FORCE_COLOR",
  "CLICOLOR",
  "CLICOLOR_FORCE"
]));
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/u;
function isRemoteEnvName(name) {
  if (typeof name !== "string" || !ENV_NAME_RE.test(name)) return false;
  if (REMOTE_ENV_NAMES.has(name)) return true;
  return REMOTE_ENV_PREFIXES.some((prefix) => name.startsWith(prefix));
}
function remoteEnvEntries(...sources) {
  const entries = [];
  for (const source of sources) {
    if (source === void 0 || source === null || typeof source !== "object") continue;
    for (const [key, value] of Object.entries(source)) {
      if (value === void 0) continue;
      if (!isRemoteEnvName(key)) continue;
      entries.push([key, value]);
    }
  }
  return entries;
}
export {
  isRemoteEnvName,
  remoteEnvEntries
};
