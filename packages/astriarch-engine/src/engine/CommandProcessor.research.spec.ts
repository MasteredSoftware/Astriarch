import { beforeEach, describe, expect, it } from 'vitest';
import { StarshipAdvantageData, StarShipType } from '../model/fleet';
import { ModelData } from '../model/model';
import { PlayerData } from '../model/player';
import { ResearchType } from '../model/research';
import { startNewTestGame } from '../test/testUtils';
import { ClientGameModel } from './clientGameModel';
import { CommandProcessor } from './CommandProcessor';
import { CommandResultErrorCode, GameCommandType, SubmitResearchItemCommand } from './GameCommands';
import { Grid } from './grid';
import { Research } from './research';

const PLAYER_ID = 'me';
const HULL = ResearchType.NEW_SHIP_TYPE_DESTROYER;
const DESIGN: StarshipAdvantageData = {
  advantageAgainst: StarShipType.Battleship,
  disadvantageAgainst: StarShipType.Scout,
};
const OTHER_DESIGN: StarshipAdvantageData = { ...DESIGN, advantageAgainst: StarShipType.Cruiser };

describe('CommandProcessor research', () => {
  let model: ModelData;
  let grid: Grid;
  let player: PlayerData;

  beforeEach(() => {
    const { gameModel } = startNewTestGame();
    model = gameModel.modelData;
    grid = gameModel.grid;
    player = model.players.find((p) => p.id === PLAYER_ID)!;
    player.research.researchTypeInQueue = null;
  });

  const submit = (researchType: ResearchType, data?: StarshipAdvantageData) => {
    const command: SubmitResearchItemCommand = {
      type: GameCommandType.SUBMIT_RESEARCH_ITEM,
      playerId: PLAYER_ID,
      timestamp: 0,
      commandId: 'c1',
      researchType,
      data,
    };
    return CommandProcessor.processCommand(model, grid, command);
  };

  const finish = (researchType: ResearchType) =>
    Research.setResearchPointsCompleted(player.research.researchProgressByType[researchType], Number.MAX_SAFE_INTEGER);

  it('locks a custom ship design once it is researched', () => {
    expect(submit(HULL, DESIGN).success).toBe(true);
    finish(HULL);
    player.research.researchTypeInQueue = ResearchType.PROPULSION_IMPROVEMENT;

    const result = submit(HULL, OTHER_DESIGN);

    expect(result.success).toBe(false);
    expect(result.error).toMatchObject({ code: CommandResultErrorCode.INVALID_OPERATION, possibleDesync: true });
    expect(result.events).toEqual([]);
    expect(player.research.researchProgressByType[HULL].data).toEqual(DESIGN);
    expect(player.research.researchTypeInQueue).toBe(ResearchType.PROPULSION_IMPROVEMENT);
  });

  it('allows a design to change until its research is complete', () => {
    submit(HULL, DESIGN);
    expect(submit(HULL, OTHER_DESIGN).success).toBe(true);
    expect(player.research.researchProgressByType[HULL].data).toEqual(OTHER_DESIGN);
  });

  it('rejects an improvement only once it reaches its top level', () => {
    const attack = ResearchType.COMBAT_IMPROVEMENT_ATTACK;
    const progress = player.research.researchProgressByType[attack];
    Research.setResearchPointsCompleted(progress, Research.researchTypeIndex[attack].researchLevelCosts[8]);
    expect(submit(attack).success).toBe(true);

    finish(attack);
    expect(submit(attack).success).toBe(false);
  });

  it.each([999 as ResearchType, ResearchType.UNKNOWN])('rejects an unknown research type (%s)', (researchType) => {
    expect(submit(researchType).error?.code).toBe(CommandResultErrorCode.INVALID_PARAMETER);
    expect(player.research.researchTypeInQueue).toBeNull();
  });

  it('rejects a custom ship without a complete design', () => {
    submit(ResearchType.PROPULSION_IMPROVEMENT);
    const partial = { advantageAgainst: StarShipType.Battleship } as StarshipAdvantageData;

    for (const result of [submit(HULL), submit(HULL, partial)]) {
      expect(result.error?.code).toBe(CommandResultErrorCode.INVALID_PARAMETER);
      expect(result.events).toEqual([]);
    }
    expect(player.research.researchTypeInQueue).toBe(ResearchType.PROPULSION_IMPROVEMENT);
    expect(player.research.researchProgressByType[HULL].data).toEqual({});
  });

  it('leaves the queue alone when the design is invalid', () => {
    submit(ResearchType.PROPULSION_IMPROVEMENT);

    const result = submit(HULL, { ...DESIGN, disadvantageAgainst: DESIGN.advantageAgainst });

    expect(result.error?.code).toBe(CommandResultErrorCode.INVALID_PARAMETER);
    expect(player.research.researchTypeInQueue).toBe(ResearchType.PROPULSION_IMPROVEMENT);
  });

  it('keeps the stored design when a hull is submitted again without one', () => {
    submit(HULL, DESIGN);
    expect(submit(HULL).success).toBe(true);
    expect(player.research.researchProgressByType[HULL].data).toEqual(DESIGN);
  });

  it('clears finished research stuck in the queue and leaves the research points on the planets', () => {
    finish(HULL);
    player.research.researchTypeInQueue = HULL;
    const clientModel = ClientGameModel.constructClientGameModel(model, PLAYER_ID);
    const planet = Object.values(clientModel.mainPlayerOwnedPlanets)[0];
    planet.resources.research = 50;

    const notifications = Research.advanceResearchForPlayer({ clientModel, cyclesElapsed: 1, currentCycle: 1, grid });

    expect(clientModel.mainPlayer.research.researchTypeInQueue).toBeNull();
    expect(planet.resources.research).toBe(50);
    expect(notifications).toEqual([]);
  });
});
