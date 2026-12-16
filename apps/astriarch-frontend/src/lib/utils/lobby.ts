import { OpponentOptionType, type IGame } from 'astriarch-engine';

/** Total seats: host plus every opponent slot that is not CLOSED. Falls back to 4 when options are missing. */
export function getMaxPlayers(game: Pick<IGame, 'gameOptions'>): number {
	const openSlots = game.gameOptions?.opponentOptions?.filter(
		(o) => o.type !== OpponentOptionType.CLOSED
	).length;
	return 1 + (openSlots ?? 3);
}

/**
 * Seats a human can still take: Open slots within the system count (slot i is position i + 1, and only
 * systemsToGenerate - 1 opponent slots get a home planet) that no player holds. A joined guest's slot is
 * stored as HUMAN, so it no longer counts. Without opponentOptions (legacy lobbies) the server seats a
 * guest at players.length, so the seats left are systemsToGenerate - players.length.
 * Keep in sync with firstOpenSlotIndex/slotsInPlay in
 * apps/astriarch-backend/src/controllers/GameControllerWebSocket.ts.
 */
export function getOpenSeats(game: Pick<IGame, 'gameOptions' | 'players'>): number {
	const systems = game.gameOptions?.systemsToGenerate || 4;
	const players = game.players ?? [];
	const slots = game.gameOptions?.opponentOptions;
	if (!Array.isArray(slots)) {
		return Math.max(0, systems - players.length);
	}
	const inPlay = Math.max(0, Math.min(slots.length, systems - 1));
	let open = 0;
	for (let i = 0; i < inPlay; i++) {
		if (slots[i]?.type === OpponentOptionType.OPEN && !players.some((p) => p.position === i + 1)) {
			open++;
		}
	}
	return open;
}

/** Players joined plus the seats still open: the denominator for the lobby's "n/m" counter. */
export function getHumanSeats(game: Pick<IGame, 'gameOptions' | 'players'>): number {
	return (game.players?.length ?? 0) + getOpenSeats(game);
}
