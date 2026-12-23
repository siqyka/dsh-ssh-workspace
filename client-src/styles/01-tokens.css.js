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
.sshwsp-toast {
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
body:not([data-ds-dark-theme]) .sshwsp-toast {
  --sshwsp-text: var(--dsw-alias-label-primary, #1f2328);
  --sshwsp-muted: var(--dsw-alias-label-secondary, #59636e);
  --sshwsp-faint: var(--dsw-alias-label-tertiary, #6e7781);
  --sshwsp-border: var(--dsw-alias-border-l2, rgba(31, 35, 40, 0.15));
  --sshwsp-border-strong: var(--dsw-alias-border-l3, rgba(31, 35, 40, 0.22));
  --sshwsp-shadow: var(--dsw-elevation-prominent, 0 8px 28px rgba(31, 35, 40, 0.16));
}

.sshwsp { font-family: var(--sshwsp-font); color: var(--sshwsp-text); padding: 0; overflow-y: auto; height: 100%; scrollbar-width: thin; scrollbar-color: var(--sshwsp-track) transparent; container-type: inline-size; container-name: sshwsp-panel; }
`
