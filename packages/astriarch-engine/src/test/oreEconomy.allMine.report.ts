import { it } from 'vitest';
import { PlanetsPerSystemOption } from '../model/model';
import { printOreEconomyReport } from './oreEconomyReport';

it('ore economy: allMine', () =>
  printOreEconomyReport({
    name: '6 planets, every planet mines',
    planetsPerSystem: PlanetsPerSystemOption.SIX,
    workerPlan: 'even',
    minerShares: [0.25, 0.5, 0.75],
  }));
