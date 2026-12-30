/**
 * The galaxy map's opening view: the player's home quadrant, zoomed to fit. Kept free of Konva
 * and the DOM so it can be unit tested.
 */
import type { Point, StageView } from './touchGestures';

interface Size {
	width: number;
	height: number;
}

export interface Rect extends Size {
	x: number;
	y: number;
}

export interface Insets {
	top: number;
	right: number;
	bottom: number;
	left: number;
	/** The panels in the top corners, measured inside the insets. */
	cornerLeft: number;
	cornerRight: number;
	cornerHeight: number;
}

/**
 * Stage edges (CSS px) covered by the panels in CanvasOverlays.svelte. Compact: the event log
 * along the bottom, with the planet chip in the top left corner and a row of task buttons,
 * one per task type, in the top right. Full: the planet card on the left, a stack of task
 * cards, one per task type, at the top and the event log at the bottom.
 */
export function compactInsets(taskButtons: number): Insets {
	return {
		top: 8,
		right: 8,
		bottom: 108,
		left: 8,
		cornerLeft: 60,
		// Each button is 44px wide, with an 8px gap
		cornerRight: taskButtons * 52,
		cornerHeight: 44
	};
}

/**
 * The task cards only cover the right, but the whole view starts below them: that keeps the
 * neighbours in the clear as well as home, and nothing is left in the corners.
 */
export function fullInsets(taskCards: number): Insets {
	return {
		// Each card is 50px tall, with an 8px gap; the stack starts 16px down
		top: 14 + taskCards * 58,
		right: 16,
		bottom: 72,
		left: 208,
		cornerLeft: 0,
		cornerRight: 0,
		cornerHeight: 0
	};
}

/** How far (galaxy units) a planet's name, rings and strength numbers reach from its centre. */
export const PLANET_EXTENT = 32;

/** Below this planets are hard to read, so a very small map shows part of the quadrant instead. */
export const HOME_VIEW_MIN_SCALE = 0.75;
/** Above this a big monitor shows more of the galaxy rather than bigger planets. */
export const HOME_VIEW_MAX_SCALE = 2.5;

function contains(rect: Rect, p: Point): boolean {
	return (
		p.x >= rect.x && p.x <= rect.x + rect.width && p.y >= rect.y && p.y <= rect.y + rect.height
	);
}

function clamp(n: number, min: number, max: number): number {
	// An empty range (no room between the overlays) gives its middle
	return min > max ? (min + max) / 2 : Math.min(Math.max(n, min), max);
}

/**
 * The view that fits the quadrant holding `home` on the stage, with that quadrant's planets
 * centred clear of the overlays. If they can't all fit, the home planet still does, clear of
 * the corner panels, and its neighbours may be covered. Null when no quadrant holds `home`.
 */
export function homeView(
	stage: Size,
	insets: Insets,
	quadrants: readonly Rect[],
	planets: readonly Point[],
	home: Point
): StageView | null {
	const quadrant = quadrants.find((q) => contains(q, home));
	if (!quadrant) return null;

	const points = [home, ...planets.filter((p) => contains(quadrant, p))];
	const xs = points.map((p) => p.x);
	const ys = points.map((p) => p.y);
	const left = Math.min(...xs) - PLANET_EXTENT;
	const right = Math.max(...xs) + PLANET_EXTENT;
	const top = Math.min(...ys) - PLANET_EXTENT;
	const bottom = Math.max(...ys) + PLANET_EXTENT;

	const clearWidth = stage.width - insets.left - insets.right;
	const clearHeight = stage.height - insets.top - insets.bottom;
	const fit = Math.min(
		stage.width / quadrant.width,
		stage.height / quadrant.height,
		clearWidth / (right - left),
		clearHeight / (bottom - top)
	);
	const scale = clamp(fit, HOME_VIEW_MIN_SCALE, HOME_VIEW_MAX_SCALE);

	const extent = PLANET_EXTENT * scale;
	const x = insets.left + clearWidth / 2 - ((left + right) / 2) * scale;
	const y = insets.top + clearHeight / 2 - ((top + bottom) / 2) * scale;
	const homeY = clamp(
		y + home.y * scale,
		insets.top + extent,
		stage.height - insets.bottom - extent
	);
	// Level with the corner panels, home has to sit between them
	const level = homeY - extent < insets.top + insets.cornerHeight;
	const homeX = clamp(
		x + home.x * scale,
		insets.left + (level ? insets.cornerLeft : 0) + extent,
		stage.width - insets.right - (level ? insets.cornerRight : 0) - extent
	);
	return { scale, position: { x: homeX - home.x * scale, y: homeY - home.y * scale } };
}
