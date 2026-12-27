import { describe, it, expect, beforeEach } from 'vitest';
import { ClientModelData } from '../model/clientModel';
import { FleetData } from '../model/fleet';
import { GameModelData } from './gameModel';
import { PlanetData } from '../model/planet';
import { PlayerData } from '../model/player';
import { startNewTestGame } from '../test/testUtils';
import { ClientGameModel } from './clientGameModel';
import { EventApplicator } from './EventApplicator';
import { Fleet } from './fleet';
import { GameController } from './gameController';
import { ClientEvent, ClientEventType, PlanetCapturedEvent } from './GameCommands';
import { Grid } from './grid';
import { Player } from './player';
import { calculateFleetCompositionHash } from '../utils/stateChecksum';

const PLAYER_ID = 'me';

let gameModel: GameModelData;
let grid: Grid;
let serverPlayer: PlayerData;
let homePlanet: PlanetData;
let targetPlanet: PlanetData;

/** A fleet of `cruisers` cruisers one step from `targetPlanet`, so it arrives on the next tick. */
function fleetArrivingAtTarget(id: number, cruisers: number): FleetData {
  const fleet = Fleet.generateFleetWithShipCount(0, 0, 0, cruisers, 0, 0, homePlanet.boundingHexMidPoint);
  fleet.id = id;
  fleet.travelingFromHexMidPoint = homePlanet.boundingHexMidPoint;
  fleet.destinationHexMidPoint = targetPlanet.boundingHexMidPoint;
  fleet.totalTravelDistance = 1;
  fleet.parsecsToDestination = 0.0001;
  Fleet.recalculateFleetCompositionHash(fleet);
  return fleet;
}

/** Moves the main player's fleets on `model` as a game tick does; returns the fleets that arrived at unowned planets. */
function tick(model: ClientModelData): FleetData[] {
  return Player.moveShips({ clientModel: model, cyclesElapsed: 1, currentCycle: model.currentCycle + 1, grid });
}

/** Every starship id the client sees, across its owned planets and its fleets in transit. */
function allClientShipIds(client: ClientModelData): string[] {
  return [
    ...Object.values(client.mainPlayerOwnedPlanets).flatMap((p) => [
      ...p.planetaryFleet.starships,
      ...p.outgoingFleets.flatMap((f) => f.starships),
    ]),
    ...client.mainPlayer.fleetsInTransit.flatMap((f) => f.starships),
  ].map((s) => s.id);
}

describe('EventApplicator PLANET_CAPTURED with several fleets arriving', () => {
  let client: ClientModelData;
  let fleetA: FleetData;
  let fleetB: FleetData;

  beforeEach(() => {
    const testGameData = startNewTestGame();
    gameModel = testGameData.gameModel;
    grid = gameModel.grid;
    serverPlayer = gameModel.modelData.players.find((p) => p.id === PLAYER_ID)!;
    homePlanet = gameModel.modelData.planets.find((p) => p.id === serverPlayer.homePlanetId)!;
    const ownedPlanetIds = new Set(gameModel.modelData.players.flatMap((p) => p.ownedPlanetIds));
    targetPlanet = gameModel.modelData.planets.find((p) => !ownedPlanetIds.has(p.id))!;
    // Nothing defends the target, so the first fleet to arrive always captures it.
    targetPlanet.planetaryFleet.starships = [];
    Fleet.recalculateFleetCompositionHash(targetPlanet.planetaryFleet);

    fleetA = fleetArrivingAtTarget(1, 2);
    fleetB = fleetArrivingAtTarget(2, 3);
    serverPlayer.fleetsInTransit.push(fleetA, fleetB);
    client = ClientGameModel.constructClientGameModel(structuredClone(gameModel.modelData), PLAYER_ID);

    // Both fleets reach the target on the client's tick and are parked awaiting the server.
    const parked = tick(client);
    expect(parked.map((f) => f.id).sort()).toEqual([1, 2]);
    expect(client.mainPlayer.fleetsInTransit.every((f) => f.awaitingConflictResolution)).toBe(true);
  });

  it('leaves no fleet parked and counts every ship once when both arrive on the server on the same tick', () => {
    const serverClientModel = ClientGameModel.constructClientGameModel(gameModel.modelData, PLAYER_ID);
    const arriving = tick(serverClientModel);
    const events = GameController.resolvePlanetaryConflicts(gameModel, serverPlayer, arriving);

    // The first fleet captures; the second is merged without an event of its own.
    expect(events.filter((e) => e.type === ClientEventType.PLANET_CAPTURED)).toHaveLength(1);
    expect(targetPlanet.planetaryFleet.starships).toHaveLength(5);

    // Events reach the client serialized, after the whole tick has resolved.
    for (const event of structuredClone(events) as ClientEvent[]) {
      if (event.affectedPlayerIds.includes(PLAYER_ID)) {
        EventApplicator.applyEvent(client, event, grid);
      }
    }

    expect(client.mainPlayer.fleetsInTransit).toEqual([]);
    expect(client.mainPlayerOwnedPlanets[targetPlanet.id].planetaryFleet.starships).toHaveLength(5);
    const shipIds = allClientShipIds(client);
    const expectedIds = [...fleetA.starships, ...fleetB.starships].map((s) => s.id);
    for (const id of expectedIds) {
      expect(shipIds.filter((s) => s === id)).toHaveLength(1);
    }
  });

  it("lands a parked fleet whose ships the server's planet doesn't hold yet", () => {
    // The server has only fleet A's ships on the planet: fleet B arrives there on a later tick,
    // and lands on the planet it then owns without an event.
    const planetData = structuredClone(targetPlanet);
    planetData.planetaryFleet.starships = structuredClone(fleetA.starships);
    Fleet.recalculateFleetCompositionHash(planetData.planetaryFleet);
    const event = {
      type: ClientEventType.PLANET_CAPTURED,
      affectedPlayerIds: [PLAYER_ID],
      data: { planetId: targetPlanet.id, planetData, attackingFleetId: fleetA.id },
    } as unknown as PlanetCapturedEvent;

    EventApplicator.applyEvent(client, event, grid);

    expect(client.mainPlayer.fleetsInTransit).toEqual([]);
    const landed = client.mainPlayerOwnedPlanets[targetPlanet.id].planetaryFleet;
    expect(landed.starships.map((s) => s.id).sort()).toEqual(
      [...fleetA.starships, ...fleetB.starships].map((s) => s.id).sort(),
    );
    const rehashed = structuredClone(landed);
    Fleet.recalculateFleetCompositionHash(rehashed);
    expect(landed.compositionHash).toBe(rehashed.compositionHash);
  });

  it("matches the server's planet fleet after the server lands fleet B a tick later", () => {
    // On the server fleet B is still 1.5 steps out: it arrives on tick 2, not with fleet A on tick 1.
    fleetB.parsecsToDestination = Fleet.getSpeed(serverPlayer) * 1.5;

    // Server tick 1: only fleet A arrives and captures the planet.
    const tickOneArrivals = tick(ClientGameModel.constructClientGameModel(gameModel.modelData, PLAYER_ID));
    expect(tickOneArrivals.map((f) => f.id)).toEqual([1]);
    const events = GameController.resolvePlanetaryConflicts(gameModel, serverPlayer, tickOneArrivals);
    for (const event of structuredClone(events) as ClientEvent[]) {
      if (event.affectedPlayerIds.includes(PLAYER_ID)) {
        EventApplicator.applyEvent(client, event, grid);
      }
    }

    // Server tick 2: fleet B arrives at the planet the player now owns and lands without an event.
    const tickTwoArrivals = tick(ClientGameModel.constructClientGameModel(gameModel.modelData, PLAYER_ID));
    expect(tickTwoArrivals).toEqual([]);
    expect(serverPlayer.fleetsInTransit).toEqual([]);

    expect(client.mainPlayer.fleetsInTransit).toEqual([]);
    // The server lands fleet B without recalculating the stored hash, so compare hashes of the ship ids,
    // as the per-planet ships checksum check does.
    const sortedShipIds = (planet: PlanetData) => planet.planetaryFleet.starships.map((s) => s.id).sort();
    const clientIds = sortedShipIds(client.mainPlayerOwnedPlanets[targetPlanet.id]);
    const serverIds = sortedShipIds(targetPlanet);
    expect(clientIds).toEqual(serverIds);
    expect(serverIds).toHaveLength(5);
    expect(calculateFleetCompositionHash(clientIds)).toBe(calculateFleetCompositionHash(serverIds));
  });
});
