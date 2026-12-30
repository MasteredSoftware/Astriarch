<script lang="ts">
	import {
		Text,
		Button,
		IconImage,
		Dropdown,
		ToggleButton
	} from '#lib/components/astriarch/index.ts';
	import { layoutMode } from '#lib/stores/layoutStore.ts';
	import AllocationBar from '#lib/components/astriarch/allocation-bar/AllocationBar.svelte';
	import { webSocketService } from '#lib/services/websocket.ts';
	import {
		ResearchType,
		StarShipType,
		type StarshipAdvantageData,
		Research,
		Planet
	} from 'astriarch-engine';
	import type { IconImageType } from '#lib/components/astriarch/types.ts';

	// No need to import SVG icons individually anymore

	// Get game data from the main game store (for clientGameModel)
	// and connection state from multiplayer store (for lobby/connection info)
	import {
		clientGameModel,
		researchProgress,
		currentResearchType,
		researchPercent
	} from '#lib/stores/gameStore.ts';

	const clientModel = $derived($clientGameModel); // Use clientGameModel from gameStore instead
	// Find the current player's data directly from clientModel (which contains the player data)
	const player = $derived(clientModel?.mainPlayer); // Use mainPlayer directly from clientModel
	const currentResearchPercent = $derived($researchPercent);
	const energyPercent = $derived(1 - currentResearchPercent);
	// Use reactive stores for research data instead of accessing directly
	const progressData = $derived($researchProgress);
	const currentType = $derived($currentResearchType);

	// Calculate total credits generated per turn from planets for research estimation
	const totalCreditsFromPlanets = $derived(
		clientModel?.mainPlayerOwnedPlanets && player
			? Object.values(clientModel.mainPlayerOwnedPlanets).reduce((total, planet) => {
					return total + Planet.getTaxRevenueAtMaxPercent(planet, player);
				}, 0)
			: 0
	);

	// Estimate cycles remaining for current research
	const cyclesRemaining = $derived(
		player?.research && currentType
			? Research.estimateTurnsRemainingInQueue(player.research, totalCreditsFromPlanets)
			: 999
	);

	// Get research level data for progress bar
	const currentResearchLevelData = $derived(
		currentType && progressData && progressData[currentType]
			? Research.getResearchLevelData(progressData[currentType])
			: null
	);

	// Research categories for display
	const shipTypes = [
		{
			type: StarShipType.SystemDefense,
			name: 'Defender',
			researchType: ResearchType.NEW_SHIP_TYPE_DEFENDER,
			icon: 'defender' as IconImageType
		},
		{
			type: StarShipType.Scout,
			name: 'Scout',
			researchType: ResearchType.NEW_SHIP_TYPE_SCOUT,
			icon: 'scout' as IconImageType
		},
		{
			type: StarShipType.Destroyer,
			name: 'Destroyer',
			researchType: ResearchType.NEW_SHIP_TYPE_DESTROYER,
			icon: 'destroyer' as IconImageType
		},
		{
			type: StarShipType.Cruiser,
			name: 'Cruiser',
			researchType: ResearchType.NEW_SHIP_TYPE_CRUISER,
			icon: 'cruiser' as IconImageType
		},
		{
			type: StarShipType.Battleship,
			name: 'Battleship',
			researchType: ResearchType.NEW_SHIP_TYPE_BATTLESHIP,
			icon: 'battleship' as IconImageType
		}
	];

	const improvements = [
		{
			name: 'Attack',
			researchType: ResearchType.COMBAT_IMPROVEMENT_ATTACK,
			icon: 'ship_attack' as IconImageType
		},
		{
			name: 'Defense',
			researchType: ResearchType.COMBAT_IMPROVEMENT_DEFENSE,
			icon: 'ship_defense' as IconImageType
		},
		{
			name: 'Propulsion',
			researchType: ResearchType.PROPULSION_IMPROVEMENT,
			icon: 'ship_speed' as IconImageType
		}
	];

	const infrastructure = [
		{
			name: 'Farms',
			researchType: ResearchType.BUILDING_EFFICIENCY_IMPROVEMENT_FARMS,
			icon: 'farm' as IconImageType
		},
		{
			name: 'Mines',
			researchType: ResearchType.BUILDING_EFFICIENCY_IMPROVEMENT_MINES,
			icon: 'mine' as IconImageType
		},
		{
			name: 'Colonies',
			researchType: ResearchType.BUILDING_EFFICIENCY_IMPROVEMENT_COLONIES,
			icon: 'colony' as IconImageType
		},
		{
			name: 'Factories',
			researchType: ResearchType.BUILDING_EFFICIENCY_IMPROVEMENT_FACTORIES,
			icon: 'factory' as IconImageType
		},
		{
			name: 'Space Platforms',
			researchType: ResearchType.SPACE_PLATFORM_IMPROVEMENT,
			icon: 'space_platform' as IconImageType
		}
	];

	// Custom ship design state
	let advantageAgainst = $state('');
	let disadvantageAgainst = $state('');
	let selectedCustomShipType = $state<ResearchType | null>(null);

	// Validation: check if advantage and disadvantage are the same
	const hasMatchingTypes = $derived(
		advantageAgainst !== '' &&
			disadvantageAgainst !== '' &&
			advantageAgainst === disadvantageAgainst
	);

	// Check if custom ship form is valid (both selected and different)
	const isCustomShipFormValid = $derived(
		advantageAgainst !== '' &&
			disadvantageAgainst !== '' &&
			advantageAgainst !== disadvantageAgainst
	);

	// Dropdown options for ship types
	const shipTypeOptions = [
		{ value: 'defender', label: 'Defender' },
		{ value: 'scout', label: 'Scout' },
		{ value: 'destroyer', label: 'Destroyer' },
		{ value: 'cruiser', label: 'Cruiser' },
		{ value: 'battleship', label: 'Battleship' }
	];

	// Check if current research is a custom ship
	const isCustomShipResearch = $derived(
		currentType &&
			[
				ResearchType.NEW_SHIP_TYPE_DEFENDER,
				ResearchType.NEW_SHIP_TYPE_SCOUT,
				ResearchType.NEW_SHIP_TYPE_DESTROYER,
				ResearchType.NEW_SHIP_TYPE_CRUISER,
				ResearchType.NEW_SHIP_TYPE_BATTLESHIP
			].includes(currentType)
	);

	const currentResearchInfo = $derived.by(() => {
		const returnVal =
			currentType && progressData && progressData[currentType]
				? {
						name: Research.researchProgressToString(
							progressData[currentType].type,
							progressData[currentType].currentResearchLevel + 1
						),
						type: currentType,
						progress: progressData[currentType],
						levelData: currentResearchLevelData,
						cyclesRemaining: cyclesRemaining
					}
				: null;
		return returnVal;
	});

	// Function to get the appropriate icon for a research type
	function getResearchIcon(researchType: ResearchType): IconImageType {
		// Find in improvements
		const improvement = improvements.find((imp) => imp.researchType === researchType);
		if (improvement) return improvement.icon;

		// Find in infrastructure
		const infra = infrastructure.find((inf) => inf.researchType === researchType);
		if (infra) return infra.icon;

		// Find in ship types
		const ship = shipTypes.find((s) => s.researchType === researchType);
		if (ship) return ship.icon;

		// Default to research icon
		return 'research';
	}

	// Function to get the current level for a research type (for level indicators)
	/** Accessible name of a tile: the level badge is inside the button, so aria-label must include it */
	function tileLabel(name: string, researchType: ResearchType): string {
		const level = getResearchLevel(researchType);
		const label = level > 0 ? `${name}, level ${level}` : name;
		return isResearchComplete(researchType) ? `${label}, complete` : label;
	}

	/** Finished research is locked: a custom ship design can't be changed once it is researched */
	function isResearchComplete(researchType: ResearchType): boolean {
		const progress = progressData?.[researchType];
		return progress ? !Research.canResearch(progress) : false;
	}

	function getResearchLevel(researchType: ResearchType): number {
		if (!progressData || !progressData[researchType]) return 0;
		// Convert from engine level (-1 to 9) to display level (0 to 10)
		return progressData[researchType].currentResearchLevel + 1;
	}

	// Function to send research percent adjustment to server
	function adjustResearchPercent(newPercent: number) {
		// Clamp between 0 and 1
		const clampedPercent = Math.max(0, Math.min(1, newPercent));

		// Send WebSocket message to server using the service method
		webSocketService.adjustResearchPercent(clampedPercent);
	}

	// Function to submit a research item to the server
	function submitResearchItem(researchType: ResearchType, data?: StarshipAdvantageData) {
		// Send WebSocket message to server using the service method
		webSocketService.submitResearchItem(researchType, data);
	}

	// Function to submit a ship research item with advantage/disadvantage data
	function submitShipResearchItem(researchType: ResearchType) {
		let shipData: StarshipAdvantageData | undefined = undefined;

		// Convert string values to StarShipType enum values
		const stringToShipType = {
			defender: StarShipType.SystemDefense,
			scout: StarShipType.Scout,
			destroyer: StarShipType.Destroyer,
			cruiser: StarShipType.Cruiser,
			battleship: StarShipType.Battleship
		};

		// Add advantage/disadvantage data if selected
		if (advantageAgainst && disadvantageAgainst) {
			shipData = {
				advantageAgainst: stringToShipType[advantageAgainst as keyof typeof stringToShipType],
				disadvantageAgainst: stringToShipType[disadvantageAgainst as keyof typeof stringToShipType]
			} as StarshipAdvantageData;
		}

		// Submit with the ship customization data
		submitResearchItem(researchType, shipData);

		// Clear the selected custom ship type since we've now submitted it
		selectedCustomShipType = null;
		advantageAgainst = '';
		disadvantageAgainst = '';
	}

	// Function to handle selecting a custom ship type (but not submitting yet)
	function selectCustomShipResearch(researchType: ResearchType) {
		// If this ship type is already being researched, don't allow selection for editing
		if (currentType === researchType) {
			return;
		}

		// If clicking on the same selected ship type, deselect it
		if (selectedCustomShipType === researchType) {
			selectedCustomShipType = null;
			advantageAgainst = '';
			disadvantageAgainst = '';
			return;
		}

		selectedCustomShipType = researchType;
		// Reset the advantage/disadvantage selections when selecting a new ship type
		advantageAgainst = '';
		disadvantageAgainst = '';
	}

	// Function to submit the currently selected custom ship research
	function submitSelectedCustomShipResearch() {
		if (selectedCustomShipType) {
			submitShipResearchItem(selectedCustomShipType);
		}
	}

	// Function to cancel current research
	function cancelResearchItem() {
		// Send WebSocket message to server using the service method
		webSocketService.cancelResearchItem();
	}

	// Handle dropdown selections for custom ship design
	function handleAdvantageSelection(shipType: string) {
		advantageAgainst = shipType;
	}

	function handleDisadvantageSelection(shipType: string) {
		disadvantageAgainst = shipType;
	}
</script>

<!-- Horizontal layout similar to Planet View -->
<div
	class="relative h-full w-full overflow-y-auto bg-gradient-to-b from-slate-900/90 to-slate-800/90 backdrop-blur-md"
>
	<div
		class="compact:flex-col compact:gap-4 compact:p-4 flex min-h-0 flex-1 gap-8 p-8 {$layoutMode ===
		'landscape'
			? 'flex-col'
			: ''}"
	>
		<!-- Left Section: Allocated Resources -->
		<div
			class="compact:w-full flex flex-col {$layoutMode === 'landscape' ? 'w-full' : 'w-[364px]'}"
		>
			<div class="rounded bg-gradient-to-b from-white/10 to-transparent p-4 backdrop-blur-sm">
				<h2 class="mb-4 font-['Orbitron'] text-xl font-bold tracking-wider text-white">
					Allocated resources
				</h2>

				<!-- Energy Bar -->
				<div class="mb-4">
					<div class="mb-2 flex items-center">
						<div class="mr-4 flex h-8 w-8 items-center justify-center">
							<IconImage type="energy" size={24} />
						</div>
						<span class="font-['Orbitron'] text-base font-semibold text-white">Energy</span>
						<span class="ml-auto font-['Orbitron'] text-base font-semibold text-white">
							{Math.round(energyPercent * 100)}%
						</span>
					</div>

					<AllocationBar
						class="compact:ml-0 ml-9"
						label="Energy allocation"
						value={energyPercent}
						filledClass="bg-yellow-500"
						hoverClass="hover:bg-yellow-400"
						onchange={(v) => adjustResearchPercent(1 - v)}
					/>
				</div>

				<!-- Research Bar -->
				<div class="mb-4">
					<div class="mb-2 flex items-center">
						<div class="mr-4 flex h-8 w-8 items-center justify-center">
							<IconImage type="research" size={24} />
						</div>
						<span class="font-['Orbitron'] text-base font-semibold text-white">Research</span>
						<span class="ml-auto font-['Orbitron'] text-base font-semibold text-white">
							{Math.round(currentResearchPercent * 100)}%
						</span>
					</div>

					<AllocationBar
						class="compact:ml-0 ml-9"
						label="Research allocation"
						value={currentResearchPercent}
						filledClass="bg-green-500"
						hoverClass="hover:bg-green-400"
						onchange={(v) => adjustResearchPercent(v)}
					/>
				</div>
			</div>
		</div>

		<!-- Right Section: Research Options -->
		<div class="flex-1 {$layoutMode === 'landscape' ? 'w-full' : ''}">
			<div class="rounded bg-gradient-to-b from-white/10 to-transparent p-4 backdrop-blur-sm">
				<h2 class="mb-4 font-['Orbitron'] text-xl font-bold tracking-wider text-white">
					Research improvements
				</h2>
				<!-- Portrait: the status goes beside the tiles, or below them when there is no room -->
				<div class="flex {$layoutMode === 'landscape' ? 'flex-col' : 'flex-wrap gap-x-8'}">
					<!-- Compact: the three tile groups wrap instead of overflowing -->
					<div class="compact:h-auto compact:flex-wrap compact:gap-x-8 compact:gap-y-4 flex h-55">
						<!-- Create Ships Column -->
						<div class="compact:mr-0 mr-16 flex shrink-0 flex-col items-center">
							<p class="mb-4 font-['Orbitron'] text-sm font-semibold text-white">Create Ships</p>

							<div class="grid grid-cols-2 gap-2">
								{#each shipTypes as ship (ship.researchType)}
									<ToggleButton
										variant="icon"
										selected={selectedCustomShipType === ship.researchType ||
											currentType === ship.researchType}
										aria-label={tileLabel(ship.name, ship.researchType)}
										title={isResearchComplete(ship.researchType)
											? `${ship.name} (complete)`
											: ship.name}
										disabled={isResearchComplete(ship.researchType)}
										onclick={() => selectCustomShipResearch(ship.researchType)}
									>
										<IconImage
											type={ship.icon}
											size={32}
											class="text-cyan-400"
											style="filter: drop-shadow(0px 0px 18px rgba(125,251,255,0.25));"
										/>

										<!-- Level Indicator -->
										{#if getResearchLevel(ship.researchType) > 0}
											<div class="absolute right-0 bottom-0">
												<span
													class="inline-block min-w-[14px] px-1 py-0.5 text-center text-[10px] leading-none font-bold text-[#23BDFF]"
												>
													{getResearchLevel(ship.researchType)}
												</span>
											</div>
										{/if}
									</ToggleButton>
								{/each}
							</div>
						</div>

						<!-- Ships Column -->
						<div class="compact:mr-0 mr-16 flex shrink-0 flex-col items-center">
							<p class="mb-4 font-['Orbitron'] text-sm font-semibold text-white">Ships</p>

							<div class="grid grid-cols-1 gap-2">
								{#each improvements as improvement (improvement.researchType)}
									<ToggleButton
										variant="icon"
										selected={currentType === improvement.researchType}
										aria-label={tileLabel(improvement.name, improvement.researchType)}
										title={isResearchComplete(improvement.researchType)
											? `${improvement.name} (complete)`
											: improvement.name}
										disabled={isResearchComplete(improvement.researchType)}
										onclick={() => submitResearchItem(improvement.researchType)}
									>
										<IconImage type={improvement.icon} size={32} />

										<!-- Level Indicator -->
										{#if getResearchLevel(improvement.researchType) > 0}
											<div class="absolute right-0 bottom-0">
												<span
													class="inline-block min-w-[14px] px-1 py-0.5 text-center text-[10px] leading-none font-bold text-[#23BDFF]"
												>
													{getResearchLevel(improvement.researchType)}
												</span>
											</div>
										{/if}
									</ToggleButton>
								{/each}
							</div>
						</div>

						<!-- Buildings -->
						<div class="compact:mr-0 mr-16 flex shrink-0 flex-col items-center">
							<p class="mb-4 font-['Orbitron'] text-sm font-semibold text-white">Buildings</p>

							<div class="grid grid-cols-2 gap-2">
								{#each infrastructure as infra (infra.researchType)}
									<ToggleButton
										variant="icon"
										selected={currentType === infra.researchType}
										aria-label={tileLabel(infra.name, infra.researchType)}
										title={isResearchComplete(infra.researchType)
											? `${infra.name} (complete)`
											: infra.name}
										disabled={isResearchComplete(infra.researchType)}
										onclick={() => submitResearchItem(infra.researchType)}
									>
										<IconImage type={infra.icon} size={32} />

										<!-- Level Indicator -->
										{#if getResearchLevel(infra.researchType) > 0}
											<div class="absolute right-0 bottom-0">
												<span
													class="min-w-[14px] px-1 py-0.5 text-center text-[10px] leading-none font-bold text-[#23BDFF]"
												>
													{getResearchLevel(infra.researchType)}
												</span>
											</div>
										{/if}
									</ToggleButton>
								{/each}
							</div>
						</div>
					</div>
					<div
						class="compact:mt-4 compact:h-auto flex h-40 {$layoutMode === 'landscape'
							? ''
							: 'flex-1 basis-64'}"
					>
						<!-- Conditional Right Section -->
						<div class="flex flex-1 flex-col">
							{#if selectedCustomShipType && !isCustomShipResearch}
								<!-- Custom Ship: Advantage/Disadvantage Section (for new ship selection) -->
								<div class="mb-4 flex flex-col">
									<Text class="astriarch-body-16-semibold" style="margin-bottom: 16px;">
										Configuring {shipTypes.find((s) => s.researchType === selectedCustomShipType)
											?.name} Research
									</Text>

									<div class="compact:flex-col compact:gap-4 flex">
										<div class="compact:mr-0 mr-4 flex-1">
											<Text class="astriarch-body-14-semibold" style="margin-bottom: 16px;">
												Advantage against
											</Text>

											<Dropdown
												options={shipTypeOptions}
												value={advantageAgainst}
												placeholder="Select ship type"
												variant="secondary"
												onSelect={handleAdvantageSelection}
											/>
										</div>

										<div class="flex-1">
											<Text
												style="font-family: 'Orbitron', sans-serif; font-weight: 600; font-size: 14px; color: #FFFFFF; line-height: 24px; letter-spacing: 0.07px; margin-bottom: 16px;"
											>
												Disadvantage against
											</Text>

											<Dropdown
												options={shipTypeOptions}
												value={disadvantageAgainst}
												placeholder="Select ship type"
												variant="secondary"
												onSelect={handleDisadvantageSelection}
											/>
										</div>
									</div>

									{#if hasMatchingTypes}
										<div class="mt-4">
											<Text class="astriarch-body-12" style="color: #ff4444;">
												Advantage and disadvantage cannot be the same ship type
											</Text>
										</div>
									{/if}
								</div>

								<div class="mt-auto flex">
									<Button
										onclick={submitSelectedCustomShipResearch}
										label="RESEARCH SHIP"
										disabled={!isCustomShipFormValid}
									/>
								</div>
							{:else if currentResearchInfo}
								<!-- Currently Researching Section (for both standard and custom ship research) -->
								<div class="flex flex-col">
									<Text class="astriarch-body-16-semibold" style="margin-bottom: 16px;">
										Currently researching
									</Text>

									<div class="mb-6 flex items-start">
										<div class="mr-4 flex h-8 w-8 items-center justify-center">
											<IconImage type={getResearchIcon(currentResearchInfo.type)} size={32} />
										</div>

										<div class="flex flex-col">
											<Text class="astriarch-body-14" style="margin-bottom: 4px;">
												{currentResearchInfo.name}.
											</Text>
											<Text class="astriarch-body-14">
												Estimated turns remaining: {currentResearchInfo.cyclesRemaining < 999
													? currentResearchInfo.cyclesRemaining
													: 'Infinity'}
											</Text>
											{#if currentResearchInfo.levelData}
												<Text class="astriarch-body-12" style="margin-top: 4px; opacity: 0.7;">
													Progress: {(currentResearchInfo.levelData.percentComplete * 100).toFixed(
														1
													)}% complete
												</Text>
												<!-- Progress bar -->
												<div class="mt-2 flex gap-1">
													{#each Array.from({ length: 20 }, (_, i) => i) as i (i)}
														<div
															class="h-2 w-2 rounded-sm"
															style="background-color: {i <
															Math.round(currentResearchInfo.levelData.percentComplete * 20)
																? '#00ffff'
																: '#333'}"
														></div>
													{/each}
												</div>
											{/if}
										</div>
									</div>

									<div class="mt-auto flex gap-4">
										<Button onclick={cancelResearchItem}>CANCEL RESEARCH</Button>
									</div>
								</div>
							{:else}
								<!-- Default: No research selected -->
								<div class="flex h-full flex-col items-center justify-center">
									<Text
										class="astriarch-body-14"
										style="text-align: center; margin-bottom: 16px; opacity: 0.8;"
									>
										Click on a research project to start researching.
									</Text>
								</div>
							{/if}
						</div>
					</div>
				</div>
			</div>
		</div>
	</div>
</div>
