import { ClientGameModel } from './engine/clientGameModel';
import { Fleet } from './engine/fleet';
import { GameController } from './engine/gameController';
import {
  GameModel,
  GameModelData,
  GameEndConditions,
  AdvanceGameClockResult,
  AICommandResult,
  SnapshotData,
  playerColors,
  GALAXY_WIDTH,
  GALAXY_HEIGHT,
} from './engine/gameModel';
import { ClientNotification } from './engine/GameCommands';
import { Player } from './engine/player';
import { Planet } from './engine/planet';
import {
  PlanetProductionItem,
  CanBuildResult,
  CanBuildValidationResult,
  BuildPrerequisite,
} from './engine/planetProductionItem';
import { Research } from './engine/research';
import { TradingCenter } from './engine/tradingCenter';
import {
  ClientModelData,
  PlanetById,
  ClientPlayer,
  PlanetLocation,
  ClientPlanet,
  TaskNotification,
  TaskNotificationType,
} from './model/clientModel';
import { StarShipType, FleetData, StarshipData, StarshipAdvantageData, LastKnownFleetData } from './model/fleet';
import {
  GalaxySizeOption,
  GameOptions,
  GameSpeed,
  ModelData,
  OpponentOptionType,
  PlanetsPerSystemOption,
  ServerGameOptions,
} from './model/model';
import {
  PlanetProductionItemData,
  PlanetProductionItemType,
  PlanetImprovementType,
  CitizenWorkerType,
  PlanetType,
  PlanetHappinessType,
  PlanetData,
} from './model/planet';
import { PlayerData, PlayerType } from './model/player';
import { ResearchType, ResearchProgressByType } from './model/research';
import { TradeType, TradingCenterResourceType, TradeData, TradingCenterData } from './model/tradingCenter';
import { Grid } from './engine/grid';
import { PlanetaryConflictData, ResearchBoost, CombatResultDiff } from './model/battle';
import { GameTools } from './utils/gameTools';
import { Utils } from './utils/utils';

// Export messaging types
export * from './messaging/MessageTypes';

// Export command/event system
export * from './engine/GameCommands';
export { CommandProcessor } from './engine/CommandProcessor';
export { EventApplicator } from './engine/EventApplicator';
export { calculateRollingEventChecksum } from './engine/StateChecksum';
export {
  calculateFleetCompositionHash,
  calculateClientModelChecksum,
  calculateClientModelChecksumComponents,
} from './utils/stateChecksum';
// NOTE: Checksums are calculated automatically in Player.advanceGameClockForPlayer and stored in ClientModelData.
// The client checksum functions are exported for client-side desync diagnostics.

// Export engine classes
export { Player };
export { Planet };
export { PlanetProductionItem };
export { Fleet };
export { GameModel };
export { ClientGameModel };
export { GameController };
export { Grid };
export { Research };
export { TradingCenter };
export { GameTools };
export { Utils };

// Export model types and enums
export { PlayerType };
export { StarShipType };
export { GalaxySizeOption };
export { GameSpeed };
export { PlanetsPerSystemOption };
export { OpponentOptionType };
export { ResearchType };
export { CitizenWorkerType };
export { PlanetType };
export { PlanetImprovementType };
export { PlanetHappinessType };
export { CanBuildResult };
export { BuildPrerequisite };
export { playerColors };
export { GALAXY_WIDTH };
export { GALAXY_HEIGHT };
export { TradeType };
export { TradingCenterResourceType };
export { TaskNotificationType };
export { PlanetProductionItemType };

// Export interfaces
export type { PlayerData };
export type { GameOptions };
export type { ServerGameOptions };
export type { ModelData };
export type { GameModelData };
export type { GameEndConditions };
export type { AdvanceGameClockResult };
export type { AICommandResult };
export type { SnapshotData };
export type { ClientModelData };
export type { PlanetById };
export type { ClientPlayer };
export type { PlanetLocation };
export type { PlanetProductionItemData };
export type { CanBuildValidationResult };
export type { FleetData };
export type { StarshipData };
export type { PlanetaryConflictData, ResearchBoost, CombatResultDiff };
export type { PlanetData };
export type { TradeData };
export type { TradingCenterData };
export type { ClientPlanet, TaskNotification };
export type { StarshipAdvantageData, LastKnownFleetData };
export type { ResearchProgressByType };

export const MS_PER_TICK = 200; // Time for client side refreshes

export const createGame = (hostPlayerId: string, hostPlayerName: string, gameOptions: GameOptions) => {
  const players = [] as PlayerData[];
  players.push(Player.constructPlayer(hostPlayerId, PlayerType.Human, hostPlayerName, playerColors[0]));
  const gameModel = GameModel.constructData(players, gameOptions);
  return gameModel;
};

export const getDefaultServerGameOptions = (userPreferences: Partial<ServerGameOptions>): ServerGameOptions => {
  const defaults: ServerGameOptions = {
    name: 'New Game',
    mainPlayerName: 'Player',
    systemsToGenerate: 4,
    planetsPerSystem: PlanetsPerSystemOption.FOUR,
    galaxySize: GalaxySizeOption.SMALL,
    gameSpeed: GameSpeed.NORMAL,
    distributePlanetsEvenly: true,
    quickStart: false,
    opponentOptions: [
      { name: '', type: OpponentOptionType.OPEN }, // Player 2: Open
      { name: '', type: OpponentOptionType.HARD_COMPUTER }, // Player 3: Hard Computer
      { name: '', type: OpponentOptionType.EXPERT_COMPUTER }, // Player 4: Expert Computer
    ],
    version: '2.0',
  };

  return {
    ...defaults,
    ...userPreferences,
  };
};

export const constructClientGameModel = (gameModel: ModelData, playerId: string) => {
  const clientModel = ClientGameModel.constructClientGameModel(gameModel, playerId);
  return clientModel;
};

export const startNewGame = () => {
  // NOTE: just for testing right now
  const players = [] as PlayerData[];
  players.push(Player.constructPlayer('me', PlayerType.Human, 'Matt', playerColors[0]));
  players.push(Player.constructPlayer('c1', PlayerType.Computer_Hard, 'Computer1', playerColors[1]));

  players[0].research.researchPercent = 0.9;
  players[0].research.researchTypeInQueue = ResearchType.PROPULSION_IMPROVEMENT;

  const gameOptions = {
    systemsToGenerate: 2,
    planetsPerSystem: PlanetsPerSystemOption.FIVE,
    galaxySize: GalaxySizeOption.SMALL,
    distributePlanetsEvenly: true,
    quickStart: true,
    gameSpeed: GameSpeed.NORMAL,
    version: '2.0',
  };

  const gameModel = GameModel.constructData(players, gameOptions);

  const homePlanet = gameModel.modelData.planets.find((p) => p.id === players[0].homePlanetId);
  homePlanet!.population[0].workerType = CitizenWorkerType.Miner;

  const clientGameModel = ClientGameModel.constructClientGameModel(gameModel.modelData, 'me');

  return { gameModel, clientGameModel };
};

export const advanceGameModelTime = (gameModel: GameModelData) => {
  const result = GameController.advanceGameClock(gameModel);

  return {
    gameModel,
    destroyedPlayers: result.destroyedPlayers,
    gameEndConditions: result.gameEndConditions,
    events: result.events,
    notifications: result.notifications,
    aiCommandResults: result.aiCommandResults,
  };
};

/**
 * Advance game state to a specific cycle defined by the provided snapshot data.
 * Useful for read-only operations like checksum comparisons at the client's reported cycle
 * without persisting the advanced state.
 */
export const advanceGameModelTimeTo = (gameModel: GameModelData, snapshotData: SnapshotData) => {
  const result = GameController.advanceGameClockTo(gameModel, snapshotData);

  return {
    gameModel,
    destroyedPlayers: result.destroyedPlayers,
    gameEndConditions: result.gameEndConditions,
    events: result.events,
    notifications: result.notifications,
    aiCommandResults: result.aiCommandResults,
  };
};

/**
 * Advances the client game model to `now` (default: Date.now()). The frontend passes
 * the server's time, so its cycle matches the server's (see GameController.startModelSnapshot()).
 * The model never moves back: if `now` is before its lastSnapshotTime (a state sync
 * ahead of the caller's clock), it is held until the clock gets there.
 */
export const advanceClientGameModelTime = (
  clientGameModel: ClientModelData,
  grid: Grid,
  now?: number,
): {
  clientGameModel: ClientModelData;
  fleetsArrivingOnUnownedPlanets: FleetData[];
  notifications: ClientNotification[];
  clientModelChecksum: string;
  checksumComponents: { planets: string; fleets: string };
} => {
  const result = GameController.advanceClientGameClock(clientGameModel, grid, now);

  // NOTE: Checksums are NOT calculated in the game loop (neither client nor server)
  // for performance reasons. Instead:
  // - SERVER: Checksums are calculated only when broadcasting to clients
  //   (see WebSocketServer.broadcastToAffectedPlayers and handleGameCommand)
  // - CLIENT: Checksums are calculated only when validating received messages
  //   (see websocket.ts GAME_STATE_UPDATE and CLIENT_EVENT handlers)

  return {
    clientGameModel,
    fleetsArrivingOnUnownedPlanets: result.fleetsArrivingOnUnownedPlanets,
    notifications: result.notifications,
    clientModelChecksum: clientGameModel.clientModelChecksum || '',
    checksumComponents: clientGameModel.checksumComponents || { planets: '', fleets: '' },
  };
};

export const resetGameSnapshotTime = (gameModel: GameModelData) => {
  GameController.resetSnapshotTime(gameModel.modelData);
  return gameModel;
};

export const getPlayerTotalResources = (player: PlayerData, planetById: PlanetById) => {
  return GameModel.getPlayerTotalResources(player, planetById);
};

export const getPlayerTotalResourceProductionPerTurn = (player: PlayerData, planetById: PlanetById) => {
  return GameModel.getPlayerTotalResourceProductionPerTurn(player, planetById);
};

export const getPlayerTotalPopulation = (player: PlayerData, planetById: PlanetById) => {
  return GameModel.getPlayerTotalPopulation(player, planetById);
};

export const getEngineVersion = () => {
  return '2.0.0';
};
