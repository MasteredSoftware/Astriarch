<script lang="ts">
	import * as Select from '#lib/components/ui/select/index.ts';
	import ChipButton from './chip-button/ChipButton.svelte';
	import type { PlanetData, ClientPlanet } from 'astriarch-engine';

	interface Props {
		planets: (PlanetData | ClientPlanet)[];
		selectedPlanetId: number | null;
		onSelectPlanet: (planetId: number) => void;
		disabled?: boolean;
		/**
		 * header: the planet name is the dropdown, in the headline style. The ← B / N → chips are
		 * hidden in compact layouts (their B/N hotkeys stay registered) to keep the header one row.
		 */
		variant?: 'default' | 'header';
	}

	let {
		planets,
		selectedPlanetId,
		onSelectPlanet,
		disabled = false,
		variant = 'default'
	}: Props = $props();

	const stepClass = $derived(variant === 'header' ? 'h-8 touch:h-11' : 'h-8');
	// On the wrapper: ChipButton's scoped display rule would win over a utility on the chip itself
	const stepWrapperClass = $derived(variant === 'header' ? 'contents compact:hidden' : 'contents');
	const triggerClass = $derived(
		variant === 'header'
			? 'font-orbitron touch:h-11 compact:px-1.5 compact:gap-0.5 compact:[&_svg]:size-3 min-w-[40px] gap-1 border-slate-600/60 bg-slate-800/60 px-2 text-base font-bold text-astriarch-primary hover:bg-slate-700'
			: 'font-orbitron min-w-[40px] border-slate-600 bg-slate-700 text-xs text-white hover:bg-slate-600'
	);

	const CONTEXT = 'planet-selector';

	// Derived values
	let selectedPlanet = $derived(planets.find((p) => p.id === selectedPlanetId));
	let selectedIndex = $derived(planets.findIndex((p) => p.id === selectedPlanetId));
	let canNavigate = $derived(planets.length > 1 && !disabled);

	function selectNext() {
		if (!canNavigate) return;

		const currentIndex = selectedIndex;
		const nextIndex = currentIndex >= planets.length - 1 ? 0 : currentIndex + 1;
		const nextPlanet = planets[nextIndex];

		if (nextPlanet) {
			onSelectPlanet(nextPlanet.id);
		}
	}

	function selectPrevious() {
		if (!canNavigate) return;

		const currentIndex = selectedIndex;
		const prevIndex = currentIndex <= 0 ? planets.length - 1 : currentIndex - 1;
		const prevPlanet = planets[prevIndex];

		if (prevPlanet) {
			onSelectPlanet(prevPlanet.id);
		}
	}
</script>

<div class="flex items-center gap-2">
	<!-- Previous Button (B) -->
	<span class={stepWrapperClass}>
		<ChipButton
			class={stepClass}
			onclick={selectPrevious}
			hotkey="b"
			hotkeyContext={CONTEXT}
			disabled={!canNavigate}
			title="Previous planet (B)"
		>
			<span class="text-cyan-400">←</span>
			<span class="font-orbitron">B</span>
		</ChipButton>
	</span>

	<!-- Planet Selector Dropdown -->
	<Select.Root
		type="single"
		value={selectedPlanetId?.toString()}
		onValueChange={(value) => {
			if (value) {
				onSelectPlanet(parseInt(value));
			}
		}}
		disabled={disabled || planets.length === 0}
	>
		<Select.Trigger class={triggerClass}>
			{selectedPlanet?.name || 'Select planet'}
		</Select.Trigger>
		<Select.Content class="font-orbitron border-slate-600 bg-slate-800">
			{#each planets as planet (planet.id)}
				<Select.Item
					value={planet.id.toString()}
					class="text-xs text-white hover:bg-slate-700 focus:bg-slate-700"
				>
					{planet.name}
				</Select.Item>
			{/each}
		</Select.Content>
	</Select.Root>

	<!-- Next Button (N) -->
	<span class={stepWrapperClass}>
		<ChipButton
			class={stepClass}
			onclick={selectNext}
			hotkey="n"
			hotkeyContext={CONTEXT}
			disabled={!canNavigate}
			title="Next planet (N)"
		>
			<span class="font-orbitron">N</span>
			<span class="text-cyan-400">→</span>
		</ChipButton>
	</span>
</div>
