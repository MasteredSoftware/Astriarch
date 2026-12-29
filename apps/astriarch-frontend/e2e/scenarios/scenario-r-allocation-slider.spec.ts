/**
 * Scenario R — the AllocationBar slider (docs/plan_mobile_responsive.md).
 *
 * On desktop (600px sidebar) and on a portrait phone (compact row):
 *  - a click or tap on the first, middle and last segment sets that segment, one command each;
 *  - a drag along the row sends one command, on release;
 *  - on a phone, a vertical swipe over the row sends nothing (the panel scrolls instead);
 *  - arrow keys, Home and End step the value; the Trading amount steps in whole units and
 *    aria-valuetext reads "<amount> of <max>" (the Sell Ore case has a maximum under 10).
 */
import {
	test,
	expect,
	devices,
	type BrowserContext,
	type CDPSession,
	type Locator,
	type Page
} from '@playwright/test';
import { openLobby, waitForConnected, createGame, setGameName } from '../helpers/lobby';
import { setOpponentSlot, startGame, OpponentType } from '../helpers/gameOptions';
import { waitForGameView } from '../helpers/inGame';
import { cleanupTestData, testGameName } from '../helpers/cleanup';
import { parseFrame } from '../helpers/fleetScenario';

const SEGMENTS = 20;

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType, ...PHONE_PORTRAIT } = devices['Pixel 7'];

async function startGameFor(page: Page, context: BrowserContext) {
	await context.addInitScript('window.__ASTRIARCH_TEST__ = true;');
	await openLobby(page);
	await waitForConnected(page);
	await createGame(page, 'Slider');
	await setGameName(page, testGameName('scenarioR'));
	await setOpponentSlot(page, 1, OpponentType.EASY_COMPUTER);
	await startGame(page);
	await waitForGameView(page);
}

/** Counts ADJUST_RESEARCH_PERCENT commands the page sends, with the percent each one asks for. */
function countResearchCommands(page: Page) {
	const state = { count: 0, percents: [] as number[] };
	page.on('websocket', (ws) => {
		ws.on('framesent', ({ payload }) => {
			const msg = parseFrame(payload);
			const command = msg?.payload?.command as
				| { type?: string; researchPercent?: number }
				| undefined;
			if (msg?.type === 'GAME_COMMAND' && command?.type === 'ADJUST_RESEARCH_PERCENT') {
				state.count++;
				state.percents.push(Math.round((command.researchPercent ?? NaN) * 100));
			}
		});
	});
	return state;
}

function segment(slider: Locator, index: number) {
	return slider.locator(':scope > div').nth(index);
}

async function centre(locator: Locator) {
	const box = (await locator.boundingBox())!;
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** The slider value as a percent, waiting for the server echo. */
function expectPercent(slider: Locator, percent: number) {
	return expect(slider).toHaveAttribute('aria-valuenow', String(percent), { timeout: 10_000 });
}

async function touch(
	cdp: CDPSession,
	type: 'touchStart' | 'touchMove' | 'touchEnd',
	points: { x: number; y: number }[]
) {
	await cdp.send('Input.dispatchTouchEvent', {
		type,
		touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: i + 1 }))
	});
}

async function swipe(
	cdp: CDPSession,
	from: { x: number; y: number },
	to: { x: number; y: number },
	steps = 10
) {
	await touch(cdp, 'touchStart', [from]);
	for (let i = 1; i <= steps; i++) {
		const t = i / steps;
		await touch(cdp, 'touchMove', [
			{ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t }
		]);
	}
	await touch(cdp, 'touchEnd', []);
}

test.beforeEach(async () => {
	await cleanupTestData();
});

test.afterEach(async () => {
	await cleanupTestData();
});

test.describe('Scenario R — allocation slider (desktop)', () => {
	test('Research: click, drag and keys land on the segment under the pointer', async ({
		page,
		context
	}) => {
		const sent = countResearchCommands(page); // before the socket opens
		await startGameFor(page, context);
		await page.keyboard.press('r');
		const slider = page.getByRole('slider', { name: 'Research allocation' });
		await expect(slider).toBeVisible();

		// First, middle and last segment: one command per click
		let expectedCommands = 0;
		for (const [index, percent] of [
			[0, 5],
			[10, 55],
			[19, 100]
		] as const) {
			await segment(slider, index).click();
			expectedCommands++;
			await expectPercent(slider, percent);
			expect(sent.count).toBe(expectedCommands);
		}

		// A drag sends once, on release
		const from = await centre(segment(slider, 2));
		const to = await centre(segment(slider, 15));
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
		await page.mouse.move(to.x, to.y, { steps: 10 });
		expect(sent.count).toBe(expectedCommands);
		await page.mouse.up();
		expectedCommands++;
		await expectPercent(slider, 80);
		expect(sent.count).toBe(expectedCommands);

		// Keys
		await slider.focus();
		await page.keyboard.press('ArrowLeft');
		await expectPercent(slider, 75);
		await page.keyboard.press('ArrowRight');
		await expectPercent(slider, 80);
		await page.keyboard.press('Home');
		await expectPercent(slider, 0);
		await page.keyboard.press('End');
		await expectPercent(slider, 100);

		// Held arrow key: repeats come faster than the server's echo. Each one must step on from
		// the last, not resend the same step. This holds because sendCommand applies the command
		// to the client model at once (optimistic execution), so `value` is already current. The
		// five repeats go in one task, so no echo can arrive between them.
		await page.keyboard.press('Home');
		await expectPercent(slider, 0);
		const before = sent.percents.length;
		await slider.evaluate((el) => {
			for (let i = 0; i < 5; i++) {
				el.dispatchEvent(
					new KeyboardEvent('keydown', { key: 'ArrowRight', repeat: i > 0, bubbles: true })
				);
			}
		});
		await expect.poll(() => sent.percents.length - before).toBe(5);
		expect(sent.percents.slice(before), 'one step per repeat').toEqual([5, 10, 15, 20, 25]);
		await expectPercent(slider, 25);
	});

	for (const [tradeType, resource, name] of [
		['Buy', 'Ore', 'Amount of ore'],
		['Buy', 'Iridium', 'Amount of iridium'],
		['Sell', 'Ore', 'Amount of ore']
	] as const) {
		test(`Trading ${tradeType} ${resource}: whole-unit keys and amount text`, async ({
			page,
			context
		}) => {
			await startGameFor(page, context);
			await page.keyboard.press('t');
			if (tradeType === 'Sell') {
				const sell = page.getByRole('button', { name: 'Sell', exact: true });
				await sell.click();
				await expect(sell).toHaveAttribute('aria-pressed', 'true');
			}
			await page.getByText(resource, { exact: true }).first().click();
			const slider = page.getByRole('slider', { name });
			await expect(slider).toBeVisible();
			const maxNow = async () =>
				Number(await slider.locator('xpath=following-sibling::div[1]/span[2]').innerText());
			const max = await maxNow();
			expect(max).toBeGreaterThan(0);
			if (tradeType === 'Sell') {
				// The starting stockpile (2 ore, no miners) keeps the maximum under 10, where the
				// old percent-based step stuck at 0
				expect(max, 'Sell Ore max comes from the starting stockpile').toBeGreaterThanOrEqual(2);
				expect(max, 'Sell Ore max comes from the starting stockpile').toBeLessThan(10);
			}
			const unit = Math.max(1, Math.round(max / SEGMENTS));
			const amountText = (n: number) => `${n} of ${max}`;
			// The component's own arithmetic, so rounding matches exactly
			const amountFor = (index: number) =>
				Math.min(Math.round(((index + 1) / SEGMENTS) * max), max);

			for (const index of [0, SEGMENTS / 2, SEGMENTS - 1]) {
				await segment(slider, index).click();
				await expect(slider).toHaveAttribute('aria-valuetext', amountText(amountFor(index)));
				expect(await maxNow()).toBe(max);
			}

			await slider.focus();
			await page.keyboard.press('Home');
			await expect(slider).toHaveAttribute('aria-valuetext', amountText(0));
			await page.keyboard.press('ArrowRight');
			await expect(slider).toHaveAttribute('aria-valuetext', amountText(unit));
			await page.keyboard.press('ArrowRight');
			await expect(slider).toHaveAttribute('aria-valuetext', amountText(Math.min(2 * unit, max)));
			await page.keyboard.press('End');
			await expect(slider).toHaveAttribute('aria-valuetext', amountText(amountFor(SEGMENTS - 1)));
		});
	}
});

test.describe('Scenario R — allocation slider (phone, compact row)', () => {
	test.use(PHONE_PORTRAIT);

	async function openResearch(page: Page, context: BrowserContext) {
		const sent = countResearchCommands(page); // before the socket opens
		await startGameFor(page, context);
		await page.getByRole('button', { name: 'Research', exact: true }).first().tap();
		const slider = page.getByRole('slider', { name: 'Research allocation' });
		await expect(slider).toBeVisible();
		return { sent, slider };
	}

	test('Research: a tap sets the segment under the finger', async ({ page, context }) => {
		const { sent, slider } = await openResearch(page, context);
		let expectedCommands = 0;
		for (const [index, percent] of [
			[0, 5],
			[10, 55],
			[19, 100]
		] as const) {
			await segment(slider, index).tap();
			expectedCommands++;
			await expectPercent(slider, percent);
			expect(sent.count).toBe(expectedCommands);
		}
	});

	test('Research: a swipe sends once, a vertical swipe scrolls', async ({
		page,
		context,
		browserName
	}) => {
		test.skip(
			browserName !== 'chromium',
			'swipes are sent through the Chrome DevTools Protocol (Chromium only)'
		);
		const { sent, slider } = await openResearch(page, context);
		let expectedCommands = 0;

		// A horizontal swipe sends once
		const cdp = await context.newCDPSession(page);
		const from = await centre(segment(slider, 2));
		const to = await centre(segment(slider, 15));
		await swipe(cdp, from, to);
		expectedCommands++;
		await expectPercent(slider, 80);
		expect(sent.count).toBe(expectedCommands);

		// A vertical swipe over the row scrolls the panel
		const mid = await centre(segment(slider, 8));
		await swipe(cdp, { x: mid.x, y: mid.y }, { x: mid.x, y: Math.max(10, mid.y - 120) });
		// A vertical swipe sends nothing: the next tap is the only new command
		await segment(slider, 4).tap();
		expectedCommands++;
		await expectPercent(slider, 25);
		expect(sent.count).toBe(expectedCommands);
	});
});
