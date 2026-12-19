/**
 * The command audit tab: retention, workspace filter, table and events.
 * Fetched the first time the tab is opened, when its route is also asked for
 * rows. Rows, the retention draft and the filter stay in the panel (they
 * outlive a tab switch; the tab re-reads on open), and this chunk renders what
 * it is handed. `CappedList` arrives as a prop; the primitive lives in the
 * panel beside the hosts and mounts lists.
 */

window.__ModuleLoader__.load({
  id: '@shiqyka/dsh-ssh-workspace',
  chunk: 'client.panel-audit.js',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    /** @chunk client.panel-audit.js */
    const CHUNK = Object.freeze({
      name: 'client.panel-audit.js',
      borrows: Object.freeze([]),
    })

    Object.defineProperty(exports, 'CHUNK', { value: CHUNK })
    const { jsx, jsxs, Fragment } = require('react/jsx-runtime')

    /**
     * How many audit rows are visible at once.
     *
     * A log is read differently from a list of controls: its rows are uniform,
     * and "what just ran" is answered by a page of them, not by five. The ring
     * still honours the retention setting — this is only the window.
     */
    const AUDIT_LIST_CAP = 15

    /**
     * A timestamp as a clock time for the audit table. Local time (`YYYY-MM-DD
     * HH:MM:SS`), date included because the kept ring can span days and a bare
     * `11:21:44` would make yesterday's row look like this morning's.
     *
     * @param {number} at - epoch ms.
     * @returns {string} `YYYY-MM-DD HH:MM:SS`, or an empty string for an invalid
     *   value.
     */
    function formatAuditTime (at) {
      if (!Number.isFinite(at)) return ''
      const date = new Date(at)
      const pad = (value) => String(value).padStart(2, '0')
      const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
      return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    }

    /** The bounded origin vocabulary; an unknown or legacy value is unmarked. */
    const AUDIT_ORIGIN_KEYS = Object.freeze({
      probe: 'audit.origin.probe',
      tool: 'audit.origin.tool',
      background: 'audit.origin.background',
      shell: 'audit.origin.shell',
      terminal: 'audit.origin.terminal',
      transfer: 'audit.origin.transfer',
      fs: 'audit.origin.fs',
      route: 'audit.origin.route',
      test: 'audit.origin.test',
      other: 'audit.origin.other',
    })

    /**
     * The audit tab, driven entirely by props.
     *
     * @param {object} props - see the call site in `client.panel.js`.
     * @returns {*} the pane's content.
     */
    function AuditPane (props) {
      const {
        t,
        status,
        auditRows,
        auditTotal,
        auditBusy,
        auditError,
        auditWorkspace,
        auditRetention,
        auditDiskMb,
        auditSaveBusy,
        setAuditWorkspace,
        setAuditRetention,
        setAuditDiskMb,
        saveAuditRetention,
        saveAuditDisk,
        loadAudit,
        copyAuditCommand,
        workspaceTitleOf,
        CappedList,
      } = props

      // ---- The command audit
      //
      // A tab of its own: "what ran on my hosts" is what a user opens the panel
      // FOR after something surprising. Rows resolve to a workspace through the
      // session ids on `/status`; rows without one (plugin probes) get a dash
      // and stay out of a narrowed view rather than being filed under the first
      // workspace.

      const auditWorkspaceBySession = new Map()
      for (const workspace of status.workspaces ?? []) {
        for (const sessionId of workspace.sessionIds ?? []) {
          auditWorkspaceBySession.set(String(sessionId), String(workspace.path ?? ''))
        }
      }
      const workspacePathOfRow = (row) => (typeof row?.sessionId === 'string' && row.sessionId !== ''
        ? auditWorkspaceBySession.get(row.sessionId) ?? ''
        : '')
      const workspaceLabelOf = (path) => workspaceTitleOf(path) || path.split('/').filter(Boolean).pop() || path
      // The options come from the rows themselves, not from `/status`: a
      // workspace can be unmounted and still own half this log, and an option
      // that always filters to nothing is worse than no option at all.
      const auditWorkspaces = [...new Set(auditRows.map(workspacePathOfRow).filter(path => path !== ''))].sort()
      const auditVisible = auditWorkspace === ''
        ? auditRows
        : auditRows.filter(row => workspacePathOfRow(row) === auditWorkspace)
      const auditRetentionValue = auditRetention ?? status.audit?.retention ?? 200
      const auditDiskBytes = Number.isFinite(status.audit?.diskBytes) ? status.audit.diskBytes : 4 * 1024 * 1024
      const auditDiskValue = auditDiskMb ?? Number((auditDiskBytes / (1024 * 1024)).toFixed(2))
      const auditTotalValue = auditTotal ?? status.audit?.total ?? 0
      const originLabelOf = (row) => t(
        Object.prototype.hasOwnProperty.call(AUDIT_ORIGIN_KEYS, row?.origin)
          ? AUDIT_ORIGIN_KEYS[row.origin]
          : 'audit.origin.unknown',
      )
      const paneAudit = [
        // Two questions, two places: how many rows to keep is a SETTING and
        // sits beside the button that saves it; which workspace to look at is a
        // FILTER and sits beside the count it filters. Stacked as four equal
        // boxes they read as one undifferentiated form.
        //
        // No Save button, as in the prototype: the number saves on Enter and on
        // blur, so the only visible control next to a setting is the setting.
        // The tooltip says so — a value that looks saved and is not is worse
        // than a button.
        jsxs('div', { className: 'sshwsp-section-head', children: [
          jsx('h3', { children: t('audit.tab') }),
          jsxs('div', { className: 'sshwsp-audit-tools', children: [
            jsxs('label', { className: 'sshwsp-retention', children: [
              jsx('span', { children: t('audit.retentionShort') }),
              jsx('input', {
                className: 'sshwsp-input sshwsp-retention-input',
                type: 'number',
                min: 1,
                max: 2000,
                value: String(auditRetentionValue),
                disabled: auditSaveBusy,
                title: t('audit.retentionHint'),
                'aria-label': t('audit.retention'),
                onChange: (event) => setAuditRetention(event.target.value),
                onKeyDown: (event) => { if (event.key === 'Enter') void saveAuditRetention() },
                onBlur: () => { void saveAuditRetention() },
              }),
              jsx('span', { className: 'sshwsp-retention-unit', children: t('audit.retentionUnit') }),
            ]}),
            jsxs('label', { className: 'sshwsp-retention', children: [
              jsx('span', { children: t('audit.diskShort') }),
              jsx('input', {
                className: 'sshwsp-input sshwsp-retention-input',
                type: 'number',
                min: 0.25,
                max: 64,
                step: 0.25,
                value: String(auditDiskValue),
                disabled: auditSaveBusy,
                title: t('audit.diskHint'),
                'aria-label': t('audit.disk'),
                onChange: (event) => setAuditDiskMb(event.target.value),
                onKeyDown: (event) => { if (event.key === 'Enter') void saveAuditDisk() },
                onBlur: () => { void saveAuditDisk() },
              }),
              jsx('span', { className: 'sshwsp-retention-unit', children: t('audit.diskUnit') }),
            ]}),
            jsx('button', {
              className: 'sshwsp-btn',
              disabled: auditBusy,
              onClick: () => { void loadAudit() },
              children: auditBusy ? t('audit.loading') : t('audit.reload'),
            }),
          ]}),
        ]}),
        jsxs('div', { className: 'sshwsp-audit-toolbar', children: [
          // Only real options: a select whose only entry is "all workspaces" is
          // furniture, and a greyed one reads as broken.
          auditWorkspaces.length > 0 && jsx('select', {
            // A filter box, not a toolbar chip: it sits in a row of its own above
            // the entries and is the only control there, so the border is what
            // says "this is a field you can change" (same shape as the port
            // forward row's host picker).
            className: 'sshwsp-select',
            value: auditWorkspace,
            'aria-label': t('audit.workspace'),
            onChange: (event) => setAuditWorkspace(event.target.value),
            children: [
              jsx('option', { value: '', children: t('audit.allWorkspaces') }),
              ...auditWorkspaces.map(path => jsx('option', { key: path, value: path, children: workspaceLabelOf(path) })),
            ],
          }),
          // The number on screen is what the filter let through; the tooltip
          // carries the whole sentence (recorded / kept) so the toolbar stays
          // one line without hiding the totals.
          jsx('span', {
            className: 'sshwsp-audit-count',
            title: t('audit.summary', { shown: auditVisible.length, total: auditTotalValue, keep: status.audit?.retention ?? 200 }),
            children: t('audit.count', { n: auditVisible.length }),
          }),
        ]}),
        auditError !== undefined && jsx('div', { className: 'sshwsp-status sshwsp-status-err', role: 'status', children: auditError }),
        auditVisible.length === 0
          ? jsx('div', { className: 'sshwsp-empty', children: auditBusy ? t('audit.loading') : auditWorkspace === '' ? t('audit.empty') : t('audit.emptyFilter') })
          : jsxs(Fragment, {
              children: [
                // The header only exists when there are rows to name: an empty
                // log already has its own dashed box saying so, and a header
                // floating above nothing reads as a table that failed to load.
                jsxs('div', { className: 'sshwsp-audit-head', children: [
                  jsx('span', { children: t('audit.col.status') }),
                  jsx('span', { children: t('audit.col.command') }),
                  jsx('span', { children: t('audit.col.host') }),
                  jsx('span', { children: t('audit.col.origin') }),
                  jsx('span', { children: t('audit.col.workspace') }),
                  jsx('span', { children: t('audit.col.time') }),
                ]}),
                jsx(CappedList, {
                  className: 'sshwsp-audit sshwsp-audit-full',
                  // Every row is reachable; the window is fifteen rows tall.
                  cap: AUDIT_LIST_CAP,
                  children: auditVisible.slice().reverse().map((row, index) => {
                    // A short label in a fixed-width column, the full sentence in
                    // the tooltip: 「被拒绝（未执行）」 belongs in the record, not in
                    // a 62px cell that has to hold every status the same height.
                    const status = row.refused === true
                      ? t('audit.refusedShort')
                      : row.outcomeUnknown === true
                        ? t('audit.unknownShort')
                        : row.timedOut
                          ? t('audit.timedOut')
                          : row.exitCode === null || row.exitCode === 0
                            ? t('audit.ok')
                            : `exit ${row.exitCode}`
                    const statusDetail = row.refused === true
                      ? t('audit.refused')
                      : row.outcomeUnknown === true
                        ? t('audit.unknown')
                        : row.timedOut
                          ? t('audit.timedOut')
                          : `exit ${row.exitCode === null ? '?' : row.exitCode}`
                    const tone = row.refused === true ? 'sshwsp-status-warn' : row.outcomeUnknown === true || row.timedOut || (row.exitCode ?? 0) !== 0 ? 'sshwsp-status-err' : 'sshwsp-status-ok'
                    return jsxs('div', {
                      key: `${String(row.seq)}-${index}`,
                      className: 'sshwsp-audit-row',
                      children: [
                        jsx('span', { className: `sshwsp-status ${tone}`, title: statusDetail, children: status }),
                        jsx('span', { className: 'sshwsp-audit-command', title: row.command, children: row.command }),
                        // The three trailing fields travel as one group so the
                        // narrow panel can stack them on their own line while
                        // `display:contents` still lets the wide grid place
                        // them in separate columns.
                        jsxs('span', { className: 'sshwsp-audit-meta', children: [
                          jsx('span', { className: 'sshwsp-audit-host', title: row.alias, children: row.alias }),
                          jsx('span', {
                            className: 'sshwsp-audit-origin',
                            title: originLabelOf(row),
                            children: originLabelOf(row),
                          }),
                          // The workspace this row's call named, or a dash with the
                          // reason in the tooltip: a probe was the plugin asking a
                          // host about itself, not somebody's work in a folder.
                          (() => {
                            const path = workspacePathOfRow(row)
                            return jsx('span', {
                              className: 'sshwsp-audit-workspace',
                              title: path === '' ? t('audit.noWorkspace') : path,
                              children: path === '' ? '—' : workspaceLabelOf(path),
                            })
                          })(),
                          jsx('span', { className: 'sshwsp-audit-when', children: formatAuditTime(row.at) }),
                        ]}),
                        typeof row.error === 'string' && row.error !== '' && jsx('span', { className: 'sshwsp-audit-error', title: row.error, children: row.error }),
                        jsx('button', {
                          type: 'button',
                          className: 'sshwsp-audit-copy',
                          title: t('audit.copyCommand'),
                          'aria-label': `${t('audit.copyCommand')}: ${row.command}`,
                          onClick: () => { void copyAuditCommand(row.command) },
                          children: jsx('svg', {
                            viewBox: '0 0 16 16',
                            fill: 'none',
                            stroke: 'currentColor',
                            'stroke-width': 1.6,
                            'stroke-linecap': 'round',
                            'stroke-linejoin': 'round',
                            'aria-hidden': 'true',
                            children: [
                              jsx('path', { d: 'M6 6h6.5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Z' }),
                              jsx('path', { d: 'M3.5 10.5H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1h6.5a1 1 0 0 1 1 1v.5' }),
                            ],
                          }),
                        }),
                      ],
                    })
                  }),
                }),
              ],
            }),
        // The one sentence a reader needs before trusting the table: these are
        // the commands as they were typed, credentials included, and masking
        // happens only when a bundle leaves the machine.
        jsx('p', { className: 'sshwsp-audit-foot', children: t('audit.footHint') }),
        // ---- everything that is not a command
        //
        // A file save, a delete, a dropped connection: none of these is a
        // command, so none of them can be a row in the table above — a save has
        // no command text and no exit code, and one row per autosave would push
        // the `rm` a user is looking for out of the 200-row ring. They ARE
        // recorded, in the diagnostics ring, and until now that ring shipped
        // with every `/status` reply and nothing ever drew it. This is that
        // surface: the same reply, the same three-part rhythm, no second route.
        (status.events ?? []).length > 0 && jsxs('div', { children: [
          jsx('div', { className: 'sshwsp-section-head', children: [
            jsx('h3', { children: t('audit.events') }),
          ]}),
          jsx('div', { className: 'sshwsp-event-list', children: (status.events ?? []).map((event, index) => jsxs('div', {
            key: `${event.at ?? index}-${index}`,
            className: 'sshwsp-event',
            children: [
              jsx('span', { className: 'sshwsp-event-kind', title: event.kind, children: t(`audit.kind.${event.kind}`, { defaultValue: event.kind ?? '' }) }),
              jsx('span', { className: 'sshwsp-event-text', title: event.message, children: event.message }),
              jsx('span', { className: 'sshwsp-event-when', children: formatAuditTime(event.at) }),
            ],
          })) }),
          jsx('p', { className: 'sshwsp-event-foot', children: t('audit.eventsNote') }),
        ]}),
      ]
      return paneAudit
    }

    exports.AuditPane = AuditPane
    return module.exports
  },
})
