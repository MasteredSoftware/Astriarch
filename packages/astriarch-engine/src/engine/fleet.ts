import { ClientPlanet } from '../model';
import { PlanetById } from '../model/clientModel';
import { EarnedPointsType } from '../model/earnedPoints';
import { FleetData, LastKnownFleetData, StarshipAdvantageData, StarshipData, StarShipType } from '../model/fleet';
import { PlanetData, PlanetImprovementType } from '../model/planet';
import { PlayerData } from '../model/player';
import { ResearchType } from '../model/research';
import { PointData } from '../shapes/shapes';
import { GameTools } from '../utils/gameTools';
import { simpleHash } from '../utils/simpleHash';
import { calculateFleetCompositionHash } from '../utils/stateChecksum';
import { Grid } from './grid';
import { Planet } from './planet';
import { Player } from './player';
import { Research } from './research';

export type StarshipsByType = Record<StarShipType, StarshipData[]>;

export interface StarshipTypeCounts {
  defenders: number;
  scouts: number;
  destroyers: number;
  cruisers: number;
  battleships: number;
  spaceplatforms: number;
}

export class Fleet {
  private static NEXT_FLEET_ID = 1;
  private static NEXT_STARSHIP_ID = 1;
  /** Multiplier used to encode a waypoint fleet id from a `${planetId}_${seq}` starship id. */
  public static readonly WAYPOINT_FLEET_ID_SEQ_RANGE = 2 ** 21;
  /**
   * How far a supplied SEND_SHIPS fleet id may run ahead of the player's counter. Bounds the jump so a
   * buggy or hostile client cannot push the counter to the end of the safe-integer range.
   */
  public static readonly MAX_FLEET_ID_JUMP = 2 ** 20;

  /**
   * Ensures the player's fleet id counter is past the given player-allocated (positive) fleet id,
   * so neither client nor server will hand that id out again. Ids at or below zero are ignored.
   */
  public static reserveFleetId(player: PlayerData, fleetId: number) {
    if (!(fleetId > 0)) return;
    const current = Number.isFinite(player.nextFleetId) ? player.nextFleetId : 1;
    player.nextFleetId = Math.max(current, fleetId + 1);
  }

  private static getOwnedPlanetList(ownedPlanets: PlanetData[] | PlanetById): PlanetData[] {
    return Array.isArray(ownedPlanets) ? ownedPlanets : Object.values(ownedPlanets);
  }

  /**
   * Returns true if a fleet with this id is in transit for the player or outgoing from one of their planets
   */
  public static isFleetIdInUse(player: PlayerData, ownedPlanets: PlanetData[] | PlanetById, fleetId: number): boolean {
    if (player.fleetsInTransit.some((f) => f.id === fleetId)) return true;
    return this.getOwnedPlanetList(ownedPlanets).some((p) => p.outgoingFleets.some((f) => f.id === fleetId));
  }

  /**
   * Returns the smallest player-allocated fleet id >= player.nextFleetId that is not already in use.
   * Does not increment the counter: the SEND_SHIPS command reserves the id when processed.
   */
  public static allocateFleetId(player: PlayerData, ownedPlanets: PlanetData[] | PlanetById): number {
    const used = new Set<number>(player.fleetsInTransit.map((f) => f.id));
    for (const p of this.getOwnedPlanetList(ownedPlanets)) {
      for (const f of p.outgoingFleets) {
        used.add(f.id);
      }
    }
    let id = Number.isFinite(player.nextFleetId) && player.nextFleetId > 0 ? player.nextFleetId : 1;
    while (used.has(id)) {
      id++;
    }
    return id;
  }

  /**
   * Derives a deterministic negative fleet id for a fleet created at a waypoint from its single starship.
   * Well-formed starship ids (`${planetId}_${seq}`) encode to -(planetId * 2^21 + seq), magnitude >= 2^21.
   * Only ship ids that are not of that form or are out of range (for example `fallback_N` from
   * generateStarship with no planet, which the waypoint build never produces) fall back to a hash in
   * magnitudes [1, 2^21), below the encoded range.
   * Legacy queue items without an assignedShipId get a well-formed id when built, so they use the encoded
   * range; but their seq is taken at build time and can race QUEUE_PRODUCTION_ITEM's nextShipId++, so their
   * waypoint ids are only as order-independent as that build.
   */
  public static waypointFleetIdForStarship(planetId: number, starshipId: string): number {
    const range = Fleet.WAYPOINT_FLEET_ID_SEQ_RANGE;
    const match = /^(\d+)_(\d+)$/.exec(starshipId);
    if (match) {
      const shipPlanetId = Number(match[1]);
      const seq = Number(match[2]);
      const encoded = shipPlanetId * range + seq;
      if (shipPlanetId >= 1 && seq < range && Number.isSafeInteger(encoded)) {
        return -encoded;
      }
    }
    const hash = parseInt(simpleHash('WAYPOINT:' + planetId + ':' + starshipId), 16);
    return -(1 + (hash % (range - 1)));
  }

  /**
   * Creates a fleet. If fleetId is supplied it is used as-is (and reserved on the player's counter);
   * otherwise the id comes from the player's counter, or the static counter when no player is given.
   */
  public static generateFleet(
    starships: StarshipData[],
    locationHexMidPoint: PointData | null,
    player?: PlayerData,
    fleetId?: number,
  ): FleetData {
    const shipIds = starships.map((s) => s.id);
    const hash = calculateFleetCompositionHash(shipIds);
    let id: number;
    if (fleetId !== undefined) {
      id = fleetId;
      if (player) {
        this.reserveFleetId(player, fleetId);
      }
    } else {
      id = player ? player.nextFleetId++ : Fleet.NEXT_FLEET_ID++;
    }
    return {
      id,
      starships,
      locationHexMidPoint,
      travelingFromHexMidPoint: null,
      destinationHexMidPoint: null,
      parsecsToDestination: null,
      totalTravelDistance: null,
      compositionHash: hash,
    };
  }

  public static generateFleetWithShipCount(
    defenders: number,
    scouts: number,
    destroyers: number,
    cruisers: number,
    battleships: number,
    spaceplatforms: number,
    locationHexMidPoint: PointData | null,
    planet?: PlanetData,
    player?: PlayerData,
  ): FleetData {
    const starships = [
      ...Fleet.generateStarships(StarShipType.SystemDefense, defenders, planet),
      ...Fleet.generateStarships(StarShipType.Scout, scouts, planet),
      ...Fleet.generateStarships(StarShipType.Destroyer, destroyers, planet),
      ...Fleet.generateStarships(StarShipType.Cruiser, cruisers, planet),
      ...Fleet.generateStarships(StarShipType.Battleship, battleships, planet),
      ...Fleet.generateStarships(StarShipType.SpacePlatform, spaceplatforms, planet),
    ];

    return this.generateFleet(starships, locationHexMidPoint, player);
  }

  public static generateInitialFleet(
    defenders: number,
    locationHexMidPoint: PointData,
    planet?: PlanetData,
  ): FleetData {
    return Fleet.generateFleetWithShipCount(defenders, 0, 0, 0, 0, 0, locationHexMidPoint, planet);
  }

  public static generateStarships(type: StarShipType, count: number, planet?: PlanetData): StarshipData[] {
    const ships = [];
    for (let i = 0; i < count; i++) {
      ships.push(Fleet.generateStarship(type, undefined, planet));
    }
    return ships;
  }

  public static getStarshipTypeBaseStrength(type: StarShipType) {
    let baseStarShipStrength = 0;

    switch (type) {
      case StarShipType.SystemDefense:
        baseStarShipStrength = 2;
        break;
      case StarShipType.Scout:
        baseStarShipStrength = 4;
        break;
      case StarShipType.Destroyer:
        baseStarShipStrength = 8;
        break;
      case StarShipType.Cruiser:
        baseStarShipStrength = 16;
        break;
      case StarShipType.Battleship:
        baseStarShipStrength = 32;
        break;
      case StarShipType.SpacePlatform:
        baseStarShipStrength = 64;
        break;
    }
    return baseStarShipStrength;
  }

  public static generateStarship(
    type: StarShipType,
    customShipData?: StarshipAdvantageData,
    planet?: PlanetData,
    preAssignedId?: string,
  ): StarshipData {
    //ship strength is based on ship cost
    //  right now it is double the value of the next lower ship class
    //maybe later: + 50% (rounded up) of the next lower ship cost
    //each system defender is worth 2
    //each scout is worth 4 points
    //each destroyer is worth 8
    //each cruiser is worth 16
    //each battleship is worth 32

    //here are the advantages (-> means has an advantage over):
    //space platforms -> all
    //battleships -> cruisers -> destroyers -> scouts -> defenders (-> battleships)

    // Generate planet-scoped ship ID: ${planetId}_${counter}
    // This ensures deterministic IDs regardless of production timing between client/server
    const id = preAssignedId
      ? preAssignedId
      : planet
        ? `${planet.id}_${planet.nextShipId++}`
        : `fallback_${Fleet.NEXT_STARSHIP_ID++}`;

    return {
      id,
      type,
      customShipData,
      health: this.getStarshipTypeBaseStrength(type), //starships will heal between turns if the planet has the necessary building and the player has the requisite resources
      experienceAmount: 0, //each time a starship damages an opponent the experience amount increases by the damage amount
    };
  }

  public static getStarshipStandardAdvantageByType(type: StarShipType): StarshipAdvantageData | undefined {
    let advantageAgainst = null;
    let disadvantageAgainst = null;

    switch (type) {
      case StarShipType.SystemDefense:
        advantageAgainst = StarShipType.Battleship;
        disadvantageAgainst = StarShipType.Scout;
        break;
      case StarShipType.Scout:
        advantageAgainst = StarShipType.SystemDefense;
        disadvantageAgainst = StarShipType.Destroyer;
        break;
      case StarShipType.Destroyer:
        advantageAgainst = StarShipType.Scout;
        disadvantageAgainst = StarShipType.Cruiser;
        break;
      case StarShipType.Cruiser:
        advantageAgainst = StarShipType.Destroyer;
        disadvantageAgainst = StarShipType.Battleship;
        break;
      case StarShipType.Battleship:
        advantageAgainst = StarShipType.Cruiser;
        disadvantageAgainst = StarShipType.SystemDefense;
        break;
      case StarShipType.SpacePlatform:
        return undefined;
        break;
    }
    if (advantageAgainst === null || disadvantageAgainst === null) {
      return undefined;
    }
    return {
      advantageAgainst,
      disadvantageAgainst,
    };
  }

  public static starshipTypeIsMobile(type: StarShipType): boolean {
    return ![StarShipType.SystemDefense, StarShipType.SpacePlatform].includes(type);
  }

  /**
   * Calculates the strength of the fleet
   */
  public static determineFleetStrength(fleet: FleetData, mobileOnly?: boolean) {
    let starships = fleet.starships;
    if (mobileOnly) {
      starships = starships.filter((s) => this.starshipTypeIsMobile(s.type));
    }

    const strength = starships.reduce((accum, curr) => accum + curr.health, 0);

    return strength;
  }

  public static getStarshipsByType(fleet: FleetData): StarshipsByType {
    const starshipsByType = Object.values(StarShipType).reduce((accum, curr) => {
      accum[curr as StarShipType] = [];
      return accum;
    }, {} as StarshipsByType);
    return fleet.starships.reduce((accum, curr) => {
      accum[curr.type].push(curr);
      return accum;
    }, starshipsByType);
  }

  public static countStarshipsByType(fleet: FleetData): StarshipTypeCounts {
    const ships = Fleet.getStarshipsByType(fleet);
    return {
      defenders: ships[StarShipType.SystemDefense].length,
      scouts: ships[StarShipType.Scout].length,
      destroyers: ships[StarShipType.Destroyer].length,
      cruisers: ships[StarShipType.Cruiser].length,
      battleships: ships[StarShipType.Battleship].length,
      spaceplatforms: ships[StarShipType.SpacePlatform].length,
    };
  }

  public static countMobileStarships(fleet: FleetData): number {
    const counts = this.countStarshipsByType(fleet);
    return counts.scouts + counts.destroyers + counts.cruisers + counts.battleships;
  }

  /**
   * Creates a new fleet with the number of ships specified, removing the ships from the fleet passed in
   */
  public static splitFleet(
    fleet: FleetData,
    scouts: number,
    destoyers: number,
    cruisers: number,
    battleships: number,
    player?: PlayerData,
  ): FleetData {
    const newFleet = this.generateFleet([], fleet.locationHexMidPoint, player);
    const starshipsByType = this.getStarshipsByType(fleet);

    for (let i = 0; i < Math.min(scouts, starshipsByType[StarShipType.Scout].length); i++) {
      newFleet.starships.push(starshipsByType[StarShipType.Scout].shift()!);
    }
    for (let i = 0; i < Math.min(destoyers, starshipsByType[StarShipType.Destroyer].length); i++) {
      newFleet.starships.push(starshipsByType[StarShipType.Destroyer].shift()!);
    }
    for (let i = 0; i < Math.min(cruisers, starshipsByType[StarShipType.Cruiser].length); i++) {
      newFleet.starships.push(starshipsByType[StarShipType.Cruiser].shift()!);
    }
    for (let i = 0; i < Math.min(battleships, starshipsByType[StarShipType.Battleship].length); i++) {
      newFleet.starships.push(starshipsByType[StarShipType.Battleship].shift()!);
    }

    fleet.starships = [
      ...starshipsByType[StarShipType.SystemDefense],
      ...starshipsByType[StarShipType.Scout],
      ...starshipsByType[StarShipType.Destroyer],
      ...starshipsByType[StarShipType.Cruiser],
      ...starshipsByType[StarShipType.Battleship],
      ...starshipsByType[StarShipType.SpacePlatform],
    ];

    // Recalculate hashes for both fleets after the split
    const newFleetShipIds = newFleet.starships.map((s) => s.id);
    const sourceFleetShipIds = fleet.starships.map((s) => s.id);
    newFleet.compositionHash = calculateFleetCompositionHash(newFleetShipIds);
    fleet.compositionHash = calculateFleetCompositionHash(sourceFleetShipIds);

    return newFleet;
  }

  /**
   * Creates a new fleet by removing specific ships by ID from the source fleet
   * Used when players select specific ships to send
   */
  public static splitFleetByShipIds(
    fleet: FleetData,
    shipIds: {
      scouts: string[];
      destroyers: string[];
      cruisers: string[];
      battleships: string[];
    },
    player?: PlayerData,
    fleetId?: number,
  ): FleetData {
    const newFleet = this.generateFleet([], fleet.locationHexMidPoint, player, fleetId);

    const moveShipsToFleet = (ids: string[], targetType: StarShipType) => {
      for (const shipId of ids) {
        const shipIndex = fleet.starships.findIndex((s) => s.id === shipId && s.type === targetType);
        if (shipIndex !== -1) {
          const ship = fleet.starships.splice(shipIndex, 1)[0];
          newFleet.starships.push(ship);
        } else {
          throw new Error(`Ship with ID ${shipId} and type ${StarShipType[targetType]} not found in fleet.`);
        }
      }
    };

    moveShipsToFleet(shipIds.scouts, StarShipType.Scout);
    moveShipsToFleet(shipIds.destroyers, StarShipType.Destroyer);
    moveShipsToFleet(shipIds.cruisers, StarShipType.Cruiser);
    moveShipsToFleet(shipIds.battleships, StarShipType.Battleship);

    // Recalculate hashes for both fleets after the split
    const newFleetShipIds = newFleet.starships.map((s) => s.id);
    const sourceFleetShipIds = fleet.starships.map((s) => s.id);
    newFleet.compositionHash = calculateFleetCompositionHash(newFleetShipIds);
    fleet.compositionHash = calculateFleetCompositionHash(sourceFleetShipIds);

    return newFleet;
  }

  /**
   * Launches a fleet from a source planet to a destination planet
   * Splits ships from the planetary fleet, sets destination, and adds to outgoing fleets
   */
  public static launchFleetToPlanet(
    sourcePlanet: PlanetData,
    destPlanet: ClientPlanet,
    grid: Grid,
    shipIds: {
      scouts: string[];
      destroyers: string[];
      cruisers: string[];
      battleships: string[];
    },
    player?: PlayerData,
    fleetId?: number,
  ): FleetData {
    // Split the fleet by specific ship IDs
    // Use provided fleet ID if available (from client-generated command); it is reserved on the player's counter
    const newFleet = this.splitFleetByShipIds(sourcePlanet.planetaryFleet, shipIds, player, fleetId);

    // Set the destination for the new fleet
    this.setDestination(newFleet, grid, sourcePlanet.boundingHexMidPoint, destPlanet.boundingHexMidPoint);

    // Add the fleet to the source planet's outgoing fleets
    sourcePlanet.outgoingFleets.push(newFleet);

    return newFleet;
  }

  /**
   * Splits this fleet off in a fleet that contains one weak ship
   */
  public static splitOffSmallestPossibleFleet(fleet: FleetData, player?: PlayerData): FleetData | undefined {
    let newFleet;
    let scoutCount = 0;
    let destroyerCount = 0;
    let cruiserCount = 0;
    let battleshipCount = 0;
    const starshipCounts = this.countStarshipsByType(fleet);

    if (starshipCounts.scouts !== 0) scoutCount = 1;
    else if (starshipCounts.destroyers !== 0) destroyerCount = 1;
    else if (starshipCounts.cruisers !== 0) cruiserCount = 1;
    else if (starshipCounts.battleships !== 0) battleshipCount = 1;

    if (scoutCount !== 0 || destroyerCount !== 0 || cruiserCount !== 0 || battleshipCount !== 0)
      newFleet = this.splitFleet(fleet, scoutCount, destroyerCount, cruiserCount, battleshipCount, player);

    return newFleet;
  }

  /**
   * Sets the destimation hex for a fleet
   */
  public static setDestination(
    fleet: FleetData,
    gameGrid: Grid,
    locationHexMidPoint: PointData,
    destinationHexMidPoint: PointData,
  ) {
    fleet.locationHexMidPoint = locationHexMidPoint;
    fleet.destinationHexMidPoint = destinationHexMidPoint;
    fleet.travelingFromHexMidPoint = locationHexMidPoint;

    fleet.totalTravelDistance = Grid.getHexDistanceForMidPoints(gameGrid, locationHexMidPoint, destinationHexMidPoint);
    fleet.parsecsToDestination = fleet.totalTravelDistance;
  }

  /**
   * Simply remove ships with strength <= 0
   */
  public static reduceFleet = function (fleet: FleetData) {
    //if a starship's health is at 0 it's destroyed
    fleet.starships = fleet.starships.filter((s) => s.health > 0);
  };

  /**
   * Reduce a ship's strength / health
   */
  public static damageStarship(owner: PlayerData | undefined, starship: StarshipData, damageAmount: number): number {
    const damageInflicted = Math.min(starship.health, damageAmount);
    starship.health -= damageInflicted;
    //assign points
    if (owner) {
      Player.increasePoints(owner, EarnedPointsType.DAMAGED_STARSHIP_STRENGTH, damageInflicted);
    }
    return damageInflicted;
  }

  /** Strength repaired per point of planet production per cycle */
  public static REPAIR_STRENGTH_PER_PRODUCTION = 2.0;
  /** Minimum repair capacity (strength per cycle), so planets without builders still slowly repair */
  public static REPAIR_BASE_CAPACITY = 4;
  /** Repair capacity multiplier when the planet has at least one space platform (drydock) */
  public static REPAIR_SPACE_PLATFORM_MULTIPLIER = 2.0;

  /**
   * Repair priority: the most valuable ships (and the planet's defenses) are repaired first
   */
  private static REPAIR_PRIORITY: StarShipType[] = [
    StarShipType.SpacePlatform,
    StarShipType.Battleship,
    StarShipType.Cruiser,
    StarShipType.Destroyer,
    StarShipType.SystemDefense,
    StarShipType.Scout,
  ];

  /**
   * The maximum strength a planet can repair per cycle, based on its production
   * (builders, factories and factory research), boosted by a space platform
   */
  public static getPlanetRepairCapacityPerCycle(planet: PlanetData, owner: PlayerData | undefined): number {
    const productionPerTurn = Planet.getPlanetWorkerResourceGeneration(planet, owner).amountPerTurn.production;
    let capacity = this.REPAIR_BASE_CAPACITY + productionPerTurn * this.REPAIR_STRENGTH_PER_PRODUCTION;
    if (Planet.getSpacePlatformCount(planet, false) > 0) {
      capacity *= this.REPAIR_SPACE_PLATFORM_MULTIPLIER;
    }
    return capacity;
  }

  /**
   * Repairs a planetary fleet, limited by the resources available (maxStrengthToRepair),
   * the planet's repair capacity, and each ship's per-cycle repair cap
   */
  public static repairPlanetaryFleet(
    planet: PlanetData,
    owner: PlayerData | undefined,
    maxStrengthToRepair: number,
    cyclesElapsed: number,
  ) {
    let totalStrengthRepaired = 0;
    let amountRepaired = 0;

    const starshipsByType = this.getStarshipsByType(planet.planetaryFleet);
    const hasFactory = planet.builtImprovements[PlanetImprovementType.Factory] > 0;
    const hasSpacePlatform = starshipsByType[StarShipType.SpacePlatform].length > 0;

    const canRepairType = (type: StarShipType): boolean => {
      switch (type) {
        case StarShipType.Scout:
        case StarShipType.SystemDefense:
          return true;
        case StarShipType.Destroyer:
        case StarShipType.SpacePlatform:
          return hasFactory;
        case StarShipType.Cruiser:
        case StarShipType.Battleship:
          //cruisers and battleships need a factory and a spaceplatform for repairs
          return hasFactory && hasSpacePlatform;
      }
      return false;
    };

    const damagedEligibleStarShips: StarshipData[] = [];
    for (const type of this.REPAIR_PRIORITY) {
      if (canRepairType(type)) {
        for (const s of starshipsByType[type]) {
          if (s.health < this.maxStrength(s)) {
            damagedEligibleStarShips.push(s);
          }
        }
      }
    }
    if (damagedEligibleStarShips.length === 0) {
      return 0;
    }

    // the planet's repair capacity limits how much can be repaired this tick
    maxStrengthToRepair = Math.min(
      maxStrengthToRepair,
      this.getPlanetRepairCapacityPerCycle(planet, owner) * cyclesElapsed,
    );

    for (const s of damagedEligibleStarShips) {
      if (maxStrengthToRepair <= 0) {
        break;
      }
      // ships should only be able to repair at most 50% of their base strength per turn
      const maxToRepairForShip = this.getStarshipTypeBaseStrength(s.type) * 0.5 * cyclesElapsed;
      amountRepaired = this.repairStarShip(s, Math.min(maxToRepairForShip, maxStrengthToRepair));
      totalStrengthRepaired += amountRepaired;
      maxStrengthToRepair -= amountRepaired;
    }

    return totalStrengthRepaired;
  }

  /**
   * Repairs a starship up to max strength to repair
   */
  public static repairStarShip(ship: StarshipData, maxStrengthToRepair: number) {
    const damageAmount = this.maxStrength(ship) - ship.health;
    const amountRepaired = Math.min(maxStrengthToRepair, damageAmount);
    ship.health += amountRepaired;
    return amountRepaired;
  }

  /**
   * Get a starships's maximum Strength (not including damage)
   */
  public static maxStrength(ship: StarshipData) {
    const baseStrength = this.getStarshipTypeBaseStrength(ship.type);
    return baseStrength + this.strengthBoostFromLevel(ship, baseStrength);
  }

  /**
   * Adds experience to a starship. If it levels up, its health rises with its max strength, so the
   * damage it has taken stays the same and an undamaged ship doesn't become a damaged one.
   */
  public static addExperience(ship: StarshipData, experience: number) {
    const maxStrengthBefore = this.maxStrength(ship);
    ship.experienceAmount += experience;
    ship.health += this.maxStrength(ship) - maxStrengthBefore;
  }

  /**
   * Get a starships's level strength boost
   */
  public static strengthBoostFromLevel(ship: StarshipData, baseStrength: number) {
    const level = this.starShipLevel(ship, baseStrength).level;
    if (level <= 2) {
      return Math.round(level * (baseStrength / 8.0));
    }
    //at some level the ship's strength should be about 2 times it's base strength
    //well use the log function to figure out at a given level for a certain ship what the proper boost should be
    const x = 9; //the target level (which is somewhat difficult to achieve)
    const y = baseStrength * 1.0;
    const b = Math.pow(x, 1 / y);
    return Math.round(Math.log(level) / Math.log(b)); //b^y=x
  }

  /**
   * Get a starships's level based on experience points
   */
  public static starShipLevel(ship: StarshipData, baseStrength: number) {
    let level = -1;
    let levelExpRequirement = baseStrength / 2;
    //for the ship to make it to level 1 it must have 1/2 the base strength in experience points
    // after that the experience needed for each level = previous level exp + round((previous level exp)/2);
    let foundLevel = false;
    while (!foundLevel) {
      if (ship.experienceAmount < levelExpRequirement) {
        foundLevel = true;
      }
      levelExpRequirement += levelExpRequirement + Math.round(levelExpRequirement / 2);
      level++;
    }
    return { level, nextLevelExpRequirement: levelExpRequirement };
  }

  /**
   * Lands a fleet on a planet
   *  the caller is responsible for removing the landing fleet
   */
  public static landFleet = function (planetaryFleet: FleetData, landingFleet: FleetData) {
    // NOTE: this isn't technically necessary since we're going to merge these fleets
    landingFleet.travelingFromHexMidPoint = null;
    landingFleet.destinationHexMidPoint = null;
    landingFleet.parsecsToDestination = 0;

    // merge fleet
    planetaryFleet.starships = planetaryFleet.starships.concat(landingFleet.starships);
    // Keep the stored hash current so client and server agree whichever side lands the fleet
    Fleet.recalculateFleetCompositionHash(planetaryFleet);
  };

  /**
   * Gets parsec / cycle speed based on research
   */
  public static getSpeed(owner: PlayerData) {
    return Research.getResearchBoostForEfficiencyImprovement(ResearchType.PROPULSION_IMPROVEMENT, owner);
  }

  public static getTurnsToDestination(fleet: FleetData, owner: PlayerData) {
    return (fleet.parsecsToDestination || 0) / this.getSpeed(owner);
  }

  /**
   * Moves a fleet that was just set at the start of its route as far along as `cycles` of
   * flight at its owner's speed, for a launch `cycles` before the model's current cycle
   * (negative: launched after it, so the fleet starts further out). Only the distance
   * changes, as a game tick would change it.
   */
  public static advanceSinceLaunch(fleet: FleetData, owner: PlayerData, cycles: number) {
    if (!Number.isFinite(cycles) || fleet.parsecsToDestination === null) return;
    fleet.parsecsToDestination -= this.getSpeed(owner) * cycles;
  }

  /**
   * Moves a fleet
   */
  public static moveFleet(fleet: FleetData, owner: PlayerData, cyclesElapsed: number) {
    if (fleet.parsecsToDestination === null || fleet.parsecsToDestination === undefined) {
      throw new Error('Unable to move fleet until parsecsToDestination is set');
    }
    fleet.locationHexMidPoint = null;
    //TODO: should this update the location hex to a closer hex as well?

    fleet.parsecsToDestination -= this.getSpeed(owner) * cyclesElapsed;
  }

  /**
   * Copies this fleet
   */
  public static cloneFleet(fleet: FleetData): FleetData {
    // Preserve original ID for clones; never consumes a fleet id from any counter
    const f = this.generateFleet([], fleet.locationHexMidPoint, undefined, fleet.id);
    for (const s of fleet.starships) {
      f.starships.push(this.cloneStarship(s));
    }

    // Preserve the original fleet's hash - critical for combat diff system
    // The hash represents the fleet composition, which is the same in the clone
    // If the original fleet doesn't have a hash yet, calculate it
    if (fleet.compositionHash) {
      f.compositionHash = fleet.compositionHash;
    } else {
      const shipIds = f.starships.map((s) => s.id);
      f.compositionHash = calculateFleetCompositionHash(shipIds);
    }

    return f;
  }

  /**
   * Recalculates the fleet composition hash based on current ship IDs.
   * This hash is deterministic and based only on which ships are present (sorted),
   * not on the sequence of events that created the fleet.
   * Call this after any operation that modifies the fleet's starships array.
   */
  public static recalculateFleetCompositionHash(fleet: FleetData): void {
    const shipIds = fleet.starships.map((s) => s.id);
    fleet.compositionHash = calculateFleetCompositionHash(shipIds);
  }

  /**
   * A printable version of the fleet
   */
  public static toString(fleet: FleetData) {
    const shipsByType = Fleet.getStarshipsByType(fleet);
    const customCountsByType = Object.entries(shipsByType).reduce(
      (accum, [currType, currShips]) => {
        const key = parseInt(currType) as StarShipType;
        if (!(key in accum)) {
          accum[key] = { standard: 0, custom: 0 };
        }
        accum[key].custom = currShips.filter((s) => !!s.customShipData).length;
        accum[key].standard = currShips.length - accum[key].custom;
        return accum;
      },
      {} as Record<StarShipType, { standard: number; custom: number }>,
    );

    const fleetSummary = Object.entries(customCountsByType).reduce((accum, [currType, currCounts]) => {
      const key = parseInt(currType) as StarShipType;
      if (currCounts.standard) {
        if (accum != '') accum += ', ';
        accum += `${currCounts.standard} ${GameTools.starShipTypeToFriendlyName(key, false)}${
          currCounts.standard > 1 ? 's' : ''
        }`;
      }
      if (currCounts.custom) {
        if (accum != '') accum += ', ';
        accum += `${currCounts.custom} ${GameTools.starShipTypeToFriendlyName(key, true)}${currCounts.custom > 1 ? 's' : ''}`;
      }
      return accum;
    }, '');

    return fleetSummary || 'No Ships';
  }

  /**
   * Copies the properties of this starship
   */
  public static cloneStarship(starship: StarshipData): StarshipData {
    // Don't use generateStarship to avoid creating fallback IDs
    // Just clone the object directly
    return {
      id: starship.id,
      type: starship.type,
      customShipData: starship.customShipData ? { ...starship.customShipData } : undefined,
      health: starship.health,
      experienceAmount: starship.experienceAmount,
    };
  }

  public static constructLastKnownFleet(
    cycleLastExplored: number,
    fleetData: FleetData,
    lastKnownOwnerId: string | undefined,
  ): LastKnownFleetData {
    return {
      cycleLastExplored,
      fleetData,
      lastKnownOwnerId,
    };
  }
}
