import { describe, it, expect } from 'vitest';
import { scrollTopToPlace, entryIntersectsView } from './listScroll';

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

describe('entryIntersectsView', () => {
	it.each([
		['focused tall report', 0, 600, 268, true],
		['partly scrolled past', -100, 400, 268, true],
		['fully above', -400, 400, 268, false],
		['starts at the fold', 268, 100, 268, false],
		['below the fold', 300, 100, 268, false],
		['partly visible at bottom', 200, 100, 268, true]
	])('%s', (_name, offset, height, viewHeight, expected) => {
		expect(entryIntersectsView(offset, height, viewHeight)).toBe(expected);
	});
});
