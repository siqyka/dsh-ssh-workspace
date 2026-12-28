export default `/* ---- file editor -------------------------------------------------------
   The editor is an OVERLAY ON THE PREVIEW BODY, not a modal: it is a fixed
   box placed over the measured rect of the preview's own body, so the file
   stays exactly where it was on screen and the preview header (with the same
   button, now the way out) stays visible above it.
   Because the box is fixed and sized from a measurement, the head, the foot
   and the code area are laid out as a column INSIDE it; only the code area
   scrolls. A textarea taller than the box would otherwise scroll the panel
   itself and the line numbers would drift away from their lines. */
.sshwsp-editor-panel {
  /* What the code area sits on. The editor's gutter paints this so that a long
 line scrolling under the pinned line numbers cannot show through them. */
  --sshwsp-gutter-bg: var(--sshwsp-surface);
  position: fixed;
  z-index: var(--sshwsp-z-overlay);
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  padding: 8px 10px 10px;
  border: 1px solid var(--sshwsp-border);
  border-radius: var(--sshwsp-radius-sm);
  background: var(--sshwsp-surface);
  box-shadow: var(--sshwsp-shadow);
  /* The measured rect is in viewport pixels; without this the border and the
 padding would add to it and the box would overhang the pane. */
  overflow: hidden;
}
.sshwsp-editor-head { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; padding-bottom: 6px; }
/* The strip of open files. It scrolls sideways rather than wrapping: a second
   row of tabs would move the text down by a whole line every time another file
   opens, and a line that moves while you read is worse than a hidden tab. */
.sshwsp-editor-tabs { flex: 0 0 auto; display: flex; align-items: stretch; gap: 2px; margin: 0 0 6px; border-bottom: 1px solid var(--sshwsp-border); overflow-x: auto; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; }
.sshwsp-editor-tab { flex: 0 0 auto; display: flex; align-items: center; gap: 2px; max-width: 200px; padding: 0 2px 0 8px; border: 1px solid transparent; border-bottom: none; border-radius: var(--sshwsp-radius-tab); }
.sshwsp-editor-tab-active { background: var(--sshwsp-surface-2); border-color: var(--sshwsp-border); }
.sshwsp-editor-tab-name { min-width: 0; max-width: 170px; padding: 4px 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; border: 0; background: none; color: var(--sshwsp-muted); font: inherit; font-size: var(--sshwsp-font-xs); cursor: pointer; }
.sshwsp-editor-tab-name:hover { color: var(--sshwsp-text); }
.sshwsp-editor-tab-active .sshwsp-editor-tab-name { color: var(--sshwsp-text); }
.sshwsp-editor-tab-name:focus-visible, .sshwsp-editor-tab-close:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: -2px; }
.sshwsp-editor-tab-dirty { flex: 0 0 auto; width: 6px; height: 6px; border-radius: var(--sshwsp-radius-round); background: var(--sshwsp-warn-text); }
.sshwsp-editor-tab-close { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; padding: 0; border: 0; border-radius: var(--sshwsp-radius-xs); background: none; color: var(--sshwsp-faint); cursor: pointer; }
.sshwsp-editor-tab-close:hover { background: var(--sshwsp-surface-2); color: var(--sshwsp-text); }
.sshwsp-editor-title { flex: 1 1 auto; min-width: 0; margin: 0; font-size: var(--sshwsp-font-xs); font-weight: 600; color: var(--sshwsp-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sshwsp-editor-dirty { flex: 0 0 auto; font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-warn-text); font-variant-numeric: tabular-nums; }
.sshwsp-editor-notice { flex: 0 0 auto; font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-muted); }
/* One row above the text, so the count and the box never cover a line. */
.sshwsp-editor-find { flex: 0 0 auto; display: flex; align-items: center; gap: 6px; padding: 0 0 8px; }
.sshwsp-editor-find-input { flex: 1 1 auto; min-width: 0; height: 24px; padding: 0 8px; border-radius: var(--sshwsp-radius-sm); border: 1px solid var(--sshwsp-border); background: var(--sshwsp-surface); color: var(--sshwsp-text); font-size: var(--sshwsp-font-xs); outline: none; }
.sshwsp-editor-find-input:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: -2px; }
/* Fixed width so the buttons beside it do not shift as the number grows. */
.sshwsp-editor-find-count { flex: 0 0 auto; min-width: 5ch; text-align: right; font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-faint); font-variant-numeric: tabular-nums; }
.sshwsp-editor-find-case[aria-pressed="true"] { color: var(--sshwsp-accent); background: var(--sshwsp-surface-2); }
.sshwsp-editor-body { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.sshwsp-editor-warn { flex: 0 0 auto; margin: 0 0 8px; padding: 6px 10px; border-radius: var(--sshwsp-radius-sm); font-size: var(--sshwsp-font-xs); background: var(--sshwsp-warn-soft); color: var(--sshwsp-warn-text); }
.sshwsp-editor-code { flex: 1 1 auto; min-height: 0; display: flex; gap: 0; border: 1px solid var(--sshwsp-border); border-radius: var(--sshwsp-radius-sm); overflow: hidden; background: var(--sshwsp-surface); }
/* The gutter is a <pre> so it keeps the textarea's line height and its own
   scroll position can be driven from the textarea. It never scrolls on its
   own (overflow hidden) — two scroll ports desynchronise the moment a wheel
   event lands on the wrong one. */
/* The panel publishes \`--sshwsp-font-editor\` and \`--sshwsp-editor-line-height\`
   from the footer's size select. Both editors and the colour layer read them, so
   a change reflows all three together instead of ghosting one against another. */
.sshwsp-editor-gutter { flex: 0 0 auto; margin: 0; padding: 8px 6px; overflow: hidden; text-align: right; color: var(--sshwsp-faint); background: var(--sshwsp-surface-2); font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-editor, var(--sshwsp-font-xs)); line-height: var(--sshwsp-editor-line-height, 18px); font-variant-numeric: tabular-nums; user-select: none; }
.sshwsp-editor-area { position: relative; z-index: var(--sshwsp-z-raised); flex: 1 1 auto; min-width: 0; min-height: 0; margin: 0; padding: 8px 10px; border: none; outline: none; resize: none; overflow: auto; background: transparent; color: var(--sshwsp-text); font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-editor, var(--sshwsp-font-xs)); line-height: var(--sshwsp-editor-line-height, 18px); white-space: pre; tab-size: 2; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; }
.sshwsp-editor-area-wrap { white-space: pre-wrap; overflow-wrap: anywhere; }
.sshwsp-editor-area:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: -2px; }
/* The colour layer lives in the same box as the textarea, one stacking level
   below it. It is NOT a second scroll port: the layer clips and is translated
   by the textarea's own scroll offset, so "the textarea is the only scroller"
   stays true. */
.sshwsp-editor-area-box { position: relative; flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; }
.sshwsp-editor-hl { position: absolute; inset: 0; overflow: hidden; pointer-events: none; z-index: var(--sshwsp-z-base); }
.sshwsp-editor-hl-shift { position: absolute; left: 10px; top: 8px; }
/* The CodeMirror host: it replaces the gutter + textarea pair when the engine
   loads, and it has to be the only scroller there, exactly like the textarea it
   stands in for — hence min-height: 0 and a flex child that may shrink. */
.sshwsp-editor-cm { flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; position: relative; }
.sshwsp-editor-cm > .cm-editor { flex: 1 1 auto; min-width: 0; min-height: 0; }
/* These metrics MUST match .sshwsp-editor-area exactly — font, size, line
   height, tab size and origin — or the coloured glyphs ghost against the
   transparent ones. file-editor-smoke compares the two rules so a change to
   one cannot silently skip the other. */
.sshwsp-editor-hl-line { height: var(--sshwsp-editor-line-height, 18px); margin: 0; padding: 0; border: 0; white-space: pre; overflow: visible; font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-editor, var(--sshwsp-font-xs)); line-height: var(--sshwsp-editor-line-height, 18px); tab-size: 2; color: var(--sshwsp-text); }
/* One variable per token type, so a skin retunes the palette without touching
   the tokenizer. Defaults are for the plugin's dark surface; the light blocks
   below carry the same set, keyed to the host's own theme marker with an OS
   fallback for hosts that publish none. Declared on the PANEL, not on the
   highlight layer, so the CodeMirror engine (a sibling of that layer) inherits
   the same palette instead of growing a second theme. */
.sshwsp-editor-panel {
  --sshwsp-hl-comment: #828b94;
  --sshwsp-hl-keyword: #c586c0;
  --sshwsp-hl-string: #ce9178;
  --sshwsp-hl-number: #b5cea8;
  --sshwsp-hl-constant: #569cd6;
  --sshwsp-hl-type: #4ec9b0;
  --sshwsp-hl-fn: #dcdcaa;
  --sshwsp-hl-prop: #9cdcfe;
  --sshwsp-hl-strong: #d7ba7d;
  --sshwsp-hl-emphasis: #d7ba7d;
  --sshwsp-hl-link: #4aa3ff;
}
.sshwsp-hl-comment { color: var(--sshwsp-hl-comment); font-style: italic; }
.sshwsp-hl-keyword { color: var(--sshwsp-hl-keyword); }
.sshwsp-hl-string { color: var(--sshwsp-hl-string); }
.sshwsp-hl-number { color: var(--sshwsp-hl-number); }
.sshwsp-hl-constant { color: var(--sshwsp-hl-constant); }
.sshwsp-hl-type { color: var(--sshwsp-hl-type); }
.sshwsp-hl-fn { color: var(--sshwsp-hl-fn); }
.sshwsp-hl-prop { color: var(--sshwsp-hl-prop); }
.sshwsp-hl-strong { color: var(--sshwsp-hl-strong); font-weight: 600; }
.sshwsp-hl-emphasis { color: var(--sshwsp-hl-emphasis); font-style: italic; }
.sshwsp-hl-link { color: var(--sshwsp-hl-link); text-decoration: underline; }
/* One palette, the markers the host actually publishes, and a fallback for a
   host that publishes none.

   DSH projects the resolved theme onto the document: color-scheme on the root
   element, data-ds-theme-source="light|dark|system" (the PREFERENCE, not the
   OS) and data-ds-dark-theme on <body> only in dark mode. The distinction
   matters: a dark app on a light desktop is common, so keying the palette off
   prefers-color-scheme alone would paint light colours onto a dark surface.
   The light palette therefore needs an explicit "light" preference, or
   "system" on a light desktop — and the plain data-theme marker stays for
   hosts that use it instead. The declarations repeat because CSS has no way to
   share one block between two conditions. */
[data-ds-theme-source="light"] .sshwsp-editor-panel,
[data-theme="light"] .sshwsp-editor-panel {
  --sshwsp-hl-comment: #6a737d;
  --sshwsp-hl-keyword: #a626a4;
  --sshwsp-hl-string: #3f7f3e;
  --sshwsp-hl-number: #986801;
  --sshwsp-hl-constant: #016b9f;
  --sshwsp-hl-type: #9a6700;
  --sshwsp-hl-fn: #315fd0;
  --sshwsp-hl-prop: #c0392b;
  --sshwsp-hl-strong: #986801;
  --sshwsp-hl-emphasis: #986801;
  --sshwsp-hl-link: #315fd0;
}
@media (prefers-color-scheme: light) {
  [data-ds-theme-source="system"] .sshwsp-editor-panel,
  html:not([data-ds-theme-source]):not([data-theme]) .sshwsp-editor-panel {
--sshwsp-hl-comment: #6a737d;
--sshwsp-hl-keyword: #a626a4;
--sshwsp-hl-string: #3f7f3e;
--sshwsp-hl-number: #986801;
--sshwsp-hl-constant: #016b9f;
--sshwsp-hl-type: #9a6700;
--sshwsp-hl-fn: #315fd0;
--sshwsp-hl-prop: #c0392b;
--sshwsp-hl-strong: #986801;
--sshwsp-hl-emphasis: #986801;
--sshwsp-hl-link: #315fd0;
  }
}
/* While the layer paints, the textarea's own glyphs must go — otherwise every
   character is drawn twice, one colour on top of another. The caret is named
   explicitly because caret-color defaults to color; the selection is
   translucent on purpose, or it would hide the coloured text underneath. */
.sshwsp-editor-area-box-hl .sshwsp-editor-area { color: transparent; caret-color: var(--sshwsp-text); }
.sshwsp-editor-area-box-hl .sshwsp-editor-area::selection { background: var(--sshwsp-selection); color: transparent; }
.sshwsp-editor-foot { flex: 0 0 auto; display: flex; align-items: center; gap: 8px; padding-top: 10px; }
.sshwsp-editor-meta { font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-faint); font-variant-numeric: tabular-nums; }
/* The font size is an editable number, not a dropdown: it keeps its own box.
   The line-ending control next to it is a select and takes the toolbar chip,
   so only the size control's chrome lives here. */
.sshwsp-editor-font {
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--sshwsp-radius-xs);
  color: inherit;
  font: inherit;
  font-size: var(--sshwsp-font-2xs);
  padding: 0 2px;
  cursor: pointer;
}
.sshwsp-editor-font:hover { border-color: var(--sshwsp-border-strong); }
.sshwsp-editor-font:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: 1px; }
/* The footer runs at 11px, so the chip shrinks with it: the same shape at a
   metadata row's scale, not a 13px control dropped into one. */
.sshwsp-editor-eol {
  height: 20px;
  padding: 0 15px 0 4px;
  background-position: right 1px center;
  font-size: var(--sshwsp-font-2xs);
  color: var(--sshwsp-faint);
}
.sshwsp-editor-spacer { flex: 1 1 auto; }
.sshwsp-editor-state { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; align-items: flex-start; justify-content: center; gap: 8px; color: var(--sshwsp-muted); font-size: var(--sshwsp-font-sm); }
.sshwsp-editor-state-error { color: var(--sshwsp-danger-text); }
.sshwsp-editor-detail { margin: 0; font-size: var(--sshwsp-font-xs); color: var(--sshwsp-faint); overflow-wrap: anywhere; }
.sshwsp-editor-conflict { flex: 0 0 auto; margin-bottom: 10px; padding: 10px 12px; border-radius: var(--sshwsp-radius-sm); background: var(--sshwsp-warn-soft); }
.sshwsp-editor-conflict-title { margin: 0 0 4px; font-size: var(--sshwsp-font-sm); font-weight: 600; color: var(--sshwsp-warn-text); }
.sshwsp-editor-conflict-confirm { margin: 8px 0 0; font-size: var(--sshwsp-font-xs); color: var(--sshwsp-text); }
.sshwsp-editor-actions { display: flex; gap: 8px; margin-top: 10px; align-items: center; }
.sshwsp-editor-pager-area { border: 1px solid var(--sshwsp-border); padding: 8px 10px; resize: none; }
.sshwsp-editor-pager-count { font-size: var(--sshwsp-font-xs); color: var(--sshwsp-muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
/* The header action shares the .sshwsp-fileaction geometry with the queue
   entry beside it, so the two sit on one baseline in the preview header. */
.sshwsp-fileaction-edit:disabled { opacity: 0.4; cursor: default; }
/* ---- file view: the conversation tab a clicked tree file opens in. The host
   renders this INSIDE the conversation view area, so it owns the column — and
   its height is set by client.js to end where the composer band begins. */
/* The file view is the tab's CONTENT, not a layer over the conversation: it
   keeps the host's own background so the area it occupies reads as part of the
   app instead of a floating pane. Only the two hairlines around the header and
   the footer are ours. */
.sshwsp-tokens { }
.sshwsp-filepane { flex: 1 1 auto; display: flex; flex-direction: column; box-sizing: border-box; width: 100%; height: 100%; min-height: 0; background: transparent; font-family: var(--sshwsp-font); color: var(--sshwsp-text); }
.sshwsp-filepane-body { flex: 1 1 auto; min-height: 0; display: flex; overflow: hidden; }
/* The composer seat is the host's, and only an inline file view ever wants it
   gone (a file gets the whole column). The attribute is put on the seat by
   client.js — the rule keys on it instead of on a host class name, which the
   host renames freely. */
[data-sshwsp-composer-off] { display: none !important; }

/* ---- inline editor (the conversation file tab) -------------------------
   Same component, different shell: in the conversation the panel is the tab's
   content, so it is laid out in flow and fills the view area. Fixed position,
   the measured box, the border, the radius and the shadow all belong to the
   sidebar overlay and are switched off here — with them on, the editor reads
   as a layer hovering over the conversation rather than as the tab. */
.sshwsp-editor-panel-inline {
  position: relative;
  flex: 1 1 auto;
  width: 100%;
  height: 100%;
  min-height: 0;
  padding: 0;
  border: 0;
  border-radius: var(--sshwsp-radius-none);
  background: transparent;
  box-shadow: none;
  overflow: hidden;
}
.sshwsp-editor-panel-inline .sshwsp-editor-head { padding: 6px 14px; border-bottom: 1px solid var(--sshwsp-border); }
.sshwsp-editor-panel-inline .sshwsp-editor-find { padding: 6px 14px; }
.sshwsp-editor-panel-inline .sshwsp-editor-code { border: 0; border-radius: var(--sshwsp-radius-none); background: transparent; }
/* Inline, the code area is transparent over the conversation, so the gutter
   paints the conversation's own base colour instead of the panel's surface. */
.sshwsp-editor-panel-inline { --sshwsp-gutter-bg: var(--sshwsp-bg); }
.sshwsp-editor-panel-inline .sshwsp-editor-warn { margin: 8px 14px 0; }
.sshwsp-editor-panel-inline .sshwsp-editor-foot { padding: 8px 14px 10px; border-top: 1px solid var(--sshwsp-border); }

/* Source and preview are the same file, so they sit in the same column.
   The preview uses the docpane padding (22px) plus the 860px
   reading width — 904px in total. The inline editor is full-bleed by default,
   and the jump between a centred document and an edge-to-edge buffer reads as
   two different applications; these two rules give the buffer the document's
   measure. The editor code box already paints the gutter, so the column is
   applied to the panel, not to the body, to keep the gutter inside it. */
.sshwsp-filepane-body .sshwsp-editor-panel-inline {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 1284px;
  margin: 0 auto;
  padding: 0 22px 28px;
  box-sizing: border-box;
}
.sshwsp-filepane-note { padding: 14px; font-size: var(--sshwsp-font-xs); color: var(--sshwsp-muted); font-variant-numeric: tabular-nums; }
.sshwsp-filepane-reason { display: block; margin-top: 6px; color: var(--sshwsp-danger-text); font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-xs); overflow-wrap: anywhere; }
.sshwsp-filepane-error { color: var(--sshwsp-danger-text); }
/* The document mode switch: one hairline bar above the body, in flow. It is the
   only chrome a rendered document gets, so it stays thin and quiet. */
.sshwsp-filepane-head { flex: 0 0 auto; display: flex; align-items: center; gap: 8px; padding: 6px 10px 4px 14px; }
.sshwsp-filepane-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--sshwsp-muted); font-size: var(--sshwsp-font-xs); font-family: var(--sshwsp-mono); }
.sshwsp-filepane-close { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border: 0; border-radius: var(--sshwsp-radius-xs); background: none; color: var(--sshwsp-muted); font-size: var(--sshwsp-font-md); line-height: 1; cursor: pointer; transition: background 120ms ease-out, color 120ms ease-out; }
.sshwsp-filepane-close:hover { background: var(--sshwsp-hover); color: var(--sshwsp-text); }
.sshwsp-filepane-close:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: 1px; }
.sshwsp-filepane-bar { flex: 0 0 auto; display: flex; align-items: center; justify-content: flex-end; gap: 10px; width: 100%; max-width: 1284px; margin: 0 auto; padding: 6px 22px 4px; box-sizing: border-box; }
.sshwsp-filepane-modehint { min-width: 0; font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-warn-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sshwsp-docmodes { display: inline-flex; align-items: center; gap: 2px; padding: 2px; border: 1px solid var(--sshwsp-border-subtle); border-radius: var(--sshwsp-radius-pill); background: var(--sshwsp-surface-2); }
.sshwsp-docmode { appearance: none; display: inline-flex; align-items: center; gap: 5px; padding: 3px 10px; border: 0; border-radius: var(--sshwsp-radius-pill); background: none; color: var(--sshwsp-muted); font: inherit; font-size: var(--sshwsp-font-2xs); line-height: 1.4; cursor: pointer; transition: background 120ms ease-out, color 120ms ease-out; }
.sshwsp-docmode:hover:not(.sshwsp-docmode-on):not([aria-disabled="true"]) { background: var(--sshwsp-hover); color: var(--sshwsp-text); }
.sshwsp-docmode-on { background: var(--sshwsp-accent-soft); color: var(--sshwsp-accent); }
.sshwsp-docmode[aria-disabled="true"] { opacity: 0.55; cursor: default; }
.sshwsp-docmode:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: 1px; }
/* The font-size control is a sibling of the switch, not part of it: a pill of
   the same height keeps the bar's rhythm. It is an editable number (10–30 px)
   and keeps the browser's native up/down stepper, so the arrow is a real
   control rather than decoration. Every font-size here stays on the shared scale:
   choosing a bigger TEXT size never enlarges the controls around it. */
.sshwsp-filepane-font {
  padding: 4px 8px;
  border: 1px solid var(--sshwsp-border-subtle);
  border-radius: var(--sshwsp-radius-pill);
  background: var(--sshwsp-surface-2);
  color: var(--sshwsp-text);
  font-variant-numeric: tabular-nums;
}
.sshwsp-filepane-font:hover { border-color: var(--sshwsp-border-strong); background: var(--sshwsp-hover); }
.sshwsp-filepane-font:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: 1px; }
/* Both the bar and the editor footer use the same field, so keyboard focus,
   typing and the native stepper behave identically. */
/* One step up from the 11 px chrome: the field is a control, not a caption.
   This is a fixed size — it never follows the text size being chosen. */
.sshwsp-fontsize { display: inline-flex; align-items: center; gap: 3px; font-size: var(--sshwsp-font-xs); }
.sshwsp-fontsize-input {
  width: 3.2em;
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  font-size: var(--sshwsp-font-xs);
  font-variant-numeric: tabular-nums;
}
.sshwsp-fontsize-input:focus { outline: none; }
.sshwsp-fontsize-unit { color: var(--sshwsp-muted); font-size: var(--sshwsp-font-xs); }
.sshwsp-fontsize:focus-within { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: 1px; }
/* ---- rendered document (Markdown preview) ------------------------------
   A reading column, not a full-width dump: lines longer than ~90 characters
   are hard to follow back to the next one. Everything here uses the same
   tokens as the rest of the UI so light and dark come for free. */
.sshwsp-media { flex: 1 1 auto; display: flex; align-items: center; justify-content: center; min-height: 0; padding: 16px; box-sizing: border-box; overflow: auto; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; }
.sshwsp-media img, .sshwsp-media video { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: var(--sshwsp-radius-sm); }
.sshwsp-media audio { width: min(560px, 100%); }
.sshwsp-media-pdf { align-items: stretch; justify-content: stretch; padding: 0; }
.sshwsp-media-pdf embed { width: 100%; height: 100%; min-height: 60vh; border: 0; }
.sshwsp-htmlview { flex: 1 1 auto; display: flex; flex-direction: column; min-height: 0; }
.sshwsp-htmlview-bar { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 6px 12px; border-bottom: 1px solid var(--sshwsp-border-subtle); }
.sshwsp-htmlview-note { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--sshwsp-muted); font-size: var(--sshwsp-font-xs); font-variant-numeric: tabular-nums; }
.sshwsp-htmlview-frame { flex: 1 1 auto; width: 100%; min-height: 0; border: 0; background: var(--sshwsp-html-canvas); }
.sshwsp-docpane { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 8px 22px 28px; box-sizing: border-box; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; }
.sshwsp-md { max-width: 1240px; margin: 0 auto; color: var(--sshwsp-text); font-size: var(--sshwsp-font-doc, var(--sshwsp-font-md)); line-height: 1.72; overflow-wrap: anywhere; }
.sshwsp-md > *:first-child { margin-top: 0; }
.sshwsp-md h1, .sshwsp-md h2, .sshwsp-md h3, .sshwsp-md h4, .sshwsp-md h5, .sshwsp-md h6 { margin: 32px 0 16px; line-height: 1.4; font-weight: 700; letter-spacing: -0.01em; }
.sshwsp-md h1 { margin-top: 8px; font-size: var(--sshwsp-font-doc-lg, var(--sshwsp-font-lg)); }
.sshwsp-md h2 { font-size: var(--sshwsp-font-doc-lg, var(--sshwsp-font-lg)); }
.sshwsp-md h3 { font-size: var(--sshwsp-font-doc, var(--sshwsp-font-md)); }
.sshwsp-md h4, .sshwsp-md h5, .sshwsp-md h6 { margin: 16px 0 8px; font-size: var(--sshwsp-font-doc-sm, var(--sshwsp-font-sm)); font-weight: 600; }


.sshwsp-md-p { margin: 12px 0; }
.sshwsp-md a.sshwsp-md-link { color: var(--sshwsp-accent); text-decoration: none; }
.sshwsp-md a.sshwsp-md-link:hover { text-decoration: underline; }
.sshwsp-md .sshwsp-md-link-plain { color: var(--sshwsp-muted); }
.sshwsp-md strong { font-weight: 600; color: var(--sshwsp-text); }
.sshwsp-md code { font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-doc-code, var(--sshwsp-font-xs)); }
.sshwsp-md .sshwsp-md-code-inline { padding: 1px 6px; border-radius: var(--sshwsp-radius-xs); background: var(--sshwsp-md-inline-code); font-size: var(--sshwsp-font-doc-code, var(--sshwsp-font-xs)); }
.sshwsp-md .sshwsp-md-tok-comment { color: var(--sshwsp-md-tok-comment); font-style: italic; }
.sshwsp-md .sshwsp-md-tok-string { color: var(--sshwsp-md-tok-string); }
.sshwsp-md .sshwsp-md-tok-keyword { color: var(--sshwsp-md-tok-keyword); font-weight: 600; }
.sshwsp-md .sshwsp-md-tok-number { color: var(--sshwsp-md-tok-number); }
.sshwsp-md .sshwsp-md-card { margin: 16px 0; overflow: hidden; border-radius: var(--sshwsp-radius-md); background: var(--sshwsp-md-code-bg); }
.sshwsp-md .sshwsp-md-cardhead { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 8px 5px 14px; background: var(--sshwsp-md-code-banner); font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-muted); }
.sshwsp-md .sshwsp-md-cardlang { font-family: var(--sshwsp-mono); letter-spacing: 0.02em; }
.sshwsp-md .sshwsp-md-cardacts { display: inline-flex; align-items: center; gap: 2px; }
.sshwsp-md .sshwsp-md-cardact { appearance: none; border: 0; background: none; color: var(--sshwsp-muted); font: inherit; font-size: var(--sshwsp-font-xs); line-height: 1; padding: 3px 7px; border-radius: var(--sshwsp-radius-xs); cursor: pointer; transition: background 120ms ease-out, color 120ms ease-out; }
.sshwsp-md .sshwsp-md-cardact:hover { background: var(--sshwsp-hover); color: var(--sshwsp-text); }
.sshwsp-md .sshwsp-md-cardact:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: 1px; }
.sshwsp-md .sshwsp-md-pre { margin: 0; padding: 12px 18px 14px; overflow: auto; background: transparent; line-height: 1.72; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; }
.sshwsp-md .sshwsp-md-card-wrap .sshwsp-md-pre { white-space: pre-wrap; overflow-wrap: anywhere; }
.sshwsp-md .sshwsp-md-pre code { font-size: var(--sshwsp-font-2xs); white-space: pre; }
.sshwsp-md .sshwsp-md-front { margin: 0 0 14px; padding: 10px 12px; overflow: auto; border: 1px dashed var(--sshwsp-border-strong); border-radius: var(--sshwsp-radius-sm); background: var(--sshwsp-surface-2); color: var(--sshwsp-faint); font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-2xs); line-height: 1.5; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; }
.sshwsp-md .sshwsp-md-quote { margin: 16px 0; padding: 2px 0 2px 16px; border-left: 3px solid var(--sshwsp-border-strong); color: var(--sshwsp-muted); }
.sshwsp-md .sshwsp-md-list { margin: 10px 0; padding-left: 22px; }
.sshwsp-md .sshwsp-md-list .sshwsp-md-list { margin: 6px 0; }
.sshwsp-md .sshwsp-md-item { margin: 4px 0; }
.sshwsp-md .sshwsp-md-item > .sshwsp-md-p { margin: 0; }
.sshwsp-md .sshwsp-md-task { list-style: none; position: relative; }
.sshwsp-md .sshwsp-md-task::before { position: absolute; left: -18px; color: var(--sshwsp-muted); content: '☐'; }
.sshwsp-md .sshwsp-md-task[data-checked="true"]::before { content: '☑'; color: var(--sshwsp-success); }
.sshwsp-md .sshwsp-md-task[data-checked="true"] { color: var(--sshwsp-muted); }
.sshwsp-md .sshwsp-md-hr { margin: 20px 0; border: 0; border-top: 1px solid var(--sshwsp-border); }
.sshwsp-md .sshwsp-md-table-wrap { margin: 12px 0; overflow-x: auto; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; }
.sshwsp-md .sshwsp-md-table { width: 100%; border-collapse: collapse; font-size: var(--sshwsp-font-doc-code, var(--sshwsp-font-xs)); }
.sshwsp-md .sshwsp-md-table th, .sshwsp-md .sshwsp-md-table td { padding: 8px 14px; border: 0; border-bottom: 1px solid var(--sshwsp-border); text-align: left; vertical-align: top; }
.sshwsp-md .sshwsp-md-table th { background: none; font-weight: 600; border-bottom-color: var(--sshwsp-border-strong); }
.sshwsp-md .sshwsp-md-image { display: inline-block; padding: 0 6px; border: 1px dashed var(--sshwsp-border-strong); border-radius: var(--sshwsp-radius-xs); color: var(--sshwsp-faint); font-size: var(--sshwsp-font-2xs); }
/* The two settings controls: a two-state switch (a checkbox cannot express
   "the right-hand tree" as the other answer) and the file-listing box. */
.sshwsp-seg { display: inline-flex; box-sizing: border-box; padding: 2px; gap: 2px; border: 1px solid var(--sshwsp-border-strong); border-radius: var(--sshwsp-radius-sm); background: var(--sshwsp-surface-2); }
.sshwsp-seg-btn { appearance: none; border: none; border-radius: var(--sshwsp-radius-xs); padding: 4px 12px; background: none; color: var(--sshwsp-muted); font: inherit; font-size: var(--sshwsp-font-xs); cursor: pointer; }
.sshwsp-seg-btn:hover:not(:disabled):not(.sshwsp-seg-btn-on) { background: var(--sshwsp-hover); color: var(--sshwsp-text); }
.sshwsp-seg-btn-on { background: var(--sshwsp-accent); color: var(--sshwsp-on-accent); }
.sshwsp-seg-btn:disabled { opacity: 0.6; cursor: default; }
.sshwsp-seg-btn:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: 1px; }
.sshwsp-check-stacked { margin-top: 8px; justify-content: flex-start; }
/* The composer switch sits at the right edge, the prototype own order: the row is a
   full-width flex whose content hugs the end. It is NOT the shared stacked class, which
   stays at the start — "show files in the picker" is a left-reading row, and moving it
   to the right was a bug, not a style choice. */
.sshwsp-composer-toggle { display: flex; justify-content: flex-end; margin-top: 8px; }
/* One-line switch rows (the passthrough fallback): the switch sits beside its
   label, at the start of the line, the same way the stacked ones do. */
.sshwsp-check.sshwsp-passthrough-fallback { justify-content: flex-start; margin-top: 8px; }
/* Local-session SSH tool groups: compact switch chips in a two-column grid on
   the settings card. Each hint lives in the TipMark ? after its label; all five
   switches are live, including the entry group. */
.sshwsp-toolgroups { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: center; align-content: space-evenly; flex: 1; column-gap: 36px; row-gap: 14px; padding: 6px 0 10px; }
.sshwsp-check.sshwsp-toolgroup { display: flex; width: fit-content; max-width: 100%; align-items: center; justify-content: flex-start; gap: 6px; margin-top: 0; white-space: nowrap; }
.sshwsp-toolgroup-name { display: inline-flex; align-items: center; gap: 4px; color: var(--sshwsp-text); font-size: var(--sshwsp-font-xs); }
.sshwsp-toolgroup:last-child .sshwsp-tip, .sshwsp-toolgroup:nth-child(even) .sshwsp-tip { left: auto; right: -6px; }
/* Settings tab: four cards on a two-column grid inside the shared 980px
   panel-inner (932px content width), so controls stay near their labels
   instead of drifting to the far edge of a full-width row. All tokens come
   from the shared panel theme so this tab matches hosts/workspaces. */
.sshwsp-settings-cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: stretch; gap: 12px 14px; margin-top: 14px; }
.sshwsp-pref-card { display: flex; flex-direction: column; box-sizing: border-box; margin-bottom: 0; padding: 12px 16px; background: var(--sshwsp-surface); }
.sshwsp-pref-card .sshwsp-section-head { margin: 0 0 10px; }
.sshwsp-pref-card .sshwsp-section-head h3 { margin: 0; }
.sshwsp-pref-card .sshwsp-field-label-row { display: inline-flex; align-items: center; gap: 5px; min-width: 0; }
.sshwsp-pref-file { grid-column: 1; grid-row: 1 / span 2; }
.sshwsp-pref-vault { grid-column: 2; grid-row: 1; }
.sshwsp-pref-tools { grid-column: 2; grid-row: 2; }
.sshwsp-pref-diag { grid-column: 1 / -1; grid-row: 3; }
.sshwsp-pref-diag .sshwsp-diag-summary { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 14px; }
.sshwsp-pref-diag .sshwsp-diag-summary-sub { margin-top: 0; flex: 1; min-width: 200px; }
.sshwsp-pref-divider { height: 1px; margin: 10px 0; background: var(--sshwsp-border); }
.sshwsp-pref-foot { margin-top: auto; }
.sshwsp-pref-foot .sshwsp-pref-divider { margin: 8px 0; }
.sshwsp-pref-line.sshwsp-check { display: flex; flex-direction: row; align-items: center; justify-content: space-between; gap: 10px; margin-top: 0; padding: 4px 0; white-space: normal; }
.sshwsp-pref-line .sshwsp-switch { flex: 0 0 auto; }
.sshwsp-pref-seg.sshwsp-seg-row { flex-wrap: nowrap; justify-content: space-between; gap: 10px; margin: 4px 0 0; }
.sshwsp-pref-seg > .sshwsp-seg { margin-left: auto; }
.sshwsp-passthrough-field .sshwsp-passthrough-row { margin: 6px 0 2px; }
.sshwsp-passthrough-field .sshwsp-passthrough-row .sshwsp-input { flex: 1 1 auto; width: auto; max-width: none; }
/* Vault master-key block (option 1): one quiet key-identity box inside the card. */
.sshwsp-vault-box { margin: 0; padding: 0; }
.sshwsp-vault-box-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; min-height: 24px; font-size: var(--sshwsp-font-xs); color: var(--sshwsp-text); }
.sshwsp-vault-where { display: inline-flex; align-items: center; gap: 7px; margin-left: auto; color: var(--sshwsp-muted); font-size: var(--sshwsp-font-2xs); }
.sshwsp-vault-code { padding: 1px 6px; border: 1px solid var(--sshwsp-border); border-radius: var(--sshwsp-radius-xs); background: var(--sshwsp-surface); color: var(--sshwsp-text); font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-2xs); }
.sshwsp-vault-sub { margin-top: 8px; color: var(--sshwsp-muted); font-size: var(--sshwsp-font-2xs); line-height: 1.5; }
.sshwsp-vault-footnote { margin-top: 8px; color: var(--sshwsp-muted); font-size: var(--sshwsp-font-2xs); line-height: 1.5; }
/* Diagnostic count pills card: read-only summary aligned with the vault rows above/below. */
.sshwsp-diag-summary { margin: 0; color: var(--sshwsp-text); }
.sshwsp-diag-summary-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-height: 24px; }
.sshwsp-diag-pill { display: inline-flex; align-items: center; gap: 5px; box-sizing: border-box; height: 24px; padding: 0 10px; border-radius: var(--sshwsp-radius-pill); font-size: var(--sshwsp-font-xs); font-weight: 500; white-space: nowrap; }
.sshwsp-diag-pill b { font-size: var(--sshwsp-font-md); font-weight: 700; font-variant-numeric: tabular-nums; }
.sshwsp-diag-pill-err { color: var(--sshwsp-danger-text); background: var(--sshwsp-danger-soft); }
.sshwsp-diag-pill-warn { color: var(--sshwsp-warn-text); background: var(--sshwsp-warn-soft); }
.sshwsp-diag-pill-unknown { color: var(--sshwsp-muted); background: var(--sshwsp-surface-2); }
.sshwsp-diag-pill-ok { color: var(--sshwsp-success); background: var(--sshwsp-success-soft); }
.sshwsp-diag-summary-sub { margin-top: 8px; color: var(--sshwsp-muted); font-size: var(--sshwsp-font-2xs); line-height: 1.5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* Two-tab diagnostic dialog: structured issue list + full report text. */
.sshwsp-diag-dialog { width: 680px; max-width: 92vw; }
.sshwsp-diag-tabs { display: flex; align-items: center; gap: 20px; padding: 0 18px; border-bottom: 1px solid var(--sshwsp-border); }
.sshwsp-diag-tab { appearance: none; border: 0; border-bottom: 2px solid transparent; margin-bottom: -1px; padding: 10px 2px 9px; background: none; color: var(--sshwsp-muted); font: inherit; font-size: var(--sshwsp-font-xs); cursor: pointer; }
.sshwsp-diag-tab:hover { color: var(--sshwsp-text); }
.sshwsp-diag-tab:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: -2px; }
.sshwsp-diag-tab-on { color: var(--sshwsp-accent); border-bottom-color: var(--sshwsp-accent); font-weight: 500; }
.sshwsp-diag-filterbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 18px 10px; flex: 0 0 auto; }
.sshwsp-diag-scroll { padding: 0 18px 14px; }
.sshwsp-diag-issue { margin-bottom: 8px; padding: 10px 12px; border: 1px solid var(--sshwsp-border); border-left-width: 3px; border-radius: var(--sshwsp-radius-sm); background: var(--sshwsp-surface); }
.sshwsp-diag-issue-err { border-left-color: var(--sshwsp-danger); }
.sshwsp-diag-issue-warn { border-left-color: var(--sshwsp-warn); }
.sshwsp-diag-issue-unknown { border-left-color: var(--sshwsp-muted); }
.sshwsp-diag-issue-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.sshwsp-diag-issue-title { font-size: var(--sshwsp-font-xs); font-weight: 600; color: var(--sshwsp-text); }
.sshwsp-diag-issue-alias { padding: 1px 7px; border-radius: var(--sshwsp-radius-xs); background: var(--sshwsp-surface-2); color: var(--sshwsp-muted); font-size: var(--sshwsp-font-2xs); max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sshwsp-diag-confirm { margin-left: auto; flex: 0 0 auto; white-space: nowrap; }
.sshwsp-diag-issue-detail { margin-top: 6px; padding-left: 44px; color: var(--sshwsp-muted); font-size: var(--sshwsp-font-2xs); line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.sshwsp-diag-empty { padding: 24px 0; text-align: center; color: var(--sshwsp-muted); font-size: var(--sshwsp-font-xs); }
.sshwsp-diag-report-status { padding: 36px 18px; display: flex; flex-direction: column; align-items: center; gap: 12px; }
.sshwsp-diag-dialog .sshwsp-report-body { flex: 1 1 auto; min-height: 320px; max-height: 58vh; border-radius: var(--sshwsp-radius-none); }
.sshwsp-diagnosis-notes { margin: 10px 0 0; font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-muted); }
.sshwsp-diagnosis-notes summary { cursor: pointer; padding: 4px 0; }
.sshwsp-diag-footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.sshwsp-diag-foothint { color: var(--sshwsp-muted); font-size: var(--sshwsp-font-2xs); }
.sshwsp-diag-footbtns { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }
@media (max-width: 760px) {
  .sshwsp-settings-cards { grid-template-columns: minmax(0, 1fr); }
  .sshwsp-pref-file, .sshwsp-pref-vault, .sshwsp-pref-tools, .sshwsp-pref-diag { grid-column: auto; grid-row: auto; }
  .sshwsp-diag-footer { flex-wrap: wrap; }
  .sshwsp-diag-issue-detail { padding-left: 0; }
}
/* ---- short windows, last in the sheet ----------------------------------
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
