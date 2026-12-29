import { describe, it, expect } from 'vitest';
import {
	filledSegments,
	segmentIndexAt,
	stepAmount,
	stepValue,
	valueForSegment
} from './allocationBar.ts';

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

	it("maps pointers over the segments' own extent at desktop width", () => {
		// 20 segments of 16px with 4px gaps: 396px from x=0
		expect(segmentIndexAt(0, 0, 396, 20)).toBe(0);
		expect(segmentIndexAt(200, 0, 396, 20)).toBe(10);
		expect(segmentIndexAt(388, 0, 396, 20)).toBe(19);
		expect(segmentIndexAt(450, 0, 396, 20)).toBe(19);
	});

	it('steps a whole-unit amount by max(1, round(max / 20))', () => {
		expect([0, 1, 2, 3].map((a) => stepAmount(a, 3, 1))).toEqual([1, 2, 3, 3]);
		expect(stepAmount(1, 3, -1)).toBe(0);
		expect(stepAmount(0, 3, -1)).toBe(0);
		expect(stepAmount(0, 40, 1)).toBe(2);
		expect(stepAmount(10, 40, -1)).toBe(8);
		expect(stepAmount(2, 2.5, 1)).toBe(2.5);
	});
});
