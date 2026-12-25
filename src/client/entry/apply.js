import {
  chunksModule,
  kernelModule,
  localeModule,
  stylesModule,
  iconsModule,
  FlowSlot,
  EditProjectFlowSlot,
  trackTriggerRects,
  RemoteWorkspaceIcon,
  RemoteWorkspacePage,
  marksModule,
} from './boot.js'
import {
  queueModule,
  selectionModule,
  setTransferActionsSlotState,
  transferActionsSlotState,
} from './queue.js'
import {
  FilePanelTransferActions,
} from './file-panel-actions.js'
import {
  installComposerBridges,
} from './tree-selection.js'
import {
  FileEditActionSlot,
  ForgeTabWithHistory,
  applyPreferences,
  fileView,
  installFileView,
  installChatRemoteLinkBridge,
  noteServerCompatibility,
  saveEditorFontSize,
  savedViewPreferences,
} from './preview.js'
import {
  API,
  FLOW_PRIORITY,
  FORGE_TAB_KEYS,
  FORGE_TAB_SHADOW_PRIORITY,
  NS,
  PANEL_ID,
  PANEL_ORDER,
  applyParams,
  createSessionCatchUp,
  dictionaryForLocale,
  en,
  fetchJson,
  forgeTabShadowDisposers,
  hasForwardingDirectoryFlow,
  injectStyles,
  installBootBindings,
  installRemoteWorkspaceMarks,
  lastPreviewDecision,
  makeLocalPicker,
  makeTranslate,
  refreshRemoteWorkspaceMarks,
  resolveBrowseFlow,
  setForgeTabShadowDisposers,
  zh,
} from './bindings.js'

export {
  apply,
  inject,
  translate,
}

// =========================================================================
// Plugin apply
// =========================================================================
let translate = makeTranslate(zh)

const inject = ['slots', 'locale']

/**
 * Load boot chunks in manifest-declared order and replace the stub bindings.
 * `client.chunks.js` names `after` edges and `borrows`; `bootLevels()` makes
 * batches, each fetched concurrently and published before the next. Assign
 * each chunk's exports after arrival so bindings get real values, not the
 * bottom-of-file stubs. Let failures reject loudly: a swallowed failure
 * would register an unstyled/broken panel.
 */
async function loadBootChunks () {
  // Fetch the manifest first: this bundle cannot know load order before reading it.
  const { CHUNKS, bootLevels, unmetBorrows } = await chunksModule()

  // Host requires static `require.async('./client.<name>.js')` calls, so this
  // table must be hand-written; `--check-deps` keeps it aligned with the manifest.
  const fetchers = new Map([
    ['client.kernel.js', kernelModule],
    ['client.icons.js', iconsModule],
    ['client.locale.js', localeModule],
    ['client.styles.js', stylesModule],
    ['client.queue.js', queueModule],
    ['client.selection.js', selectionModule],
    ['client.marks.js', marksModule],
  ])

  const loaded = new Map()
  for (const level of bootLevels(CHUNKS)) {
    // Check borrows before fetching; this is the tripwire for bad manifest order.
    for (const name of level) {
      const missing = unmetBorrows(name, CHUNKS, module.exports)
      if (missing.length > 0) noteChunkBorrow(name, missing)
    }
    const modules = await Promise.all(level.map((name) => {
      const fetcher = fetchers.get(name)
      if (fetcher === undefined) throw new Error(`chunk manifest names a chunk with no fetcher: ${name}`)
      return fetcher()
    }))
    level.forEach((name, index) => {
      loaded.set(name, modules[index])
      Object.assign(module.exports, modules[index])
    })
  }

  installBootBindings(loaded)
}

/**
 * Report a boot chunk whose borrowed name was not published in time: log
 * and set `data-sshwsp-chunk-error` for manual diagnosis, but do not throw
 * because a late `require` read can still recover. A stand-in value is not
 * `undefined` and cannot be detected here, so manifest order guarantees it.
 */
function noteChunkBorrow (name, missing) {
  const line = `[ssh-workspace] chunk ${name} borrowed ${missing.join(', ')} before it was provided`
  console.error(line)
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-sshwsp-chunk-error', line)
  }
}

async function apply (ctx) {
  await loadBootChunks()
  // `translate` closes over the table that has just arrived.
  translate = makeTranslate(zh)
  injectStyles()
  const detachTriggerRects = trackTriggerRects()
  const detachMarks = installRemoteWorkspaceMarks(ctx)
  const detachBridges = installComposerBridges(ctx)
  const detachChatLinks = installChatRemoteLinkBridge(ctx)
  refreshRemoteWorkspaceMarks()
  // The click bridge decides SYNCHRONOUSLY, so the viewing preference is
  // read once here rather than on the first click — a lazy read would send
  // that click to the host preview and only then learn it should not have.
  // The panel republishes after every save, and every later `/status` it
  // fetches is applied too (see the panel chunk).
  void fetchJson(API.status)
    .then((status) => { applyPreferences(status?.preferences); noteServerCompatibility(status) })
    .catch(() => { /* no status yet: keep the pre-feature defaults */ })
  // A page that was already open when this plugin was disabled keeps a
  // session list from before the repair; see the catch-up section.
  const sessionCatchUp = createSessionCatchUp(ctx)
  sessionCatchUp.start()

  // Register locale dictionaries, then bind the host seat and layer
  // `{name}` expansion on top. Registration MUST go through ctx.effect:
  // otherwise teardown leaves the previous dictionary registered, the next
  // materialize's register throws, and bind() silently serves stale strings.
  const registerDictionaries = () => {
    try {
      return ctx.locale?.register?.(NS, { zh, en }) ?? (() => {})
    } catch {
      return () => {}
    }
  }
  // `ctx.effect` is the documented owner for a disposable side effect, but
  // this plugin targets several host builds; fall back to a direct call so a
  // host without `effect` still gets dictionaries (just without teardown).
  if (typeof ctx.effect === 'function') {
    ctx.effect(registerDictionaries, 'ssh-workspace: locale dictionaries')
  } else {
    registerDictionaries()
  }

  // Resolve from the host's active locale id at call time and read our own
  // zh/en tables. A bound seat may still point at an older HMR dictionary
  // and answer with English (or a raw key) even while the host UI is
  // Chinese; selecting the table explicitly keeps zh UIs Chinese and en UIs
  // English, including after switching the host language.
  translate = (key, params) => {
    let active = 'zh'
    try {
      const snapshot = ctx.locale?.getLocale?.() ?? ctx.locale?.getSnapshot?.()
      if (typeof snapshot?.active === 'string') active = snapshot.active
    } catch { /* locale unavailable — keep the zh default */ }
    const table = dictionaryForLocale(active, zh, en)
    return applyParams(table[key] ?? zh[key] ?? key, params)
  }

  const slots = ctx.slots

  // Sidebar row.
  slots.inject('sidebar.panellist', () => slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: PANEL_ORDER,
    label: () => translate('entry.label'),
  }, RemoteWorkspaceIcon))

  // Main page. `ctx` travels with the injected props because the directory
  // browser's batch download needs the plugin container for the host's
  // folder chooser; without it the dialog throws during render and the
  // whole slot blanks.
  slots.inject('main', () => slots.register({
    name: 'main',
    key: PANEL_ID,
    inject: () => ({ translate, ctx }),
  }, RemoteWorkspacePage))

  // Transfer-queue header action. The slot's `absolutePath` is republished
  // for the blank-space menu. The callback firing is the only proof this
  // build declares the slot; the grace timer turns silence into a notice.
  slots.inject('sidebar.right.tab.files.actions', () => {
    setTransferActionsSlotState('ready')
    return slots.register({
      name: 'sidebar.right.tab.files.actions',
      id: `${PANEL_ID}-transfers`,
      inject: () => ({ t: translate }),
    }, FilePanelTransferActions)
  })
  const transferActionsProbe = setTimeout(() => {
    if (transferActionsSlotState === 'pending') setTransferActionsSlotState('missing')
  }, 4000)

  // Document-preview Edit button. Unlike the Files slot, it receives the
  // Session-scoped `absolutePath` of one file (`ssh://` for remote, plain
  // for local), matching the routes' own two-worlds spelling. No probe:
  // many previewed files are legitimately non-editable.
  slots.inject('sidebar.right.tab.document.actions', () => slots.register({
    name: 'sidebar.right.tab.document.actions',
    id: `${PANEL_ID}-edit`,
    inject: () => ({
      t: translate,
      ctx,
      // Read at render time: a save updates `savedViewPreferences` without
      // waiting for the next polling round trip.
      fontSize: savedViewPreferences.editorFontSize,
      onFontSize: (size) => saveEditorFontSize(size),
    }),
  }, FileEditActionSlot))

  // Shadow both directory-picker holes (inject waits out late declarations
  // or replacements). Do NOT call `uiWorkspace.pickDirectory()` first: on
  // this deployment it needs a native capability while shadowing the working
  // in-app browser. Instead render the installed browse occupant, falling
  // back to the picker bridge; `localFlow` is per hole.
  const flowInject = (hole) => () => ({
    pick: makeLocalPicker(ctx),
    localFlow: () => resolveBrowseFlow(ctx, hole),
    // Whether the shipped occupant in this hole delegates to the composed
    // `directory.browser` factory (DSH >= 0.2.3). The component receives
    // the standard `renderFactorySlot` prop and can render that factory.
    forwarder: () => hasForwardingDirectoryFlow(ctx, hole),
    t: translate,
  })
  slots.inject('conversation.hero.workspace.directoryFlow', () => slots.inject('sidebar.workspaces.directoryFlow', function* () {
    yield slots.register({
      name: 'conversation.hero.workspace.directoryFlow',
      priority: FLOW_PRIORITY,
      inject: flowInject('conversation.hero.workspace.directoryFlow'),
    }, FlowSlot)
    yield slots.register({
      name: 'sidebar.workspaces.directoryFlow',
      priority: FLOW_PRIORITY,
      inject: flowInject('sidebar.workspaces.directoryFlow'),
    }, FlowSlot)
  }))

  // The edit-workspace dialog's own directory hole. Same -100 priority as the
  // two above so this occupant beats the shipped forwarder, and the same
  // lazy slot: the dialog renders the hole unconditionally and the occupant
  // returns null while `open` is false. It reads the folder rows itself to
  // decide whether the edited workspace is remote (straight to the remote
  // folder picker) or local (the composed factory). `reconcileLeases` is the
  // only extra prop: a pending mount that is never saved is reclaimed by the
  // server-side lease reconcile this occupant calls on open and on teardown.
  slots.inject('workspace.dialogs.directoryFlow', () => slots.register({
    name: 'workspace.dialogs.directoryFlow',
    priority: FLOW_PRIORITY,
    inject: () => ({
      ...flowInject('workspace.dialogs.directoryFlow')(),
      reconcileLeases: (options = {}) => {
        const release = Array.isArray(options?.release) ? options.release.filter(Boolean) : []
        return Promise.resolve(fetchJson(API.extraDirLeasesReconcile, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(release.length > 0 ? { release } : {}),
        })).catch((err) => { console.warn('ssh-workspace: lease reconcile failed', err) })
      },
    }),
  }, EditProjectFlowSlot))

  // File views are installed in apply because the first click can beat a
  // lazy fetch; the chunk receives `slots` and the bound translator.
  void installFileView(slots)

  // Shadow each known official key (FORGE_TAB_KEYS) at lower priority: the
  // cell picks ours, which renders the official panel from the raw entry.
  // The title seat stays official. A keyed cell dispatches only a matching
  // key, so shadow both `0.2.x` and `0.3.0` keys. The disposer is stored at
  // module level so the component's fail-safe can also withdraw it.
  slots.inject('sidebar.right.pane.tab', () => {
    const disposers = []
    for (const key of FORGE_TAB_KEYS) {
      disposers.push(slots.register({
        name: 'sidebar.right.pane.tab',
        key,
        priority: FORGE_TAB_SHADOW_PRIORITY,
        inject: () => ({ ourT: translate, sshWorkspaceCtx: ctx, ourForgeKey: key }),
      }, ForgeTabWithHistory))
    }
    setForgeTabShadowDisposers(disposers)
    return () => {
      if (forgeTabShadowDisposers === disposers) setForgeTabShadowDisposers(null)
      for (const dispose of disposers) dispose()
    }
  })

  // Diagnostic hook, deliberately tiny: the two decisions this plugin has
  // to make synchronously (claim a tree click, dim a host-off row) leave no
  // event behind, so a browser console is the only place they can be read.
  // Remove once the "does nothing" reports are settled.
  globalThis.__sshwspProbe = () => ({
    preferences: { ...savedViewPreferences },
    slotReady: fileView !== undefined,
    preview: fileView?.probe(),
    lastClick: lastPreviewDecision,
    marks: globalThis.__sshwspMarks?.(),
  })

  // Cordis unmounts a plugin by calling the disposer `apply` returns. The
  // document-level gesture listeners are not owned by any ctx.effect, so
  // without this they would outlive the materialization that installed
  // them and every later one would stack on top.
  return () => {
    clearTimeout(transferActionsProbe)
    sessionCatchUp.stop()
    detachBridges()
    detachChatLinks()
    detachTriggerRects()
    detachMarks?.()
    fileView?.release()
  }
}
