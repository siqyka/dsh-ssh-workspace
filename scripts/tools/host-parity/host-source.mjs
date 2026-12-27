/**
 * Host source access for the parity probe: anchor resolution, package
 * directory lookup, tolerant file reads, live line matching, consumer scans
 * and Electron discovery. Plain Node cannot inspect inside an `.asar`
 * archive, so path checks use the outer archive file until the probe
 * re-executes itself under the host's Electron runtime.
 *
 * @module scripts/tools/host-parity/host-source
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

const SCOPE = '@deepseek-ai/'
const MAX_READ_BYTES = 1.5 * 1024 * 1024
const CONSUMER_MAX_FILE_BYTES = 500 * 1024
const CONSUMER_MAX_FILES = 150
const SOURCE_FILE_RE = /\.(?:ts|tsx)$/u
const GREP_FILE_RE = /\.(?:ts|tsx|js|mjs|cjs)$/u

/** Message text of an unknown error, for diagnostics. */
export function messageOf (error) {
  return error instanceof Error ? error.message : String(error)
}

/** Short package name (without the `@deepseek-ai/` scope). */
function shortName (fullName) {
  const value = String(fullName ?? '')
  return value.startsWith(SCOPE) ? value.slice(SCOPE.length) : value
}

/** Split a path at the outer `.asar` archive; undefined when it is not one. */
function asarSplit (value) {
  const normalized = String(value).replaceAll('\\', '/')
  const match = /^(.*?\.asar)(?:\/(.*))?$/iu.exec(normalized)
  if (match === null) return undefined
  return { archive: match[1], inner: match[2] ?? '' }
}

/**
 * Whether a path exists. For an `.asar`-internal path in plain Node only the
 * outer archive can be checked; Electron performs the real existence check.
 */
function pathPresent (target) {
  const asar = asarSplit(target)
  if (asar === undefined) return existsSync(target)
  if (!existsSync(asar.archive)) return false
  if (asar.inner === '') return true
  if (process.versions.electron !== undefined) return existsSync(target)
  // Plain Node cannot see inside the archive; the outer archive's existence
  // is the strongest check available before re-executing under Electron.
  return true
}

/** Candidate dsh/packages pairs derived from an anchor inside `.asar`. */
function asarCandidates (raw) {
  const split = asarSplit(raw)
  if (split === undefined) return []
  const { archive, inner } = split
  const base = path.join(archive, 'dsh')
  const out = [{ dshDir: base, packagesRoot: path.join(base, 'node_modules', '@deepseek-ai') }]
  if (inner === '') return out
  const full = path.join(archive, inner)
  const slashed = inner.replaceAll('\\', '/')
  if (slashed.endsWith('/node_modules/@deepseek-ai')) {
    out.unshift({ dshDir: path.dirname(path.dirname(full)), packagesRoot: full })
  } else if (slashed.endsWith('/node_modules')) {
    out.unshift({ dshDir: path.dirname(full), packagesRoot: path.join(full, '@deepseek-ai') })
  } else if (slashed.endsWith('/@deepseek-ai')) {
    out.unshift({ dshDir: path.dirname(path.dirname(full)), packagesRoot: full })
  } else {
    out.unshift({ dshDir: full, packagesRoot: path.join(full, 'node_modules', '@deepseek-ai') })
  }
  return out
}

/** Candidate dsh/packages pairs derived from a plain (non-asar) anchor. */
function plainCandidates (raw) {
  const out = []
  const baseName = path.basename(raw)
  if (baseName === '@deepseek-ai') {
    const nm = path.dirname(raw)
    out.push({
      dshDir: path.basename(nm) === 'node_modules' ? path.dirname(nm) : nm,
      packagesRoot: raw,
    })
  }
  if (baseName === 'node_modules') {
    out.push({ dshDir: raw, packagesRoot: path.join(raw, '@deepseek-ai') })
  }
  if (baseName === 'packages') out.push({ dshDir: path.dirname(raw), packagesRoot: raw })
  if (path.basename(path.dirname(raw)) === '@deepseek-ai') {
    const packagesRoot = path.dirname(raw)
    const nm = path.dirname(packagesRoot)
    out.push({
      dshDir: path.basename(nm) === 'node_modules' ? path.dirname(nm) : nm,
      packagesRoot,
    })
  }
  if (path.basename(path.dirname(raw)) === 'packages') {
    out.push({ dshDir: path.dirname(path.dirname(raw)), packagesRoot: path.dirname(raw) })
  }
  out.push({ dshDir: raw, packagesRoot: path.join(raw, 'node_modules', '@deepseek-ai') })
  out.push({
    dshDir: path.join(raw, 'dsh'),
    packagesRoot: path.join(raw, 'dsh', 'node_modules', '@deepseek-ai'),
  })
  out.push({
    dshDir: path.join(raw, 'resources', 'app.asar', 'dsh'),
    packagesRoot: path.join(raw, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai'),
  })
  out.push({ dshDir: raw, packagesRoot: path.join(raw, 'packages') })
  out.push({
    dshDir: path.join(raw, 'dsh', 'node_modules'),
    packagesRoot: path.join(raw, 'dsh', 'node_modules', '@deepseek-ai'),
  })
  return out
}

/** All anchor interpretations, most specific first. */
function anchorCandidates (raw) {
  const candidates = [...asarCandidates(raw), ...plainCandidates(raw)]
  const seen = new Set()
  return candidates.filter((candidate) => {
    const key = `${candidate.dshDir}\0${candidate.packagesRoot}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Whether a candidate's dsh directory and package root both exist. */
function candidateValid (candidate) {
  return pathPresent(candidate.dshDir) && pathPresent(candidate.packagesRoot)
}

/** Candidate directories of one package (plain layout first, scope fallback). */
function packageDirCandidates (packagesRoot, short) {
  return [path.join(packagesRoot, short), path.join(packagesRoot, '@deepseek-ai', short)]
}

/** Resolve one package directory, preferring the plain layout. */
function resolvePackageDir (packagesRoot, short) {
  const candidates = packageDirCandidates(packagesRoot, short)
  return candidates.find(pathPresent) ?? candidates[0]
}

/** A regex usable against a single line (no global/sticky state). */
function lineRegex (regex) {
  return new RegExp(regex.source, regex.flags.replaceAll('g', '').replaceAll('y', ''))
}

/**
 * Recursively collect source files under one directory.
 * @param {string} rootDir - directory to walk.
 * @param {string} relDir - relative label of rootDir.
 * @param {Array<{abs: string, rel: string}>} out - collected files.
 * @param {object} options - file regex, limits and error sinks.
 */
function collectFiles (rootDir, relDir, out, options) {
  if (out.length >= options.maxFiles) return
  let entries
  try {
    entries = readdirSync(rootDir, { withFileTypes: true })
  } catch (error) {
    options.errors?.push(`cannot list ${rootDir}: ${messageOf(error)}`)
    return
  }
  for (const entry of entries) {
    if (out.length >= options.maxFiles) return
    if (entry.name === 'node_modules' || entry.name.endsWith('.map')) continue
    const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`
    const abs = path.join(rootDir, entry.name)
    if (entry.isDirectory()) {
      collectFiles(abs, rel, out, options)
      continue
    }
    if (!entry.isFile() || !options.fileRe.test(entry.name)) continue
    let size
    try {
      size = statSync(abs).size
    } catch (error) {
      options.errors?.push(`cannot stat ${abs}: ${messageOf(error)}`)
      continue
    }
    if (size > options.maxBytes) {
      if (options.stats !== undefined) options.stats.filesSkippedLarge += 1
      continue
    }
    out.push({ abs, rel })
  }
}

/**
 * Match a regex against a whole text and report the line of each match start.
 *
 * @param {string} text - source text.
 * @param {RegExp} regex - pattern; global flag is added when absent.
 * @param {number} [maxLines] - maximum matches to report.
 * @returns {Array<{line: number, text: string}>} live-computed line numbers.
 */
export function findLines (text, regex, maxLines = 4) {
  if (typeof text !== 'string' || text === '') return []
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`
  const pattern = new RegExp(regex.source, flags)
  const lines = text.split(/\r?\n/u)
  const out = []
  let match
  while ((match = pattern.exec(text)) !== null && out.length < maxLines) {
    const lineNumber = countLines(text, match.index)
    if (!out.some(entry => entry.line === lineNumber)) {
      const rawLine = (lines[lineNumber - 1] ?? '').trim()
      out.push({ line: lineNumber, text: (rawLine === '' ? match[0].trim() : rawLine).slice(0, 240) })
    }
    if (match[0].length === 0) pattern.lastIndex += 1
  }
  return out
}

/** Count newlines before an index to derive a 1-based line number. */
function countLines (text, index) {
  let count = 1
  for (let cursor = 0; cursor < index; cursor += 1) {
    if (text.charCodeAt(cursor) === 10) count += 1
  }
  return count
}

/**
 * Create a reader over one host installation or source checkout.
 *
 * @param {string} rawAnchor - installation root, app.asar/dsh, node_modules or
 *   packages directory.
 * @returns {object} reader with anchor metadata and read/grep/scan helpers.
 * @throws {Error} when no candidate anchor exists.
 */
export function createHostReader (rawAnchor) {
  if (typeof rawAnchor !== 'string' || rawAnchor.trim() === '') {
    throw new Error('宿主目录锚点为空：请用 --host 指定安装目录或 app.asar/dsh 路径')
  }
  const raw = path.resolve(rawAnchor.trim())
  const candidates = anchorCandidates(raw)
  const found = candidates.find(candidateValid)
  if (found === undefined) {
    const tried = candidates.map(candidate => `${candidate.dshDir}（包根 ${candidate.packagesRoot}）`).join('；')
    throw new Error(`无法解析宿主目录 ${raw}。尝试过的路径：${tried}`)
  }
  return buildReader(rawAnchor, found)
}

/** Build the reader object around one resolved anchor. */
function buildReader (anchor, found) {
  const reader = {
    anchor,
    dshDir: found.dshDir,
    packagesRoot: found.packagesRoot,
    isAsar: asarSplit(found.dshDir) !== undefined,
    errors: [],
    consumerStats: null,
  }

  /** Read one package file, trying relative candidates in order. */
  reader.readFile = (fullName, relCandidates) => {
    const list = Array.isArray(relCandidates) ? relCandidates : [relCandidates]
    const dir = resolvePackageDir(reader.packagesRoot, shortName(fullName))
    for (const candidate of list) {
      const rel = String(candidate).replaceAll('\\', '/')
      const abs = path.join(dir, rel)
      if (!pathPresent(abs)) continue
      try {
        const info = statSync(abs)
        if (!info.isFile()) {
          reader.errors.push(`readFile ${fullName}/${rel}: not a regular file`)
          continue
        }
        const text = readFileSync(abs, 'utf8')
        return { pkg: fullName, rel, abs, text }
      } catch (error) {
        reader.errors.push(`readFile ${fullName}/${rel} failed: ${messageOf(error)}`)
      }
    }
    return undefined
  }

  /** Package version from its package.json, or null when unreadable. */
  reader.packageVersion = (fullName) => {
    const file = reader.readFile(fullName, ['package.json'])
    if (file === undefined) return null
    try {
      const parsed = JSON.parse(file.text)
      return typeof parsed.version === 'string' ? parsed.version : null
    } catch (error) {
      reader.errors.push(`packageVersion ${fullName}: ${messageOf(error)}`)
      return null
    }
  }

  /** Package directory path (plain layout preferred). */
  reader.packageDir = (fullName) => resolvePackageDir(reader.packagesRoot, shortName(fullName))

  /** List short package names under the packages root. */
  reader.listPackages = () => {
    const names = new Set()
    const roots = new Set([reader.packagesRoot, path.join(reader.packagesRoot, '@deepseek-ai')])
    for (const root of roots) {
      if (!pathPresent(root)) continue
      let entries
      try {
        entries = readdirSync(root, { withFileTypes: true })
      } catch (error) {
        // Plain Node cannot list an asar-internal directory; the CLI re-executes
        // under Electron before listing packages.
        reader.errors.push(`listPackages ${root}: ${messageOf(error)}`)
        continue
      }
      for (const entry of entries) {
        if (entry.isDirectory() && entry.name.startsWith('dsh-')) names.add(entry.name)
      }
    }
    return [...names].sort()
  }

  /** Grep one package's `src` (fallback `lib`) source files line by line. */
  reader.grepPackage = (fullName, regex, options = {}) => {
    const dir = resolvePackageDir(reader.packagesRoot, shortName(fullName))
    const files = []
    const errors = []
    const limits = {
      fileRe: GREP_FILE_RE,
      maxFiles: options.maxFiles ?? 200,
      maxBytes: options.maxBytes ?? MAX_READ_BYTES,
      errors,
    }
    for (const rootName of ['src', 'lib']) {
      const rootAbs = path.join(dir, rootName)
      if (!pathPresent(rootAbs)) continue
      collectFiles(rootAbs, rootName, files, limits)
      if (files.length > 0) break
    }
    if (files.length === 0) {
      reader.errors.push(...errors)
      reader.errors.push(`grepPackage ${fullName}: no src/ or lib/ source found under ${dir}`)
      return []
    }
    return grepFiles(fullName, files, regex, options, reader)
  }

  /** Scan every dsh-* package's src for a set of tokens. */
  reader.scanConsumers = (tokens) => {
    const tokenList = Array.isArray(tokens) ? tokens : []
    const stats = {
      packagesScanned: 0,
      filesScanned: 0,
      packagesTruncated: 0,
      filesSkippedLarge: 0,
      unreadable: 0,
    }
    const sets = new Map(tokenList.map(token => [token, new Set()]))
    for (const short of reader.listPackages()) {
      if (!short.startsWith('dsh-')) continue
      const dir = resolvePackageDir(reader.packagesRoot, short)
      const files = []
      const errors = []
      collectFiles(path.join(dir, 'src'), 'src', files, {
        fileRe: SOURCE_FILE_RE,
        maxFiles: CONSUMER_MAX_FILES,
        maxBytes: CONSUMER_MAX_FILE_BYTES,
        errors,
        stats,
      })
      if (files.length >= CONSUMER_MAX_FILES) stats.packagesTruncated += 1
      stats.packagesScanned += 1
      for (const file of files) {
        let text
        try {
          text = readFileSync(file.abs, 'utf8')
        } catch (error) {
          stats.unreadable += 1
          reader.errors.push(`scanConsumers read ${short}/${file.rel}: ${messageOf(error)}`)
          continue
        }
        stats.filesScanned += 1
        for (const token of tokenList) {
          if (text.includes(token)) sets.get(token).add(short)
        }
      }
    }
    reader.consumerStats = stats
    const result = {}
    for (const token of tokenList) result[token] = [...sets.get(token)].sort()
    return result
  }

  return reader
}

/** Grep collected files, reporting live line numbers. */
function grepFiles (fullName, files, regex, options, reader) {
  const pattern = lineRegex(regex)
  const maxMatches = options.maxMatches ?? 20
  const matches = []
  for (const file of files) {
    if (matches.length >= maxMatches) break
    let text
    try {
      text = readFileSync(file.abs, 'utf8')
    } catch (error) {
      reader.errors.push(`grepPackage read ${fullName}/${file.rel}: ${messageOf(error)}`)
      continue
    }
    const lines = text.split(/\r?\n/u)
    for (let index = 0; index < lines.length; index += 1) {
      if (!pattern.test(lines[index])) continue
      matches.push({
        pkg: fullName,
        rel: file.rel,
        line: index + 1,
        text: lines[index].trim().slice(0, 300),
      })
      if (matches.length >= maxMatches) break
    }
  }
  return matches
}

/** The installation root around an anchor or executable path. */
function installRootOf (anchor) {
  let current
  try {
    const info = statSync(path.resolve(anchor))
    current = info.isDirectory() ? path.resolve(anchor) : path.dirname(path.resolve(anchor))
  } catch (error) {
    // The anchor may live inside an asar archive or not exist yet; walk from
    // its parent directory lexically.
    current = path.dirname(path.resolve(anchor))
  }
  for (let depth = 0; depth < 10; depth += 1) {
    if (existsSync(path.join(current, 'resources', 'app.asar'))) return current
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return undefined
}

/** Pick an Electron executable from one installation root directory. */
function pickExecutable (root) {
  let entries
  try {
    entries = readdirSync(root)
  } catch (error) {
    // Not an installation root; the caller tries the next candidate.
    return undefined
  }
  const exes = entries.filter(name => /\.exe$/iu.test(name) && !/uninstall/iu.test(name))
  const score = (name) => (/deepseek/iu.test(name) ? 3 : /harness/iu.test(name) ? 2 : /electron/iu.test(name) ? 1 : 0)
  exes.sort((left, right) => score(right) - score(left) || left.localeCompare(right))
  if (exes.length === 0) return undefined
  if (score(exes[0]) > 0) return path.join(root, exes[0])
  return exes.length === 1 ? path.join(root, exes[0]) : undefined
}

/** Whether a path names an existing regular file. */
function validFile (candidate) {
  if (typeof candidate !== 'string' || candidate.trim() === '') return false
  try {
    return existsSync(candidate) && statSync(candidate).isFile()
  } catch (error) {
    // Unreadable path is simply not a usable executable.
    return false
  }
}

/**
 * Find the Electron executable able to re-execute this probe with asar support.
 *
 * @param {string} [hintAnchor] - host anchor used to locate the installation.
 * @param {string} [explicitPath] - explicit `--electron` value (checked first).
 * @returns {string | undefined} executable path.
 */
export function findElectronExecutable (hintAnchor, explicitPath) {
  if (validFile(explicitPath)) return explicitPath
  for (const key of ['DSH_ELECTRON', 'DSH_NODE_EXECUTABLE']) {
    const fromEnv = process.env[key]
    if (validFile(fromEnv)) return fromEnv
  }
  const roots = []
  if (typeof hintAnchor === 'string' && hintAnchor !== '') {
    const fromAnchor = installRootOf(hintAnchor)
    if (fromAnchor !== undefined) roots.push(fromAnchor)
  }
  const fromExec = installRootOf(process.execPath)
  if (fromExec !== undefined && !roots.includes(fromExec)) roots.push(fromExec)
  for (const root of roots) {
    const picked = pickExecutable(root)
    if (picked !== undefined) return picked
  }
  return undefined
}

/**
 * Whether this runtime must be re-executed under Electron to read an asar host.
 * @param {string} dshDir - resolved host directory.
 * @returns {boolean} true when the path is inside an asar and not Electron.
 */
export function needsElectronReexec (dshDir) {
  return typeof dshDir === 'string' && /\.asar(?:[\\/]|$)/iu.test(dshDir) && process.versions.electron === undefined
}

// ---------------------------------------------------------------------------
// Probe helpers shared by probes.mjs (kept here to stay under one module).

/** Compact whitespace and cap a code-ish string. */
export function compact (value, max = 400) {
  const text = String(value ?? '').replace(/\s+/gu, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Cap a message for signal storage. */
export function truncate (value, max = 220) {
  const text = String(value ?? '')
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** JSON-safe conversion (undefined becomes null, functions become strings). */
export function jsonSafe (value) {
  if (value === undefined) return null
  if (value === null) return value
  const kind = typeof value
  if (kind === 'string' || kind === 'number' || kind === 'boolean') return value
  if (Array.isArray(value)) return value.map(jsonSafe)
  if (kind === 'object') {
    const out = {}
    for (const [key, entry] of Object.entries(value)) out[key] = jsonSafe(entry)
    return out
  }
  return String(value)
}

/** True when text exists and matches a regex. */
export function has (text, regex) {
  return typeof text === 'string' && regex.test(text)
}

/** First capture group as a number, or null. */
export function num (text, regex) {
  const match = typeof text === 'string' ? regex.exec(text) : null
  return match === null ? null : Number(match[1])
}

/** Quoted strings captured by the first group of a regex. */
export function quotedStrings (text, regex) {
  const match = typeof text === 'string' ? regex.exec(text) : null
  if (match === null) return null
  const values = []
  const pattern = /['"]([^'"]+)['"]/gu
  let part
  while ((part = pattern.exec(match[1] ?? '')) !== null) values.push(part[1])
  return values
}

/** Read a host package file (cached per probe run). */
export function readHost (context, fullName, rels) {
  const key = `${fullName}\0${rels.join(',')}`
  if (context.hostCache.has(key)) return context.hostCache.get(key)
  const file = context.reader.readFile(fullName, rels)
  context.hostCache.set(key, file)
  return file
}

/** Read and cache one repo-relative plugin source file. */
export function createRepoReader (repoRoot, reader) {
  const cache = new Map()
  return (rel) => {
    if (cache.has(rel)) return cache.get(rel)
    let text
    try {
      text = readFileSync(path.join(repoRoot, rel), 'utf8')
    } catch (error) {
      // Missing plugin source degrades the finding to unverified; the reason is
      // recorded so the report can show why the probe could not read it.
      reader.errors.push(`repo read ${rel}: ${messageOf(error)}`)
      text = undefined
    }
    cache.set(rel, text)
    return text
  }
}

/** Evidence lines from one host package file. */
export function hostEvidence (context, fullName, rels, regex, max = 4) {
  const file = readHost(context, fullName, rels)
  if (file === undefined) return []
  return findLines(file.text, regex, max).map(hit => `${file.pkg}/${file.rel}:${hit.line}: ${hit.text}`)
}

/** Evidence lines from one repo source file. */
export function repoEvidence (context, rel, regex, max = 4) {
  const text = context.repo(rel)
  if (text === undefined) return []
  return findLines(text, regex, max).map(hit => `${rel}:${hit.line}: ${hit.text}`)
}

/** Collect evidence from host/repo specs, keeping only real matched lines. */
export function collectEvidence (context, specs) {
  const lines = []
  for (const spec of specs) {
    const found = spec.host !== undefined
      ? hostEvidence(context, spec.host, spec.rels ?? ['src/index.ts', 'lib/index.js'], spec.regex, spec.max ?? 4)
      : repoEvidence(context, spec.rel, spec.regex, spec.max ?? 4)
    lines.push(...found)
  }
  return [...new Set(lines)]
}

/** Build one finding in the wire format. */
export function buildFinding (entry, fields) {
  return {
    id: entry.id,
    group: entry.group,
    title: fields.title ?? entry.title,
    parity: fields.parity,
    hostSummary: fields.hostSummary ?? '未匹配到宿主源码',
    pluginSummary: fields.pluginSummary ?? '未匹配到插件源码',
    analysis: fields.analysis ?? '',
    evidence: (fields.evidence ?? []).filter(line => typeof line === 'string' && line !== ''),
    signals: jsonSafe(fields.signals ?? {}),
  }
}
