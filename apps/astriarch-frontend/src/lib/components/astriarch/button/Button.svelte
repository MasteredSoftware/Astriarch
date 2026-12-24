<script lang="ts">
	import { feedback, hotkey as hotkeyAction, playFeedback } from '#lib/actions/feedback.ts';
	import { getLabelParts } from '#lib/utils/hotkeyLabel.ts';
	import type { Size } from '../types.js';
	import ButtonSvg from './ButtonSvg.svelte';

	interface Props {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		children?: any;
		label?: string;
		size?: Size;
		variant?: 'primary' | 'outline' | 'secondary' | 'warning' | 'danger';
		onclick?: () => void;
		/**
		 * Stays a native disabled <button>, so clicks never reach it and the rejected shake plays
		 * only through its hotkey. (Card uses aria-disabled instead, so it can shake on click.)
		 */
		disabled?: boolean;
		class?: string;
		hotkey?: string; // Single character hotkey (e.g., 'a', 's', 'o')
		hotkeyContext?: string; // Optional context for the hotkey
		'data-testid'?: string;
	}

	let {
		children,
		label = '',
		size = 'lg',
		variant = 'primary',
		onclick,
		disabled = false,
		class: className,
		hotkey,
		hotkeyContext,
		...restProps
	}: Props = $props();

	const widthBySize = {
		lg: '211px', // Match SVG width
		md: '161px', // Match SVG width
		sm: '91px', // Match SVG width
		xs: '91px' // Match SVG width (same as sm)
	} as const;

	const heightBySize = {
		lg: '52px', // Match SVG height
		md: '52px', // Match SVG height
		sm: '52px', // Match SVG height
		xs: '52px'
	} as const;

	const buttonStyle = $derived(`
    width: ${widthBySize[size]};
    height: ${heightBySize[size]};
    background-color: transparent;
    border: none;
    border-radius: 0;
    padding: 0;
    cursor: ${disabled ? 'not-allowed' : 'pointer'};
    position: relative;
    opacity: ${disabled ? 0.5 : 1};
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: visible;
  `);

	const textColor = $derived(() => {
		switch (variant) {
			case 'outline':
				return '#0FF'; // Cyan
			case 'secondary':
				return '#FFFFFF'; // White
			case 'warning':
				return '#FFFFFF'; // White
			case 'danger':
				return '#FFFFFF'; // White
			case 'primary':
			default:
				return '#1B1F25'; // Dark (for cyan background)
		}
	});

	const textStyle = $derived(`
    color: ${textColor()};
    font-size: 14px;
    font-weight: 800;
    line-height: 20px;
    letter-spacing: 2px;
    z-index: 20;
    text-transform: uppercase;
    text-align: center;
    position: relative;
    pointer-events: none;
  `);

	const labelParts = $derived(getLabelParts(label, hotkey));

	let buttonEl: HTMLButtonElement | undefined = $state();

	/** Runs from a click or the hotkey; a click can't get here while disabled */
	function activate() {
		if (disabled) {
			playFeedback(buttonEl, 'rejected');
			return;
		}
		onclick?.();
		playFeedback(buttonEl, 'fired');
	}

	// Enter and Space on a <button> already fire a click, so onclick covers keyboards
</script>

<button
	bind:this={buttonEl}
	use:feedback
	use:hotkeyAction={{
		key: onclick ? hotkey : undefined,
		context: hotkeyContext,
		onPress: activate
	}}
	onclick={activate}
	style={buttonStyle}
	class="fx svg-button {className || ''}"
	data-variant={variant}
	{disabled}
	{...restProps}
>
	<span style={textStyle}>
		{#if children}
			{@render children()}
		{:else if hotkey && label}
			{#if labelParts.match}
				{labelParts.before}<u class="hotkeyChar">{labelParts.match}</u>{labelParts.after}
			{:else}
				{label}
			{/if}
		{:else}
			{label}
		{/if}
	</span>
	<ButtonSvg {size} {variant} />
</button>

<style>
	.svg-button {
		transition:
			transform 80ms ease-out,
			filter 120ms ease-out;
	}

	.svg-button[data-variant='danger'],
	.svg-button[data-variant='warning'] {
		--fx-color: #ff8a5c;
	}

	.svg-button:hover:not(:disabled) {
		filter: brightness(1.1) drop-shadow(0 0 3px var(--fx-color));
	}

	/* Brightening does nothing to the pure cyan fill, so press dims it a little and glows */
	.svg-button:active:not(:disabled) {
		transform: translateY(1px) scale(0.97);
		filter: brightness(0.85) drop-shadow(0 0 6px var(--fx-color));
	}
</style>
