<script lang="ts">
	// One-line header for viewports the full TopOverview (a fixed ~1030px bar) doesn't fit:
	// phones, tablets and narrow windows (see layoutRules.ts fullHeader). The controls sit
	// on the right and never shrink; the resource row scrolls sideways if it runs out of room.
	import TopOverviewButton from '../top-overview-button/TopOverviewButton.svelte';
	import VolumeButton from '../top-overview-button/VolumeButton.svelte';
	import GameSpeedButton from '../top-overview-button/GameSpeedButton.svelte';
	import IconImage from '../icon-image/IconImage.svelte';
	import Text from '../text/Text.svelte';
	import { toShortNumberString } from '#lib/utils/number-helper.ts';
	import type { IconImageType, ResourceData } from '../types.js';

	interface Props {
		resourceData: ResourceData;
		population: number;
		stardate: string | number;
		isRunning: boolean;
		onExitGame?: () => void;
	}

	let { resourceData, population, stardate, isRunning, onExitGame }: Props = $props();

	type Item = { type: IconImageType; amount: string; perTurn?: number; color?: string };

	const items = $derived<Item[]>([
		{ type: 'population', amount: String(population ?? 0) },
		...(['research', 'energy', 'food', 'ore', 'iridium'] as const).map((type) => ({
			type,
			amount: toShortNumberString(resourceData.total[type] ?? 0),
			perTurn: resourceData.perTurn[type],
			color: type === 'food' ? resourceData.colors?.food : undefined
		}))
	]);
</script>

<div
	class="flex h-12 w-full items-center gap-2 border-b border-cyan-500/30 bg-[#1B1F25]/95 pl-2"
	data-testid="top-overview-compact"
>
	<div class="flex shrink-0 flex-col leading-none" title="Stardate">
		<Text class="text-xs text-slate-400">Stardate</Text>
		<Text class="text-sm text-slate-300">{stardate}</Text>
	</div>

	<div
		class="flex min-w-0 flex-1 items-center gap-3 overflow-x-auto overscroll-x-contain [scrollbar-width:none]"
	>
		{#each items as item (item.type)}
			<div class="flex shrink-0 items-center gap-1" title={item.type}>
				<IconImage type={item.type} size={20} altText={item.type} />
				<Text fontFamily="'Azeret Mono', monospace" class="text-sm font-semibold text-white">
					{item.amount}
				</Text>
				{#if item.perTurn}
					<Text
						fontFamily="'Azeret Mono', monospace"
						class="text-xs font-semibold"
						style="color: {item.color || '#FFF'}"
					>
						{item.perTurn > 0 ? '+' : ''}{toShortNumberString(item.perTurn)}
					</Text>
				{/if}
			</div>
		{/each}
	</div>

	<span
		class="shrink-0 text-xs {isRunning ? 'text-emerald-500' : 'text-red-500'}"
		title={isRunning ? 'Running' : 'Paused'}
		aria-label={isRunning ? 'Game running' : 'Game paused'}
		role="status"
	>
		{isRunning ? '●' : '⏸'}
	</span>

	<div class="flex shrink-0 items-center">
		<VolumeButton compact />
		<GameSpeedButton compact />
		{#if onExitGame}
			<TopOverviewButton onclick={onExitGame} title="Exit Game" wide>
				<IconImage type="exit" size={24} altText="Exit Game" />
			</TopOverviewButton>
		{/if}
	</div>
</div>
