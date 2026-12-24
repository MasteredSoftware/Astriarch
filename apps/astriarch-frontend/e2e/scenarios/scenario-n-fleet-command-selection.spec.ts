/**
 * Scenario N — Fleet Command doesn't select ships on its own (issue #114).
 *
 * Opening Fleet Command used to select the first ship, which put the galaxy map into
 * destination selection, so clicking a planet picked a destination instead of showing
 * that planet. Now:
 *   - no ship is selected until the player picks one, and map clicks select planets;
 *   - a planet we don't own shows "not under your control" instead of "Unknown";
 *   - number keys select the first N ships (0 selects none), and selecting ships starts
 *     destination selection, which ends again when the selection empties;
 *   - Select All becomes Deselect All while every ship is selected;
 *   - after reopening, a map click on another planet selects it (it can't pick a destination);
 *   - switching planets with the PlanetSelector drops a destination chosen for the old planet.
 */

import { test, expect, type Page } from '@playwright/test';
import { openLobby, waitForConnected, createGame } from '../helpers/lobby';
import { setOpponentSlot, startGame, OpponentType } from '../helpers/gameOptions';
import { waitForGameView, openFleetCommandView } from '../helpers/inGame';
import { cleanupTestData, testGameName } from '../helpers/cleanup';
import { setGalaxySeed, grantPlanet } from '../helpers/testBackend';
import { PAGE_HELPERS_SCRIPT } from '../perf/perfScenario';
import {
	GAME,
	selectById,
	setCheckbox,
	waitForStablePlanetPosition,
	selectPlanetInFleetCommand,
	canvasIsTopmostAt
} from '../helpers/fleetScenario';

const SEED = 20261125;

/** Page coordinates of planet `id` once it stops moving, if it is on screen and clickable. */
async function clickablePlanetPoint(page: Page, id: number) {
	const box = (await page.locator('canvas').first().boundingBox())!;
	const p = await waitForStablePlanetPosition(page, id);
	if (!p || p.x < 0 || p.y < 0 || p.x > box.width || p.y > box.height) return null;
	const point = { x: box.x + p.x, y: box.y + p.y };
	return (await canvasIsTopmostAt(page, point.x, point.y)) ? point : null;
}

test.describe('Scenario N — Fleet Command ship selection', () => {
	test.use({ viewport: { width: 1600, height: 1000 } });

	test.beforeAll(async () => {
		await cleanupTestData();
		await setGalaxySeed(SEED);
	});

	test.afterAll(async () => {
		await setGalaxySeed(null);
		await cleanupTestData();
	});

	test('no auto-select, number keys, Select All toggle, unowned planet message', async ({
		page,
		context
	}) => {
		test.setTimeout(120_000);
		await context.addInitScript('window.__ASTRIARCH_TEST__ = true;\n' + PAGE_HELPERS_SCRIPT);

		await openLobby(page);
		await waitForConnected(page);
		await createGame(page, 'Navigator');
		const gameName = testGameName('scenN_selection');
		await page.locator('[data-testid="game-name-input"]').fill(gameName);
		await page.locator('[data-testid="game-name-input"]').blur();
		await selectById(page, 'galaxySize', GAME.galaxySize);
		await selectById(page, 'systemsToGenerate', GAME.systemsToGenerate);
		await selectById(page, 'planetsPerSystem', GAME.planetsPerSystem);
		await setCheckbox(page, 'distributePlanets', GAME.distributePlanetsEvenly);
		await setCheckbox(page, 'quickStart', GAME.quickStart); // home starts with a Scout
		await setOpponentSlot(page, 1, OpponentType.EASY_COMPUTER);
		await startGame(page);
		await waitForGameView(page);
		await page.waitForFunction(() => !!window.__astriarchTest, undefined, { timeout: 15_000 });

		await openFleetCommandView(page);
		const home = await page.evaluate(() => window.__astriarchTest!.selectedPlanetId());
		expect(home, 'home planet selected').not.toBeNull();
		const card = page.locator('[data-testid="ship-card"]').first();
		const selectAll = page.locator('[data-testid="select-all-btn"]');
		const destination = () =>
			page.evaluate(() => window.__astriarchTest!.fleetCommandDestinationPlanetId());

		// --- Nothing is selected on open ---------------------------------------------------
		await expect(card).toBeVisible();
		await expect(card).toHaveAttribute('aria-pressed', 'false');
		await expect(page.locator('[data-testid="select-ships-prompt"]')).toBeVisible();

		// --- So a map click selects the planet, and an unowned one says so -------------------
		const unowned = await page.evaluate(
			(h) => window.__astriarchTest!.nearestPlanetNotOwned(h),
			home!
		);
		expect(unowned, 'a planet we do not own').not.toBeNull();
		let target: { x: number; y: number } | null = null;
		await expect
			.poll(async () => (target = await clickablePlanetPoint(page, unowned!)) !== null, {
				message: `planet ${unowned} clickable on the canvas`,
				timeout: 20_000
			})
			.toBe(true);
		await page.mouse.click(target!.x, target!.y);
		await expect
			.poll(() => page.evaluate(() => window.__astriarchTest!.selectedPlanetId()))
			.toBe(unowned);
		expect(await destination(), 'no destination picked').toBeNull();
		await expect(page.locator('[data-testid="fleet-planet-not-owned"]')).toContainText(
			'is not under your control'
		);
		await expect(page.locator('[data-testid="send-ships-btn"]')).toHaveCount(0);

		// --- Back home: number keys select the first N ships, 0 selects none ----------------
		let homePoint: { x: number; y: number } | null = null;
		await expect
			.poll(async () => (homePoint = await clickablePlanetPoint(page, home!)) !== null, {
				message: 'home planet clickable on the canvas',
				timeout: 20_000
			})
			.toBe(true);
		await page.mouse.click(homePoint!.x, homePoint!.y);
		await expect(page.locator('[data-testid="view-fleet-command"]')).toHaveAttribute(
			'data-selected-planet-id',
			String(home)
		);
		await expect(card).toHaveAttribute('aria-pressed', 'false');

		await page.keyboard.press('1');
		await expect(card).toHaveAttribute('aria-pressed', 'true');
		await expect(page.getByText('Select a destination planet on the galaxy map')).toBeVisible();

		// Leaving Fleet Command and reopening it starts with nothing selected
		await page.getByRole('button', { name: 'Planets', exact: true }).first().click();
		await openFleetCommandView(page);
		await expect(card).toHaveAttribute('aria-pressed', 'false');
		await expect(page.locator('[data-testid="select-ships-prompt"]')).toBeVisible();
		expect(await destination(), 'no destination after reopening').toBeNull();
		// The map click selects the (unowned) planet instead of picking a destination
		await expect
			.poll(async () => (target = await clickablePlanetPoint(page, unowned!)) !== null, {
				message: `planet ${unowned} clickable after reopening`,
				timeout: 20_000
			})
			.toBe(true);
		await page.mouse.click(target!.x, target!.y);
		await expect
			.poll(() => page.evaluate(() => window.__astriarchTest!.selectedPlanetId()))
			.toBe(unowned);
		expect(await destination(), 'map click selects, not picks a destination').toBeNull();
		// Back home for the steps below
		await expect
			.poll(async () => (homePoint = await clickablePlanetPoint(page, home!)) !== null, {
				message: 'home planet clickable after reopening',
				timeout: 20_000
			})
			.toBe(true);
		await page.mouse.click(homePoint!.x, homePoint!.y);
		await expect(page.locator('[data-testid="view-fleet-command"]')).toHaveAttribute(
			'data-selected-planet-id',
			String(home)
		);
		await expect(card).toHaveAttribute('aria-pressed', 'false');

		// A modified digit is left to the browser and doesn't change the selection
		await page.keyboard.press('1');
		await expect(card).toHaveAttribute('aria-pressed', 'true');
		await page.keyboard.press('Control+0');
		await expect(card).toHaveAttribute('aria-pressed', 'true');
		await page.keyboard.press('0');
		await expect(card).toHaveAttribute('aria-pressed', 'false');
		await expect(page.locator('[data-testid="select-ships-prompt"]')).toBeVisible();

		// --- Select All toggles to Deselect All -------------------------------------------
		await selectAll.click();
		await expect(card).toHaveAttribute('aria-pressed', 'true');
		await expect(selectAll).toContainText('Deselect All');
		await selectAll.click();
		await expect(card).toHaveAttribute('aria-pressed', 'false');
		await expect(selectAll).toContainText('Select All');

		// --- With a ship selected, a map click picks the destination ----------------------
		await page.keyboard.press('1');
		await expect
			.poll(async () => (target = await clickablePlanetPoint(page, unowned!)) !== null, {
				timeout: 20_000
			})
			.toBe(true);
		await page.mouse.click(target!.x, target!.y);
		await expect.poll(destination).toBe(unowned);
		expect(await page.evaluate(() => window.__astriarchTest!.selectedPlanetId())).toBe(home);
		await expect(page.locator('[data-testid="send-ships-btn"]')).toBeEnabled();

		// --- A destination survives deselecting, but not switching the source planet -------
		await page.keyboard.press('0');
		await expect(card).toHaveAttribute('aria-pressed', 'false');
		expect(await destination(), 'kept destination survives deselect').toBe(unowned);

		const grant = await grantPlanet(gameName);
		expect(grant.homePlanetId).toBe(home);
		const B = grant.grantedPlanetId;
		await page.evaluate(() => window.__astriarchTest!.requestStateSync());
		await page.evaluate(
			([b, ms]) => {
				const a = window.__astriarchTest!;
				return Promise.all([a.waitForOwnedPlanet(b, ms), a.waitForMobileShipCount(b, 1, ms)]).then(
					() => {}
				);
			},
			[B, 15_000] as const
		);

		// PlanetSelector "Next planet (N)" switches the source to B
		await selectPlanetInFleetCommand(page, B);
		expect(await destination(), 'destination dropped on source switch').toBeNull();
		await expect(page.locator('[data-testid="send-ships-btn"]')).toBeDisabled();
		await page.keyboard.press('1');
		await expect(card).toHaveAttribute('aria-pressed', 'true');
		await expect(page.getByText('Select a destination planet on the galaxy map')).toBeVisible();
		await expect(page.locator('[data-testid="send-ships-btn"]')).toBeDisabled();
		expect(await destination(), 'no stale destination from the old source').toBeNull();
	});
});
