<script lang="ts">
	import { feedback, hotkey as hotkeyAction, playFeedback } from '#lib/actions/feedback.ts';
	import type { Size } from '../types.js';
	import CardSvg from './CardSvg.svelte';

	interface Props {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		children?: any;
		label?: string;
		size?: Size;
		enabled?: boolean;
		/** Return false when the action turned out not to be possible, to show it was rejected */
		onclick?: () => void | boolean;
		/** Called instead of onclick when the card is clicked while not enabled */
		onreject?: () => void;
		hotkey?: string;
		hotkeyContext?: string;
		class?: string;
	}

	let {
		children,
		label = '',
		size = 'lg',
		enabled = true,
		onclick,
		onreject,
		hotkey,
		hotkeyContext,
		class: className,
		...restProps
	}: Props = $props();

	const cardWidth = $derived(size === 'lg' ? '109px' : '115px');
	const cardHeight = $derived(size === 'lg' ? '136px' : '76px');

	const cardStyle = $derived(`
    width: ${cardWidth};
    height: ${cardHeight};
    background-color: transparent;
  `);

	const textStyle = $derived(`
    color: #FFF;
    font-size: 14px;
    font-weight: 400;
    line-height: 28px;
    letter-spacing: 0.14px;
    z-index: 100;
    position: relative;
    padding-top: 20px;
    padding-left: 16px;
  `);

	let cardEl: HTMLDivElement | undefined = $state();

	function handleClick() {
		if (!onclick) return;
		if (!enabled) {
			onreject?.();
			playFeedback(cardEl, 'rejected');
			return;
		}
		const accepted = onclick() !== false;
		playFeedback(cardEl, accepted ? 'fired' : 'rejected');
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
	bind:this={cardEl}
	use:feedback
	use:hotkeyAction={{
		key: onclick ? hotkey : undefined,
		context: hotkeyContext,
		onPress: handleClick
	}}
	style={cardStyle}
	class="relative {onclick ? 'fx clickable-card' : ''} {className || ''}"
	onclick={handleClick}
	onkeydown={(e) => {
		if (onclick && (e.key === 'Enter' || e.key === ' ')) {
			e.preventDefault();
			handleClick();
		}
	}}
	role={onclick ? 'button' : undefined}
	tabindex={onclick ? 0 : undefined}
	aria-disabled={onclick ? !enabled : undefined}
	{...restProps}
>
	<!-- SVG Background (behind content) -->
	<CardSvg {size} {enabled} />

	<!-- Content layer (above SVG) -->
	<div class="relative z-10">
		{#if label}
			<div style={textStyle}>
				{label}
			</div>
		{/if}
		{#if children}
			{@render children()}
		{/if}
	</div>
</div>

<style>
	.clickable-card {
		cursor: pointer;
		transition:
			transform 80ms ease-out,
			filter 120ms ease-out;
	}

	.clickable-card[aria-disabled='true'] {
		cursor: not-allowed;
	}

	.clickable-card:hover:not([aria-disabled='true']) {
		filter: brightness(1.2);
	}

	/* Brightening alone barely shows on the dark card, so it also lights up its edge */
	.clickable-card:active:not([aria-disabled='true']) {
		transform: scale(0.96);
		filter: brightness(1.6) drop-shadow(0 0 4px var(--fx-color));
	}
</style>
