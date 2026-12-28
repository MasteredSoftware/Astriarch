import { describe, it, expect } from 'vitest';
import { filledSegments, segmentIndexAt, stepValue, valueForSegment } from './allocationBar.ts';

describe('allocationBar', () => {
	it('fills segments to the nearest one', () => {
		expect(filledSegments(0, 20)).toBe(0);
		expect(filledSegments(0.5, 20)).toBe(10);
		expect(filledSegments(0.52, 20)).toBe(10);
		expect(filledSegments(0.53, 20)).toBe(11);
		expect(filledSegments(1.2, 20)).toBe(20);
	});

	it('finds the segment under the pointer, clamped to the row', () => {
		// a 400px row from x=100: each segment is 20px
		expect(segmentIndexAt(100, 100, 400, 20)).toBe(0);
		expect(segmentIndexAt(119, 100, 400, 20)).toBe(0);
		expect(segmentIndexAt(120, 100, 400, 20)).toBe(1);
		expect(segmentIndexAt(499, 100, 400, 20)).toBe(19);
		expect(segmentIndexAt(50, 100, 400, 20)).toBe(0); // dragged past the left edge
		expect(segmentIndexAt(900, 100, 400, 20)).toBe(19); // and the right edge
		expect(segmentIndexAt(10, 0, 0, 20)).toBe(0);
	});

	it('a tap fills the bar up to and including the tapped segment', () => {
		expect(valueForSegment(0, 20)).toBe(0.05);
		expect(valueForSegment(19, 20)).toBe(1);
	});

	it('steps one segment at a time from the shown value', () => {
		expect(stepValue(0.5, 1, 20)).toBeCloseTo(0.55);
		expect(stepValue(0.52, -1, 20)).toBeCloseTo(0.45);
		expect(stepValue(1, 1, 20)).toBe(1);
		expect(stepValue(0, -1, 20)).toBe(0);
	});
});
