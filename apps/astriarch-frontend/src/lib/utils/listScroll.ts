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
