/**
 * Reverse verification for the connection-lifecycle fixes (P34–P36).
 *
 * Each mutation removes one guard and must turn at least one assertion in
 * `tests/engine/connection-lifecycle-smoke.mjs` RED. A mutation that leaves the suite
 * GREEN means the guard was not actually exercised.
 *
 * Run: node scripts/reverse/reverse-verify-connection-lifecycle.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suiteFile } from '../../tests/support/suite-files.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const stubs = path.join(root, 'tests', '.peer-stubs', 'node_modules')
const coreRoot = process.env.DSH_CORE_ROOT ?? stubs

const MUTATIONS = [
  {
    name: 'the SFTP open timeout loses its identifiable code',
    file: 'lib/engine/engine.js',
    find: "      error.code = 'SFTP_OPEN_TIMEOUT'",
    replace: "      error.code = 'OTHER'",
  },
  {
    name: 'an SFTP channel error stops being recorded',
    file: 'lib/engine/engine.js',
    find: '      this.diagnostics.record(KINDS.degraded, `SFTP channel error: ${message}`, { alias })',
    replace: '      // mutation: diagnostic removed',
  },
  {
    name: 'an SFTP channel close no longer marks the record broken',
    file: 'lib/engine/engine.js',
    find: '    sftp.on?.(\'close\', drop)',
    replace: '    sftp.on?.(\'close\', () => {})',
  },
  {
    name: 'the transport-loss classifier matches every error',
    file: 'lib/engine/engine.js',
    find: "  return /not connected|channel open failure|session termination/iu.test(message)",
    replace: '  return true',
  },
  {
    name: 'openChannel stops retrying a synchronous transport loss',
    file: 'lib/engine/engine.js',
    find: '        if (transportLost && attempt === 1) continue',
    replace: '        if (false) continue',
  },
  {
    name: 'the per-operation timeout stops using the SFTP_TIMEOUT code',
    file: 'lib/fs/sftp-timeout.js',
    find: "  error.code = 'SFTP_TIMEOUT'",
    replace: "  error.code = 'OTHER'",
  },
  {
    name: 'readJsonBody resolves an aborted body as too large instead of null',
    file: 'lib/routes/kit.js',
    find: "    req.on('aborted', () => settle(null))",
    replace: "    req.on('aborted', () => settle(BODY_TOO_LARGE))",
  },
  {
    name: 'readJsonBody ignores a close without end',
    file: 'lib/routes/kit.js',
    find: "    req.on('close', () => settle(null))",
    replace: "    req.on('close', () => {})",
  },
]

let failures = 0
for (const mutation of MUTATIONS) {
  const file = path.join(root, mutation.file)
  const original = readFileSync(file, 'utf8')
  if (!original.includes(mutation.find)) {
    console.log(`  BROKEN  ${mutation.name}`)
    console.log(`          the anchor text does not exist in ${mutation.file} — this mutation never applied`)
    failures += 1
    continue
  }
  let result
  try {
    writeFileSync(file, original.replace(mutation.find, mutation.replace), 'utf8')
    result = spawnSync(process.execPath, [suiteFile('connection-lifecycle')], {
      cwd: root,
      env: { ...process.env, DSH_CORE_ROOT: coreRoot, DSH_PEER_ROOT: coreRoot },
      encoding: 'utf8',
      timeout: 30_000,
    })
  } finally {
    writeFileSync(file, original, 'utf8')
    if (readFileSync(file, 'utf8') !== original) {
      console.log(`  CORRUPT ${mutation.file} did not restore exactly`)
      failures += 1
    }
  }
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const red = (output.match(/^ {2}FAIL/mgu) ?? []).length
  if (red > 0) {
    console.log(`  RED     ${mutation.name} (${red} assertion(s))`)
  } else if (result.status !== 0 || result.error !== undefined) {
    console.log(`  CRASH   ${mutation.name}  <-- the suite died without asserting anything`)
    if (result.error !== undefined) console.log(`          ${result.error.message}`)
    console.log(`          ${output.split('\n').find(line => line.trim() !== '') ?? ''}`)
    failures += 1
  } else {
    console.log(`  GREEN   ${mutation.name}  <-- the tests do not cover this`)
    console.log(`          ${output.split('\n').find(line => line.trim() !== '') ?? ''}`)
    failures += 1
  }
}

console.log()
if (failures > 0) {
  console.log(`=== ${failures} problem(s) ===`)
  process.exit(1)
}
console.log(`=== all ${MUTATIONS.length} mutations turned red ===`)
