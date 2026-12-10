import { describe, it, expect } from 'vitest';
import { nextPendingSpeed, speedToSend } from './gameSpeedRequest.ts';

/** Plays slider releases and server confirmations, returning the speeds sent. */
function createSlider(initialConfirmed: number) {
	let confirmed = initialConfirmed;
	let pending: number | null = null;
	let open = true;
	const sent: number[] = [];

	function check(previousConfirmed: number) {
		pending = nextPendingSpeed({ pending, previousConfirmed, confirmed, panelOpen: open });
	}

	return {
		sent,
		get pending() {
			return pending;
		},
		release(speed: number) {
			const toSend = speedToSend(speed, pending, confirmed);
			if (toSend !== null) {
				pending = toSend;
				sent.push(toSend);
			}
		},
		confirm(speed: number) {
			const previous = confirmed;
			confirmed = speed;
			check(previous);
		},
		close() {
			open = false;
			check(confirmed);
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

	it('drag 3 -> 1, release, drag back to 3 before confirmation sends 1, then 3', () => {
		const slider = createSlider(3);
		slider.release(1);
		slider.release(3);
		expect(slider.sent).toEqual([1, 3]);
	});

	it('keeps pending while 1 is confirmed, and clears it once 3 is confirmed', () => {
		const slider = createSlider(3);
		slider.release(1);
		slider.release(3);
		slider.confirm(1);
		expect(slider.pending).toBe(3);
		slider.confirm(3);
		expect(slider.pending).toBeNull();
	});

	it('clears pending when the confirmed speed becomes the requested one', () => {
		const slider = createSlider(3);
		slider.release(2);
		slider.confirm(2);
		expect(slider.pending).toBeNull();
	});

	it('closing the panel clears pending', () => {
		const slider = createSlider(3);
		slider.release(1);
		slider.close();
		expect(slider.pending).toBeNull();
	});

	it('releasing at the pending speed sends nothing', () => {
		const slider = createSlider(3);
		slider.release(1);
		slider.release(1);
		expect(slider.sent).toEqual([1]);
	});

	it('releasing at the confirmed speed with nothing pending sends nothing', () => {
		const slider = createSlider(3);
		slider.release(3);
		expect(slider.sent).toEqual([]);
	});
});
