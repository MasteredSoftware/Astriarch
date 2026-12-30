import { describe, it, expect } from 'vitest';
import { GALAXY_HEIGHT, GALAXY_WIDTH } from 'astriarch-engine';
import {
	HOME_VIEW_MAX_SCALE,
	HOME_VIEW_MIN_SCALE,
	PLANET_EXTENT,
	compactInsets,
	fullInsets,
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
			[LAPTOP, fullInsets(1)],
			[{ width: 1320, height: 1000 }, fullInsets(1)],
			[PHONE, compactInsets(1)]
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
		expect(viewFor(LAPTOP, fullInsets(1), 0).view.scale).toBeCloseTo(912 / W);
	});

	it('stops zooming in on a very large stage', () => {
		const { view } = viewFor({ width: 3000, height: 2000 }, fullInsets(1), 0);
		expect(view.scale).toBe(HOME_VIEW_MAX_SCALE);
	});

	it.each([1, 2, 3].flatMap((buttons) => [0, 1, 2, 3].map((q) => [q, buttons] as const)))(
		'keeps home of quadrant %i in the clear on a tiny stage with %i task buttons',
		(q, buttons) => {
			const stage = { width: 288, height: 220 };
			const insets = compactInsets(buttons);
			const { view, onStage } = viewFor(stage, insets, q);
			expect(view.scale).toBe(HOME_VIEW_MIN_SCALE);
			const home = onStage[0]!;
			expect(home.y).toBeGreaterThan(insets.top);
			expect(home.y).toBeLessThan(stage.height - insets.bottom);
			// The whole planet is between the two corner panels, or below them
			const { top, left, right, cornerLeft, cornerRight, cornerHeight } = insets;
			const extent = PLANET_EXTENT * view.scale - 0.001;
			const belowCorners = home.y - extent >= top + cornerHeight;
			const betweenCorners =
				home.x - extent >= left + cornerLeft &&
				home.x + extent <= stage.width - right - cornerRight;
			expect(belowCorners || betweenCorners, 'home clear of the corner panels').toBe(true);
		}
	);

	it.each([1, 2, 3])('keeps a top-right home left of a row of %i task buttons', (buttons) => {
		const planets = planetsIn(QUADRANTS[0]!);
		const home = planets[2]!;
		const insets = compactInsets(buttons);
		const view = homeView(PHONE, insets, QUADRANTS, ALL_PLANETS, home)!;
		const homeRight = view.position.x + (home.x + PLANET_EXTENT) * view.scale;
		// The row of 44px buttons, 8px apart, ends at the right inset
		const rowLeft = PHONE.width - insets.right - (buttons * 52 - 8);
		expect(homeRight).toBeLessThanOrEqual(rowLeft);
	});

	it.each([1, 2, 3])('keeps the whole quadrant below a stack of %i task cards', (cards) => {
		// 1366x650 landscape and 1024x1366 portrait, where the height limits the zoom
		for (const stage of [
			{ width: 734, height: 538 },
			{ width: 992, height: 635 }
		]) {
			for (const q of [0, 1, 2, 3]) {
				const { view, onStage } = viewFor(stage, fullInsets(cards), q);
				const highest = Math.min(...onStage.map((p) => p.y)) - PLANET_EXTENT * view.scale;
				// The stack of 50px cards, 8px apart, starts 16px down
				expect(highest).toBeGreaterThanOrEqual(16 + cards * 58 - 8);
			}
		}
	});

	it('is null when no quadrant holds the home planet', () => {
		expect(homeView(LAPTOP, fullInsets(1), QUADRANTS, [], { x: -5, y: 0 })).toBeNull();
	});
});
