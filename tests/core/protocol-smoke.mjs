/**
 * Pure protocol checks: the `ssh://` path grammar every other layer builds on.
 * Imports `lib/core/protocol.js` and the vector table shared with the
 * browser-mirror suite; runs anywhere without the DSH peers.
 *
 * Run: node tests/core/protocol-smoke.mjs
 */

import { parseRemotePath, isRemotePath, normalizeRemotePath, formatRemotePath, formatRemoteFileUrl, isRemotePathUnder, remoteBasename, remoteDirname, isDetachedTarget, unfoldRemoteSpelling, workspaceEntityPath } from '../../src/core/protocol.js'
import { UNFOLD_VECTORS } from '../support/unfold-vectors.mjs'

const passes = []
const failures = []
function check (name, condition, detail) {
  if (condition) {
    passes.push(name)
    console.log(`  PASS  ${name}`)
  } else {
    failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}
const json = (value) => JSON.stringify(value)

console.log('\n=== protocol smoke ===\n')

console.log('[parseRemotePath]')
check('splits alias and absolute path',
  json(parseRemotePath('ssh://myhost/srv/app/file.txt')) === json({ alias: 'myhost', remotePath: '/srv/app/file.txt' }),
  json(parseRemotePath('ssh://myhost/srv/app/file.txt')))
check('normalizes .. segments in the remote path',
  parseRemotePath('ssh://myhost/a/b/../c')?.remotePath === '/a/c',
  parseRemotePath('ssh://myhost/a/b/../c')?.remotePath)
check('accepts the alias root as /', parseRemotePath('ssh://myhost/')?.remotePath === '/')
check('rejects a bare local path', parseRemotePath('/srv/app') === undefined)
check('rejects a non-string', parseRemotePath(undefined) === undefined)
let bareAlias
try {
  parseRemotePath('ssh://myhost')
} catch (error) {
  bareAlias = error
}
check('throws for the ssh:// scheme with no path', bareAlias instanceof Error, String(bareAlias))

console.log('\n[isRemotePath]')
check('true for any ssh:// spelling', isRemotePath('ssh://myhost/x') === true)
check('true even for an invalid spelling (prefix test)', isRemotePath('ssh://') === true)
check('false for a Windows path', isRemotePath('E:/work/file.txt') === false)
check('false for a POSIX path', isRemotePath('/home/user/file.txt') === false)

console.log('\n[unfoldRemoteSpelling: a spelling the Host joined to the Session directory]')
for (const vector of UNFOLD_VECTORS) {
  const actual = unfoldRemoteSpelling(vector.input)
  check(vector.label, actual === vector.expected, `${json(actual)} vs ${json(vector.expected)}`)
}

console.log('\n[normalizeRemotePath]')
check('collapses duplicate and dot segments', normalizeRemotePath('/a//b/./c') === '/a/b/c')
check('resolves ..', normalizeRemotePath('/a/b/../../c') === '/c')
check('keeps / for the root', normalizeRemotePath('///') === '/')
check('clamps .. above the root to /', normalizeRemotePath('/../..') === '/', normalizeRemotePath('/../..'))
check('a doubled leading slash is just /', normalizeRemotePath('//') === '/', normalizeRemotePath('//'))
check('a trailing slash and inner dot/.. collapse', normalizeRemotePath('/a/./b/../') === '/a', normalizeRemotePath('/a/./b/../'))
let relative
try {
  normalizeRemotePath('a/b')
} catch (error) {
  relative = error
}
check('rejects a relative path', relative instanceof Error, String(relative))

console.log('\n[normalizeRemotePath: deterministic folding property]')
{
  // Fixed seed: a property test that draws a different sample on every run
  // reports a failure nobody can reproduce.
  const seededRandom = (seed) => {
    let state = seed >>> 0
    return () => {
      state = (state + 0x6D2B79F5) >>> 0
      let value = state
      value = Math.imul(value ^ (value >>> 15), value | 1)
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296
    }
  }
  const random = seededRandom(0x5EED)
  const atoms = ['proj', 'app', 'src', 'file.txt', '.', '..']
  const separators = ['/', '//', '///']
  const spellings = []
  for (let index = 0; index < 240; index += 1) {
    const parts = 1 + Math.floor(random() * 6)
    let spelling = '/'
    for (let part = 0; part < parts; part += 1) {
      spelling += atoms[Math.floor(random() * atoms.length)]
      spelling += separators[Math.floor(random() * separators.length)]
    }
    spellings.push(spelling)
  }
  const idempotenceFailures = []
  const residueFailures = []
  const sshFailures = []
  for (let index = 0; index < spellings.length; index += 1) {
    const spelling = spellings[index]
    const once = normalizeRemotePath(spelling)
    if (normalizeRemotePath(once) !== once) {
      idempotenceFailures.push({ spelling, once, twice: normalizeRemotePath(once) })
    }
    const segments = once === '/' ? [] : once.slice(1).split('/')
    if (!once.startsWith('/')
      || segments.some(segment => segment === '' || segment === '.' || segment === '..')
      || once.includes('//') || once.includes('/./') || once.includes('..')) {
      residueFailures.push({ spelling, once })
    }
    // `ssh://` spellings are what callers actually hand over; unfolding one
    // and parsing it must reach the same canonical path.
    if (index % 4 === 0) {
      const nested = `ssh://alpha/srv/ssh://beta${spelling}`
      const parsed = parseRemotePath(unfoldRemoteSpelling(nested))
      if (parsed?.remotePath !== once) sshFailures.push({ spelling, nested, parsed, once })
    }
  }
  check(`normalizeRemotePath is idempotent across ${spellings.length} deterministic spellings`,
    idempotenceFailures.length === 0, json(idempotenceFailures.slice(0, 2)))
  check('...a normalized result keeps no duplicate slash, dot segment or ..',
    residueFailures.length === 0, json(residueFailures.slice(0, 2)))
  check('...and folding an ssh:// spelling reaches the same canonical path',
    sshFailures.length === 0, json(sshFailures.slice(0, 2)))
}

console.log('\n[formatRemotePath]')
check('round-trips through parseRemotePath',
  json(parseRemotePath(formatRemotePath('myhost', '/srv/app/../app/file.txt'))) === json({ alias: 'myhost', remotePath: '/srv/app/file.txt' }),
  formatRemotePath('myhost', '/srv/app/../app/file.txt'))

console.log('\n[formatRemoteFileUrl]')
check('percent-encodes spaces and non-ASCII, keeps separators',
  formatRemoteFileUrl('/srv/my app/文件.txt') === 'file:///srv/my%20app/%E6%96%87%E4%BB%B6.txt',
  formatRemoteFileUrl('/srv/my app/文件.txt'))
check('a plain path is unchanged apart from the scheme',
  formatRemoteFileUrl('/srv/app/file.txt') === 'file:///srv/app/file.txt',
  formatRemoteFileUrl('/srv/app/file.txt'))

console.log('\n[isRemotePathUnder]')
check('accepts descendants', isRemotePathUnder('/a/b', '/a/b/c/d') === true)
check('accepts the path itself', isRemotePathUnder('/a/b', '/a/b') === true)
check('rejects a name-prefix sibling', isRemotePathUnder('/a/b', '/a/bc') === false)
check('rejects the parent', isRemotePathUnder('/a/b', '/a') === false)
check('root contains everything absolute', isRemotePathUnder('/', '/anything') === true)

console.log('\n[basename / dirname]')
check('basename of a file', remoteBasename('/srv/app/file.txt') === 'file.txt')
check('basename of the root is /', remoteBasename('/') === '/')
check('dirname of a file', remoteDirname('/srv/app/file.txt') === '/srv/app')
check('dirname one level deep is /', remoteDirname('/file.txt') === '/')
check('dirname of the root is /', remoteDirname('/') === '/')


console.log('\n[isDetachedTarget: a detached root is a fence only where nothing serves it]')
const detachedList = ['ssh://alpha/home/dev/proj/plugin']
const servedList = ['ssh://alpha/home/dev/proj']
check('a path nothing serves is refused',
  isDetachedTarget(detachedList, [], 'alpha', '/home/dev/proj/plugin/x.js'))
check('...and so is the detached root itself',
  isDetachedTarget(detachedList, [], 'alpha', '/home/dev/proj/plugin'))
check('a mounted parent still serves the nested path, so it is NOT refused',
  isDetachedTarget(detachedList, servedList, 'alpha', '/home/dev/proj/plugin/x.js') === false,
  'browsing a mounted workspace must not break because a nested one was detached')
check('...and the parent is not a detached path at all',
  isDetachedTarget(detachedList, servedList, 'alpha', '/home/dev/proj/src/a.js') === false)
check('a served root on ANOTHER host does not lift the fence',
  isDetachedTarget(detachedList, ['ssh://beta/home/dev/proj'], 'alpha', '/home/dev/proj/plugin/x.js'))
check('a served root does not cover a name-prefix sibling of itself',
  isDetachedTarget(['ssh://alpha/home/dev/projx/plugin'], servedList, 'alpha', '/home/dev/projx/plugin/x.js'),
  '/home/dev/proj must not serve /home/dev/projx')
check('a detached parent with a mounted child keeps the child served',
  isDetachedTarget(['ssh://alpha/home/dev/proj'], ['ssh://alpha/home/dev/proj/plugin'], 'alpha', '/home/dev/proj/plugin/x.js') === false)
check('...while its sibling is refused',
  isDetachedTarget(['ssh://alpha/home/dev/proj'], ['ssh://alpha/home/dev/proj/plugin'], 'alpha', '/home/dev/proj/other/x.js'))
check('nothing detached refuses nothing',
  isDetachedTarget([], servedList, 'alpha', '/home/dev/proj/plugin/x.js') === false)

console.log('\n[isDetachedTarget: nested detached/mounted matrix]')
{
  const detachedChild = ['ssh://alpha/home/dev/proj/plugin']
  const mountedParent = ['ssh://alpha/home/dev/proj']
  const bothDetached = ['ssh://alpha/home/dev/proj', 'ssh://alpha/home/dev/proj/plugin']
  const nestedDetached = ['ssh://alpha/gp/parent', 'ssh://alpha/gp/parent/child']
  const matrix = [
    ['a detached root with nothing mounted is refused', detachedChild, [], 'alpha', '/home/dev/proj/plugin', true],
    ['a file under the detached root is refused', detachedChild, [], 'alpha', '/home/dev/proj/plugin/x.js', true],
    ['a sibling directory of the detached root is not refused', detachedChild, [], 'alpha', '/home/dev/proj/other/x.js', false],
    ['a mounted parent serves the detached root itself', detachedChild, mountedParent, 'alpha', '/home/dev/proj/plugin', false],
    ['a mounted parent serves files beneath the detached root', detachedChild, mountedParent, 'alpha', '/home/dev/proj/plugin/x.js', false],
    ['a detached parent plus detached child refuses the child', bothDetached, [], 'alpha', '/home/dev/proj/plugin/x.js', true],
    ['...and refuses a sibling under the detached parent too', bothDetached, [], 'alpha', '/home/dev/proj/other/x.js', true],
    ['a parent that is neither mounted nor detached changes nothing', detachedChild, [], 'alpha', '/home/dev/proj/plugin/x.js', true],
    ['another host does not lift the fence', detachedChild, ['ssh://beta/home/dev/proj'], 'alpha', '/home/dev/proj/plugin/x.js', true],
    ['a mounted ancestor on the same host lifts the fence', detachedChild, ['ssh://alpha/home/dev'], 'alpha', '/home/dev/proj/plugin/x.js', false],
    ['a name-prefix sibling is not covered by the detached path', detachedChild, [], 'alpha', '/home/dev/proj/pluginx/x.js', false],
    ['grandparent mounted with parent and child detached: the child is served', nestedDetached, ['ssh://alpha/gp'], 'alpha', '/gp/parent/child/x.js', false],
    ['...and the detached parent is served by the grandparent too', nestedDetached, ['ssh://alpha/gp'], 'alpha', '/gp/parent/other/x.js', false],
    ['without the grandparent the detached parent is a fence', nestedDetached, [], 'alpha', '/gp/parent/other/x.js', true],
    ['without the grandparent the nested child is a fence', nestedDetached, [], 'alpha', '/gp/parent/child/x.js', true],
    ['a detached path spelled with a trailing slash is still detached', ['ssh://alpha/home/dev/proj/plugin/'], [], 'alpha', '/home/dev/proj/plugin/x.js', true],
    ['a target spelled with a trailing slash still matches', detachedChild, [], 'alpha', '/home/dev/proj/plugin/x.js/', true],
    ['a detached path carrying .. folds before comparing', ['ssh://alpha/home/dev/proj/../proj/plugin'], [], 'alpha', '/home/dev/proj/plugin/x.js', true],
    ['the host alias root can itself be detached', ['ssh://alpha/'], [], 'alpha', '/anything/x.js', true]
  ]
  for (const [label, detached, served, alias, target, expected] of matrix) {
    const actual = isDetachedTarget(detached, served, alias, target)
    check(label, actual === expected, `expected ${expected}, got ${actual}`)
  }
}

console.log('\n[workspaceEntityPath: v2 path and v3 environment shapes]')
{
  const mainDirectoryRegistry = {
    environments: {
      mainDirectory: id => (id === 'env-1' ? 'ssh://alpha/home/dev/proj' : undefined),
    },
  }
  const v2 = { path: 'ssh://alpha/home/dev/proj' }
  check('a v2 entity answers its own path', workspaceEntityPath(v2) === v2.path, String(workspaceEntityPath(v2)))
  check('...without needing a registry', workspaceEntityPath(v2, undefined) === v2.path)
  check(
    '...and its path wins over a stray defaultEnvironmentId',
    workspaceEntityPath({ path: 'ssh://alpha/home/dev/proj', defaultEnvironmentId: 'env-1' }, mainDirectoryRegistry) === v2.path,
    String(workspaceEntityPath({ path: 'ssh://alpha/home/dev/proj', defaultEnvironmentId: 'env-1' }, mainDirectoryRegistry)))
  const v3 = { defaultEnvironmentId: 'env-1' }
  check(
    'a v3 entity resolves through environments.mainDirectory',
    workspaceEntityPath(v3, mainDirectoryRegistry) === 'ssh://alpha/home/dev/proj',
    String(workspaceEntityPath(v3, mainDirectoryRegistry)))
  const resourceRegistry = {
    environments: {
      get: id => (id === 'env-1' ? { resources: [{ kind: 'dir', path: 'ssh://alpha/home/dev/proj' }] } : undefined),
    },
  }
  check(
    '...or through the environment resource tuple when mainDirectory is absent',
    workspaceEntityPath(v3, resourceRegistry) === 'ssh://alpha/home/dev/proj',
    String(workspaceEntityPath(v3, resourceRegistry)))
  check(
    'a throwing mainDirectory falls back to resources.get',
    workspaceEntityPath(v3, {
      environments: {
        mainDirectory: () => { throw new Error('environment unknown') },
        get: resourceRegistry.environments.get,
      },
    }) === 'ssh://alpha/home/dev/proj',
    String(workspaceEntityPath(v3, { environments: { mainDirectory: () => { throw new Error('environment unknown') }, get: resourceRegistry.environments.get } })))
  check('an unknown environment is unresolved, not guessed', workspaceEntityPath({ defaultEnvironmentId: 'env-missing' }, mainDirectoryRegistry) === undefined)
  check('a v3 entity without a registry is unresolved', workspaceEntityPath(v3) === undefined)
  check('a non-string defaultEnvironmentId is unresolved', workspaceEntityPath({ defaultEnvironmentId: 7 }, mainDirectoryRegistry) === undefined)
  check('an empty entity is unresolved', workspaceEntityPath({}, mainDirectoryRegistry) === undefined)
  check('a null entity is unresolved, not a throw', workspaceEntityPath(null, mainDirectoryRegistry) === undefined)
  let throwingReads = 0
  const reader = {
    get path () { throwingReads += 1; throw new Error('stale snapshot') },
    get defaultEnvironmentId () { return 'env-1' },
  }
  check(
    'a throwing path getter does not throw and still resolves the v3 environment',
    workspaceEntityPath(reader, mainDirectoryRegistry) === 'ssh://alpha/home/dev/proj',
    String(throwingReads))
  check(
    'a throwing environment getter is reported as unresolved',
    workspaceEntityPath(v3, {
      environments: {
        mainDirectory: () => { throw new Error('gone') },
        get: () => { throw new Error('gone too') },
      },
    }) === undefined)
}

console.log(`\n=== ${passes.length} passed, ${failures.length} failed ===`)
if (failures.length > 0) {
  console.log('\nfailures:')
  for (const failure of failures) console.log(`  - ${failure}`)
}
process.exit(failures.length === 0 ? 0 : 1)
