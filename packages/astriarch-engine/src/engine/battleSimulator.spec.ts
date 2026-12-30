import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PlanetById } from '../model/clientModel';
import { FleetData, StarShipType } from '../model/fleet';
import { PlayerData } from '../model/player';
import { ResearchType } from '../model/research';
import { startNewTestGame, TestGameData } from '../test/testUtils';
import { BattleSimulator, FleetDamagePending } from './battleSimulator';
import { ClientGameModel } from './clientGameModel';
import { Fleet } from './fleet';
import { Research } from './research';

let testGameData: TestGameData;
let player1: PlayerData;
let player2: PlayerData;
let planetById: PlanetById;

const shouldShowTestDebugOutput = process.env.ASTRIARCH_DEBUG_TESTS === '1';

const checkFleetWinCount = (
  fleet1: FleetData,
  fleet1Owner: PlayerData,
  fleet2: FleetData,
  fleet2Owner: PlayerData,
  battleTries: number,
) => {
  const winLoseDraw = { w: 0, l: 0, d: 0 };

  //try the battle multiple times to account for randomness/luck
  for (let i = 0; i < battleTries; i++) {
    const f1 = Fleet.cloneFleet(fleet1);
    const f2 = Fleet.cloneFleet(fleet2);
    const fleet1Wins = BattleSimulator.simulateFleetBattle(f1, fleet1Owner, f2, fleet2Owner);
    if (fleet1Wins === null) {
      winLoseDraw.d++;
    } else if (fleet1Wins) {
      winLoseDraw.w++;
    } else {
      winLoseDraw.l++;
    }
  }
  return winLoseDraw;
};

describe('BattleSimulator', () => {
  beforeEach(() => {
    if (!shouldShowTestDebugOutput) {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});
    }

    testGameData = startNewTestGame();
    player1 = testGameData.gameModel.modelData.players[0];
    player2 = testGameData.gameModel.modelData.players[1];
    planetById = ClientGameModel.getPlanetByIdIndex(testGameData.gameModel.modelData.planets);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('SimulateFleetBattle', () => {
    //here are the advantages (-> means has an advantage over):
    // battleships -> cruisers -> destroyers -> scouts -> defenders (-> battleships)
    it('should allow the fleet with the advantage to win given the fleets have the same strength', () => {
      // 1000 tries: at 100, scout vs. two defenders (~92% true win rate) dipped under 85% about 1% of runs
      const battleTries = 1000;

      //scouts over defenders
      let f1 = Fleet.generateFleetWithShipCount(0, 1, 0, 0, 0, 0, null);
      let f2 = Fleet.generateFleetWithShipCount(2, 0, 0, 0, 0, 0, null);
      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2));
      let fleet1WinCount = checkFleetWinCount(f1, player1, f2, player2, battleTries).w;
      if (fleet1WinCount < battleTries * 0.85) {
        throw new Error("Scout didn't win against two defenders!");
      }

      //destroyers over scouts
      f1 = Fleet.generateFleetWithShipCount(0, 0, 1, 0, 0, 0, null);
      f2 = Fleet.generateFleetWithShipCount(0, 2, 0, 0, 0, 0, null);
      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2));
      fleet1WinCount = checkFleetWinCount(f1, player1, f2, player2, battleTries).w;
      if (fleet1WinCount < battleTries * 0.85) {
        throw new Error("Destroyer didn't win against two scouts!");
      }

      //cruisers over destroyers
      f1 = Fleet.generateFleetWithShipCount(0, 0, 0, 1, 0, 0, null);
      f2 = Fleet.generateFleetWithShipCount(0, 0, 2, 0, 0, 0, null);
      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2));
      fleet1WinCount = checkFleetWinCount(f1, player1, f2, player2, battleTries).w;
      if (fleet1WinCount < battleTries * 0.85) {
        throw new Error("Cruiser didn't win against two destroyers!");
      }

      //battleships over cruisers
      f1 = Fleet.generateFleetWithShipCount(0, 0, 0, 0, 1, 0, null);
      f2 = Fleet.generateFleetWithShipCount(0, 0, 0, 2, 0, 0, null);
      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2));
      fleet1WinCount = checkFleetWinCount(f1, player1, f2, player2, battleTries).w;
      if (fleet1WinCount < battleTries * 0.85) {
        throw new Error("Battleship didn't win against two cruisers!");
      }

      //defenders over battleships
      f1 = Fleet.generateFleetWithShipCount(16, 0, 0, 0, 0, 0, null);
      f2 = Fleet.generateFleetWithShipCount(0, 0, 0, 0, 1, 0, null);
      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2));
      fleet1WinCount = checkFleetWinCount(f1, player1, f2, player2, battleTries).w;
      if (fleet1WinCount < battleTries * 0.85) {
        throw new Error("Sixteen defenders didn't win against one battleship!");
      }
    });

    it('should allow the fleet with the disadvantage to win given the disadvantaged fleet has sufficiently more power (4x)', () => {
      const battleTries = 1000;

      //scouts over destroyers
      let f1 = Fleet.generateFleetWithShipCount(0, 4, 0, 0, 0, 0, null);
      let f2 = Fleet.generateFleetWithShipCount(0, 0, 1, 0, 0, 0, null);
      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2) * 2);
      let fleet1WinCount = checkFleetWinCount(f1, player1, f2, player2, battleTries).w;
      //console.log("f1: ", f1.DetermineFleetStrength(), "f2:", f2.DetermineFleetStrength());
      console.log('Scout fleet Win Count:', fleet1WinCount);
      if (fleet1WinCount < battleTries * 0.5) {
        throw new Error('Four scouts won less than 50% of the time against a Destroyer!');
      }

      //destroyers over cruisers
      f1 = Fleet.generateFleetWithShipCount(0, 0, 4, 0, 0, 0, null);
      f2 = Fleet.generateFleetWithShipCount(0, 0, 0, 1, 0, 0, null);
      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2) * 2);
      fleet1WinCount = checkFleetWinCount(f1, player1, f2, player2, battleTries).w;
      console.log('Destroyer fleet Win Count:', fleet1WinCount);
      if (fleet1WinCount < battleTries * 0.5) {
        throw new Error('Four Destroyers won less than 50% of the time against a Cruiser!');
      }

      //cruisers over battleships
      f1 = Fleet.generateFleetWithShipCount(0, 0, 0, 4, 0, 0, null);
      f2 = Fleet.generateFleetWithShipCount(0, 0, 0, 0, 1, 0, null);
      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2) * 2);
      fleet1WinCount = checkFleetWinCount(f1, player1, f2, player2, battleTries).w;
      console.log('Cruiser fleet Win Count:', fleet1WinCount);
      if (fleet1WinCount < battleTries * 0.5) {
        throw new Error('Four Cruisers won less than 50% of the time against a Battleship!');
      }

      //battleships over defenders
      f1 = Fleet.generateFleetWithShipCount(0, 0, 0, 0, 1, 0, null);
      f2 = Fleet.generateFleetWithShipCount(8, 0, 0, 0, 0, 0, null);
      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2) * 2);
      fleet1WinCount = checkFleetWinCount(f1, player1, f2, player2, battleTries).w;
      console.log('Battleship fleet Win Count:', fleet1WinCount);
      if (fleet1WinCount < battleTries * 0.5) {
        throw new Error('A Battleship won less than 50% of the time against 4 Scouts!');
      }
    });

    it('StarshipFireWeapons should evenly assign damage between 0, 1, and two for each gun', () => {
      const battleTries = 10000;
      let totalDamage = 0;

      for (let i = 0; i < battleTries; i++) {
        const f2 = Fleet.generateFleetWithShipCount(1, 0, 0, 0, 0, 0, null);
        const f1 = Fleet.generateFleetWithShipCount(1, 0, 0, 0, 0, 0, null);
        expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2));

        const f1BonusChance = { attack: 0, defense: 0 };
        const f2BonusChance = { attack: 0, defense: 0 };
        const f1StarShips = f1.starships;
        const f2StarShips = f2.starships;
        const fleet1DamagePending: FleetDamagePending = {};
        const s = f2StarShips[0];
        BattleSimulator.starshipFireWeapons(
          f2BonusChance.attack,
          f1BonusChance.defense,
          s,
          f1StarShips,
          fleet1DamagePending,
        );
        if (f1StarShips[0].id in fleet1DamagePending) {
          totalDamage += BattleSimulator.getTotalPendingDamage(fleet1DamagePending[f1StarShips[0].id].hits);
        }
      }

      console.log('StarshipFireWeapons test totalDamage:', totalDamage);
      if (totalDamage > battleTries * 1.05) {
        throw new Error('totalDamage > 105%!');
      } else if (totalDamage < battleTries * 0.95) {
        throw new Error('totalDamage < 95%!');
      }
    });

    it('should give even odds to identical fleets independent of if attacking or defending', () => {
      const battleTries = 1000;

      const f1 = Fleet.generateFleetWithShipCount(0, 0, 1, 0, 0, 0, null);
      const f2 = Fleet.generateFleetWithShipCount(0, 0, 1, 0, 0, 0, null);

      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2));
      const winLoseDraw = checkFleetWinCount(f1, player1, f2, player2, battleTries);
      console.log('Fleet 1 (identical fleet) Win Count:', winLoseDraw);
      // Identical fleets draw ~8% of the time, so measure wins against decisive battles only;
      // comparing raw wins to battleTries skewed the mean to ~46% and failed ~4% of runs.
      const decisiveBattles = winLoseDraw.w + winLoseDraw.l;
      if (winLoseDraw.w > decisiveBattles * 0.57) {
        throw new Error('Fleet1 won more than 57% of decisive battles!');
      } else if (winLoseDraw.w < decisiveBattles * 0.43) {
        throw new Error('Fleet1 won less than 43% of decisive battles!');
      }
    });

    it('should give a slight home system advantage to ships defending on a planet', () => {
      const battleTries = 1000;

      const f1 = Fleet.generateFleetWithShipCount(0, 1, 0, 0, 0, 0, null);
      const f2 = Fleet.generateFleetWithShipCount(0, 1, 0, 0, 0, 0, null);
      f2.locationHexMidPoint = { x: 0, y: 0 };

      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2));
      const winLoseDraw = checkFleetWinCount(f1, player1, f2, player2, battleTries);
      console.log('System Attacking fleet Win Count:', winLoseDraw);
      if (winLoseDraw.w > battleTries * 0.45) {
        throw new Error('System Attacking Fleet won more than 45% of the time!');
      }
    });

    it('should allow defenders to win against another fleet with the same power about 50% of the time', () => {
      const battleTries = 1000;

      const f1 = Fleet.generateFleetWithShipCount(4, 0, 0, 0, 0, 0, null);
      const f2 = Fleet.generateFleetWithShipCount(0, 0, 1, 0, 0, 0, null);

      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2));
      const fleet1WinCount = checkFleetWinCount(f1, player1, f2, player2, battleTries).w;
      console.log('Defender fleet Win Count:', fleet1WinCount);
      // Defenders actually win ~53% (see the "overkill" note below), so 56% was under 2 std devs away
      if (fleet1WinCount > battleTries * 0.6) {
        throw new Error('Defender Fleet won more than 60% of the time!');
      } else if (fleet1WinCount < battleTries * 0.44) {
        throw new Error('Defender Fleet won less than 44% of the time!');
      }
    });

    it('should allow more defenders to win against another fleet with the same power about 50% of the time', () => {
      const battleTries = 1000;

      const f1 = Fleet.generateFleetWithShipCount(16, 0, 0, 0, 0, 0, null);
      const f2 = Fleet.generateFleetWithShipCount(0, 0, 2, 1, 0, 0, null);

      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2));
      const fleet1WinCount = checkFleetWinCount(f1, player1, f2, player2, battleTries).w;
      //Note: when there are lots of little ships like scouts and defenders without advantages or disadvantages against a fleet with the same power, the fleet with lots of little ships wins about 60% of the time
      //	This is caused by "overkill" since each gun has 2 power, each time a ship has one strength left it's possible that the gun will damage 2, leaving an extra damage that could have been assigned to another ship
      //  this side effect actually seems realistic and is a reason to keep tougher ships relative costs the same, even though they can repair
      console.log('Defender fleet Win Count:', fleet1WinCount);
      // Observed mean is ~64%; 71% keeps the bound ~4 std devs away
      if (fleet1WinCount > battleTries * 0.71) {
        throw new Error('Defender Fleet won more than 71% of the time!');
      } else if (fleet1WinCount < battleTries * 0.38) {
        throw new Error('Defender Fleet won less than 38% of the time!');
      }
    });

    it('should allow spaceplatforms to win against any other fleet, even if the other fleet has slightly more power', () => {
      const battleTries = 1000;

      const f1 = Fleet.generateFleetWithShipCount(0, 8, 4, 2, 0, 0, null);
      const f2 = Fleet.generateFleetWithShipCount(0, 0, 0, 0, 0, 1, null);

      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2) * 1.5);
      const fleet1WinCount = checkFleetWinCount(f1, player1, f2, player2, battleTries).w;
      console.log('fleet1WinCount against Space Platform:', fleet1WinCount);
      if (fleet1WinCount > battleTries * 0.15) {
        throw new Error('Fleet won more than 15% of the time against a Space Platform!');
      }
    });

    it('should allow spaceplatforms to win against a 1.5x strength fleet of battleships most of the time', () => {
      const battleTries = 1000;

      const f1 = Fleet.generateFleetWithShipCount(0, 0, 0, 0, 3, 0, null);
      const f2 = Fleet.generateFleetWithShipCount(0, 0, 0, 0, 0, 1, null);

      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2) * 1.5);
      const fleet1WinCount = checkFleetWinCount(f1, player1, f2, player2, battleTries).w;
      console.log('Battleship fleet Win Count:', fleet1WinCount);
      if (fleet1WinCount > battleTries * 0.15) {
        throw new Error('Battleship Fleet won more than 15% of the time against a Space Platform!');
      }
    });

    it('should not allow the disadvantaged fleet to win', () => {
      const f1 = Fleet.generateFleetWithShipCount(16, 2, 0, 0, 0, 1, null);
      const f2 = Fleet.generateFleetWithShipCount(0, 0, 1, 4, 1, 0, null);
      console.log('f1: ', Fleet.determineFleetStrength(f1), 'f2:', Fleet.determineFleetStrength(f2));
      const fleet1Wins = BattleSimulator.simulateFleetBattle(f1, player1, f2, player2);
      console.log('f1: ', Fleet.determineFleetStrength(f1), 'f2:', Fleet.determineFleetStrength(f2));
      if (!fleet1Wins) {
        throw new Error('The disadvantaged fleet won!');
      }
    });

    it('should allow identical fleets to win about 50% of the time', () => {
      const battleTries = 1000;

      const f1 = Fleet.generateFleetWithShipCount(0, 2, 5, 4, 1, 0, null);
      const f2 = Fleet.generateFleetWithShipCount(0, 2, 5, 4, 1, 0, null);

      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2));
      const fleet1WinCount = checkFleetWinCount(f1, player1, f2, player2, battleTries).w;

      console.log('fleet1WinCount:', fleet1WinCount);
      if (fleet1WinCount > battleTries * 0.57) {
        throw new Error('Attacking Fleet won more than 57% of the time!');
      } else if (fleet1WinCount < battleTries * 0.43) {
        throw new Error('Attacking Fleet won less than 43% of the time!');
      }
    });

    it('should allow a mixed fleet to win against another mixed fleet with the same power about 50% of the time', () => {
      const battleTries = 1000;

      const f1 = Fleet.generateFleetWithShipCount(0, 0, 4, 0, 0, 0, null);
      const f2 = Fleet.generateFleetWithShipCount(0, 0, 0, 0, 1, 0, null);

      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2));
      const fleet1WinCount = checkFleetWinCount(f1, player1, f2, player2, battleTries).w;

      console.log('fleet1WinCount:', fleet1WinCount);
      // Four destroyers actually win ~55% here, so the upper bound needs headroom above 58%
      if (fleet1WinCount > battleTries * 0.62) {
        throw new Error('Attacking Fleet won more than 62% of the time!');
      } else if (fleet1WinCount < battleTries * 0.42) {
        throw new Error('Attacking Fleet won less than 42% of the time!');
      }
    });

    it('should properly account for customized starship advantages and disadvantages', () => {
      const battleTries = 1000;

      const f1 = Fleet.generateFleetWithShipCount(0, 0, 4, 0, 0, 0, null);
      const f2 = Fleet.generateFleetWithShipCount(0, 0, 0, 2, 0, 0, null);

      f1.starships.forEach((s) => {
        if (s.type === StarShipType.Destroyer) {
          s.customShipData = {
            advantageAgainst: StarShipType.Cruiser,
            disadvantageAgainst: StarShipType.SystemDefense,
          };
        }
      });

      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2));
      const fleet1WinCount = checkFleetWinCount(f1, player1, f2, player2, battleTries).w;

      console.log('fleet1WinCount:', fleet1WinCount);
      // Observed mean is ~54%; 60% keeps the upper bound ~4 std devs away
      if (fleet1WinCount > battleTries * 0.6) {
        throw new Error('Attacking Fleet won more than 60% of the time!');
      } else if (fleet1WinCount < battleTries * 0.42) {
        throw new Error('Attacking Fleet won less than 42% of the time!');
      }
    });

    it('should properly account for starship research bonuses', () => {
      const battleTries = 1000;

      Research.setResearchPointsCompleted(
        player1.research.researchProgressByType[ResearchType.COMBAT_IMPROVEMENT_ATTACK],
        1000,
      );
      Research.setResearchPointsCompleted(
        player1.research.researchProgressByType[ResearchType.COMBAT_IMPROVEMENT_DEFENSE],
        1000,
      );

      const f1 = Fleet.generateFleetWithShipCount(0, 0, 4, 0, 0, 0, null);
      const f2 = Fleet.generateFleetWithShipCount(0, 0, 0, 2, 0, 0, null);

      expect(Fleet.determineFleetStrength(f1)).toEqual(Fleet.determineFleetStrength(f2));
      const fleet1WinCount = checkFleetWinCount(f1, player1, f2, player2, battleTries).w;

      console.log('fleet1WinCount:', fleet1WinCount);
      if (fleet1WinCount > battleTries * 0.58) {
        throw new Error('Attacking Fleet won more than 58% of the time!');
      } else if (fleet1WinCount < battleTries * 0.42) {
        throw new Error('Attacking Fleet won less than 42% of the time!');
      }
    });

    it('should properly assign experience points to the winning fleet', () => {
      const f1 = Fleet.generateFleetWithShipCount(6, 0, 0, 0, 0, 0, null);
      const f2 = Fleet.generateFleetWithShipCount(0, 0, 0, 0, 2, 0, null);

      const f1Strength = Fleet.determineFleetStrength(f1);

      const fleet1wins = BattleSimulator.simulateFleetBattle(f1, player1, f2, player2);
      expect(fleet1wins).toEqual(false);
      //check total experience points for fleet2
      const ships = f2.starships;
      const experiencePointsTotal = f2.starships.reduce((accum, curr) => accum + curr.experienceAmount, 0);
      expect(experiencePointsTotal).toEqual(f1Strength);
    });

    it('should assign experience points to space platforms', () => {
      const f1 = Fleet.generateFleetWithShipCount(0, 2, 0, 0, 0, 0, null);
      const f2 = Fleet.generateFleetWithShipCount(0, 0, 0, 0, 0, 1, null);

      const f1Strength = Fleet.determineFleetStrength(f1);

      const fleet1wins = BattleSimulator.simulateFleetBattle(f1, player1, f2, player2);
      expect(fleet1wins).toEqual(false);
      //check total experience points for fleet2
      const experiencePointsTotal = f2.starships.reduce((accum, curr) => accum + curr.experienceAmount, 0);
      expect(experiencePointsTotal).toEqual(f1Strength);
    });

    it('should focus fire on the weakest target with stable sorting for identical ships', () => {
      // Test that when multiple identical ships exist, the sort is stable
      // so all attackers focus on the same target
      // This prevents damage spreading across multiple identical ships

      const f1BonusChance = { attack: 0, defense: 0 };
      const f2BonusChance = { attack: 0, defense: 0 };

      // Attacker: 1 destroyer (8 health = 4 guns)
      const attackingFleet = Fleet.generateFleetWithShipCount(0, 0, 1, 0, 0, 0, null);
      const attacker = attackingFleet.starships[0];

      // Defenders: 2 defenders (2 health each, identical)
      const defendingFleet = Fleet.generateFleetWithShipCount(2, 0, 0, 0, 0, 0, null);

      // Fire weapons
      const fleetDamagePending: FleetDamagePending = {};
      BattleSimulator.starshipFireWeapons(
        f1BonusChance.attack,
        f2BonusChance.defense,
        attacker,
        defendingFleet.starships,
        fleetDamagePending,
      );

      // Count how many ships were damaged
      const damagedShipIds = Object.keys(fleetDamagePending);
      const damagedShipCount = damagedShipIds.length;

      // Get damage details
      const damageDetails = damagedShipIds.map((id) => {
        const totalDamage = BattleSimulator.getTotalPendingDamage(fleetDamagePending[id].hits);
        const ship = fleetDamagePending[id].starship;
        return { id, health: ship.health, totalDamage, hitCount: fleetDamagePending[id].hits.length };
      });

      console.log('Damage details:', JSON.stringify(damageDetails, null, 2));
      console.log(`Number of ships damaged: ${damagedShipCount}`);

      // The destroyer has 4 guns. Each gun fires once per loop iteration.
      // The first defender should be targeted until destroyed (2 health),
      // then the second defender should be targeted.
      // So we expect 1-2 ships to be damaged depending on RNG
      // (if all 4 shots hit for 2 damage each, that's 8 damage total, enough to destroy both 2-health defenders)
      if (damagedShipCount > 2) {
        throw new Error(
          `Too many ships damaged: ${damagedShipCount}. With stable sorting, ` +
            `damage should be concentrated on weakest targets in order.`,
        );
      }

      // Focus fire means a second target is only hit once the first is destroyed, so at most one
      // ship can be left partially damaged. (Shots roll 0-2 damage, so a lone damaged ship taking
      // only 1 damage is legitimate: four shots of 1,0,0,0 happens ~5% of the time.)
      const partiallyDamaged = damageDetails.filter((d) => d.totalDamage < d.health);
      if (partiallyDamaged.length > 1) {
        throw new Error(
          `${partiallyDamaged.length} ships were left partially damaged; focus fire should finish ` +
            `one target before moving to the next.`,
        );
      }
    });

    it('should concentrate each round of defender fire on one scout until it is destroyed', () => {
      for (let i = 0; i < 1000; i++) {
        const scouts = Fleet.generateFleetWithShipCount(0, 2, 0, 0, 0, 0, null);
        const defenders = Fleet.generateFleetWithShipCount(4, 0, 0, 0, 0, 0, { x: 0, y: 0 });

        // The scouts don't fire back, so three rounds is often enough to destroy one and start on the other
        for (let round = 0; round < 3; round++) {
          const pending: FleetDamagePending = {};
          for (const defender of defenders.starships) {
            BattleSimulator.starshipFireWeapons(0, 0, defender, scouts.starships, pending);
          }
          BattleSimulator.dealDamage(player1, pending, {});
          Fleet.reduceFleet(scouts);

          const damaged = scouts.starships.filter((s) => s.health < Fleet.maxStrength(s));
          expect(damaged.length).toBeLessThanOrEqual(1);
        }
      }
    });

    it('should leave at most one of two scouts damaged after they beat four defenders', () => {
      let battlesBothSurvived = 0;

      for (let i = 0; i < 1000; i++) {
        const scouts = Fleet.generateFleetWithShipCount(0, 2, 0, 0, 0, 0, null);
        const defenders = Fleet.generateFleetWithShipCount(4, 0, 0, 0, 0, 0, { x: 0, y: 0 });
        BattleSimulator.simulateFleetBattle(scouts, player1, defenders, player2);

        // Damage as the player sees it: health against the max strength for the ship's level after the battle
        const damaged = scouts.starships.filter((s) => s.health < Fleet.maxStrength(s));
        if (scouts.starships.length === 2) {
          battlesBothSurvived++;
          expect(damaged.length).toBeLessThanOrEqual(1);
        }
      }

      expect(battlesBothSurvived).toBeGreaterThan(0);
    });
  });

  describe('getAttackingFleetChances()', () => {
    it.each([
      { attacker: 50, defender: 50, expected: 50, name: 'evenly matched fleets' },
      { attacker: 100, defender: 50, expected: 75, name: 'an attacker twice as strong' },
      { attacker: 50, defender: 100, expected: 25, name: 'a defender twice as strong' },
      { attacker: 200, defender: 50, expected: 99, name: 'an attacker exactly 4 times as strong' },
      { attacker: 50, defender: 200, expected: 1, name: 'a defender exactly 4 times as strong' },
      { attacker: 300, defender: 50, expected: 99, name: 'an attacker over 4 times as strong' },
      { attacker: 50, defender: 300, expected: 1, name: 'a defender over 4 times as strong' },
      { attacker: 10, defender: 0, expected: 100, name: 'an undefended planet' },
      { attacker: 0, defender: 0, expected: 100, name: 'no strength on either side (only guards against NaN)' },
    ])('should be $expected% for $name', ({ attacker, defender, expected }) => {
      expect(BattleSimulator.getAttackingFleetChances(attacker, defender)).toBe(expected);
    });
  });
});
