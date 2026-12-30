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
	cornerWidth: number;
	cornerHeight: number;
}

/**
 * Stage edges (CSS px) covered by the panels in CanvasOverlays.svelte. Compact: the event log
 * along the bottom, with the planet chip and a task button in the top corners. Full: the
 * planet card on the left, the tasks along the top and the event log at the bottom, so
 * nothing more is in the corners.
 */
export const COMPACT_INSETS: Insets = {
	top: 8,
	right: 8,
	bottom: 108,
	left: 8,
	cornerWidth: 60,
	cornerHeight: 44
};
export const FULL_INSETS: Insets = {
	top: 72,
	right: 16,
	bottom: 72,
	left: 208,
	cornerWidth: 0,
	cornerHeight: 0
};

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
	const corner = homeY - extent < insets.top + insets.cornerHeight ? insets.cornerWidth : 0;
	const homeX = clamp(
		x + home.x * scale,
		insets.left + corner + extent,
		stage.width - insets.right - corner - extent
	);
	return { scale, position: { x: homeX - home.x * scale, y: homeY - home.y * scale } };
}
