<script lang="ts">
	import TabControllerSvgBaselineSmall from '#lib/assets/tab-controller/TabControllerSvgBaselineSmall.svelte';
	import TabControllerSvgBaselineMedium from '#lib/assets/tab-controller/TabControllerSvgBaselineMedium.svelte';
	import TabControllerSvgBaselineLarge from '#lib/assets/tab-controller/TabControllerSvgBaselineLarge.svelte';
	import Tab from '../tab/Tab.svelte';
	import type { TabControllerTab, Size } from '../types.js';

	interface Props {
		tabs: TabControllerTab[];
		size?: Size;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		children?: any;
	}

	let { tabs, size = 'sm', children, ...restProps }: Props = $props();

	let tabIndex = $state(0);

	// The slanted SVG tabs are 180px apart; the last one needs ~120px for its label. In
	// anything narrower (phones, compact sidebars) a flat strip of 44px tabs replaces them.
	// Undefined until measured, so the SVG tabs never flash away on desktop.
	const SVG_TAB_STEP = 180;
	const SVG_LAST_TAB_MIN = 120;
	let containerWidth = $state<number>();
	const useSvgTabs = $derived(
		containerWidth === undefined ||
			containerWidth >= (tabs.length - 1) * SVG_TAB_STEP + SVG_LAST_TAB_MIN
	);

	// Generate unique ID for SVG
	const uniqueId = Math.random().toString(36).substring(2, 15);

	function handleTabChange(index: number) {
		tabIndex = index;
		// Call the tab's onclick handler if it exists
		tabs[index]?.onclick?.();
	}
</script>

<div class="relative" {...restProps} bind:clientWidth={containerWidth}>
	{#if !useSvgTabs}
		<div class="flex border-b border-white/20" data-testid="tabs-compact">
			{#each tabs as tab, i (tab.label)}
				<button
					type="button"
					aria-pressed={i === tabIndex}
					class="min-h-11 flex-1 px-2 text-xs font-extrabold tracking-[1px] whitespace-nowrap uppercase {i ===
					tabIndex
						? 'border-b-2 border-[#00FFFF] bg-white/10 text-white'
						: 'text-white/70 hover:bg-white/5'}"
					onclick={() => handleTabChange(i)}
				>
					{tab.label}
				</button>
			{/each}
		</div>
	{:else}
		<!-- Tab headers -->
		<div class="flex border-none">
			{#each tabs as tab, i (tab.label)}
				<Tab
					label={tab.label}
					selected={i === tabIndex}
					onclick={() => handleTabChange(i)}
					style="z-index: {i === tabIndex ? tabs.length : tabs.length - i};"
				/>
			{/each}
		</div>

		<!-- Tab baseline SVG -->
		<div class="relative top-0 left-2">
			{#if size === 'xs' || size === 'sm'}
				<TabControllerSvgBaselineSmall id={uniqueId} />
			{:else if size === 'md'}
				<TabControllerSvgBaselineMedium id={uniqueId} />
			{:else}
				<TabControllerSvgBaselineLarge id={uniqueId} />
			{/if}
		</div>
	{/if}

	<!-- Tab panels -->
	<div>
		{#if tabs[tabIndex]?.children}
			{@render tabs[tabIndex]?.children?.()}
		{/if}
	</div>

	{#if children}
		{@render children()}
	{/if}
</div>
