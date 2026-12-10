import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
	GameSpeed,
	MESSAGE_TYPE,
	type ClientModelData,
	type Grid,
	type IMessage
} from 'astriarch-engine';
import type { Writable } from 'svelte/store';
import type { GameSpeedSwitches } from '#lib/stores/gameSpeedSwitch.ts';

// websocket.ts and gameStore.ts import each other. The game stores are stood in, except the
// speed-switch queue: gameActions delegates to one real GameSpeedSwitches, so these specs check
// what the START_GAME and RESUME_GAME handlers do to the queue. The applyServerGameSpeed
// stand-in mirrors the real early return when there is no model, and the queuing.
vi.mock('#lib/stores/gameStore.ts', async () => {
	const { GameSpeedSwitches } = await vi.importActual<
		typeof import('#lib/stores/gameSpeedSwitch.ts')
	>('#lib/stores/gameSpeedSwitch.ts');
	const { writable, get } = await import('svelte/store');
	const switches = new GameSpeedSwitches();
	const clientGameModel = writable<unknown>(null);
	return {
		__speedSwitches: switches,
		clientGameModel,
		isGameRunning: writable(false),
		gameGrid: writable(null),
		gameActions: {
			// Mirrors the real applyServerGameSpeed: no model, no change; a change with a switch
			// point is queued
			applyServerGameSpeed: vi.fn(
				(newSpeed: GameSpeed, switchedAt?: number, switchCycle?: number) => {
					if (!get(clientGameModel)) return;
					if (switchedAt !== undefined) switches.add({ newSpeed, switchedAt, switchCycle });
				}
			),
			clearGameSpeedSwitches: vi.fn(() => switches.clear()),
			dropGameSpeedSwitchesThrough: vi.fn((t: number) => switches.dropThrough(t)),
			selectHomePlanet: vi.fn(),
			pauseGame: vi.fn(),
			resumeGame: vi.fn(),
			clearPendingArrivalFleet: vi.fn(() => false),
			clearAllPendingArrivalFleets: vi.fn()
		}
	};
});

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
	frames(): IMessage<Record<string, unknown>>[] {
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

/** A fresh WebSocketService (the module is a singleton), connected to a fake socket in game g1. */
async function connected() {
	vi.resetModules();
	const { webSocketService } = await import('./websocket');
	const { multiplayerGameStore } = await import('#lib/stores/multiplayerGameStore.ts');
	const connecting = webSocketService.connect('ws://test');
	await flush();
	const ws = FakeWebSocket.last!;
	ws.open();
	await connecting;
	multiplayerGameStore.setGameId('g1');
	const store = (await import('#lib/stores/gameStore.ts')) as unknown as {
		__speedSwitches: GameSpeedSwitches;
		clientGameModel: Writable<unknown>;
		gameActions: {
			clearGameSpeedSwitches: ReturnType<typeof vi.fn>;
			dropGameSpeedSwitchesThrough: ReturnType<typeof vi.fn>;
		};
	};
	return {
		service: webSocketService as Service,
		ws,
		switches: store.__speedSwitches,
		clientGameModel: store.clientGameModel,
		actions: store.gameActions
	};
}

beforeEach(() => {
	FakeWebSocket.last = null;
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

const SWITCHED_AT = 1_800_000_010_000;

function model(lastSnapshotTime: number, gameSpeed = GameSpeed.NORMAL): ClientModelData {
	return {
		currentCycle: 5,
		lastSnapshotTime,
		gameOptions: { gameSpeed }
	} as unknown as ClientModelData;
}

/** Stands in for the engine advance: only moves the model's clock. */
function fakeAdvance(cgm: ClientModelData, _grid: Grid, now: number) {
	return {
		clientGameModel: { ...cgm, lastSnapshotTime: now } as ClientModelData,
		fleetsArrivingOnUnownedPlanets: [],
		notifications: []
	};
}

async function sendSpeedChange(ws: FakeWebSocket) {
	ws.answer(MESSAGE_TYPE.GAME_SPEED_ADJUSTMENT, {
		newSpeed: GameSpeed.FAST,
		switchedAt: SWITCHED_AT,
		switchCycle: 5
	});
	await flush();
}

describe('WebSocketService speed switches on resume and start', () => {
	it('RESUME_GAME keeps a switch the resumed model was read before, and it applies on the next tick', async () => {
		const { ws, switches, actions, clientGameModel } = await connected();
		// A reconnect without a page reload: the model exists before the resume
		clientGameModel.set(model(SWITCHED_AT - 2000));
		await sendSpeedChange(ws);
		expect(switches.size).toBe(1);

		const snapshot = SWITCHED_AT - 500;
		ws.answer(MESSAGE_TYPE.RESUME_GAME, { clientGameModel: model(snapshot) });
		await flush();

		expect(actions.clearGameSpeedSwitches).not.toHaveBeenCalled();
		expect(actions.dropGameSpeedSwitchesThrough).toHaveBeenCalledWith(snapshot);
		expect(switches.size).toBe(1);

		const result = switches.advance(model(snapshot), {} as Grid, SWITCHED_AT + 1000, fakeAdvance);
		expect(result.clientGameModel.gameOptions.gameSpeed).toBe(GameSpeed.FAST);
	});

	it('RESUME_GAME drops a switch the resumed model already includes', async () => {
		const { ws, switches, clientGameModel } = await connected();
		// A reconnect without a page reload: the model exists before the resume
		clientGameModel.set(model(SWITCHED_AT - 2000));
		await sendSpeedChange(ws);

		ws.answer(MESSAGE_TYPE.RESUME_GAME, {
			clientGameModel: model(SWITCHED_AT + 100, GameSpeed.FAST)
		});
		await flush();

		expect(switches.size).toBe(0);
	});

	it('START_GAME clears the queue, even for a switch after the new game snapshot', async () => {
		const { ws, switches, actions, clientGameModel } = await connected();
		// A reconnect without a page reload: the model exists before the resume
		clientGameModel.set(model(SWITCHED_AT - 2000));
		await sendSpeedChange(ws);
		expect(switches.size).toBe(1);

		ws.answer(MESSAGE_TYPE.START_GAME, { success: true, gameState: model(SWITCHED_AT - 500) });
		await flush();

		expect(actions.clearGameSpeedSwitches).toHaveBeenCalled();
		expect(switches.size).toBe(0);
	});
});
