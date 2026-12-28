import { writable, derived } from 'svelte/store';
import { browser } from '$app/env';
import { computeLayout } from './layoutRules.ts';

export type { LayoutMode } from './layoutRules.ts';

// Store for screen dimensions
function createScreenDimensionsStore() {
	const { subscribe, set } = writable({
		width: browser ? window.innerWidth : 0,
		height: browser ? window.innerHeight : 0
	});

	if (browser) {
		// Set initial values
		set({
			width: window.innerWidth,
			height: window.innerHeight
		});

		// Listen for resize events with debouncing
		let resizeTimeout: ReturnType<typeof setTimeout>;
		const handleResize = () => {
			clearTimeout(resizeTimeout);
			resizeTimeout = setTimeout(() => {
				set({
					width: window.innerWidth,
					height: window.innerHeight
				});
			}, 100); // Debounce for 100ms
		};

		window.addEventListener('resize', handleResize);

		// Listen for orientation change events
		const handleOrientationChange = () => {
			// Small delay to allow browser to complete orientation change
			setTimeout(() => {
				set({
					width: window.innerWidth,
					height: window.innerHeight
				});
			}, 200);
		};

		window.addEventListener('orientationchange', handleOrientationChange);

		// Cleanup function (though writable stores don't support this directly,
		// we'll handle it through the component lifecycle)
		if (typeof window !== 'undefined') {
			const originalOnDestroy = window.onbeforeunload;
			window.onbeforeunload = (event) => {
				window.removeEventListener('resize', handleResize);
				window.removeEventListener('orientationchange', handleOrientationChange);
				if (originalOnDestroy) return originalOnDestroy.call(window, event);
			};
		}
	}

	return { subscribe };
}

// Screen dimensions store
export const screenDimensions = createScreenDimensionsStore();

// Derived store for screen width
export const screenWidth = derived(screenDimensions, ($dimensions) => $dimensions.width);

// Derived store for screen height
export const screenHeight = derived(screenDimensions, ($dimensions) => $dimensions.height);

// Derived store for aspect ratio
export const aspectRatio = derived(screenDimensions, ($dimensions) => {
	if ($dimensions.height === 0) return 1;
	return $dimensions.width / $dimensions.height;
});

// Full layout for the current viewport; the rules live in layoutRules.ts
export const layout = derived(screenDimensions, ($d) => computeLayout($d.width, $d.height));

// Derived store for layout mode
export const layoutMode = derived(layout, ($layout) => $layout.mode);

// Phone-sized viewport (either dimension small), in either layout mode
export const isCompactLayout = derived(layout, ($layout) => $layout.compact);

// Derived store for responsive breakpoints
export const breakpoints = derived(screenWidth, ($width) => ({
	isMobile: $width < 640,
	isTablet: $width >= 640 && $width < 1024,
	isDesktop: $width >= 1024,
	isLargeDesktop: $width >= 1440,
	isExtraLarge: $width >= 1920
}));

// Computed layout dimensions for game components
export const layoutDimensions = derived(layout, ($layout) => ({
	canvasWidth: $layout.canvasWidth,
	canvasHeight: $layout.canvasHeight,
	sidebarWidth: $layout.sidebarWidth,
	sidebarHeight: $layout.sidebarHeight,
	hasBottomNav: $layout.hasBottomNav,
	panelPosition: $layout.panelPosition
}));

// Debug store to log layout changes (can be removed in production)
if (browser) {
	layoutMode.subscribe((mode) => {
		console.log('Layout mode changed to:', mode);
	});

	screenDimensions.subscribe((dimensions) => {
		console.log('Screen dimensions changed to:', dimensions);
	});
}

// Export actions for manual layout recalculation (if needed)
export const layoutActions = {
	// Force recalculate layout (useful after manual DOM changes)
	recalculate: () => {
		if (browser) {
			window.dispatchEvent(new Event('resize'));
		}
	}
};
