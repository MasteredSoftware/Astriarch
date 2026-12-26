/**
 * Scenario P — the "player destroyed" modal opens again after Escape.
 *
 * Escape or a click outside closes the modal without its Continue button. The next
 * elimination must still open it, so closing it any way clears the store.
 *
 * Flow:
 *  1. Start a game against a computer player.
 *  2. Open the "player destroyed" modal (test hook, as PLAYER_ELIMINATED does).
 *  3. Press Escape: it closes.
 *  4. Open it again: it is visible.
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

test('the "player destroyed" modal opens again after Escape closes it', async ({ page }) => {
	await page.context().addInitScript('window.__ASTRIARCH_TEST__ = true;');
	await openLobby(page);
	await waitForConnected(page);
	await createGame(page, 'TestPlayer1');
	await setGameName(page, testGameName('scenarioP'));
	await setOpponentSlot(page, 1, OpponentType.NORMAL_COMPUTER);
	await startGame(page);
	await waitForGameView(page);
	await page.waitForFunction(() => !!window.__astriarchTest, undefined, { timeout: 15_000 });

	const destroyed = page.getByRole('dialog').filter({ hasText: 'PLAYER DESTROYED' });

	await page.evaluate(() => window.__astriarchTest!.showPlayerEliminatedModal('Computer 1'));
	await expect(destroyed).toBeVisible();

	await page.keyboard.press('Escape');
	await expect(destroyed).toBeHidden();

	await page.evaluate(() => window.__astriarchTest!.showPlayerEliminatedModal('Computer 2'));
	await expect(destroyed).toBeVisible();
});
