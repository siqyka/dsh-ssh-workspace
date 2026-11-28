/**
 * The ESM import graph of a set of modules, read from their source text.
 *
 * One property cannot be observed by importing a module: what the module pulls
 * in TRANSITIVELY at evaluation time. The route family imported `shellQuote`
 * from `lib/engine/engine.js` — a helper that lives in `core/shared.js` — and
 * the only visible symptom was that a test tree without `ssh2` could not import
 * the routes at all. Nothing in the routes' own source mentioned `ssh2`; the
 * edge was two modules deep.
 *
 * This is a source reader, not a resolver: it follows relative specifiers only
 * and ignores bare package ids, because an external package is a declared
 * dependency while an internal edge is what "the route layer must not reach the
 * engine" is a claim about. Comments and strings are skipped so a JSDoc
 * `{import('../x.js').Type}` (which erases at runtime) is not mistaken for an
 * edge.
 *
 * @module tests/support/module-graph
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

/**
 * The character ranges of a module's comments.
 *
 * @param {string} source - one module.
 * @returns {Array<[number, number]>} half-open ranges.
 */
function commentRanges (source) {
  const ranges = []
  let index = 0
  let quote = null
  while (index < source.length) {
    const character = source[index]
    const next = source[index + 1]
    if (quote !== null) {
      if (character === '\\') { index += 2; continue }
      if (character === quote) quote = null
      index += 1
      continue
    }
    if (character === "'" || character === '"' || character === '`') { quote = character; index += 1; continue }
    if (character === '/' && next === '/') {
      const start = index
      const end = source.indexOf('\n', index)
      index = end < 0 ? source.length : end
      ranges.push([start, index])
      continue
    }
    if (character === '/' && next === '*') {
      const start = index
      const end = source.indexOf('*/', index + 2)
      index = end < 0 ? source.length : end + 2
      ranges.push([start, index])
      continue
    }
    index += 1
  }
  return ranges
}

/**
 * The relative specifiers a module actually imports or re-exports.
 *
 * @param {string} source - one module.
 * @returns {string[]} the specifiers, duplicates kept.
 */
export function relativeImports (source) {
  const ranges = commentRanges(source)
  const inComment = (index) => ranges.some(([start, end]) => index >= start && index < end)
  const found = []
  for (const match of source.matchAll(/(?:^|\n)\s*(?:import|export)\b[\s\S]*?\bfrom\s*'([^']+)'/gu)) {
    if (inComment(match.index)) continue
    found.push(match[1])
  }
  for (const match of source.matchAll(/(?:import\s*\(|require\s*\()\s*'([^']+)'\s*\)/gu)) {
    if (inComment(match.index)) continue
    found.push(match[1])
  }
  return found.filter(specifier => specifier.startsWith('.'))
}

/**
 * Resolve an internal specifier the way Node would for a `.js` module.
 *
 * @param {string} fromFile - the importing module, absolute.
 * @param {string} specifier - a relative specifier.
 * @returns {string|undefined} the imported file, when it exists.
 */
export function resolveInternal (fromFile, specifier) {
  const candidate = path.resolve(path.dirname(fromFile), specifier)
  if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  if (existsSync(`${candidate}.js`) && statSync(`${candidate}.js`).isFile()) return `${candidate}.js`
  const index = path.join(candidate, 'index.js')
  if (existsSync(index)) return index
  return undefined
}

/**
 * Walk the import graph from a set of entry files.
 *
 * @param {string[]} entries - absolute module paths.
 * @returns {{files: string[], edges: Map<string, string[]>, missing: Array<{from: string, specifier: string}>}}
 *   every module reached, its resolved edges, and internal specifiers that did
 *   not resolve to a file (reported rather than ignored: an unresolvable edge
 *   would make a "does not reach X" claim rest on a broken walk).
 */
export function walkImports (entries) {
  const edges = new Map()
  const missing = []
  const queue = [...entries]
  while (queue.length > 0) {
    const file = queue.shift()
    if (edges.has(file)) continue
    let source
    try {
      source = readFileSync(file, 'utf8')
    } catch (error) {
      throw new Error(`module-graph: cannot read ${file} (${error.code ?? error.message})`)
    }
    const resolved = []
    for (const specifier of relativeImports(source)) {
      const target = resolveInternal(file, specifier)
      if (target === undefined) {
        missing.push({ from: file, specifier })
        continue
      }
      resolved.push(target)
      if (!edges.has(target)) queue.push(target)
    }
    edges.set(file, resolved)
  }
  return { files: [...edges.keys()], edges, missing }
}

/**
 * Whether one module is reachable from any entry, and through which chain.
 *
 * @param {string[]} entries - absolute entry modules.
 * @param {string} target - absolute module that must NOT be reachable.
 * @returns {{reachable: boolean, chain: string[]|null, missing: Array<object>}}
 *   the verdict plus the shortest chain proving it.
 */
export function reaches (entries, target) {
  const { edges, missing } = walkImports(entries)
  const wanted = path.resolve(target)
  if (edges.has(wanted) === false && !entries.some(entry => path.resolve(entry) === wanted)) {
    return { reachable: false, chain: null, missing }
  }
  const parents = new Map()
  const queue = [...entries]
  const seen = new Set(queue.map(entry => path.resolve(entry)))
  let found = false
  while (queue.length > 0) {
    const file = queue.shift()
    if (path.resolve(file) === wanted) { found = true; break }
    for (const next of edges.get(file) ?? []) {
      if (seen.has(next)) continue
      seen.add(next)
      parents.set(next, file)
      queue.push(next)
    }
  }
  if (!found) return { reachable: false, chain: null, missing }
  const chain = []
  let current = path.resolve(target)
  while (current !== undefined) {
    chain.unshift(current)
    current = parents.get(current)
  }
  return { reachable: true, chain, missing }
}
