/**
 * Scenario L — the socket drops mid-game and the game carries on (issue #96).
 *
 * A production game hit this: the connection dropped, the client reconnected, and the
 * old connection's close reached the server only after the new connection had resumed.
 * Cleaning up the old connection unmapped the session, so the server ignored every later
 * message from the new one. The client still drew the fleets it sent, flying and then
 * hovering over their destination, but the server never had them, so they never landed.
 *
 * The page's websocket is routed (page.routeWebSocket) so the test controls each side:
 *  1. Start a seeded 1-human-vs-AI game (Quick Start: the home planet has a Scout).
 *  2. Close the page side of the socket while the backend's side stays open, as when a
 *     network drop reaches the browser first.
 *  3. The client reconnects and resumes (RESUME_GAME on the new socket).
 *  4. Only now close the old connection on the backend: its late close is the incident.
 *  5. Send the Scout to the nearest planet the player doesn't own. Its arrival is
 *     resolved by the server (capture or defeat). Expect the fleet to leave the
 *     fleets-in-transit list within a flight plus two server game clock ticks, with no error.
 */

import { test, expect, type WebSocketRoute } from '@playwright/test';
import { openLobby, waitForConnected, createGame } from '../helpers/lobby';
import { setOpponentSlot, startGame, OpponentType } from '../helpers/gameOptions';
import { waitForGameView, assertNoDesyncError } from '../helpers/inGame';
import { cleanupTestData, testGameName } from '../helpers/cleanup';
import { setGalaxySeed } from '../helpers/testBackend';
import { GAME, parseFrame, selectById, setCheckbox } from '../helpers/fleetScenario';

const SEED = 20261125;
const BACKEND_PORT = process.env.TEST_BACKEND_PORT ?? '8002';
const MS_PER_CYCLE = 10_000; // Very Fast
/** The nearest planet is a hex or two away (a cycle each); the server resolves it at the next advance. */
const RESOLVE_TIMEOUT_MS = 5 * MS_PER_CYCLE;

interface RoutedSocket {
	page: WebSocketRoute;
	server: WebSocketRoute;
	sent: string[];
	received: string[];
}

test.describe('Scenario L — reconnect mid-game (#96)', () => {
	test.describe.configure({ timeout: 120_000 });

	test.beforeAll(async () => {
		await cleanupTestData();
		await setGalaxySeed(SEED);
	});

	test.afterAll(async () => {
		await setGalaxySeed(null);
		await cleanupTestData();
	});

	test("an old connection's late close doesn't stop the server handling the new one", async ({
		page,
		context
	}) => {
		const gameName = testGameName('scenL');
		await context.addInitScript('window.__ASTRIARCH_TEST__ = true;');

		// The backend's sockets, in connection order. Others (Vite's HMR) pass straight through.
		const sockets: RoutedSocket[] = [];
		await page.routeWebSocket(
			(url) => url.port === BACKEND_PORT,
			(ws) => {
				const server = ws.connectToServer();
				const routed: RoutedSocket = { page: ws, server, sent: [], received: [] };
				sockets.push(routed);
				ws.onMessage((m) => {
					routed.sent.push(String(m));
					server.send(m);
				});
				server.onMessage((m) => {
					routed.received.push(String(m));
					ws.send(m);
				});
				// Each side closes on its own: the test decides when the backend sees the close
				ws.onClose(() => {});
				server.onClose((code, reason) => ws.close({ code, reason }));
			}
		);
		const types = (frames: string[]) => frames.map((f) => parseFrame(f)?.type);

		await openLobby(page);
		await waitForConnected(page);
		await createGame(page, 'Reconnector');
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
		await page.evaluate(() => window.__astriarchTest!.waitForNextTick(15_000));

		const [home] = await page.evaluate(() => window.__astriarchTest!.ownedPlanetIds());
		const target = await page.evaluate(
			(h) => window.__astriarchTest!.nearestPlanetNotOwned(h),
			home
		);
		expect(target, 'a planet the player does not own').not.toBeNull();
		expect(sockets, 'one backend socket before the drop').toHaveLength(1);
		const [old] = sockets;

		// --- The drop reaches the browser; the backend's side stays open ---
		await old.page.close({ code: 4000, reason: 'e2e: network drop' });

		await expect
			.poll(() => sockets.length, { message: 'the client reconnects', timeout: 15_000 })
			.toBe(2);
		const fresh = sockets[1];
		await expect
			.poll(() => types(fresh.received), { message: 'the new connection resumes', timeout: 15_000 })
			.toContain('RESUME_GAME');
		expect(types(fresh.sent)).toContain('RESUME_GAME');

		// --- The old connection's close reaches the backend after the resume ---
		// (No close code: with one, Playwright doesn't close a route whose page side is closed)
		await old.server.close();
		// Lets the backend handle the close before the send (one ping answer on the new socket)
		const answered = fresh.received.length;
		await page.evaluate(() => window.__astriarchTest!.requestStateSync());
		await expect
			.poll(() => fresh.received.length, {
				message: 'the backend still answers the new connection after the old one closed',
				timeout: 10_000
			})
			.toBeGreaterThan(answered);
		// The player is back: the old connection's close must not pause the game for them
		expect(types(fresh.received)).not.toContain('PLAYER_DISCONNECTED');

		// --- A fleet sent now must be resolved by the server, not hover forever ---
		const sent = await page.evaluate(
			([h, t]) => window.__astriarchTest!.sendAllMobileShips(h, t!),
			[home, target] as const
		);
		expect(sent, 'the Quick Start Scout').toBeGreaterThan(0);
		await page.evaluate(() => window.__astriarchTest!.waitForFleetsInTransitCount(1, 5_000));
		await page.evaluate(
			(ms) => window.__astriarchTest!.waitForFleetsInTransitCount(0, ms),
			RESOLVE_TIMEOUT_MS
		);

		expect(types(fresh.received)).toContain('COMMAND_ACK');
		expect(sockets, 'no further reconnects').toHaveLength(2);
		await assertNoDesyncError(page);
	});
});
