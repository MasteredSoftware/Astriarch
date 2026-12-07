import { describe, it, expect } from 'vitest';
import type { FleetData } from 'astriarch-engine';
import {
	Fleet,
	GameController,
	GameSpeed,
	MS_PER_TICK,
	Player,
	PlayerType,
	ResearchType,
	playerColors
} from 'astriarch-engine';
import {
	ARRIVAL_TAIL,
	CATCH_UP_SLOW_FACTOR,
	FleetMotion,
	MAX_EXTRAPOLATION_MS,
	MIN_ARRIVAL_WINDOW_MS,
	arrivalRemaining,
	fleetParsecsPerMs,
	shouldRunFleetAnimation
} from './fleetMotion';

// 0.001 parsecs per ms = 0.2 parsecs per tick, easy to reason about
const SPEED = 0.001;

describe('FleetMotion', () => {
	it('has no position before the first record', () => {
		const motion = new FleetMotion();
		expect(motion.parsecsAt(0)).toBeNull();
		expect(motion.isMoving(0)).toBe(false);
	});

	it('extrapolates linearly at the given speed', () => {
		const motion = new FleetMotion();
		motion.record(5, SPEED, 1000);
		expect(motion.parsecsAt(1000)).toBe(5);
		expect(motion.parsecsAt(1100)).toBeCloseTo(4.9);
		expect(motion.parsecsAt(1000 + MS_PER_TICK)).toBeCloseTo(4.8);
	});

	it('never extrapolates before the anchor time', () => {
		const motion = new FleetMotion();
		motion.record(5, SPEED, 1000);
		expect(motion.parsecsAt(900)).toBe(5);
	});

	it('stops extrapolating at MAX_EXTRAPOLATION_MS', () => {
		const motion = new FleetMotion();
		motion.record(5, SPEED, 1000);
		const capped = 5 - SPEED * MAX_EXTRAPOLATION_MS;
		expect(motion.parsecsAt(1000 + MAX_EXTRAPOLATION_MS)).toBeCloseTo(capped);
		expect(motion.parsecsAt(1000 + MAX_EXTRAPOLATION_MS * 10)).toBeCloseTo(capped);
	});

	it('never goes below 0', () => {
		const motion = new FleetMotion();
		motion.record(0.05, SPEED, 0);
		expect(motion.parsecsAt(MAX_EXTRAPOLATION_MS)).toBe(0);
	});

	it('re-anchors on a server sync between ticks without changing the speed', () => {
		const motion = new FleetMotion();
		motion.record(5, SPEED, 0);
		// A sync lands 150ms after the tick, slightly ahead of the client
		motion.record(4.84, SPEED, 150);
		expect(motion.parsecsAt(150)).toBe(4.84);
		// 50ms later it has moved at the engine speed, not (5 - 4.84) / 150ms
		expect(motion.parsecsAt(200)).toBeCloseTo(4.79);
	});

	it('does not re-anchor on a repeat of the same distance', () => {
		const motion = new FleetMotion();
		motion.record(5, SPEED, 0);
		motion.record(5, SPEED, 100);
		expect(motion.parsecsAt(100)).toBeCloseTo(4.9);
		expect(motion.isMoving(MAX_EXTRAPOLATION_MS)).toBe(false);
	});

	it('stops moving after a pause and starts again on the next record, with no speed spike', () => {
		const motion = new FleetMotion();
		motion.record(5, SPEED, 0);
		expect(motion.isMoving(MAX_EXTRAPOLATION_MS - 1)).toBe(true);
		expect(motion.isMoving(MAX_EXTRAPOLATION_MS)).toBe(false);

		// Resume 10s later: the first tick moves the fleet one tick's worth
		motion.record(4.8, SPEED, 10_000);
		expect(motion.isMoving(10_000)).toBe(true);
		expect(motion.parsecsAt(10_000 + MS_PER_TICK)).toBeCloseTo(4.6);
	});

	it('does not move without distance left or without a speed', () => {
		const arrived = new FleetMotion();
		arrived.record(0, SPEED, 0);
		expect(arrived.isMoving(0)).toBe(false);

		const stalled = new FleetMotion();
		stalled.record(5, 0, 0);
		expect(stalled.isMoving(0)).toBe(false);
		expect(stalled.parsecsAt(100)).toBe(5);
	});

	it('forgets its position when the distance becomes unknown', () => {
		const motion = new FleetMotion();
		motion.record(5, SPEED, 0);
		motion.record(null, SPEED, 50);
		expect(motion.parsecsAt(50)).toBeNull();
		expect(motion.isMoving(50)).toBe(false);
	});
});

describe('FleetMotion when the game speed changes', () => {
	it('a tick at the new speed keeps the fleet where it was drawn', () => {
		const motion = new FleetMotion();
		motion.record(10, SPEED, 0);
		const drawnBefore = motion.drawnParsecsAt(MS_PER_TICK)!;
		// The tick that switches speed: the model ran at the old speed up to it
		const modelAtTick = 10 - SPEED * MS_PER_TICK;
		motion.record(modelAtTick, SPEED / 2, MS_PER_TICK);
		expect(motion.drawnParsecsAt(MS_PER_TICK)).toBeCloseTo(drawnBefore, 12);
		expect(motion.drawnParsecsAt(MS_PER_TICK + 100)).toBeCloseTo(
			modelAtTick - (SPEED / 2) * 100,
			12
		);
	});

	it('a speed change without a new position re-anchors at the old speed', () => {
		const motion = new FleetMotion();
		motion.record(10, SPEED, 0);
		motion.record(10, SPEED / 2, 100);
		// 100ms at the old speed, then the new speed from there
		expect(motion.drawnParsecsAt(100)).toBeCloseTo(10 - SPEED * 100, 12);
		expect(motion.drawnParsecsAt(150)).toBeCloseTo(10 - SPEED * 100 - (SPEED / 2) * 50, 12);
	});

	it('never draws the fleet moving back across a slowdown', () => {
		const motion = new FleetMotion();
		motion.record(10, SPEED, 0);
		let last = motion.drawnParsecsAt(0)!;
		const check = (t: number) => {
			const at = motion.drawnParsecsAt(t)!;
			expect(at).toBeLessThanOrEqual(last + 1e-12);
			last = at;
		};
		for (let t = 10; t <= 150; t += 10) check(t);
		motion.record(10 - SPEED * 150, SPEED / 4, 150);
		for (let t = 150; t <= 400; t += 10) check(t);
	});
});

describe('FleetMotion.parsecsBeforeNextTick', () => {
	it('is the speed over MS_PER_TICK from the model position', () => {
		const motion = new FleetMotion();
		motion.record(5, SPEED, 0);
		expect(motion.parsecsBeforeNextTick(5)).toBeCloseTo(SPEED * MS_PER_TICK);
		// It matches how far parsecsAt() gets when the next tick is due
		expect(5 - (motion.parsecsAt(MS_PER_TICK) ?? 0)).toBeCloseTo(motion.parsecsBeforeNextTick(5));
	});

	it('is one tick, not MAX_EXTRAPOLATION_MS: the next tick resets the drawn position', () => {
		const motion = new FleetMotion();
		motion.record(5, SPEED, 0);
		expect(MAX_EXTRAPOLATION_MS).toBeGreaterThan(MS_PER_TICK);
		expect(motion.parsecsBeforeNextTick(5)).toBeLessThan(SPEED * MAX_EXTRAPOLATION_MS);
	});

	it('shrinks by what was already drawn this tick', () => {
		const motion = new FleetMotion();
		motion.record(5, SPEED, 0);
		const drawnAt120 = motion.parsecsAt(120) ?? 0;
		expect(motion.parsecsBeforeNextTick(drawnAt120)).toBeCloseTo(SPEED * (MS_PER_TICK - 120));
	});

	it('is 0 once the drawn position reached or passed the next-tick position', () => {
		const motion = new FleetMotion();
		motion.record(5, SPEED, 0);
		expect(motion.parsecsBeforeNextTick(motion.parsecsAt(MS_PER_TICK) ?? 0)).toBeCloseTo(0);
		// A late tick: extrapolation went on past MS_PER_TICK
		expect(motion.parsecsBeforeNextTick(motion.parsecsAt(MAX_EXTRAPOLATION_MS) ?? 0)).toBe(0);
	});

	it('is the distance left when that is shorter', () => {
		const motion = new FleetMotion();
		motion.record(0.05, SPEED, 0);
		expect(motion.parsecsBeforeNextTick(0.05)).toBe(0.05);
	});

	it('is 0 when the position is unknown', () => {
		const motion = new FleetMotion();
		expect(motion.parsecsBeforeNextTick(5)).toBe(0);
		motion.record(5, SPEED, 0);
		motion.record(null, SPEED, 50);
		expect(motion.parsecsBeforeNextTick(5)).toBe(0);
	});
});

describe('arrivalRemaining', () => {
	it('starts at 1 and falls at a constant rate until the tail', () => {
		expect(arrivalRemaining(-1)).toBe(1);
		expect(arrivalRemaining(0)).toBe(1);
		expect(arrivalRemaining(0.5)).toBeCloseTo(0.5);
		expect(arrivalRemaining(1 - ARRIVAL_TAIL)).toBeCloseTo(ARRIVAL_TAIL);
	});

	it('joins the tail without a jump or a change of speed', () => {
		const join = 1 - ARRIVAL_TAIL;
		const h = 1e-6;
		expect(arrivalRemaining(join + h)).toBeCloseTo(arrivalRemaining(join), 5);
		const slopeBefore = (arrivalRemaining(join) - arrivalRemaining(join - h)) / h;
		const slopeAfter = (arrivalRemaining(join + h) - arrivalRemaining(join)) / h;
		expect(slopeAfter).toBeCloseTo(slopeBefore, 3);
	});

	it('keeps decreasing and never reaches 0', () => {
		let prev = arrivalRemaining(0);
		for (let p = 0.05; p < 5; p += 0.05) {
			const r = arrivalRemaining(p);
			expect(r).toBeLessThan(prev);
			expect(r).toBeGreaterThan(0);
			prev = r;
		}
		// Close at the expected resolution, within a tenth of the window
		expect(arrivalRemaining(1)).toBeLessThan(0.1);
	});
});

describe('FleetMotion arrival easing', () => {
	// 5 parsecs at SPEED: the model arrives at 5000ms
	const ARRIVAL = 5000;
	const DELAY = 400;
	const WINDOW = Math.max(MIN_ARRIVAL_WINDOW_MS, 4 * DELAY);

	/** Records the model the way the game loop does: a tick every MS_PER_TICK until `until`. */
	function ticked(until: number, delay = DELAY): FleetMotion {
		const motion = new FleetMotion();
		motion.setArrivalDelay(delay, 0);
		for (let t = 0; t <= until; t += MS_PER_TICK) {
			// The engine stops a fleet awaiting resolution at (or just past) 0
			motion.record(Math.max(0, 5 - SPEED * t), SPEED, t);
		}
		return motion;
	}

	it('draws the model position without a delay, and before the arrival window', () => {
		const none = ticked(4800, 0);
		expect(none.drawnParsecsAt(4900)).toBe(none.parsecsAt(4900));
		const eased = ticked(2000);
		expect(eased.drawnParsecsAt(2100)).toBe(eased.parsecsAt(2100));
	});

	it('slows down in the arrival window, starting from the model position', () => {
		const start = ARRIVAL - WINDOW;
		const motion = ticked(start);
		expect(motion.drawnParsecsAt(start)).toBeCloseTo(motion.parsecsAt(start)!);
		const later = ticked(start + 1000);
		const drawn = later.drawnParsecsAt(start + 1000)!;
		expect(drawn).toBeGreaterThan(later.parsecsAt(start + 1000)!);
		// Constant speed W / (W + delay) of the model's
		expect((motion.drawnParsecsAt(start)! - drawn) / (SPEED * 1000)).toBeCloseTo(
			WINDOW / (WINDOW + DELAY)
		);
	});

	it('is still short of the destination, and moving, when the model arrives', () => {
		const motion = ticked(ARRIVAL + 400);
		const atArrival = motion.drawnParsecsAt(ARRIVAL)!;
		expect(atArrival).toBeGreaterThan(0);
		expect(motion.isMoving(ARRIVAL + 400)).toBe(true);
		expect(motion.drawnParsecsAt(ARRIVAL + 400)!).toBeLessThan(atArrival);
	});

	it('is within a tenth of the window distance at the expected resolution', () => {
		const motion = ticked(ARRIVAL + DELAY);
		expect(motion.drawnParsecsAt(ARRIVAL + DELAY)!).toBeLessThan(0.1 * WINDOW * SPEED);
	});

	it('never moves backwards', () => {
		const motion = ticked(ARRIVAL + 3000);
		let prev = Infinity;
		for (let t = ARRIVAL - WINDOW - 500; t <= ARRIVAL + 3000; t += 16) {
			const fresh = ticked(Math.floor(t / MS_PER_TICK) * MS_PER_TICK);
			const d = fresh.drawnParsecsAt(t)!;
			expect(d).toBeLessThanOrEqual(prev + 1e-9);
			prev = d;
		}
		expect(motion.drawnParsecsAt(ARRIVAL + 3000)!).toBeGreaterThan(0);
	});

	it('stops easing in when ticks stop (game paused)', () => {
		const motion = ticked(ARRIVAL + 400);
		expect(motion.isMoving(ARRIVAL + 400 + MAX_EXTRAPOLATION_MS)).toBe(false);
	});

	it('keeps the delay once the window has started', () => {
		const motion = ticked(ARRIVAL - 200);
		const before = motion.drawnParsecsAt(ARRIVAL - 100);
		motion.setArrivalDelay(DELAY * 3, ARRIVAL - 100);
		expect(motion.drawnParsecsAt(ARRIVAL - 100)).toBe(before);
	});

	it('takes a new delay before the window starts', () => {
		const motion = ticked(1000);
		motion.setArrivalDelay(DELAY * 2, 1000);
		for (let t = 1000 + MS_PER_TICK; t <= ARRIVAL; t += MS_PER_TICK) {
			motion.record(Math.max(0, 5 - SPEED * t), SPEED, t);
		}
		expect(motion.drawnParsecsAt(ARRIVAL)).toBeCloseTo(
			ticked(ARRIVAL, DELAY * 2).drawnParsecsAt(ARRIVAL)!
		);
		expect(motion.drawnParsecsAt(ARRIVAL)!).toBeGreaterThan(
			ticked(ARRIVAL).drawnParsecsAt(ARRIVAL)!
		);
	});

	it('lets parsecsBeforeNextTick see the creep while awaiting resolution', () => {
		const motion = ticked(ARRIVAL + 200);
		const drawn = motion.drawnParsecsAt(ARRIVAL + 200)!;
		expect(motion.parsecsBeforeNextTick(drawn)).toBeGreaterThan(0);
	});
});

describe('FleetMotion takeoff', () => {
	// A 5 parsec route at SPEED: 5000ms of flight
	const ROUTE = 5;

	/** Records ticks of a model at `parsecsAt(t)` every MS_PER_TICK from `from` to `until`. */
	function tick(
		motion: FleetMotion,
		parsecsAt: (t: number) => number,
		from: number,
		until: number
	) {
		for (let t = from; t <= until; t += MS_PER_TICK) motion.record(parsecsAt(t), SPEED, t, ROUTE);
	}

	it('starts the launch lead at half speed, not at rest', () => {
		const motion = new FleetMotion();
		motion.record(ROUTE, SPEED, 0, ROUTE);
		motion.setLaunchLead(200, 0);
		const moved = ROUTE - motion.drawnParsecsAt(20)!;
		expect(moved / (SPEED * 20)).toBeGreaterThan(0.45);
		expect(moved / (SPEED * 20)).toBeLessThan(0.55);
	});

	it('never draws a fleet behind the start of its route', () => {
		const motion = new FleetMotion();
		motion.record(ROUTE + 0.5, SPEED, 0, ROUTE);
		expect(motion.drawnParsecsAt(0)).toBe(ROUTE);
	});

	it('takes off at once, slower, when first recorded behind the start (the server launches later)', () => {
		// The server's clock is 1500ms ahead: its fleet leaves 1500ms after the client's would
		const motion = new FleetMotion();
		const model = (t: number) => ROUTE + 1.5 - SPEED * t;
		motion.record(model(0), SPEED, 0, ROUTE);
		expect(motion.drawnParsecsAt(0)).toBe(ROUTE);
		// At CATCH_UP_SLOW_FACTOR of its speed until the model catches up, 1500 / (1 - 0.5) ms later
		const slow = (t: number) => ROUTE - CATCH_UP_SLOW_FACTOR * SPEED * t;
		expect(motion.drawnParsecsAt(100)).toBeCloseTo(slow(100));
		tick(motion, model, 200, 1000);
		expect(motion.drawnParsecsAt(1000)).toBeCloseTo(slow(1000));
		tick(motion, model, 1200, 2000);
		expect(motion.drawnParsecsAt(2000)).toBeCloseTo(slow(2000));
		tick(motion, model, 2200, 3200);
		expect(motion.drawnParsecsAt(3200)).toBeCloseTo(model(3200));
	});

	it('keeps moving, slower, when a server sync moves the model far behind it (never jumps back)', () => {
		const motion = new FleetMotion();
		tick(motion, (t) => ROUTE - SPEED * t, 0, 400);
		const drawn = motion.drawnParsecsAt(400)!;
		// 3000ms of flight back, past the start of the route
		const model = (t: number) => ROUTE - SPEED * 400 + 3 - SPEED * (t - 400);
		motion.record(model(400), SPEED, 400, ROUTE);
		expect(motion.drawnParsecsAt(400)).toBeCloseTo(drawn);
		tick(motion, model, 600, 1000);
		expect(motion.drawnParsecsAt(1000)).toBeCloseTo(drawn - CATCH_UP_SLOW_FACTOR * SPEED * 600);
	});

	it('draws a large forward correction at once (a resync after a stall)', () => {
		const motion = new FleetMotion();
		tick(motion, (t) => ROUTE - SPEED * t, 0, 200);
		motion.record(ROUTE - SPEED * 200 - 3, SPEED, 200, ROUTE);
		expect(motion.drawnParsecsAt(200)).toBeCloseTo(ROUTE - SPEED * 200 - 3);
	});
});

describe('FleetMotion when ticks stop or the arrival delay changes', () => {
	// A 5 parsec route at SPEED: 5000ms of flight
	const ROUTE = 5;
	const ARRIVAL = 5000;
	const flown = (t: number) => ROUTE - SPEED * t;

	function tick(
		motion: FleetMotion,
		parsecsAt: (t: number) => number,
		from: number,
		until: number
	) {
		for (let t = from; t <= until; t += MS_PER_TICK) {
			motion.record(Math.max(0, parsecsAt(t)), SPEED, t, ROUTE);
		}
	}

	/**
	 * Draws the fleet every 8ms from `from` to `until`, recording the model on each
	 * tick of `parsecsAt` (none if null), and checks it never moves back.
	 */
	function expectNeverBack(
		motion: FleetMotion,
		from: number,
		until: number,
		parsecsAt: ((t: number) => number) | null = null
	) {
		let prev = motion.drawnParsecsAt(from)!;
		for (let t = from; t <= until; t += 8) {
			if (parsecsAt && t > from && t % MS_PER_TICK === 0) {
				motion.record(Math.max(0, parsecsAt(t)), SPEED, t, ROUTE);
			}
			const d = motion.drawnParsecsAt(t)!;
			expect(d).toBeLessThanOrEqual(prev + 1e-9);
			prev = d;
		}
	}

	it('holds a launch lead still when ticks stop', () => {
		const motion = new FleetMotion();
		motion.record(ROUTE, SPEED, 0, ROUTE);
		motion.setLaunchLead(200, 0);
		tick(motion, flown, MS_PER_TICK, 400);
		expectNeverBack(motion, 400, 5000);
		expect(motion.isMoving(400 + MAX_EXTRAPOLATION_MS + 1)).toBe(false);
	});

	it('holds a backward correction still when ticks stop', () => {
		const motion = new FleetMotion();
		tick(motion, flown, 0, 400);
		// A server sync moves the model 3000ms of flight back
		const model = (t: number) => flown(t) + 3;
		tick(motion, model, 400, 1000);
		expectNeverBack(motion, 1000, 5000);
		expect(motion.isMoving(1000 + MAX_EXTRAPOLATION_MS + 1)).toBe(false);
	});

	it('continues where it stopped when ticks resume, with no jump back', () => {
		const motion = new FleetMotion();
		motion.record(ROUTE, SPEED, 0, ROUTE);
		motion.setLaunchLead(200, 0);
		tick(motion, flown, MS_PER_TICK, 400);
		const stalled = motion.drawnParsecsAt(5000)!;
		// The model resumes where extrapolation stopped
		const resumed = (t: number) => flown(400 + MAX_EXTRAPOLATION_MS + (t - 5000));
		motion.record(resumed(5000), SPEED, 5000, ROUTE);
		expect(motion.drawnParsecsAt(5000)!).toBeLessThanOrEqual(stalled + 1e-9);
		expectNeverBack(motion, 5000, 5400, resumed);
		// The lead goes on growing from where it stopped: close to full speed, not slowed
		expect(stalled - motion.drawnParsecsAt(5100)!).toBeGreaterThan(0.85 * SPEED * 100);
	});

	describe('setArrivalDelay', () => {
		/** Ticks every MS_PER_TICK from 0 to `until`, with a first delay of `delay`. */
		function ticked(until: number, delay: number): FleetMotion {
			const motion = new FleetMotion();
			motion.setArrivalDelay(delay, 0);
			tick(motion, flown, 0, until);
			return motion;
		}

		it('rejects a larger delay whose window would already have started', () => {
			// 400ms: the window starts at 3400. 500ms: it would have started at 3000.
			const motion = ticked(ARRIVAL - 1800, 400);
			const before = motion.drawnParsecsAt(ARRIVAL - 1700)!;
			motion.setArrivalDelay(500, ARRIVAL - 1700);
			expect(motion.drawnParsecsAt(ARRIVAL - 1700)!).toBeLessThanOrEqual(before + 1e-9);
			expectNeverBack(motion, ARRIVAL - 1700, ARRIVAL + 1000, flown);
		});

		it('rejects a delay after none once its window would have started (destination lost mid-flight)', () => {
			const motion = ticked(ARRIVAL - 600, 0);
			const before = motion.drawnParsecsAt(ARRIVAL - 500)!;
			motion.setArrivalDelay(400, ARRIVAL - 500);
			expect(motion.drawnParsecsAt(ARRIVAL - 500)!).toBeLessThanOrEqual(before + 1e-9);
			expectNeverBack(motion, ARRIVAL - 500, ARRIVAL + 1000, flown);
		});

		it('takes the first delay even inside its window, so a short flight still eases in', () => {
			const motion = new FleetMotion();
			motion.record(0.5, SPEED, 0, ROUTE);
			motion.setArrivalDelay(400, 0);
			expect(motion.drawnParsecsAt(100)!).toBeGreaterThan(motion.parsecsAt(100)!);
		});
	});
});

describe('shouldRunFleetAnimation', () => {
	const fleet = (visible: boolean) => ({
		calls: [] as [number, number][],
		canMoveVisibly(now: number, minLayerPx: number) {
			this.calls.push([now, minLayerPx]);
			return visible;
		}
	});

	it('is false without fleets', () => {
		expect(shouldRunFleetAnimation([], 0, 0.5)).toBe(false);
	});

	it('is true only if some fleet can move visibly', () => {
		expect(shouldRunFleetAnimation([fleet(false), fleet(false)], 0, 0.5)).toBe(false);
		expect(shouldRunFleetAnimation([fleet(false), fleet(true)], 0, 0.5)).toBe(true);
	});

	it('asks each fleet with the given time and threshold', () => {
		const a = fleet(false);
		shouldRunFleetAnimation([a], 123, 0.25);
		expect(a.calls).toEqual([[123, 0.25]]);
	});

	it('accepts a Map iterator', () => {
		const fleets = new Map([[1, fleet(true)]]);
		expect(shouldRunFleetAnimation(fleets.values(), 0, 0.5)).toBe(true);
	});
});

describe('fleetParsecsPerMs', () => {
	function travelingFleet(): FleetData {
		return {
			id: 1,
			starships: [],
			locationHexMidPoint: null,
			travelingFromHexMidPoint: { x: 0, y: 0 },
			destinationHexMidPoint: { x: 100, y: 0 },
			parsecsToDestination: 5,
			totalTravelDistance: 5
		};
	}

	const speeds = [
		GameSpeed.SLOWEST,
		GameSpeed.SLOW,
		GameSpeed.NORMAL,
		GameSpeed.FAST,
		GameSpeed.FASTEST
	];

	it.each(speeds)(
		'matches the distance Fleet.moveFleet covers in one tick (game speed %s)',
		(gameSpeed) => {
			const owner = Player.constructPlayer('p1', PlayerType.Human, 'P1', playerColors[0]!);
			const fleet = travelingFleet();
			const cyclesPerTick = MS_PER_TICK / GameController.GAME_SPEED_MS_PER_CYCLE[gameSpeed];
			Fleet.moveFleet(fleet, owner, cyclesPerTick);

			expect(fleetParsecsPerMs(owner, gameSpeed) * MS_PER_TICK).toBeCloseTo(
				5 - (fleet.parsecsToDestination ?? 0),
				10
			);
		}
	);

	it('follows propulsion research', () => {
		const owner = Player.constructPlayer('p1', PlayerType.Human, 'P1', playerColors[0]!);
		const base = fleetParsecsPerMs(owner, GameSpeed.NORMAL);
		owner.research.researchProgressByType[ResearchType.PROPULSION_IMPROVEMENT].data.percent = 1.5;
		expect(fleetParsecsPerMs(owner, GameSpeed.NORMAL)).toBeCloseTo(base * 1.5);
	});
});
