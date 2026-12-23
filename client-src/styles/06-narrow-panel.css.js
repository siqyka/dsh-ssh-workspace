export default `/* ---- narrow panel ------------------------------------------------------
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
