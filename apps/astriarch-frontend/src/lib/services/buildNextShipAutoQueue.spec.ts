import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ClientModelData, PlanetProductionItemData } from 'astriarch-engine';
import {
	BuildNextShipAutoQueue,
	planetsToArmAfterSync,
	type EligibleAutoQueuePlanet
} from './buildNextShipAutoQueue';

const SCOUT = 2;
const DESTROYER = 3;

interface FakePlanet {
	id: number;
	buildLastStarship: boolean;
	buildQueue: unknown[];
	starshipTypeLastBuilt: number | null;
	starshipCustomShipLastBuilt: boolean;
}

function planet(id: number, overrides: Partial<FakePlanet> = {}): FakePlanet {
	return {
		id,
		buildLastStarship: true,
		buildQueue: [],
		starshipTypeLastBuilt: SCOUT,
		starshipCustomShipLastBuilt: false,
		...overrides
	};
}

function model(cycle: number, planets: FakePlanet[]): ClientModelData {
	return {
		currentCycle: cycle,
		mainPlayerOwnedPlanets: Object.fromEntries(planets.map((p) => [p.id, p]))
	} as unknown as ClientModelData;
}

const item = { itemType: 'ship' } as unknown as PlanetProductionItemData;

/**
 * A fake game: `eligible` lists planets the engine would offer; `sendAutoQueue` records sends
 * and returns ids (or null for planets in `failLocally`).
 */
function harness(planetIds: number[] = [1, 2]) {
	const state = {
		model: model(
			10.2,
			planetIds.map((id) => planet(id))
		) as ClientModelData | null,
		eligible: new Set(planetIds),
		failLocally: new Set<number>(),
		pending: new Set<string>(),
		sent: [] as { planetId: number; commandId: string | null }[]
	};
	let n = 0;
	const sendAutoQueue = vi.fn((planetId: number) => {
		const commandId = state.failLocally.has(planetId) ? null : `cmd-${++n}`;
		state.sent.push({ planetId, commandId });
		if (commandId) state.pending.add(commandId);
		return commandId;
	});
	const aq = new BuildNextShipAutoQueue({
		getModel: () => state.model,
		getEligible: (m) =>
			Object.values(m.mainPlayerOwnedPlanets)
				.filter((p) => state.eligible.has(p.id))
				.map((p): EligibleAutoQueuePlanet => ({ planetId: p.id, productionItem: item })),
		sendAutoQueue,
		isPending: (id) => state.pending.has(id)
	});
	const setCycle = (cycle: number) => {
		state.model = { ...state.model!, currentCycle: cycle } as ClientModelData;
	};
	/** Server confirms the last sent command and the planet's queue becomes non-empty. */
	const confirmLast = () => {
		const last = state.sent.at(-1)!;
		state.pending.delete(last.commandId!);
		state.eligible.delete(last.planetId);
		aq.onConfirmed(last.commandId!, last.planetId);
	};
	const sentPlanets = () => state.sent.map((s) => s.planetId);
	return { aq, state, sendAutoQueue, setCycle, confirmLast, sentPlanets };
}

describe('BuildNextShipAutoQueue', () => {
	beforeEach(() => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
	});

	it('queues one armed planet at a time, moving on after each confirmation', () => {
		const h = harness([1, 2]);
		h.aq.request([1, 2]);
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1]);

		h.confirmLast();
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1, 2]);

		h.confirmLast();
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1, 2]);
		expect(h.aq.isArmed(1)).toBe(false);
		expect(h.aq.isArmed(2)).toBe(false);
	});

	it('sends nothing more while a command is in flight', () => {
		const h = harness([1, 2]);
		h.aq.request([1, 2]);
		h.aq.process();
		h.aq.request([1, 2]);
		h.aq.process();
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1]);
	});

	it('ignores planets that are eligible but not armed', () => {
		const h = harness([1, 2]);
		h.aq.request([2]);
		h.aq.process();
		expect(h.sentPlanets()).toEqual([2]);
	});

	it('a server rejection skips only that planet this cycle and retries it next cycle', () => {
		const h = harness([1, 2]);
		h.aq.request([1, 2]);
		h.aq.process();
		const rejected = h.state.sent[0]!.commandId!;
		h.state.pending.delete(rejected);
		h.aq.onRejected(rejected);

		// The resync that follows a rejection triggers another check: planet 2 still goes.
		h.aq.request();
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1, 2]);
		h.confirmLast();

		// Same cycle: planet 1 stays skipped.
		h.aq.request();
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1, 2]);

		h.setCycle(11.0);
		h.aq.request();
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1, 2, 1]);
	});

	it('a local validation failure skips that planet, sends the next one, and retries next cycle', () => {
		const h = harness([1, 2]);
		h.state.failLocally.add(1);
		h.aq.request([1, 2]);
		h.aq.process();
		expect(h.state.sent).toEqual([
			{ planetId: 1, commandId: null },
			{ planetId: 2, commandId: 'cmd-1' }
		]);
		h.confirmLast();

		h.aq.process();
		h.aq.request();
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1, 2]);

		h.setCycle(11.0);
		h.aq.request();
		h.aq.process();
		// Retried once next cycle; still failing, so skipped again without looping.
		expect(h.sentPlanets()).toEqual([1, 2, 1]);
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1, 2, 1]);
	});

	it('a full sync releases an in-flight command, holds its planet until next cycle, and lets others proceed', () => {
		const h = harness([1, 2]);
		h.aq.request([1, 2]);
		h.aq.process();
		expect(h.aq.inFlightCommandId).toBe('cmd-1');

		// The answer never arrives (the id stays pending), then a full sync lands.
		h.aq.onFullSync(h.state.model, h.state.model!);
		expect(h.aq.inFlightCommandId).toBeNull();
		h.aq.request();
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1, 2]);
		h.confirmLast();

		h.aq.request();
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1, 2]);

		h.setCycle(11.0);
		h.aq.request();
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1, 2, 1]);
	});

	it('a socket close releases a command that was already sent', () => {
		const h = harness([1]);
		h.aq.request([1]);
		h.aq.process();
		h.aq.onSocketClosed(() => false);
		expect(h.aq.inFlightCommandId).toBeNull();
		h.setCycle(11.0);
		h.aq.request();
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1, 1]);
	});

	it('a socket close keeps a command still waiting in the outgoing queue', () => {
		const h = harness([1, 2]);
		h.aq.request([1, 2]);
		h.aq.process();
		const isUnsent = vi.fn((id: string) => id === 'cmd-1');
		h.aq.onSocketClosed(isUnsent);
		expect(isUnsent).toHaveBeenCalledWith('cmd-1');
		expect(h.aq.inFlightCommandId).toBe('cmd-1');
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1]);
	});

	it('the not-ACKed backstop releases the in-flight command and ignores others', () => {
		const h = harness([1, 2]);
		h.aq.request([1, 2]);
		h.aq.process();
		h.aq.onUnanswered('some-other-command');
		expect(h.aq.inFlightCommandId).toBe('cmd-1');

		h.aq.onUnanswered('cmd-1');
		expect(h.aq.inFlightCommandId).toBeNull();
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1, 2]);
	});

	it('releases a command whose answer was handled elsewhere', () => {
		const h = harness([1, 2]);
		h.aq.request([1, 2]);
		h.aq.process();
		h.state.pending.delete('cmd-1');
		h.state.eligible.delete(1);
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1, 2]);
	});

	it('a late confirmation of a released command does not release the current one', () => {
		const h = harness([1, 2]);
		h.aq.request([1, 2]);
		h.aq.process();
		h.aq.onUnanswered('cmd-1');
		h.aq.process();
		expect(h.aq.inFlightCommandId).toBe('cmd-2');
		h.aq.onConfirmed('cmd-1', 1);
		expect(h.aq.inFlightCommandId).toBe('cmd-2');
		expect(h.aq.isArmed(1)).toBe(false);
	});

	it('reset() clears all state', () => {
		const h = harness([1, 2]);
		h.state.failLocally.add(1);
		h.aq.request([1, 2]);
		h.aq.process();
		expect(h.aq.inFlightCommandId).toBe('cmd-1');
		h.aq.reset();
		expect(h.aq.inFlightCommandId).toBeNull();
		expect(h.aq.isArmed(1)).toBe(false);
		expect(h.aq.isArmed(2)).toBe(false);
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1, 2]);

		// The per-planet skip is cleared too: planet 1 is tried again in the same cycle.
		h.state.failLocally.clear();
		h.aq.request([1]);
		h.aq.process();
		expect(h.sentPlanets()).toEqual([1, 2, 1]);
	});

	describe('armed planets', () => {
		it('a queue the player emptied stays empty across cycles', () => {
			const h = harness([1]);
			h.aq.request([1]);
			h.aq.process();
			h.confirmLast();

			// The player removes the auto-queued ship: the planet is eligible again but disarmed.
			h.state.eligible.add(1);
			h.aq.disarm(1);
			h.setCycle(11.0);
			h.aq.request();
			h.aq.process();
			h.setCycle(12.0);
			h.aq.request();
			h.aq.process();
			expect(h.sentPlanets()).toEqual([1]);
		});

		it('I3: an armed planet that cannot afford its ship is queued once it can', () => {
			const h = harness([1]);
			h.state.eligible.clear();
			h.aq.request([1]);
			h.aq.process();
			expect(h.sentPlanets()).toEqual([]);

			h.state.eligible.add(1);
			h.setCycle(11.0);
			h.aq.request();
			h.aq.process();
			expect(h.sentPlanets()).toEqual([1]);
		});

		it('I4: after a rejection and an empty-queue resync the planet is retried next cycle', () => {
			const h = harness([1]);
			const withQueued = model(10.4, [planet(1, { buildQueue: [{}] })]);
			const synced = model(10.5, [planet(1)]);
			h.aq.request([1]);
			h.aq.process();
			h.state.pending.delete('cmd-1');
			h.aq.onRejected('cmd-1');

			// The server's model has no Battleship; the optimistic client model had one.
			h.state.model = synced;
			h.aq.onFullSync(withQueued, synced);
			h.aq.request();
			h.aq.process();
			expect(h.sentPlanets()).toEqual([1]);
			expect(h.aq.isArmed(1)).toBe(true);

			h.setCycle(11.0);
			h.aq.request();
			h.aq.process();
			expect(h.sentPlanets()).toEqual([1, 1]);
		});

		it('I7: turning the option on arms the planet; turning it off disarms it', () => {
			const h = harness([1]);
			h.aq.request([1]);
			expect(h.aq.isArmed(1)).toBe(true);
			h.aq.disarm(1);
			h.aq.process();
			expect(h.sentPlanets()).toEqual([]);
			h.aq.request([1]);
			h.aq.process();
			expect(h.sentPlanets()).toEqual([1]);
		});

		it('prunes armed planets that are no longer owned or have the option off', () => {
			const h = harness([1, 2]);
			h.aq.request([1, 2, 3]);
			h.state.model = model(10.2, [planet(1, { buildLastStarship: false }), planet(2)]);
			h.state.eligible.clear();
			h.aq.process();
			expect(h.aq.isArmed(1)).toBe(false);
			expect(h.aq.isArmed(2)).toBe(true);
			expect(h.aq.isArmed(3)).toBe(false);
		});
	});
});

describe('planetsToArmAfterSync', () => {
	it('arms every idle Build Next Ship planet when there is no previous model', () => {
		expect(planetsToArmAfterSync(null, model(1, [planet(1), planet(2)]))).toEqual([1, 2]);
	});

	it('arms a planet whose queue was non-empty before the sync', () => {
		const prev = model(1, [planet(1, { buildQueue: [{}] })]);
		expect(planetsToArmAfterSync(prev, model(2, [planet(1)]))).toEqual([1]);
	});

	it('does not arm a planet that was already idle with the same last-built ship', () => {
		const prev = model(1, [planet(1)]);
		expect(planetsToArmAfterSync(prev, model(2, [planet(1)]))).toEqual([]);
	});

	it('arms a planet whose last-built ship changed (I6)', () => {
		const prev = model(1, [planet(1, { starshipTypeLastBuilt: null })]);
		expect(planetsToArmAfterSync(prev, model(2, [planet(1)]))).toEqual([1]);
		const prevOther = model(1, [planet(1, { starshipTypeLastBuilt: DESTROYER })]);
		expect(planetsToArmAfterSync(prevOther, model(2, [planet(1)]))).toEqual([1]);
		const prevCustom = model(1, [planet(1, { starshipCustomShipLastBuilt: true })]);
		expect(planetsToArmAfterSync(prevCustom, model(2, [planet(1)]))).toEqual([1]);
	});

	it('arms a planet that was not owned or had the option off before the sync', () => {
		const prev = model(1, [planet(2, { buildLastStarship: false })]);
		expect(planetsToArmAfterSync(prev, model(2, [planet(1), planet(2)]))).toEqual([1, 2]);
	});

	it('does not arm a planet with the option off, a non-empty queue, or no last-built ship', () => {
		const next = model(2, [
			planet(1, { buildLastStarship: false }),
			planet(2, { buildQueue: [{}] }),
			planet(3, { starshipTypeLastBuilt: null })
		]);
		expect(planetsToArmAfterSync(null, next)).toEqual([]);
	});
});
