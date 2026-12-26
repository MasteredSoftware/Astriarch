import { hasBattleReport, type ActivityLogEntry } from '#lib/stores/activityStore.ts';
import type { GameView } from '#lib/stores/navigationStore.ts';
import type { GameNotification } from '#lib/stores/multiplayerGameStore.ts';

/** How many toasts show at once. */
export const MAX_TOASTS = 3;

/**
 * The notifications to show as toasts, newest last. In a game, events go to the event log and
 * only feedback on the player's own action pops up: errors, and anything flagged
 * `toastInGame` (#115). Elsewhere (lobby) every notification is a toast.
 */
export function selectToasts(
	notifications: readonly GameNotification[],
	inGame: boolean,
	max: number = MAX_TOASTS
): GameNotification[] {
	const shown = inGame
		? notifications.filter((n) => n.type === 'error' || n.toastInGame)
		: notifications;
	return shown.slice(-max);
}

/** How many entries the in-game event log keeps on screen; the Activity view has the rest. */
export const EVENT_LOG_MAX_ENTRIES = 50;

/** Entry types that flash when they arrive, so they stand out from routine events. */
const URGENT_TYPES: ReadonlySet<ActivityLogEntry['type']> = new Set(['battle', 'error']);

export function isUrgentEntry(entry: ActivityLogEntry): boolean {
	return URGENT_TYPES.has(entry.type);
}

/**
 * The newest `max` entries of the activity log (stored newest first), oldest first, so the
 * log reads top to bottom with the newest entry at the bottom.
 */
export function recentEntries(
	log: readonly ActivityLogEntry[],
	max: number = EVENT_LOG_MAX_ENTRIES
): ActivityLogEntry[] {
	return log.slice(0, max).reverse();
}

/**
 * How many entries were added after `previousNewestId`, given the entries oldest first.
 * All of them if that id is gone (it scrolled out of the window, or there was none).
 */
export function countAddedSince(
	entries: readonly ActivityLogEntry[],
	previousNewestId: string | undefined
): number {
	if (previousNewestId === undefined) return entries.length;
	const i = entries.findIndex((e) => e.id === previousNewestId);
	return i === -1 ? entries.length : entries.length - 1 - i;
}

/** The message split round the first mention of the planet name, to highlight it. */
export interface PlanetMention {
	before: string;
	planet: string;
	after: string;
}

export function splitOnPlanetName(
	message: string,
	planetName: string | undefined
): PlanetMention | null {
	if (!planetName) return null;
	const i = message.indexOf(planetName);
	if (i === -1) return null;
	return {
		before: message.slice(0, i),
		planet: planetName,
		after: message.slice(i + planetName.length)
	};
}

/** Wall-clock time as 24-hour HH:MM: short enough for the log's time column in any locale. */
export function formatClockTime(timestamp: number): string {
	const d = new Date(timestamp);
	return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** What clicking an event log entry does: select a planet, open a battle report, switch view. */
export interface EntryClickAction {
	selectPlanetId?: number;
	focusActivityId?: string;
	view?: GameView;
}

export function entryClickAction(entry: ActivityLogEntry): EntryClickAction {
	const action: EntryClickAction = {};
	if (entry.planetId !== undefined) action.selectPlanetId = entry.planetId;
	if (hasBattleReport(entry)) {
		// A battle: also open its report in the Activity view (#125)
		action.focusActivityId = entry.id;
		action.view = 'activity';
	} else if (entry.planetId === undefined && entry.type === 'chat') {
		action.view = 'activity';
	}
	return action;
}

export function isClickableEntry(entry: ActivityLogEntry): boolean {
	return Object.keys(entryClickAction(entry)).length > 0;
}
