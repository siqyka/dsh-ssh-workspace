/**
 * Multi-root writes under `workspace-write`: the write fence reads the session's
 * `additionalWritableRoots` (the host's registered extra directories), while
 * `/` stays a hard refusal on every path.
 *
 * Three layers are pinned here, in order:
 *   1. `extraRemoteRootsOf` / `workspaceWriteScopeRefusal` — pure rules: parse,
 *      normalise, dedupe, drop `/` (`ssh://box`, `ssh://box/`, `ssh://box//`
 *      all collapse to it), honour grants on the target's own host.
 *   2. `sessionPolicyOf` — the resolved policy carries the string entries of
 *      `additionalWritableRoots`, and the failure branch carries none.
 *   3. The real `RemoteFileSystem` and the `ssh_workspace_transfer` tool — the
 *      policy's extra roots actually let `writeText` / `writeTextBytes` /
 *      `editText` / upload pass a fence that would otherwise answer
 *      `FS_SANDBOX_DENIED`, and `danger-full-access` still lands on the mount
 *      fence for unmounted paths.
 *
 * Run: node tests/core/multi-root-write-smoke.mjs
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createFakeSftp, fakeSftpEngine } from '../support/fake-sftp.mjs'
import { createHost } from '../support/plugin-host.mjs'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
/** FX/12: host suites import the hand-written source tree directly. */
const MODULE_ROOT = 'src'
const moduleUrl = (relative) => pathToFileURL(path.join(pluginRoot, MODULE_ROOT, relative)).href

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

console.log('\n=== multi-root write fence smoke ===\n')

const coreRoot = process.env.DSH_CORE_ROOT
if (!coreRoot) {
  console.log('  SKIP  DSH_CORE_ROOT is not set (needs @deepseek-ai/dsh-fs and @deepseek-ai/dsh-tools)')
  console.log(`\n=== ${passed} passed, ${failures} failed, 1 suite skipped ===`)
  process.exit(failures === 0 ? 0 : 1)
}
process.env.DSH_PEER_ROOT = [coreRoot, process.env.DSH_PEER_ROOT].filter(Boolean).join(path.delimiter)

const gate = await import(moduleUrl('core/mode-gate.js'))
const { RemoteFileSystem } = await import(moduleUrl('fs/remote-fs.js'))
const { workspaceTools } = await import(moduleUrl('surface/tools.js'))
const { localizePolicy } = await import(moduleUrl('patch/patch-sandbox.js'))
const { extraRemoteRootsOf, sessionPolicyOf, workspaceWriteScopeRefusal } = gate

/** A target shape the scope helper reads. */
const targetOf = (alias, remotePath) => ({
  alias,
  remotePath,
  displayPath: `ssh://${alias}${remotePath}`,
})

/** Run `operation`, returning the FsError code it threw (or undefined). */
async function codeOf (operation) {
  try {
    await operation()
    return undefined
  } catch (error) {
    return error?.code ?? `threw: ${error?.message}`
  }
}

/**
 * Run `operation`, keeping BOTH the value and the failure as data.
 *
 * A success-path assertion must report a naive/unmutated failure as a failed
 * assertion, not as an uncaught exception: an exception ends the suite without
 * its summary line, and reverse verification reads the summary.
 */
async function outcomeOf (operation) {
  try {
    return { value: await operation() }
  } catch (error) {
    return { code: error?.code ?? 'threw', message: error?.message }
  }
}

// ---------------------------------------------------------------------------
// 1. extraRemoteRootsOf: normalise, dedupe, hard-drop `/`
// ---------------------------------------------------------------------------
{
  const decoded = extraRemoteRootsOf({
    additionalWritableRoots: [
      'ssh://box',
      'ssh://box/',
      'ssh://box//',
      'ssh://box/a/',
      'ssh://box/a',
      'local/path',
      'ssh://',
      123,
    ],
  })
  check('extraRemoteRootsOf keeps only the one non-root ssh:// grant, normalised and deduped',
    JSON.stringify(decoded) === JSON.stringify(['ssh://box/a']), JSON.stringify(decoded))
  check('extraRemoteRootsOf tolerates a non-array declaration',
    extraRemoteRootsOf(undefined).length === 0 &&
      extraRemoteRootsOf({}).length === 0 &&
      extraRemoteRootsOf({ additionalWritableRoots: 'ssh://box/a' }).length === 0)
  check('extraRemoteRootsOf keeps a cross-host grant',
    JSON.stringify(extraRemoteRootsOf({ additionalWritableRoots: ['ssh://other/srv/other'] })) ===
      JSON.stringify(['ssh://other/srv/other']))
  check('extraRemoteRootsOf drops a bare alias root',
    extraRemoteRootsOf({ additionalWritableRoots: ['ssh://box'] }).length === 0)
}

// ---------------------------------------------------------------------------
// 2. workspaceWriteScopeRefusal: pure scope rule with optional extra roots
// ---------------------------------------------------------------------------
{
  const REFUSAL_HINT = 'If you just added this directory in Edit workspace'
  check('cwd root stays in scope',
    workspaceWriteScopeRefusal('workspace-write', 'ssh://box/ws', targetOf('box', '/ws/src/a.js')) === undefined)
  const sibling = workspaceWriteScopeRefusal('workspace-write', 'ssh://box/ws', targetOf('box', '/srv/other/a.js'))
  check('an unauthorised sibling on the same host is refused', sibling !== undefined, String(sibling))
  check('the sibling refusal names the session workspace and the way out',
    /ssh:\/\/box\/ws/u.test(sibling ?? '') && /danger-full-access/u.test(sibling ?? ''), String(sibling))
  check('the sibling refusal tells the model when an added directory becomes writable',
    (sibling ?? '').includes(REFUSAL_HINT), String(sibling))
  check('same-host /tmp stays writable',
    workspaceWriteScopeRefusal('workspace-write', 'ssh://box/ws', targetOf('box', '/tmp/build.o')) === undefined)
  check('a granted same-host extra root is in scope',
    workspaceWriteScopeRefusal('workspace-write', 'ssh://box/ws', targetOf('box', '/srv/other/a.js'), ['ssh://box/srv/other']) === undefined)
  check('a grant that does not cover the sibling still refuses',
    workspaceWriteScopeRefusal('workspace-write', 'ssh://box/ws', targetOf('box', '/srv/other/a.js'), ['ssh://box/srv/elsewhere']) !== undefined)

  const otherHost = workspaceWriteScopeRefusal('workspace-write', 'ssh://box/ws', targetOf('other', '/srv/app/a.js'))
  check('an unauthorised cross-host target is refused', otherHost !== undefined, String(otherHost))
  check('the cross-host refusal names both hosts',
    /this session's workspace is on host "box", not on "other"/u.test(otherHost ?? ''), String(otherHost))
  check('a granted cross-host extra root is in scope',
    workspaceWriteScopeRefusal('workspace-write', 'ssh://box/ws', targetOf('other', '/srv/app/a.js'), ['ssh://other/srv/app']) === undefined)
  check('a cross-host grant for another host does not cover this one',
    workspaceWriteScopeRefusal('workspace-write', 'ssh://box/ws', targetOf('other', '/srv/app/a.js'), ['ssh://third/srv/app']) !== undefined)

  // The fence re-filters its own `extraRoots`: a caller passing `/` or a bare
  // `ssh://box` (normalised to `/`) must still be refused.
  check('an explicit "/" extra root is ignored (same host)',
    workspaceWriteScopeRefusal('workspace-write', 'ssh://box/ws', targetOf('box', '/srv/other/a.js'), ['/']) !== undefined)
  check('an explicit "/" extra root is ignored (cross host)',
    workspaceWriteScopeRefusal('workspace-write', 'ssh://box/ws', targetOf('other', '/srv/app/a.js'), ['/']) !== undefined)
  check('a bare ssh://box extra root (normalised to "/") is ignored',
    workspaceWriteScopeRefusal('workspace-write', 'ssh://box/ws', targetOf('box', '/srv/other/a.js'), ['ssh://box']) !== undefined)

  check('danger-full-access is not scope-checked',
    workspaceWriteScopeRefusal('danger-full-access', 'ssh://box/ws', targetOf('other', '/srv/app/a.js')) === undefined)
  check('read-only is not scope-checked here (the mode gate owns it)',
    workspaceWriteScopeRefusal('read-only', 'ssh://box/ws', targetOf('other', '/srv/app/a.js')) === undefined)
  check('a local scopeRoot is not narrowed by extra roots either',
    workspaceWriteScopeRefusal('workspace-write', 'F:\\GitHub\\proj', targetOf('other', '/srv/app/a.js'), ['ssh://other/srv/app']) === undefined)
  check('an empty scopeRoot keeps its previous pass-through',
    workspaceWriteScopeRefusal('workspace-write', '', targetOf('other', '/srv/app/a.js'), ['ssh://other/srv/app']) === undefined)
}

// ---------------------------------------------------------------------------
// 3. sessionPolicyOf carries the resolved extra roots
// ---------------------------------------------------------------------------
{
  const ctxWith = (resolved) => createHost({ services: { sandboxPolicy: { resolve: () => resolved } } }).ctx

  const granted = sessionPolicyOf(ctxWith({
    mode: 'workspace-write',
    workspaceRoot: 'ssh://box/ws',
    additionalWritableRoots: ['ssh://box/other', 'ssh://box', 'C:\\local\\dir', 7],
  }), { id: 's1' })
  check('sessionPolicyOf keeps the string entries of additionalWritableRoots in a fresh array',
    JSON.stringify(granted?.additionalWritableRoots) === JSON.stringify(['ssh://box/other', 'ssh://box', 'C:\\local\\dir']),
    JSON.stringify(granted))
  check('sessionPolicyOf keeps mode and workspaceRoot unchanged',
    granted?.mode === 'workspace-write' && granted?.workspaceRoot === 'ssh://box/ws', JSON.stringify(granted))
  check('the success branch carries no failure-only fields',
    !Object.hasOwn(granted ?? {}, 'unresolved') && !Object.hasOwn(granted ?? {}, 'reason'), JSON.stringify(granted))

  const plain = sessionPolicyOf(ctxWith({ mode: 'workspace-write', workspaceRoot: 'ssh://box/ws' }), { id: 's1' })
  check('a policy without additionalWritableRoots keeps its previous shape',
    JSON.stringify(plain) === JSON.stringify({ mode: 'workspace-write', workspaceRoot: 'ssh://box/ws' }), JSON.stringify(plain))

  const emptied = sessionPolicyOf(ctxWith({
    mode: 'workspace-write',
    workspaceRoot: 'ssh://box/ws',
    additionalWritableRoots: [7, null],
  }), { id: 's1' })
  check('an all-invalid declaration omits the field',
    !Object.hasOwn(emptied ?? {}, 'additionalWritableRoots'), JSON.stringify(emptied))

  const broken = sessionPolicyOf(createHost({
    services: { sandboxPolicy: { resolve: () => { throw new Error('boom') } } },
  }).ctx, { id: 's1' })
  check('the failure branch stays read-only, marked unresolved, and carries no extra roots',
    broken?.mode === 'read-only' && broken?.unresolved === true && typeof broken?.reason === 'string' &&
      !Object.hasOwn(broken ?? {}, 'additionalWritableRoots'), JSON.stringify(broken))

  // The helper consumes exactly what the policy carries: a raw `ssh://box`, a
  // trailing slash and a duplicate must all reduce to the same grant.
  const normalized = extraRemoteRootsOf(granted)
  check('extraRemoteRootsOf normalises a resolved policy (drops the bare alias, dedupes, one grant left)',
    JSON.stringify(normalized) === JSON.stringify(['ssh://box/other']), JSON.stringify(normalized))
}

// ---------------------------------------------------------------------------
// 4. RemoteFileSystem: the per-call policy's extra roots reach the fence
// ---------------------------------------------------------------------------
{
  const EXTRA_POLICY = {
    mode: 'workspace-write',
    workspaceRoot: 'ssh://box/srv/ws',
    additionalWritableRoots: ['ssh://box/srv/other', 'ssh://other/other/granted', 'ssh://box', 'ssh://box/'],
  }
  const target = (spelling) => ({ targetKey: spelling, displayPath: spelling })

  /**
   * A router over one fake host. Every path the suite tries is MOUNTED, so a
   * refusal can only come from the scope rule and never from the mount fence.
   */
  const routerOver = (files = {}) => {
    const double = createFakeSftp({
      files,
      dirs: ['/srv', '/srv/ws', '/srv/other', '/srv/unauthed', '/other', '/other/granted', '/other/denied', '/tmp'],
    })
    const engine = fakeSftpEngine(double.sftp)
    const router = new RemoteFileSystem({ engine })
    router.addRoot('box', '/srv/ws')
    router.addRoot('box', '/srv/other')
    router.addRoot('box', '/srv/unauthed')
    router.addRoot('other', '/other/granted')
    router.addRoot('other', '/other/denied')
    return { router, engine, ...double }
  }

  {
    const { router, tree } = routerOver()
    const cwd = await outcomeOf(() => router.writeText(target('ssh://box/srv/ws/a.txt'), 'cwd', undefined, undefined, EXTRA_POLICY))
    check('writeText writes inside the session workspace', cwd.value?.operation === 'create' && tree.read('/srv/ws/a.txt') === 'cwd', JSON.stringify(cwd))

    const extra = await outcomeOf(() => router.writeText(target('ssh://box/srv/other/b.txt'), 'extra', undefined, undefined, EXTRA_POLICY))
    check('writeText writes inside a granted same-host extra root', extra.value?.operation === 'create' && tree.read('/srv/other/b.txt') === 'extra', JSON.stringify(extra))

    const sibling = await codeOf(() => router.writeText(target('ssh://box/srv/unauthed/c.txt'), 'no', undefined, undefined, EXTRA_POLICY))
    check('writeText refuses an unauthorised same-host directory with FS_SANDBOX_DENIED', sibling === 'FS_SANDBOX_DENIED', String(sibling))

    const cross = await outcomeOf(() => router.writeText(target('ssh://other/other/granted/d.txt'), 'cross', undefined, undefined, EXTRA_POLICY))
    check('writeText writes inside a granted cross-host extra root', cross.value?.operation === 'create' && tree.read('/other/granted/d.txt') === 'cross', JSON.stringify(cross))

    const crossDenied = await codeOf(() => router.writeText(target('ssh://other/other/denied/e.txt'), 'no', undefined, undefined, EXTRA_POLICY))
    check('writeText refuses an unauthorised cross-host directory', crossDenied === 'FS_SANDBOX_DENIED', String(crossDenied))

    const bytes = await outcomeOf(() => router.writeTextBytes(target('ssh://box/srv/other/bytes.bin'), Buffer.from('bytes', 'utf8'), undefined, undefined, EXTRA_POLICY))
    check('writeTextBytes writes inside a granted same-host extra root', bytes.value?.operation === 'create' && tree.read('/srv/other/bytes.bin') === 'bytes', JSON.stringify(bytes))
    const bytesDenied = await codeOf(() => router.writeTextBytes(target('ssh://box/srv/unauthed/bytes.bin'), Buffer.from('no', 'utf8'), undefined, undefined, EXTRA_POLICY))
    check('writeTextBytes refuses an unauthorised directory', bytesDenied === 'FS_SANDBOX_DENIED', String(bytesDenied))
  }

  {
    const { router, tree } = routerOver({ '/srv/other/edit.txt': 'hello world\n', '/srv/unauthed/edit.txt': 'hello world\n' })
    const edit = { oldString: 'hello', newString: 'bye', replaceAll: false }
    const edited = await outcomeOf(() => router.editText(target('ssh://box/srv/other/edit.txt'), edit, undefined, undefined, EXTRA_POLICY))
    check('editText edits inside a granted extra root',
      edited.value?.after === 'bye world\n' && tree.read('/srv/other/edit.txt') === 'bye world\n', JSON.stringify(edited))
    const editDenied = await codeOf(() => router.editText(target('ssh://box/srv/unauthed/edit.txt'), edit, undefined, undefined, EXTRA_POLICY))
    check('editText refuses an unauthorised directory', editDenied === 'FS_SANDBOX_DENIED', String(editDenied))
  }

  // A policy naming a bare alias root must not widen scope after normalisation.
  {
    const { router } = routerOver()
    const slashPolicy = { mode: 'workspace-write', workspaceRoot: 'ssh://box/srv/ws', additionalWritableRoots: ['ssh://box', 'ssh://box/', '/'] }
    const stillDenied = await codeOf(() => router.writeText(target('ssh://box/srv/unauthed/x.txt'), 'no', undefined, undefined, slashPolicy))
    check('a policy whose only extra roots normalise to "/" cannot widen the scope',
      stillDenied === 'FS_SANDBOX_DENIED', String(stillDenied))
  }

  // danger-full-access is not scope-checked, but it is still mount-fenced.
  {
    const { router, tree } = routerOver()
    const fullPolicy = { mode: 'danger-full-access', workspaceRoot: 'ssh://box/srv/ws' }
    const mounted = await outcomeOf(() => router.writeText(target('ssh://box/srv/other/mounted.txt'), 'ok', undefined, undefined, fullPolicy))
    check('danger-full-access writes a mounted root', mounted.value?.operation === 'create' && tree.read('/srv/other/mounted.txt') === 'ok', JSON.stringify(mounted))
    const temp = await outcomeOf(() => router.writeText(target('ssh://box/tmp/stage.o'), 'tmp', undefined, undefined, fullPolicy))
    check('danger-full-access writes the host temp area', temp.value?.operation === 'create' && tree.read('/tmp/stage.o') === 'tmp', JSON.stringify(temp))
    const outside = await codeOf(() => router.writeText(target('ssh://box/etc/outside.txt'), 'no', undefined, undefined, fullPolicy))
    check('danger-full-access still refuses an unmounted non-/tmp path with FS_OUTSIDE_WORKSPACE',
      outside === 'FS_OUTSIDE_WORKSPACE', String(outside))
  }

  // localizePolicy filters what the LOCAL provider sees; the authorization
  // stays in the policy `resolve()` returned and the plugin's fence reads there.
  {
    const raw = {
      mode: 'workspace-write',
      workspaceRoot: 'ssh://box/srv/ws',
      additionalWritableRoots: ['ssh://box/srv/other', 'C:\\local\\dir'],
    }
    const localized = localizePolicy(raw)
    check('localizePolicy hands only local entries to the local provider',
      JSON.stringify(localized?.additionalWritableRoots) === JSON.stringify(['C:\\local\\dir']), JSON.stringify(localized))
    check('the original policy still carries the ssh:// grant and its remote root',
      raw.workspaceRoot === 'ssh://box/srv/ws' &&
        Array.isArray(raw.additionalWritableRoots) &&
        raw.additionalWritableRoots.includes('ssh://box/srv/other'), JSON.stringify(raw))
  }
}

// ---------------------------------------------------------------------------
// 5. ssh_workspace_transfer upload: same scope helper, same extra roots
// ---------------------------------------------------------------------------
{
  // Wiring assertions: which call sites pass the extra roots. The behaviour
  // itself is driven below against the real tool.
  const toolsSource = readFileSync(path.join(pluginRoot, MODULE_ROOT, 'surface/tools.js'), 'utf8')
  const remoteFsSource = readFileSync(path.join(pluginRoot, MODULE_ROOT, 'fs/remote-fs.js'), 'utf8')
  check('the upload gate passes extraRemoteRootsOf(policy) into workspaceWriteScopeRefusal',
    /workspaceWriteScopeRefusal\(policy\?\.mode, writeScopeRootOf\(policy\),[\s\S]{0,400}?extraRemoteRootsOf\(policy\)/u.test(toolsSource))
  check('the router fence passes extraRemoteRootsOf(policy) into workspaceWriteScopeRefusal',
    /workspaceWriteScopeRefusal\(mode, policy\?\.workspaceRoot, parts, extraRemoteRootsOf\(policy\)\)/u.test(remoteFsSource))
  check('#writeModeOf carries additionalWritableRoots alongside mode and workspaceRoot',
    /additionalWritableRoots: \[\.\.\.extras\]/u.test(remoteFsSource))

  const scratch = mkdtempSync(path.join(tmpdir(), 'dsh-ws-multi-root-'))
  const sourceFile = path.join(scratch, 'up.txt')
  writeFileSync(sourceFile, 'uploaded\n')
  try {
    const { sftp } = createFakeSftp({
      dirs: ['/srv', '/srv/ws', '/srv/other', '/srv/unauthed', '/other', '/other/granted', '/other/denied'],
    })
    const engine = fakeSftpEngine(sftp)
    const policy = {
      mode: 'workspace-write',
      workspaceRoot: 'ssh://box/srv/ws',
      additionalWritableRoots: ['ssh://box/srv/other', 'ssh://other/other/granted'],
    }
    const ctx = createHost({ services: { sandboxPolicy: { resolve: () => policy } } }).ctx
    const transfer = workspaceTools(ctx, engine, undefined, undefined, undefined)
      .find(tool => tool.name === 'ssh_workspace_transfer')
    const upload = (alias, remotePath) => transfer.execute(
      { alias, direction: 'upload', localPath: sourceFile, remotePath },
      { agent: { session: { id: 's1' } } },
    )

    const sameHost = await upload('box', '/srv/other/up.txt')
    check('upload lands inside a granted same-host extra root', sameHost.ok === true, JSON.stringify(sameHost))
    const unauthed = await upload('box', '/srv/unauthed/up.txt')
    check('upload refuses an unauthorised same-host directory', unauthed.ok === false, JSON.stringify(unauthed))
    check('the upload scope refusal names the session workspace',
      /ssh:\/\/box\/srv\/ws/u.test(unauthed.error ?? ''), String(unauthed.error))
    const cross = await upload('other', '/other/granted/up2.txt')
    check('upload lands inside a granted cross-host extra root', cross.ok === true, JSON.stringify(cross))
    const crossDenied = await upload('other', '/other/denied/up3.txt')
    check('upload refuses an unauthorised cross-host directory', crossDenied.ok === false, JSON.stringify(crossDenied))
    check('the cross-host upload refusal names both hosts',
      /this session's workspace is on host "box", not on "other"/u.test(crossDenied.error ?? ''), String(crossDenied.error))

    // The grant does not bypass the mount fence: an authorised but unmounted
    // directory is outside every mounted root.
    const mountedRouter = new RemoteFileSystem({ engine })
    mountedRouter.addRoot('box', '/srv/ws')
    mountedRouter.addRoot('box', '/srv/other')
    const fencedTool = workspaceTools(ctx, engine, mountedRouter, undefined, undefined)
      .find(tool => tool.name === 'ssh_workspace_transfer')
    const unmounted = await fencedTool.execute(
      { alias: 'other', direction: 'upload', localPath: sourceFile, remotePath: '/other/granted/up4.txt' },
      { agent: { session: { id: 's1' } } },
    )
    check('upload still refuses a granted but UNMOUNTED directory with FS_OUTSIDE_WORKSPACE',
      unmounted.ok === false && /outside every mounted remote workspace/u.test(unmounted.error ?? ''), JSON.stringify(unmounted))
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 6. Panel text writes: mutationContextOf -> context policy -> router write
//    (the exact path saveText / editText in src/routes/text.js takes).
// ---------------------------------------------------------------------------
{
  const { mutationContextOf } = await import(moduleUrl('routes/entries.js'))
  const policy = {
    mode: 'workspace-write',
    workspaceRoot: 'ssh://box/srv/ws',
    additionalWritableRoots: ['ssh://box/srv/other'],
  }
  const session = { id: 'panel-1', header: { cwd: 'ssh://box/srv/ws' } }
  const { ctx } = createHost({
    services: {
      sessions: { get: id => (id === 'panel-1' ? session : undefined), list: () => [session] },
      sandboxPolicy: { resolve: () => policy },
    },
  })
  const resolved = mutationContextOf(ctx, { sessionId: 'panel-1' })
  check('mutationContextOf hands the session extra roots to the panel text writer',
    resolved?.policy?.additionalWritableRoots?.includes('ssh://box/srv/other') === true,
    JSON.stringify(resolved?.policy))

  const double = createFakeSftp({
    files: { '/srv/other/panel.txt': 'old value\n', '/srv/unauthed/panel.txt': 'old value\n' },
    dirs: ['/srv', '/srv/ws', '/srv/other', '/srv/unauthed'],
  })
  const engine = fakeSftpEngine(double.sftp)
  const router = new RemoteFileSystem({ engine })
  router.addRoot('box', '/srv/ws')
  router.addRoot('box', '/srv/other')
  router.addRoot('box', '/srv/unauthed')
  const t = (spelling) => ({ targetKey: spelling, displayPath: spelling })

  const wrote = await outcomeOf(() => router.writeText(t('ssh://box/srv/other/panel.txt'), 'from panel\n', undefined, undefined, resolved.policy))
  check('a panel writeText with mutationContextOf policy saves inside the extra root',
    wrote.value?.operation === 'update' && double.tree.read('/srv/other/panel.txt') === 'from panel\n', JSON.stringify(wrote))
  const edited = await outcomeOf(() => router.editText(t('ssh://box/srv/other/panel.txt'), { oldString: 'from', newString: 'edited' }, undefined, undefined, resolved.policy))
  check('...and editText succeeds there too',
    edited.value?.after?.includes('edited') === true, JSON.stringify(edited))
  const refused = await codeOf(() => router.writeText(t('ssh://box/srv/unauthed/panel.txt'), 'no', undefined, undefined, resolved.policy))
  check('...while an unauthorised panel write is still FS_SANDBOX_DENIED', refused === 'FS_SANDBOX_DENIED', String(refused))
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
