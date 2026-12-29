/**
 * Test-only "build next ship" (buildLastStarship) setup used by POST /api/test/set-build-state.
 *
 * Mutates a stored game's ModelData directly (no events, no event-checksum update), so it must
 * only ever be reachable from routes registered under NODE_ENV=test.
 */

import * as engine from "astriarch-engine";

export interface BuildStateResources {
  energy?: number;
  ore?: number;
  iridium?: number;
  food?: number;
}

export interface BuildStateQueueItem {
  /** StarShipType (numeric enum) of the ship to queue. */
  starshipType: number;
  /**
   * Leaves only this many cycles of the planet's current production to finish the item (only
   * valid for the first item, since production only advances the first; setBuildState throws
   * otherwise. Production accrues continuously, so 0.5 means "built about half a cycle from
   * now"). Omitted: no progress. Throws if the planet has no production.
   */
  remainingCycles?: number;
}

export interface BuildStatePlanet {
  planetId: number;
  buildLastStarship?: boolean;
  /** StarShipType (numeric enum) or null. */
  starshipTypeLastBuilt?: number | null;
  /** Number of Space Platforms to add to the planet's fleet (prerequisite for Cruisers and Battleships). */
  addSpacePlatforms?: number;
  /** Number of Factories the planet has (prerequisite for Destroyers and Space Platforms). */
  factories?: number;
  /** Built Farms, Mines and Colonies (for screens that show a planet's improvements). */
  farms?: number;
  mines?: number;
  colonies?: number;
  /** Replaces the planet's build queue (no refunds). Resources are treated as already spent. */
  buildQueue?: BuildStateQueueItem[];
}

export interface BuildStateOptions {
  /**
   * Sets the human's stored resources: the given amounts go on the home planet and the same
   * resource is zeroed on every other owned planet, so these are the player's totals.
   */
  resources?: BuildStateResources;
  planets?: BuildStatePlanet[];
}

export interface BuildStateResult {
  playerId: string;
  homePlanetId: number;
  ownedPlanetIds: number[];
  currentCycle: number;
}

const RESOURCE_KEYS = ["energy", "ore", "iridium", "food"] as const;

/**
 * Makes the planet produce at its full rate so `remainingCycles` is predictable: normal
 * happiness, no protest, and at least one Builder (a starting home planet has none).
 */
function ensureProduction(planet: engine.PlanetData): void {
  planet.planetHappiness = engine.PlanetHappinessType.Normal;
  for (const citizen of planet.population) {
    citizen.protestLevel = 0;
  }
  const hasBuilder = planet.population.some((c) => c.workerType === engine.CitizenWorkerType.Builder);
  const first = planet.population[0];
  if (!hasBuilder && first) {
    first.workerType = engine.CitizenWorkerType.Builder;
  }
}

export function setBuildState(modelData: engine.ModelData, options: BuildStateOptions = {}): BuildStateResult {
  const human = modelData.players.find((p) => p.type === engine.PlayerType.Human);
  if (!human) {
    throw new Error("setBuildState: no human player in game");
  }
  const ownedPlanets = modelData.planets.filter((p) => human.ownedPlanetIds.includes(p.id));
  const home = ownedPlanets.find((p) => p.id === human.homePlanetId);
  if (!home) {
    throw new Error(`setBuildState: home planet ${human.homePlanetId} is not owned by player ${human.id}`);
  }

  if (options.resources) {
    for (const key of RESOURCE_KEYS) {
      const amount = options.resources[key];
      if (amount === undefined) continue;
      for (const planet of ownedPlanets) {
        planet.resources[key] = planet.id === home.id ? amount : 0;
      }
    }
  }

  for (const spec of options.planets ?? []) {
    const planet = ownedPlanets.find((p) => p.id === spec.planetId);
    if (!planet) {
      throw new Error(`setBuildState: planet ${spec.planetId} is not owned by the human player`);
    }
    if (spec.buildLastStarship !== undefined) {
      planet.buildLastStarship = spec.buildLastStarship;
    }
    if (spec.starshipTypeLastBuilt !== undefined) {
      planet.starshipTypeLastBuilt = spec.starshipTypeLastBuilt as engine.StarShipType | null;
      planet.starshipCustomShipLastBuilt = false;
    }
    if (spec.factories !== undefined) {
      planet.builtImprovements[engine.PlanetImprovementType.Factory] = spec.factories;
    }
    if (spec.farms !== undefined) {
      planet.builtImprovements[engine.PlanetImprovementType.Farm] = spec.farms;
    }
    if (spec.mines !== undefined) {
      planet.builtImprovements[engine.PlanetImprovementType.Mine] = spec.mines;
    }
    if (spec.colonies !== undefined) {
      planet.builtImprovements[engine.PlanetImprovementType.Colony] = spec.colonies;
    }
    for (let i = 0; i < (spec.addSpacePlatforms ?? 0); i++) {
      planet.planetaryFleet.starships.push(
        engine.Fleet.generateStarship(engine.StarShipType.SpacePlatform, undefined, planet),
      );
    }
    if (spec.addSpacePlatforms) {
      engine.Fleet.recalculateFleetCompositionHash(planet.planetaryFleet);
    }
    if (spec.buildQueue !== undefined) {
      if (spec.buildQueue.slice(1).some((q) => q.remainingCycles !== undefined)) {
        throw new Error("setBuildState: remainingCycles is only valid on the first buildQueue item");
      }
      if (spec.buildQueue.some((q) => q.remainingCycles !== undefined)) {
        ensureProduction(planet);
      }
      const perTurnProduction = engine.Planet.getPlanetWorkerResourceGeneration(planet, human).amountPerTurn.production;
      planet.resources.production = 0;
      planet.buildQueue = spec.buildQueue.map((q) => {
        const item = engine.PlanetProductionItem.constructStarShipInProduction(q.starshipType as engine.StarShipType);
        item.resourcesSpent = true;
        if (q.remainingCycles !== undefined) {
          if (perTurnProduction <= 0) {
            throw new Error(`setBuildState: planet ${planet.id} has no production, so remainingCycles cannot be met`);
          }
          const remaining = Math.min(item.baseProductionCost, q.remainingCycles * perTurnProduction);
          item.productionCostComplete = item.baseProductionCost - remaining;
          item.turnsToComplete = Math.max(1, Math.ceil(q.remainingCycles));
        }
        // Same planet-scoped id scheme as CommandProcessor, so client and server agree on the ship id.
        item.starshipData!.assignedShipId = `${planet.id}_${planet.nextShipId++}`;
        return item;
      });
    }
  }

  return {
    playerId: human.id,
    homePlanetId: home.id,
    ownedPlanetIds: [...human.ownedPlanetIds],
    currentCycle: modelData.currentCycle,
  };
}
