<script lang="ts">
	/**
	 * A small button holding a glyph or icon: worker −/+, remove ✕, expand ▾ and so on.
	 * The glyph means little to a screen reader, so `label` names the action.
	 */
	import type { Snippet } from 'svelte';
	import type { HTMLButtonAttributes } from 'svelte/elements';
	import { feedback, playFeedback } from '#lib/actions/feedback.ts';

	interface Props extends Omit<HTMLButtonAttributes, 'onclick' | 'children'> {
		/** What the button does, e.g. "Add farmer"; its accessible name and tooltip */
		label: string;
		/** boxed: a filled square (steppers); ghost: bare grey glyph; danger: bare red glyph */
		variant?: 'boxed' | 'ghost' | 'danger';
		size?: 'xs' | 'sm';
		onclick?: (event: MouseEvent) => void;
		children: Snippet;
	}

	let {
		label,
		variant = 'ghost',
		size = 'sm',
		onclick,
		children,
		class: className = '',
		...restProps
	}: Props = $props();

	let buttonEl: HTMLButtonElement | undefined = $state();

	// Sizes are utilities, not scoped CSS, so the touch: variant (app.css: compact layouts or a
	// coarse pointer) can raise them: boxed steppers become 44px tap targets
	const sizeClass = $derived(
		[
			size === 'xs' ? 'text-[10px]' : 'text-[12px]',
			variant === 'boxed' ? 'size-5 touch:size-11 touch:text-[18px]' : ''
		].join(' ')
	);

	function handleClick(event: MouseEvent) {
		onclick?.(event);
		playFeedback(buttonEl, 'fired');
	}
</script>

<button
	bind:this={buttonEl}
	use:feedback
	type="button"
	class="fx icon-button variant-{variant} {sizeClass} {className}"
	aria-label={label}
	title={label}
	onclick={handleClick}
	{...restProps}
>
	{@render children()}
</button>

<style>
	.icon-button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		line-height: 1;
		cursor: pointer;
		transition:
			color 120ms ease-out,
			background-color 120ms ease-out,
			transform 80ms ease-out,
			filter 120ms ease-out;
	}

	.icon-button:disabled {
		cursor: not-allowed;
		opacity: 0.5;
	}

	.variant-boxed {
		border-radius: 0.25rem;
		background-color: #475569; /* slate-600 */
		color: #fff;
	}

	.variant-boxed:hover:not(:disabled) {
		background-color: #64748b; /* slate-500 */
	}

	.variant-boxed:active:not(:disabled) {
		background-color: #0e7490; /* cyan-700 */
		transform: scale(0.88);
	}

	.variant-ghost {
		padding: 0 0.25rem;
		color: #9ca3af; /* gray-400 */
	}

	.variant-ghost:hover:not(:disabled) {
		color: #67e8f9; /* cyan-300 */
	}

	.variant-ghost:active:not(:disabled) {
		color: #fff;
		transform: scale(0.85);
	}

	.variant-danger {
		--fx-color: #ff6b6b;
		padding: 0 0.125rem;
		color: #f87171; /* red-400 */
	}

	.variant-danger:hover:not(:disabled) {
		color: #fca5a5; /* red-300 */
	}

	.variant-danger:active:not(:disabled) {
		color: #fff;
		transform: scale(0.85);
	}
</style>
