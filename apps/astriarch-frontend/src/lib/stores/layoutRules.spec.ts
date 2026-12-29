import { describe, it, expect } from 'vitest';
import { canvasStageSize, computeLayout, layoutModeFor, sidebarWidthFor } from './layoutRules.ts';

// Viewports match the Playwright audit projects (playwright.config.ts)
describe('layoutRules', () => {
	it.each([
		['desktop 1920', 1920, 1080, 'landscape', false, 600],
		['desktop 1280', 1280, 720, 'landscape', false, 600],
		['iPad Pro 11 landscape', 1194, 834, 'landscape', false, 480],
		['iPad Mini landscape', 1024, 768, 'landscape', false, 480],
		['iPhone 15 landscape', 852, 393, 'landscape', true, 320],
		['iPhone SE landscape', 667, 375, 'landscape', true, 320]
	])('%s gets the landscape sidebar', (_name, w, h, mode, compact, sidebar) => {
		const layout = computeLayout(w, h);
		expect(layout.mode).toBe(mode);
		expect(layout.compact).toBe(compact);
		expect(layout.sidebarWidth).toBe(sidebar);
		expect(layout.panelPosition).toBe('right');
		expect(layout.canvasWidth).toBe(w - sidebar - 32);
	});

	it.each([
		['iPad Mini portrait', 768, 1024, true],
		['iPhone 15 portrait', 393, 852, true],
		['Pixel 7 portrait', 412, 915, true],
		['iPhone SE portrait', 375, 667, true],
		['square desktop window', 1100, 1000, false]
	])('%s gets the bottom panel', (_name, w, h, compact) => {
		const layout = computeLayout(w, h);
		expect(layout.mode).toBe('portrait');
		expect(layout.compact).toBe(compact);
		expect(layout.panelPosition).toBe('bottom');
		expect(layout.hasBottomNav).toBe(true);
		expect(layout.sidebarWidth).toBe(0);
	});

	it('needs both the width and the aspect ratio for landscape', () => {
		expect(layoutModeFor(639, 300)).toBe('portrait');
		expect(layoutModeFor(640, 300)).toBe('landscape');
		expect(layoutModeFor(1200, 1001)).toBe('portrait'); // aspect < 1.2
		expect(layoutModeFor(0, 0)).toBe('portrait');
	});

	it.each([
		[1920, 1080, true, 80],
		[1280, 720, true, 80],
		[1279, 720, false, 48],
		[1194, 834, false, 48],
		[1600, 499, false, 48],
		[393, 852, false, 48]
	])('%ix%i: full header %s, %ipx', (w, h, full, headerHeight) => {
		const layout = computeLayout(w, h);
		expect(layout.fullHeader).toBe(full);
		expect(layout.headerHeight).toBe(headerHeight);
		expect(layout.canvasHeight).toBe(
			layout.mode === 'landscape' ? h - headerHeight - 32 : (h - headerHeight - 48) * 0.5
		);
	});

	it('steps the sidebar width at 1024 and 1280', () => {
		expect(sidebarWidthFor(1023)).toBe(320);
		expect(sidebarWidthFor(1024)).toBe(480);
		expect(sidebarWidthFor(1279)).toBe(480);
		expect(sidebarWidthFor(1280)).toBe(600);
	});
});

describe('canvasStageSize', () => {
	const estimate = { width: 648, height: 608 };

	it('fills the measured container in landscape', () => {
		expect(canvasStageSize({ width: 680, height: 638 }, 'landscape', estimate)).toEqual({
			width: 680,
			height: 638
		});
	});

	it('stops above the bottom-half view panel in portrait', () => {
		// 393px phone: the canvas area is 361 wide; the panel's top is at half height less 16px
		expect(canvasStageSize({ width: 361, height: 600 }, 'portrait', estimate)).toEqual({
			width: 361,
			height: 284
		});
	});

	it('uses the estimate until the container is measured', () => {
		expect(canvasStageSize({ width: 0, height: 0 }, 'landscape', estimate)).toBe(estimate);
	});
});
