import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PlayerType, PlayerData } from '../model/player';
import { startNewTestGame, startNewTestGameWithOptions } from '../test/testUtils';
import { ClientGameModel } from './clientGameModel';
import { GameController } from './gameController';
import { Fleet } from './fleet';
import { Planet } from './planet';
import { GameModel, GameModelData } from './gameModel';
import { StarShipType } from '../model/fleet';
import { PlanetaryConflictData } from '../model/battle';
import { PlanetType, PlanetData } from '../model/planet';
import { GameSpeed } from '../model/model';
import { Utils } from '../utils/utils';
import { GridHex } from './grid';
import { HexagonData } from '../shapes/shapes';
import { ComputerPlayer } from './computerPlayer';
import {
  AdjustResearchPercentCommand,
  ClientEventType,
  ClientNotificationType,
  GameCommandType,
  SendShipsCommand,
  SubmitTradeCommand,
} from './GameCommands';
import { CommandProcessor } from './CommandProcessor';

const assertPointsBasedOnGameOptions = (
  expectedPoints: number,
  turnNumber: number,
  points: number,
  systemsToGenerate: number,
  planetsPerSystem: number,
  ownedPlanetCount: number,
  playerCount: number,
  playerWins: boolean,
  playerType: PlayerType = PlayerType.Computer_Expert,
) => {
  const testGameData = startNewTestGameWithOptions(
    turnNumber,
    points,
    systemsToGenerate,
    planetsPerSystem,
    ownedPlanetCount,
    playerCount,
    playerType,
  );
  const { modelData } = testGameData.gameModel;
  const [player] = modelData.players;
  const calculatedPoints = GameController.calculateEndGamePoints(modelData, player, playerWins);
  expect(calculatedPoints).toEqual(expectedPoints);
};

describe('GameController', () => {
  beforeEach(() => {});

  describe('CalculateEndGamePoints()', () => {
    it('should base points on total points at the end of the game', () => {
      assertPointsBasedOnGameOptions(438, 100, 100, 4, 4, 8, 4, true);
    });

    it('should award less points if the player loses', () => {
      assertPointsBasedOnGameOptions(404, 100, 100, 4, 4, 8, 4, false);
    });

    it('should handle awarding points even if the player owns no planets', () => {
      assertPointsBasedOnGameOptions(400, 100, 100, 4, 4, 0, 4, false);
    });

    it('should give bonus points for a quick game', () => {
      assertPointsBasedOnGameOptions(477, 50, 100, 4, 4, 8, 4, true);
    });

    it('should give less points for an easier game', () => {
      assertPointsBasedOnGameOptions(413, 100, 100, 2, 4, 8, 2, true, PlayerType.Human);
    });

    it.each([0, 0.01, 0.5])('should score a game that ends at cycle %d as if it took one turn', (currentCycle) => {
      const { modelData } = startNewTestGame().gameModel;
      const [player] = modelData.players;
      player.points = 40;

      modelData.currentCycle = 1;
      const pointsAfterOneTurn = GameController.calculateEndGamePoints(modelData, player, false);
      modelData.currentCycle = currentCycle;

      expect(pointsAfterOneTurn).toBeGreaterThan(0);
      expect(GameController.calculateEndGamePoints(modelData, player, false)).toBe(pointsAfterOneTurn);
    });
  });

  describe('game clock time source', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    const msPerCycle = GameController.GAME_SPEED_MS_PER_CYCLE[GameSpeed.NORMAL];

    it('startModelSnapshot() uses the given time', () => {
      const { modelData } = startNewTestGame().gameModel;
      const now = modelData.lastSnapshotTime + 4500;
      const snapshot = GameController.startModelSnapshot(modelData, now);
      expect(snapshot.newSnapshotTime).toBe(now);
      expect(snapshot.cyclesElapsed).toBeCloseTo(4500 / msPerCycle);
      expect(snapshot.currentCycle).toBeCloseTo(modelData.currentCycle + 4500 / msPerCycle);
    });

    it('startModelSnapshot() uses Date.now() without a time', () => {
      const { modelData } = startNewTestGame().gameModel;
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(modelData.lastSnapshotTime + 3000);
      const snapshot = GameController.startModelSnapshot(modelData);
      expect(snapshot.newSnapshotTime).toBe(modelData.lastSnapshotTime + 3000);
      expect(snapshot.currentCycle).toBeCloseTo(modelData.currentCycle + 3000 / msPerCycle);
    });

    it('advanceClientGameClock() advances the client model to the given time', () => {
      const { gameModel } = startNewTestGame();
      const clientModel = ClientGameModel.constructClientGameModel(gameModel.modelData, 'me');
      const startCycle = clientModel.currentCycle;
      const now = clientModel.lastSnapshotTime + 6000;
      GameController.advanceClientGameClock(clientModel, gameModel.grid, now);
      expect(clientModel.lastSnapshotTime).toBe(now);
      expect(clientModel.currentCycle).toBeCloseTo(startCycle + 6000 / msPerCycle);
    });

    it("advanceClientGameClock() reports the cycle's repair spending once, when the cycle ends", () => {
      const { gameModel } = startNewTestGame();
      const clientModel = ClientGameModel.constructClientGameModel(gameModel.modelData, 'me');
      const player = clientModel.mainPlayer;
      const isRepairReport = (n: { type: string; data: unknown }) =>
        n.type === ClientNotificationType.RESOURCES_AUTO_SPENT &&
        (n.data as { reason: string }).reason.startsWith('Fleet repairs');

      // part way into the cycle: spending is recorded but not reported
      clientModel.currentCycle = Math.trunc(clientModel.currentCycle) + 0.5;
      player.lastTurnRepairSpend = { energy: 2, ore: 1.5, iridium: 0.75 };
      const midCycle = GameController.advanceClientGameClock(
        clientModel,
        gameModel.grid,
        clientModel.lastSnapshotTime + 200,
      );
      expect(midCycle.notifications.filter(isRepairReport)).toHaveLength(0);

      // crossing into the next cycle reports it and resets the counter
      const crossing = GameController.advanceClientGameClock(
        clientModel,
        gameModel.grid,
        clientModel.lastSnapshotTime + msPerCycle / 2,
      );
      const reports = crossing.notifications.filter(isRepairReport);
      expect(reports).toHaveLength(1);
      expect(reports[0].affectedPlayerIds).toEqual([player.id]);
      expect(player.lastTurnRepairSpend).toEqual({ energy: 0, ore: 0, iridium: 0 });
    });

    it("advanceClientGameClock() reports the cycle's food shipping once, when the cycle ends", () => {
      const { gameModel } = startNewTestGame();
      const clientModel = ClientGameModel.constructClientGameModel(gameModel.modelData, 'me');
      const player = clientModel.mainPlayer;
      const isFoodReport = (n: { type: string; data: unknown }) =>
        n.type === ClientNotificationType.RESOURCES_AUTO_SPENT &&
        (n.data as { reason: string }).reason === 'Food shipping';

      // part way into the cycle: shipping is recorded but not reported
      clientModel.currentCycle = Math.trunc(clientModel.currentCycle) + 0.5;
      player.lastTurnFoodShipped = 3;
      const midCycle = GameController.advanceClientGameClock(
        clientModel,
        gameModel.grid,
        clientModel.lastSnapshotTime + 200,
      );
      expect(midCycle.notifications.filter(isFoodReport)).toHaveLength(0);

      // crossing into the next cycle reports it and resets the counter
      const crossing = GameController.advanceClientGameClock(
        clientModel,
        gameModel.grid,
        clientModel.lastSnapshotTime + msPerCycle / 2,
      );
      const reports = crossing.notifications.filter(isFoodReport);
      expect(reports).toHaveLength(1);
      expect(reports[0].affectedPlayerIds).toEqual([player.id]);
      expect((reports[0].data as { amount: number }).amount).toBeGreaterThanOrEqual(3);
      expect(player.lastTurnFoodShipped).toBe(0);
    });

    it("advanceClientGameClock() doesn't move the client model back when now is before its lastSnapshotTime", () => {
      const { gameModel } = startNewTestGame();
      const { modelData, grid } = gameModel;
      const player = modelData.players.find((p) => p.id === 'me')!;
      const homePlanet = modelData.planets.find((p) => p.id === player.homePlanetId)!;
      const destPlanet = modelData.planets.find((p) => p.id !== homePlanet.id)!;
      const ship = Fleet.generateStarship(StarShipType.Scout, undefined, homePlanet);
      homePlanet.planetaryFleet.starships.push(ship);
      Fleet.recalculateFleetCompositionHash(homePlanet.planetaryFleet);
      const clientModel = ClientGameModel.constructClientGameModel(structuredClone(modelData), 'me');
      const fleetId = Fleet.allocateFleetId(clientModel.mainPlayer, clientModel.mainPlayerOwnedPlanets);
      const sendShips: SendShipsCommand = {
        type: GameCommandType.SEND_SHIPS,
        playerId: 'me',
        timestamp: 0,
        commandId: 'send',
        fromPlanetId: homePlanet.id,
        toPlanetId: destPlanet.id,
        fleetId,
        shipIds: { scouts: [ship.id], destroyers: [], cruisers: [], battleships: [] },
      };
      expect(CommandProcessor.processCommand(clientModel, grid, sendShips).success).toBe(true);
      GameController.advanceClientGameClock(clientModel, grid, clientModel.lastSnapshotTime + 500);
      const fleet = clientModel.mainPlayer.fleetsInTransit.find((f) => f.id === fleetId)!;
      expect(fleet).toBeDefined();

      // As after a state sync whose snapshot time is ahead of the caller's clock
      const { lastSnapshotTime, currentCycle } = clientModel;
      const planetResources = () =>
        Object.values(clientModel.mainPlayerOwnedPlanets).map((p) => structuredClone(p.resources));
      const resources = planetResources();
      expect(resources.length).toBeGreaterThan(0);
      const parsecsToDestination = fleet.parsecsToDestination;
      GameController.advanceClientGameClock(clientModel, grid, lastSnapshotTime - 900);
      expect(clientModel.lastSnapshotTime).toBe(lastSnapshotTime);
      expect(clientModel.currentCycle).toBe(currentCycle);
      expect(planetResources()).toEqual(resources);
      expect(fleet.parsecsToDestination).toBe(parsecsToDestination);

      GameController.advanceClientGameClock(clientModel, grid, lastSnapshotTime + 1000);
      expect(clientModel.lastSnapshotTime).toBe(lastSnapshotTime + 1000);
      expect(clientModel.currentCycle).toBeCloseTo(currentCycle + 1000 / msPerCycle);
    });

    it("startModelSnapshot() passes an earlier time through (the server's clock; the client model is held in advanceClientGameClock)", () => {
      const { modelData } = startNewTestGame().gameModel;
      const now = modelData.lastSnapshotTime - 1000;
      const snapshot = GameController.startModelSnapshot(modelData, now);
      expect(snapshot.newSnapshotTime).toBe(now);
      expect(snapshot.cyclesElapsed).toBeCloseTo(-1000 / msPerCycle);
    });
  });

  describe('advanceGameClockTo() AI command processing', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('should process AI trades on authoritative modelData', () => {
      const testGame = startNewTestGame();
      const { gameModel } = testGame;
      const aiPlayer = gameModel.modelData.players.find((p) => p.type !== PlayerType.Human)!;
      const initialTradeCount = gameModel.modelData.tradingCenter.currentTrades.length;

      const tradeCommand: SubmitTradeCommand = {
        type: GameCommandType.SUBMIT_TRADE,
        playerId: aiPlayer.id,
        timestamp: Date.now(),
        commandId: 'test-ai-trade-command',
        tradeId: 'test-ai-trade',
        metadata: { source: 'ai' },
        tradeData: {
          resourceType: 'ore',
          amount: 1,
          action: 'buy',
        },
      };

      vi.spyOn(ComputerPlayer, 'computerTakeTurn').mockReturnValue([tradeCommand]);

      const snapshotData = {
        cyclesElapsed: 0,
        newSnapshotTime: gameModel.modelData.lastSnapshotTime,
        currentCycle: gameModel.modelData.currentCycle,
      };

      const result = GameController.advanceGameClockTo(gameModel, snapshotData);

      expect(gameModel.modelData.tradingCenter.currentTrades.length).toBe(initialTradeCount + 1);
      expect(result.aiCommandResults).toHaveLength(1);
      expect(result.aiCommandResults[0].result.success).toBe(true);
      expect(result.aiCommandResults[0].result.events).toHaveLength(1);
      expect(result.aiCommandResults[0].result.events[0].type).toBe(ClientEventType.TRADE_SUBMITTED);
    });

    it('should include real command events in aiCommandResults (not empty placeholder results)', () => {
      const testGame = startNewTestGame();
      const { gameModel } = testGame;
      const aiPlayer = gameModel.modelData.players.find((p) => p.type !== PlayerType.Human)!;

      const researchCommand: AdjustResearchPercentCommand = {
        type: GameCommandType.ADJUST_RESEARCH_PERCENT,
        playerId: aiPlayer.id,
        timestamp: Date.now(),
        commandId: 'test-ai-research-command',
        metadata: { source: 'ai' },
        researchPercent: 0.5,
      };

      vi.spyOn(ComputerPlayer, 'computerTakeTurn').mockReturnValue([researchCommand]);

      const snapshotData = {
        cyclesElapsed: 0,
        newSnapshotTime: gameModel.modelData.lastSnapshotTime,
        currentCycle: gameModel.modelData.currentCycle,
      };

      const result = GameController.advanceGameClockTo(gameModel, snapshotData);

      expect(result.aiCommandResults).toHaveLength(1);
      expect(result.aiCommandResults[0].result.success).toBe(true);
      expect(result.aiCommandResults[0].result.events.length).toBeGreaterThan(0);
      expect(result.aiCommandResults[0].result.events[0].type).toBe(ClientEventType.RESEARCH_PERCENT_ADJUSTED);
    });
  });

  describe('resolvePlanetaryConflicts()', () => {
    let gameModel: GameModelData;
    let attackingPlayer: PlayerData;
    let defendingPlayer: PlayerData;
    let targetPlanet: PlanetData;

    beforeEach(() => {
      // Set up a basic game with two players
      const testGame = startNewTestGameWithOptions(10, 100, 2, 4, 1, 2, PlayerType.Human);
      gameModel = testGame.gameModel;
      [attackingPlayer, defendingPlayer] = gameModel.modelData.players;

      // Find a planet owned by the defending player
      targetPlanet = gameModel.modelData.planets.find((p: PlanetData) =>
        defendingPlayer.ownedPlanetIds.includes(p.id),
      )!;
    });

    it('should handle attacker winning and capturing planet', () => {
      // Set up a strong attacking fleet
      const attackingFleet = Fleet.generateFleetWithShipCount(0, 0, 0, 5, 0, 0, targetPlanet.boundingHexMidPoint);
      attackingFleet.destinationHexMidPoint = targetPlanet.boundingHexMidPoint;

      // Set up a weak defending fleet
      targetPlanet.planetaryFleet = Fleet.generateFleetWithShipCount(
        1,
        0,
        0,
        0,
        0,
        0,
        targetPlanet.boundingHexMidPoint,
      );

      // Store original owner info
      const originalOwnerId = defendingPlayer.id;
      const originalOwnerPlanetCount = defendingPlayer.ownedPlanetIds.length;

      // Execute the method
      const events = GameController.resolvePlanetaryConflicts(gameModel, attackingPlayer, [attackingFleet]);

      // Verify planet ownership changed
      expect(defendingPlayer.ownedPlanetIds).not.toContain(targetPlanet.id);
      expect(attackingPlayer.ownedPlanetIds).toContain(targetPlanet.id);

      // Verify attacking fleet was merged to planet
      expect(targetPlanet.planetaryFleet.starships.length).toBeGreaterThan(0);

      // Verify last known fleet strength was recorded for old owner
      expect(defendingPlayer.lastKnownPlanetFleetStrength[targetPlanet.id]).toBeDefined();
      expect(defendingPlayer.lastKnownPlanetFleetStrength[targetPlanet.id].lastKnownOwnerId).toBe(attackingPlayer.id);

      // Verify events were generated - now using ClientEvents
      const planetCapturedEvents = events.filter((e) => e.type === 'PLANET_CAPTURED');
      const planetLostEvents = events.filter((e) => e.type === 'PLANET_LOST');

      expect(planetCapturedEvents.length).toBe(1);
      expect(planetLostEvents.length).toBe(1);
      expect(planetCapturedEvents[0].affectedPlayerIds).toContain(attackingPlayer.id);
      expect(planetLostEvents[0].affectedPlayerIds).toContain(defendingPlayer.id);
    });

    it('should handle attacker losing and defender keeping planet', () => {
      // Set up a weak attacking fleet
      const attackingFleet = Fleet.generateFleetWithShipCount(0, 1, 0, 0, 0, 0, targetPlanet.boundingHexMidPoint);
      attackingFleet.destinationHexMidPoint = targetPlanet.boundingHexMidPoint;

      // Set up a strong defending fleet
      targetPlanet.planetaryFleet = Fleet.generateFleetWithShipCount(
        5,
        0,
        0,
        0,
        0,
        0,
        targetPlanet.boundingHexMidPoint,
      );

      // Store original fleet strength for comparison
      const originalDefenderFleetSize = targetPlanet.planetaryFleet.starships.length;

      // Execute the method
      const events = GameController.resolvePlanetaryConflicts(gameModel, attackingPlayer, [attackingFleet]);

      // Verify planet ownership remained the same
      expect(defendingPlayer.ownedPlanetIds).toContain(targetPlanet.id);
      expect(attackingPlayer.ownedPlanetIds).not.toContain(targetPlanet.id);

      // Verify planet was marked as explored by attacker
      expect(attackingPlayer.knownPlanetIds).toContain(targetPlanet.id);

      // Verify events were generated - now using ClientEvents
      const FleetAttackFailedEvents = events.filter((e) => e.type === 'FLEET_ATTACK_FAILED');
      const defenseSuccessEvents = events.filter((e) => e.type === 'FLEET_DEFENSE_SUCCESS');

      expect(FleetAttackFailedEvents.length).toBe(1);
      expect(defenseSuccessEvents.length).toBe(1);
      expect(FleetAttackFailedEvents[0].affectedPlayerIds).toContain(attackingPlayer.id);
      expect(defenseSuccessEvents[0].affectedPlayerIds).toContain(defendingPlayer.id);
    });

    it('should handle attack on unowned planet', () => {
      // Find an unowned planet
      const unownedPlanet = gameModel.modelData.planets.find(
        (p: PlanetData) =>
          !gameModel.modelData.players.some((player: PlayerData) => player.ownedPlanetIds.includes(p.id)),
      );

      // Skip test if no unowned planet is available
      if (!unownedPlanet) {
        return;
      }

      // Store initial state
      const initialAttackerPlanetCount = attackingPlayer.ownedPlanetIds.length;

      // Set up attacking fleet
      const attackingFleet = Fleet.generateFleetWithShipCount(0, 2, 0, 0, 0, 0, unownedPlanet.boundingHexMidPoint);
      attackingFleet.destinationHexMidPoint = unownedPlanet.boundingHexMidPoint;

      // Execute the method
      const events = GameController.resolvePlanetaryConflicts(gameModel, attackingPlayer, [attackingFleet]);

      // Verify planet was captured by attacker (planet count should increase)
      expect(attackingPlayer.ownedPlanetIds.length).toBe(initialAttackerPlanetCount + 1);
      expect(attackingPlayer.ownedPlanetIds).toContain(unownedPlanet.id);

      // Verify attacking fleet was merged to planet
      expect(unownedPlanet.planetaryFleet.starships.length).toBeGreaterThan(0);

      // Verify events were generated - now using ClientEvents
      const planetCapturedEvents = events.filter((e) => e.type === 'PLANET_CAPTURED');
      expect(planetCapturedEvents.length).toBe(1);
    });

    it('should handle resource looting when planet is captured', () => {
      // Set up attacking fleet that will win
      const attackingFleet = Fleet.generateFleetWithShipCount(0, 0, 0, 10, 0, 0, targetPlanet.boundingHexMidPoint);
      attackingFleet.destinationHexMidPoint = targetPlanet.boundingHexMidPoint;

      // Set up planet with resources
      targetPlanet.resources = {
        food: 100,
        energy: 50,
        research: 25,
        ore: 75,
        iridium: 30,
        production: 60,
      };

      // Weak defending fleet
      targetPlanet.planetaryFleet = Fleet.generateFleetWithShipCount(
        1,
        0,
        0,
        0,
        0,
        0,
        targetPlanet.boundingHexMidPoint,
      );

      // Execute the method
      const events = GameController.resolvePlanetaryConflicts(gameModel, attackingPlayer, [attackingFleet]);

      // Verify events were generated - now using ClientEvents
      const planetCapturedEvents = events.filter((e) => e.type === 'PLANET_CAPTURED');
      expect(planetCapturedEvents.length).toBe(1);

      // Note: Resource looting info is no longer in event data
      // It's handled internally during planet capture
    });

    it('should record correct fleet strength in last known data after conquest', () => {
      // Set up attacking fleet with specific composition
      const attackingFleet = Fleet.generateFleetWithShipCount(0, 2, 1, 3, 0, 0, targetPlanet.boundingHexMidPoint);
      attackingFleet.destinationHexMidPoint = targetPlanet.boundingHexMidPoint;

      // Set up weak defending fleet that will be destroyed
      targetPlanet.planetaryFleet = Fleet.generateFleetWithShipCount(
        1,
        0,
        0,
        0,
        0,
        0,
        targetPlanet.boundingHexMidPoint,
      );

      // Execute the method
      GameController.resolvePlanetaryConflicts(gameModel, attackingPlayer, [attackingFleet]);

      // Check that the last known fleet strength shows the conquering fleet
      const lastKnownFleet = defendingPlayer.lastKnownPlanetFleetStrength[targetPlanet.id];
      expect(lastKnownFleet).toBeDefined();

      // The last known fleet should show ships from the attacking fleet (some may have been lost in battle)
      const fleetCounts = Fleet.countStarshipsByType(lastKnownFleet.fleetData);
      expect(fleetCounts.scouts + fleetCounts.destroyers + fleetCounts.cruisers).toBeGreaterThan(0);

      // Verify the owner is correctly recorded
      expect(lastKnownFleet.lastKnownOwnerId).toBe(attackingPlayer.id);
      expect(lastKnownFleet.cycleLastExplored).toBe(gameModel.modelData.currentCycle);
    });

    it('should handle multiple fleets attacking same planet', () => {
      // Set up multiple attacking fleets
      const attackingFleet1 = Fleet.generateFleetWithShipCount(0, 2, 0, 0, 0, 0, targetPlanet.boundingHexMidPoint);
      const attackingFleet2 = Fleet.generateFleetWithShipCount(0, 0, 1, 0, 0, 0, targetPlanet.boundingHexMidPoint);

      attackingFleet1.destinationHexMidPoint = targetPlanet.boundingHexMidPoint;
      attackingFleet2.destinationHexMidPoint = targetPlanet.boundingHexMidPoint;

      // Set up defending fleet
      targetPlanet.planetaryFleet = Fleet.generateFleetWithShipCount(
        2,
        0,
        0,
        0,
        0,
        0,
        targetPlanet.boundingHexMidPoint,
      );

      // Execute the method with multiple fleets
      const events = GameController.resolvePlanetaryConflicts(gameModel, attackingPlayer, [
        attackingFleet1,
        attackingFleet2,
      ]);

      // Verify both fleets were processed (planet should be captured or events generated)
      expect(events.length).toBeGreaterThan(0);

      // Should have handled both fleet conflicts - now using ClientEvent types
      const conflictEvents = events.filter(
        (e) =>
          e.type === 'PLANET_CAPTURED' ||
          e.type === 'FLEET_ATTACK_FAILED' ||
          e.type === 'FLEET_DEFENSE_SUCCESS' ||
          e.type === 'PLANET_LOST',
      );
      expect(conflictEvents.length).toBeGreaterThanOrEqual(2); // At least one event per fleet
    });
  });
});
