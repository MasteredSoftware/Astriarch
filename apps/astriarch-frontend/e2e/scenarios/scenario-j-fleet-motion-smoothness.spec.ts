/**
 * Scenario J — a fleet's drawn motion stays smooth across server round trips.
 *
 * The client launches a fleet optimistically on Send and starts moving it at once. Two
 * server round trips used to show up on the canvas:
 *
 *   LAUNCH JUMP — the server's FLEET_LAUNCHED event reset the optimistic fleet to the start
 *                 of its route, so the fleet jumped back by the distance it flew during the
 *                 round trip.
 *   LANDING GAP — a fleet reaching a planet the player doesn't own waits (awaiting conflict
 *                 resolution) for the server to resolve it. It disappeared as soon as the
 *                 client reached the planet, then the planet changed hands a round trip
 *                 later, so the fleet looked landed while nothing had happened yet.
 *
 * Each variant delays every backend websocket frame by `oneWayMs` in each direction
 * (page.routeWebSocket), so the round trips are as long as on a real network. The home
 * planet's quick-start Scout flies to the nearest planet the player doesn't own, and every
 * fleet-layer draw is recorded (a Konva layer `draw` listener, no polling) along with every
 * clientGameModel publish (window.__astriarchTest.startRecording()).
 *
 * Checks, on route progress (0 at the home planet's centre, 1 at the destination's):
 *   TAKEOFF DELAY — the fleet is drawn moving within TAKEOFF_MAX_MS of the Send click, even
 *                   when the server launches it later than the client (a clock behind).
 *   TAKEOFF STALL — it is never drawn near standstill for long while it takes off.
 *   LAUNCH JUMP   — progress never moves back by more than BACKWARD_TOLERANCE between draws.
 *   SPEED SPIKE   — progress never moves forward much faster than the fleet's speed.
 *   LANDING GAP   — the fleet is drawn until the server's resolution removes it from the
 *                   model (within FRAME_SLACK_MS), so it never disappears before the planet's
 *                   fate is known.
 *   EARLY VANISH  — when it is removed, the fleet was drawn close to the destination
 *                   (progress >= MIN_FINAL_PROGRESS), not partway along its route.
 *   CLOCK SYNC    — with a skewed page clock, the measured server clock offset matches the
 *                   skew (within CLOCK_SYNC_TOLERANCE_MS) before the click.
 *   CLOCK STEP    — after the page's Date steps mid-game, the measured offset still matches
 *                   the skew (within CLOCK_SYNC_TOLERANCE_MS): the game clock runs on the
 *                   page's monotonic clock, which a wall-clock step doesn't move.
 *   LAUNCH LAG    — the server launches the fleet at the command's client cycle (within
 *                   LAUNCH_LAG_MAX_MS).
 *   LANDING DELAY — the server resolves the arrival within a round trip (plus
 *                   LANDING_DELAY_SLACK_MS) of the client's model reaching the planet; in
 *                   speed-change-in-flight, also after the game speed changes mid-flight.
 *   SERVER CYCLE  — in speed-change-in-flight, once SPEED_SWITCH_SETTLE_MS have passed since
 *                   the server's switch point, the client's cycle matches the server's
 *                   (switchCycle plus the time since switchedAt at the new speed, within
 *                   TIMELINE_TOLERANCE_MS): a client that ticked past the switch point must
 *                   re-anchor to the server's clock instead of staying off it for good. The
 *                   variant holds the speed frame (speedFrameHoldMs, longer than a tick) so a
 *                   tick always lands past the switch point, which makes the check
 *                   deterministic rather than depending on where a tick falls.
 * The game speed changes at the server's switchedAt (from the GAME_SPEED_ADJUSTMENT payload,
 * converted with the client's measured clock offset), not when the message arrives.
 * The timeline is attached as `fleet-motion-timeline-<variant>.json`.
 */

import { writeFileSync } from 'node:fs';
import {
	test,
	expect,
	type Page,
	type BrowserContext,
	type WebSocketRoute
} from '@playwright/test';
import { openLobby, waitForConnected, createGame } from '../helpers/lobby';
import { setOpponentSlot, startGame, OpponentType } from '../helpers/gameOptions';
import { waitForGameView, openFleetCommandView, assertNoDesyncError } from '../helpers/inGame';
import { cleanupTestData, testGameName } from '../helpers/cleanup';
import { setGalaxySeed } from '../helpers/testBackend';
import { PAGE_HELPERS_SCRIPT } from '../perf/perfScenario';
import {
	GAME,
	parseFrame,
	selectById,
	setCheckbox,
	clickDestinationPlanet,
	expectFleetHeadedTo
} from '../helpers/fleetScenario';
import type { FleetViewSample } from '../../src/lib/testing/testHooksTypes';

const SEED = 20261125;
const BACKEND_PORT = process.env.TEST_BACKEND_PORT ?? '8002';
/** Game speed option values (GameSpeed) and their ms per cycle. */
const VERY_FAST = { option: '5', msPerCycle: 10_000 };
const FAST = { option: '4', msPerCycle: 20_000 };
const NORMAL = { option: '3', msPerCycle: 30_000 };
/** Largest backward step allowed between two draws, as a fraction of the route. */
const BACKWARD_TOLERANCE = 0.002;
/** A forward step may be this many times the expected distance for its time, plus SPEED_SLACK. */
const SPEED_FACTOR = 2;
const SPEED_SLACK = 0.005;
/** The resolution publish is drawn on the next animation frame. */
const FRAME_SLACK_MS = 50;
/** Route progress the fleet must have reached when the server's resolution removes it. */
const MIN_FINAL_PROGRESS = 0.95;
/**
 * The server's resolution must come within one round trip (2 x oneWayMs) plus this of the
 * client's model reaching the planet: the client asks for it on the tick that notices the
 * arrival, so a longer wait means the server didn't resolve it on that request.
 */
const LANDING_DELAY_SLACK_MS = 700;
/**
 * After FLEET_LAUNCHED, the client's model must follow the server's timeline: the fleet
 * left at launchCycle and flies 1 parsec per cycle (no propulsion research). It may be off
 * by at most this much flight time. A client ahead of the server reaches the planet first
 * and asks for a resolution the server can't give yet (LANDING DELAY).
 */
const TIMELINE_TOLERANCE_MS = 30;
/**
 * Takeoff: the fleet must be drawn moving (off the home planet: past TAKEOFF_MIN_PROGRESS of
 * its route) within TAKEOFF_MAX_MS of the Send click, however far the server's clock is from
 * the client's. TAKEOFF_STALL checks its speed.
 */
const TAKEOFF_MAX_MS = 300;
const TAKEOFF_MIN_PROGRESS = 0.0002;
/**
 * In the first TAKEOFF_WINDOW_MS after the click, no stretch of more than STALL_MIN_MS (between
 * draws, or from the click to the first draw) may move slower than STALL_MIN_RATE of its speed.
 */
const TAKEOFF_WINDOW_MS = 3000;
const STALL_MIN_MS = 250;
const STALL_MIN_RATE = 0.25;
/**
 * CLOCK SYNC: with a skewed page clock, the client's measured server clock offset must be
 * within this of the skew (server minus page clock = -clientClockSkewMs) before the click.
 * CLOCK STEP uses it too, after the page's Date steps.
 */
const CLOCK_SYNC_TOLERANCE_MS = 100;
/**
 * SERVER CYCLE: after a speed change, the client may be off the server's cycle until its
 * message arrives and the clock re-anchors (a round trip, the speed frame's hold, a tick and
 * the hold after a slowdown). Samples this long after the switch point are checked. The
 * re-anchor hold is about lateness x (newMsPerCycle / oldMsPerCycle - 1): at 2x (speed 5 to 4)
 * and a lateness of about 350ms that is about 350ms, so it fits. A larger slowdown or a longer
 * speedFrameHoldMs must scale this by the speed ratio.
 */
const SPEED_SWITCH_SETTLE_MS = 1500;
/**
 * LAUNCH LAG: the server's launchCycle may be at most this much (ms of game time) after the
 * SEND_SHIPS command's clientCycle. With synced clocks the server launches at the client's cycle.
 */
const LAUNCH_LAG_MAX_MS = 5;
/**
 * After the page's Date steps (clientClockStepMs), the game runs on for at least this many
 * ticks and STEP_SETTLE_MS before the click, so a game clock that the step held still would
 * send the command's cycle more than the server's tolerance behind.
 */
const STEP_SETTLE_TICKS = 6;
const STEP_SETTLE_MS = 1000;
const NOTABLE_CONSOLE =
	/advancement|pending arrival|Syncing optimistically|FLEET_LAUNCHED|resolution|drift/i;

interface Variant {
	name: string;
	/** Added delay for every backend websocket frame, each direction. */
	oneWayMs: number;
	/**
	 * Extra time the page receives a GAME_SPEED_ADJUSTMENT frame later (the frames behind it
	 * wait too, so the order is kept). Longer than a client tick (MS_PER_TICK, 200ms), so a tick
	 * always lands between the server's switchedAt and the message's arrival: the client is
	 * then past the switch point and must re-anchor, which SERVER CYCLE checks.
	 */
	speedFrameHoldMs?: number;
	speed: { option: string; msPerCycle: number };
	/** The destination: 0 = the nearest planet the player doesn't own, 1 = the next one, ... */
	destinationRank: number;
	/**
	 * Click Send this long after a game tick (in the page), or null to click at once. The
	 * command carries the cycle of the tick before the click, so a late click makes the
	 * server launch the fleet that much after the client's cycle.
	 */
	sendAfterTickMs: number | null;
	/**
	 * The page's clock runs this far off the server's (negative: behind), by overriding Date and
	 * performance.timeOrigin in an init script, as on a machine whose clock is off. The client
	 * measures the offset and runs its game clock on the server's clock, so its cycles still
	 * match the server's (CLOCK SYNC, LAUNCH LAG).
	 */
	clientClockSkewMs: number;
	/**
	 * The page's Date steps by this much (ms) mid-game, after clock sync and at least
	 * STEP_SETTLE_MS before the click, as when the OS corrects the clock; performance.timeOrigin
	 * stays put. The game clock runs on the monotonic clock, so it doesn't move (CLOCK STEP,
	 * LAUNCH LAG). 0: no step.
	 */
	clientClockStepMs: number;
	/** Fly to the planet and check the landing. False stops TAKEOFF_WINDOW_MS after the click. */
	checkLanding: boolean;
	/**
	 * Change the game speed (with the in-game speed slider) this long after FLEET_LAUNCHED,
	 * while the fleet flies. The server's last snapshot is then that long before the change
	 * (the SEND_SHIPS command advanced it), so a server that counted that time at the new
	 * speed would fall behind or ahead of the client and resolve the arrival late (LANDING
	 * DELAY). Null: no change. Must be after TAKEOFF_WINDOW_MS (TAKEOFF STALL uses `speed`).
	 */
	speedChange: { to: { option: string; msPerCycle: number }; afterLaunchMs: number } | null;
}

const VARIANTS: Variant[] = [
	{
		name: 'latency-250ms',
		oneWayMs: 250,
		speed: VERY_FAST,
		destinationRank: 0,
		sendAfterTickMs: null,
		clientClockSkewMs: 0,
		clientClockStepMs: 0,
		checkLanding: true,
		speedChange: null
	},
	{
		name: 'no-added-latency',
		oneWayMs: 0,
		speed: VERY_FAST,
		destinationRank: 0,
		sendAfterTickMs: null,
		clientClockSkewMs: 0,
		clientClockStepMs: 0,
		checkLanding: true,
		speedChange: null
	},
	// The command carries the cycle of the tick ~150ms before the click; the server launches
	// at that cycle (within its tolerance), and its FLEET_LAUNCHED arrives before the client's
	// next tick
	{
		name: 'late-click',
		oneWayMs: 0,
		speed: VERY_FAST,
		destinationRank: 0,
		sendAfterTickMs: 150,
		clientClockSkewMs: 0,
		clientClockStepMs: 0,
		checkLanding: true,
		speedChange: null
	},
	{
		name: 'normal-speed-far',
		oneWayMs: 50,
		speed: NORMAL,
		destinationRank: 2,
		sendAfterTickMs: 120,
		clientClockSkewMs: 0,
		clientClockStepMs: 0,
		checkLanding: true,
		speedChange: null
	},
	// The page's clock is 1.5s behind the server's: after clock sync the server still launches
	// at the client's cycle, and the first time advance resolves the arrival
	{
		name: 'client-clock-behind',
		oneWayMs: 20,
		speed: VERY_FAST,
		destinationRank: 0,
		sendAfterTickMs: null,
		clientClockSkewMs: -1500,
		clientClockStepMs: 0,
		checkLanding: true,
		speedChange: null
	},
	// The page's clock is 1.5s ahead of the server's: the client must not reach the planet
	// before the server can resolve it
	{
		name: 'client-clock-ahead',
		oneWayMs: 20,
		speed: VERY_FAST,
		destinationRank: 0,
		sendAfterTickMs: null,
		clientClockSkewMs: 1500,
		clientClockStepMs: 0,
		checkLanding: true,
		speedChange: null
	},
	// The page's Date steps 3s back mid-game: the game clock keeps running on the monotonic
	// clock, so the command's cycle is still the server's and the server launches at it
	{
		name: 'client-clock-steps-back',
		oneWayMs: 20,
		speed: VERY_FAST,
		destinationRank: 0,
		sendAfterTickMs: null,
		clientClockSkewMs: 0,
		clientClockStepMs: -3000,
		checkLanding: true,
		speedChange: null
	},
	// The game slows from speed 5 to 4 mid-flight, 3.5s after the server's last snapshot: the
	// server and every client switch at the same point, so the arrival still resolves on the
	// client's first request
	{
		name: 'speed-change-in-flight',
		oneWayMs: 20,
		speedFrameHoldMs: 300,
		speed: VERY_FAST,
		destinationRank: 0,
		sendAfterTickMs: null,
		clientClockSkewMs: 0,
		clientClockStepMs: 0,
		checkLanding: true,
		speedChange: { to: FAST, afterLaunchMs: 3500 }
	}
];

interface FleetDraw {
	/**
	 * Page clock (Date; skewed in the client-clock-behind/ahead variants, stepped in
	 * client-clock-steps-back).
	 */
	wallMs: number;
	/** Every fleet icon on the layer. */
	icons: { id: number; visible: boolean; x: number; y: number }[];
}

interface FrameLog {
	wallMs: number;
	dir: 'to-page' | 'to-server';
	type: string;
	events?: string[];
	/** The command type of a GAME_COMMAND frame. */
	command?: string;
	/** Cycles the frame carries: clientCycle (requests), currentCycle and launchCycle (events). */
	cycles?: Record<string, number>;
	/** A GAME_SPEED_ADJUSTMENT frame's switch point: the server's time and cycle. */
	speedSwitch?: { switchedAt: number; switchCycle: number };
}

/**
 * Delays every frame between the page and the backend by `oneWayMs` and logs it when it is
 * delivered. Order is kept: each direction is one FIFO. With `speedFrameHoldMs`, a
 * GAME_SPEED_ADJUSTMENT frame to the page is held that much longer, and the frames behind it
 * are delivered after it.
 */
async function routeWithLatency(
	page: Page,
	oneWayMs: number,
	log: FrameLog[],
	speedFrameHoldMs = 0
): Promise<void> {
	const record = (dir: FrameLog['dir'], raw: string | Buffer) => {
		const msg = parseFrame(raw);
		if (!msg) return;
		const events =
			msg.type === 'CLIENT_EVENT'
				? ((msg.payload?.events as { type?: string }[] | undefined) ?? []).map((e) => e.type ?? '?')
				: undefined;
		const p = msg.payload as
			| {
					clientCycle?: number;
					currentCycle?: number;
					command?: { type?: string; clientCycle?: number };
					events?: { data?: { launchCycle?: number } }[];
					switchedAt?: number;
					switchCycle?: number;
			  }
			| undefined;
		const cycles: Record<string, number> = {};
		const clientCycle = p?.clientCycle ?? p?.command?.clientCycle;
		if (typeof clientCycle === 'number') cycles.clientCycle = clientCycle;
		if (typeof p?.currentCycle === 'number') cycles.currentCycle = p.currentCycle;
		const launchCycle = p?.events?.find((e) => e.data?.launchCycle !== undefined)?.data
			?.launchCycle;
		if (typeof launchCycle === 'number') cycles.launchCycle = launchCycle;
		const command = typeof p?.command?.type === 'string' ? p.command.type : undefined;
		const speedSwitch =
			msg.type === 'GAME_SPEED_ADJUSTMENT' &&
			typeof p?.switchedAt === 'number' &&
			typeof p?.switchCycle === 'number'
				? { switchedAt: p.switchedAt, switchCycle: p.switchCycle }
				: undefined;
		log.push({ wallMs: Date.now(), dir, type: msg.type, events, command, cycles, speedSwitch });
	};
	const later = (fn: () => void) => (oneWayMs > 0 ? setTimeout(fn, oneWayMs) : fn());
	// To the page with a held speed frame: deliver each frame at max(its own time, the previous
	// frame's), so nothing overtakes the held one (timers due at the same time fire in order)
	let lastDeliveryAt = 0;
	const laterToPage = (raw: string | Buffer, fn: () => void) => {
		const now = Date.now();
		const hold = parseFrame(raw)?.type === 'GAME_SPEED_ADJUSTMENT' ? speedFrameHoldMs : 0;
		lastDeliveryAt = Math.max(now + oneWayMs + hold, lastDeliveryAt);
		setTimeout(fn, lastDeliveryAt - now);
	};
	await page.routeWebSocket(
		(url) => url.port === BACKEND_PORT,
		(ws: WebSocketRoute) => {
			const server = ws.connectToServer();
			ws.onMessage((m) =>
				later(() => {
					record('to-server', m);
					server.send(m);
				})
			);
			const toPage = (m: string | Buffer) => () => {
				record('to-page', m);
				ws.send(m);
			};
			server.onMessage((m) =>
				speedFrameHoldMs > 0 ? laterToPage(m, toPage(m)) : later(toPage(m))
			);
		}
	);
}

/** Records every fleet icon on every fleet-layer draw (event-driven: Konva's `draw`). */
function installDrawRecorder(page: Page) {
	return page.evaluate(() => {
		const w = window as unknown as {
			Konva: typeof import('konva').default;
			__fleetDraws: FleetDraw[];
		};
		w.__fleetDraws = [];
		const layer = w.Konva.stages[0]!.getLayers().find((l) => l.name() === 'fleet')!;
		layer.on('draw.scenarioJ', () => {
			w.__fleetDraws.push({
				wallMs: Date.now(),
				icons: layer.find('.fleet-icon').map((n) => ({
					id: n.getAttr('fleetId') as number,
					visible: n.isVisible(),
					x: n.x(),
					y: n.y()
				}))
			});
		});
	});
}

/**
 * Init script: the page's Date and performance.timeOrigin run `skewMs` off the real clock (a
 * machine whose clock is off at page load). `window.__stepPageClock(ms)` then steps Date only,
 * as an OS clock correction would (timeOrigin is fixed at page load).
 */
function clockSkewScript(skewMs: number): string {
	return `(() => {
		const RealDate = Date;
		let skew = ${skewMs};
		class SkewedDate extends RealDate {
			constructor(...args) { if (args.length === 0) super(RealDate.now() + skew); else super(...args); }
			static now() { return RealDate.now() + skew; }
		}
		window.Date = SkewedDate;
		const origin = performance.timeOrigin + ${skewMs};
		Object.defineProperty(performance, 'timeOrigin', { get: () => origin, configurable: true });
		window.__stepPageClock = (ms) => { skew += ms; };
	})();`;
}

function readDraws(page: Page): Promise<FleetDraw[]> {
	return page.evaluate(() => {
		const w = window as unknown as {
			Konva: typeof import('konva').default;
			__fleetDraws: FleetDraw[];
		};
		w.Konva.stages[0]!.getLayers()
			.find((l) => l.name() === 'fleet')!
			.off('draw.scenarioJ');
		return w.__fleetDraws;
	});
}

/** A planet's hex midpoint in layer coordinates (fleet icons use the same coordinates). */
function planetMidpoint(page: Page, planetId: number) {
	return page.evaluate((id) => {
		const node = planetNodes().find((n) => n.getAttr('planetId') === id);
		return node ? { x: node.x(), y: node.y() } : null;
	}, planetId);
}

/** The `rank`-th nearest planet to `homeId` (by midpoint) that the main player doesn't own. */
function nearbyUnownedPlanet(page: Page, homeId: number, rank: number) {
	return page.evaluate(
		([home, r]) => {
			const owned = new Set(window.__astriarchTest!.ownedPlanetIds());
			const nodes = planetNodes();
			const h = nodes.find((n) => n.getAttr('planetId') === home)!;
			const byDistance = nodes
				.filter((n) => !owned.has(n.getAttr('planetId') as number))
				.map((n) => ({
					id: n.getAttr('planetId') as number,
					d: Math.hypot(n.x() - h.x(), n.y() - h.y())
				}))
				.sort((a, b) => a.d - b.d);
			return byDistance[r]?.id ?? null;
		},
		[homeId, rank] as const
	);
}

test.describe('Scenario J — fleet motion across server round trips', () => {
	test.use({ viewport: { width: 1600, height: 1000 } });

	test.beforeAll(async () => {
		await cleanupTestData();
	});

	test.afterEach(async () => {
		await setGalaxySeed(null);
	});

	test.afterAll(async () => {
		await setGalaxySeed(null);
		await cleanupTestData();
	});

	for (const v of VARIANTS) {
		test(`fleet moves smoothly from launch to landing [${v.name}]`, async ({ page, context }) => {
			await runScenarioJ(page, context, v);
		});
	}
});

async function runScenarioJ(page: Page, context: BrowserContext, v: Variant): Promise<void> {
	test.setTimeout(v.speed === NORMAL ? 420_000 : 180_000);
	await setGalaxySeed(SEED);

	const frames: FrameLog[] = [];
	const pageErrors: string[] = [];
	const consoleErrors: string[] = [];
	const consoleLog: { wallMs: number; text: string }[] = [];
	page.on('pageerror', (e) => pageErrors.push(e.message));
	page.on('console', (m) => {
		if (m.type() === 'error') consoleErrors.push(m.text());
		if (m.type() === 'error' || NOTABLE_CONSOLE.test(m.text())) {
			consoleLog.push({ wallMs: Date.now(), text: m.text() });
		}
	});
	await context.addInitScript('window.__ASTRIARCH_TEST__ = true;\n' + PAGE_HELPERS_SCRIPT);
	if (v.clientClockSkewMs !== 0 || v.clientClockStepMs !== 0) {
		await context.addInitScript(clockSkewScript(v.clientClockSkewMs));
	}
	// Page timestamps (draws, model samples) on the real clock, like the frames and console. All
	// of them are taken after the step, if any.
	const real = (pageMs: number) => pageMs - v.clientClockSkewMs - v.clientClockStepMs;
	await routeWithLatency(page, v.oneWayMs, frames, v.speedFrameHoldMs);

	// --- Start a pinned game ------------------------------------------------------------
	await openLobby(page);
	await waitForConnected(page);
	await createGame(page, 'Pilot');
	await page.locator('[data-testid="game-name-input"]').fill(testGameName(`scenJ_${v.name}`));
	await page.locator('[data-testid="game-name-input"]').blur();
	await selectById(page, 'turnTimeLimit', v.speed.option);
	await selectById(page, 'galaxySize', GAME.galaxySize);
	await selectById(page, 'systemsToGenerate', GAME.systemsToGenerate);
	await selectById(page, 'planetsPerSystem', GAME.planetsPerSystem);
	await setCheckbox(page, 'distributePlanets', GAME.distributePlanetsEvenly);
	await setCheckbox(page, 'quickStart', GAME.quickStart); // home starts with a Scout
	await setOpponentSlot(page, 1, OpponentType.EASY_COMPUTER);
	await startGame(page);
	await waitForGameView(page);
	await page.waitForFunction(() => !!window.__astriarchTest, undefined, { timeout: 15_000 });

	// --- Send the home Scout to the nearest planet we don't own --------------------------
	await openFleetCommandView(page);
	await expect
		.poll(() => page.evaluate(() => window.__astriarchTest!.selectedPlanetId()))
		.not.toBeNull();
	const home = (await page.evaluate(() => window.__astriarchTest!.selectedPlanetId()))!;
	await expect(page.locator('[data-testid="ship-card"]').first()).toBeVisible();
	await page.locator('[data-testid="ship-card"]').first().click(); // starts destination selection
	const dest = await nearbyUnownedPlanet(page, home, v.destinationRank);
	expect(dest, 'an unowned planet to fly to').not.toBeNull();
	await clickDestinationPlanet(page, dest!);
	const [from, to] = await Promise.all([planetMidpoint(page, home), planetMidpoint(page, dest!)]);
	expect(from && to, 'home and destination midpoints').toBeTruthy();

	// The client's measured server clock offset (CLOCK SYNC), before the click
	const clockOffsetMs = await page.evaluate(() => window.__astriarchTest!.serverClockOffsetMs());
	// Step the page's Date, then let the game run on (the click must not be right after it)
	let steppedOffsetMs: number | null = null;
	if (v.clientClockStepMs !== 0) {
		steppedOffsetMs = await page.evaluate(
			async ([stepMs, settleMs, settleTicks]) => {
				const w = window as unknown as { __stepPageClock(ms: number): void };
				const start = performance.now();
				w.__stepPageClock(stepMs);
				let ticks = 0;
				while (ticks < settleTicks || performance.now() - start < settleMs) {
					await window.__astriarchTest!.waitForNextTick(5_000);
					ticks++;
				}
				return window.__astriarchTest!.serverClockOffsetMs();
			},
			[v.clientClockStepMs, STEP_SETTLE_MS, STEP_SETTLE_TICKS] as const
		);
	}

	await page.evaluate(() => window.__astriarchTest!.startRecording());
	await installDrawRecorder(page);
	// Wait for the button first, then click and take the time in the page, so neither
	// Playwright's actionability checks nor the Node round trip are inside the timed window
	await expect(page.locator('[data-testid="send-ships-btn"]')).toBeEnabled();
	const clickedAt = await page.evaluate(async (delayMs) => {
		if (delayMs !== null) {
			await window.__astriarchTest!.waitForNextTick(5_000);
			await new Promise((resolve) => setTimeout(resolve, delayMs));
		}
		const btn = document.querySelector<HTMLButtonElement>('[data-testid="send-ships-btn"]')!;
		const at = Date.now();
		btn.click();
		return at;
	}, v.sendAfterTickMs);
	const sendClickMs = real(clickedAt);
	await page.evaluate((ms) => window.__astriarchTest!.waitForFleetsInTransitCount(1, ms), 15_000);
	await expectFleetHeadedTo(page, dest!, `[variant ${v.name}] `);
	const fleet = (await page.evaluate(() => window.__astriarchTest!.fleetsInTransit()))[0]!;

	// A fleet without propulsion research flies 1 parsec per cycle
	const travelMs = (fleet.totalTravelDistance ?? 1) * v.speed.msPerCycle;
	// Change the game speed mid-flight, afterLaunchMs after FLEET_LAUNCHED reached the page
	let speedSwitchedMs: number | null = null;
	let speedSwitch: { switchedAt: number; switchCycle: number } | null = null;
	if (v.speedChange) {
		const launchFrame = () =>
			frames.find(
				(f) =>
					f.dir === 'to-page' && f.wallMs >= sendClickMs && f.events?.includes('FLEET_LAUNCHED')
			);
		await expect.poll(() => launchFrame() !== undefined, { timeout: 10_000 }).toBe(true);
		await page.waitForTimeout(
			Math.max(0, launchFrame()!.wallMs + v.speedChange.afterLaunchMs - Date.now())
		);
		await page.getByTitle(/^Game Speed: \d$/).click();
		await page.locator('#speed-slider').fill(v.speedChange.to.option);
		await expect(page.getByTitle(/^Game Speed: \d$/)).toHaveAttribute(
			'title',
			`Game Speed: ${v.speedChange.to.option}`
		);
		// The server's answer: the speed the game switched to, and where
		const speedFrame = () =>
			frames.find((f) => f.dir === 'to-page' && f.type === 'GAME_SPEED_ADJUSTMENT');
		await expect
			.poll(() => speedFrame() !== undefined, {
				message: 'a GAME_SPEED_ADJUSTMENT reaches the page',
				timeout: 10_000
			})
			.toBe(true);
		speedSwitch = speedFrame()!.speedSwitch ?? null;
		expect(
			speedSwitch,
			'the GAME_SPEED_ADJUSTMENT carries switchedAt and switchCycle'
		).not.toBeNull();
		// The server's switch point on the real clock: the server's time minus the client's
		// measured offset is page time, which `real` takes to the real clock
		speedSwitchedMs = real(speedSwitch!.switchedAt - (clockOffsetMs ?? 0));
	}
	/** Ms per cycle at real time `ms` (the speed changes at the server's switch point). */
	const msPerCycleAt = (ms: number) =>
		v.speedChange && speedSwitchedMs !== null && ms >= speedSwitchedMs
			? v.speedChange.to.msPerCycle
			: v.speed.msPerCycle;
	if (v.checkLanding) {
		// Resolved once the server's conflict resolution removes the fleet from the model.
		const slowestMsPerCycle = Math.max(v.speed.msPerCycle, v.speedChange?.to.msPerCycle ?? 0);
		await page.evaluate(
			(ms) => window.__astriarchTest!.waitForFleetsInTransitCount(0, ms),
			(fleet.totalTravelDistance ?? 1) * slowestMsPerCycle * 2 + 20_000
		);
	} else {
		await page.waitForTimeout(Math.max(0, sendClickMs + TAKEOFF_WINDOW_MS - Date.now()));
	}
	// Let the removal draw.
	await page.waitForTimeout(500);
	const draws = await readDraws(page);
	const samples: FleetViewSample[] = (
		await page.evaluate(() => window.__astriarchTest!.stopRecording())
	).map((sample) => ({ ...sample, wallMs: real(sample.wallMs) }));

	// --- Timeline -------------------------------------------------------------------------
	const routeLen = Math.hypot(to!.x - from!.x, to!.y - from!.y);
	const progressOf = (icon: { x: number; y: number }) =>
		1 - Math.hypot(to!.x - icon.x, to!.y - icon.y) / routeLen;
	const drawn = draws.map((d) => {
		const icon = d.icons.find((i) => i.id === fleet.id);
		return {
			wallMs: real(d.wallMs),
			shown: !!icon?.visible,
			progress: icon?.visible ? progressOf(icon) : null
		};
	});
	const firstSeenIdx = samples.findIndex((s) => s.fleetsInTransit.some((f) => f.id === fleet.id));
	const resolvedSample = samples
		.slice(Math.max(0, firstSeenIdx))
		.find((s) => !s.fleetsInTransit.some((f) => f.id === fleet.id));
	const resolvedMs = resolvedSample?.wallMs ?? null;
	// The client's model reached the planet (it awaits resolution from here)
	const arrivedMs =
		samples.find((s) =>
			s.fleetsInTransit.some((f) => f.id === fleet.id && (f.parsecsToDestination ?? 1) <= 0)
		)?.wallMs ?? null;
	const launchedMs =
		frames.find(
			(f) => f.dir === 'to-page' && f.wallMs >= sendClickMs && f.events?.includes('FLEET_LAUNCHED')
		)?.wallMs ?? null;
	const rel = (ms: number) =>
		launchedMs === null ? `${ms}` : `${ms - launchedMs}ms after FLEET_LAUNCHED`;

	const timelineName = `fleet-motion-timeline-${v.name}.json`;
	const timelinePath = test.info().outputPath(timelineName);
	writeFileSync(
		timelinePath,
		JSON.stringify(
			{
				variant: v,
				home,
				dest,
				fleet,
				travelMs,
				sendClickMs,
				clockOffsetMs,
				steppedOffsetMs,
				speedSwitchedMs,
				speedSwitch,
				launchedMs,
				resolvedMs,
				arrivedMs,
				drawn,
				samples,
				frames,
				console: consoleLog
			},
			null,
			2
		)
	);
	await test.info().attach(timelineName, { contentType: 'application/json', path: timelinePath });

	// --- Checks -----------------------------------------------------------------------------
	const failures: string[] = [];
	if (v.checkLanding && resolvedMs === null) {
		failures.push('The fleet was never removed from the model');
	}
	if (launchedMs === null) failures.push('No FLEET_LAUNCHED event reached the page');

	const shown = drawn.filter((d) => d.shown && d.progress !== null);
	if (shown.length < 10) failures.push(`Only ${shown.length} draws showed the fleet`);

	// TAKEOFF DELAY: the fleet is drawn moving right after the click.
	const tookOff = shown.find((d) => d.wallMs >= sendClickMs && d.progress! >= TAKEOFF_MIN_PROGRESS);
	if (!tookOff || tookOff.wallMs - sendClickMs > TAKEOFF_MAX_MS) {
		failures.push(
			`TAKEOFF DELAY: the fleet was first drawn moving ` +
				(tookOff ? `${tookOff.wallMs - sendClickMs}ms` : 'never') +
				` after the Send click (at most ${TAKEOFF_MAX_MS}ms expected)`
		);
	}
	// TAKEOFF STALL: no long stretch near standstill while it takes off.
	const takeoff = [
		{ wallMs: sendClickMs, progress: 0 },
		...shown.filter((d) => d.wallMs > sendClickMs && d.wallMs <= sendClickMs + TAKEOFF_WINDOW_MS)
	];
	let worstStall: { ms: number; rate: number; at: number } | null = null;
	for (let i = 1; i < takeoff.length; i++) {
		const a = takeoff[i - 1]!;
		const b = takeoff[i]!;
		const ms = b.wallMs - a.wallMs;
		if (ms <= STALL_MIN_MS) continue;
		const rate = (b.progress! - a.progress!) / (ms / travelMs);
		if (rate < STALL_MIN_RATE && (!worstStall || ms > worstStall.ms)) {
			worstStall = { ms, rate, at: a.wallMs - sendClickMs };
		}
	}
	if (worstStall) {
		failures.push(
			`TAKEOFF STALL: ${worstStall.at}ms after the Send click the fleet was drawn at ` +
				`${(worstStall.rate * 100).toFixed(0)}% of its speed for ${worstStall.ms}ms`
		);
	}

	// LAUNCH JUMP / SPEED SPIKE: consecutive draws that show the fleet.
	let worstBack: { step: number; at: number } | null = null;
	let worstSpike: { step: number; allowed: number; at: number } | null = null;
	for (let i = 1; i < shown.length; i++) {
		const a = shown[i - 1]!;
		const b = shown[i]!;
		const step = b.progress! - a.progress!;
		if (step < -BACKWARD_TOLERANCE && (!worstBack || step < worstBack.step)) {
			worstBack = { step, at: b.wallMs };
		}
		const allowed = ((b.wallMs - a.wallMs) / travelMs) * SPEED_FACTOR + SPEED_SLACK;
		if (step > allowed && (!worstSpike || step - allowed > worstSpike.step - worstSpike.allowed)) {
			worstSpike = { step, allowed, at: b.wallMs };
		}
	}
	if (worstBack) {
		failures.push(
			`LAUNCH JUMP: the fleet moved back ${(-worstBack.step * 100).toFixed(1)}% of its route ` +
				`in one draw (${rel(worstBack.at)})`
		);
	}
	if (worstSpike) {
		failures.push(
			`SPEED SPIKE: the fleet moved ${(worstSpike.step * 100).toFixed(1)}% of its route in one draw ` +
				`(at most ${(worstSpike.allowed * 100).toFixed(1)}% expected; ${rel(worstSpike.at)})`
		);
	}

	// CLOCK SYNC: the client measured the page clock's skew from the server's.
	if (v.clientClockSkewMs !== 0) {
		const expectedOffsetMs = -v.clientClockSkewMs;
		if (
			clockOffsetMs === null ||
			Math.abs(clockOffsetMs - expectedOffsetMs) > CLOCK_SYNC_TOLERANCE_MS
		) {
			failures.push(
				`CLOCK SYNC: the client measured a server clock offset of ` +
					(clockOffsetMs === null ? 'nothing' : `${Math.round(clockOffsetMs)}ms`) +
					` before the click (${expectedOffsetMs}ms ± ${CLOCK_SYNC_TOLERANCE_MS}ms expected)`
			);
		}
	}

	// CLOCK STEP: the page's Date step didn't move the measured offset.
	if (v.clientClockStepMs !== 0) {
		const expectedOffsetMs = -v.clientClockSkewMs;
		if (
			steppedOffsetMs === null ||
			Math.abs(steppedOffsetMs - expectedOffsetMs) > CLOCK_SYNC_TOLERANCE_MS
		) {
			failures.push(
				`CLOCK STEP: after the page's Date stepped ${v.clientClockStepMs}ms the client measured ` +
					`a server clock offset of ` +
					(steppedOffsetMs === null ? 'nothing' : `${Math.round(steppedOffsetMs)}ms`) +
					` (${expectedOffsetMs}ms ± ${CLOCK_SYNC_TOLERANCE_MS}ms expected)`
			);
		}
	}

	// SERVER TIMELINE: the model after FLEET_LAUNCHED, against the server's launch cycle.
	const launchCycle = frames.find((f) => f.cycles?.launchCycle !== undefined)?.cycles?.launchCycle;

	// LAUNCH LAG: the server launched the fleet at the SEND_SHIPS command's client cycle.
	const sendCommandCycle = frames.find(
		(f) => f.dir === 'to-server' && f.type === 'GAME_COMMAND' && f.command === 'SEND_SHIPS'
	)?.cycles?.clientCycle;
	if (sendCommandCycle === undefined) {
		failures.push('LAUNCH LAG: no SEND_SHIPS command with a clientCycle reached the server');
	} else if (launchCycle !== undefined) {
		const lagMs = (launchCycle - sendCommandCycle) * v.speed.msPerCycle;
		if (lagMs > LAUNCH_LAG_MAX_MS) {
			failures.push(
				`LAUNCH LAG: the server launched the fleet ${lagMs.toFixed(1)}ms after the command's ` +
					`client cycle (at most ${LAUNCH_LAG_MAX_MS}ms expected; clientCycle ${sendCommandCycle}, ` +
					`launchCycle ${launchCycle})`
			);
		}
	}
	if (launchCycle === undefined) {
		failures.push('FLEET_LAUNCHED carried no launchCycle');
	} else if (launchedMs !== null) {
		let worst: { offMs: number; cycle: number } | null = null;
		for (const s of samples) {
			const f = s.fleetsInTransit.find((x) => x.id === fleet.id);
			if (s.wallMs <= launchedMs || s.cycle === null || !f) continue;
			if (f.parsecsToDestination === null || f.totalTravelDistance === null) continue;
			if (f.parsecsToDestination <= 0) continue; // arrived: the engine overshoots
			// Before launchCycle the server's fleet hasn't left: it is behind the start
			const expected = f.totalTravelDistance - (s.cycle - launchCycle);
			// Positive: the client is ahead of the server
			const offMs = (expected - f.parsecsToDestination) * msPerCycleAt(s.wallMs);
			if (!worst || Math.abs(offMs) > Math.abs(worst.offMs)) worst = { offMs, cycle: s.cycle };
		}
		if (worst && Math.abs(worst.offMs) > TIMELINE_TOLERANCE_MS) {
			failures.push(
				`SERVER TIMELINE: the client's fleet was ${Math.round(Math.abs(worst.offMs))}ms ` +
					`${worst.offMs > 0 ? 'ahead of' : 'behind'} the server's (launchCycle ${launchCycle}, ` +
					`at cycle ${worst.cycle.toFixed(5)})`
			);
		}
	}

	// SERVER CYCLE: after a speed change, the client's cycle follows the server's
	if (v.speedChange && speedSwitch && speedSwitchedMs !== null) {
		let worst: { offMs: number; cycle: number } | null = null;
		for (const s of samples) {
			if (s.cycle === null || s.wallMs < speedSwitchedMs + SPEED_SWITCH_SETTLE_MS) continue;
			// The publish that applies the server's resolution isn't a tick: it carries the
			// previous tick's cycle
			if (resolvedMs !== null && s.wallMs >= resolvedMs) continue;
			// The sample's time on the server's clock, as the client measures it
			const serverMs = s.wallMs + (clockOffsetMs ?? 0);
			const expectedCycle =
				speedSwitch.switchCycle + (serverMs - speedSwitch.switchedAt) / v.speedChange.to.msPerCycle;
			const offMs = (s.cycle - expectedCycle) * v.speedChange.to.msPerCycle;
			if (!worst || Math.abs(offMs) > Math.abs(worst.offMs)) worst = { offMs, cycle: s.cycle };
		}
		if (worst && Math.abs(worst.offMs) > TIMELINE_TOLERANCE_MS) {
			failures.push(
				`SERVER CYCLE: after the speed change the client's cycle was ${Math.round(Math.abs(worst.offMs))}ms ` +
					`${worst.offMs > 0 ? 'ahead of' : 'behind'} the server's (switchCycle ${speedSwitch.switchCycle}, ` +
					`at cycle ${worst.cycle.toFixed(5)})`
			);
		}
	}

	// LANDING GAP / EARLY VANISH: the fleet is drawn until the server resolves its arrival.
	if (v.checkLanding && resolvedMs !== null) {
		const before = drawn.filter((d) => d.wallMs < resolvedMs);
		const lastShown = [...before].reverse().find((d) => d.shown);
		const hiddenEarly = before.find(
			(d, i) => !d.shown && before.slice(0, i).some((p) => p.shown) // after it first appeared
		);
		if (hiddenEarly) {
			failures.push(
				`LANDING GAP: the fleet stopped being drawn ${resolvedMs - hiddenEarly.wallMs}ms before ` +
					`the server resolved its arrival`
			);
		}
		if (lastShown && lastShown.progress! < MIN_FINAL_PROGRESS) {
			failures.push(
				`EARLY VANISH: the fleet was last drawn at ${(lastShown.progress! * 100).toFixed(1)}% of its ` +
					`route before the server resolved its arrival`
			);
		}
		const allowedDelayMs = 2 * v.oneWayMs + LANDING_DELAY_SLACK_MS;
		if (arrivedMs !== null && resolvedMs - arrivedMs > allowedDelayMs) {
			const advances = frames.filter(
				(f) => f.type === 'ADVANCE_GAME_TIME' && f.wallMs >= arrivedMs && f.wallMs <= resolvedMs
			).length;
			failures.push(
				`LANDING DELAY: the server resolved the arrival ${resolvedMs - arrivedMs}ms after the ` +
					`client's model reached the planet (at most ${allowedDelayMs}ms expected; ` +
					`${advances} ADVANCE_GAME_TIME frames in between)`
			);
		}
		const removal = drawn.find((d) => d.wallMs >= resolvedMs);
		if (removal && removal.shown) {
			failures.push('The fleet was still drawn after the server resolved its arrival');
		}
		if (removal && removal.wallMs - resolvedMs > FRAME_SLACK_MS + 500) {
			failures.push(`The fleet layer redrew ${removal.wallMs - resolvedMs}ms after resolution`);
		}
	}

	for (const e of pageErrors) failures.push(`Page error: ${e}`);
	for (const e of consoleErrors) failures.push(`Console error: ${e}`);

	expect(failures, `[variant ${v.name} oneWay=${v.oneWayMs}ms]\n${failures.join('\n')}`).toEqual(
		[]
	);
	await assertNoDesyncError(page);
}
