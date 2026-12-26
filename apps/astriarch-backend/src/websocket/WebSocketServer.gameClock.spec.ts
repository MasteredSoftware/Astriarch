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
import { MESSAGE_TYPE } from "astriarch-engine";

const TICK = WebSocketServer.GAME_CLOCK_INTERVAL_MS;
const LATE = WebSocketServer.GAME_CLOCK_LATE_MS;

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
    advance.mockResolvedValueOnce({ success: false, error: "Game is not in progress", gameNotRunning: true });

    await vi.advanceTimersByTimeAsync(TICK);
    await vi.advanceTimersByTimeAsync(TICK);

    expect(advanced()).toEqual(["g1"]);
  });

  it("stops advancing a game that was deleted", async () => {
    running("g1", "s1");
    advance.mockResolvedValueOnce({ success: false, error: "Game not found: g1", gameNotRunning: true });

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

  describe("while the game is paused (a human missing)", () => {
    const RECHECK = WebSocketServer.GAME_CLOCK_PAUSED_RECHECK_MS;

    beforeEach(() => {
      // The controller reports the advance found the game paused
      advance.mockResolvedValue({ success: true, paused: true });
    });

    it("checks the game once a minute instead of every tick", async () => {
      running("g1", "s1");

      await vi.advanceTimersByTimeAsync(TICK);
      expect(advanced()).toEqual(["g1"]);

      await vi.advanceTimersByTimeAsync(RECHECK - TICK);
      expect(advanced()).toEqual(["g1"]);

      await vi.advanceTimersByTimeAsync(TICK);
      expect(advanced()).toEqual(["g1", "g1"]);
    });

    it("plays the game every tick again once a check finds it no longer paused", async () => {
      running("g1", "s1");
      await vi.advanceTimersByTimeAsync(TICK);

      advance.mockResolvedValue({ success: true, paused: false });
      await vi.advanceTimersByTimeAsync(RECHECK);
      await vi.advanceTimersByTimeAsync(TICK);

      expect(advanced()).toEqual(["g1", "g1", "g1"]);
    });

    it("plays the game from the next tick when a resume brings everyone back", async () => {
      running("g1", "s1");
      await vi.advanceTimersByTimeAsync(TICK);

      advance.mockResolvedValue({ success: true, paused: false });
      (server as any).resumeGameClock("g1");
      await vi.advanceTimersByTimeAsync(TICK);

      expect(advanced()).toEqual(["g1", "g1"]);
    });

    it("keeps playing a game resumed while a paused check was running", async () => {
      running("g1", "s1");
      let finish!: () => void;
      advance.mockImplementationOnce(
        () => new Promise((resolve) => (finish = () => resolve({ success: true, paused: true }))),
      );
      await vi.advanceTimersByTimeAsync(TICK);

      // Everyone is back before the check answers
      (server as any).resumeGameClock("g1");
      finish();
      await vi.advanceTimersByTimeAsync(0);
      advance.mockResolvedValue({ success: true, paused: false });
      await vi.advanceTimersByTimeAsync(TICK);

      expect(advanced()).toEqual(["g1", "g1"]);
    });

    it("rechecks 60s after the last check when the check takes under 5s, without a late warning", async () => {
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      running("g1", "s1");
      advance.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve({ success: true, paused: true }), 500)),
      );

      await vi.advanceTimersByTimeAsync(TICK + 500);
      expect(advanced()).toEqual(["g1"]);

      await vi.advanceTimersByTimeAsync(RECHECK - TICK - 500);
      (server as any).advanceIfGameClockLate("g1");
      expect(advanced()).toEqual(["g1"]);

      await vi.advanceTimersByTimeAsync(TICK);
      expect(advanced()).toEqual(["g1", "g1"]);

      await vi.advanceTimersByTimeAsync(500);
      (server as any).advanceIfGameClockLate("g1");
      expect(warn).not.toHaveBeenCalled();
    });

    it("doesn't warn or advance on a ping while a slower check than the last is running", async () => {
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      running("g1", "s1");
      for (const ms of [500, 2000]) {
        advance.mockImplementationOnce(
          () => new Promise((resolve) => setTimeout(() => resolve({ success: true, paused: true }), ms)),
        );
      }

      await vi.advanceTimersByTimeAsync(TICK + 500);
      expect(advanced()).toEqual(["g1"]);

      // The second check starts at 70s and is still running
      await vi.advanceTimersByTimeAsync(RECHECK + 500);
      expect(advanced()).toEqual(["g1", "g1"]);

      (server as any).advanceIfGameClockLate("g1");
      expect(warn).not.toHaveBeenCalled();
      expect(advanced()).toEqual(["g1", "g1"]);

      await vi.advanceTimersByTimeAsync(1000);
      expect(advanced()).toEqual(["g1", "g1"]);
    });

    it("still plays a game whose advance failed, every tick", async () => {
      running("g1", "s1");
      advance.mockResolvedValue({ success: false, error: "connection reset" });

      await vi.advanceTimersByTimeAsync(TICK * 2);

      expect(advanced()).toEqual(["g1", "g1"]);
    });
  });

  it("forgets a game whose advance ended it", async () => {
    running("g1", "s1");
    advance.mockImplementationOnce(async () => {
      (server as any).stopGameClock("g1");
      return { success: true, paused: true };
    });

    await vi.advanceTimersByTimeAsync(TICK);

    expect((server as any).gameClockAdvancedAt.has("g1")).toBe(false);
    expect((server as any).pausedGames.has("g1")).toBe(false);
    expect((server as any).runningGames.has("g1")).toBe(false);
  });

  it("drops a running game whose room is empty, and plays it again once it is started again", async () => {
    running("g1");

    await vi.advanceTimersByTimeAsync(TICK);
    expect((server as any).runningGames.has("g1")).toBe(false);
    expect((server as any).gameClockAdvancedAt.has("g1")).toBe(false);

    (server as any).markGameRunning("g1");
    room("g1", "s1");
    await vi.advanceTimersByTimeAsync(TICK);

    expect(advanced()).toEqual(["g1"]);
  });

  it("stops when the server closes", async () => {
    running("g1", "s1");

    server.close();
    await vi.advanceTimersByTimeAsync(TICK * 3);

    expect(advanced()).toEqual([]);
  });

  describe("ping fallback (the timer doesn't run)", () => {
    /** What the server did, in order: messages it sent ("PONG") and games it advanced. */
    let order: string[];

    beforeEach(() => {
      // As on a platform that only runs the process while it handles a message
      (server as any).gameClockInterval && clearInterval((server as any).gameClockInterval);
      vi.spyOn(logger, "warn").mockImplementation(() => {});
      order = [];
      advance.mockImplementation(async (gameId: string) => {
        order.push(`advance ${gameId}`);
        return { success: true };
      });
      vi.spyOn(server as any, "sendToClient").mockImplementation(((_clientId: string, message: any) => {
        order.push(message.type);
      }) as any);
    });

    /** A ping from a connected client in game `gameId`. */
    async function ping(gameId: string | undefined): Promise<void> {
      (server as any).clients.set("c1", {
        sessionId: "s1",
        gameId,
        playerId: "player_0",
        ws: { ping: vi.fn() },
        lastPing: new Date(),
        closed: false,
      });
      await (server as any).handlePing("c1", { type: MESSAGE_TYPE.PING, payload: {} }, Date.now());
      await vi.advanceTimersByTimeAsync(0);
    }

    /** Starts a game the way START_GAME and RESUME_GAME do, with s1 connected. */
    function started(gameId: string): void {
      (server as any).markGameRunning(gameId);
      room(gameId, "s1");
    }

    it("advances a game the clock hasn't advanced for too long, after answering the ping", async () => {
      started("g1");
      vi.advanceTimersByTime(LATE + 1);

      await ping("g1");

      expect(order).toEqual([MESSAGE_TYPE.PONG, "advance g1"]);
    });

    it("doesn't advance a game the clock advanced recently", async () => {
      started("g1");
      vi.advanceTimersByTime(LATE);

      await ping("g1");

      expect(order).toEqual([MESSAGE_TYPE.PONG]);
    });

    it("advances a late game once, then waits until it is late again", async () => {
      started("g1");
      vi.advanceTimersByTime(LATE + 1);
      await ping("g1");

      vi.advanceTimersByTime(LATE);
      await ping("g1");
      vi.advanceTimersByTime(1);
      await ping("g1");

      expect(order.filter((o) => o.startsWith("advance"))).toEqual(["advance g1", "advance g1"]);
    });

    it("doesn't advance a lobby game, or a game the clock is already advancing", async () => {
      room("lobby", "s1");
      started("g1");
      vi.advanceTimersByTime(LATE + 1);
      let finish!: () => void;
      advance.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve({ success: true }))));

      await ping("lobby");
      await ping("g1");
      await ping("g1");
      finish();

      expect(advance).toHaveBeenCalledTimes(1);
    });

    it("waits a minute, not 15s, before advancing a paused game", async () => {
      started("g1");
      (server as any).pausedGames.add("g1");

      vi.advanceTimersByTime(LATE + 1);
      await ping("g1");
      expect(advance).not.toHaveBeenCalled();

      vi.advanceTimersByTime(WebSocketServer.GAME_CLOCK_PAUSED_RECHECK_MS);
      await ping("g1");
      expect(order).toEqual([MESSAGE_TYPE.PONG, MESSAGE_TYPE.PONG, "advance g1"]);
    });

    it("does nothing for a client in no game", async () => {
      await ping(undefined);

      expect(order).toEqual([MESSAGE_TYPE.PONG]);
    });
  });
});
