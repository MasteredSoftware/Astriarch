/**
 * Headless ore-economy simulation: one player owns every planet in their quadrant, and each planet
 * mines while Build Last Ship keeps queueing ships. Used to measure how far ore holds production
 * back before (and after) changing the ore rates in Planet.getPlanetWorkerResourceGeneration.
 *
 * It runs the engine's client clock (GameController.advanceClientGameClock) and the engine's own
 * Build Last Ship eligibility check; only the player's choices are modelled here:
 *  - re-queueing follows BuildNextShipAutoQueue in the frontend: whenever any build finishes and at
 *    the start of each cycle, every idle planet that can afford its ship queues one (no network delay)
 *  - each cycle just enough citizens farm to feed the empire, and the rest of each planet is split
 *    between mining and building by `minerShare` (with at least one builder); see WorkerPlan
 *
 * Not modelled: combat, repairs, trading, research, new improvements, and ships other than the last
 * ship. All but trading would use more ore (or energy), so real games are tighter than this.
 */
import { ClientGameModel } from '../engine/clientGameModel';
import { GameController } from '../engine/gameController';
import { ClientNotificationType } from '../engine/GameCommands';
import { GameModel, playerColors } from '../engine/gameModel';
import { Planet } from '../engine/planet';
import { PlanetProductionItem } from '../engine/planetProductionItem';
import { Player } from '../engine/player';
import { ClientModelData } from '../model/clientModel';
import { StarShipType } from '../model/fleet';
import { GalaxySizeOption, GameSpeed, PlanetsPerSystemOption } from '../model/model';
import { CitizenWorkerType, PlanetData, PlanetImprovementType, PlanetType } from '../model/planet';
import { PlayerType } from '../model/player';
import { Utils } from '../utils/utils';

/** Ore per miner per cycle, before mines. Planet types left out keep the engine's rate. */
export type OreRates = Partial<Record<PlanetType, number>>;

/** How built up the quadrant is when the simulation starts. */
export type DevelopmentStage = 'captured' | 'midgame' | 'developed';

/**
 * even: every planet splits its non-farmers by minerShare, and the best farmland feeds the empire.
 * rocksMine: only asteroids and dead planets mine, and nobody farms there. Class 1 planets have up to
 * two farmers, home farms the rest of the food, and everyone else on those planets builds.
 */
export type WorkerPlan = 'even' | 'rocksMine';

export interface OreSimulationOptions {
  seed: number;
  stage: DevelopmentStage;
  /** Share of each planet's non-farming citizens that mine; the rest build. */
  minerShare: number;
  /** Who mines and farms where; 'even' unless set. See WorkerPlan. */
  workerPlan?: WorkerPlan;
  cycles?: number;
  msPerTick?: number;
  planetsPerSystem?: PlanetsPerSystemOption;
  /** Hold exactly these planets besides home (at most three), instead of the generated quadrant */
  planetTypes?: PlanetType[];
  /** With 'rocksMine': class 1 planets mine by minerShare too, and home farms all the food */
  class1Mines?: boolean;
  /** What the home planet keeps building; every other planet builds defenders. */
  homeShip?: StarShipType;
  oreRates?: OreRates;
  /** Keep ore topped up, to measure what the same empire builds when ore is no constraint. */
  unlimitedOre?: boolean;
}

export interface OreSimulationResult {
  planetCount: number;
  /** Ships built, by type */
  built: Partial<Record<StarShipType, number>>;
  /** Defenders built on planets other than the home planet */
  frontierDefenders: number;
  minedOre: number;
  minedIridium: number;
  spentOre: number;
  /** Planet-cycles spent with an empty queue, by what the planet was waiting for */
  idle: { ore: number; energy: number; iridium: number; retry: number };
  /** The part of idle.ore in the first EARLY_CYCLES cycles */
  earlyIdleOre: number;
  /** Total planet-cycles simulated */
  planetCycles: number;
  endResources: { energy: number; ore: number; iridium: number };
  /** Average share of non-farming citizens that were mining */
  miningShare: number;
}

type Improvements = Partial<Record<PlanetImprovementType, number>>;
interface PlanetSetup {
  population: number;
  improvements: Improvements;
}

const { Farm, Mine, Factory, Colony } = PlanetImprovementType;

/** Assumed state of each planet type at each stage. PlanetClass2 is the home planet. */
export const STAGES: Record<DevelopmentStage, Record<PlanetType, PlanetSetup>> = {
  // Neutral planets have one citizen and no improvements when captured; home is a quick-start home, grown a bit
  captured: {
    [PlanetType.PlanetClass2]: { population: 6, improvements: { [Farm]: 3, [Factory]: 1, [Colony]: 1 } },
    [PlanetType.PlanetClass1]: { population: 1, improvements: {} },
    [PlanetType.DeadPlanet]: { population: 1, improvements: {} },
    [PlanetType.AsteroidBelt]: { population: 1, improvements: {} },
  },
  midgame: {
    [PlanetType.PlanetClass2]: { population: 8, improvements: { [Farm]: 3, [Factory]: 1, [Colony]: 1 } },
    [PlanetType.PlanetClass1]: { population: 3, improvements: { [Farm]: 1 } },
    [PlanetType.DeadPlanet]: { population: 3, improvements: { [Mine]: 1, [Factory]: 1 } },
    [PlanetType.AsteroidBelt]: { population: 2, improvements: { [Mine]: 1 } },
  },
  developed: {
    [PlanetType.PlanetClass2]: { population: 11, improvements: { [Farm]: 4, [Factory]: 2, [Colony]: 2, [Mine]: 1 } },
    [PlanetType.PlanetClass1]: { population: 6, improvements: { [Farm]: 3, [Factory]: 1, [Mine]: 1 } },
    [PlanetType.DeadPlanet]: { population: 5, improvements: { [Mine]: 2, [Factory]: 1 } },
    [PlanetType.AsteroidBelt]: { population: 3, improvements: { [Mine]: 2, [Factory]: 1 } },
  },
};

const STARTING_STOCK = { energy: 10, ore: 5, iridium: 5 };
const UNLIMITED_ORE = 1e6;
/** Length of the opening phase reported separately, right after the planets were captured */
export const EARLY_CYCLES = 10;
const PLAYER_ID = 'me';

/** Runs fn with the engine's ore rates replaced. Mines and research scale the rate as usual. */
export function withOreRates<T>(oreRates: OreRates, fn: () => T): T {
  const original = Planet.getPlanetWorkerResourceGeneration;
  Planet.getPlanetWorkerResourceGeneration = (p, owner) => {
    const generation = original.call(Planet, p, owner);
    const rate = oreRates[p.type];
    if (rate !== undefined) {
      const factor = rate / generation.baseAmountPerWorkerPerTurn.ore;
      for (const amounts of Object.values(generation)) {
        amounts.ore *= factor;
      }
    }
    return generation;
  };
  try {
    return fn();
  } finally {
    Planet.getPlanetWorkerResourceGeneration = original;
  }
}

/** The engine's current ore rate for a planet type */
export function engineOreRate(type: PlanetType): number {
  const planet = { type, population: [], builtImprovements: { [Farm]: 0, [Mine]: 0, [Factory]: 0, [Colony]: 0 } };
  return Planet.getPlanetWorkerResourceGeneration(planet as unknown as PlanetData).baseAmountPerWorkerPerTurn.ore;
}

function setupQuadrant(options: OreSimulationOptions) {
  const { stage, planetsPerSystem = PlanetsPerSystemOption.SIX, homeShip = StarShipType.SystemDefense } = options;
  const players = [
    Player.constructPlayer(PLAYER_ID, PlayerType.Human, 'Me', playerColors[0]),
    Player.constructPlayer('other', PlayerType.Human, 'Other', playerColors[1]),
  ];
  const { modelData, grid } = GameModel.constructData(players, {
    systemsToGenerate: 4,
    planetsPerSystem,
    galaxySize: GalaxySizeOption.MEDIUM,
    distributePlanetsEvenly: true,
    quickStart: false,
    gameSpeed: GameSpeed.NORMAL,
    version: '2.0',
  });
  const [player] = players;

  // Planets are generated one quadrant at a time, starting with the first player's
  let quadrant = modelData.planets.slice(0, planetsPerSystem);
  if (options.planetTypes) {
    const sites = quadrant.filter((p) => p.id !== player.homePlanetId);
    if (options.planetTypes.length > sites.length) throw new Error('More planetTypes than planets in the quadrant');
    const replacements = options.planetTypes.map((type, i) => {
      const hex = grid.hexes.find((h) => h.data.id === sites[i].name)!;
      const planet = Planet.constructPlanet(type, sites[i].name, hex);
      modelData.planets[modelData.planets.indexOf(sites[i])] = planet;
      return planet;
    });
    quadrant = [...quadrant.filter((p) => p.id === player.homePlanetId), ...replacements];
  }
  for (const planet of quadrant) {
    const isHome = planet.id === player.homePlanetId;
    if (!isHome) {
      GameModel.changePlanetOwner(undefined, player, planet, 0);
    }
    const { population, improvements } = STAGES[stage][planet.type];
    planet.population = Array.from({ length: population }, () => Planet.constructCitizen(planet.type, player.id));
    Object.assign(planet.builtImprovements, improvements);
    planet.planetaryFleet.starships = [];
    planet.buildLastStarship = true;
    planet.starshipTypeLastBuilt = isHome ? homeShip : StarShipType.SystemDefense;
    Object.assign(planet.resources, { energy: 0, ore: 0, iridium: 0, research: 0, production: 0, food: population });
    if (isHome) {
      Object.assign(planet.resources, STARTING_STOCK);
    }
  }
  return { clientModel: ClientGameModel.constructClientGameModel(modelData, player.id), grid, player };
}

const CLASS1_FARMERS = 2;

/** Assigns every citizen and returns the share of non-farmers that mine */
function assignWorkers(clientModel: ClientModelData, options: OreSimulationOptions): number {
  const { minerShare, workerPlan: plan = 'even', class1Mines = false } = options;
  const { mainPlayer } = clientModel;
  const planets = Object.values(clientModel.mainPlayerOwnedPlanets);
  const foodPerCycle = (p: PlanetData) => Planet.getPlanetWorkerResourceGeneration(p, mainPlayer).amountPerTurn.food;

  for (const planet of planets) {
    planet.population.forEach((c) => (c.workerType = CitizenWorkerType.Builder));
  }

  // Farm on whichever planet gains the most food per extra farmer until the empire is fed
  const foodNeeded = Player.getTotalPopulation(mainPlayer, clientModel.mainPlayerOwnedPlanets);
  let food = 0;
  let farmland = planets;
  if (plan === 'rocksMine') {
    farmland = planets.filter((p) => p.id === mainPlayer.homePlanetId);
    for (const planet of planets.filter((p) => p.type === PlanetType.PlanetClass1 && !class1Mines)) {
      planet.population.slice(0, CLASS1_FARMERS).forEach((c) => (c.workerType = CitizenWorkerType.Farmer));
      food += foodPerCycle(planet);
    }
  }
  while (food < foodNeeded) {
    let best: { planet: PlanetData; gain: number } | undefined;
    for (const planet of farmland) {
      const citizen = planet.population.find((c) => c.workerType !== CitizenWorkerType.Farmer);
      if (!citizen) continue;
      const before = foodPerCycle(planet);
      citizen.workerType = CitizenWorkerType.Farmer;
      const gain = foodPerCycle(planet) - before;
      citizen.workerType = CitizenWorkerType.Builder;
      if (!best || gain > best.gain) best = { planet, gain };
    }
    if (!best) break;
    best.planet.population.find((c) => c.workerType !== CitizenWorkerType.Farmer)!.workerType =
      CitizenWorkerType.Farmer;
    food += best.gain;
  }

  let mining = 0;
  let nonFarmers = 0;
  for (const planet of planets) {
    const others = planet.population.filter((c) => c.workerType !== CitizenWorkerType.Farmer);
    const canMine =
      plan === 'even' ||
      planet.type === PlanetType.AsteroidBelt ||
      planet.type === PlanetType.DeadPlanet ||
      (class1Mines && planet.type === PlanetType.PlanetClass1);
    const miners = canMine ? Math.min(Math.round(others.length * minerShare), Math.max(0, others.length - 1)) : 0;
    others.slice(0, miners).forEach((c) => (c.workerType = CitizenWorkerType.Miner));
    mining += miners;
    nonFarmers += others.length;
  }
  return nonFarmers ? mining / nonFarmers : 0;
}

export function simulateOreEconomy(options: OreSimulationOptions): OreSimulationResult {
  return Utils.withRandomSeed(options.seed, () => withOreRates(options.oreRates ?? {}, () => run(options)));
}

function run(options: OreSimulationOptions): OreSimulationResult {
  const { cycles = 30, msPerTick = 1000, unlimitedOre = false } = options;
  const { clientModel, grid, player } = setupQuadrant(options);
  const planets = Object.values(clientModel.mainPlayerOwnedPlanets);
  const totals = () => Player.getTotalResourceAmount(player, clientModel.mainPlayerOwnedPlanets);

  const result: OreSimulationResult = {
    planetCount: planets.length,
    built: {},
    frontierDefenders: 0,
    minedOre: 0,
    minedIridium: 0,
    spentOre: 0,
    idle: { ore: 0, energy: 0, iridium: 0, retry: 0 },
    earlyIdleOre: 0,
    planetCycles: planets.length * cycles,
    endResources: { energy: 0, ore: 0, iridium: 0 },
    miningShare: 0,
  };

  const queueLastShips = () => {
    // Like the client: queue one ship, then look again at what is still affordable
    for (;;) {
      const [next] = Player.getEligibleBuildLastShipPlanetList(clientModel);
      if (!next) return;
      const planet = clientModel.mainPlayerOwnedPlanets[next.planetId];
      const { productionItem } = next;
      if (
        !Player.enqueueProductionItemAndSpendResourcesIfPossible(clientModel, grid, planet, productionItem, player.id)
      ) {
        throw new Error(`Eligible ship could not be queued on planet ${planet.id}`);
      }
      result.spentOre += productionItem.oreCost;
    }
  };

  const recordIdlePlanets = (elapsed: number, cycle: number) => {
    // Hand out what is left planet by planet, so stock for one ship does not count for several planets
    let { energy, ore, iridium } = totals();
    for (const planet of planets) {
      if (planet.buildQueue.length > 0) continue;
      const item = PlanetProductionItem.constructStarShipInProduction(planet.starshipTypeLastBuilt!);
      if (ore < item.oreCost) {
        result.idle.ore += elapsed;
        if (cycle < EARLY_CYCLES) result.earlyIdleOre += elapsed;
      } else if (energy - item.energyCost <= player.lastTurnFoodNeededToBeShipped) {
        result.idle.energy += elapsed;
      } else if (iridium < item.iridiumCost) {
        result.idle.iridium += elapsed;
      } else {
        result.idle.retry += elapsed; // affordable again, waiting for the client's next check
        energy -= item.energyCost;
        ore -= item.oreCost;
        iridium -= item.iridiumCost;
      }
    }
  };

  const msPerCycle = GameController.GAME_SPEED_MS_PER_CYCLE[clientModel.gameOptions.gameSpeed];
  const ticksPerCycle = Math.round(msPerCycle / msPerTick);
  const startTime = clientModel.lastSnapshotTime;
  if (unlimitedOre) planets[0].resources.ore = UNLIMITED_ORE;

  for (let tick = 0; tick < cycles * ticksPerCycle; tick++) {
    if (tick % ticksPerCycle === 0) {
      result.miningShare += assignWorkers(clientModel, options) / cycles;
      queueLastShips();
    }
    recordIdlePlanets(1 / ticksPerCycle, tick / ticksPerCycle);

    const before = totals();
    const now = startTime + ((tick + 1) * msPerCycle) / ticksPerCycle;
    const { notifications } = GameController.advanceClientGameClock(clientModel, grid, now);
    const after = totals();
    result.minedOre += after.ore - before.ore;
    result.minedIridium += after.iridium - before.iridium;

    let shipFinished = false;
    for (const n of notifications) {
      if (n.type !== ClientNotificationType.SHIP_BUILT) continue;
      const { planetId, shipType } = n.data as { planetId: number; shipType: StarShipType };
      shipFinished = true;
      result.built[shipType] = (result.built[shipType] ?? 0) + 1;
      if (planetId !== player.homePlanetId) result.frontierDefenders++;
    }
    // Finishing any build makes the client look at every planet still waiting for resources
    if (shipFinished) queueLastShips();
  }

  const { energy, ore, iridium } = totals();
  result.endResources = { energy, ore, iridium };
  return result;
}
