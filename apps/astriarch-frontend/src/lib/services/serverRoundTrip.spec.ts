import { describe, it, expect, vi } from 'vitest';
import { MS_PER_TICK } from 'astriarch-engine';
import {
	DEFAULT_ROUND_TRIP_MS,
	MAX_ROUND_TRIP_SAMPLE_MS,
	ROUND_TRIP_SMOOTHING,
	RoundTripEstimate
} from './serverRoundTrip';

/** A fresh copy of the module, so its estimates and pending launches start empty. */
async function freshModule() {
	vi.resetModules();
	return await import('./serverRoundTrip');
}

describe('RoundTripEstimate', () => {
	it('starts at its initial value with no samples', () => {
		expect(new RoundTripEstimate().ms).toBe(DEFAULT_ROUND_TRIP_MS);
		const estimate = new RoundTripEstimate(120);
		expect(estimate.ms).toBe(120);
		expect(estimate.samples).toBe(0);
	});

	it('moves toward each sample by ROUND_TRIP_SMOOTHING', () => {
		const estimate = new RoundTripEstimate(100);
		estimate.record(500);
		expect(estimate.ms).toBeCloseTo(100 + 400 * ROUND_TRIP_SMOOTHING);
		expect(estimate.samples).toBe(1);
	});

	it('clamps a sample at MAX_ROUND_TRIP_SAMPLE_MS', () => {
		const estimate = new RoundTripEstimate(100);
		estimate.record(60_000);
		expect(estimate.ms).toBeCloseTo(100 + (MAX_ROUND_TRIP_SAMPLE_MS - 100) * ROUND_TRIP_SMOOTHING);
	});

	it('ignores negative and non-finite samples', () => {
		const estimate = new RoundTripEstimate(100);
		estimate.record(-5);
		estimate.record(NaN);
		estimate.record(Infinity);
		expect(estimate.ms).toBe(100);
		expect(estimate.samples).toBe(0);
	});
});

describe('expectedArrivalResolutionMs', () => {
	it('uses the command round trip until an arrival resolution was measured', async () => {
		const m = await freshModule();
		expect(m.expectedArrivalResolutionMs()).toBe(m.serverRoundTrip.ms + MS_PER_TICK / 2);
		m.serverRoundTrip.record(1000);
		expect(m.expectedArrivalResolutionMs()).toBe(m.serverRoundTrip.ms + MS_PER_TICK / 2);
	});

	it('uses the arrival estimate once an arrival resolution was measured', async () => {
		const m = await freshModule();
		m.recordArrivalResolution(150);
		expect(m.arrivalResolution.samples).toBe(1);
		expect(m.expectedArrivalResolutionMs()).toBe(m.arrivalResolution.ms + MS_PER_TICK / 2);
		// A command sample no longer changes it
		const before = m.expectedArrivalResolutionMs();
		m.serverRoundTrip.record(2500);
		expect(m.expectedArrivalResolutionMs()).toBe(before);
	});

	it('keeps arrival and command samples apart', async () => {
		const m = await freshModule();
		const command = m.serverRoundTrip.ms;
		m.recordArrivalResolution(2800);
		expect(m.serverRoundTrip.ms).toBe(command);
		const arrival = m.arrivalResolution.ms;
		m.serverRoundTrip.record(50);
		expect(m.arrivalResolution.ms).toBe(arrival);
	});
});

describe('pending launches and the launch lag', () => {
	const MS_PER_CYCLE = 10_000;

	it('starts the launch lag at 0: the server launches at the client cycle within its tolerance', async () => {
		const m = await freshModule();
		expect(m.DEFAULT_LAUNCH_LAG_MS).toBe(0);
		expect(m.launchLag.ms).toBe(0);
		expect(m.launchLag.samples).toBe(0);
	});

	it('tracks a pending launch until it is confirmed', async () => {
		const m = await freshModule();
		expect(m.isLaunchPending(1)).toBe(false);
		m.markLaunchPending(1, 10);
		expect(m.isLaunchPending(1)).toBe(true);
		m.confirmLaunch(1, 10, MS_PER_CYCLE);
		expect(m.isLaunchPending(1)).toBe(false);
	});

	it('records (launchCycle - clientCycle) in ms as the launch lag', async () => {
		const m = await freshModule();
		const before = m.launchLag.ms;
		m.markLaunchPending(1, 10);
		m.confirmLaunch(1, 10.02, MS_PER_CYCLE);
		expect(m.launchLag.samples).toBe(1);
		expect(m.launchLag.ms).toBeCloseTo(before + (200 - before) * ROUND_TRIP_SMOOTHING);
	});

	it('records nothing without a launchCycle or for a fleet that was not pending', async () => {
		const m = await freshModule();
		m.markLaunchPending(1, 10);
		m.confirmLaunch(1, undefined, MS_PER_CYCLE);
		expect(m.isLaunchPending(1)).toBe(false);
		m.confirmLaunch(2, 10.02, MS_PER_CYCLE);
		expect(m.launchLag.samples).toBe(0);
	});

	it('records a negative lag (the client was ahead) as 0', async () => {
		const m = await freshModule();
		m.launchLag.record(400);
		const before = m.launchLag.ms;
		m.markLaunchPending(1, 10.05);
		m.confirmLaunch(1, 10, MS_PER_CYCLE);
		expect(m.launchLag.samples).toBe(2);
		expect(m.launchLag.ms).toBeCloseTo(before * (1 - ROUND_TRIP_SMOOTHING));
	});

	it('drops a non-finite lag or one above MAX_ROUND_TRIP_SAMPLE_MS, but still ends the launch', async () => {
		const m = await freshModule();
		const before = m.launchLag.ms;
		m.markLaunchPending(1, 10);
		m.confirmLaunch(1, 10 + (MAX_ROUND_TRIP_SAMPLE_MS + 1) / MS_PER_CYCLE, MS_PER_CYCLE);
		expect(m.isLaunchPending(1)).toBe(false);
		m.markLaunchPending(2, 10);
		m.confirmLaunch(2, NaN, MS_PER_CYCLE);
		expect(m.isLaunchPending(2)).toBe(false);
		m.markLaunchPending(3, 10);
		m.confirmLaunch(3, Infinity, MS_PER_CYCLE);
		expect(m.isLaunchPending(3)).toBe(false);
		expect(m.launchLag.samples).toBe(0);
		expect(m.launchLag.ms).toBe(before);
	});

	it('cancels one pending launch without a sample', async () => {
		const m = await freshModule();
		m.markLaunchPending(1, 10);
		m.markLaunchPending(2, 10);
		m.cancelLaunch(1);
		expect(m.isLaunchPending(1)).toBe(false);
		expect(m.isLaunchPending(2)).toBe(true);
		expect(m.launchLag.samples).toBe(0);
	});

	it('clears every pending launch', async () => {
		const m = await freshModule();
		m.markLaunchPending(1, 10);
		m.markLaunchPending(2, 10);
		m.clearPendingLaunches();
		expect(m.isLaunchPending(1)).toBe(false);
		expect(m.isLaunchPending(2)).toBe(false);
	});
});
