/**
 * Pure checks for `src/core/shared.js`: the leaf helpers every layer calls.
 *
 * `shellQuote` is the one helper whose output is shell source, so string
 * equality is not enough: each value is quoted, handed to a real POSIX `sh`
 * as `printf '%s' <quoted>`, and read back byte for byte. That is the same
 * command shape the remote side receives, so a quoting bug fails here even
 * without an SSH host.
 *
 * Run: node tests/core/shared-smoke.mjs
 */

import { spawnSync } from 'node:child_process'
import { escapeRegExp, positive, shellQuote } from '../../src/core/shared.js'

const passes = []
const failures = []
function check (name, condition, detail) {
  if (condition) {
    passes.push(name)
    console.log(`  PASS  ${name}`)
  } else {
    failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}
const json = (value) => JSON.stringify(value)

console.log('\n=== shared smoke ===\n')

console.log('[escapeRegExp]')
check('leaves a plain word unchanged', escapeRegExp('web') === 'web', escapeRegExp('web'))
check('escapes every regex metacharacter', escapeRegExp('a.b+c(d)[e]{f}|^$\\') === 'a\\.b\\+c\\(d\\)\\[e\\]\\{f\\}\\|\\^\\$\\\\',
  escapeRegExp('a.b+c(d)[e]{f}|^$\\'))
check('an escaped literal matches only itself',
  new RegExp(`^${escapeRegExp('web[1]')}$`, 'u').test('web[1]') === true &&
  new RegExp(`^${escapeRegExp('web[1]')}$`, 'u').test('web1') === false)

console.log('\n[positive]')
check('keeps a positive finite number', positive(1500, 100) === 1500)
check('falls back for zero', positive(0, 100) === 100)
check('falls back for a negative number', positive(-5, 100) === 100)
check('falls back for NaN', positive(Number.NaN, 100) === 100)
check('falls back for a numeric string', positive('1500', 100) === 100)

console.log('\n[shellQuote]')
check('quotes a plain word', shellQuote('plain') === "'plain'", shellQuote('plain'))
check('neutralizes an embedded single quote', shellQuote("a'b") === "'a'\\''b'", shellQuote("a'b"))
check('neutralizes shell metacharacters', shellQuote('a b; rm -rf /') === "'a b; rm -rf /'", shellQuote('a b; rm -rf /'))

const hasShell = spawnSync('sh', ['-c', 'exit 0'], { stdio: 'ignore' }).status === 0
if (!hasShell) {
  console.log('  SKIP  needs a POSIX shell to round-trip shellQuote through printf')
} else {
  const values = [
    ['an embedded single quote', "it's a 'quoted' word"],
    ['a newline', 'line one\nline two'],
    ['command substitution', '$(id)'],
    ['a backtick', '`id`'],
    ['a backslash and double quote', 'a\\b"c"'],
    ['globs and a semicolon', '* ? ; rm -rf /'],
    ['a leading dash', '-n'],
    ['an empty string', ''],
  ]
  for (const [label, value] of values) {
    const result = spawnSync('sh', ['-c', `printf '%s' ${shellQuote(value)}`], { encoding: 'utf8' })
    check(`round-trips ${label} through sh printf`,
      result.status === 0 && result.stdout === value,
      `status=${result.status} stdout=${json(result.stdout)} stderr=${json(result.stderr)}`)
  }
}

console.log(`\n=== ${passes.length} passed, ${failures.length} failed ===`)
if (failures.length > 0) {
  console.log('\nfailures:')
  for (const failure of failures) console.log(`  - ${failure}`)
}
process.exit(failures.length === 0 ? 0 : 1)
