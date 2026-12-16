import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as engine from "astriarch-engine";

vi.mock("../database/DocumentPersistence", () => ({
  saveGameWithConcurrencyProtection: vi.fn(),
}));
vi.mock("../services/EventPersistenceService", () => ({
  eventPersistenceService: { persistCommandAndEvents: vi.fn(), persistEvents: vi.fn() },
}));

import { GameController } from "./GameControllerWebSocket";
import { saveGameWithConcurrencyProtection } from "../database/DocumentPersistence";
import { buildStartingGameModel } from "../utils/buildGameModel";
import { setTestGalaxySeed } from "../utils/testGalaxySeed";
import { logger } from "../utils/logger";

const GAME_ID = "g1";
const SESSION_ID = "s1";
const START_CYCLE = 3;
const START_TIME = 1_800_000_000_000;
/** The speed change arrives this long after the game's last snapshot. */
const CHANGE_AFTER_MS = 5000;
/** And the next time advance comes this long after the change. */
const NEXT_ADVANCE_AFTER_MS = 5000;

const msPerCycle = (speed: engine.GameSpeed) => engine.GameController.GAME_SPEED_MS_PER_CYCLE[speed];

let modelData: engine.ModelData;
let status: string;
/** Every update the saves wrote, in order. */
let saves: Record<string, unknown>[];

function buildModel(speed: engine.GameSpeed): void {
  const players = [
    engine.Player.constructPlayer("p1", engine.PlayerType.Human, "Host", engine.playerColors[0]),
    engine.Player.constructPlayer("p2", engine.PlayerType.Computer_Easy, "Computer 1", engine.playerColors[1]),
  ];
  const gameModel = buildStartingGameModel(players, {
    systemsToGenerate: 2,
    planetsPerSystem: 4,
    galaxySize: engine.GalaxySizeOption.SMALL,
    distributePlanetsEvenly: true,
    quickStart: true,
    gameSpeed: speed,
  });
  modelData = gameModel.modelData;
  modelData.currentCycle = START_CYCLE;
  modelData.lastSnapshotTime = START_TIME;
}

describe("GameController.adjustGameSpeed", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    process.env.NODE_ENV = "test";
    setTestGalaxySeed(20261207);
    vi.spyOn(logger, "info").mockImplementation(() => {});
    vi.spyOn(logger, "debug").mockImplementation(() => {});
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    status = "in_progress";
    saves = [];
    vi.mocked(saveGameWithConcurrencyProtection).mockImplementation((async (
      _model: unknown,
      _gameId: string,
      transform: (doc: unknown) => Promise<Record<string, unknown> | null>,
    ) => {
      const game = {
        status,
        players: [{ sessionId: SESSION_ID, name: "Host" }],
        gameOptions: { gameSpeed: modelData.gameOptions.gameSpeed },
        gameState: modelData,
      };
      const update = await transform(game);
      // null means refuse: nothing is written
      if (!update) return game;
      saves.push(update);
      if (update.gameState) modelData = update.gameState as engine.ModelData;
      return { ...game, ...update };
    }) as any);
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env.NODE_ENV = originalNodeEnv;
    setTestGalaxySeed(null);
    vi.restoreAllMocks();
  });

  it.each([
    ["slowing down", engine.GameSpeed.FAST, engine.GameSpeed.NORMAL],
    ["speeding up", engine.GameSpeed.NORMAL, engine.GameSpeed.FAST],
  ])("%s mid-interval counts each part of the interval at the speed it ran at", async (_name, from, to) => {
    buildModel(from);
    const changeAt = START_TIME + CHANGE_AFTER_MS;
    vi.setSystemTime(changeAt);

    const result = await GameController.adjustGameSpeed(SESSION_ID, { gameId: GAME_ID, newSpeed: to });

    expect(result.success).toBe(true);
    const cycleAtChange = START_CYCLE + CHANGE_AFTER_MS / msPerCycle(from);
    // The switch point the clients get
    expect(result.gameData!.lastSnapshotTime).toBe(changeAt);
    expect(result.gameData!.currentCycle).toBeCloseTo(cycleAtChange, 12);
    expect(result.gameData!.gameOptions.gameSpeed).toBe(to);
    // Through the concurrency-protected save, with the game's own options in step
    expect(saves).toHaveLength(1);
    expect(saves[0]["gameOptions.gameSpeed"]).toBe(to);

    // The next advance counts only the time since the change at the new speed
    vi.setSystemTime(changeAt + NEXT_ADVANCE_AFTER_MS);
    const next = await GameController.advanceGameStateWithOptionalCommand(GAME_ID);
    expect(next.success).toBe(true);
    expect(next.currentCycle).toBeCloseTo(cycleAtChange + NEXT_ADVANCE_AFTER_MS / msPerCycle(to), 12);
  });

  it("rejects a session that isn't a player in the game", async () => {
    buildModel(engine.GameSpeed.FAST);
    vi.setSystemTime(START_TIME + CHANGE_AFTER_MS);

    const result = await GameController.adjustGameSpeed("someone-else", {
      gameId: GAME_ID,
      newSpeed: engine.GameSpeed.NORMAL,
    });

    expect(result.success).toBe(false);
    expect(modelData.gameOptions.gameSpeed).toBe(engine.GameSpeed.FAST);
    expect(modelData.lastSnapshotTime).toBe(START_TIME);
    expect(saves).toHaveLength(0);
  });

  it("rejects an invalid speed without touching the game", async () => {
    buildModel(engine.GameSpeed.FAST);

    const result = await GameController.adjustGameSpeed(SESSION_ID, { gameId: GAME_ID, newSpeed: 42 });

    expect(result.success).toBe(false);
    expect(saveGameWithConcurrencyProtection).not.toHaveBeenCalled();
  });

  it("rejects an empty sessionId without saving", async () => {
    buildModel(engine.GameSpeed.FAST);
    vi.setSystemTime(START_TIME + CHANGE_AFTER_MS);

    const result = await GameController.adjustGameSpeed("", { gameId: GAME_ID, newSpeed: engine.GameSpeed.NORMAL });

    expect(result.success).toBe(false);
    expect(result.error).toBe("Session ID is required");
    expect(saveGameWithConcurrencyProtection).not.toHaveBeenCalled();
    expect(modelData.gameOptions.gameSpeed).toBe(engine.GameSpeed.FAST);
  });

  it("on a concurrency retry, the switch point and saved speed come from the second attempt", async () => {
    buildModel(engine.GameSpeed.FAST);
    const firstAt = START_TIME + CHANGE_AFTER_MS;
    const secondAt = firstAt + 700;
    vi.setSystemTime(firstAt);
    const original = JSON.parse(JSON.stringify(modelData)) as engine.ModelData;
    vi.mocked(saveGameWithConcurrencyProtection).mockImplementation((async (
      _model: unknown,
      _gameId: string,
      transform: (doc: unknown) => Promise<Record<string, unknown> | null>,
    ) => {
      const doc = () => ({
        status,
        players: [{ sessionId: SESSION_ID, name: "Host" }],
        gameOptions: { gameSpeed: original.gameOptions.gameSpeed },
        gameState: JSON.parse(JSON.stringify(original)),
      });
      // First attempt is discarded (a concurrent write), then the clock moves on and it retries
      await transform(doc());
      vi.setSystemTime(secondAt);
      const game = doc();
      const update = await transform(game);
      if (!update) return game;
      saves.push(update);
      return { ...game, ...update };
    }) as any);

    const result = await GameController.adjustGameSpeed(SESSION_ID, {
      gameId: GAME_ID,
      newSpeed: engine.GameSpeed.NORMAL,
    });

    expect(result.success).toBe(true);
    expect(result.gameData!.lastSnapshotTime).toBe(secondAt);
    expect(result.gameData!.currentCycle).toBeCloseTo(
      START_CYCLE + (secondAt - START_TIME) / msPerCycle(engine.GameSpeed.FAST),
      12,
    );
    expect(saves).toHaveLength(1);
    expect(saves[0]["gameOptions.gameSpeed"]).toBe(engine.GameSpeed.NORMAL);
  });
});
