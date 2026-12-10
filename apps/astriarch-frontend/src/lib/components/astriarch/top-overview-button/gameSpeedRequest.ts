/**
 * The slider's send rule for the game speed panel. The requested speed (the last speed this
 * client sent that no server answer has matched yet) lives in gameStore and clears in
 * applyServerGameSpeed; the scheduled speed is the speed the game is heading to (see
 * scheduledGameSpeed in gameStore).
 */

/**
 * The speed to send for a slider release at `newSpeed`, or null when nothing needs sending.
 * Compares against the request in flight, else the scheduled speed, not the applied speed: with
 * 3 scheduled and 1 requested, a release back at 3 is a new request that must be sent.
 */
export function speedToSend(
	newSpeed: number,
	requestedSpeed: number | null,
	scheduledSpeed: number
): number | null {
	return newSpeed !== (requestedSpeed ?? scheduledSpeed) ? newSpeed : null;
}
