/**
 * Scenario V — layout details at the narrowest full-header desktop size (1280px).
 *
 *  - the volume and game speed popups open fully on screen (both buttons sit near the right edge);
 *  - every build item's name and costs stay inside its card, "Space Platform" included, and
 *    the costs line up across the cards;
 *  - page text can't be selected, but text fields still can.
 */
import { test, expect } from '@playwright/test';
import { openLobby, waitForConnected, createGame, setGameName } from '../helpers/lobby';
import { setOpponentSlot, startGame, OpponentType } from '../helpers/gameOptions';
import { waitForGameView } from '../helpers/inGame';
import { cleanupTestData, testGameName } from '../helpers/cleanup';

test.use({ viewport: { width: 1280, height: 720 } });

test.beforeAll(() => cleanupTestData());
test.afterAll(() => cleanupTestData());

test('popups, build items and text selection at 1280px', async ({ page }) => {
	test.setTimeout(90_000);
	await openLobby(page);
	await waitForConnected(page);
	await createGame(page, 'Polish');
	await setGameName(page, testGameName('scenV'));

	const input = page.locator('input[type="text"]').first();
	await expect(input).toHaveCSS('user-select', 'text');

	await setOpponentSlot(page, 1, OpponentType.EASY_COMPUTER);
	await startGame(page);
	await waitForGameView(page);

	// Build items
	const card = (name: string) => page.getByRole('button', { name: new RegExp(`^${name}\\b.*\\d`) });
	const costTops: number[] = [];
	for (const name of ['Defender', 'Scout', 'Battleship', 'Space Platform']) {
		const item = card(name).last();
		await item.scrollIntoViewIfNeeded();
		const m = await item.evaluate((el) => {
			const box = el.getBoundingClientRect();
			const range = document.createRange();
			const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			const texts: DOMRect[] = [];
			let costTop = 0;
			while (walker.nextNode()) {
				const text = walker.currentNode.textContent!.trim();
				if (!text) continue;
				range.selectNodeContents(walker.currentNode);
				const rect = range.getBoundingClientRect();
				texts.push(rect);
				if (/^\d+$/.test(text)) costTop = rect.top - box.top;
			}
			return {
				costTop,
				right: box.right - Math.max(...texts.map((r) => r.right)),
				bottom: box.bottom - Math.max(...texts.map((r) => r.bottom))
			};
		});
		expect(m.right, `${name}: text inside the card's right edge`).toBeGreaterThanOrEqual(4);
		expect(m.bottom, `${name}: costs inside the card's bottom edge`).toBeGreaterThanOrEqual(4);
		costTops.push(m.costTop);
	}
	expect(Math.max(...costTops) - Math.min(...costTops), `cost rows ${costTops}`).toBeLessThan(2);
	await page.screenshot({ path: test.info().outputPath('build-items.png') });

	// Header popups
	for (const [title, selector] of [
		[/^(Unmute|Mute) Audio$/, '.audio-controls'],
		[/^Game Speed: \d$/, '[data-testid="game-speed-panel"]']
	] as const) {
		await page.getByTitle(title).click();
		const popup = page.locator(selector);
		await expect(popup).toBeVisible();
		await page.screenshot({
			path: test.info().outputPath(`popup-${selector.replace(/\W+/g, '')}.png`)
		});
		const box = (await popup.boundingBox())!;
		expect.soft(box.x, `${selector} left edge`).toBeGreaterThanOrEqual(0);
		expect.soft(box.x + box.width, `${selector} right edge`).toBeLessThanOrEqual(1280);
	}

	// Select all: nothing on the page is selectable
	await page.keyboard.press('Escape');
	await page.evaluate(() => document.execCommand('selectAll'));
	expect(await page.evaluate(() => getSelection()!.toString().trim())).toBe('');
});
