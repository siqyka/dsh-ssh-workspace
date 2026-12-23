import * as React from 'react'
import { jsx } from 'react/jsx-runtime'

export {
  PanelSlot,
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
