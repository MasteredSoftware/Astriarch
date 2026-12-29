import { describe, it, expect, beforeEach } from 'vitest';
import { PlanetById } from '../model/clientModel';
import { StarshipData, StarShipType } from '../model/fleet';
import { CitizenWorkerType, PlanetData, PlanetImprovementType } from '../model/planet';
import { PlayerData } from '../model/player';
import { startNewTestGame, TestGameData } from '../test/testUtils';
import { ClientGameModel } from './clientGameModel';
import { Fleet } from './fleet';
import { Planet } from './planet';

let testGameData: TestGameData;
let player1: PlayerData;
let player2: PlayerData;
let planetById: PlanetById;

describe('Fleet', function () {
  beforeEach(() => {
    testGameData = startNewTestGame();
    player1 = testGameData.gameModel.modelData.players[0];
    player2 = testGameData.gameModel.modelData.players[1];
    planetById = ClientGameModel.getPlanetByIdIndex(testGameData.gameModel.modelData.planets);
  });

  describe('landFleet()', () => {
    it("merges the landing fleet's ships and updates the stored composition hash", () => {
      const planetary = Fleet.generateFleetWithShipCount(1, 0, 0, 0, 0, 0, null);
      const landing = Fleet.generateFleetWithShipCount(0, 2, 0, 0, 0, 0, null);
      const hashBefore = planetary.compositionHash;

      Fleet.landFleet(planetary, landing);

      expect(planetary.starships).toHaveLength(3);
      expect(planetary.compositionHash).not.toBe(hashBefore);
      const rehashed = Fleet.cloneFleet(planetary);
      Fleet.recalculateFleetCompositionHash(rehashed);
      expect(planetary.compositionHash).toBe(rehashed.compositionHash);
    });
  });

  describe('strengthBoostFromLevel()', () => {
    it('should not give a boost for level 0', () => {
      const ss1 = Fleet.generateStarship(StarShipType.Battleship);
      const baseStrength = Fleet.getStarshipTypeBaseStrength(ss1.type);
      const boostFromLevel = Fleet.strengthBoostFromLevel(ss1, baseStrength);
      expect(boostFromLevel).toEqual(0);
    });

    it('should give an appropriate boost based on levels', () => {
      const ss1 = Fleet.generateStarship(StarShipType.Battleship);
      const baseStrength = Fleet.getStarshipTypeBaseStrength(ss1.type);
      ss1.experienceAmount = baseStrength / 2;
      const level = Fleet.starShipLevel(ss1, baseStrength).level;
      expect(level).toEqual(1);
      let strengthBoost = Fleet.strengthBoostFromLevel(ss1, baseStrength);
      console.log('Boost for level 1: ', strengthBoost);
      expect(strengthBoost).toEqual(baseStrength / 8);
      const levelExpBoosts = [8, 16, 20, 23, 26, 28, 30, 32, 34];
      for (let i = 0; i < levelExpBoosts.length; i++) {
        const levelExpBoost = levelExpBoosts[i];
        ss1.experienceAmount += ss1.experienceAmount + Math.round(ss1.experienceAmount / 2);
        const level = Fleet.starShipLevel(ss1, baseStrength).level;
        expect(level).toEqual(i + 2);
        strengthBoost = Fleet.strengthBoostFromLevel(ss1, baseStrength);
        console.log('Level: ', level, 'exp:', ss1.experienceAmount, 'boost:', strengthBoost);
        expect(strengthBoost).toEqual(levelExpBoost);
      }
    });
  });

  describe('repair capacity', () => {
    let planet: PlanetData;

    const setWorkers = (builders: number, miners = 0) => {
      const template = planet.population[0];
      planet.population = [];
      for (let i = 0; i < builders + miners; i++) {
        planet.population.push({
          ...template,
          workerType: i < builders ? CitizenWorkerType.Builder : CitizenWorkerType.Miner,
        });
      }
    };

    const damaged = (type: StarShipType, missing: number): StarshipData => {
      const ship = Fleet.generateStarship(type);
      ship.health = Fleet.maxStrength(ship) - missing;
      return ship;
    };

    const production = () => Planet.getPlanetWorkerResourceGeneration(planet, player1).amountPerTurn.production;

    beforeEach(() => {
      planet = planetById[player1.homePlanetId!];
      planet.planetaryFleet.starships = [];
      planet.builtImprovements[PlanetImprovementType.Factory] = 0;
    });

    describe('getPlanetRepairCapacityPerCycle()', () => {
      it('should give the base capacity to a planet without builders', () => {
        setWorkers(0, 3);
        expect(production()).toEqual(0);
        expect(Fleet.getPlanetRepairCapacityPerCycle(planet, player1)).toEqual(Fleet.REPAIR_BASE_CAPACITY);
      });

      it('should grow with builders and factories', () => {
        setWorkers(2, 2);
        const twoBuilders = Fleet.getPlanetRepairCapacityPerCycle(planet, player1);
        expect(twoBuilders).toEqual(Fleet.REPAIR_BASE_CAPACITY + production() * Fleet.REPAIR_STRENGTH_PER_PRODUCTION);
        expect(twoBuilders).toBeGreaterThan(Fleet.REPAIR_BASE_CAPACITY);

        setWorkers(4);
        const fourBuilders = Fleet.getPlanetRepairCapacityPerCycle(planet, player1);
        expect(fourBuilders).toBeGreaterThan(twoBuilders);

        planet.builtImprovements[PlanetImprovementType.Factory] = 2;
        expect(Fleet.getPlanetRepairCapacityPerCycle(planet, player1)).toBeGreaterThan(fourBuilders);
      });

      it('should apply the space platform multiplier', () => {
        setWorkers(3);
        const withoutPlatform = Fleet.getPlanetRepairCapacityPerCycle(planet, player1);
        planet.planetaryFleet.starships.push(Fleet.generateStarship(StarShipType.SpacePlatform));
        expect(Fleet.getPlanetRepairCapacityPerCycle(planet, player1)).toEqual(
          withoutPlatform * Fleet.REPAIR_SPACE_PLATFORM_MULTIPLIER,
        );
      });
    });

    describe('repairPlanetaryFleet()', () => {
      it('should limit repairs to the planet repair capacity', () => {
        setWorkers(0, 3); // base capacity only
        planet.builtImprovements[PlanetImprovementType.Factory] = 1;
        const destroyers = [damaged(StarShipType.Destroyer, 4), damaged(StarShipType.Destroyer, 4)];
        planet.planetaryFleet.starships.push(...destroyers);

        const repaired = Fleet.repairPlanetaryFleet(planet, player1, 1000, 1);
        expect(repaired).toEqual(Fleet.REPAIR_BASE_CAPACITY);
      });

      it('should repair space platforms before destroyers when capacity is short', () => {
        setWorkers(0, 3);
        planet.builtImprovements[PlanetImprovementType.Factory] = 1;
        const destroyer = damaged(StarShipType.Destroyer, 4);
        const platform = damaged(StarShipType.SpacePlatform, 10);
        // destroyer first in the fleet to prove priority is by type, not fleet order
        planet.planetaryFleet.starships.push(destroyer, platform);

        const capacity = Fleet.getPlanetRepairCapacityPerCycle(planet, player1);
        const repaired = Fleet.repairPlanetaryFleet(planet, player1, 1000, 1);

        expect(repaired).toEqual(capacity);
        expect(platform.health).toEqual(Fleet.maxStrength(platform) - 10 + capacity);
        expect(destroyer.health).toEqual(Fleet.maxStrength(destroyer) - 4);
      });

      it('should still cap each ship at 50% of its base strength per cycle', () => {
        setWorkers(4);
        planet.builtImprovements[PlanetImprovementType.Factory] = 4;
        const platform = damaged(StarShipType.SpacePlatform, 60);
        planet.planetaryFleet.starships.push(platform);
        expect(Fleet.getPlanetRepairCapacityPerCycle(planet, player1)).toBeGreaterThan(32);

        const repaired = Fleet.repairPlanetaryFleet(planet, player1, 1000, 1);
        expect(repaired).toEqual(32);
      });

      it('should scale capacity with cycles elapsed', () => {
        setWorkers(2);
        planet.builtImprovements[PlanetImprovementType.Factory] = 1;
        planet.planetaryFleet.starships.push(damaged(StarShipType.Destroyer, 8), damaged(StarShipType.Destroyer, 8));
        const capacity = Fleet.getPlanetRepairCapacityPerCycle(planet, player1);

        const repaired = Fleet.repairPlanetaryFleet(planet, player1, 1000, 0.1);
        expect(repaired).toBeCloseTo(Math.min(capacity * 0.1, 2 * 8 * 0.5 * 0.1));
      });

      it('should be limited by the resource budget', () => {
        setWorkers(4);
        planet.builtImprovements[PlanetImprovementType.Factory] = 1;
        planet.planetaryFleet.starships.push(damaged(StarShipType.Destroyer, 4));
        expect(Fleet.repairPlanetaryFleet(planet, player1, 1, 1)).toEqual(1);
      });

      it('should not repair destroyers or platforms without a factory', () => {
        setWorkers(4);
        const destroyer = damaged(StarShipType.Destroyer, 4);
        const platform = damaged(StarShipType.SpacePlatform, 4);
        const scout = damaged(StarShipType.Scout, 1);
        planet.planetaryFleet.starships.push(destroyer, platform, scout);

        expect(Fleet.repairPlanetaryFleet(planet, player1, 1000, 1)).toEqual(1);
        expect(scout.health).toEqual(Fleet.maxStrength(scout));
        expect(destroyer.health).toEqual(Fleet.maxStrength(destroyer) - 4);
        expect(platform.health).toEqual(Fleet.maxStrength(platform) - 4);
      });
    });
  });

  describe('toString()', () => {
    it('should return "No Ships" for an empty fleet', () => {
      const fleet = Fleet.generateFleet([], null);
      const result = Fleet.toString(fleet);
      expect(result).toEqual('No Ships');
    });

    it('should handle a single standard ship correctly', () => {
      const fleet = Fleet.generateFleet([], null);
      fleet.starships.push(Fleet.generateStarship(StarShipType.Scout));

      const result = Fleet.toString(fleet);
      expect(result).toEqual('1 Scout');
    });

    it('should handle multiple standard ships of the same type correctly', () => {
      const fleet = Fleet.generateFleet([], null);
      fleet.starships.push(Fleet.generateStarship(StarShipType.Destroyer));
      fleet.starships.push(Fleet.generateStarship(StarShipType.Destroyer));
      fleet.starships.push(Fleet.generateStarship(StarShipType.Destroyer));

      const result = Fleet.toString(fleet);
      expect(result).toEqual('3 Destroyers');
    });

    it('should handle a single custom ship correctly', () => {
      const customData = {
        advantageAgainst: StarShipType.Destroyer,
        disadvantageAgainst: StarShipType.Cruiser,
      };
      const fleet = Fleet.generateFleet([], null);
      fleet.starships.push(Fleet.generateStarship(StarShipType.Scout, customData));

      const result = Fleet.toString(fleet);
      expect(result).toEqual('1 Custom Scout');
    });

    it('should handle multiple custom ships of the same type correctly', () => {
      const customData = {
        advantageAgainst: StarShipType.Scout,
        disadvantageAgainst: StarShipType.Destroyer,
      };
      const fleet = Fleet.generateFleet([], null);
      fleet.starships.push(Fleet.generateStarship(StarShipType.Battleship, customData));
      fleet.starships.push(Fleet.generateStarship(StarShipType.Battleship, customData));

      const result = Fleet.toString(fleet);
      expect(result).toEqual('2 Custom Battleships');
    });

    it('should handle mixed standard and custom ships of the same type correctly', () => {
      const customData = {
        advantageAgainst: StarShipType.Destroyer,
        disadvantageAgainst: StarShipType.Battleship,
      };
      const fleet = Fleet.generateFleet([], null);
      fleet.starships.push(Fleet.generateStarship(StarShipType.Cruiser)); // standard
      fleet.starships.push(Fleet.generateStarship(StarShipType.Cruiser)); // standard
      fleet.starships.push(Fleet.generateStarship(StarShipType.Cruiser, customData)); // custom

      const result = Fleet.toString(fleet);
      expect(result).toEqual('2 Cruisers, 1 Custom Cruiser');
    });

    it('should handle multiple different ship types correctly', () => {
      const fleet = Fleet.generateFleet([], null);
      fleet.starships.push(Fleet.generateStarship(StarShipType.Scout));
      fleet.starships.push(Fleet.generateStarship(StarShipType.Scout));
      fleet.starships.push(Fleet.generateStarship(StarShipType.Destroyer));
      fleet.starships.push(Fleet.generateStarship(StarShipType.Battleship));
      fleet.starships.push(Fleet.generateStarship(StarShipType.Battleship));
      fleet.starships.push(Fleet.generateStarship(StarShipType.Battleship));

      const result = Fleet.toString(fleet);
      expect(result).toEqual('2 Scouts, 1 Destroyer, 3 Battleships');
    });

    it('should handle complex mixed fleet with standard and custom ships correctly', () => {
      const scoutCustomData = {
        advantageAgainst: StarShipType.SystemDefense,
        disadvantageAgainst: StarShipType.Destroyer,
      };
      const battleshipCustomData = {
        advantageAgainst: StarShipType.Cruiser,
        disadvantageAgainst: StarShipType.SystemDefense,
      };

      const fleet = Fleet.generateFleet([], null);
      fleet.starships.push(Fleet.generateStarship(StarShipType.SystemDefense)); // 1 standard defender
      fleet.starships.push(Fleet.generateStarship(StarShipType.Scout)); // 1 standard scout
      fleet.starships.push(Fleet.generateStarship(StarShipType.Scout, scoutCustomData)); // 1 custom scout
      fleet.starships.push(Fleet.generateStarship(StarShipType.Scout, scoutCustomData)); // 2nd custom scout
      fleet.starships.push(Fleet.generateStarship(StarShipType.Destroyer)); // 1 standard destroyer
      fleet.starships.push(Fleet.generateStarship(StarShipType.Battleship, battleshipCustomData)); // 1 custom battleship
      fleet.starships.push(Fleet.generateStarship(StarShipType.SpacePlatform)); // 1 standard space platform

      const result = Fleet.toString(fleet);
      expect(result).toEqual(
        '1 Defender, 1 Scout, 2 Custom Scouts, 1 Destroyer, 1 Custom Battleship, 1 Space Platform',
      );
    });

    it('should handle all ship types correctly', () => {
      const fleet = Fleet.generateFleet([], null);
      fleet.starships.push(Fleet.generateStarship(StarShipType.SystemDefense));
      fleet.starships.push(Fleet.generateStarship(StarShipType.Scout));
      fleet.starships.push(Fleet.generateStarship(StarShipType.Destroyer));
      fleet.starships.push(Fleet.generateStarship(StarShipType.Cruiser));
      fleet.starships.push(Fleet.generateStarship(StarShipType.Battleship));
      fleet.starships.push(Fleet.generateStarship(StarShipType.SpacePlatform));

      const result = Fleet.toString(fleet);
      expect(result).toEqual('1 Defender, 1 Scout, 1 Destroyer, 1 Cruiser, 1 Battleship, 1 Space Platform');
    });

    it('should handle only custom ships of different types correctly', () => {
      const customData = {
        advantageAgainst: StarShipType.Scout,
        disadvantageAgainst: StarShipType.Destroyer,
      };

      const fleet = Fleet.generateFleet([], null);
      fleet.starships.push(Fleet.generateStarship(StarShipType.Scout, customData));
      fleet.starships.push(Fleet.generateStarship(StarShipType.Destroyer, customData));
      fleet.starships.push(Fleet.generateStarship(StarShipType.Cruiser, customData));

      const result = Fleet.toString(fleet);
      expect(result).toEqual('1 Custom Scout, 1 Custom Destroyer, 1 Custom Cruiser');
    });

    it('should properly pluralize ship names', () => {
      const fleet = Fleet.generateFleet([], null);
      // Test that plural forms are correct
      fleet.starships.push(Fleet.generateStarship(StarShipType.SystemDefense));
      fleet.starships.push(Fleet.generateStarship(StarShipType.SystemDefense));

      const result = Fleet.toString(fleet);
      expect(result).toEqual('2 Defenders');
    });

    it('should handle space platforms plural correctly', () => {
      const fleet = Fleet.generateFleet([], null);
      fleet.starships.push(Fleet.generateStarship(StarShipType.SpacePlatform));
      fleet.starships.push(Fleet.generateStarship(StarShipType.SpacePlatform));

      const result = Fleet.toString(fleet);
      expect(result).toEqual('2 Space Platforms');
    });
  });
});
