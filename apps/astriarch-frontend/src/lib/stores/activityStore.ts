import { writable, derived, get } from 'svelte/store';
import { multiplayerGameStore, type GameNotification } from './multiplayerGameStore';
import { planetRefOf } from '#lib/utils/notificationUtils.ts';
import { ClientEventType } from 'astriarch-engine';
import type { PlanetaryConflictData, ClientEvent, ClientNotification } from 'astriarch-engine';

/** Client events whose notification carries a battle report (conflict data). */
const BATTLE_REPORT_EVENT_TYPES: ReadonlySet<ClientEventType> = new Set([
	ClientEventType.FLEET_ATTACK_FAILED,
	ClientEventType.FLEET_DEFENSE_SUCCESS,
	ClientEventType.PLANET_CAPTURED,
	ClientEventType.PLANET_LOST
]);

export interface ActivityLogEntry {
	id: string;
	type: GameNotification['type'];
	message: string;
	timestamp: number;
	category?: string;
	read?: boolean;
	// Parsed planet information for easy access
	planetId?: number;
	planetName?: string;
	// Additional structured data for battle events
	conflictData?: PlanetaryConflictData;
	// Original event/notification data for rich interactions
	clientEvent?: ClientEvent;
	clientNotification?: ClientNotification;
}

export interface ActivityStore {
	activityLog: ActivityLogEntry[];
	unreadCount: number;
}

function createActivityStore() {
	const initialState: ActivityStore = {
		activityLog: [],
		unreadCount: 0
	};

	const { subscribe, set, update } = writable(initialState);

	// The entry the Activity view should open and scroll to when it next shows (#125).
	// A one-shot request: the view clears it once it has acted on it.
	const focusedId = writable<string | null>(null);

	// Ids in the notifications store at the last update. A notification only ever arrives once
	// and leaves when dismissed, so an id not in here is new; keeping only the current ids
	// keeps the set small.
	let currentIds = new Set<string>();

	// Subscribe to notifications from the multiplayerGameStore to automatically add them to the activity log
	multiplayerGameStore.notifications.subscribe((notifications) => {
		const previousIds = currentIds;
		currentIds = new Set(notifications.map((n) => n.id));

		// Only record what happens in a game. Lobby messages ("Game options updated" and so on)
		// are toasts only: the activity log and the in-game event log are about the game (#115).
		// They are skipped as they arrive, so a later in-game update does not pick them up.
		if (get(multiplayerGameStore).currentView !== 'game') return;

		const added = notifications.filter((n) => !previousIds.has(n.id));
		if (added.length === 0) return;

		// Newest first, like the rest of the log
		const newEntries: ActivityLogEntry[] = added.reverse().map((notification) => ({
			id: notification.id,
			type: notification.type,
			message: notification.message,
			timestamp: notification.timestamp,
			read: false,
			// Extract enhanced data from notification
			clientEvent: notification.clientEvent,
			conflictData: notification.conflictData,
			// The notification names its planet; older callers only set it on the event data
			planetId: notification.planetId ?? planetRefOf(notification.clientEvent?.data).planetId,
			planetName: notification.planetName ?? planetRefOf(notification.clientEvent?.data).planetName
		}));

		update((store) => ({
			...store,
			activityLog: [...newEntries, ...store.activityLog],
			unreadCount: store.unreadCount + newEntries.length
		}));
	});

	return {
		subscribe,
		set,
		update,

		/** The entry the Activity view has been asked to open, if any. */
		focusedActivityId: { subscribe: focusedId.subscribe },

		/** Ask the Activity view to open this entry and scroll it into view. */
		focusActivity: (activityId: string) => {
			focusedId.set(activityId);
		},

		clearFocus: () => {
			focusedId.set(null);
		},

		// Add a manual activity entry (for system events, chat events, etc.)
		addActivity: (entry: Omit<ActivityLogEntry, 'id'>) => {
			const newEntry: ActivityLogEntry = {
				...entry,
				id: `activity-${Date.now()}-${Math.random()}`,
				read: false
			};

			update((store) => ({
				...store,
				activityLog: [newEntry, ...store.activityLog],
				unreadCount: store.unreadCount + 1
			}));
		},

		// Mark activities as read
		markAsRead: (activityIds: string[]) => {
			update((store) => {
				const updatedLog = store.activityLog.map((entry) =>
					activityIds.includes(entry.id) ? { ...entry, read: true } : entry
				);
				const newUnreadCount = updatedLog.filter((entry) => !entry.read).length;

				return {
					...store,
					activityLog: updatedLog,
					unreadCount: newUnreadCount
				};
			});
		},

		// Mark all activities as read
		markAllAsRead: () => {
			update((store) => ({
				...store,
				activityLog: store.activityLog.map((entry) => ({ ...entry, read: true })),
				unreadCount: 0
			}));
		},

		// Clear old activities (keep last N entries)
		clearOldActivities: (keepCount: number = 100) => {
			update((store) => {
				const sortedLog = [...store.activityLog].sort((a, b) => b.timestamp - a.timestamp);
				const keptLog = sortedLog.slice(0, keepCount);
				const newUnreadCount = keptLog.filter((entry) => !entry.read).length;

				return {
					...store,
					activityLog: keptLog,
					unreadCount: newUnreadCount
				};
			});
		},

		// Clear all activities
		clearAll: () => {
			set(initialState);
			focusedId.set(null);
		},

		// Reset store
		reset: () => {
			set(initialState);
			focusedId.set(null);
		}
	};
}

export const activityStore = createActivityStore();

// Derived stores for convenience
export const activityLog = derived(activityStore, ($store) => $store.activityLog);
export const unreadCount = derived(activityStore, ($store) => $store.unreadCount);
export const focusedActivityId = activityStore.focusedActivityId;

/** True when the entry has a battle report to show in the Activity view. */
export function hasBattleReport(entry: ActivityLogEntry): boolean {
	return (
		!!entry.conflictData &&
		!!entry.clientEvent &&
		BATTLE_REPORT_EVENT_TYPES.has(entry.clientEvent.type)
	);
}

// Filtered activity logs
export const importantActivities = derived(activityLog, ($log) =>
	$log.filter((entry) => ['error', 'warning', 'battle'].includes(entry.type))
);

export const combatActivities = derived(activityLog, ($log) =>
	$log.filter(
		(entry) =>
			entry.type === 'battle' ||
			(entry.clientEvent &&
				(entry.clientEvent.type === 'FLEET_ATTACK_FAILED' ||
					entry.clientEvent.type === 'FLEET_DEFENSE_SUCCESS' ||
					entry.clientEvent.type === 'PLANET_CAPTURED' ||
					entry.clientEvent.type === 'PLANET_LOST'))
	)
);

export const generalActivities = derived(activityLog, ($log) =>
	$log.filter((entry) =>
		['info', 'success', 'research', 'construction', 'planet', 'fleet', 'diplomacy'].includes(
			entry.type
		)
	)
);
