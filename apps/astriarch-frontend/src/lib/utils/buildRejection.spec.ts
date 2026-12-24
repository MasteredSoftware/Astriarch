import { describe, it, expect } from 'vitest';
import { CanBuildResult } from 'astriarch-engine';
import { shortBuildRejection } from './buildRejection';

describe('shortBuildRejection', () => {
	it.each([
		[CanBuildResult.CannotBuildInsufficientResources, 'Insufficient resources: …', "Can't afford"],
		[CanBuildResult.CannotBuildInsufficientSlots, 'No available building slots', 'No free slots'],
		[CanBuildResult.CannotBuildSpacePlatformLimit, 'Maximum space platforms', 'Platform limit'],
		[CanBuildResult.CannotBuildPrerequisitesNotMet, 'Requires a Factory to build', 'Needs Factory'],
		[
			CanBuildResult.CannotBuildPrerequisitesNotMet,
			'Requires a Space Platform to build',
			'Needs Platform'
		],
		[CanBuildResult.CannotBuildPrerequisitesNotMet, 'Prerequisites not met', 'Not available']
	])('%s (%s) -> %s', (result, reason, expected) => {
		expect(shortBuildRejection({ result, reason })).toBe(expected);
	});

	it('falls back when there is no validation', () => {
		expect(shortBuildRejection(undefined)).toBe("Can't build");
	});
});
