import * as React from 'react'
import { jsx, jsxs, Fragment } from 'react/jsx-runtime'

export {
  ABOUT_LINKS,
  CappedList,
  DiscardChoices,
  LOCAL_TOOL_GROUPS,
  LazyAuditPane,
  LazyForwardsSection,
  MissingHostMark,
  PANEL_TABPANEL_ID,
  PANEL_TABS,
  PANEL_TAB_KEYS,
  SHOW_SELF_CHECK_SECTION,
  SelfCheckList,
  TipMark,
  findingToneOf,
  missingHostOf,
  panelTabIdOf,
  selfCheckSummary,
  workspaceAliasOf,
}

// Loaded after boot: the sidebar row and file-tree bridges are all boot
// needs. Everything below is reached through the main bundle by package id
// (pinned by `tests/client/client-chunk-smoke.mjs`).

// =========================================================================
// Main panel
// =========================================================================
// Forwards and audit are lazy chunks declared in `client.chunks.js`;
// `client-map.mjs --check-deps` checks their borrows. `React.lazy` needs a
// loader that rejects cleanly: a chunk that fails must not suspend forever.
const forwardsModule = () => require.async('./client.forwards.js')
const LazyForwardsSection = React.lazy(async () => {
  const loaded = await forwardsModule()
  return { default: loaded.ForwardsSection }
})
const panelAuditModule = () => require.async('./client.panel-audit.js')
const LazyAuditPane = React.lazy(async () => {
  const loaded = await panelAuditModule()
  return { default: loaded.AuditPane }
})

/**
 * Where the panel's three exits and its one ask point live.
 * Hard-coded because the browser bundle cannot read package.json, and
 * pinned by `tests/client/client-shape-smoke.mjs` against the package's
 * `repository` field. `tree/main`/`blob/main` are explicit: guessing the
 * default branch would 404 on a renamed branch.
 */
const REPOSITORY_URL = 'https://github.com/siqyka/dsh-ssh-workspace'
const ABOUT_LINKS = Object.freeze({
  star: REPOSITORY_URL,
  items: Object.freeze([
    // No repository link: the Star row above already is one.
    Object.freeze({ key: 'about.docs', href: `${REPOSITORY_URL}/tree/main/docs` }),
    Object.freeze({ key: 'about.changelog', href: `${REPOSITORY_URL}/blob/main/CHANGELOG.md` }),
  ]),
})

/**
 * The host alias a `ssh://` workspace path belongs to, or null.
 * A local parse, not the kernel's `remoteTargetOf`: the boot chunks' names
 * are not available to this later chunk, so borrowing it would make the
 * marks calls silent no-ops. Only the leading alias segment is needed.
 */
function workspaceAliasOf (workspacePath) {
  const match = /^ssh:\/\/([^/]+)\//u.exec(String(workspacePath))
  return match === null ? null : match[1]
}

/**
 * The alias of a workspace whose host is missing from the host list, or
 * null. Only consulted when the listing is COMPLETE: an unreadable store or
 * skipped entries must not turn "could not look" into "it is gone".
 */
function missingHostOf (workspacePath, knownAliases, listingComplete) {
  if (!listingComplete) return null
  const alias = workspaceAliasOf(workspacePath)
  if (alias === null) return null
  return knownAliases.has(alias) ? null : alias
}

/**
 * The red exclamation shown before a workspace whose host is gone.
 * `role="img"` plus `aria-label` (not a bare glyph) so it reaches
 * assistive tech, not just a tooltip.
 */
function MissingHostMark ({ alias, text }) {
  const label = text.replace('{alias}', alias)
  return jsx('span', {
    className: 'sshwsp-hostgone',
    role: 'img',
    'aria-label': label,
    title: label,
    children: '!',
  })
}

// Tip bubble ids: a module counter rather than React.useId, since this
// chunk runs against whatever React the Host ships and marks never cross
// a hydration boundary.
let tipSeq = 0

/**
 * An explanation kept one gesture away for rules too long to sit inline.
 * Focusable and opens on focus as well as hover, wired with
 * `aria-describedby`; `preventDefault` on click keeps a `<label>` from
 * toggling its checkbox. Only static text belongs here.
 */
function TipMark ({ label, text }) {
  const idRef = React.useRef(null)
  if (idRef.current === null) {
    tipSeq += 1
    idRef.current = `sshwsp-tip-${tipSeq}`
  }
  const id = idRef.current
  return jsxs('span', {
    className: 'sshwsp-tipwrap',
    children: [
      jsx('span', {
        className: 'sshwsp-tipmark',
        tabIndex: 0,
        'aria-label': label,
        'aria-describedby': id,
        onClick: (event) => { event.preventDefault() },
        children: '?',
      }),
      jsx('span', { className: 'sshwsp-tip', id, role: 'tooltip', children: text }),
    ],
  })
}

/**
 * The two questions "delete" asks, rendered inside the armed row. Both
 * start checked and can be cleared independently; with both cleared the
 * caller disables confirm rather than picking silently.
 * "Delete sessions" actually ARCHIVES them (DSH has no session-delete
 * API; files stay on disk); the tooltip says so.
 */
function DiscardChoices ({ t, record, sessions, busy, onRecord, onSessions }) {
  return jsxs(Fragment, { children: [
    jsx('label', {
      className: 'sshwsp-check',
      title: t('workspace.deleteRecordHint'),
      children: [
        jsx('input', {
          type: 'checkbox',
          checked: record,
          disabled: busy,
          onChange: (event) => onRecord(event.target.checked),
        }),
        jsx('span', { children: t('workspace.deleteRecord') }),
      ],
    }),
    jsx('label', {
      className: 'sshwsp-check',
      title: t('workspace.deleteSessionsHint'),
      children: [
        jsx('input', {
          type: 'checkbox',
          checked: sessions,
          disabled: busy,
          onChange: (event) => onSessions(event.target.checked),
        }),
        jsx('span', { children: t('workspace.deleteSessions') }),
      ],
    }),
  ]})
}

/**
 * Whether the panel renders its own self-check section. Gated off, not
 * deleted: `client-shape-smoke` greps this file, so a named flag lets the
 * suite pin the state while the facts stay in the advisory block, report,
 * `GET /self-check` and `ssh_workspace_status.selfCheck`.
 *
 * @type {boolean}
 */
const SHOW_SELF_CHECK_SECTION = false

/** How many rows a section shows before it starts scrolling. */
const LIST_CAP = 5

/**
 * Local-session SSH tool groups, in the same order and with the same ids as
 * `lib/core/tool-groups.js`. The entry group is required and cannot be
 * switched off; ssh:// sessions ignore this settings list entirely.
 */
const LOCAL_TOOL_GROUPS = Object.freeze(['entry', 'workspace', 'shell', 'transfer', 'forward'])

/** Layout effect when there is a DOM, plain effect otherwise. */
const useLayoutEffect = typeof window === 'undefined' ? React.useEffect : React.useLayoutEffect

/**
 * A timestamp as a clock time for the audit table: local time with the
 * date, because the ring can span days.
 *
 * @param {number} at - epoch ms.
 * @returns {string} `YYYY-MM-DD HH:MM:SS`, or an empty string for an invalid value.
 */
function formatAuditTime (at) {
  if (!Number.isFinite(at)) return ''
  const date = new Date(at)
  const pad = (value) => String(value).padStart(2, '0')
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/**
 * Cap a section at `cap` visible rows and scroll the rest. Height is
 * measured from the real rows (heights vary) and observed on the rows,
 * not on the box, which would feed back into its own height.
 */
function CappedList ({ className, children, cap = LIST_CAP }) {
  const ref = React.useRef(null)
  const [capHeight, setCapHeight] = React.useState(null)
  const rows = React.Children.toArray(children)

  useLayoutEffect(() => {
    const el = ref.current
    if (el === null || typeof ResizeObserver === 'undefined') return undefined
    const measure = () => {
      const items = Array.from(el.children)
      if (items.length <= cap) {
        setCapHeight(null)
        return
      }
      const style = window.getComputedStyle(el)
      const gap = Number.parseFloat(style.rowGap || style.gap || '0') || 0
      let height = gap * (cap - 1)
      for (const item of items.slice(0, cap)) height += item.getBoundingClientRect().height
      // +1 rounds sub-pixel heights up so the cap does not clip the last row.
      setCapHeight(Math.ceil(height) + 1)
    }
    measure()
    const observer = new ResizeObserver(measure)
    for (const item of Array.from(el.children)) observer.observe(item)
    return () => observer.disconnect()
  }, [rows.length, cap])

  return jsx('div', {
    ref,
    className: capHeight === null ? `sshwsp-cap ${className}` : `sshwsp-cap sshwsp-cap-scroll ${className}`,
    style: capHeight === null ? undefined : { maxHeight: `${capHeight}px` },
    children: rows,
  })
}

/**
 * Summarise one host's self-check rows as a pure function so the suite can
 * execute it, including empty rows ("not probed") and rows missing a
 * `missing` list whose names must come from the server's `missing`.
 *
 * @param {string[]} [missing] - the server's own absent list, used when rows are absent.
 */
function selfCheckSummary (rows, missing) {
  const list = Array.isArray(rows) ? rows : []
  const absent = list.filter(row => row.state === 'absent').map(row => row.tool)
  const unknown = list.filter(row => row.state !== 'present' && row.state !== 'absent').map(row => row.tool)
  // A host whose rows have not arrived still knows the missing count from
  // `/status` alone; naming them is what the expanded view is for.
  const absentCount = list.length === 0 && Array.isArray(missing) ? missing.length : absent.length
  return {
    absent,
    unknown,
    present: list.filter(row => row.state === 'present').length,
    total: list.length,
    absentCount,
  }
}

/**
 * Render one host's self-check rows. Present rows collapse into a count
 * so missing tools stand out; unknown rows stay visible without an install
 * hint (the hint belongs to a fact, not an absence).
 */
function SelfCheckList ({ rows, t }) {
  if (!Array.isArray(rows) || rows.length === 0) return null
  const present = rows.filter(row => row.state === 'present')
  const rest = rows.filter(row => row.state !== 'present')
  return jsxs('div', { className: 'sshwsp-check-list', children: [
    jsx('div', { className: 'sshwsp-entry-meta', children: `${present.length}/${rows.length} ${t('check.present')}` }),
    rest.map((row) => jsxs('div', {
      key: row.tool,
      className: `sshwsp-check-row sshwsp-check-${row.state}`,
      children: [
        jsx('span', { className: 'sshwsp-check-tool', children: row.tool }),
        jsx('span', {
          className: `sshwsp-status ${row.state === 'absent' ? 'sshwsp-status-warn' : 'sshwsp-status-off'}`,
          children: row.state === 'absent' ? t('check.absent') : t('check.unknown'),
        }),
        jsx('span', { className: 'sshwsp-entry-meta', children: row.detail ?? '' }),
        row.install !== undefined && jsx('span', { className: 'sshwsp-entry-meta', children: `${t('check.install')}${row.install}` }),
      ],
    })),
  ]})
}

// ---- Panel tabs --------------------------------------------------------
// Tab choice lives at module scope so it survives the Host unmounting the
// panel when the user returns to the conversation. Forwards and the report
// are sections of settings; the audit has its own tab because it is a log.
const PANEL_TABS = ['hosts', 'workspaces', 'audit', 'settings']
/** Copy key per tab, so the label list and the order stay one fact. */
const PANEL_TAB_KEYS = {
  hosts: 'panel.tabHosts',
  workspaces: 'panel.tabWorkspaces',
  audit: 'panel.tabAudit',
  settings: 'panel.tabSettings',
}
/** The single element the tab buttons control. */
const PANEL_TABPANEL_ID = 'sshwsp-panel-body'
const panelTabIdOf = (id) => `sshwsp-tab-${id}`
/**
 * The tone of one finding, for its badge.
 * Shared with the report's `reportLineTone`: WARN is amber, only text
 * naming something broken is red, and "could not be judged" is quiet, so
 * badge and report cannot describe one finding differently. An unconfirmed
 * host key is a WARN awaiting confirmation, not a broken thing.
 */
function findingToneOf (finding) {
  const detail = String(finding?.detail ?? '')
  if (/\bfailed\b/u.test(detail)) return 'bad'
  return finding?.state === 'warn' ? 'warn' : 'unknown'
}


/**
 * The panel page. `ctx` is threaded explicitly from the apply-time
 * container because the directory browser's batch download asks the Host's
 * folder chooser for a destination; a missing binding is a render-time
 * ReferenceError that blanks the whole slot.
 */
