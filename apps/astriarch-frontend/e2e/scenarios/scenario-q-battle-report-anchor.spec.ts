/**
 * Scenario Q — a battle report opened from the event log stays at the top of the Activity
 * list when a new event arrives (#125).
 *
 * Setup is scenario G's (seed 20261125, one Easy AI, a 47-ship fleet staged next to the AI
 * home planet T). The fleet is sent with the test hook and captures T, which logs a
 * PLANET_CAPTURED battle. Flow: click that battle in the event log, check the report opens
 * with its top at the list top, add an event through the test hook (as a server event
 * would), and check the report has not moved. The check requires the opened report to be the
 * clicked battle's (its message and a BATTLE REPORT section). Native scroll anchoring
 * (`overflow-anchor`) is turned off on the list during the prepend, so only the app's anchor
 * can hold the report. It also checks the report's win chance.
 *
 * The rule that drops the anchor when the report is off screen is covered by the
 * `entryIntersectsView` unit tests: pushing a report below the fold is flaky here.
 */

import { test, expect, type Page, type ConsoleMessage } from '@playwright/test';
import { openLobby, waitForConnected, createGame } from '../helpers/lobby';
import { setOpponentSlot, startGame, OpponentType } from '../helpers/gameOptions';
import { waitForGameView, assertNoDesyncError } from '../helpers/inGame';
import { cleanupTestData, testGameName } from '../helpers/cleanup';
import { setGalaxySeed, setupFleetAttack } from '../helpers/testBackend';
import { PAGE_HELPERS_SCRIPT } from '../perf/perfScenario';
import { GAME, selectById, setCheckbox } from '../helpers/fleetScenario';

const SEED = 20261125;
const MS_PER_CYCLE = 10_000; // Very Fast

/** The offset of the report's top below the list's top, in px (the list is the entry's parent). */
function reportOffset(page: Page, id: string): Promise<number> {
	return page.evaluate((activityId) => {
		const entry = document.querySelector(`[data-activity-id="${CSS.escape(activityId)}"]`);
		if (!entry?.parentElement) throw new Error('no open report in the Activity list');
		return entry.getBoundingClientRect().top - entry.parentElement.getBoundingClientRect().top;
	}, id);
}

test.describe('Scenario Q — battle report anchor (#125)', () => {
	test.beforeAll(async () => {
		await cleanupTestData();
		await setGalaxySeed(SEED);
	});

	test.afterAll(async () => {
		await setGalaxySeed(null);
		await cleanupTestData();
	});

	test('a report opened from the event log stays at the list top when an event arrives', async ({
		page,
		context
	}) => {
		test.setTimeout(240_000);
		const gameName = testGameName('scenQ_anchor');
		const pageErrors: string[] = [];
		const consoleErrors: string[] = [];

		await context.addInitScript('window.__ASTRIARCH_TEST__ = true;\n' + PAGE_HELPERS_SCRIPT);
		page.on('console', (msg: ConsoleMessage) => {
			if (msg.type() === 'error') consoleErrors.push(msg.text());
		});
		page.on('pageerror', (err) => pageErrors.push(err.message));

		await openLobby(page);
		await waitForConnected(page);
		await createGame(page, 'Conqueror');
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

		// Stage the fleet, resync, and send it (no canvas click) to capture T
		const setup = await setupFleetAttack(gameName);
		const { targetPlanetId: T, stagingPlanetId: S } = setup;
		const captureTimeoutMs = setup.hexDistance * MS_PER_CYCLE * 2 + 20_000;
		await page.evaluate(() => window.__astriarchTest!.requestStateSync());
		await page.evaluate((s) => window.__astriarchTest!.waitForOwnedPlanet(s, 15_000), S);
		await page.evaluate(([s, t]) => window.__astriarchTest!.sendAllMobileShips(s, t), [
			S,
			T
		] as const);
		await page.evaluate(([t, ms]) => window.__astriarchTest!.waitForOwnedPlanet(t, ms), [
			T,
			captureTimeoutMs
		] as const);

		// Open the capture's report from the event log. The log may be collapsed to its newest entry.
		const entry = page
			.locator(`[data-testid="event-log-entry"][data-planet-id="${T}"]`)
			.filter({ hasText: /captured/i })
			.first();
		await expect(entry).toBeEnabled({ timeout: 15_000 });
		const message = (await entry.getAttribute('title'))!;
		await entry.click();

		// The report that opened is the clicked battle's
		const report = page
			.locator('[data-testid="activity-entry"]')
			.filter({ hasText: 'BATTLE REPORT' })
			.filter({ hasText: message });
		await expect(report).toHaveCount(1);
		// 744 strength against a home planet's few defenders: over 4 to 1, so the estimate is its 99% cap
		await expect(report).toContainText('Win Chance: 99%');
		const reportId = (await report.getAttribute('data-activity-id'))!;
		await expect.poll(() => reportOffset(page, reportId)).toBeLessThanOrEqual(1);
		expect(await reportOffset(page, reportId)).toBeGreaterThanOrEqual(-1);

		// Turn off the browser's own scroll anchoring so only the app's anchor can hold the report
		await page.evaluate((id) => {
			const list = document.querySelector(`[data-activity-id="${CSS.escape(id)}"]`)?.parentElement;
			if (!list) throw new Error('no Activity list');
			list.style.overflowAnchor = 'none';
		}, reportId);

		// A new event is prepended: the report stays where it was
		await page.evaluate(() => window.__astriarchTest!.addActivityNotification('e2e prepend'));
		await expect(
			page.locator('[data-testid="activity-entry"]').filter({ hasText: 'e2e prepend' })
		).toHaveCount(1);
		await expect
			.poll(async () => Math.abs(await reportOffset(page, reportId)))
			.toBeLessThanOrEqual(1);

		expect(pageErrors, 'page errors').toEqual([]);
		expect(consoleErrors, 'console errors').toEqual([]);
		await assertNoDesyncError(page);
	});
});
