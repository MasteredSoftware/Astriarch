<script lang="ts">
	/**
	 * A full-width row in a list that does something when clicked: event log entries, the
	 * planets in a task card. Layout (padding, truncation) comes from the caller's class.
	 */
	import type { Snippet } from 'svelte';
	import type { HTMLButtonAttributes } from 'svelte/elements';
	import { feedback, playFeedback } from '#lib/actions/feedback.ts';

	interface Props extends Omit<HTMLButtonAttributes, 'onclick' | 'children'> {
		/** Highlight the row, e.g. the planet that's selected */
		selected?: boolean;
		onclick?: (event: MouseEvent) => void;
		children: Snippet;
	}

	let {
		selected = false,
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
	class="fx row-button {className}"
	class:selected
	onclick={handleClick}
	{...restProps}
>
	{@render children()}
</button>

<style>
	/* No display or colour here, so the caller's layout and text colour classes apply */
	.row-button {
		width: 100%;
		text-align: left;
		transition:
			color 120ms ease-out,
			background-color 120ms ease-out,
			filter 120ms ease-out;
	}

	.row-button:not(:disabled) {
		cursor: pointer;
	}

	.row-button.selected {
		color: #67e8f9; /* cyan-300 */
	}

	.row-button:hover:not(:disabled) {
		background-color: rgb(34 211 238 / 0.1);
	}

	.row-button:active:not(:disabled) {
		background-color: rgb(34 211 238 / 0.22);
		color: #fff;
	}
</style>
