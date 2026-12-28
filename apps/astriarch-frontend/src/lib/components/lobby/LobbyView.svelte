<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { Text, Button } from '#lib/components/astriarch/index.ts';
	import { webSocketService, type IGame } from '#lib/services/websocket.ts';
	import { multiplayerGameStore } from '#lib/stores/multiplayerGameStore.ts';
	import GameList from './GameList.svelte';
	import GameDetails from './GameDetails.svelte';
	import GameOptionsView from './GameOptionsView.svelte';
	import { getDefaultServerGameOptions } from 'astriarch-engine';
	import { isCompactLayout } from '#lib/stores/layoutStore.ts';

	let games: IGame[] = [];
	// The selection is kept by id and looked up in the latest list, so the details panel shows
	// another player's option changes and joins as they arrive (and clears if the game goes away)
	let selectedGameId: string | null = null;
	$: selectedGame = (selectedGameId && games.find((game) => game._id === selectedGameId)) || null;
	let isConnected = false;
	let currentView = 'lobby'; // 'lobby' | 'game_options' | 'game'
	let gameId = '';
	let currentGame: IGame | null = null;
	let currentPlayerName = '';
	let currentPlayerPosition = 0;
	let isCurrentPlayerHost = false;

	let unsubscribeWebSocket: (() => void) | null = null;

	onMount(() => {
		console.log('LobbyView mounted');
		// Subscribe to multiplayer game store state
		unsubscribeWebSocket = multiplayerGameStore.subscribe((state) => {
			console.log('Store state updated:', state);
			const wasConnected = isConnected;
			isConnected = state.connected;
			currentPlayerName = state.playerName || '';
			console.log('Store updated - currentPlayerName:', currentPlayerName);
			console.log('Store updated - playerPosition:', state.playerPosition);

			// Update games list when we receive game updates
			games = state.availableGames;

			// Handle view transitions
			currentView = state.currentView;
			gameId = state.gameId || '';

			// Find current game if we have a gameId
			if (gameId) {
				currentGame = games.find((game) => game._id === gameId) || null;
				console.log('Current game updated:', currentGame);

				// Use the player position from the store (set by backend responses)
				if (currentGame && state.playerPosition !== null) {
					currentPlayerPosition = state.playerPosition;
					isCurrentPlayerHost = currentPlayerPosition === 0;
					console.log(
						'Using stored player position:',
						currentPlayerPosition,
						'Is host:',
						isCurrentPlayerHost
					);
				}
			}

			// Request games list when connection is first established
			if (!wasConnected && isConnected) {
				console.log('WebSocket connected, requesting games list...');
				requestGamesList();
			}
		});

		// Connect if not already connected
		if (!isConnected) {
			console.log('Attempting to connect to WebSocket...');
			webSocketService.connect();
		} else {
			// Already connected, request games list immediately
			requestGamesList();
		}
	});

	onDestroy(() => {
		if (unsubscribeWebSocket) {
			unsubscribeWebSocket();
		}
	});

	function requestGamesList() {
		if (isConnected) {
			console.log('Requesting games list...');
			webSocketService.listGames();
		} else {
			console.log('Cannot request games list - WebSocket not connected');
		}
	}

	// Compact layouts show the list or the chosen game's details, one at a time
	function handleBackToList() {
		selectedGameId = null;
	}

	function handleGameSelect(event: CustomEvent<IGame>) {
		selectedGameId = event.detail._id;
	}

	function handleJoinGame(event: CustomEvent<IGame>) {
		const game = event.detail;
		webSocketService.joinGame(game._id);
	}

	function handleResumeGame(event: CustomEvent<IGame>) {
		const game = event.detail;
		console.log('Resuming game:', game._id);
		webSocketService.resumeGame(game._id);
	}

	function handleCreateGame() {
		console.log('Create game button clicked - creating game directly');
		console.log('Connected:', isConnected);
		console.log('Current view:', currentView);

		if (!isConnected) {
			console.log('Cannot create game - not connected to server');
			return;
		}

		// Create game with default options - this will trigger transition to game_options view
		const defaultGameOptions = getDefaultServerGameOptions({});

		console.log('Calling webSocketService.createGame with options:', defaultGameOptions);
		webSocketService.createGame(defaultGameOptions);
	}

	function handleStartGame() {
		webSocketService.startGame();
	}

	function handleBackToLobby() {
		multiplayerGameStore.setCurrentView('lobby');
		multiplayerGameStore.setGameJoined(false);
		multiplayerGameStore.setGameId(null);
		multiplayerGameStore.setPlayerPosition(null); // Reset player position
		currentGame = null;
		requestGamesList();
	}
</script>

<div
	class="lobby-container {currentView === 'lobby' ? 'lobby-view' : 'game-options-view'}"
	data-testid={currentView === 'lobby' ? 'view-lobby' : 'view-game-options'}
>
	<!-- Connection Status -->
	{#if !isConnected}
		<div class="connection-status" data-testid="connection-status">
			<Text style="color: #F59E0B; font-size: 14px;">Connecting to server...</Text>
		</div>
	{/if}

	<!-- Lobby Header -->
	{#if currentView === 'lobby'}
		<header class="lobby-header">
			<Text
				style="font-size: {$isCompactLayout
					? 24
					: 32}px; font-weight: bold; color: #00FFFF; text-shadow: 0 0 10px rgba(0,255,255,0.5);"
			>
				LOBBY
			</Text>
			{#if !$isCompactLayout}
				<Text style="font-size: 16px; color: #94A3B8; margin-top: 8px;">
					Join an existing game or create a new one
				</Text>
			{/if}
		</header>
	{/if}

	<!-- Main Content -->
	<div class="lobby-content {currentView === 'game_options' ? 'full-width' : ''}">
		{#if currentView === 'lobby'}
			<!-- Regular Lobby View -->
			<!-- Game Selection Interface -->
			<div class="game-selection" class:single={$isCompactLayout}>
				<!-- Left Panel - Game List -->
				{#if !$isCompactLayout || !selectedGame}
					<div class="game-list-panel">
						<div class="panel-header">
							<Text style="font-size: 18px; color: #00FFFF; font-weight: 600;">
								Available Games ({games.length})
							</Text>
							<Button
								label={$isCompactLayout ? 'New Game' : 'Create New Game'}
								size="md"
								variant="primary"
								onclick={handleCreateGame}
								disabled={!isConnected}
								data-testid="create-game-btn"
							/>
						</div>
						<div class="panel-content">
							<GameList {games} {selectedGame} on:gameSelect={handleGameSelect} />
						</div>
					</div>
				{/if}

				<!-- Right Panel - Game Details -->
				{#if !$isCompactLayout || selectedGame}
					<div class="game-details-panel">
						<div class="panel-header">
							{#if $isCompactLayout}
								<button
									type="button"
									class="back-to-list"
									data-testid="lobby-back-to-list"
									on:click={handleBackToList}
								>
									‹ Games
								</button>
							{/if}
							<Text style="font-size: 18px; color: #00FFFF; font-weight: 600;">Game Details</Text>
						</div>
						<div class="panel-content">
							<GameDetails
								game={selectedGame}
								on:joinGame={handleJoinGame}
								on:resumeGame={handleResumeGame}
							/>
						</div>
					</div>
				{/if}
			</div>
		{:else if currentView === 'game_options'}
			<!-- Game Options Configuration View -->
			{#if currentGame && gameId}
				<GameOptionsView
					{gameId}
					gameOptions={currentGame.gameOptions}
					playerPosition={currentPlayerPosition}
					isHost={isCurrentPlayerHost}
					connectedPlayers={currentGame.players || []}
					on:startGame={handleStartGame}
					on:backToLobby={handleBackToLobby}
				/>
			{:else}
				<div style="text-align: center; padding: 2rem;">
					<Text style="color: #F59E0B;">Loading game configuration...</Text>
				</div>
			{/if}
		{/if}
	</div>
</div>

<style>
	/* Fills the space the page gives it (see the lobby wrapper in routes/+page.svelte); the panels
	   share that height, so the details' actions stay on screen without scrolling the page */
	.lobby-container {
		flex: 1;
		min-height: 0;
		color: white;
		background: linear-gradient(135deg, #0a0a0a 0%, #1a1a2e 50%, #16213e 100%);
		display: flex;
		flex-direction: column;
	}

	.lobby-container.lobby-view {
		padding: 2rem;
	}

	.lobby-container.game-options-view {
		padding: 0;
	}

	.connection-status {
		position: fixed;
		top: 1rem;
		right: 1rem;
		padding: 0.5rem 1rem;
		background: rgba(245, 158, 11, 0.1);
		border: 1px solid #f59e0b;
		border-radius: 6px;
		z-index: 100;
	}

	.lobby-header {
		text-align: center;
		margin-bottom: 0.5rem;
	}

	.lobby-content {
		position: relative;
		width: 100%;
		max-width: 1200px;
		margin: 0 auto;
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}

	.lobby-content.full-width {
		max-width: none;
		margin: 0;
		width: 100%;
	}

	.game-selection {
		display: grid;
		grid-template-columns: 1fr 1fr;
		grid-template-rows: minmax(0, 1fr);
		gap: 2rem;
		flex: 1;
		min-height: 0;
	}

	.game-list-panel,
	.game-details-panel {
		border: 1px solid rgba(0, 255, 255, 0.3);
		border-radius: 12px;
		background: rgba(0, 0, 0, 0.4);
		backdrop-filter: blur(10px);
		display: flex;
		flex-direction: column;
		min-height: 0; /* Allow flex items to shrink */
	}

	.panel-header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 1rem 1.5rem;
		border-bottom: 1px solid rgba(0, 255, 255, 0.2);
		background: rgba(0, 255, 255, 0.05);
	}

	.panel-content {
		flex: 1;
		padding: 1rem 1.5rem;
		overflow-y: auto;
		position: relative;
	}

	/* Compact layouts: one panel at a time, filling the height (the list, or the chosen game) */
	.game-selection.single {
		grid-template-columns: 1fr;
		grid-template-rows: minmax(0, 1fr);
		gap: 0;
	}

	:global([data-compact]) .lobby-container.lobby-view {
		padding: 0.5rem 0.75rem 0.75rem;
	}

	:global([data-compact]) .panel-header {
		flex-direction: row;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		padding: 0.5rem 1rem;
	}

	:global([data-compact]) .panel-content {
		padding: 0.75rem 1rem;
	}

	.back-to-list {
		min-height: 2.75rem;
		padding: 0 0.75rem;
		margin-left: -0.75rem;
		color: #67e8f9;
		font-size: 14px;
	}

	/* Responsive Design */
	@media (max-width: 768px) {
		.lobby-container.lobby-view {
			padding: 1rem;
		}

		/* Stacked: the details get the larger share, and the lobby scrolls only when even the
		   minimum heights don't fit */
		.lobby-container.lobby-view {
			overflow-y: auto;
		}

		.game-selection {
			grid-template-columns: 1fr;
			grid-template-rows: minmax(10rem, 2fr) minmax(16rem, 3fr);
			gap: 1rem;
		}

		.panel-header {
			flex-direction: column;
			gap: 0.5rem;
			align-items: stretch;
		}
	}
</style>
