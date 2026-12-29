<script lang="ts">
	// The Planets view header: one row at every size (docs/plan_mobile_responsive.md, R1).
	// Pictures and counts instead of text: the planet's image for its type, a population count,
	// and one Improvements button whose popover lists each built improvement with Demolish.
	// Text labels show next to the icons only when `showLabels` (the full header) is on.
	import { Popover } from 'bits-ui';
	import {
		GameTools,
		PlanetImprovementType,
		type ClientPlanet,
		type PlanetData
	} from 'astriarch-engine';
	import PlanetSelector from '../PlanetSelector.svelte';
	import { planetImageUrl } from '#lib/utils/planetImages.ts';
	import {
		builtImprovementSummaries,
		improvementsLabel,
		type ImprovementIcon
	} from './planetHeader.ts';
	import populationIcon from '#lib/assets/icons/population.svg';
	import farmIcon from '#lib/assets/icons/farm.svg';
	import mineIcon from '#lib/assets/icons/mine.svg';
	import factoryIcon from '#lib/assets/icons/factory.svg';
	import colonyIcon from '#lib/assets/icons/colony.svg';

	interface Props {
		planet: PlanetData;
		planets: (PlanetData | ClientPlanet)[];
		onSelectPlanet: (planetId: number) => void;
		/** Text labels next to the icons (the full desktop header). */
		showLabels: boolean;
		canDemolish: (type: PlanetImprovementType) => boolean;
		onDemolish: (type: PlanetImprovementType) => void;
	}

	let { planet, planets, onSelectPlanet, showLabels, canDemolish, onDemolish }: Props = $props();

	const ICONS: Record<ImprovementIcon, string> = {
		farm: farmIcon,
		mine: mineIcon,
		factory: factoryIcon,
		colony: colonyIcon
	};

	let popoverOpen = $state(false);

	const typeName = $derived(GameTools.planetTypeToFriendlyName(planet.type));
	const population = $derived(planet.population?.length ?? 0);
	// Same figure the header has always shown: the improvement slots plus one per colony
	const maxPopulation = $derived(
		planet.maxImprovements + (planet.builtImprovements?.[PlanetImprovementType.Colony] ?? 0)
	);
	const improvements = $derived(builtImprovementSummaries(planet.builtImprovements));
	const improvementsText = $derived(improvementsLabel(improvements));

	function demolish(type: PlanetImprovementType) {
		popoverOpen = false;
		onDemolish(type);
	}
</script>

<!-- The improvement icons are grey line art; as a CSS mask they take the tint of currentColor.
     The url is quoted: Vite inlines small SVGs as data: URIs, which break an unquoted url(). -->
{#snippet improvementIcon(icon: ImprovementIcon, size: string)}
	<span
		class="improvement-icon {size} shrink-0"
		style={`--icon: url("${ICONS[icon]}")`}
		aria-hidden="true"
	></span>
{/snippet}

<div
	id="selected-planet-header"
	class="compact:gap-x-1.5 flex flex-wrap items-center gap-x-3 gap-y-2"
	data-testid="planet-header"
>
	<div class="compact:gap-1.5 flex min-w-0 items-center gap-2">
		<img
			src={planetImageUrl(planet.type)}
			alt="{typeName} planet"
			title={typeName}
			class="compact:h-7 compact:w-7 h-8 w-8 shrink-0 rounded-full object-cover"
			data-testid="planet-header-type"
		/>
		{#if planets.length > 1}
			<PlanetSelector variant="header" {planets} selectedPlanetId={planet.id} {onSelectPlanet} />
		{:else}
			<h2 class="text-astriarch-headline-24 text-astriarch-primary leading-none">{planet.name}</h2>
		{/if}
		{#if showLabels}
			<span class="text-astriarch-body-14 text-astriarch-ui-light-grey">{typeName}</span>
		{/if}
	</div>

	<div
		class="text-astriarch-ui-white compact:gap-0.5 compact:text-xs flex items-center gap-1 text-sm whitespace-nowrap"
		title="Population {population} of {maxPopulation}"
		data-testid="planet-header-population"
	>
		<img src={populationIcon} alt="" class="compact:h-4 compact:w-4 h-5 w-5" />
		<span class="sr-only">Population</span>
		{#if showLabels}<span class="text-xs text-slate-400" aria-hidden="true">Pop</span>{/if}
		<span>{population}/{maxPopulation}</span>
	</div>

	{#if improvements.length === 0}
		<span class="text-xs text-slate-500" data-testid="planet-header-improvements"
			>No improvements</span
		>
	{:else}
		<Popover.Root bind:open={popoverOpen}>
			<Popover.Trigger
				class="touch:min-h-11 compact:gap-1.5 compact:px-1.5 flex min-h-8 cursor-pointer items-center gap-2 rounded border border-slate-600/50 bg-slate-800/40 px-2 text-sm text-white hover:border-cyan-500/50 hover:bg-slate-700/50 focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none"
				aria-label={improvementsText}
				title={improvementsText}
				data-testid="planet-header-improvements"
			>
				{#each improvements as improvement (improvement.type)}
					<span class="compact:gap-0.5 flex items-center gap-1 {improvement.tintClass}">
						{@render improvementIcon(improvement.icon, 'compact:h-4 compact:w-4 h-5 w-5')}
						{#if showLabels}<span class="text-xs text-slate-300">{improvement.name}</span>{/if}
						<span class="text-white">{improvement.count}</span>
					</span>
				{/each}
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Content
					sideOffset={6}
					align="start"
					collisionPadding={8}
					class="z-[160] w-64 rounded border border-cyan-500/40 bg-slate-900/95 p-2 shadow-lg shadow-black/50 backdrop-blur-sm"
					data-testid="planet-header-improvements-popover"
				>
					<div class="text-astriarch-caption-12-semibold text-astriarch-ui-light-grey mb-1 px-1">
						Improvements on {planet.name}
					</div>
					<ul class="space-y-1">
						{#each improvements as improvement (improvement.type)}
							<li class="flex items-center gap-2 rounded bg-slate-800/50 px-2 py-1">
								<span class={improvement.tintClass}>
									{@render improvementIcon(improvement.icon, 'h-6 w-6')}
								</span>
								<span class="flex-1 text-sm text-white">
									{improvement.name}
									<span class="text-slate-400">×{improvement.count}</span>
								</span>
								<button
									type="button"
									class="touch:min-h-11 min-h-8 cursor-pointer rounded border border-red-500/50 px-2 text-xs text-red-300 hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-40"
									disabled={!canDemolish(improvement.type)}
									title={canDemolish(improvement.type)
										? undefined
										: 'Every one is already queued for demolition'}
									onclick={() => demolish(improvement.type)}
									aria-label="Demolish {improvement.name}"
								>
									Demolish
								</button>
							</li>
						{/each}
					</ul>
				</Popover.Content>
			</Popover.Portal>
		</Popover.Root>
	{/if}
</div>

<style>
	.improvement-icon {
		display: inline-block;
		background-color: currentColor;
		-webkit-mask: var(--icon) center / contain no-repeat;
		mask: var(--icon) center / contain no-repeat;
	}
</style>
