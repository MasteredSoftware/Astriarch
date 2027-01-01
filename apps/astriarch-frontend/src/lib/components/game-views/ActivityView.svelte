<script lang="ts">
	import { Button, ChipButton } from '#lib/components/astriarch/index.ts';
	import TabController from '#lib/components/astriarch/tab-controller/TabController.svelte';
	import { multiplayerGameStore } from '#lib/stores/multiplayerGameStore.ts';
	import { layoutMode } from '#lib/stores/layoutStore.ts';
	import {
		activityLog,
		importantActivities,
		combatActivities,
		activityStore,
		focusedActivityId,
		hasBattleReport
	} from '#lib/stores/activityStore.ts';
	import { tick } from 'svelte';
	import { gameActions } from '#lib/stores/gameStore.ts';
	import type { ActivityLogEntry } from '#lib/stores/activityStore.ts';
	import { Fleet, GameTools } from 'astriarch-engine';
	import type { StarshipData } from 'astriarch-engine';
	import { webSocketService } from '#lib/services/websocket.ts';
	import { scrollTopToPlace, entryIntersectsView } from '#lib/utils/listScroll.ts';

	// State for tab selection and UI
	let currentTabIndex = $state(0); // Track the current tab index
	let chatMessage = $state('');
	let expandedActivity = $state<string | null>(null);
	let chatScrollContainer: HTMLDivElement;
	let activityListContainer = $state<HTMLDivElement | undefined>();

	// Get chat messages from multiplayer store
	const { chatMessages } = multiplayerGameStore;

	// Define tabs for the TabController with click handlers to track state
	const tabs = [
		{
			label: 'All',
			onclick: () => {
				currentTabIndex = 0;
			}
		},
		{
			label: 'Important',
			onclick: () => {
				currentTabIndex = 1;
			}
		},
		{
			label: 'Combat',
			onclick: () => {
				currentTabIndex = 2;
			}
		}
	];

	// Filter activities based on current tab
	const filteredActivities = $derived(
		(() => {
			switch (currentTabIndex) {
				case 1:
					return $importantActivities;
				case 2:
					return $combatActivities;
				default:
					return $activityLog;
			}
		})()
	);

	function toggleActivityExpansion(activityId: string) {
		expandedActivity = expandedActivity === activityId ? null : activityId;
	}

	// The expanded entry's offset from the list's visible top, kept only while the entry shows in
	// the list. New events are prepended above it, so the list re-places it at this offset after
	// each update and it stays put on screen. Off screen, no anchor: new events show at the top.
	// Plain (non-reactive): it is recorded on scroll, focus and expand, and read when the list
	// changes. Between those events only a list update can move the entry.
	let anchor: { id: string; offset: number } | null = null;

	function entryElement(id: string): Element | null | undefined {
		return activityListContainer?.querySelector(`[data-activity-id="${CSS.escape(id)}"]`);
	}

	function recordAnchor() {
		const list = activityListContainer;
		const el = expandedActivity ? entryElement(expandedActivity) : null;
		if (!list || !expandedActivity || !el) {
			anchor = null;
			return;
		}
		const rect = el.getBoundingClientRect();
		const offset = rect.top - list.getBoundingClientRect().top;
		// Off screen: let new events show at the top instead of pinning an entry nobody sees
		anchor = entryIntersectsView(offset, rect.height, list.clientHeight)
			? { id: expandedActivity, offset }
			: null;
	}

	// Keep the expanded entry where it is when the list changes (a new event, a tab switch).
	// Runs when the list changes, not on a timer. The scrollTop it sets fires onscroll, which
	// records the same offset again.
	$effect(() => {
		void filteredActivities;
		const list = activityListContainer;
		if (!list) return;
		void tick().then(() => {
			if (!anchor) return;
			const el = entryElement(anchor.id);
			if (!el) return;
			list.scrollTop = scrollTopToPlace(
				el.getBoundingClientRect().top,
				list.getBoundingClientRect().top,
				list.scrollTop,
				anchor.offset
			);
		});
	});

	// Open the entry another view asked for (a battle clicked in the event log, #125) and
	// scroll it into view. Battles show under every tab, so the current tab can stay.
	$effect(() => {
		const id = $focusedActivityId;
		if (!id || !activityListContainer) return;
		activityStore.clearFocus();
		expandedActivity = id;
		anchor = null;
		const list = activityListContainer;
		void tick().then(() => {
			// Scroll only the list (not its ancestors), report top at the list top
			const el = entryElement(id);
			if (el) {
				list.scrollTop = scrollTopToPlace(
					el.getBoundingClientRect().top,
					list.getBoundingClientRect().top,
					list.scrollTop,
					0
				);
			}
			recordAnchor();
		});
	});

	function handleActivityClick(activity: ActivityLogEntry) {
		// If the activity has planet information, select that planet
		if (activity.planetId !== undefined) {
			gameActions.selectPlanet(activity.planetId ?? null);
		}

		// Toggle expansion to show details
		toggleActivityExpansion(activity.id);
		anchor = null;
		void tick().then(recordAnchor);
	}

	function formatDetailedTimestamp(timestamp: number): string {
		const date = new Date(timestamp);
		return date.toLocaleTimeString() + ' on ' + date.toLocaleDateString();
	}

	function hasAdditionalInfo(activity: ActivityLogEntry): boolean {
		return !!(activity.planetName || activity.conflictData || activity.clientEvent);
	}

	function sendChatMessage() {
		if (chatMessage.trim()) {
			// Send chat message via WebSocket
			webSocketService.sendChatMessage(chatMessage.trim());

			chatMessage = '';
		}
	}

	function handleKeyPress(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			sendChatMessage();
		}
	}

	// Function to scroll chat to bottom
	function scrollChatToBottom() {
		if (chatScrollContainer) {
			chatScrollContainer.scrollTop = chatScrollContainer.scrollHeight;
		}
	}

	// Mark activities as read when they're viewed in this tab
	$effect(() => {
		if (filteredActivities.length > 0) {
			const unreadIds = filteredActivities.filter((a) => !a.read).map((a) => a.id);
			if (unreadIds.length > 0) {
				// Mark as read after a short delay to allow user to see them
				setTimeout(() => {
					activityStore.markAsRead(unreadIds);
				}, 1000);
			}
		}
	});

	// Auto-scroll chat to bottom when new messages arrive
	$effect(() => {
		if ($chatMessages.length > 0) {
			// Use setTimeout to ensure DOM has updated before scrolling
			setTimeout(() => {
				scrollChatToBottom();
			}, 0);
		}
	});

	function formatTimestamp(timestamp: number): string {
		const now = Date.now();
		const diff = now - timestamp;
		const minutes = Math.floor(diff / (1000 * 60));
		if (minutes < 1) return 'now';
		if (minutes < 60) return `${minutes}m ago`;
		const hours = Math.floor(minutes / 60);
		if (hours < 24) return `${hours}h ago`;
		return `${Math.floor(hours / 24)}d ago`;
	}

	function getNotificationIcon(type: string): string {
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
			case 'diplomacy':
				return '🤝';
			default:
				return '●';
		}
	}

	function getNotificationTypeLabel(type: string): string {
		switch (type) {
			case 'research':
				return 'RESEARCH';
			case 'construction':
				return 'CONSTRUCTION';
			case 'battle':
				return 'BATTLE';
			case 'planet':
				return 'PLANET';
			case 'fleet':
				return 'FLEET';
			case 'warning':
				return 'WARNING';
			case 'error':
				return 'ERROR';
			case 'success':
				return 'SUCCESS';
			case 'diplomacy':
				return 'DIPLOMACY';
			default:
				return 'INFO';
		}
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	function formatFleetStrength(fleet: any): number {
		if (!fleet) return 0;
		// Ship health is fractional after battles and repairs; at most 2 decimals, none if whole
		return Math.round(Fleet.determineFleetStrength(fleet) * 100) / 100;
	}

	function getShipTypeName(ship: StarshipData): string {
		const isCustom = Boolean(ship.customShipData);
		return GameTools.starShipTypeToFriendlyName(ship.type, isCustom);
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	function formatFleetComposition(fleet: any): string {
		if (!fleet || !fleet.starships || fleet.starships.length === 0) {
			return 'No ships';
		}

		const shipCounts: { [key: string]: number } = {};
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		fleet.starships.forEach((ship: any) => {
			const typeName = getShipTypeName(ship);
			shipCounts[typeName] = (shipCounts[typeName] || 0) + 1;
		});

		return Object.entries(shipCounts)
			.map(([type, count]) => `${count} ${type}${count > 1 ? 's' : ''}`)
			.join(', ');
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	function formatResearchBonus(boost: any): string {
		if (!boost) return '';
		const parts = [];
		if (boost.attack > 0) parts.push(`+${(boost.attack * 100).toFixed(0)}% Attack`);
		if (boost.defense > 0) parts.push(`+${(boost.defense * 100).toFixed(0)}% Defense`);
		return parts.length > 0 ? `, ${parts.join(', ')}` : '';
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	function formatResourcesLooted(resources: any): string {
		if (!resources) return 'No resources looted';

		const amounts = [];
		if (resources.food > 0) amounts.push(`${resources.food.toFixed(2)} Food`);
		if (resources.gold > 0) amounts.push(`${resources.gold.toFixed(2)} Gold`);
		if (resources.ore > 0) amounts.push(`${resources.ore.toFixed(2)} Ore`);
		if (resources.iridium > 0) amounts.push(`${resources.iridium.toFixed(2)} Iridium`);
		if (resources.research > 0) amounts.push(`${resources.research.toFixed(2)} Research`);

		return amounts.length > 0 ? `Resources looted: ${amounts.join(', ')}` : 'No resources looted';
	}
</script>

<div class="relative h-full w-full bg-gradient-to-b from-slate-900/50 to-black/90 backdrop-blur-sm">
	<!-- Background blur overlay -->
	<div class="absolute inset-0 bg-gradient-to-b from-white/10 to-slate-800/0 opacity-20"></div>

	<!-- Main content container -->
	<!-- Compact: feed and chat stack, and the whole view scrolls (the chat was off-screen) -->
	<div
		class="compact:flex-col compact:overflow-y-auto relative z-10 flex h-full {$layoutMode ===
		'landscape'
			? 'flex-col'
			: ''}"
	>
		<!-- Left Panel - Activity Feed -->
		<div class="compact:flex-none flex flex-1 flex-col">
			<!-- Header -->
			<div class="compact:p-4 compact:pb-2 p-8 pb-4">
				<h1
					class="compact:text-xl compact:leading-7 font-['Orbitron'] text-[32px] leading-[40px] font-bold tracking-[0.64px] text-white"
				>
					Activity Center
				</h1>
			</div>

			<!-- Tab Controller -->
			<div class="compact:px-4 mb-4 px-8">
				<TabController {tabs} size="md">
					<!-- Activity Feed Content -->
					<div class="flex-1 overflow-y-auto">
						<div
							bind:this={activityListContainer}
							onscroll={recordAnchor}
							class="max-h-[268px] space-y-2 overflow-y-auto pr-2"
						>
							{#each filteredActivities as activity (activity.id)}
								<div
									data-testid="activity-entry"
									data-activity-id={activity.id}
									class="w-full max-w-[950px] rounded-[4px] bg-[rgba(27,31,37,0.5)] p-4 {hasAdditionalInfo(
										activity
									)
										? 'cursor-pointer hover:bg-[rgba(27,31,37,0.7)]'
										: ''} transition-colors"
								>
									<!-- Main activity content -->
									<div
										onclick={() => handleActivityClick(activity)}
										role="button"
										tabindex="0"
										onkeypress={(e) => e.key === 'Enter' && handleActivityClick(activity)}
									>
										<!-- Header -->
										<div class="mb-1 flex items-center gap-2 text-[12px]">
											<div class="h-2.5 w-2.5 text-cyan-400">
												{getNotificationIcon(activity.type)}
											</div>
											<span class="font-['Orbitron'] font-semibold tracking-[0.5px] text-white/75">
												{getNotificationTypeLabel(activity.type)}
											</span>
											{#if activity.planetName}
												<span class="font-['Orbitron'] font-normal tracking-[0.5px] text-cyan-400">
													• {activity.planetName}
												</span>
											{/if}
											<span
												class="font-['Orbitron'] font-normal tracking-[3px] text-white/50 uppercase"
											>
												|
											</span>
											<span class="font-['Orbitron'] font-normal tracking-[0.5px] text-white/75">
												{formatTimestamp(activity.timestamp)}
											</span>
											{#if hasAdditionalInfo(activity)}
												<span class="ml-auto text-xs text-cyan-400">
													{expandedActivity === activity.id ? '▼' : '▶'}
												</span>
											{/if}
										</div>
										<!-- Content -->
										<div
											class="font-['Orbitron'] text-[14px] leading-[28px] font-normal tracking-[0.14px] text-white"
										>
											{activity.message}
										</div>
									</div>

									<!-- Expanded details -->
									{#if expandedActivity === activity.id && hasAdditionalInfo(activity)}
										<div class="mt-3 space-y-2 border-t border-cyan-500/20 pt-3">
											<!-- Detailed timestamp -->
											<div class="font-['Orbitron'] text-[12px] text-white/60">
												<strong>Time:</strong>
												{formatDetailedTimestamp(activity.timestamp)}
											</div>

											<!-- Planet details -->
											{#if activity.planetName && activity.planetId !== undefined}
												<div class="font-['Orbitron'] text-[12px] text-cyan-400">
													<strong>Planet:</strong>
													{activity.planetName} (ID: {activity.planetId})
													<ChipButton
														variant="accent"
														class="ml-2"
														onclick={(e) => {
															e.stopPropagation();
															if (activity.planetId !== undefined) {
																gameActions.selectPlanet(activity.planetId ?? null);
															}
														}}
													>
														View Planet
													</ChipButton>
												</div>
											{/if}

											<!-- Detailed battle information for combat notifications -->
											{#if activity.conflictData && hasBattleReport(activity)}
												{@const conflictData = activity.conflictData}
												<div
													class="space-y-3 rounded border border-red-500/30 bg-red-900/20 p-3 font-['Orbitron'] text-[12px] text-white/90"
												>
													<div class="text-[14px] font-bold text-red-400">BATTLE REPORT</div>

													<!-- Resources looted (if applicable) -->
													{#if conflictData.resourcesLooted}
														<div class="text-yellow-400">
															{formatResourcesLooted(conflictData.resourcesLooted)}
														</div>
													{/if}

													<!-- Attacking Fleet -->
													{#if conflictData.attackingFleet}
														<div class="border-l-2 border-red-500 pl-3">
															<div class="font-semibold text-red-300">
																Attacking Fleet (Strength: {formatFleetStrength(
																	conflictData.attackingFleet
																)})
																{#if conflictData.attackingFleetChances}
																	- Win Chance: {Math.round(conflictData.attackingFleetChances)}%
																{/if}
																{formatResearchBonus(conflictData.attackingFleetResearchBoost)}
															</div>
															<div class="mt-1 text-white/70">
																{formatFleetComposition(conflictData.attackingFleet)}
															</div>
														</div>
													{/if}

													<!-- Defending Fleet -->
													{#if conflictData.defendingFleet}
														<div class="border-l-2 border-blue-500 pl-3">
															<div class="font-semibold text-blue-300">
																Defending Fleet (Strength: {formatFleetStrength(
																	conflictData.defendingFleet
																)})
																{formatResearchBonus(conflictData.defendingFleetResearchBoost)}
															</div>
															<div class="mt-1 text-white/70">
																{formatFleetComposition(conflictData.defendingFleet)}
															</div>
														</div>
													{/if}

													<!-- Surviving Fleet -->
													{#if conflictData.winningFleet}
														<div class="border-l-2 border-green-500 pl-3">
															<div class="font-semibold text-green-300">Ships Remaining</div>
															<div class="mt-1 text-white/70">
																{formatFleetComposition(conflictData.winningFleet)}
															</div>
														</div>
													{:else}
														<div class="font-semibold text-red-400">All ships destroyed</div>
													{/if}
												</div>
											{/if}

											<!-- Event type details -->
											{#if activity.clientEvent}
												<div class="font-['Orbitron'] text-[12px] text-white/60">
													<strong>Event Type:</strong>
													{activity.clientEvent.type}
													{#if activity.clientEvent.affectedPlayerIds && activity.clientEvent.affectedPlayerIds.length > 0}
														<br /><strong>Player:</strong>
														{activity.clientEvent.affectedPlayerIds[0]}
													{/if}
												</div>
											{/if}
										</div>
									{/if}
								</div>
							{:else}
								<div class="bg-[rgba(27,31,37,0.5)] rounded-[4px] p-4 w-full max-w-[950px]">
									<div
										class="font-['Orbitron'] font-normal text-[14px] text-white/50 tracking-[0.14px] leading-[28px] text-center"
									>
										No {tabs[currentTabIndex]?.label.toLowerCase() || ''} activities yet
									</div>
								</div>
							{/each}
						</div>
					</div>
				</TabController>
			</div>
		</div>

		<!-- Right Panel - Chat -->
		<div
			class="compact:h-80 compact:w-full compact:flex-none relative h-full {$layoutMode ===
			'landscape'
				? 'w-full'
				: 'w-[554px]'}"
		>
			<!-- Chat background -->
			<div
				class="absolute inset-0 bg-gradient-to-b from-white/10 to-slate-800/0 opacity-50 backdrop-blur-[6px]"
			></div>

			<!-- Chat content -->
			<div class="relative z-10 flex h-full flex-col p-[18px]">
				<!-- Chat messages -->
				<div bind:this={chatScrollContainer} class="mb-4 flex-1 space-y-4 overflow-y-auto">
					{#each $chatMessages as message (message.id)}
						<div
							class="max-w-[331px] rounded-[4px] bg-[rgba(27,31,37,0.5)] p-4 {message.playerName ===
							$multiplayerGameStore.playerName
								? 'ml-auto bg-slate-700/50'
								: ''}"
						>
							<!-- Message header -->
							<div class="mb-1 flex items-center gap-2 text-[12px]">
								<span class="font-['Orbitron'] font-semibold tracking-[0.5px] text-white/75">
									{message.playerName}
								</span>
								<span class="font-['Orbitron'] font-normal tracking-[3px] text-white/50 uppercase">
									|
								</span>
								<span class="font-['Orbitron'] font-normal tracking-[0.5px] text-white/75">
									{formatTimestamp(message.timestamp)}
								</span>
							</div>
							<!-- Message content -->
							<div
								class="font-['Orbitron'] text-[14px] leading-[28px] font-normal tracking-[0.14px] text-white"
							>
								{message.message}
							</div>
						</div>
					{/each}
				</div>

				<!-- Chat input -->
				<div class="compact:flex-col flex gap-2">
					<div class="compact:flex-none relative min-w-0 flex-1">
						<input
							bind:value={chatMessage}
							onkeypress={handleKeyPress}
							placeholder="Type something here..."
							class="h-12 w-full rounded-[4px] border border-slate-600/30 bg-black/40 px-2 py-3 font-['Orbitron'] text-[14px] font-normal tracking-[0.14px] text-white placeholder-white/50 focus:border-cyan-400/40 focus:outline-none"
						/>
						<div class="absolute top-3 right-2 font-['Orbitron'] text-white">|</div>
					</div>
					<Button onclick={sendChatMessage}>send</Button>
				</div>

				<!-- Chat scrollbar indicator -->
				<div
					class="absolute top-8 right-2 h-[285px] w-1 rounded-full bg-gradient-to-b from-cyan-500/40 to-cyan-300/20"
				></div>
			</div>
		</div>
	</div>
</div>
