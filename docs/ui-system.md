# Sangam UI system

Sangam uses one visual grammar across the workbench, both sidebars, settings,
activity, menus, and embedded Pierre components. A dark navigation rail and a
light inspector rail are valid theme roles; they must still share typography,
spacing, control dimensions, and component anatomy. For the condensed contract
and product principles, see [DESIGN.md](../DESIGN.md) and
[PRODUCT.md](../PRODUCT.md).

The interface should feel quiet, dense, and obvious. Use whitespace to separate
regions, one-pixel borders to show structure, and color to communicate selection
or status. Do not wrap every group in a raised card. A card is appropriate only
when its contents are one distinct task, such as choosing a theme or resolving a
conflict.

## Typography

- `--font-ui`: all application chrome, controls, navigation, labels, and menus.
- `--font-display`: document titles, rendered Markdown headings, and major display headings only.
- `--font-mono`: editor content, diffs, paths, identifiers, shortcuts, and code.
- `--text-meta` (11px): timestamps, IDs, secondary descriptions, and badges.
- `--text-label` (12px): section labels and field labels.
- `--text-control` (13px): buttons, inputs, tabs, menu items, and tree rows.
- `--text-body` (14px): primary UI values and descriptions.
- `--text-editor` (14px): editable document content.
- `--text-display-sm` (22 to 31 px, fluid): document route headers in normal and split modes.
- `--text-display` (36 to 64 px, fluid): full-page heroes such as the welcome and publication pages.

Interactive text must not be smaller than `--text-control` (13px). New styles must use
these semantic tokens instead of hard-coded font sizes. Raw `px`, `rem`, and `clamp()`
font sizes are rejected by lint outside `tokens.css`; the one sanctioned exception is
the relative `0.9em` on inline code inside rendered Markdown, which tracks its parent
text size. Icon tokens use `rem` so icons scale with the user's root font size.

Labels and badges render sentence case in the shared `--font-ui`: no
`text-transform: uppercase` or `capitalize` in application chrome, no positive
letter-spacing tracking on label text, and no decorative eyebrows above headings
that restate what the heading already says. Case belongs in the string itself,
so "missing credential" never becomes "Missing Credential" at render time.
Section labels use `.section-label` (muted, `--text-label`) and appear only where
the section has no other name.

### Typography preferences

Settings > Appearance > Typography lets each browser choose the interface font
(`data-ui-font`), interface density (`data-ui-density`), and editor text size
(`data-editor-size`). There is no separate code-font choice: the interface font
applies to all chrome and the editor keeps the shared mono stack for alignment.
The choices are stored with the other workspace preferences in `localStorage`
and applied as `data-*` attributes on `<html>` by an external bootstrap script
in `index.html` before first paint, so there is no flash of the default type.
The override blocks live in `tokens.css` next to the defaults and are the only
place raw font values are allowed. Density multiplies the chrome text tokens;
it never scales `--text-editor`, which has its own control. Touch targets stay
at least `--control-touch` tall in every density.

### Theme picker and contrast

Settings > Appearance > Theme lists 16 built-in palettes: the original Midnight,
River, Parchment, and Cobalt, plus dark and light variants of Cobalt Ink, Moss,
Ember, Lagoon, Plum, and Brass. A Dark/Light/All switch filters the cards.
Each card renders its real colors and its text contrast ratio.

Contrast drives the palettes. Each palette uses one hue, and its neutrals carry
a small tint of it. Body, muted, and sidebar text must reach 4.5:1 and the
accent 3:1 against the surface, using the WCAG 2 ratio. The contrast report
under the grid checks the active theme against these rules. The Create theme
editor shows the same report live for custom colors. `themeContrastChecks` in
`theme.tsx` holds the rules. `themeMode` reports whether a theme is dark,
including custom themes, so code blocks and diffs follow the theme.

Add a palette with a `data-theme` block in `tokens.css`, entries in `themeIds`,
`baseThemeColors`, and `themes` in `theme.tsx`, and its id in
`typography-bootstrap.js`.

### Create theme

Settings > Appearance > Create theme asks for two colors: a background and an
accent. `deriveThemeColors` builds the rest. The background decides dark or
light. Surfaces, text, muted text, sidebar, and sidebar text follow from it. The
accent and muted text move just far enough to reach the contrast rules. A new
theme starts from the theme in use, and the whole workspace previews it live.
"Fine-tune other colors" exposes the derived roles for manual edits; picking a
background or accent again regenerates them. Themes export and import as JSON.

Custom themes are stored in the workspace preferences as `customThemes` and
applied before first paint: `data-theme` is set to the base palette (`midnight`
for dark, `river` for light) while each color role is injected as an inline
custom property on `<html>`, with `--accent-soft` and a luminance-derived
`--accent-text` derived from the accent. Custom themes appear as cards in the
Theme grid under their Dark or Light switch and are browser-scoped like the rest
of Appearance.

## Dimensions

- Spacing uses `--space-1` through `--space-5`: 4, 8, 12, 16, and 24px.
- Standard controls use `--control-height` (32px).
- Deliberately compact controls use `--control-compact` (28px).
- Controls use `--radius-control` (6px).
- Panels and popovers use `--radius-panel` (8px).
- Badges and status pills use `--radius-pill`.

## Icons

Lucide icons in application chrome use one semantic size role. Set the `size`
prop to the matching CSS custom property. Do not use a raw number.

- `--icon-detail` (12px): status markers and secondary indicators.
- `--icon-inline` (14px): icons paired with text in buttons, menus, badges, and compact rows.
- `--icon-control` (16px): icon-only buttons, navigation controls, search fields, and rail controls.
- `--icon-section` (18px): settings sections and other section-level identifiers.
- `--icon-page` (24px): route headers and intentional empty-state illustrations.

The icon role does not set the interactive target. Keep icon-only controls on
`--control-height`, `--control-compact`, or `--control-touch` as required. These
roles do not apply to the Sangam logo, document SVG, Mermaid output, PDF content,
PDF overlays, or embedded component internals.

## Rails

Both sidebars use the shared `ui-rail` and `ui-rail-header` anatomy. Use
`ui-rail--inverse` for dark navigation surfaces and `ui-rail--surface` for light
inspection surfaces. Rail-specific CSS may change layout or color, but must not
introduce a new type scale, control height, or radius system.

The document inspector rail supports continuous resizing between 290px and
720px. Embedded tools such as compact ChatKit must reflow inside
`.inspector-chat-surface` across the entire supported rail width without
overflowing the rail or producing page-level horizontal scrollbars.

## Workspace tabs

Open-document tabs in an editor group use equal-width fluid distribution:

- Open tabs share available width equally up to the maximum width (220px).
- When space is constrained, tabs shrink together down to the minimum width
  (118px). Below that threshold, the tab strip enables horizontal scrolling
  while keeping tab widths uniform.
- Pinned tabs use the same outer width as unpinned tabs.
- Hovering or focusing close controls never causes layout shift or tab width
  changes.
- Activating an offscreen tab via pointer, keyboard navigation, route
  restoration, or tab reopen scrolls the active tab into view.

## Workspace home and layouts

Home gives the selected project a compact ongoing-work area. It shows the active
draft's body excerpt, saved source context, categorized references and the next
action. The project picker remains reachable for empty projects and the selected
project is remembered in the browser. Project items in **Since your last visit**
are separate from workspace attention. Stale proposals are labeled separately from pending changes. Source
updates compare the membership's pinned revision with the current head.

Projects use the same quiet rows, controls and state messages as the rest of the
workspace. The ordinary Markdown purpose brief is distinct from the active draft.
Saved layouts restore the selected group and tab, split ratios, PDF pages and the
attached conversation. Project URLs preserve the selected project on reload.
See [Projects and ongoing work](projects.md) for the workflow and API contract.

Project Home shows one **Since your last visit** panel and a **Reviews** section.
Both use a header row followed by bordered list rows with a `scope-badge` for the
item kind or status. Starting a review uses the shared project dialog. Do not add
a second attention section for the same items.
See [Persistent project reviews](project-assignments.md) for control and recovery
semantics. In the review inbox, a stale proposal owns its recovery in one warning
panel: compare edits, request a revision and fresh-candidate status.

The Home route uses the persisted workbench tabs to show up to four recently
open documents and up to four pinned documents. It removes stale and duplicate
tabs before rendering either list. If no persisted tab is available, Home uses
the server document list under **Recently active** and does not label that list
as recently opened.

Home keeps creation in one **New document** menu with Markdown and HTML choices.
Capture belongs to the **Inbox** header. Search stays in the workspace sidebar
and command palette, and global navigation stays in the sidebar. Keep these
controls out of a second Home action strip so ongoing work and recent documents
remain the focus.

New documents open in Edit mode. The document inspector provides three layout
presets:

- **Writing** selects Edit mode beside project sources, related notes, and citations in the right rail.
- **Research** selects Split mode beside research tools and evidence capture.
- **Review** selects Preview mode beside revision comparison history and supporting evidence.

## Search, saved views, and capture

Sidebar search shows each result's located passages: where the match is (heading
and line, PDF page, or annotation), why it matched, and the snippet with matched
words marked. Selecting a passage opens the editor on the matched word, the
preview on the matching block, or the PDF on the page. Type, sort, and tag
filters sit under the query. **Save view** stores the query and filters on the
server, so saved views follow you across devices; they re-run the search when
opened and appear in the search panel and on Home.

**Capture** (Home or the command palette) is the one intake flow for pasted
text, Markdown, links, PDFs, images, and Markdown or HTML files. Every capture
becomes an ordinary file in the `inbox/` folder; choosing a project also adds it
as a source. Links are saved with their source and capture date and are not
fetched. The Home **Inbox** lists those files with their import state and a
retry for failed PDF text extraction. Organize later with the location control.

## Publication status

The document header shows **Published** when readers see the saved draft and
**Published version differs** when they see an earlier revision. The latter opens
the exact comparison in History. The inspector's **Publish saved draft** is the
only way to change what readers see; slug and access changes keep the pinned
revision.

## Editor formatting and selection

In Markdown, Mod+B, Mod+I, and Mod+E toggle bold, italic, and inline code. Mod+K
stays the command palette. Selecting text in the editor shows the selection
toolbar with formatting, link, Keep as evidence, Ask, and copy actions; Ask
saves the draft first so chat reads the selected passage. Pasting, dropping, or
choosing an image stores it in the shared `attachments/` folder and inserts a
root-relative Markdown image (`/attachments/...`) that survives moving the
document.

## Review and document organization

The **Review changes** route lists pending and stale agent proposals. Each card
shows the target revision, a contextual diff, and Apply or Dismiss actions. A
recorded turn context can add a source document, source revision, selected
passage, PDF page, and annotation link. The inbox shows recorded turn context
separately from cited supporting passages. Each proposal run records up to 50
retrieved source references, including reads after proposal creation, and shows
when references were omitted. Up to 20 supporting citations are validated against
exact authorized revisions. Retrieval alone does not establish claim support.
Legacy proposals say that no source evidence was recorded. If a recorded
source is deleted or no longer readable, the inbox says that the evidence is
unavailable and hides the stored source details.

Document properties let you create and apply a tag without leaving the
document. Enter a name and color, select the new tag, then choose **Save tags**.
Use Settings for workspace-wide tag management.

## Chat context controls

Instructions and saved facts open in the shared bounded Chat context dialog.
Active task context uses a third tab in that dialog and stays collapsed on the
chat page. Corrections and source excerpts expand only on explicit action, and a
source-message link opens the exact source directly.

- Separate keyboard-accessible tabs keep instruction editors separate from fact
  management.
- Closing the dialog with the close button, Escape, or backdrop preserves drafts
  while the chat component remains mounted (drafts do not survive a page reload).
  Discard resets a draft to the revision it started from, and switching threads
  clears local task drafts.
- Saved facts open with compact previews. Open an editor when you need to change
  a fact.
- Background refreshes never overwrite a dirty draft or advance its expected
  revision. **Reload saved values** is an explicit recovery action.
- Routine status messages use compact anatomy and success notices can be
  dismissed. Closing context controls never denies an approval, forgets a fact,
  or deletes a conversation. Pending approvals stay visible in review controls,
  and completed actions stay in collapsed history.

## Interaction states

Every interactive surface must define the states that apply to it. Reuse the
shared button, field, row, tab, badge, and `StateMessage` anatomy before creating
a local variant.

- **Rest and hover:** the default state stays visually quiet; hover adds only
  enough contrast to show that the item is interactive. Guard pointer-only
  `:hover` rules inside `@media (hover: hover) and (pointer: fine)` so touch
  devices do not show sticky hover states; keep `:focus-visible`, `.active`,
  `[aria-selected="true"]`, and `[aria-expanded="true"]` unconditional.
- **Focus:** keyboard focus uses the shared focus ring and is never conveyed by
  color alone. Destination focus may use a short pulse when reduced motion is
  not requested.
- **Active and selected:** selection uses one recipe everywhere: a quiet accent
  fill with full-strength text, and nothing else. No edge strips, no accent
  borders, no accent underlines. The fill is `--accent-soft` on ordinary
  surfaces and `color-mix(in srgb, var(--accent) 16%, var(--sidebar))` on
  inverse rails. Editor tabs are the one exception: the active tab takes the
  content surface color so it reads as part of the page below it. Accent
  belongs to primary actions, links, and focus rings, not to selection
  decoration. Secondary buttons stay neutral: `--line` border, `--surface`
  background, `--text` label. Use `aria-current`, `aria-selected`,
  `aria-pressed`, or the appropriate native state at the same time.
- **Pending and saving:** keep the current value visible and label the work in
  progress. Disable only the action that cannot safely be repeated.
- **Success:** confirm completion near the action. Do not leave a permanent
  success banner for routine autosaves.
- **Empty:** say what is absent and offer the most useful next action when one
  exists.
- **Error and conflict:** explain what failed, preserve the user's work, and
  offer retry, close, or resolution controls. Never replace real data with a
  successful-looking fallback.
- **Offline and stale:** retain readable local state and mark freshness
  explicitly. The workspace rail owns global refresh and connectivity status.
- **Disabled:** use the shared disabled treatment and keep the label readable.
- **Narrow and touch:** reflow instead of clipping. Coarse-pointer targets must
  be at least `--control-touch` tall, and form inputs must use
  `--text-input-mobile` (16px) on narrow or coarse-pointer viewports to prevent
  mobile Safari auto-zoom.

Use `StateMessage` for loading, empty, error, success, and offline messages on
utility routes and recoverable workbench surfaces. Use compact mode inside a
row or panel; use the standard mode when the state replaces the page content.

Failed writes say what to do next. Pass the error to `writeFailureMessage` with
a fallback that names what failed. It adds "reload" for a conflict and
"could not be reached" when offline, using the `kind` that `ApiError` derives from
the response. Show the result in a compact `StateMessage` so assistive
technology announces it. Keep an action menu open until its action succeeds,
otherwise the error has nowhere to appear.

## Motion

Motion in Sangam is restrained, functional, and semantic. It exists to explain state
and spatial relationships rather than decorate the workbench. If removing motion loses
no information, keep it subtle or omit it.

### Principles

1. **Motion explains a state or spatial relationship:** It clarifies where a panel
   or menu came from, which tab became active, whether work is running/complete/failed,
   or how expanded content relates to its trigger. Portaled popovers (`ActionMenu` and
   `ActionDialog`) expose `data-side` (`top` / `bottom`) and `data-align` (`left` /
   `right`) so `transform-origin` matches the trigger corner.
2. **Immediate interaction results:** Animation must not delay input readiness,
   keyboard focus, navigation, saving, approvals, or error recovery.
3. **Composite performance:** Large surfaces animate using `transform` and `opacity`
   to avoid triggering layout recalculations on every frame.
4. **Direct pointer response:** User-driven resizing on desktop split handles has
   direct response with zero easing between the pointer and the rail position.
5. **Geometry preservation:** A moving indicator or active state must preserve the
   control's geometry. Hover, focus, selection, and dirty status must not resize tabs or rows.
6. **Paired entry and exit:** An overlay that enters from an edge or origin pairs
   with an intuitive reverse action, backdrop click, Escape key dismiss, and focus return.
7. **Active work representation:** Loading animation runs during real asynchronous
   work and stops immediately when work completes, fails, or unmounts.
8. **Reduced-motion and reduced-transparency parity:** `prefers-reduced-motion: reduce`
   strips travel, scale, blur, and infinite animation while keeping final states (open,
   selected, success, error) fully visible and functional without delay.
   `prefers-reduced-transparency: reduce` removes `backdrop-filter` blur on dialog and
   drawer backdrops while keeping contrast intact.
9. **No document content animation:** Document text and code surfaces do not animate
   merely because adjacent application chrome changed.
10. **ChatKit boundary:** ChatKit owns motion inside its iframe; Sangam owns the
    surrounding host chrome, proposals, context banner, and tool status.

### Tokens

- `--motion-none` (0ms): immediate exit/reset transitions and focus-revealed tooltips.
- `--motion-instant` (80ms): instant feedback, micro-interactions, and brief delays.
- `--motion-fast` (120ms): tooltips, split handle feedback, badges, and small menu popovers.
- `--motion-control` (160ms): standard buttons, inputs, tabs, and interactive state transitions.
- `--motion-panel` (220ms): drawers, dialog overlays, command palette, and bottom sheets.
- `--motion-tooltip-delay` (400ms, reduced to `0.01ms` under reduced motion): pointer hover delay before revealing rail tooltips.
- `--ease-ui-out` (`cubic-bezier(0.16, 1, 0.3, 1)`): standard decelerating curve for natural entries and overlays.
- `--ease-ui-in-out` (`cubic-bezier(0.4, 0, 0.2, 1)`): smooth balanced curve for continuous element transitions.
- `--transition-fast` (`var(--motion-control) var(--ease-ui-out)`): compatibility alias for legacy controls.

### Implementation and dependencies

CSS custom properties, CSS transitions, and `@keyframes` are sufficient for Sangam's
workbench interactions. Do not install external motion libraries without concrete evidence
that platform CSS and standard Web APIs are inadequate, including bundle impact and
performance benchmarks.

### Prohibited patterns

- Raw millisecond durations or custom `cubic-bezier()` curves defined outside `tokens.css`.
- Bouncy, elastic, or overshooting transforms that distract from content.
- `transition: all` or animated dimensions (`width`, `height`) during drag/resize interactions.
- Unbounded or unconstrained infinite animations when no work is active.

## Settings

Settings is a dedicated task surface inside the shared application chrome. The
existing workspace sidebar becomes route-aware: Settings replaces Files/Search
and the tree inside the same inverse rail. The container, persisted width,
resize handle, shared header, and drawer behavior do not change. Settings never
adds a second adjacent rail.

- The rail provides six stable categories and search across every setting.
- Search results name both the setting and its category.
- Arrow keys move through results; Enter opens the category and focuses the
  exact destination row.
- Each setting row owns a stable destination ID and keyboard focus target.
- A full-width Back action and Escape return to the preceding workspace route.
- Theme choices preview the real sidebar, editor, inspector, and focus colors;
  decorative swatches alone are not sufficient.
- On narrow and touch screens, Settings uses the existing sidebar drawer. The
  content remains free of page-level horizontal scrolling.

The workspace sidebar footer contains six labeled destinations in a two-column
grid: Projects, Chat, Review, Publications, Trash, and Settings. Each shows its
icon and a visible label; the accessible name contains the visible label (for
example "Workspace chat" for Chat). Do not return to icon-only destinations or
hover-only tooltips. Operational tools belong under Settings:
Agent activity under Agents & access; Reconciliation, Backups, and configured
Karakeep imports under Operations. Their direct URLs remain valid and the
command palette keeps them discoverable.

Agents & access has separate MCP setup and Agent tokens panels. Agent tokens
begins with a compact server-backed health summary. The Settings category shows
an attention count only for current access conditions. The searchable Agent
activity destination opens `/activity`.

Activity has URL-persisted Insights and Activity views. Insights puts recent
problems before server-computed totals and keeps changed, read, and problem
document measures separate. Activity groups immutable events only by
`operation_id`, calls the group an operation, and retains explicit pagination.
Narrow layouts disclose filters, and touch layouts keep controls at least 44px
tall without creating page-level horizontal scrolling.

## Freshness and recovery

React Query owns server freshness. Queries become stale after 15 seconds and
refresh when the window regains focus or connectivity. The workspace footer is
quiet while healthy and idle. It appears only for exceptional or active states:
an active refresh count, `Offline`, or unresolved reconciliation conflicts.
Connectivity and query activity must never be described as workspace sync;
workspace integrity means unresolved differences between canonical data and
materialized files.

Persisted browser state may outlive a workspace database. If a saved tab points
to a missing document, show a specific recovery state with **Retry** and
**Close stale tab**. Do not strand the editor behind a generic error.

## File tree labels

File and folder labels in the workspace tree use one LTR text run with standard
end ellipsis (`text-overflow: ellipsis`). Sangam does not use middle truncation
or RTL layout for file extensions.

- `aria-label` holds the full file or folder name. Counted rows include the
  visible count in their computed accessible name through `aria-labelledby`.
- The visible label is rendered via a `::after` pseudo-element reading
  `attr(aria-label)`. Do not cache a second label in component state, DOM data
  attributes, or mutation observers.
- The label yields space to the decoration, git, and action lanes without
  overlap. Decoration, git, and action sections use `order: 1` to stay after
  the pseudo-element.
- Rename mode (F2) hides the pseudo-element and restores Pierre's native
  content section, keeping the rename input visible and focused.
- Pierre's `MiddleTruncate` content section is hidden via `display: none` on
  `[data-item-section="content"]`, guarded by `:not(:has([data-item-rename-input]))`.
- Overrides live in the `unsafeCSS` boundary of `FileExplorer.tsx`; upstream
  `pierrecomputer/pierre#939` (tracked in Sangam issue #587) is the removal
  condition.
- Folder and draft counts remain visible in the decoration lane.
  `frontend/patches/@pierre__trees@1.0.0-beta.5.patch` adds the optional
  `includeInLabel` decoration property to Pierre's renderer and type declarations.
  When supplied, `aria-labelledby` references the row itself and its decoration.
  The self-reference uses the row's existing `aria-label`, so counts join the
  accessible name without duplicating the visible label. The renderer keeps IDs
  distinct for flow, sticky, and parked rows. This needs no observers or cached
  labels. Remove the patch when Pierre provides an equivalent public API. The
  patch is pinned to beta.5; check upstream support and rerun the accessible-name
  tests before upgrading.
- Changes to tree label rendering require desktop, breakpoint, and true
  touch-mobile browser coverage.

## Embedded components

Pierre Trees and Diffs receive the same font stacks, sizes, and radii through
their CSS custom-property APIs. Overrides belong in `ui-system.css` so embedded
components remain synchronized with native Sangam controls.

## Adding UI

1. Pick the semantic text role before writing a selector.
2. Use the shared spacing, control, and radius tokens.
3. Reuse existing rail, tab, field, button, row, badge, or menu behavior.
4. Add new tokens only when the role is genuinely absent, not to match a single mockup.
5. Check every theme and both desktop and narrow layouts before merging.
6. Give every class name you put in a component a stylesheet rule. A class with no rule
   does nothing, so a button that relies on it renders unstyled. The UI system check
   fails on such classes; `frontend/scripts/ui-system-unstyled-classes.txt` lists the
   structural hooks that predate the check and must not grow.
7. Paths and identifiers use `--font-mono` and keep their exact case. Never uppercase them.

## Verification and screenshots

Run the fast frontend gate while working (formatting, build, Oxlint + ESLint +
UI-system token checks, and Vitest):

```sh
just test-frontend
```

Before merging an interaction or layout change, run the Playwright browser
suite. It starts an isolated Sangam instance, seeds real API data, checks the
primary routes with axe, and covers desktop, narrow desktop at 390 px, and touch-mobile
layouts:

```sh
just test-e2e
```

After `just format`, `just test`, and `just test-e2e` pass, refresh the verified
screenshot assets and visually inspect every updated PNG before committing.

```sh
just update-screenshots
```

This writes `docs/assets/crisp-workspace.png`, `crisp-chat.png`,
`crisp-settings.png`, `crisp-workspace-narrow.png`,
`crisp-inspector-narrow.png`, `crisp-chat-narrow.png`,
`crisp-settings-narrow.png`, and, when their fixtures are available,
`phase-5-pdf-research-narrow.png` and `phase-4-publishing-narrow.png`. Do not
hand-edit or crop these screenshots; they are browser output from an isolated
local fixture.

`just lint-frontend` enforces the compact type, font-family, radius, and
defined-custom-property rules so a new component cannot quietly introduce a
parallel UI scale or reference a missing design token.
