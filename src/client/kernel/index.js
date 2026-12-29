/**
 * @source-order
 * index.js
 * selectors.js
 * os-drop.js
 */
/**
 * The browser half's stateless bottom layer: API table, fetch helper, tree
 * selection, chunk uploader, picker entry points, DOM readers and forge-tab
 * reflection.
 *
 * Seam rule: a declaration may move out only if walking its references reaches
 * no module-level `let` (which would go stale silently) and no value that must
 * exist before `apply` runs (`lazyDialog`, `inject`, chunk loaders). It borrows
 * nothing from the bundle; the bundle takes exports back through
 * `loadBootChunks()`, keeping the split acyclic. Interactive state stays in the
 * bundle.
 */

import * as React from 'react'
import { createPortal } from 'react-dom'
import { jsx, jsxs, Fragment } from 'react/jsx-runtime'
import { TREE_ROW_SELECTOR } from './selectors.js'

/** @chunk client.kernel.js */
const CHUNK = Object.freeze({
  name: 'client.kernel.js',
  borrows: Object.freeze([]),
})



const API = {
  hosts: '/api/dsh-ssh-workspace/hosts',
  hostSave: '/api/dsh-ssh-workspace/hosts/save',
  hostDelete: '/api/dsh-ssh-workspace/hosts/delete',
  hostForgetKey: '/api/dsh-ssh-workspace/hosts/forget-key',
  hostTrustKey: '/api/dsh-ssh-workspace/hosts/trust-key',
  hostDisconnect: '/api/dsh-ssh-workspace/hosts/disconnect',
  hostReconnect: '/api/dsh-ssh-workspace/hosts/reconnect',
  hostIntent: '/api/dsh-ssh-workspace/hosts/intent',
  hostToggle: '/api/dsh-ssh-workspace/hosts/toggle',
  test: '/api/dsh-ssh-workspace/test',
  ls: '/api/dsh-ssh-workspace/ls',
  localBrowse: '/api/dsh-ssh-workspace/local-browse',
  gitHistory: '/api/dsh-ssh-workspace/git-history',
  gitStatus: '/api/dsh-ssh-workspace/git-status',
  status: '/api/dsh-ssh-workspace/status',
  mount: '/api/dsh-ssh-workspace/mount',
  unmount: '/api/dsh-ssh-workspace/unmount',
  // Idempotent sweep of the server-side lease table for unregistered extra
  // directories: called when the add-folder flow opens and when it tears down.
  extraDirLeasesReconcile: '/api/dsh-ssh-workspace/extra-dir-leases/reconcile',
  enable: '/api/dsh-ssh-workspace/enable',
  unforward: '/api/dsh-ssh-workspace/unforward',
  forwardSave: '/api/dsh-ssh-workspace/forward/save',
  forwardToggle: '/api/dsh-ssh-workspace/forward/toggle',
  forwardDelete: '/api/dsh-ssh-workspace/forward/delete',
  forwardRemember: '/api/dsh-ssh-workspace/forward/remember',
  forwardProbe: '/api/dsh-ssh-workspace/forward/probe',
  forwardSettings: '/api/dsh-ssh-workspace/forward/settings',
  // Local-passthrough settings: the scheme prefix that spells a host path
  // explicitly, and whether a bare `@` POSIX path may fall back to the local
  // copy when the remote side reports it absent.
  passthroughSettings: '/api/dsh-ssh-workspace/passthrough/settings',
  // Viewing preferences (where a clicked file opens, composer card
  // visibility): `/status` carries the value, this POST route is the write half.
  preferences: '/api/dsh-ssh-workspace/preferences',
  // Credential vault: GET reports where the master key lives (never the key),
  // POST `{ action: 'enable' | 'disable' }` moves it between file and OS vault.
  vault: '/api/dsh-ssh-workspace/vault',
  // Command audit read whole (the status poll ships only recent failures);
  // `auditSettings` is the retention write half.
  audit: '/api/dsh-ssh-workspace/audit',
  auditSettings: '/api/dsh-ssh-workspace/audit/settings',
  download: '/api/dsh-ssh-workspace/download',
  html: '/api/dsh-ssh-workspace/html',
  downloadTree: '/api/dsh-ssh-workspace/download-tree',
  upload: '/api/dsh-ssh-workspace/upload',
  uploadChunk: '/api/dsh-ssh-workspace/upload-chunk',
  // Which batch names are already taken at the destination: the read-only
  // probe the "ask" transfer policy needs, separate from `transfer`.
  transferProbe: '/api/dsh-ssh-workspace/transfer-probe',
  // The JSON-body door the queue uses for "download into a local folder":
  // the host writes the bytes, so the page never carries them.
  transfer: '/api/dsh-ssh-workspace/transfer',
  rename: '/api/dsh-ssh-workspace/rename',
  deleteEntry: '/api/dsh-ssh-workspace/delete',
  mkdir: '/api/dsh-ssh-workspace/mkdir',
  // Creates one EMPTY file; separate from `write-text` because the editor's
  // save contract replaces content described by tokens, and a new file has none.
  createFile: '/api/dsh-ssh-workspace/create-file',
  mutationPolicy: '/api/dsh-ssh-workspace/mutation-policy',
  // The editor's three doors: read one text file (with the tokens a save
  // needs), save the whole buffer, and replace one literal inside it.
  readText: '/api/dsh-ssh-workspace/read-text',
  writeText: '/api/dsh-ssh-workspace/write-text',
  editText: '/api/dsh-ssh-workspace/edit-text',
  selfCheck: '/api/dsh-ssh-workspace/self-check',
  supportBundle: '/api/dsh-ssh-workspace/support-bundle',
}

async function fetchJson (url, init) {
  const res = await fetch(url, init)
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let message = text || res.statusText
    let mismatch
    let unpinned
    try {
      const parsed = JSON.parse(text)
      if (typeof parsed?.error === 'string' && parsed.error !== '') message = parsed.error
      if (parsed?.code === 'hostKeyMismatch' && parsed.mismatch != null) mismatch = parsed.mismatch
      if (parsed?.code === 'hostKeyUnpinned' && parsed.unpinned != null) unpinned = parsed.unpinned
    } catch { /* not a JSON error body */ }
    const error = new Error(message)
    if (mismatch !== undefined) {
      error.code = 'hostKeyMismatch'
      error.mismatch = mismatch
    }
    if (unpinned !== undefined) {
      error.code = 'hostKeyUnpinned'
      error.unpinned = unpinned
    }
    throw error
  }
  return res.json()
}

/**
 * The host-key comparison carried by a refusal, or null for any other
 * failure. Only the structured marker counts: a message that mentions a
 * host key is prose, not something a recovery action may act on.
 *
 * @param {unknown} failure - a thrown Error or a route result body.
 * @returns {object|null} the mismatch payload, when present.
 */
function mismatchOf (failure) {
  return failure?.code === 'hostKeyMismatch' && failure?.mismatch != null ? failure.mismatch : null
}

/**
 * The presented host key carried by a first-connection refusal, or null for
 * any other failure. Only the structured marker counts: prose that mentions
 * a host key is not something a confirmation action may act on.
 *
 * @param {unknown} failure - a thrown Error or a route result body.
 * @returns {object|null} the unpinned payload, when present.
 */
function unpinnedOf (failure) {
  return failure?.code === 'hostKeyUnpinned' && failure?.unpinned != null ? failure.unpinned : null
}

/**
 * Forget the recorded host key for one alias. The server also drops the
 * pooled connection; the next connection re-records what the host presents.
 *
 * @param {string} alias - the host alias the refusal named.
 * @returns {Promise<object>} the route's answer.
 */
async function forgetHostKeyFor (alias) {
  const result = await fetchJson(API.hostForgetKey, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ alias }),
  })
  if (result?.ok !== true) {
    throw new Error(typeof result?.error === 'string' && result.error !== '' ? result.error : 'could not forget the host key')
  }
  return result
}

/**
 * Pin the host key the user just confirmed on first connect. The server
 * records exactly the key type/fingerprint sent here and drops the pooled
 * connection; the caller replays the failed action afterwards.
 *
 * @param {string} alias - the host alias the confirmation names.
 * @param {{keyType: string, fingerprint: string}} presented - the key the user saw.
 * @returns {Promise<object>} the route's answer.
 */
async function trustHostKeyFor (alias, presented) {
  const result = await fetchJson(API.hostTrustKey, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ alias, keyType: presented?.keyType, fingerprint: presented?.fingerprint }),
  })
  if (result?.ok !== true) {
    throw new Error(typeof result?.error === 'string' && result.error !== '' ? result.error : 'could not trust the host key')
  }
  return result
}

/**
 * The in-place recovery card for a refused host key.
 *
 * The recorded and presented fingerprints are shown side by side. Nothing
 * is forgotten on render or on the first click: the button only arms the
 * confirmation, and `onConfirm` runs only after the user confirms with the
 * man-in-the-middle warning on screen.
 */
function HostKeyMismatchCard ({ mismatch, t, busy, error, onConfirm }) {
  // Confirmation belongs to THIS comparison; a different refusal starts
  // unarmed so a previously armed click cannot carry over to a new key.
  const [confirming, setConfirming] = React.useState(false)
  React.useEffect(() => { setConfirming(false) }, [mismatch])
  if (mismatch == null) return null
  const recorded = mismatch.recorded ?? {}
  const presented = mismatch.presented ?? {}
  const recordedAt = Number.isFinite(recorded.recordedAt)
    ? t('hostkey.recordedAt', { when: new Date(recorded.recordedAt).toLocaleString() })
    : null
  return jsxs('div', {
    className: 'sshwsp-status sshwsp-status-err',
    role: 'alert',
    style: { marginTop: 8, padding: '8px 12px', borderRadius: 6, display: 'flex', flexDirection: 'column', gap: 4 },
    children: [
      jsx('div', { children: t('hostkey.title') }),
      jsx('div', { className: 'sshwsp-entry-meta', children: t('hostkey.recorded', { keyType: recorded.keyType ?? '', fingerprint: recorded.fingerprint ?? '' }) }),
      recordedAt !== null && jsx('div', { className: 'sshwsp-entry-meta', children: recordedAt }),
      jsx('div', { className: 'sshwsp-entry-meta', children: t('hostkey.presented', { keyType: presented.keyType ?? '', fingerprint: presented.fingerprint ?? '' }) }),
      !confirming
        ? jsx('button', {
            className: 'sshwsp-btn sshwsp-btn-danger',
            disabled: busy === true,
            onClick: () => setConfirming(true),
            children: t('hostkey.forgetAndRetry'),
          })
        : jsxs('div', {
            style: { display: 'flex', flexDirection: 'column', gap: 4 },
            children: [
              jsx('div', { className: 'sshwsp-warnnote', role: 'status', children: t('hostkey.confirmHint') }),
              jsxs('div', { style: { display: 'flex', gap: 6 }, children: [
                jsx('button', {
                  className: 'sshwsp-btn sshwsp-btn-danger',
                  disabled: busy === true,
                  onClick: onConfirm,
                  children: busy === true ? t('hostkey.forgetting') : t('hostkey.confirmYes'),
                }),
                jsx('button', {
                  className: 'sshwsp-btn',
                  disabled: busy === true,
                  onClick: () => setConfirming(false),
                  children: t('remote.cancel'),
                }),
              ] }),
            ],
          }),
      error != null && error !== '' && jsx('div', { className: 'sshwsp-error', children: String(error) }),
    ],
  })
}

/**
 * The in-place confirmation card for a first connection: the server presented
 * a key that is not on record yet, so nothing was recorded and the connection
 * was refused. The fingerprint is shown for comparison with the remote host
 * (for example `ssh-keygen -lf`), and only an explicit second click pins
 * exactly that fingerprint and replays the failed action.
 */
function HostKeyFirstTrustCard ({ alias, unpinned, t, busy, error, onConfirm }) {
  // Confirmation belongs to THIS presented key; a different refusal starts
  // unarmed so a previously armed click cannot carry over to a new key.
  const [confirming, setConfirming] = React.useState(false)
  React.useEffect(() => { setConfirming(false) }, [unpinned])
  if (unpinned == null) return null
  const presented = unpinned.presented ?? {}
  const shownAlias = typeof alias === 'string' && alias !== '' ? alias : (unpinned.alias ?? '')
  return jsxs('div', {
    className: 'sshwsp-status sshwsp-status-warn',
    role: 'alert',
    style: { marginTop: 8, padding: '8px 12px', borderRadius: 6, display: 'flex', flexDirection: 'column', gap: 4 },
    children: [
      jsx('div', { children: t('hostkey.firstTrustTitle') }),
      shownAlias !== '' && jsx('div', { className: 'sshwsp-entry-meta', children: t('hostkey.firstTrustAlias', { alias: shownAlias }) }),
      jsx('div', { className: 'sshwsp-entry-meta', children: t('hostkey.presented', { keyType: presented.keyType ?? '', fingerprint: presented.fingerprint ?? '' }) }),
      jsx('div', { className: 'sshwsp-entry-meta', children: t('hostkey.firstTrustHint') }),
      !confirming
        ? jsx('button', {
            className: 'sshwsp-btn sshwsp-btn-primary',
            disabled: busy === true,
            onClick: () => setConfirming(true),
            children: t('hostkey.firstTrustAction'),
          })
        : jsxs('div', {
            style: { display: 'flex', flexDirection: 'column', gap: 4 },
            children: [
              jsx('div', { className: 'sshwsp-warnnote', role: 'status', children: t('hostkey.firstTrustConfirmHint') }),
              jsxs('div', { style: { display: 'flex', gap: 6 }, children: [
                jsx('button', {
                  className: 'sshwsp-btn sshwsp-btn-primary',
                  disabled: busy === true,
                  onClick: onConfirm,
                  children: busy === true ? t('hostkey.trusting') : t('hostkey.firstTrustConfirm'),
                }),
                jsx('button', {
                  className: 'sshwsp-btn',
                  disabled: busy === true,
                  onClick: () => setConfirming(false),
                  children: t('remote.cancel'),
                }),
              ] }),
            ],
          }),
      error != null && error !== '' && jsx('div', { className: 'sshwsp-error', children: String(error) }),
    ],
  })
}

/**
 * A JSON request whose HTTP STATUS matters to the caller: returns status
 * and parsed body instead of collapsing failures into an Error, so the
 * editor can recover from a 409 using `current.version`/`current.revision`
 * without a blind reload.
 *
 * @returns {Promise<{status: number, ok: boolean, data: object|undefined}>}
 */
async function requestJson (url, init) {
  const res = await fetch(url, init)
  const text = await res.text().catch(() => '')
  let data
  try { data = text === '' ? undefined : JSON.parse(text) } catch { data = undefined }
  return { status: res.status, ok: res.ok, data }
}

/**
 * Read the diagnostic report's bytes (`text/plain`, not JSON, so `fetchJson`
 * cannot be reused). Shared by copy and open so both use one error path.
 */
async function fetchReportText () {
  const res = await fetch(API.supportBundle)
  if (!res.ok) throw new Error((await res.text().catch(() => '')) || res.statusText)
  return await res.text()
}

// Locale dictionaries live in `client.locale.js`; `apply` awaits that chunk
// and fills these bindings before registering a slot. Stand-ins return the
// key, matching how a missing dictionary renders.

function backdropDismiss (close) {
  return {
    onPointerDown: (event) => {
      event.currentTarget.__sshwspPressed =
        event.button === 0 && event.target === event.currentTarget
    },
    onPointerUp: (event) => {
      const pressed = event.currentTarget.__sshwspPressed === true
      event.currentTarget.__sshwspPressed = false
      if (pressed && event.target === event.currentTarget) close()
    },
  }
}

/**
 * Render a layer on `document.body` instead of its tree position: the
 * sidebar's non-passive wheel listener and the composer's `will-change`
 * containing block break fixed descendants under ancestors. Matches the
 * Host's fixed-overlay contract.
 *
 * @returns {*} the same tree, portalled when a body exists.
 */
function modalLayer (children) {
  if (typeof document === 'undefined' || document.body === null || document.body === undefined) return children
  return createPortal(children, document.body)
}

/**
 * Shared dialog keyboard contract: focus moves into the dialog, returns to
 * the trigger on close, and a real focus trap justifies `aria-modal`.
 */

function focusableWithin (node) {
  if (node === null || node === undefined || typeof node.querySelectorAll !== 'function') return []
  const selector = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',')
  return [...node.querySelectorAll(selector)].filter(element => element.offsetParent !== null || element === document.activeElement)
}

/**
 * Where a menu key moves focus from the current item, extracted so tests can
 * run the arithmetic. `current < 0` means focus is on the trigger:
 * ArrowDown enters at the top, ArrowUp at the bottom.
 *
 * @param {number} current - focused item index, or -1.
 * @returns {number|null} next index, or null for a non-navigation key.
 */
function nextMenuIndex (key, current, count) {
  if (count <= 0) return null
  switch (key) {
    case 'ArrowDown': return current < 0 ? 0 : (current + 1) % count
    case 'ArrowUp': return current < 0 ? count - 1 : (current - 1 + count) % count
    case 'Home': return 0
    case 'End': return count - 1
    default: return null
  }
}

/**
 * Keyboard contract for a `role="menu"` popover: takes focus on open, arrows
 * wrap between items, Home/End jump to the ends, disabled items are skipped.
 * `open` matters because the popover is positioned by a layout effect and
 * renders a commit late; `items` re-runs focus when the row set changes.
 */

const PATH_PREVIEW_DEBOUNCE_MS = 200

/**
 * Turn a typed path draft into the directory to list and the fragment to
 * narrow by. `refresh: false` filters the directory on screen locally;
 * `refresh: true` (trailing slash) lists that directory; `null` means the
 * draft is not absolute.
 *
 * @param {string} draft - the raw input value.
 * @returns {{dir: string, fragment: string, refresh: boolean} | null}
 */
function draftDirectoryTarget (draft, currentDir) {
  const raw = typeof draft === 'string' ? draft.trim() : ''
  if (!raw.startsWith('/')) return null
  // Compare canonicalized: a trailing slash must not make a listed directory
  // look unlisted and re-fetch once per slash.
  const current = typeof currentDir === 'string' ? (currentDir.replace(/\/+$/u, '') || '/') : null
  const trailing = /\/$/u.test(raw)
  const trimmed = raw.replace(/\/+$/u, '')
  // A trailing slash commits a directory, never a prefix to complete.
  if (trailing || trimmed === '') {
    const dir = trimmed === '' ? '/' : trimmed
    return { dir, fragment: '', refresh: dir !== current }
  }
  // A slash-free draft equal to the directory on screen means the user deleted
  // the slash to filter the parent; only a trailing slash marks it settled.
  const cut = trimmed.lastIndexOf('/')
  const dir = cut <= 0 ? '/' : trimmed.slice(0, cut)
  return { dir, fragment: trimmed.slice(cut + 1), refresh: dir !== current }
}

/**
 * Case-insensitive prefix filter for picker completion; rows keep the host's
 * real spelling, only the comparison is forgiving.
 *
 * @returns {Array<{name: string}> | null} the rows to render.
 */
function narrowDirectoryEntries (entries, fragment) {
  if (entries == null || fragment === '') return entries
  const needle = fragment.toLowerCase()
  return entries.filter(entry => entry.name.toLowerCase().startsWith(needle))
}

/**
 * Order a picker listing: directories first, then names (`localeCompare`).
 * The server only sorts when truncating, so every answer is sorted here;
 * files added by "show files" must land below all directories.
 *
 * @returns {Array<object>} a sorted copy.
 */
function sortPickerEntries (entries) {
  return (entries ?? []).slice().sort((a, b) => {
    const rankA = a.type === 'directory' ? 0 : 1
    const rankB = b.type === 'directory' ? 0 : 1
    return rankA - rankB || a.name.localeCompare(b.name)
  })
}

/**
 * Join a directory and child name; `/` must not become `//`, since the
 * server echoes the requested path back to the input and mount button.
 */
function childDirectoryPath (dir, name) {
  return dir === '/' ? `/${name}` : `${directoryPath(dir)}/${name}`
}

/**
 * The directory a path names, without a trailing slash. `path` is the
 * listing's identity and mount target: `/raid/` and `/raid` must not offer
 * two spellings.
 */
function directoryPath (path) {
  const trimmed = String(path).replace(/\/+$/u, '')
  return trimmed === '' ? '/' : trimmed
}

/**
 * How the path input spells a settled directory: a trailing slash means
 * "inside this directory", absence means "fragment to complete in the
 * parent". Deleting the slash is how users say "go back up".
 */
function directoryDraft (path) {
  const dir = directoryPath(path)
  return dir === '/' ? '/' : `${dir}/`
}

/**
 * Keep picker rows in step with the typed path: inside the listed directory
 * the draft narrows rows at frame speed; a draft naming another directory
 * (trailing `/`) refreshes after a typing pause. Non-absolute drafts narrow
 * nothing, so a half-deleted leading `/` cannot blank the dialog.
 */

function capabilityNotes (capabilities, t) {
  const notes = []
  if (capabilities.rg === false) notes.push(t('caps.rg'))
  if (capabilities.git === false) notes.push(t('caps.git'))
  if (capabilities.inotifywait === false) notes.push(t('caps.inotifywait'))
  return notes
}

// The panel lives in `client.panel.js`, loaded lazily for the `main` slot.
// `Suspense` is required: a failed chunk would otherwise reject with no error
// boundary in this bundle and take down the whole plugin surface.

// Built-in pickers register at priority 0; the lowest priority renders, so a
// negative one shadows them while leaving both installed.
const FLOW_PRIORITY = -100

/**
 * The native directory picker, mirroring the built-in occupant: the desktop
 * preload bridge when present, the uiWorkspace service otherwise.
 *
 * @returns {Promise<string|null>} picked path, or null when cancelled.
 */
function makeLocalPicker (ctx) {
  return async () => {
    const desktop = globalThis.__DSH_DIRECTORY_PICKER__
    if (desktop !== undefined) return await desktop.pick()
    const uiWorkspace = ctx.get?.('uiWorkspace')
    if (uiWorkspace == null) throw new Error('no directory picker available on this platform')
    return await uiWorkspace.pickDirectory()
  }
}

// The shipped in-app browser registers a flow occupant, not a picker
// capability, so a browse-only deployment cannot reach it through
// `uiWorkspace.pickDirectory()` (which needs native). A single-kind slot
// renders only one occupant and cannot delegate, so we read the registry's
// raw entries and render that sibling flow component ourselves with this
// hole's conversation — same component, locale and listing calls.
const BROWSE_FLOW_PACKAGE = 'directory-picker-browse'
const BROWSE_FLOW_COMPONENT = 'BrowseDirectoryFlow'

/** Whether one raw slot entry is the shipped in-app browse flow. */
function isBrowseFlowEntry (entry) {
  if (entry == null || typeof entry.component !== 'function') return false
  const registrant = typeof entry.registrant === 'string' ? entry.registrant : ''
  if (registrant.includes(BROWSE_FLOW_PACKAGE)) return true
  return entry.component.name === BROWSE_FLOW_COMPONENT
}

// Cache injected props per registration: `inject()` returns fresh callback
// identities and the browser dialog wires its scans to them, so caching keeps
// this plugin's re-renders from restarting a listing.
const browseFlowCache = new WeakMap()

/**
 * The installed in-app browse flow for one directory-flow hole, or null when
 * this deployment has none (desktop bridge, native-only, or changed shape).
 *
 * @returns {{ component: Function, props: object } | null}
 */
function resolveBrowseFlow (ctx, hole) {
  let entries = []
  try {
    entries = ctx.slots?.entries?.(hole) ?? []
  } catch {
    // A reshaped registry is "no in-app browser", never a crash in the add-workspace flow.
    return null
  }
  const entry = entries.find(isBrowseFlowEntry)
  if (entry === undefined) return null
  if (browseFlowCache.has(entry)) return browseFlowCache.get(entry)
  let resolved = null
  try {
    const props = typeof entry.inject === 'function' ? entry.inject() : {}
    // Only plain injected calls are supported; hook-sourced faces are skipped.
    if (props != null && typeof props === 'object' &&
        props.hooks === undefined && props.keyedHooks === undefined &&
        typeof props.listDirectory === 'function' &&
        typeof props.createDirectory === 'function' &&
        typeof props.t === 'function') {
      resolved = { component: entry.component, props }
    }
  } catch {
    resolved = null
  }
  browseFlowCache.set(entry, resolved)
  return resolved
}

/**
 * Whether the shipped picker in one directory-flow hole is a FORWARDER.
 * DSH 0.2.3's `DirectoryFlowOutlet` renders the composed picker, so looking
 * for the old browse component fails; our own `FlowSlot` is skipped by its
 * `sshwspFlowSlot` marker.
 *
 * @param {object} ctx - plugin context.
 * @param {string} hole - directory-flow slot key.
 * @returns {boolean} true when the hole's occupant forwards to a factory.
 */
function hasForwardingDirectoryFlow (ctx, hole) {
  let entries = []
  try {
    entries = ctx.slots?.entries?.(hole) ?? []
  } catch {
    // A reshaped registry is "no shipped forwarder", never a throw in the add-workspace flow.
    return false
  }
  return entries.some(entry => entry != null &&
    typeof entry.component === 'function' &&
    entry.component.sshwspFlowSlot !== true &&
    entry.component.name === 'DirectoryFlowOutlet')
}

// Flow occupants get no trigger, so remember where the last button press
// landed and open the chooser next to it. Stale presses must not apply.

const FLOW_MENU_WIDTH = 220
/** The add-workspace chooser keeps descriptions, so it keeps more room. */
const FLOW_MENU_WIDTH_ROOMY = 250

// The Host file tree has no seat for plugin gestures, so drag/right-click
// ride delegated listeners: rows carry custom marks, drags carry only the
// custom MIME (never `text/plain`), and references are inserted through the
// session's `insert-reference` event so chips and invalidation match @ mentions.

// The whole Files tree (local or remote); OS drops are intercepted only inside it.
// The file panel owning the tree (header/path label lives outside it but is
// still a drop target); dialogs are excluded in osDropPlan.
// Marks the element an OS drag highlights; document-wide so HMR replacements can clear it.
const TASK_MENU_ATTR = 'data-sshwsp-taskmenu'

/** Referenceable kind of one tree row (`file` | `directory`), or null. */
function rowReferenceKind (row) {
  const kind = row.getAttribute('data-files-entry')
  return kind === 'file' || kind === 'directory' ? kind : null
}

/** The tree's workspace root as its own element reports it (session cwd). */
function treeRootOf (row) {
  const value = row.closest('[data-files-state="tree"]')?.getAttribute('data-files-root')
  return value != null && value !== '' ? value : null
}

/**
 * The live host row for one tree path, or null. Looked up at ACT time because
 * actions run after a re-render may have replaced the node; null is supported
 * (rename falls back to the modal).
 */
function rowOfPath (absPath) {
  const parts = remoteTargetOf(absPath)
  const wanted = parts === null ? absPath : parts.remotePath
  for (const row of document.querySelectorAll(TREE_ROW_SELECTOR)) {
    const path = row.getAttribute('data-files-path')
    if (path === wanted || path === absPath) return row
  }
  return null
}

/** Slash-normalized, trailing-slash-free spelling used to compare roots. */
function normalizeRoot (value) {
  return typeof value === 'string' ? value.replace(/\\/g, '/').replace(/\/+$/, '') : ''
}



/** The @ token for one tree path (relative to root), or null if unrepresentable. */
function mentionToken (absPath, root, isDir) {
  let value = absPath.replace(/\\/g, '/')
  const base = normalizeRoot(root)
  if (base !== '' && value.startsWith(`${base}/`)) value = value.slice(base.length + 1)
  if (value === '') return null
  if (isDir) value += '/'
  if (/[\u0000-\u001f\u007f-\u009f"]/u.test(value)) return null
  if (!/\s/u.test(value)) return `@${value}`
  return isDir ? `@"${value}` : `@"${value}"`
}

/** The chip insert payload the @ picker would build for this path. */
function referenceFor (absPath, mention, isDir) {
  const cut = absPath.replace(/[/\\]+$/, '')
  const slash = Math.max(cut.lastIndexOf('/'), cut.lastIndexOf('\\'))
  const name = cut.slice(slash + 1)
  return {
    source: 'reference',
    ref: mention,
    label: isDir ? `${name}/` : name,
    appearance: isDir ? 'folder' : 'file',
    clipboardText: mention,
  }
}


/**
 * Format a byte count for a completion notice.
 * @param {number} bytes - the count.
 */
function formatBytes (bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value < 0) return ''
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

/**
 * How long a transient notice stays on screen — every kind, successes and
 * failures alike.
 *
 * A failure expires too because the panel has exactly ONE toast: a failure
 * left standing would hide the next message, including the success of the
 * retry that fixed it. Pointer over the notice pauses the clock; leaving
 * restarts the full window.
 */
const TOAST_DISMISS_MS = 7000

/**
 * The one dismissal timer for the DOM-level toast: `notifyUser` and
 * `transferNotice` draw into the same slot, so separate timers would let a
 * stale notice remove the node that replaced it.
 */

function toastDiagnosticText (value) {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value === 'string') return value
  if (value instanceof Error) return value.stack || value.message || String(value)
  if (typeof value === 'object' && typeof value.message === 'string') {
    return value.stack || value.message
  }
  try {
    const json = JSON.stringify(value, null, 2)
    return json === undefined ? String(value) : json
  } catch {
    return String(value)
  }
}

/**
 * Normalise the shapes callers speak into one toast model. Strings are
 * one-line successes; `kind` may be passed separately or live on the object.
 * Only an error may carry a diagnostic code and a retry function.
 *
 * @param {'ok'|'err'|'muted'} [kind] - explicit face (old signature).
 */
function toastModel (input, kind) {
  const source = typeof input === 'string' ? { text: input } : (input ?? {})
  const requested = kind ?? source.kind
  const normalized = requested === 'err' || requested === 'ok' || requested === 'muted' ? requested : 'muted'
  const text = String(source.text ?? source.headline ?? '')
  const code = normalized === 'err'
    ? String(source.code != null && source.code !== '' ? source.code : 'SSHWSP-E-UNEXPECTED')
    : ''
  const detail = normalized === 'err' ? toastDiagnosticText(source.detail ?? source.error) : ''
  const retry = normalized === 'err' && typeof source.retry === 'function' ? source.retry : null
  return { kind: normalized, text, code, detail, retry }
}

/**
 * The exact block the copy button puts on the clipboard: headline, diagnostic
 * code, blank line, raw detail.
 * @returns {string}
 */
function toastCopyText (input) {
  const model = toastModel(input)
  const lines = [model.text]
  if (model.code !== '') lines.push(`[${model.code}]`)
  if (model.detail !== '') lines.push('', model.detail)
  return lines.join('\n')
}

/** Build an error model without repeating the field list at every call site. */
function toastError (text, detail, code, retry) {
  return { kind: 'err', text, detail, code, retry }
}

/** The element that currently holds focus, when the platform has one. */
function focusedElement () {
  if (typeof document === 'undefined') return null
  const active = document.activeElement
  return typeof active === 'object' && active !== null ? active : null
}

/** The action button owned by `target`, walking up to the toast root. Delegation avoids stacking listeners when a retry rewrites the node. */
function toastActionOf (target) {
  let node = target
  while (node !== null && node !== undefined) {
    if (typeof node.getAttribute === 'function' && node.getAttribute('data-toast-action') !== null) return node
    node = node.parent === undefined ? null : node.parent
  }
  return null
}

/** Select the whole detail block (code + raw error) for a manual copy. */
function selectToastDetail (panel) {
  try {
    if (typeof document.createRange !== 'function') return false
    if (typeof window === 'undefined' || window === null || typeof window.getSelection !== 'function') return false
    const selection = window.getSelection()
    if (selection === null || typeof selection.addRange !== 'function') return false
    const range = document.createRange()
    range.selectNodeContents(panel)
    if (typeof selection.removeAllRanges === 'function') selection.removeAllRanges()
    selection.addRange(range)
    return true
  } catch {
    return false
  }
}

/**
 * Copy the whole diagnostic block, or fall back to selecting it. The clipboard
 * is async and permission-gated; a rejected write still leaves a manual path.
 */

const transferQueueListeners = new Set()
/** id -> the live handle the UI uses to ask a worker to stop. */
const transferQueueWorkers = new Map()
function subscribeTransferQueue (listener) {
  if (typeof listener !== 'function') return () => {}
  transferQueueListeners.add(listener)
  return () => { transferQueueListeners.delete(listener) }
}

/** Join a host-supplied directory with a filename, either separator. */
function joinLocalPath (dir, name) {
  const base = String(dir).replace(/[\\/]+$/u, '')
  const sep = base.includes('\\') && !base.includes('/') ? '\\' : '/'
  return `${base}${sep}${name}`
}

/** Read a failed response's JSON error, or the raw text, in one place. */
async function responseErrorText (response) {
  const text = await response.text().catch(() => '')
  try {
    const parsed = JSON.parse(text)
    if (typeof parsed?.error === 'string' && parsed.error !== '') return parsed.error
  } catch { /* not JSON */ }
  return text || `download failed (${response.status})`
}

/**
 * Read a response body into a blob, reporting progress and honouring
 * cancellation between chunks. The anchor path needs the whole blob before
 * handing it to the browser, but can still count bytes as they arrive.
 */
async function readResponseBlob (response, onProgress, isCancelled, signal) {
  if (response.body === null || typeof response.body.getReader !== 'function') {
    if (signal?.aborted === true || isCancelled?.() === true) throw transferCancelledError()
    const buffer = await response.arrayBuffer()
    if (signal?.aborted === true) throw transferCancelledError()
    onProgress?.(buffer.byteLength)
    return new Blob([buffer])
  }
  const reader = response.body.getReader()
  const onAbort = () => { try { reader.cancel() } catch { /* already gone */ } }
  signal?.addEventListener?.('abort', onAbort, { once: true })
  const parts = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (signal?.aborted === true || isCancelled?.() === true) {
        try { await reader.cancel() } catch { /* already gone */ }
        throw transferCancelledError()
      }
      if (done === true) break
      parts.push(value)
      total += value.byteLength
      onProgress?.(total)
    }
  } catch (err) {
    try { await reader.cancel() } catch { /* already gone */ }
    throw err
  } finally {
    signal?.removeEventListener?.('abort', onAbort)
  }
  return new Blob(parts)
}

/** The sentinel a worker throws when the user cancelled it. */
function transferCancelledError () {
  const error = new Error('transfer cancelled')
  error.cancelled = true
  return error
}

/** The sentinel a worker throws when the user paused it. */
function transferPausedError () {
  const error = new Error('transfer paused')
  error.paused = true
  return error
}

/** The verification sentence appended to a success note: a retry re-reads and compares the bytes, so the line states which outcome occurred. */

function pickLocalFiles (onFiles) {
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  input.style.display = 'none'
  input.addEventListener('change', () => {
    const files = Array.from(input.files ?? [])
    input.remove()
    if (files.length === 0) return
    onFiles(files)
  }, { once: true })
  document.body.appendChild(input)
  input.value = ''
  input.click()
}

const transferActionsSlotListeners = new Set()

function subscribeTransferActionsSlot (listener) {
  if (typeof listener !== 'function') return () => {}
  transferActionsSlotListeners.add(listener)
  return () => { transferActionsSlotListeners.delete(listener) }
}

/**
 * Split one path into its remote target, or `null` when it is not remote.
 *
 * A doubled spelling from the Host is folded first: the same join that
 * reaches the fs seam reaches here through row/tool paths, and splitting
 * before folding would report the outer host with an `ssh://` inside the
 * remote path.
 * @returns {{alias: string, remotePath: string} | null} the target parts.
 */
function remoteTargetOf (absPath) {
  const spelling = unfoldRemoteSpelling(absPath)
  if (typeof spelling !== 'string' || !spelling.startsWith('ssh://')) return null
  const match = /^ssh:\/\/([^/]+)(\/.*)$/u.exec(spelling)
  if (match === null) return null
  const [, rawAlias, rawPath] = match
  const segments = []
  for (const segment of rawPath.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return { alias: rawAlias, remotePath: `/${segments.join('/')}` }
}

/**
 * Collapse a remote spelling nested inside another — the Host can join a
 * path to the Session directory — returning the innermost `ssh://` spelling.
 * Mirrors `unfoldRemoteSpelling` in protocol.js (Node-side, not in the
 * browser require set). The LAST nested `/ssh://` decides when its tail is a
 * complete spelling; otherwise the whole value returns unchanged.
 * @returns {string} the innermost spelling, or `absPath` unchanged.
 */
function unfoldRemoteSpelling (absPath) {
  if (typeof absPath !== 'string' || !absPath.startsWith('ssh://')) return absPath
  const cut = absPath.lastIndexOf('/ssh://')
  if (cut === -1) return absPath
  const tail = absPath.slice(cut + 1)
  return /^ssh:\/\/[^/]+\//u.test(tail) ? tail : absPath
}

/**
 * Copy one row's remote path to the clipboard as an `ssh://` spelling (usable
 * in the composer and file tools), not the bare remote path. Reports failure:
 * `navigator.clipboard` needs a secure context and may be refused.
 */

function remoteDirOf (remotePath) {
  const cut = remotePath.replace(/\/+$/u, '').lastIndexOf('/')
  return cut <= 0 ? '/' : remotePath.slice(0, cut)
}

/**
 * Join a remote directory with a relative path; an empty relative path keeps
 * the directory and the root never doubles its slash ('/' + 'a' is '/a').
 */
function joinRemoteDir (base, rel) {
  const root = typeof base === 'string' ? base.replace(/\/+$/u, '') : ''
  const tail = typeof rel === 'string' ? rel.replace(/^\/+|\/+$/gu, '') : ''
  if (tail === '') return root === '' ? '/' : root
  return root === '' ? `/${tail}` : `${root}/${tail}`
}

/** Directory part of a relative upload path: 'a/b/c.txt' is 'a/b', 'c.txt' is ''. */
function relativeDirOf (relPath) {
  const text = typeof relPath === 'string' ? relPath : ''
  const cut = text.lastIndexOf('/')
  return cut < 0 ? '' : text.slice(0, cut)
}

/**
 * Pick a destination FILE, or say why that is not possible here.
 *
 * The picker opens BEFORE the request: `showSaveFilePicker` needs transient
 * user activation, which the first awaited network round trip spends. Asking
 * first also makes cancel cost no bytes and no partial file.
 *
 * @returns {Promise<{kind: 'handle', handle: object}|{kind: 'canceled'}|{kind: 'unsupported'}>}
 */
async function pickFileTarget (suggestedName) {
  const picker = typeof window === 'undefined' ? undefined : window.showSaveFilePicker
  if (typeof picker !== 'function') return { kind: 'unsupported' }
  try {
    const handle = await window.showSaveFilePicker({ suggestedName })
    return { kind: 'handle', handle }
  } catch (err) {
    // AbortError is the user closing the dialog; other refusals are not cancels.
    if (err?.name === 'AbortError') return { kind: 'canceled' }
    return { kind: 'unsupported' }
  }
}

/**
 * Ask the DESKTOP shell for a folder through its preload bridge. Asked
 * before `window.showDirectoryPicker()` because the packaged Electron shell
 * can raise `AbortError` after an accepted dialog; the page picker remains
 * the fallback.
 *
 * @returns {Promise<{kind: 'path', path: string}|{kind: 'canceled'}|{kind: 'unavailable'}|null>}
 *   null = no bridge here; unavailable = bridge refused, try the page picker.
 */
async function pickDesktopFolder () {
  const desktop = typeof globalThis === 'undefined' ? undefined : globalThis.__DSH_DIRECTORY_PICKER__
  if (desktop === undefined || desktop === null || typeof desktop.pick !== 'function') return null
  try {
    const picked = await desktop.pick()
    if (picked === null || picked === undefined) return { kind: 'canceled' }
    return { kind: 'path', path: String(picked) }
  } catch (err) {
    // Native dialogs may reject on cancel; only wording says so. Other failures are unavailable.
    if (/cancel|abort|dismiss/iu.test(err instanceof Error ? err.message : String(err))) return { kind: 'canceled' }
    return { kind: 'unavailable' }
  }
}

/**
 * Pick a destination DIRECTORY for a batch or archive. Order: desktop
 * bridge, `showDirectoryPicker`, host `uiWorkspace.pickDirectory` (returns a
 * path `/transfer` accepts, so bytes never pass through the page). Missing
 * choosers are unsupported, not canceled.
 *
 * @returns {Promise<{kind: 'handle', handle: object}|{kind: 'path', path: string}|{kind: 'canceled'}|{kind: 'unsupported'}>}
 */
async function pickDirTarget (ctx) {
  const desktop = await pickDesktopFolder()
  if (desktop !== null && desktop.kind !== 'unavailable') return desktop
  const picker = typeof window === 'undefined' ? undefined : window.showDirectoryPicker
  if (typeof picker === 'function') {
    try {
      const handle = await window.showDirectoryPicker()
      return { kind: 'handle', handle }
    } catch (err) {
      if (err?.name === 'AbortError') return { kind: 'canceled' }
      // Any other refusal falls through to the host chooser: a policy against
      // the page picker must not leave the user without a destination.
    }
  }
  const folder = await pickHostFolder(ctx)
  if (folder === null) return { kind: 'unsupported' }
  if (folder === false) return { kind: 'canceled' }
  return { kind: 'path', path: folder }
}

/**
 * Ask the HOST service for a folder on this machine (the desktop bridge was
 * already tried by `pickDirTarget`; retrying would pop a second dialog).
 * @returns {Promise<string|false|null>} path, `false` for user cancel, `null` if no chooser.
 */
async function pickHostFolder (ctx) {
  try {
    const uiWorkspace = ctx?.get?.('uiWorkspace')
    if (uiWorkspace === undefined || uiWorkspace === null) return null
    if (typeof uiWorkspace.pickDirectory !== 'function') return null
    const picked = await uiWorkspace.pickDirectory()
    return picked === null || picked === undefined ? false : String(picked)
  } catch (err) {
    // A native cancel may reject; only cancel wording yields false, a real failure null.
    if (/cancel|abort|dismiss/iu.test(err instanceof Error ? err.message : String(err))) return false
    return null
  }
}

/**
 * Stream a response body into a writable file handle. Returns bytes the
 * disk accepted; `close()` commits the file, and failure aborts the
 * writable so a half-written file is never published under the chosen name.
 * @returns {Promise<number>} the byte count written.
 */
async function streamIntoHandle (handle, response, onProgress, isCancelled, signal) {
  // `keepExistingData` stages in a swap file so cancel/failure never truncates
  // the existing file; `truncate` below removes an old longer tail.
  let writable
  try {
    writable = await handle.createWritable({ keepExistingData: true })
  } catch {
    writable = await handle.createWritable()
  }
  let total = 0
  try {
    if (response.body === null || typeof response.body.getReader !== 'function') {
      // Non-streaming response (old engine or stub): a real save without progress.
      if (signal?.aborted === true || isCancelled?.() === true) throw transferCancelledError()
      const buffer = await response.arrayBuffer()
      if (signal?.aborted === true) throw transferCancelledError()
      await writable.write(buffer)
      total = buffer.byteLength
      if (typeof onProgress === 'function') onProgress(total)
    } else {
      const reader = response.body.getReader()
      const onAbort = () => { try { reader.cancel() } catch { /* already gone */ } }
      signal?.addEventListener?.('abort', onAbort, { once: true })
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (signal?.aborted === true || isCancelled?.() === true) {
            try { await reader.cancel() } catch { /* already gone */ }
            throw transferCancelledError()
          }
          if (done === true) break
          await writable.write(value)
          total += value.byteLength
          if (typeof onProgress === 'function') onProgress(total)
        }
      } finally {
        signal?.removeEventListener?.('abort', onAbort)
      }
    }
    if (typeof writable.truncate === 'function') await writable.truncate(total)
    await writable.close()
    return total
  } catch (err) {
    // Abort, not close: discard staged content so the original file survives.
    try { await writable.abort() } catch { /* already closed */ }
    throw err
  }
}

/**
 * Save bytes through the browser's own download flow. This path cannot report
 * whether the file was saved (the browser owns the save dialog), so callers
 * must say "started", never "downloaded". The object URL is revoked on a
 * timer: revoking in the same task as the click cancels the download in Chromium.
 * @param {Blob} blob - the bytes.
 */
function saveViaAnchor (blob, name) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}


/** Queue local files into the directory holding `absPath`: a directory row is its own destination, a file row means its parent. */

function isNetworkFailure (err) {
  const message = err instanceof Error ? err.message : String(err)
  return /failed to fetch|networkerror|load failed|fetch failed/iu.test(message)
}

/**
 * Describe a transfer that died on the wire in actionable terms. `fetch`
 * reports every network failure identically, but elapsed time distinguishes
 * an instant refusal from a server giving up on a slow body; the page's own
 * evidence picks the sentence.
 * @param {number} startedAt - when the request began (ms).
 */

const UPLOAD_CHUNK_BYTES = 2 * 1024 * 1024

/**
 * Why browser uploads travel as base64 in JSON, not as a request body.
 *
 * In the packaged desktop shell (`dsh-app://app/`), a fetch body that is a
 * `File` dies in the network service with `net::ERR_UNEXPECTED` before any
 * handler runs, while JSON bodies work. The raw `POST /upload` route remains
 * server-side but unused: once every upload needs progress and cancellation,
 * the raw body offers neither, and one transport is the honest answer.
 */

function randomHexId (length) {
  const bytes = new Uint8Array(Math.ceil(length / 2))
  crypto.getRandomValues(bytes)
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('').slice(0, length)
}

/**
 * Poll `shouldStop` until it returns true, then call `onStop` once. The
 * returned function is safe to call multiple times and always clears the
 * interval; a missing `setInterval` degrades to a no-op.
 */
function pollUntil (shouldStop, onStop, intervalMs = 150) {
  if (typeof setInterval !== 'function') return () => {}
  let stopped = false
  const timer = setInterval(() => {
    if (stopped) return
    if (!shouldStop()) return
    stopped = true
    clearInterval(timer)
    onStop()
  }, intervalMs)
  return () => {
    if (stopped) return
    stopped = true
    clearInterval(timer)
  }
}

/** Base64 of a byte array, built in slices so a 2 MiB chunk cannot blow the stack. */
function bytesToBase64 (bytes) {
  let binary = ''
  const step = 0x8000
  for (let index = 0; index < bytes.length; index += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(index, index + step))
  }
  return btoa(binary)
}

/**
 * One chunked-JSON request with a single safe retry. Non-final chunks are
 * idempotent at their offset; the final chunk publishes by rename and is not
 * retried, because replaying after a lost success response would find the
 * staging file gone and report failure for a file that did land.
 */
async function postUploadChunk (request) {
  const { signal, ...body } = request
  const maxAttempts = body.final === true || body.abort === true ? 1 : 2
  let retried = false
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetch(API.uploadChunk, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        ...(signal === undefined ? {} : { signal }),
      })
      const text = await response.text().catch(() => '')
      let parsed
      try { parsed = JSON.parse(text) } catch { /* not JSON */ }
      if (!response.ok || parsed?.ok !== true) {
        throw new Error(parsed?.error ?? (text || `upload failed (${response.status})`))
      }
      return parsed
    } catch (err) {
      // A pause/cancel aborted on purpose; never replay bytes the user asked to stop.
      if (signal?.aborted) throw err
      if (!isNetworkFailure(err) || attempt === maxAttempts) {
        if (retried && err !== null && typeof err === 'object') err.retried = true
        throw err
      }
      retried = true
      await new Promise(resolve => setTimeout(resolve, 400))
    }
  }
  throw new Error('upload: unreachable')
}

/** The SHA-256 round constants, shared by the one-shot and streaming forms. */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])
const SHA256_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
])

/** Compress one 64-byte block into the running state, in place. */
function sha256Block (h, w, block, start) {
  for (let i = 0; i < 16; i += 1) w[i] = (block[start + i * 4] << 24) | (block[start + i * 4 + 1] << 16) | (block[start + i * 4 + 2] << 8) | block[start + i * 4 + 3]
  for (let i = 16; i < 64; i += 1) {
    const x = w[i - 15]
    const y = w[i - 2]
    const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)
    const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)
    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
  }
  let a = h[0]; let b = h[1]; let c = h[2]; let d = h[3]
  let e = h[4]; let f = h[5]; let g = h[6]; let hh = h[7]
  for (let i = 0; i < 64; i += 1) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
    const ch = (e & f) ^ (~e & g)
    const t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
    const maj = (a & b) ^ (a & c) ^ (b & c)
    const t2 = (S0 + maj) >>> 0
    hh = g; g = f; f = e; e = (d + t1) >>> 0
    d = c; c = b; b = a; a = (t1 + t2) >>> 0
  }
  h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0
  h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0
}

/** Hex digest of a complete byte array; small inputs only (debug/tests). */
function sha256HexOfBytes (bytes) {
  const h = SHA256_INIT.slice()
  const w = new Uint32Array(64)
  const total = bytes.length
  const paddedLength = ((total + 9 + 63) >> 6) * 64
  const padded = new Uint8Array(paddedLength)
  padded.set(bytes)
  padded[total] = 0x80
  const view = new DataView(padded.buffer)
  const bitLength = total * 8
  view.setUint32(paddedLength - 8, Math.floor(total / 0x20000000))
  view.setUint32(paddedLength - 4, bitLength >>> 0)
  for (let at = 0; at < paddedLength; at += 64) sha256Block(h, w, padded, at)
  let out = ''
  for (const word of h) out += word.toString(16).padStart(8, '0')
  return out
}

/**
 * Stream a File through SHA-256 without holding it in memory: a retry needs
 * the source digest to compare against the host's digest, and a whole-file
 * read would double peak memory on a 1 GiB transfer.
 */
async function sha256HexOfFile (file) {
  const h = SHA256_INIT.slice()
  const w = new Uint32Array(64)
  const buffer = new Uint8Array(64)
  let buffered = 0
  let total = 0
  for (let offset = 0; offset < file.size; offset += 4 * 1024 * 1024) {
    const chunk = new Uint8Array(await file.slice(offset, Math.min(file.size, offset + 4 * 1024 * 1024)).arrayBuffer())
    total += chunk.length
    let index = 0
    if (buffered > 0) {
      const take = Math.min(64 - buffered, chunk.length)
      buffer.set(chunk.subarray(0, take), buffered)
      buffered += take
      index += take
      if (buffered === 64) { sha256Block(h, w, buffer, 0); buffered = 0 }
    }
    while (index + 64 <= chunk.length) { sha256Block(h, w, chunk, index); index += 64 }
    if (index < chunk.length) { buffer.set(chunk.subarray(index), 0); buffered = chunk.length - index }
  }
  const tail = new Uint8Array(buffered < 56 ? 64 : 128)
  tail.set(buffer.subarray(0, buffered))
  tail[buffered] = 0x80
  const view = new DataView(tail.buffer)
  const bitLength = total * 8
  view.setUint32(tail.length - 8, Math.floor(total / 0x20000000))
  view.setUint32(tail.length - 4, bitLength >>> 0)
  for (let at = 0; at < tail.length; at += 64) sha256Block(h, w, tail, at)
  let out = ''
  for (const word of h) out += word.toString(16).padStart(8, '0')
  return out
}

/**
 * The chunked transport: base64 in JSON, published on the last chunk. The
 * staging path comes from `uploadId` so a paused upload can resume; probe
 * and chunks carry the source SHA-256 once computed, reused for publication.
 *
 * @param {string} dir - FINAL parent directory: a dropped folder's relative
 *   path is already folded in by the caller, and `name` stays one segment.
 * @param {File} file - the bytes.
 * @param {string} [hooks.targetName] - destination name when the user renamed this upload; defaults to file.name.
 * @param {(bytes: number) => void} [hooks.onProgress] - bytes accepted.
 */
async function postFileInChunks (alias, dir, file, hooks = {}) {
  const total = typeof file.size === 'number' && Number.isFinite(file.size) ? file.size : 0
  // A per-file rename from the upload conflict dialog only changes the
  // remote name; the local bytes, source identity and resume staging stay
  // keyed to the same file and uploadId.
  const targetName = typeof hooks?.targetName === 'string' && hooks.targetName !== '' ? hooks.targetName : file.name
  const isCancelled = typeof hooks?.isCancelled === 'function' ? hooks.isCancelled : () => false
  const isPaused = typeof hooks?.isPaused === 'function' ? hooks.isPaused : () => false
  const onProgress = typeof hooks?.onProgress === 'function' ? hooks.onProgress : () => {}
  const uploadId = typeof hooks?.uploadId === 'string' && hooks.uploadId !== '' ? hooks.uploadId : randomHexId(32)
  const identity = typeof hooks?.identity === 'string' && hooks.identity !== '' ? hooks.identity : `${total}:0`
  const attempt = Number.isInteger(hooks?.attempt) && hooks.attempt > 0 ? hooks.attempt : 0
  const resume = hooks?.resume === true
  // `onConflict` rides only when a policy decision was made; the server default applies when absent.
  const base = {
    alias,
    path: dir,
    name: targetName,
    uploadId,
    identity,
    totalBytes: total,
    ...(typeof hooks?.onConflict === 'string' && hooks.onConflict !== '' ? { onConflict: hooks.onConflict } : {}),
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const signal = controller?.signal
  // Poll cancellation/pause so a 2 MiB chunk request aborts promptly instead of after it returns.
  const stopPolling = pollUntil(
    () => isCancelled() || isPaused(),
    () => { try { controller?.abort() } catch { /* already gone */ } },
    100,
  )
  let offset = 0
  let restarted = null
  let sourceSha256 = null
  try {
    if (attempt > 0 || resume) {
      // One streaming pass supplies the source fingerprint for digest-based resume; a failure fails loudly.
      sourceSha256 = await sha256HexOfFile(file)
      const probe = await postUploadChunk({ ...base, probe: true, sha256: sourceSha256, ...(signal === undefined ? {} : { signal }) })
      const held = Number(probe?.offset)
      if (Number.isFinite(held) && held > 0) offset = Math.min(total, Math.max(0, Math.trunc(held)))
      if (probe?.resume !== true && probe?.discarded === true && typeof probe?.reason === 'string') restarted = probe.reason
      if (offset > 0) onProgress(offset)
    }
    for (;;) {
      if (isCancelled()) throw transferCancelledError()
      if (isPaused()) throw transferPausedError()
      const end = Math.min(total, offset + UPLOAD_CHUNK_BYTES)
      const data = bytesToBase64(new Uint8Array(await file.slice(offset, end).arrayBuffer()))
      const final = end >= total
      const request = { ...base, offset, data, final, ...(sourceSha256 === null ? {} : { sha256: sourceSha256 }) }
      if (final && attempt > 0) request.verify = true
      const parsed = await postUploadChunk(signal === undefined ? request : { ...request, signal })
      if (final) {
        onProgress(total)
        return { parsed, restarted }
      }
      offset = end
      onProgress(offset)
    }
  } catch (err) {
    // Pause keeps the staged prefix for resume; cancel discards it so no .dsh-up-* part remains.
    if (err?.cancelled === true) {
      try { await postUploadChunk({ ...base, offset: 0, data: '', final: false, abort: true }) } catch { /* ignore */ }
      throw err
    }
    if (controller?.signal.aborted === true) {
      if (isCancelled()) {
        try { await postUploadChunk({ ...base, offset: 0, data: '', final: false, abort: true }) } catch { /* ignore */ }
        throw transferCancelledError()
      }
      if (isPaused()) throw transferPausedError()
    }
    throw err
  } finally {
    stopPolling()
  }
}

/**
 * Ask DSH's file panel to re-list after an out-of-band write by clicking
 * `data-files-reload`. Never `data-files-auto-refresh`, which toggles a setting.
 */
function refreshFilesPanel () {
  try {
    for (const button of document.querySelectorAll('[data-files-reload]')) {
      if (button instanceof HTMLElement) button.click()
    }
  } catch { /* decoration must never break the app */ }
}

/** The display name of the last path segment, tolerant of both separators. */
function entryNameOf (target) {
  if (typeof target !== 'string' || target === '') return ''
  const tail = target.replace(/[\\/]+$/u, '')
  const cut = Math.max(tail.lastIndexOf('/'), tail.lastIndexOf('\\'))
  return cut < 0 ? tail : tail.slice(cut + 1)
}

async function mutationPolicyOf (claim) {
  try {
    const query = new URLSearchParams()
    if (typeof claim?.sessionId === 'string' && claim.sessionId !== '') query.set('sessionId', claim.sessionId)
    if (typeof claim?.root === 'string' && claim.root !== '') query.set('root', claim.root)
    const data = await fetchJson(`${API.mutationPolicy}?${query.toString()}`)
    return {
      mode: typeof data?.mode === 'string' && data.mode !== '' ? data.mode : null,
      sessionFound: data?.sessionFound === true,
      readOnly: data?.readOnly === true,
      readOnlyReason: typeof data?.readOnlyReason === 'string' ? data.readOnlyReason : null,
    }
  } catch {
    return null
  }
}

/** The element an inline rename editor should cover: the row's NAME. */
function renameAnchorOf (row) {
  const button = row.querySelector('button')
  if (button === null) return row
  // Name is the last non-empty span in the row button; never keyed off hashed
  // host class names, which a restyle would silently move.
  const kids = [...button.children]
  for (let at = kids.length - 1; at >= 0; at -= 1) {
    const el = kids[at]
    if (el.tagName === 'SPAN' && String(el.textContent ?? '') !== '') return el
  }
  return button
}

/** How many entries a delete confirmation counts before it says "and more". */
const DELETE_COUNT_LIMIT = 200
/** Concurrent listings while counting; four keeps one confirmation snappy. */
const DELETE_COUNT_CONCURRENCY = 4
/** The largest page the listing route will return. */
const DELETE_COUNT_PAGE = 2000

/** One remote directory listing, only for counting what a delete removes. */
async function listRemoteForCount (parts) {
  const query = `?alias=${encodeURIComponent(parts.alias)}&path=${encodeURIComponent(parts.remotePath)}&limit=${DELETE_COUNT_PAGE}`
  const data = await fetchJson(`${API.ls}${query}`)
  return Array.isArray(data?.entries) ? data.entries : []
}

/**
 * Count what a delete is about to remove before the dialog states it. Walks
 * the panel's listing BFS up to {@link DELETE_COUNT_LIMIT} entries; a
 * symlink counts as one and is never entered. Local directories are not
 * counted; failures set `failed` rather than throwing.
 *
 * @param {(counts: object) => void} [onProgress] - called after each listing that added something.
 */
async function countDeleteContents (items, onProgress) {
  const counts = { files: 0, dirs: 0, truncated: false, localUnknown: false, failed: false }
  const pending = []
  let scanned = 0
  for (const item of Array.isArray(items) ? items : []) {
    if (item?.isDir !== true) { counts.files += 1; continue }
    counts.dirs += 1
    const parts = remoteTargetOf(item.path)
    if (parts === null) { counts.localUnknown = true; continue }
    pending.push(parts)
  }
  const room = () => !counts.truncated && scanned < DELETE_COUNT_LIMIT
  let cursor = 0
  const worker = async () => {
    while (cursor < pending.length) {
      const dir = pending[cursor]
      cursor += 1
      let entries
      try {
        entries = await listRemoteForCount(dir)
      } catch {
        counts.failed = true
        continue
      }
      for (const entry of entries) {
        if (!room()) break
        scanned += 1
        if (entry?.type === 'directory' && typeof entry.name === 'string') {
          counts.dirs += 1
          pending.push({ alias: dir.alias, remotePath: dir.remotePath === '/' ? `/${entry.name}` : `${dir.remotePath}/${entry.name}` })
        } else {
          counts.files += 1
        }
      }
      if (scanned >= DELETE_COUNT_LIMIT) counts.truncated = true
      if (typeof onProgress === 'function') onProgress(counts)
    }
  }
  const width = Math.min(DELETE_COUNT_CONCURRENCY, Math.max(1, pending.length))
  await Promise.all(Array.from({ length: width }, worker))
  return counts
}

/**
 * The delete confirmation: scope, name list and counts from the same `items`
 * array the delete runs over. It opens IMMEDIATELY — counting a deep tree can
 * take minutes — with counts refined in place when the walk finishes. The
 * batch runs sequentially.
 */

const MENU_GLYPH_PATHS = {
  addToTask: [
    'M3.5 2.5h9a1 1 0 011 1v7a1 1 0 01-1 1H8.5l-2.5 2v-2H3.5a1 1 0 01-1-1v-7a1 1 0 011-1z',
    'M8 4.5v4.5',
    'M5.75 6.75h4.5',
  ],
  copy: [
    'M10.5 4.5V4a1.5 1.5 0 00-1.5-1.5H4A1.5 1.5 0 002.5 4v5A1.5 1.5 0 004 10.5h.5',
    'M5.5 5.5h7a1 1 0 011 1v6a1 1 0 01-1 1h-7a1 1 0 01-1-1v-6a1 1 0 011-1z',
  ],
  rename: [
    'M11.3 2.7l2 2L5.5 12.5 2.8 13.2l.7-2.7L11.3 2.7z',
    'M10 4l2 2',
  ],
  delete: [
    'M3 4.5h10',
    'M6.2 4.5V3.4a.9.9 0 01.9-.9h1.8a.9.9 0 01.9.9v1.1',
    'M4.3 4.5l.5 8.4a1.4 1.4 0 001.4 1.3h3.6a1.4 1.4 0 001.4-1.3l.5-8.4',
    'M6.5 7.4v4.2',
    'M9.5 7.4v4.2',
  ],
  newFolder: [
    'M2.5 4.5a1 1 0 011-1h3l1.5 1.5h3.5a1 1 0 011 1v5.5a1 1 0 01-1 1h-8a1 1 0 01-1-1v-7z',
    'M8 7v4',
    'M6 9h4',
  ],
  // Same plus the folder glyph carries, so both creation actions read as one
  // family; createMenuIcon falls back to `file` when a glyph is missing.
  newFile: [
    'M4 2h5.5L13 5.5V13a1 1 0 01-1 1H4a1 1 0 01-1-1V3a1 1 0 011-1z',
    'M9.5 2v3.5H13',
    'M8 8v4',
    'M6 10h4',
  ],
  file: ['M4 2h5.5L13 5.5V13a1 1 0 01-1 1H4a1 1 0 01-1-1V3a1 1 0 011-1z', 'M9.5 2v3.5H13'],
}

/** A hairline rule between the reference action and the transfer actions. */
function createMenuSeparator () {
  const rule = document.createElement('div')
  rule.className = 'sshwsp-menusep'
  rule.setAttribute('role', 'separator')
  return rule
}

/**
 * One ROW-MENU action: single line, icon, 24px row with a 12px label. A
 * disabled item keeps its reason in the native tooltip (a disabled button is
 * not focusable and a second line would not fit).
 */


// The official change-request panel is a keyed occupant of
// `sidebar.right.pane.tab`; chip, title and order live elsewhere, so
// shadowing this cell changes the panel body only. The slot core renders the
// first live entry per key in ascending priority, so a negative priority
// shadows without unregistering; `resolveForgeTab` reads raw entries for that
// reason. 0.3.0 split the tab ids into `.../review` and `.../changes` (the
// review body is a thin factory-slot shell); we register under every known
// official key, one of which is inert depending on the Host build.
const FORGE_TAB_KEYS = [
  '@deepseek-ai/dsh-experimental-client-ui-forge',
  '@deepseek-ai/dsh-experimental-client-ui-forge/review',
]
const FORGE_TAB_SHADOW_PRIORITY = -100
// This seat declares NO locale namespace: the renderer builds `t` from the
// ENTRY's namespace, and the forge package's differs from TAB_ID. Declaring
// one gave the official panel raw keys; official copy binds from the official
// namespace, ours travels separately as `ourT`.
const BROWSE_LIST_LIMIT = 2000
/** Grace before an unusable official entry withdraws this shadow. */
const FORGE_TAB_GRACE_MS = 5000

// Disposer of our shadow registration, so the fail-safe can hand the cell back.

/**
 * Whether one raw slot registration is the forge tab body for one key.
 * @param {object|null|undefined} entry - a raw slot registration.
 * @param {string} key - the official tab id (one of FORGE_TAB_KEYS).
 */
function isForgeTabEntry (entry, key) {
  return entry !== null && entry !== undefined &&
    entry.options?.key === key &&
    typeof entry.component === 'function'
}

/**
 * The installed official tab body, or null. Resolved lazily per render, not at
 * registration: every occupant's `inject` runs in load order, so the official
 * entry may not exist yet when we register.
 */

// Cache injected props per registration and per Session: `tabFace` returns
// fresh callback identities, so per-render calls would restart subscriptions.
const forgeFaceCache = new WeakMap()

/**
 * The official entry's injected props for one Session, or null.
 * Kept unmodified (still with `hooks`); splitForgeFace converts at render.
 */
function forgeFaceOf (entry, sessionId) {
  if (entry === null || entry === undefined || typeof entry.inject !== 'function') return null
  let bySession = forgeFaceCache.get(entry)
  if (bySession === undefined) {
    bySession = new Map()
    forgeFaceCache.set(entry, bySession)
  }
  if (bySession.has(sessionId)) return bySession.get(sessionId)
  let face = null
  try {
    face = entry.inject(sessionId)
  } catch {
    face = null
  }
  bySession.set(sessionId, face)
  return face
}

/**
 * Split an official face into plain props and hook sources (the renderer
 * converts `hooks` to `use<Name>`); the plain half passes through. A
 * non-empty `keyedHooks` means changed shape, so return null rather than guess.
 */
function splitForgeFace (face) {
  if (face === null || face === undefined || typeof face !== 'object') return null
  const { hooks, keyedHooks, ...rest } = face
  if (keyedHooks !== undefined && keyedHooks !== null && Object.keys(keyedHooks).length > 0) return null
  return { rest, hooks: hooks ?? {} }
}

/**
 * Whether a split face carries every hook source the official panel reads
 * (`panel`, `host`, `locale`). A missing one means a changed package; treating
 * it as unusable routes through withdraw-the-shadow instead of crashing.
 */
function isUsableForgeSplit (split) {
  if (split === null) return false
  return ['panel', 'host', 'locale'].every((name) => {
    const source = split.hooks[name]
    return source !== null && source !== undefined &&
      typeof source.subscribe === 'function' &&
      typeof source.getSnapshot === 'function'
  })
}

/**
 * Whether the SEAT hands this entry the tab hook the official panel calls.
 *
 * `useTabInfo` comes from the sidebar's `inject: { hooks: { tabInfo } }` on the
 * seat, not from the official entry's face, and we forward it. A future Host
 * that drops the seat hook would still pass `isUsableForgeSplit`, then the
 * official component would throw on first render and leave the cell dry.
 * Checking here keeps the failure inside this entry.
 */
function hasSlotTabHook (props) {
  return props !== null && typeof props === 'object' && typeof props.useTabInfo === 'function'
}

/**
 * The copy seat the OFFICIAL panel must be rendered with: the renderer
 * builds `t` from the namespace the entry declares, and forwarding our `t`
 * made the official panel paint raw keys. `locale.bind(ns)` resolves the
 * active language per call, so no subscription is needed.
 * @returns {Function|null} the official `t`, or null.
 */

function officialTranslateSeat (ctx, entry) {
  const namespace = entry?.locale
  if (typeof namespace !== 'string' || namespace === '') return null
  try {
    const bound = ctx?.locale?.bind?.(namespace)
    return typeof bound === 'function' ? bound : null
  } catch {
    // A face that cannot bind this namespace is absent; a broken dictionary must never crash the tab.
    return null
  }
}

/**
 * The selector-hook shape the renderer hands to an entry: each source is a
 * hook FUNCTION (`usePanel(selector)`), not a snapshot, so this wrapper must
 * hand the official component the same shape or it crashes on first render.
 * The renderer uses `use-sync-external-store`'s selector shim, unavailable in
 * this bundle's require set; we layer the selector on plain
 * `useSyncExternalStore` (correct, at most one extra render when a selector
 * would return an equal object; the forge panel returns snapshots or primitives).
 */
const forgeHookCache = new WeakMap()

/** Identity selector, matching the renderer's omitted-selector behavior. */
function identity (value) { return value }

/**
 * One source's selector hook, cached by source identity so the hook reference
 * is stable across renders and does not resubscribe on every redraw. An
 * `equal` comparator is accepted for signature compatibility but not applied.
 */

/**
 * The hook handed over when no source exists: still a function so the
 * panel's call shape never changes; returns undefined.
 */
function absentForgeHook (selector) {
  return (typeof selector === 'function' ? selector : identity)(undefined)
}

/**
 * The official change-request body with our recent-commit strip underneath.
 * Official props, face and behaviours pass through verbatim (refresh,
 * reconnect, actions, scroll); only the strip is ours.
 */

// The compensation in `lib/surface/ownership.js` repairs the host session
// index and re-announces workspace membership, but the browser's session list
// is a pull taken at connect, so an open page keeps a stale list. Watch for a
// finished repair pass and request one fresh `sessions.refresh()`; refresh is
// single-flight and may reuse a pre-repair pull or fail, so a missing claimed
// id buys another attempt. All best-effort: missing services or failing
// routes end quietly instead of polling for the life of the page.

/** First look, after the page's own baseline pull has had time to settle. */
const CATCH_UP_FIRST_MS = 400
/** Steady-state interval while a pass is still running, or has not started. */
const CATCH_UP_MAX_MS = 2000
/** Wait after a pull before asking whether it actually answered the question. */
const CATCH_UP_SETTLE_MS = 800
/** Pulls allowed in total: the first, then one per still-unlisted member batch. */
const CATCH_UP_ATTEMPTS = 3
/** How long catch-up keeps looking from apply. The pass itself is bounded (10 s list, 45 s rebuild, 60 s claims); a pass that never finishes is the panel's to report, not a reason to poll forever. */
const CATCH_UP_DEADLINE_MS = 150000

/**
 * Whether a finished ownership pass repaired something the browser must
 * re-read. `stage` is written while the pass runs, so only `done` is a
 * verdict; `indexRebuilt === 'reindexed'`, `reclaimed > 0` or `published > 0`
 * warrants a re-pull.
 */
function needsSessionRelist (ownership) {
  if (ownership === null || typeof ownership !== 'object') return false
  if (ownership.stage !== 'done') return false
  if (ownership.indexRebuilt === 'reindexed') return true
  if (Number(ownership.reclaimed) > 0) return true
  if (Number(ownership.published) > 0) return true
  return false
}

/**
 * Ask the session store for one fresh baseline. Never awaited (rendering must
 * not wait); the rejected promise is drained so a convenience never surfaces
 * as an unhandled rejection.
 * @returns {boolean} true when a refresh was actually requested.
 */
function relistSessions (ctx) {
  try {
    const sessions = ctx?.get?.('sessions')
    if (typeof sessions?.refresh !== 'function') return false
    const pending = sessions.refresh()
    if (pending !== null && typeof pending?.then === 'function') pending.then(() => {}, () => {})
    return true
  } catch { /* a host without the service keeps whatever list it has */ return false }
}

/**
 * Count sessions a remote workspace claims that the browser list cannot answer.
 * `pending` or unreadable stores report 0, which ends catch-up instead of
 * polling something unmeasurable.
 * @returns {number} missing claimed ids; 0 when unknowable.
 */
function missingGroupedSessions (ctx) {
  try {
    const list = ctx?.get?.('sessions')?.list?.getSnapshot?.()
    const items = ctx?.get?.('workspaces')?.list?.getSnapshot?.()?.items
    if (list?.phase === 'pending' || !Array.isArray(items)) return 0
    const byId = list?.byId
    if (byId === null || typeof byId !== 'object') return 0
    let missing = 0
    for (const item of items) {
      if (typeof item?.path !== 'string' || !item.path.startsWith('ssh://')) continue
      for (const id of Array.isArray(item.sessionIds) ? item.sessionIds : []) {
        if (typeof id === 'string' && id !== '' && !Object.hasOwn(byId, id)) missing += 1
      }
    }
    return missing
  } catch { return 0 }
}

/**
 * Watch `/status` for a finished repair pass, then re-pull the session list.
 * One instance per `apply`, so the once-per-pass latch is the closure's own;
 * `stop()` must end polling and settle timers or a disabled plugin keeps fetching.
 */
function createSessionCatchUp (ctx) {
  let started = false
  let stopped = false
  let timer = null
  let attempts = 0
  let deadline = 0
  let wait = CATCH_UP_FIRST_MS

  const stop = () => {
    stopped = true
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const schedule = (run, ms) => {
    timer = setTimeout(run, ms)
  }

  /** Count what the pull still cannot answer, and pull again while that helps. */
  const settle = () => {
    timer = null
    if (stopped) return
    const missing = missingGroupedSessions(ctx)
    if (missing === 0 || attempts >= CATCH_UP_ATTEMPTS || Date.now() >= deadline) {
      stop()
      return
    }
    attempts += 1
    relistSessions(ctx)
    schedule(settle, CATCH_UP_SETTLE_MS)
  }

  /** Poll `/status` until a pass that repaired something has finished. */
  const awaitPass = async () => {
    timer = null
    if (stopped) return
    let ownership = null
    try {
      ownership = (await fetchJson(API.status))?.ownership ?? null
    } catch { /* status unavailable: keep looking until the deadline */ }
    if (stopped) return
    if (needsSessionRelist(ownership)) {
      attempts = 1
      relistSessions(ctx)
      schedule(settle, CATCH_UP_SETTLE_MS)
      return
    }
    if (Date.now() >= deadline) {
      stop()
      return
    }
    wait = Math.min(Math.round(wait * 1.6), CATCH_UP_MAX_MS)
    schedule(awaitPass, wait)
  }

  const start = () => {
    if (started) return
    started = true
    deadline = Date.now() + CATCH_UP_DEADLINE_MS
    schedule(awaitPass, CATCH_UP_FIRST_MS)
  }

  return { start, stop }
}

/**
 * A local identity for one UI operation. `begin()` invalidates the previous
 * operation; async completions check `isCurrent()` before touching UI, and
 * the controller owns an AbortController cut at the same boundary.
 * @returns {{begin: () => object, cancel: () => void}}
 */
function createOperationController () {
  let current = 0
  let abort = null
  const cancel = () => {
    current += 1
    try { abort?.abort() } catch { /* already gone */ }
    abort = null
  }
  return {
    begin () {
      cancel()
      const id = current
      abort = typeof AbortController === 'function' ? new AbortController() : null
      return {
        id,
        signal: abort?.signal,
        isCurrent: () => current === id,
        end: () => { if (current === id) abort = null },
      }
    },
    cancel,
  }
}

const PANEL_ID = 'ssh-workspace'
const PANEL_ORDER = 45

// ---------------------------------------------------------------------------
// The surface. The bundle destructures exactly these names in `loadBootChunks()`,
// and `tests/client/client-chunk-smoke.mjs` asserts both lists agree; a missing name
// is `undefined` at first click, not a load error.

export {
  CHUNK,
  API,
  BROWSE_LIST_LIMIT,
  DELETE_COUNT_LIMIT,
  FLOW_MENU_WIDTH,
  FLOW_MENU_WIDTH_ROOMY,
  FLOW_PRIORITY,
  FORGE_TAB_GRACE_MS,
  FORGE_TAB_KEYS,
  FORGE_TAB_SHADOW_PRIORITY,
  HostKeyMismatchCard,
  HostKeyFirstTrustCard,
  MENU_GLYPH_PATHS,
  PANEL_ID,
  PANEL_ORDER,
  PATH_PREVIEW_DEBOUNCE_MS,
  TASK_MENU_ATTR,
  TOAST_DISMISS_MS,
  absentForgeHook,
  backdropDismiss,
  capabilityNotes,
  childDirectoryPath,
  countDeleteContents,
  createMenuSeparator,
  createOperationController,
  createSessionCatchUp,
  directoryDraft,
  directoryPath,
  draftDirectoryTarget,
  entryNameOf,
  fetchJson,
  fetchReportText,
  requestJson,
  focusableWithin,
  focusedElement,
  forgeFaceOf,
  forgeHookCache,
  forgetHostKeyFor,
  trustHostKeyFor,
  formatBytes,
  hasSlotTabHook,
  identity,
  isForgeTabEntry,
  isNetworkFailure,
  isUsableForgeSplit,
  joinLocalPath,
  joinRemoteDir,
  makeLocalPicker,
  mentionToken,
  mismatchOf,
  unpinnedOf,
  modalLayer,
  mutationPolicyOf,
  narrowDirectoryEntries,
  nextMenuIndex,
  normalizeRoot,
  officialTranslateSeat,
  pickDirTarget,
  pickFileTarget,
  pickLocalFiles,
  pollUntil,
  postFileInChunks,
  postUploadChunk,
  randomHexId,
  readResponseBlob,
  referenceFor,
  refreshFilesPanel,
  relativeDirOf,
  remoteDirOf,
  remoteTargetOf,
  renameAnchorOf,
  hasForwardingDirectoryFlow,
  resolveBrowseFlow,
  responseErrorText,
  rowOfPath,
  rowReferenceKind,
  saveViaAnchor,
  selectToastDetail,
  sortPickerEntries,
  splitForgeFace,
  streamIntoHandle,
  subscribeTransferActionsSlot,
  subscribeTransferQueue,
  toastActionOf,
  toastCopyText,
  toastError,
  toastModel,
  transferActionsSlotListeners,
  transferCancelledError,
  transferPausedError,
  transferQueueListeners,
  transferQueueWorkers,
  treeRootOf,
  unfoldRemoteSpelling,
}

export { COMPOSER_CARD_SELECTOR, DRAG_MIME, OS_TREE_SELECTOR, TREE_ROW_SELECTOR } from './selectors.js'
export { TREE_BODY_SELECTOR, applyTreeSelection, blankMenuScopeOf, clearOsDropHighlight, clearTreeTextSelection, dragPayloadFrom, dropFolderNames, dropOffsetFromEvent, dropPointFromEvent, filesTransferOf, firstClaim, focusSoleComposer, focusTreeCursor, hideDropCaret, localBlankTargetOf, osDropPlan, readComposerRoot, rememberTreeSelection, resolveComposerTarget, resolveTargets, resolveTreeAnchor, setOsDropHighlight, showDropCaret, treeAnchorPath, treeContainerOf, treeRootOfContainer, treeRowModel, treeRowSelectable, treeScopeKeyOf, treeSelectableRows, treeSelectedItems, treeSelectionContainers, treeSelectionScopes, treeSelectionStates, treeSessionOfContainer, walkDroppedTree } from './os-drop.js'
