/**
 * Compare the takeover list with the host's own `FileSystem` interface.
 *
 * `REMOTE_METHODS` is a promise about the host: every method the real
 * `@deepseek-ai/dsh-fs` `FileSystem` declares must be served by the remote
 * half, and the takeover list must not name methods the host has dropped. A
 * hand-written list of method names cannot notice the host adding one, and it
 * turns a harmless host removal into a false alarm — so the list is checked
 * against the host's declaration instead.
 *
 * The declaration is read from `src/index.ts` (shipped by the package) rather
 * than from the runtime class: most `FileSystem` members are `abstract` and
 * never exist on `FileSystem.prototype`, and a concrete subclass carries
 * private helpers that a prototype walk would miscount as interface methods.
 *
 * This module is pure parsing plus one read; it prints nothing and exits
 * nothing, so the suite owns the pass/SKIP verdicts.
 *
 * @module tests/support/fs-interface
 */

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

import { describePackage } from './peer-mode.mjs'

/** The host package whose `FileSystem` interface the takeover mirrors. */
const HOST_FS_PACKAGE = '@deepseek-ai/dsh-fs'

/** Version the generated stub root stamps on every package it writes. */
const STUB_VERSION = '0.0.0-stub'

/**
 * Strip block and line comments before any structural scan.
 *
 * JSDoc in `src/index.ts` mentions method names and braces in prose; leaving it
 * in lets a comment decide what the parser thinks the class body contains.
 *
 * @param {string} source - declaration text.
 * @returns {string} the same text without comments.
 */
function stripComments (source) {
  return source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/[^\n]*/gu, '')
}

/**
 * The text between the braces of the `class FileSystem` declaration.
 *
 * @param {string} source - comment-free declaration text.
 * @returns {string} the class body, without its outer braces.
 * @throws {Error} when no `class FileSystem` declaration or closing brace exists.
 */
function fileSystemClassBody (source) {
  const match = /\bclass\s+FileSystem\b[^{]*\{/u.exec(source)
  if (match === null) throw new Error('no `class FileSystem` declaration found')
  const open = match.index + match[0].length - 1
  let depth = 0
  for (let index = open; index < source.length; index += 1) {
    const char = source[index]
    if (char === '{') {
      depth += 1
    } else if (char === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open + 1, index)
    }
  }
  throw new Error('`class FileSystem` body is not closed')
}

/**
 * Public instance method names declared on `FileSystem`.
 *
 * Members are read at the class's two-space indent. Constructors, getters,
 * setters, and `private` / `protected` / `static` members are not part of the
 * instance interface the remote half takes over.
 *
 * @param {string} source - `src/index.ts` (or `.d.ts`) text.
 * @returns {string[]} sorted, de-duplicated method names.
 * @throws {Error} when the declaration cannot be located.
 */
export function parseFileSystemMethodNames (source) {
  if (typeof source !== 'string') throw new Error('parseFileSystemMethodNames needs the declaration source text')
  const body = fileSystemClassBody(stripComments(source))
  const names = []
  const pattern = /^ {2}(?:(?:override|abstract|async)\s+)*(?!constructor\b|get\b|set\b|private\b|protected\b|static\b)([A-Za-z_$][\w$]*)\s*\(/gmu
  for (const match of body.matchAll(pattern)) names.push(match[1])
  return [...new Set(names)].sort()
}

/**
 * Both directions of drift between the host declaration and the takeover list.
 *
 * @param {string[]} declaredNames - public `FileSystem` methods the host declares.
 * @param {string[]} remoteMethods - the takeover list the plugin installs.
 * @returns {{missingFromTakeover: string[], staleInTakeover: string[]}} sorted names.
 */
export function diffFileSystemInterface (declaredNames, remoteMethods) {
  const declared = new Set(declaredNames)
  const takeover = new Set(remoteMethods)
  return {
    missingFromTakeover: [...declared].filter((name) => !takeover.has(name)).sort(),
    staleInTakeover: [...takeover].filter((name) => !declared.has(name)).sort(),
  }
}

/**
 * Read the host's `FileSystem` declaration from a peer root.
 *
 * Four outcomes, matching the peer four-state vocabulary:
 *   real        the declaration was read and parsed; `methods` is the interface
 *   stub        the generated stub root; no host interface to compare against
 *   absent      `@deepseek-ai/dsh-fs` does not resolve from this root
 *   unreadable  it resolves, but the declaration cannot be read or parsed —
 *               e.g. plain Node reaching into an `.asar` archive, where the
 *               Electron fs patch that makes those reads work is not loaded
 *
 * `describePackage` runs with `introspect: false`: resolution is all that is
 * asked, because loading the real ESM host package here would need its own
 * dependency tree and a failed load is not a broken install.
 *
 * @param {string|undefined} root - a `node_modules` directory (`DSH_CORE_ROOT`'s shape).
 * @returns {{state: string, reason?: string, methods?: string[]}}
 */
export function readDshFsInterface (root) {
  if (typeof root !== 'string' || root === '') {
    return { state: 'absent', reason: 'DSH_CORE_ROOT is not set' }
  }
  const info = describePackage(root, HOST_FS_PACKAGE, { introspect: false })
  if (info.state !== 'real') {
    const detail = info.error === null || info.error === undefined ? '' : `: ${info.error}`
    return { state: info.state, reason: `${HOST_FS_PACKAGE} is ${info.state} under ${root}${detail}` }
  }

  let packageJsonPath
  try {
    packageJsonPath = createRequire(path.join(root, 'noop.cjs')).resolve(`${HOST_FS_PACKAGE}/package.json`)
  } catch (error) {
    return { state: 'unreadable', reason: `cannot locate ${HOST_FS_PACKAGE}/package.json under ${root}: ${error.message}` }
  }
  const packageDir = path.dirname(packageJsonPath)

  let version = null
  try {
    version = JSON.parse(readFileSync(packageJsonPath, 'utf8')).version ?? null
  } catch (error) {
    // The package.json is only used to recognise the generated stub root. An
    // unreadable one falls through to the declaration read, which reports the
    // real problem (and in an `.asar` archive plain Node fails there too).
    version = null
  }
  if (version === STUB_VERSION) {
    return { state: 'stub', reason: `${HOST_FS_PACKAGE} is the generated stub (version ${STUB_VERSION})` }
  }

  const candidates = [
    path.join(packageDir, 'src', 'index.ts'),
    path.join(packageDir, 'lib', 'types', 'index.d.ts'),
  ]
  let source = null
  let readError = null
  for (const candidate of candidates) {
    try {
      source = readFileSync(candidate, 'utf8')
      break
    } catch (error) {
      readError = { candidate, error }
    }
  }
  if (source === null) {
    return {
      state: 'unreadable',
      reason: `no readable FileSystem declaration under ${packageDir} (${readError.error.message})`,
    }
  }

  try {
    return { state: 'real', methods: parseFileSystemMethodNames(source) }
  } catch (error) {
    return { state: 'unreadable', reason: `FileSystem class body not parsed: ${error.message}` }
  }
}
