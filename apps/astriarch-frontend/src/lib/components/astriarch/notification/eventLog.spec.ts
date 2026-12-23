import { describe, it, expect } from 'vitest';
import type { ActivityLogEntry } from '#lib/stores/activityStore.ts';
import {
	countAddedSince,
	formatClockTime,
	isUrgentEntry,
	recentEntries,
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
