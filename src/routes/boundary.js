/**
 * The single boundary front door for route-level filesystem access.
 *
 * Local reads/writes and remote reads share the same question — "is this
 * target inside the workspace the session owns, after resolving links?" — but
 * the answers live in different modules. Routes that reach for the pieces
 * directly are how one of them forgets a fence. This module is the one import
 * a new route needs:
 *
 *   - local read/source/destination resolvers (session root + realpath);
 *   - remote read fence (mounted root + realpath).
 *
 * Remote writes keep their existing `fenceUploadTarget` entry point because
 * upload semantics also include the `/tmp` widening and conflict rules.
 *
 * @module @shiqyka/dsh-ssh-workspace/routes/boundary
 */

import { normalizeRemotePath } from '../core/protocol.js'
import { assertFencedRealpath } from '../fs/remote-fs.js'
import { codedError } from './kit.js'

export { resolveLocalDestination, resolveLocalRead, resolveLocalSource } from './local-bytes.js'

/**
 * Prove a remote READ target resolves inside a mounted workspace.
 *
 * @param {object} sftp - open SFTP session.
 * @param {string} alias - host alias.
 * @param {string} remotePath - absolute remote path.
 * @param {Set<string>} roots - mounted workspace roots.
 * @returns {Promise<void>}
 */
export async function resolveRemoteRead (sftp, alias, remotePath, roots) {
  if (!(roots instanceof Set)) {
    throw codedError('cannot read a remote path: the filesystem router is not mounted', 'FS_PERMISSION_DENIED')
  }
  await assertFencedRealpath(sftp, alias, normalizeRemotePath(remotePath), roots, { verb: 'read' })
}
