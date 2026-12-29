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

| Device class               | Orientation | Layout mode           | Notes                                                                                                       |
| -------------------------- | ----------- | --------------------- | ----------------------------------------------------------------------------------------------------------- |
| Desktop / laptop           | landscape   | `landscape`           | Must not regress. Protected by the Phase 1 baselines.                                                       |
| Tablet (iPad, ~768–1366px) | landscape   | `landscape`           | Sidebar is 480px below 1280px wide (iPad Mini/Air/Pro 11), 600px from 1280 up.                              |
| Tablet                     | portrait    | `portrait`            | Interaction panel at the bottom.                                                                            |
| Phone (~360–430px wide)    | portrait    | `portrait`            | Simplest layout: canvas on top, panel at the bottom, compact nav.                                           |
| Phone                      | landscape   | `landscape` (compact) | **Decided 2026-12-28:** compact landscape with a 320px right panel. Phone landscape heights are ~340–430px. |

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

- Visual baselines (desktop 1280/1920, iPhone SE, iPhone 15 landscape, iPad Mini): `TEST_BACKEND_PORT=8022 pnpm --filter astriarch-frontend test:visual`
- Mobile gate before merging layout changes: `TEST_BACKEND_PORT=8022 pnpm --filter astriarch-frontend test:mobile` (visual baselines, then the strict audit)
- Update baselines after a deliberate change: `TEST_BACKEND_PORT=8022 pnpm --filter astriarch-frontend test:visual --update-snapshots`
- Device audit: `TEST_BACKEND_PORT=8022 pnpm --filter astriarch-frontend test:audit` (~3 min). It writes `apps/astriarch-frontend/audit-results/REPORT.md` (findings grouped by component, with the devices and screens each one affects), `<project>.json`, and `<project>/<screen>.png` screenshots. It never fails on findings. Regenerate only the report with `node e2e/audit/report.mjs`.
- Audit devices (Chromium with the Playwright device profiles, because WebKit isn't installed yet): iPhone SE, iPhone 15 (portrait and landscape), Pixel 7, iPad Mini (portrait and landscape), iPad Pro 11 landscape, Desktop 1280. To add WebKit later: `pnpm --filter astriarch-frontend exec playwright install webkit`, then drop `browserName: 'chromium'` from the audit projects.

## Status

- [x] Phase 1: Desktop visual baselines (branch `mobile-responsive-baselines`): `e2e/visual/desktop-baselines.spec.ts`, 10 screens × 2 sizes (1280×720, 1920×1080), macOS baselines
- [x] Phase 2: Device screenshot audit: `e2e/audit/` (checks.ts, device-audit.spec.ts, report.mjs). The screen walk is shared with Phase 1 (`e2e/helpers/screenWalk.ts`). The first findings are below.
- [x] Phase 3: Layout decisions and breakpoints (safe areas moved to Phase 5, see the decisions log)
- [x] Phase 4: Layout fixes (2026-12-28)
  - [x] Area 1, app shell: header, bottom nav and canvas sizing (2026-12-28)
  - [x] Area 2: canvas overlays (2026-12-28)
  - [x] Area 3: main views (2026-12-28)
  - [x] Area 4: dialogs and modals (2026-12-28)
  - [x] Area 5: lobby, game options, home (2026-12-28)
- [ ] Phase 5: Touch input: gestures, touch hit area and page-zoom lock done in Chromium emulation (2026-12-28); real-device check pending (iOS Safari, Android Chrome)
- [x] Phase 6: Mobile regression tests (2026-12-28)

### Decisions log

- 2026-12-27: Support both portrait and landscape on phones and tablets. Landscape keeps the interaction panel on the right, and portrait keeps it on the bottom.
- 2026-12-28 (Phase 3): Phone landscape uses the landscape layout with a compact right panel, not the portrait layout.
  - The rules live in one pure module, [layoutRules.ts](../apps/astriarch-frontend/src/lib/stores/layoutRules.ts), with unit tests. `layoutStore.ts`, the audit spec and CSS all read from it.
  - Landscape: width ≥ 640 and aspect ratio ≥ 1.2 (was width ≥ 1024).
  - Sidebar width steps: 600px from 1280 wide (desktop unchanged), 480px from 1024, 320px below.
  - `compact`: width < 1024 or height < 500, in either layout. Phones and iPad Mini portrait are compact; iPad landscape is not.
  - CSS: `+layout.svelte` sets `data-layout`, `data-compact` and `--sidebar-width` on `<html>`. Tailwind variants `compact:`, `layout-landscape:` and `layout-portrait:` (app.css) read them. Use these for Phase 4 fixes instead of new `max-width` media queries. Tailwind's built-in `landscape:`/`portrait:` are raw orientation queries and don't match the layout.
  - Game view heights use `100dvh` (same as `100vh` on desktop; follows the mobile address bar).
  - Nav: the slanted SVG tabs stay wherever they fit at full size (the 600px sidebar, and wide portrait). Anywhere narrower, `NavigationController` switches to a flat strip of 44px buttons with 12px labels, which scrolls sideways and keeps the selected tab in view. It measures its own width (`bind:clientWidth`), so there's no polling.
  - Safe areas (`viewport-fit=cover`, `env(safe-area-inset-*)`): deferred to Phase 5. They change nothing in Chromium emulation, so they need WebKit or a real iPhone to verify.
  - Proposed for Phase 4, not yet decided: in `compact`, the planet info card and event log collapsed by default. The portrait bottom panel stays at 50% until those overlays are fixed.
- 2026-12-28 (Phase 4, area 1): Header.
  - The full header (logo + the fixed ~1030px TopOverview bar) is kept unchanged at width ≥ 1280 and height ≥ 500 (`layoutRules.fullHeader`).
  - Below that, `CompactTopOverview` renders a one-line, 48px header: stardate, a resource row that scrolls sideways when it runs out of room, a running/paused dot, and Volume/Speed/Exit as 44px buttons that never shrink. The popups align to the right edge (`compact` prop).
  - Heights use `--header-height` (80 / 48) from the layout rules.
  - The full header has `overflow-x: clip`: the bar's button frames reach 1303px, which made the 1280 desktop scroll sideways by 23px. Nothing visible changed (the baselines pass).

### Findings log

- 2026-12-27 (Phase 1): At 1280×720 the galaxy canvas fills only the middle of its area (the stage is smaller than the container). The "Mouse wheel: zoom · Drag: pan" hint is partly covered by the build-queue toast. On touch devices, that hint is also wrong.
- 2026-12-27 (Phase 1): Snapshot determinism needed a paused browser clock and masks for decimal resource amounts. The server's 10s game clock can push state while the browser clock is paused.
- 2026-12-27 (Phase 1/2): The lobby list came from whatever the test DB held (stale "New Game" entries). The screen walk now rewrites LIST_GAMES/GAME_LIST_UPDATED to a fixed list (`routeWebSocket`) and pins locale and time zone.

- 2026-12-28 (Phase 4, areas 4 and 3):
  - **Dialogs** ([Dialog.svelte](../apps/astriarch-frontend/src/lib/components/astriarch/dialog/Dialog.svelte)): the desktop layout is unchanged. In `compact`, both styles size to `min(400 or 500px, 100vw - 1rem)` wide and at most `100dvh - 1rem` tall, and scroll inside.
    - The SVG style switches from absolutely positioned content in a fixed 400×380 box to flowing content with the SVG background stretched behind it. The background is a snippet shared by both branches.
    - The default style tightens padding and the title, and gets 44px buttons and a 44px close target.
  - Compact dialogs and their overlay use z-index 150, so they sit above the header and nav (z-100). On desktop they stay at z-50, below the header: the header isn't dimmed behind a dialog. Changing that would be a deliberate baseline update.
  - **Fleets** (compact):
    - The title, prompt and buttons wrap into a stack, and the whole view scrolls vertically.
    - The ship-type tabs are 44px, sized to their labels, and scroll sideways.
    - The ship list loses its `60vh` cap.
  - **Audit**: a new `dialog-fit` check fails when the open dialog is outside the viewport or something covers its top edge. Before, the 400px SVG modal ran off a 320px phone without any finding.

- 2026-12-28 (Phase 6: lock it in):
  - **Device baselines**: the visual baseline spec also runs as `visual-iphone-se` (compact portrait), `visual-iphone-15-landscape` (compact landscape) and `visual-ipad-mini` (portrait tablet): one per layout the rules produce, Chromium with the device profiles. 11 screens each. `test:visual` runs all five projects (~1.7 min).
  - **Determinism fixes in the walk**: it waits for the fixed lobby list before the lobby screenshot (a fast run caught "No games available"), and takes game options with no toasts (it waits for the server's "Game options updated", then for every toast to time out), because whether the last change's toast was up depended on server timing. Deliberate baseline change: both desktop game-options baselines lose their toasts. The toast container has `data-testid="toasts"`.
  - **Strict audit** (`test:audit:strict`, `AUDIT_STRICT=1`): fails when a touch device has any error finding or a failed step. Every touch device is at 0, so it only fires on something new. Warnings and the mouse-only desktop never fail it. Checked by shrinking the event log toggle: it failed with the button, its size and the screens.
  - **Functional touch tests** (Scenario T, in the default `chromium` project so `test:e2e` runs them): on a Pixel 7 landscape profile, tap selects, pan / mouse drag / pinch don't, pinch zooms both ways; on a Pixel 7 portrait profile, a turn by touch only: bottom nav to Fleets, tap a ship, tap a destination on the map, tap Send Ships, and the fleet is in transit to that planet.
  - **Slider test** (Scenario R, default `chromium` project): on desktop and a Pixel 7 portrait profile, click or tap the first, middle and last segment, drag or swipe once, keys step; Trading amount text and whole-unit steps; a vertical swipe over the row sends nothing. Trading cases include Sell Ore (max under 10) and first/middle/last clicks; the vertical-swipe check uses a follow-up tap, not a sleep.
  - **What runs when**: `test:e2e` (default) includes the touch tests. `test:mobile` (`test:visual`, then `test:audit:strict`, ~4.5 min) runs before merging layout changes. `test:audit` stays tolerant for exploring. WebKit and real devices stay manual until WebKit is installed.

- 2026-12-28 (Phase 4, area 1: canvas sizing):
  - The galaxy stage is sized to its container as measured (`bind:clientWidth/Height`, a ResizeObserver), through `canvasStageSize` in layoutRules.ts (unit tested). The `computeLayout` estimate is used only before the first measurement.
  - Landscape: the stage fills the canvas area. The estimate took off a 16px margin on each side that the layout doesn't have, so the stage stopped 32px short of the area's right and bottom edges, and the map was cut off with a dead strip after it (visible at 1920).
  - Portrait: the stage is the part of the area above the view panel (half the height less 16px), exactly where the panel starts.
  - Auto-pan already centres on `stage.width()/height()`, so it now centres in the visible area.
  - Deliberate baseline change: the five 1920 game screens (the map now reaches the right edge; the fit zoom goes from 121% to 124%). 1280 is pixel-identical (the map never reached the stage edge there).
  - Canvas share (Planets): desktop 1280 648×608 → 680×640, iPhone 15 landscape 382×263 → 414×294, iPad Mini landscape 512×688 → 544×719, iPad Pro 11 682×754 → 714×785. Portrait is a little shorter (iPhone SE 288×236 → 288×220), because the old estimate ran 16px under the panel.

- 2026-12-28 (Phase 5: touch input):
  - Gesture rules live in [touchGestures.ts](../apps/astriarch-frontend/src/lib/components/galaxy/touchGestures.ts) (pure, unit tested); GalaxyCanvas feeds it pointer events (down on the canvas, move/up/cancel on the window).
  - **Tap vs pan**: a click on the map selects only if the press was a tap: one pointer, released within 4px (mouse), 8px (pen) or 10px (touch) of where it went down. This also fixes desktop: dragging the map from a planet used to select that planet on release. A moved touch never had the problem (browsers drop that click).
  - **Pinch-to-zoom**: a second finger stops the stage drag and pinches; the galaxy point under the fingers' midpoint stays under it, the scale follows the finger spread (clamped to the wheel's 0.3–3), and moving both fingers pans. Panning returns once every finger is up, so the finger left after a pinch doesn't make the map jump. A pinch cancels an auto-pan, as a drag or the wheel does.
  - **Touch hit area**: a touch (not a mouse click) on an empty hex selects the nearest planet within 24 screen px.
  - **touch-action**: the canvas is `none` (it handles its own gestures). In a game, `<html data-in-game>` is `pan-x pan-y`: no page pinch-zoom or double-tap zoom, which resized the whole layout. The lobby, menus and home page still zoom.
  - **Hover**: the only hover-only behaviour is the destination preview line in Fleets, and tapping a planet already confirms the destination (the confirmed line shows), so touch needs nothing extra. The mouse hint is hidden on touch (area 2).
  - **Keyboard-only actions**: only the Fleets number keys (select the first N ships); tapping ship cards and Select All cover that on touch. No new controls.
  - **Safe areas**: no `viewport-fit=cover`, so iOS keeps the page inside the safe area itself (letterboxed around the notch in landscape) and no `env(safe-area-inset-*)` padding is needed. Revisit if the game goes full-bleed or becomes an installed web app.
  - **Test**: [scenario-t-touch-input.spec.ts](../apps/astriarch-frontend/e2e/scenarios/scenario-t-touch-input.spec.ts) runs on a Pixel 7 landscape profile in Chromium with touches sent through CDP: a tap selects, a pan or mouse drag from a planet doesn't, a pinch zooms both ways, and the touch-action values. Against the old canvas it fails on the pinch and the mouse drag.
  - Still needs a real device: how the gestures feel, iOS Safari's support for `touch-action: pan-x pan-y` on the root, and whether 24px is the right reach.

- 2026-12-28 (Phase 4, area 5: lobby, game options):
  - **Lobby** (compact): one panel at a time. The game list fills the height; choosing a game shows its details in place of the list, with a 44px "‹ Games" back button. The subtitle is hidden, LOBBY is 24px, the logo is `md`, and Create becomes "New Game". Full layouts are unchanged.
  - **Game options** (compact): one column (the 300px minimum width is gone, so it fits 320px), the empty starfield placeholder and the subtitle are hidden, and Back / Start Game are pinned to the bottom of the scrolling form. Back is the small button labelled "Back" so both fit side by side on a 320px phone.
  - **Checkboxes** (Distribute Planets Evenly, Quick Start): 24px under `touch:`, with the 44px row as the tap target.
  - **Toasts**: a repeated message replaces its earlier copy in `multiplayerGameStore.addNotification`, so it shows once. Each game options change sent "Game options updated", which stacked three identical toasts over the form, on desktop too. The activity log still records every arrival (it tracks new ids). Deliberate baseline change: `visual-desktop-1280/game-options` now shows one "Game options updated" toast and the "Game created" toast that was pushed out before.
  - In compact layouts outside a game, toasts sit at the top of the screen, clear of the pinned actions.
  - The screen walk has a new `lobby-details` screen (a waiting game selected), with new desktop baselines at 1280 and 1920.
  - Dev only: `<vite-plugin-checker-overlay>` sits after `<main>` as an inline box and made the page 1px taller than the viewport, so Playwright's scroll-into-view moved the page by 1px (scenario K's "Join on screen without scrolling" check). app.css now takes it out of the flow (`position: fixed`); the production build never had it.

- 2026-12-28 (Phase 4, area 2: canvas overlays):
  - The overlays moved into one component, [CanvasOverlays.svelte](../apps/astriarch-frontend/src/lib/components/galaxy/CanvasOverlays.svelte), shared by the landscape and portrait branches of `+page.svelte`. Outside compact it renders the original markup (desktop baselines unchanged).
  - In compact layouts there is one row along the top and one along the bottom of the canvas, so nothing stacks over the map:
    - **Planet card**: folds to a 44px chip with the planet's name, closed by default; tap it to open the full card, which scrolls and stops above the event log.
    - **Task notifications**: one 44px icon button per task type, in a row at the top right, with a planet count when several planets share it. A tap steps to the next planet, as the full card does; the per-planet list is left out.
    - **Event log**: spans the bottom, collapsed by default (a stored choice still wins). Under `touch:` its See all, toggle and entries are 44px tall, and the open list is `max-h-36`.
    - **Zoom %** is hidden in compact. The **"Mouse wheel: zoom · Drag: pan"** hint is hidden in compact and on touch devices, where it was wrong.
  - The top row is `pointer-events-none` with only its panels catching taps, so the gaps between them still pan and select on the map.

- 2026-12-28 (Phase 4, area 3: Research and Planets):
  - **`touch:` variant** (app.css): tap-target sizing (44px) applies in compact layouts _or_ under `pointer: coarse`. That covers iPads in landscape, which aren't compact. Mouse desktops are unchanged. Use `compact:` for layout and `touch:` for target size. The dialog buttons and close, the fleet type tabs, the steppers and the Build Last Ship checkbox now use it.
  - **Research allocation bars** ([AllocationBar.svelte](../apps/astriarch-frontend/src/lib/components/astriarch/allocation-bar/AllocationBar.svelte)): each row was 20 separate 16×48px buttons, now it's one `role="slider"`.
    - Tap a segment, or drag along the row. The drag is previewed and sent once on release, so there's one WebSocket message per drag. Arrow keys, Home and End step it from the keyboard.
    - `touch-action: pan-y` keeps vertical swipes scrolling the panel.
    - The segments are decoration, `flex-1 max-w-4`, so they're 16px exactly as before when there's room (desktop baselines unchanged) and stretch or shrink to the row otherwise.
    - The segment glow moved from ResearchLabView's scoped CSS into the component.
    - The pointer maps over the segments' own extent (first segment's left to last segment's right), not the row, which is wider than the segments when the sidebar gives it room.
  - **Research layout** (compact): the sections stack, and the tile groups wrap instead of sitting 64px apart in a fixed 220px row. The advantage/disadvantage dropdowns stack.
  - **Planets** (compact): the header wraps (no more one word per line on "Pop: 2 | Max: 9"). The three columns stack and the whole view scrolls; in phone landscape each column used to get a third of a short panel. Steppers (`IconButton variant="boxed"`) are 44px under `touch:` sizing.

- 2026-12-28 (Phase 4, area 3: Trading and Activity):
  - **Trading**: the trade amount bar uses `AllocationBar` as well, which now takes `emptyClass` and `glow` so Trading keeps its own look (no glow, hover on empty segments only). Its arrow keys step by `max(1, round(max / 20))` whole units (so a small maximum is still reachable), and `aria-valuetext` reads "<amount> of <max>". In compact, the sections stack, the stockpile rows wrap, and the padding and title shrink.
  - **Activity** (compact): the feed and chat stack; before, the 554px chat panel sat off-screen to the right on phones. The chat is 320px tall and the whole view scrolls. The chat input row stacks, because the Send button had squeezed the input to 18px on the iPhone SE.
  - **TabController** (Activity's All / Important / Combat): it measures its width like `NavigationController`. The slanted SVG tabs stay when they fit (180px steps, plus ~120px for the last label), which includes the desktop sidebar. Anything narrower gets a flat strip of 44px tabs. Under `touch:`, an SVG tab's hit area is its whole 37px shape, not only the 20px label line.

#### Phase 4 area 3 (Trading, Activity) audit (2026-12-28)

- Errors per screen: Trading 22–25 → 2–3 on every device; Activity 6–8 → 2–3 on touch devices.
- Totals: iPhone SE 15 errors (96 before Phase 4 area 3), iPhone 15 landscape 20, iPad Mini 12, iPad Mini landscape 17, desktop 1280 28.
- Every game screen is now at 2–3 errors on touch devices. Most of what's left is the event log controls shared by all of them (area 2).
- Next was area 2 (done below).

#### Phase 4 area 2 (canvas overlays) audit (2026-12-28)

- Every game screen (Planets, Fleets, Research, Trading, Activity) now has 0 errors on every touch device (was 2–3, all from the event log controls).
- Totals: iPhone SE, iPhone 15 and iPhone 15 landscape 5 errors each; Pixel 7, both iPads 2. All of these are the lobby and game options (area 5).
- Desktop 1280 is unchanged at 28 (mouse sizes kept on purpose).
- One warning is a false positive: in phone landscape, when the nav strip has scrolled sideways, the off-screen Planets tab's centre lands on the canvas.
- Next was area 5 (done below).

#### Phase 4 area 5 (lobby, game options) audit (2026-12-28)

- 0 errors on every screen on every touch device (8 device runs, 11 screens each, including the new `lobby-details`). Before: the lobby's game list was 21–36% reachable on phones, and the two game options checkboxes were 16px.
- Desktop 1280: 28 errors, all mouse-sized controls kept on purpose.
- Warnings left are mostly text under 12px (the lobby's Created/Last Active at 11px, the event log time column) and 24–43px targets.
- Phase 4 is complete; the canvas sizing left in area 1 was done after Phase 5 (below). Next: Phase 5 (touch input), which needs WebKit or a real device.

#### Phase 4 area 3 (Research, Planets) audit (2026-12-28)

- Errors per screen: Research went from 42–45 to 2–3 on every device, desktop included (one slider target instead of 20). Planets on phones went from 9–20 to 2–3; on iPad landscape, from 10 to 3.
- Totals: iPhone SE 96 → 41 errors, iPhone 15 landscape 111 → 45, iPad Mini landscape 88 → 40.
- The steppers, the checkbox and the dialog close button are still under 44px on mouse-only desktop, on purpose.

#### Phase 4 areas 4 and 3 (Fleets) audit (2026-12-28)

- Errors on phones: `dialog-exit-game` 0 (before, it couldn't be reached or Cancel was off-screen); `game-fleets` 2–3 (was 8–10, Send Ships and the type tabs were unreachable). No `dialog-fit` findings.
- What's left on Fleets is shared with other screens (the event log controls).

#### Phase 4 area 1 audit (2026-12-28)

- The walk has no failed steps on any device. Exit can be reached everywhere.
- Desktop 1280 no longer scrolls sideways.
- Canvas height, Planets tab: iPhone 15 landscape 263px (was 231); iPad Mini landscape 688 (was 656).
- Next, by audit errors:
  - Area 4: the exit dialog is taller than phone landscape (Cancel can't be reached), and the header covers the dialog's title.
  - Area 3: Fleets controls on phones, the research allocation bars, the worker ± buttons, the Activity chat input on phones.
  - Area 2: Events "See all", the toggle and the entries are small.

#### Phase 3 audit (2026-12-28)

Desktop baselines unchanged at 1280 and 1920.

- All five tabs are now reachable on every device. Before, three tabs failed on each phone, and Activity failed on the iPad Mini.
- The only failed step left is Exit, on the six devices under 1194px wide: the fixed-width TopOverview covers it (Phase 4 area 1).
- Canvas, Planets tab: iPhone 15 landscape 382×231 (was 702×108); iPad Mini landscape 512×656 (was 392×656); iPad Pro 11 682×722 (was 562×722).
- Error counts on phones rose, because the walk now reaches Planets, Trading and Activity, which it couldn't before.

#### Phase 2 audit, first run (2026-12-27)

Summary: the home page is fine everywhere. In the game, **phones in portrait can't reach the Planets, Trading or Activity tabs, or the Exit button**. The iPad Mini can't reach Activity or Exit either. Several layout problems also show up on desktop.

App shell (Phase 4 area 1):

- **Top resource bar has a fixed width.** [TopOverview.svelte](../apps/astriarch-frontend/src/lib/components/astriarch/top-overview/TopOverview.svelte) is an `inline-flex min-w-[765px]` bar, and its Mute, Speed and Exit buttons are absolutely positioned at `left: 805/874/943px`.
  - On every screen narrower than about 1000px, the bar runs off the right edge. The bar also covers the Exit button, so Exit can't be tapped on phones or the iPad Mini.
  - On iPad Mini landscape, the speed circle covers Exit.
  - On desktop 1280, the absolute buttons stretch the document to 1303px, so the game view scrolls sideways by 23px (a real bug on desktop).
  - The Stardate wraps onto two lines on phones.
- **The bottom tab bar (portrait) doesn't fit.** The five slanted SVG tabs (`w-[172px]` each, about 860px in total) are wider than any phone and wider than the iPad Mini in portrait (768px). The bar is centred, so Planets is cut off on the left and Trading/Activity on the right.
  - Next to each other, the tabs' SVG paths overlap, so a tap on one tab can land on its neighbour ("Research intercepts pointer events" when clicking Trading).
  - The landscape tab row is also 27–29px tall (below the 44px guideline).
- **The canvas gets little space.** Planets tab share of the viewport: 12% (702×108) on iPhone 15 landscape, 19% on iPad Mini portrait, 26% on iPad Mini landscape (the 600px sidebar takes most of 1024px), 43% on desktop 1280.

Canvas overlays (Phase 4 area 2):

- In portrait, the planet info card, the build-queue toast, the "Mouse wheel: zoom · Drag: pan" hint, the Events log and the Zoom indicator all sit on top of each other and over the map. On phones, almost no map is visible.
- The Events "See all" (51×18px) and collapse toggle (13×10px) are tiny on every device. The event log entries are 21–29px tall.

Views (Phase 4 area 3):

- **Fleets (phones):** "Send ships from A1" is set in a very large heading, and the help box wraps one word per line. Select All, Send Ships and the ship-type filter buttons (ALL/SCOUT/…) are pushed out of the panel and can't be reached.
- **Planets:** the worker −/+ buttons are 20×20px and the Build Last Ship checkbox is 12×12px (on every device). On iPhone landscape, the build cards are only 20% reachable.
- **Research:** the energy/research allocation bars are 20 separate 16×48px tap targets per row. In portrait, the research buttons are covered by an `absolute inset-0` overlay (check whether that overlay blocks taps).
- **Trading:** the content is wider than the panel on iPad Mini portrait (Iridium and the prompt are cut off).
- **Activity:** the filter tabs (All/Important/Combat) are 20px tall.

Lobby / options (Phase 4 area 5):

- **Lobby (phones):** the game list is squeezed to a single row (about 21–36% of each item visible), because the Game Details panel takes the rest of the height.
- **Game options:** each option change shows a large "Game options updated" toast, and on phones they stack over the form fields. The Distribute Planets and Quick Start checkboxes are 16×16px.
- The lobby's Created/Last Active text is 11px.

Audit limitations: the clipping model ignores that an absolutely positioned element escapes `overflow` on ancestors that aren't positioned. "covered" is a warning only, and some of those warnings are decorative overlays. Chromium only, so Safari quirks (`100vh`, safe areas) need WebKit or a real device.
