import { MS_PER_TICK } from 'astriarch-engine';

/** Before anything was measured: a typical round trip plus server processing. */
export const DEFAULT_ROUND_TRIP_MS = 300;
/**
 * Samples above this (a stall, a lost message) are clamped so one can't skew the
 * estimate. Launch lags above it are dropped (see confirmLaunch()).
 */
export const MAX_ROUND_TRIP_SAMPLE_MS = 3000;
/** Weight of each new sample in the running average. */
export const ROUND_TRIP_SMOOTHING = 0.25;

/**
 * A running average of how long something takes, e.g. how long the server takes
 * to answer a request.
 */
export class RoundTripEstimate {
	private estimateMs: number;
	private sampleCount = 0;

	constructor(initialMs = DEFAULT_ROUND_TRIP_MS) {
		this.estimateMs = initialMs;
	}

	record(sampleMs: number): void {
		if (!Number.isFinite(sampleMs) || sampleMs < 0) return;
		const sample = Math.min(sampleMs, MAX_ROUND_TRIP_SAMPLE_MS);
		this.estimateMs += (sample - this.estimateMs) * ROUND_TRIP_SMOOTHING;
		this.sampleCount++;
	}

	get ms(): number {
		return this.estimateMs;
	}

	/** How many samples were recorded. */
	get samples(): number {
		return this.sampleCount;
	}
}

/** Command round trips: from sending a command to applying the server's events for it. */
export const serverRoundTrip = new RoundTripEstimate();

/**
 * Arrival resolutions: from sending the time advance that resolved one of our
 * fleets' arrivals to applying that resolution.
 */
export const arrivalResolution = new RoundTripEstimate();

/**
 * How long after a fleet arrives the server's resolution of that arrival is
 * expected, used to ease a fleet's arrival so it reaches a planet the player
 * doesn't own about when the resolution comes back. The client notices an
 * arrival on its next tick (on average half a tick late), then asks the server
 * to advance time and waits for the answer: the measured arrival resolutions,
 * or the command round trip until one was measured.
 */
export function expectedArrivalResolutionMs(): number {
	const roundTrip = arrivalResolution.samples > 0 ? arrivalResolution.ms : serverRoundTrip.ms;
	return roundTrip + MS_PER_TICK / 2;
}

/**
 * Records a measured arrival resolution: `sinceRequestMs` from sending the time
 * advance request that resolved it to the resolution being applied.
 */
export function recordArrivalResolution(sinceRequestMs: number): void {
	arrivalResolution.record(sinceRequestMs);
}

/**
 * Before anything was measured: none. The client's game clock runs on the server's
 * clock (serverClock.ts), and the server launches a fleet at the command's client
 * cycle when that is within its tolerance (500ms), so the launch cycles agree.
 */
export const DEFAULT_LAUNCH_LAG_MS = 0;

/**
 * How long after the client launches a fleet optimistically the server launches it:
 * measured from each FLEET_LAUNCHED event as (launchCycle - the command's
 * clientCycle). 0 when the server launches at the client's cycle; a lag is only
 * measured beyond the server's tolerance (a slow connection, a clock not yet
 * measured or still slewing). It sets the launch lead (FleetMotion.setLaunchLead()).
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
 * measured lag (when both cycles are known) and ends the pending launch. A
 * negative lag (the client was ahead, and the server launched no earlier than
 * it) is recorded as 0: no lead needed. A non-finite lag, or one above
 * MAX_ROUND_TRIP_SAMPLE_MS (a stall, a stale launch), is dropped.
 */
export function confirmLaunch(
	fleetId: number,
	launchCycle: number | undefined,
	msPerCycle: number
): void {
	const clientCycle = pendingLaunches.get(fleetId);
	pendingLaunches.delete(fleetId);
	if (clientCycle === undefined || launchCycle === undefined) return;
	const lagMs = (launchCycle - clientCycle) * msPerCycle;
	if (!Number.isFinite(lagMs) || lagMs > MAX_ROUND_TRIP_SAMPLE_MS) return;
	launchLag.record(Math.max(0, lagMs));
}

/** Ends a pending launch without a measurement (rejected command). */
export function cancelLaunch(fleetId: number): void {
	pendingLaunches.delete(fleetId);
}

/** Ends every pending launch (a full state sync replaced the model, or a game started or ended). */
export function clearPendingLaunches(): void {
	pendingLaunches.clear();
}
