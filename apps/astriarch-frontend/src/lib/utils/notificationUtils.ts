import type {
	ClientNotification,
	ShipBuiltNotification,
	ImprovementBuiltNotification,
	ImprovementDemolishedNotification,
	ResearchCompletedNotification,
	PopulationGrewNotification,
	PopulationStarvationNotification,
	FoodShortageRiotsNotification,
	InsufficientFoodNotification,
	PlanetLostDueToStarvationNotification,
	ResourcesAutoSpentNotification
} from 'astriarch-engine';
import { ClientEventType, ClientNotificationType, GameTools, Research } from 'astriarch-engine';

/** Client events whose notification carries a battle report (conflict data). */
export const BATTLE_REPORT_EVENT_TYPES: ReadonlySet<ClientEventType> = new Set([
	ClientEventType.FLEET_ATTACK_FAILED,
	ClientEventType.FLEET_DEFENSE_SUCCESS,
	ClientEventType.PLANET_CAPTURED,
	ClientEventType.PLANET_LOST
]);

export type UINotificationType =
	| 'info'
	| 'success'
	| 'warning'
	| 'error'
	| 'battle'
	| 'research'
	| 'construction'
	| 'fleet'
	| 'planet';

export interface UINotification {
	type: UINotificationType;
	message: string;
	timestamp: number;
	duration?: number;
	planetId?: number;
	planetName?: string;
}

/** The planet an engine notification or event is about, if its data names one. */
export function planetRefOf(data: unknown): { planetId?: number; planetName?: string } {
	if (!data || typeof data !== 'object') return {};
	const { planetId, planetName } = data as { planetId?: unknown; planetName?: unknown };
	return {
		...(typeof planetId === 'number' ? { planetId } : {}),
		...(typeof planetName === 'string' ? { planetName } : {})
	};
}

/**
 * Convert a ClientNotification (from the game engine) to a UINotification (for display)
 * Returns null if the notification type is not recognized or should not be displayed
 */
export function convertClientNotificationToUINotification(
	notification: ClientNotification
): UINotification | null {
	let notificationType: UINotificationType = 'info';
	let message = '';

	switch (notification.type) {
		case ClientNotificationType.SHIP_BUILT: {
			notificationType = 'construction';
			const data = (notification as ShipBuiltNotification).data;
			const shipName = GameTools.starShipTypeToFriendlyName(data.shipType, !!data.customShipData);
			message = `${shipName} built at ${data.planetName}`;
			if (data.nextItemInQueue) {
				message += ` (Next: ${data.nextItemInQueue})`;
			}
			break;
		}
		case ClientNotificationType.IMPROVEMENT_BUILT: {
			notificationType = 'construction';
			const data = (notification as ImprovementBuiltNotification).data;
			const builtImprovementName = GameTools.planetImprovementTypeToFriendlyName(
				data.improvementType
			);
			message = `${builtImprovementName} built at ${data.planetName}`;
			if (data.nextItemInQueue) {
				message += ` (Next: ${data.nextItemInQueue})`;
			}
			break;
		}
		case ClientNotificationType.IMPROVEMENT_DEMOLISHED: {
			notificationType = 'construction';
			const data = (notification as ImprovementDemolishedNotification).data;
			const demolishedImprovementName = GameTools.planetImprovementTypeToFriendlyName(
				data.improvementType
			);
			message = `${demolishedImprovementName} demolished at ${data.planetName}`;
			if (data.nextItemInQueue) {
				message += ` (Next: ${data.nextItemInQueue})`;
			}
			break;
		}
		case ClientNotificationType.RESEARCH_COMPLETED: {
			notificationType = 'research';
			const data = (notification as ResearchCompletedNotification).data;
			message = `${Research.researchProgressToString(data.researchType, data.newLevel)} Completed`;
			break;
		}
		case ClientNotificationType.POPULATION_GREW: {
			notificationType = 'planet';
			const data = (notification as PopulationGrewNotification).data;
			message = `Population grew at ${data.planetName} (${data.newPopulation})`;
			break;
		}
		case ClientNotificationType.POPULATION_STARVATION: {
			notificationType = 'warning';
			const data = (notification as PopulationStarvationNotification).data;
			message = `Population lost to starvation at ${data.planetName}`;
			break;
		}
		case ClientNotificationType.FOOD_SHORTAGE_RIOTS: {
			notificationType = 'warning';
			const data = (notification as FoodShortageRiotsNotification).data;
			message = `Food shortage riots at ${data.planetName}: ${data.reason}`;
			break;
		}
		case ClientNotificationType.INSUFFICIENT_FOOD: {
			notificationType = 'warning';
			const data = (notification as InsufficientFoodNotification).data;
			message = `Food shortage at ${data.planetName} (deficit: ${data.foodDeficit.toFixed(1)})`;
			break;
		}
		case ClientNotificationType.PLANET_LOST_DUE_TO_STARVATION: {
			notificationType = 'error';
			const data = (notification as PlanetLostDueToStarvationNotification).data;
			message = `Planet lost due to starvation: ${data.planetName}`;
			break;
		}
		case ClientNotificationType.RESOURCES_AUTO_SPENT: {
			notificationType = 'info';
			const data = (notification as ResourcesAutoSpentNotification).data;
			message = `${data.amount.toFixed(1)} ${data.resourceType} spent: ${data.reason}`;
			break;
		}
		default:
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			console.warn('Unknown ClientNotificationType:', (notification as any).type);
			return null;
	}

	if (!message) {
		return null;
	}

	return {
		type: notificationType,
		message,
		timestamp: Date.now(),
		...planetRefOf(notification.data)
	};
}

/**
 * Check if a notification indicates a build completion (which might require auto-queue check)
 */
export function isBuildCompletionNotification(notification: ClientNotification): boolean {
	return (
		notification.type === ClientNotificationType.SHIP_BUILT ||
		notification.type === ClientNotificationType.IMPROVEMENT_BUILT ||
		notification.type === ClientNotificationType.IMPROVEMENT_DEMOLISHED
	);
}
