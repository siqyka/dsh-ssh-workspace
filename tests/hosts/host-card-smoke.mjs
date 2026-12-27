/**
 * The host card may only offer "断开" on a connection that exists.
 *
 * ## The bug this suite exists for
 *
 * The disconnect button was guarded by `conn && …` — "the panel knows of a
 * connection record". That record also exists for a `broken` socket (which the
 * card next to it labels "已断开") and for the retry row the panel synthesises
 * from the reconnector's state. The card therefore offered to disconnect a host
 * it had just reported as disconnected, on the same row, in the same frame.
 *
 * ## Why the whole component, rendered
 *
 * The guard lives inside an array of conditionals spread across 60 lines;
 * pinning it with a grep would stay green if the array were reordered so that
 * the "断开" branch rendered under another condition. So this suite lifts the
 * SHIPPED `HostCard` (brace-matched), binds `React.useState` to inert cells,
 * and inspects the returned element tree for buttons keyed `disconnect` /
 * `retry`. The states under test are exactly the ones the status route can
 * produce: connected, connected-with-in-flight, broken, reconnecting, and "no
 * record at all".
 *
 * Run: node tests/hosts/host-card-smoke.mjs
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { endOfBlock } from '../support/toast-dom.mjs'
import { clientPartSource, clientSource } from '../support/client-source.mjs'
import { compile, findAll, textOf } from '../support/render.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '../..')
const source = clientSource(pluginRoot)

let passed = 0
const failures = []
function check (name, condition, detail) {
  if (condition) {
    passed += 1
    console.log(`  PASS  ${name}`)
  } else {
    failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== host card smoke ===\n')

// ---- lift the shipped component ---------------------------------------------

const CARD_MARKER = 'function HostCard ({ host, t, conn'
const cardAt = source.indexOf(CARD_MARKER)
if (cardAt < 0) throw new Error('client.js no longer defines HostCard')
const signatureEnd = source.indexOf(') {', cardAt)
if (signatureEnd < 0) throw new Error('HostCard no longer takes a destructured props object')
const bodyEnd = endOfBlock(source, signatureEnd + 2)
const cardSource = source.slice(cardAt, bodyEnd)
if (!cardSource.startsWith('function HostCard') || !cardSource.endsWith('}')) {
  throw new Error('the HostCard slice is not a complete function')
}

/**
 * Render one card with inert hooks and recording element stubs.
 *
 * @param {object} conn - what the panel's conn map holds for this alias.
 * @param {object} [overrides] - host / props overrides.
 * @returns {object} the element tree the card returned.
 */
function renderCard (conn, overrides = {}) {
  const host = {
    alias: 'alpha',
    user: 'deploy',
    host: 'example.test',
    port: 2222,
    auth: 'key',
    keyReady: true,
    source: 'store',
    description: '',
    tags: [],
    ...overrides.host,
  }
  const jsx = (type, props) => ({ type, props })
  const jsxs = jsx
  const hookCells = overrides.hookCells ?? []
  let hookIndex = 0
  const React = {
    // Hook state lives in `hookCells` across renders of one card so tests can
    // fire onClick handlers and re-render to observe the resulting tree.
    useState: (initial) => {
      const index = hookIndex++
      if (!(index in hookCells)) hookCells[index] = initial
      return [hookCells[index], (next) => {
        hookCells[index] = typeof next === 'function' ? next(hookCells[index]) : next
      }]
    },
    createElement: (type, props) => ({ type, props }),
  }
  const t = (key) => key
  const translate = overrides.t ?? t
  const relativeTimeText = () => 'now'
  // eslint-disable-next-line no-new-func
  const factory = new Function('React', 'jsx', 'jsxs', 't', 'relativeTimeText',
    `${cardSource}; return HostCard`)
  const HostCard = factory(React, jsx, jsxs, translate, relativeTimeText)
  return HostCard({
    host,
    t: translate,
    conn,
    onTest: () => {},
    onBrowse: () => {},
    onEdit: () => {},
    onDelete: () => {},
    onForgetKey: () => {},
    onDisconnect: () => {},
    onReconnect: () => {},
    onSetIntent: () => {},
    ...overrides.handlers,
    testState: undefined,
    deleteError: '',
    deleting: false,
  })
}

/** Yield every element in the tree, depth first. */
function * elementsOf (node) {
  if (node === null || node === undefined || node === false) return
  if (Array.isArray(node)) {
    for (const item of node) yield * elementsOf(item)
    return
  }
  if (typeof node !== 'object' || node.type === undefined) return
  yield node
  yield * elementsOf(node.props?.children)
}

/** The card's action buttons, keyed as the code keys them. */
function actionsOf (tree) {
  return [...elementsOf(tree)].filter(node => node.type === 'button')
}
function actionKeyed (tree, key) {
  return actionsOf(tree).find(node => node.props.key === key)
}

/** The text of the first span whose child is that exact string. */
function hasText (tree, text) {
  return [...elementsOf(tree)].some(node =>
    (node.type === 'span' || node.type === 'button') && node.props?.children === text)
}

/** The connection badge span, if this card has one. */
function badgeOf (tree) {
  return [...elementsOf(tree)].find(node => node.type === 'span' && (node.props?.className ?? '').includes('sshwsp-conn'))
}

const connected = { alias: 'alpha', state: 'connected', inFlight: 0 }
const broken = { alias: 'alpha', state: 'broken', inFlight: 0 }
function retryRow (phase, extra = {}) {
  return { alias: 'alpha', state: 'broken', inFlight: 0, retry: { phase, attempts: 2, nextAt: Date.now() + 60000, lastError: '', ...extra } }
}

// ---- the card itself ---------------------------------------------------------

const neverConnected = renderCard(undefined)
check('the card renders as a host card', neverConnected.type === 'div' &&
  neverConnected.props.className === 'sshwsp-card sshwsp-host')
check('a host with no record offers no disconnect and no retry',
  actionKeyed(neverConnected, 'disconnect') === undefined &&
  actionKeyed(neverConnected, 'retry') === undefined)
check('a host with no record carries no connection badge',
  badgeOf(neverConnected) === undefined)
check('the ordinary actions survive the guard',
  ['test', 'browse', 'edit', 'delete', 'forget'].every(key => actionKeyed(neverConnected, key) !== undefined))

// ---- connected ---------------------------------------------------------------

const connectedCard = renderCard(connected)
const connectedDisconnect = actionKeyed(connectedCard, 'disconnect')
check('a live connection offers the disconnect button', connectedDisconnect !== undefined)
check('a live idle connection leaves the button enabled',
  connectedDisconnect?.props.disabled === false)
check('a live connection has no retry button', actionKeyed(connectedCard, 'retry') === undefined)
check('a live connection is labelled as connected', hasText(connectedCard, 'connections.connected'))
check('a live connection paints the ok dot',
  [...elementsOf(connectedCard)].some(node => node.props?.className === 'sshwsp-dot sshwsp-dot-ok'))

const busyCard = renderCard({ ...connected, inFlight: 3 })
check('an in-flight operation disables the disconnect button',
  actionKeyed(busyCard, 'disconnect')?.props.disabled === true)
check('the disabled button explains itself',
  actionKeyed(busyCard, 'disconnect')?.props.title === 'hosts.disconnectBusy')
check('the badge reports the in-flight count', hasText(busyCard, 'connections.inFlight'))

// ---- not connected -----------------------------------------------------------

const brokenCard = renderCard(broken)
check('a broken connection does NOT offer the disconnect button',
  actionKeyed(brokenCard, 'disconnect') === undefined,
  'the card would offer to disconnect a host it labels 已断开')
check('a broken connection without a retry loop offers no retry either',
  actionKeyed(brokenCard, 'retry') === undefined)
check('a broken connection is labelled as disconnected', hasText(brokenCard, 'connections.broken'))
check('a broken connection paints the error dot',
  [...elementsOf(brokenCard)].some(node => node.props?.className === 'sshwsp-dot sshwsp-dot-err'))

const waitingCard = renderCard(retryRow('waiting'))
check('a reconnecting connection does NOT offer the disconnect button',
  actionKeyed(waitingCard, 'disconnect') === undefined)
check('a reconnecting connection offers the retry button',
  actionKeyed(waitingCard, 'retry') !== undefined)
check('a waiting retry is labelled with its next attempt', hasText(waitingCard, 'connections.reconnecting'))
check('a waiting retry paints the warning dot, not the error dot',
  [...elementsOf(waitingCard)].some(node => node.props?.className === 'sshwsp-dot sshwsp-dot-warn'))

check('a connecting retry is labelled as connecting',
  hasText(renderCard(retryRow('connecting')), 'connections.reconnectingNow'))
check('a gave-up retry is labelled as stopped',
  hasText(renderCard(retryRow('gave-up')), 'connections.gaveUp'))

// Failure detail lives in a toast (on new failure) and a click-open dialog —
// NOT as a big red `sshwsp-error` block taking up the card body.
const hasInlineFailureBox = (tree, text) => [...elementsOf(tree)].some(node =>
  node.type === 'div' && node.props?.className === 'sshwsp-error' && node.props?.children === text)
const failureButtonOf = (tree) => [...elementsOf(tree)].find(node =>
  node.type === 'button' && node.props?.key === 'failureDetail')
const openedFailures = []
const retryErrConn = retryRow('waiting', { lastError: 'authentication failed' })
const failingCard = renderCard(retryErrConn, {
  handlers: { onShowFailure: (alias, detail) => openedFailures.push([alias, detail]) },
})
check('a retry error is not printed inline as a red block on the card',
  !hasInlineFailureBox(failingCard, 'authentication failed'))
check('...its status label is a clickable underlined link button',
  failureButtonOf(failingCard) !== undefined &&
    failureButtonOf(failingCard).props.className.includes('sshwsp-linktext'))
failureButtonOf(failingCard)?.props.onClick?.()
check('...clicking it asks the panel to open the failure detail dialog',
  JSON.stringify(openedFailures) === JSON.stringify([['alpha', 'authentication failed']]),
  JSON.stringify(openedFailures))

// ---- connection intent (autoConnect switch + connecting/failed badges) ------

// The checkbox is a MARKER for the persisted intent, not a switch for the
// socket. It must not read as "connected": a live host the user never ticked is
// off, and ticking it neither dials nor drops anything.
const checkboxOf = (tree) => [...elementsOf(tree)].find(node => node.type === 'input' && node.props?.type === 'checkbox')
check('every host card carries an auto-connect checkbox', checkboxOf(neverConnected) !== undefined)
{
  const stampHost = renderCard({ state: 'connected' }, { host: { lastUsedAt: 1700000000000 } })
  const autoRow = [...elementsOf(stampHost)].find(node => node.props?.className === 'sshwsp-host-auto-row')
  const rowKids = autoRow?.props?.children ?? []
  const infoColumn = [...elementsOf(stampHost)].find(node => node.props?.className === 'sshwsp-host-info')
  check('the last-used stamp sits directly before the auto-connect control in one top-row group',
    autoRow !== undefined &&
      rowKids[0]?.props?.className === 'sshwsp-host-lastused' &&
      rowKids[1]?.props?.key === 'autoConnect' &&
      [...elementsOf(infoColumn)].every(node => node.props?.className !== 'sshwsp-host-lastused'),
    JSON.stringify(rowKids.map(node => (node && typeof node === 'object' ? node.props?.className ?? node.key : node))))
}
check('a host with no intent leaves the box unchecked', checkboxOf(neverConnected)?.props.checked === false)
check('a live host with no intent still leaves the box unchecked',
  checkboxOf(connectedCard)?.props.checked === false)
const liveIntended = renderCard({ ...connected, autoConnect: true })
check('a live host with the intent checked shows the box checked',
  checkboxOf(liveIntended)?.props.checked === true)
const intentOnly = renderCard({ alias: 'alpha', state: 'broken', inFlight: 0, autoConnect: true })
check('a switched-on host with no socket still checks the box',
  checkboxOf(intentOnly)?.props.checked === true)
check('a marked host with no socket offers no disconnect (there is nothing to close)',
  actionKeyed(intentOnly, 'disconnect') === undefined)

// Ticking the box only writes the intent: it must reach onSetIntent and never
// the reconnect/disconnect handlers, which are the buttons' job.
{
  const calls = []
  const recorded = renderCard(connected, {
    handlers: {
      onSetIntent: (alias, enabled) => calls.push(['intent', alias, enabled]),
      onReconnect: (alias) => calls.push(['reconnect', alias]),
      onDisconnect: (alias) => calls.push(['disconnect', alias]),
    },
  })
  const box = checkboxOf(recorded)
  await box.props.onChange({ target: { checked: true } })
  await box.props.onChange({ target: { checked: false } })
  check('ticking the box records the intent only',
    JSON.stringify(calls) === JSON.stringify([['intent', 'alpha', true], ['intent', 'alpha', false]]),
    JSON.stringify(calls))
  check('the box is not gated on socket activity (it never touches the socket)',
    checkboxOf(renderCard({ ...connected, inFlight: 3 }))?.props.disabled === false)
}
// The power switch is a button too, so "the action set is unchanged" is no
// longer the same question as "no extra button exists": the switch must be
// OUTSIDE the keyed action set. Every card carries one — a store host keeps the
// flag in its entry, a ~/.ssh/config host in the store's `disabledAliases`
// list — and its title has to say which, because "switch off" is when someone
// wonders whether their ssh config was edited.
const powerSwitches = (tree) => [...elementsOf(tree)].filter(node => node.type === 'button' && node.props?.role === 'switch')
check('the auto-connect checkbox is not counted as an action button',
  ['test', 'browse', 'edit', 'delete', 'forget'].every(key => actionKeyed(neverConnected, key) !== undefined) &&
  powerSwitches(neverConnected).every(node => node.props?.key === undefined || !['test', 'browse', 'edit', 'delete', 'forget'].includes(node.props.key)))
check('a store host carries the power switch, checked while enabled',
  powerSwitches(neverConnected).length === 1 &&
  powerSwitches(neverConnected)[0].props['aria-checked'] === true &&
  powerSwitches(neverConnected)[0].props['data-sshwsp-power-source'] === 'store' &&
  powerSwitches(neverConnected)[0].props.title === 'hosts.powerOn')
check('...and a switched-off host shows it unchecked',
  powerSwitches(renderCard(undefined, { host: { enabled: false } }))[0]?.props['aria-checked'] === false)
check('an ssh-config host carries the switch too, and its title promises the file is untouched',
  (() => {
    const switches = powerSwitches(renderCard(undefined, { host: { source: 'ssh-config', enabled: true } }))
    return switches.length === 1 &&
      switches[0].props['aria-checked'] === true &&
      switches[0].props['data-sshwsp-power-source'] === 'ssh-config' &&
      switches[0].props.title === 'hosts.powerOnConfig'
  })())

// "connecting" is the boot dial: the switch is already on, only the handshake
// is outstanding. It must not render as the neutral "disconnected".
const connectingCard = renderCard({ alias: 'alpha', state: 'broken', inFlight: 0, autoConnect: true, connecting: true })
check('a connecting host is labelled connecting, not disconnected',
  hasText(connectingCard, 'connections.connecting') && !hasText(connectingCard, 'connections.broken'))
check('a connecting host paints the warning dot',
  [...elementsOf(connectingCard)].some(node => node.props?.className === 'sshwsp-dot sshwsp-dot-warn'))

// A fatal failure arms no retry row; `conn.failure` is the only channel that
// can say "connection failed" instead of the neutral "disconnected".
const failedConnect = renderCard({ alias: 'alpha', state: 'broken', inFlight: 0, failure: 'handshake failed' })
check('a failed connect is labelled connection failed',
  hasText(failedConnect, 'connections.failed') && !hasText(failedConnect, 'connections.broken'))
check('a failed connect paints the error dot',
  [...elementsOf(failedConnect)].some(node => node.props?.className === 'sshwsp-dot sshwsp-dot-err'))
check('a failed connect does not print the reason inline on the card',
  !hasInlineFailureBox(failedConnect, 'handshake failed'))
const failClicks = []
const failedLive = renderCard({ alias: 'alpha', state: 'broken', inFlight: 0, failure: 'handshake failed' }, {
  handlers: { onShowFailure: (alias, detail) => failClicks.push([alias, detail]) },
})
failureButtonOf(failedLive)?.props.onClick?.()
check('...clicking 连接失败 hands the full reason even with no retry row to the detail opener',
  JSON.stringify(failClicks) === JSON.stringify([['alpha', 'handshake failed']]), JSON.stringify(failClicks))

{
  // The status-diff pure helper decides what gets toasted on /status refreshes.
  const helpersBundle = clientPartSource(pluginRoot, 'client.panel.js')
  const fnAt = helpersBundle.indexOf('function nextConnectionFailureNotices (prevMap, status) {')
  if (fnAt < 0) throw new Error('panel/helpers.js no longer defines nextConnectionFailureNotices')
  const fnEnd = endOfBlock(helpersBundle, helpersBundle.indexOf(') {', fnAt) + 2)
  const nextNotices = new Function(`${helpersBundle.slice(fnAt, fnEnd)}\nreturn nextConnectionFailureNotices`)()

  const s0 = { failures: [{ alias: 'old', error: 'already broken' }], reconnecting: [] }
  const seed = nextNotices(null, s0)
  check('first status load seeds failure baseline WITHOUT toasting old failures',
    seed.added.length === 0 && seed.map.get('old') === 'already broken')
  const s1 = { failures: [{ alias: 'alpha', error: 'jump hop timed out' }], reconnecting: [{ alias: 'alpha', lastError: 'older retry text' }] }
  const n1 = nextNotices(seed.map, s1)
  check('a NEW failure is queued once, with `failures` winning over retry lastError for the same alias',
    n1.added.length === 1 && n1.added[0].alias === 'alpha' && n1.added[0].error === 'jump hop timed out',
    JSON.stringify(n1.added))
  check('...the same failure on the next poll is NOT toasted again', nextNotices(n1.map, s1).added.length === 0)
  const cleared = nextNotices(n1.map, { failures: [], reconnecting: [] })
  check('recovery removes the remembered failure', cleared.map.size === 0 && cleared.added.length === 0)
  check('a recurrence AFTER recovery toasts again', nextNotices(cleared.map, s1).added.length === 1)

  const panelPart = clientPartSource(pluginRoot, 'client.panel.js')
  check('panel wires failure-diff toasts on both initial load and status refresh',
    panelPart.includes('notifyConnectionFailures(statusData)') && panelPart.includes('notifyConnectionFailures(data)'))
  check('manual reconnect failure skips the diff toast so it toasts its retryFail reason only once',
    panelPart.includes('await refreshStatus({ notifyFailures: false })'))
  check('panel passes onShowFailure and renders ConnectionFailureDialog via DialogSlot',
    panelPart.includes('onShowFailure: (alias, detail) => setFailureDetailModal({ alias, detail })') &&
      panelPart.includes('component: ConnectionFailureDialog'))
}

{
  // Lift and exercise ConnectionFailureDialog from the dialogs chunk.
  const dialogsPart = clientPartSource(pluginRoot, 'client.dialogs.js')
  const dlgAt = dialogsPart.indexOf('function ConnectionFailureDialog (')
  if (dlgAt < 0) throw new Error('client.dialogs.js no longer defines ConnectionFailureDialog')
  const dlgEnd = endOfBlock(dialogsPart, dialogsPart.indexOf(') {', dlgAt) + 2)
  const jsxStub = (type, props) => ({ type, props })
  const ReactStub = {
    useRef: (initial) => ({ current: initial }),
    createElement: (type, props) => ({ type, props }),
  }
  const DialogComp = new Function('React', 'jsx', 'jsxs', 'useDialogA11y', 'modalLayer', 'backdropDismiss', 'CloseIcon',
    `${dialogsPart.slice(dlgAt, dlgEnd)}\nreturn ConnectionFailureDialog`)(
    ReactStub, jsxStub, jsxStub,
    () => ({ props: { role: 'dialog' }, bodyRef: { current: null }, titleId: 'dlg-title' }),
    (node) => node,
    () => ({ onPointerDown: () => {}, onPointerUp: () => {} }),
    (props) => ({ type: 'svg', props }))
  let closes = 0
  let copies = 0
  const tree = DialogComp({
    alias: 'alpha',
    detail: 'jump hop "word" could not open a channel',
    onClose: () => { closes += 1 },
    onCopy: async () => { copies += 1; return true },
    t: (key) => key,
  })
  check('ConnectionFailureDialog renders the full failure detail in a selectable pre block',
    [...elementsOf(tree)].some(node => node.type === 'pre' && node.props?.children === 'jump hop "word" could not open a channel'))
  check('...and shows the host alias above it',
    [...elementsOf(tree)].some(node => node.type === 'p' && node.props?.children === 'alpha'))
  check('...and has a titled header with an icon close button',
    [...elementsOf(tree)].some(node => node.type === 'h2' && node.props?.children === 'connections.failureDetailTitle') &&
      [...elementsOf(tree)].some(node => node.type === 'button' && node.props?.className === 'sshwsp-icon-btn'))
  const closeButtons = [...elementsOf(tree)].filter(node =>
    node.type === 'button' && (node.props?.children === 'dialog.close' || node.props?.className === 'sshwsp-icon-btn'))
  closeButtons.forEach(node => node.props.onClick())
  check('...both close buttons call onClose', closeButtons.length === 2 && closes === 2)
  const copyBtn = [...elementsOf(tree)].find(node =>
    node.type === 'button' && node.props?.children === 'connections.copyFailure')
  await copyBtn?.props.onClick?.()
  check('...and the copy button runs onCopy', copyBtn !== undefined && copies === 1)
}

// ---- edges the status map can produce ---------------------------------------

// The panel synthesises this row for a reconnector entry whose host is not in
// `status.connections` at all — the record it builds defaults to `broken`.
check('a synthesised record (retry-only) is treated as not connected',
  actionKeyed(renderCard(retryRow('waiting')), 'disconnect') === undefined)

const sshConfigCard = renderCard(connected, { host: { source: 'ssh-config' } })
check('an ssh-config host hides edit and delete, but keeps disconnect',
  actionKeyed(sshConfigCard, 'edit') === undefined &&
  actionKeyed(sshConfigCard, 'delete') === undefined &&
  actionKeyed(sshConfigCard, 'disconnect') !== undefined)

// A store record whose alias ALSO has a Host block is half-owned: the panel used
// to offer both buttons because it only looked at `source`, so deleting the
// record uncovered the block (the host came back) and editing it shadowed the
// file for every other ssh client. `configAlias` is what the listing route adds
// for exactly this overlap; the card must honour it and say why.
const shadowedCard = renderCard(connected, { host: { source: 'store', configAlias: true } })
check('a store record that shadows a config alias hides edit and delete',
  actionKeyed(shadowedCard, 'edit') === undefined &&
  actionKeyed(shadowedCard, 'delete') === undefined)
check('...and it still offers the actions that do not rewrite the host',
  actionKeyed(shadowedCard, 'test') !== undefined &&
  actionKeyed(shadowedCard, 'browse') !== undefined)
check('...and it says where the host actually lives',
  [...elementsOf(shadowedCard)].some(node => node.props?.children === 'hosts.configShadow'))
check('a plain store record is still editable',
  actionKeyed(neverConnected, 'edit') !== undefined && actionKeyed(neverConnected, 'delete') !== undefined)

// ---- the meta row asks for interpolated keys --------------------------------
//
// The card builds both of these by interpolation — `t(`hosts.auth.${host.auth}`)`
// and `t(`hosts.source.${…}`)` — so the source contains no `t('hosts.auth.key')`
// anywhere. That is exactly why a sweep that only greps for literal keys read the
// whole family as unused and deleted it (f7e89a8), after which every card painted
// `hosts.auth.key` / `hosts.source.store` as literal text on screen.
//
// This suite can prove the half it owns: which key the card ASKS for, for every
// value the host record can carry. `locale-register-smoke` proves the other half —
// that both dictionaries answer each of them with real text.
const metaOf = (tree) => [...elementsOf(tree)].find(node => node.props?.className === 'sshwsp-host-meta')
function metaTexts (conn, overrides) {
  const meta = metaOf(renderCard(conn, overrides))
  if (meta === undefined) throw new Error('the card no longer renders a meta row')
  return [...elementsOf(meta)].filter(node => node.type === 'span').map(node => node.props?.children)
}

// Readiness leads the meta row. A missing key is the one fact there that can
// stop a connection from working, and it used to sit in the middle — after the
// auth method, before the source — so a card whose key is absent opened with
// "密钥" and pushed the warning into the reader's peripheral vision.
{
  const ready = metaTexts(undefined, { host: { keyReady: true, source: 'store' } })
  check('the meta row leads with the readiness pill', ready[0] === 'hosts.keyReady', JSON.stringify(ready))
  const missingKey = metaTexts(undefined, { host: { keyReady: false, source: 'store' } })
  check('...a missing key leads with the warning instead',
    missingKey[0] === 'hosts.keyMissing', JSON.stringify(missingKey))
  check('...and the pill still carries a status class',
    [...elementsOf(renderCard(undefined))].some(node =>
      node.props?.className === 'sshwsp-status sshwsp-status-ok' && node.props?.children === 'hosts.keyReady'))
  check('...with the auth method and the source after it',
    ready[2] === 'hosts.auth.key' && ready[4] === 'hosts.source.store', JSON.stringify(ready))
}

for (const kind of ['key', 'password', 'agent']) {
  check(`the meta row asks for hosts.auth.${kind} by interpolation`,
    metaTexts(undefined, { host: { auth: kind } }).includes(`hosts.auth.${kind}`),
    JSON.stringify(metaTexts(undefined, { host: { auth: kind } })))
}
// `source` arrives as `store` or `ssh-config`; the panel spells the second one
// `sshConfig`, and that spelling is the dictionary key — not the record's value.
check('a store host asks for hosts.source.store',
  metaTexts(undefined, { host: { source: 'store' } }).includes('hosts.source.store'),
  JSON.stringify(metaTexts(undefined, { host: { source: 'store' } })))
check('...and an ssh-config host asks for hosts.source.sshConfig, not the raw value',
  metaTexts(undefined, { host: { source: 'ssh-config' } }).includes('hosts.source.sshConfig') &&
  !metaTexts(undefined, { host: { source: 'ssh-config' } }).includes('hosts.source.ssh-config'),
  JSON.stringify(metaTexts(undefined, { host: { source: 'ssh-config' } })))

// ---------------------------------------------------------------------------
// Tags and alias on the card: full values in tooltips, never breaking layout
// ---------------------------------------------------------------------------
console.log('\n[host card: alias and tag tooltips]')
{
  const longTag = 'a-very-long-tag-that-would-overflow-the-card-without-a-tooltip'
  const tagged = renderCard(undefined, { host: { alias: 'cluster-prod-eu-west-1', tags: ['prod', longTag] } })
  const tagNodes = [...elementsOf(tagged)].filter(node => node.type === 'span' && node.props?.className === 'sshwsp-host-tag')
  check('the host card shows every stored tag', tagNodes.length === 2, String(tagNodes.length))
  check('...each carrying its full value in a tooltip',
    tagNodes.every(node => node.props.title === node.props.children), JSON.stringify(tagNodes.map(node => node.props.title)))
  const aliasNode = [...elementsOf(tagged)].find(node =>
    node.type === 'span' && node.props?.children === 'cluster-prod-eu-west-1')
  check('the alias carries its full value in a tooltip too',
    aliasNode?.props?.title === 'cluster-prod-eu-west-1', JSON.stringify(aliasNode?.props))
}

// ---------------------------------------------------------------------------
// Jump-chain route on the card
// ---------------------------------------------------------------------------
console.log('\n[host card: jump-chain route]')
{
  const label = (key, params) => (params === undefined ? key : `${key}(${Object.values(params).join(',')})`)
  const jumped = renderCard(undefined, {
    host: { jumpDescription: 'via jumpA → jumpB' },
    t: label,
  })
  const jumpNode = [...elementsOf(jumped)].find(node => node.props?.className === 'sshwsp-host-jump')
  check('a host with a jump chain shows the localized route pill',
    jumpNode?.props?.children === 'hosts.jumpChain(jumpA → jumpB)', JSON.stringify(jumpNode?.props))
  const addrNode = [...elementsOf(jumped)].find(node => node.props?.className?.includes?.('sshwsp-host-addr'))
  check('the jump route sits right after user@host:port inside the address row, not on its own line',
    Array.isArray(addrNode?.props?.children) &&
    addrNode.props.children.length === 2 &&
    String(addrNode.props.children[0]?.props?.children ?? '').includes('@') &&
    addrNode.props.children[1] === jumpNode,
    JSON.stringify(addrNode?.props))
  check('a direct host carries no jump-chain line',
    [...elementsOf(renderCard(undefined, { t: label }))].every(node => node.props?.className !== 'sshwsp-host-jump'))
}

// ---------------------------------------------------------------------------
// Host editor: the default directory field, its picker and the save payload
// ---------------------------------------------------------------------------
console.log('\n[host editor: default directory]')

const dialogsSource = clientPartSource(pluginRoot, 'client.dialogs.js')
const panelSource = clientPartSource(pluginRoot, 'client.panel.js')
const tLabel = (key, params) => (params === undefined ? key : `${key}(${Object.values(params).join(',')})`)

/**
 * A stateful hook harness (React-shaped, no DOM): enough for the editor and
 * picker to re-render after a click and to run their mount effects.
 */
function createHookPage () {
  const hooks = []
  const queue = []
  let index = 0
  let dirty = false
  let component = null
  let props = null
  let tree = null
  const sameDeps = (a, b) => Array.isArray(a) && Array.isArray(b) &&
    a.length === b.length && a.every((dep, i) => Object.is(dep, b[i]))
  const slotAt = (make) => {
    const i = index
    index += 1
    if (hooks.length <= i) hooks[i] = make()
    return hooks[i]
  }
  const react = {
    useState (initial) {
      const slot = slotAt(() => ({ value: typeof initial === 'function' ? initial() : initial }))
      const set = (next) => {
        const value = typeof next === 'function' ? next(slot.value) : next
        if (!Object.is(value, slot.value)) {
          slot.value = value
          dirty = true
        }
      }
      return [slot.value, set]
    },
    useRef (initial) { return slotAt(() => ({ current: initial })) },
    useCallback (fn, deps) {
      const slot = slotAt(() => ({ value: fn, deps }))
      if (!sameDeps(slot.deps, deps)) { slot.value = fn; slot.deps = deps }
      return slot.value
    },
    useMemo (fn, deps) {
      const slot = slotAt(() => ({ value: fn(), deps }))
      if (!sameDeps(slot.deps, deps)) { slot.value = fn(); slot.deps = deps }
      return slot.value
    },
    useEffect (body, deps) {
      const slot = slotAt(() => ({ deps: undefined, cleanup: null, body }))
      const changed = slot.deps === undefined || deps === undefined || !sameDeps(slot.deps, deps)
      if (!changed) return
      slot.deps = deps
      slot.body = body
      queue.push(slot)
    },
    useLayoutEffect (body, deps) { react.useEffect(body, deps) },
    useId () { return slotAt(() => ({ id: 'r' + hooks.length })).id },
    createElement (type, elProps) { return { type, props: elProps ?? {} } },
    Fragment: 'Fragment',
  }
  const settle = async () => {
    for (let pass = 0; pass < 80; pass += 1) {
      index = 0
      dirty = false
      tree = component(props)
      for (const slot of queue.splice(0)) {
        if (typeof slot.cleanup === 'function') slot.cleanup()
        const out = slot.body()
        slot.cleanup = typeof out === 'function' ? out : null
      }
      for (let tick = 0; tick < 60; tick += 1) await Promise.resolve()
      if (!dirty && queue.length === 0) return tree
    }
    throw new Error('the hook page did not settle')
  }
  return {
    react,
    async mount (nextComponent, nextProps) {
      component = nextComponent
      props = nextProps
      return settle()
    },
    async act (fn) {
      const result = fn()
      if (result != null && typeof result.then === 'function') await result
      for (let tick = 0; tick < 60; tick += 1) await Promise.resolve()
      return settle()
    },
    tree: () => tree,
  }
}

function editorDeps (page) {
  const calls = { fetch: [] }
  let testReply = { ok: true, durationMs: 42 }
  const fetchJson = async (url, init) => {
    calls.fetch.push({ url, init })
    if (url === '/api/hostTest') return testReply
    if (url === '/api/hostSave') return { ok: true, alias: 'box' }
    throw new Error(`unexpected fetch: ${url}`)
  }
  const PickStub = function DirectoryBrowserStub (browserProps) {
    return { type: 'directory-browser-stub', props: browserProps }
  }
  const KeyPickStub = function LocalKeyBrowserStub (keyProps) {
    return { type: 'local-key-picker-stub', props: keyProps }
  }
  const component = compile(dialogsSource, 'HostEditor', {
    react: page.react,
    inject: {
      API: { hostSave: '/api/hostSave', test: '/api/hostTest', localBrowse: '/api/localBrowse' },
      fetchJson,
      useDialogA11y: () => ({ bodyRef: { current: null }, props: {}, titleId: 'dialog-title' }),
      modalLayer: (node) => node,
      backdropDismiss: () => ({}),
      CloseIcon: () => null,
      HostKeyMismatchCard: () => null,
      HostKeyFirstTrustCard: () => null,
      forgetHostKeyFor: async () => {},
      trustHostKeyFor: async () => {},
      DirectoryBrowser: PickStub,
      LocalKeyBrowser: KeyPickStub,
    },
  })
  return { component, calls, pickStub: PickStub, keyPickStub: KeyPickStub, setTestReply: (v) => { testReply = v } }
}

function hostRow (overrides = {}) {
  return {
    alias: 'box',
    host: '10.0.0.5',
    port: 22,
    user: 'dev',
    auth: 'key',
    keyPath: '/home/u/.ssh/id_ed25519',
    tags: [],
    description: '',
    ...overrides,
  }
}

function defaultDirInputOf (tree) {
  return findAll(tree, element => element.type === 'input' && element.props['aria-label'] === 'editor.defaultDir')[0]
}

function saveButtonOf (tree) {
  return findAll(tree, element => element.type === 'button' && element.props.children === 'editor.save')[0]
}

function advancedToggleOf (tree) {
  return findAll(tree, element => element.type === 'button' && element.props.className === 'sshwsp-host-adv-toggle')[0]
}

function rowLabelsOf (tree) {
  return findAll(tree, element => element.type === 'span' && element.props.className === 'sshwsp-host-row-label').map(textOf).map(label => label.replace(/^\*/u, ''))
}

{
  const page = createHookPage()
  const deps = editorDeps(page)
  let saved = 0
  const tree = await page.mount(deps.component, {
    host: hostRow({ defaultDir: '/srv/app' }),
    t: tLabel,
    onClose: () => {},
    onSaved: () => { saved += 1 },
    onTestResult: () => {},
  })
  check('the host editor shows the saved default directory',
    defaultDirInputOf(tree)?.props?.value === '/srv/app', String(defaultDirInputOf(tree)?.props?.value))
  check('...and opens the advanced section automatically because it holds a saved value',
    advancedToggleOf(tree)?.props['aria-expanded'] === true, String(advancedToggleOf(tree)?.props['aria-expanded']))
  const browse = findAll(tree, element => element.type === 'button' && element.props.children === 'editor.defaultDirBrowse')[0]
  check('the default directory row offers a browse button', browse !== undefined)
  await page.act(() => browse.props.onClick())
  const picker = findAll(page.tree(), element => element.type === deps.pickStub)[0]
  check('browsing opens the directory picker in pick mode, starting at the saved path',
    picker?.props?.mode === 'pick' && picker?.props?.alias === 'box' &&
      picker?.props?.initialPath === '/srv/app', JSON.stringify(picker?.props))
  await page.act(() => picker.props.onPick('/srv/picked'))
  check('picking a directory fills the default directory field',
    defaultDirInputOf(page.tree())?.props?.value === '/srv/picked',
    String(defaultDirInputOf(page.tree())?.props?.value))
  check('...and closes the picker', findAll(page.tree(), element => element.type === deps.pickStub).length === 0)
  check('picking never calls a mount or any other endpoint', deps.calls.fetch.length === 0,
    JSON.stringify(deps.calls.fetch.map(call => call.url)))
  await page.act(() => saveButtonOf(page.tree()).props.onClick())
  const saveCalls = deps.calls.fetch.filter(call => call.url === '/api/hostSave')
  const body = saveCalls.length === 1 ? JSON.parse(saveCalls[0].init.body) : {}
  check('saving posts the picked default directory', body.defaultDir === '/srv/picked', JSON.stringify(body))
  check('...and still the rest of the editor payload',
    body.alias === 'box' && body.host === '10.0.0.5' && body.user === 'dev', JSON.stringify(body))
  check('...calling onSaved once', saved === 1, String(saved))
  check('...and never touching the mount route', !deps.calls.fetch.some(call => call.url.includes('/api/mount')),
    JSON.stringify(deps.calls.fetch.map(call => call.url)))
}
{
  // A relative path is refused before any request.
  const page = createHookPage()
  const deps = editorDeps(page)
  await page.mount(deps.component, {
    host: hostRow(),
    t: tLabel,
    onClose: () => {},
    onSaved: () => {},
    onTestResult: () => {},
  })
  check('a host without advanced values starts with the advanced section collapsed',
    advancedToggleOf(page.tree())?.props['aria-expanded'] === false && defaultDirInputOf(page.tree()) === undefined)
  await page.act(() => advancedToggleOf(page.tree()).props.onClick())
  check('the advanced toggle reveals the default directory input',
    advancedToggleOf(page.tree())?.props['aria-expanded'] === true && defaultDirInputOf(page.tree()) !== undefined)
  await page.act(() => defaultDirInputOf(page.tree()).props.onChange({ target: { value: 'relative/dir' } }))
  await page.act(() => saveButtonOf(page.tree()).props.onClick())
  check('a relative default directory is refused with a message',
    textOf(page.tree()).includes('editor.badDefaultDir'), textOf(page.tree()).slice(0, 200))
  check('...and the save request is never sent', deps.calls.fetch.length === 0,
    JSON.stringify(deps.calls.fetch.map(call => call.url)))
}
{
  // Clearing the field sends '' so the store drops the saved directory.
  const page = createHookPage()
  const deps = editorDeps(page)
  await page.mount(deps.component, {
    host: hostRow({ defaultDir: '/srv/app' }),
    t: tLabel,
    onClose: () => {},
    onSaved: () => {},
    onTestResult: () => {},
  })
  await page.act(() => defaultDirInputOf(page.tree()).props.onChange({ target: { value: '' } }))
  await page.act(() => saveButtonOf(page.tree()).props.onClick())
  const saveCalls = deps.calls.fetch.filter(call => call.url === '/api/hostSave')
  const body = saveCalls.length === 1 ? JSON.parse(saveCalls[0].init.body) : {}
  check('clearing the default directory posts an empty string to clear it',
    body.defaultDir === '', JSON.stringify(body))
}

console.log('\n[host editor: wide layout, auth segments, inline test line and key browser]')
{
  const page = createHookPage()
  const deps = editorDeps(page)
  await page.mount(deps.component, {
    host: hostRow(),
    t: tLabel,
    onClose: () => {},
    onSaved: () => {},
  })
  const labels = rowLabelsOf(page.tree())
  const expected = ['editor.alias', 'editor.host', 'editor.auth', 'editor.user', 'editor.keyPath', 'editor.passphrase', 'editor.description', 'editor.tags']
  check('wide rows sit in order with 认证方式 immediately before 用户名',
    JSON.stringify(labels) === JSON.stringify(expected), JSON.stringify(labels))
  check('the dialog uses the wide host-editor shell',
    findAll(page.tree(), el => el.type === 'div' && el.props.className === 'sshwsp-dialog sshwsp-host-dialog').length === 1)
  check('authentication is a segmented radiogroup, not a dropdown',
    findAll(page.tree(), el => el.type === 'select').length === 0 &&
      findAll(page.tree(), el => el.props?.role === 'radio').length === 3)
  const radios = findAll(page.tree(), el => el.props?.role === 'radio')
  check('key file is selected by default', radios[0].props['aria-checked'] === true)
  await page.act(() => radios[1].props.onClick())
  check('choosing 密码 shows the password field and hides key fields',
    rowLabelsOf(page.tree()).includes('editor.password') && !rowLabelsOf(page.tree()).includes('editor.keyPath') &&
      findAll(page.tree(), el => el.type === 'input' && el.props.type === 'password').length === 1)
  await page.act(() => findAll(page.tree(), el => el.props?.role === 'radio')[2].props.onClick())
  check('choosing SSH Agent shows the agent endpoint field',
    rowLabelsOf(page.tree()).includes('editor.agentPath'), JSON.stringify(rowLabelsOf(page.tree())))
  await page.act(() => findAll(page.tree(), el => el.props?.role === 'radio')[0].props.onClick())
  const note = findAll(page.tree(), el => el.type === 'textarea' && el.props.placeholder === 'editor.descriptionHint')[0]
  check('input hints are shown as placeholders inside the fields, with no hint lines underneath',
    findAll(page.tree(), el => el.type === 'input' && el.props['aria-label'] === 'editor.keyPath')[0]?.props.placeholder === 'editor.keyPathHint' &&
      note !== undefined && note.props.maxLength === 70 &&
      findAll(page.tree(), el => el.type === 'input' && el.props.placeholder === 'editor.tagsHint').length === 1 &&
      findAll(page.tree(), el => el.props.className === 'sshwsp-field-hint').length === 0)
  check('the note is a vertically resizable textarea that accepts multi-line input',
    note !== undefined && note.props.rows === 3 && note.props.className.includes('sshwsp-host-note'))
  check('the shipped styles allow vertical resizing only',
    /\.sshwsp-host-note \{ resize: vertical;[^}]*\}/u.test(clientPartSource(pluginRoot, 'client.styles.js')))
  await page.act(() => note.props.onChange({ target: { value: '第一行\n第二行' } }))
  check('typing into the note updates its value, newline included',
    findAll(page.tree(), el => el.type === 'textarea' && el.props.placeholder === 'editor.descriptionHint')[0]?.props.value === '第一行\n第二行')
  await page.act(() => advancedToggleOf(page.tree()).props.onClick())
  const tipTexts = findAll(page.tree(), el => el.props.className === 'sshwsp-tip' && el.props.role === 'tooltip').map(textOf)
  check('the two switch descriptions sit inside ? tooltips next to their switch titles',
    tipTexts.includes('editor.agentForwardHint') && tipTexts.includes('editor.compressHint') &&
      findAll(page.tree(), el => el.type === 'span' && el.props.className === 'sshwsp-tipmark' && el.props.children === '?').length === 2,
    JSON.stringify(tipTexts))
  check('the switches row shares the default-directory input column so the first switch aligns under the input box',
    findAll(page.tree(), el => el.props.className === 'sshwsp-host-row-body')
      .some(body => findAll(body, el => el.props.className === 'sshwsp-host-switches').length === 1))
  check('switch ? tooltips open upward instead of dropping below the dialog edge',
    findAll(page.tree(), el => el.props.className === 'sshwsp-tipwrap sshwsp-tip-up').length === 2)

  const keyBtn = findAll(page.tree(), el => el.type === 'button' && el.props.className?.includes('sshwsp-key-btn'))[0]
  check('the private-key row offers a key icon browse button', keyBtn !== undefined)
  await page.act(() => keyBtn.props.onClick())
  const pickerEl = findAll(page.tree(), el => el.type === deps.keyPickStub)[0]
  check('the key button opens the local key file browser', pickerEl !== undefined)
  await page.act(() => pickerEl.props.onPick('/home/dev/.ssh/id_ed25519_other'))
  const keyInput = findAll(page.tree(), el => el.type === 'input' && el.props['aria-label'] === 'editor.keyPath')[0]
  check('picking a local key file fills 私钥路径 and closes the chooser',
    keyInput?.props.value === '/home/dev/.ssh/id_ed25519_other' &&
      findAll(page.tree(), el => el.type === deps.keyPickStub).length === 0, String(keyInput?.props.value))
}
{
  const page = createHookPage()
  const deps = editorDeps(page)
  let toastCalls = 0
  await page.mount(deps.component, {
    host: hostRow(),
    t: tLabel,
    onClose: () => {},
    onSaved: () => {},
    onTestResult: () => { toastCalls += 1 },
  })
  const testBtnOf = (tree) => findAll(tree, el => el.type === 'button' && el.props.children === 'editor.test')[0]
  const lineOf = (tree) => findAll(tree, el => el.type === 'div' && el.props.className?.startsWith('sshwsp-host-test-line'))[0]
  check('the footer shows no test status line before any test', lineOf(page.tree()) === undefined)
  await page.act(() => testBtnOf(page.tree()).props.onClick())
  check('a passing test writes 可连通 to the footer-left status line',
    lineOf(page.tree())?.props.className.includes('sshwsp-host-test-ok') && textOf(lineOf(page.tree())).includes('editor.testOk(42)'),
    textOf(lineOf(page.tree())))
  check('...without popping a toast', toastCalls === 0, `${toastCalls} toast(s)`)
  const hostInput = findAll(page.tree(), el => el.type === 'input' && el.props['aria-label'] === 'editor.host')[0]
  await page.act(() => hostInput.props.onChange({ target: { value: '10.0.0.99' } }))
  check('editing the form marks the previous test result stale and asks to re-test',
    lineOf(page.tree())?.props.className.includes('sshwsp-host-test-stale') && textOf(lineOf(page.tree())).includes('editor.testDirty'),
    textOf(lineOf(page.tree())))
  deps.setTestReply({ ok: false, error: 'handshake timed out' })
  await page.act(() => testBtnOf(page.tree()).props.onClick())
  check('a failed test shows the server reason in red in the footer-left status line',
    lineOf(page.tree())?.props.className.includes('sshwsp-host-test-err') && textOf(lineOf(page.tree())).includes('handshake timed out'),
    textOf(lineOf(page.tree())))
  check('...still without a toast', toastCalls === 0, `${toastCalls} toast(s)`)
}
{
  const page = createHookPage()
  const urls = []
  const fakeFetch = async (url) => {
    urls.push(url)
    const target = decodeURIComponent(new URL(url, 'http://localhost').searchParams.get('path'))
    if (target.endsWith('.ssh')) {
      return { path: '/home/dev/.ssh', parent: '/home/dev', entries: [{ name: 'id_ed25519', path: '/home/dev/.ssh/id_ed25519', directory: false }] }
    }
    return { path: '/home/dev', parent: '/home', entries: [{ name: '.ssh', path: '/home/dev/.ssh', directory: true }] }
  }
  const picker = compile(dialogsSource, 'LocalKeyBrowser', {
    react: page.react,
    inject: {
      API: { localBrowse: '/api/localBrowse' },
      fetchJson: fakeFetch,
      useDialogA11y: () => ({ bodyRef: { current: null }, props: {}, titleId: 'key-title' }),
      modalLayer: (node) => node,
      backdropDismiss: () => ({}),
      CloseIcon: () => null,
      FolderIcon: () => null,
      FileIcon: () => null,
    },
  })
  let picked = null
  await page.mount(picker, { initialPath: '/home/dev', onPick: (value) => { picked = value }, onClose: () => {}, t: tLabel })
  check('the local key browser loads its starting directory from /local-browse',
    urls[0] === '/api/localBrowse?path=%2Fhome%2Fdev', JSON.stringify(urls))
  const dirBtn = findAll(page.tree(), el => el.type === 'button' && textOf(el) === '.ssh')[0]
  check('a dot-directory such as .ssh is listed as an enterable directory row', dirBtn !== undefined)
  await page.act(() => dirBtn.props.onClick())
  const fileBtn = findAll(page.tree(), el => el.type === 'button' && textOf(el) === 'id_ed25519')[0]
  check('entering .ssh lists the key file row', fileBtn !== undefined)
  await page.act(() => fileBtn.props.onClick())
  const confirmBtn = findAll(page.tree(), el => el.type === 'button' && el.props.children === 'keyPicker.pick')[0]
  check('picking the file is only enabled once a file is selected', confirmBtn?.props.disabled === false)
  await page.act(() => confirmBtn.props.onClick())
  check('confirming the file chooser hands the full local path back to the editor',
    picked === '/home/dev/.ssh/id_ed25519', String(picked))
}

// ---------------------------------------------------------------------------
// Directory browser in pick mode: selecting never mounts a workspace
// ---------------------------------------------------------------------------
console.log('\n[directory browser: pick mode]')
{
  const page = createHookPage()
  const calls = { fetch: [], picks: [] }
  const fetchJson = async (url, init) => {
    calls.fetch.push({ url, init })
    if (url.startsWith('/api/ls')) {
      return { entries: [], path: '/srv/app', writable: true, total: 0, truncated: false }
    }
    throw new Error(`unexpected fetch: ${url}`)
  }
  const component = compile(dialogsSource, 'DirectoryBrowser', {
    react: page.react,
    inject: {
      API: { ls: '/api/ls', mount: '/api/mount' },
      fetchJson,
      CloseIcon: () => null,
      FolderIcon: () => null,
      FileIcon: () => null,
      pickerShowsFiles: () => false,
      sortPickerEntries: (entries) => entries ?? [],
      capabilityNotes: () => [],
      backdropDismiss: () => ({}),
      modalLayer: (node) => node,
      useDialogA11y: () => ({ bodyRef: { current: null }, props: {}, titleId: 'dialog-title' }),
      PATH_PREVIEW_DEBOUNCE_MS: 200,
      draftDirectoryTarget: () => null,
      narrowDirectoryEntries: (rows) => rows ?? [],
      childDirectoryPath: (parent, name) => `${parent === '/' ? '' : parent}/${name}`,
      directoryPath: (value) => value,
      directoryDraft: (value) => value,
      usePathDraftPreview: () => '',
      HostKeyMismatchCard: () => null,
      HostKeyFirstTrustCard: () => null,
      forgetHostKeyFor: async () => {},
      trustHostKeyFor: async () => {},
      BROWSE_LIST_LIMIT: 200,
    },
  })
  const tree = await page.mount(component, {
    alias: 'box',
    t: tLabel,
    onClose: () => {},
    mode: 'pick',
    initialPath: '/srv/app',
    onPick: (picked) => calls.picks.push(picked),
    onMount: () => { throw new Error('the picker must not mount') },
  })
  const lsCalls = calls.fetch.map(call => call.url).filter(url => url.startsWith('/api/ls'))
  check('the pick-mode browser lists the initial directory first',
    lsCalls.length === 1 && lsCalls[0].includes('path=%2Fsrv%2Fapp'), JSON.stringify(lsCalls))
  const primary = findAll(tree, element => element.type === 'button' &&
    element.props.className === 'sshwsp-btn sshwsp-btn-primary')[0]
  check('the pick-mode footer button says "select", not "mount"',
    primary?.props?.children === 'browser.pick', String(primary?.props?.children))
  await page.act(() => primary.props.onClick())
  check('selecting hands the listed directory to onPick',
    JSON.stringify(calls.picks) === JSON.stringify(['/srv/app']), JSON.stringify(calls.picks))
  check('...without posting any mount request',
    !calls.fetch.some(call => call.url.includes('/api/mount')), JSON.stringify(calls.fetch.map(call => call.url)))
}

// ---------------------------------------------------------------------------
// An ssh:// workspace whose host record is gone: alias, path, actions remain
// ---------------------------------------------------------------------------
console.log('\n[workspace rows for a host that is gone]')
{
  const helpersText = [
    ['function workspaceAliasOf (workspacePath) {', 'function TipMark ('],
    ['function workspaceTitleFor (workspaces, wsPath) {', 'function selfCheckRowsOf (status, checkReports) {'],
  ].map(([start, end]) => {
    const from = panelSource.indexOf(start)
    const to = panelSource.indexOf(end, from + start.length)
    if (from < 0 || to < 0) throw new Error(`the panel no longer carries ${start}`)
    return panelSource.slice(from, to)
  }).join('\n')
  const workspaceHelpers = new Function('jsx',
    `${helpersText}\nreturn { workspaceAliasOf, missingHostOf, workspaceTitleFor, MissingHostMark }`
  )((type, props) => ({ type, props: props ?? {} }))

  check('the alias is parsed out of the ssh:// prefix',
    workspaceHelpers.workspaceAliasOf('ssh://prod/srv/app') === 'prod' &&
      workspaceHelpers.workspaceAliasOf('/local/path') === null)
  check('a complete listing marks a host that is absent, never one that is present',
    workspaceHelpers.missingHostOf('ssh://prod/srv/app', new Set(), true) === 'prod' &&
      workspaceHelpers.missingHostOf('ssh://prod/srv/app', new Set(['prod']), true) === null)
  check('...and an incomplete listing never claims the host is gone',
    workspaceHelpers.missingHostOf('ssh://prod/srv/app', new Set(), false) === null)
  check('an untitled orphan workspace is displayed under its alias',
    panelSource.includes('const workspaceTitleOf = (wsPath, goneHost = null) =>') &&
      panelSource.includes('if (goneHost !== null) return goneHost'))
  check('a stored title is still preferred over the alias',
    workspaceHelpers.workspaceTitleFor([{ path: 'ssh://prod/srv/app', title: 'My App' }], 'ssh://prod/srv/app') === 'My App' &&
      workspaceHelpers.workspaceTitleFor([], 'ssh://prod/srv/app') === 'app')
  check('both lists name an orphan row with its alias and keep its path',
    (panelSource.match(/workspaceTitleOf\(wsPath, goneHost\)/gu) ?? []).length === 2 &&
      (panelSource.match(/className: 'sshwsp-mount-path', children: wsPath/gu) ?? []).length === 2)
  check('the orphan marker carries the alias in a tooltip and an accessible label',
    (() => {
      const mark = workspaceHelpers.MissingHostMark({ alias: 'prod', text: '主机 {alias} 已不在主机列表里' })
      return mark.props.title === '主机 prod 已不在主机列表里' && mark.props['aria-label'] === mark.props.title
    })())
  const rowSection = panelSource.slice(
    panelSource.indexOf('const paneWorkspaces = ['),
    panelSource.indexOf('// ---- Detached workspaces'),
  )
  const actionsSection = rowSection.slice(rowSection.indexOf("jsx('button', {"))
  check('the mounted orphan row keeps its unmount and delete actions',
    !actionsSection.includes('goneHost') &&
      actionsSection.includes("t('mounted.unmount')") && actionsSection.includes("t('workspace.delete')"),
    'the missing host must not gate the row actions')
  const detachedStart = panelSource.indexOf('// ---- Detached workspaces')
  const detachedSection = panelSource.slice(detachedStart, panelSource.indexOf('// ---- Per-user preferences', detachedStart))
  const detachedActions = detachedSection.slice(detachedSection.indexOf("jsx('button', {"))
  check('...and the detached orphan row keeps its enable and delete actions',
    detachedSection.length > 0 && !detachedActions.includes('goneHost') &&
      detachedActions.includes("t('detached.enable')") && detachedActions.includes("t('workspace.delete')"),
    'the missing host must not gate the detached row actions')
}

// ---------------------------------------------------------------------------
// Host search helper and editor tag/note rules
// ---------------------------------------------------------------------------
{
  const fnAt = panelSource.indexOf('function filterHostsByQuery (hosts, query) {')
  if (fnAt < 0) throw new Error('panel/helpers.js no longer defines filterHostsByQuery')
  const fnEnd = endOfBlock(panelSource, panelSource.indexOf(') {', fnAt) + 2)
  const filterHostsByQuery = new Function(`${panelSource.slice(fnAt, fnEnd)}\nreturn filterHostsByQuery`)()
  const rows = [
    { alias: 'box-a', host: '10.0.0.1', user: 'root', description: '生产机', tags: ['789', 'test888'] },
    { alias: 'box-b', host: '10.0.0.2', user: 'dev', description: '测试机', tags: ['dev'] },
  ]
  const byTag = filterHostsByQuery(rows, 'test888')
  check('searching by tag finds only the host carrying that tag',
    byTag.length === 1 && byTag[0].alias === 'box-a', JSON.stringify(byTag.map(r => r.alias)))
  check('comma- or space-separated terms must all match (ASCII and full-width comma)',
    filterHostsByQuery(rows, 'box-a, 生产机').length === 1 &&
      filterHostsByQuery(rows, 'box-a，test888').length === 1 &&
      filterHostsByQuery(rows, 'box-a 测试机').length === 0 &&
      filterHostsByQuery(rows, 'box-a, 测试机').length === 0)
  check('a blank or punctuation-only query keeps every row',
    filterHostsByQuery(rows, '').length === 2 && filterHostsByQuery(rows, ' , ').length === 2)
  check('the panel renders the host search input and renders visibleHosts',
    panelSource.includes('value: hostSearch') && panelSource.includes('visibleHosts.map((host)') &&
      panelSource.includes("t('hosts.searchPlaceholder')") && panelSource.includes("t('hosts.searchEmpty')"))

  const page = createHookPage()
  const deps = editorDeps(page)
  const tree = await page.mount(deps.component, {
    host: hostRow({ tags: ['prod', 'test888'] }),
    t: tLabel,
    onClose: () => {},
    onSaved: () => {},
    onTestResult: () => {},
  })
  const tagInput = findAll(tree, element => element.type === 'input' && element.props.value === 'prod, test888')[0]
  const noteInput = findAll(tree, element => element.type === 'textarea' && element.props.maxLength !== undefined)[0]
  check('the editor caps the note input at 70 characters', noteInput?.props?.maxLength === 70,
    String(noteInput?.props?.maxLength))
  check('the tag field renders the stored tags joined for editing', tagInput !== undefined)
  await page.act(() => tagInput.props.onChange({ target: { value: '789，test888, prod，789' } }))
  await page.act(() => saveButtonOf(page.tree()).props.onClick())
  const saveCall = deps.calls.fetch.find(call => call.url === '/api/hostSave')
  const body = saveCall?.init?.body === undefined ? null : JSON.parse(saveCall.init.body)
  check('saving the editor splits ASCII and full-width commas into de-duplicated tags',
    JSON.stringify(body?.tags) === JSON.stringify(['789', 'test888', 'prod']), JSON.stringify(body?.tags))
  await page.act(() => tagInput.props.onChange({ target: { value: 't1，t2, t3，t4, t5，t6, t7，t8，t9' } }))
  await page.act(() => saveButtonOf(page.tree()).props.onClick())
  const cappedCall = deps.calls.fetch.filter(call => call.url === '/api/hostSave').at(-1)
  const cappedBody = cappedCall?.init?.body === undefined ? null : JSON.parse(cappedCall.init.body)
  check('the editor caps tags at the first 7 after splitting and deduplication',
    JSON.stringify(cappedBody?.tags) === '["t1","t2","t3","t4","t5","t6","t7"]', JSON.stringify(cappedBody?.tags))
}

console.log('\n[host editor: jump chain rows, preview and save payload]')
{
  const hopInputsOf = (tree) => findAll(tree, element =>
    element.type === 'input' && element.props['aria-label'] === 'editor.jumpHop')
  const hopActionOf = (tree, action, index) => findAll(tree, element =>
    element.type === 'button' && element.props['data-hop-action'] === action &&
      element.props['data-hop-index'] === index)[0]
  const jumpAddOf = (tree) => findAll(tree, element =>
    element.type === 'button' && element.props.children === 'editor.jumpAdd')[0]
  const previewOf = (tree) => findAll(tree, element =>
    element.type === 'div' && element.props.className === 'sshwsp-host-jump-preview')[0]
  const savedBodies = (calls) => calls.filter(call => call.url === '/api/hostSave')
    .map(call => JSON.parse(call.init.body))

  const page = createHookPage()
  const deps = editorDeps(page)
  let saved = 0
  const tree = await page.mount(deps.component, {
    host: hostRow({ proxyJump: ['jumpA', 'deploy@jumpB:2222'] }),
    aliases: ['jumpA', 'jumpB', 'box'],
    t: tLabel,
    onClose: () => {},
    onSaved: () => { saved += 1 },
  })
  check('editing a host with a saved chain opens the advanced section automatically',
    advancedToggleOf(tree)?.props['aria-expanded'] === true)
  check('the saved chain is prefilled in order',
    JSON.stringify(hopInputsOf(tree).map(node => node.props.value)) ===
      JSON.stringify(['jumpA', 'deploy@jumpB:2222']),
    JSON.stringify(hopInputsOf(tree).map(node => node.props.value)))
  const selects = findAll(tree, element => element.type === 'select' && element.props['aria-label'] === 'editor.jumpAlias')
  const options = selects[0]?.props.children.flat().map(option => option.props.value)
  check('each hop offers an alias dropdown excluding the edited alias',
    selects.length === 2 && JSON.stringify(options) === JSON.stringify(['', 'jumpA', 'jumpB']),
    JSON.stringify({ selects: selects.length, options }))
  check('the form previews the chain with describeChain-style arrows',
    previewOf(tree)?.props.children === 'editor.jumpPreview(jumpA → deploy@jumpB:2222)',
    JSON.stringify(previewOf(tree)?.props))
  check('the form warns that unregistered hops only use SSH Agent',
    textOf(tree).includes('editor.jumpAgentNote'))

  await page.act(() => jumpAddOf(page.tree()).props.onClick())
  check('adding a hop appends a blank row', hopInputsOf(page.tree()).length === 3)
  await page.act(() => hopInputsOf(page.tree())[2].props.onChange({ target: { value: 'deploy@custom.example:2200' } }))
  check('the preview follows edits to the rows',
    previewOf(page.tree())?.props.children ===
      'editor.jumpPreview(jumpA → deploy@jumpB:2222 → deploy@custom.example:2200)',
    JSON.stringify(previewOf(page.tree())?.props))
  await page.act(() => hopActionOf(page.tree(), 'up', 2).props.onClick())
  check('moving a hop up preserves the visible order in the preview',
    previewOf(page.tree())?.props.children ===
      'editor.jumpPreview(jumpA → deploy@custom.example:2200 → deploy@jumpB:2222)',
    JSON.stringify(previewOf(page.tree())?.props))
  await page.act(() => hopActionOf(page.tree(), 'down', 0).props.onClick())
  check('moving a hop down preserves the visible order in the preview',
    previewOf(page.tree())?.props.children ===
      'editor.jumpPreview(deploy@custom.example:2200 → jumpA → deploy@jumpB:2222)',
    JSON.stringify(previewOf(page.tree())?.props))
  await page.act(() => hopActionOf(page.tree(), 'remove', 1).props.onClick())
  check('removing a hop updates the preview',
    previewOf(page.tree())?.props.children ===
      'editor.jumpPreview(deploy@custom.example:2200 → deploy@jumpB:2222)',
    JSON.stringify(previewOf(page.tree())?.props))
  await page.act(() => saveButtonOf(page.tree()).props.onClick())
  const body = savedBodies(deps.calls.fetch)[0]
  check('saving posts the edited chain array in visible order',
    JSON.stringify(body?.proxyJump) === JSON.stringify(['deploy@custom.example:2200', 'deploy@jumpB:2222']),
    JSON.stringify(body?.proxyJump))
  check('...and calls onSaved once', saved === 1)

  // Choosing a saved alias fills that row, and clearing every row posts [].
  await page.act(() => selects[0] && findAll(page.tree(), element =>
    element.type === 'select' && element.props['aria-label'] === 'editor.jumpAlias')[0]
    .props.onChange({ target: { value: 'jumpA' } }))
  check('choosing an alias from the dropdown fills the hop token',
    hopInputsOf(page.tree())[0]?.props.value === 'jumpA',
    String(hopInputsOf(page.tree())[0]?.props.value))
  await page.act(() => hopActionOf(page.tree(), 'remove', 1).props.onClick())
  await page.act(() => hopActionOf(page.tree(), 'remove', 0).props.onClick())
  check('an empty chain shows no preview', previewOf(page.tree()) === undefined)
  await page.act(() => saveButtonOf(page.tree()).props.onClick())
  const clearBody = savedBodies(deps.calls.fetch).at(-1)
  check('clearing every hop posts an empty array for direct connection',
    JSON.stringify(clearBody?.proxyJump) === '[]', JSON.stringify(clearBody?.proxyJump))
}

console.log(`\n=== ${passed} passed, ${failures.length} failed ===`)
if (failures.length > 0) {
  console.log('failures:')
  for (const failure of failures) console.log(`  - ${failure}`)
}
process.exit(failures.length === 0 ? 0 : 1)
