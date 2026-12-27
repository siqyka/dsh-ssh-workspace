import {
  HostKeyMismatchCard,
  HostKeyFirstTrustCard,
  relativeTimeText,
} from '@shiqyka/dsh-ssh-workspace'
import * as React from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

export {
  HostCard,
}

// =========================================================================
// Host card
// =========================================================================
// Rendered only by the panel; kept out of the boot bundle.
function HostCard ({ host, t, conn, onTest, onBrowse, onEdit, onDelete, onForgetKey, onDisconnect, onReconnect, onSetIntent, onTogglePower, powerBusy, testState, mismatchBusy, mismatchError, onMismatchConfirm, onUnpinnedConfirm, onShowTrust, onShowFailure, deleteError, deleting }) {
  // null | 'delete' | 'forget' — only one confirmation row shows at a time.
  const [confirming, setConfirming] = React.useState(null)
  const [disconnecting, setDisconnecting] = React.useState(false)
  const [retrying, setRetrying] = React.useState(false)
  // Only this box's own write in flight; a busy socket must not freeze it.
  const [intentBusy, setIntentBusy] = React.useState(false)
  const testing = testState?.status === 'testing'
  const testMismatch = testState?.status === 'failed' ? (testState.mismatch ?? null) : null
  // "Test" itself never asks for fingerprint confirmation anymore; only a
  // reconnect refusal keeps the first-trust card on the host card.
  const testUnpinned = testState?.status === 'failed' && testState.retryKind === 'reconnect'
    ? (testState.unpinned ?? null)
    : null
  const busy = (conn?.inFlight ?? 0) > 0
  const live = conn?.state === 'connected'
  // Marks the persisted INTENT only: on while the host will connect at next
  // start, regardless of the live socket. Toggling neither dials nor drops.
  const on = conn?.autoConnect === true
  // Only store entries are editable; `~/.ssh/config` rows stay read-only,
  // as does a store record whose alias also has a Host block there
  // (`configAlias`), since editing it would shadow that block.
  const editable = host.source === 'store' && host.configAlias !== true

  const actions = confirming === 'delete'
    ? [
        jsx('button', {
          key: 'confirm',
          className: 'sshwsp-btn sshwsp-btn-danger',
          disabled: deleting,
          onClick: () => onDelete(host.alias),
          children: deleting ? t('hosts.deleting') : t('hosts.deleteConfirm'),
        }),
        jsx('button', {
          key: 'cancel',
          className: 'sshwsp-btn',
          disabled: deleting,
          onClick: () => setConfirming(null),
          children: t('hosts.deleteCancel'),
        }),
      ]
    : confirming === 'forget'
      ? [
          jsx('button', {
            key: 'confirm',
            className: 'sshwsp-btn',
            onClick: () => { setConfirming(null); onForgetKey(host.alias) },
            children: t('hosts.forgetKeyConfirm'),
          }),
          jsx('button', {
            key: 'cancel',
            className: 'sshwsp-btn',
            onClick: () => setConfirming(null),
            children: t('hosts.deleteCancel'),
          }),
        ]
      : [
        jsx('button', {
          key: 'test',
          className: 'sshwsp-btn sshwsp-btn-primary',
          disabled: testing,
          onClick: () => onTest(host.alias),
          children: testing ? t('hosts.testing') : t('hosts.test'),
        }),
        // Only a live connection has something to close; the intent box is
        // not a socket switch.
        live && jsx('button', {
          key: 'disconnect',
          className: 'sshwsp-btn',
          disabled: busy || disconnecting,
          title: busy ? t('hosts.disconnectBusy') : undefined,
          onClick: async () => {
            setDisconnecting(true)
            try { await onDisconnect(host.alias) } finally { setDisconnecting(false) }
          },
          children: disconnecting ? t('hosts.disconnecting') : t('hosts.disconnect'),
        }),
        // Offered during or after a background retry, so a user who just
        // fixed the network need not wait out a 60 s backoff.
        (conn?.retry !== undefined) && jsx('button', {
          key: 'retry',
          className: 'sshwsp-btn',
          disabled: retrying,
          onClick: async () => {
            setRetrying(true)
            try { await onReconnect(host.alias) } finally { setRetrying(false) }
          },
          children: retrying ? t('connections.retrying') : t('connections.retry'),
        }),
        jsx('button', {
          key: 'browse',
          className: 'sshwsp-btn sshwsp-btn-primary',
          onClick: () => onBrowse(host.alias),
          children: t('hosts.browse'),
        }),
        editable && jsx('button', {
          key: 'edit',
          className: 'sshwsp-btn',
          onClick: () => onEdit(host),
          children: t('hosts.edit'),
        }),
        editable && jsx('button', {
          key: 'delete',
          className: 'sshwsp-btn sshwsp-btn-danger',
          onClick: () => setConfirming('delete'),
          children: t('hosts.delete'),
        }),
        // Keys are recorded per alias for store and ~/.ssh/config hosts alike.
        jsx('button', {
          key: 'forget',
          className: 'sshwsp-btn',
          onClick: () => setConfirming('forget'),
          children: t('hosts.forgetKey'),
        }),
      ]

  // A native checkbox styled as a switch, outside the action row: actions
  // act now, this records the stored intent for the next start. Ticking
  // does not dial and unticking does not drop the live connection.
  const autoConnectBadge = jsxs('label', {
    key: 'autoConnect',
    className: 'sshwsp-check sshwsp-host-autoconnect',
    title: t(on ? 'hosts.autoConnectOn' : 'hosts.autoConnectOff'),
    children: [
      jsx('input', {
        type: 'checkbox',
        checked: on,
        disabled: intentBusy,
        onChange: async (event) => {
          const next = event.target.checked
          setIntentBusy(true)
          try { await onSetIntent(host.alias, next) } finally { setIntentBusy(false) }
        },
      }),
      jsx('span', { className: 'sshwsp-check-text', children: t('hosts.autoConnect') }),
    ],
  })

  // Retry countdown uses the server's clock (`now`), not the browser's, so
  // sleep/skew cannot make the two drift.
  const now = Date.now()
  const retry = conn?.retry
  const retrySeconds = retry !== undefined && retry.nextAt > 0 && retry.phase === 'waiting'
    ? Math.max(0, Math.round((retry.nextAt - now) / 1000))
    : undefined
  // `starting`: boot-dial/queued acquire with no socket yet (saying "not
  // connected" would read as "never tried"). A fatal failure arms no retry
  // row, so `conn.failure` is the only way to show "connection failed".
  const starting = conn?.connecting === true && !live && retry === undefined
  // A key the user has not confirmed yet is a prompt on the card, not a
  // connection failure: show "awaiting trust" instead of the refusal text.
  const awaitingTrust = !live && conn?.hostKeyUnpinned === true
  const failed = !live && !starting && !awaitingTrust && (typeof conn?.failure === 'string' && conn.failure !== '')
  // Long failure text no longer sits inline on the card: it is toasted on
  // arrival and opened in the panel's detail dialog from this label.
  const failureDetail = awaitingTrust
    ? undefined
    : (failed && typeof conn?.failure === 'string' && conn.failure !== '' ? conn.failure : undefined) ??
      (retry !== undefined && typeof retry.lastError === 'string' && retry.lastError !== '' ? retry.lastError : undefined)
  const stateLabel = starting
    ? t('connections.connecting')
    : awaitingTrust
      ? t('connections.awaitingTrust')
      : failed
        ? t('connections.failed')
        : retry === undefined
          ? (conn === undefined ? undefined : t(`connections.${conn.state}`))
          : retry.phase === 'gave-up'
            ? t('connections.gaveUp')
            : retry.phase === 'connecting'
              ? t('connections.reconnectingNow', { n: retry.attempts })
              : t('connections.reconnecting', { n: retry.attempts, s: retrySeconds ?? 0 })
  const dotClass = starting
    ? 'sshwsp-dot sshwsp-dot-warn'
    : awaitingTrust
      ? 'sshwsp-dot sshwsp-dot-warn'
      : failed
        ? 'sshwsp-dot sshwsp-dot-err'
        : retry !== undefined
          ? 'sshwsp-dot sshwsp-dot-warn'
          : conn === undefined
            ? ''
            : `sshwsp-dot ${live ? 'sshwsp-dot-ok' : 'sshwsp-dot-err'}`

  const powered = host.enabled !== false
  return jsxs('div', {
    className: powered ? 'sshwsp-card sshwsp-host' : 'sshwsp-card sshwsp-host sshwsp-host-off',
    children: [
    // The power switch leads the card: it gates runtime use even for
    // ~/.ssh/config hosts (disabled aliases are stored separately). Keeps
    // switch semantics (`role`, `aria-checked`); the 28px square styling
    // matches the sidebar's masked power marker (see client.styles.js).
    jsx('button', {
      type: 'button',
      role: 'switch',
      'aria-checked': powered,
      'aria-label': t('hosts.power', { alias: host.alias }),
      'data-sshwsp-power-source': host.source,
      title: host.source === 'store'
        ? t(powered ? 'hosts.powerOn' : 'hosts.powerOff')
        : t(powered ? 'hosts.powerOnConfig' : 'hosts.powerOffConfig'),
      className: powered ? 'sshwsp-powerbtn sshwsp-powerbtn-on' : 'sshwsp-powerbtn',
      disabled: powerBusy === true,
      onClick: () => onTogglePower(host),
      children: jsxs('svg', {
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        'aria-hidden': 'true',
        children: [
          jsx('path', { d: 'M8 2.4v5.4' }),
          jsx('path', { d: 'M12.4 4.7a5.8 5.8 0 1 1-8.8 0' }),
        ],
      }),
    }),
    jsxs('div', { className: 'sshwsp-host-info', children: [
      jsxs('div', { className: 'sshwsp-host-alias', children: [
        // The alias line has a fixed right padding for the actions; a long
        // alias is clipped by the card, so the tooltip carries the full value.
        jsx('span', { title: host.alias, children: host.alias }),
        (conn !== undefined || retry !== undefined) && jsxs('span', { className: 'sshwsp-conn', children: [
          jsx('span', { className: dotClass }),
          // Colour comes from the stylesheet class, not inline `--dsw-*`
          // tokens: the presentation contract keeps tokens in the CSS.
          awaitingTrust
            ? jsx('button', {
                type: 'button',
                className: 'sshwsp-conn-state sshwsp-conn-state-idle sshwsp-linktext',
                onClick: () => onShowTrust?.(host.alias),
                children: stateLabel,
              })
            : failureDetail !== undefined
              ? jsx('button', {
                  key: 'failureDetail',
                  type: 'button',
                  className: 'sshwsp-conn-state sshwsp-conn-state-bad sshwsp-linktext',
                  title: t('connections.failureDetailHint'),
                  onClick: () => onShowFailure?.(host.alias, failureDetail),
                  children: stateLabel,
                })
              : jsx('span', {
                  className: starting
                    ? 'sshwsp-conn-state sshwsp-conn-state-idle'
                    : retry !== undefined || !live
                      ? 'sshwsp-conn-state sshwsp-conn-state-bad'
                      : 'sshwsp-conn-state sshwsp-conn-state-good',
                  children: stateLabel,
                }),
          conn?.inFlight > 0 && jsx('span', { className: 'sshwsp-conn-busy', children: t('connections.inFlight', { n: conn.inFlight }) }),
        ]}),
      ]}),
      jsxs('div', { className: 'sshwsp-host-addr sshwsp-host-card-addr', children: [
        jsx('span', { children: `${host.user}@${host.host}:${host.port}` }),
        // Straight from the listing's describeChain string; no credentials and no
        // second connection path, just the route the engine will take. Shown as a
        // pill right after the address so the route and endpoint read together.
        typeof host.jumpDescription === 'string' && host.jumpDescription !== '' && jsx('span', {
          className: 'sshwsp-host-jump',
          children: t('hosts.jumpChain', { route: host.jumpDescription.replace(/^via /u, '') }),
        }),
      ] }),
      testUnpinned == null && testState?.status === 'failed' && typeof testState.error === 'string' && testState.error !== '' &&
        jsx('div', { className: 'sshwsp-error', children: testState.error }),
      testMismatch != null && jsx(HostKeyMismatchCard, {
        mismatch: testMismatch,
        t,
        busy: mismatchBusy === true,
        error: mismatchError,
        onConfirm: () => onMismatchConfirm?.(host.alias),
      }),
      testUnpinned != null && jsx(HostKeyFirstTrustCard, {
        alias: testUnpinned.alias ?? host.alias,
        unpinned: testUnpinned,
        t,
        busy: mismatchBusy === true,
        error: mismatchError,
        onConfirm: () => onUnpinnedConfirm?.(host.alias, testUnpinned),
      }),
      host.description && jsx('div', { className: 'sshwsp-host-desc', children: host.description }),
      // Why this store record has no edit/delete: the same alias also has a
      // Host block in ~/.ssh/config, and shadowing it would affect every
      // other ssh client.
      host.configAlias === true && jsx('div', { className: 'sshwsp-host-desc', children: t('hosts.configShadow') }),
      // Show tags because search matches on them; otherwise a tag-driven
      // result seems unexplained on the card.
      Array.isArray(host.tags) && host.tags.length > 0 && jsx('div', {
        className: 'sshwsp-host-tags',
        // Tags wrap instead of stretching the card, and the tooltip still
        // carries the whole value when a label is hard to read at card width.
        children: host.tags.map(tag => jsx('span', { key: tag, className: 'sshwsp-host-tag', title: tag, children: tag })),
      }),
      // Readiness first: a missing key is the only line here that can stop a
      // connection, unlike auth/source context.
      jsxs('div', { className: 'sshwsp-host-meta', children: [
        jsx('span', {
          className: host.keyReady ? 'sshwsp-status sshwsp-status-ok' : 'sshwsp-status sshwsp-status-warn',
          children: host.keyReady ? t('hosts.keyReady') : t('hosts.keyMissing'),
        }),
        jsx('span', { children: '·' }),
        jsx('span', { children: t(`hosts.auth.${host.auth}`) }),
        jsx('span', { children: '·' }),
        jsx('span', { children: t(`hosts.source.${host.source === 'store' ? 'store' : 'sshConfig'}`) }),
      ]}),
      deleteError && jsx('div', { className: 'sshwsp-error', children: deleteError }),
    ]}),
    jsxs('div', {
      className: 'sshwsp-host-auto-row',
      children: [
        // Last-used marker sits right before the auto-connect switch and still
        // explains the recent-first card order.
        typeof host.lastUsedAt === 'number' && jsx('div', {
          className: 'sshwsp-host-lastused',
          children: `${t('hosts.lastUsed')} · ${relativeTimeText(t, host.lastUsedAt)}`,
        }),
        autoConnectBadge,
      ],
    }),
    jsx('div', { className: 'sshwsp-host-actions', children: actions }),
    confirming !== null && jsx('div', { className: 'sshwsp-host-confirm', children:
      jsx('span', { children: confirming === 'delete' ? t('hosts.deleteDesc') : t('hosts.forgetKeyDesc') }),
    }),
  ]})
}
