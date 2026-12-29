import { writable, derived } from 'svelte/store';
import { browser } from '$app/env';
import { computeLayout } from './layoutRules.ts';

export type { LayoutMode } from './layoutRules.ts';

// The viewport size: the only input to the layout (see docs/plan_mobile_responsive.md,
// "How layout works now"). The store lives as long as the app, so its listeners are never removed.
function createScreenDimensionsStore() {
	const read = () => ({ width: window.innerWidth, height: window.innerHeight });
	const { subscribe, set } = writable(browser ? read() : { width: 0, height: 0 });

	if (browser) {
		// Resizes come in bursts (dragging a window edge): settle for 100ms first
		let resizeTimeout: ReturnType<typeof setTimeout>;
		window.addEventListener('resize', () => {
			clearTimeout(resizeTimeout);
			resizeTimeout = setTimeout(() => set(read()), 100);
		});

		// Some browsers report the new size a little after orientationchange fires
		window.addEventListener('orientationchange', () => {
			setTimeout(() => set(read()), 200);
		});
	}

	return { subscribe };
}

export const screenDimensions = createScreenDimensionsStore();

// Full layout for the current viewport; the rules live in layoutRules.ts
export const layout = derived(screenDimensions, ($d) => computeLayout($d.width, $d.height));

export const layoutMode = derived(layout, ($layout) => $layout.mode);

// Phone-sized viewport (either dimension small), in either layout mode
export const isCompactLayout = derived(layout, ($layout) => $layout.compact);

// Computed layout dimensions for game components
export const layoutDimensions = derived(layout, ($layout) => ({
	canvasWidth: $layout.canvasWidth,
	canvasHeight: $layout.canvasHeight,
	sidebarWidth: $layout.sidebarWidth,
	sidebarHeight: $layout.sidebarHeight,
	hasBottomNav: $layout.hasBottomNav,
	panelPosition: $layout.panelPosition
}));
