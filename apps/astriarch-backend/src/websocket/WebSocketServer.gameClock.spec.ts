import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import http from "http";

// The server is compiled to CommonJS, where `require("ws")` has `WebSocket.Server`; Vitest
// would load the ESM wrapper, whose default export lacks it
vi.mock("ws", async () => {
  const { createRequire } = await import("node:module");
  const ws = createRequire(__filename)("ws");
  return { ...ws, default: ws };
});

import { WebSocketServer } from "./WebSocketServer";
import { logger } from "../utils/logger";

const TICK = WebSocketServer.GAME_CLOCK_INTERVAL_MS;

/** The game clock (#123): the server plays every running game's time, so no client has to. */
describe("WebSocketServer game clock", () => {
  let server: WebSocketServer;
  let advance: ReturnType<typeof vi.fn>;

  /** Marks a game as started (as START_GAME or RESUME_GAME does), with these sessions connected. */
  function running(gameId: string, ...sessionIds: string[]): void {
    (server as any).runningGames.add(gameId);
    room(gameId, ...sessionIds);
  }

  function room(gameId: string, ...sessionIds: string[]): void {
    (server as any).gameRooms.set(gameId, new Set(sessionIds));
  }

  /** The games advanced so far, in order. */
  function advanced(): string[] {
    return advance.mock.calls.map((c) => c[0] as string);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(logger, "info").mockImplementation(() => {});
    vi.spyOn(logger, "debug").mockImplementation(() => {});
    server = new WebSocketServer(http.createServer());
    advance = vi.fn(async () => ({ success: true }));
    vi.spyOn(server as any, "advanceGameTimeAndBroadcastEvents").mockImplementation(advance as any);
  });

  afterEach(() => {
    server.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("advances a running game every interval, with no client asking", async () => {
    running("g1", "s1");

    await vi.advanceTimersByTimeAsync(TICK - 1);
    expect(advanced()).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(advanced()).toEqual(["g1"]);
    expect(server.lastGameClockTick("g1")).toBe(Date.now());

    await vi.advanceTimersByTimeAsync(TICK);
    expect(advanced()).toEqual(["g1", "g1"]);
  });

  it("keeps advancing a game whose host left, for the players still connected", async () => {
    // The host (s1) was destroyed and left the room; s2 plays on
    running("g1", "s2");

    await vi.advanceTimersByTimeAsync(TICK);

    expect(advanced()).toEqual(["g1"]);
  });

  it("doesn't advance a lobby game, or a running game nobody is connected to", async () => {
    room("lobby", "s1");
    running("empty");

    await vi.advanceTimersByTimeAsync(TICK);

    expect(advanced()).toEqual([]);
  });

  it("doesn't start another advance of a game while one is still running", async () => {
    running("g1", "s1");
    let finish!: () => void;
    advance.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve({ success: true }))));

    await vi.advanceTimersByTimeAsync(TICK);
    await vi.advanceTimersByTimeAsync(TICK);
    expect(advanced()).toEqual(["g1"]);

    finish();
    await vi.advanceTimersByTimeAsync(TICK);
    expect(advanced()).toEqual(["g1", "g1"]);
  });

  it("stops advancing a game once it is no longer in progress", async () => {
    running("g1", "s1");
    advance.mockResolvedValueOnce({ success: false, error: "Game is not in progress" });

    await vi.advanceTimersByTimeAsync(TICK);
    await vi.advanceTimersByTimeAsync(TICK);

    expect(advanced()).toEqual(["g1"]);
  });

  it("stops advancing a game that was deleted", async () => {
    running("g1", "s1");
    advance.mockResolvedValueOnce({ success: false, error: "Game not found: g1" });

    await vi.advanceTimersByTimeAsync(TICK);
    await vi.advanceTimersByTimeAsync(TICK);

    expect(advanced()).toEqual(["g1"]);
  });

  it("keeps advancing a game after an advance that failed for another reason", async () => {
    running("g1", "s1");
    advance.mockResolvedValueOnce({ success: false, error: "connection reset" });

    await vi.advanceTimersByTimeAsync(TICK);
    await vi.advanceTimersByTimeAsync(TICK);

    expect(advanced()).toEqual(["g1", "g1"]);
  });

  it("stops advancing a game at game over", async () => {
    running("g1", "s1");

    await (server as any).handleGameOver("g1", { gameEnded: true, winningPlayer: null }, { players: [] });
    await vi.advanceTimersByTimeAsync(TICK);

    expect(advanced()).toEqual([]);
  });

  it("stops when the server closes", async () => {
    running("g1", "s1");

    server.close();
    await vi.advanceTimersByTimeAsync(TICK * 3);

    expect(advanced()).toEqual([]);
  });
});
