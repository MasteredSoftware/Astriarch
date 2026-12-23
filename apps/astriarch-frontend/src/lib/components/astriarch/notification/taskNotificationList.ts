import {
	TaskNotificationType,
	type ClientModelData,
	type TaskNotification
} from 'astriarch-engine';

/** The engine's (type -> planetId -> task) index; the engine does not export its name. */
export type TaskNotificationIndex = ClientModelData['taskNotifications'];

/** Flattens the engine's (type -> planetId -> task) index into one list, in index order. */
export function flattenTaskNotifications(
	index: TaskNotificationIndex | undefined | null
): TaskNotification[] {
	const result: TaskNotification[] = [];
	if (!index) {
		return result;
	}

	for (const notificationGroup of Object.values(index)) {
		for (const notification of Object.values(notificationGroup)) {
			result.push(notification);
		}
	}

	return result;
}

/**
 * Keyed-each key for a task. (type, planetId) pairs are unique in the index, so this string
 * is too. It must not be `type + planetId`: the type is a numeric enum, so that was a sum
 * and e.g. (BuildQueueEmpty, 11) and (CitizensProtesting, 9) collided (issue #83).
 */
export function taskNotificationKey(n: TaskNotification): string {
	return `${n.type}:${n.planetId}`;
}

/** All tasks of one type, one per planet, in display order. */
export interface TaskNotificationGroup {
	type: TaskNotificationType;
	tasks: TaskNotification[];
}

/** Group display order: most urgent first. Types not listed here go last, by enum value. */
const GROUP_ORDER: TaskNotificationType[] = [
	TaskNotificationType.InsufficientFood,
	TaskNotificationType.CitizensProtesting,
	TaskNotificationType.BuildQueueEmpty
];

function groupRank(type: TaskNotificationType): number {
	const i = GROUP_ORDER.indexOf(type);
	return i === -1 ? GROUP_ORDER.length + type : i;
}

/**
 * Groups the engine's (type -> planetId -> task) index into one entry per type that has
 * tasks. Groups go most urgent first; tasks within a group by planet name, then id, so the
 * order (and so the cycle order) does not change from one update to the next.
 */
export function groupTaskNotifications(
	index: TaskNotificationIndex | undefined | null
): TaskNotificationGroup[] {
	if (!index) {
		return [];
	}

	const groups: TaskNotificationGroup[] = [];
	for (const [typeKey, byPlanet] of Object.entries(index)) {
		const tasks = Object.values(byPlanet ?? {});
		if (tasks.length === 0) continue;
		tasks.sort((a, b) => a.planetName.localeCompare(b.planetName) || a.planetId - b.planetId);
		groups.push({ type: Number(typeKey) as TaskNotificationType, tasks });
	}

	return groups.sort((a, b) => groupRank(a.type) - groupRank(b.type));
}

/**
 * The planet to select when the group is clicked: the one after the selected planet if it
 * is in the group (wrapping round), otherwise the first.
 */
export function nextTaskPlanetId(
	group: TaskNotificationGroup,
	selectedPlanetId: number | null
): number | null {
	if (group.tasks.length === 0) return null;
	const current = group.tasks.findIndex((t) => t.planetId === selectedPlanetId);
	return group.tasks[(current + 1) % group.tasks.length]?.planetId ?? null;
}
