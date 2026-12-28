<script lang="ts">
	import { clientGameModel } from '#lib/stores/gameStore.ts';
	import { derived } from 'svelte/store';
	import TaskGroupItem from './TaskGroupItem.svelte';
	import { groupTaskNotifications } from './taskNotificationList.ts';

	interface Props {
		/** One 44px icon button per task type, in a row (compact layouts) */
		compact?: boolean;
	}

	let { compact = false }: Props = $props();

	// One entry per task type, so the panel never grows past one row per type (issue #115)
	const taskGroups = derived(clientGameModel, ($clientGameModel) =>
		groupTaskNotifications($clientGameModel?.taskNotifications)
	);
</script>

<!-- Persistent Task Notifications Panel -->
{#if $taskGroups.length > 0}
	<div class={compact ? 'flex gap-2' : 'space-y-2'} data-testid="task-notification-panel">
		{#each $taskGroups as group (group.type)}
			<TaskGroupItem {group} {compact} />
		{/each}
	</div>
{/if}
