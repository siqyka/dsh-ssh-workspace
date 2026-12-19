/**
 * Smoke-test runner for dsh-ssh-workspace.
 *
 * Runs every `*-smoke.mjs` suite in this directory, in a fixed order, each as
 * its own child process so a crashed suite cannot take the others down.
 * Suites that need a live SSH host or the assembled DSH tree skip themselves
 * (exit 0 with a SKIP note) when their environment variables are unset, so a
 * bare checkout always runs the pure suites.
 *
 * Three suites need the host's own framework rather than a stand-in — Cordis
 * service ordering (lifecycle), profile boot (boot), and the enforced schema
 * subset (tool-schemas). Those still skip unless DSH_CORE_ROOT names a REAL
 * assembled tree; a stub cannot verify what they exist to verify, and a false
 * pass would be worse than an honest skip.
 *
 * ## Four outcomes, not two
 *
 * A skipping suite exits 0, which is indistinguishable from a passing one at the
 * process level. That is how a summary could read "all green" while several
 * suites had never executed. The runner therefore classifies each suite as
 * pass / partial / skip / fail and prints the non-passing ones by name, so a
 * reader can see exactly which evidence is missing.
 *
 * `partial` is the case that used to be invisible: the suite ran its own assertions
 * successfully and then skipped one environment-dependent section. It is not
 * a failure (the sections that could run did pass), but it is also not a pass
 * and must never be folded into the pass count.
 *
 * Usage:
 *   node tests/run.mjs                 # everything (live suites skip if not configured)
 *   node tests/run.mjs live acceptance # only the named suites
 *
 * Environment (all optional):
 *   DSH_CORE_ROOT     node_modules dir holding @deepseek-ai/* and ssh2
 *                     (e.g. an assembled copy of the installed app's tree).
 *                     When unset, a minimal stub root is generated under
 *                     tests/.peer-stubs so the peer-dependent suites RUN instead
 *                     of skipping — a skipped suite cannot fail, and one such
 *                     skip is how a broken route shipped green.
 *   DSH_NO_PEER_STUBS set to 1 to never generate the stub root
 *   DSH_WS_TEST_ALIAS an alias from the host store / ~/.ssh/config to test against
 *   DSH_WS_TEST_DIR   remote scratch parent dir (default /tmp/dsh-ssh-workspace-test)
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { installPeerStubs } from './peer-stubs.mjs'
import { classifySuite } from './support/run-state.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

/** Suite order: pure checks first, live-host suites last. */
const SUITES = [
  'protocol',
  'peers',
  'peer-mode',
  'diagnostics',
  'reconnect',
  'fake-transport',
  'connect-errors',
  'replay',
  'host-intent',
  'host-listing',
  'ssh-config',
  'repo-checks',
  'doc-numbers',
  'upstream-contract',
  'host-shapes',
  'patch-sandbox',
  'remote-fs',
  'read-window',
  'patch-ptc',
  'audit',
  'shell-audit',
  'redaction-report',
  'diagnosis',
  'workspace-ownership',
  'remote-skills',
  'toast',
  'client-shape',
  'remote-mark',
  'presentation-tokens',
  'client-chunk',
  'client-deps',
  'panel-ctx',
  'selection',
  'tree-gestures',
  'tree-menu-model',
  'composer-insert',
  'tree-os-drop',
  'selection-targets',
  'batch-target',
  'download-icon',
  'browser-rows',
  'path-preview',
  'host-card',
  'mutations',
  'text-routes',
  'file-preview',
  'host-disable',
  'command-log',
  'command-log-multiprocess',
  'text-encoding',
  'file-editor',
  'markdown',
  'backdrop-dismiss',
  'directory-flow-compat',
  'projection-relax',
  'projection-real',
  'tree-transfer',
  'archive',
  'locale-register',
  'detach',
  'probe',
  'capture-bridge',
  'local-passthrough',
  'lifecycle',
  'phase6',
  'remote-git-env',
  'jump-tunnels',
  'forwarding',
  'watch',
  'command-approval',
  'status-provenance',
  'transfer-rules',
  'store-secrets',
  'transfer',
  'transfer-retry',
  'transfer-packed',
  'transfer-incremental',
  'transfer-queue',
  'transfer-copy',
  'transfer-conflict',
  'mode-gate',
  'terminal',
  'remote-shells',
  'commit-history',
  'exec-stream',
  'session-catchup',
  'local-changes-remote',
  'transport',
  'capabilities',
  'routes',
  'dirs-listing',
  'boot',
  'agent-scope',
  'tool-schemas',
  'tool-results',
  'live',
  // The FX/04–07 hardening wave (P15–P19, P24, P25) and FF/22 M1–M2 landed
  // with no behaviour assertions at all: the fixes were checked by reading the
  // diff. These five suites are the coverage those commits should have had,
  // and they are pure module tests — no host, no peer stub, no fixture tree.
  'content-policy',
  'remote-env',
  'tar-entries',
  'state-primitives',
  'operation-journal',
  'operation-controller',
  'acceptance',
]

const requested = process.argv.slice(2)
const names = requested.length > 0 ? SUITES.filter(name => requested.includes(name)) : SUITES
if (names.length === 0) {
  console.error(`no suite matches ${JSON.stringify(requested)}; known: ${SUITES.join(', ')}`)
  process.exit(2)
}

// A checkout without an assembled DSH tree used to skip every suite that imports
// the route family or remote-fs.js. Skipping is not passing: this run generates a
// minimal stub root unless the caller supplied a real one (or opted out), so the
// plugin's own logic is exercised on a bare checkout too. Suites that need a LIVE
// host still skip on DSH_WS_TEST_ALIAS — a stub cannot fake an SSH server.
const childEnv = { ...process.env }
if (!childEnv.DSH_CORE_ROOT && childEnv.DSH_NO_PEER_STUBS !== '1') {
  try {
    childEnv.DSH_CORE_ROOT = installPeerStubs(path.join(here, '.peer-stubs'))
    console.log(`\n[peer stubs: ${childEnv.DSH_CORE_ROOT}]`)
  } catch (error) {
    console.log(`\n[warn: could not build the peer stub root: ${error instanceof Error ? error.message : String(error)}]`)
  }
}

/**
 * Per-suite outcomes, in four states.
 *
 * A suite that skips exits 0, exactly like one that passes, so "everything
 * green" used to be able to mean "several suites never ran". The exit code is
 * the only channel a child process has, so classification reads the summary the
 * suite prints plus its line-leading SKIP lines. `partial` is a suite that
 * passed at least one assertion and skipped a section, which is neither a pass
 * nor a skip.
 *
 * @type {Array<{name: string, state: 'pass'|'partial'|'skip'|'fail', passed: number, failed: number, skipLines: string[], detail?: string}>}
 */
const outcomes = []
for (const name of names) {
  const file = path.join(here, `${name}-smoke.mjs`)
  console.log(`\n──────────────────────────  ${name}-smoke  ──────────────────────────`)
  if (!existsSync(file)) {
    console.log(`  FAIL  suite file is missing: ${file}`)
    outcomes.push({ name, state: 'fail', detail: 'suite file is missing' })
    continue
  }
  // Output is captured AND forwarded: the user still watches the suite run live,
  // and the runner keeps the text it needs to classify the outcome.
  const result = spawnSync(process.execPath, [file], { encoding: 'utf8', env: childEnv })
  if (result.stdout !== null && result.stdout !== undefined && result.stdout !== '') process.stdout.write(result.stdout)
  if (result.stderr !== null && result.stderr !== undefined && result.stderr !== '') process.stderr.write(result.stderr)
  if (result.error !== undefined && result.error !== null) {
    console.log(`  FAIL  could not spawn the suite: ${result.error.message}`)
    outcomes.push({ name, state: 'fail', detail: result.error.message })
    continue
  }
  // A skip LINE, not the word "skip" anywhere: a suite's prose may mention it.
  // The summary is the proof that the suite reached its own assertions; a
  // missing summary is a failure, not an honest skip.
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const outcome = classifySuite({ status: result.status, output })
  const detail = result.status !== 0
    ? `exit ${result.status}`
    : outcome.state === 'fail' && outcome.failed > 0
      ? `${outcome.failed} assertion(s) failed`
      : outcome.state === 'fail'
        ? 'no passing assertions and no suite summary'
        : undefined
  outcomes.push({ name, ...outcome, ...(detail === undefined ? {} : { detail }) })
}

const failed = outcomes.filter(outcome => outcome.state === 'fail')
const skipped = outcomes.filter(outcome => outcome.state === 'skip')
const partial = outcomes.filter(outcome => outcome.state === 'partial')
const passed = outcomes.filter(outcome => outcome.state === 'pass')

console.log(`\n=== run.mjs: ${passed.length} passed, ${partial.length} partial, ${skipped.length} skipped, ${failed.length} failed (${names.length} suite(s)) ===`)
// Skips are listed by name and never folded into the pass count: a reader must
// be able to see which evidence is missing, not just that nothing failed.
if (skipped.length > 0) {
  console.log('skipped (did NOT run — set the environment each suite names to include them):')
  for (const outcome of skipped) console.log(`  SKIP  ${outcome.name}-smoke`)
}
if (partial.length > 0) {
  console.log('partial (ran what it could, then skipped an environment-dependent section):')
  for (const outcome of partial) {
    console.log(`  PARTIAL  ${outcome.name}-smoke — ran ${outcome.passed} assertion(s)`)
    for (const line of outcome.skipLines) console.log(`           ${line.trim()}`)
  }
}
if (failed.length > 0) {
  console.log('failed:')
  for (const outcome of failed) console.log(`  FAIL  ${outcome.name}-smoke${outcome.detail === undefined ? '' : ` — ${outcome.detail}`}`)
}
process.exit(failed.length === 0 ? 0 : 1)
