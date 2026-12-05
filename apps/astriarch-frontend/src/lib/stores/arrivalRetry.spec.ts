import { describe, it, expect } from 'vitest';
import {
	ArrivalRetrySchedule,
	PENDING_ARRIVAL_RETRY_MAX_MS,
	PENDING_ARRIVAL_RETRY_MS
} from './arrivalRetry';

/** The times (every 200ms tick from `from` to `until`) at which shouldRetry() is true. */
function retriesBetween(schedule: ArrivalRetrySchedule, from: number, until: number): number[] {
	const retries: number[] = [];
	for (let t = from; t <= until; t += 200) {
		if (schedule.shouldRetry(t)) retries.push(t);
	}
	return retries;
}

describe('ArrivalRetrySchedule', () => {
	it('does not retry before PENDING_ARRIVAL_RETRY_MS', () => {
		const schedule = new ArrivalRetrySchedule();
		schedule.start(0);
		expect(schedule.shouldRetry(PENDING_ARRIVAL_RETRY_MS - 1)).toBe(false);
		expect(schedule.shouldRetry(PENDING_ARRIVAL_RETRY_MS)).toBe(true);
	});

	it('doubles the wait after each retry, up to PENDING_ARRIVAL_RETRY_MAX_MS', () => {
		expect(PENDING_ARRIVAL_RETRY_MS).toBe(1000);
		expect(PENDING_ARRIVAL_RETRY_MAX_MS).toBe(8000);
		const schedule = new ArrivalRetrySchedule();
		schedule.start(0);
		expect(retriesBetween(schedule, 0, 40_000)).toEqual([
			1000, 3000, 7000, 15_000, 23_000, 31_000, 39_000
		]);
	});

	it('retries at most 3 times within the 15s arrival timeout', () => {
		const schedule = new ArrivalRetrySchedule();
		schedule.start(0);
		expect(retriesBetween(schedule, 0, 14_999)).toHaveLength(3);
	});

	it('is true only once per due time', () => {
		const schedule = new ArrivalRetrySchedule();
		schedule.start(0);
		expect(schedule.shouldRetry(1000)).toBe(true);
		expect(schedule.shouldRetry(1000)).toBe(false);
		expect(schedule.shouldRetry(1200)).toBe(false);
	});

	it('restarts the schedule on a new arrival', () => {
		const schedule = new ArrivalRetrySchedule();
		schedule.start(0);
		expect(retriesBetween(schedule, 0, 3000)).toEqual([1000, 3000]);
		schedule.start(5000);
		expect(retriesBetween(schedule, 5000, 8000)).toEqual([6000, 8000]);
	});

	it('never retries before start() or after reset()', () => {
		const schedule = new ArrivalRetrySchedule();
		expect(retriesBetween(schedule, 0, 20_000)).toEqual([]);
		schedule.start(0);
		schedule.reset();
		expect(retriesBetween(schedule, 0, 20_000)).toEqual([]);
	});
});
