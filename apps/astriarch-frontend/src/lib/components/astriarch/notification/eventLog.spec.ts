import { describe, it, expect } from 'vitest';
import type { ActivityLogEntry } from '#lib/stores/activityStore.ts';
import type { GameNotification } from '#lib/stores/multiplayerGameStore.ts';
import { ClientEventType } from 'astriarch-engine';
import type { PlanetaryConflictData } from 'astriarch-engine';
import {
	countAddedSince,
	entryClickAction,
	formatClockTime,
	isClickableEntry,
	isUrgentEntry,
	recentEntries,
	selectToasts,
	splitOnPlanetName
} from './eventLog';

function entry(id: string, type: ActivityLogEntry['type'] = 'info'): ActivityLogEntry {
	return { id, type, message: `message ${id}`, timestamp: 0 };
}

// The activity store keeps its log newest first.
const newestFirst = ['e5', 'e4', 'e3', 'e2', 'e1'].map((id) => entry(id));

describe('recentEntries', () => {
	it('returns the newest entries, oldest first', () => {
		expect(recentEntries(newestFirst, 3).map((e) => e.id)).toEqual(['e3', 'e4', 'e5']);
	});

	it('returns every entry when there are fewer than the maximum', () => {
		expect(recentEntries(newestFirst, 50).map((e) => e.id)).toEqual(['e1', 'e2', 'e3', 'e4', 'e5']);
	});

	it('does not reorder the store log', () => {
		recentEntries(newestFirst, 3);
		expect(newestFirst[0]!.id).toBe('e5');
	});
});

describe('countAddedSince', () => {
	const oldestFirst = recentEntries(newestFirst, 50);

	it('counts the entries after the previous newest one', () => {
		expect(countAddedSince(oldestFirst, 'e3')).toBe(2);
		expect(countAddedSince(oldestFirst, 'e5')).toBe(0);
	});

	it('counts everything when the previous newest entry is gone or unknown', () => {
		expect(countAddedSince(oldestFirst, 'gone')).toBe(5);
		expect(countAddedSince(oldestFirst, undefined)).toBe(5);
	});
});

describe('splitOnPlanetName', () => {
	it('splits round the first mention of the planet', () => {
		expect(splitOnPlanetName('Scout built at Vega (Next: Vega II)', 'Vega')).toEqual({
			before: 'Scout built at ',
			planet: 'Vega',
			after: ' (Next: Vega II)'
		});
	});

	it('returns null without a planet name or a mention', () => {
		expect(splitOnPlanetName('Research Completed', undefined)).toBeNull();
		expect(splitOnPlanetName('Research Completed', 'Vega')).toBeNull();
	});
});

describe('isUrgentEntry', () => {
	it('flags battles and errors only', () => {
		expect(isUrgentEntry(entry('a', 'battle'))).toBe(true);
		expect(isUrgentEntry(entry('b', 'error'))).toBe(true);
		expect(isUrgentEntry(entry('c', 'construction'))).toBe(false);
		expect(isUrgentEntry(entry('d', 'chat'))).toBe(false);
	});
});

describe('formatClockTime', () => {
	it('gives 24-hour HH:MM', () => {
		expect(formatClockTime(new Date(2026, 0, 1, 9, 5).getTime())).toBe('09:05');
		expect(formatClockTime(new Date(2026, 0, 1, 21, 40).getTime())).toBe('21:40');
	});
});

describe('selectToasts', () => {
	function note(
		id: string,
		type: GameNotification['type'],
		toastInGame?: boolean
	): GameNotification {
		return { id, type, message: id, timestamp: 0, ...(toastInGame ? { toastInGame } : {}) };
	}

	const mixed = [
		note('battle', 'battle'),
		note('destroyed', 'warning'),
		note('trade-failed', 'warning', true),
		note('info', 'info'),
		note('rejected', 'error')
	];

	it('in a game, toasts only errors and action feedback flagged toastInGame', () => {
		expect(selectToasts(mixed, true).map((n) => n.id)).toEqual(['trade-failed', 'rejected']);
	});

	it('outside a game, toasts every notification', () => {
		expect(selectToasts(mixed, false, 10).map((n) => n.id)).toEqual(mixed.map((n) => n.id));
	});

	it('keeps only the newest toasts', () => {
		const errors = ['e1', 'e2', 'e3', 'e4'].map((id) => note(id, 'error'));
		expect(selectToasts(errors, true).map((n) => n.id)).toEqual(['e2', 'e3', 'e4']);
	});
});

describe('entryClickAction', () => {
	const conflictData = {} as PlanetaryConflictData;
	const battleEvent = { type: ClientEventType.PLANET_CAPTURED } as ActivityLogEntry['clientEvent'];
	const otherEvent = {
		type: ClientEventType.PRODUCTION_ITEM_QUEUED
	} as ActivityLogEntry['clientEvent'];

	it.each<[string, ActivityLogEntry, ReturnType<typeof entryClickAction>, boolean]>([
		[
			'battle with planet and conflict data',
			{ ...entry('b1', 'battle'), planetId: 7, conflictData, clientEvent: battleEvent },
			{ selectPlanetId: 7, focusActivityId: 'b1', view: 'activity' },
			true
		],
		[
			'battle with conflict data, no planet',
			{ ...entry('b2', 'battle'), conflictData, clientEvent: battleEvent },
			{ focusActivityId: 'b2', view: 'activity' },
			true
		],
		[
			'battle-type entry with no conflict data, with planet',
			{ ...entry('b3', 'battle'), planetId: 3, clientEvent: battleEvent },
			{ selectPlanetId: 3 },
			true
		],
		[
			'battle with conflict data but a non-battle event type',
			{ ...entry('b4', 'battle'), conflictData, clientEvent: otherEvent },
			{},
			false
		],
		['chat, no planet', entry('c1', 'chat'), { view: 'activity' }, true],
		['chat with planet', { ...entry('c2', 'chat'), planetId: 2 }, { selectPlanetId: 2 }, true],
		[
			'construction with planet',
			{ ...entry('k1', 'construction'), planetId: 0 },
			{ selectPlanetId: 0 },
			true
		],
		['info, no planet', entry('i1'), {}, false]
	])('%s', (_name, e, action, clickable) => {
		expect(entryClickAction(e)).toEqual(action);
		expect(isClickableEntry(e)).toBe(clickable);
	});
});
