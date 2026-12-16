/**
 * Host-shape doubles shared by the browser module-system and projection
 * suites.
 *
 * Both drive real host code that expects exact 0.3.0-rc.1 shapes: a module
 * system fed loader registrations and a parsed boot manifest, and a
 * session-data registration whose disposer is a function and a thenable.
 * These 0.3.0 shapes are registered under the 0.3.0 generation in
 * `lib/core/host-shapes.js` (`HOST_GENERATIONS`; consumer: client-chunk).
 *
 * @module tests/support/host-doubles
 */

/**
 * React, only as much as the browser bundle touches at module scope.
 *
 * @returns {object} the React stand-in.
 */
function reactStub () {
  const element = (type, props) => ({ type, props })
  return {
    createElement: element,
    Fragment: 'Fragment',
    Suspense: 'Suspense',
    StrictMode: 'StrictMode',
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useReducer: (reducer, initial) => [initial, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
    useInsertionEffect: () => {},
    useMemo: (factory) => factory(),
    useRef: (value) => ({ current: value }),
    useCallback: (fn) => fn,
    useContext: (context) => context?._value,
    createContext: (value) => ({ Provider: 'Provider', Consumer: 'Consumer', _value: value }),
    lazy: (factory) => ({ _lazy: factory }),
    memo: (component) => component,
    forwardRef: (render) => render,
    Children: {
      map: (children, fn) => (Array.isArray(children) ? children.map(fn) : []),
      toArray: (children) => (Array.isArray(children) ? children : []),
      only: (children) => children,
    },
    isValidElement: (value) => value !== null && typeof value === 'object' && 'type' in value,
    cloneElement: (value) => value,
  }
}

/**
 * Build the page shell's static module registrations.
 *
 * The 0.3.0-rc.1 module system takes `staticModules` as loader REGISTRATIONS
 * (`{ id, factory }`), not as a map of ready exports: each is fed through
 * `load()` and its factory materializes on first `require`.
 *
 * @returns {Array<{id: string, factory: Function}>} the registrations.
 */
export function staticModuleRegistrations () {
  return [
    { id: 'react', factory: () => reactStub() },
    {
      id: 'react-dom',
      factory: () => ({ createPortal: (node) => node, render: () => {}, createRoot: () => ({ render: () => {} }) }),
    },
    {
      id: 'react/jsx-runtime',
      factory: () => ({ jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'Fragment' }),
    },
  ]
}

/**
 * Build the parsed boot manifest shape `ClientModuleSystem` expects.
 *
 * The 0.3.0-rc.1 boot path hands the system rows carrying their isolation flags
 * and the batch URL they arrive with, plus the `plugins` list the loader
 * instantiates.
 *
 * @param {{id: string, url: string, rev: string}} fields - manifest identity.
 * @returns {{rev: string, modules: Array<object>, plugins: Array}} the manifest.
 */
export function clientModuleManifest ({ id, url, rev }) {
  return {
    rev,
    modules: [{
      id,
      url,
      rev,
      inject: [],
      external: [],
      isolation: { script: false, style: false },
      initialUrl: url,
    }],
    plugins: [],
  }
}

/**
 * Construct the host `ClientModuleSystem` against the registration shape.
 *
 * The 0.3.0-rc.1 system hands `loadBundle` to a `MainScriptRealm` at
 * construction, so the caller's implementation must already be settled when
 * this runs; the static platform registrations and bootstrap module are fixed
 * to the page shell's shapes.
 *
 * @param {object} options - the system construction inputs.
 * @param {Function} options.ClientModuleSystem - the host module system class.
 * @param {object} options.manifest - the parsed boot manifest.
 * @param {object} options.registrationTarget - where live registrations land.
 * @param {Function} options.loadBundle - fetches and executes a chunk script.
 * @returns {object} the module system instance.
 */
export function createClientModuleSystem ({ ClientModuleSystem, manifest, registrationTarget, loadBundle }) {
  return new ClientModuleSystem({
    manifest,
    staticModules: staticModuleRegistrations(),
    registrationTarget,
    bootstrapModule: { id: '@deepseek-ai/dsh-client-modules', exports: {} },
    loadBundle,
  })
}

/**
 * Build the two-sided disposer a 0.3.0-rc.1 `sessionData.register` returns.
 *
 * `cordis` collects a registration's `[state, release]` pair, so the disposer
 * has to be a FUNCTION (a plain Promise throws `Invalid effect`), and the
 * registry awaits it for the state handle after the handoff. `.then`, `.catch`
 * and `.finally` therefore resolve to `handle`.
 *
 * @param {object} handle - the state handle the registry awaits.
 * @param {Function} release - releases the registration.
 * @returns {Function} the callable thenable disposer.
 */
export function makeThenableDisposer (handle, release) {
  return Object.assign(release, {
    then: (onFulfilled, onRejected) => Promise.resolve(handle).then(onFulfilled, onRejected),
    catch: (onRejected) => Promise.resolve(handle).catch(onRejected),
    finally: (onFinally) => Promise.resolve(handle).finally(onFinally),
  })
}
