/**
 * Test-only page hook for Playwright scenarios.
 *
 * Loaded lazily from +layout.svelte only when `window.__ASTRIARCH_TEST__ === true`
 * (set by a Playwright init script). Production builds do not include this module
 * unless built with VITE_ASTRIARCH_TEST_HOOKS=true (it is always built under
 * `vite dev`), and even then it is fetched only when that flag is set.
 *
 * Event-driven: recording subscribes to clientGameModel only between
 * startRecording() and stopRecording(), and each waitFor*() call holds one
 * store subscription (clientGameModel, or multiplayerGameStore for
 * waitForGamePaused) plus one deadline timer until it settles;
 * there is no timer or rAF polling.
 */

import { get, type Readable } from 'svelte/store';
import { tick } from 'svelte';
import { Player, StarShipType, type ClientModelData, type PlanetData } from 'astriarch-engine';
import { clientGameModel, selectedPlanetId } from '#lib/stores/gameStore.ts';
import { fleetCommandStore } from '#lib/stores/fleetCommandStore.ts';
import { webSocketService } from '#lib/services/websocket.ts';
import { multiplayerGameStore } from '#lib/stores/multiplayerGameStore.ts';
import { serverClock } from '#lib/services/serverClock.ts';
import { flattenTaskNotifications } from '#lib/components/astriarch/notification/taskNotificationList.ts';
import type {
	AstriarchTestApi,
	BuildLastShipState,
	FleetInTransitSample,
	FleetViewSample,
	PlayerSample,
	TaskNotificationSample
} from '#lib/testing/testHooksTypes.ts';

/** Same filter as FleetCommandView's `ships` ("ALL" tab). */
export function mobileShipIdsOf(planet: PlanetData | undefined | null): string[] {
	if (!planet) return [];
	return planet.planetaryFleet.starships
		.filter((s) => s.type !== StarShipType.SystemDefense && s.type !== StarShipType.SpacePlatform)
		.map((s) => s.id);
}

/** Matches a hex midpoint with a small tolerance (hexes are far larger than 0.5px). */
const MIDPOINT_TOLERANCE = 0.5;

export function fleetsInTransitOf(cgm: ClientModelData | null): FleetInTransitSample[] {
	const planets = cgm?.clientPlanets ?? [];
	return (cgm?.mainPlayer.fleetsInTransit ?? []).map((f) => {
		const dest = f.destinationHexMidPoint;
		const planet = dest
			? planets.find(
					(p) =>
						!!p.boundingHexMidPoint &&
						Math.abs(p.boundingHexMidPoint.x - dest.x) < MIDPOINT_TOLERANCE &&
						Math.abs(p.boundingHexMidPoint.y - dest.y) < MIDPOINT_TOLERANCE
				)
			: undefined;
		return {
			id: f.id,
			parsecsToDestination: f.parsecsToDestination,
			totalTravelDistance: f.totalTravelDistance ?? null,
			destinationPlanetId: planet?.id ?? null
		};
	});
}

/** The task notifications as (type, planetId) pairs, in panel order. */
export function taskNotificationsOf(cgm: ClientModelData | null): TaskNotificationSample[] {
	return flattenTaskNotifications(cgm?.taskNotifications).map((n) => ({
		type: n.type,
		planetId: n.planetId
	}));
}

/** Every starship id on the main player's owned planets and in its fleets in transit. */
export function allStarshipIdsOf(cgm: ClientModelData | null): string[] {
	if (!cgm) return [];
	return [
		...Object.values(cgm.mainPlayerOwnedPlanets).flatMap((p) =>
			p.planetaryFleet.starships.map((s) => s.id)
		),
		...cgm.mainPlayer.fleetsInTransit.flatMap((f) => f.starships.map((s) => s.id))
	];
}

/** Every player in the game as id, name and PlayerType: the main player first, then clientPlayers (the others). */
export function playersOf(cgm: ClientModelData | null): PlayerSample[] {
	if (!cgm) return [];
	return [cgm.mainPlayer, ...cgm.clientPlayers].map((p) => ({
		id: p.id,
		name: p.name,
		type: p.type
	}));
}

export interface FleetViewState {
	viewPlanetId: number | null;
	viewShipIds: string[];
}

/** Reads what the Fleet Command view currently renders. */
export function readFleetView(root: ParentNode = document): FleetViewState {
	const view = root.querySelector('[data-testid="view-fleet-command"]');
	if (!view) return { viewPlanetId: null, viewShipIds: [] };
	const attr = view.getAttribute('data-selected-planet-id');
	const viewPlanetId = attr ? Number(attr) : null;
	const viewShipIds = Array.from(view.querySelectorAll('[data-testid="ship-card"]')).map(
		(el) => el.getAttribute('data-ship-id') ?? ''
	);
	return { viewPlanetId, viewShipIds };
}

export interface FleetViewRecorderDeps {
	model: Readable<ClientModelData | null>;
	selectedPlanetId: Readable<number | null>;
	readView: () => FleetViewState;
	/** Resolves once the UI has rendered the latest store values (Svelte's tick()). */
	settle: () => Promise<void>;
	now?: () => number;
}

export interface FleetViewRecorder {
	start(): void;
	stop(): Promise<FleetViewSample[]>;
}

export function createFleetViewRecorder(deps: FleetViewRecorderDeps): FleetViewRecorder {
	const now = deps.now ?? Date.now;
	let unsubscribe: (() => void) | null = null;
	let samples: FleetViewSample[] = [];
	let pending: Promise<void>[] = [];

	function onEmit(cgm: ClientModelData | null) {
		const planetId = get(deps.selectedPlanetId);
		// Capture the model synchronously: the store publishes a mutable object.
		const sample: FleetViewSample = {
			seq: samples.length,
			wallMs: now(),
			cycle: cgm?.currentCycle ?? null,
			selectedPlanetId: planetId,
			modelShipIds:
				cgm && planetId !== null ? mobileShipIdsOf(cgm.mainPlayerOwnedPlanets[planetId]) : [],
			fleetsInTransit: fleetsInTransitOf(cgm),
			viewPlanetId: null,
			viewShipIds: [],
			viewWallMs: 0
		};
		samples.push(sample);
		pending.push(
			deps.settle().then(() => {
				const view = deps.readView();
				sample.viewPlanetId = view.viewPlanetId;
				sample.viewShipIds = view.viewShipIds;
				sample.viewWallMs = now();
			})
		);
	}

	return {
		start() {
			if (unsubscribe) return;
			samples = [];
			pending = [];
			unsubscribe = deps.model.subscribe(onEmit);
		},
		async stop() {
			unsubscribe?.();
			unsubscribe = null;
			await Promise.all(pending);
			const result = samples;
			samples = [];
			pending = [];
			return result;
		}
	};
}

/**
 * Resolves on the first `store` emission (including the current value) for which
 * `matches` holds; rejects after `timeoutMs` with `failMessage(timeoutMs, last)`, where
 * `last` is `summarize` of the latest emission. Event-driven: one subscription and one
 * deadline timer, no polling. Always unsubscribes and clears the timer.
 */
function waitForStore<T>(
	store: Readable<T>,
	matches: (value: T) => boolean,
	summarize: (value: T) => string,
	failMessage: (timeoutMs: number, last: string) => string,
	timeoutMs: number
): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		let done = false;
		let last = '';
		let unsubscribe: (() => void) | null = null;
		let timer: ReturnType<typeof setTimeout> | null = null;
		const finish = () => {
			done = true;
			if (timer !== null) clearTimeout(timer);
			timer = null;
			unsubscribe?.();
			unsubscribe = null;
		};
		unsubscribe = store.subscribe((value) => {
			if (done) return;
			// Summarize now: the store publishes a mutable object.
			last = summarize(value);
			if (matches(value)) {
				finish();
				resolve();
			}
		});
		// Svelte calls the subscriber synchronously, so it may have finished before
		// subscribe() returned.
		if (done) {
			unsubscribe();
			unsubscribe = null;
			return;
		}
		timer = setTimeout(() => {
			finish();
			reject(new Error(failMessage(timeoutMs, last)));
		}, timeoutMs);
	});
}

/** `waitForStore` for the client game model. */
function waitForModel(
	model: Readable<ClientModelData | null>,
	matches: (cgm: ClientModelData | null) => boolean,
	summarize: (cgm: ClientModelData | null) => string,
	failMessage: (timeoutMs: number, last: string) => string,
	timeoutMs: number
): Promise<void> {
	return waitForStore(model, matches, summarize, failMessage, timeoutMs);
}

/**
 * Resolves on the first `store` emission (including the current value) whose `gamePaused`
 * equals `paused`; rejects after `timeoutMs`. Event-driven: one subscription and one
 * deadline timer, no polling. Always unsubscribes and clears the timer.
 */
export function waitForGamePaused(
	store: Readable<{ gamePaused: boolean }>,
	paused: boolean,
	timeoutMs: number
): Promise<void> {
	return waitForStore(
		store,
		(state) => state.gamePaused === paused,
		(state) => String(state.gamePaused),
		(ms, last) => `game paused did not become ${paused} within ${ms}ms (last ${last})`,
		timeoutMs
	);
}

/**
 * Resolves on the first `model` emission (including the current value) where `planetId`
 * has `count` mobile ships; rejects after `timeoutMs`. Event-driven: one subscription
 * and one deadline timer, no polling. Always unsubscribes and clears the timer.
 */
export function waitForMobileShipCount(
	model: Readable<ClientModelData | null>,
	planetId: number,
	count: number,
	timeoutMs: number
): Promise<void> {
	const shipCount = (cgm: ClientModelData | null) =>
		mobileShipIdsOf(cgm?.mainPlayerOwnedPlanets[planetId]).length;
	return waitForModel(
		model,
		(cgm) => shipCount(cgm) === count,
		(cgm) => String(shipCount(cgm)),
		(ms, last) =>
			`mobile ship count on planet ${planetId} did not reach ${count} within ${ms}ms (last ${last})`,
		timeoutMs
	);
}

/**
 * Resolves on the first `model` emission (including the current value) where the main
 * player owns `planetId`; rejects after `timeoutMs`. Event-driven, like
 * waitForMobileShipCount.
 */
export function waitForOwnedPlanet(
	model: Readable<ClientModelData | null>,
	planetId: number,
	timeoutMs: number
): Promise<void> {
	return waitForModel(
		model,
		(cgm) => !!cgm?.mainPlayer.ownedPlanetIds.includes(planetId),
		(cgm) => (cgm?.mainPlayer.ownedPlanetIds ?? []).join(', '),
		(ms, last) => `planet ${planetId} was not owned within ${ms}ms (owned [${last}])`,
		timeoutMs
	);
}

/**
 * Resolves on the first `model` emission (including the current value) where the main
 * player has `count` fleets in transit; rejects after `timeoutMs`. Event-driven, like
 * waitForMobileShipCount.
 */
export function waitForFleetsInTransitCount(
	model: Readable<ClientModelData | null>,
	count: number,
	timeoutMs: number
): Promise<void> {
	const fleetCount = (cgm: ClientModelData | null) =>
		(cgm?.mainPlayer.fleetsInTransit ?? []).length;
	return waitForModel(
		model,
		(cgm) => fleetCount(cgm) === count,
		(cgm) => String(fleetCount(cgm)),
		(ms, last) => `fleets in transit did not reach ${count} within ${ms}ms (last ${last})`,
		timeoutMs
	);
}

/**
 * Resolves on the next game tick: the first `model` emission whose currentCycle differs
 * from the current one (only the game loop advances it). Event-driven; rejects after
 * `timeoutMs`.
 */
export function waitForNextTick(
	model: Readable<ClientModelData | null>,
	timeoutMs: number
): Promise<void> {
	const start = get(model)?.currentCycle ?? null;
	return waitForModel(
		model,
		(cgm) => !!cgm && cgm.currentCycle !== start,
		(cgm) => String(cgm?.currentCycle ?? null),
		(ms, last) => `no game tick within ${ms}ms (cycle stayed ${last})`,
		timeoutMs
	);
}

/**
 * Resolves on the first `model` emission (including the current value) that has a task
 * notification of `type` for `planetId`; rejects after `timeoutMs`. Event-driven, like
 * waitForMobileShipCount.
 */
export function waitForTaskNotification(
	model: Readable<ClientModelData | null>,
	type: number,
	planetId: number,
	timeoutMs: number
): Promise<void> {
	return waitForModel(
		model,
		(cgm) => taskNotificationsOf(cgm).some((t) => t.type === type && t.planetId === planetId),
		(cgm) =>
			taskNotificationsOf(cgm)
				.map((t) => `${t.type}:${t.planetId}`)
				.join(', '),
		(ms, last) =>
			`task (type ${type}, planet ${planetId}) did not appear within ${ms}ms (tasks [${last}])`,
		timeoutMs
	);
}

/** The planet's build-next-ship state, or null if the main player does not own it. */
export function buildLastShipStateOf(
	cgm: ClientModelData | null,
	planetId: number
): BuildLastShipState | null {
	const planet = cgm?.mainPlayerOwnedPlanets[planetId];
	if (!cgm || !planet) return null;
	const totals = Player.getTotalResourceAmount(cgm.mainPlayer, cgm.mainPlayerOwnedPlanets);
	return {
		buildLastStarship: planet.buildLastStarship,
		starshipTypeLastBuilt: planet.starshipTypeLastBuilt,
		queue: planet.buildQueue.map((item) => item.starshipData?.type ?? null),
		eligible: Player.getEligibleBuildLastShipPlanetList(cgm).some((e) => e.planetId === planetId),
		totalResources: {
			energy: totals.energy,
			ore: totals.ore,
			iridium: totals.iridium,
			food: totals.food
		}
	};
}

function starshipTypeCountOf(cgm: ClientModelData | null, planetId: number, type: number): number {
	return (cgm?.mainPlayerOwnedPlanets[planetId]?.planetaryFleet.starships ?? []).filter(
		(s) => s.type === type
	).length;
}

/**
 * Resolves on the first `model` emission (including the current value) where `planetId`
 * has `count` ships of `type`; rejects after `timeoutMs`. Event-driven, like
 * waitForMobileShipCount.
 */
export function waitForStarshipTypeCount(
	model: Readable<ClientModelData | null>,
	planetId: number,
	type: number,
	count: number,
	timeoutMs: number
): Promise<void> {
	return waitForModel(
		model,
		(cgm) => starshipTypeCountOf(cgm, planetId, type) === count,
		(cgm) => String(starshipTypeCountOf(cgm, planetId, type)),
		(ms, last) =>
			`count of ship type ${type} on planet ${planetId} did not reach ${count} within ${ms}ms (last ${last})`,
		timeoutMs
	);
}

/**
 * Resolves on the first `model` emission (including the current value) where `planetId`'s
 * build queue has `length` items; rejects after `timeoutMs`. Event-driven, like
 * waitForMobileShipCount.
 */
export function waitForBuildQueueLength(
	model: Readable<ClientModelData | null>,
	planetId: number,
	length: number,
	timeoutMs: number
): Promise<void> {
	const queueLength = (cgm: ClientModelData | null) =>
		cgm?.mainPlayerOwnedPlanets[planetId]?.buildQueue.length ?? -1;
	return waitForModel(
		model,
		(cgm) => queueLength(cgm) === length,
		(cgm) => String(queueLength(cgm)),
		(ms, last) =>
			`build queue on planet ${planetId} did not reach length ${length} within ${ms}ms (last ${last})`,
		timeoutMs
	);
}

/** Sends every mobile ship on `fromPlanetId` to `toPlanetId`; returns how many were sent. */
function sendAllMobileShips(fromPlanetId: number, toPlanetId: number): number {
	const planet = get(clientGameModel)?.mainPlayerOwnedPlanets[fromPlanetId];
	if (!planet) throw new Error(`planet ${fromPlanetId} is not owned by the main player`);
	const shipsByType = {
		scouts: [] as string[],
		destroyers: [] as string[],
		cruisers: [] as string[],
		battleships: [] as string[]
	};
	for (const ship of planet.planetaryFleet.starships) {
		if (ship.type === StarShipType.Scout) shipsByType.scouts.push(ship.id);
		else if (ship.type === StarShipType.Destroyer) shipsByType.destroyers.push(ship.id);
		else if (ship.type === StarShipType.Cruiser) shipsByType.cruisers.push(ship.id);
		else if (ship.type === StarShipType.Battleship) shipsByType.battleships.push(ship.id);
	}
	const count = Object.values(shipsByType).reduce((n, ids) => n + ids.length, 0);
	if (count > 0) webSocketService.sendShips(fromPlanetId, toPlanetId, shipsByType);
	return count;
}

export function nearestPlanetNotOwnedOf(
	cgm: ClientModelData | null,
	fromPlanetId: number
): number | null {
	const planets = cgm?.clientPlanets ?? [];
	const from = planets.find((p) => p.id === fromPlanetId)?.boundingHexMidPoint;
	if (!cgm || !from) return null;
	const owned = new Set(cgm.mainPlayer.ownedPlanetIds);
	let nearest: { id: number; d: number } | null = null;
	for (const p of planets) {
		if (owned.has(p.id) || !p.boundingHexMidPoint) continue;
		const d = Math.hypot(p.boundingHexMidPoint.x - from.x, p.boundingHexMidPoint.y - from.y);
		if (!nearest || d < nearest.d) nearest = { id: p.id, d };
	}
	return nearest?.id ?? null;
}

export function installTestHooks(): void {
	if (window.__astriarchTest) return;
	const recorder = createFleetViewRecorder({
		model: clientGameModel,
		selectedPlanetId,
		readView: () => readFleetView(document),
		settle: tick
	});
	const api: AstriarchTestApi = {
		ownedPlanetIds: () => get(clientGameModel)?.mainPlayer.ownedPlanetIds.slice() ?? [],
		selectedPlanetId: () => get(selectedPlanetId),
		mobileShipIds: (planetId) =>
			mobileShipIdsOf(get(clientGameModel)?.mainPlayerOwnedPlanets[planetId]),
		fleetsInTransit: () => fleetsInTransitOf(get(clientGameModel)),
		fleetCommandDestinationPlanetId: () => get(fleetCommandStore).destinationPlanetId,
		taskNotifications: () => taskNotificationsOf(get(clientGameModel)),
		allStarshipIds: () => allStarshipIdsOf(get(clientGameModel)),
		players: () => playersOf(get(clientGameModel)),
		requestStateSync: () => webSocketService.requestStateSync(),
		serverClockOffsetMs: () => serverClock.offsetMs,
		startRecording: () => recorder.start(),
		stopRecording: () => recorder.stop(),
		waitForMobileShipCount: (planetId, count, timeoutMs) =>
			waitForMobileShipCount(clientGameModel, planetId, count, timeoutMs),
		waitForOwnedPlanet: (planetId, timeoutMs) =>
			waitForOwnedPlanet(clientGameModel, planetId, timeoutMs),
		waitForFleetsInTransitCount: (count, timeoutMs) =>
			waitForFleetsInTransitCount(clientGameModel, count, timeoutMs),
		waitForTaskNotification: (type, planetId, timeoutMs) =>
			waitForTaskNotification(clientGameModel, type, planetId, timeoutMs),
		waitForNextTick: (timeoutMs) => waitForNextTick(clientGameModel, timeoutMs),
		sendAllMobileShips,
		nearestPlanetNotOwned: (fromPlanetId) =>
			nearestPlanetNotOwnedOf(get(clientGameModel), fromPlanetId),
		currentCycle: () => get(clientGameModel)?.currentCycle ?? null,
		gamePaused: () => get(multiplayerGameStore).gamePaused,
		waitForGamePaused: (paused, timeoutMs) =>
			waitForGamePaused(multiplayerGameStore, paused, timeoutMs),
		buildLastShipState: (planetId) => buildLastShipStateOf(get(clientGameModel), planetId),
		starshipTypeCount: (planetId, type) =>
			starshipTypeCountOf(get(clientGameModel), planetId, type),
		setBuildLastStarship: (planetId, enabled) =>
			webSocketService.updatePlanetOptions(planetId, { buildLastStarship: enabled }),
		removeBuildQueueItem: (planetId, index) => {
			webSocketService.updatePlanetBuildQueue(planetId, 'remove', undefined, index);
		},
		setLocalPlanetResources: (planetId, resources) => {
			const cgm = get(clientGameModel);
			const planet = cgm?.mainPlayerOwnedPlanets[planetId];
			if (!cgm || !planet) throw new Error(`planet ${planetId} is not owned by the main player`);
			Object.assign(planet.resources, resources);
			clientGameModel.set(cgm);
		},
		showPlayerEliminatedModal: (playerName) =>
			multiplayerGameStore.setPlayerEliminatedModal({
				show: true,
				playerName,
				playerId: 'test',
				reason: 'destroyed'
			}),
		addActivityNotification: (message) =>
			multiplayerGameStore.addNotification({ type: 'info', message, timestamp: Date.now() }),
		waitForStarshipTypeCount: (planetId, type, count, timeoutMs) =>
			waitForStarshipTypeCount(clientGameModel, planetId, type, count, timeoutMs),
		waitForBuildQueueLength: (planetId, length, timeoutMs) =>
			waitForBuildQueueLength(clientGameModel, planetId, length, timeoutMs)
	};
	window.__astriarchTest = api;
	console.info('[test] window.__astriarchTest installed');
}
