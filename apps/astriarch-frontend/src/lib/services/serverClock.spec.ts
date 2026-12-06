import { afterEach, describe, it, expect, vi } from 'vitest';
import { MESSAGE_TYPE, Message } from 'astriarch-engine';
import {
	CLOCK_SAMPLE_MAX_AGE_MS,
	CLOCK_SAMPLE_WINDOW,
	CLOCK_SLEW_RATE,
	CLOCK_STEP_MARGIN_MS,
	CLOCK_STEP_THRESHOLD_MS,
	LOCAL_CLOCK_JUMP_MS,
	MAX_CLOCK_SAMPLE_RTT_MS,
	ClockOffsetEstimator,
	ServerClock,
	clockSampleFrom,
	stampClientSentAt,
	type ClockSample
} from './serverClock';

/**
 * A sample for a server clock `offset` ms ahead of the client's, sent at `t0`, with
 * `toServer` and `fromServer` one-way trips and `processing` ms spent on the server.
 */
function sample(
	t0: number,
	offset: number,
	{ toServer = 50, fromServer = 50, processing = 100 } = {}
): ClockSample {
	const serverReceivedAt = t0 + toServer + offset;
	const serverSentAt = serverReceivedAt + processing;
	return {
		clientSentAt: t0,
		serverReceivedAt,
		serverSentAt,
		clientReceivedAt: serverSentAt - offset + fromServer
	};
}

describe('ClockOffsetEstimator', () => {
	it('measures the round trip without server processing, and the offset', () => {
		const estimator = new ClockOffsetEstimator();
		expect(
			estimator.add({
				clientSentAt: 1000,
				serverReceivedAt: 6050,
				serverSentAt: 6150,
				clientReceivedAt: 1200
			})
		).toBe(true);
		expect(estimator.estimate(1200)).toEqual({ offsetMs: 5000, rttMs: 100 });
	});

	it('returns null before any sample', () => {
		expect(new ClockOffsetEstimator().estimate(0)).toBeNull();
	});

	it('uses the sample with the lowest round trip', () => {
		const estimator = new ClockOffsetEstimator();
		estimator.add(sample(1000, 5000));
		// Slow and asymmetric: 900ms there, 100ms back, which looks like a 400ms offset error
		estimator.add(sample(3000, 5000, { toServer: 900, fromServer: 100 }));
		expect(estimator.estimate(5000)!.offsetMs).toBeCloseTo(5000);
	});

	it(`keeps only the last ${CLOCK_SAMPLE_WINDOW} samples`, () => {
		const estimator = new ClockOffsetEstimator();
		estimator.add(sample(0, 5000, { toServer: 5, fromServer: 5 }));
		for (let i = 1; i < CLOCK_SAMPLE_WINDOW; i++) {
			estimator.add(sample(i * 1000, 5100));
		}
		expect(estimator.estimate(CLOCK_SAMPLE_WINDOW * 1000)!.offsetMs).toBeCloseTo(5000);
		estimator.add(sample(CLOCK_SAMPLE_WINDOW * 1000, 5100));
		expect(estimator.estimate(CLOCK_SAMPLE_WINDOW * 1000 + 500)!.offsetMs).toBeCloseTo(5100);
	});

	it(`drops samples older than ${CLOCK_SAMPLE_MAX_AGE_MS}ms`, () => {
		const estimator = new ClockOffsetEstimator();
		estimator.add(sample(0, 5000, { toServer: 5, fromServer: 5 }));
		estimator.add(sample(60_000, 5100));
		expect(estimator.estimate(100_000)!.offsetMs).toBeCloseTo(5000);
		expect(estimator.estimate(CLOCK_SAMPLE_MAX_AGE_MS + 1000)!.offsetMs).toBeCloseTo(5100);
		expect(estimator.estimate(60_000 + CLOCK_SAMPLE_MAX_AGE_MS + 1000)).toBeNull();
	});

	it("clears the window when a sample's error bounds don't overlap the estimate", () => {
		for (const stepped of [15_000, -5_000]) {
			const estimator = new ClockOffsetEstimator();
			// Fast round trip (10ms) at offset 5000
			estimator.add(sample(1000, 5000, { toServer: 5, fromServer: 5 }));
			// A slower one (100ms) measures 10s off: the bounds (±5ms, ±50ms) don't overlap
			estimator.add(sample(3000, stepped));
			expect(estimator.estimate(3300)!.offsetMs).toBeCloseTo(stepped);
		}
	});

	it('keeps the window when the bounds overlap', () => {
		expect(CLOCK_STEP_MARGIN_MS).toBe(50);
		// Allowed difference: (10 + 100) / 2 + CLOCK_STEP_MARGIN_MS = 105ms
		const allowed = (10 + 100) / 2 + CLOCK_STEP_MARGIN_MS;
		const overlapping = new ClockOffsetEstimator();
		overlapping.add(sample(1000, 5000, { toServer: 5, fromServer: 5 }));
		overlapping.add(sample(3000, 5000 + allowed - 1));
		expect(overlapping.estimate(3300)!.offsetMs).toBeCloseTo(5000);
		const apart = new ClockOffsetEstimator();
		apart.add(sample(1000, 5000, { toServer: 5, fromServer: 5 }));
		apart.add(sample(3000, 5000 - allowed - 1));
		expect(apart.estimate(3300)!.offsetMs).toBeCloseTo(5000 - allowed - 1);
	});

	it('skips and drops samples received after now (the local clock stepped back)', () => {
		const estimator = new ClockOffsetEstimator();
		// Fast round trip received at local 10_110
		estimator.add(sample(10_000, 5000, { toServer: 5, fromServer: 5 }));
		// The local clock stepped back 5s: that sample is "in the future"
		expect(estimator.estimate(5000)).toBeNull();
		// A slower sample after the step, received at local 5200
		estimator.add(sample(5000, 10_000));
		expect(estimator.estimate(5200)!.offsetMs).toBeCloseTo(10_000);
		// Once local time passes 10_110 again, the old sample doesn't come back
		expect(estimator.estimate(10_500)!.offsetMs).toBeCloseTo(10_000);
	});

	it('rejects invalid samples', () => {
		const estimator = new ClockOffsetEstimator();
		const good = sample(1000, 5000);
		const invalid: ClockSample[] = [
			{ ...good, serverSentAt: NaN },
			{ ...good, clientReceivedAt: Infinity },
			// Negative round trip: the answer came back before it was sent
			{ ...good, clientReceivedAt: good.clientSentAt - 1 },
			// Round trip above MAX_CLOCK_SAMPLE_RTT_MS
			sample(1000, 5000, { toServer: MAX_CLOCK_SAMPLE_RTT_MS, fromServer: 1 }),
			// Sent before it was received
			{ ...good, serverSentAt: good.serverReceivedAt - 1 }
		];
		for (const s of invalid) expect(estimator.add(s)).toBe(false);
		expect(estimator.estimate(2000)).toBeNull();
	});
});

describe('ServerClock', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	/**
	 * A clock on an injected local (monotonic) clock starting at `start`, and a wall clock
	 * that runs with it, `wallAhead` ms ahead, until stepped.
	 */
	function clockAt(start: number, { wallAhead = 0 } = {}) {
		let local = start;
		let wallOffset = wallAhead;
		const clock = new ServerClock(
			() => local,
			() => local + wallOffset
		);
		return {
			clock,
			/** Both clocks run on by `ms`. */
			advance(ms: number) {
				local += ms;
			},
			/** Only the wall clock moves (it was set, or the monotonic clock paused in a sleep). */
			stepWall(ms: number) {
				wallOffset += ms;
			},
			get local() {
				return local;
			},
			get wall() {
				return local + wallOffset;
			}
		};
	}

	it('runs on the wall clock before any sample', () => {
		const t = clockAt(1000, { wallAhead: 500 });
		expect(t.clock.now()).toBe(1500);
		t.advance(250);
		expect(t.clock.now()).toBe(1750);
		expect(t.clock.offsetMs).toBeNull();
	});

	it("a wall-clock step doesn't move the game clock", () => {
		for (const step of [10_000, -10_000]) {
			const t = clockAt(1200);
			t.clock.addSample(sample(1000, 5000));
			const before = t.clock.now();
			t.stepWall(step);
			t.advance(1000);
			expect(t.clock.now() - before).toBeCloseTo(1000);
			expect(t.clock.offsetMs).toBeCloseTo(5000);
		}
	});

	it('after the monotonic clock pauses (sleep), the first sample steps it forward to server time', () => {
		// Server time is the true local time + 5000
		const t = clockAt(100_110);
		// A fast round trip (10ms) before the sleep
		t.clock.addSample(sample(100_000, 5000, { toServer: 5, fromServer: 5 }));
		t.advance(1000);
		const before = t.clock.now();
		// 60s asleep: wall and server time ran on, the monotonic clock didn't
		t.stepWall(60_000);
		const server = () => t.local + 65_000;
		t.advance(500);
		// A slower round trip (100ms) after waking: the young-looking pre-sleep sample must not win
		t.clock.addSample(sample(t.local - 200, 65_000));
		const now = t.clock.now();
		expect(now).toBeGreaterThan(before);
		expect(Math.abs(now - server())).toBeLessThanOrEqual(50);
		t.advance(1000);
		expect(Math.abs(t.clock.now() - server())).toBeLessThanOrEqual(50);
	});

	it('steps to the first sample', () => {
		const t = clockAt(1200);
		t.clock.addSample(sample(1000, 5000));
		expect(t.clock.offsetMs).toBeCloseTo(5000);
		expect(t.clock.now()).toBeCloseTo(6200);
	});

	it('applies a forward correction at once', () => {
		const t = clockAt(1200);
		t.clock.addSample(sample(1000, 5000));
		t.advance(1000);
		const before = t.clock.now();
		// A faster round trip measures the server 200ms further ahead
		t.clock.addSample(sample(t.local - 110, 5200, { toServer: 5, fromServer: 5 }));
		expect(t.clock.offsetMs).toBeCloseTo(5200);
		expect(t.clock.now() - before).toBeCloseTo(200);
	});

	it('slews a small backward correction at CLOCK_SLEW_RATE without overshooting', () => {
		expect(CLOCK_SLEW_RATE).toBe(0.05);
		const t = clockAt(1200);
		t.clock.addSample(sample(1000, 5000));
		t.advance(1000);
		// A faster round trip measures the server 200ms further behind
		t.clock.addSample(sample(t.local - 110, 4800, { toServer: 5, fromServer: 5 }));
		const start = t.clock.now();
		t.advance(1000);
		expect(t.clock.now() - start).toBeCloseTo(950);
		expect(t.clock.offsetMs).toBeCloseTo(4950);
		t.advance(3000);
		expect(t.clock.offsetMs).toBeCloseTo(4800);
		t.advance(5000);
		expect(t.clock.offsetMs).toBeCloseTo(4800);
	});

	it('runs slower, but still forwards, through a small backward correction', () => {
		const t = clockAt(1200);
		t.clock.addSample(sample(1000, 5000));
		t.advance(1000);
		t.clock.addSample(sample(t.local - 110, 4800, { toServer: 5, fromServer: 5 }));
		const start = t.clock.now();
		t.advance(1000);
		expect(t.clock.now() - start).toBeCloseTo(1000 * (1 - CLOCK_SLEW_RATE));
	});

	it(`steps a correction above CLOCK_STEP_THRESHOLD_MS`, () => {
		const t = clockAt(1200);
		t.clock.addSample(sample(1000, 5000));
		t.advance(1000);
		t.clock.addSample(
			sample(t.local - 110, 5000 + CLOCK_STEP_THRESHOLD_MS + 500, { toServer: 5, fromServer: 5 })
		);
		expect(t.clock.offsetMs).toBeCloseTo(5000 + CLOCK_STEP_THRESHOLD_MS + 500);
	});

	it('never runs backwards: a backward step holds it still until the local clock catches up', () => {
		const t = clockAt(1200);
		t.clock.addSample(sample(1000, 5000));
		t.advance(1000);
		const before = t.clock.now();
		t.clock.addSample(sample(t.local - 110, 3000, { toServer: 5, fromServer: 5 }));
		expect(t.clock.now()).toBe(before);
		t.advance(1000);
		expect(t.clock.now()).toBe(before);
		t.advance(1500);
		expect(t.clock.now()).toBeCloseTo(t.local + 3000);
		expect(t.clock.now()).toBeGreaterThan(before);
	});

	it('tracks server time again after one sample when the local clock steps back 10s', () => {
		// Server time is the true local time + 5000; the local clock then reads 10s less
		const t = clockAt(100_110);
		t.clock.addSample(sample(100_000, 5000, { toServer: 5, fromServer: 5 }));
		t.advance(1000);
		const before = t.clock.now();
		expect(before).toBeCloseTo(106_110);
		t.advance(-10_000);
		expect(t.clock.now()).toBe(before);
		t.advance(500);
		const server = () => t.local + 15_000;
		t.clock.addSample(sample(t.local - 200, 15_000));
		let last = t.clock.now();
		expect(last).toBeGreaterThanOrEqual(before);
		expect(Math.abs(last - server())).toBeLessThanOrEqual(50);
		for (let i = 0; i < 5; i++) {
			t.advance(1000);
			const now = t.clock.now();
			expect(now - last).toBeCloseTo(1000);
			expect(Math.abs(now - server())).toBeLessThanOrEqual(50);
			last = now;
		}
	});

	it('after the local clock steps forward 10s, it never runs backwards and is on server time once server time catches up', () => {
		// Server time is the true local time + 5000; the local clock then reads 10s more
		const t = clockAt(100_110);
		t.clock.addSample(sample(100_000, 5000, { toServer: 5, fromServer: 5 }));
		t.advance(1000);
		t.advance(10_000);
		t.advance(500);
		const server = () => t.local - 5000;
		const before = t.clock.now();
		// It has run ahead by the step: nothing could show it yet
		expect(before - server()).toBeCloseTo(10_000);
		t.clock.addSample(sample(t.local - 200, -5000));
		expect(t.clock.now()).toBe(before);
		let last = before;
		for (let elapsed = 0; elapsed < 10_000; elapsed += 1000) {
			t.advance(1000);
			const now = t.clock.now();
			expect(now).toBeGreaterThanOrEqual(last);
			last = now;
		}
		expect(Math.abs(t.clock.now() - server())).toBeLessThanOrEqual(50);
		for (let i = 0; i < 3; i++) {
			t.advance(1000);
			const now = t.clock.now();
			expect(now - last).toBeCloseTo(1000);
			expect(Math.abs(now - server())).toBeLessThanOrEqual(50);
			last = now;
		}
	});

	it('by default measures against performance.timeOrigin + performance.now(), and uses Date.now() before any sample', () => {
		let mono = 1000;
		// The wall clock reads 300ms more than the monotonic clock
		let wall = performance.timeOrigin + mono + 300;
		vi.spyOn(performance, 'now').mockImplementation(() => mono);
		vi.spyOn(Date, 'now').mockImplementation(() => wall);
		const clock = new ServerClock();
		expect(clock.now()).toBe(wall);
		const local = () => performance.timeOrigin + mono;
		expect(clock.localNow()).toBe(local());
		// The server is 5000ms ahead of the monotonic clock
		// Sent 200ms ago (sample()'s default round trip, including processing)
		mono += 200;
		clock.addSample(sample(local() - 200, 5000));
		expect(clock.offsetMs).toBeCloseTo(5000);
		// The wall clock steps back 10s: the game clock runs on
		wall -= 10_000;
		mono += 1000;
		expect(clock.now()).toBeCloseTo(local() + 5000);
	});
});

describe('ServerClock.onLocalClockJump', () => {
	function clocks() {
		let local = 1000;
		let wall = 1_000_000;
		const clock = new ServerClock(
			() => local,
			() => wall
		);
		const listener = vi.fn();
		clock.onLocalClockJump(listener);
		return {
			clock,
			listener,
			advance(ms: number) {
				local += ms;
				wall += ms;
			},
			stepWall(ms: number) {
				wall += ms;
			}
		};
	}

	it('notifies once when the wall clock moves against the monotonic clock by more than LOCAL_CLOCK_JUMP_MS', () => {
		expect(LOCAL_CLOCK_JUMP_MS).toBe(1000);
		const t = clocks();
		t.clock.now();
		t.advance(200);
		t.clock.now();
		// Asleep for 60s: the wall clock ran on, the monotonic clock didn't
		t.stepWall(60_000);
		t.clock.now();
		expect(t.listener).toHaveBeenCalledTimes(1);
		t.advance(200);
		t.clock.now();
		t.clock.addSample(sample(1000, 5000));
		expect(t.listener).toHaveBeenCalledTimes(1);
		// The wall clock is set 5s back; noticed by a sample as well as by now()
		t.stepWall(-5000);
		t.clock.addSample(sample(1100, 5000));
		expect(t.listener).toHaveBeenCalledTimes(2);
		t.clock.now();
		expect(t.listener).toHaveBeenCalledTimes(2);
	});

	it("doesn't notify for drift", () => {
		const t = clocks();
		t.clock.now();
		// 200ms of divergence, 2ms at a time
		for (let i = 0; i < 100; i++) {
			t.advance(200);
			t.stepWall(2);
			t.clock.now();
		}
		expect(t.listener).not.toHaveBeenCalled();
	});

	it("doesn't notify on the first reading", () => {
		// The wall clock is far from the monotonic clock from the start
		const t = clocks();
		t.clock.now();
		t.clock.now();
		expect(t.listener).not.toHaveBeenCalled();
	});
});

describe('ServerClock.addAnswer', () => {
	const fields = { clientSentAt: 1000, serverReceivedAt: 6050, serverSentAt: 6150 };

	it('steps a fresh clock to the offset of a PONG with all three clock fields', () => {
		let local = 1200;
		const clock = new ServerClock(() => local);
		expect(clock.addAnswer(new Message(MESSAGE_TYPE.PONG, fields), 1200)).toBe(true);
		expect(clock.offsetMs).toBeCloseTo(5000);
		local += 100;
		expect(clock.now()).toBeCloseTo(6300);
	});

	it('leaves the clock alone for a CLIENT_EVENT, or a PONG without the fields', () => {
		const clock = new ServerClock(() => 1200);
		expect(clock.addAnswer(new Message(MESSAGE_TYPE.CLIENT_EVENT, fields), 1200)).toBe(false);
		expect(
			clock.addAnswer(new Message(MESSAGE_TYPE.PONG, { ...fields, serverSentAt: undefined }), 1200)
		).toBe(false);
		expect(clock.addAnswer(new Message(MESSAGE_TYPE.PONG, {}), 1200)).toBe(false);
		expect(clock.offsetMs).toBeNull();
	});
});

describe('clockSampleFrom', () => {
	const fields = { clientSentAt: 1000, serverReceivedAt: 6050, serverSentAt: 6150 };

	it('reads a sample from PONG, ADVANCE_GAME_TIME and COMMAND_ACK answers', () => {
		for (const type of [
			MESSAGE_TYPE.PONG,
			MESSAGE_TYPE.ADVANCE_GAME_TIME,
			MESSAGE_TYPE.COMMAND_ACK
		]) {
			expect(clockSampleFrom(new Message(type, { ...fields, success: true }), 1200)).toEqual({
				...fields,
				clientReceivedAt: 1200
			});
		}
	});

	it('is null for other messages or without all three times', () => {
		expect(clockSampleFrom(new Message(MESSAGE_TYPE.CLIENT_EVENT, fields), 1200)).toBeNull();
		expect(
			clockSampleFrom(new Message(MESSAGE_TYPE.PONG, { ...fields, clientSentAt: undefined }), 1200)
		).toBeNull();
		expect(clockSampleFrom(new Message(MESSAGE_TYPE.PONG, { timestamp: 'x' }), 1200)).toBeNull();
		expect(clockSampleFrom(new Message(MESSAGE_TYPE.PONG, null), 1200)).toBeNull();
	});
});

describe('stampClientSentAt', () => {
	it('stamps PING, ADVANCE_GAME_TIME and GAME_COMMAND requests', () => {
		for (const type of [
			MESSAGE_TYPE.PING,
			MESSAGE_TYPE.ADVANCE_GAME_TIME,
			MESSAGE_TYPE.GAME_COMMAND
		]) {
			const message = new Message(type, { gameId: 'g' });
			stampClientSentAt(message, 1234);
			expect(message.payload).toEqual({ gameId: 'g', clientSentAt: 1234 });
		}
	});

	it('leaves other messages, and non-object payloads, alone', () => {
		const other = new Message(MESSAGE_TYPE.SYNC_STATE, { gameId: 'g' });
		stampClientSentAt(other, 1234);
		expect(other.payload).toEqual({ gameId: 'g' });
		const empty = new Message(MESSAGE_TYPE.PING, null);
		stampClientSentAt(empty, 1234);
		expect(empty.payload).toBeNull();
	});
});
