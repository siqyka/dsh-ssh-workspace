/**
 * @source-order
 * index.js
 * foundation.css.js
 * dialogs.css.js
 * editors.css.js
 */
import FOUNDATION_CSS from './foundation.css.js'
import DIALOGS_CSS from './dialogs.css.js'
import EDITORS_CSS from './editors.css.js'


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
  tag.textContent = `${FOUNDATION_CSS}${DIALOGS_CSS}${EDITORS_CSS}`

  document.head.appendChild(tag)
}

export {
  CHUNK,
  injectStyles,
  CSS_ID,
}
