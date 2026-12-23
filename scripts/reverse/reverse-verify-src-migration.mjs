/**
 * Reverse verification for the `src/` -> `lib/` migration.
 *
 * Each mutation must make its gate red; every source file is restored before
 * the next check. Audit action, not a CI step.
 *
 * Run: node scripts/reverse/reverse-verify-src-migration.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function run (args) {
  return spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 180_000 })
}

function outputOf (result) {
  return `${result.stdout ?? ''}${result.stderr ?? ''}`
}

let allGood = true

// 1. A source edit without rebuilding must be caught by check:lib.
{
  const file = path.join(root, 'src/core/protocol.js')
  const original = readFileSync(file, 'utf8')
  const find = "const SSH_SCHEME = 'ssh'"
  if (!original.includes(find)) {
    console.log('  SKIP  mutating src/core/protocol.js (pattern absent)')
    allGood = false
  } else {
    writeFileSync(file, original.replace(find, "const SSH_SCHEME = 'sshx'"))
    try {
      const result = run(['scripts/build/build-lib.mjs', '--check'])
      const output = outputOf(result)
      if (result.status !== 0 && output.includes('lib/core/protocol.js')) {
        console.log('  RED   editing src/core/protocol.js without rebuilding → check:lib reports stale output')
      } else {
        allGood = false
        console.log(`  GREEN editing src/core/protocol.js → check:lib did not notice (status ${result.status})`)
      }
    } finally {
      writeFileSync(file, original)
    }
  }
}

// 2. Removing a main re-export must break the chunk borrow check.
{
  const file = path.join(root, 'src/client/entry/index.js')
  const original = readFileSync(file, 'utf8')
  const find = '  pickerShowsFiles,\n'
  if (!original.includes(find)) {
    console.log('  SKIP  removing pickerShowsFiles from the main export (pattern absent)')
    allGood = false
  } else {
    writeFileSync(file, original.replace(find, ''))
    try {
      const result = run(['scripts/check/client-map.mjs', '--check-deps'])
      const output = outputOf(result)
      if (result.status !== 0 && output.includes('pickerShowsFiles')) {
        console.log('  RED   removing pickerShowsFiles from the main export → check:client-map fails loudly')
      } else {
        allGood = false
        console.log(`  GREEN removing pickerShowsFiles → check:client-map did not notice (status ${result.status})`)
      }
    } finally {
      writeFileSync(file, original)
    }
  }
}

// 3. Swapping index.js out of the first manifest slot must fail source-order.
{
  const file = path.join(root, 'src/client/kernel/index.js')
  const original = readFileSync(file, 'utf8')
  const find = ' * index.js\n * selectors.js\n * os-drop.js\n'
  if (!original.includes(find)) {
    console.log('  SKIP  swapping the kernel @source-order entries (pattern absent)')
    allGood = false
  } else {
    writeFileSync(file, original.replace(find, ' * selectors.js\n * index.js\n * os-drop.js\n'))
    try {
      const result = run(['scripts/check/client-map.mjs'])
      const output = outputOf(result)
      if (result.status !== 0 && output.includes('index.js must be the first entry')) {
        console.log('  RED   swapping index.js out of the first @source-order slot → check:client-map fails loudly')
      } else {
        allGood = false
        console.log(`  GREEN swapping the @source-order entries → check:client-map did not notice (status ${result.status})`)
      }
    } finally {
      writeFileSync(file, original)
    }
  }
}

const libCheck = run(['scripts/build/build-lib.mjs', '--check'])
const mapCheck = run(['scripts/check/client-map.mjs', '--check-deps'])
if (libCheck.status !== 0 || mapCheck.status !== 0) {
  allGood = false
  console.log('restored: FAILED')
  console.log(outputOf(libCheck))
  console.log(outputOf(mapCheck))
} else {
  console.log('restored: check:lib and check:client-map pass again')
}

if (!allGood) process.exit(1)
