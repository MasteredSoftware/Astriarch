import { writable } from 'svelte/store';

export interface FleetCommandState {
	isSelectingDestination: boolean;
	sourcePlanetId: number | null;
	selectedShipIds: Set<string>;
	destinationPlanetId: number | null;
	isViewActive: boolean; // Track if Fleet Command View is currently active
}

const initialState: FleetCommandState = {
	isSelectingDestination: false,
	sourcePlanetId: null,
	selectedShipIds: new Set<string>(),
	destinationPlanetId: null,
	isViewActive: false
};

/**
 * Returns `state` with `selectedShipIds` replaced. Emptying the selection also ends
 * destination selection, so galaxy clicks go back to selecting planets; a destination
 * already chosen is kept (Send Ships stays disabled until ships are selected again).
 */
function withSelection(state: FleetCommandState, ids: Set<string>): FleetCommandState {
	return {
		...state,
		selectedShipIds: ids,
		isSelectingDestination: ids.size > 0 ? state.isSelectingDestination : false
	};
}

/** Number keys 0-9 in Fleet Command: key N selects the first N ships listed (0 selects none). */
export function firstShipIds(shipIds: string[], count: number): string[] {
	return shipIds.slice(0, Math.max(0, count));
}

/**
 * True when a destination was chosen (or is being chosen) for a source planet other than
 * `planetId`, e.g. after the PlanetSelector switched planets.
 */
export function hasStaleSource(state: FleetCommandState, planetId: number): boolean {
	return (
		state.sourcePlanetId !== null &&
		state.sourcePlanetId !== planetId &&
		(state.destinationPlanetId !== null || state.isSelectingDestination)
	);
}

/** True while there is anything to drop: selected ships, a chosen destination, or destination selection. */
export function hasPendingSend(state: FleetCommandState): boolean {
	return (
		state.selectedShipIds.size > 0 ||
		state.destinationPlanetId !== null ||
		state.isSelectingDestination
	);
}

function createFleetCommandStore() {
	const { subscribe, set, update } = writable(initialState);

	return {
		subscribe,

		// Actions
		startSelectingDestination: (sourcePlanetId: number, selectedShipIds: Set<string>) =>
			update((state) => ({
				...state,
				isSelectingDestination: true,
				sourcePlanetId,
				selectedShipIds: new Set(selectedShipIds),
				destinationPlanetId: null
			})),

		setDestinationPlanet: (destinationPlanetId: number) =>
			update((state) => ({
				...state,
				destinationPlanetId,
				isSelectingDestination: false
			})),

		cancelDestinationSelection: () =>
			update((state) => ({
				...state,
				isSelectingDestination: false,
				destinationPlanetId: null
			})),

		// Ship selection methods
		toggleShipSelection: (shipId: string) =>
			update((state) => {
				const ids = new Set(state.selectedShipIds);
				if (ids.has(shipId)) {
					ids.delete(shipId);
				} else {
					ids.add(shipId);
				}
				return withSelection(state, ids);
			}),

		setSelectedShips: (shipIds: string[]) =>
			update((state) => withSelection(state, new Set(shipIds))),

		/** Selects the first `count` of `shipIds` (in display order), replacing the selection. */
		selectFirstShips: (shipIds: string[], count: number) =>
			update((state) => withSelection(state, new Set(firstShipIds(shipIds, count)))),

		clearSelectedShips: () => update((state) => withSelection(state, new Set<string>())),

		// Clear destination but keep the selected ships and source planet
		clearDestination: () =>
			update((state) => ({
				...state,
				destinationPlanetId: null,
				isSelectingDestination: false
			})),

		// Clear everything when ships are sent or planet changes
		clearSelection: () =>
			update((state) => ({
				...state,
				isSelectingDestination: false,
				sourcePlanetId: null,
				selectedShipIds: new Set<string>(),
				destinationPlanetId: null
			})),

		// View lifecycle methods
		activateView: () =>
			update((state) => ({
				...state,
				isViewActive: true
			})),

		deactivateView: () =>
			update((state) => ({
				...state,
				isViewActive: false,
				isSelectingDestination: false,
				destinationPlanetId: null
			})),

		reset: () => set(initialState)
	};
}

export const fleetCommandStore = createFleetCommandStore();
