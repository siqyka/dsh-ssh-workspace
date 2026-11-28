/**
 * The history strip's git toolbar: stage / unstage / discard / commit.
 *
 * The whole point of this suite is that the four buttons are the ONLY thing a
 * browser can reach, and that what reaches `git` is one of four fixed argvs.
 * The interesting failures are not "git returned an error" — those are shown to
 * the user as-is — they are the ones where request text could become an option,
 * where a path could leave the workspace, or where a `read-only` session could
 * still write. Every check below is one of those three questions:
 *
 *  - `[1]`–`[2]`: the argv is a constant per operation, and the only variable
 *    text (paths, one message) sits after `--` / `-m` and is validated.
 *  - `[3]`: paths are joined onto the Session directory, collapsed, and then
 *    fenced — lexically for `..`, by mode for `workspace-write`, and by the
 *    session root always.
 *  - `[4]`: nothing spawns when a fence refuses. `acquire`/`spawn` call counts
 *    are the evidence, not the message.
 *  - `[5]`: the spawn environment is the WRITE environment — `GIT_CONFIG_COUNT`
 *    must be absent, because a commit needs the host's git identity, and the
 *    read half's `=0` would silently break every commit.
 *  - `[6]`: "nothing to commit" and "not a repository" are states, an identity
 *    problem has its own code, and everything else carries git's last line.
 *  - `[7]`: every attempt is audited under `channel: 'git'`, including refusals.
 *  - `[8]`: the route maps each code to a status and never trusts the body for
 *    the working directory.
 *
 * Run: node tests/git-ops-smoke.mjs
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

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

if (process.env.DSH_CORE_ROOT) {
  process.env.DSH_PEER_ROOT = [process.env.DSH_CORE_ROOT, process.env.DSH_PEER_ROOT]
    .filter(Boolean)
    .join(path.delimiter)
}

const {
  GIT_COMMIT_MESSAGE_MAX,
  GIT_OPS,
  GIT_OPS_MAX_PATHS,
  GIT_OPS_TIMEOUT_MS,
  GIT_OP_NAMES,
  gitOpsArgv,
  isIdentityFailure,
  isNothingToCommit,
  lastLine,
  normalizeCommitMessage,
  resolveGitPaths,
  runGitOp,
} = await import(pathToFileURL(path.join(pluginRoot, 'lib/engine/git-ops.js')).href)

const REMOTE_CWD = 'ssh://dev/home/dev/proj'
const LOCAL_CWD = path.join(pluginRoot, '.tmp', 'git-ops-smoke')

console.log('\n=== git ops smoke ===\n')

// ---------------------------------------------------------------------------
// [1] One fixed argv per operation
// ---------------------------------------------------------------------------
console.log('[1] each operation has one fixed argv')
{
  check('the operation list is the four the panel shows', JSON.stringify(GIT_OPS) === undefined ||
    JSON.stringify(GIT_OP_NAMES) === '["stage","unstage","discard","commit"]', JSON.stringify(GIT_OP_NAMES))
  check('stage is `add -- <paths>`',
    JSON.stringify(gitOpsArgv('stage', ['a.ts', 'src/b.ts'])) ===
      JSON.stringify(['git', '--no-pager', 'add', '--', 'a.ts', 'src/b.ts']),
    JSON.stringify(gitOpsArgv('stage', ['a.ts', 'src/b.ts'])))
  check('unstage is `restore --staged -- <paths>`',
    JSON.stringify(gitOpsArgv('unstage', ['a.ts'])) ===
      JSON.stringify(['git', '--no-pager', 'restore', '--staged', '--', 'a.ts']))
  check('discard is `restore -- <paths>` (never --hard)',
    JSON.stringify(gitOpsArgv('discard', ['a.ts'])) ===
      JSON.stringify(['git', '--no-pager', 'restore', '--', 'a.ts']))
  check('commit is one `-m` with one argument',
    JSON.stringify(gitOpsArgv('commit', [], 'subject')) ===
      JSON.stringify(['git', '--no-pager', 'commit', '-m', 'subject']))
  check('a message that looks like an option still arrives as -m\'s value',
    gitOpsArgv('commit', [], '--amend').join('\u0000') === 'git\u0000--no-pager\u0000commit\u0000-m\u0000--amend')
  check('no argv ever contains a shell',
    ['stage', 'unstage', 'discard', 'commit'].every(op => !gitOpsArgv(op, ['a'], 'm').includes('sh') &&
      !gitOpsArgv(op, ['a'], 'm').includes('-c')))
  check('an unknown operation throws instead of guessing',
    (() => { try { gitOpsArgv('push', [], ''); return false } catch { return true } })())
}

// ---------------------------------------------------------------------------
// [2] The one message argument
// ---------------------------------------------------------------------------
console.log('\n[2] the commit message')
{
  check('a plain message survives', normalizeCommitMessage('fix: one thing').message === 'fix: one thing')
  check('surrounding whitespace is trimmed', normalizeCommitMessage('  spaced  ').message === 'spaced')
  check('CRLF becomes LF so one commit is one text', normalizeCommitMessage('a\r\nb').message === 'a\nb')
  check('interior newlines are kept (multi-line messages are ordinary)', normalizeCommitMessage('title\n\nbody').message === 'title\n\nbody')
  check('an empty message is refused', normalizeCommitMessage('').error !== undefined)
  check('a whitespace-only message is refused', normalizeCommitMessage('   \n ').error !== undefined)
  check('a non-string is refused', normalizeCommitMessage(undefined).error !== undefined)
  check('a message starting with "-" is refused', /cannot start with/u.test(String(normalizeCommitMessage('-x').error)),
    String(normalizeCommitMessage('-x').error))
  check(`a message over ${GIT_COMMIT_MESSAGE_MAX} characters is refused`,
    normalizeCommitMessage('x'.repeat(GIT_COMMIT_MESSAGE_MAX + 1)).error !== undefined)
  check(`a message of exactly ${GIT_COMMIT_MESSAGE_MAX} characters is accepted`,
    normalizeCommitMessage('x'.repeat(GIT_COMMIT_MESSAGE_MAX)).message.length === GIT_COMMIT_MESSAGE_MAX)
}

// ---------------------------------------------------------------------------
// [3] Paths are joined, collapsed and fenced
// ---------------------------------------------------------------------------
console.log('\n[3] paths')
{
  check('a plain relative path becomes its pathspec',
    JSON.stringify(resolveGitPaths(REMOTE_CWD, 'remote', ['src/a.ts'], undefined, undefined).paths) === '["src/a.ts"]')
  check('a nested cwd keeps the spelling relative to it',
    JSON.stringify(resolveGitPaths('ssh://dev/home/dev/proj/sub', 'remote', ['a.ts'], undefined, undefined).paths) === '["a.ts"]')
  check('`.` alone means the whole working directory',
    JSON.stringify(resolveGitPaths(REMOTE_CWD, 'remote', ['.'], undefined, undefined).paths) === '["."]')
  check('`.` mixed with other paths is refused',
    resolveGitPaths(REMOTE_CWD, 'remote', ['.', 'a.ts'], undefined, undefined).error?.code === 'bad-paths')

  const escape = resolveGitPaths(REMOTE_CWD, 'remote', ['../elsewhere/a.ts'], undefined, undefined)
  check('`..` cannot climb out of the working directory', escape.error?.code === 'outside-workspace',
    JSON.stringify(escape))
  const absolute = resolveGitPaths(REMOTE_CWD, 'remote', ['/etc/passwd'], undefined, undefined)
  check('an absolute path is refused', absolute.error?.code === 'bad-paths', JSON.stringify(absolute))
  const optionish = resolveGitPaths(REMOTE_CWD, 'remote', ['--force'], undefined, undefined)
  check('a path that looks like an option is refused', optionish.error?.code === 'bad-paths', JSON.stringify(optionish))
  check('a NUL byte is refused', resolveGitPaths(REMOTE_CWD, 'remote', ['a\u0000b'], undefined, undefined).error !== undefined)
  check('a newline is refused', resolveGitPaths(REMOTE_CWD, 'remote', ['a\nb'], undefined, undefined).error !== undefined)
  check('an empty list is refused', resolveGitPaths(REMOTE_CWD, 'remote', [], undefined, undefined).error?.code === 'bad-paths')
  check(`more than ${GIT_OPS_MAX_PATHS} paths is refused`,
    resolveGitPaths(REMOTE_CWD, 'remote', Array.from({ length: GIT_OPS_MAX_PATHS + 1 }, (_, i) => `f${i}`), undefined, undefined)
      .error?.code === 'bad-paths')
  check('duplicates collapse to one pathspec',
    JSON.stringify(resolveGitPaths(REMOTE_CWD, 'remote', ['a.ts', 'a.ts'], undefined, undefined).paths) === '["a.ts"]')

  // workspace-write narrows the session root; the host temp area mirrors the
  // local sandbox's constant /tmp allowance.
  const inside = resolveGitPaths('ssh://dev/home/dev/proj/sub', 'remote', ['a.ts'], 'workspace-write', REMOTE_CWD)
  check('workspace-write allows a path inside the session workspace', inside.error === undefined, JSON.stringify(inside))
  const outside = resolveGitPaths('ssh://other/home/dev/other', 'remote', ['a.ts'], 'workspace-write', REMOTE_CWD)
  check('workspace-write refuses another host', outside.error?.code === 'workspace-scope', JSON.stringify(outside))
  check('the refusal names the mode and the way out',
    /workspace-write/u.test(String(outside.error?.message)) && /danger-full-access/u.test(String(outside.error?.message)),
    String(outside.error?.message))
  const inTmp = resolveGitPaths('ssh://dev/tmp', 'remote', ['build/x'], 'workspace-write', REMOTE_CWD)
  check('workspace-write allows the host temp area on the session host', inTmp.error === undefined, JSON.stringify(inTmp))

  // Local worlds use the local fence, with the same shapes.
  const localInside = resolveGitPaths(LOCAL_CWD, 'local', ['src/a.ts'], undefined, undefined)
  check('a local path becomes a local pathspec', localInside.error === undefined && localInside.paths[0] === 'src/a.ts',
    JSON.stringify(localInside))
  const localEscape = resolveGitPaths(LOCAL_CWD, 'local', ['../secrets'], undefined, undefined)
  check('a local path outside the working directory is refused', localEscape.error?.code === 'outside-workspace',
    JSON.stringify(localEscape))
}

// ---------------------------------------------------------------------------
// [4] Nothing spawns when a fence refuses
// ---------------------------------------------------------------------------
/** A subprocess seam that records the spawn spec and answers with one result. */
function fakeSubprocess (result = {}) {
  const calls = []
  return {
    calls,
    spawn (spec) {
      calls.push(spec)
      const reader = (text) => ({ readFrom: () => ({ text, lossy: false }) })
      return {
        done: result.reject === undefined
          ? Promise.resolve({ exitCode: result.exitCode ?? 0 })
          : Promise.reject(result.reject),
        collected: {
          stdout: reader(result.stdout ?? ''),
          stderr: reader(result.stderr ?? ''),
        },
      }
    },
  }
}
const remoteDeps = (subprocess, overrides = {}) => ({
  subprocess,
  cwd: REMOTE_CWD,
  world: 'remote',
  mode: 'danger-full-access',
  scopeRoot: REMOTE_CWD,
  ...overrides,
})

console.log('\n[4] a refusal never spawns')
{
  const subprocess = fakeSubprocess()
  const refusedOp = await runGitOp(remoteDeps(subprocess), { op: 'push', paths: ['.'] })
  check('an unknown operation is refused', refusedOp.ok === false && refusedOp.code === 'bad-op', JSON.stringify(refusedOp))
  check('...without spawning', subprocess.calls.length === 0)

  const readOnly = await runGitOp(remoteDeps(subprocess, { mode: 'read-only' }), { op: 'stage', paths: ['.'] })
  check('read-only refuses every operation', readOnly.ok === false && readOnly.code === 'mode-denied', JSON.stringify(readOnly))
  check('...and carries the stable reason the panel branches on', readOnly.readOnlyReason === 'read-only')
  check('...and the sentence matches the block fences', /file access denied under read-only mode/u.test(String(readOnly.message)),
    String(readOnly.message))
  check('...still spawning nothing', subprocess.calls.length === 0)

  const noConfirm = await runGitOp(remoteDeps(subprocess), { op: 'discard', paths: ['.'] })
  check('discard without confirm is refused', noConfirm.ok === false && noConfirm.code === 'confirm-required', JSON.stringify(noConfirm))
  check('...and says it cannot be undone', /cannot be undone/u.test(String(noConfirm.message)), String(noConfirm.message))
  check('...spawning nothing', subprocess.calls.length === 0)

  const noMessage = await runGitOp(remoteDeps(subprocess), { op: 'commit', message: '' })
  check('commit without a message is refused', noMessage.ok === false && noMessage.code === 'bad-message', JSON.stringify(noMessage))
  check('...spawning nothing', subprocess.calls.length === 0)

  const noSubprocess = await runGitOp({ ...remoteDeps(undefined) }, { op: 'stage', paths: ['.'] })
  check('a Host without a subprocess seam answers readably',
    noSubprocess.ok === false && noSubprocess.code === 'subprocess-unavailable', JSON.stringify(noSubprocess))
}

// ---------------------------------------------------------------------------
// [5] The spawn spec
// ---------------------------------------------------------------------------
console.log('\n[5] the spawn spec')
{
  const subprocess = fakeSubprocess({ exitCode: 0, stdout: 'done\n' })
  const result = await runGitOp(remoteDeps(subprocess), { op: 'stage', paths: ['a.ts'] })
  check('a permitted operation succeeds', result.ok === true, JSON.stringify(result))
  check('...with one line of output surfaced', result.output === 'done', String(result.output))
  check('...and exactly one spawn', subprocess.calls.length === 1)
  const spec = subprocess.calls[0] ?? {}
  check('the argv is the fixed stage argv', JSON.stringify(spec.argv) === JSON.stringify(['git', '--no-pager', 'add', '--', 'a.ts']),
    JSON.stringify(spec.argv))
  check('the working directory is the Session one', spec.cwd === REMOTE_CWD, String(spec.cwd))
  check('stdin is closed off', spec.stdio?.stdin === 'ignore', JSON.stringify(spec.stdio))
  check('the signal aborts after the module\'s own budget',
    spec.signal !== undefined && GIT_OPS_TIMEOUT_MS === 30_000, String(GIT_OPS_TIMEOUT_MS))
  check('the environment does NOT force GIT_CONFIG_COUNT=0 (a commit needs the host identity)',
    spec.env?.GIT_CONFIG_COUNT === undefined, JSON.stringify(spec.env))
  check('...but keeps the prompt and lock switches', spec.env?.GIT_TERMINAL_PROMPT === '0' && spec.env?.GIT_OPTIONAL_LOCKS === '0',
    JSON.stringify(spec.env))
  check('...and asks for English diagnostics', spec.env?.LC_ALL === 'C', JSON.stringify(spec.env))

  const confirmSpec = fakeSubprocess()
  await runGitOp(remoteDeps(confirmSpec), { op: 'discard', paths: ['.'], confirm: true })
  check('a confirmed discard spawns `restore -- .`',
    JSON.stringify(confirmSpec.calls[0]?.argv) === JSON.stringify(['git', '--no-pager', 'restore', '--', '.']),
    JSON.stringify(confirmSpec.calls[0]?.argv))

  const commitSpec = fakeSubprocess()
  await runGitOp(remoteDeps(commitSpec), { op: 'commit', message: '  feat: one  ' })
  check('a commit spawns one `-m` with the trimmed message',
    JSON.stringify(commitSpec.calls[0]?.argv) === JSON.stringify(['git', '--no-pager', 'commit', '-m', 'feat: one']),
    JSON.stringify(commitSpec.calls[0]?.argv))
}

// ---------------------------------------------------------------------------
// [6] Result classification
// ---------------------------------------------------------------------------
console.log('\n[6] what a nonzero exit means')
{
  check('"nothing to commit" is recognised', isNothingToCommit('nothing to commit, working tree clean') === true)
  check('the identity phrasings are recognised',
    isIdentityFailure('*** Please tell me who you are.') === true &&
    isIdentityFailure('Author identity unknown') === true &&
    isIdentityFailure('fatal: unable to auto-detect email address') === true)
  check('an unrelated fatal is not an identity problem', isIdentityFailure('error: patch failed') === false)
  check('lastLine returns the last non-empty line', lastLine('a\n\nfatal: bad\n') === 'fatal: bad', lastLine('a\n\nfatal: bad\n'))
  check('lastLine bounds a long line', lastLine('x'.repeat(900)).length === 500, String(lastLine('x'.repeat(900)).length))

  const nothing = await runGitOp(remoteDeps(fakeSubprocess({ exitCode: 1, stderr: 'nothing to commit, working tree clean' })),
    { op: 'commit', message: 'same' })
  check('commit with nothing staged is a state, not a failure',
    nothing.ok === true && nothing.nothingToCommit === true, JSON.stringify(nothing))

  const notRepo = await runGitOp(remoteDeps(fakeSubprocess({ exitCode: 128, stderr: 'fatal: not a git repository (or any of the parent directories)' })),
    { op: 'commit', message: 'x' })
  check('commit outside a repository answers notRepository, not an error',
    notRepo.ok === true && notRepo.notRepository === true, JSON.stringify(notRepo))

  const identity = await runGitOp(remoteDeps(fakeSubprocess({ exitCode: 128, stderr: '*** Please tell me who you are.\n\nRun\n\n  git config --global user.email' })),
    { op: 'commit', message: 'x' })
  check('a missing identity gets its own code', identity.ok === false && identity.code === 'git-identity', JSON.stringify(identity))
  check('...and tells the user where to fix it', /git config --global user\.name/u.test(String(identity.message)),
    String(identity.message))

  const failed = await runGitOp(remoteDeps(fakeSubprocess({ exitCode: 1, stderr: 'error: could not lock index\n' })),
    { op: 'stage', paths: ['.'] })
  check('any other failure keeps git\'s last line', failed.ok === false && failed.code === 'git-failed' &&
    failed.detail === 'error: could not lock index', JSON.stringify(failed))
  check('...and repeats it in the message', /could not lock index/u.test(String(failed.message)), String(failed.message))

  const threw = await runGitOp(remoteDeps(fakeSubprocess({ reject: new Error('spawn blew up') })), { op: 'stage', paths: ['.'] })
  check('a throwing spawn is a structured failure', threw.ok === false && threw.code === 'spawn-failed', JSON.stringify(threw))
}

// ---------------------------------------------------------------------------
// [7] Every attempt is audited
// ---------------------------------------------------------------------------
console.log('\n[7] the audit ring')
{
  const entries = []
  const audit = (entry) => entries.push(entry)
  await runGitOp({ ...remoteDeps(fakeSubprocess()), mode: 'read-only', audit }, { op: 'stage', paths: ['.'] })
  check('a refused operation is audited', entries.length === 1 && entries[0].refused === true, JSON.stringify(entries))
  check('...under channel "git"', entries[0]?.channel === 'git', JSON.stringify(entries[0]))
  check('...naming the operation and path count', /git stage -- 1 path/u.test(String(entries[0]?.command)), String(entries[0]?.command))

  const ok = []
  await runGitOp(remoteDeps(fakeSubprocess({ stdout: '[main abc123] x\n' }), { audit: (entry) => ok.push(entry) }),
    { op: 'commit', message: 'x' })
  check('a completed operation is audited too', ok.length === 1 && ok[0].refused === undefined, JSON.stringify(ok))
  check('...with the exit code', ok[0]?.exitCode === 0, JSON.stringify(ok[0]))

  const failedEntries = []
  await runGitOp(remoteDeps(fakeSubprocess({ exitCode: 1, stderr: 'fatal: boom\n' }), { audit: (entry) => failedEntries.push(entry) }),
    { op: 'stage', paths: ['.'] })
  check('a git failure is audited with git\'s line', failedEntries[0]?.error === 'fatal: boom', JSON.stringify(failedEntries))
}

// ---------------------------------------------------------------------------
// [8] The route
// ---------------------------------------------------------------------------
/** A response double carrying the status and body a handler wrote. */
function fakeRes () {
  const state = { status: undefined, body: '', headers: undefined, headersSent: false }
  const res = {
    get headersSent () { return state.headersSent },
    writeHead (status, headers) { state.status = status; state.headers = headers; state.headersSent = true; return res },
    write (chunk) { state.body += String(chunk); return true },
    end (chunk) { if (chunk !== undefined) state.body += String(chunk); return res },
    on () {},
  }
  return { res, state, json: () => { try { return JSON.parse(state.body) } catch { return undefined } } }
}

/** A request double that delivers a JSON body the way `readJsonBody` reads it. */
function fakeReq (body) {
  const handlers = new Map()
  return {
    method: 'POST',
    url: '/api/dsh-ssh-workspace/git/ops',
    headers: { host: 'localhost:4074', 'content-type': 'application/json' },
    socket: { remoteAddress: '127.0.0.1', localPort: 4074 },
    on (event, handler) {
      handlers.set(event, handler)
      if (body !== undefined && event === 'end') {
        setImmediate(() => {
          const dataHandler = handlers.get('data')
          if (dataHandler !== undefined) dataHandler(Buffer.from(JSON.stringify(body)))
          handler()
        })
      }
    },
  }
}

const { entryRoutes } = await import(pathToFileURL(path.join(pluginRoot, 'lib/routes/entries.js')).href)
const { ROUTES } = await import(pathToFileURL(path.join(pluginRoot, 'lib/routes/routes.js')).href)

/** The route table with only the services the git routes ask for. */
function gitRoutes ({ subprocess, mode = 'danger-full-access', cwd = REMOTE_CWD, sessionFound = true, audit }) {
  const services = {
    sessions: { get: (id) => (sessionFound ? { id, header: { cwd } } : undefined) },
    workingDirectory: { get: () => undefined },
    sessionQuery: undefined,
    subprocess,
    sandboxPolicy: { resolve: () => ({ mode, workspaceRoot: cwd }) },
  }
  const routes = entryRoutes({
    engine: { audit: { record: audit ?? (() => {}) }, diagnostics: { record: () => {} } },
    router: { roots: new Set([cwd]) },
    ctx: { get: (name) => services[name] },
    guard: () => true,
  })
  return routes.find(route => route.path === ROUTES.gitOps)
}

console.log('\n[8] the route')
{
  check('the route is declared on its own path', ROUTES.gitOps === '/api/dsh-ssh-workspace/git/ops', String(ROUTES.gitOps))
  check('...and it is the only descriptor for that path',
    entryRoutes({ engine: {}, router: {}, ctx: { get: () => undefined }, guard: () => true })
      .filter(route => route.path === ROUTES.gitOps).length === 1)

  {
    const { res, state, json } = fakeRes()
    await gitRoutes({ subprocess: fakeSubprocess() }).handler(fakeReq({ sessionId: 'session-1', op: 'stage', paths: ['.'] }), res)
    check('a stage answers 200', state.status === 200, String(state.status))
    check('...with the operation echoed', json()?.op === 'stage', state.body)
  }
  {
    const subprocess = fakeSubprocess()
    const { res, state, json } = fakeRes()
    await gitRoutes({ subprocess, mode: 'read-only' }).handler(fakeReq({ sessionId: 'session-1', op: 'stage', paths: ['.'] }), res)
    check('read-only answers 403', state.status === 403, String(state.status))
    check('...with the mode reason', json()?.readOnlyReason === 'read-only', state.body)
    check('...and did not spawn', subprocess.calls.length === 0)
  }
  {
    const { res, state, json } = fakeRes()
    await gitRoutes({ subprocess: fakeSubprocess() }).handler(fakeReq({ op: 'stage', paths: ['.'] }), res)
    check('a body without a Session id answers 400', state.status === 400, String(state.status))
    check('...with a code', json()?.code === 'bad-session', state.body)
  }
  {
    const { res, state, json } = fakeRes()
    await gitRoutes({ subprocess: fakeSubprocess(), sessionFound: false })
      .handler(fakeReq({ sessionId: 'session-gone', op: 'stage', paths: ['.'] }), res)
    check('an unresolvable Session answers 404', state.status === 404, String(state.status))
    check('...with the resolver\'s code', json()?.code === 'session-unavailable', state.body)
  }
  {
    const { res, state, json } = fakeRes()
    await gitRoutes({ subprocess: fakeSubprocess({ exitCode: 128, stderr: 'Author identity unknown' }) })
      .handler(fakeReq({ sessionId: 'session-1', op: 'commit', message: 'x' }), res)
    check('a missing identity answers 409 (not 500)', state.status === 409, String(state.status))
    check('...with its own code', json()?.code === 'git-identity', state.body)
  }
  {
    const { res, state, json } = fakeRes()
    await gitRoutes({ subprocess: fakeSubprocess({ exitCode: 128, stderr: 'fatal: not a git repository' }) })
      .handler(fakeReq({ sessionId: 'session-1', op: 'commit', message: 'x' }), res)
    check('a non-repository answers 200 with the flag', state.status === 200 && json()?.notRepository === true, state.body)
  }
  {
    const { res, state } = fakeRes()
    await gitRoutes({ subprocess: fakeSubprocess() }).handler(fakeReq({ sessionId: 'session-1', op: 'push' }), res)
    check('an unknown operation answers 400', state.status === 400, String(state.status))
  }
  {
    // The working directory must come from the Session, never the body: a body
    // naming another directory changes nothing.
    const subprocess = fakeSubprocess()
    const { res } = fakeRes()
    await gitRoutes({ subprocess }).handler(fakeReq({
      sessionId: 'session-1',
      op: 'stage',
      paths: ['.'],
      cwd: '/etc',
      world: 'local',
    }), res)
    check('a body cannot name the working directory', subprocess.calls[0]?.cwd === REMOTE_CWD, String(subprocess.calls[0]?.cwd))
  }
}

// ---------------------------------------------------------------------------
// [9] The audit channel is a closed set
// ---------------------------------------------------------------------------
console.log('\n[9] the audit ring accepts the channel')
{
  const source = readFileSync(path.join(pluginRoot, 'lib/engine/engine.js'), 'utf8')
  check('record() keeps a git entry instead of folding it into exec',
    /channel === 'git' \? entry\.channel/u.test(source))
  check('restore() keeps it too, so a persisted row reads back unchanged',
    /row\.channel === 'git' \? row\.channel/u.test(source))
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
