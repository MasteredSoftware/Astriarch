import type { ClockSyncFields } from 'astriarch-engine';

/**
 * A time advance in flight for longer than this is treated as lost (its answer
 * will not come), so it no longer blocks new requests. Checked when the next
 * request is made, not on a timer.
 */
export const TIME_ADVANCE_STALE_MS = 5000;

export interface TimeAdvanceRequestsDeps {
	/**
	 * Sends one ADVANCE_GAME_TIME request and returns the payload it queued; its
	 * `clientSentAt` is stamped on that object just before it goes out (the server
	 * echoes it in the answer). May throw (e.g. no active game).
	 */
	send(): ClockSyncFields;
	/**
	 * The current time (ms) on a monotonic clock (ServerClock.localNow()), so a
	 * wall-clock step doesn't age or freeze a request.
	 */
	now(): number;
	/** Records how long (ms) after its request was sent an arrival was resolved. */
	recordArrivalResolution(sinceRequestMs: number): void;
}

interface InFlightRequest {
	sentAt: number;
	payload: ClockSyncFields;
	/** When CLIENT_EVENTs resolved our arrivals while it was in flight (now()). */
	resolvedAt: number[];
}

/**
 * Keeps at most one ADVANCE_GAME_TIME request in flight. A request made while
 * one is in flight (e.g. a fleet arrived on an unowned planet after it was sent,
 * so its answer might not resolve the arrival) is deferred, and sent when the
 * in-flight request is answered.
 *
 * Only the server's ADVANCE_GAME_TIME answer releases it (onAnswered()). The
 * server broadcasts the request's CLIENT_EVENT before answering, so the answer
 * always follows its events; releasing on CLIENT_EVENT would let the earlier
 * request's answer clear the newer request's in-flight state.
 *
 * A request unanswered for TIME_ADVANCE_STALE_MS is treated as lost, so its answer
 * may still come while a newer request is in flight. Answers are matched to the
 * in-flight request by the echoed `clientSentAt`; one that doesn't match is
 * ignored. An answer without `clientSentAt` (an older server) is accepted.
 * Arrival resolutions are noted on the in-flight request and recorded only when
 * its own answer matches, so they are timed from the request they belong to.
 */
export class TimeAdvanceRequests {
	private inFlight: InFlightRequest | null = null;
	private deferred = false;

	constructor(private readonly deps: TimeAdvanceRequestsDeps) {}

	/** When the in-flight request was sent, or null when none is in flight. */
	get sentAt(): number | null {
		return this.inFlight?.sentAt ?? null;
	}

	/**
	 * Sends a request, or defers it while another is in flight (several deferred
	 * requests collapse into one). Returns true if it was sent. If sending throws,
	 * nothing is left in flight and the error is rethrown.
	 */
	request(): boolean {
		const now = this.deps.now();
		if (this.inFlight !== null && now - this.inFlight.sentAt < TIME_ADVANCE_STALE_MS) {
			this.deferred = true;
			return false;
		}
		this.deferred = false;
		this.inFlight = null;
		const payload = this.deps.send();
		this.inFlight = { sentAt: now, payload, resolvedAt: [] };
		return true;
	}

	/** A CLIENT_EVENT resolved one of our arrivals: notes it on the in-flight request. */
	onArrivalResolved(): void {
		this.inFlight?.resolvedAt.push(this.deps.now());
	}

	/**
	 * An ADVANCE_GAME_TIME answer echoing `clientSentAt` arrived. If it answers the
	 * in-flight request (or carries no `clientSentAt`), records its arrival
	 * resolutions, sends the deferred request, if any, and returns true. Otherwise
	 * (a late answer to a lost request, or nothing in flight) returns false.
	 */
	onAnswered(clientSentAt?: number): boolean {
		const inFlight = this.inFlight;
		if (!inFlight) return false;
		if (typeof clientSentAt === 'number' && clientSentAt !== inFlight.payload.clientSentAt) {
			// The resolutions noted since belonged to the late request
			inFlight.resolvedAt = [];
			return false;
		}
		for (const resolvedAt of inFlight.resolvedAt) {
			this.deps.recordArrivalResolution(resolvedAt - inFlight.sentAt);
		}
		this.inFlight = null;
		if (this.deferred) this.request();
		return true;
	}

	/**
	 * Drops the deferred request (a full state sync is authoritative; an arrival is
	 * detected again). The in-flight request stays: its answer will still come.
	 */
	dropDeferred(): void {
		this.deferred = false;
	}

	/** Forgets all requests (the socket closed, so no answer will come). */
	reset(): void {
		this.inFlight = null;
		this.deferred = false;
	}
}
