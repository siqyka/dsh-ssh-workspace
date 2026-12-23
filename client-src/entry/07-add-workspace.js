import * as React from 'react'
import { jsx } from 'react/jsx-runtime'
import {
  FLOW_MENU_WIDTH,
} from './bindings.js'

export {
  FlowSlot,
  flowMenuPosition,
  trackTriggerRects,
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
