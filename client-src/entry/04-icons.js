import * as React from 'react'
import {
  focusableWithin,
  nextMenuIndex,
} from './bindings.js'

export {
  iconsModule,
  useDialogA11y,
  useMenuKeyboard,
}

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
        // A dialog that is mid-request must not be dismissed by Esc: the
        // POST would continue with nothing on screen to explain it.
        if (busyRef.current) return
        event.stopPropagation()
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
