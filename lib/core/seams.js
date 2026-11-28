/**
 * Install one Host seam, record what happened, and refuse an unverified shape.
 *
 * This is the one place a `patch-*.js` is put onto a live service. It exists as
 * a module rather than as a closure in `lib/index.js` for one reason: the rules
 * below are the thing worth testing, and a closure can only be tested through a
 * whole plugin activation.
 *
 * ## Three fates, and now a fourth fact
 *
 * - the service is not mounted at all → `absent`, ordinary in a composition
 *   that simply does not use that capability;
 * - the service is there and the wrapper installs → `installed`;
 * - the service is there but the install `throw`s → `failed`. Left alone, that
 *   throw escapes the `ctx.inject` callback and becomes a plugin ACTIVATION
 *   error, so one renamed Host method takes the whole plugin down instead of
 *   costing the one feature it backs;
 * - **the service is there, the method exists, and its SHAPE is different** →
 *   also `failed`, and this is the case that used to report `installed`. A
 *   method can keep its name while losing the argument this plugin relies on
 *   (see `lib/core/host-shapes.js`), and "the wrapper went on" is not evidence
 *   that it will work.
 *
 * ## Why the probe runs BEFORE the install
 *
 * The patch replaces the very method a shape describes — `fs.writeText`,
 * `sandbox.confine`. Probing after the wrapper is on would read OUR rest-arg
 * function and report a shape that says nothing about the Host. Probing before
 * also means a shape mismatch leaves nothing to uninstall: the seam was never
 * touched. (A throw DURING the install is a different case — a loop that dies
 * half-way can leave half a patch — and that is what `onFailedInstall` is for.)
 *
 * @module @shiqyka/dsh-ssh-workspace/seams
 */

import { probeShapes } from './host-shapes.js'

/**
 * @typedef {object} SeamInstallation
 * @property {object} engine - the engine holding `seams` and the diagnostics ring.
 * @property {object} [logger] - a Cordis logger, when available.
 * @property {string} id - the seam id (`PATCH-fs`, …), also the shape table's `seam`.
 * @property {string} absent - one sentence for "this composition does not have it".
 * @property {() => any} install - performs the installation; returns the router,
 *   or `undefined` when the service is absent.
 * @property {string[]} [shapes] - shape keys this seam depends on.
 * @property {((service: string) => any)|any} [resolve] - `ctx.get`-shaped resolver
 *   for the services the shapes live on.
 * @property {() => void} [onFailedInstall] - best-effort cleanup after the
 *   install threw, so a half-installed wrapper does not survive a `failed` seam.
 */

/**
 * Run one seam installation.
 *
 * Never throws: a failure is recorded on the engine (which is what the status
 * tool, the panel and the diagnosis report read) and degrades to `undefined`,
 * exactly like an absent service.
 *
 * @param {SeamInstallation} options - see {@link SeamInstallation}.
 * @returns {any} the router, or `undefined` when nothing was installed.
 */
export function installSeam ({ engine, logger, id, absent, install, shapes = [], resolve, onFailedInstall }) {
  let verified = ''
  if (shapes.length > 0) {
    const verdict = probeShapes(shapes, resolve)
    if (!verdict.ok) {
      // Not installed, not "installed anyway": the difference is the whole
      // point of the table. The detail names the shape, the expectation and
      // what was actually found, so the reader can tell a moved argument from
      // an unreadable source.
      engine.noteSeam(id, 'failed', verdict.detail)
      logger?.warn?.(`ssh-workspace: ${id} was not installed: ${verdict.detail}`)
      return undefined
    }
    verified = `shape ok: ${shapes.join(', ')}`
  }

  try {
    const router = install()
    if (router === undefined) {
      engine.noteSeam(id, 'absent', absent)
      return undefined
    }
    engine.noteSeam(id, 'installed', verified)
    return router
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    if (typeof onFailedInstall === 'function') {
      try {
        onFailedInstall()
      } catch { /* a cleanup failure must not replace the original reason */ }
    }
    engine.noteSeam(id, 'failed', detail)
    logger?.warn?.(`ssh-workspace: ${id} could not be installed: ${detail}`)
    return undefined
  }
}
