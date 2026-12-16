import { OpponentOptionType, type IGame } from 'astriarch-engine';

/**
 * Opponent slots that get a home planet: at most systemsToGenerate - 1 (slot i is position i + 1).
 * Keep in sync with slotsInPlay in apps/astriarch-backend/src/controllers/GameControllerWebSocket.ts.
 */
function slotsInPlay(gameOptions: IGame['gameOptions'] | undefined): number {
	const slots = gameOptions?.opponentOptions;
	if (!Array.isArray(slots)) return 0;
	return Math.max(0, Math.min(slots.length, (gameOptions?.systemsToGenerate || 4) - 1));
}

/**
 * Total seats: host plus every non-CLOSED opponent slot within the system count. Without
 * opponentOptions it falls back to the system count (4 when gameOptions is missing).
 */
export function getMaxPlayers(game: Pick<IGame, 'gameOptions'>): number {
	const slots = game.gameOptions?.opponentOptions;
	if (!Array.isArray(slots)) return game.gameOptions?.systemsToGenerate || 4;
	const inPlay = slotsInPlay(game.gameOptions);
	let seats = 1;
	for (let i = 0; i < inPlay; i++) {
		if (slots[i]?.type !== OpponentOptionType.CLOSED) seats++;
	}
	return seats;
}

/**
 * Seats a human can still take: Open slots within the system count (slot i is position i + 1, and only
 * systemsToGenerate - 1 opponent slots get a home planet) that no player holds. A joined guest's slot is
 * stored as HUMAN, so it no longer counts. Without opponentOptions (legacy lobbies) the server seats a
 * guest at players.length, so the seats left are systemsToGenerate - players.length. A game that is not
 * waiting for players has no seats left.
 * Keep in sync with firstOpenSlotIndex/slotsInPlay in
 * apps/astriarch-backend/src/controllers/GameControllerWebSocket.ts.
 */
export function getOpenSeats(game: Pick<IGame, 'gameOptions' | 'players' | 'status'>): number {
	if (game.status !== 'waiting_for_players') return 0;
	const systems = game.gameOptions?.systemsToGenerate || 4;
	const players = game.players ?? [];
	const slots = game.gameOptions?.opponentOptions;
	if (!Array.isArray(slots)) {
		return Math.max(0, systems - players.length);
	}
	const inPlay = slotsInPlay(game.gameOptions);
	let open = 0;
	for (let i = 0; i < inPlay; i++) {
		if (slots[i]?.type === OpponentOptionType.OPEN && !players.some((p) => p.position === i + 1)) {
			open++;
		}
	}
	return open;
}

/** Players joined plus the seats still open: the denominator for the lobby's "n/m" counter. */
export function getHumanSeats(game: Pick<IGame, 'gameOptions' | 'players' | 'status'>): number {
	return (game.players?.length ?? 0) + getOpenSeats(game);
}
