# Frontend E2E Tests (Playwright)

This directory contains end-to-end tests that run the real frontend in a browser and exercise game flows against the backend WebSocket/API stack.

## Structure

- `fixtures/` shared Playwright fixtures (player contexts/pages)
- `helpers/` reusable domain helpers (lobby setup, game options, in-game assertions)
- `scenarios/` top-level test scenarios
- `perf/` performance benchmark, separate from the e2e suite with its own config (see [perf/README.md](perf/README.md))
- `visual/` desktop visual baselines (`toHaveScreenshot`), run only by `test:visual` (see below)
- `audit/` device layout audit (phone and tablet profiles), run only by `test:audit` (see below)
- `global-setup.ts` suite-level cleanup before tests
- `global-teardown.ts` suite-level cleanup after tests

## Commands

From repo root:

- `pnpm --filter astriarch-frontend test:e2e`
- `pnpm --filter astriarch-frontend test:e2e:headed`
- `pnpm --filter astriarch-frontend test:e2e:ui`
- `pnpm --filter astriarch-frontend test:visual` (desktop visual baselines; add `--update-snapshots` after a deliberate visual change)
- `pnpm --filter astriarch-frontend test:audit` (device layout audit, then `audit-results/REPORT.md`)

`test:e2e` runs only the `chromium` project, so the visual and audit projects stay out of CI.

## Visual Baselines

Both suites walk the same screens with `helpers/screenWalk.ts` (`walkScreens`). `visual/desktop-baselines.spec.ts` screenshots every main screen at 1280×720 and 1920×1080 (projects `visual-desktop-1280` and `visual-desktop-1920`) and compares them with `visual/__screenshots__/<project>/<name>-<platform>.png`. It guards the desktop layout during the mobile/tablet work in [docs/plan_mobile_responsive.md](../../../docs/plan_mobile_responsive.md).

To keep the screenshots repeatable, it:

- pins the galaxy seed
- replaces `Math.random` with a seeded PRNG (background stars)
- stubs `/api/highscores` with a fixed leaderboard
- rewrites the lobby's game list (LIST_GAMES / GAME_LIST_UPDATED, via `routeWebSocket`) to a fixed list, keeping the walk's own game
- pins the locale and time zone (the projects' `use`)
- plays at the slowest speed, taking every in-game shot in the first cycle
- pauses the browser clock (`page.clock`) once the game view is up, then steps it by fixed amounts
- masks wall-clock times, the stardate and the accruing decimal resource amounts

Baselines exist only for macOS (`darwin`). Font rendering differs on Linux, so CI would need its own baselines, generated in the CI image.

## Fixture Model

- `fixtures/player.ts` provides isolated browser contexts for named players.
- Use separate player fixtures when validating multiplayer synchronization.
- Keep tests focused on behavior; move repeated interactions into `helpers/`.

## Helper Conventions

- Prefer domain verbs (`openLobby`, `createGame`, `startGame`) over low-level selector calls in scenarios.
- Keep helper waits state-driven (`waitForSelector`, role/testid assertions) instead of fixed sleeps.
- Use test game names prefixed with `__e2e__` so cleanup remains deterministic.

## Data Cleanup

- Tests clean up through backend test route: `POST /api/test/cleanup`.
- Route is only enabled when backend runs with `NODE_ENV=test`.

## Test-Only Backend Routes

All are registered only when the backend runs with `NODE_ENV=test` (see `helpers/cleanup.ts` and `helpers/testBackend.ts`):

- `POST /api/test/cleanup { prefix }` removes `__e2e__`-prefixed games and all sessions.
- `POST /api/test/galaxy-seed { seed | null }` pins (or clears) galaxy generation. The seed is process-wide, so clear it in `afterAll`.
- `POST /api/test/grant-planet { gameName, minHexDistance? }` gives the human player of an in-progress `__e2e__` game the unowned planet nearest its home planet, plus one Scout there. With `minHexDistance` (an integer from 1 to 50; anything else gets a 400), it picks the nearest unowned planet at least that many hexes away. It edits the stored game state directly, so the client must resync (`window.__astriarchTest.requestStateSync()`) to see it. Returns `{ homePlanetId, grantedPlanetId, hexDistance, playerId }`. If no planet qualifies, it responds 500 with `{ error, detail }`, where `detail` is the helper's message (for example "no unowned planet at least 9 hexes from home (farthest is 7)"); `grantPlanet()` includes it in the thrown error.

- `POST /api/test/set-build-state { gameName, resources?, planets? }` sets up "Build Next Ship" scenarios (`setBuildState()`). `resources` (`{ energy?, ore?, iridium?, food? }`) sets the human's stored totals: the amounts go on the home planet and those resources are zeroed on other owned planets. Each `planets` entry (`{ planetId, buildLastStarship?, starshipTypeLastBuilt?, addSpacePlatforms?, factories?, buildQueue? }`) edits a planet the human owns. `buildQueue` (`[{ starshipType, remainingCycles? }]`) replaces the queue without refunds. `remainingCycles` (first item only; a 400 on any later item) leaves that many cycles of the planet's production to finish the item, and gives the planet full production (one Builder, no protest, normal happiness), because a starting home planet has no Builders. It edits the stored game directly, so the client must resync. It returns `{ homePlanetId, ownedPlanetIds, playerId, currentCycle }`. A malformed body gets a 400.

The Playwright config sets `CORS_ORIGIN_LIST` on the e2e backend to the e2e frontend origin, so lobby HTTP fetches do not log CORS console errors.

Outside CI, `reuseExistingServer` is true, so Playwright reuses any backend already listening on `TEST_BACKEND_PORT`. If that backend was started with `NODE_ENV=test` but without `CORS_ORIGIN_LIST` including the e2e frontend origin (`http://localhost:4173`), lobby fetches log CORS console errors and scenario F fails. Stop that backend first, or start it with `CORS_ORIGIN_LIST=http://localhost:4173`.

## Test Page Hook

Setting `window.__ASTRIARCH_TEST__ = true` in an init script (before the app loads) makes `+layout.svelte` lazily load `src/lib/testing/testHooks.ts`, which installs `window.__astriarchTest` (types in `src/lib/testing/testHooksTypes.ts`). The chunk is built only when `import.meta.env.DEV` is true (`vite dev`, which the e2e config uses) or the build runs with `VITE_ASTRIARCH_TEST_HOOKS=true`; production builds leave it out entirely. It exposes owned planets, the selected planet, mobile ship ids, the Fleet Command destination, fleets in transit (each with its destination planet), task notifications, all starship ids, `players()` (every player's id, name and type, the main player first), `requestStateSync()`, `serverClockOffsetMs()` (the measured server clock offset, or null before any sample), `startRecording()` / `stopRecording()`, `waitForMobileShipCount(planetId, count, timeoutMs)`, `waitForOwnedPlanet(planetId, timeoutMs)`, `waitForFleetsInTransitCount(count, timeoutMs)`, `waitForTaskNotification(type, planetId, timeoutMs)`, `waitForNextTick(timeoutMs)` (the next publish with a new `currentCycle`), `waitForGamePaused(paused, timeoutMs)` (the multiplayer store's `gamePaused` equals `paused`), `sendAllMobileShips(fromPlanetId, toPlanetId)` (sends every mobile ship on an owned planet, as Select All and Send Ships do; returns the count), `nearestPlanetNotOwned(fromPlanetId)` (by hex midpoint, or null), `currentCycle()` (the model's cycle, or null), `gamePaused()` (the game is paused waiting for a player) and `showPlayerEliminatedModal(playerName)` (opens the "player destroyed" modal, as PLAYER_ELIMINATED does; scenario P) and `addActivityNotification(message)` (adds an `info` entry to the Activity list, as a server event does; scenario Q). Fleet samples include `totalTravelDistance`. While recording, it subscribes to `clientGameModel` (no timers) and records each publish as a model sample paired with the Fleet Command DOM after Svelte flushed. All `waitFor*()` methods resolve from a store subscription (`clientGameModel`, or `multiplayerGameStore` for `waitForGamePaused`; no polling) and reject after a single timeout. Scenarios F, G and M use them for every model wait. The exception is the wait for `window.__astriarchTest` itself, which runs before the hook exists. The canvas and DOM waits (scenario F's home-planet selection on the canvas, and scenario G's error-page check after a crash) are not model waits.

Port 4173 is also Vite's default `vite preview` port. Outside CI, Playwright reuses a server already listening there, so a stray `vite preview` of a production build has no hook and scenario F fails at the hook wait. Stop it and rerun.

## Scenario F (issue #80) Variants and Failure Messages

`scenarios/scenario-f-fleet-landing-view.spec.ts` lands a Scout on the planet open in Fleet Command and compares model and view on every tick. It runs as named variants, one test each (title suffix `[name]`; filter with `-g <name>`):

- `baseline`: seed 20261125, the nearest unowned planet (1 hex), Send clicked immediately.
- `far-at-advance`: seed 20260101, a planet 3 hexes away, Send timed so the client lands about 100ms after a server game clock tick (inside the tick's advance).

On Very Fast, a flight takes exactly `hexDistance x 10s`, and the server's game clock ticks every 10s. So a longer flight lands at the same point in the tick interval as it was sent. The tick times come from `POST /api/test/game-clock` (`lastTickAt`), read every 50ms. Only the Send time changes that, which is why `far-at-advance` waits before clicking Send.

Seeds and distances are pinned in `apps/astriarch-backend/src/utils/testScenarios.spec.ts`, so galaxy generation drift fails there first. Keep that table in step with the spec's variant lists.

For a wider local soak (three seeds; the nearest planet plus 3-hex flights landing at -250, 0, 100, 250 and 5000ms from an advance; 18 variants), run:

```sh
SCENARIO_F_SOAK=1 TEST_BACKEND_PORT=8022 pnpm --filter astriarch-frontend exec playwright test e2e/scenarios/scenario-f-fleet-landing-view.spec.ts --retries=0
```

Use `--retries=0` so an intermittent reproduction is not hidden by a retry. Add `--repeat-each=N` for more runs. The soak never runs in CI.

Each test attaches `fleet-landing-timeline-<variant>.json` (samples, websocket frames, console output, and `launchWallMs`, `projectedLandingMs`, `fleetLaunchedRecvMs`, `serverTicksMs`, `achievedOffsetMs`). `achievedOffsetMs` is the time from the nearest server game clock tick to the first sample showing the landed ship. It is recorded, not asserted, because the tick grain and click latency blur the aim by a few hundred ms. If it is more than 1s from the target (mod 10s), the test gets a `phase-miss` annotation. That is informational and does not fail the test.

Failure messages start with `[variant <name> seed=... minHex=... hex=... targetOffset=... achievedOffset=...]`:

- `SELECTION BUG at seq k ...` means Fleet Command's selected planet, or the planet it showed, moved off the watched planet during recording. It is listed first because it can cause follow-on VIEW or SYNC lines.
- `VIEW BUG at seq k: model [...] view [...]` means the store had the ships but the rendered ship cards did not. Nearby websocket frames are listed.
- `VIEW BUG: model reached N ships at seq k but the view never did` means the model showed the landed ship but no ship card for it ever rendered (the view must match the model on every sample; there is no lag tolerance).
- `SYNC BUG: model dropped ... after <frame>` means the model had the landed ship and then lost it. The last server frame before the drop is named.
- Checksum mismatches, "Fleet data refreshed" resyncs, page errors, `each_key_duplicate` and any console error also fail the test. The console-error allowlist is empty on purpose.

Scenarios F and G pick the destination with `clickDestinationPlanet()` (`helpers/fleetScenario.ts`). If the canvas click picks a different planet, setup fails at once with `wrong destination: expected planet X, got Y` (and a `wrong-destination-X.png` screenshot) instead of a later landing or capture timeout. After Send, `expectFleetHeadedTo()` checks the fleet in transit is headed to the intended planet. When the destination has to be dragged into view, the drag starts at the first sampled canvas point no overlay covers; if every sample is covered, setup fails with a `planet-X-no-drag-start.png` screenshot.

## Scenario G (issue #83): Capturing an Enemy Planet

`scenarios/scenario-g-capture-large-fleet.spec.ts` sends a large mixed fleet (47 ships: 10 Scouts, 10 Destroyers, 15 Cruisers, 12 Battleships; strength 744) to the Easy AI's home planet T and captures it. Issue #83 was a Svelte `each_key_duplicate` thrown at that point. SvelteKit's route error boundary caught it and replaced the whole game with its default error page ("500 / Internal Error").

The cause was the task notification key. `TaskNotificationPanel` keyed tasks by `type + planetId`, and `TaskNotificationType` is a numeric enum, so the key was a sum. A captured planet always gets an empty build queue, so (BuildQueueEmpty = 0, T) has key `T`. That collides with (CitizensProtesting = 2, T-2), (InsufficientFood = 1, T-1), and so on. The key is now the string `` `${type}:${planetId}` `` (`src/lib/components/astriarch/notification/taskNotificationList.ts`).

The scenario sets the game up through the test-only route `POST /api/test/setup-fleet-attack { gameName, scouts?, destroyers?, cruisers?, battleships? }`. Each count is an integer from 0 to 200; anything else gets a 400. Use `setupFleetAttack()` in `helpers/testBackend.ts`. With seed 20261125 (2 systems x 4 planets), the route:

- gives the human the staging planet S = T+2, holding the fleet
- gives the AI planet R = T+1, so capturing T does not destroy the AI and end the game
- gives the human planet C = T-2 and sets every citizen there protesting (with a food buffer)

S and R are in T's system only because T is the first planet of its system for this seed; C is in the human's home system.

The route edits the stored game directly, so the client must resync afterwards. The layout (T = H+4, and the S to T distance) is pinned in `apps/astriarch-backend/src/utils/testFleetAttackScenario.spec.ts`.

C is seeded with protest because the protest on a freshly captured planet is random (each citizen has a 1 in 3 chance of being content), and gameplay randomness is not seeded. With protest on C, its task (CitizensProtesting, C) has the old key (T-2)+2 = T. So the collision with T's BuildQueueEmpty task is certain. It does not depend on chance.

The test fails immediately with `ISSUE #83: each_key_duplicate after capturing planet T: <error>`. The message continues with `PAGE CRASHED: ...` if the game UI was replaced by the error page; a screenshot is saved as `issue-83-crash.png`. After a capture without errors, it checks:

- the game UI (`view-game`) is still rendered
- a `PLANET_CAPTURED` event arrived and no fleet is left in transit
- ship ids are unique, and Fleet Command on T shows exactly the model's ships
- the task panel renders each (type, planet) once and matches the model
- there are no page errors, console errors (empty allowlist) or fleet resyncs

It attaches `scenario-g-timeline.json`, which holds the setup result, websocket frames and client events, console output, task snapshots before and after, and Fleet Command samples recorded from Send onwards. If `each_key_duplicate` fired, it also adds an `issue-80-observation` annotation. That annotation says what the Fleet Command view did after the error.

The test page hook also exposes `taskNotifications()`, which lists (type, planetId) pairs in panel order, and `allStarshipIds()`, which covers every owned planet's ships plus fleets in transit. The task panel shows one group per task type, `data-testid="task-group"` with `data-task-type` and `data-planet-ids` (comma-separated, in display order); the scenario opens every group with a `task-group-toggle` and reads its rendered `task-item` rows, and reads a group with one planet from `data-planet-ids`.

## Scenario I: Build Next Ship Auto-Queue

`scenarios/scenario-i-build-next-ship.spec.ts` covers the client-side auto-queue that re-queues a planet's last ship (`planet.buildLastStarship`, `BuildNextShipAutoQueue` driven by `WebSocketService`). Each test starts its own game (seed 20261125, one Easy AI) and sets it up with `set-build-state`:

- `I1` and `I2` are guards: one planet, then two planets in the same cycle, finish a Scout with plenty of resources, and each is queued again.
- `I3`: a Battleship finishes while unaffordable, then resources recover without a sync or another build. It must be queued once affordable.
- `I4`: the client thinks it can afford the Battleship (`setLocalPlanetResources`) but the server rejects the auto-queue. Once resources really recover, it must still be queued.
- `I5`: another planet's last ship is missing a prerequisite (a Destroyer with no Factory), so `getEligibleBuildLastShipPlanetList` does not list it. It must not block the home planet, which must still be re-queued on two consecutive builds. The local-validation branch (eligibility and `CommandProcessor` disagree) is unit-tested in `src/lib/services/buildNextShipAutoQueue.spec.ts`.
- `I6`: an empty queue arrives in a state sync (resume or resync), with no client-side build. It must be filled.
- `I7`: turning Build Next Ship on with an empty queue must queue the last ship.
- `I8`: the player removes the auto-queued ship. The queue must stay empty across a cycle boundary and a state sync, with no new auto-queue command.

Each cycle, and after each full state sync, the auto-queue only retries "armed" planets: ones that finished a build, arrived in a sync with a newly empty queue, or had the option turned on. Emptying a Build Next Ship planet's queue therefore still pauses it, and a rejected or locally failing planet is retried next cycle without blocking the others.

Production accrues on every clock advance, and the server advances while it handles `SYNC_STATE`. So a near-complete item (`remainingCycles: 0.5`) is set up right after a server game clock tick, and the client builds it itself about half a cycle later. Failures read `BUILD NEXT SHIP did not queue on planet P within 20000ms after <trigger>`, followed by the planet state and whether `Player.getEligibleBuildLastShipPlanetList` lists the planet. Each test attaches `build-next-ship-<test>.json` with the tracked websocket frames.

The test page hook adds `buildLastShipState(planetId)`, `starshipTypeCount(planetId, type)`, `setBuildLastStarship(planetId, enabled)` (the same command the Planet Overview checkbox sends), `removeBuildQueueItem(planetId, index)` (the same command the Planet Overview remove button sends), `setLocalPlanetResources(planetId, resources)` (client model only, to simulate drift), `waitForStarshipTypeCount(...)` and `waitForBuildQueueLength(...)`.

## Scenario J: Fleet Motion Across Server Round Trips

`scenarios/scenario-j-fleet-motion-smoothness.spec.ts` sends the home planet's quick-start Scout (seed 20261125) to a nearby planet the player doesn't own and records every fleet-layer draw: a Konva `draw` listener on the `fleet` layer reads the icon named `fleet-icon` with the fleet's `fleetId` attribute. It also records every `clientGameModel` publish (`startRecording()`). Each variant delays every backend websocket frame by `oneWayMs` in each direction with `page.routeWebSocket`, so round trips are as long as on a real network:

- `latency-250ms`: 250ms each way, Very Fast, nearest planet.
- `no-added-latency`: the local round trip only.
- `late-click`: no added delay. Send is clicked 150ms after a game tick, from the page (`waitForNextTick()`). The command carries the cycle of the tick before the click; the server launches the fleet at that cycle, and its `FLEET_LAUNCHED` arrives before the client's next tick.
- `normal-speed-far`: 50ms each way, Normal speed, the third-nearest planet, Send clicked 120ms after a tick.
- `client-clock-behind`: 20ms each way, with the page's clock 1.5s behind the server's (an init script overrides `Date` and `performance.timeOrigin`, as on a machine whose clock is off at page load). The client measures the offset and runs its game clock on the server's clock, so the server still launches at the client's cycle and the fleet lands normally.
- `client-clock-ahead`: the same with the page's clock 1.5s ahead of the server's.
- `client-clock-steps-back`: 20ms each way. After clock sync the page's `Date` steps 3s back (`performance.timeOrigin` stays, as when the OS corrects the clock), and Send is clicked at least 6 ticks and 1s later. The game clock runs on the monotonic clock, so it keeps running and the server launches at the client's cycle.

In every variant the Send click and its timestamp are taken in the page (after waiting for the button to be enabled).

Progress is measured along the route (0 at the home planet's centre, 1 at the destination's). Failures read:

- `TAKEOFF DELAY`: the fleet was not drawn moving (past 0.02% of its route) within 300ms of the Send click. The fleet used to wait at the planet until the client's clock reached the server's launch cycle.
- `TAKEOFF STALL`: in the first 3s after the click, the fleet was drawn at under 25% of its speed for more than 250ms.

- `LAUNCH JUMP`: the fleet moved back more than 0.2% of its route between two draws. The server's `FLEET_LAUNCHED` used to reset the optimistic fleet to the start of its route.
- `SPEED SPIKE`: the fleet moved forward more than twice its speed (plus 0.5% of the route) between two draws.
- `LANDING GAP`: the fleet stopped being drawn before the server's conflict resolution removed it from the model. A fleet awaiting resolution used to disappear on arrival, a round trip before the planet changed hands.
- `EARLY VANISH`: the fleet was last drawn short of 95% of its route when the resolution came.
- `SERVER TIMELINE`: after `FLEET_LAUNCHED`, the client's model was more than 30ms of flight off the server's timeline (the fleet left at `launchCycle` at 1 parsec per cycle). A client ahead of the server reaches the planet first and asks for a resolution the server can't give yet. This happened when the server launched after the client's cycle (the `late-click` case).
- `LANDING DELAY`: the server resolved the arrival more than a round trip plus 700ms after the client's model reached the planet. With synced clocks the time advance sent when the client's fleet arrives resolves it.
- `CLOCK SYNC` (skewed variants): before the click, the client's measured server clock offset (`serverClockOffsetMs()`) was more than 100ms off the page clock's skew.
- `CLOCK STEP` (`client-clock-steps-back`): after the page's `Date` stepped, the measured offset was more than 100ms off the skew.
- `LAUNCH LAG`: the server's `launchCycle` was more than 5ms (of game time) after the `SEND_SHIPS` command's `clientCycle`.

How the client avoids these:

- The fleet is drawn from the Send click: `GalaxyCanvas` draws the planets' outgoing fleets too, where a sent fleet waits for the next tick.
- `FLEET_LAUNCHED` carries `launchCycle`, and the client places the fleet by the cycles since then (`EventApplicator`), instead of putting it back at the start. If the server launched after the client's cycle, the model is behind the start of the route until the client's clock catches up.
- The client's game clock runs on the server's clock (`src/lib/services/serverClock.ts`), measured against the page's monotonic clock (`performance.timeOrigin + performance.now()`), so a change to the computer's clock during a game doesn't reach it. Pings, time advances and commands are answered with the server's receive and send times, and the client estimates the clock offset from those round trips (NTP style, server processing excluded). The first measurement and any forward correction are applied at once; a backward correction is slewed at up to 5% slow (held still if over 1s), so the clock never runs backwards. A sample whose error bounds don't overlap the current estimate (a clock stepped) clears the older samples.
- The server launches a fleet at the command's `clientCycle` when that is at most 500ms behind the server's cycle when the command arrived, and never later than its current cycle (`apps/astriarch-backend/src/utils/clientCycleTolerance.ts`). With synced clocks, client and server launch at the same cycle. `ADVANCE_GAME_TIME` always advances the game to the server's own time.
- If the server still launches later (a connection slower than that bound), `FleetMotion.setLaunchLead()` draws the fleet starting at half speed, by the measured launch lag (`launchLag` in `src/lib/services/serverRoundTrip.ts`, 0 until a lag is measured), until that event arrives. Any difference left over is eased out. A fleet drawn ahead of its model (including a model behind the start of the route) keeps moving at half speed until the model catches up, so it takes off at once and never moves back.
- A fleet headed to a planet the player doesn't own stays drawn while it awaits resolution. `FleetMotion.setArrivalDelay()` slows it over the end of the flight so it reaches the planet about when the resolution is expected (`expectedArrivalResolutionMs()` in `src/lib/services/serverRoundTrip.ts`: a running average of arrival resolutions, each measured from the time advance request that resolved it, or the command round trip until one was measured). If the resolution is late, the fleet keeps creeping in. While an arrival is unresolved, the game tick asks the server again after 1s, 2s and 4s, then at most every 8s (`src/lib/stores/arrivalRetry.ts`), as a safety net for a clock correction that is still slewing or a lost answer.

Each test attaches `fleet-motion-timeline-<variant>.json`, which holds the draws (with progress), the model samples, the delayed frames with their delivery times and cycles (`clientCycle`, `currentCycle`, `launchCycle`), and the client console lines about launches and arrivals.

## Scenario Q (issue #125): Battle Report Anchor

`scenarios/scenario-q-battle-report-anchor.spec.ts` reuses scenario G's setup (seed 20261125, one Easy AI, a staged fleet next to the AI home planet) and sends the fleet with `sendAllMobileShips`, so no canvas click is needed. After the capture it clicks the "captured" event log entry, checks the clicked battle's report is the one that opened, shows `Win Chance: 99%` and its top sits at the top of the Activity list, turns off native scroll anchoring (`overflow-anchor`) on the list so only the app's anchor can hold the report, adds an event with `addActivityNotification`, and checks the report's top has not moved. The rule that drops the anchor for an off-screen report is covered by the `entryIntersectsView` unit tests.

## data-testid Contract

The scenarios rely on these stable selectors:

- `show-lobby-btn`
- `view-lobby`
- `view-game-options`
- `view-game`
- `connection-status`
- `create-game-btn`
- `game-item-<gameId>`
- `join-game-btn`
- `resume-game-btn`
- `game-name-input`
- `player-name-input`
- `opponent-slot-1`
- `opponent-slot-2`
- `opponent-slot-3`
- `start-game-btn`
- `send-ships-btn`
- `notification-error`
- `view-fleet-command` (with `data-selected-planet-id`, the planet Fleet Command is showing)
- `ship-card` (with `data-ship-id`, one per rendered ship in Fleet Command)
- Konva node name `fleet-icon` (with the `fleetId` attribute) on the galaxy canvas `fleet` layer, one per drawn fleet
- `task-group` (with `data-task-type` and `data-planet-ids`, one per task type that has tasks); inside it `task-group-next` (selects the next planet) and, for two or more planets, `task-group-toggle`
- `task-item` (with `data-task-type` and `data-planet-id`, one per planet in an expanded task group)
- `activity-entry` (with `data-activity-id`, one per entry in the Activity view list)
- `event-log` (the in-game event log), with `event-log-entry` (with `data-planet-id` when the event names a planet), `event-log-toggle` (collapse/expand) and `event-log-new` (the "N new" pill shown while scrolled up)

When changing UI components, preserve these ids or update helpers/scenarios in the same change.

## Device Audit

`audit/device-audit.spec.ts` runs the same walk on each `audit-*` project (iPhone SE, iPhone 15 portrait and landscape, Pixel 7, iPad Mini portrait and landscape, iPad Pro 11 landscape, Desktop 1280; device profiles in Chromium). On each screen it saves a screenshot and runs `audit/checks.ts` in the page:

- page overflow
- interactive elements that are clipped, can't be scrolled to, or are covered
- tap targets under 44px
- text under 12px
- the galaxy canvas's share of the viewport

A walk step that fails on a device (for example a tab that is off screen) is recorded with Playwright's reason, and the walk goes on. Nothing is asserted. Output goes to `audit-results/` (gitignored): `<project>.json`, `<project>/<screen>.png`, and `REPORT.md` from `audit/report.mjs`, which groups findings by component across devices. Findings and plans are tracked in [docs/plan_mobile_responsive.md](../../../docs/plan_mobile_responsive.md).
