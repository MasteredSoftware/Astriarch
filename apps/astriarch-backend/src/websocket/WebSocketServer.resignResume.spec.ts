import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import http from "http";
import WebSocket from "ws";
import { MESSAGE_TYPE } from "astriarch-engine";

// The server is compiled to CommonJS, where `require("ws")` has `WebSocket.Server`; Vitest
// would load the ESM wrapper, whose default export lacks it
vi.mock("ws", async () => {
  const { createRequire } = await import("node:module");
  const ws = createRequire(__filename)("ws");
  return { ...ws, default: ws };
});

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

/** An in-progress game with one human player (s2) and a computer player. */
function soloGame() {
  return {
    id: GAME_ID,
    status: "in_progress",
    players: [
      { sessionId: "s2", position: 1, Id: "player2", isAI: false, destroyed: false, name: "Two" },
      { position: 2, Id: "player3", isAI: true, destroyed: false, name: "Computer 1" },
    ],
  };
}

describe("WebSocketServer resume and resign (#99)", () => {
  let server: WebSocketServer;
  const sends: Record<string, ReturnType<typeof vi.fn<(data: string) => void>>> = {};

  function connect(clientId: string, sessionId: string, gameId?: string, playerId?: string): void {
    sends[clientId] = vi.fn<(data: string) => void>();
    (server as any).clients.set(clientId, {
      ws: { readyState: WebSocket.OPEN, send: sends[clientId] },
      sessionId,
      gameId,
      playerId,
      lastPing: new Date(),
      inbox: Promise.resolve(),
      closed: false,
    });
    (server as any).sessionLookup.set(sessionId, clientId);
    if (gameId) {
      const rooms = (server as any).gameRooms as Map<string, Set<string>>;
      if (!rooms.has(gameId)) rooms.set(gameId, new Set());
      rooms.get(gameId)!.add(sessionId);
    }
  }

  function sent(clientId: string): { type: MESSAGE_TYPE; payload: any }[] {
    return sends[clientId].mock.calls.map((c) => JSON.parse(c[0] as string));
  }

  beforeEach(() => {
    vi.spyOn(logger, "info").mockImplementation(() => {});
    vi.spyOn(logger, "debug").mockImplementation(() => {});
    server = new WebSocketServer(http.createServer());
    vi.spyOn(Session, "findOneAndUpdate").mockResolvedValue(null as any);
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
    vi.spyOn(server as any, "sendToClient").mockImplementation(((clientId: string, message: any) => {
      sends[clientId]?.(JSON.stringify(message));
    }) as any);
  });

  afterEach(() => {
    server.close();
    vi.restoreAllMocks();
  });

  async function resume(clientId: string): Promise<void> {
    // The client model is built from the resumed game; not what these tests look at
    vi.spyOn(await import("astriarch-engine"), "constructClientGameModel").mockReturnValue({} as any);
    await (server as any).handleResumeGame(clientId, { type: MESSAGE_TYPE.RESUME_GAME, payload: { gameId: GAME_ID } });
  }

  it("a player resuming while another human waits, paused, drops the paused time", async () => {
    connect("c1", "s1", GAME_ID, "player1");
    connect("c2", "s2");

    await resume("c2");

    expect(GameController.resetGameSnapshotTime).toHaveBeenCalledWith(GAME_ID);
    expect(GameController.resumeGame).toHaveBeenCalled();
    expect(sent("c1").map((m) => m.type)).toContain(MESSAGE_TYPE.GAME_RESUMED);
  });

  it("a duplicate resume while every human is connected leaves the clock alone", async () => {
    connect("c1", "s1", GAME_ID, "player1");
    connect("c2", "s2", GAME_ID, "player2");

    await resume("c2");

    expect(GameController.resetGameSnapshotTime).not.toHaveBeenCalled();
    expect(GameController.resumeGame).toHaveBeenCalled();
  });

  it("resuming a game nobody was connected to drops the paused time", async () => {
    connect("c2", "s2");

    await resume("c2");

    expect(GameController.resetGameSnapshotTime).toHaveBeenCalledWith(GAME_ID);
  });

  it("resuming a one-human game with nobody in the room drops the paused time", async () => {
    vi.spyOn(Game, "findById").mockResolvedValue(soloGame() as any);
    connect("c2", "s2");

    await resume("c2");

    expect(GameController.resetGameSnapshotTime).toHaveBeenCalledWith(GAME_ID);
  });

  it("a reconnect of the only player (still in the room) drops the paused time", async () => {
    vi.spyOn(Game, "findById").mockResolvedValue(soloGame() as any);
    connect("c2", "s2", GAME_ID, "player2");

    await resume("c2");

    expect(GameController.resetGameSnapshotTime).toHaveBeenCalledWith(GAME_ID);
  });

  it("a reconnect of the only player to a game the clock is running keeps the time the clock played", async () => {
    vi.spyOn(Game, "findById").mockResolvedValue(soloGame() as any);
    connect("c2", "s2", GAME_ID, "player2");
    (server as any).markGameRunning(GAME_ID);

    await resume("c2");

    expect(GameController.resetGameSnapshotTime).not.toHaveBeenCalled();
    expect(GameController.resumeGame).toHaveBeenCalled();
  });

  it("a guest reconnecting after the destroyed host left keeps the time of a game the clock is running", async () => {
    const hostGone = game();
    hostGone.players[0].destroyed = true;
    vi.spyOn(Game, "findById").mockResolvedValue(hostGone as any);
    connect("c2", "s2", GAME_ID, "player2");
    (server as any).markGameRunning(GAME_ID);

    await resume("c2");

    expect(GameController.resetGameSnapshotTime).not.toHaveBeenCalled();
  });

  it("a resign broadcasts the advance's events and the elimination to the others, after GAME_OVER", async () => {
    connect("c1", "s1", GAME_ID, "player1");
    connect("c2", "s2", GAME_ID, "player2");
    const resigned = { id: "player2", name: "Two", destroyed: true, ownedPlanetIds: [] };
    vi.spyOn(GameController, "resignPlayer").mockResolvedValue({
      success: true,
      events: [{ type: "TEST_EVENT", affectedPlayerIds: ["player1"] }] as any,
      currentCycle: 4,
      gameData: { currentCycle: 4 } as any,
      destroyedPlayers: [],
      gameEndConditions: { gameEnded: false, winningPlayer: null, allHumansDestroyed: false },
      resignedPlayer: resigned as any,
    });
    const engine = await import("astriarch-engine");
    vi.spyOn(engine.GameController, "calculateEndGamePoints").mockReturnValue(42);
    vi.spyOn(server as any, "saveHighScoreEntry").mockImplementation(() => {});
    const roomsAtBroadcast: string[][] = [];
    const broadcast = vi.spyOn(server as any, "broadcastToAffectedPlayers").mockImplementation((async () => {
      roomsAtBroadcast.push([...((server as any).gameRooms.get(GAME_ID) ?? [])]);
    }) as any);

    await (server as any).handleExitResign("c2", { type: MESSAGE_TYPE.EXIT_RESIGN, payload: {} });

    expect(GameController.resignPlayer).toHaveBeenCalledWith("s2", GAME_ID, new Set(["s1", "s2"]));
    expect(sent("c2").map((m) => m.type)).toEqual([MESSAGE_TYPE.GAME_OVER]);
    expect(sent("c2")[0].payload.score).toBe(42);
    // The events go out once the resigning player has left the room
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(roomsAtBroadcast).toEqual([["s1"]]);
    const eliminated = sent("c1").filter((m) => m.type === MESSAGE_TYPE.PLAYER_ELIMINATED);
    expect(eliminated).toHaveLength(1);
    expect(eliminated[0].payload).toMatchObject({ playerId: "player2", reason: "resigned" });
    expect((server as any).clients.get("c2").gameId).toBeUndefined();
  });

  it("a resign during a pause passes only the connected sessions", async () => {
    connect("c1", "s1");
    connect("c2", "s2", GAME_ID, "player2");
    vi.spyOn(GameController, "resignPlayer").mockResolvedValue({ success: false, error: "stop here" });
    vi.spyOn(logger, "error").mockImplementation(() => {});

    await (server as any).handleExitResign("c2", { type: MESSAGE_TYPE.EXIT_RESIGN, payload: {} });

    expect(GameController.resignPlayer).toHaveBeenCalledWith("s2", GAME_ID, new Set(["s2"]));
  });

  it("a failed resign tells the player and changes nothing else", async () => {
    connect("c2", "s2", GAME_ID, "player2");
    vi.spyOn(logger, "error").mockImplementation(() => {});
    vi.spyOn(GameController, "resignPlayer").mockResolvedValue({ success: false, error: "nope" });

    await (server as any).handleExitResign("c2", { type: MESSAGE_TYPE.EXIT_RESIGN, payload: {} });

    expect(sent("c2").map((m) => m.type)).toEqual([MESSAGE_TYPE.ERROR]);
    expect((server as any).clients.get("c2").gameId).toBe(GAME_ID);
  });
});
