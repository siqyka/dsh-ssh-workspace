/**
 * Shared layout of the browser client sources and their generated bundles.
 *
 * Chrome (the extension host) loads `lib/client/client.js` and the sibling
 * `client.*.js` chunks, so those output paths stay fixed. Their authoritative
 * source lives under `src/client/<part>/`; a chunk that has not been migrated
 * yet still has `lib/client/client.<part>.js` as its one source of truth.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

export const CLIENT_SRC_DIR = 'src/client'
export const ENTRY_DIR = 'entry'
export const CLIENT_OUTPUT_DIR = 'lib/client'

const PART_OUTPUT_RE = /^client\.([\w.-]+)\.js$/u
const RAW_OUTPUTS = {
  'client.chunks.js': 'chunks.js',
  'client.markdown-worker.js': 'markdown-worker.js',
}

/** Directory name in `src/client/` that produces a given output file name. */
export function dirForOutputName(outputName) {
  if (outputName === 'client.js') return ENTRY_DIR
  const match = PART_OUTPUT_RE.exec(outputName)
  return match ? match[1] : null
}

/** Output file name in `lib/client/` produced by a given source directory. */
export function outputNameForDir(dir) {
  return dir === ENTRY_DIR ? 'client.js' : `client.${dir}.js`
}

/** Every `.js` module file in a source directory, in the fallback order. */
function discoverModuleFiles(root, dir) {
  const base = path.join(root, CLIENT_SRC_DIR, dir)
  if (!existsSync(base)) return []
  const files = []
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && entry.name.endsWith('.js')) files.push(full)
    }
  }
  walk(base)
  const relative = (file) => path.relative(base, file).split(path.sep).join('/')
  files.sort((a, b) => {
    const ra = relative(a)
    const rb = relative(b)
    if (ra === 'index.js') return -1
    if (rb === 'index.js') return 1
    return ra < rb ? -1 : ra > rb ? 1 : 0
  })
  return files.map(relative)
}

/**
 * The explicit `@source-order` manifest of a part, when it has one.
 *
 * The manifest lives in the part's `index.js` doc block. Parsing it here keeps
 * every reader (build, map, dependency check, tests) on one ordering rule.
 */
export function sourceOrderOf(root, dir) {
  const index = path.join(root, CLIENT_SRC_DIR, dir, 'index.js')
  if (!existsSync(index)) return null
  const source = readFileSync(index, 'utf8').replace(/\r\n/gu, '\n')
  const block = /\/\*\*[\s\S]*?@source-order\b[\s\S]*?\*\//u.exec(source)
  if (block === null) return null
  const lines = block[0].split('\n')
  const marker = lines.findIndex(line => line.includes('@source-order'))
  const entries = []
  for (const line of lines.slice(marker + 1)) {
    if (line.includes('*/')) break
    const cleaned = line.replace(/^\s*\*\s?/u, '').trim()
    if (cleaned !== '') entries.push(cleaned)
  }
  return entries
}

/** List the `.js` module files of a source directory, manifest order first. */
export function listModuleFiles(root, dir) {
  const base = path.join(root, CLIENT_SRC_DIR, dir)
  const files = discoverModuleFiles(root, dir)
  if (files.length === 0) return []
  const order = sourceOrderOf(root, dir)
  const names = order ?? files
  return names.map(relative => path.join(base, relative))
}

/**
 * Validate every explicit source-order manifest.
 *
 * A manifest is only useful if it is complete and truthful: every entry must
 * exist, every module must be listed, `index.js` must be first and no entry may
 * repeat. Without this check a missing file would silently shorten the bundle.
 */
export function checkSourceOrders(root) {
  const base = path.join(root, CLIENT_SRC_DIR)
  if (!existsSync(base)) return { ok: true, parts: [], problems: [] }
  const problems = []
  const parts = []
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = entry.name
    const order = sourceOrderOf(root, dir)
    if (order === null) continue
    const actual = discoverModuleFiles(root, dir)
    const label = `${CLIENT_SRC_DIR}/${dir}/index.js`
    if (order.length === 0) problems.push({ file: label, message: '@source-order lists no modules' })
    if (order[0] !== 'index.js') problems.push({ file: label, message: 'index.js must be the first entry' })
    if (new Set(order).size !== order.length) problems.push({ file: label, message: 'duplicate entries' })
    for (const name of order) {
      if (!actual.includes(name)) problems.push({ file: label, message: `missing module: ${name}` })
    }
    for (const name of actual) {
      if (!order.includes(name)) problems.push({ file: label, message: `unlisted module: ${name}` })
    }
    parts.push({ dir, order, actual })
  }
  return { ok: problems.length === 0, parts, problems }
}

/** Every migrated part directory under `src/client/` that has module files. */
export function migratedParts(root) {
  const base = path.join(root, CLIENT_SRC_DIR)
  const parts = []
  if (!existsSync(base)) return parts
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = entry.name
    const files = listModuleFiles(root, dir)
    if (files.length === 0) continue
    parts.push({ dir, outputName: outputNameForDir(dir), files })
  }
  parts.sort((a, b) => (a.outputName < b.outputName ? -1 : a.outputName > b.outputName ? 1 : 0))
  return parts
}

/** Concatenate a migrated part's modules into one top-level ES module text. */
export function readSourceDir(root, dir) {
  const files = listModuleFiles(root, dir)
  if (files.length === 0) return null
  const texts = files.map((file) => readFileSync(file, 'utf8').replace(/\r\n/gu, '\n').replace(/\n+$/u, ''))
  return `${texts.join('\n\n')}\n`
}

/**
 * Put a source module back under the wrapper indentation the hand-written
 * bundles used. Checks and navigation that look for `const X = ...` or the
 * numbered section banners expect that four-space factory level.
 */
export function indentSource(text) {
  const source = text.replace(/\r\n/gu, '\n')
  // A line that begins inside a template literal's raw text is literal data
  // (the CSS sheet, HTML strings, markdown), not factory code. Indenting it
  // would change what the code writes; only lines that begin in code move back
  // to the hand-written wrapper's four-space level.
  const startsInTemplate = []
  const stack = [{ type: 'code', braces: 0, closeOnBrace: false }]
  let i = 0
  let previousSignificant = ''
  const keywordBeforeExpression = new Set([
    'return', 'typeof', 'void', 'delete', 'new', 'in', 'of', 'instanceof', 'throw',
    'case', 'do', 'else', 'yield', 'await',
  ])
  const recordLine = () => { startsInTemplate.push(stack[stack.length - 1].type === 'template') }
  recordLine()
  while (i < source.length) {
    const char = source[i]
    const next = source[i + 1]
    const top = stack[stack.length - 1]
    if (char === '\n') {
      i += 1
      recordLine()
      continue
    }
    if (top.type === 'template') {
      if (char === '\\') {
        if (source[i + 1] === '\n') {
          i += 2
          recordLine()
        } else {
          i += 2
        }
        continue
      }
      if (char === '`') { stack.pop(); previousSignificant = '`'; i += 1; continue }
      if (char === '$' && next === '{') {
        stack.push({ type: 'code', braces: 0, closeOnBrace: true })
        i += 2
        previousSignificant = '{'
        continue
      }
      i += 1
      continue
    }
    // Code state: comments, strings, regex literals and template literals.
    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', i)
      i = end < 0 ? source.length : end
      continue
    }
    if (char === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      const stop = end < 0 ? source.length : end + 2
      for (let k = i; k < stop; k += 1) if (source[k] === '\n') recordLine()
      i = stop
      continue
    }
    if (char === "'" || char === '"') {
      i += 1
      while (i < source.length && source[i] !== char) {
        if (source[i] === '\\') i += 2
        else i += 1
      }
      i += 1
      previousSignificant = 'string'
      continue
    }
    if (char === '`') {
      stack.push({ type: 'template' })
      i += 1
      continue
    }
    if (char === '/') {
      const regexAllowed = previousSignificant === '' ||
        /^[({[,;:=!&|?+\-*%<>~^]$/u.test(previousSignificant) ||
        previousSignificant === '=>' || keywordBeforeExpression.has(previousSignificant)
      if (regexAllowed) {
        i += 1
        let inClass = false
        while (i < source.length) {
          const r = source[i]
          if (r === '\\') { i += 2; continue }
          if (r === '[') inClass = true
          else if (r === ']') inClass = false
          else if (r === '/' && !inClass) { i += 1; break }
          else if (r === '\n') break
          i += 1
        }
        while (i < source.length && /[a-z]/iu.test(source[i])) i += 1
        previousSignificant = 'regex'
        continue
      }
    }
    if (/\s/u.test(char)) { i += 1; continue }
    // Word tokens update the "can a regex start here" hint.
    if (/[A-Za-z0-9_$]/u.test(char)) {
      const start = i
      while (i < source.length && /[A-Za-z0-9_$]/u.test(source[i])) i += 1
      previousSignificant = source.slice(start, i)
      continue
    }
    if (top.closeOnBrace) {
      if (char === '{') top.braces += 1
      else if (char === '}') {
        if (top.braces === 0) {
          stack.pop()
          previousSignificant = '}'
          i += 1
          continue
        }
        top.braces -= 1
      }
    }
    previousSignificant = source.slice(i, i + 2) === '=>' ? (i += 2, '=>') : (i += 1, char)
  }
  const lines = source.split('\n')
  return lines
    .map((line, index) => (line === '' || startsInTemplate[index] === true ? line : `    ${line}`))
    .join('\n')
}

/**
 * Read one part as it would be seen inside its factory wrapper:
 * migrated sources are indented to factory level, unmigrated files are
 * already at that level and returned as they are.
 */
export function readPartSource(root, outputName) {
  const raw = RAW_OUTPUTS[outputName]
  if (raw !== undefined) {
    const file = path.join(root, CLIENT_SRC_DIR, raw)
    if (existsSync(file)) return readFileSync(file, 'utf8').replace(/\r\n/gu, '\n')
  }
  const dir = dirForOutputName(outputName)
  if (dir !== null) {
    const source = readSourceDir(root, dir)
    if (source !== null) return indentSource(source)
  }
  const legacy = path.join(root, CLIENT_OUTPUT_DIR, outputName)
  if (!existsSync(legacy)) return null
  return readFileSync(legacy, 'utf8').replace(/\r\n/gu, '\n')
}
