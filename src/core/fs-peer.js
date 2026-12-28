/**
 * Shapes borrowed from `@deepseek-ai/dsh-fs`, with a minimal fallback so the
 * plugin's modules can still load when the Host peer is missing. The activation
 * probe reports that failure as `peer:@deepseek-ai/dsh-fs`; the fallback only
 * keeps the error vocabulary intact for calls that happen before the report is
 * read.
 */

import { requirePeer } from './peers.js'

let peer
try {
  peer = requirePeer('@deepseek-ai/dsh-fs')
} catch {
  // Recorded by the activation probe in index.js.
  peer = undefined
}

export const FsError = typeof peer?.FsError === 'function'
  ? peer.FsError
  : class FsError extends Error {
      constructor (message, code, options) {
        super(message, options)
        this.name = 'FsError'
        this.code = typeof code === 'string' && code !== '' ? code : 'FS_IO_ERROR'
      }
    }

export const FsTargetKey = typeof peer?.FsTargetKey === 'function'
  ? peer.FsTargetKey
  : value => String(value)

export const FsVersion = typeof peer?.FsVersion === 'function'
  ? peer.FsVersion
  : value => String(value)
