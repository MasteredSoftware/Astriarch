/**
 * The slider's request tracking for the game speed panel. `pending` is the last speed sent to
 * the server that it hasn't confirmed yet (null when none).
 */

/**
 * The speed to send for a slider release at `newSpeed`, or null when nothing needs sending.
 * Compares against the request in flight, not only the confirmed speed: with 3 confirmed and
 * 1 requested, a release back at 3 is a new request that must be sent.
 */
export function speedToSend(
	newSpeed: number,
	pendingSpeed: number | null,
	confirmedSpeed: number
): number | null {
	return newSpeed !== (pendingSpeed ?? confirmedSpeed) ? newSpeed : null;
}

export interface PendingSpeedState {
	pending: number | null;
	/** The confirmed speed at the previous check. */
	previousConfirmed: number;
	confirmed: number;
	panelOpen: boolean;
}

/**
 * The pending speed after the panel or the confirmed speed changed. It clears when the panel
 * closes (a rejected request is never confirmed) or when the confirmed speed *changes* to the
 * pending speed. Comparing without the change would clear it at once for 3 -> 1 -> 3, where the
 * pending 3 equals the old confirmed 3 before the 1 has been applied.
 */
export function nextPendingSpeed({
	pending,
	previousConfirmed,
	confirmed,
	panelOpen
}: PendingSpeedState): number | null {
	if (!panelOpen) return null;
	if (confirmed !== previousConfirmed && confirmed === pending) return null;
	return pending;
}
