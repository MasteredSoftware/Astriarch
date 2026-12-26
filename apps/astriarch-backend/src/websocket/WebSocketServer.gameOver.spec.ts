import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import http from "http";
import WebSocket from "ws";
import * as engine from "astriarch-engine";
import { MESSAGE_TYPE } from "astriarch-engine";

// The server is compiled to CommonJS, where `require("ws")` has `WebSocket.Server`; Vitest
// would load the ESM wrapper, whose default export lacks it
vi.mock("ws", async () => {
  const { createRequire } = await import("node:module");
  const ws = createRequire(__filename)("ws");
  return { ...ws, default: ws };
});

import { WebSocketServer } from "./WebSocketServer";
import { logger } from "../utils/logger";

const GAME_ID = "g1";

/** A game with two human players (s1 at position 0, s2 at position 1) and a computer player. */
function game() {
  return {
    id: GAME_ID,
    status: "completed",
    gameState: {},
    players: [
      { sessionId: "s1", position: 0, Id: "player1", isAI: false, destroyed: false, name: "One" },
      { sessionId: "s2", position: 1, Id: "player2", isAI: false, destroyed: false, name: "Two" },
      { position: 2, Id: "player3", isAI: true, destroyed: false, name: "Computer 1" },
    ],
  };
}

describe("WebSocketServer game over", () => {
  let server: WebSocketServer;
  const sends: Record<string, ReturnType<typeof vi.fn<(data: string) => void>>> = {};

  function connect(clientId: string, sessionId: string, playerId: string): void {
    sends[clientId] = vi.fn<(data: string) => void>();
    (server as any).clients.set(clientId, {
      ws: { readyState: WebSocket.OPEN, send: sends[clientId] },
      sessionId,
      gameId: GAME_ID,
      playerId,
      lastPing: new Date(),
      inbox: Promise.resolve(),
      closed: false,
    });
    (server as any).sessionLookup.set(sessionId, clientId);
    const rooms = (server as any).gameRooms as Map<string, Set<string>>;
    if (!rooms.has(GAME_ID)) rooms.set(GAME_ID, new Set());
    rooms.get(GAME_ID)!.add(sessionId);
  }

  function sent(clientId: string): { type: MESSAGE_TYPE; payload: any }[] {
    return sends[clientId].mock.calls.map((c) => JSON.parse(c[0] as string));
  }

  beforeEach(() => {
    vi.spyOn(logger, "info").mockImplementation(() => {});
    vi.spyOn(logger, "debug").mockImplementation(() => {});
    server = new WebSocketServer(http.createServer());
    vi.spyOn(engine.GameModel, "constructGridWithModelData").mockReturnValue({
      modelData: {
        players: [
          { id: "player1", name: "One" },
          { id: "player2", name: "Two" },
        ],
      },
    } as any);
    vi.spyOn(engine.GameController, "calculateEndGamePoints").mockReturnValue(100);
    vi.spyOn(engine, "constructClientGameModel").mockReturnValue({} as any);
    vi.spyOn(server as any, "saveHighScoreEntry").mockImplementation(() => {});
    vi.spyOn(server as any, "sendToClient").mockImplementation(((clientId: string, message: any) => {
      sends[clientId]?.(JSON.stringify(message));
    }) as any);
  });

  afterEach(() => {
    server.close();
    vi.restoreAllMocks();
  });

  it("tells every player the winner's own position, and only the winner that they won", async () => {
    connect("c1", "s1", "player1");
    connect("c2", "s2", "player2");

    await (server as any).handleGameOver(
      GAME_ID,
      { gameEnded: true, winningPlayer: { id: "player2", name: "Two" }, allHumansDestroyed: false },
      game(),
    );

    const over1 = sent("c1").find((m) => m.type === MESSAGE_TYPE.GAME_OVER)!.payload;
    const over2 = sent("c2").find((m) => m.type === MESSAGE_TYPE.GAME_OVER)!.payload;
    expect(over1.winningPlayer.position).toBe(1);
    expect(over2.winningPlayer.position).toBe(1);
    expect(over1.playerWon).toBe(false);
    expect(over2.playerWon).toBe(true);
  });

  it("saves one high score for a player destroyed before the game ends, and still sends them the final GAME_OVER", async () => {
    connect("c1", "s1", "player1");
    connect("c2", "s2", "player2");
    const save = (server as any).saveHighScoreEntry as ReturnType<typeof vi.fn>;

    // player1 is destroyed; the advance marks them destroyed in the same save as the game state
    const afterDestruction = game();
    afterDestruction.status = "in_progress";
    afterDestruction.players[0].destroyed = true;
    await (server as any).handlePlayerDestruction(GAME_ID, { id: "player1", name: "One" }, afterDestruction);

    // Later player2 wins
    const atGameOver = game();
    atGameOver.players[0].destroyed = true;
    await (server as any).handleGameOver(
      GAME_ID,
      { gameEnded: true, winningPlayer: { id: "player2", name: "Two" }, allHumansDestroyed: false },
      atGameOver,
    );

    const savesFor = (playerId: string) => save.mock.calls.filter((c) => c[1] === playerId);
    expect(savesFor("player1")).toHaveLength(1);
    expect(savesFor("player1")[0][4]).toBe(false);
    expect(savesFor("player2")).toHaveLength(1);
    expect(savesFor("player2")[0][4]).toBe(true);

    const gameOvers1 = sent("c1").filter((m) => m.type === MESSAGE_TYPE.GAME_OVER);
    expect(gameOvers1).toHaveLength(2);
    expect(gameOvers1[1].payload.winningPlayer.id).toBe("player2");
  });

  it("saves one high score for a player destroyed by the advance that ends the game", async () => {
    connect("c1", "s1", "player1");
    connect("c2", "s2", "player2");
    const save = (server as any).saveHighScoreEntry as ReturnType<typeof vi.fn>;

    // One advance destroys player1 and ends the game; the saved game already marks player1 destroyed
    const g = game();
    g.players[0].destroyed = true;
    await (server as any).handleGameOverConditions(
      GAME_ID,
      {
        destroyedPlayers: [{ id: "player1", name: "One" }],
        gameEndConditions: {
          gameEnded: true,
          winningPlayer: { id: "player2", name: "Two" },
          allHumansDestroyed: false,
        },
      } as any,
      g,
    );

    const savesFor = (playerId: string) => save.mock.calls.filter((c) => c[1] === playerId);
    expect(savesFor("player1")).toHaveLength(1);
    expect(savesFor("player1")[0][4]).toBe(false);
    expect(savesFor("player2")).toHaveLength(1);
    expect(savesFor("player2")[0][4]).toBe(true);

    const gameOvers1 = sent("c1").filter((m) => m.type === MESSAGE_TYPE.GAME_OVER);
    expect(gameOvers1.at(-1)!.payload.winningPlayer.id).toBe("player2");
  });
});
