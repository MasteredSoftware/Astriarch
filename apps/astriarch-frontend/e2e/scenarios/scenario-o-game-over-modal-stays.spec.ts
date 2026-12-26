/**
 * Scenario O — the game over modal stays until the player exits.
 *
 * Escape or a click outside used to close the game over modal without ending the game: the
 * player was left in a game the server had finished, with every command rejected. Its Exit
 * button is the only way out now.
 *
 * Flow:
 *  1. Start a game against a computer player.
 *  2. Resign (Exit Game > Resign Command): the server answers with GAME_OVER.
 *  3. Press Escape and click outside the modal: it is still open.
 *  4. Exit: the page reloads to the main menu.
 */

import { test, expect } from '@playwright/test';
import { openLobby, waitForConnected, createGame, setGameName } from '../helpers/lobby';
import { setOpponentSlot, startGame, OpponentType } from '../helpers/gameOptions';
import { waitForGameView } from '../helpers/inGame';
import { cleanupTestData, testGameName } from '../helpers/cleanup';

test.beforeEach(async () => {
	await cleanupTestData();
});

test.afterEach(async () => {
	await cleanupTestData();
});

test('Escape and a click outside do not close the game over modal', async ({ page }) => {
	await openLobby(page);
	await waitForConnected(page);
	await createGame(page, 'TestPlayer1');
	await setGameName(page, testGameName('scenarioO'));
	await setOpponentSlot(page, 1, OpponentType.NORMAL_COMPUTER);
	await startGame(page);
	await waitForGameView(page);

	await page.getByTitle('Exit Game').click();
	await page.getByRole('button', { name: /Resign Command/ }).click();

	const gameOver = page.getByRole('dialog').filter({ hasText: 'GAME OVER' });
	await expect(gameOver).toBeVisible();

	await page.keyboard.press('Escape');
	await page.mouse.click(10, 10);
	await page.waitForTimeout(500);
	await expect(gameOver).toBeVisible();

	await gameOver.getByRole('button', { name: 'Exit' }).click();
	await expect(page.getByTestId('show-lobby-btn')).toBeVisible();
});
