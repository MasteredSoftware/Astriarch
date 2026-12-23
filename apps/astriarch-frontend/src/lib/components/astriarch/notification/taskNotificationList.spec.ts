import { describe, it, expect } from 'vitest';
import { TaskNotificationType, type TaskNotification } from 'astriarch-engine';
import {
	flattenTaskNotifications,
	groupTaskNotifications,
	nextTaskPlanetId,
	taskNotificationKey,
	type TaskNotificationIndex
} from './taskNotificationList';

function task(type: TaskNotificationType, planetId: number): TaskNotification {
	return {
		type,
		planetId,
		planetName: `Planet ${planetId}`,
		message: `task ${type} on ${planetId}`
	};
}

/**
 * Issue #83: after capturing planet 11, (BuildQueueEmpty, 11) sits next to
 * (CitizensProtesting, 9) and (InsufficientFood, 10). Adding the numeric enum to the
 * planet id gives all three the key 11.
 *
 * Built in the engine's TaskNotificationIndex shape (type -> planetId -> task), as
 * TaskNotifications.upsertTask would; that class is not part of the engine's public API.
 */
function collidingIndex(): TaskNotificationIndex {
	const index: TaskNotificationIndex = {
		[TaskNotificationType.BuildQueueEmpty]: {},
		[TaskNotificationType.InsufficientFood]: {},
		[TaskNotificationType.CitizensProtesting]: {}
	};
	for (const t of [
		task(TaskNotificationType.BuildQueueEmpty, 11),
		task(TaskNotificationType.CitizensProtesting, 9),
		task(TaskNotificationType.InsufficientFood, 10),
		task(TaskNotificationType.BuildQueueEmpty, 9)
	]) {
		index[t.type][t.planetId] = t;
	}
	return index;
}

describe('flattenTaskNotifications', () => {
	it('returns every task in the index', () => {
		const list = flattenTaskNotifications(collidingIndex());
		expect(list).toHaveLength(4);
		expect(list.map((n) => [n.type, n.planetId])).toEqual(
			expect.arrayContaining([
				[TaskNotificationType.BuildQueueEmpty, 11],
				[TaskNotificationType.BuildQueueEmpty, 9],
				[TaskNotificationType.InsufficientFood, 10],
				[TaskNotificationType.CitizensProtesting, 9]
			])
		);
	});

	it('returns an empty list without an index', () => {
		expect(flattenTaskNotifications(undefined)).toEqual([]);
		expect(flattenTaskNotifications(null)).toEqual([]);
	});
});

describe('taskNotificationKey', () => {
	it('gives every (type, planetId) pair in the index a distinct key (#83)', () => {
		const list = flattenTaskNotifications(collidingIndex());
		const keys = list.map(taskNotificationKey);
		expect(new Set(keys).size, `keys: ${JSON.stringify(keys)}`).toBe(list.length);
	});

	it('is stable for the same pair and differs when only the type differs', () => {
		expect(taskNotificationKey(task(TaskNotificationType.CitizensProtesting, 5))).toBe(
			taskNotificationKey(task(TaskNotificationType.CitizensProtesting, 5))
		);
		expect(taskNotificationKey(task(TaskNotificationType.BuildQueueEmpty, 5))).not.toBe(
			taskNotificationKey(task(TaskNotificationType.InsufficientFood, 5))
		);
	});
});

describe('groupTaskNotifications', () => {
	it('makes one group per type with tasks, most urgent first', () => {
		const groups = groupTaskNotifications(collidingIndex());
		expect(groups.map((g) => [g.type, g.tasks.map((t) => t.planetId)])).toEqual([
			[TaskNotificationType.InsufficientFood, [10]],
			[TaskNotificationType.CitizensProtesting, [9]],
			// "Planet 11" sorts before "Planet 9" by name
			[TaskNotificationType.BuildQueueEmpty, [11, 9]]
		]);
	});

	it('leaves out types with no tasks', () => {
		const index = collidingIndex();
		index[TaskNotificationType.InsufficientFood] = {};
		expect(groupTaskNotifications(index).map((g) => g.type)).not.toContain(
			TaskNotificationType.InsufficientFood
		);
	});

	it('breaks planet-name ties by planet id', () => {
		const index = collidingIndex();
		const a = { ...task(TaskNotificationType.BuildQueueEmpty, 7), planetName: 'Same' };
		const b = { ...task(TaskNotificationType.BuildQueueEmpty, 3), planetName: 'Same' };
		index[TaskNotificationType.BuildQueueEmpty] = { 7: a, 3: b };
		const group = groupTaskNotifications(index).find(
			(g) => g.type === TaskNotificationType.BuildQueueEmpty
		)!;
		expect(group.tasks.map((t) => t.planetId)).toEqual([3, 7]);
	});

	it('returns no groups without an index', () => {
		expect(groupTaskNotifications(undefined)).toEqual([]);
		expect(groupTaskNotifications(null)).toEqual([]);
	});
});

describe('nextTaskPlanetId', () => {
	const group = {
		type: TaskNotificationType.BuildQueueEmpty,
		tasks: [1, 2, 3].map((id) => task(TaskNotificationType.BuildQueueEmpty, id))
	};

	it('starts at the first planet when the selection is not in the group', () => {
		expect(nextTaskPlanetId(group, null)).toBe(1);
		expect(nextTaskPlanetId(group, 99)).toBe(1);
	});

	it('steps to the planet after the selected one and wraps round', () => {
		expect(nextTaskPlanetId(group, 1)).toBe(2);
		expect(nextTaskPlanetId(group, 2)).toBe(3);
		expect(nextTaskPlanetId(group, 3)).toBe(1);
	});

	it('keeps a single planet selected', () => {
		const single = { ...group, tasks: [group.tasks[1]!] };
		expect(nextTaskPlanetId(single, null)).toBe(2);
		expect(nextTaskPlanetId(single, 2)).toBe(2);
	});

	it('returns null for an empty group', () => {
		expect(nextTaskPlanetId({ ...group, tasks: [] }, 1)).toBeNull();
	});
});
