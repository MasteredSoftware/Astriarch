import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import http from "http";
import { EventEmitter } from "events";
import WebSocket from "ws";
import { MESSAGE_TYPE } from "astriarch-engine";

// The server is compiled to CommonJS, where `require("ws")` has `WebSocket.Server`; Vitest
// would load the ESM wrapper, whose default export lacks it
vi.mock("ws", async () => {
  const { createRequire } = await import("node:module");
  const ws = createRequire(__filename)("ws");
  return { ...ws, default: ws };
});

// A started game's client model isn't under test here
vi.mock("astriarch-engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("astriarch-engine")>()),
  constructClientGameModel: () => ({}),
}));

import { WebSocketServer } from "./WebSocketServer";
import { GameController } from "../controllers/GameControllerWebSocket";
import { Session } from "../models";
import { logger } from "../utils/logger";

const T0 = 1_800_000_000_000;
const OPEN = -1;
const EASY = 1;

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** Lets every pending promise settle. Only `Date` is faked, so setImmediate is real. */
async function flush(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setImmediate(r));
  }
}

interface FakeSocket extends EventEmitter {
  readyState: number;
  send: ReturnType<typeof vi.fn>;
}

describe("WebSocketServer message order", () => {
  let server: WebSocketServer;

  /** Opens a connection through the server's real connection handler. */
  function connect(): FakeSocket {
    const ws = Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN, send: vi.fn() }) as FakeSocket;
    (server as any).wss.emit("connection", ws, { headers: {} });
    return ws;
  }

  /** Delivers a raw message from the fake client, as the ws library does. */
  function emit(ws: FakeSocket, type: MESSAGE_TYPE, payload: unknown): void {
    ws.emit("message", JSON.stringify({ type, payload }));
  }

  /** The messages sent to a fake client, parsed. */
  function sent(ws: FakeSocket): { type: MESSAGE_TYPE; payload: any }[] {
    return ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
  }

  function optionsChange(name: string, extra: object = {}) {
    return { gameId: "g1", gameOptions: { name, ...extra } };
  }

  /** An updateGameOptions answer echoing the options it was given. */
  function optionsResult(data: { gameOptions: any }) {
    return {
      success: true,
      game: { _id: "g1", name: data.gameOptions.name, gameOptions: data.gameOptions, players: [] },
    } as any;
  }

  beforeEach(() => {
    vi.spyOn(logger, "info").mockImplementation(() => {});
    vi.spyOn(logger, "debug").mockImplementation(() => {});
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    vi.spyOn(logger, "error").mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    server = new WebSocketServer(http.createServer());
    vi.spyOn(Session, "findOneAndUpdate").mockResolvedValue(null as any);
    vi.spyOn(GameController, "listLobbyGames").mockResolvedValue([] as any);
    vi.spyOn(GameController, "listLobbyGamesForSessions").mockResolvedValue(new Map());
    vi.spyOn(GameController, "getChatRoomWithSessions").mockResolvedValue(null);
  });

  afterEach(() => {
    server.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("handles a client's messages one at a time, in arrival order", async () => {
    const d1 = deferred();
    const updateGameOptions = vi
      .spyOn(GameController, "updateGameOptions")
      .mockImplementationOnce(async (data) => {
        await d1.promise;
        return optionsResult(data);
      })
      .mockImplementation(async (data) => optionsResult(data));
    const ws = connect();

    emit(ws, MESSAGE_TYPE.CHANGE_GAME_OPTIONS, optionsChange("A"));
    emit(ws, MESSAGE_TYPE.CHANGE_GAME_OPTIONS, optionsChange("B"));
    await flush();

    expect(updateGameOptions).toHaveBeenCalledTimes(1);
    expect(updateGameOptions.mock.calls[0][0].gameOptions.name).toBe("A");

    d1.resolve();
    await flush();

    expect(updateGameOptions).toHaveBeenCalledTimes(2);
    expect(updateGameOptions.mock.calls[1][0].gameOptions.name).toBe("B");
    const answers = sent(ws).filter((m) => m.type === MESSAGE_TYPE.CHANGE_GAME_OPTIONS);
    expect(answers.map((m) => m.payload.name)).toEqual(["A", "B"]);
  });

  it("a START_GAME right after option changes reads the last change (#93)", async () => {
    // An in-memory game at the GameController boundary: each options update reads the stored
    // options, waits (the database), then saves its whole merged copy
    let stored: any = { name: "g", opponentOptions: [{ type: OPEN }] };
    const waits = [deferred(), deferred()];
    let call = 0;
    vi.spyOn(GameController, "updateGameOptions").mockImplementation(async (data) => {
      const read = structuredClone(stored);
      await waits[call++].promise;
      stored = { ...read, ...data.gameOptions };
      return optionsResult({ gameOptions: stored });
    });
    const startReads: number[] = [];
    vi.spyOn(GameController, "startGame").mockImplementation(async () => {
      const type = stored.opponentOptions[0].type;
      startReads.push(type);
      return type === OPEN
        ? { success: false, error: "Not enough players to start game" }
        : ({ success: true, game: { _id: "g1", gameState: {}, players: [] } } as any);
    });
    const ws = connect();

    emit(ws, MESSAGE_TYPE.CHANGE_GAME_OPTIONS, optionsChange("g", { opponentOptions: [{ type: OPEN }] }));
    emit(ws, MESSAGE_TYPE.CHANGE_GAME_OPTIONS, optionsChange("g", { opponentOptions: [{ type: EASY }] }));
    emit(ws, MESSAGE_TYPE.START_GAME, { gameId: "g1" });
    await flush();
    // The order that lost the update: the fast (Easy) save first, then the slow (Open) one
    waits[1].resolve();
    await flush();
    waits[0].resolve();
    await flush();

    expect(stored.opponentOptions[0].type).toBe(EASY);
    expect(startReads).toEqual([EASY]);
    const starts = sent(ws).filter((m) => m.type === MESSAGE_TYPE.START_GAME);
    expect(starts.map((m) => m.payload.success)).toEqual([true]);
  });

  it("stamps each message's receipt time on arrival, not when its turn comes", async () => {
    const d1 = deferred();
    vi.spyOn(GameController, "updateGameOptions").mockImplementation(async (data) => {
      await d1.promise;
      return optionsResult(data);
    });
    const ws = connect();

    emit(ws, MESSAGE_TYPE.CHANGE_GAME_OPTIONS, optionsChange("A"));
    await flush();
    vi.setSystemTime(T0 + 300);
    emit(ws, MESSAGE_TYPE.PING, { clientSentAt: 5 });
    await flush();
    vi.setSystemTime(T0 + 1000);
    d1.resolve();
    await flush();

    const pongs = sent(ws).filter((m) => m.type === MESSAGE_TYPE.PONG);
    expect(pongs).toHaveLength(1);
    expect(pongs[0].payload).toMatchObject({
      clientSentAt: 5,
      serverReceivedAt: T0 + 300,
      serverSentAt: T0 + 1000,
    });
  });

  it("refreshes lastPing on arrival, not when the message's turn comes", async () => {
    const d1 = deferred();
    vi.spyOn(GameController, "updateGameOptions").mockImplementation(async (data) => {
      await d1.promise;
      return optionsResult(data);
    });
    const ws = connect();
    const [client] = [...(server as any).clients.values()];

    emit(ws, MESSAGE_TYPE.CHANGE_GAME_OPTIONS, optionsChange("A"));
    await flush();
    vi.setSystemTime(T0 + 40_000);
    emit(ws, MESSAGE_TYPE.PING, { clientSentAt: 5 });
    await flush();

    // Still waiting behind the slow message, but the client is alive
    expect(client.lastPing.getTime()).toBe(T0 + 40_000);

    // Any frame counts, even one that can't be parsed
    vi.setSystemTime(T0 + 41_000);
    ws.emit("message", "{");
    await flush();
    expect(client.lastPing.getTime()).toBe(T0 + 41_000);

    d1.resolve();
    await flush();
  });

  it("a message whose handling fails doesn't hold up the next", async () => {
    const error = new Error("boom");
    const handleMessage = (server as any).handleMessage.bind(server);
    vi.spyOn(server as any, "handleMessage")
      .mockRejectedValueOnce(error)
      .mockImplementation((...args: unknown[]) => handleMessage(...args));
    const ws = connect();

    emit(ws, MESSAGE_TYPE.PING, { clientSentAt: 1 });
    emit(ws, MESSAGE_TYPE.PING, { clientSentAt: 2 });
    await flush();

    expect(logger.error).toHaveBeenCalledWith(expect.any(String), error);
    const pongs = sent(ws).filter((m) => m.type === MESSAGE_TYPE.PONG);
    expect(pongs.map((m) => m.payload.clientSentAt)).toEqual([2]);
  });

  it("different clients' messages still run in parallel", async () => {
    const d1 = deferred();
    vi.spyOn(GameController, "updateGameOptions").mockImplementation(async (data) => {
      await d1.promise;
      return optionsResult(data);
    });
    const ws1 = connect();
    const ws2 = connect();

    emit(ws1, MESSAGE_TYPE.CHANGE_GAME_OPTIONS, optionsChange("A"));
    emit(ws2, MESSAGE_TYPE.PING, { clientSentAt: 7 });
    await flush();

    expect(sent(ws2).filter((m) => m.type === MESSAGE_TYPE.PONG)).toHaveLength(1);
    expect(sent(ws1)).toHaveLength(0);

    d1.resolve();
    await flush();
    expect(sent(ws1).filter((m) => m.type === MESSAGE_TYPE.CHANGE_GAME_OPTIONS)).toHaveLength(1);
  });

  /** Makes the disconnect's Session update (connectionStatus) return `result`; other updates resolve. */
  function disconnectUpdate(result: () => Promise<unknown>): ReturnType<typeof vi.fn> {
    return vi
      .spyOn(Session, "findOneAndUpdate")
      .mockImplementation(((_filter: unknown, update: { connectionStatus?: string }) =>
        update?.connectionStatus ? result() : Promise.resolve(null)) as any) as any;
  }

  /** Two option changes, the first slow; the connection closes while the second is queued. */
  async function closeWhileQueued(): Promise<{ updateGameOptions: ReturnType<typeof vi.fn>; ws: FakeSocket }> {
    const d1 = deferred();
    const updateGameOptions = vi
      .spyOn(GameController, "updateGameOptions")
      .mockImplementationOnce(async (data) => {
        await d1.promise;
        return optionsResult(data);
      })
      .mockImplementation(async (data) => optionsResult(data));
    const ws = connect();

    emit(ws, MESSAGE_TYPE.CHANGE_GAME_OPTIONS, optionsChange("A"));
    emit(ws, MESSAGE_TYPE.CHANGE_GAME_OPTIONS, optionsChange("B"));
    await flush();
    ws.readyState = WebSocket.CLOSED;
    ws.emit("close");
    d1.resolve();
    await flush();
    return { updateGameOptions: updateGameOptions as any, ws };
  }

  it("messages still queued when the client disconnects are dropped, even while the disconnect is in progress", async () => {
    // The disconnect's database update doesn't settle during the test
    disconnectUpdate(() => new Promise(() => {}));

    const { updateGameOptions, ws } = await closeWhileQueued();

    expect(updateGameOptions).toHaveBeenCalledTimes(1);
    expect(ws.send).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(expect.stringMatching(/Dropping message .* closed/));
  });

  it("messages still queued when the client disconnects are dropped, also when the disconnect's database update fails", async () => {
    disconnectUpdate(() => Promise.reject(new Error("db down")));

    const { updateGameOptions } = await closeWhileQueued();

    expect(updateGameOptions).toHaveBeenCalledTimes(1);
    expect((server as any).clients.size).toBe(0);
    expect((server as any).sessionLookup.size).toBe(0);
  });

  it("handles a disconnection once when the socket reports an error and then closes", async () => {
    const update = disconnectUpdate(() => Promise.resolve(null));
    const ws = connect();

    ws.emit("error", new Error("reset"));
    ws.emit("close");
    await flush();

    const disconnects = update.mock.calls.filter((c) => (c[1] as any)?.connectionStatus === "disconnected");
    expect(disconnects).toHaveLength(1);
  });

  it("logs a failed game start", async () => {
    vi.spyOn(GameController, "startGame").mockResolvedValue({
      success: false,
      error: "Not enough players to start game",
    });
    const ws = connect();

    emit(ws, MESSAGE_TYPE.START_GAME, { gameId: "g1" });
    await flush();

    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/g1.*Not enough players to start game/));
    const starts = sent(ws).filter((m) => m.type === MESSAGE_TYPE.START_GAME);
    expect(starts.map((m) => m.payload)).toEqual([{ success: false, error: "Not enough players to start game" }]);
  });
});
