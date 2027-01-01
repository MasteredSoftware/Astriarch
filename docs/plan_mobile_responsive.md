# Mobile & Tablet Responsive Plan

Goal: make Astriarch playable on phones and tablets in portrait and landscape, without making the desktop experience worse.

Phases 1–6 shipped in #134 (2026-12-28): Astriarch is playable on phones and tablets in Chromium emulation. The work now is refinement: the UX gaps found by playing on small screens, and the follow-ups in [#135](https://github.com/MasteredSoftware/Astriarch/issues/135). Keep the **Status** checklist current, and add decisions and findings to the logs at the bottom as you go.

## How layout works now (as of 2026-12-29)

There is **no user-agent detection**. (`navigator.userAgent` is only recorded in perf benchmark results, [perfMonitor.ts](../apps/astriarch-frontend/src/lib/perf/perfMonitor.ts).) Three inputs decide what a client gets:

1. **Viewport size → layout.** [layoutStore.ts](../apps/astriarch-frontend/src/lib/stores/layoutStore.ts) reads the layout viewport, `document.documentElement.clientWidth/clientHeight` (again on `resize`, debounced 100ms, and on `orientationchange`; a reading that hasn't changed, such as during page zoom, changes nothing) and passes them to `computeLayout()` in [layoutRules.ts](../apps/astriarch-frontend/src/lib/stores/layoutRules.ts), the one module that decides the layout (unit tested):

   | Decision                  | Rule                                                                    |
   | ------------------------- | ----------------------------------------------------------------------- |
   | `landscape` / `portrait`  | landscape when width ≥ 640 and width / height ≥ 1.2, otherwise portrait |
   | `compact`                 | width < 1024 or height < 500, in either mode                            |
   | `fullHeader`              | width ≥ 1280 and height ≥ 500; otherwise the one-line 48px header       |
   | sidebar width (landscape) | 600px from 1280 wide, 480px from 1024, 320px below                      |

   [+layout.svelte](../apps/astriarch-frontend/src/routes/+layout.svelte) puts the result on `<html>`: `data-layout`, `data-compact`, `--sidebar-width` and `--header-height`. The Tailwind variants `compact:`, `layout-landscape:` and `layout-portrait:` in [app.css](../apps/astriarch-frontend/src/app.css) read those attributes.

2. **`pointer: coarse` → tap-target size only.** The `touch:` variant (app.css) applies in compact layouts _or_ under `@media (pointer: coarse)`, so an iPad in landscape (not compact) still gets 44px targets. It never changes which layout is used. Use `compact:` for layout and `touch:` for target size.

3. **Per-event `pointerType` → gestures.** [touchGestures.ts](../apps/astriarch-frontend/src/lib/components/galaxy/touchGestures.ts) uses each event's pointer type for the tap slop (mouse 4px, pen 8px, touch 10px), pinch-to-zoom and the fingertip search for planets. Decided per event, so a touchscreen laptop works with both a mouse and a finger.

Consequences: the layout is purely viewport-based. A narrow desktop window gets the phone layout, and a large tablet gets the desktop layout plus touch sizing. The visual baselines rely on this.

### Target layouts

| Device class               | Orientation | Layout mode           | Notes                                                                                                                          |
| -------------------------- | ----------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Desktop / laptop           | landscape   | `landscape`           | Must not regress. Protected by the desktop baselines (1280, 1920).                                                             |
| Tablet (iPad, ~768–1366px) | landscape   | `landscape`           | 480px sidebar below 1280 wide (iPad Mini/Air/Pro 11), 600px from 1280. Not compact; `touch:` sizing through `pointer: coarse`. |
| Tablet                     | portrait    | `portrait`            | Interaction panel at the bottom. iPad Mini portrait is compact.                                                                |
| Phone (~360–430px wide)    | portrait    | `portrait` (compact)  | Canvas on top, panel at the bottom, flat 44px nav strip.                                                                       |
| Phone                      | landscape   | `landscape` (compact) | 320px right panel. Heights are ~340–430px, which is what Planets struggles with.                                               |

Principle: landscape puts the main interaction on the **right**, and portrait puts it on the **bottom**. Keep those two layouts and make each one scale, rather than adding a third.

## Known gaps

- **Planets in compact landscape is barely usable.** On iPhone 15 landscape (393px tall), roughly: game header 48px, tab strip ~45px, the planet header ~130px (three stacked text rows: name/type/pop, "Resources:" chips, "Improvements:" chips), and the "Build Items" / "Buildings" headings ~40px. That leaves ~130px of build cards.
- **Layout rules outside layoutRules.ts.** Hard-coded `@media (max-width: 768px / 640px)` in LobbyView, GameOptionsView, AudioControls and Dialog can disagree with `compact`. The `breakpoints` store (`isMobile`, `isTablet`, … by width only) is used by nothing.
- **Compact and touch rules written twice.** Dialog, IconButton and GameOptionsView repeat the same rules under `[data-compact]` and `@media (pointer: coarse)` instead of using the `touch:` variant.
- **Leftover debug logging.** layoutStore.ts `console.log`s every layout and size change.
- **Touch bugs on the map** (#135): a tap just off the hex grid misses a nearby planet; panning can stay off after a lost `pointerup`.
- **Page pinch-zoom is off in a game** (#135): `html[data-in-game] { touch-action: pan-x pan-y }` stops low-vision users from enlarging panel, chat and event log text (WCAG 1.4.4).
- ~~**Holding an arrow key on an allocation slider** moves one step per server round trip (#135).~~ Not a bug (R9): commands are applied to the client model optimistically.
- ~~**Chromium only.**~~ A `webkit` project now runs Scenarios T, R and U (R10); multi-touch steps stay Chromium only. Nothing has been checked on a real iPhone yet (R11, #135).
- **Planet header colour bug.** Production is shown in the food colour.

## Phase 7: Refinement round 1 (one PR)

Scope: the Planets header, the planet resources, and every item in #135. Item IDs (R1…) are for the PR description and commits.

### A. Planet view

**R1. One-row icon header, at every size.** Replace the three text rows in [PlanetOverviewView.svelte](../apps/astriarch-frontend/src/lib/components/game-views/PlanetOverviewView.svelte) with one row, about 44px tall in compact:

```
[planet image] A1 ▾   [population] 2/9   [farm 3] [mine 2] [factory 1] [colony 1]
```

- **Planet image instead of the type text.** Use the textures the galaxy canvas already uses (`src/lib/assets/images/planet-*.png`, imported in `DrawnPlanet.ts`), about 32px in compact. The type name becomes its accessible label and tooltip.
- **The name carries the planet selector** (the separate `PlanetSelector` chip goes away when there's more than one planet).
- **Population** as the `population` icon with `pop/max` (same values as today's "Pop: 2 | Max: 9").
- **Improvements**: icon + count for each built improvement type, using the existing icons in `src/lib/assets/icons/` (`farm`, `mine`, `factory`, `colony`; `space_platform` is available too). Each icon is tinted by what it produces (farm: food, mine: ore, factory: primary cyan, colony: population), because farm and mine share a house outline and are hard to tell apart at 16–20px. The icons are applied as a CSS mask so they take the tint.
- **Demolish**: the improvements are **one button** (44px under `touch:`), not one tap target per type: four 44px targets don't fit a 320px panel. Its popover lists each improvement ("Farm ×3") with a 44px Demolish button; Demolish closes the popover. Colony demolition still asks for confirmation when it would cost population.
- **One design at every size.** Only the planet type shows as text, and only when `fullHeader` is true (≥ 1280 × 500). Population and improvements are icons and counts at every size.
- **Build Items** starts directly below the header. In compact, drop the "Build Items" heading (the tab already says Planets). The Buildings / Starships subheadings stay.
- **Icons:** start with the existing set. Redraw only after seeing them in use (Space Platform is the weakest).
- The early Figma designs (planet detail modal: avatar, single info strip, icon + count pills) are the inspiration, not the spec: the game has moved on since they were made.

**R2. Planet resources move to Workers & Production** (done with R1, since the header no longer shows them). Build costs are checked against the player's total across all owned planets (`Player.getTotalResourceAmount`), which the top bar already shows, so the planet's own stock is reference information. Show it as an "On planet" row of icon pills (`food`, `production`, `energy`, `ore`, `iridium` icons, replacing the F/P/E/O/I letters), under Worker Assignment and above Resource Production per Year. Fix the production colour (it uses `text-astriarch-food`).

Verify: Planets baselines change on every device (deliberate, review each). Re-run `test:audit` and record the Planets canvas/build-card numbers for iPhone 15 landscape in the findings log.

### B. Touch input on the map (#135)

**R3. A tap just off the grid finds the nearest planet.** In `GalaxyCanvas.svelte`, `if (!clickedHex) return;` runs before the `nearestWithin` search. Run the search when no hex is hit _or_ the hex is empty, for any non-mouse pointer. Test: a near-miss tap just outside an edge hex selects the planet.

**R4. Panning comes back after a lost release.** The `isPrimary` reset in `handlePointerDown` clears `activeTouches` and `pinch` but leaves `stage.draggable(false)`. Call `stage.draggable(true)` in the same reset. Test: drop a `pointerup` during a pinch, then a one-finger pan and a mouse drag both pan.

### C. Layout rules in one place

**R5. Fold duplicated compact/touch rules into `touch:`** (#135) in Dialog, IconButton and GameOptionsView, so the copies can't drift apart.

**R6. Replace the hard-coded `max-width` media queries** in LobbyView, GameOptionsView, AudioControls and Dialog with `[data-compact]` / `compact:`. Done together with R5.

**R7. Remove the unused `breakpoints` store and the layout `console.log`s** in layoutStore.ts.

Verify: `test:mobile` (lobby, game options and dialog baselines). Desktop baselines must not change.

### D. Accessibility: page pinch-zoom (#135)

**R8. Size the layout from the layout viewport, then allow page pinch-zoom again.** Hypothesis to confirm: the layout store reads `window.innerWidth/innerHeight`, which on iOS Safari report the _visual_ viewport and shrink while pinch-zoomed. That would explain why page zoom "resized the whole layout" and led to the `touch-action` lock. If the store used `document.documentElement.clientWidth/clientHeight` (the layout viewport), zoom would only magnify.

- Then remove `html[data-in-game] { touch-action: pan-x pan-y }`, and keep `touch-action: none` on the galaxy canvas only (it handles its own pinch). Panel, chat and event log text can then be enlarged (WCAG 1.4.4).
- Fallback, if real-device testing shows `innerWidth` isn't the cause: scope the lock to the game shell outside the scrolling panels, as #135 suggests.
- Scenario T's `touch-action` assertions change with this.

### E. Allocation slider (#135)

**R9. Holding an arrow key moves smoothly.** [AllocationBar.svelte](../apps/astriarch-frontend/src/lib/components/astriarch/allocation-bar/AllocationBar.svelte) steps from `value`, which only changes when the server echoes it, so a held key resends the same `ADJUST_RESEARCH_PERCENT`. Keep a local pending value that each key step builds on, and drop it once `value` catches up. Test: several key presses before the echo arrive at the expected value (Scenario R).

### F. WebKit and real devices (#135)

**R10. WebKit project.** Add a WebKit Playwright project for at least Scenario T and Scenario R. WebKit is installed locally (2026-12-29); on another machine, run `pnpm --filter astriarch-frontend exec playwright install webkit` first.

Done: a `webkit` project (Desktop Safari profile) runs Scenarios T, R and U with `pnpm --filter astriarch-frontend test:webkit`. Multi-touch steps (pans, pinches, swipes, the page pinch) are sent through the Chrome DevTools Protocol, so those tests are split out and skip in WebKit with that reason; taps, mouse drags, keys and the `touch-action` values run in both.

**R11. Real-iPhone check (manual).** Run `pnpm --filter astriarch-frontend dev --host` and open the LAN URL in iOS Safari (debug with Safari Web Inspector). Check:

- [ ] Tap selects a planet, a pan doesn't; a tap just off the grid selects the nearest planet (R3)
- [ ] Pinch on the canvas zooms around the fingers; one-finger pan works after a pinch (R4)
- [ ] Page pinch-zoom enlarges panel and chat text without changing the layout (R8). If the layout still changes while zoomed, `clientWidth` isn't the fix on iOS: fall back to scoping the lock to the game shell
- [ ] Allocation slider: tap, drag, and vertical swipes still scroll the panel (`touch-pan-y`)
- [ ] Planets header: planet image, pills and the Demolish popover in portrait and landscape (R1)
- [ ] Double-tap doesn't zoom the page in a game

### Done when

- R1–R10 merged with their tests, and `test:e2e` and `test:mobile` pass.
- Deliberate baseline changes (Planets on every device, anything from R5/R6) are listed in the PR.
- R11 results are recorded in the findings log; anything that fails becomes an issue.
- #135 is closed by the PR, or left open with only what real-device testing still needs.

## How to run

- Visual baselines (desktop 1280/1920, iPhone SE, iPhone 15 landscape, iPad Mini): `TEST_BACKEND_PORT=8022 pnpm --filter astriarch-frontend test:visual`
- Mobile gate before merging layout changes: `TEST_BACKEND_PORT=8022 pnpm --filter astriarch-frontend test:mobile` (visual baselines, then the strict audit)
- Update baselines after a deliberate change: `TEST_BACKEND_PORT=8022 pnpm --filter astriarch-frontend test:visual --update-snapshots`
- Device audit: `TEST_BACKEND_PORT=8022 pnpm --filter astriarch-frontend test:audit` (~3 min). It writes `apps/astriarch-frontend/audit-results/REPORT.md` (findings grouped by component, with the devices and screens each one affects), `<project>.json`, and `<project>/<screen>.png` screenshots. It never fails on findings. Regenerate only the report with `node e2e/audit/report.mjs`.
- Audit devices (Chromium with the Playwright device profiles): iPhone SE, iPhone 15 (portrait and landscape), Pixel 7, iPad Mini (portrait and landscape), iPad Pro 11 landscape, Desktop 1280. WebKit: `TEST_BACKEND_PORT=8022 pnpm --filter astriarch-frontend test:webkit` (Scenarios T, R, U; needs `playwright install webkit`).
- Real device: `pnpm --filter astriarch-frontend dev --host`, then open the LAN URL on the phone (Safari Web Inspector on iOS, `chrome://inspect` on Android).

## Status

- [x] Phases 1–6 (#134, 2026-12-28): desktop baselines, device audit, layout rules, layout fixes by area, touch input in Chromium emulation, mobile regression tests. Details are in the logs below.
- [ ] Phase 7: Refinement round 1
  - [x] R1 one-row icon header (2026-12-29)
  - [x] R2 planet resources in Workers & Production, production colour (2026-12-29)
  - [x] R3 near-miss tap off the grid (2026-12-29)
  - [x] R4 panning after a lost release (2026-12-29)
  - [x] R5 fold duplicated compact/touch rules into `touch:` (2026-12-29)
  - [x] R6 hard-coded `max-width` queries to `compact` (2026-12-29)
  - [x] R7 remove `breakpoints` store and layout logging (2026-12-29)
  - [x] R8 layout viewport sizing, page pinch-zoom allowed again (2026-12-29; the iOS cause still to confirm in R11)
  - [x] R9 slider held keys: no change needed, regression test added (2026-12-29)
  - [x] R10 WebKit project for Scenarios T and R
  - [ ] R11 real-iPhone check (manual)

### Completed phases (summary)

1. **Desktop visual baselines**: `e2e/visual/desktop-baselines.spec.ts`, deterministic through the galaxy seed, a seeded `Math.random`, a paused clock and masks.
2. **Device screenshot audit**: `e2e/audit/` (checks, device-audit spec, report), sharing the screen walk in `e2e/helpers/screenWalk.ts`.
3. **Layout decisions**: `layoutRules.ts`, the `data-layout` / `data-compact` attributes and Tailwind variants.
4. **Layout fixes by area**: app shell, canvas overlays, main views, dialogs, lobby and game options.
5. **Touch input**: tap vs pan, pinch-to-zoom, the fingertip hit area, `touch-action`. Real-device check carried into R11.
6. **Lock it in**: device baselines, the strict audit, Scenarios T (touch) and R (slider).

### Decisions log

- 2026-12-29 (Phase 7 scope): one PR covers the Planets header, the planet resources and every item in #135.
  - The planet header uses the same icon design at every size; only the planet type shows as text, with the full header. (#152 changed this: population and improvements had text labels there too.)
  - Planet resources are reference information (costs come from the player's total), so they move under Worker Assignment instead of staying above the fold.
  - Icons: start with the existing set in `src/lib/assets/icons/`; redraw only after seeing them in use. The early Figma designs are inspiration, not a spec.
  - Layout decisions stay viewport-based, with no user-agent detection. Remaining width-only rules (the `breakpoints` store, `max-width` media queries) are removed or moved onto `compact`.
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

- 2026-12-31 (#152 review: planet header at iPad landscape):
  - At 1024x768 (480px sidebar, no type text) the longest row (a three-character planet name, 10/18 population, four improvement types) didn't fit: the N button overlapped the population count by 4.7px, 12.7px short of the 8px gap.
  - Widths without the type text now use tighter spacing (6px gap there, 13.3px free in the longest case) and also 16px icons with a `text-xs` population count (39.2px free). This covers iPad landscape and mouse desktops 1024 to 1279px wide.
  - Scenario U has a new iPad Mini landscape case: one row (≤ 44px), Improvements at the right edge, and N clear of the population count (also checked on desktop).

- 2026-12-29 (Phase 7, PR #136 CI: page pinch-zoom test):
  - The R8 test failed in CI (Linux) with `visualViewport.scale` at 1, while it passed on macOS. Probed in the `mcr.microsoft.com/playwright:v1.65.1-noble` image on a plain page: `Input.synthesizePinchGesture` never zooms Linux Chromium (headless shell, `channel: 'chromium'`, or headed under xvfb, with or without `--enable-pinch`), while two fingers sent as `Input.dispatchTouchEvent` points do.
  - The test now spreads two fingers with the file's `pinch` helper (40 to 240px, 30 moves; a quick 40 to 160px spread zoomed only 1.33x). It still fails with the old `pan-x pan-y` lock (scale stays 1).

- 2026-12-29 (Phase 7, R10: WebKit project):
  - First run of T, R and U in WebKit as they were: 7 passed, 4 failed, every failure "CDP session is only available in Chromium". No WebKit layout or input bug showed: the CSS mask icons in the planet header, taps (Playwright's `touchscreen.tap`), the portrait turn played by tap, and the desktop slider tests all pass.
  - Multi-touch isn't faked with synthetic `PointerEvent`s in WebKit: that would only test our own handlers against our own guesses at Safari's events. Instead the tests are split so each multi-touch step is its own test, skipped outside Chromium with the reason stated (shown as skipped, not passed). Scenario T: tap/touch-action vs pan/pinch; the lost-release test split into a swipe half (Chromium) and a mouse-drag half (both). Scenario R phone: taps vs swipe/vertical scroll.
  - Result: 24 passed and 4 skipped (all WebKit) across both projects. Real iOS touch behaviour is still the R11 check.

- 2026-12-29 (Phase 7, R9: held arrow key on the Research slider):
  - **Not a bug.** #135 assumed AllocationBar's `value` changes only when the server echoes the command back. In fact `webSocketService.sendCommand` runs the command through the CommandProcessor on the client model first (optimistic execution), so the research percent, and the bar's `value`, are current before the next key repeat.
  - Shown by a new check in Scenario R: five ArrowRight `keydown`s dispatched in one task (so no echo can arrive between them) send 5, 10, 15, 20 and 25%, with the unchanged component. A version with a local "unconfirmed values" list was built and then reverted, since it changed nothing.
  - The check stays as a regression guard: if optimistic execution ever stopped covering ADJUST_RESEARCH_PERCENT, it would see the same step sent five times.

- 2026-12-29 (Phase 7, R8: page pinch-zoom):
  - **Layout viewport**: layoutStore reads `document.documentElement.clientWidth/clientHeight` instead of `window.innerWidth/innerHeight`. The inner sizes follow the visual viewport where the browser does that while zoomed (the suspected iOS Safari cause of "page zoom resized the layout"); the client sizes are the box CSS lays out in, and don't move with zoom. The store only publishes a size that changed (a Svelte store counts every object as a change, so the check is explicit).
  - **touch-action**: `html[data-in-game]` is `manipulation` (was `pan-x pan-y`): scrolling and page pinch-zoom work, double-tap zoom stays off, so quick taps on steppers don't zoom the page. The canvas stays `none`.
  - **Test**: Scenario T has a new case on the Pixel 7 landscape profile: a two-finger spread over the view panel (raw CDP touch points) zooms the page (`visualViewport.scale` > 1.5) and the layout (`data-layout`, `data-compact`, `--sidebar-width`, `--header-height`) is unchanged. With the old lock the zoom check fails (scale stays 1).
  - **What Chromium can't show**: with `innerWidth` put back, the test still passes. Chromium keeps `innerWidth` at the layout viewport while pinch-zoomed, so the original bug can't be reproduced here; Playwright's WebKit has no pinch either. Whether `clientWidth` fixes it on iOS is the R11 check.
  - No baseline changed (`test:mobile` passes): Chromium's scrollbars don't take width here, so `clientWidth` equals `innerWidth`. On a desktop browser with classic scrollbars the layout would now be measured without the scrollbar, which is the space it actually has.

- 2026-12-29 (Phase 7, R5–R7: layout rules in one place):
  - **R5**: the rules written twice (under `[data-compact]` and `@media (pointer: coarse)`) are now `touch:` utilities in the markup: IconButton's boxed steppers (`size-5 touch:size-11 touch:text-[18px]`), the dialog close button (on the close in `ui/dialog/dialog-content.svelte`, the only user being `Dialog.svelte`) and the game options checkboxes. For a utility to win, the property it overrides must be a utility too: scoped Svelte CSS is unlayered and beats Tailwind's layers, so the base sizes (IconButton font sizes and stepper size, checkbox size, checkbox-row gap) moved from scoped CSS to utilities as well.
  - **R6**: no `max-width` / `min-width` media queries are left. Anything that narrow is always compact (compact is below 1024 wide), so most of them were already overridden by the compact rules:
    - LobbyView and GameOptionsView (768px): dead apart from the lobby's `overflow-y: auto`, which moved into its compact rule.
    - AudioControls (768px): now under `[data-compact]`.
    - Dialog (640px): the SVG rules targeted the fixed-size SVG branch, which compact never renders. The title rule (`.text-3xl` → 1.5rem) silently beat the title's `compact:text-xl` on phones under 640px. `margin: 1rem` on the `w-full h-full` default-style container pushed it 1rem past the dialog's right edge, which is why the iPhone SE exit dialog was cut off on the right. All three removed.
    - Deliberate baseline change: `visual-iphone-se/dialog-exit-game` (no longer cut off; compact title size). Nothing else changed: desktop, lobby, game options and the steppers are pixel-identical.
  - **R7**: layoutStore.ts lost the unused `breakpoints`, `screenWidth`, `screenHeight`, `aspectRatio` and `layoutActions`, the `console.log`s, and an `onbeforeunload` override that only removed listeners while the page unloaded.
  - `test:mobile` passes. The audit still gives iPads in landscape (coarse pointer, not compact) 44px steppers and dialog close.

- 2026-12-29 (Phase 7, R3 and R4: touch input on the map):
  - **R3**: which planet a tap selects is now a pure function, `planetForTap` in [touchGestures.ts](../apps/astriarch-frontend/src/lib/components/galaxy/touchGestures.ts): the planet in the tapped hex wins; otherwise a touch or pen (never a mouse) gets the nearest planet within 24 screen px, whether the hex was empty or there was no hex at all (just off the grid). GalaxyCanvas used to return early when the click missed the grid. Unit tests cover the off-grid near miss, out of reach, and the mouse cases. There is no e2e test for the off-grid tap: setting one up needs the grid's edge in page coordinates at a zoom where 24px reaches past it.
  - **R4**: the `isPrimary` reset in `handlePointerDown` also turns panning back on (`stage.draggable(true)`). Scenario T has a new test: two synthetic touch `pointerdown`s with no release (a pinch whose `pointerup` was lost), then a one-finger swipe pans, and the same again with a mouse drag. Without the fix the swipe doesn't pan (checked).
  - Checked and dropped: moving the `pointerdown` listener to the capture phase (so the reset runs before Konva's handler). The test passes without it, so Konva reads `draggable` after the press.

- 2026-12-29 (Phase 7, R1 and R2: planet header):
  - **[PlanetHeader.svelte](../apps/astriarch-frontend/src/lib/components/astriarch/planet-header/PlanetHeader.svelte)**: planet image (type as alt text and tooltip; the texture comes from `planetImages.ts`, shared with `DrawnPlanet`), the name or the planet dropdown, population `pop/max`, and the Improvements button with its popover. The improvement order, tints and the label text are a pure module, `planetHeader.ts`, with unit tests.
  - **PlanetSelector** has a `header` variant: the name is the dropdown in the headline style, and the ← B / N → chips are hidden in compact (their B/N hotkeys stay registered). The chips are hidden through a wrapper: ChipButton's scoped `display` rule beats a utility class on the chip itself.
  - **Fit**: at iPhone 15 landscape (320px panel) the row first measured ~323px with all four improvement types (296px available). Compact now uses 16px icons, `text-xs` population and tighter gaps, and fits in one 44px row. Very large counts would wrap to a second row, which is the fallback. At desktop 1280 the labelled version wraps to two rows, by choice (there's room). Since #152 the header never wraps outside compact.
  - **Icons as masks**: the url in `mask: url(...)` must be quoted. Vite inlines small SVGs (farm, mine) as `data:` URIs, which break an unquoted `url()`; the box then filled solid with the tint.
  - **On Planet**: the planet's stored resources, as icon pills, under Worker Assignment. `IconImage` gained a `production` icon. Production is blue, matching the per-turn row (it was in the food colour).
  - The "Build Items" heading is `sr-only` in compact.
  - **Test-only route**: `set-build-state` accepts `farms`, `mines` and `colonies` alongside `factories`.
  - **Scenario U** ([scenario-u-planet-header.spec.ts](../apps/astriarch-frontend/e2e/scenarios/scenario-u-planet-header.spec.ts), default `chromium` project): on desktop and an iPhone 15 landscape profile, with 3 Farms, 2 Mines, 1 Factory and 1 Colony and two planets: the Improvements label, the type alt text, the dropdown, one row (≤ 48px) in compact, 44px Demolish buttons, Demolish queues one item and closes the popover, and the resources are in "On Planet". It attaches screenshots for review.
  - Deliberate baseline change: `game-planets` on all five visual projects. `test:mobile` passes; Planets has 0 error findings on every touch device.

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
