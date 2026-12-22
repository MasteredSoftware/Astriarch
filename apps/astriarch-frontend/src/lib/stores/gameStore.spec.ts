import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { GameSpeed, type ClientModelData } from 'astriarch-engine';

vi.mock('#lib/services/websocket.ts', () => ({
	webSocketService: { requestStateSync: vi.fn(), setGameSpeed: vi.fn() }
}));

import {
	clientGameModel,
	isGameRunning,
	gameActions,
	requestedGameSpeed,
	scheduledGameSpeed
} from './gameStore.ts';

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

describe('requested and scheduled game speed', () => {
	const T = 1_800_000_000_000;
	// A live subscriber, like the speed panel's: without one, get() recomputes the derived
	// store from scratch and would hide a missing queue-change bump
	let unsubscribe: () => void;
	let seen: number;

	beforeEach(() => {
		unsubscribe = scheduledGameSpeed.subscribe((v) => (seen = v));
		vi.useFakeTimers();
		gameActions.pauseGame();
		gameActions.clearGameSpeedSwitches();
		setModel(GameSpeed.NORMAL);
	});

	afterEach(() => {
		unsubscribe();
		gameActions.pauseGame();
		vi.useRealTimers();
	});

	it('clears the request on each matching answer, even when 2 and 3 answer before any tick', () => {
		gameActions.setGameSpeed(2);
		gameActions.setGameSpeed(3);
		expect(get(requestedGameSpeed)).toBe(3);
		gameActions.applyServerGameSpeed(GameSpeed.SLOW, T + 1000, 1);
		expect(get(requestedGameSpeed)).toBe(3);
		gameActions.applyServerGameSpeed(GameSpeed.NORMAL, T + 2000, 1);
		expect(get(requestedGameSpeed)).toBeNull();
		expect(seen).toBe(GameSpeed.NORMAL);
		// The model never ticked, so it is still at its own speed
		expect(get(clientGameModel)?.gameOptions.gameSpeed).toBe(GameSpeed.NORMAL);
		gameActions.applyServerGameSpeed(GameSpeed.FASTEST, T + 3000, 1);
		expect(seen).toBe(GameSpeed.FASTEST);
		expect(get(requestedGameSpeed)).toBeNull();
	});

	it('the scheduled speed follows an answer before the tick applies it (no snap back)', () => {
		gameActions.setGameSpeed(1);
		gameActions.applyServerGameSpeed(GameSpeed.SLOWEST, T + 1000, 1);
		expect(get(requestedGameSpeed)).toBeNull();
		expect(seen).toBe(GameSpeed.SLOWEST);
		expect(get(clientGameModel)?.gameOptions.gameSpeed).toBe(GameSpeed.NORMAL);
	});

	it('clearGameSpeedSwitches resets both', () => {
		gameActions.setGameSpeed(1);
		gameActions.applyServerGameSpeed(GameSpeed.FAST, T + 1000, 1);
		expect(seen).toBe(GameSpeed.FAST);
		gameActions.clearGameSpeedSwitches();
		expect(get(requestedGameSpeed)).toBeNull();
		expect(seen).toBe(GameSpeed.NORMAL);
	});

	it('clearRequestedGameSpeed drops the request', () => {
		gameActions.setGameSpeed(4);
		expect(get(requestedGameSpeed)).toBe(4);
		gameActions.clearRequestedGameSpeed();
		expect(get(requestedGameSpeed)).toBeNull();
	});
});

describe('gameActions.applyResumeClock (#100)', () => {
	const PAUSED_AT = 1_800_000_000_000;
	const RESUMED_AT = PAUSED_AT + 120_000;

	beforeEach(() => {
		vi.useFakeTimers();
		gameActions.pauseGame();
		gameActions.clearGameSpeedSwitches();
		clientGameModel.set({
			currentCycle: 10,
			lastSnapshotTime: PAUSED_AT,
			gameOptions: { gameSpeed: GameSpeed.NORMAL }
		} as unknown as ClientModelData);
	});

	afterEach(() => {
		gameActions.pauseGame();
		vi.useRealTimers();
	});

	it('re-anchors the paused model on the resume clock', () => {
		gameActions.applyResumeClock({ resumedAt: RESUMED_AT, resumeCycle: 10 });

		expect(get(clientGameModel)!.lastSnapshotTime).toBe(RESUMED_AT);
		expect(get(clientGameModel)!.currentCycle).toBe(10);
	});

	it('a speed change made during the pause is in the resume clock, not replayed from its switch point', () => {
		// The server changed speed at cycle 10, a minute into the pause
		gameActions.applyServerGameSpeed(GameSpeed.FAST, PAUSED_AT + 60_000, 10);
		expect(gameActions.pendingGameSpeedSwitchCount()).toBe(1);

		gameActions.applyResumeClock({
			resumedAt: RESUMED_AT,
			resumeCycle: 10,
			gameSpeed: GameSpeed.FAST
		});

		expect(gameActions.pendingGameSpeedSwitchCount()).toBe(0);
		expect(get(clientGameModel)!.gameOptions.gameSpeed).toBe(GameSpeed.FAST);
		expect(get(clientGameModel)!.lastSnapshotTime).toBe(RESUMED_AT);
	});

	it('keeps a speed change the server made after the resume', () => {
		gameActions.applyServerGameSpeed(GameSpeed.FAST, RESUMED_AT + 1000, 10.1);

		gameActions.applyResumeClock({
			resumedAt: RESUMED_AT,
			resumeCycle: 10,
			gameSpeed: GameSpeed.NORMAL
		});

		expect(gameActions.pendingGameSpeedSwitchCount()).toBe(1);
	});
});
