export default `/* ---- rendered document (Markdown preview) ------------------------------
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
/* Local-session SSH tool groups: five compact switches in one row on a
   normal-width pane (wrapping only when the pane is genuinely narrow). Each
   hint lives in the TipMark ? after its label; all five switches are live,
   including the entry group. */
.sshwsp-toolgroups { display: flex; flex-direction: row; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin-top: 8px; }
.sshwsp-check.sshwsp-toolgroup { flex: 0 0 auto; align-items: center; justify-content: flex-start; gap: 6px; margin-top: 0; white-space: nowrap; }
.sshwsp-toolgroup-name { color: var(--sshwsp-text); font-size: var(--sshwsp-font-xs); }
.sshwsp-toolgroup:last-child .sshwsp-tip { left: auto; right: -6px; }
`
