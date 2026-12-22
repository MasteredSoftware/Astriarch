import { describe, it, expect } from 'vitest';
import { GameController, GameSpeed, type ClientModelData } from 'astriarch-engine';
import { reanchorOnResume } from './resumeClock.ts';

const RESUMED_AT = 1_800_000_600_000;
const msPerCycle = (speed: GameSpeed) => GameController.GAME_SPEED_MS_PER_CYCLE[speed];

/** A model whose loop stopped at `currentCycle` and server time `lastSnapshotTime`. */
function model(currentCycle: number, lastSnapshotTime: number, gameSpeed = GameSpeed.NORMAL) {
	return {
		currentCycle,
		lastSnapshotTime,
		gameOptions: { gameSpeed }
	} as unknown as ClientModelData;
}

describe('reanchorOnResume (#100)', () => {
	it('a client paused at the server resume cycle starts from the resume time, not its last tick', () => {
		// Paused for 2 minutes at cycle 10
		const paused = model(10, RESUMED_AT - 120_000);

		const resumed = reanchorOnResume(paused, { resumedAt: RESUMED_AT, resumeCycle: 10 });

		expect(resumed.lastSnapshotTime).toBe(RESUMED_AT);
		expect(resumed.currentCycle).toBe(10);
	});

	it('a client a little ahead of the server holds until the server catches up', () => {
		const resumed = reanchorOnResume(model(10.1, 0), { resumedAt: RESUMED_AT, resumeCycle: 10 });

		expect(resumed.lastSnapshotTime).toBeCloseTo(
			RESUMED_AT + 0.1 * msPerCycle(GameSpeed.NORMAL),
			6
		);
	});

	it('a client behind the server catches up', () => {
		const resumed = reanchorOnResume(model(9.9, 0), { resumedAt: RESUMED_AT, resumeCycle: 10 });

		expect(resumed.lastSnapshotTime).toBeLessThan(RESUMED_AT);
	});

	it('takes the speed the game resumed at, and anchors at that speed', () => {
		const resumed = reanchorOnResume(model(10.5, 0), {
			resumedAt: RESUMED_AT,
			resumeCycle: 10,
			gameSpeed: GameSpeed.FAST
		});

		expect(resumed.gameOptions.gameSpeed).toBe(GameSpeed.FAST);
		expect(resumed.lastSnapshotTime).toBeCloseTo(RESUMED_AT + 0.5 * msPerCycle(GameSpeed.FAST), 6);
	});

	it("doesn't change the model it was given", () => {
		const paused = model(10, 5);

		reanchorOnResume(paused, { resumedAt: RESUMED_AT, resumeCycle: 10, gameSpeed: GameSpeed.FAST });

		expect(paused.lastSnapshotTime).toBe(5);
		expect(paused.gameOptions.gameSpeed).toBe(GameSpeed.NORMAL);
	});
});
