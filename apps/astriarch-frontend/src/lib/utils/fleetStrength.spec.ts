import { describe, expect, it } from 'vitest';
import { Fleet, StarShipType, type FleetData } from 'astriarch-engine';
import { formatFleetStrength } from './fleetStrength.ts';

/** A fleet of scouts with the given health; fleet strength is the sum of ship health. */
function fleetWithHealth(...health: number[]): FleetData {
	const fleet = Fleet.generateFleet([], null);
	fleet.starships = health.map((h) => ({
		...Fleet.generateStarship(StarShipType.Scout),
		health: h
	}));
	return fleet;
}

describe('formatFleetStrength', () => {
	it('keeps a whole number whole', () => {
		expect(formatFleetStrength(fleetWithHealth(2, 1))).toBe(3);
	});

	it('rounds a fractional sum to two decimals', () => {
		const fleet = fleetWithHealth(3.333333, 3.5, 3.5);
		expect(Fleet.determineFleetStrength(fleet)).toBeCloseTo(10.333333, 6);
		expect(formatFleetStrength(fleet)).toBe(10.33);
	});

	it('drops decimals that round away', () => {
		expect(formatFleetStrength(fleetWithHealth(5, 5.001))).toBe(10);
	});

	it('is 0 for a missing fleet', () => {
		expect(formatFleetStrength(null)).toBe(0);
		expect(formatFleetStrength(undefined)).toBe(0);
	});
});
