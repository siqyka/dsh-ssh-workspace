import * as React from 'react'
import {
  transferNotice,
} from './composer-bridge.js'
import {
  describeNetworkError,
} from './selection.js'
import {
  translate,
} from './apply.js'
import {
  API,
  TRANSFER_QUEUE_UPLOAD_LIMIT,
  fetchJson,
  formatBytes,
  identity,
  joinLocalPath,
  joinRemoteDir,
  pollUntil,
  postFileInChunks,
  postUploadChunk,
  queueReduce,
  randomHexId,
  readResponseBlob,
  refreshFilesPanel,
  relativeDirOf,
  responseErrorText,
  saveViaAnchor,
  splitOversizeFiles,
  streamIntoHandle,
  subscribeTransferActionsSlot,
  subscribeTransferQueue,
  transferActionsSlotListeners,
  transferCancelledError,
  transferPausedError,
  transferQueueIsTerminal,
  transferQueueListeners,
  transferQueueWorkers,
} from './bindings.js'

export {
  TransferQueuePanel,
  cancelTransferQueueItem,
  clearFinishedTransfers,
  enqueueDownloadJob,
  enqueueDownloadsInto,
  enqueueUploads,
  oversizeTransferText,
  pauseTransferQueueItem,
  queueModule,
  resumeTransferQueueItem,
  retryTransferQueueItem,
  selectionModule,
  setTransferActionsSlotState,
  transferActionsSlotState,
  transferVerificationNote,
  uploadEntryOf,
  useTransferActionsSlot,
  useTransferQueue,
}

// =========================================================================
// Transfer queue (batch uploads, progress overlay, cancellation)
// =========================================================================
//
// One store and scheduler own all browser transfers: at most 1 per host
// (shared SFTP channel and pooled connection) and 2 total. `queueReduce` is
// pure so tests can drive it; the driver owns effects and must not
// duplicate the drain rules from `queueDrain`. Show a percentage only when
// total bytes are known. A running cancel sets a flag checked between
// chunks, then sends the upload route's `abort`; never AbortController the
// POST, because it may already have landed and cleanup needs the connection.

// ---- selection state machine, loaded in apply
//
// Pure reducer in `client.selection.js` (borrows nothing); tree wiring
// stays here because it observes gesture timing.
const selectionModule = () => require.async('./client.selection.js')

// ---- queue state machine, loaded in apply
//
// Pure reducer, awaited in `apply` before any slot registers because the
// popover and Files-panel action bar call these rules on transfer start.
const queueModule = () => require.async('./client.queue.js')

// ---- queue runtime (clock, workers, notices, subscriptions)

/** The one store. Replaced wholesale, so a snapshot reference is stable. */
let transferQueueState = { items: [] }
let transferQueueSeq = 0
/** The live toast for the current batch, if one is on screen. */
let transferQueueNotice = null
/** Upload success re-lists DSH's panel, at most this often. */
let transferQueueRefreshTimer = null

/** Current store, for `useSyncExternalStore`. */
function transferQueueSnapshot () {
  return transferQueueState
}

/** The React seat: one snapshot, one subscription, no local counters. */
function useTransferQueue () {
  return React.useSyncExternalStore(subscribeTransferQueue, transferQueueSnapshot, transferQueueSnapshot)
}

function transferQueueEmit (next) {
  if (next === transferQueueState) return
  transferQueueState = next
  for (const listener of transferQueueListeners) {
    try { listener() } catch { /* a subscriber must not break the queue */ }
  }
  syncTransferQueueNotice()
}

function transferQueueDispatch (action) {
  transferQueueEmit(queueReduce(transferQueueState, action))
  pumpTransferQueue()
}

function nextTransferId () {
  transferQueueSeq += 1
  return `transfer-${transferQueueSeq}`
}

/** The opening sentence for one item. */
function transferQueueOpeningText (item) {
  if (item.direction === 'upload') return translate('transfer.uploadingName', { name: item.name })
  if (item.isDir === true) return translate('transfer.dirDownloading', { name: item.name })
  return translate('transfer.downloading', { name: item.name })
}

/** The failure sentence for one item: the direction names the verb. */
function transferQueueFailureText (item) {
  const prefix = item.direction === 'upload' ? translate('transfer.uploadFail') : translate('transfer.downloadFail')
  return item.error === null || item.error === undefined || item.error === ''
    ? prefix
    : `${prefix}: ${item.error}`
}

/**
 * One closing sentence for a batch; per-file toasts would reset each
 * other's dismissal clock and hide the most important result first.
 */
function transferQueueSummary (tracked) {
  const done = tracked.filter(item => item.status === 'done')
  const failed = tracked.filter(item => item.status === 'failed')
  const cancelled = tracked.filter(item => item.status === 'cancelled')
  if (tracked.length === 1) {
    const item = tracked[0]
    if (item.status === 'done') {
      return { line: typeof item.note === 'string' && item.note !== '' ? item.note : transferQueueOpeningText(item), kind: 'ok' }
    }
    if (item.status === 'failed') {
      return {
        line: transferQueueFailureText(item),
        kind: 'err',
        code: item.direction === 'upload' ? 'SSHWSP-E-TRANSFER-UPLOAD' : 'SSHWSP-E-TRANSFER-DOWNLOAD',
        detail: item.error,
      }
    }
    return { line: translate('queue.summaryCancelledOnly', { count: 1 }), kind: 'ok' }
  }
  const bytes = tracked.reduce((sum, item) => sum + (Number.isFinite(item.bytesDone) ? item.bytesDone : 0), 0)
  if (failed.length > 0) {
    return {
      line: cancelled.length > 0
        ? translate('queue.summaryPartialCancel', { done: done.length, failed: failed.length, cancelled: cancelled.length })
        : translate('queue.summaryPartial', { done: done.length, failed: failed.length }),
      kind: 'err',
      code: 'SSHWSP-E-TRANSFER-BATCH',
      detail: failed.map(item => ({ name: item.name, error: item.error })),
    }
  }
  if (cancelled.length > 0) {
    return { line: translate('queue.summaryCancelled', { done: done.length, cancelled: cancelled.length }), kind: 'ok' }
  }
  // Any anchor-path item means the page handed bytes over but cannot see
  // whether they were saved. A batch that included one cannot claim the
  // rest were "transferred" either.
  if (done.some(item => item.started === true)) {
    return { line: translate('queue.summaryStarted', { count: done.length }), kind: 'ok' }
  }
  return { line: translate('queue.summaryDone', { count: done.length, size: formatBytes(bytes) }), kind: 'ok' }
}

/** Start (or extend) the one toast for the current batch. */
function openTransferQueueNotice (items, opening, note) {
  const first = items[0]
  const tail = typeof note === 'string' ? note : ''
  if (transferQueueNotice !== null) {
    for (const item of items) transferQueueNotice.ids.add(item.id)
    // A second enqueue while the batch is still running adds its own note
    // instead of replacing the earlier one: both refer to the same gesture
    // and the result sentence is the only place either of them is read.
    if (tail !== '') {
      transferQueueNotice.note = transferQueueNotice.note === ''
        ? tail
        : `${transferQueueNotice.note} · ${tail}`
    }
    return
  }
  // `opening` is the caller's own sentence when the count has a subject:
  // "已加入队列 3 项" says which verb accepted them, where the generic queue
  // line would leave the reader to work that out from the rows below.
  const line = typeof opening === 'string' && opening !== ''
    ? opening
    : items.length === 1
      ? transferQueueOpeningText(first)
      : translate('transfer.batchQueued', { count: items.length })
  transferQueueNotice = { handle: transferNotice(line), ids: new Set(items.map(item => item.id)), line, note: tail }
}

/** Rewrite the batch toast while it is running; turn it into the result. */
function syncTransferQueueNotice () {
  const notice = transferQueueNotice
  if (notice === null) return
  const tracked = transferQueueState.items.filter(item => notice.ids.has(item.id))
  const active = tracked.filter(item => !transferQueueIsTerminal(item.status))
  if (active.length > 0) {
    const line = tracked.length === 1 ? transferQueueOpeningText(tracked[0]) : translate('transfer.batchQueued', { count: active.length })
    if (line !== notice.line) {
      notice.line = line
      notice.handle.text(line)
    }
    return
  }
  transferQueueNotice = null
  const summary = transferQueueSummary(tracked)
  // The refusal that rode in on the same gesture is part of the result, not
  // a toast of its own: the batch sentence is what stays on screen.
  notice.handle.done({
    kind: summary.kind,
    text: notice.note === '' ? summary.line : `${summary.line} · ${notice.note}`,
    code: summary.code,
    detail: summary.detail,
  }, summary.kind)
}

/**
 * Queue items and start whatever fits.
 *
 * The notice opens BEFORE the dispatch so the first state change already
 * has a node to rewrite; the driver then flips it to the result when the
 * last tracked item settles.
 *
 * @param {string} [opening] - the caller's own opening sentence.
 */
function enqueueTransferItems (items, opening, note) {
  if (!Array.isArray(items) || items.length === 0) return []
  const prepared = items.map(item => ({ ...item, id: nextTransferId() }))
  openTransferQueueNotice(prepared, opening, note)
  transferQueueDispatch({ type: 'enqueue', items: prepared, at: Date.now() })
  return prepared.map(item => item.id)
}

/**
 * Start running items lacking a worker. Workers are keyed by id so cancel
 * can reach one item, and removed on settle so a dispatch cannot start twice.
 */
function pumpTransferQueue () {
  for (const item of transferQueueState.items) {
    if (item.status !== 'running' || transferQueueWorkers.has(item.id)) continue
    if (typeof item.run !== 'function') continue
    // A cancellation recorded before this worker got its first turn is
    // still a cancellation: start it already flagged, so the first chunk
    // check stops an upload the user retired while it was queued.
    const worker = { cancelRequested: item.cancelRequested === true, pauseRequested: false }
    transferQueueWorkers.set(item.id, worker)
    const ctx = {
      isCancelled: () => worker.cancelRequested,
      isPaused: () => worker.pauseRequested,
      resume: item.resumed === true,
      // A retry is not the first attempt: the transport probes the staged
      // prefix and asks the host to verify the source hash at the end.
      attempts: Number.isInteger(item.attempts) && item.attempts > 0 ? item.attempts : 0,
      progress: makeTransferProgressReporter(item.id),
      setTotal: (bytesTotal) => transferQueueDispatch({ type: 'total', id: item.id, bytesTotal, at: Date.now() }),
    }
    Promise.resolve()
      .then(() => item.run(ctx))
      .then((result) => {
        transferQueueWorkers.delete(item.id)
        transferQueueDispatch({ type: 'settle', id: item.id, status: 'done', bytes: result?.bytes, note: result?.note, started: result?.started === true, at: Date.now() })
      })
      .catch((err) => {
        transferQueueWorkers.delete(item.id)
        if (err?.cancelled === true) {
          transferQueueDispatch({ type: 'cancelled', id: item.id, at: Date.now() })
          return
        }
        if (err?.paused === true) {
          // The worker stopped between chunks and left the staged part in
          // place. A cancel that arrived while it was pausing wins: the
          // chunk sender already sent the abort in that case.
          if (worker.cancelRequested) {
            transferQueueDispatch({ type: 'cancelled', id: item.id, at: Date.now() })
            return
          }
          transferQueueDispatch({ type: 'pauseAck', id: item.id, at: Date.now() })
          return
        }
        const message = err instanceof Error ? err.message : String(err)
        transferQueueDispatch({ type: 'settle', id: item.id, status: 'failed', error: message, at: Date.now() })
      })
  }
}

/**
 * Throttle progress reports to 1% of a known total (64 KiB floor) or 200 ms;
 * chunk-by-chunk dispatches would rerender the overlay needlessly.
 */
function makeTransferProgressReporter (id) {
  let lastBytes = 0
  let lastAt = 0
  return (bytesDone) => {
    if (!Number.isFinite(bytesDone)) return
    const now = Date.now()
    const item = transferQueueState.items.find(entry => entry.id === id)
    if (item === undefined) return
    const total = typeof item.bytesTotal === 'number' && Number.isFinite(item.bytesTotal) ? item.bytesTotal : null
    const step = total === null || total <= 0 ? 256 * 1024 : Math.max(total / 100, 64 * 1024)
    if (bytesDone - lastBytes < step && now - lastAt < 200) return
    lastBytes = bytesDone
    lastAt = now
    transferQueueDispatch({ type: 'progress', id, bytesDone, at: now })
  }
}

/**
 * Cancel immediately when queued, or flag a running worker so it aborts the
 * upload and removes its staged `.dsh-up-*` part before settling.
 */
function cancelTransferQueueItem (id) {
  const item = transferQueueState.items.find(entry => entry.id === id)
  if (item === undefined || transferQueueIsTerminal(item.status)) return
  if (item.status === 'running' || item.status === 'pausing') {
    const worker = transferQueueWorkers.get(id)
    if (worker !== undefined) worker.cancelRequested = true
  }
  // A paused upload has no live worker to send the abort, and its staged
  // part is still on the host. Remove it here so cancelling a paused row
  // does not leave a .dsh-up-* file behind.
  if (item.status === 'paused' && item.direction === 'upload' && typeof item.uploadId === 'string') {
    void postUploadChunk({
      alias: item.alias,
      path: typeof item.dir === 'string' ? item.dir : '',
      name: item.name,
      uploadId: item.uploadId,
      offset: 0,
      data: '',
      final: false,
      abort: true,
    }).catch(() => { /* best effort, like a cancelled worker */ })
  }
  transferQueueDispatch({ type: 'cancel', id, at: Date.now() })
}

/**
 * Ask a running item to stop at the next chunk boundary.
 *
 * Queued items pause immediately; a running one releases its slot only
 * after its worker acknowledges, so we do not claim it stopped mid-write.
 */
function pauseTransferQueueItem (id) {
  const item = transferQueueState.items.find(entry => entry.id === id)
  if (item === undefined || transferQueueIsTerminal(item.status) || item.status === 'paused' || item.status === 'pausing') return
  if (item.status === 'running') {
    const worker = transferQueueWorkers.get(id)
    if (worker !== undefined) worker.pauseRequested = true
  }
  transferQueueDispatch({ type: 'pause', id, at: Date.now() })
}

/** Put a paused item back in the queue, in its original arrival order. */
function resumeTransferQueueItem (id) {
  transferQueueDispatch({ type: 'resume', id, at: Date.now() })
}

/** Queue a failed item again; the retry re-runs the conflict decision. */
function retryTransferQueueItem (id) {
  transferQueueDispatch({ type: 'retry', id, at: Date.now() })
}

/** Drop every settled item; running ones stay. */
function clearFinishedTransfers () {
  transferQueueDispatch({ type: 'clear', at: Date.now() })
}

// ---- uploads

/**
 * Normalize one upload item: a picked File, or a dropped-tree `{ file, relPath }`
 * entry whose relative path keeps the folder's shape on the remote side.
 */
function uploadEntryOf (item) {
  if (item !== null && typeof item === 'object' && item.file !== null && item.file !== undefined) {
    const file = item.file
    const relPath = typeof item.relPath === 'string' && item.relPath !== ''
      ? item.relPath
      : (typeof file?.name === 'string' ? file.name : '')
    return { file, relPath }
  }
  return { file: item, relPath: typeof item?.name === 'string' ? item.name : '' }
}

/**
 * Queue local files into one remote directory. Returns the split so callers
 * can render oversize refusals inline or via notifyUser without duplicating
 * the split rules.
 */
function enqueueUploads (alias, dir, files, note, onConflict, renameTo) {
  const entries = (Array.isArray(files) ? files : []).map(uploadEntryOf)
  const split = splitOversizeFiles(entries.map(entry => entry.file))
  const accepted = entries.filter(entry => split.accepted.includes(entry.file))
  if (accepted.length === 0) return split
  enqueueTransferItems(accepted.map(entry => {
    const { file, relPath } = entry
    // One id for the whole item, not one per attempt: the staged part is
    // named after it, so a pause and a retry can find the bytes already
    // sent. The identity is the source's own signature (size + mtime); the
    // host refuses a prefix written for a different file.
    const uploadId = randomHexId(32)
    const identity = `${Number(file.size) || 0}:${Math.trunc(Number(file.lastModified) || 0)}`
    // A rename the user typed in the conflict dialog is the destination
    // name for every chunk of this item, keyed by the entry's relative path
    // (two folders may hold the same base name). Files without an entry keep
    // their own name and let the engine's conflict rule pick one.
    const chosen = renameTo instanceof Map ? renameTo.get(relPath) : undefined
    const targetName = typeof chosen === 'string' && chosen !== '' ? chosen : undefined
    const destName = targetName ?? file.name
    // A dropped folder's relative path becomes the chunk's parent directory;
    // `name` stays a single segment, which is what the upload route checks.
    const parent = joinRemoteDir(dir, relativeDirOf(relPath))
    return {
      direction: 'upload',
      alias,
      remotePath: joinRemoteDir(parent, destName),
      name: file.name,
      relPath,
      dir: parent,
      uploadId,
      identity,
      bytesTotal: typeof file.size === 'number' ? file.size : null,
      isDir: false,
      file,
      run: (ctx) => runUploadJob({ alias, dir: parent, file, ctx, uploadId, identity, onConflict, targetName }),
    }
  }), undefined, note)
  return split
}

/** One upload, over the chunked transport that can report and stop. */
async function runUploadJob ({ alias, dir, file, ctx, uploadId, identity, onConflict, targetName }) {
  const startedAt = Date.now()
  try {
    const { parsed, restarted } = await postFileInChunks(alias, dir, file, {
      uploadId,
      identity,
      ...(typeof targetName === 'string' && targetName !== '' ? { targetName } : {}),
      // The conflict dialog's answer, when one was given: the server
      // re-decides at publication, so a destination that changed while
      // the chunks were in flight still follows the policy the user
      // picked, not a snapshot taken before the first byte.
      onConflict,
      attempt: ctx.attempts,
      resume: ctx.resume === true,
      onProgress: (bytes) => ctx.progress(bytes),
      isCancelled: () => ctx.isCancelled(),
      isPaused: () => ctx.isPaused(),
    })
    // The SERVER's byte count, not the local file's: it is what actually
    // landed, so a short write cannot be reported as a full upload.
    const landed = typeof parsed?.bytes === 'number' && Number.isFinite(parsed.bytes) ? parsed.bytes : file.size
    nudgeFilesPanel()
    const verdict = transferVerificationNote(parsed)
    const base = translate('transfer.doneUpload', { name: file.name, size: formatBytes(landed) })
    // A rename the server picked (policy "rename") must be visible in the
    // row: "uploaded a.txt" about a copy that landed as a.1.txt is exactly
    // the surprise this policy exists to remove.
    const expected = dir === '/' ? `/${file.name}` : `${dir}/${file.name}`
    const renamedTo = typeof parsed?.remotePath === 'string' && parsed.remotePath !== '' && parsed.remotePath !== expected
      ? parsed.remotePath.split('/').pop()
      : null
    // A retry that found a changed source restarted from zero; say so,
    // because the byte count alone would look like a normal upload.
    const restartNote = typeof restarted === 'string' && restarted !== ''
      ? translate('queue.restarted', { reason: restarted })
      : null
    const parts = [
      base,
      renamedTo === null ? null : translate('transfer.renamedNote', { name: renamedTo }),
      restartNote,
      verdict,
    ].filter(part => part !== null)
    return {
      bytes: landed,
      note: parts.join(' · '),
    }
  } catch (err) {
    if (err?.cancelled === true) {
      // The page-side streaming helpers only know "stop"; the queue knows
      // whether that stop was a pause or a cancel.
      if (ctx.isPaused() && !ctx.isCancelled()) throw transferPausedError()
      throw err
    }
    // A pause is a state change, not a failed transfer: wrapping it would
    // turn the acknowledgement into a failure row the resume button
    // cannot reach.
    if (err?.paused === true) throw err
    // A death on the wire is described by WHEN it died, not by the
    // browser's four words; a refusal the server answered is already a
    // sentence and passes through unchanged.
    throw new Error(describeNetworkError(err, startedAt))
  }
}

/** Ask DSH's file panel to re-read, coalescing a batch into one reload. */
function nudgeFilesPanel () {
  if (transferQueueRefreshTimer !== null) return
  transferQueueRefreshTimer = setTimeout(() => {
    transferQueueRefreshTimer = null
    refreshFilesPanel()
  }, 500)
}

// ---- downloads

/**
 * Queue one download whose destination was chosen during the click's
 * transient activation, before the first network await spends it.
 *
 * @param {object} job - alias / remotePath / suggestedName / isDir and target.
 */
function enqueueDownloadJob (job) {
  return enqueueDownloadJobs([job])[0]
}

/**
 * Queue a whole batch in one enqueue so every selected row appears queued
 * at once instead of one frame per predecessor settling.
 */
function enqueueDownloadJobs (jobs, opening) {
  if (!Array.isArray(jobs) || jobs.length === 0) return []
  return enqueueTransferItems(jobs.map(job => ({
    direction: 'download',
    alias: job.alias,
    remotePath: job.remotePath,
    name: job.suggestedName,
    bytesTotal: null,
    isDir: job.isDir === true,
    sessionId: job.sessionId,
    run: (ctx) => runDownloadJob({ ...job, ctx }),
  })), opening)
}

/**
 * Queue several downloads that all land in ONE chosen folder. The
 * destination is asked for once at the gesture and every item inherits it.
 */
function enqueueDownloadsInto (items, folder, opening, onConflict) {
  if (!Array.isArray(items) || items.length === 0) return []
  return enqueueDownloadJobs(items.map(item => ({
    alias: item.alias,
    remotePath: item.remotePath,
    suggestedName: item.suggestedName,
    isDir: item.isDir === true,
    sessionId: item.sessionId,
    // Exactly one of the three travels: the handle path writes through the
    // page, the path path writes on the host, and "unsupported" leaves the
    // per-item save dialog as the only honest fallback.
    folder: folder?.kind === 'handle' ? folder.handle : null,
    localDir: folder?.kind === 'path' ? folder.path : null,
    target: folder?.kind === 'handle' || folder?.kind === 'path' ? null : { kind: 'unsupported' },
    // The conflict gate's answer, when one was given; the route applies
    // it again at publication, so a name that appeared while an earlier
    // item was copying is still handled by the policy the user picked.
    onConflict: typeof onConflict === 'string' && onConflict !== '' ? onConflict : null,
  })), opening)
}

/**
 * One download: file or directory archive, into a handle or the browser's
 * own flow. Only a file response has a `content-length` total; directory
 * archives report bytes only.
 */
async function runDownloadJob ({ alias, remotePath, suggestedName, isDir, sessionId, target = null, folder = null, localDir = null, onConflict = null, ctx }) {
  const startedAt = Date.now()
  try {
    // A plain local directory has the HOST write the bytes and serves the
    // whole batch; it is the only destination working without the File
    // System Access API.
    if (typeof localDir === 'string' && localDir !== '') {
      const localPath = joinLocalPath(localDir, suggestedName)
      const payload = {
        alias,
        direction: 'download',
        localPath,
        remotePath,
        ...(typeof sessionId === 'string' && sessionId !== '' ? { sessionId } : {}),
        // A directory row means "copy the whole folder here", which the
        // route now supports in both directions.
        ...(isDir ? { recursive: true } : {}),
        // The conflict gate's answer: applied by the route at publication
        // (rename picks the free name there; skip leaves the destination
        // alone and reports it). Absent means no gate ran — the copy
        // keeps the behaviour it had before the policy existed.
        ...(typeof onConflict === 'string' && onConflict !== '' ? { onConflict } : {}),
        // A pause keeps the partial file and its sidecar; resuming asks
        // the host to continue from the recorded prefix and to verify
        // only when this is a retry.
        ...(isDir ? {} : { resume: true, verify: ctx.attempts > 0, onConflict: typeof onConflict === 'string' && onConflict !== '' ? onConflict : 'overwrite' }),
      }
      // The route answers only when the LAST byte lands, so progress is
      // indeterminate (bytes only). Cancellation must be polled because
      // the promise settles only after the whole tree is copied; aborting
      // is also what tells the HOST to stop via `abortOnClientGone`.
      const controller = typeof AbortController === 'function' ? new AbortController() : null
      const stop = () => { try { controller?.abort() } catch { /* already gone */ } }
      let pausedByUser = false
      const stopPolling = pollUntil(() => {
        if (ctx.isCancelled()) return true
        if (ctx.isPaused()) { pausedByUser = true; return true }
        return false
      }, stop, 150)
      let parsed
      try {
        parsed = await fetchJson(API.transfer, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          ...(controller === null ? {} : { signal: controller.signal }),
        })
      } catch (err) {
        if (controller !== null && controller.signal.aborted) {
          throw pausedByUser ? transferPausedError() : transferCancelledError()
        }
        throw err
      } finally {
        stopPolling()
      }
      if (ctx.isCancelled()) throw transferCancelledError()
      if (ctx.isPaused()) throw transferPausedError()
      const bytes = typeof parsed?.bytes === 'number' && Number.isFinite(parsed.bytes) ? parsed.bytes : 0
      ctx.progress(bytes)
      nudgeFilesPanel()
      const verdict = transferVerificationNote(parsed)
      const base = translate('transfer.doneDownload', { name: suggestedName, size: formatBytes(bytes) })
      // A rename the server picked (policy "rename") must be visible in
      // the row: "downloaded a.txt" about a file that landed as a.1.txt is
      // the silent surprise this policy exists to remove.
      const renamedTo = typeof parsed?.path === 'string' && parsed.path !== ''
        ? String(parsed.path).split(/[\\/]/u).pop()
        : null
      return {
        bytes,
        note: [base, renamedTo === null ? null : translate('transfer.renamedNote', { name: renamedTo }), verdict]
          .filter(part => part !== null)
          .join(' · '),
      }
    }
    // The raw download route has no JSON body to carry the queue state, so
    // its request is cancelled through this controller. Without it a slow
    // or stalled body ignored the stop button until the next chunk arrived.
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const stop = () => { try { controller?.abort() } catch { /* already gone */ } }
    const stopPolling = pollUntil(() => ctx.isCancelled() || ctx.isPaused(), stop, 150)
    try {
      const route = isDir ? API.downloadTree : API.download
      const query = `?alias=${encodeURIComponent(alias)}&path=${encodeURIComponent(remotePath)}`
      const response = await fetch(`${route}${query}`, controller === null ? undefined : { signal: controller.signal })
      if (!response.ok) throw new Error(await responseErrorText(response))
      const declared = Number(response.headers.get('content-length'))
      if (Number.isFinite(declared) && declared > 0) ctx.setTotal(declared)
      if (folder !== null && folder !== undefined) {
        const handle = await folder.getFileHandle(suggestedName, { create: true })
        const bytes = await streamIntoHandle(handle, response, (count) => ctx.progress(count), () => ctx.isCancelled() || ctx.isPaused(), controller?.signal)
        return { bytes, note: translate('transfer.doneDownload', { name: suggestedName, size: formatBytes(bytes) }) }
      }
      if (target !== null && target !== undefined && target.kind === 'handle') {
        const bytes = await streamIntoHandle(target.handle, response, (count) => ctx.progress(count), () => ctx.isCancelled() || ctx.isPaused(), controller?.signal)
        return { bytes, note: translate('transfer.doneDownload', { name: suggestedName, size: formatBytes(bytes) }) }
      }
      const blob = await readResponseBlob(response, (count) => ctx.progress(count), () => ctx.isCancelled() || ctx.isPaused(), controller?.signal)
      saveViaAnchor(blob, suggestedName)
      // The browser owns the save from here on, so the claim stops at "started".
      return {
        bytes: blob.size,
        started: true,
        note: translate('transfer.downloadStarted', { name: suggestedName, size: formatBytes(blob.size) }),
      }
    } catch (err) {
      if (controller !== null && controller.signal.aborted) {
        if (ctx.isPaused() && !ctx.isCancelled()) throw transferPausedError()
        throw transferCancelledError()
      }
      throw err
    } finally {
      stopPolling()
    }
  } catch (err) {
    if (err?.cancelled === true) {
      // The page-side streaming helpers only know "stop"; the queue knows
      // whether that stop was a pause or a cancel.
      if (ctx.isPaused() && !ctx.isCancelled()) throw transferPausedError()
      throw err
    }
    // A pause is a state change, not a failed transfer: wrapping it would
    // turn the acknowledgement into a failure row the resume button
    // cannot reach.
    if (err?.paused === true) throw err
    throw new Error(describeNetworkError(err, startedAt))
  }
}
function transferVerificationNote (parsed) {
  // The bundle has no ESM, so this mirrors classifyTransferVerification in
  // lib/core/transfer-verification.js; tests/transfer-copy-smoke pins the
  // two readings to the same categories. A skip moved nothing, so it is
  // never reported as verified.
  if (parsed?.skipped === true) {
    const note = typeof parsed.note === 'string' && parsed.note !== ''
      ? parsed.note
      : translate('queue.skippedExists')
    return translate('queue.skipped', { note })
  }
  if (parsed?.verified === true) return translate('queue.verified')
  if (parsed?.verified !== false) return null
  const reason = typeof parsed.verification === 'string' && parsed.verification !== '' ? parsed.verification : null
  return reason === null ? translate('queue.unverifiedNoReason') : translate('queue.unverified', { reason })
}

// ---- shared picker

/** The one-sentence refusal for files the picker should not have accepted. */
function oversizeTransferText (rejected) {
  return translate('queue.oversize', {
    limit: formatBytes(TRANSFER_QUEUE_UPLOAD_LIMIT),
    names: rejected.map(file => (file?.name ?? '?')).join(', '),
  })
}
// ---- the popover, loaded on demand
// The queue store stays in this bundle because the Files panel subscribes
// before the lazy queue popover chunk has loaded.
const TransferQueuePanel = React.lazy(async () => {
  const loaded = await require.async('./client.transfer-queue.js')
  return { default: loaded.TransferQueuePanel }
})

// ---- host capability: is the Files panel action bar present?

/**
 * Track whether the host declares `sidebar.right.tab.files.actions`.
 * An absent slot injects silently, so a grace period after `apply` marks a
 * still-pending wait `missing` for the main panel to report.
 */
let transferActionsSlotState = 'pending'
function transferActionsSlotSnapshot () {
  return transferActionsSlotState
}
function useTransferActionsSlot () {
  return React.useSyncExternalStore(subscribeTransferActionsSlot, transferActionsSlotSnapshot, transferActionsSlotSnapshot)
}

function setTransferActionsSlotState (state) {
  if (transferActionsSlotState === state) return
  transferActionsSlotState = state
  for (const listener of transferActionsSlotListeners) {
    try { listener() } catch { /* a subscriber must not break the panel */ }
  }
}
