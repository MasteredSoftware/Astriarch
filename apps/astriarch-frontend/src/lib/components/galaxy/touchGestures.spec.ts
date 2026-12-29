import { describe, it, expect } from 'vitest';
import { TapTracker, nearestWithin, pinchView, planetForTap, TAP_SLOP_PX } from './touchGestures';

describe('TapTracker', () => {
	it('counts a press released where it went down as a tap', () => {
		const t = new TapTracker();
		t.down(1, { x: 10, y: 10 }, 'mouse');
		t.move(1, { x: 12, y: 11 });
		t.up(1);
		expect(t.wasTap()).toBe(true);
	});

	it('does not count a drag past the slop as a tap', () => {
		const t = new TapTracker();
		t.down(1, { x: 10, y: 10 }, 'mouse');
		t.move(1, { x: 10 + TAP_SLOP_PX.mouse + 1, y: 10 });
		t.move(1, { x: 10, y: 10 }); // back where it started: still a pan
		t.up(1);
		expect(t.wasTap()).toBe(false);
	});

	it('allows a finger more slop than a mouse', () => {
		const t = new TapTracker();
		t.down(1, { x: 0, y: 0 }, 'touch');
		t.move(1, { x: 8, y: 0 });
		t.up(1);
		expect(t.wasTap()).toBe(true);
	});

	it('does not count a pinch as a tap, even once one finger lifts', () => {
		const t = new TapTracker();
		t.down(1, { x: 0, y: 0 }, 'touch');
		t.down(2, { x: 50, y: 0 }, 'touch', false);
		t.up(2);
		expect(t.wasTap()).toBe(true); // not over yet: the last result stands
		t.up(1);
		expect(t.wasTap()).toBe(false);
	});

	it('starts fresh with the next press', () => {
		const t = new TapTracker();
		t.down(1, { x: 0, y: 0 }, 'touch');
		t.move(1, { x: 40, y: 0 });
		t.up(1);
		t.down(2, { x: 5, y: 5 }, 'touch');
		t.up(2);
		expect(t.wasTap()).toBe(true);
	});

	it('starts a new gesture on a primary press even if a release was missed', () => {
		const t = new TapTracker();
		t.down(1, { x: 0, y: 0 }, 'mouse');
		// no up for pointer 1
		t.down(1, { x: 100, y: 100 }, 'mouse');
		t.up(1);
		expect(t.wasTap()).toBe(true);
	});

	it('ignores the release of a pointer it never saw go down', () => {
		const t = new TapTracker();
		t.down(1, { x: 0, y: 0 }, 'mouse');
		t.move(1, { x: 30, y: 0 });
		t.up(1);
		t.up(7);
		expect(t.wasTap()).toBe(false);
	});
});

describe('pinchView', () => {
	const start = { scale: 1, position: { x: 0, y: 0 } };

	it('zooms about the fingers, keeping the point under them in place', () => {
		const view = pinchView(
			start,
			[
				{ x: 90, y: 100 },
				{ x: 110, y: 100 }
			],
			[
				{ x: 80, y: 100 },
				{ x: 120, y: 100 }
			],
			0.3,
			3
		);
		expect(view.scale).toBe(2);
		// Galaxy point (100, 100) stays at screen (100, 100)
		expect(view.position.x + 100 * view.scale).toBeCloseTo(100);
		expect(view.position.y + 100 * view.scale).toBeCloseTo(100);
	});

	it('pans when both fingers move together', () => {
		const view = pinchView(
			start,
			[
				{ x: 0, y: 0 },
				{ x: 20, y: 0 }
			],
			[
				{ x: 30, y: 40 },
				{ x: 50, y: 40 }
			],
			0.3,
			3
		);
		expect(view).toEqual({ scale: 1, position: { x: 30, y: 40 } });
	});

	it('clamps the scale', () => {
		const view = pinchView(
			{ scale: 2, position: { x: 0, y: 0 } },
			[
				{ x: 0, y: 0 },
				{ x: 10, y: 0 }
			],
			[
				{ x: 0, y: 0 },
				{ x: 100, y: 0 }
			],
			0.3,
			3
		);
		expect(view.scale).toBe(3);
	});

	it('keeps the scale when the fingers start on the same spot', () => {
		const p = { x: 5, y: 5 };
		expect(pinchView(start, [p, p], [p, { x: 9, y: 5 }], 0.3, 3).scale).toBe(1);
	});
});

describe('nearestWithin', () => {
	const planets = [
		{ id: 1, point: { x: 0, y: 0 } },
		{ id: 2, point: { x: 30, y: 0 } }
	];

	it('picks the nearest item inside the radius', () => {
		expect(nearestWithin(planets, { x: 20, y: 0 }, 24)?.id).toBe(2);
	});

	it('returns null when nothing is close enough', () => {
		expect(nearestWithin(planets, { x: 15, y: 40 }, 24)).toBeNull();
	});
});

describe('planetForTap', () => {
	// An edge planet at the origin; the grid ends 10 units to its left
	const edge = { planet: 'edge', point: { x: 0, y: 0 } };
	const far = { planet: 'far', point: { x: 100, y: 0 } };
	const candidates = [edge, far];

	it('selects the planet in the tapped hex, for any pointer', () => {
		for (const pointerType of ['mouse', 'touch', 'pen']) {
			expect(planetForTap('inHex', pointerType, candidates, { x: 50, y: 0 }, 24)).toBe('inHex');
		}
	});

	it('selects the nearest planet for a touch on an empty hex', () => {
		expect(planetForTap(null, 'touch', candidates, { x: 20, y: 0 }, 24)).toBe('edge');
	});

	it('selects an edge planet for a touch just off the grid (no hex at all)', () => {
		// 12 units left of the edge planet: past the grid's edge, within reach
		expect(planetForTap(null, 'touch', candidates, { x: -12, y: 0 }, 24)).toBe('edge');
		expect(planetForTap(null, 'pen', candidates, { x: -12, y: 0 }, 24)).toBe('edge');
	});

	it('selects nothing for a touch out of reach', () => {
		expect(planetForTap(null, 'touch', candidates, { x: -40, y: 0 }, 24)).toBeNull();
	});

	it('never reaches for a mouse click: an empty hex or off the grid selects nothing', () => {
		expect(planetForTap(null, 'mouse', candidates, { x: -12, y: 0 }, 24)).toBeNull();
		expect(planetForTap(null, 'mouse', candidates, { x: 20, y: 0 }, 24)).toBeNull();
	});
});
