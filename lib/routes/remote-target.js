import { isRemotePath, parseRemotePath, unfoldRemoteSpelling } from "../core/protocol.js";
function resolveRemoteTarget(alias, path) {
  const raw = typeof path === "string" ? unfoldRemoteSpelling(path.trim()) : "";
  if (raw === "") return void 0;
  const given = typeof alias === "string" ? alias.trim() : "";
  if (!isRemotePath(raw)) {
    return given === "" ? void 0 : { alias: given, remotePath: raw };
  }
  let parsed;
  try {
    parsed = parseRemotePath(raw);
  } catch {
    return void 0;
  }
  if (parsed === void 0) return void 0;
  const who = given === "" ? parsed.alias : given;
  return who === "" ? void 0 : { alias: who, remotePath: parsed.remotePath };
}
export {
  resolveRemoteTarget
};
