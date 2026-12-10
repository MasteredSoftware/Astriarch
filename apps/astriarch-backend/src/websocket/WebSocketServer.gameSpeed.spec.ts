import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import http from "http";
import WebSocket from "ws";
import { MESSAGE_TYPE, GameSpeed } from "astriarch-engine";

// The server is compiled to CommonJS, where `require("ws")` has `WebSocket.Server`; Vitest
// would load the ESM wrapper, whose default export lacks it
vi.mock("ws", async () => {
  const { createRequire } = await import("node:module");
  const ws = createRequire(__filename)("ws");
  return { ...ws, default: ws };
});

import { WebSocketServer } from "./WebSocketServer";
import { GameController } from "../controllers/GameControllerWebSocket";
import { Session } from "../models";
import { logger } from "../utils/logger";

const SWITCHED_AT = 1_800_000_005_000;
const SWITCH_CYCLE = 3.25;

describe("WebSocketServer game speed adjustment", () => {
  let server: WebSocketServer;
  let send: ReturnType<typeof vi.fn>;
  /** What happened, in order: the events broadcast, then the messages sent to the requester. */
  let order: string[];

  beforeEach(() => {
    vi.spyOn(logger, "info").mockImplementation(() => {});
    vi.spyOn(logger, "debug").mockImplementation(() => {});
    order = [];
    server = new WebSocketServer(http.createServer());
    send = vi.fn((data: string) => {
      order.push(`send:${JSON.parse(data).type}`);
    });
    (server as any).clients.set("c1", {
      ws: { readyState: WebSocket.OPEN, send },
      sessionId: "s1",
      gameId: "g1",
      playerId: "p1",
      lastPing: new Date(),
      inbox: Promise.resolve(),
      closed: false,
    });
    (server as any).sessionLookup.set("s1", "c1");
    vi.spyOn(Session, "findOneAndUpdate").mockResolvedValue(null as any);
  });

  afterEach(() => {
    server.close();
    vi.restoreAllMocks();
  });

  it("broadcasts the events first, then the speed with the switch point from the result", async () => {
    vi.spyOn(GameController, "adjustGameSpeed").mockResolvedValue({
      success: true,
      events: [{ type: "TEST_EVENT" }],
      currentCycle: SWITCH_CYCLE,
      gameData: { lastSnapshotTime: SWITCHED_AT, currentCycle: SWITCH_CYCLE },
    } as any);
    const broadcast = vi
      .spyOn(server as any, "broadcastToAffectedPlayers")
      .mockImplementation(async () => {
        order.push("broadcast:events");
      });

    await (server as any).receiveMessage(
      "c1",
      JSON.stringify({ type: MESSAGE_TYPE.GAME_SPEED_ADJUSTMENT, payload: { newSpeed: GameSpeed.FAST } }),
    );

    expect(broadcast).toHaveBeenCalledTimes(1);
    const speedMessages = send.mock.calls
      .map((c) => JSON.parse(c[0] as string))
      .filter((m) => m.type === MESSAGE_TYPE.GAME_SPEED_ADJUSTMENT);
    expect(speedMessages).toHaveLength(1);
    expect(speedMessages[0].payload).toMatchObject({
      newSpeed: GameSpeed.FAST,
      switchedAt: SWITCHED_AT,
      switchCycle: SWITCH_CYCLE,
    });
    expect(order.indexOf("broadcast:events")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("broadcast:events")).toBeLessThan(
      order.indexOf(`send:${MESSAGE_TYPE.GAME_SPEED_ADJUSTMENT}`),
    );
  });
});
