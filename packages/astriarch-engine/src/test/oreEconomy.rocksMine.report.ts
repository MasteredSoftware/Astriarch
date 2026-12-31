import { it } from 'vitest';
import { PlanetsPerSystemOption } from '../model/model';
import { printOreEconomyReport } from './oreEconomyReport';

// With 2-3 citizens on an asteroid or dead planet, 1/3 is one miner and 2/3 is all but one mining
it('ore economy: rocksMine', () =>
  printOreEconomyReport({
    name: '4 planets, only asteroid/dead mine',
    planetsPerSystem: PlanetsPerSystemOption.FOUR,
    workerPlan: 'rocksMine',
    minerShares: [1 / 3, 2 / 3],
  }));
