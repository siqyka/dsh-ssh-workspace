/**
 * The directory-flow holes must keep working across DSH's picker compositions.
 *
 * DSH ≤ 0.2.2: the browse package occupied `sidebar.workspaces.directoryFlow`
 * and `conversation.hero.workspace.directoryFlow` directly with
 * `BrowseDirectoryFlow`; this plugin's `resolveBrowseFlow()` found it by package
 * name / component name and rendered it.
 *
 * DSH ≥ 0.2.3: the browse package no longer occupies the hole. The adaptive
 * picker registers the `directory.browser` factory and puts one forwarder,
 * `DirectoryFlowOutlet`, in each hole. The old detection found nothing, the
 * local branch fell back to `pick()` -> `directoryPicker.pick()`, and on a
 * browse-only deployment (headless Linux, no zenity/kdialog) that call fails
 * with "directory-picker/unavailable" — while the working in-app browser was
 * hidden behind this plugin's -100 occupant.
 *
 * The fix: the local branch renders the shipped `directory.browser` factory
 * through the standard `renderFactorySlot` prop whenever the hole's occupant is
 * a forwarder. These checks pin both compositions, the fallbacks, and the
 * wiring between kernel -> FlowSlot -> AddWorkspaceFlow.
 *
 * Run: node tests/directory-flow-compat-smoke.mjs
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')

const kernelSource = readFileSync(path.join(pluginRoot, 'lib/client/client.kernel.js'), 'utf8')
const clientSource = readFileSync(path.join(pluginRoot, 'lib/client/client.js'), 'utf8')
const flowSource = readFileSync(path.join(pluginRoot, 'lib/client/client.add-workspace.js'), 'utf8')

let passed = 0
let failures = 0
function check (name, condition, detail) {
  if (condition) {
    passed += 1
    console.log(`  PASS  ${name}`)
  } else {
    failures += 1
    console.log(`  FAIL  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== directory flow compatibility smoke ===\n')

// ---------------------------------------------------------------------------
// 1. The forwarder detector, driven against raw slot entries
// ---------------------------------------------------------------------------
console.log('[the forwarder detector]')
{
  // Slice the function out of the kernel the way the Host loads it.
  const start = kernelSource.indexOf('    function hasForwardingDirectoryFlow (ctx, hole) {')
  const end = kernelSource.indexOf('\n    }\n', start)
  check('the kernel defines hasForwardingDirectoryFlow', start >= 0 && end > start)
  const body = kernelSource.slice(start, end + 6)

  const hasForwardingDirectoryFlow = new Function(
    `${body}; return hasForwardingDirectoryFlow`,
  )()

  const outlet = function DirectoryFlowOutlet () {}
  const browse = function BrowseDirectoryFlow () {}
  const native = function NativeDirectoryFlow () {}
  const mine = function FlowSlot () {}
  const markedOutlet = function DirectoryFlowOutlet () {}
  markedOutlet.sshwspFlowSlot = true

  check('a DirectoryFlowOutlet occupant counts as a forwarder',
    hasForwardingDirectoryFlow({ slots: { entries: () => [{ component: outlet }] } }, 'sidebar.workspaces.directoryFlow') === true)
  check('a marked self occupant named DirectoryFlowOutlet is still skipped',
    hasForwardingDirectoryFlow({ slots: { entries: () => [{ component: markedOutlet }] } }, 'h') === false)
  check('the plugin own FlowSlot beside the shipped outlet still counts the shipped one',
    hasForwardingDirectoryFlow({ slots: { entries: () => [{ component: mine }, { component: outlet }] } }, 'h') === true)
  check('a BrowseDirectoryFlow occupant does not (legacy composition)',
    hasForwardingDirectoryFlow({ slots: { entries: () => [{ component: browse }] } }, 'h') === false)
  check('a NativeDirectoryFlow occupant does not',
    hasForwardingDirectoryFlow({ slots: { entries: () => [{ component: native }] } }, 'h') === false)
  check('this plugin own FlowSlot does not',
    hasForwardingDirectoryFlow({ slots: { entries: () => [{ component: mine }] } }, 'h') === false)
  check('an empty hole is not a forwarder',
    hasForwardingDirectoryFlow({ slots: { entries: () => [] } }, 'h') === false)
  check('a missing entries() or slots is not a forwarder',
    hasForwardingDirectoryFlow({}, 'h') === false &&
    hasForwardingDirectoryFlow({ slots: { entries: () => { throw new Error('gone') } } }, 'h') === false)

  check('the kernel exports it for the bundle',
    kernelSource.includes('hasForwardingDirectoryFlow,') && kernelSource.includes('      hasForwardingDirectoryFlow,'))
}

// ---------------------------------------------------------------------------
// 2. The wiring: kernel -> FlowSlot inject -> AddWorkspaceFlow
// ---------------------------------------------------------------------------
console.log('\n[the wiring across the three chunks]')
{
  check('the bundle binds the kernel export',
    clientSource.includes('hasForwardingDirectoryFlow, resolveBrowseFlow, resolveComposerTarget'))
  check('the flow injector exposes forwarder() for its own hole',
    /forwarder: \(\) => hasForwardingDirectoryFlow\(ctx, hole\)/u.test(clientSource))
  check('this plugin registration marks itself so it is never mistaken for the shipped flow',
    clientSource.includes('FlowSlot.sshwspFlowSlot = true'))
  check('AddWorkspaceFlow receives forwarder and renderFactorySlot',
    flowSource.includes('localFlow, forwarder, renderFactorySlot, t })'))
  check('the local branch accepts the forwarding path before calling pick()',
    /handleLocal = async \(\) => \{[\s\S]*?if \(viaFactory\) \{[\s\S]*?setMode\('local'\)/u.test(flowSource))
  check('the local branch renders the composed directory.browser factory',
    /renderFactorySlot\(\s*'directory\.browser'/u.test(flowSource))
  check('...passing the owner conversation callbacks through unchanged',
    /'directory\.browser',\s*\n\s*\{ open: true, busy, onPicked, onCancel, onError \}/u.test(flowSource))
  check('the legacy direct-browse path still renders its component',
    flowSource.includes('React.createElement(browse.component'))
  check('the pick() fallback still exists for deployments with neither',
    flowSource.includes('await pick()'))
  check('the factory path requires renderFactorySlot (an older Host has none)',
    flowSource.includes("typeof renderFactorySlot === 'function'"))
}

// ---------------------------------------------------------------------------
// 3. The structure of the local branch as shipped
// ---------------------------------------------------------------------------
console.log('\n[the local branch structure]')
{
  const branch = flowSource.slice(
    flowSource.indexOf('const handleLocal = async () => {'),
    flowSource.indexOf('if (!open) return null'),
  )
  const order = ['localFlow() !== null', 'if (viaFactory)', 'await pick()']
  const positions = order.map(marker => branch.indexOf(marker))
  check('handleLocal tries the installed browse flow, then the factory, then pick()',
    positions.every(position => position >= 0) &&
      positions[0] < positions[1] && positions[1] < positions[2],
    JSON.stringify(positions))
  check('the factory branch sets mode local without calling pick()',
    /if \(viaFactory\) \{\s*\n\s*setMode\('local'\)\s*\n\s*return\s*\n\s*\}/u.test(branch))
  check('viaFactory requires both a forwarding occupant and renderFactorySlot',
    flowSource.includes("typeof forwarder === 'function' && forwarder() === true") &&
      flowSource.includes("typeof renderFactorySlot === 'function'"))
  check('the rendered factory receives the owner conversation callbacks',
    flowSource.includes("{ open: true, busy, onPicked, onCancel, onError }") &&
      flowSource.includes("'directory.browser'"))
  check('the direct-browse render keeps forward compatibility (onError passed)',
    /React\.createElement\(browse\.component, \{[\s\S]*?onError,\s*\}\)/u.test(flowSource))
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
