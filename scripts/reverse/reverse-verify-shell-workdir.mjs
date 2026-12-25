/**
 * Reverse verification for the shell workdir routing fix.
 *
 * A remote session receives two spellings the old `ssh://`-prefix gate sent to
 * the LOCAL executor: a bare POSIX absolute path (`/srv/other`, an extra
 * directory) and a Windows-separator `ssh://` spelling (`ssh://box/ws\sub`,
 * joined by the Host with `node:path.sep`). Each mutation removes one piece of
 * the routing rule from the hand-written source tree, runs
 * `tests/core/mode-gate-smoke.mjs`, and requires the suite to go red; the
 * source is restored byte-for-byte in `finally`, and the SHA-256 of every
 * touched file must match its pre-run value.
 *
 * Manual audit action, serial only, never in CI.
 *
 * Run: node scripts/reverse/reverse-verify-shell-workdir.mjs
 */

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SUITE = 'tests/core/mode-gate-smoke.mjs'
// Build backslash-bearing patterns from char code 92 so no shell/JSON edit can
// silently halve or double a regex escape inside this script's `find` strings.
const BS = String.fromCharCode(92)
const FOLD = `workdir.replace(/${BS}${BS}/gu, '/')`

const MUTATIONS = [
  {
    name: 'the shell seam goes back to an ssh://-only gate',
    file: 'src/patch/patch-shell.js',
    find: '    const target = resolveShellExecutionTarget(spec, {\n' +
      '      sessionCwd: sessionCwdOfSpec(spec, sessions),\n' +
      '      isLocalPassthrough: (candidate) => options.passthrough?.matches?.(candidate) === true,\n' +
      '    })',
    replace: "    const target = spec !== null && typeof spec === 'object' && isRemotePath(spec.workdir)\n" +
      "      ? { kind: 'remote', workdir: spec.workdir }\n" +
      "      : { kind: 'local' }",
  },
  {
    name: 'Windows separators in an ssh:// workdir are no longer folded',
    file: 'src/core/protocol.js',
    find: `unwrapHostJoinedRemoteWorkdir(${FOLD}, options?.sessionCwd)`,
    replace: 'unwrapHostJoinedRemoteWorkdir(workdir, options?.sessionCwd)',
  },
  {
    name: 'the local-passthrough matcher is ignored for bare POSIX workdirs',
    file: 'src/core/protocol.js',
    find: '  if (typeof options.isLocalPassthrough === \'function\') {\n' +
      '    let passthrough\n' +
      '    try {\n' +
      '      passthrough = options.isLocalPassthrough(workdir) === true\n' +
      '    } catch {\n' +
      '      // A matcher that cannot answer must not reroute a tree the user may have\n' +
      '      // configured as local; the conservative reading is "local", matching the\n' +
      '      // matcher\'s own fail-closed default.\n' +
      '      return { kind: \'local\' }\n' +
      '    }\n' +
      '    if (passthrough) return { kind: \'local\' }\n' +
      '  }',
    replace: '  // local passthrough deliberately skipped by reverse verification',
  },
  {
    name: 'a non-ssh:// sessionCwd no longer forces a local verdict',
    file: 'src/core/protocol.js',
    find: '  const sessionCwd = options?.sessionCwd\n' +
      '  if (typeof sessionCwd !== \'string\' || !isRemotePath(sessionCwd)) return { kind: \'local\' }',
    replace: '  const sessionCwd = options?.sessionCwd\n' +
      '  if (typeof sessionCwd !== \'string\') return { kind: \'local\' }\n' +
      '  if (!isRemotePath(sessionCwd)) return { kind: \'remote\', workdir: formatRemotePath(\'box\', workdir) }',
  },
  {
    name: 'a Host-joined full ssh:// workdir is not unwrapped from session cwd',
    file: 'src/core/protocol.js',
    find: `    const target = unwrapHostJoinedRemoteWorkdir(${FOLD}, options?.sessionCwd)`,
    replace: '    const target = workdir',
  },
  {
    name: 'a path.resolve-mangled pwsh workdir is no longer recovered to the remote host',
    file: 'src/core/protocol.js',
    find: `  const pwshRemote = recoverPwshResolvedRemoteWorkdir(${FOLD})`,
    replace: '  const pwshRemote = undefined',
  },
  {
    name: 'the session cwd fallback through the sessions service is dropped',
    file: 'src/patch/patch-shell.js',
    find: '  const policySessionId = spec?.sandboxPolicy?.sessionId\n' +
      '  const owner = sessionIdOfSpec(spec) ?? (\n' +
      '    typeof policySessionId === \'string\' && policySessionId !== \'\' ? policySessionId : undefined\n' +
      '  )\n' +
      '  if (owner === undefined || typeof sessions?.get !== \'function\') return undefined\n' +
      '  try {\n' +
      '    const cwd = sessions.get(owner)?.header?.cwd\n' +
      '    return typeof cwd === \'string\' && isRemotePath(cwd) ? cwd : undefined\n' +
      '  } catch {\n' +
      '    // A session that cannot be read (disposed store, malformed record) leaves\n' +
      '    // the spec to the local executor; a routing decision must not throw.\n' +
      '    return undefined\n' +
      '  }',
    replace: '  return undefined',
  },
]

/** SHA-256 of one file's current UTF-8 contents. */
const sha256 = (file) => createHash('sha256').update(readFileSync(path.join(root, file), 'utf8'), 'utf8').digest('hex')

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

const touched = [...new Set(MUTATIONS.map((mutation) => mutation.file))]
const baseline = new Map(touched.map((file) => [file, sha256(file)]))

let allGood = true
for (const mutation of MUTATIONS) {
  const file = path.join(root, mutation.file)
  const original = readFileSync(file, 'utf8')
  const occurrences = original.split(mutation.find).length - 1
  if (occurrences !== 1) {
    allGood = false
    console.log(`  SKIP  ${mutation.name}\n        (pattern occurs ${occurrences} times, expected exactly once)`)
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
    if (readFileSync(file, 'utf8') !== original) {
      allGood = false
      console.log(`  ERROR ${mutation.file} was not restored byte-for-byte`)
    }
  }
}

let hashesMatch = true
for (const file of touched) {
  const before = baseline.get(file)
  const after = sha256(file)
  if (before !== after) {
    hashesMatch = false
    console.log(`  HASH  ${file} CHANGED across the run: ${before} → ${after}`)
  } else {
    console.log(`  HASH  ${file} unchanged (${after})`)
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

console.log(allGood && hashesMatch ? '\nreverse-verify-shell-workdir: ok' : '\nreverse-verify-shell-workdir: FAILED')
process.exit(allGood && hashesMatch ? 0 : 1)
