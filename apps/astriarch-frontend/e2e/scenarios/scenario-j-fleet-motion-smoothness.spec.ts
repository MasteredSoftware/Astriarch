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
 *   LAUNCH JUMP   — progress never moves back by more than BACKWARD_TOLERANCE between draws.
 *   SPEED SPIKE   — progress never moves forward much faster than the fleet's speed.
 *   LANDING GAP   — the fleet is drawn until the server's resolution removes it from the
 *                   model (within FRAME_SLACK_MS), so it never disappears before the planet's
 *                   fate is known.
 *   EARLY VANISH  — when it is removed, the fleet was drawn close to the destination
 *                   (progress >= MIN_FINAL_PROGRESS), not partway along its route.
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
/** Very Fast: 10s per cycle; a fleet without propulsion research flies 1 parsec per cycle. */
const MS_PER_PARSEC = 10_000;
/** Largest backward step allowed between two draws, as a fraction of the route. */
const BACKWARD_TOLERANCE = 0.002;
/** A forward step may be this many times the expected distance for its time, plus SPEED_SLACK. */
const SPEED_FACTOR = 2;
const SPEED_SLACK = 0.005;
/** The resolution publish is drawn on the next animation frame. */
const FRAME_SLACK_MS = 50;
/** Route progress the fleet must have reached when the server's resolution removes it. */
const MIN_FINAL_PROGRESS = 0.95;

interface Variant {
	name: string;
	/** Added delay for every backend websocket frame, each direction. */
	oneWayMs: number;
}

const VARIANTS: Variant[] = [
	{ name: 'latency-250ms', oneWayMs: 250 },
	{ name: 'no-added-latency', oneWayMs: 0 }
];

interface FleetDraw {
	wallMs: number;
	/** Our fleet's icon, or null if the layer drew without it. */
	icon: { visible: boolean; x: number; y: number } | null;
}

interface FrameLog {
	wallMs: number;
	dir: 'to-page' | 'to-server';
	type: string;
	events?: string[];
}

/**
 * Delays every frame between the page and the backend by `oneWayMs` (order is kept: each
 * direction is one FIFO of equal delays) and logs it when it is delivered.
 */
async function routeWithLatency(page: Page, oneWayMs: number, log: FrameLog[]): Promise<void> {
	const record = (dir: FrameLog['dir'], raw: string | Buffer) => {
		const msg = parseFrame(raw);
		if (!msg) return;
		const events =
			msg.type === 'CLIENT_EVENT'
				? ((msg.payload?.events as { type?: string }[] | undefined) ?? []).map((e) => e.type ?? '?')
				: undefined;
		log.push({ wallMs: Date.now(), dir, type: msg.type, events });
	};
	const later = (fn: () => void) => (oneWayMs > 0 ? setTimeout(fn, oneWayMs) : fn());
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
			server.onMessage((m) =>
				later(() => {
					record('to-page', m);
					ws.send(m);
				})
			);
		}
	);
}

/** Records our fleet's icon on every fleet-layer draw (event-driven: Konva's `draw`). */
function installDrawRecorder(page: Page, fleetId: number) {
	return page.evaluate((id) => {
		const w = window as unknown as {
			Konva: typeof import('konva').default;
			__fleetDraws: FleetDraw[];
		};
		w.__fleetDraws = [];
		const layer = w.Konva.stages[0]!.getLayers().find((l) => l.name() === 'fleet')!;
		layer.on('draw.scenarioJ', () => {
			const icon = layer.find('.fleet-icon').find((n) => n.getAttr('fleetId') === id);
			w.__fleetDraws.push({
				wallMs: Date.now(),
				icon: icon ? { visible: icon.isVisible(), x: icon.x(), y: icon.y() } : null
			});
		});
	}, fleetId);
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

/** The nearest planet to `homeId` (by midpoint) that the main player doesn't own. */
function nearestUnownedPlanet(page: Page, homeId: number) {
	return page.evaluate((home) => {
		const owned = new Set(window.__astriarchTest!.ownedPlanetIds());
		const nodes = planetNodes();
		const h = nodes.find((n) => n.getAttr('planetId') === home)!;
		let best: { id: number; d: number } | null = null;
		for (const n of nodes) {
			const id = n.getAttr('planetId') as number;
			if (owned.has(id)) continue;
			const d = Math.hypot(n.x() - h.x(), n.y() - h.y());
			if (!best || d < best.d) best = { id, d };
		}
		return best?.id ?? null;
	}, homeId);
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
	test.setTimeout(180_000);
	await setGalaxySeed(SEED);

	const frames: FrameLog[] = [];
	const pageErrors: string[] = [];
	const consoleErrors: string[] = [];
	page.on('pageerror', (e) => pageErrors.push(e.message));
	page.on('console', (m) => {
		if (m.type() === 'error') consoleErrors.push(m.text());
	});
	await context.addInitScript('window.__ASTRIARCH_TEST__ = true;\n' + PAGE_HELPERS_SCRIPT);
	await routeWithLatency(page, v.oneWayMs, frames);

	// --- Start a pinned game ------------------------------------------------------------
	await openLobby(page);
	await waitForConnected(page);
	await createGame(page, 'Pilot');
	await page.locator('[data-testid="game-name-input"]').fill(testGameName(`scenJ_${v.oneWayMs}`));
	await page.locator('[data-testid="game-name-input"]').blur();
	await selectById(page, 'turnTimeLimit', GAME.gameSpeed);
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
	const dest = await nearestUnownedPlanet(page, home);
	expect(dest, 'an unowned planet to fly to').not.toBeNull();
	await clickDestinationPlanet(page, dest!);
	const [from, to] = await Promise.all([planetMidpoint(page, home), planetMidpoint(page, dest!)]);
	expect(from && to, 'home and destination midpoints').toBeTruthy();

	await page.evaluate(() => window.__astriarchTest!.startRecording());
	const sendClickMs = Date.now();
	await page.locator('[data-testid="send-ships-btn"]').click();
	await page.evaluate((ms) => window.__astriarchTest!.waitForFleetsInTransitCount(1, ms), 15_000);
	await expectFleetHeadedTo(page, dest!, `[variant ${v.name}] `);
	const fleet = (await page.evaluate(() => window.__astriarchTest!.fleetsInTransit()))[0]!;
	await installDrawRecorder(page, fleet.id);

	// Resolved once the server's conflict resolution removes the fleet from the model.
	const travelMs = (fleet.parsecsToDestination ?? 1) * MS_PER_PARSEC;
	await page.evaluate(
		(ms) => window.__astriarchTest!.waitForFleetsInTransitCount(0, ms),
		travelMs * 2 + 20_000
	);
	// Let the removal draw.
	await page.waitForTimeout(500);
	const draws = await readDraws(page);
	const samples: FleetViewSample[] = await page.evaluate(() =>
		window.__astriarchTest!.stopRecording()
	);

	// --- Timeline -------------------------------------------------------------------------
	const routeLen = Math.hypot(to!.x - from!.x, to!.y - from!.y);
	const progressOf = (icon: { x: number; y: number }) =>
		1 - Math.hypot(to!.x - icon.x, to!.y - icon.y) / routeLen;
	const drawn = draws.map((d) => ({
		wallMs: d.wallMs,
		shown: !!d.icon?.visible,
		progress: d.icon?.visible ? progressOf(d.icon) : null
	}));
	const firstSeenIdx = samples.findIndex((s) => s.fleetsInTransit.some((f) => f.id === fleet.id));
	const resolvedSample = samples
		.slice(Math.max(0, firstSeenIdx))
		.find((s) => !s.fleetsInTransit.some((f) => f.id === fleet.id));
	const resolvedMs = resolvedSample?.wallMs ?? null;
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
				launchedMs,
				resolvedMs,
				drawn,
				samples,
				frames
			},
			null,
			2
		)
	);
	await test.info().attach(timelineName, { contentType: 'application/json', path: timelinePath });

	// --- Checks -----------------------------------------------------------------------------
	const failures: string[] = [];
	if (resolvedMs === null) failures.push('The fleet was never removed from the model');
	if (launchedMs === null) failures.push('No FLEET_LAUNCHED event reached the page');

	const shown = drawn.filter((d) => d.shown && d.progress !== null);
	if (shown.length < 10) failures.push(`Only ${shown.length} draws showed the fleet`);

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

	// LANDING GAP / EARLY VANISH: the fleet is drawn until the server resolves its arrival.
	if (resolvedMs !== null) {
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
