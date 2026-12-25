# Sangam Design System

Sangam is a single-user, self-hosted document workbench where a human and identified AI agents work on the same files. Token values, font-family usage, `:hover` media guards, `transition: all`, and uppercase chrome rules live in [`frontend/src/styles/tokens.css`](frontend/src/styles/tokens.css) and are enforced by `just lint-frontend`. This document records only the design judgment calls lint cannot check.

## Aesthetic Direction

- **Quiet, dense, and obvious.** The document is the primary subject; chrome stays subdued and predictable.
- **Structure through whitespace and 1px hairlines.** Use whitespace to group regions, `1px solid var(--line)` borders for boundaries, and accent color only for primary actions, links, focus rings, or active status.
- **No card-stacking.** Do not wrap every group of controls in a raised card or nested box. Reserve cards for distinct tasks such as theme selection or conflict resolution; separate form sections with `1px` dividers.
- **Two voices.** Page and document titles use `--font-display` (Source Serif) at one shared size; everything else uses `--font-ui`. Fonts are self-hosted through [`frontend/src/fonts.css`](frontend/src/fonts.css), so every option in the font picker must ship there. The build never inlines them, because the `font-src 'self'` policy blocks data URLs.
- **One reading column.** Every block in a readable Markdown preview shares the same measure and left edge, including quotes, tables, and code.
- **Calm defaults.** Healthy, idle states stay quiet. Attention badges and status banners appear only when action or recovery is needed.

## Layout, Selection, and Motion Judgment

- **Unified selection grammar:** Active/selected rows use a quiet `--accent-soft` fill with full-strength text; avoid decorative left-accent stripes on non-quote list items or cards.
- **Reusable anatomy:** Reuse `StateMessage` for loading, empty, error, success, and offline states, and keep interactive text at or above `--text-control`.
- **Brand marks:** Render `Sangam` as live text beside [`frontend/public/sangam-mark.svg`](frontend/public/sangam-mark.svg) (or `sangam-mark-monochrome.svg` on dark surfaces); never add gradients, glows, or ambient animation.
- **Purposeful motion:** Animate only composite-friendly or color/border state changes; avoid bouncy spring overshoots or ambient infinite animations when no real async work is running.
- **Touch and narrow parity:** Core reading, editing, review, and settings flows must reflow without horizontal page scroll or clipped controls, keeping coarse-pointer targets at least `--control-touch`.
