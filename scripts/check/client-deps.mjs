/**
 * The chunk declarations, checked against the chunks themselves.
 *
 * The client half is one hand-written bundle plus sibling chunks fetched with
 * `require.async`. There is no build step, so nothing generates the module
 * boundaries: a chunk declares what it borrows from the bundle (`CHUNK.borrows`)
 * and, when it loads at boot, which chunks must be published before it is
 * fetched (`after`, in `client.chunks.js`). The load order is derived from those
 * edges instead of being written out by hand.
 *
 * The risk of any declaration is drift, so this module answers the questions
 * that make drift fail loudly:
 *
 *   - does the declaration name the file it lives in, and does the file carry
 *     the `@chunk` marker that says so?
 *   - does the chunk's ACTUAL borrow list (the seam destructuring, plus the
 *     call-time `bundle().X` / `live.X` reads) match what it declares? A missing
 *     name is the bug that shipped three times: the chunk destructured a
 *     stand-in, and nothing failed until a user noticed a missing glyph.
 *   - can every borrowed name be resolved to something that provides it — the
 *     bundle's exports block, or another chunk?
 *   - is the boot graph solvable, and does every boot chunk come AFTER the
 *     chunk that provides a name it borrows?
 *   - does the bundle's own fetcher table name exactly the manifest's chunks,
 *     and no others? That table has to stay hand-written (the Host resolves a
 *     static `require.async('./client.<name>.js')`), so the two lists are
 *     compared rather than trusted.
 *
 * Used by `scripts/check/client-map.mjs --check-deps` (part of `npm run check`) and
 * by `tests/client/client-deps-smoke.mjs`, so the same rule is reported both ways.
 *
 * @module scripts/check/client-deps
 */

import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { readPartSource } from '../build/client-src.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const clientDir = path.join(root, 'lib', 'client')

/** A chunk is `client.<something>.js` beside `client.js`, per the Host's CLIENT_CHUNK. */
const CHUNK_RE = /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/u

/** The manifest itself: fetched first, declares the boot set. */
export const MANIFEST_FILE = 'client.chunks.js'

/**
 * Files that are chunks but are not written by hand.
 *
 * `client.editor-engine.js` is the editor engine's build product (see
 * `scripts/build/build-editor-engine.mjs`); it has no declarations to check.
 */
export const GENERATED_FILES = new Set(['client.editor-engine.js'])

/**
 * Files that look like chunks but are served to a Worker, not the loader.
 *
 * `client.markdown-worker.js` is fetched directly by `new Worker(...)`. It has
 * no `__ModuleLoader__.load` registration and no borrow declarations, so the
 * chunk checks would read it as a broken module.
 */
export const WORKER_FILES = new Set(['client.markdown-worker.js'])

/** Every hand-written loader chunk file, sorted. */
export function clientChunkFiles () {
  return readdirSync(clientDir)
    .filter((name) => CHUNK_RE.test(name) && !GENERATED_FILES.has(name) && !WORKER_FILES.has(name) && name !== MANIFEST_FILE)
    .filter((name) => name !== 'client.js')
    .sort()
}

/** Read one client part by file name. */
export function clientSource (name) {
  return readPartSource(root, name)
}

/** The bundle's source. */
export function bundleSource () {
  return clientSource('client.js')
}

/**
 * The names a chunk destructures from the bundle at factory time.
 *
 * One destructuring statement whose right-hand side is the package id. The
 * `[^{}]*` keeps the match to the seam's own braces: a greedy scan would start
 * at the React destructuring above it and pull half the file in.
 *
 * @param {string} source - the chunk's text.
 * @returns {string[]} bound names, in source order.
 */
export function seamBorrows (source) {
  const match = /import \{([^{}]*)\} from '@shiqyka\/dsh-ssh-workspace'/u.exec(source) ??
    /const \{([^{}]*)\} = require\('@shiqyka\/dsh-ssh-workspace'\)/u.exec(source)
  if (match === null) return []
  return splitNames(match[1])
}

/**
 * Names read off a call-time `bundle()` / `require(pkg)` receiver.
 *
 * `client.marks.js` deliberately reads through `require` at call time instead of
 * destructuring, so its borrows never appear in a seam. They still have to be
 * declared and still have to be provided, and the shapes used there are narrow:
 * `bundle().NAME` and `const live = bundle()` followed by `live.NAME`.
 *
 * @param {string} source - the chunk's text.
 * @returns {string[]} read names, in source order.
 */
export function lateBorrows (source) {
  const names = []
  const add = (name) => { if (!names.includes(name)) names.push(name) }
  for (const match of source.matchAll(/bundle\(\)\.([A-Za-z_$][\w$]*)/gu)) add(match[1])
  const aliases = [...source.matchAll(/(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*bundle\(\)/gu)].map((match) => match[1])
  for (const alias of aliases) {
    const read = new RegExp(`\\b${alias}\\.([A-Za-z_$][\\w$]*)`, 'gu')
    for (const match of source.matchAll(read)) add(match[1])
  }
  return names
}

/** Split a destructuring body (or a quoted name list) into bare names, dropping comments. */
function splitNames (body) {
  const names = []
  for (const raw of body.replace(/\/\/[^\n]*/gu, '\n').split(',')) {
    const token = raw.trim().replace(/^'([^']*)'$/u, '$1')
    if (/^[A-Za-z_$][\w$]*$/u.test(token) && !names.includes(token)) names.push(token)
  }
  return names
}

/**
 * The `@chunk` marker a chunk carries in its header, or null.
 *
 * The marker is the human-readable half of the declaration; the constant below
 * it is the machine-readable half. Comparing the marker with the file name is
 * what makes a copy-pasted chunk header (the real way these drift) a red check.
 *
 * @param {string} source - the chunk's text.
 * @returns {string|null} the declared file name.
 */
export function chunkMarker (source) {
  return /@chunk (client\.[\w.-]+\.js)/u.exec(source)?.[1] ?? null
}

/**
 * The chunk's `CHUNK` constant, or null when it does not declare one.
 *
 * @param {string} source - the chunk's text.
 * @returns {{name: string, borrows: string[]}|null} the declaration.
 */
export function chunkDeclaration (source) {
  const block = /const CHUNK = Object\.freeze\(\{([\s\S]*?)\n {4}\}\)\n/u.exec(source)?.[1]
  if (block === undefined) return null
  const name = /name: '([^']+)'/u.exec(block)?.[1]
  const borrows = splitNames(/borrows: Object\.freeze\(\[([\s\S]*?)\]\)/u.exec(block)?.[1] ?? '')
  if (name === undefined) return null
  return { name, borrows }
}

/**
 * The names an ES module exports: `export { a, b }` blocks and named
 * `export const/let/var/function/class NAME` declarations.
 *
 * @param {string} source - the module text.
 * @returns {string[]} exported names, in source order.
 */
function esmExportNames (source) {
  const names = []
  const add = (name) => { if (/^[A-Za-z_$][\w$]*$/u.test(name) && !names.includes(name)) names.push(name) }
  for (const match of source.matchAll(/^ {4}export \{([\s\S]*?)\n {4}\}/gmu)) {
    for (const piece of match[1].split(',')) {
      const token = piece.trim()
      if (token === '') continue
      const parts = token.split(/\s+as\s+/u)
      add(parts[parts.length - 1].trim())
    }
  }
  for (const match of source.matchAll(/^ {4}export (?:async )?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gmu)) {
    add(match[1])
  }
  return names
}

/**
 * The names a migrated entry re-exports from its domain modules.
 *
 * Plain `export { … }` blocks inside a module are internal to that module; only
 * the entry's `export { … } from './…'` blocks are the bundle's public exports.
 *
 * @param {string} source - the concatenated bundle source.
 * @returns {string[]} exported names, in source order.
 */
function reExportNames (source) {
  const names = []
  const add = (name) => { if (/^[A-Za-z_$][\w$]*$/u.test(name) && !names.includes(name)) names.push(name) }
  for (const match of source.matchAll(/^ {4}export \{([^{}]*)\n {4}\} from '[^']+'/gmu)) {
    for (const piece of match[1].split(',')) {
      const token = piece.trim()
      if (token === '') continue
      const parts = token.split(/\s+as\s+/u)
      add(parts[parts.length - 1].trim())
    }
  }
  return names
}

/**
 * The names a chunk hands back to the bundle.
 *
 * Two shapes exist and both are covered: one `Object.assign(exports, {…})`
 * block, and plain `exports.NAME = NAME` lines. `CHUNK` is excluded — it is the
 * declaration, not a value a consumer should copy.
 *
 * @param {string} source - the chunk's text.
 * @returns {string[]} exported names.
 */
export function providedNames (source) {
  const names = []
  const add = (name) => { if (name !== 'CHUNK' && !names.includes(name)) names.push(name) }
  const block = /Object\.assign\(exports, \{([\s\S]*?)\n {4}\}\)/u.exec(source)?.[1] ?? ''
  for (const line of block.split('\n')) {
    const name = line.replace(/\/\/.*$/u, '').trim().replace(/,$/u, '')
    if (/^[A-Za-z_$][\w$]*$/u.test(name)) add(name)
  }
  for (const match of source.matchAll(/^ {4}(?: {2})?exports\.([A-Za-z_$][\w$]*) =/gmu)) add(match[1])
  for (const name of esmExportNames(source)) add(name)
  return names
}

/**
 * The names the bundle's exports block lists (the seam a chunk destructures).
 *
 * @param {string} source - `lib/client/client.js`.
 * @returns {string[]} exported names.
 */
export function bundleExportedNames (source) {
  const block = /Object\.assign\(exports, \{([\s\S]*?)\n {4}\}\)/u.exec(source)?.[1] ?? ''
  const names = []
  for (const line of block.split('\n')) {
    const name = line.replace(/\/\/.*$/u, '').trim().replace(/,$/u, '')
    if (/^[A-Za-z_$][\w$]*$/u.test(name)) names.push(name)
  }
  for (const name of reExportNames(source)) if (!names.includes(name)) names.push(name)
  return names
}

/**
 * The boot manifest, evaluated the way the page evaluates it.
 *
 * The real `bootLevels()` runs here instead of a re-implementation, so the check
 * and the loader cannot disagree about what "solvable" means.
 *
 * @returns {{CHUNKS: object, bootLevels: Function}|null} the manifest exports.
 */
export function readManifest () {
  let registration
  const sandbox = {
    window: { __ModuleLoader__: { load: (value) => { registration = value } } },
  }
  vm.runInNewContext(clientSource(MANIFEST_FILE), sandbox, { filename: MANIFEST_FILE })
  if (registration === undefined) return null
  const exports = registration.factory(() => { throw new Error('the manifest chunk must not require anything') })
  return { CHUNKS: exports.CHUNKS, bootLevels: exports.bootLevels, unmetBorrows: exports.unmetBorrows }
}

/** The name→loader entries inside `loadBootChunks`'s fetcher table. */
export function bundleFetchers (source) {
  return [...source.matchAll(/\['(client\.[\w.-]+\.js)', (\w+Module)\]/gu)]
    .map((match) => ({ chunk: match[1], loader: match[2] }))
}

/** The chunk a `const xModule = () => require.async('./client.x.js')` names. */
export function loaderTargets (source) {
  const targets = new Map()
  for (const match of source.matchAll(/const (\w+Module) = \(\) => require\.async\('\.\/(client\.[\w.-]+\.js)'\)/gu)) {
    targets.set(match[1], match[2])
  }
  return targets
}

/**
 * Check every declaration, the graph, and the bundle's fetcher table.
 *
 * @returns {{ok: boolean, problems: Array<{file: string, message: string}>, levels: string[][], boot: string[]}} the verdict.
 */
export function checkClientDeps () {
  const problems = []
  const fail = (file, message) => problems.push({ file, message })
  const bundle = bundleSource()
  const exported = new Set(bundleExportedNames(bundle))
  const files = clientChunkFiles()

  const providedBy = new Map()
  const declarations = new Map()
  for (const file of files) {
    const source = clientSource(file)
    const provided = providedNames(source)
    for (const name of provided) {
      if (providedBy.has(name)) fail(file, `${name} is also provided by ${providedBy.get(name)}`)
      else providedBy.set(name, file)
    }
    const declaration = chunkDeclaration(source)
    if (declaration === null) {
      fail(file, 'no `const CHUNK = Object.freeze({ name, borrows })` declaration')
      continue
    }
    declarations.set(file, declaration)
    if (chunkMarker(source) !== file) {
      fail(file, `the @chunk marker says ${JSON.stringify(chunkMarker(source))}, not ${JSON.stringify(file)}`)
    }
    if (declaration.name !== file) {
      fail(file, `CHUNK.name is ${JSON.stringify(declaration.name)}, not ${JSON.stringify(file)}`)
    }
    const actual = [...seamBorrows(source), ...lateBorrows(source)]
    for (const name of actual) {
      if (!declaration.borrows.includes(name)) {
        fail(file, `borrows ${name} from the bundle but does not declare it`)
      }
    }
    for (const name of declaration.borrows) {
      if (!actual.includes(name)) {
        fail(file, `declares a borrow of ${name}, which no seam or call-time read uses`)
      }
    }
  }

  // Every borrowed name has to come from somewhere. The bundle's exports block
  // is the seam a chunk destructures; a chunk without an owner is a typo or a
  // provider that was moved without its borrowers.
  const parseErrors = []
  for (const [file, declaration] of declarations) {
    for (const name of declaration.borrows) {
      if (exported.has(name) || providedBy.has(name)) continue
      const message = `borrows ${name}, which neither the bundle exports nor any chunk provides`
      parseErrors.push({ file, message })
    }
  }
  problems.push(...parseErrors)

  const manifest = readManifest()
  if (manifest === null) {
    fail(MANIFEST_FILE, 'does not register a factory with window.__ModuleLoader__.load')
    return { ok: false, problems, levels: [], boot: [], lazy: [] }
  }
  const declared = Object.keys(manifest.CHUNKS)
  const boot = declared.filter((name) => manifest.CHUNKS[name].boot !== false)
  const lazy = declared.filter((name) => manifest.CHUNKS[name].boot === false)
  let levels = []
  try {
    levels = manifest.bootLevels(manifest.CHUNKS)
  } catch (error) {
    fail(MANIFEST_FILE, String(error?.message ?? error))
    return { ok: false, problems, levels: [], boot, lazy }
  }

  for (const name of declared) {
    if (!files.includes(name)) {
      fail(MANIFEST_FILE, `declares ${name}, which is not a chunk file`)
      continue
    }
    const declaration = declarations.get(name)
    if (declaration === undefined) continue
    const entry = manifest.CHUNKS[name]
    const declaredBorrows = entry.borrows ?? []
    // A set comparison: the manifest's order is for a reader, while the chunk's
    // is the order its code happens to read in. Only membership is a fact.
    const sortedDeclared = [...declaredBorrows].sort().join(',')
    const sortedChunk = [...declaration.borrows].sort().join(',')
    if (sortedDeclared !== sortedChunk) {
      fail(MANIFEST_FILE, `${name} declares borrows ${JSON.stringify(declaredBorrows)}, the chunk says ${JSON.stringify(declaration.borrows)}`)
    }
    if (entry.boot !== true && entry.boot !== false) {
      fail(MANIFEST_FILE, `${name} does not say whether it is boot or lazy (boot: true | false)`)
    }
    // A lazy chunk is fetched by a gesture, so it has no place in an order. An
    // `after` here would be a claim about a moment nothing defines.
    if (entry.boot === false && (entry.after ?? []).length > 0) {
      fail(MANIFEST_FILE, `${name} is lazy, so it must not declare an ordering (after)`)
    }
  }

  // A lazy chunk that no part fetches is a file nobody can reach: the manifest
  // would claim a chunk exists while no gesture ever asks for it. The fetch is a
  // static `require.async('./name')`, so it is greppable across every part.
  const parts = [bundle, ...files.map((file) => clientSource(file))]
  for (const name of lazy) {
    const fetchedBy = parts.some((source) => source.includes(`require.async('./${name}')`))
    if (!fetchedBy) fail(MANIFEST_FILE, `${name} is declared lazy, but nothing fetches it with require.async`)
  }

  // The order half: a boot chunk that borrows a name owned by ANOTHER boot chunk
  // must be fetched after that chunk's batch. This is the rule the old
  // hand-written "kernel, then icons, then the rest" tried to encode, and the
  // one that produced three silent failures when a line was forgotten.
  const levelOf = new Map()
  levels.forEach((level, index) => { for (const name of level) levelOf.set(name, index) })
  for (const name of boot) {
    for (const borrow of manifest.CHUNKS[name].borrows ?? []) {
      const owner = providedBy.get(borrow)
      if (owner === undefined || owner === name) continue
      if (!levelOf.has(owner)) continue // provided by a lazy chunk: not a boot ordering fact
      if (levelOf.get(owner) >= levelOf.get(name)) {
        fail(MANIFEST_FILE, `${name} borrows ${borrow} from ${owner}, which is fetched in the same batch or later`)
      }
    }
  }

  const fetchers = bundleFetchers(bundle)
  const loaderTargetsByLoader = loaderTargets(bundle)
  const fetched = fetchers.map((entry) => entry.chunk)
  for (const entry of fetchers) {
    if (loaderTargetsByLoader.get(entry.loader) !== entry.chunk) {
      fail('lib/client/client.js', `the fetcher table maps ${entry.chunk} to ${entry.loader}, which fetches ${JSON.stringify(loaderTargetsByLoader.get(entry.loader))}`)
    }
  }
  for (const name of boot) {
    if (!fetched.includes(name)) fail('lib/client/client.js', `the manifest declares ${name} but the fetcher table does not fetch it`)
  }
  for (const name of fetched) {
    if (!boot.includes(name)) fail(MANIFEST_FILE, `${name} is fetched at boot but no manifest entry declares it`)
  }

  return { ok: problems.length === 0, problems, levels, boot, lazy }
}
