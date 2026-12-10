---
name: browser-verification
description: Verify user-visible Sangam browser changes and UI defects across desktop, narrow, touch-mobile, and visual review gates with Playwright.
---

# Browser Verification

Use this checklist for user-visible frontend changes and browser defect fixes.

## Judgment Gates

1. **Classify affected surfaces:** Run `just test-e2e` across desktop, narrow (`390px`), touch-mobile, and WebKit mobile projects configured in `frontend/playwright.config.ts` whenever layout, overlays, inputs, or touch interactions change. Name any intentionally excluded surface with a concrete reason.
2. **Reproduce before fixing:** For browser bugs, write a failing user-level assertion first (visible text, roles, bounding-box containment, focus return, zero horizontal overflow).
3. **Visual and truthfulness checks:** Inspect rendered captures for clipping, overlap, quiet idle states, and truthful copy. Never widen pixel tolerances to hide defects.
4. **Honest reporting:** Never claim narrow desktop proves touch-mobile, or that browser emulation proves physical-device keyboard/safe-area/selection behavior. Report exact commit, commands run, and any unverified limitations.
5. **Screenshot discipline:** Ordinary `just test-e2e` runs must not mutate tracked images; run `just format`, `just test`, and `just test-e2e` before `just update-screenshots`.
