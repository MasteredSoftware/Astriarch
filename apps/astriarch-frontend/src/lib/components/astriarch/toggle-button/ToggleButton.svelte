<script lang="ts">
	/**
	 * One option of a group where one is selected: the trade buy / sell switch, the resource
	 * tiles, Fleet Command's ship type tabs, the research items. Selecting animates in, which is
	 * part of the feedback.
	 */
	import type { Snippet } from 'svelte';
	import type { HTMLButtonAttributes } from 'svelte/elements';
	import { feedback, playFeedback } from '#lib/actions/feedback.ts';

	interface Props extends Omit<HTMLButtonAttributes, 'onclick' | 'children'> {
		selected: boolean;
		/**
		 * segment: solid cyan when selected; tile: a card with a ring; underline: a tab;
		 * icon: a small square holding an icon
		 */
		variant: 'segment' | 'tile' | 'underline' | 'icon';
		onclick?: (event: MouseEvent) => void;
		children: Snippet;
	}

	let {
		selected,
		variant,
		onclick,
		children,
		class: className = '',
		...restProps
	}: Props = $props();

	let buttonEl: HTMLButtonElement | undefined = $state();

	function handleClick(event: MouseEvent) {
		onclick?.(event);
		playFeedback(buttonEl, 'fired');
	}
</script>

<button
	bind:this={buttonEl}
	use:feedback
	type="button"
	class="fx toggle-button variant-{variant} {className}"
	class:selected
	aria-pressed={selected}
	onclick={handleClick}
	{...restProps}
>
	{@render children()}
</button>

<style>
	.toggle-button {
		position: relative;
		cursor: pointer;
		transition:
			color 150ms ease-out,
			background-color 150ms ease-out,
			border-color 150ms ease-out,
			box-shadow 150ms ease-out,
			transform 80ms ease-out,
			filter 120ms ease-out;
	}

	.toggle-button:disabled {
		cursor: not-allowed;
		opacity: 0.5;
	}

	/* Press, on every variant: a nudge and a brighter colour; each variant adds its own wash */
	.toggle-button:active:not(:disabled) {
		transform: translateY(1px);
		filter: brightness(1.2);
	}

	/* segment ---------------------------------------------------------------- */
	.variant-segment {
		padding: 0.75rem 2rem;
		font-family: 'Orbitron', sans-serif;
		font-size: 0.875rem;
		font-weight: 800;
		letter-spacing: 0.1em;
		text-transform: uppercase;
		background-color: transparent;
		color: rgb(255 255 255 / 0.7);
	}

	.variant-segment:hover:not(.selected):not(:disabled) {
		color: #fff;
		background-color: rgb(34 211 238 / 0.1);
	}

	.variant-segment:active:not(.selected):not(:disabled) {
		box-shadow: inset 0 0 0 999px rgb(34 211 238 / 0.2);
	}

	.variant-segment.selected {
		background-color: #22d3ee; /* cyan-400 */
		color: #0f172a; /* slate-900 */
		box-shadow: 0 10px 15px -3px rgb(34 211 238 / 0.25);
	}

	/* tile ------------------------------------------------------------------- */
	.variant-tile {
		height: 8.5rem;
		width: 7rem;
		padding: 1rem;
		border-radius: 0.5rem;
		background-image: linear-gradient(to bottom, rgb(51 65 85 / 0.5), rgb(30 41 59 / 0.5));
		box-shadow: 0 0 0 0 transparent;
	}

	.variant-tile:hover:not(.selected):not(:disabled) {
		background-image: linear-gradient(to bottom, rgb(71 85 105 / 0.5), rgb(51 65 85 / 0.5));
	}

	.variant-tile:active:not(:disabled) {
		box-shadow:
			0 0 0 2px rgb(34 211 238 / 0.6),
			inset 0 0 0 999px rgb(34 211 238 / 0.12);
	}

	.variant-tile.selected {
		box-shadow:
			0 0 0 2px #22d3ee,
			0 10px 15px -3px rgb(34 211 238 / 0.25);
	}

	/* icon ------------------------------------------------------------------- */
	.variant-icon {
		display: flex;
		align-items: center;
		justify-content: center;
		height: 3rem;
		width: 3rem;
		border: 2px solid transparent;
		border-radius: 0.5rem;
		background-color: rgb(55 65 81 / 0.5); /* gray-700/50 */
	}

	.variant-icon:hover:not(.selected):not(:disabled) {
		border-color: rgb(6 182 212 / 0.4);
		background-color: rgb(75 85 99 / 0.5); /* gray-600/50 */
	}

	.variant-icon:active:not(:disabled) {
		border-color: #22d3ee;
		box-shadow: inset 0 0 0 999px rgb(34 211 238 / 0.15);
	}

	.variant-icon.selected {
		border-color: #06b6d4; /* cyan-500 */
		background-color: #374151; /* gray-700 */
	}

	/* underline -------------------------------------------------------------- */
	.variant-underline {
		height: 33px;
		border-bottom: 1px solid rgb(255 255 255 / 0.2);
		background-color: transparent;
	}

	.variant-underline:hover:not(.selected):not(:disabled) {
		border-bottom-color: rgb(0 255 255 / 0.6);
		background-image: linear-gradient(to bottom, rgb(49 62 70 / 0.5), transparent);
	}

	.variant-underline:active:not(:disabled) {
		box-shadow: inset 0 -2px 0 #00ffff;
	}

	.variant-underline.selected {
		border-bottom: 2px solid #00ffff;
		background-image: linear-gradient(to bottom, #313e46, #1b1f25);
	}
</style>
