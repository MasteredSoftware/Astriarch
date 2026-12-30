import { describe, it, expect } from 'vitest';
import { FleetData } from '../model/fleet';
import { startNewTestGame } from '../test/testUtils';
import { ClientGameModel } from './clientGameModel';
import { EventApplicator } from './EventApplicator';
import { Fleet } from './fleet';
import { GameController } from './gameController';
import { ClientEvent, ClientEventType } from './GameCommands';

describe('EventApplicator FLEET_DEFENSE_SUCCESS', () => {
  it("leaves the client's ships with the server's health and experience when ships level up", () => {
    const { gameModel } = startNewTestGame();
    const defender = gameModel.modelData.players[0];
    const planet = gameModel.modelData.planets.find((p) => p.id === defender.ownedPlanetIds[0])!;
    planet.planetaryFleet = Fleet.generateFleetWithShipCount(0, 3, 0, 0, 0, 0, planet.boundingHexMidPoint);
    const [untouched, damaged] = planet.planetaryFleet.starships;

    const client = ClientGameModel.constructClientGameModel(structuredClone(gameModel.modelData), defender.id);
    const clientPlanet = client.mainPlayerOwnedPlanets[planet.id];

    // The battle on the server: one ship levels up untouched, one levels up after losing 1 health
    const before: FleetData = Fleet.cloneFleet(planet.planetaryFleet);
    Fleet.damageStarship(undefined, damaged, 1);
    Fleet.addExperience(untouched, 2);
    Fleet.addExperience(damaged, 2);
    const combatResultDiff = GameController.buildCombatResultDiff(before, planet.planetaryFleet);
    expect(combatResultDiff.shipsDamaged).toEqual([{ id: damaged.id, damage: 1 }]);

    const event = {
      type: ClientEventType.FLEET_DEFENSE_SUCCESS,
      affectedPlayerIds: [defender.id],
      data: { planetId: planet.id, planetName: planet.name, conflictData: { combatResultDiff } },
    } as unknown as ClientEvent;
    EventApplicator.applyEvent(client, event, gameModel.grid);

    expect(clientPlanet.planetaryFleet.starships).toEqual(planet.planetaryFleet.starships);
  });
});
