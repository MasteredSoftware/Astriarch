<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import {
		clientGameModel,
		selectedPlanetId,
		selectedPlanet,
		gameActions
	} from '#lib/stores/gameStore.ts';
	import {
		fleetCommandStore,
		hasPendingSend,
		hasStaleSource
	} from '#lib/stores/fleetCommandStore.ts';
	import { layoutMode } from '#lib/stores/layoutStore.ts';
	import { webSocketService } from '#lib/services/websocket.ts';
	import { keyboardShortcutService } from '#lib/services/keyboardShortcuts.ts';
	import { StarShipType, type StarshipData } from 'astriarch-engine';
	import {
		PlanetSelector,
		Button,
		ChipButton,
		ToggleButton
	} from '#lib/components/astriarch/index.ts';
	import ShipCard from './ShipCard.svelte';

	let selectedShipType: StarShipType | 'all' = 'all'; // ALL SHIPS tab selected by default

	$: planets = $clientGameModel?.mainPlayerOwnedPlanets || {};
	$: planetList = Object.values(planets);
	$: currentSelectedPlanet = $selectedPlanetId ? planets[$selectedPlanetId] : null;

	// Selecting a planet doesn't select any ships, so galaxy clicks keep selecting
	// planets until the player picks ships (issue #114).
	// Drop selections of ships that are no longer on the planet / in this tab.
	$: if (currentSelectedPlanet) {
		const currentShipIds = new Set(ships.map((s) => s.id));
		const selected = Array.from($fleetCommandStore.selectedShipIds);
		const valid = selected.filter((id) => currentShipIds.has(id));
		if (valid.length !== selected.length) {
			fleetCommandStore.setSelectedShips(valid);
		}
	}

	// The selected planet isn't ours (no controls shown): drop ships, destination and selection mode.
	$: if (!currentSelectedPlanet && hasPendingSend($fleetCommandStore)) {
		fleetCommandStore.clearSelection();
	}

	// Switching source planet (e.g. via PlanetSelector) invalidates the chosen destination.
	$: if (currentSelectedPlanet && hasStaleSource($fleetCommandStore, currentSelectedPlanet.id)) {
		fleetCommandStore.clearDestination();
	}

	// Picking ships starts destination selection; the store ends it when the selection empties.
	$: if (
		currentSelectedPlanet &&
		$fleetCommandStore.selectedShipIds.size > 0 &&
		!$fleetCommandStore.destinationPlanetId &&
		!$fleetCommandStore.isSelectingDestination
	) {
		fleetCommandStore.startSelectingDestination(
			currentSelectedPlanet.id,
			$fleetCommandStore.selectedShipIds
		);
	}

	// The selected planet exists but isn't one of ours
	$: unownedSelectedPlanet = !currentSelectedPlanet && $selectedPlanet ? $selectedPlanet : null;

	$: allShipsSelected =
		ships.length > 0 && ships.every((s) => $fleetCommandStore.selectedShipIds.has(s.id));

	// Get ships of the selected type from the selected planet (excluding defenders and space platforms which can't leave)
	$: ships =
		currentSelectedPlanet?.planetaryFleet.starships.filter((ship: StarshipData) => {
			// Exclude System Defense ships and Space Platforms as they can't leave the planet
			if (ship.type === StarShipType.SystemDefense || ship.type === StarShipType.SpacePlatform)
				return false;
			// If "all" is selected, show all mobile ships
			if (selectedShipType === 'all') return true;
			// Otherwise filter by specific type
			return ship.type === selectedShipType;
		}) || [];

	// Pre-flight desync check: verify fleet composition with server whenever
	// the selected planet changes or ships are updated and the view is active.
	// Debounced per-planet (10s) inside the service to avoid excessive messages.
	$: if (currentSelectedPlanet && $fleetCommandStore.isViewActive && ships.length > 0) {
		webSocketService.checkPlanetShipsChecksum(currentSelectedPlanet.id);
	}

	// Ship type tabs configuration (excluding defenders)
	const shipTypeTabs = [
		{ type: 'all' as const, label: 'ALL' },
		{ type: StarShipType.Scout, label: 'SCOUT' },
		{ type: StarShipType.Destroyer, label: 'DESTROYER' },
		{ type: StarShipType.Cruiser, label: 'CRUISER' },
		{ type: StarShipType.Battleship, label: 'BATTLESHIP' }
	];

	function toggleShipSelection(shipId: string) {
		fleetCommandStore.toggleShipSelection(shipId);
	}

	// Select All, or Deselect All once every ship in the tab is selected
	function toggleSelectAll() {
		if (allShipsSelected) {
			fleetCommandStore.clearSelectedShips();
		} else {
			fleetCommandStore.setSelectedShips(ships.map((ship: StarshipData) => ship.id));
		}
	}

	const SHIP_COUNT_KEYS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
	const HOTKEY_CONTEXT = 'fleet-command';

	async function sendShips() {
		if (
			!currentSelectedPlanet ||
			$fleetCommandStore.selectedShipIds.size === 0 ||
			!$fleetCommandStore.destinationPlanetId
		) {
			console.warn('Cannot send ships: missing planet, ships, or destination');
			return;
		}

		const destinationPlanetId = $fleetCommandStore.destinationPlanetId;

		// Group selected ships by type
		const shipsByType = {
			scouts: [] as string[],
			destroyers: [] as string[],
			cruisers: [] as string[],
			battleships: [] as string[]
		};

		ships.forEach((ship: StarshipData) => {
			if ($fleetCommandStore.selectedShipIds.has(ship.id)) {
				switch (ship.type) {
					case StarShipType.Scout:
						shipsByType.scouts.push(ship.id);
						break;
					case StarShipType.Destroyer:
						shipsByType.destroyers.push(ship.id);
						break;
					case StarShipType.Cruiser:
						shipsByType.cruisers.push(ship.id);
						break;
					case StarShipType.Battleship:
						shipsByType.battleships.push(ship.id);
						break;
				}
			}
		});

		// Send ships via WebSocket
		webSocketService.sendShips(currentSelectedPlanet.id, destinationPlanetId, shipsByType);

		console.log(
			'Ships sent from planet',
			currentSelectedPlanet.id,
			'to planet',
			destinationPlanetId,
			shipsByType
		);

		// Clear destination selection after sending ships
		fleetCommandStore.clearDestination();

		// Clear ship selection
		fleetCommandStore.clearSelectedShips();
	}

	async function setWaypoint() {
		if (!currentSelectedPlanet || !$fleetCommandStore.destinationPlanetId) {
			console.warn('Cannot set waypoint: no planet or destination selected');
			return;
		}

		console.log(
			'Setting waypoint for planet:',
			currentSelectedPlanet.id,
			'to destination:',
			$fleetCommandStore.destinationPlanetId
		);

		webSocketService.setWaypoint(currentSelectedPlanet.id, $fleetCommandStore.destinationPlanetId);
	}

	async function clearWaypoint() {
		if (!currentSelectedPlanet) {
			console.warn('Cannot clear waypoint: no planet selected');
			return;
		}

		console.log(
			'Clearing waypoint for planet:',
			currentSelectedPlanet.id,
			currentSelectedPlanet.name
		);

		webSocketService.clearWaypoint(currentSelectedPlanet.id);
	}

	// Get destination planet name if one is selected
	$: destinationPlanet = $fleetCommandStore.destinationPlanetId
		? $clientGameModel?.mainPlayerOwnedPlanets[$fleetCommandStore.destinationPlanetId] ||
			$clientGameModel?.clientPlanets.find((p) => p.id === $fleetCommandStore.destinationPlanetId)
		: null;

	// Activate view when component mounts
	onMount(() => {
		fleetCommandStore.activateView();
		// Key N selects the first N ships in the current tab; 0 selects none
		for (const key of SHIP_COUNT_KEYS) {
			keyboardShortcutService.registerShortcut(
				key,
				(event: KeyboardEvent) => {
					if (!currentSelectedPlanet || event.ctrlKey || event.metaKey || event.altKey) return;
					event.preventDefault();
					fleetCommandStore.selectFirstShips(
						ships.map((s) => s.id),
						Number(key)
					);
				},
				HOTKEY_CONTEXT
			);
		}
	});

	// Cleanup when component is destroyed (user switches views)
	onDestroy(() => {
		for (const key of SHIP_COUNT_KEYS) {
			keyboardShortcutService.unregisterShortcut(key, HOTKEY_CONTEXT);
		}
		fleetCommandStore.deactivateView();
		fleetCommandStore.clearSelection();
	});
</script>

<!-- Fleet Command Interface -->
<div
	data-testid="view-fleet-command"
	data-selected-planet-id={currentSelectedPlanet?.id ?? ''}
	class="compact:overflow-y-auto relative h-full w-full bg-gradient-to-b from-[#1B1F25] to-[#0a0d12] font-['Orbitron'] text-white"
>
	<!-- Header -->
	<!-- Compact: title, prompt and buttons stack, and the whole view scrolls -->
	<div
		class="compact:flex-wrap compact:gap-3 compact:p-4 compact:pb-0 flex items-center justify-between p-8 pb-0"
	>
		<div>
			<h1
				class="compact:text-xl compact:leading-7 text-[32px] leading-[40px] font-bold tracking-[0.64px] text-white"
			>
				{currentSelectedPlanet ? `Send ships from ${currentSelectedPlanet.name}` : 'Send ships'}
			</h1>
			<p
				class="compact:mt-0 mt-2 text-[14px] leading-[28px] tracking-[0.14px] text-white/75 opacity-80"
			>
				Select ships to explore or attack
			</p>
		</div>

		<!-- Destination Selection Status -->
		{#if currentSelectedPlanet}
			<div class="compact:w-full compact:px-0 px-4">
				{#if $fleetCommandStore.destinationPlanetId}
					<!-- Destination Selected -->
					<div class="rounded border border-green-500/40 bg-green-600/20 p-4">
						<div class="flex items-center justify-between">
							<div>
								<p class="text-sm text-green-200">
									Destination: <strong>{destinationPlanet?.name || 'Unknown Planet'}</strong>
								</p>
								<p class="mt-1 text-xs text-green-300/80">Send Ships to launch selected fleet</p>
							</div>
							<ChipButton
								onclick={() => {
									if (currentSelectedPlanet) {
										fleetCommandStore.startSelectingDestination(
											currentSelectedPlanet.id,
											$fleetCommandStore.selectedShipIds
										);
									}
								}}
							>
								Change Destination
							</ChipButton>
						</div>
					</div>
				{:else if $fleetCommandStore.selectedShipIds.size === 0}
					<!-- No Ships Selected -->
					<div
						class="rounded border border-white/20 bg-white/5 p-4"
						data-testid="select-ships-prompt"
					>
						<p class="text-sm font-medium text-white/85">Select ships to send</p>
						<p class="mt-1 text-xs text-white/60">
							Click ships, or press 1–9 to select the first N ships (0 for none)
						</p>
					</div>
				{:else}
					<!-- No Destination Selected -->
					<div class="rounded border border-cyan-500/40 bg-cyan-600/20 p-4">
						<div class="flex items-center justify-between">
							<div>
								<p class="text-sm font-medium text-cyan-200">
									Select a destination planet on the galaxy map
								</p>
								<p class="mt-1 text-xs text-cyan-300/80">
									Click on any planet in the galaxy view to set a destination
								</p>
							</div>
							<div class="text-cyan-400">
								<svg
									class="destination-prompt-pulse h-6 w-6"
									fill="currentColor"
									viewBox="0 0 20 20"
								>
									<path
										fill-rule="evenodd"
										d="M10 18a8 8 0 100-16 8 8 0 000 16zM9.555 7.168A1 1 0 008 8v4a1 1 0 001.555.832l3-2a1 1 0 000-1.664l-3-2z"
										clip-rule="evenodd"
									/>
								</svg>
							</div>
						</div>
					</div>
				{/if}
			</div>
		{/if}

		<!-- Action Buttons -->
		{#if currentSelectedPlanet}
			<div
				class="{$layoutMode === 'landscape'
					? 'flex flex-col gap-3'
					: 'flex gap-3'} compact:w-full compact:flex-row compact:flex-wrap"
			>
				<!-- Waypoint Buttons - only show when planet and destination are selected -->
				<!-- Not C, E, F, R or T: the main tabs take those first (Activity is C) -->
				{#if currentSelectedPlanet?.waypointBoundingHexMidPoint}
					<Button
						label="Clear Waypoint"
						hotkey="l"
						hotkeyContext="fleet-command"
						variant="danger"
						size="md"
						onclick={clearWaypoint}
					/>
				{/if}
				{#if currentSelectedPlanet && $fleetCommandStore.destinationPlanetId}
					<Button
						label="Set Waypoint"
						hotkey="w"
						hotkeyContext="fleet-command"
						variant="warning"
						size="md"
						onclick={setWaypoint}
					/>
				{/if}
				<Button
					label={allShipsSelected ? 'Deselect All' : 'Select All'}
					hotkey="a"
					hotkeyContext="fleet-command"
					variant="secondary"
					size="md"
					data-testid="select-all-btn"
					onclick={toggleSelectAll}
					disabled={ships.length === 0}
				/>
				<Button
					label="Send Ships"
					hotkey="s"
					hotkeyContext="fleet-command"
					size="md"
					data-testid="send-ships-btn"
					onclick={sendShips}
					disabled={$fleetCommandStore.selectedShipIds.size === 0 ||
						!$fleetCommandStore.destinationPlanetId}
				/>
			</div>
		{/if}
	</div>

	<!-- Planet Selector -->
	{#if planetList.length > 1}
		<div class="compact:mt-3 compact:px-4 mb-4 px-8">
			<PlanetSelector
				planets={planetList}
				selectedPlanetId={$selectedPlanetId}
				onSelectPlanet={(planetId) => gameActions.selectPlanet(planetId)}
			/>
		</div>
	{/if}

	{#if !currentSelectedPlanet}
		<!-- Selected planet isn't ours (or there's nothing to select) -->
		<div class="flex h-32 items-center justify-center" data-testid="fleet-planet-not-owned">
			<div class="text-center">
				{#if unownedSelectedPlanet}
					<p class="text-[14px] text-[#94A3B8]">
						Planet "{unownedSelectedPlanet.name}" is not under your control
					</p>
					<p class="mt-1 text-[12px] text-[#64748B]">
						Select one of your planets to send ships from it
					</p>
				{:else}
					<p class="text-[14px] text-[#94A3B8]">No planets under your control</p>
					<p class="mt-1 text-[12px] text-[#64748B]">Expand your empire to send ships</p>
				{/if}
			</div>
		</div>
	{:else}
		<!-- Ship Type Tabs -->
		<div class="compact:mt-3 compact:mb-3 compact:px-4 relative mb-6 px-8">
			<!-- Compact: 44px tabs sized to their labels, scrolling sideways -->
			<div
				class="compact:h-11 compact:overflow-x-auto compact:[scrollbar-width:none] flex h-[35px] items-end"
			>
				{#each shipTypeTabs as tab (tab.type)}
					<ToggleButton
						variant="underline"
						class="compact:h-11! compact:w-auto compact:shrink-0 compact:px-3 mr-1 w-[200px]"
						selected={selectedShipType === tab.type}
						onclick={() => {
							selectedShipType = tab.type;
							fleetCommandStore.clearSelectedShips();
						}}
					>
						<span
							class="compact:text-xs compact:tracking-[1px] text-[14px] font-extrabold tracking-[2px] uppercase {selectedShipType ===
							tab.type
								? 'text-white'
								: 'text-white/70'}"
						>
							{tab.label}
						</span>
					</ToggleButton>
				{/each}
			</div>
			<!-- Base line -->
			<div class="absolute right-0 bottom-0 left-0 h-[1px] bg-white/20"></div>
		</div>

		<!-- Ships Grid -->
		<div
			class="compact:max-h-none compact:px-4 px-8 pb-8 {$layoutMode === 'landscape'
				? 'max-h-[60vh] overflow-y-auto'
				: ''}"
		>
			{#if ships.length === 0}
				<div class="flex h-32 items-center justify-center text-white/60">
					{#if selectedShipType === 'all'}
						No mobile ships available on this planet
					{:else}
						No {shipTypeTabs.find((t) => t.type === selectedShipType)?.label?.toLowerCase() ||
							'ships'} available on this planet
					{/if}
				</div>
			{:else}
				<div class={$layoutMode === 'landscape' ? 'pb-6' : 'overflow-x-auto pb-6'}>
					<div
						class={$layoutMode === 'landscape' ? 'flex flex-wrap gap-4' : 'flex min-w-max gap-4'}
					>
						{#each ships as ship, i (ship.id)}
							<ShipCard
								{ship}
								hotkeyNumber={i < 9 ? i + 1 : undefined}
								isSelected={$fleetCommandStore.selectedShipIds.has(ship.id)}
								onToggleSelection={() => toggleShipSelection(ship.id)}
							/>
						{/each}
					</div>
				</div>
			{/if}
		</div>
	{/if}
</div>

<style>
	/*
	 * Tailwind's animate-pulse, but 3 times instead of forever. An infinite pulse
	 * here made the browser composite every frame while Fleet Command was open:
	 * ~47% of a core in Firefox, ~28% in Chromium (see performance_improvements_plan.md).
	 */
	.destination-prompt-pulse {
		animation: destination-prompt-pulse 2s cubic-bezier(0.4, 0, 0.6, 1) 3;
	}

	@keyframes destination-prompt-pulse {
		50% {
			opacity: 0.5;
		}
	}
</style>
