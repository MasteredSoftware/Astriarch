import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as engine from "astriarch-engine";

import { buildStartingGameModel } from "./buildGameModel";
import { setTestGalaxySeed } from "./testGalaxySeed";
import { logger } from "./logger";
import { grantNearestPlanetWithScout, handOverPlanetsToComputer } from "./testScenarios";

function players(): engine.PlayerData[] {
  return [
    engine.Player.constructPlayer("p1", engine.PlayerType.Human, "Host", engine.playerColors[0]),
    engine.Player.constructPlayer("p2", engine.PlayerType.Computer_Easy, "Computer 1", engine.playerColors[1]),
  ];
}

const options = {
  systemsToGenerate: 2,
  planetsPerSystem: 4,
  galaxySize: engine.GalaxySizeOption.SMALL,
  distributePlanetsEvenly: true,
  quickStart: true,
  gameSpeed: engine.GameSpeed.FASTEST,
};

const mobileIds = (planet: engine.PlanetData) =>
  planet.planetaryFleet.starships
    .filter((s) => s.type !== engine.StarShipType.SystemDefense && s.type !== engine.StarShipType.SpacePlatform)
    .map((s) => s.id);

describe("grantNearestPlanetWithScout", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    process.env.NODE_ENV = "test";
    setTestGalaxySeed(20261125);
    vi.spyOn(logger, "info").mockImplementation(() => {});
  });

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
    setTestGalaxySeed(null);
    vi.restoreAllMocks();
  });

  it("grants the nearest unowned planet with one new Scout", () => {
    const { modelData, grid } = buildStartingGameModel(players(), options);
    const human = modelData.players.find((p) => p.type === engine.PlayerType.Human)!;
    const home = modelData.planets.find((p) => p.id === human.homePlanetId)!;
    const homeShipsBefore = home.planetaryFleet.starships.map((s) => s.id);
    const ownedBefore = new Set(modelData.players.flatMap((p) => p.ownedPlanetIds));

    const unowned = modelData.planets.filter((p) => !ownedBefore.has(p.id));
    const distances = unowned.map((p) => ({
      p,
      d: engine.Grid.getHexDistanceForMidPoints(grid, home.boundingHexMidPoint, p.boundingHexMidPoint),
    }));
    const minDistance = Math.min(...distances.map((x) => x.d));
    const expected = distances.filter((x) => x.d === minDistance).sort((a, b) => a.p.id - b.p.id)[0]!.p;
    const grantedShipsBefore = expected.planetaryFleet.starships.map((s) => s.id);

    const result = grantNearestPlanetWithScout(modelData);

    expect(result).toEqual({
      playerId: human.id,
      homePlanetId: home.id,
      grantedPlanetId: expected.id,
      hexDistance: minDistance,
    });
    expect(human.ownedPlanetIds).toHaveLength(2);
    expect(human.ownedPlanetIds).toContain(expected.id);
    expect(human.knownPlanetIds).toContain(expected.id);

    const granted = modelData.planets.find((p) => p.id === expected.id)!;
    expect(mobileIds(granted)).toHaveLength(1);
    const newShips = granted.planetaryFleet.starships.filter((s) => !grantedShipsBefore.includes(s.id));
    expect(newShips).toHaveLength(1);
    expect(newShips[0]!.type).toBe(engine.StarShipType.Scout);

    const allShipIds = modelData.planets.flatMap((p) => p.planetaryFleet.starships.map((s) => s.id));
    expect(new Set(allShipIds).size).toBe(allShipIds.length);

    expect(granted.planetaryFleet.compositionHash).toBe(
      engine.calculateFleetCompositionHash(granted.planetaryFleet.starships.map((s) => s.id)),
    );
    expect(home.planetaryFleet.starships.map((s) => s.id)).toEqual(homeShipsBefore);
  });

  it("throws when there is no human player", () => {
    const { modelData } = buildStartingGameModel(players(), options);
    modelData.players.forEach((p) => (p.type = engine.PlayerType.Computer_Easy));
    expect(() => grantNearestPlanetWithScout(modelData)).toThrow(/no human player/);
  });

  it("throws when every planet is owned", () => {
    const { modelData } = buildStartingGameModel(players(), options);
    const human = modelData.players.find((p) => p.type === engine.PlayerType.Human)!;
    const owned = new Set(modelData.players.flatMap((p) => p.ownedPlanetIds));
    for (const p of modelData.planets) if (!owned.has(p.id)) human.ownedPlanetIds.push(p.id);
    expect(() => grantNearestPlanetWithScout(modelData)).toThrow(/no unowned planet/);
  });

  function unownedDistances(modelData: engine.ModelData, grid: engine.Grid, fromPlanetId: number) {
    const from = modelData.planets.find((p) => p.id === fromPlanetId)!;
    const owned = new Set(modelData.players.flatMap((p) => p.ownedPlanetIds));
    return modelData.planets
      .filter((p) => !owned.has(p.id))
      .map((p) => ({
        p,
        d: engine.Grid.getHexDistanceForMidPoints(grid, from.boundingHexMidPoint, p.boundingHexMidPoint),
      }));
  }

  it("with minHexDistance grants the nearest unowned planet at least that far away", () => {
    const { modelData, grid } = buildStartingGameModel(players(), options);
    const human = modelData.players.find((p) => p.type === engine.PlayerType.Human)!;
    const distances = unownedDistances(modelData, grid, human.homePlanetId!);
    const minHexDistance = Math.min(...distances.map((x) => x.d)) + 1;
    const eligible = distances.filter((x) => x.d >= minHexDistance);
    const nearest = Math.min(...eligible.map((x) => x.d));
    const expected = eligible.filter((x) => x.d === nearest).sort((a, b) => a.p.id - b.p.id)[0]!.p;
    const shipsBefore = expected.planetaryFleet.starships.map((s) => s.id);

    const result = grantNearestPlanetWithScout(modelData, { minHexDistance });

    expect(result.grantedPlanetId).toBe(expected.id);
    expect(result.hexDistance).toBe(nearest);
    expect(result.hexDistance).toBeGreaterThanOrEqual(minHexDistance);
    expect(human.ownedPlanetIds).toContain(expected.id);
    const newShips = expected.planetaryFleet.starships.filter((s) => !shipsBefore.includes(s.id));
    expect(newShips).toHaveLength(1);
    expect(newShips[0]!.type).toBe(engine.StarShipType.Scout);
  });

  it("throws when minHexDistance is beyond the farthest unowned planet", () => {
    const { modelData, grid } = buildStartingGameModel(players(), options);
    const human = modelData.players.find((p) => p.type === engine.PlayerType.Human)!;
    const farthest = Math.max(...unownedDistances(modelData, grid, human.homePlanetId!).map((x) => x.d));
    const ownedBefore = [...human.ownedPlanetIds];
    expect(() => grantNearestPlanetWithScout(modelData, { minHexDistance: farthest + 1 })).toThrow(
      new RegExp(`at least ${farthest + 1} hexes from home \\(farthest is ${farthest}\\)`),
    );
    expect(human.ownedPlanetIds).toEqual(ownedBefore);
  });

  // Pinned seeds: one row per scenario F variant seed/minHexDistance pair in
  // apps/astriarch-frontend/e2e/scenarios/scenario-f-fleet-landing-view.spec.ts
  // (DEFAULT_VARIANTS and SOAK_VARIANTS). If galaxy generation drifts, this fails here
  // instead of as an e2e flake. Keep both lists in step.
  it.each([
    { seed: 20261125, minHexDistance: 1, hexDistance: 1 },
    { seed: 20261125, minHexDistance: 3, hexDistance: 3 },
    { seed: 20260101, minHexDistance: 1, hexDistance: 1 },
    { seed: 20260101, minHexDistance: 3, hexDistance: 3 },
    { seed: 20261201, minHexDistance: 1, hexDistance: 1 },
    { seed: 20261201, minHexDistance: 3, hexDistance: 3 },
  ])(
    "seed $seed with minHexDistance $minHexDistance grants a planet $hexDistance hex(es) away, no nearer the AI home",
    ({ seed, minHexDistance, hexDistance }) => {
      setTestGalaxySeed(seed);
      const { modelData, grid } = buildStartingGameModel(players(), options);
      const ai = modelData.players.find((p) => p.type !== engine.PlayerType.Human)!;

      const result = grantNearestPlanetWithScout(modelData, { minHexDistance });

      expect(result.hexDistance).toBe(hexDistance);
      const granted = modelData.planets.find((p) => p.id === result.grantedPlanetId)!;
      const aiHome = modelData.planets.find((p) => p.id === ai.homePlanetId)!;
      const fromAi = engine.Grid.getHexDistanceForMidPoints(
        grid,
        aiHome.boundingHexMidPoint,
        granted.boundingHexMidPoint,
      );
      expect(fromAi).toBeGreaterThanOrEqual(result.hexDistance);
    },
  );
});

describe("handOverPlanetsToComputer", () => {
  beforeEach(() => {
    setTestGalaxySeed(20261125);
  });

  afterEach(() => {
    setTestGalaxySeed(null);
  });

  it("moves every planet of the player to the computer and clears their fleets in transit", () => {
    const { modelData } = buildStartingGameModel(players(), options);
    const human = modelData.players.find((p) => p.type === engine.PlayerType.Human)!;
    const computer = modelData.players.find((p) => p.type !== engine.PlayerType.Human)!;
    const before = [...human.ownedPlanetIds];
    expect(before.length).toBeGreaterThan(0);

    const result = handOverPlanetsToComputer(modelData, human.id);

    expect(result).toEqual(before);
    expect(human.ownedPlanetIds).toEqual([]);
    expect(human.fleetsInTransit).toEqual([]);
    for (const id of before) expect(computer.ownedPlanetIds).toContain(id);
  });

  it("throws for an unknown player id", () => {
    const { modelData } = buildStartingGameModel(players(), options);
    expect(() => handOverPlanetsToComputer(modelData, "nobody")).toThrow(/not found/);
  });

  it("throws when every player is human", () => {
    const { modelData } = buildStartingGameModel(players(), options);
    modelData.players.forEach((p) => (p.type = engine.PlayerType.Human));
    expect(() => handOverPlanetsToComputer(modelData, "p1")).toThrow(/no computer player/);
  });
});
