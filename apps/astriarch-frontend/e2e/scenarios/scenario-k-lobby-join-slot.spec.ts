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
 * The second test leaves no Open slot: a player who isn't in the game sees no Join
 * button, while the host can go back to the lobby and return to the game (#107).
 * The third checks that the lobby details follow the host's changes live, with Join
 * on screen in a small window. The fourth checks that the host can't pick a system
 * count that would leave a joined player without a home planet (#106).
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

test('a full game offers no Join to outsiders, and Return to Game to the host', async ({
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

	// A player who isn't in the game gets no Join button on a full game (#107).
	await expect(guest.locator('[data-testid="join-game-btn"]')).toHaveCount(0);

	// The host is still in it: back in the lobby, the game isn't full for them, and
	// Return to Game takes them back to its options.
	const host = playerOne.page;
	await host.click('[data-testid="back-to-lobby-btn"]');
	await selectGameByName(host, gameName);
	await expect(host.locator('[data-testid="game-full-note"]')).toHaveCount(0);
	const returnBtn = host.locator('[data-testid="join-game-btn"]');
	await expect(returnBtn).toHaveText('Return to Game', { timeout: TIMEOUT });
	await returnBtn.click();
	await waitForGameOptions(host);
	await expect(host.locator('[data-testid="game-name-input"]')).toHaveValue(gameName);

	// The guest's screen never left the lobby.
	await expect(guest.locator('[data-testid="view-game-options"]')).toHaveCount(0);
});

test("the lobby details follow the host's changes, with Join on screen on a small window", async ({
	playerOne,
	playerTwo
}) => {
	const gameName = testGameName('scenarioKLive');

	await hostGame(playerOne.page, playerOne.name, gameName, [
		OpponentType.OPEN,
		OpponentType.CLOSED,
		OpponentType.CLOSED
	]);

	// A phone-sized window: the lobby stacks its panels.
	const guest = playerTwo.page;
	await guest.setViewportSize({ width: 390, height: 700 });
	await openLobby(guest);
	await waitForConnected(guest);
	await selectGameByName(guest, gameName);
	const maxPlayers = guest.locator('[data-testid="game-details-max-players"]');
	await expect(maxPlayers).toHaveText('2', { timeout: TIMEOUT });

	// The host adds a computer; the selected game's details update without reselecting it.
	await setOpponentSlot(playerOne.page, 2, OpponentType.EASY_COMPUTER);
	await expect(maxPlayers).toHaveText('3', { timeout: TIMEOUT });

	// Options show by name, and a change to them shows up live too.
	const speed = guest.locator('[data-testid="game-details-game-speed"]');
	await expect(guest.locator('[data-testid="game-details-galaxy-size"]')).toHaveText(
		/^\s*Small\s*$/
	);
	await expect(speed).toHaveText(/^\s*Normal\s*$/);
	await playerOne.page.locator('#turnTimeLimit').selectOption('4');
	await expect(speed).toHaveText(/^\s*Fast\s*$/, { timeout: TIMEOUT });

	// Join is on screen without scrolling the page (desktop) or .lobby-container (the mobile
	// layout scrolls inside it).
	const join = guest.locator('[data-testid="join-game-btn"]');
	await expect(join).toBeInViewport();
	expect(await guest.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0);
	expect(await guest.locator('.lobby-container').evaluate((el) => el.scrollTop)).toBe(0);

	// The host closes the last Open seat: Join goes away and the game shows as full.
	await setOpponentSlot(playerOne.page, 1, OpponentType.CLOSED);
	await expect(guest.locator('[data-testid="game-full-note"]')).toBeVisible({ timeout: TIMEOUT });
	await expect(join).toHaveCount(0);
});

test('the host cannot lower the system count below a joined player (#106)', async ({
	playerOne,
	playerTwo
}) => {
	const gameName = testGameName('scenarioKSystems');

	await hostGame(playerOne.page, playerOne.name, gameName, [
		OpponentType.CLOSED,
		OpponentType.OPEN,
		OpponentType.CLOSED
	]);

	// The guest takes Player 3 (position 2), which needs at least 3 systems.
	await clickJoin(playerTwo.page, gameName);
	await waitForGameOptions(playerTwo.page);
	await expect(playerRow(playerOne.page, 2)).toContainText('(Connected)', { timeout: TIMEOUT });

	const systems = playerOne.page.locator('#systemsToGenerate');
	await expect(systems.locator('option[value="2"]')).toBeDisabled();
	await expect(systems.locator('option[value="3"]')).toBeEnabled();
	await expect(systems.locator('option[value="4"]')).toBeEnabled();

	// 3 is still allowed, and the guest keeps their slot.
	await systems.selectOption('3');
	await expect(playerTwo.page.locator('#systemsToGenerate')).toHaveValue('3', { timeout: TIMEOUT });
	await expect(playerRow(playerTwo.page, 2)).toContainText('(Connected)');
});

test("a player name change shows on the other player's options screen", async ({
	playerOne,
	playerTwo
}) => {
	const gameName = testGameName('scenarioKRename');

	await hostGame(playerOne.page, playerOne.name, gameName, [
		OpponentType.OPEN,
		OpponentType.CLOSED,
		OpponentType.CLOSED
	]);
	await clickJoin(playerTwo.page, gameName);
	await waitForGameOptions(playerTwo.page);
	await expect(playerRow(playerOne.page, 1)).toContainText('(Connected)', { timeout: TIMEOUT });

	// The guest renames: the host's Player 2 row shows the new name.
	const guestName = playerTwo.page.locator('[data-testid="player-name-input"]');
	await guestName.fill('Renamed Guest');
	await guestName.blur();
	await expect(playerRow(playerOne.page, 1)).toContainText('Renamed Guest', { timeout: TIMEOUT });

	// The host renames: the guest's Player 1 row shows the new name.
	const hostName = playerOne.page.locator('[data-testid="player-name-input"]');
	await hostName.fill('Renamed Host');
	await hostName.blur();
	await expect(playerTwo.page.locator('[data-testid="player-row-0"]')).toContainText(
		'Renamed Host',
		{
			timeout: TIMEOUT
		}
	);
});
