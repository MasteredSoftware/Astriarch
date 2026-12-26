<script lang="ts">
	import { tick } from 'svelte';
	import { browser } from '$app/env';
	import {
		activityLog,
		activityStore,
		hasBattleReport,
		type ActivityLogEntry
	} from '#lib/stores/activityStore.ts';
	import { gameActions } from '#lib/stores/gameStore.ts';
	import { navigationActions } from '#lib/stores/navigationStore.ts';
	import ChipButton from '../chip-button/ChipButton.svelte';
	import IconButton from '../icon-button/IconButton.svelte';
	import RowButton from '../row-button/RowButton.svelte';
	import {
		countAddedSince,
		formatClockTime,
		isUrgentEntry,
		recentEntries,
		splitOnPlanetName
	} from './eventLog.ts';

	/**
	 * In-game event log (issue #115): a small scrolling list of recent events in place of the
	 * stacked toasts. Same data as the Activity view, which it links to.
	 */

	const COLLAPSED_KEY = 'astriarch.eventLog.collapsed';
	const PINNED_SLACK_PX = 4;

	interface Props {
		/** Start collapsed unless the player has opened or closed the log before. */
		defaultCollapsed?: boolean;
	}

	let { defaultCollapsed = false }: Props = $props();

	function initialCollapsed(): boolean {
		const stored = browser ? localStorage.getItem(COLLAPSED_KEY) : null;
		return stored === null ? defaultCollapsed : stored === '1';
	}

	let collapsed = $state(initialCollapsed());
	let scroller = $state<HTMLElement | undefined>();
	// True while the list is scrolled to the bottom: new entries then keep it there.
	let pinned = $state(true);
	let unseen = $state(0);

	const entries = $derived(recentEntries($activityLog));
	const newest = $derived(entries.at(-1));

	// Only entries that arrive while the log is showing flash: not those from before it mounted
	// (e.g. on a view switch), nor older ones redrawn when it is expanded or collapsed.
	let flashSince = $state(Date.now());
	let previousNewestId: string | undefined;

	// Runs when the newest entry changes (a new event), not on a timer.
	$effect(() => {
		const id = newest?.id;
		if (id === previousNewestId) return;
		const added = countAddedSince(entries, previousNewestId);
		previousNewestId = id;
		if (pinned) {
			void tick().then(scrollToBottom);
		} else {
			unseen += added;
		}
	});

	// Re-expanding mounts a fresh list scrolled to the top: put it back at the bottom.
	$effect(() => {
		if (!collapsed && scroller) {
			pinned = true;
			unseen = 0;
			scrollToBottom();
		}
	});

	function scrollToBottom() {
		if (scroller) scroller.scrollTop = scroller.scrollHeight;
	}

	function handleScroll() {
		if (!scroller) return;
		pinned = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - PINNED_SLACK_PX;
		if (pinned) unseen = 0;
	}

	function jumpToNewest() {
		unseen = 0;
		pinned = true;
		scrollToBottom();
	}

	function toggleCollapsed() {
		collapsed = !collapsed;
		flashSince = Date.now();
		if (browser) localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0');
	}

	function handleEntryClick(entry: ActivityLogEntry) {
		if (entry.planetId !== undefined) {
			gameActions.selectPlanet(entry.planetId);
		}
		if (hasBattleReport(entry)) {
			// A battle: also open its report in the Activity view (#125)
			activityStore.focusActivity(entry.id);
			navigationActions.setView('activity');
		} else if (entry.planetId === undefined && entry.type === 'chat') {
			navigationActions.setView('activity');
		}
	}

	function isClickable(entry: ActivityLogEntry): boolean {
		return entry.planetId !== undefined || entry.type === 'chat' || hasBattleReport(entry);
	}

	function entryColor(type: ActivityLogEntry['type']): string {
		switch (type) {
			case 'error':
			case 'battle':
				return '#F87171'; // red-400
			case 'warning':
				return '#FCD34D'; // yellow-300
			case 'success':
				return '#4ADE80'; // green-400
			case 'research':
				return '#A78BFA'; // violet-400
			case 'construction':
				return '#FB923C'; // orange-400
			case 'planet':
				return '#A3E635'; // lime-400
			case 'chat':
				return '#9CA3AF'; // gray-400
			default:
				return '#67E8F9'; // cyan-300
		}
	}

	function entryIcon(type: ActivityLogEntry['type']): string {
		switch (type) {
			case 'error':
			case 'warning':
				return '⚠';
			case 'battle':
				return '⚔';
			case 'research':
				return '🔬';
			case 'construction':
				return '🏗';
			case 'planet':
				return '🌍';
			case 'fleet':
				return '🚀';
			case 'chat':
				return '💬';
			case 'success':
				return '✓';
			default:
				return '•';
		}
	}
</script>

{#snippet entryLine(entry: ActivityLogEntry)}
	{@const mention = splitOnPlanetName(entry.message, entry.planetName)}
	<!-- Fixed-width time and icon columns, so every message starts at the same x
	     whatever the digits or the emoji's glyph width -->
	<span class="inline-block w-[5ch] font-['Azeret_Mono',monospace] text-[10px] text-gray-500"
		>{formatClockTime(entry.timestamp)}</span
	><span
		class="mr-1 inline-block w-5 text-center"
		style="color: {entryColor(entry.type)};"
		aria-hidden="true">{entryIcon(entry.type)}</span
	>
	{#if mention}
		<span class="text-gray-200">{mention.before}</span><span
			class="text-cyan-300 underline-offset-2 group-hover:underline">{mention.planet}</span
		><span class="text-gray-200">{mention.after}</span>
	{:else}
		<span class="text-gray-200">{entry.message}</span>
	{/if}
{/snippet}

{#if entries.length > 0}
	<div
		data-testid="event-log"
		class="event-log w-80 max-w-full rounded-lg border border-cyan-500/30 bg-black/75 text-xs"
	>
		<div class="flex items-center gap-2 border-b border-cyan-500/20 px-2 py-1">
			<span class="font-['Orbitron'] text-[10px] tracking-[1px] text-cyan-400 uppercase"
				>Events</span
			>
			<ChipButton
				variant="ghost"
				size="xs"
				class="ml-auto"
				onclick={() => navigationActions.setView('activity')}
			>
				See all ›
			</ChipButton>
			<IconButton
				data-testid="event-log-toggle"
				size="xs"
				aria-expanded={!collapsed}
				label={collapsed ? 'Show event log' : 'Hide event log'}
				onclick={toggleCollapsed}
			>
				{collapsed ? '▴' : '▾'}
			</IconButton>
		</div>

		{#if collapsed}
			{#if newest}
				<!-- Collapsed: the newest entry only. Keyed on its id so a new entry mounts a fresh
				     button, which (re)starts the flash for battles and errors. -->
				<div aria-live="polite">
					{#key newest.id}
						<div class:flash={isUrgentEntry(newest) && newest.timestamp >= flashSince}>
							<RowButton
								data-testid="event-log-entry"
								data-planet-id={newest.planetId}
								class="group block truncate px-2 py-1 leading-5"
								disabled={!isClickable(newest)}
								title={newest.message}
								onclick={() => handleEntryClick(newest)}
							>
								{@render entryLine(newest)}
							</RowButton>
						</div>
					{/key}
				</div>
			{/if}
		{:else}
			<div class="relative">
				<ul
					bind:this={scroller}
					onscroll={handleScroll}
					class="max-h-28 overflow-y-auto py-0.5"
					aria-live="polite"
				>
					{#each entries as entry (entry.id)}
						<li class:flash={isUrgentEntry(entry) && entry.timestamp >= flashSince}>
							<RowButton
								data-testid="event-log-entry"
								data-planet-id={entry.planetId}
								class="group block truncate px-2 leading-5"
								disabled={!isClickable(entry)}
								title={entry.message}
								onclick={() => handleEntryClick(entry)}
							>
								{@render entryLine(entry)}
							</RowButton>
						</li>
					{/each}
				</ul>

				{#if unseen > 0}
					<ChipButton
						data-testid="event-log-new"
						variant="accent"
						size="xs"
						pill
						class="absolute right-2 bottom-1"
						onclick={jumpToNewest}
					>
						↓ {unseen} new
					</ChipButton>
				{/if}
			</div>
		{/if}
	</div>
{/if}

<style>
	/* Runs once as an urgent entry arrives, then rests: no looping animation at idle. */
	.flash {
		animation: flash 1.2s ease-out 2;
	}

	@keyframes flash {
		0% {
			background-color: rgba(248, 113, 113, 0.35);
		}
		100% {
			background-color: transparent;
		}
	}
</style>
