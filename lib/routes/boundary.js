import { normalizeRemotePath } from "../core/protocol.js";
import { assertFencedRealpath } from "../fs/remote-fs.js";
import { codedError } from "./kit.js";
import { resolveLocalDestination, resolveLocalRead, resolveLocalSource } from "./local-bytes.js";
async function resolveRemoteRead(sftp, alias, remotePath, roots) {
  if (!(roots instanceof Set)) {
    throw codedError("cannot read a remote path: the filesystem router is not mounted", "FS_PERMISSION_DENIED");
  }
  await assertFencedRealpath(sftp, alias, normalizeRemotePath(remotePath), roots, { verb: "read" });
}
export {
  resolveLocalDestination,
  resolveLocalRead,
  resolveLocalSource,
  resolveRemoteRead
};
