export default `
/* =========================================================================
   Token contract
   =========================================================================
   Every rule below this block names a \`--sshwsp-*\` token and nothing else, so
   the palette, the radii, the type scale and the z order each have exactly one
   definition. Before this block the sheet named 32 \`--dsw-*\` tokens 231 times
   and carried 62 raw colour literals; the literals were the fallbacks, which
   meant a token the Host does not publish fell back silently and nobody could
   see it in a grep. Nine of those 32 names were exactly that — see the
   "aliases the Host does not publish" note below.

   The block hangs off a LIST of roots, not one. The panel's root is \`.sshwsp\`,
   but six other roots are portalled to <body> and are therefore NOT
   descendants of it: the three dialog backdrops, the editor panel, the flow
   menu, the inline rename box, and the transfer queue. A token defined only on
   \`.sshwsp\` would leave every one of those with no value at all, and the
   failure is quiet — an undefined token makes the declaration invalid, so the
   property falls back to its initial value rather than to the fallback written
   beside it. Any new portalled root must be added here; the presentation-token
   suite reads the roots out of the source and fails when one is missing.

   Why CSS and not a runtime \`style\` attribute (the way dsh-opencode-go does
   it): attribute selectors already recompute when the Host flips
   \`data-ds-dark-theme\`, so the light layer costs one selector and zero JS. A
   runtime injector would need a call per root, a WeakMap to avoid duplicate
   work, and a MutationObserver to notice the theme change — three moving parts
   for a result the cascade gives for free. */

.sshwsp,
.sshwsp-filepane,
.sshwsp-tokens,
.sshwsp-backdrop,
.sshwsp-editor-panel,
.sshwsp-flowmenu,
.sshwsp-tabtip,
.sshwsp-inline-rename,
.sshwsp-popbackdrop,
.sshwsp-queuepanel,
.sshwsp-toast,
.sshwsp-git-mark {
  /* -- A: follows the Host ------------------------------------------------
 The fallback after each comma is the ONLY place a literal is allowed, and
 it exists so a Host that publishes none of these still draws a legible
 dark panel. Each name here was verified to exist in the installed Host's
 token set; the suite pins the list so a Host upgrade that drops one turns
 red instead of silently falling back. */
  --sshwsp-bg: var(--dsw-alias-bg-base, #0f0f0f);
  --sshwsp-surface: var(--dsw-alias-bg-layer-1, #161616);
  --sshwsp-surface-2: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.06));
  --sshwsp-surface-3: var(--dsw-alias-bg-layer-3, #1a1a1a);
  --sshwsp-border: var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.2));
  --sshwsp-border-strong: var(--dsw-alias-border-l3, rgba(127, 127, 127, 0.25));
  --sshwsp-text: var(--dsw-alias-label-primary, #e0e0e0);
  --sshwsp-muted: var(--dsw-alias-label-secondary, #999);
  --sshwsp-faint: var(--dsw-alias-label-tertiary, #666);
  /* The rule and trash marks in a menu are not body text: the Host paints them
 with its own menu-icon alias, which is lighter than a label in both themes.
 Using --sshwsp-muted here made the marks read one step too dark next to the
 Host's own context menu. */
  --sshwsp-menu-icon: var(--dsw-alias-menu-icon, #999);
  --sshwsp-accent: var(--dsw-alias-button-info-fill, #4a9eff);
  --sshwsp-accent-hover: var(--dsw-alias-button-info-hover, #4a9eff);
  --sshwsp-on-accent: var(--dsw-alias-label-on-color, #fff);
  --sshwsp-danger: var(--dsw-alias-state-error-primary, #ff6b6b);
  --sshwsp-danger-text: var(--dsw-alias-label-error, #e5534b);
  --sshwsp-warn: var(--dsw-alias-state-warn-primary, #fbbf24);
  --sshwsp-warn-text: var(--dsw-alias-state-warn-label, #d9a227);
  --sshwsp-success: var(--dsw-alias-state-success-primary, #4ade80);
  --sshwsp-hover: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.1));
  --sshwsp-active: var(--dsw-alias-interactive-bg-active, rgba(127, 127, 127, 0.16));
  --sshwsp-mask: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.5));
  --sshwsp-shadow: var(--dsw-elevation-prominent, 0 16px 48px rgba(0, 0, 0, 0.4));
  --sshwsp-font: var(--dsw-font-family, system-ui, sans-serif);
  --sshwsp-mono: var(--dsw-font-markdown-code-font-family, monospace);

  /* -- B: derived from A, so they follow the Host for free -----------------
 color-mix rather than a literal keeps these correct under a theme the
 sheet has never seen: they are ratios over whatever --sshwsp-text or
 --sshwsp-accent currently resolve to, not a second palette to maintain. */
  --sshwsp-sunken: color-mix(in srgb, var(--sshwsp-text) 4%, transparent);
  --sshwsp-border-subtle: color-mix(in srgb, var(--sshwsp-text) 10%, transparent);
  /* The host renders markdown with its own palette: a tinted code card, a
 slightly darker header strip, and a tinted inline-code chip. The generic
 surface tokens cannot express these — in the light theme the code card is
 NOT white, it is a gray panel. */
  --sshwsp-html-canvas: var(--dsw-alias-bg-base, #ffffff);
  --sshwsp-md-code-bg: var(--dsw-alias-markdown-code-block, rgba(127, 127, 127, 0.10));
  --sshwsp-md-code-banner: var(--dsw-alias-markdown-code-block-banner, rgba(127, 127, 127, 0.06));
  --sshwsp-md-inline-code: var(--dsw-alias-markdown-inline-code, rgba(127, 127, 127, 0.12));
  /* Fence highlighting. Deliberately built from our own palette rather than the
 host's shiki variables: those are published per theme and a missing one
 would silently drop the colour, and three tones are all a README needs. */
  --sshwsp-md-tok-comment: var(--sshwsp-muted);
  --sshwsp-md-tok-string: var(--sshwsp-success);
  --sshwsp-md-tok-keyword: var(--sshwsp-accent);
  --sshwsp-md-tok-number: var(--sshwsp-warn-text);
  --sshwsp-accent-soft: color-mix(in srgb, var(--sshwsp-accent) 12%, transparent);
  --sshwsp-danger-soft: color-mix(in srgb, var(--sshwsp-danger) 14%, transparent);
  --sshwsp-warn-soft: color-mix(in srgb, var(--sshwsp-warn) 12%, transparent);
  /* The success side of the same three-way split. The panel paints a "ready"
 chip and an enabled power control, and both need a fill AND a hairline: the
 fill alone disappears into a dark card, the hairline alone reads as an
 empty outline. Mixed from the state hue rather than declared, so the light
 layer does not have to grow a seventh override — the mix follows whatever
 the Host's hue does in either theme. */
  --sshwsp-success-soft: color-mix(in srgb, var(--sshwsp-success) 12%, transparent);
  --sshwsp-success-line: color-mix(in srgb, var(--sshwsp-success) 40%, transparent);
  --sshwsp-danger-line: color-mix(in srgb, var(--sshwsp-danger) 40%, transparent);
  --sshwsp-warn-line: color-mix(in srgb, var(--sshwsp-warn) 40%, transparent);
  --sshwsp-track: color-mix(in srgb, var(--sshwsp-text) 18%, transparent);
  --sshwsp-selection: color-mix(in srgb, var(--sshwsp-accent) 28%, transparent);
  /* The open/closed caret of every dropdown. The Host draws its own composer
 select with this exact 12px chevron in this exact grey, in both palettes,
 and a data URI cannot read a custom property — so this is the one literal
 the sheet cannot route through a fallback. Naming it here is what lets a
 theme (or a Host upgrade that publishes a caret) override it in one place. */
  --sshwsp-chevron: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%2381858C' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  /* The Host's form controls hairline. --sshwsp-border-strong is the l3
 alias, one step heavier than the edge the Host puts on an input. */
  --sshwsp-border-l4: var(--dsw-alias-border-l4, rgba(127, 127, 127, 0.16));

  /* -- C: our own scale ---------------------------------------------------
 The Host publishes radii, a focus ring and a type scale; the sheet used
 none of them and hand-wrote 9 radii, 8 font sizes, 44 padding shorthands
 and 8 z-index values. These map onto the Host's where it has a name and
 fall back to the value the sheet already used, so adopting them changes
 nothing visually until a rule is switched over. */
  --sshwsp-radius-xs: var(--dsw-radius-xs, 4px);
  --sshwsp-radius-sm: var(--dsw-radius-sm, 8px);
  --sshwsp-radius-md: var(--dsw-radius-md, 12px);
  /* The Host rounds a floating menu's own sheet with radius-lg, not radius-md:
 the sheet is large enough that the smaller radius reads as a sharp corner
 against a menu the Host drew itself. */
  --sshwsp-radius-lg: var(--dsw-radius-lg, 16px);
  --sshwsp-radius-pill: 999px;
  --sshwsp-radius-round: 50%;
  /* A surface that fills its parent has no corner of its own to round: the
 conversation file tab and the code well inside it both butt against the
 Host's edges, and a radius there would carve a notch out of the seam. */
  --sshwsp-radius-none: 0;
  /* A tab is rounded on its top two corners only; the bottom edge meets the
 surface it sits on, so rounding it there would draw a visible seam. */
  --sshwsp-radius-tab: var(--dsw-radius-sm, 6px) var(--dsw-radius-sm, 6px) 0 0;
  --sshwsp-focus-width: var(--dsw-focus-ring-width, 2px);
  /* A dense tree row gets an INSET ring, and 2px of inset ring on a 24px row
 eats the glyph. One pixel is a deliberate second weight, not a leftover. */
  --sshwsp-focus-width-thin: 1px;
  --sshwsp-focus-offset: 2px;
  --sshwsp-font-2xs: var(--dsw-font-xxxs-11-font-size, 11px);
  --sshwsp-font-xs: var(--dsw-font-xxs-12-font-size, 12px);
  --sshwsp-font-sm: var(--dsw-font-xs-13-font-size, 13px);
  --sshwsp-font-md: var(--dsw-font-s-14-font-size, 14px);
  --sshwsp-font-lg: var(--dsw-font-m-18-font-size, 18px);
  --sshwsp-space-1: 2px;
  --sshwsp-space-2: 4px;
  --sshwsp-space-3: 6px;
  --sshwsp-space-4: 8px;
  --sshwsp-space-5: 12px;
  --sshwsp-space-6: 16px;
  /* The z scale keeps the order the sheet already relied on: the host tree's
 overlay below every dialog, a backdrop below the surface it dims, and
 menus above the dialog that opened them. */
  --sshwsp-z-base: 0;
  --sshwsp-z-raised: 1;
  --sshwsp-z-overlay: 40;
  --sshwsp-z-mask: 100;
  --sshwsp-z-dialog: 200;
  --sshwsp-z-menu: 300;
  --sshwsp-z-nested: 1300;
}

/* The light layer overrides ONLY what the Host's own light palette cannot
   supply. Everything else is already a --dsw-* alias, and the Host swaps those
   itself when the theme flips; re-declaring them here would be the "second
   theme" the UI guide rules out. The property that matters is the selector:
   \`body:not([data-ds-dark-theme])\` is the Host's own signal (a boolean
   attribute it sets from the active colour scheme), so no observer is needed
   and no preference query is consulted behind the Host's back. */
body:not([data-ds-dark-theme]) .sshwsp,
body:not([data-ds-dark-theme]) .sshwsp-filepane,
body:not([data-ds-dark-theme]) .sshwsp-tokens,
body:not([data-ds-dark-theme]) .sshwsp-backdrop,
body:not([data-ds-dark-theme]) .sshwsp-editor-panel,
body:not([data-ds-dark-theme]) .sshwsp-flowmenu,
body:not([data-ds-dark-theme]) .sshwsp-inline-rename,
body:not([data-ds-dark-theme]) .sshwsp-popbackdrop,
body:not([data-ds-dark-theme]) .sshwsp-queuepanel,
body:not([data-ds-dark-theme]) .sshwsp-toast,
body:not([data-ds-dark-theme]) .sshwsp-git-mark {
  --sshwsp-text: var(--dsw-alias-label-primary, #1f2328);
  --sshwsp-muted: var(--dsw-alias-label-secondary, #59636e);
  --sshwsp-faint: var(--dsw-alias-label-tertiary, #6e7781);
  --sshwsp-border: var(--dsw-alias-border-l2, rgba(31, 35, 40, 0.15));
  --sshwsp-border-strong: var(--dsw-alias-border-l3, rgba(31, 35, 40, 0.22));
  --sshwsp-shadow: var(--dsw-elevation-prominent, 0 8px 28px rgba(31, 35, 40, 0.16));
}

.sshwsp { font-family: var(--sshwsp-font); color: var(--sshwsp-text); padding: 0; overflow-y: auto; height: 100%; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; container-type: inline-size; container-name: sshwsp-panel; }
/* The page column. The panel used to paint edge to edge, which reads as a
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
/* Basis 260px, not auto: an auto base takes the note's unwrapped max-content
   width, so a 70-char note plus 5 no-shrink buttons exceeds the card row and
   wraps the whole button group onto an empty second line. With a 260px base the
   info column gives up width first (the note wraps inside it) and buttons stay
   bottom-right in the same row, wrapping below only when the panel is narrow. */
.sshwsp-host-info { flex: 1 1 260px; min-width: 0; }
/* The last-used stamp plus the "connect on startup" switch share the card's
   top-right corner, so the alias reserves the combined width; the narrow
   layout moves that pair back into the flow and drops this padding. */
.sshwsp-host-alias { font-weight: 600; font-size: var(--sshwsp-font-md); display: flex; align-items: center; gap: 8px; padding-right: 290px; }
.sshwsp-host-addr { margin-top: 4px; font-size: var(--sshwsp-font-xs); color: var(--sshwsp-muted); font-family: var(--sshwsp-mono); }
.sshwsp-host-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-faint); margin-top: 6px; font-variant-numeric: tabular-nums; }
.sshwsp-host-desc { font-size: var(--sshwsp-font-xs); color: var(--sshwsp-muted); margin-top: 6px; overflow-wrap: anywhere; }
.sshwsp-host-card-addr { flex-wrap: wrap; row-gap: 4px; column-gap: 8px; }
.sshwsp-host-jump {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  max-width: 100%;
  padding: 1px 8px;
  border-radius: var(--sshwsp-radius-pill);
  font-size: var(--sshwsp-font-2xs);
  line-height: 1.5;
  color: var(--sshwsp-accent);
  background: var(--sshwsp-accent-soft);
  overflow-wrap: anywhere;
}
.sshwsp-host-tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.sshwsp-host-lastused { font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-faint); margin-top: 0; white-space: nowrap; font-variant-numeric: tabular-nums; }
.sshwsp-host-auto-row { position: absolute; top: 9px; right: 11px; display: inline-flex; align-items: center; gap: 10px; }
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
.sshwsp-host-actions { display: flex; gap: 8px; flex-shrink: 0; max-width: 100%; flex-wrap: wrap; justify-content: flex-end; align-self: flex-end; margin-left: auto; }
.sshwsp-host-confirm { flex-basis: 100%; display: flex; align-items: center; gap: 8px; border-top: 1px solid var(--sshwsp-border-subtle); padding-top: 8px; }
.sshwsp-host-confirm span { flex: 1; font-size: var(--sshwsp-font-xs); color: var(--sshwsp-faint); }
.sshwsp-section-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 22px 0 10px; }
.sshwsp-section-head h3 { margin: 0; }
/* Separate the host list and the port-forward block on the hosts tab: a
   hairline plus generous breathing room reads as two zones, not one list. */
.sshwsp-hosts-forwards { margin-top: 60px; padding-top: 14px; border-top: 1px solid var(--sshwsp-border-subtle); }
.sshwsp-hosts-forwards .sshwsp-section-head:first-child { margin-top: 0; }
/* The report title carries the verdict dot. inline-flex so the dot sits on
   the text's optical centre rather than its baseline, and the gap keeps it
   from touching the last glyph. */
.sshwsp-report-title { display: inline-flex; align-items: center; gap: 7px; }
.sshwsp-diagnosis { display: flex; flex-direction: column; gap: 6px; margin: 0 0 12px; }
.sshwsp-diagnosis-row { display: flex; align-items: baseline; flex-wrap: nowrap; gap: 8px; font-size: var(--sshwsp-font-xs); line-height: 1.5; }
.sshwsp-diagnosis-row > .sshwsp-status { flex: none; white-space: nowrap; }
.sshwsp-diagnosis-row > .sshwsp-entry-meta { flex: none; max-width: 120px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sshwsp-diagnosis-detail { flex: 1; min-width: 0; overflow-wrap: anywhere; color: var(--sshwsp-muted); }
.sshwsp-diagnosis-row > .sshwsp-btn { flex: none; margin-left: auto; }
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
/* Inline text link for clickable status text (e.g. 「待确认指纹」): underline
   only, no button chrome; the colour still comes from the state class beside it. */
.sshwsp-linktext { background: none; border: 0; padding: 0; margin: 0; font: inherit; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
/* A status chip that doubles as a link keeps the chip's small type: the
   font: inherit above would otherwise take the row's larger body size. */
.sshwsp-status.sshwsp-linktext { font-size: var(--sshwsp-font-2xs); }
.sshwsp-linktext:hover { color: var(--sshwsp-accent); }
.sshwsp-linktext:focus-visible { outline: var(--sshwsp-focus-width) solid var(--sshwsp-accent); outline-offset: var(--sshwsp-focus-offset); border-radius: var(--sshwsp-radius-xs); }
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
.sshwsp-path-note { margin: 4px 0 6px; font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-faint); line-height: 1.55; font-family: var(--sshwsp-mono); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.sshwsp-path-note-right { text-align: right; }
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
/* The toast root is focusable (tabIndex 0) and a click on it dismisses, so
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
   two port boxes stay pinned to what a 7-digit port needs; the inputs stay
   packed left while the save button sits at the far right of the row
   (margin-left: auto). flex-wrap is the escape valve on a narrow panel —
   the row breaks rather than crushing the alias into an ellipsis.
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
.sshwsp-forward-new .sshwsp-forward-save { margin-left: auto; }
/* The spinner steals ~15px of the box and pushes the placeholder into an
   ellipsis. A port is typed, not stepped (min/max/validation still apply):
   drop it. */
.sshwsp-forward-new .sshwsp-input-port::-webkit-outer-spin-button,
.sshwsp-forward-new .sshwsp-input-port::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
.sshwsp-forward-edit { width: 100%; margin: 0; }
.sshwsp-forward-edit .sshwsp-input { flex: 0 1 136px; width: 136px; min-width: 96px; max-width: 136px; }
.sshwsp-forward-edit .sshwsp-input-port { flex: 0 0 88px; width: 88px; }
.sshwsp-forward-edit-tag { flex: 0 0 auto; font-size: var(--sshwsp-font-2xs); color: var(--sshwsp-faint); white-space: nowrap; }
.sshwsp-forward-edit-arrow { flex: 0 0 auto; color: var(--sshwsp-faint); }
/* Status chip plus Save/Cancel sit as one right-aligned group; margin-left:auto
   keeps them at the row's right edge on a shared line and on a wrapped line. */
.sshwsp-forward-edit-tail { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px; margin-left: auto; flex-shrink: 0; }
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
.sshwsp-check.sshwsp-host-autoconnect { position: static; display: inline-flex; flex-direction: row; align-items: center; justify-content: flex-start; gap: 7px; padding: 4px 8px; border: 1px solid var(--sshwsp-border); border-radius: var(--sshwsp-radius-sm); background: var(--sshwsp-surface); white-space: nowrap; }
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
.sshwsp-dot-off { background: var(--sshwsp-muted); }
.sshwsp-error { color: var(--sshwsp-danger); font-size: var(--sshwsp-font-xs); margin-top: 4px; }
.sshwsp-failure-detail-text { margin: 0; max-height: 50vh; overflow: auto; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-xs); line-height: 1.55; color: var(--sshwsp-text); user-select: text; cursor: text; }
.sshwsp-backdrop { position: fixed; inset: 0; background: var(--sshwsp-mask); display: flex; align-items: center; justify-content: center; z-index: var(--sshwsp-z-mask); animation: sshwsp-fade-in 120ms ease-out; }
/* Opened from inside a host Modal (host modal root layer is 1000) and
   portalled to body alongside it: without this layer the host backdrop and
   dialog paint over our dialog. Above host menus, below host alert tiers. */
.sshwsp-backdrop-nested { z-index: var(--sshwsp-z-nested); }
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
/* File-tree Git status badges. The host's row accessory has no slot, so the
   mark is our own span inserted beside the row action. It never shrinks or
   pushes the filename; colour stays on the existing semantic tokens. */
.sshwsp-git-mark { flex: none; display: inline-flex; align-items: center; justify-content: center; min-width: 1.25em; margin-left: 4px; font-family: var(--sshwsp-mono); font-size: var(--sshwsp-font-2xs); font-weight: 600; line-height: 1; text-align: right; pointer-events: auto; user-select: none; }
.sshwsp-git-mark-modified { color: var(--sshwsp-accent); }
.sshwsp-git-mark-added, .sshwsp-git-mark-untracked { color: var(--sshwsp-success); }
.sshwsp-git-mark-deleted, .sshwsp-git-mark-conflict { color: var(--sshwsp-danger); }
.sshwsp-git-mark-renamed { color: var(--sshwsp-warn); }
.sshwsp-dialog-footer { padding: 12px 20px; border-top: 1px solid var(--sshwsp-border-strong); display: flex; justify-content: flex-end; gap: 8px; }
`
