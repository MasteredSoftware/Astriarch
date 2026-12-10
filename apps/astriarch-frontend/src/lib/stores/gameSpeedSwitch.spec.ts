import { describe, it, expect } from 'vitest';
import { GameController, GameSpeed, type ClientModelData, type Grid } from 'astriarch-engine';
import { GameSpeedSwitches, type AdvanceResult } from './gameSpeedSwitch.ts';

const T0 = 1_800_000_000_000;
const START_CYCLE = 17;
const msPerCycle = (speed: GameSpeed) => GameController.GAME_SPEED_MS_PER_CYCLE[speed];
const grid = {} as Grid;

function model(speed: GameSpeed, lastSnapshotTime = T0): ClientModelData {
	return {
		currentCycle: START_CYCLE,
		lastSnapshotTime,
		gameOptions: { gameSpeed: speed }
	} as unknown as ClientModelData;
}

/** The engine's clock math (GameController.startModelSnapshot), recording each call. */
function fakeAdvance(calls: { to: number; speed: GameSpeed }[]) {
	return (cgm: ClientModelData, _grid: Grid, now: number): AdvanceResult => {
		const to = Math.max(now, cgm.lastSnapshotTime);
		calls.push({ to, speed: cgm.gameOptions.gameSpeed });
		cgm.currentCycle += (to - cgm.lastSnapshotTime) / msPerCycle(cgm.gameOptions.gameSpeed);
		cgm.lastSnapshotTime = to;
		return { clientGameModel: cgm, fleetsArrivingOnUnownedPlanets: [], notifications: [] };
	};
}

describe('GameSpeedSwitches', () => {
	it('without a queued change, advances to now at the current speed', () => {
		const calls: { to: number; speed: GameSpeed }[] = [];
		const cgm = model(GameSpeed.FAST);
		new GameSpeedSwitches().advance(cgm, grid, T0 + 1000, fakeAdvance(calls));
		expect(calls).toEqual([{ to: T0 + 1000, speed: GameSpeed.FAST }]);
	});

	it.each([
		['slowing down', GameSpeed.FAST, GameSpeed.NORMAL],
		['speeding up', GameSpeed.NORMAL, GameSpeed.FAST],
		['slowest to fastest', GameSpeed.SLOWEST, GameSpeed.FASTEST]
	])('%s: runs at the old speed up to the switch point, then at the new one', (_n, from, to) => {
		const calls: { to: number; speed: GameSpeed }[] = [];
		const cgm = model(from);
		const switches = new GameSpeedSwitches();
		const switchedAt = T0 + 5000;
		switches.add({ newSpeed: to, switchedAt });

		switches.advance(cgm, grid, T0 + 6000, fakeAdvance(calls));

		expect(calls).toEqual([
			{ to: switchedAt, speed: from },
			{ to: T0 + 6000, speed: to }
		]);
		expect(cgm.gameOptions.gameSpeed).toBe(to);
		// The server's cycle: 5s at the old speed, then 1s at the new one
		expect(cgm.currentCycle).toBeCloseTo(
			START_CYCLE + 5000 / msPerCycle(from) + 1000 / msPerCycle(to),
			12
		);
		expect(switches.size).toBe(0);
	});

	it('keeps a change queued until the clock reaches its switch point', () => {
		const calls: { to: number; speed: GameSpeed }[] = [];
		const cgm = model(GameSpeed.FAST);
		const switches = new GameSpeedSwitches();
		switches.add({ newSpeed: GameSpeed.NORMAL, switchedAt: T0 + 5000 });

		switches.advance(cgm, grid, T0 + 4800, fakeAdvance(calls));

		expect(calls).toEqual([{ to: T0 + 4800, speed: GameSpeed.FAST }]);
		expect(cgm.gameOptions.gameSpeed).toBe(GameSpeed.FAST);
		expect(switches.size).toBe(1);
	});

	it.each([
		['slowing down (holds the model)', GameSpeed.FASTEST, GameSpeed.SLOWEST],
		['speeding up', GameSpeed.SLOWEST, GameSpeed.FASTEST]
	])('%s: a model past the switch point re-anchors to the server clock', (_n, from, to) => {
		const calls: { to: number; speed: GameSpeed }[] = [];
		const switchedAt = T0 + 5000;
		const switchCycle = START_CYCLE;
		// The model ticked 250ms past the switch point at the old speed
		const cgm = model(from, switchedAt + 250);
		cgm.currentCycle = switchCycle + 250 / msPerCycle(from);
		const switches = new GameSpeedSwitches();
		switches.add({ newSpeed: to, switchedAt, switchCycle });

		const modelCycle = cgm.currentCycle;
		const anchor = switchedAt + (modelCycle - switchCycle) * msPerCycle(to);
		const now = Math.max(anchor, switchedAt + 250) + 3000;
		switches.advance(cgm, grid, now, fakeAdvance(calls));

		expect(cgm.gameOptions.gameSpeed).toBe(to);
		expect(calls).toEqual([{ to: now, speed: to }]);
		expect(cgm.currentCycle).toBeCloseTo(switchCycle + (now - switchedAt) / msPerCycle(to), 6);
		expect(switches.size).toBe(0);
	});

	it('slowing down holds the model until the server clock catches up', () => {
		const calls: { to: number; speed: GameSpeed }[] = [];
		const switchedAt = T0 + 5000;
		const cgm = model(GameSpeed.FASTEST, switchedAt + 250);
		cgm.currentCycle = START_CYCLE + 250 / msPerCycle(GameSpeed.FASTEST);
		const switches = new GameSpeedSwitches();
		switches.add({ newSpeed: GameSpeed.SLOWEST, switchedAt, switchCycle: START_CYCLE });
		const cycleBefore = cgm.currentCycle;

		switches.advance(cgm, grid, switchedAt + 300, fakeAdvance(calls));

		expect(cgm.lastSnapshotTime).toBeGreaterThan(switchedAt + 300);
		expect(cgm.currentCycle).toBeCloseTo(cycleBefore, 12);
	});

	it('without a switchCycle, a model past the switch point switches from its own time', () => {
		const calls: { to: number; speed: GameSpeed }[] = [];
		const cgm = model(GameSpeed.FAST, T0 + 5100);
		const switches = new GameSpeedSwitches();
		switches.add({ newSpeed: GameSpeed.NORMAL, switchedAt: T0 + 5000 });

		switches.advance(cgm, grid, T0 + 5200, fakeAdvance(calls));

		expect(calls).toEqual([{ to: T0 + 5200, speed: GameSpeed.NORMAL }]);
		expect(switches.size).toBe(0);
	});

	it('several late changes: the last re-anchor wins', () => {
		const cgm = model(GameSpeed.NORMAL, T0 + 5000);
		const switches = new GameSpeedSwitches();
		switches.add({ newSpeed: GameSpeed.FAST, switchedAt: T0 + 1000, switchCycle: START_CYCLE - 1 });
		switches.add({
			newSpeed: GameSpeed.SLOW,
			switchedAt: T0 + 2000,
			switchCycle: START_CYCLE - 0.5
		});

		switches.advance(cgm, grid, T0 + 5000, fakeAdvance([]));

		expect(cgm.gameOptions.gameSpeed).toBe(GameSpeed.SLOW);
		expect(cgm.lastSnapshotTime).toBeCloseTo(T0 + 2000 + 0.5 * msPerCycle(GameSpeed.SLOW), 6);
	});

	it('dropThrough() drops switches at or before the time and keeps later ones', () => {
		const switches = new GameSpeedSwitches();
		switches.add({ newSpeed: GameSpeed.FAST, switchedAt: T0 + 1000 });
		switches.add({ newSpeed: GameSpeed.SLOW, switchedAt: T0 + 2000 });
		switches.add({ newSpeed: GameSpeed.NORMAL, switchedAt: T0 + 3000 });
		switches.dropThrough(T0 + 2000);
		expect(switches.size).toBe(1);
	});

	it('applies several queued changes in switch-time order', () => {
		const calls: { to: number; speed: GameSpeed }[] = [];
		const cgm = model(GameSpeed.NORMAL);
		const switches = new GameSpeedSwitches();
		switches.add({ newSpeed: GameSpeed.FASTEST, switchedAt: T0 + 3000 });
		switches.add({ newSpeed: GameSpeed.FAST, switchedAt: T0 + 1000 });

		switches.advance(cgm, grid, T0 + 4000, fakeAdvance(calls));

		expect(calls).toEqual([
			{ to: T0 + 1000, speed: GameSpeed.NORMAL },
			{ to: T0 + 3000, speed: GameSpeed.FAST },
			{ to: T0 + 4000, speed: GameSpeed.FASTEST }
		]);
	});

	it('clear() drops queued changes', () => {
		const switches = new GameSpeedSwitches();
		switches.add({ newSpeed: GameSpeed.FAST, switchedAt: T0 });
		switches.clear();
		expect(switches.size).toBe(0);
	});

	it('newestSpeed is the speed of the latest queued change by switch time', () => {
		const switches = new GameSpeedSwitches();
		expect(switches.newestSpeed).toBeUndefined();
		switches.add({ newSpeed: GameSpeed.FASTEST, switchedAt: T0 + 3000 });
		switches.add({ newSpeed: GameSpeed.FAST, switchedAt: T0 + 1000 });
		expect(switches.newestSpeed).toBe(GameSpeed.FASTEST);
		switches.advance(model(GameSpeed.NORMAL), grid, T0 + 4000, fakeAdvance([]));
		expect(switches.newestSpeed).toBeUndefined();
	});
});
