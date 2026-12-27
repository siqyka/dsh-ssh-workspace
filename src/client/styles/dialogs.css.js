export default `/* The dialog's fixed head. It never scrolls and never shrinks: the whole point
   of this layout is that the fields stay where they are while the listing
   moves, and a form with its own scrollbar is the same complaint one level
   down. On a short window it is the form's own PADDING that gives way (the
   height queries at the end of this dialog section), never its content. */
.sshwsp-form { flex: 0 0 auto; box-sizing: border-box; padding: 16px 20px; display: flex; flex-direction: column; gap: 12px; }
/* The host editor form can outgrow the dialog once a host-key card joins it;
   the scroll lives in a wrapper so the shared dialog body stays a flex column
   and the directory browser's form stays fixed above its own scrolling list. */
.sshwsp-dialog-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; }
.sshwsp-rename-list { display: flex; flex-direction: column; gap: 10px; max-height: min(42vh, 320px); overflow-y: auto; overscroll-behavior: contain; padding-right: 2px; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; }
.sshwsp-form-row { display: flex; gap: 12px; }
.sshwsp-field { display: flex; flex-direction: column; gap: 4px; flex: 1; min-width: 0; }
.sshwsp-field-label { font-size: var(--sshwsp-font-xs); color: var(--sshwsp-muted); }
.sshwsp-field-hint { font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-faint); }
/* Host editor wide form. Scoped to host-prefixed classes so the other dialogs
   sharing form, field and check classes keep their own stacked layout. */
.sshwsp-host-dialog { width: 840px; }
.sshwsp-form.sshwsp-host-form { padding: 20px 26px 18px; gap: 11px; }
.sshwsp-host-row { display: flex; align-items: flex-start; gap: 16px; }
.sshwsp-host-row-label { flex: 0 0 92px; padding-top: 6px; font-size: var(--sshwsp-font-sm); color: var(--sshwsp-muted); text-align: right; line-height: 1.45; }
.sshwsp-req-mark { color: var(--sshwsp-danger-text); margin-right: 3px; }
.sshwsp-host-row-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.sshwsp-host-addr { display: flex; align-items: center; gap: 10px; }
.sshwsp-host-addr-sep { color: var(--sshwsp-faint); font-weight: 600; }
.sshwsp-host-port { flex: 0 0 112px; }
.sshwsp-host-seg { align-self: flex-start; }
.sshwsp-host-seg .sshwsp-seg-btn { padding: 5px 18px; font-size: var(--sshwsp-font-sm); }
.sshwsp-host-adv { margin-top: 2px; border: 1px solid var(--sshwsp-border); border-radius: var(--sshwsp-radius-sm); background: var(--sshwsp-surface); }
.sshwsp-host-adv-toggle { display: flex; align-items: center; gap: 8px; width: 100%; padding: 9px 14px; border: 0; background: transparent; color: var(--sshwsp-text); font: inherit; font-size: var(--sshwsp-font-sm); font-weight: 500; cursor: pointer; text-align: left; border-radius: var(--sshwsp-radius-sm); }
.sshwsp-host-adv-toggle:hover { background: var(--sshwsp-hover); }
.sshwsp-host-adv-toggle:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: 1px; }
.sshwsp-host-adv-caret { display: inline-block; width: 0; height: 0; border-left: 5px solid var(--sshwsp-muted); border-top: 4px solid transparent; border-bottom: 4px solid transparent; transition: transform 120ms ease-out; }
.sshwsp-host-adv-caret-on { transform: rotate(90deg); }
.sshwsp-host-adv-body { padding: 12px 14px 14px; border-top: 1px solid var(--sshwsp-border-subtle); display: flex; flex-direction: column; gap: 12px; }
.sshwsp-host-dir { display: flex; gap: 8px; align-items: center; }
.sshwsp-host-browse-btn { flex: 0 0 auto; min-height: 30px; padding: 5px 14px; }
.sshwsp-host-jumps { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.sshwsp-host-jump-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.sshwsp-host-jump-select { flex: 0 0 132px; width: auto; min-width: 0; }
.sshwsp-host-jump-row .sshwsp-input { flex: 1; width: auto; min-width: 0; }
.sshwsp-host-jump-btn { flex: 0 0 auto; min-height: 30px; padding: 5px 9px; }
.sshwsp-host-jump-add { align-self: flex-start; }
.sshwsp-host-jump-preview { font-size: var(--sshwsp-font-xs); color: var(--sshwsp-text); }
.sshwsp-host-jump-hint { font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-muted); }
.sshwsp-host-switches { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 52px; }
.sshwsp-check.sshwsp-host-switch { display: inline-flex; align-items: center; width: auto; justify-content: flex-start; gap: 10px; white-space: nowrap; padding: 2px 0; text-align: left; }
.sshwsp-host-switch-title { display: inline-flex; align-items: center; gap: 6px; font-size: var(--sshwsp-font-sm); color: var(--sshwsp-text); }
/* Switch tooltips open upward so they never drop below the dialog / viewport. */
.sshwsp-tip-up .sshwsp-tip { top: auto; bottom: calc(100% + 8px); }
.sshwsp-keypath { display: flex; align-items: stretch; gap: 8px; }
.sshwsp-btn.sshwsp-key-btn { flex: 0 0 auto; width: 36px; padding: 0; display: inline-flex; align-items: center; justify-content: center; }
.sshwsp-host-test-line { margin-right: auto; display: inline-flex; align-items: center; gap: 6px; font-size: var(--sshwsp-font-xs); color: var(--sshwsp-muted); min-width: 0; line-height: 1.4; }
.sshwsp-host-test-dot { flex: 0 0 auto; width: 7px; height: 7px; border-radius: var(--sshwsp-radius-round); background: var(--sshwsp-faint); }
.sshwsp-host-test-ok .sshwsp-host-test-dot { background: var(--sshwsp-success); }
.sshwsp-host-test-ok { color: var(--sshwsp-text); }
.sshwsp-host-test-err .sshwsp-host-test-dot { background: var(--sshwsp-danger); }
.sshwsp-host-test-err { color: var(--sshwsp-danger-text); }
.sshwsp-host-test-text { overflow-wrap: anywhere; }
.sshwsp-key-dialog { width: 560px; }
.sshwsp-key-body { display: flex; flex-direction: column; gap: 8px; padding: 12px 16px 14px; flex: 1; min-height: 0; }
.sshwsp-key-bar { display: flex; gap: 8px; align-items: center; }
.sshwsp-key-quick { display: flex; gap: 8px; }
.sshwsp-key-list { max-height: min(46vh, 360px); min-height: 140px; border: 1px solid var(--sshwsp-border); border-radius: var(--sshwsp-radius-sm); }
.sshwsp-key-list .sshwsp-entry { cursor: pointer; user-select: none; padding: 7px 12px; }
.sshwsp-key-list .sshwsp-entry:hover { background: var(--sshwsp-hover); }
.sshwsp-key-empty { padding: 24px 12px; text-align: center; color: var(--sshwsp-muted); font-size: var(--sshwsp-font-xs); }
.sshwsp-key-picked { margin-right: auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--sshwsp-font-xs); color: var(--sshwsp-muted); }
.sshwsp-key-btns { display: flex; gap: 8px; flex: 0 0 auto; }
@media (max-width: 680px) {
  .sshwsp-form.sshwsp-host-form { padding: 14px 16px; }
  .sshwsp-host-row { flex-direction: column; gap: 5px; }
  .sshwsp-host-row-label { flex: 0 0 auto; padding-top: 0; text-align: left; }
  .sshwsp-host-switches { flex-direction: column; align-items: flex-start; gap: 10px; }
  .sshwsp-host-jump-row { flex-wrap: wrap; }
  .sshwsp-host-jump-select { flex: 1 1 100%; }
}

/* The host select's leading glyph is decoration, so it is positioned out of the
   layout instead of sitting in it; the select carries the padding that clears it.
   The glyph is the plugin's own remote mark (two chevrons), not a globe: every
   remote thing in this panel wears that mark, and a globe said "the internet"
   where the field means "which saved SSH host". */
.sshwsp-select-adorn { position: absolute; left: 9px; top: 50%; transform: translateY(-50%); display: inline-flex; align-items: center; color: var(--sshwsp-muted); pointer-events: none; }
/* ---- explanations on demand ---------------------------------------------
   Three rules are long enough that stating them inline buries the controls they
   explain, and short enough that hiding them in a title attribute makes them
   undiscoverable. A focusable mark plus a bubble satisfies both: the text is
   there on hover, on keyboard focus and on a tap, and the panel stays short.
   The mark is focusable, so the bubble hangs off focus-within rather than
   :hover alone — a keyboard user must be able to reach it. Dynamic state (a
   port probe result, a save outcome) never goes in here: it has to be readable
   without asking. */
.sshwsp-field-label-row { display: flex; align-items: center; gap: 6px; }
.sshwsp-tipwrap { position: relative; display: inline-flex; align-items: center; }
.sshwsp-tipmark { display: inline-flex; flex: 0 0 auto; align-items: center; justify-content: center; box-sizing: border-box; width: 15px; height: 15px; border: 1px solid var(--sshwsp-border-strong); border-radius: var(--sshwsp-radius-pill); color: var(--sshwsp-muted); font-size: var(--sshwsp-font-2xs); line-height: 1; font-weight: 600; cursor: help; }
.sshwsp-tipmark:hover { color: var(--sshwsp-text); border-color: var(--sshwsp-text); }
.sshwsp-tipmark:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: 2px; }
.sshwsp-tip { position: absolute; left: -6px; top: calc(100% + 8px); z-index: var(--sshwsp-z-menu); display: none; box-sizing: border-box; width: max-content; max-width: min(280px, 70vw); padding: 8px 10px; border-radius: var(--sshwsp-radius-sm); background: var(--sshwsp-text); color: var(--sshwsp-surface); font-size: var(--sshwsp-font-xs); font-weight: 400; line-height: 1.55; letter-spacing: 0; text-align: left; white-space: normal; box-shadow: var(--sshwsp-shadow); }
.sshwsp-tipwrap:hover .sshwsp-tip, .sshwsp-tipwrap:focus-within .sshwsp-tip { display: block; }
.sshwsp-check { flex-direction: row; align-items: center; justify-content: space-between; gap: 12px; cursor: pointer; }
.sshwsp-check-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.sshwsp-check input[type="checkbox"] { flex: 0 0 auto; width: 16px; height: 16px; margin: 0; accent-color: var(--sshwsp-accent); cursor: pointer; }
/* A settings switch, not a checkbox.
   The panel's checkboxes answer "include this?" — the ones in a settings row
   answer "is this on?", and a 16px box makes the user read the sentence to tell
   which way it is set. Same geometry as the host card's autoconnect switch, so
   the two are recognisably the same control; the class only appears on an
   input, and only the settings rows use it (the delete dialog keeps boxes,
   because ticking a box there is a selection, not a state). */
.sshwsp-check input[type="checkbox"].sshwsp-switch { appearance: none; -webkit-appearance: none; position: relative; flex: 0 0 auto; width: 30px; height: 17px; margin: 0; padding: 0; border: 0; border-radius: var(--sshwsp-radius-pill); background: var(--sshwsp-track); transition: background 160ms ease-out; cursor: pointer; }
.sshwsp-check input[type="checkbox"].sshwsp-switch::after { content: ''; position: absolute; top: 2px; left: 2px; width: 13px; height: 13px; border-radius: var(--sshwsp-radius-round); background: var(--sshwsp-surface); box-shadow: 0 1px 2px var(--sshwsp-border-strong); transition: transform 160ms ease-out; }
.sshwsp-check input[type="checkbox"].sshwsp-switch:checked { background: var(--sshwsp-text); }
.sshwsp-check input[type="checkbox"].sshwsp-switch:checked::after { transform: translateX(13px); }
.sshwsp-check input[type="checkbox"].sshwsp-switch:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: var(--sshwsp-focus-offset); }
.sshwsp-check input[type="checkbox"].sshwsp-switch:disabled { opacity: 0.55; cursor: progress; }
/* A labelled row whose control sits at the right end: the question reads left,
   the answer right, and the row keeps the same rhythm as the switches below it. */
.sshwsp-seg-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin: 0 0 8px; }
/* The answer belongs on the right edge — the same edge the section buttons use —
   and a forced left margin keeps it there after the row wraps. */
.sshwsp-seg-row > .sshwsp-seg { flex: 0 0 auto; margin-left: auto; }
.sshwsp-input { background: var(--sshwsp-surface); border: 1px solid var(--sshwsp-border-strong); border-radius: var(--sshwsp-radius-sm); color: var(--sshwsp-text); padding: 6px 10px; font-size: var(--sshwsp-font-sm); font-family: inherit; width: 100%; box-sizing: border-box; }
.sshwsp-input:focus { outline: none; border-color: var(--sshwsp-accent); }
.sshwsp-input:focus-visible { box-shadow: 0 0 0 2px color-mix(in srgb, var(--sshwsp-accent) 30%, transparent); }
/* The note is a real textarea so the bottom edge drags up and down; the width
   stays bound to the form column and the scroll wrapper handles a tall note. */
.sshwsp-host-note { resize: vertical; min-height: 60px; max-height: 240px; line-height: 1.45; }
/* Every dropdown wears the Host's own two shapes, because the browser's native
   chrome is the one control the plugin cannot theme.

   Closed, in a form: the Host's settings control — a hairline on the layer-3
   surface, 12px radius, label-primary ink — with the Host's 12px chevron in the
   right gutter instead of the browser's own arrow.

   In a toolbar (sshwsp-select-chip): the Host's composer chip — no box at all,
   label-secondary ink, a hover fill instead of a border.

   appearance:none is what makes either land, and it also moves the states here:
   a control that draws its own chrome has to draw its own hover, ring and
   disabled fade, which the rules below do. */
.sshwsp-select {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 26px 6px 10px;
  border: 0.5px solid var(--sshwsp-border-l4);
  border-radius: var(--sshwsp-radius-md);
  background-color: var(--sshwsp-surface-3);
  background-image: var(--sshwsp-chevron);
  background-repeat: no-repeat;
  background-position: right 8px center;
  background-size: 12px 12px;
  color: var(--sshwsp-text);
  font-family: inherit;
  font-size: var(--sshwsp-font-sm);
  line-height: normal;
  cursor: pointer;
  appearance: none;
  -webkit-appearance: none;
}
.sshwsp-select:hover:not(:disabled) { border-color: var(--sshwsp-border-strong); }
.sshwsp-select:focus { outline: none; border-color: var(--sshwsp-accent); }
.sshwsp-select:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: var(--sshwsp-focus-offset); }
.sshwsp-select:disabled { opacity: 0.5; cursor: default; }

/* The toolbar shape. Type is inherited rather than pinned to the Host's 13px:
   the same class dresses the editor footer's line-ending control, which sits in
   an 11px metadata row and must stay there. */
.sshwsp-select-chip {
  width: auto;
  max-width: 220px;
  height: 24px;
  padding: 0 18px 0 6px;
  border: 0;
  border-radius: var(--sshwsp-radius-sm);
  background-color: transparent;
  background-position: right 3px center;
  color: var(--sshwsp-muted);
  font-size: inherit;
  font-weight: 500;
  line-height: 20px;
  white-space: nowrap;
}
.sshwsp-select-chip:hover:not(:disabled) { background-color: var(--sshwsp-hover); color: var(--sshwsp-text); }

/* The open list. Chromium 135+ can hand the popup to the page
   (appearance: base-select) instead of painting the OS menu; every other engine
   keeps that menu and simply ignores this block.

   The Host has no list to copy — its own selects still show the native popup —
   so the list wears the chrome the plugin's context menus already wear: same
   surface, hairline, radius and shadow, the same hover fill for the row under
   the pointer. A dropdown and a right-click menu now read as one family, which
   is what the native blue bar was breaking.

   The caret stays the token image from above: ::picker-icon would draw a second
   one beside it, so it is hidden rather than restyled. */
@supports (appearance: base-select) {
  .sshwsp-select,
  .sshwsp-select::picker(select) { appearance: base-select; }
  .sshwsp-select::picker-icon { display: none; }
  .sshwsp-select::picker(select) {
/* The list hangs off the control's block-end edge, inset like the Host's
   menus from a trigger rather than flush against it. */
margin-top: 4px;
padding: 4px;
border: 1px solid var(--sshwsp-border);
border-radius: var(--sshwsp-radius-lg);
background-color: var(--sshwsp-surface-3);
box-shadow: var(--sshwsp-shadow);
color: var(--sshwsp-text);
max-height: min(340px, 60vh);
overflow-y: auto;
scrollbar-width: thin;
scrollbar-color: var(--sshwsp-track) transparent;
  }
  .sshwsp-select option {
display: flex;
align-items: center;
gap: 8px;
min-height: 34px;
box-sizing: border-box;
padding: 6px 10px;
border-radius: var(--sshwsp-radius-md);
color: var(--sshwsp-text);
font-size: var(--sshwsp-font-sm);
line-height: 20px;
cursor: pointer;
  }
  .sshwsp-select option:hover,
  .sshwsp-select option:focus { background-color: var(--sshwsp-hover); }
  /* Selection is the accent ink, not the browser's tick: the row is already the
 only one wearing it, and a tick would add a second alignment column to a
 list of host names. */
  .sshwsp-select option:checked { color: var(--sshwsp-accent); font-weight: 500; }
  .sshwsp-select option::checkmark { display: none; }
}
.sshwsp-dlg-head { display: flex; align-items: center; gap: 8px; padding: 14px 18px; border-bottom: 1px solid var(--sshwsp-border-strong); }
.sshwsp-dlg-head h2 { flex: 1; margin: 0; font-size: var(--sshwsp-font-md); font-weight: 600; }
.sshwsp-icon-btn { background: none; border: 1px solid transparent; color: var(--sshwsp-muted); border-radius: var(--sshwsp-radius-sm); padding: 5px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; flex-shrink: 0; transition: background 120ms ease-out, transform 100ms ease-out; }
.sshwsp-icon-btn:hover { background: var(--sshwsp-hover); color: var(--sshwsp-text); }
.sshwsp-icon-btn:active:not(:disabled) { transform: scale(0.94); }
.sshwsp-icon-btn:disabled { opacity: 0.5; cursor: not-allowed; }
/* The row menu, drawn by this plugin — the only renderer there is.
   The numbers below are copied from the Host's own context menu rather than
   chosen here: 4px sheet padding, 34px rows with 6px 8px padding at 13px/20px,
   a 12px item radius inside a 16px sheet, a .5px divider inset by 8px, and a
   sheet as wide as its longest label between 144px and 360px. That is
   deliberate: the gesture exists in both trees, so the menu should read as part
   of the same product, and matching the Host's metrics is what keeps a
   right-click from answering with two different-looking menus.
   It carries one line per item. It used to carry a second description line per
   action (the full path, the overwrite policy), which made a five-item menu read
   like a settings page and pushed it past six items once rename/delete arrived.
   A row already names the file it belongs to, so the path was repeating the row,
   not explaining the action. The add-workspace chooser is the one menu that
   keeps descriptions — they are its reason to exist — under the roomy modifier
   below. */
.sshwsp-flowmenu { position: fixed; z-index: var(--sshwsp-z-menu); width: max-content; min-width: min(144px, calc(100vw - 24px)); max-width: min(360px, calc(100vw - 24px)); max-height: calc(100vh - 16px); overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; box-sizing: border-box; background: var(--sshwsp-surface-3); border: 1px solid var(--sshwsp-border); border-radius: var(--sshwsp-radius-lg); box-shadow: var(--sshwsp-shadow); padding: 4px; animation: sshwsp-menu-in 120ms ease-out; }
.sshwsp-menuitem { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 34px; box-sizing: border-box; padding: 6px 8px; border: none; border-radius: var(--sshwsp-radius-md); background: none; color: var(--sshwsp-text); font: inherit; font-size: var(--sshwsp-font-sm); line-height: 20px; text-align: left; cursor: pointer; }
.sshwsp-menuitem:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: -2px; }
body[data-sshwsp-tab-hover] [role="tooltip"][data-side] { display: none; }
.sshwsp-tabtip { position: fixed; z-index: var(--sshwsp-z-menu); box-sizing: border-box; max-width: min(560px, calc(100vw - 16px)); padding: 5px 9px; border-radius: var(--sshwsp-radius-sm); border: 1px solid var(--sshwsp-border); background: var(--sshwsp-surface-3); color: var(--sshwsp-text); box-shadow: var(--sshwsp-shadow); font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-xs); line-height: 1.45; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; pointer-events: none; }
/* \`:not(:disabled)\` because the Host's own rule has it: a disabled item must not
   light up under the pointer either, or the row says "clickable" while its
   cursor says otherwise. */
.sshwsp-menuitem:hover:not(:disabled) { background: var(--sshwsp-hover); }
.sshwsp-menuitem:disabled { opacity: 0.4; cursor: not-allowed; }
.sshwsp-menuitem-icon { display: inline-flex; align-self: center; align-items: center; justify-content: center; width: 14px; height: 14px; color: var(--sshwsp-menu-icon); flex-shrink: 0; }
.sshwsp-menuitem-icon svg { width: 14px; height: 14px; }
/* One line, ellipsised at the sheet's 360px ceiling — the Host's own label does
   exactly this, and wrapping instead would make a long item grow the sheet
   taller than the menu it replaces. */
.sshwsp-menuitem-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sshwsp-menuitem-title { display: block; font-size: var(--sshwsp-font-sm); color: inherit; }
.sshwsp-menuitem-desc { display: block; font-size: var(--sshwsp-font-xs); color: var(--sshwsp-muted); margin-top: 2px; line-height: 1.45; overflow-wrap: anywhere; }
/* Roomier variant: the add-workspace chooser. Descriptions are its whole point,
   so it trades the Host's single-line geometry for two lines: a wrapping label
   with the description under it, and a fixed 250px sheet rather than a
   content-sized one. */
.sshwsp-flowmenu-roomy { width: 250px; max-width: none; padding: 5px; }
.sshwsp-flowmenu-roomy .sshwsp-menuitem { align-items: flex-start; gap: 10px; min-height: 0; padding: 9px 10px; }
.sshwsp-flowmenu-roomy .sshwsp-menuitem-text { overflow: visible; white-space: normal; }
.sshwsp-flowmenu-roomy .sshwsp-menuitem-title { font-weight: 500; }
.sshwsp-menusep { height: 0.5px; margin: 3px 8px; background: var(--sshwsp-border); }
/* The two buttons the plugin puts in the host's Files-panel header. They are not
   part of the panel, so they cannot inherit its geometry — they have to match it
   on purpose: 26px tall and filled with the surface tone, exactly like every
   .sshwsp-btn, or the header reads as a row of ghost buttons next to the
   panel's rows. */
.sshwsp-fileaction { display: inline-flex; align-items: center; height: 26px; box-sizing: border-box; padding: 0 9px; border: 1px solid var(--sshwsp-border-strong); border-radius: var(--sshwsp-radius-sm); background: var(--sshwsp-surface); color: var(--sshwsp-muted); font: inherit; font-size: var(--sshwsp-font-xs); line-height: 1; white-space: nowrap; cursor: pointer; transition: background 120ms ease-out, color 120ms ease-out, border-color 120ms ease-out; }
.sshwsp-fileaction:hover { background: var(--sshwsp-surface-2); color: var(--sshwsp-text); border-color: var(--sshwsp-border-strong); }
.sshwsp-fileaction:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: var(--sshwsp-focus-offset); }
.sshwsp-fileaction:disabled { opacity: 0.5; cursor: not-allowed; }
/* A file the editor refuses keeps the pencil, so the action still reads as "edit
   this" rather than vanishing; the red dot is the refusal, and the tooltip (the
   button's own title) is the reason. The dot must not become a second hit
   target: it is decoration over the icon, so the whole button answers hover and
   clicks exactly as an editable one does. The ring is the header background, so
   the dot keeps its shape on any surface instead of looking like a smudge. */
.sshwsp-fileaction-edit { position: relative; }
.sshwsp-fileaction-blocked { opacity: 0.7; cursor: help; }
.sshwsp-fileaction-blocked:hover { opacity: 1; }
.sshwsp-fileaction-dot { position: absolute; top: 1px; right: 1px; width: 6px; height: 6px; border-radius: var(--sshwsp-radius-round); background: var(--sshwsp-danger); box-shadow: 0 0 0 1.5px var(--sshwsp-surface-2); pointer-events: none; }
/* The transfer-queue entry: one glyph, not the word "Transfer". The tray
   arrow is the same mark the rows use, so the header reads as "downloads"
   before any text does. Idle it takes the primary label colour — the
   reference toolbar's near-black mark, not the muted grey of a secondary
   action — because this is the one control in that strip that must stay
   reachable while work is moving. While something is queued or running the
   mark turns the queue's blue and carries the aggregate ring; hover must not
   repaint it as a generic label, since a control that loses its blue on
   hover reads as "the transfer stopped". The count the mark no longer prints
   lives in its accessible name. */
.sshwsp-fileaction-queue { gap: 0; padding: 0 6px; color: var(--sshwsp-text); }
.sshwsp-fileaction-queue-active { color: var(--sshwsp-accent); border-color: color-mix(in srgb, var(--sshwsp-accent) 40%, transparent); }
.sshwsp-fileaction-queue-active:hover { color: var(--sshwsp-accent); }
/* The popover's backdrop is deliberately transparent: this panel is anchored
   to a button, not a decision that should dim the page. It still covers the
   viewport so a click outside closes what the click opened. */
.sshwsp-popbackdrop { position: fixed; inset: 0; z-index: var(--sshwsp-z-mask); }
/* The queue is the same material as the panel it drops over, one step up: the
   raised menu tone (surface-3) made the dark theme look like a lighter slate
   laid on the sidebar. The lift is the shadow's job, not the fill's. */
.sshwsp-queuepanel { position: fixed; z-index: var(--sshwsp-z-dialog); width: 400px; max-width: calc(100vw - 16px); max-height: 320px; display: flex; flex-direction: column; box-sizing: border-box; background: var(--sshwsp-surface); border: 1px solid var(--sshwsp-border); border-radius: var(--sshwsp-radius-lg); box-shadow: var(--sshwsp-shadow); animation: sshwsp-menu-in 120ms ease-out; }
.sshwsp-queue-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--sshwsp-border-subtle); }
.sshwsp-queue-title { flex: 1; font-size: var(--sshwsp-font-sm); font-weight: 600; }
.sshwsp-queue-list { overflow-y: auto; min-height: 0; flex: 1; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; }
.sshwsp-queue-foot { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-top: 1px solid var(--sshwsp-border-subtle); }
/* The footer sentence is prose, not a row's metadata: mono + 11px belongs to the
   file listing, and borrowed here it made the one warning in the panel the
   smallest text in it. */
.sshwsp-queue-hint { flex: 1; min-width: 0; font-size: var(--sshwsp-font-2xs); line-height: 1.4; color: var(--sshwsp-muted); }
/* Rows are read as a column of names with a progress line under each, so the
   icon centres on the row rather than sticking to its first line: a two-line row
   (name + error) used to leave the mark floating above the middle. */
.sshwsp-queuerow { display: flex; align-items: center; gap: 10px; padding: 8px 12px; border-bottom: 1px solid var(--sshwsp-border-subtle); font-size: var(--sshwsp-font-xs); line-height: 1.45; }
.sshwsp-queuerow:last-child { border-bottom: none; }
/* A failed row is not tinted. The red sentence and the retry button already say
   it, and a wash of danger behind three of them turns a queue into an alarm; the
   row keeps the same surface as every other row. */
.sshwsp-queueicon { flex: 0 0 auto; display: inline-flex; align-items: center; width: 16px; color: var(--sshwsp-muted); }
/* The mark centres on the ROW, not on its first line: a row that also carries an
   error sentence is taller than the name alone, and a mark pinned to the top
   would float away from the progress bar it belongs to. The rule above keeps the
   16px seat the ring and the tray were drawn for. */
.sshwsp-queuerow > .sshwsp-queueicon { align-self: center; }
/* The failed row's recovery, under the sentence it answers. Aligned with the
   body text, not with the icon column, so the button reads as part of what the
   error says. */
.sshwsp-queue-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.sshwsp-queue-actions .sshwsp-btn { min-height: 22px; padding: 2px 9px; font-size: var(--sshwsp-font-2xs); }
.sshwsp-queueicon-active { color: var(--sshwsp-accent); }
.sshwsp-queuebody { flex: 1; min-width: 0; }
.sshwsp-queue-line { display: flex; align-items: baseline; gap: 8px; }
.sshwsp-queuename { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sshwsp-queuemeta { flex: 0 0 auto; font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-faint); font-family: var(--sshwsp-mono); font-variant-numeric: tabular-nums; }
.sshwsp-queueerror { margin-top: 2px; color: var(--sshwsp-danger); font-size: var(--sshwsp-font-2xs); line-height: 1.4; overflow-wrap: anywhere; }
.sshwsp-queuenote { margin-top: 2px; color: var(--sshwsp-muted); font-size: var(--sshwsp-font-2xs); line-height: 1.4; overflow-wrap: anywhere; }
/* The download mark inside its ring: the tray arrow carries the verb
   ("download"), the ring carries the distance. One control, two readings — a
   percentage-only ring would lose the verb and a bare icon would lose the
   progress, which is the same pairing the reference toolbar shows. The grey
   track belongs to the same hue family as the blue arc and as the row's own
   bar, so one transfer never presents two competing meters. */
.sshwsp-dlring { display: inline-flex; }
.sshwsp-dlring-active { color: var(--sshwsp-accent); }
.sshwsp-dlring-track { stroke: color-mix(in srgb, var(--sshwsp-faint) 55%, transparent); }
.sshwsp-dlring-arc { transform-box: view-box; transform-origin: 50% 50%; transform: rotate(-90deg); }
/* Unknown total: a spinning 30% arc. An archive has moved bytes before it can
   know how many, and an arc parked at 0% would claim a stall it is not in. A
   known total instead fills, so each redraw states a fact, not a heartbeat. */
.sshwsp-dlring-live .sshwsp-dlring-arc { animation: sshwsp-dlring-spin 1.1s linear infinite; }
@keyframes sshwsp-dlring-spin { from { transform: rotate(-90deg); } to { transform: rotate(270deg); } }
/* A light-blue rule under each row. The row's text already states the number,
   so the bar only visualises it (aria-hidden) — a bar is not readable and a
   progress number is not glanceable, and either one alone would be a worse row.
   The track is a tint of the same hue as the fill, not a second colour: this
   panel already has an error red and a success green, and a third hue here
   would compete with both. */
.sshwsp-queuebar { position: relative; height: 3px; margin-top: 5px; border-radius: var(--sshwsp-radius-xs); overflow: hidden; background: color-mix(in srgb, var(--sshwsp-accent) 12%, transparent); }
.sshwsp-queuebar-fill { height: 100%; width: 0; border-radius: inherit; background: color-mix(in srgb, var(--sshwsp-accent) 78%, transparent); transition: width 160ms ease-out; }
/* No total: sweep the fill across the track. A determinate bar at an invented
   width is indistinguishable from a stuck one, which is exactly the reading
   this row must not invite. */
.sshwsp-queuebar-live .sshwsp-queuebar-fill { width: 38%; animation: sshwsp-queuebar-sweep 1.3s ease-in-out infinite; }
@keyframes sshwsp-queuebar-sweep { from { transform: translateX(-105%); } to { transform: translateX(285%); } }
/* Settled without success: the bar stops asserting a direction. The row's own
   state text is the fact; the fill only says how far the bytes got. */
.sshwsp-queuerow-failed .sshwsp-queuebar-fill, .sshwsp-queuerow-cancelled .sshwsp-queuebar-fill { background: color-mix(in srgb, var(--sshwsp-faint) 55%, transparent); }
@media (prefers-reduced-motion: reduce) {
  .sshwsp-queuebar-live .sshwsp-queuebar-fill { animation: none; width: 60%; opacity: 0.7; }
  .sshwsp-queuebar-fill { transition: none; }
  .sshwsp-dlring-live .sshwsp-dlring-arc { animation: none; }
}
.sshwsp-pathbar { display: flex; align-items: center; gap: 6px; padding: 3px 6px; border: 1px solid var(--sshwsp-border-strong); border-radius: var(--sshwsp-radius-sm); background: var(--sshwsp-surface); }
/* This path started life as a read-only DISPLAY (secondary colour, code font,
   RTL so the tail of a long path stayed visible) and kept that look after it
   became the working-directory INPUT — grey 12px monospace next to the host
   picker's normal text, which reads as "disabled". It is a primary field now,
   so it wears the same typography and colour as .sshwsp-input; the RTL trick is
   gone because an editable field must keep logical order (see the
   .sshwsp-pathbar-path.sshwsp-path-input rule). */
.sshwsp-pathbar-path { flex: 1; min-width: 0; font-family: inherit; font-size: var(--sshwsp-font-sm); color: var(--sshwsp-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
.sshwsp-warn { color: var(--sshwsp-danger); font-size: var(--sshwsp-font-xs); line-height: 1.5; padding: 0 20px 12px; }
/* Same single-scrollport rule as .sshwsp-browser-list: this list is the tail
   of a form that lives in the dialog body, so it must grow and let the body
   scroll instead of scrolling inside a box the body then clips. */
/* Same contract as .sshwsp-browser-list: the rows are the dialog's scrollport
   and the form above them does not move. */
.sshwsp-dirlist { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; border-top: 1px solid var(--sshwsp-border-subtle); scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; }
.sshwsp-dirlist-hint { flex: 0 0 auto; padding: 6px 0 0; font-size: var(--sshwsp-font-2xs); line-height: 1.5; color: var(--sshwsp-faint); }
@keyframes sshwsp-menu-in { from { opacity: 0; transform: translateY(-3px); } to { opacity: 1; transform: translateY(0); } }
@keyframes sshwsp-dialog-in { from { opacity: 0; transform: scale(0.98); } to { opacity: 1; transform: scale(1); } }
@keyframes sshwsp-fade-in { from { opacity: 0; } to { opacity: 1; } }
/* Recent commit history under the official change-request tab.
   The split is ONE flex column: the official panel keeps its own
   height:100% + overflow-y:auto scrollport inside the upper cell (so this
   wrapper never scrolls it for the user and never steals its scroll offset),
   and only the lower cell scrolls. The lower cell is capped as a fraction of
   the pane instead of a pixel height, because the pane is resizable and can be
   floated full-screen. */
/* The change-request tab is the Host's own panel, so this split sits OUTSIDE any
   \`.sshwsp\` root — which is why it also carries the sshwsp-tokens class in the markup. The
   token block is a class there precisely for mounts like this one: without it every
   var(--sshwsp-*) inside resolves to nothing and the appendix renders as unstyled
   text (no mono hash, no faint date, no hover band). The container is declared here
   because the width that matters is the TAB's, not the window's. */
.sshwsp-cr-split { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; container-type: inline-size; container-name: sshwsp-cr; }
.sshwsp-cr-official { display: flex; flex-direction: column; flex: 1 1 0; min-height: 0; overflow: hidden; }
.sshwsp-cr-history { display: flex; flex-direction: column; flex: 0 0 auto; min-height: 0; max-height: 45%; border-top: 1px solid var(--sshwsp-border); }
.sshwsp-cr-history-head { display: flex; align-items: center; gap: 8px; padding: 8px 12px 4px; }
.sshwsp-cr-history-title { flex: 1; min-width: 0; margin: 0; font-size: var(--sshwsp-font-xs); font-weight: 500; letter-spacing: 0.02em; color: var(--sshwsp-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The title row is the fold control: one button inside the heading, so Enter and
   Space come from the platform and aria-expanded describes the state. The
   chevron rotates instead of swapping glyphs — one mark for two states, and the
   rotation is what tells the user which way the content is about to move. */
.sshwsp-cr-history-toggle { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; margin: 0; padding: 0; border: none; border-radius: var(--sshwsp-radius-xs); background: transparent; color: inherit; font: inherit; letter-spacing: inherit; cursor: pointer; }
.sshwsp-cr-history-toggle:hover { color: var(--sshwsp-text); }
.sshwsp-cr-history-toggle:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: var(--sshwsp-focus-offset); }
.sshwsp-cr-history-toggletext { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sshwsp-cr-history-chevron { flex: 0 0 auto; color: var(--sshwsp-faint); transition: transform 120ms ease; }
.sshwsp-cr-history-toggle[aria-expanded="false"] .sshwsp-cr-history-chevron { transform: rotate(-90deg); }
.sshwsp-cr-history-note { flex: 0 0 auto; font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-faint); font-variant-numeric: tabular-nums; }
.sshwsp-cr-history-refresh { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 22px; height: 22px; padding: 0; border: none; border-radius: var(--sshwsp-radius-xs); background: transparent; color: var(--sshwsp-faint); cursor: pointer; }
.sshwsp-cr-history-refresh:hover { background: var(--sshwsp-hover); color: var(--sshwsp-text); }
.sshwsp-cr-history-refresh:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: var(--sshwsp-focus-offset); }
.sshwsp-cr-history-refresh:disabled { opacity: 0.5; cursor: default; }
/* One grey line for loading, empty, not-a-repository and failure. No red and
   no toast: the upper panel is the tab's business, and this strip must never
   look like a failing operation the user has to act on. */
.sshwsp-cr-history-state { margin: 0; padding: 4px 12px 10px; font-size: var(--sshwsp-font-xs); line-height: 18px; color: var(--sshwsp-faint); overflow-wrap: anywhere; }
/* A commit log reads as three columns because that is what it IS: identity, what
   was done, when and by whom. The hash is the only monospace part (it is a
   literal); the subject is prose and the meta is a timestamp, so they take the
   interface font — a whole list in mono was a decision for the eye that the
   content does not support. Hairlines separate the rows, so a long list has
   edges to follow and the hover band is a reading aid rather than the only
   sign that rows exist. */
.sshwsp-cr-history-list { flex: 1; min-height: 0; margin: 0; padding: 0 12px 10px; overflow-y: auto; list-style: none; display: flex; flex-direction: column; font-size: var(--sshwsp-font-xs); line-height: 18px; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; }
.sshwsp-cr-commit { display: grid; grid-template-columns: max-content minmax(0, 1fr) max-content; column-gap: 10px; align-items: baseline; padding: 3px 6px; border-bottom: 1px solid var(--sshwsp-border-subtle); }
.sshwsp-cr-commit:last-child { border-bottom: 0; }
.sshwsp-cr-commit:hover { background: var(--sshwsp-hover); }
.sshwsp-cr-commit-sha { color: var(--sshwsp-faint); font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-2xs); font-variant-numeric: tabular-nums; }
.sshwsp-cr-commit-subject { min-width: 0; color: var(--sshwsp-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sshwsp-cr-commit-meta { grid-column: 3; min-width: 0; color: var(--sshwsp-faint); font-size: var(--sshwsp-font-2xs); font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* A narrow tab cannot hold a date next to a subject without squeezing the subject
   to a stub, and the subject is the part a reader is scanning. The date drops
   under the subject and the hash keeps its column, so both rows still start at
   the same two edges. */
@container sshwsp-cr (width < 520px) {
  .sshwsp-cr-commit { grid-template-columns: max-content minmax(0, 1fr); }
  .sshwsp-cr-commit-meta { grid-column: 2; text-align: left; }
}
@media (prefers-reduced-motion: reduce) {
  .sshwsp-toast, .sshwsp-flowmenu, .sshwsp-queuepanel, .sshwsp-dialog, .sshwsp-backdrop { animation: none; }
  .sshwsp-btn, .sshwsp-icon-btn, .sshwsp-entry { transition: none; }
  .sshwsp-card, .sshwsp-mount, .sshwsp-powerbtn { transition: none; }
  .sshwsp-check.sshwsp-host-autoconnect input[type="checkbox"],
  .sshwsp-check.sshwsp-host-autoconnect input[type="checkbox"]::after { transition: none; }
  .sshwsp-cr-history-chevron { transition: none; }
}
/* ---- narrow panel ------------------------------------------------------
   The panel lives in a sidebar the user can drag narrow. Below ~420px the
   host card stops being a row: the action buttons no longer fit beside the
   alias, and wrapping them keeps the card one line taller than it needs to
   be while the title still has room. Below ~320px even that is tight, so the
   padding gives way too — the same trade the height queries make, in the
   other axis. A container query, not a media query: the WINDOW can be wide
   while the panel is narrow, and the panel is what has to reflow. */
/* The container is .sshwsp itself, so nothing here may style .sshwsp:
   a container query only reaches DESCENDANTS of the container. The padding
   therefore stays put and the rows give way instead — which is the right
   order anyway, since padding is the one thing that makes a narrow panel
   readable. */
@container sshwsp-panel (width < 420px) {
  /* A wrapping flex row put the buttons on a second line but let the identity
 column keep its whole max-content width, so the 28px control was left alone
 on the first line and the alias dropped below it. A two-column grid states
 the relationship instead of hoping the wrap order produces it. */
  .sshwsp-card.sshwsp-host { display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: 10px; row-gap: 8px; align-items: start; }
  .sshwsp-powerbtn { grid-column: 1; grid-row: 1 / span 3; align-self: start; }
  .sshwsp-host-info { grid-column: 2; grid-row: 1; }
  .sshwsp-host-auto-row { position: static; grid-column: 2; grid-row: 2; justify-content: flex-start; flex-wrap: wrap; }
  .sshwsp-check.sshwsp-host-autoconnect { position: static; grid-column: 2; grid-row: 2; justify-self: start; }
  .sshwsp-host-actions { grid-column: 2; grid-row: 3; justify-content: flex-end; margin-left: 0; }
  .sshwsp-host-confirm { grid-column: 1 / -1; grid-row: 4; }
  .sshwsp-host-alias { padding-right: 0; flex-wrap: wrap; row-gap: 4px; font-size: var(--sshwsp-font-sm); }
  /* The path and the name stack to a full row, so the buttons take the next one
 and are pushed to its right edge the way they sit on a wide panel. */
  .sshwsp-mount-info { flex: 1 0 100%; }
  .sshwsp-mount > .sshwsp-btn:first-of-type { margin-left: auto; }
  .sshwsp-section-head { flex-wrap: wrap; }
  /* The audit table has no room for six columns here: the status chip and the
 command share the first line, and the host / channel / time group — which
 the contents display value dissolved into columns on a wide panel — becomes
 one real line again. The header row goes away with the columns it named. */
  .sshwsp-audit-head { display: none; }
  .sshwsp-audit-row { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 8px; row-gap: 2px; padding: 8px 26px 8px 8px; }
  .sshwsp-audit-row .sshwsp-status { order: 1; flex: 0 0 auto; }
  .sshwsp-audit-command { order: 2; flex: 1 1 60%; min-width: 0; white-space: normal; overflow-wrap: anywhere; text-overflow: clip; }
  .sshwsp-audit-meta { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; order: 3; flex: 1 0 100%; }
  /* Host and workspace share the second line; the workspace takes the slack and
 the time keeps its own width at the far right, so the eye can still find the
 clock without counting columns. */
  .sshwsp-audit-row .sshwsp-audit-meta > .sshwsp-audit-workspace { flex: 1 1 auto; min-width: 0; }
  .sshwsp-audit-row .sshwsp-audit-meta > .sshwsp-audit-when { flex: 0 0 auto; margin-left: auto; }
  .sshwsp-audit-error { order: 4; flex: 1 0 100%; }
  .sshwsp-audit-copy { opacity: 1; top: 6px; transform: none; }
  /* A kind, a full stamp and a message do not fit one line at 380px: the
 message takes its own line and the stamp keeps the right edge, so the
 eye can still find the clock without counting columns. */
  .sshwsp-event { grid-template-columns: auto minmax(0, 1fr); row-gap: 2px; }
  .sshwsp-event-kind { grid-row: 1; }
  .sshwsp-event-when { grid-row: 1; text-align: right; }
  .sshwsp-event-text { grid-column: 1 / -1; grid-row: 2; }
}
@container sshwsp-panel (width < 320px) {
  .sshwsp-card { padding: 10px 12px; }
  .sshwsp-host-meta { flex-wrap: wrap; }
  .sshwsp-forward-row { flex-wrap: wrap; }
  /* Side by side needs room for a sentence and three links. At sidebar width the
 sentence would win the space and push the links into a ragged second column;
 stacked, each line is read at its own length and both start at the same edge. */
  .sshwsp-about { flex-direction: column; align-items: flex-start; gap: 12px; }
  .sshwsp-about-links { flex-wrap: wrap; row-gap: 6px; }
}

`
