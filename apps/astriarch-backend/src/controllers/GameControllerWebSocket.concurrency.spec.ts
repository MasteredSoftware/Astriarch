import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import mongoose from "mongoose";
import * as engine from "astriarch-engine";

vi.mock("../services/EventPersistenceService", () => ({
  eventPersistenceService: { persistCommandAndEvents: vi.fn(), persistEvents: vi.fn() },
}));

import { GameController } from "./GameControllerWebSocket";
import { ServerGameModel } from "../models/Game";
import { saveGameWithConcurrencyProtection } from "../database/DocumentPersistence";
import { GameNotFoundError } from "../database/GameNotFoundError";
import { buildStartingGameModel } from "../utils/buildGameModel";
import { setTestGalaxySeed } from "../utils/testGalaxySeed";
import { logger } from "../utils/logger";

/**
 * Saves that race each other through the real saveGameWithConcurrencyProtection, against an
 * in-memory game collection: findById hydrates a copy of the stored game, and updateOne applies
 * an update only when its filter's nonce matches the stored one (null matching none), as MongoDB
 * does. Calls started together all read before any of them writes.
 */

const GAME_ID = new mongoose.Types.ObjectId().toString();
const HOST = "host-session";
const GUEST = "guest-session";
const OPEN = -1;
const CLOSED = -2;
const EASY = 1;
const EXPERT = 4;
const HUMAN = 0;
/** Both humans connected: the game is running, not paused. */
const BOTH: ReadonlySet<string> = new Set([HOST, GUEST]);

let stored: Record<string, any>;
/** Every update that was written, in order. */
let writes: Record<string, any>[];
/** updateOne calls refused for a stale nonce. */
let conflicts: number;

function nonceMatches(filterNonce: unknown, storedNonce: unknown): boolean {
  if (filterNonce === null || filterNonce === undefined) return storedNonce === null || storedNonce === undefined;
  return storedNonce !== null && storedNonce !== undefined && String(filterNonce) === String(storedNonce);
}

function setPath(target: Record<string, any>, path: string, value: unknown): void {
  const keys = path.split(".");
  let node = target;
  for (const key of keys.slice(0, -1)) {
    node[key] = node[key] ?? {};
    node = node[key];
  }
  node[keys[keys.length - 1]] = value;
}

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function installCollection(initial: Record<string, any>): void {
  stored = plain(initial);
  writes = [];
  conflicts = 0;
  vi.spyOn(ServerGameModel, "findById").mockImplementation(((id: string) =>
    Promise.resolve(id === GAME_ID && stored ? ServerGameModel.hydrate(plain(stored)) : null)) as any);
  vi.spyOn(ServerGameModel, "updateOne").mockImplementation(((filter: any, update: any) => ({
    exec: async () => {
      if (String(filter._id) !== GAME_ID || !nonceMatches(filter.nonce, stored.nonce)) {
        conflicts++;
        return { matchedCount: 0, modifiedCount: 0 };
      }
      const written = plain(update);
      for (const [path, value] of Object.entries(written)) setPath(stored, path, value);
      writes.push(written);
      return { matchedCount: 1, modifiedCount: 1 };
    },
  })) as any);
}

function lobby(overrides: Record<string, any> = {}): Record<string, any> {
  return {
    _id: GAME_ID,
    name: "Lobby",
    hostPlayerName: "Host",
    status: "waiting_for_players",
    gameState: { placeholder: true },
    players: [
      { name: "Host", sessionId: HOST, position: 0, Id: "player1", isActive: true, isAI: false, destroyed: false },
    ],
    gameOptions: {
      ...engine.getDefaultServerGameOptions({}),
      systemsToGenerate: 4,
      planetsPerSystem: 4,
      galaxySize: engine.GalaxySizeOption.SMALL,
      quickStart: true,
      mainPlayerName: "Host",
      opponentOptions: [
        { name: "", type: OPEN },
        { name: "", type: CLOSED },
        { name: "", type: CLOSED },
      ],
    },
    nonce: new mongoose.Types.ObjectId().toString(),
    ...overrides,
  };
}

/** A started game: the host and a guest (both human) and one computer player. */
function startedGame(): Record<string, any> {
  const players = [
    engine.Player.constructPlayer("player1", engine.PlayerType.Human, "Host", engine.playerColors[0]),
    engine.Player.constructPlayer("player2", engine.PlayerType.Human, "Guest", engine.playerColors[1]),
    engine.Player.constructPlayer("player3", engine.PlayerType.Computer_Easy, "Computer 1", engine.playerColors[2]),
  ];
  const gameModel = buildStartingGameModel(players, {
    systemsToGenerate: 3,
    planetsPerSystem: 4,
    galaxySize: engine.GalaxySizeOption.SMALL,
    distributePlanetsEvenly: true,
    quickStart: true,
    gameSpeed: engine.GameSpeed.NORMAL,
  });
  // The last snapshot a few seconds back, so an advance has time to cover
  gameModel.modelData.lastSnapshotTime = Date.now() - 5000;
  return lobby({
    status: "in_progress",
    gameState: gameModel.modelData,
    players: [
      { name: "Host", sessionId: HOST, position: 0, Id: "player1", isActive: true, isAI: false, destroyed: false },
      { name: "Guest", sessionId: GUEST, position: 1, Id: "player2", isActive: true, isAI: false, destroyed: false },
      { name: "Computer 1", position: 2, Id: "player3", isActive: true, isAI: true, destroyed: false },
    ],
  });
}

describe("game saves that race each other", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    process.env.NODE_ENV = "test";
    setTestGalaxySeed(20261214);
    vi.spyOn(logger, "info").mockImplementation(() => {});
    vi.spyOn(logger, "debug").mockImplementation(() => {});
    vi.spyOn(logger, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
    setTestGalaxySeed(null);
    vi.restoreAllMocks();
  });

  describe("lobby (#95)", () => {
    it("a join at the same moment as the host's option change keeps both", async () => {
      installCollection(lobby());
      const newOptions = plain(stored.gameOptions);
      newOptions.opponentOptions[1] = { name: "", type: EASY };

      const [options, join] = await Promise.all([
        GameController.updateGameOptions({ sessionId: HOST, gameId: GAME_ID, gameOptions: newOptions }),
        GameController.joinGame({ gameId: GAME_ID, sessionId: GUEST, playerName: "Guest" }),
      ]);

      expect(options.success).toBe(true);
      expect(join.success).toBe(true);
      expect(conflicts).toBeGreaterThan(0);
      expect(stored.gameOptions.opponentOptions[1].type).toBe(EASY);
      expect(stored.players.map((p: any) => p.sessionId)).toEqual([HOST, GUEST]);
      // The join's answer is the game as saved, with the guest in it
      expect(join.game!.players.map((p) => p.sessionId)).toEqual([HOST, GUEST]);
    });

    it("a rename at the same moment as the host's option change keeps both", async () => {
      installCollection(
        lobby({
          players: [
            ...lobby().players,
            {
              name: "Guest",
              sessionId: GUEST,
              position: 1,
              Id: "player2",
              isActive: true,
              isAI: false,
              destroyed: false,
            },
          ],
        }),
      );
      const newOptions = plain(stored.gameOptions);
      newOptions.opponentOptions[2] = { name: "", type: EASY };

      const [options, rename] = await Promise.all([
        GameController.updateGameOptions({ sessionId: HOST, gameId: GAME_ID, gameOptions: newOptions }),
        GameController.changePlayerName({ sessionId: GUEST, gameId: GAME_ID, playerName: "Renamed" }),
      ]);

      expect(options.success).toBe(true);
      expect(rename.success).toBe(true);
      expect(conflicts).toBeGreaterThan(0);
      expect(stored.gameOptions.opponentOptions[2].type).toBe(EASY);
      expect(stored.gameOptions.opponentOptions[0].name).toBe("Renamed");
      expect(stored.players[1].name).toBe("Renamed");
    });

    it("the host's options, sent with a joined player's old name, keep the player's new name", async () => {
      installCollection(
        lobby({
          players: [
            ...lobby().players,
            {
              name: "Guest",
              sessionId: GUEST,
              position: 1,
              Id: "player2",
              isActive: true,
              isAI: false,
              destroyed: false,
            },
          ],
        }),
      );
      // The host's form shows the guest's name from before the rename
      const hostsCopy = plain(stored.gameOptions);
      hostsCopy.opponentOptions[0].name = "Guest";
      hostsCopy.opponentOptions[1] = { name: "", type: EASY };

      await GameController.changePlayerName({ sessionId: GUEST, gameId: GAME_ID, playerName: "Renamed" });
      const result = await GameController.updateGameOptions({
        sessionId: HOST,
        gameId: GAME_ID,
        gameOptions: hostsCopy,
      });

      expect(result.success).toBe(true);
      expect(stored.gameOptions.opponentOptions[0].name).toBe("Renamed");
      expect(stored.gameOptions.opponentOptions[1].type).toBe(EASY);
    });

    it("two joins at the same moment take different slots", async () => {
      installCollection(
        lobby({
          gameOptions: {
            ...lobby().gameOptions,
            opponentOptions: [
              { name: "", type: OPEN },
              { name: "", type: OPEN },
              { name: "", type: CLOSED },
            ],
          },
        }),
      );

      const [a, b] = await Promise.all([
        GameController.joinGame({ gameId: GAME_ID, sessionId: "a", playerName: "A" }),
        GameController.joinGame({ gameId: GAME_ID, sessionId: "b", playerName: "B" }),
      ]);

      expect(a.success && b.success).toBe(true);
      expect(new Set([a.playerPosition, b.playerPosition])).toEqual(new Set([1, 2]));
      expect(stored.players.map((p: any) => p.position)).toEqual([0, 1, 2]);
      expect(stored.gameOptions.opponentOptions[0].type).toBe(HUMAN);
      expect(stored.gameOptions.opponentOptions[1].type).toBe(HUMAN);
    });

    it("a join racing the start is either in the started game or refused", async () => {
      // Slot 1 open for the guest, slot 2 a computer
      installCollection(
        lobby({
          gameOptions: {
            ...lobby().gameOptions,
            opponentOptions: [
              { name: "", type: OPEN },
              { name: "", type: EASY },
              { name: "", type: CLOSED },
            ],
          },
        }),
      );

      const [start, join] = await Promise.all([
        GameController.startGame({ gameId: GAME_ID, sessionId: HOST }),
        GameController.joinGame({ gameId: GAME_ID, sessionId: GUEST, playerName: "Guest" }),
      ]);

      expect(start.success).toBe(true);
      expect(stored.status).toBe("in_progress");
      const engineIds = (stored.gameState as engine.ModelData).players.map((p) => p.id);
      const dbIds = stored.players.map((p: any) => p.Id);
      // Never a player record without a player in the game, or the reverse
      expect([...dbIds].sort()).toEqual([...engineIds].sort());
      if (join.success) {
        expect(stored.players.some((p: any) => p.sessionId === GUEST)).toBe(true);
      } else {
        expect(join.error).toBe("Game has already started");
      }
    });

    it("a second start is refused rather than building a new galaxy", async () => {
      installCollection(
        lobby({ gameOptions: { ...lobby().gameOptions, opponentOptions: [{ name: "", type: EASY }] } }),
      );

      const first = await GameController.startGame({ gameId: GAME_ID, sessionId: HOST });
      const gameState = plain(stored.gameState);
      const second = await GameController.startGame({ gameId: GAME_ID, sessionId: HOST });

      expect(first.success).toBe(true);
      expect(second).toEqual({ success: false, error: "Game has already started" });
      expect(stored.gameState).toEqual(gameState);
    });

    it("a refused change writes nothing", async () => {
      installCollection(lobby());
      const before = plain(stored);

      const result = await GameController.updateGameOptions({
        sessionId: "stranger",
        gameId: GAME_ID,
        gameOptions: {},
      });

      expect(result).toEqual({ success: false, error: "Player not found in game" });
      expect(writes).toHaveLength(0);
      expect(stored).toEqual(before);
    });
  });

  describe("lobby slots (#104)", () => {
    function withSlots(
      types: number[],
      players?: Record<string, any>[],
      systemsToGenerate?: number,
    ): Record<string, any> {
      const base = lobby();
      return lobby({
        ...(players && { players: [...base.players, ...players] }),
        gameOptions: {
          ...base.gameOptions,
          ...(systemsToGenerate !== undefined && { systemsToGenerate }),
          opponentOptions: types.map((type) => ({ name: "", type })),
        },
      });
    }
    const guestAt = (position: number) => ({
      name: "Guest",
      sessionId: GUEST,
      position,
      Id: `player_${position}`,
      isActive: true,
      isAI: false,
      destroyed: false,
    });

    it("a join takes the first open slot, not one a computer holds, and the start has unique players", async () => {
      installCollection(withSlots([EASY, OPEN, CLOSED]));

      const join = await GameController.joinGame({ gameId: GAME_ID, sessionId: GUEST, playerName: "Guest" });

      expect(join.success).toBe(true);
      expect(join.playerPosition).toBe(2);
      expect(join.playerId).toBe("player_2");
      expect(stored.gameOptions.opponentOptions[1].type).toBe(HUMAN);
      expect(stored.gameOptions.opponentOptions[1].name).toBe("Guest");

      const start = await GameController.startGame({ gameId: GAME_ID, sessionId: HOST });
      expect(start.success).toBe(true);
      const dbIds = stored.players.map((p: any) => p.Id);
      const engineIds = (stored.gameState as engine.ModelData).players.map((p) => p.id);
      expect(new Set(dbIds).size).toBe(dbIds.length);
      expect([...dbIds].sort()).toEqual([...engineIds].sort());
      const positions = stored.players.map((p: any) => p.position);
      expect(new Set(positions).size).toBe(positions.length);
    });

    it("a join with no open slot is refused and writes nothing", async () => {
      installCollection(withSlots([EASY, CLOSED, CLOSED]));

      const join = await GameController.joinGame({ gameId: GAME_ID, sessionId: GUEST, playerName: "Guest" });

      expect(join).toEqual({ success: false, error: "Game is full" });
      expect(writes).toHaveLength(0);
    });

    it("a join ignores an Open slot past the system count", async () => {
      installCollection(withSlots([EASY, OPEN, CLOSED], undefined, 2));

      const join = await GameController.joinGame({ gameId: GAME_ID, sessionId: GUEST, playerName: "Guest" });

      expect(join).toEqual({ success: false, error: "Game is full" });
      expect(writes).toHaveLength(0);
    });

    it("a join ignores an Open slot past the system count in a three-system game", async () => {
      installCollection(withSlots([EASY, EASY, OPEN], undefined, 3));

      const join = await GameController.joinGame({ gameId: GAME_ID, sessionId: GUEST, playerName: "Guest" });

      expect(join).toEqual({ success: false, error: "Game is full" });
      expect(writes).toHaveLength(0);
    });

    it("a start creates no computer past the system count", async () => {
      installCollection(withSlots([EASY, CLOSED, EXPERT], undefined, 2));

      const start = await GameController.startGame({ gameId: GAME_ID, sessionId: HOST });

      expect(start.success).toBe(true);
      const ai = stored.players.filter((p: any) => p.isAI);
      expect(ai).toHaveLength(1);
      expect(ai[0].position).toBe(1);
      expect(stored.players.some((p: any) => p.position === 3)).toBe(false);
      const dbIds = stored.players.map((p: any) => p.Id);
      expect(new Set(dbIds).size).toBe(dbIds.length);
    });

    it("a join skips a position a stored player already holds", async () => {
      installCollection(withSlots([OPEN, OPEN, OPEN], [guestAt(1)]));

      const join = await GameController.joinGame({ gameId: GAME_ID, sessionId: "third", playerName: "Third" });

      expect(join.success).toBe(true);
      expect(join.playerPosition).toBe(2);
    });

    it("the host's stale options cannot reopen or replace a joined player's slot", async () => {
      installCollection(withSlots([OPEN, CLOSED, CLOSED]));
      await GameController.joinGame({ gameId: GAME_ID, sessionId: GUEST, playerName: "Guest" });

      for (const type of [OPEN, EASY]) {
        const result = await GameController.updateGameOptions({
          sessionId: HOST,
          gameId: GAME_ID,
          gameOptions: {
            opponentOptions: [
              { name: "", type },
              { name: "", type: CLOSED },
              { name: "", type: CLOSED },
            ],
          },
        });
        expect(result.success).toBe(true);
        expect(stored.gameOptions.opponentOptions[0].type).toBe(HUMAN);
        expect(stored.gameOptions.opponentOptions[0].name).toBe("Guest");
      }
    });

    it("a start creates no computer on a position a human holds", async () => {
      installCollection(withSlots([EASY, CLOSED, CLOSED], [guestAt(1)]));

      const start = await GameController.startGame({ gameId: GAME_ID, sessionId: HOST });

      expect(start.success).toBe(true);
      const dbIds = stored.players.map((p: any) => p.Id);
      expect(new Set(dbIds).size).toBe(dbIds.length);
      expect(stored.players.filter((p: any) => p.isAI)).toHaveLength(0);
      expect(stored.players).toHaveLength(2);
    });
  });

  describe("system count below a joined player (#106)", () => {
    const guestAt = (position: number) => ({
      name: "Guest",
      sessionId: GUEST,
      position,
      Id: `player_${position}`,
      isActive: true,
      isAI: false,
      destroyed: false,
    });
    function fourSystemLobby(guestPosition: number): Record<string, any> {
      const base = lobby();
      const opponentOptions = [OPEN, OPEN, OPEN].map((type, i) =>
        i + 1 === guestPosition ? { name: "Guest", type: HUMAN } : { name: "", type },
      );
      return lobby({
        players: [...base.players, guestAt(guestPosition)],
        gameOptions: { ...base.gameOptions, systemsToGenerate: 4, opponentOptions },
      });
    }

    it("refuses a system count that leaves a joined player without a home planet, and writes nothing", async () => {
      installCollection(fourSystemLobby(3));

      const result = await GameController.updateGameOptions({
        sessionId: HOST,
        gameId: GAME_ID,
        gameOptions: { systemsToGenerate: 2 },
      });

      expect(result).toEqual({
        success: false,
        error: "Number of systems can't be lower than 4: Player 4 has already joined",
      });
      expect(writes).toHaveLength(0);
      expect(stored.gameOptions.systemsToGenerate).toBe(4);
    });

    it("allows the lowest system count that still seats every joined player", async () => {
      installCollection(fourSystemLobby(2));

      const result = await GameController.updateGameOptions({
        sessionId: HOST,
        gameId: GAME_ID,
        gameOptions: { systemsToGenerate: 3 },
      });

      expect(result.success).toBe(true);
      expect(stored.gameOptions.systemsToGenerate).toBe(3);
    });

    it("lets the host fix a lobby saved with too few systems by raising the count", async () => {
      const game = fourSystemLobby(3);
      installCollection({ ...game, gameOptions: { ...game.gameOptions, systemsToGenerate: 2 } });

      const result = await GameController.updateGameOptions({
        sessionId: HOST,
        gameId: GAME_ID,
        gameOptions: { systemsToGenerate: 4 },
      });

      expect(result.success).toBe(true);
      expect(stored.gameOptions.systemsToGenerate).toBe(4);
    });

    it("refuses to start a lobby saved with a joined player past the system count", async () => {
      const game = fourSystemLobby(3);
      installCollection({ ...game, gameOptions: { ...game.gameOptions, systemsToGenerate: 2 } });

      const start = await GameController.startGame({ gameId: GAME_ID, sessionId: HOST });

      expect(start).toEqual({
        success: false,
        error: "Number of systems can't be lower than 4: Player 4 has already joined",
      });
      expect(writes).toHaveLength(0);
      expect(stored.status).toBe("waiting_for_players");
    });
  });

  describe("destroyed in battle (#103)", () => {
    it("a player destroyed by an advance is marked destroyed in the same save", async () => {
      const game = startedGame();
      const guest = (game.gameState as engine.ModelData).players.find((p) => p.id === "player2")!;
      guest.ownedPlanetIds = [];
      guest.fleetsInTransit = [];
      installCollection(game);

      const result = await GameController.advanceGameStateWithOptionalCommand(GAME_ID);

      expect(result.success).toBe(true);
      expect((result.destroyedPlayers ?? []).map((p) => p.id)).toContain("player2");
      const byId = (id: string) => stored.players.find((p: any) => p.Id === id);
      expect(byId("player2").destroyed).toBe(true);
      expect(byId("player1").destroyed).toBe(false);
      expect(byId("player3").destroyed).toBe(false);
      expect(writes).toHaveLength(1);
      expect(writes[0].players).toBeDefined();
    });

    it("an advance that destroys nobody writes no players", async () => {
      installCollection(startedGame());

      const result = await GameController.advanceGameStateWithOptionalCommand(GAME_ID);

      expect(result.success).toBe(true);
      expect(writes).toHaveLength(1);
      expect(writes[0].players).toBeUndefined();
    });
  });

  describe("resign and resume (#99)", () => {
    it("a resign racing a time advance loses neither", async () => {
      installCollection(startedGame());

      const [resign, advance] = await Promise.all([
        GameController.resignPlayer(GUEST, GAME_ID, BOTH),
        GameController.advanceGameStateWithOptionalCommand(GAME_ID),
      ]);

      expect(resign.success).toBe(true);
      expect(advance.success).toBe(true);
      expect(conflicts).toBeGreaterThan(0);
      const modelData = stored.gameState as engine.ModelData;
      const guest = modelData.players.find((p) => p.id === "player2")!;
      // The resignation is in the game state and in the player's record, saved together
      expect(guest.destroyed).toBe(true);
      expect(guest.ownedPlanetIds).toEqual([]);
      expect(stored.players.find((p: any) => p.sessionId === GUEST).destroyed).toBe(true);
      // And the game state is the later of the two saves, not an older copy
      expect(modelData.lastSnapshotTime).toBe(
        Math.max(resign.gameData!.lastSnapshotTime, advance.gameData!.lastSnapshotTime),
      );
    });

    it("a resign advances the game to now first", async () => {
      installCollection(startedGame());
      const before = (stored.gameState as engine.ModelData).lastSnapshotTime;

      const result = await GameController.resignPlayer(GUEST, GAME_ID, BOTH);

      expect(result.success).toBe(true);
      expect(result.resignedPlayer!.id).toBe("player2");
      expect(writes).toHaveLength(1);
      expect((stored.gameState as engine.ModelData).lastSnapshotTime).toBeGreaterThan(before);
      expect(writes[0].players).toBeDefined();
    });

    it("a resign while every human is connected advances the game", async () => {
      installCollection(startedGame());
      const before = (stored.gameState as engine.ModelData).currentCycle;

      const result = await GameController.resignPlayer(GUEST, GAME_ID, BOTH);

      expect(result.success).toBe(true);
      expect((stored.gameState as engine.ModelData).currentCycle).toBeGreaterThan(before);
    });

    it("a resign during a pause moves the clock to now without advancing", async () => {
      installCollection(startedGame());
      const before = plain(stored.gameState as engine.ModelData);
      const startedAt = Date.now();

      // The host is missing, so the game is paused
      const result = await GameController.resignPlayer(GUEST, GAME_ID, new Set([GUEST]));

      expect(result.success).toBe(true);
      expect(result.events ?? []).toHaveLength(0);
      expect(writes).toHaveLength(1);
      const after = stored.gameState as engine.ModelData;
      expect(after.currentCycle).toBe(before.currentCycle);
      expect(after.lastSnapshotTime).toBeGreaterThanOrEqual(startedAt);
      expect(after.players.find((p) => p.id === "player2")!.destroyed).toBe(true);
      expect(stored.players.find((p: any) => p.sessionId === GUEST).destroyed).toBe(true);
    });

    it("a resign whose own advance destroys the player resigns them once", async () => {
      const game = startedGame();
      const guest = (game.gameState as engine.ModelData).players.find((p) => p.id === "player2")!;
      guest.ownedPlanetIds = [];
      guest.fleetsInTransit = [];
      installCollection(game);

      const result = await GameController.resignPlayer(GUEST, GAME_ID, BOTH);

      expect(result.success).toBe(true);
      expect(result.resignedPlayer!.id).toBe("player2");
      expect((result.destroyedPlayers ?? []).map((p) => p.id)).not.toContain("player2");
      expect(stored.players.find((p: any) => p.sessionId === GUEST).destroyed).toBe(true);
      expect(writes).toHaveLength(1);
    });

    it("a resign by a player destroyed in an earlier advance is refused and writes nothing", async () => {
      const game = startedGame();
      const modelData = game.gameState as engine.ModelData;
      const guestIndex = modelData.players.findIndex((p) => p.id === "player2");
      const [guest] = modelData.players.splice(guestIndex, 1);
      modelData.playersDestroyed = [...(modelData.playersDestroyed ?? []), guest];
      installCollection(game);
      const nonce = stored.nonce;

      const result = await GameController.resignPlayer(GUEST, GAME_ID, BOTH);

      expect(result.success).toBe(false);
      expect(writes).toHaveLength(0);
      expect(stored.nonce).toBe(nonce);
    });

    it("a refused command writes nothing", async () => {
      installCollection(startedGame());
      const nonce = stored.nonce;

      const result = await GameController.advanceGameStateWithOptionalCommand(GAME_ID, {
        sessionId: "stranger",
        command: { type: "NOOP" } as any,
      });

      expect(result.success).toBe(false);
      expect(writes).toHaveLength(0);
      expect(stored.nonce).toBe(nonce);
    });

    it("a player who is already destroyed can't resign again", async () => {
      const game = startedGame();
      game.players[1].destroyed = true;
      installCollection(game);

      const result = await GameController.resignPlayer(GUEST, GAME_ID, BOTH);

      expect(result.success).toBe(false);
      expect(result.error).toBe("Player has already been destroyed");
      expect(writes).toHaveLength(0);
    });

    it("the snapshot reset moves the game's clock to now without advancing it", async () => {
      installCollection(startedGame());
      const before = plain(stored.gameState as engine.ModelData);

      const reset = await GameController.resetGameSnapshotTime(GAME_ID);

      const after = stored.gameState as engine.ModelData;
      expect(reset).toBe(true);
      expect(after.lastSnapshotTime).toBeGreaterThan(before.lastSnapshotTime);
      expect(after.currentCycle).toBe(before.currentCycle);
    });

    it("the snapshot reset leaves a game that isn't in progress alone", async () => {
      installCollection(lobby());

      expect(await GameController.resetGameSnapshotTime(GAME_ID)).toBe(false);
      expect(writes).toHaveLength(0);
    });
  });

  describe("saveGameWithConcurrencyProtection", () => {
    it("protects a game saved before nonces existed: of two first saves, neither is lost", async () => {
      installCollection(lobby({ nonce: undefined }));

      await Promise.all([
        saveGameWithConcurrencyProtection(ServerGameModel, GAME_ID, async (game) => ({ name: `${game.name}+a` })),
        saveGameWithConcurrencyProtection(ServerGameModel, GAME_ID, async (game) => ({ name: `${game.name}+b` })),
      ]);

      expect(conflicts).toBe(1);
      expect(["Lobby+a+b", "Lobby+b+a"]).toContain(stored.name);
      expect(stored.nonce).toBeDefined();
    });

    describe("a game that isn't in the collection", () => {
      const MISSING_ID = new mongoose.Types.ObjectId().toString();

      it("a missing game throws GameNotFoundError", async () => {
        installCollection(startedGame());

        await expect(
          saveGameWithConcurrencyProtection(ServerGameModel, MISSING_ID, async () => ({})),
        ).rejects.toBeInstanceOf(GameNotFoundError);
        expect(writes).toHaveLength(0);
      });

      it("an advance of a missing game says the game is not running", async () => {
        vi.spyOn(logger, "error").mockImplementation(() => {});
        installCollection(startedGame());

        const result = await GameController.advanceGameStateWithOptionalCommand(MISSING_ID);

        expect(result).toMatchObject({
          success: false,
          error: `Game not found: ${MISSING_ID}`,
          gameNotRunning: true,
        });
        expect(writes).toHaveLength(0);
      });

      it("a join of a missing game answers 'Game not found'", async () => {
        installCollection(lobby());

        const join = await GameController.joinGame({ gameId: MISSING_ID, sessionId: GUEST, playerName: "Guest" });

        expect(join).toEqual({ success: false, error: "Game not found" });
        expect(writes).toHaveLength(0);
      });
    });
  });
});
