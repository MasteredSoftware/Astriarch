import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { writable } from 'svelte/store';
import {
	ClientEventType,
	GameCommandType,
	MESSAGE_TYPE,
	type ClientEvent,
	type ClockSyncFields,
	type IMessage,
	type SetWaypointCommand
} from 'astriarch-engine';
import { TIME_ADVANCE_STALE_MS } from './timeAdvanceRequests';

// websocket.ts and gameStore.ts import each other; the time-advance path doesn't
// touch the game stores, so stand them in.
vi.mock('#lib/stores/gameStore.ts', () => ({
	clientGameModel: writable(null),
	isGameRunning: writable(false),
	gameGrid: writable(null),
	gameActions: {
		pauseGame: vi.fn(),
		resumeGame: vi.fn(),
		clearPendingArrivalFleet: vi.fn(() => false)
	}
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
	it('the host sends no time advances on a timer: the server plays the game (#123)', async () => {
		const { ws } = await connected();
		const { multiplayerGameStore } = await import('#lib/stores/multiplayerGameStore.ts');
		multiplayerGameStore.setPlayerPosition(0);

		// As when a game starts or resumes, and when the host returns from a pause
		ws.answer(MESSAGE_TYPE.GAME_RESUMED, { gameId: 'g1' });
		await flush();
		// Past the old host interval (10s), before the first ping (20s)
		await vi.advanceTimersByTimeAsync(15_000);

		expect(ws.framesOfType(MESSAGE_TYPE.ADVANCE_GAME_TIME)).toHaveLength(0);
	});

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

	it("a wall-clock step back doesn't hold a lost time advance in flight", async () => {
		let mono = 1000;
		let wall = performance.timeOrigin + mono;
		vi.spyOn(performance, 'now').mockImplementation(() => mono);
		vi.spyOn(Date, 'now').mockImplementation(() => wall);
		const { service, ws } = await connected();

		service.requestGameTimeAdvancement();
		expect(ws.framesOfType(MESSAGE_TYPE.ADVANCE_GAME_TIME)).toHaveLength(1);

		// The wall clock steps 10s back; the answer never comes
		wall -= 10_000;
		mono += TIME_ADVANCE_STALE_MS + 1;
		wall += TIME_ADVANCE_STALE_MS + 1;

		// Stale on the monotonic clock, so the lost request no longer blocks this one
		service.requestGameTimeAdvancement();
		expect(ws.framesOfType(MESSAGE_TYPE.ADVANCE_GAME_TIME)).toHaveLength(2);
	});
});

describe('WebSocketService command round trips', () => {
	it("a wall-clock step forward doesn't inflate the command round trip", async () => {
		let mono = 1000;
		let wall = performance.timeOrigin + mono;
		vi.spyOn(performance, 'now').mockImplementation(() => mono);
		vi.spyOn(Date, 'now').mockImplementation(() => wall);
		const { service, ws } = await connected();
		const { clientGameModel, gameGrid } = await import('#lib/stores/gameStore.ts');
		const { serverRoundTrip, DEFAULT_ROUND_TRIP_MS, ROUND_TRIP_SMOOTHING } = await import(
			'./serverRoundTrip'
		);
		// Only what sendCommand and the CLIENT_EVENT path read
		const model = {
			currentCycle: 0,
			mainPlayer: { lastEventChecksum: '' },
			mainPlayerOwnedPlanets: {}
		};
		(clientGameModel as unknown as { set(v: unknown): void }).set(model);
		(gameGrid as unknown as { set(v: unknown): void }).set({});
		const event = {
			type: ClientEventType.WAYPOINT_SET,
			affectedPlayerIds: [],
			data: { planetId: 1, waypointPlanetId: 2 }
		} as unknown as ClientEvent;
		// The engine instance websocket.ts loaded (connected() resets the module registry)
		const { CommandProcessor } = await import('astriarch-engine');
		vi.spyOn(CommandProcessor, 'processCommand').mockReturnValue({
			success: true,
			events: [event]
		});

		const command = {
			type: GameCommandType.SET_WAYPOINT,
			playerId: 'p1',
			timestamp: Date.now(),
			planetId: 1,
			waypointPlanetId: 2
		} as unknown as SetWaypointCommand;
		const commandId = service.sendCommand(command);
		expect(commandId).not.toBeNull();

		// The server answers 200ms later, while the wall clock steps 10s forward
		mono += 200;
		wall += 10_200;
		ws.answer(MESSAGE_TYPE.CLIENT_EVENT, {
			events: [{ ...event, sourceCommandId: commandId }],
			currentCycle: 0
		});
		await flush();

		expect(serverRoundTrip.samples).toBe(1);
		const expected = DEFAULT_ROUND_TRIP_MS + (200 - DEFAULT_ROUND_TRIP_MS) * ROUND_TRIP_SMOOTHING;
		expect(serverRoundTrip.ms).toBeCloseTo(expected);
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
