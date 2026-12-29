<script lang="ts">
	import NavigationTab from '../navigation-tab/NavigationTab.svelte';
	import Text from '../text/Text.svelte';
	import { getLabelParts } from '#lib/utils/hotkeyLabel.ts';

	// The slanted SVG tabs have fixed sizes and overlap their neighbour: each one
	// advances by STEP and the last one is SVG-wide (NavigationTab.svelte).
	const SVG_TAB = {
		vertical: { step: 103, last: 145 },
		horizontal: { step: 172, last: 241 }
	};

	interface NavigationItem {
		label: string;
		shortcutKey?: string;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		content?: any;
		onclick?: () => void;
	}

	interface Props {
		items: NavigationItem[];
		initialSelectedIndex?: number;
		selectedIndex?: number;
		onchange?: (index: number) => void;
		orientation?: 'horizontal' | 'vertical';
	}

	let {
		items,
		initialSelectedIndex = 0,
		selectedIndex,
		onchange,
		orientation = 'horizontal',
		...restProps
	}: Props = $props();

	let selectedTabIndex = $state(selectedIndex ?? initialSelectedIndex);

	// Narrower than the SVG tabs need (phones, compact sidebars): a flat strip
	// that scrolls sideways instead. Undefined until measured, so desktop never
	// flashes the strip.
	let containerWidth = $state<number>();
	const svgTabsWidth = $derived(
		(items.length - 1) * SVG_TAB[orientation].step + SVG_TAB[orientation].last
	);
	const useSvgTabs = $derived(containerWidth === undefined || containerWidth >= svgTabsWidth);
	let strip = $state<HTMLElement>();

	$effect(() => {
		strip
			?.querySelector(`[data-nav-index="${selectedTabIndex}"]`)
			?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	});

	$effect(() => {
		if (selectedIndex !== undefined) {
			selectedTabIndex = selectedIndex;
		}
	});

	function handleTabClick(index: number) {
		selectedTabIndex = index;
		if (onchange) {
			onchange(index);
		}
		items[index]?.onclick?.();
	}
</script>

<div class="relative" {...restProps} style="z-index: 100;" bind:clientWidth={containerWidth}>
	{#if !useSvgTabs}
		<!-- Compact strip: 44px tap targets, scrolls when the labels don't fit -->
		<div
			bind:this={strip}
			class="flex w-full overflow-x-auto overscroll-x-contain border-cyan-300/30 bg-black/60 backdrop-blur-[5px] [scrollbar-width:none] {orientation ===
			'vertical'
				? 'border-b border-l'
				: 'border-t'}"
			data-testid="nav-compact"
		>
			{#each items as item, i (i)}
				{@const parts = getLabelParts(item.label, item.shortcutKey)}
				<button
					type="button"
					data-nav-index={i}
					aria-pressed={i === selectedTabIndex}
					class="min-h-11 flex-[1_0_auto] px-3 whitespace-nowrap {i === selectedTabIndex
						? 'bg-[#00FFFF] text-[#1B1F25]'
						: 'text-white hover:bg-cyan-300/10'}"
					onclick={() => handleTabClick(i)}
				>
					<Text class="text-xs font-extrabold tracking-[1px] uppercase">
						{#if parts.match}
							{parts.before}<u class="underline decoration-2">{parts.match}</u>{parts.after}
						{:else}
							{item.label}
						{/if}
					</Text>
				</button>
			{/each}
		</div>
	{:else if orientation === 'vertical'}
		<!-- Vertical Navigation (for landscape sidebar) - Horizontal tab layout -->
		<div
			class="relative flex h-[24px] w-full flex-row items-center justify-start border-b border-l border-cyan-300/30 bg-black/60 shadow-[4px_0px_16px_rgba(0,0,0,0.5)] backdrop-blur-[5px]"
		>
			{#each items as item, i (i)}
				<NavigationTab
					label={item.label}
					shortcutKey={item.shortcutKey}
					selected={i === selectedTabIndex}
					zIndex={items.length - i}
					onclick={() => handleTabClick(i)}
					orientation="vertical"
				/>
			{/each}
		</div>
	{:else}
		<!-- Horizontal Navigation (default, for portrait bottom bar) -->
		<div
			class="relative flex h-12 w-full items-center justify-center border-t border-cyan-300/30 bg-black/60 shadow-[0px_-4px_16px_rgba(0,0,0,0.5)] backdrop-blur-[5px]"
		>
			{#each items as item, i (i)}
				<NavigationTab
					label={item.label}
					shortcutKey={item.shortcutKey}
					selected={i === selectedTabIndex}
					zIndex={items.length - i}
					onclick={() => handleTabClick(i)}
				/>
			{/each}
		</div>
	{/if}

	<!-- Content area -->
	<div>
		{#if items[selectedTabIndex]?.content}
			{@render items[selectedTabIndex]?.content?.()}
		{/if}
	</div>
</div>
