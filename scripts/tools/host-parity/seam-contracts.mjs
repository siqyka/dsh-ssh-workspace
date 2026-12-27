/**
 * Seam-contract parity probes: one finding per seam, each checking the host
 * source for the method signatures `HOST_SHAPES` declares.
 *
 * The check is static on purpose: it runs on any installed DSH tree without a
 * Cordis Context. For every shape key the probe locates the host method
 * declaration, parses its declared parameter list with the same rules as
 * `src/core/host-shapes.js` (`declaredParameters`), and judges it with the
 * table's own `expect`. A method that cannot be located is `unprobeable` —
 * never "aligned".
 *
 * `UPSTREAM-1` is the one exception: its two keys (`registrations` and
 * `viewCells`) are mutually exclusive host generations, so the probe reports
 * which generation the host source carries instead of failing the missing one.
 *
 * @module scripts/tools/host-parity/seam-contracts
 */

import { HOST_SHAPES, SHAPE_KEYS, SHAPE_STATE, shapesOf } from '../../../src/core/host-shapes.js'
import { collectEvidence, readHost, truncate } from './host-source.mjs'

/** Explicit package/method locators for the keys without a `stub` entry. */
const METHOD_LOCATORS = {
  'sandbox.confine.policy': { packages: ['@deepseek-ai/dsh-sandbox', '@deepseek-ai/dsh-sandbox-local'], method: 'confine' },
  'workspaceFiles.list.location': { packages: ['@deepseek-ai/dsh-api-workspace-files'], method: 'list' },
  'workspaceFiles.stat.location': { packages: ['@deepseek-ai/dsh-api-workspace-files'], method: 'stat' },
  'workspaceFiles.read.range': { packages: ['@deepseek-ai/dsh-api-workspace-files'], method: 'read' },
  'workspaceFiles.readBytes.options': { packages: ['@deepseek-ai/dsh-api-workspace-files'], method: 'readBytes' },
  'workspaceFiles.changes.location': { packages: ['@deepseek-ai/dsh-api-workspace-files'], method: 'changes' },
  'workspaceFiles.search.location': { packages: ['@deepseek-ai/dsh-api-workspace-files'], method: 'search' },
  'shell.execute.spec': { packages: ['@deepseek-ai/dsh-shell', '@deepseek-ai/dsh-bash-local'], method: 'execute' },
  'subprocess.spawn.spec': { packages: ['@deepseek-ai/dsh-subprocess', '@deepseek-ai/dsh-subprocess-local'], method: 'spawn' },
  'subprocess.spawnTerminal.spec': { packages: ['@deepseek-ai/dsh-subprocess', '@deepseek-ai/dsh-subprocess-local'], method: 'spawnTerminal' },
  'ptcRuntime.resolve.request': { packages: ['@deepseek-ai/dsh-ptc-runtime', '@deepseek-ai/dsh-ptc-runtime-node'], method: 'resolve' },
  'terminalController.shells.agent': { packages: ['@deepseek-ai/dsh-api-terminal-controller'], method: 'shells' },
}

/** Packages that publish the `sessionProjections` service (UPSTREAM-1). */
const PROJECTION_PACKAGES = ['@deepseek-ai/dsh-session-projection']

/** Every seam in table order, derived from the table. */
export const SEAM_IDS = [...new Set(SHAPE_KEYS.map(key => HOST_SHAPES[key].seam))]

/** Escape a literal for use inside a regular expression. */
function escapeRegExp (value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

const MODIFIERS = '(?:(?:public|protected|private|static|async|abstract|override|readonly|declare|export|default)\\s+|\\*\\s*)*'

/** A line-anchored method-declaration pattern (excludes call sites by tail). */
function declarationRegex (method) {
  return new RegExp(`^\\s*${MODIFIERS}${escapeRegExp(method)}\\s*(?:<[^>\\n]*>)?\\s*\\(`, 'u')
}

/** Index of the `)` matching the `(` at `open`, skipping strings/comments. */
function matchParen (text, open) {
  let depth = 0
  let quote = null
  let lineComment = false
  let blockComment = false
  for (let index = open; index < text.length; index += 1) {
    const character = text[index]
    const next = text[index + 1]
    if (lineComment) {
      if (character === '\n') lineComment = false
      continue
    }
    if (blockComment) {
      if (character === '*' && next === '/') { blockComment = false; index += 1 }
      continue
    }
    if (quote !== null) {
      if (character === '\\') { index += 1; continue }
      if (character === quote) quote = null
      continue
    }
    if (character === '/' && next === '/') { lineComment = true; index += 1; continue }
    if (character === '/' && next === '*') { blockComment = true; index += 1; continue }
    if (character === "'" || character === '"' || character === '`') { quote = character; continue }
    if (character === '(') depth += 1
    else if (character === ')') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

/** Split a parameter list on top-level commas, keeping nested types intact. */
function splitTopLevel (text) {
  const pieces = []
  let current = ''
  let depth = 0
  let quote = null
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (quote !== null) {
      current += character
      if (character === '\\') { index += 1; current += text[index] ?? ''; continue }
      if (character === quote) quote = null
      continue
    }
    if (character === "'" || character === '"' || character === '`') { quote = character; current += character; continue }
    if (character === '(' || character === '[' || character === '{') depth += 1
    else if (character === ')' || character === ']' || character === '}') depth -= 1
    if (character === ',' && depth === 0) { pieces.push(current.trim()); current = ''; continue }
    current += character
  }
  if (current.trim() !== '') pieces.push(current.trim())
  return pieces.filter(piece => piece !== '')
}

/** True when a parameter has a top-level `=` default (not `=>`). */
function hasDefaultValue (parameter) {
  let depth = 0
  let quote = null
  for (let index = 0; index < parameter.length; index += 1) {
    const character = parameter[index]
    if (quote !== null) {
      if (character === '\\') { index += 1; continue }
      if (character === quote) quote = null
      continue
    }
    if (character === "'" || character === '"' || character === '`') { quote = character; continue }
    if (character === '(' || character === '[' || character === '{' || character === '<') depth += 1
    else if (character === ')' || character === ']' || character === '}' || character === '>') { if (depth > 0) depth -= 1 }
    if (character === '=' && depth === 0) {
      if (parameter[index + 1] === '>') continue
      if (parameter[index - 1] === '=' || parameter[index - 1] === '!' || parameter[index - 1] === '<') continue
      return true
    }
  }
  return false
}

/**
 * Parse a parameter list with the same exact/lower-bound rules as
 * `declaredParameters` in `src/core/host-shapes.js`: a rest parameter makes the
 * count a lower bound, defaults still count as declared parameters.
 */
function parseParameters (inner) {
  const trimmed = inner.trim()
  if (trimmed === '') return { count: 0, exact: true }
  const parameters = splitTopLevel(trimmed)
  const restIndex = parameters.findIndex(parameter => parameter.startsWith('...'))
  if (restIndex < 0) return { count: parameters.length, exact: true }
  let lowerBound = parameters.length
  for (let index = 0; index < parameters.length; index += 1) {
    if (parameters[index].startsWith('...') || hasDefaultValue(parameters[index])) { lowerBound = index; break }
  }
  return { count: lowerBound, exact: false }
}

/** Find the first method declaration in `text` and parse its parameters. */
function findDeclaration (text, method) {
  const lines = text.split(/\r?\n/u)
  const pattern = declarationRegex(method)
  for (let index = 0; index < lines.length; index += 1) {
    if (!pattern.test(lines[index])) continue
    const from = lines.slice(index).join('\n')
    const open = from.indexOf('(')
    if (open < 0) continue
    const close = matchParen(from, open)
    if (close < 0) continue
    const tail = from.slice(close + 1).trimStart()
    if (!/^[:{;]/u.test(tail)) continue
    return { line: index + 1, snippet: lines[index].trim().slice(0, 200), ...parseParameters(from.slice(open + 1, close)) }
  }
  return undefined
}

/** The locator for one shape key: the table's stub, else the explicit map. */
function locatorOf (key, shape) {
  if (shape.stub !== undefined) return { packages: [shape.stub.package], method: shape.stub.method }
  return METHOD_LOCATORS[key]
}

/** Locate a method declaration across the locator's candidate packages. */
function locateDeclaration (context, locator) {
  for (const pkg of locator.packages) {
    const main = readHost(context, pkg, ['src/index.ts', 'lib/index.js'])
    if (main !== undefined) {
      const found = findDeclaration(main.text, locator.method)
      if (found !== undefined) return { pkg, rel: main.rel, ...found }
    }
    const hits = context.reader.grepPackage(pkg, declarationRegex(locator.method), { maxMatches: 20 })
    for (const hit of hits) {
      const file = context.reader.readFile(pkg, [hit.rel])
      if (file === undefined) continue
      const found = findDeclaration(file.text, locator.method)
      if (found !== undefined) return { pkg, rel: file.rel, ...found }
    }
  }
  return undefined
}

/** The minimum parameter count the table's own `expect` accepts. */
function requiredArity (shape) {
  for (let count = 0; count <= 8; count += 1) {
    if (shape.expect({ count, exact: true }) === true) return count
  }
  return null
}

/** Judge one located declaration against the shape's table entry. */
function judgeKey (shape, required, located) {
  if (required === null || located === undefined) {
    return { expected: required, found: null, exact: null, state: SHAPE_STATE.unprobeable }
  }
  const value = { count: located.count, exact: located.exact }
  if (shape.expect(value) === true) {
    return { expected: required, found: located.count, exact: located.exact, state: SHAPE_STATE.ok }
  }
  return {
    expected: required,
    found: located.count,
    exact: located.exact,
    state: located.exact ? SHAPE_STATE.mismatch : SHAPE_STATE.unprobeable,
  }
}

/** One human-readable line per key for the analysis text. */
function describeJudgment (key, required, locator, located, judgment) {
  const target = locator === undefined ? '方法' : `${locator.packages.join(' / ')} 的 ${locator.method}`
  if (judgment.state === SHAPE_STATE.ok) {
    return `${key}: 宿主 ${located.pkg}/${located.rel}:${located.line} 的 ${locator.method} 声明 ${located.count} 个参数（要求 ≥ ${required}），对齐`
  }
  if (judgment.state === SHAPE_STATE.mismatch) {
    return `${key}: 宿主 ${located.pkg}/${located.rel}:${located.line} 的 ${locator.method} 只声明 ${located.count} 个参数，低于表要求的 ${required}，契约破裂`
  }
  if (located === undefined) return `${key}: 未能从宿主源码定位 ${target} 实现，保持未验证`
  return `${key}: 只能读到 ${located.count} 个参数的下界（要求 ≥ ${required}），证据不足，保持未验证`
}

/** Plugin-side evidence: the table entry for each key. */
function pluginEvidence (context, keys) {
  const lines = []
  for (const key of keys) {
    lines.push(...collectEvidence(context, [
      { rel: 'src/core/host-shapes.js', regex: new RegExp(escapeRegExp(key), 'u'), max: 1 },
    ]))
  }
  return lines
}

/** True when `text` declares `field` as a `Map` (assigned or typed). */
function hasMapField (text, field) {
  const escaped = escapeRegExp(field)
  const assigned = new RegExp(`(?:^|[^\\w.])${escaped}\\s*(?::[^=\\n]+)?=\\s*new\\s+Map\\b`, 'u')
  const typed = new RegExp(`\\b${escaped}\\s*:\\s*Map\\s*<`, 'u')
  return assigned.test(text) || typed.test(text)
}

/** UPSTREAM-1: which projection-registry generation the host source carries. */
function probeUpstream (context, keys) {
  let source
  for (const pkg of PROJECTION_PACKAGES) {
    const file = readHost(context, pkg, ['src/index.ts', 'lib/index.js'])
    if (file !== undefined) { source = file; break }
  }
  const viewCellsFound = source !== undefined && hasMapField(source.text, 'viewCells')
  const registrationsFound = source !== undefined && hasMapField(source.text, 'registrations')
  const generation = registrationsFound ? '0.2.x' : viewCellsFound ? '0.3.0' : null
  const state = generation !== null
    ? SHAPE_STATE.ok
    : source === undefined ? SHAPE_STATE.unprobeable : SHAPE_STATE.mismatch
  const parity = state === SHAPE_STATE.ok ? 'aligned' : state === SHAPE_STATE.mismatch ? 'diverged' : 'unverified'
  const evidence = [
    ...collectEvidence(context, [
      { host: PROJECTION_PACKAGES[0], rels: ['src/index.ts', 'lib/index.js'], regex: /(?:viewCells|registrations)\s*(?::[^=\n]+)?=\s*new\s+Map|viewCells\s*:\s*Map\s*</u, max: 4 },
      { rel: 'src/core/host-shapes.js', regex: /sessionProjections\.(?:viewCells|registrations)/u, max: 2 },
    ]),
  ]
  const analysis = state === SHAPE_STATE.ok
    ? `宿主 sessionProjections 源码（${source.pkg}/${source.rel}）为 ${generation} 代（registryKey=${generation === '0.3.0' ? 'viewCells' : 'registrations'}），UPSTREAM-1 两条互斥键按代次规则判为满足；另一代键不参与失败判定。`
    : state === SHAPE_STATE.mismatch
      ? `宿主源码（${source.pkg}/${source.rel}）可读，但 viewCells 与 registrations 都不是 Map 字段，UPSTREAM-1 契约破裂。`
      : `未能读取 ${PROJECTION_PACKAGES[0]} 的源码，无法判断 sessionProjections 代次，保持未验证。`
  return {
    parity,
    hostSummary: `宿主 sessionProjections 源码（${source === undefined ? '不可读' : `${source.pkg}/${source.rel}`}）：viewCells=${viewCellsFound}、registrations=${registrationsFound}、代次=${generation ?? '未识别'}。`,
    pluginSummary: `src/core/host-shapes.js 为 UPSTREAM-1 声明 ${keys.join('、')} 两条互斥键；补丁按 detectHostGeneration 识别的代次读对应的 Map。`,
    analysis,
    evidence,
    signals: {
      seam: 'UPSTREAM-1',
      generation: generation ?? 'unprobeable',
      registrationsFound,
      viewCellsFound,
      state,
    },
  }
}

/** Probe one seam: locate each key's host method and judge it. */
function probeSeam (context, seam) {
  const keys = shapesOf(seam)
  if (seam === 'UPSTREAM-1') return probeUpstream(context, keys)
  const keySignals = {}
  const evidence = []
  const notes = []
  const counts = { ok: 0, mismatch: 0, unprobeable: 0 }
  for (const key of keys) {
    const shape = HOST_SHAPES[key]
    const required = requiredArity(shape)
    const locator = locatorOf(key, shape)
    const located = locator === undefined ? undefined : locateDeclaration(context, locator)
    const judgment = judgeKey(shape, required, located)
    keySignals[key] = judgment
    counts[judgment.state] += 1
    if (located !== undefined) evidence.push(`${located.pkg}/${located.rel}:${located.line}: ${truncate(located.snippet, 200)}`)
    notes.push(describeJudgment(key, required, locator, located, judgment))
  }
  evidence.push(...pluginEvidence(context, keys))
  const parity = counts.mismatch > 0 ? 'diverged' : counts.unprobeable > 0 ? 'unverified' : 'aligned'
  const unverifiedKeys = keys.filter(key => keySignals[key].state === SHAPE_STATE.unprobeable)
  const analysis = [
    ...notes,
    parity === 'aligned'
      ? '所有键都在宿主源码中定位到方法声明并满足表要求；宿主升级导致参数位置变化时，baseline 对比会直接暴露。'
      : parity === 'diverged'
        ? '至少一个键在宿主源码中确证参数个数不足，该接缝契约已破裂。'
        : `存在未能从宿主源码确证的键（${unverifiedKeys.join('、')}），该项保持未验证，不据此宣称对齐。`,
  ].join(' ')
  return {
    parity,
    hostSummary: `宿主源码中 ${seam} 的 ${keys.length} 个形状键：ok ${counts.ok}、mismatch ${counts.mismatch}、unprobeable ${counts.unprobeable}。`,
    pluginSummary: `src/core/host-shapes.js 为 ${seam} 声明 ${keys.length} 个键（${keys.join('、')}）；最低参数个数由表内 expect 推导，静态核对宿主方法声明。`,
    analysis,
    evidence,
    signals: { seam, keys: keySignals },
  }
}

/** PROBE_TABLE entries for the seam-contracts group, one per seam. */
export const SEAM_CONTRACT_ENTRIES = SEAM_IDS.map(seam => ({
  id: `seam-contracts.${seam}`,
  group: 'seam-contracts',
  title: `接缝形状契约 ${seam}`,
  probe: async (context) => probeSeam(context, seam),
}))
