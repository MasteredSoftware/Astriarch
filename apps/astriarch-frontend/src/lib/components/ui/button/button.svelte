<script lang="ts">
	import { cn } from '#lib/utils.ts';
	import { feedback, playFeedback } from '#lib/actions/feedback.ts';
	import { buttonVariants, type ButtonProps } from './button-variants.js';
	let {
		class: className,
		variant = 'default',
		size = 'default',
		ref = $bindable(null),
		href = undefined,
		type = 'button',
		disabled,
		children,
		onclick,
		...restProps
	}: ButtonProps = $props();

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	function handleClick(event: any) {
		onclick?.(event);
		if (!event.defaultPrevented) playFeedback(event.currentTarget, 'fired');
	}
</script>

{#if href}
	<a
		bind:this={ref}
		data-slot="button"
		class={cn(buttonVariants({ variant, size }), className)}
		href={disabled ? undefined : href}
		aria-disabled={disabled}
		role={disabled ? 'link' : undefined}
		tabindex={disabled ? -1 : undefined}
		{onclick}
		{...restProps}
	>
		{@render children?.()}
	</a>
{:else}
	<button
		bind:this={ref}
		use:feedback
		data-slot="button"
		class={cn('fx', buttonVariants({ variant, size }), className)}
		{type}
		{disabled}
		onclick={handleClick}
		{...restProps}
	>
		{@render children?.()}
	</button>
{/if}
