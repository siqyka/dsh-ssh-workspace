/**
 * Syntax-check every module this package ships or runs.
 *
 * `node --check` only parses; it never executes, imports or resolves anything.
 * That makes it the one check that is safe to run against a module whose peers
 * are not installed — which is exactly the situation in a bare checkout and in
 * CI, where the `@deepseek-ai/*` tree is deliberately absent.
 *
 * Scope is deliberate:
 *  - `lib/` and `scripts/` are shipped or run by users;
 *  - `tests/` is not shipped, but a syntax error there turns a suite into a
 *    crash in CI, and the crash is easy to mistake for a real failure.
 *
 * The CI workflow used to inline a `for f in lib/*.js` loop. It now calls this
 * script so the file list lives in one place instead of three (ci.yml,
 * release.yml and docs/development.md all describe the same command).
 *
 * Run: node scripts/lint.mjs
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Directories whose `.js` / `.mjs` files must parse. */
const DIRECTORIES = ['lib', 'scripts', 'tests']

/**
 * Every module file under the given directories, in a stable order.
 *
 * Recursive on purpose: `lib/routes/` holds route modules and `tests/support/`
 * holds the shared doubles, and a top-level-only walk silently skipped eleven
 * of the latter. A syntax error in a file this never looked at turns into a
 * crash at runtime, or into a suite that fails for a reason that looks like
 * anything but a typo.
 *
 * @returns {{ files: string[], absent: string[] }} the module paths (relative to
 *   the repository root) and the roots that are not in this tree at all.
 */
function moduleFiles () {
  const files = []
  const absent = []
  /** @param {string} directory - relative to the root. */
  const walk = (directory) => {
    let entries
    try {
      entries = readdirSync(path.join(root, directory), { withFileTypes: true })
    } catch (error) {
      // A published tarball ships `lib/` only, so an ABSENT root is expected —
      // but it is REPORTED, because "lint passed" over a tree that has no
      // `tests/` is a different claim from "lint passed over all of it". What
      // must not pass at all is a root that exists and cannot be read: the
      // count would be silently short with no mention of it.
      if (error.code === 'ENOENT') {
        absent.push(directory)
        return
      }
      throw new Error(`lint: cannot list ${directory} — the module count would be silently short (${error.code ?? error.message})`)
    }
    for (const entry of entries) {
      const relative = `${directory}/${entry.name}`
      // `node_modules` can appear under `tests/` when a fixture installs a
      // package; its files are not ours to check.
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(relative)
        continue
      }
      if (!entry.isFile()) continue
      if (!/\.(?:js|mjs)$/u.test(entry.name)) continue
      files.push(relative)
    }
  }
  for (const directory of DIRECTORIES) walk(directory)
  return { files: files.sort(), absent }
}

const { files, absent } = moduleFiles()
if (absent.length > 0) {
  console.log(`lint: skipped ${absent.length} directory root(s) absent from this tree: ${absent.join(', ')}`)
}
if (files.length === 0) {
  console.error('lint: no module files found — the directory list is probably wrong')
  process.exit(1)
}

const broken = []
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', path.join(root, file)], { stdio: 'pipe' })
  } catch (error) {
    // `--check` writes the syntax error (with its line and column) to stderr.
    const detail = String(error.stderr ?? error.message).trim()
    broken.push({ file, detail })
  }
}

if (broken.length > 0) {
  for (const { file, detail } of broken) {
    console.log(`FAIL ${file}`)
    for (const line of detail.split(/\r?\n/u)) console.log(`  ${line}`)
  }
  console.log(`\n${broken.length} of ${files.length} module(s) failed to parse`)
  process.exit(1)
}

/**
 * Dependency-direction rules, checked against the source text.
 *
 * `node --check` proves a file parses; it cannot see WHERE a name comes from.
 * The route layer once imported `shellQuote` from `lib/engine/engine.js` — a
 * function that lives in `core/shared.js` — so every suite that only wanted the
 * routes had to satisfy the engine's `requirePeer('ssh2')` at module load. The
 * import type-checked, the routes worked, and the coupling was invisible until
 * a test tree without ssh2 could not import the routes at all.
 *
 * The rule is about direction, not about the specific symbol: `routes/` may
 * depend on `core/`, the surfaces and the kits, but never on the engine module
 * (whose evaluation opens the SSH layer). `lib/engine/git-history.js` and
 * friends are separate modules and stay allowed.
 */
const FORBIDDEN_IMPORTS = [
  {
    from: 'lib/routes/',
    specifier: /(?:^|\/)engine\/engine\.js$/u,
    why: 'importing the engine makes the whole SSH layer (including requirePeer(\'ssh2\')) part of the route module graph; take the helper from its defining module instead',
  },
]

/**
 * The character ranges of a module's comments.
 *
 * The dependency-direction rule must not fire on documentation: a JSDoc
 * `@property {import('../engine/engine.js').SshWorkspaceEngine}` is a TYPE
 * reference that erases at runtime, and the rule is about what the module
 * actually loads. This is a small scanner rather than a regex because `//` also
 * appears inside string literals (URLs), and a comment stripper that mangles a
 * string can hide the very import it is looking for.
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

/** Every runtime `from '<specifier>'` in a module's source, with its line. */
function importSpecifiers (source) {
  const ranges = commentRanges(source)
  const inComment = (index) => ranges.some(([start, end]) => index >= start && index < end)
  const found = []
  const pattern = /(?:^|\n)([ \t]*)(?:import|export)\b[\s\S]*?\bfrom\s*'([^']+)'/gu
  for (const match of source.matchAll(pattern)) {
    if (inComment(match.index)) continue
    found.push({ line: source.slice(0, match.index).split('\n').length, specifier: match[2] })
  }
  // `import('./x.js')` and `require('./x.js')` are the same edge.
  for (const match of source.matchAll(/(?:import\s*\(|require\s*\()\s*'([^']+)'\s*\)/gu)) {
    if (inComment(match.index)) continue
    found.push({ line: source.slice(0, match.index).split('\n').length, specifier: match[1] })
  }
  return found
}

const violations = []
for (const rule of FORBIDDEN_IMPORTS) {
  for (const file of files) {
    if (!file.startsWith(rule.from)) continue
    const source = readFileSync(path.join(root, file), 'utf8')
    for (const { line, specifier } of importSpecifiers(source)) {
      if (!specifier.startsWith('.')) continue
      const resolved = path.relative(root, path.resolve(path.dirname(path.join(root, file)), specifier)).split(path.sep).join('/')
      if (rule.specifier.test(resolved)) violations.push({ file, line, specifier, why: rule.why })
    }
  }
}

if (violations.length > 0) {
  for (const violation of violations) {
    console.log(`FAIL ${violation.file}:${violation.line} imports ${violation.specifier}`)
    console.log(`  ${violation.why}`)
  }
  console.log(`\n${violations.length} import(s) break a dependency-direction rule`)
  process.exit(1)
}

console.log(`all ${files.length} modules parse (${DIRECTORIES.join(', ')}), dependency direction ok`)
