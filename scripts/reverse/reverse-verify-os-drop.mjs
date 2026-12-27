/**
 * Reverse verification for system-folder drag-in upload (tree expansion).
 *
 * Each mutation removes one guarantee of the dropped-tree path — relative
 * paths preserved, empty directories created once, readEntries looped to the
 * end, and the 20,000-member cap refusing the whole batch — and the named
 * suites must turn RED. `lib/` is rebuilt per mutation because the client
 * source reader concatenates the shipped `lib/client/` parts.
 *
 * Run (serially, never in parallel): node scripts/reverse/reverse-verify-os-drop.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const suite = 'tests/client/tree-os-drop-smoke.mjs'

const MUTATIONS = [
  {
    name: 'upload drops relativeDir so nested files land flat',
    file: 'src/client/entry/queue.js',
    find: 'const parent = joinRemoteDir(dir, relativeDirOf(relPath))',
    replace: 'const parent = dir',
  },
  {
    name: 'empty directories are never sent to mkdir',
    file: 'src/client/entry/selection.js',
    find: 'dirs: Array.isArray(value.dirs) ? value.dirs : [],',
    replace: 'dirs: [],',
  },
  {
    name: 'readEntries reads only the first batch and stops',
    file: 'src/client/kernel/os-drop.js',
    find: 'if (!Array.isArray(batch) || batch.length === 0) return all',
    replace: 'return all',
  },
  {
    name: 'a tree over the member cap queues uploads instead of refusing',
    file: 'src/client/entry/file-panel-actions.js',
    find: 'if (walked.overflow === true) {',
    replace: 'if (false) {',
  },
]

function build () {
  const result = spawnSync('npm run build', {
    cwd: root,
    encoding: 'utf8',
    timeout: 180_000,
    shell: true,
  })
  if (result.status !== 0) {
    throw new Error(`npm run build failed: ${result.stdout}\n${result.stderr}`)
  }
}

function runSuite () {
  const result = spawnSync(process.execPath, [suite], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180_000,
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const match = /(\d+) passed, (\d+) failed/u.exec(output)
  if (match === null) return { failed: 1 }
  return { failed: Number(match[2]) }
}

let allGood = true
try {
  for (const mutation of MUTATIONS) {
    const file = path.join(root, mutation.file)
    const original = readFileSync(file, 'utf8')
    if (!original.includes(mutation.find)) {
      console.log(`  SKIP  ${mutation.name}\n        (pattern no longer present in ${mutation.file})`)
      allGood = false
      continue
    }
    writeFileSync(file, original.replace(mutation.find, mutation.replace))
    try {
      build()
      const { failed } = runSuite()
      if (failed > 0) console.log(`  RED   ${mutation.name} → ${failed} failed`)
      else { allGood = false; console.log(`  GREEN ${mutation.name} → THE SUITE DID NOT NOTICE`) }
    } finally {
      writeFileSync(file, original)
      build()
    }
  }
} finally {
  build()
}

const restored = runSuite()
console.log(`\nrestored: ${restored.failed === 0 ? 'tree-os-drop green again' : `STILL ${restored.failed} RED`}`)
if (restored.failed !== 0 || !allGood) process.exit(1)
