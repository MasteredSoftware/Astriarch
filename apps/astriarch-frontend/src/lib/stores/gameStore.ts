import { writable, derived, type Writable } from 'svelte/store';
import {
	getPlayerTotalResources,
	getPlayerTotalResourceProductionPerTurn,
	getPlayerTotalPopulation,
	Grid,
	type ClientModelData,
	type GameSpeed,
	ResearchType,
	GALAXY_WIDTH,
	GALAXY_HEIGHT,
	MS_PER_TICK,
	type ClientPlanet,
	type PlanetData,
	type ResearchProgressByType
} from 'astriarch-engine';
import { webSocketService } from '#lib/services/websocket.ts';
import { serverClock } from '#lib/services/serverClock.ts';
import { instrumentStore, perfCount, perfStart, perfEnd } from '#lib/perf/perfMonitor.ts';
import {
	convertClientNotificationToUINotification,
	isBuildCompletionNotification
} from '#lib/utils/notificationUtils.ts';
import { multiplayerGameStore } from '#lib/stores/multiplayerGameStore.ts';
import { createFixedTickLoop } from '#lib/stores/fixedTickLoop.ts';
import { ArrivalRetrySchedule } from '#lib/stores/arrivalRetry.ts';
import { GameSpeedSwitches } from '#lib/stores/gameSpeedSwitch.ts';
import { reanchorOnResume, type ResumeClock } from '#lib/stores/resumeClock.ts';

// Game state stores
export const clientGameModel = instrumentStore(
	'clientGameModel',
	writable<ClientModelData | null>(null)
);
export const gameGrid = writable<Grid | null>(null);
export const notifications = writable<string[]>([]);
export const isGameRunning = writable<boolean>(true);
export const selectedPlanetId = writable<number | null>(null);

// Resource data derived from client game model
export const resourceData = derived(clientGameModel, ($clientGameModel) => {
	if (!$clientGameModel) {
		return {
			total: {
				food: 0,
				energy: 0,
				research: 0,
				ore: 0,
				iridium: 0,
				production: 0
			},
			perTurn: {
				food: 0,
				energy: 0,
				research: 0,
				ore: 0,
				iridium: 0,
				production: 0
			}
		};
	}

	// Get actual resources from the game model using the correct API
	const totalResources = getPlayerTotalResources(
		$clientGameModel.mainPlayer,
		$clientGameModel.mainPlayerOwnedPlanets
	);
	const perTurnResources = getPlayerTotalResourceProductionPerTurn(
		$clientGameModel.mainPlayer,
		$clientGameModel.mainPlayerOwnedPlanets
	);

	// Calculate total population to show net food production (after consumption)
	const totalPopulation = getPlayerTotalPopulation(
		$clientGameModel.mainPlayer,
		$clientGameModel.mainPlayerOwnedPlanets
	);

	const foodDiffPerTurn = perTurnResources.food - totalPopulation;
	const totalFoodAmount = totalResources.food;

	// Calculate food color based on old game logic
	let foodColor = 'green';
	if (foodDiffPerTurn < 0) {
		if (foodDiffPerTurn + totalFoodAmount < totalPopulation) {
			foodColor = 'red'; // We're going to starve
		} else {
			foodColor = 'yellow'; // Losing food but won't starve yet
		}
	} else if (
		totalFoodAmount < totalPopulation ||
		foodDiffPerTurn + totalFoodAmount < totalPopulation
	) {
		foodColor = 'orange'; // Gaining food but will still starve
	}

	return {
		total: totalResources,
		perTurn: {
			...perTurnResources,
			// Subtract population consumption from food production to show net gain/loss
			food: foodDiffPerTurn
		},
		colors: {
			food: foodColor
		}
	};
});

// Population derived from client game model
export const population = derived(clientGameModel, ($clientGameModel) => {
	if (!$clientGameModel) return 0;

	return getPlayerTotalPopulation(
		$clientGameModel.mainPlayer,
		$clientGameModel.mainPlayerOwnedPlanets
	);
});

// Current cycle derived from client game model
export const currentCycle = derived(clientGameModel, ($clientGameModel) => {
	if (!$clientGameModel) return 0;
	return $clientGameModel.currentCycle;
});

// Research progress derived from client game model (creates new objects for reactivity)
export const researchProgress = derived<Writable<ClientModelData | null>, ResearchProgressByType>(
	clientGameModel,
	($clientGameModel) => {
		if (!$clientGameModel) {
			return {} as ResearchProgressByType;
		}
		// Create new objects to ensure Svelte reactivity works with nested mutations
		const progress = $clientGameModel.mainPlayer.research.researchProgressByType;
		const computed: ResearchProgressByType = Object.keys(progress).reduce((acc, key) => {
			acc[Number(key) as ResearchType] = { ...progress[Number(key) as ResearchType] };
			return acc;
		}, {} as ResearchProgressByType);
		return computed;
	}
);

// Current research type derived from client game model
export const currentResearchType = derived(clientGameModel, ($clientGameModel) => {
	if (!$clientGameModel) return null;
	return $clientGameModel.mainPlayer.research.researchTypeInQueue;
});

// Research percent derived from client game model
export const researchPercent = derived(clientGameModel, ($clientGameModel) => {
	if (!$clientGameModel) return 0;
	return $clientGameModel.mainPlayer.research.researchPercent || 0;
});

// Current game speed derived from client game model
export const currentGameSpeed = derived(clientGameModel, ($clientGameModel) => {
	if (!$clientGameModel) return 3; // Default to normal speed
	return $clientGameModel.gameOptions.gameSpeed || 3;
});

// Current game speed as number (1-5) for UI display
export const currentGameSpeedNumber = derived(currentGameSpeed, ($gameSpeed) => {
	// GameSpeed enum values map directly to numbers 1-5
	return $gameSpeed;
});

// Friendly time display derived from current cycle
export const gameTime = derived(currentCycle, ($currentCycle) => {
	// Convert cycles to a more meaningful time representation
	const truncatedCycle = Math.floor($currentCycle) + 1;
	return {
		cycle: truncatedCycle,
		stardate: 3000 + truncatedCycle
	};
});
export const currentResearch = derived(clientGameModel, ($clientGameModel) => {
	if (!$clientGameModel || !$clientGameModel.mainPlayer.research.researchTypeInQueue) {
		return 'Nothing';
	}

	const researchType = $clientGameModel.mainPlayer.research.researchTypeInQueue;
	const researchNames: Record<number, string> = {
		[ResearchType.NEW_SHIP_TYPE_DEFENDER]: 'Defender Ship',
		[ResearchType.NEW_SHIP_TYPE_SCOUT]: 'Scout Ship',
		[ResearchType.NEW_SHIP_TYPE_DESTROYER]: 'Destroyer Ship',
		[ResearchType.NEW_SHIP_TYPE_CRUISER]: 'Cruiser Ship',
		[ResearchType.NEW_SHIP_TYPE_BATTLESHIP]: 'Battleship',
		[ResearchType.COMBAT_IMPROVEMENT_ATTACK]: 'Combat Attack',
		[ResearchType.COMBAT_IMPROVEMENT_DEFENSE]: 'Combat Defense',
		[ResearchType.PROPULSION_IMPROVEMENT]: 'Propulsion',
		[ResearchType.BUILDING_EFFICIENCY_IMPROVEMENT_FARMS]: 'Farm Efficiency',
		[ResearchType.BUILDING_EFFICIENCY_IMPROVEMENT_MINES]: 'Mine Efficiency',
		[ResearchType.BUILDING_EFFICIENCY_IMPROVEMENT_COLONIES]: 'Colony Growth',
		[ResearchType.BUILDING_EFFICIENCY_IMPROVEMENT_FACTORIES]: 'Factory Efficiency',
		[ResearchType.SPACE_PLATFORM_IMPROVEMENT]: 'Space Platforms'
	};

	return researchNames[researchType] || 'Unknown Research';
});

// Selected planet derived from selectedPlanetId and clientGameModel
export const selectedPlanet = derived(
	[selectedPlanetId, clientGameModel],
	([$selectedPlanetId, $clientGameModel]): PlanetData | ClientPlanet | null => {
		if (!$selectedPlanetId || !$clientGameModel) return null;

		// First check if it's an owned planet (full PlanetData)
		const ownedPlanet = $clientGameModel.mainPlayerOwnedPlanets[$selectedPlanetId];
		if (ownedPlanet) {
			return ownedPlanet;
		}

		// Then check if it's a known client planet (ClientPlanet)
		const clientPlanet = $clientGameModel.clientPlanets.find((p) => p.id === $selectedPlanetId);
		if (clientPlanet) {
			return clientPlanet;
		}

		return null;
	}
);

// Game actions
export const gameActions = {
	clearNotifications() {
		notifications.set([]);
	},

	// Clear a specific fleet from the pending arrival tracking (called when server confirms conflict
	// resolution). Returns true if the fleet was pending.
	clearPendingArrivalFleet(fleetId: number): boolean {
		if (!pendingArrivalFleets.has(fleetId)) return false;
		console.log(`Clearing pending arrival fleet ${fleetId} - server confirmed resolution`);
		pendingArrivalFleets.delete(fleetId);
		if (pendingArrivalFleets.size === 0) arrivalRetry.reset();
		return true;
	},

	// Clear all pending arrival fleets (called on full state sync)
	clearAllPendingArrivalFleets() {
		if (pendingArrivalFleets.size > 0) {
			console.log(`Clearing all ${pendingArrivalFleets.size} pending arrival fleets`);
			pendingArrivalFleets.clear();
		}
		arrivalRetry.reset();
	},

	// Planet selection actions
	selectPlanet(planetId: number | null) {
		console.log('gameActions.selectPlanet called with ID:', planetId);
		selectedPlanetId.set(planetId);
	},

	selectHomePlanet() {
		const cgm = get(clientGameModel);

		const homePlanetId = cgm?.mainPlayer.homePlanetId;
		if (!homePlanetId) {
			selectedPlanetId.set(null);
			return;
		}

		selectedPlanetId.set(homePlanetId);
	},

	pauseGame() {
		isGameRunning.set(false);
		gameLoop.stop();
	},

	resumeGame() {
		isGameRunning.set(true);
		gameLoop.start();
	},

	/**
	 * A speed change from the server. The game switches speed at server time `switchedAt`:
	 * the game tick advances at the old speed up to it, then at the new speed (see
	 * gameSpeedSwitch.ts). The change is queued even while the game loop is stopped: the model
	 * keeps its old time, so applying the speed at once would count the paused gap at the new
	 * speed. Without a switch point the new speed applies at once.
	 */
	applyServerGameSpeed(newSpeed: GameSpeed, switchedAt?: number, switchCycle?: number) {
		const cgm = get(clientGameModel);
		if (!cgm) return;
		// This answer matches the speed this client asked for: the request is answered
		if (get(requestedGameSpeed) === newSpeed) requestedGameSpeed.set(null);
		if (switchedAt !== undefined) {
			gameSpeedSwitches.add({ newSpeed, switchedAt, switchCycle });
			gameSpeedQueueChanged.update((n) => n + 1);
			return;
		}
		clientGameModel.set({ ...cgm, gameOptions: { ...cgm.gameOptions, gameSpeed: newSpeed } });
	},

	/** Drops speed changes still waiting for their switch point, and the requested speed (a new game). */
	clearGameSpeedSwitches() {
		gameSpeedSwitches.clear();
		gameSpeedQueueChanged.update((n) => n + 1);
		requestedGameSpeed.set(null);
	},

	/** Forgets the speed this client asked for (the speed panel closed). */
	clearRequestedGameSpeed() {
		requestedGameSpeed.set(null);
	},

	/** How many speed changes are queued, waiting for their switch point. For tests and diagnostics. */
	pendingGameSpeedSwitchCount(): number {
		return gameSpeedSwitches.size;
	},

	/**
	 * The game resumed after a pause this client stayed connected through (#100): re-anchors the
	 * model on the server's resume clock, so the pause doesn't count as game time (see
	 * resumeClock.ts). Speed changes made during the pause are in the resume clock's speed.
	 */
	applyResumeClock(clock: ResumeClock) {
		gameSpeedSwitches.dropThrough(clock.resumedAt);
		gameSpeedQueueChanged.update((n) => n + 1);
		const cgm = get(clientGameModel);
		if (cgm) clientGameModel.set(reanchorOnResume(cgm, clock));
	},

	/** Drops the queued speed changes a replacement model (taken at `snapshotTime`) already includes. */
	dropGameSpeedSwitchesThrough(snapshotTime: number) {
		gameSpeedSwitches.dropThrough(snapshotTime);
		gameSpeedQueueChanged.update((n) => n + 1);
	},

	/**
	 * Asks the server to change the game speed. The model's speed changes when the server's
	 * answer arrives, at the server's switch point (see applyServerGameSpeed()), not here: an
	 * optimistic change would run the client at the new speed before the server switches.
	 */
	setGameSpeed(newSpeed: number) {
		const cgm = get(clientGameModel);
		if (!cgm) return;

		// Convert number (1-5) to GameSpeed enum
		const gameSpeedMap = {
			1: 1, // GameSpeed.SLOWEST
			2: 2, // GameSpeed.SLOW
			3: 3, // GameSpeed.NORMAL
			4: 4, // GameSpeed.FAST
			5: 5 // GameSpeed.FASTEST
		};

		const gameSpeedEnum = gameSpeedMap[newSpeed as keyof typeof gameSpeedMap];
		if (!gameSpeedEnum) return;

		// The server switches speed and broadcasts it to every player (this one included)
		webSocketService.setGameSpeed(gameSpeedEnum);
		requestedGameSpeed.set(newSpeed);
	}
};

// Helper to get current store values
function get<T>(store: { subscribe: (fn: (value: T) => void) => () => void }): T {
	let value: T;
	const unsubscribe = store.subscribe((v) => (value = v));
	unsubscribe();
	return value!;
}

// Game clock: advances the client model at a fixed tick (MS_PER_TICK), not every
// frame. Each tick publishes one clientGameModel update; the canvas and UI react
// to that. Smooth fleet motion between ticks is the canvas's job (see GalaxyCanvas).

// Track fleets that have arrived at unowned planets and are awaiting server conflict resolution.
// Maps fleet ID → timestamp (serverClock.localNow()) when arrival was first detected.
const pendingArrivalFleets = new Map<number, number>();

// How long to wait for server confirmation before requesting a full state sync (ms)
const PENDING_ARRIVAL_TIMEOUT_MS = 15000;

// While an arrival is unresolved, ask the server again with backoff (see arrivalRetry.ts). The
// game clock runs on the server's clock, so the request sent on the arrival tick normally
// resolves it; the server resolves an arrival only once its own fleet has arrived, so a clock
// correction that is still slewing (or a lost answer) can need another one. This asks again
// instead of waiting for the server's next 10s game clock tick or the 15s state sync.
const arrivalRetry = new ArrivalRetrySchedule();

// Speed changes from the server, applied by the game tick at their switch point
const gameSpeedSwitches = new GameSpeedSwitches();

/**
 * The last speed this client asked for that no server answer has matched yet. Cleared in
 * applyServerGameSpeed (once per answer, so answers are never coalesced), when the speed panel
 * closes, and on a new game.
 */
export const requestedGameSpeed = writable<number | null>(null);

// Bumped whenever the queue changes (the queue is not a store), so scheduledGameSpeed updates
const gameSpeedQueueChanged = writable(0);

/**
 * The speed the game is heading to: the newest queued switch, else the model's speed. Unlike
 * currentGameSpeed it already reflects an answer the game tick has not applied yet.
 */
export const scheduledGameSpeed = derived(
	[currentGameSpeed, gameSpeedQueueChanged],
	([$speed]) => gameSpeedSwitches.newestSpeed ?? $speed
);

/** One game clock tick. Returns false to stop the loop. */
function gameTick(): boolean {
	perfCount('gameLoop.tick');
	const loopStart = perfStart();
	if (!get(isGameRunning)) {
		return false;
	}

	const cgm = get(clientGameModel);
	const grid = get(gameGrid);

	if (cgm && grid) {
		// Advance the client game model time continuously
		const cycleBefore = Math.trunc(cgm.currentCycle);
		const advanceStart = perfStart();
		// On the server's clock, so the client's cycle matches the server's (see serverClock.ts).
		// The engine never moves the model back: after a state sync ahead of this clock it holds.
		// A speed change from the server switches at its switch point (see gameSpeedSwitch.ts).
		const queuedBefore = gameSpeedSwitches.size;
		const result = gameSpeedSwitches.advance(cgm, grid, serverClock.now());
		if (gameSpeedSwitches.size !== queuedBefore) gameSpeedQueueChanged.update((n) => n + 1);
		perfEnd('engine.advanceClientGameModelTime', advanceStart);
		clientGameModel.set(result.clientGameModel);

		// A new cycle: resources have accrued, so a planet whose last ship was unaffordable
		// when it finished may now be able to build it (Build Next Ship). Only planets still
		// armed (they missed a re-queue) are retried.
		let shouldCheckAutoQueue = Math.trunc(result.clientGameModel.currentCycle) > cycleBefore;
		// Planets that finished a build: Build Next Ship should re-queue on these.
		const completedPlanetIds: number[] = [];

		// Process notifications from the engine immediately
		if (result.notifications.length > 0) {
			for (const notification of result.notifications) {
				// Convert engine notification to UI notification
				const uiNotification = convertClientNotificationToUINotification(notification);
				if (uiNotification) {
					multiplayerGameStore.addNotification(uiNotification);
				}

				// Check if this is a build completion notification
				if (isBuildCompletionNotification(notification)) {
					shouldCheckAutoQueue = true;
					const planetId = (notification.data as { planetId?: number } | undefined)?.planetId;
					if (typeof planetId === 'number') {
						completedPlanetIds.push(planetId);
					}
				}
			}
		}

		// Trigger auto-queue check if builds completed or a new cycle started
		if (shouldCheckAutoQueue) {
			webSocketService.requestAutoQueueCheck(completedPlanetIds);
		}

		if (result.fleetsArrivingOnUnownedPlanets.length > 0) {
			// Track newly arriving fleets and request server time advancement only for new ones
			let hasNewArrivals = false;
			// Durations on the local monotonic clock, so a wall-clock step doesn't age or freeze them
			const now = serverClock.localNow();
			for (const fleet of result.fleetsArrivingOnUnownedPlanets) {
				if (!pendingArrivalFleets.has(fleet.id)) {
					pendingArrivalFleets.set(fleet.id, now);
					hasNewArrivals = true;
				}
			}
			if (hasNewArrivals) {
				console.log('Fleets arriving on unowned planets, requesting state synchronization');
				arrivalRetry.start(now);
				webSocketService.requestGameTimeAdvancement();
			}
		}

		// Check for pending arrival fleets that have been waiting too long
		// This handles edge cases where the server event was lost or never sent
		if (pendingArrivalFleets.size > 0) {
			const now = serverClock.localNow();
			let hasTimedOut = false;
			for (const [fleetId, timestamp] of pendingArrivalFleets) {
				if (now - timestamp > PENDING_ARRIVAL_TIMEOUT_MS) {
					console.warn(
						`Fleet ${fleetId} pending arrival timed out after ${PENDING_ARRIVAL_TIMEOUT_MS}ms - requesting full state sync`
					);
					pendingArrivalFleets.delete(fleetId);
					hasTimedOut = true;
				}
			}
			if (pendingArrivalFleets.size === 0) arrivalRetry.reset();
			if (hasTimedOut) {
				webSocketService.requestStateSync();
			} else if (pendingArrivalFleets.size > 0 && arrivalRetry.shouldRetry(now)) {
				console.log('Fleet arrival not resolved yet - requesting game time advancement again');
				webSocketService.requestGameTimeAdvancement();
			}
		}
	}

	perfEnd('gameLoop.total', loopStart);
	return true;
}

const gameLoop = createFixedTickLoop(gameTick, MS_PER_TICK);

// Construct the grid once when a game is started/resumed
clientGameModel.subscribe((cgm) => {
	const currentGrid = get(gameGrid);

	if (cgm && cgm.gameOptions && !currentGrid) {
		// Only construct grid once when we have game options but no grid yet
		const grid = new Grid(GALAXY_WIDTH, GALAXY_HEIGHT, cgm.gameOptions);
		gameGrid.set(grid);
		console.log('Client-side grid constructed with', grid.hexes.length, 'hexes');
	} else if (!cgm) {
		// Clear the grid when no game model
		gameGrid.set(null);
	}
});

// NOTE: Old EventNotification sync logic removed - now using new ClientEvent architecture
// Time-based events are sent from server via CLIENT_EVENT messages
// No need to subscribe to engine events or trigger full state syncs

// Start the game loop when both client game model and grid are loaded
clientGameModel.subscribe((cgm) => {
	const grid = get(gameGrid);
	if (cgm && grid && get(isGameRunning)) {
		gameLoop.ensureRunning();
	}
});

gameGrid.subscribe((grid) => {
	const cgm = get(clientGameModel);
	if (cgm && grid && get(isGameRunning)) {
		gameLoop.ensureRunning();
	}
});
