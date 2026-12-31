/**
 * Compares ore rates against three goals: ore stays scarce when a player holds one of each planet
 * type, a mixed empire beats three planets of one type, and losing a mining planet hurts but does
 * not cripple. Part of `pnpm --filter astriarch-engine sim:ore`.
 *
 * Every empire is home plus the listed planets. Asteroids and dead planets mine and build defenders,
 * and home builds destroyers. Class 1 planets farm and build, or mine too when that gives a stronger
 * fleet over all stages (marked *). Scores are fleet strength built, averaged over stages and miner shares after
 * dividing by the score of the full set at the old rates in the same stage and share (= 100).
 */
import { it, vi } from 'vitest';
import { Fleet } from '../engine/fleet';
import { StarShipType } from '../model/fleet';
import { PlanetsPerSystemOption } from '../model/model';
import { PlanetType } from '../model/planet';
import { DevelopmentStage, engineOreRate, OreSimulationResult, simulateOreEconomy } from './oreEconomySimulation';

const SEEDS = [1, 2, 3, 4];
const CYCLES = 30;
const STAGES: DevelopmentStage[] = ['captured', 'midgame', 'developed'];
const MINER_SHARES = [1 / 3, 2 / 3];
const { AsteroidBelt: A, DeadPlanet: D, PlanetClass1: C1 } = PlanetType;

const NOW = [A, D, C1].map(engineOreRate);

/**
 * Ore per miner: asteroid, dead, class 1. 'now' is read from the engine; 'old' is the fixed reference from before the
 * rates were rebalanced with this report. Class 2 keeps the engine's rate, and nobody mines there in this report.
 */
const CANDIDATES: [string, number, number, number][] = [
  ['old: 1.75/1.5/.5', 1.75, 1.5, 0.5],
  ['arid .75', 1.75, 1.5, 0.75],
  ['rocks +.25', 2.0, 1.75, 0.5],
  [`now: ${NOW.join('/')}`, NOW[0], NOW[1], NOW[2]],
  ['dead 1.75, arid .75', 1.75, 1.75, 0.75],
  ['dead 2, arid .75', 1.75, 2.0, 0.75],
  ['rocks +.25, arid .75', 2.0, 1.75, 0.75],
];
const EMPIRES: [string, PlanetType[]][] = [
  ['one of each', [A, D, C1]],
  ['no asteroid', [D, C1]],
  ['no dead', [A, C1]],
  ['no arid', [A, D]],
  ['no rocks', [C1]],
  ['3 asteroid', [A, A, A]],
  ['3 dead', [D, D, D]],
  ['3 arid', [C1, C1, C1]],
];

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const strength = (r: OreSimulationResult) =>
  Object.entries(r.built).reduce((sum, [type, n]) => sum + n * Fleet.getStarshipTypeBaseStrength(Number(type)), 0);

/** One entry per stage and miner share, averaged over seeds */
function simulate(
  [, asteroid, dead, class1]: (typeof CANDIDATES)[number],
  planetTypes: PlanetType[],
  class1Mines: boolean,
) {
  return STAGES.flatMap((stage) =>
    MINER_SHARES.map((minerShare) => {
      const runs = SEEDS.map((seed) =>
        simulateOreEconomy({
          seed,
          stage,
          minerShare,
          cycles: CYCLES,
          planetsPerSystem: PlanetsPerSystemOption.FOUR,
          planetTypes,
          workerPlan: 'rocksMine',
          class1Mines,
          homeShip: StarShipType.Destroyer,
          oreRates: { [A]: asteroid, [D]: dead, [C1]: class1 },
        }),
      );
      const avg = (pick: (r: OreSimulationResult) => number) => mean(runs.map(pick));
      return {
        strength: avg(strength),
        ore: avg((r) => r.minedOre / CYCLES),
        iridium: avg((r) => r.minedIridium / CYCLES),
        idleOre: avg((r) => r.idle.ore / r.planetCycles),
        leftOre: avg((r) => r.endResources.ore),
      };
    }),
  );
}

function row(cells: string[]) {
  return `| ${cells.map((c, i) => c.padEnd(i ? 11 : 21)).join(' | ')} |`;
}

it('ore economy: planet value', () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const reference = simulate(CANDIDATES[0], EMPIRES[0][1], false).map((r) => r.strength);
  const score = (cells: ReturnType<typeof simulate>) => 100 * mean(cells.map((c, i) => c.strength / reference[i]));

  const scores: string[] = [];
  const ore: string[] = [];
  const iridium: string[] = [];
  const full: string[] = [];
  const fallback: string[] = [];
  for (const candidate of CANDIDATES) {
    const results = EMPIRES.map(([, planets]) => {
      const farms = simulate(candidate, planets, false);
      const mines = planets.includes(C1) ? simulate(candidate, planets, true) : farms;
      return { farms, mines, best: score(mines) > score(farms) ? mines : farms };
    });
    const [name] = candidate;
    const cells = (pick: (r: (typeof results)[number]) => string) => row([name, ...results.map(pick)]);
    scores.push(cells(({ best, farms }) => `${score(best).toFixed(0)}${best === farms ? '' : '*'}`));
    ore.push(cells(({ best }) => mean(best.map((c) => c.ore)).toFixed(1)));
    iridium.push(cells(({ best }) => mean(best.map((c) => c.iridium)).toFixed(1)));
    fallback.push(cells(({ farms, mines }) => `${score(farms).toFixed(0)} > ${score(mines).toFixed(0)}`));
    full.push(
      row([name, ...results[0].farms.map((c) => `${(c.idleOre * 100).toFixed(0)}% / ${c.leftOre.toFixed(0)}`)]),
    );
  }
  log.mockRestore();

  const headers = row(['ore rates', ...EMPIRES.map(([name]) => name)]);
  const stageHeaders = row(['ore rates', ...STAGES.flatMap((s) => ['1/3', '2/3'].map((m) => `${s.slice(0, 7)} ${m}`))]);
  console.log(
    [
      '\n## Planet value: fleet strength built (100 = one of each at the old rates)',
      headers,
      ...scores,
      '\n## Planet value: fleet strength when class 1 farms > when it mines',
      headers,
      ...fallback,
      '\n## Planet value: ore mined per cycle',
      headers,
      ...ore,
      '\n## Planet value: iridium mined per cycle',
      headers,
      ...iridium,
      '\n## Planet value: one of each, class 1 farming: planet time idle for ore / ore left at the end',
      stageHeaders,
      ...full,
    ].join('\n'),
  );
});
