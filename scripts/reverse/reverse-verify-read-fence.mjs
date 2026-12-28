/**
 * Reverse verification for the FX/13 read-fence and metadata-cache changes.
 *
 * Each mutation must turn `tests/fs/open-latency-smoke.mjs` red. This is an
 * audit action, not a CI step: it rewrites the source in place and restores it.
 *
 * Run: node scripts/reverse/reverse-verify-read-fence.mjs
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { installPeerStubs } from '../../tests/peer-stubs.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SUITE = 'tests/fs/open-latency-smoke.mjs'
const REMOTE_FS = path.join('src', 'fs', 'remote-fs.js')
const METADATA_CACHE = path.join('src', 'fs', 'metadata-cache.js')
const CORE_BASE = path.join(root, 'tests/.peer-stubs')
const CORE = existsSync(path.join(CORE_BASE, 'node_modules'))
  ? path.join(CORE_BASE, 'node_modules')
  : installPeerStubs(CORE_BASE)

const MUTATIONS = [
  {
    name: 'the read fence no longer requires a resolved target to stay inside a resolved root',
    file: REMOTE_FS,
    find: "      if (!insideResolvedRoots(resolved)) throw denied('a symbolic link resolves outside every mounted remote workspace')\n",
    replace: "      if (false) throw denied('a symbolic link resolves outside every mounted remote workspace')\n",
  },
  {
    name: 'a symlink lstat result is reused as stat (the two metadata kinds contaminate each other)',
    file: METADATA_CACHE,
    find: '      if (stats !== undefined && (stats === null || !isSymbolicLink(stats))) {\n',
    replace: '      if (stats !== undefined) {\n',
  },
  {
    name: 'invalidateRemote no longer clears the read-fence caches',
    file: REMOTE_FS,
    find: '    clearAliasReadFenceCaches(this.readFenceCache, this.readFenceRootCache, alias)\n',
    replace: '    if (false) clearAliasReadFenceCaches(this.readFenceCache, this.readFenceRootCache, alias)\n',
  },
]

function run () {
  const result = spawnSync(process.execPath, [SUITE], {
    cwd: root,
    env: { ...process.env, DSH_CORE_ROOT: process.env.DSH_CORE_ROOT ?? CORE },
    encoding: 'utf8',
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const match = /=== (\d+) passed, (\d+) failed ===/u.exec(output)
  return { failed: match === null ? 1 : Number(match[2]), output }
}

let allGood = true
for (const mutation of MUTATIONS) {
  const file = path.join(root, mutation.file)
  const original = readFileSync(file, 'utf8')
  if (!original.includes(mutation.find)) {
    console.log(`  SKIP  ${mutation.name}\n        (pattern not present — the mutation no longer applies)`)
    allGood = false
    continue
  }
  writeFileSync(file, original.replace(mutation.find, mutation.replace))
  try {
    const { failed } = run()
    if (failed > 0) {
      console.log(`  RED   ${mutation.name} → ${failed} failed`)
    } else {
      allGood = false
      console.log(`  GREEN ${mutation.name} → THE SUITE DID NOT NOTICE`)
    }
  } finally {
    writeFileSync(file, original)
  }
}

const restored = run()
console.log(`\nrestored: ${restored.failed === 0 ? 'suite green again' : 'SUITE STILL RED'}`)
if (restored.failed !== 0) console.log(restored.output)
if (restored.failed !== 0 || !allGood) process.exit(1)
