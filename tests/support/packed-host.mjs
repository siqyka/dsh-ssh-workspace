/**
 * A remote host double for the packed and incremental transfer suites.
 *
 * The packed path talks to the host in exactly four ways — one `tar -xf`, one
 * `sha256sum` of the staged archive, one `tar -cf - | sha256sum` for a verified
 * download, and one `find` listing — so a double that answers those and nothing
 * else keeps the suite honest: an unrecognised command exits 127 and the test
 * that triggered it fails loudly instead of quietly passing.
 *
 * It is deliberately not a fake `tar`: the archive bytes the upload writes are
 * REAL tar bytes (produced by the plugin's own `tarStream`), and extraction
 * reads them back with the plugin's own `tarEntries`. So "the upload unpacked
 * to the right tree" is a statement about the bytes on the wire, not about a
 * stub that agreed with itself.
 *
 * @module tests/support/packed-host
 */

import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'

import { tarStream } from '../../src/transfer/archive.js'
import { tarEntries } from '../../src/transfer/tar-entries.js'
import { createFakeSftp } from './fake-sftp.mjs'

/** The single-quoted argument that follows `flag` in a shell command. */
function quotedAfter (command, flag) {
  const start = command.indexOf(flag)
  if (start < 0) return ''
  const quote = command.indexOf('\'', start + flag.length)
  if (quote < 0) return ''
  const end = command.indexOf('\'', quote + 1)
  return end < 0 ? '' : command.slice(quote + 1, end)
}

/** A remote root with no trailing slash. */
function plainRoot (root) {
  return String(root ?? '').replace(/\/+$/u, '')
}

/** `sha256:<hex>` for one buffer. */
function sha256 (bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * One stream that settles the way an exec channel does.
 *
 * `result()` is the EXIT STATUS, not the end of the stream: on a real channel
 * those are independent events, and a reader that stops consuming early (the
 * tar reader does, at the archive's end marker) still gets an exit status. That
 * separation is the point of `execStream`, so the double keeps it.
 */
function streamOf (iterable, { exitCode = 0, stderr = '' } = {}) {
  const stdout = iterable instanceof Readable ? iterable : Readable.from(iterable)
  return {
    stdout,
    stderrTail: () => stderr,
    result: async () => ({ exitCode, stderr }),
    terminate: () => { stdout.destroy() },
  }
}

/**
 * Build a live host double.
 *
 * @param {{files?: Array<[string,string|Uint8Array]>, dirs?: string[], links?: Array<[string,string]>, capabilities?: object}} [options]
 */
export function createPackedHost (options = {}) {
  const { sftp, tree } = createFakeSftp({
    files: options.files ?? [],
    dirs: options.dirs ?? [],
    links: options.links ?? [],
  })

  const calls = { exec: [], stream: [] }
  const extractedMembers = []
  const extractedModes = []

  const host = {
    sftp,
    tree,
    files: tree.files,
    dirs: tree.dirs,
    /** What `/status` would have reported for this host. */
    capabilities: options.capabilities ?? { tar: true },
    /** Set to a stderr line to make every `find` fail that way. */
    findFailure: null,
    /** Use this stdout instead of the computed `find` listing. */
    listingOverride: null,
    /** Use this stdout instead of the real digest. */
    digestOverride: null,
    /** Set to a stderr line to make `tar -xf` fail. */
    extractFailure: null,
    /** Replace the archive a download receives: `(root) => Buffer|AsyncIterable`. */
    streamSource: null,
    /** Commands nobody expected; the suite asserts this stays empty. */
    unknown: [],
    /** Every member name the upload's archive carried, in order. */
    extractedMembers,
    /** `{path, type, mode}` for every member the upload unpacked. */
    extractedModes,
    /** How many times a download archive was built. */
    archiveBuilds: 0,

    execCommands () { return calls.exec.slice() },
    streamCommands () { return calls.stream.slice() },
    /** Absolute paths of the tree, sorted, for whole-tree comparisons. */
    paths () { return [...tree.files.keys()].sort() },
  }

  /** The `find -printf '%s %T@ %p\n'` answer for one root. */
  function listingFor (root) {
    const base = plainRoot(root)
    const lines = []
    for (const [file, bytes] of [...tree.files.entries()].sort(([left], [right]) => left.localeCompare(right))) {
      if (!file.startsWith(`${base}/`)) continue
      const mtimeMs = tree.mtimes.get(file) ?? 0
      lines.push(`${bytes.length} ${(mtimeMs / 1000).toFixed(6)} ${file}`)
    }
    return lines.map(line => `${line}\n`).join('')
  }

  /** Real tar bytes for one remote subtree, as the host would produce them. */
  async function archiveFor (root) {
    host.archiveBuilds += 1
    const base = plainRoot(root)
    const entries = []
    const directories = [...tree.dirs]
      .filter(dir => dir.startsWith(`${base}/`))
      .sort()
      .map(dir => ({ path: `${dir.slice(base.length + 1)}/`, type: '5', mode: 0o755, mtime: 0 }))
    for (const dir of directories) {
      // stat() succeeded for a directory only if it is reachable; the fake
      // tracks parents, so no further filtering is needed.
      entries.push(dir)
    }
    for (const [file, bytes] of [...tree.files.entries()].sort(([left], [right]) => left.localeCompare(right))) {
      if (!file.startsWith(`${base}/`)) continue
      entries.push({
        path: file.slice(base.length + 1),
        type: '0',
        size: bytes.length,
        mode: 0o644,
        mtime: 0,
        chunks: Readable.from([Buffer.from(bytes)]),
      })
    }
    const chunks = []
    for await (const chunk of tarStream(entries)) chunks.push(chunk)
    return Buffer.concat(chunks)
  }

  /** Unpack a staged archive into the fake remote tree (what `tar -xf` does). */
  async function extractInto (stagingPath, root) {
    const bytes = tree.files.get(stagingPath)
    if (bytes === undefined) return { exitCode: 2, stdout: '', stderr: `tar: ${stagingPath}: Cannot open: No such file` }
    const base = plainRoot(root)
    for await (const member of tarEntries(Readable.from([Buffer.from(bytes)]))) {
      extractedMembers.push(member.path)
      // `tar -xf` applies the header's mode verbatim; a double that ignored it
      // could not tell a walkable tree from a directory nobody can enter.
      extractedModes.push({ path: member.path, type: member.type, mode: member.mode })
      const rel = member.path.replace(/^\.\//u, '').replace(/\/+$/u, '')
      if (rel === '' || rel === '.') continue
      const target = `${base}/${rel}`
      if (member.type === 'directory') { tree.mkdir(target); continue }
      const parts = []
      for await (const chunk of member.chunks) parts.push(chunk)
      tree.write(target, Buffer.concat(parts))
    }
    return { exitCode: 0, stdout: '', stderr: '' }
  }

  const engine = {
    async withSftp (_alias, fn) { return await fn(sftp) },

    async exec (_alias, command) {
      calls.exec.push(command)

      if (command.startsWith('find ')) {
        if (host.findFailure !== null) return { exitCode: 1, stdout: '', stderr: host.findFailure }
        return { exitCode: 0, stdout: host.listingOverride ?? listingFor(quotedAfter(command, 'find ')), stderr: '' }
      }

      if (command.startsWith('sha256sum ')) {
        if (host.digestOverride !== null) return { exitCode: 0, stdout: host.digestOverride, stderr: '' }
        const target = quotedAfter(command, 'sha256sum ')
        const bytes = tree.files.get(target)
        if (bytes === undefined) return { exitCode: 1, stdout: '', stderr: `sha256sum: ${target}: No such file` }
        return { exitCode: 0, stdout: `${sha256(Buffer.from(bytes))}  ${target}\n`, stderr: '' }
      }

      if (command.startsWith('tar -xf ')) {
        if (host.extractFailure !== null) return { exitCode: 2, stdout: '', stderr: host.extractFailure }
        return await extractInto(quotedAfter(command, 'tar -xf '), quotedAfter(command, '-C '))
      }

      // A verified download hashes the stream it would have sent.
      if (command.startsWith('tar -cf -') && command.endsWith('| sha256sum')) {
        const root = quotedAfter(command, '-C ')
        if (host.digestOverride !== null) return { exitCode: 0, stdout: host.digestOverride, stderr: '' }
        const bytes = await archiveFor(root)
        return { exitCode: 0, stdout: `${sha256(bytes)}  -\n`, stderr: '' }
      }

      host.unknown.push(command)
      return { exitCode: 127, stdout: '', stderr: `packed-host: unrecognised command: ${command}` }
    },

    async execStream (_alias, request) {
      calls.stream.push(request.command)
      if (request.command.startsWith('tar -cf -')) {
        const root = quotedAfter(request.command, '-C ')
        if (host.streamSource !== null) {
          const source = host.streamSource(root)
          return streamOf(source instanceof Buffer ? [source] : source)
        }
        return streamOf([await archiveFor(root)])
      }
      host.unknown.push(request.command)
      return streamOf([], { exitCode: 127, stderr: `packed-host: unrecognised stream: ${request.command}` })
    },

    async probeCapabilities () { return host.capabilities },
  }

  host.engine = engine
  return host
}

/** A tar archive of `count` empty files, for the member-ceiling test. */
export async function manyMemberArchive (count, prefix = 'bulk') {
  const entries = Array.from({ length: count }, (_unused, index) => ({
    path: `${prefix}/f${index}.txt`,
    type: '0',
    size: 0,
    mode: 0o644,
    mtime: 0,
    chunks: Readable.from([]),
  }))
  const chunks = []
  for await (const chunk of tarStream(entries)) chunks.push(chunk)
  return Buffer.concat(chunks)
}
