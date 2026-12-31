import { describe, it, expect } from 'vitest';
import { Planet } from '../engine/planet';
import { StarShipType } from '../model/fleet';
import { PlanetType } from '../model/planet';
import { engineOreRate, OreSimulationOptions, simulateOreEconomy, withOreRates } from './oreEconomySimulation';

const base: OreSimulationOptions = { seed: 1, stage: 'midgame', minerShare: 0.5, cycles: 15 };

describe('ore economy simulation', () => {
  it('gives the same result for the same seed', () => {
    expect(simulateOreEconomy(base)).toEqual(simulateOreEconomy(base));
  });

  it('accounts for all ore: starting stock + mined = spent + left over', () => {
    const { minedOre, spentOre, endResources, built } = simulateOreEconomy(base);
    expect(built[StarShipType.SystemDefense]).toBeGreaterThan(0);
    expect(5 + minedOre - spentOre).toBeCloseTo(endResources.ore, 6);
  });

  it('never waits for ore when ore is unlimited', () => {
    expect(simulateOreEconomy({ ...base, unlimitedOre: true }).idle.ore).toBe(0);
  });

  it('mines on fewer citizens when only asteroids and dead planets mine', () => {
    const even = simulateOreEconomy(base);
    const rocks = simulateOreEconomy({ ...base, workerPlan: 'rocksMine' });
    expect(rocks.miningShare).toBeGreaterThan(0);
    expect(rocks.miningShare).toBeLessThan(even.miningShare);
  });

  it('overrides ore rates only while it runs', () => {
    const original = Planet.getPlanetWorkerResourceGeneration;
    const rate = engineOreRate(PlanetType.AsteroidBelt);
    const doubled = withOreRates({ [PlanetType.AsteroidBelt]: rate * 2 }, () => [
      engineOreRate(PlanetType.AsteroidBelt),
      engineOreRate(PlanetType.DeadPlanet),
    ]);
    expect(doubled).toEqual([rate * 2, engineOreRate(PlanetType.DeadPlanet)]);
    expect(Planet.getPlanetWorkerResourceGeneration).toBe(original);
    expect(engineOreRate(PlanetType.AsteroidBelt)).toBe(rate);
  });
});
