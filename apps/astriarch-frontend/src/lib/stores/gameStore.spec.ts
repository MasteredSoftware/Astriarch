import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { GameSpeed, type ClientModelData } from 'astriarch-engine';

vi.mock('#lib/services/websocket.ts', () => ({ webSocketService: { requestStateSync: vi.fn() } }));

import { clientGameModel, isGameRunning, gameActions } from './gameStore.ts';

function setModel(speed: GameSpeed) {
	clientGameModel.set({
		currentCycle: 1,
		lastSnapshotTime: 1_800_000_000_000,
		gameOptions: { gameSpeed: speed }
	} as unknown as ClientModelData);
}

describe('gameActions.applyServerGameSpeed', () => {
	beforeEach(() => {
		// Fake timers and a paused loop, so setting the model can't start a real 200ms game loop
		vi.useFakeTimers();
		gameActions.pauseGame();
		gameActions.clearGameSpeedSwitches();
		setModel(GameSpeed.NORMAL);
	});

	afterEach(() => {
		gameActions.pauseGame();
		vi.useRealTimers();
	});

	it.each([
		['running', true],
		['paused', false]
	])('queues a switch with a switch point while the game is %s', (_n, running) => {
		isGameRunning.set(running);
		gameActions.applyServerGameSpeed(GameSpeed.FAST, 1_800_000_005_000, 1);
		expect(get(clientGameModel)?.gameOptions.gameSpeed).toBe(GameSpeed.NORMAL);
		expect(gameActions.pendingGameSpeedSwitchCount()).toBe(1);
	});

	it('applies the speed at once without a switch point', () => {
		isGameRunning.set(false);
		gameActions.applyServerGameSpeed(GameSpeed.FAST);
		expect(get(clientGameModel)?.gameOptions.gameSpeed).toBe(GameSpeed.FAST);
		expect(gameActions.pendingGameSpeedSwitchCount()).toBe(0);
	});
});
