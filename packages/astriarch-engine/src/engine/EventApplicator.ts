/**
 * Event Applicator
 *
 * Applies client events to a client model.
 * This runs on BOTH server (for validation) and client (when event received).
 *
 * The engine deterministically handles how to mutate state based on minimal event data.
 */

import { ClientModelData } from '../model/clientModel';
import { TradeData, TradeType, TradingCenterResourceType } from '../model/tradingCenter';
import { calculateFleetCompositionHash } from '../utils/stateChecksum';
import { CombatResultDiff } from '../model/battle';
import { FleetData } from '../model/fleet';
import { PlanetData } from '../model/planet';
import { Planet } from './planet';
import { Fleet } from './fleet';
import {
  ClientEvent,
  ClientEventType,
  ProductionItemQueuedEvent,
  ProductionItemRemovedEvent,
  FleetLaunchedEvent,
  PlanetWorkerAssignmentsUpdatedEvent,
  PlanetOptionsUpdatedEvent,
  WaypointSetEvent,
  WaypointClearedEvent,
  ResearchPercentAdjustedEvent,
  ResearchQueuedEvent,
  ResearchCancelledEvent,
  TradeSubmittedEvent,
  TradeCancelledEvent,
  TradesProcessedEvent,
  PlanetCapturedEvent,
  PlanetLostEvent,
  FleetAttackFailedEvent,
  FleetDefenseSuccessEvent,
  ResearchStolenEvent,
} from './GameCommands';
import { Grid } from './grid';
import { Player } from './player';
import { GameModel } from './gameModel';
import { TradingCenter } from './tradingCenter';
import { Research } from './research';

/**
 * Apply client events to a client model
 * This mutates the client model in place
 */
export class EventApplicator {
  public static applyEvent(clientModel: ClientModelData, event: ClientEvent, grid: Grid): void {
    switch (event.type) {
      case ClientEventType.PRODUCTION_ITEM_QUEUED:
        this.applyProductionItemQueued(clientModel, event as ProductionItemQueuedEvent, grid);
        break;

      case ClientEventType.PRODUCTION_ITEM_REMOVED:
        this.applyProductionItemRemoved(clientModel, event as ProductionItemRemovedEvent);
        break;

      case ClientEventType.FLEET_LAUNCHED:
        this.applyFleetLaunched(clientModel, event as FleetLaunchedEvent, grid);
        break;

      case ClientEventType.PLANET_WORKER_ASSIGNMENTS_UPDATED:
        this.applyPlanetWorkerAssignmentsUpdated(clientModel, event as PlanetWorkerAssignmentsUpdatedEvent);
        break;

      case ClientEventType.PLANET_OPTIONS_UPDATED:
        this.applyPlanetOptionsUpdated(clientModel, event as PlanetOptionsUpdatedEvent);
        break;

      case ClientEventType.WAYPOINT_SET:
        this.applyWaypointSet(clientModel, event as WaypointSetEvent);
        break;

      case ClientEventType.WAYPOINT_CLEARED:
        this.applyWaypointCleared(clientModel, event as WaypointClearedEvent);
        break;

      case ClientEventType.RESEARCH_PERCENT_ADJUSTED:
        this.applyResearchPercentAdjusted(clientModel, event as ResearchPercentAdjustedEvent);
        break;

      case ClientEventType.RESEARCH_QUEUED:
        this.applyResearchQueued(clientModel, event as ResearchQueuedEvent);
        break;

      case ClientEventType.RESEARCH_CANCELLED:
        this.applyResearchCancelled(clientModel, event as ResearchCancelledEvent);
        break;

      case ClientEventType.TRADE_SUBMITTED:
        this.applyTradeSubmitted(clientModel, event as TradeSubmittedEvent);
        break;

      case ClientEventType.TRADE_CANCELLED:
        this.applyTradeCancelled(clientModel, event as TradeCancelledEvent);
        break;

      case ClientEventType.TRADES_PROCESSED:
        this.applyTradesProcessed(clientModel, event as TradesProcessedEvent, grid);
        break;

      case ClientEventType.PLANET_CAPTURED:
        this.applyPlanetCaptured(clientModel, event as PlanetCapturedEvent);
        break;

      case ClientEventType.PLANET_LOST:
        this.applyPlanetLost(clientModel, event as PlanetLostEvent);
        break;

      case ClientEventType.FLEET_ATTACK_FAILED:
        this.applyFleetAttackFailed(clientModel, event as FleetAttackFailedEvent);
        break;
      case ClientEventType.FLEET_DEFENSE_SUCCESS:
        this.applyFleetDefenseSuccess(clientModel, event as FleetDefenseSuccessEvent);
        break;

      case ClientEventType.RESEARCH_STOLEN:
        this.applyResearchStolen(clientModel, event as ResearchStolenEvent);
        break;

      default:
        console.warn(`Unhandled client event type: ${event.type}`);
    }
  }

  private static applyProductionItemQueued(
    clientModel: ClientModelData,
    event: ProductionItemQueuedEvent,
    grid: Grid,
  ): void {
    const { planetId, productionItem, playerResources, serverCycle } = event.data;

    const planet = clientModel.mainPlayerOwnedPlanets[planetId];
    if (!planet) {
      console.warn(`Planet ${planetId} not found in player's owned planets in applyProductionItemQueued`);
      return;
    }

    // Log cycle information for debugging clock drift
    const clientCycle = clientModel.currentCycle;
    const cycleDrift = clientCycle - serverCycle;
    console.log(`Production item queued on planet ${planetId}`);
    console.log(`  Server cycle: ${serverCycle}, Client cycle: ${clientCycle}, Drift: ${cycleDrift.toFixed(4)} cycles`);
    console.log(`  Player resources from server event:`, playerResources);

    Planet.enqueueProductionItemAndSpendResources(
      grid,
      clientModel.mainPlayer,
      clientModel.mainPlayerOwnedPlanets,
      planet,
      productionItem,
    );

    const totalResources = Player.getTotalResourceAmount(clientModel.mainPlayer, clientModel.mainPlayerOwnedPlanets);
    console.log(`  Total player resources on client after production item queued:`, totalResources);

    // Calculate and log the resource drift
    const resourceDrift = {
      food: totalResources.food - playerResources.food,
      energy: totalResources.energy - playerResources.energy,
      ore: totalResources.ore - playerResources.ore,
      iridium: totalResources.iridium - playerResources.iridium,
    };
    console.log(`  Resource drift (client - server):`, resourceDrift);
  }

  private static applyProductionItemRemoved(clientModel: ClientModelData, event: ProductionItemRemovedEvent): void {
    const { planetId, itemIndex } = event.data;

    const planet = clientModel.mainPlayerOwnedPlanets[planetId];
    if (!planet) {
      console.warn(`Planet ${planetId} not found in player's owned planets in applyProductionItemRemoved`);
      return;
    }

    // Use engine method to remove item and handle refund - same pattern as server
    Planet.removeBuildQueueItemForRefund(planet, itemIndex);
  }

  private static applyFleetLaunched(clientModel: ClientModelData, event: FleetLaunchedEvent, grid: Grid): void {
    const { fleetId, fromPlanetId, toPlanetId, shipIds, launchCycle } = event.data;

    const planet = clientModel.mainPlayerOwnedPlanets[fromPlanetId];
    if (!planet) {
      console.warn(`Planet ${fromPlanetId} not found in player's owned planets in applyFleetLaunched`);
      return;
    }

    const destPlanet = clientModel.clientPlanets.find((p) => p.id === toPlanetId);
    if (!destPlanet) {
      console.warn(`Destination planet ${toPlanetId} not found`);
      return;
    }

    // Check if this fleet was already launched optimistically by matching fleet ID. Until the
    // client's next tick it is still in the source planet's outgoing fleets.
    const existingFleet =
      clientModel.mainPlayer.fleetsInTransit.find((fleet) => fleet.id === fleetId) ??
      planet.outgoingFleets.find((fleet) => fleet.id === fleetId);

    if (existingFleet) {
      // Fleet exists from optimistic update - move it to the server's timing
      console.log(
        `Syncing optimistically-launched fleet ${fleetId} to server timing (from planet ${fromPlanetId} to ${toPlanetId})`,
      );
      Fleet.setDestination(existingFleet, grid, planet.boundingHexMidPoint, destPlanet.boundingHexMidPoint);
      this.advanceFleetSinceLaunch(clientModel, existingFleet, launchCycle);
    } else {
      // Fleet not in transit — either it was never optimistically launched (non-host player),
      // or it was optimistically launched and already arrived at its destination.
      // Verify the ships still exist on the source planet before attempting to re-launch.
      const allShipIds = [...shipIds.scouts, ...shipIds.destroyers, ...shipIds.cruisers, ...shipIds.battleships];
      const existingShipIds = new Set(planet.planetaryFleet.starships.map((s) => s.id));
      const missingShips = allShipIds.filter((id) => !existingShipIds.has(id));

      if (missingShips.length > 0) {
        // Ships already moved (fleet was optimistically launched and already arrived/merged).
        // This is expected when the server FLEET_LAUNCHED event arrives after the client's
        // game loop already landed the fleet at its destination. Safe to skip.
        console.warn(
          `Fleet ${fleetId} not in transit and ${missingShips.length}/${allShipIds.length} ships missing from source planet ${fromPlanetId} — fleet likely already arrived. Skipping re-launch.`,
        );
        return;
      }

      // Ships are still on the source planet — normal application (e.g., non-host receiving another player's fleet event)
      const launched = Fleet.launchFleetToPlanet(planet, destPlanet, grid, shipIds, clientModel.mainPlayer, fleetId);
      this.advanceFleetSinceLaunch(clientModel, launched, launchCycle);
      console.log(
        `Fleet ${fleetId} launched from planet ${fromPlanetId} to ${toPlanetId} with ${allShipIds.length} ships`,
        shipIds,
      );
    }
  }

  /**
   * Moves a fleet that was just set at the start of its route to where the server's timing puts
   * it: as far along as the client's cycle is past `launchCycle`, the cycle the server launched it
   * at. The server launches at the command's client cycle when that is within its tolerance
   * (CLIENT_CYCLE_TOLERANCE_MS in the backend), so an optimistic fleet usually stays exactly
   * where it was. When the server launched after the
   * client's cycle (the command carries the cycle of the client's last tick, and the event can
   * arrive before the next one), the fleet is set that much short of the start, so the client's
   * next ticks bring it to the start exactly at `launchCycle`. Otherwise the client would be
   * ahead of the server, reach the planet first, and ask for a resolution the server can't give
   * yet. Without `launchCycle` (an older server) the fleet stays at the start.
   */
  private static advanceFleetSinceLaunch(
    clientModel: ClientModelData,
    fleet: FleetData | undefined,
    launchCycle: number | undefined,
  ): void {
    if (!fleet || launchCycle === undefined || !Number.isFinite(launchCycle)) return;
    // Negative: the server launched after the client's cycle, so the fleet starts further out
    Fleet.advanceSinceLaunch(fleet, clientModel.mainPlayer, clientModel.currentCycle - launchCycle);
  }

  private static applyPlanetWorkerAssignmentsUpdated(
    clientModel: ClientModelData,
    event: PlanetWorkerAssignmentsUpdatedEvent,
  ): void {
    const { planetId, workers } = event.data;

    const planet = clientModel.mainPlayerOwnedPlanets[planetId];
    if (!planet) {
      console.warn(`Planet ${planetId} not found in player's owned planets in applyPlanetWorkerAssignmentsUpdated`);
      return;
    }

    // Calculate diffs from current state to target state
    const current = Planet.countPopulationWorkerTypes(planet);
    const farmerDiff = workers.farmers - current.farmers;
    const minerDiff = workers.miners - current.miners;
    const builderDiff = workers.builders - current.builders;

    // Use engine method to apply worker reassignments
    Planet.updatePopulationWorkerTypes(planet, clientModel.mainPlayer, farmerDiff, minerDiff, builderDiff);

    console.log(
      `Worker assignments updated for planet ${planetId}: ${workers.farmers}F/${workers.miners}M/${workers.builders}B`,
    );
  }

  private static applyWaypointSet(clientModel: ClientModelData, event: WaypointSetEvent): void {
    const { planetId, waypointPlanetId } = event.data;

    const planet = clientModel.mainPlayerOwnedPlanets[planetId];
    const waypointPlanet = clientModel.clientPlanets.find((p) => p.id === waypointPlanetId);

    if (planet && waypointPlanet) {
      planet.waypointBoundingHexMidPoint = waypointPlanet.boundingHexMidPoint;
    }
  }

  private static applyWaypointCleared(clientModel: ClientModelData, event: WaypointClearedEvent): void {
    const { planetId } = event.data;

    const planet = clientModel.mainPlayerOwnedPlanets[planetId];
    if (planet) {
      planet.waypointBoundingHexMidPoint = null;
    }
  }

  private static applyResearchPercentAdjusted(clientModel: ClientModelData, event: ResearchPercentAdjustedEvent): void {
    const { researchPercent } = event.data;
    clientModel.mainPlayer.research.researchPercent = researchPercent;
  }

  private static applyResearchQueued(clientModel: ClientModelData, event: ResearchQueuedEvent): void {
    const { researchType } = event.data;
    clientModel.mainPlayer.research.researchTypeInQueue = researchType;
  }

  private static applyResearchCancelled(clientModel: ClientModelData, event: ResearchCancelledEvent): void {
    // Clear research queue
    clientModel.mainPlayer.research.researchTypeInQueue = null;

    // Unused but kept for consistency
    void event;
  }

  private static applyTradeSubmitted(clientModel: ClientModelData, event: TradeSubmittedEvent): void {
    const { tradeId, planetId, resourceType, amount, action } = event.data;

    // Map resource type string to enum
    const resourceTypeMap: Record<string, TradingCenterResourceType> = {
      food: TradingCenterResourceType.FOOD,
      ore: TradingCenterResourceType.ORE,
      iridium: TradingCenterResourceType.IRIDIUM,
    };

    // Create trade with server-provided ID
    const trade: TradeData = {
      id: tradeId,
      playerId: clientModel.mainPlayer.id,
      planetId,
      tradeType: action === 'buy' ? TradeType.BUY : TradeType.SELL,
      resourceType: resourceTypeMap[resourceType] || TradingCenterResourceType.FOOD,
      amount,
      submittedAt: Date.now(), // Approximate, server has authoritative timestamp
      executeAfter: Date.now() + 5000, // Approximate 5s delay
    };

    clientModel.clientTradingCenter.mainPlayerTrades.push(trade);
  }

  private static applyTradeCancelled(clientModel: ClientModelData, event: TradeCancelledEvent): void {
    const { tradeId } = event.data;

    // Remove the trade from the client's trading center
    const index = clientModel.clientTradingCenter.mainPlayerTrades.findIndex((t) => t.id === tradeId);
    if (index >= 0) {
      clientModel.clientTradingCenter.mainPlayerTrades.splice(index, 1);
    }

    // Resources refunded server-side, will sync on next update
  }

  private static applyPlanetOptionsUpdated(clientModel: ClientModelData, event: PlanetOptionsUpdatedEvent): void {
    const { planetId, buildLastStarship } = event.data;

    const planet = clientModel.mainPlayerOwnedPlanets[planetId];
    if (!planet) {
      console.warn(`Planet ${planetId} not found in player's owned planets in applyPlanetOptionsUpdated`);
      return;
    }

    planet.buildLastStarship = buildLastStarship;
    console.log(`Planet ${planetId} options updated: buildLastStarship=${buildLastStarship}`);
  }

  // SERVER-ONLY EVENT APPLICATORS
  // These handle state mutations that the client doesn't compute locally

  private static applyTradesProcessed(clientModel: ClientModelData, event: TradesProcessedEvent, grid: Grid): void {
    const { tradesProcessed } = event.data;

    for (const tradeInfo of tradesProcessed) {
      const { tradeId, planetId, executedStatus } = tradeInfo;
      // Remove the trade from the client's trading center
      const tradeIndex = clientModel.clientTradingCenter.mainPlayerTrades.findIndex((t) => t.id === tradeId);
      if (tradeIndex < 0) {
        console.warn(
          `   ❌ Trade ${tradeInfo.tradeId} not found in player's trades (${clientModel.clientTradingCenter.mainPlayerTrades.length} trades in list)`,
        );
        // Continue processing other trades instead of returning
      } else {
        clientModel.clientTradingCenter.mainPlayerTrades.splice(tradeIndex, 1);
      }

      TradingCenter.completeTradeExecutionForClientPlayer(clientModel, grid, planetId, executedStatus);
    }
  }

  private static applyPlanetCaptured(clientModel: ClientModelData, event: PlanetCapturedEvent): void {
    const { planetId, planetData, attackingFleetId } = event.data;

    // Remove the attacking fleet from fleetsInTransit (it was kept there awaiting server confirmation)
    if (attackingFleetId !== undefined) {
      this.removeFleetFromTransit(clientModel, attackingFleetId);
    }

    // Our other fleets parked at this planet get no event of their own: the server lands a fleet
    // that arrives at a planet we already own without a battle (e.g. a second fleet arriving on the
    // same tick as the one that captured it). Land them here so none stays parked as a ghost fleet.
    this.landFleetsAwaitingConflictResolution(clientModel, planetData);

    // We captured a planet - add it to our owned planets
    // The planetData already has the merged fleet from the server
    GameModel.setPlanetOwnedByPlayer(clientModel.mainPlayer, planetId);
    clientModel.mainPlayerOwnedPlanets[planetId] = planetData;
  }

  private static applyPlanetLost(clientModel: ClientModelData, event: PlanetLostEvent): void {
    const { planetId, newOwnerId, conflictData } = event.data;

    // Fleet ids are player-scoped: attackingFleetId is the attacker's id and says nothing about our fleets.
    // The attacker's own client cleans up its fleet on PLANET_CAPTURED.

    // Remove planet from our owned planets immediately
    if (clientModel.mainPlayerOwnedPlanets[planetId]) {
      delete clientModel.mainPlayerOwnedPlanets[planetId];
      console.log(`Lost planet ${planetId} to player ${newOwnerId}`);
    }
    // also remove from mainPlayer's ownedPlanetIds
    clientModel.mainPlayer.ownedPlanetIds = clientModel.mainPlayer.ownedPlanetIds.filter((id) => id !== planetId);

    // Set planet as explored with the winning fleet's information so we know who captured it
    // and what fleet strength they had at the time of capture
    Player.setPlanetExploredForClientModel(
      clientModel.mainPlayer,
      planetId,
      conflictData.winningFleet!,
      clientModel.currentCycle,
      newOwnerId,
      clientModel,
      event.data.planetType,
    );
  }

  private static applyFleetAttackFailed(clientModel: ClientModelData, event: FleetAttackFailedEvent): void {
    const { planetId, conflictData, defenderId, attackingFleetId } = event.data;

    // Remove the attacking fleet from fleetsInTransit (it was kept there awaiting server confirmation)
    if (attackingFleetId !== undefined) {
      this.removeFleetFromTransit(clientModel, attackingFleetId);
    }

    // Set planet as explored with last known fleet strength
    Player.setPlanetExploredForClientModel(
      clientModel.mainPlayer,
      planetId,
      conflictData.winningFleet!,
      clientModel.currentCycle,
      defenderId,
      clientModel,
      event.data.planetType,
    );
  }

  private static applyFleetDefenseSuccess(clientModel: ClientModelData, event: FleetDefenseSuccessEvent): void {
    const { planetId, conflictData } = event.data;

    const planet = clientModel.mainPlayerOwnedPlanets[planetId];
    if (!planet) {
      console.warn(`Planet ${planetId} not found in player's owned planets in applyFleetDefenseSuccess`);
      return;
    }

    // Apply combat diff to the planetary fleet instead of replacing it
    // This preserves any ships produced between combat resolution and event delivery
    if (conflictData.combatResultDiff) {
      this.applyCombatDiff(planet.planetaryFleet, conflictData.combatResultDiff);
    } else {
      console.warn(`No combat result diff provided in FLEET_DEFENSE_SUCCESS event for planet ${planetId}`);
    }
  }

  private static applyResearchStolen(clientModel: ClientModelData, event: ResearchStolenEvent): void {
    const { wasVictim, researchType, researchPointsStolen } = event.data;

    // If the main player was the victim, this is notification-only (no state changes needed)
    if (wasVictim) {
      return;
    }

    // Main player stole research - update their local research state
    const researchProgress = clientModel.mainPlayer.research.researchProgressByType[researchType];
    if (!researchProgress) {
      console.warn(`Research type ${researchType} not found in main player's research`);
      return;
    }

    // Apply the stolen research points using the same method the server uses
    // This will automatically advance the level and update research data
    const result = Research.setResearchPointsCompleted(
      researchProgress,
      researchProgress.researchPointsCompleted + researchPointsStolen,
    );

    console.log(
      `Research stolen: ${researchType} advanced by ${result.levelIncrease} level(s) to level ${researchProgress.currentResearchLevel + 1} (+${researchPointsStolen} points)`,
    );
  }

  /**
   * Apply a combat result diff to a fleet, modifying it in place
   * @param fleet The fleet to modify
   * @param diff The combat result diff to apply
   */
  private static applyCombatDiff(fleet: FleetData, diff: CombatResultDiff): void {
    // Remove destroyed ships
    if (diff.shipsDestroyed.length > 0) {
      const destroyedSet = new Set(diff.shipsDestroyed);
      fleet.starships = fleet.starships.filter((ship) => !destroyedSet.has(ship.id));
    }

    // Apply damage to surviving ships
    if (diff.shipsDamaged.length > 0) {
      const damageMap = new Map(diff.shipsDamaged.map((d) => [d.id, d.damage]));
      for (const ship of fleet.starships) {
        const damage = damageMap.get(ship.id);
        if (damage !== undefined) {
          ship.health = Math.max(0, ship.health - damage);
        }
      }
    }

    // Apply experience gains (future feature)
    if (diff.shipsExperienceGained.length > 0) {
      const experienceMap = new Map(diff.shipsExperienceGained.map((e) => [e.id, e.experience]));
      for (const ship of fleet.starships) {
        const experience = experienceMap.get(ship.id);
        if (experience !== undefined) {
          ship.experienceAmount += experience;
        }
      }
    }

    // Recalculate fleet hash after applying changes
    const shipIds = fleet.starships.map((s) => s.id);
    fleet.compositionHash = calculateFleetCompositionHash(shipIds);
  }

  /**
   * Remove a fleet from the player's fleetsInTransit by fleet ID.
   * Called when the server confirms conflict resolution (PLANET_CAPTURED, FLEET_ATTACK_FAILED, etc.)
   * so the fleet that was kept in transit awaiting confirmation can be cleaned up.
   */
  /**
   * Removes the main player's fleets awaiting conflict resolution at `planet` from fleetsInTransit
   * and lands them on it. Ships the server already merged into the planet's fleet are not added
   * again; ships it has not (the server's fleet arrives on a later tick) are, as the server will
   * land them without an event.
   */
  private static landFleetsAwaitingConflictResolution(clientModel: ClientModelData, planet: PlanetData): void {
    const { mainPlayer } = clientModel;
    const landedShipIds = new Set(planet.planetaryFleet.starships.map((s) => s.id));
    let shipsAdded = false;
    mainPlayer.fleetsInTransit = mainPlayer.fleetsInTransit.filter((f) => {
      if (
        !f.awaitingConflictResolution ||
        !f.destinationHexMidPoint ||
        !Grid.pointsAreEqual(f.destinationHexMidPoint, planet.boundingHexMidPoint)
      ) {
        return true;
      }
      const newShips = f.starships.filter((s) => !landedShipIds.has(s.id));
      if (newShips.length) {
        planet.planetaryFleet.starships.push(...newShips);
        shipsAdded = true;
      }
      return false;
    });
    if (shipsAdded) {
      Fleet.recalculateFleetCompositionHash(planet.planetaryFleet);
    }
  }

  private static removeFleetFromTransit(clientModel: ClientModelData, fleetId: number): void {
    const index = clientModel.mainPlayer.fleetsInTransit.findIndex((f) => f.id === fleetId);
    if (index >= 0) {
      clientModel.mainPlayer.fleetsInTransit.splice(index, 1);
    }
  }
}
