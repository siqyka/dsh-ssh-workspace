/**
 * Reverse verification for FX/10 client build migration.
 *
 * Two mutations: removing a main export breaks the borrow check, and a broken
 * registration shell makes a chunk load fail loudly instead of registering
 * nothing. Audit action, not a CI step.
 *
 * Run: node scripts/reverse/reverse-verify-client-build.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function run (args, timeout = 120_000) {
  return spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout })
}

function chunkLoads (file) {
  let registration
  const context = {
    window: { __ModuleLoader__: { load: (value) => { registration = value } } },
    console,
    Symbol,
    Object,
  }
  vm.createContext(context)
  try {
    vm.runInContext(readFileSync(file, 'utf8'), context, { filename: file })
    return { registration }
  } catch (error) {
    return { error }
  }
}

let allGood = true

// 1. Removing a main export that lazy chunks borrow must fail client-deps.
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
      const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
      if (result.status !== 0 && output.includes('pickerShowsFiles')) {
        console.log('  RED   removing pickerShowsFiles from the main export → borrow check fails loudly')
      } else {
        allGood = false
        console.log(`  GREEN removing pickerShowsFiles from the main export → THE CHECK DID NOT NOTICE (status ${result.status})`)
      }
    } finally {
      writeFileSync(file, original)
    }
  }
}

// 2. A broken banner registration shell must make a chunk fail visibly.
{
  const builder = path.join(root, 'scripts/build/build-client.mjs')
  const original = readFileSync(builder, 'utf8')
  const find = '"window.__ModuleLoader__.load({",'
  if (!original.includes(find)) {
    console.log('  SKIP  breaking the banner registration shell (pattern absent)')
    allGood = false
  } else {
    writeFileSync(builder, original.replace(find, '"window.__ModuleLoader__.load(",') )
    try {
      const built = run(['scripts/build/build-client.mjs'])
      if (built.status !== 0) {
        console.log(`  SKIP  breaking the banner registration shell (build failed: ${(built.stderr ?? '').trim()})`)
        allGood = false
      } else {
        const loaded = chunkLoads(path.join(root, 'lib/client/client.icons.js'))
        if (loaded.error !== undefined && loaded.registration === undefined) {
          console.log(`  RED   breaking the banner registration shell → chunk load throws ${loaded.error.name}: ${loaded.error.message}`)
        } else {
          allGood = false
          console.log('  GREEN breaking the banner registration shell → THE LOADER ACCEPTED IT SILENTLY')
        }
      }
    } finally {
      writeFileSync(builder, original)
      const restored = run(['scripts/build/build-client.mjs'])
      if (restored.status !== 0) {
        allGood = false
        console.log(`  RESTORE FAILED: ${(restored.stderr ?? '').trim()}`)
      }
    }
  }
}

const check = run(['scripts/build/build-client.mjs', '--check'])
const restoredChunk = chunkLoads(path.join(root, 'lib/client/client.icons.js'))
if (check.status !== 0 || restoredChunk.error !== undefined || restoredChunk.registration === undefined) {
  allGood = false
  console.log('restored: FAILED')
} else {
  console.log('restored: client artifacts match their sources and the icons chunk registers again')
}
if (!allGood) process.exit(1)
