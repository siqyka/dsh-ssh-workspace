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
`
