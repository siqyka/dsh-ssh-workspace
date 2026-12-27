/**
 * Reverse verification for the write-family seam takeover (writeBytes,
 * patchText, deleteFile, moveFile) and the `editText` version-object fix.
 *
 * Each mutation removes one piece of the rule from the hand-written source
 * tree, runs the owning suite, and requires it to go red; the source is
 * restored byte-for-byte in `finally`, and the restored tree must run green.
 * Every touched file's SHA-256 is checked against the baseline at the end.
 * Manual audit action, serial only, never in CI.
 *
 *   M1  deleteFile drops #assertWritable            → multi-root-write red
 *   M2  #requireFile accepts any version            → remote-fs red
 *   M3  #unlinkFenced drops assertFencedRealpath    → remote-fs red
 *   M4  REMOTE_METHODS loses 'patchText'            → local-passthrough red
 *   M5  editText compares `expected` directly again → remote-fs red
 *   M6  moveFile ignores expectedDestination        → remote-fs red
 *
 * Run: node scripts/reverse/reverse-verify-patch-fs-seams.mjs
 */

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const REMOTE_FS_SUITE = 'tests/fs/remote-fs-smoke.mjs'
const MULTI_ROOT_SUITE = 'tests/core/multi-root-write-smoke.mjs'
const PASSTHROUGH_SUITE = 'tests/fs/local-passthrough-smoke.mjs'

const MUTATIONS = [
  {
    id: 'M1',
    name: 'deleteFile drops the #assertWritable fence',
    file: 'src/fs/remote-fs.js',
    find: '    if (!isRemotePath(display)) return await this.#localDelete(target, expected, signal, sandboxPolicy)\n    const parts = this.#parse(display)\n    this.#assertWritable(parts, sandboxPolicy)',
    replace: '    if (!isRemotePath(display)) return await this.#localDelete(target, expected, signal, sandboxPolicy)\n    const parts = this.#parse(display)',
    suite: MULTI_ROOT_SUITE,
  },
  {
    id: 'M2',
    name: '#requireFile stops checking the expected version',
    file: 'src/fs/remote-fs.js',
    find: '    if (expectedVersion !== undefined && expectedVersion !== null && versionOf(existing) !== expectedVersion) {',
    replace: '    if (false && expectedVersion !== undefined && expectedVersion !== null && versionOf(existing) !== expectedVersion) {',
    suite: REMOTE_FS_SUITE,
  },
  {
    id: 'M3',
    name: '#unlinkFenced drops the parent realpath check',
    file: 'src/fs/remote-fs.js',
    find: '      await assertFencedRealpath(sftp, parts.alias, parts.remotePath, writeFenceRoots(this.roots, parts), { includeLeaf: false, verb })\n      throwIfAborted(signal, verb)\n      await unlinkStrict(sftp, parts.remotePath, parts.displayPath, verb)',
    replace: '      throwIfAborted(signal, verb)\n      await unlinkStrict(sftp, parts.remotePath, parts.displayPath, verb)',
    suite: REMOTE_FS_SUITE,
  },
  {
    id: 'M4',
    name: "REMOTE_METHODS loses 'patchText'",
    file: 'src/patch/patch-fs.js',
    find: "  'editText',\n  'patchText',\n  'deleteFile',",
    replace: "  'editText',\n  'deleteFile',",
    suite: PASSTHROUGH_SUITE,
  },
  {
    id: 'M5',
    name: 'editText compares the { version } object directly again',
    file: 'src/fs/remote-fs.js',
    find: "    const wanted = typeof expected === 'string' ? expected : expected?.version",
    replace: '    const wanted = expected',
    suite: REMOTE_FS_SUITE,
  },
  {
    id: 'M6',
    name: 'moveFile ignores options.expectedDestination',
    file: 'src/fs/remote-fs.js',
    find: '    const dstExisting = await this.#writeTarget(dstParts, options?.expectedDestination)',
    replace: '    const dstExisting = await this.#writeTarget(dstParts, undefined)',
    suite: REMOTE_FS_SUITE,
  },
]

const env = {
  ...process.env,
  DSH_CORE_ROOT: process.env.DSH_CORE_ROOT || path.join(root, 'tests', '.peer-stubs', 'node_modules'),
}

function hashOf (buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function runSuite (suite) {
  const result = spawnSync(process.execPath, [suite], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180_000,
    env,
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const match = /=== (\d+) passed, (\d+) failed ===/u.exec(output)
  return {
    status: result.status,
    passed: match === null ? null : Number(match[1]),
    failed: match === null ? null : Number(match[2]),
    hasSummary: match !== null,
    output,
  }
}

const touchedFiles = [...new Set(MUTATIONS.map((mutation) => mutation.file))]
const baseline = new Map(touchedFiles.map((file) => [file, readFileSync(path.join(root, file))]))

let allGood = true
for (const mutation of MUTATIONS) {
  const file = path.join(root, mutation.file)
  const original = baseline.get(mutation.file)
  const originalHash = hashOf(original)
  const text = original.toString('utf8')
  if (!text.includes(mutation.find)) {
    allGood = false
    console.log(`  SKIP  ${mutation.id} ${mutation.name}\n        (pattern not present — the mutation no longer applies)`)
    continue
  }
  try {
    writeFileSync(file, text.replace(mutation.find, mutation.replace))
    const run = runSuite(mutation.suite)
    if (run.status !== 0 && run.failed !== null && run.failed > 0) {
      console.log(`  RED   ${mutation.id} ${mutation.name} → ${mutation.suite}: ${run.failed} failed (exit ${run.status})`)
    } else {
      allGood = false
      console.log(`  GREEN ${mutation.id} ${mutation.name} → ${mutation.suite} DID NOT NOTICE (exit ${run.status}, failed ${String(run.failed)}${run.hasSummary ? '' : ', no suite summary'})`)
    }
  } finally {
    writeFileSync(file, original)
    const restored = readFileSync(file)
    if (hashOf(restored) !== originalHash) {
      allGood = false
      console.log(`  ERROR ${mutation.file} was not restored byte-for-byte (sha256 mismatch)`)
    }
  }
}

for (const suite of [REMOTE_FS_SUITE, MULTI_ROOT_SUITE, PASSTHROUGH_SUITE]) {
  const green = runSuite(suite)
  if (green.status === 0 && green.failed === 0 && green.hasSummary) {
    console.log(`  GREEN restored tree → ${suite}: ${green.passed} passed, 0 failed`)
  } else {
    allGood = false
    console.log(`  FAIL  restored tree is not green → ${suite} (exit ${green.status}, failed ${String(green.failed)})`)
    if (!green.hasSummary) console.log(green.output.split('\n').slice(-20).join('\n'))
  }
}

const intact = touchedFiles.every((file) => hashOf(readFileSync(path.join(root, file))) === hashOf(baseline.get(file)))
if (!intact) allGood = false
console.log(intact ? `  SHA-256 intact for ${touchedFiles.length} touched files` : '  ERROR touched files differ from their baseline SHA-256')

console.log(allGood ? '\nreverse-verify-patch-fs-seams: ok' : '\nreverse-verify-patch-fs-seams: FAILED')
process.exit(allGood ? 0 : 1)
