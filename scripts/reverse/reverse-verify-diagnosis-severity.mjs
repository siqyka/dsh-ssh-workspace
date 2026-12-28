/**
 * Reverse verification for FX/14 diagnosis severity levels.
 *
 * The backend is the single source of a finding's severity, and the panel dot
 * must follow it. This audit script rewrites one anchor at a time, proves the
 * smoke suites notice, and restores every file byte for byte.
 *
 * Run: node scripts/reverse/reverse-verify-diagnosis-severity.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const REPORT = path.join('src', 'report', 'report.js')
const PANEL = path.join('src', 'client', 'panel', 'helpers.js')

const MUTATIONS = [
  {
    name: 'reconnect ignores stopReason and reports unwanted shutdowns again',
    file: REPORT,
    find: "    if (entry.phase === 'gave-up' && (entry.stopReason === 'fatal' || entry.stopReason === 'exhausted')) {",
    replace: "    if (entry.phase === 'gave-up') {",
    suites: ['diagnosis'],
  },
  {
    name: 'a failed seam is downgraded from ERROR to WARN',
    file: REPORT,
    find: "      add(`seam:${entry.id}`, STATE.error,",
    replace: "      add(`seam:${entry.id}`, STATE.warn,",
    suites: ['diagnosis'],
  },
  {
    name: 'a missing required dependency is downgraded from ERROR to WARN',
    file: REPORT,
    find: '    add(id, STATE.error, detail)',
    replace: '    add(id, STATE.warn, detail)',
    suites: ['diagnosis', 'dependency-failure'],
  },
  {
    name: 'an unconfirmed host key is escalated from WARN to ERROR',
    file: REPORT,
    find: "    add('host-key', STATE.warn,",
    replace: "    add('host-key', STATE.error,",
    suites: ['diagnosis'],
  },
  {
    name: 'the panel paints an ERROR verdict yellow instead of red',
    file: PANEL,
    find: "  const dotTone = diagnosis?.state === 'error' ? 'err' : diagnosis?.state === 'warn' ? 'warn' : diagnosis?.state === 'ok' ? 'ok' : 'off'",
    replace: "  const dotTone = diagnosis?.state === 'error' ? 'warn' : diagnosis?.state === 'warn' ? 'warn' : diagnosis?.state === 'ok' ? 'ok' : 'off'",
    suites: ['client-shape'],
  },
]

function runSuite (suite) {
  const result = spawnSync(process.execPath, ['tests/run.mjs', suite], { cwd: root, encoding: 'utf8', timeout: 180_000 })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const summary = /=== run\.mjs: (\d+) passed, (\d+) partial, (\d+) skipped, (\d+) failed/u.exec(output)
  return summary === null ? null : Number(summary[4])
}

for (const mutation of MUTATIONS) {
  const file = path.join(root, mutation.file)
  const original = readFileSync(file, 'utf8')
  if (!original.includes(mutation.find)) {
    console.log(`  FAIL  ${mutation.name} — anchor not found`)
    process.exitCode = 1
    continue
  }
  writeFileSync(file, original.replace(mutation.find, mutation.replace))
  try {
    const failures = mutation.suites.map(suite => ({ suite, failed: runSuite(suite) }))
    const noticed = failures.some(entry => entry.failed === null || entry.failed > 0)
    console.log(`  ${noticed ? 'RED  ' : 'GREEN'} ${mutation.name} → ${failures.map(entry => `${entry.suite}:${entry.failed ?? 'no-summary'}`).join(', ')}`)
    if (!noticed) process.exitCode = 1
  } finally {
    writeFileSync(file, original)
  }
}

const restored = [...new Set(MUTATIONS.flatMap(mutation => mutation.suites))]
  .map(suite => ({ suite, failed: runSuite(suite) }))
  .every(entry => entry.failed === 0)
console.log(`\nrestored: ${restored ? 'diagnosis and client-shape green again' : 'SUITES STILL RED'}`)
if (!restored) process.exitCode = 1
