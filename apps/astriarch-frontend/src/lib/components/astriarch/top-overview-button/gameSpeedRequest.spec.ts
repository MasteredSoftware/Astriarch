import { describe, it, expect } from 'vitest';
import { speedToSend } from './gameSpeedRequest.ts';

/**
 * Plays slider releases and server answers, mirroring the store's rule: a release sets the
 * requested speed, an answer clears it when it matches and moves the scheduled speed (the
 * game's applied speed is not involved: it only changes at a tick). Returns the speeds sent.
 */
function createSlider(initialScheduled: number) {
	let scheduled = initialScheduled;
	let requested: number | null = null;
	const sent: number[] = [];

	return {
		sent,
		get requested() {
			return requested;
		},
		get thumb() {
			return requested ?? scheduled;
		},
		release(speed: number) {
			const toSend = speedToSend(speed, requested, scheduled);
			if (toSend !== null) {
				requested = toSend;
				sent.push(toSend);
			}
		},
		answer(speed: number) {
			if (requested === speed) requested = null;
			scheduled = speed;
		},
		close() {
			requested = null;
		}
	};
}

describe('game speed slider requests', () => {
	it('keyboard 3 -> 2 -> 3 sends 2, then 3', () => {
		const slider = createSlider(3);
		slider.release(2);
		slider.release(3);
		expect(slider.sent).toEqual([2, 3]);
	});

	it('drag 3 -> 1, release, drag back to 3 before the answer sends 1, then 3', () => {
		const slider = createSlider(3);
		slider.release(1);
		slider.release(3);
		expect(slider.sent).toEqual([1, 3]);
	});

	it('keeps requested while 1 is answered, and clears it once 3 is answered', () => {
		const slider = createSlider(3);
		slider.release(1);
		slider.release(3);
		slider.answer(1);
		expect(slider.requested).toBe(3);
		slider.answer(3);
		expect(slider.requested).toBeNull();
	});

	it('clears requested when the answer matches it', () => {
		const slider = createSlider(3);
		slider.release(2);
		slider.answer(2);
		expect(slider.requested).toBeNull();
		expect(slider.thumb).toBe(2);
	});

	it('answers to 2 and 3 with no tick between clear requested, then another player sets 5', () => {
		const slider = createSlider(3);
		slider.release(2);
		slider.release(3);
		slider.answer(2);
		slider.answer(3);
		expect(slider.requested).toBeNull();
		slider.answer(5);
		expect(slider.requested).toBeNull();
		expect(slider.thumb).toBe(5);
		slider.release(3);
		expect(slider.sent).toEqual([2, 3, 3]);
	});

	it('our answer 3, then another player setting 5, leaves the thumb at 5', () => {
		const slider = createSlider(1);
		slider.release(3);
		slider.answer(3);
		slider.answer(5);
		expect(slider.thumb).toBe(5);
	});

	it('closing the panel clears requested', () => {
		const slider = createSlider(3);
		slider.release(1);
		slider.close();
		expect(slider.requested).toBeNull();
	});

	it('releasing at the requested speed sends nothing', () => {
		const slider = createSlider(3);
		slider.release(1);
		slider.release(1);
		expect(slider.sent).toEqual([1]);
	});

	it('releasing at the scheduled speed with nothing requested sends nothing', () => {
		const slider = createSlider(3);
		slider.release(3);
		expect(slider.sent).toEqual([]);
	});
});
