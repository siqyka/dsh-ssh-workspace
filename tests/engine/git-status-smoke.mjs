/**
 * FF/41 file-tree Git status: parser, Session-root ownership, route and real
 * repository integration.
 *
 * Run: node tests/engine/git-status-smoke.mjs
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createHost } from '../support/plugin-host.mjs'
import { installPeerStubs } from '../peer-stubs.mjs'
import {
  GIT_STATUS_LOCAL_TIMEOUT_MS,
  GIT_STATUS_REMOTE_TIMEOUT_MS,
  gitStatusArgv,
  parsePorcelainStatus,
  readGitStatus,
} from '../../src/engine/git-status.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '../..')

let passed = 0
let failed = 0
function check (label, condition, detail) {
  if (condition) {
    passed += 1
    console.log(`  PASS  ${label}`)
    return
  }
  failed += 1
  console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
}

console.log('\n=== git status smoke ===\n')

console.log('[argv]')
{
  const argv = gitStatusArgv()
  check('git is argv[0]', argv[0] === 'git')
  check('the command is status', argv.includes('status'))
  check('the porcelain format is fixed', argv.includes('--porcelain=v1') && argv.includes('-z'))
  check('untracked files use normal, not all', argv.includes('--untracked-files=normal') && !argv.includes('--untracked-files=all'))
  check('no unsupported status --relative option is passed', !argv.includes('--relative'))
  check('no pager or user shell can change it', argv.includes('--no-pager'))
  check('no write verb appears', !argv.some(part => /^(?:add|commit|checkout|reset|stash|clean|rm|mv|push|pull)$/u.test(part)))
}

console.log('\n[parser]')
{
  const parsed = parsePorcelainStatus([
    ' M modified.txt', 'M  staged.txt', 'A  added.txt', 'D  deleted.txt',
    'R  renamed.txt', 'old.txt', 'C  copied.txt', 'source.txt',
    'T  type.txt', '?? untracked.txt', '?? directory/', 'UU conflict.txt',
    'DD dd.txt', 'AA aa.txt', 'AU au.txt', 'UA ua.txt', 'DU du.txt', 'UD ud.txt',
    '?? 中文 文件.txt', '!! ignored.txt', '!! ignored/',
  ].join('\0') + '\0')
  const map = new Map(parsed.entries.map(entry => [entry.path, entry.status]))
  check('modified maps M', map.get('modified.txt') === 'M')
  check('staged modified maps M', map.get('staged.txt') === 'M')
  check('added maps A', map.get('added.txt') === 'A')
  check('deleted maps D', map.get('deleted.txt') === 'D')
  check('renamed maps R', map.get('renamed.txt') === 'R')
  check('the rename old path is consumed, not a second entry', !map.has('old.txt'))
  check('copied maps A and consumes its source path', map.get('copied.txt') === 'A' && !map.has('source.txt'))
  check('type change maps M', map.get('type.txt') === 'M')
  check('untracked file maps U', map.get('untracked.txt') === 'U')
  check('untracked directory is skipped', !map.has('directory/'))
  check('conflicts map !', ['conflict.txt', 'dd.txt', 'aa.txt', 'au.txt', 'ua.txt', 'du.txt', 'ud.txt'].every(file => map.get(file) === '!'))
  check('Chinese and spaces survive', map.get('中文 文件.txt') === 'U')
  check('ignored entries are skipped', !map.has('ignored.txt') && !map.has('ignored/'))

  const capped = parsePorcelainStatus(' M a\0 M b\0 M c\0', 2)
  check('entry cap keeps the first entries and flags truncation', capped.entries.length === 2 && capped.truncated === true)
  check('an exact cap is not truncated', parsePorcelainStatus(' M a\0 M b\0', 2).truncated === false)
  check('empty output parses as empty', parsePorcelainStatus('').entries.length === 0)
}

function fakeSubprocess (result = {}) {
  const calls = []
  return {
    calls,
    spawn (spec) {
      calls.push(spec)
      const isPrefix = spec.argv.includes('rev-parse')
      const stdoutText = isPrefix ? (result.prefix ?? '') : (result.stdout ?? '')
      const stdoutLossy = isPrefix ? (result.prefixLossy === true) : (result.lossy === true)
      return {
        collected: {
          stdout: { readFrom: () => ({ text: stdoutText, lossy: stdoutLossy }) },
          stderr: { readFrom: () => ({ text: isPrefix ? (result.prefixStderr ?? '') : (result.stderr ?? ''), lossy: false }) },
        },
        done: result.throw === undefined
          ? Promise.resolve({ exitCode: isPrefix ? (result.prefixExitCode ?? 0) : (result.exitCode ?? 0), signal: null })
          : Promise.reject(result.throw),
      }
    },
  }
}

function servicesFor (overrides = {}) {
  const session = { id: 'session-abc', header: { cwd: 'ssh://910b-05/repo' } }
  return {
    session,
    subprocess: fakeSubprocess({ stdout: ' M tracked.txt\0' }),
    sessions: { get: (id) => (id === session.id ? session : undefined) },
    workingDirectory: { get: () => 'ssh://910b-05/repo' },
    sessionQuery: undefined,
    sessionPolicy: () => ({ workspaceRoot: 'ssh://910b-05/repo', additionalWritableRoots: ['ssh://910b-05/extra'] }),
    diagnostics: { calls: [], record (kind, message, detail) { this.calls.push({ kind, message, detail }) } },
    ...overrides,
  }
}

console.log('\n[readGitStatus: remote]')
{
  const services = servicesFor()
  const result = await readGitStatus(services, { sessionId: 'session-abc' })
  check('remote success is available', result.ok === true && result.available === true, JSON.stringify(result))
  check('remote world and root are reported', result.world === 'remote' && result.root === 'ssh://910b-05/repo')
  check('entries are relative porcelain rows', result.entries.length === 1 && result.entries[0].path === 'tracked.txt' && result.entries[0].status === 'M')
  check('at is a number and truncated is a boolean', typeof result.at === 'number' && result.truncated === false)
  const prefixSpec = services.subprocess.calls.find(call => call.argv.includes('rev-parse'))
  const spec = services.subprocess.calls.find(call => call.argv.includes('status'))
  check('the prefix read is a fixed read-only rev-parse', prefixSpec !== undefined && prefixSpec.argv.includes('--show-prefix'))
  check('the bridge receives the remote cwd verbatim', spec.cwd === 'ssh://910b-05/repo')
  check('the status argv is the fixed status argv', JSON.stringify(spec.argv) === JSON.stringify(gitStatusArgv()))
  check('stdin is closed and both streams are capped', spec.stdio.stdin === 'ignore' && spec.stdio.stdout.maxBytes > 0 && spec.stdio.stderr.maxBytes > 0)
  check('env pins config, prompt and locks', spec.env.GIT_CONFIG_COUNT === '0' && spec.env.GIT_TERMINAL_PROMPT === '0' && spec.env.GIT_OPTIONAL_LOCKS === '0' && spec.env.LC_ALL === 'C' && spec.env.LANGUAGE === 'C')
  check('remote uses the 10 second timeout', GIT_STATUS_REMOTE_TIMEOUT_MS === 10000 && spec.signal !== undefined)

  const explicitRoot = await readGitStatus(services, { sessionId: 'session-abc', root: 'ssh://910b-05/repo/sub' })
  check('a root inside the Session workspace is accepted', explicitRoot.available === true && explicitRoot.root === 'ssh://910b-05/repo/sub')
  check('...and it becomes the spawn cwd', services.subprocess.calls.at(-1).cwd === 'ssh://910b-05/repo/sub')

  const extraRoot = await readGitStatus(services, { sessionId: 'session-abc', root: 'ssh://910b-05/extra/deep' })
  check('an additional granted root is accepted', extraRoot.available === true)

  const before = services.subprocess.calls.length
  const outside = await readGitStatus(services, { sessionId: 'session-abc', root: 'ssh://other/repo' })
  check('another host is refused without running git', outside.ok === false && outside.code === 'ROOT_OUTSIDE_SESSION' && services.subprocess.calls.length === before)
  const localOutside = await readGitStatus(services, { sessionId: 'session-abc', root: path.join(pluginRoot, 'outside') })
  check('a local path is refused for a remote Session', localOutside.code === 'ROOT_OUTSIDE_SESSION' && services.subprocess.calls.length === before)
  const relative = await readGitStatus(services, { sessionId: 'session-abc', root: 'relative/dir' })
  check('a relative root is a bad root', relative.ok === false && relative.code === 'bad-root' && services.subprocess.calls.length === before)
  const badSsh = await readGitStatus(services, { sessionId: 'session-abc', root: 'ssh://host' })
  check('a malformed ssh spelling is a bad root', badSsh.code === 'bad-root' && services.subprocess.calls.length === before)
  const nonString = await readGitStatus(services, { sessionId: 'session-abc', root: 42 })
  check('a non-string root is refused', nonString.code === 'bad-root' && services.subprocess.calls.length === before)
  const badSession = await readGitStatus(services, { sessionId: 'session-abc; rm -rf /' })
  check('a shell-shaped Session id is refused before spawn', badSession.ok === false && badSession.code === 'bad-session' && services.subprocess.calls.length === before)
  const unknown = await readGitStatus(services, { sessionId: 'session-nope' })
  check('an unknown Session is refused', unknown.code === 'session-unavailable')
}

console.log('\n[readGitStatus: local and status states]')
{
  const localRoot = path.join(pluginRoot, 'local-test-root')
  const session = { id: 'session-local', header: { cwd: localRoot } }
  const services = {
    subprocess: fakeSubprocess({ stdout: ' M local.txt\0' }),
    sessions: { get: id => (id === session.id ? session : undefined) },
    workingDirectory: { get: () => localRoot },
    sessionPolicy: () => ({ workspaceRoot: localRoot, additionalWritableRoots: [] }),
    diagnostics: { calls: [], record (kind, message) { this.calls.push({ kind, message }) } },
  }
  const local = await readGitStatus(services, { sessionId: 'session-local' })
  check('a local absolute Session root uses local world', local.available === true && local.world === 'local')
  const localStatusSpec = services.subprocess.calls.find(call => call.argv.includes('status'))
  check('local spawn cwd is the Session cwd', localStatusSpec.cwd === localRoot)
  check('local timeout constant is 3 seconds', GIT_STATUS_LOCAL_TIMEOUT_MS === 3000)
  const inside = await readGitStatus(services, { sessionId: 'session-local', root: path.join(localRoot, 'sub') })
  check('a local subdirectory root is accepted', inside.ok === true && inside.root === path.join(localRoot, 'sub'))
  if (process.platform === 'win32') {
    const cased = await readGitStatus(services, { sessionId: 'session-local', root: localRoot.toUpperCase() })
    check('Windows local comparison ignores case', cased.ok === true, JSON.stringify(cased))
  }

  const notRepo = servicesFor({ subprocess: fakeSubprocess({ exitCode: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git' }) })
  const notRepoResult = await readGitStatus(notRepo, { sessionId: 'session-abc' })
  check('not a repository is available false with notRepository', notRepoResult.ok === true && notRepoResult.available === false && notRepoResult.notRepository === true && notRepoResult.reason === undefined, JSON.stringify(notRepoResult))
  check('...and does not record a degraded diagnostic', notRepo.diagnostics.calls.length === 0)

  const noGit = servicesFor({ subprocess: fakeSubprocess({ exitCode: 127, stderr: 'git: command not found' }) })
  const noGitResult = await readGitStatus(noGit, { sessionId: 'session-abc' })
  check('missing git is available false with no-git', noGitResult.available === false && noGitResult.reason === 'no-git', JSON.stringify(noGitResult))
  check('...and records one degraded diagnostic', noGit.diagnostics.calls.length === 1 && noGit.diagnostics.calls[0].kind === 'degraded' && noGit.diagnostics.calls[0].detail.alias === '910b-05')

  const spawnNoGit = servicesFor({ subprocess: { spawn () { const error = new Error('not found'); error.code = 'ENOENT'; throw error } } })
  const spawnNoGitResult = await readGitStatus(spawnNoGit, { sessionId: 'session-abc' })
  check('a synchronous ENOENT spawn is no-git', spawnNoGitResult.available === false && spawnNoGitResult.reason === 'no-git')

  const failure = servicesFor({ subprocess: fakeSubprocess({ exitCode: 128, stderr: 'fatal: detected dubious ownership in repository' }) })
  const failureResult = await readGitStatus(failure, { sessionId: 'session-abc' })
  check('a git failure is available false with error', failureResult.available === false && failureResult.reason === 'error', JSON.stringify(failureResult))
  check('...diagnostic keeps the first stderr line', failure.diagnostics.calls.length === 1 && failure.diagnostics.calls[0].message.includes('dubious ownership'))

  const lossySuccess = servicesFor({ subprocess: fakeSubprocess({ exitCode: 0, stdout: ' M a\0', lossy: true }) })
  const lossySuccessResult = await readGitStatus(lossySuccess, { sessionId: 'session-abc' })
  check('successful output over the byte cap is truncated, not unavailable', lossySuccessResult.available === true && lossySuccessResult.truncated === true && lossySuccessResult.entries.length === 1)

  const lossyFailure = servicesFor({ subprocess: fakeSubprocess({ exitCode: 1, stdout: 'x', stderr: 'fatal: ...', lossy: true }) })
  const lossyFailureResult = await readGitStatus(lossyFailure, { sessionId: 'session-abc' })
  check('non-zero output over the byte cap is output-limit', lossyFailureResult.available === false && lossyFailureResult.reason === 'output-limit')

  const originalTimeout = AbortSignal.timeout
  const controller = new AbortController()
  AbortSignal.timeout = () => controller.signal
  try {
    const hanging = servicesFor({
      subprocess: {
        spawn () {
          return {
            collected: {},
            done: new Promise((resolve, reject) => {
              setTimeout(() => { controller.abort(new Error('timeout')); reject(new Error('aborted')) }, 0)
            }),
          }
        },
      },
    })
    const timedOut = await readGitStatus(hanging, { sessionId: 'session-abc' })
    check('an aborted status read reports timeout', timedOut.available === false && timedOut.reason === 'timeout', JSON.stringify(timedOut))
    check('...and records a degraded timeout diagnostic', hanging.diagnostics.calls.some(call => call.kind === 'degraded' && call.message.includes('timeout')))
  } finally {
    AbortSignal.timeout = originalTimeout
  }
}

console.log('\n[in-flight merge and no cache]')
{
  const releases = []
  const calls = []
  const subprocess = {
    spawn (spec) {
      calls.push(spec)
      const isPrefix = spec.argv.includes('rev-parse')
      return {
        collected: {
          stdout: { readFrom: () => ({ text: isPrefix ? '' : ' M a\0', lossy: false }) },
          stderr: { readFrom: () => ({ text: '', lossy: false }) },
        },
        done: new Promise(resolve => releases.push(() => resolve({ exitCode: 0, signal: null }))),
      }
    },
  }
  const services = servicesFor({ subprocess })
  const first = readGitStatus(services, { sessionId: 'session-abc' })
  const second = readGitStatus(services, { sessionId: 'session-abc' })
  await new Promise(resolve => setImmediate(resolve))
  check('two concurrent reads share one prefix spawn', calls.length === 1 && calls[0].argv.includes('rev-parse'), String(calls.length))
  releases[0]()
  await new Promise(resolve => setImmediate(resolve))
  check('...then share one status spawn', calls.length === 2 && calls[1].argv.includes('status'), String(calls.length))
  releases[1]()
  const [a, b] = await Promise.all([first, second])
  check('both callers receive the result', a.available === true && b.available === true && a.entries.length === 1)
  const third = readGitStatus(services, { sessionId: 'session-abc' })
  await new Promise(resolve => setImmediate(resolve))
  check('a later read starts a fresh prefix spawn (no result cache)', calls.length === 3, String(calls.length))
  releases[2]()
  await new Promise(resolve => setImmediate(resolve))
  check('...and a fresh status spawn', calls.length === 4, String(calls.length))
  releases[3]()
  await third
}

console.log('\n[route]')
if (!process.env.DSH_CORE_ROOT) {
  try {
    process.env.DSH_CORE_ROOT = installPeerStubs(path.join(here, '..', '.peer-stubs'))
  } catch (error) {
    console.log(`  [warn: could not build the peer stub root: ${error instanceof Error ? error.message : String(error)}]`)
  }
}
process.env.DSH_PEER_ROOT = [process.env.DSH_CORE_ROOT, process.env.DSH_PEER_ROOT].filter(Boolean).join(path.delimiter)

let routesModule = null
try {
  routesModule = await import(pathToFileURL(path.join(pluginRoot, 'src/routes/routes.js')).href)
} catch (error) {
  console.log(`  SKIP  route checks need the DSH peer tree (${error instanceof Error ? error.message.split('\n')[0] : String(error)})`)
}

if (routesModule !== null) {
  const { makeRoutes, ROUTES } = routesModule
  check('the route path is the documented one', ROUTES.gitStatus === '/api/dsh-ssh-workspace/git-status', ROUTES.gitStatus)

  function fakeRes () {
    const state = { status: undefined, body: '' }
    return {
      state,
      res: {
        removeHeader () {},
        writeHead (status) { state.status = status },
        end (chunk) { if (chunk !== undefined) state.body += String(chunk) },
        on () {},
      },
    }
  }
  function fakeReq (options = {}) {
    return {
      method: options.method ?? 'GET',
      url: options.url ?? '/',
      headers: { host: options.host ?? 'localhost:4074' },
      socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1', localPort: 4074 },
      on () {},
    }
  }
  function routesFor (services) {
    return makeRoutes({ engine: {}, router: {}, forwards: { list: () => [] }, ctx: createHost({ services }).ctx })
  }
  async function callRoute (services, options) {
    const route = routesFor(services).find(entry => entry.path === ROUTES.gitStatus)
    const { res, state } = fakeRes()
    await route.handler(fakeReq(options), res)
    return { state, body: state.body === '' ? null : JSON.parse(state.body) }
  }

  {
    const result = await callRoute(servicesFor(), { url: `${ROUTES.gitStatus}?session=session-abc` })
    check('a valid GET answers 200', result.state.status === 200, String(result.state.status))
    check('...with available and entries', result.body.available === true && result.body.entries.length === 1, JSON.stringify(result.body))
  }
  {
    const result = await callRoute(servicesFor(), { url: `${ROUTES.gitStatus}?session=session-abc&root=ssh%3A%2F%2Fother%2Frepo` })
    check('an outside root answers 400 ROOT_OUTSIDE_SESSION', result.state.status === 400 && result.body.code === 'ROOT_OUTSIDE_SESSION', JSON.stringify(result.body))
  }
  {
    const result = await callRoute(servicesFor(), { url: `${ROUTES.gitStatus}?session=session-abc`, method: 'POST' })
    check('a write method answers 405', result.state.status === 405, String(result.state.status))
  }
  {
    const result = await callRoute(servicesFor(), { url: `${ROUTES.gitStatus}?session=session-abc`, remoteAddress: '10.1.2.3' })
    check('a non-loopback caller answers 403', result.state.status === 403, String(result.state.status))
  }
  {
    const result = await callRoute(servicesFor(), { url: `${ROUTES.gitStatus}?session=missing` })
    check('a missing Session answers 400', result.state.status === 400 && result.body.code === 'session-unavailable', JSON.stringify(result.body))
  }
}

console.log('\n[real git repository]')
{
  let available = false
  try {
    execFileSync('git', ['--version'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' })
    available = true
  } catch (error) {
    console.log(`  SKIP  real git integration (${error instanceof Error ? error.message.split('\n')[0] : String(error)})`)
  }
  if (available) {
    const repo = mkdtempSync(path.join(os.tmpdir(), 'sshwsp-git-status-'))
    try {
      const git = (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
      git(['init', '-q'])
      git(['config', 'user.email', 'dev@example.com'])
      git(['config', 'user.name', 'dev'])
      for (const [name, content] of [['tracked.txt', 'one\n'], ['gone.txt', 'gone\n'], ['old.txt', 'old\n'], ['conflict.txt', 'base\n']]) {
        writeFileSync(path.join(repo, name), content)
      }
      mkdirSync(path.join(repo, 'sub'))
      writeFileSync(path.join(repo, 'sub', 'deep.txt'), 'deep\n')
      git(['add', '.'])
      git(['commit', '-q', '-m', 'base'])
      writeFileSync(path.join(repo, 'tracked.txt'), 'two\n')
      writeFileSync(path.join(repo, 'staged-new.txt'), 'new\n')
      git(['add', 'staged-new.txt'])
      rmSync(path.join(repo, 'gone.txt'))
      git(['mv', 'old.txt', 'renamed.txt'])
      writeFileSync(path.join(repo, 'untracked.txt'), 'untracked\n')
      writeFileSync(path.join(repo, '中文 文件.txt'), 'cn\n')
      writeFileSync(path.join(repo, 'sub', 'deep.txt'), 'deep changed\n')
      writeFileSync(path.join(repo, 'sub', 'extra.txt'), 'extra\n')

      const baseBranch = git(['symbolic-ref', '--short', 'HEAD']).trim()
      git(['checkout', '-q', '-b', 'side'])
      writeFileSync(path.join(repo, 'conflict.txt'), 'side\n')
      git(['commit', '-q', '-am', 'side'])
      git(['checkout', '-q', baseBranch])
      writeFileSync(path.join(repo, 'conflict.txt'), 'main\n')
      git(['commit', '-q', '-am', 'main'])
      const merge = spawnSync('git', ['merge', 'side'], { cwd: repo, encoding: 'utf8' })
      check('the merge conflicts as intended', merge.status !== 0)

      const raw = spawnSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=normal'], {
        cwd: repo, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
      })
      const parsed = parsePorcelainStatus(raw.stdout)
      const map = new Map(parsed.entries.map(entry => [entry.path, entry.status]))
      check('real repository: modified is M', map.get('tracked.txt') === 'M', JSON.stringify([...map]))
      check('real repository: staged added is A', map.get('staged-new.txt') === 'A')
      check('real repository: deleted is D', map.get('gone.txt') === 'D')
      check('real repository: rename is R and old path is absent', map.get('renamed.txt') === 'R' && !map.has('old.txt'))
      check('real repository: untracked is U', map.get('untracked.txt') === 'U')
      check('real repository: conflict is !', map.get('conflict.txt') === '!')
      check('real repository: Chinese and spaces survive', map.get('中文 文件.txt') === 'U')

      const session = { id: 'session-git', header: { cwd: repo } }
      const services = {
        subprocess: {
          spawn (spec) {
            const run = spawnSync(spec.argv[0], spec.argv.slice(1), {
              cwd: spec.cwd, env: { ...process.env, ...spec.env }, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
            })
            return {
              collected: {
                stdout: { readFrom: () => ({ text: run.stdout ?? '', lossy: false }) },
                stderr: { readFrom: () => ({ text: run.stderr ?? '', lossy: false }) },
              },
              done: Promise.resolve({ exitCode: run.status ?? 1, signal: run.signal }),
            }
          },
        },
        sessions: { get: id => (id === session.id ? session : undefined) },
        workingDirectory: { get: () => repo },
        sessionPolicy: () => ({ workspaceRoot: repo, additionalWritableRoots: [] }),
        diagnostics: { calls: [], record (kind, message) { this.calls.push({ kind, message }) } },
      }
      const moduleResult = await readGitStatus(services, { sessionId: 'session-git' })
      check('readGitStatus on the real repo is available', moduleResult.available === true, JSON.stringify(moduleResult))
      check('...and matches the parser output', JSON.stringify(moduleResult.entries) === JSON.stringify(parsed.entries))
      const subResult = await readGitStatus(services, { sessionId: 'session-git', root: path.join(repo, 'sub') })
      const subMap = new Map((subResult.entries ?? []).map(entry => [entry.path, entry.status]))
      check('a repository subdirectory returns tree-root-relative paths', subResult.available === true && subMap.get('deep.txt') === 'M' && subMap.get('extra.txt') === 'U', JSON.stringify(subResult))
      check('...and drops entries above the tree root', !subMap.has('tracked.txt') && !subMap.has('sub/deep.txt'))
    } finally {
      try { rmSync(repo, { recursive: true, force: true }) } catch { /* temp cleanup */ }
    }
  }
}

console.log(`\n=== ${passed} passed, ${failed} failed ===`)
process.exit(failed === 0 ? 0 : 1)
