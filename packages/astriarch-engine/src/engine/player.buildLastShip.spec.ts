import { describe, it, expect, beforeEach } from 'vitest';
import { Player } from './player';
import { startNewTestGame } from '../test/testUtils';
import { ClientGameModel } from './clientGameModel';
import { ClientModelData } from '../model/clientModel';
import { PlanetData, PlanetImprovementType } from '../model/planet';
import { StarShipType } from '../model/fleet';

describe('Player.getEligibleBuildLastShipPlanetList', () => {
  let cgm: ClientModelData;
  let home: PlanetData;

  beforeEach(() => {
    const { gameModel } = startNewTestGame();
    const player = gameModel.modelData.players[0];
    cgm = ClientGameModel.constructClientGameModel(gameModel.modelData, player.id);
    home = cgm.mainPlayerOwnedPlanets[player.homePlanetId!];
    home.buildQueue = [];
    home.buildLastStarship = true;
    home.starshipTypeLastBuilt = StarShipType.Scout;
    home.starshipCustomShipLastBuilt = false;
    Object.assign(home.resources, { energy: 500, ore: 500, iridium: 500 });
    cgm.mainPlayer.lastTurnFoodNeededToBeShipped = 0;
  });

  const eligibleIds = () => Player.getEligibleBuildLastShipPlanetList(cgm).map((e) => e.planetId);

  it('lists a planet with the option on, an empty queue and an affordable last ship', () => {
    expect(eligibleIds()).toEqual([home.id]);
    expect(Player.getEligibleBuildLastShipPlanetList(cgm)[0].productionItem.starshipData?.type).toBe(
      StarShipType.Scout,
    );
  });

  it('skips the planet when the option is off, the queue is busy or nothing was built yet', () => {
    home.buildLastStarship = false;
    expect(eligibleIds()).toEqual([]);
    home.buildLastStarship = true;
    home.starshipTypeLastBuilt = null;
    expect(eligibleIds()).toEqual([]);
  });

  it('skips the planet when resources are insufficient', () => {
    Object.assign(home.resources, { ore: 0 });
    expect(eligibleIds()).toEqual([]);
  });

  it('skips the planet when the last ship is missing its prerequisite', () => {
    home.starshipTypeLastBuilt = StarShipType.Destroyer;
    home.builtImprovements[PlanetImprovementType.Factory] = 0;
    expect(eligibleIds()).toEqual([]);
    home.builtImprovements[PlanetImprovementType.Factory] = 1;
    expect(eligibleIds()).toEqual([home.id]);
  });
});
