<script lang="ts">
	import { isCompactLayout } from '#lib/stores/layoutStore.ts';
	import { createEventDispatcher } from 'svelte';
	import { Text, Button } from '#lib/components/astriarch/index.ts';
	import { webSocketService } from '#lib/services/websocket.ts';
	import { multiplayerGameStore } from '#lib/stores/multiplayerGameStore.ts';
	import { getDefaultServerGameOptions, type IPlayer } from 'astriarch-engine';
	import {
		GALAXY_SIZE_LABELS,
		GAME_SPEED_LABELS,
		hostFormAfterJoin,
		minSystemsForPlayers
	} from '#lib/utils/lobby.ts';

	export let gameId: string;
	export let gameOptions = getDefaultServerGameOptions({});
	export let playerPosition: number = 0;
	export let isHost: boolean = false;
	export let connectedPlayers: IPlayer[] = [];

	// Debug logging for connectedPlayers
	// Reactive variables to ensure Svelte re-renders when slot occupancy changes
	$: player1SlotOccupied = connectedPlayers.some((p) => p.position === 1 && p.connected);
	$: player2SlotOccupied = connectedPlayers.some((p) => p.position === 2 && p.connected);
	$: player3SlotOccupied = connectedPlayers.some((p) => p.position === 3 && p.connected);
	// Fewer systems would leave a joined player with no home planet; the server refuses it too (#106)
	$: minSystems = minSystemsForPlayers(connectedPlayers);

	const dispatch = createEventDispatcher<{
		startGame: void;
		backToLobby: void;
	}>();

	// Static option lists. Declared before formData is mutated below: Svelte's legacy-mode
	// compiler references these inside invalidate_inner_signals() for top-level formData
	// mutations, so they must be initialized first to avoid a TDZ ReferenceError.
	// Galaxy size options
	const galaxySizeOptions = Object.entries(GALAXY_SIZE_LABELS).map(([value, label]) => ({
		value: Number(value),
		label
	}));

	// Systems/Players options
	const systemsOptions = [
		{ value: 2, label: '2' },
		{ value: 3, label: '3' },
		{ value: 4, label: '4' }
	];

	// Game speed options
	const gameSpeedOptions = Object.entries(GAME_SPEED_LABELS).map(([value, label]) => ({
		value: Number(value),
		label
	}));

	// Player type options
	const playerTypeOptions = [
		{ value: -2, label: 'Closed' },
		{ value: -1, label: 'Open' },
		{ value: 0, label: 'Human', disabled: true }, // Will be set dynamically for human players
		{ value: 1, label: 'Easy Computer' },
		{ value: 2, label: 'Normal Computer' },
		{ value: 3, label: 'Hard Computer' },
		{ value: 4, label: 'Expert Computer' }
	];

	// Game options with defaults matching old game
	let formData = JSON.parse(JSON.stringify(gameOptions));

	// Initialize playerName from store if it exists and is not the default
	// This ensures we use the saved player name from localStorage
	const storePlayerName = $multiplayerGameStore.playerName;
	if (storePlayerName && storePlayerName !== 'Player') {
		formData.playerName = storePlayerName;
	} else {
		// Default to 'Player' if no custom name is stored
		formData.playerName = gameOptions.mainPlayerName || 'Player';
	}

	// React to changes in gameOptions prop (from server updates)
	$: {
		// Only update specific fields from gameOptions if this is not the host
		// (hosts control the options, non-hosts receive updates)
		if (!isHost && gameOptions) {
			// Update only game configuration fields, preserving form structure
			formData.name = gameOptions.name;
			formData.systemsToGenerate = gameOptions.systemsToGenerate;
			formData.planetsPerSystem = gameOptions.planetsPerSystem;
			formData.galaxySize = gameOptions.galaxySize;
			formData.distributePlanetsEvenly = gameOptions.distributePlanetsEvenly;
			formData.quickStart = gameOptions.quickStart;
			formData.gameSpeed = gameOptions.gameSpeed;

			// Update opponent options if available
			if (gameOptions.opponentOptions && Array.isArray(gameOptions.opponentOptions)) {
				formData.opponentOptions = [...gameOptions.opponentOptions];
			}
		}
	}

	// A join can raise the minimum system count past what the host just picked; the server then
	// refuses that count, and every later change would resend it. Take the server's count and slots
	// (nothing is sent: the form then matches the server).
	$: if (isHost) {
		const fix = hostFormAfterJoin(formData, gameOptions, minSystems);
		if (fix) {
			formData.systemsToGenerate = fix.systemsToGenerate;
			formData.opponentOptions = fix.opponentOptions;
		}
	}

	// Planets per system options (dynamically updated based on galaxy size)
	$: planetsPerSystemOptions = getPlanetsPerSystemOptions(formData.galaxySize);

	function getPlanetsPerSystemOptions(galaxySize: number) {
		const maxPlanets = galaxySize === 1 ? 6 : 8; // Tiny galaxy has max 6 planets
		const options = [];
		for (let i = 4; i <= maxPlanets; i++) {
			options.push({ value: i, label: i.toString() });
		}
		return options;
	}

	// Update planets per system when galaxy size changes
	$: {
		const maxPlanets = formData.galaxySize === 1 ? 6 : 8;
		if (formData.planetsPerSystem > maxPlanets) {
			formData.planetsPerSystem = maxPlanets;
			handleOptionChange();
		}
	}

	// Update player visibility based on systems count
	$: {
		updatePlayerVisibility(formData.systemsToGenerate);
	}

	function updatePlayerVisibility(systemsCount: number) {
		// Show/hide player panels based on systems count
		if (systemsCount < 3) {
			formData.opponentOptions[1].type = -2; // Close Player 3
		}
		if (systemsCount < 4) {
			formData.opponentOptions[2].type = -2; // Close Player 4
		}
	}

	function handleOptionChange() {
		if (isHost) {
			// Send CHANGE_GAME_OPTIONS message
			webSocketService.changeGameOptions(gameId, formData);
		}
	}

	function handlePlayerNameChange() {
		// All players can change their own name
		if (formData.playerName && formData.playerName.trim()) {
			webSocketService.changePlayerName(gameId, formData.playerName.trim());
		}
	}

	function handleStartGame() {
		if (isHost) {
			dispatch('startGame');
		}
	}

	function handleBackToLobby() {
		dispatch('backToLobby');
	}

	function getPlayerTypeName(type: number, playerName: string = ''): string {
		if (type === 0) return playerName || 'Human';
		const option = playerTypeOptions.find((opt) => opt.value === type);
		return option ? option.label : 'Unknown';
	}

	// Each joined player's name by position (0 is the host). Reactive, so a rename shows when the
	// server's update changes connectedPlayers: a template call to a plain function that reads the
	// prop inside it isn't re-run when the prop changes.
	$: connectedPlayerNames = new Map(connectedPlayers.map((p) => [p.position, p.name]));
</script>

<div class="game-options-container">
	<div class="scrollable-content">
		<div class="content-wrapper">
			<div class="form-header">
				<Text style="font-size: 24px; color: #FFFFFF; font-weight: 700;">New Skirmish Game</Text>
				<span class="form-subtitle">
					<Text style="font-size: 16px; color: #94A3B8; margin-top: 0.5rem;">
						Please enter your name and choose the desired game settings.
					</Text>
				</span>
			</div>

			<div class="game-options-content">
				<!-- Left Panel: Players -->
				<div class="players-panel">
					<div class="form-group">
						<label for="gameName" class="form-label">
							<Text style="font-size: 14px; color: #FFFFFF; font-weight: 600;">Game Name:</Text>
						</label>
						<input
							id="gameName"
							type="text"
							data-testid="game-name-input"
							bind:value={formData.name}
							on:blur={handleOptionChange}
							disabled={!isHost}
							maxlength="50"
							class="form-input"
						/>
					</div>

					<div class="form-group">
						<label for="playerName" class="form-label">
							<Text style="font-size: 14px; color: #FFFFFF; font-weight: 600;">Your Name:</Text>
						</label>
						<input
							id="playerName"
							type="text"
							data-testid="player-name-input"
							bind:value={formData.playerName}
							on:blur={handlePlayerNameChange}
							maxlength="20"
							class="form-input"
						/>
					</div>

					<div class="form-group">
						<label class="form-label">
							<Text style="font-size: 14px; color: #FFFFFF; font-weight: 600;">Player 1:</Text>
						</label>
						<div class="player-row" data-testid="player-row-0">
							{#if playerPosition === 0}
								<span class="player-name">You ({formData.playerName || 'Host'})</span>
							{:else}
								<span class="player-name connected-player">
									{connectedPlayerNames.get(0) ?? ''} (Host)
								</span>
							{/if}
						</div>
					</div>

					<div class="form-group">
						<label class="form-label">
							<Text style="font-size: 14px; color: #FFFFFF; font-weight: 600;">Player 2:</Text>
						</label>
						<div class="player-row" data-testid="player-row-1">
							{#if player1SlotOccupied}
								<!-- Show connected player name -->
								<span class="player-name connected-player">
									{connectedPlayerNames.get(1) ?? ''} (Connected)
								</span>
							{:else}
								<!-- Show AI selection or slot status -->
								<span class="player-name">
									{getPlayerTypeName(
										formData.opponentOptions[0]?.type,
										formData.opponentOptions[0]?.name
									)}
								</span>
								{#if isHost}
									<select
										data-testid="opponent-slot-1"
										bind:value={formData.opponentOptions[0].type}
										on:change={handleOptionChange}
										class="form-select"
									>
										{#each playerTypeOptions as option (option.value)}
											<option value={option.value} disabled={option.disabled}>{option.label}</option
											>
										{/each}
									</select>
								{/if}
							{/if}
						</div>
					</div>

					{#if formData.systemsToGenerate >= 3}
						<div class="form-group">
							<label class="form-label">
								<Text style="font-size: 14px; color: #FFFFFF; font-weight: 600;">Player 3:</Text>
							</label>
							<div class="player-row" data-testid="player-row-2">
								{#if player2SlotOccupied}
									<!-- Show connected player name -->
									<span class="player-name connected-player">
										{connectedPlayerNames.get(2) ?? ''} (Connected)
									</span>
								{:else}
									<!-- Show AI selection or slot status -->
									<span class="player-name">
										{getPlayerTypeName(
											formData.opponentOptions[1]?.type,
											formData.opponentOptions[1]?.name
										)}
									</span>
									{#if isHost}
										<select
											data-testid="opponent-slot-2"
											bind:value={formData.opponentOptions[1].type}
											on:change={handleOptionChange}
											class="form-select"
										>
											{#each playerTypeOptions as option (option.value)}
												<option value={option.value} disabled={option.disabled}
													>{option.label}</option
												>
											{/each}
										</select>
									{/if}
								{/if}
							</div>
						</div>
					{/if}

					{#if formData.systemsToGenerate >= 4}
						<div class="form-group">
							<label class="form-label">
								<Text style="font-size: 14px; color: #FFFFFF; font-weight: 600;">Player 4:</Text>
							</label>
							<div class="player-row" data-testid="player-row-3">
								{#if player3SlotOccupied}
									<!-- Show connected player name -->
									<span class="player-name connected-player">
										{connectedPlayerNames.get(3) ?? ''} (Connected)
									</span>
								{:else}
									<!-- Show AI selection or slot status -->
									<span class="player-name">
										{getPlayerTypeName(
											formData.opponentOptions[2]?.type,
											formData.opponentOptions[2]?.name
										)}
									</span>
									{#if isHost}
										<select
											data-testid="opponent-slot-3"
											bind:value={formData.opponentOptions[2].type}
											on:change={handleOptionChange}
											class="form-select"
										>
											{#each playerTypeOptions as option (option.value)}
												<option value={option.value} disabled={option.disabled}
													>{option.label}</option
												>
											{/each}
										</select>
									{/if}
								{/if}
							</div>
						</div>
					{/if}
				</div>

				<!-- Right Panel: Game Settings -->
				<div class="settings-panel">
					<div class="settings-left">
						<div class="form-group">
							<label for="turnTimeLimit" class="form-label">
								<Text style="font-size: 14px; color: #FFFFFF; font-weight: 600;">Game Speed:</Text>
							</label>
							<select
								id="turnTimeLimit"
								bind:value={formData.gameSpeed}
								on:change={handleOptionChange}
								disabled={!isHost}
								class="form-select"
							>
								{#each gameSpeedOptions as option (option.value)}
									<option value={option.value}>{option.label}</option>
								{/each}
							</select>
						</div>

						<div class="form-group">
							<label for="galaxySize" class="form-label">
								<Text style="font-size: 14px; color: #FFFFFF; font-weight: 600;">Galaxy Size:</Text>
							</label>
							<select
								id="galaxySize"
								bind:value={formData.galaxySize}
								on:change={handleOptionChange}
								disabled={!isHost}
								class="form-select"
							>
								{#each galaxySizeOptions as option (option.value)}
									<option value={option.value}>{option.label}</option>
								{/each}
							</select>
						</div>

						<div class="form-group">
							<label for="systemsToGenerate" class="form-label">
								<Text style="font-size: 14px; color: #FFFFFF; font-weight: 600;">
									Number of Systems:
								</Text>
							</label>
							<select
								id="systemsToGenerate"
								bind:value={formData.systemsToGenerate}
								on:change={handleOptionChange}
								disabled={!isHost}
								class="form-select"
							>
								{#each systemsOptions as option (option.value)}
									<option
										value={option.value}
										disabled={option.value < minSystems}
										title={option.value < minSystems
											? `Player ${minSystems} has already joined`
											: undefined}>{option.label}</option
									>
								{/each}
							</select>
						</div>

						<div class="form-group">
							<label for="planetsPerSystem" class="form-label">
								<Text style="font-size: 14px; color: #FFFFFF; font-weight: 600;">
									Planets Per System:
								</Text>
							</label>
							<select
								id="planetsPerSystem"
								bind:value={formData.planetsPerSystem}
								on:change={handleOptionChange}
								disabled={!isHost}
								class="form-select"
							>
								{#each planetsPerSystemOptions as option (option.value)}
									<option value={option.value}>{option.label}</option>
								{/each}
							</select>
						</div>

						<div class="form-group">
							<div class="checkbox-group">
								<input
									type="checkbox"
									bind:checked={formData.distributePlanetsEvenly}
									on:change={handleOptionChange}
									disabled={!isHost}
									class="form-checkbox"
									id="distributePlanets"
								/>
								<label for="distributePlanets" class="checkbox-label">
									<Text style="font-size: 14px; color: #FFFFFF;">Distribute Planets Evenly</Text>
								</label>
							</div>
						</div>

						<div class="form-group">
							<div class="checkbox-group">
								<input
									type="checkbox"
									bind:checked={formData.quickStart}
									on:change={handleOptionChange}
									disabled={!isHost}
									class="form-checkbox"
									id="quickStart"
								/>
								<label for="quickStart" class="checkbox-label">
									<Text style="font-size: 14px; color: #FFFFFF;">Quick Start</Text>
								</label>
							</div>
						</div>
					</div>

					<div class="settings-right">
						<!-- Starfield Canvas Placeholder -->
						<div class="starfield-canvas">
							<canvas width="200" height="170" style="background-color: #000;"></canvas>
						</div>
					</div>
				</div>
			</div>

			<div class="form-actions">
				<Button
					onclick={handleBackToLobby}
					label={$isCompactLayout ? 'Back' : 'Back to Lobby'}
					size={$isCompactLayout ? 'sm' : 'md'}
					variant="outline"
					data-testid="back-to-lobby-btn"
				/>
				{#if isHost}
					<Button
						onclick={handleStartGame}
						label="Start Game"
						size="md"
						variant="primary"
						data-testid="start-game-btn"
					/>
				{:else}
					<Text style="font-size: 14px; color: #94A3B8;">Waiting for host to start the game...</Text
					>
				{/if}
			</div>
		</div>
	</div>
</div>

<style>
	.game-options-container {
		color: white;
		flex: 1;
		display: flex;
		flex-direction: column;
		box-sizing: border-box;
		padding: 1rem;
		position: relative;
		overflow-y: hidden;
	}

	.scrollable-content {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 0;
		right: 0;
		overflow-y: auto;
		padding-right: 0.5rem; /* Space for scrollbar */
	}

	.content-wrapper {
		display: flex;
		flex-direction: column;
		align-items: center;
		max-width: 1200px;
		margin: 0 auto;
		padding: 1rem;
	}

	.form-header {
		text-align: center;
	}

	/* A wrapper only, so compact layouts can hide the subtitle; no box of its own */
	.form-subtitle {
		display: contents;
	}

	.game-options-content {
		display: flex;
		gap: 2rem;
		max-width: 1200px;
		width: 100%;
		background: rgba(0, 0, 0, 0.4);
		backdrop-filter: blur(10px);
		border: 1px solid rgba(0, 255, 255, 0.3);
		border-radius: 12px;
		padding: 2rem;
	}

	.players-panel {
		flex: 1;
		min-width: 300px;
	}

	.settings-panel {
		flex: 1;
		display: flex;
		gap: 2rem;
	}

	.settings-left {
		flex: 1;
	}

	.settings-right {
		width: 200px;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.form-group {
		margin-bottom: 1.5rem;
	}

	.form-label {
		display: block;
		margin-bottom: 0.5rem;
	}

	.form-input,
	.form-select {
		width: 100%;
		padding: 0.75rem;
		border: 1px solid rgba(0, 255, 255, 0.3);
		border-radius: 6px;
		background: rgba(0, 0, 0, 0.4);
		color: #ffffff;
		font-size: 14px;
		transition: border-color 0.2s ease;
	}

	.form-input:focus,
	.form-select:focus {
		outline: none;
		border-color: #00ffff;
		box-shadow: 0 0 0 2px rgba(0, 255, 255, 0.2);
	}

	.form-select {
		cursor: pointer;
	}

	.player-row {
		display: flex;
		align-items: center;
		gap: 1rem;
	}

	.player-name {
		min-width: 120px;
		font-weight: bold;
		color: #00ffff;
	}

	.player-name.connected-player {
		color: #10b981; /* Green color for connected players */
		font-weight: 600;
	}

	.checkbox-group {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}

	.form-checkbox {
		width: 16px;
		height: 16px;
		accent-color: #00ffff;
	}

	.checkbox-label {
		cursor: pointer;
	}

	.starfield-canvas {
		border: 1px solid rgba(0, 255, 255, 0.3);
		border-radius: 6px;
		overflow: hidden;
	}

	.form-actions {
		display: flex;
		gap: 1rem;
		justify-content: center;
		align-items: center;
		max-width: 1200px;
		width: 100%;
		padding: 1rem;
		margin-top: 1rem;
		background: rgba(0, 0, 0, 0.3);
		border-radius: 8px;
		border: 1px solid rgba(0, 255, 255, 0.2);
	}

	input:disabled,
	select:disabled {
		background: rgba(0, 0, 0, 0.6);
		color: #888;
		cursor: not-allowed;
		border-color: rgba(255, 255, 255, 0.1);
	}

	/* Touch sizing (the touch: variant in app.css): the checkbox row is the 44px tap target */
	:global([data-compact]) .checkbox-group {
		min-height: 2.75rem;
		gap: 0.75rem;
	}

	:global([data-compact]) .form-checkbox {
		width: 24px;
		height: 24px;
		flex-shrink: 0;
	}

	@media (pointer: coarse) {
		.checkbox-group {
			min-height: 2.75rem;
			gap: 0.75rem;
		}

		.form-checkbox {
			width: 24px;
			height: 24px;
			flex-shrink: 0;
		}
	}

	/* Compact layouts (phones, small tablets): one column, no placeholder, and the actions
	   pinned to the bottom so Start Game is always in reach */
	:global([data-compact]) .game-options-container {
		padding: 0.5rem;
	}

	:global([data-compact]) .scrollable-content {
		padding-right: 0;
	}

	:global([data-compact]) .content-wrapper {
		padding: 0 0.25rem;
		min-height: 100%;
	}

	:global([data-compact]) .form-subtitle {
		display: none;
	}

	:global([data-compact]) .form-header {
		margin-bottom: 0.5rem;
	}

	:global([data-compact]) .game-options-content {
		flex-direction: column;
		gap: 0;
		padding: 1rem;
	}

	:global([data-compact]) .players-panel {
		min-width: 0;
	}

	:global([data-compact]) .settings-panel {
		flex-direction: column;
		gap: 0;
	}

	:global([data-compact]) .settings-right {
		display: none;
	}

	:global([data-compact]) .form-group {
		margin-bottom: 1rem;
	}

	:global([data-compact]) .player-row {
		flex-wrap: wrap;
		gap: 0.5rem;
	}

	:global([data-compact]) .form-actions {
		position: sticky;
		bottom: 0;
		z-index: 1;
		flex-direction: row;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-top: auto;
		padding: 0.5rem;
		background: rgba(10, 10, 20, 0.95);
	}

	/* Responsive Design */
	@media (max-width: 768px) {
		.game-options-content {
			flex-direction: column;
		}

		.settings-panel {
			flex-direction: column;
		}

		.settings-right {
			width: 100%;
		}

		.form-actions {
			flex-direction: column;
		}
	}
</style>
