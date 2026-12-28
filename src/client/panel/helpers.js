import * as React from 'react'
import { jsx, jsxs, Fragment } from 'react/jsx-runtime'

export {
  ABOUT_LINKS,
  CappedList,
  DiagnosisSummary,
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
  findingTitleOf,
  missingHostOf,
  nextConnectionFailureNotices,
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
 * Diff one `/status` snapshot against the failure messages already toasted, so
 * a failure is toasted ONCE when it appears (or changes) and re-toasted only
 * after it clears and happens again. `prevMap === null` seeds the baseline
 * without toasting, so opening the panel never replays old failures.
 *
 * @param {Map<string, string>|null} prevMap - previously seen failure per alias.
 * @param {object} status - `/status` payload (`failures` and `reconnecting`).
 * @returns {{map: Map<string, string>, added: Array<{alias: string, error: string}>}}
 */
function nextConnectionFailureNotices (prevMap, status) {
  const current = new Map()
  for (const row of status?.reconnecting ?? []) {
    if (typeof row?.alias === 'string' && typeof row?.lastError === 'string' && row.lastError !== '') {
      current.set(row.alias, row.lastError)
    }
  }
  for (const row of status?.failures ?? []) {
    // `failures` is the latest explicit connect failure; it wins over an
    // older `retry.lastError` for the same alias.
    if (typeof row?.alias === 'string' && typeof row?.error === 'string' && row.error !== '') {
      current.set(row.alias, row.error)
    }
  }
  const added = []
  if (prevMap !== null) {
    for (const [alias, error] of current) {
      if (prevMap.get(alias) !== error) added.push({ alias, error })
    }
  }
  return { map: current, added }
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
 * Settings preferences in four cards on a two-column grid: file settings
 * (file-reference fields and file-viewing / transfer controls separated by a
 * divider), local-session SSH tools & transfers, credential vault, and the
 * diagnostic report. Each control only saves its setting; the panel owns the
 * request, busy states and passthrough draft.
 */
function PreferenceControls ({
  t,
  status,
  loading,
  fileViewBusy,
  saveFileViewPreference,
  vaultBusy,
  saveVaultAction,
  passthroughSchemeValue,
  setPassthroughScheme,
  savePassthroughScheme,
  passthroughBusy,
  savePassthroughFallback,
  supportCard,
}) {
  return jsxs('div', { className: 'sshwsp-settings-cards', children: [
    jsx(FileReferenceCard, {
      t,
      status,
      loading,
      fileViewBusy,
      saveFileViewPreference,
      passthroughSchemeValue,
      setPassthroughScheme,
      savePassthroughScheme,
      passthroughBusy,
      savePassthroughFallback,
    }),
    jsxs('div', { className: 'sshwsp-card sshwsp-pref-card sshwsp-pref-vault', children: [
      jsx(VaultControls, { t, vault: status.vault, vaultBusy, saveVaultAction }),
    ] }),
    jsx(LocalToolsCard, { t, status, fileViewBusy, saveFileViewPreference }),
    jsxs('div', { className: 'sshwsp-card sshwsp-pref-card sshwsp-pref-diag', children: [supportCard] }),
  ] })
}

/** One left-label / right-segmented row inside a settings card. */
function PrefSegmentRow ({ label, tip, value, options, disabled, onPick }) {
  return jsxs('div', { className: 'sshwsp-seg-row sshwsp-pref-seg', children: [
    jsxs('span', { className: 'sshwsp-field-label-row', children: [
      jsx('span', { className: 'sshwsp-field-label', children: label }),
      tip !== undefined && jsx(TipMark, { label, text: tip }),
    ] }),
    jsx('div', {
      className: 'sshwsp-seg',
      role: 'radiogroup',
      'aria-label': label,
      children: options.map((opt) => {
        const on = value === opt.value
        return jsx('button', {
          key: opt.value,
          type: 'button',
          role: 'radio',
          'aria-checked': on,
          className: on ? 'sshwsp-seg-btn sshwsp-seg-btn-on' : 'sshwsp-seg-btn',
          disabled,
          onClick: () => { if (!on) onPick(opt.value) },
          children: opt.text,
        })
      }),
    }),
  ] })
}

function FileReferenceCard (props) {
  const { t, status, fileViewBusy, saveFileViewPreference } = props
  const inConversation = (status.preferences?.fileView ?? 'sidebar') === 'conversation'
  return jsxs('div', { className: 'sshwsp-card sshwsp-pref-card sshwsp-pref-file', children: [
    jsx('div', { className: 'sshwsp-section-head', children: [
      jsx('h3', { children: t('passthrough.group') }),
    ]}),
    jsx(PassthroughFields, { ...props }),
    jsx('div', { className: 'sshwsp-pref-divider' }),
    jsxs('label', { className: 'sshwsp-check sshwsp-pref-line', children: [
      jsxs('span', { className: 'sshwsp-field-label-row', children: [
        jsx('span', { className: 'sshwsp-field-label', children: t('fileview.showFiles') }),
        jsx(TipMark, { label: t('fileview.showFiles'), text: t('fileview.showFilesHint') }),
      ] }),
      jsx('input', {
        type: 'checkbox',
        className: 'sshwsp-switch',
        checked: status.preferences?.showFiles === true,
        disabled: fileViewBusy,
        onChange: (event) => saveFileViewPreference({ showFiles: event.target.checked }),
      }),
    ] }),
    jsx('div', { className: 'sshwsp-pref-divider' }),
    jsx(PrefSegmentRow, {
      label: t('fileview.target'),
      value: status.preferences?.fileView ?? 'sidebar',
      options: [
        { value: 'sidebar', text: t('fileview.sidebar') },
        { value: 'conversation', text: t('fileview.conversation') },
      ],
      disabled: fileViewBusy,
      onPick: (fileView) => saveFileViewPreference({ fileView }),
    }),
    inConversation && jsxs('label', { className: 'sshwsp-check sshwsp-pref-line sshwsp-composer-toggle', children: [
      jsx('span', { className: 'sshwsp-field-label', children: t('fileview.hideComposer') }),
      jsx('input', {
        type: 'checkbox',
        className: 'sshwsp-switch',
        checked: status.preferences?.hideComposer !== false,
        disabled: fileViewBusy,
        onChange: (event) => saveFileViewPreference({ hideComposer: event.target.checked }),
      }),
    ] }),
    jsxs('div', { className: 'sshwsp-pref-foot', children: [
      jsx('div', { className: 'sshwsp-pref-divider' }),
      jsx(PrefSegmentRow, {
        label: t('transfer.policy'),
        tip: t('transfer.policyHint'),
        value: status.preferences?.transferPolicy ?? 'ask',
        options: [
          { value: 'overwrite', text: t('transfer.policyOverwrite') },
          { value: 'ask', text: t('transfer.policyAsk') },
        ],
        disabled: fileViewBusy,
        onPick: (transferPolicy) => saveFileViewPreference({ transferPolicy }),
      }),
    ] }),
  ] })
}

function PassthroughFields ({ t, status, loading, passthroughSchemeValue, setPassthroughScheme, savePassthroughScheme, passthroughBusy, savePassthroughFallback }) {
  const warning = status.passthrough?.schemeWarning
  return jsxs(Fragment, { children: [
    !loading && status.passthrough?.enabled === false &&
      jsx('div', { className: 'sshwsp-passthrough-off', children: t('passthrough.disabled') }),
    !loading && status.passthrough?.schemeWarning != null && warning != null &&
      jsx('div', {
        className: 'sshwsp-passthrough-off sshwsp-passthrough-stale',
        children: t('passthrough.schemeWarning')
          .replace('{stored}', String(warning.stored))
          .replace('{effective}', String(warning.effective))
          .replace('{message}', String(warning.message)),
      }),
    jsxs('div', { className: 'sshwsp-field sshwsp-passthrough-field', children: [
      jsxs('div', { className: 'sshwsp-field-label-row', children: [
        jsx('span', { className: 'sshwsp-field-label', children: t('passthrough.schemeLabel') }),
        jsx(TipMark, { label: t('passthrough.schemeLabel'), text: t('passthrough.schemeHint') }),
      ]}),
      jsxs('div', { className: 'sshwsp-passthrough-row', children: [
        jsx('input', {
          className: 'sshwsp-input',
          type: 'text',
          // Not `spellCheck` alone: a one-word scheme field must not trigger
          // autocorrect or OS credential suggestions.
          autoComplete: 'off',
          spellCheck: false,
          value: passthroughSchemeValue,
          placeholder: t('passthrough.schemePlaceholder'),
          // Comfort bound only; the server publishes the real syntax and
          // minimum through `schemeRules`.
          maxLength: 32,
          'aria-label': t('passthrough.scheme'),
          disabled: passthroughBusy,
          onChange: (event) => setPassthroughScheme(event.target.value),
          onKeyDown: (event) => { if (event.key === 'Enter') savePassthroughScheme() },
        }),
        jsx('button', {
          className: 'sshwsp-btn',
          disabled: passthroughBusy,
          onClick: () => savePassthroughScheme(),
          children: t('passthrough.schemeSave'),
        }),
      ]}),
    ]}),
    jsxs('label', { className: 'sshwsp-check sshwsp-pref-line sshwsp-passthrough-fallback', children: [
      jsxs('span', { className: 'sshwsp-field-label-row', children: [
        jsx('span', { className: 'sshwsp-field-label', children: t('passthrough.fallback') }),
        jsx(TipMark, { label: t('passthrough.fallback'), text: t('passthrough.fallbackHint') }),
      ] }),
      jsx('input', {
        type: 'checkbox',
        className: 'sshwsp-switch',
        checked: status.passthrough?.remoteMissFallback === true,
        disabled: passthroughBusy,
        onChange: (event) => savePassthroughFallback(event.target.checked),
      }),
    ] }),
  ] })
}

function LocalToolsCard ({ t, status, fileViewBusy, saveFileViewPreference }) {
  return jsxs('div', { className: 'sshwsp-card sshwsp-pref-card sshwsp-pref-tools', children: [
    jsx('div', { className: 'sshwsp-section-head', children: [
      jsxs('h3', { className: 'sshwsp-field-label-row', children: [
        jsx('span', { children: t('localtools.group') }),
        jsx(TipMark, { label: t('localtools.group'), text: t('localtools.hint') }),
      ] }),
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
          jsxs('span', { className: 'sshwsp-toolgroup-name', children: [
            t(`localtools.${id}`),
            jsx(TipMark, { label: t(`localtools.${id}`), text: t(`localtools.${id}Hint`) }),
          ] }),
        ],
      })
    }) }),
  ] })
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
 * Credential-vault controls: section-head title plus right-aligned action
 * button, then the master-key summary box (mode badge, key location, scope)
 * and a footnote. Self-contained on purpose: panel-ctx executes this function
 * with only jsx/jsxs/Fragment/TipMark/osVaultName in scope. Only an unavailable
 * OS vault replaces the footnote with its reason line.
 */
function VaultControls ({ t, vault, vaultBusy, saveVaultAction }) {
  const mode = vault?.mode === 'os' ? 'os' : 'file'
  const available = vault?.available === true
  const action = mode === 'os' ? 'disable' : 'enable'
  const blocked = vaultBusy === true || (action === 'enable' && !available)
  const reason = typeof vault?.reason === 'string' && vault.reason !== '' ? vault.reason : ''
  const request = () => {
    const ask = t(action === 'enable' ? 'vault.enableConfirm' : 'vault.disableConfirm')
    const confirmed = typeof window === 'undefined' || typeof window.confirm !== 'function' ? true : window.confirm(ask)
    if (confirmed) saveVaultAction(action)
  }
  return jsxs(Fragment, { children: [
    jsxs('div', { className: 'sshwsp-section-head', children: [
      jsxs('h3', { className: 'sshwsp-field-label-row', children: [
        jsx('span', { children: t('vault.group') }),
        jsx(TipMark, { label: t('vault.group'), text: t('vault.hint', { vault: osVaultName(t, vault?.backend) }) }),
      ]}),
      jsx('button', {
        type: 'button',
        className: 'sshwsp-btn',
        disabled: blocked,
        onClick: request,
        children: t(action === 'enable' ? 'vault.enable' : 'vault.disable'),
      }),
    ]}),
    jsxs('div', { className: 'sshwsp-vault-box', children: [
      jsxs('div', { className: 'sshwsp-vault-box-head', children: [
        jsx('span', {
          className: mode === 'os' || available ? 'sshwsp-status sshwsp-status-ok' : 'sshwsp-status sshwsp-status-off',
          children: mode === 'os' ? t('vault.modeOs') : t('vault.modeFile'),
        }),
        mode === 'os'
          ? jsx('span', { className: 'sshwsp-vault-where', children: t('vault.storedIn', { vault: osVaultName(t, vault?.backend) }) })
          : jsxs('span', { className: 'sshwsp-vault-where', children: [
              t('vault.keyFileLabel') + ' ',
              jsx('code', { className: 'sshwsp-vault-code', children: 'dsh-ssh.key' }),
            ] }),
      ] }),
      jsx('div', {
        className: 'sshwsp-vault-sub',
        children: mode === 'os' ? t('vault.osScope') : t('vault.fileScope'),
      }),
    ] }),
    !available && jsx('div', { className: 'sshwsp-vault-footnote', children: `${t('vault.unavailable')}${reason === '' ? '' : ` — ${t('vault.reason')}: ${reason}`}` }),
  ]})
}

// ---- Panel tabs --------------------------------------------------------
// Tab choice lives at module scope so it survives the Host unmounting the
// panel when the user returns to the conversation. Forwards sit under the
// host cards; preferences and the report are sections of settings, and the
// audit has its own tab because it is a log.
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
/** Severity comes from the server's finding.state; legacy rows without one are warnings. */
function findingSeverityOf (finding) {
  const state = finding?.state
  return state === 'error' || state === 'warn' || state === 'unknown' ? state : 'warn'
}

/** Short localized title per finding family; the full prose stays in `detail`. */
function findingTitleOf (finding, t) {
  const id = String(finding?.id ?? '')
  if (id.startsWith('dependency:')) return t('diagnosis.item.dependency')
  if (id.startsWith('peer:')) return t('diagnosis.item.peer')
  if (id.startsWith('seam:')) return t('diagnosis.item.seam')
  if (id.startsWith('upstream:')) return t('diagnosis.item.upstream')
  switch (id) {
    case 'host-key': return t('diagnosis.item.hostKey')
    case 'connection': return t('diagnosis.item.connection')
    case 'reconnect': return t('diagnosis.item.reconnect')
    case 'host-store': return t('diagnosis.item.hostStore')
    case 'host-skipped': return t('diagnosis.item.hostSkipped')
    case 'workspace-ownership': return t('diagnosis.item.ownership')
    case 'forward': return t('diagnosis.item.forward')
    case 'command': return t('diagnosis.item.command')
    case 'version': return t('diagnosis.item.version')
    default: return t('diagnosis.item.other')
  }
}

/** One-line summary under the count pills: the leading (error-first) item plus how many remain. */
function diagnosisSummaryLine (items, t) {
  if (!Array.isArray(items) || items.length === 0) return t('diagnosis.healthyLine')
  const first = items[0]
  const head = (typeof first.alias === 'string' && first.alias !== '' ? `${first.alias} · ` : '') + findingTitleOf(first, t)
  return items.length > 1 ? `${head} · ${t('diagnosis.moreItems', { n: items.length - 1 })}` : head
}

/** Pure ordering shared by the card summary and the dialog list. */
function sortFindingsForDisplay (findings) {
  const list = Array.isArray(findings) ? [...findings] : []
  const rank = finding => (findingSeverityOf(finding) === 'error' ? 0 : findingSeverityOf(finding) === 'warn' ? 1 : 2)
  return list.sort((a, b) => rank(a) - rank(b))
}

/**
 * Settings card content for diagnostics: count pills that open the issue list
 * on click, plus the existing report button which opens the text report tab.
 */
function DiagnosisSummary ({ t, diagnosis, supportBusy, slotMissing, onOpenReport }) {
  const sorted = sortFindingsForDisplay(diagnosis?.findings)
  const errorCount = sorted.filter(item => findingSeverityOf(item) === 'error').length
  const warnCount = sorted.filter(item => findingSeverityOf(item) === 'warn').length
  const unknownCount = sorted.filter(item => findingSeverityOf(item) === 'unknown').length
  const dotTone = diagnosis?.state === 'error' ? 'err' : diagnosis?.state === 'warn' ? 'warn' : diagnosis?.state === 'ok' ? 'ok' : 'off'
  const dotLabel = sorted.length > 0 ? t('diagnosis.summaryTitle', { err: errorCount, warn: warnCount, unknown: unknownCount }) : t('diagnosis.ok')
  return jsxs(Fragment, { children: [
    jsxs('div', { className: 'sshwsp-section-head', children: [
      jsxs('h3', { className: 'sshwsp-report-title', children: [
        jsx('span', { children: t('support.title') }),
        jsx('span', { className: `sshwsp-dot sshwsp-dot-${dotTone}`, role: 'img', title: dotLabel, 'aria-label': dotLabel }),
      ] }),
      jsx('button', {
        type: 'button',
        className: 'sshwsp-btn',
        disabled: supportBusy,
        title: t('support.hint'),
        onClick: onOpenReport,
        children: supportBusy ? t('check.running') : t('support.open'),
      }),
    ] }),
    jsxs('div', { className: 'sshwsp-diag-summary', children: [
      jsxs('div', { className: 'sshwsp-diag-summary-row', children: [
        sorted.length === 0 && jsx('span', { className: 'sshwsp-diag-pill sshwsp-diag-pill-ok', children: `✓ ${t('diagnosis.ok')}` }),
        errorCount > 0 && jsxs('span', { className: 'sshwsp-diag-pill sshwsp-diag-pill-err', children: [
          jsx('b', { children: errorCount }), t('diagnosis.errorBadge'),
        ] }),
        warnCount > 0 && jsxs('span', { className: 'sshwsp-diag-pill sshwsp-diag-pill-warn', children: [
          jsx('b', { children: warnCount }), t('diagnosis.warnBadge'),
        ] }),
        unknownCount > 0 && jsxs('span', { className: 'sshwsp-diag-pill sshwsp-diag-pill-unknown', children: [
          jsx('b', { children: unknownCount }), t('diagnosis.unknownBadge'),
        ] }),
      ] }),
      jsx('div', { className: 'sshwsp-diag-summary-sub', children: diagnosisSummaryLine(sorted, t) }),
    ] }),
    slotMissing && jsx('div', {
      className: 'sshwsp-status sshwsp-status-warn',
      style: { marginTop: 8, padding: '8px 12px', borderRadius: 6, display: 'inline-block' },
      role: 'status',
      children: t('queue.slotMissing'),
    }),
  ] })
}


/**
 * The panel page. `ctx` is threaded explicitly from the apply-time
 * container because the directory browser's batch download asks the Host's
 * folder chooser for a destination; a missing binding is a render-time
 * ReferenceError that blanks the whole slot.
 */
