import { describe, it, expect, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import { multiplayerGameStore } from './multiplayerGameStore';
import { ClientEventType, type ClientEvent, type PlanetaryConflictData } from 'astriarch-engine';
import {
	activityLog,
	activityStore,
	focusedActivityId,
	hasBattleReport,
	type ActivityLogEntry
} from './activityStore';

function notify(message: string, extra: object = {}) {
	multiplayerGameStore.addNotification({ type: 'info', message, timestamp: Date.now(), ...extra });
}

describe('activityStore', () => {
	beforeEach(() => {
		multiplayerGameStore.reset();
		activityStore.reset();
	});

	it('records game notifications, newest first, with their planet', () => {
		multiplayerGameStore.setCurrentView('game');
		notify('first');
		notify('Scout built at Vega', { planetId: 7, planetName: 'Vega' });

		const log = get(activityLog);
		expect(log.map((e) => e.message)).toEqual(['Scout built at Vega', 'first']);
		expect(log[0]).toMatchObject({ planetId: 7, planetName: 'Vega' });
	});

	it('leaves out lobby notifications, even once a game update arrives while they are shown (#115)', () => {
		multiplayerGameStore.setCurrentView('lobby');
		notify('Game options updated');
		multiplayerGameStore.setCurrentView('game');
		notify('Game started!');

		expect(get(activityLog).map((e) => e.message)).toEqual(['Game started!']);
	});

	it('keeps one copy of a repeated notification to toast, and logs every arrival', () => {
		multiplayerGameStore.setCurrentView('game');
		notify('Trade failed');
		notify('Scout built at Vega');
		notify('Trade failed');

		const shown = get(multiplayerGameStore.notifications).map((n) => n.message);
		expect(shown).toEqual(['Scout built at Vega', 'Trade failed']);
		expect(get(activityLog).map((e) => e.message)).toEqual([
			'Trade failed',
			'Scout built at Vega',
			'Trade failed'
		]);
	});

	it('records each notification once', () => {
		multiplayerGameStore.setCurrentView('game');
		notify('one');
		notify('two');
		notify('three');
		expect(get(activityLog)).toHaveLength(3);
	});

	it('holds a request to open an entry until the view clears it (#125)', () => {
		expect(get(focusedActivityId)).toBeNull();
		activityStore.focusActivity('battle-1');
		expect(get(focusedActivityId)).toBe('battle-1');
		activityStore.clearFocus();
		expect(get(focusedActivityId)).toBeNull();

		activityStore.focusActivity('battle-2');
		activityStore.reset();
		expect(get(focusedActivityId)).toBeNull();
	});
});

describe('hasBattleReport', () => {
	const conflictData = {} as PlanetaryConflictData;
	function entry(extra: Partial<ActivityLogEntry> = {}): ActivityLogEntry {
		return { id: 'e', type: 'battle', message: 'm', timestamp: 0, ...extra };
	}
	function event(type: ClientEventType): ClientEvent {
		return { type } as ClientEvent;
	}

	it.each([
		ClientEventType.FLEET_ATTACK_FAILED,
		ClientEventType.FLEET_DEFENSE_SUCCESS,
		ClientEventType.PLANET_CAPTURED,
		ClientEventType.PLANET_LOST
	])('is true for a %s event with conflict data', (type) => {
		expect(hasBattleReport(entry({ clientEvent: event(type), conflictData }))).toBe(true);
	});

	it('is false without conflict data or for other events', () => {
		expect(hasBattleReport(entry())).toBe(false);
		expect(hasBattleReport(entry({ clientEvent: event(ClientEventType.PLANET_CAPTURED) }))).toBe(
			false
		);
		expect(
			hasBattleReport(entry({ clientEvent: event(ClientEventType.FLEET_LAUNCHED), conflictData }))
		).toBe(false);
	});
});
