import * as React from 'react'
import { jsx } from 'react/jsx-runtime'
import {
  EDITOR_LINE_HEIGHT,
} from './01-core.js'
import {
  baseNameOf,
} from './05-pager.js'

export {
  HIGHLIGHT_MAX_CHARS,
  HIGHLIGHT_OVERSCAN,
  HighlightLayer,
  LANGUAGES,
  createHighlightCache,
  firstChangedLine,
  highlightEnabled,
  highlightLine,
  languageOfPath,
  syncHighlightCache,
  tokenSpans,
  tokensAt,
  visibleLineRange,
}

// =========================================================================
// Syntax highlighting
// =========================================================================
// A windowed colour layer beneath the transparent textarea, not a
// replacement editor: the textarea keeps selection, undo and IME. Its
// token metrics must match the textarea exactly (font, size, line-height,
// tab-size, padding), which the suite pins. Only lines around the viewport
// are painted, each at `index * EDITOR_LINE_HEIGHT` plus the textarea's
// scroll offset, so there is one scroll port. Extend via `LANGUAGES`; the
// tokenizer stays pure and React-free.

/**
 * Text size past which the colour layer stops: a per-keystroke cost linear
 * in file size is what an editor must not have (~13k lines at 512 KiB).
 */
const HIGHLIGHT_MAX_CHARS = 512 * 1024

/** Lines painted beyond the viewport so fast scrolls do not flash blank bands. */
const HIGHLIGHT_OVERSCAN = 12

/** A space-separated word list as a lookup set, blank entries dropped. */
function words (text) {
  return new Set(text.trim().split(/\s+/u).filter(word => word !== ''))
}

const JS_KEYWORDS = words(`
  as async await break case catch class const continue debugger default delete do else enum export extends
  finally for from function get if implements import in instanceof interface let new of return set static
  switch throw try typeof var void while with yield
`)
const JS_LITERALS = words('true false null undefined NaN Infinity this super')

/**
 * Syntax table. Keys describe how to scan (`line`/`block`/`quotes`/
 * `backtick`) and how to classify (`keywords`/`literals`/`types`);
 * `caseInsensitive` and `capitalTypes` cover dialect switches.
 */
const LANGUAGES = [
  {
    id: 'javascript',
    exts: ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts'],
    keywords: JS_KEYWORDS,
    literals: JS_LITERALS,
    line: ['//'],
    block: ['/*', '*/'],
    quotes: ['"', "'"],
    backtick: true,
    capitalTypes: true,
    regex: true,
  },
  {
    id: 'json',
    exts: ['json', 'jsonc', 'json5', 'webmanifest'],
    keywords: new Set(),
    literals: words('true false null'),
    line: ['//'],
    block: ['/*', '*/'],
    quotes: ['"'],
    keyish: true,
  },
  {
    id: 'css',
    exts: ['css', 'scss', 'less'],
    keywords: new Set(),
    literals: new Set(),
    line: [],
    block: ['/*', '*/'],
    quotes: ['"', "'"],
    keyish: true,
    atRules: true,
  },
  {
    id: 'markup',
    exts: ['html', 'htm', 'xhtml', 'xml', 'svg', 'vue', 'svelte', 'astro'],
    markup: true,
  },
  {
    id: 'markdown',
    exts: ['md', 'markdown', 'mdown', 'mkd'],
    markdown: true,
  },
  {
    id: 'python',
    exts: ['py', 'pyw', 'pyi'],
    keywords: words(`
      and as assert async await break class continue def del elif else except finally for from global if import
      in is lambda nonlocal not or pass raise return try while with yield
    `),
    literals: words('True False None NotImplemented Ellipsis self cls'),
    line: ['#'],
    block: null,
    quotes: ['"', "'"],
    triples: ['"""', "'''"],
    capitalTypes: true,
  },
  {
    id: 'shell',
    exts: ['sh', 'bash', 'zsh', 'ksh', 'env'],
    keywords: words(`
      if then else elif fi for while until do done case esac function in local export readonly return exit set
      unset shift source alias
    `),
    literals: words('true false'),
    line: ['#'],
    block: null,
    quotes: ['"', "'"],
  },
  {
    id: 'yaml',
    exts: ['yml', 'yaml'],
    keywords: words('yes no on off null true false'),
    literals: new Set(),
    line: ['#'],
    block: null,
    quotes: ['"', "'"],
    keyish: true,
  },
  {
    id: 'sql',
    exts: ['sql'],
    keywords: words(`
      select from where group by order having insert into values update set delete create alter drop table index
      view join left right inner outer on as and or not null is in like between union all distinct case when then
      else end limit offset primary key foreign references default unique
    `),
    literals: words('true false null'),
    line: ['--'],
    block: ['/*', '*/'],
    quotes: ['"', "'"],
    caseInsensitive: true,
  },
  {
    id: 'go',
    exts: ['go'],
    keywords: words(`
      break case chan const continue default defer else fallthrough for func go goto if import interface map package
      range return select struct switch type var
    `),
    literals: words('true false nil iota'),
    line: ['//'],
    block: ['/*', '*/'],
    quotes: ['"', "'"],
    backtick: true,
    capitalTypes: true,
  },
  {
    id: 'rust',
    exts: ['rs'],
    keywords: words(`
      as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move
      mut pub ref return self Self static struct super trait true type unsafe use where while
    `),
    literals: words('true false None Some Ok Err'),
    line: ['//'],
    block: ['/*', '*/'],
    quotes: ['"', "'"],
    capitalTypes: true,
    lifetime: true,
  },
  {
    id: 'c-like',
    exts: ['c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'java', 'kt', 'kts', 'cs', 'swift', 'm', 'mm', 'scala', 'dart'],
    keywords: words(`
      abstract as assert auto bool boolean break byte case catch char class const constexpr continue default delete
      do double else enum explicit export extends extern false final finally float for friend func function goto if
      implements import inline instanceof int interface internal let long namespace native new null nullptr object
      operator override package private protected public readonly register return sealed short signed sizeof static
      strictfp struct super switch synchronized template this throw throws transient true try typedef typename
      union unsigned using var virtual void volatile while yield async await fun val when
    `),
    literals: words('true false null nullptr NULL Nil nil'),
    line: ['//'],
    block: ['/*', '*/'],
    quotes: ['"', "'"],
    capitalTypes: true,
  },
  {
    id: 'toml',
    exts: ['toml', 'ini', 'cfg', 'conf', 'properties'],
    keywords: new Set(),
    literals: words('true false'),
    line: ['#', ';'],
    block: null,
    quotes: ['"', "'"],
    keyish: true,
  },
  {
    id: 'dockerfile',
    exts: ['dockerfile'],
    keywords: words(`
      from run cmd label maintainer expose env add copy entrypoint volume user workdir arg onbuild stopsignal
      healthcheck shell
    `),
    literals: new Set(),
    line: ['#'],
    block: null,
    quotes: ['"', "'"],
    caseInsensitive: true,
  },
  {
    id: 'make',
    exts: ['mk', 'mak'],
    keywords: words('ifeq ifneq ifdef ifndef else endif define endef include export unexport override'),
    literals: new Set(),
    line: ['#'],
    block: null,
    quotes: ['"', "'"],
  },
]

/** Language by id, and extension by language; built once for O(1) lookups. */
const LANGUAGE_BY_ID = new Map(LANGUAGES.map(def => [def.id, def]))
const EXTENSION_LANGUAGE = new Map()
for (const def of LANGUAGES) {
  for (const ext of def.exts ?? []) EXTENSION_LANGUAGE.set(ext, def.id)
}

/**
 * Syntax claimed by a file name, or null. Matches only the last extension
 * case-insensitively (`component.d.ts` stays in the JavaScript-family
 * TypeScript scanner). Dotfiles such as `.gitignore` have no extension
 * and get no colour; `Dockerfile` and `Makefile` match by name.
 */
function languageOfPath (target) {
  const name = baseNameOf(target).toLowerCase()
  if (name === '') return null
  if (name.startsWith('dockerfile') || name.endsWith('.dockerfile')) return 'dockerfile'
  if (name === 'makefile' || name === 'gnumakefile') return 'make'
  // `.env` / `.env.*` are shell with no extension of their own
  // (`.env.local` would otherwise resolve to `local`).
  if (name === '.env' || name.startsWith('.env.')) return 'shell'
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return null
  return EXTENSION_LANGUAGE.get(name.slice(dot + 1)) ?? null
}

/** The next character that is not a space or a tab, or '' at end of line. */
function nextMeaningful (line, from) {
  for (let at = from; at < line.length; at += 1) {
    const char = line.charAt(at)
    if (char !== ' ' && char !== '\t') return char
  }
  return ''
}

/** Where a quoted string ends (index after the closing quote), or -1. */
function endOfString (line, from, quote) {
  for (let at = from + 1; at < line.length; at += 1) {
    const char = line.charAt(at)
    if (char === '\\') { at += 1; continue }
    if (char === quote) return at + 1
  }
  return -1
}

/** Where a template string ends, scanning from `from`; -1 when it runs on. */
function endOfTemplate (line, from) {
  for (let at = from; at < line.length; at += 1) {
    const char = line.charAt(at)
    if (char === '\\') { at += 1; continue }
    if (char === '`') return at + 1
  }
  return -1
}

const NUMBER_RE = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?n?)/u

/** Where a number literal ends. A lone digit is still a number. */
function endOfNumber (line, from) {
  const match = NUMBER_RE.exec(line.slice(from))
  return match === null ? from + 1 : from + match[0].length
}

/**
 * Scan backwards for the previous non-space character, the word it ends
 * and its index. The char and word decide regex-vs-division; the index
 * detects postfix `++`/`--`.
 */
function previousMeaningful (line, from) {
  let at = from - 1
  while (at >= 0 && (line.charAt(at) === ' ' || line.charAt(at) === '\t')) at -= 1
  if (at < 0) return { char: '', word: '', at: -1 }
  const char = line.charAt(at)
  let word = ''
  if (/[A-Za-z0-9_$]/u.test(char)) {
    let start = at
    while (start > 0 && /[A-Za-z0-9_$]/u.test(line.charAt(start - 1))) start -= 1
    word = line.slice(start, at + 1)
  }
  return { char, word, at }
}

/** Characters after which a `/` opens a regular expression, not a division. */
const REGEX_PREFIX_CHARS = '([{,;:=!&|?+-*%<>~^'

/** Keywords after which a `/` opens a regular expression. */
const REGEX_PREFIX_WORDS = words('return typeof case in of new delete void throw else do yield await')

/**
 * End of a `/regex/flags` literal, or -1. The closing slash is sought
 * outside brackets so `/[a/]/` works; a newline stops the scan (regexes
 * cannot span lines), leaving the slash as punctuation.
 */
function endOfRegex (line, from) {
  let inClass = false
  for (let at = from + 1; at < line.length; at += 1) {
    const char = line.charAt(at)
    if (char === '\\') { at += 1; continue }
    if (char === '[') { inClass = true; continue }
    if (char === ']') { inClass = false; continue }
    if (char !== '/' || inClass) continue
    let end = at + 1
    while (end < line.length && /[a-z]/iu.test(line.charAt(end))) end += 1
    return end
  }
  return -1
}

/**
 * Token class for a word, or undefined for an ordinary identifier. Order
 * is precedence: keywords beat call rules, capitalised names are types
 * only after precise rules decline. `before` is the previous non-space
 * character (detects property access and at-rules).
 */
function classifyWord ({ word, before, line, end, def }) {
  const folded = def.caseInsensitive === true ? word.toLowerCase() : word
  if (def.keywords?.has(folded) === true) return 'keyword'
  if (def.literals?.has(folded) === true) return 'constant'
  if (def.types?.has(folded) === true) return 'type'
  if (def.atRules === true && before === '@') return 'keyword'
  if (before === '.') return 'prop'
  if (def.keyish === true && nextMeaningful(line, end) === ':') return 'prop'
  if (nextMeaningful(line, end) === '(') return 'fn'
  if (def.capitalTypes === true && /^[A-Z]/u.test(word)) return 'type'
  return undefined
}

/**
 * Scan one line of a C-like syntax with carried multi-line `state` (block
 * comments, templates, Python triple-quoted strings). Single-line strings
 * reset at newline: colouring the rest of the file from an unclosed quote
 * would be worse.
 */
function scanCodeLine (state, line, def) {
  const tokens = []
  const length = line.length
  const push = (start, end, type) => {
    if (end > start) tokens.push({ start, end, type })
  }
  const defClose = Array.isArray(def.block) ? def.block[1] : ''
  let blockClose = typeof state?.close === 'string' && state.close !== '' ? state.close : defClose
  let blockType = typeof state?.type === 'string' ? state.type : 'comment'
  let at = 0
  let mode = typeof state?.mode === 'string' ? state.mode : 'code'

  if (mode === 'block') {
    const close = blockClose === '' ? -1 : line.indexOf(blockClose)
    if (close < 0) {
      push(0, length, blockType)
      return { tokens, state: { mode: 'block', close: blockClose, type: blockType } }
    }
    push(0, close + blockClose.length, blockType)
    at = close + blockClose.length
    mode = 'code'
  }

  if (mode === 'template') {
    const end = endOfTemplate(line, at)
    if (end < 0) {
      push(at, length, 'string')
      return { tokens, state: { mode: 'template' } }
    }
    push(at, end, 'string')
    at = end
    mode = 'code'
  }

  while (at < length) {
    const char = line.charAt(at)
    if (char === ' ' || char === '\t') { at += 1; continue }

    let lineMark = ''
    for (const mark of def.line ?? []) {
      if (mark !== '' && line.startsWith(mark, at)) { lineMark = mark; break }
    }
    if (lineMark !== '') {
      push(at, length, 'comment')
      return { tokens, state: { mode: 'code' } }
    }

    const blockOpen = Array.isArray(def.block) ? def.block[0] : ''
    if (blockOpen !== '' && line.startsWith(blockOpen, at)) {
      const close = line.indexOf(blockClose, at + blockOpen.length)
      if (close < 0) {
        push(at, length, 'comment')
        return { tokens, state: { mode: 'block', close: blockClose, type: 'comment' } }
      }
      push(at, close + blockClose.length, 'comment')
      at = close + blockClose.length
      continue
    }

    // `/` is regex only where an expression can start (`= /re/`, `(/re/)`,
    // `return /re/`), else division; a quote inside a regex misread as a
    // string would paint the rest of the line wrong.
    if (char === '/' && def.regex === true) {
      const previous = previousMeaningful(line, at)
      // `y++ / 2` is division: a postfix operator ends a value.
      const postfix = (previous.char === '+' || previous.char === '-') &&
        line.charAt(previous.at - 1) === previous.char
      const opensExpression = !postfix && (previous.char === '' ||
        REGEX_PREFIX_CHARS.includes(previous.char) ||
        REGEX_PREFIX_WORDS.has(previous.word))
      const end = opensExpression ? endOfRegex(line, at) : -1
      if (end > 0) {
        push(at, end, 'string')
        at = end
        continue
      }
      at += 1
      continue
    }

    // Check triple quotes before single quotes, or `"""` opens and closes.
    let triple = ''
    for (const mark of def.triples ?? []) {
      if (line.startsWith(mark, at)) { triple = mark; break }
    }
    if (triple !== '') {
      const close = line.indexOf(triple, at + triple.length)
      if (close < 0) {
        push(at, length, 'string')
        return { tokens, state: { mode: 'block', close: triple, type: 'string' } }
      }
      push(at, close + triple.length, 'string')
      at = close + triple.length
      continue
    }

    if (char === '`' && def.backtick === true) {
      const end = endOfTemplate(line, at + 1)
      if (end < 0) {
        push(at, length, 'string')
        return { tokens, state: { mode: 'template' } }
      }
      push(at, end, 'string')
      at = end
      continue
    }

    // Rust lifetimes (`&'a str`) share the quote with char literals but
    // have no closing quote; distinguishing them keeps signatures from
    // painting the rest of the line as a string.
    if (char === "'" && def.lifetime === true) {
      let wordEnd = at + 2
      if (/[A-Za-z_]/u.test(line.charAt(at + 1))) {
        while (wordEnd < length && /[A-Za-z0-9_]/u.test(line.charAt(wordEnd))) wordEnd += 1
        if (line.charAt(wordEnd) !== "'") { at += 1; continue }
      }
    }

    if ((def.quotes ?? []).includes(char)) {
      const end = endOfString(line, at, char)
      const stop = end < 0 ? length : end
      // A quoted JSON key (`"a": 1`) is a property, not a string value.
      const type = def.keyish === true && char === '"' && nextMeaningful(line, stop) === ':' ? 'prop' : 'string'
      push(at, stop, type)
      at = stop
      continue
    }

    if (char >= '0' && char <= '9') {
      const end = endOfNumber(line, at)
      push(at, end, 'number')
      at = end
      continue
    }

    if (/[A-Za-z_$]/u.test(char)) {
      let end = at + 1
      while (end < length && /[A-Za-z0-9_$]/u.test(line.charAt(end))) end += 1
      let before = ''
      for (let back = at - 1; back >= 0; back -= 1) {
        const previous = line.charAt(back)
        if (previous !== ' ' && previous !== '\t') { before = previous; break }
      }
      const word = line.slice(at, end)
      const type = classifyWord({ word, before, line, end, def })
      if (type !== undefined) push(at, end, type)
      at = end
      continue
    }

    at += 1
  }

  return { tokens, state: { mode: 'code' } }
}

/**
 * Scan one line of Markdown. Fenced code state carries across lines;
 * headings, list markers and blockquotes are per-line and end the scan
 * early so their text is not re-scanned for emphasis.
 */
function scanMarkdownLine (state, line) {
  const tokens = []
  const push = (start, end, type) => {
    if (end > start) tokens.push({ start, end, type })
  }
  const fence = typeof state?.fence === 'string' ? state.fence : ''
  const fenceMatch = /^ {0,3}(`{3,}|~{3,})/u.exec(line)
  if (fence !== '') {
    const closes = fenceMatch !== null &&
      fenceMatch[1].charAt(0) === fence.charAt(0) &&
      fenceMatch[1].length >= fence.length
    if (closes) {
      push(fenceMatch.index, fenceMatch.index + fenceMatch[0].length, 'keyword')
      return { tokens, state: { fence: '' } }
    }
    push(0, line.length, 'string')
    return { tokens, state: { fence } }
  }
  if (fenceMatch !== null) {
    push(fenceMatch.index, fenceMatch.index + fenceMatch[0].length, 'keyword')
    return { tokens, state: { fence: fenceMatch[1] } }
  }

  const heading = /^ {0,3}(#{1,6})\s+/u.exec(line)
  if (heading !== null) {
    push(heading.index, heading[0].length, 'keyword')
    push(heading[0].length, line.length, 'strong')
    return { tokens, state: { fence: '' } }
  }

  let at = 0
  const marker = /^ {0,3}(?:[-*+]|\d{1,9}\.)\s+/u.exec(line)
  const quote = marker === null ? /^ {0,3}>\s?/u.exec(line) : null
  if (marker !== null) {
    push(marker.index, marker[0].length, 'keyword')
    at = marker[0].length
  } else if (quote !== null) {
    push(quote.index, quote[0].length, 'keyword')
    at = quote[0].length
  }

  while (at < line.length) {
    if (line.startsWith('<!--', at)) {
      const close = line.indexOf('-->', at + 4)
      const end = close < 0 ? line.length : close + 3
      push(at, end, 'comment')
      at = end
      continue
    }
    const char = line.charAt(at)
    if (char === '`') {
      const close = line.indexOf('`', at + 1)
      const end = close < 0 ? line.length : close + 1
      push(at, end, 'string')
      at = end
      continue
    }
    if (line.startsWith('**', at) || line.startsWith('__', at)) {
      const mark = line.slice(at, at + 2)
      const close = line.indexOf(mark, at + 2)
      const end = close < 0 ? at + 2 : close + 2
      push(at, end, 'strong')
      at = end
      continue
    }
    if (char === '*' || char === '_') {
      // Only a boundary underscore opens emphasis; `_` in `snake_case` is not.
      const boundary = at === 0 || /[\s([{]/u.test(line.charAt(at - 1))
      if (boundary && nextMeaningful(line, at + 1) !== '') {
        const close = line.indexOf(char, at + 1)
        const end = close <= at ? at + 1 : close + 1
        push(at, end, 'emphasis')
        at = end
        continue
      }
    }
    if (char === '[') {
      const label = line.indexOf('](', at + 1)
      if (label > 0) {
        const tail = line.indexOf(')', label + 2)
        const end = tail < 0 ? line.length : tail + 1
        push(at, end, 'link')
        at = end
        continue
      }
    }
    at += 1
  }
  return { tokens, state: { fence: '' } }
}

/**
 * Scan one line of HTML/XML: tags, attribute names, quoted values and
 * comments. Text nodes stay plain; script/style bodies are left uncoloured
 * rather than half-parsed as another language.
 */
function scanMarkupLine (state, line) {
  const tokens = []
  const push = (start, end, type) => {
    if (end > start) tokens.push({ start, end, type })
  }
  let at = 0
  let inComment = state?.comment === true
  while (at < line.length) {
    if (inComment) {
      const close = line.indexOf('-->', at)
      if (close < 0) {
        push(at, line.length, 'comment')
        return { tokens, state: { comment: true } }
      }
      push(at, close + 3, 'comment')
      at = close + 3
      inComment = false
      continue
    }
    const next = line.indexOf('<', at)
    if (next < 0) break
    at = next
    if (line.startsWith('<!--', at)) {
      const close = line.indexOf('-->', at + 4)
      if (close < 0) {
        push(at, line.length, 'comment')
        return { tokens, state: { comment: true } }
      }
      push(at, close + 3, 'comment')
      at = close + 3
      continue
    }
    if (line.startsWith('<!', at) || line.startsWith('<?', at)) {
      const close = line.indexOf('>', at)
      const end = close < 0 ? line.length : close + 1
      push(at, end, 'keyword')
      at = end
      continue
    }
    let cursor = at + 1
    if (line.charAt(cursor) === '/') cursor += 1
    const name = /^[A-Za-z][A-Za-z0-9:_-]*/u.exec(line.slice(cursor))
    if (name === null) { at += 1; continue }
    push(cursor, cursor + name[0].length, 'keyword')
    cursor += name[0].length
    while (cursor < line.length) {
      const char = line.charAt(cursor)
      if (char === '>') { cursor += 1; break }
      if (char === '/' || char === ' ' || char === '\t') { cursor += 1; continue }
      const attribute = /^[A-Za-z_:@][A-Za-z0-9:_.-]*/u.exec(line.slice(cursor))
      if (attribute === null) { cursor += 1; continue }
      push(cursor, cursor + attribute[0].length, 'prop')
      cursor += attribute[0].length
      const equals = /^\s*=\s*/u.exec(line.slice(cursor))
      if (equals !== null) {
        cursor += equals[0].length
        const opening = line.charAt(cursor)
        if (opening === '"' || opening === "'") {
          const close = endOfString(line, cursor, opening)
          const end = close < 0 ? line.length : close
          push(cursor, end, 'string')
          cursor = end
          continue
        }
        const bare = /^[^\s>]+/u.exec(line.slice(cursor))
        if (bare !== null) {
          push(cursor, cursor + bare[0].length, 'string')
          cursor += bare[0].length
        }
      }
    }
    at = Math.max(cursor, at + 1)
  }
  return { tokens, state: { comment: false } }
}

/** Scan one line in the named syntax. Unknown syntax colours nothing. */
function highlightLine (language, state, line) {
  const def = LANGUAGE_BY_ID.get(language)
  if (def === undefined) return { tokens: [], state: null }
  if (def.markdown === true) return scanMarkdownLine(state, line)
  if (def.markup === true) return scanMarkupLine(state, line)
  return scanCodeLine(state, line, def)
}

/**
 * First line index whose content differs, or -1. Lets the token cache keep
 * states before that line across a keystroke; counting newlines in the
 * BEFORE text is safe because the edit starts at `at`.
 */
function firstChangedLine (before, after) {
  if (before === after) return -1
  const limit = Math.min(before.length, after.length)
  let at = 0
  while (at < limit && before.charCodeAt(at) === after.charCodeAt(at)) at += 1
  let line = 0
  for (let index = 0; index < at; index += 1) {
    if (before.charCodeAt(index) === 10) line += 1
  }
  return line
}

/**
 * Lines to draw for a scroll offset (`last` exclusive), clamped to
 * `[0, total]` so a scrollTop past the end cannot ask for missing rows.
 */
function visibleLineRange (scrollTop, viewportHeight, total, overscan, lineHeight = EDITOR_LINE_HEIGHT) {
  const count = Number.isInteger(total) && total > 0 ? total : 0
  if (count === 0) return { first: 0, last: 0 }
  const top = Number.isFinite(scrollTop) && scrollTop > 0 ? scrollTop : 0
  const height = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 0
  const pad = Number.isFinite(overscan) && overscan > 0 ? Math.floor(overscan) : 0
  const pitch = Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : EDITOR_LINE_HEIGHT
  const first = Math.min(count - 1, Math.max(0, Math.floor(top / pitch) - pad))
  const visible = Math.ceil(height / pitch) + 1
  const last = Math.min(count, first + visible + pad * 2)
  return { first, last }
}

/**
 * Whether the colour layer may draw: known syntax, wrapping off (line
 * numbers must be pixel positions), not IME-composing, and under the size
 * cap. Each condition makes the layer wrong rather than merely absent.
 */
function highlightEnabled (input) {
  if (input?.phase !== 'ready') return false
  if (input.wrap === true) return false
  if (input.composing === true) return false
  if (typeof input.language !== 'string' || input.language === '') return false
  const length = typeof input.length === 'number' ? input.length : Number(input.length)
  if (!Number.isFinite(length) || length > HIGHLIGHT_MAX_CHARS) return false
  return true
}

/**
 * Token cache retaining one state per line plus the text it describes:
 * states are tiny, and tokens are produced on demand per painted window.
 */
function createHighlightCache () {
  return { language: '', def: null, text: null, lines: [], states: [{ mode: 'code' }] }
}

/**
 * Point the cache at a language and text, keeping states before the first
 * differing line. A language change drops everything; typing near the
 * caret rescans only the window.
 */
function syncHighlightCache (cache, language, text) {
  const def = LANGUAGE_BY_ID.get(language) ?? null
  if (cache.language !== language) {
    cache.language = language
    cache.def = def
    cache.text = null
    cache.lines = []
    cache.states = [{ mode: 'code' }]
  }
  if (cache.text === text) return cache
  const lines = text.split('\n')
  if (cache.text !== null) {
    const resume = firstChangedLine(cache.text, text)
    if (resume >= 0) cache.states.length = Math.min(cache.states.length, resume + 1)
  }
  cache.text = text
  cache.lines = lines
  return cache
}

/**
 * Tokens for one line, extending cached states as far as needed. The first
 * walk is linear; afterwards states are cached and scrolling costs nothing.
 */
function tokensAt (cache, index) {
  const { def, lines } = cache
  if (def === null || def === undefined) return []
  if (!Number.isInteger(index) || index < 0 || index >= lines.length) return []
  while (cache.states.length <= index) {
    const lineIndex = cache.states.length - 1
    const step = highlightLine(cache.language, cache.states[lineIndex], lines[lineIndex])
    cache.states.push(step.state ?? { mode: 'code' })
  }
  return highlightLine(cache.language, cache.states[index], lines[index]).tokens
}

/**
 * Split a line into plain and coloured spans. Plain gaps are kept so
 * joining their texts reproduces the input line exactly.
 */
function tokenSpans (line, tokens) {
  const parts = []
  let at = 0
  for (const token of tokens) {
    const start = Math.max(at, Math.min(line.length, token.start))
    const end = Math.max(start, Math.min(line.length, token.end))
    if (start > at) parts.push({ text: line.slice(at, start), type: '' })
    if (end > start) parts.push({ text: line.slice(start, end), type: token.type })
    at = Math.max(at, end)
  }
  if (at < line.length) parts.push({ text: line.slice(at), type: '' })
  return parts
}

/**
 * The colour layer. Owns its scroll listener (the textarea's onScroll
 * drives the gutter) to translate the window on scroll and widen it when
 * the viewport escapes the painted band.
 */
function HighlightLayer ({ text, language, areaRef, lineHeight = EDITOR_LINE_HEIGHT }) {
  const cacheRef = React.useRef(null)
  if (cacheRef.current === null) cacheRef.current = createHighlightCache()
  const cache = syncHighlightCache(cacheRef.current, language, text)
  const shiftRef = React.useRef(null)
  const total = cache.lines.length > 0 ? cache.lines.length : 1
  const [range, setRange] = React.useState({ first: 0, last: 0 })
  const rangeRef = React.useRef(range)
  rangeRef.current = range

  const measure = React.useCallback(() => {
    const area = areaRef.current
    if (area === null || area === undefined) return
    const next = visibleLineRange(area.scrollTop, area.clientHeight, total, HIGHLIGHT_OVERSCAN, lineHeight)
    setRange(current => (
      current.first === next.first && current.last === next.last ? current : next
    ))
  }, [areaRef, total, lineHeight])

  const place = React.useCallback(() => {
    const area = areaRef.current
    const shift = shiftRef.current
    if (area === null || area === undefined || shift === null) return
    const top = rangeRef.current.first * lineHeight - area.scrollTop
    shift.style.transform = `translate(${-area.scrollLeft}px, ${top}px)`
  }, [areaRef, lineHeight])

  // Re-measure after every render (range, box or text may have changed);
  // `measure`'s setState is a no-op when the range is unchanged.
  React.useLayoutEffect(() => {
    measure()
    place()
  })

  React.useEffect(() => {
    const area = areaRef.current
    if (area === null || area === undefined || typeof area.addEventListener !== 'function') return undefined
    let frame = 0
    const onScroll = () => {
      if (frame !== 0) return
      if (typeof requestAnimationFrame !== 'function') { measure(); place(); return }
      frame = requestAnimationFrame(() => { frame = 0; measure(); place() })
    }
    area.addEventListener('scroll', onScroll, { passive: true })
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(onScroll) : null
    observer?.observe?.(area)
    return () => {
      if (frame !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
      area.removeEventListener('scroll', onScroll)
      observer?.disconnect?.()
    }
  }, [areaRef, measure, place])

  const first = Math.min(range.first, total - 1)
  const last = Math.max(first, Math.min(range.last, total))
  const rows = []
  for (let index = first; index < last; index += 1) {
    const line = cache.lines[index] ?? ''
    rows.push({ index, parts: tokenSpans(line, tokensAt(cache, index)) })
  }

  return jsx('div', {
    className: 'sshwsp-editor-hl',
    'aria-hidden': 'true',
    children: jsx('div', {
      className: 'sshwsp-editor-hl-shift',
      ref: shiftRef,
      children: rows.map(row => jsx('div', {
        key: row.index,
        className: 'sshwsp-editor-hl-line',
        children: row.parts.map((part, index) => (
          part.type === ''
            ? part.text
            : jsx('span', {
              key: `${row.index}:${index}`,
              className: `sshwsp-hl-${part.type}`,
              children: part.text,
            })
        )),
      })),
    }),
  })
}

/**
 * The editor itself: a native `<textarea>`, a gutter and two tokens.
 * An overlay on the preview body, not a modal, so the file stays in place
 * and header actions remain reachable. The textarea keeps native
 * selection, undo and IME; only Tab and Ctrl+S are handled here.
 *
 * Open files of one session live outside any panel: a panel unmounts when
 * its preview closes, but tabs, buffers and drafts must outlive it. A
 * plain Map of listeners, not reactive machinery, so keystrokes cannot
 * re-render the plugin.
 */
