import { describe, it, expect } from 'vitest';
import { getDefaultServerGameOptions, OpponentOptionType, type IGame } from 'astriarch-engine';
import {
	canJoinLobbyGame,
	getHumanSeats,
	getGalaxySizeLabel,
	getGameSpeedLabel,
	getMaxPlayers,
	getOpenSeats,
	isLobbyGameFull,
	hostFormAfterJoin,
	minSystemsForPlayers
} from './lobby';

describe('getMaxPlayers', () => {
	it('returns 4 for default game options', () => {
		expect(getMaxPlayers({ gameOptions: getDefaultServerGameOptions({}) })).toBe(4);
	});

	it('excludes CLOSED slots in a two-system game', () => {
		const gameOptions = getDefaultServerGameOptions({
			systemsToGenerate: 2,
			opponentOptions: [
				{ name: '', type: OpponentOptionType.OPEN },
				{ name: '', type: OpponentOptionType.CLOSED },
				{ name: '', type: OpponentOptionType.CLOSED }
			]
		});
		expect(getMaxPlayers({ gameOptions })).toBe(2);
	});

	it('counts only the slots in play in a two-system game', () => {
		const gameOptions = getDefaultServerGameOptions({ systemsToGenerate: 2 });
		expect(getMaxPlayers({ gameOptions })).toBe(2);
	});

	it('falls back to 4 when opponentOptions is missing', () => {
		const gameOptions = {
			...getDefaultServerGameOptions({}),
			opponentOptions: undefined
		} as unknown as IGame['gameOptions'];
		expect(getMaxPlayers({ gameOptions })).toBe(4);
	});

	it('falls back to 4 when gameOptions is missing', () => {
		expect(getMaxPlayers({} as Pick<IGame, 'gameOptions'>)).toBe(4);
	});

	it('counts human and computer slots as seats', () => {
		const gameOptions = getDefaultServerGameOptions({
			opponentOptions: [
				{ name: '', type: OpponentOptionType.HUMAN },
				{ name: '', type: OpponentOptionType.EASY_COMPUTER },
				{ name: '', type: OpponentOptionType.CLOSED }
			]
		});
		expect(getMaxPlayers({ gameOptions })).toBe(3);
	});
});

describe('getOpenSeats', () => {
	const host = { name: 'Host', position: 0 };
	const guestAt = (position: number) => ({ name: 'Guest', position });
	const gameOf = (
		gameOptions: IGame['gameOptions'],
		players: { name: string; position: number }[],
		status: IGame['status'] = 'waiting_for_players'
	) =>
		({ gameOptions, players, status }) as unknown as Pick<
			IGame,
			'gameOptions' | 'players' | 'status'
		>;

	it('gives 1 for default options with only the host', () => {
		expect(getOpenSeats(gameOf(getDefaultServerGameOptions({}), [host]))).toBe(1);
	});

	it('gives 0 for default options once a guest has joined (slot stored as HUMAN)', () => {
		const gameOptions = getDefaultServerGameOptions({
			opponentOptions: [
				{ name: 'Guest', type: OpponentOptionType.HUMAN },
				{ name: '', type: OpponentOptionType.HARD_COMPUTER },
				{ name: '', type: OpponentOptionType.EXPERT_COMPUTER }
			]
		});
		const game = gameOf(gameOptions, [host, guestAt(1)]);
		expect(getOpenSeats(game)).toBe(0);
		expect(getHumanSeats(game)).toBe(2);
	});

	it('gives 0 when a guest holds the only Open position', () => {
		const gameOptions = getDefaultServerGameOptions({});
		expect(getOpenSeats(gameOf(gameOptions, [host, guestAt(1)]))).toBe(0);
	});

	it('ignores an Open slot past the system count', () => {
		const gameOptions = getDefaultServerGameOptions({
			systemsToGenerate: 2,
			opponentOptions: [
				{ name: '', type: OpponentOptionType.EASY_COMPUTER },
				{ name: '', type: OpponentOptionType.OPEN },
				{ name: '', type: OpponentOptionType.CLOSED }
			]
		});
		expect(getOpenSeats(gameOf(gameOptions, [host]))).toBe(0);
	});

	it('counts the seats left in a legacy lobby without opponentOptions', () => {
		const gameOptions = {
			...getDefaultServerGameOptions({}),
			systemsToGenerate: 4,
			opponentOptions: undefined
		} as unknown as IGame['gameOptions'];
		expect(getOpenSeats(gameOf(gameOptions, [host]))).toBe(3);
	});

	it('gives 0 for a started game with an unjoined Open slot, so seats equal players', () => {
		const game = gameOf(getDefaultServerGameOptions({}), [host], 'in_progress');
		expect(getOpenSeats(game)).toBe(0);
		expect(getHumanSeats(game)).toBe(1);
	});

	it('gives 0 for a completed game', () => {
		expect(getOpenSeats(gameOf(getDefaultServerGameOptions({}), [host], 'completed'))).toBe(0);
	});
});

describe('canJoinLobbyGame and isLobbyGameFull (#107)', () => {
	const host = { name: 'Host', position: 0 };
	const guest = { name: 'Guest', position: 1 };
	const fullOptions = getDefaultServerGameOptions({
		opponentOptions: [
			{ name: 'Guest', type: OpponentOptionType.HUMAN },
			{ name: '', type: OpponentOptionType.CLOSED },
			{ name: '', type: OpponentOptionType.CLOSED }
		]
	});
	type JoinGame = Parameters<typeof canJoinLobbyGame>[0];
	const gameOf = (overrides: Partial<JoinGame>): JoinGame =>
		({
			gameOptions: getDefaultServerGameOptions({}),
			players: [host],
			status: 'waiting_for_players',
			...overrides
		}) as JoinGame;

	it('offers Join on a game with an open seat', () => {
		const game = gameOf({ isMember: false });
		expect(canJoinLobbyGame(game)).toBe(true);
		expect(isLobbyGameFull(game)).toBe(false);
	});

	it('hides Join on a full game from a player who is not in it', () => {
		const game = gameOf({ gameOptions: fullOptions, players: [host, guest], isMember: false });
		expect(canJoinLobbyGame(game)).toBe(false);
		expect(isLobbyGameFull(game)).toBe(true);
	});

	it('treats a missing isMember as not a member', () => {
		const game = gameOf({ gameOptions: fullOptions, players: [host, guest] });
		expect(canJoinLobbyGame(game)).toBe(false);
	});

	it('keeps Join on a full game for its own players, who return through it', () => {
		const game = gameOf({ gameOptions: fullOptions, players: [host, guest], isMember: true });
		expect(canJoinLobbyGame(game)).toBe(true);
		expect(isLobbyGameFull(game)).toBe(false);
	});

	it('offers no Join and no Full note once the game has started', () => {
		for (const status of ['in_progress', 'completed'] as const) {
			const game = gameOf({ status, isMember: true });
			expect(canJoinLobbyGame(game)).toBe(false);
			expect(isLobbyGameFull(game)).toBe(false);
		}
	});
});

describe('minSystemsForPlayers (#106)', () => {
	it('needs 1 system for no players and for the host alone', () => {
		expect(minSystemsForPlayers(undefined)).toBe(1);
		expect(minSystemsForPlayers([{ position: 0 }])).toBe(1);
	});

	it('needs position + 1 systems for the highest joined position', () => {
		expect(minSystemsForPlayers([{ position: 0 }, { position: 1 }])).toBe(2);
		expect(minSystemsForPlayers([{ position: 0 }, { position: 3 }, { position: 1 }])).toBe(4);
	});

	it('ignores AI players, as the server does', () => {
		expect(minSystemsForPlayers([{ position: 0 }, { position: 3, isAI: true }])).toBe(1);
		expect(minSystemsForPlayers([{ position: 1 }, { position: 3, isAI: true }])).toBe(2);
	});
});

describe('hostFormAfterJoin (#108)', () => {
	const open = { name: '', type: OpponentOptionType.OPEN };
	const closed = { name: '', type: OpponentOptionType.CLOSED };
	const human = { name: 'Guest', type: OpponentOptionType.HUMAN };

	it('returns null when the form already has enough systems', () => {
		const form = { systemsToGenerate: 3, opponentOptions: [open, closed, closed] };
		expect(hostFormAfterJoin(form, { systemsToGenerate: 3 }, 3)).toBeNull();
		expect(hostFormAfterJoin(form, { systemsToGenerate: 4 }, 2)).toBeNull();
	});

	it("takes the server's count and slots when a join raised the minimum", () => {
		// The host picked 2 systems (closing slot 2 locally) as a guest joined Player 3
		const form = { systemsToGenerate: 2, opponentOptions: [open, closed, closed] };
		const server = { systemsToGenerate: 3, opponentOptions: [open, human, closed] };

		const fix = hostFormAfterJoin(form, server, 3);

		expect(fix).toEqual({ systemsToGenerate: 3, opponentOptions: [open, human, closed] });
		expect(fix!.opponentOptions).not.toBe(server.opponentOptions);
	});

	it('never goes below minSystems, even for a legacy server count below it', () => {
		const form = { systemsToGenerate: 2, opponentOptions: [open, closed, closed] };
		expect(hostFormAfterJoin(form, { systemsToGenerate: 2 }, 3)!.systemsToGenerate).toBe(3);
		expect(hostFormAfterJoin(form, undefined, 3)!.systemsToGenerate).toBe(3);
	});

	it("keeps the form's slots when the server sent none", () => {
		const form = { systemsToGenerate: 2, opponentOptions: [open, closed, closed] };
		expect(hostFormAfterJoin(form, { systemsToGenerate: 3 }, 3)!.opponentOptions).toBe(
			form.opponentOptions
		);
	});
});

describe('getGalaxySizeLabel and getGameSpeedLabel', () => {
	it('names every galaxy size', () => {
		expect([1, 2, 3, 4].map(getGalaxySizeLabel)).toEqual(['Tiny', 'Small', 'Medium', 'Large']);
	});

	it('names every game speed', () => {
		expect([1, 2, 3, 4, 5].map(getGameSpeedLabel)).toEqual([
			'Very Slow',
			'Slow',
			'Normal',
			'Fast',
			'Very Fast'
		]);
	});

	it('uses the server defaults when the option is missing', () => {
		expect(getGalaxySizeLabel(undefined)).toBe('Small');
		expect(getGameSpeedLabel(undefined)).toBe('Normal');
	});

	it('says Unknown for a value it does not know', () => {
		expect(getGalaxySizeLabel(9)).toBe('Unknown');
		expect(getGameSpeedLabel(0)).toBe('Unknown');
	});
});
