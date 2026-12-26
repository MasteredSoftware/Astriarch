/**
 * Scenario Q — the game goes on after a destroyed host leaves (issue #123).
 *
 * The server played a game's time only when a client asked, and the host's client asked every
 * 10s. A destroyed player doesn't pause the game, so once a destroyed host left, nothing played
 * it: the computer players stood still for everyone else until they sent a command. The
 * server's game clock now plays every running game.
 *
 * Flow (Very Fast: 10s per cycle):
 *  1. The host starts a game with a second human (the guest) and a computer player.
 *  2. The host's planets go to the computer player: the next advance destroys the host, who
 *     gets the game over modal and exits.
 *  3. The guest sends nothing. The server's stored cycle must still move on.
 */

import { expect } from '@playwright/test';
import { test } from '../fixtures/player';
import {
	openLobby,
	waitForConnected,
	createGame,
	selectGameByName,
	joinGame,
	setGameName
} from '../helpers/lobby';
import {
	setOpponentSlot,
	startGame,
	waitForGameOptions,
	OpponentType
} from '../helpers/gameOptions';
import { waitForGameView } from '../helpers/inGame';
import { cleanupTestData, testGameName } from '../helpers/cleanup';
import { GAME, selectById } from '../helpers/fleetScenario';
import { gameClock, handOverPlanets } from '../helpers/testBackend';

/** How long the guest sits idle: a bit more than two of the server's 10s ticks. */
const IDLE_MS = 25_000;

test.describe.configure({ timeout: 120_000 });

test.beforeEach(async () => {
	await cleanupTestData();
});

test.afterEach(async () => {
	await cleanupTestData();
});

test('the server keeps playing the game after a destroyed host exits', async ({
	playerOne: host,
	playerTwo: guest
}) => {
	const gameName = testGameName('scenarioQ');

	await openLobby(host.page);
	await waitForConnected(host.page);
	await createGame(host.page, host.name);
	await setGameName(host.page, gameName);
	await selectById(host.page, 'turnTimeLimit', GAME.gameSpeed);
	await setOpponentSlot(host.page, 1, OpponentType.OPEN);
	await setOpponentSlot(host.page, 2, OpponentType.NORMAL_COMPUTER);

	await openLobby(guest.page);
	await waitForConnected(guest.page);
	await selectGameByName(guest.page, gameName);
	await joinGame(guest.page, guest.name);
	await waitForGameOptions(guest.page);

	await startGame(host.page);
	await Promise.all([waitForGameView(host.page), waitForGameView(guest.page)]);

	// --- The host is destroyed and exits ---
	await handOverPlanets(gameName, 0);
	const gameOver = host.page.getByRole('dialog').filter({ hasText: 'GAME OVER' });
	await expect(gameOver).toBeVisible({ timeout: 30_000 });
	await gameOver.getByRole('button', { name: 'Exit' }).click();
	await expect(host.page.getByTestId('show-lobby-btn')).toBeVisible();

	// --- The guest sits idle; the server plays on ---
	const before = await gameClock(gameName);
	await guest.page.waitForTimeout(IDLE_MS);
	const after = await gameClock(gameName);

	expect(
		after.currentCycle - before.currentCycle,
		`the server's cycle went from ${before.currentCycle} to ${after.currentCycle} in ${IDLE_MS / 1000}s`
	).toBeGreaterThan(1);
});
