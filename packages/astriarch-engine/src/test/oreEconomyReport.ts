/**
 * Prints how much ore limits production, at the current ore rates and at candidate ones.
 *
 *   pnpm --filter astriarch-engine sim:ore
 *
 * Each layout has its own oreEconomy.*.report.ts, so vitest runs them in parallel.
 * Edit CANDIDATES to try other rates; nothing in the engine changes. See oreEconomySimulation.ts for
 * what is and is not modelled. Every number is an average over SEEDS galaxies.
 */
import { vi } from 'vitest';
import { StarShipType } from '../model/fleet';
import { PlanetsPerSystemOption } from '../model/model';
import { PlanetType } from '../model/planet';
import {
  DevelopmentStage,
  EARLY_CYCLES,
  engineOreRate,
  OreRates,
  OreSimulationOptions,
  OreSimulationResult,
  simulateOreEconomy,
  WorkerPlan,
} from './oreEconomySimulation';

const SEEDS = 20;
const CYCLES = 30;

/** How many planets the player holds and who mines on them. Each oreEconomy.*.report.ts runs one. */
export interface ReportLayout {
  name: string;
  planetsPerSystem: PlanetsPerSystemOption;
  workerPlan: WorkerPlan;
  minerShares: number[];
}

const STAGES: DevelopmentStage[] = ['captured', 'midgame', 'developed'];
const PLANS = [
  { name: 'defenders everywhere', homeShip: StarShipType.SystemDefense },
  { name: 'home builds destroyers', homeShip: StarShipType.Destroyer },
];

const TYPES = [PlanetType.AsteroidBelt, PlanetType.DeadPlanet, PlanetType.PlanetClass1, PlanetType.PlanetClass2];
const current = TYPES.map(engineOreRate);
const rates = (values: number[]): OreRates => Object.fromEntries(TYPES.map((t, i) => [t, values[i]]));
const scaled = (factor: number) => rates(current.map((r) => r * factor));

const CANDIDATES: { name: string; oreRates: OreRates }[] = [
  { name: 'current', oreRates: {} },
  { name: '+10%', oreRates: scaled(1.1) },
  { name: '+20%', oreRates: scaled(1.2) },
  { name: '+30%', oreRates: scaled(1.3) },
  { name: '+50%', oreRates: scaled(1.5) },
  { name: 'asteroid/dead +0.25', oreRates: rates([current[0] + 0.25, current[1] + 0.25, current[2], current[3]]) },
  { name: 'class 1/2 +0.25', oreRates: rates([current[0], current[1], current[2] + 0.25, current[3] + 0.25]) },
];

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const percent = (value: number) => `${Math.round(value * 100)}%`;

function average(options: Omit<OreSimulationOptions, 'seed'>) {
  const runs: OreSimulationResult[] = [];
  for (let seed = 1; seed <= SEEDS; seed++) {
    runs.push(simulateOreEconomy({ cycles: CYCLES, ...options, seed }));
  }
  const avg = (pick: (r: OreSimulationResult) => number) => mean(runs.map(pick));
  return {
    defenders: avg((r) => r.built[StarShipType.SystemDefense] ?? 0),
    destroyers: avg((r) => r.built[StarShipType.Destroyer] ?? 0),
    miningShare: avg((r) => r.miningShare),
    minedPerCycle: avg((r) => r.minedOre / CYCLES),
    idleOre: avg((r) => r.idle.ore / r.planetCycles),
    earlyIdleOre: avg((r) => r.earlyIdleOre / (r.planetCount * EARLY_CYCLES)),
    idleIridium: avg((r) => r.idle.iridium / r.planetCycles),
    idleEnergy: avg((r) => r.idle.energy / r.planetCycles),
    idleRetry: avg((r) => r.idle.retry / r.planetCycles),
    endEnergy: avg((r) => r.endResources.energy),
    endOre: avg((r) => r.endResources.ore),
    endIridium: avg((r) => r.endResources.iridium),
  };
}

function table(headers: string[], rows: (string | number)[][]) {
  const cells = [headers, ...rows.map((row) => row.map((c) => (typeof c === 'number' ? c.toFixed(1) : c)))];
  const widths = headers.map((_, i) => Math.max(...cells.map((row) => row[i].length)));
  const line = (row: string[]) => `| ${row.map((c, i) => c.padEnd(widths[i])).join(' | ')} |`;
  return [line(cells[0]), line(widths.map((w) => '-'.repeat(w))), ...cells.slice(1).map(line)].join('\n');
}

export function printOreEconomyReport(layout: ReportLayout) {
  // Galaxy generation logs every planet it places again
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const out: string[] = [
    `# Ore economy: ${CYCLES} cycles, average of ${SEEDS} galaxies`,
    `Current ore per miner: asteroid ${current[0]}, dead ${current[1]}, class 1 ${current[2]}, class 2 ${current[3]}`,
  ];

  for (const ship of PLANS) {
    const { planetsPerSystem, workerPlan, minerShares } = layout;
    const { homeShip } = ship;
    const plan = `${layout.name}, ${ship.name}`;
    const baseline: (string | number)[][] = [];
    const sweep: (string | number)[][] = CANDIDATES.map((c) => [c.name]);
    const sweepHeaders = ['ore rates'];

    for (const stage of STAGES) {
      for (const minerShare of minerShares) {
        const options = { stage, minerShare, homeShip, planetsPerSystem, workerPlan };
        const unlimited = average({ ...options, unlimitedOre: true });
        sweepHeaders.push(`${stage} ${percent(minerShare)}`);

        CANDIDATES.forEach(({ oreRates }, i) => {
          const r = average({ ...options, oreRates });
          sweep[i].push(
            `${r.defenders.toFixed(0)}${r.destroyers ? `+${r.destroyers.toFixed(0)}` : ''} (${percent(r.idleOre)})`,
          );
          if (i === 0) {
            baseline.push([
              stage,
              percent(minerShare),
              percent(r.miningShare),
              r.minedPerCycle,
              r.defenders,
              unlimited.defenders,
              r.destroyers,
              unlimited.destroyers,
              percent(r.idleOre),
              percent(r.earlyIdleOre),
              percent(r.idleEnergy),
              percent(r.idleIridium),
              percent(r.idleRetry),
              `${r.endEnergy.toFixed(0)}/${r.endOre.toFixed(0)}/${r.endIridium.toFixed(0)}`,
            ]);
          }
        });
      }
    }

    out.push(
      `\n## ${plan}: current rates`,
      table(
        [
          'stage',
          'mining',
          'actual mining',
          'ore/cycle',
          'defenders',
          'if ore free',
          'destroyers',
          'if ore free',
          'idle: ore',
          `ore, first ${EARLY_CYCLES}`,
          'idle: energy',
          'idle: iridium',
          'idle: retry',
          'left E/O/I',
        ],
        baseline,
      ),
      `\n## ${plan}: defenders${homeShip === StarShipType.Destroyer ? '+destroyers' : ''} built (planet time idle for ore) by ore rates`,
      table(sweepHeaders, sweep),
    );
  }
  log.mockRestore();
  console.log(out.join('\n'));
}
