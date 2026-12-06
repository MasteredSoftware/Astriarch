/**
 * Lobby helpers — reusable actions for the lobby and game-options screens.
 */

import type { Page } from '@playwright/test';

const DEFAULT_TIMEOUT = 15_000;

/** Navigate to the app root and wait for the lobby to be visible. */
export async function openLobby(page: Page): Promise<void> {
	await page.goto('/');
	// Wait for Vite module graph to finish loading so SvelteKit has hydrated
	// and onclick handlers are attached before we click.
	await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
	// The main page shows a "Play Now" button to enter the multiplayer lobby.
	// Try testid first, fall back to role+name if the testid isn't in the DOM.
	const lobbyBtn = page
		.locator('[data-testid="show-lobby-btn"]')
		.or(page.getByRole('button', { name: 'Play Now' }));
	await lobbyBtn.waitFor({ timeout: 10_000 });
	await lobbyBtn.click();
	await page.waitForSelector('[data-testid="view-lobby"]', { timeout: DEFAULT_TIMEOUT });
}

/** Wait for the WebSocket connection indicator to show connected. */
export async function waitForConnected(page: Page): Promise<void> {
	// The lobby hides the "Connecting…" banner once connected.
	// We wait until it is gone rather than asserting a positive state,
	// since the connected state is implied by the lobby being interactive.
	await page.waitForFunction(() => !document.querySelector('[data-testid="connection-status"]'), {
		timeout: DEFAULT_TIMEOUT
	});
}

/** Create a new game and wait for the game-options screen. Returns the page. */
export async function createGame(page: Page, playerName: string): Promise<void> {
	await page.click('[data-testid="create-game-btn"]');
	await page.waitForSelector('[data-testid="view-game-options"]', { timeout: DEFAULT_TIMEOUT });
	await setPlayerName(page, playerName);
}

/**
 * Fill the player name on the game-options screen. The input is always rendered
 * there, but may not be yet when the screen appears, so wait for it.
 */
async function setPlayerName(page: Page, playerName: string): Promise<void> {
	const input = page.locator('[data-testid="player-name-input"]');
	await input.waitFor({ timeout: DEFAULT_TIMEOUT });
	await input.fill(playerName);
	await input.blur();
}

/**
 * Name the game on the game-options screen. Waits for the input, which isn't
 * rendered yet when createGame returns.
 */
export async function setGameName(page: Page, name: string): Promise<void> {
	const input = page.locator('[data-testid="game-name-input"]');
	await input.waitFor({ timeout: DEFAULT_TIMEOUT });
	await input.fill(name);
	await input.blur();
}

/** Select a game from the lobby list by partial name and wait for the details panel. */
export async function selectGameByName(page: Page, partialName: string): Promise<void> {
	const item = page.locator('[data-testid^="game-item-"]', { hasText: partialName });
	await item.waitFor({ timeout: DEFAULT_TIMEOUT });
	await item.click();
}

/** Click Join Game in the details panel. */
export async function joinGame(page: Page, playerName: string): Promise<void> {
	await page.click('[data-testid="join-game-btn"]');
	await page.waitForSelector('[data-testid="view-game-options"]', { timeout: DEFAULT_TIMEOUT });
	await setPlayerName(page, playerName);
}

/** Click Resume Game in the details panel and wait for the in-game view. */
export async function resumeGame(page: Page): Promise<void> {
	await page.click('[data-testid="resume-game-btn"]');
	await page.waitForSelector('[data-testid="view-game"]', { timeout: DEFAULT_TIMEOUT });
}
