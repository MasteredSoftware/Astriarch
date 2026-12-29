import { describe, expect, it } from 'vitest';
import { PlanetImprovementType } from 'astriarch-engine';
import { builtImprovementSummaries, improvementsLabel } from './planetHeader.ts';

describe('builtImprovementSummaries', () => {
	it('lists built improvements in header order (Farm, Mine, Factory, Colony)', () => {
		const summaries = builtImprovementSummaries({
			[PlanetImprovementType.Colony]: 1,
			[PlanetImprovementType.Factory]: 2,
			[PlanetImprovementType.Mine]: 4,
			[PlanetImprovementType.Farm]: 3
		});
		expect(summaries.map((s) => [s.name, s.count])).toEqual([
			['Farm', 3],
			['Mine', 4],
			['Factory', 2],
			['Colony', 1]
		]);
	});

	it('leaves out types with none built', () => {
		const summaries = builtImprovementSummaries({
			[PlanetImprovementType.Farm]: 0,
			[PlanetImprovementType.Mine]: 2
		});
		expect(summaries.map((s) => s.icon)).toEqual(['mine']);
	});

	it('is empty with no improvements', () => {
		expect(builtImprovementSummaries(undefined)).toEqual([]);
		expect(builtImprovementSummaries({})).toEqual([]);
	});

	it('tints Farm and Mine differently, since they share an outline', () => {
		const [farm, mine] = builtImprovementSummaries({
			[PlanetImprovementType.Farm]: 1,
			[PlanetImprovementType.Mine]: 1
		});
		expect(farm?.tintClass).toBeDefined();
		expect(farm?.tintClass).not.toBe(mine?.tintClass);
	});
});

describe('improvementsLabel', () => {
	it('names each improvement and its count', () => {
		const summaries = builtImprovementSummaries({
			[PlanetImprovementType.Farm]: 3,
			[PlanetImprovementType.Mine]: 1
		});
		expect(improvementsLabel(summaries)).toBe('Improvements: Farm 3, Mine 1');
	});

	it('says when there are none', () => {
		expect(improvementsLabel([])).toBe('No improvements');
	});
});
