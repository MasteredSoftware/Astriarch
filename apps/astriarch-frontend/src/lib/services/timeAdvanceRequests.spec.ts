import { describe, it, expect, vi } from 'vitest';
import { TIME_ADVANCE_STALE_MS, TimeAdvanceRequests } from './timeAdvanceRequests';

function setup() {
	let now = 1000;
	const send = vi.fn();
	const requests = new TimeAdvanceRequests({ send, now: () => now });
	return {
		requests,
		send,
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
		const { requests, send } = setup();
		requests.request();
		expect(requests.request()).toBe(false);
		expect(requests.request()).toBe(false);
		expect(send).toHaveBeenCalledTimes(1);
		requests.onAnswered();
		expect(send).toHaveBeenCalledTimes(2);
		requests.onAnswered();
		expect(send).toHaveBeenCalledTimes(2);
	});

	it('releases the deferred request only on the answer, exactly once', () => {
		const { requests, send } = setup();
		requests.request();
		requests.request();
		expect(send).toHaveBeenCalledTimes(1);
		requests.onAnswered();
		expect(send).toHaveBeenCalledTimes(2);
		// Its own answer releases nothing more
		requests.onAnswered();
		expect(send).toHaveBeenCalledTimes(2);
	});

	it("keeps the released request in flight until its own answer (A's ack doesn't clear B)", () => {
		const { requests, send } = setup();
		// A in flight, B deferred
		requests.request();
		requests.request();
		// A's CLIENT_EVENT comes first: nothing happens (the class isn't told about it)
		// A's ack: B is sent and is now in flight
		requests.onAnswered();
		expect(send).toHaveBeenCalledTimes(2);
		// A further request waits for B's ack
		expect(requests.request()).toBe(false);
		expect(send).toHaveBeenCalledTimes(2);
		requests.onAnswered();
		expect(send).toHaveBeenCalledTimes(3);
	});

	it('drops the deferred request but keeps the one in flight (full state sync)', () => {
		const { requests, send } = setup();
		requests.request();
		requests.request();
		requests.dropDeferred();
		expect(requests.sentAt).not.toBeNull();
		expect(requests.request()).toBe(false);
		requests.dropDeferred();
		requests.onAnswered();
		expect(send).toHaveBeenCalledTimes(1);
		expect(requests.request()).toBe(true);
	});

	it('allows sending again after a reset (socket closed)', () => {
		const { requests, send } = setup();
		requests.request();
		requests.request();
		requests.reset();
		expect(requests.sentAt).toBeNull();
		expect(requests.request()).toBe(true);
		expect(send).toHaveBeenCalledTimes(2);
		// The deferred request was dropped by the reset
		requests.onAnswered();
		expect(send).toHaveBeenCalledTimes(2);
	});

	it('treats a request unanswered for TIME_ADVANCE_STALE_MS as lost', () => {
		const t = setup();
		t.requests.request();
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
		t.requests.request();
		const sentAt = t.now;
		t.advance(100);
		expect(t.requests.sentAt).toBe(sentAt);
		t.requests.request();
		t.advance(50);
		t.requests.onAnswered();
		// The released request was sent at the answer
		expect(t.requests.sentAt).toBe(sentAt + 150);
		t.requests.onAnswered();
		expect(t.requests.sentAt).toBeNull();
	});
});
