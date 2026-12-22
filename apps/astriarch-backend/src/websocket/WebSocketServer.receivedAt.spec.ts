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
import { Session } from "../models";
import { logger } from "../utils/logger";

const RECEIVED_AT = 1_800_000_000_000;
/** How long the (stubbed) touchSession takes. */
const TOUCH_SESSION_MS = 250;

describe("WebSocketServer receipt time", () => {
  let server: WebSocketServer;
  let send: ReturnType<typeof vi.fn>;

  /** Delivers a raw message from the fake client, as the socket's message handler does; resolves once it is handled. */
  function receive(type: MESSAGE_TYPE, payload: unknown): Promise<void> {
    return (server as any).receiveMessage("c1", JSON.stringify({ type, payload }));
  }

  /** The messages sent to the fake client, parsed. */
  function sent(): { type: MESSAGE_TYPE; payload: any }[] {
    return send.mock.calls.map((c) => JSON.parse(c[0] as string));
  }

  beforeEach(() => {
    vi.spyOn(logger, "info").mockImplementation(() => {});
    vi.spyOn(logger, "debug").mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(RECEIVED_AT);
    server = new WebSocketServer(http.createServer());
    send = vi.fn();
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
    // A slow touchSession: the clock moves on before the message is handled
    vi.spyOn(Session, "findOneAndUpdate").mockImplementation((() => {
      vi.setSystemTime(Date.now() + TOUCH_SESSION_MS);
      return Promise.resolve(null);
    }) as any);
  });

  afterEach(() => {
    server.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("GAME_COMMAND: receivedAt is taken on arrival, before touchSession, and reaches handleGameCommand", async () => {
    const handleGameCommand = vi
      .spyOn(GameController, "handleGameCommand")
      .mockResolvedValue({ success: true, events: [] } as any);
    const command = { type: "SEND_SHIPS", commandId: "cmd-1", playerId: "p1", clientCycle: 12.5 };
    await receive(MESSAGE_TYPE.GAME_COMMAND, { gameId: "g1", command, clientSentAt: 111 });

    expect(Session.findOneAndUpdate).toHaveBeenCalled();
    expect(handleGameCommand).toHaveBeenCalledTimes(1);
    expect(handleGameCommand.mock.calls[0]).toEqual(["s1", "g1", command, RECEIVED_AT, expect.any(Set)]);
    const ack = sent().find((m) => m.type === MESSAGE_TYPE.COMMAND_ACK);
    expect(ack?.payload).toMatchObject({
      commandId: "cmd-1",
      clientSentAt: 111,
      serverReceivedAt: RECEIVED_AT,
      serverSentAt: RECEIVED_AT + TOUCH_SESSION_MS,
    });
  });

  it("ADVANCE_GAME_TIME advances to the server's time and ignores the payload's clientCycle", async () => {
    const advance = vi
      .spyOn(GameController, "advanceGameStateWithOptionalCommand")
      .mockResolvedValue({ success: true, events: [] } as any);
    // A client cycle 500ms ahead (at the Fastest speed, 10s per cycle)
    await receive(MESSAGE_TYPE.ADVANCE_GAME_TIME, { gameId: "g1", clientCycle: 12.55, clientSentAt: 222 });

    expect(advance.mock.calls).toEqual([["g1", { connectedSessionIds: expect.any(Set) }]]);
    const answer = sent().find((m) => m.type === MESSAGE_TYPE.ADVANCE_GAME_TIME);
    expect(answer?.payload).toMatchObject({ success: true, clientSentAt: 222, serverReceivedAt: RECEIVED_AT });
  });
});
