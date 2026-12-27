/**
 * Reverse verification for the multi-root write fence (FF/26 §4.3).
 *
 * Each mutation removes one piece of the new rule from the hand-written source
 * tree, runs `tests/core/multi-root-write-smoke.mjs`, and requires the suite to
 * go red; the source is restored byte-for-byte in `finally`, and the restored
 * tree must run green. Manual audit action, serial only, never in CI.
 *
 *   A  extraRemoteRootsOf answers [] → the policy's grants never reach the fence
 *   B  the `/` filter is dropped        → a bare alias / "/" grant widens scope
 *   C  the router's #assertWritable stops passing extraRoots
 *   D  the upload gate stops passing extraRoots
 *   E  sessionExtraRemoteRootsOf answers [] (session other directories never grant)
 *   F  the otherRemoteDirectoriesOf main-subtree filter is removed
 *   G  the prompt context provider never emits text
 *   H  the workspace-write refusal goes back to "Switch this session ..."
 *
 * Run: node scripts/reverse/reverse-verify-multi-root-write.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SUITE = 'tests/core/multi-root-write-smoke.mjs'

const MUTATIONS = [
  {
    name: 'extraRemoteRootsOf answers [] (the policy grants never reach the fence)',
    file: 'src/core/mode-gate.js',
    find: "export function extraRemoteRootsOf (policy) {\n  const declared = policy?.additionalWritableRoots\n  const roots = normalizedExtraRemoteRoots(Array.isArray(declared) ? declared : [])\n  return roots.map(parts => `ssh://${parts.alias}${parts.remotePath}`)\n}",
    replace: "export function extraRemoteRootsOf (policy) {\n  void policy\n  return []\n}",
  },
  {
    name: 'the "/" filter is dropped (a bare alias or "/" becomes a grant)',
    file: 'src/core/mode-gate.js',
    find: "    if (parts === undefined || parts.remotePath === '/') continue",
    replace: '    if (parts === undefined) continue',
  },
  {
    name: 'the router write fence stops passing extraRoots',
    file: 'src/fs/remote-fs.js',
    find: 'workspaceWriteScopeRefusal(mode, policy?.workspaceRoot, parts, mergedExtras)',
    replace: 'workspaceWriteScopeRefusal(mode, policy?.workspaceRoot, parts)',
  },
  {
    name: 'the upload gate stops passing extraRoots',
    file: 'src/surface/tools.js',
    find: '          }, extraRemoteRootsOf(policy))',
    replace: '          })',
  },
  {
    name: 'sessionExtraRemoteRootsOf answers [] (session other directories never reach any fence)',
    file: 'src/core/mode-gate.js',
    find: '  const active = activeRemoteSessionDirectories\n  if (active === undefined) return []',
    replace: '  const active = activeRemoteSessionDirectories\n  if (active !== undefined) return []',
  },
  {
    name: 'the otherRemoteDirectoriesOf main-subtree exclusion is dropped',
    file: 'src/core/mode-gate.js',
    find: "    if (scopes.some(scope => scope.alias === parts.alias && isUnderRemoteRoot(scope.remotePath, parts.remotePath))) continue",
    replace: '    if (false) continue',
  },
  {
    name: 'the other-directories prompt context never emits text',
    file: 'src/core/mode-gate.js',
    find: "  return missing.length === 0 ? '' : `Other directories of this session: ${JSON.stringify(missing)}.`",
    replace: "return ''",
  },
  {
    name: 'the workspace-write refusal asks the model to switch the whole session mode',
    file: 'src/core/mode-gate.js',
    find: "      '`sandbox_permissions: \"danger-full-access\"` and a `justification` (approved for that one call only; the session stays in workspace-write). ' +\n",
    replace: "    'Switch this session to danger-full-access for paths elsewhere on the host. ' +\n",
  },
]

function runSuite () {
  const result = spawnSync(process.execPath, [SUITE], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180_000,
    env: {
      ...process.env,
      DSH_CORE_ROOT: process.env.DSH_CORE_ROOT || path.join(root, 'tests', '.peer-stubs', 'node_modules'),
    },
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

let allGood = true
for (const mutation of MUTATIONS) {
  const file = path.join(root, mutation.file)
  const original = readFileSync(file, 'utf8')
  if (!original.includes(mutation.find)) {
    allGood = false
    console.log(`  SKIP  ${mutation.name}\n        (pattern not present — the mutation no longer applies)`)
    continue
  }
  try {
    writeFileSync(file, original.replace(mutation.find, mutation.replace))
    const { status, failed, hasSummary } = runSuite()
    if (failed !== null && failed > 0 && status !== 0) {
      console.log(`  RED   ${mutation.name} → ${SUITE}: ${failed} failed (exit ${status})`)
    } else {
      allGood = false
      console.log(`  GREEN ${mutation.name} → ${SUITE} DID NOT NOTICE${hasSummary ? '' : ' (no suite summary)'} (exit ${status}, failed ${String(failed)})`)
    }
  } finally {
    writeFileSync(file, original)
    const restored = readFileSync(file, 'utf8')
    if (restored !== original) {
      allGood = false
      console.log(`  ERROR ${mutation.file} was not restored byte-for-byte`)
    }
  }
}

const green = runSuite()
if (green.status === 0 && green.failed === 0) {
  console.log(`  GREEN restored tree → ${SUITE}: ${green.passed} passed, 0 failed`)
} else {
  allGood = false
  console.log(`  FAIL  restored tree is not green (exit ${green.status}, failed ${String(green.failed)})`)
  if (!green.hasSummary) console.log(green.output.split('\n').slice(-20).join('\n'))
}

console.log(allGood ? '\nreverse-verify-multi-root-write: ok' : '\nreverse-verify-multi-root-write: FAILED')
process.exit(allGood ? 0 : 1)
