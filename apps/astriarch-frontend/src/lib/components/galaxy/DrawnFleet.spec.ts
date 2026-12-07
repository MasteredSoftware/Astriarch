import { afterEach, describe, it, expect, vi } from 'vitest';
import type { ClientModelData, FleetData } from 'astriarch-engine';
import { GameSpeed, MS_PER_TICK, Player, PlayerType, playerColors } from 'astriarch-engine';
import { FleetMotion, MAX_EXTRAPOLATION_MS } from './fleetMotion';

// Konva's Node build needs the native `canvas` package; the fake node tree is
// enough to construct a DrawnFleet.
vi.mock('konva', async () => ({ default: (await import('./testing/fakeKonva')).FakeKonva }));
const { DrawnFleet, isFleetDrawn, isFleetInTransit, turnsToDestination } = await import(
	'./DrawnFleet'
);

function fleet(overrides: Partial<FleetData> = {}): FleetData {
	return {
		id: 1,
		starships: [],
		locationHexMidPoint: null,
		travelingFromHexMidPoint: { x: 0, y: 0 },
		destinationHexMidPoint: { x: 300, y: 0 },
		parsecsToDestination: 3,
		totalTravelDistance: 6,
		...overrides
	};
}

describe('isFleetInTransit', () => {
	it('is true for a traveling fleet', () => {
		expect(isFleetInTransit(fleet())).toBe(true);
	});

	it('is false once the fleet arrived at an unowned planet and awaits conflict resolution', () => {
		// The engine overshoots slightly and keeps the fleet in fleetsInTransit
		expect(
			isFleetInTransit(fleet({ parsecsToDestination: -0.01, awaitingConflictResolution: true }))
		).toBe(false);
		expect(isFleetInTransit(fleet({ awaitingConflictResolution: true }))).toBe(false);
		expect(isFleetInTransit(fleet({ parsecsToDestination: 0 }))).toBe(false);
		expect(isFleetInTransit(fleet({ parsecsToDestination: -0.5 }))).toBe(false);
	});

	it('is false without a route', () => {
		expect(isFleetInTransit(fleet({ totalTravelDistance: 0 }))).toBe(false);
		expect(isFleetInTransit(fleet({ destinationHexMidPoint: null }))).toBe(false);
		expect(isFleetInTransit(fleet({ parsecsToDestination: null }))).toBe(false);
	});
});

describe('isFleetDrawn', () => {
	it('is true in transit and while awaiting conflict resolution', () => {
		expect(isFleetDrawn(fleet())).toBe(true);
		expect(
			isFleetDrawn(fleet({ parsecsToDestination: -0.01, awaitingConflictResolution: true }))
		).toBe(true);
	});

	it('is false once arrived without awaiting resolution, or without a route', () => {
		expect(isFleetDrawn(fleet({ parsecsToDestination: 0 }))).toBe(false);
		expect(isFleetDrawn(fleet({ awaitingConflictResolution: true, totalTravelDistance: 0 }))).toBe(
			false
		);
		expect(
			isFleetDrawn(fleet({ awaitingConflictResolution: true, destinationHexMidPoint: null }))
		).toBe(false);
	});
});

describe('turnsToDestination', () => {
	it('rounds up to whole turns', () => {
		expect(turnsToDestination(3)).toBe(3);
		expect(turnsToDestination(2.1)).toBe(3);
	});

	it('never reports less than 1 turn while in transit', () => {
		expect(turnsToDestination(0.2)).toBe(1);
		expect(turnsToDestination(-0.01)).toBe(1);
	});
});

describe('DrawnFleet.canMoveVisibly', () => {
	// The default fleet() is 300px for 6 parsecs: 50 layer px per parsec. At
	// Normal speed (1 parsec per 30s cycle) it moves 1/150 parsecs = 1/3 layer
	// px per 200ms tick (0.5 px in MAX_EXTRAPOLATION_MS); at Fastest (10s) 1
	// layer px per tick.
	const minLayerPx = (scale: number) => 0.5 / scale;

	function drawn(gameSpeed: GameSpeed, overrides: Partial<FleetData> = {}) {
		const f = fleet(overrides);
		const mainPlayer = Player.constructPlayer('p1', PlayerType.Human, 'P1', playerColors[0]!);
		mainPlayer.fleetsInTransit = [f];
		const model = { mainPlayer, gameOptions: { gameSpeed } } as unknown as ClientModelData;
		return { fleet: new DrawnFleet(f, model), now: performance.now() };
	}

	it('is false at Normal speed when zoomed out, where a move is under the threshold', () => {
		const { fleet: d, now } = drawn(GameSpeed.NORMAL);
		expect(d.canMove(now)).toBe(true);
		expect(d.canMoveVisibly(now, minLayerPx(0.8))).toBe(false);
	});

	it('is true at Normal speed when zoomed in', () => {
		const { fleet: d, now } = drawn(GameSpeed.NORMAL);
		expect(d.canMoveVisibly(now, minLayerPx(2))).toBe(true);
	});

	it('is true at Fastest speed at the same zoom', () => {
		const { fleet: d, now } = drawn(GameSpeed.FASTEST);
		expect(d.canMoveVisibly(now, minLayerPx(0.8))).toBe(true);
	});

	it('is false once the last update is too old to extrapolate from', () => {
		const { fleet: d, now } = drawn(GameSpeed.FASTEST);
		expect(d.canMoveVisibly(now + MAX_EXTRAPOLATION_MS, minLayerPx(2))).toBe(false);
	});

	it('is false when a move reaches the threshold only after MS_PER_TICK, and animate() never draws', () => {
		// At 1.2x the threshold is 0.42 layer px: Normal speed gets there within
		// MAX_EXTRAPOLATION_MS (0.5 px) but not within one tick (0.33 px), and each
		// tick resets the drawn position, so frames until the tick never draw.
		const scale = 1.2;
		const { fleet: d, now } = drawn(GameSpeed.NORMAL);
		expect(d.canMoveVisibly(now, minLayerPx(scale))).toBe(false);
		for (let t = 0; t < MS_PER_TICK; t += 16) {
			expect(d.animate(now + t, minLayerPx(scale))).toBe(false);
		}
	});

	it('is false for the rest of a tick once animate() cannot draw again before it', () => {
		// Fastest at 0.8x: 1 layer px per tick, threshold 0.625 px. A frame at
		// 130ms draws (0.65 px); the 0.35 px left before the tick can't.
		const scale = 0.8;
		const { fleet: d, now } = drawn(GameSpeed.FASTEST);
		expect(d.canMoveVisibly(now, minLayerPx(scale))).toBe(true);
		expect(d.animate(now + 130, minLayerPx(scale))).toBe(true);
		expect(d.canMove(now + 130)).toBe(true);
		expect(d.canMoveVisibly(now + 130, minLayerPx(scale))).toBe(false);
	});

	it('keeps moving (easing in) while awaiting resolution on a planet the player does not own', () => {
		const t0 = performance.now();
		const f = fleet({ parsecsToDestination: 0.02 });
		const mainPlayer = Player.constructPlayer('p1', PlayerType.Human, 'P1', playerColors[0]!);
		mainPlayer.fleetsInTransit = [f];
		const model = {
			mainPlayer,
			gameOptions: { gameSpeed: GameSpeed.FASTEST },
			clientPlanets: [{ id: 7, boundingHexMidPoint: { x: 300, y: 0 } }],
			mainPlayerOwnedPlanets: {}
		} as unknown as ClientModelData;
		const d = new DrawnFleet(f, model);
		// The model arrives and awaits resolution
		f.parsecsToDestination = -0.01;
		f.awaitingConflictResolution = true;
		d.update(model, f);
		expect(d.canMove(t0 + 10)).toBe(true);
		expect(d.canMoveVisibly(t0 + 10, minLayerPx(4))).toBe(true);
		expect(d.animate(t0 + 150, minLayerPx(4))).toBe(true);

		// Headed to a planet it owns: the client lands it, no easing
		const owned = { ...model, mainPlayerOwnedPlanets: { 7: {} } } as unknown as ClientModelData;
		const o = new DrawnFleet(fleet({ parsecsToDestination: 0.02 }), owned);
		expect(o.canMoveVisibly(performance.now(), minLayerPx(4))).toBe(true);
	});

	it('is false while awaiting conflict resolution without a known destination planet', () => {
		const { fleet: d, now } = drawn(GameSpeed.FASTEST, {
			parsecsToDestination: -0.01,
			awaitingConflictResolution: true
		});
		expect(d.canMoveVisibly(now, minLayerPx(4))).toBe(false);
	});
});

describe('DrawnFleet destination planet lookup', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	function setup(clientPlanets: { id: number; boundingHexMidPoint: { x: number; y: number } }[]) {
		const f = fleet();
		const mainPlayer = Player.constructPlayer('p1', PlayerType.Human, 'P1', playerColors[0]!);
		mainPlayer.fleetsInTransit = [f];
		const owned: Record<number, unknown> = {};
		const model = {
			mainPlayer,
			gameOptions: { gameSpeed: GameSpeed.FASTEST },
			clientPlanets,
			mainPlayerOwnedPlanets: owned
		} as unknown as ClientModelData;
		const find = vi.spyOn(model.clientPlanets, 'find');
		const setArrivalDelay = vi.spyOn(FleetMotion.prototype, 'setArrivalDelay');
		const d = new DrawnFleet(f, model);
		const lastDelay = () => setArrivalDelay.mock.calls.at(-1)![0];
		return { d, f, model, owned, find, lastDelay };
	}

	it('scans the planets once, not on every update', () => {
		const { d, f, model, find } = setup([
			{ id: 3, boundingHexMidPoint: { x: 100, y: 0 } },
			{ id: 7, boundingHexMidPoint: { x: 300, y: 0 } }
		]);
		for (let i = 0; i < 20; i++) d.update(model, f);
		expect(find).toHaveBeenCalledTimes(1);
	});

	it('sees a destination captured mid-flight without a new scan', () => {
		const { d, f, model, owned, find, lastDelay } = setup([
			{ id: 7, boundingHexMidPoint: { x: 300, y: 0 } }
		]);
		// Not owned: the arrival is eased
		expect(lastDelay()).toBeGreaterThan(0);
		owned[7] = {};
		d.update(model, f);
		// Owned: the client lands it itself
		expect(lastDelay()).toBe(0);
		expect(find).toHaveBeenCalledTimes(1);
	});

	it('looks an unknown destination up again on the next update', () => {
		const planets: { id: number; boundingHexMidPoint: { x: number; y: number } }[] = [];
		const { d, f, model, find, lastDelay } = setup(planets);
		expect(lastDelay()).toBe(0);
		d.update(model, f);
		expect(find).toHaveBeenCalledTimes(2);
		planets.push({ id: 7, boundingHexMidPoint: { x: 300, y: 0 } });
		d.update(model, f);
		expect(lastDelay()).toBeGreaterThan(0);
		d.update(model, f);
		expect(find).toHaveBeenCalledTimes(3);
	});
});
