/**
 * Headless computer-vs-computer games, used by the AI specs and by `sim:ai` (aiMatchups.report.ts).
 *
 * Games are seeded and run on a simulated clock at the server's tick (WebSocketServer.GAME_CLOCK_INTERVAL_MS,
 * 10s: at least three AI turns a cycle at normal speed). The server also advances the game, and so runs every AI
 * turn, on each human command; `advancesPerTick` imitates that. The clock matters: trades execute some seconds after
 * they are submitted, so a game fast-forwarded on the real clock never executes one.
 */
import { ComputerPlayer } from '../engine/computerPlayer';
import { Fleet } from '../engine/fleet';
import { GameController } from '../engine/gameController';
import { GameModel, GameModelData, playerColors } from '../engine/gameModel';
import { Player } from '../engine/player';
import { GalaxySizeOption, GameSpeed, PlanetsPerSystemOption } from '../model/model';
import { PlanetData } from '../model/planet';
import { PlayerType } from '../model/player';
import { Utils } from '../utils/utils';

const SERVER_TICK_MS = 10 * 1000;
const START_TIME = Date.UTC(2027, 0, 1);

export type TakeTurn = typeof ComputerPlayer.computerTakeTurn;

/** One side of a matchup. `takeTurn` plays it with another version of the AI. Human never acts. */
export interface AISide {
  type: PlayerType;
  takeTurn?: TakeTurn;
}

export interface AISimulationOptions {
  games: number;
  maxCycles?: number;
  firstSeed?: number;
  /** 2 or 4; in a four player game each side plays two (allied in name only) players */
  playerCount?: 2 | 4;
  systemsToGenerate?: number;
  planetsPerSystem?: PlanetsPerSystemOption;
  galaxySize?: GalaxySizeOption;
  /** Start with a developed home planet, as the quick start game option does (default false) */
  quickStart?: boolean;
  /** Times the game advances in each server tick, at random moments when more than 1, as human commands make it */
  advancesPerTick?: number;
  /** Cycles at which to record both sides' empires */
  snapshotCycles?: number[];
}

export interface EmpireSnapshot {
  planets: number;
  population: number;
  mobileStrength: number;
  energy: number;
  ore: number;
  iridium: number;
}

export interface AISimulationResult {
  wins: [number, number];
  /** Unfinished games, by which side held more planets */
  unfinished: { ahead: [number, number]; even: number };
  /** Cycle each finished game ended on, ascending */
  winCycles: number[];
  /** Average over the games still running at each cycle, per side */
  snapshots: Record<number, { games: number; sides: [EmpireSnapshot, EmpireSnapshot] }>;
  /** Commands the engine rejected, per side, by command type and message */
  rejected: [Record<string, number>, Record<string, number>];
}

/** Runs fn with Date.now() driven by the callback it is given */
function withSimulatedClock<T>(fn: (advance: (ms: number) => void) => T): T {
  const realNow = Date.now;
  let now = START_TIME;
  Date.now = () => now;
  try {
    return fn((ms) => (now += ms));
  } finally {
    Date.now = realNow;
  }
}

function snapshotEmpire(gameModel: GameModelData, playerId: string): EmpireSnapshot {
  const { players, planets } = gameModel.modelData;
  const player = players.find((p) => p.id === playerId);
  const owned: PlanetData[] = player ? planets.filter((p) => player.ownedPlanetIds.includes(p.id)) : [];
  const sum = (value: (p: PlanetData) => number) => owned.reduce((total, p) => total + value(p), 0);
  const inTransit = (player?.fleetsInTransit ?? []).reduce((t, f) => t + Fleet.determineFleetStrength(f, true), 0);
  return {
    planets: owned.length,
    population: sum((p) => p.population.length),
    mobileStrength: inTransit + sum((p) => Fleet.determineFleetStrength(p.planetaryFleet, true)),
    energy: sum((p) => p.resources.energy),
    ore: sum((p) => p.resources.ore),
    iridium: sum((p) => p.resources.iridium),
  };
}

/**
 * Plays `games` games between two sides. Each seed (galaxy) is played twice with the seats swapped, so an
 * even number of games favours neither side.
 */
export function simulateAIMatchup(sideA: AISide, sideB: AISide, options: AISimulationOptions): AISimulationResult {
  const { games, maxCycles = 200, firstSeed = 1, playerCount = 2, snapshotCycles = [] } = options;
  const { advancesPerTick = 1 } = options;
  const result: AISimulationResult = {
    wins: [0, 0],
    unfinished: { ahead: [0, 0], even: 0 },
    winCycles: [],
    snapshots: {},
    rejected: [{}, {}],
  };
  const sides = [sideA, sideB];

  /** Durations that add up to one server tick. Draws no random numbers for a single advance */
  const splitTick = () => {
    const cuts = Array.from({ length: advancesPerTick - 1 }, () => Math.floor(Utils.random() * SERVER_TICK_MS));
    cuts.sort((a, b) => a - b);
    return [...cuts, SERVER_TICK_MS].map((end, i) => end - (cuts[i - 1] ?? 0));
  };

  const playGame = (game: number) => {
    const sideOfSeat = (seat: number): 0 | 1 => ((seat + game) % 2) as 0 | 1;
    const players = Array.from({ length: playerCount }, (_, seat) => {
      const side = sides[sideOfSeat(seat)];
      const name = `${'AB'[sideOfSeat(seat)]}${playerCount > 2 ? seat + 1 : ''}`;
      return Player.constructPlayer(`p${seat}`, side.type, name, playerColors[seat]);
    });
    const sideOfPlayer = (playerId: string) => sideOfSeat(Number(playerId.slice(1)));

    withSimulatedClock((advanceClock) => {
      const gameModel = GameModel.constructData(players, {
        systemsToGenerate: options.systemsToGenerate ?? playerCount,
        planetsPerSystem: options.planetsPerSystem ?? PlanetsPerSystemOption.FIVE,
        galaxySize: options.galaxySize ?? GalaxySizeOption.SMALL,
        distributePlanetsEvenly: true,
        quickStart: options.quickStart ?? false,
        gameSpeed: GameSpeed.NORMAL,
        version: '2.0',
      });
      const { modelData } = gameModel;
      modelData.lastSnapshotTime = Date.now();
      const sidePlanets = (side: number) =>
        modelData.players.filter((p) => sideOfPlayer(p.id) === side).reduce((n, p) => n + p.ownedPlanetIds.length, 0);

      const pendingSnapshots = [...snapshotCycles];
      let steps: number[] = [];
      while (modelData.currentCycle < maxCycles) {
        if (!steps.length) steps = splitTick();
        advanceClock(steps.shift()!);
        const { aiCommandResults } = GameController.advanceGameClock(gameModel);
        for (const { command, result: commandResult } of aiCommandResults) {
          if (commandResult.success) continue;
          const counts = result.rejected[sideOfPlayer(command.playerId)];
          const message = commandResult.error?.message.replace(/[\d-]{6,}/g, '#');
          const key = `${command.type}: ${message}`;
          counts[key] = (counts[key] ?? 0) + 1;
        }

        const alive = modelData.players.filter(
          (p) => !p.destroyed && p.ownedPlanetIds.length + p.fleetsInTransit.length,
        );
        const sidesAlive = new Set(alive.map((p) => sideOfPlayer(p.id)));
        if (sidesAlive.size < 2) {
          for (const side of sidesAlive) result.wins[side]++;
          result.winCycles.push(modelData.currentCycle);
          return;
        }

        if (modelData.currentCycle >= pendingSnapshots[0]) {
          const snapshot = (result.snapshots[pendingSnapshots.shift()!] ??= {
            games: 0,
            sides: [snapshotEmpire(gameModel, ''), snapshotEmpire(gameModel, '')],
          });
          snapshot.games++;
          for (const { id } of players) {
            const total = snapshot.sides[sideOfPlayer(id)];
            for (const [key, value] of Object.entries(snapshotEmpire(gameModel, id))) {
              total[key as keyof EmpireSnapshot] += value;
            }
          }
        }
      }

      const lead = sidePlanets(0) - sidePlanets(1);
      if (lead === 0) result.unfinished.even++;
      else result.unfinished.ahead[lead > 0 ? 0 : 1]++;
    });
  };

  // Each player is played by its own side's AI, whatever version that is
  const currentTakeTurn = ComputerPlayer.computerTakeTurn;
  let game = 0;
  ComputerPlayer.computerTakeTurn = (clientModel, grid) => {
    const side = sides[(Number(clientModel.mainPlayer.id.slice(1)) + game) % 2];
    return (side.takeTurn ?? currentTakeTurn).call(ComputerPlayer, clientModel, grid);
  };
  try {
    for (; game < games; game++) {
      Utils.withRandomSeed(firstSeed + Math.floor(game / 2), () => playGame(game));
    }
  } finally {
    ComputerPlayer.computerTakeTurn = currentTakeTurn;
  }

  result.winCycles.sort((a, b) => a - b);
  for (const { games: count, sides: totals } of Object.values(result.snapshots)) {
    for (const total of totals) {
      for (const key of Object.keys(total) as (keyof EmpireSnapshot)[]) total[key] /= count;
    }
  }
  return result;
}
