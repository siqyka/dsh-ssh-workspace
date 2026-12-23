import {
  API,
  CloseIcon,
  modalLayer,
  requestJson,
} from '@shiqyka/dsh-ssh-workspace'
import * as React from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import {
  fontSizeOf,
  lineHeightFor,
  useSelfCorrectingOffset,
} from './01-core.js'

export {
  EditIcon,
  FilePagerPanel,
  PAGE_BYTES,
  baseNameOf,
  pageOf,
}

/** The last path segment, for the dialog's title. */
function baseNameOf (target) {
  const cut = String(target ?? '').replace(/[/\\]+$/u, '')
  const at = Math.max(cut.lastIndexOf('/'), cut.lastIndexOf('\\'))
  return at < 0 ? cut : cut.slice(at + 1)
}

/** The edit mark: a pencil on the same 16-unit grid the other glyphs use. */
function EditIcon ({ size = 16, ...rest }) {
  return jsxs('svg', {
    viewBox: '0 0 16 16',
    width: size,
    height: size,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
    ...rest,
    children: [
      jsx('path', { d: 'M11.5 2.5l2 2L5 13l-2.5.5L3 11z' }),
      jsx('path', { d: 'M10 4l2 2' }),
    ],
  })
}

/**
 * Bytes per paged-preview request. Duplicated from the server's
 * `PAGE_BYTES` (the browser cannot import route modules); a suite pins the
 * two so the page counter cannot lie. Walking uses `nextOffset`, not this.
 */
const PAGE_BYTES = 128 * 1024

/**
 * Which page a byte offset falls on, derived so jumps, reloads and back
 * steps agree on the counter.
 */
function pageOf (offset, size) {
  const pages = Math.max(1, Math.ceil(Math.max(0, size) / PAGE_BYTES))
  const page = Math.min(pages, Math.floor(Math.max(0, offset) / PAGE_BYTES) + 1)
  return { page, pages }
}

/**
 * Read-only window that pages through a file too large to open whole.
 * Deliberately not the editor with `readOnly`: a page has no buffer,
 * revision or save path, keeping writes out of paged mode. Shares the
 * editor's shell metrics so it lands in the same box.
 *
 * Pages are fetched by offset, echoing the first page's `encoding`/`eol`
 * so each chunk decodes consistently (a mid-file GB18030 page can look
 * like valid UTF-8).
 */
function FilePagerPanel ({ path: target, sessionId, t, rect, onClose }) {
  const [state, setState] = React.useState({
    phase: 'loading',
    text: '',
    offset: 0,
    nextOffset: 0,
    partial: false,
    size: 0,
    encoding: 'utf8',
    eol: 'LF',
    error: '',
  })
  // Offsets already visited, so "previous" is exact rather than `offset - PAGE_BYTES`.
  const [visited, setVisited] = React.useState([])
  const panelRef = React.useRef(null)
  const offset = useSelfCorrectingOffset(panelRef, rect)
  const abortRef = React.useRef(null)

  const load = React.useCallback((at, encoding, eol) => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setState(previous => ({ ...previous, phase: previous.text === '' ? 'loading' : previous.phase, error: '' }))
    const query = new URLSearchParams({ sessionId, path: target, offset: String(at) })
    if (encoding !== undefined) query.set('encoding', encoding)
    if (eol !== undefined) query.set('eol', eol)
    requestJson(`${API.readText}?${query.toString()}`, { signal: controller.signal }).then(
      (reply) => {
        if (controller.signal.aborted) return
        if (reply.ok !== true || typeof reply.data?.text !== 'string') {
          setState(previous => ({ ...previous, phase: 'failed', error: typeof reply.data?.error === 'string' ? reply.data.error : '' }))
          return
        }
        setState({
          phase: 'ready',
          text: reply.data.text,
          offset: reply.data.offset,
          nextOffset: reply.data.nextOffset,
          partial: reply.data.partial === true,
          size: reply.data.size,
          encoding: reply.data.encoding,
          eol: reply.data.eol,
          error: '',
        })
      },
      (error) => {
        if (controller.signal.aborted) return
        setState(previous => ({ ...previous, phase: 'failed', error: error instanceof Error ? error.message : String(error) }))
      },
    )
    return () => controller.abort()
  }, [sessionId, target])

  React.useEffect(() => load(0), [load])
  React.useEffect(() => () => abortRef.current?.abort(), [])

  const atStart = visited.length === 0
  const atEnd = state.partial !== true
  const forward = React.useCallback(() => {
    if (atEnd) return
    setVisited(previous => [...previous, state.offset])
    load(state.nextOffset, state.encoding, state.eol)
  }, [atEnd, load, state.encoding, state.eol, state.nextOffset, state.offset])
  const backward = React.useCallback(() => {
    if (atStart) return
    const previous = visited[visited.length - 1]
    setVisited(rest => rest.slice(0, -1))
    load(previous, state.encoding, state.eol)
  }, [atStart, load, state.encoding, state.eol, visited])

  const counter = pageOf(state.offset, state.size)
  const title = `${baseNameOf(target)} · ${t('edit.pageTitle')}`
  const detail = state.phase === 'failed' ? state.error : ''

  let body
  if (state.phase === 'loading') {
    body = jsx('div', { className: 'sshwsp-editor-state', children: t('edit.loading') })
  } else if (state.phase === 'failed') {
    body = jsxs('div', { className: 'sshwsp-editor-state sshwsp-editor-state-error', children: [
      jsx('p', { children: t('edit.failed') }),
      jsx('p', { className: 'sshwsp-editor-detail', children: detail }),
      jsx('button', { type: 'button', className: 'sshwsp-btn', onClick: () => load(state.offset, state.encoding, state.eol), children: t('edit.reload') }),
    ]})
  } else {
    body = jsx('div', { className: 'sshwsp-editor-body', children: jsx('textarea', {
      className: 'sshwsp-editor-area sshwsp-editor-pager-area',
      value: state.text,
      // Read-only (not disabled) so the text stays selectable and scrollable.
      readOnly: true,
      spellCheck: false,
      'aria-label': title,
      children: undefined,
    }) })
  }

  // Honour the editor's font size so the file does not resize when paged.
  const pagerFontSize = fontSizeOf(fontSizeProp)
  return modalLayer(jsxs('div', {
    ref: panelRef,
    className: 'sshwsp-editor-panel',
    role: 'group',
    'aria-label': title,
    style: {
      '--sshwsp-font-editor': `${pagerFontSize}px`,
      '--sshwsp-editor-line-height': `${lineHeightFor(pagerFontSize)}px`,
      left: `${rect.left + offset.x}px`,
      top: `${rect.top + offset.y}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    },
    children: [
      jsxs('div', { className: 'sshwsp-editor-head', children: [
        jsx('span', { className: 'sshwsp-editor-title', children: title }),
        jsx('span', { className: 'sshwsp-editor-dirty', children: t('edit.pageReadOnly') }),
        jsx('button', {
          type: 'button',
          className: 'sshwsp-icon-btn',
          title: t('edit.close'),
          'aria-label': t('edit.close'),
          onClick: onClose,
          children: jsx(CloseIcon, {}),
        }),
      ]}),
      body,
      jsxs('div', { className: 'sshwsp-editor-actions', children: [
        jsx('button', {
          type: 'button',
          className: 'sshwsp-btn',
          disabled: atStart || state.phase !== 'ready',
          title: t('edit.pagePrev'),
          onClick: backward,
          children: t('edit.pagePrev'),
        }),
        jsx('span', {
          className: 'sshwsp-editor-pager-count',
          children: state.phase === 'ready'
            ? t('edit.pageCounter', { page: String(counter.page), pages: String(counter.pages) })
            : '',
        }),
        jsx('button', {
          type: 'button',
          className: 'sshwsp-btn',
          disabled: atEnd || state.phase !== 'ready',
          title: atEnd ? t('edit.pageEnd') : t('edit.pageNext'),
          onClick: forward,
          children: t('edit.pageNext'),
        }),
        jsx('button', {
          type: 'button',
          className: 'sshwsp-btn',
          onClick: onClose,
          children: t('edit.close'),
        }),
      ]}),
    ],
  }))
}

// Pure tab store, exported so suites can drive it without mounting a panel.
// Editor box/coordinate helpers exported for tests without a browser.
// Colour-layer syntax table and pure scan/window helpers exported for tests.
