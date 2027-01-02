import { describe, it, expect, beforeEach } from 'vitest';
import { ClientModelData } from '../model/clientModel';
import { StarshipAdvantageData, StarShipType } from '../model/fleet';
import { ModelData } from '../model/model';
import { PlanetData, PlanetImprovementType, PlanetProductionItemData, PlanetProductionItemType } from '../model/planet';
import { PlayerData } from '../model/player';
import { ResearchType } from '../model/research';
import { startNewTestGame } from '../test/testUtils';
import { ClientGameModel } from './clientGameModel';
import { CommandProcessor } from './CommandProcessor';
import {
  CommandResultErrorCode,
  DemolishImprovementCommand,
  GameCommandType,
  QueueProductionItemCommand,
} from './GameCommands';
import { Grid } from './grid';
import { PlanetProductionItem } from './planetProductionItem';
import { Research } from './research';

const PLAYER_ID = 'me';
const DESIGN: StarshipAdvantageData = {
  advantageAgainst: StarShipType.Battleship,
  disadvantageAgainst: StarShipType.SystemDefense,
};

/** What a modified client could send: free, nearly built and already paid for */
const ALTERED: Partial<PlanetProductionItemData> = {
  energyCost: 0,
  oreCost: 0,
  iridiumCost: 0,
  baseProductionCost: 1,
  productionCostComplete: 1,
  turnsToComplete: 0,
  resourcesSpent: true,
};

describe('CommandProcessor production items', () => {
  let model: ModelData;
  let grid: Grid;
  let player: PlayerData;
  let home: PlanetData;

  beforeEach(() => {
    const { gameModel } = startNewTestGame();
    model = gameModel.modelData;
    grid = gameModel.grid;
    player = model.players.find((p) => p.id === PLAYER_ID)!;
    home = model.planets.find((p) => p.id === player.homePlanetId)!;
    home.buildQueue = [];
    home.builtImprovements[PlanetImprovementType.Factory] = 1;
    Object.assign(home.resources, { energy: 100, ore: 100, iridium: 100 });
  });

  const run = (
    type: GameCommandType.QUEUE_PRODUCTION_ITEM | GameCommandType.DEMOLISH_IMPROVEMENT,
    productionItem: PlanetProductionItemData,
    target: ModelData | ClientModelData = model,
  ) => {
    const command = { type, playerId: PLAYER_ID, timestamp: 0, commandId: 'c1', planetId: home.id, productionItem };
    // Clone, as the server gets its own copy over the socket
    return CommandProcessor.processCommand(
      target,
      grid,
      structuredClone(command) as QueueProductionItemCommand | DemolishImprovementCommand,
    );
  };
  const queue = (item: PlanetProductionItemData, target?: ModelData | ClientModelData) =>
    run(GameCommandType.QUEUE_PRODUCTION_ITEM, item, target);
  const demolish = (item: PlanetProductionItemData) => run(GameCommandType.DEMOLISH_IMPROVEMENT, item);

  const research = (type: ResearchType, data: StarshipAdvantageData, complete = true) => {
    const progress = player.research.researchProgressByType[type];
    progress.data = { ...data };
    if (complete) {
      Research.setResearchPointsCompleted(progress, Research.researchTypeIndex[type].researchLevelCosts[0]);
    }
  };

  const expectRejected = (result: ReturnType<typeof queue>, possibleDesync = false) => {
    expect(result.success).toBe(false);
    expect(result.error).toMatchObject({ code: CommandResultErrorCode.INVALID_PARAMETER, possibleDesync });
    expect(result.events).toEqual([]);
    expect(home.buildQueue).toEqual([]);
    expect(home.resources).toMatchObject({ energy: 100, ore: 100, iridium: 100 });
  };

  it('charges the real cost and ignores altered progress on an improvement', () => {
    const real = PlanetProductionItem.constructPlanetImprovement(PlanetImprovementType.Factory);

    const result = queue({ ...real, ...ALTERED });

    expect(result.success).toBe(true);
    expect(home.buildQueue).toEqual([{ ...real, resourcesSpent: true }]);
    expect(home.resources).toMatchObject({
      energy: 100 - real.energyCost,
      ore: 100 - real.oreCost,
      iridium: 100 - real.iridiumCost,
    });
    expect(result.events[0].data).toMatchObject({ productionItem: { ...real, resourcesSpent: true } });
  });

  it('rejects an item the player can only afford at the altered cost', () => {
    Object.assign(home.resources, { energy: 0, ore: 0, iridium: 0 });
    const real = PlanetProductionItem.constructPlanetImprovement(PlanetImprovementType.Factory);

    const result = queue({ ...real, ...ALTERED });

    expect(result.error?.code).toBe(CommandResultErrorCode.INSUFFICIENT_RESOURCES);
    expect(home.buildQueue).toEqual([]);
  });

  it('ignores altered costs and a chosen ship id on a ship', () => {
    const real = PlanetProductionItem.constructStarShipInProduction(StarShipType.Destroyer);
    const assignedShipId = `${home.id}_${home.nextShipId}`;

    queue({ ...real, ...ALTERED, starshipData: { type: StarShipType.Destroyer, assignedShipId: 'chosen' } });

    expect(home.buildQueue).toEqual([
      { ...real, resourcesSpent: true, starshipData: { ...real.starshipData, assignedShipId } },
    ]);
  });

  it.each([
    ['item type', { itemType: 99 }],
    ['improvement type', { improvementData: { type: 99 } }],
    ['improvement name', { improvementData: { type: 'Factory' } }],
    ['missing improvement', { improvementData: undefined }],
    ['ship type', { itemType: PlanetProductionItemType.StarShipInProduction, starshipData: { type: 99 } }],
    ['missing ship', { itemType: PlanetProductionItemType.StarShipInProduction }],
  ])('rejects an invalid %s', (_name, changes) => {
    const item = PlanetProductionItem.constructPlanetImprovement(PlanetImprovementType.Farm);
    expectRejected(queue({ ...item, ...changes } as PlanetProductionItemData));
  });

  it.each([
    ['a farm on a full planet', 'No available building slots on this planet'],
    ['a destroyer without a factory', 'Requires a Factory to build'],
  ])('says why it rejects %s', (name, message) => {
    let item = PlanetProductionItem.constructPlanetImprovement(PlanetImprovementType.Farm);
    if (name.startsWith('a farm')) {
      home.builtImprovements[PlanetImprovementType.Farm] = home.maxImprovements;
    } else {
      home.builtImprovements[PlanetImprovementType.Factory] = 0;
      item = PlanetProductionItem.constructStarShipInProduction(StarShipType.Destroyer);
    }

    const result = queue(item);

    expect(result.success).toBe(false);
    expect(result.error).toMatchObject({ code: CommandResultErrorCode.INSUFFICIENT_RESOURCES, message });
    expect(home.buildQueue).toEqual([]);
    expect(home.resources).toMatchObject({ energy: 100, ore: 100, iridium: 100 });
  });

  describe('demolish', () => {
    it('queues a demolish order, ignoring altered fields', () => {
      const real = PlanetProductionItem.constructPlanetImprovementToDestroy(PlanetImprovementType.Factory);

      // Costs on a demolish order would otherwise be refunded when it is cancelled
      const result = demolish({ ...real, ...ALTERED, energyCost: -50, baseProductionCost: 10 });

      expect(result.success).toBe(true);
      expect(home.buildQueue).toEqual([{ ...real, resourcesSpent: true }]);
      expect(home.resources.energy).toBe(100);
    });

    it('rejects builds', () => {
      expectRejected(demolish(PlanetProductionItem.constructPlanetImprovement(PlanetImprovementType.Farm)));
      expectRejected(demolish(PlanetProductionItem.constructStarShipInProduction(StarShipType.Scout)));
    });
  });

  describe('custom ships', () => {
    const custom = (type = StarShipType.Destroyer, design = DESIGN) =>
      PlanetProductionItem.constructStarShipInProduction(type, design);

    it('charges the real cost of a researched design', () => {
      research(ResearchType.NEW_SHIP_TYPE_DESTROYER, DESIGN);
      const real = custom();

      expect(queue({ ...real, ...ALTERED }).success).toBe(true);

      expect(home.buildQueue[0]).toMatchObject({
        baseProductionCost: real.baseProductionCost,
        productionCostComplete: 0,
        starshipData: { type: StarShipType.Destroyer, customShipData: DESIGN },
      });
      expect(home.resources.energy).toBe(100 - real.energyCost);
    });

    it('rejects a design that is not the researched one', () => {
      research(ResearchType.NEW_SHIP_TYPE_DESTROYER, DESIGN);
      expectRejected(queue(custom(undefined, { ...DESIGN, disadvantageAgainst: StarShipType.Scout })), true);
      expectRejected(queue(custom(undefined, { ...DESIGN, advantageAgainst: StarShipType.Cruiser })), true);
    });

    it('rejects a design whose research is missing or unfinished', () => {
      expectRejected(queue(custom()), true);
      research(ResearchType.NEW_SHIP_TYPE_DESTROYER, DESIGN, false);
      expectRejected(queue(custom()), true);
    });

    it('rejects a design researched for another hull, or for a space platform', () => {
      research(ResearchType.NEW_SHIP_TYPE_DESTROYER, DESIGN);
      expectRejected(queue(custom(StarShipType.Scout)), true);
      expectRejected(queue(custom(StarShipType.SpacePlatform)), true);
    });
  });

  it('gives the same result on client and server for normal builds', () => {
    research(ResearchType.NEW_SHIP_TYPE_DESTROYER, DESIGN);
    const client = ClientGameModel.constructClientGameModel(structuredClone(model), PLAYER_ID);
    const items = [
      PlanetProductionItem.constructPlanetImprovement(PlanetImprovementType.Farm),
      PlanetProductionItem.constructStarShipInProduction(StarShipType.Scout),
      PlanetProductionItem.constructStarShipInProduction(StarShipType.Destroyer, DESIGN),
    ];

    for (const item of items) {
      expect(queue(item, client).success).toBe(true);
      expect(queue(item).success).toBe(true);
    }

    const clientHome = client.mainPlayerOwnedPlanets[home.id];
    expect(home.buildQueue).toHaveLength(items.length);
    expect(clientHome.buildQueue).toEqual(home.buildQueue);
    expect(clientHome.resources).toEqual(home.resources);
  });
});
