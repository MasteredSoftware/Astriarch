import { MS_PER_TICK } from 'astriarch-engine';

/** Before anything was measured: a typical round trip plus server processing. */
export const DEFAULT_ROUND_TRIP_MS = 300;
/** Samples above this (a stall, a lost message) are clamped so one can't skew the estimate. */
export const MAX_ROUND_TRIP_SAMPLE_MS = 3000;
/** Weight of each new sample in the running average. */
export const ROUND_TRIP_SMOOTHING = 0.25;

/**
 * A running average of how long the server takes to answer: from sending a
 * request (a command, or the time advance that resolves a fleet's arrival) to
 * applying its answer. Used to ease a fleet's arrival so it reaches a planet the
 * player doesn't own about when the server's resolution comes back.
 */
export class RoundTripEstimate {
	private estimateMs: number;

	constructor(initialMs = DEFAULT_ROUND_TRIP_MS) {
		this.estimateMs = initialMs;
	}

	record(sampleMs: number): void {
		if (!Number.isFinite(sampleMs) || sampleMs < 0) return;
		const sample = Math.min(sampleMs, MAX_ROUND_TRIP_SAMPLE_MS);
		this.estimateMs += (sample - this.estimateMs) * ROUND_TRIP_SMOOTHING;
	}

	get ms(): number {
		return this.estimateMs;
	}
}

export const serverRoundTrip = new RoundTripEstimate();

/**
 * How long after a fleet arrives the server's resolution of that arrival is
 * expected. The client notices an arrival on its next tick (on average half a
 * tick late), then asks the server to advance time and waits for the answer.
 */
export function expectedArrivalResolutionMs(): number {
	return serverRoundTrip.ms + MS_PER_TICK / 2;
}

/**
 * Records a measured arrival resolution: `sinceDetectedMs` from the tick that
 * noticed the arrival to the resolution being applied.
 */
export function recordArrivalResolution(sinceDetectedMs: number): void {
	serverRoundTrip.record(sinceDetectedMs);
}

/** Before anything was measured: about one trip to the server plus processing. */
export const DEFAULT_LAUNCH_LAG_MS = 150;

/**
 * How long after the client launches a fleet optimistically the server launches it:
 * measured from each FLEET_LAUNCHED event as (launchCycle - the command's
 * clientCycle). 0 when the server launches at the client's cycle (client ahead).
 */
export const launchLag = new RoundTripEstimate(DEFAULT_LAUNCH_LAG_MS);

/** Optimistic launches the server hasn't confirmed: fleet id -> client cycle at send. */
const pendingLaunches = new Map<number, number>();

/** Records an optimistic SEND_SHIPS sent at `clientCycle`. */
export function markLaunchPending(fleetId: number, clientCycle: number): void {
	pendingLaunches.set(fleetId, clientCycle);
}

/** True while the fleet's optimistic launch awaits the server's FLEET_LAUNCHED. */
export function isLaunchPending(fleetId: number): boolean {
	return pendingLaunches.has(fleetId);
}

/**
 * The server confirmed the launch (FLEET_LAUNCHED) at `launchCycle`: records the
 * measured lag (when both cycles are known) and ends the pending launch.
 */
export function confirmLaunch(
	fleetId: number,
	launchCycle: number | undefined,
	msPerCycle: number
): void {
	const clientCycle = pendingLaunches.get(fleetId);
	pendingLaunches.delete(fleetId);
	if (clientCycle === undefined || launchCycle === undefined) return;
	launchLag.record(Math.max(0, (launchCycle - clientCycle) * msPerCycle));
}

/** Ends a pending launch without a measurement (rejected command). */
export function cancelLaunch(fleetId: number): void {
	pendingLaunches.delete(fleetId);
}

/** Ends every pending launch (a full state sync replaced the model). */
export function clearPendingLaunches(): void {
	pendingLaunches.clear();
}
