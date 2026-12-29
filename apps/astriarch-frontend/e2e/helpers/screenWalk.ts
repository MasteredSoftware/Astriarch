/**
 * The screen walk shared by the desktop visual baselines (e2e/visual) and the device
 * audit (e2e/audit): home → lobby → game options → every in-game tab → dialogs, in a
 * repeatable state. See docs/plan_mobile_responsive.md.
 *
 * Determinism (what the baselines need; the audit gets it for free):
 *  - the galaxy is pinned with POST /api/test/galaxy-seed (`setUpScreenWalk`)
 *  - Math.random is replaced by a seeded PRNG before the app loads (background stars)
 *  - /api/highscores is stubbed with a fixed leaderboard, and the lobby's game list
 *    (a WebSocket message) is rewritten to a fixed list
 *  - a fixed locale and time zone (set in the projects' `use` in playwright.config.ts)
 *  - fixed game/player names; the slowest game speed (90s cycles), and every in-game
 *    screen is reached before the first cycle completes, so the AI has not moved yet
 *  - the browser clock is paused once the game view is up and then stepped by fixed
 *    amounts, so animations and toasts always end in the same state
 */

import { expect, type BrowserContext, type Page, type Locator } from '@playwright/test';
import { openLobby, waitForConnected, createGame, setGameName, selectGameByName } from './lobby';
import { setOpponentSlot, startGame, OpponentType } from './gameOptions';
import { waitForGameView } from './inGame';
import { cleanupTestData } from './cleanup';
import { setGalaxySeed } from './testBackend';
import { selectById, setCheckbox } from './fleetScenario';

const BACKEND_PORT = process.env.TEST_BACKEND_PORT ?? '8002';
const GALAXY_SEED = 20261125;
const GAME_NAME = '__e2e__snapshot';
const PLAYER_NAME = 'Snapshot Player';

const GAME_OPTIONS = {
	gameSpeed: '1', // Slowest: 90s per cycle, room to reach every in-game screen in cycle 0
	galaxySize: '2',
	systemsToGenerate: '2',
	planetsPerSystem: '4',
	distributePlanetsEvenly: true,
	quickStart: false
} as const;

export const MAIN_TABS = ['Planets', 'Fleets', 'Research', 'Trading', 'Activity'] as const;

/** Screen names in walk order (also the screenshot names). */
export const SCREENS = [
	'home',
	'lobby',
	'lobby-details',
	'game-options',
	...MAIN_TABS.map((tab) => `game-${tab.toLowerCase()}`),
	'dialog-exit-game',
	'modal-player-eliminated'
] as const;
export type ScreenName = (typeof SCREENS)[number];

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

/**
 * Fixed lobby list. The backend's list holds whatever earlier runs left in the test
 * database (only `__e2e__` games are cleaned up), so LIST_GAMES / GAME_LIST_UPDATED are
 * rewritten to these, plus the walk's own game once it exists.
 */
function lobbyGame(
	id: string,
	name: string,
	status: 'waiting_for_players' | 'in_progress',
	players: string[],
	opponents: number,
	galaxySize: number
) {
	return {
		_id: id,
		name,
		hostPlayerName: players[0],
		players: players.map((p, position) => ({ position, name: p, connected: true })),
		gameOptions: {
			galaxySize,
			systemsToGenerate: 4,
			planetsPerSystem: 4,
			distributePlanetsEvenly: true,
			quickStart: false,
			gameSpeed: 3,
			version: '2',
			opponentOptions: Array.from({ length: opponents }, () => ({ name: '', type: -1 }))
		},
		status,
		createdAt: '2026-01-02T17:30:00.000Z',
		lastActivity: '2026-01-02T18:45:00.000Z',
		isMember: false
	};
}
const LOBBY_GAMES = [
	lobbyGame('0000000000000000000000a1', 'Orion Skirmish', 'waiting_for_players', ['Vega'], 1, 2),
	lobbyGame(
		'0000000000000000000000a2',
		'Nebula League',
		'waiting_for_players',
		['Rigel', 'Lyra'],
		3,
		3
	),
	lobbyGame('0000000000000000000000a3', 'Long Night', 'in_progress', ['Altair', 'Deneb'], 1, 4)
];

function rewriteLobbyList(message: string | Buffer): string | Buffer {
	if (typeof message !== 'string' || !message.includes('"games"')) return message;
	try {
		const msg = JSON.parse(message);
		if ((msg.type !== 'LIST_GAMES' && msg.type !== 'GAME_LIST_UPDATED') || !msg.payload?.games) {
			return message;
		}
		// Keep the walk's own game: the game options screen reads it from this list, and it
		// is still called "New Game" until the walk renames it.
		const own = (msg.payload.games as { name?: string; isMember?: boolean }[]).filter(
			(g) => g.isMember || g.name === GAME_NAME
		);
		msg.payload.games = [...own, ...LOBBY_GAMES];
		return JSON.stringify(msg);
	} catch {
		return message;
	}
}

/** Elements whose content changes with wall-clock or game time (masked in screenshots). */
export function liveMasks(page: Page): Locator[] {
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

/** Call from beforeAll: pins the galaxy. */
export async function setUpScreenWalk(): Promise<void> {
	await setGalaxySeed(GALAXY_SEED);
}

/** Call from afterAll: the galaxy seed is process-wide, so always clear it. */
export async function tearDownScreenWalk(): Promise<void> {
	await setGalaxySeed(null);
	await cleanupTestData();
}

/** Call from beforeEach, before the page loads. */
export async function prepareContext(context: BrowserContext): Promise<void> {
	await cleanupTestData();
	await context.addInitScript(SEEDED_RANDOM_SCRIPT);
	await context.addInitScript('window.__ASTRIARCH_TEST__ = true;');
	await context.route('**/api/highscores**', (route) => route.fulfill({ json: HIGH_SCORES }));
	// Only the backend's socket (not Vite's HMR socket).
	await context.routeWebSocket(new RegExp(`:${BACKEND_PORT}(/|$)`), (ws) => {
		const server = ws.connectToServer();
		ws.onMessage((message) => server.send(message));
		server.onMessage((message) => ws.send(rewriteLobbyList(message)));
	});
}

/** Fake time stepped once the game view is up, before the first in-game screen. */
const SETTLE_MS = 3_000;

/** With the clock paused, run timers and animation frames queued by an interaction. */
async function settle(page: Page): Promise<void> {
	await page.clock.runFor(500);
}

export interface WalkOptions {
	/** Called on each screen once it is ready. */
	onScreen: (name: ScreenName) => Promise<void>;
	/**
	 * Tolerant (audit) mode: a step that fails (e.g. a control off screen on a phone) is
	 * reported here and the walk goes on to the next screen, instead of failing the test.
	 * A failure before the game starts ends the walk, since later screens need it.
	 */
	onStepFailed?: (step: string, error: Error) => void;
	/** Timeout for each click in the walk (ms). Default: Playwright's action timeout. */
	actionTimeout?: number;
}

/**
 * Walks every screen. It installs the fake clock (`page.clock.install()`), so call it
 * before any navigation on the page.
 */
export async function walkScreens(page: Page, opts: WalkOptions): Promise<void> {
	const { onScreen, onStepFailed, actionTimeout } = opts;
	const clickOpts = actionTimeout ? { timeout: actionTimeout } : {};

	/** Runs a step; in tolerant mode returns false on failure instead of throwing. */
	async function step(name: string, fn: () => Promise<void>): Promise<boolean> {
		if (!onStepFailed) {
			await fn();
			return true;
		}
		try {
			await fn();
			return true;
		} catch (err) {
			onStepFailed(name, err instanceof Error ? err : new Error(String(err)));
			return false;
		}
	}

	// Fake timers: time flows normally until the game view is up, then it is paused so the
	// client stops advancing the game (resources, stardate) between screens.
	await page.clock.install();

	const reachedGame = await step('reach game', async () => {
		await page.goto('/');
		await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
		await page.locator('[data-testid="show-lobby-btn"]').waitFor();
		await page.getByText('All Time Top Rulers').waitFor();
		await onScreen('home');

		await openLobby(page);
		await waitForConnected(page);
		// The fixed game list arrives after the socket connects; without this wait a
		// fast run could capture "No games available" instead.
		await page.locator('[data-testid^="game-item-"]').first().waitFor();
		await onScreen('lobby');

		// A waiting game's details. Compact layouts show them in place of the list, with a
		// back button that brings the list (and Create) back.
		await selectGameByName(page, 'Orion Skirmish');
		await page.locator('[data-testid="join-game-btn"]').waitFor();
		await onScreen('lobby-details');
		const back = page.locator('[data-testid="lobby-back-to-list"]');
		if (await back.isVisible()) await back.click(clickOpts);

		await createGame(page, PLAYER_NAME);
		await setGameName(page, GAME_NAME);
		await setOpponentSlot(page, 1, OpponentType.NORMAL_COMPUTER);
		await selectById(page, 'turnTimeLimit', GAME_OPTIONS.gameSpeed);
		await selectById(page, 'galaxySize', GAME_OPTIONS.galaxySize);
		await selectById(page, 'systemsToGenerate', GAME_OPTIONS.systemsToGenerate);
		await selectById(page, 'planetsPerSystem', GAME_OPTIONS.planetsPerSystem);
		await setCheckbox(page, 'distributePlanets', GAME_OPTIONS.distributePlanetsEvenly);
		await setCheckbox(page, 'quickStart', GAME_OPTIONS.quickStart);
		// Whether the last change's "Game options updated" toast is up when the screenshot is
		// taken depends on the server's timing. Take it with no toasts: wait for the server's
		// reply, then for every toast to time out (5s).
		await page.getByText('Game options updated').first().waitFor();
		await page.locator('[data-testid="toasts"]').waitFor({ state: 'detached', timeout: 15_000 });
		await onScreen('game-options');

		await startGame(page);
		await waitForGameView(page);
		await page.waitForFunction(() => !!window.__astriarchTest, undefined, { timeout: 15_000 });
		// Freeze the client's time, then step it a fixed amount so the canvas pan animation
		// and start-of-game toasts always end in the same state.
		await page.clock.pauseAt(Date.now() + 100);
		await page.clock.runFor(SETTLE_MS);
	});
	if (!reachedGame) return;

	for (const tab of MAIN_TABS) {
		await step(`open ${tab} tab`, async () => {
			await page.getByRole('button', { name: tab }).first().click(clickOpts);
			await settle(page);
			await onScreen(`game-${tab.toLowerCase()}` as ScreenName);
		});
	}

	await step('open exit game dialog', async () => {
		await page.getByTitle('Exit Game').click(clickOpts);
		await settle(page);
		await onScreen('dialog-exit-game');
		await page.keyboard.press('Escape');
		await settle(page);
	});

	await step('open player eliminated modal', async () => {
		await page.evaluate(() => window.__astriarchTest!.showPlayerEliminatedModal('Rival Empire'));
		await settle(page);
		await onScreen('modal-player-eliminated');
	});

	// Every in-game screen must come from the first cycle, before any AI action.
	// currentCycle is fractional (progress through the cycle).
	expect(await page.evaluate(() => window.__astriarchTest!.currentCycle())).toBeLessThan(1);
}
