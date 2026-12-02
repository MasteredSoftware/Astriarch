/**
 * Scenario I — "Build next ship" (planet.buildLastStarship) auto-queue.
 *
 * When a planet with Build Next Ship on finishes a ship and its queue is empty, the client
 * (BuildNextShipAutoQueue, driven by WebSocketService) sends QUEUE_PRODUCTION_ITEM for the same
 * ship type with metadata.autoQueued, one planet at a time. Each test pins one way that can fail:
 *
 *   I1 baseline            — enough resources: the ship is queued again.            (guard)
 *   I2 two planets         — two planets finish in the same cycle: both re-queued.  (guard)
 *   I3 broke at completion — not enough resources when the ship finishes; resources
 *                            later recover (no other build finishes, no sync): the
 *                            ship should be queued once affordable.
 *   I4 server rejection    — the client thinks it can afford the ship but the server
 *                            rejects the auto-queue; once resources really recover the
 *                            feature must still work (autoQueuePending must not stick).
 *   I5 not eligible        — a planet whose last ship is missing a prerequisite (Destroyer
 *                            without a Factory) is not eligible and does not block other
 *                            planets, on this completion and the next.
 *   I6 queue emptied by sync — the client receives an empty queue in a state sync
 *                            (resume / resync) without seeing the build finish itself.
 *   I7 option turned on    — Build Next Ship is switched on while the queue is empty.
 *   I8 player empties queue — removing the auto-queued ship pauses Build Next Ship: the
 *                            queue stays empty across a cycle boundary and a state sync.
 *
 * Only "armed" planets are retried each cycle: ones that finished a build, arrived in a sync
 * with a newly empty queue, or had the option turned on. The local-validation, rejection,
 * lost-answer and reconnect paths are unit-tested in src/lib/services/buildNextShipAutoQueue.spec.ts.
 *
 * Setup uses POST /api/test/set-build-state (setBuildState() in helpers/testBackend.ts), which
 * edits the stored game; a `remainingCycles: FINISH_IN_CYCLES` queue item is built at the next cycle boundary on
 * both client and server. Very Fast speed: one cycle is 10s. Battleships (24 energy, 16 ore,
 * 8 iridium) are used where "cannot afford" must hold for a whole cycle, since a few cycles of
 * starting income cannot pay for one.
 *
 * Each test attaches `build-next-ship-<test>.json` with the tracked websocket frames.
 */

import { writeFileSync } from 'node:fs';
import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { openLobby, waitForConnected, createGame } from '../helpers/lobby';
import { setOpponentSlot, startGame, OpponentType } from '../helpers/gameOptions';
import { waitForGameView } from '../helpers/inGame';
import { cleanupTestData, testGameName } from '../helpers/cleanup';
import {
	setGalaxySeed,
	setBuildState,
	grantPlanet,
	type BuildStateOptions
} from '../helpers/testBackend';
import { GAME, parseFrame, selectById, setCheckbox } from '../helpers/fleetScenario';
import type { BuildLastShipState } from '../../src/lib/testing/testHooksTypes';

const SEED = 20261125;
const MS_PER_CYCLE = 10_000; // Very Fast
/**
 * Queue items set up by the route need this many cycles of production. Production accrues on
 * every clock advance, so the setup syncs right after a host ADVANCE_GAME_TIME round trip: the
 * server's own advance while handling SYNC_STATE is then too short to finish the item, and the
 * client builds it itself about FINISH_IN_CYCLES later (the case under test).
 */
const FINISH_IN_CYCLES = 0.5;
const BUILD_TIMEOUT_MS = FINISH_IN_CYCLES * MS_PER_CYCLE + 8_000;
/** How long after the trigger the auto-queue must have happened. */
const AUTO_QUEUE_WINDOW_MS = 2 * MS_PER_CYCLE;

/** StarShipType (numeric enum in astriarch-engine model/fleet.ts). */
const SCOUT = 2;
const DESTROYER = 3;
const BATTLESHIP = 5;

const PLENTY = { energy: 500, ore: 500, iridium: 500, food: 500 };
const BROKE = { energy: 0, ore: 0, iridium: 0 };

interface TrackedFrame {
	wallMs: number;
	dir: 'sent' | 'recv';
	type: string;
	commandType?: string;
	commandId?: string;
	autoQueued?: boolean;
	planetId?: number;
	eventTypes?: string[];
	autoQueuedEventPlanetIds?: number[];
	error?: unknown;
}

/** Websocket frames relevant to auto-queue, with event-driven waits (no polling). */
class FrameLog {
	readonly frames: TrackedFrame[] = [];
	private waiters: { pred: (f: TrackedFrame) => boolean; resolve: (f: TrackedFrame) => void }[] =
		[];

	attach(page: Page) {
		page.on('websocket', (ws) => {
			ws.on('framesent', ({ payload }) => {
				const msg = parseFrame(payload);
				if (!msg) return;
				if (msg.type === 'ADVANCE_GAME_TIME') {
					this.push({ wallMs: Date.now(), dir: 'sent', type: msg.type });
					return;
				}
				if (msg.type !== 'GAME_COMMAND' && msg.type !== 'SYNC_STATE') return;
				const command = msg.payload?.command as
					| {
							type?: string;
							commandId?: string;
							planetId?: number;
							metadata?: { autoQueued?: boolean };
					  }
					| undefined;
				this.push({
					wallMs: Date.now(),
					dir: 'sent',
					type: msg.type,
					commandType: command?.type,
					commandId: command?.commandId,
					planetId: command?.planetId,
					autoQueued: !!command?.metadata?.autoQueued
				});
			});
			ws.on('framereceived', ({ payload }) => {
				const msg = parseFrame(payload);
				if (!msg) return;
				if (msg.type === 'CLIENT_EVENT') {
					const events =
						(msg.payload?.events as
							| {
									type?: string;
									data?: { planetId?: number; metadata?: { autoQueued?: boolean } };
							  }[]
							| undefined) ?? [];
					this.push({
						wallMs: Date.now(),
						dir: 'recv',
						type: msg.type,
						eventTypes: events.map((e) => e.type ?? '?'),
						autoQueuedEventPlanetIds: events
							.filter((e) => e.type === 'PRODUCTION_ITEM_QUEUED' && e.data?.metadata?.autoQueued)
							.map((e) => e.data?.planetId ?? -1)
					});
				} else if (msg.type === 'ERROR') {
					this.push({
						wallMs: Date.now(),
						dir: 'recv',
						type: msg.type,
						commandId: (msg.payload as { commandId?: string } | undefined)?.commandId,
						error: msg.payload
					});
				} else if (
					msg.type === 'GAME_STATE_UPDATE' ||
					msg.type === 'COMMAND_ACK' ||
					msg.type === 'ADVANCE_GAME_TIME'
				) {
					this.push({ wallMs: Date.now(), dir: 'recv', type: msg.type });
				}
			});
		});
	}

	private push(f: TrackedFrame) {
		this.frames.push(f);
		const ready = this.waiters.filter((w) => w.pred(f));
		this.waiters = this.waiters.filter((w) => !ready.includes(w));
		ready.forEach((w) => w.resolve(f));
	}

	/** Resolves with the first frame from now on matching `pred`; rejects after `ms`. */
	waitFor(pred: (f: TrackedFrame) => boolean, ms: number, what: string): Promise<TrackedFrame> {
		return new Promise((resolve, reject) => {
			const waiter = {
				pred,
				resolve: (f: TrackedFrame) => {
					clearTimeout(timer);
					resolve(f);
				}
			};
			const timer = setTimeout(() => {
				this.waiters = this.waiters.filter((w) => w !== waiter);
				reject(new Error(`timed out after ${ms}ms waiting for ${what}`));
			}, ms);
			this.waiters.push(waiter);
		});
	}

	/** Like waitFor, but resolves at once if a frame already received matches. */
	seen(pred: (f: TrackedFrame) => boolean, ms: number, what: string): Promise<TrackedFrame> {
		const past = this.frames.find(pred);
		return past ? Promise.resolve(past) : this.waitFor(pred, ms, what);
	}

	autoQueueCommands(planetId?: number): TrackedFrame[] {
		return this.frames.filter(
			(f) =>
				f.dir === 'sent' &&
				f.commandType === 'QUEUE_PRODUCTION_ITEM' &&
				f.autoQueued &&
				(planetId === undefined || f.planetId === planetId)
		);
	}

	summary(): string {
		const sent = this.autoQueueCommands();
		const errors = this.frames.filter((f) => f.type === 'ERROR');
		return (
			`${sent.length} auto-queue command(s) sent [planets ${sent.map((f) => f.planetId).join(', ')}], ` +
			`${errors.length} ERROR frame(s)` +
			(errors.length ? ` (${errors.map((e) => JSON.stringify(e.error)).join('; ')})` : '')
		);
	}
}

function buildState(page: Page, planetId: number): Promise<BuildLastShipState | null> {
	return page.evaluate((id) => window.__astriarchTest!.buildLastShipState(id), planetId);
}

interface ScenarioGame {
	page: Page;
	gameName: string;
	home: number;
	log: FrameLog;
}

async function startScenarioGame(
	page: Page,
	context: BrowserContext,
	label: string
): Promise<ScenarioGame> {
	const gameName = testGameName(`scenI_${label}`);
	const log = new FrameLog();
	await context.addInitScript('window.__ASTRIARCH_TEST__ = true;');
	log.attach(page);

	await openLobby(page);
	await waitForConnected(page);
	await createGame(page, 'Builder');
	await page.locator('[data-testid="game-name-input"]').fill(gameName);
	await page.locator('[data-testid="game-name-input"]').blur();
	await selectById(page, 'turnTimeLimit', GAME.gameSpeed);
	await selectById(page, 'galaxySize', GAME.galaxySize);
	await selectById(page, 'systemsToGenerate', GAME.systemsToGenerate);
	await selectById(page, 'planetsPerSystem', GAME.planetsPerSystem);
	await setCheckbox(page, 'distributePlanets', GAME.distributePlanetsEvenly);
	await setCheckbox(page, 'quickStart', GAME.quickStart);
	await setOpponentSlot(page, 1, OpponentType.EASY_COMPUTER);
	await startGame(page);
	await waitForGameView(page);
	await page.waitForFunction(() => !!window.__astriarchTest, undefined, { timeout: 15_000 });

	const { homePlanetId } = await setBuildState(gameName);
	return { page, gameName, home: homePlanetId, log };
}

/**
 * Applies `opts` to the stored game, resyncs the client, and waits until the client's
 * view of every planet in `opts.planets` matches what was set. With a near-complete queue
 * item it first waits for a host ADVANCE_GAME_TIME response (see FINISH_IN_CYCLES).
 */
async function applyAndSync(g: ScenarioGame, opts: BuildStateOptions): Promise<void> {
	const finishesSoon = (opts.planets ?? []).some((p) =>
		(p.buildQueue ?? []).some((q) => q.remainingCycles !== undefined)
	);
	if (finishesSoon) {
		await g.log.waitFor(
			(f) => f.dir === 'recv' && f.type === 'ADVANCE_GAME_TIME',
			MS_PER_CYCLE + 5_000,
			"the host's ADVANCE_GAME_TIME response"
		);
	}
	await setBuildState(g.gameName, opts);
	const synced = g.log.waitFor((f) => f.type === 'GAME_STATE_UPDATE', 10_000, 'GAME_STATE_UPDATE');
	await g.page.evaluate(() => window.__astriarchTest!.requestStateSync());
	await synced;
	for (const p of opts.planets ?? []) {
		// An empty queue on a Build Next Ship planet may be filled as soon as it arrives, so
		// only check the queue when it is non-empty or the option is off.
		const checkQueue =
			p.buildQueue !== undefined && (p.buildQueue.length > 0 || p.buildLastStarship === false);
		await expect
			.poll(
				async () => {
					const s = await buildState(g.page, p.planetId);
					return {
						buildLastStarship: s?.buildLastStarship,
						...(p.starshipTypeLastBuilt !== undefined && {
							starshipTypeLastBuilt: s?.starshipTypeLastBuilt
						}),
						...(checkQueue && { queueLength: s?.queue.length })
					};
				},
				{ message: `client did not receive the build state for planet ${p.planetId}` }
			)
			.toMatchObject({
				...(p.buildLastStarship !== undefined && { buildLastStarship: p.buildLastStarship }),
				...(p.starshipTypeLastBuilt !== undefined && {
					starshipTypeLastBuilt: p.starshipTypeLastBuilt
				}),
				...(checkQueue && { queueLength: p.buildQueue!.length })
			});
	}
}

/** Waits until planet `planetId` has `count` ships of `type` (the queued ship was built). */
async function waitForShips(g: ScenarioGame, planetId: number, type: number, count: number) {
	await g.page.evaluate(
		([id, t, n, ms]) => window.__astriarchTest!.waitForStarshipTypeCount(id, t, n, ms),
		[planetId, type, count, BUILD_TIMEOUT_MS] as const
	);
}

function countOfType(g: ScenarioGame, planetId: number, type: number): Promise<number> {
	return g.page.evaluate(([id, t]) => window.__astriarchTest!.starshipTypeCount(id, t), [
		planetId,
		type
	] as const);
}

/**
 * Asserts planet `planetId` gets `type` auto-queued within AUTO_QUEUE_WINDOW_MS. `trigger`
 * names what should have caused it, for the failure message.
 */
async function expectAutoQueued(g: ScenarioGame, planetId: number, type: number, trigger: string) {
	try {
		await g.page.evaluate(
			([id, ms]) => window.__astriarchTest!.waitForBuildQueueLength(id, 1, ms),
			[planetId, AUTO_QUEUE_WINDOW_MS] as const
		);
	} catch {
		const s = await buildState(g.page, planetId);
		throw new Error(
			`BUILD NEXT SHIP did not queue on planet ${planetId} within ${AUTO_QUEUE_WINDOW_MS}ms after ${trigger}. ` +
				`Planet state: ${JSON.stringify(s)}. ` +
				(s?.eligible
					? 'The planet IS eligible (Player.getEligibleBuildLastShipPlanetList lists it) but no auto-queue was sent. '
					: '') +
				`Frames: ${g.log.summary()}`
		);
	}
	const s = await buildState(g.page, planetId);
	expect(s?.queue, `planet ${planetId} auto-queued ship type`).toEqual([type]);
}

/** Sets the same resource totals on the server (no sync) and in the client model. */
async function resourcesRecoverWithoutSync(g: ScenarioGame, resources: typeof PLENTY) {
	await setBuildState(g.gameName, { resources });
	await g.page.evaluate(([id, r]) => window.__astriarchTest!.setLocalPlanetResources(id, r), [
		g.home,
		resources
	] as const);
}

async function attachLog(g: ScenarioGame | null, name: string) {
	if (!g) return;
	const path = test.info().outputPath(`build-next-ship-${name}.json`);
	writeFileSync(path, JSON.stringify({ home: g.home, frames: g.log.frames }, null, 2));
	await test.info().attach(`build-next-ship-${name}.json`, {
		contentType: 'application/json',
		path
	});
}

test.describe('Scenario I — Build Next Ship auto-queue', () => {
	test.describe.configure({ timeout: 150_000 });

	test.beforeAll(async () => {
		await cleanupTestData();
		await setGalaxySeed(SEED);
	});

	test.afterAll(async () => {
		await setGalaxySeed(null);
		await cleanupTestData();
	});

	test('I1 baseline: a finished ship is queued again when resources allow', async ({
		page,
		context
	}) => {
		let g: ScenarioGame | null = null;
		try {
			g = await startScenarioGame(page, context, 'baseline');
			const scouts = await countOfType(g, g.home, SCOUT);
			await applyAndSync(g, {
				resources: PLENTY,
				planets: [
					{
						planetId: g.home,
						buildLastStarship: true,
						buildQueue: [{ starshipType: SCOUT, remainingCycles: FINISH_IN_CYCLES }]
					}
				]
			});
			await waitForShips(g, g.home, SCOUT, scouts + 1);
			await expectAutoQueued(g, g.home, SCOUT, 'the Scout was built');

			// The server accepted it: confirmed by event, no ERROR, and still queued after a resync.
			await g.log.seen(
				(f) => !!f.autoQueuedEventPlanetIds?.includes(g!.home),
				10_000,
				'the server to confirm the auto-queued Scout (PRODUCTION_ITEM_QUEUED with autoQueued)'
			);
			expect(g.log.frames.filter((f) => f.type === 'ERROR')).toEqual([]);
			await applyAndSync(g, {});
			expect((await buildState(page, g.home))?.queue.length).toBeGreaterThanOrEqual(1);
		} finally {
			await attachLog(g, 'I1');
		}
	});

	test('I2 two planets finishing in the same cycle are both queued again', async ({
		page,
		context
	}) => {
		let g: ScenarioGame | null = null;
		try {
			g = await startScenarioGame(page, context, 'twoPlanets');
			const { grantedPlanetId: other } = await grantPlanet(g.gameName);
			const homeScouts = await countOfType(g, g.home, SCOUT);
			await applyAndSync(g, {
				resources: PLENTY,
				planets: [
					{
						planetId: g.home,
						buildLastStarship: true,
						buildQueue: [{ starshipType: SCOUT, remainingCycles: FINISH_IN_CYCLES }]
					},
					{
						planetId: other,
						buildLastStarship: true,
						buildQueue: [{ starshipType: SCOUT, remainingCycles: FINISH_IN_CYCLES }]
					}
				]
			});
			// grant-planet puts one Scout on the granted planet.
			await Promise.all([
				waitForShips(g, g.home, SCOUT, homeScouts + 1),
				waitForShips(g, other, SCOUT, 2)
			]);
			await expectAutoQueued(g, g.home, SCOUT, 'the Scout was built');
			await expectAutoQueued(g, other, SCOUT, 'the Scout was built');
		} finally {
			await attachLog(g, 'I2');
		}
	});

	test('I3 not enough resources when the ship finishes: queued once resources recover', async ({
		page,
		context
	}) => {
		let g: ScenarioGame | null = null;
		try {
			g = await startScenarioGame(page, context, 'brokeAtCompletion');
			await applyAndSync(g, {
				resources: BROKE,
				planets: [
					{
						planetId: g.home,
						buildLastStarship: true,
						addSpacePlatforms: 1,
						buildQueue: [{ starshipType: BATTLESHIP, remainingCycles: FINISH_IN_CYCLES }]
					}
				]
			});
			await waitForShips(g, g.home, BATTLESHIP, 1);

			// Precondition: the Battleship could not be afforded, so nothing was queued.
			const atCompletion = await buildState(page, g.home);
			expect(atCompletion, 'precondition: cannot afford a Battleship at completion').toMatchObject({
				starshipTypeLastBuilt: BATTLESHIP,
				queue: [],
				eligible: false
			});
			expect(g.log.autoQueueCommands()).toEqual([]);

			// Resources recover through income alone: no build finishes and no state sync happens.
			await resourcesRecoverWithoutSync(g, PLENTY);
			await expectAutoQueued(
				g,
				g.home,
				BATTLESHIP,
				'resources recovered (the Battleship finished while unaffordable)'
			);
		} finally {
			await attachLog(g, 'I3');
		}
	});

	test('I4 a server-rejected auto-queue does not switch Build Next Ship off for good', async ({
		page,
		context
	}) => {
		let g: ScenarioGame | null = null;
		try {
			g = await startScenarioGame(page, context, 'serverRejects');
			// Server: no resources. Client: told it has plenty (client/server resource drift).
			await applyAndSync(g, {
				resources: BROKE,
				planets: [
					{
						planetId: g.home,
						buildLastStarship: true,
						addSpacePlatforms: 1,
						buildQueue: [{ starshipType: BATTLESHIP, remainingCycles: FINISH_IN_CYCLES }]
					}
				]
			});
			await page.evaluate(([id, r]) => window.__astriarchTest!.setLocalPlanetResources(id, r), [
				g.home,
				PLENTY
			] as const);
			const rejected = g.log.waitFor(
				(f) =>
					f.type === 'ERROR' && g!.log.autoQueueCommands().some((c) => c.commandId === f.commandId),
				BUILD_TIMEOUT_MS + 5_000,
				'the server to reject the auto-queued Battleship'
			);
			await waitForShips(g, g.home, BATTLESHIP, 1);

			// Precondition: the client auto-queued, the server rejected it, the client resynced.
			const rejection = await rejected;
			await g.log.waitFor(
				(f) => f.type === 'GAME_STATE_UPDATE' && f.wallMs >= rejection.wallMs,
				10_000,
				'the resync after the rejection'
			);
			await expect
				.poll(async () => (await buildState(page, g!.home))?.queue, {
					message: 'precondition: the rejected Battleship is gone after the resync'
				})
				.toEqual([]);

			// Resources really recover (no sync, no other build finishing).
			await resourcesRecoverWithoutSync(g, PLENTY);
			await expectAutoQueued(
				g,
				g.home,
				BATTLESHIP,
				'resources recovered following a server-rejected auto-queue'
			);
		} finally {
			await attachLog(g, 'I4');
		}
	});

	test("I5 a planet missing its last ship's prerequisite is not eligible and does not block other planets", async ({
		page,
		context
	}) => {
		let g: ScenarioGame | null = null;
		try {
			g = await startScenarioGame(page, context, 'localRejects');
			const { grantedPlanetId: broken } = await grantPlanet(g.gameName);
			const scouts = await countOfType(g, g.home, SCOUT);
			// `broken` last built a Destroyer but has no Factory (e.g. it was demolished), so
			// getEligibleBuildLastShipPlanetList filters it out through canBuild even though
			// resources would allow it. (The local-validation branch, where eligibility and
			// CommandProcessor disagree, is covered by buildNextShipAutoQueue.spec.ts.)
			await applyAndSync(g, {
				resources: PLENTY,
				planets: [
					{
						planetId: broken,
						buildLastStarship: true,
						starshipTypeLastBuilt: DESTROYER,
						factories: 0,
						buildQueue: []
					},
					{
						planetId: g.home,
						buildLastStarship: true,
						buildQueue: [{ starshipType: SCOUT, remainingCycles: FINISH_IN_CYCLES }]
					}
				]
			});

			// Two rounds, so the result does not depend on which planet is checked first.
			for (let round = 1; round <= 2; round++) {
				if (round === 2) {
					await applyAndSync(g, {
						planets: [
							{
								planetId: g.home,
								buildQueue: [{ starshipType: SCOUT, remainingCycles: FINISH_IN_CYCLES }]
							}
						]
					});
				}
				await waitForShips(g, g.home, SCOUT, scouts + round);
				await expectAutoQueued(
					g,
					g.home,
					SCOUT,
					`the Scout was built (round ${round}; planet ${broken} cannot build its Destroyer)`
				);
			}
		} finally {
			await attachLog(g, 'I5');
		}
	});

	test('I6 an empty queue received in a state sync is filled', async ({ page, context }) => {
		let g: ScenarioGame | null = null;
		try {
			g = await startScenarioGame(page, context, 'emptiedBySync');
			// As if the Scout was built while the client was away (resume, reconnect, resync).
			await applyAndSync(g, {
				resources: PLENTY,
				planets: [
					{
						planetId: g.home,
						buildLastStarship: true,
						starshipTypeLastBuilt: SCOUT,
						buildQueue: []
					}
				]
			});
			await expectAutoQueued(g, g.home, SCOUT, 'a state sync delivered an empty queue');
		} finally {
			await attachLog(g, 'I6');
		}
	});

	test('I7 turning Build Next Ship on with an empty queue queues the last ship', async ({
		page,
		context
	}) => {
		let g: ScenarioGame | null = null;
		try {
			g = await startScenarioGame(page, context, 'optionTurnedOn');
			await applyAndSync(g, {
				resources: PLENTY,
				planets: [
					{
						planetId: g.home,
						buildLastStarship: false,
						starshipTypeLastBuilt: SCOUT,
						buildQueue: []
					}
				]
			});
			expect((await buildState(page, g.home))?.queue).toEqual([]);

			await page.evaluate((id) => window.__astriarchTest!.setBuildLastStarship(id, true), g.home);
			await expectAutoQueued(g, g.home, SCOUT, 'Build Next Ship was turned on');
		} finally {
			await attachLog(g, 'I7');
		}
	});

	test('I8 a queue the player empties stays empty across a cycle and a sync', async ({
		page,
		context
	}) => {
		let g: ScenarioGame | null = null;
		try {
			g = await startScenarioGame(page, context, 'playerEmptied');
			const scouts = await countOfType(g, g.home, SCOUT);
			await applyAndSync(g, {
				resources: PLENTY,
				planets: [
					{
						planetId: g.home,
						buildLastStarship: true,
						buildQueue: [{ starshipType: SCOUT, remainingCycles: FINISH_IN_CYCLES }]
					}
				]
			});
			await waitForShips(g, g.home, SCOUT, scouts + 1);
			await expectAutoQueued(g, g.home, SCOUT, 'the Scout was built');
			await g.log.seen(
				(f) => !!f.autoQueuedEventPlanetIds?.includes(g!.home),
				10_000,
				'the server to confirm the auto-queued Scout (PRODUCTION_ITEM_QUEUED with autoQueued)'
			);

			// The player removes the auto-queued Scout: emptying the queue pauses Build Next Ship.
			await page.evaluate((id) => window.__astriarchTest!.removeBuildQueueItem(id, 0), g.home);
			await page.evaluate(
				([id, ms]) => window.__astriarchTest!.waitForBuildQueueLength(id, 0, ms),
				[g.home, 5_000] as const
			);
			const autoQueuedBefore = g.log.autoQueueCommands(g.home).length;

			// Two host ADVANCE_GAME_TIME responses (sent every 10s) span at least one cycle boundary.
			for (let i = 0; i < 2; i++) {
				await g.log.waitFor(
					(f) => f.dir === 'recv' && f.type === 'ADVANCE_GAME_TIME',
					MS_PER_CYCLE + 5_000,
					"the host's ADVANCE_GAME_TIME response"
				);
			}
			// A full state sync must not refill it either.
			await applyAndSync(g, {});

			expect((await buildState(page, g.home))?.queue, 'queue the player emptied').toEqual([]);
			expect(
				g.log.autoQueueCommands(g.home).length,
				`no auto-queue after the player emptied the queue. Frames: ${g.log.summary()}`
			).toBe(autoQueuedBefore);
		} finally {
			await attachLog(g, 'I8');
		}
	});
});
