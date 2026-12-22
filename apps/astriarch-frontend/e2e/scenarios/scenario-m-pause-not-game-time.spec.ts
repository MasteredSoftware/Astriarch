/**
 * Scenario M — a pause is not game time for the player who stayed connected (issue #100).
 *
 * When a human disconnects, the others pause until they are back. The server doesn't play the
 * paused time: on resume it moves the game's snapshot time to now. The players who stayed
 * connected used to restart their game loop from their last tick before the pause, so their
 * first tick played the whole pause and they ran ahead of the server (and of the returning
 * player) by the pause's length. Their fleets landed early, and nothing corrected it until a
 * full state sync.
 *
 * Flow (Very Fast: 10s per cycle):
 *  1. The host starts a game with a second human (the guest).
 *  2. The guest leaves (its page navigates away, closing its socket); the host pauses.
 *  3. The game stays paused for PAUSE_MS (two cycles).
 *  4. The guest resumes the game from the lobby: it gets the server's model at resume, and
 *     the host gets GAME_RESUMED.
 *  5. Both players' cycles must agree (within MAX_CYCLE_GAP). Without the fix, the host is
 *     ahead by about PAUSE_MS of game time.
 */

import { expect } from '@playwright/test';
import { test } from '../fixtures/player';
import {
	openLobby,
	waitForConnected,
	createGame,
	selectGameByName,
	joinGame,
	setGameName,
	resumeGame
} from '../helpers/lobby';
import {
	setOpponentSlot,
	startGame,
	waitForGameOptions,
	OpponentType
} from '../helpers/gameOptions';
import { waitForGameView, assertNoDesyncError } from '../helpers/inGame';
import { cleanupTestData, testGameName } from '../helpers/cleanup';
import { GAME, selectById } from '../helpers/fleetScenario';
import type { Page } from '@playwright/test';

/** How long the game stays paused: two cycles at Very Fast. */
const PAUSE_MS = 20_000;
/** The players may differ by the latency of the pause and resume notices, not by the pause. */
const MAX_CYCLE_GAP = 0.3;

test.describe.configure({ timeout: 120_000 });

test.beforeEach(async () => {
	await cleanupTestData();
});

test.afterEach(async () => {
	await cleanupTestData();
});

function currentCycle(page: Page): Promise<number | null> {
	return page.evaluate(() => window.__astriarchTest!.currentCycle());
}

function gamePaused(page: Page): Promise<boolean> {
	return page.evaluate(() => window.__astriarchTest!.gamePaused());
}

test("the player who stayed connected doesn't count the pause as game time", async ({
	playerOne: host,
	playerTwo: guest
}) => {
	const gameName = testGameName('scenarioM');
	await host.context.addInitScript('window.__ASTRIARCH_TEST__ = true;');
	await guest.context.addInitScript('window.__ASTRIARCH_TEST__ = true;');

	await openLobby(host.page);
	await waitForConnected(host.page);
	await createGame(host.page, host.name);
	await setGameName(host.page, gameName);
	await selectById(host.page, 'turnTimeLimit', GAME.gameSpeed);
	await setOpponentSlot(host.page, 1, OpponentType.OPEN);

	await openLobby(guest.page);
	await waitForConnected(guest.page);
	await selectGameByName(guest.page, gameName);
	await joinGame(guest.page, guest.name);
	await waitForGameOptions(guest.page);

	await startGame(host.page);
	await Promise.all([waitForGameView(host.page), waitForGameView(guest.page)]);
	await host.page.waitForFunction(() => !!window.__astriarchTest, undefined, { timeout: 15_000 });
	await host.page.evaluate(() => window.__astriarchTest!.waitForNextTick(15_000));

	// --- The guest leaves; the host pauses ---
	await guest.page.goto('about:blank');
	await expect.poll(() => gamePaused(host.page), { message: 'the host pauses' }).toBe(true);
	const cycleAtPause = await currentCycle(host.page);

	// The pause itself is what is under test: it has to last
	await host.page.waitForTimeout(PAUSE_MS);
	expect(await currentCycle(host.page), 'no game time passes while paused').toBe(cycleAtPause);

	// --- The guest comes back ---
	await openLobby(guest.page);
	await waitForConnected(guest.page);
	await selectGameByName(guest.page, gameName);
	await resumeGame(guest.page);
	await guest.page.waitForFunction(() => !!window.__astriarchTest, undefined, { timeout: 15_000 });
	await expect
		.poll(() => gamePaused(host.page), { message: 'the host resumes', timeout: 15_000 })
		.toBe(false);
	// A few ticks on both sides
	await host.page.evaluate(() => window.__astriarchTest!.waitForNextTick(15_000));
	await guest.page.evaluate(() => window.__astriarchTest!.waitForNextTick(15_000));

	const [hostCycle, guestCycle] = await Promise.all([
		currentCycle(host.page),
		currentCycle(guest.page)
	]);
	expect(hostCycle).not.toBeNull();
	expect(guestCycle).not.toBeNull();
	expect(
		Math.abs(hostCycle! - guestCycle!),
		`host cycle ${hostCycle} vs guest cycle ${guestCycle} (the pause was ${PAUSE_MS / 10_000} cycles)`
	).toBeLessThan(MAX_CYCLE_GAP);

	await assertNoDesyncError(host.page);
	await assertNoDesyncError(guest.page);
});
