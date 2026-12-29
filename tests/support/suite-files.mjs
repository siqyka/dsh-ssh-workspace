/**
 * Where every smoke suite lives under `tests/`.
 *
 * The runner and the documentation checks both need the same name -> path
 * mapping. Keeping it here stops a moved suite from being "found" by one
 * reader and missed by another.
 */
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const testsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const SUITE_GROUPS = Object.freeze({
  core: [
    'protocol',
    'shared',
    'peers',
    'peer-mode',
    'diagnostics',
    'diagnosis',
    'dependency-failure',
    'redaction-report',
    'host-shapes',
    'seam-contracts',
    'upstream-contract',
    'repo-checks',
    'doc-numbers',
    'state-primitives',
    'content-policy',
    'remote-env',
    'tar-entries',
    'operation-journal',
    'operation-controller',
    'mode-gate',
    'multi-root-write',
  ],
  engine: [
    'reconnect',
    'audit',
    'shell-audit',
    'command-log',
    'command-log-multiprocess',
    'commit-history',
    'git-status',
    'exec-stream',
    'connection-lifecycle',
    'fake-transport',
    'replay',
    'connect-errors',
    'transport',
    'command-approval',
    'probe',
  ],
  hosts: [
    'host-intent',
    'hostkey-recovery',
    'host-listing',
    'ssh-config',
    'ssh-config-golden',
    'store-secrets',
    'jump-tunnels',
    'host-disable',
    'host-card',
  ],
  transfer: [
    'transfer',
    'transfer-retry',
    'transfer-packed',
    'transfer-incremental',
    'transfer-conflict',
    'transfer-copy',
    'transfer-rules',
    'archive',
  ],
  routes: [
    'routes',
    'text-routes',
    'text-encoding',
    'dirs-listing',
    'projection-relax',
    'projection-real',
    'status-provenance',
    'capabilities',
    'extra-dir-lease',
  ],
  client: [
    'client-chunk',
    'client-deps',
    'client-shape',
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
    'toast',
    'presentation-tokens',
    'remote-mark',
    'git-mark',
    'file-editor',
    'file-preview',
    'markdown',
    'locale-register',
    'backdrop-dismiss',
    'directory-flow-compat',
    'mutations',
    'tree-transfer',
    'transfer-queue',
    'forwarding',
    'edit-workspace-flow',
    'edit-workspace-icons',
  ],
  surface: [
    'workspace-ownership',
    'remote-skills',
    'remote-shells',
    'terminal',
    'detach',
    'session-catchup',
    'agent-scope',
    'tool-schemas',
    'tool-results',
    'watch',
    'remote-git-env',
    'phase6',
    'boot',
    'lifecycle',
    'live',
    'acceptance',
  ],
  fs: [
    'remote-fs',
    'workspace-files-bridge',
    'local-passthrough',
    'capture-bridge',
    'path-preview',
    'read-window',
    'open-latency',
    'local-changes-remote',
  ],
  patch: [
    'patch-ptc',
    'patch-sandbox',
  ],
})

export const SUITE_DIRS = Object.freeze(Object.fromEntries(
  Object.entries(SUITE_GROUPS).flatMap(([dir, names]) => names.map(name => [name, dir])),
))

/** Absolute path of one suite, or null when the name is not in the mapping. */
export function suiteFile (name) {
  const dir = SUITE_DIRS[name]
  return dir === undefined ? null : path.join(testsRoot, dir, `${name}-smoke.mjs`)
}

/** Every `*-smoke.mjs` file under the test groups, including unlisted ones. */
export function discoverSuiteFiles () {
  const found = []
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name === 'support' || entry.name === 'stubs' || entry.name.startsWith('.')) continue
        walk(path.join(directory, entry.name))
      } else if (entry.isFile() && entry.name.endsWith('-smoke.mjs')) {
        found.push({
          name: entry.name.replace(/-smoke\.mjs$/u, ''),
          file: path.join(directory, entry.name),
        })
      }
    }
  }
  walk(testsRoot)
  return found
}
