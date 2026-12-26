import { describe, it, expect } from 'vitest';
import { scrollTopToPlace } from './listScroll';

describe('scrollTopToPlace', () => {
	it('aligns an entry above the visible area to the list top', () => {
		// list top at 100, entry 150px above it, scrolled 400
		expect(scrollTopToPlace(-50, 100, 400)).toBe(250);
	});

	it('aligns an entry below the visible area to the list top', () => {
		expect(scrollTopToPlace(500, 100, 0)).toBe(400);
	});

	it('keeps an entry in place when 120px is prepended at scrollTop 0', () => {
		// entry was 40px down; the prepend pushed it to 160px down
		expect(scrollTopToPlace(100 + 160, 100, 0, 40)).toBe(120);
	});

	it('leaves scrollTop unchanged when the entry has not moved', () => {
		expect(scrollTopToPlace(140, 100, 75, 40)).toBe(75);
	});

	it('clamps at 0', () => {
		expect(scrollTopToPlace(100, 100, 0, 40)).toBe(0);
	});
});
