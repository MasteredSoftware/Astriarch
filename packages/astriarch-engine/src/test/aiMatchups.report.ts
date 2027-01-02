/**
 * Plays the computer levels against each other and prints who wins: `pnpm --filter astriarch-engine sim:ai`.
 * Run it before and after changing computerPlayer.ts. It asserts nothing.
 *
 * Environment:
 *   AI_MATCHUPS  comma separated, e.g. `expert:hard,hard:idle` (idle: a player that never acts). Default: the ladder
 *   AI_GAMES     games per matchup (default 40; each galaxy is played twice with the seats swapped)
 *   AI_CYCLES    cycles before a game counts as unfinished (default 200)
 *   AI_SEED      first seed (default 1)
 *   AI_PLAYERS   2 (default) or 4, two for each side
 *   AI_GALAXY    1 (tiny) to 4 (large), default 2
 *   AI_PLANETS   planets per system, 4 to 8 (default 5)
 *   AI_QUICK     1: use the quick start game option
 *   AI_ADVANCES  times the game advances in each 10s server tick (default 1). More imitates a human giving commands
 *   AI_BASELINE  a git ref, or a path to a saved copy of computerPlayer.ts: the second side of each matchup
 *                plays with that version
 *   AI_DECISIONS 1: also write one game's decisions per matchup to ai-decision-debugging/data, for
 *                `node analyze-ai-decisions.js ai-decision-debugging/data`
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { afterAll, beforeAll, describe, it, vi } from 'vitest';
import { PlayerType } from '../model/player';
import { AISimulationOptions, simulateAIMatchup, TakeTurn } from './aiSimulation';
import { disableAIDebug, enableAIDebug, exportAIDecisionsJSON } from './testUtils';

const LEVELS: Record<string, PlayerType> = {
  idle: PlayerType.Human,
  easy: PlayerType.Computer_Easy,
  normal: PlayerType.Computer_Normal,
  hard: PlayerType.Computer_Hard,
  expert: PlayerType.Computer_Expert,
};
const SNAPSHOT_CYCLES = [10, 15, 25, 50, 100, 150];

const env = process.env;
const matchups = (env.AI_MATCHUPS ?? 'normal:easy,hard:normal,expert:hard,expert:idle')
  .split(',')
  .map((m) => m.split(':'));
const options: AISimulationOptions = {
  games: Number(env.AI_GAMES ?? 40),
  maxCycles: Number(env.AI_CYCLES ?? 200),
  firstSeed: Number(env.AI_SEED ?? 1),
  playerCount: env.AI_PLAYERS === '4' ? 4 : 2,
  galaxySize: Number(env.AI_GALAXY ?? 2),
  planetsPerSystem: Number(env.AI_PLANETS ?? 5),
  quickStart: env.AI_QUICK === '1',
  advancesPerTick: Number(env.AI_ADVANCES ?? 1),
  snapshotCycles: SNAPSHOT_CYCLES,
};

const print = (line: string) => process.stdout.write(`${line}\n`);
const baselineFile = path.join(__dirname, `../engine/computerPlayer.baseline.${process.pid}.ts`);
let baselineTakeTurn: TakeTurn | undefined;

beforeAll(async () => {
  // The engine logs every fleet sent and every rejected command
  for (const method of ['log', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, method).mockImplementation(() => {});
  if (env.AI_BASELINE) {
    const source = fs.existsSync(env.AI_BASELINE)
      ? fs.readFileSync(env.AI_BASELINE, 'utf8')
      : execFileSync('git', ['show', `${env.AI_BASELINE}:./src/engine/computerPlayer.ts`], {
          cwd: path.join(__dirname, '../..'),
          encoding: 'utf8',
        });
    fs.writeFileSync(baselineFile, source);
    const { ComputerPlayer: Baseline } = await import(/* @vite-ignore */ baselineFile);
    baselineTakeTurn = (clientModel, grid) => Baseline.computerTakeTurn(clientModel, grid);
  }
});

afterAll(() => {
  fs.rmSync(baselineFile, { force: true });
});

describe('AI matchups', () => {
  for (const [a, b] of matchups) {
    it(`${a} vs ${b}`, () => {
      const sideA = { type: LEVELS[a] };
      const sideB = { type: LEVELS[b], takeTurn: baselineTakeTurn };
      const { wins, unfinished, winCycles, snapshots, rejected } = simulateAIMatchup(sideA, sideB, options);

      const nameB = baselineTakeTurn ? `${b}@${path.basename(env.AI_BASELINE!)}` : b;
      const median = winCycles.length ? winCycles[winCycles.length >> 1].toFixed(0) : '-';
      const lines = [
        `\n## ${a} vs ${nameB}: ${wins[0]}-${wins[1]}, unfinished ${unfinished.ahead[0]} ahead / ` +
          `${unfinished.ahead[1]} behind / ${unfinished.even} even; median end cycle ${median}`,
      ];
      for (const [cycle, { games, sides }] of Object.entries(snapshots)) {
        sides.forEach((s, i) =>
          lines.push(
            `  cycle ${cycle.padStart(3)} (${games} games) ${[a, nameB][i].padEnd(8)} ` +
              Object.entries(s)
                .map(([key, value]) => `${key} ${value.toFixed(1)}`)
                .join(' | '),
          ),
        );
      }
      rejected.forEach((counts, i) => {
        for (const [message, count] of Object.entries(counts)) {
          lines.push(`  rejected, ${[a, nameB][i]}: ${(count / options.games).toFixed(1)} a game, ${message}`);
        }
      });
      print(lines.join('\n'));

      if (env.AI_DECISIONS) {
        enableAIDebug();
        simulateAIMatchup(sideA, sideB, { ...options, games: 1 });
        disableAIDebug();
        const file = path.join(__dirname, `../../ai-decision-debugging/data/ai-decisions-${a}-vs-${b}.json`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, exportAIDecisionsJSON());
      }
    });
  }
});
