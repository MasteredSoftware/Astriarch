import { describe, it, expect } from "vitest";
import * as engine from "astriarch-engine";

import { buildStartingGameModel } from "./buildGameModel";
import { setBuildState } from "./testBuildScenario";

function startingModel(): engine.ModelData {
  const players = [
    engine.Player.constructPlayer("p1", engine.PlayerType.Human, "Host", engine.playerColors[0]),
    engine.Player.constructPlayer("p2", engine.PlayerType.Computer_Easy, "Computer 1", engine.playerColors[1]),
  ];
  return buildStartingGameModel(players, {
    systemsToGenerate: 2,
    planetsPerSystem: 4,
    galaxySize: engine.GalaxySizeOption.SMALL,
    distributePlanetsEvenly: true,
    quickStart: true,
    gameSpeed: engine.GameSpeed.FASTEST,
  }).modelData;
}

describe("setBuildState", () => {
  it("puts the given resource totals on the home planet and zeroes them elsewhere", () => {
    const modelData = startingModel();
    const human = modelData.players[0]!;
    const home = modelData.planets.find((p) => p.id === human.homePlanetId)!;
    const before = { ...home.resources };

    const result = setBuildState(modelData, { resources: { energy: 100, ore: 0 } });

    expect(result).toMatchObject({ playerId: "p1", homePlanetId: home.id, ownedPlanetIds: [home.id] });
    expect(home.resources.energy).toBe(100);
    expect(home.resources.ore).toBe(0);
    // Untouched keys keep their value.
    expect(home.resources.iridium).toBe(before.iridium);
    expect(home.resources.food).toBe(before.food);
  });

  it("sets the planet's build-next-ship fields, prerequisites and queue", () => {
    const modelData = startingModel();
    const human = modelData.players[0]!;
    const home = modelData.planets.find((p) => p.id === human.homePlanetId)!;
    const nextShipId = home.nextShipId;

    setBuildState(modelData, {
      planets: [
        {
          planetId: home.id,
          buildLastStarship: false,
          starshipTypeLastBuilt: engine.StarShipType.Destroyer,
          factories: 0,
          addSpacePlatforms: 1,
          buildQueue: [{ starshipType: engine.StarShipType.Battleship, remainingCycles: 0.5 }],
        },
      ],
    });

    expect(home.buildLastStarship).toBe(false);
    expect(home.starshipTypeLastBuilt).toBe(engine.StarShipType.Destroyer);
    expect(home.builtImprovements[engine.PlanetImprovementType.Factory]).toBe(0);
    expect(home.planetaryFleet.starships.filter((s) => s.type === engine.StarShipType.SpacePlatform)).toHaveLength(1);
    expect(home.buildQueue).toHaveLength(1);
    const item = home.buildQueue[0]!;
    expect(item.starshipData?.type).toBe(engine.StarShipType.Battleship);
    const perTurn = engine.Planet.getPlanetWorkerResourceGeneration(home, human).amountPerTurn.production;
    expect(perTurn).toBeGreaterThan(0);
    expect(item.productionCostComplete).toBeCloseTo(item.baseProductionCost - 0.5 * perTurn);
    expect(item.resourcesSpent).toBe(true);
    // The Space Platform takes the next ship id first, then the queued Battleship.
    expect(item.starshipData?.assignedShipId).toBe(`${home.id}_${nextShipId + 1}`);
    expect(home.nextShipId).toBe(nextShipId + 2);
  });

  it("sets built improvement counts", () => {
    const modelData = startingModel();
    const home = modelData.planets.find((p) => p.id === modelData.players[0]!.homePlanetId)!;

    setBuildState(modelData, { planets: [{ planetId: home.id, farms: 3, mines: 2, colonies: 1 }] });

    expect(home.builtImprovements[engine.PlanetImprovementType.Farm]).toBe(3);
    expect(home.builtImprovements[engine.PlanetImprovementType.Mine]).toBe(2);
    expect(home.builtImprovements[engine.PlanetImprovementType.Colony]).toBe(1);
  });

  it("throws for remainingCycles on a queue item after the first", () => {
    const modelData = startingModel();
    const home = modelData.planets.find((p) => p.id === modelData.players[0]!.homePlanetId)!;
    expect(() =>
      setBuildState(modelData, {
        planets: [
          {
            planetId: home.id,
            buildQueue: [
              { starshipType: engine.StarShipType.Scout },
              { starshipType: engine.StarShipType.Scout, remainingCycles: 1 },
            ],
          },
        ],
      }),
    ).toThrow("remainingCycles is only valid on the first buildQueue item");
  });

  it("throws for a planet the human does not own", () => {
    const modelData = startingModel();
    const human = modelData.players[0]!;
    const other = modelData.planets.find((p) => !human.ownedPlanetIds.includes(p.id))!;
    expect(() => setBuildState(modelData, { planets: [{ planetId: other.id, buildLastStarship: true }] })).toThrow(
      `planet ${other.id} is not owned`,
    );
  });
});
