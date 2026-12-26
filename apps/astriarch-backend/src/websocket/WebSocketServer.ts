import WebSocket from "ws";
import { Server } from "http";
import { parse as parseCookie } from "cookie";
import * as signature from "cookie-signature";
import { getBackendConfig } from "../config/environment";
import { logger } from "../utils/logger";
import { clockSyncEcho } from "../utils/clockSync";
import { Session, Game, IGame } from "../models";
import { ServerGameModel } from "../models/Game";
import { ChatMessageModel, IChatMessage } from "../models/ChatMessage";
import { HighScoreModel } from "../models/HighScore";
import { GameController, hasDisconnectedHuman } from "../controllers/GameControllerWebSocket";
import { v4 as uuidv4 } from "uuid";
import {
  MESSAGE_TYPE,
  Message,
  getMessageTypeName,
  ERROR_TYPE,
  type IGameResumedPayload,
  CHAT_MESSAGE_TYPE,
  type IMessage,
  // Import available type guards
  isCreateGameRequest,
  isJoinGameRequest,
  isStartGameRequest,
  isListGamesResponse,
  isGameStateUpdate,
  isErrorMessage,
  isGameSpeedAdjustment,
  // Import available payload types
  type ICreateGameRequestPayload,
  type IJoinGameRequestPayload,
  type IStartGameRequestPayload,
  type IChangeGameOptionsPayload,
  type IChangePlayerNamePayload,
  type IGameSpeedAdjustmentPayload,
  type IPlayerEliminatedPayload,
  constructClientGameModel,
  advanceGameModelTime,
  GameModel,
  GameSpeed,
  ModelData,
  type PlayerData,
  Player,
  GameController as EngineGameController,
  AdvanceGameClockResult,
  GameEndConditions,
  type ClientEvent,
  type ClientNotification,
  calculateRollingEventChecksum,
  calculateFleetCompositionHash,
  type IPlanetShipsChecksumCheckPayload,
  type SnapshotData,
  advanceGameModelTimeTo,
} from "astriarch-engine";
import { getPlayerId } from "../utils/player-id-helper";

export interface IConnectedClient {
  ws: WebSocket;
  sessionId: string;
  gameId?: string;
  playerId?: string;
  /** When the client's last message or protocol pong arrived (the 30s sweep's liveness check). */
  lastPing: Date;
  upgradeReq?: any; // For backward compatibility with cookie parsing
  /** The tail of this client's message queue: its messages are handled one at a time, in arrival order (#93). */
  inbox: Promise<void>;
  /** Set as soon as the connection closes (or times out): messages still queued are dropped. */
  closed: boolean;
}

export class WebSocketServer {
  private static instance: WebSocketServer;
  private wss: WebSocket.Server;
  private clients: Map<string, IConnectedClient> = new Map();
  private sessionLookup: Map<string, string> = new Map(); // sessionId -> clientId mapping
  private gameRooms: Map<string, Set<string>> = new Map(); // gameId -> sessionIds
  private chatRooms: Map<string, Set<string>> = new Map(); // gameId -> sessionIds (null for lobby)
  private pingInterval?: NodeJS.Timeout;
  /** Plays every running game's time, so no client has to (#123). See startGameClock(). */
  private gameClockInterval?: NodeJS.Timeout;
  /** Games in progress since this server started or resumed them: the ones the game clock advances. */
  private runningGames: Set<string> = new Set();
  /** Games the game clock is advancing now: a slow advance isn't overlapped by the next tick. */
  private gameClockInFlight: Set<string> = new Set();
  /** When the game clock's timer last finished advancing each game (ms since the epoch). */
  private gameClockTickAt: Map<string, number> = new Map();
  /** When the game clock last advanced each game, by its timer or the ping fallback, or started it (ms). */
  private gameClockAdvancedAt: Map<string, number> = new Map();
  /**
   * Games the clock's last advance found paused (a human missing, #100): it only moved their
   * clock. The clock checks them again every GAME_CLOCK_PAUSED_RECHECK_MS instead of every tick,
   * and at once when a resume brings everyone back.
   */
  private pausedGames: Set<string> = new Set();
  /** Games resumed while the clock's advance of them was running: that advance's "paused" result is stale. */
  private resumedWhileAdvancing: Set<string> = new Set();

  /** How often the game clock advances each running game (ms). */
  static readonly GAME_CLOCK_INTERVAL_MS = 10_000;
  /** A game the clock hasn't advanced for longer than this is advanced by its players' pings (ms). */
  static readonly GAME_CLOCK_LATE_MS = 15_000;
  /**
   * How often the clock checks a paused game (ms). An advance of a paused game plays nothing but
   * still saves it; checking it is what notices a pause that ended some other way than a resume.
   */
  static readonly GAME_CLOCK_PAUSED_RECHECK_MS = 60_000;

  constructor(server: Server) {
    this.wss = new WebSocket.Server({ server });
    this.setupWebSocketServer();
    this.startPingInterval();
    this.startGameClock();
    WebSocketServer.instance = this;
  }

  public static getInstance(): WebSocketServer | null {
    return WebSocketServer.instance || null;
  }

  private setupWebSocketServer(): void {
    this.wss.on("connection", (ws: WebSocket, req: any) => {
      const clientId = uuidv4();
      const sessionId = this.extractSessionId(req) || clientId;

      logger.info(`New WebSocket connection established. SessionId: ${sessionId}`);

      const client: IConnectedClient = {
        ws,
        sessionId,
        lastPing: new Date(),
        upgradeReq: req, // Store for cookie parsing compatibility
        inbox: Promise.resolve(),
        closed: false,
      };

      this.clients.set(clientId, client);
      this.sessionLookup.set(sessionId, clientId);

      ws.on("message", (data: string) => {
        void this.receiveMessage(clientId, data);
      });

      // The answer to the sweep's protocol ping. The browser sends it from its network stack,
      // so a tab whose timers are throttled in the background still counts as alive.
      ws.on("pong", () => {
        client.lastPing = new Date();
      });

      ws.on("close", () => {
        this.handleDisconnection(clientId);
      });

      ws.on("error", (error) => {
        logger.error(`WebSocket error for session ${sessionId}:`, error);
        this.handleDisconnection(clientId);
      });
    });
  }

  private extractSessionId(req: any): string | null {
    // Extract session ID from signed cookies similar to old app.js
    try {
      if (req.headers.cookie) {
        logger.info("Raw cookies received:", req.headers.cookie);

        const cookieSecret = getBackendConfig().cookie.secret;

        // Parse the cookies first
        const cookies = parseCookie(req.headers.cookie);
        logger.info("Parsed cookies:", cookies);

        // Get the signed connect.sid cookie
        const signedSessionCookie = cookies["connect.sid"];
        if (signedSessionCookie) {
          logger.info("Signed cookie found:", signedSessionCookie);

          // Unsign the cookie using the same secret
          if (signedSessionCookie.startsWith("s:")) {
            try {
              const unsigned = signature.unsign(signedSessionCookie.slice(2), cookieSecret);
              if (unsigned !== false) {
                logger.info("Unsigned session ID:", unsigned);
                return unsigned;
              } else {
                logger.warn("Cookie signature verification failed");
              }
            } catch (error) {
              logger.warn("Failed to unsign cookie:", error);
            }
          }
        }

        logger.info("No valid signed session cookie found");
      } else {
        logger.info("No cookies in WebSocket request headers");
      }
    } catch (error) {
      logger.warn("Error extracting session ID:", error);
    }
    return null;
  }

  /**
   * Queues a message behind this client's earlier ones, so they are handled one at a time, in
   * arrival order (#93). Resolves once this message has been handled.
   */
  private receiveMessage(clientId: string, data: string): Promise<void> {
    // On arrival, before waiting behind this client's earlier messages: clock sync counts the wait
    // as server processing (serverSentAt − serverReceivedAt), so the round trip excludes it
    const receivedAt = Date.now();
    const client = this.clients.get(clientId);
    if (!client) {
      logger.warn(`Received message from unknown client: ${clientId}`);
      return Promise.resolve();
    }
    // On arrival: any frame shows the peer is there, even one waiting behind a slow message
    client.lastPing = new Date(receivedAt);

    client.inbox = client.inbox
      .then(() => this.handleMessage(clientId, data, receivedAt))
      .catch((error) => logger.error(`Error handling message from ${client.sessionId}:`, error));
    return client.inbox;
  }

  private async handleMessage(clientId: string, data: string, receivedAt: number): Promise<void> {
    const client = this.clients.get(clientId);
    if (!client) {
      logger.warn(`Received message from unknown client: ${clientId}`);
      return;
    }
    if (client.closed) {
      logger.info(`Dropping message queued before session ${client.sessionId} closed`);
      return;
    }

    try {
      // Touch session (like old app.js)
      await this.touchSession(client.sessionId);

      const parsedMessage = JSON.parse(data);
      const message: IMessage<unknown> = {
        type: parsedMessage.type,
        payload: parsedMessage.payload || {},
        sessionId: client.sessionId,
        timestamp: new Date(receivedAt),
      };

      logger.info(`${getMessageTypeName(message.type)} Message received from ${client.sessionId}:`, data.toString());

      await this.processMessage(clientId, client, message, receivedAt);
    } catch (error) {
      logger.error(`Error parsing message from ${client.sessionId}:`, data, error);
      this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, { message: "Invalid message format" }));
    }
  }

  private async processMessage(
    clientId: string,
    client: IConnectedClient,
    message: IMessage<unknown>,
    receivedAt: number,
  ): Promise<void> {
    // Answers go to the connection the message came on. Not looked up by session: a session's
    // newer connection replaces it in sessionLookup, and an older one closing used to unmap the
    // newer one, which then had every message dropped (#96).

    // IMPORTANT: Advance game time
    // - For ADVANCE_GAME_TIME: a client's fleet reached a planet it doesn't own, and it wants the
    //   arrival resolved now (the periodic advance is the server's game clock, startGameClock())
    // - For GAME_COMMAND: Time advancement happens inside the command handler atomically
    // Concurrency protection is now handled at the database level via optimistic locking
    if (this.isGameTimeAdvanceRequired(message.type) && client.gameId) {
      await this.advanceGameTimeAndBroadcastEvents(client.gameId);
    }

    // If this is a full state sync request (desync recovery), advance time and broadcast full state
    // Concurrency protection is now handled at the database level via optimistic locking
    if (this.isGameSyncRequired(message.type) && client.gameId) {
      await this.advanceGameTimeForSync(client.gameId);
    }

    switch (message.type) {
      case MESSAGE_TYPE.NOOP:
        // Echo back with server message (like old app.js)
        const counter =
          typeof message.payload === "object" && message.payload !== null && "counter" in message.payload
            ? (message.payload as any).counter
            : 0;
        const response = {
          ...(message.payload as object),
          message: "Hello From the Server",
          counter: counter + 1,
        };
        this.sendToClient(clientId, new Message(MESSAGE_TYPE.NOOP, response));
        break;

      case MESSAGE_TYPE.PING:
        // Send back PONG with updated client game model if player is in an active game
        await this.handlePing(clientId, message, receivedAt);
        break;

      case MESSAGE_TYPE.LIST_GAMES:
        await this.handleListGames(clientId, message);
        break;

      case MESSAGE_TYPE.CREATE_GAME:
        if (!isCreateGameRequest(message)) {
          this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, { message: "Invalid create game request" }));
          return;
        }
        await this.handleCreateGame(clientId, message);
        break;

      case MESSAGE_TYPE.JOIN_GAME:
        if (!isJoinGameRequest(message)) {
          this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, { message: "Invalid join game request" }));
          return;
        }
        await this.handleJoinGame(clientId, message);
        break;

      case MESSAGE_TYPE.START_GAME:
        if (!isStartGameRequest(message)) {
          this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, { message: "Invalid start game request" }));
          return;
        }
        await this.handleStartGame(clientId, message);
        break;

      case MESSAGE_TYPE.RESUME_GAME:
        await this.handleResumeGame(clientId, message);
        break;

      case MESSAGE_TYPE.CHANGE_GAME_OPTIONS:
        await this.handleChangeGameOptions(clientId, message as IMessage<IChangeGameOptionsPayload>);
        break;

      case MESSAGE_TYPE.CHANGE_PLAYER_NAME:
        await this.handleChangePlayerName(clientId, message as IMessage<IChangePlayerNamePayload>);
        break;

      case MESSAGE_TYPE.ADVANCE_GAME_TIME:
        await this.handleAdvanceGameTime(clientId, message, receivedAt);
        break;

      case MESSAGE_TYPE.SYNC_STATE:
        await this.handleSyncState(clientId, message);
        break;

      case MESSAGE_TYPE.GAME_COMMAND:
        await this.handleGameCommand(clientId, message, receivedAt);
        break;

      case MESSAGE_TYPE.PLANET_SHIPS_CHECKSUM_CHECK:
        await this.handlePlanetShipsChecksumCheck(clientId, message as IMessage<IPlanetShipsChecksumCheckPayload>);
        break;

      case MESSAGE_TYPE.CHAT_MESSAGE:
        await this.handleChatMessage(clientId, message);
        break;

      case MESSAGE_TYPE.GAME_SPEED_ADJUSTMENT:
        await this.handleGameSpeedAdjustment(clientId, message as IMessage<IGameSpeedAdjustmentPayload>);
        break;

      case MESSAGE_TYPE.EXIT_RESIGN:
        await this.handleExitResign(clientId, message);
        break;

      case MESSAGE_TYPE.LOGOUT:
        await this.handleLogout(clientId, message);
        break;

      default:
        logger.error(`Unhandled Message Type: ${message.type}`);
        this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, { message: "Unknown message type" }));
        break;
    }
  }

  // Helper methods
  private async touchSession(sessionId: string): Promise<void> {
    try {
      await Session.findOneAndUpdate({ sessionId }, { lastActivity: new Date() }, { upsert: true });
    } catch (error) {
      logger.error("TouchSession Error:", error);
    }
  }

  private getClientIdBySessionId(sessionId: string): string | null {
    return this.sessionLookup.get(sessionId) || null;
  }

  private async getPlayerNameBySessionId(gameId: string, sessionId: string): Promise<string> {
    try {
      if (!gameId) {
        return "Unknown Player";
      }

      const game = await Game.findById(gameId);
      if (!game || !game.players) {
        return "Unknown Player";
      }

      const player = game.players.find((p) => p.sessionId === sessionId);
      return player?.name || "Unknown Player";
    } catch (error) {
      logger.error("Error getting player name:", error);
      return "Unknown Player";
    }
  }

  // Real-time game management methods
  private isGameSyncRequired(messageType: MESSAGE_TYPE): boolean {
    // Only send full state sync when explicitly requested via SYNC_STATE (desync recovery)
    return messageType === MESSAGE_TYPE.SYNC_STATE;
  }

  private isGameTimeAdvanceRequired(messageType: MESSAGE_TYPE): boolean {
    // Advance game time for periodic updates only
    // Game commands handle their own time advancement internally
    // Checksum checks are read-only and advance in memory without persisting
    return messageType === MESSAGE_TYPE.ADVANCE_GAME_TIME;
  }

  /**
   * Handles the result of a game state update by broadcasting events and handling game over conditions.
   * This is shared logic used by both time advancement and command processing.
   */
  private async handleGameStateUpdateResult(
    gameId: string,
    result: Awaited<ReturnType<typeof GameController.advanceGameStateWithOptionalCommand>>,
    broadcastFullState: boolean = false,
  ): Promise<void> {
    if (!result.success) {
      logger.error(`Failed to update game state for ${gameId}: ${result.error}`);
      return;
    }

    const eventsToSend = result.events || [];
    const destroyedPlayers = result.destroyedPlayers || [];
    const gameEndConditions = result.gameEndConditions;
    const currentCycle = result.currentCycle || 0;
    const modelData = result.gameData;

    // Side effects happen ONLY AFTER successful save
    if (eventsToSend.length > 0) {
      logger.info(`Broadcasting ${eventsToSend.length} events for game ${gameId}`);
      await this.broadcastToAffectedPlayers(gameId, eventsToSend, currentCycle, "events", modelData!);
    }

    // Handle game over conditions AFTER successful save
    if (destroyedPlayers.length > 0 || gameEndConditions?.gameEnded) {
      await this.handleGameOverConditions(
        gameId,
        {
          destroyedPlayers,
          gameEndConditions: gameEndConditions!,
          events: eventsToSend,
          notifications: [],
          aiCommandResults: [],
        },
        result.game!,
      );
    }

    // Broadcast full game state for desync recovery (SYNC_STATE messages)
    if (broadcastFullState) {
      await this.broadcastGameStateUpdate(gameId);
    }
  }

  /**
   * Advances game time and optionally broadcasts full game state for desync recovery.
   * This is now a thin wrapper around the shared game state update logic.
   * @param gameId - The game to advance
   * @param broadcastFullState - If true, sends complete game state to all players (for SYNC_STATE)
   */
  private async advanceGameTime(
    gameId: string,
    broadcastFullState: boolean = false,
  ): Promise<Awaited<ReturnType<typeof GameController.advanceGameStateWithOptionalCommand>> | undefined> {
    try {
      // Use the shared method to advance game time (to the server's own time) without processing a command.
      // While a human is missing the game is paused: the clock only moves to now (#100).
      const result = await GameController.advanceGameStateWithOptionalCommand(gameId, {
        connectedSessionIds: this.connectedSessions(gameId),
      });

      // Handle broadcasting and game over conditions
      await this.handleGameStateUpdateResult(gameId, result, broadcastFullState);
      return result;
    } catch (error) {
      logger.error("Error advancing game time:", error);
      return undefined;
    }
  }

  private async advanceGameTimeAndBroadcastEvents(
    gameId: string,
  ): Promise<Awaited<ReturnType<typeof GameController.advanceGameStateWithOptionalCommand>> | undefined> {
    return this.advanceGameTime(gameId, false);
  }

  private async advanceGameTimeForSync(gameId: string): Promise<void> {
    await this.advanceGameTime(gameId, true);
  }

  private async broadcastGameStateUpdate(gameId: string): Promise<void> {
    try {
      logger.info(`Broadcasting game state update for game: ${gameId}`);

      const game = await Game.findById(gameId);
      if (!game) {
        logger.warn(`Game ${gameId} not found for state update`);
        return;
      }

      const gameRoom = this.gameRooms.get(gameId);
      if (!gameRoom) {
        logger.warn(`No game room found for game: ${gameId}`);
        return;
      }

      logger.info(`Game room has ${gameRoom.size} sessions: ${Array.from(gameRoom)}`);

      // Send updated client models to each connected player
      for (const sessionId of gameRoom) {
        const clientId = this.getClientIdBySessionId(sessionId);
        const client = clientId ? this.clients.get(clientId) : null;

        logger.info(`Session ${sessionId}: clientId=${clientId}, client.playerId=${client?.playerId}`);

        if (client?.playerId && clientId) {
          const clientGameModel = constructClientGameModel(game.gameState as any, client.playerId);

          // Debug: Log build queue data for the first planet
          const firstPlanetId = Object.keys(clientGameModel.mainPlayerOwnedPlanets)[0];
          if (firstPlanetId) {
            const firstPlanet = (clientGameModel.mainPlayerOwnedPlanets as any)[firstPlanetId];
            logger.info(`Build queue for planet ${firstPlanetId}: ${JSON.stringify(firstPlanet.buildQueue)}`);
          }

          const updateMessage = new Message(MESSAGE_TYPE.GAME_STATE_UPDATE, {
            clientGameModel,
            currentCycle: (game.gameState as any).currentCycle || 0,
          });
          this.sendToClient(clientId, updateMessage);
          logger.info(`Sent game state update to session ${sessionId} with playerId ${client.playerId}`);
        } else {
          logger.warn(`Skipping session ${sessionId}: missing client or playerId`);
        }
      }
    } catch (error) {
      logger.error("Error broadcasting game state update:", error);
    }
  }

  private sendToClient(clientId: string, message: Message<any>): void {
    const client = this.clients.get(clientId);
    if (!client || client.ws.readyState !== WebSocket.OPEN) return;

    try {
      client.ws.send(JSON.stringify(message));
    } catch (error) {
      logger.error(`Error sending message to ${clientId}:`, error);
    }
  }

  // Message handlers - Basic game management
  private async handleListGames(clientId: string, message: IMessage<unknown>): Promise<void> {
    try {
      const client = this.clients.get(clientId);
      if (!client) return;

      const games = await GameController.listLobbyGames({ sessionId: client.sessionId });
      this.sendToClient(clientId, new Message(MESSAGE_TYPE.LIST_GAMES, { games }));
    } catch (error) {
      logger.error("Error listing games:", error);
      this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, { message: "Failed to list games" }));
    }
  }

  private async handleCreateGame(clientId: string, message: IMessage<ICreateGameRequestPayload>): Promise<void> {
    try {
      const client = this.clients.get(clientId);
      if (!client) return;

      const { name, playerName } = message.payload;

      if (!name || !playerName) {
        this.sendToClient(
          clientId,
          new Message(MESSAGE_TYPE.ERROR, { message: "Game name and player name are required" }),
        );
        return;
      }

      const gameData = {
        name,
        players: [
          {
            name: playerName.substring(0, 20),
            sessionId: client.sessionId,
            position: 0,
          },
        ],
      };

      const game = await GameController.createGame(gameData);

      // Add client to game room
      client.gameId = game._id.toString();
      client.playerId = `player_0`;

      if (!this.gameRooms.has(game._id.toString())) {
        this.gameRooms.set(game._id.toString(), new Set());
      }
      this.gameRooms.get(game._id.toString())!.add(client.sessionId);

      // Send success response with game options to trigger view transition
      const createResponse = {
        gameId: game._id,
        gameOptions: game.gameOptions,
        name: game.name,
        playerPosition: 0,
      };

      this.sendToClient(clientId, new Message(MESSAGE_TYPE.CREATE_GAME, createResponse));

      // Update lobby players about new game
      await this.sendUpdatedGameListToLobbyPlayers(game);
    } catch (error) {
      logger.error("Error creating game:", error);
      this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, { message: "Failed to create game" }));
    }
  }

  private async handleJoinGame(clientId: string, message: IMessage<IJoinGameRequestPayload>): Promise<void> {
    try {
      const client = this.clients.get(clientId);
      if (!client) return;

      const { gameId, playerName } = message.payload;

      if (!gameId || !playerName) {
        this.sendToClient(
          clientId,
          new Message(MESSAGE_TYPE.ERROR, { message: "Game ID and player name are required" }),
        );
        return;
      }

      const result = await GameController.joinGame({
        gameId,
        sessionId: client.sessionId,
        playerName: playerName.substring(0, 20),
      });

      if (result.success && result.game) {
        const joinResponse = {
          success: true,
          gameId: gameId,
          gameOptions: result.game.gameOptions,
          name: result.game.name,
          playerPosition: result.playerPosition,
          _id: result.game._id,
        };

        this.sendToClient(clientId, new Message(MESSAGE_TYPE.JOIN_GAME, joinResponse));

        // Update client info
        client.gameId = gameId;
        client.playerId = result.playerId;

        // Add to game room
        if (!this.gameRooms.has(gameId)) {
          this.gameRooms.set(gameId, new Set());
        }
        this.gameRooms.get(gameId)!.add(client.sessionId);

        // Broadcast to other players
        this.broadcastToOtherPlayersInGame(
          result.game,
          client.sessionId,
          new Message(MESSAGE_TYPE.CHANGE_GAME_OPTIONS, joinResponse),
        );

        // Update lobby
        await this.sendUpdatedGameListToLobbyPlayers(result.game);

        // Send chat history to the newly joined player
        await this.sendChatHistory(clientId, gameId);
      } else {
        this.sendToClient(
          clientId,
          new Message(MESSAGE_TYPE.JOIN_GAME, {
            success: false,
            error: result.error || "Failed to join game",
          }),
        );
      }
    } catch (error) {
      logger.error("Error joining game:", error);
      this.sendToClient(
        clientId,
        new Message(MESSAGE_TYPE.JOIN_GAME, {
          success: false,
          error: "Failed to join game",
        }),
      );
    }
  }

  private async handleStartGame(clientId: string, message: IMessage<IStartGameRequestPayload>): Promise<void> {
    try {
      const client = this.clients.get(clientId);
      if (!client) return;

      // Get gameId from payload
      const gameId = message.payload.gameId;

      if (!gameId) {
        this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, { message: "Game ID is required" }));
        return;
      }

      const result = await GameController.startGame({
        sessionId: client.sessionId,
        gameId,
      });

      if (result.success && result.game) {
        this.markGameRunning(gameId);
        const playerId = getPlayerId(0);
        const clientGameModel = constructClientGameModel(result.game.gameState as any, playerId);
        // Send success response with game state
        const startResponse = {
          success: true,
          gameState: clientGameModel,
        };

        this.sendToClient(clientId, new Message(MESSAGE_TYPE.START_GAME, startResponse));

        // Send client models to each player (like old app.js)
        if (result.game && result.game.players) {
          for (const player of result.game.players) {
            // Only send to human players (not AI)
            if (!player.isAI && player.sessionId) {
              // Update client info for this player
              const playerClientId = this.getClientIdBySessionId(player.sessionId);
              const playerClient = playerClientId ? this.clients.get(playerClientId) : null;

              if (playerClient) {
                playerClient.gameId = gameId;
                playerClient.playerId = getPlayerId(player.position || 0);

                // Add to game room
                if (!this.gameRooms.has(gameId)) {
                  this.gameRooms.set(gameId, new Set());
                }
                this.gameRooms.get(gameId)!.add(player.sessionId);
              }

              // The host already had its START_GAME above; a second one made its client
              // handle the start twice (two "Game started!" notifications)
              if (playerClientId === clientId) {
                continue;
              }

              // The game state might be a GameModelData object with a modelData property,
              // or it might be the ModelData directly. Handle both cases.
              let modelData: any;
              if (result.game.gameState && typeof result.game.gameState === "object") {
                modelData = (result.game.gameState as any).modelData || result.game.gameState;
              } else {
                logger.warn("Invalid game state structure, skipping client model construction");
                continue;
              }

              // Construct the client-specific game model for this player
              const clientGameModel = constructClientGameModel(modelData, player.Id);

              const startMessage = new Message(MESSAGE_TYPE.START_GAME, {
                success: true,
                gameState: clientGameModel,
              });

              this.broadcastToSession(player.sessionId, startMessage);
            }
          }
        }

        // The game is no longer waiting: every lobby sees it leave the waiting list
        await this.sendUpdatedGameListToLobbyPlayers(result.game);
      } else {
        const errorResponse = {
          success: false,
          error: result.error || "Failed to start game",
        };
        logger.warn(`Start game ${gameId} failed for session ${client.sessionId}: ${errorResponse.error}`);
        this.sendToClient(clientId, new Message(MESSAGE_TYPE.START_GAME, errorResponse));
      }
    } catch (error) {
      logger.error("Error starting game:", error);
      const errorResponse = {
        success: false,
        error: "Failed to start game",
      };
      this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, errorResponse));
    }
  }

  private async handleResumeGame(clientId: string, message: IMessage<unknown>): Promise<void> {
    try {
      const client = this.clients.get(clientId);
      if (!client) return;

      const payload = message.payload as any;
      const gameId = payload.gameId;

      if (typeof gameId !== "string") {
        this.rejectResume(clientId, "Game ID is required");
        return;
      }

      const game = await Game.findById(gameId);
      if (game && game.status === "in_progress") {
        const room = this.gameRooms.get(gameId) ?? new Set<string>();
        const paused = hasDisconnectedHuman(game.players, room);
        // The resumer's own old socket stays in the room until the ping sweep removes it, so
        // only a different human in the room counts as someone advancing the game
        const otherHumanInRoom = (game.players || []).some(
          (p) => !p.isAI && !p.destroyed && !!p.sessionId && p.sessionId !== client.sessionId && room.has(p.sessionId),
        );
        // The server clock advances a running game with anyone in its room
        const clockAdvancing = this.runningGames.has(gameId) && room.size > 0;
        if (paused || (!otherHumanInRoom && !clockAdvancing)) {
          // The game was paused (some non-destroyed human was not connected, and the clock only
          // moves it) or nobody was advancing it: drop that time rather than play it out at the
          // next advance.
          await this.resetGameSnapshotTime(gameId);
        }
      }

      const result = await GameController.resumeGame({
        sessionId: client.sessionId,
        gameId,
      });

      if (result.success && result.gameData && result.player) {
        const clientGameModel = constructClientGameModel(result.gameData, result.player.Id);

        // Update client info for resumed game
        client.gameId = gameId;
        client.playerId = getPlayerId(result.player.position || 0);
        // A game from before this server started is played again from its resume
        this.markGameRunning(gameId);

        // Add to game room if not already there
        if (!this.gameRooms.has(gameId)) {
          this.gameRooms.set(gameId, new Set());
        }
        this.gameRooms.get(gameId)!.add(client.sessionId);

        this.sendToClient(
          clientId,
          new Message(MESSAGE_TYPE.RESUME_GAME, {
            clientGameModel,
            playerPosition: result.player.position,
          }),
        );

        // Send chat history to the resuming player
        await this.sendChatHistory(clientId, gameId);

        // Check if all human players are now connected after this player joined
        if (game && game.status === "in_progress") {
          const allHumansConnected = await this.areAllHumanPlayersConnected(game);
          const gameRoom = this.gameRooms.get(gameId);

          if (gameRoom) {
            if (allHumansConnected) {
              this.resumeGameClock(gameId);
              // The game's clock at resume, read after the snapshot reset above: the clients
              // that stayed connected re-anchor on it, so the pause isn't game time for them (#100)
              const resumed: IGameResumedPayload = {
                gameId,
                resumedAt: result.gameData.lastSnapshotTime,
                resumeCycle: result.gameData.currentCycle,
                gameSpeed: result.gameData.gameOptions?.gameSpeed,
              };
              // All players are now connected - notify everyone that the game has resumed
              for (const sessionId of gameRoom) {
                const notifyClientId = this.getClientIdBySessionId(sessionId);
                if (notifyClientId && notifyClientId !== clientId) {
                  // Don't send to the player who just resumed
                  this.sendToClient(notifyClientId, new Message(MESSAGE_TYPE.GAME_RESUMED, resumed));
                }
              }
            } else {
              // Still waiting for other players - notify this player the game is paused
              this.sendToClient(
                clientId,
                new Message(MESSAGE_TYPE.GAME_PAUSED, {
                  reason: "waiting_for_players",
                  gameId: gameId,
                }),
              );
            }
          }
        }
      } else {
        this.rejectResume(clientId, result.error || "Unable to find Game to Resume");
      }
    } catch (error) {
      logger.error("Error resuming game:", error);
      this.rejectResume(clientId, "Failed to resume game");
    }
  }

  private async handleChangeGameOptions(clientId: string, message: IMessage<IChangeGameOptionsPayload>): Promise<void> {
    try {
      const client = this.clients.get(clientId);
      if (!client) return;

      const { gameId, gameOptions, playerName } = message.payload;

      if (!gameId || !gameOptions) {
        this.sendToClient(
          clientId,
          new Message(MESSAGE_TYPE.ERROR, { message: "Game ID and game options are required" }),
        );
        return;
      }

      const result = await GameController.updateGameOptions({
        sessionId: client.sessionId,
        gameId,
        gameOptions,
        playerName,
      });

      if (result.success && result.game) {
        const optionsResponse = {
          gameOptions: result.game.gameOptions,
          name: result.game.name,
          gameId: result.game._id,
        };

        // Send success response to the player who changed options
        this.sendToClient(clientId, new Message(MESSAGE_TYPE.CHANGE_GAME_OPTIONS, optionsResponse));

        // Broadcast to other players in the game
        this.broadcastToOtherPlayersInGame(
          result.game,
          client.sessionId,
          new Message(MESSAGE_TYPE.CHANGE_GAME_OPTIONS, optionsResponse),
        );

        // Update lobby players about game changes
        await this.sendUpdatedGameListToLobbyPlayers(result.game);
      } else {
        this.sendToClient(
          clientId,
          new Message(MESSAGE_TYPE.ERROR, { message: result.error || "Failed to update game options" }),
        );
      }
    } catch (error) {
      logger.error("Error changing game options:", error);
      this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, { message: "Failed to update game options" }));
    }
  }

  private async handleChangePlayerName(clientId: string, message: IMessage<IChangePlayerNamePayload>): Promise<void> {
    try {
      const client = this.clients.get(clientId);
      if (!client) return;

      const { gameId, playerName } = message.payload;

      if (!gameId || !playerName) {
        this.sendToClient(
          clientId,
          new Message(MESSAGE_TYPE.ERROR, { message: "Game ID and player name are required" }),
        );
        return;
      }

      const result = await GameController.changePlayerName({
        sessionId: client.sessionId,
        gameId,
        playerName,
      });

      if (result.success && result.game) {
        const optionsResponse = {
          gameOptions: result.game.gameOptions,
          name: result.game.name,
          gameId: result.game._id,
        };

        // Send success response to the player who changed their name
        this.sendToClient(clientId, new Message(MESSAGE_TYPE.CHANGE_GAME_OPTIONS, optionsResponse));

        // Broadcast to other players in the game (following old game pattern)
        this.broadcastToOtherPlayersInGame(
          result.game,
          client.sessionId,
          new Message(MESSAGE_TYPE.CHANGE_GAME_OPTIONS, optionsResponse),
        );

        // Update lobby players about game changes
        await this.sendUpdatedGameListToLobbyPlayers(result.game);
      } else {
        this.sendToClient(
          clientId,
          new Message(MESSAGE_TYPE.ERROR, { message: result.error || "Failed to change player name" }),
        );
      }
    } catch (error) {
      logger.error("Error in handleChangePlayerName:", error);
      this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, { message: "Internal server error" }));
    }
  }

  private async handleGameSpeedAdjustment(
    clientId: string,
    message: IMessage<IGameSpeedAdjustmentPayload>,
  ): Promise<void> {
    try {
      const client = this.clients.get(clientId);
      if (!client || !client.gameId) {
        this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, { message: "Client not in a game" }));
        return;
      }

      const { newSpeed } = message.payload;

      // Prepare payload for GameController
      const payload = {
        gameId: client.gameId,
        newSpeed,
      };

      const result = await GameController.adjustGameSpeed(
        client.sessionId,
        payload,
        this.connectedSessions(client.gameId),
      );

      if (!result.success || !result.gameData) {
        this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, { message: result.error }));
        return;
      }

      // Events from advancing to the switch point (at the old speed) go out first
      await this.handleGameStateUpdateResult(client.gameId, result);

      // Broadcast the new speed and where it starts to all players in the game (including the
      // requester), so every client switches at the same point
      const speedUpdatePayload: IGameSpeedAdjustmentPayload = {
        newSpeed,
        playerId: client.playerId,
        switchedAt: result.gameData.lastSnapshotTime,
        switchCycle: result.gameData.currentCycle,
      };
      const speedUpdateMessage = new Message(MESSAGE_TYPE.GAME_SPEED_ADJUSTMENT, speedUpdatePayload);

      // Send to the requester
      this.sendToClient(clientId, speedUpdateMessage);

      // Broadcast to other players in the game
      if (result.game) {
        this.broadcastToOtherPlayersInGame(result.game, client.sessionId, speedUpdateMessage);
      }
    } catch (error) {
      logger.error("Error in handleGameSpeedAdjustment:", error);
      this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, { message: "Failed to adjust game speed" }));
    }
  }

  private async handleAdvanceGameTime(clientId: string, message: IMessage<unknown>, receivedAt: number): Promise<void> {
    const client = this.clients.get(clientId);
    if (!client) return;

    try {
      // NOTE: Game time has already been advanced by advanceGameTimeAndBroadcastEvents()
      // which is called before this handler (see processMessage method)
      // This handler just sends a success response back to the client
      logger.debug(`ADVANCE_GAME_TIME received for game ${client.gameId}`);

      const response = new Message(MESSAGE_TYPE.ADVANCE_GAME_TIME, {
        success: true,
        ...clockSyncEcho(message.payload, receivedAt),
      });

      this.sendToClient(clientId, response);
    } catch (error) {
      logger.error("handleAdvanceGameTime error:", error);
      this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, { message: "Advance game time failed" }));
    }
  }

  private async handleSyncState(clientId: string, message: IMessage<unknown>): Promise<void> {
    const client = this.clients.get(clientId);
    if (!client) return;

    try {
      if (!client.gameId) {
        this.rejectNotInGame(clientId, client, "SYNC_STATE");
        return;
      }

      // Full state sync for desync recovery only
      // This advances time AND broadcasts full state
      logger.info(`SYNC_STATE received for desync recovery in game ${client.gameId}`);

      const response = new Message(MESSAGE_TYPE.SYNC_STATE, {
        success: true,
      });

      this.sendToClient(clientId, response);
    } catch (error) {
      logger.error("handleSyncState error:", error);
      this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, { message: "Sync state failed" }));
    }
  }

  /**
   * Handle new GAME_COMMAND message type (event-driven architecture)
   */
  private async handleGameCommand(clientId: string, message: IMessage<unknown>, receivedAt: number): Promise<void> {
    const client = this.clients.get(clientId);
    if (!client) return;

    // Read the commandId up front so the catch path can echo it back; the client
    // uses it to roll back optimistic state and release a pending auto-queue.
    const commandId = (message.payload as { command?: { commandId?: string } } | undefined)?.command?.commandId;

    try {
      const payload = message.payload as { command: any; gameId: string };
      const { command, gameId } = payload;

      // Process the command using the new architecture
      // This now handles time advancement, command processing, and checksum calculation atomically
      const result = await GameController.handleGameCommand(
        client.sessionId,
        gameId,
        command,
        receivedAt,
        this.connectedSessions(gameId),
      );

      if (!result.success) {
        this.sendToClient(
          clientId,
          new Message(MESSAGE_TYPE.ERROR, {
            error: result.error || "Command failed",
            errorCode: result.errorCode,
            possibleDesync: result.possibleDesync,
            commandId: command.commandId,
          }),
        );
        return;
      }

      // Handle broadcasting and game over conditions
      await this.handleGameStateUpdateResult(gameId, result);

      // Send command acknowledgment to the client
      this.sendToClient(
        clientId,
        new Message(MESSAGE_TYPE.COMMAND_ACK, {
          commandId: command.commandId,
          timestamp: Date.now(),
          ...clockSyncEcho(message.payload, receivedAt),
        }),
      );

      logger.info(`Processed ${command.type} command for player ${client.sessionId} in game ${gameId}`);
    } catch (error) {
      logger.error("handleGameCommand error:", error);
      this.sendToClient(
        clientId,
        new Message(MESSAGE_TYPE.ERROR, {
          message: error instanceof Error ? error.message : "Unknown error occurred while processing command",
          commandId,
        }),
      );
    }
  }

  /**
   * Handle PLANET_SHIPS_CHECKSUM_CHECK message.
   * Compares the client's fleet composition hash with the server's state
   * advanced in-memory to the client's reported cycle (capped for safety).
   * This is a read-only operation — the DB is never written.
   */
  private async handlePlanetShipsChecksumCheck(
    clientId: string,
    message: IMessage<IPlanetShipsChecksumCheckPayload>,
  ): Promise<void> {
    const client = this.clients.get(clientId);
    if (!client) return;

    try {
      const { planetId, checksum, clientCycle } = message.payload;
      const gameId = client.gameId;

      if (!gameId) {
        this.rejectNotInGame(clientId, client, "PLANET_SHIPS_CHECKSUM_CHECK");
        return;
      }

      // Use lean() to get a plain JS object — this is a read-only path
      // that mutates in memory for time advancement but never persists.
      const game = await Game.findById(gameId).lean();
      if (!game || !game.gameState) {
        logger.warn(`Game ${gameId} not found for planet ships checksum check`);
        return;
      }

      const modelData = game.gameState as unknown as ModelData;

      // Verify the requesting player owns this planet
      const player = modelData.players.find((p: { id: string }) => p.id === client.playerId);
      if (!player || !player.ownedPlanetIds.includes(planetId)) {
        logger.warn(`Player ${client.playerId} does not own planet ${planetId}`);
        return;
      }

      // Validate clientCycle before using it in arithmetic
      if (typeof clientCycle !== "number" || !isFinite(clientCycle) || clientCycle < 0) {
        logger.warn(`Invalid clientCycle value from ${client.sessionId}: ${clientCycle}`);
        return;
      }

      // Determine how far to advance: use the client's reported cycle, capped
      // to prevent abuse (max 0.5 cycles beyond the server's own "now" calculation)
      const MAX_CYCLE_TOLERANCE = 0.5;
      const serverSnapshot = EngineGameController.startModelSnapshot(modelData);
      const maxAllowedCycle = serverSnapshot.currentCycle + MAX_CYCLE_TOLERANCE;
      const targetCycle = Math.min(clientCycle, maxAllowedCycle);

      // Only advance if the target is ahead of the persisted state
      if (targetCycle > modelData.currentCycle) {
        const cyclesElapsed = targetCycle - modelData.currentCycle;
        const snapshotData: SnapshotData = {
          newSnapshotTime: new Date().getTime(),
          cyclesElapsed,
          currentCycle: targetCycle,
        };

        // Advance in-memory only (mutates the loaded document, never saved back)
        const gameModelData = GameModel.constructGridWithModelData(modelData);
        advanceGameModelTimeTo(gameModelData, snapshotData);
      }

      // Now compare fleet hash against the (possibly advanced) model
      const planet = modelData.planets.find((p: { id: number }) => p.id === planetId);
      if (!planet) {
        logger.warn(`Planet ${planetId} not found in game ${gameId}`);
        return;
      }

      const serverShipIds = planet.planetaryFleet.starships.map((s: { id: string }) => s.id);
      const serverChecksum = calculateFleetCompositionHash(serverShipIds);
      const match = serverChecksum === checksum;

      if (!match) {
        logger.warn(
          `Fleet checksum mismatch for planet ${planetId} in game ${gameId}: ` +
            `client=${checksum}, server=${serverChecksum} ` +
            `(server has ${serverShipIds.length} ships, clientCycle=${clientCycle}, targetCycle=${targetCycle})`,
        );
      }

      this.sendToClient(
        clientId,
        new Message(MESSAGE_TYPE.PLANET_SHIPS_CHECKSUM_RESULT, {
          planetId,
          match,
        }),
      );
    } catch (error) {
      logger.error("handlePlanetShipsChecksumCheck error:", error);
    }
  }

  private async handleChatMessage(clientId: string, message: IMessage<unknown>): Promise<void> {
    const client = this.clients.get(clientId);
    if (!client) return;

    try {
      // Extract message content and gameId from payload
      const messagePayload = message.payload as { message: string; gameId: string };
      const chatText = messagePayload.message;
      const gameId = messagePayload.gameId;

      if (!chatText || !chatText.trim()) {
        logger.warn(`Empty chat message from ${client.sessionId}`);
        return;
      }

      if (!gameId) {
        logger.warn(`Chat message without gameId from ${client.sessionId}`);
        this.sendToClient(
          clientId,
          new Message(MESSAGE_TYPE.ERROR, {
            error: "CHAT_ERROR",
            message: "Game ID required for chat messages",
          }),
        );
        return;
      }

      // Verify the client is actually in this game
      if (client.gameId !== gameId) {
        logger.warn(`Chat message gameId mismatch for ${client.sessionId}: expected ${client.gameId}, got ${gameId}`);
        this.sendToClient(
          clientId,
          new Message(MESSAGE_TYPE.ERROR, {
            error: "CHAT_ERROR",
            message: "Invalid game session for chat",
          }),
        );
        return;
      }

      // Get player name from game document
      const playerName = await this.getPlayerNameBySessionId(gameId, client.sessionId);

      // Create and save chat message to database
      const chatDocument = new ChatMessageModel({
        gameId: gameId,
        playerName: playerName,
        message: chatText.trim(),
        messageType: "public", // Default to public chat
      });

      await chatDocument.save();
      logger.info(`Chat message saved to database from ${playerName}: ${chatText.trim()}`);

      // Create formatted chat message for broadcast
      const chatMessage = {
        id: chatDocument.id || uuidv4(), // Use mongoose document id or fallback to uuid
        playerId: client.playerId || client.sessionId,
        playerName: playerName,
        message: chatText.trim(),
        timestamp: chatDocument.timestamp.getTime(),
        messageType: "public",
      };

      // Broadcast to all players in the game
      const gameRoom = this.gameRooms.get(gameId);
      if (gameRoom) {
        const chatBroadcast = new Message(MESSAGE_TYPE.CHAT_MESSAGE, chatMessage);

        for (const sessionId of gameRoom) {
          this.broadcastToSession(sessionId, chatBroadcast);
        }
      } else {
        logger.warn(`No game room found for gameId: ${gameId}`);
        // Echo back to sender only
        this.sendToClient(clientId, new Message(MESSAGE_TYPE.CHAT_MESSAGE, chatMessage));
      }
    } catch (error) {
      logger.error("Error handling chat message:", error);
      this.sendToClient(
        clientId,
        new Message(MESSAGE_TYPE.ERROR, {
          error: "CHAT_ERROR",
          message: "Failed to send chat message",
        }),
      );
    }
  }

  private async sendChatHistory(clientId: string, gameId: string): Promise<void> {
    try {
      // Retrieve recent chat messages for this game (last 50 messages)
      const chatHistory = await ChatMessageModel.find({ gameId }).sort({ timestamp: -1 }).limit(50).exec();

      // Convert to client format and reverse to show oldest first
      const chatMessages = chatHistory.reverse().map((chat) => ({
        id: chat.id,
        playerId: chat.playerName, // Using playerName as playerId for backward compatibility
        playerName: chat.playerName,
        message: chat.message,
        timestamp: chat.timestamp.getTime(),
        messageType: chat.messageType,
      }));

      if (chatMessages.length > 0) {
        logger.info(`Sending ${chatMessages.length} chat history messages to client ${clientId}`);

        // Send each chat message individually to populate the chat history
        for (const chatMessage of chatMessages) {
          this.sendToClient(clientId, new Message(MESSAGE_TYPE.CHAT_MESSAGE, chatMessage));
        }
      }
    } catch (error) {
      logger.error("Error retrieving chat history:", error);
    }
  }

  private async handleExitResign(clientId: string, message: IMessage<unknown>): Promise<void> {
    const client = this.clients.get(clientId);
    if (!client || !client.gameId || !client.sessionId) {
      logger.warn(`Exit/Resign attempted by client without active game session`);
      return;
    }

    const gameId = client.gameId;
    try {
      // Advances the game to now (or only moves the clock to now while it is paused), then
      // resigns the player, in one protected save
      const result = await GameController.resignPlayer(
        client.sessionId,
        gameId,
        new Set(this.gameRooms.get(gameId) ?? []),
      );
      if (!result.success || !result.resignedPlayer || !result.gameData) {
        logger.error(`Exit/resign failed in game ${gameId} for session ${client.sessionId}: ${result.error}`);
        this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, { message: "Failed to exit game" }));
        return;
      }
      const player = result.resignedPlayer;

      const score = EngineGameController.calculateEndGamePoints(result.gameData, player, false);

      // Persist high score entry for the resigning player
      this.saveHighScoreEntry(player.name, player.id, score, gameId, false);

      // Send GAME_OVER message to the resigning player
      const payload = {
        winningSerializablePlayer: null,
        playerWon: false,
        score,
        gameData: null, // No game data needed for destroyed players
      };
      this.sendToClient(clientId, new Message(MESSAGE_TYPE.GAME_OVER, payload));

      // Remove client from game room, so what follows goes to the other players only
      const gameRoom = this.gameRooms.get(gameId);
      if (gameRoom) {
        gameRoom.delete(client.sessionId);
        if (gameRoom.size === 0) {
          this.gameRooms.delete(gameId);
        }
      }

      // Clear client's game state
      client.gameId = undefined;
      client.playerId = undefined;

      // The other players get the events of the advance the resignation came after
      await this.handleGameStateUpdateResult(gameId, result);

      // Notify all other players about the resignation
      const remainingRoom = this.gameRooms.get(gameId);
      if (remainingRoom) {
        const playerEliminatedPayload: IPlayerEliminatedPayload = {
          playerName: player.name,
          playerId: player.id,
          gameId,
          reason: "resigned",
        };

        for (const sessionId of remainingRoom) {
          const otherClientId = this.getClientIdBySessionId(sessionId);
          if (otherClientId) {
            this.sendToClient(otherClientId, new Message(MESSAGE_TYPE.PLAYER_ELIMINATED, playerEliminatedPayload));
          }
        }
      }

      logger.info(`Player ${player.name} successfully resigned from game ${gameId}`);
    } catch (error) {
      logger.error("Error handling exit/resign:", error);
      this.sendToClient(clientId, new Message(MESSAGE_TYPE.ERROR, { message: "Failed to exit game" }));
    }
  }

  private async handleLogout(clientId: string, message: IMessage<unknown>): Promise<void> {
    // TODO: Implement logout
    logger.warn("handleLogout not yet implemented");
  }

  private async handlePing(clientId: string, message: IMessage<unknown>, receivedAt: number): Promise<void> {
    const client = this.clients.get(clientId);
    if (!client) return;

    // Send a lightweight PONG response with the timestamp and the clock-sync fields
    const pongPayload = {
      timestamp: new Date().toISOString(),
      ...clockSyncEcho(message.payload, receivedAt),
    };

    this.sendToClient(clientId, new Message(MESSAGE_TYPE.PONG, pongPayload));

    // After the answer, so the advance doesn't count in the ping's round trip
    if (client.gameId) this.advanceIfGameClockLate(client.gameId);
  }

  // Helper methods for game management
  /**
   * Sends every connected session its own lobby list: which in-progress games it sees, and whether it
   * is a member of each game (isMember), depend on the session.
   */
  private async sendUpdatedGameListToLobbyPlayers(gameDoc: any): Promise<void> {
    logger.debug("sendUpdatedGameListToLobbyPlayers for game:", gameDoc._id);

    try {
      const sessionIds = [...this.sessionLookup.keys()];
      if (sessionIds.length === 0) return;
      const lists = await GameController.listLobbyGamesForSessions(sessionIds);
      for (const [sessionId, games] of lists) {
        this.broadcastToSession(sessionId, new Message(MESSAGE_TYPE.GAME_LIST_UPDATED, { games }));
      }
    } catch (error) {
      logger.error("sendUpdatedGameListToLobbyPlayers error:", error);
    }
  }

  /**
   * Broadcasts events to affected players only.
   * Events are grouped by player based on their affectedPlayerIds array.
   * NOTE: Checksums must already be calculated and saved in the transaction before calling this method.
   */
  private async broadcastToAffectedPlayers(
    gameId: string,
    events: ClientEvent[],
    currentCycle: number,
    eventType: string = "events",
    modelData: ModelData,
  ): Promise<void> {
    try {
      if (!events || events.length === 0) {
        return;
      }

      // Group events by affected player
      const eventsByPlayer = new Map<string, ClientEvent[]>();

      for (const event of events) {
        // Use Set to deduplicate player IDs in case an event lists the same player multiple times
        const uniquePlayerIds = new Set(event.affectedPlayerIds);

        for (const playerId of uniquePlayerIds) {
          if (!eventsByPlayer.has(playerId)) {
            eventsByPlayer.set(playerId, []);
          }
          eventsByPlayer.get(playerId)!.push(event);
        }
      }

      logger.info(
        `Broadcasting ${events.length} ${eventType} to ${eventsByPlayer.size} affected players in game ${gameId}`,
      );

      // Send events to each affected player
      for (const [playerId, playerEvents] of eventsByPlayer.entries()) {
        // Find the client for this player
        let targetClient: IConnectedClient | null = null;
        for (const client of this.clients.values()) {
          if (client.playerId === playerId && client.gameId === gameId) {
            targetClient = client;
            break;
          }
        }

        if (!targetClient) {
          logger.warn(`No connected client found for player ${playerId} to send ${playerEvents.length} ${eventType}`);
          continue;
        }

        // Retrieve pre-calculated checksums from modelData (already persisted in transaction)
        let checksum = "";
        let playerStateChecksum: string | undefined;
        let playerChecksumComponents: { planets: string; fleets: string } | undefined;

        if (modelData) {
          const clientModel = constructClientGameModel(modelData, playerId);

          // Get the stored rolling checksum (already calculated and saved in transaction)
          checksum = clientModel.mainPlayer.lastEventChecksum || "";

          Player.calculateAndStoreChecksums(clientModel);
          playerStateChecksum = clientModel.clientModelChecksum;
          playerChecksumComponents = clientModel.checksumComponents;
        }

        // Send CLIENT_EVENT message with the events for this player
        const eventMessage = new Message(MESSAGE_TYPE.CLIENT_EVENT, {
          events: playerEvents,
          currentCycle,
          ...(checksum && { stateChecksum: checksum }),
          ...(playerStateChecksum && { clientModelChecksum: playerStateChecksum }),
          ...(playerChecksumComponents && { checksumComponents: playerChecksumComponents }),
        });

        const clientId = this.getClientIdBySessionId(targetClient.sessionId);
        if (clientId) {
          this.sendToClient(clientId, eventMessage);
          logger.info(`Sent ${playerEvents.length} ${eventType} to player ${playerId}`);
        }
      }

      // NOTE: Checksums are now calculated and saved atomically within the command transaction
      // No separate save needed here - checksums are already persisted with the game state
    } catch (error) {
      logger.error(`Error broadcasting ${eventType}:`, error);
    }
  }

  private async broadcastTimeBasedEvents(
    gameId: string,
    events: ClientEvent[],
    notifications: ClientNotification[],
    currentCycle: number,
    modelData: ModelData,
  ): Promise<void> {
    // Clients generate notifications locally, so we only broadcast events
    // Checksums are retrieved from stored values (calculated during time advancement)
    await this.broadcastToAffectedPlayers(gameId, events, currentCycle, "time-based events", modelData);
  }

  private broadcastToOtherPlayersInGame(game: IGame, sessionId: string, message: Message<any>): void {
    const playersBySessionKey = this.getOtherPlayersBySessionKeyFromGame(game, sessionId);
    this.broadcast(playersBySessionKey, message);
  }

  private getOtherPlayersBySessionKeyFromGame(
    game: IGame,
    currentPlayerSessionKey: string | null,
  ): Record<string, any> {
    const playersBySessionKey: Record<string, any> = {};
    for (const player of game.players) {
      if (player.sessionId && player.sessionId !== currentPlayerSessionKey) {
        playersBySessionKey[player.sessionId] = player;
      }
    }
    return playersBySessionKey;
  }

  // Broadcasting methods (like old app.js)
  public broadcast(playersBySessionKey: Record<string, any>, message: Message<any>): void {
    const data = JSON.stringify(message);
    for (const [sessionId, clientId] of this.sessionLookup.entries()) {
      if (sessionId in playersBySessionKey) {
        const client = this.clients.get(clientId);
        if (client && client.ws.readyState === WebSocket.OPEN) {
          client.ws.send(data);
        }
      }
    }
  }

  public broadcastToSession(playerSessionKey: string, message: Message<any>): void {
    const data = JSON.stringify(message);
    const clientId = this.sessionLookup.get(playerSessionKey);
    if (clientId) {
      const client = this.clients.get(clientId);
      if (client && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(data);
      }
    }
  }

  // Connection management
  private async handleDisconnection(clientId: string): Promise<void> {
    const client = this.clients.get(clientId);
    // Once per connection: `close` follows `error`, and the timeout sweep can run again meanwhile
    if (!client || client.closed) return;
    // Before the first await, so messages still queued are dropped from now on
    client.closed = true;

    // The session may already have a newer connection: a reconnect can open before this one's
    // close arrives or the sweep times it out. What the session shares with that connection
    // (sessionLookup, game-room membership, its status) is left alone (#96).
    try {
      // Check if this is a human player in an active game
      if (client.gameId && client.playerId) {
        await this.handlePlayerDisconnection(clientId, client);
      }

      // Update session status
      if (!this.hasOtherConnection(clientId, client.sessionId)) {
        await Session.findOneAndUpdate({ sessionId: client.sessionId }, { connectionStatus: "disconnected" });
      }
    } catch (error) {
      logger.error("Error handling disconnection:", error);
    } finally {
      // Unregistered even when a database call above failed. Checked here, after the awaits:
      // a newer connection may have resumed the game meanwhile.
      // Remove from game room if in one
      if (client.gameId && !this.hasOtherConnection(clientId, client.sessionId, client.gameId)) {
        const gameRoom = this.gameRooms.get(client.gameId);
        if (gameRoom) {
          gameRoom.delete(client.sessionId);
          if (gameRoom.size === 0) {
            this.gameRooms.delete(client.gameId);
          }
        }

        // TODO: Handle chat room leaving like old app.js
      }

      this.clients.delete(clientId);
      if (this.sessionLookup.get(client.sessionId) === clientId) {
        // Another open connection of this session (say an older tab) takes over
        const otherClientId = this.latestOtherConnection(clientId, client.sessionId);
        if (otherClientId) {
          this.sessionLookup.set(client.sessionId, otherClientId);
        } else {
          this.sessionLookup.delete(client.sessionId);
        }
      }
      logger.info(`Session ${client.sessionId} disconnected`);
    }
  }

  /**
   * Whether the session has an open connection other than `clientId`; with `gameId`, one in
   * that game.
   */
  private hasOtherConnection(clientId: string, sessionId: string, gameId?: string): boolean {
    return this.latestOtherConnection(clientId, sessionId, gameId) !== null;
  }

  /** The session's most recent open connection other than `clientId` (with `gameId`, in that game). */
  private latestOtherConnection(clientId: string, sessionId: string, gameId?: string): string | null {
    let latest: string | null = null;
    // Map order is insertion order: the last match is the most recent connection
    for (const [otherId, other] of this.clients) {
      if (otherId === clientId || other.closed || other.sessionId !== sessionId) continue;
      if (gameId !== undefined && other.gameId !== gameId) continue;
      latest = otherId;
    }
    return latest;
  }

  /**
   * Answers a request that needs the connection to be in a game, from one that isn't: a
   * reconnected client that hasn't resumed yet. The error tells the client to resume, rather
   * than leaving it waiting for an answer that never comes (#96).
   */
  private rejectNotInGame(clientId: string, client: IConnectedClient, request: string): void {
    logger.warn(`${request} from ${client.sessionId} without an active game: asking it to resume`);
    this.sendToClient(
      clientId,
      new Message(MESSAGE_TYPE.ERROR, {
        error: "Not in a game: resume it first",
        errorType: ERROR_TYPE.NOT_IN_GAME,
      }),
    );
  }

  /** Answer a failed RESUME_GAME so the client knows its pending resume ended (#96). */
  private rejectResume(clientId: string, error: string): void {
    this.sendToClient(
      clientId,
      new Message(MESSAGE_TYPE.ERROR, {
        error,
        errorType: ERROR_TYPE.RESUME_FAILED,
      }),
    );
  }

  private async handlePlayerDisconnection(clientId: string, client: IConnectedClient): Promise<void> {
    const game = await Game.findById(client.gameId);
    if (!game || game.status !== "in_progress") return;

    // Check if this is a human player
    const player = game.players?.find((p) => p.sessionId === client.sessionId);
    if (!player || player.isAI || player.destroyed) return;

    // After the await: the player may have reconnected and resumed meanwhile. Then nobody is
    // missing, and a notice would pause the others for a player who is already back.
    const gameId = client.gameId!;
    if (this.hasOtherConnection(clientId, client.sessionId, gameId)) return;

    // The pause starts now: first play the game up to now, while the player still counts as
    // connected (removed from the room afterwards). The others ran until they hear of the
    // pause, and the time from here to the resume is never played (#100).
    const result = await this.advanceGameTimeAndBroadcastEvents(gameId);
    if (this.hasOtherConnection(clientId, client.sessionId, gameId)) return;

    // The pause starts here, for the server and for the clients: leave the room before the
    // notice is sent (the finally block in handleDisconnection removes it again, harmlessly).
    const gameRoom = this.gameRooms.get(gameId);
    if (gameRoom) {
      gameRoom.delete(client.sessionId);
      if (gameRoom.size === 0) {
        this.gameRooms.delete(gameId);
      }
    }

    // The advance may have destroyed the leaving player or ended the game. The clients were told
    // (PLAYER_ELIMINATED / GAME_OVER), so a pause notice would stall them. If the advance failed,
    // fall back to the pre-advance state and send the notice.
    if (result?.success && result.game) {
      const advancedGame = result.game;
      const leaver = advancedGame.players?.find((p) => p.sessionId === client.sessionId);
      if (advancedGame.status !== "in_progress" || result.gameEndConditions?.gameEnded || leaver?.destroyed) {
        return;
      }
    }

    // Notify other players about the disconnection (don't change game state)
    await this.notifyForPlayerDisconnection(game, player);
  }

  private async notifyForPlayerDisconnection(game: IGame, disconnectedPlayer: any): Promise<void> {
    // Just notify all connected players - don't change game status
    const gameRoom = this.gameRooms.get(game.id);
    if (gameRoom) {
      for (const sessionId of gameRoom) {
        const clientId = this.getClientIdBySessionId(sessionId);
        if (clientId) {
          this.sendToClient(
            clientId,
            new Message(MESSAGE_TYPE.PLAYER_DISCONNECTED, {
              playerName: disconnectedPlayer.name,
              gameId: game.id,
            }),
          );
        }
      }
    }

    logger.info(`Notified players about ${disconnectedPlayer.name} disconnection in game ${game.id}`);
  }

  /**
   * The sessions in a game's room: a game with a non-destroyed human not among them is paused.
   * A snapshot taken at call time, not a live view (as in the resign path).
   */
  private connectedSessions(gameId: string | undefined): ReadonlySet<string> {
    return new Set<string>((gameId && this.gameRooms.get(gameId)) || []);
  }

  private async areAllHumanPlayersConnected(game: IGame): Promise<boolean> {
    const gameRoom = this.gameRooms.get(game.id);
    if (!gameRoom) return false;

    return !hasDisconnectedHuman(game.players, gameRoom);
  }

  private async resetGameSnapshotTime(gameId: string): Promise<void> {
    try {
      if (await GameController.resetGameSnapshotTime(gameId)) {
        logger.info(`Reset snapshot time for game ${gameId}: it was paused`);
      }
    } catch (error) {
      logger.error("Error resetting game snapshot time:", error);
    }
  }

  private async handleGameOverConditions(gameId: string, result: AdvanceGameClockResult, game: IGame): Promise<void> {
    try {
      logger.info(`Handling game over conditions for game ${gameId}`);

      // Note: Game status is now updated atomically in advanceGameTime transaction
      // The 'game' object passed here already has status='completed' if game ended

      // Handle destroyed players
      for (const destroyedPlayer of result.destroyedPlayers) {
        await this.handlePlayerDestruction(gameId, destroyedPlayer, game);
      }

      // If game has ended, handle game over for all players
      if (result.gameEndConditions.gameEnded) {
        await this.handleGameOver(gameId, result.gameEndConditions, game);
      }
    } catch (error) {
      logger.error("Error handling game over conditions:", error);
    }
  }

  private async handlePlayerDestruction(gameId: string, destroyedPlayer: PlayerData, game: IGame): Promise<void> {
    try {
      logger.info(`Player ${destroyedPlayer.name} (${destroyedPlayer.id}) has been destroyed in game ${gameId}`);

      // Find the corresponding database player
      const dbPlayer = game.players?.find((p) => p.Id === destroyedPlayer.id);
      if (!dbPlayer) {
        logger.warn(`Could not find database player for destroyed player ${destroyedPlayer.id}`);
        return;
      }

      // Calculate end game score for destroyed player
      const score = EngineGameController.calculateEndGamePoints(
        game.gameState as ModelData,
        destroyedPlayer,
        false, // playerWon = false for destroyed players
      );

      // Send GAME_OVER message to destroyed player if they're human
      if (dbPlayer.sessionId && !dbPlayer.isAI) {
        // Persist high score entry for the destroyed player
        this.saveHighScoreEntry(destroyedPlayer.name, destroyedPlayer.id, score, gameId, false);

        const clientId = this.sessionLookup.get(dbPlayer.sessionId);
        if (clientId) {
          const gameOverMessage = new Message(MESSAGE_TYPE.GAME_OVER, {
            winningPlayer: null,
            playerWon: false,
            score,
            gameData: null, // No game data needed for destroyed players
            allHumansDestroyed: false,
          });

          this.sendToClient(clientId, gameOverMessage);
          logger.info(`Sent GAME_OVER message to destroyed player ${destroyedPlayer.name}`);
        }
      }

      // Notify other players about the destruction
      const gameRoom = this.gameRooms.get(gameId);
      if (gameRoom) {
        const playerEliminatedPayload: IPlayerEliminatedPayload = {
          playerName: destroyedPlayer.name,
          playerId: destroyedPlayer.id,
          gameId,
          reason: "destroyed",
        };

        for (const otherSessionId of gameRoom) {
          // Skip the destroyed player
          if (otherSessionId === dbPlayer.sessionId) {
            continue;
          }

          const otherClientId = this.sessionLookup.get(otherSessionId);
          if (otherClientId) {
            this.sendToClient(otherClientId, new Message(MESSAGE_TYPE.PLAYER_ELIMINATED, playerEliminatedPayload));
            logger.info(`Notified ${otherSessionId} that player ${destroyedPlayer.name} was destroyed`);
          }
        }
      }
    } catch (error) {
      logger.error("Error handling player destruction:", error);
    }
  }

  private async handleGameOver(gameId: string, gameEndConditions: GameEndConditions, game: IGame): Promise<void> {
    try {
      logger.info(`Handling game over for game ${gameId}`);

      const gameRoom = this.gameRooms.get(gameId);
      if (!gameRoom) {
        logger.warn(`No game room found for completed game ${gameId}`);
        return;
      }

      const winnerId = gameEndConditions.winningPlayer?.id;
      const winnerPosition = game.players?.find((p) => p.Id === winnerId)?.position ?? null;

      // Send GAME_OVER messages to all remaining players
      for (const sessionId of gameRoom) {
        const clientId = this.sessionLookup.get(sessionId);
        if (!clientId) {
          continue;
        }

        const client = this.clients.get(clientId);
        if (!client || !client.playerId) {
          continue;
        }

        const dbPlayer = game.players?.find((p) => p.sessionId === sessionId);
        if (!dbPlayer) {
          continue;
        }

        // Determine if this player won
        const playerWon = gameEndConditions.winningPlayer?.id === client.playerId;

        // Calculate final score
        const gameModelData = GameModel.constructGridWithModelData(game.gameState as ModelData);
        const player = gameModelData.modelData.players.find((p: PlayerData) => p.id === client.playerId);
        if (!player) {
          continue;
        }

        const score = EngineGameController.calculateEndGamePoints(game.gameState as ModelData, player, playerWon);

        // A destroyed player's score was saved by handlePlayerDestruction. They stay in the room for
        // this final GAME_OVER, but saving again would give them a second entry (#124)
        if (!dbPlayer.isAI && !dbPlayer.destroyed) {
          this.saveHighScoreEntry(player.name, player.id, score, gameId, playerWon);
        }

        // Send GAME_OVER message
        const gameOverMessage = new Message(MESSAGE_TYPE.GAME_OVER, {
          winningPlayer: gameEndConditions.winningPlayer
            ? {
                id: gameEndConditions.winningPlayer.id,
                name: gameEndConditions.winningPlayer.name,
                position: winnerPosition,
              }
            : null,
          playerWon,
          score,
          gameData: constructClientGameModel(game.gameState as ModelData, client.playerId),
          allHumansDestroyed: gameEndConditions.allHumansDestroyed,
        });

        this.sendToClient(clientId, gameOverMessage);
        logger.info(`Sent GAME_OVER message to player ${dbPlayer.name} (won: ${playerWon})`);
      }

      // Clean up game room
      this.gameRooms.delete(gameId);
      this.chatRooms.delete(gameId);
      this.stopGameClock(gameId);

      logger.info(`Game ${gameId} completed and cleaned up`);
    } catch (error) {
      logger.error("Error handling game over:", error);
    }
  }

  private getClientBySessionId(sessionId: string): IConnectedClient | null {
    const clientId = this.sessionLookup.get(sessionId);
    if (!clientId) return null;
    return this.clients.get(clientId) || null;
  }

  /**
   * Persist a high score entry to the database (fire-and-forget).
   * Does not block game flow on failure.
   */
  private saveHighScoreEntry(
    playerName: string,
    playerId: string,
    playerPoints: number,
    gameId: string,
    playerWon: boolean,
  ): void {
    const entry = new HighScoreModel({
      playerName,
      playerId,
      playerPoints,
      playerWon,
      gameId,
    });
    entry.save().catch((err) => {
      logger.error("Failed to save high score entry:", err);
    });
  }

  private startPingInterval(): void {
    this.pingInterval = setInterval(() => {
      const now = new Date();
      const timeout = 30000; // 30 seconds

      for (const [clientId, client] of this.clients.entries()) {
        if (client.closed) continue;
        if (now.getTime() - client.lastPing.getTime() > timeout) {
          logger.warn(`Session ${client.sessionId} timed out`);
          // Closes the socket too, so the browser sees the close and reconnects. Left open, its
          // later messages were dropped as from an unknown client, and the game stalled (#96).
          // terminate() emits `close`; handleDisconnection runs once either way.
          try {
            client.ws.terminate();
          } catch (error) {
            logger.error(`Error terminating timed-out session ${client.sessionId}:`, error);
          }
          void this.handleDisconnection(clientId);
        } else {
          // Its pong refreshes lastPing (see the connection handler)
          try {
            client.ws.ping();
          } catch (error) {
            logger.error(`Error pinging session ${client.sessionId}:`, error);
          }
        }
      }
    }, 15000); // Check every 15 seconds
  }

  /**
   * Advances every running game with someone connected, every GAME_CLOCK_INTERVAL_MS (#123).
   * The computer players act only when the game's time is played, and the game used to be
   * played only when a client asked: the host's client sent ADVANCE_GAME_TIME every 10s, so a
   * game whose host had left stopped for everyone else. Each advance plays the time since the
   * last one (from the game's snapshot time), so a tick late or skipped loses nothing. While a
   * human is missing the advance only moves the clock (the game is paused, #100). A game nobody
   * is connected to is dropped, and played again when a player resumes it.
   */
  private startGameClock(): void {
    this.gameClockInterval = setInterval(() => {
      void this.advanceRunningGames();
    }, WebSocketServer.GAME_CLOCK_INTERVAL_MS);
  }

  private async advanceRunningGames(): Promise<void> {
    await Promise.all(
      [...this.runningGames].map(async (gameId) => {
        // Not for a game the advance found over
        if ((await this.advanceRunningGame(gameId)) && this.runningGames.has(gameId)) {
          this.gameClockTickAt.set(gameId, Date.now());
        }
      }),
    );
  }

  /**
   * The game clock's fallback (#123): a ping from one of a running game's players advances the
   * game when the clock hasn't for GAME_CLOCK_LATE_MS. The timer needs a process that keeps
   * running between messages; a platform that only gives it CPU time while it handles one (or a
   * timer that stopped) still gets the game played about every 20s, each client's ping interval.
   * Not awaited by the ping handler, which answers first: the client times the ping's round trip
   * to sync its clock, and an advance before the answer would skew it. An advance by the clock
   * that is still running is not late.
   */
  private advanceIfGameClockLate(gameId: string): void {
    if (!this.runningGames.has(gameId)) return;
    if (this.gameClockInFlight.has(gameId)) return;
    const advancedAt = this.gameClockAdvancedAt.get(gameId) ?? 0;
    if (Date.now() - advancedAt <= this.gameClockDueAfterMs(gameId, WebSocketServer.GAME_CLOCK_LATE_MS)) return;

    logger.warn(`Game clock is late for game ${gameId} (${Date.now() - advancedAt}ms): advancing it on a ping`);
    void this.advanceRunningGame(gameId);
  }

  /**
   * How long after the clock's last advance a game is due again (ms): `dueAfterMs` while it plays,
   * GAME_CLOCK_PAUSED_RECHECK_MS while paused.
   */
  private gameClockDueAfterMs(gameId: string, dueAfterMs: number): number {
    return this.pausedGames.has(gameId) ? WebSocketServer.GAME_CLOCK_PAUSED_RECHECK_MS : dueAfterMs;
  }

  /**
   * Advances one running game for the game clock, unless nobody is connected to it, an advance
   * of it by the clock is still running, or it is paused and not due a check. Resolves with
   * whether it advanced (or tried to) the game.
   */
  private async advanceRunningGame(gameId: string): Promise<boolean> {
    if (this.gameClockInFlight.has(gameId)) return false;
    if (!this.gameRooms.get(gameId)?.size) {
      // Only START_GAME and RESUME_GAME refill the room, and both mark the game running again
      this.stopGameClock(gameId);
      return false;
    }
    const sinceAdvanceMs = Date.now() - (this.gameClockAdvancedAt.get(gameId) ?? 0);
    // Half an interval of slack: the timer's tick comes 10s after the check began, plus its duration
    if (
      this.pausedGames.has(gameId) &&
      sinceAdvanceMs < WebSocketServer.GAME_CLOCK_PAUSED_RECHECK_MS - WebSocketServer.GAME_CLOCK_INTERVAL_MS / 2
    ) {
      return false;
    }

    this.gameClockInFlight.add(gameId);
    try {
      const result = await this.advanceGameTimeAndBroadcastEvents(gameId);
      // A resume during the advance makes its "paused" result stale
      const resumed = this.resumedWhileAdvancing.delete(gameId);
      // Not for a game the advance found over (stopGameClock already forgot it)
      if (this.runningGames.has(gameId)) {
        this.gameClockAdvancedAt.set(gameId, Date.now());
        if (result?.success && result.paused && !resumed) {
          this.pausedGames.add(gameId);
        } else if (result?.success) {
          this.pausedGames.delete(gameId);
        }
      }
      // Ended or deleted since it was started: stop advancing it
      if (result && !result.success && result.gameNotRunning) {
        this.stopGameClock(gameId);
      }
      return true;
    } catch (error) {
      logger.error(`Game clock failed to advance game ${gameId}:`, error);
      return false;
    } finally {
      this.gameClockInFlight.delete(gameId);
      this.resumedWhileAdvancing.delete(gameId);
    }
  }

  /** The game clock plays this game from now on (it started, or a player resumed it). */
  private markGameRunning(gameId: string): void {
    this.runningGames.add(gameId);
    this.gameClockAdvancedAt.set(gameId, Date.now());
  }

  /** Everyone is back in a paused game: the clock plays it again from its next tick. */
  private resumeGameClock(gameId: string): void {
    this.pausedGames.delete(gameId);
    if (this.gameClockInFlight.has(gameId)) this.resumedWhileAdvancing.add(gameId);
  }

  private stopGameClock(gameId: string): void {
    this.runningGames.delete(gameId);
    this.gameClockTickAt.delete(gameId);
    this.gameClockAdvancedAt.delete(gameId);
    this.pausedGames.delete(gameId);
  }

  /** When the game clock last finished advancing a game (ms since the epoch), or null. For e2e timing. */
  public lastGameClockTick(gameId: string): number | null {
    return this.gameClockTickAt.get(gameId) ?? null;
  }

  public close(): void {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
    }
    if (this.gameClockInterval) {
      clearInterval(this.gameClockInterval);
    }
    this.wss.close();
  }
}
