import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { writable } from 'svelte/store';
import { MESSAGE_TYPE, type ClockSyncFields, type IMessage } from 'astriarch-engine';

// websocket.ts and gameStore.ts import each other; the time-advance path doesn't
// touch the game stores, so stand them in.
vi.mock('#lib/stores/gameStore.ts', () => ({
	clientGameModel: writable(null),
	isGameRunning: writable(false),
	gameGrid: writable(null),
	gameActions: {}
}));

/** A socket that records sent frames and lets the test open it and deliver answers. */
class FakeWebSocket {
	static readonly CONNECTING = 0;
	static readonly OPEN = 1;
	static readonly CLOSING = 2;
	static readonly CLOSED = 3;
	static last: FakeWebSocket | null = null;

	readyState = FakeWebSocket.CONNECTING;
	readonly sent: string[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: string }) => void) | null = null;
	onclose: (() => void) | null = null;
	onerror: ((error: unknown) => void) | null = null;

	constructor(readonly url: string) {
		FakeWebSocket.last = this;
	}

	send(data: string): void {
		this.sent.push(data);
	}

	close(): void {
		this.readyState = FakeWebSocket.CLOSED;
	}

	open(): void {
		this.readyState = FakeWebSocket.OPEN;
		this.onopen?.();
	}

	/** The frames sent so far, parsed. */
	frames(): IMessage<ClockSyncFields & Record<string, unknown>>[] {
		return this.sent.map((data) => JSON.parse(data));
	}

	framesOfType(type: MESSAGE_TYPE) {
		return this.frames().filter((m) => m.type === type);
	}

	/** Delivers a server answer echoing `clientSentAt`. */
	answer(type: MESSAGE_TYPE, payload: Record<string, unknown>): void {
		this.onmessage?.({ data: JSON.stringify({ type, payload }) });
	}
}

/** Lets pending promise callbacks (the session fetch, the incoming queue) run. */
async function flush(): Promise<void> {
	for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

type Service = (typeof import('./websocket'))['webSocketService'];

/** The service's private time-advance state (see TimeAdvanceRequests). */
function timeAdvanceOf(service: Service): { sentAt: number | null } {
	return (service as unknown as { timeAdvance: { sentAt: number | null } }).timeAdvance;
}

/** A fresh WebSocketService (the module is a singleton), connected to a fake socket in game g1. */
async function connected(): Promise<{ service: Service; ws: FakeWebSocket }> {
	vi.resetModules();
	const { webSocketService } = await import('./websocket');
	const { multiplayerGameStore } = await import('#lib/stores/multiplayerGameStore.ts');
	const connecting = webSocketService.connect('ws://test');
	await flush();
	const ws = FakeWebSocket.last!;
	ws.open();
	await connecting;
	multiplayerGameStore.setGameId('g1');
	return { service: webSocketService, ws };
}

beforeEach(() => {
	FakeWebSocket.last = null;
	// Only timers: the ping interval and reconnects must not fire on their own
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
	vi.stubGlobal('WebSocket', FakeWebSocket);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => ({ ok: true, status: 200 }))
	);
	vi.stubGlobal('window', {
		setInterval: (handler: () => void, ms: number) => setInterval(handler, ms),
		clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id)
	});
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'debug').mockImplementation(() => {});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('WebSocketService time advances', () => {
	it('an ADVANCE_GAME_TIME answer echoing the sent clientSentAt clears the in-flight request', async () => {
		const { service, ws } = await connected();

		service.requestGameTimeAdvancement();
		const [advance] = ws.framesOfType(MESSAGE_TYPE.ADVANCE_GAME_TIME);
		const clientSentAt = advance!.payload.clientSentAt;
		expect(typeof clientSentAt).toBe('number');
		expect(timeAdvanceOf(service).sentAt).not.toBeNull();

		ws.answer(MESSAGE_TYPE.ADVANCE_GAME_TIME, {
			success: true,
			clientSentAt,
			serverReceivedAt: clientSentAt! + 10,
			serverSentAt: clientSentAt! + 11
		});
		await flush();

		expect(timeAdvanceOf(service).sentAt).toBeNull();
	});

	it('a request made while one is in flight is sent on the matching answer, not on a mismatched one', async () => {
		const { service, ws } = await connected();

		service.requestGameTimeAdvancement();
		const clientSentAt = ws.framesOfType(MESSAGE_TYPE.ADVANCE_GAME_TIME)[0]!.payload.clientSentAt!;
		// Deferred: one is in flight
		service.requestGameTimeAdvancement();
		expect(ws.framesOfType(MESSAGE_TYPE.ADVANCE_GAME_TIME)).toHaveLength(1);

		// A late answer to some other request
		ws.answer(MESSAGE_TYPE.ADVANCE_GAME_TIME, {
			success: true,
			clientSentAt: clientSentAt + 1,
			serverReceivedAt: clientSentAt + 10,
			serverSentAt: clientSentAt + 11
		});
		await flush();
		expect(ws.framesOfType(MESSAGE_TYPE.ADVANCE_GAME_TIME)).toHaveLength(1);

		ws.answer(MESSAGE_TYPE.ADVANCE_GAME_TIME, {
			success: true,
			clientSentAt,
			serverReceivedAt: clientSentAt + 10,
			serverSentAt: clientSentAt + 11
		});
		await flush();
		expect(ws.framesOfType(MESSAGE_TYPE.ADVANCE_GAME_TIME)).toHaveLength(2);
	});
});

describe('WebSocketService clock samples', () => {
	it('clock samples use one clock for sending and receiving', async () => {
		// The page's monotonic clock and wall clock agree until the wall clock steps
		let mono = 1000;
		let wall = performance.timeOrigin + mono;
		vi.spyOn(performance, 'now').mockImplementation(() => mono);
		vi.spyOn(Date, 'now').mockImplementation(() => wall);
		const { ws } = await connected();
		const { serverClock } = await import('#lib/services/serverClock.ts');

		const ping = ws.framesOfType(MESSAGE_TYPE.PING)[0]!;
		const clientSentAt = ping.payload.clientSentAt!;
		// The server's clock is 5000ms ahead; 50ms each way, no processing
		const serverAt = clientSentAt + 50 + 5000;
		// The wall clock steps 10s forward while the PING is out
		wall += 10_000;
		mono += 100;
		wall += 100;
		ws.answer(MESSAGE_TYPE.PONG, {
			clientSentAt,
			serverReceivedAt: serverAt,
			serverSentAt: serverAt
		});
		await flush();

		expect(serverClock.offsetMs).toBeCloseTo(5000);
	});

	it('sends one PING when the server clock reports a local clock jump', async () => {
		let mono = 1000;
		let wall = performance.timeOrigin + mono;
		vi.spyOn(performance, 'now').mockImplementation(() => mono);
		vi.spyOn(Date, 'now').mockImplementation(() => wall);
		const { ws } = await connected();
		const { serverClock } = await import('#lib/services/serverClock.ts');
		serverClock.now();
		expect(ws.framesOfType(MESSAGE_TYPE.PING)).toHaveLength(1);

		// The computer slept for 60s: the wall clock ran on, the monotonic clock didn't
		wall += 60_000;
		mono += 10;
		wall += 10;
		// The game tick reads the clock
		serverClock.now();
		serverClock.now();
		expect(ws.framesOfType(MESSAGE_TYPE.PING)).toHaveLength(2);
	});
});
