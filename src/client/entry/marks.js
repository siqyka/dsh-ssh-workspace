export {
  marksModule,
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
