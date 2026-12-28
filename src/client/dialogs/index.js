
import * as React from 'react'
import { createPortal } from 'react-dom'
import { jsx, jsxs, Fragment } from 'react/jsx-runtime'
import {
  API,
  CloseIcon,
  FolderIcon,
  FileIcon,
  pickerShowsFiles,
  sortPickerEntries,
  capabilityNotes,
  backdropDismiss,
  modalLayer,
  useDialogA11y,
  PATH_PREVIEW_DEBOUNCE_MS,
  draftDirectoryTarget,
  narrowDirectoryEntries,
  childDirectoryPath,
  directoryPath,
  directoryDraft,
  usePathDraftPreview,
  fetchJson,
  HostKeyMismatchCard,
  HostKeyFirstTrustCard,
  forgetHostKeyFor,
  trustHostKeyFor,
  BROWSE_LIST_LIMIT,
} from '@shiqyka/dsh-ssh-workspace'

/** @chunk client.dialogs.js */
const CHUNK = Object.freeze({
  name: 'client.dialogs.js',
  borrows: Object.freeze([
    'API',
    'CloseIcon',
    'FolderIcon',
    'FileIcon',
    'pickerShowsFiles',
    'sortPickerEntries',
    'capabilityNotes',
    'backdropDismiss',
    'modalLayer',
    'useDialogA11y',
    'PATH_PREVIEW_DEBOUNCE_MS',
    'draftDirectoryTarget',
    'narrowDirectoryEntries',
    'childDirectoryPath',
    'directoryPath',
    'directoryDraft',
    'usePathDraftPreview',
    'fetchJson',
    'HostKeyMismatchCard',
    'HostKeyFirstTrustCard',
    'forgetHostKeyFor',
    'trustHostKeyFor',
    'BROWSE_LIST_LIMIT',
  ]),
})



// Everything these three dialogs lean on outside themselves comes from the
// main bundle, which is reachable by package id (proven in
// tests/client/client-chunk-smoke.mjs): the HTTP table, three icons, the dialog
// contract, and the directory picker's pure helpers. They are destructured
// ONCE here rather than threaded through props — a dialog that needed twelve
// props to render a button would be a worse component, and every call site
// would have to remember them.
//
// The helpers stay in the main bundle on purpose: the panel's own path
// preview and the Add-workspace flow call them DURING render, and a function
// that is only reachable through a chunk cannot be called before it arrives.

// =========================================================================
// Host editor dialog (create / edit a store entry)
// =========================================================================
function HostEditor ({ host, aliases, t, onClose, onSaved }) {
  const editing = host !== null
  const [alias, setAlias] = React.useState(editing ? host.alias : '')
  const [hostName, setHostName] = React.useState(editing ? host.host : '')
  const [port, setPort] = React.useState(editing ? String(host.port ?? 22) : '22')
  const [user, setUser] = React.useState(editing ? host.user : '')
  const [authKind, setAuthKind] = React.useState(editing ? host.auth : 'key')
  const [keyPath, setKeyPath] = React.useState(editing && host.auth === 'key' ? (host.keyPath ?? '') : '')
  const [passphrase, setPassphrase] = React.useState('')
  const [password, setPassword] = React.useState('')
  const [agentPath, setAgentPath] = React.useState(editing && host.auth === 'agent' ? (host.agentPath ?? '') : '')
  const [description, setDescription] = React.useState(editing && host.description ? host.description : '')
  // The host's preferred starting directory for a new remote workspace; empty
  // means "start from the login directory".
  const [defaultDir, setDefaultDir] = React.useState(editing && typeof host.defaultDir === 'string' ? host.defaultDir : '')
  // Ordered jump hops; blank rows are dropped only when building the payload,
  // so a half-typed row does not jump around while the user is editing it.
  const [jumpHops, setJumpHops] = React.useState(() => editing
    ? (Array.isArray(host.proxyJump)
        ? host.proxyJump.filter(item => typeof item === 'string')
        : typeof host.proxyJump === 'string'
          ? host.proxyJump.split(',').map(item => item.trim()).filter(item => item !== '')
          : [])
    : [])
  // The picker only selects a path: saving the editor is the one write, and
  // the picker never mounts a workspace.
  const [browsingDir, setBrowsingDir] = React.useState(false)
  // Tags live in the store and drive the panel's own filtering, but had no
  // UI: a user could only get them by editing dsh-ssh.json by hand. Kept as
  // the raw comma string the field shows, so typing "prod, db" does not
  // collapse into "prod,db" between keystrokes while the user is still
  // typing the space.
  const [tags, setTags] = React.useState(editing ? (host.tags ?? []).join(', ') : '')
  const [agentForward, setAgentForward] = React.useState(editing && host.agentForward === true)
  const [compress, setCompress] = React.useState(editing && host.compress === true)
  // Collapsed by default, except when a saved non-default setting inside it
  // would otherwise be hidden from the user on open.
  const [advancedOpen, setAdvancedOpen] = React.useState(editing && (defaultDir !== '' || jumpHops.length > 0 || host.agentForward === true || host.compress === true))
  // Inline test outcome shown at the left of the footer (never a toast): `for`
  // is the payload snapshot it measured, so an edit invalidates it visually.
  const [testLine, setTestLine] = React.useState(null)
  const [browsingKey, setBrowsingKey] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState(null)
  // The probe: `null` until the user tests, then the answer plus the form it
  // was measured against. Keeping that signature is what stops a green
  // "reachable" from surviving an edit to the address that produced it.
  const [testing, setTesting] = React.useState(false)
  const [probe, setProbe] = React.useState(null)
  // A refused host key is recoverable: the structured comparison lives on
  // the probe/save failure; only an explicit confirmation forgets the key.
  const [testKeyBusy, setTestKeyBusy] = React.useState(false)
  const [testKeyError, setTestKeyError] = React.useState(null)
  const [saveMismatch, setSaveMismatch] = React.useState(null)
  const [saveUnpinned, setSaveUnpinned] = React.useState(null)
  const [saveKeyBusy, setSaveKeyBusy] = React.useState(false)
  const [saveKeyError, setSaveKeyError] = React.useState(null)
  // Inline on purpose: this component is lifted by tests with a fixed stub
  // set, so plain paths must not read module-level helpers.
  const mismatchFrom = (failure) => (failure?.code === 'hostKeyMismatch' && failure?.mismatch != null ? failure.mismatch : null)
  const unpinnedFrom = (failure) => (failure?.code === 'hostKeyUnpinned' && failure?.unpinned != null ? failure.unpinned : null)

  // Secrets are never sent back to the browser, so an untouched field is
  // empty on edit — blank means "keep the stored one".
  const keepPassword = editing && host.auth === 'password'
  const keepPassphrase = editing && host.auth === 'key'

  // One payload for both verbs. Saving and testing must describe the SAME
  // host, and two hand-built bodies is how a probe ends up green about a
  // field the save route never receives.
  const buildPayload = () => ({
    originalAlias: editing ? host.alias : undefined,
    alias: alias.trim(),
    host: hostName.trim(),
    port: Number.parseInt(port, 10),
    user: user.trim(),
    auth: { kind: authKind, keyPath: keyPath.trim(), passphrase, password, agentPath: agentPath.trim() },
    description: description.trim(),
    defaultDir: defaultDir.trim(),
    // Split on ASCII or full-width commas, trim, drop blanks, de-duplicate and cap at 7 —
    // the same normalization the store applies, done here so the saved entity
    // and the reopened editor agree without a round trip.
    tags: [...new Set(tags.split(/[,，]/u).map(tag => tag.trim()).filter(tag => tag !== ''))].slice(0, 7),
    proxyJump: jumpHops.map(hop => hop.trim()).filter(hop => hop !== ''),
    agentForward,
    compress,
  })

  // What the form must say before either verb may run. Returns the message
  // rather than setting it, so the caller decides whether the complaint
  // belongs under the form or is simply a refused probe.
  const validate = () => {
    if (!/^\d+$/u.test(port.trim())) return t('editor.badPort')
    const portNumber = Number.parseInt(port, 10)
    if (portNumber < 1 || portNumber > 65535) return t('editor.badPort')
    for (const [value, key] of [[alias, 'editor.alias'], [hostName, 'editor.host'], [user, 'editor.user']]) {
      if (value.trim() === '') return t('editor.required', { field: t(key) })
    }
    if (authKind === 'key' && keyPath.trim() === '') return t('editor.required', { field: t('editor.keyPath') })
    if (authKind === 'password' && password === '' && !keepPassword) return t('editor.required', { field: t('editor.password') })
    if (defaultDir.trim() !== '' && !defaultDir.trim().startsWith('/')) return t('editor.badDefaultDir')
    return null
  }

  // Test the host as typed, without saving it. The old panel could only
  // test a host that already existed, so "is this address right?" was a
  // question you answered by saving a possibly-wrong host first.
  const test = async () => {
    const problem = validate()
    if (problem !== null) {
      setError(null)
      setProbe(null)
      setTestLine({ kind: 'err', text: problem, for: JSON.stringify(buildPayload()) })
      return
    }
    const payload = buildPayload()
    const forKey = JSON.stringify(payload)
    setTesting(true)
    setError(null)
    setProbe(null)
    setTestLine(null)
    setTestKeyError(null)
    try {
      const result = await fetchJson(API.test, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ form: payload }),
      })
      if (result.ok) {
        setTestLine({ kind: 'ok', text: t('editor.testOk', { ms: result.durationMs ?? 0 }), for: forKey })
      } else {
        const mismatch = mismatchFrom(result)
        // A recorded-key mismatch also gets the recovery card in the form; the
        // outcome itself always lands in the footer's left status line.
        setProbe(mismatch == null ? null : { ok: false, error: '', for: forKey, mismatch })
        setTestLine({ kind: 'err', text: t('editor.testFail', { error: result.error ?? t('editor.testFail') }), for: forKey })
      }
    } catch (err) {
      const mismatch = mismatchFrom(err)
      setProbe(mismatch == null ? null : { ok: false, error: '', for: forKey, mismatch })
      setTestLine({ kind: 'err', text: t('editor.testFail', { error: err.message }), for: forKey })
    } finally {
      setTesting(false)
    }
  }
  // Shown only while the form still says what was tested.
  const probeLive = probe !== null && probe.for === JSON.stringify(buildPayload())
  const testLineLive = testLine !== null && testLine.for === JSON.stringify(buildPayload())
  const busy = saving || testing

  const input = (value, onChange, options = {}) => jsx('input', {
    className: 'sshwsp-input',
    value,
    spellCheck: false,
    onChange: (event) => onChange(event.target.value),
    ...options,
  })

  // Wide row: label on the left, control on the right. Field hints live inside
  // inputs as placeholders rather than extra lines underneath. Multi-input
  // and radiogroup rows pass labelFor: false so no single label wraps them.
  const row = (label, control, options = {}) => {
    const labelNode = jsxs('span', { className: 'sshwsp-host-row-label', children: [
      options.required === true && jsx('span', { className: 'sshwsp-req-mark', 'aria-hidden': true, children: '*' }),
      label,
    ]})
    const body = jsxs('div', { className: 'sshwsp-host-row-body', children: [
      control,
    ]})
    return options.labelFor === false
      ? jsxs('div', { className: 'sshwsp-host-row', children: [labelNode, body] })
      : jsxs('label', { className: 'sshwsp-host-row', children: [labelNode, body] })
  }

  const switchRow = (label, hint, checked, onChange) => jsxs('label', { className: 'sshwsp-field sshwsp-check sshwsp-host-switch', children: [
    jsxs('span', { className: 'sshwsp-host-switch-title', children: [
      label,
      hint != null && jsxs('span', { className: 'sshwsp-tipwrap sshwsp-tip-up', children: [
        jsx('span', {
          className: 'sshwsp-tipmark',
          tabIndex: 0,
          'aria-label': label,
          onClick: (event) => { event.preventDefault(); event.stopPropagation() },
          children: '?',
        }),
        jsx('span', { className: 'sshwsp-tip', role: 'tooltip', children: hint }),
      ] }),
    ]}),
    jsx('input', {
      type: 'checkbox',
      className: 'sshwsp-switch',
      checked,
      onChange: (event) => onChange(event.target.checked),
    }),
  ]})

  // The form only edits tokens; the server parses and checks the final chain.
  // The preview mirrors describeChain's arrow order so a reorder is visible
  // before saving.
  const jumpPreview = jumpHops.map(hop => hop.trim()).filter(hop => hop !== '').join(' → ')
  const aliasOptions = (Array.isArray(aliases) ? aliases : [])
    .filter(item => typeof item === 'string' && item !== '' && item !== alias.trim())
  const moveHop = (from, to) => setJumpHops((prev) => {
    const next = prev.slice()
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    return next
  })
  const jumpArrow = (up) => jsxs('svg', {
    width: 14,
    height: 14,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    children: jsx('path', { d: up ? 'M12 19V5m-6 6 6-6 6 6' : 'M12 5v14m6-6-6 6-6-6' }),
  })
  const jumpRow = (hop, index) => jsxs('div', { className: 'sshwsp-host-jump-row', key: index, children: [
    jsx('select', {
      className: 'sshwsp-input sshwsp-host-jump-select',
      value: aliasOptions.includes(hop) ? hop : '',
      'aria-label': t('editor.jumpAlias'),
      onChange: (event) => setJumpHops(prev => prev.map((item, i) => i === index ? event.target.value : item)),
      children: [
        jsx('option', { value: '', children: t('editor.jumpCustom') }),
        ...aliasOptions.map(option => jsx('option', { key: option, value: option, children: option })),
      ],
    }),
    input(hop, (value) => setJumpHops(prev => prev.map((item, i) => i === index ? value : item)), {
      placeholder: t('editor.jumpHint'),
      'aria-label': t('editor.jumpHop'),
    }),
    jsx('button', {
      type: 'button',
      className: 'sshwsp-btn sshwsp-host-jump-btn',
      disabled: index === 0,
      title: t('editor.jumpUp'),
      'aria-label': t('editor.jumpUp'),
      'data-hop-action': 'up',
      'data-hop-index': index,
      onClick: () => moveHop(index, index - 1),
      children: jumpArrow(true),
    }),
    jsx('button', {
      type: 'button',
      className: 'sshwsp-btn sshwsp-host-jump-btn',
      disabled: index === jumpHops.length - 1,
      title: t('editor.jumpDown'),
      'aria-label': t('editor.jumpDown'),
      'data-hop-action': 'down',
      'data-hop-index': index,
      onClick: () => moveHop(index, index + 1),
      children: jumpArrow(false),
    }),
    jsx('button', {
      type: 'button',
      className: 'sshwsp-btn sshwsp-host-jump-btn',
      title: t('editor.jumpRemove'),
      'aria-label': t('editor.jumpRemove'),
      'data-hop-action': 'remove',
      'data-hop-index': index,
      onClick: () => setJumpHops(prev => prev.filter((_, i) => i !== index)),
      children: React.createElement(CloseIcon, { size: 14 }),
    }),
  ]})

  const submit = async () => {
    const problem = validate()
    if (problem !== null) { setError(problem); return }
    setSaving(true)
    setError(null)
    setSaveMismatch(null)
    setSaveUnpinned(null)
    setSaveKeyError(null)
    try {
      const result = await fetchJson(API.hostSave, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(buildPayload()),
      })
      if (!result.ok) {
        // First-connection refusal is answered by the trust card, not a red line.
        setError(unpinnedFrom(result) == null ? (result.error ?? t('editor.saveFail')) : null)
        setSaveMismatch(mismatchFrom(result))
        setSaveUnpinned(unpinnedFrom(result))
        return
      }
      onSaved?.()
    } catch (err) {
      setError(unpinnedFrom(err) == null ? err.message : null)
      setSaveMismatch(mismatchFrom(err))
      setSaveUnpinned(unpinnedFrom(err))
    } finally {
      setSaving(false)
    }
  }

  /**
   * After the user confirms the new key is legitimate, forget the recorded
   * one and replay the failed verb (test or save). A failed forget stays
   * visible on the card instead of silently dropping the retry.
   */
  const recoverKey = async (kind) => {
    const setBusy = kind === 'test' ? setTestKeyBusy : setSaveKeyBusy
    const setFailure = kind === 'test' ? setTestKeyError : setSaveKeyError
    const current = kind === 'test' ? (probe?.mismatch ?? null) : saveMismatch
    const forgetAlias = typeof current?.alias === 'string' && current.alias !== '' ? current.alias : alias.trim()
    setBusy(true)
    setFailure(null)
    try {
      await forgetHostKeyFor(forgetAlias)
      if (kind === 'test') {
        setProbe(null)
        await test()
      } else {
        setSaveMismatch(null)
        await submit()
      }
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  /**
   * After the user confirms the fingerprint of a first connection, pin the
   * key they saw and replay the failed save. A failed trust stays visible on
   * the card instead of silently dropping the retry.
   */
  const recoverFirstTrust = async () => {
    const trustAlias = typeof saveUnpinned?.alias === 'string' && saveUnpinned.alias !== '' ? saveUnpinned.alias : alias.trim()
    setSaveKeyBusy(true)
    setSaveKeyError(null)
    try {
      await trustHostKeyFor(trustAlias, saveUnpinned?.presented)
      setSaveUnpinned(null)
      await submit()
    } catch (err) {
      setSaveKeyError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaveKeyBusy(false)
    }
  }

  // A save in flight must finish: unmounting here drops the request's only
  // feedback path while it is still writing to the host's store.
  const dismissBackdrop = () => { if (!saving) onClose() }
  // Escape closes the nested directory picker first: both dialogs listen on
  // the document capture path, so the editor must not disappear under it.
  const closeOrPicker = () => {
    if (browsingDir) { setBrowsingDir(false); return }
    if (browsingKey) { setBrowsingKey(false); return }
    onClose()
  }
  const dialog = useDialogA11y({
    onClose: closeOrPicker,
    busy: saving,
    label: editing ? t('editor.title.edit') : t('editor.title.create'),
  })

  return modalLayer(jsxs('div', { className: 'sshwsp-backdrop', ...backdropDismiss(dismissBackdrop), children: [
    jsxs('div', { className: 'sshwsp-dialog sshwsp-host-dialog', ...dialog.props, ref: dialog.bodyRef, tabIndex: -1, onClick: (event) => event.stopPropagation(), children: [
      jsxs('div', { className: 'sshwsp-dlg-head', children: [
        jsx('h2', { id: dialog.titleId, children: editing ? t('editor.title.edit') : t('editor.title.create') }),
        jsx('button', {
          className: 'sshwsp-icon-btn',
          'aria-label': t('dialog.close'),
          disabled: saving,
          onClick: onClose,
          children: React.createElement(CloseIcon, { size: 14 }),
        }),
      ]}),
      jsx('div', { className: 'sshwsp-dialog-body', children: jsx('div', { className: 'sshwsp-dialog-scroll', children: jsxs('div', { className: 'sshwsp-form sshwsp-host-form', children: [
        row(t('editor.alias'), input(alias, setAlias, { placeholder: editing ? t('editor.aliasHintEdit') : t('editor.aliasHint') }), { required: true }),
        row(t('editor.host'), jsxs('div', { className: 'sshwsp-host-addr', children: [
          input(hostName, setHostName, { 'aria-label': t('editor.host') }),
          jsx('span', { className: 'sshwsp-host-addr-sep', children: ':' }),
          jsx('div', { className: 'sshwsp-host-port', children: input(port, setPort, { inputMode: 'numeric', 'aria-label': t('editor.port') }) }),
        ] }), { required: true, labelFor: false }),
        row(t('editor.auth'), jsx('div', {
          className: 'sshwsp-seg sshwsp-host-seg',
          role: 'radiogroup',
          'aria-label': t('editor.auth'),
          children: ['key', 'password', 'agent'].map((kind) => {
            const on = authKind === kind
            return jsx('button', {
              key: kind,
              type: 'button',
              role: 'radio',
              'aria-checked': on,
              className: on ? 'sshwsp-seg-btn sshwsp-seg-btn-on' : 'sshwsp-seg-btn',
              onClick: () => setAuthKind(kind),
              children: t(kind === 'key' ? 'editor.authKind.key' : kind === 'password' ? 'editor.authKind.password' : 'editor.authKind.agent'),
            })
          }),
        }), { labelFor: false }),
        row(t('editor.user'), input(user, setUser), { required: true }),
        authKind === 'key' && row(t('editor.keyPath'), jsxs('div', { className: 'sshwsp-keypath', children: [
          input(keyPath, setKeyPath, { placeholder: t('editor.keyPathHint'), 'aria-label': t('editor.keyPath') }),
          jsx('button', {
            type: 'button',
            className: 'sshwsp-btn sshwsp-key-btn',
            disabled: busy,
            title: t('keyPicker.open'),
            'aria-label': t('keyPicker.open'),
            onClick: () => setBrowsingKey(true),
            children: jsxs('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, children: [
              jsx('circle', { cx: 8, cy: 15, r: 4 }, 'ring'),
              jsx('path', { d: 'M11 12l9-9m-3 3l3 3' }, 'stem'),
            ] }),
          }),
        ] }), { required: true, labelFor: false }),
        authKind === 'key' && row(t('editor.passphrase'), input(passphrase, setPassphrase, { type: 'password', placeholder: keepPassphrase ? t('editor.secretKeep') : t('editor.passphraseHint') })),
        authKind === 'password' && row(t('editor.password'), input(password, setPassword, { type: 'password', ...(keepPassword ? { placeholder: t('editor.secretKeep') } : {}) }), { required: true }),
        authKind === 'agent' && row(t('editor.agentPath'), input(agentPath, setAgentPath, { placeholder: t('editor.agentPathHint') })),
        row(t('editor.description'), jsx('textarea', {
          className: 'sshwsp-input sshwsp-host-note',
          value: description,
          rows: 3,
          maxLength: 70,
          spellCheck: false,
          placeholder: t('editor.descriptionHint'),
          onChange: (event) => setDescription(event.target.value),
        })),
        row(t('editor.tags'), input(tags, setTags, { placeholder: t('editor.tagsHint') })),
        jsxs('div', { className: 'sshwsp-host-adv', children: [
          jsxs('button', {
            type: 'button',
            className: 'sshwsp-host-adv-toggle',
            'aria-expanded': advancedOpen,
            onClick: () => setAdvancedOpen(!advancedOpen),
            children: [
              jsx('span', { className: advancedOpen ? 'sshwsp-host-adv-caret sshwsp-host-adv-caret-on' : 'sshwsp-host-adv-caret', 'aria-hidden': true }),
              t('editor.advanced'),
            ],
          }),
          advancedOpen && jsxs('div', { className: 'sshwsp-host-adv-body', children: [
            row(t('editor.defaultDir'), jsxs('div', { className: 'sshwsp-host-dir', children: [
              input(defaultDir, setDefaultDir, { placeholder: t('editor.defaultDirHint'), 'aria-label': t('editor.defaultDir') }),
              jsx('button', {
                className: 'sshwsp-btn sshwsp-host-browse-btn',
                type: 'button',
                disabled: busy || alias.trim() === '',
                title: alias.trim() === '' ? t('editor.defaultDirNeedAlias') : undefined,
                onClick: () => setBrowsingDir(true),
                children: t('editor.defaultDirBrowse'),
              }),
            ] }), { labelFor: false }),
            row(t('editor.jumpChain'), jsxs('div', { className: 'sshwsp-host-jumps', children: [
              ...jumpHops.map(jumpRow),
              jsx('button', {
                type: 'button',
                className: 'sshwsp-btn sshwsp-host-jump-add',
                onClick: () => setJumpHops(prev => [...prev, '']),
                children: t('editor.jumpAdd'),
              }),
              jumpPreview !== '' && jsx('div', {
                className: 'sshwsp-host-jump-preview',
                children: t('editor.jumpPreview', { route: jumpPreview }),
              }),
              jsx('div', { className: 'sshwsp-host-jump-hint', children: t('editor.jumpAgentNote') }),
            ] }), { labelFor: false }),
            row('', jsxs('div', { className: 'sshwsp-host-switches', children: [
              switchRow(t('editor.agentForward'), t('editor.agentForwardHint'), agentForward, setAgentForward),
              switchRow(t('editor.compress'), t('editor.compressHint'), compress, setCompress),
            ] }), { labelFor: false }),
          ]}),
        ]}),
        error && jsx('div', { className: 'sshwsp-error', children: error }),
        probeLive && probe.mismatch != null && jsx(HostKeyMismatchCard, {
          mismatch: probe.mismatch,
          t,
          busy: testKeyBusy || testing,
          error: testKeyError,
          onConfirm: () => { void recoverKey('test') },
        }),
        saveMismatch != null && jsx(HostKeyMismatchCard, {
          mismatch: saveMismatch,
          t,
          busy: saveKeyBusy || saving,
          error: saveKeyError,
          onConfirm: () => { void recoverKey('save') },
        }),
        saveUnpinned != null && jsx(HostKeyFirstTrustCard, {
          alias: saveUnpinned.alias ?? alias.trim(),
          unpinned: saveUnpinned,
          t,
          busy: saveKeyBusy || saving,
          error: saveKeyError,
          onConfirm: () => { void recoverFirstTrust() },
        }),
      ]}) }) }),
      jsxs('div', { className: 'sshwsp-dialog-footer', children: [
        testLine !== null && jsx('div', {
          className: testLineLive ? `sshwsp-host-test-line sshwsp-host-test-${testLine.kind}` : 'sshwsp-host-test-line sshwsp-host-test-stale',
          role: testLineLive && testLine.kind === 'err' ? 'alert' : 'status',
          children: [
            jsx('span', { className: 'sshwsp-host-test-dot', 'aria-hidden': true }, 'dot'),
            jsx('span', { className: 'sshwsp-host-test-text', children: testLineLive ? testLine.text : t('editor.testDirty') }, 'text'),
          ],
        }),
        jsx('button', { className: 'sshwsp-btn', onClick: onClose, disabled: busy, children: t('editor.cancel') }),
        // Between the two verbs, where the question it answers sits: "is
        // this host right?" is what you ask BEFORE committing the form.
        jsx('button', {
          className: 'sshwsp-btn',
          onClick: test,
          disabled: busy,
          children: testing ? t('editor.testing') : t('editor.test'),
        }),
        jsx('button', { className: 'sshwsp-btn sshwsp-btn-primary', onClick: submit, disabled: busy, children: saving ? t('editor.saving') : t('editor.save') }),
      ]}),
    ]}),
    // A picker, never a mount: choosing a directory only fills the field.
    browsingDir && jsx(DirectoryBrowser, {
      alias: alias.trim(),
      mode: 'pick',
      initialPath: defaultDir.trim() !== '' ? defaultDir.trim() : null,
      onPick: (picked) => { setDefaultDir(picked); setBrowsingDir(false) },
      onClose: () => setBrowsingDir(false),
      t,
    }),
    browsingKey && jsx(LocalKeyBrowser, {
      initialPath: keyPath,
      onPick: (picked) => { setKeyPath(picked); setBrowsingKey(false) },
      onClose: () => setBrowsingKey(false),
      t,
    }),
  ]}))
}

// =========================================================================
// Directory browser dialog
// =========================================================================
function DirectoryBrowser ({ alias, onClose, onMount, ctx, t, mode = 'mount', initialPath = null, onPick }) {
  // null until the first listing resolves — then the SSH login directory.
  const [path, setPath] = React.useState(null)
  // 'pick' hands the chosen directory back to the caller without mounting
  // anything; the default stays the mount picker the panel opens.
  const picking = mode === 'pick'
  // The rows the HOST returned for `path`. What the dialog renders is these
  // narrowed by the fragment being typed (see `narrowDirectoryEntries`):
  // a filter kept in state could disagree with the input for a frame, and
  // that frame is exactly the one the user is looking at.
  const [listing, setListing] = React.useState(null)
  // Set when the server capped the listing. Kept beside the rows rather
  // than derived from them: "500 rows" is not evidence of truncation, and a
  // dialog that guessed would cry wolf on every large-but-complete
  // directory.
  const [truncation, setTruncation] = React.useState(null)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState(null)
  const [mounting, setMounting] = React.useState(false)
  const [mountResult, setMountResult] = React.useState(null)
  // A host-key refusal is a structured comparison, not a message to match:
  // listing and mount each keep their own card so one failure cannot hide
  // or replace the other.
  const [loadMismatch, setLoadMismatch] = React.useState(null)
  const [loadUnpinned, setLoadUnpinned] = React.useState(null)
  const [loadKeyBusy, setLoadKeyBusy] = React.useState(false)
  const [loadKeyError, setLoadKeyError] = React.useState(null)
  const [mountMismatch, setMountMismatch] = React.useState(null)
  const [mountUnpinned, setMountUnpinned] = React.useState(null)
  const [mountKeyBusy, setMountKeyBusy] = React.useState(false)
  const [mountKeyError, setMountKeyError] = React.useState(null)
  const lastLoadRef = React.useRef({ target: null, preview: false })
  const mismatchFrom = (failure) => (failure?.code === 'hostKeyMismatch' && failure?.mismatch != null ? failure.mismatch : null)
  const unpinnedFrom = (failure) => (failure?.code === 'hostKeyUnpinned' && failure?.unpinned != null ? failure.unpinned : null)
  // This dialog only NAVIGATES and MOUNTS. Transfers — upload, single
  // download, batch download — live in the Files panel's row menu and the
  // transfer queue. Offering a second set of them here meant two answers
  // to "how do I get this file?", and the dialog's answer could not show
  // the queue's progress once the modal closed. Keeping one surface also
  // means the listing holds no SELECTION SET: there is no batch verb left
  // to serve.
  //
  // It does hold one picked row, though — the mount target. A single click
  // picks it and a double click still enters, so reading the listing no
  // longer costs a navigation; before this, mounting a subdirectory meant
  // entering it first and mounting the directory you were then in. One
  // path, not a set: this picker has exactly one verb.
  const [picked, setPicked] = React.useState(null)
  const loadSeq = React.useRef(0)

  // A deep directory must be reachable by pasting its absolute path: the
  // server caps one listing, so clicking down level by level cannot always
  // reach it. The draft also follows every navigation, so moving with the
  // list or the up button moves the text — and the list follows the text
  // back (`usePathDraftPreview`).
  const [pathDraft, setPathDraft] = React.useState('')

  /**
   * List one directory.
   *
   * `preview` marks a listing the DRAFT asked for, and the distinction is
   * load-bearing in three places:
   *
   *  - it never rewrites the input, because the text belongs to the user
   *    while they are typing it;
   *  - it keeps the rows already on screen until the answer lands, so a
   *    pause mid-path does not flash an empty list (and a failed preview
   *    leaves the rows that were there, under an error line);
   *  - it publishes `path` only after the host has answered, so "mount this
   *    directory" cannot point at a directory the user is still spelling.
   */
  const loadDir = React.useCallback(async (target, options = {}) => {
    const preview = options.preview === true
    const seq = ++loadSeq.current
    // Any new listing invalidates the pick: the row it named may not even be
    // in the answer, and a mount button pointing at an invisible row is the
    // one failure this state must never produce.
    setPicked(null)
    // Track a NAVIGATION target immediately: the SSH round-trip must never
    // leave the displayed path (or the mount button) pointing at the
    // previous directory.
    if (!preview && typeof target === 'string' && target !== '') {
      const dir = directoryPath(target)
      setPath(dir)
      // Navigation writes the trailing slash: it is what marks the input as
      // "inside this directory", so deleting it filters the parent.
      setPathDraft(directoryDraft(dir))
    }
    lastLoadRef.current = { target, preview }
    setLoading(true)
    setError(null)
    setTruncation(null)
    setLoadMismatch(null)
    setLoadUnpinned(null)
    setLoadKeyError(null)
    if (!preview) setListing(null)
    try {
      const query = typeof target === 'string' && target !== '' ? `&path=${encodeURIComponent(target)}` : ''
      // `dirs=1` keeps a directory row the only row, and it makes the server
      // filter BEFORE it applies the cap, so `total` and `truncated` count
      // the rows this dialog shows. With "show files" on, the request drops
      // it: the same cap then counts directories AND files, ordered with
      // directories first, and the file rows render as context only.
      const listingQuery = pickerShowsFiles() ? '' : '&dirs=1'
      const data = await fetchJson(`${API.ls}?alias=${encodeURIComponent(alias)}${query}&limit=${BROWSE_LIST_LIMIT}${listingQuery}`)
      if (seq !== loadSeq.current) return
      // Directories first, then names: the server only orders by this rule
      // when it truncates, and a file between two directories would read as
      // a row this picker can enter.
      const sorted = sortPickerEntries(data.entries)
      setListing(sorted)
      // The server's own verdict, not a guess from the row count: it knows
      // how many entries the directory actually has, and this dialog must
      // not tell the user "that is everything" when it is not. `shown` is
      // what the server returned, not what the typed fragment narrowed it
      // to: this warning is about the cap, and a filter is not truncation.
      setTruncation(data.truncated === true
        ? { shown: sorted.length, total: typeof data.total === 'number' ? data.total : sorted.length }
        : null)
      const shown = typeof data.path === 'string' && data.path !== '' ? data.path : target
      if (typeof shown === 'string' && shown !== '') {
        const dir = directoryPath(shown)
        setPath(dir)
        if (!preview) setPathDraft(directoryDraft(dir))
      }
    } catch (err) {
      if (seq === loadSeq.current) {
        setError(err.message)
        setLoadMismatch(mismatchFrom(err))
        setLoadUnpinned(unpinnedFrom(err))
      }
    } finally {
      if (seq === loadSeq.current) setLoading(false)
    }
  }, [alias])

  // The draft drives the list: narrowing inside the shown directory costs
  // nothing, and naming another one costs one listing after the pause.
  const fragment = usePathDraftPreview({ draft: pathDraft, currentDir: path, listing, loadDir })
  const entries = narrowDirectoryEntries(listing, fragment)

  // A picker opened from a saved default directory starts there; an empty or
  // absent initial path keeps the login-directory start.
  React.useEffect(() => {
    loadDir(typeof initialPath === 'string' && initialPath !== '' ? initialPath : null)
  }, [loadDir])

  const handleEntry = (entry) => {
    if (entry.type !== 'directory' || path == null) return
    loadDir(childDirectoryPath(path, entry.name))
  }

  // What the mount button acts on: the picked row when there is one, else
  // the directory being listed. Derived, never stored — a stored target
  // would survive a refresh that removed the row it named.
  const target = picked ?? path

  const handleUp = () => {
    if (path == null) return
    // The echoed path can carry the trailing slash the user typed; treating
    // it as a segment would make "up" a no-op on that directory.
    const dir = path.replace(/\/+$/u, '') || '/'
    if (dir === '/') return
    const idx = dir.lastIndexOf('/')
    loadDir(idx <= 0 ? '/' : dir.slice(0, idx))
  }

  const handleMount = async () => {
    setMounting(true)
    setMountResult(null)
    setMountMismatch(null)
    setMountUnpinned(null)
    setMountKeyError(null)
    try {
      const result = await fetchJson(API.mount, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ alias, remotePath: target, register: true }),
      })
      setMountResult(result)
      setMountMismatch(mismatchFrom(result))
      setMountUnpinned(unpinnedFrom(result))
      if (result.ok) onMount?.(result)
    } catch (err) {
      setMountResult({ ok: false, error: err.message })
      setMountMismatch(mismatchFrom(err))
      setMountUnpinned(unpinnedFrom(err))
    } finally {
      setMounting(false)
    }
  }

  /** Hand the picked/listed directory to the caller; no request is made. */
  const handlePick = () => {
    if (target == null) return
    onPick?.(target)
  }

  /**
   * Forget the recorded key after the user's explicit confirmation, then
   * replay the failed listing or mount. A forget failure stays on its card.
   */
  const retryAfterForget = async (kind) => {
    const setBusy = kind === 'load' ? setLoadKeyBusy : setMountKeyBusy
    const setFailure = kind === 'load' ? setLoadKeyError : setMountKeyError
    const current = kind === 'load' ? loadMismatch : mountMismatch
    setBusy(true)
    setFailure(null)
    try {
      const forgetAlias = typeof current?.alias === 'string' && current.alias !== '' ? current.alias : alias
      await forgetHostKeyFor(forgetAlias)
      if (kind === 'load') {
        setLoadMismatch(null)
        const last = lastLoadRef.current
        await loadDir(last.target, { preview: last.preview })
      } else {
        setMountMismatch(null)
        await handleMount()
      }
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  /**
   * Pin the fingerprint the user confirmed on first connect, then replay the
   * failed listing or mount. A trust failure stays on its card.
   */
  const retryAfterTrust = async (kind) => {
    const setBusy = kind === 'load' ? setLoadKeyBusy : setMountKeyBusy
    const setFailure = kind === 'load' ? setLoadKeyError : setMountKeyError
    const current = kind === 'load' ? loadUnpinned : mountUnpinned
    setBusy(true)
    setFailure(null)
    try {
      const trustAlias = typeof current?.alias === 'string' && current.alias !== '' ? current.alias : alias
      await trustHostKeyFor(trustAlias, current?.presented)
      if (kind === 'load') {
        setLoadUnpinned(null)
        const last = lastLoadRef.current
        await loadDir(last.target, { preview: last.preview })
      } else {
        setMountUnpinned(null)
        await handleMount()
      }
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  // This dialog only navigates and mounts, so Escape has nothing to clear
  // first: it closes. Transfers keep running in the queue, which the Files
  // panel continues to report after the modal is gone.
  const dismissBackdrop = () => {
    if (!mounting) onClose()
  }
  const dialog = useDialogA11y({
    onClose: dismissBackdrop,
    busy: mounting,
    label: t('browser.title', { alias }),
  })

  return modalLayer(jsxs('div', { className: 'sshwsp-backdrop', ...backdropDismiss(dismissBackdrop), children: [
    jsxs('div', { className: 'sshwsp-dialog sshwsp-dialog-fill', ...dialog.props, ref: dialog.bodyRef, tabIndex: -1, onClick: (e) => e.stopPropagation(), children: [
      // The close button lives in the head, like every other dialog of this
      // family. The plain title bar left the picker with one exit — the footer
      // button — while the dialog next to it had two.
      jsxs('div', { className: 'sshwsp-dlg-head', children: [
        jsx('h2', { id: dialog.titleId, children: t('browser.title', { alias }) }),
        jsx('button', {
          className: 'sshwsp-icon-btn',
          'aria-label': t('dialog.close'),
          disabled: mounting,
          onClick: onClose,
          children: React.createElement(CloseIcon, { size: 14 }),
        }),
      ]}),
      jsxs('div', { className: 'sshwsp-dialog-body', children: [
        jsxs('div', { className: 'sshwsp-browser', children: [
          jsxs('div', { className: 'sshwsp-browser-header', children: [
            jsx('button', {
              className: 'sshwsp-btn',
              disabled: path == null || path === '/',
              onClick: handleUp,
              children: t('browser.parent'),
            }),
            jsx('input', {
              className: 'sshwsp-browser-path sshwsp-path-input',
              'aria-label': t('browser.path'),
              value: pathDraft,
              placeholder: '/',
              spellCheck: false,
              autoComplete: 'off',
              onChange: (e) => setPathDraft(e.target.value),
              onKeyDown: (e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  const next = pathDraft.trim()
                  // Enter still means "go there". The live preview filters a
                  // parent for a path that does not resolve yet; the explicit
                  // gesture must not become a silent no-op, so it lists the
                  // typed path and lets the error branch answer for a typo.
                  // The slash is irrelevant to "go": `/raid` and `/raid/`
                  // both name the directory once Enter is pressed.
                  if (next.startsWith('/') && directoryPath(next) !== path) loadDir(directoryPath(next))
                  else setPathDraft(directoryDraft(path ?? ''))
                } else if (e.key === 'Escape') setPathDraft(directoryDraft(path ?? ''))
              },
              // No `onBlur` reset. This picker is entered with a DOUBLE click,
              // and the first click of that pair already moves focus out of the
              // input: un-filtering the list there would shift the row under
              // the pointer, so the second click would land on another
              // directory — or on nothing at all.
            }),
          ]}),
          // The teaching line belongs between the toolbar and the rows, not at the
          // right end of a row that is already crowded by a button and a path: it
          // describes the LIST ("click selects, double-click opens"), so it sits on
          // top of the list it describes.
          jsx('div', { className: 'sshwsp-browser-hint', children: [
            t('browser.enterHint'),
            // Only when file rows exist: with the preference off the list holds no
            // files, and a note about file rows would describe something not there.
            pickerShowsFiles() ? t('browser.fileHintNote') : '',
          ]}),
          jsx('div', {
            className: 'sshwsp-browser-list',
            children:
            loading && listing == null
              ? jsx('div', { className: 'sshwsp-empty', children: t('browser.loading') })
              : error && loadUnpinned == null
                ? jsxs('div', { className: 'sshwsp-empty', children: [t('browser.error'), jsx('br', {}), jsx('span', { style: { fontSize: 11 }, children: error })] })
                : entries?.length === 0
                  ? jsx('div', { className: 'sshwsp-empty', children: fragment === '' ? t('browser.empty') : t('browser.noMatch') })
                  : entries?.map((entry) => {
                    // Two kinds of row when "show files" is on. A DIRECTORY is
                    // a control with two gestures: a single click PICKS it as
                    // the mount target, a double click enters it. A FILE is
                    // context and deliberately NOT a control: this dialog
                    // cannot enter, mount, download or preview a file, so a
                    // button would advertise an action it does not have. A
                    // keyboard activation arrives as a click with `detail ===
                    // 0` on the directories only.
                    //
                    // The `return`s are load-bearing: with a block body a bare
                    // element expression is evaluated and discarded, so every
                    // row becomes undefined and the listing renders blank while
                    // `entries` is non-empty.
                    if (entry.type !== 'directory') {
                      return jsx('div', {
                        key: entry.name,
                        className: 'sshwsp-entry sshwsp-entry-file',
                        // No onClick, no aria-current, no tabIndex: a file row
                        // must not be pickable, focusable or announced as a
                        // choice. `title` is the only affordance it gets.
                        title: t('browser.fileHint'),
                        children: [
                          jsx('span', { className: 'sshwsp-entry-icon', children: React.createElement(FileIcon) }),
                          jsx('span', { className: 'sshwsp-entry-name', children: entry.name }),
                        ],
                      })
                    }
                    const full = path == null ? null : childDirectoryPath(path, entry.name)
                    const isPicked = full !== null && full === picked
                    return jsx('button', {
                      key: entry.name,
                      type: 'button',
                      className: isPicked
                        ? 'sshwsp-entry sshwsp-entry-dir sshwsp-entry-picked'
                        : 'sshwsp-entry sshwsp-entry-dir',
                      'aria-current': isPicked ? 'true' : undefined,
                      onClick: (event) => {
                        if (event.detail === 0 && isPicked) { handleEntry(entry); return }
                        setPicked(full)
                      },
                      onDoubleClick: () => handleEntry(entry),
                      children: [
                        jsx('span', { className: 'sshwsp-entry-icon', children: React.createElement(FolderIcon) }),
                        jsx('span', { className: 'sshwsp-entry-name', children: entry.name }),
                      ],
                    })
                  })
          }),
        ]}),
        loadMismatch != null && jsx(HostKeyMismatchCard, {
          mismatch: loadMismatch,
          t,
          busy: loadKeyBusy,
          error: loadKeyError,
          onConfirm: () => { void retryAfterForget('load') },
        }),
        loadUnpinned != null && jsx(HostKeyFirstTrustCard, {
          alias: loadUnpinned.alias ?? alias,
          unpinned: loadUnpinned,
          t,
          busy: loadKeyBusy,
          error: loadKeyError,
          onConfirm: () => { void retryAfterTrust('load') },
        }),
        // The cap is announced where the list is, not in a footer the eye
        // skips: a user who cannot find a directory in this listing must be
        // able to tell "it is not here" from "it is past the cut-off".
        truncation && jsx('div', {
          className: 'sshwsp-status sshwsp-status-warn',
          style: { marginTop: 8, padding: '8px 12px', borderRadius: 6 },
          role: 'status',
          children: t('browser.truncated', { shown: truncation.shown, total: truncation.total }),
        }),
        mountResult && (mountResult.ok || mountUnpinned == null) && jsx('div', {
          className: mountResult.ok
            ? 'sshwsp-status sshwsp-status-ok'
            : 'sshwsp-status sshwsp-status-err',
          style: { marginTop: 12, padding: '8px 12px', borderRadius: 6 },
          children: mountResult.ok
            ? t('browser.mountOk', { path: mountResult.workspacePath })
            : `${t('browser.mountFail')}: ${mountResult.error ?? 'unknown'}`,
        }),
        mountMismatch != null && jsx(HostKeyMismatchCard, {
          mismatch: mountMismatch,
          t,
          busy: mountKeyBusy || mounting,
          error: mountKeyError,
          onConfirm: () => { void retryAfterForget('mount') },
        }),
        mountUnpinned != null && jsx(HostKeyFirstTrustCard, {
          alias: mountUnpinned.alias ?? alias,
          unpinned: mountUnpinned,
          t,
          busy: mountKeyBusy || mounting,
          error: mountKeyError,
          onConfirm: () => { void retryAfterTrust('mount') },
        }),
        // Capability advisories: only a tool the probe proved missing gets a
        // line, so an unprobeable host stays quiet instead of guessing.
        mountResult?.capabilities && jsxs('div', {
          style: { marginTop: 8, fontSize: 11, opacity: 0.8, display: 'flex', flexDirection: 'column', gap: 2 },
          children: capabilityNotes(mountResult.capabilities, t).map((note, index) => jsx('div', { key: index, children: note })),
        }),
        // The target is stated in words, not only in a tooltip and a
        // highlight: picking a row changes what the button does while the
        // path bar keeps showing the directory being listed, and those two
        // disagreeing silently is how the wrong directory gets mounted.
        target != null && jsx('div', { className: 'sshwsp-picked', children: picking ? t('browser.pickedPick', { path: target }) : t('browser.picked', { path: target }) }),
      ]}),
      jsxs('div', { className: 'sshwsp-dialog-footer', children: [
        jsx('button', { className: 'sshwsp-btn', onClick: onClose, children: t('dialog.close') }),
        jsx('button', {
          className: 'sshwsp-btn sshwsp-btn-primary',
          disabled: picking ? target == null : (mounting || target == null || mountResult?.ok === true),
          onClick: picking ? handlePick : handleMount,
          // The tooltip names the directory the click will actually mount —
          // the picked row if there is one, otherwise the listed directory.
          title: target ?? undefined,
          children: picking ? t('browser.pick') : (mounting ? t('browser.mounting') : t('browser.mount')),
        }),
      ]}),
    ]}),
  ]}))
}

// =========================================================================
// Diagnostic report dialog
// =========================================================================
/**
 * The tone of one report line.
 *
 * The report is a plain-text artifact and stays one: copy must paste the
 * same bytes the reader sees, so the tone is presentational only. It is
 * read off the leading word the report already prints, which is why the
 * colour cannot end up describing something the text does not say. A line
 * this does not recognise stays neutral rather than guessing.
 *
 * `bad` is the tone for the lines that name a thing that is BROKEN —
 * a seam that failed to install, a failed operation, a store that could
 * not be read. An unconfirmed first-connection host key is `warn`, the
 * same amber as its finding badge; everything else is information.
 */
/**
 * Local private-key file chooser (keyPath names a file on THIS machine). Lists
 * directories and files through /local-browse; picking returns a full path
 * into the editor's input — saving still happens only when 保存 is clicked.
 */
function LocalKeyBrowser ({ initialPath = '', onPick, onClose, t }) {
  const [dir, setDir] = React.useState('')
  const [draft, setDraft] = React.useState(initialPath)
  const [parent, setParent] = React.useState('')
  const [entries, setEntries] = React.useState([])
  const [selected, setSelected] = React.useState('')
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState(null)
  const requestRef = React.useRef(0)

  const load = async (target) => {
    const requestId = ++requestRef.current
    setLoading(true)
    setError(null)
    try {
      const result = await fetchJson(`${API.localBrowse}?path=${encodeURIComponent(target)}`)
      if (requestId !== requestRef.current) return
      setDir(result.path ?? '')
      setDraft(result.path ?? '')
      setParent(result.parent ?? '')
      setEntries(result.entries ?? [])
      setSelected('')
    } catch (err) {
      if (requestId !== requestRef.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (requestId === requestRef.current) setLoading(false)
    }
  }

  React.useEffect(() => {
    void load(initialPath.trim() !== '' ? initialPath : '~')
    return () => { requestRef.current += 1 }
    // Starting folder only; later loads come from explicit user navigation.
  }, [])

  const dialog = useDialogA11y({ onClose, busy: false, label: t('keyPicker.title') })
  const goParent = () => { if (parent !== '' && parent !== dir) void load(parent) }

  return modalLayer(jsxs('div', { className: 'sshwsp-backdrop', ...backdropDismiss(onClose), children: [
    jsxs('div', { className: 'sshwsp-dialog sshwsp-key-dialog', ...dialog.props, ref: dialog.bodyRef, tabIndex: -1, onClick: (event) => event.stopPropagation(), children: [
      jsxs('div', { className: 'sshwsp-dlg-head', children: [
        jsx('h2', { id: dialog.titleId, children: t('keyPicker.title') }),
        jsx('button', { className: 'sshwsp-icon-btn', 'aria-label': t('dialog.close'), onClick: onClose, children: React.createElement(CloseIcon, { size: 14 }) }),
      ]}),
      jsx('div', { className: 'sshwsp-dialog-body', children: jsxs('div', { className: 'sshwsp-key-body', children: [
        jsxs('div', { className: 'sshwsp-key-bar', children: [
          jsx('button', { type: 'button', className: 'sshwsp-btn', disabled: loading || parent === '' || parent === dir, onClick: goParent, children: t('keyPicker.up') }),
          jsx('input', { className: 'sshwsp-input', value: draft, spellCheck: false, 'aria-label': t('keyPicker.pathLabel'), onChange: (event) => setDraft(event.target.value), onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); void load(draft) } } }),
          jsx('button', { type: 'button', className: 'sshwsp-btn', disabled: loading || draft.trim() === '', onClick: () => { void load(draft) }, children: t('keyPicker.openDir') }),
        ]}),
        jsxs('div', { className: 'sshwsp-key-quick', children: [
          jsx('button', { type: 'button', className: 'sshwsp-btn', disabled: loading, onClick: () => { void load('~/.ssh') }, children: t('keyPicker.sshDir') }),
          jsx('button', { type: 'button', className: 'sshwsp-btn', disabled: loading, onClick: () => { void load('~') }, children: t('keyPicker.home') }),
        ]}),
        error != null && jsx('div', { className: 'sshwsp-error', children: error }),
        jsx('div', { className: 'sshwsp-dialog-scroll sshwsp-key-list', children: loading
          ? jsx('div', { className: 'sshwsp-key-empty', children: t('keyPicker.loading') })
          : entries.length === 0
            ? jsx('div', { className: 'sshwsp-key-empty', children: t('keyPicker.empty') })
            : entries.map((entry) => jsx('button', {
                key: entry.path,
                type: 'button',
                className: selected === entry.path ? 'sshwsp-entry sshwsp-entry-picked' : entry.directory ? 'sshwsp-entry sshwsp-entry-dir' : 'sshwsp-entry',
                'aria-current': selected === entry.path ? 'true' : undefined,
                onClick: () => { if (entry.directory) { void load(entry.path) } else setSelected(entry.path) },
                onDoubleClick: () => { if (!entry.directory) onPick(entry.path) },
                children: [
                  jsx('span', { className: 'sshwsp-entry-icon', children: React.createElement(entry.directory ? FolderIcon : FileIcon) }),
                  jsx('span', { className: 'sshwsp-entry-name', children: entry.name }),
                ],
              })) }),
      ]}) }),
      jsxs('div', { className: 'sshwsp-dialog-footer', children: [
        jsx('span', { className: 'sshwsp-key-picked', title: selected, children: selected !== '' ? selected : t('keyPicker.pickHint') }),
        jsxs('div', { className: 'sshwsp-key-btns', children: [
          jsx('button', { type: 'button', className: 'sshwsp-btn', onClick: onClose, children: t('editor.cancel') }),
          jsx('button', { type: 'button', className: 'sshwsp-btn sshwsp-btn-primary', disabled: selected === '', onClick: () => onPick(selected), children: t('keyPicker.pick') }),
        ]}),
      ]}),
    ]}),
  ]}))
}

function reportLineTone (line) {
  if (/^#{1,6} /u.test(line)) return 'head'
  // An unconfirmed first-connection key is a warning awaiting confirmation,
  // not a broken thing.
  if (/\bNOT PINNED\b/u.test(line)) return 'warn'
  if (/^ERROR\b/u.test(line) || /^verdict: broken\b/u.test(line) || /^store error:|^skipped:/u.test(line)) return 'bad'
  if (/^WARN\b/u.test(line) || /^verdict: needs attention\b/u.test(line)) return 'warn'
  if (/^UNKNOWN\b/u.test(line) || /^NOTE\b/u.test(line) || /^verdict: could not judge\b/u.test(line)) return 'unknown'
  if (/^verdict: ok\b/u.test(line)) return 'ok'
  return ''
}

// =========================================================================
// Host power dialog (confirm a hard switch-off)
// =========================================================================
/**
 * Confirm switching one host hard off.
 *
 * The dialog exists because the action is not reversible by undo: it aborts
 * commands, closes shells, tunnels, watchers and terminals, and drops the
 * connection. So it names what will be interrupted, from the live counts the
 * hosts route just read (not from a cached snapshot), and it says plainly
 * what stays: the sessions stay open, dimmed, until the host is switched
 * back on.
 *
 * Presentational only: the POST is the panel's, so the busy and error states
 * live where every other host action already keeps them.
 */
function HostPowerDialog ({ host, busy, error, onConfirm, onCancel, t }) {
  const dialog = useDialogA11y({ onClose: onCancel, busy, label: t('hosts.powerOffTitle', { alias: host?.alias ?? '' }) })
  const counts = host?.resources ?? {}
  const lines = [
    ['hosts.resources.connections', counts.connections ?? 0, 'hosts.resources.connection'],
    ['hosts.resources.commands', counts.inFlight ?? 0, 'hosts.resources.command'],
    ['hosts.resources.shells', counts.shells ?? 0, 'hosts.resources.shell'],
    ['hosts.resources.forwards', (counts.forwards ?? 0) + (counts.savedForwards ?? 0), 'hosts.resources.forward'],
    ['hosts.resources.reverseForwards', counts.reverseForwards ?? 0, 'hosts.resources.reverseForward'],
    ['hosts.resources.watches', counts.watches ?? 0, 'hosts.resources.watch'],
    ['hosts.resources.terminals', counts.terminals ?? 0, 'hosts.resources.terminal'],
  ].filter(([, n]) => n > 0)
  return modalLayer(jsxs('div', { className: 'sshwsp-backdrop', ...backdropDismiss(busy ? () => {} : onCancel), children: [
    jsxs('div', { className: 'sshwsp-dialog sshwsp-dialog-narrow', ...dialog.props, ref: dialog.bodyRef, tabIndex: -1, onClick: (e) => e.stopPropagation(), children: [
      jsxs('div', { className: 'sshwsp-dlg-head', children: [
        jsx('h2', { id: dialog.titleId, children: t('hosts.powerOffTitle', { alias: host?.alias ?? '' }) }),
        jsx('button', {
          className: 'sshwsp-icon-btn',
          'aria-label': t('dialog.close'),
          disabled: busy,
          onClick: onCancel,
          children: React.createElement(CloseIcon, { size: 14 }),
        }),
      ]}),
      // The body is PROSE, so it carries the inset itself: the shell's body is a
      // scrollport with padding 0, which is right when a list owns its own insets
      // (the directory browser) and wrong here, where the paragraph IS the content
      // and sat flush against the frame's border.
      jsxs('div', { className: 'sshwsp-dialog-body sshwsp-dialog-body-pad', children: [
        jsx('p', { className: 'sshwsp-power-lead', children: t('hosts.powerOffLead') }),
        lines.length === 0
          // A sentence, not the empty-state box: nothing is wrong here, there is
          // simply nothing to interrupt, and a dashed placeholder would read as a
          // broken panel inside a confirm dialog.
          ? jsx('p', { className: 'sshwsp-power-idle', children: t('hosts.powerOffIdle') })
          : jsx('ul', { className: 'sshwsp-power-list', children: lines.map(([key, n, one]) => jsx('li', {
              key,
              children: t(n === 1 ? one : key, { n }),
            })) }),
        jsx('p', { className: 'sshwsp-warnnote', children: t('hosts.powerOffWarn') }),
        jsx('p', { className: 'sshwsp-power-stays', children: t('hosts.powerOffStays') }),
        error !== undefined && error !== null && jsx('div', { className: 'sshwsp-status sshwsp-status-err', children: error }),
      ]}),
      jsxs('div', { className: 'sshwsp-dialog-footer', children: [
        jsx('button', { className: 'sshwsp-btn', disabled: busy, onClick: onCancel, children: t('hosts.powerOffCancel') }),
        jsx('button', {
          className: 'sshwsp-btn sshwsp-btn-danger',
          disabled: busy,
          onClick: onConfirm,
          children: busy ? t('hosts.powerOffBusy') : t('hosts.powerOffConfirm'),
        }),
      ]}),
    ]}),
  ]}))
}

/**
 * Modal confirmation for a first-contact host key: opened from the panel's
 * 「待确认指纹」 link on a host card or port-forward row. Confirming records
 * exactly the key type and fingerprint shown, then lets the panel refresh.
 */
function HostKeyTrustDialog ({ alias, unpinned, t, onClose, onConfirmed }) {
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState(null)
  const dialog = useDialogA11y({ onClose: busy ? () => {} : onClose, busy, label: t('hostkey.trustDialogTitle') })
  const presented = unpinned?.presented ?? {}
  const confirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await trustHostKeyFor(alias, unpinned?.presented)
      onConfirmed?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  return modalLayer(jsxs('div', { className: 'sshwsp-backdrop', ...backdropDismiss(busy ? () => {} : onClose), children: [
    jsxs('div', { className: 'sshwsp-dialog sshwsp-dialog-narrow', ...dialog.props, ref: dialog.bodyRef, tabIndex: -1, onClick: (event) => event.stopPropagation(), children: [
      jsxs('div', { className: 'sshwsp-dlg-head', children: [
        jsx('h2', { id: dialog.titleId, children: t('hostkey.trustDialogTitle') }),
        jsx('button', {
          className: 'sshwsp-icon-btn',
          'aria-label': t('dialog.close'),
          disabled: busy,
          onClick: onClose,
          children: React.createElement(CloseIcon, { size: 14 }),
        }),
      ]}),
      jsxs('div', { className: 'sshwsp-dialog-body sshwsp-dialog-body-pad', children: [
        jsx('p', { className: 'sshwsp-power-lead', children: t('hostkey.firstTrustAlias', { alias: alias ?? unpinned?.alias ?? '' }) }),
        jsx('p', { className: 'sshwsp-power-lead', children: t('hostkey.presented', { keyType: presented.keyType ?? '', fingerprint: presented.fingerprint ?? '' }) }),
        jsx('p', { className: 'sshwsp-entry-meta', children: t('hostkey.trustDialogHint') }),
        jsx('p', { className: 'sshwsp-warnnote', children: t('hostkey.trustDialogWarn') }),
        error != null && error !== '' && jsx('div', { className: 'sshwsp-status sshwsp-status-err', children: String(error) }),
      ]}),
      jsxs('div', { className: 'sshwsp-dialog-footer', children: [
        jsx('button', { className: 'sshwsp-btn', disabled: busy, onClick: onClose, children: t('remote.cancel') }),
        jsx('button', {
          className: 'sshwsp-btn sshwsp-btn-primary',
          disabled: busy,
          onClick: () => { void confirm() },
          children: busy ? t('hostkey.trustDialogBusy') : t('hostkey.trustDialogConfirm'),
        }),
      ]}),
    ]}),
  ]}))
}

/** The server's finding.state is the only severity source; legacy rows fall back to warn. */
function findingSeverity (finding) {
  const state = finding?.state
  return state === 'error' || state === 'warn' || state === 'unknown' ? state : 'warn'
}

/** Pure ordering/counting for the issue list: ERROR → WARN → UNKNOWN. */
function orderDiagnosisFindings (findings, filter) {
  const rankOf = (item) => {
    const severity = findingSeverity(item)
    return severity === 'error' ? 0 : severity === 'warn' ? 1 : 2
  }
  const sorted = (Array.isArray(findings) ? [...findings] : []).sort((a, b) => rankOf(a) - rankOf(b))
  const errorCount = sorted.filter(item => findingSeverity(item) === 'error').length
  const warnCount = sorted.filter(item => findingSeverity(item) === 'warn').length
  const unknownCount = sorted.filter(item => findingSeverity(item) === 'unknown').length
  const active = filter === 'error' || filter === 'warn' || filter === 'unknown' ? filter : 'all'
  const visible = active === 'all' ? sorted : sorted.filter(item => findingSeverity(item) === active)
  return { sorted, errorCount, warnCount, unknownCount, visible }
}

function DiagnosisTabsBar ({ activeTab, total, onTabChange, t }) {
  return jsxs('div', { className: 'sshwsp-diag-tabs', role: 'tablist', children: [
    jsx('button', {
      type: 'button', role: 'tab', 'aria-selected': activeTab === 'list',
      className: 'sshwsp-diag-tab' + (activeTab === 'list' ? ' sshwsp-diag-tab-on' : ''),
      onClick: () => onTabChange('list'), children: t('diagnosis.tabList', { n: total }),
    }),
    jsx('button', {
      type: 'button', role: 'tab', 'aria-selected': activeTab === 'text',
      className: 'sshwsp-diag-tab' + (activeTab === 'text' ? ' sshwsp-diag-tab-on' : ''),
      onClick: () => onTabChange('text'), children: t('diagnosis.tabText'),
    }),
  ] })
}

function DiagnosisFilterBar ({ filter, total, errorCount, warnCount, unknownCount, onFilter, t }) {
  return jsx('div', { className: 'sshwsp-diag-filterbar', children: jsxs('div', {
    className: 'sshwsp-seg', role: 'radiogroup', 'aria-label': t('diagnosis.filterLabel'),
    children: [
      jsx('button', { type: 'button', role: 'radio', 'aria-checked': filter === 'all', className: filter === 'all' ? 'sshwsp-seg-btn sshwsp-seg-btn-on' : 'sshwsp-seg-btn', onClick: () => onFilter('all'), children: t('diagnosis.filterAll', { n: total }) }),
      jsx('button', { type: 'button', role: 'radio', 'aria-checked': filter === 'error', className: filter === 'error' ? 'sshwsp-seg-btn sshwsp-seg-btn-on' : 'sshwsp-seg-btn', onClick: () => onFilter('error'), children: t('diagnosis.filterError', { n: errorCount }) }),
      jsx('button', { type: 'button', role: 'radio', 'aria-checked': filter === 'warn', className: filter === 'warn' ? 'sshwsp-seg-btn sshwsp-seg-btn-on' : 'sshwsp-seg-btn', onClick: () => onFilter('warn'), children: t('diagnosis.filterWarn', { n: warnCount }) }),
      jsx('button', { type: 'button', role: 'radio', 'aria-checked': filter === 'unknown', className: filter === 'unknown' ? 'sshwsp-seg-btn sshwsp-seg-btn-on' : 'sshwsp-seg-btn', onClick: () => onFilter('unknown'), children: t('diagnosis.filterUnknown', { n: unknownCount }) }),
    ],
  }) })
}

function DiagnosisIssueRow ({ finding, level, titleOf, onConfirmKey, t }) {
  const statusClass = level === 'error' ? 'sshwsp-status-err' : level === 'warn' ? 'sshwsp-status-warn' : 'sshwsp-status-off'
  const badge = level === 'error' ? t('diagnosis.errorBadge') : level === 'warn' ? t('diagnosis.warnBadge') : t('diagnosis.unknownBadge')
  return jsxs('div', { className: `sshwsp-diag-issue sshwsp-diag-issue-${level}`, children: [
    jsxs('div', { className: 'sshwsp-diag-issue-head', children: [
      jsx('span', { className: `sshwsp-status ${statusClass}`, children: badge }),
      jsx('span', { className: 'sshwsp-diag-issue-title', children: titleOf(finding) }),
      jsx('span', { className: 'sshwsp-diag-issue-alias', children: typeof finding.alias === 'string' && finding.alias !== '' ? finding.alias : t('diagnosis.globalScope') }),
      finding.id === 'host-key' && typeof finding.alias === 'string' && jsx('button', {
        type: 'button',
        className: 'sshwsp-btn sshwsp-btn-primary sshwsp-diag-confirm',
        onClick: () => onConfirmKey(finding.alias),
        children: t('diagnosis.confirmKey'),
      }),
    ] }),
    jsx('div', { className: 'sshwsp-diag-issue-detail', title: finding.detail, children: finding.detail }),
  ] })
}

function DiagnosisNotesBlock ({ notes, t }) {
  const list = Array.isArray(notes) ? notes : []
  return (notes ?? []).length > 0 && jsxs('details', { className: 'sshwsp-diagnosis-notes', children: [
    jsx('summary', { children: t('diagnosis.notes', { n: list.length }) }),
    ...list.slice(0, 12).map(note => jsxs('div', {
      key: `${note.id}:${note.alias ?? ''}:${note.detail}`,
      className: 'sshwsp-diagnosis-row',
      children: [
        note.alias !== undefined && jsx('span', { className: 'sshwsp-entry-meta', children: note.alias }),
        jsx('span', { className: 'sshwsp-diagnosis-detail', children: note.detail }),
      ],
    })),
  ] })
}

function ReportTextPane ({ text, loading, error, onReload, t }) {
  const lines = String(text ?? '').split('\n')
  if (text === null || text === undefined) {
    return jsxs('div', { className: 'sshwsp-diag-report-status', children: [
      jsx('div', { className: 'sshwsp-entry-meta', children: loading ? t('diagnosis.reportLoading') : t('support.fail') }),
      !loading && error && jsx('button', { type: 'button', className: 'sshwsp-btn', onClick: onReload, children: t('remote.retry') }),
    ] })
  }
  return jsx('div', {
    className: 'sshwsp-report-body',
    role: 'document',
    'aria-label': t('support.title'),
    children: lines.map((line, index) => {
      const tone = reportLineTone(line)
      return jsx('div', {
        key: index,
        className: tone === '' ? 'sshwsp-report-line' : `sshwsp-report-line sshwsp-report-line-${tone}`,
        children: line === '' ? '\u00a0' : line,
      })
    }),
  })
}

/**
 * Tabbed diagnostic window: `问题列表` (structured findings with severity filter
 * and the host-key confirm action) and `报告全文` (the selectable report lines).
 * Both tabs share one footer copy action. Text is NOT selected on open; only a
 * failed clipboard write selects the rendered body so Ctrl/Cmd+C still works.
 */
function ReportDialog ({ text, onClose, onCopy, t, findings = [], notes = [], tab = 'text', onTabChange, onConfirmKey, onReload, titleOf, loading = false, error = false }) {
  const dialog = useDialogA11y({ onClose, label: t('diagnosis.detailTitle') })
  const bodyRef = React.useRef(null)
  const [filter, setFilter] = React.useState('all')
  const activeTab = tab === 'list' ? 'list' : 'text'
  const { errorCount, warnCount, unknownCount, visible } = orderDiagnosisFindings(findings, filter)
  const items = Array.isArray(findings) ? findings : []
  const handleCopy = async () => {
    if ((await onCopy()) === true) return
    const body = bodyRef.current
    if (body === null || typeof window.getSelection !== 'function') return
    const range = document.createRange()
    range.selectNodeContents(body)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
  }
  return modalLayer(jsxs('div', { className: 'sshwsp-backdrop', ...backdropDismiss(onClose), children: [
    jsxs('div', { className: 'sshwsp-dialog sshwsp-diag-dialog', ...dialog.props, ref: dialog.bodyRef, tabIndex: -1, onClick: (e) => e.stopPropagation(), children: [
      jsxs('div', { className: 'sshwsp-dlg-head', children: [
        jsx('h2', { id: dialog.titleId, children: t('diagnosis.detailTitle') }),
        jsx('button', { className: 'sshwsp-icon-btn', 'aria-label': t('dialog.close'), onClick: onClose, children: React.createElement(CloseIcon, { size: 14 }) }),
      ] }),
      jsx(DiagnosisTabsBar, { activeTab, total: items.length, onTabChange, t }),
      jsxs('div', { className: 'sshwsp-dialog-body', ref: bodyRef, children: [
        activeTab === 'list'
          ? jsxs(Fragment, { children: [
              jsx(DiagnosisFilterBar, { filter, total: items.length, errorCount, warnCount, unknownCount, onFilter: setFilter, t }),
              jsxs('div', { className: 'sshwsp-dialog-scroll sshwsp-diag-scroll', children: [
                visible.length === 0 && jsx('div', { className: 'sshwsp-diag-empty', children: t('diagnosis.filterEmpty') }),
                ...visible.map(finding => jsx(DiagnosisIssueRow, {
                  key: `${finding.id}:${finding.alias ?? ''}:${finding.detail}`,
                  finding, level: findingSeverity(finding), titleOf: (item) => titleOf(item, t), onConfirmKey, t,
                })),
                jsx(DiagnosisNotesBlock, { notes, t }),
              ] }),
            ] })
          : jsx(ReportTextPane, { text, loading, error, onReload, t }),
      ] }),
      jsxs('div', { className: 'sshwsp-dialog-footer sshwsp-diag-footer', children: [
        jsx('span', { className: 'sshwsp-diag-foothint', children: t('diagnosis.footerHint') }),
        jsxs('div', { className: 'sshwsp-diag-footbtns', children: [
          jsx('button', { className: 'sshwsp-btn', onClick: onClose, children: t('dialog.close') }),
          jsx('button', { className: 'sshwsp-btn sshwsp-btn-primary', disabled: text === null || text === undefined, onClick: handleCopy, children: t('support.copy') }),
        ] }),
      ] }),
    ] }),
  ] }))
}

function ConnectionFailureDialog ({ alias, detail, onClose, onCopy, t }) {
  const dialog = useDialogA11y({ onClose, label: t('connections.failureDetailTitle') })
  return modalLayer(jsxs('div', { className: 'sshwsp-backdrop', ...backdropDismiss(onClose), children: [
    jsxs('div', { className: 'sshwsp-dialog sshwsp-dialog-narrow', ...dialog.props, ref: dialog.bodyRef, tabIndex: -1, onClick: (e) => e.stopPropagation(), children: [
      jsxs('div', { className: 'sshwsp-dlg-head', children: [
        jsx('h2', { id: dialog.titleId, children: t('connections.failureDetailTitle') }),
        jsx('button', { className: 'sshwsp-icon-btn', 'aria-label': t('dialog.close'), onClick: onClose, children: React.createElement(CloseIcon, { size: 14 }) }),
      ] }),
      jsxs('div', { className: 'sshwsp-dialog-body sshwsp-dialog-body-pad', children: [
        jsx('p', { className: 'sshwsp-entry-meta', children: alias }),
        jsx('pre', { className: 'sshwsp-failure-detail-text', children: detail }),
      ] }),
      jsxs('div', { className: 'sshwsp-dialog-footer', children: [
        jsx('button', { className: 'sshwsp-btn', onClick: onClose, children: t('dialog.close') }),
        jsx('button', { className: 'sshwsp-btn sshwsp-btn-primary', onClick: () => { void onCopy() }, children: t('connections.copyFailure') }),
      ] }),
    ] }),
  ] }))
}

export {
  CHUNK,
  ConnectionFailureDialog,
  HostEditor,
  DirectoryBrowser,
  ReportDialog,
  HostPowerDialog,
  HostKeyTrustDialog,
}
