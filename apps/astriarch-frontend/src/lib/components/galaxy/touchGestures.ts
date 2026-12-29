/**
 * Gesture rules for the galaxy canvas, kept free of Konva and the DOM so they can be unit
 * tested: when a press counts as a tap (and not a pan), how a two-finger pinch maps to a
 * zoom and pan, and which planet a fingertip means.
 */

export interface Point {
	x: number;
	y: number;
}

/** How far (CSS px) a press may move and still count as a tap, by pointer type. */
export const TAP_SLOP_PX = { mouse: 4, pen: 8, touch: 10 } as const;

function tapSlop(pointerType: string): number {
	return pointerType === 'touch' || pointerType === 'pen'
		? TAP_SLOP_PX[pointerType]
		: TAP_SLOP_PX.mouse;
}

/**
 * How near (CSS px, on screen) a planet must be to a touch for the touch to select it when
 * the hex under the finger is empty. About half a fingertip.
 */
export const TOUCH_PLANET_RADIUS_PX = 24;

export function distance(a: Point, b: Point): number {
	return Math.hypot(a.x - b.x, a.y - b.y);
}

export function midpoint(a: Point, b: Point): Point {
	return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * Follows the pointers on the canvas and says whether the gesture that just ended was a tap:
 * one pointer, released within the slop of where it went down. A pan or a pinch is not.
 */
export class TapTracker {
	private readonly starts = new Map<number, { at: Point; type: string }>();
	private moved = false;
	private multi = false;
	private lastWasTap = true;

	/**
	 * A pointer went down. `isPrimary` (PointerEvent.isPrimary: a mouse, or the first finger
	 * of a touch) always starts a new gesture, so a release that never arrived (a press that
	 * ended outside the window, a lost pointercancel) can't make the next click look like
	 * part of a multi-touch gesture.
	 */
	down(id: number, at: Point, type: string, isPrimary = true): void {
		if (isPrimary) this.starts.clear();
		if (this.starts.size === 0) {
			this.moved = false;
			this.multi = false;
		}
		this.starts.set(id, { at, type });
		if (this.starts.size > 1) this.multi = true;
	}

	move(id: number, at: Point): void {
		const start = this.starts.get(id);
		if (!start || this.moved) return;
		if (distance(start.at, at) > tapSlop(start.type)) this.moved = true;
	}

	/** A pointer was released (or cancelled). Once the last one is up, the gesture is over. */
	up(id: number): void {
		if (!this.starts.delete(id)) return;
		if (this.starts.size === 0) this.lastWasTap = !this.moved && !this.multi;
	}

	/** Whether the click that follows the last gesture should act. */
	wasTap(): boolean {
		return this.lastWasTap;
	}
}

export interface StageView {
	scale: number;
	position: Point;
}

/**
 * The stage view during a pinch. The galaxy point that was under the fingers' midpoint at the
 * start stays under their midpoint now, and the scale follows the change in finger spread,
 * clamped to [minScale, maxScale]. Moving both fingers together pans.
 */
export function pinchView(
	start: StageView,
	startTouches: [Point, Point],
	touches: [Point, Point],
	minScale: number,
	maxScale: number
): StageView {
	const startSpread = distance(...startTouches);
	const ratio = startSpread > 0 ? distance(...touches) / startSpread : 1;
	const scale = Math.min(Math.max(start.scale * ratio, minScale), maxScale);
	const startMid = midpoint(...startTouches);
	const mid = midpoint(...touches);
	const galaxyPoint = {
		x: (startMid.x - start.position.x) / start.scale,
		y: (startMid.y - start.position.y) / start.scale
	};
	return {
		scale,
		position: { x: mid.x - galaxyPoint.x * scale, y: mid.y - galaxyPoint.y * scale }
	};
}

/**
 * The item nearest to `at` within `radius` (same units as the points), or null. Used for a
 * touch that lands just outside a planet's hex.
 */
export function nearestWithin<T extends { point: Point }>(
	items: Iterable<T>,
	at: Point,
	radius: number
): T | null {
	let best: T | null = null;
	let bestDistance = radius;
	for (const item of items) {
		const d = distance(item.point, at);
		if (d <= bestDistance) {
			best = item;
			bestDistance = d;
		}
	}
	return best;
}

/**
 * The planet a tap selects. A planet in the tapped hex always wins. For a touch or pen (not a
 * mouse), a tap on an empty hex, or just off the hex grid (`planetAtHex` null), selects the
 * nearest planet within `radius`: fingertips are wide and edge planets sit at the grid's edge.
 */
export function planetForTap<T>(
	planetAtHex: T | null,
	pointerType: string,
	candidates: Iterable<{ planet: T; point: Point }>,
	at: Point,
	radius: number
): T | null {
	if (planetAtHex) return planetAtHex;
	if (pointerType === 'mouse') return null;
	return nearestWithin(candidates, at, radius)?.planet ?? null;
}
