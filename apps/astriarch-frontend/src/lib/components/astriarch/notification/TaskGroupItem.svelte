<script lang="ts">
	import { TaskNotificationType } from 'astriarch-engine';
	import { gameActions, selectedPlanetId } from '#lib/stores/gameStore.ts';
	import { nextTaskPlanetId, type TaskNotificationGroup } from './taskNotificationList.ts';
	import IconButton from '../icon-button/IconButton.svelte';
	import RowButton from '../row-button/RowButton.svelte';

	interface Props {
		group: TaskNotificationGroup;
		/** Icon only, as a 44px button with a planet count: tapping steps through the planets */
		compact?: boolean;
	}

	let { group, compact = false }: Props = $props();

	let expanded = $state(false);

	const isGroup = $derived(group.tasks.length > 1);

	// Close the list when the group drops to one planet, so it does not reopen by itself
	// when a second planet joins.
	$effect(() => {
		if (!isGroup) expanded = false;
	});
	const first = $derived(group.tasks[0]);
	const color = $derived(getTaskNotificationColor(group.type));
	const label = $derived(getShortTaskLabel(group.type));
	const planetIds = $derived(group.tasks.map((t) => t.planetId).join(','));
	const title = $derived(
		isGroup
			? `${label}: ${group.tasks.map((t) => t.planetName).join(', ')}. Click to go to the next planet.`
			: (first?.message ?? label)
	);

	// One planet: select it. Several: step to the next one after the selected planet.
	function handleClick() {
		const planetId = nextTaskPlanetId(group, $selectedPlanetId);
		if (planetId !== null) gameActions.selectPlanet(planetId);
	}

	function getTaskNotificationColor(type: TaskNotificationType): string {
		switch (type) {
			case TaskNotificationType.BuildQueueEmpty:
				return '#4ADE80'; // green-400
			case TaskNotificationType.InsufficientFood:
				return '#F87171'; // red-400
			case TaskNotificationType.CitizensProtesting:
				return '#FCD34D'; // yellow-300
			default:
				return '#60A5FA'; // blue-400
		}
	}

	function getTaskNotificationIcon(type: TaskNotificationType): string {
		switch (type) {
			case TaskNotificationType.BuildQueueEmpty:
				return '🏗️';
			case TaskNotificationType.InsufficientFood:
				return '🍽️';
			case TaskNotificationType.CitizensProtesting:
				return '✊';
			default:
				return '⚠️';
		}
	}

	function getShortTaskLabel(type: TaskNotificationType): string {
		switch (type) {
			case TaskNotificationType.BuildQueueEmpty:
				return 'Build Queue Empty';
			case TaskNotificationType.InsufficientFood:
				return 'Food Shortage';
			case TaskNotificationType.CitizensProtesting:
				return 'Citizens Protesting';
			default:
				return 'Task';
		}
	}
</script>

{#if compact}
	<button
		type="button"
		data-testid="task-group-next"
		data-task-type={group.type}
		data-planet-ids={planetIds}
		class="task-group relative flex h-11 w-11 items-center justify-center rounded-lg border bg-black/70 text-lg backdrop-blur-sm"
		style="border-color: {color}80;"
		{title}
		aria-label={isGroup
			? `${label}: ${group.tasks.length} planets`
			: `${label}: ${first?.planetName}`}
		onclick={handleClick}
	>
		<span aria-hidden="true">{getTaskNotificationIcon(group.type)}</span>
		{#if isGroup}
			<span
				class="absolute -top-1.5 -right-1.5 min-w-5 rounded-full px-1 text-center text-[11px] leading-5 font-semibold text-black"
				style="background-color: {color};"
				aria-hidden="true">{group.tasks.length}</span
			>
		{/if}
	</button>
{:else}
	<div
		data-testid="task-group"
		data-task-type={group.type}
		data-planet-ids={planetIds}
		class="task-group relative w-[220px] rounded-lg border border-gray-600/50 bg-black/40 backdrop-blur-sm transition-colors duration-300 hover:border-cyan-400/50 hover:bg-black/60"
	>
		<!-- Glowing border effect -->
		<div
			class="pointer-events-none absolute inset-0 rounded-lg opacity-20 blur-sm"
			style="background: linear-gradient(45deg, {color}, transparent);"
		></div>

		<div class="relative flex items-stretch">
			<RowButton
				data-testid="task-group-next"
				class="flex min-w-0 flex-1 items-center gap-2 p-2"
				{title}
				onclick={handleClick}
			>
				<span
					class="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-xs"
					style="background-color: {color}20; color: {color};"
				>
					{getTaskNotificationIcon(group.type)}
				</span>
				<span class="min-w-0 flex-1">
					<span class="block truncate text-xs font-medium" style="color: {color};">{label}</span>
					<span class="block truncate text-xs text-gray-300">
						{#if isGroup}
							{group.tasks.length} planets
						{:else}
							{first?.planetName}
						{/if}
					</span>
				</span>
			</RowButton>

			{#if isGroup}
				<IconButton
					data-testid="task-group-toggle"
					class="w-7 border-l border-gray-600/50"
					aria-expanded={expanded}
					label={expanded ? `Hide ${label} planets` : `Show ${label} planets`}
					onclick={() => (expanded = !expanded)}
				>
					{expanded ? '▴' : '▾'}
				</IconButton>
			{/if}
		</div>

		{#if isGroup && expanded}
			<ul class="relative max-h-40 overflow-y-auto border-t border-gray-600/50 py-1">
				{#each group.tasks as task (task.planetId)}
					<li>
						<RowButton
							data-testid="task-item"
							data-task-type={task.type}
							data-planet-id={task.planetId}
							class="block truncate px-3 py-0.5 text-xs text-gray-300"
							selected={task.planetId === $selectedPlanetId}
							title={task.message}
							onclick={() => gameActions.selectPlanet(task.planetId)}
						>
							{task.planetName}
						</RowButton>
					</li>
				{/each}
			</ul>
		{/if}

		<!-- Subtle scan line effect -->
		<div
			class="scan-line pointer-events-none absolute top-0 right-0 left-0 h-px bg-gradient-to-r from-transparent via-cyan-400/30 to-transparent"
		></div>
	</div>
{/if}

<style>
	.task-group {
		box-shadow:
			0 2px 8px rgba(0, 0, 0, 0.3),
			inset 0 1px 0 rgba(255, 255, 255, 0.1);
	}

	/*
	 * Pulse twice when the card appears, then rest (hidden). Looping forever made
	 * the browser composite every frame behind the blurred cards: ~65% of a core
	 * in Firefox and ~32% in Chromium at idle (see performance_improvements_plan.md).
	 */
	.scan-line {
		opacity: 0;
		animation: scan 3s ease-in-out 2;
	}

	@keyframes scan {
		0%,
		100% {
			opacity: 0;
		}
		50% {
			opacity: 1;
		}
	}

	/* Loop only while the card is hovered */
	.task-group:hover .scan-line {
		animation: scan 1s ease-in-out infinite;
	}
</style>
