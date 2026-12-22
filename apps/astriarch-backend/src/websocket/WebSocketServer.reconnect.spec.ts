import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import http from "http";
import { EventEmitter } from "events";
import WebSocket from "ws";
import { ERROR_TYPE, MESSAGE_TYPE } from "astriarch-engine";

// The server is compiled to CommonJS, where `require("ws")` has `WebSocket.Server`; Vitest
// would load the ESM wrapper, whose default export lacks it
vi.mock("ws", async () => {
  const { createRequire } = await import("node:module");
  const ws = createRequire(__filename)("ws");
  return { ...ws, default: ws };
});

// A resumed game's client model isn't under test here
vi.mock("astriarch-engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("astriarch-engine")>()),
  constructClientGameModel: () => ({}),
}));

import { WebSocketServer } from "./WebSocketServer";
import { GameController } from "../controllers/GameControllerWebSocket";
import { Session, Game } from "../models";
import { ChatMessageModel } from "../models/ChatMessage";
import { logger } from "../utils/logger";

const GAME_ID = "g1";

/** An in-progress game with two human players (s1 and s2) and a computer player. */
function game() {
  return {
    id: GAME_ID,
    status: "in_progress",
    players: [
      { sessionId: "s1", position: 0, Id: "player1", isAI: false, destroyed: false, name: "One" },
      { sessionId: "s2", position: 1, Id: "player2", isAI: false, destroyed: false, name: "Two" },
      { position: 2, Id: "player3", isAI: true, destroyed: false, name: "Computer 1" },
    ],
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** Lets every pending promise settle. setImmediate is never faked here. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setImmediate(r));
  }
}

interface FakeSocket extends EventEmitter {
  readyState: number;
  send: ReturnType<typeof vi.fn>;
  ping: ReturnType<typeof vi.fn>;
  terminate: ReturnType<typeof vi.fn>;
}

describe("WebSocketServer reconnects (#96)", () => {
  let server: WebSocketServer;
  let statusUpdates: ReturnType<typeof vi.fn>;

  /** Opens a connection for `sessionId` through the server's real connection handler. */
  function connect(sessionId: string): FakeSocket {
    const ws = Object.assign(new EventEmitter(), {
      readyState: WebSocket.OPEN,
      send: vi.fn(),
      ping: vi.fn(),
      // As the ws library does: the socket is destroyed, then `close` is emitted
      terminate: vi.fn(() => {
        ws.readyState = WebSocket.CLOSED;
        ws.emit("close");
      }),
    }) as FakeSocket;
    (server as any).wss.emit("connection", ws, { headers: { session: sessionId } });
    return ws;
  }

  function close(ws: FakeSocket): void {
    ws.readyState = WebSocket.CLOSED;
    ws.emit("close");
  }

  /** Delivers a raw message from the fake client, as the ws library does. */
  function emit(ws: FakeSocket, type: MESSAGE_TYPE, payload: unknown = {}): void {
    ws.emit("message", JSON.stringify({ type, payload }));
  }

  function sent(ws: FakeSocket): { type: MESSAGE_TYPE; payload: any }[] {
    return ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
  }

  function sentTypes(ws: FakeSocket): MESSAGE_TYPE[] {
    return sent(ws).map((m) => m.type);
  }

  async function resume(ws: FakeSocket): Promise<void> {
    emit(ws, MESSAGE_TYPE.RESUME_GAME, { gameId: GAME_ID });
    await flush();
  }

  function room(): string[] {
    return [...(((server as any).gameRooms as Map<string, Set<string>>).get(GAME_ID) ?? [])];
  }

  /** The connection sessionLookup maps the session to. */
  function lookup(sessionId: string): unknown {
    const clientId = (server as any).sessionLookup.get(sessionId);
    return clientId ? (server as any).clients.get(clientId)?.ws : undefined;
  }

  function disconnectedStatusUpdates(): unknown[] {
    return statusUpdates.mock.calls.filter((c) => (c[1] as any)?.connectionStatus === "disconnected");
  }

  beforeEach(() => {
    vi.spyOn(logger, "info").mockImplementation(() => {});
    vi.spyOn(logger, "debug").mockImplementation(() => {});
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    vi.spyOn(logger, "error").mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    server = new WebSocketServer(http.createServer());
    // The session comes from the request, standing in for the signed cookie
    vi.spyOn(server as any, "extractSessionId").mockImplementation((req: any) => req.headers.session);
    statusUpdates = vi.spyOn(Session, "findOneAndUpdate").mockResolvedValue(null as any) as any;
    vi.spyOn(Game, "findById").mockResolvedValue(game() as any);
    vi.spyOn(ChatMessageModel, "find").mockReturnValue({
      sort: () => ({ limit: () => ({ exec: async () => [] }) }),
    } as any);
    vi.spyOn(GameController, "resumeGame").mockImplementation(async ({ sessionId }) => ({
      success: true,
      gameData: {} as any,
      player: game().players.find((p) => p.sessionId === sessionId) as any,
    }));
    vi.spyOn(GameController, "resetGameSnapshotTime").mockResolvedValue(true);
    vi.spyOn(GameController, "advanceGameStateWithOptionalCommand").mockResolvedValue({
      success: true,
      events: [],
      currentCycle: 1,
    } as any);
  });

  afterEach(() => {
    server.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("an unresumed connection closing after a reconnect leaves the new connection working (the production incident)", async () => {
    const other = connect("s2");
    await resume(other);
    // A reconnect that never resumed, then a page reload that did
    const stale = connect("s1");
    const fresh = connect("s1");
    await resume(fresh);

    close(stale);
    await flush();

    expect(lookup("s1")).toBe(fresh);
    expect(room()).toEqual(expect.arrayContaining(["s1", "s2"]));
    emit(fresh, MESSAGE_TYPE.PING, { clientSentAt: 1 });
    emit(fresh, MESSAGE_TYPE.SYNC_STATE, { gameId: GAME_ID });
    await flush();
    expect(sentTypes(fresh)).toContain(MESSAGE_TYPE.PONG);
    expect(sentTypes(fresh)).toContain(MESSAGE_TYPE.SYNC_STATE);
    expect(GameController.advanceGameStateWithOptionalCommand).toHaveBeenCalledWith(GAME_ID, {
      connectedSessionIds: new Set(["s1", "s2"]),
    });
    expect(disconnectedStatusUpdates()).toHaveLength(0);
  });

  it("an old in-game connection closing after the player resumed elsewhere neither pauses the others nor unmaps the session", async () => {
    const other = connect("s2");
    await resume(other);
    const old = connect("s1");
    await resume(old);
    const fresh = connect("s1");
    await resume(fresh);
    other.send.mockClear();

    close(old);
    await flush();

    expect(lookup("s1")).toBe(fresh);
    expect(room()).toEqual(expect.arrayContaining(["s1", "s2"]));
    expect(sentTypes(other)).not.toContain(MESSAGE_TYPE.PLAYER_DISCONNECTED);
    expect(disconnectedStatusUpdates()).toHaveLength(0);
  });

  it("an old connection's slow cleanup doesn't undo a resume that happened during it", async () => {
    const other = connect("s2");
    await resume(other);
    const old = connect("s1");
    await resume(old);
    other.send.mockClear();
    // The disconnect's game read is slow; the player reconnects and resumes meanwhile
    const slowRead = deferred<unknown>();
    vi.spyOn(Game, "findById")
      .mockImplementationOnce(() => slowRead.promise as any)
      .mockResolvedValue(game() as any);

    close(old);
    await flush();
    const fresh = connect("s1");
    await resume(fresh);
    slowRead.resolve(game());
    await flush();

    expect(lookup("s1")).toBe(fresh);
    expect(room()).toEqual(expect.arrayContaining(["s1", "s2"]));
    expect(sentTypes(other)).not.toContain(MESSAGE_TYPE.PLAYER_DISCONNECTED);
  });

  it("a player's only connection closing still pauses the others and unmaps the session", async () => {
    const other = connect("s2");
    await resume(other);
    const only = connect("s1");
    await resume(only);

    close(only);
    await flush();

    expect(lookup("s1")).toBeUndefined();
    expect(room()).toEqual(["s2"]);
    expect(sentTypes(other)).toContain(MESSAGE_TYPE.PLAYER_DISCONNECTED);
    expect(disconnectedStatusUpdates()).toHaveLength(1);
  });

  it("an old connection closing while the new one hasn't resumed yet pauses the others", async () => {
    const other = connect("s2");
    await resume(other);
    const old = connect("s1");
    await resume(old);
    const fresh = connect("s1");
    other.send.mockClear();

    close(old);
    await flush();

    // The player isn't in the game until the new connection resumes
    expect(room()).toEqual(["s2"]);
    expect(sentTypes(other)).toContain(MESSAGE_TYPE.PLAYER_DISCONNECTED);
    expect(lookup("s1")).toBe(fresh);
    // Its status is still connected: the new connection is open
    expect(disconnectedStatusUpdates()).toHaveLength(0);
  });

  it("the newer connection closing hands the session back to an older one still open", async () => {
    const older = connect("s1");
    const newer = connect("s1");

    close(newer);
    await flush();

    expect(lookup("s1")).toBe(older);
    expect(disconnectedStatusUpdates()).toHaveLength(0);
  });

  it("answers a message on the connection it came on, not the session's newest", async () => {
    const older = connect("s1");
    const newer = connect("s1");

    emit(older, MESSAGE_TYPE.PING, { clientSentAt: 1 });
    await flush();

    expect(sentTypes(older)).toEqual([MESSAGE_TYPE.PONG]);
    expect(newer.send).not.toHaveBeenCalled();
  });

  describe("pause and resume (#100)", () => {
    it("a player's disconnection plays the game up to the pause, then pauses the others", async () => {
      const order: string[] = [];
      vi.spyOn(GameController, "advanceGameStateWithOptionalCommand").mockImplementation((async (
        _gameId: string,
        options?: { connectedSessionIds?: ReadonlySet<string> },
      ) => {
        order.push(`advance ${[...(options?.connectedSessionIds ?? [])].sort().join(",")}`);
        return { success: true, events: [], currentCycle: 1 };
      }) as any);
      const other = connect("s2");
      await resume(other);
      const leaving = connect("s1");
      await resume(leaving);
      let roomAtNotice: string[] = [];
      other.send.mockImplementation((data: string) => {
        const type = JSON.parse(data).type;
        order.push(type);
        if (type === MESSAGE_TYPE.PLAYER_DISCONNECTED) roomAtNotice = room();
      });

      close(leaving);
      await flush();

      // The advance counts the leaving player as connected: the time until now is played
      expect(order).toEqual(["advance s1,s2", MESSAGE_TYPE.PLAYER_DISCONNECTED]);
      // The server's pause starts when the clients are told: the leaver is already out of the room
      expect(roomAtNotice).toEqual(["s2"]);

      // From now on the game is paused: time advances pass the room without the player
      order.length = 0;
      emit(other, MESSAGE_TYPE.ADVANCE_GAME_TIME, { gameId: GAME_ID });
      await flush();
      expect(order[0]).toBe("advance s2");
    });

    it("the disconnect advance destroying the leaving player eliminates them without a pause notice", async () => {
      const engine = await import("astriarch-engine");
      vi.spyOn(engine.GameController, "calculateEndGamePoints").mockReturnValue(1);
      vi.spyOn(server as any, "saveHighScoreEntry").mockImplementation(() => {});
      const advanced = game();
      advanced.players[0].destroyed = true;
      vi.spyOn(GameController, "advanceGameStateWithOptionalCommand").mockResolvedValueOnce({
        success: true,
        events: [],
        currentCycle: 1,
        destroyedPlayers: [{ id: "player1", name: "One" }],
        gameEndConditions: { gameEnded: false, winningPlayer: null, allHumansDestroyed: false },
        game: advanced,
      } as any);
      const other = connect("s2");
      await resume(other);
      const leaving = connect("s1");
      await resume(leaving);
      other.send.mockClear();

      close(leaving);
      await flush();

      expect(sentTypes(other)).toContain(MESSAGE_TYPE.PLAYER_ELIMINATED);
      expect(sentTypes(other)).not.toContain(MESSAGE_TYPE.PLAYER_DISCONNECTED);
      expect(room()).toEqual(["s2"]);
    });

    it("the disconnect advance ending the game sends no pause notice", async () => {
      const engine = await import("astriarch-engine");
      vi.spyOn(engine.GameController, "calculateEndGamePoints").mockReturnValue(1);
      vi.spyOn(server as any, "saveHighScoreEntry").mockImplementation(() => {});
      const advanced = { ...game(), status: "completed" };
      vi.spyOn(GameController, "advanceGameStateWithOptionalCommand").mockResolvedValueOnce({
        success: true,
        events: [],
        currentCycle: 1,
        destroyedPlayers: [],
        gameEndConditions: { gameEnded: true, winningPlayer: null, allHumansDestroyed: false },
        game: advanced,
      } as any);
      const other = connect("s2");
      await resume(other);
      const leaving = connect("s1");
      await resume(leaving);
      other.send.mockClear();

      close(leaving);
      await flush();

      expect(sentTypes(other)).not.toContain(MESSAGE_TYPE.PLAYER_DISCONNECTED);
    });

    it("a reconnect resumed during the disconnect advance sends no pause notice and stays in the room", async () => {
      const other = connect("s2");
      await resume(other);
      const old = connect("s1");
      await resume(old);
      other.send.mockClear();
      let fresh: FakeSocket | undefined;
      vi.spyOn(GameController, "advanceGameStateWithOptionalCommand").mockImplementationOnce((async () => {
        fresh = connect("s1");
        await resume(fresh);
        return { success: true, events: [], currentCycle: 1 };
      }) as any);

      close(old);
      await flush();

      expect(sentTypes(other)).not.toContain(MESSAGE_TYPE.PLAYER_DISCONNECTED);
      expect(room()).toEqual(expect.arrayContaining(["s1", "s2"]));
      expect(lookup("s1")).toBe(fresh);
    });

    it("GAME_RESUMED carries the game's clock at resume", async () => {
      vi.spyOn(GameController, "resumeGame").mockImplementation(async ({ sessionId }) => ({
        success: true,
        gameData: {
          lastSnapshotTime: 1_800_000_123_000,
          currentCycle: 7.5,
          gameOptions: { gameSpeed: 3 },
        } as any,
        player: game().players.find((p) => p.sessionId === sessionId) as any,
      }));
      const other = connect("s2");
      await resume(other);
      expect(sentTypes(other)).toContain(MESSAGE_TYPE.GAME_PAUSED);

      const back = connect("s1");
      await resume(back);

      const resumed = sent(other).filter((m) => m.type === MESSAGE_TYPE.GAME_RESUMED);
      expect(resumed.map((m) => m.payload)).toEqual([
        { gameId: GAME_ID, resumedAt: 1_800_000_123_000, resumeCycle: 7.5, gameSpeed: 3 },
      ]);
      // The snapshot was reset before the clock was read
      expect(GameController.resetGameSnapshotTime).toHaveBeenCalledWith(GAME_ID);
    });
  });

  describe("the timeout sweep", () => {
    it("closes a quiet connection's socket and handles the disconnection once", async () => {
      const quiet = connect("s1");

      await vi.advanceTimersByTimeAsync(46_000);
      await flush();

      expect(quiet.terminate).toHaveBeenCalledTimes(1);
      expect(lookup("s1")).toBeUndefined();
      expect((server as any).clients.size).toBe(0);
      expect(disconnectedStatusUpdates()).toHaveLength(1);
    });

    it("keeps a connection that sends nothing but answers the protocol ping (a throttled background tab)", async () => {
      const quiet = connect("s1");
      quiet.ping.mockImplementation(() => quiet.emit("pong"));

      await vi.advanceTimersByTimeAsync(120_000);
      await flush();

      expect(quiet.ping).toHaveBeenCalled();
      expect(quiet.terminate).not.toHaveBeenCalled();
      expect(lookup("s1")).toBe(quiet);
    });

    it("timing out an old connection after a reconnect leaves the new one in the game", async () => {
      const other = connect("s2");
      await resume(other);
      const old = connect("s1");
      await resume(old);
      // Only the old connection goes quiet
      await vi.advanceTimersByTimeAsync(20_000);
      const fresh = connect("s1");
      await resume(fresh);
      other.send.mockClear();
      const keepAlive = setInterval(() => {
        emit(fresh, MESSAGE_TYPE.PING, {});
        emit(other, MESSAGE_TYPE.PING, {});
      }, 10_000);

      await vi.advanceTimersByTimeAsync(30_000);
      await flush();
      clearInterval(keepAlive);

      expect(old.terminate).toHaveBeenCalledTimes(1);
      expect(fresh.terminate).not.toHaveBeenCalled();
      expect(lookup("s1")).toBe(fresh);
      expect(room()).toEqual(expect.arrayContaining(["s1", "s2"]));
      expect(sentTypes(other)).not.toContain(MESSAGE_TYPE.PLAYER_DISCONNECTED);
      expect(disconnectedStatusUpdates()).toHaveLength(0);
    });
  });

  describe("requests from a connection that isn't in a game", () => {
    it("a SYNC_STATE is answered with NOT_IN_GAME, not a success that syncs nothing", async () => {
      const ws = connect("s1");

      emit(ws, MESSAGE_TYPE.SYNC_STATE, { gameId: GAME_ID });
      await flush();

      expect(sent(ws).map(({ type, payload }) => ({ type, errorType: payload.errorType }))).toEqual([
        { type: MESSAGE_TYPE.ERROR, errorType: ERROR_TYPE.NOT_IN_GAME },
      ]);
      expect(GameController.advanceGameStateWithOptionalCommand).not.toHaveBeenCalled();
    });

    it("a planet ships checksum check is answered with NOT_IN_GAME", async () => {
      const ws = connect("s1");

      emit(ws, MESSAGE_TYPE.PLANET_SHIPS_CHECKSUM_CHECK, {
        gameId: GAME_ID,
        planetId: 1,
        checksum: "x",
        clientCycle: 1,
      });
      await flush();

      expect(sent(ws).map(({ type, payload }) => ({ type, errorType: payload.errorType }))).toEqual([
        { type: MESSAGE_TYPE.ERROR, errorType: ERROR_TYPE.NOT_IN_GAME },
      ]);
    });
  });

  describe("a failed resume", () => {
    it("is answered with one RESUME_FAILED error, and the connection isn't put in the game", async () => {
      vi.spyOn(GameController, "resumeGame").mockResolvedValue({ success: false, error: "Game not found" } as any);
      const ws = connect("s1");

      await resume(ws);

      expect(sent(ws).map(({ type, payload }) => ({ type, ...payload }))).toEqual([
        { type: MESSAGE_TYPE.ERROR, error: "Game not found", errorType: ERROR_TYPE.RESUME_FAILED },
      ]);
      expect(room()).not.toContain("s1");
    });

    it("is answered with RESUME_FAILED when the lookup throws", async () => {
      vi.spyOn(Game, "findById").mockRejectedValue(new Error("db down"));
      const ws = connect("s1");

      await resume(ws);

      expect(sent(ws).map(({ type, payload }) => ({ type, ...payload }))).toEqual([
        { type: MESSAGE_TYPE.ERROR, error: "Failed to resume game", errorType: ERROR_TYPE.RESUME_FAILED },
      ]);
    });

    it("a RESUME_GAME without a gameId is answered with one RESUME_FAILED error", async () => {
      const ws = connect("s1");

      emit(ws, MESSAGE_TYPE.RESUME_GAME, {});
      await flush();

      expect(sent(ws).map(({ type, payload }) => ({ type, ...payload }))).toEqual([
        { type: MESSAGE_TYPE.ERROR, error: "Game ID is required", errorType: ERROR_TYPE.RESUME_FAILED },
      ]);
      expect(room()).not.toContain("s1");
    });

    it("a START_GAME without a gameId keeps its plain error, not RESUME_FAILED", async () => {
      const ws = connect("s1");

      emit(ws, MESSAGE_TYPE.START_GAME, {});
      await flush();

      expect(sent(ws).map(({ type, payload }) => ({ type, ...payload }))).toEqual([
        { type: MESSAGE_TYPE.ERROR, message: "Game ID is required" },
      ]);
    });
  });
});
