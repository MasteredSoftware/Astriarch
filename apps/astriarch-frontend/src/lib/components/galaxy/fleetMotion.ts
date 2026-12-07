import type { GameSpeed, PlayerData } from 'astriarch-engine';
import { Fleet, GameController, MS_PER_TICK } from 'astriarch-engine';

/**
 * Extrapolate at most this far past the last model update, so a late or missed
 * tick never carries a fleet much beyond where the model last put it.
 */
export const MAX_EXTRAPOLATION_MS = MS_PER_TICK * 1.5;

/**
 * Arrival easing (see FleetMotion.setArrivalDelay()): a fleet slows down over at
 * least this much of the end of its flight, and over ARRIVAL_WINDOW_DELAYS times
 * the delay when that is longer, so it slows by at most 1 / (1 + 1/4) = 80%.
 */
export const MIN_ARRIVAL_WINDOW_MS = 1500;
export const ARRIVAL_WINDOW_DELAYS = 4;
/**
 * The last ARRIVAL_TAIL of the slowed-down distance is covered at an exponentially
 * decreasing speed, so a fleet whose resolution comes later than expected keeps
 * creeping in instead of stopping on the planet.
 */
export const ARRIVAL_TAIL = 0.25;

/**
 * A fleet drawn ahead of its model (a server correction moved the model back) is
 * slowed to this share of its speed until the model catches up, so it never moves
 * backwards.
 */
export const CATCH_UP_SLOW_FACTOR = 0.5;
/** A fleet drawn behind its model catches up with this time constant. */
export const CATCH_UP_MS = 400;
/**
 * A forward correction of more than this much flight time (a resync after a long
 * stall) is drawn at once instead of eased. A backward one is always eased (the
 * fleet slows down, see CATCH_UP_SLOW_FACTOR), so a fleet never jumps back.
 */
export const MAX_SMOOTHED_CORRECTION_MS = 2000;
/** Corrections smaller than this (parsecs) are done. */
const CORRECTION_EPSILON = 1e-7;

/** The arrival window's length for an arrival delay of `delayMs`. */
function arrivalWindowMsFor(delayMs: number): number {
	return Math.max(MIN_ARRIVAL_WINDOW_MS, ARRIVAL_WINDOW_DELAYS * delayMs);
}

/**
 * The share of the arrival window's distance still to go after a fraction `p` of
 * the slowed-down approach (p = 1 is the expected resolution). Linear (constant
 * speed) until ARRIVAL_TAIL is left, then an exponential tail with the same speed
 * where they meet, so it never reaches 0 and never jumps or changes speed abruptly.
 */
export function arrivalRemaining(p: number): number {
	if (p <= 0) return 1;
	const tailStart = 1 - ARRIVAL_TAIL;
	if (p <= tailStart) return 1 - p;
	return ARRIVAL_TAIL * Math.exp(-(p - tailStart) / ARRIVAL_TAIL);
}

/**
 * The speed the engine moves the owner's fleets at, in parsecs per wall-clock
 * ms. The engine moves a fleet by `Fleet.getSpeed(owner) * cyclesElapsed`, where
 * cyclesElapsed is wall time divided by the game speed's ms per cycle.
 */
export function fleetParsecsPerMs(owner: PlayerData, gameSpeed: GameSpeed): number {
	const msPerCycle =
		GameController.GAME_SPEED_MS_PER_CYCLE[gameSpeed] || GameController.MS_PER_CYCLE_DEFAULT;
	return Fleet.getSpeed(owner) / msPerCycle;
}

/**
 * A fleet's position between model updates. The model advances every
 * MS_PER_TICK; in between, the fleet is extrapolated from the last model
 * position at the engine's speed, so it lands where the next tick puts it.
 */
export class FleetMotion {
	private anchorParsecs: number | null = null;
	private anchorTime = 0;
	private parsecsPerMs = 0;
	/** When the last record() came, re-anchoring or not. */
	private lastRecordTime = 0;
	/** When the model fleet reaches (or reached) its destination; null if unknown. */
	private arrivalTime: number | null = null;
	/** Delay the arrival is eased over (setArrivalDelay()); 0 = no easing. */
	private arrivalDelayMs = 0;
	/** True once setArrivalDelay() was first called: the first delay is always taken. */
	private arrivalDelaySet = false;
	/** Launch lead while the server hasn't confirmed the launch (setLaunchLead()). */
	private lead: { lagMs: number; start: number } | null = null;
	/** Drawn minus model distance when a change moved the model, eased out over time. */
	private correction: { parsecs: number; at: number } | null = null;
	/** The route's length: the fleet is never drawn further than this from its destination. */
	private routeParsecs: number | null = null;

	/**
	 * Records the model's distance to destination. It re-anchors only when the
	 * distance changed (a tick or a server sync), so a repeat value keeps the
	 * extrapolation running. The speed always comes from the caller.
	 *
	 * `routeParsecs` (the route's length) keeps the fleet drawn on its route. A model
	 * further out than that (the server launched it later than the client did) is
	 * drawn from the start of the route at CATCH_UP_SLOW_FACTOR of its speed until
	 * the model catches up, so the fleet takes off at once and joins the server's
	 * timeline instead of waiting at the planet.
	 *
	 * The launch lead and corrections stop with the model when ticks stop (see
	 * motionClock()); when records resume they continue from where they stopped.
	 */
	record(
		parsecs: number | null,
		parsecsPerMs: number,
		now: number,
		routeParsecs: number | null = null
	): void {
		if (this.anchorParsecs !== null) {
			// Ticks stopped: shift the lead and correction clocks by the stalled time
			const stalledMs = now - (this.lastRecordTime + MAX_EXTRAPOLATION_MS);
			if (stalledMs > 0) {
				if (this.lead) this.lead.start += stalledMs;
				if (this.correction) this.correction.at += stalledMs;
			}
		}
		this.lastRecordTime = now;
		this.routeParsecs = routeParsecs !== null && routeParsecs > 0 ? routeParsecs : null;
		if (parsecs === null) {
			this.parsecsPerMs = parsecsPerMs;
			this.anchorParsecs = null;
			this.arrivalTime = null;
			this.lead = null;
			this.correction = null;
			return;
		}
		const speedChanged = parsecsPerMs !== this.parsecsPerMs;
		if (parsecs === this.anchorParsecs && !speedChanged) return;
		// The drawn position before the change is taken at the old speed (keepingDrawnPosition()),
		// so a game speed change doesn't move the fleet back or forward
		this.keepingDrawnPosition(now, () => {
			// A speed change alone: the model ran at the old speed up to now
			const anchor = parsecs === this.anchorParsecs ? (this.parsecsAt(now) ?? parsecs) : parsecs;
			this.parsecsPerMs = parsecsPerMs;
			this.anchorParsecs = anchor;
			this.anchorTime = now;
			if (anchor > 0) {
				this.arrivalTime = parsecsPerMs > 0 ? now + anchor / parsecsPerMs : null;
			} else if (this.arrivalTime === null || this.arrivalTime > now) {
				// Arrived: keep the predicted time (it arrived between ticks) unless there is none
				this.arrivalTime = now;
			}
		});
	}

	/**
	 * Starts the fleet slower while the server hasn't confirmed its launch. The
	 * server launches it about `lagMs` after the client did (the request's trip
	 * there), and its confirmation moves the model back by that much. With a lead,
	 * the fleet is drawn as if launched up to `lagMs` later: it starts at half speed
	 * and reaches full speed over a few `lagMs`, so it is near the server's position
	 * when the confirmation comes. 0 ends the lead (the launch was confirmed); the
	 * drawn position is kept and any difference eased out.
	 */
	setLaunchLead(lagMs: number, now: number): void {
		if (lagMs > 0 && this.lead) return;
		if (lagMs <= 0 && !this.lead) return;
		this.keepingDrawnPosition(now, () => {
			this.lead = lagMs > 0 ? { lagMs, start: this.motionClock(now) } : null;
		});
	}

	/**
	 * The time the launch lead and corrections are computed at: `now`, but no later
	 * than parsecsAt() extrapolates (MAX_EXTRAPOLATION_MS after the last record), so
	 * they stop with the model when ticks stop (a paused game, a late server) and
	 * never move the fleet back while it holds still.
	 */
	private motionClock(now: number): number {
		if (this.anchorParsecs === null) return now;
		return Math.min(now, this.lastRecordTime + MAX_EXTRAPOLATION_MS);
	}

	/** How far (parsecs) the launch lead draws the fleet behind its model at `now`. */
	private leadAt(now: number): number {
		if (!this.lead) return 0;
		const t = Math.max(0, this.motionClock(now) - this.lead.start);
		// Grows at half the fleet's speed at first, so the fleet starts at half speed
		return this.parsecsPerMs * this.lead.lagMs * (1 - Math.exp(-t / (2 * this.lead.lagMs)));
	}

	/**
	 * What is left at `now` of the last correction (drawn minus model distance).
	 * Behind the model (> 0) it shrinks with time constant CATCH_UP_MS; ahead of
	 * it (< 0) the fleet moves at CATCH_UP_SLOW_FACTOR of its speed until the
	 * model catches up, so it never moves backwards.
	 */
	private correctionAt(now: number): number {
		const c = this.correction;
		if (!c) return 0;
		const t = Math.max(0, this.motionClock(now) - c.at);
		const left =
			c.parsecs > 0
				? c.parsecs * Math.exp(-t / CATCH_UP_MS)
				: Math.min(0, c.parsecs + this.parsecsPerMs * (1 - CATCH_UP_SLOW_FACTOR) * t);
		return Math.abs(left) < CORRECTION_EPSILON ? 0 : left;
	}

	/**
	 * Runs `change` (which moves the model or the lead) and keeps the fleet drawn
	 * where it was: the jump becomes a correction that is eased out (correctionAt()).
	 * A forward jump of more than MAX_SMOOTHED_CORRECTION_MS of flight is drawn at
	 * once. With nothing drawn yet, a model behind the start of the route starts
	 * from the start (see record()).
	 */
	private keepingDrawnPosition(now: number, change: () => void): void {
		const before = this.drawnParsecsAt(now);
		this.correction = null;
		change();
		// Without a correction and not held on the route: a model behind its start
		// becomes a correction from the start
		const after = this.positionAt(now);
		if (after === null || this.parsecsPerMs <= 0) return;
		const target =
			before ?? (this.routeParsecs !== null ? Math.min(after, this.routeParsecs) : after);
		const next = target - after;
		const tooLarge = next > this.parsecsPerMs * MAX_SMOOTHED_CORRECTION_MS;
		this.correction =
			Math.abs(next) < CORRECTION_EPSILON || tooLarge
				? null
				: { parsecs: next, at: this.motionClock(now) };
	}

	/**
	 * Eases the fleet's arrival so it reaches its destination about `delayMs` after
	 * the model does: the time the server needs to resolve an arrival on a planet
	 * the player doesn't own. Over the end of the flight (the arrival window) it is
	 * drawn slower than the model, then creeps in (see arrivalRemaining()) until
	 * the fleet is removed. 0 turns easing off (the client lands the fleet itself).
	 *
	 * The first delay is always taken (nothing is drawn yet, so a short flight that
	 * starts inside its window still eases in). After that a new delay is rejected
	 * once the window has started, or if its own window would already have started
	 * by `now` (a larger estimate, or a destination lost mid-flight), so a new
	 * estimate can't make the fleet jump back.
	 */
	setArrivalDelay(delayMs: number, now: number): void {
		const delay = Math.max(0, delayMs);
		const first = !this.arrivalDelaySet;
		this.arrivalDelaySet = true;
		if (delay === this.arrivalDelayMs) return;
		if (!first) {
			const start = this.arrivalWindowStart();
			if (this.arrivalDelayMs > 0 && start !== null && now >= start) return;
			if (delay > 0 && this.arrivalTime !== null) {
				if (this.arrivalTime - arrivalWindowMsFor(delay) <= now) return;
			}
		}
		this.arrivalDelayMs = delay;
	}

	/** The arrival window's length for the current delay. */
	private arrivalWindowMs(): number {
		return arrivalWindowMsFor(this.arrivalDelayMs);
	}

	/** When the arrival window starts, or null without easing or a known arrival. */
	private arrivalWindowStart(): number | null {
		if (this.arrivalDelayMs <= 0 || this.arrivalTime === null) return null;
		return this.arrivalTime - this.arrivalWindowMs();
	}

	/**
	 * Where to draw the fleet at `now`: parsecsAt(), plus the launch lead
	 * (setLaunchLead()) and what is left of the last correction (a server sync
	 * moving the model is eased out, not drawn as a jump), and eased in the arrival
	 * window (see setArrivalDelay()). Never ahead of the model there, so a paused
	 * game still stops it; while the fleet awaits resolution the model is at 0 and
	 * the eased position keeps it creeping in. Never further out than the start of
	 * the route (see record()).
	 */
	drawnParsecsAt(now: number): number | null {
		const at = this.positionAt(now);
		return at === null || this.routeParsecs === null ? at : Math.min(this.routeParsecs, at);
	}

	/** drawnParsecsAt() before holding the fleet on its route. */
	private positionAt(now: number): number | null {
		const modelAt = this.parsecsAt(now);
		if (modelAt === null) return null;
		const model = Math.max(0, modelAt + this.leadAt(now) + this.correctionAt(now));
		const start = this.arrivalWindowStart();
		if (start === null || now <= start) return model;
		const windowMs = this.arrivalWindowMs();
		const p = (now - start) / (windowMs + this.arrivalDelayMs);
		const eased = arrivalRemaining(p) * windowMs * this.parsecsPerMs;
		return Math.max(model, eased);
	}

	/** True while the fleet awaits resolution and is still easing in. */
	private isEasingIn(now: number): boolean {
		return (
			this.anchorParsecs !== null &&
			this.anchorParsecs <= 0 &&
			this.arrivalWindowStart() !== null &&
			this.parsecsPerMs > 0 &&
			// Ticks still come (a paused game stops it)
			now - this.lastRecordTime < MAX_EXTRAPOLATION_MS
		);
	}

	/** The extrapolated distance to destination at `now`, or null if unknown. */
	parsecsAt(now: number): number | null {
		if (this.anchorParsecs === null) return null;
		const elapsed = Math.min(Math.max(0, now - this.anchorTime), MAX_EXTRAPOLATION_MS);
		return Math.max(0, this.anchorParsecs - this.parsecsPerMs * elapsed);
	}

	/**
	 * True while parsecsAt() still changes with time: the fleet has distance
	 * left, a speed, and the last model update is recent enough to extrapolate
	 * from. False while the game is paused or the server is late, corrections
	 * included (they stop with the model, see motionClock()).
	 */
	isMoving(now: number): boolean {
		return (
			(this.anchorParsecs !== null &&
				this.anchorParsecs > 0 &&
				this.parsecsPerMs > 0 &&
				now - this.anchorTime < MAX_EXTRAPOLATION_MS) ||
			this.isEasingIn(now) ||
			(this.anchorParsecs !== null &&
				now - this.lastRecordTime < MAX_EXTRAPOLATION_MS &&
				this.correctionAt(now) !== 0)
		);
	}

	/**
	 * How far the fleet can still move from `fromParsecs` (where it is drawn)
	 * before the next model tick is due, MS_PER_TICK after the last re-anchor.
	 * Each tick re-anchors the motion (and redraws the fleet), so this is the most
	 * a frame can move it from its drawn position before that happens. It covers
	 * the launch lead, corrections and arrival easing (see drawnParsecsAt()); while
	 * the fleet eases in awaiting resolution, the next tick is due after the last
	 * record. Capped by the distance left; 0 when the position is unknown
	 * or the drawn position already reached the next-tick position.
	 */
	parsecsBeforeNextTick(fromParsecs: number): number {
		if (this.anchorParsecs === null) return 0;
		// While easing in, the model doesn't move: the next tick is due after the last record
		const nextTick = (this.anchorParsecs > 0 ? this.anchorTime : this.lastRecordTime) + MS_PER_TICK;
		const atNextTick = this.drawnParsecsAt(nextTick) ?? 0;
		return Math.max(0, fromParsecs - atNextTick);
	}
}

/** What shouldRunFleetAnimation() needs to know about each drawn fleet. */
export interface VisiblyMovable {
	canMoveVisibly(now: number, minLayerPx: number): boolean;
}

/**
 * True if the fleet animation should run at `now`: some fleet can still move
 * by extrapolation, and far enough (at least `minLayerPx` in layer pixels)
 * before the next model tick that a frame will draw it. When this is false
 * every frame until that tick would compute positions and draw nothing, so the
 * animation stops until the next model update or zoom.
 */
export function shouldRunFleetAnimation(
	fleets: Iterable<VisiblyMovable>,
	now: number,
	minLayerPx: number
): boolean {
	for (const fleet of fleets) {
		if (fleet.canMoveVisibly(now, minLayerPx)) return true;
	}
	return false;
}
