import { beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import {
	fleetCommandStore,
	firstShipIds,
	hasStaleSource,
	type FleetCommandState
} from './fleetCommandStore.ts';

const ids = ['a', 'b', 'c'];

describe('firstShipIds', () => {
	it('returns the first N ids, all of them when N is larger, none for 0', () => {
		expect(firstShipIds(ids, 2)).toEqual(['a', 'b']);
		expect(firstShipIds(ids, 9)).toEqual(ids);
		expect(firstShipIds(ids, 0)).toEqual([]);
	});
});

describe('hasStaleSource', () => {
	const base: FleetCommandState = {
		isSelectingDestination: false,
		sourcePlanetId: 1,
		selectedShipIds: new Set(['a']),
		destinationPlanetId: null,
		isViewActive: true
	};

	it('is false with no source planet', () => {
		expect(hasStaleSource({ ...base, sourcePlanetId: null, destinationPlanetId: 5 }, 2)).toBe(
			false
		);
	});

	it('is false on the same planet', () => {
		expect(hasStaleSource({ ...base, destinationPlanetId: 5 }, 1)).toBe(false);
	});

	it('is true on another planet with a chosen destination', () => {
		expect(hasStaleSource({ ...base, destinationPlanetId: 5 }, 2)).toBe(true);
	});

	it('is true on another planet while selecting a destination', () => {
		expect(hasStaleSource({ ...base, isSelectingDestination: true }, 2)).toBe(true);
	});

	it('is false on another planet with no destination and not selecting', () => {
		expect(hasStaleSource(base, 2)).toBe(false);
	});
});

describe('fleetCommandStore selection', () => {
	beforeEach(() => fleetCommandStore.reset());

	it('selectFirstShips replaces the selection', () => {
		fleetCommandStore.setSelectedShips(['c']);
		fleetCommandStore.selectFirstShips(ids, 2);
		expect([...get(fleetCommandStore).selectedShipIds]).toEqual(['a', 'b']);
	});

	it('ends destination selection when the selection empties, by any route', () => {
		const empties = [
			() => fleetCommandStore.toggleShipSelection('a'),
			() => fleetCommandStore.clearSelectedShips(),
			() => fleetCommandStore.setSelectedShips([]),
			() => fleetCommandStore.selectFirstShips(ids, 0)
		];
		for (const empty of empties) {
			fleetCommandStore.reset();
			fleetCommandStore.setSelectedShips(['a']);
			fleetCommandStore.startSelectingDestination(1, new Set(['a']));
			empty();
			const state = get(fleetCommandStore);
			expect(state.selectedShipIds.size).toBe(0);
			expect(state.isSelectingDestination).toBe(false);
		}
	});

	it('keeps destination selection while ships remain selected', () => {
		fleetCommandStore.setSelectedShips(['a', 'b']);
		fleetCommandStore.startSelectingDestination(1, new Set(['a', 'b']));
		fleetCommandStore.toggleShipSelection('a');
		expect(get(fleetCommandStore).isSelectingDestination).toBe(true);
	});

	it('keeps a chosen destination when every ship is deselected', () => {
		fleetCommandStore.setSelectedShips(['a']);
		fleetCommandStore.startSelectingDestination(1, new Set(['a']));
		fleetCommandStore.setDestinationPlanet(2);
		fleetCommandStore.clearSelectedShips();
		const state = get(fleetCommandStore);
		expect(state.destinationPlanetId).toBe(2);
		expect(state.isSelectingDestination).toBe(false);
	});

	it('clearSelection empties ships and resets source, destination and selecting', () => {
		fleetCommandStore.setSelectedShips(['a']);
		fleetCommandStore.startSelectingDestination(1, new Set(['a']));
		fleetCommandStore.setDestinationPlanet(2);
		fleetCommandStore.clearSelection();
		const state = get(fleetCommandStore);
		expect(state.selectedShipIds.size).toBe(0);
		expect(state.sourcePlanetId).toBeNull();
		expect(state.destinationPlanetId).toBeNull();
		expect(state.isSelectingDestination).toBe(false);
	});
});
