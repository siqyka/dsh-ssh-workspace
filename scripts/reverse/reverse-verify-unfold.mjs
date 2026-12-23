/**
 * Reverse verification for the remote-spelling fold (`unfoldRemoteSpelling`).
 *
 * Both copies of the rule must matter: removing the fold from the Node
 * implementation has to turn `tests/core/protocol-smoke.mjs` red, and removing it
 * from the browser kernel mirror has to turn `tests/client/remote-mark-smoke.mjs` red
 * (the mirror is evaluated from the shipped chunk and compared with the Node
 * version over one vector table). This is an audit action, not a CI step: it
 * rewrites the source in place, restores it in `finally`, and then proves the
 * files are byte-identical to the snapshot it started from.
 *
 * Run: node scripts/reverse/reverse-verify-unfold.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const PROTOCOL = path.join('lib', 'core', 'protocol.js')
const KERNEL = path.join('lib', 'client', 'client.kernel.js')

const MUTATIONS = [
  {
    name: 'the Node fold is removed (a doubled spelling stays doubled)',
    file: PROTOCOL,
    suite: 'tests/core/protocol-smoke.mjs',
    find: '  return REMOTE_RE.test(tail) ? tail : path',
    replace: '  return path',
  },
  {
    name: 'the browser kernel mirror is removed (the page stops folding)',
    file: KERNEL,
    suite: 'tests/client/remote-mark-smoke.mjs',
    find: '      return /^ssh:\\/\\/[^/]+\\//u.test(tail) ? tail : absPath',
    replace: '      return absPath',
  },
]

function runSuite (suite) {
  const result = spawnSync(process.execPath, [suite], { cwd: root, encoding: 'utf8' })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const match = /=== (\d+) passed, (\d+) failed ===/u.exec(output)
  return { failed: match === null ? 1 : Number(match[2]), hasSummary: match !== null, output }
}

const originals = new Map()
for (const mutation of MUTATIONS) {
  if (!originals.has(mutation.file)) originals.set(mutation.file, readFileSync(path.join(root, mutation.file), 'utf8'))
}

let allGood = true
for (const mutation of MUTATIONS) {
  const file = path.join(root, mutation.file)
  const original = originals.get(mutation.file)
  if (!original.includes(mutation.find)) {
    console.log(`  SKIP  ${mutation.name}\n        (pattern not present — the mutation no longer applies)`)
    allGood = false
    continue
  }
  writeFileSync(file, original.replace(mutation.find, mutation.replace))
  try {
    const { failed, hasSummary } = runSuite(mutation.suite)
    if (failed > 0) {
      console.log(`  RED   ${mutation.name} → ${mutation.suite}: ${failed} failed`)
    } else {
      allGood = false
      console.log(`  GREEN ${mutation.name} → ${mutation.suite} DID NOT NOTICE${hasSummary ? '' : ' (no suite summary)'}`)
    }
  } finally {
    writeFileSync(file, original)
  }
}

let residue = false
for (const [file, original] of originals) {
  if (readFileSync(path.join(root, file), 'utf8') !== original) {
    residue = true
    console.log(`  RESIDUE ${file} differs from its pre-run content`)
  }
}

const suites = [...new Set(MUTATIONS.map(mutation => mutation.suite))]
for (const suite of suites) {
  const restored = runSuite(suite)
  console.log(`\nrestored ${suite}: ${restored.failed === 0 ? 'green again' : `${restored.failed} STILL FAILING`}`)
  if (restored.failed !== 0) allGood = false
}

if (!allGood || residue) process.exit(1)
console.log('\nrestored files are byte-identical to the pre-run snapshot; every mutation turned its suite red')
