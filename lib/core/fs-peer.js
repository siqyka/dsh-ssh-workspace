import { requirePeer } from "./peers.js";
let peer;
try {
  peer = requirePeer("@deepseek-ai/dsh-fs");
} catch {
  peer = void 0;
}
const FsError = typeof peer?.FsError === "function" ? peer.FsError : class FsError2 extends Error {
  constructor(message, code, options) {
    super(message, options);
    this.name = "FsError";
    this.code = typeof code === "string" && code !== "" ? code : "FS_IO_ERROR";
  }
};
const FsTargetKey = typeof peer?.FsTargetKey === "function" ? peer.FsTargetKey : (value) => String(value);
const FsVersion = typeof peer?.FsVersion === "function" ? peer.FsVersion : (value) => String(value);
export {
  FsError,
  FsTargetKey,
  FsVersion
};
