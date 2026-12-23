import { describe, it, expect } from 'vitest';
import { ClientNotificationType, type ClientNotification } from 'astriarch-engine';
import { convertClientNotificationToUINotification, planetRefOf } from './notificationUtils';

describe('planetRefOf', () => {
	it('reads the planet id and name from event or notification data', () => {
		expect(planetRefOf({ planetId: 7, planetName: 'Vega', other: 1 })).toEqual({
			planetId: 7,
			planetName: 'Vega'
		});
	});

	it('leaves out missing or mistyped fields', () => {
		expect(planetRefOf({ planetId: '7' })).toEqual({});
		expect(planetRefOf({ planetName: 'Vega' })).toEqual({ planetName: 'Vega' });
		expect(planetRefOf(undefined)).toEqual({});
		expect(planetRefOf(null)).toEqual({});
	});
});

describe('convertClientNotificationToUINotification', () => {
	it('keeps the planet the notification is about (#115)', () => {
		const notification = {
			type: ClientNotificationType.POPULATION_STARVATION,
			data: { planetId: 11, planetName: 'Vega' }
		} as unknown as ClientNotification;
		expect(convertClientNotificationToUINotification(notification)).toMatchObject({
			type: 'warning',
			message: 'Population lost to starvation at Vega',
			planetId: 11,
			planetName: 'Vega'
		});
	});
});
