import { describe, it, expect } from 'vitest';
import { GALAXY_HEIGHT, GALAXY_WIDTH } from 'astriarch-engine';
import {
	COMPACT_INSETS,
	FULL_INSETS,
	HOME_VIEW_MAX_SCALE,
	HOME_VIEW_MIN_SCALE,
	PLANET_EXTENT,
	homeView,
	type Insets
} from './homeView';

const W = GALAXY_WIDTH / 2;
const H = GALAXY_HEIGHT / 2;
const QUADRANTS = [
	{ x: 0, y: 0, width: W, height: H },
	{ x: W, y: 0, width: W, height: H },
	{ x: W, y: H, width: W, height: H },
	{ x: 0, y: H, width: W, height: H }
];
/** Planets near the corners of a quadrant, home first. */
const planetsIn = (q: { x: number; y: number }) => [
	{ x: q.x + 72, y: q.y + 40 },
	{ x: q.x + 72, y: q.y + 200 },
	{ x: q.x + 275, y: q.y + 40 },
	{ x: q.x + 275, y: q.y + 200 }
];
const ALL_PLANETS = QUADRANTS.flatMap(planetsIn);

const PHONE = { width: 363, height: 327 };
const LAPTOP = { width: 912, height: 860 };

function viewFor(stage: { width: number; height: number }, insets: Insets, q: number) {
	const planets = planetsIn(QUADRANTS[q]!);
	const view = homeView(stage, insets, QUADRANTS, ALL_PLANETS, planets[0]!)!;
	const onStage = planets.map((p) => ({
		x: view.position.x + p.x * view.scale,
		y: view.position.y + p.y * view.scale
	}));
	return { view, onStage };
}

describe('homeView', () => {
	it.each([0, 1, 2, 3])('shows every planet of quadrant %i clear of the overlays', (q) => {
		for (const [stage, insets] of [
			[LAPTOP, FULL_INSETS],
			[{ width: 1320, height: 1000 }, FULL_INSETS],
			[PHONE, COMPACT_INSETS]
		] as const) {
			const { view, onStage } = viewFor(stage, insets, q);
			const extent = PLANET_EXTENT * view.scale - 0.001;
			for (const p of onStage) {
				expect(p.x).toBeGreaterThanOrEqual(insets.left + extent);
				expect(p.x).toBeLessThanOrEqual(stage.width - insets.right - extent);
				expect(p.y).toBeGreaterThanOrEqual(insets.top + extent);
				expect(p.y).toBeLessThanOrEqual(stage.height - insets.bottom - extent);
			}
		}
	});

	it('is about 200% on a laptop', () => {
		expect(viewFor(LAPTOP, FULL_INSETS, 0).view.scale).toBeCloseTo(912 / W);
	});

	it('stops zooming in on a very large stage', () => {
		const { view } = viewFor({ width: 3000, height: 2000 }, FULL_INSETS, 0);
		expect(view.scale).toBe(HOME_VIEW_MAX_SCALE);
	});

	it.each([0, 1, 2, 3])('keeps home of quadrant %i in the clear on a tiny stage', (q) => {
		const stage = { width: 288, height: 220 };
		const { view, onStage } = viewFor(stage, COMPACT_INSETS, q);
		expect(view.scale).toBe(HOME_VIEW_MIN_SCALE);
		const home = onStage[0]!;
		expect(home.y).toBeGreaterThan(COMPACT_INSETS.top);
		expect(home.y).toBeLessThan(stage.height - COMPACT_INSETS.bottom);
		// The whole planet is between the two corner panels, or below them
		const { top, left, right, cornerWidth, cornerHeight } = COMPACT_INSETS;
		const extent = PLANET_EXTENT * view.scale - 0.001;
		const belowCorners = home.y - extent >= top + cornerHeight;
		const betweenCorners =
			home.x - extent >= left + cornerWidth && home.x + extent <= stage.width - right - cornerWidth;
		expect(belowCorners || betweenCorners, 'home clear of the corner panels').toBe(true);
	});

	it('is null when no quadrant holds the home planet', () => {
		expect(homeView(LAPTOP, FULL_INSETS, QUADRANTS, [], { x: -5, y: 0 })).toBeNull();
	});
});
