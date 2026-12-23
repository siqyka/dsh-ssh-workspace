export default `/* ---- file view: the conversation tab a clicked tree file opens in. The host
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

`
