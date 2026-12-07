import { describe, it, expect, vi } from 'vitest';
import type { ClockSyncFields } from 'astriarch-engine';
import { TIME_ADVANCE_STALE_MS, TimeAdvanceRequests } from './timeAdvanceRequests';

function setup() {
	let now = 1000;
	const payloads: ClockSyncFields[] = [];
	// A new payload per request, as websocket.ts queues one
	const send = vi.fn((): ClockSyncFields => {
		const payload: ClockSyncFields = {};
		payloads.push(payload);
		return payload;
	});
	const recordArrivalResolution = vi.fn();
	const requests = new TimeAdvanceRequests({ send, now: () => now, recordArrivalResolution });
	return {
		requests,
		send,
		recordArrivalResolution,
		/**
		 * Stamps the last request's payload with `clientSentAt` = now, standing in for
		 * processNextOutgoingMessage, and returns the stamp (what its answer echoes).
		 */
		stamp(): number {
			payloads[payloads.length - 1]!.clientSentAt = now;
			return now;
		},
		/** Sends a request and stamps it; returns the stamp. */
		send1(): number {
			expect(requests.request()).toBe(true);
			return this.stamp();
		},
		advance(ms: number) {
			now += ms;
		},
		get now() {
			return now;
		}
	};
}

describe('TimeAdvanceRequests', () => {
	it('sends when nothing is in flight', () => {
		const { requests, send } = setup();
		expect(requests.request()).toBe(true);
		expect(send).toHaveBeenCalledTimes(1);
	});

	it('defers while a request is in flight, collapsing several deferrals into one', () => {
		const t = setup();
		const a = t.send1();
		expect(t.requests.request()).toBe(false);
		expect(t.requests.request()).toBe(false);
		expect(t.send).toHaveBeenCalledTimes(1);
		expect(t.requests.onAnswered(a)).toBe(true);
		expect(t.send).toHaveBeenCalledTimes(2);
		const b = t.stamp();
		t.requests.onAnswered(b);
		expect(t.send).toHaveBeenCalledTimes(2);
	});

	it('releases the deferred request only on the answer, exactly once', () => {
		const t = setup();
		const a = t.send1();
		t.requests.request();
		expect(t.send).toHaveBeenCalledTimes(1);
		t.requests.onAnswered(a);
		expect(t.send).toHaveBeenCalledTimes(2);
		// Its own answer releases nothing more
		t.requests.onAnswered(t.stamp());
		expect(t.send).toHaveBeenCalledTimes(2);
	});

	it("keeps the released request in flight until its own answer (A's ack doesn't clear B)", () => {
		const t = setup();
		// A in flight, B deferred
		const a = t.send1();
		t.requests.request();
		// A's CLIENT_EVENT comes first: nothing happens (the class isn't told about it)
		// A's ack: B is sent and is now in flight
		t.requests.onAnswered(a);
		expect(t.send).toHaveBeenCalledTimes(2);
		const b = t.stamp();
		// A further request waits for B's ack
		expect(t.requests.request()).toBe(false);
		expect(t.send).toHaveBeenCalledTimes(2);
		t.requests.onAnswered(b);
		expect(t.send).toHaveBeenCalledTimes(3);
	});

	it("ignores a late answer for a lost request (A goes stale, B is sent, A's ack arrives)", () => {
		const t = setup();
		const a = t.send1();
		t.advance(TIME_ADVANCE_STALE_MS);
		// A is treated as lost: B is sent
		const b = t.send1();
		const bSentAt = t.requests.sentAt;
		// C is deferred behind B
		expect(t.requests.request()).toBe(false);
		t.advance(100);
		// A's late ack: B stays in flight, C is not sent, nothing is recorded
		expect(t.requests.onAnswered(a)).toBe(false);
		expect(t.requests.sentAt).toBe(bSentAt);
		expect(t.send).toHaveBeenCalledTimes(2);
		expect(t.recordArrivalResolution).not.toHaveBeenCalled();
		// B's own ack releases C
		expect(t.requests.onAnswered(b)).toBe(true);
		expect(t.send).toHaveBeenCalledTimes(3);
	});

	it('times an arrival resolution against the request it belongs to', () => {
		const t = setup();
		t.send1();
		t.advance(TIME_ADVANCE_STALE_MS);
		const b = t.send1();
		const bSentAt = t.requests.sentAt!;
		// A's CLIENT_EVENT resolves an arrival, then A's late ack: nothing recorded
		t.advance(50);
		t.requests.onArrivalResolved();
		t.requests.onAnswered(bSentAt - TIME_ADVANCE_STALE_MS);
		expect(t.recordArrivalResolution).not.toHaveBeenCalled();
		// B's CLIENT_EVENT resolves an arrival, then B's ack: timed from B
		t.advance(70);
		t.requests.onArrivalResolved();
		const resolvedAt = t.now;
		t.advance(10);
		t.requests.onAnswered(b);
		expect(t.recordArrivalResolution).toHaveBeenCalledTimes(1);
		expect(t.recordArrivalResolution).toHaveBeenCalledWith(resolvedAt - bSentAt);
	});

	it('ignores answers while nothing is in flight', () => {
		const t = setup();
		expect(t.requests.onAnswered(1000)).toBe(false);
		expect(t.requests.onAnswered()).toBe(false);
		expect(t.send).not.toHaveBeenCalled();
		expect(t.requests.sentAt).toBeNull();
	});

	it('ignores resolutions while nothing is in flight', () => {
		const t = setup();
		t.requests.onArrivalResolved();
		const a = t.send1();
		t.advance(100);
		t.requests.onAnswered(a);
		expect(t.recordArrivalResolution).not.toHaveBeenCalled();
	});

	it('accepts an answer without clientSentAt (older server)', () => {
		const t = setup();
		t.send1();
		t.requests.request();
		t.advance(80);
		t.requests.onArrivalResolved();
		expect(t.requests.onAnswered()).toBe(true);
		expect(t.recordArrivalResolution).toHaveBeenCalledWith(80);
		expect(t.send).toHaveBeenCalledTimes(2);
	});

	it('drops the deferred request but keeps the one in flight (full state sync)', () => {
		const t = setup();
		const a = t.send1();
		t.requests.request();
		t.requests.dropDeferred();
		expect(t.requests.sentAt).not.toBeNull();
		expect(t.requests.request()).toBe(false);
		t.requests.dropDeferred();
		t.requests.onAnswered(a);
		expect(t.send).toHaveBeenCalledTimes(1);
		expect(t.requests.request()).toBe(true);
	});

	it('allows sending again after a reset (socket closed)', () => {
		const t = setup();
		t.send1();
		t.requests.request();
		t.requests.reset();
		expect(t.requests.sentAt).toBeNull();
		const b = t.send1();
		expect(t.send).toHaveBeenCalledTimes(2);
		// The deferred request was dropped by the reset
		t.requests.onAnswered(b);
		expect(t.send).toHaveBeenCalledTimes(2);
	});

	it('treats a request unanswered for TIME_ADVANCE_STALE_MS as lost', () => {
		const t = setup();
		t.send1();
		t.advance(TIME_ADVANCE_STALE_MS - 1);
		expect(t.requests.request()).toBe(false);
		t.advance(1);
		expect(t.requests.request()).toBe(true);
		expect(t.send).toHaveBeenCalledTimes(2);
		expect(t.requests.sentAt).toBe(t.now);
	});

	it('leaves nothing in flight when sending throws', () => {
		const { requests, send } = setup();
		send.mockImplementationOnce(() => {
			throw new Error('No active game session');
		});
		expect(() => requests.request()).toThrow('No active game session');
		expect(requests.sentAt).toBeNull();
		expect(requests.request()).toBe(true);
	});

	it('reports when the in-flight request was sent', () => {
		const t = setup();
		expect(t.requests.sentAt).toBeNull();
		const a = t.send1();
		const sentAt = t.now;
		t.advance(100);
		expect(t.requests.sentAt).toBe(sentAt);
		t.requests.request();
		t.advance(50);
		t.requests.onAnswered(a);
		// The released request was sent at the answer
		expect(t.requests.sentAt).toBe(sentAt + 150);
		t.requests.onAnswered(t.stamp());
		expect(t.requests.sentAt).toBeNull();
	});
});
