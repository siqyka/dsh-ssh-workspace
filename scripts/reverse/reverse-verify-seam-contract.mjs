/**
 * Reverse verification for the seam-contract suite.
 *
 * `tests/support/peer-mode.mjs` is the assertion layer the suite trusts: if its
 * mismatch accounting stops noticing a malformed shape, the suite would report
 * green while a broken seam goes unnamed. Each mutation below disables one half
 * of that accounting and must turn `seam-contracts-smoke` red; the original is
 * restored unconditionally in `finally`.
 *
 * Audit action, not a CI step: it rewrites a test helper in place and restores
 * it. Run: node scripts/reverse/reverse-verify-seam-contract.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const TARGET = 'tests/support/peer-mode.mjs'
const SUITE = 'tests/core/seam-contracts-smoke.mjs'

const MUTATIONS = [
  {
    name: 'the per-seam mismatch counter ignores a mismatch verdict',
    find: "    else if (verdict.state === 'mismatch') bucket.mismatch += 1",
    replace: '    else if (false) bucket.mismatch += 1',
  },
  {
    name: 'the aggregate ok ignores the mismatch count',
    find: "  const mismatch = verdicts.filter(verdict => verdict.state === 'mismatch').length",
    replace: '  const mismatch = 0',
  },
]

const file = path.join(root, TARGET)
const original = readFileSync(file, 'utf8')

// Pre-flight: every mutation must match the current text exactly. A stale
// pattern means the audit no longer tests what it claims, so refuse to run.
for (const mutation of MUTATIONS) {
  if (!original.includes(mutation.find)) {
    console.error(`reverse-verify-seam-contract: mutation pattern not found in ${TARGET}: ${mutation.name}`)
    process.exit(2)
  }
}

// The minimal-host section is independent of DSH_CORE_ROOT; clearing it keeps
// each run fast and deterministic (real-composition then prints its SKIP line).
const cleanEnv = { ...process.env }
delete cleanEnv.DSH_CORE_ROOT

function runSuite () {
  const result = spawnSync(process.execPath, [SUITE], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180000,
    env: cleanEnv,
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const match = /=== (\d+) passed, (\d+) failed ===/u.exec(output)
  return {
    status: result.status,
    failed: match === null ? null : Number(match[2]),
    output,
  }
}

let allGood = true
for (const mutation of MUTATIONS) {
  writeFileSync(file, original.replace(mutation.find, mutation.replace))
  try {
    const result = runSuite()
    if (result.status !== 0) {
      console.log(`  RED   ${mutation.name} → exit ${result.status} (${result.failed ?? '?'} failed)`)
    } else {
      allGood = false
      console.log(`  GREEN ${mutation.name} → THE SUITE DID NOT NOTICE`)
    }
  } finally {
    writeFileSync(file, original)
  }
}

const restored = runSuite()
const restoredGreen = restored.status === 0 && restored.failed === 0
console.log(`\nrestored: ${restoredGreen ? 'suite green again' : `SUITE STILL RED (exit ${restored.status}, ${restored.failed ?? '?'} failed)`}`)
if (!allGood || !restoredGreen) process.exit(1)
console.log('reverse-verify-seam-contract: ok')
