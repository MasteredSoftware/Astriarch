<script lang="ts">
	// A segmented 0–1 bar that is one slider: tap a segment, or drag along the row (the
	// value is previewed while dragging and sent once on release), or use the arrow keys.
	// The segments are decoration; at full width they are 16px each with 4px gaps, and
	// they shrink evenly when the row is narrower (phones, compact sidebars).
	import { filledSegments, segmentIndexAt, stepValue, valueForSegment } from './allocationBar.ts';

	interface Props {
		/** 0–1 */
		value: number;
		label: string;
		/** Classes for a filled segment, e.g. 'bg-yellow-500' */
		filledClass: string;
		/** Classes for an empty segment */
		emptyClass?: string;
		/** Hover class for every segment, e.g. 'hover:bg-yellow-400' */
		hoverClass?: string;
		/** A soft white glow on filled segments */
		glow?: boolean;
		onchange: (value: number) => void;
		segments?: number;
		class?: string;
	}

	let {
		value,
		label,
		filledClass,
		emptyClass = 'bg-white/10',
		hoverClass = '',
		glow = true,
		onchange,
		segments = 20,
		class: className = ''
	}: Props = $props();

	let row: HTMLElement;
	// The segment being dragged to, before release; null when not dragging.
	let dragIndex = $state<number | null>(null);

	const filled = $derived(dragIndex === null ? filledSegments(value, segments) : dragIndex + 1);

	function indexAt(event: PointerEvent) {
		const r = row.getBoundingClientRect();
		return segmentIndexAt(event.clientX, r.left, r.width, segments);
	}

	function handlePointerDown(event: PointerEvent) {
		if (event.button !== 0) return;
		row.setPointerCapture(event.pointerId);
		dragIndex = indexAt(event);
	}

	function handlePointerMove(event: PointerEvent) {
		if (dragIndex === null || !row.hasPointerCapture(event.pointerId)) return;
		dragIndex = indexAt(event);
	}

	function handlePointerUp() {
		if (dragIndex === null) return;
		const index = dragIndex;
		dragIndex = null;
		onchange(valueForSegment(index, segments));
	}

	function handleKeydown(event: KeyboardEvent) {
		let next: number | null = null;
		if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = stepValue(value, 1, segments);
		else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown')
			next = stepValue(value, -1, segments);
		else if (event.key === 'Home') next = 0;
		else if (event.key === 'End') next = 1;
		if (next === null) return;
		event.preventDefault();
		if (next !== value) onchange(next);
	}
</script>

<!-- touch-action pan-y: vertical swipes still scroll the panel, horizontal ones drag -->
<div
	bind:this={row}
	class="flex cursor-pointer touch-pan-y gap-1 rounded-sm select-none {className}"
	role="slider"
	tabindex="0"
	aria-label={label}
	aria-valuemin={0}
	aria-valuemax={100}
	aria-valuenow={Math.round((filled / segments) * 100)}
	aria-valuetext="{Math.round((filled / segments) * 100)}%"
	onpointerdown={handlePointerDown}
	onpointermove={handlePointerMove}
	onpointerup={handlePointerUp}
	onpointercancel={() => (dragIndex = null)}
	onkeydown={handleKeydown}
>
	{#each { length: segments }, i (i)}
		<div
			class="h-12 max-w-4 min-w-0 flex-1 rounded-sm {i < filled
				? `${glow ? 'glow ' : ''}${filledClass}`
				: emptyClass} transition-colors {hoverClass}"
		></div>
	{/each}
</div>

<style>
	.glow {
		box-shadow: 0px 0px 14px rgba(255, 255, 255, 0.24);
	}
</style>
