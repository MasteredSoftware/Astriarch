/**
 * Scenario E — Main tab hotkeys and key-collision behavior
 *
 * Validates that in-game main tab shortcuts navigate as expected and that
 * gameplay hotkeys remain available (A in Fleet Command), and that N/B switch planets. Also checks that a build card
 * rejected for cost shows its "Can't afford" label (hotkey and click) and then restores it.
 */

import { test, expect, type Page } from '@playwright/test';
import { openLobby, waitForConnected, createGame, setGameName } from '../helpers/lobby';
import { setOpponentSlot, startGame, OpponentType } from '../helpers/gameOptions';
import { waitForGameView } from '../helpers/inGame';
import { cleanupTestData, testGameName } from '../helpers/cleanup';
import { grantPlanet } from '../helpers/testBackend';

function getTabButton(page: Page, label: string) {
	return page.getByRole('button', { name: label }).first();
}

function getTabContainer(page: Page, label: string) {
	return getTabButton(page, label).locator(
		'xpath=ancestor::div[contains(@class,"pointer-events-none relative")][1]'
	);
}

async function expectTabSelected(page: Page, selectedLabel: string, unselectedLabels: string[]) {
	await expect(getTabButton(page, selectedLabel)).toHaveAttribute('fill', '#00FFFF');
	for (const label of unselectedLabels) {
		await expect(getTabButton(page, label)).toHaveAttribute('fill', '#1B1F25');
	}
}

test.beforeEach(async () => {
	await cleanupTestData();
});

test.afterEach(async () => {
	await cleanupTestData();
});

test('main tab hotkeys navigate views and preserve fleet select-all on A', async ({
	page,
	context
}) => {
	await context.addInitScript('window.__ASTRIARCH_TEST__ = true;');
	const gameName = testGameName('scenarioE');

	await openLobby(page);
	await waitForConnected(page);
	await createGame(page, 'TestPlayer1');

	await setGameName(page, gameName);

	await setOpponentSlot(page, 1, OpponentType.NORMAL_COMPUTER);
	await startGame(page);
	await waitForGameView(page);
	await page.waitForFunction(() => !!window.__astriarchTest, undefined, { timeout: 15_000 });

	// Verify visual shortcut cue underlines are present on main navigation tabs.
	// Case-insensitive: the DOM holds the label's own letter (e.g. lowercase 'e' in 'Planets'); CSS uppercases it.
	await expect(getTabContainer(page, 'Planets').locator('u')).toHaveText(/^E$/i);
	await expect(getTabContainer(page, 'Fleets').locator('u')).toHaveText(/^F$/i);
	await expect(getTabContainer(page, 'Research').locator('u')).toHaveText(/^R$/i);
	await expect(getTabContainer(page, 'Trading').locator('u')).toHaveText(/^T$/i);
	await expect(getTabContainer(page, 'Activity').locator('u')).toHaveText(/^C$/i);

	await expectTabSelected(page, 'Planets', ['Fleets', 'Research', 'Trading', 'Activity']);

	await page.keyboard.press('f');
	await expect(page.getByText('Send ships from', { exact: false })).toBeVisible({
		timeout: 10_000
	});
	await expectTabSelected(page, 'Fleets', ['Planets', 'Research', 'Trading', 'Activity']);

	// Ensure the fleet gameplay hotkey does not conflict with main-tab navigation.
	await page.keyboard.press('a');
	await expect(page.getByText('Send ships from', { exact: false })).toBeVisible({
		timeout: 10_000
	});
	await expectTabSelected(page, 'Fleets', ['Planets', 'Research', 'Trading', 'Activity']);

	await page.keyboard.press('r');
	await expect(page.getByText('Research improvements', { exact: false })).toBeVisible({
		timeout: 10_000
	});
	await expectTabSelected(page, 'Research', ['Planets', 'Fleets', 'Trading', 'Activity']);

	await page.keyboard.press('t');
	await expect(page.getByText('Trading from', { exact: false })).toBeVisible({ timeout: 10_000 });
	await expectTabSelected(page, 'Trading', ['Planets', 'Fleets', 'Research', 'Activity']);

	await page.keyboard.press('c');
	await expect(page.getByText('Activity Center', { exact: false })).toBeVisible({
		timeout: 10_000
	});
	await expectTabSelected(page, 'Activity', ['Planets', 'Fleets', 'Research', 'Trading']);

	await page.keyboard.press('e');
	await expect(page.getByText('Build Items', { exact: false })).toBeVisible({ timeout: 10_000 });
	await expectTabSelected(page, 'Planets', ['Fleets', 'Research', 'Trading', 'Activity']);

	// P is Space Platform's build hotkey, not a tab hotkey: it must not switch tabs.
	// (A new game can't afford a Space Platform, so we don't expect it to be queued.)
	await page.keyboard.press('p');
	await expectTabSelected(page, 'Planets', ['Fleets', 'Research', 'Trading', 'Activity']);

	// The rejected hotkey press shows why, then the cost row comes back
	const platformCard = page.locator('div[role="button"][aria-disabled="true"]', {
		hasText: 'Space Platform'
	});
	const rejectionLabel = platformCard.locator('.rejection-label');
	const costAmount = platformCard.locator('span.text-astriarch-caption-12-semibold').first();
	await expect(rejectionLabel).toHaveText("Can't afford");
	await expect(rejectionLabel).toHaveCount(0, { timeout: 5_000 });
	await expect(costAmount).toBeVisible();

	// Clicking it shakes (astriarch-fx-rejected) and shows the same label. Listen for the
	// animation start rather than polling the attribute, which clears after 240ms.
	await platformCard.evaluate((el) => {
		el.addEventListener('animationstart', (e) => {
			if (e.target === el)
				el.setAttribute('data-test-animation', (e as AnimationEvent).animationName);
		});
	});
	// aria-disabled makes Playwright wait for "enabled"; the card is meant to take this click
	await platformCard.click({ force: true });
	await expect(platformCard).toHaveAttribute('data-test-animation', 'astriarch-fx-rejected');
	await expect(rejectionLabel).toHaveText("Can't afford");
	await expect(rejectionLabel).toHaveCount(0, { timeout: 5_000 });
	await expect(costAmount).toBeVisible();

	// Remapped build hotkeys still work: Farm moved from R (now Research) to M and is
	// affordable at game start, so pressing M should enqueue it.
	const buildQueueSection = page.locator('div', {
		has: page.getByRole('heading', { name: 'Build Queue' })
	});
	const buildQueueRemoveButtons = buildQueueSection.locator('button', { hasText: '✕' });
	const initialQueueCount = await buildQueueRemoveButtons.count();

	await page.keyboard.press('m');
	await expect
		.poll(async () => await buildQueueRemoveButtons.count(), { timeout: 10_000 })
		.toBe(initialQueueCount + 1);
	await expectTabSelected(page, 'Planets', ['Fleets', 'Research', 'Trading', 'Activity']);

	// N is only "next planet" (issue #119): it must not also queue a Defender. D builds one.
	// Press N twice so the old behavior would show up as two queued Defenders, not one.
	// A queue row's name sits next to its remove button
	const queuedDefenders = page
		.getByRole('button', { name: 'Remove from build queue' })
		.locator('..')
		.getByText('Defender', { exact: true });
	await page.keyboard.press('n');
	await page.keyboard.press('n');
	await page.keyboard.press('d');
	await expect
		.poll(async () => await buildQueueRemoveButtons.count(), { timeout: 10_000 })
		.toBe(initialQueueCount + 2);
	await expect(queuedDefenders).toHaveCount(1);

	// Each card's hotkey is an underlined letter from its own name
	const cardUnderline = (name: string) =>
		page.locator('div[role="button"]', { hasText: name }).locator('u');
	await expect(cardUnderline('Defender')).toHaveText(/^D$/i);
	await expect(cardUnderline('Destroyer')).toHaveText(/^O$/i);

	// N and B change planets. Grant two more so B going backward differs from N going forward.
	const selectedPlanetId = () => page.evaluate(() => window.__astriarchTest!.selectedPlanetId());
	const home = await selectedPlanetId();
	expect(home, 'home planet selected').not.toBeNull();
	const grantedIds: number[] = [];
	for (let i = 0; i < 2; i++) {
		const grant = await grantPlanet(gameName);
		grantedIds.push(grant.grantedPlanetId);
	}
	await page.evaluate(() => window.__astriarchTest!.requestStateSync());
	await page.evaluate(
		([ids, ms]) => {
			const t = window.__astriarchTest!;
			return Promise.all(ids.map((id) => t.waitForOwnedPlanet(id, ms))).then(() => {});
		},
		[grantedIds, 15_000] as const
	);
	await expect(page.getByTitle('Next planet (N)')).toBeVisible();

	await page.keyboard.press('n');
	await expect.poll(selectedPlanetId).not.toBe(home);
	const afterN = await selectedPlanetId();
	await page.keyboard.press('b');
	await expect.poll(selectedPlanetId).toBe(home);
	// Backward from the first planet wraps to the last, which is neither home nor the N planet
	await page.keyboard.press('b');
	await expect.poll(selectedPlanetId).not.toBe(home);
	expect(await selectedPlanetId(), 'B wraps backward, not forward').not.toBe(afterN);
});
