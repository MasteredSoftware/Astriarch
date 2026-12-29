<script lang="ts">
	import { feedback, playFeedback } from '#lib/actions/feedback.ts';

	export let onclick: (() => void) | undefined = undefined;
	export let disabled: boolean = false;
	export let title: string = '';
	/** 44px wide (compact header tap target) instead of 32px */
	export let wide: boolean = false;

	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	type $$Props = {
		onclick?: () => void;
		disabled?: boolean;
		title?: string;
		wide?: boolean;
		class?: string;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		[key: string]: any;
	};

	let buttonEl: HTMLButtonElement | undefined;

	function handleClick() {
		if (!disabled && onclick) {
			onclick();
			playFeedback(buttonEl, 'fired');
		}
	}
</script>

<div class="relative h-12 {wide ? 'w-11' : 'w-8'} {$$props['class'] || ''}" {...$$restProps}>
	<!-- Button Content -->
	<button
		bind:this={buttonEl}
		use:feedback
		class="fx top-overview-button relative z-10 flex h-full w-full items-center justify-center disabled:cursor-not-allowed disabled:opacity-50"
		on:click={handleClick}
		{disabled}
		{title}
		type="button"
	>
		<!-- Icon Slot -->
		<div class="flex h-6 w-6 items-center justify-center">
			<slot />
		</div>
	</button>
</div>

<style>
	.top-overview-button {
		transition:
			background-color 120ms ease-out,
			transform 80ms ease-out,
			filter 120ms ease-out;
	}

	.top-overview-button:hover:not(:disabled) {
		background-color: rgb(6 182 212 / 0.1);
	}

	.top-overview-button:active:not(:disabled) {
		background-color: rgb(6 182 212 / 0.25);
		transform: scale(0.92);
	}
</style>
