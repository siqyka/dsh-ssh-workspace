/**
 * Reverse verification for the first-connection host-key confirmation.
 *
 * The trust window must stay manual: if the host-key verifier starts pinning an
 * unseen key automatically, or if `trustHostKey` stops recording the
 * fingerprint the user confirmed, `tests/hosts/host-intent-smoke.mjs` /
 * `tests/hosts/hostkey-recovery-smoke.mjs` have to turn red. This is an audit
 * action, not a CI step: it rewrites the source in place, restores it in
 * `finally`, then proves the file is byte-identical to the snapshot it started
 * from.
 *
 * Run: node scripts/reverse/reverse-verify-hostkey-first-trust.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const ENGINE = path.join('src', 'engine', 'engine.js')

const MUTATIONS = [
  {
    name: 'first contact auto-pins again (the manual confirmation is removed)',
    file: ENGINE,
    find: '        return false\n      }\n      if (recorded.fingerprint === fingerprint) {\n        // A key that is now on record no longer needs the warning.',
    replace: '        this.store.rememberHostKey(resolved.alias, { host: resolved.host, port: resolved.port, keyType, fingerprint })\n        return true\n      }\n      if (recorded.fingerprint === fingerprint) {\n        // A key that is now on record no longer needs the warning.',
  },
  {
    name: 'trustHostKey stops recording the confirmed fingerprint',
    file: ENGINE,
    find: '    this.store.rememberHostKey(name, {\n      ...(host === undefined ? {} : { host }),\n      ...(port === undefined ? {} : { port }),\n      keyType,\n      fingerprint,\n    })',
    replace: '    void host\n    void port\n    void keyType\n    void fingerprint',
  },
  {
    name: 'trustHostKey accepts a key with no pending record',
    file: ENGINE,
    find: '    if (pending === undefined) {\n      const error = new Error(',
    replace: '    if (false) {\n      const error = new Error(',
  },
  {
    name: 'trustHostKey accepts a fingerprint that is not the pending one',
    file: ENGINE,
    find: '    if (pending.keyType !== keyType || pending.fingerprint !== fingerprint) {',
    replace: '    if (false) {',
  },
]

function runSuites () {
  const result = spawnSync(process.execPath, ['tests/run.mjs', 'host-intent', 'hostkey-recovery'], { cwd: root, encoding: 'utf8' })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const summary = /=== run\.mjs: (\d+) passed, (\d+) partial, (\d+) skipped, (\d+) failed/u.exec(output)
  return { failed: summary === null ? 1 : Number(summary[4]), hasSummary: summary !== null }
}

const original = readFileSync(path.join(root, ENGINE), 'utf8')

let allGood = true
for (const mutation of MUTATIONS) {
  const file = path.join(root, mutation.file)
  if (!original.includes(mutation.find)) {
    console.log(`  SKIP  ${mutation.name}\n        (pattern not present — the mutation no longer applies)`)
    allGood = false
    continue
  }
  writeFileSync(file, original.replace(mutation.find, mutation.replace))
  try {
    const { failed, hasSummary } = runSuites()
    if (failed > 0) {
      console.log(`  RED   ${mutation.name} → host-intent / hostkey-recovery: ${failed} failed`)
    } else {
      allGood = false
      console.log(`  GREEN ${mutation.name} → suites DID NOT NOTICE${hasSummary ? '' : ' (no run.mjs summary)'}`)
    }
  } finally {
    writeFileSync(file, original)
  }
}

const residue = readFileSync(path.join(root, ENGINE), 'utf8') !== original
if (residue) {
  allGood = false
  console.log(`  FAIL  ${ENGINE} was not restored byte for byte`)
}
console.log(allGood ? '\n=== reverse verification passed ===' : '\n=== reverse verification FAILED ===')
process.exit(allGood ? 0 : 1)
