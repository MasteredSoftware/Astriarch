import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
	ERROR_TYPE,
	MESSAGE_TYPE,
	Message,
	type ClientModelData,
	type IMessage
} from 'astriarch-engine';
import { get, type Writable } from 'svelte/store';

// websocket.ts and gameStore.ts import each other: the game stores are stood in
vi.mock('#lib/stores/gameStore.ts', async () => {
	const { writable } = await import('svelte/store');
	return {
		clientGameModel: writable<unknown>(null),
		isGameRunning: writable(false),
		gameGrid: writable(null),
		gameActions: {
			applyServerGameSpeed: vi.fn(),
			clearGameSpeedSwitches: vi.fn(),
			dropGameSpeedSwitchesThrough: vi.fn(),
			selectHomePlanet: vi.fn(),
			pauseGame: vi.fn(),
			resumeGame: vi.fn(),
			clearPendingArrivalFleet: vi.fn(() => false),
			clearAllPendingArrivalFleets: vi.fn(),
			applyResumeClock: vi.fn()
		}
	};
});

/** A socket that records sent frames and lets the test open, answer and close it. */
class FakeWebSocket {
	static readonly CONNECTING = 0;
	static readonly OPEN = 1;
	static readonly CLOSING = 2;
	static readonly CLOSED = 3;
	static all: FakeWebSocket[] = [];

	readyState = FakeWebSocket.CONNECTING;
	readonly sent: string[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: string }) => void) | null = null;
	onclose: (() => void) | null = null;
	onerror: ((error: unknown) => void) | null = null;
	readonly close = vi.fn(() => {
		// A dead connection: the close handshake never completes, so no close event
	});

	constructor(readonly url: string) {
		FakeWebSocket.all.push(this);
	}

	static get last(): FakeWebSocket {
		const ws = FakeWebSocket.all[FakeWebSocket.all.length - 1];
		if (!ws) throw new Error('no socket opened');
		return ws;
	}

	send(data: string): void {
		this.sent.push(data);
	}

	open(): void {
		this.readyState = FakeWebSocket.OPEN;
		this.onopen?.();
	}

	/** The server or network closed it. */
	closedByPeer(): void {
		this.readyState = FakeWebSocket.CLOSED;
		this.onclose?.();
	}

	types(): MESSAGE_TYPE[] {
		return this.sent.map((data) => (JSON.parse(data) as IMessage<unknown>).type);
	}

	answer(type: MESSAGE_TYPE, payload: Record<string, unknown>): void {
		this.onmessage?.({ data: JSON.stringify({ type, payload }) });
	}
}

/** Lets pending promise callbacks (the session fetch, the queues) run. */
async function flush(): Promise<void> {
	for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
	// The outgoing queue sends each next message on a 0ms timer
	await vi.advanceTimersByTimeAsync(0);
}

type Service = (typeof import('./websocket'))['webSocketService'];

/** The service's private parts these specs reach into. */
interface Internals {
	pendingCommands: Map<string, unknown>;
	messageQueue: unknown[];
	syncAfterUnansweredCommand(commandId: string): void;
}

function internals(service: Service): Internals {
	return service as unknown as Internals;
}

/** A fresh WebSocketService (the module is a singleton) in running game g1, on an open socket. */
async function inGame() {
	vi.resetModules();
	const { webSocketService } = await import('./websocket');
	const { multiplayerGameStore } = await import('#lib/stores/multiplayerGameStore.ts');
	const store = (await import('#lib/stores/gameStore.ts')) as unknown as {
		clientGameModel: Writable<unknown>;
		gameActions: {
			selectHomePlanet: ReturnType<typeof vi.fn>;
			applyResumeClock: ReturnType<typeof vi.fn>;
			resumeGame: ReturnType<typeof vi.fn>;
		};
	};
	const connecting = webSocketService.connect('ws://test');
	await flush();
	FakeWebSocket.last.open();
	await connecting;
	multiplayerGameStore.setGameId('g1');
	multiplayerGameStore.setCurrentView('game');
	return {
		service: webSocketService as Service,
		gameStore: multiplayerGameStore,
		clientGameModel: store.clientGameModel,
		actions: store.gameActions
	};
}

/** The service's reconnect after a close: its backoff timer, the session fetch, the new socket. */
async function reconnect(): Promise<FakeWebSocket> {
	const before = FakeWebSocket.all.length;
	await vi.advanceTimersByTimeAsync(1000);
	await flush();
	expect(FakeWebSocket.all.length).toBe(before + 1);
	const ws = FakeWebSocket.last;
	ws.open();
	await flush();
	return ws;
}

function model(nextFleetId: number): ClientModelData {
	return {
		currentCycle: 5,
		lastSnapshotTime: 1_800_000_000_000,
		gameOptions: { gameSpeed: 1 },
		mainPlayer: { id: 'player1', nextFleetId },
		mainPlayerOwnedPlanets: {}
	} as unknown as ClientModelData;
}

beforeEach(() => {
	FakeWebSocket.all = [];
	vi.useFakeTimers({
		toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance']
	});
	vi.stubGlobal('WebSocket', FakeWebSocket);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => ({ ok: true, status: 200 }))
	);
	vi.stubGlobal('window', {
		setInterval: (handler: () => void, ms: number) => setInterval(handler, ms),
		clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
		setTimeout: (handler: () => void, ms: number) => setTimeout(handler, ms),
		clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
	});
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'debug').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('WebSocketService reconnects (#96)', () => {
	it('resumes the game on the new connection, after the messages queued while disconnected', async () => {
		const { service } = await inGame();
		const first = FakeWebSocket.last;
		first.closedByPeer();
		service.requestStateSync();

		const second = await reconnect();

		expect(second.types()).toEqual([
			MESSAGE_TYPE.PING,
			MESSAGE_TYPE.SYNC_STATE,
			MESSAGE_TYPE.RESUME_GAME
		]);
		expect(JSON.parse(second.sent[2]!).payload).toEqual({ gameId: 'g1' });
		expect(first.types()).not.toContain(MESSAGE_TYPE.RESUME_GAME);
	});

	it("doesn't resume on reconnect when not in a running game", async () => {
		const { gameStore } = await inGame();
		gameStore.setCurrentView('lobby');
		FakeWebSocket.last.closedByPeer();

		const second = await reconnect();

		expect(second.types()).not.toContain(MESSAGE_TYPE.RESUME_GAME);
	});

	it("the resume after a reconnect is a full sync that keeps the player's selection", async () => {
		const { service, clientGameModel, actions } = await inGame();
		clientGameModel.set(model(14));
		FakeWebSocket.last.closedByPeer();
		const second = await reconnect();
		// A command applied here before the drop: the resumed model has its effect (or not)
		const pending = internals(service).pendingCommands;
		pending.set('c1', { timestamp: 0, type: 'SEND_SHIPS', events: [], acked: false });

		second.answer(MESSAGE_TYPE.RESUME_GAME, { clientGameModel: model(9), playerPosition: 0 });
		await flush();

		expect(pending.size).toBe(0);
		expect(actions.selectHomePlanet).not.toHaveBeenCalled();
		// Commands queued behind the resume used ids from the old counter
		expect(get(clientGameModel)).toMatchObject({
			mainPlayer: { nextFleetId: 14 }
		});
	});

	it('a resume from the lobby still selects the home planet', async () => {
		const { gameStore, actions } = await inGame();
		gameStore.setCurrentView('lobby');

		FakeWebSocket.last.answer(MESSAGE_TYPE.RESUME_GAME, { clientGameModel: model(1) });
		await flush();

		expect(actions.selectHomePlanet).toHaveBeenCalled();
	});

	describe('a socket that stops answering', () => {
		it('is dropped when a ping gets no answer, and the service reconnects and resumes', async () => {
			await inGame();
			const dead = FakeWebSocket.last;

			// The 20s ping, then 15s without a word
			await vi.advanceTimersByTimeAsync(20_000 + 15_000);
			await flush();

			expect(dead.close).toHaveBeenCalled();
			const second = await reconnect();
			expect(second.types()).toContain(MESSAGE_TYPE.RESUME_GAME);
		});

		it('is kept while anything arrives after the ping', async () => {
			await inGame();
			const ws = FakeWebSocket.last;

			await vi.advanceTimersByTimeAsync(20_000 + 5_000);
			ws.answer(MESSAGE_TYPE.GAME_LIST_UPDATED, { games: [] });
			await vi.advanceTimersByTimeAsync(10_000);
			await flush();

			expect(ws.close).not.toHaveBeenCalled();
			expect(FakeWebSocket.all).toHaveLength(1);
		});

		it("a dropped socket's late close doesn't start a second reconnect", async () => {
			await inGame();
			const dead = FakeWebSocket.last;
			await vi.advanceTimersByTimeAsync(20_000 + 15_000);
			await flush();

			dead.closedByPeer();
			await reconnect();
			await vi.advanceTimersByTimeAsync(5000);
			await flush();

			expect(FakeWebSocket.all).toHaveLength(2);
		});
	});

	it('a NOT_IN_GAME answer resumes the game once', async () => {
		await inGame();
		const ws = FakeWebSocket.last;

		ws.answer(MESSAGE_TYPE.ERROR, { error: 'Not in a game', errorType: ERROR_TYPE.NOT_IN_GAME });
		ws.answer(MESSAGE_TYPE.ERROR, { error: 'Not in a game', errorType: ERROR_TYPE.NOT_IN_GAME });
		await flush();

		expect(ws.types().filter((t) => t === MESSAGE_TYPE.RESUME_GAME)).toHaveLength(1);
	});

	describe('a failed resume after a reconnect', () => {
		const resumes = (ws: FakeWebSocket) =>
			ws.types().filter((t) => t === MESSAGE_TYPE.RESUME_GAME).length;
		const resumeFailed = {
			error: 'Failed to resume game',
			errorType: ERROR_TYPE.RESUME_FAILED
		};

		async function reconnected() {
			const game = await inGame();
			FakeWebSocket.last.closedByPeer();
			const second = await reconnect();
			return { ...game, second };
		}

		it('lets a later NOT_IN_GAME resume again', async () => {
			const { second } = await reconnected();

			second.answer(MESSAGE_TYPE.ERROR, resumeFailed);
			second.answer(MESSAGE_TYPE.ERROR, {
				error: 'Not in a game',
				errorType: ERROR_TYPE.NOT_IN_GAME
			});
			await flush();

			expect(resumes(second)).toBe(2);
		});

		it("doesn't end the pending resume on an untyped error", async () => {
			const { second } = await reconnected();

			second.answer(MESSAGE_TYPE.ERROR, { error: 'Client not in a game' });
			second.answer(MESSAGE_TYPE.ERROR, {
				error: 'Not in a game',
				errorType: ERROR_TYPE.NOT_IN_GAME
			});
			await flush();

			expect(resumes(second)).toBe(1);
		});

		it('ends the pending resume on a RESUME_GAME answer without a model', async () => {
			const { second } = await reconnected();

			second.answer(MESSAGE_TYPE.RESUME_GAME, {});
			second.answer(MESSAGE_TYPE.ERROR, {
				error: 'Not in a game',
				errorType: ERROR_TYPE.NOT_IN_GAME
			});
			await flush();

			expect(resumes(second)).toBe(2);
		});

		it('syncs again for an unanswered command', async () => {
			const { service, second } = await reconnected();

			second.answer(MESSAGE_TYPE.ERROR, resumeFailed);
			await flush();
			internals(service).syncAfterUnansweredCommand('c1');
			await flush();

			expect(second.types()).toContain(MESSAGE_TYPE.SYNC_STATE);
		});

		describe('the error toast', () => {
			const notInGame = { error: 'Not in a game', errorType: ERROR_TYPE.NOT_IN_GAME };
			type Notes = { id: string; type: string; message: string }[];
			// Toasts shown so far: the store keeps one copy of a repeated message (the newest),
			// so count each arrival by id rather than the copies held.
			const shown = new WeakMap<object, Set<string>>();
			const watch = (gameStore: { notifications: Parameters<typeof get>[0] }) => {
				const ids = new Set<string>();
				shown.set(gameStore, ids);
				gameStore.notifications.subscribe((notes: unknown) => {
					for (const n of notes as Notes) {
						if (n.type === 'error' && n.message === 'Failed to resume game') ids.add(n.id);
					}
				});
			};
			const toasts = (gameStore: { notifications: Parameters<typeof get>[0] }) =>
				shown.get(gameStore)?.size ?? 0;

			it('is shown once for failures in a row', async () => {
				const { gameStore, second } = await reconnected();
				watch(gameStore);

				second.answer(MESSAGE_TYPE.ERROR, resumeFailed);
				second.answer(MESSAGE_TYPE.ERROR, notInGame);
				second.answer(MESSAGE_TYPE.ERROR, resumeFailed);
				await flush();

				expect(resumes(second)).toBe(2);
				expect(toasts(gameStore)).toBe(1);
			});

			it('is shown again after a resume succeeds', async () => {
				const { gameStore, second } = await reconnected();
				watch(gameStore);

				second.answer(MESSAGE_TYPE.ERROR, resumeFailed);
				second.answer(MESSAGE_TYPE.ERROR, notInGame);
				second.answer(MESSAGE_TYPE.RESUME_GAME, { clientGameModel: model(1) });
				second.answer(MESSAGE_TYPE.ERROR, notInGame);
				second.answer(MESSAGE_TYPE.ERROR, resumeFailed);
				await flush();

				expect(toasts(gameStore)).toBe(2);
			});

			it('is shown again on the next connection', async () => {
				const { gameStore, second } = await reconnected();
				watch(gameStore);

				second.answer(MESSAGE_TYPE.ERROR, resumeFailed);
				second.closedByPeer();
				const third = await reconnect();
				third.answer(MESSAGE_TYPE.ERROR, resumeFailed);
				await flush();

				expect(toasts(gameStore)).toBe(2);
			});

			it("is shown every time for a failed resume that wasn't after a reconnect", async () => {
				const { gameStore } = await inGame();
				watch(gameStore);
				const ws = FakeWebSocket.last;

				ws.answer(MESSAGE_TYPE.ERROR, resumeFailed);
				ws.answer(MESSAGE_TYPE.ERROR, resumeFailed);
				await flush();

				expect(toasts(gameStore)).toBe(2);
			});
		});
	});

	describe('a command the server never answers', () => {
		it('asks for a state sync, once for several', async () => {
			const { service } = await inGame();
			const ws = FakeWebSocket.last;

			internals(service).syncAfterUnansweredCommand('c1');
			internals(service).syncAfterUnansweredCommand('c2');
			await flush();

			expect(ws.types().filter((t) => t === MESSAGE_TYPE.SYNC_STATE)).toHaveLength(1);
		});

		it('leaves the sync to the resume while disconnected or rejoining', async () => {
			const { service } = await inGame();
			const ws = FakeWebSocket.last;
			ws.answer(MESSAGE_TYPE.ERROR, { error: 'Not in a game', errorType: ERROR_TYPE.NOT_IN_GAME });
			await flush();

			internals(service).syncAfterUnansweredCommand('c1');
			ws.closedByPeer();
			internals(service).syncAfterUnansweredCommand('c2');
			await flush();

			expect(ws.types()).not.toContain(MESSAGE_TYPE.SYNC_STATE);
		});

		it('is still waiting in the outgoing queue: no sync', async () => {
			const { service } = await inGame();
			const ws = FakeWebSocket.last;
			internals(service).messageQueue.push(
				new Message(MESSAGE_TYPE.GAME_COMMAND, { command: { commandId: 'c1' } })
			);

			internals(service).syncAfterUnansweredCommand('c1');
			await flush();

			expect(ws.types()).not.toContain(MESSAGE_TYPE.SYNC_STATE);
		});
	});
});

describe('WebSocketService GAME_RESUMED (#100)', () => {
	// The stood-in store module outlives each test: start from clean call records
	beforeEach(() => vi.clearAllMocks());

	it("applies the server's resume clock before restarting the game loop", async () => {
		const { actions } = await inGame();
		const order: string[] = [];
		actions.applyResumeClock.mockImplementation(() => order.push('clock'));
		actions.resumeGame.mockImplementation(() => order.push('loop'));

		FakeWebSocket.last.answer(MESSAGE_TYPE.GAME_RESUMED, {
			gameId: 'g1',
			resumedAt: 1_800_000_123_000,
			resumeCycle: 7.5,
			gameSpeed: 3
		});
		await flush();

		expect(actions.applyResumeClock).toHaveBeenCalledWith({
			resumedAt: 1_800_000_123_000,
			resumeCycle: 7.5,
			gameSpeed: 3
		});
		expect(order).toEqual(['clock', 'loop']);
	});

	it('an older server without the clock still resumes the loop', async () => {
		const { actions } = await inGame();

		FakeWebSocket.last.answer(MESSAGE_TYPE.GAME_RESUMED, { gameId: 'g1' });
		await flush();

		expect(actions.applyResumeClock).not.toHaveBeenCalled();
		expect(actions.resumeGame).toHaveBeenCalled();
	});
});
