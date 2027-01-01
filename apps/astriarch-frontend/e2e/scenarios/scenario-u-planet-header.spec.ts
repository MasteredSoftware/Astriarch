/**
 * Scenario U — the Planets view header (docs/plan_mobile_responsive.md, R1).
 *
 * One row of pictures and counts at every size: the planet image for its type, the planet
 * selector (two planets owned), population, and one Improvements button whose popover lists
 * each built improvement with Demolish. On desktop (full header) and in phone landscape
 * (compact, the layout this was made for); on iPad landscape (neither: no type text, not compact)
 * only the one-row and position checks run:
 *  - the header names each improvement and its count (aria-label), and the type (image alt);
 *  - in compact it stays one row (no taller than a 44px tap target plus padding);
 *  - on desktop and iPad landscape it also stays one row, with Improvements at the right edge on
 *    every planet, and the N button clear of the population count;
 *  - Demolish in the popover queues a demolish item and closes the popover;
 *  - the planet's resources are under Worker Assignment ("On Planet"), not in the header.
 *
 * Setup: POST /api/test/set-build-state gives the home planet 3 Farms, 2 Mines, 1 Factory and 1 Colony,
 * and POST /api/test/grant-planet a second planet. Screenshots are attached for review.
 */
import { test, expect, devices, type BrowserContext, type Page } from '@playwright/test';
import { openLobby, waitForConnected, createGame, setGameName } from '../helpers/lobby';
import { setOpponentSlot, startGame, OpponentType } from '../helpers/gameOptions';
import { waitForGameView } from '../helpers/inGame';
import { cleanupTestData, testGameName } from '../helpers/cleanup';
import { grantPlanet, setBuildState } from '../helpers/testBackend';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType, ...PHONE_LANDSCAPE } = devices['iPhone 15 landscape'];
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType: _tabletBrowser, ...IPAD_LANDSCAPE } = devices['iPad Mini landscape'];

async function startWithImprovements(page: Page, context: BrowserContext, label: string) {
	const gameName = testGameName(`scenU_${label}`);
	await context.addInitScript('window.__ASTRIARCH_TEST__ = true;');
	await openLobby(page);
	await waitForConnected(page);
	await createGame(page, 'Header');
	await setGameName(page, gameName);
	await setOpponentSlot(page, 1, OpponentType.EASY_COMPUTER);
	await startGame(page);
	await waitForGameView(page);
	await page.waitForFunction(() => !!window.__astriarchTest, undefined, { timeout: 15_000 });

	const { homePlanetId } = await setBuildState(gameName);
	await setBuildState(gameName, {
		planets: [{ planetId: homePlanetId, farms: 3, mines: 2, factories: 1, colonies: 1 }]
	});
	const { grantedPlanetId } = await grantPlanet(gameName);
	await page.evaluate(() => window.__astriarchTest!.requestStateSync());
	await page.evaluate(
		([id]) => window.__astriarchTest!.waitForOwnedPlanet(id, 10_000),
		[grantedPlanetId]
	);
	await expect
		.poll(() => page.evaluate(() => window.__astriarchTest!.selectedPlanetId()))
		.toBe(homePlanetId);
	return { homePlanetId };
}

/** Saved under the test's output folder as well, for review after a passing run. */
async function attachScreenshot(page: Page, name: string) {
	const path = test.info().outputPath(`${name}.png`);
	await page.screenshot({ path });
	await test.info().attach(name, { path, contentType: 'image/png' });
}

/**
 * Outside compact: one row, Improvements at its right edge, for a planet with four kinds and one
 * with none. `tablet` is the layout without the type text, with a 44px touch target in the row.
 */
async function checkImprovementsPosition(page: Page, layout: 'desktop' | 'tablet') {
	const header = page.getByTestId('planet-header');
	const improvements = header.getByTestId('planet-header-improvements');
	const maxHeight = layout === 'desktop' ? 40 : 44;
	const measure = () =>
		header.evaluate((el) => {
			const row = el.getBoundingClientRect();
			const rect = (selector: string) => el.querySelector(selector)!.getBoundingClientRect();
			const button = rect('[data-testid="planet-header-improvements"]');
			const population = rect('[data-testid="planet-header-population"]');
			const next = rect('[title="Next planet (N)"]');
			const type = el.querySelector('.truncate');
			return {
				height: row.height,
				overflow: el.scrollWidth - el.clientWidth,
				gapRight: row.right - button.right,
				nextGap: population.left - next.right,
				freeSpace: button.left - population.right,
				typeCut: type ? type.scrollWidth - type.clientWidth : null
			};
		});
	const oneRow = (m: Awaited<ReturnType<typeof measure>>) => {
		const numbers = `(N to population ${m.nextGap}px, population to Improvements ${m.freeSpace}px)`;
		expect(m.height, `header is one row ${numbers}`).toBeLessThanOrEqual(maxHeight);
		expect(m.overflow, `nothing sticks out of the header ${numbers}`).toBeLessThanOrEqual(0);
		expect(Math.abs(m.gapRight), `Improvements is at the right edge ${numbers}`).toBeLessThan(1);
		expect(m.nextGap, `N is clear of the population count ${numbers}`).toBeGreaterThan(5);
		if (layout === 'desktop') {
			expect(m.typeCut, `the planet type is not cut off ${numbers}`).toBeLessThanOrEqual(0);
		}
	};
	oneRow(await measure());

	// The longest row fits as well: a two-digit population, and the longest type name (desktop) or a
	// three-character planet name (tablet, which has no type text)
	const swapText = (first: string, population: string) =>
		header.evaluate(
			(el, [l, f, p]) => {
				const textIn = (selector: string) => {
					const walker = document.createTreeWalker(
						el.querySelector(selector)!,
						NodeFilter.SHOW_TEXT
					);
					while (walker.nextNode()) {
						const node = walker.currentNode as Text;
						if (node.data.trim()) return node;
					}
					throw new Error(`No text in ${selector}`);
				};
				const nodes = [
					textIn(l === 'desktop' ? '.truncate' : '[aria-haspopup="listbox"]'),
					textIn('[data-testid="planet-header-population"] span:last-child')
				];
				const before = nodes.map((n) => n.data);
				nodes[0]!.data = f!;
				nodes[1]!.data = p!;
				return before;
			},
			[layout, first, population]
		);
	const [first, population] = await swapText(
		layout === 'desktop' ? 'Asteroid Belt' : 'M16',
		'10/18'
	);
	await attachScreenshot(page, `planet-header-${layout}-longest`);
	const longest = await measure();
	await swapText(first!, population!);
	oneRow(longest);

	await page.keyboard.press('n');
	await expect(improvements).toHaveText('No improvements');
	await attachScreenshot(page, `planet-header-${layout}-none`);
	oneRow(await measure());

	await page.keyboard.press('b');
	await expect(improvements).toHaveAttribute('aria-label', /^Improvements: Farm 3/);
}

async function checkHeader(page: Page, homePlanetId: number, opts: { compact: boolean }) {
	const header = page.getByTestId('planet-header');
	const improvements = header.getByTestId('planet-header-improvements');
	await expect(improvements).toHaveAttribute(
		'aria-label',
		'Improvements: Farm 3, Mine 2, Factory 1, Colony 1',
		{ timeout: 10_000 }
	);
	await expect(header.getByTestId('planet-header-type')).toHaveAttribute('alt', /planet$/);
	// Two planets owned: the name is the planet dropdown
	await expect(header.locator('[aria-haspopup="listbox"]')).toBeVisible();
	await expect(header.getByTestId('planet-header-population')).toHaveText(/\d+\/\d+/);

	if (opts.compact) {
		const box = (await header.boundingBox())!;
		const widths = await header.evaluate((el) =>
			[...el.children].map((c) => Math.round(c.getBoundingClientRect().width))
		);
		expect(
			box.height,
			`compact header should stay one row (item widths ${widths})`
		).toBeLessThanOrEqual(48);
	}

	if (!opts.compact) await checkImprovementsPosition(page, 'desktop');

	// Resources moved out of the header, under Worker Assignment
	await expect(header.getByText('Resources:')).toHaveCount(0);
	await expect(page.getByTestId('planet-resources')).toContainText('On Planet');

	await attachScreenshot(page, `planet-header-${opts.compact ? 'compact' : 'desktop'}`);

	// Demolish from the popover queues one demolish item and closes the popover
	await improvements.click();
	const popover = page.getByTestId('planet-header-improvements-popover');
	await expect(popover).toBeVisible();
	await attachScreenshot(page, `planet-header-popover-${opts.compact ? 'compact' : 'desktop'}`);
	const demolishFarm = popover.getByRole('button', { name: 'Demolish Farm' });
	if (opts.compact) {
		const box = (await demolishFarm.boundingBox())!;
		expect(box.height).toBeGreaterThanOrEqual(44);
	}
	await demolishFarm.click();
	await expect(popover).toBeHidden();
	await page.evaluate(
		([id]) => window.__astriarchTest!.waitForBuildQueueLength(id, 1, 10_000),
		[homePlanetId]
	);
	await expect(page.getByText('Demolish Farm', { exact: true })).toBeVisible();
}

test.describe('Scenario U — planet header', () => {
	test.describe.configure({ timeout: 90_000 });

	test.beforeAll(async () => {
		await cleanupTestData();
	});

	test.afterAll(async () => {
		await cleanupTestData();
	});

	test('desktop: one row, Improvements at the right edge, Demolish from the popover', async ({
		page,
		context
	}) => {
		const { homePlanetId } = await startWithImprovements(page, context, 'desktop');
		await checkHeader(page, homePlanetId, { compact: false });
	});

	test('iPad landscape: one row, Improvements at the right edge', async ({ browser }) => {
		const context = await browser.newContext(IPAD_LANDSCAPE);
		const page = await context.newPage();
		try {
			await startWithImprovements(page, context, 'tablet');
			await expect(page.getByTestId('planet-header-improvements')).toHaveAttribute(
				'aria-label',
				'Improvements: Farm 3, Mine 2, Factory 1, Colony 1',
				{ timeout: 10_000 }
			);
			await checkImprovementsPosition(page, 'tablet');
		} finally {
			await context.close();
		}
	});

	test('phone landscape: one compact row, Demolish from the popover', async ({ browser }) => {
		const context = await browser.newContext(PHONE_LANDSCAPE);
		const page = await context.newPage();
		try {
			const { homePlanetId } = await startWithImprovements(page, context, 'phone');
			await checkHeader(page, homePlanetId, { compact: true });
		} finally {
			await context.close();
		}
	});
});
