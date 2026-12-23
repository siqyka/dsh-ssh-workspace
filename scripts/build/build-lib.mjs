#!/usr/bin/env node
/**
 * Build the complete `lib/` tree from `src/`.
 *
 * - Host modules are transformed one file at a time so relative imports,
 *   `import.meta.url`, and the published file layout stay intact.
 * - Browser parts are delegated to `scripts/build/build-client.mjs`.
 * - The editor engine is delegated to `scripts/build/build-editor-engine.mjs`.
 * - The two hand-written browser scripts are minified in place and keep their
 *   loader contract.
 *
 * `--check` rebuilds in memory, compares every committed artifact, and also
 * reports artifacts that no source produces. `--host` is the incremental host
 * branch used while the migration is in progress.
 */
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { transform } from 'esbuild'
import { migratedParts } from './client-src.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const srcDir = path.join(root, 'src')
const libDir = path.join(root, 'lib')
const check = process.argv.includes('--check')
const hostOnly = process.argv.includes('--host')

const RAW_CLIENT = [
  ['chunks.js', 'client.chunks.js'],
  ['markdown-worker.js', 'client.markdown-worker.js'],
]

async function walkJs(directory, prefix = '') {
  const files = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) {
      files.push(...await walkJs(path.join(directory, entry.name), relative))
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      files.push(relative)
    }
  }
  return files.sort()
}

async function listFiles(directory, prefix = '') {
  const files = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) files.push(...await listFiles(path.join(directory, entry.name), relative))
    else if (entry.isFile()) files.push(relative)
  }
  return files.sort()
}

async function hostSources() {
  if (!existsSync(srcDir)) return []
  const all = await walkJs(srcDir)
  return all.filter((relative) => !relative.startsWith('client/') && !relative.startsWith('editor-engine/'))
}

async function transformFile(source, relative) {
  const result = await transform(source, {
    loader: 'js',
    format: 'esm',
    platform: 'node',
    target: 'node20',
    charset: 'utf8',
    minify: false,
    legalComments: 'inline',
    sourcefile: `src/${relative}`,
  })
  return result.code
}

async function buildHostOutputs() {
  const outputs = new Map()
  for (const relative of await hostSources()) {
    const source = await readFile(path.join(srcDir, relative), 'utf8')
    outputs.set(relative, await transformFile(source, relative))
  }
  return outputs
}

async function buildRawClientOutputs() {
  const outputs = new Map()
  for (const [sourceName, outputName] of RAW_CLIENT) {
    const sourcePath = path.join(srcDir, 'client', sourceName)
    if (!existsSync(sourcePath)) {
      throw new Error(`missing src/client/${sourceName}`)
    }
    const source = await readFile(sourcePath, 'utf8')
    const result = await transform(source, {
      loader: 'js',
      platform: 'browser',
      target: ['chrome110', 'safari16'],
      charset: 'utf8',
      minify: true,
      legalComments: 'none',
      sourcefile: `src/client/${sourceName}`,
    })
    outputs.set(`client/${outputName}`, result.code)
  }
  return outputs
}

async function writeOutputs(outputs) {
  for (const [relative, text] of outputs) {
    const target = path.join(libDir, relative)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, text)
  }
}

async function expectedClientPaths() {
  const names = migratedParts(root).map(part => `client/${part.outputName}`)
  for (const [, outputName] of RAW_CLIENT) names.push(`client/${outputName}`)
  names.push('client/client.editor-engine.js')
  return names.sort()
}

async function compareHost(outputs) {
  const stale = []
  for (const [relative, text] of outputs) {
    const target = path.join(libDir, relative)
    const actual = existsSync(target) ? await readFile(target, 'utf8') : null
    if (actual !== text) stale.push(relative)
  }
  return stale
}

async function compareRaw(outputs) {
  const stale = []
  for (const [relative, text] of outputs) {
    const target = path.join(libDir, relative)
    const actual = existsSync(target) ? await readFile(target, 'utf8') : null
    if (actual !== text) stale.push(relative)
  }
  return stale
}

if (hostOnly) {
  const outputs = await buildHostOutputs()
  if (check) {
    const stale = await compareHost(outputs)
    if (stale.length > 0) {
      for (const relative of stale) console.error(`lib/${relative} is stale: run \`npm run build\``)
      process.exit(1)
    }
    console.log(`check:lib: ${outputs.size} host module(s) match src/`)
  } else {
    await writeOutputs(outputs)
    console.log(`built ${outputs.size} host module(s)`)
  }
} else if (check) {
  const host = await buildHostOutputs()
  const stale = await compareHost(host)
  const raw = await buildRawClientOutputs()
  stale.push(...await compareRaw(raw))
  execFileSync(process.execPath, [path.join(root, 'scripts/build/build-client.mjs'), '--check'], { stdio: 'inherit' })
  execFileSync(process.execPath, [path.join(root, 'scripts/build/build-editor-engine.mjs'), '--check'], { stdio: 'inherit' })

  const expected = new Set([...host.keys(), ...raw.keys(), ...await expectedClientPaths()])
  const actual = existsSync(libDir) ? await listFiles(libDir) : []
  for (const relative of actual) {
    if (!expected.has(relative)) stale.push(`extra: ${relative}`)
  }
  for (const relative of expected) {
    if (!actual.includes(relative)) stale.push(`missing: ${relative}`)
  }
  if (stale.length > 0) {
    for (const relative of stale) console.error(`lib/${relative} does not match its source`)
    process.exit(1)
  }
  console.log(`check:lib: ${expected.size} artifact(s) match src/`)
} else {
  await rm(libDir, { recursive: true, force: true })
  const host = await buildHostOutputs()
  await writeOutputs(host)
  const raw = await buildRawClientOutputs()
  await writeOutputs(raw)
  execFileSync(process.execPath, [path.join(root, 'scripts/build/build-client.mjs')], { stdio: 'inherit' })
  execFileSync(process.execPath, [path.join(root, 'scripts/build/build-editor-engine.mjs')], { stdio: 'inherit' })
  console.log(`built lib/: ${host.size} host module(s), ${raw.size} raw client script(s), client parts and editor engine`)
}
