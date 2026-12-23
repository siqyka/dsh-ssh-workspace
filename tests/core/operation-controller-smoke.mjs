/**
 * One dialog's async work must not be able to paint over the next dialog's.
 *
 * The failure this pins is not a crash. A row action runs `onSubmit`, the user
 * closes the dialog and opens another one, and the first request settles later.
 * Its `finally` then re-enables buttons — on a dialog that no longer exists — or
 * its error branch writes a message into the NEW dialog's error line, so the
 * second action appears to have failed at something it never did. Nothing throws;
 * the UI just quietly shows the wrong state, and the wrong state is attributed to
 * the wrong operation.
 *
 * `createOperationController()` is the boundary that makes "I am still the
 * operation the user is looking at" answerable. These checks exercise the real
 * implementation, lifted out of the kernel rather than re-typed, and then guard
 * the wiring: a handler that forgets `isCurrent()` after an `await` is the shape
 * of the bug, so its absence is checked structurally.
 *
 * Run: node tests/core/operation-controller-smoke.mjs
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { clientPartSource, clientRegion } from '../support/client-source.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '../..')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== operation controller smoke ===\n')

// The real function, with whatever it closes over, evaluated as it ships.
const lifted = clientRegion(pluginRoot, {
  start: 'function createOperationController () {',
  end: 'const PANEL_ID',
  text: clientPartSource(pluginRoot, 'client.kernel.js'),
})
if (lifted === '') {
  console.log('  FAIL  createOperationController() was not found in the kernel chunk')
  console.log('\n=== 0 passed, 1 failed ===\n')
  process.exit(1)
}
const createOperationController = new Function(`${lifted}; return createOperationController`)()

// --- one dialog at a time -------------------------------------------------
{
  const controller = createOperationController()
  const first = controller.begin()
  check('the first operation is current', first.isCurrent() === true)

  const second = controller.begin()
  check('opening the next operation invalidates the previous one', first.isCurrent() === false)
  check('the newest operation is current', second.isCurrent() === true)
  check('the two operations have different identities', first.id !== second.id, `${first.id} vs ${second.id}`)
}

// --- the signal is the same boundary --------------------------------------
{
  const controller = createOperationController()
  const first = controller.begin()
  check('an operation carries a signal', first.signal !== undefined && first.signal !== null)
  check('the signal starts unaborted', first.signal.aborted === false)

  controller.begin()
  check('opening the next operation aborts the previous request', first.signal.aborted === true)
}

// --- end() is not cancel() ------------------------------------------------
{
  const controller = createOperationController()
  const operation = controller.begin()
  operation.end()

  check('end() does not invalidate the operation that ended',
    operation.isCurrent() === true,
    'a finished operation is still the current one until something replaces it')
}

{
  // A STALE handle must not clear the current operation's abort controller:
  // that is how one dialog's cleanup would silently disarm another's cancel.
  const controller = createOperationController()
  const stale = controller.begin()
  const fresh = controller.begin()
  stale.end()

  check('a stale end() leaves the current operation current', fresh.isCurrent() === true)
  check('a stale end() does not abort the current operation', fresh.signal.aborted === false)
  // ...and the check above is not enough on its own: clearing the controller's
  // reference does not abort anything, it only makes the NEXT cancel() a no-op.
  // That is the damage, so it is what gets asserted.
  controller.cancel()
  check('cancel() still reaches the current operation after a stale end()',
    fresh.signal.aborted === true,
    'a stale finally disarmed the cancel button')
}

// --- cancel() invalidates without opening a new one -----------------------
{
  const controller = createOperationController()
  const operation = controller.begin()
  controller.cancel()

  check('cancel() invalidates the open operation', operation.isCurrent() === false)
  check('cancel() aborts the in-flight request', operation.signal.aborted === true)

  const next = controller.begin()
  check('an operation opened after cancel() is current', next.isCurrent() === true)
}

// --- the wiring: every post-await path asks before touching the UI --------
//
// The component cannot be rendered here (no DOM, no React), so this half is
// structural. It is still worth asserting, because the bug is a MISSING
// statement: the controller can be perfect and the dialog still writes into the
// wrong one if a handler forgets the check after its first `await`.
{
  const bundle = clientPartSource(pluginRoot, 'client.js')
  const start = bundle.indexOf('function openRowActionDialog (')
  const end = bundle.indexOf('\n    }', bundle.indexOf('backdrop.addEventListener', start))
  const dialog = start < 0 ? '' : bundle.slice(start, end < 0 ? bundle.length : end)

  check('the row action dialog was found', dialog !== '', String(start))

  const runStart = dialog.indexOf('const run = async () => {')
  const run = runStart < 0 ? '' : dialog.slice(runStart)
  check('the submit handler was found', run !== '', String(runStart))

  const afterAwait = run.indexOf('await options.onSubmit(')
  const guard = run.indexOf('if (!isCurrent()) return', afterAwait)
  check('the submit handler re-checks identity after awaiting',
    afterAwait >= 0 && guard > afterAwait,
    'a handler that paints after its await is the shape of this bug')

  check('the busy state is only cleared by the operation that still owns the dialog',
    /finally \{\s*\n\s*if \(isCurrent\(\)\) \{/u.test(run),
    'a stale finally that re-enables buttons targets a dialog the user already left')

  check('the error line refuses to paint for a stale operation',
    /const showError = \(text\) => \{\s*\n\s*if \(!isCurrent\(\)\) return/u.test(dialog))

  check('the operation is created through the controller, not ad hoc',
    /createOperationController\(\)/u.test(dialog) && !/let current = 0/u.test(dialog))
}

console.log(`\n=== ${passed} passed, ${failures} failed ===\n`)
if (failures > 0) process.exit(1)
