import {
	GalaxySizeOption,
	GameSpeed,
	OpponentOptionType,
	type IGame,
	type IPlayer
} from 'astriarch-engine';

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

/**
 * Whether the lobby offers Join for a game: it is waiting for players, and the viewer is already one
 * of them (the host, or a guest who went back to the lobby, returns through Join) or a seat is open.
 */
export function canJoinLobbyGame(
	game: Pick<IGame, 'gameOptions' | 'players' | 'status' | 'isMember'>
): boolean {
	if (game.status !== 'waiting_for_players') return false;
	return game.isMember === true || getOpenSeats(game) > 0;
}

/** A waiting game the viewer isn't in and has no open seat: the lobby shows it as full. */
export function isLobbyGameFull(
	game: Pick<IGame, 'gameOptions' | 'players' | 'status' | 'isMember'>
): boolean {
	return game.status === 'waiting_for_players' && !canJoinLobbyGame(game);
}

/**
 * The fewest systems that still give every joined human a home planet: position p needs p + 1
 * systems. AI players are skipped, as on the server (computers are added at the start).
 * Keep in sync with minSystemsForPlayers in apps/astriarch-backend/src/controllers/GameControllerWebSocket.ts.
 */
export function minSystemsForPlayers(
	players: (Pick<IPlayer, 'position'> & { isAI?: boolean })[] | undefined
): number {
	let highest = 0;
	for (const p of players ?? []) {
		if (!p.isAI && p.position > highest) highest = p.position;
	}
	return highest + 1;
}

/**
 * The host's form fields to take from the server when a join raised the minimum system count above
 * what the form holds (the server refuses the form's count, and every later change would resend it).
 * Returns null when the form's count is still valid. Otherwise the server's count (never below
 * minSystems) and its opponent slots, which also undoes the slots the form closed locally for the
 * lower count.
 */
export function hostFormAfterJoin(
	form: { systemsToGenerate: number; opponentOptions: unknown[] },
	serverOptions: { systemsToGenerate?: number; opponentOptions?: unknown[] } | undefined,
	minSystems: number
): { systemsToGenerate: number; opponentOptions: unknown[] } | null {
	if (form.systemsToGenerate >= minSystems) return null;
	return {
		systemsToGenerate: Math.max(minSystems, serverOptions?.systemsToGenerate ?? minSystems),
		opponentOptions: Array.isArray(serverOptions?.opponentOptions)
			? serverOptions.opponentOptions.map((o) => (o && typeof o === 'object' ? { ...o } : o))
			: form.opponentOptions
	};
}

/** Display names for the galaxy sizes, shared by the lobby and the game-options screen. */
export const GALAXY_SIZE_LABELS: Record<GalaxySizeOption, string> = {
	[GalaxySizeOption.TINY]: 'Tiny',
	[GalaxySizeOption.SMALL]: 'Small',
	[GalaxySizeOption.MEDIUM]: 'Medium',
	[GalaxySizeOption.LARGE]: 'Large'
};

/** Display names for the game speeds, shared by the lobby and the game-options screen. */
export const GAME_SPEED_LABELS: Record<GameSpeed, string> = {
	[GameSpeed.SLOWEST]: 'Very Slow',
	[GameSpeed.SLOW]: 'Slow',
	[GameSpeed.NORMAL]: 'Normal',
	[GameSpeed.FAST]: 'Fast',
	[GameSpeed.FASTEST]: 'Very Fast'
};

/** The galaxy size's name; a missing size is the server default (Small). */
export function getGalaxySizeLabel(galaxySize: number | undefined): string {
	return (
		GALAXY_SIZE_LABELS[(galaxySize ?? GalaxySizeOption.SMALL) as GalaxySizeOption] ?? 'Unknown'
	);
}

/** The game speed's name; a missing speed is the server default (Normal). */
export function getGameSpeedLabel(gameSpeed: number | undefined): string {
	return GAME_SPEED_LABELS[(gameSpeed ?? GameSpeed.NORMAL) as GameSpeed] ?? 'Unknown';
}
