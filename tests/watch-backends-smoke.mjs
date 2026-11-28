/**
 * The push-watch backend chain: ordering, command shape, stream framing, and the
 * one lifecycle every backend shares.
 *
 * The interesting failures here are all silent in production:
 *
 * - a chain that ranks a Linux host onto `fswatch` would not break anything
 *   visible, it would just change which tool watches a working host;
 * - a NUL-framed stream parsed like a line stream reports on half-read paths;
 * - a marker split across two chunks reported twice looks like a phantom edit;
 * - picking a backend whose command is wrong fails only at setup, where today
 *   the failure is deliberately silent and the host just polls.
 *
 * So each of those is asserted directly, plus the diagnostics entry that makes
 * the choice visible at all.
 */

import { EventEmitter } from 'node:events'

import {
  WATCH_BACKENDS,
  chooseWatchBackend,
  takeWatchEvent,
  watchBackendNames,
} from '../lib/fs/watch-backends.js'
import { RemoteFileSystem } from '../lib/fs/remote-fs.js'
import { TOOL_CAPABILITIES } from '../lib/report/capabilities.js'
import { KINDS } from '../lib/core/diagnostics.js'
import { shellQuote } from '../lib/core/shared.js'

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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ---------------------------------------------------------------------------
// 1. The chain ranks inotifywait first
// ---------------------------------------------------------------------------
console.log('\n[1] the chain')
{
  check('the names are in preference order', watchBackendNames().join(',') === 'inotifywait,fswatch',
    watchBackendNames().join(','))

  const both = chooseWatchBackend({ inotifywait: true, fswatch: true })
  check('a host with both keeps inotifywait (Linux stays on the tool it shipped with)', both?.name === 'inotifywait', both?.name)

  const mac = chooseWatchBackend({ inotifywait: false, fswatch: true })
  check('a macOS-shaped host picks fswatch', mac?.name === 'fswatch', mac?.name)

  check('neither tool means polling', chooseWatchBackend({ inotifywait: false, fswatch: false }) === undefined)
  check('an UNKNOWN probe result is not "present"', chooseWatchBackend({}) === undefined, JSON.stringify(chooseWatchBackend({})))
  check('a missing capabilities object means polling', chooseWatchBackend(undefined) === undefined)

  const probed = new Set(TOOL_CAPABILITIES.map(spec => spec.tool))
  for (const backend of WATCH_BACKENDS) {
    check(`${backend.name} is a probed capability, so its availability can be known`,
      probed.has(backend.tool), backend.tool)
  }
}

// ---------------------------------------------------------------------------
// 2. Each backend asks for the stream it can parse
// ---------------------------------------------------------------------------
console.log('\n[2] the commands')
{
  const target = '/home/dev/a b'
  const quoted = shellQuote(target)
  const inotify = WATCH_BACKENDS.find(backend => backend.name === 'inotifywait')
  const fswatch = WATCH_BACKENDS.find(backend => backend.name === 'fswatch')

  const inotifyDirectory = inotify.command({ quoted, isDirectory: true })
  const inotifyFile = inotify.command({ quoted, isDirectory: false })
  check('inotifywait recurses into a directory', / -r /u.test(inotifyDirectory), inotifyDirectory)
  check('...and does not on a file', !/ -r /u.test(inotifyFile), inotifyFile)
  check('inotifywait is asked to keep watching', / -m /u.test(inotifyFile), inotifyFile)
  check('inotifywait prints the marker this parser expects', inotifyDirectory.includes(`'${inotify.marker}'`), inotifyDirectory)
  check('the target is quoted, so a space is one path', inotifyDirectory.includes(quoted), inotifyDirectory)
  check('stderr is discarded, not buffered', inotifyDirectory.endsWith('2>/dev/null'), inotifyDirectory)

  const fswatchDirectory = fswatch.command({ quoted, isDirectory: true })
  const fswatchFile = fswatch.command({ quoted, isDirectory: false })
  check('fswatch separates records with NUL', / -0 /u.test(fswatchFile), fswatchFile)
  check('fswatch watches a file with --file', / --file /u.test(fswatchFile), fswatchFile)
  check('...and does not on a directory (it recurses by default)', !/ --file /u.test(fswatchDirectory), fswatchDirectory)
  check('fswatch only asks for the events a refresh needs',
    ['created', 'updated', 'removed', 'renamed'].every(event => fswatchFile.includes(`--event ${event}`)), fswatchFile)
  check('the target is quoted here too', fswatchDirectory.includes(quoted), fswatchDirectory)
}

// ---------------------------------------------------------------------------
// 3. Marker framing: a split marker is not two events
// ---------------------------------------------------------------------------
console.log('\n[3] marker framing')
{
  const inotify = WATCH_BACKENDS.find(backend => backend.name === 'inotifywait')

  const partial = takeWatchEvent(inotify, 'dsh-')
  check('a half-read marker reports nothing', partial.changed === false, JSON.stringify(partial))
  check('...and is kept for the next chunk', partial.rest === 'dsh-', JSON.stringify(partial))

  const split = takeWatchEvent(inotify, partial.rest + 'change\n')
  check('the completed marker is one event', split.changed === true, JSON.stringify(split))
  check('...and leaves nothing behind', split.rest === '', JSON.stringify(split))

  const burst = takeWatchEvent(inotify, 'dsh-change\ndsh-change\ndsh-change\n')
  check('three events in one chunk are one refresh', burst.changed === true && burst.rest === '', JSON.stringify(burst))

  const tail = takeWatchEvent(inotify, 'dsh-change\npartial-next')
  check('text after the last marker is kept, not reported', tail.changed === true && tail.rest === 'partial-next', JSON.stringify(tail))
}

// ---------------------------------------------------------------------------
// 4. NUL framing: a complete record is one event, whatever is in it
// ---------------------------------------------------------------------------
console.log('\n[4] NUL framing')
{
  const fswatch = WATCH_BACKENDS.find(backend => backend.name === 'fswatch')

  check('a chunk without a NUL is not an event yet', takeWatchEvent(fswatch, '/root/a.ts').changed === false)
  check('...and is kept whole', takeWatchEvent(fswatch, '/root/a.ts').rest === '/root/a.ts')

  const one = takeWatchEvent(fswatch, '/root/a.ts\u0000')
  check('a terminated record is one event', one.changed === true && one.rest === '', JSON.stringify(one))

  const two = takeWatchEvent(fswatch, '/root/a.ts\u0000/root/b.t')
  check('two records in one chunk are one refresh', two.changed === true, JSON.stringify(two))
  check('...and the unfinished third record is kept', two.rest === '/root/b.t', JSON.stringify(two))

  const newline = takeWatchEvent(fswatch, '/root/a\nb.ts\u0000')
  check('a path containing a newline is still one record', newline.changed === true && newline.rest === '', JSON.stringify(newline))
}

// ---------------------------------------------------------------------------
// 5. The registry actually uses the chosen backend
// ---------------------------------------------------------------------------
console.log('\n[5] the registry uses it')
{
  const DIR_STATS = { size: 0, mtime: 1, ino: 1, mode: 0o040755, isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false }
  const FILE_STATS = { size: 4, mtime: 1, ino: 2, mode: 0o100644, isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false }

  /**
   * A fake engine with a controllable push channel and a capability answer per
   * host. `setupFails` closes the channel during the setup grace, which is how a
   * host whose fswatch is too old behaves.
   */
  function makeHarness ({ capabilities, setupFails = false } = {}) {
    const state = { openChannels: 0, commands: [], channel: undefined, polls: 0 }
    const engine = {
      diagnostics: {
        entries: [],
        record (kind, message, detail) { this.entries.push({ kind, message, alias: detail?.alias }) },
      },
      async probeCapabilities () { return capabilities },
      async withSftp (_alias, operation) {
        state.polls += 1
        return await operation({
          stat: (path, callback) => callback(undefined, String(path).endsWith('.ts') ? FILE_STATS : DIR_STATS),
          readdir: (_path, callback) => callback(undefined, []),
        })
      },
      async openChannel (_alias, command) {
        state.openChannels += 1
        state.commands.push(command)
        const channel = new EventEmitter()
        channel.stderr = new EventEmitter()
        channel.close = () => channel.emit('close')
        state.channel = channel
        if (setupFails) setImmediate(() => channel.emit('close'))
        return { channel, record: {}, release: () => {} }
      },
    }
    const fs = new RemoteFileSystem({ base: {}, engine })
    return { fs, engine, state }
  }

  const TARGET = { displayPath: 'ssh://mac/home/dev', targetKey: 'ssh://mac/home/dev' }

  const mac = makeHarness({ capabilities: { inotifywait: false, fswatch: true, rg: true } })
  const seen = { count: 0 }
  const close = await mac.fs.watch(TARGET, () => { seen.count += 1 }, undefined)
  const target = mac.fs.watchTargets()[0]
  check('the watcher is in push mode', target?.mode === 'push', JSON.stringify(target))
  check('it opened an fswatch channel, not an inotifywait one',
    mac.state.commands.length === 1 && mac.state.commands[0].includes('fswatch') && !mac.state.commands[0].includes('inotifywait'),
    mac.state.commands[0])
  check('the chosen backend is recorded in the diagnostics ring',
    mac.engine.diagnostics.entries.some(entry => entry.kind === KINDS.watch && /fswatch/u.test(entry.message)),
    JSON.stringify(mac.engine.diagnostics.entries))
  check('...as a watch entry, not as a degradation',
    mac.engine.diagnostics.entries.every(entry => entry.kind !== KINDS.degraded),
    JSON.stringify(mac.engine.diagnostics.entries))

  mac.state.channel.emit('data', Buffer.from('/home/dev/a.ts\u0000', 'utf8'))
  await sleep(40)
  check('a NUL-framed record reaches the consumer', seen.count === 1, `seen=${seen.count}`)
  mac.state.channel.emit('data', Buffer.from('/home/dev/a.t', 'utf8'))
  await sleep(40)
  check('a partial record reports nothing', seen.count === 1, `seen=${seen.count}`)
  mac.state.channel.emit('data', Buffer.from('s\u0000', 'utf8'))
  await sleep(40)
  check('...until it completes', seen.count === 2, `seen=${seen.count}`)

  mac.state.channel.emit('close')
  await sleep(80)
  const degraded = mac.engine.diagnostics.entries.filter(entry => entry.kind === KINDS.degraded)
  check('a dead push channel degrades to polling', mac.fs.watchTargets()[0]?.mode !== 'push', JSON.stringify(mac.fs.watchTargets()))
  check('...and the row names fswatch', degraded.length === 1 && /fswatch/u.test(degraded[0].message), JSON.stringify(degraded))
  await close()

  // A host whose fswatch is too old to accept -0 exits during setup; that is a
  // silent fall back to the poller, the same path inotifywait already had.
  const old = makeHarness({ capabilities: { inotifywait: false, fswatch: true }, setupFails: true })
  const oldClose = await old.fs.watch(TARGET, () => {}, undefined)
  const oldTarget = old.fs.watchTargets()[0]
  check('a backend that cannot start falls back to polling', oldTarget?.mode === 'poll', JSON.stringify(oldTarget))
  check('...without recording a failure', old.engine.diagnostics.entries.length === 0, JSON.stringify(old.engine.diagnostics.entries))
  await oldClose()

  // A file target must use --file: fswatch will not watch a bare path that is a
  // file otherwise (it exits and the host would silently poll).
  const file = makeHarness({ capabilities: { inotifywait: false, fswatch: true } })
  const fileClose = await file.fs.watch(
    { displayPath: 'ssh://mac/home/dev/a.ts', targetKey: 'ssh://mac/home/dev/a.ts' },
    () => {},
    undefined,
  )
  check('a file target is watched with --file', / --file /u.test(file.state.commands[0] ?? ''), file.state.commands[0])
  await fileClose()

  // The Linux path must be byte-identical to before the chain existed.
  const linux = makeHarness({ capabilities: { inotifywait: true, fswatch: true } })
  const linuxClose = await linux.fs.watch(TARGET, () => {}, undefined)
  check('a Linux host with both tools still gets inotifywait',
    /^inotifywait /u.test(linux.state.commands[0] ?? ''), linux.state.commands[0])
  check('...and the same flags it always had',
    linux.state.commands[0].includes('-m -r -e create,modify,delete,move,attrib'), linux.state.commands[0])
  await linuxClose()
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
if (failures > 0) process.exitCode = 1
