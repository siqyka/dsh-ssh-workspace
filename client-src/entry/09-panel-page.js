import { jsx } from 'react/jsx-runtime'
import {
  PanelSlot,
} from './06-panel.js'
import {
  translate,
} from './18-apply.js'

export {
  RemoteWorkspacePage,
}

// =========================================================================
// Panel page wrapper
// =========================================================================
function RemoteWorkspacePage ({ translate, ctx }) {
  return jsx('div', { 'data-dsh-plugin': 'ssh-workspace', style: { height: '100%' }, children:
    jsx(PanelSlot, { t: translate, ctx }),
  })
}
