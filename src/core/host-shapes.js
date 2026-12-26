/**
 * The Host shapes this plugin attaches to, in one table.
 *
 * ## The failure this exists for
 *
 * Every `patch-*.js` reaches into a live Host service it does not own. Until
 * this table existed, a seam could only report three things: the service is not
 * mounted (`absent`), the wrapper installed (`installed`), or the install threw
 * (`failed`). The third state caught a RENAMED or REMOVED method, because the
 * install calls it. It could not catch the one that matters most:
 *
 *     the method is still called `writeText`, still exists, but the
 *     `sandboxPolicy` is no longer its 5th argument.
 *
 * That installs fine and reports `installed` while the feature it backs is
 * broken — a mode gate that silently reads `undefined` and falls back to the
 * deployment default. Every other shape in this table is the same kind of
 * dependency: a parameter POSITION, an arity, a container type.
 *
 * So each seam declares the shape keys it needs, and {@link probeShapes} reads
 * them at install time. Only a PROVEN mismatch refuses the install; a shape the
 * probe cannot read installs and is published as `installed` with a
 * `shape unverified:` detail. That split is not a softening of the rule — it is
 * the rule. "The 5th argument is gone" and "I could not see the argument list"
 * are different facts, and the first one used to be the only one this table
 * could act on.
 *
 * ## Why "unreadable" is a real state here
 *
 * Cordis hands services out through a traceable proxy: every method is a
 * `Proxy` whose `apply` trap records the calling context. A proxy has no source
 * text — `Function.prototype.toString` answers `function () { [native code] }`
 * for a perfectly ordinary class method — while `.length` still forwards to the
 * target. So the arity reader has two tiers (see {@link declaredParameters}):
 * exact when the source is readable, and `.length` as a LOWER BOUND when it is
 * not. A lower bound at or above the requirement proves the position exists; a
 * lower bound below it proves nothing (the missing parameters may be defaults),
 * which is `unprobeable` rather than `mismatch`.
 *
 * ## Constraints that shaped the table
 *
 * - **Probes are pure reads.** A shape is judged from the function object
 *   (arity, `typeof`, `instanceof`), never by calling it: calling `writeText`
 *   to test it would write a file, and calling `confine` would confine
 *   something.
 * - **One table, one minimum shape.** Entries describe the OLDEST Host this
 *   package supports (the `peerDependencies` floor), never the union of
 *   versions. A newer Host must be a superset; if it is not, the seam has to
 *   change, and that is a real finding rather than a table edit.
 * - **It is shared.** `tests/peer-stubs.mjs` generates its stand-in method
 *   signatures FROM this table, and `tests/core/host-shapes-smoke.mjs` drives every
 *   entry in all three states. A shape added here is exercised by both without
 *   another edit — the stub cannot drift from the Host claim it stands for.
 *
 * @module @shiqyka/dsh-ssh-workspace/host-shapes
 */

/**
 * The three verdicts a single shape can produce.
 *
 * `unprobeable` is deliberately NOT folded into `mismatch`: "the shape is
 * different" and "I could not look at it" send a reader to different places,
 * and the whole point of the table is to stop the second one reading as success.
 *
 * @type {Readonly<Record<string, string>>}
 */
export const SHAPE_STATE = Object.freeze({
  ok: 'ok',
  mismatch: 'mismatch',
  unprobeable: 'unprobeable',
})

/**
 * Split a parameter list on its top-level commas.
 *
 * A parameter list can contain commas that do not separate parameters:
 * defaults (`opts = { a: 1, b: 2 }`), destructuring, nested calls, and strings.
 * Splitting naively counts those and reports an arity the Host does not have.
 *
 * @param {string} text - the text between the parentheses.
 * @returns {string[]} the top-level pieces.
 */
function splitParameters (text) {
  const pieces = []
  let current = ''
  let depth = 0
  let quote = null
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (quote !== null) {
      current += character
      if (character === '\\') { index += 1; current += text[index] ?? ''; continue }
      if (character === quote) quote = null
      continue
    }
    if (character === "'" || character === '"' || character === '`') { quote = character; current += character; continue }
    if (character === '(' || character === '[' || character === '{') depth += 1
    if (character === ')' || character === ']' || character === '}') depth -= 1
    if (character === ',' && depth === 0) { pieces.push(current); current = ''; continue }
    current += character
  }
  if (current.trim() !== '' || pieces.length > 0) pieces.push(current)
  return pieces.map(piece => piece.trim()).filter(piece => piece !== '')
}

/**
 * How many parameters a function DECLARES, from its source text.
 *
 * `Function.prototype.length` is not enough: a parameter with a default value
 * does not count towards it, so `writeText (target, content, expected, signal,
 * sandboxPolicy = {})` reports 4 while the 5th argument is exactly the one this
 * plugin passes. Rest parameters are the other end: `(...args)` reports 0 and
 * the declared count is unknowable, which is honestly `null` here — the caller
 * reports `unprobeable` instead of guessing.
 *
 * @param {unknown} fn - the function to inspect.
 * @returns {number|null} the declared parameter count, or null when the source
 *   text cannot answer (native code, rest parameters, arrow without parens is
 *   handled, anything else unexpected).
 */
export function parameterCount (fn) {
  if (typeof fn !== 'function') return null
  let source
  try {
    source = Function.prototype.toString.call(fn)
  } catch {
    return null
  }
  if (typeof source !== 'string' || source === '' || source.includes('[native code]')) return null
  // `x => …` has no parameter parentheses; the first `(` in the source belongs
  // to the body, and parsing that as a signature would count the call's args.
  if (/^(?:async\s+)?[A-Za-z_$][\w$]*\s*=>/u.test(source)) return 1
  const open = source.indexOf('(')
  if (open < 0) return null
  let depth = 0
  let quote = null
  let close = -1
  for (let index = open; index < source.length; index += 1) {
    const character = source[index]
    if (quote !== null) {
      if (character === '\\') { index += 1; continue }
      if (character === quote) quote = null
      continue
    }
    if (character === "'" || character === '"' || character === '`') { quote = character; continue }
    if (character === '(') depth += 1
    else if (character === ')') {
      depth -= 1
      if (depth === 0) { close = index; break }
    }
  }
  if (close < 0) return null
  const inner = source.slice(open + 1, close).trim()
  if (inner === '') return 0
  const parameters = splitParameters(inner)
  // `(...args)` declares an unknown number of parameters. Reporting the one
  // seen token would turn "cannot tell" into "exactly one", which is the kind
  // of confident wrong answer this table exists to avoid.
  if (parameters.some(parameter => parameter.startsWith('...'))) return null
  return parameters.length
}

/**
 * What a shape probe may conclude about a method's parameter list.
 *
 * `exact` matters to the caller: with an exact count, "fewer than required" is a
 * mismatch; with a lower bound it is merely unknown, because the parameters
 * that did not count may be defaults (`(a, b, c = 1)` has length 2 and an exact
 * count of 3).
 *
 * @typedef {object} DeclaredParameters
 * @property {number} count - declared parameters (exact) or a lower bound.
 * @property {boolean} exact - whether `count` is the declared count itself.
 */

/**
 * Read a method's parameter shape, tolerating a proxied Host.
 *
 * The Host is composed by Cordis, which wraps every service method in a Proxy
 * with an `apply` trap. `Function.prototype.toString` on such a proxy reports
 * `[native code]`, so {@link parameterCount} returns `null` for methods whose
 * source is perfectly ordinary — which is every method of every live Host
 * service. Refusing to install on that evidence alone would turn a healthy
 * plugin off (and did: every seam reported `shape unprobeable`, nothing was
 * installed, and creating a session in a remote workspace failed at the Host's
 * own `mkdir`).
 *
 * So the readable source is tier one, and `.length` is tier two. `.length` never
 * EXCEEDS the declared count (a default or rest stops the counter), which makes
 * "length >= required" a proof and "length < required" only a hint. That is
 * exactly what `exact: false` tells the verdict logic.
 *
 * @param {unknown} fn - the method to inspect.
 * @returns {DeclaredParameters|null} the shape, or null when only a rest
 *   parameter is visible (its count is genuinely unknowable).
 */
export function declaredParameters (fn) {
  if (typeof fn !== 'function') return null
  const exact = parameterCount(fn)
  if (exact !== null) return { count: exact, exact: true }
  // A rest-only signature reports length 0, and 0 is a true lower bound — the
  // caller will report `unprobeable`, which is the honest answer.
  return { count: typeof fn.length === 'number' ? fn.length : 0, exact: false }
}

/**
 * One declared shape.
 *
 * @typedef {object} HostShape
 * @property {string} service - the Cordis service the shape lives on; the
 *   caller resolves it (`ctx.get(service)`) and hands it to `probe`.
 * @property {(service: any) => any} probe - a PURE read: return the value to
 *   judge, or `null`/`undefined` when the source cannot answer.
 * @property {(value: any) => boolean} expect - the judgement, expressed as the
 *   rule rather than as a comparison inside the probe (so a failure message can
 *   name the rule).
 * @property {string} detail - what the shape must be, in one sentence.
 * @property {string} seam - the seam id this key is declared by (see
 *   `lib/index.js`); used to check the table against the installer.
 * @property {{package: string, export: string, method: string, arity: number}} [stub]
 *   - how `tests/peer-stubs.mjs` generates the stand-in with the same signature.
 */

/**
 * Every Host shape a seam declares.
 *
 * Keys are `<service>.<method>.<what the position means>` so a failure names the
 * exact claim. Order is the installation order, and it is checked.
 *
 * @type {Readonly<Record<string, HostShape>>}
 */
export const HOST_SHAPES = Object.freeze({
  // --- ctx.fs (PATCH-fs) ----------------------------------------------------
  //
  // The write-family methods are the places the sandbox mode crosses the seam:
  // `remote-fs.js` forwards the last argument to the local backend for a local
  // path. A Host that drops it makes every local write in a read-only session
  // go through an UNGATED backend — the mode gate would still say "denied" in
  // its own tests, because nothing tests the forwarding position.
  'fs.writeText.sandboxPolicy': {
    service: 'fs',
    probe: (fs) => declaredParameters(fs?.writeText),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 5,
    detail: 'ctx.fs.writeText must accept the sandbox policy as its 5th argument',
    seam: 'PATCH-fs',
    stub: { package: '@deepseek-ai/dsh-fs', export: 'FileSystem', method: 'writeText', arity: 5 },
  },
  'fs.editText.sandboxPolicy': {
    service: 'fs',
    probe: (fs) => declaredParameters(fs?.editText),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 5,
    detail: 'ctx.fs.editText must accept the sandbox policy as its 5th argument',
    seam: 'PATCH-fs',
    stub: { package: '@deepseek-ai/dsh-fs', export: 'FileSystem', method: 'editText', arity: 5 },
  },
  'fs.writeBytes.sandboxPolicy': {
    service: 'fs',
    probe: (fs) => declaredParameters(fs?.writeBytes),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 5,
    detail: 'ctx.fs.writeBytes must accept the sandbox policy as its 5th argument',
    seam: 'PATCH-fs',
    stub: { package: '@deepseek-ai/dsh-fs', export: 'FileSystem', method: 'writeBytes', arity: 5 },
  },
  'fs.patchText.sandboxPolicy': {
    service: 'fs',
    probe: (fs) => declaredParameters(fs?.patchText),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 5,
    detail: 'ctx.fs.patchText must accept the sandbox policy as its 5th argument',
    seam: 'PATCH-fs',
    stub: { package: '@deepseek-ai/dsh-fs', export: 'FileSystem', method: 'patchText', arity: 5 },
  },
  'fs.deleteFile.sandboxPolicy': {
    service: 'fs',
    probe: (fs) => declaredParameters(fs?.deleteFile),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 4,
    detail: 'ctx.fs.deleteFile must accept the sandbox policy as its 4th argument',
    seam: 'PATCH-fs',
    stub: { package: '@deepseek-ai/dsh-fs', export: 'FileSystem', method: 'deleteFile', arity: 4 },
  },
  'fs.moveFile.sandboxPolicy': {
    service: 'fs',
    probe: (fs) => declaredParameters(fs?.moveFile),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 5,
    detail: 'ctx.fs.moveFile must accept the sandbox policy as its 5th argument',
    seam: 'PATCH-fs',
    stub: { package: '@deepseek-ai/dsh-fs', export: 'FileSystem', method: 'moveFile', arity: 5 },
  },
  // `resolve`/`lstat` are routed on a PATH STRING, and a relative one inherits
  // its remote identity from `opts.cwd` — the 2nd argument. A one-argument
  // `resolve(target)` would make every relative remote path look local.
  'fs.resolve.cwd': {
    service: 'fs',
    probe: (fs) => declaredParameters(fs?.resolve),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 2,
    detail: 'ctx.fs.resolve must accept its options (the cwd a relative path resolves against) as its 2nd argument',
    seam: 'PATCH-fs',
    stub: { package: '@deepseek-ai/dsh-fs', export: 'FileSystem', method: 'resolve', arity: 2 },
  },
  'fs.lstat.cwd': {
    service: 'fs',
    probe: (fs) => declaredParameters(fs?.lstat),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 2,
    detail: 'ctx.fs.lstat must accept its options (the cwd a relative path resolves against) as its 2nd argument',
    seam: 'PATCH-fs',
    stub: { package: '@deepseek-ai/dsh-fs', export: 'FileSystem', method: 'lstat', arity: 2 },
  },

  // --- ctx.sandbox (PATCH-sandbox) -----------------------------------------
  //
  // The patch rewrites `policy.workspaceRoot`, so it must know where the policy
  // is. Position 2 is that knowledge; a moved parameter means this plugin
  // rewrites an argv element instead and the real policy reaches the provider
  // unchanged — the remote command then fails closed exactly as before, with a
  // `failed` seam the only clue.
  'sandbox.confine.policy': {
    service: 'sandbox',
    probe: (sandbox) => declaredParameters(sandbox?.confine),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 2,
    detail: 'ctx.sandbox.confine must accept the sandbox policy as its 2nd argument',
    seam: 'PATCH-sandbox',
  },

  // --- workspaceFiles (PATCH-workspace-files) ---------------------------------
  //
  // The bridge only rewrites calls whose `location` (2nd argument) is an
  // `ssh://` spelling and whose `readBytes` options are 3rd. A Host that moves
  // `location` or `range`/`options` to another position would make the bridge
  // validate the wrong argument and delegate or refuse the wrong calls.
  'workspaceFiles.list.location': {
    service: 'workspaceFiles',
    probe: (files) => declaredParameters(files?.list),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 2,
    detail: 'workspaceFiles.list must accept its { path, hostId? } location as its 2nd argument',
    seam: 'PATCH-workspace-files',
  },
  'workspaceFiles.stat.location': {
    service: 'workspaceFiles',
    probe: (files) => declaredParameters(files?.stat),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 2,
    detail: 'workspaceFiles.stat must accept its { path, hostId? } location as its 2nd argument',
    seam: 'PATCH-workspace-files',
  },
  'workspaceFiles.read.range': {
    service: 'workspaceFiles',
    probe: (files) => declaredParameters(files?.read),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 3,
    detail: 'workspaceFiles.read must accept its location as 2nd and line range as 3rd argument',
    seam: 'PATCH-workspace-files',
  },
  'workspaceFiles.readBytes.options': {
    service: 'workspaceFiles',
    probe: (files) => declaredParameters(files?.readBytes),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 3,
    detail: 'workspaceFiles.readBytes must accept its location as 2nd and options as 3rd argument',
    seam: 'PATCH-workspace-files',
  },
  'workspaceFiles.changes.location': {
    service: 'workspaceFiles',
    probe: (files) => declaredParameters(files?.changes),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 2,
    detail: 'workspaceFiles.changes must accept its { path, hostId? } location as its 2nd argument',
    seam: 'PATCH-workspace-files',
  },
  // Older Hosts declare `search(scope, request, signal)` (3 params) without a
  // `location` argument; `count >= 3` keeps the bridge installed for them while
  // its runtime guard (`location.path` + 3rd argument `request.query`) delegates
  // every legacy 3-arg call untouched. The bridge itself calls `search` with 4.
  'workspaceFiles.search.location': {
    service: 'workspaceFiles',
    probe: (files) => declaredParameters(files?.search),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 3,
    detail: 'workspaceFiles.search must accept { path, hostId? } before the request argument (4-param Hosts)',
    seam: 'PATCH-workspace-files',
  },

  // --- ctx.shell (PATCH-shell) ---------------------------------------------
  'shell.execute.spec': {
    service: 'shell',
    probe: (shell) => declaredParameters(shell?.execute),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 1,
    detail: 'ctx.shell.execute must accept the command spec as its 1st argument',
    seam: 'PATCH-shell',
  },

  // --- ctx.subprocess (PATCH-subprocess / PATCH-terminal) -------------------
  'subprocess.spawn.spec': {
    service: 'subprocess',
    probe: (subprocess) => declaredParameters(subprocess?.spawn),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 1,
    detail: 'ctx.subprocess.spawn must accept the spawn spec as its 1st argument',
    seam: 'PATCH-subprocess',
  },
  'subprocess.spawnTerminal.spec': {
    service: 'subprocess',
    probe: (subprocess) => declaredParameters(subprocess?.spawnTerminal),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 1,
    detail: 'ctx.subprocess.spawnTerminal must accept the terminal spec as its 1st argument',
    seam: 'PATCH-terminal',
  },

  // --- ctx.ptcRuntime (PATCH-ptc) ------------------------------------------
  'ptcRuntime.resolve.request': {
    service: 'ptcRuntime',
    probe: (runtime) => declaredParameters(runtime?.resolve),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 1,
    detail: 'ctx.ptcRuntime.resolve must accept the request object as its 1st argument',
    seam: 'PATCH-ptc',
  },

  // --- ctx.terminalController (PATCH-shell-discovery) ----------------------
  'terminalController.shells.agent': {
    service: 'terminalController',
    probe: (controller) => declaredParameters(controller?.shells),
    expect: (parameters) => typeof parameters?.count === 'number' && parameters.count >= 1,
    detail: 'ctx.terminalController.shells must accept the agent as its 1st argument',
    seam: 'PATCH-shell-discovery',
  },

  // --- ctx.sessionProjections (UPSTREAM-1) ---------------------------------
  //
  // Not installed through `installSeam` (it has its own retirement probe), but
  // it reads the same kind of internals: a `Map` of registration records whose
  // `def` carries the wire schema. DSH 0.2.x named that table `registrations`
  // and stored the full definition (state and wire schemas); 0.3.0 renamed it
  // to `viewCells` and erased `stateSchema` out of the stored copy — the read
  // paths parse through `def.wire.viewSchema` only. `probeUpstream` tries
  // these shapes in order and reports `unprobeable` when neither is there;
  // these entries are where that rule is written down, and the projection
  // module reads them instead of repeating the checks.
  'sessionProjections.registrations': {
    service: 'sessionProjections',
    probe: (registry) => registry?.registrations instanceof Map,
    expect: (isMap) => isMap === true,
    detail: 'ctx.sessionProjections.registrations must be a Map of registration records',
    seam: 'UPSTREAM-1',
  },
  'sessionProjections.viewCells': {
    service: 'sessionProjections',
    probe: (registry) => registry?.viewCells instanceof Map,
    expect: (isMap) => isMap === true,
    detail: 'ctx.sessionProjections.viewCells must be a Map of view-cell records',
    seam: 'UPSTREAM-1',
  },
})

/**
 * The projection-registry generations this plugin knows, newest first.
 *
 * Each entry records only shapes proven against a real Host or exercised by
 * production code. A generation is identified by the table that is actually a
 * `Map` on `ctx.sessionProjections`; the shape of a stored `def` differs, so a
 * caller must not read absent fields as a defect.
 *
 * @type {ReadonlyArray<{id: string, registryKey: string, defShape: object, notes: string}>}
 */
export const HOST_GENERATIONS = Object.freeze([
  Object.freeze({
    id: '0.3.0',
    registryKey: 'viewCells',
    defShape: Object.freeze({
      stateSchema: 'absent (erased)',
      wire: Object.freeze({
        viewSchema: 'readable',
        view: 'readable',
        summary: 'readable',
      }),
    }),
    notes: '0.3.0 stores an erased def in viewCells: no stateSchema, and every read parses through wire.viewSchema; wire.view and wire.summary stay readable.',
  }),
  Object.freeze({
    id: '0.2.x',
    registryKey: 'registrations',
    defShape: Object.freeze({
      stateSchema: 'readable',
      wire: Object.freeze({
        viewSchema: 'readable',
      }),
    }),
    notes: '0.2.x keeps registrations with the full def: stateSchema and wire.viewSchema are both present and replaced in place by the relaxation.',
  }),
])

/**
 * Identify the generation of a live projection registry by reading its tables.
 *
 * This is a pure read. `registrations` is checked first because production
 * code reads it first: a registry exposing both tables is `0.2.x`, not
 * `0.3.0`. A missing key is NOT evidence of an older generation — when neither
 * table is a `Map`, or the registry is not an object, the answer is
 * `unprobeable` with a reason, never an inferred `0.2.x`.
 *
 * @param {any} registry - the `ctx.sessionProjections` service, if mounted.
 * @returns {{generation: string, registryKey?: string, reason?: string}} the
 *   detected generation and its table, or `unprobeable` with the reason.
 */
export function detectHostGeneration (registry) {
  if (registry === null || typeof registry !== 'object') {
    return {
      generation: SHAPE_STATE.unprobeable,
      reason: 'the projection registry is not an object, so no registry table can be read',
    }
  }
  if (registry.registrations instanceof Map) {
    return { generation: '0.2.x', registryKey: 'registrations' }
  }
  if (registry.viewCells instanceof Map) {
    return { generation: '0.3.0', registryKey: 'viewCells' }
  }
  return {
    generation: SHAPE_STATE.unprobeable,
    reason: 'neither `registrations` nor `viewCells` is a Map; a missing key does not mean an older generation',
  }
}

/** Every declared shape key, in table order. */
export const SHAPE_KEYS = Object.freeze(Object.keys(HOST_SHAPES))

/**
 * The shape keys one seam declares, read from the table rather than repeated.
 *
 * @param {string} seam - a seam id (`PATCH-fs`, …).
 * @returns {string[]} the keys.
 */
export function shapesOf (seam) {
  return SHAPE_KEYS.filter(key => HOST_SHAPES[key].seam === seam)
}

/** Render a probed value for a failure message, without a JSON cycle risk. */
function describeValue (value) {
  if (typeof value === 'object' && value !== null && typeof value.count === 'number') {
    return value.exact === false
      ? `at least ${value.count} parameter(s) — the source is a proxy or a rest wrapper, so the count is a lower bound`
      : `${value.count} parameter(s)`
  }
  if (typeof value === 'function') return 'a function of a different shape'
  if (typeof value === 'string') return JSON.stringify(value.length > 40 ? `${value.slice(0, 39)}…` : value)
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return String(value)
  return typeof value
}

/**
 * Judge one shape key against a live service.
 *
 * @param {string} key - a `HOST_SHAPES` key.
 * @param {((service: string) => any)|any} resolve - a `ctx.get`-shaped resolver,
 *   or the subject itself when the caller already holds it.
 * @returns {{key: string, state: string, detail: string, seam: string}} the verdict.
 */
export function probeShape (key, resolve) {
  const shape = HOST_SHAPES[key]
  if (shape === undefined) {
    return { key, state: SHAPE_STATE.unprobeable, detail: `no Host shape is declared under ${JSON.stringify(key)}`, seam: 'unknown' }
  }
  let subject
  try {
    subject = typeof resolve === 'function' ? resolve(shape.service) : resolve
  } catch (error) {
    return {
      key,
      state: SHAPE_STATE.unprobeable,
      detail: `${shape.detail} (the ${shape.service} service could not be resolved: ${error instanceof Error ? error.message : String(error)})`,
      seam: shape.seam,
    }
  }
  if (subject === undefined || subject === null) {
    return {
      key,
      state: SHAPE_STATE.unprobeable,
      detail: `${shape.detail} (ctx.${shape.service} is not mounted, so the shape cannot be read)`,
      seam: shape.seam,
    }
  }
  let value
  try {
    value = shape.probe(subject)
  } catch (error) {
    return {
      key,
      state: SHAPE_STATE.unprobeable,
      detail: `${shape.detail} (the probe threw: ${error instanceof Error ? error.message : String(error)})`,
      seam: shape.seam,
    }
  }
  if (value === undefined || value === null) {
    return {
      key,
      state: SHAPE_STATE.unprobeable,
      detail: `${shape.detail} (the probe could not read it — the method is missing, or its signature hides even a lower bound)`,
      seam: shape.seam,
    }
  }
  let ok
  try {
    ok = shape.expect(value) === true
  } catch {
    ok = false
  }
  if (!ok) {
    // A lower bound below the requirement is not evidence of a moved argument:
    // `.length` stops at the first default or rest parameter, so a conforming
    // method can easily report fewer. Only an EXACT count below the
    // requirement proves the position is gone.
    const unproven = typeof value === 'object' && value !== null && value.exact === false
    return {
      key,
      state: unproven ? SHAPE_STATE.unprobeable : SHAPE_STATE.mismatch,
      detail: unproven
        ? `${shape.detail} (the probe could read only ${describeValue(value)}, which proves nothing — a Cordis proxy hides the source, so the seam installs unverified)`
        : `${shape.detail} (found ${describeValue(value)})`,
      seam: shape.seam,
    }
  }
  return { key, state: SHAPE_STATE.ok, detail: shape.detail, seam: shape.seam }
}

/**
 * Judge a seam's whole list of shape keys.
 *
 * Every key is probed, even after one fails: a seam refuses the install on ANY
 * `mismatch`, while the non-`ok` keys are what its `installed` detail has to
 * name when it goes ahead anyway. `ok` is therefore "every key said ok", and
 * `detail` joins every key that did not.
 *
 * @param {string[]} keys - shape keys, usually {@link shapesOf}`(seam)`.
 * @param {((service: string) => any)|any} resolve - resolver or subject.
 * @returns {{ok: boolean, verdicts: Array<object>, detail: string}} the result;
 *   `detail` is empty when `ok`.
 */
export function probeShapes (keys, resolve) {
  const verdicts = keys.map(key => probeShape(key, resolve))
  const broken = verdicts.filter(verdict => verdict.state !== SHAPE_STATE.ok)
  if (broken.length === 0) return { ok: true, verdicts, detail: '' }
  return {
    ok: false,
    verdicts,
    detail: broken.map(verdict => `shape ${verdict.state}: ${verdict.detail}`).join('; '),
  }
}
