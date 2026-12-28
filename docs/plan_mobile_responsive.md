# Mobile & Tablet Responsive Plan

Goal: make Astriarch playable on phones and tablets in portrait and landscape, without making the desktop experience worse.

This work spans many sessions. Keep the **Status** checklist at the bottom current, and add findings and decisions to it as you go.

## Current state (as of 2026-12-27)

- **Layout switching already exists.** [layoutStore.ts](../apps/astriarch-frontend/src/lib/stores/layoutStore.ts) chooses `landscape` when the width is ≥ 1024px and the aspect ratio is ≥ 1.2. Anything else is `portrait`.
  - Landscape: galaxy canvas on the left, a fixed **600px** sidebar on the right.
  - Portrait: canvas on the top 50%, the main interaction panel at the bottom, with a bottom nav bar.
  - [+page.svelte](../apps/astriarch-frontend/src/routes/+page.svelte) renders the two layouts in separate branches.
  - `breakpoints` (`isMobile` < 640, `isTablet` < 1024, …) exists but is barely used.
- **There is very little responsive CSS.** Only the lobby, game options, Dialog and AudioControls have `max-width` media queries. Most in-game views have fixed pixel widths, for example the `w-[364px]` in ResearchLabView.
- **The canvas has no touch support.** [GalaxyCanvas.svelte](../apps/astriarch-frontend/src/lib/components/galaxy/GalaxyCanvas.svelte) pans with Konva's `draggable` and zooms only with `wheel`. There's no pinch zoom.
- **Some features need a keyboard or a mouse.** [keyboardShortcuts.ts](../apps/astriarch-frontend/src/lib/services/keyboardShortcuts.ts) covers hotkeys, and some information is only shown on hover.
- **Playwright covers desktop only.** [playwright.config.ts](../apps/astriarch-frontend/playwright.config.ts) has a single Desktop Chrome project. The helpers in `e2e/helpers/` and the test-only backend routes (galaxy seed, grant planet, set build state) can put the game into almost any state.

## Target layouts

| Device class               | Orientation | Layout mode                                       | Notes                                                                                                                                                     |
| -------------------------- | ----------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop / laptop           | landscape   | `landscape`                                       | Must not regress. Protected by the Phase 1 baselines.                                                                                                     |
| Tablet (iPad, ~768–1366px) | landscape   | `landscape`                                       | Sidebar may need to shrink from 600px on 1024px-wide screens.                                                                                             |
| Tablet                     | portrait    | `portrait`                                        | Interaction panel at the bottom.                                                                                                                          |
| Phone (~360–430px wide)    | portrait    | `portrait`                                        | Simplest layout: canvas on top, panel at the bottom, compact nav.                                                                                         |
| Phone                      | landscape   | currently `portrait`, because the width is < 1024 | **Decision needed:** a compact landscape (narrow right panel), or portrait-style behaviour with a reduced canvas. Phone landscape heights are ~360–430px. |

Principle: landscape puts the main interaction on the **right**, and portrait puts it on the **bottom**. Keep those two layouts and make each one scale, rather than adding a third layout.

## Phases

### Phase 1: Desktop visual baselines (regression guard)

Before changing any layout or CSS, record `toHaveScreenshot` baselines at desktop size for every main screen:

- Home (pre-lobby), Lobby, Game Options
- In-game: each main tab (Planets, Fleets, Research, Trading, Activity), with the galaxy canvas, top overview, planet info panel and event log
- Dialogs/modals that are easy to open (for example the Planet build dialog and the player-eliminated modal through the test hook)

Making snapshots deterministic:

- `POST /api/test/galaxy-seed` pins the galaxy.
- An init script replaces `Math.random` with a seeded PRNG. Background stars and SVG ids use it.
- Use a fixed game name (`__e2e__snapshot`) and player name.
- Use the slowest game speed and capture right after the game starts, before the first cycle advances or the AI moves.
- `animations: 'disabled'`, `caret: 'hide'`, and masks for anything that is still live (cycle/tick progress, timers).

The spec lives in its own Playwright project (`visual-desktop`), so the functional scenarios aren't slowed down. Baselines are committed under `e2e/visual/__screenshots__/`.

Baselines depend on the OS and font rendering, so they're generated on macOS for local use. If they're ever run in CI, regenerate them in the CI image (or the Playwright Docker image).

### Phase 2: Device screenshot audit

- Add device projects: phone portrait (iPhone 15 / Pixel 7), phone landscape, tablet portrait (iPad), tablet landscape (iPad), plus desktop. Use `hasTouch` and `isMobile` where Playwright's device descriptors set them.
- Write one audit spec that walks the same screens as Phase 1 at each size and saves screenshots as attachments. Don't assert on them yet.
- Automated checks that write a report (JSON + summary):
  - horizontal overflow (`scrollWidth > clientWidth` on the document and the main panels)
  - interactive elements cut off by the viewport or by a clipping ancestor
  - tap targets smaller than 44×44px
  - computed font sizes under ~11px
  - the canvas visible area falling below a minimum
- Turn the report into a list of issues grouped by screen or component. Optionally create a Linear/GitHub issue for each group.

### Phase 3: Layout decisions and breakpoints

- Settle phone landscape (see the table above).
- Define the breakpoints and container sizes in one place (`layoutStore` and Tailwind config) so fixes don't become one-off media queries.
- Decide how the panels behave on small screens. Candidates: the portrait bottom panel as a resizable or collapsible sheet; the landscape sidebar width as `clamp()` instead of a fixed 600px; the event log and task notifications as collapsible overlays.
- Handle `dvh` units, safe-area insets (`env(safe-area-inset-*)`, `viewport-fit=cover`), and the iOS address bar.

### Phase 4: Layout fixes by area

Work in this order. After each area, re-run the Phase 2 audit and the Phase 1 desktop baselines. The desktop baselines must not change unless the change is deliberate and reviewed.

1. App shell: header/top overview, canvas sizing (`layoutDimensions`), bottom nav
2. Galaxy canvas overlays (planet info panel, notifications, event log)
3. Main views: Planets, Fleets, Research, Trading, Activity
4. Dialogs and modals (build dialog, game over, eliminated)
5. Lobby, game options, home page

### Phase 5: Touch input (real-device testing required)

- Pinch-to-zoom on the Konva stage, with the zoom centred on the pinch midpoint.
- Tell a tap apart from a pan (a movement threshold), so selecting a planet doesn't start a drag.
- Make the hit areas for planets and fleets large enough to tap.
- Give hover-only information a touch equivalent (tap to show it, or a long press).
- Add on-screen controls for actions that are currently keyboard-only.
- Disable double-tap zoom and the browser's pinch zoom on the game UI with `touch-action`.
- Test on real devices: run `pnpm --filter astriarch-frontend dev --host` and open the LAN URL on the phone. Debug with Safari Web Inspector (iOS) or `chrome://inspect` (Android). Playwright's touch emulation covers taps but not pinch or how the controls feel.

### Phase 6: Lock it in

- Promote the audit screenshots to `toHaveScreenshot` baselines per device once the layouts settle.
- Add functional mobile tests: tap-select a planet, send a fleet using touch only, switch tabs from the bottom nav.
- Decide which device projects run by default and which run on demand (the full matrix is slow).

## How to run

- Desktop baselines: `TEST_BACKEND_PORT=8022 pnpm --filter astriarch-frontend test:visual`
- Update baselines after a deliberate change: `TEST_BACKEND_PORT=8022 pnpm --filter astriarch-frontend test:visual --update-snapshots`

## Status

- [x] Phase 1: Desktop visual baselines (branch `mobile-responsive-baselines`): `e2e/visual/desktop-baselines.spec.ts`, 10 screens × 2 sizes (1280×720, 1920×1080), macOS baselines
- [ ] Phase 2: Device screenshot audit
- [ ] Phase 3: Layout decisions and breakpoints
- [ ] Phase 4: Layout fixes
- [ ] Phase 5: Touch input
- [ ] Phase 6: Mobile regression tests

### Decisions log

- 2026-12-27: Support both portrait and landscape on phones and tablets. Landscape keeps the interaction panel on the right, and portrait keeps it on the bottom.

### Findings log

- 2026-12-27 (Phase 1): At 1280×720 the galaxy canvas fills only the middle of its area (the stage is smaller than the container). The "Mouse wheel: zoom · Drag: pan" hint is partly covered by the build-queue toast. On touch devices, that hint is also wrong.
- 2026-12-27 (Phase 1): Snapshot determinism needed a paused browser clock and masks for decimal resource amounts. The server's 10s game clock can push state while the browser clock is paused.
