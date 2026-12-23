import { describe, it, expect, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import { multiplayerGameStore } from './multiplayerGameStore';
import { activityLog, activityStore } from './activityStore';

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

	it('records each notification once', () => {
		multiplayerGameStore.setCurrentView('game');
		notify('one');
		notify('two');
		notify('three');
		expect(get(activityLog)).toHaveLength(3);
	});
});
