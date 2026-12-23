import * as React from 'react'
import {
  ServerIcon,
} from './bindings.js'

export {
  RemoteWorkspaceIcon,
}

// =========================================================================
// Panel icon (sidebar row glyph)
// =========================================================================
function RemoteWorkspaceIcon ({ size, active }) {
  return React.createElement(ServerIcon, { size, 'data-dsh-panel-entry': 'ssh-workspace' })
}
