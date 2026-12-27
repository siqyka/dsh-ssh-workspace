import {
  API,
  formatBytes,
  requestJson,
} from '@shiqyka/dsh-ssh-workspace'
import * as React from 'react'
import { jsx } from 'react/jsx-runtime'
import {
  FileEditorPanel,
} from './editor-panel.js'
import {
  EditIcon,
  FilePagerPanel,
} from './pager.js'

export {
  EDITOR_FONT_MAX,
  EDITOR_FONT_MIN,
  EDITOR_FONT_SIZE_DEFAULT,
  EDITOR_LINE_HEIGHT,
  FIND_MATCH_CAP,
  FileEditAction,
  clampFontSize,
  expectedTokens,
  findMatches,
  fontSizeOf,
  gutterNumbers,
  gutterWidth,
  indentFor,
  insertAtCaret,
  isDirty,
  lineColTarget,
  lineCount,
  lineCountCached,
  lineHeightFor,
  lineIndexOf,
  loadEditorEngine,
  movedTokenOnly,
  paneBoxOf,
  readWrap,
  refusalKey,
  revealScrollTop,
  stepMatchIndex,
  takePreload,
  useSelfCorrectingOffset,
  writeWrap,
}

// Imported from the plugin bundle: routes, request helper, icons,
// formatter and the body portal. Deliberately no `backdropDismiss` or
// `useDialogA11y`: the editor portals to the body for positioning, not as
// a modal, so it has no backdrop or focus ring to manage.

/**
 * The rich editor engine, loaded lazily: CodeMirror is ~750 KiB and is
 * needed only when a file is opened for editing. Load/init failures fall
 * back to the textarea editor; the promise is memoised so a failure costs
 * one request, not one per render.
 */
let engineModulePromise = null
function loadEditorEngine () {
  if (engineModulePromise === null) {
    engineModulePromise = Promise.resolve()
      .then(() => require.async('./client.editor-engine.js'))
      .then(engine => (typeof engine?.createEditorEngine === 'function' ? engine : null))
      .catch(() => null)
  }
  return engineModulePromise
}

/**
 * Probe-returned bodies waiting for the edit click, turning preview→edit
 * from two reads into one. Keyed per session AND path (the same path can
 * differ across sessions), and capped because a body is real memory.
 */
const preloadedBodies = new Map()
const PRELOAD_CACHE_MAX = 8
function preloadKeyOf (sessionId, path) {
  return `${sessionId}\u0000${path}`
}
function stashPreload (sessionId, path, preload) {
  if (typeof preload?.text !== 'string') return
  const key = preloadKeyOf(sessionId, path)
  preloadedBodies.delete(key)
  preloadedBodies.set(key, preload)
  if (preloadedBodies.size > PRELOAD_CACHE_MAX) {
    const oldest = preloadedBodies.keys().next()
    if (oldest.done !== true) preloadedBodies.delete(oldest.value)
  }
}
function takePreload (sessionId, path) {
  const key = preloadKeyOf(sessionId, path)
  const preload = preloadedBodies.get(key)
  if (preload === undefined) return null
  preloadedBodies.delete(key)
  return preload
}

/**
 * The one editor preference kept in the browser: wrapping. Font size is a
 * store-backed preference published via `/status` and saved through the
 * preferences POST, so it survives browsers and restarts; a local copy
 * would drift from the server.
 */
const WRAP_KEY = 'dsh-ssh-workspace.editor.wrap'

/**
 * Editable text-size range, in CSS pixels: the textarea, highlight layer
 * and CodeMirror all derive line-height from it, so it must stay usable.
 * `12` is the historical default so old sessions open unchanged.
 */
const EDITOR_FONT_MIN = 10
const EDITOR_FONT_MAX = 30
const EDITOR_FONT_SIZE_DEFAULT = 12

/**
 * Row pitch for one font size. 1.5 is the existing 12px/18px ratio; the
 * fallback editor and engine share it through a CSS variable, while the
 * find and highlight arithmetic reads it here.
 */
function lineHeightFor (size) {
  return Math.round(clampFontSize(size) * 1.5)
}

/** The indent one Tab inserts, and the unit `Shift+Tab` removes. */
const INDENT = '  '

/**
 * Python's four spaces: indentation is syntax, and PEP 8, formatters and
 * linters expect four; the two-space default would write non-conforming
 * files.
 */
const PYTHON_INDENT = '    '

/** The indent unit for one file: four spaces for Python, two otherwise. */
function indentFor (path) {
  return /\.pyw?$/iu.test(String(path ?? '')) ? PYTHON_INDENT : INDENT
}

/**
 * One line's height at the default font size, matching
 * `.sshwsp-editor-area`. Find-bar arithmetic depends on it, and a suite
 * pins it to the stylesheet because drift scrolls to the wrong line.
 */
const EDITOR_LINE_HEIGHT = 18

/**
 * Matches collected before the counter says "at least this many": a 2 MiB
 * file can hold 100k occurrences, not worth retaining just to count them.
 */
const FIND_MATCH_CAP = 1000

/** Read the wrap preference; missing or junk reads as "do not wrap". */
function readWrap () {
  try {
    if (typeof localStorage === 'undefined' || localStorage === null) return false
    return localStorage.getItem(WRAP_KEY) === '1'
  } catch {
    return false
  }
}

/** Remember the wrap preference. Never throws. */
function writeWrap (wrap) {
  try {
    if (typeof localStorage === 'undefined' || localStorage === null) return
    localStorage.setItem(WRAP_KEY, wrap === true ? '1' : '0')
  } catch { /* the preference is lost, the toggle still works */ }
}

/**
 * Clamp the font size from `/status` for older hosts or hand-edited
 * replies, so arithmetic never receives a size CSS cannot place.
 */
function clampFontSize (value) {
  const size = Number(value)
  if (!Number.isFinite(size)) return EDITOR_FONT_SIZE_DEFAULT
  return Math.min(EDITOR_FONT_MAX, Math.max(EDITOR_FONT_MIN, Math.round(size)))
}

function fontSizeOf (value) {
  return clampFontSize(value)
}

/**
 * Line count for the gutter and status line: newline-separated pieces,
 * so empty text is one line.
 *
 * @param {string} text
 * @returns {number}
 */
function lineCount (text) {
  if (typeof text !== 'string' || text === '') return 1
  let count = 1
  for (let at = 0; at < text.length; at += 1) {
    if (text.charCodeAt(at) === 10) count += 1
  }
  return count
}

/**
 * `lineCount` memoised for one text string. React re-renders hand back the
 * same string when unchanged, so the identity check avoids recounting a
 * large buffer on every keystroke.
 */
let lastLineCount = { text: null, count: 1 }
function lineCountCached (text) {
  if (lastLineCount.text === text) return lastLineCount.count
  lastLineCount = { text, count: lineCount(text) }
  return lastLineCount.count
}

/**
 * Line numbers shown beside N lines (separate so width is testable).
 *
 * @param {number} lines
 * @returns {string[]}
 */
function gutterNumbers (lines) {
  const total = Number.isInteger(lines) && lines > 0 ? lines : 1
  const out = new Array(total)
  for (let at = 0; at < total; at += 1) out[at] = String(at + 1)
  return out
}

/**
 * Gutter width in characters; grows with the file so lines do not shift
 * when the count gains a digit.
 *
 * @param {number} lines
 * @returns {number}
 */
function gutterWidth (lines) {
  return String(Number.isInteger(lines) && lines > 0 ? lines : 1).length
}

/**
 * 0-based line containing a character offset; only used with wrapping
 * off, where a line number is a vertical position.
 */
function lineIndexOf (text, index) {
  const source = typeof text === 'string' ? text : ''
  const stop = Number.isInteger(index) && index > 0 ? Math.min(index, source.length) : 0
  let line = 0
  for (let at = 0; at < stop; at += 1) {
    if (source.charCodeAt(at) === 10) line += 1
  }
  return line
}

/**
 * Resolve a 1-based `{ line, col }` target against `text` into the whole
 * line's character span, so the editor can select and scroll to it.
 * A line past the end is clamped to the last line (empty text is one
 * empty line for this purpose). The row `start`..`end` excludes its
 * `\n`/`\r`, and `colOffset` is a 0-based offset within that row clamped
 * to its length (end-of-line caret). An invalid line returns null; an
 * invalid or absent col yields `colOffset: 0`, with `col` always the
 * effective 1-based column (`colOffset + 1`).
 *
 * @param {string} text
 * @param {unknown} line - 1-based line number.
 * @param {unknown} [col] - optional 1-based column.
 * @returns {{ line: number, col: number, colOffset: number, start: number, end: number } | null}
 */
function lineColTarget (text, line, col) {
  if (!Number.isInteger(line) || line < 1) return null
  const source = typeof text === 'string' ? text : ''
  const clampedLine = Math.min(line, lineCount(source))
  let start = 0
  let current = 1
  for (let at = 0; at < source.length && current < clampedLine; at += 1) {
    if (source.charCodeAt(at) === 10) {
      current += 1
      start = at + 1
    }
  }
  let end = source.indexOf('\n', start)
  if (end < 0) end = source.length
  if (end > start && source.charCodeAt(end - 1) === 13) end -= 1
  const length = end - start
  const colOffset = Number.isInteger(col) && col >= 1 ? Math.min(col - 1, length) : 0
  return { line: clampedLine, col: colOffset + 1, colOffset, start, end }
}

/**
 * Literal search starts and ends (case-folded), never a compiled regex: a
 * `.` or `(` in the query must match itself. `capped` means the list
 * stopped at {@link FIND_MATCH_CAP} and the count is "at least".
 */
function findMatches (text, query, options) {
  const source = typeof text === 'string' ? text : ''
  const needle = typeof query === 'string' ? query : ''
  if (needle === '' || source === '') return { matches: [], capped: false }
  const caseSensitive = options?.caseSensitive === true
  const haystack = caseSensitive ? source : source.toLowerCase()
  const want = caseSensitive ? needle : needle.toLowerCase()
  const matches = []
  let at = haystack.indexOf(want)
  while (at >= 0) {
    matches.push({ start: at, end: at + needle.length })
    if (matches.length >= FIND_MATCH_CAP) return { matches, capped: true }
    at = haystack.indexOf(want, at + want.length)
  }
  return { matches, capped: false }
}

/**
 * Scroll position that puts a line about a third of the way down; separate
 * so the arithmetic can be tested against the stylesheet line height.
 */
function revealScrollTop (line, viewportHeight, lineHeight = EDITOR_LINE_HEIGHT) {
  const index = Number.isInteger(line) && line > 0 ? line : 0
  const height = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 0
  const pitch = Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : EDITOR_LINE_HEIGHT
  return Math.max(0, index * pitch - Math.floor(height / 3))
}

/**
 * Next match index for Enter / Shift+Enter, wrapping at both ends.
 * `-1` means nothing is selected yet.
 */
function stepMatchIndex (count, index, direction) {
  const total = Number.isInteger(count) && count > 0 ? count : 0
  if (total === 0) return -1
  const step = direction === 1 ? 1 : -1
  const from = Number.isInteger(index) && index >= 0 && index < total ? index : -1
  if (from < 0) return step === 1 ? 0 : total - 1
  return ((from + step) % total + total) % total
}

/**
 * The token shape one save request sends, stated once so callers cannot
 * swap `version` and `revision` and get a misleading 409.
 *
 * @returns {{version: string, revision: string}}
 */
function expectedTokens (base) {
  return { version: base.version, revision: base.revision }
}

/**
 * Whether the buffer differs from the last saved text (exact comparison,
 * no trimming). Shared by close confirmation, save button and title mark
 * so they cannot disagree.
 */
function isDirty (text, baseText) {
  return text !== baseText
}

/**
 * Whether a 409 is only a moved `ino:size:mtime` token while the bytes
 * still match: SHA-256 digests prove it. Both sides must exist — an absent
 * token (`''`) is never a match.
 */
function movedTokenOnly (current, lastSaved) {
  const now = typeof current?.revision === 'string' ? current.revision : ''
  const then = typeof lastSaved === 'string' ? lastSaved : ''
  return now !== '' && now === then
}

/**
 * Map a server refusal code to a message key; keeping the mapping here
 * leaves language out of the server.
 */
function refusalKey (reason) {
  if (reason === 'read-only') return 'edit.readOnly'
  if (reason === 'unrecognised-mode') return 'edit.unrecognisedMode'
  if (reason === 'binary') return 'edit.binary'
  if (reason === 'not-utf8') return 'edit.notUtf8'
  if (reason === 'too-large') return 'edit.tooLarge'
  if (reason === 'not-file') return 'edit.notFile'
  if (reason === 'not-encodable') return 'edit.notEncodable'
  return undefined
}

/**
 * Insert text at the caret via `document.execCommand('insertText')`, the
 * only way to keep the textarea's native undo stack (assigning `value`
 * drops it). Falls back to a manual splice when the command is
 * unavailable, so the key is never a silent no-op.
 *
 * @returns {string|undefined} the new value, or undefined when the command ran.
 */
function insertAtCaret (element, text) {
  if (element === null || element === undefined) return undefined
  try {
    if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
      if (document.execCommand('insertText', false, text) === true) return undefined
    }
  } catch { /* fall through to the splice */ }
  const start = typeof element.selectionStart === 'number' ? element.selectionStart : element.value.length
  const end = typeof element.selectionEnd === 'number' ? element.selectionEnd : start
  const next = `${element.value.slice(0, start)}${text}${element.value.slice(end)}`
  element.value = next
  element.selectionStart = start + text.length
  element.selectionEnd = start + text.length
  return next
}

// The preview header's Edit button

/**
 * The preview BODY element the editor should cover, found by walking from
 * the action button to a `data-textpreview-*` root: a stable Host surface,
 * unlike hashed CSS-module classes. The body, not the root, so covering
 * the editor does not hide the header button or toolbar.
 *
 * @param {Element | null | undefined} node - the button's DOM node.
 * @returns {Element | null} the box to cover, or null if the preview is gone.
 */
function paneBoxOf (node) {
  if (node === null || node === undefined || typeof node.closest !== 'function') return null
  const root = node.closest('[data-textpreview-url]') ?? node.closest('[data-textpreview-state]')
  if (root === null) return null
  return root.querySelector('[data-textpreview-body]') ?? root
}

/**
 * Measure a fixed-position panel's box in viewport coordinates so it
 * follows pane/window resizes and ancestor scrolling without inserting a
 * wrapper into the Host's DOM. No offsetParent arithmetic: a positioned
 * ancestor is not necessarily the fixed containing block; the placement
 * hook measures and corrects instead.
 *
 * @param {{current: (Element | null)}} anchorRef - the button's ref.
 * @param {boolean} active - whether the editor is open.
 * @returns {{left: number, top: number, width: number, height: number} | null}
 */
function usePaneRect (anchorRef, active) {
  const [rect, setRect] = React.useState(null)
  React.useEffect(() => {
    if (!active) {
      setRect(null)
      return undefined
    }
    let frame = 0
    const measure = () => {
      const host = paneBoxOf(anchorRef.current)
      if (host === null) {
        setRect(null)
        return
      }
      const box = host.getBoundingClientRect()
      setRect(current => (
        current !== null &&
        current.left === box.left && current.top === box.top &&
        current.width === box.width && current.height === box.height
          ? current
          : { left: box.left, top: box.top, width: box.width, height: box.height }
      ))
    }
    // One measure per frame at most; scroll events are frequent.
    const schedule = () => {
      if (frame !== 0) return
      if (typeof requestAnimationFrame !== 'function') { measure(); return }
      frame = requestAnimationFrame(() => { frame = 0; measure() })
    }
    measure()
    const host = paneBoxOf(anchorRef.current)
    const observer = typeof ResizeObserver === 'function' && host !== null ? new ResizeObserver(schedule) : null
    observer?.observe?.(host)
    window.addEventListener('resize', schedule)
    // Capture phase: scrolling any ancestor (pane, sidebar, page) re-measures.
    window.addEventListener('scroll', schedule, true)
    return () => {
      if (frame !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
      observer?.disconnect?.()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
    }
  }, [anchorRef, active])
  return rect
}

/**
 * After rendering, measure where a fixed-position panel actually landed
 * and return the correction. A transformed ancestor (e.g. the Host
 * composer's `will-change: transform`) becomes the containing block while
 * `getBoundingClientRect()` still answers viewport coordinates, so we
 * correct from the real measurement rather than guessing the ancestor.
 *
 * @param {{current: (Element | null)}} panelRef - the panel's ref.
 * @param {{left: number, top: number, width: number, height: number} | null} rect - wanted box.
 * @returns {{x: number, y: number}} the correction to add, in pixels.
 */
function useSelfCorrectingOffset (panelRef, rect) {
  const [fix, setFix] = React.useState({ x: 0, y: 0 })
  const wanted = rect === null ? null : rect
  const wantLeft = wanted === null ? null : wanted.left
  const wantTop = wanted === null ? null : wanted.top
  React.useEffect(() => {
    const node = panelRef.current
    if (node === null || wantLeft === null || wantTop === null) return
    const actual = node.getBoundingClientRect()
    // `actual = want + fix` landed at `actual`, so the new correction is
    // `fix + (want - actual)`. Keeping the current `fix` in the sum is what
    // prevents oscillation on re-measure.
    setFix(current => {
      const nextX = wantLeft - actual.left + current.x
      const nextY = wantTop - actual.top + current.y
      // Ignore sub-half-pixel drift: rounding can leave a fraction that
      // would otherwise re-trigger forever.
      const close = (a, b) => Math.abs(a - b) < 0.5
      return close(current.x, nextX) && close(current.y, nextY) ? current : { x: nextX, y: nextY }
    })
  }, [panelRef, wantLeft, wantTop, fix.x, fix.y])
  return fix
}

/**
 * Entry point rendered into the preview header action slot. Probes on
 * mount and renders nothing until the answer arrives: a button that
 * appears and then refuses is worse than waiting. A refusal stays visible
 * and disabled, with the reason in its title.
 *
 * The session comes from the slot prop (scoped by the Host to the owning
 * session), not the composer's current session, which can be a different
 * workspace and get refused.
 */
function FileEditAction (props) {
  const absolutePath = typeof props?.absolutePath === 'string' ? props.absolutePath : ''
  const t = props?.t ?? (key => key)
  const ctx = props?.ctx
  const [probe, setProbe] = React.useState({ phase: 'idle', reason: null, message: '', paged: false, size: 0, sessionId: '' })
  const [editing, setEditing] = React.useState(false)
  // Large files open the pager; this choice is made once from the probe
  // (a file does not become editable later).
  const [paged, setPaged] = React.useState(false)
  const buttonRef = React.useRef(null)
  const rect = usePaneRect(buttonRef, editing)

  // Slot-scoped session when provided, else fall back to the composer's
  // current session (older Hosts without the prop).
  const sessionId = React.useMemo(() => {
    if (absolutePath === '') return ''
    const scoped = typeof props?.sessionId === 'string' ? props.sessionId : ''
    if (scoped !== '') return scoped
    try {
      const value = ctx?.get?.('uiSession')?.adapter?.current?.getSnapshot?.()
      return typeof value?.key === 'string' ? value.key : ''
    } catch {
      return ''
    }
  }, [ctx, absolutePath, props?.sessionId])

  React.useEffect(() => {
    if (absolutePath === '' || sessionId === '') {
      setProbe({ phase: 'idle', reason: null, message: '', sessionId })
      return undefined
    }
    const controller = new AbortController()
    setProbe({ phase: 'probing', reason: null, message: '', paged: false, size: 0, sessionId })
    const query = new URLSearchParams({ sessionId, path: absolutePath, probe: '1' })
    requestJson(`${API.readText}?${query.toString()}`, { signal: controller.signal }).then(
      (reply) => {
        if (controller.signal.aborted) return
        if (reply.ok && reply.data?.editable === true) {
          stashPreload(sessionId, absolutePath, reply.data?.preload)
          setProbe({ phase: 'ready', reason: null, message: '', paged: false, size: reply.data?.size ?? 0, sessionId })
          return
        }
        // Keep the button visible and disabled with the reason in its
        // tooltip, whether the server refused or transport failed.
        setProbe({
          phase: 'refused',
          reason: typeof reply.data?.reason === 'string' ? reply.data.reason : null,
          message: typeof reply.data?.error === 'string' ? reply.data.error : '',
          // `paged` is the only refusal that unlocks the button (opens pager).
          paged: reply.data?.paged === true,
          size: reply.data?.size ?? 0,
          sessionId,
        })
      },
      (error) => {
        if (controller.signal.aborted) return
        setProbe({ phase: 'refused', reason: null, message: error instanceof Error ? error.message : String(error), paged: false, size: 0, sessionId })
      },
    )
    return () => controller.abort()
  }, [absolutePath, sessionId])

  // Render nothing while probing: no flicker on every preview.
  if (probe.phase === 'idle' || probe.phase === 'probing') return null
  if (absolutePath === '') return null

  const refusal = refusalKey(probe.reason)
  const ready = probe.phase === 'ready'
  const pageable = probe.phase === 'refused' && probe.paged === true
  const openable = ready || pageable
  const label = ready
    ? t('edit.actionHint')
    : pageable
      ? t('edit.pageHint', { size: formatBytes(probe.size) })
      : (refusal === undefined ? t('edit.failed') : t(refusal, { size: formatBytes(probe.size ?? 0) }))
  const title = openable ? label : `${label}${probe.message === '' ? '' : ` — ${probe.message}`}`
  // Keep the button focusable and hoverable (not `disabled`) so the
  // tooltip reason is reachable; `aria-disabled` carries the meaning.
  const blocked = !ready

  return jsx(React.Fragment, { children: [
    jsx('button', {
      ref: buttonRef,
      type: 'button',
      className: 'sshwsp-fileaction sshwsp-fileaction-edit' + (blocked ? ' sshwsp-fileaction-blocked' : ''),
      title,
      'aria-label': title,
      'aria-disabled': openable ? undefined : 'true',
      onClick: () => {
        if (!openable) return
        setPaged(pageable)
        setEditing(true)
      },
      children: [
        jsx(EditIcon, { key: 'icon', size: 16 }),
        blocked
          ? jsx('span', { key: 'blocked', className: 'sshwsp-fileaction-dot', 'aria-hidden': 'true' })
          : null,
      ],
    }),
    editing && openable && rect !== null
      ? jsx(React.Suspense, {
        fallback: null,
        children: paged
          ? jsx(FilePagerPanel, {
            path: absolutePath,
            sessionId,
            t,
            rect,
            fontSize: props?.fontSize,
            onClose: () => setEditing(false),
          })
          : jsx(FileEditorPanel, {
            path: absolutePath,
            sessionId,
            t,
            rect,
            fontSize: props?.fontSize,
            onFontSize: props?.onFontSize,
            onClose: () => setEditing(false),
            // Saving keeps the panel open: the file has a tab now.
            onSaved: () => undefined,
          }),
      })
      : null,
  ]})
}
