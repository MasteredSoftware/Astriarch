/**
 * A time advance in flight for longer than this is treated as lost (its answer
 * will not come), so it no longer blocks new requests. Checked when the next
 * request is made, not on a timer.
 */
export const TIME_ADVANCE_STALE_MS = 5000;

export interface TimeAdvanceRequestsDeps {
	/** Sends one ADVANCE_GAME_TIME request. May throw (e.g. no active game). */
	send(): void;
	now(): number;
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
 */
export class TimeAdvanceRequests {
	private inFlightSentAt: number | null = null;
	private deferred = false;

	constructor(private readonly deps: TimeAdvanceRequestsDeps) {}

	/** When the in-flight request was sent, or null when none is in flight. */
	get sentAt(): number | null {
		return this.inFlightSentAt;
	}

	/**
	 * Sends a request, or defers it while another is in flight (several deferred
	 * requests collapse into one). Returns true if it was sent. If sending throws,
	 * nothing is left in flight and the error is rethrown.
	 */
	request(): boolean {
		const now = this.deps.now();
		if (this.inFlightSentAt !== null && now - this.inFlightSentAt < TIME_ADVANCE_STALE_MS) {
			this.deferred = true;
			return false;
		}
		this.deferred = false;
		this.inFlightSentAt = now;
		try {
			this.deps.send();
		} catch (error) {
			this.inFlightSentAt = null;
			throw error;
		}
		return true;
	}

	/** The in-flight request was answered: sends the deferred request, if any. */
	onAnswered(): void {
		this.inFlightSentAt = null;
		if (this.deferred) this.request();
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
		this.inFlightSentAt = null;
		this.deferred = false;
	}
}
