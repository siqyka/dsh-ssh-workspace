export default `/* ---- inline editor (the conversation file tab) -------------------------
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
`
