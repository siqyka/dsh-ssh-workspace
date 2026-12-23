export default `/* The toast root is focusable (tabIndex 0) and a click on it dismisses, so
   it needs the two states every other focusable element has. Without a
   ring, a keyboard user who tabbed into a notice could not see that they
   had, and Escape was the only thing that behaved differently. */
.sshwsp-toast:hover { border-color: var(--sshwsp-border-strong); }
.sshwsp-toast:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: var(--sshwsp-focus-offset); }
/* Events: the ring behind "what just happened". Same three-part rhythm as the
   audit row (what kind, what it said, when) but no table: the message is free
   text and the kinds are identifiers, so the middle column takes the ellipsis. */
.sshwsp-event { display: grid; grid-template-columns: 78px minmax(0, 1fr) 132px; column-gap: 12px; align-items: baseline; padding: 3px 2px; border-radius: var(--sshwsp-radius-xs); font-size: var(--sshwsp-font-xs); }
.sshwsp-event:hover { background: var(--sshwsp-surface-2); }
/* No chip behind the kind: an identifier that has to elide inside a pill reads as
   a broken pill, and these labels are two characters in Chinese. Plain mono in
   the muted colour sorts with the timestamp instead of competing with it. */
.sshwsp-event-kind { font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-muted); text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sshwsp-event-text { font-family: var(--sshwsp-mono); color: var(--sshwsp-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-right: 8px; }
.sshwsp-event-when { font-family: var(--sshwsp-mono); font-variant-numeric: tabular-nums; color: var(--sshwsp-faint); text-align: center; }
.sshwsp-event-foot { margin: 8px 0 0; font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-faint); line-height: 1.55; }
.sshwsp-toast-ok { color: var(--sshwsp-success); }
.sshwsp-toast-err { color: var(--sshwsp-danger); }
.sshwsp-toast-muted { color: var(--sshwsp-muted); }
/* The toast is a fixed frame with an action row and a collapsible detail
   block. Buttons live BELOW the message rather than replacing it, so the
   sentence that says what failed survives every action. */
.sshwsp-toast-line { display: block; }
.sshwsp-toast-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: 7px; }
.sshwsp-toast-action { appearance: none; padding: 1px 0; border: 0; background: none; color: inherit; font: inherit; font-size: var(--sshwsp-font-2xs); line-height: 1.4; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; opacity: 0.9; }
.sshwsp-toast-action:hover { opacity: 1; }
.sshwsp-toast-action:focus-visible { outline: var(--sshwsp-focus-width) solid currentColor; outline-offset: var(--sshwsp-focus-offset); border-radius: var(--sshwsp-radius-xs); }
.sshwsp-toast-action:disabled { cursor: progress; opacity: 0.55; }
.sshwsp-toast-action[hidden] { display: none; }
.sshwsp-toast-status { display: block; margin-top: 6px; font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-muted); }
.sshwsp-toast-status:empty { display: none; }
.sshwsp-toast-detail { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--sshwsp-border); color: var(--sshwsp-muted); cursor: text; }
.sshwsp-toast-detail[hidden] { display: none; }
.sshwsp-toast-detail-code { display: block; margin-bottom: 4px; font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-2xs); letter-spacing: 0.02em; opacity: 0.85; }
.sshwsp-toast-detail pre { margin: 0; max-height: 180px; overflow: auto; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-2xs); line-height: 1.45; color: var(--sshwsp-muted); user-select: text; cursor: text; }
@keyframes sshwsp-toast-in { from { opacity: 0; transform: translate(-50%, -6px); } to { opacity: 1; transform: translate(-50%, 0); } }
/* 'clip' rather than 'hidden': both keep the rounded corners, but 'hidden'
   makes this element a scroll container, and a sticky child would then stick
   to IT (which never scrolls) instead of to the dialog body. */
/* The frame is a flex column so its header can stay put while its list takes
   the remaining height. overflow: clip keeps the rounded corners without
   making the frame a scroll container — hidden would, and a sticky child
   would then stick to a box that never scrolls. */
/* No frame of its own: the dialog already has one. An inner box made the picker
   read as a widget dropped into a dialog rather than the dialog's own body — two
   borders, two radii, and rows indented 14px inside a 20px body. The rows, the
   toolbar and the target line now share the dialog's inset and hairlines divide. */
.sshwsp-browser { flex: 1 1 auto; display: flex; flex-direction: column; min-height: 0; overflow: clip; }
/* Not sticky any more: the header sits OUTSIDE the scrolling list now, so it
   never moves in the first place. Sticky is kept off deliberately — it was the
   workaround for a single-scroller layout that no longer exists. */
.sshwsp-browser-header { flex: 0 0 auto; display: flex; align-items: center; gap: 8px; padding: 10px 20px; background-color: var(--sshwsp-surface-3); background-image: linear-gradient(var(--sshwsp-surface-2), var(--sshwsp-surface-2)); border-bottom: 1px solid var(--sshwsp-border-strong); }
/* The list's own teaching line: one strip between the toolbar and the rows, at the
   dialog inset, divided by hairlines above and below. It used to sit at the RIGHT end
   of the toolbar row, where a button and a path already claim the width — the text
   that explains the rows was the first thing to be clipped, and it was not even on
   the rows it described. It wraps rather than clips, so no breakpoint has to hide it. */
.sshwsp-browser-hint { flex: 0 0 auto; padding: 6px 20px 7px; border-bottom: 1px solid var(--sshwsp-border-subtle); font-size: var(--sshwsp-font-2xs); line-height: 1.5; color: var(--sshwsp-faint); }
.sshwsp-browser-path { flex: 1; font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-xs); color: var(--sshwsp-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sshwsp-path-input { background: transparent; border: 0; padding: 0; outline: none; color: var(--sshwsp-text); cursor: text; }
/* The read-only span showed the tail of a long path with RTL; an editable
   field must keep logical order or "/root" renders as "root/". */
.sshwsp-pathbar-path.sshwsp-path-input { direction: ltr; text-align: left; }
.sshwsp-path-input:disabled { cursor: default; opacity: 0.7; }
/* The listing is the dialog's ONE scrollport.
   It used to carry a max-height of its own while .sshwsp-dialog-body scrolled
   too, so a long directory was clipped by the body at whatever point the list
   happened to overflow and the rows below that point could never be reached.
   The fix is not "let the body scroll everything": that moves the form and the
   path bar out of view while the user is picking a directory, and the whole
   dialog starts to look like a page. Instead the frame above the list
   (.sshwsp-browser-header, the form, the hint) stays put and only the rows
   move — the body becomes a flex column that never scrolls, and the list takes
   the remaining height. */
.sshwsp-browser-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; }
.sshwsp-entry { display: flex; align-items: center; gap: 10px; width: 100%; box-sizing: border-box; padding: 8px 20px; border: none; border-bottom: 1px solid var(--sshwsp-border-subtle); background: none; color: inherit; font: inherit; text-align: left; cursor: default; transition: background 100ms ease-out; }
.sshwsp-entry-dir { cursor: pointer; user-select: none; }
.sshwsp-entry:focus-visible { outline: var(--sshwsp-focus-width-thin) solid var(--sshwsp-accent); outline-offset: -1px; }
.sshwsp-entry-dir:hover { background: var(--sshwsp-hover); }
/* A file row in a directory picker: context, never a choice. It keeps the
   layout of a row (so the column reads as one list) but loses every signal of
   interactivity — a pointing hand, hover fill, focus ring — because a file here
   can be neither entered nor picked. */
.sshwsp-entry-file { cursor: default; user-select: none; color: var(--sshwsp-muted); }
.sshwsp-entry-file:hover { background: none; }
.sshwsp-entry-file .sshwsp-entry-icon { opacity: 0.75; }
/* The row a picker will act on. A left edge rule rather than a full fill: the
   hover state is already a fill, and a picked row under the pointer must still
   read as picked. */
.sshwsp-entry-picked { background: var(--sshwsp-active); box-shadow: inset 2px 0 0 var(--sshwsp-accent); }
/* The target line is a STATUS under the list, not a caption floating above it:
   it states what the button will do, so it sits between the rows and the footer
   and shares their inset. It used to be 2px from the frame edge, in mono, at
   11px — the one line that decides where the workspace lands was the hardest to
   find in the dialog. */
.sshwsp-picked { flex: 0 0 auto; padding: 10px 20px 12px; border-top: 1px solid var(--sshwsp-border-subtle); font-size: var(--sshwsp-font-xs); color: var(--sshwsp-muted); overflow-wrap: anywhere; }
/* Host file tree (DSH's own Files tab): selection is painted onto the host's
   rows through classes of our own. Nothing here targets a host class name, so a
   restyle upstream cannot silently drop the highlight — and a selected row is
   still the host's row, with the host's handlers, underneath. */
.sshwsp-tree-row-selected { background: color-mix(in srgb, var(--sshwsp-accent) 14%, transparent) !important; }
.sshwsp-tree-row-selected > button { background: transparent; }
.sshwsp-tree-row-cursor > button { outline: var(--sshwsp-focus-width-thin) solid var(--sshwsp-accent); outline-offset: -1px; border-radius: var(--sshwsp-radius-xs); }
/* The in-place rename editor. It is PORTALED to <body>, so it is positioned
   against the viewport from the row's name span; nothing here may assume it is
   a descendant of the row it edits. */
.sshwsp-inline-rename { position: fixed; z-index: var(--sshwsp-z-menu); box-sizing: border-box; padding: 0 4px; border: 1px solid var(--sshwsp-accent); border-radius: var(--sshwsp-radius-xs); background: var(--sshwsp-surface-3); color: var(--sshwsp-text); font: inherit; font-size: var(--sshwsp-font-sm); outline: none; }
.sshwsp-inline-rename[aria-invalid="true"] { border-color: var(--sshwsp-danger); }

.sshwsp-entry:last-child { border-bottom: none; }
.sshwsp-entry-icon { width: 16px; height: 16px; color: var(--sshwsp-muted); flex-shrink: 0; }
/* The host this workspace points at is gone from the host list. Red, not
   dimmed: this is not a state to live with, it is the reason every action on
   the row will fail, and the tooltip says which host to add back. */
.sshwsp-hostgone { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 16px; height: 16px; border: 1px solid var(--sshwsp-danger); border-radius: var(--sshwsp-radius-round); font-size: var(--sshwsp-font-xs); font-weight: 700; line-height: 1; color: var(--sshwsp-danger-text); background: var(--sshwsp-danger-soft); }
.sshwsp-entry-name { flex: 1; font-size: var(--sshwsp-font-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sshwsp-entry-meta { font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-faint); font-family: var(--sshwsp-mono); font-variant-numeric: tabular-nums; }
/* Wraps because an armed row carries two checkboxes AND two buttons: in a narrow
   panel those four items are wider than the row, and pushing the last button out
   of view would hide the confirm that the flow exists to make explicit. */
.sshwsp-mount { border: 1px solid var(--sshwsp-border); border-radius: var(--sshwsp-radius-sm); padding: 10px 13px; margin-bottom: 6px; display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; transition: border-color 120ms ease-out; }
.sshwsp-mount:hover { border-color: var(--sshwsp-border-strong); }
/* A mount row stacks its name and its path. The name is what the sidebar calls
   the workspace and the path is what every dialog asks for; the row used to
   carry only the path, which made a list of \`/home/x/similar-looking\` entries
   impossible to scan, so the name goes on top and the path stays underneath in
   the mono face. */
.sshwsp-mount-info { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.sshwsp-mount-titlerow { display: flex; align-items: center; gap: 7px; min-width: 0; }
.sshwsp-mount-title { font-size: var(--sshwsp-font-md); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sshwsp-mount .sshwsp-entry-icon { color: var(--sshwsp-faint); }
/* The mono line inside the stacked block must not claim the row's free space:
   the buttons are still the row's right edge. */
.sshwsp-mount-info .sshwsp-mount-path { flex: 0 0 auto; }
.sshwsp-mount-path { flex: 1; font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* A quiet state marker ("detached"): a bordered chip rather than a coloured
   badge, because the state is not an alert — the row itself is dimmed, and the
   chip only has to name why. */
.sshwsp-badge { flex: none; padding: 1px 7px; border: 1px solid var(--sshwsp-border); border-radius: var(--sshwsp-radius-sm); color: var(--sshwsp-faint); font-size: var(--sshwsp-font-2xs); line-height: 1.5; white-space: nowrap; }
/* A workspace whose HOST is switched off: same dim treatment as the sidebar
   rows, for the same reason, and likewise no pointer-events:none — the row still
   carries Unmount/Delete, and the switch lives one tab away. */
.sshwsp-mount-hostoff { opacity: 0.55; }
/* A detached workspace row: dimmed but fully legible, and never given
   pointer-events:none — the whole point of the row is its Enable button. */
.sshwsp-mount-off { opacity: 0.62; }
.sshwsp-mount-off .sshwsp-mount-path { color: var(--sshwsp-faint); }
/* The "also remove the workspace record" opt-in inside an armed unmount row.
   It stays a checkbox rather than a second button because the two actions
   differ only in scope, and picking the wrong button here is unrecoverable
   for the row's visibility. */
.sshwsp-check { display: inline-flex; align-items: center; gap: 6px; font-size: var(--sshwsp-font-xs); color: var(--sshwsp-muted); cursor: pointer; white-space: nowrap; }
.sshwsp-check input { margin: 0; cursor: pointer; }
/* Sidebar rows for detached workspaces. Set by passRemoteMarks; display-only,
   so a click still reaches DSH and the panel's Enable button stays the way
   back. Intercepting the host's own row click would break on its next
   redesign, which is a worse trade than a row that opens and shows an error. */
[data-sshwsp-disabled="1"] { opacity: 0.5; }
/* A workspace whose HOST is switched off: same dimming, different reason. The
   attribute is set by the marks pass from \`/status.disabledHosts\`; it is a hint
   — the row still opens, and switching the host back on clears it. */
[data-sshwsp-hostoff="1"] { opacity: 0.55; }
[data-sshwsp-hostoff="1"] [data-row-key] { pointer-events: auto; }
/* The power glyph marks the WORKSPACE header only. Applying it to every
   attribute carrier would stamp one on each session row too, which reads as
   "N separate switches" rather than "this workspace is off".

   Drawn as a masked SVG, not as the U+23FB character it started as: that code
   point is absent from the UI fonts this app ships with, so the row rendered a
   tofu box — a marker that reads as a glyph bug, which is worse than no marker
   at all. The mask paints the shape in currentColor, so it keeps following the
   theme the way a text glyph would. */
[data-row-key^="workspace:"][data-sshwsp-disabled="1"]::after {
  content: "";
  display: inline-block;
  flex: none;
  width: 10px;
  height: 10px;
  margin-left: 6px;
  background-color: currentColor;
  -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='2.2' stroke-linecap='round'%3E%3Cpath d='M8 2.4v5.4'/%3E%3Cpath d='M12.4 4.7a5.8 5.8 0 1 1-8.8 0'/%3E%3C/svg%3E") center / contain no-repeat;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='2.2' stroke-linecap='round'%3E%3Cpath d='M8 2.4v5.4'/%3E%3Cpath d='M12.4 4.7a5.8 5.8 0 1 1-8.8 0'/%3E%3C/svg%3E") center / contain no-repeat;
}
/* Nothing is disabled here — only dimmed. The dimming is the whole message:
   "this workspace is detached". Clicks still go through to DSH, so a session
   opens and its row actions fire exactly as they would on a mounted workspace;
   whatever the host then refuses (a file read, a command) says so itself, in
   the place the user is already looking, instead of the sidebar swallowing the
   click and leaving them to guess why. */
/* Empty / loading / error placeholders. Every section renders one of these
   before it has rows, so this rule must exist even while the surrounding
   layout is being reworked: without it the placeholder collapses to an
   unstyled line and the panel looks half-loaded. */
/* An empty section says so in a dashed well instead of a bare line of grey text:
   a line of text there reads as a rendering failure, and the well is the one
   shape that says "this space is reserved" without inventing a card. */
.sshwsp-empty { text-align: center; padding: 26px 16px; color: var(--sshwsp-faint); font-size: var(--sshwsp-font-sm); border: 1px dashed var(--sshwsp-border); border-radius: var(--sshwsp-radius-sm); }
/* The reason behind an empty section: smaller, left-aligned, and NOT centred —
   it is a diagnosis, not a placeholder, and centring it would read as decoration. */
.sshwsp-empty-detail { margin-top: 6px; font-size: var(--sshwsp-font-xs); line-height: 1.5; word-break: break-word; opacity: 0.85; }
/* Dialog prose: distinct from a field label and from the hint line below it. */
.sshwsp-dialog-text { margin: 0 0 10px; font-size: var(--sshwsp-font-sm); line-height: 1.55; }
.sshwsp-dialog-hint { margin: 10px 0 0; font-size: var(--sshwsp-font-xs); line-height: 1.5; opacity: 0.8; }
/* The lead sentence of a confirm: the one line that has to be read, so it is the body
   size at full strength while everything after it steps down. */
.sshwsp-power-lead { margin: 0 0 12px; font-size: var(--sshwsp-font-sm); line-height: 1.55; }
/* What will be cut: a muted list, one line per resource, counted from the live host
   rather than described in prose, so the same dialog serves "2 shells" and "nothing". */
.sshwsp-power-list { margin: 0 0 14px; padding-left: 20px; color: var(--sshwsp-muted); font-size: var(--sshwsp-font-xs); line-height: 1.9; }
.sshwsp-power-idle { margin: 0 0 14px; color: var(--sshwsp-muted); font-size: var(--sshwsp-font-xs); line-height: 1.55; }
/* A band, not another grey line: "the host stays unusable until you switch it back
   on, and switching it back on does not reconnect it" is the consequence the user is
   agreeing to, and it has to outrank the reassurance that follows it. */
.sshwsp-warnnote { margin: 0; padding: 9px 12px; font-size: var(--sshwsp-font-xs); line-height: 1.55; color: var(--sshwsp-warn-text); background: var(--sshwsp-warn-soft); border: 1px solid var(--sshwsp-warn-line); border-radius: var(--sshwsp-radius-sm); }
.sshwsp-power-stays { margin: 10px 0 0; font-size: var(--sshwsp-font-xs); line-height: 1.5; color: var(--sshwsp-muted); }
/* Layout of the add-a-forward row: fixed footprint, not a stretched field.
   The host select is capped at 180px (half of the old 360px ceiling) and the
   two port boxes stay pinned to what a 7-digit port needs; leftover space on
   the right is simply empty. justify-content: flex-start keeps the row packed
   left instead of spreading the controls apart, and flex-wrap is the escape
   valve on a narrow panel — the row breaks rather than crushing the alias
   into an ellipsis.
   Scoping both rules under .sshwsp-forward-new is load-bearing, not cosmetic:
   .sshwsp-input sets width:100% with a single class, so a bare
   .sshwsp-input-port loses to it on source order however wide it declares
   itself. That is exactly what let every port box claim the full row and
   squeeze the select down to min-content.
   88px = 2px border + 16px padding + 70px of text: seven digits at 13px need
   ~51px, and the zh placeholder "默认同远端" (5 CJK glyphs, ~65px) fits. */
.sshwsp-forward-new { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; justify-content: flex-start; margin: 0 0 8px; }
.sshwsp-forward-new .sshwsp-select { flex: 0 1 180px; width: 180px; min-width: 90px; max-width: 180px; }
.sshwsp-forward-new .sshwsp-input-port { flex: 0 0 auto; width: 88px; padding-left: 8px; padding-right: 8px; font-variant-numeric: tabular-nums; appearance: textfield; -moz-appearance: textfield; }
.sshwsp-forward-new .sshwsp-btn { flex: 0 0 auto; }
/* The spinner steals ~15px of the box and pushes the placeholder into an
   ellipsis. A port is typed, not stepped (min/max/validation still apply):
   drop it. */
.sshwsp-forward-new .sshwsp-input-port::-webkit-outer-spin-button,
.sshwsp-forward-new .sshwsp-input-port::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
.sshwsp-forward-row { flex-wrap: wrap; }
/* A saved mapping with no live listener is dimmed, but stays fully operable:
   the row must still be readable enough to decide whether to turn it on. */
.sshwsp-forward-off .sshwsp-mount-path { color: var(--sshwsp-faint); }
.sshwsp-forward-error { flex-basis: 100%; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The shared .sshwsp-check spreads label and box to opposite ends, which is
   right for a two-line row but wrong here: the box must sit beside the label
   it belongs to, not float away from it. Compounded so it outranks
   .sshwsp-check regardless of where this rule lands in the sheet.
   display/flex-direction are repeated here on purpose: .sshwsp-check declares
   neither, relying on the .sshwsp-field class for display:flex, and this label
   does not carry that class. Without them the row falls back to display:inline
   and the title drops onto its own line.
   It lives in the section head now, so it carries no margin and no rule of its
   own: a separator under a title that already has margin-bottom reads as a
   divider between two sections that are the same section. */
.sshwsp-check.sshwsp-forward-autostart { display: flex; flex-direction: row; align-items: center; margin: 0; padding: 0; justify-content: flex-start; gap: 8px; white-space: nowrap; }
/* The host card's auto-connect checkbox: box beside its label, not pushed to the
   far end of the actions row by the shared two-line .sshwsp-check rule. */
/* "Connect on startup" is a persisted intent stored by the host, so its marker
   does not belong in the action row: actions do something now, this one only
   records what will happen at the next start. Pinned to the card's top-right
   corner it also stops moving when the action row changes shape (test → confirm
   → back), which a four-button row would otherwise do to it. The alias reserves
   the width it occupies; the narrow layout puts it back in the flow. */
.sshwsp-check.sshwsp-host-autoconnect { position: absolute; top: 9px; right: 11px; display: inline-flex; flex-direction: row; align-items: center; justify-content: flex-start; gap: 7px; padding: 4px 8px; border: 1px solid var(--sshwsp-border); border-radius: var(--sshwsp-radius-sm); background: var(--sshwsp-surface); white-space: nowrap; }
.sshwsp-check.sshwsp-host-autoconnect .sshwsp-check-text { font-size: var(--sshwsp-font-2xs); white-space: nowrap; }
/* The checkbox is DRAWN as a switch but stays a native input: the value, the
   space/enter behaviour, the disabled state and the ring all come from the
   browser, and nothing in the markup has to imitate a two-state control. The
   track uses the text colour when on, which is near-black in the light theme
   and near-white in the dark one — a fixed dark track would disappear in the
   dark panel, which is exactly the mistake a hardcoded near-black makes. */
.sshwsp-check.sshwsp-host-autoconnect input[type="checkbox"] { appearance: none; -webkit-appearance: none; position: relative; flex: 0 0 auto; width: 30px; height: 17px; margin: 0; padding: 0; border: 0; border-radius: var(--sshwsp-radius-pill); background: var(--sshwsp-track); transition: background 160ms ease-out; cursor: pointer; }
.sshwsp-check.sshwsp-host-autoconnect input[type="checkbox"]::after { content: ''; position: absolute; top: 2px; left: 2px; width: 13px; height: 13px; border-radius: var(--sshwsp-radius-round); background: var(--sshwsp-surface); box-shadow: 0 1px 2px var(--sshwsp-border-strong); transition: transform 160ms ease-out; }
.sshwsp-check.sshwsp-host-autoconnect input[type="checkbox"]:checked { background: var(--sshwsp-text); }
.sshwsp-check.sshwsp-host-autoconnect input[type="checkbox"]:checked::after { transform: translateX(13px); }
.sshwsp-check.sshwsp-host-autoconnect input[type="checkbox"]:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: var(--sshwsp-focus-offset); }
.sshwsp-check.sshwsp-host-autoconnect input[type="checkbox"]:disabled { opacity: 0.6; cursor: progress; }
.sshwsp-porthint { font-size: var(--sshwsp-font-2xs); margin: -2px 0 8px; color: var(--sshwsp-faint); }
.sshwsp-porthint-busy { color: var(--sshwsp-warn); }
.sshwsp-porthint-free { color: var(--sshwsp-success); }
/* Base size for a port box used outside the forward row (none today). Inside
   .sshwsp-forward-new the scoped rule above takes over, since a single class
   here would lose to .sshwsp-input's width:100%. */
.sshwsp-input-port { width: 88px; flex: none; }
/* The host-scheme box and its Save button. Same trap as the forward row: the
   bare .sshwsp-input declares width:100%, so the field is scoped here rather
   than styled by the shared class alone. The box is capped instead of
   stretched — a scheme name is short, and a full-width field would suggest it
   takes a path. */
.sshwsp-passthrough-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; justify-content: flex-start; margin: 0 0 8px; }
.sshwsp-passthrough-row .sshwsp-input { flex: 0 1 160px; width: 160px; min-width: 90px; max-width: 160px; }
.sshwsp-passthrough-row .sshwsp-btn { flex: 0 0 auto; }
/* Both settings are meaningless while localPassthrough is empty, and saying so
   is the only way a user learns why the controls do nothing. Left-aligned and
   small: this is a diagnosis, not a placeholder or a title. */
.sshwsp-passthrough-off { margin: 0 0 10px; font-size: var(--sshwsp-font-xs); line-height: 1.5; color: var(--sshwsp-warn); }
/* The panel's one exit: an ask and three links, below a hairline, at the very
   bottom of settings. They belong to settings because that is where a reader goes
   looking for "what is this thing", but they may not sit WITH the settings: none
   of them changes how the plugin behaves, and a row you cannot set is noise in a
   list of rows you can. The hairline is what separates "things to set" from
   "things to leave to", so it is drawn once, not around each half. */
.sshwsp-about {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 20px;
  margin: 26px 0 0;
  padding: 16px 0 2px;
  border-top: 1px solid var(--sshwsp-border-subtle);
}
/* One link, three weights: the icon is the quietest (it is decoration), the lead
   sentence is muted (it asks a question), and the action half takes the text
   colour at 600 (it is the only thing here to click). Hover darkens the whole
   line rather than underlining two words of it. */
.sshwsp-about-star {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 22px;
  color: var(--sshwsp-muted);
  font-size: var(--sshwsp-font-xs);
  line-height: 1.4;
  text-decoration: none;
  cursor: pointer;
}
.sshwsp-about-star:hover { color: var(--sshwsp-text); }
.sshwsp-about-star:focus-visible,
.sshwsp-about-link:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: 3px; border-radius: var(--sshwsp-radius-xs); }
.sshwsp-about-star > svg { flex: none; }
.sshwsp-about-cta { color: var(--sshwsp-text); font-weight: 600; }
.sshwsp-about-links { display: flex; align-items: center; gap: 16px; }
.sshwsp-about-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 22px;
  color: var(--sshwsp-muted);
  font-size: var(--sshwsp-font-xs);
  line-height: 1.4;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
}
.sshwsp-about-link:hover { color: var(--sshwsp-text); }
/* The arrow leaves with the pointer: 1px up and 1px right, the direction the link
   actually goes. It is the only motion in this corner, and it is the honest one —
   a colour change alone says "hovered", not "leaves the app". */
.sshwsp-about-link > svg { flex: none; transition: transform 120ms ease-out; }
.sshwsp-about-link:hover > svg { transform: translate(1px, -1px); }
@media (prefers-reduced-motion: reduce) {
  .sshwsp-about-link > svg { transition: none; }
  .sshwsp-about-link:hover > svg { transform: none; }
}
/* A section with more than five rows becomes a scrolling viewport rather than
   a page-long column. CappedList sets max-height inline from the measured
   height of the first five rows; these rules only supply the flex column and,
   once it actually overflows, the scrolling.
   The gutter is reserved ALWAYS while scrolling (scrollbar-gutter: stable),
   because a scrollbar that appeared only on the sixth row would narrow the
   panel and reflow every row in it — a jump on the exact interaction that
   caused it. It is NOT reserved for a short list: those must render exactly
   as they did before the cap existed, with no 10px slot for an absent bar.
   overscroll-behavior keeps a flick at the end of a list from scrolling the
   whole panel behind it. */
.sshwsp-cap { display: flex; flex-direction: column; gap: 6px; }
.sshwsp-cap-scroll { overflow-y: auto; overscroll-behavior: contain; scrollbar-gutter: stable; padding-right: 2px; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; }
/* Hosts and forwards are cards/rows that already bring their own bottom
   margin. Inside a flex column those margins stack ON TOP of the gap (they do
   not collapse), so a capped list would be spaced twice as loose as the same
   list uncapped. The cap owns the spacing; the rows drop theirs. */
.sshwsp-cap > .sshwsp-card, .sshwsp-cap > .sshwsp-mount { margin-bottom: 0; }
.sshwsp-conn { display: inline-flex; align-items: center; gap: 6px; font-size: var(--sshwsp-font-xs); font-weight: 400; font-variant-numeric: tabular-nums; }
/* The state word next to the dot. Three classes instead of an inline colour:
   the panel contract keeps Host tokens in the stylesheet, and these three are
   also the only states the card can be in, so naming them makes the pair with
   the dot visible in one place. */
.sshwsp-conn-state-good { color: var(--sshwsp-success); }
.sshwsp-conn-state-bad { color: var(--sshwsp-danger); }
.sshwsp-conn-state-idle { color: var(--sshwsp-faint); }
.sshwsp-conn-busy { color: var(--sshwsp-faint); }
.sshwsp-dot { width: 6px; height: 6px; border-radius: var(--sshwsp-radius-round); flex-shrink: 0; }
.sshwsp-dot-ok { background: var(--sshwsp-success); }
.sshwsp-dot-err { background: var(--sshwsp-danger); }
.sshwsp-dot-warn { background: var(--sshwsp-warn); }
.sshwsp-error { color: var(--sshwsp-danger); font-size: var(--sshwsp-font-xs); margin-top: 4px; }
/* A probe answer reads as a status, not an error: the same sentence in the
   danger colour would tell a user their host is broken when the form merely
   has not been tested yet. Only the failure half borrows the alert colour. */
.sshwsp-probe { font-size: var(--sshwsp-font-xs); margin-top: 4px; font-variant-numeric: tabular-nums; }
.sshwsp-probe-ok { color: var(--sshwsp-success); }
.sshwsp-probe-err { color: var(--sshwsp-danger); }
.sshwsp-backdrop { position: fixed; inset: 0; background: var(--sshwsp-mask); display: flex; align-items: center; justify-content: center; z-index: var(--sshwsp-z-mask); animation: sshwsp-fade-in 120ms ease-out; }
.sshwsp-dialog { background: var(--sshwsp-surface-3); border: 1px solid var(--sshwsp-border); border-radius: var(--sshwsp-radius-md); width: 620px; max-width: 90vw; max-height: min(86vh, 720px); display: flex; flex-direction: column; box-shadow: var(--sshwsp-shadow); animation: sshwsp-dialog-in 140ms ease-out; }
.sshwsp-dialog-narrow { width: 480px; }
/* Dialogs whose body holds a scrolling list need a HEIGHT, not just a cap: with
   only max-height the box shrinks to its content and flex: 1 on the list has
   nothing to divide, so the list would never scroll and the whole dialog would
   grow past the viewport instead. */
/* The height is a MINIMUM, not a fixed box. A fixed 88vh left a directory with
   three entries in a 760px frame with 300px of blank below it — the frame
   promised content it did not have. The floor keeps the list usable when it
   does scroll; the cap keeps the dialog inside the window. */
.sshwsp-dialog-fill { height: auto; min-height: min(360px, 60vh); max-height: min(86vh, 720px); }
.sshwsp-dialog-title { padding: 16px 20px; font-size: var(--sshwsp-font-lg); font-weight: 600; border-bottom: 1px solid var(--sshwsp-border-strong); }
/* The body is a flex COLUMN, not a scrollport: the dialog owns the height, the
   body hands the leftover space to whichever child is the scroller (the
   directory list), and everything else stays where it is. overflow: hidden
   keeps a stray wide child from painting outside the rounded frame without
   making the body a second scroll container. */
.sshwsp-dialog-body { padding: 0; overflow: hidden; flex: 1; min-height: 0; display: flex; flex-direction: column; }
/* A PROSE body carries its own inset, and this rule must come AFTER the one above:
   both are a single class deep, so the later declaration wins. The shell hands out
   padding 0 because a list usually owns its inner margins (the directory browser);
   in a confirm the paragraphs ARE the content, and they sat on the frame border. */
.sshwsp-dialog-body-pad { padding: 18px 20px 20px; }
/* The report keeps its own line breaks but WRAPS: a report is read line by
   line, and horizontal scrolling makes the reader drag sideways to finish a
   sentence. 'pre-wrap' preserves the report's own newlines and its leading
   indentation while letting long lines flow.

   Lines are separate elements because the tone is per line. The tones are not
   decoration: a report is scanned for the one line that says what is broken,
   and one flat colour is what made every line look alike. 'warn' is a line the
   report marked WARN, 'bad' is a thing that is actually broken (a seam that
   failed, a key accepted but not pinned, a store that could not be read). */
.sshwsp-report-body { display: block; box-sizing: border-box; width: 100%; min-height: 360px; max-height: 60vh; margin: 0; padding: 14px 18px; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; background: var(--sshwsp-surface); color: var(--sshwsp-text); border: 0; font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-xs); line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; overflow-y: auto; overflow-x: hidden; }
.sshwsp-report-body:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: -2px; }
.sshwsp-report-line { min-height: 1.55em; }
.sshwsp-report-line-head { color: var(--sshwsp-text); font-weight: 600; }
.sshwsp-report-line-warn { color: var(--sshwsp-warn); }
.sshwsp-report-line-bad { color: var(--sshwsp-danger); font-weight: 500; }
.sshwsp-report-line-unknown { color: var(--sshwsp-muted); }
.sshwsp-report-line-ok { color: var(--sshwsp-success); }
.sshwsp-dialog-footer { padding: 12px 20px; border-top: 1px solid var(--sshwsp-border-strong); display: flex; justify-content: flex-end; gap: 8px; }
`
