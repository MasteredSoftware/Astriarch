/**
 * The scrollTop that puts an entry `offset` px below its scroll container's visible top.
 * entryTop/listTop are getBoundingClientRect().top; scrollTop is the container's current one.
 */
export function scrollTopToPlace(
	entryTop: number,
	listTop: number,
	scrollTop: number,
	offset = 0
): number {
	return Math.max(0, scrollTop + entryTop - listTop - offset);
}

/** Whether an entry `offset` px below a list's visible top and `height` px tall shows in a list `viewHeight` px tall. */
export function entryIntersectsView(offset: number, height: number, viewHeight: number): boolean {
	return offset < viewHeight && offset + height > 0;
}
