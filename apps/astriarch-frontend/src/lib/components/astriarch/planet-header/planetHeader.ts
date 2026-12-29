import { GameTools, PlanetImprovementType } from 'astriarch-engine';

export type ImprovementIcon = 'farm' | 'mine' | 'factory' | 'colony';

export interface ImprovementSummary {
	type: PlanetImprovementType;
	name: string;
	icon: ImprovementIcon;
	count: number;
	/** Tailwind text colour: the icon is tinted by what the improvement produces. */
	tintClass: string;
}

/**
 * The order and look of each improvement in the header. Farm and Mine share a house outline,
 * so the tint (food, ore) is what tells them apart at small sizes.
 */
const IMPROVEMENTS: { type: PlanetImprovementType; icon: ImprovementIcon; tintClass: string }[] = [
	{ type: PlanetImprovementType.Farm, icon: 'farm', tintClass: 'text-astriarch-food' },
	{ type: PlanetImprovementType.Mine, icon: 'mine', tintClass: 'text-astriarch-ore' },
	{ type: PlanetImprovementType.Factory, icon: 'factory', tintClass: 'text-astriarch-primary' },
	{ type: PlanetImprovementType.Colony, icon: 'colony', tintClass: 'text-astriarch-population' }
];

/** The built improvements on a planet, in header order, leaving out the types it has none of. */
export function builtImprovementSummaries(
	builtImprovements: Partial<Record<PlanetImprovementType, number>> | undefined
): ImprovementSummary[] {
	return IMPROVEMENTS.map(({ type, icon, tintClass }) => ({
		type,
		name: GameTools.planetImprovementTypeToFriendlyName(type),
		icon,
		count: builtImprovements?.[type] ?? 0,
		tintClass
	})).filter((summary) => summary.count > 0);
}

/** One line for screen readers and the button's tooltip, e.g. "Improvements: Farm 3, Mine 1". */
export function improvementsLabel(summaries: ImprovementSummary[]): string {
	if (summaries.length === 0) return 'No improvements';
	return `Improvements: ${summaries.map((s) => `${s.name} ${s.count}`).join(', ')}`;
}
