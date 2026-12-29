<script lang="ts">
	/**
	 * The panels that float over the galaxy canvas: the selected planet's card, the task
	 * notifications and the event log.
	 *
	 * Full layouts keep the original corners. Compact layouts (phones, small tablets) have
	 * room for one row along the top and one along the bottom, so nothing stacks over the
	 * map: the planet card folds to a 44px chip, the tasks become 44px icon buttons, and
	 * the event log spans the bottom, collapsed.
	 */
	import { selectedPlanet } from '#lib/stores/gameStore.ts';
	import { layout } from '#lib/stores/layoutStore.ts';
	import EventLog from '#lib/components/astriarch/notification/EventLog.svelte';
	import TaskNotificationPanel from '#lib/components/astriarch/notification/TaskNotificationPanel.svelte';
	import PlanetInfoPanel from '#lib/components/game-views/PlanetInfoPanel.svelte';

	interface Props {
		/** Portrait: the view panel covers the canvas's bottom half, so the bottom row sits above it. */
		portrait?: boolean;
	}

	let { portrait = false }: Props = $props();

	let planetCardOpen = $state(false);
</script>

{#if $layout.compact}
	<!-- Top row: planet chip on the left, task buttons on the right. It ends above the
	     collapsed event log, so the opened card can't run under it. The row itself lets
	     taps through to the map; only its panels catch them. -->
	<div
		class="pointer-events-none absolute top-2 right-2 left-2 z-20 flex items-start gap-2"
		style:bottom={portrait ? 'calc(50% + 7.5rem)' : '6.5rem'}
		data-testid="canvas-overlays-compact"
	>
		{#if $selectedPlanet}
			<div
				class="pointer-events-auto flex max-h-full max-w-56 min-w-0 flex-col overflow-hidden rounded-lg border border-cyan-500/30 bg-black/80 backdrop-blur-sm"
			>
				<button
					type="button"
					data-testid="planet-card-toggle"
					class="flex min-h-11 w-full items-center gap-2 px-3 text-left font-['Orbitron'] text-sm text-cyan-300"
					aria-expanded={planetCardOpen}
					onclick={() => (planetCardOpen = !planetCardOpen)}
				>
					<span class="min-w-0 flex-1 truncate">{$selectedPlanet.name}</span>
					<span aria-hidden="true" class="text-xs">{planetCardOpen ? '▴' : '▾'}</span>
				</button>
				{#if planetCardOpen}
					<div class="min-h-0 overflow-y-auto border-t border-cyan-500/30">
						<PlanetInfoPanel />
					</div>
				{/if}
			</div>
		{/if}

		<div class="pointer-events-auto ml-auto">
			<TaskNotificationPanel compact />
		</div>
	</div>

	<!-- Bottom row: the event log across the canvas -->
	<div
		class="absolute right-2 left-2 z-20"
		style:bottom={portrait ? 'calc(50% + 1.5rem)' : '0.5rem'}
	>
		<EventLog defaultCollapsed />
	</div>
{:else}
	<!-- Info Panel - Top Left -->
	<div
		class="absolute top-4 left-4 z-20 max-h-80 max-w-48 overflow-y-auto rounded-lg border border-cyan-500/30 bg-black/80 backdrop-blur-sm"
	>
		<PlanetInfoPanel />
	</div>

	<!-- Task Notifications Panel - Top Right of canvas (not overlapping sidebar) -->
	<div class="absolute top-4 right-4 z-20">
		<TaskNotificationPanel />
	</div>

	{#if portrait}
		<!-- Event Log - just above the bottom-half view panel -->
		<div class="absolute left-4 z-20 max-w-[calc(100%-2rem)]" style="bottom: calc(50% + 1.5rem);">
			<!-- Collapsed by default: the canvas is only half the screen here -->
			<EventLog defaultCollapsed />
		</div>
	{:else}
		<!-- Event Log - Bottom Left of canvas -->
		<div class="absolute bottom-4 left-4 z-20 max-w-[calc(100%-2rem)]">
			<EventLog />
		</div>
	{/if}
{/if}
