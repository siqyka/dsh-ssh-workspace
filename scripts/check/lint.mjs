/**
 * Syntax-check every module this package ships or runs.
 *
 * `node --check` only parses; it never executes, imports or resolves anything.
 * That makes it the one check that is safe to run against a module whose peers
 * are not installed — which is exactly the situation in a bare checkout and in
 * CI, where the `@deepseek-ai/*` tree is deliberately absent.
 *
 * Scope is deliberate:
 *  - `src/` is the hand-written runtime source; `scripts/` is run by users;
 *  - `tests/` is not shipped, but a syntax error there turns a suite into a
 *    crash in CI, and the crash is easy to mistake for a real failure.
 *
 * The CI workflow used to inline a `for f in lib/*.js` loop. It now calls this
 * script so the file list lives in one place instead of three (ci.yml,
 * release.yml and docs/development.md all describe the same command).
 *
 * Run: node scripts/check/lint.mjs
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/** Directories whose `.js` / `.mjs` files must parse. */
const DIRECTORIES = ['src', 'scripts', 'tests']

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
    from: 'src/routes/',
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

/**
 * Undefined call targets, checked without a parser.
 *
 * `node --check` proves a file parses; it does not prove the file can RUN. A
 * call to a name that is never bound parses perfectly and throws
 * `ReferenceError` the first time control reaches it — and if that line is
 * inside a retry branch, the throw happens exactly when the code is already in
 * trouble. This is not hypothetical: `lib/hosts/store.js` shipped
 * `sleepSync(10)` in the `EEXIST` retry of the secret-key creation, with
 * `sleepSync` neither defined nor imported in that module. The retry was the
 * recovery path for a two-process first use, so the loser of the race died on
 * a `ReferenceError` instead of retrying. Every suite passed, because the race
 * is timing-dependent and rarely loses; `--check` passed, because the syntax
 * was fine.
 *
 * There is no `no-undef` here other than this, and there cannot be a real
 * scope analyser: this script must run in a bare checkout and in CI, where no
 * `@deepseek-ai/*` peer (and no lint dependency) is installed, and it must
 * never import the modules it inspects. So the check is deliberately narrow
 * and deliberately over-inclusive about what counts as a binding:
 *
 *   - it only looks at CALL position — a bare identifier followed by `(`, or
 *     by `?.(`. A name used without being called (`return missing`) is not
 *     reported; catching that needs real scope analysis and would need to
 *     understand every `with`-like escape hatch.
 *   - the binding set is built by pattern (imports, declarations, function and
 *     class names, parameters, catch bindings, `name =` assignment). It
 *     over-collects rather than under-collects: `if (x) {` contributes `x`, so
 *     an undefined `x` slips through. That is the trade this check makes — it
 *     must never fail on a clean tree, because a lint that cries wolf gets
 *     skipped.
 *   - method definitions (`foo () {`) and `function foo (` are skipped as call
 *     sites, since the name is being bound there, not called.
 *
 * The one thing it does catch reliably is the shape that actually shipped: a
 * helper that is referenced in a branch and defined nowhere.
 */

/**
 * Whether the `/` at `index` opens a regular-expression literal.
 *
 * Masking a regex is required because the tree is full of them and they read
 * exactly like calls: `/\b(?:function|class)\s+(\w+)/gu` contains `class(`
 * and `(\w)(` shapes, and a test that formats a file with `\b(...)` produced a
 * report about a call to `b()`. The rule is the standard one: a `/` is a
 * division when what precedes it can END an expression (a name, a literal, `)`,
 * `]`), and a regex when it cannot (`(`, `=`, `,`, `return`, …). Getting this
 * wrong toward "regex" only masks more text, which can hide a real finding;
 * getting it wrong toward "division" reports a regex as code. The lookback is
 * therefore deliberately short and only claims division for the unambiguous
 * cases.
 *
 * @param {string} code - masked source.
 * @param {number} index - the `/`.
 * @returns {boolean} true for a regex literal.
 */
function startsRegex (code, index) {
  let cursor = index - 1
  while (cursor >= 0 && /\s/u.test(code[cursor])) cursor -= 1
  if (cursor < 0) return true
  const previous = code[cursor]
  // A name or a closing bracket ends an expression, so `/` divides.
  if (/[\w$)\]]/u.test(previous)) {
    // ...unless the name is a keyword that cannot end one.
    const word = /([A-Za-z_$][\w$]*)$/u.exec(code.slice(Math.max(0, cursor - 15), cursor + 1))
    return word !== null && /^(?:return|typeof|instanceof|in|of|new|delete|void|case|do|else|yield|await)$/u.test(word[1])
  }
  // `}` is ambiguous (block end vs object literal end); treat it as division,
  // the conservative choice.
  return previous !== '}'
}

/**
 * A copy of `source` with comments and string/template CONTENTS blanked out.
 *
 * Same length, same line breaks, so an offset into the result is an offset into
 * the file and a reported line number is the real one. Blanking is what keeps
 * a call written inside a message (`'call foo() first'`), inside the CSS
 * template in `lib/client/client.styles.js`, or inside a regex from being read
 * as code. Template literals are blanked including their `${...}` expressions,
 * which costs detection inside an interpolation and buys certainty outside it.
 *
 * @param {string} source - one module, as read.
 * @returns {string} the masked copy.
 */
function maskedSource (source) {
  const chars = source.split('')
  /** @param {number} index - mask one character unless it is a line break. */
  const mask = (index) => {
    if (index < chars.length && chars[index] !== '\n' && chars[index] !== '\r') chars[index] = ' '
  }
  // Frames: 'root' is code at the top level, 'template' is literal text. A
  // `${` pushes a fresh code frame whose matching `}` pops back to the literal.
  // The stack (rather than a pair of counters) is what makes a nested template
  // inside an interpolation end at its own backtick.
  const stack = [{ type: 'code', depth: 0, resume: null }]
  let index = 0
  while (index < chars.length) {
    const frame = stack[stack.length - 1]
    const character = chars[index]
    const next = chars[index + 1]
    if (frame.type === 'template') {
      if (character === '\\') { mask(index); mask(index + 1); index += 2; continue }
      if (character === '`') { stack.pop(); index += 1; continue }
      if (character === '$' && next === '{') {
        mask(index); mask(index + 1)
        stack.push({ type: 'code', depth: 0, resume: 'template' })
        index += 2
        continue
      }
      mask(index)
      index += 1
      continue
    }
    if (character === '/' && next === '/') {
      const end = source.indexOf('\n', index)
      const stop = end < 0 ? chars.length : end
      for (let cursor = index; cursor < stop; cursor += 1) mask(cursor)
      index = stop
      continue
    }
    if (character === '/' && next === '*') {
      const end = source.indexOf('*/', index + 2)
      const stop = end < 0 ? chars.length : end + 2
      for (let cursor = index; cursor < stop; cursor += 1) mask(cursor)
      index = stop
      continue
    }
    if (character === '/' && startsRegex(chars.join(''), index)) {
      let cursor = index + 1
      let inClass = false
      while (cursor < chars.length) {
        const inner = chars[cursor]
        if (inner === '\\') { mask(cursor); mask(cursor + 1); cursor += 2; continue }
        if (inner === '\n') break
        if (inner === '[') inClass = true
        else if (inner === ']') inClass = false
        else if (inner === '/' && !inClass) break
        mask(cursor)
        cursor += 1
      }
      index = cursor + 1
      continue
    }
    if (character === '"' || character === "'") {
      let cursor = index + 1
      while (cursor < chars.length) {
        if (chars[cursor] === '\\') { cursor += 2; continue }
        if (chars[cursor] === character) { cursor += 1; break }
        if (chars[cursor] === '\n') break
        cursor += 1
      }
      for (let inner = index + 1; inner < cursor - 1; inner += 1) mask(inner)
      index = cursor
      continue
    }
    if (character === '`') { stack.push({ type: 'template' }); index += 1; continue }
    if (character === '{') { frame.depth += 1; index += 1; continue }
    if (character === '}') {
      if (frame.depth === 0 && frame.resume === 'template') { stack.pop(); index += 1; continue }
      frame.depth = Math.max(0, frame.depth - 1)
      index += 1
      continue
    }
    index += 1
  }
  return chars.join('')
}

/** Keywords and literals that can precede `(` without being called. */
const NOT_CALLABLE = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'instanceof', 'in', 'of',
  'new', 'delete', 'void', 'await', 'yield', 'do', 'else', 'try', 'finally', 'with',
  'function', 'class', 'extends', 'case', 'throw', 'async', 'get', 'set', 'static',
  'import', 'export', 'default', 'super', 'this', 'let', 'const', 'var',
])

/**
 * Names a module may call without binding them locally.
 *
 * Deliberately the platform surface a Node module reaches for, not every
 * global: an unknown name here shows up as a lint failure, which is the point.
 */
const PLATFORM_GLOBALS = new Set([
  'Object', 'Array', 'Function', 'String', 'Number', 'Boolean', 'Symbol', 'BigInt',
  'JSON', 'Math', 'Date', 'RegExp', 'Error', 'TypeError', 'RangeError', 'SyntaxError',
  'AggregateError', 'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef',
  'Proxy', 'Reflect', 'Intl', 'globalThis', 'structuredClone', 'queueMicrotask',
  'ArrayBuffer', 'SharedArrayBuffer', 'DataView', 'Int8Array', 'Uint8Array',
  'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array',
  'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array', 'Atomics',
  'TextEncoder', 'TextDecoder', 'URL', 'URLSearchParams', 'AbortController',
  'AbortSignal', 'Buffer', 'process', 'console', 'setTimeout', 'clearTimeout',
  'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'fetch',
  'crypto', 'performance', 'isNaN', 'isFinite', 'parseInt', 'parseFloat',
  'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI',
  'require', 'module', 'exports', '__dirname', '__filename', 'escape', 'unescape',
])

/**
 * Globals a TEST file may call without binding.
 *
 * The tests are ordinary Node modules, but three of them reach for the Web API
 * on purpose: `tests/transfer/archive-smoke.mjs` builds a real `Response` to feed the
 * archive reader, and two suites evaluate a fixture with `eval` to prove what a
 * browser document does. Those are the platform surface inside a test, not a
 * missing import, and a test file is never shipped. Kept as its own set so the
 * allowance cannot leak into `lib/`.
 */
const TEST_GLOBALS = new Set(['eval', 'Response', 'Request', 'Headers', 'fetch', 'Blob'])

/** The identifier tokens of a fragment, ignoring keywords and `as`. */
function identifiersIn (fragment) {
  const found = []
  for (const match of fragment.matchAll(/[A-Za-z_$][\w$]*/gu)) {
    if (NOT_CALLABLE.has(match[0]) || match[0] === 'as') continue
    found.push(match[0])
  }
  return found
}

/**
 * The index of the `)` that closes the `(` at `open`, or -1.
 *
 * @param {string} code - masked source.
 * @param {number} open - index of the `(`.
 */
function closingParen (code, open) {
  let depth = 0
  for (let index = open; index < code.length; index += 1) {
    if (code[index] === '(') depth += 1
    else if (code[index] === ')') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

/**
 * Every name the module binds, by pattern rather than by scope.
 *
 * @param {string} code - masked source.
 * @returns {Set<string>} the candidate bindings.
 */
function boundNames (code) {
  const bound = new Set()
  const add = (name) => { if (name) bound.add(name) }

  // `import X from`, `import { a, b as c } from`, `import * as ns from`
  for (const match of code.matchAll(/\bimport\s+([\s\S]*?)\bfrom\s*['"]/gu)) {
    for (const name of identifiersIn(match[1])) add(name)
  }
  // `function name (`, `class Name`, `catch (name`
  for (const match of code.matchAll(/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)/gu)) add(match[1])
  for (const match of code.matchAll(/\bclass\s+([A-Za-z_$][\w$]*)/gu)) add(match[1])
  // `const x`, `let x`, `var x`, and every `name =` (declarator lists, default
  // parameters, plain assignment). Over-collecting on purpose.
  for (const match of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gu)) add(match[1])
  for (const match of code.matchAll(/(?:^|[^.\w$])([A-Za-z_$][\w$]*)\s*=(?!=)/gu)) add(match[1])
  // `x => ...`
  for (const match of code.matchAll(/([A-Za-z_$][\w$]*)\s*=>/gu)) add(match[1])
  // Destructured bindings: identifiers inside `{ ... }` or `[ ... ]` that sits
  // directly after a declaration keyword or after `(`/`,` in a parameter list.
  for (const match of code.matchAll(/\b(?:const|let|var)\s+([{[])/gu)) {
    const open = match.index + match[0].length - 1
    const close = code.indexOf(match[1] === '{' ? '}' : ']', open)
    if (close < 0) continue
    for (const name of identifiersIn(code.slice(open + 1, close))) add(name)
  }
  // Destructuring ASSIGNMENT, which the tests use to import lazily:
  // `;({ formatRemotePath } = await import('../lib/core/protocol.js'))`. The
  // declaration rules above never see it — there is no `const`/`let` — and the
  // `name =` rule only collects the last identifier of the list. Six files
  // assign this way, and every one of them then "called an unbound name".
  for (const match of code.matchAll(/(?:^|[;(){}])\s*(?:\{([^{}]*)\}|\[([^[\]]*)\])\s*=(?!=)/gu)) {
    for (const name of identifiersIn(match[1] ?? match[2] ?? '')) add(name)
  }
  // Parameter lists: `(...)` followed by `{` or `=>`.
  for (let index = code.indexOf('('); index >= 0; index = code.indexOf('(', index + 1)) {
    const close = closingParen(code, index)
    if (close < 0) continue
    const rest = code.slice(close + 1, close + 12).replace(/^\s+/u, '')
    const isParameters = rest.startsWith('{') || rest.startsWith('=>')
    if (!isParameters) continue
    for (const name of identifiersIn(code.slice(index + 1, close))) add(name)
  }
  return bound
}

/**
 * Whether a module is generated output rather than source.
 *
 * `lib/client/client.editor-engine.js` is emitted by
 * `scripts/build/build-editor-engine.mjs` from a tree-shaken, minified monaco bundle:
 * forty-six lines, some of them five kilobytes wide, calling helpers with
 * generated names like `kO$oiO`. It is checked in because the plugin must load
 * without a build step, but it is not ours to lint — a name there is bound by
 * the minifier's own conventions, and reading it by pattern produces hundreds
 * of meaningless failures that would drown the real one. The rule is the
 * generator's own header, not a hard-coded path, so a second generated file is
 * covered the day it appears.
 *
 * @param {string} source - the module, as read.
 * @returns {boolean} true for generated output.
 */
function isGenerated (source) {
  return /Generated by .*— do not edit/u.test(source.slice(0, 400))
}

const unbound = []

/**
 * Globals that exist in the page but not in Node.
 *
 * `lib/client/` is the browser half — those files are shipped as chunks into
 * the Web GUI and executed by the Host's module loader in a document. `Blob`,
 * `MutationObserver` and `requestAnimationFrame` are as bound there as `Object`
 * is anywhere else, and `client.markdown-worker.js` runs in a Worker where
 * `importScripts` is the platform's own loader.
 *
 * The set is scoped to that directory rather than merged into the global list
 * so the check stays meaningful where it can be: a Node module that calls
 * `requestAnimationFrame()` is a bug on the same order as the `sleepSync` one
 * — it throws the first time the line runs — and it should still be reported.
 */
const BROWSER_GLOBALS = new Set([
  'window', 'document', 'navigator', 'location', 'history', 'screen', 'localStorage',
  'sessionStorage', 'indexedDB', 'performance', 'crypto', 'fetch', 'Request',
  'Response', 'Headers', 'FormData', 'Blob', 'File', 'FileReader', 'FileList',
  'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'AbortController',
  'AbortSignal', 'Event', 'CustomEvent', 'EventTarget', 'KeyboardEvent',
  'MouseEvent', 'PointerEvent', 'DragEvent', 'ClipboardEvent', 'FocusEvent',
  'InputEvent', 'WheelEvent', 'TouchEvent', 'Node', 'Element', 'HTMLElement',
  'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLButtonElement',
  'HTMLAnchorElement', 'HTMLImageElement', 'SVGElement', 'Document', 'DocumentFragment',
  'Text', 'Comment', 'Range', 'Selection', 'NodeList', 'DOMParser', 'XMLSerializer',
  'MutationObserver', 'ResizeObserver', 'IntersectionObserver', 'PerformanceObserver',
  'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback',
  'cancelIdleCallback', 'getComputedStyle', 'matchMedia', 'scrollTo', 'scrollBy',
  'alert', 'confirm', 'prompt', 'open', 'close', 'postMessage', 'addEventListener',
  'removeEventListener', 'dispatchEvent', 'queueMicrotask', 'setTimeout', 'clearTimeout',
  'setInterval', 'clearInterval', 'structuredClone', 'atob', 'btoa', 'crypto',
  'Worker', 'SharedWorker', 'importScripts', 'self', 'globalThis', 'MessageChannel',
  'MessagePort', 'MessageEvent', 'BroadcastChannel', 'CSS', 'Image', 'Audio',
  'DOMRect', 'DOMRectReadOnly', 'DOMException', 'Path2D', 'CanvasRenderingContext2D',
  'OffscreenCanvas', 'createImageBitmap', 'FontFace', 'Notification', 'HTMLLinkElement',
  'HTMLScriptElement', 'HTMLDivElement', 'HTMLSpanElement', 'HTMLTableElement',
  'HTMLTemplateElement', 'HTMLUnknownElement', 'HTMLCollection', 'NamedNodeMap',
  'Attr', 'CharacterData', 'DocumentType', 'TreeWalker', 'NodeFilter', 'XPathResult',
  'ShadowRoot', 'CSSStyleSheet', 'StyleSheet', 'MediaQueryList', 'VisualViewport',
  'IntersectionObserverEntry', 'ResizeObserverEntry', 'MutationRecord', 'PointerEvent',
  'DOMPoint', 'DOMMatrix', 'WebSocket', 'WorkerGlobalScope',
])

for (const file of files) {
  const source = readFileSync(path.join(root, file), 'utf8')
  if (isGenerated(source)) continue
  const browser = file.startsWith('src/client/')
  const test = file.startsWith('tests/')
  const code = maskedSource(source)
  const bound = boundNames(code)
  // `[^.#\w$]` is the load-bearing part of this pattern: a call written as
  // `this.#retry()` or `this.retry()` has a `.` or a `#` immediately before the
  // name, and both mean "member of this object", not "a free name that must be
  // bound here". Leaving `#` out of the class made every private-method call in
  // the tree a failure — 83 in `lib/fs/remote-fs.js` alone.
  for (const match of code.matchAll(/(^|[^.#\w$])([A-Za-z_$][\w$]*)\s*(?:\?\.\s*)?\(/gu)) {
    const [, before, name] = match
    if (NOT_CALLABLE.has(name) || PLATFORM_GLOBALS.has(name) || bound.has(name)) continue
    if (browser && BROWSER_GLOBALS.has(name)) continue
    if (test && TEST_GLOBALS.has(name)) continue
    const open = match.index + match[0].length - 1
    const close = closingParen(code, open)
    // A name followed by `(...)` and then `{` is a definition, not a call.
    if (close >= 0 && /^\s*\{/u.test(code.slice(close + 1, close + 9))) continue
    // `function (` and arrow parameters are handled by boundNames.
    if (/function\s*\*?\s*$/u.test(before)) continue
    unbound.push({
      file,
      line: code.slice(0, match.index + before.length).split('\n').length,
      name,
    })
  }
}

if (unbound.length > 0) {
  for (const { file, line, name } of unbound) {
    console.log(`FAIL ${file}:${line} calls ${name}(), which this module never binds`)
  }
  console.log(`\n${unbound.length} call target(s) are not defined or imported by their module`)
  process.exit(1)
}

console.log(`all ${files.length} modules parse (${DIRECTORIES.join(', ')}), dependency direction and call targets ok`)
