/**
 * Desktop visual baselines — Phase 1 of docs/plan_mobile_responsive.md.
 *
 * Walks every main screen at desktop sizes and compares it with a committed
 * screenshot, so mobile/tablet layout work cannot silently change the desktop UI.
 * Runs only in the `visual-desktop*` projects (`pnpm test:visual`).
 *
 * Determinism:
 *  - the galaxy is pinned with POST /api/test/galaxy-seed
 *  - Math.random is replaced by a seeded PRNG before the app loads (background stars)
 *  - fixed game/player names; the slowest game speed (90s cycles), and every in-game
 *    screenshot is taken before the first cycle completes, so the AI has not moved yet
 *  - animations disabled and live text (stardate, running indicator) masked
 *
 * Update after a deliberate visual change:
 *   pnpm --filter astriarch-frontend test:visual --update-snapshots
 */

import { test, expect, type Page, type Locator } from '@playwright/test';
import { openLobby, waitForConnected, createGame, setGameName } from '../helpers/lobby';
import { setOpponentSlot, startGame, OpponentType } from '../helpers/gameOptions';
import { waitForGameView } from '../helpers/inGame';
import { cleanupTestData } from '../helpers/cleanup';
import { setGalaxySeed } from '../helpers/testBackend';
import { selectById, setCheckbox } from '../helpers/fleetScenario';

const GALAXY_SEED = 20261125;
const GAME_NAME = '__e2e__snapshot';
const PLAYER_NAME = 'Snapshot Player';

const GAME_OPTIONS = {
	gameSpeed: '1', // Slowest: 90s per cycle, room to take every in-game screenshot in cycle 0
	galaxySize: '2',
	systemsToGenerate: '2',
	planetsPerSystem: '4',
	distributePlanetsEvenly: true,
	quickStart: false
} as const;

const MAIN_TABS = ['Planets', 'Fleets', 'Research', 'Trading', 'Activity'] as const;

/** mulberry32, installed before any app script runs. */
const SEEDED_RANDOM_SCRIPT = `(() => {
	let s = 0x5eed;
	Math.random = () => {
		s = (s + 0x6d2b79f5) | 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
})();`;

/** Fixed leaderboard, so the home screen does not depend on what other runs saved. */
function highScore(playerName: string, playerPoints: number, playerWon: boolean) {
	return {
		playerName,
		playerId: `id-${playerName}`,
		playerPoints,
		playerWon,
		createdAt: '2026-01-01T00:00:00.000Z'
	};
}
const HIGH_SCORES = {
	allTime: [
		highScore('Andromeda', 98_765, true),
		highScore('Betelgeuse', 54_321, true),
		highScore('Cassiopeia', 12_345, false)
	],
	recent: [highScore('Draco', 4_321, false), highScore('Eridanus', 1_234, true)]
};

/** Elements whose content changes with wall-clock or game time. */
function liveMasks(page: Page): Locator[] {
	return [
		page.getByText(/^Stardate /),
		page.getByText(/RUNNING|PAUSED/),
		// Wall-clock times: event log ("21:33") and Activity ("9:33:12 PM on 12/27/2026")
		page.getByText(/^\d{2}:\d{2}$/),
		page.getByText(/\d{1,2}:\d{2}:\d{2}.* on /),
		// Accruing resource amounts ("4.4", "+2.0", "1.2k"): the server's 10s game clock can
		// push a newer state even while the browser clock is paused. Integers (population,
		// fleet counts) stay unmasked.
		page.getByText(/^[+-]?\d+\.\d+[kmb]?$/i)
	];
}

/** Fake time stepped once the game view is up, before the first in-game screenshot. */
const SETTLE_MS = 3_000;

/** With the clock paused, run timers and animation frames queued by an interaction. */
async function settle(page: Page): Promise<void> {
	await page.clock.runFor(500);
}

async function snap(page: Page, name: string): Promise<void> {
	await expect.soft(page).toHaveScreenshot(`${name}.png`, {
		mask: liveMasks(page),
		animations: 'disabled',
		caret: 'hide'
	});
}

test.beforeAll(async () => {
	await setGalaxySeed(GALAXY_SEED);
});

test.afterAll(async () => {
	await setGalaxySeed(null);
	await cleanupTestData();
});

test.beforeEach(async ({ context }) => {
	await cleanupTestData();
	await context.addInitScript(SEEDED_RANDOM_SCRIPT);
	await context.addInitScript('window.__ASTRIARCH_TEST__ = true;');
	await context.route('**/api/highscores**', (route) => route.fulfill({ json: HIGH_SCORES }));
});

test('desktop screens match baselines', async ({ page }) => {
	// The 90s first cycle bounds the in-game part; allow for slow startup on top.
	test.setTimeout(180_000);
	// Fake timers: time flows normally until the game view is up, then it is paused so the
	// client stops advancing the game (resources, stardate) between screenshots.
	await page.clock.install();

	// Home
	await page.goto('/');
	await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
	await page.locator('[data-testid="show-lobby-btn"]').waitFor();
	await page.getByText('All Time Top Rulers').waitFor();
	await snap(page, 'home');

	// Lobby
	await openLobby(page);
	await waitForConnected(page);
	await snap(page, 'lobby');

	// Game options
	await createGame(page, PLAYER_NAME);
	await setGameName(page, GAME_NAME);
	await setOpponentSlot(page, 1, OpponentType.NORMAL_COMPUTER);
	await selectById(page, 'turnTimeLimit', GAME_OPTIONS.gameSpeed);
	await selectById(page, 'galaxySize', GAME_OPTIONS.galaxySize);
	await selectById(page, 'systemsToGenerate', GAME_OPTIONS.systemsToGenerate);
	await selectById(page, 'planetsPerSystem', GAME_OPTIONS.planetsPerSystem);
	await setCheckbox(page, 'distributePlanets', GAME_OPTIONS.distributePlanetsEvenly);
	await setCheckbox(page, 'quickStart', GAME_OPTIONS.quickStart);
	await snap(page, 'game-options');

	// In game: every main tab, all within cycle 0
	await startGame(page);
	await waitForGameView(page);
	await page.waitForFunction(() => !!window.__astriarchTest, undefined, { timeout: 15_000 });
	// Freeze the client's time, then step it a fixed amount so the canvas pan animation
	// and start-of-game toasts always end in the same state.
	await page.clock.pauseAt(Date.now() + 100);
	await page.clock.runFor(SETTLE_MS);

	for (const tab of MAIN_TABS) {
		await page.getByRole('button', { name: tab }).first().click();
		await settle(page);
		await snap(page, `game-${tab.toLowerCase()}`);
	}

	// Exit game confirmation dialog
	await page.getByTitle('Exit Game').click();
	await settle(page);
	await snap(page, 'dialog-exit-game');
	await page.keyboard.press('Escape');
	await settle(page);

	// Player eliminated modal (opened via the test hook)
	await page.evaluate(() => window.__astriarchTest!.showPlayerEliminatedModal('Rival Empire'));
	await settle(page);
	await snap(page, 'modal-player-eliminated');

	// Every in-game screenshot must come from the first cycle, before any AI action.
	// currentCycle is fractional (progress through the cycle).
	expect(await page.evaluate(() => window.__astriarchTest!.currentCycle())).toBeLessThan(1);
});
