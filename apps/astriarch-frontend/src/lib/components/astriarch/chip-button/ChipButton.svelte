<script lang="ts">
	/**
	 * A text button for secondary actions inside a panel: prev / next planet,
	 * "Change Destination", "View Planet", "See all", "↓ 3 new" and so on, and (size lg) the
	 * full-width choices of a menu like Exit Game. For a view's main action use Button.
	 */
	import type { Snippet } from 'svelte';
	import type { HTMLButtonAttributes } from 'svelte/elements';
	import { feedback, hotkey as hotkeyAction, playFeedback } from '#lib/actions/feedback.ts';

	interface Props extends Omit<HTMLButtonAttributes, 'onclick' | 'children'> {
		/** neutral: slate with a border; accent: cyan tint; danger: red border; ghost: text only */
		variant?: 'neutral' | 'accent' | 'danger' | 'ghost';
		/** lg is full width, for a menu of choices */
		size?: 'xs' | 'sm' | 'lg';
		/** Rounded ends, for a pill floating over content */
		pill?: boolean;
		onclick?: (event: MouseEvent) => void;
		hotkey?: string; // Single character hotkey (e.g., 'n')
		hotkeyContext?: string; // Optional context for the hotkey
		children: Snippet;
	}

	let {
		variant = 'neutral',
		size = 'sm',
		pill = false,
		onclick,
		hotkey,
		hotkeyContext,
		children,
		class: className = '',
		...restProps
	}: Props = $props();

	let buttonEl: HTMLButtonElement | undefined = $state();

	/** A hotkey press acts as a click, so it runs the same handler and feedback */
	function pressHotkey() {
		if (restProps.disabled) playFeedback(buttonEl, 'rejected');
		else buttonEl?.click();
	}

	function handleClick(event: MouseEvent) {
		onclick?.(event);
		playFeedback(buttonEl, 'fired');
	}
</script>

<button
	bind:this={buttonEl}
	use:feedback
	use:hotkeyAction={{
		key: onclick ? hotkey : undefined,
		context: hotkeyContext,
		onPress: pressHotkey
	}}
	type="button"
	class="fx chip-button variant-{variant} size-{size} {className}"
	class:pill
	onclick={handleClick}
	{...restProps}
>
	{@render children()}
</button>

<style>
	.chip-button {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
		border: 1px solid transparent;
		border-radius: 0.25rem;
		white-space: nowrap;
		cursor: pointer;
		transition:
			color 120ms ease-out,
			background-color 120ms ease-out,
			border-color 120ms ease-out,
			transform 80ms ease-out,
			filter 120ms ease-out;
	}

	.chip-button:disabled {
		cursor: not-allowed;
		opacity: 0.5;
	}

	.chip-button:active:not(:disabled) {
		transform: translateY(1px);
	}

	.pill {
		border-radius: 9999px;
	}

	.size-sm {
		min-height: 1.75rem;
		padding: 0.25rem 0.5rem;
		font-size: 0.75rem;
		line-height: 1rem;
	}

	.size-xs {
		padding: 0 0.5rem;
		font-size: 10px;
		line-height: 1rem;
	}

	.size-lg {
		justify-content: center;
		width: 100%;
		padding: 0.75rem 1rem;
		border-width: 2px;
		font-family: 'Orbitron', sans-serif;
		font-size: 0.875rem;
		font-weight: 700;
		letter-spacing: 0.05em;
	}

	.variant-neutral {
		border-color: #475569; /* slate-600 */
		background-color: #334155; /* slate-700 */
		color: #fff;
	}

	.variant-neutral:hover:not(:disabled) {
		background-color: #475569; /* slate-600 */
	}

	.variant-neutral:active:not(:disabled) {
		border-color: #22d3ee; /* cyan-400 */
		background-color: #64748b; /* slate-500 */
	}

	.variant-accent {
		border-color: rgb(6 182 212 / 0.5); /* cyan-500/50 */
		background-color: rgb(8 51 68 / 0.9); /* cyan-950/90 */
		color: #67e8f9; /* cyan-300 */
	}

	.variant-accent:hover:not(:disabled) {
		background-color: rgb(14 116 144 / 0.6); /* cyan-700/60 */
		color: #fff;
	}

	.variant-accent:active:not(:disabled) {
		border-color: #67e8f9;
		background-color: rgb(14 116 144 / 0.9);
	}

	.variant-danger {
		--fx-color: #ff6b6b;
		border-color: rgb(239 68 68 / 0.5); /* red-500/50 */
		background-image: linear-gradient(to right, #1e293b, #334155);
		color: #fff;
	}

	.variant-danger:hover:not(:disabled) {
		border-color: #f87171; /* red-400 */
		box-shadow: 0 10px 15px -3px rgb(239 68 68 / 0.25);
	}

	.variant-danger:active:not(:disabled) {
		border-color: #fca5a5;
		background-image: linear-gradient(to right, #334155, #475569);
	}

	.variant-ghost {
		padding-left: 0.125rem;
		padding-right: 0.125rem;
		color: #9ca3af; /* gray-400 */
	}

	.variant-ghost:hover:not(:disabled) {
		color: #67e8f9; /* cyan-300 */
	}

	.variant-ghost:active:not(:disabled) {
		color: #fff;
	}
</style>
