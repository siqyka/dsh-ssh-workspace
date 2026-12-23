import * as React from 'react'
import { jsx } from 'react/jsx-runtime'
import {
  PATH_PREVIEW_DEBOUNCE_MS,
  draftDirectoryTarget,
} from './bindings.js'

export {
  DialogSlot,
  DirectoryBrowser,
  HostEditor,
  HostPowerDialog,
  ReportDialog,
  usePathDraftPreview,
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
