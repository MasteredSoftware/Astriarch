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
import { GameNotFoundError } from "../database/GameNotFoundError";

const GAME_ID = "g1";
const SESSION_ID = "s1";
const PLAYER_ID = "p1";
const START_CYCLE = 3;
const START_TIME = 1_800_000_000_000;
/** When the command arrived; the server then spends PROCESSING_MS before handling it. */
const RECEIVED_AT = START_TIME + 2000;
const PROCESSING_MS = 400;

const msPerCycle = engine.GameController.GAME_SPEED_MS_PER_CYCLE[engine.GameSpeed.FASTEST];
/** The game's cycle at server time `t`. */
const cycleAt = (t: number) => START_CYCLE + (t - START_TIME) / msPerCycle;

let modelData: engine.ModelData;
let homePlanet: engine.PlanetData;
let destPlanet: engine.PlanetData;
let shipId: string;
/** What the last save wrote. */
let saved: { gameState?: engine.ModelData } | undefined;

function buildModel(): void {
  const players = [
    engine.Player.constructPlayer(PLAYER_ID, engine.PlayerType.Human, "Host", engine.playerColors[0]),
    engine.Player.constructPlayer("p2", engine.PlayerType.Computer_Easy, "Computer 1", engine.playerColors[1]),
  ];
  const gameModel = buildStartingGameModel(players, {
    systemsToGenerate: 2,
    planetsPerSystem: 4,
    galaxySize: engine.GalaxySizeOption.SMALL,
    distributePlanetsEvenly: true,
    quickStart: true,
    gameSpeed: engine.GameSpeed.FASTEST,
  });
  modelData = gameModel.modelData;
  const human = modelData.players.find((p) => p.id === PLAYER_ID)!;
  homePlanet = modelData.planets.find((p) => p.id === human.homePlanetId)!;
  destPlanet = modelData.planets.find((p) => !human.ownedPlanetIds.includes(p.id))!;
  const ship = engine.Fleet.generateStarship(engine.StarShipType.Scout, undefined, homePlanet);
  homePlanet.planetaryFleet.starships.push(ship);
  engine.Fleet.recalculateFleetCompositionHash(homePlanet.planetaryFleet);
  shipId = ship.id;
  modelData.currentCycle = START_CYCLE;
  modelData.lastSnapshotTime = START_TIME;
}

function sendShips(clientCycle: number): engine.SendShipsCommand {
  const human = modelData.players.find((p) => p.id === PLAYER_ID)!;
  const owned = modelData.planets.filter((p) => human.ownedPlanetIds.includes(p.id));
  return {
    type: engine.GameCommandType.SEND_SHIPS,
    playerId: PLAYER_ID,
    timestamp: RECEIVED_AT,
    commandId: "send-1",
    clientCycle,
    fromPlanetId: homePlanet.id,
    toPlanetId: destPlanet.id,
    fleetId: engine.Fleet.allocateFleetId(human, owned),
    shipIds: { scouts: [shipId], destroyers: [], cruisers: [], battleships: [] },
  };
}

/** The options processCommand got for `command` (the AI's commands go through it too). */
function processOptionsFor(processCommand: { mock: { calls: unknown[][] } }, command: engine.GameCommand): unknown[] {
  return processCommand.mock.calls.filter((c) => c[2] === command).map((c) => c[3]);
}

function launchCycleOf(events: engine.ClientEvent[] | undefined): number | undefined {
  const launched = events?.find((e) => e.type === engine.ClientEventType.FLEET_LAUNCHED) as
    | engine.FleetLaunchedEvent
    | undefined;
  expect(launched).toBeDefined();
  return launched!.data.launchCycle;
}

describe("GameController launch cycle wiring", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    process.env.NODE_ENV = "test";
    setTestGalaxySeed(20261125);
    vi.spyOn(logger, "info").mockImplementation(() => {});
    vi.spyOn(logger, "debug").mockImplementation(() => {});
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    buildModel();
    saved = undefined;
    vi.mocked(saveGameWithConcurrencyProtection).mockImplementation((async (
      _model: unknown,
      _gameId: string,
      transform: (doc: unknown) => Promise<Record<string, unknown>>,
    ) => {
      const game = {
        status: "in_progress",
        players: [{ sessionId: SESSION_ID, name: "Host" }],
        gameState: modelData,
      };
      const update = await transform(game);
      saved = update;
      return { ...game, ...update };
    }) as any);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(RECEIVED_AT + PROCESSING_MS);
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env.NODE_ENV = originalNodeEnv;
    setTestGalaxySeed(null);
    vi.restoreAllMocks();
  });

  it("SEND_SHIPS launches at its clientCycle measured from receivedAt", async () => {
    const processCommand = vi.spyOn(engine.CommandProcessor, "processCommand");
    const clientCycle = cycleAt(RECEIVED_AT - 300);
    const command = sendShips(clientCycle);
    const result = await GameController.handleGameCommand(SESSION_ID, GAME_ID, command, RECEIVED_AT);
    expect(result.success).toBe(true);
    expect(launchCycleOf(result.events)).toBeCloseTo(clientCycle, 12);
    const options = processOptionsFor(processCommand, command);
    expect(options).toHaveLength(1);
    expect((options[0] as { launchCycle: number }).launchCycle).toBeCloseTo(clientCycle, 12);
  });

  it("without receivedAt, processing time counts against the client", async () => {
    const clientCycle = cycleAt(RECEIVED_AT - 300);
    const result = await GameController.handleGameCommand(SESSION_ID, GAME_ID, sendShips(clientCycle));
    expect(result.success).toBe(true);
    const launchCycle = launchCycleOf(result.events)!;
    expect(launchCycle).toBeCloseTo(cycleAt(Date.now() - 500), 12);
    expect(launchCycle).toBeGreaterThan(clientCycle);
  });

  it("a client cycle further behind is clamped to 500ms before receipt", async () => {
    const result = await GameController.handleGameCommand(
      SESSION_ID,
      GAME_ID,
      sendShips(cycleAt(RECEIVED_AT - 1500)),
      RECEIVED_AT,
    );
    expect(result.success).toBe(true);
    expect(launchCycleOf(result.events)).toBeCloseTo(cycleAt(RECEIVED_AT - 500), 12);
  });

  it("other commands are unaffected", async () => {
    const processCommand = vi.spyOn(engine.CommandProcessor, "processCommand");
    const startModelSnapshot = vi.spyOn(engine.GameController, "startModelSnapshot");
    const command: engine.AdjustResearchPercentCommand = {
      type: engine.GameCommandType.ADJUST_RESEARCH_PERCENT,
      playerId: PLAYER_ID,
      timestamp: RECEIVED_AT,
      commandId: "research-1",
      clientCycle: cycleAt(RECEIVED_AT - 300),
      researchPercent: 0.5,
    };
    const result = await GameController.handleGameCommand(SESSION_ID, GAME_ID, command, RECEIVED_AT);
    expect(result.success).toBe(true);
    expect(processOptionsFor(processCommand, command)).toEqual([undefined]);
    expect(startModelSnapshot).toHaveBeenCalled();
    for (const call of startModelSnapshot.mock.calls) {
      expect(call[1]).toBeUndefined();
    }
    expect(saved?.gameState?.lastSnapshotTime).toBe(Date.now());
  });

  it("a time advance moves the game to the server's clock", async () => {
    const result = await GameController.advanceGameStateWithOptionalCommand(GAME_ID);
    expect(result.success).toBe(true);
    expect(saved?.gameState?.currentCycle).toBeCloseTo(cycleAt(Date.now()), 12);
    expect(saved?.gameState?.lastSnapshotTime).toBe(Date.now());
  });

  it("an advance of a game that is no longer in progress says the game is not running", async () => {
    vi.spyOn(logger, "error").mockImplementation(() => {});
    vi.mocked(saveGameWithConcurrencyProtection).mockImplementation((async (
      _model: unknown,
      _gameId: string,
      transform: (doc: unknown) => Promise<unknown>,
    ) => {
      const game = { status: "completed", players: [], gameState: modelData };
      await transform(game);
      return game;
    }) as any);

    const result = await GameController.advanceGameStateWithOptionalCommand(GAME_ID);

    expect(result).toMatchObject({
      success: false,
      error: "Game is not in progress",
      errorCode: "INVALID_OPERATION",
      gameNotRunning: true,
    });
  });

  it("an advance of a game with no document says the game is not running", async () => {
    vi.spyOn(logger, "error").mockImplementation(() => {});
    vi.mocked(saveGameWithConcurrencyProtection).mockRejectedValue(new GameNotFoundError(`Game not found: ${GAME_ID}`));

    const result = await GameController.advanceGameStateWithOptionalCommand(GAME_ID);

    expect(result).toMatchObject({ success: false, error: `Game not found: ${GAME_ID}`, gameNotRunning: true });
  });

  it("an advance that fails for another reason, even with the same text, leaves the game running", async () => {
    vi.spyOn(logger, "error").mockImplementation(() => {});
    vi.mocked(saveGameWithConcurrencyProtection).mockRejectedValue(new Error(`Game not found: ${GAME_ID}`));

    const result = await GameController.advanceGameStateWithOptionalCommand(GAME_ID);

    expect(result.success).toBe(false);
    expect(result.gameNotRunning).toBeUndefined();
  });
});

describe("GameController while the game is paused (#100)", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  /** Nobody connected: the human is missing, so the game is paused. */
  const NOBODY: ReadonlySet<string> = new Set();
  const EVERYONE: ReadonlySet<string> = new Set([SESSION_ID]);

  beforeEach(() => {
    process.env.NODE_ENV = "test";
    setTestGalaxySeed(20261125);
    vi.spyOn(logger, "info").mockImplementation(() => {});
    vi.spyOn(logger, "debug").mockImplementation(() => {});
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    buildModel();
    saved = undefined;
    vi.mocked(saveGameWithConcurrencyProtection).mockImplementation((async (
      _model: unknown,
      _gameId: string,
      transform: (doc: unknown) => Promise<Record<string, unknown>>,
    ) => {
      const game = {
        status: "in_progress",
        players: [{ sessionId: SESSION_ID, name: "Host", isAI: false, destroyed: false }],
        gameState: modelData,
      };
      const update = await transform(game);
      saved = update;
      return { ...game, ...update };
    }) as any);
    vi.useFakeTimers({ toFake: ["Date"] });
    // Well after the last snapshot: a running game would advance a few cycles
    vi.setSystemTime(START_TIME + 3 * msPerCycle);
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env.NODE_ENV = originalNodeEnv;
    setTestGalaxySeed(null);
    vi.restoreAllMocks();
  });

  it("a time advance only moves the clock to now", async () => {
    const result = await GameController.advanceGameStateWithOptionalCommand(GAME_ID, { connectedSessionIds: NOBODY });

    expect(result.success).toBe(true);
    expect(result.paused).toBe(true);
    expect(result.events ?? []).toHaveLength(0);
    expect(saved?.gameState?.currentCycle).toBe(START_CYCLE);
    expect(saved?.gameState?.lastSnapshotTime).toBe(Date.now());
  });

  it("with every human connected, a time advance plays the time out", async () => {
    const result = await GameController.advanceGameStateWithOptionalCommand(GAME_ID, {
      connectedSessionIds: EVERYONE,
    });

    expect(result.paused).toBe(false);
    expect(saved?.gameState?.currentCycle).toBeCloseTo(START_CYCLE + 3, 12);
  });

  it("a SEND_SHIPS launches at the paused cycle, without advancing the game", async () => {
    const result = await GameController.handleGameCommand(
      SESSION_ID,
      GAME_ID,
      sendShips(START_CYCLE),
      Date.now(),
      NOBODY,
    );

    expect(result.success).toBe(true);
    expect(launchCycleOf(result.events)).toBeCloseTo(START_CYCLE, 12);
    expect(saved?.gameState?.currentCycle).toBe(START_CYCLE);
    expect(saved?.gameState?.lastSnapshotTime).toBe(Date.now());
  });

  it("a speed change applies at the paused cycle", async () => {
    const result = await GameController.adjustGameSpeed(
      SESSION_ID,
      { gameId: GAME_ID, newSpeed: engine.GameSpeed.SLOW },
      NOBODY,
    );

    expect(result.success).toBe(true);
    expect(saved?.gameState?.currentCycle).toBe(START_CYCLE);
    expect(saved?.gameState?.lastSnapshotTime).toBe(Date.now());
    expect(saved?.gameState?.gameOptions.gameSpeed).toBe(engine.GameSpeed.SLOW);
  });
});
