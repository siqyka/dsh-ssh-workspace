window.__ModuleLoader__.load({
  id: '@shiqyka/dsh-ssh-workspace',
  chunk: 'client.editor.js',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    /** @chunk client.editor.js */
    const CHUNK = Object.freeze({
      name: 'client.editor.js',
      borrows: Object.freeze([
        'API',
        'ChevronIcon',
        'CloseIcon',
        'formatBytes',
        'modalLayer',
        'requestJson',
      ]),
    })

    Object.defineProperty(exports, 'CHUNK', { value: CHUNK })

    const React = require('react')
    const { jsx, jsxs } = require('react/jsx-runtime')

    // Imported from the plugin bundle: routes, request helper, icons,
    // formatter and the body portal. Deliberately no `backdropDismiss` or
    // `useDialogA11y`: the editor portals to the body for positioning, not as
    // a modal, so it has no backdrop or focus ring to manage.
    const {
      API,
      ChevronIcon,
      CloseIcon,
      formatBytes,
      modalLayer,
      requestJson,
    } = require('@shiqyka/dsh-ssh-workspace')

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

    // =========================================================================
    // Syntax highlighting
    // =========================================================================
    // A windowed colour layer beneath the transparent textarea, not a
    // replacement editor: the textarea keeps selection, undo and IME. Its
    // token metrics must match the textarea exactly (font, size, line-height,
    // tab-size, padding), which the suite pins. Only lines around the viewport
    // are painted, each at `index * EDITOR_LINE_HEIGHT` plus the textarea's
    // scroll offset, so there is one scroll port. Extend via `LANGUAGES`; the
    // tokenizer stays pure and React-free.

    /**
     * Text size past which the colour layer stops: a per-keystroke cost linear
     * in file size is what an editor must not have (~13k lines at 512 KiB).
     */
    const HIGHLIGHT_MAX_CHARS = 512 * 1024

    /** Lines painted beyond the viewport so fast scrolls do not flash blank bands. */
    const HIGHLIGHT_OVERSCAN = 12

    /** A space-separated word list as a lookup set, blank entries dropped. */
    function words (text) {
      return new Set(text.trim().split(/\s+/u).filter(word => word !== ''))
    }

    const JS_KEYWORDS = words(`
      as async await break case catch class const continue debugger default delete do else enum export extends
      finally for from function get if implements import in instanceof interface let new of return set static
      switch throw try typeof var void while with yield
    `)
    const JS_LITERALS = words('true false null undefined NaN Infinity this super')

    /**
     * Syntax table. Keys describe how to scan (`line`/`block`/`quotes`/
     * `backtick`) and how to classify (`keywords`/`literals`/`types`);
     * `caseInsensitive` and `capitalTypes` cover dialect switches.
     */
    const LANGUAGES = [
      {
        id: 'javascript',
        exts: ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts'],
        keywords: JS_KEYWORDS,
        literals: JS_LITERALS,
        line: ['//'],
        block: ['/*', '*/'],
        quotes: ['"', "'"],
        backtick: true,
        capitalTypes: true,
        regex: true,
      },
      {
        id: 'json',
        exts: ['json', 'jsonc', 'json5', 'webmanifest'],
        keywords: new Set(),
        literals: words('true false null'),
        line: ['//'],
        block: ['/*', '*/'],
        quotes: ['"'],
        keyish: true,
      },
      {
        id: 'css',
        exts: ['css', 'scss', 'less'],
        keywords: new Set(),
        literals: new Set(),
        line: [],
        block: ['/*', '*/'],
        quotes: ['"', "'"],
        keyish: true,
        atRules: true,
      },
      {
        id: 'markup',
        exts: ['html', 'htm', 'xhtml', 'xml', 'svg', 'vue', 'svelte', 'astro'],
        markup: true,
      },
      {
        id: 'markdown',
        exts: ['md', 'markdown', 'mdown', 'mkd'],
        markdown: true,
      },
      {
        id: 'python',
        exts: ['py', 'pyw', 'pyi'],
        keywords: words(`
          and as assert async await break class continue def del elif else except finally for from global if import
          in is lambda nonlocal not or pass raise return try while with yield
        `),
        literals: words('True False None NotImplemented Ellipsis self cls'),
        line: ['#'],
        block: null,
        quotes: ['"', "'"],
        triples: ['"""', "'''"],
        capitalTypes: true,
      },
      {
        id: 'shell',
        exts: ['sh', 'bash', 'zsh', 'ksh', 'env'],
        keywords: words(`
          if then else elif fi for while until do done case esac function in local export readonly return exit set
          unset shift source alias
        `),
        literals: words('true false'),
        line: ['#'],
        block: null,
        quotes: ['"', "'"],
      },
      {
        id: 'yaml',
        exts: ['yml', 'yaml'],
        keywords: words('yes no on off null true false'),
        literals: new Set(),
        line: ['#'],
        block: null,
        quotes: ['"', "'"],
        keyish: true,
      },
      {
        id: 'sql',
        exts: ['sql'],
        keywords: words(`
          select from where group by order having insert into values update set delete create alter drop table index
          view join left right inner outer on as and or not null is in like between union all distinct case when then
          else end limit offset primary key foreign references default unique
        `),
        literals: words('true false null'),
        line: ['--'],
        block: ['/*', '*/'],
        quotes: ['"', "'"],
        caseInsensitive: true,
      },
      {
        id: 'go',
        exts: ['go'],
        keywords: words(`
          break case chan const continue default defer else fallthrough for func go goto if import interface map package
          range return select struct switch type var
        `),
        literals: words('true false nil iota'),
        line: ['//'],
        block: ['/*', '*/'],
        quotes: ['"', "'"],
        backtick: true,
        capitalTypes: true,
      },
      {
        id: 'rust',
        exts: ['rs'],
        keywords: words(`
          as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move
          mut pub ref return self Self static struct super trait true type unsafe use where while
        `),
        literals: words('true false None Some Ok Err'),
        line: ['//'],
        block: ['/*', '*/'],
        quotes: ['"', "'"],
        capitalTypes: true,
        lifetime: true,
      },
      {
        id: 'c-like',
        exts: ['c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'java', 'kt', 'kts', 'cs', 'swift', 'm', 'mm', 'scala', 'dart'],
        keywords: words(`
          abstract as assert auto bool boolean break byte case catch char class const constexpr continue default delete
          do double else enum explicit export extends extern false final finally float for friend func function goto if
          implements import inline instanceof int interface internal let long namespace native new null nullptr object
          operator override package private protected public readonly register return sealed short signed sizeof static
          strictfp struct super switch synchronized template this throw throws transient true try typedef typename
          union unsigned using var virtual void volatile while yield async await fun val when
        `),
        literals: words('true false null nullptr NULL Nil nil'),
        line: ['//'],
        block: ['/*', '*/'],
        quotes: ['"', "'"],
        capitalTypes: true,
      },
      {
        id: 'toml',
        exts: ['toml', 'ini', 'cfg', 'conf', 'properties'],
        keywords: new Set(),
        literals: words('true false'),
        line: ['#', ';'],
        block: null,
        quotes: ['"', "'"],
        keyish: true,
      },
      {
        id: 'dockerfile',
        exts: ['dockerfile'],
        keywords: words(`
          from run cmd label maintainer expose env add copy entrypoint volume user workdir arg onbuild stopsignal
          healthcheck shell
        `),
        literals: new Set(),
        line: ['#'],
        block: null,
        quotes: ['"', "'"],
        caseInsensitive: true,
      },
      {
        id: 'make',
        exts: ['mk', 'mak'],
        keywords: words('ifeq ifneq ifdef ifndef else endif define endef include export unexport override'),
        literals: new Set(),
        line: ['#'],
        block: null,
        quotes: ['"', "'"],
      },
    ]

    /** Language by id, and extension by language; built once for O(1) lookups. */
    const LANGUAGE_BY_ID = new Map(LANGUAGES.map(def => [def.id, def]))
    const EXTENSION_LANGUAGE = new Map()
    for (const def of LANGUAGES) {
      for (const ext of def.exts ?? []) EXTENSION_LANGUAGE.set(ext, def.id)
    }

    /**
     * Syntax claimed by a file name, or null. Matches only the last extension
     * case-insensitively (`component.d.ts` stays in the JavaScript-family
     * TypeScript scanner). Dotfiles such as `.gitignore` have no extension
     * and get no colour; `Dockerfile` and `Makefile` match by name.
     */
    function languageOfPath (target) {
      const name = baseNameOf(target).toLowerCase()
      if (name === '') return null
      if (name.startsWith('dockerfile') || name.endsWith('.dockerfile')) return 'dockerfile'
      if (name === 'makefile' || name === 'gnumakefile') return 'make'
      // `.env` / `.env.*` are shell with no extension of their own
      // (`.env.local` would otherwise resolve to `local`).
      if (name === '.env' || name.startsWith('.env.')) return 'shell'
      const dot = name.lastIndexOf('.')
      if (dot <= 0) return null
      return EXTENSION_LANGUAGE.get(name.slice(dot + 1)) ?? null
    }

    /** The next character that is not a space or a tab, or '' at end of line. */
    function nextMeaningful (line, from) {
      for (let at = from; at < line.length; at += 1) {
        const char = line.charAt(at)
        if (char !== ' ' && char !== '\t') return char
      }
      return ''
    }

    /** Where a quoted string ends (index after the closing quote), or -1. */
    function endOfString (line, from, quote) {
      for (let at = from + 1; at < line.length; at += 1) {
        const char = line.charAt(at)
        if (char === '\\') { at += 1; continue }
        if (char === quote) return at + 1
      }
      return -1
    }

    /** Where a template string ends, scanning from `from`; -1 when it runs on. */
    function endOfTemplate (line, from) {
      for (let at = from; at < line.length; at += 1) {
        const char = line.charAt(at)
        if (char === '\\') { at += 1; continue }
        if (char === '`') return at + 1
      }
      return -1
    }

    const NUMBER_RE = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?n?)/u

    /** Where a number literal ends. A lone digit is still a number. */
    function endOfNumber (line, from) {
      const match = NUMBER_RE.exec(line.slice(from))
      return match === null ? from + 1 : from + match[0].length
    }

    /**
     * Scan backwards for the previous non-space character, the word it ends
     * and its index. The char and word decide regex-vs-division; the index
     * detects postfix `++`/`--`.
     */
    function previousMeaningful (line, from) {
      let at = from - 1
      while (at >= 0 && (line.charAt(at) === ' ' || line.charAt(at) === '\t')) at -= 1
      if (at < 0) return { char: '', word: '', at: -1 }
      const char = line.charAt(at)
      let word = ''
      if (/[A-Za-z0-9_$]/u.test(char)) {
        let start = at
        while (start > 0 && /[A-Za-z0-9_$]/u.test(line.charAt(start - 1))) start -= 1
        word = line.slice(start, at + 1)
      }
      return { char, word, at }
    }

    /** Characters after which a `/` opens a regular expression, not a division. */
    const REGEX_PREFIX_CHARS = '([{,;:=!&|?+-*%<>~^'

    /** Keywords after which a `/` opens a regular expression. */
    const REGEX_PREFIX_WORDS = words('return typeof case in of new delete void throw else do yield await')

    /**
     * End of a `/regex/flags` literal, or -1. The closing slash is sought
     * outside brackets so `/[a/]/` works; a newline stops the scan (regexes
     * cannot span lines), leaving the slash as punctuation.
     */
    function endOfRegex (line, from) {
      let inClass = false
      for (let at = from + 1; at < line.length; at += 1) {
        const char = line.charAt(at)
        if (char === '\\') { at += 1; continue }
        if (char === '[') { inClass = true; continue }
        if (char === ']') { inClass = false; continue }
        if (char !== '/' || inClass) continue
        let end = at + 1
        while (end < line.length && /[a-z]/iu.test(line.charAt(end))) end += 1
        return end
      }
      return -1
    }

    /**
     * Token class for a word, or undefined for an ordinary identifier. Order
     * is precedence: keywords beat call rules, capitalised names are types
     * only after precise rules decline. `before` is the previous non-space
     * character (detects property access and at-rules).
     */
    function classifyWord ({ word, before, line, end, def }) {
      const folded = def.caseInsensitive === true ? word.toLowerCase() : word
      if (def.keywords?.has(folded) === true) return 'keyword'
      if (def.literals?.has(folded) === true) return 'constant'
      if (def.types?.has(folded) === true) return 'type'
      if (def.atRules === true && before === '@') return 'keyword'
      if (before === '.') return 'prop'
      if (def.keyish === true && nextMeaningful(line, end) === ':') return 'prop'
      if (nextMeaningful(line, end) === '(') return 'fn'
      if (def.capitalTypes === true && /^[A-Z]/u.test(word)) return 'type'
      return undefined
    }

    /**
     * Scan one line of a C-like syntax with carried multi-line `state` (block
     * comments, templates, Python triple-quoted strings). Single-line strings
     * reset at newline: colouring the rest of the file from an unclosed quote
     * would be worse.
     */
    function scanCodeLine (state, line, def) {
      const tokens = []
      const length = line.length
      const push = (start, end, type) => {
        if (end > start) tokens.push({ start, end, type })
      }
      const defClose = Array.isArray(def.block) ? def.block[1] : ''
      let blockClose = typeof state?.close === 'string' && state.close !== '' ? state.close : defClose
      let blockType = typeof state?.type === 'string' ? state.type : 'comment'
      let at = 0
      let mode = typeof state?.mode === 'string' ? state.mode : 'code'

      if (mode === 'block') {
        const close = blockClose === '' ? -1 : line.indexOf(blockClose)
        if (close < 0) {
          push(0, length, blockType)
          return { tokens, state: { mode: 'block', close: blockClose, type: blockType } }
        }
        push(0, close + blockClose.length, blockType)
        at = close + blockClose.length
        mode = 'code'
      }

      if (mode === 'template') {
        const end = endOfTemplate(line, at)
        if (end < 0) {
          push(at, length, 'string')
          return { tokens, state: { mode: 'template' } }
        }
        push(at, end, 'string')
        at = end
        mode = 'code'
      }

      while (at < length) {
        const char = line.charAt(at)
        if (char === ' ' || char === '\t') { at += 1; continue }

        let lineMark = ''
        for (const mark of def.line ?? []) {
          if (mark !== '' && line.startsWith(mark, at)) { lineMark = mark; break }
        }
        if (lineMark !== '') {
          push(at, length, 'comment')
          return { tokens, state: { mode: 'code' } }
        }

        const blockOpen = Array.isArray(def.block) ? def.block[0] : ''
        if (blockOpen !== '' && line.startsWith(blockOpen, at)) {
          const close = line.indexOf(blockClose, at + blockOpen.length)
          if (close < 0) {
            push(at, length, 'comment')
            return { tokens, state: { mode: 'block', close: blockClose, type: 'comment' } }
          }
          push(at, close + blockClose.length, 'comment')
          at = close + blockClose.length
          continue
        }

        // `/` is regex only where an expression can start (`= /re/`, `(/re/)`,
        // `return /re/`), else division; a quote inside a regex misread as a
        // string would paint the rest of the line wrong.
        if (char === '/' && def.regex === true) {
          const previous = previousMeaningful(line, at)
          // `y++ / 2` is division: a postfix operator ends a value.
          const postfix = (previous.char === '+' || previous.char === '-') &&
            line.charAt(previous.at - 1) === previous.char
          const opensExpression = !postfix && (previous.char === '' ||
            REGEX_PREFIX_CHARS.includes(previous.char) ||
            REGEX_PREFIX_WORDS.has(previous.word))
          const end = opensExpression ? endOfRegex(line, at) : -1
          if (end > 0) {
            push(at, end, 'string')
            at = end
            continue
          }
          at += 1
          continue
        }

        // Check triple quotes before single quotes, or `"""` opens and closes.
        let triple = ''
        for (const mark of def.triples ?? []) {
          if (line.startsWith(mark, at)) { triple = mark; break }
        }
        if (triple !== '') {
          const close = line.indexOf(triple, at + triple.length)
          if (close < 0) {
            push(at, length, 'string')
            return { tokens, state: { mode: 'block', close: triple, type: 'string' } }
          }
          push(at, close + triple.length, 'string')
          at = close + triple.length
          continue
        }

        if (char === '`' && def.backtick === true) {
          const end = endOfTemplate(line, at + 1)
          if (end < 0) {
            push(at, length, 'string')
            return { tokens, state: { mode: 'template' } }
          }
          push(at, end, 'string')
          at = end
          continue
        }

        // Rust lifetimes (`&'a str`) share the quote with char literals but
        // have no closing quote; distinguishing them keeps signatures from
        // painting the rest of the line as a string.
        if (char === "'" && def.lifetime === true) {
          let wordEnd = at + 2
          if (/[A-Za-z_]/u.test(line.charAt(at + 1))) {
            while (wordEnd < length && /[A-Za-z0-9_]/u.test(line.charAt(wordEnd))) wordEnd += 1
            if (line.charAt(wordEnd) !== "'") { at += 1; continue }
          }
        }

        if ((def.quotes ?? []).includes(char)) {
          const end = endOfString(line, at, char)
          const stop = end < 0 ? length : end
          // A quoted JSON key (`"a": 1`) is a property, not a string value.
          const type = def.keyish === true && char === '"' && nextMeaningful(line, stop) === ':' ? 'prop' : 'string'
          push(at, stop, type)
          at = stop
          continue
        }

        if (char >= '0' && char <= '9') {
          const end = endOfNumber(line, at)
          push(at, end, 'number')
          at = end
          continue
        }

        if (/[A-Za-z_$]/u.test(char)) {
          let end = at + 1
          while (end < length && /[A-Za-z0-9_$]/u.test(line.charAt(end))) end += 1
          let before = ''
          for (let back = at - 1; back >= 0; back -= 1) {
            const previous = line.charAt(back)
            if (previous !== ' ' && previous !== '\t') { before = previous; break }
          }
          const word = line.slice(at, end)
          const type = classifyWord({ word, before, line, end, def })
          if (type !== undefined) push(at, end, type)
          at = end
          continue
        }

        at += 1
      }

      return { tokens, state: { mode: 'code' } }
    }

    /**
     * Scan one line of Markdown. Fenced code state carries across lines;
     * headings, list markers and blockquotes are per-line and end the scan
     * early so their text is not re-scanned for emphasis.
     */
    function scanMarkdownLine (state, line) {
      const tokens = []
      const push = (start, end, type) => {
        if (end > start) tokens.push({ start, end, type })
      }
      const fence = typeof state?.fence === 'string' ? state.fence : ''
      const fenceMatch = /^ {0,3}(`{3,}|~{3,})/u.exec(line)
      if (fence !== '') {
        const closes = fenceMatch !== null &&
          fenceMatch[1].charAt(0) === fence.charAt(0) &&
          fenceMatch[1].length >= fence.length
        if (closes) {
          push(fenceMatch.index, fenceMatch.index + fenceMatch[0].length, 'keyword')
          return { tokens, state: { fence: '' } }
        }
        push(0, line.length, 'string')
        return { tokens, state: { fence } }
      }
      if (fenceMatch !== null) {
        push(fenceMatch.index, fenceMatch.index + fenceMatch[0].length, 'keyword')
        return { tokens, state: { fence: fenceMatch[1] } }
      }

      const heading = /^ {0,3}(#{1,6})\s+/u.exec(line)
      if (heading !== null) {
        push(heading.index, heading[0].length, 'keyword')
        push(heading[0].length, line.length, 'strong')
        return { tokens, state: { fence: '' } }
      }

      let at = 0
      const marker = /^ {0,3}(?:[-*+]|\d{1,9}\.)\s+/u.exec(line)
      const quote = marker === null ? /^ {0,3}>\s?/u.exec(line) : null
      if (marker !== null) {
        push(marker.index, marker[0].length, 'keyword')
        at = marker[0].length
      } else if (quote !== null) {
        push(quote.index, quote[0].length, 'keyword')
        at = quote[0].length
      }

      while (at < line.length) {
        if (line.startsWith('<!--', at)) {
          const close = line.indexOf('-->', at + 4)
          const end = close < 0 ? line.length : close + 3
          push(at, end, 'comment')
          at = end
          continue
        }
        const char = line.charAt(at)
        if (char === '`') {
          const close = line.indexOf('`', at + 1)
          const end = close < 0 ? line.length : close + 1
          push(at, end, 'string')
          at = end
          continue
        }
        if (line.startsWith('**', at) || line.startsWith('__', at)) {
          const mark = line.slice(at, at + 2)
          const close = line.indexOf(mark, at + 2)
          const end = close < 0 ? at + 2 : close + 2
          push(at, end, 'strong')
          at = end
          continue
        }
        if (char === '*' || char === '_') {
          // Only a boundary underscore opens emphasis; `_` in `snake_case` is not.
          const boundary = at === 0 || /[\s([{]/u.test(line.charAt(at - 1))
          if (boundary && nextMeaningful(line, at + 1) !== '') {
            const close = line.indexOf(char, at + 1)
            const end = close <= at ? at + 1 : close + 1
            push(at, end, 'emphasis')
            at = end
            continue
          }
        }
        if (char === '[') {
          const label = line.indexOf('](', at + 1)
          if (label > 0) {
            const tail = line.indexOf(')', label + 2)
            const end = tail < 0 ? line.length : tail + 1
            push(at, end, 'link')
            at = end
            continue
          }
        }
        at += 1
      }
      return { tokens, state: { fence: '' } }
    }

    /**
     * Scan one line of HTML/XML: tags, attribute names, quoted values and
     * comments. Text nodes stay plain; script/style bodies are left uncoloured
     * rather than half-parsed as another language.
     */
    function scanMarkupLine (state, line) {
      const tokens = []
      const push = (start, end, type) => {
        if (end > start) tokens.push({ start, end, type })
      }
      let at = 0
      let inComment = state?.comment === true
      while (at < line.length) {
        if (inComment) {
          const close = line.indexOf('-->', at)
          if (close < 0) {
            push(at, line.length, 'comment')
            return { tokens, state: { comment: true } }
          }
          push(at, close + 3, 'comment')
          at = close + 3
          inComment = false
          continue
        }
        const next = line.indexOf('<', at)
        if (next < 0) break
        at = next
        if (line.startsWith('<!--', at)) {
          const close = line.indexOf('-->', at + 4)
          if (close < 0) {
            push(at, line.length, 'comment')
            return { tokens, state: { comment: true } }
          }
          push(at, close + 3, 'comment')
          at = close + 3
          continue
        }
        if (line.startsWith('<!', at) || line.startsWith('<?', at)) {
          const close = line.indexOf('>', at)
          const end = close < 0 ? line.length : close + 1
          push(at, end, 'keyword')
          at = end
          continue
        }
        let cursor = at + 1
        if (line.charAt(cursor) === '/') cursor += 1
        const name = /^[A-Za-z][A-Za-z0-9:_-]*/u.exec(line.slice(cursor))
        if (name === null) { at += 1; continue }
        push(cursor, cursor + name[0].length, 'keyword')
        cursor += name[0].length
        while (cursor < line.length) {
          const char = line.charAt(cursor)
          if (char === '>') { cursor += 1; break }
          if (char === '/' || char === ' ' || char === '\t') { cursor += 1; continue }
          const attribute = /^[A-Za-z_:@][A-Za-z0-9:_.-]*/u.exec(line.slice(cursor))
          if (attribute === null) { cursor += 1; continue }
          push(cursor, cursor + attribute[0].length, 'prop')
          cursor += attribute[0].length
          const equals = /^\s*=\s*/u.exec(line.slice(cursor))
          if (equals !== null) {
            cursor += equals[0].length
            const opening = line.charAt(cursor)
            if (opening === '"' || opening === "'") {
              const close = endOfString(line, cursor, opening)
              const end = close < 0 ? line.length : close
              push(cursor, end, 'string')
              cursor = end
              continue
            }
            const bare = /^[^\s>]+/u.exec(line.slice(cursor))
            if (bare !== null) {
              push(cursor, cursor + bare[0].length, 'string')
              cursor += bare[0].length
            }
          }
        }
        at = Math.max(cursor, at + 1)
      }
      return { tokens, state: { comment: false } }
    }

    /** Scan one line in the named syntax. Unknown syntax colours nothing. */
    function highlightLine (language, state, line) {
      const def = LANGUAGE_BY_ID.get(language)
      if (def === undefined) return { tokens: [], state: null }
      if (def.markdown === true) return scanMarkdownLine(state, line)
      if (def.markup === true) return scanMarkupLine(state, line)
      return scanCodeLine(state, line, def)
    }

    /**
     * First line index whose content differs, or -1. Lets the token cache keep
     * states before that line across a keystroke; counting newlines in the
     * BEFORE text is safe because the edit starts at `at`.
     */
    function firstChangedLine (before, after) {
      if (before === after) return -1
      const limit = Math.min(before.length, after.length)
      let at = 0
      while (at < limit && before.charCodeAt(at) === after.charCodeAt(at)) at += 1
      let line = 0
      for (let index = 0; index < at; index += 1) {
        if (before.charCodeAt(index) === 10) line += 1
      }
      return line
    }

    /**
     * Lines to draw for a scroll offset (`last` exclusive), clamped to
     * `[0, total]` so a scrollTop past the end cannot ask for missing rows.
     */
    function visibleLineRange (scrollTop, viewportHeight, total, overscan, lineHeight = EDITOR_LINE_HEIGHT) {
      const count = Number.isInteger(total) && total > 0 ? total : 0
      if (count === 0) return { first: 0, last: 0 }
      const top = Number.isFinite(scrollTop) && scrollTop > 0 ? scrollTop : 0
      const height = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 0
      const pad = Number.isFinite(overscan) && overscan > 0 ? Math.floor(overscan) : 0
      const pitch = Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : EDITOR_LINE_HEIGHT
      const first = Math.min(count - 1, Math.max(0, Math.floor(top / pitch) - pad))
      const visible = Math.ceil(height / pitch) + 1
      const last = Math.min(count, first + visible + pad * 2)
      return { first, last }
    }

    /**
     * Whether the colour layer may draw: known syntax, wrapping off (line
     * numbers must be pixel positions), not IME-composing, and under the size
     * cap. Each condition makes the layer wrong rather than merely absent.
     */
    function highlightEnabled (input) {
      if (input?.phase !== 'ready') return false
      if (input.wrap === true) return false
      if (input.composing === true) return false
      if (typeof input.language !== 'string' || input.language === '') return false
      const length = typeof input.length === 'number' ? input.length : Number(input.length)
      if (!Number.isFinite(length) || length > HIGHLIGHT_MAX_CHARS) return false
      return true
    }

    /**
     * Token cache retaining one state per line plus the text it describes:
     * states are tiny, and tokens are produced on demand per painted window.
     */
    function createHighlightCache () {
      return { language: '', def: null, text: null, lines: [], states: [{ mode: 'code' }] }
    }

    /**
     * Point the cache at a language and text, keeping states before the first
     * differing line. A language change drops everything; typing near the
     * caret rescans only the window.
     */
    function syncHighlightCache (cache, language, text) {
      const def = LANGUAGE_BY_ID.get(language) ?? null
      if (cache.language !== language) {
        cache.language = language
        cache.def = def
        cache.text = null
        cache.lines = []
        cache.states = [{ mode: 'code' }]
      }
      if (cache.text === text) return cache
      const lines = text.split('\n')
      if (cache.text !== null) {
        const resume = firstChangedLine(cache.text, text)
        if (resume >= 0) cache.states.length = Math.min(cache.states.length, resume + 1)
      }
      cache.text = text
      cache.lines = lines
      return cache
    }

    /**
     * Tokens for one line, extending cached states as far as needed. The first
     * walk is linear; afterwards states are cached and scrolling costs nothing.
     */
    function tokensAt (cache, index) {
      const { def, lines } = cache
      if (def === null || def === undefined) return []
      if (!Number.isInteger(index) || index < 0 || index >= lines.length) return []
      while (cache.states.length <= index) {
        const lineIndex = cache.states.length - 1
        const step = highlightLine(cache.language, cache.states[lineIndex], lines[lineIndex])
        cache.states.push(step.state ?? { mode: 'code' })
      }
      return highlightLine(cache.language, cache.states[index], lines[index]).tokens
    }

    /**
     * Split a line into plain and coloured spans. Plain gaps are kept so
     * joining their texts reproduces the input line exactly.
     */
    function tokenSpans (line, tokens) {
      const parts = []
      let at = 0
      for (const token of tokens) {
        const start = Math.max(at, Math.min(line.length, token.start))
        const end = Math.max(start, Math.min(line.length, token.end))
        if (start > at) parts.push({ text: line.slice(at, start), type: '' })
        if (end > start) parts.push({ text: line.slice(start, end), type: token.type })
        at = Math.max(at, end)
      }
      if (at < line.length) parts.push({ text: line.slice(at), type: '' })
      return parts
    }

    /**
     * The colour layer. Owns its scroll listener (the textarea's onScroll
     * drives the gutter) to translate the window on scroll and widen it when
     * the viewport escapes the painted band.
     */
    function HighlightLayer ({ text, language, areaRef, lineHeight = EDITOR_LINE_HEIGHT }) {
      const cacheRef = React.useRef(null)
      if (cacheRef.current === null) cacheRef.current = createHighlightCache()
      const cache = syncHighlightCache(cacheRef.current, language, text)
      const shiftRef = React.useRef(null)
      const total = cache.lines.length > 0 ? cache.lines.length : 1
      const [range, setRange] = React.useState({ first: 0, last: 0 })
      const rangeRef = React.useRef(range)
      rangeRef.current = range

      const measure = React.useCallback(() => {
        const area = areaRef.current
        if (area === null || area === undefined) return
        const next = visibleLineRange(area.scrollTop, area.clientHeight, total, HIGHLIGHT_OVERSCAN, lineHeight)
        setRange(current => (
          current.first === next.first && current.last === next.last ? current : next
        ))
      }, [areaRef, total, lineHeight])

      const place = React.useCallback(() => {
        const area = areaRef.current
        const shift = shiftRef.current
        if (area === null || area === undefined || shift === null) return
        const top = rangeRef.current.first * lineHeight - area.scrollTop
        shift.style.transform = `translate(${-area.scrollLeft}px, ${top}px)`
      }, [areaRef, lineHeight])

      // Re-measure after every render (range, box or text may have changed);
      // `measure`'s setState is a no-op when the range is unchanged.
      React.useLayoutEffect(() => {
        measure()
        place()
      })

      React.useEffect(() => {
        const area = areaRef.current
        if (area === null || area === undefined || typeof area.addEventListener !== 'function') return undefined
        let frame = 0
        const onScroll = () => {
          if (frame !== 0) return
          if (typeof requestAnimationFrame !== 'function') { measure(); place(); return }
          frame = requestAnimationFrame(() => { frame = 0; measure(); place() })
        }
        area.addEventListener('scroll', onScroll, { passive: true })
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(onScroll) : null
        observer?.observe?.(area)
        return () => {
          if (frame !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
          area.removeEventListener('scroll', onScroll)
          observer?.disconnect?.()
        }
      }, [areaRef, measure, place])

      const first = Math.min(range.first, total - 1)
      const last = Math.max(first, Math.min(range.last, total))
      const rows = []
      for (let index = first; index < last; index += 1) {
        const line = cache.lines[index] ?? ''
        rows.push({ index, parts: tokenSpans(line, tokensAt(cache, index)) })
      }

      return jsx('div', {
        className: 'sshwsp-editor-hl',
        'aria-hidden': 'true',
        children: jsx('div', {
          className: 'sshwsp-editor-hl-shift',
          ref: shiftRef,
          children: rows.map(row => jsx('div', {
            key: row.index,
            className: 'sshwsp-editor-hl-line',
            children: row.parts.map((part, index) => (
              part.type === ''
                ? part.text
                : jsx('span', {
                  key: `${row.index}:${index}`,
                  className: `sshwsp-hl-${part.type}`,
                  children: part.text,
                })
            )),
          })),
        }),
      })
    }

    /**
     * The editor itself: a native `<textarea>`, a gutter and two tokens.
     * An overlay on the preview body, not a modal, so the file stays in place
     * and header actions remain reachable. The textarea keeps native
     * selection, undo and IME; only Tab and Ctrl+S are handled here.
     *
     * Open files of one session live outside any panel: a panel unmounts when
     * its preview closes, but tabs, buffers and drafts must outlive it. A
     * plain Map of listeners, not reactive machinery, so keystrokes cannot
     * re-render the plugin.
     */
    function createTabStore () {
      const sessions = new Map()
      function entryOf (sessionId) {
        let entry = sessions.get(sessionId)
        if (entry === undefined) {
          entry = { paths: [], active: '', drafts: new Map(), listeners: new Set() }
          sessions.set(sessionId, entry)
        }
        return entry
      }
      function emit (entry) {
        for (const listener of [...entry.listeners]) listener()
      }
      return {
        list (sessionId) { return entryOf(sessionId).paths.slice() },
        active (sessionId) { return entryOf(sessionId).active },
        open (sessionId, path) {
          if (path === '') return
          const entry = entryOf(sessionId)
          const added = entry.paths.includes(path) !== true
          if (added) entry.paths.push(path)
          const moved = entry.active !== path
          if (moved) entry.active = path
          if (added || moved) emit(entry)
        },
        activate (sessionId, path) {
          const entry = entryOf(sessionId)
          if (entry.paths.includes(path) !== true || entry.active === path) return
          entry.active = path
          emit(entry)
        },
        /**
         * Remove one tab and return the path to show next: the right
         * neighbour, or the left one when the last tab closes.
         */
        close (sessionId, path) {
          const entry = entryOf(sessionId)
          const at = entry.paths.indexOf(path)
          if (at < 0) return entry.active
          entry.paths.splice(at, 1)
          entry.drafts.delete(path)
          if (entry.active === path) entry.active = entry.paths[Math.min(at, entry.paths.length - 1)] ?? ''
          emit(entry)
          return entry.active
        },
        draft (sessionId, path) { return entryOf(sessionId).drafts.get(path) ?? null },
        /**
         * Remember a tab's dirty draft, or forget it (`null`) once back in
         * sync; a kept clean draft would wrongly win on the next switch.
         */
        remember (sessionId, path, draft) {
          if (path === '') return
          const entry = entryOf(sessionId)
          const had = entry.drafts.has(path)
          if (draft === null) entry.drafts.delete(path)
          else entry.drafts.set(path, draft)
          if (had !== entry.drafts.has(path)) emit(entry)
        },
        subscribe (sessionId, listener) {
          const entry = entryOf(sessionId)
          entry.listeners.add(listener)
          return () => { entry.listeners.delete(listener) }
        },
      }
    }

    const openTabs = createTabStore()

    /**
     * The one panel a session may have on screen per surface. Each preview's
     * edit button mounts a panel, so a newer mount closes the older one;
     * drafts survive in the tab store. Separate surfaces (preview vs inline
     * conversation view) may coexist; `surface` defaults to 'preview'.
     */
    const panelOwners = new Map()

    function FileEditorPanel ({ path: requestedPath, sessionId, t, rect, onClose, onSaved, onDirtyChange, surface = 'preview', inline = false, fontSize: fontSizeProp, onFontSize }) {
      // File shown; `requestedPath` only seeds it, then the tab strip decides.
      const [target, setTarget] = React.useState(requestedPath)
      const [tabPaths, setTabPaths] = React.useState(() => openTabs.list(sessionId))
      const [state, setState] = React.useState({
        phase: 'loading',
        // Reset path so switching `target` does not mirror the old tab's state.
        path: '',
        text: '',
        baseText: '',
        baseVersion: '',
        baseRevision: '',
        eol: 'LF',
        // `auto` keeps the disk's ending; explicit choices are what the next save writes.
        eolPolicy: 'auto',
        bom: false,
        truncated: false,
        size: 0,
        error: '',
      })
      const [saving, setSaving] = React.useState(false)
      const [conflict, setConflict] = React.useState(null)
      const [confirmOverwrite, setConfirmOverwrite] = React.useState(false)
      const [notice, setNotice] = React.useState('')
      const [wrap, setWrap] = React.useState(readWrap)
      // Host preference mirrored locally for immediate paint; the text draft is
      // separate so a half-typed number is not clamped mid-keystroke.
      const [fontSize, setFontSize] = React.useState(() => fontSizeOf(fontSizeProp))
      const [fontSizeText, setFontSizeText] = React.useState(() => String(fontSizeOf(fontSizeProp)))
      React.useEffect(() => {
        const next = fontSizeOf(fontSizeProp)
        setFontSize(next)
        setFontSizeText(String(next))
      }, [fontSizeProp])
      const lineHeight = lineHeightFor(fontSize)
      // IME composition needs the textarea's own glyphs back until it commits.
      const [composing, setComposing] = React.useState(false)
      const [requestToken, setRequestToken] = React.useState(0)
      // `index: -1` means the query changed and nothing is selected yet.
      const [find, setFind] = React.useState({ open: false, query: '', caseSensitive: false, index: -1 })
      const findRef = React.useRef(null)
      const textareaRef = React.useRef(null)
      const gutterRef = React.useRef(null)
      const panelRef = React.useRef(null)
      // CodeMirror engine once its chunk arrives; `null` is the textarea editor
      // (before load or after failure), not an error.
      const [engineModule, setEngineModule] = React.useState(null)
      const cmHostRef = React.useRef(null)
      const viewRef = React.useRef(null)
      // Text the engine currently holds, so reloads can push a buffer without
      // echoing the user's own keystrokes back.
      const cmTextRef = React.useRef('')
      // Engine is created once; handlers go through a ref to see current state.
      const handlersRef = React.useRef({})
      const stateRef = React.useRef(state)
      stateRef.current = state
      const wrapRef = React.useRef(wrap)
      wrapRef.current = wrap
      // Measured correction for transformed ancestors; inline panels are laid
      // out by their parent so `null` disables the hook (still called each render).
      const offset = useSelfCorrectingOffset(panelRef, inline ? null : rect)

      const eolDirty = state.phase === 'ready' && state.eolPolicy !== 'auto' && state.eolPolicy !== state.eol
      const dirty = state.phase === 'ready' && (isDirty(state.text, state.baseText) || eolDirty)
      const busy = saving
      const language = React.useMemo(() => languageOfPath(target), [target])
      // Resolved once per render so textarea and layer agree on who paints.
      const highlighting = highlightEnabled({
        phase: state.phase,
        language,
        wrap,
        composing,
        length: state.text.length,
      })

      /**
       * Close without silently discarding typing. No modal confirm here: the
       * panel already sits where the file was; dirty work is guarded by this
       * prompt instead.
       */
      const close = React.useCallback(() => {
        if (busy) return
        if (dirty && typeof window !== 'undefined' && typeof window.confirm === 'function') {
          if (window.confirm(t('edit.unsavedPrompt')) !== true) return
        }
        onClose?.()
      }, [busy, dirty, onClose, t])

      // Follow the strip from outside (another panel's tab close) as well as
      // its own clicks, by reading the list from the store.
      React.useEffect(
        () => openTabs.subscribe(sessionId, () => setTabPaths(openTabs.list(sessionId))),
        [sessionId],
      )

      React.useEffect(() => {
        // One panel per (session, surface); inline panels also key by path so
        // opening another tab does not close the one being left.
        const ownerKey = `${sessionId}\u0000${surface}${inline ? `\u0000${requestedPath}` : ''}`
        const handle = { close: () => onClose?.() }
        const previous = panelOwners.get(ownerKey)
        panelOwners.set(ownerKey, handle)
        if (previous !== undefined && previous !== handle) previous.close()
        return () => {
          if (panelOwners.get(ownerKey) === handle) panelOwners.delete(ownerKey)
        }
      }, [sessionId, surface, onClose, inline, requestedPath])

      // A file opened while this panel is up: add it and bring it to the front.
      React.useEffect(() => {
        if (sessionId === '' || requestedPath === '') return
        openTabs.open(sessionId, requestedPath)
        setTabPaths(openTabs.list(sessionId))
        setTarget(requestedPath)
        setState(current => (current.path === requestedPath
          ? current
          : { ...current, phase: 'loading', path: requestedPath, error: '' }))
      }, [requestedPath, sessionId])

      /**
       * Sync the active buffer into the store; called on every state change
       * and before tab switches because a click can precede React's flush.
       */
      const rememberActive = React.useCallback(() => {
        const current = stateRef.current
        if (current.phase !== 'ready' || current.path !== target || target === '') return
        // A pending line-ending conversion is unsaved work even with untouched
        // text; do not drop it here.
        const eolPending = current.eolPolicy !== 'auto' && current.eolPolicy !== current.eol
        if (current.text === current.baseText && !eolPending) {
          openTabs.remember(sessionId, target, null)
          return
        }
        openTabs.remember(sessionId, target, {
          text: current.text,
          baseText: current.baseText,
          baseVersion: current.baseVersion,
          baseRevision: current.baseRevision,
          eol: current.eol,
          eolPolicy: current.eolPolicy,
          bom: current.bom,
          truncated: current.truncated,
          size: current.size,
        })
      }, [sessionId, target])

      React.useEffect(() => {
        rememberActive()
      }, [state, rememberActive])

      /**
       * Paths of dirty tabs: the active tab answers from `state` (it may be a
       * keystroke ahead), others from their drafts (a draft exists only while
       * dirty).
       */
      const dirtyPaths = React.useMemo(() => {
        const paths = new Set()
        for (const tabPath of tabPaths) {
          const dirtyHere = tabPath === target ? dirty : openTabs.draft(sessionId, tabPath) !== null
          if (dirtyHere) paths.add(tabPath)
        }
        return paths
      }, [tabPaths, target, dirty, sessionId])

      // Publish this file's unsaved state so the conversation host's ×/Esc can
      // run the same guard; per file, since tabs are separate views and only
      // inline panels need it.
      React.useEffect(() => {
        if (typeof onDirtyChange !== 'function') return undefined
        onDirtyChange(dirtyPaths.has(target))
        return () => onDirtyChange(false)
      }, [dirtyPaths, onDirtyChange, target])

      // Any tab's draft counts as unsaved work for the strip, not only the
      // active buffer's.
      React.useEffect(() => {
        if (dirtyPaths.size === 0) return undefined
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
        const guard = (event) => {
          event.preventDefault()
          event.returnValue = ''
          return ''
        }
        window.addEventListener('beforeunload', guard)
        return () => window.removeEventListener('beforeunload', guard)
      }, [dirtyPaths])

      const activateTab = React.useCallback((nextPath) => {
        if (nextPath === target) return
        // Refuse tab switches while a save is in flight: its reply is keyed to
        // the tab it started in.
        if (busy) return
        rememberActive()
        openTabs.activate(sessionId, nextPath)
        setTarget(nextPath)
        setState(current => ({ ...current, phase: 'loading', path: nextPath, error: '' }))
        setConflict(null)
        setConfirmOverwrite(false)
        setNotice('')
        setFind(current => ({ ...current, open: false, index: -1 }))
      }, [busy, rememberActive, sessionId, target])

      const closeTab = React.useCallback((closedPath) => {
        if (busy) return
        const isDirty = closedPath === target ? dirty : openTabs.draft(sessionId, closedPath) !== null
        if (isDirty && typeof window !== 'undefined' && typeof window.confirm === 'function') {
          if (window.confirm(t('edit.unsavedPrompt')) !== true) return
        }
        // Capture the active buffer before closing; the store drops its draft.
        if (closedPath === target) rememberActive()
        const nextPath = openTabs.close(sessionId, closedPath)
        // Closing the last tab closes the panel.
        if (nextPath === '') {
          onClose?.()
          return
        }
        // Closing a tab behind the visible one must not reload the active buffer.
        if (closedPath !== target) return
        setTarget(nextPath)
        setState(current => ({ ...current, phase: 'loading', path: nextPath, error: '' }))
        setConflict(null)
        setConfirmOverwrite(false)
        setNotice('')
      }, [busy, dirty, onClose, rememberActive, sessionId, t, target])

      /**
       * Warn before a page unload would discard unsaved text. Bound to `dirty`
       * only so a clean listener never blocks refresh; both `preventDefault()`
       * and `returnValue` are set because browsers need one or the other, and
       * no browser shows the message text.
       */

      // Escape closes and Ctrl/Cmd+S saves only while focus is inside the
      // panel; a global listener would steal Escape from composer or dialogs.
      React.useEffect(() => {
        const node = panelRef.current
        if (node === null) return undefined
        // Focus the editor once it mounts (the engine arrives a render later),
        // hence `engineModule` in the deps.
        const timer = setTimeout(() => {
          const engine = viewRef.current
          if (engine !== null) engine.focus()
          else textareaRef.current?.focus?.()
        }, 0)
        return () => clearTimeout(timer)
      }, [state.phase, engineModule])

      // One load path, driven by `requestToken`, shared by reload and conflict-reload.
      React.useEffect(() => {
        if (target === '') return undefined
        // A stored draft wins over re-reading the file, so switching back keeps
        // unsaved text; only reload clears the draft first.
        const draft = openTabs.draft(sessionId, target)
        if (draft !== null) {
          // Restore draft text, tokens and EOL choice; older drafts default to auto.
          setState({ phase: 'ready', path: target, ...draft, eolPolicy: draft.eolPolicy ?? 'auto' })
          return undefined
        }
        // Start from the body the probe already returned (with its tokens),
        // saving the read the click would otherwise pay for.
        const preloaded = takePreload(sessionId, target)
        if (preloaded !== null) {
          setState({
            phase: 'ready',
            path: target,
            text: preloaded.text,
            baseText: preloaded.text,
            baseVersion: String(preloaded.version ?? ''),
            baseRevision: String(preloaded.revision ?? ''),
            eol: typeof preloaded.eol === 'string' ? preloaded.eol : 'LF',
            eolPolicy: 'auto',
            bom: preloaded.bom === true,
            truncated: false,
            size: Number(preloaded.size ?? 0),
            error: '',
          })
          return undefined
        }
        const controller = new AbortController()
        setState(current => ({ ...current, phase: 'loading', error: '' }))
        const query = new URLSearchParams({ sessionId, path: target })
        requestJson(`${API.readText}?${query.toString()}`, { signal: controller.signal }).then(
          (reply) => {
            if (controller.signal.aborted) return
            if (!reply.ok || reply.data?.ok !== true) {
              setState(current => ({
                ...current,
                phase: 'failed',
                error: typeof reply.data?.error === 'string' ? reply.data.error : `HTTP ${reply.status}`,
              }))
              return
            }
            const text = typeof reply.data.text === 'string' ? reply.data.text : ''
            setState({
              phase: 'ready',
              path: target,
              text,
              baseText: text,
              baseVersion: String(reply.data.version ?? ''),
              baseRevision: String(reply.data.revision ?? ''),
              eol: typeof reply.data.eol === 'string' ? reply.data.eol : 'LF',
              eolPolicy: 'auto',
              bom: reply.data.bom === true,
              truncated: reply.data.truncated === true,
              size: Number(reply.data.size ?? 0),
              error: '',
            })
          },
          (error) => {
            if (controller.signal.aborted) return
            setState(current => ({
              ...current,
              phase: 'failed',
              error: error instanceof Error ? error.message : String(error),
            }))
          },
        )
        return () => controller.abort()
      }, [sessionId, target, requestToken])

      // Fetch the engine only once the buffer is on screen: not before the read
      // (cancelled opens would pay 750 KiB) or in its tick (text would wait
      // behind the parser).
      React.useEffect(() => {
        if (state.phase !== 'ready' || engineModule !== null) return undefined
        let alive = true
        loadEditorEngine().then((engine) => {
          if (alive && engine !== null) setEngineModule(engine)
        })
        return () => { alive = false }
      }, [state.phase, engineModule])

      // Create the view only after the host element renders (`engineModule`
      // non-null), so it never races the element it mounts into.
      React.useEffect(() => {
        const host = cmHostRef.current
        if (engineModule === null || host === null || state.phase !== 'ready') return undefined
        const engine = engineModule.createEditorEngine({
          parent: host,
          doc: stateRef.current.text,
          language: languageOfPath(target),
          indent: indentFor(target),
          path: target,
          wrap: wrapRef.current === true,
          onChange: (text) => {
            cmTextRef.current = text
            setNotice('')
            setState(current => (current.text === text ? current : { ...current, text }))
          },
          // Read via refs: the engine outlives this render and its state closures.
          onSave: () => handlersRef.current.save?.(),
          onFind: () => handlersRef.current.openFind?.(),
          onEscape: () => handlersRef.current.escape?.(),
        })
        viewRef.current = engine
        cmTextRef.current = stateRef.current.text
        engine.focus()
        return () => {
          engine.destroy()
          viewRef.current = null
        }
      }, [engineModule, target, state.phase])

      // Push external buffers (load, reload, conflict reload) into the engine,
      // comparing against `cmTextRef` so keystrokes are not re-dispatched and
      // the caret does not jump.
      React.useEffect(() => {
        const engine = viewRef.current
        if (engine === null || state.text === cmTextRef.current) return
        cmTextRef.current = state.text
        engine.setValue(state.text)
      }, [state.text])

      // Wrapping is a view preference, not a document change.
      React.useEffect(() => {
        viewRef.current?.setWrap?.(wrap === true)
      }, [wrap])

      // Gutter scrolls with the text; two scroll ports would desynchronise.
      const syncScroll = React.useCallback(() => {
        const area = textareaRef.current
        const gutter = gutterRef.current
        if (area === null || gutter === null) return
        gutter.scrollTop = area.scrollTop
      }, [])

      // Recomputed from the text so a stale match list cannot span a keystroke.
      const found = React.useMemo(
        () => (state.phase === 'ready'
          ? findMatches(state.text, find.query, { caseSensitive: find.caseSensitive })
          : { matches: [], capped: false }),
        [state.phase, state.text, find.query, find.caseSensitive],
      )

      /**
       * Select one match and scroll it into view. Selection highlights it; the
       * scroll uses arithmetic only with wrapping off, otherwise focuses the
       * area to let the browser scroll the caret, then returns focus to the
       * query box so Enter keeps stepping.
       */
      const revealMatch = React.useCallback((match) => {
        if (match === undefined) return
        const engine = viewRef.current
        if (engine !== null) {
          // CodeMirror owns scrolling and centres the match either way.
          engine.reveal(match.start, match.end)
          return
        }
        const area = textareaRef.current
        if (area === null) return
        area.setSelectionRange(match.start, match.end)
        if (wrap !== true) {
          const line = lineIndexOf(state.text, match.start)
          area.scrollTop = revealScrollTop(line, area.clientHeight, lineHeight)
          return
        }
        if (typeof area.focus === 'function') {
          area.focus()
          const scrolled = area.scrollTop
          findRef.current?.focus?.()
          area.scrollTop = scrolled
        }
      }, [state.text, wrap, lineHeight])

      // Reveal the first match as the query is typed, from the handler rather
      // than an effect: an effect would also fire on text edits and yank the caret.
      const revealFirstOf = React.useCallback((query, caseSensitive) => {
        const next = findMatches(state.text, query, { caseSensitive })
        const first = next.matches[0]
        if (first !== undefined) revealMatch(first)
        return first === undefined ? -1 : 0
      }, [state.text, revealMatch])

      const changeQuery = React.useCallback((value) => {
        setFind(current => ({
          ...current,
          query: value,
          index: revealFirstOf(value, current.caseSensitive),
        }))
      }, [revealFirstOf])

      const toggleFindCase = React.useCallback(() => {
        setFind(current => ({
          ...current,
          caseSensitive: current.caseSensitive !== true,
          index: revealFirstOf(current.query, current.caseSensitive !== true),
        }))
      }, [revealFirstOf])

      /**
       * Open the find bar, seeded from the selected text (single-line only)
       * so Ctrl+F again searches the selection.
       */
      const openFind = React.useCallback(() => {
        const area = textareaRef.current
        const engine = viewRef.current
        const chosen = engine !== null
          ? engine.selectionText()
          : (area !== null && area.selectionEnd > area.selectionStart
            ? state.text.slice(area.selectionStart, area.selectionEnd)
            : '')
        const seed = chosen !== '' && !chosen.includes('\n') ? chosen : find.query
        setFind(current => ({
          ...current,
          open: true,
          query: seed,
          index: seed === '' || seed === find.query ? current.index : revealFirstOf(seed, current.caseSensitive),
        }))
      }, [state.text, find.query, revealFirstOf])

      const closeFind = React.useCallback(() => {
        // Collapse the selection to its end after a find: leaving it selected
        // would make the next typed character replace the match.
        const area = textareaRef.current
        const engine = viewRef.current
        if (engine !== null) engine.collapseSelection()
        else if (area !== null) area.setSelectionRange(area.selectionEnd, area.selectionEnd)
        setFind(current => ({ ...current, open: false, index: -1 }))
        if (engine !== null) engine.focus()
        else area?.focus?.()
      }, [])

      const stepFind = React.useCallback((direction) => {
        const index = stepMatchIndex(found.matches.length, find.index, direction)
        const match = found.matches[index]
        if (match !== undefined) revealMatch(match)
        setFind(current => ({ ...current, index }))
      }, [find.index, found.matches, revealMatch])

      // Focus and select the query box when the bar opens.
      React.useEffect(() => {
        if (find.open !== true) return
        findRef.current?.focus?.()
        findRef.current?.select?.()
      }, [find.open])

      const onFindKeyDown = React.useCallback((event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          closeFind()
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          stepFind(event.shiftKey ? -1 : 1)
        }
      }, [closeFind, stepFind])

      /**
       * Save the buffer. `overwrite` is the only post-conflict write path and
       * still re-reads current tokens first, so every save stays conditional.
       */
      const save = React.useCallback(async ({ overwrite = false } = {}) => {
        if (state.phase !== 'ready' || saving) return
        if (state.truncated) return
        // Pin the save to this file: the panel may switch tabs while the request
        // is in flight, and the reply must not land in another tab.
        const savingPath = target
        const sent = state.text
        setSaving(true)
        setNotice('')
        // Reads the live "which tab is on screen" answer after an await.
        const stillActive = () => stateRef.current.path === savingPath
        try {
          let tokens = expectedTokens({ version: state.baseVersion, revision: state.baseRevision })
          if (overwrite) {
            // Re-read tokens even after "your version wins": a second change
            // since the 409 is refused like any other conflict.
            const query = new URLSearchParams({ sessionId, path: target })
            const fresh = await requestJson(`${API.readText}?${query.toString()}`)
            if (!fresh.ok || fresh.data?.ok !== true) {
              if (stillActive()) setNotice(typeof fresh.data?.error === 'string' ? fresh.data.error : t('edit.failed'))
              return
            }
            tokens = expectedTokens({ version: String(fresh.data.version ?? ''), revision: String(fresh.data.revision ?? '') })
          }
          // At most two attempts: the second only when the refusal proved the
          // bytes match but the token moved. A second refusal is a real conflict.
          let reply
          for (let attempt = 1; ; attempt += 1) {
            reply = await requestJson(API.writeText, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                sessionId,
                path: target,
                text: sent,
                // `auto` keeps the file's current ending; explicit EOL converts.
                eol: state.eolPolicy === 'auto' ? 'auto' : state.eolPolicy,
                bom: state.bom,
                expected: tokens,
              }),
            })
            if (reply.status !== 409 || attempt > 1) break
            const current = reply.data?.current
            if (!movedTokenOnly(current, tokens.revision)) break
            // Token-only move: adopt the new token and save immediately.
            tokens = expectedTokens({
              version: String(current.version ?? ''),
              revision: String(current.revision ?? ''),
            })
          }
          if (reply.status === 409) {
            if (!stillActive()) return
            setConflict({
              version: String(reply.data?.current?.version ?? ''),
              revision: String(reply.data?.current?.revision ?? ''),
            })
            return
          }
          if (!reply.ok || reply.data?.ok !== true) {
            if (stillActive()) {
              setNotice(typeof reply.data?.error === 'string' ? reply.data.error : `${t('edit.saveFailed')} (HTTP ${reply.status})`)
            }
            return
          }
          // The save landed on a tab that is no longer active: rebase its draft
          // on the tokens this save produced instead of clearing it.
          if (!stillActive()) {
            const draft = openTabs.draft(sessionId, savingPath)
            if (draft !== null && draft.text !== sent) {
              openTabs.remember(sessionId, savingPath, {
                ...draft,
                baseText: sent,
                baseVersion: String(reply.data.version ?? ''),
                baseRevision: String(reply.data.revision ?? ''),
                eol: typeof reply.data.eol === 'string' ? reply.data.eol : draft.eol,
                eolPolicy: 'auto',
              })
            } else {
              openTabs.remember(sessionId, savingPath, null)
            }
            onSaved?.(reply.data)
            return
          }
          setConflict(null)
          setConfirmOverwrite(false)
          // Advance only the baseline so text typed during the request survives.
          setState(current => ({
            ...current,
            baseText: sent,
            baseVersion: String(reply.data.version ?? ''),
            baseRevision: String(reply.data.revision ?? ''),
            // Adopt the ending the server actually wrote after auto resolution.
            eol: typeof reply.data.eol === 'string' ? reply.data.eol : current.eol,
            eolPolicy: 'auto',
          }))
          setNotice(t('edit.saved'))
          onSaved?.(reply.data)
        } catch (error) {
          if (stillActive()) {
            setNotice(`${t('edit.saveFailed')}: ${error instanceof Error ? error.message : String(error)}`)
          }
        } finally {
          setSaving(false)
        }
      }, [state, saving, sessionId, target, t, onSaved])

      const reload = React.useCallback(() => {
        setConflict(null)
        setConfirmOverwrite(false)
        setNotice('')
        // Reload clears the draft so the disk copy is shown.
        openTabs.remember(sessionId, target, null)
        setRequestToken(value => value + 1)
      }, [sessionId, target])

      /**
       * Textarea keys: Tab, Shift+Tab, Ctrl/Cmd+F, Ctrl/Cmd+S and Escape; the
       * rest stay with the browser. The listener is scoped to the panel, not
       * document, so composer or dialogs keep their own Escape.
       */
      /**
       * Close the find bar first, then the panel: one layer per Escape press.
       */
      const handleEscape = React.useCallback(() => {
        if (find.open === true) closeFind()
        else close()
      }, [find.open, closeFind, close])

      const onTextareaKeyDown = React.useCallback((event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          handleEscape()
          return
        }
        if ((event.ctrlKey || event.metaKey) && !event.altKey && (event.key === 'f' || event.key === 'F')) {
          // The browser's find cannot act on this buffer and would match the page.
          event.preventDefault()
          openFind()
          return
        }
        if ((event.ctrlKey || event.metaKey) && !event.altKey && (event.key === 's' || event.key === 'S')) {
          event.preventDefault()
          void save()
          return
        }
        if (event.key !== 'Tab') return
        event.preventDefault()
        const area = event.currentTarget
        const indent = indentFor(target)
        if (event.shiftKey) {
          // Un-indent removes at most one indent unit from line start; fewer
          // spaces or a tab are left alone rather than half-removed.
          const value = area.value
          const caret = area.selectionStart
          const lineStart = value.lastIndexOf('\n', Math.max(0, caret - 1)) + 1
          let remove = 0
          while (remove < indent.length && value.charAt(lineStart + remove) === ' ') remove += 1
          if (remove === 0) return
          area.setSelectionRange(lineStart, lineStart + remove)
          if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
            const ran = document.execCommand('delete')
            if (ran === true) {
              setState(current => ({ ...current, text: area.value }))
              return
            }
          }
          const next = `${value.slice(0, lineStart)}${value.slice(lineStart + remove)}`
          setState(current => ({ ...current, text: next }))
          return
        }
        // `insertAtCaret` runs the browser's own command so the insert joins
        // undo history; read the DOM value back so caret stays consistent.
        const spliced = insertAtCaret(area, indent)
        setState(current => ({ ...current, text: spliced === undefined ? area.value : spliced }))
      }, [handleEscape, save, target])

      const onChange = React.useCallback((event) => {
        const value = event.target.value
        setState(current => ({ ...current, text: value }))
        setNotice('')
      }, [])

      const toggleWrap = React.useCallback(() => {
        setWrap((current) => {
          const next = current !== true
          writeWrap(next)
          return next
        })
      }, [])

      const changeFontSize = React.useCallback(async (value) => {
        const next = fontSizeOf(value)
        const previous = fontSize
        // Paint immediately; the host store round trip must not lag the field.
        setFontSize(next)
        setFontSizeText(String(next))
        if (typeof onFontSize !== 'function') return
        try {
          const stored = await onFontSize(next)
          // The server's normalized value is authoritative; roll back a
          // rejected or clamped value rather than showing it.
          if (stored === null) {
            setFontSize(previous)
            setFontSizeText(String(previous))
          } else if (stored !== undefined) {
            setFontSize(fontSizeOf(stored))
            setFontSizeText(String(fontSizeOf(stored)))
          }
        } catch {
          setFontSize(previous)
          setFontSizeText(String(previous))
        }
      }, [fontSize, onFontSize])

      // Keep raw typing until a whole in-range pixel is entered; normalize on blur.
      const typeFontSize = React.useCallback((raw) => {
        const text = String(raw ?? '')
        setFontSizeText(text)
        const size = Number(text)
        if (text !== '' && Number.isInteger(size) && size >= EDITOR_FONT_MIN && size <= EDITOR_FONT_MAX) {
          void changeFontSize(size)
        }
      }, [changeFontSize])
      const commitFontSize = React.useCallback(() => {
        const next = fontSizeOf(fontSizeText)
        setFontSizeText(String(next))
        if (next !== fontSize) void changeFontSize(next)
      }, [fontSize, fontSizeText, changeFontSize])

      // Engine reads handlers through the ref so it calls this render's closures.
      handlersRef.current = { save, openFind, closeFind, escape: handleEscape }

      const name = baseNameOf(target)
      // Inline, the panel is the file's view; show the full path since tabs
      // may share a basename.
      const title = inline ? target : t('edit.title', { name })

      // Counter derived from the held index, not recounted from selection.
      const findTotal = found.capped ? `${FIND_MATCH_CAP}+` : String(found.matches.length)
      const findLabel = find.query === ''
        ? ''
        : found.matches.length === 0
          ? t('edit.findNone')
          : t('edit.findCount', { current: (find.index < 0 ? 0 : find.index) + 1, total: findTotal })

      const findBar = find.open !== true || state.phase !== 'ready'
        ? null
        : jsxs('div', { className: 'sshwsp-editor-find', children: [
          jsx('input', {
            ref: findRef,
            className: 'sshwsp-editor-find-input',
            type: 'search',
            value: find.query,
            placeholder: t('edit.findHint'),
            'aria-label': t('edit.find'),
            onChange: (event) => changeQuery(event.target.value),
            onKeyDown: onFindKeyDown,
          }),
          jsx('span', {
            className: 'sshwsp-editor-find-count',
            'aria-live': 'polite',
            children: findLabel,
          }),
          jsx('button', {
            type: 'button',
            className: 'sshwsp-btn sshwsp-editor-find-case',
            'aria-pressed': find.caseSensitive ? 'true' : 'false',
            title: t('edit.findCase'),
            onClick: toggleFindCase,
            children: 'Aa',
          }),
          jsx('button', {
            type: 'button',
            className: 'sshwsp-icon-btn',
            title: t('edit.findPrev'),
            'aria-label': t('edit.findPrev'),
            onClick: () => stepFind(-1),
            // Rotate the icon: a text arrow beside plugin glyphs looks broken.
            children: jsx(ChevronIcon, { style: { transform: 'rotate(180deg)' } }),
          }),
          jsx('button', {
            type: 'button',
            className: 'sshwsp-icon-btn',
            title: t('edit.findNext'),
            'aria-label': t('edit.findNext'),
            onClick: () => stepFind(1),
            children: jsx(ChevronIcon, {}),
          }),
          jsx('button', {
            type: 'button',
            className: 'sshwsp-icon-btn',
            title: t('edit.findClose'),
            'aria-label': t('edit.findClose'),
            onClick: closeFind,
            children: jsx(CloseIcon, {}),
          }),
        ]})

      let body
      if (state.phase === 'loading') {
        body = jsx('div', { className: 'sshwsp-editor-state', children: t('edit.loading') })
      } else if (state.phase === 'failed') {
        body = jsxs('div', { className: 'sshwsp-editor-state sshwsp-editor-state-error', children: [
          jsx('p', { children: t('edit.failed') }),
          jsx('p', { className: 'sshwsp-editor-detail', children: state.error }),
          jsx('button', { type: 'button', className: 'sshwsp-btn', onClick: reload, children: t('edit.reload') }),
        ]})
      } else {
        body = jsxs('div', { className: 'sshwsp-editor-body', children: [
          state.truncated
            ? jsx('p', { className: 'sshwsp-editor-warn', children: t('edit.truncated', { size: formatBytes(state.size) }) })
            : null,
          jsxs('div', { className: 'sshwsp-editor-code', children: [
            // Two editors, one buffer: CodeMirror when loaded, else the pinned
            // textarea fallback (also the pre-upgrade surface).
            engineModule !== null
              ? jsx('div', { className: 'sshwsp-editor-cm', ref: cmHostRef })
              : [
                jsx('pre', {
                  className: 'sshwsp-editor-gutter',
                  ref: gutterRef,
                  'aria-hidden': 'true',
                  style: { width: `${gutterWidth(lineCountCached(state.text))}ch` },
                  children: gutterNumbers(lineCountCached(state.text)).join('\n'),
                }),
                // Absolutely positioned overlay inside the textarea's box wrapper.
                jsxs('div', {
                  className: 'sshwsp-editor-area-box' + (highlighting ? ' sshwsp-editor-area-box-hl' : ''),
                  children: [
                    highlighting
                      ? jsx(HighlightLayer, { text: state.text, language, areaRef: textareaRef, lineHeight })
                      : null,
                    jsx('textarea', {
                      ref: textareaRef,
                      className: 'sshwsp-editor-area' + (wrap ? ' sshwsp-editor-area-wrap' : ''),
                      value: state.text,
                      spellCheck: false,
                      autoComplete: 'off',
                      autoCorrect: 'off',
                      autoCapitalize: 'off',
                      wrap: wrap ? 'soft' : 'off',
                      'aria-label': title,
                      onChange,
                      onKeyDown: onTextareaKeyDown,
                      onScroll: syncScroll,
                      onCompositionStart: () => setComposing(true),
                      onCompositionEnd: () => setComposing(false),
                    }),
                  ],
                }),
              ],
          ]}),
        ]})
      }

      // Fixed box over the preview body, portalled to `document.body` (via
      // `modalLayer`, just a portal) because transformed ancestors become the
      // containing block for fixed elements and scrolling ancestors clip them.
      // Not a dialog: no backdrop, focus trap or document Escape. Inline
      // panels are normal flex children of the view area, not portalled or
      // measured.
      const shell = jsxs('div', {
        ref: panelRef,
        className: 'sshwsp-editor-panel' + (inline ? ' sshwsp-editor-panel-inline' : ''),
        role: 'group',
        'aria-label': title,
        // One source for text metrics via two custom properties inherited by
        // both editors; position only for the overlay, never inline.
        style: {
          '--sshwsp-font-editor': `${fontSize}px`,
          '--sshwsp-editor-line-height': `${lineHeight}px`,
          ...(inline
            ? {}
            : {
              // Add the measured correction so viewport coordinates land correctly.
              left: `${rect.left + offset.x}px`,
              top: `${rect.top + offset.y}px`,
              width: `${rect.width}px`,
              height: `${rect.height}px`,
            }),
        },
        children: [
          // Tab strip of all files this session opened; inline mode lets the
          // host draw its own tabs.
          inline ? null : jsx('div', { className: 'sshwsp-editor-tabs', role: 'group', 'aria-label': t('edit.tabs'), children: tabPaths.map((tabPath) => jsxs('div', {
            className: 'sshwsp-editor-tab' + (tabPath === target ? ' sshwsp-editor-tab-active' : ''),
            children: [
              jsx('button', {
                type: 'button',
                // Not `role=tab`: no APG keyboard semantics are implemented here;
                // `aria-current` marks the visible file without overpromising.
                'aria-current': tabPath === target ? 'true' : undefined,
                // Disabled during a save because switching would lose the reply's tab.
                disabled: busy,
                className: 'sshwsp-editor-tab-name',
                // Full path as title: basenames can collide.
                title: tabPath,
                onClick: () => activateTab(tabPath),
                children: baseNameOf(tabPath),
              }),
              dirtyPaths.has(tabPath)
                ? jsx('span', { className: 'sshwsp-editor-tab-dirty', 'aria-hidden': 'true' })
                : null,
              jsx('button', {
                type: 'button',
                className: 'sshwsp-editor-tab-close',
                disabled: busy,
                title: t('edit.tabClose'),
                'aria-label': t('edit.tabClose'),
                onClick: () => closeTab(tabPath),
                children: jsx(CloseIcon, { size: 12 }),
              }),
            ],
          })) }),
          // Inline, the host's tab already shows the name; the header appears
          // only when it carries state the tab cannot (unsaved/save notice).
          !inline || dirty || notice !== ''
            ? jsxs('div', { className: 'sshwsp-editor-head', children: [
              inline ? null : jsx('span', { className: 'sshwsp-editor-title', children: title }),
              dirty ? jsx('span', { className: 'sshwsp-editor-dirty', children: t('edit.dirty') }) : null,
              notice !== ''
                ? jsx('span', {
                  className: 'sshwsp-editor-notice',
                  // Save results are otherwise invisible to a screen reader.
                  role: 'status',
                  'aria-live': 'polite',
                  children: notice,
                })
                : null,
              inline
                ? null
                : jsx('button', {
                  type: 'button',
                  className: 'sshwsp-icon-btn',
                  title: t('edit.close'),
                  'aria-label': t('edit.close'),
                  onClick: close,
                  children: jsx(CloseIcon, {}),
                }),
            ]})
            : null,
          conflict !== null
            ? jsxs('div', {
              className: 'sshwsp-editor-conflict',
              role: 'alertdialog',
              // Without an accessible name the alertdialog announces only "dialog".
              'aria-labelledby': 'sshwsp-editor-conflict-title',
              children: [
                jsx('p', { id: 'sshwsp-editor-conflict-title', className: 'sshwsp-editor-conflict-title', children: t('edit.conflictTitle') }),
              jsx('p', { className: 'sshwsp-editor-detail', children: t('edit.conflictBody') }),
              confirmOverwrite
                ? jsx('p', { className: 'sshwsp-editor-conflict-confirm', children: t('edit.conflictConfirm') })
                : null,
              jsxs('div', { className: 'sshwsp-editor-actions', children: [
                // Reload first and default: it is the only action that cannot
                // lose work; putting overwrite first would trap users.
                jsx('button', {
                  type: 'button',
                  className: 'sshwsp-btn sshwsp-btn-primary',
                  disabled: saving,
                  onClick: reload,
                  children: t('edit.conflictReload'),
                }),
                confirmOverwrite
                  ? jsx('button', {
                    type: 'button',
                    className: 'sshwsp-btn',
                    disabled: saving,
                    onClick: () => { void save({ overwrite: true }) },
                    children: t('edit.conflictConfirmYes'),
                  })
                  : jsx('button', {
                    type: 'button',
                    className: 'sshwsp-btn',
                    disabled: saving,
                    onClick: () => setConfirmOverwrite(true),
                    children: t('edit.conflictOverwrite'),
                  }),
              ]}),
            ]})
            : null,
          findBar,
          body,
          jsxs('div', { className: 'sshwsp-editor-foot', children: [
            // Do not claim file facts while another tab's buffer is loading.
            state.phase === 'ready'
              ? jsx('span', { className: 'sshwsp-editor-meta', children: t('edit.lines', { count: lineCountCached(state.text) }) })
              : null,
            // Show the current ending under `auto`, the chosen ending otherwise.
            // Server contract: `eol` is sent per save (`auto` keeps detected).
            state.phase === 'ready'
              ? jsx('select', {
                className: 'sshwsp-editor-meta sshwsp-editor-eol sshwsp-select sshwsp-select-chip',
                title: t('edit.eolHint'),
                'aria-label': t('edit.eolLabel'),
                value: state.eolPolicy,
                onChange: (event) => {
                  const eolPolicy = event.target.value === 'LF' || event.target.value === 'CRLF' ? event.target.value : 'auto'
                  setState(current => ({ ...current, eolPolicy }))
                },
                children: [
                  jsx('option', { value: 'auto', children: `${t('edit.eolAuto')} (${state.eol === 'CRLF' ? 'CRLF' : 'LF'})` }),
                  jsx('option', { value: 'LF', children: 'LF' }),
                  jsx('option', { value: 'CRLF', children: 'CRLF' }),
                ],
              })
              : null,
            // Font size beside the line-ending control: both text-metric choices;
            // changes only CSS variables, never the document.
            state.phase === 'ready'
              ? jsx('span', {
                className: 'sshwsp-editor-meta sshwsp-editor-font sshwsp-fontsize',
                title: t('edit.fontSizeHint'),
                children: [
                  jsx('input', {
                    className: 'sshwsp-fontsize-input',
                    type: 'number',
                    min: EDITOR_FONT_MIN,
                    max: EDITOR_FONT_MAX,
                    step: 1,
                    value: fontSizeText,
                    'aria-label': t('edit.fontSizeLabel'),
                    onChange: (event) => typeFontSize(event.target.value),
                    onBlur: commitFontSize,
                    onKeyDown: (event) => { if (event.key === 'Enter') commitFontSize() },
                  }),
                  jsx('span', { className: 'sshwsp-fontsize-unit', children: 'px' }),
                ],
              })
              : null,
            state.phase === 'ready' && state.bom
              ? jsx('span', { className: 'sshwsp-editor-meta', children: 'BOM' })
              : null,
            jsx('span', { className: 'sshwsp-editor-spacer' }),
            jsx('button', {
              type: 'button',
              className: 'sshwsp-btn sshwsp-editor-wrap',
              'aria-pressed': wrap ? 'true' : 'false',
              title: t('edit.wrapHint'),
              onClick: toggleWrap,
              children: t('edit.wrap'),
            }),
            // Inline mode has no preview to cancel back to; the tab's × closes it.
            inline
              ? null
              : jsx('button', {
                type: 'button',
                className: 'sshwsp-btn',
                disabled: saving || state.phase !== 'ready',
                onClick: close,
                children: t('edit.cancel'),
              }),
            jsx('button', {
              type: 'button',
              className: 'sshwsp-btn sshwsp-btn-primary',
              title: t('edit.saveHint'),
              disabled: saving || state.phase !== 'ready' || state.truncated,
              onClick: () => { void save() },
              children: saving ? t('edit.saving') : t('edit.save'),
            }),
          ]}),
        ],
      })
      return inline ? shell : modalLayer(shell)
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

    exports.FileEditAction = FileEditAction
    exports.FileEditorPanel = FileEditorPanel
    // Pure tab store, exported so suites can drive it without mounting a panel.
    exports.createTabStore = createTabStore
    exports.FilePagerPanel = FilePagerPanel
    exports.pageOf = pageOf
    exports.PAGE_BYTES = PAGE_BYTES
    exports.EditIcon = EditIcon
    // Editor box/coordinate helpers exported for tests without a browser.
    exports.paneBoxOf = paneBoxOf
    exports.useSelfCorrectingOffset = useSelfCorrectingOffset
    exports.lineCount = lineCount
    exports.gutterNumbers = gutterNumbers
    exports.gutterWidth = gutterWidth
    exports.isDirty = isDirty
    exports.movedTokenOnly = movedTokenOnly
    exports.refusalKey = refusalKey
    exports.expectedTokens = expectedTokens
    exports.findMatches = findMatches
    exports.stepMatchIndex = stepMatchIndex
    exports.lineIndexOf = lineIndexOf
    exports.revealScrollTop = revealScrollTop
    exports.EDITOR_LINE_HEIGHT = EDITOR_LINE_HEIGHT
    exports.EDITOR_FONT_MIN = EDITOR_FONT_MIN
    exports.EDITOR_FONT_MAX = EDITOR_FONT_MAX
    exports.EDITOR_FONT_SIZE_DEFAULT = EDITOR_FONT_SIZE_DEFAULT
    exports.clampFontSize = clampFontSize
    exports.lineHeightFor = lineHeightFor
    exports.fontSizeOf = fontSizeOf
    exports.FIND_MATCH_CAP = FIND_MATCH_CAP
    // Colour-layer syntax table and pure scan/window helpers exported for tests.
    exports.LANGUAGES = LANGUAGES
    exports.HIGHLIGHT_MAX_CHARS = HIGHLIGHT_MAX_CHARS
    exports.HIGHLIGHT_OVERSCAN = HIGHLIGHT_OVERSCAN
    exports.languageOfPath = languageOfPath
    exports.highlightLine = highlightLine
    exports.tokenSpans = tokenSpans
    exports.firstChangedLine = firstChangedLine
    exports.visibleLineRange = visibleLineRange
    exports.highlightEnabled = highlightEnabled
    exports.createHighlightCache = createHighlightCache
    exports.syncHighlightCache = syncHighlightCache
    exports.tokensAt = tokensAt
    return module.exports
  },
})
