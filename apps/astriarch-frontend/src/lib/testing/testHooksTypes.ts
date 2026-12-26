/**
 * Plain types for the test-only page hook (see testHooks.ts).
 *
 * This file must stay free of runtime imports and `#lib` aliases so the
 * Playwright specs (type-checked with `tsc -p e2e`) can `import type` it.
 */

export interface FleetInTransitSample {
	id: number;
	parsecsToDestination: number | null;
	totalTravelDistance: number | null;
	/**
	 * The client planet whose boundingHexMidPoint matches the fleet's
	 * destinationHexMidPoint, or null if the fleet has no destination or no planet matches.
	 */
	destinationPlanetId: number | null;
}

/** One clientGameModel publish, paired with the Fleet Command DOM after it rendered. */
export interface FleetViewSample {
	/** 0-based emission index since startRecording() (0 is the value current at start). */
	seq: number;
	/** Date.now() when the store emitted. */
	wallMs: number;
	/** clientGameModel.currentCycle at emission, or null with no model. */
	cycle: number | null;
	/** selectedPlanetId store value at emission. */
	selectedPlanetId: number | null;
	/** Mobile ship ids (not System Defense / Space Platform) on the selected planet in the model. */
	modelShipIds: string[];
	fleetsInTransit: FleetInTransitSample[];
	/** Planet id the Fleet Command view showed after Svelte flushed; null if not mounted. */
	viewPlanetId: number | null;
	/** Ship ids of the rendered ship cards after Svelte flushed. */
	viewShipIds: string[];
	/** Date.now() when the DOM was read. */
	viewWallMs: number;
}

/** One task notification, as the Task Notifications panel lists it. */
export interface TaskNotificationSample {
	type: number;
	planetId: number;
}

/** A planet's "build next ship" (buildLastStarship) state in clientGameModel. */
export interface BuildLastShipState {
	buildLastStarship: boolean;
	starshipTypeLastBuilt: number | null;
	/** StarShipType of each queued ship (null for improvements), front first. */
	queue: (number | null)[];
	/** Whether Player.getEligibleBuildLastShipPlanetList lists the planet right now. */
	eligible: boolean;
	/** The main player's stored resource totals. */
	totalResources: { energy: number; ore: number; iridium: number; food: number };
}

/** One player in clientGameModel.clientPlayers. */
export interface PlayerSample {
	id: string;
	name: string;
	/** PlayerType (0 = Human, 1+ = computer). */
	type: number;
}

export interface AstriarchTestApi {
	ownedPlanetIds(): number[];
	selectedPlanetId(): number | null;
	mobileShipIds(planetId: number): string[];
	fleetsInTransit(): FleetInTransitSample[];
	/** fleetCommandStore.destinationPlanetId: the destination chosen in Fleet Command, or null. */
	fleetCommandDestinationPlanetId(): number | null;
	/** The task notifications in the order the Task Notifications panel renders them. */
	taskNotifications(): TaskNotificationSample[];
	/** Every starship id on the main player's planets (all types) and in its fleets in transit. */
	allStarshipIds(): string[];
	/** Every player in the game: the main player first, then the others. */
	players(): PlayerSample[];
	requestStateSync(): void;
	/** The measured server clock offset (server minus page clock, ms), or null before any sample. */
	serverClockOffsetMs(): number | null;
	/** Subscribes to clientGameModel and records a FleetViewSample per emission. */
	startRecording(): void;
	/** Unsubscribes, waits for pending DOM reads, and returns the samples. */
	stopRecording(): Promise<FleetViewSample[]>;
	/**
	 * Resolves once the planet has `count` mobile ships in clientGameModel. Event-driven
	 * (resolved from a store subscription, no polling); rejects after `timeoutMs`.
	 */
	waitForMobileShipCount(planetId: number, count: number, timeoutMs: number): Promise<void>;
	/**
	 * Resolves once the main player owns the planet in clientGameModel. Event-driven
	 * (resolved from a store subscription, no polling); rejects after `timeoutMs`.
	 */
	waitForOwnedPlanet(planetId: number, timeoutMs: number): Promise<void>;
	/**
	 * Resolves once the main player has `count` fleets in transit in clientGameModel.
	 * Event-driven (resolved from a store subscription, no polling); rejects after `timeoutMs`.
	 */
	waitForFleetsInTransitCount(count: number, timeoutMs: number): Promise<void>;
	/**
	 * Resolves once clientGameModel has a task notification of `type` for the planet.
	 * Event-driven (resolved from a store subscription, no polling); rejects after `timeoutMs`.
	 */
	waitForTaskNotification(type: number, planetId: number, timeoutMs: number): Promise<void>;
	/**
	 * Resolves once the multiplayer store's gamePaused equals `paused`. Event-driven
	 * (resolved from a store subscription, no polling); rejects after `timeoutMs`.
	 */
	waitForGamePaused(paused: boolean, timeoutMs: number): Promise<void>;
	/**
	 * Resolves on the next game tick (the first clientGameModel publish with a new
	 * currentCycle). Event-driven; rejects after `timeoutMs`.
	 */
	waitForNextTick(timeoutMs: number): Promise<void>;
	/**
	 * Sends every mobile ship on owned planet `fromPlanetId` to `toPlanetId`, as Fleet
	 * Command's Select All and Send Ships do. Returns how many ships were sent.
	 */
	sendAllMobileShips(fromPlanetId: number, toPlanetId: number): number;
	/** The planet nearest `fromPlanetId` (by hex midpoint) that the main player doesn't own, or null. */
	nearestPlanetNotOwned(fromPlanetId: number): number | null;
	/** The client model's current cycle, or null without a model. */
	currentCycle(): number | null;
	/** Whether the game is paused waiting for a player (the pause modal is up). */
	gamePaused(): boolean;
	/** The planet's build-next-ship state, or null if the main player does not own it. */
	buildLastShipState(planetId: number): BuildLastShipState | null;
	/** Number of ships of StarShipType `type` on the planet in clientGameModel. */
	starshipTypeCount(planetId: number, type: number): number;
	/** Sends UPDATE_PLANET_OPTIONS { buildLastStarship } the same way the Planet Overview checkbox does. */
	setBuildLastStarship(planetId: number, enabled: boolean): void;
	/** Sends REMOVE_PRODUCTION_ITEM for the queue item at `index`, the same way the Planet Overview remove button does. */
	removeBuildQueueItem(planetId: number, index: number): void;
	/**
	 * Sets the planet's stored resources in clientGameModel only (the server is not told).
	 * Used to simulate client/server resource drift, or, paired with the set-build-state test
	 * route, a resource change that arrives without a state sync.
	 */
	setLocalPlanetResources(
		planetId: number,
		resources: { energy?: number; ore?: number; iridium?: number; food?: number }
	): void;
	/** Opens the "player destroyed" modal for `playerName`, as the server's PLAYER_ELIMINATED does. */
	showPlayerEliminatedModal(playerName: string): void;
	/** Adds an `info` notification (an Activity entry, newest first), as a server event does. */
	addActivityNotification(message: string): void;
	/**
	 * Resolves once the planet has `count` ships of StarShipType `type` in clientGameModel.
	 * Event-driven; rejects after `timeoutMs`.
	 */
	waitForStarshipTypeCount(
		planetId: number,
		type: number,
		count: number,
		timeoutMs: number
	): Promise<void>;
	/**
	 * Resolves once the planet's build queue has `length` items in clientGameModel.
	 * Event-driven; rejects after `timeoutMs`.
	 */
	waitForBuildQueueLength(planetId: number, length: number, timeoutMs: number): Promise<void>;
}

declare global {
	interface Window {
		/** Set before the app loads (e.g. a Playwright init script) to install the hook. */
		__ASTRIARCH_TEST__?: boolean;
		__astriarchTest?: AstriarchTestApi;
	}
}
