import TOKENS_CSS from './01-tokens.css.js'
import LAYOUT_CSS from './02-layout.css.js'
import SURFACE_CSS from './03-surface.css.js'
import DIALOGS_CSS from './04-dialogs.css.js'
import POPOVER_CSS from './05-explanations.css.js'
import NARROW_PANEL_CSS from './06-narrow-panel.css.js'
import FILE_EDITOR_CSS from './07-file-editor.css.js'
import FILE_VIEW_CSS from './08-file-view.css.js'
import INLINE_EDITOR_CSS from './09-inline-editor.css.js'
import DOCUMENT_CSS from './10-document.css.js'
import SHORT_WINDOW_CSS from './11-short-windows.css.js'


/** @chunk client.styles.js */
const CHUNK = Object.freeze({
  name: 'client.styles.js',
  borrows: Object.freeze([]),
})


// =========================================================================
// Stylesheet (injected once per materialization)
// =========================================================================
// The page must have these rules before the panel draws, so `apply` awaits
// this chunk instead of deferring it to a gesture. Moving the text out of
// the main bundle keeps 529 lines of CSS out of the parse every page load
// pays for; the round trip is paid once, before anything renders.
const CSS_ID = '@shiqyka/dsh-ssh-workspace/client.css'
function injectStyles () {
  if (typeof document === 'undefined') return
  // An existing tag is REWRITTEN, not skipped. The client bundle re-runs
  // on client-HMR without a reload, so returning on every execution after
  // the first left the old stylesheet in the page. Adopting the tag keeps
  // one <style> and makes the page match the bundle.
  const existing = document.querySelector(`style[data-plugin-css="${CSS_ID}"]`)
  const tag = existing ?? document.createElement('style')
  tag.dataset.plugin = '@shiqyka/dsh-ssh-workspace'
  tag.dataset.pluginCss = CSS_ID
  tag.textContent = `${TOKENS_CSS}${LAYOUT_CSS}${SURFACE_CSS}${DIALOGS_CSS}${POPOVER_CSS}${NARROW_PANEL_CSS}${FILE_EDITOR_CSS}${FILE_VIEW_CSS}${INLINE_EDITOR_CSS}${DOCUMENT_CSS}${SHORT_WINDOW_CSS}`

  document.head.appendChild(tag)
}

export {
  CHUNK,
  injectStyles,
  CSS_ID,
}
