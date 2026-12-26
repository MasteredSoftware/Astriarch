import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Request, Response } from "express";

vi.mock("../models/Game", () => ({ ServerGameModel: { findOne: vi.fn(), deleteMany: vi.fn() } }));
vi.mock("../database/DocumentPersistence", () => ({ saveGameWithConcurrencyProtection: vi.fn() }));
vi.mock("../utils/testScenarios", () => ({ grantNearestPlanetWithScout: vi.fn(), handOverPlanetsToComputer: vi.fn() }));
vi.mock("../utils/testFleetAttackScenario", () => ({ setupFleetAttack: vi.fn() }));
vi.mock("../utils/testBuildScenario", () => ({ setBuildState: vi.fn() }));

import { testRoutes } from "./testRoutes";
import { getTestGalaxySeed, setTestGalaxySeed } from "../utils/testGalaxySeed";
import { ServerGameModel } from "../models/Game";
import { saveGameWithConcurrencyProtection } from "../database/DocumentPersistence";
import { grantNearestPlanetWithScout, handOverPlanetsToComputer } from "../utils/testScenarios";
import { WebSocketServer } from "../websocket/WebSocketServer";
import { setupFleetAttack } from "../utils/testFleetAttackScenario";
import { setBuildState } from "../utils/testBuildScenario";
import { logger } from "../utils/logger";

function getPostHandler(path: string) {
  const routeLayer = (testRoutes as any).stack.find(
    (layer: any) => layer.route?.path === path && layer.route?.methods?.post,
  );
  if (!routeLayer) {
    throw new Error(`Test route POST ${path} handler not found`);
  }
  return routeLayer.route.stack[0].handle as (req: Request, res: Response) => void | Promise<void>;
}

function mockResponse() {
  const res = { json: vi.fn(), status: vi.fn() } as unknown as Response & {
    json: ReturnType<typeof vi.fn>;
    status: ReturnType<typeof vi.fn>;
  };
  res.status.mockReturnValue(res);
  return res;
}

describe("testRoutes /galaxy-seed", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    process.env.NODE_ENV = "test";
    setTestGalaxySeed(null);
  });

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
    setTestGalaxySeed(null);
    vi.restoreAllMocks();
  });

  it("sets an integer seed", () => {
    const res = mockResponse();
    getPostHandler("/galaxy-seed")({ body: { seed: 1234 } } as Request, res);
    expect(res.json).toHaveBeenCalledWith({ ok: true, seed: 1234 });
    expect(getTestGalaxySeed()).toBe(1234);
  });

  it("clears the seed with null", () => {
    setTestGalaxySeed(99);
    const res = mockResponse();
    getPostHandler("/galaxy-seed")({ body: { seed: null } } as Request, res);
    expect(res.json).toHaveBeenCalledWith({ ok: true, seed: null });
    expect(getTestGalaxySeed()).toBeNull();
  });

  it.each([["abc"], [1.5], [undefined]])("rejects invalid seed %s", (seed) => {
    const res = mockResponse();
    getPostHandler("/galaxy-seed")({ body: { seed } } as Request, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(getTestGalaxySeed()).toBeNull();
  });

  it("never returns a seed outside NODE_ENV=test", () => {
    setTestGalaxySeed(5);
    process.env.NODE_ENV = "production";
    expect(getTestGalaxySeed()).toBeNull();
  });
});

describe("testRoutes /grant-planet", () => {
  const findOne = vi.mocked(ServerGameModel.findOne);
  const save = vi.mocked(saveGameWithConcurrencyProtection);
  const grant = vi.mocked(grantNearestPlanetWithScout);

  beforeEach(() => {
    vi.spyOn(logger, "info").mockImplementation(() => logger);
    vi.spyOn(logger, "error").mockImplementation(() => logger);
  });

  afterEach(() => {
    findOne.mockReset();
    save.mockReset();
    grant.mockReset();
    vi.restoreAllMocks();
  });

  it.each([["my-game"], [undefined], [42]])("rejects game name %s without the __e2e__ prefix", async (gameName) => {
    const res = mockResponse();
    await getPostHandler("/grant-planet")({ body: { gameName } } as Request, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(findOne).not.toHaveBeenCalled();
  });

  it("returns 404 when the in-progress game is missing", async () => {
    findOne.mockResolvedValue(null as never);
    const res = mockResponse();
    await getPostHandler("/grant-planet")({ body: { gameName: "__e2e__missing" } } as Request, res);
    expect(findOne).toHaveBeenCalledWith({ name: "__e2e__missing", status: "in_progress" });
    expect(res.status).toHaveBeenCalledWith(404);
    expect(save).not.toHaveBeenCalled();
  });

  it("grants the planet through the concurrency-protected save and returns the result", async () => {
    const gameState = { players: [], planets: [] };
    findOne.mockResolvedValue({ _id: "game-1" } as never);
    const helperResult = { playerId: "p1", homePlanetId: 1, grantedPlanetId: 2, hexDistance: 3 };
    grant.mockReturnValue(helperResult);
    let update: unknown;
    save.mockImplementation((async (_model: unknown, id: string, transform: (doc: unknown) => Promise<unknown>) => {
      expect(id).toBe("game-1");
      update = await transform({ gameState });
      return {};
    }) as never);

    const res = mockResponse();
    await getPostHandler("/grant-planet")({ body: { gameName: "__e2e__ok" } } as Request, res);

    expect(grant).toHaveBeenCalledWith(gameState, { minHexDistance: undefined });
    expect(update).toEqual({ gameState });
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ ok: true, ...helperResult });
  });

  it("passes minHexDistance 3 through to the helper", async () => {
    const gameState = { players: [], planets: [] };
    findOne.mockResolvedValue({ _id: "game-1" } as never);
    const helperResult = { playerId: "p1", homePlanetId: 1, grantedPlanetId: 2, hexDistance: 3 };
    grant.mockReturnValue(helperResult);
    save.mockImplementation((async (_m: unknown, _id: string, transform: (doc: unknown) => Promise<unknown>) =>
      transform({ gameState })) as never);

    const res = mockResponse();
    await getPostHandler("/grant-planet")({ body: { gameName: "__e2e__far", minHexDistance: 3 } } as Request, res);

    expect(grant).toHaveBeenCalledWith(gameState, { minHexDistance: 3 });
    expect(res.json).toHaveBeenCalledWith({ ok: true, ...helperResult });
  });

  it.each([[0], [-1], [1.5], ["3"], [51]])("rejects minHexDistance %s with 400", async (minHexDistance) => {
    const res = mockResponse();
    await getPostHandler("/grant-planet")({ body: { gameName: "__e2e__bad", minHexDistance } } as Request, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(findOne).not.toHaveBeenCalled();
  });

  it("returns 500 when the helper throws", async () => {
    findOne.mockResolvedValue({ _id: "game-1" } as never);
    grant.mockImplementation(() => {
      throw new Error("no unowned planet");
    });
    save.mockImplementation((async (_m: unknown, _id: string, transform: (doc: unknown) => Promise<unknown>) =>
      transform({ gameState: {} })) as never);

    const res = mockResponse();
    await getPostHandler("/grant-planet")({ body: { gameName: "__e2e__err" } } as Request, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: "Grant planet failed", detail: "no unowned planet" });
  });
});

describe("testRoutes /setup-fleet-attack", () => {
  const findOne = vi.mocked(ServerGameModel.findOne);
  const save = vi.mocked(saveGameWithConcurrencyProtection);
  const setup = vi.mocked(setupFleetAttack);
  const helperResult = {
    playerId: "p1",
    aiPlayerId: "p2",
    homePlanetId: 1,
    targetPlanetId: 5,
    stagingPlanetId: 7,
    aiSparePlanetId: 6,
    collisionPlanetId: 3,
    hexDistance: 1,
    fleetStrength: 744,
    shipIds: ["7_1"],
  };

  beforeEach(() => {
    vi.spyOn(logger, "info").mockImplementation(() => logger);
    vi.spyOn(logger, "error").mockImplementation(() => logger);
  });

  afterEach(() => {
    findOne.mockReset();
    save.mockReset();
    setup.mockReset();
    vi.restoreAllMocks();
  });

  it.each([["my-game"], [undefined], [42]])("rejects game name %s without the __e2e__ prefix", async (gameName) => {
    const res = mockResponse();
    await getPostHandler("/setup-fleet-attack")({ body: { gameName } } as Request, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(findOne).not.toHaveBeenCalled();
  });

  it.each([[{ scouts: -1 }], [{ destroyers: 1.5 }], [{ cruisers: "3" }], [{ battleships: 201 }], [{ scouts: null }]])(
    "rejects bad counts %o with 400",
    async (counts) => {
      const res = mockResponse();
      await getPostHandler("/setup-fleet-attack")({ body: { gameName: "__e2e__bad", ...counts } } as Request, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(findOne).not.toHaveBeenCalled();
    },
  );

  it("returns 404 when the in-progress game is missing", async () => {
    findOne.mockResolvedValue(null as never);
    const res = mockResponse();
    await getPostHandler("/setup-fleet-attack")({ body: { gameName: "__e2e__missing" } } as Request, res);
    expect(findOne).toHaveBeenCalledWith({ name: "__e2e__missing", status: "in_progress" });
    expect(res.status).toHaveBeenCalledWith(404);
    expect(save).not.toHaveBeenCalled();
  });

  it("runs the helper through the concurrency-protected save, passing the counts through", async () => {
    const gameState = { players: [], planets: [] };
    findOne.mockResolvedValue({ _id: "game-1" } as never);
    setup.mockReturnValue(helperResult);
    let update: unknown;
    save.mockImplementation((async (_model: unknown, id: string, transform: (doc: unknown) => Promise<unknown>) => {
      expect(id).toBe("game-1");
      update = await transform({ gameState });
      return {};
    }) as never);

    const res = mockResponse();
    await getPostHandler("/setup-fleet-attack")(
      {
        body: { gameName: "__e2e__ok", scouts: 0, battleships: 200 },
      } as Request,
      res,
    );

    expect(setup).toHaveBeenCalledWith(gameState, { scouts: 0, battleships: 200 });
    expect(update).toEqual({ gameState });
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ ok: true, ...helperResult });
  });

  it("returns 500 with detail when the helper throws", async () => {
    findOne.mockResolvedValue({ _id: "game-1" } as never);
    setup.mockImplementation(() => {
      throw new Error("staging planet 7 is already owned");
    });
    save.mockImplementation((async (_m: unknown, _id: string, transform: (doc: unknown) => Promise<unknown>) =>
      transform({ gameState: {} })) as never);

    const res = mockResponse();
    await getPostHandler("/setup-fleet-attack")({ body: { gameName: "__e2e__err" } } as Request, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      error: "Setup fleet attack failed",
      detail: "staging planet 7 is already owned",
    });
  });
});

describe("testRoutes /set-build-state", () => {
  const findOne = vi.mocked(ServerGameModel.findOne);
  const save = vi.mocked(saveGameWithConcurrencyProtection);
  const setState = vi.mocked(setBuildState);

  beforeEach(() => {
    vi.spyOn(logger, "info").mockImplementation(() => logger);
    vi.spyOn(logger, "error").mockImplementation(() => logger);
  });

  afterEach(() => {
    findOne.mockReset();
    save.mockReset();
    setState.mockReset();
    vi.restoreAllMocks();
  });

  it("rejects a game name without the __e2e__ prefix", async () => {
    const res = mockResponse();
    await getPostHandler("/set-build-state")({ body: { gameName: "my-game" } } as Request, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(findOne).not.toHaveBeenCalled();
  });

  it.each([
    [{ resources: { energy: -1 } }],
    [{ resources: { gold: 5 } }],
    [{ planets: [{ planetId: "x" }] }],
    [{ planets: [{ planetId: 1, starshipTypeLastBuilt: 9 }] }],
    [{ planets: [{ planetId: 1, buildQueue: [{ starshipType: 0 }] }] }],
    [{ planets: [{ planetId: 1, addSpacePlatforms: 11 }] }],
    [{ planets: [{ planetId: 1, buildLastStarship: "yes" }] }],
    [{ planets: [{ planetId: 1, buildQueue: [{ starshipType: 2, remainingCycles: -1 }] }] }],
    [{ planets: [{ planetId: 1, buildQueue: [{ starshipType: 2 }, { starshipType: 2, remainingCycles: 1 }] }] }],
  ])("rejects malformed body %j with a 400", async (extra) => {
    const res = mockResponse();
    await getPostHandler("/set-build-state")({ body: { gameName: "__e2e__g", ...extra } } as Request, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(findOne).not.toHaveBeenCalled();
  });

  it("applies the state through the concurrency-protected save and returns the result", async () => {
    findOne.mockResolvedValue({ _id: "game-1" } as never);
    const helperResult = { playerId: "p1", homePlanetId: 1, ownedPlanetIds: [1], currentCycle: 2 };
    setState.mockReturnValue(helperResult);
    save.mockImplementation((async (_model: unknown, id: string, transform: (doc: unknown) => Promise<unknown>) => {
      expect(id).toBe("game-1");
      await transform({ gameState: {} });
    }) as never);
    const body = {
      gameName: "__e2e__g",
      resources: { energy: 10 },
      planets: [{ planetId: 1, buildLastStarship: true, buildQueue: [{ starshipType: 2, remainingCycles: 0.5 }] }],
    };
    const res = mockResponse();
    await getPostHandler("/set-build-state")({ body } as Request, res);
    expect(setState).toHaveBeenCalledWith({}, { resources: body.resources, planets: body.planets });
    expect(res.json).toHaveBeenCalledWith({ ok: true, ...helperResult });
  });
});

describe("testRoutes /hand-over-planets", () => {
  const findOne = vi.mocked(ServerGameModel.findOne);
  const save = vi.mocked(saveGameWithConcurrencyProtection);
  const handOver = vi.mocked(handOverPlanetsToComputer);

  beforeEach(() => {
    vi.spyOn(logger, "info").mockImplementation(() => logger);
    vi.spyOn(logger, "error").mockImplementation(() => logger);
  });

  afterEach(() => {
    findOne.mockReset();
    save.mockReset();
    handOver.mockReset();
    vi.restoreAllMocks();
  });

  it.each([["my-game"], [undefined], [42]])("rejects game name %s without the __e2e__ prefix", async (gameName) => {
    const res = mockResponse();
    await getPostHandler("/hand-over-planets")({ body: { gameName, position: 0 } } as Request, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(findOne).not.toHaveBeenCalled();
  });

  it.each([[-1], [8], [1.5], ["0"], [undefined]])("rejects position %s with 400", async (position) => {
    const res = mockResponse();
    await getPostHandler("/hand-over-planets")({ body: { gameName: "__e2e__bad", position } } as Request, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(findOne).not.toHaveBeenCalled();
  });

  it("returns 404 when the in-progress game is missing", async () => {
    findOne.mockResolvedValue(null as never);
    const res = mockResponse();
    await getPostHandler("/hand-over-planets")({ body: { gameName: "__e2e__missing", position: 0 } } as Request, res);
    expect(findOne).toHaveBeenCalledWith({ name: "__e2e__missing", status: "in_progress" });
    expect(res.status).toHaveBeenCalledWith(404);
    expect(save).not.toHaveBeenCalled();
  });

  it("returns 404 when no player is at the position", async () => {
    findOne.mockResolvedValue({ _id: "game-1", players: [{ position: 0, Id: "p1" }] } as never);
    const res = mockResponse();
    await getPostHandler("/hand-over-planets")({ body: { gameName: "__e2e__nobody", position: 3 } } as Request, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(save).not.toHaveBeenCalled();
  });

  it("hands the planets over through the concurrency-protected save and returns the ids", async () => {
    const gameState = { players: [], planets: [] };
    findOne.mockResolvedValue({ _id: "game-1", players: [{ position: 1, Id: "p2" }] } as never);
    handOver.mockReturnValue([4, 5]);
    let update: unknown;
    save.mockImplementation((async (_model: unknown, id: string, transform: (doc: unknown) => Promise<unknown>) => {
      expect(id).toBe("game-1");
      update = await transform({ gameState });
      return {};
    }) as never);

    const res = mockResponse();
    await getPostHandler("/hand-over-planets")({ body: { gameName: "__e2e__ok", position: 1 } } as Request, res);

    expect(handOver).toHaveBeenCalledWith(gameState, "p2");
    expect(update).toEqual({ gameState });
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ ok: true, playerId: "p2", planetIds: [4, 5] });
  });

  it("returns 500 with detail when the helper throws", async () => {
    findOne.mockResolvedValue({ _id: "game-1", players: [{ position: 0, Id: "p1" }] } as never);
    handOver.mockImplementation(() => {
      throw new Error("no computer player in game");
    });
    save.mockImplementation((async (_m: unknown, _id: string, transform: (doc: unknown) => Promise<unknown>) =>
      transform({ gameState: {} })) as never);

    const res = mockResponse();
    await getPostHandler("/hand-over-planets")({ body: { gameName: "__e2e__err", position: 0 } } as Request, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      error: "Hand over planets failed",
      detail: "no computer player in game",
    });
  });
});

describe("testRoutes /game-clock", () => {
  const findOne = vi.mocked(ServerGameModel.findOne);

  beforeEach(() => {
    vi.spyOn(logger, "error").mockImplementation(() => logger);
  });

  afterEach(() => {
    findOne.mockReset();
    vi.restoreAllMocks();
  });

  it("rejects a game name without the __e2e__ prefix", async () => {
    const res = mockResponse();
    await getPostHandler("/game-clock")({ body: { gameName: "my-game" } } as Request, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(findOne).not.toHaveBeenCalled();
  });

  it("returns 404 when the game is missing", async () => {
    findOne.mockResolvedValue(null as never);
    const res = mockResponse();
    await getPostHandler("/game-clock")({ body: { gameName: "__e2e__missing" } } as Request, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it("returns the game's cycle, snapshot time and the clock's last tick", async () => {
    findOne.mockResolvedValue({ _id: "game-1", gameState: { currentCycle: 7, lastSnapshotTime: 1234 } } as never);
    const lastGameClockTick = vi.fn().mockReturnValue(5678);
    vi.spyOn(WebSocketServer, "getInstance").mockReturnValue({ lastGameClockTick } as never);

    const res = mockResponse();
    await getPostHandler("/game-clock")({ body: { gameName: "__e2e__ok" } } as Request, res);

    expect(lastGameClockTick).toHaveBeenCalledWith("game-1");
    expect(res.json).toHaveBeenCalledWith({ currentCycle: 7, lastSnapshotTime: 1234, lastTickAt: 5678 });
  });

  it("returns a null last tick with no server instance", async () => {
    findOne.mockResolvedValue({ _id: "game-1", gameState: { currentCycle: 7, lastSnapshotTime: 1234 } } as never);
    vi.spyOn(WebSocketServer, "getInstance").mockReturnValue(null as never);

    const res = mockResponse();
    await getPostHandler("/game-clock")({ body: { gameName: "__e2e__ok" } } as Request, res);

    expect(res.json).toHaveBeenCalledWith({ currentCycle: 7, lastSnapshotTime: 1234, lastTickAt: null });
  });

  it("returns 500 when the lookup fails", async () => {
    findOne.mockRejectedValue(new Error("db down") as never);
    const res = mockResponse();
    await getPostHandler("/game-clock")({ body: { gameName: "__e2e__err" } } as Request, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: "Game clock failed", detail: "db down" });
  });
});
