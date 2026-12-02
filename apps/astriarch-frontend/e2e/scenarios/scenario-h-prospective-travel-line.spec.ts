/**
 * Scenario H — the dashed green "prospective" travel line ends at the clicked destination.
 *
 * Bug: in Fleet Command, after clicking a destination planet, the dashed green line from
 * the source planet sometimes pointed at a different planet (or vanished). The line is a
 * DrawnTravelLine whose animateIn()/animateOut() run Konva tweens (0.2-0.3s). A tween
 * kept running after the endpoints changed, so:
 *   - draw-in race: hovering planet A starts a tween toward A; moving to B and clicking it
 *     within that time set B's endpoints, but the tween kept writing A's points and ended
 *     on A. The confirmed-destination update was then a no-op (the cached endpoints were
 *     already B), so the line stayed on A.
 *   - fade-out race: hovering the source planet starts a fade-out tween; clicking B before
 *     it finished re-targeted the line, but the tween's onFinish then hid it.
 *
 * Each case waits SETTLE_MS (longer than any travel-line tween) after the click and then
 * checks the final line: visible, opaque, from the source planet to the clicked planet.
 */

import { test, expect, type Page } from '@playwright/test';
import { openLobby, waitForConnected, createGame } from '../helpers/lobby';
import { setOpponentSlot, startGame, OpponentType } from '../helpers/gameOptions';
import { waitForGameView, openFleetCommandView } from '../helpers/inGame';
import { cleanupTestData, testGameName } from '../helpers/cleanup';
import { setGalaxySeed } from '../helpers/testBackend';
import { PAGE_HELPERS_SCRIPT } from '../perf/perfScenario';
import {
	GAME,
	selectById,
	setCheckbox,
	planetPosition,
	canvasIsTopmostAt
} from '../helpers/fleetScenario';

const SEED = 20261125;
/** Longer than every DrawnTravelLine tween (at most 0.3s). */
const SETTLE_MS = 1_000;

interface Point {
	x: number;
	y: number;
}

interface LineState {
	visible: boolean;
	opacity: number;
	points: number[];
}

function readLine(page: Page): Promise<LineState | null> {
	return page.evaluate(() => {
		const stage = (window as unknown as { Konva: typeof import('konva').default }).Konva.stages[0];
		const group = stage?.findOne('.prospective-travel-line');
		const line = group && (group as import('konva').default.Group).findOne('Line');
		if (!group || !line) return null;
		return {
			visible: group.visible(),
			opacity: line.opacity(),
			points: (line as import('konva').default.Line).points().slice()
		};
	});
}

/** The planet's hex midpoint in layer coordinates (what the travel line's points use). */
function planetMidpoint(page: Page, planetId: number): Promise<Point | null> {
	return page.evaluate((id) => {
		const node = planetNodes().find((n) => n.getAttr('planetId') === id);
		return node ? { x: node.x(), y: node.y() } : null;
	}, planetId);
}

/** Waits until planet `planetId` stops moving on screen (the selection pan is ~800ms). */
async function stablePosition(page: Page, planetId: number): Promise<Point> {
	let pos = await planetPosition(page, planetId);
	for (let stable = 0, i = 0; stable < 2 && i < 25; i++) {
		await page.waitForTimeout(200);
		const next = await planetPosition(page, planetId);
		stable = next && pos && next.x === pos.x && next.y === pos.y ? stable + 1 : 0;
		pos = next;
	}
	if (!pos) throw new Error(`planet ${planetId} is not on the canvas`);
	return pos;
}

async function expectLineTo(page: Page, sourceId: number, destId: number, label: string) {
	await page.waitForTimeout(SETTLE_MS);
	const [line, from, to] = await Promise.all([
		readLine(page),
		planetMidpoint(page, sourceId),
		planetMidpoint(page, destId)
	]);
	const dest = await page.evaluate(() => window.__astriarchTest!.fleetCommandDestinationPlanetId());
	expect(dest, `${label}: Fleet Command destination`).toBe(destId);
	expect(line, `${label}: prospective travel line exists`).not.toBeNull();
	expect(line!.visible, `${label}: prospective travel line is visible`).toBe(true);
	expect(line!.opacity, `${label}: prospective travel line is opaque`).toBeGreaterThan(0.5);
	expect(
		line!.points.map((n) => Math.round(n)),
		`${label}: line runs from source planet ${sourceId} to destination planet ${destId}`
	).toEqual([from!.x, from!.y, to!.x, to!.y].map((n) => Math.round(n)));
}

test.describe('Scenario H — prospective travel line follows the clicked destination', () => {
	test.use({ viewport: { width: 1600, height: 1000 } });

	test.beforeAll(async () => {
		await cleanupTestData();
		await setGalaxySeed(SEED);
	});

	test.afterAll(async () => {
		await setGalaxySeed(null);
		await cleanupTestData();
	});

	test('line ends at the clicked planet after fast hover-then-click', async ({ page, context }) => {
		test.setTimeout(120_000);
		await context.addInitScript('window.__ASTRIARCH_TEST__ = true;\n' + PAGE_HELPERS_SCRIPT);

		await openLobby(page);
		await waitForConnected(page);
		await createGame(page, 'Navigator');
		await page.locator('[data-testid="game-name-input"]').fill(testGameName('scenH_travelLine'));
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

		// Fleet Command on the home planet auto-selects its Scout and starts destination selection.
		await openFleetCommandView(page);
		const source = await page.evaluate(() => window.__astriarchTest!.selectedPlanetId());
		expect(source, 'home planet selected').not.toBeNull();
		await expect(page.locator('[data-testid="ship-card"]').first()).toBeVisible();
		await expect(page.getByText('Change Destination')).toHaveCount(0);

		const box = (await page.locator('canvas').first().boundingBox())!;
		const sourcePos = await stablePosition(page, source!);
		const ids = await page.evaluate(() =>
			planetNodes().map((n) => n.getAttr('planetId') as number)
		);
		// Two other planets that are on screen and not under an overlay (the start-of-game
		// toasts cover part of the canvas until they time out).
		const findTargets = async () => {
			const found: { id: number; x: number; y: number }[] = [];
			for (const id of ids) {
				if (id === source || found.length === 2) continue;
				const p = await planetPosition(page, id);
				if (!p || p.x < 0 || p.y < 0 || p.x > box.width || p.y > box.height) continue;
				if (!(await canvasIsTopmostAt(page, box.x + p.x, box.y + p.y))) continue;
				found.push({ id, x: box.x + p.x, y: box.y + p.y });
			}
			return found;
		};
		let targets: { id: number; x: number; y: number }[] = [];
		await expect
			.poll(async () => (targets = await findTargets()).length, {
				message: 'two clickable destination planets',
				timeout: 20_000
			})
			.toBe(2);
		const [a, b] = targets;

		// Case 1 (draw-in race): first hover of A starts the line's draw-in tween toward A;
		// click B before that tween finishes.
		await page.mouse.move(a.x, a.y);
		await page.mouse.click(b.x, b.y);
		await expectLineTo(page, source!, b.id, 'hover A then click B');

		// Case 2 (fade-out race): reselect, show the line at A, hover the source planet (the
		// line starts fading out), then click B before the fade finishes.
		await page.getByText('Change Destination').click();
		await page.mouse.move(a.x, a.y);
		await page.waitForTimeout(SETTLE_MS);
		await page.mouse.move(box.x + sourcePos.x, box.y + sourcePos.y);
		await page.mouse.click(b.x, b.y);
		await expectLineTo(page, source!, b.id, 'hover source then click B');
	});
});
