import {
  notifyUser,
} from './composer-bridge.js'
import {
  enqueueDownloadJob,
  enqueueUploads,
  oversizeTransferText,
  uploadEntryOf,
} from './queue.js'
import {
  setTreeSelection,
} from './tree-selection.js'
import {
  savedViewPreferences,
} from './preview.js'
import {
  translate,
} from './apply.js'
import {
  API,
  DELETE_COUNT_LIMIT,
  countDeleteContents,
  createOperationController,
  dropFolderNames,
  entryNameOf,
  fetchJson,
  isNetworkFailure,
  joinRemoteDir,
  normalizeRoot,
  pickFileTarget,
  pickLocalFiles,
  refreshFilesPanel,
  relativeDirOf,
  remoteDirOf,
  remoteTargetOf,
  renameAnchorOf,
  toastError,
  treeContainerOf,
  treeSelectableRows,
  unpinnedOf,
} from './bindings.js'

export {
  copyRowPath,
  describeNetworkError,
  downloadTreeRow,
  openRowActionDialog,
  queueTreeUploads,
  requestRowDelete,
  requestRowNewFile,
  requestRowNewFolder,
  requestRowMove,
  requestRowRename,
  resolveDownloadConflicts,
  transferPolicyOf,
  uploadTreeRow,
}

// =========================================================================
// Transfers from DSH's own file tree
// =========================================================================
//
// Give DSH's own Files-panel rows the same upload/download actions as the
// remote panel, so remote files always have a way in and out.

async function copyRowPath (absPath) {
  if (navigator.clipboard?.writeText === undefined) {
    notifyUser(toastError(translate('rowmenu.copyUnavailable'), 'navigator.clipboard.writeText is unavailable', 'SSHWSP-E-CLIPBOARD'))
    return false
  }
  try {
    await navigator.clipboard.writeText(absPath)
    notifyUser(translate('rowmenu.copied'), 'ok')
    return true
  } catch (err) {
    notifyUser(toastError(translate('rowmenu.copyUnavailable'), err, 'SSHWSP-E-CLIPBOARD'))
    return false
  }
}

/**
 * Mount a row's directory as a workspace via the same route as the browser
 * dialog. `register: true` keeps the user's explicit mount across restarts.
 */
async function mountRowAsRoot (alias, remotePath) {
  const needTrust = (failure) => {
    const unpinned = unpinnedOf(failure)
    if (unpinned == null) return false
    const presented = unpinned.presented
    const detail = presented == null ? '' : `${presented.keyType ?? ''} ${presented.fingerprint ?? ''}`.trim()
    notifyUser(toastError(
      translate('rowmenu.mountNeedTrust', { alias }),
      detail,
      'SSHWSP-E-MOUNT',
      () => mountRowAsRoot(alias, remotePath),
    ))
    return true
  }
  try {
    const result = await fetchJson(API.mount, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ alias, remotePath, register: true }),
    })
    if (result?.ok === true) {
      notifyUser(translate('rowmenu.mountOk', { path: result.workspacePath ?? remotePath }), 'ok')
      return true
    }
    if (!needTrust(result)) {
      notifyUser(toastError(translate('rowmenu.mountFail'), result?.error ?? 'unknown', 'SSHWSP-E-MOUNT'))
    }
    return false
  } catch (err) {
    if (!needTrust(err)) {
      notifyUser(toastError(translate('rowmenu.mountFail'), err, 'SSHWSP-E-MOUNT'))
    }
    return false
  }
}
async function downloadTreeRow (absPath, isDir = false) {
  const parts = remoteTargetOf(absPath)
  if (parts === null) {
    notifyUser(toastError(translate('transfer.notRemote'), absPath, 'SSHWSP-E-TRANSFER-TARGET'))
    return
  }
  const name = parts.remotePath.replace(/\/+$/u, '').split('/').pop() ?? ''
  const label = name === '' ? parts.remotePath : name
  // A folder becomes a .zip (the route's default), not a .tar: the tar was
  // a correct archive that Windows cannot open without extra software.
  const suggested = isDir ? `${label}.zip` : label
  // FIRST await, so activation is still intact — see `pickFileTarget`.
  const target = await pickFileTarget(suggested)
  if (target.kind === 'canceled') return
  enqueueDownloadJob({
    alias: parts.alias,
    remotePath: parts.remotePath,
    suggestedName: suggested,
    isDir,
    target,
  })
}

// ---- the ask policy's decisions (probe, dialog, and the queue intake)
// tests/transfer/transfer-conflict-smoke.mjs lifts this DOM-free region with its
// probes and dialog injected.
/**
 * Stored policy: `ask` probes and prompts, `overwrite` copies silently.
 * Read from cached preferences because upload runs after any /status reply.
 */
function transferPolicyOf () {
  return savedViewPreferences.transferPolicy === 'overwrite' ? 'overwrite' : 'ask'
}

/** Mirrors the server's probe cap; a batch beyond it is not probed. */
const TRANSFER_PROBE_NAME_CAP = 500

/**
 * Ask which names exist in a remote directory; null on probe failure so
 * the transfer proceeds without a dialog rather than being blocked.
 */
async function probeRemoteTakenNames (alias, dir, names) {
  try {
    const parsed = await fetchJson(API.transferProbe, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ direction: 'upload', alias, dir, names }),
    })
    if (parsed?.ok !== true || !Array.isArray(parsed?.existing)) return null
    return parsed.existing.filter(name => typeof name === 'string')
  } catch {
    return null
  }
}

/** Probe taken names in a host-chosen local directory path; null on failure. */
async function probeLocalTakenNames (dir, names, sessionId) {
  try {
    const parsed = await fetchJson(API.transferProbe, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ direction: 'download', dir, names, ...(sessionId ? { sessionId } : {}) }),
    })
    if (parsed?.ok !== true || !Array.isArray(parsed?.existing)) return null
    return parsed.existing.filter(name => typeof name === 'string')
  } catch {
    return null
  }
}

/**
 * Which names a handle already holds. `getFileHandle` without `create` only
 * reads; NotFound means free, TypeMismatch counts as taken, and any other
 * refusal returns null so the download falls back to proceeding unchecked.
 */
async function probeHandleTakenNames (folder, names) {
  const taken = []
  for (const name of names) {
    try {
      await folder.getFileHandle(name)
      taken.push(name)
    } catch (err) {
      if (err?.name === 'NotFoundError') continue
      if (err?.name === 'TypeMismatchError') {
        // A DIRECTORY with that name: the copy would land inside it or
        // fail, so it counts as taken either way.
        taken.push(name)
        continue
      }
      return null
    }
  }
  return taken
}

/**
 * First free `name.N` before the extension so the file keeps its type;
 * bounded because an unbounded loop could hang the batch.
 */
async function firstFreeHandleName (folder, name) {
  const dot = name.lastIndexOf('.')
  for (let n = 1; n <= 1000; n += 1) {
    const candidate = dot > 0 ? `${name.slice(0, dot)}.${n}${name.slice(dot)}` : `${name}.${n}`
    try {
      await folder.getFileHandle(candidate)
    } catch {
      return candidate
    }
  }
  return `${name}.${Date.now().toString(36)}`
}

/**
 * Turn the rename dialog's fields into per-file destination names. An
 * empty/untouched field keeps `onConflict: 'rename'` (the engine picks
 * name.1, name.2… at publication). A typed name must be one legal segment,
 * not repeat another typed or batch file name, and not already exist; a
 * failed probe still lets the item through with the rename policy as guard.
 *
 * @returns {Promise<{renameTo?: Map<string, string>, error?: string}>}
 */
async function resolveUploadRenamePlan (alias, dir, conflicting, inputs, batchNames = conflicting) {
  const renameTo = new Map()
  const used = new Set()
  const batch = new Set(batchNames.map(name => String(name).trim()))
  for (let index = 0; index < conflicting.length; index += 1) {
    const original = conflicting[index]
    const typed = Array.isArray(inputs) ? inputs[index] : undefined
    const name = typeof typed === 'string' ? typed.trim() : ''
    // Empty or unchanged: the outside rename rule handles this file.
    if (name === '' || name === original) continue
    const refusal = localNameRefusal(name)
    if (refusal !== undefined) {
      return { error: translate('transfer.conflictRenameInvalid', { name, reason: refusal }), name }
    }
    if (used.has(name) || batch.has(name)) {
      return { error: translate('transfer.conflictRenameClash', { name }), name }
    }
    used.add(name)
    renameTo.set(original, name)
  }
  if (renameTo.size > 0) {
    const taken = await probeRemoteTakenNames(alias, dir, [...renameTo.values()])
    if (Array.isArray(taken) && taken.length > 0) {
      return { error: translate('transfer.conflictRenameExists', { name: taken[0] }), name: taken[0] }
    }
  }
  return { renameTo }
}

/**
 * Resolve the upload conflict policy: return `onConflict`, names to skip,
 * or cancelled. An unanswered probe leaves the batch unchanged. A rename
 * answer asks for per-file names first; untouched fields fall back to the
 * engine's own rename rule.
 *
 * @returns {Promise<{cancelled?: true, onConflict?: string, skipNames?: Set<string>, renameTo?: Map<string, string>}>}
 */
async function decideUploadOnConflict (alias, dir, files) {
  if (transferPolicyOf() !== 'ask') return {}
  const entries = (Array.isArray(files) ? files : []).map(uploadEntryOf)
  if (entries.length === 0 || entries.length > TRANSFER_PROBE_NAME_CAP) return {}
  const conflicting = []
  for (const group of uploadProbeGroups(dir, entries)) {
    const taken = await probeRemoteTakenNames(alias, group.dir, group.names)
    if (taken === null) return {}
    const takenSet = new Set(taken)
    for (let index = 0; index < group.entries.length; index += 1) {
      if (takenSet.has(group.names[index])) conflicting.push(group.entries[index])
    }
  }
  if (conflicting.length === 0) return {}
  const names = conflicting.map(entry => entry.relPath)
  const action = await openTransferConflictDialog({ direction: 'upload', names })
  if (action === null) return { cancelled: true }
  if (action === 'skip') return { skipNames: new Set(names) }
  if (action === 'rename') {
    const renameTo = await openTransferRenameDialog({
      alias,
      dir,
      names,
      batchNames: entries.map(entry => entry.relPath),
    })
    if (renameTo === null) return { cancelled: true }
    return renameTo instanceof Map && renameTo.size > 0
      ? { onConflict: 'rename', renameTo }
      : { onConflict: 'rename' }
  }
  return { onConflict: action }
}

/**
 * Group upload entries by the directory each lands in, so every probe asks the
 * folder it will actually write to (a dropped tree spans several folders).
 */
function uploadProbeGroups (dir, entries) {
  const groups = new Map()
  for (const entry of entries) {
    const destDir = joinRemoteDir(dir, relativeDirOf(entry.relPath))
    const name = typeof entry.file?.name === 'string' && entry.file.name !== ''
      ? entry.file.name
      : entry.relPath.split('/').pop()
    const group = groups.get(destDir)
    if (group === undefined) groups.set(destDir, { dir: destDir, names: [name], entries: [entry] })
    else {
      group.names.push(name)
      group.entries.push(entry)
    }
  }
  return [...groups.values()]
}

/**
 * Resolve the download conflict policy. Handles probe and rename on the
 * client; paths probe and let the server rename at publication. `skippedAll`
 * stays distinct from `cancelled` so their toasts do not blur intent.
 *
 * @param {Array<object>} items - download batch.
 * @param {{kind: 'handle'|'path'|'canceled'|'unsupported', handle?: object, path?: string}} folder - destination.
 * @returns {Promise<{cancelled?: true, skippedAll?: true, items: Array<object>, onConflict?: string, note?: string}>}
 */
async function resolveDownloadConflicts (items, folder) {
  if (transferPolicyOf() !== 'ask') return { items }
  const names = items.map(item => item.suggestedName)
  if (names.length === 0 || names.length > TRANSFER_PROBE_NAME_CAP) return { items }
  let taken = null
  if (folder?.kind === 'handle') taken = await probeHandleTakenNames(folder.handle, names)
  else if (folder?.kind === 'path') taken = await probeLocalTakenNames(folder.path, names, items[0]?.sessionId)
  if (taken === null) return { items }
  const takenSet = new Set(taken)
  const conflicting = items.filter(item => takenSet.has(item.suggestedName))
  if (conflicting.length === 0) return { items }
  const action = await openTransferConflictDialog({ direction: 'download', names: conflicting.map(item => item.suggestedName) })
  if (action === null) return { cancelled: true, items: [] }
  if (action === 'overwrite') return { items, onConflict: 'overwrite' }
  if (action === 'skip') {
    const kept = items.filter(item => !takenSet.has(item.suggestedName))
    if (kept.length === 0) return { cancelled: true, skippedAll: true, items: [] }
    return { items: kept, note: translate('transfer.conflictSkippedNote', { count: items.length - kept.length }) }
  }
  if (folder?.kind === 'handle') {
    // Rename on the handle path is settled HERE, name by name, because
    // the queue's write step only knows the filename it was handed.
    const out = []
    for (const item of items) {
      if (!takenSet.has(item.suggestedName)) { out.push(item); continue }
      out.push({ ...item, suggestedName: await firstFreeHandleName(folder.handle, item.suggestedName) })
    }
    return { items: out, note: translate('transfer.conflictRenamedNote', { count: conflicting.length }) }
  }
  return { items, onConflict: 'rename' }
}

/**
 * Create one remote directory below `base`; true when it exists afterwards.
 * 409 means another writer (or an earlier file upload) already made it, which
 * is the desired state; any other refusal is reported by the caller.
 */
async function mkdirRemoteDir (alias, base, relDir, target) {
  const extra = target ?? {}
  const cut = relDir.lastIndexOf('/')
  const parentRel = cut < 0 ? '' : relDir.slice(0, cut)
  const name = cut < 0 ? relDir : relDir.slice(cut + 1)
  const parent = joinRemoteDir(base, parentRel)
  const body = {
    path: `ssh://${alias}${parent}`,
    name,
    ...(typeof extra.root === 'string' && extra.root !== '' ? { root: extra.root } : {}),
    ...(typeof extra.sessionId === 'string' && extra.sessionId !== '' ? { sessionId: extra.sessionId } : {}),
  }
  try {
    const response = await fetch(API.mkdir, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return response.ok === true || response.status === 409
  } catch {
    return false
  }
}

/**
 * Create each dropped empty directory (and any missing ancestor) once, shallow
 * first: the mkdir route creates one level under an existing parent.
 */
async function ensureDroppedDirs (alias, dir, dirs, target) {
  const failed = []
  const attempted = new Set()
  for (const relDir of dirs) {
    const segments = String(relDir).split('/').filter(segment => segment !== '')
    for (let depth = 1; depth <= segments.length; depth += 1) {
      const rel = segments.slice(0, depth).join('/')
      if (attempted.has(rel)) continue
      attempted.add(rel)
      if (!await mkdirRemoteDir(alias, dir, rel, target)) failed.push(rel)
    }
  }
  return failed
}

/** Normalize the folder half of a tree upload (or the legacy skipped-name array). */
function droppedTreeFolders (folders) {
  if (Array.isArray(folders)) return { dirs: [], skipped: folders, expanded: 0 }
  const value = folders !== null && typeof folders === 'object' ? folders : {}
  return {
    dirs: Array.isArray(value.dirs) ? value.dirs : [],
    skipped: Array.isArray(value.skipped) ? value.skipped : [],
    expanded: Number.isInteger(value.expanded) && value.expanded > 0 ? value.expanded : 0,
  }
}

/**
 * One opening note for a dropped tree: expanded folders, unreadable entries,
 * mkdir failures, skipped collisions, then the collision policy in force.
 */
function treeUploadNote (tree, conflictNote, mkdirFailed, withPolicy) {
  const parts = []
  if (tree.expanded > 0) parts.push(translate('osdrop.folders', { n: tree.expanded }))
  if (tree.skipped.length > 0) {
    parts.push(translate('osdrop.foldersSkipped', {
      names: dropFolderNames(tree.skipped),
      reason: translate('osdrop.unreadable'),
    }))
  }
  if (mkdirFailed.length > 0) parts.push(translate('osdrop.mkdirFailed', { names: dropFolderNames(mkdirFailed) }))
  if (conflictNote !== '') parts.push(conflictNote)
  // The collision policy is a statement about files that travel; a folder
  // drop that creates only empty directories has no name to collide.
  if (withPolicy && tree.expanded > 0) parts.push(translate(transferPolicyOf() === 'overwrite' ? 'queue.overwrite' : 'queue.ask'))
  return parts.join(' · ')
}

/**
 * Queue local files for paths without an inline error surface (row picker,
 * OS drop), so both split, queue, and report oversize refusals identically.
 * A dropped tree arrives as `{ file, relPath }` entries plus the folders half
 * `{ dirs, skipped, expanded }`; `target` carries the root/session the mkdir
 * route needs to prove ownership.
 */
async function queueTreeUploads (alias, dir, files, folders, target) {
  const tree = droppedTreeFolders(folders)
  const entries = (Array.isArray(files) ? files : []).map(uploadEntryOf)
  // The policy gate runs before anything is queued: its answers are about
  // WHICH files travel, not about how the queue treats the ones that do.
  const decision = await decideUploadOnConflict(alias, dir, entries)
  if (decision.cancelled === true) {
    notifyUser(translate('transfer.conflictCanceled'), 'muted')
    return { accepted: [], rejected: [] }
  }
  let accepted = entries
  let conflictNote = ''
  if (decision.skipNames instanceof Set && decision.skipNames.size > 0) {
    accepted = entries.filter(entry => !decision.skipNames.has(entry.relPath))
    if (accepted.length === 0) {
      notifyUser(translate('transfer.conflictSkippedAll', { count: entries.length }), 'muted')
      return { accepted: [], rejected: [] }
    }
    conflictNote = translate('transfer.conflictSkippedNote', { count: entries.length - accepted.length })
  }
  const mkdirFailed = await ensureDroppedDirs(alias, dir, tree.dirs, target)
  const note = treeUploadNote(tree, conflictNote, mkdirFailed, accepted.length > 0)
  if (accepted.length === 0) {
    // Nothing will be queued, so the note is the whole outcome and must not be
    // lost on a batch toast that never opens.
    if (mkdirFailed.length > 0) {
      notifyUser(toastError(
        translate('osdrop.mkdirFailed', { names: dropFolderNames(mkdirFailed) }),
        mkdirFailed,
        'SSHWSP-E-OSDROP-MKDIR',
      ))
    } else if (note !== '') {
      notifyUser(note, 'ok')
    }
    return { accepted: [], rejected: [] }
  }
  const split = enqueueUploads(alias, dir, accepted, note, decision.onConflict, decision.renameTo)
  if (split.rejected.length > 0) {
    notifyUser(toastError(oversizeTransferText(split.rejected), split.rejected, 'SSHWSP-E-TRANSFER-SIZE'))
  }
  return split
}
// ---- the ask policy's decisions end
function uploadTreeRow (absPath, isDir) {
  const parts = remoteTargetOf(absPath)
  if (parts === null) {
    notifyUser(toastError(translate('transfer.notRemote'), absPath, 'SSHWSP-E-TRANSFER-TARGET'))
    return
  }
  const dir = isDir ? parts.remotePath : remoteDirOf(parts.remotePath)
  pickLocalFiles((files) => {
    void queueTreeUploads(parts.alias, dir, files)
  })
}

/**
 * Describe a thrown `fetch` failure. Fetch rejects only for transport
 * errors; HTTP refusals arrive as Responses, so loose message matching
 * covers engine differences.
 *
 * @returns {string} network wording or the original message.
 */
function describeNetworkError (err, startedAt) {
  const message = err instanceof Error ? err.message : String(err)
  if (!isNetworkFailure(err)) return message
  const elapsed = Math.max(0, Date.now() - startedAt)
  const seconds = elapsed < 10_000 ? (elapsed / 1000).toFixed(1) : String(Math.round(elapsed / 1000))
  const sentence = translate(elapsed < 1500 ? 'transfer.networkFailFast' : 'transfer.networkFail', { seconds })
  // Appended here rather than by each caller: the fact belongs to the
  // request, and two call sites spelling it separately is exactly how the
  // panel and the toast drifted apart before.
  return err?.retried === true ? `${sentence}${translate('transfer.retried')}` : sentence
}

/**
 * Client-side name rules. The server re-validates with the authoritative
 * module; this copy answers pre-flight dialog feedback before a round-trip.
 */
function localNameRefusal (name) {
  if (typeof name !== 'string' || name === '') return translate('rowmenu.renameEmpty')
  if (name.trim() === '') return translate('rowmenu.renameEmpty')
  if (name === '.' || name === '..') return translate('rowmenu.renameInvalid')
  if (name.includes('/') || name.includes('\\')) return translate('rowmenu.renameSeparator')
  return undefined
}

/** The same one-segment rule, worded for the create prompts. */
function entryNameRefusal (name) {
  if (typeof name !== 'string' || name === '') return translate('rowmenu.createEmpty')
  if (name.trim() === '') return translate('rowmenu.createEmpty')
  if (name === '.' || name === '..') return translate('rowmenu.createInvalid')
  if (name.includes('/') || name.includes('\\')) return translate('rowmenu.createSeparator')
  return undefined
}

/**
 * The session's mutation mode, for disabling the two destructive actions
 * before the user clicks them. A failed lookup answers null: the server
 * still refuses at the boundary, so an unknown mode is not an escalation.
 *
 * @returns {Promise<string|null>} `read-only`, another mode, or null.
 */
let rowActionNode = null
let rowActionCleanup = null
let rowActionOperations = null

function closeRowAction () {
  rowActionOperations?.cancel()
  if (rowActionCleanup !== null) {
    try { rowActionCleanup() } catch { /* already detached */ }
    rowActionCleanup = null
  }
  if (rowActionNode !== null) {
    rowActionNode.remove()
    rowActionNode = null
  }
}

/** The one lightweight overlay both destructive row actions use. */
function openRowActionDialog (options) {
  closeRowAction()
  if (rowActionOperations === null) rowActionOperations = createOperationController()
  const operation = rowActionOperations.begin()
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const backdrop = document.createElement('div')
  backdrop.className = 'sshwsp-backdrop'
  backdrop.setAttribute('data-sshwsp-row-action', '1')
  const dialog = document.createElement('div')
  dialog.className = 'sshwsp-dialog sshwsp-dialog-narrow'
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')
  const titleId = 'sshwsp-row-action-title'
  dialog.setAttribute('aria-labelledby', titleId)
  // Same head as the component dialogs: a title and a close button. The row
  // verb dialog is built imperatively because the row menu owns it, but it is
  // still a dialog of this family — a plain title bar left it with one exit
  // (the footer's cancel) while every React dialog has two.
  const head = document.createElement('div')
  head.className = 'sshwsp-dlg-head'
  const title = document.createElement('h2')
  title.id = titleId
  title.textContent = options.title
  const closeButton = document.createElement('button')
  closeButton.type = 'button'
  closeButton.className = 'sshwsp-icon-btn'
  closeButton.setAttribute('aria-label', translate('dialog.close'))
  const closeGlyph = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  closeGlyph.setAttribute('width', '14')
  closeGlyph.setAttribute('height', '14')
  closeGlyph.setAttribute('viewBox', '0 0 24 24')
  closeGlyph.setAttribute('fill', 'none')
  closeGlyph.setAttribute('stroke', 'currentColor')
  closeGlyph.setAttribute('stroke-width', '2')
  closeGlyph.setAttribute('stroke-linecap', 'round')
  closeGlyph.setAttribute('aria-hidden', 'true')
  const closePath = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  closePath.setAttribute('d', 'M6 6l12 12M18 6L6 18')
  closeGlyph.append(closePath)
  closeButton.append(closeGlyph)
  head.append(title, closeButton)
  const body = document.createElement('div')
  body.className = 'sshwsp-form'
  const error = document.createElement('div')
  error.className = 'sshwsp-error'
  error.setAttribute('role', 'alert')
  error.hidden = true
  const footer = document.createElement('div')
  footer.className = 'sshwsp-dialog-footer'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'sshwsp-btn'
  cancel.textContent = translate('editor.cancel')
  const submit = document.createElement('button')
  submit.type = 'button'
  submit.className = 'sshwsp-btn sshwsp-btn-primary'
  submit.textContent = options.submitLabel
  footer.append(cancel, submit)
  body.appendChild(options.buildBody())
  body.appendChild(error)
  dialog.append(head, body, footer)
  backdrop.appendChild(dialog)
  document.body.appendChild(backdrop)
  rowActionNode = backdrop
  const isCurrent = () => operation.isCurrent() && rowActionNode === backdrop

  const showError = (text) => {
    if (!isCurrent()) return
    error.textContent = text
    error.hidden = text === ''
  }
  const setBusy = (busy) => {
    submit.disabled = busy
    cancel.disabled = busy
    if (busy) submit.textContent = options.busyLabel ?? options.submitLabel
    else submit.textContent = options.submitLabel
  }
  const close = () => {
    if (!isCurrent()) return
    closeRowAction()
    opener?.focus?.()
  }
  const run = async () => {
    showError('')
    setBusy(true)
    try {
      const failure = await options.onSubmit(operation.signal)
      if (!isCurrent()) return
      if (failure !== undefined && failure !== null && failure !== '') {
        showError(failure)
        return
      }
      close()
    } catch (err) {
      showError(err instanceof Error ? err.message : String(err))
    } finally {
      if (isCurrent()) {
        setBusy(false)
        operation.end()
      }
    }
  }
  closeButton.addEventListener('click', close)
  cancel.addEventListener('click', close)
  submit.addEventListener('click', () => { void run() })
  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) close()
  })
  const onKey = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    if (event.key === 'Tab') {
      // A two-button dialog: keep Tab inside it, wrapping at the ends.
      const items = [cancel, submit].filter(button => !button.disabled)
      if (items.length === 0) return
      const at = items.indexOf(document.activeElement)
      event.preventDefault()
      const next = event.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at + 1 >= items.length ? 0 : at + 1)
      items[next].focus()
    }
  }
  document.addEventListener('keydown', onKey, true)
  rowActionCleanup = () => document.removeEventListener('keydown', onKey, true)
  const focusable = options.focusNode ?? cancel
  focusable.focus?.()
  const setTitle = (text) => { title.textContent = text }
  return { showError, setBusy, setTitle, close, dialog }
}

/**
 * Imperative conflict dialog for the queue's ask policy; shares the
 * row-action slot so dialogs cannot stack. Cancel gets initial focus
 * because every other choice mutates existing files.
 *
 * @param {{direction: 'upload'|'download', names: string[]}} request
 * @returns {Promise<'overwrite'|'skip'|'rename'|null>}
 */
function openTransferConflictDialog (request) {
  return new Promise((resolve) => {
    closeRowAction()
    if (rowActionOperations === null) rowActionOperations = createOperationController()
    const operation = rowActionOperations.begin()
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const backdrop = document.createElement('div')
    backdrop.className = 'sshwsp-backdrop'
    backdrop.setAttribute('data-sshwsp-row-action', '1')
    const dialog = document.createElement('div')
    dialog.className = 'sshwsp-dialog sshwsp-dialog-narrow'
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    const titleId = 'sshwsp-conflict-title'
    dialog.setAttribute('aria-labelledby', titleId)
    const head = document.createElement('div')
    head.className = 'sshwsp-dlg-head'
    const title = document.createElement('h2')
    title.id = titleId
    title.textContent = translate('transfer.conflictTitle', { count: request.names.length })
    const closeButton = document.createElement('button')
    closeButton.type = 'button'
    closeButton.className = 'sshwsp-icon-btn'
    closeButton.setAttribute('aria-label', translate('dialog.close'))
    const closeGlyph = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    closeGlyph.setAttribute('width', '14')
    closeGlyph.setAttribute('height', '14')
    closeGlyph.setAttribute('viewBox', '0 0 24 24')
    closeGlyph.setAttribute('fill', 'none')
    closeGlyph.setAttribute('stroke', 'currentColor')
    closeGlyph.setAttribute('stroke-width', '2')
    closeGlyph.setAttribute('stroke-linecap', 'round')
    closeGlyph.setAttribute('aria-hidden', 'true')
    const closePath = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    closePath.setAttribute('d', 'M6 6l12 12M18 6L6 18')
    closeGlyph.append(closePath)
    closeButton.append(closeGlyph)
    head.append(title, closeButton)
    const body = document.createElement('div')
    body.className = 'sshwsp-form'
    const lead = document.createElement('div')
    lead.className = 'sshwsp-field-label'
    lead.textContent = translate('transfer.conflictBody')
    const names = document.createElement('div')
    names.className = 'sshwsp-field-hint'
    // Same listing shape as the batch-download dialog: five names and a
    // count, because the answer is a policy for the whole batch, not a
    // per-file decision.
    const shown = request.names.slice(0, 5).join('、')
    const more = request.names.length > 5 ? ' ' + translate('rowmenu.deleteMore', { count: request.names.length - 5 }) : ''
    names.textContent = shown + more
    const hint = document.createElement('div')
    hint.className = 'sshwsp-field-hint'
    hint.textContent = translate('transfer.conflictRenameHint')
    body.append(lead, names, hint)
    const footer = document.createElement('div')
    footer.className = 'sshwsp-dialog-footer'
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'sshwsp-btn'
    cancel.textContent = translate('editor.cancel')
    const answer = (action) => {
      if (!operation.isCurrent()) return
      closeRowAction()
      opener?.focus?.()
      resolve(action)
    }
    const buttons = [['overwrite', 'sshwsp-btn sshwsp-btn-primary'], ['skip', 'sshwsp-btn'], ['rename', 'sshwsp-btn']]
      .map(([action, className]) => {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = className
        button.textContent = translate(`transfer.conflict${action === 'overwrite' ? 'Overwrite' : action === 'skip' ? 'Skip' : 'Rename'}`)
        button.addEventListener('click', () => answer(action))
        return button
      })
    footer.append(cancel, ...buttons)
    dialog.append(head, body, footer)
    backdrop.appendChild(dialog)
    document.body.appendChild(backdrop)
    rowActionNode = backdrop
    closeButton.addEventListener('click', () => answer(null))
    cancel.addEventListener('click', () => answer(null))
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) answer(null)
    })
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        answer(null)
        return
      }
      if (event.key === 'Tab') {
        const items = [cancel, ...buttons]
        const at = items.indexOf(document.activeElement)
        event.preventDefault()
        const next = event.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at + 1 >= items.length ? 0 : at + 1)
        items[next].focus()
      }
    }
    document.addEventListener('keydown', onKey, true)
    rowActionCleanup = () => document.removeEventListener('keydown', onKey, true)
    cancel.focus()
  })
}

/**
 * Per-file rename dialog for the upload conflict's Rename answer. Every
 * colliding file starts with its own name; a field edited asks for that
 * name, while empty/unchanged fields keep the engine's name.1 rule. Enter
 * walks to the next field and submits on the last. Cancel, Esc and the
 * backdrop abort the batch.
 *
 * @param {{alias: string, dir: string, names: string[], batchNames?: string[]}} request
 * @returns {Promise<Map<string, string>|null>} custom names by original name, or null when cancelled.
 */
function openTransferRenameDialog (request) {
  return new Promise((resolve) => {
    closeRowAction()
    if (rowActionOperations === null) rowActionOperations = createOperationController()
    const operation = rowActionOperations.begin()
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const backdrop = document.createElement('div')
    backdrop.className = 'sshwsp-backdrop'
    backdrop.setAttribute('data-sshwsp-row-action', '1')
    const dialog = document.createElement('div')
    dialog.className = 'sshwsp-dialog sshwsp-dialog-narrow'
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    const titleId = 'sshwsp-upload-rename-title'
    dialog.setAttribute('aria-labelledby', titleId)
    const head = document.createElement('div')
    head.className = 'sshwsp-dlg-head'
    const title = document.createElement('h2')
    title.id = titleId
    title.textContent = translate('transfer.renameTitle')
    const closeButton = document.createElement('button')
    closeButton.type = 'button'
    closeButton.className = 'sshwsp-icon-btn'
    closeButton.setAttribute('aria-label', translate('dialog.close'))
    const closeGlyph = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    closeGlyph.setAttribute('width', '14')
    closeGlyph.setAttribute('height', '14')
    closeGlyph.setAttribute('viewBox', '0 0 24 24')
    closeGlyph.setAttribute('fill', 'none')
    closeGlyph.setAttribute('stroke', 'currentColor')
    closeGlyph.setAttribute('stroke-width', '2')
    closeGlyph.setAttribute('stroke-linecap', 'round')
    closeGlyph.setAttribute('aria-hidden', 'true')
    const closePath = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    closePath.setAttribute('d', 'M6 6l12 12M18 6L6 18')
    closeGlyph.append(closePath)
    closeButton.append(closeGlyph)
    head.append(title, closeButton)
    const body = document.createElement('div')
    body.className = 'sshwsp-form'
    const lead = document.createElement('div')
    lead.className = 'sshwsp-field-label'
    lead.textContent = translate('transfer.renameBody')
    const list = document.createElement('div')
    list.className = 'sshwsp-rename-list'
    const inputs = request.names.map((original) => {
      const field = document.createElement('label')
      field.className = 'sshwsp-field'
      const label = document.createElement('span')
      label.className = 'sshwsp-field-label'
      label.textContent = translate('transfer.renameOriginal', { name: original })
      const input = document.createElement('input')
      input.className = 'sshwsp-input'
      input.type = 'text'
      input.value = original
      input.spellcheck = false
      input.setAttribute('aria-label', translate('transfer.renameInput', { name: original }))
      input.addEventListener('input', () => { error.hidden = true })
      field.append(label, input)
      list.appendChild(field)
      return input
    })
    const hint = document.createElement('div')
    hint.className = 'sshwsp-field-hint'
    hint.textContent = translate('transfer.renameHint')
    const error = document.createElement('div')
    error.className = 'sshwsp-error'
    error.setAttribute('role', 'alert')
    error.hidden = true
    body.append(lead, list, hint, error)
    const footer = document.createElement('div')
    footer.className = 'sshwsp-dialog-footer'
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'sshwsp-btn'
    cancel.textContent = translate('editor.cancel')
    const confirmButton = document.createElement('button')
    confirmButton.type = 'button'
    confirmButton.className = 'sshwsp-btn sshwsp-btn-primary'
    confirmButton.textContent = translate('transfer.renameConfirm')
    footer.append(cancel, confirmButton)
    dialog.append(head, body, footer)
    backdrop.appendChild(dialog)
    document.body.appendChild(backdrop)
    rowActionNode = backdrop

    // Show at most three rename rows; the rest scroll inside the list.
    // Measure the laid-out rows (offset* ignores the dialog's opening
    // scale animation) so font scaling and the short-viewport padding
    // rules still leave exactly three fields visible.
    const fitRenameList = () => {
      if (list.children.length <= 3) {
        list.style.maxHeight = ''
        return
      }
      const first = list.children[0]
      const third = list.children[2]
      const span = third.offsetTop + third.offsetHeight - first.offsetTop
      if (span > 0) list.style.maxHeight = `${span}px`
    }
    fitRenameList()
    window.addEventListener('resize', fitRenameList)

    let busy = false
    let settled = false
    const finish = (value) => {
      if (settled || !operation.isCurrent()) return
      settled = true
      closeRowAction()
      opener?.focus?.()
      resolve(value)
    }
    const showError = (text) => {
      if (settled) return
      error.textContent = text
      error.hidden = text === ''
    }
    const submit = async () => {
      if (busy || settled) return
      busy = true
      confirmButton.disabled = true
      cancel.disabled = true
      closeButton.disabled = true
      showError('')
      try {
        const plan = await resolveUploadRenamePlan(request.alias, request.dir, request.names, inputs.map(input => input.value), request.batchNames ?? request.names)
        if (settled || !operation.isCurrent()) return
        if (plan.error !== undefined) {
          showError(plan.error)
          // A rejected custom name is the field the user most likely
          // wants to fix; fall back to the first one when no name matches.
          const bad = plan.name === undefined ? undefined : inputs.find(input => input.value.trim() === plan.name)
          ;(bad ?? inputs[0])?.focus?.()
          return
        }
        finish(plan.renameTo)
      } catch (err) {
        showError(err instanceof Error ? err.message : String(err))
      } finally {
        if (!settled && operation.isCurrent()) {
          busy = false
          confirmButton.disabled = false
          cancel.disabled = false
          closeButton.disabled = false
        }
      }
    }
    closeButton.addEventListener('click', () => finish(null))
    cancel.addEventListener('click', () => finish(null))
    confirmButton.addEventListener('click', () => { void submit() })
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) finish(null)
    })
    inputs.forEach((input, index) => {
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || busy) return
        event.preventDefault()
        if (index + 1 < inputs.length) {
          inputs[index + 1].focus()
          inputs[index + 1].select?.()
        } else {
          void submit()
        }
      })
    })
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        finish(null)
        return
      }
      if (event.key === 'Tab') {
        const items = [...inputs, cancel, confirmButton].filter(button => !button.disabled)
        if (items.length === 0) return
        const at = items.indexOf(document.activeElement)
        event.preventDefault()
        const next = event.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at + 1 >= items.length ? 0 : at + 1)
        items[next]?.focus?.()
      }
    }
    document.addEventListener('keydown', onKey, true)
    rowActionCleanup = () => {
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', fitRenameList)
    }
    inputs[0]?.focus?.()
    inputs[0]?.select?.()
  })
}

/**
 * Rename a live row in place; fall back to the modal when the row is gone
 * or the caller has only a path.
 */
function requestRowRename (request) {
  const row = request.row
  if (row instanceof Element && document.contains(row)) {
    if (openInlineRename(row, request)) return
  }
  requestRowRenameDialog(request)
}

/** The parent directory of a local or remote path, without a trailing separator. */
function parentDirectoryOf (path) {
  const value = path.replace(/[\\/]+$/u, '')
  const cut = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'))
  if (cut < 0) return ''
  if (cut === 0) return value[0]
  return value.slice(0, cut)
}

/** Compare directories without a trailing separator; a Windows drive root keeps one. */
function directoryKey (path) {
  const value = path.replace(/[\\/]+$/u, '')
  return /^[A-Za-z]:$/u.test(value) ? `${value}\\` : value
}

/** Whether one path is a strict descendant of another (lexical, for selection cleanup). */
function isDescendantPath (parent, child) {
  const base = parent.replace(/[\\/]+$/u, '')
  const path = child.replace(/[\\/]+$/u, '')
  if (base === '') return false
  return path.length > base.length && (path.startsWith(`${base}/`) || path.startsWith(`${base}\\`))
}

/** Why a move failed, using the move verb for non-collision failures. */
function describeMoveFailure (err) {
  const message = err instanceof Error ? err.message : String(err)
  if (/already exists|EEXIST/u.test(message)) return translate('rowmenu.targetExists')
  return `${translate('rowmenu.moveFail')}: ${message}`
}

/**
 * Move the selected rows into a destination directory, preserving each name.
 * The server re-checks the fence, collision and recursive-move rules per row;
 * rows already in the destination are skipped instead of sent as no-op renames.
 */
async function requestRowMove (request) {
  const items = Array.isArray(request?.items) ? request.items : []
  const toDir = typeof request?.toDir === 'string' ? request.toDir : ''
  if (items.length === 0 || toDir === '') return
  const topLevel = items.filter(item => !items.some(other => other !== item && isDescendantPath(other.path, item.path)))
  const movable = topLevel.filter(item => item.path !== toDir && directoryKey(parentDirectoryOf(item.path)) !== directoryKey(toDir))
  if (movable.length === 0) {
    // Every dragged row is already in the destination (or is the destination
    // itself): say so once instead of looking like a drag that did nothing.
    notifyUser(translate('rowmenu.moveNoop'), 'muted')
    return
  }
  let done = 0
  let firstError = ''
  for (const item of movable) {
    try {
      await fetchJson(API.rename, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          path: item.path,
          newName: entryNameOf(item.path),
          toDir,
          root: request.root ?? undefined,
          sessionId: request.sessionId ?? undefined,
        }),
      })
      done += 1
    } catch (err) {
      if (firstError === '') firstError = describeMoveFailure(err)
    }
  }
  refreshFilesPanel()
  if (done === movable.length) {
    notifyUser(translate('rowmenu.moved', { count: done }), 'ok')
    return
  }
  notifyUser(toastError(translate('rowmenu.movePartial', { done, failed: movable.length - done }), firstError, 'SSHWSP-E-MOVE'))
}

/**
 * What an inline rename edit means, as a pure answer. Empty or unchanged
 * input cancels; an invalid name refuses and keeps the editor open;
 * anything else commits.
 *
 * @param {string} original - the name the row had when the editor opened.
 */
function inlineRenameDecision (original, typed) {
  const name = typeof typed === 'string' ? typed.trim() : ''
  if (name === '' || name === original) return 'cancel'
  return localNameRefusal(name) === undefined ? 'commit' : 'refuse'
}
/** The one live inline editor, if any. */
let inlineRenameNode = null

/** Close the inline editor without committing anything. */
function closeInlineRename () {
  if (inlineRenameNode === null) return
  const node = inlineRenameNode
  inlineRenameNode = null
  node.remove()
}

/**
 * Open the inline rename editor. It portals to `document.body` because
 * React owns the host row and would drop injected children (and nesting an
 * input inside the row's button is invalid); a fixed overlay survives
 * re-renders.
 *
 * @returns {boolean} false means the caller falls back to the modal.
 */
function openInlineRename (row, request) {
  closeInlineRename()
  const original = typeof request.name === 'string' && request.name !== '' ? request.name : entryNameOf(request.path)
  const anchor = renameAnchorOf(row)
  if (typeof anchor?.getBoundingClientRect !== 'function') return false
  const box = anchor.getBoundingClientRect()
  const input = document.createElement('input')
  input.className = 'sshwsp-inline-rename'
  input.type = 'text'
  input.value = original
  input.setAttribute('aria-label', translate('rowmenu.rename'))
  input.spellcheck = false
  input.style.left = `${Math.round(box.left)}px`
  input.style.top = `${Math.round(box.top)}px`
  input.style.width = `${Math.max(80, Math.round(box.width))}px`
  input.style.height = `${Math.max(18, Math.round(box.height))}px`
  document.body.appendChild(input)
  inlineRenameNode = input

  let settled = false
  const settle = () => {
    if (settled) return false
    settled = true
    return true
  }

  /** Commit the typed name: one route call, one refresh, one notice. */
  const commit = async (name) => {
    try {
      await fetchJson(API.rename, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: request.path, newName: name, root: request.root ?? undefined, sessionId: request.sessionId ?? undefined }),
      })
    } catch (err) {
      // The editor is gone by now; the failure is a toast, not a modal.
      // Re-opening the field would be friendlier, but it would also mean
      // the user's next Escape lands somewhere they did not expect.
      notifyUser(toastError(describeRenameFailure(err), err, 'SSHWSP-E-RENAME'))
      return
    }
    refreshFilesPanel()
    notifyUser(translate('rowmenu.renamed'), 'ok')
  }

  const finish = (mode) => {
    if (!settle()) return
    const typed = input.value.trim()
    closeInlineRename()
    if (mode === 'commit') void commit(typed)
  }

  input.addEventListener('keydown', (event) => {
    // The tree's own key handler ignores events inside an input, but
    // stopping here also keeps the dialog-level Escape from closing a
    // panel behind the editor.
    event.stopPropagation()
    if (event.key === 'Enter') {
      event.preventDefault()
      const decision = inlineRenameDecision(original, input.value)
      if (decision === 'refuse') {
        // Stay in the editor: the name is wrong, the user is still typing.
        input.setAttribute('aria-invalid', 'true')
        input.title = localNameRefusal(input.value.trim()) ?? ''
        return
      }
      finish(decision)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      finish('cancel')
    }
  })
  // Blur commits a real change and cancels anything else — the rule
  // Better Sidebar uses, and the one that makes "click elsewhere" safe.
  input.addEventListener('blur', () => {
    const decision = inlineRenameDecision(original, input.value)
    finish(decision === 'commit' ? 'commit' : 'cancel')
  })
  setTimeout(() => { input.focus(); input.select() }, 0)
  return true
}

/**
 * The rename prompt as a modal: one prefilled, selected input.
 */
function requestRowRenameDialog (request) {
  const original = typeof request.name === 'string' && request.name !== '' ? request.name : entryNameOf(request.path)
  const input = document.createElement('input')
  input.className = 'sshwsp-input'
  input.type = 'text'
  input.value = original
  input.setAttribute('aria-label', translate('rowmenu.rename'))
  input.spellcheck = false
  const hint = document.createElement('div')
  hint.className = 'sshwsp-field-hint'
  hint.textContent = translate('rowmenu.renameHint')
  const layer = openRowActionDialog({
    title: translate('rowmenu.renameTitle'),
    submitLabel: translate('rowmenu.rename'),
    busyLabel: translate('rowmenu.renaming'),
    focusNode: input,
    buildBody: () => {
      const stack = document.createElement('div')
      stack.className = 'sshwsp-field'
      stack.append(input, hint)
      return stack
    },
    onSubmit: async () => {
      const name = input.value
      const refusal = localNameRefusal(name)
      if (refusal !== undefined) return refusal
      if (name === original) return undefined
      try {
        await fetchJson(API.rename, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: request.path, newName: name, root: request.root ?? undefined, sessionId: request.sessionId ?? undefined }),
        })
      } catch (err) {
        return describeRenameFailure(err)
      }
      refreshFilesPanel()
      notifyUser(translate('rowmenu.renamed'), 'ok')
      return undefined
    },
  })
  // Blur cancels unless focus moved INTO the dialog's own buttons: clicking
  // "Rename" blurs the input first, and cancelling on that blur would make
  // the submit button impossible to click.
  input.addEventListener('blur', () => {
    setTimeout(() => {
      if (rowActionNode === null) return
      if (rowActionNode.contains(document.activeElement)) return
      layer.close()
    }, 0)
  })
  // Enter submits from the one field.
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      layer.dialog.querySelector('.sshwsp-btn-primary')?.click()
    }
  })
  setTimeout(() => { input.select() }, 0)
}

/**
 * New-folder prompt. Client refusal keeps the field open; the server
 * re-validates at the route boundary.
 */
function requestRowNewFolder (request) {
  const input = document.createElement('input')
  input.className = 'sshwsp-input'
  input.type = 'text'
  input.placeholder = translate('rowmenu.newFolder')
  input.setAttribute('aria-label', translate('rowmenu.newFolder'))
  input.spellcheck = false
  const hint = document.createElement('div')
  hint.className = 'sshwsp-field-hint'
  hint.textContent = translate('rowmenu.newFolderHint')
  const layer = openRowActionDialog({
    title: translate('rowmenu.newFolderTitle'),
    submitLabel: translate('rowmenu.newFolder'),
    busyLabel: translate('rowmenu.creating'),
    focusNode: input,
    buildBody: () => {
      const stack = document.createElement('div')
      stack.className = 'sshwsp-field'
      stack.append(input, hint)
      return stack
    },
    onSubmit: async () => {
      const name = input.value
      const refusal = entryNameRefusal(name)
      if (refusal !== undefined) return refusal
      let data
      try {
        data = await fetchJson(API.mkdir, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: request.path, name, root: request.root ?? undefined, sessionId: request.sessionId ?? undefined }),
        })
      } catch (err) {
        return describeNewFolderFailure(err)
      }
      refreshFilesPanel()
      selectCreatedRow(data?.path, request)
      notifyUser(translate('rowmenu.created'), 'ok')
      return undefined
    },
  })
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      layer.dialog.querySelector('.sshwsp-btn-primary')?.click()
    }
  })
  setTimeout(() => { input.focus() }, 0)
}

/**
 * New-file prompt, deliberately separate from the folder prompt: routes,
 * collision handling, and copy differ; the server re-validates everything.
 */
function requestRowNewFile (request) {
  const input = document.createElement('input')
  input.className = 'sshwsp-input'
  input.type = 'text'
  input.placeholder = translate('rowmenu.newFile')
  input.setAttribute('aria-label', translate('rowmenu.newFile'))
  input.spellcheck = false
  const hint = document.createElement('div')
  hint.className = 'sshwsp-field-hint'
  hint.textContent = translate('rowmenu.newFileHint')
  const layer = openRowActionDialog({
    title: translate('rowmenu.newFileTitle'),
    submitLabel: translate('rowmenu.newFile'),
    busyLabel: translate('rowmenu.creatingFile'),
    focusNode: input,
    buildBody: () => {
      const stack = document.createElement('div')
      stack.className = 'sshwsp-field'
      stack.append(input, hint)
      return stack
    },
    onSubmit: async () => {
      const name = input.value
      const refusal = entryNameRefusal(name)
      if (refusal !== undefined) return refusal
      let data
      try {
        data = await fetchJson(API.createFile, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: request.path, name, root: request.root ?? undefined, sessionId: request.sessionId ?? undefined }),
        })
      } catch (err) {
        return describeNewFileFailure(err)
      }
      refreshFilesPanel()
      selectCreatedRow(data?.path, request)
      notifyUser(translate('rowmenu.fileCreated'), 'ok')
      return undefined
    },
  })
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      layer.dialog.querySelector('.sshwsp-btn-primary')?.click()
    }
  })
  setTimeout(() => { input.focus() }, 0)
}

/**
 * Select and focus a newly created row. The host re-lists asynchronously,
 * so poll a bounded number of frames; if the row never appears, leave
 * selection untouched.
 */
function selectCreatedRow (targetPath, request) {
  const wanted = remoteTargetOf(targetPath)?.remotePath ?? targetPath
  if (typeof wanted !== 'string' || wanted === '') return
  const wantedKey = normalizeRoot(wanted)
  const source = request?.row
  const declared = request?.container
  const container = declared instanceof Element && document.contains(declared)
    ? declared
    : source instanceof Element && document.contains(source) ? treeContainerOf(source) : null
  if (container === null) return
  let tries = 0
  const timer = setInterval(() => {
    tries += 1
    const rows = treeSelectableRows(container)
    const at = rows.findIndex(row => {
      const path = row.getAttribute('data-files-path')
      return path === wanted || path === targetPath || normalizeRoot(path) === wantedKey
    })
    if (at >= 0) {
      clearInterval(timer)
      const path = rows[at].getAttribute('data-files-path')
      setTreeSelection(container, { ids: [path], anchor: at, cursor: at, navigate: null }, rows)
      rows[at].scrollIntoView?.({ block: 'nearest' })
      rows[at].querySelector('button')?.focus?.()
      return
    }
    if (tries >= 15) clearInterval(timer)
  }, 100)
}

/** Turn a mkdir failure into a sentence a user can act on. */
function describeNewFolderFailure (err) {
  const message = err instanceof Error ? err.message : String(err)
  if (/already exists|EEXIST/u.test(message)) return translate('rowmenu.targetExists')
  return `${translate('rowmenu.createFail')}: ${message}`
}

/** Turn a create-file failure into a sentence a user can act on. */
function describeNewFileFailure (err) {
  const message = err instanceof Error ? err.message : String(err)
  if (/already exists|EEXIST/u.test(message)) return translate('rowmenu.targetExists')
  return `${translate('rowmenu.createFileFail')}: ${message}`
}

/** Turn a rename failure into a sentence a user can act on. */
function describeRenameFailure (err) {
  const message = err instanceof Error ? err.message : String(err)
  if (/already exists|EEXIST/u.test(message)) return translate('rowmenu.targetExists')
  return `${translate('rowmenu.renameFail')}: ${message}`
}
async function requestRowDelete (request) {
  const items = Array.isArray(request.items) ? request.items : []
  if (items.length === 0) return
  const hasDirectory = items.some(item => item.isDir === true)
  const singleDir = items.length === 1 && items[0].isDir === true
  // Everything the selection alone can answer, answered now.
  const titleNow = items.length > 1
    ? translate('rowmenu.deleteMany', { count: items.length })
    : singleDir
      ? translate('rowmenu.deleteOneDirAll')
      : translate('rowmenu.deleteOneFile')

  const list = document.createElement('div')
  list.className = 'sshwsp-field'
  const shown = items.slice(0, 5).map(item => item.name ?? entryNameOf(item.path)).join('、')
  const more = items.length > 5 ? ' ' + translate('rowmenu.deleteMore', { count: items.length - 5 }) : ''
  const names = document.createElement('div')
  names.className = 'sshwsp-field-hint'
  names.textContent = shown + more
  list.appendChild(names)
  // Build count lines up front so the dialog does not grow under the pointer.
  const counted = document.createElement('div')
  counted.className = 'sshwsp-field-hint'
  const partial = document.createElement('div')
  partial.className = 'sshwsp-field-hint'
  const capped = document.createElement('div')
  capped.className = 'sshwsp-field-hint'
  if (hasDirectory) {
    counted.textContent = translate('rowmenu.deleteCountPending')
    list.append(counted, partial, capped)
  }
  const warning = document.createElement('div')
  warning.className = 'sshwsp-warn'
  warning.textContent = hasDirectory
    ? `${translate('rowmenu.deleteDirWarning')} ${translate('rowmenu.deleteIrreversible')}`
    : translate('rowmenu.deleteIrreversible')
  list.appendChild(warning)

  let closed = false
  const dialog = openRowActionDialog({
    title: titleNow,
    submitLabel: translate('rowmenu.delete'),
    busyLabel: translate('rowmenu.deleting'),
    buildBody: () => list,
    onSubmit: async () => {
      let done = 0
      let firstError = ''
      for (const item of items) {
        try {
          await fetchJson(API.deleteEntry, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: item.path, root: request.root ?? undefined, sessionId: request.sessionId ?? undefined }),
          })
          done += 1
        } catch (err) {
          if (firstError === '') firstError = err instanceof Error ? err.message : String(err)
        }
      }
      closed = true
      refreshFilesPanel()
      if (done === items.length) {
        notifyUser(translate('rowmenu.deleteDone', { count: done }), 'ok')
        return undefined
      }
      notifyUser(toastError(translate('rowmenu.deletePartial', { done, failed: items.length - done }), firstError, 'SSHWSP-E-DELETE'))
      return `${translate('rowmenu.deleteFail')}: ${firstError}`
    },
  })
  if (!hasDirectory) return

  /** Paint the counts known so far into the two lines that were reserved. */
  const paint = (counts) => {
    if (closed) return
    const filesShown = counts.truncated ? `${DELETE_COUNT_LIMIT}+` : String(counts.files)
    counted.textContent = counts.localUnknown
      ? translate('rowmenu.deleteCountLocal')
      : translate('rowmenu.deleteCounts', { dirs: counts.dirs, files: filesShown })
    partial.textContent = counts.failed ? translate('rowmenu.deleteCountFailed') : ''
    capped.textContent = counts.truncated ? translate('rowmenu.deleteCountTruncated', { limit: DELETE_COUNT_LIMIT }) : ''
    // A single directory's size title is final only once the walk ends.
    if (singleDir && !counts.localUnknown) {
      dialog.setTitle?.(counts.files === 0 && !counts.truncated
        ? translate('rowmenu.deleteOneEmptyDir')
        : translate('rowmenu.deleteOneDir', { count: filesShown }))
    }
  }
  const counts = await countDeleteContents(items, paint)
  paint(counts)
}
