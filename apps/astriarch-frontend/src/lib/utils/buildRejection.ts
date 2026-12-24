import { CanBuildResult, type CanBuildValidationResult } from 'astriarch-engine';

/**
 * A label short enough to show on a 115px build card when a build is rejected. The engine's
 * full reason (e.g. "Insufficient resources: need 30 energy, 10 ore, 0 iridium") goes in the
 * card's tooltip instead.
 */
export function shortBuildRejection(validation: CanBuildValidationResult | undefined): string {
	switch (validation?.result) {
		case CanBuildResult.CannotBuildInsufficientResources:
			return "Can't afford";
		case CanBuildResult.CannotBuildInsufficientSlots:
			return 'No free slots';
		case CanBuildResult.CannotBuildSpacePlatformLimit:
			return 'Platform limit';
		case CanBuildResult.CannotBuildPrerequisitesNotMet:
			if (validation.reason?.includes('Space Platform')) return 'Needs Platform';
			if (validation.reason?.includes('Factory')) return 'Needs Factory';
			return 'Not available';
		default:
			return "Can't build";
	}
}
