export default `/* ---- short windows, last in the sheet ----------------------------------
   A media or container query adds NO specificity: it only decides whether its
   declarations are considered. A base rule for the same selector and property
   that appears LATER therefore wins even when the query matched, and the query
   silently does nothing — a failure with no symptom and no lint error. These
   live at the very end so that cannot happen to them.

   What they do: a short window pays for the dialog's chrome before the list
   gets anything. Tightening the form's spacing buys the rows back without
   touching a normal screen. Below ~500px the chrome itself is what starves the
   list — at 380px the title bar, form, hint and footer left the rows 23 pixels
   — so the 88vh breathing room becomes 100vh minus a small margin, the hint row
   goes, and the inputs get tighter. The form's fields are never hidden or
   scrolled: the field the user is typing into stays where it is. */
@media (max-height: 620px) {
  .sshwsp-form { padding: 10px 20px; gap: 7px; }
  .sshwsp-dirlist-hint { padding: 4px 20px 2px; }
  .sshwsp-dlg-head { padding: 10px 18px; }
  .sshwsp-dialog-footer { padding: 8px 20px; }
}
@media (max-height: 500px) {
  .sshwsp-dialog-fill { height: calc(100vh - 12px); max-height: calc(100vh - 12px); }
  .sshwsp-dirlist-hint { display: none; }
  .sshwsp-form { padding: 8px 20px; gap: 5px; }
  .sshwsp-field { gap: 2px; }
  .sshwsp-form .sshwsp-input { padding-top: 5px; padding-bottom: 5px; }
}
/* Same reasoning, same place: a reduced-motion opt-out has to be the LAST word
   on "transition" for its selector, and .sshwsp-docmode's base rule sits in
   the component section far below the other motion blocks. */
@media (prefers-reduced-motion: reduce) {
  .sshwsp-docmode { transition: none; }
}
@media (prefers-reduced-motion: reduce) {
  .sshwsp-editor-dialog, .sshwsp-editor-area { transition: none; }
}
  `
