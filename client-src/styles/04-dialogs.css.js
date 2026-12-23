export default `/* The dialog's fixed head. It never scrolls and never shrinks: the whole point
   of this layout is that the fields stay where they are while the listing
   moves, and a form with its own scrollbar is the same complaint one level
   down. On a short window it is the form's own PADDING that gives way (the
   height queries at the end of this dialog section), never its content. */
.sshwsp-form { flex: 0 0 auto; box-sizing: border-box; padding: 16px 20px; display: flex; flex-direction: column; gap: 12px; }
.sshwsp-rename-list { display: flex; flex-direction: column; gap: 10px; max-height: min(42vh, 320px); overflow-y: auto; overscroll-behavior: contain; padding-right: 2px; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; }
.sshwsp-form-row { display: flex; gap: 12px; }
.sshwsp-field { display: flex; flex-direction: column; gap: 4px; flex: 1; min-width: 0; }
.sshwsp-field-label { font-size: var(--sshwsp-font-xs); color: var(--sshwsp-muted); }
.sshwsp-field-hint { font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-faint); }

/* The host select's leading glyph is decoration, so it is positioned out of the
   layout instead of sitting in it; the select carries the padding that clears it.
   The glyph is the plugin's own remote mark (two chevrons), not a globe: every
   remote thing in this panel wears that mark, and a globe said "the internet"
   where the field means "which saved SSH host". */
.sshwsp-select-adorn { position: absolute; left: 9px; top: 50%; transform: translateY(-50%); display: inline-flex; align-items: center; color: var(--sshwsp-muted); pointer-events: none; }
`
