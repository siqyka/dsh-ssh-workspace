/**
 * Reverse verification for the "ask" transfer policy (name collisions).
 *
 * Every mutation below reintroduces the bug this policy exists to remove — a
 * silent overwrite, a probe that walks, a fence that is skipped, an answer the
 * engine never hears — and the suite named beside it must NOTICE. A mutation
 * that ships green means the assertion does not pin the behaviour it claims.
 *
 * Run: node scripts/reverse/reverse-verify-transfer-ask.mjs
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

// routes-smoke needs the peer stub root run.mjs generates; generate it here so
// the probe mutations are actually exercised instead of skipped.
const stubBase = path.join(root, 'tests', '.peer-stubs')
if (!existsSync(path.join(stubBase, 'node_modules'))) {
  const { installPeerStubs } = await import(pathToFileURL(path.join(root, 'tests', 'peer-stubs.mjs')).href)
  installPeerStubs(stubBase)
}
const stubRoot = path.join(stubBase, 'node_modules')

const MUTATIONS = [
  {
    name: 'the shipped default quietly returns to overwrite',
    file: 'lib/hosts/preferences.js',
    find: "export const DEFAULT_TRANSFER_POLICY = 'ask'",
    replace: "export const DEFAULT_TRANSFER_POLICY = 'overwrite'",
    suites: ['tests/client/file-preview-smoke.mjs'],
  },
  {
    name: 'the probe route skips the mounted-roots fence',
    file: 'lib/routes/transfers.js',
    find: '          router.assertEnabled(alias, dir)',
    replace: '          // fence dropped',
    suites: ['tests/routes/routes-smoke.mjs'],
  },
  {
    name: 'a probe name with a separator is answered, not refused',
    file: 'lib/routes/transfers.js',
    find: "      if (name === '' || name === '.' || name === '..' || name.includes('/') || name.includes('\\\\')) {",
    replace: "      if (name === '') {",
    suites: ['tests/routes/routes-smoke.mjs'],
  },
  {
    name: 'the upload decision never asks',
    file: 'lib/client/client.js',
    find: 'if (transferPolicyOf() !== \'ask\') return {}',
    replace: 'if (true) return {}',
    suites: ['tests/transfer/transfer-conflict-smoke.mjs'],
  },
  {
    name: 'rename on a handle reuses the colliding name',
    file: 'lib/client/client.js',
    find: "out.push({ ...item, suggestedName: await firstFreeHandleName(folder.handle, item.suggestedName) })",
    replace: 'out.push(item)',
    suites: ['tests/transfer/transfer-conflict-smoke.mjs'],
  },
  {
    name: 'the chunked upload drops the dialog\'s answer',
    file: 'lib/client/client.kernel.js',
    find: "        ...(typeof hooks?.onConflict === 'string' && hooks.onConflict !== '' ? { onConflict: hooks.onConflict } : {}),",
    replace: '        // answer dropped',
    suites: ['tests/client/client-shape-smoke.mjs'],
  },
  {
    name: 'a single-file download loses its overwrite default',
    file: 'lib/client/client.js',
    find: "? onConflict : 'overwrite' }),",
    replace: '? onConflict : null }),',
    suites: ['tests/client/client-shape-smoke.mjs'],
  },
  {
    name: 'the settings panel stops offering the ask state',
    file: 'lib/client/client.panel.js',
    find: "children: ['overwrite', 'ask'].map((mode) => {",
    replace: "children: ['overwrite'].map((mode) => {",
    suites: ['tests/client/client-shape-smoke.mjs'],
  },
  {
    name: 'the dialog loses its skip answer',
    file: 'lib/client/client.locale.js',
    find: "      'transfer.conflictSkip': '跳过',",
    replace: '',
    suites: ['tests/client/locale-register-smoke.mjs'],
  },
]

function run (suites) {
  let failed = 0
  for (const suite of suites) {
    const result = spawnSync(process.execPath, [suite], {
      cwd: root,
      encoding: 'utf8',
      timeout: 180_000,
      env: { ...process.env, DSH_CORE_ROOT: stubRoot },
    })
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
    const match = /(\d+) passed, (\d+) failed/u.exec(output)
    if (match === null) { failed += 1; continue }
    if (/1 suite skipped/u.test(output) && Number(match[1]) === 0) continue
    failed += Number(match[2])
  }
  return { failed }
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
  writeFileSync(file, original.replace(mutation.find, mutation.replace))
  try {
    const { failed } = run(mutation.suites)
    if (failed > 0) console.log(`  RED   ${mutation.name} → ${failed} failed`)
    else { allGood = false; console.log(`  GREEN ${mutation.name} → THE SUITE DID NOT NOTICE`) }
  } finally {
    writeFileSync(file, original)
  }
}

const restored = run([
  'tests/client/file-preview-smoke.mjs',
  'tests/routes/routes-smoke.mjs',
  'tests/transfer/transfer-conflict-smoke.mjs',
  'tests/client/client-shape-smoke.mjs',
  'tests/client/locale-register-smoke.mjs',
])
console.log(`\nrestored: ${restored.failed === 0 ? 'suites green again' : `STILL ${restored.failed} RED`}`)
if (restored.failed !== 0 || !allGood) process.exit(1)
