<script lang="ts">
	import { clientGameModel } from '#lib/stores/gameStore.ts';
	import { derived } from 'svelte/store';
	import TaskGroupItem from './TaskGroupItem.svelte';
	import { groupTaskNotifications } from './taskNotificationList.ts';

	// One entry per task type, so the panel never grows past one row per type (issue #115)
	const taskGroups = derived(clientGameModel, ($clientGameModel) =>
		groupTaskNotifications($clientGameModel?.taskNotifications)
	);
</script>

<!-- Persistent Task Notifications Panel -->
{#if $taskGroups.length > 0}
	<div class="space-y-2" data-testid="task-notification-panel">
		{#each $taskGroups as group (group.type)}
			<TaskGroupItem {group} />
		{/each}
	</div>
{/if}
