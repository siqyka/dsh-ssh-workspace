/**
 * Remote capability probing and the self-check that reports it.
 *
 * One probe, one vocabulary: a missing remote tool must read as "missing"
 * (never as a false negative), an answer that cannot be trusted stays
 * `undefined`, and the report keeps three states — present, absent, unknown —
 * so one unreachable probe cannot turn a healthy host red. The report's tool
 * list is derived from the probe's table, so the two sections are asserted
 * together.
 *
 * Run: node tests/capabilities-smoke.mjs
 */

import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

let totalPassed = 0
let totalFailures = 0

// ---------------------------------------------------------------------------
// capabilities-smoke.mjs
// ---------------------------------------------------------------------------
await (async () => {
/**
 * Capability-probe checks.
 *
 * The probe turns "the user discovers a missing tool by hitting its failure"
 * into an up-front answer, so its two hard properties are:
 *
 * - a tool the host has is reported present, and a missing one is reported
 *   absent — without one missing tool poisoning the others (the sweep prints a
 *   marker per tool and never fails the command);
 * - an answer that cannot be trusted stays `undefined` instead of becoming a
 *   false negative, and a determined answer is cached while an undetermined one
 *   is not.
 *
 * These drive `probeCapabilities` against an `exec` double, so no host is
 * needed and the exact script/parsing contract is visible.
 *
 * Run: node tests/capabilities-smoke.mjs
 */
const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { SshWorkspaceEngine } = await import(pathToFileURL(path.join(pluginRoot, 'lib/engine/engine.js')).href)

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

/**
 * An engine whose remote shell answers with a canned outcome.
 *
 * `exec` is the single seam the probe uses, so replacing it makes the probe run
 * for real against a chosen answer.
 */
function engineWith (responder) {
  const engine = new SshWorkspaceEngine({})
  const calls = []
  engine.exec = async (alias, command, options) => {
    calls.push({ alias, command, options })
    return responder({ alias, command, options })
  }
  return { engine, calls }
}

/**
 * A successful sweep that found the named tools.
 *
 * The answer uses the PREFIXED line format (`dsh-tool:rg`), not bare names:
 * presence is decided by a whole-line match, because a substring test over the
 * captured output reported a tool present when its name merely appeared inside
 * a path or a locale value. The environment facts now share that same stream,
 * which is what turned the old substring test from a theoretical flaw into a
 * routine false positive.
 */
function found (...names) {
  const lines = names.map(name => `dsh-tool:${name}\n`).join('')
  return { success: true, exitCode: 0, timedOut: false, stdout: `${lines}dsh-probe-done\n`, stderr: '', truncated: false, durationMs: 1 }
}

console.log('\n=== capabilities smoke ===\n')

// --- all three present ----------------------------------------------------
{
  const { engine, calls } = engineWith(() => found('rg', 'git', 'inotifywait'))
  const result = await engine.probeCapabilities('alpha')
  check('a fully equipped host reports rg present', result.rg === true, String(result.rg))
  check('a fully equipped host reports git present', result.git === true, String(result.git))
  check('a fully equipped host reports inotifywait present', result.inotifywait === true, String(result.inotifywait))
  check('the sweep is one round trip', calls.length === 1, String(calls.length))
  check('the sweep asks for all three tools in one command',
    ['rg', 'git', 'inotifywait'].every(name => calls[0].command.includes(`command -v ${name}`)), calls[0].command)
  engine.dispose()
}

// --- none present ---------------------------------------------------------
{
  const { engine } = engineWith(() => found())
  const result = await engine.probeCapabilities('bare')
  check('a bare host reports rg absent', result.rg === false, String(result.rg))
  check('a bare host reports git absent', result.git === false, String(result.git))
  check('a bare host reports inotifywait absent', result.inotifywait === false, String(result.inotifywait))
  engine.dispose()
}

// --- one missing does not poison the others ------------------------------
{
  const { engine } = engineWith(() => found('git'))
  const result = await engine.probeCapabilities('partial')
  check('a missing rg does not hide git', result.rg === false && result.git === true, JSON.stringify(result))
  check('a missing rg does not hide inotifywait being absent', result.inotifywait === false, String(result.inotifywait))
  engine.dispose()
}

// --- a broken answer stays unknown ---------------------------------------
{
  // No completion marker: the sweep may have died halfway, so nothing is known.
  const { engine } = engineWith(() => ({ success: true, exitCode: 0, timedOut: false, stdout: 'rg\n', stderr: '', truncated: false, durationMs: 1 }))
  const result = await engine.probeCapabilities('noisy')
  check('an answer without the completion marker stays unknown', result.rg === undefined && result.git === undefined && result.inotifywait === undefined, JSON.stringify(result))
  engine.dispose()
}

{
  // A failed sweep is unknown, not "everything missing".
  const { engine } = engineWith(() => ({ success: false, exitCode: 127, timedOut: false, stdout: '', stderr: 'not found', truncated: false, durationMs: 1 }))
  const result = await engine.probeCapabilities('broken')
  check('a failed sweep does not report the tools missing', result.rg === undefined && result.git === undefined && result.inotifywait === undefined, JSON.stringify(result))
  engine.dispose()
}

{
  // A throwing transport is unknown too; the probe never throws.
  const { engine } = engineWith(() => { throw new Error('connection lost') })
  let threw
  let result
  try { result = await engine.probeCapabilities('dead') } catch (error) { threw = error }
  check('a dead transport does not throw', threw === undefined, String(threw))
  check('a dead transport reports unknown', result?.rg === undefined && result?.git === undefined, JSON.stringify(result))
  engine.dispose()
}

// --- caching ------------------------------------------------------------
{
  const { engine, calls } = engineWith(() => found('rg'))
  await engine.probeCapabilities('cached')
  await engine.probeCapabilities('cached')
  check('a determined answer is cached', calls.length === 1, String(calls.length))
  await engine.probeCapabilities('cached', { refresh: true })
  check('refresh bypasses the cache', calls.length === 2, String(calls.length))
  engine.dispose()
}

{
  // An undetermined answer must NOT be cached: one bad probe would otherwise
  // make the host look unequipped for the rest of the session.
  let attempt = 0
  const { engine, calls } = engineWith(() => {
    attempt += 1
    return attempt === 1
      ? { success: true, exitCode: 0, timedOut: false, stdout: 'no marker', stderr: '', truncated: false, durationMs: 1 }
      : found('rg', 'git', 'inotifywait')
  })
  const first = await engine.probeCapabilities('flaky')
  check('the first (broken) probe stays unknown', first.rg === undefined, JSON.stringify(first))
  const second = await engine.probeCapabilities('flaky')
  check('a later probe is retried instead of trusting the unknown', calls.length === 2, String(calls.length))
  check('the retry reports the real answer', second.rg === true && second.git === true, JSON.stringify(second))
  engine.dispose()
}


  totalPassed += passed
  totalFailures += failures
})()

// ---------------------------------------------------------------------------
// capabilities-report-smoke.mjs
// ---------------------------------------------------------------------------
await (async () => {
/**
 * The remote self-check: three-valued, and honest about what it does not know.
 *
 * The self-check exists because a missing remote tool used to surface as a
 * feature that "just did not work" — no `rg` meant glob failed with exit 127,
 * no `git` silently turned change tracking off, no `inotifywait` turned
 * watching into polling. Each of those is a sentence the user never got.
 *
 * The properties that matter, and that a careless implementation loses:
 *
 *  1. **Three states, never two.** A host the probe could not reach must read
 *     as UNKNOWN, not as "missing everything". Collapsing them turns one
 *     unreachable probe into a page of red marks about a healthy host.
 *  2. **Absence carries a fix; uncertainty does not.** An install hint on an
 *     unknown row invites the user to install a tool they may already have.
 *  3. **The vocabulary is one table.** Adding a capability must be a row in
 *     `TOOL_CAPABILITIES`, not a new branch in four renderers — so the probe's
 *     tool list is derived from it, and this suite asserts that.
 *  4. **Environment findings are warnings, not verdicts.** A non-UTF-8 locale
 *     and a low inotify limit are both real hazards, and neither is a reason
 *     to refuse anything.
 *
 * Run: node tests/capabilities-report-smoke.mjs
 */
const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const {
  TOOL_CAPABILITIES,
  UNPROBED_CAPABILITIES,
  probedTools,
  selfCheckRows,
  environmentFindings,
  selfCheck,
  renderSelfCheck,
} = await import(pathToFileURL(path.join(pluginRoot, 'lib/report/capabilities.js')).href)

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== capabilities report smoke ===\n')

// ---------------------------------------------------------------------------
console.log('[the vocabulary is one table]')

check('the table is non-empty', TOOL_CAPABILITIES.length > 0, String(TOOL_CAPABILITIES.length))
check(
  'every row names a tool, a feature, a consequence and an install hint',
  TOOL_CAPABILITIES.every(spec => typeof spec.tool === 'string' && spec.tool !== '' &&
    typeof spec.feature === 'string' && spec.feature !== '' &&
    typeof spec.whenMissing === 'string' && spec.whenMissing !== '' &&
    typeof spec.install === 'string' && spec.install !== ''),
  JSON.stringify(TOOL_CAPABILITIES.map(spec => spec.tool)),
)
check('tool names are unique', new Set(probedTools()).size === TOOL_CAPABILITIES.length, probedTools().join(','))
check(
  'the probe list is DERIVED from the table, not written twice',
  probedTools().every(tool => TOOL_CAPABILITIES.some(spec => spec.tool === tool)) &&
    probedTools().length === TOOL_CAPABILITIES.length,
  probedTools().join(','),
)
// The three original capabilities must keep their place at the front: a reader
// written against the first shape must still find them.
check('rg, git and inotifywait are still probed', ['rg', 'git', 'inotifywait'].every(tool => probedTools().includes(tool)), probedTools().join(','))
check(
  'tar is probed now that a packed transfer drives it',
  probedTools().includes('tar'),
  probedTools().join(','),
)
check(
  'the two STILL-fictional capabilities are NOT probed',
  ['rsync', 'tput'].every(tool => !probedTools().includes(tool)),
  probedTools().join(','),
)
check(
  'those two are documented as unprobed instead of silently dropped',
  ['rsync', 'tput'].every(tool => UNPROBED_CAPABILITIES.some(spec => spec.tool === tool)),
  JSON.stringify(UNPROBED_CAPABILITIES.map(spec => spec.tool)),
)
// `sha256sum` was one of the four and is now REAL: `lib/transfer/transfer-rules.js` hashes both
// sides of a transfer on request. The membership test above (does any code
// outside this file reference the tool?) is what moves a row between the two
// lists — in either direction. Pinning that here is what makes the earlier
// removal a fact rather than a decision nobody re-examines.
check(
  'sha256sum moved back to probed, because verification now exists',
  probedTools().includes('sha256sum'), probedTools().join(','),
)
check(
  'and is no longer claimed as unprobed',
  !UNPROBED_CAPABILITIES.some(spec => spec.tool === 'sha256sum'),
  JSON.stringify(UNPROBED_CAPABILITIES.map(spec => spec.tool)),
)

// ---------------------------------------------------------------------------
// THE check this suite was missing.
//
// The old suite asserted the probe list contained four tools, which was true by
// construction: the probe list is derived from the table, so "it is probed" can
// never fail. What went untested was the CLAIM — that a missing tool actually
// costs the user something. That is a fact about `lib/`, not about this module,
// so it is checked against `lib/` directly: every row's tool must be named
// somewhere outside this file. A row whose tool appears nowhere describes a
// feature that does not exist.
console.log('\n[every promised capability is actually wired]')

{
  const { readFileSync } = await import('node:fs')
  const { modulePaths } = await import('./support/lib-modules.mjs')
  const libDir = path.join(pluginRoot, 'lib')
  // Two files cannot be scanned straight, and they are not the same case:
  //
  //  - `capabilities.js` OWNS the vocabulary this section checks. Scanning it
  //    would let every row vouch for itself, so it is out of both scans.
  //  - `archive.js` WRITES the archive formats itself, which is what makes its
  //    `tar` row honest: the host needs no `tar` binary. Its file name and its
  //    error messages ("a tar entry") are about the format, not about a command
  //    anything runs — so it is out of the unprobed scan only, and stays in the
  //    capability scan where it names nobody's tool.
  //
  // The walk is recursive on purpose: `lib/routes/` and `lib/client/` hold real
  // modules, and a top-level listing would silently stop covering them the
  // moment a file moved into one — the same drift that made `doc-numbers` count
  // 79 modules instead of 63 after the browser half moved into its own folder.
  //
  // The two exclusions match on the BASENAME, not on a top-level spelling. An
  // `^capabilities\.js$` anchored at the start of a relative path stops matching
  // the moment the file moves into a folder, and then the vocabulary owner is
  // scanned by the very check it is supposed to be excluded from — every row
  // would vouch for itself, and the result would be a green suite that proves
  // nothing. The presence of both excluded files is asserted below for the same
  // reason: an exclusion that matches nothing is a check that silently widened.
  const OWNED_MODULE = /(?:^|\/)capabilities\.js$/u
  const ARCHIVE_MODULE = /(?:^|\/)archive\.js$/u
  // A third file cannot be scanned straight, and it is a different case again:
  // `client.editor-engine.js` is a BUILD ARTIFACT — minified CodeMirror plus an
  // encoded stylesheet literal in which the letters `tar` happen to sit between
  // punctuation. Nothing in a text editor shells out, so that is a property of
  // minified output rather than evidence of a host dependency. Excluded from the
  // unprobed scan only; its presence is asserted below so the exclusion cannot
  // quietly match nothing.
  const GENERATED_MODULE = /(?:^|\/)client\.editor-engine\.js$/u
  const allModules = modulePaths(libDir)
  check('the capability vocabulary module is present under lib/',
    allModules.filter(name => OWNED_MODULE.test(name)).length === 1,
    allModules.filter(name => OWNED_MODULE.test(name)).join(', ') || 'not found')
  check('the archive writer is present under lib/',
    allModules.filter(name => ARCHIVE_MODULE.test(name)).length === 1,
    allModules.filter(name => ARCHIVE_MODULE.test(name)).join(', ') || 'not found')
  check('the generated editor engine is present under lib/',
    allModules.filter(name => GENERATED_MODULE.test(name)).length === 1,
    allModules.filter(name => GENERATED_MODULE.test(name)).join(', ') || 'not found')
  const readable = allModules
    .filter(name => !OWNED_MODULE.test(name))
    .map(name => ({ name, text: readFileSync(path.join(libDir, ...name.split('/')), 'utf8') }))
  const sources = readable.map(entry => entry.text).join('\n')
  for (const spec of TOOL_CAPABILITIES) {
    // `tput` is only ever named in a comment, so a plain substring test is not
    // enough — this looks for the tool as a command, in a template string or
    // as an argument, which is what "the plugin runs it" looks like.
    const used = new RegExp(`\\b${spec.tool}\\b`, 'u').test(sources)
    check(`table row '${spec.tool}' is referenced outside the table`, used, spec.feature)
  }
  // The unprobed list is the mirror claim: these tools must not be something the
  // plugin DEPENDS ON, because a real dependency would belong in the probed
  // table. What counts as a dependency is an invocation, not the spelling of a
  // filename:
  //
  //  - `lib/transfer/archive.js` is a module this plugin OWNS (it writes the archive
  //    format itself, so the host needs no `tar` binary at all) — that is why it
  //    is left out of THIS scan entirely rather than patched up afterwards;
  //  - `x.tar` is an output filename;
  //  - `import … from './archive.js'` is a module specifier.
  //
  // All three are removed before the search. Leaving them in would demand a
  // probe for a tool nothing runs, which is the same category error in the
  // opposite direction as the four fictional rows this table already had
  // corrected.
  const code = readable
    .filter(entry => !ARCHIVE_MODULE.test(entry.name) && !GENERATED_MODULE.test(entry.name))
    .map(entry => entry.text)
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/^\s*\/\/.*$/gmu, '')
    .replace(/(?:from|import|require\()\s*(['"])[^'"\n]*\1/gu, '')
    .replace(/\.tar\b/gu, '')
  for (const spec of UNPROBED_CAPABILITIES) {
    // A string literal that is EXACTLY the tool name is an enum value, not an
    // invocation: `format === 'tar'` selects which archive this plugin writes
    // itself, and `UNPROBED_CAPABILITIES` spelling `downloading a whole
    // directory` as `.tar` says nothing about a tar binary on the host.
    //
    // Stripping only the exact literal is deliberate. A real invocation is
    // either a bare identifier (`tar`) or part of a longer command string
    // (`sh -c "tar -xf …"`), and both still match below — so this does not
    // weaken the check into "the word never appears".
    const invoked = code.replace(new RegExp(`(['"\`])${spec.tool}\\1`, 'gu'), '')
    check(
      `unprobed tool '${spec.tool}' is never invoked in lib/`,
      !new RegExp(`(?:^|[^\\w-])${spec.tool}(?:$|[^\\w-])`, 'u').test(invoked),
      spec.reason,
    )
  }
}

// ---------------------------------------------------------------------------
console.log('\n[three-valued, not two]')

{
  const all = Object.fromEntries(probedTools().map(tool => [tool, true]))
  const rows = selfCheckRows(all)
  check('an equipped host has no absent rows', rows.every(row => row.state === 'present'), JSON.stringify(rows.map(r => r.state)))
  check('...and its rendered report says so', renderSelfCheck(selfCheck(all, {})).startsWith('all probed tools are present'), renderSelfCheck(selfCheck(all, {})))
}

{
  const none = Object.fromEntries(probedTools().map(tool => [tool, false]))
  const rows = selfCheckRows(none)
  check('a bare host reports every row absent', rows.every(row => row.state === 'absent'), JSON.stringify(rows.map(r => r.state)))
  check('every absent row carries an install hint', rows.every(row => typeof row.install === 'string' && row.install !== ''))
  check('the report lists each missing tool', rows.filter(row => row.state === 'absent').every(row => renderSelfCheck(selfCheck(none, {})).includes(row.tool)))
}

{
  // THE property: undetermined is its own state.
  const unknown = Object.fromEntries(probedTools().map(tool => [tool, undefined]))
  const rows = selfCheckRows(unknown)
  check('an unprobed host reports every row unknown', rows.every(row => row.state === 'unknown'), JSON.stringify(rows.map(r => r.state)))
  check('an unknown row does NOT carry an install hint', rows.every(row => row.install === undefined), JSON.stringify(rows.map(r => r.install)))
  check('an unknown row does not reuse the missing wording',
    rows.every(row => row.detail !== undefined && /could not determine/u.test(row.detail)),
    String(rows[0]?.detail))
  check('an unknown row is not counted as missing', selfCheck(unknown, {}).missing.length === 0, JSON.stringify(selfCheck(unknown, {}).missing))
}

{
  // A result from an older shape may simply lack a key. That is unknown, not
  // absent: the probe never wrote the key, so nothing is known about it.
  const rows = selfCheckRows({ rg: true })
  check('a missing key reads as unknown, not absent',
    rows.filter(row => row.tool !== 'rg').every(row => row.state === 'unknown'),
    JSON.stringify(rows.map(r => `${r.tool}:${r.state}`)))
  check('the one known key keeps its verdict', rows.find(row => row.tool === 'rg').state === 'present')
}

{
  // Mixed: the interesting case for a reader.
  const mixed = Object.fromEntries(probedTools().map(tool => [tool, true]))
  mixed.git = false
  mixed.inotifywait = undefined
  const report = selfCheck(mixed, {})
  check('missing is reported exactly', report.missing.length === 1 && report.missing[0] === 'git', JSON.stringify(report.missing))
  const text = renderSelfCheck(report)
  check('the report names the missing tool', text.includes('MISSING git'), text)
  check('the report names the unknown tool', text.includes('UNKNOWN inotifywait'), text)
  check('present tools are not listed', !/MISSING rg/u.test(text), text)
}

// ---------------------------------------------------------------------------
console.log('\n[environment findings]')

{
  const findings = environmentFindings({ shell: '/bin/bash', locale: 'en_US.UTF-8', diskFreeKb: 500000, inotifyWatches: 8192 })
  check('a healthy environment has no warnings', findings.every(finding => finding.state === 'ok'), JSON.stringify(findings))
}

{
  const findings = environmentFindings({ shell: '/bin/csh', locale: 'fr_FR.ISO-8859-1', diskFreeKb: 1024, inotifyWatches: 100 })
  const states = findings.map(finding => finding.state)
  check('a non-POSIX login shell is a warning', findings.find(f => f.id === 'shell').state === 'warn')
  check('a non-UTF-8 locale is a warning', findings.find(f => f.id === 'locale').state === 'warn')
  check('low free disk is a warning', findings.find(f => f.id === 'disk').state === 'warn')
  check('a low inotify limit is a warning', findings.find(f => f.id === 'inotify').state === 'warn')
  check('all four fired', states.filter(state => state === 'warn').length === 4, states.join(','))
  check('the disk warning names the failure mode',
    /ENOSPC/u.test(findings.find(f => f.id === 'disk').detail),
    findings.find(f => f.id === 'disk').detail)
}

{
  const findings = environmentFindings({})
  check('nothing probed reads as unknown, not as healthy',
    findings.every(finding => finding.state === 'unknown'),
    JSON.stringify(findings))
}
{
  // An empty `$SHELL` is common on minimal containers; it must not become a
  // warning that reads as "your shell is wrong".
  const findings = environmentFindings({ shell: '', locale: '', diskFreeKb: undefined, inotifyWatches: undefined })
  check('an empty shell value is unknown, not a warning', findings.find(f => f.id === 'shell').state === 'unknown')
}

// ---------------------------------------------------------------------------
console.log('\n[the rendered report is stable enough to paste]')

{
  const report = selfCheck({ rg: true, git: false, inotifywait: false }, { shell: '/bin/sh', locale: 'C', diskFreeKb: 10, inotifyWatches: 4096 })
  const text = renderSelfCheck(report)
  check('the text is not empty', text.length > 0)
  check('every missing tool appears', ['git', 'inotifywait'].every(tool => text.includes(tool)), text)
  check('every warning appears', ['locale', 'disk'].every(id => text.includes(id)), text)
  check('the text does not claim a present tool is missing', !/MISSING rg/u.test(text), text)
}

// ---------------------------------------------------------------------------
console.log('\n[the probe asks for every capability the table names]')
{
  // Pin the probe against the table: a capability added to the table but not
  // asked for would be reported as unknown forever, which reads as "the host
  // might not have it" when the truth is "we never asked".
  const { SshWorkspaceEngine } = await import(pathToFileURL(path.join(pluginRoot, 'lib/engine/engine.js')).href)
  const engine = new SshWorkspaceEngine({})
  const seen = []
  engine.exec = async (_alias, command) => {
    seen.push(command)
    // Answer as a host that has every tool — including a tar the packed path
    // can actually drive, since `command -v tar` alone is not that.
    const lines = probedTools().map(tool => `dsh-tool:${tool}`).join('\n')
    return { success: true, exitCode: 0, timedOut: false, stdout: `${lines}\ndsh-env:tar:GNU tar 1.35\ndsh-probe-done\n`, stderr: '', truncated: false, durationMs: 1 }
  }
  const result = await engine.probeCapabilities('every')
  check('one round trip serves the whole sweep', seen.length === 1, String(seen.length))
  check('the sweep asks for every table tool', probedTools().every(tool => seen[0].includes(`command -v ${tool}`)), seen[0])
  check('the sweep asks for the environment facts too', ['dsh-env:shell', 'dsh-env:locale', 'dsh-env:disk', 'dsh-env:watch', 'dsh-env:tar'].every(token => seen[0].includes(token)), seen[0])
  check('a fully answered sweep reports every tool present', probedTools().every(tool => result[tool] === true), JSON.stringify(result))
  engine.dispose()
}

{
  // tar's verdict is `command -v` AND a family the packed path can drive.
  const { SshWorkspaceEngine } = await import(pathToFileURL(path.join(pluginRoot, 'lib/engine/engine.js')).href)

  // Self-contained on purpose: this half of the file is its own async closure.
  const sweep = (version, names = ['tar']) => ({
    success: true,
    exitCode: 0,
    timedOut: false,
    stdout: `${names.map(name => `dsh-tool:${name}\n`).join('')}${version === undefined ? '' : `dsh-env:tar:${version}\n`}dsh-probe-done\n`,
    stderr: '',
    truncated: false,
    durationMs: 1,
  })

  const tarVerdict = async (version) => {
    const engine = new SshWorkspaceEngine({})
    engine.exec = async () => sweep(version)
    const result = await engine.probeCapabilities(`tar:${String(version)}`)
    engine.dispose()
    return result.tar
  }

  check('GNU tar is a usable tar', (await tarVerdict('GNU tar 1.35')) === true, String(await tarVerdict('GNU tar 1.35')))
  check('bsdtar is a usable tar', (await tarVerdict('bsdtar 3.5.3 - libarchive 3.5.3')) === true, String(await tarVerdict('bsdtar 3.5.3 - libarchive 3.5.3')))
  // The trap this rule exists for: BusyBox answers the probe and then rejects
  // the GNU argument shapes, so reporting it present would send a transfer
  // down a path that fails halfway.
  check('a BusyBox tar does not count', (await tarVerdict('BusyBox v1.36.1 (2023-02-17 20:54:28 UTC) multi-call binary.')) === false, String(await tarVerdict('BusyBox v1.36.1')))
  check('an unreadable version line does not count', (await tarVerdict(undefined)) === false, String(await tarVerdict(undefined)))
  check('a host with no tar reports it absent', (await (async () => {
    const engine = new SshWorkspaceEngine({})
    engine.exec = async () => ({ success: true, exitCode: 0, timedOut: false, stdout: 'dsh-probe-done\n', stderr: '', truncated: false, durationMs: 1 })
    const result = await engine.probeCapabilities('no-tar')
    engine.dispose()
    return result.tar
  })()) === false, 'expected false')
}

{
  // The substring bug: presence used to be decided with `includes(name)` over
  // the whole output, so a path containing the name reported the tool present.
  const { SshWorkspaceEngine } = await import(pathToFileURL(path.join(pluginRoot, 'lib/engine/engine.js')).href)
  const engine = new SshWorkspaceEngine({})
  engine.exec = async () => ({
    success: true,
    exitCode: 0,
    timedOut: false,
    // No `dsh-tool:` lines at all, but the word "rg" appears in a value.
    stdout: 'dsh-env:shell:/usr/bin/rg-shell\ndsh-env:locale:rg\ndsh-probe-done\n',
    stderr: '',
    truncated: false,
    durationMs: 1,
  })
  const result = await engine.probeCapabilities('tricky')
  check('a name appearing inside a value does not count as present', result.rg === false, String(result.rg))
  check('the sweep still produced verdicts for every tool', probedTools().every(tool => result[tool] === false), JSON.stringify(result))
  engine.dispose()
}

{
  // Environment facts must survive the same round trip.
  const { SshWorkspaceEngine } = await import(pathToFileURL(path.join(pluginRoot, 'lib/engine/engine.js')).href)
  const engine = new SshWorkspaceEngine({})
  engine.exec = async () => ({
    success: true,
    exitCode: 0,
    timedOut: false,
    stdout: 'dsh-tool:rg\ndsh-env:shell:/bin/bash\ndsh-env:locale:en_US.UTF-8\ndsh-env:disk:123456\ndsh-env:watch:8192\ndsh-probe-done\n',
    stderr: '',
    truncated: false,
    durationMs: 1,
  })
  await engine.probeCapabilities('env')
  const environment = engine.environmentOf('env')
  check('the shell was captured', environment.shell === '/bin/bash', String(environment.shell))
  check('the locale was captured', environment.locale === 'en_US.UTF-8', String(environment.locale))
  check('the disk figure is a number', environment.diskFreeKb === 123456, String(environment.diskFreeKb))
  check('the inotify limit is a number', environment.inotifyWatches === 8192, String(environment.inotifyWatches))
  engine.dispose()
}

{
  // A sweep that could not answer must cache NOTHING — neither verdicts nor
  // environment — so the next attempt is a real attempt.
  const { SshWorkspaceEngine } = await import(pathToFileURL(path.join(pluginRoot, 'lib/engine/engine.js')).href)
  const engine = new SshWorkspaceEngine({})
  let call = 0
  engine.exec = async () => {
    call += 1
    return call === 1
      ? { success: false, exitCode: 127, timedOut: false, stdout: '', stderr: 'no', truncated: false, durationMs: 1 }
      : { success: true, exitCode: 0, timedOut: false, stdout: 'dsh-tool:rg\ndsh-probe-done\n', stderr: '', truncated: false, durationMs: 1 }
  }
  const first = await engine.probeCapabilities('flaky')
  check('a failed sweep reports unknown', first.rg === undefined, String(first.rg))
  check('a failed sweep caches no environment', engine.environmentOf('flaky') === undefined, JSON.stringify(engine.environmentOf('flaky')))
  const second = await engine.probeCapabilities('flaky')
  // A rejected sweep also asks the OS question once (see the Windows path), so
  // the first probe costs two execs and the second one is a real sweep.
  check('the next sweep is a real sweep', call === 3, String(call))
  check('...and its answer is used', second.rg === true, String(second.rg))
  engine.dispose()
}


  totalPassed += passed
  totalFailures += failures
})()

console.log(`\n=== ${totalPassed} passed, ${totalFailures} failed ===`)
if (totalFailures > 0) {
  console.log('\nfailures:')
  process.exit(1)
}
