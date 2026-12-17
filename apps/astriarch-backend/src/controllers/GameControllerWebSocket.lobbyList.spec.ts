import { describe, it, expect, vi, afterEach } from "vitest";
import mongoose from "mongoose";
import * as engine from "astriarch-engine";

vi.mock("../services/EventPersistenceService", () => ({
  eventPersistenceService: { persistCommandAndEvents: vi.fn(), persistEvents: vi.fn() },
}));

import { GameController } from "./GameControllerWebSocket";
import { ServerGameModel } from "../models/Game";

/**
 * Lobby lists per session (#107): each session sees the waiting games and its own in-progress
 * games, with isMember saying whether it is one of each game's players. Session ids stay on the server.
 */

const HOST = "host-session";
const GUEST = "guest-session";
const OTHER = "other-session";

function player(sessionId: string, position: number, extra: Record<string, any> = {}) {
  return {
    name: `Player ${position}`,
    sessionId,
    position,
    Id: `player_${position}`,
    isAI: false,
    destroyed: false,
    ...extra,
  };
}

function game(status: string, players: Record<string, any>[], lastActivity: string) {
  return {
    _id: new mongoose.Types.ObjectId(),
    name: `${status} game`,
    status,
    players,
    gameOptions: { systemsToGenerate: 2, opponentOptions: [] },
    createdAt: new Date("2026-12-01T00:00:00Z"),
    lastActivity: new Date(lastActivity),
  };
}

const waitingHosted = game("waiting_for_players", [player(HOST, 0)], "2026-12-16T10:00:00Z");
const runningWithGuest = game("in_progress", [player(HOST, 0), player(GUEST, 1)], "2026-12-16T11:00:00Z");
const runningGuestDestroyed = game(
  "in_progress",
  [player(OTHER, 0), player(GUEST, 1, { destroyed: true })],
  "2026-12-16T12:00:00Z",
);

/** What the chained find() stubs saw, so tests can check the projection and lean() are used. */
const calls = { select: [] as any[], lean: 0 };

/**
 * find(query) as the controller calls it, in the real call order: waiting games through
 * select().sort().limit().lean(), in-progress games through select().lean().
 */
function installFind(waiting: Record<string, any>[] = [waitingHosted]): void {
  calls.select = [];
  calls.lean = 0;
  vi.spyOn(ServerGameModel, "find").mockImplementation(((query: any) => {
    if (query.status === "waiting_for_players") {
      return {
        select: (projection: any) => {
          calls.select.push(projection);
          return {
            sort: () => ({
              limit: () => ({
                lean: async () => {
                  calls.lean++;
                  return waiting;
                },
              }),
            }),
          };
        },
      };
    }
    const sessionIds: string[] = query.players.$elemMatch.sessionId.$in;
    return {
      select: (projection: any) => {
        calls.select.push(projection);
        return {
          lean: async () => {
            calls.lean++;
            return [runningWithGuest, runningGuestDestroyed].filter((g) =>
              g.players.some((p) => sessionIds.includes(p.sessionId) && !p.destroyed),
            );
          },
        };
      },
    };
  }) as any);
}

describe("lobby game lists per session (#107)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("marks the caller's own waiting game as a member game, and other games as not", async () => {
    installFind();

    const hostList = await GameController.listLobbyGames({ sessionId: HOST });
    const otherList = await GameController.listLobbyGames({ sessionId: OTHER });

    const hostWaiting = hostList.find((g) => g._id === waitingHosted._id.toString());
    expect(hostWaiting.isMember).toBe(true);
    const otherWaiting = otherList.find((g) => g._id === waitingHosted._id.toString());
    expect(otherWaiting.isMember).toBe(false);
  });

  it("gives each session its own in-progress games, newest first, without a destroyed player's game", async () => {
    installFind();

    const lists = await GameController.listLobbyGamesForSessions([HOST, GUEST, OTHER]);

    const ids = (sessionId: string) => lists.get(sessionId)!.map((g) => g._id);
    expect(ids(HOST)).toEqual([runningWithGuest._id.toString(), waitingHosted._id.toString()]);
    expect(ids(GUEST)).toEqual([runningWithGuest._id.toString(), waitingHosted._id.toString()]);
    expect(ids(OTHER)).toEqual([runningGuestDestroyed._id.toString(), waitingHosted._id.toString()]);
    expect(lists.get(GUEST)![0].isMember).toBe(true);
  });

  it("sends no session ids to the client", async () => {
    installFind();

    const lists = await GameController.listLobbyGamesForSessions([HOST, GUEST]);

    const json = JSON.stringify([...lists.values()]);
    expect(json).not.toContain(HOST);
    expect(json).not.toContain(GUEST);
  });

  it("makes one query for waiting games and one for in-progress games, however many sessions", async () => {
    installFind();

    await GameController.listLobbyGamesForSessions([HOST, GUEST, OTHER]);

    expect(ServerGameModel.find).toHaveBeenCalledTimes(2);
  });

  it("projects gameState out of both queries and reads them lean", async () => {
    installFind();

    await GameController.listLobbyGamesForSessions([HOST]);

    expect(calls.select).toEqual([{ gameState: 0 }, { gameState: 0 }]);
    expect(calls.lean).toBe(2);
  });

  it("summarizes a game without gameOptions as a Small, Normal-speed game", async () => {
    const { gameOptions: _omit, ...noOptions } = waitingHosted;
    installFind([noOptions]);

    const lists = await GameController.listLobbyGamesForSessions([HOST]);
    const summary = lists.get(HOST)!.find((g) => g._id === noOptions._id.toString());

    expect(summary.gameOptions.galaxySize).toBe(engine.GalaxySizeOption.SMALL);
    expect(summary.gameOptions.gameSpeed).toBe(engine.GameSpeed.NORMAL);
  });
});
