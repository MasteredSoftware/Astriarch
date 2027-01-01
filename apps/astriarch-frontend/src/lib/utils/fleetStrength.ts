import { Fleet, type FleetData } from 'astriarch-engine';

/** A fleet's strength for display in battle reports. */
export function formatFleetStrength(fleet: FleetData | null | undefined): number {
	if (!fleet) return 0;
	// Ship health is fractional after battles and repairs; at most 2 decimals, none if whole
	return Math.round(Fleet.determineFleetStrength(fleet) * 100) / 100;
}
