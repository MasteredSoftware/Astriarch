/**
 * Scenario T — touch input on the galaxy map (docs/plan_mobile_responsive.md, Phase 5).
 *
 * On a touch phone profile (Chromium with touch emulation; touches sent through CDP, so
 * they arrive as real touch pointer events):
 *  - a tap on a planet selects it;
 *  - a one-finger pan or a mouse drag that starts on a planet moves the map and selects nothing;
 *  - a two-finger pinch zooms the map about the fingers, and selects nothing;
 *  - page pinch-zoom is off in a game (touch-action on <html>).
 *
 *
 * And a turn played by touch only on a portrait phone: switch to Fleets from the bottom nav,
 * tap a ship, tap a destination on the map, tap Send Ships.
 *
 * Emulation can't say how the gestures feel; that still needs a real device.
 */
import {
	test,
	expect,
	devices,
	type BrowserContext,
	type CDPSession,
	type Page
} from '@playwright/test';
import { openLobby, waitForConnected, createGame } from '../helpers/lobby';
import { setOpponentSlot, startGame, OpponentType } from '../helpers/gameOptions';
import { waitForGameView } from '../helpers/inGame';
import { cleanupTestData, testGameName } from '../helpers/cleanup';
import { setGalaxySeed } from '../helpers/testBackend';
import { PAGE_HELPERS_SCRIPT } from '../perf/perfScenario';
import {
	GAME,
	selectById,
	setCheckbox,
	waitForStablePlanetPosition,
	canvasIsTopmostAt
} from '../helpers/fleetScenario';

const SEED = 20261125;

/** Hosts a game against an easy computer and waits for the game view (setup by mouse). */
async function startTouchGame(
	page: Page,
	context: BrowserContext,
	opts: { quickStart: boolean }
): Promise<void> {
	await context.addInitScript('window.__ASTRIARCH_TEST__ = true;\n' + PAGE_HELPERS_SCRIPT);
	await page.goto('/');
	await openLobby(page);
	await waitForConnected(page);
	await createGame(page, 'Thumbs');
	await page.locator('[data-testid="game-name-input"]').fill(testGameName('scenarioT'));
	await page.locator('[data-testid="game-name-input"]').blur();
	await selectById(page, 'galaxySize', GAME.galaxySize);
	await selectById(page, 'systemsToGenerate', GAME.systemsToGenerate);
	await selectById(page, 'planetsPerSystem', GAME.planetsPerSystem);
	await setCheckbox(page, 'distributePlanets', GAME.distributePlanetsEvenly);
	await setCheckbox(page, 'quickStart', opts.quickStart); // quick start: home has a Scout
	await setOpponentSlot(page, 1, OpponentType.EASY_COMPUTER);
	await startGame(page);
	await waitForGameView(page);
	await page.waitForFunction(() => !!window.__astriarchTest, undefined, { timeout: 15_000 });
}

// defaultBrowserType can't be set inside a describe: the profile's viewport, touch and
// isMobile are what matter, and this suite runs in Chromium.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType, ...PHONE } = devices['Pixel 7 landscape'];
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType: _portraitBrowser, ...PHONE_PORTRAIT } = devices['Pixel 7'];

/**
 * Pans, pinches and the page pinch are sent through the Chrome DevTools Protocol (real touch
 * points); Playwright has no multi-touch for WebKit, so those tests run in Chromium only. Taps,
 * mouse drags and the touch-action values run in both (the webkit project, R10).
 */
const CDP_ONLY = 'multi-touch is sent through the Chrome DevTools Protocol (Chromium only)';

type P = { x: number; y: number };
type TouchType = 'touchStart' | 'touchMove' | 'touchEnd';

/** The galaxy stage's zoom. Konva is on window in the dev build. */
function stageScale(page: Page) {
	return page.evaluate(() => {
		const konva = (window as unknown as { Konva: { stages: { scaleX(): number }[] } }).Konva;
		return konva.stages[0]!.scaleX();
	});
}

/** The galaxy stage's size, which changes once a resize has reached the map. */
function stageSize(page: Page) {
	return page.evaluate(() => {
		const konva = (
			window as unknown as { Konva: { stages: { width(): number; height(): number }[] } }
		).Konva;
		const stage = konva.stages[0]!;
		return `${stage.width()}x${stage.height()}`;
	});
}

/** Resizes the window and waits for the map and the layout store to catch up. */
async function resizeAndSettle(page: Page, size: { width: number; height: number }) {
	const before = await stageSize(page);
	await page.setViewportSize(size);
	await expect.poll(() => stageSize(page), 'the resize reached the map').not.toBe(before);
	// Past the layout store's resize settling time
	await page.waitForTimeout(400);
}

/** Whether the galaxy stage pans (Konva's draggable). */
function stageDraggable(page: Page) {
	return page.evaluate(() => {
		const konva = (window as unknown as { Konva: { stages: { draggable(): boolean }[] } }).Konva;
		return konva.stages[0]!.draggable();
	});
}

/**
 * Two fingers go down on the map and neither release arrives (a lost pointerup, as when the
 * browser takes the gesture over), so the pinch that started turned panning off.
 */
async function pinchWithLostRelease(page: Page, centre: P) {
	await page.locator('[aria-label^="Galaxy map"]').evaluate((el, c) => {
		for (const [pointerId, dx, isPrimary] of [
			[901, -30, true],
			[902, 30, false]
		] as const) {
			el.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId,
					pointerType: 'touch',
					isPrimary,
					clientX: c.x + dx,
					clientY: c.y,
					bubbles: true
				})
			);
		}
	}, centre);
	expect(await stageDraggable(page), 'the pinch turned panning off').toBe(false);
}

/** What the layout rules decided, as +layout.svelte puts it on <html>, plus the store's width. */
function layoutState(page: Page) {
	return page.evaluate(() => {
		const root = document.documentElement;
		return {
			layout: root.getAttribute('data-layout'),
			compact: root.hasAttribute('data-compact'),
			sidebarWidth: root.style.getPropertyValue('--sidebar-width'),
			headerHeight: root.style.getPropertyValue('--header-height')
		};
	});
}

function selectedPlanet(page: Page) {
	return page.evaluate(() => window.__astriarchTest!.selectedPlanetId());
}

/** Page point of every planet that is on the canvas and not under an overlay, by id. */
async function tappablePlanets(page: Page): Promise<Map<number, P>> {
	const box = (await page.locator('canvas').first().boundingBox())!;
	const ids = await page.evaluate(() => planetNodes().map((n) => n.getAttr('planetId') as number));
	const out = new Map<number, P>();
	for (const id of ids) {
		const p = await waitForStablePlanetPosition(page, id);
		if (!p || p.x < 8 || p.y < 8 || p.x > box.width - 8 || p.y > box.height - 8) continue;
		const point = { x: box.x + p.x, y: box.y + p.y };
		if (await canvasIsTopmostAt(page, point.x, point.y)) out.set(id, point);
	}
	return out;
}

async function touch(cdp: CDPSession, type: TouchType, points: P[]) {
	await cdp.send('Input.dispatchTouchEvent', {
		type,
		touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: i + 1 }))
	});
}

/** One finger from `from` to `to` in `steps` moves. */
async function swipe(cdp: CDPSession, from: P, to: P, steps = 10) {
	await touch(cdp, 'touchStart', [from]);
	for (let i = 1; i <= steps; i++) {
		const t = i / steps;
		await touch(cdp, 'touchMove', [
			{ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t }
		]);
	}
	await touch(cdp, 'touchEnd', []);
}

/** Two fingers about `centre`, from `fromGap` apart to `toGap` apart (horizontal). */
async function pinch(cdp: CDPSession, centre: P, fromGap: number, toGap: number, steps = 10) {
	const at = (gap: number): P[] => [
		{ x: centre.x - gap / 2, y: centre.y },
		{ x: centre.x + gap / 2, y: centre.y }
	];
	await touch(cdp, 'touchStart', at(fromGap));
	for (let i = 1; i <= steps; i++) {
		await touch(cdp, 'touchMove', at(fromGap + ((toGap - fromGap) * i) / steps));
	}
	await touch(cdp, 'touchEnd', []);
}

test.describe('Scenario T — touch input on the galaxy map', () => {
	test.use(PHONE);

	test.beforeAll(async () => {
		await cleanupTestData();
		await setGalaxySeed(SEED);
	});

	test.afterAll(async () => {
		await setGalaxySeed(null);
		await cleanupTestData();
	});

	test('touch-action values, and a tap selects a planet', async ({ page, context }) => {
		await startTouchGame(page, context, { quickStart: false });

		// In a game the page pinch-zooms but doesn't double-tap zoom; the map handles its own touches
		expect(await page.evaluate(() => getComputedStyle(document.documentElement).touchAction)).toBe(
			'manipulation'
		);
		expect(
			await page.locator('.galaxy-canvas').evaluate((el) => getComputedStyle(el).touchAction)
		).toBe('none');

		const home = await selectedPlanet(page);
		expect(home, 'home planet selected').not.toBeNull();
		const planets = await tappablePlanets(page);
		const [targetId, target] = [...planets].find(([id]) => id !== home) ?? [];
		expect(targetId, `another planet on screen (tappable: ${[...planets.keys()]})`).toBeDefined();
		await page.touchscreen.tap(target!.x, target!.y);
		await expect.poll(() => selectedPlanet(page)).toBe(targetId);
	});

	test('pan and pinch move the map without selecting', async ({ page, context, browserName }) => {
		test.skip(browserName !== 'chromium', CDP_ONLY);
		await startTouchGame(page, context, { quickStart: false });
		const cdp = await context.newCDPSession(page);
		const home = await selectedPlanet(page);
		expect(home, 'home planet selected').not.toBeNull();

		// --- Tap another planet first, so a stray selection would show ----------------------
		const planets = await tappablePlanets(page);
		const [targetId, target] = [...planets].find(([id]) => id !== home) ?? [];
		expect(targetId, `another planet on screen (tappable: ${[...planets.keys()]})`).toBeDefined();
		await page.touchscreen.tap(target!.x, target!.y);
		await expect.poll(() => selectedPlanet(page)).toBe(targetId);

		// --- Pan from a planet: the map moves, the selection stays ----------------------
		const others = await tappablePlanets(page);
		const homePoint = others.get(home!);
		expect(homePoint, 'home planet on screen').toBeDefined();
		const box = (await page.locator('canvas').first().boundingBox())!;
		// The map follows the finger, so what is under it on release is what it pressed on:
		// press on the home planet and drag away.
		const to = {
			x: Math.min(Math.max(homePoint!.x - 60, box.x + 10), box.x + box.width - 10),
			y: homePoint!.y
		};
		const before = await waitForStablePlanetPosition(page, home!);
		await swipe(cdp, homePoint!, to);
		const after = await waitForStablePlanetPosition(page, home!);
		expect(Math.abs(after!.x - before!.x), 'the map moved with the finger').toBeGreaterThan(20);
		expect(await selectedPlanet(page), 'a pan selects nothing').toBe(targetId);

		// --- A mouse drag from a planet: also a pan, not a click ----------------------
		// (Browsers already drop the click after a moved touch; a mouse drag still fired one.)
		const homeNow = (await tappablePlanets(page)).get(home!);
		expect(homeNow, 'home planet on screen').toBeDefined();
		const dragTo = {
			x: Math.min(Math.max(homeNow!.x + 60, box.x + 10), box.x + box.width - 10),
			y: homeNow!.y
		};
		await page.mouse.move(homeNow!.x, homeNow!.y);
		await page.mouse.down();
		await page.mouse.move(dragTo.x, dragTo.y, { steps: 10 });
		await page.mouse.up();
		expect(await selectedPlanet(page), 'a mouse drag selects nothing').toBe(targetId);

		// --- Pinch: zooms about the fingers, selects nothing ------------------------------------
		const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		const scaleBefore = await stageScale(page);
		await pinch(cdp, centre, 60, 180);
		const scaleAfter = await stageScale(page);
		expect(scaleAfter / scaleBefore, 'spreading the fingers 3x zooms in').toBeGreaterThan(1.5);
		expect(await selectedPlanet(page), 'a pinch selects nothing').toBe(targetId);

		await pinch(cdp, centre, 180, 60);
		expect(await stageScale(page), 'pinching back zooms out').toBeLessThan(scaleAfter);
	});
	test('after a pinch whose release is lost, a one-finger swipe pans', async ({
		page,
		context,
		browserName
	}) => {
		test.skip(browserName !== 'chromium', CDP_ONLY);
		await startTouchGame(page, context, { quickStart: false });
		const cdp = await context.newCDPSession(page);
		const home = (await selectedPlanet(page))!;
		const box = (await page.locator('canvas').first().boundingBox())!;
		const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

		await pinchWithLostRelease(page, centre);
		const before = await waitForStablePlanetPosition(page, home);
		await swipe(cdp, centre, { x: centre.x - 80, y: centre.y });
		const after = await waitForStablePlanetPosition(page, home);
		expect(Math.abs(after!.x - before!.x), 'a one-finger swipe pans').toBeGreaterThan(20);
	});

	test('after a pinch whose release is lost, a mouse drag pans', async ({ page, context }) => {
		await startTouchGame(page, context, { quickStart: false });
		const home = (await selectedPlanet(page))!;
		const box = (await page.locator('canvas').first().boundingBox())!;
		const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

		await pinchWithLostRelease(page, centre);
		const before = await waitForStablePlanetPosition(page, home);
		await page.mouse.move(centre.x, centre.y);
		await page.mouse.down();
		await page.mouse.move(centre.x + 80, centre.y, { steps: 10 });
		await page.mouse.up();
		const after = await waitForStablePlanetPosition(page, home);
		expect(Math.abs(after!.x - before!.x), 'a mouse drag pans').toBeGreaterThan(20);
	});
	test('pinch-zoom on a panel magnifies the page without changing the layout', async ({
		page,
		context,
		browserName
	}) => {
		test.skip(browserName !== 'chromium', CDP_ONLY);
		await startTouchGame(page, context, { quickStart: false });
		const cdp = await context.newCDPSession(page);
		const before = await layoutState(page);
		expect(before.compact, 'phone landscape is compact').toBe(true);

		// Two fingers spread over the view panel (not the map, which handles its own pinch).
		// Raw touch points, not Input.synthesizePinchGesture: that never zooms in Chromium on
		// Linux (CI), in headless or headed mode; touch points zoom the page on macOS and Linux.
		const panel = (await page.getByTestId('planet-header').boundingBox())!;
		await pinch(cdp, { x: panel.x + panel.width / 2, y: panel.y + 120 }, 40, 240, 30);
		await expect
			.poll(() => page.evaluate(() => window.visualViewport!.scale), {
				message: 'the page zooms'
			})
			.toBeGreaterThan(1.5);

		// Past the store's resize settling time: the layout is still the one for this screen
		await page.waitForTimeout(400);
		expect(await layoutState(page), 'zooming only magnifies').toEqual(before);
	});
});

test.describe('Scenario T — a turn played by touch only (portrait phone)', () => {
	test.use(PHONE_PORTRAIT);

	test.beforeAll(async () => {
		await cleanupTestData();
		await setGalaxySeed(SEED);
	});

	test.afterAll(async () => {
		await setGalaxySeed(null);
		await cleanupTestData();
	});

	test('bottom nav, ship card, map destination and Send Ships, all by tap', async ({
		page,
		context
	}) => {
		await startTouchGame(page, context, { quickStart: true });
		const home = await selectedPlanet(page);
		expect(home, 'home planet selected').not.toBeNull();

		// The bottom nav switches to Fleets
		await page.getByRole('button', { name: 'Fleets', exact: true }).first().tap();
		const card = page.locator('[data-testid="ship-card"]').first();
		await expect(card).toBeVisible();

		// Tap a ship to select it
		await card.tap();
		await expect(card).toHaveAttribute('aria-pressed', 'true');

		// Tap another planet on the map as the destination
		const planets = await tappablePlanets(page);
		const [destinationId, destination] = [...planets].find(([id]) => id !== home) ?? [];
		expect(
			destinationId,
			`a destination planet on screen (tappable: ${[...planets.keys()]})`
		).toBeDefined();
		await page.touchscreen.tap(destination!.x, destination!.y);
		await expect
			.poll(() => page.evaluate(() => window.__astriarchTest!.fleetCommandDestinationPlanetId()))
			.toBe(destinationId);

		// Send Ships: the fleet leaves for that planet
		const send = page.locator('[data-testid="send-ships-btn"]');
		await expect(send).toBeEnabled();
		await send.tap();
		await page.evaluate(() => window.__astriarchTest!.waitForFleetsInTransitCount(1, 10_000));
		const fleets = await page.evaluate(() => window.__astriarchTest!.fleetsInTransit());
		expect(fleets.map((f) => f.destinationPlanetId)).toEqual([destinationId]);
	});

	test('opens zoomed in on the home quadrant, and research tiles do not overlap', async ({
		page,
		context
	}) => {
		await startTouchGame(page, context, { quickStart: false });
		const home = (await selectedPlanet(page))!;

		// The home planet is in view and stays there: selecting it at the start doesn't pan
		expect(await stageScale(page), 'planets are a readable size').toBeGreaterThanOrEqual(0.75);
		const planets = await tappablePlanets(page);
		expect([...planets.keys()], 'home planet clear of the overlays').toContain(home);
		expect(planets.size, 'its neighbours are in view too').toBeGreaterThanOrEqual(3);

		await page.getByRole('button', { name: 'Research', exact: true }).first().tap();
		const tiles = page.locator('.toggle-button.variant-icon');
		await expect(tiles).toHaveCount(13);
		await tiles.last().scrollIntoViewIfNeeded();
		await page.screenshot({ path: test.info().outputPath('research.png') });
		const boxes = await tiles.evaluateAll((els) =>
			els.map((el) => {
				const { left, right, top, bottom } = el.getBoundingClientRect();
				return { name: el.getAttribute('aria-label'), left, right, top, bottom };
			})
		);
		const overlaps = boxes.flatMap((a, i) =>
			boxes
				.slice(i + 1)
				.filter((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
				.map((b) => `${a.name} / ${b.name}`)
		);
		expect(overlaps).toEqual([]);
	});

	test('the opening view refits on resize', async ({ page, context }) => {
		await startTouchGame(page, context, { quickStart: false });
		const opening = await stageScale(page);
		const size = page.viewportSize()!;

		await page.setViewportSize({ width: 360, height: 740 });
		await expect.poll(() => stageScale(page), 'a smaller screen zooms out').toBeLessThan(opening);
		await page.setViewportSize(size);
		await expect.poll(() => stageScale(page), 'and back again').toBeCloseTo(opening);

		// Widening past 1024px changes only the compact flag, after the stage has its new size
		await resizeAndSettle(page, { width: 1000, height: 1200 });
		await resizeAndSettle(page, { width: 1100, height: 1200 });
		const full = await stageScale(page);
		await resizeAndSettle(page, { width: 1100, height: 1160 });
		await resizeAndSettle(page, { width: 1100, height: 1200 });
		expect(await stageScale(page), 'refitted with the full layout insets').toBeCloseTo(full);
	});

	for (const move of ['a mouse drag', 'a pinch'] as const) {
		test(`after ${move}, a resize keeps the player's zoom`, async ({ page, context }) => {
			await startTouchGame(page, context, { quickStart: false });
			const box = (await page.locator('canvas').first().boundingBox())!;
			const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
			if (move === 'a pinch') {
				await pinchWithLostRelease(page, centre);
			} else {
				await page.mouse.move(centre.x, centre.y);
				await page.mouse.down();
				await page.mouse.move(centre.x + 80, centre.y, { steps: 10 });
				await page.mouse.up();
			}
			const scale = await stageScale(page);

			await resizeAndSettle(page, { width: 360, height: 740 });
			expect(await stageScale(page), 'the zoom stays as the player left it').toBe(scale);
		});
	}
});
