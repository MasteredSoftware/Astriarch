import { writable, derived } from 'svelte/store';
import { browser } from '$app/env';
import { computeLayout } from './layoutRules.ts';

export type { LayoutMode } from './layoutRules.ts';

// The viewport size: the only input to the layout (see docs/plan_mobile_responsive.md,
// "How layout works now"). The store lives as long as the app, so its listeners are never removed.
//
// It is the layout viewport (the box CSS lays the page out in), not the visual viewport:
// window.innerWidth/Height follow the visual viewport, which shrinks while the page is
// pinch-zoomed (iOS Safari), so zooming in re-laid the whole game out for a smaller screen.
// documentElement.clientWidth/Height stay put while zoomed, so page zoom only magnifies.
function createScreenDimensionsStore() {
	const read = () => ({
		width: document.documentElement.clientWidth,
		height: document.documentElement.clientHeight
	});
	let current = browser ? read() : { width: 0, height: 0 };
	const { subscribe, set } = writable(current);
	// A resize that leaves the size as it was (a zoom, for one) changes nothing downstream. The
	// check is ours: a store counts every object it is given as a change, even the same one.
	const refresh = () => {
		const next = read();
		if (next.width === current.width && next.height === current.height) return;
		current = next;
		set(next);
	};

	if (browser) {
		// Resizes come in bursts (dragging a window edge): settle for 100ms first
		let resizeTimeout: ReturnType<typeof setTimeout>;
		window.addEventListener('resize', () => {
			clearTimeout(resizeTimeout);
			resizeTimeout = setTimeout(refresh, 100);
		});

		// Some browsers report the new size a little after orientationchange fires
		window.addEventListener('orientationchange', () => {
			setTimeout(refresh, 200);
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
