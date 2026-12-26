/**
 * Reverse verification for F-04 (Include following + Match evaluation) and
 * the golden OpenSSH comparison suite.
 *
 * Twelve mutations across the suites. Audit action, not a CI step.
 *
 * Mutations target `src/`, because that is what the suites import (they read
 * the source tree directly; `lib/` is only the build output and is invisible
 * to them). No `npm run build` is involved: the mutation bites the same file
 * the suite loads, and the `finally` below restores it byte-for-byte.
 *
 * Run manually, one script at a time — never in parallel with another
 * reverse-verify script (they rewrite the same tree):
 *
 *   node scripts/reverse/reverse-verify-config-subset.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const GOLDEN = 'tests/hosts/ssh-config-golden-smoke.mjs'
const SSH_CONFIG = 'tests/hosts/ssh-config-smoke.mjs'

const MUTATIONS = [
  {
    name: 'included files are appended at the END instead of spliced in place',
    file: 'src/hosts/hosts.js',
    find: '          for (const included of matched) out.push(read(included, depth + 1))',
    replace: '          for (const included of matched) trailing.push(read(included, depth + 1))',
    suites: [SSH_CONFIG, GOLDEN],
    // Needs the accumulator to exist; if it is absent the mutation is skipped.
    extra: {
      file: 'src/hosts/hosts.js',
      find: '      const out = []',
      replace: '      const out = []\n      const trailing = []',
    },
    post: {
      find: '      return out.join(\'\\n\')',
      replace: '      return [...out, ...trailing].join(\'\\n\')',
    },
  },
  {
    name: 'cycle detection compares WRITTEN paths, not real paths',
    file: 'src/hosts/hosts.js',
    find: '      canonical = realpathSync(file)',
    replace: '      canonical = file',
    suites: [SSH_CONFIG],
  },
  {
    name: 'the nesting cap is removed',
    file: 'src/hosts/hosts.js',
    find: '    if (depth > maxDepth) {',
    replace: '    if (false) {',
    suites: [SSH_CONFIG],
  },
  {
    name: 'glob order is not deterministic',
    file: 'src/hosts/hosts.js',
    find: '      for (const entry of entries.sort()) {',
    replace: '      for (const entry of entries.reverse()) {',
    suites: [SSH_CONFIG],
  },
  {
    name: 'directories are accepted as config files',
    file: 'src/hosts/hosts.js',
    find: '      return statSync(candidate).isFile()',
    replace: '      statSync(candidate); return true',
    suites: [SSH_CONFIG],
  },
  {
    name: '`Match exec` is evaluated instead of refused',
    file: 'src/hosts/ssh-config.js',
    find: '    if (REFUSED_CRITERIA.has(condition.criterion)) {',
    replace: '    if (false) {',
    suites: [SSH_CONFIG],
  },
  {
    name: 'an undecidable criterion is treated as TRUE',
    file: 'src/hosts/ssh-config.js',
    find: '    if (DEFERRED_CRITERIA.has(condition.criterion)) {',
    replace: '    if (false) {\n      continue\n    }\n    if (false) {',
    suites: [SSH_CONFIG],
  },
  {
    name: 'the negation in a host condition is ignored',
    file: 'src/hosts/ssh-config.js',
    find: '    if (!matched || negative.some(pattern => patternMatches(pattern, alias))) return { selects: false }',
    replace: '    if (!matched) return { selects: false }',
    suites: [SSH_CONFIG],
  },
  {
    name: 'selects() ignores Match again',
    file: 'src/hosts/ssh-config.js',
    find: "  if (section.kind === 'match') return matchSelects(section.patterns, alias).selects",
    replace: "  if (section.kind === 'match') return false",
    suites: [SSH_CONFIG, GOLDEN],
  },
  {
    // Replaces the FIRST occurrence, which is readSshConfigBlock's identity
    // walk (top -> exact blocks); readSshConfigProxy keeps its own copy, so
    // the proxyjump side of the golden suite still passes and the red lines
    // localise to the identity fields.
    name: 'first-obtained-wins is inverted to last-wins for identity keywords',
    file: 'src/hosts/hosts.js',
    find: '      // First wins, per OpenSSH.\n      if (!(keyword in props)) props[keyword] = value',
    replace: '      props[keyword] = value',
    suites: [SSH_CONFIG, GOLDEN],
  },
  {
    name: '`ProxyJump none` no longer means direct',
    file: 'src/hosts/ssh-config.js',
    find: "  if (trimmed.length === 1 && trimmed[0].toLowerCase() === 'none') return { kind: 'direct' }",
    replace: "  if (false) return { kind: 'direct' }",
    suites: [SSH_CONFIG, GOLDEN],
  },
  {
    name: '`~` in IdentityFile is no longer expanded',
    file: 'src/hosts/hosts.js',
    find: "  if (value.startsWith('~/')) return join(homedir(), value.slice(2))",
    replace: '  if (false) return join(homedir(), value.slice(2))',
    suites: [GOLDEN],
  },
]

function run (suites) {
  let failed = 0
  for (const suite of suites) {
    const result = spawnSync(process.execPath, [suite], { cwd: root, encoding: 'utf8', timeout: 120_000 })
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
    const match = /=== (\d+) passed, (\d+) failed ===/u.exec(output)
    if (match === null) failed += 1
    else failed += Number(match[2])
  }
  return failed
}

let allGood = true
for (const mutation of MUTATIONS) {
  const file = path.join(root, mutation.file)
  const original = readFileSync(file, 'utf8')
  if (!original.includes(mutation.find)) {
    console.log(`  SKIP  ${mutation.name}\n        (pattern no longer present)`)
    allGood = false
    continue
  }
  // Apply the mutation, plus any companion edits it needs to be coherent.
  const extraFile = mutation.extra === undefined ? undefined : path.join(root, mutation.extra.file)
  const extraOriginal = extraFile === undefined ? undefined : readFileSync(extraFile, 'utf8')
  let mutated = original.replace(mutation.find, mutation.replace)
  if (mutation.extra !== undefined && extraOriginal.includes(mutation.extra.find)) {
    writeFileSync(extraFile, extraOriginal.replace(mutation.extra.find, mutation.extra.replace))
  }
  if (mutation.post !== undefined) mutated = mutated.replace(mutation.post.find, mutation.post.replace)
  writeFileSync(file, mutated)
  try {
    const failed = run(mutation.suites)
    if (failed > 0) console.log(`  RED   ${mutation.name} → ${failed} failed`)
    else { allGood = false; console.log(`  GREEN ${mutation.name} → THE SUITE DID NOT NOTICE`) }
  } finally {
    writeFileSync(file, original)
    if (extraFile !== undefined) writeFileSync(extraFile, extraOriginal)
  }
}

const restored = run([SSH_CONFIG, GOLDEN])
console.log(`\nrestored: ${restored === 0 ? 'suites green again' : `STILL ${restored} RED`}`)
if (restored !== 0 || !allGood) process.exit(1)
