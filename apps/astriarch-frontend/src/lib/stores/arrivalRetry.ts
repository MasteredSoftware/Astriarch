/**
 * While one of our fleets' arrivals is unresolved, ask the server again after this
 * long (ms), doubling the wait after each retry up to PENDING_ARRIVAL_RETRY_MAX_MS.
 * The time advance sent on the arrival tick normally resolves it; the retries are a
 * safety net for a clock error while a correction is still slewing, or a lost answer,
 * so they don't wait for the server's next 10s game clock tick or the 15s state sync.
 */
export const PENDING_ARRIVAL_RETRY_MS = 1000;
export const PENDING_ARRIVAL_RETRY_MAX_MS = 8000;

/**
 * When to ask the server again about an unresolved arrival: PENDING_ARRIVAL_RETRY_MS
 * after the arrival's request, then 2s, 4s and at most every 8s after the previous
 * retry. Checked on the game tick (no timer of its own).
 */
export class ArrivalRetrySchedule {
	private nextAt: number | null = null;
	private delayMs = PENDING_ARRIVAL_RETRY_MS;

	/** A new arrival sent a request at `now`: (re)starts the schedule. */
	start(now: number): void {
		this.delayMs = PENDING_ARRIVAL_RETRY_MS;
		this.nextAt = now + this.delayMs;
	}

	/** True if a retry is due at `now`; it is then counted as sent and the wait doubles. */
	shouldRetry(now: number): boolean {
		if (this.nextAt === null || now < this.nextAt) return false;
		this.delayMs = Math.min(this.delayMs * 2, PENDING_ARRIVAL_RETRY_MAX_MS);
		this.nextAt = now + this.delayMs;
		return true;
	}

	/** No arrival is pending any more: stops retrying. */
	reset(): void {
		this.nextAt = null;
		this.delayMs = PENDING_ARRIVAL_RETRY_MS;
	}
}
