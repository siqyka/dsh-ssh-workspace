export default `/* The page column. The panel used to paint edge to edge, which reads as a
   settings dump; the Host's own console page puts its content in a centred
   column with real side whitespace, and that is what these two rules copy:
   at most 980px of content, and once the page is wider than that, the surplus
   splits evenly instead of stretching every row. 980px is the reference
   console page's cap; 720px left the host cards looking like a narrow form
   with the buttons pressed against the right edge. The top padding is 72px,
   not 20px: the page title has to clear the top edge of the pane the way the
   console page does, and 32px still read as flush against the scrollport.
   The 14px padding is a flat value on purpose: \`padding: 0 calc(50% - 360px)\`
   looks like it centres the same column, but a percentage padding resolves
   against the CONTAINING BLOCK, not against this box, so on a 1400px page it
   becomes 340px per side and a 720px column is left with 40px of content —
   the panel renders as a strip of vertical text. Centring is the auto margins'
   job; padding only supplies the floor for a narrow page. */
.sshwsp-panel-inner { box-sizing: border-box; width: 100%; max-width: 980px; margin: 0 auto; padding: 72px 24px 40px; }
.sshwsp-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
/* One scrollbar for every scrollport in the panel, rather than the platform
   default: on Windows that is a light grey trough, which in a dark panel is
   the most visible place the panel stops looking like part of the app. The
   standard pair does the work; the webkit block is the fallback for engines
   that do not implement it yet, and it is the only place ::-webkit-* appears. */
.sshwsp ::-webkit-scrollbar { width: 10px; height: 10px; }
.sshwsp ::-webkit-scrollbar-track { background: transparent; }
.sshwsp ::-webkit-scrollbar-thumb { background: var(--sshwsp-track); border-radius: var(--sshwsp-radius-pill); border: 2px solid transparent; background-clip: content-box; }
.sshwsp ::-webkit-scrollbar-thumb:hover { background: color-mix(in srgb, var(--sshwsp-text) 30%, transparent); background-clip: content-box; }
.sshwsp ::-webkit-scrollbar-corner { background: transparent; }
.sshwsp-editor-panel ::-webkit-scrollbar { width: 10px; height: 10px; }
.sshwsp-editor-panel ::-webkit-scrollbar-thumb { background: var(--sshwsp-track); border-radius: var(--sshwsp-radius-pill); border: 2px solid transparent; background-clip: content-box; }
.sshwsp-editor-panel ::-webkit-scrollbar-track { background: transparent; }
.sshwsp h2 { font-size: var(--sshwsp-font-lg); font-weight: 600; margin: 0; letter-spacing: -0.01em; }
.sshwsp h3 { font-size: var(--sshwsp-font-xs); font-weight: 600; margin: 22px 0 10px; color: var(--sshwsp-muted); letter-spacing: 0.03em; }
/* A subheading under a section head: same size as the h3 so the zone still
   reads as one block, but lighter and dimmer so it is visibly one level down.
   The top margin stays 0 on purpose — it inherits the section head's bottom
   margin through margin collapsing, and a second 12px would open a gap that
   separates a title from the controls it names. */
/* A card is a hairline plus a fill, and the fill is the Host's layer, not a
   colour of ours. In the Host's LIGHT palette base and every layer resolve to
   the same white, so the border is what actually separates a card from the page;
   in the dark palette the layer sits one step above the panel, which is the
   relationship that makes a stack of cards legible. Neither case wants a
   hand-picked white, which is why the prototype's \`--card\` fill was not
   copied. Hover raises the border one step (l2 to l3) instead of moving the
   box: the Host's own rows already answer the pointer that way. */
.sshwsp-card { background: var(--sshwsp-surface-2); border: 1px solid var(--sshwsp-border); border-radius: var(--sshwsp-radius-sm); padding: 11px 13px; margin-bottom: 7px; transition: border-color 120ms ease-out; }
.sshwsp-card:hover { border-color: var(--sshwsp-border-strong); }
/* The host card reads from the bottom up: facts stack in the left column, the
   action row sits on the same baseline as the last fact, and the two columns
   share one bottom edge. align-items:flex-end buys that; the power control opts
   back to centre so a 28px square does not hang below the text. */
.sshwsp-host { position: relative; display: flex; align-items: flex-end; gap: 12px; flex-wrap: wrap; }
/* The host power control: a 28px square carrying the power glyph, green while
   the host is enabled and red while it is switched off. It is still a switch to
   assistive technology (role and aria-checked are set in the markup) — only the
   drawing changed, because a 30x18 track read as one more form checkbox beside
   the card's own buttons. */
.sshwsp-powerbtn { flex: 0 0 auto; width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; align-self: center; box-sizing: border-box; border: 1px solid var(--sshwsp-danger-line); border-radius: var(--sshwsp-radius-sm); background: var(--sshwsp-danger-soft); color: var(--sshwsp-danger); cursor: pointer; transition: background 120ms ease-out, border-color 120ms ease-out, color 120ms ease-out; }
.sshwsp-powerbtn-on { border-color: var(--sshwsp-success-line); background: var(--sshwsp-success-soft); color: var(--sshwsp-success); }
.sshwsp-powerbtn:hover:not(:disabled) { border-color: currentColor; }
.sshwsp-powerbtn:disabled { opacity: 0.6; cursor: progress; }
.sshwsp-powerbtn:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: var(--sshwsp-focus-offset); }
.sshwsp-powerbtn svg { display: block; width: 15px; height: 15px; }
/* A switched-off host keeps its facts and its buttons: the switch says "nothing
   here is dialling right now", not "this record is gone", and the way back is
   the red button itself. Only the whole card is dimmed, the way the Host dims a
   disabled row. */
.sshwsp-host-off { opacity: 0.72; }
.sshwsp-host-info { flex: 1 1 auto; min-width: 0; }
/* The "connect on startup" marker is pinned to the card corner, so the alias
   reserves the width it occupies. 168px is the English label plus the switch;
   the narrow layout puts the marker back in the flow and this padding goes
   away with it. */
.sshwsp-host-alias { font-weight: 600; font-size: var(--sshwsp-font-md); display: flex; align-items: center; gap: 8px; padding-right: 168px; }
.sshwsp-host-addr { font-size: var(--sshwsp-font-xs); color: var(--sshwsp-muted); font-family: var(--sshwsp-mono); }
.sshwsp-host-meta { display: flex; gap: 8px; font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-faint); margin-top: 2px; font-variant-numeric: tabular-nums; }
.sshwsp-host-desc { font-size: var(--sshwsp-font-xs); color: var(--sshwsp-muted); margin-top: 2px; overflow-wrap: anywhere; }
.sshwsp-host-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
.sshwsp-host-lastused { font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-faint); margin-top: 4px; }
.sshwsp-provenance { font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-faint); margin-bottom: 8px; }
/* The tab row: an underline strip, not a segmented control. It borrowed the
   Host console page's metrics (38px tall, 13px label, 11px side padding, a 2px
   underline that stops 9px short of each edge) because the two are the same
   gesture in the same product; the tab that is selected also gains weight, so
   colour is not the only difference. The row scrolls horizontally instead of
   wrapping — wrapping moves the underline and the row jumps when a label
   changes, and no panel label is long enough to justify two lines. */
.sshwsp-tabs { display: flex; align-items: center; gap: 2px; margin: 14px 0 18px; padding: 0 2px; border-bottom: 1px solid var(--sshwsp-border-subtle); overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: none; scrollbar-color: var(--sshwsp-track) transparent; }
.sshwsp-tab { position: relative; flex: none; height: 38px; padding: 0 11px; border: 0; border-radius: var(--sshwsp-radius-sm) var(--sshwsp-radius-sm) 0 0; background: none; color: var(--sshwsp-muted); font: inherit; font-size: var(--sshwsp-font-sm); line-height: 1.4; white-space: nowrap; cursor: pointer; }
.sshwsp-tab:hover { color: var(--sshwsp-text); background: var(--sshwsp-surface-2); }
.sshwsp-tab[aria-selected="true"] { color: var(--sshwsp-text); font-weight: 600; }
.sshwsp-tab[aria-selected="true"]::after { content: ''; position: absolute; left: 9px; right: 9px; bottom: -1px; height: 2px; border-radius: var(--sshwsp-radius-pill); background: currentColor; }
.sshwsp-tab:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: -2px; }
/* The pane owns no chrome: it is a grouping for the tab contract, and adding a
   surface here would box the sections that already have their own cards. */
.sshwsp-tabpane { display: block; }
.sshwsp-host-tag {
  font-size: var(--sshwsp-font-2xs);
  line-height: 1.4;
  padding: 0 6px;
  border-radius: var(--sshwsp-radius-pill);
  color: var(--sshwsp-muted);
  background: var(--sshwsp-active);
  overflow-wrap: anywhere;
}
/* margin-left:auto keeps the buttons on the right even after the row wraps on a
   half-width panel; align-self:flex-end puts their bottom edge on the card's
   last line of text instead of floating them in the vertical middle. */
.sshwsp-host-actions { display: flex; gap: 6px; flex-shrink: 0; flex-wrap: wrap; justify-content: flex-end; align-self: flex-end; margin-left: auto; }
.sshwsp-host-confirm { flex-basis: 100%; display: flex; align-items: center; gap: 8px; border-top: 1px solid var(--sshwsp-border-subtle); padding-top: 8px; }
.sshwsp-host-confirm span { flex: 1; font-size: var(--sshwsp-font-xs); color: var(--sshwsp-faint); }
.sshwsp-section-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 22px 0 10px; }
.sshwsp-section-head h3 { margin: 0; }
/* The report title carries the verdict dot. inline-flex so the dot sits on
   the text's optical centre rather than its baseline, and the gap keeps it
   from touching the last glyph. */
.sshwsp-report-title { display: inline-flex; align-items: center; gap: 7px; }
.sshwsp-diagnosis { display: flex; flex-direction: column; gap: 4px; margin: 0 0 12px; }
.sshwsp-diagnosis-row { display: flex; align-items: baseline; gap: 8px; font-size: var(--sshwsp-font-xs); line-height: 1.5; }
.sshwsp-diagnosis-detail { color: var(--sshwsp-muted); }
/* Advisory rows: collapsed by default and quieter than the findings, because
   they are context, not a verdict. They still have to be READABLE when opened —
   a self-check the user cannot read is the same as no self-check. */
.sshwsp-diagnosis-notes { margin: 0 0 12px; font-size: var(--sshwsp-font-xs); line-height: 1.5; }
.sshwsp-diagnosis-notes > summary { cursor: pointer; color: var(--sshwsp-faint); }
.sshwsp-diagnosis-notes > .sshwsp-diagnosis-row { padding-left: 12px; }
/* Buttons sit on the same surface as the cards rather than on a tint of the
   hover colour: on the Host's light palette that tint is all but invisible, and
   a row of "no background" buttons read as text with a border. min-height keeps
   a row of buttons on one baseline when a label wraps to one word. */
.sshwsp-btn { background: var(--sshwsp-surface); border: 1px solid var(--sshwsp-border-strong); color: var(--sshwsp-text); border-radius: var(--sshwsp-radius-sm); padding: 5px 10px; min-height: 26px; box-sizing: border-box; font-size: var(--sshwsp-font-xs); cursor: pointer; transition: background 120ms ease-out, transform 100ms ease-out; white-space: nowrap; }
.sshwsp-btn:hover { background: var(--sshwsp-surface-2); }
.sshwsp-btn:active:not(:disabled) { transform: scale(0.98); }
.sshwsp-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.sshwsp-btn-primary { background: var(--sshwsp-accent); color: var(--sshwsp-on-accent); border-color: transparent; }
.sshwsp-btn-primary:hover { background: var(--sshwsp-accent-hover); }
.sshwsp-btn-danger { color: var(--sshwsp-danger); border-color: color-mix(in srgb, var(--sshwsp-danger) 35%, transparent); }
.sshwsp-btn-danger:hover { background: color-mix(in srgb, var(--sshwsp-danger) 12%, transparent); }
.sshwsp-btn:focus-visible, .sshwsp-icon-btn:focus-visible, .sshwsp-menuitem:focus-visible, .sshwsp-entry:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: 1px; }
.sshwsp-status { font-size: var(--sshwsp-font-2xs); padding: 2px 6px; border-radius: var(--sshwsp-radius-xs); }
.sshwsp-status-ok { color: var(--sshwsp-success); background: color-mix(in srgb, var(--sshwsp-success) 15%, transparent); }
.sshwsp-status-err { color: var(--sshwsp-danger); background: color-mix(in srgb, var(--sshwsp-danger) 15%, transparent); }
.sshwsp-status-warn { color: var(--sshwsp-warn); background: color-mix(in srgb, var(--sshwsp-warn) 15%, transparent); }
/* Neutral chip for "undetermined": it is not a warning (nothing is known to be
   wrong) and it is not success (nothing is known to be right). Grey is the only
   colour that says neither. */
.sshwsp-status-off { color: var(--sshwsp-faint); background: color-mix(in srgb, var(--sshwsp-faint) 15%, transparent); }
.sshwsp-check-list { display: flex; flex-direction: column; gap: 4px; margin-top: 6px; }
.sshwsp-check-row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; font-size: var(--sshwsp-font-xs); }
.sshwsp-check-tool { font-family: var(--sshwsp-mono); font-weight: 600; }
/* A self-check card: the header is the disclosure control, so the card stacks
   instead of flowing the way .sshwsp-mount (a one-line mount row) does. */
.sshwsp-mount-col { display: flex; flex-direction: column; align-items: stretch; gap: 0; }
.sshwsp-check-head { display: flex; align-items: center; gap: 8px; width: 100%; box-sizing: border-box; padding: 0; border: none; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.sshwsp-check-head:hover:not(:disabled) { color: var(--sshwsp-text); }
.sshwsp-check-head:disabled { cursor: default; }
.sshwsp-check-head:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: var(--sshwsp-focus-offset); border-radius: var(--sshwsp-radius-xs); }
.sshwsp-check-caret { flex: 0 0 auto; width: 10px; color: var(--sshwsp-faint); font-size: var(--sshwsp-font-2xs); }
.sshwsp-check-spacer { flex: 1; }
.sshwsp-check-inline { font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-xs); color: var(--sshwsp-warn); overflow-wrap: anywhere; }
/* A log is read DOWN a column, not across a sentence: the same field of
   consecutive events has to land on the same x. So the audit is a grid with a
   header row, and the status chip that used to paint every successful row green
   is now quiet — a wall of green hides the three rows that actually went wrong.
   The copy affordance waits in the row's right gutter and appears on hover or
   focus, because copying a command is a one-in-twenty action, not the point of
   the list. */
.sshwsp-audit { font-size: var(--sshwsp-font-xs); }
/* The prototype's column widths plus one short source column: status / command /
   host / origin / workspace / time. The workspace column is the flexible one
   because a title and a path can be any length, and time is fixed width. */
.sshwsp-audit-head, .sshwsp-audit-row { display: grid; grid-template-columns: 52px minmax(0, 1.7fr) 84px 72px minmax(0, 1fr) 132px; column-gap: 10px; align-items: baseline; }
.sshwsp-audit-head { padding: 0 26px 6px 12px; color: var(--sshwsp-faint); font-size: var(--sshwsp-font-2xs); letter-spacing: 0.03em; text-transform: uppercase; }
/* Every narrow column — result, host, workspace, time — is centred over its own
   values, header included. Left-aligned they read as one ragged block whose
   right edge moved with the longest host name; the command column is the one
   that stays flush left, because centring a label over 700px of mono text puts
   the word nowhere near it. */
.sshwsp-audit-head > span { text-align: center; }
.sshwsp-audit-head > span:nth-child(2) { text-align: left; }
.sshwsp-audit-row { position: relative; padding: 6px 26px 6px 12px; border-radius: var(--sshwsp-radius-xs); }
.sshwsp-audit-row:hover, .sshwsp-audit-row:focus-within { background: var(--sshwsp-surface-2); }
/* The list is a box, as in the prototype: a bordered, scrollable frame with a
   divider between rows. Without the frame the rows float on the page and the
   fifteen-row window has no visible bottom. */
.sshwsp-audit-full { border: 1px solid var(--sshwsp-border); border-radius: var(--sshwsp-radius-md); }
.sshwsp-audit-full .sshwsp-audit-row + .sshwsp-audit-row { border-top: 1px solid var(--sshwsp-border-subtle); }
/* The chip keeps its own width so it centres as a chip, not as a full-width
   block: a stretched refused row would paint 62px of red behind two characters. */
.sshwsp-audit-row > .sshwsp-status { justify-self: center; }
/* The success chip keeps its text but not its colour: green is the baseline, so
   it carries no information. Only refused / timed out / unknown / non-zero exit
   earns a hue, and those reuse the status classes the rest of the panel uses. */
.sshwsp-audit-row .sshwsp-status-ok { color: var(--sshwsp-faint); background: transparent; }
/* One command is ONE line here. A 300-character probe pipeline wrapped to seven
   lines turns nineteen rows into five screens, and since every one of those rows
   opens with the same environment preamble, the differences that matter live
   past the fold. The full text stays reachable two ways — the cell's own title
   and the copy button — while the narrow layout below wraps instead of
   ellipsising, because a 200px column of dots says nothing at all. */
.sshwsp-audit-command { font-family: var(--sshwsp-mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-right: 8px; }
/* The status column is fixed-width, so its label has to be short and its full
   sentence has to live in the tooltip: 「被拒绝（未执行）」 in a 62px cell wrapped
   to three lines and made the row taller than the command it described. */
.sshwsp-audit-row .sshwsp-status { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* Centred to match their headers (see the head rule above): the three trailing
   fields are short and fixed-width, so centring them is what keeps the columns
   looking like columns instead of a stack of left edges. */
.sshwsp-audit-row > .sshwsp-audit-meta > .sshwsp-audit-host,
.sshwsp-audit-row > .sshwsp-audit-meta > .sshwsp-audit-origin,
.sshwsp-audit-row > .sshwsp-audit-meta > .sshwsp-audit-when { text-align: center; }
.sshwsp-audit-host { color: var(--sshwsp-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sshwsp-audit-origin { color: var(--sshwsp-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The workspace a command belongs to, or a dash: muted like the host, because
   both name WHERE rather than what. */
.sshwsp-audit-workspace { color: var(--sshwsp-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The three meta fields are a real grouping on a narrow panel and three more
   grid items on a wide one: display: contents lets the same markup serve both,
   which is what keeps one row from becoming two components that drift apart. */
.sshwsp-audit-meta { display: contents; }
/* The controls above the table are two different questions, so they sit on two
   different lines: "how many do I keep" is a setting and lives in the section
   head next to the button that saves it, while "which workspace" is a view
   filter and belongs with the count it filters. Side by side they read as four
   equal boxes and neither question was answerable at a glance. */
.sshwsp-audit-tools { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.sshwsp-retention { display: inline-flex; align-items: center; gap: 5px; font-size: var(--sshwsp-font-xs); color: var(--sshwsp-muted); white-space: nowrap; }
.sshwsp-retention input { width: 64px; flex: none; text-align: right; font-variant-numeric: tabular-nums; padding-left: 6px; padding-right: 6px; }
.sshwsp-retention-unit { color: var(--sshwsp-faint); }
.sshwsp-audit-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin: 0 0 10px; }
.sshwsp-audit-toolbar .sshwsp-select { width: 200px; max-width: 100%; flex: none; }
.sshwsp-audit-count { font-size: var(--sshwsp-font-xs); color: var(--sshwsp-faint); font-variant-numeric: tabular-nums; white-space: nowrap; }
.sshwsp-audit-foot { margin: 10px 0 0; font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-faint); line-height: 1.55; }
/* The settings page shows the tail of the command log as three facts on one
   line. It is NOT the audit table and must not take its grid: six columns with
   two of them empty would push the command into a 84px cell. */
.sshwsp-audit-when { font-family: var(--sshwsp-mono); font-variant-numeric: tabular-nums; color: var(--sshwsp-faint); }
.sshwsp-audit-error { grid-column: 2 / -1; color: var(--sshwsp-danger); overflow-wrap: anywhere; }
.sshwsp-audit-copy { position: absolute; right: 2px; top: 50%; transform: translateY(-50%); display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0; border: 1px solid var(--sshwsp-border); border-radius: var(--sshwsp-radius-xs); background: var(--sshwsp-surface); color: var(--sshwsp-muted); cursor: pointer; opacity: 0; transition: opacity 120ms ease-out, color 120ms ease-out, border-color 120ms ease-out; }
.sshwsp-audit-row:hover .sshwsp-audit-copy, .sshwsp-audit-copy:focus-visible { opacity: 1; }
.sshwsp-audit-copy:hover { color: var(--sshwsp-text); border-color: var(--sshwsp-border-strong); }
.sshwsp-audit-copy:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: 1px; }
.sshwsp-audit-copy svg { display: block; width: 13px; height: 13px; }
.sshwsp-toast { position: fixed; left: 50%; top: 40px; transform: translateX(-50%); z-index: var(--sshwsp-z-menu); box-sizing: border-box; max-width: min(480px, 90vw); padding: 9px 14px; border-radius: var(--sshwsp-radius-sm); border: 1px solid var(--sshwsp-border); background: var(--sshwsp-surface-3); box-shadow: var(--sshwsp-shadow); font-size: var(--sshwsp-font-xs); line-height: 1.5; cursor: pointer; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; animation: sshwsp-toast-in 160ms ease-out; }
`
