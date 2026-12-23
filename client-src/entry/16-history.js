import * as React from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import {
  FORGE_TAB_GRACE_MS,
  absentForgeHook,
  forgeFaceOf,
  forgeHookCache,
  forgeTabShadowDisposers,
  hasSlotTabHook,
  identity,
  isForgeTabEntry,
  isUsableForgeSplit,
  officialTranslateSeat,
  setForgeTabShadowDisposers,
  splitForgeFace,
} from './bindings.js'

export {
  ConversationFileEditor,
  FileEditActionSlot,
  ForgeTabWithHistory,
}

// =========================================================================
// Change-request tab: recent commit history
// =========================================================================
function resolveForgeTab (ctx, key) {
  let entries
  try {
    entries = ctx?.slots?.entries?.('sidebar.right.pane.tab') ?? []
  } catch {
    // A missing or reshaped registry is "no official panel", never a crash
    // inside the sidebar layout.
    return null
  }
  for (const entry of entries) {
    if (!isForgeTabEntry(entry, key)) continue
    // Identity catches this materialization; the marker catches a shadow
    // from an earlier one, avoiding recursive wrapper rendering after HMR.
    if (entry.component === ForgeTabWithHistory || entry.component.sshwspForgeShadow === true) continue
    try {
      if (typeof ctx.slots?.isLive === 'function' && ctx.slots.isLive(entry) !== true) continue
    } catch { /* no liveness view — take the registration as live */ }
    return entry
  }
  return null
}

/**
 * Whether an official entry is renderable. 0.2.x carries an inject face and
 * is judged by `isUsableForgeSplit`; 0.3.0's thin shell has no face by
 * design, so that split machinery must not judge it.
 *
 * @param {object|null} entry
 * @param {string} sessionId
 * @returns {boolean}
 */
function isUsableOfficial (entry, sessionId) {
  if (entry === null || entry === undefined) return false
  if (typeof entry.inject !== 'function') return true
  return isUsableForgeSplit(splitForgeFace(forgeFaceOf(entry, sessionId)))
}
/**
 * Wrap one selector source as a hook: the renderer hands an observableHook
 * and the panel calls `usePanel(selector)`, so a snapshot would throw on
 * first call. Identity stays stable across renders to avoid resubscription.
 */
function forgeHookFor (source) {
  if (source === null || source === undefined) return absentForgeHook
  let hook = forgeHookCache.get(source)
  if (hook === undefined) {
    const subscribe = typeof source.subscribe === 'function'
      ? (notify) => source.subscribe(notify)
      : () => () => {}
    const getSnapshot = typeof source.getSnapshot === 'function'
      ? () => source.getSnapshot()
      : () => undefined
    hook = function useForgeSource (selector) {
      const snapshot = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
      return (typeof selector === 'function' ? selector : identity)(snapshot)
    }
    forgeHookCache.set(source, hook)
  }
  return hook
}

function ForgeTabWithHistory (props) {
  const { ourT, sshWorkspaceCtx: ctx, ourForgeKey, ...officialProps } = props
  const copy = typeof ourT === 'function' ? ourT : (key) => key
  const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
  const official = resolveForgeTab(ctx, ourForgeKey)
  // 0.3.0's review body is a thin seat-props shell; split rules are 0.2.x only.
  const shellShape = official !== null && typeof official.inject !== 'function'
  const split = official === null || shellShape
    ? null
    : splitForgeFace(forgeFaceOf(official, sessionId))
  // Check the official inject face and the seat's tab hook separately; the
  // fail-safe below treats them differently.
  const faceUsable = official !== null && (shellShape || isUsableForgeSplit(split))
  // 0.3.0 shell calls the seat's factory-slot renderer; 0.2.x uses its face.
  const usable = faceUsable && hasSlotTabHook(props) &&
    (shellShape === false || typeof props.renderFactorySlot === 'function')
  // Hand the official panel its own copy seat (different namespace).
  const officialCopy = official === null ? null : officialTranslateSeat(ctx, official)
  // Selector hooks, not snapshot values (see forgeHookFor).
  const usePanel = forgeHookFor(split?.hooks.panel)
  const useHost = forgeHookFor(split?.hooks.host)
  const useLocale = forgeHookFor(split?.hooks.locale)

  // Fail safe for an incompatible upgrade: if no usable official entry
  // appears within the grace period, withdraw the shadow so the cell
  // returns to the official occupant (or the sidebar's error notice).
  // A missing SEAT hook does NOT withdraw: the official entry would crash
  // in the same place, so keeping our readable line is the better failure.
  React.useEffect(() => {
    if (faceUsable) return undefined
    const timer = setTimeout(() => {
      const current = resolveForgeTab(ctx, ourForgeKey)
      if (isUsableOfficial(current, sessionId)) return
      const disposers = forgeTabShadowDisposers
      if (disposers === null) return
      setForgeTabShadowDisposers(null)
      for (const dispose of disposers) {
        try { dispose() } catch { /* already gone */ }
      }
    }, FORGE_TAB_GRACE_MS)
    return () => clearTimeout(timer)
  }, [faceUsable, ctx, sessionId, ourForgeKey])

  return jsxs('div', { className: 'sshwsp-cr-split sshwsp-tokens', children: [
    jsx('div', {
      className: 'sshwsp-cr-official',
      children: usable
        ? shellShape
          ? jsx(official.component, {
            ...officialProps,
            // LAST on purpose: the official copy seat must win over
            // whatever the seat kit happened to carry (the shell entry
            // declares no namespace, so this is usually a no-op).
            ...(officialCopy === null ? {} : { t: officialCopy }),
          })
          : jsx(official.component, {
            ...officialProps,
            usePanel,
            useHost,
            useLocale,
            ...split.rest,
            // LAST on purpose: the official copy seat must win over
            // whatever the seat kit or the official inject face carried.
            ...(officialCopy === null ? {} : { t: officialCopy }),
          })
        : jsx('p', { className: 'sshwsp-cr-history-state', children: copy('history.missingPanel') }),
    }),
    jsx(React.Suspense, { fallback: null, children: jsx(CommitHistorySection, { sessionId, t: copy }) }),
  ]})
}

/**
 * Marks our registration for later module instances and the fail-safe. Set
 * on the function because the slot core drops unknown registration options.
 */
ForgeTabWithHistory.sshwspForgeShadow = true

// ---- the strip, loaded on demand
// Only the appendix is lazy. The shadow itself stays here so a failed chunk
// cannot leave the change-request tab empty.
const CommitHistorySection = React.lazy(async () => {
  const loaded = await require.async('./client.history.js')
  return { default: loaded.CommitHistorySection }
})

// ---- the file editor, loaded on demand
// Lazy preview Edit button carries its panel; a failed chunk costs the
// button but leaves the preview usable.
const FileEditAction = React.lazy(async () => {
  const loaded = await require.async('./client.editor.js')
  return { default: loaded.FileEditAction }
})

/**
 * The lazy button needs its own Suspense boundary: the host slot renderer
 * has only an error boundary, so a raw React.lazy occupant suspends and
 * renders empty with no error. Null fallback avoids a one-frame spinner
 * flicker in the single-row header.
 */
function FileEditActionSlot (props) {
  return jsx(React.Suspense, { fallback: null, children: jsx(FileEditAction, props) })
}

// Same chunk instance as the sidebar editor, sharing its tab/draft store
// and CodeMirror engine.
const ConversationFileEditor = React.lazy(async () => {
  const loaded = await require.async('./client.editor.js')
  return { default: loaded.FileEditorPanel }
})
