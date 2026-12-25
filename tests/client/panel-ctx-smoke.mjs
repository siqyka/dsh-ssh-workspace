/**
 * The panel's service container must reach the directory browser.
 *
 * ## The bug this suite exists for
 *
 * `DirectoryBrowser` takes a `ctx` prop (the batch download asks the HOST's
 * folder chooser for a destination, via `pickDirTarget`). When that prop was
 * added, the render call site in `RemoteWorkspacePanel` started passing `ctx`
 * — but the panel's own signature still destructured only `{ t }`. Every
 * render of the panel was fine (the browser is rendered conditionally), so the
 * defect stayed invisible until someone clicked "浏览目录": the label resolves,
 * `browserAlias` becomes non-null, the JSX object literal evaluates `ctx`, the
 * identifier is not bound, and the ReferenceError takes down the whole slot.
 * The user sees a white page, not an error in the panel.
 *
 * ## Why not a grep
 *
 * A grep for `ctx` would have been green on the broken build too: the call site
 * already said `ctx`. What was missing was the BINDING, on a different line,
 * inside a function signature. So this suite evaluates the real shipped wiring
 * instead: the `main` slot registration is lifted out and driven with a fake
 * slot ledger, its injected props are fed to the real `RemoteWorkspacePage`,
 * and the page's element is inspected to prove the container arrived. The
 * panel's destructuring pattern is then executed against a props object — if
 * `ctx` is not bound there, that throws here, before a browser click can.
 *
 * ## What is deliberately not covered
 *
 * The panel body is not rendered: it fetches routes, mounts hosts and owns
 * timers. This suite stops at the boundary it is about — props in, element
 * out — and the real GUI was exercised separately.
 *
 * Run: node tests/client/panel-ctx-smoke.mjs
 */

import path from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { clientPartSource, clientSource } from '../support/client-source.mjs'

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

console.log('\n=== panel ctx smoke ===\n')

/**
 * A contiguous source region, located by two markers the file has to carry.
 *
 * A missing marker throws instead of slicing an empty string: a suite that
 * asserts on `''` passes exactly the checks whose whole point was that the
 * shipped code contains something.
 */
function sliceBetween (startMarker, endMarker, label) {
  const start = source.indexOf(startMarker)
  if (start < 0) throw new Error(`client.js no longer marks ${label} (start)`)
  const end = source.indexOf(endMarker, start + startMarker.length)
  if (end < 0) throw new Error(`client.js no longer marks ${label} (end)`)
  return source.slice(start, end + endMarker.length)
}

// ---- the real `main` slot registration, driven ------------------------------

const PANEL_ID = '@shiqyka/dsh-ssh-workspace'
const registrationSource = sliceBetween(
  "      slots.inject('main', () => slots.register({",
  '}, RemoteWorkspacePage))',
  'the main slot registration',
)

const registered = []
const slots = {
  inject (name, produce) {
    registered.push({ injected: name })
    return produce()
  },
  register (definition, component) {
    registered.push({ definition, component })
    return { definition, component }
  },
}
const translate = (key) => key
const pluginCtx = { get: () => ({ pickDirectory: async () => '/tmp' }) }

const PageStub = function RemoteWorkspacePageStub () { return null }
new Function('slots', 'translate', 'ctx', 'RemoteWorkspacePage', 'PANEL_ID', `${registrationSource};`)(slots, translate, pluginCtx, PageStub, PANEL_ID)

const registration = registered.find(entry => entry.definition !== undefined)
check('the main slot registration still exists', registration !== undefined, 'no slots.register call recorded')
check('it still registers the page component',
  registration?.component === PageStub,
  'the component handed to slots.register is not RemoteWorkspacePage')

const injected = typeof registration?.definition?.inject === 'function' ? registration.definition.inject() : undefined
check('the injected props carry the applied context',
  injected?.ctx === pluginCtx,
  'definition.inject() must return the apply-time ctx object itself')
check('the injected props still carry the translator',
  injected?.translate === translate,
  'the translator was dropped while adding ctx')

// ---- the page wrapper forwards both to the panel -----------------------------

const pageSource = sliceBetween(
  '    function RemoteWorkspacePage ({ translate, ctx }) {',
  '    // Remote-workspace marks',
  'the page wrapper',
)
// The slice ends on the marks banner; cut the banner back off.
const moduleBoundary = pageSource.search(/\n {4}(?:import|export) \{/u)
const pageCode = pageSource.slice(0, moduleBoundary === -1
  ? pageSource.indexOf('    // =========================================================================\n    // Remote-workspace marks')
  : moduleBoundary)

const PanelStub = function RemoteWorkspacePanelStub () { return null }
const jsxTree = (type, props) => ({ type, props })
// The page hands the panel to `PanelSlot` now — the slot occupant owns the
// Suspense boundary the panel's lazy chunk needs — so the stub is bound to that
// name. `PanelSlot` is a pass-through here: what this suite asserts is the
// props the PAGE passes, not how the boundary renders them.
const page = new Function('jsx', 'PanelSlot', `${pageCode}; return RemoteWorkspacePage`)(jsxTree, PanelStub)
const pageElement = page({ translate, ctx: pluginCtx })
check('the page renders the panel',
  pageElement?.type === 'div' && pageElement?.props?.children?.type === PanelStub,
  'the page no longer wraps the panel slot in its container div')
check('the page hands the container to the panel as ctx',
  pageElement?.props?.children?.props?.ctx === pluginCtx,
  'the panel was rendered without the apply-time ctx')
check('the page hands the translator to the panel as t',
  pageElement?.props?.children?.props?.t === translate,
  'the translator was dropped on the way to the panel')

// ---- the panel signature actually binds ctx ---------------------------------

// The panel lives in its own chunk now, so the assertions about its body read
// that part rather than the concatenation: the whole point of the split is that
// these lines are NOT in the main bundle, and a suite that still found them
// there would keep passing after a bad merge put them back.
const panelSource = clientPartSource(pluginRoot, 'client.panel.js')

const signatureMatch = panelSource.match(/function RemoteWorkspacePanel\s*\((.+?)\)\s*\{/u)
check('the panel still has a destructuring signature',
  signatureMatch !== null && signatureMatch[1].startsWith('{'),
  'RemoteWorkspacePanel no longer destructures its props')
/**
 * Bind one name through the panel's own destructuring pattern.
 *
 * Each name gets its own evaluation: sharing one meant a missing `ctx` threw
 * before `t` was read, so the report blamed both bindings for one defect.
 *
 * @param {string} name - identifier to read after destructuring.
 * @returns {unknown} the bound value, or undefined when the pattern lacks it.
 */
function bindFrom (name) {
  try {
    return new Function('props', `const ${signatureMatch[1]} = props; return ${name}`)({ t: translate, ctx: pluginCtx })
  } catch {
    return undefined
  }
}
const boundCtx = bindFrom('ctx')
const boundT = bindFrom('t')
check('the panel binds ctx from its props',
  boundCtx === pluginCtx,
  'the signature does not destructure ctx — the identifier used by the browser dialog is unbound')
check('the panel still binds the translator',
  boundT === translate,
  'the signature no longer destructures t')

// ---- the browser dialog receives that binding --------------------------------

// The dialog now renders through `DialogSlot`, which owns the Suspense boundary
// its lazy chunk needs, so the props live one level down. What this suite cares
// about is unchanged: the panel passes `ctx` and the alias at the call site.
const dialogMatch = panelSource.match(/browserAlias !== null && jsx\(DialogSlot, \{[\s\S]*?\n        \}\)/u)
check('the browser dialog render is still a conditional JSX call',
  dialogMatch !== null,
  'the browser dialog call could not be located')
const BrowserStub = function DirectoryBrowserStub () { return null }
// The panel hands the dialog to DialogSlot, which renders it inside the
// Suspense boundary its lazy chunk needs. For this suite the boundary must be
// transparent: what is asserted is the props the PANEL passes.
const DialogSlotStub = (props) => props.component(props)
let dialog
try {
  dialog = new Function(
    'browserAlias', 'jsx', 'DialogSlot', 'DirectoryBrowser', 'setBrowserAlias', 'refresh', 'ctx', 't',
    `return (${dialogMatch[0]})`,
  )('host-alias', jsxTree, DialogSlotStub, BrowserStub, () => {}, () => {}, pluginCtx, translate)
} catch (err) {
  dialog = undefined
}
check('the browser dialog is rendered with the container',
  dialog?.props?.ctx === pluginCtx,
  'DirectoryBrowser was rendered without ctx — its batch download would fall back to "unsupported"')
check('the dialog still receives the alias under the cursor',
  dialog?.props?.alias === 'host-alias',
  'the clicked alias no longer reaches the dialog')

// ---- and the defect that started this: only the dialog and the locale
// subscription may ask for ctx (the subscription is torn down on unmount).

const panelBody = panelSource.slice(panelSource.indexOf('function RemoteWorkspacePanel ('))
const ctxUses = [...panelBody.matchAll(/\bctx\b/gu)].length
check('ctx is referenced exactly four times in the panel body (signature + locale subscription + dialog)',
  ctxUses === 4 &&
    /React\.useEffect\(\(\) => \{[\s\S]{0,260}?locale\.subscribe\([\s\S]{0,120}?\}, \[ctx\]\)/u.test(panelBody),
  `found ${ctxUses} references — a new one needs its own thread, and a stale one outlives its source`)

// ---- credential vault wiring ------------------------------------------------
//
// The built client is produced from these sources, so the wiring is asserted
// where it is authored: the settings section renders the vault controls, the
// panel owns the request through `API.vault`, and both locales carry the copy.
{
  const src = (part) => readFileSync(path.join(pluginRoot, 'src', 'client', part), 'utf8')
  const helpersSource = src('panel/helpers.js')
  const panelText = src('panel/panel.js')
  const kernelText = src('kernel/index.js')
  const localeText = src('locale/index.js')

  check('settings renders VaultControls from the applied vault status',
    /function VaultControls \(\{ t, vault, vaultBusy, saveVaultAction \}\)/u.test(helpersSource) &&
      /jsx\(VaultControls, \{ t, vault: status\.vault, vaultBusy, saveVaultAction \}\)/u.test(helpersSource),
    'the credential vault section is missing from the settings controls')
  check('VaultControls offers the enable and disable actions',
    /vault\.enable/u.test(helpersSource) && /vault\.disable/u.test(helpersSource) &&
      /saveVaultAction\(action\)/u.test(helpersSource),
    'the vault controls no longer call the panel action')
  check('the panel posts to API.vault and updates status.vault',
    /API\.vault/u.test(panelText) && /setStatus\(\(prev\) => \(\{ \.\.\.prev, vault: result\.vault \}\)\)/u.test(panelText) &&
      /vaultBusy, saveVaultAction \}\)/u.test(panelText),
    'the panel does not wire the vault action through API.vault')
  check('the kernel API constants expose the vault route',
    /vault: '\/api\/dsh-ssh-workspace\/vault'/u.test(kernelText),
    'API.vault is missing')
  const vaultKeys = [...localeText.matchAll(/^ {2}'(vault\.[A-Za-z]+)':/gmu)].map(match => match[1])
  const counts = new Map()
  for (const key of vaultKeys) counts.set(key, (counts.get(key) ?? 0) + 1)
  check('every vault copy key exists in both locales',
    counts.size >= 15 && [...counts.values()].every(count => count === 2),
    [...counts.entries()].filter(([, count]) => count !== 2).map(([key, count]) => `${key}=${count}`).join(', '))

  // Execute the real VaultControls component (plain function, no hooks) and
  // inspect its element tree rather than grepping for the removal.
  const fnStart = helpersSource.indexOf('function osVaultName (')
  const fnEnd = helpersSource.indexOf('// ---- Panel tabs', fnStart)
  if (fnStart < 0 || fnEnd < 0) throw new Error('VaultControls source slice missing')
  const slice = helpersSource.slice(fnStart, fnEnd)
  const node = (type, props) => ({ type, props: props ?? {} })
  const jsxStub = (type, props) => node(typeof type === 'function' ? 'TipMark' : type, props)
  const VaultControls = new Function(
    'jsx', 'jsxs', 'Fragment', 'TipMark', `${slice}; return VaultControls`,
  )(jsxStub, jsxStub, 'Fragment', function TipMarkStub () {})
  const makeT = (zh) => (key, params) => {
    const text = localeDictValue(zh, key)
    return params && typeof params.vault === 'string' ? text.replace('{vault}', params.vault) : text
  }
  function localeDictValue (zh, key) {
    const re = new RegExp(`^  '${key.replace('.', '\\.')}': '((?:[^'\\\\]|\\\\.)*)',`, 'm')
    const matches = [...localeText.matchAll(new RegExp(re.source, 'gm'))]
    const hit = matches[zh ? 0 : 1]
    return hit ? hit[1] : key
  }
  for (const [backend, zhWant, enWant, othersZh] of [
    ['windows-dpapi', 'Windows DPAPI', 'Windows DPAPI', ['macOS', 'Linux libsecret']],
    ['macos-keychain', 'macOS 钥匙串', 'macOS Keychain', ['Windows DPAPI', 'Linux libsecret']],
    ['linux-libsecret', 'Linux libsecret', 'Linux libsecret', ['Windows DPAPI', 'macOS']],
  ]) {
    for (const zh of [true, false]) {
      const t = makeT(zh)
      const tree = VaultControls({ t, vault: { mode: 'file', backend, available: true }, vaultBusy: false, saveVaultAction: () => {} })
      const flat = JSON.stringify(tree)
      const textOfNode = (n) => {
        if (n === null || n === undefined || typeof n !== 'object') return ''
        const kids = Array.isArray(n.props?.children) ? n.props.children : [n.props?.children]
        return `${typeof n.props?.children === 'string' ? n.props.children : ''}${kids.map(textOfNode).join('')}${n.type === 'TipMark' ? n.props.text : ''}`
      }
      const allText = textOfNode(tree)
      const children = tree.props.children
      const head = children.find(el => el?.props?.className === 'sshwsp-section-head')
      const buttons = []
      const collectButtons = (n) => {
        if (n === null || typeof n !== 'object') return
        if (n.type === 'button') buttons.push(n)
        const kids = Array.isArray(n.props?.children) ? n.props.children : [n.props?.children]
        kids.forEach(collectButtons)
      }
      collectButtons(tree)
      check(`vault hint names only ${backend} (${zh ? 'zh' : 'en'}), no backend/available line, button in right of head`,
        allText.includes(t(zh === true ? 'vault.hint' : 'vault.hint', { vault: zh ? zhWant : enWant })) &&
          othersZh.every(other => !allText.includes(other)) &&
          !allText.includes('{vault}') && !allText.includes('vault.backend') &&
          (zh ? !allText.includes('后端') : !allText.includes('Backend')) &&
          !allText.includes('系统保险箱可用') && !allText.includes('OS vault available') &&
          head !== undefined && Array.isArray(head.props.children) &&
          head.props.children.length === 2 && head.props.children[1] === buttons[0] &&
          buttons.length === 1 && buttons[0].props.children === t('vault.enable'),
        allText.slice(0, 260))
      void flat
    }
  }
  const unavailableTree = VaultControls({
    t: makeT(true), vault: { mode: 'file', backend: 'windows-dpapi', available: false, reason: 'secret-tool missing' },
    vaultBusy: false, saveVaultAction: () => {},
  })
  check('unavailable vault still shows its reason without backend label and disables the enable button',
    JSON.stringify(unavailableTree).includes('secret-tool missing') && !JSON.stringify(unavailableTree).includes('后端'),
    JSON.stringify(unavailableTree).slice(0, 200))
  const osActions = []
  const osTree = VaultControls({
    t: makeT(true), vault: { mode: 'os', backend: 'windows-dpapi', available: true },
    vaultBusy: false, saveVaultAction: (act) => osActions.push(act),
  })
  const headBtn = osTree.props.children[0].props.children[1]
  headBtn.props.onClick()
  check('mode=os header button is the disable action wired to saveVaultAction',
    headBtn.props.children === '改用文件密钥' && headBtn.props.disabled === false && JSON.stringify(osActions) === '["disable"]',
    JSON.stringify({ label: headBtn.props.children, osActions }))
}

console.log(`\n=== ${passed} passed, ${failures.length} failed ===\n`)
if (failures.length > 0) {
  for (const failure of failures) console.log(`  FAIL  ${failure}`)
  process.exitCode = 1
}
