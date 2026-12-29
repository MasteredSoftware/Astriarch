// The one place that decides how the game screen is laid out for a viewport.
// See docs/plan_mobile_responsive.md (Phase 3) for the reasoning behind each value.
//
// Two layouts, each scaled rather than adding a third:
// - landscape: galaxy canvas on the left, interaction panel (sidebar) on the right
// - portrait: canvas on top, interaction panel at the bottom with a bottom nav
// `compact` marks the small-screen variant of either layout (phones, small tablets).

export type LayoutMode = 'portrait' | 'landscape';

/** Wider than tall by at least this much to get the landscape layout. */
export const LANDSCAPE_MIN_ASPECT_RATIO = 1.2;
/** Narrowest viewport that gets landscape: phones in landscape are 640px and up. */
export const LANDSCAPE_MIN_WIDTH = 640;

/** Sidebar widths by viewport width. Desktop (1280 and up) keeps the original 600px. */
export const SIDEBAR_WIDTH_REGULAR = 600;
export const SIDEBAR_WIDTH_MEDIUM = 480;
export const SIDEBAR_WIDTH_COMPACT = 320;
export const SIDEBAR_REGULAR_MIN_WIDTH = 1280;
export const SIDEBAR_MEDIUM_MIN_WIDTH = 1024;

/** Below either of these the layout is compact (phone-sized). */
export const COMPACT_MAX_WIDTH = 1024; // exclusive
export const COMPACT_MAX_HEIGHT = 500; // exclusive

/** The full header (logo + the fixed 1030px resource bar) needs this much room. */
export const FULL_HEADER_MIN_WIDTH = 1280;
export const FULL_HEADER_MIN_HEIGHT = 500;
export const HEADER_HEIGHT = 80; // Approximate full header height
export const HEADER_HEIGHT_COMPACT = 48; // One-line header: 44px tap targets
export const PANEL_MARGIN = 16; // Margin around panels (mx-4 = 16px)
export const BOTTOM_NAV_HEIGHT = 48; // Height of the portrait bottom navigation bar

export interface Layout {
	mode: LayoutMode;
	/** Phone-sized viewport: either dimension is small. */
	compact: boolean;
	/** The full desktop header; otherwise the one-line compact header. */
	fullHeader: boolean;
	headerHeight: number;
	canvasWidth: number;
	canvasHeight: number;
	sidebarWidth: number;
	sidebarHeight: number;
	hasBottomNav: boolean;
	panelPosition: 'right' | 'bottom';
}

export function layoutModeFor(width: number, height: number): LayoutMode {
	const aspectRatio = height === 0 ? 1 : width / height;
	return width >= LANDSCAPE_MIN_WIDTH && aspectRatio >= LANDSCAPE_MIN_ASPECT_RATIO
		? 'landscape'
		: 'portrait';
}

export function sidebarWidthFor(width: number): number {
	if (width >= SIDEBAR_REGULAR_MIN_WIDTH) return SIDEBAR_WIDTH_REGULAR;
	if (width >= SIDEBAR_MEDIUM_MIN_WIDTH) return SIDEBAR_WIDTH_MEDIUM;
	return SIDEBAR_WIDTH_COMPACT;
}

export function computeLayout(width: number, height: number): Layout {
	const mode = layoutModeFor(width, height);
	const compact = width < COMPACT_MAX_WIDTH || height < COMPACT_MAX_HEIGHT;
	const fullHeader = width >= FULL_HEADER_MIN_WIDTH && height >= FULL_HEADER_MIN_HEIGHT;
	const headerHeight = fullHeader ? HEADER_HEIGHT : HEADER_HEIGHT_COMPACT;

	if (mode === 'landscape') {
		const sidebarWidth = sidebarWidthFor(width);
		return {
			mode,
			compact,
			fullHeader,
			headerHeight,
			canvasWidth: width - sidebarWidth - PANEL_MARGIN * 2,
			canvasHeight: height - headerHeight - PANEL_MARGIN * 2,
			sidebarWidth,
			sidebarHeight: height - headerHeight - PANEL_MARGIN * 2,
			hasBottomNav: false,
			panelPosition: 'right'
		};
	}
	return {
		mode,
		compact,
		fullHeader,
		headerHeight,
		canvasWidth: width - PANEL_MARGIN * 2,
		canvasHeight: (height - headerHeight - BOTTOM_NAV_HEIGHT) * 0.5, // 50% for canvas
		sidebarWidth: 0,
		sidebarHeight: 0,
		hasBottomNav: true,
		panelPosition: 'bottom'
	};
}

/**
 * The galaxy stage's size from its measured container (CSS px). In landscape the stage fills
 * the container. In portrait the view panel covers the container's bottom half (`h-1/2`, with
 * a PANEL_MARGIN gap below it), so the stage is the part above the panel. Until the container
 * has been measured (0 × 0), the `estimate` from computeLayout is used.
 */
export function canvasStageSize(
	container: { width: number; height: number },
	mode: LayoutMode,
	estimate: { width: number; height: number }
): { width: number; height: number } {
	if (container.width <= 0 || container.height <= 0) return estimate;
	if (mode === 'portrait') {
		return {
			width: container.width,
			height: Math.max(0, Math.round(container.height / 2) - PANEL_MARGIN)
		};
	}
	return { width: container.width, height: container.height };
}
