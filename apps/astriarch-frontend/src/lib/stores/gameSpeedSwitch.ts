import {
	advanceClientGameModelTime,
	type ClientModelData,
	type FleetData,
	type GameSpeed,
	type Grid
} from 'astriarch-engine';

type ClientNotification = ReturnType<typeof advanceClientGameModelTime>['notifications'][number];

/** A speed change from the server: the game runs at `newSpeed` from server time `switchedAt`. */
export interface SpeedSwitch {
	newSpeed: GameSpeed;
	switchedAt: number;
}

export interface AdvanceResult {
	clientGameModel: ClientModelData;
	fleetsArrivingOnUnownedPlanets: FleetData[];
	notifications: ClientNotification[];
}

type Advance = (cgm: ClientModelData, grid: Grid, now: number) => AdvanceResult;

/**
 * Speed changes waiting for the client's game clock to reach their switch point. The server
 * advances the game to the moment it switches speed at the old speed, so the client does the
 * same: it advances at the old speed up to `switchedAt`, then at the new speed. Applying the
 * new speed whenever the message arrives instead would count the time since the client's last
 * tick (or, before, the server's last snapshot) at the wrong speed, and the client's fleets
 * would then land ahead of or behind the server's.
 *
 * If the client's model is already past the switch point when the change arrives (it ticked
 * at the old speed while the message was on its way), the new speed applies from its current
 * time: the error is that overlap (the server's processing time plus half a round trip, and
 * at most one tick) at the difference between the two speeds.
 */
export class GameSpeedSwitches {
	private pending: SpeedSwitch[] = [];

	/** Queues a speed change from the server (in switch-time order). */
	add(change: SpeedSwitch): void {
		this.pending.push(change);
		this.pending.sort((a, b) => a.switchedAt - b.switchedAt);
	}

	/** Drops every queued change (a new game, or the model was replaced by one with its speed). */
	clear(): void {
		this.pending = [];
	}

	get size(): number {
		return this.pending.length;
	}

	/**
	 * Advances `cgm` to `now`, switching speed at each queued change it passes. Changes after
	 * `now` stay queued. Returns the combined result of the advances.
	 */
	advance(
		cgm: ClientModelData,
		grid: Grid,
		now: number,
		advance: Advance = advanceClientGameModelTime
	): AdvanceResult {
		const fleetsArrivingOnUnownedPlanets: FleetData[] = [];
		const notifications: ClientNotification[] = [];
		let model = cgm;

		for (
			let change = this.pending[0];
			change && change.switchedAt <= now;
			change = this.pending[0]
		) {
			this.pending.shift();
			if (model.lastSnapshotTime < change.switchedAt) {
				// Up to the switch point at the old speed
				const before = advance(model, grid, change.switchedAt);
				model = before.clientGameModel;
				fleetsArrivingOnUnownedPlanets.push(...before.fleetsArrivingOnUnownedPlanets);
				notifications.push(...before.notifications);
			}
			model.gameOptions = { ...model.gameOptions, gameSpeed: change.newSpeed };
		}

		const after = advance(model, grid, now);
		for (const fleet of after.fleetsArrivingOnUnownedPlanets) {
			if (!fleetsArrivingOnUnownedPlanets.some((f) => f.id === fleet.id)) {
				fleetsArrivingOnUnownedPlanets.push(fleet);
			}
		}
		notifications.push(...after.notifications);

		return {
			clientGameModel: after.clientGameModel,
			fleetsArrivingOnUnownedPlanets,
			notifications
		};
	}
}
