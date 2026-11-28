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

window.__ModuleLoader__.load({
  id: '@shiqyka/dsh-ssh-workspace',
  chunk: 'client.forwards.js',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    /** @chunk client.forwards.js */
    const CHUNK = Object.freeze({
      name: 'client.forwards.js',
      borrows: Object.freeze([]),
    })

    Object.defineProperty(exports, 'CHUNK', { value: CHUNK })
    const { jsx, jsxs, Fragment } = require('react/jsx-runtime')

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
     * `status` is the whole `/status` reply for the two things this area reads
     * off it (`forwardRows` and `forwardSettings.autoStart`); the panel keeps
     * one copy and hands it to every section.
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
        CappedList,
      } = props

      return [
        // ---- Port forwards
        // The autostart switch lives in the head, next to the title, the way the
        // prototype has it: it is a property OF forwarding, not a step after the
        // form, and as its own row it read like a third field of the form.
        jsxs('div', { className: 'sshwsp-section-head', children: [
          jsx('h3', { children: t('forwards.title') }),
          jsx('label', {
            className: 'sshwsp-check sshwsp-forward-autostart',
            // The explanation is a hover tooltip rather than a permanent line:
            // it only matters the first time, and leaving it inline pushed the
            // saved-mapping list down on every render.
            title: t('forwards.autoStartHint'),
            children: [
              jsx('input', {
                type: 'checkbox',
                className: 'sshwsp-switch',
                checked: status.forwardSettings?.autoStart === true,
                onChange: (event) => handleAutoStart(event.target.checked),
              }),
              jsxs('span', { className: 'sshwsp-check-text', children: [
                jsx('span', { className: 'sshwsp-field-label', children: t('forwards.autoStart') }),
              ]}),
            ],
          }),
        ]}),
        jsxs('div', { className: 'sshwsp-forward-new', children: [
          jsx('select', {
            className: 'sshwsp-input sshwsp-select',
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
              const url = forwardUrlOf(forward)
              return jsxs('div', {
                key: forward.id,
                className: `sshwsp-mount sshwsp-forward-row${live ? '' : ' sshwsp-forward-off'}`,
                children: [
                  jsx('span', {
                    className: 'sshwsp-mount-path',
                    children: `${forward.localHost}:${forward.localPort} → ${forward.alias}:${forward.remoteHost}:${forward.remotePort}`,
                  }),
                  // The state chip reports the runtime fact; the stored intent
                  // only decides whether a tunnel comes back on startup.
                  jsx('span', {
                    className: `sshwsp-status ${live ? 'sshwsp-status-ok' : 'sshwsp-status-warn'}`,
                    children: live ? t('forwards.enabled') : t('forwards.disabled'),
                  }),
                  live && forward.connections > 0 && jsx('span', { className: 'sshwsp-entry-meta', children: t('forwards.connections', { n: forward.connections }) }),
                  !live && typeof forward.error === 'string' && forward.error !== '' && jsx('span', {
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
                  // A saved row that is not live but whose intent is on means
                  // the tunnel went away by itself — clarify that it will come
                  // back only when auto-start is on and the plugin restarts.
                  forward.persisted === true && !live && forward.enabled === true && jsx('span', {
                    className: 'sshwsp-entry-meta',
                    children: status.forwardSettings?.autoStart === true ? t('forwards.autoStart') : '',
                  }),
                ],
              })
            })}),
      ]
    }

    exports.ForwardsSection = ForwardsSection
    return module.exports
  },
})
