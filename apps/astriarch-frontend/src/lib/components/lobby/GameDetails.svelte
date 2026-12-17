<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import { Text, Button } from '#lib/components/astriarch/index.ts';
	import type { IGame } from '#lib/services/websocket.ts';
	import {
		canJoinLobbyGame,
		getHumanSeats,
		getGalaxySizeLabel,
		getGameSpeedLabel,
		getMaxPlayers,
		isLobbyGameFull
	} from '#lib/utils/lobby.ts';

	export let game: IGame | null = null;

	const dispatch = createEventDispatcher<{
		joinGame: IGame;
		resumeGame: IGame;
	}>();

	function handleJoinGame() {
		if (game) {
			dispatch('joinGame', game);
		}
	}

	function handleResumeGame() {
		if (game) {
			dispatch('resumeGame', game);
		}
	}

	function formatDate(date: Date | string): string {
		const d = typeof date === 'string' ? new Date(date) : date;
		return (
			d.toLocaleDateString() +
			' ' +
			d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
		);
	}

	function getStatusDisplay(game: IGame): string {
		if (game.status === 'waiting_for_players') return 'Waiting for Players';
		if (game.status === 'in_progress') return 'In Progress';
		if (game.status === 'completed') return 'Completed';
		return 'Unknown';
	}

	function getStatusColor(game: IGame): string {
		if (game.status === 'waiting_for_players') return '#10B981';
		if (game.status === 'in_progress') return '#F59E0B';
		return '#6B7280';
	}

	function canResumeGame(game: IGame): boolean {
		// Can resume if the game is in progress
		// The server already filters to only show games where we're a player
		return game.status === 'in_progress';
	}
</script>

<div class="game-details">
	{#if !game}
		<div class="empty-state">
			<Text style="color: #6B7280; font-size: 14px; text-align: center;">
				Select a game to view details
			</Text>
		</div>
	{:else}
		<div class="details-scroll">
			<!-- Game Header -->
			<div class="game-header">
				<div class="title-section">
					<Text style="font-size: 20px; color: #FFFFFF; font-weight: 700;">
						{game.name}
					</Text>
					<div class="status-badge" style="background-color: {getStatusColor(game)};">
						<Text style="font-size: 12px; color: #FFFFFF; font-weight: 600;">
							{getStatusDisplay(game)}
						</Text>
					</div>
				</div>
			</div>

			<!-- Game Options -->
			<div class="section">
				<Text style="font-size: 16px; color: #FFFFFF; font-weight: 600; margin-bottom: 0.75rem;">
					Game Settings
				</Text>
				<div class="settings-grid">
					<div class="setting-item">
						<Text style="font-size: 12px; color: #6B7280;">Galaxy Size</Text>
						<div data-testid="game-details-galaxy-size">
							<Text style="font-size: 14px; color: #FFFFFF;">
								{getGalaxySizeLabel(game.gameOptions?.galaxySize)}
							</Text>
						</div>
					</div>
					<div class="setting-item">
						<Text style="font-size: 12px; color: #6B7280;">Game Speed</Text>
						<div data-testid="game-details-game-speed">
							<Text style="font-size: 14px; color: #FFFFFF;">
								{getGameSpeedLabel(game.gameOptions?.gameSpeed)}
							</Text>
						</div>
					</div>
					<div class="setting-item">
						<Text style="font-size: 12px; color: #6B7280;">Max Players</Text>
						<div data-testid="game-details-max-players">
							<Text style="font-size: 14px; color: #FFFFFF;">
								{getMaxPlayers(game)}
							</Text>
						</div>
					</div>
					<div class="setting-item">
						<Text style="font-size: 12px; color: #6B7280;">Victory Condition</Text>
						<Text style="font-size: 14px; color: #FFFFFF;">Conquest</Text>
					</div>
				</div>
			</div>

			<!-- Players -->
			<div class="section">
				<Text style="font-size: 16px; color: #FFFFFF; font-weight: 600; margin-bottom: 0.75rem;">
					Players ({game.players?.length || 0}/{getHumanSeats(game)})
				</Text>
				<div class="players-list">
					{#if game.players && game.players.length > 0}
						{#each game.players as player (player.position)}
							<div class="player-item">
								<div class="player-info">
									<Text style="font-size: 14px; color: #FFFFFF;">
										{player.name || 'Unknown Player'}
									</Text>
								</div>
							</div>
						{/each}
					{:else}
						<Text style="font-size: 14px; color: #6B7280;">No players yet</Text>
					{/if}
				</div>
			</div>

			<!-- Game Info -->
			<div class="section">
				<Text style="font-size: 16px; color: #FFFFFF; font-weight: 600; margin-bottom: 0.75rem;">
					Game Information
				</Text>
				<div class="info-grid">
					<div class="info-item">
						<Text style="font-size: 12px; color: #6B7280;">Created</Text>
						<Text style="font-size: 14px; color: #FFFFFF;">
							{formatDate(game.createdAt)}
						</Text>
					</div>
					{#if game.lastActivity}
						<div class="info-item">
							<Text style="font-size: 12px; color: #6B7280;">Last Activity</Text>
							<Text style="font-size: 14px; color: #FFFFFF;">
								{formatDate(game.lastActivity)}
							</Text>
						</div>
					{/if}
				</div>
			</div>
		</div>

		<!-- Actions: pinned below the details so they never scroll out of view -->
		<div class="actions" data-testid="game-details-actions">
			{#if isLobbyGameFull(game)}
				<div data-testid="game-full-note">
					<Text style="font-size: 14px; color: #F59E0B; text-align: center;">
						This game is full
					</Text>
				</div>
			{/if}

			{#if canJoinLobbyGame(game)}
				<Button onclick={handleJoinGame} data-testid="join-game-btn">
					{game.isMember ? 'Return to Game' : 'Join Game'}
				</Button>
			{/if}

			{#if canResumeGame(game)}
				<Button onclick={handleResumeGame} data-testid="resume-game-btn">Resume Game</Button>
			{/if}

			{#if game.status === 'completed'}
				<Text style="font-size: 14px; color: #6B7280; text-align: center;">
					This game has ended
				</Text>
			{/if}
		</div>
	{/if}
</div>

<style>
	.game-details {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 0;
		right: 0;
		display: flex;
		flex-direction: column;
	}

	.empty-state {
		display: flex;
		align-items: center;
		justify-content: center;
		height: 200px;
		border: 2px dashed rgba(107, 114, 128, 0.3);
		border-radius: 8px;
	}

	.details-scroll {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 1rem;
		display: flex;
		flex-direction: column;
		gap: 1.5rem;
	}

	.game-header {
		border-bottom: 1px solid rgba(0, 255, 255, 0.2);
		padding-bottom: 1rem;
	}

	.title-section {
		display: flex;
		align-items: center;
		gap: 0.75rem;
	}

	.status-badge {
		padding: 0.25rem 0.5rem;
		border-radius: 12px;
		font-size: 12px;
	}

	.section {
		display: flex;
		flex-direction: column;
	}

	.settings-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.75rem;
	}

	.setting-item {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		padding: 0.75rem;
		border: 1px solid rgba(0, 255, 255, 0.2);
		border-radius: 6px;
		background: rgba(0, 0, 0, 0.2);
	}

	.players-list {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	.player-item {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 0.75rem;
		border: 1px solid rgba(0, 255, 255, 0.2);
		border-radius: 6px;
		background: rgba(0, 0, 0, 0.2);
	}

	.player-info {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}

	.info-grid {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	.info-item {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 0.5rem 0;
		border-bottom: 1px solid rgba(107, 114, 128, 0.2);
	}

	.info-item:last-child {
		border-bottom: none;
	}

	.actions {
		flex-shrink: 0;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		padding: 0.75rem 1rem;
		border-top: 1px solid rgba(0, 255, 255, 0.2);
	}
</style>
