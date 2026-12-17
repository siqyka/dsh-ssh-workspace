/**
 * The "ask" transfer policy's decisions, lifted from the shipped bundle.
 *
 * ## What this suite is about
 *
 * A name collision used to be answered one way: silently overwrite. The policy
 * adds a question before the queue is built — "these names are taken, what
 * should happen?" — and every answer must be one the TRANSFER half already
 * knows how to execute: `overwrite` and `rename` are the engine's own
 * `onConflict` behaviours, `skip` is a filter on the batch, and cancel stops
 * the intake without queueing anything.
 *
 * The decision functions are the interesting half: they decide WHAT travels,
 * before any byte does. They are lifted out of the real `client.js` region and
 * driven here with the probes, the dialog and the queue intake injected — the
 * same rule `transfer-queue-smoke` follows for the scheduler.
 *
 * ## What is NOT covered here
 *
 * The dialog's DOM (`openTransferConflictDialog`), the workers that honour
 * `onConflict` against a real host, and the probe route itself. The dialog's
 * wiring is pinned by `client-shape-smoke`; the route is driven for real in
 * `routes-smoke`; the engine's four policies are `transfer-rules-smoke`.
 *
 * Run: node tests/transfer-conflict-smoke.mjs
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { clientRegion } from './support/client-source.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const packageRoot = path.resolve(here, '..')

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

console.log('\n=== transfer conflict smoke ===\n')

// The region markers live in lib/client/client.js; a moved or retyped marker
// fails the lift loudly instead of quietly testing a stale copy.
const START = "// ---- the ask policy's decisions (probe, dialog, and the queue intake)"
const END = "// ---- the ask policy's decisions end"

/** Everything the region reaches that a scenario supplies (not lifted). */
const INJECTED = [
  'savedViewPreferences', 'fetchJson', 'API', 'translate', 'notifyUser',
  'enqueueUploads', 'openTransferConflictDialog', 'openTransferRenameDialog', 'toastError', 'oversizeTransferText',
  'dropFolderNames',
]

function liftDecisions (deps) {
  const body = clientRegion(packageRoot, { start: START, end: END, exclude: INJECTED })
  if (body === '') throw new Error('the ask-policy region could not be lifted from client.js')
  const factory = new Function(...INJECTED, `
    ${body}
    return {
      transferPolicyOf,
      decideUploadOnConflict,
      resolveUploadRenamePlan,
      resolveDownloadConflicts,
      queueTreeUploads,
      firstFreeHandleName,
      probeHandleTakenNames,
      TRANSFER_PROBE_NAME_CAP,
    }
  `)
  return factory(
    deps.savedViewPreferences, deps.fetchJson, deps.API, deps.translate, deps.notifyUser,
    deps.enqueueUploads, deps.openTransferConflictDialog, deps.openTransferRenameDialog, deps.toastError, deps.oversizeTransferText,
    deps.dropFolderNames,
  )
}

/**
 * A scenario's injected halves, with every call recorded.
 *
 * `probe` answers the probe route; a thrown value simulates a transport death.
 * `answer` is what the collision dialog resolves with; `renameAnswer` is what
 * the per-file rename dialog resolves with (a Map, a function, or null).
 */
function scenario ({ policy = 'ask', probe = { ok: true, existing: [] }, answer = null, renameAnswer = new Map(), probeThrows = false } = {}) {
  const calls = { fetches: [], dialogs: [], renameDialogs: [], notices: [], enqueues: [] }
  const deps = {
    savedViewPreferences: policy === 'overwrite' ? { transferPolicy: 'overwrite' } : { transferPolicy: 'ask' },
    fetchJson: async (url, init) => {
      const body = JSON.parse(init.body)
      calls.fetches.push({ url, body })
      if (probeThrows) throw new Error('link is down')
      return typeof probe === 'function' ? probe(body) : probe
    },
    API: { transferProbe: '/api/dsh-ssh-workspace/transfer-probe' },
    // Translations stay distinguishable: the assertions read the KEY back, not
    // the wording, so this suite does not break when a locale is edited.
    translate: (key, args) => `${key}${args ? `:${JSON.stringify(args)}` : ''}`,
    notifyUser: (text, kind) => calls.notices.push({ text, kind }),
    enqueueUploads: (alias, dir, files, note, onConflict, renameTo) => {
      const split = { accepted: files.map(file => file.name), rejected: [] }
      calls.enqueues.push({ alias, dir, names: split.accepted, note, onConflict, renameTo })
      return split
    },
    openTransferConflictDialog: async (request) => {
      calls.dialogs.push(request)
      return answer
    },
    openTransferRenameDialog: async (request) => {
      calls.renameDialogs.push(request)
      return typeof renameAnswer === 'function' ? renameAnswer(request) : renameAnswer
    },
    toastError: (text) => String(text),
    oversizeTransferText: (rejected) => `oversize:${rejected.length}`,
    // The real one is presentation (how a folder list is shortened); its exact
    // wording is not what these assertions are about, so a joiner stands in.
    dropFolderNames: (folders) => folders.map(folder => (typeof folder === 'string' ? folder : folder?.name ?? '')).join(','),
  }
  return { api: liftDecisions(deps), calls }
}

const file = (name) => ({ name, size: 10 })
const files = (...names) => names.map(file)

/** A FileSystemDirectoryHandle double over a set of taken names. */
function folderHandle (taken = new Map()) {
  return {
    async getFileHandle (name) {
      const kind = taken.get(name)
      if (kind === 'file') return { name }
      if (kind === 'dir') {
        const err = new Error('is a directory')
        err.name = 'TypeMismatchError'
        throw err
      }
      const err = new Error('not found')
      err.name = 'NotFoundError'
      throw err
    },
  }
}

const downloadItems = (...names) => names.map((name) => ({
  alias: 'a', remotePath: `/srv/${name}`, suggestedName: name, isDir: false, sessionId: 'session-1',
}))

console.log('[policy gate]')
{
  const { api, calls } = scenario({ policy: 'overwrite' })
  const decision = await api.decideUploadOnConflict('a', '/srv', files('a.txt'))
  check('an overwrite policy probes nothing and asks nothing',
    Object.keys(decision).length === 0 && calls.fetches.length === 0 && calls.dialogs.length === 0,
    JSON.stringify({ decision, fetches: calls.fetches.length, dialogs: calls.dialogs.length }))
  const resolved = await api.resolveDownloadConflicts(downloadItems('a.txt'), { kind: 'handle', handle: folderHandle(new Map([['a.txt', 'file']])) })
  check('an overwrite policy lets a download batch through untouched',
    JSON.stringify(resolved.items.map(item => item.suggestedName)) === JSON.stringify(['a.txt']) &&
      resolved.onConflict === undefined,
    JSON.stringify(resolved))
}

{
  const { api, calls } = scenario({ probe: { ok: true, existing: [] } })
  await api.decideUploadOnConflict('a', '/srv', files('a.txt'))
  check('an ask policy with no collisions opens no dialog',
    calls.fetches.length === 1 && calls.dialogs.length === 0,
    JSON.stringify({ fetches: calls.fetches.length, dialogs: calls.dialogs.length }))
  const body = calls.fetches[0]?.body
  check('the upload probe posts the names it was asked about',
    body?.direction === 'upload' && body?.alias === 'a' && body?.dir === '/srv' &&
      JSON.stringify(body?.names) === JSON.stringify(['a.txt']),
    JSON.stringify(body))
}

{
  const { api, calls } = scenario({ probeThrows: true })
  const decision = await api.decideUploadOnConflict('a', '/srv', files('a.txt'))
  check('a probe that cannot answer never blocks the transfer',
    Object.keys(decision).length === 0 && calls.dialogs.length === 0,
    JSON.stringify(decision))
}

{
  const { api, calls } = scenario()
  const many = files(...Array.from({ length: api.TRANSFER_PROBE_NAME_CAP + 1 }, (_, index) => `f${index}.txt`))
  const decision = await api.decideUploadOnConflict('a', '/srv', many)
  check('a batch over the probe cap is not probed and not asked',
    Object.keys(decision).length === 0 && calls.fetches.length === 0 && calls.dialogs.length === 0,
    `cap=${api.TRANSFER_PROBE_NAME_CAP}`)
  const empty = await api.decideUploadOnConflict('a', '/srv', [])
  check('an empty batch asks nothing',
    Object.keys(empty).length === 0 && calls.fetches.length === 0,
    JSON.stringify(empty))
}

console.log('\n[upload answers]')
{
  const { api, calls } = scenario({ probe: { ok: true, existing: ['a.txt'] }, answer: 'overwrite' })
  const decision = await api.decideUploadOnConflict('a', '/srv', files('a.txt', 'b.txt'))
  check('an overwrite answer becomes the engine\'s own onConflict',
    decision.onConflict === 'overwrite' && decision.skipNames === undefined,
    JSON.stringify(decision))
  check('the dialog lists the taken names, in the batch\'s own order',
    calls.dialogs.length === 1 && calls.dialogs[0]?.direction === 'upload' &&
      JSON.stringify(calls.dialogs[0]?.names) === JSON.stringify(['a.txt']),
    JSON.stringify(calls.dialogs))
}

{
  const { api, calls } = scenario({ probe: { ok: true, existing: ['a.txt'] }, answer: 'rename' })
  const decision = await api.decideUploadOnConflict('a', '/srv', files('a.txt', 'b.txt'))
  check('a rename answer opens the per-file rename dialog for the colliding files',
    calls.renameDialogs.length === 1 &&
      calls.renameDialogs[0]?.alias === 'a' && calls.renameDialogs[0]?.dir === '/srv' &&
      JSON.stringify(calls.renameDialogs[0]?.names) === JSON.stringify(['a.txt']) &&
      JSON.stringify(calls.renameDialogs[0]?.batchNames) === JSON.stringify(['a.txt', 'b.txt']),
    JSON.stringify(calls.renameDialogs))
  check('confirming the rename dialog untouched keeps the engine\'s rename rule: the server picks the landing name',
    decision.onConflict === 'rename' && decision.renameTo === undefined, JSON.stringify(decision))
}

{
  const custom = new Map([['a.txt', 'custom.txt']])
  const { api, calls } = scenario({ probe: { ok: true, existing: ['a.txt'] }, answer: 'rename', renameAnswer: custom })
  const decision = await api.decideUploadOnConflict('a', '/srv', files('a.txt', 'b.txt'))
  check('custom names from the rename dialog ride the decision as renameTo',
    decision.onConflict === 'rename' && decision.renameTo === custom &&
      decision.renameTo?.get('a.txt') === 'custom.txt', JSON.stringify(decision))
  const split = await api.queueTreeUploads('a', '/srv', files('a.txt', 'b.txt'), [])
  check('the queue intake receives the per-file rename map alongside onConflict',
    split.accepted.length === 2 && calls.enqueues.length === 1 &&
      calls.enqueues[0]?.renameTo?.get('a.txt') === 'custom.txt' &&
      calls.enqueues[0]?.onConflict === 'rename',
    JSON.stringify(calls.enqueues))
}

{
  const { api, calls } = scenario({ probe: { ok: true, existing: ['a.txt'] }, answer: 'rename', renameAnswer: null })
  const split = await api.queueTreeUploads('a', '/srv', files('a.txt', 'b.txt'), [])
  check('cancelling the rename dialog aborts the upload batch without queueing',
    JSON.stringify(split.accepted) === '[]' && calls.enqueues.length === 0 &&
      calls.notices.length === 1 && calls.notices[0]?.text === 'transfer.conflictCanceled',
    JSON.stringify({ split, notices: calls.notices }))
}

{
  const { api, calls } = scenario({ probe: { ok: true, existing: ['a.txt'] }, answer: 'skip' })
  const split = await api.queueTreeUploads('a', '/srv', files('a.txt', 'b.txt'), [])
  check('a skip answer drops the colliding file from the batch',
    JSON.stringify(split.accepted) === JSON.stringify(['b.txt']) && calls.enqueues.length === 1,
    JSON.stringify(split))
  check('...and the queue\'s opening note says how many were skipped',
    calls.enqueues[0]?.note === 'transfer.conflictSkippedNote:{"count":1}',
    JSON.stringify(calls.enqueues[0]))
}

{
  const { api, calls } = scenario({ probe: { ok: true, existing: ['a.txt'] }, answer: 'skip' })
  const split = await api.queueTreeUploads('a', '/srv', files('a.txt'), ['dropdir'])
  check('skipping the whole batch queues nothing and says so',
    JSON.stringify(split.accepted) === '[]' && calls.enqueues.length === 0 &&
      calls.notices.length === 1 &&
      calls.notices[0]?.text === 'transfer.conflictSkippedAll:{"count":1}' &&
      calls.notices[0]?.kind === 'muted',
    JSON.stringify({ split, notices: calls.notices }))
}

{
  const { api, calls } = scenario({ probe: { ok: true, existing: ['a.txt'] }, answer: 'skip' })
  const split = await api.queueTreeUploads('a', '/srv', files('a.txt', 'b.txt'), ['dropdir'])
  check('a skipped file and a refused OS folder share one opening note',
    split.accepted.length === 1 && calls.enqueues[0]?.note === 'osdrop.foldersSkipped:{"names":"dropdir"} · transfer.conflictSkippedNote:{"count":1}',
    JSON.stringify(calls.enqueues[0]))
}

{
  const { api, calls } = scenario({ probe: { ok: true, existing: ['a.txt'] }, answer: null })
  const split = await api.queueTreeUploads('a', '/srv', files('a.txt', 'b.txt'), [])
  check('a cancelled dialog queues nothing and reports the cancellation',
    JSON.stringify(split.accepted) === '[]' && calls.enqueues.length === 0 &&
      calls.notices.length === 1 && calls.notices[0]?.text === 'transfer.conflictCanceled',
    JSON.stringify({ split, notices: calls.notices }))
}

console.log('\n[upload rename dialog answers]')
{
  const { api, calls } = scenario()
  const plan = await api.resolveUploadRenamePlan(
    'a', '/srv', ['a.txt', 'b.txt'], ['a.txt', '   '], ['a.txt', 'b.txt'],
  )
  check('untouched or blank rename fields fall back to the outside rule without probing',
    plan.error === undefined && plan.renameTo instanceof Map && plan.renameTo.size === 0 && calls.fetches.length === 0,
    JSON.stringify({ plan, fetches: calls.fetches.length }))
}

{
  const { api, calls } = scenario({ probe: (body) => ({ ok: true, existing: body.names.filter(name => name === 'taken.txt') }) })
  const plan = await api.resolveUploadRenamePlan(
    'a', '/srv', ['a.txt', 'b.txt'], ['  my copy.txt  ', 'b.txt'], ['a.txt', 'b.txt'],
  )
  check('a typed name is trimmed and kept as that file\'s custom destination',
    plan.error === undefined && plan.renameTo?.get('a.txt') === 'my copy.txt' && plan.renameTo?.size === 1,
    JSON.stringify(plan))
  check('...and only the typed custom name is probed in the destination',
    calls.fetches.length === 1 &&
      JSON.stringify(calls.fetches[0]?.body?.names) === JSON.stringify(['my copy.txt']) &&
      calls.fetches[0]?.body?.direction === 'upload' && calls.fetches[0]?.body?.dir === '/srv',
    JSON.stringify(calls.fetches))
  const exists = await api.resolveUploadRenamePlan(
    'a', '/srv', ['a.txt'], ['taken.txt'], ['a.txt'],
  )
  check('a custom name already present in the destination is refused with its name',
    exists.error === 'transfer.conflictRenameExists:{"name":"taken.txt"}' && exists.name === 'taken.txt' &&
      exists.renameTo === undefined,
    JSON.stringify(exists))
}

{
  const { api, calls } = scenario()
  const bad = await api.resolveUploadRenamePlan('a', '/srv', ['a.txt'], ['dir/a.txt'], ['a.txt'])
  check('a custom name with a path separator is refused before any probe',
    bad.error?.startsWith('transfer.conflictRenameInvalid:') === true && bad.name === 'dir/a.txt' &&
      calls.fetches.length === 0,
    JSON.stringify({ bad, fetches: calls.fetches.length }))
  const dot = await api.resolveUploadRenamePlan('a', '/srv', ['a.txt'], ['..'], ['a.txt'])
  check('a custom name of ".." is refused as invalid',
    dot.error?.startsWith('transfer.conflictRenameInvalid:') === true, JSON.stringify(dot))
  const duplicate = await api.resolveUploadRenamePlan(
    'a', '/srv', ['a.txt', 'b.txt'], ['same.txt', 'same.txt'], ['a.txt', 'b.txt'],
  )
  check('two files cannot be given the same custom name',
    duplicate.error === 'transfer.conflictRenameClash:{"name":"same.txt"}' && duplicate.name === 'same.txt' &&
      calls.fetches.length === 0,
    JSON.stringify({ duplicate, fetches: calls.fetches.length }))
  const batchClash = await api.resolveUploadRenamePlan(
    'a', '/srv', ['a.txt'], ['b.txt'], ['a.txt', 'b.txt'],
  )
  check('a custom name matching another file in the same upload batch is refused',
    batchClash.error === 'transfer.conflictRenameClash:{"name":"b.txt"}' && batchClash.name === 'b.txt',
    JSON.stringify(batchClash))
}

{
  const { api } = scenario({ probeThrows: true })
  const plan = await api.resolveUploadRenamePlan('a', '/srv', ['a.txt'], ['my copy.txt'], ['a.txt'])
  check('a failed custom-name probe does not block the rename: the engine rename policy stays as the guard',
    plan.error === undefined && plan.renameTo?.get('a.txt') === 'my copy.txt',
    JSON.stringify(plan))
}

console.log('\n[download answers: a folder handle]')
{
  const { api, calls } = scenario({ answer: 'overwrite' })
  const resolved = await api.resolveDownloadConflicts(
    downloadItems('a.txt', 'b.txt'),
    { kind: 'handle', handle: folderHandle(new Map([['a.txt', 'file']])) },
  )
  check('the handle probe asks the folder itself',
    calls.fetches.length === 0 && calls.dialogs.length === 1, JSON.stringify({ fetches: calls.fetches.length, dialogs: calls.dialogs.length }))
  check('a directory with that name counts as taken', calls.dialogs[0]?.names?.length === 1)
  check('overwrite on a handle keeps every item',
    resolved.items.length === 2 && resolved.onConflict === 'overwrite', JSON.stringify(resolved))
}

{
  const { api, calls } = scenario({ answer: 'skip' })
  const resolved = await api.resolveDownloadConflicts(
    downloadItems('a.txt', 'b.txt'),
    { kind: 'handle', handle: folderHandle(new Map([['a.txt', 'dir']])) },
  )
  check('skip keeps the names that are free and notes the dropped one',
    JSON.stringify(resolved.items.map(item => item.suggestedName)) === JSON.stringify(['b.txt']) &&
      resolved.note === 'transfer.conflictSkippedNote:{"count":1}',
    JSON.stringify(resolved))
  check('...and the dialog was told about the directory collision',
    JSON.stringify(calls.dialogs[0]?.names) === JSON.stringify(['a.txt']), JSON.stringify(calls.dialogs))
}

{
  const { api } = scenario({ answer: 'skip' })
  const resolved = await api.resolveDownloadConflicts(
    downloadItems('a.txt'),
    { kind: 'handle', handle: folderHandle(new Map([['a.txt', 'file']])) },
  )
  check('skipping a whole download batch is its own outcome, not a cancellation',
    resolved.cancelled === true && resolved.skippedAll === true && resolved.items.length === 0,
    JSON.stringify(resolved))
}

{
  const { api } = scenario({ answer: 'rename' })
  const resolved = await api.resolveDownloadConflicts(
    downloadItems('a.txt', 'b.txt'),
    { kind: 'handle', handle: folderHandle(new Map([['a.txt', 'file'], ['a.1.txt', 'file']])) },
  )
  check('rename on a handle rewrites the colliding name before queueing',
    JSON.stringify(resolved.items.map(item => item.suggestedName)) === JSON.stringify(['a.2.txt', 'b.txt']) &&
      resolved.onConflict === undefined &&
      resolved.note === 'transfer.conflictRenamedNote:{"count":1}',
    JSON.stringify(resolved))
}

{
  const { api } = scenario({ answer: 'rename' })
  const resolved = await api.resolveDownloadConflicts(
    downloadItems('README', '.gitignore'),
    { kind: 'handle', handle: folderHandle(new Map([['README', 'file'], ['.gitignore', 'file']])) },
  )
  check('the free name keeps the kind of file it was',
    JSON.stringify(resolved.items.map(item => item.suggestedName)) === JSON.stringify(['README.1', '.gitignore.1']),
    JSON.stringify(resolved.items.map(item => item.suggestedName)))
}

console.log('\n[download answers: a host-chosen path]')
{
  const { api, calls } = scenario({ probe: { ok: true, existing: ['a.txt'] }, answer: 'rename' })
  const resolved = await api.resolveDownloadConflicts(
    downloadItems('a.txt'),
    { kind: 'path', path: 'F:\\dest' },
  )
  check('the path probe asks the route that will do the writing',
    calls.fetches.length === 1 && calls.fetches[0]?.body?.direction === 'download' &&
      calls.fetches[0]?.body?.dir === 'F:\\dest' && calls.fetches[0]?.body?.sessionId === 'session-1',
    JSON.stringify(calls.fetches[0]))
  check('rename on a path is the server\'s to pick, so the item travels unchanged',
    resolved.items[0]?.suggestedName === 'a.txt' && resolved.onConflict === 'rename' &&
      resolved.items.length === 1,
    JSON.stringify(resolved))
}

if (failures.length > 0) {
  console.log('\nfailures:')
  for (const failure of failures) console.log(`  - ${failure}`)
}
console.log(`\n=== ${passes.length} passed, ${failures.length} failed ===`)
process.exit(failures.length === 0 ? 0 : 1)
