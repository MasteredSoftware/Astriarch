import { Player, type ClientModelData, type PlanetProductionItemData } from 'astriarch-engine';

/** One planet Build Next Ship could queue a ship on, as Player.getEligibleBuildLastShipPlanetList lists it. */
export interface EligibleAutoQueuePlanet {
	planetId: number;
	productionItem: PlanetProductionItemData;
}

export interface BuildNextShipAutoQueueDeps {
	/** The current client game model, or null when there is no game. */
	getModel(): ClientModelData | null;
	/** Planets that can build their last ship right now. Defaults to Player.getEligibleBuildLastShipPlanetList. */
	getEligible?(model: ClientModelData): EligibleAutoQueuePlanet[];
	/**
	 * Sends QUEUE_PRODUCTION_ITEM with metadata.autoQueued. Returns the commandId sent to the
	 * server, or null if nothing was sent (the command failed local validation).
	 */
	sendAutoQueue(planetId: number, productionItem: PlanetProductionItemData): string | null;
	/**
	 * Whether the command still awaits the server's answer. When it returns false for the
	 * in-flight command, the answer was handled elsewhere and the slot is released.
	 */
	isPending?(commandId: string): boolean;
}

/**
 * Planets a full state sync should arm: Build Next Ship on, an empty queue and a last-built
 * ship in `next`, unless `prev` already showed that same idle state. A queue the player
 * emptied on purpose was already idle before the sync, so it stays paused; a queue that was
 * non-empty (built while away, or a rejected optimistic auto-queue) or whose last-built ship
 * changed is armed. With no previous model every matching planet is armed.
 */
export function planetsToArmAfterSync(
	prev: ClientModelData | null | undefined,
	next: ClientModelData
): number[] {
	const ids: number[] = [];
	for (const planet of Object.values(next.mainPlayerOwnedPlanets)) {
		if (
			!planet.buildLastStarship ||
			planet.buildQueue.length > 0 ||
			planet.starshipTypeLastBuilt == null
		) {
			continue;
		}
		const before = prev?.mainPlayerOwnedPlanets[planet.id];
		const alreadyIdle =
			!!before &&
			before.buildLastStarship &&
			before.buildQueue.length === 0 &&
			before.starshipTypeLastBuilt === planet.starshipTypeLastBuilt &&
			before.starshipCustomShipLastBuilt === planet.starshipCustomShipLastBuilt;
		if (!alreadyIdle) {
			ids.push(planet.id);
		}
	}
	return ids;
}

/**
 * Client-side state machine for Build Next Ship (planet.buildLastStarship).
 *
 * Only "armed" planets are auto-queued: ones that finished a build, had the option turned on,
 * or arrived idle in a full sync (see planetsToArmAfterSync). Confirmation, a player edit of the
 * queue, or turning the option off disarms a planet, so emptying the queue still pauses it.
 *
 * One auto-queue command is in flight at a time. The slot is released when the server
 * confirms (onConfirmed) or rejects (onRejected) it, and also when its answer may have been
 * lost: a full state sync (onFullSync), a socket close after the command left the outgoing
 * queue (onSocketClosed), or the 10s not-ACKed backstop (onUnanswered). Rejected, locally
 * failing and lost-answer planets are skipped for the rest of the current cycle, so they can
 * neither loop nor block other planets, and a slow command has time to land before its
 * planet is retried.
 */
export class BuildNextShipAutoQueue {
	private inFlight: { commandId: string; planetId: number } | null = null;
	private requested = false;
	/** planetId -> whole cycle the planet is skipped for. */
	private readonly blockedUntilCycle = new Map<number, number>();
	private readonly armed = new Set<number>();
	private readonly getEligible: (model: ClientModelData) => EligibleAutoQueuePlanet[];

	constructor(private readonly deps: BuildNextShipAutoQueueDeps) {
		this.getEligible =
			deps.getEligible ?? ((model) => Player.getEligibleBuildLastShipPlanetList(model));
	}

	/** Arms the planets and marks a check as requested. Call process() afterwards. */
	request(armPlanetIds: number[] = []) {
		this.arm(armPlanetIds);
		this.requested = true;
	}

	arm(planetIds: number[]) {
		for (const id of planetIds) {
			this.armed.add(id);
		}
	}

	disarm(planetId: number) {
		this.armed.delete(planetId);
	}

	isArmed(planetId: number): boolean {
		return this.armed.has(planetId);
	}

	get inFlightCommandId(): string | null {
		return this.inFlight?.commandId ?? null;
	}

	/**
	 * Sends at most one auto-queue command: for the first armed, eligible planet not skipped
	 * this cycle. A planet that fails local validation is skipped for the cycle and the next
	 * planet is tried in the same call.
	 */
	process() {
		if (this.inFlight && this.deps.isPending && !this.deps.isPending(this.inFlight.commandId)) {
			// Answered elsewhere (confirmed or rejected); no longer blocks.
			this.inFlight = null;
		}
		if (this.inFlight) {
			console.log('Auto-queue already pending - waiting for response');
			return;
		}
		if (!this.requested) {
			return;
		}

		try {
			const model = this.deps.getModel();
			if (!model) {
				this.requested = false;
				return;
			}
			const cycle = Math.trunc(model.currentCycle);
			for (const [planetId, blockedCycle] of this.blockedUntilCycle) {
				if (blockedCycle < cycle) {
					this.blockedUntilCycle.delete(planetId);
				}
			}
			for (const planetId of this.armed) {
				if (!model.mainPlayerOwnedPlanets[planetId]?.buildLastStarship) {
					this.armed.delete(planetId);
				}
			}

			const candidates = this.getEligible(model).filter(
				(p) => this.armed.has(p.planetId) && !this.blockedUntilCycle.has(p.planetId)
			);
			for (const { planetId, productionItem } of candidates) {
				console.log(
					`Auto-queuing ship on planet ${planetId} (${candidates.length} armed and eligible)`
				);
				const commandId = this.deps.sendAutoQueue(planetId, productionItem);
				if (commandId) {
					this.inFlight = { commandId, planetId };
					return;
				}
				// Eligibility and CommandProcessor disagree: skip this planet until next cycle.
				console.warn(`Auto-queue on planet ${planetId} failed local validation`);
				this.blockedUntilCycle.set(planetId, cycle);
			}
			console.log('No more planets eligible for auto-queue');
			this.requested = false;
		} catch (error) {
			console.error('Error processing auto-queue:', error);
			this.inFlight = null;
			this.requested = false;
		}
	}

	/** The server applied an auto-queued item (PRODUCTION_ITEM_QUEUED with metadata.autoQueued). */
	onConfirmed(commandId: string | undefined, planetId: number | undefined) {
		if (this.inFlight && (commandId === undefined || commandId === this.inFlight.commandId)) {
			this.inFlight = null;
		}
		if (planetId !== undefined) {
			this.armed.delete(planetId);
		}
	}

	/** The server rejected a command. If it is the in-flight auto-queue, skip its planet this cycle. */
	onRejected(commandId: string) {
		if (this.inFlight?.commandId === commandId) {
			this.releaseInFlight();
		}
	}

	/**
	 * A full GAME_STATE_UPDATE replaced the model. Releases the in-flight auto-queue (its answer
	 * may never come) and arms planets that arrived idle (planetsToArmAfterSync).
	 */
	onFullSync(prev: ClientModelData | null | undefined, next: ClientModelData) {
		this.releaseInFlight(next);
		this.arm(planetsToArmAfterSync(prev, next));
	}

	/**
	 * The socket closed. Releases the in-flight auto-queue unless its GAME_COMMAND is still in
	 * the outgoing queue (`isUnsent`), in which case it is sent and answered after reconnecting.
	 */
	onSocketClosed(isUnsent: (commandId: string) => boolean) {
		if (this.inFlight && !isUnsent(this.inFlight.commandId)) {
			this.releaseInFlight();
		}
	}

	/** The command was not ACKed within the backstop timeout. */
	onUnanswered(commandId: string) {
		if (this.inFlight?.commandId === commandId) {
			this.releaseInFlight();
		}
	}

	reset() {
		this.inFlight = null;
		this.requested = false;
		this.blockedUntilCycle.clear();
		this.armed.clear();
	}

	/** Frees the slot and skips its planet for the rest of the current cycle. */
	private releaseInFlight(model: ClientModelData | null = this.deps.getModel()) {
		if (!this.inFlight) return;
		const { planetId } = this.inFlight;
		this.inFlight = null;
		if (model) {
			this.blockedUntilCycle.set(planetId, Math.trunc(model.currentCycle));
		}
	}
}
