/**
 * Reverse verification for the extra-directory lease ownership filter (FF/26
 * §4.2): a reconcile pass may only reclaim roots the lease table knows about.
 *
 * Variant C drops that ownership filter — the pass walks every root the router
 * keeps in memory, not just the leased entries — and the suite's "an untracked
 * memory root survives a reconcile" case (the root a `ssh_workspace_mount` call
 * adds) must turn red; restoring the source must turn it green again.
 *
 * Audit action, not a CI step: it rewrites the source in place, restores it in
 * `finally`, and proves the file is byte-identical to the snapshot it started
 * from. The suite imports `src/` directly, so no `lib/` rebuild is involved —
 * run it alone, never while another agent is building `lib/`.
 *
 * Run: node scripts/reverse/reverse-verify-extra-dir-lease.mjs
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const SOURCE = path.join('src', 'routes', 'workspaces.js')
const SUITE = path.join('tests', 'routes', 'extra-dir-lease-smoke.mjs')
const SUITE_NAME = 'extra-dir-lease'

const MUTATION = {
  name: 'variant C: the reconcile walks every memory root instead of only leased entries',
  find: '  for (const [canonical, tokens] of [...extraDirLeases.entries()]) {',
  replace: [
    '  const mutatedCandidates = new Set([...extraDirLeases.keys(), ...(router?.listRoots?.() ?? [])])',
    '  for (const [canonical, tokens] of [...mutatedCandidates].map(candidate => [candidate, extraDirLeases.get(candidate) ?? new Map()])) {',
  ].join('\n'),
}

const RED_EXPECTATIONS = [
  'FAIL  an untracked memory root survives a reconcile',
  'FAIL  ...and removeRoot was never called for it',
]

const SUMMARY_RE = /=== (\d+) passed, (\d+) failed(?:, \d+ suite skipped)? ===/u

function outputOf (result) {
  return `${result.stdout ?? ''}${result.stderr ?? ''}`
}

/** Run the target suite with the peer stubs installed (the suite imports `src/`). */
function runSuite () {
  const stubs = path.join(root, 'tests', '.peer-stubs', 'node_modules')
  const env = { ...process.env, DSH_CORE_ROOT: process.env.DSH_CORE_ROOT ?? stubs }
  if (!existsSync(stubs) && env.DSH_CORE_ROOT === stubs) {
    spawnSync(process.execPath, ['tests/peer-stubs.mjs', 'tests/.peer-stubs'], { cwd: root, encoding: 'utf8' })
  }
  const result = spawnSync(process.execPath, [SUITE], {
    cwd: root, encoding: 'utf8', timeout: 180_000, env,
  })
  const output = outputOf(result)
  const match = SUMMARY_RE.exec(output)
  return {
    output,
    hasSummary: match !== null,
    failed: match === null ? undefined : Number(match[2]),
    passed: match === null ? undefined : Number(match[1]),
  }
}

const file = path.join(root, SOURCE)
const original = readFileSync(file, 'utf8')
let allGood = true

if (!original.includes(MUTATION.find)) {
  console.log(`  SKIP  ${MUTATION.name}\n        (pattern not present — the mutation no longer applies)`)
  process.exit(1)
}

writeFileSync(file, original.replace(MUTATION.find, MUTATION.replace))
try {
  const { output, hasSummary, failed, passed } = runSuite()
  if (!hasSummary) {
    allGood = false
    console.log(`  GREEN ${MUTATION.name} → ${SUITE_NAME}: no suite summary (the suite did not run to completion)`)
    console.log(output)
  } else if (failed > 0 && RED_EXPECTATIONS.every(line => output.includes(line))) {
    console.log(`  RED   ${MUTATION.name} → ${SUITE_NAME}: ${failed} failed, ${passed} passed`)
    for (const line of RED_EXPECTATIONS) console.log(`        ${line}`)
  } else if (failed > 0) {
    allGood = false
    console.log(`  GREEN ${MUTATION.name} → ${SUITE_NAME}: red (${failed} failed) but not for the variant C case`)
    console.log(output)
  } else {
    allGood = false
    console.log(`  GREEN ${MUTATION.name} → ${SUITE_NAME} DID NOT NOTICE (${passed} passed, 0 failed)`)
  }
} finally {
  writeFileSync(file, original)
}

const residue = readFileSync(file, 'utf8') !== original
if (residue) {
  allGood = false
  console.log(`  RESIDUE ${SOURCE} differs from its pre-run content`)
}

const restored = runSuite()
if (residue) {
  // Nothing more to verify once the source on disk is wrong.
} else if (restored.hasSummary && restored.failed === 0) {
  console.log(`\nrestored ${SUITE_NAME}: green again (${restored.passed} passed, 0 failed)`)
} else {
  allGood = false
  console.log(`\nrestored ${SUITE_NAME}: STILL FAILING`)
  console.log(restored.output)
}

if (!allGood) process.exit(1)
console.log('\nthe source is byte-identical to the pre-run snapshot; variant C turned the suite red')
