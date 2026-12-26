# Sangam Design System

Sangam is a single-user, self-hosted document workbench where a person and AI agents work on the same documents. Token values, font-family usage, `:hover` media guards, `transition: all`, and uppercase chrome rules live in [`frontend/src/styles/tokens.css`](frontend/src/styles/tokens.css) and are enforced by `just lint-frontend`. This document records only the design judgment calls lint cannot check.

## Direction

- **Content leads.** The document or page title is the one strong anchor. Navigation is quieter than what it opens.
- **Structure is felt.** Group with space first. Use a `1px` `var(--line)` rule only where space is not enough. Never nest borders or cards. Keep `var(--line-strong)` for form fields and quoted Markdown.
- **Less text.** Delete text the user can act without. Show each fact once. Keep warnings about data loss, money, and publishing on the page; put other help in `InfoTip`.
- **Two voices.** Page and document titles use `--font-display` (Source Serif) at one shared size; everything else uses `--font-ui`. Monospace is only for literal machine text. Fonts are self-hosted through [`frontend/src/fonts.css`](frontend/src/fonts.css), so every option in the font picker must ship there. The build never inlines them, because the `font-src 'self'` policy blocks data URLs.
- **One reading column.** Every block in a readable Markdown preview shares the same measure and left edge, including quotes, tables, and code.
- **Calm defaults.** Healthy, idle states show nothing. Badges mark only exceptions. Color carries meaning, never decoration.
- **Brand mark.** Render `Sangam` as live text beside [`frontend/public/sangam-mark.svg`](frontend/public/sangam-mark.svg) (or `sangam-mark-monochrome.svg` on dark surfaces).

## Shared parts

- **`.page`** is the container for every full-page route. It owns the width, gutter, and top offset. Do not add a second max width inside it.
- **`PageHeader`** holds the title, one action, and an optional back link. The back link sits above the title without moving it.
- **`SettingRow`** puts one label and its control on one line. It has no description; use `info`.
- **`InfoTip`** holds text that helps but is not needed to act. Never put a link, control, or consequence in it.
- **`.page-list` and `.page-row`** are plain rows separated by space.
- **`StateMessage`** covers loading, empty, error, success, and offline. It has no box. Give an empty state an action only when the user can add the missing data.

## Layout and interaction

- Selected rows use a neutral fill, `var(--selected)` or `var(--sidebar-selected)`. Font weight does not change on selection.
- Reserve space for loading, hover, and selected states so nothing shifts.
- Use one filled primary button per view, and name its exact action. A row that leads somewhere is clickable across its width and shows a chevron.
- Keep page tabs and filters in the URL. The document inspector remembers its tab as a preference. Never open a modal from a modal. On narrow screens, a dialog opened from the document inspector replaces it until it closes.
- Animate only a state change the user caused, or real async work.
- Core flows must reflow at 390px without horizontal page scroll. Coarse-pointer targets are at least `--control-touch`.

## Vocabulary

| Use | Instead of |
| --- | --- |
| document | file (except real file names), item |
| version | revision |
| suggested edit | proposal, proposed change |
| agent | actor |
| access token | agent token, credential |
| folder | path prefix |
| published, unpublish | publication policy, reach |
| Only me, Anyone with the link, Public | private, unlisted, public |
| AI model, AI chat | inference |
| external file changes | reconciliation, materialization |
| backup | recovery set |
| Ask before every change, Ask before publishing, Never ask | review every effect, private, YOLO |

API fields, routes, and stored values keep their existing names.
