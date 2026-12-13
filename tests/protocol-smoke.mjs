/**
 * Pure protocol checks: the `ssh://` path grammar every other layer builds on.
 *
 * Imports only `lib/core/protocol.js`, which has no dependencies at all — this
 * suite runs anywhere, including CI without the DSH peers installed.
 *
 * Run: node tests/protocol-smoke.mjs
 */

import { parseRemotePath, isRemotePath, normalizeRemotePath, formatRemotePath, formatRemoteFileUrl, isRemotePathUnder, remoteBasename, remoteDirname, isDetachedTarget, unfoldRemoteSpelling } from '../lib/core/protocol.js'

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
check('a doubled spelling collapses to its tail',
  unfoldRemoteSpelling('ssh://box/srv/app/ssh://box/srv/app/a.ts') === 'ssh://box/srv/app/a.ts',
  unfoldRemoteSpelling('ssh://box/srv/app/ssh://box/srv/app/a.ts'))
check('the tail wins even when it names another host',
  unfoldRemoteSpelling('ssh://box/srv/app/ssh://other/x/a.ts') === 'ssh://other/x/a.ts',
  unfoldRemoteSpelling('ssh://box/srv/app/ssh://other/x/a.ts'))
check('triple doubling keeps the innermost spelling',
  unfoldRemoteSpelling('ssh://box/ssh://box/ssh://box/x/a.ts') === 'ssh://box/x/a.ts',
  unfoldRemoteSpelling('ssh://box/ssh://box/ssh://box/x/a.ts'))
check('a single spelling is untouched',
  unfoldRemoteSpelling('ssh://box/srv/app/a.ts') === 'ssh://box/srv/app/a.ts')
check('the alias root is untouched', unfoldRemoteSpelling('ssh://box/') === 'ssh://box/')
check('a bare POSIX path is untouched', unfoldRemoteSpelling('/srv/app/a.ts') === '/srv/app/a.ts')
check('a Windows path is untouched', unfoldRemoteSpelling('E:/work/a.ts') === 'E:/work/a.ts')
check('a non-string is untouched', unfoldRemoteSpelling(undefined) === undefined)
check('a directory named ssh: is not a nested spelling',
  unfoldRemoteSpelling('ssh://box/srv/ssh:/app/a.ts') === 'ssh://box/srv/ssh:/app/a.ts',
  unfoldRemoteSpelling('ssh://box/srv/ssh:/app/a.ts'))
check('a doubled scheme with no alias is left for parseRemotePath to reject',
  unfoldRemoteSpelling('ssh://box/srv/app/ssh://') === 'ssh://box/srv/app/ssh://',
  unfoldRemoteSpelling('ssh://box/srv/app/ssh://'))
check('a tail naming an alias but no path is not a spelling either',
  unfoldRemoteSpelling('ssh://box/srv/app/ssh://other') === 'ssh://box/srv/app/ssh://other')

console.log('\n[normalizeRemotePath]')
check('collapses duplicate and dot segments', normalizeRemotePath('/a//b/./c') === '/a/b/c')
check('resolves ..', normalizeRemotePath('/a/b/../../c') === '/c')
check('keeps / for the root', normalizeRemotePath('///') === '/')
let relative
try {
  normalizeRemotePath('a/b')
} catch (error) {
  relative = error
}
check('rejects a relative path', relative instanceof Error, String(relative))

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

console.log(`\n=== ${passes.length} passed, ${failures.length} failed ===`)
if (failures.length > 0) {
  console.log('\nfailures:')
  for (const failure of failures) console.log(`  - ${failure}`)
}
process.exit(failures.length === 0 ? 0 : 1)
