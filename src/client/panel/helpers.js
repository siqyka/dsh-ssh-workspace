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
  PreferenceControls,
  SHOW_SELF_CHECK_SECTION,
  SelfCheckList,
  TipMark,
  connectionRowsOf,
  filterHostsByQuery,
  findingToneOf,
  missingHostOf,
  osVaultName,
  panelTabIdOf,
  selfCheckSummary,
  selfCheckRowsOf,
  workspaceAliasOf,
  workspaceTitleFor,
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

/**
 * Connection rows the panel renders, with the `/status` decorations merged in:
 * intent, boot-dial, failure and retry all decorate the same `conn` object (no
 * new prop), including hosts that have no pool record yet. A host waiting for
 * its first-connection confirmation is not broken: its row is created on
 * demand, marked for the trust prompt, and keeps the refusal out of the
 * failure text.
 *
 * @param {object} status - the `/status` payload.
 * @returns {Map<string, object>} alias to connection row.
 */
/**
 * Filter host rows for the panel search box: every space- or comma-separated
 * term (ASCII or full-width comma) must appear in the row's alias, address,
 * user, note or tags. Shares the haystack fields with `GET /hosts?query=`.
 *
 * @param {Array<object>} hosts - host rows from `GET /hosts`.
 * @param {string} query - raw search input.
 * @returns {Array<object>} matching rows, original order unchanged.
 */
function filterHostsByQuery (hosts, query) {
  if (!Array.isArray(hosts)) return []
  const terms = String(query ?? '').toLowerCase().split(/[\s,，]+/u).filter(Boolean)
  if (terms.length === 0) return hosts
  return hosts.filter(row => {
    const haystack = [row?.alias ?? '', row?.host ?? '', row?.user ?? '', row?.description ?? '', ...(Array.isArray(row?.tags) ? row.tags : [])]
      .join(' ')
      .toLowerCase()
    return terms.every(term => haystack.includes(term))
  })
}

function connectionRowsOf (status) {
  // Merge retry rows onto connection rows: a host dropped from the pool can
  // still have a retry entry.
  const connMap = new Map()
  for (const c of status.connections ?? []) connMap.set(c.alias, { ...c })
  const autoConnectSet = new Set(status.autoConnect ?? [])
  const connectingSet = new Set(status.connecting ?? [])
  const failureMap = new Map()
  for (const row of status.failures ?? []) {
    if (typeof row?.alias === 'string' && typeof row.error === 'string') failureMap.set(row.alias, row.error)
  }
  const ensureRow = (alias) => {
    if (!connMap.has(alias)) connMap.set(alias, { alias, state: 'broken', inFlight: 0 })
    return connMap.get(alias)
  }
  const unpinnedSet = new Set()
  for (const row of status.unpinnedHostKeys ?? []) {
    if (typeof row?.alias !== 'string') continue
    unpinnedSet.add(row.alias)
    const conn = ensureRow(row.alias)
    conn.hostKeyUnpinned = true
  }
  for (const alias of failureMap.keys()) {
    if (unpinnedSet.has(alias)) continue
    ensureRow(alias).failure = failureMap.get(alias)
  }
  for (const alias of connectingSet) ensureRow(alias).connecting = true
  for (const alias of autoConnectSet) ensureRow(alias).autoConnect = true
  for (const retry of status.reconnecting ?? []) {
    connMap.set(retry.alias, { ...ensureRow(retry.alias), retry })
  }
  return connMap
}

/**
 * A workspace's stored title, falling back to the last path segment when the
 * record is unregistered or untitled.
 *
 * @param {Array<{path: string, title?: string}>} workspaces - the stored records.
 * @param {string} wsPath - the stored `ssh://` workspace path.
 */
function workspaceTitleFor (workspaces, wsPath) {
  const record = (workspaces ?? []).find(workspace => workspace.path === wsPath)
  const title = typeof record?.title === 'string' ? record.title.trim() : ''
  if (title !== '') return title
  const trimmed = wsPath.replace(/[\\/]+$/u, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return cut >= 0 ? trimmed.slice(cut + 1) : trimmed
}

/**
 * Self-check rows: `/status` rows first, overlaid per alias by reports fetched
 * in the panel. The server cache survives panel unmounts; a local report wins
 * because it may be newer.
 */
function selfCheckRowsOf (status, checkReports) {
  return (status.selfCheck ?? []).length > 0
    ? (status.selfCheck ?? []).map((check) => ({
        alias: check.alias,
        missing: check.missing ?? [],
        rows: checkReports[check.alias]?.rows ?? check.rows ?? [],
      }))
    : Object.entries(checkReports).map(([alias, report]) => ({
        alias,
        missing: report.missing ?? [],
        rows: report.rows ?? [],
      }))
}

/**
 * Per-user preference rows: local-session SSH tool groups, browser file rows,
 * the transfer collision policy and where a clicked file opens. Each control
 * only saves its setting; the panel owns the request and the busy state.
 */
function PreferenceControls ({ t, status, fileViewBusy, saveFileViewPreference, vaultBusy, saveVaultAction }) {
  return jsxs(Fragment, { children: [
    // ---- SSH tools in local sessions
    // Grouped opt-in for non-ssh:// sessions only. The entry group is
    // always on, so local work keeps host discovery, mounting, remote exec
    // and status; ssh:// sessions always load every tool. The five groups
    // sit in one row on a normal-width settings pane; each label's `?`
    // carries its own hint instead of putting five sub-lines under them.
    jsx('div', { className: 'sshwsp-section-head', children: [
      jsxs('h3', {
        className: 'sshwsp-field-label-row',
        children: [
          jsx('span', { children: t('localtools.group') }),
          jsx(TipMark, { label: t('localtools.group'), text: t('localtools.hint') }),
        ],
      }),
    ]}),
    jsx('div', { className: 'sshwsp-toolgroups', children: LOCAL_TOOL_GROUPS.map((id) => {
      const selected = Array.isArray(status.preferences?.localToolGroups) ? status.preferences.localToolGroups : []
      const on = selected.includes(id)
      return jsxs('label', {
        key: id,
        className: 'sshwsp-check sshwsp-toolgroup',
        children: [
          jsx('input', {
            type: 'checkbox',
            className: 'sshwsp-switch',
            checked: on,
            disabled: fileViewBusy,
            onChange: (event) => {
              const next = LOCAL_TOOL_GROUPS.filter(group => group === id ? event.target.checked : selected.includes(group))
              saveFileViewPreference({ localToolGroups: next })
            },
          }),
          jsx('span', { className: 'sshwsp-check-text', children: jsxs('span', {
            className: 'sshwsp-field-label-row',
            children: [
              jsx('span', { className: 'sshwsp-toolgroup-name', children: t(`localtools.${id}`) }),
              jsx(TipMark, { label: t(`localtools.${id}`), text: t(`localtools.${id}Hint`) }),
            ],
          }) }),
        ],
      })
    }) }),
    // ---- Browse dialogs
    // Where files may appear in the two directory pickers.
    jsx('div', { className: 'sshwsp-section-head', children: [
      jsx('h3', { children: t('fileview.browserGroup') }),
    ]}),
    // Files as context rows, never pickable: off by default so a file does
    // not get in the way of choosing a directory.
    jsx('label', {
      className: 'sshwsp-check sshwsp-check-stacked',
      children: [
        jsx('input', {
          type: 'checkbox',
          className: 'sshwsp-switch',
          checked: status.preferences?.showFiles === true,
          disabled: fileViewBusy,
          onChange: (event) => saveFileViewPreference({ showFiles: event.target.checked }),
        }),
        jsxs('span', { className: 'sshwsp-check-text', children: [
          jsxs('span', { className: 'sshwsp-field-label-row', children: [
            jsx('span', { className: 'sshwsp-field-label', children: t('fileview.showFiles') }),
            jsx(TipMark, { label: t('fileview.showFiles'), text: t('fileview.showFilesHint') }),
          ]}),
        ]}),
      ],
    }),
    // ---- Transfers (name collision policy)
    // Between browser and viewer settings because it governs both.
    // A two-state control: "ask" is a real behaviour, not the negation of
    // overwrite.
    jsx('div', { className: 'sshwsp-section-head', children: [
      jsx('h3', { children: t('transfer.group') }),
    ]}),
    jsxs('div', { className: 'sshwsp-seg-row', children: [
      jsxs('span', { className: 'sshwsp-field-label-row', children: [
        jsx('span', { className: 'sshwsp-field-label', children: t('transfer.policy') }),
        jsx(TipMark, { label: t('transfer.policy'), text: t('transfer.policyHint') }),
      ]}),
      jsx('div', {
        className: 'sshwsp-seg',
        role: 'radiogroup',
        'aria-label': t('transfer.policy'),
        children: ['overwrite', 'ask'].map((mode) => {
          const on = (status.preferences?.transferPolicy ?? 'ask') === mode
          return jsx('button', {
            key: mode,
            type: 'button',
            role: 'radio',
            'aria-checked': on,
            className: on ? 'sshwsp-seg-btn sshwsp-seg-btn-on' : 'sshwsp-seg-btn',
            disabled: fileViewBusy,
            onClick: () => { if (!on) saveFileViewPreference({ transferPolicy: mode }) },
            children: t(mode === 'overwrite' ? 'transfer.policyOverwrite' : 'transfer.policyAsk'),
          })
        }),
      }),
    ]}),
    // ---- File viewing (where a clicked tree file opens)
    // Two-state switch ("sidebar" vs "conversation"): a checkbox could only
    // say on/off.
    jsx('div', { className: 'sshwsp-section-head', children: [
      jsx('h3', { children: t('fileview.group') }),
    ]}),
    // Visible question label beside the segmented control, so the buttons
    // do not read as a section filter.
    jsxs('div', { className: 'sshwsp-seg-row', children: [
      jsx('span', { className: 'sshwsp-field-label', children: t('fileview.target') }),
      jsx('div', {
        className: 'sshwsp-seg',
        role: 'radiogroup',
        'aria-label': t('fileview.target'),
        children: ['sidebar', 'conversation'].map((mode) => {
          const on = (status.preferences?.fileView ?? 'sidebar') === mode
          return jsx('button', {
            key: mode,
            type: 'button',
            role: 'radio',
            'aria-checked': on,
            className: on ? 'sshwsp-seg-btn sshwsp-seg-btn-on' : 'sshwsp-seg-btn',
            disabled: fileViewBusy,
            onClick: () => { if (!on) saveFileViewPreference({ fileView: mode }) },
            children: t(mode === 'sidebar' ? 'fileview.sidebar' : 'fileview.conversation'),
          })
        }),
      }),
    ]}),
    // Composer is a sticky seat under the view area; this switch gives a
    // conversation file the whole column (default on). Only relevant when
    // the target is the conversation, so hidden otherwise.
    (status.preferences?.fileView ?? 'sidebar') === 'conversation' && jsx('label', {
      className: 'sshwsp-check sshwsp-composer-toggle',
      children: [
        jsx('input', {
          type: 'checkbox',
          className: 'sshwsp-switch',
          checked: status.preferences?.hideComposer !== false,
          disabled: fileViewBusy,
          onChange: (event) => saveFileViewPreference({ hideComposer: event.target.checked }),
        }),
        jsxs('span', { className: 'sshwsp-check-text', children: [
          jsx('span', { className: 'sshwsp-field-label', children: t('fileview.hideComposer') }),
        ]}),
      ],
    }),
    // ---- Credential vault
    // Where the master key that protects stored secrets lives. The panel owns
    // the request and busy state; this only shows the mode and the two actions.
    jsx(VaultControls, { t, vault: status.vault, vaultBusy, saveVaultAction }),
  ]})
}

/** Display name of the OS vault on THIS machine, picked from the backend name (browser OS as fallback). */
function osVaultName (t, backend) {
  if (backend === 'windows-dpapi') return t('vault.nameWindows')
  if (backend === 'macos-keychain') return t('vault.nameMac')
  if (backend === 'linux-libsecret') return t('vault.nameLinux')
  const ua = typeof navigator === 'undefined' ? '' : String(navigator.userAgent || navigator.platform || '')
  if (/win/iu.test(ua)) return t('vault.nameWindows')
  if (/mac/iu.test(ua)) return t('vault.nameMac')
  return t('vault.nameLinux')
}

/**
 * Credential-vault controls: current mode, OS vault availability and one action
 * (enable the OS vault, or move the key back to its file). The destructive half
 * asks for confirmation first; a missing `window.confirm` (tests, SSR) proceeds.
 */
function VaultControls ({ t, vault, vaultBusy, saveVaultAction }) {
  const mode = vault?.mode === 'os' ? 'os' : 'file'
  const available = vault?.available === true
  const action = mode === 'os' ? 'disable' : 'enable'
  const blocked = vaultBusy === true || (action === 'enable' && !available)
  const reason = typeof vault?.reason === 'string' && vault.reason !== '' ? vault.reason : ''
  const details = available
    ? t('vault.available')
    : `${t('vault.unavailable')}${reason === '' ? '' : ` — ${t('vault.reason')}: ${reason}`}`
  const request = () => {
    const ask = t(action === 'enable' ? 'vault.enableConfirm' : 'vault.disableConfirm')
    const confirmed = typeof window === 'undefined' || typeof window.confirm !== 'function' ? true : window.confirm(ask)
    if (confirmed) saveVaultAction(action)
  }
  return jsxs(Fragment, { children: [
    jsx('div', { className: 'sshwsp-section-head', children: [
      jsxs('h3', { className: 'sshwsp-field-label-row', children: [
        jsx('span', { children: t('vault.group') }),
        jsx(TipMark, { label: t('vault.group'), text: t('vault.hint', { vault: osVaultName(t, vault?.backend) }) }),
      ]}),
    ]}),
    jsxs('div', { className: 'sshwsp-seg-row', children: [
      jsx('span', { className: 'sshwsp-field-label', children: t('vault.mode') }),
      jsx('span', {
        className: available ? 'sshwsp-status sshwsp-status-ok' : 'sshwsp-status sshwsp-status-off',
        children: t(mode === 'os' ? 'vault.modeOs' : 'vault.modeFile'),
      }),
    ]}),
    details === '' ? null : jsx('div', { className: 'sshwsp-entry-meta', children: details }),
    jsxs('div', { className: 'sshwsp-seg-row', children: [
      jsx('button', {
        type: 'button',
        className: 'sshwsp-btn',
        disabled: blocked,
        onClick: request,
        children: t(action === 'enable' ? 'vault.enable' : 'vault.disable'),
      }),
    ]}),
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
