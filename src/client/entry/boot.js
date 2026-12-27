import * as React from 'react'
import { jsx } from 'react/jsx-runtime'
import {
  FLOW_MENU_WIDTH,
  PATH_PREVIEW_DEBOUNCE_MS,
  ServerIcon,
  draftDirectoryTarget,
  focusableWithin,
  nextMenuIndex,
} from './bindings.js'

// =========================================================================
// The stateless bottom layer, loaded in apply
// =========================================================================
//
// The seam is one-way: `client.kernel.js` borrows nothing from this file,
// while this file's stubs are filled by `loadBootChunks()` before `apply`
// registers any slot. The manifest fetches first because its data decides
// the load order of every other boot chunk.
const chunksModule = () => require.async('./client.chunks.js')
const kernelModule = () => require.async('./client.kernel.js')

// =========================================================================
// Locale, loaded in apply
// =========================================================================
const localeModule = () => require.async('./client.locale.js')

// =========================================================================
// Stylesheet, loaded in apply
// =========================================================================
// Awaited in `apply`: rendering before CSS arrives flashes unstyled.
const stylesModule = () => require.async('./client.styles.js')

// =========================================================================
// SVG Icons, loaded in apply
// =========================================================================
// Boot-loaded because sidebar, file-tree menu, and workspace decoration
// read these glyphs before any lazy load can run.
const iconsModule = () => require.async('./client.icons.js')

/**
 * Dialog dismissal/focus behavior. Backdrop dismissal requires the press
 * to both start and end there (`click` alone fires when a selection drag
 * ends on the backdrop); the flag resets per pointerdown and only the
 * primary button arms it. Release stays ungated because touch/pen may
 * report `button === -1`.
 *
 * @param {() => void} close dismissal, carrying its own busy guard.
 */
function useDialogA11y (options) {
  const bodyRef = React.useRef(null)
  const titleId = React.useId()
  // The element that opened the dialog is where focus must go back to.
  const openerRef = React.useRef(null)
  const closeRef = React.useRef(options.onClose)
  closeRef.current = options.onClose
  const busyRef = React.useRef(options.busy === true)
  busyRef.current = options.busy === true

  React.useEffect(() => {
    openerRef.current = document.activeElement
    const body = bodyRef.current
    // Move focus INTO the dialog: the first focusable control, or the body
    // itself so a screen reader announces the dialog rather than the page.
    const focusables = focusableWithin(body)
    if (focusables.length > 0) focusables[0].focus()
    else body?.focus?.()
    return () => {
      // Return focus on close, unless the opener is gone (a row that was
      // deleted while its dialog was open, or a re-render that replaced it).
      const opener = openerRef.current
      if (opener !== null && typeof opener.focus === 'function' && document.contains(opener)) opener.focus()
    }
  }, [])

  React.useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        // Stop the event on the way down so an enclosing host Modal's own
        // document listener never sees Escape — not even while we are busy.
        event.stopPropagation()
        if (busyRef.current) return
        closeRef.current()
        return
      }
      if (event.key !== 'Tab') return
      // The trap: Tab from the last control wraps to the first, Shift+Tab
      // from the first wraps to the last.
      const focusables = focusableWithin(bodyRef.current)
      if (focusables.length === 0) return
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [])

  return {
    bodyRef,
    props: {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': options.label,
      'aria-labelledby': titleId,
    },
    titleId,
  }
}

/** Keyboard navigation and focus behavior for a menu popover. */
function useMenuKeyboard (options) {
  const menuRef = React.useRef(null)
  const closeRef = React.useRef(options.onClose)
  closeRef.current = options.onClose

  /** The enabled menu items currently in the popover, in visual order. */
  const enabledItems = () => {
    const menu = menuRef.current
    if (menu === null || typeof menu.querySelectorAll !== 'function') return []
    return [...menu.querySelectorAll('[role="menuitem"]:not([disabled])')]
  }

  React.useEffect(() => {
    // Focus the first item on open, so the menu is usable without Tab.
    // Guarded on `open`: the popover is only rendered once its position is
    // known, so the mount-time effect would otherwise find nothing to focus.
    if (!options.open) return
    enabledItems()[0]?.focus?.()
  }, [options.open, options.items])

  React.useEffect(() => {
    const onKeyDown = (event) => {
      const items = enabledItems()
      if (items.length === 0) return
      const current = items.indexOf(document.activeElement)
      // Only claim a key when the menu actually owns focus, or when focus
      // has not reached an item yet; otherwise the panel's own handlers
      // (and any other popover) keep working.
      if (current < 0 && document.activeElement !== menuRef.current) return
      if (event.key === 'Tab') {
        // Tab is not part of the menu pattern; close rather than letting
        // focus escape into the page behind it.
        event.preventDefault()
        closeRef.current()
        return
      }
      const next = nextMenuIndex(event.key, current, items.length)
      if (next === null) return
      event.preventDefault()
      items[next].focus()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [])

  return menuRef
}

// =========================================================================
// Dialogs, loaded on demand
// =========================================================================
// Chunks get this module's exports through `require(packageId)`, so their
// dependencies are exported at the bottom of this file. Suspense fallbacks
// keep a failed lazy chunk from taking down the whole panel.
const dialogsModule = () => require.async('./client.dialogs.js')
const lazyDialog = (name) => React.lazy(async () => {
  const loaded = await dialogsModule()
  return { default: loaded[name] }
})

/** Render a dialog, or nothing while its chunk is arriving (or after it failed). */
function DialogSlot ({ component: Component, ...props }) {
  return jsx(React.Suspense, { fallback: null, children: jsx(Component, props) })
}

const HostEditor = lazyDialog('HostEditor')
const DirectoryBrowser = lazyDialog('DirectoryBrowser')
const HostPowerDialog = lazyDialog('HostPowerDialog')
const HostKeyTrustDialog = lazyDialog('HostKeyTrustDialog')
const ConnectionFailureDialog = lazyDialog('ConnectionFailureDialog')
const ReportDialog = lazyDialog('ReportDialog')

// Pure picker helpers are boot-loaded: render paths need real values before
// any dialog chunk arrives, and chunks borrow rather than duplicate them.

/**
 * Debounce directory changes in the picker draft; re-listing is an SFTP
 * round trip, while filtering the current directory happens locally.
 */
function usePathDraftPreview ({ draft, currentDir, listing, loadDir }) {
  const [fragment, setFragment] = React.useState('')
  React.useEffect(() => {
    const target = draftDirectoryTarget(draft, currentDir)
    if (target === null) {
      setFragment('')
      return undefined
    }
    // Same directory: only filter locally. Even an exact existing name is
    // not entered until an explicit trailing slash, Enter, or double click;
    // auto-entering would jump away before the user sees the narrowed parent.
    if (!target.refresh) {
      setFragment(target.fragment)
      return undefined
    }
    // Another directory. Wait for the pause, then ask once; the answer sets
    // `currentDir`, which re-runs this effect with the new directory.
    const timer = setTimeout(() => {
      loadDir(target.dir, { preview: true })
    }, PATH_PREVIEW_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [draft, currentDir, listing, loadDir])
  return fragment
}

// =========================================================================
// Main panel, loaded on demand
// =========================================================================
const panelModule = () => require.async('./client.panel.js')
const LazyRemoteWorkspacePanel = React.lazy(async () => {
  const loaded = await panelModule()
  return { default: loaded.RemoteWorkspacePanel }
})

/** The `main` slot occupant: the panel, or nothing until its chunk arrives. */
function PanelSlot (props) {
  return jsx(React.Suspense, { fallback: null, children: jsx(LazyRemoteWorkspacePanel, props) })
}

// =========================================================================
// Add-workspace flow, loaded on demand (the picker occupants)
// =========================================================================
let lastTriggerRect = null

function trackTriggerRects () {
  if (typeof document === 'undefined') return () => {}
  const onMouseDown = (event) => {
    const target = event.target
    if (!(target instanceof Element)) return
    const button = target.closest('button')
    if (button === null) return
    const rect = button.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) return
    lastTriggerRect = { left: rect.left, right: rect.right, top: rect.top, at: Date.now() }
  }
  document.addEventListener('mousedown', onMouseDown, true)
  // Returned, because a document-level listener is not owned by any
  // ctx.effect: without this, every hot reload / re-apply stacked another
  // capture listener and every mousedown ran all of them.
  return () => document.removeEventListener('mousedown', onMouseDown, true)
}
/** Fixed position for the chooser popover, next to the flow trigger. */
function flowMenuPosition (anchorEl, sheetWidth = FLOW_MENU_WIDTH) {
  const width = Number.isFinite(sheetWidth) ? sheetWidth : FLOW_MENU_WIDTH
  const viewportW = window.innerWidth
  const viewportH = window.innerHeight
  const trigger = lastTriggerRect !== null && Date.now() - lastTriggerRect.at < 3000 ? lastTriggerRect : null
  let base
  if (trigger !== null) {
    base = { left: trigger.right + 8, top: trigger.top }
  } else {
    const parentRect = anchorEl?.parentElement?.getBoundingClientRect?.()
    base = parentRect != null && parentRect.width > 0
      ? { left: parentRect.right + 8, top: parentRect.top + 56 }
      : { left: (viewportW - FLOW_MENU_WIDTH) / 2, top: 96 }
  }
  return {
    left: Math.min(Math.max(8, base.left), Math.max(8, viewportW - width - 8)),
    top: Math.min(Math.max(8, base.top), Math.max(8, viewportH - 180)),
  }
}

/**
 * Lazy add-workspace flow. The picker always renders its closed slot, so
 * `FlowSlot` must not instantiate the lazy component until `open` is true.
 */
const addWorkspaceModule = () => require.async('./client.add-workspace.js')
const LazyAddWorkspaceFlow = React.lazy(async () => {
  const loaded = await addWorkspaceModule()
  return { default: loaded.AddWorkspaceFlow }
})

function FlowSlot (props) {
  if (props.open !== true) return null
  return jsx(React.Suspense, { fallback: null, children: jsx(LazyAddWorkspaceFlow, props) })
}
// Marker lets client.kernel.js skip this registration when detecting
// forwarders, so only the shipped occupant is counted.
FlowSlot.sshwspFlowSlot = true

/**
 * Lazy occupant of the edit-workspace dialog's `workspace.dialogs.directoryFlow`
 * hole. The dialog renders that hole unconditionally, so this wrapper returns
 * null while the flow is closed and only fetches the add-workspace chunk when
 * `open` is true — same contract and same chunk as {@link FlowSlot}.
 *
 * Lease tokens are held here, not inside the inner flow: returning null above
 * unmounts the inner flow on EVERY picker close (`open` -> false), which right
 * after a pick happens seconds before the outer edit dialog's save RPC commits
 * the folder into `resources`. Releasing tokens on inner unmount unmounted a
 * folder still sitting unsaved in the dialog, and no reconcile ran again until
 * the periodic sweep after save committed. This wrapper's lifetime IS the outer
 * dialog's: save closes it after the RPC settles, cancel closes it without
 * committing, so releasing every collected token here is right for both.
 */
const LazyEditProjectDirectoryFlow = React.lazy(async () => {
  const loaded = await addWorkspaceModule()
  return { default: loaded.EditProjectDirectoryFlow }
})

function EditProjectFlowSlot (props) {
  const tokensRef = React.useRef(null)
  if (tokensRef.current === null) tokensRef.current = new Set()
  const reconcileRef = React.useRef(props.reconcileLeases)
  reconcileRef.current = props.reconcileLeases

  const registerLeaseToken = (token) => {
    if (typeof token === 'string' && token !== '') tokensRef.current.add(token)
  }

  React.useEffect(() => () => {
    const release = [...tokensRef.current]
    tokensRef.current.clear()
    if (release.length === 0 || typeof reconcileRef.current !== 'function') return
    try {
      const pending = reconcileRef.current({ release })
      if (pending != null && typeof pending.catch === 'function') {
        pending.catch((err) => console.warn('ssh-workspace: lease release failed', err))
      }
    } catch (err) {
      console.warn('ssh-workspace: lease release failed', err)
    }
  }, [])

  if (props.open !== true) return null
  return jsx(React.Suspense, { fallback: null, children: jsx(LazyEditProjectDirectoryFlow, { ...props, registerLeaseToken }) })
}
// Same marker as FlowSlot: this plugin's own occupant, never a shipped forwarder.
EditProjectFlowSlot.sshwspFlowSlot = true

// =========================================================================
// Panel icon (sidebar row glyph)
// =========================================================================
function RemoteWorkspaceIcon ({ size, active }) {
  return React.createElement(ServerIcon, { size, 'data-dsh-panel-entry': 'ssh-workspace' })
}

// =========================================================================
// Panel page wrapper
// =========================================================================
function RemoteWorkspacePage ({ translate, ctx }) {
  return jsx('div', { 'data-dsh-plugin': 'ssh-workspace', style: { height: '100%' }, children:
    jsx(PanelSlot, { t: translate, ctx }),
  })
}

// =========================================================================
// Remote-workspace marks, loaded in apply
// =========================================================================
//
// Boot-loaded: the MutationObserver must be installed before first paint,
// or the undecorated workspace visibly flickers on the second frame.
const marksModule = () => require.async('./client.marks.js')
// Declared for the boot publication pass; an implicit global would break
// under strict mode.
/** Which alias a session's workspace lives on (see the marks chunk). */

export {
  chunksModule,
  kernelModule,
  localeModule,
  stylesModule,
  iconsModule,
  useDialogA11y,
  useMenuKeyboard,
  DialogSlot,
  DirectoryBrowser,
  HostEditor,
  HostPowerDialog,
  HostKeyTrustDialog,
  ConnectionFailureDialog,
  ReportDialog,
  usePathDraftPreview,
  FlowSlot,
  EditProjectFlowSlot,
  flowMenuPosition,
  trackTriggerRects,
  RemoteWorkspaceIcon,
  RemoteWorkspacePage,
  PanelSlot,
  marksModule,
}
