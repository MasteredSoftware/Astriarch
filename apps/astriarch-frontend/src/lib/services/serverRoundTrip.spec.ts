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
