import {
  API,
  DialogSlot,
  DirectoryBrowser,
  ExternalLinkIcon,
  GitHubIcon,
  HostEditor,
  HostKeyFirstTrustCard,
  HostPowerDialog,
  HostKeyTrustDialog,
  RemoteMarkIcon,
  ReportDialog,
  applyPreferences,
  fetchJson,
  fetchReportText,
  forgetHostKeyFor,
  trustHostKeyFor,
  mismatchOf,
  unpinnedOf,
  noteServerCompatibility,
  notifyUser,
  provenanceText,
  syncRemoteWorkspaceMarks,
  toastError,
  useTransferActionsSlot,
} from '@shiqyka/dsh-ssh-workspace'
import * as React from 'react'
import { jsx, jsxs, Fragment } from 'react/jsx-runtime'
import {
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
} from './helpers.js'
import {
  HostCard,
} from './host-card.js'

export {
  RemoteWorkspacePanel,
}

/** The selected tab, remembered across remounts. */
let panelTabChoice = 'hosts'
function RemoteWorkspacePanel ({ t, ctx }) {
  // Host locale switches (and dictionary re-registrations) must repaint the
  // panel: `t` reads the active locale at call time, but React needs a
  // reason to call it again when only the host language changed.
  const [, refreshLocale] = React.useState(0)
  React.useEffect(() => {
    const locale = ctx?.locale
    if (locale === undefined || locale === null || typeof locale.subscribe !== 'function') return undefined
    return locale.subscribe(() => { refreshLocale(value => value + 1) })
  }, [ctx])
  const [hosts, setHosts] = React.useState([])
  const [panelTab, setPanelTab] = React.useState(panelTabChoice)

  /**
   * Move to a tab: remember it, focus its button and reset the pane's
   * scroll. Focus makes "selection follows focus" work for arrow keys.
   */
  const selectPanelTab = (id) => {
    panelTabChoice = id
    setPanelTab(id)
    if (typeof document === 'undefined') return
    const button = document.getElementById(panelTabIdOf(id))
    if (button instanceof HTMLElement) button.focus()
    const pane = document.getElementById(PANEL_TABPANEL_ID)
    const scroller = pane instanceof Element ? pane.closest('.sshwsp') : null
    if (scroller instanceof HTMLElement) scroller.scrollTop = 0
  }

  /**
   * APG keyboard for the tab row: arrows wrap, Home/End jump to the ends.
   */
  const handleTabKeys = (event) => {
    const current = Math.max(0, PANEL_TABS.indexOf(panelTab))
    const last = PANEL_TABS.length - 1
    const next = event.key === 'ArrowRight'
      ? (current === last ? 0 : current + 1)
      : event.key === 'ArrowLeft'
        ? (current === 0 ? last : current - 1)
        : event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? last
            : -1
    if (next < 0) return
    event.preventDefault()
    selectPanelTab(PANEL_TABS[next])
  }
  // What the listing could NOT show (unreadable store, skipped entries),
  // kept apart from "nothing configured": an empty state is the absence of
  // both facts, not of rows.
  const [listingGaps, setListingGaps] = React.useState({ skipped: [], storeError: undefined })
  // Whether the host list has ever loaded successfully; an empty list is a
  // legitimate answer, a failed fetch is not "hosts are gone".
  const [hostListingLoaded, setHostListingLoaded] = React.useState(false)
  const [refreshError, setRefreshError] = React.useState(undefined)
  const [status, setStatus] = React.useState({ mounted: [], disabled: [], connections: [], forwards: [], forwardRows: [], forwardSettings: { autoStart: false }, passthrough: { scheme: 'local', remoteMissFallback: false, enabled: false } })
  const [testStates, setTestStates] = React.useState({})
  // Recovery from a refused host key on a card's test: the confirmed forget
  // runs in the panel, so its busy/error state lives beside the card test.
  const [testKeyBusyAlias, setTestKeyBusyAlias] = React.useState(null)
  const [testKeyErrors, setTestKeyErrors] = React.useState({})
  // First-trust refusals from dialing actions without their own card surface
  // (reconnect / self-check / enable): the matching section renders the card.
  const [pendingTrust, setPendingTrust] = React.useState(null)
  const [pendingTrustBusy, setPendingTrustBusy] = React.useState(false)
  const [pendingTrustError, setPendingTrustError] = React.useState(null)
  const [browserAlias, setBrowserAlias] = React.useState(null)
  const [loading, setLoading] = React.useState(true)
  // undefined = closed, null = create, a host row = edit that host.
  const [editorHost, setEditorHost] = React.useState(undefined)
  // null = closed, or { alias, unpinned } for the fingerprint trust dialog
  // opened from a 「待确认指纹」 link on a host card or port-forward row.
  const [trustDialog, setTrustDialog] = React.useState(null)
  const [deletingAlias, setDeletingAlias] = React.useState(null)
  const [deleteErrors, setDeleteErrors] = React.useState({})
  // Whether the Host rendered the Files action bar; a missing slot must be
  // said out loud rather than letting the upload entry vanish silently.
  const transferActionsSlot = useTransferActionsSlot()
  const [forwardAlias, setForwardAlias] = React.useState('')
  const [forwardRemotePort, setForwardRemotePort] = React.useState('')
  const [forwardLocalPort, setForwardLocalPort] = React.useState('')
  const [forwardBusy, setForwardBusy] = React.useState(false)
  // Which saved row is mid-toggle, so only that row's button shows progress.
  const [forwardRowBusy, setForwardRowBusy] = React.useState(null)
  const [forwardDeleteId, setForwardDeleteId] = React.useState(null)
  // First-trust refusal from saving or toggling a saved forward: the card
  // collects the user's confirmation instead of a failure toast.
  const [forwardUnpinned, setForwardUnpinned] = React.useState(null)
  const [forwardUnpinnedBusy, setForwardUnpinnedBusy] = React.useState(false)
  const [forwardUnpinnedError, setForwardUnpinnedError] = React.useState(null)
  // Advisory local-port verdict for the form, keyed by "host:port".
  const [portCheck, setPortCheck] = React.useState(null)
  // Armed unmount confirmation, per workspace. First click arms,
  // second confirms, so no workspace is unloaded by accident.
  const [unmountConfirm, setUnmountConfirm] = React.useState(null)
  const [unmountBusy, setUnmountBusy] = React.useState(null)
  const [enableBusy, setEnableBusy] = React.useState(null)
  // Armed delete confirmation: both choices default to yes (what "delete"
  // means) and are visible before anything happens.
  const [discardConfirm, setDiscardConfirm] = React.useState(null)
  const [discardRecord, setDiscardRecord] = React.useState(true)
  const [discardSessions, setDiscardSessions] = React.useState(true)
  const [discardBusy, setDiscardBusy] = React.useState(null)
  // Scheme draft: null mirrors `status`, and typing clears it so a timer
  // refresh cannot overwrite a half-typed name.
  const [passthroughScheme, setPassthroughScheme] = React.useState(null)
  const [passthroughBusy, setPassthroughBusy] = React.useState(false)
  const [fileViewBusy, setFileViewBusy] = React.useState(false)
  // True when `/status` says the running server predates this client.
  const [restartNeeded, setRestartNeeded] = React.useState(false)
  // Draft wins while typing, else the stored value; derived so a refresh
  // cannot resurrect an erased name.
  const passthroughSchemeValue = passthroughScheme ?? status.passthrough?.scheme ?? 'local'
  // Self-check: alias being probed, plus the complete last report per alias.
  const [checkBusy, setCheckBusy] = React.useState(null)
  const [checkReports, setCheckReports] = React.useState({})
  /**
   * Which self-check cards are expanded, keyed by alias at panel level so
   * timer-driven row recreation does not collapse them.
   *
   * @type {[Record<string, boolean>, Function]}
   */
  const [expandedChecks, setExpandedChecks] = React.useState({})
  const [supportBusy, setSupportBusy] = React.useState(false)
  // null = the report dialog is closed; a string = its text is on screen.
  const [reportText, setReportText] = React.useState(null)
  // undefined = closed, a host row = its switch-off confirmation. Switching
  // on needs no dialog (interrupts nothing, dials nothing), so only "off" here.
  const [powerHost, setPowerHost] = React.useState(undefined)
  // Which alias is mid-switch, so only that card shows progress.
  const [powerBusyAlias, setPowerBusyAlias] = React.useState(null)
  const [powerError, setPowerError] = React.useState(undefined)
  // ---- command audit tab
  // Rows are fetched on opening this tab (not carried on `/status`, which
  // polls). Kept here so tab switches do not refetch. Filtering is by
  // workspace via the row's session; rows with no session show a dash and
  // stay under "all workspaces".
  const [auditRows, setAuditRows] = React.useState([])
  const [auditTotal, setAuditTotal] = React.useState(0)
  const [auditBusy, setAuditBusy] = React.useState(false)
  const [auditError, setAuditError] = React.useState(undefined)
  const [auditWorkspace, setAuditWorkspace] = React.useState('')
  // Retention draft; kept separate so a timer refresh cannot overwrite typing.
  const [auditRetention, setAuditRetention] = React.useState(null)
  // Disk budget draft in MiB; same reason as retention.
  const [auditDiskMb, setAuditDiskMb] = React.useState(null)
  const [auditSaveBusy, setAuditSaveBusy] = React.useState(false)

  // One notice implementation shared with tree/transfer code; a string
  // keeps the old shape, an object adds a code/detail and retry action.
  const reportToast = (input, kind) => notifyUser(input, kind)

  const refresh = React.useCallback(async () => {
    setLoading(true)
    try {
      const [hostsData, statusData] = await Promise.all([
        fetchJson(API.hosts),
        fetchJson(API.status),
      ])
      setHosts(hostsData.hosts ?? [])
      setListingGaps({ skipped: hostsData.skipped ?? [], storeError: hostsData.storeError })
      setHostListingLoaded(true)
      setStatus(statusData)
      // The click bridge decides synchronously; a poll is also how changes
      // made in another tab reach this page without reloading.
      applyPreferences(statusData?.preferences)
      setRestartNeeded(noteServerCompatibility(statusData) === true)
      syncRemoteWorkspaceMarks(statusData.workspaces, statusData.disabled, statusData.disabledHosts)
      setRefreshError(undefined)
    } catch (err) {
      setRefreshError(err instanceof Error ? err.message : String(err))
    } finally { setLoading(false) }
  }, [])

  React.useEffect(() => { refresh() }, [refresh])

  // Audit rows load on open, not on the status poll: reading is one request
  // per visit to the tab.
  React.useEffect(() => {
    if (panelTab !== 'audit') return
    if (auditRows.length > 0) return
    void loadAudit()
  }, [panelTab])

  /**
   * Run the self-check for one host and store the report separately from
   * `status` (a timer refresh would otherwise overwrite it or re-probe).
   * Reports are merged over `/status` rows so fresh reports win per alias.
   */
  const selfCheckAction = async (alias) => {
    if (typeof alias !== 'string' || alias === '') return null
    setCheckBusy(alias)
    try {
      const report = await fetchJson(`${API.selfCheck}?alias=${encodeURIComponent(alias)}`)
      setCheckReports((prev) => ({ ...prev, [alias]: report }))
      await refresh()
      return { kind: 'ok', text: t('check.done') }
    } catch (err) {
      return toastError(t('check.fail'), err, 'SSHWSP-E-SELF-CHECK', () => selfCheckAction(alias))
    } finally {
      setCheckBusy(null)
    }
  }

  /**
   * Run the self-check and report the outcome. Success is visible in the
   * card, so direct runs do not toast; failures do (with replay), and a
   * replay's success is shown because the user just pressed the button.
   */
  const runSelfCheck = async (alias) => {
    const result = await selfCheckAction(alias)
    if (result !== null && result.kind === 'err') reportToast(result)
  }

  /**
   * Copy the report currently on screen. Uses the shown text rather than
   * re-fetching so the clipboard matches what the user is looking at.
   * Resolves to whether the clipboard write happened, so the dialog can
   * fall back to selecting the text; permission/context failures return
   * false rather than throwing.
   */
  const copyOpenReport = async () => {
    if (reportText === null) return false
    if (navigator.clipboard?.writeText === undefined) {
      reportToast(toastError(t('support.noClipboard'), 'navigator.clipboard.writeText is unavailable', 'SSHWSP-E-CLIPBOARD'))
      return false
    }
    try {
      await navigator.clipboard.writeText(reportText)
      reportToast({ kind: 'ok', text: t('support.copied') })
      return true
    } catch (err) {
      reportToast(toastError(t('support.noClipboard'), err, 'SSHWSP-E-CLIPBOARD'))
      return false
    }
  }

  /**
   * Show the diagnostic report inside the panel. A `target="_blank"` link
   * to the report URL fails in the Desktop app (`dsh-app://` origin makes
   * the relative href denied by the window-open policy, and an external
   * browser lacks the Host session -> 401). Fetching the bytes through the
   * panel's credentials and rendering a dialog works in both shells.
   */
  const supportBundleAction = async () => {
    setSupportBusy(true)
    setReportText(null)
    try {
      const text = await fetchReportText()
      setReportText(text)
      return { kind: 'ok', text: t('support.opened') }
    } catch (err) {
      return toastError(t('support.fail'), err, 'SSHWSP-E-SUPPORT-BUNDLE', () => supportBundleAction())
    } finally {
      setSupportBusy(false)
    }
  }

  /**
   * Open the report; failures can be replayed from the toast.
   */
  const openSupportBundle = async () => {
    const result = await supportBundleAction()
    if (result.kind === 'err') reportToast(result)
  }

  /**
   * Probe one host: connect, prove it works, then let the connection go.
   * "Test" is not a way to open a session; the server releases the probe
   * connection, so the refresh below re-reads what is actually left.
   */
  const testAction = async (alias) => {
    setTestStates((prev) => ({ ...prev, [alias]: { status: 'testing' } }))
    setTestKeyErrors((prev) => {
      if (!(alias in prev)) return prev
      const next = { ...prev }
      delete next[alias]
      return next
    })
    try {
      const result = await fetchJson(API.test, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ alias }),
      })
      setTestStates((prev) => ({
        ...prev,
        [alias]: {
          status: result.ok ? 'ok' : 'failed',
          durationMs: result.durationMs,
          error: result.error,
          mismatch: result.ok ? null : mismatchOf(result),
        },
      }))
      // The probe releases its connection, so re-read status; a failed
      // refresh must not turn a successful probe into a failure.
      try {
        const s = await fetchJson(API.status)
        setStatus(s)
      } catch { /* best-effort refresh */ }
      if (!result.ok) {
        return toastError(t('hosts.testFail'), result.error, 'SSHWSP-E-HOST-TEST', () => testAction(alias))
      }
      return { kind: 'ok', text: t('hosts.testOk', { ms: result.durationMs }) }
    } catch (err) {
      setTestStates((prev) => ({
        ...prev,
        [alias]: { status: 'failed', error: err.message, mismatch: mismatchOf(err) },
      }))
      return toastError(t('hosts.testFail'), err, 'SSHWSP-E-HOST-TEST', () => testAction(alias))
    }
  }

  const handleTest = async (alias) => {
    reportToast(await testAction(alias))
  }

  /** Open the fingerprint confirmation dialog for a host awaiting trust. */
  const showTrustDialog = (alias) => {
    const row = (status.unpinnedHostKeys ?? []).find(entry => entry?.alias === alias)
    if (row === undefined) return
    setTrustDialog({
      alias,
      unpinned: { alias, presented: { keyType: row.keyType, fingerprint: row.fingerprint } },
    })
  }

  /** After the card's confirmation: forget the pinned key, then re-test. */
  const handleMismatchConfirm = async (alias) => {
    setTestKeyBusyAlias(alias)
    setTestKeyErrors((prev) => {
      if (!(alias in prev)) return prev
      const next = { ...prev }
      delete next[alias]
      return next
    })
    try {
      await forgetHostKeyFor(alias)
      reportToast(await testAction(alias))
    } catch (err) {
      setTestKeyErrors((prev) => ({ ...prev, [alias]: err instanceof Error ? err.message : String(err) }))
    } finally {
      setTestKeyBusyAlias(null)
    }
  }

  /** After the card's first-connection confirmation: pin the shown key, then re-test. */
  const handleUnpinnedConfirm = async (alias, unpinned) => {
    const kind = testStates[alias]?.retryKind
    setTestKeyBusyAlias(alias)
    setTestKeyErrors((prev) => {
      if (!(alias in prev)) return prev
      const next = { ...prev }
      delete next[alias]
      return next
    })
    try {
      const trustAlias = typeof unpinned?.alias === 'string' && unpinned.alias !== '' ? unpinned.alias : alias
      await trustHostKeyFor(trustAlias, unpinned?.presented)
      if (kind === 'reconnect') reportToast(await reconnectAction(alias))
      else reportToast(await testAction(alias))
    } catch (err) {
      setTestKeyErrors((prev) => ({ ...prev, [alias]: err instanceof Error ? err.message : String(err) }))
    } finally {
      setTestKeyBusyAlias(null)
    }
  }

  const handleDelete = async (alias) => {
    setDeletingAlias(alias)
    setDeleteErrors((prev) => {
      const next = { ...prev }
      delete next[alias]
      return next
    })
    try {
      const result = await fetchJson(API.hostDelete, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ alias }),
      })
      if (!result.ok) {
        setDeleteErrors((prev) => ({ ...prev, [alias]: result.error ?? t('hosts.deleteFail') }))
      } else {
        await refresh()
      }
    } catch (err) {
      setDeleteErrors((prev) => ({ ...prev, [alias]: err.message }))
    } finally {
      setDeletingAlias(null)
    }
  }

  const handleForgetKey = async (alias) => {
    try {
      const result = await fetchJson(API.hostForgetKey, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ alias }),
      })
      if (!result.ok) {
        // No retry: forgetting a key changes the trust anchor, and a replay
        // after a partial failure would be a policy change, not a safe repeat.
        reportToast(toastError(t('hosts.forgetKeyFail'), result.error, 'SSHWSP-E-HOST-KEY-FORGET'))
      } else {
        reportToast({ kind: 'ok', text: t('hosts.forgetKeyOk') })
        // The pooled connection was dropped server-side; refresh so rows
        // stop claiming it is still up.
        const s = await fetchJson(API.status)
        setStatus(s)
      }
    } catch (err) {
      reportToast(toastError(t('hosts.forgetKeyFail'), err, 'SSHWSP-E-HOST-KEY-FORGET'))
    }
  }

  const disconnectAction = async (alias) => {
    try {
      const result = await fetchJson(API.hostDisconnect, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ alias }),
      })
      if (!result.ok) {
        return toastError(t('hosts.disconnectFail'), result.error, 'SSHWSP-E-HOST-DISCONNECT', () => disconnectAction(alias))
      }
      // Report tunnels closed by the request so the result does not read as
      // a connection failure.
      const closedForwards = Number(result.closedForwards ?? 0)
      // The connection is gone server-side; refresh so the indicator follows.
      try {
        const s = await fetchJson(API.status)
        setStatus(s)
      } catch { /* best-effort refresh */ }
      return {
        kind: 'ok',
        text: closedForwards > 0
          ? t('hosts.disconnectOkForwards').replace('{n}', String(closedForwards))
          : t('hosts.disconnectOk'),
      }
    } catch (err) {
      return toastError(t('hosts.disconnectFail'), err, 'SSHWSP-E-HOST-DISCONNECT', () => disconnectAction(alias))
    }
  }

  const handleDisconnect = async (alias) => {
    reportToast(await disconnectAction(alias))
  }

  /**
   * Skip the backoff and try now. Report the real error rather than a
   * hopeful "retrying": the background loop already shows its own progress.
   */
  const reconnectAction = async (alias) => {
    // A previous reconnect refusal's card goes away while the retry runs; the
    // failure branches below restore it when the key is still unconfirmed.
    setTestStates((prev) => {
      if (!(alias in prev) || prev[alias]?.retryKind !== 'reconnect') return prev
      const next = { ...prev }
      delete next[alias]
      return next
    })
    try {
      const result = await fetchJson(API.hostReconnect, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ alias }),
      })
      const unpinned = unpinnedOf(result)
      if (unpinned != null) {
        setTestStates((prev) => ({
          ...prev,
          [alias]: { status: 'failed', error: undefined, mismatch: null, unpinned, retryKind: 'reconnect' },
        }))
        return null
      }
      if (!result.ok) {
        return toastError(t('connections.retryFail'), result.error, 'SSHWSP-E-HOST-RECONNECT', () => reconnectAction(alias))
      }
      try {
        const s = await fetchJson(API.status)
        setStatus(s)
      } catch { /* best-effort refresh */ }
      return { kind: 'ok', text: t('connections.retryOk') }
    } catch (err) {
      const unpinned = unpinnedOf(err)
      if (unpinned != null) {
        setTestStates((prev) => ({
          ...prev,
          [alias]: { status: 'failed', error: undefined, mismatch: null, unpinned, retryKind: 'reconnect' },
        }))
        return null
      }
      return toastError(t('connections.retryFail'), err, 'SSHWSP-E-HOST-RECONNECT', () => reconnectAction(alias))
    }
  }

  const handleReconnect = async (alias) => {
    reportToast(await reconnectAction(alias))
  }

  /**
   * Record or clear the "connect on startup" intent only. Deliberately not
   * reconnect/disconnect: ticking must not dial and unticking must not drop
   * the live socket; those have their own controls.
   */
  const intentAction = async (alias, enabled) => {
    try {
      const result = await fetchJson(API.hostIntent, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ alias, enabled }),
      })
      if (!result.ok) {
        return toastError(t('hosts.autoConnectFail'), result.error, 'SSHWSP-E-HOST-INTENT', () => intentAction(alias, enabled))
      }
      try {
        const s = await fetchJson(API.status)
        setStatus(s)
      } catch { /* best-effort refresh */ }
      return { kind: 'ok', text: enabled ? t('hosts.autoConnectOkOn') : t('hosts.autoConnectOkOff') }
    } catch (err) {
      return toastError(t('hosts.autoConnectFail'), err, 'SSHWSP-E-HOST-INTENT', () => intentAction(alias, enabled))
    }
  }

  const handleSetIntent = async (alias, enabled) => {
    reportToast(await intentAction(alias, enabled))
  }

  /**
   * Switch one stored host hard off or back on. Off interrupts work, so it
   * asks first (the dialog lists what will be cut); on interrupts nothing
   * and does not dial (auto-connect owns dialling), so it is immediate.
   * Returns true when the stored state actually changed.
   */
  const switchHost = async (alias, enabled) => {
    setPowerBusyAlias(alias)
    try {
      const result = await fetchJson(API.hostToggle, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ alias, enabled }),
      })
      if (!result.ok) {
        const failure = result.error ?? ''
        if (enabled) reportToast(toastError(t('hosts.powerOnFail'), failure, 'SSHWSP-E-HOST-POWER', () => switchHost(alias, enabled)))
        else setPowerError(failure)
        return false
      }
      await refresh()
      return true
    } catch (err) {
      if (enabled) reportToast(toastError(t('hosts.powerOnFail'), err, 'SSHWSP-E-HOST-POWER', () => switchHost(alias, enabled)))
      else setPowerError(String(err?.message ?? err))
      return false
    } finally {
      setPowerBusyAlias(null)
    }
  }

  const handleHostPower = async (host) => {
    if (host.enabled === false) {
      if (await switchHost(host.alias, true)) reportToast({ kind: 'ok', text: t('hosts.powerOnDone', { alias: host.alias }) })
      return
    }
    setPowerError(undefined)
    setPowerHost(host)
  }

  const confirmHostPowerOff = async () => {
    const host = powerHost
    if (host === undefined) return
    if (await switchHost(host.alias, false)) {
      setPowerHost(undefined)
      reportToast({ kind: 'ok', text: t('hosts.powerOffDone', { alias: host.alias }) })
    }
  }

  /**
   * Unload one workspace: always keeps the record and its sessions, so the
   * sidebar group stays and "Enable" restores it. It asks nothing; every
   * destructive choice lives in the same row's "Delete".
   */
  const handleUnmount = async (workspacePath) => {
    setUnmountBusy(workspacePath)
    try {
      const result = await fetchJson(API.unmount, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspacePath, mode: 'detach' }),
      })
      if (!result.ok) {
        // No retry: unmount can partially succeed (detached before session
        // archiving fails), so replay is not a safe repeat.
        reportToast(toastError(t('mounted.detachFail'), result.error, 'SSHWSP-E-UNMOUNT'))
      } else {
        reportToast({ kind: 'ok', text: t('mounted.detachOkKeep') })
      }
      setUnmountConfirm(null)
      await refresh()
    } catch (err) {
      reportToast(toastError(t('mounted.detachFail'), err, 'SSHWSP-E-UNMOUNT'))
    } finally {
      setUnmountBusy(null)
    }
  }

  /** Mount a detached workspace again and unarchive its sessions. */
  const enableAction = async (workspacePath) => {
    setEnableBusy(workspacePath)
    try {
      const result = await fetchJson(API.enable, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspacePath, unarchiveSessions: true }),
      })
      const unpinned = unpinnedOf(result)
      if (unpinned != null) {
        setPendingTrust({ alias: unpinned.alias ?? workspaceAliasOf(workspacePath), unpinned, kind: 'enable', workspacePath })
        return null
      }
      if (!result.ok) {
        return toastError(t('detached.enableFail'), result.error, 'SSHWSP-E-ENABLE', () => enableAction(workspacePath))
      }
      return { kind: 'ok', text: t('detached.enableOk').replace('{path}', workspacePath) }
    } catch (err) {
      const unpinned = unpinnedOf(err)
      if (unpinned != null) {
        setPendingTrust({ alias: unpinned.alias ?? workspaceAliasOf(workspacePath), unpinned, kind: 'enable', workspacePath })
        return null
      }
      return toastError(t('detached.enableFail'), err, 'SSHWSP-E-ENABLE', () => enableAction(workspacePath))
    } finally {
      setEnableBusy(null)
      await refresh()
    }
  }

  /** Mount a detached workspace again and unarchive its sessions. */
  const handleEnable = async (workspacePath) => {
    reportToast(await enableAction(workspacePath))
  }

  /**
   * Pin the shown key after a reconnect / self-check / enable card's
   * confirmation, then replay the failed action. A trust failure stays on the
   * card.
   */
  const handlePendingTrustConfirm = async () => {
    const current = pendingTrust
    if (current === null) return
    setPendingTrustBusy(true)
    setPendingTrustError(null)
    try {
      await trustHostKeyFor(current.alias, current.unpinned?.presented)
      setPendingTrust(null)
      if (current.kind === 'reconnect') reportToast(await reconnectAction(current.alias))
      else if (current.kind === 'enable') reportToast(await enableAction(current.workspacePath))
    } catch (err) {
      setPendingTrustError(err instanceof Error ? err.message : String(err))
    } finally {
      setPendingTrustBusy(false)
    }
  }

  /** The pending trust card for one section, or null for the others. */
  const trustCardFor = (kind) => pendingTrust?.kind === kind
    ? jsx(HostKeyFirstTrustCard, {
        alias: pendingTrust.alias,
        unpinned: pendingTrust.unpinned,
        t,
        busy: pendingTrustBusy,
        error: pendingTrustError,
        onConfirm: () => { void handlePendingTrustConfirm() },
      })
    : null

  /**
   * Delete a workspace, asking two independent questions:
   * `record` deregisters the workspace vs leaves it detached; `sessions`
   * archives (not deletes) its sessions — DSH has no session-delete API,
   * so files stay on disk and the tooltip says archive.
   * No retry on failure: the request can partially succeed.
   */
  const discardAction = async (workspacePath, record, sessions) => {
    setDiscardBusy(workspacePath)
    try {
      const result = await fetchJson(API.unmount, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          workspacePath,
          mode: record === true ? 'deregister' : 'detach',
          archiveSessions: sessions === true,
        }),
      })
      if (!result.ok) {
        return toastError(t('workspace.deleteFail'), result.error, 'SSHWSP-E-DISCARD')
      }
      if (sessions === true && (result.archiveFailed ?? []).length > 0) {
        // Record fate is settled; name the sessions that failed to archive
        // instead of reporting a clean success.
        return toastError(t('mounted.detachPartial'), result.archiveFailed, 'SSHWSP-E-DISCARD-ARCHIVE')
      }
      const archived = String((result.archived ?? []).length)
      return {
        kind: 'ok',
        text: record === true && sessions === true
          ? t('workspace.deleteOk').replace('{n}', archived)
          : record === true
            ? t('workspace.deleteOkKeepSessions')
            : t('workspace.deleteArchiveOnly').replace('{n}', archived),
      }
    } catch (err) {
      return toastError(t('workspace.deleteFail'), err, 'SSHWSP-E-DISCARD')
    } finally {
      setDiscardBusy(null)
      setDiscardConfirm(null)
      await refresh()
    }
  }

  const handleDiscard = async (workspacePath, record, sessions) => {
    reportToast(await discardAction(workspacePath, record, sessions))
  }

  const handleForward = async () => {
    const remotePort = Number.parseInt(forwardRemotePort.trim(), 10)
    const localPortText = forwardLocalPort.trim()
    const localPort = localPortText === '' ? remotePort : Number.parseInt(localPortText, 10)
    const validPort = (value) => Number.isInteger(value) && value >= 1 && value <= 65535
    if (!validPort(remotePort) || !validPort(localPort)) {
      reportToast(toastError(t('editor.badPort'), `remotePort=${forwardRemotePort.trim()} localPort=${localPortText}`, 'SSHWSP-E-BAD-PORT'))
      return
    }
    setForwardBusy(true)
    try {
      // A saved mapping pins its local port, so send one (defaulting to the
      // remote port) rather than an ephemeral port the store cannot describe.
      const result = await fetchJson(API.forwardSave, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ alias: forwardAlias, remotePort, localPort }),
      })
      const unpinned = unpinnedOf(result)
      if (!result.ok) {
        if (unpinned != null) {
          // Keep the typed ports: the user confirms, then the save replays.
          setForwardUnpinned({ alias: forwardAlias, unpinned, kind: 'save' })
        } else {
          reportToast(toastError(t('forwards.fail'), result.error, 'SSHWSP-E-FORWARD-SAVE'))
        }
      } else if (unpinned != null) {
        // The mapping was stored; only opening the tunnel needs confirmation.
        setForwardRemotePort('')
        setForwardLocalPort('')
        setForwardUnpinned({ alias: forwardAlias, unpinned, kind: 'toggle', id: result.forward?.id })
      } else {
        setForwardRemotePort('')
        setForwardLocalPort('')
        setForwardUnpinned(null)
        if (result.error !== undefined) reportToast(toastError(t('forwards.fail'), result.error, 'SSHWSP-E-FORWARD-SAVE'))
      }
      await refresh()
    } catch (err) {
      const unpinned = unpinnedOf(err)
      if (unpinned != null) {
        setForwardUnpinned({ alias: forwardAlias, unpinned, kind: 'save' })
      } else {
        reportToast(toastError(t('forwards.fail'), err, 'SSHWSP-E-FORWARD-SAVE'))
      }
    } finally {
      setForwardBusy(false)
      setPortCheck(null)
    }
  }

  /**
   * Check whether the local port the form would bind is free, on blur (not
   * per keystroke: a probe binds a real listener). Advisory only; the save
   * path probes again and the bind stays authoritative.
   */
  const checkForwardPort = async () => {
    const remotePort = Number.parseInt(forwardRemotePort.trim(), 10)
    const localPortText = forwardLocalPort.trim()
    const localPort = localPortText === '' ? remotePort : Number.parseInt(localPortText, 10)
    if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) { setPortCheck(null); return }
    const key = `127.0.0.1:${localPort}`
    setPortCheck({ key, state: 'checking' })
    try {
      const url = `${API.forwardProbe}?localHost=127.0.0.1&localPort=${localPort}`
      const result = await fetchJson(url)
      setPortCheck({ key, state: result.available === true ? 'free' : 'busy', code: result.code })
    } catch {
      // A probe that cannot run must not block save; the save path is the
      // authority.
      setPortCheck(null)
    }
  }

  const handleForwardToggle = async (row) => {
    setForwardRowBusy(row.id)
    try {
      const result = await fetchJson(API.forwardToggle, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // Runtime fact, not stored intent: a dead tunnel still shows "turn on".
        body: JSON.stringify({ id: row.id, enabled: row.live !== true }),
      })
      const unpinned = unpinnedOf(result)
      if (!result.ok) {
        if (unpinned != null) {
          setForwardUnpinned({ alias: row.alias, unpinned, kind: 'toggle', id: row.id })
        } else {
          reportToast(toastError(t('forwards.fail'), result.error, 'SSHWSP-E-FORWARD-TOGGLE'))
        }
      } else if (unpinned != null) {
        setForwardUnpinned({ alias: row.alias, unpinned, kind: 'toggle', id: row.id })
      } else {
        setForwardUnpinned(null)
      }
      await refresh()
    } catch (err) {
      const unpinned = unpinnedOf(err)
      if (unpinned != null) {
        setForwardUnpinned({ alias: row.alias, unpinned, kind: 'toggle', id: row.id })
      } else {
        reportToast(toastError(t('forwards.fail'), err, 'SSHWSP-E-FORWARD-TOGGLE'))
      }
    } finally {
      setForwardRowBusy(null)
    }
  }

  /**
   * Pin the shown key after the forward card's confirmation, then replay the
   * failed save or toggle. A trust failure stays on the card.
   */
  const handleForwardTrustConfirm = async () => {
    const current = forwardUnpinned
    if (current === null) return
    setForwardUnpinnedBusy(true)
    setForwardUnpinnedError(null)
    try {
      await trustHostKeyFor(current.alias, current.unpinned?.presented)
      setForwardUnpinned(null)
      if (current.kind === 'toggle') await handleForwardToggle({ id: current.id, alias: current.alias, live: false })
      else await handleForward()
    } catch (err) {
      setForwardUnpinnedError(err instanceof Error ? err.message : String(err))
    } finally {
      setForwardUnpinnedBusy(false)
    }
  }

  const handleForwardRemember = async (id) => {
    setForwardRowBusy(id)
    try {
      const result = await fetchJson(API.forwardRemember, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id }),
      })
      if (!result.ok) reportToast(toastError(t('forwards.fail'), result.error, 'SSHWSP-E-FORWARD-REMEMBER'))
      await refresh()
    } catch (err) {
      reportToast(toastError(t('forwards.fail'), err, 'SSHWSP-E-FORWARD-REMEMBER'))
    } finally {
      setForwardRowBusy(null)
    }
  }

  const handleForwardDelete = async (id) => {
    setForwardRowBusy(id)
    try {
      const result = await fetchJson(API.forwardDelete, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id }),
      })
      if (result?.ok === false) {
        reportToast(toastError(t('forwards.fail'), result.error, 'SSHWSP-E-FORWARD-DELETE'))
        return
      }
      setForwardDeleteId(null)
      await refresh()
    } catch (err) {
      reportToast(toastError(t('forwards.fail'), err, 'SSHWSP-E-FORWARD-DELETE'))
    } finally {
      setForwardRowBusy(null)
    }
  }

  /** Persist the auto-start preference. Optimistic, rolled back on failure. */
  const handleAutoStart = async (next) => {
    setStatus((prev) => ({ ...prev, forwardSettings: { ...(prev.forwardSettings ?? {}), autoStart: next } }))
    try {
      const result = await fetchJson(API.forwardSettings, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ autoStart: next }),
      })
      if (!result.ok) {
        setStatus((prev) => ({ ...prev, forwardSettings: { ...(prev.forwardSettings ?? {}), autoStart: !next } }))
        reportToast(toastError(t('forwards.autoStartFail'), result.error, 'SSHWSP-E-AUTOSTART'))
      }
    } catch (err) {
      setStatus((prev) => ({ ...prev, forwardSettings: { ...(prev.forwardSettings ?? {}), autoStart: !next } }))
      reportToast(toastError(t('forwards.autoStartFail'), err, 'SSHWSP-E-AUTOSTART'))
    }
  }

  /**
   * Persist one local-passthrough setting. Not optimistic: the server
   * validates and owns the live matcher, so echoing first would briefly
   * show a scheme the filesystem seams are not using. The answer carries
   * the stored settings.
   */
  const savePassthrough = async (patch, failureKey, code) => {
    setPassthroughBusy(true)
    try {
      const result = await fetchJson(API.passthroughSettings, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      })
      if (!result.ok) {
        reportToast(toastError(t(failureKey), result.error, code))
        return
      }
      if (result.settings !== undefined) {
        // A successful save clears the stale warning immediately instead of
        // waiting for the next status poll.
        setStatus((prev) => ({
          ...prev,
          passthrough: {
            ...(prev.passthrough ?? {}),
            ...result.settings,
            ...(patch.scheme === undefined ? {} : { schemeWarning: null }),
          },
        }))
        if (typeof result.settings.scheme === 'string') setPassthroughScheme(result.settings.scheme)
      }
      if (patch.scheme !== undefined) reportToast({ kind: 'ok', text: t('passthrough.schemeSaved').replace('{scheme}', result.settings?.scheme ?? patch.scheme) })
    } catch (err) {
      reportToast(toastError(t(failureKey), err, code))
    } finally {
      setPassthroughBusy(false)
    }
  }

  /**
   * Persist one viewing preference. Not optimistic: the server normalizes
   * the value and its answer is the shape both panel and click bridge use;
   * echoing first would let them disagree.
   */
  const saveFileViewPreference = async (patch) => {
    setFileViewBusy(true)
    const failKey = patch?.localToolGroups === undefined ? 'fileview.saveFail' : 'localtools.saveFail'
    try {
      const result = await fetchJson(API.preferences, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      })
      if (result?.ok === false) {
        reportToast(toastError(t(failKey), result.error, 'SSHWSP-E-FILEVIEW'))
        return
      }
      if (result?.preferences !== undefined) {
        setStatus((prev) => ({ ...prev, preferences: result.preferences }))
        applyPreferences(result.preferences)
      }
    } catch (err) {
      reportToast(toastError(t(failKey), err, 'SSHWSP-E-FILEVIEW'))
    } finally {
      setFileViewBusy(false)
    }
  }

  /**
   * Read the whole command audit (on tab open, reload, and after retention
   * change). Failures are shown in the tab: an empty table and an unreadable
   * log must not look identical.
   */
  const loadAudit = async () => {
    setAuditBusy(true)
    setAuditError(undefined)
    try {
      const payload = await fetchJson(API.audit)
      setAuditRows(Array.isArray(payload?.entries) ? payload.entries : [])
      if (Number.isInteger(payload?.total)) setAuditTotal(payload.total)
      if (typeof payload?.diskError === 'string' && payload.diskError !== '') setAuditError(payload.diskError)
    } catch (err) {
      setAuditError(String(err?.message ?? err))
    } finally {
      setAuditBusy(false)
    }
  }

  /**
   * Put one audited command back on the clipboard. A silent no-op would make
   * the user paste stale clipboard contents believing it is the command;
   * clipboard permission/context failures are reported.
   */
  const copyAuditCommand = async (command) => {
    if (navigator.clipboard?.writeText === undefined) {
      reportToast(toastError(t('audit.copyFailed'), 'navigator.clipboard.writeText is unavailable', 'SSHWSP-E-CLIPBOARD'))
      return
    }
    try {
      await navigator.clipboard.writeText(command)
      reportToast({ kind: 'ok', text: t('audit.copied') })
    } catch (err) {
      reportToast(toastError(t('audit.copyFailed'), err, 'SSHWSP-E-CLIPBOARD'))
    }
  }

  /**
   * Save retention, then reload: the server trims the ring immediately, so
   * the table must show trimmed rows.
   */
  const saveAuditRetention = async () => {
    const retention = Number.parseInt(String(auditRetention ?? '').trim(), 10)
    if (!Number.isInteger(retention)) return
    // Enter then blur offers the same value twice; skip when unchanged.
    if (retention === status.audit?.retention) {
      setAuditRetention(retention)
      return
    }
    setAuditSaveBusy(true)
    try {
      const result = await fetchJson(API.auditSettings, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ retention }),
      })
      if (result?.ok === false) {
        reportToast(toastError(t('audit.saveFail'), result.error, 'SSHWSP-E-AUDIT'))
        return
      }
      // The server clamps to its bounds; re-seed/follow its answer.
      if (Number.isInteger(result?.retention)) setAuditRetention(result.retention)
      await loadAudit()
    } catch (err) {
      reportToast(toastError(t('audit.saveFail'), err, 'SSHWSP-E-AUDIT'))
    } finally {
      setAuditSaveBusy(false)
    }
  }

  /**
   * Save the disk budget (MiB in the box, bytes on the wire), then reload:
   * the server trims the segments immediately.
   */
  const saveAuditDisk = async () => {
    const raw = Number.parseFloat(String(auditDiskMb ?? '').trim())
    if (!Number.isFinite(raw)) return
    const diskBytes = Math.round(raw * 1024 * 1024)
    if (diskBytes === status.audit?.diskBytes) {
      setAuditDiskMb(diskBytes / (1024 * 1024))
      return
    }
    setAuditSaveBusy(true)
    try {
      const result = await fetchJson(API.auditSettings, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ diskBytes }),
      })
      if (result?.ok === false) {
        reportToast(toastError(t('audit.saveFail'), result.error, 'SSHWSP-E-AUDIT'))
        return
      }
      if (Number.isInteger(result?.diskBytes)) setAuditDiskMb(Number((result.diskBytes / (1024 * 1024)).toFixed(2)))
      await loadAudit()
    } catch (err) {
      reportToast(toastError(t('audit.saveFail'), err, 'SSHWSP-E-AUDIT'))
    } finally {
      setAuditSaveBusy(false)
    }
  }

  /**
   * Save the scheme box. Name is lowercased like the host does. Rules come
   * from `status.passthrough.schemeRules` (same tables as `schemeRefusal`);
   * no local copy of the syntax/length/reserved list, so the panel cannot
   * disagree with the server. Checks here only save a round trip; an older
   * server without rules still enforces everything except empty locally.
   */
  const savePassthroughScheme = async () => {
    const requested = String(passthroughSchemeValue).trim().toLowerCase()
    const rules = status.passthrough?.schemeRules
    if (requested === '') {
      reportToast(toastError(t('passthrough.schemeInvalid'), requested, 'SSHWSP-E-PASSTHROUGH-SCHEME'))
      return
    }
    // Same rule order as `schemeRefusal`: syntax, length, reserved list.
    if (typeof rules?.pattern === 'string' && rules.pattern !== '') {
      let syntaxOk = true
      try { syntaxOk = new RegExp(rules.pattern, 'u').test(requested) } catch { syntaxOk = true }
      if (!syntaxOk) {
        reportToast(toastError(t('passthrough.schemeInvalid'), requested, 'SSHWSP-E-PASSTHROUGH-SCHEME'))
        return
      }
    }
    if (rules !== undefined && requested.length < (rules.minLength ?? 3)) {
      reportToast(toastError(t('passthrough.schemeTooShort'), requested, 'SSHWSP-E-PASSTHROUGH-SCHEME'))
      return
    }
    const taken = (rules?.reserved ?? []).find(entry => entry?.name === requested)
    if (taken !== undefined) {
      reportToast(toastError(
        t('passthrough.schemeReserved')
          .replace('{scheme}', requested)
          .replace('{reason}', String(taken.reason ?? '')),
        requested,
        'SSHWSP-E-PASSTHROUGH-SCHEME',
      ))
      return
    }
    await savePassthrough({ scheme: requested }, 'passthrough.schemeFail', 'SSHWSP-E-PASSTHROUGH-SCHEME')
  }

  const handleUnforward = async (id) => {
    try {
      const result = await fetchJson(API.unforward, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id }),
      })
      if (result?.ok === false) {
        reportToast(toastError(t('forwards.fail'), result.error, 'SSHWSP-E-FORWARD-CLOSE'))
        return
      }
      refresh()
    } catch (err) {
      reportToast(toastError(t('forwards.fail'), err, 'SSHWSP-E-FORWARD-CLOSE'))
    }
  }

  /**
   * Save the remote-miss fallback. Not optimistic: the live matcher reads
   * the flag on every remote read, so the panel shows what was applied.
   */
  const savePassthroughFallback = async (next) => {
    await savePassthrough({ remoteMissFallback: next }, 'passthrough.fallbackFail', 'SSHWSP-E-PASSTHROUGH-FALLBACK')
  }

  // Merge retry rows onto connection rows: a host dropped from the pool can
  // still have a retry entry.
  const connMap = new Map()
  for (const c of status.connections ?? []) connMap.set(c.alias, { ...c })
  // Intent, boot-dial and failure decorate the same `conn` object (no new
  // prop), including hosts that have no pool record yet.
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
  // A host waiting for its first-connection confirmation is not broken: mark
  // (or create) its row, carry the presented key for the trust dialog, and
  // keep the refusal out of the failure text.
  const unpinnedSet = new Set()
  for (const row of status.unpinnedHostKeys ?? []) {
    if (typeof row?.alias !== 'string') continue
    unpinnedSet.add(row.alias)
    const conn = ensureRow(row.alias)
    conn.hostKeyUnpinned = true
    conn.unpinned = { alias: row.alias, presented: { keyType: row.keyType, fingerprint: row.fingerprint } }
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

  // Hosts missing from the list are gone (not merely disconnected), but only
  // trust that from a complete listing — see missingHostOf.
  const knownAliases = new Set(hosts.map(host => host.alias))
  // Hosts a control may dial: switched-off hosts stay listed on their card
  // but cannot connect, so pickers must not offer them.
  const enabledHosts = hosts.filter(host => host.enabled !== false)
  // Switched-off hosts: workspaces stay mounted (not our call to unmount),
  // but nothing under them is reachable until switched back on.
  const offHosts = new Set(hosts.filter(host => host.enabled === false).map(host => host.alias))
  const hostListingComplete = hostListingLoaded && listingGaps.storeError === undefined && (listingGaps.skipped ?? []).length === 0

  // Poll while the panel is visible: every 10 s, or 5 s while a retry
  // countdown is moving. Hidden tabs do no polling; the first visible tick
  // catches up.
  const retrying = (status.reconnecting ?? []).length > 0 || (status.connecting ?? []).length > 0
  React.useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden === true) return
      refresh()
    }, retrying ? 5000 : 10_000)
    return () => clearInterval(timer)
  }, [retrying, refresh])

  // Server-computed diagnosis verdict (same fields as `/support-bundle`)
  // so the dot and the pasted report cannot disagree.
  const diagnosis = status.diagnosis ?? { version: 0, state: 'unknown', warn: 0, unknown: 0, findings: [] }

  // Self-check rows: `/status` rows first, overlaid per alias by reports
  // fetched here. The server cache survives panel unmounts; a local report
  // wins because it may be newer. Empty while the section is gated off.
  const selfCheckRows = !SHOW_SELF_CHECK_SECTION ? []
    : ((status.selfCheck ?? []).length > 0
    ? (status.selfCheck ?? []).map((check) => ({
        alias: check.alias,
        missing: check.missing ?? [],
        rows: checkReports[check.alias]?.rows ?? check.rows ?? [],
      }))
    : Object.entries(checkReports).map(([alias, report]) => ({
        alias,
        missing: report.missing ?? [],
        rows: report.rows ?? [],
      })))

  // One array per tab; a tab owns several sections and only the active pane
  // renders.
  const paneHosts = [
    // ---- Hosts
    jsxs('div', { className: 'sshwsp-section-head', children: [
      jsx('h3', { children: t('hosts.title') }),
      jsx('button', { className: 'sshwsp-btn', onClick: () => setEditorHost(null), children: t('hosts.add') }),
    ]}),
    hosts.length === 0
      ? jsxs('div', { className: 'sshwsp-empty', children: [
          // "Nothing configured" and "could not read configuration" are
          // different facts; only the latter is actionable.
          jsx('div', { children: loading
            ? t('panel.loading')
            : refreshError !== undefined
              ? t('panel.refreshError')
              : listingGaps.storeError !== undefined ? t('panel.storeError') : t('panel.empty') }),
          refreshError !== undefined &&
            jsx('div', { className: 'sshwsp-empty-detail', children: String(refreshError) }),
          listingGaps.storeError !== undefined &&
            jsx('div', { className: 'sshwsp-empty-detail', children: String(listingGaps.storeError) }),
          listingGaps.skipped.length > 0 &&
            jsx('div', { className: 'sshwsp-empty-detail', children: t('panel.skipped').replace('{n}', String(listingGaps.skipped.length)) }),
        ]})
      : jsxs('div', { children: [
          jsx(CappedList, {
            className: 'sshwsp-hosts',
            children: hosts.map((host) => jsx(HostCard, {
              key: host.alias,
              host,
              t,
              conn: connMap.get(host.alias),
              onTest: handleTest,
              onBrowse: setBrowserAlias,
              onEdit: (row) => setEditorHost(row),
              onDelete: handleDelete,
              onForgetKey: handleForgetKey,
              onDisconnect: handleDisconnect,
              onReconnect: handleReconnect,
              onSetIntent: handleSetIntent,
              onTogglePower: handleHostPower,
              powerBusy: powerBusyAlias === host.alias,
              testState: testStates[host.alias],
              mismatchBusy: testKeyBusyAlias === host.alias,
              mismatchError: testKeyErrors[host.alias],
              onMismatchConfirm: handleMismatchConfirm,
              onUnpinnedConfirm: handleUnpinnedConfirm,
              onShowTrust: showTrustDialog,
              deleteError: deleteErrors[host.alias],
              deleting: deletingAlias === host.alias,
            })),
          }),
          refreshError !== undefined &&
            jsx('div', { className: 'sshwsp-empty-detail', children: `${t('panel.refreshError')} ${String(refreshError)}` }),
          // Gaps stay visible even when some rows loaded.
          listingGaps.storeError !== undefined &&
            jsx('div', { className: 'sshwsp-empty-detail', children: `${t('panel.storeError')}: ${listingGaps.storeError}` }),
          listingGaps.skipped.length > 0 &&
            jsx('div', { className: 'sshwsp-empty-detail', children: t('panel.skipped').replace('{n}', String(listingGaps.skipped.length)) }),
        ]}),
    trustCardFor('reconnect'),
  ]

  // Workspace rows show the stored title alongside the path, falling back
  // to the last path segment when unregistered or untitled.
  const workspaceTitleOf = (wsPath) => {
    const record = (status.workspaces ?? []).find(workspace => workspace.path === wsPath)
    const title = typeof record?.title === 'string' ? record.title.trim() : ''
    if (title !== '') return title
    const trimmed = wsPath.replace(/[\\/]+$/u, '')
    const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
    return cut >= 0 ? trimmed.slice(cut + 1) : trimmed
  }

  const paneWorkspaces = [
    // ---- Mounted workspaces
    jsx('h3', { children: t('mounted.title') }),
    (status.mounted ?? []).length === 0
      ? jsx('div', { className: 'sshwsp-empty', children: t('mounted.none') })
      : jsx(CappedList, { className: 'sshwsp-mounts', children: (status.mounted ?? []).map((wsPath) => {
          const unmounting = unmountBusy === wsPath
          const discarding = discardBusy === wsPath
          const busy = unmounting || discarding
          const armedUnmount = unmountConfirm === wsPath
          const armedDiscard = discardConfirm === wsPath
          const goneHost = missingHostOf(wsPath, knownAliases, hostListingComplete)
          const offHost = offHosts.has(workspaceAliasOf(wsPath) ?? '')
          return jsxs('div', {
            key: wsPath,
            className: offHost ? 'sshwsp-mount sshwsp-mount-hostoff' : 'sshwsp-mount',
            'data-sshwsp-hostoff': offHost ? '1' : undefined,
            children: [
            // Name and path on two lines: the name is what the sidebar uses,
            // the path is what every dialog asks for.
            jsxs('div', { className: 'sshwsp-mount-info', children: [
              jsxs('div', { className: 'sshwsp-mount-titlerow', children: [
                goneHost !== null && jsx(MissingHostMark, { alias: goneHost, text: t('workspace.hostMissing') }),
                React.createElement(RemoteMarkIcon, { size: 16, className: 'sshwsp-entry-icon' }),
                jsx('span', { className: 'sshwsp-mount-title', children: workspaceTitleOf(wsPath) }),
                offHost && jsx('span', { className: 'sshwsp-badge', children: t('hosts.powerOffBadge') }),
              ]}),
              jsx('span', { className: 'sshwsp-mount-path', children: wsPath }),
            ]}),
            armedUnmount
              ? jsxs(Fragment, { children: [
                  jsx('button', {
                    className: 'sshwsp-btn',
                    disabled: busy,
                    // Same hint as the unarmed button: this is that button
                    // once armed, when the consequence matters most.
                    title: t('mounted.detachHint'),
                    onClick: () => handleUnmount(wsPath),
                    children: unmounting ? t('mounted.unmounting') : t('mounted.confirmDetach'),
                  }),
                  jsx('button', {
                    className: 'sshwsp-btn',
                    disabled: busy,
                    onClick: () => setUnmountConfirm(null),
                    children: t('editor.cancel'),
                  }),
                ]})
              : armedDiscard
                ? jsxs(Fragment, { children: [
                    jsx(DiscardChoices, {
                      t,
                      record: discardRecord,
                      sessions: discardSessions,
                      busy,
                      onRecord: setDiscardRecord,
                      onSessions: setDiscardSessions,
                    }),
                    jsx('button', {
                      className: 'sshwsp-btn sshwsp-btn-danger',
                      disabled: busy || (!discardRecord && !discardSessions),
                      title: t('workspace.deleteHint'),
                      onClick: () => handleDiscard(wsPath, discardRecord, discardSessions),
                      children: discarding ? t('workspace.deleting') : t('workspace.confirmDelete'),
                    }),
                    jsx('button', {
                      className: 'sshwsp-btn',
                      disabled: busy,
                      onClick: () => setDiscardConfirm(null),
                      children: t('editor.cancel'),
                    }),
                  ]})
                : jsxs(Fragment, { children: [
                    jsx('button', {
                      className: 'sshwsp-btn',
                      disabled: busy,
                      title: t('mounted.detachHint'),
                      onClick: () => { setUnmountConfirm(wsPath); setDiscardConfirm(null) },
                      children: t('mounted.unmount'),
                    }),
                    jsx('button', {
                      className: 'sshwsp-btn sshwsp-btn-danger',
                      disabled: busy,
                      title: t('workspace.deleteHint'),
                      onClick: () => {
                        setDiscardConfirm(wsPath)
                        setUnmountConfirm(null)
                        setDiscardRecord(true)
                        setDiscardSessions(true)
                      },
                      children: t('workspace.delete'),
                    }),
                  ]}),
          ]})
        })}),
    // ---- Detached workspaces
    // Always rendered so "unmount" visibly leaves something to re-enable.
    jsxs('h3', { children: [
      t('detached.title'),
      jsx(TipMark, { label: t('detached.title'), text: t('detached.hint') }),
    ]}),
    (status.disabled ?? []).length === 0
      ? jsx('div', { className: 'sshwsp-empty', children: t('detached.none') })
      : jsxs(Fragment, { children: [
          jsx(CappedList, { className: 'sshwsp-mounts', children: (status.disabled ?? []).map((wsPath) => {
            const enabling = enableBusy === wsPath
            const discarding = discardBusy === wsPath
            const busy = enabling || discarding
            // Same armed row and two boxes as the mounted list: a detached
            // workspace deserves the same explicit delete choices.
            const armed = discardConfirm === wsPath
            const goneHost = missingHostOf(wsPath, knownAliases, hostListingComplete)
            return jsxs('div', { key: wsPath, className: 'sshwsp-mount sshwsp-mount-off', children: [
              jsxs('div', { className: 'sshwsp-mount-info', children: [
                jsxs('div', { className: 'sshwsp-mount-titlerow', children: [
                  goneHost !== null && jsx(MissingHostMark, { alias: goneHost, text: t('workspace.hostMissing') }),
                  React.createElement(RemoteMarkIcon, { size: 16, className: 'sshwsp-entry-icon' }),
                  jsx('span', { className: 'sshwsp-mount-title', children: workspaceTitleOf(wsPath) }),
                  // State chip on the title line: "detached" qualifies the
                  // workspace, not the path.
                  jsx('span', { className: 'sshwsp-badge', children: t('detached.badge') }),
                ]}),
                jsx('span', { className: 'sshwsp-mount-path', children: wsPath }),
              ]}),
              armed
                ? jsxs(Fragment, { children: [
                    jsx(DiscardChoices, {
                      t,
                      record: discardRecord,
                      sessions: discardSessions,
                      busy,
                      onRecord: setDiscardRecord,
                      onSessions: setDiscardSessions,
                    }),
                    jsx('button', {
                      className: 'sshwsp-btn sshwsp-btn-danger',
                      disabled: busy || (!discardRecord && !discardSessions),
                      // Kept on the confirm button too: once the record box is
                      // ticked this click is irreversible, so the hint stays.
                      title: t('workspace.deleteHint'),
                      onClick: () => handleDiscard(wsPath, discardRecord, discardSessions),
                      children: discarding ? t('workspace.deleting') : t('workspace.confirmDelete'),
                    }),
                    jsx('button', {
                      className: 'sshwsp-btn',
                      disabled: busy,
                      onClick: () => setDiscardConfirm(null),
                      children: t('editor.cancel'),
                    }),
                  ]})
                : jsxs(Fragment, { children: [
                    jsx('button', {
                      className: 'sshwsp-btn',
                      disabled: busy,
                      onClick: () => handleEnable(wsPath),
                      children: enabling ? t('detached.enabling') : t('detached.enable'),
                    }),
                    jsx('button', {
                      className: 'sshwsp-btn sshwsp-btn-danger',
                      disabled: busy,
                      title: t('workspace.deleteHint'),
                      onClick: () => {
                        setDiscardConfirm(wsPath)
                        setDiscardRecord(true)
                        setDiscardSessions(true)
                      },
                      children: t('workspace.delete'),
                    }),
                  ]}),
            ]})
          })}),
        ]}),
    trustCardFor('enable'),
  ]

  const paneSettings = [
    // ---- A server older than this client: say it once, at the top
    restartNeeded
      ? jsxs('div', { className: 'sshwsp-status sshwsp-status-warn', role: 'status', children: [
          jsx('strong', { children: t('settings.restartRequired') }),
          jsx('span', { children: t('settings.restartRequiredHint') }),
        ] })
      : null,
    // ---- Port forwards
    // The list form lives in `client.forwards.js`; writes stay here because
    // the panel owns the status poll the handlers call.
    jsx(React.Suspense, { fallback: null, children: jsx(LazyForwardsSection, {
      t,
      status,
      hosts,
      enabledHosts,
      forwardAlias,
      forwardRemotePort,
      forwardLocalPort,
      forwardBusy,
      portCheck,
      forwardRowBusy,
      forwardDeleteId,
      setForwardAlias,
      setForwardRemotePort,
      setForwardLocalPort,
      setPortCheck,
      setForwardDeleteId,
      handleAutoStart,
      handleForward,
      checkForwardPort,
      handleForwardToggle,
      handleForwardRemember,
      handleForwardDelete,
      handleUnforward,
      onShowTrust: showTrustDialog,
      CappedList,
    }) }),
    forwardUnpinned != null && jsx(HostKeyFirstTrustCard, {
      alias: forwardUnpinned.alias,
      unpinned: forwardUnpinned.unpinned,
      t,
      busy: forwardUnpinnedBusy,
      error: forwardUnpinnedError,
      onConfirm: () => { void handleForwardTrustConfirm() },
    }),
    // ---- Persistent remote shells
    // Shown only once the agent has opened one.
    (status.shells ?? []).length > 0 && jsxs('div', { children: [
      jsx('h3', { children: t('shells.title') }),
      (status.shells ?? []).map((shell) => jsxs('div', {
        key: `${shell.alias}:${shell.session}`,
        className: 'sshwsp-mount',
        children: [
          jsx('span', { className: 'sshwsp-mount-path', children: `${shell.alias} [${shell.session}]` }),
          jsx('span', {
            className: 'sshwsp-entry-meta',
            children: shell.alive ? t('shells.alive') : t('shells.closed'),
          }),
        ],
      })),
    ]}),
    // ---- File references (host paths inside an ssh:// session)
    // One title over the zone; both controls write straight to the live
    // matcher (no Apply). The zone renders even when passthrough is off so
    // settings can be prepared for later.
    jsx('div', { className: 'sshwsp-section-head', children: [
      jsx('h3', { children: t('passthrough.group') }),
    ]}),
    !loading && status.passthrough?.enabled === false &&
      jsx('div', { className: 'sshwsp-passthrough-off', children: t('passthrough.disabled') }),
    // A stored value may be degraded (illegal for this build) and is not
    // rewritten; say which value is stored, which is in force, and that a
    // save confirms the change.
    !loading && status.passthrough?.schemeWarning != null &&
      jsx('div', {
        className: 'sshwsp-passthrough-off sshwsp-passthrough-stale',
        children: (() => {
          const warning = status.passthrough.schemeWarning
          return t('passthrough.schemeWarning')
            .replace('{stored}', String(warning.stored))
            .replace('{effective}', String(warning.effective))
            .replace('{message}', String(warning.message))
        })(),
      }),
    // A real label makes the rule tip reachable without hover; the input
    // keeps `passthrough.scheme` as its own accessible name.
    jsxs('div', { className: 'sshwsp-field', children: [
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
    jsx('label', {
      className: 'sshwsp-check sshwsp-passthrough-fallback',
      children: [
        jsx('input', {
          type: 'checkbox',
          className: 'sshwsp-switch',
          checked: status.passthrough?.remoteMissFallback === true,
          disabled: passthroughBusy,
          onChange: (event) => savePassthroughFallback(event.target.checked),
        }),
        jsx('span', { className: 'sshwsp-check-text', children: jsxs('span', {
          className: 'sshwsp-field-label-row',
          children: [
            jsx('span', { className: 'sshwsp-field-label', children: t('passthrough.fallback') }),
            jsx(TipMark, { label: t('passthrough.fallback'), text: t('passthrough.fallbackHint') }),
          ],
        }) }),
      ],
    }),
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
    // ---- Remote environment self-check
    // Rendered even when empty so a missing tool is discoverable; both
    // halves are gated off by SHOW_SELF_CHECK_SECTION.
    SHOW_SELF_CHECK_SECTION && jsxs('div', { className: 'sshwsp-section-head', children: [
      jsx('h3', { children: t('check.title') }),
      jsx('button', {
        className: 'sshwsp-btn',
        disabled: checkBusy !== null || hosts.length === 0,
        onClick: () => runSelfCheck(hosts[0]?.alias),
        children: checkBusy !== null ? t('check.running') : t('check.run'),
      }),
    ]}),
    SHOW_SELF_CHECK_SECTION && (selfCheckRows.length === 0
      ? jsx('div', { className: 'sshwsp-empty', children: t('check.none') })
      : jsx(CappedList, {
          className: 'sshwsp-check',
          children: selfCheckRows.map((check) => {
            const summary = selfCheckSummary(check.rows, check.missing)
            const open = expandedChecks[check.alias] === true
            // Expandable even with nothing missing: users ask which tools
            // were checked on a green row too.
            const canExpand = summary.total > 0 || summary.absentCount > 0
            return jsxs('div', {
              key: check.alias,
              className: 'sshwsp-mount sshwsp-mount-col',
              children: [
                // A real button for keyboard reach and expanded-state
                // announcement.
                jsxs('button', {
                  type: 'button',
                  className: 'sshwsp-check-head',
                  'aria-expanded': canExpand ? open : undefined,
                  disabled: !canExpand,
                  onClick: () => setExpandedChecks((prev) => ({ ...prev, [check.alias]: !open })),
                  children: [
                    jsx('span', { className: 'sshwsp-check-caret', 'aria-hidden': 'true', children: canExpand ? (open ? '▾' : '▸') : '·' }),
                    jsx('span', { className: 'sshwsp-mount-path', children: check.alias }),
                    summary.absentCount > 0 && jsx('span', {
                      className: 'sshwsp-status sshwsp-status-warn',
                      children: `${summary.absentCount} ${t('check.absent')}`,
                    }),
                    summary.unknown.length > 0 && jsx('span', {
                      className: 'sshwsp-status sshwsp-status-off',
                      children: `${summary.unknown.length} ${t('check.unknown')}`,
                    }),
                    // Without expansion, list missing names inline rather
                    // than showing an unexplained count.
                    !canExpand && (check.missing ?? []).length > 0 && jsx('span', {
                      className: 'sshwsp-check-inline',
                      children: (check.missing ?? []).join(', '),
                    }),
                    jsx('span', { className: 'sshwsp-check-spacer' }),
                    summary.total > 0 && jsx('span', {
                      className: 'sshwsp-entry-meta',
                      children: `${summary.present}/${summary.total} ${t('check.present')}`,
                    }),
                  ],
                }),
                open && jsx(SelfCheckList, { rows: check.rows, t }),
              ],
            })
          }),
        })),
    // ---- Diagnostic report
    // The one artifact meant to be pasted publicly; the hint says what it
    // contains and that it is already masked.
    // The dot beside the title is the server-derived verdict (green fine,
    // amber warning, grey unknown) from the same fields the report prints,
    // so dot and paste cannot disagree.
    // "Copy" lives inside the report window, where a report exists to copy.
    jsxs('div', { className: 'sshwsp-section-head', children: [
      jsxs('h3', { className: 'sshwsp-report-title', children: [
        jsx('span', { children: t('support.title') }),
        diagnosis !== undefined && jsx('span', {
          className: `sshwsp-dot sshwsp-dot-${diagnosis.state === 'ok' ? 'ok' : diagnosis.state === 'warn' ? 'warn' : 'off'}`,
          role: 'img',
          title: diagnosis.state === 'ok'
            ? t('diagnosis.ok')
            : diagnosis.state === 'warn'
              ? t('diagnosis.warn', { n: diagnosis.warn })
              : t('diagnosis.unknown', { n: diagnosis.unknown }),
          'aria-label': diagnosis.state === 'ok'
            ? t('diagnosis.ok')
            : diagnosis.state === 'warn'
              ? t('diagnosis.warn', { n: diagnosis.warn })
              : t('diagnosis.unknown', { n: diagnosis.unknown }),
        }),
      ]}),
      // A button, not an `<a href>`: under the Desktop app's `dsh-app://`
      // origin a relative href is denied by the window-open policy.
      // `openSupportBundle` fetches through the panel's credentials.
      jsx('button', {
        className: 'sshwsp-btn',
        disabled: supportBusy,
        title: t('support.hint'),
        onClick: openSupportBundle,
        children: supportBusy ? t('check.running') : t('support.open'),
      }),
    ]}),
    jsx('div', { className: 'sshwsp-entry-meta', children: t('support.hint') }),
    transferActionsSlot === 'missing' && jsx('div', {
      className: 'sshwsp-status sshwsp-status-warn',
      style: { marginTop: 8, padding: '8px 12px', borderRadius: 6, display: 'inline-block' },
      role: 'status',
      children: t('queue.slotMissing'),
    }),
    // Findings shown inline so a red dot is actionable without opening the
    // report. Badge tone follows the report rule (WARN amber, broken red,
    // unknown quiet), keeping badge and report consistent.
    (diagnosis.findings ?? []).length > 0 && jsxs('div', { className: 'sshwsp-diagnosis', children: [
      ...(diagnosis.findings ?? []).slice(0, 8).map(finding => jsxs('div', {
        key: `${finding.id}:${finding.alias ?? ''}:${finding.detail}`,
        className: 'sshwsp-diagnosis-row',
        children: [
          jsx('span', {
            className: `sshwsp-status ${findingToneOf(finding) === 'bad' ? 'sshwsp-status-err' : findingToneOf(finding) === 'warn' ? 'sshwsp-status-warn' : 'sshwsp-status-off'}`,
            children: finding.state === 'warn' ? t('diagnosis.warnLabel') : t('diagnosis.unknownLabel'),
          }),
          finding.alias !== undefined && jsx('span', { className: 'sshwsp-entry-meta', children: finding.alias }),
          jsx('span', { className: 'sshwsp-diagnosis-detail', children: finding.detail }),
          finding.id === 'host-key' && typeof finding.alias === 'string' && jsx('button', {
            className: 'sshwsp-btn',
            onClick: () => { selectPanelTab('hosts'); showTrustDialog(finding.alias) },
            children: t('diagnosis.confirmKey'),
          }),
        ],
      })),
      (diagnosis.findings ?? []).length > 8 && jsx('div', { className: 'sshwsp-entry-meta', children: t('audit.more', { n: diagnosis.findings.length }) }),
    ]}),

    // Advisory rows beside the findings, visually quieter: a missing
    // optional tool degrades a feature but is not why the dot is coloured.
    (diagnosis.notes ?? []).length > 0 && jsxs('details', { className: 'sshwsp-diagnosis-notes', children: [
      jsx('summary', { children: t('diagnosis.notes', { n: (diagnosis.notes ?? []).length }) }),
      ...(diagnosis.notes ?? []).slice(0, 12).map(note => jsxs('div', {
        key: `${note.id}:${note.alias ?? ''}:${note.detail}`,
        className: 'sshwsp-diagnosis-row',
        children: [
          note.alias !== undefined && jsx('span', { className: 'sshwsp-entry-meta', children: note.alias }),
          jsx('span', { className: 'sshwsp-diagnosis-detail', children: note.detail }),
        ],
      })),
      (diagnosis.notes ?? []).length > 12 && jsx('div', { className: 'sshwsp-entry-meta', children: t('audit.more', { n: diagnosis.notes.length }) }),
    ]}),

    // ---- About: the ask and the three exits
    // Last on the page: questions about the plugin, not settings.
    // `target="_blank"` lets the Host's window-open hook hand http/https to
    // the system browser; `rel` blocks `window.opener` access.
    jsxs('div', { className: 'sshwsp-about', children: [
      jsxs('a', {
        className: 'sshwsp-about-star',
        href: ABOUT_LINKS.star,
        target: '_blank',
        rel: 'noreferrer noopener',
        children: [
          React.createElement(GitHubIcon, { size: 16 }),
          jsx('span', { children: t('about.starLead') }),
          jsx('span', { className: 'sshwsp-about-cta', children: t('about.starCta') }),
        ],
      }),
      jsx('nav', {
        className: 'sshwsp-about-links',
        'aria-label': t('about.links'),
        children: ABOUT_LINKS.items.map(item => jsxs('a', {
          key: item.key,
          className: 'sshwsp-about-link',
          href: item.href,
          target: '_blank',
          rel: 'noreferrer noopener',
          children: [
            jsx('span', { children: t(item.key) }),
            React.createElement(ExternalLinkIcon, { size: 11 }),
          ],
        })),
      }),
    ]}),
  ]

  // ---- The command audit
  // A tab of its own because it answers "what ran on my hosts". The table
  // is a lazy chunk (`client.panel-audit.js`); rows, retention draft and
  // filter stay here because they outlive tab switches.
  const paneAudit = jsx(React.Suspense, { fallback: null, children: jsx(LazyAuditPane, {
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
  }) })
  // Four tabs; forwarding, file references and diagnostics are sections of
  // settings rather than destinations of their own.
  const panes = {
    hosts: paneHosts,
    workspaces: paneWorkspaces,
    audit: paneAudit,
    settings: paneSettings,
  }
  const visiblePane = panes[panelTab] ?? paneHosts

  return jsxs('div', { className: 'sshwsp', children: [
    jsxs('div', { className: 'sshwsp-panel-inner', children: [
      jsxs('div', { className: 'sshwsp-panel-head', children: [
        jsx('h2', { children: t('panel.title') }),
        jsx('button', { className: 'sshwsp-btn', onClick: refresh, disabled: loading, children: t('refresh') }),
      ]}),
      // The panel's one age note: probe capability rows are cached and can
      // be older than the live connection list.
      provenanceText(t, status.provenance?.capabilities) !== undefined && jsx('div', {
        className: 'sshwsp-provenance',
        children: `${t('provenance.selfCheck')} · ${provenanceText(t, status.provenance?.capabilities)}`,
      }),
      // Underline tabs: a page of sections, not a filter bar, so the tab row
      // does not compete with section headings.
      jsx('div', {
        className: 'sshwsp-tabs',
        role: 'tablist',
        'aria-label': t('panel.tabsLabel'),
        onKeyDown: handleTabKeys,
        // `PANEL_TABS` holds ids (strings), not records; the map parameter
        // is the id itself.
        children: PANEL_TABS.map(id => jsx('button', {
          key: id,
          type: 'button',
          role: 'tab',
          id: panelTabIdOf(id),
          className: 'sshwsp-tab',
          'aria-selected': id === panelTab ? 'true' : 'false',
          'aria-controls': PANEL_TABPANEL_ID,
          tabIndex: id === panelTab ? 0 : -1,
          onClick: () => selectPanelTab(id),
          children: t(PANEL_TAB_KEYS[id]),
        })),
      }),
      // `jsxs` for an array of static children, avoiding needless key checks.
      jsxs('div', {
        className: 'sshwsp-tabpane',
        role: 'tabpanel',
        id: PANEL_TABPANEL_ID,
        'aria-labelledby': panelTabIdOf(panelTab),
        children: visiblePane,
      }),
    ]}),
    // ---- Diagnostic report dialog
    reportText !== null && jsx(DialogSlot, {
      component: ReportDialog,
      text: reportText,
      onClose: () => setReportText(null),
      onCopy: copyOpenReport,
      t,
    }),

    // ---- Browser dialog
    browserAlias !== null && jsx(DialogSlot, {
      component: DirectoryBrowser,
      alias: browserAlias,
      onClose: () => setBrowserAlias(null),
      onMount: () => { refresh(); setBrowserAlias(null) },
      ctx,
      t,
    }),

    // ---- Host editor dialog
    editorHost !== undefined && jsx(DialogSlot, {
      component: HostEditor,
      host: editorHost,
      t,
      onClose: () => setEditorHost(undefined),
      onSaved: () => { setEditorHost(undefined); refresh() },
      onTestResult: reportToast,
    }),

    // ---- Host power-off confirmation
    powerHost !== undefined && jsx(DialogSlot, {
      component: HostPowerDialog,
      host: powerHost,
      busy: powerBusyAlias === powerHost.alias,
      error: powerError,
      onConfirm: confirmHostPowerOff,
      onCancel: () => { if (powerBusyAlias === null) { setPowerHost(undefined); setPowerError(undefined) } },
      t,
    }),

    // ---- Host key first-trust confirmation
    trustDialog !== null && jsx(DialogSlot, {
      component: HostKeyTrustDialog,
      alias: trustDialog.alias,
      unpinned: trustDialog.unpinned,
      t,
      onClose: () => setTrustDialog(null),
      onConfirmed: () => { setTrustDialog(null); refresh() },
    }),

  ]})

}
