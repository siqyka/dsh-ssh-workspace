import {
  translate,
} from './18-apply.js'
import {
  TOAST_DISMISS_MS,
  entryNameOf,
  focusSoleComposer,
  focusedElement,
  mentionToken,
  normalizeRoot,
  readComposerRoot,
  referenceFor,
  resolveComposerTarget,
  selectToastDetail,
  toastActionOf,
  toastCopyText,
  toastError,
  toastModel,
} from './bindings.js'

export {
  addPathsToTask,
  notifyUser,
  transferNotice,
}

// =========================================================================
// Composer file bridge (drag / right-click → @ reference)
// =========================================================================
function addPathsToTask (ctx, items, root, card = null, at = null) {
  const target = resolveComposerTarget(ctx)
  if (target === null) {
    notifyUser(toastError(translate('mention.noComposer'), 'no visible composer input', 'SSHWSP-E-MENTION-COMPOSER'))
    return false
  }
  // Relative only when the tree stands on the composer's own root; any
  // other spelling stays absolute, which the Host resolves as it stands.
  const rootKey = normalizeRoot(root)
  const base = rootKey !== '' && rootKey === normalizeRoot(readComposerRoot(ctx, target.sessionId)) ? root : null
  const seen = new Set()
  const wanted = []
  for (const item of Array.isArray(items) ? items : []) {
    if (item === null || typeof item !== 'object' || typeof item.path !== 'string' || item.path === '') continue
    if (seen.has(item.path)) continue
    seen.add(item.path)
    wanted.push({ path: item.path, isDir: item.isDir === true })
  }
  if (wanted.length === 0) return false
  // `at` positions only the first reference attempt; later chips use the
  // live caret after the previous chip. Zero is valid; null means unset.
  let pendingAt = at !== null && Number.isInteger(at) && at >= 0 ? at : null
  let added = 0
  const failures = []
  for (const item of wanted) {
    const mention = mentionToken(item.path, base, item.isDir)
    if (mention === null) {
      failures.push({ name: entryNameOf(item.path), reason: 'unrepresentable' })
      continue
    }
    const reference = referenceFor(item.path, mention, item.isDir)
    let baseSpan = null
    try {
      baseSpan = target.actions.captureInsertion()
    } catch {
      baseSpan = null
    }
    // Only the first attempt consumes `at`. The span must be built once and
    // reused by the text fallback: re-capturing after a rejected chip would
    // read the post-drag caret (the document end) and quietly undo the point.
    const span = pendingAt === null || baseSpan === null
      ? baseSpan
      : { draftRev: baseSpan.draftRev, start: pendingAt, end: pendingAt }
    const usedAt = pendingAt !== null
    let applied = false
    try {
      applied = target.actx.bail(target.actx, 'slash/input-insert-reference', { reference, span }) === true
    } catch {
      applied = false
    }
    if (!applied) {
      try {
        applied = target.actions.insertText(`${mention} `, span) !== false
      } catch {
        applied = false
      }
    }
    if (usedAt) pendingAt = null
    if (applied) added += 1
    else failures.push({ name: entryNameOf(item.path), reason: 'insert' })
  }
  if (added > 0) focusSoleComposer(card)
  if (failures.length === 0) return true
  const names = failures.slice(0, 3).map(item => item.name).join('、')
  if (added === 0) {
    const unrepresentable = failures.every(item => item.reason === 'unrepresentable')
    notifyUser(toastError(
      translate(unrepresentable ? 'mention.unrepresentable' : 'mention.insertFail'),
      names,
      unrepresentable ? 'SSHWSP-E-MENTION-PATH' : 'SSHWSP-E-MENTION-INSERT',
    ))
    return false
  }
  notifyUser(translate('mention.addedPartly', { added, failed: failures.length, names }), 'muted')
  return true
}

let domToastTimer = null
/** The node the shared timer currently belongs to. */
let domToastOwner = null
/** Monotonic id for detail panels (`aria-controls` needs a real id). */
let toastIdSeq = 0

/** A translated toast label, or the key itself outside the app shell. */
function toastLabel (key) {
  try {
    return typeof translate === 'function' ? translate(key) : key
  } catch {
    return key
  }
}
/** One action button inside the toast's action row. */
function toastActionButton (action) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'sshwsp-toast-action'
  button.setAttribute('data-toast-action', action)
  button.textContent = toastLabel(`toast.${action}`)
  return button
}

/**
 * Build the fixed child structure once, so retries rewrite the same node
 * instead of replacing it with a second toast.
 */
function toastParts (el) {
  if (el.__sshwspToastParts !== undefined) return el.__sshwspToastParts
  const line = document.createElement('span')
  line.className = 'sshwsp-toast-line'
  const actions = document.createElement('div')
  actions.className = 'sshwsp-toast-actions'
  const details = toastActionButton('details')
  const copy = toastActionButton('copy')
  const retry = toastActionButton('retry')
  details.setAttribute('aria-expanded', 'false')
  const panel = document.createElement('div')
  panel.className = 'sshwsp-toast-detail'
  panel.hidden = true
  panel.id = `sshwsp-toast-detail-${toastIdSeq += 1}`
  details.setAttribute('aria-controls', panel.id)
  const code = document.createElement('span')
  code.className = 'sshwsp-toast-detail-code'
  code.hidden = true
  const pre = document.createElement('pre')
  panel.appendChild(code)
  panel.appendChild(pre)
  const status = document.createElement('span')
  status.className = 'sshwsp-toast-status'
  status.setAttribute('aria-live', 'polite')
  actions.appendChild(details)
  actions.appendChild(copy)
  actions.appendChild(retry)
  el.appendChild(line)
  el.appendChild(actions)
  el.appendChild(panel)
  el.appendChild(status)
  const parts = { line, actions, details, copy, retry, panel, code, pre, status }
  el.__sshwspToastParts = parts
  return parts
}

/** The single paint path for first show, retry, and transfer outcome. */
function renderToast (el, model) {
  const parts = toastParts(el)
  const failure = model.kind === 'err'
  el.className = `sshwsp-toast sshwsp-toast-${failure ? 'err' : model.kind === 'ok' ? 'ok' : 'muted'}`
  el.setAttribute('role', failure ? 'alert' : 'status')
  el.setAttribute('data-toast-kind', model.kind)
  el.tabIndex = 0
  parts.line.textContent = model.text
  parts.actions.hidden = !failure
  const hasDetail = model.code !== '' || model.detail !== ''
  parts.details.hidden = !failure || !hasDetail
  parts.copy.hidden = !failure
  // No safe replay, no button. A disabled Retry would still tell the user
  // the action is somehow retryable and merely unavailable right now.
  parts.retry.hidden = typeof model.retry !== 'function'
  parts.retry.disabled = false
  parts.details.setAttribute('aria-expanded', 'false')
  parts.panel.hidden = true
  parts.code.textContent = model.code === '' ? '' : `[${model.code}]`
  parts.code.hidden = model.code === ''
  parts.pre.textContent = model.detail === '' ? toastLabel('toast.noDetail') : model.detail
  parts.status.textContent = ''
  el.__sshwspToastModel = model
  el.__sshwspToastRetrying = false
  el.__sshwspToastDismissed = false
}
async function copyToast (el) {
  const parts = toastParts(el)
  const model = el.__sshwspToastModel
  let clipboard = null
  try {
    if (typeof navigator !== 'undefined' && navigator !== null) clipboard = navigator.clipboard
  } catch {
    clipboard = null
  }
  try {
    if (clipboard === undefined || clipboard === null || typeof clipboard.writeText !== 'function') {
      throw new Error('clipboard unavailable')
    }
    await clipboard.writeText(toastCopyText(model))
    parts.status.textContent = toastLabel('toast.copied')
  } catch {
    // Reveal the panel BEFORE selecting: a Selection inside a hidden
    // subtree is created but never painted, so the user would see a
    // "selected, press Ctrl+C" message with nothing visibly selected.
    parts.details.setAttribute('aria-expanded', 'true')
    parts.panel.hidden = false
    const selected = selectToastDetail(parts.panel)
    parts.status.textContent = selected
      ? toastLabel('toast.copyFallback')
      : toastLabel('toast.copyFallbackUnselected')
  }
}

/** Toggle the raw diagnostic panel. The clock is deliberately untouched. */
function toggleToastDetails (el) {
  const parts = toastParts(el)
  const opening = parts.panel.hidden === true
  parts.panel.hidden = !opening
  parts.details.setAttribute('aria-expanded', opening ? 'true' : 'false')
}

/**
 * Replay a retryable failure in place. The dismissal clock is not restarted,
 * so retrying does not grant a second full viewing window.
 */
async function retryToast (el) {
  if (el.__sshwspToastRetrying === true) return
  const model = el.__sshwspToastModel
  if (model === undefined || typeof model.retry !== 'function') return
  const parts = toastParts(el)
  el.__sshwspToastRetrying = true
  parts.retry.disabled = true
  parts.status.textContent = toastLabel('toast.retrying')
  try {
    const next = await model.retry()
    if (el.__sshwspToastDismissed === true) return
    if (next === null || next === undefined) {
      parts.status.textContent = ''
      return
    }
    renderToast(el, toastModel(next))
  } catch (err) {
    if (el.__sshwspToastDismissed === true) return
    renderToast(el, toastModel(toastError(toastLabel('toast.retryFail'), err, model.code, model.retry)))
  } finally {
    el.__sshwspToastRetrying = false
    if (el.__sshwspToastDismissed !== true) {
      const current = toastParts(el)
      current.retry.disabled = false
    }
  }
}

/** Remove the toast, restoring focus only if the user had entered it. */
function dismissToast (el, returnFocus) {
  if (el.__sshwspToastDismissed === true) return
  el.__sshwspToastDismissed = true
  if (domToastOwner === el) {
    if (domToastTimer !== null) clearTimeout(domToastTimer)
    domToastTimer = null
    domToastOwner = null
  }
  if (typeof document !== 'undefined') {
    const active = document.activeElement
    const inside = active === el || (typeof el.contains === 'function' && el.contains(active))
    if (inside) {
      if (returnFocus !== null && returnFocus !== undefined &&
          typeof returnFocus.focus === 'function' && returnFocus.isConnected !== false) {
        returnFocus.focus()
      } else if (typeof el.blur === 'function') {
        el.blur()
      }
    }
  }
  el.remove()
}

/**
 * Make a toast dismissible and self-expiring. Hover pauses the timer, and a
 * failure must not steal focus from the user's current input.
 *
 * @param {HTMLElement} el - the notice node, already in the document.
 */
function armToast (el, returnFocus = null) {
  const parts = toastParts(el)
  el.__sshwspToastReturnFocus = returnFocus
  const dismiss = () => dismissToast(el, returnFocus)
  const schedule = () => {
    if (domToastTimer !== null) clearTimeout(domToastTimer)
    domToastOwner = el
    domToastTimer = setTimeout(dismiss, TOAST_DISMISS_MS)
  }

  el.addEventListener('click', (event) => {
    const action = toastActionOf(event.target)
    if (action !== null) {
      if (typeof event.preventDefault === 'function') event.preventDefault()
      if (typeof event.stopPropagation === 'function') event.stopPropagation()
      const name = action.getAttribute('data-toast-action')
      if (name === 'details') toggleToastDetails(el)
      else if (name === 'copy') copyToast(el)
      else if (name === 'retry') retryToast(el)
      return
    }
    if (event.target === el || event.target === parts.line) dismiss()
  })
  el.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      dismiss()
      return
    }
    // Enter belongs to the root only: a button inside handles its own
    // Enter by producing a click, which the branch above routes by action.
    if (event.key === 'Enter' && event.target === el) {
      event.preventDefault()
      dismiss()
    }
  })
  el.addEventListener('mouseenter', () => {
    if (domToastOwner === el && domToastTimer !== null) {
      clearTimeout(domToastTimer)
      domToastTimer = null
    }
  })
  el.addEventListener('mouseleave', () => {
    if (el.__sshwspToastDismissed === true) return
    schedule()
  })
  schedule()
}

/**
 * Show a toast for any gesture, including the React panel.
 *
 * @param {'ok'|'err'|'muted'} [kind] - success, failure, or neither.
 */
function notifyUser (input, kind) {
  if (typeof document === 'undefined' || input == null) return
  const model = toastModel(input, kind)
  if (model.text === '' && model.detail === '') return
  const active = focusedElement()
  let returnFocus = active
  for (const stale of document.querySelectorAll('.sshwsp-toast[data-sshwsp-toast]')) {
    const inside = active !== null &&
      (active === stale || (typeof stale.contains === 'function' && stale.contains(active)))
    if (inside) {
      const oldReturn = stale.__sshwspToastReturnFocus
      if (oldReturn !== null && oldReturn !== undefined &&
          typeof oldReturn.focus === 'function' && oldReturn.isConnected !== false) {
        returnFocus = oldReturn
        oldReturn.focus()
      } else {
        returnFocus = null
      }
    }
    stale.remove()
  }
  const el = document.createElement('div')
  el.setAttribute('data-sshwsp-toast', '1')
  el.className = 'sshwsp-toast'
  renderToast(el, model)
  document.body.appendChild(el)
  armToast(el, returnFocus)
}

/**
 * A transfer notice and its outcome share one element, edited in place:
 * separate toasts would flicker and reset each other's dismissal timer.
 *
 * @returns {{text: (line: string) => void, done: (line: string|object, kind?: 'ok'|'err') => void, failed: (line: string) => void}}
 *   the live handle.
 */
function transferNotice (text) {
  const inert = { text: () => {}, done: () => {}, failed: () => {} }
  if (typeof document === 'undefined' || text == null) return inert
  for (const stale of document.querySelectorAll('.sshwsp-toast[data-sshwsp-toast]')) stale.remove()
  const el = document.createElement('div')
  el.setAttribute('data-sshwsp-toast', '1')
  el.className = 'sshwsp-toast'
  renderToast(el, toastModel({ kind: 'muted', text }))
  document.body.appendChild(el)
  let closed = false
  const turnInto = (input, kind) => {
    if (closed) return
    closed = true
    const fallback = typeof input === 'string' ? 'ok' : undefined
    if (el.isConnected === false) {
      // Another notice replaced this element while the transfer ran. The
      // RESULT still has to be visible; re-rendering a detached node would
      // silently drop it.
      notifyUser(input, kind ?? fallback)
      return
    }
    const model = toastModel(input, kind ?? fallback)
    renderToast(el, model)
    armToast(el, model.kind === 'err' ? focusedElement() : null)
  }
  return {
    text: (line) => { if (!closed && line != null) el.__sshwspToastParts.line.textContent = String(line) },
    done: (input, kind) => turnInto(input, kind),
    failed: (input) => turnInto(input, 'err'),
  }
}
