import { GameController, type ClientModelData, type GameSpeed } from 'astriarch-engine';

/** The game's clock when the server resumed it after a pause (GAME_RESUMED, #100). */
export interface ResumeClock {
	/** The server time (ms since the epoch) the game resumed at. */
	resumedAt: number;
	/** The game's cycle at resumedAt. */
	resumeCycle: number;
	/** The game's speed at resume; it may have changed during the pause. */
	gameSpeed?: GameSpeed;
}

/**
 * The model re-anchored on the server's resume clock, for a client that stayed connected
 * through a pause. Its loop stopped during the pause but its snapshot time did not move, so the
 * first tick after resuming would count the whole pause as game time; the server never played
 * it. The model keeps its cycle (its fleets and production are at that cycle), and its snapshot
 * time becomes the time the server's clock reaches that cycle:
 * `resumedAt + (currentCycle - resumeCycle) * msPerCycle`. A client a little ahead of the server
 * holds until the server catches up; one behind catches up on the next tick. The same re-anchor
 * as a late speed switch (see gameSpeedSwitch.ts).
 */
export function reanchorOnResume(cgm: ClientModelData, clock: ResumeClock): ClientModelData {
	const gameSpeed = clock.gameSpeed ?? cgm.gameOptions.gameSpeed;
	const msPerCycle =
		GameController.GAME_SPEED_MS_PER_CYCLE[gameSpeed] || GameController.MS_PER_CYCLE_DEFAULT;
	return {
		...cgm,
		gameOptions: { ...cgm.gameOptions, gameSpeed },
		lastSnapshotTime: clock.resumedAt + (cgm.currentCycle - clock.resumeCycle) * msPerCycle
	};
}
