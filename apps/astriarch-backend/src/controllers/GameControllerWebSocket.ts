import mongoose from "mongoose";
import { ServerGameModel, IGame, IPlayer } from "../models/Game";
import { SessionModel } from "../models/Session";
import { GameEvent } from "../models/GameEvent";
import { GameCommandLog } from "../models/GameCommandLog";
import { SequenceCounter } from "../models/SequenceCounter";
import { getBackendConfig } from "../config/environment";
import { logger } from "../utils/logger";
import { buildStartingGameModel } from "../utils/buildGameModel";
import { persist, saveGameWithConcurrencyProtection } from "../database/DocumentPersistence";
import { GameNotFoundError } from "../database/GameNotFoundError";
import { eventPersistenceService } from "../services/EventPersistenceService";
import * as engine from "astriarch-engine";
import { getPlayerId } from "../utils/player-id-helper";
import { acceptedLaunchCycle } from "../utils/clientCycleTolerance";
import {
  GameModel,
  GameController as EngineGameController,
  PlayerType,
  OpponentOptionType,
  GameCommand,
  GameCommandType,
  ClientEvent,
  CommandProcessor,
  calculateRollingEventChecksum,
  advanceGameModelTime,
  type PlayerData,
  type GameEndConditions,
  type CommandResultError,
} from "astriarch-engine";

export interface GameSettings {
  maxPlayers?: number;
  gameType?: string;
  isPrivate?: boolean;
}

export interface CreateGameData {
  name: string;
  players: Array<{
    name: string;
    sessionId: string;
    position: number;
  }>;
  gameOptions?: any;
}

// Helper function to convert opponent option type to PlayerType
function mapOpponentTypeToPlayerType(opponentType: number): PlayerType {
  switch (opponentType) {
    case 1: // EASY_COMPUTER
      return PlayerType.Computer_Easy;
    case 2: // NORMAL_COMPUTER
      return PlayerType.Computer_Normal;
    case 3: // HARD_COMPUTER
      return PlayerType.Computer_Hard;
    case 4: // EXPERT_COMPUTER
      return PlayerType.Computer_Expert;
    default:
      return PlayerType.Computer_Normal; // Default fallback
  }
}

/** saveGameWithConcurrencyProtection's error for a game id that has no document. */
function isGameNotFound(error: unknown): boolean {
  return error instanceof GameNotFoundError;
}

/**
 * Whether the game is paused: some non-destroyed human is not connected (in the game's room).
 * Clients pause on exactly this condition, so the server treats time in it as not played.
 */
export function hasDisconnectedHuman(
  players: IPlayer[] | undefined,
  connectedSessionIds: ReadonlySet<string>,
): boolean {
  return (players || []).some((p) => !p.isAI && !p.destroyed && !(p.sessionId && connectedSessionIds.has(p.sessionId)));
}

/** A game's players as plain objects, for an update that replaces the whole array. */
function plainPlayers(players: IPlayer[] | undefined): IPlayer[] {
  return (players || []).map((p) => {
    const sub = p as IPlayer & { toObject?: () => IPlayer };
    return sub.toObject ? sub.toObject() : { ...p };
  });
}
/**
 * How many opponent slots are in play: slot i is position i + 1, and the engine only generates
 * systemsToGenerate systems (the host takes one), so slots past systemsToGenerate - 1 get no home planet.
 * Keep in sync with getOpenSeats in apps/astriarch-frontend/src/lib/utils/lobby.ts.
 */
function slotsInPlay(gameOptions: IGame["gameOptions"] | undefined): number {
  const slots = gameOptions?.opponentOptions;
  if (!Array.isArray(slots)) return 0;
  return Math.max(0, Math.min(slots.length, (gameOptions?.systemsToGenerate || 4) - 1));
}

/**
 * The index of the first Open opponent slot no player holds yet (slot i is position i + 1),
 * or null when there is none.
 */
function firstOpenSlotIndex(
  gameOptions: IGame["gameOptions"] | undefined,
  players: IPlayer[] | undefined,
): number | null {
  const slots = gameOptions?.opponentOptions;
  if (!Array.isArray(slots)) return null;
  const inPlay = slotsInPlay(gameOptions);
  for (let i = 0; i < inPlay; i++) {
    if (slots[i]?.type === OpponentOptionType.OPEN && !(players || []).some((p) => p.position === i + 1)) {
      return i;
    }
  }
  return null;
}

/**
 * The fewest systems that still give every joined human a home planet: position p needs p + 1 systems.
 * Keep in sync with minSystemsForPlayers in apps/astriarch-frontend/src/lib/utils/lobby.ts
 * (both ignore AI players).
 */
export function minSystemsForPlayers(players: Pick<IPlayer, "position" | "isAI">[] | undefined): number {
  let highest = 0;
  for (const p of players || []) {
    if (!p.isAI && p.position > highest) highest = p.position;
  }
  return highest + 1;
}

/** The refusal for a system count that leaves a joined player without a home planet. */
function tooFewSystemsError(minSystems: number): string {
  return `Number of systems can't be lower than ${minSystems}: Player ${minSystems} has already joined`;
}

/** The most games a lobby list shows. */
const LOBBY_LIST_LIMIT = 20;

export interface JoinGameData {
  gameId: string;
  sessionId: string;
  playerName: string;
}

export interface StartGameData {
  sessionId: string;
  gameId: string;
  gameOptions?: any;
}

export interface ResumeGameData {
  sessionId: string;
  gameId: string;
}

export interface DestroyedPlayer {
  id: string;
  type: engine.PlayerType;
  name: string;
  destroyed: boolean;
}

export interface GameResult {
  success: boolean;
  error?: string;
  errorCode?: string;
  possibleDesync?: boolean;
  errorType?: string;
  game?: IGame;
  playerPosition?: number;
  playerId?: string;
  gameData?: engine.ModelData;
  player?: IPlayer;
  // End turn specific properties
  allPlayersFinished?: boolean;
  destroyedClientPlayers?: DestroyedPlayer[];
}

/**
 * GameController that matches the old app.js architecture
 * This provides WebSocket-compatible methods for game management
 */
export class GameController {
  // ==========================================
  // Game Management Methods (like old app.js)
  // ==========================================

  /**
   * List games available in the lobby
   * Same logic as old game: find any game that is not started, or the current player is already in
   */
  static async listLobbyGames(options: { sessionId: string }): Promise<any[]> {
    const lists = await this.listLobbyGamesForSessions([options.sessionId]);
    return lists.get(options.sessionId) || [];
  }

  /**
   * The lobby game list for each session, in two queries however many sessions there are: games
   * waiting for players (anyone can see them) and the in-progress games each session is still in.
   * Every summary says whether that session is one of the game's players (isMember).
   */
  static async listLobbyGamesForSessions(sessionIds: string[]): Promise<Map<string, any[]>> {
    try {
      const [waiting, inProgress] = await Promise.all([
        ServerGameModel.find({ status: "waiting_for_players" })
          .select({ gameState: 0 })
          .sort({ lastActivity: -1 })
          .limit(LOBBY_LIST_LIMIT)
          .lean(),
        sessionIds.length > 0
          ? ServerGameModel.find({
              status: "in_progress",
              players: { $elemMatch: { sessionId: { $in: sessionIds }, destroyed: { $ne: true } } },
            })
              .select({ gameState: 0 })
              .lean()
          : Promise.resolve([]),
      ]);

      const lists = new Map<string, any[]>();
      for (const sessionId of sessionIds) {
        const own = inProgress.filter((game) => game.players?.some((p) => p.sessionId === sessionId && !p.destroyed));
        const games = [...waiting, ...own]
          .sort((a, b) => new Date(b.lastActivity).getTime() - new Date(a.lastActivity).getTime())
          .slice(0, LOBBY_LIST_LIMIT);
        lists.set(
          sessionId,
          games.map((game) => this.getGameSummaryFromGameDoc(game, sessionId)),
        );
      }
      return lists;
    } catch (error) {
      logger.error("Error listing lobby games:", error);
      throw error;
    }
  }

  /**
   * Create a new game (WebSocket version)
   */
  static async createGame(gameData: CreateGameData): Promise<any> {
    try {
      const gameOptions = {
        systemsToGenerate: 4,
        planetsPerSystem: 4,
        galaxySize: engine.GalaxySizeOption.SMALL,
        distributePlanetsEvenly: true,
        quickStart: false,
        gameSpeed: engine.GameSpeed.NORMAL,
        version: "2.0",
      };
      const playerId = getPlayerId(gameData.players[0].position);
      const gameModel = engine.createGame(playerId, gameData.players[0].name, gameOptions);

      const defaultGameOptions = engine.getDefaultServerGameOptions({});

      // Create database record matching old app.js structure
      const game = new ServerGameModel({
        name: gameData.name,
        hostPlayerName: gameData.players[0]?.name || "Unknown",
        players: gameData.players.map((p) => ({
          name: p.name,
          sessionId: p.sessionId,
          position: p.position,
          Id: `player_${p.position}`, // Generate player ID
          isActive: true,
          isAI: false,
          destroyed: false,
        })),
        gameOptions: defaultGameOptions,
        gameState: gameModel.modelData,
        status: "waiting_for_players",
        createdAt: new Date(),
        lastActivity: new Date(),
        // Every later save checks and changes it (saveGameWithConcurrencyProtection)
        nonce: new mongoose.Types.ObjectId(),
      });

      await persist(game, ["gameState", "gameOptions"]);
      logger.info(`Game "${gameData.name}" created by ${gameData.players[0]?.name}:`, game._id);
      return game;
    } catch (error) {
      logger.error("Error creating game:", error);
      throw error;
    }
  }

  /**
   * Join an existing game (WebSocket version)
   */
  static async joinGame(data: JoinGameData): Promise<GameResult> {
    try {
      let failure: string | null = null;
      let playerPosition = 0;
      let playerId = "";
      let joined = false;

      // The slot is chosen from the game as saved: a join racing another join, a lobby change
      // or the start retries on the fresh game rather than overwriting it
      const game = await saveGameWithConcurrencyProtection(ServerGameModel, data.gameId, async (game) => {
        failure = null;
        joined = false;

        // Already in the game: nothing to save
        const existingPlayer = game.players?.find((p) => p.sessionId === data.sessionId);
        if (existingPlayer) {
          playerPosition = existingPlayer.position;
          playerId = existingPlayer.Id;
          return null;
        }

        if (game.status !== "waiting_for_players") {
          failure = "Game has already started";
          return null;
        }

        if (game.players && game.players.length >= (game.gameOptions?.systemsToGenerate || 4)) {
          failure = "Game is full";
          return null;
        }

        let gameOptionsUpdate: IGame["gameOptions"] | undefined;
        if (Array.isArray(game.gameOptions?.opponentOptions)) {
          const slotIndex = firstOpenSlotIndex(game.gameOptions, game.players);
          if (slotIndex === null) {
            failure = "Game is full";
            return null;
          }
          playerPosition = slotIndex + 1;
          const base = (game.gameOptions as any).toObject ? (game.gameOptions as any).toObject() : game.gameOptions;
          gameOptionsUpdate = {
            ...base,
            opponentOptions: game.gameOptions.opponentOptions.map((slot, i) =>
              i === slotIndex ? { ...slot, type: OpponentOptionType.HUMAN, name: data.playerName } : slot,
            ),
          };
        } else {
          playerPosition = game.players ? game.players.length : 0;
        }
        playerId = getPlayerId(playerPosition);
        joined = true;

        return {
          ...(gameOptionsUpdate && { gameOptions: gameOptionsUpdate }),
          players: [
            ...plainPlayers(game.players),
            {
              name: data.playerName,
              sessionId: data.sessionId,
              position: playerPosition,
              Id: playerId,
              isActive: true,
              isAI: false,
              destroyed: false,
            },
          ],
          lastActivity: new Date(),
        };
      });

      if (failure) {
        return { success: false, error: failure };
      }

      if (joined) {
        logger.info(`${data.playerName} joined game ${data.gameId} as player ${playerPosition}`);
      }
      return {
        success: true,
        game,
        playerPosition,
        playerId,
      };
    } catch (error) {
      if (isGameNotFound(error)) {
        return { success: false, error: "Game not found" };
      }
      logger.error("Error joining game:", error);
      return { success: false, error: "Failed to join game" };
    }
  }

  /**
   * Start a game (WebSocket version)
   */
  static async startGame(data: StartGameData): Promise<GameResult> {
    try {
      let failure: string | null = null;
      let playerCounts = { human: 0, computer: 0 };

      // Built from the lobby as saved: a join or an option change racing the start either lands
      // before it (and is in the game) or retries on the started game (and is refused)
      const game = await saveGameWithConcurrencyProtection(ServerGameModel, data.gameId, async (game) => {
        failure = null;

        // Verify the session is associated with this game
        const player = game.players?.find((p) => p.sessionId === data.sessionId);
        if (!player) {
          failure = "Player not found in this game";
          return null;
        }

        if (game.status !== "waiting_for_players") {
          failure = "Game has already started";
          return null;
        }

        // Every joined human needs a home planet (lobbies saved before the option check, #106)
        const minSystems = minSystemsForPlayers(game.players);
        if ((game.gameOptions?.systemsToGenerate || 4) < minSystems) {
          failure = tooFewSystemsError(minSystems);
          return null;
        }

        // Add computer players based on opponentOptions
        const gameOptions = game.gameOptions;
        const allPlayers = plainPlayers(game.players); // Start with existing human players

        if (gameOptions?.opponentOptions) {
          let computerNumber = 1;

          const inPlay = slotsInPlay(gameOptions);
          for (let i = 0; i < gameOptions.opponentOptions.length; i++) {
            // Slots past the system count get no home planet, so create no computer for them
            if (i >= inPlay) continue;
            const opponentOption = gameOptions.opponentOptions[i];
            const playerType = opponentOption.type;

            if (playerType > 0) {
              // A human already holds this position (lobbies stored before the join fix): keep them
              if (allPlayers.some((p) => !p.isAI && p.position === i + 1)) continue;
              // Computer player (1=Easy, 2=Normal, 3=Hard, 4=Expert)
              const computerPlayer = {
                name: `Computer ${computerNumber++}`,
                sessionId: undefined, // Computer players don't have sessions
                position: i + 1, // Positions start from 1 (host is 0)
                Id: getPlayerId(i + 1),
                isActive: true,
                isAI: true,
                destroyed: false,
              };
              allPlayers.push(computerPlayer);
            }
            // playerType === 0 means Human player (should already be in the game)
            // playerType === -1 means Open slot (no player added)
            // playerType === -2 means Closed slot (no player added)
          }
        }

        // Validate we have enough players to start
        if (allPlayers.length < 2) {
          failure = "Not enough players to start game";
          return null;
        }

        // Create the engine players array
        const enginePlayers: engine.PlayerData[] = [];
        for (const dbPlayer of allPlayers) {
          if (dbPlayer.isAI) {
            // Create computer player with appropriate AI level
            const aiLevel = gameOptions?.opponentOptions?.[dbPlayer.position - 1]?.type || 2; // Default to Normal
            const playerType = mapOpponentTypeToPlayerType(aiLevel);
            enginePlayers.push(
              engine.Player.constructPlayer(
                dbPlayer.Id,
                playerType, // AI difficulty level maps to PlayerType enum
                dbPlayer.name,
                engine.playerColors[dbPlayer.position] || engine.playerColors[0],
              ),
            );
          } else {
            // Create human player
            enginePlayers.push(
              engine.Player.constructPlayer(
                dbPlayer.Id,
                engine.PlayerType.Human,
                dbPlayer.name,
                engine.playerColors[dbPlayer.position] || engine.playerColors[0],
              ),
            );
          }
        }

        // Create the game model with all players (seeded in NODE_ENV=test when a
        // test galaxy seed is set, so benchmarks get a reproducible galaxy).
        const gameModel = buildStartingGameModel(enginePlayers, gameOptions);

        playerCounts = {
          human: allPlayers.filter((p) => !p.isAI).length,
          computer: allPlayers.filter((p) => p.isAI).length,
        };

        // The complete player list and game state, in one save
        return {
          players: allPlayers,
          gameState: gameModel.modelData,
          status: "in_progress" as const,
          lastActivity: new Date(),
        };
      });

      if (failure) {
        return { success: false, error: failure };
      }

      logger.info(
        `Game ${game._id} started with ${playerCounts.human + playerCounts.computer} players (${playerCounts.human} human, ${playerCounts.computer} computer)`,
      );
      return {
        success: true,
        game,
      };
    } catch (error) {
      if (isGameNotFound(error)) {
        return { success: false, error: "Game not found" };
      }
      logger.error("Error starting game:", error);
      return { success: false, error: "Failed to start game" };
    }
  }

  /**
   * Resume a game (WebSocket version)
   */
  static async resumeGame(data: ResumeGameData): Promise<GameResult> {
    try {
      const game = await ServerGameModel.findById(data.gameId);
      if (!game) {
        return { success: false, error: "Game not found" };
      }

      const player = game.players?.find((p) => p.sessionId === data.sessionId);
      if (!player) {
        return { success: false, error: "Player not found in game" };
      }

      return {
        success: true,
        gameData: game.gameState as engine.ModelData,
        player,
      };
    } catch (error) {
      logger.error("Error resuming game:", error);
      return { success: false, error: "Failed to resume game" };
    }
  }

  // ==========================================
  // Game Action Methods (to be implemented)
  // ==========================================

  static async updateGameOptions(data: {
    sessionId: string;
    gameId: string;
    gameOptions: any;
    playerName?: string;
  }): Promise<GameResult> {
    try {
      const { sessionId, gameId, gameOptions, playerName } = data;
      let failure: string | null = null;

      // Merged into the options as saved, so a join or rename at the same moment isn't undone
      const game = await saveGameWithConcurrencyProtection(ServerGameModel, gameId, async (game) => {
        failure = null;

        // Check if the player is the host (first player)
        const player = game.players?.find((p) => p.sessionId === sessionId);
        if (!player) {
          failure = "Player not found in game";
          return null;
        }

        // Only the host (position 0) can change game options
        if (player.position !== 0) {
          failure = "Only the game host can change options";
          return null;
        }

        const mergedOptions: IGame["gameOptions"] = {
          ...game.gameOptions,
          ...gameOptions,
        };
        // A joined human past the new system count would start with no home planet (#106)
        const minSystems = minSystemsForPlayers(game.players);
        if ((mergedOptions.systemsToGenerate || 4) < minSystems) {
          failure = tooFewSystemsError(minSystems);
          return null;
        }
        // A slot a human has joined stays HUMAN and shows that player's name; the host's copy of it
        // may predate the join or a rename (changePlayerName), so both come from the player's record
        if (Array.isArray(mergedOptions.opponentOptions)) {
          mergedOptions.opponentOptions = mergedOptions.opponentOptions.map((option, i) => {
            const joined = game.players?.find((p) => !p.isAI && p.position === i + 1);
            return joined && option ? { ...option, type: OpponentOptionType.HUMAN, name: joined.name } : option;
          });
        }
        const update: Partial<IGame> = {
          gameOptions: mergedOptions,
          lastActivity: new Date(),
        };

        // Update game name if provided
        if (gameOptions.name) {
          update.name = gameOptions.name;
        }

        // Update main player name if provided
        if (playerName) {
          update.players = plainPlayers(game.players).map((p) =>
            p.sessionId === sessionId ? { ...p, name: playerName } : p,
          );
          update.hostPlayerName = playerName;
        }

        return update;
      });

      if (failure) {
        return { success: false, error: failure };
      }

      logger.info(`Game options updated for game ${gameId}`);
      return { success: true, game };
    } catch (error) {
      if (isGameNotFound(error)) {
        return { success: false, error: "Game not found" };
      }
      logger.error("Error updating game options:", error);
      return { success: false, error: "Failed to update game options" };
    }
  }

  static async changePlayerName(data: { sessionId: string; gameId: string; playerName: string }): Promise<GameResult> {
    try {
      const { sessionId, gameId, playerName } = data;

      if (!playerName || playerName.trim() === "") {
        return { success: false, error: "Player name cannot be empty" };
      }

      // Limit name to 20 characters like the old game
      const trimmedName = playerName.substring(0, 20);
      let failure: string | null = null;
      let position = 0;

      // Applied to the game as saved, so a host's option change at the same moment isn't undone
      const game = await saveGameWithConcurrencyProtection(ServerGameModel, gameId, async (game) => {
        failure = null;

        // Find the player making the request
        const player = game.players?.find((p) => p.sessionId === sessionId);
        if (!player) {
          failure = "Player not found in game";
          return null;
        }
        position = player.position;

        const players = plainPlayers(game.players).map((p) =>
          p.sessionId === sessionId ? { ...p, name: trimmedName } : p,
        );
        const gameOptions = { ...game.gameOptions };
        const update: Partial<IGame> = { players, gameOptions, lastActivity: new Date() };

        // Update the corresponding game options based on player position
        if (player.position === 0) {
          // Host player - update mainPlayerName and hostPlayerName
          gameOptions.mainPlayerName = trimmedName;
          update.hostPlayerName = trimmedName;
        } else {
          // Non-host player - update the corresponding opponentOptions entry
          const opponentIndex = player.position - 1;
          if (gameOptions.opponentOptions && gameOptions.opponentOptions[opponentIndex]) {
            gameOptions.opponentOptions = gameOptions.opponentOptions.map((o, i) =>
              i === opponentIndex ? { ...o, name: trimmedName } : o,
            );
          }
        }

        return update;
      });

      if (failure) {
        return { success: false, error: failure };
      }

      logger.info(`Player name changed to "${trimmedName}" for player at position ${position} in game ${gameId}`);
      return { success: true, game };
    } catch (error) {
      if (isGameNotFound(error)) {
        return { success: false, error: "Game not found" };
      }
      logger.error("Error changing player name:", error);
      return { success: false, error: "Failed to change player name" };
    }
  }

  /**
   * Changes the game's speed at the server's current time. The game first advances to that
   * time at the old speed (as for any command), so the time since the last snapshot counts at
   * the speed it ran at; the new speed applies from there. While paused (see
   * advanceGameStateWithOptionalCommand) the clock moves to now without advancing. The result's gameData carries the
   * switch point (lastSnapshotTime and currentCycle) for the clients.
   */
  static async adjustGameSpeed(
    sessionId: string,
    payload: any,
    connectedSessionIds?: ReadonlySet<string>,
  ): Promise<Awaited<ReturnType<typeof GameController.advanceGameStateWithOptionalCommand>>> {
    if (!payload || typeof payload.newSpeed !== "number") {
      return { success: false, error: "Invalid game speed adjustment request" };
    }

    const { gameId, newSpeed } = payload;

    if (!gameId) {
      return { success: false, error: "Game ID is required" };
    }

    // A speed change must come from a player in the game: the membership check is skipped
    // without a sessionId
    if (!sessionId) {
      return { success: false, error: "Session ID is required" };
    }

    // Validate the speed value using the GameSpeed enum
    if (!Object.values(engine.GameSpeed).includes(newSpeed)) {
      return { success: false, error: "Invalid game speed value" };
    }

    const result = await GameController.advanceGameStateWithOptionalCommand(gameId, {
      sessionId,
      gameSpeed: newSpeed,
      connectedSessionIds,
    });
    if (result.success) {
      logger.info(
        `Game speed changed to ${newSpeed} in game ${gameId} at cycle ${result.gameData?.currentCycle} (server time ${result.gameData?.lastSnapshotTime})`,
      );
    }
    return result;
  }

  /**
   * Resigns a session's player at the server's current time. The game first advances to that
   * time (as for any command), then the player resigns, and the game state and the player's
   * record are saved together. While the game is paused (some non-destroyed human is not in
   * `connectedSessionIds`) the clock moves to now without advancing, so the paused time isn't played out. The result carries the advance's events to broadcast and
   * `resignedPlayer` (the player as resigned, for their score).
   */
  static async resignPlayer(
    sessionId: string,
    gameId: string,
    connectedSessionIds: ReadonlySet<string>,
  ): Promise<Awaited<ReturnType<typeof GameController.advanceGameStateWithOptionalCommand>>> {
    if (!sessionId) {
      return { success: false, error: "Session ID is required" };
    }
    const result = await GameController.advanceGameStateWithOptionalCommand(gameId, {
      sessionId,
      resign: true,
      connectedSessionIds,
    });
    if (result.success) {
      logger.info(
        `Player ${result.resignedPlayer?.name} (${result.resignedPlayer?.id}) resigned from game ${gameId} at cycle ${result.currentCycle}`,
      );
    }
    return result;
  }

  /**
   * Moves an in-progress game's snapshot time to now without advancing it, so the time it sat
   * paused (some non-destroyed human was not connected) isn't played out at the next advance.
   * Only for a paused game: while everyone plays, the next advance must cover the time since the last snapshot.
   */
  static async resetGameSnapshotTime(gameId: string): Promise<boolean> {
    let reset = false;
    await saveGameWithConcurrencyProtection(ServerGameModel, gameId, async (game) => {
      reset = false;
      if (game.status !== "in_progress") {
        return null;
      }
      const gameModelData = GameModel.constructGridWithModelData(game.gameState as engine.ModelData);
      engine.resetGameSnapshotTime(gameModelData);
      reset = true;
      return { gameState: gameModelData.modelData };
    });
    return reset;
  }

  // ==========================================
  // Chat and Session Management
  // ==========================================

  static async getChatRoomWithSessions(gameId: string | null): Promise<any> {
    try {
      if (gameId === null) {
        // Lobby chat room - return all sessions not in games
        const sessions = await SessionModel.find({
          $or: [{ gameId: { $exists: false } }, { gameId: null }],
        });
        return { sessions };
      } else {
        // Game-specific chat room
        const sessions = await SessionModel.find({ gameId });
        return { sessions };
      }
    } catch (error) {
      logger.error("Error getting chat room with sessions:", error);
      return null;
    }
  }

  // ==========================================
  // Utility Methods (like old app.js)
  // ==========================================

  /**
   * Converts a game document from the database to a game summary for the frontend
   * This matches the IGame interface expected by the frontend
   * Like the old game, we clean up the docs - we don't need to send everything to the client
   */
  static getGameSummaryFromGameDoc(gameDoc: any, viewerSessionId?: string): any {
    const summary = {
      _id: gameDoc._id.toString(),
      name: gameDoc.name || "Unnamed Game",
      hostPlayerName: gameDoc.hostPlayerName, // Include host information
      status: gameDoc.status || "waiting_for_players",
      players: [] as any[], // Will be populated below without sessionId
      // Lean query results skip the schema's gameOptions default, so a document may have none
      gameOptions: gameDoc.gameOptions || {
        systemsToGenerate: 4,
        planetsPerSystem: 4,
        galaxySize: engine.GalaxySizeOption.SMALL,
        distributePlanetsEvenly: true,
        quickStart: false,
        gameSpeed: engine.GameSpeed.NORMAL,
        opponentOptions: [
          { name: "", type: -1 }, // Player 2: Open
          { name: "", type: -2 }, // Player 3: Closed
          { name: "", type: -2 }, // Player 4: Closed
        ],
      },
      createdAt: gameDoc.createdAt,
      lastActivity: gameDoc.lastActivity,
      started: gameDoc.status === "in_progress",
      ended: gameDoc.status === "completed",
      // Whether the viewer is one of the players; other players' session ids never leave the server
      isMember:
        viewerSessionId !== undefined && (gameDoc.players || []).some((p: any) => p.sessionId === viewerSessionId),
    };

    // Clean up player data - only send name and position, NOT sessionId
    // This matches the old game_controller.js logic (line 280-283)
    // Also add 'connected' field based on 'isActive' for frontend compatibility
    if (gameDoc.players) {
      for (const player of gameDoc.players) {
        summary.players.push({
          name: player.name,
          position: player.position,
          connected: player.isActive || false, // Map isActive to connected for frontend
        });
      }
    }

    return summary;
  }

  // ==========================================
  // Command/Event Architecture
  // ==========================================

  /**
   * Core game state update logic that advances time and optionally processes a command.
   * This method is used by both time advancement and command processing paths to avoid duplication.
   *
   * @param gameId - ID of the game
   * @param options - Optional parameters for command processing; `receivedAt` is when the
   *   command arrived (server clock), used to accept a SEND_SHIPS command's client cycle;
   *   `gameSpeed` switches the game to that speed once time has advanced (at the old speed);
   *   `resign` resigns the session's player once time has advanced
   *   `connectedSessionIds` the sessions connected to the game. While some non-destroyed human
   *   is not among them the game is paused (#100): the clock moves to now without advancing,
   *   so the paused time is never played out, and a command applies at the paused cycle.
   *   Without it time always advances.
   * @returns GameResult with events, destroyed players, and game end conditions
   *
   * Time always advances to the server's own clock: a client cycle ahead of it would move the
   * game's clock forward for every player.
   */
  static async advanceGameStateWithOptionalCommand(
    gameId: string,
    options?: {
      sessionId?: string;
      command?: GameCommand;
      receivedAt?: number;
      gameSpeed?: engine.GameSpeed;
      resign?: boolean;
      connectedSessionIds?: ReadonlySet<string>;
    },
  ): Promise<
    GameResult & {
      events?: ClientEvent[];
      currentCycle?: number;
      destroyedPlayers?: engine.PlayerData[];
      gameEndConditions?: engine.GameEndConditions;
      resignedPlayer?: engine.PlayerData;
      /** A human was missing: the advance only moved the clock, and played no time. */
      paused?: boolean;
      /** The game has ended or no longer exists, so no later advance of it can succeed. */
      gameNotRunning?: boolean;
    }
  > {
    try {
      // Variables to store results from the transform function
      let wasPaused = false;
      let notInProgress: boolean = false;
      let allEvents: ClientEvent[] = [];
      let modelData: engine.ModelData | null = null;
      let playerName: string = "";
      let commandError: CommandResultError | null = null;
      let destroyedPlayers: PlayerData[] = [];
      let gameEndConditions: GameEndConditions = { gameEnded: false, winningPlayer: null, allHumansDestroyed: false };
      let aiCommandResults: engine.AICommandResult[] = [];
      let resignedPlayer: PlayerData | undefined;

      // Use concurrency protection to safely update game state
      const updatedGame = await saveGameWithConcurrencyProtection(ServerGameModel, gameId, async (game) => {
        // A retry starts over on the fresh game
        commandError = null;
        notInProgress = false;
        resignedPlayer = undefined;

        // If a command, speed change or resignation is being processed, validate the player
        const dbPlayer = options?.sessionId ? game.players?.find((p) => p.sessionId === options.sessionId) : undefined;
        if ((options?.command || options?.gameSpeed !== undefined || options?.resign) && options?.sessionId) {
          if (!dbPlayer) {
            commandError = {
              message: "Player not found in game",
              code: "INVALID_PLAYER" as any,
              possibleDesync: false,
            };
            return null; // No changes
          }
          playerName = dbPlayer.name;
        }

        if (options?.resign && (!dbPlayer || dbPlayer.destroyed)) {
          commandError = {
            message: dbPlayer ? "Player has already been destroyed" : "Session ID is required",
            code: "INVALID_OPERATION" as any,
            possibleDesync: false,
          };
          return null; // No changes
        }

        if (game.status !== "in_progress") {
          notInProgress = true;
          commandError = {
            message: "Game is not in progress",
            code: "INVALID_OPERATION" as any,
            possibleDesync: false,
          };
          return null; // No changes
        }

        // STEP 1: Advance game time (always happens)
        const gameModelData = GameModel.constructGridWithModelData(game.gameState as any);
        const msPerCycle =
          EngineGameController.GAME_SPEED_MS_PER_CYCLE[
            gameModelData.modelData.gameOptions.gameSpeed as keyof typeof EngineGameController.GAME_SPEED_MS_PER_CYCLE
          ] || EngineGameController.MS_PER_CYCLE_DEFAULT;

        // A SEND_SHIPS command launches at its client cycle when that is close enough to the
        // server's cycle when the command arrived (taken before this advance, so the server's
        // own processing time doesn't count against the client; see clientCycleTolerance.ts)
        const commandClientCycle =
          options?.command?.type === GameCommandType.SEND_SHIPS ? options.command.clientCycle : undefined;
        // Always to the server's own time; a client's cycle never moves the game's clock.
        // While the game is paused it only moves the clock, so the paused time isn't played out.
        const paused =
          !!options?.connectedSessionIds && hasDisconnectedHuman(game.players, options.connectedSessionIds);
        wasPaused = paused;
        const serverCycleAtReceipt =
          typeof commandClientCycle !== "number"
            ? undefined
            : paused
              ? gameModelData.modelData.currentCycle
              : EngineGameController.startModelSnapshot(gameModelData.modelData, options?.receivedAt).currentCycle;
        let timeBasedEvents: ClientEvent[] = [];
        destroyedPlayers = [];
        gameEndConditions = { gameEnded: false, winningPlayer: null, allHumansDestroyed: false };
        aiCommandResults = [];
        if (paused) {
          engine.resetGameSnapshotTime(gameModelData);
        } else {
          const timeAdvanceResult = advanceGameModelTime(gameModelData);
          timeBasedEvents = timeAdvanceResult.events || [];
          destroyedPlayers = timeAdvanceResult.destroyedPlayers;
          gameEndConditions = timeAdvanceResult.gameEndConditions;
          aiCommandResults = timeAdvanceResult.aiCommandResults || [];
        }

        // Start with time-based events
        allEvents = [...timeBasedEvents];

        // A speed change applies from the time just advanced to: the time before it ran at the
        // old speed (see adjustGameSpeed())
        if (options?.gameSpeed !== undefined) {
          gameModelData.modelData.gameOptions.gameSpeed = options.gameSpeed;
        }

        // STEP 2: Process command if provided
        if (options?.command) {
          // Process command with full ModelData (mutations will persist)
          const launchCycle =
            serverCycleAtReceipt === undefined
              ? undefined
              : acceptedLaunchCycle({
                  clientCycle: commandClientCycle,
                  serverCycleAtReceipt,
                  serverCycleNow: gameModelData.modelData.currentCycle,
                  msPerCycle,
                });
          const commandResult = CommandProcessor.processCommand(
            gameModelData.modelData,
            gameModelData.grid,
            options.command,
            launchCycle === undefined ? undefined : { launchCycle },
          );

          if (!commandResult.success) {
            commandError = commandResult.error || {
              message: "Command processing failed",
              code: "PROCESSING_FAILED" as any,
              possibleDesync: false,
            };
            return null; // No changes
          }

          // Add command events to the list
          const commandEvents = commandResult.events || [];
          allEvents = [...allEvents, ...commandEvents];
        }

        // STEP 2b: Resign the player at the time just advanced to; their record changes in the same save
        // (as do the records of any players destroyed by the advance, below)
        let players: IPlayer[] | undefined;
        if (options?.resign && dbPlayer) {
          let enginePlayer = gameModelData.modelData.players.find((p: PlayerData) => p.id === dbPlayer.Id);
          if (!enginePlayer) {
            // Destroyed by this very advance: resign them once, not also as destroyed
            enginePlayer = destroyedPlayers.find((p: PlayerData) => p.id === dbPlayer.Id);
            if (enginePlayer) {
              destroyedPlayers = destroyedPlayers.filter((p: PlayerData) => p.id !== dbPlayer.Id);
            }
          }
          if (!enginePlayer) {
            commandError = {
              message: "Player not found in game state",
              code: "INVALID_PLAYER" as any,
              possibleDesync: false,
            };
            return null; // No changes
          }
          engine.Player.resignPlayer(enginePlayer);
          resignedPlayer = enginePlayer;
          players = plainPlayers(game.players).map((p) =>
            p.sessionId === options.sessionId ? { ...p, destroyed: true } : p,
          );
        }

        // Players destroyed by this advance are marked in the same save as the new game state
        const destroyedIds = new Set(destroyedPlayers.map((p: PlayerData) => p.id));
        if (destroyedIds.size > 0) {
          players = (players ?? plainPlayers(game.players)).map((p) =>
            destroyedIds.has(p.Id) ? { ...p, destroyed: true } : p,
          );
        }

        // STEP 3: Calculate and store rolling event checksums for all affected players
        const affectedPlayerIds = new Set<string>();
        for (const event of allEvents) {
          for (const playerId of event.affectedPlayerIds) {
            affectedPlayerIds.add(playerId as string);
          }
        }

        for (const playerId of affectedPlayerIds) {
          const playerEvents = allEvents.filter((e) => e.affectedPlayerIds.includes(playerId));
          const gamePlayer = gameModelData.modelData.players.find((p: PlayerData) => p.id === playerId);
          if (gamePlayer && playerEvents.length > 0) {
            const previousChecksum = gamePlayer.lastEventChecksum || "";
            gamePlayer.lastEventChecksum = calculateRollingEventChecksum(playerEvents, previousChecksum);
          }
        }

        modelData = gameModelData.modelData;

        // Return ONLY the data to update in the database (single atomic save)
        return {
          gameState: gameModelData.modelData,
          lastActivity: new Date(),
          ...(options?.gameSpeed !== undefined && { "gameOptions.gameSpeed": options.gameSpeed }),
          ...(players && { players }),
          ...(gameEndConditions.gameEnded && { status: "completed" as const }),
        };
      });

      // Check if there was an error during command processing
      if (commandError) {
        const { message, code, possibleDesync } = commandError;

        // Persist failed command for debugging (fire-and-forget)
        if (options?.command) {
          eventPersistenceService.persistCommandAndEvents(
            gameId,
            options.command,
            {
              success: false,
              error: commandError,
              events: [],
            },
            0, // gameCycle unknown for failed commands (state may not have loaded)
          );
        }

        return {
          success: false,
          error: message,
          errorCode: code,
          possibleDesync,
          ...(notInProgress ? { gameNotRunning: true } : {}),
        };
      }

      // Log appropriate message
      if (options?.command) {
        logger.info(
          `Processed ${options.command.type} command for player ${playerName} in game ${gameId} (${allEvents.length} total events)`,
        );
      } else {
        logger.info(`Advanced game time for game ${gameId} (${allEvents.length} events generated)`);
      }

      // Persist commands and events for debugging (fire-and-forget)
      const currentCycleForPersistence = modelData!.currentCycle || 0;

      // Persist AI command results from time advancement (computer player actions)
      for (const aiResult of aiCommandResults) {
        eventPersistenceService.persistCommandAndEvents(
          gameId,
          aiResult.command,
          aiResult.result,
          currentCycleForPersistence,
        );
      }

      if (options?.command) {
        // Separate time-based events from command events
        const commandEventTypes = new Set(
          allEvents.filter((e) => e.sourceCommandId === options.command!.commandId).map((e) => e),
        );
        const timeBasedEvents = allEvents.filter((e) => !commandEventTypes.has(e));

        // Persist time-based events first (from advanceGameModelTime)
        if (timeBasedEvents.length > 0) {
          eventPersistenceService.persistEvents(gameId, timeBasedEvents, currentCycleForPersistence, "server");
        }

        // Persist the command + its events together
        const commandResult = {
          success: true as const,
          events: [...commandEventTypes],
        };
        eventPersistenceService.persistCommandAndEvents(
          gameId,
          options.command,
          commandResult,
          currentCycleForPersistence,
        );
      } else if (allEvents.length > 0) {
        // Time advancement only — persist server-generated events
        eventPersistenceService.persistEvents(gameId, allEvents, currentCycleForPersistence, "server");
      }

      return {
        success: true,
        game: updatedGame,
        gameData: modelData!,
        events: allEvents,
        currentCycle: modelData!.currentCycle || 0,
        destroyedPlayers,
        gameEndConditions,
        resignedPlayer,
        paused: wasPaused,
      };
    } catch (error) {
      const errorContext = options?.command ? `command ${options.command.type}` : "time advancement";
      logger.error(`advanceGameStateWithOptionalCommand error for ${errorContext}:`, error);
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
        ...(isGameNotFound(error) && { gameNotRunning: true }),
      };
    }
  }

  /**
   * Handle a game command using the new event-driven architecture
   *
   * @param sessionId - Session ID of the player issuing the command
   * @param gameId - ID of the game
   * @param command - The game command to process
   * @param receivedAt - When the command arrived (server clock); a SEND_SHIPS command's
   *   client cycle is accepted relative to the server's cycle then
   * @param connectedSessionIds - The sessions in the game's room: with a human missing the game
   *   is paused, and the command applies without advancing time
   * @returns GameResult with events to broadcast and checksum
   */
  static async handleGameCommand(
    sessionId: string,
    gameId: string,
    command: GameCommand,
    receivedAt?: number,
    connectedSessionIds?: ReadonlySet<string>,
  ): Promise<
    GameResult & {
      events?: ClientEvent[];
      currentCycle?: number;
      destroyedPlayers?: engine.PlayerData[];
      gameEndConditions?: engine.GameEndConditions;
    }
  > {
    return this.advanceGameStateWithOptionalCommand(gameId, { sessionId, command, receivedAt, connectedSessionIds });
  }

  // ==========================================
  // Session Management
  // ==========================================

  static async touchSession(sessionId: string): Promise<void> {
    try {
      await SessionModel.findOneAndUpdate({ sessionId }, { lastActivity: new Date() }, { upsert: true });
    } catch (error) {
      logger.error("TouchSession Error:", error);
    }
  }

  static async cleanupExpiredSessions(timeout: number): Promise<void> {
    try {
      const cutoffDate = new Date(Date.now() - timeout);
      const result = await SessionModel.deleteMany({
        lastActivity: { $lt: cutoffDate },
      });

      if (result.deletedCount > 0) {
        logger.info(`Cleaned up ${result.deletedCount} expired sessions`);
      }
    } catch (error) {
      logger.error("Error cleaning up expired sessions:", error);
    }
  }

  // ==========================================
  // Legacy Cleanup Methods
  // ==========================================

  static async cleanupOldGames(): Promise<void> {
    try {
      const cleanupConfig = getBackendConfig().game.cleanupOldGames;
      const maxAge = cleanupConfig.maxAgeHours;
      const cutoffDate = new Date(Date.now() - maxAge * 60 * 60 * 1000);

      // Find stale, non-active games first so we can cascade delete related event-sourcing data.
      const staleGames = await ServerGameModel.find(
        {
          lastActivity: { $lt: cutoffDate },
          status: { $ne: "in_progress" },
        },
        { _id: 1 },
      ).lean();

      const staleGameIds = staleGames.map((g) => g._id.toString());

      if (staleGameIds.length > 0) {
        const sequenceCounterIds = staleGameIds.map((id) => `game:${id}`);

        const [deleteGameResult, deleteEventResult, deleteCommandResult, deleteSequenceCounterResult] =
          await Promise.all([
            ServerGameModel.deleteMany({ _id: { $in: staleGameIds } }),
            GameEvent.deleteMany({ gameId: { $in: staleGameIds } }),
            GameCommandLog.deleteMany({ gameId: { $in: staleGameIds } }),
            SequenceCounter.deleteMany({ _id: { $in: sequenceCounterIds } }),
          ]);

        logger.info(
          `Cleaned up ${deleteGameResult.deletedCount} old games and related data (events=${deleteEventResult.deletedCount}, commands=${deleteCommandResult.deletedCount}, sequenceCounters=${deleteSequenceCounterResult.deletedCount})`,
        );
      }

      if (staleGameIds.length === 0) {
        logger.debug("No old games found for cleanup");
      }
    } catch (error) {
      logger.error("Error during game cleanup:", error);
    }
  }

  static startGameCleanup(): void {
    try {
      const cleanupConfig = getBackendConfig().game.cleanupOldGames;

      if (cleanupConfig.enabled) {
        setInterval(async () => {
          await GameController.cleanupOldGames();
        }, cleanupConfig.checkIntervalSeconds * 1000);

        logger.info("Game cleanup scheduler started");
      }
    } catch (error) {
      logger.warn("Game cleanup config not found, skipping cleanup scheduler");
    }
  }
}
