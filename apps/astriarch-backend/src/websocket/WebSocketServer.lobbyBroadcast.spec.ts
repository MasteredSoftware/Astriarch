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

/**
 * Lobby broadcasts (#107): every connected session is sent its own game list, so each session's
 * isMember reflects that session, and a started game refreshes the lobby of sessions outside it.
 */

/** Lets every pending promise settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setImmediate(r));
  }
}

interface FakeSocket extends EventEmitter {
  readyState: number;
  send: ReturnType<typeof vi.fn>;
}

describe("WebSocketServer lobby broadcasts", () => {
  let server: WebSocketServer;

  function connect(): FakeSocket {
    const ws = Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN, send: vi.fn() }) as FakeSocket;
    (server as any).wss.emit("connection", ws, { headers: {} });
    return ws;
  }

  function emit(ws: FakeSocket, type: MESSAGE_TYPE, payload: unknown): void {
    ws.emit("message", JSON.stringify({ type, payload }));
  }

  function sent(ws: FakeSocket): { type: MESSAGE_TYPE; payload: any }[] {
    return ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
  }

  function gameLists(ws: FakeSocket): any[] {
    return sent(ws)
      .filter((m) => m.type === MESSAGE_TYPE.GAME_LIST_UPDATED)
      .map((m) => m.payload.games);
  }

  /** The session ids of the connected clients, in connection order (no cookie: the session id is the client id). */
  function sessionIds(): string[] {
    return [...(server as any).clients.values()].map((c: any) => c.sessionId);
  }

  beforeEach(() => {
    vi.spyOn(logger, "info").mockImplementation(() => {});
    vi.spyOn(logger, "debug").mockImplementation(() => {});
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    vi.spyOn(logger, "error").mockImplementation(() => {});
    server = new WebSocketServer(http.createServer());
    vi.spyOn(Session, "findOneAndUpdate").mockResolvedValue(null as any);
    vi.spyOn(GameController, "listLobbyGames").mockResolvedValue([] as any);
    vi.spyOn(GameController, "getChatRoomWithSessions").mockResolvedValue(null);
  });

  afterEach(() => {
    server.close();
    vi.restoreAllMocks();
  });

  it("sends each connected session its own game list, with its own isMember", async () => {
    const listLobby = vi.spyOn(GameController, "listLobbyGamesForSessions").mockImplementation(async (ids) => {
      const lists = new Map<string, any[]>();
      // Only the first session is a member of the game
      ids.forEach((id, i) => lists.set(id, [{ _id: "g1", name: `list for ${id}`, isMember: i === 0 }]));
      return lists;
    });
    vi.spyOn(GameController, "updateGameOptions").mockResolvedValue({
      success: true,
      game: { _id: "g1", name: "g", gameOptions: { name: "g" }, players: [] },
    } as any);
    const ws1 = connect();
    const ws2 = connect();
    const [id1, id2] = sessionIds();
    expect(id1).not.toBe(id2);

    emit(ws1, MESSAGE_TYPE.CHANGE_GAME_OPTIONS, { gameId: "g1", gameOptions: { name: "g" } });
    await flush();

    expect(listLobby).toHaveBeenCalledTimes(1);
    expect([...listLobby.mock.calls[0][0]].sort()).toEqual([id1, id2].sort());
    expect(gameLists(ws1)).toEqual([[{ _id: "g1", name: `list for ${id1}`, isMember: true }]]);
    expect(gameLists(ws2)).toEqual([[{ _id: "g1", name: `list for ${id2}`, isMember: false }]]);
  });

  it("refreshes the lobby of a session outside the game when the game starts", async () => {
    vi.spyOn(GameController, "listLobbyGamesForSessions").mockImplementation(async (ids) => {
      return new Map(ids.map((id) => [id, [{ _id: "g1", started: true, isMember: false }]]));
    });
    vi.spyOn(GameController, "startGame").mockResolvedValue({
      success: true,
      game: { _id: "g1", gameState: {}, players: [] },
    } as any);
    const ws1 = connect();
    const ws2 = connect();

    emit(ws1, MESSAGE_TYPE.START_GAME, { gameId: "g1" });
    await flush();

    expect(gameLists(ws2)).toEqual([[{ _id: "g1", started: true, isMember: false }]]);
  });

  it("sends each human player one START_GAME, the host included", async () => {
    vi.spyOn(GameController, "listLobbyGamesForSessions").mockResolvedValue(new Map());
    const ws1 = connect();
    const ws2 = connect();
    const ws3 = connect();
    const [host, guest] = sessionIds();
    vi.spyOn(GameController, "startGame").mockResolvedValue({
      success: true,
      game: {
        _id: "g1",
        gameState: {},
        players: [
          { Id: "p0", position: 0, isAI: false, sessionId: host },
          { Id: "p1", position: 1, isAI: false, sessionId: guest },
          { Id: "p2", position: 2, isAI: true },
        ],
      },
    } as any);

    emit(ws1, MESSAGE_TYPE.START_GAME, { gameId: "g1" });
    await flush();

    const starts = (ws: FakeSocket) => sent(ws).filter((m) => m.type === MESSAGE_TYPE.START_GAME);
    expect(starts(ws1)).toHaveLength(1);
    expect(starts(ws1)[0].payload.success).toBe(true);
    expect(starts(ws2)).toHaveLength(1);
    expect(starts(ws3)).toHaveLength(0);
    // The host still joins the game room even though the loop sends it nothing
    expect([...(server as any).gameRooms.get("g1")].sort()).toEqual([host, guest].sort());
  });

  it("sends no lobby refresh when the game fails to start", async () => {
    const listLobby = vi.spyOn(GameController, "listLobbyGamesForSessions").mockResolvedValue(new Map());
    vi.spyOn(GameController, "startGame").mockResolvedValue({ success: false, error: "nope" } as any);
    const ws1 = connect();
    connect();

    emit(ws1, MESSAGE_TYPE.START_GAME, { gameId: "g1" });
    await flush();

    expect(listLobby).not.toHaveBeenCalled();
  });
});
