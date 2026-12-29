/** Segments filled for a 0–1 value (rounded to the nearest segment). */
export function filledSegments(value: number, segments: number): number {
	return Math.round(Math.max(0, Math.min(1, value)) * segments);
}

/** The segment under a pointer at clientX, for a row spanning [left, left + width). */
export function segmentIndexAt(clientX: number, left: number, width: number, segments: number) {
	if (width <= 0) return 0;
	const i = Math.floor(((clientX - left) / width) * segments);
	return Math.max(0, Math.min(segments - 1, i));
}

/** The value a tap on segment `index` sets: the bar filled up to and including it. */
export function valueForSegment(index: number, segments: number): number {
	return (index + 1) / segments;
}

/** Keyboard step: one segment up or down, clamped to 0–1. */
export function stepValue(value: number, direction: 1 | -1, segments: number): number {
	const next = (filledSegments(value, segments) + direction) / segments;
	return Math.max(0, Math.min(1, next));
}

/** Keyboard step for a whole-unit amount: max(1, round(max / segments)) units, clamped to 0–max. */
export function stepAmount(amount: number, max: number, direction: 1 | -1, segments = 20): number {
	const unit = Math.max(1, Math.round(max / segments));
	return Math.max(0, Math.min(max, amount + direction * unit));
}
