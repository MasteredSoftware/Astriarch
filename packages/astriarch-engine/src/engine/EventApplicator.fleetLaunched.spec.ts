import { describe, it, expect, beforeEach } from 'vitest';
import { ClientModelData } from '../model/clientModel';
import { FleetData, StarShipType } from '../model/fleet';
import { ModelData } from '../model/model';
import { PlanetData } from '../model/planet';
import { PlayerData } from '../model/player';
import { startNewTestGame } from '../test/testUtils';
import { ClientGameModel } from './clientGameModel';
import { CommandProcessor } from './CommandProcessor';
import { EventApplicator } from './EventApplicator';
import { Fleet } from './fleet';
import { ClientEventType, FleetLaunchedEvent, GameCommandType, SendShipsCommand } from './GameCommands';
import { Grid } from './grid';
import { Player } from './player';

const PLAYER_ID = 'me';

let serverModel: ModelData;
let grid: Grid;
let serverPlayer: PlayerData;
let homePlanet: PlanetData;
let destPlanet: PlanetData;
let client: ClientModelData;
let shipId: string;

function sendCommand(fleetId: number): SendShipsCommand {
  return {
    type: GameCommandType.SEND_SHIPS,
    playerId: PLAYER_ID,
    timestamp: 0,
    commandId: `send-${fleetId}`,
    fromPlanetId: homePlanet.id,
    toPlanetId: destPlanet.id,
    fleetId,
    shipIds: { scouts: [shipId], destroyers: [], cruisers: [], battleships: [] },
  };
}

/** Advances the client model's clock by `cycles`, moving its fleets the way a game tick does. */
function tick(model: ClientModelData, cycles: number) {
  model.currentCycle += cycles;
  Player.moveShips({ clientModel: model, cyclesElapsed: cycles, currentCycle: model.currentCycle, grid });
}

function fleetById(model: ClientModelData, id: number): FleetData | undefined {
  return (
    model.mainPlayer.fleetsInTransit.find((f) => f.id === id) ??
    model.mainPlayerOwnedPlanets[homePlanet.id].outgoingFleets.find((f) => f.id === id)
  );
}

function launchedEvent(fleetId: number, launchCycle: number | undefined): FleetLaunchedEvent {
  return {
    type: ClientEventType.FLEET_LAUNCHED,
    affectedPlayerIds: [PLAYER_ID],
    data: {
      fleetId,
      fromPlanetId: homePlanet.id,
      toPlanetId: destPlanet.id,
      ...(launchCycle === undefined ? {} : { launchCycle }),
      shipIds: { scouts: [shipId], destroyers: [], cruisers: [], battleships: [] },
    },
  };
}

describe('EventApplicator FLEET_LAUNCHED timing', () => {
  let speed: number;

  beforeEach(() => {
    const testGameData = startNewTestGame();
    serverModel = testGameData.gameModel.modelData;
    grid = testGameData.gameModel.grid;
    serverPlayer = serverModel.players.find((p) => p.id === PLAYER_ID)!;
    homePlanet = serverModel.planets.find((p) => p.id === serverPlayer.homePlanetId)!;
    destPlanet = serverModel.planets.find((p) => p.id !== homePlanet.id)!;
    const ship = Fleet.generateStarship(StarShipType.Scout, undefined, homePlanet);
    homePlanet.planetaryFleet.starships.push(ship);
    Fleet.recalculateFleetCompositionHash(homePlanet.planetaryFleet);
    shipId = ship.id;
    serverModel.currentCycle = 3;
    client = ClientGameModel.constructClientGameModel(structuredClone(serverModel), PLAYER_ID);
    speed = Fleet.getSpeed(client.mainPlayer);
  });

  /** Sends the Scout optimistically at the client's cycle, then lets `cycles` pass. */
  function launchOptimistically(cycles: number): { fleetId: number; total: number; launchCycle: number } {
    const fleetId = Fleet.allocateFleetId(client.mainPlayer, client.mainPlayerOwnedPlanets);
    const launchCycle = client.currentCycle;
    expect(CommandProcessor.processCommand(client, grid, sendCommand(fleetId)).success).toBe(true);
    const total = fleetById(client, fleetId)!.totalTravelDistance!;
    tick(client, cycles);
    return { fleetId, total, launchCycle };
  }

  it('records the cycle the command was processed at', () => {
    serverModel.currentCycle = 7.25;
    const result = CommandProcessor.processCommand(serverModel, grid, sendCommand(1));
    expect(result.success).toBe(true);
    expect((result.events[0] as FleetLaunchedEvent).data.launchCycle).toBe(7.25);
  });

  describe("back-dated launch (server model, the command's client cycle accepted)", () => {
    function serverLaunch(options?: { launchCycle?: number }) {
      serverModel.currentCycle = 7.25;
      const result = CommandProcessor.processCommand(serverModel, grid, sendCommand(1), options);
      expect(result.success).toBe(true);
      const fleet = homePlanet.outgoingFleets.find((f) => f.id === 1)!;
      return {
        launchCycle: (result.events[0] as FleetLaunchedEvent).data.launchCycle,
        moved: fleet.totalTravelDistance! - fleet.parsecsToDestination!,
        serverSpeed: Fleet.getSpeed(serverPlayer),
      };
    }

    it('launches at the given cycle and moves the fleet along by the cycles since', () => {
      const { launchCycle, moved, serverSpeed } = serverLaunch({ launchCycle: 7.23 });
      expect(launchCycle).toBe(7.23);
      expect(moved).toBeCloseTo(serverSpeed * 0.02);
    });

    it('never launches later than the current cycle', () => {
      const { launchCycle, moved } = serverLaunch({ launchCycle: 7.5 });
      expect(launchCycle).toBe(7.25);
      expect(moved).toBe(0);
    });

    it.each([NaN, Infinity, -Infinity])('launches at the current cycle for a launch cycle of %s', (value) => {
      const { launchCycle, moved } = serverLaunch({ launchCycle: value });
      expect(launchCycle).toBe(7.25);
      expect(moved).toBe(0);
    });

    it('launches at the current cycle, at the start of the route, without the option', () => {
      const { launchCycle, moved } = serverLaunch();
      expect(launchCycle).toBe(7.25);
      expect(moved).toBe(0);
    });
  });

  it('keeps an optimistic fleet where it is when the server launched it at the same cycle', () => {
    const { fleetId, total, launchCycle } = launchOptimistically(0.06);
    const before = fleetById(client, fleetId)!.parsecsToDestination!;
    expect(before).toBeCloseTo(total - speed * 0.06);

    EventApplicator.applyEvent(client, launchedEvent(fleetId, launchCycle), grid);

    expect(fleetById(client, fleetId)!.parsecsToDestination).toBeCloseTo(before);
  });

  it('moves an optimistic fleet to the server launch time when the server launched later', () => {
    const { fleetId, total, launchCycle } = launchOptimistically(0.06);

    EventApplicator.applyEvent(client, launchedEvent(fleetId, launchCycle + 0.02), grid);

    expect(fleetById(client, fleetId)!.parsecsToDestination).toBeCloseTo(total - speed * 0.04);
  });

  it('holds the fleet short of the start when the server launched after the client cycle', () => {
    const { fleetId, total } = launchOptimistically(0.06);

    EventApplicator.applyEvent(client, launchedEvent(fleetId, client.currentCycle + 0.5), grid);

    expect(fleetById(client, fleetId)!.parsecsToDestination).toBeCloseTo(total + speed * 0.5);
  });

  it('follows the server timeline when the event arrives before the next client tick', () => {
    // The command carries the last tick's cycle; the server launches 0.016 cycles later and
    // its event arrives before the client's next tick
    const fleetId = Fleet.allocateFleetId(client.mainPlayer, client.mainPlayerOwnedPlanets);
    const sentAt = client.currentCycle;
    expect(CommandProcessor.processCommand(client, grid, sendCommand(fleetId)).success).toBe(true);
    const total = fleetById(client, fleetId)!.totalTravelDistance!;
    const launchCycle = sentAt + 0.016;

    EventApplicator.applyEvent(client, launchedEvent(fleetId, launchCycle), grid);
    tick(client, 0.039);

    const expected = total - speed * (client.currentCycle - launchCycle);
    expect(fleetById(client, fleetId)!.parsecsToDestination).toBeCloseTo(expected, 10);
  });

  it('puts the fleet at the start without a launch cycle (older server)', () => {
    const { fleetId, total } = launchOptimistically(0.06);

    EventApplicator.applyEvent(client, launchedEvent(fleetId, undefined), grid);

    expect(fleetById(client, fleetId)!.parsecsToDestination).toBe(total);
  });

  it('syncs a fleet still in the outgoing fleets (event before the next client tick)', () => {
    const fleetId = Fleet.allocateFleetId(client.mainPlayer, client.mainPlayerOwnedPlanets);
    expect(CommandProcessor.processCommand(client, grid, sendCommand(fleetId)).success).toBe(true);
    const outgoing = client.mainPlayerOwnedPlanets[homePlanet.id].outgoingFleets;
    expect(outgoing.map((f) => f.id)).toEqual([fleetId]);
    const total = outgoing[0].totalTravelDistance!;

    EventApplicator.applyEvent(client, launchedEvent(fleetId, client.currentCycle - 0.03), grid);

    expect(outgoing[0].parsecsToDestination).toBeCloseTo(total - speed * 0.03);
    expect(client.mainPlayer.fleetsInTransit).toHaveLength(0);
  });

  it('places a fleet it launches itself (no optimistic launch) by the cycles since launch', () => {
    EventApplicator.applyEvent(client, launchedEvent(9, client.currentCycle - 0.1), grid);

    const fleet = fleetById(client, 9)!;
    expect(fleet.parsecsToDestination).toBeCloseTo(fleet.totalTravelDistance! - speed * 0.1);
  });
});
