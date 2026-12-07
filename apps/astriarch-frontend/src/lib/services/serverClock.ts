import { MESSAGE_TYPE, type ClockSyncFields, type IMessage } from 'astriarch-engine';

/**
 * The page's monotonic clock on the epoch scale (ms). Unlike Date.now(), setting the
 * computer's clock doesn't move it, so neither does a wall-clock step reach the game
 * clock or the round-trip measurements. On some platforms it doesn't advance while the
 * computer sleeps; the first sample after waking corrects that (see ServerClock).
 * Read at call time, so a replaced performance.now() (tests) is used.
 */
export function monotonicEpochNow(): number {
	return performance.timeOrigin + performance.now();
}

/** The offset comes from the lowest round trip among this many latest samples. */
export const CLOCK_SAMPLE_WINDOW = 8;
/** Samples older than this (ms, by when they were received) are not used. */
export const CLOCK_SAMPLE_MAX_AGE_MS = 120_000;
/** Samples with a longer round trip (ms, without server processing) are rejected. */
export const MAX_CLOCK_SAMPLE_RTT_MS = 5_000;
/**
 * A backward correction up to CLOCK_STEP_THRESHOLD_MS is slewed: the clock runs up
 * to this share slower than the local clock until it reaches the new offset.
 */
export const CLOCK_SLEW_RATE = 0.05;
/**
 * A backward correction larger than this (ms) is applied at once, and the clock
 * holds still until it catches up. Forward corrections are always applied at once.
 */
export const CLOCK_STEP_THRESHOLD_MS = 1_000;
/**
 * Slack (ms) on top of the round-trip error bounds before a new sample counts as a
 * clock step: covers ms timer rounding and oscillator drift over the sample window
 * (about 100ppm over CLOCK_SAMPLE_MAX_AGE_MS is 12ms per side).
 */
export const CLOCK_STEP_MARGIN_MS = 50;
/**
 * When the wall clock moves this much (ms) against the local (monotonic) clock between
 * two readings, the computer slept (where the monotonic clock pauses) or the wall clock
 * was set: ServerClock notifies its local-clock-jump listeners, so a new sample is taken.
 */
export const LOCAL_CLOCK_JUMP_MS = 1_000;

/**
 * One request/answer round trip, in ms: server times since the epoch, client times on
 * the client's local clock (ServerClock.localNow()).
 */
export interface ClockSample {
	/** When the client sent the request (local clock). */
	clientSentAt: number;
	/** When the server received it (server clock). */
	serverReceivedAt: number;
	/** When the server sent the answer (server clock). */
	serverSentAt: number;
	/** When the client received the answer (local clock). */
	clientReceivedAt: number;
}

interface MeasuredSample {
	receivedAt: number;
	rttMs: number;
	offsetMs: number;
}

/**
 * Estimates the server clock's offset from the client's, NTP style. Each sample
 * gives the round trip without the server's processing time and the offset
 * assuming symmetric trips; the sample with the lowest round trip (the least room
 * for asymmetry) among the last CLOCK_SAMPLE_WINDOW, no older than
 * CLOCK_SAMPLE_MAX_AGE_MS, is used.
 *
 * A sample's true offset lies within ±rtt/2 of its measured one. When a new
 * sample's bounds don't overlap the current estimate's (plus CLOCK_STEP_MARGIN_MS),
 * a clock stepped (the server's, or the local clock paused while the computer slept),
 * so the older samples are dropped. Samples received after the new one (by the local
 * clock, which stepped back) are dropped too, and estimate() skips samples received
 * after `now`.
 */
export class ClockOffsetEstimator {
	private samples: MeasuredSample[] = [];

	/** Adds a sample; returns false (and ignores it) if it is invalid. */
	add(sample: ClockSample): boolean {
		const {
			clientSentAt: t0,
			serverReceivedAt: tr,
			serverSentAt: ts,
			clientReceivedAt: t1
		} = sample;
		if (![t0, tr, ts, t1].every(Number.isFinite) || ts < tr) return false;
		const rttMs = t1 - t0 - (ts - tr);
		if (rttMs < 0 || rttMs > MAX_CLOCK_SAMPLE_RTT_MS) return false;
		const offsetMs = (tr - t0 + (ts - t1)) / 2;
		// Received "in the future": the local clock has stepped back since
		this.samples = this.samples.filter((s) => s.receivedAt <= t1);
		const current = this.estimate(t1);
		if (
			current &&
			Math.abs(offsetMs - current.offsetMs) > (rttMs + current.rttMs) / 2 + CLOCK_STEP_MARGIN_MS
		) {
			// The error bounds don't overlap: a clock stepped, so the older samples are wrong
			this.samples = [];
		}
		this.samples.push({ receivedAt: t1, rttMs, offsetMs });
		if (this.samples.length > CLOCK_SAMPLE_WINDOW) this.samples.shift();
		return true;
	}

	/** The offset (server minus client, ms) and its round trip at local time `now`, or null. */
	estimate(now: number): { offsetMs: number; rttMs: number } | null {
		let best: MeasuredSample | null = null;
		for (const s of this.samples) {
			if (s.receivedAt > now || now - s.receivedAt > CLOCK_SAMPLE_MAX_AGE_MS) continue;
			if (!best || s.rttMs < best.rttMs) best = s;
		}
		return best ? { offsetMs: best.offsetMs, rttMs: best.rttMs } : null;
	}
}

/**
 * The server's clock, as seen from the client: the local clock plus the measured
 * offset (ClockOffsetEstimator). Computed when asked; there are no timers. The first
 * sample and every forward correction are applied at once: they can't make the clock
 * run backwards, and a client behind the server is what costs launches (a forward
 * jump is eased on the map). A backward correction up to CLOCK_STEP_THRESHOLD_MS is
 * slewed at CLOCK_SLEW_RATE; a larger one is applied at once. now() never goes
 * backwards: after a backward step it holds still until it catches up, so the engine
 * never sees time run backwards.
 *
 * The local clock is the page's monotonic clock (monotonicEpochNow), so a change to
 * the computer's wall clock never reaches the game clock. The request's send time and
 * the answer's receive time must be read from the same clock (localNow()). Before any
 * sample it is the wall clock: performance.timeOrigin can be off after earlier sleeps,
 * and after the first sample any constant error in it is part of the offset. Where
 * the monotonic clock pauses while the computer sleeps, the clock is behind by the
 * sleep after waking, until the next sample steps it forward. To take that sample
 * at once, now() and addSample() compare the wall clock with the local clock and
 * notify onLocalClockJump() listeners when they moved apart by more than
 * LOCAL_CLOCK_JUMP_MS (checked on the calls the game tick already makes, not on a
 * timer).
 */
export class ServerClock {
	private readonly estimator = new ClockOffsetEstimator();
	/** The offset applied now, slewing toward `targetOffset`; null before any sample. */
	private offset: number | null = null;
	private targetOffset = 0;
	private lastLocal: number | null = null;
	private lastNow = -Infinity;
	/** Wall minus local clock at the last reading, or null before the first. */
	private lastWallMinusLocal: number | null = null;
	private readonly localClockJumpListeners: (() => void)[] = [];

	/** Both clocks are read at call time, so replaced ones (tests) are used. */
	constructor(
		private readonly readLocal: () => number = monotonicEpochNow,
		private readonly readWall: () => number = () => Date.now()
	) {}

	/** The local clock (ms): stamp requests and answers with this (see ClockSample). */
	localNow(): number {
		return this.readLocal();
	}

	/**
	 * Calls `listener` whenever the wall clock is seen to move against the local clock
	 * by more than LOCAL_CLOCK_JUMP_MS (see the class doc).
	 */
	onLocalClockJump(listener: () => void): void {
		this.localClockJumpListeners.push(listener);
	}

	/** Adds a round-trip sample and moves the target offset to the new estimate. */
	addSample(sample: ClockSample): void {
		const local = this.readLocal();
		this.checkLocalJump(local, this.readWall());
		this.slew(local);
		if (!this.estimator.add(sample)) return;
		const estimate = this.estimator.estimate(local);
		if (!estimate) return;
		this.targetOffset = estimate.offsetMs;
		if (
			this.offset === null ||
			this.targetOffset > this.offset ||
			this.offset - this.targetOffset > CLOCK_STEP_THRESHOLD_MS
		) {
			this.offset = this.targetOffset;
		}
	}

	/**
	 * Adds the clock sample in a server answer received at `clientReceivedAt` (local
	 * clock), if it carries one (see clockSampleFrom); returns whether it did.
	 */
	addAnswer(message: IMessage<unknown>, clientReceivedAt: number): boolean {
		const sample = clockSampleFrom(message, clientReceivedAt);
		if (!sample) return false;
		this.addSample(sample);
		return true;
	}

	/** The server's time now (ms since the epoch), never less than the last answer. */
	now(): number {
		const local = this.readLocal();
		const wall = this.readWall();
		this.checkLocalJump(local, wall);
		this.slew(local);
		const now = Math.max(this.offset === null ? wall : local + this.offset, this.lastNow);
		this.lastNow = now;
		return now;
	}

	/** The offset applied now (server minus local clock, ms), or null before any sample. */
	get offsetMs(): number | null {
		this.slew(this.readLocal());
		return this.offset;
	}

	/** Notifies the listeners if the wall clock moved against the local clock (see onLocalClockJump). */
	private checkLocalJump(local: number, wall: number): void {
		const wallMinusLocal = wall - local;
		const last = this.lastWallMinusLocal;
		this.lastWallMinusLocal = wallMinusLocal;
		if (last === null || Math.abs(wallMinusLocal - last) <= LOCAL_CLOCK_JUMP_MS) return;
		for (const listener of this.localClockJumpListeners) listener();
	}

	/** Moves the applied offset toward the target by CLOCK_SLEW_RATE of the local time passed. */
	private slew(local: number): void {
		const elapsed = this.lastLocal === null ? 0 : Math.max(0, local - this.lastLocal);
		this.lastLocal = local;
		if (this.offset === null) return;
		const maxStep = elapsed * CLOCK_SLEW_RATE;
		const diff = this.targetOffset - this.offset;
		this.offset += Math.max(-maxStep, Math.min(maxStep, diff));
	}
}

/** The answers that carry clock-sync fields (see ClockSyncFields). */
const ANSWERS_WITH_CLOCK_SYNC = new Set<MESSAGE_TYPE>([
	MESSAGE_TYPE.PONG,
	MESSAGE_TYPE.ADVANCE_GAME_TIME,
	MESSAGE_TYPE.COMMAND_ACK
]);

/** The requests stamped with `clientSentAt` (the server echoes it in its answer). */
const REQUESTS_WITH_CLOCK_SYNC = new Set<MESSAGE_TYPE>([
	MESSAGE_TYPE.PING,
	MESSAGE_TYPE.ADVANCE_GAME_TIME,
	MESSAGE_TYPE.GAME_COMMAND
]);

/**
 * The clock sample in an answer received at `clientReceivedAt`, or null if the
 * message isn't an answer with all three clock-sync times.
 */
export function clockSampleFrom(
	message: IMessage<unknown>,
	clientReceivedAt: number
): ClockSample | null {
	if (!ANSWERS_WITH_CLOCK_SYNC.has(message.type)) return null;
	const payload = message.payload;
	if (typeof payload !== 'object' || payload === null) return null;
	const { clientSentAt, serverReceivedAt, serverSentAt } = payload as ClockSyncFields;
	if (
		typeof clientSentAt !== 'number' ||
		typeof serverReceivedAt !== 'number' ||
		typeof serverSentAt !== 'number'
	) {
		return null;
	}
	return { clientSentAt, serverReceivedAt, serverSentAt, clientReceivedAt };
}

/**
 * Stamps a request the server answers with clock-sync fields with `clientSentAt` = `now`
 * (ServerClock.localNow(): the clock its answer's receive time is read from).
 */
export function stampClientSentAt(message: IMessage<unknown>, now: number): void {
	if (!REQUESTS_WITH_CLOCK_SYNC.has(message.type)) return;
	const payload = message.payload;
	if (typeof payload !== 'object' || payload === null) return;
	(payload as ClockSyncFields).clientSentAt = now;
}

/** The client's view of the server's clock; the game clock runs on it (see gameStore.ts). */
export const serverClock = new ServerClock();
