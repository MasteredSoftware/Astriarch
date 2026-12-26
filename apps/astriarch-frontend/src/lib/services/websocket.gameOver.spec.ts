import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get, writable } from 'svelte/store';
import {
	GameCommandType,
	MESSAGE_TYPE,
	type ClockSyncFields,
	type IMessage
} from 'astriarch-engine';

// websocket.ts and gameStore.ts import each other; the game over path doesn't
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

	/** Delivers a server message. */
	answer(type: MESSAGE_TYPE, payload: Record<string, unknown>): void {
		this.onmessage?.({ data: JSON.stringify({ type, payload }) });
	}
}

/** Lets pending promise callbacks (the session fetch, the incoming queue) run. */
async function flush(): Promise<void> {
	for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

vi.mock('#lib/services/audioService.ts', () => ({ audioService: { endGame: vi.fn() } }));

type Service = (typeof import('./websocket'))['webSocketService'];

/** A fresh WebSocketService (the module is a singleton), connected to a fake socket in game g1. */
async function connected(): Promise<{
	service: Service;
	ws: FakeWebSocket;
	store: (typeof import('#lib/stores/multiplayerGameStore.ts'))['multiplayerGameStore'];
}> {
	vi.resetModules();
	const { webSocketService } = await import('./websocket');
	const { multiplayerGameStore } = await import('#lib/stores/multiplayerGameStore.ts');
	const connecting = webSocketService.connect('ws://test');
	await flush();
	const ws = FakeWebSocket.last!;
	ws.open();
	await connecting;
	multiplayerGameStore.setGameId('g1');
	multiplayerGameStore.setPlayerPosition(0);
	return { service: webSocketService, ws, store: multiplayerGameStore };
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

/** The GAME_OVER payload the server sends (see WebSocketServer.handleGameOver). */
function gameOver(playerWon: boolean, winnerPosition: number) {
	return {
		winningPlayer: { id: `player_${winnerPosition}`, name: 'Winner', position: winnerPosition },
		playerWon,
		score: 1207,
		allHumansDestroyed: false
	};
}

function eliminated(playerName: string) {
	return { playerName, playerId: 'player_1', gameId: 'g1', reason: 'destroyed' };
}

describe('WebSocketService game over', () => {
	it("takes the win from the server's playerWon, not from the winning position", async () => {
		const { ws, store } = await connected();

		// A loser at position 0, with a winner at position 0 as older servers sent it
		ws.answer(MESSAGE_TYPE.GAME_OVER, gameOver(false, 0));
		await flush();

		expect(get(store).gameOver).toMatchObject({ gameEnded: true, playerWon: false });
	});

	it('shows a win the server reports', async () => {
		const { ws, store } = await connected();

		ws.answer(MESSAGE_TYPE.GAME_OVER, gameOver(true, 0));
		await flush();

		expect(get(store).gameOver).toMatchObject({
			gameEnded: true,
			playerWon: true,
			finalScore: 1207
		});
	});

	it('closes the "player destroyed" modal when the last enemy is destroyed', async () => {
		const { ws, store } = await connected();

		ws.answer(MESSAGE_TYPE.PLAYER_ELIMINATED, eliminated('Computer 1'));
		ws.answer(MESSAGE_TYPE.PLAYER_ELIMINATED, eliminated('Computer 2'));
		await flush();
		expect(get(store).playerEliminatedModal?.show).toBe(true);

		ws.answer(MESSAGE_TYPE.GAME_OVER, gameOver(true, 0));
		await flush();

		expect(get(store).playerEliminatedModal).toBeNull();
		expect(get(store).gameOver?.gameEnded).toBe(true);
	});

	it('shows no "player destroyed" modal once the game is over', async () => {
		const { ws, store } = await connected();

		ws.answer(MESSAGE_TYPE.GAME_OVER, gameOver(true, 0));
		ws.answer(MESSAGE_TYPE.PLAYER_ELIMINATED, eliminated('Computer 2'));
		await flush();

		expect(get(store).playerEliminatedModal).toBeNull();
	});

	it('sends no time advances or game commands once the game is over', async () => {
		const { service, ws } = await connected();

		ws.answer(MESSAGE_TYPE.GAME_OVER, gameOver(true, 0));
		await flush();
		const sentBefore = ws.sent.length;
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

		service.requestGameTimeAdvancement();
		const commandId = service.sendCommand({
			type: GameCommandType.QUEUE_PRODUCTION_ITEM,
			playerId: 'player_0',
			timestamp: Date.now()
		} as Parameters<Service['sendCommand']>[0]);
		await flush();

		expect(commandId).toBeNull();
		// Not even attempted: no "Failed to send game command"
		expect(errors).not.toHaveBeenCalled();
		expect(ws.sent.length).toBe(sentBefore);
		expect(ws.framesOfType(MESSAGE_TYPE.ADVANCE_GAME_TIME)).toHaveLength(0);
		expect(ws.framesOfType(MESSAGE_TYPE.GAME_COMMAND)).toHaveLength(0);
	});

	describe('when this player is destroyed but the game goes on', () => {
		const destroyed = {
			winningPlayer: null,
			playerWon: false,
			score: 5,
			gameData: null,
			allHumansDestroyed: false
		};

		it('a destroyed host keeps advancing time for the others', async () => {
			const { ws, store } = await connected();
			ws.answer(MESSAGE_TYPE.GAME_RESUMED, { gameId: 'g1' });
			await flush();

			ws.answer(MESSAGE_TYPE.GAME_OVER, destroyed);
			await flush();
			await vi.advanceTimersByTimeAsync(10000);

			expect(ws.framesOfType(MESSAGE_TYPE.ADVANCE_GAME_TIME)).toHaveLength(1);
			expect(get(store).gameOver?.gameEnded).toBe(true);
		});

		it('still processes game commands', async () => {
			const { service, ws } = await connected();
			const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

			ws.answer(MESSAGE_TYPE.GAME_OVER, destroyed);
			await flush();

			// The game over guard doesn't return early: the command reaches the model check, which
			// has no game model in this spec
			service.sendCommand({
				type: GameCommandType.QUEUE_PRODUCTION_ITEM,
				playerId: 'player_0',
				timestamp: Date.now()
			} as Parameters<Service['sendCommand']>[0]);

			expect(errors).toHaveBeenCalledWith(
				'Failed to send game command:',
				expect.objectContaining({ message: 'No game model or grid available' })
			);
		});
	});
});
