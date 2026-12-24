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
// Edit-workspace folder icon (ordinary UI override)
// =========================================================================
// Host `EditProjectDialog` folder rows are `li[data-project-folder]` whose
// FIRST direct child is the icon span (host folder glyph, or the warning
// triangle when `data-unavailable`) and whose SECOND direct child is
// `<span title={path}>` carrying the raw resource path. Remote rows spell it
// `ssh://<alias>/<abs>`, so the attribute prefix selects exactly them.
//
// This is an ordinary UI override, NOT an upstream workaround: the host simply
// exposes no per-row icon slot yet, and the selector failing (host DOM change)
// is harmless — the row keeps the host's own folder glyph. When the host grows
// a row-level icon slot, delete these rules and render the mark through it.
//
// `:not([data-unavailable])` keeps the warning triangle (and the badge that
// explains it) on an unavailable row; local rows never match the `ssh://`
// prefix and stay visually untouched.
//
// The mask draws the plugin's `RemoteMarkIcon` geometry — viewBox and both
// paths copied from `src/client/icons/index.js` (REMOTE_MARK_VIEWBOX). They are
// duplicated here because this file carries CSS text only and must not import
// the icons chunk; keep the two in sync.
const REMOTE_FOLDER_MARK_SVG = "%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='10.5 6.25 11.5 15' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M20 8 L16.5 11.5 L20 15'/%3E%3Cpath d='M12.5 11.5 L16.5 15.5 L12.5 19.5'/%3E%3C/svg%3E"
const REMOTE_FOLDER_MARK_MASK = `-webkit-mask: url("data:image/svg+xml,${REMOTE_FOLDER_MARK_SVG}") center / contain no-repeat; mask: url("data:image/svg+xml,${REMOTE_FOLDER_MARK_SVG}") center / contain no-repeat;`

/**
 * Rules that mark remote folder rows in the edit-workspace dialog.
 *
 * `supportsHas === true`: hide the host folder `<svg>` in the icon cell and
 * draw the remote mark in its place (`::after` on the same first span).
 * `supportsHas === false`: a browser without selector `:has` support would drop
 * a rule containing it entirely, so the fallback selector must not use it at
 * all: keep the host glyph and show the mark as a `::before` prefix inside the
 * path span. The fallback never hides the host glyph (nothing would replace it).
 *
 * @param {boolean} supportsHas - whether `CSS.supports('selector(:has(*))')` held.
 * @returns {string} CSS text to append to the plugin stylesheet.
 */
function folderIconRules (supportsHas) {
  if (supportsHas === true) {
    const hit = 'li[data-project-folder]:not([data-unavailable]):has(> span:nth-child(2)[title^="ssh://"])'
    return [
      '/* Edit-workspace folder rows: remote mark replacing the host folder glyph (ordinary UI override; see the comment in src/client/styles/index.js). */',
      `${hit} > span:first-child svg { display: none; }`,
      `${hit} > span:first-child::after { content: ''; display: block; width: 16px; height: 16px; background-color: currentColor; ${REMOTE_FOLDER_MARK_MASK} }`,
      '',
    ].join('\n')
  }
  // No selector `:has` support: never mention it in the selector, and keep the
  // host glyph — the mark renders as a prefix inside the path span instead.
  const fallback = 'li[data-project-folder]:not([data-unavailable]) > span:nth-child(2)[title^="ssh://"]::before'
  return [
    '/* Edit-workspace folder rows: remote mark as a path-prefix fallback where selector `:has` is unavailable (ordinary UI override). */',
    `${fallback} { content: ''; display: inline-block; width: 16px; height: 16px; margin-right: 4px; vertical-align: -3px; background-color: currentColor; ${REMOTE_FOLDER_MARK_MASK} }`,
    '',
  ].join('\n')
}

/** Whether this browser can match the `:has()` row selector. */
function supportsHasSelector () {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('selector(:has(*))')
}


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
  tag.textContent = `${FOUNDATION_CSS}${DIALOGS_CSS}${EDITORS_CSS}${folderIconRules(supportsHasSelector())}`

  document.head.appendChild(tag)
}

export {
  CHUNK,
  injectStyles,
  CSS_ID,
  folderIconRules,
  supportsHasSelector,
}
