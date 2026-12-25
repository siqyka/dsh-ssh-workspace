/**
 * The port-forward area: the new-forward form and every saved row.
 *
 * It used to be the largest block of the settings tab in `client.panel.js`
 * (~170 lines) — the panel is a dashboard nobody has opened for forwarding
 * alone, and the tab is drawn on every render once it is there. The panel keeps
 * what it OWNS: the alias and port drafts, the busy flags, the probe result,
 * the toast, and the handlers, because those call the status poll. This chunk
 * is the form, the rows and their buttons, fetched the first time the settings
 * tab renders.
 *
 * `CappedList` arrives as a prop rather than as a borrow: the hosts and mounts
 * lists use the same primitive, it lives in the panel, and a chunk cannot call
 * into another chunk that may not have been fetched. Passing the component keeps
 * one implementation of the cap.
 */

import { jsx, jsxs, Fragment } from 'react/jsx-runtime'

/** @chunk client.forwards.js */
const CHUNK = Object.freeze({
  name: 'client.forwards.js',
  borrows: Object.freeze([]),
})


/** The local URL a forward is reachable at. */
function forwardUrlOf (forward) {
  // A tunnel bound to a wildcard address is advertised as `localhost`: the
  // link is for the person at this machine, and `0.0.0.0` is not an address
  // a browser can open in a sane way.
  const host = forward.localHost === '0.0.0.0' || forward.localHost === '::' ? 'localhost' : forward.localHost
  return `http://${host}:${forward.localPort}`
}

/**
 * The port-forward area, driven entirely by props.
 *
 * `status` is the whole `/status` reply for the one list this area reads off it
 * (`forwardRows`); the panel keeps one copy and hands it to every section. The
 * edit draft and the per-row auto-start handler also come from the panel, so
 * this chunk stays a pure render of props.
 *
 * @param {object} props - see the call site in `client.panel.js`.
 * @returns {Array<*>} the section's elements, in order.
 */
function ForwardsSection (props) {
  const {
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
    forwardEdit,
    forwardEditError,
    setForwardAlias,
    setForwardRemotePort,
    setForwardLocalPort,
    setPortCheck,
    setForwardDeleteId,
    startForwardEdit,
    cancelForwardEdit,
    changeForwardEdit,
    handleForwardUpdate,
    handleForwardAutoStart,
    handleForward,
    checkForwardPort,
    handleForwardToggle,
    handleForwardRemember,
    handleForwardDelete,
    handleUnforward,
    onShowTrust,
    CappedList,
  } = props

  // A forward whose host is waiting for first-connection trust is not a
  // failure: the panel's trust card asks for confirmation, the row states why.
  const unpinnedAliases = new Set((status.unpinnedHostKeys ?? [])
    .map(row => row?.alias)
    .filter(alias => typeof alias === 'string'))

  return [
    // ---- Port forwards
    // Auto-start is per row now: each saved row carries its own switch, so the
    // header only names the section.
    jsx('div', { className: 'sshwsp-section-head', children: jsx('h3', { children: t('forwards.title') }) }),
    jsxs('div', { className: 'sshwsp-forward-new', children: [
      jsx('select', {
        className: 'sshwsp-select',
        value: forwardAlias,
        disabled: forwardBusy || enabledHosts.length === 0,
        onChange: (event) => setForwardAlias(event.target.value),
        children: [
          jsx('option', { value: '', children: t('remote.host') }),
          ...enabledHosts.map((host) => jsx('option', { key: host.alias, value: host.alias, children: host.alias })),
        ],
      }),
      hosts.length > 0 && enabledHosts.length === 0 && jsx('div', { className: 'sshwsp-empty-detail', children: t('forwards.allHostsOff') }),
      jsx('input', {
        className: 'sshwsp-input sshwsp-input-port',
        type: 'number',
        min: 1,
        max: 65535,
        // The box is deliberately narrow, so the placeholder is also the
        // only label: title keeps the full meaning reachable when the
        // text clips.
        placeholder: t('forwards.remotePort'),
        title: t('forwards.remotePort'),
        value: forwardRemotePort,
        disabled: forwardBusy,
        onChange: (event) => { setForwardRemotePort(event.target.value); setPortCheck(null) },
        onKeyDown: (event) => { if (event.key === 'Enter') handleForward() },
      }),
      jsx('input', {
        className: 'sshwsp-input sshwsp-input-port',
        type: 'number',
        min: 1,
        max: 65535,
        placeholder: t('forwards.localPlaceholder'),
        title: `${t('forwards.localPort')} — ${t('forwards.localPlaceholder')}`,
        value: forwardLocalPort,
        disabled: forwardBusy,
        onChange: (event) => { setForwardLocalPort(event.target.value); setPortCheck(null) },
        onBlur: checkForwardPort,
        onKeyDown: (event) => { if (event.key === 'Enter') handleForward() },
      }),
      jsx('button', {
        className: 'sshwsp-btn sshwsp-btn-primary',
        disabled: forwardBusy || forwardAlias === '' || forwardRemotePort.trim() === '',
        onClick: handleForward,
        children: forwardBusy ? t('forwards.saving') : t('forwards.save'),
      }),
    ]}),
    // The probe is advisory: it names the reason early, but the save path
    // probes again and the real bind stays the authority.
    portCheck !== null && jsx('div', {
      className: `sshwsp-porthint ${portCheck.state === 'busy' ? 'sshwsp-porthint-busy' : portCheck.state === 'free' ? 'sshwsp-porthint-free' : ''}`,
      children: portCheck.state === 'checking'
        ? t('forwards.checking')
        : portCheck.state === 'free'
          ? t('forwards.portFree')
          : portCheck.code === 'EADDRINUSE' ? t('forwards.portBusy') : t('forwards.portReserved'),
    }),
    (status.forwardRows ?? []).length === 0
      ? jsx('div', { className: 'sshwsp-empty', children: t('forwards.none') })
      : jsx(CappedList, { className: 'sshwsp-forwards', children: (status.forwardRows ?? []).map((forward) => {
          const busy = forwardRowBusy === forward.id
          const live = forward.live === true
          const awaiting = !live && unpinnedAliases.has(forward.alias)
          const editing = forwardEdit !== null && forwardEdit !== undefined && forwardEdit.id === forward.id
          const url = forwardUrlOf(forward)
          // The state chip reports the runtime fact; the stored intent only
          // decides whether a tunnel comes back on startup.
          const stateChip = awaiting
            ? jsx('button', {
                type: 'button',
                className: 'sshwsp-status sshwsp-status-warn sshwsp-linktext',
                onClick: () => onShowTrust?.(forward.alias),
                children: t('connections.awaitingTrust'),
              })
            : jsx('span', {
                className: `sshwsp-status ${live ? 'sshwsp-status-ok' : 'sshwsp-status-warn'}`,
                children: live ? t('forwards.enabled') : t('forwards.disabled'),
              })
          if (editing) {
            return jsxs('div', {
              key: forward.id,
              className: `sshwsp-mount sshwsp-forward-row sshwsp-forward-editing${live ? '' : ' sshwsp-forward-off'}`,
              children: [
                jsxs('div', { className: 'sshwsp-forward-new sshwsp-forward-edit', children: [
                  // The alias identifies the host this row travels through and is
                  // not editable here: changing it would be a different mapping.
                  jsx('span', { className: 'sshwsp-mount-path', children: forward.alias }),
                  jsx('input', {
                    className: 'sshwsp-input',
                    placeholder: t('forwards.remoteHost'),
                    title: t('forwards.remoteHost'),
                    value: forwardEdit.remoteHost,
                    disabled: busy,
                    onChange: (event) => changeForwardEdit({ remoteHost: event.target.value }),
                    onKeyDown: (event) => { if (event.key === 'Enter') handleForwardUpdate() },
                  }),
                  jsx('input', {
                    className: 'sshwsp-input sshwsp-input-port',
                    type: 'number',
                    min: 1,
                    max: 65535,
                    placeholder: t('forwards.remotePort'),
                    title: t('forwards.remotePort'),
                    value: forwardEdit.remotePort,
                    disabled: busy,
                    onChange: (event) => changeForwardEdit({ remotePort: event.target.value }),
                    onKeyDown: (event) => { if (event.key === 'Enter') handleForwardUpdate() },
                  }),
                  jsx('input', {
                    className: 'sshwsp-input',
                    placeholder: t('forwards.localHost'),
                    title: t('forwards.localHost'),
                    value: forwardEdit.localHost,
                    disabled: busy,
                    onChange: (event) => changeForwardEdit({ localHost: event.target.value }),
                    onKeyDown: (event) => { if (event.key === 'Enter') handleForwardUpdate() },
                  }),
                  jsx('input', {
                    className: 'sshwsp-input sshwsp-input-port',
                    type: 'number',
                    min: 1,
                    max: 65535,
                    placeholder: t('forwards.localPort'),
                    title: t('forwards.localPort'),
                    value: forwardEdit.localPort,
                    disabled: busy,
                    onChange: (event) => changeForwardEdit({ localPort: event.target.value }),
                    onKeyDown: (event) => { if (event.key === 'Enter') handleForwardUpdate() },
                  }),
                  jsx('label', {
                    className: 'sshwsp-check',
                    title: t('forwards.autoStartHint'),
                    children: [
                      jsx('input', {
                        type: 'checkbox',
                        className: 'sshwsp-switch',
                        checked: forwardEdit.autoStart === true,
                        disabled: busy,
                        onChange: (event) => changeForwardEdit({ autoStart: event.target.checked }),
                      }),
                      jsxs('span', { className: 'sshwsp-check-text', children: [
                        jsx('span', { className: 'sshwsp-field-label', children: t('forwards.autoStartRow') }),
                      ]}),
                    ],
                  }),
                  jsx('button', {
                    className: 'sshwsp-btn sshwsp-btn-primary',
                    disabled: busy,
                    onClick: handleForwardUpdate,
                    children: busy ? t('forwards.saving') : t('forwards.editSave'),
                  }),
                  jsx('button', {
                    className: 'sshwsp-btn',
                    disabled: busy,
                    onClick: cancelForwardEdit,
                    children: t('editor.cancel'),
                  }),
                ]}),
                stateChip,
                typeof forwardEditError === 'string' && forwardEditError !== '' && jsx('div', {
                  className: 'sshwsp-error sshwsp-forward-error',
                  children: forwardEditError,
                }),
              ],
            })
          }
          return jsxs('div', {
            key: forward.id,
            className: `sshwsp-mount sshwsp-forward-row${live ? '' : ' sshwsp-forward-off'}`,
            children: [
              jsx('span', {
                className: 'sshwsp-mount-path',
                children: `${forward.localHost}:${forward.localPort} → ${forward.alias}:${forward.remoteHost}:${forward.remotePort}`,
              }),
              stateChip,
              live && forward.connections > 0 && jsx('span', { className: 'sshwsp-entry-meta', children: t('forwards.connections', { n: forward.connections }) }),
              !live && !awaiting && typeof forward.error === 'string' && forward.error !== '' && jsx('span', {
                className: 'sshwsp-error sshwsp-forward-error',
                title: forward.error,
                children: forward.error.includes('connection') ? t('forwards.lost') : forward.error,
              }),
              live && jsx('a', {
                className: 'sshwsp-btn',
                href: url,
                target: '_blank',
                rel: 'noreferrer',
                children: t('forwards.open'),
              }),
              forward.persisted === true && jsx('label', {
                className: 'sshwsp-check sshwsp-forward-autostart',
                title: t('forwards.autoStartHint'),
                children: [
                  jsx('input', {
                    type: 'checkbox',
                    className: 'sshwsp-switch',
                    'aria-label': t('forwards.autoStart'),
                    checked: forward.autoStart === true,
                    disabled: busy,
                    onChange: (event) => handleForwardAutoStart(forward, event.target.checked),
                  }),
                  jsxs('span', { className: 'sshwsp-check-text', children: [
                    jsx('span', { className: 'sshwsp-field-label', children: t('forwards.autoStartRow') }),
                  ]}),
                ],
              }),
              forward.persisted === true
                ? jsx('button', {
                    className: 'sshwsp-btn',
                    disabled: busy,
                    // Label follows the runtime fact, so a dead tunnel never
                    // shows "turn off".
                    onClick: () => handleForwardToggle(forward),
                    children: busy ? t('forwards.busy') : live ? t('forwards.disable') : t('forwards.enable'),
                  })
                : jsxs(Fragment, { children: [
                    // A transient tunnel (opened by the agent tool) can be
                    // closed here too, but it has no stored row to toggle:
                    // it can only be closed or kept.
                    jsx('button', {
                      className: 'sshwsp-btn sshwsp-btn-danger',
                      disabled: busy,
                      onClick: () => handleUnforward(forward.id),
                      children: t('forwards.close'),
                    }),
                    jsx('button', {
                      className: 'sshwsp-btn',
                      disabled: busy,
                      title: t('forwards.rememberHint'),
                      onClick: () => handleForwardRemember(forward.id),
                      children: busy ? t('forwards.busy') : t('forwards.remember'),
                    }),
                  ]}),
              forward.persisted === true && jsx('button', {
                className: 'sshwsp-btn',
                disabled: busy,
                onClick: () => startForwardEdit(forward),
                children: t('forwards.edit'),
              }),
              forward.persisted === true && forwardDeleteId === forward.id
                ? jsxs(Fragment, { children: [
                    jsx('button', {
                      className: 'sshwsp-btn sshwsp-btn-danger',
                      disabled: busy,
                      onClick: () => handleForwardDelete(forward.id),
                      children: t('forwards.deleteConfirm'),
                    }),
                    jsx('button', {
                      className: 'sshwsp-btn',
                      disabled: busy,
                      onClick: () => setForwardDeleteId(null),
                      children: t('editor.cancel'),
                    }),
                  ]})
                : forward.persisted === true && jsx('button', {
                    className: 'sshwsp-btn sshwsp-btn-danger',
                    disabled: busy,
                    onClick: () => setForwardDeleteId(forward.id),
                    children: t('forwards.delete'),
                  }),
            ],
          })
        })}),
  ]
}

export {
  CHUNK,
  ForwardsSection,
}
