/**
 * Dependency failures are diagnosed, not fatal at activation.
 *
 * The plugin imports its host peers and ssh2 lazily; a deployment where one of
 * them is missing must still activate far enough to register the status tool
 * and report `dependency:ssh2` / `peer:*` as ERROR findings. The test copies
 * `src/` into a temporary tree with no node_modules so `requirePeer()` cannot
 * find any of the required packages, applies the plugin to a minimal host, and
 * calls the real `ssh_workspace_status` tool.
 *
 * Run: node tests/core/dependency-failure-smoke.mjs
 */

import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${label}`)
  } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== dependency failure smoke ===\n')

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'dsh-ssh-workspace-deps-'))
try {
  cpSync(path.join(repoRoot, 'src'), path.join(tempRoot, 'src'), { recursive: true })
  cpSync(path.join(repoRoot, 'package.json'), path.join(tempRoot, 'package.json'))
  mkdirSync(path.join(tempRoot, 'empty-peers'), { recursive: true })
  mkdirSync(path.join(tempRoot, 'home'), { recursive: true })

  const child = path.join(tempRoot, 'child.mjs')
  writeFileSync(child, `
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const tempRoot = process.env.DSH_DEP_TEMP
const repoRoot = process.env.DSH_DEP_REPO
const { createHost, LocalBackend } = await import(pathToFileURL(path.join(repoRoot, 'tests/support/plugin-host.mjs')).href)
const plugin = await import(pathToFileURL(path.join(tempRoot, 'src/index.js')).href)
const routes = []
const webServer = {
  host: '127.0.0.1',
  server: {},
  register (route) { routes.push(route); return () => { const index = routes.indexOf(route); if (index !== -1) routes.splice(index, 1) } },
}
const host = createHost({ services: { fs: new LocalBackend(), webServer } })
host.apply(plugin.apply, { enabled: true })
const tool = host.ctx.tools.get('ssh_workspace_status')
if (tool === undefined) throw new Error('status tool was not registered')
const status = await tool.execute()
const statusRoute = routes.find(route => route.path === '/api/dsh-ssh-workspace/status')
if (statusRoute === undefined) throw new Error('status route was not registered')
let routeBody = ''
const res = {
  headersSent: false,
  removeHeader () {},
  writeHead (_status, _headers) { this.headersSent = true },
  write (chunk) { routeBody += String(chunk); return true },
  end (chunk) { if (chunk !== undefined) routeBody += String(chunk); this.headersSent = true },
}
await statusRoute.handler({
  method: 'GET',
  url: '/api/dsh-ssh-workspace/status',
  headers: { host: '127.0.0.1:9989' },
  socket: { remoteAddress: '127.0.0.1', localPort: 9989 },
  on () {},
}, res)
console.log(JSON.stringify({
  toolNames: host.ctx.tools.list().map(entry => entry.name),
  diagnosis: status.diagnosis,
  routeDiagnosis: JSON.parse(routeBody).diagnosis,
  warnings: host.logs.filter(line => line.includes('ssh-workspace:') && line.includes('warn')),
}))
process.exit(0)
`, 'utf8')

  const result = spawnSync(process.execPath, [child], {
    cwd: tempRoot,
    encoding: 'utf8',
    timeout: 120_000,
    env: {
      ...process.env,
      DSH_DEP_TEMP: tempRoot,
      DSH_DEP_REPO: repoRoot,
      DSH_CORE_ROOT: '',
      DSH_PEER_ROOT: path.join(tempRoot, 'empty-peers'),
      DSH_HOME: path.join(tempRoot, 'home'),
      DSH_PROFILE_DIR: '',
      DSH_PROFILE: '',
    },
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  check('activation with no peers does not crash the status surface',
    result.status === 0 && !result.error, result.error?.message ?? output.slice(-1500))
  let parsed
  try { parsed = JSON.parse((result.stdout ?? '').trim().split(/\r?\n/u).at(-1) ?? '') } catch { parsed = undefined }
  check('the status tool is registered despite missing peers',
    Array.isArray(parsed?.toolNames) && parsed.toolNames.includes('ssh_workspace_status'),
    output.slice(-1500))
  const diagnosis = parsed?.diagnosis
  check('the diagnosis reports an ERROR verdict instead of an empty one',
    diagnosis?.state === 'error' && diagnosis?.error >= 5, JSON.stringify(diagnosis))
  check('the /status route still answers with the dependency ERROR',
    parsed?.routeDiagnosis?.state === 'error' &&
      (parsed?.routeDiagnosis?.findings ?? []).some(entry => entry.id === 'dependency:ssh2' && entry.state === 'error'),
    JSON.stringify(parsed?.routeDiagnosis))
  const ids = (diagnosis?.findings ?? []).map(entry => entry.id)
  check('ssh2 missing is a dependency ERROR',
    ids.includes('dependency:ssh2') &&
      diagnosis.findings.find(entry => entry.id === 'dependency:ssh2')?.state === 'error',
    JSON.stringify(diagnosis?.findings))
  check('every required DSH peer missing is a peer ERROR',
    ['peer:@deepseek-ai/dsh-fs', 'peer:@deepseek-ai/dsh-tools', 'peer:@deepseek-ai/cordis', 'peer:@deepseek-ai/dsh']
      .every(id => ids.includes(id) &&
        diagnosis.findings.find(entry => entry.id === id)?.state === 'error'),
    JSON.stringify(diagnosis?.findings))
  check('activation logs the missing dependencies',
    Array.isArray(parsed?.warnings) && parsed.warnings.some(line => line.includes('ssh2')),
    (parsed?.warnings ?? []).join(' | '))
  check('the report text names the dependency failures',
    typeof diagnosis?.state === 'string' && readFileSync(path.join(repoRoot, 'src/report/report.js'), 'utf8').includes('dependencyFailures'),
    'report input lost dependencyFailures')
} finally {
  rmSync(tempRoot, { recursive: true, force: true })
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
