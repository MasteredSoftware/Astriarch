/**
 * Scenario K — a joining player takes the first Open slot (#104)
 *
 * A computer slot before an Open slot used to give the joining human the
 * computer's position and player id. These tests check what both players see
 * in the lobby, that a later option change from the host keeps the joined
 * player in their slot, and that the started game has unique player ids.
 *
 * Flow (first test):
 *  1. The host sets Player 2 to a computer, Player 3 to Open, Player 4 to Closed.
 *  2. A second human joins.
 *  3. Both screens show the guest in the Player 3 row, and the host's Player 2
 *     row still shows the computer.
 *  4. The host changes an option; the guest stays in the Player 3 row.
 *  5. The host starts the game: 3 players, unique ids, the guest exactly once.
 *
 * The second test leaves no Open slot and checks that the join is refused.
 */

import { expect, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures/player';
import {
	openLobby,
	waitForConnected,
	createGame,
	selectGameByName,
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
import type { PlayerSample } from '../../src/lib/testing/testHooksTypes';

const TIMEOUT = 15_000;

test.beforeEach(async () => {
	await cleanupTestData();
});

test.afterEach(async () => {
	await cleanupTestData();
});

async function enableTestHooks(context: BrowserContext): Promise<void> {
	await context.addInitScript('window.__ASTRIARCH_TEST__ = true;');
}

/** Host creates a 4-system game with the given opponent slots (index 1..3). */
async function hostGame(page: Page, hostName: string, gameName: string, slots: string[]) {
	await openLobby(page);
	await waitForConnected(page);
	await createGame(page, hostName);
	await setGameName(page, gameName);
	await expect(page.locator('#systemsToGenerate')).toHaveValue('4');
	for (let i = 0; i < slots.length; i++) {
		await setOpponentSlot(page, i + 1, slots[i]);
	}
}

/** Guest clicks Join in the lobby details panel (without waiting for game options). */
async function clickJoin(page: Page, gameName: string): Promise<void> {
	await openLobby(page);
	await waitForConnected(page);
	await selectGameByName(page, gameName);
	await page.click('[data-testid="join-game-btn"]');
}

function playerRow(page: Page, slot: number) {
	return page.locator(`[data-testid="player-row-${slot}"]`);
}

async function players(page: Page): Promise<PlayerSample[]> {
	await page.waitForFunction(() => !!window.__astriarchTest, undefined, { timeout: TIMEOUT });
	return page.evaluate(() => window.__astriarchTest!.players());
}

test('a joining player takes the first Open slot after a computer slot', async ({
	playerOne,
	playerTwo
}) => {
	const gameName = testGameName('scenarioK');
	await enableTestHooks(playerOne.context);
	await enableTestHooks(playerTwo.context);

	await hostGame(playerOne.page, playerOne.name, gameName, [
		OpponentType.EASY_COMPUTER,
		OpponentType.OPEN,
		OpponentType.CLOSED
	]);

	// The guest's name is sent with the join, so the server names the slot with it.
	await clickJoin(playerTwo.page, gameName);
	await waitForGameOptions(playerTwo.page);

	// Host: the guest is in the Player 3 row; Player 2 is still the computer.
	await expect(playerRow(playerOne.page, 2)).toContainText('(Connected)', { timeout: TIMEOUT });
	await expect(playerRow(playerOne.page, 1)).not.toContainText('(Connected)');
	await expect(playerOne.page.locator('[data-testid="opponent-slot-1"]')).toHaveValue(
		OpponentType.EASY_COMPUTER
	);

	// Guest: sees itself in the Player 3 row, not in the computer's row.
	await expect(playerRow(playerTwo.page, 2)).toContainText('(Connected)', { timeout: TIMEOUT });
	await expect(playerRow(playerTwo.page, 1)).not.toContainText('(Connected)');

	// A later option change from the host must not reopen the guest's slot.
	await playerOne.page.locator('#planetsPerSystem').selectOption('5');
	await expect(playerTwo.page.locator('#planetsPerSystem')).toHaveValue('5', { timeout: TIMEOUT });
	await expect(playerRow(playerOne.page, 2)).toContainText('(Connected)');
	await expect(playerRow(playerTwo.page, 2)).toContainText('(Connected)');

	// Start: both reach the game, with 3 players and unique ids.
	await startGame(playerOne.page);
	await waitForGameView(playerTwo.page);

	for (const page of [playerOne.page, playerTwo.page]) {
		const list = await players(page);
		expect(list).toHaveLength(3);
		expect(new Set(list.map((p) => p.id)).size).toBe(3);
		expect(list.filter((p) => p.type !== 0)).toHaveLength(1);
		expect(list.filter((p) => p.type === 0)).toHaveLength(2);
	}
});

test('a join is refused when every non-closed slot is a computer', async ({
	playerOne,
	playerTwo
}) => {
	const gameName = testGameName('scenarioKFull');

	await hostGame(playerOne.page, playerOne.name, gameName, [
		OpponentType.EASY_COMPUTER,
		OpponentType.CLOSED,
		OpponentType.CLOSED
	]);

	// The lobby list marks the game full and the details panel shows the full note.
	const guest = playerTwo.page;
	await openLobby(guest);
	await waitForConnected(guest);
	const item = guest.locator('[data-testid^="game-item-"]', { hasText: gameName });
	await expect(item).toBeVisible({ timeout: TIMEOUT });
	await expect(item).toContainText('Waiting for Players');
	await expect(item).toContainText('1/1');
	await expect(item).toContainText('(Full)');
	await item.click();
	await expect(guest.locator('[data-testid="game-full-note"]')).toBeVisible({ timeout: TIMEOUT });
	await guest.click('[data-testid="join-game-btn"]');

	await expect(
		playerTwo.page.locator('[data-testid="notification-error"]', { hasText: 'Game is full' })
	).toBeVisible({ timeout: TIMEOUT });
	await expect(playerTwo.page.locator('[data-testid="view-game-options"]')).toHaveCount(0);
	await expect(playerTwo.page.locator('[data-testid="view-lobby"]').first()).toBeVisible();

	// The host's lobby is unchanged: no one is connected in the computer's row.
	await expect(playerRow(playerOne.page, 1)).not.toContainText('(Connected)');
});
