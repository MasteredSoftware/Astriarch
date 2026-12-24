import { describe, it, expect } from 'vitest';
import { BuildPrerequisite, CanBuildResult, type CanBuildValidationResult } from 'astriarch-engine';
import { shortBuildRejection } from './buildRejection';

describe('shortBuildRejection', () => {
	it.each<[string, CanBuildValidationResult, string]>([
		['resources', { result: CanBuildResult.CannotBuildInsufficientResources }, "Can't afford"],
		['slots', { result: CanBuildResult.CannotBuildInsufficientSlots }, 'No free slots'],
		['platform limit', { result: CanBuildResult.CannotBuildSpacePlatformLimit }, 'Platform limit'],
		[
			'missing Factory',
			{
				result: CanBuildResult.CannotBuildPrerequisitesNotMet,
				missingPrerequisite: BuildPrerequisite.Factory
			},
			'Needs Factory'
		],
		[
			'missing Space Platform',
			{
				result: CanBuildResult.CannotBuildPrerequisitesNotMet,
				missingPrerequisite: BuildPrerequisite.SpacePlatform
			},
			'Needs Platform'
		],
		[
			'unnamed prerequisite',
			{ result: CanBuildResult.CannotBuildPrerequisitesNotMet },
			'Not available'
		]
	])('%s -> %s', (_case, validation, expected) => {
		expect(shortBuildRejection(validation)).toBe(expected);
	});

	it('ignores the wording of the reason sentence', () => {
		expect(
			shortBuildRejection({
				result: CanBuildResult.CannotBuildPrerequisitesNotMet,
				reason: 'Build a Space Platform first',
				missingPrerequisite: BuildPrerequisite.Factory
			})
		).toBe('Needs Factory');
	});

	it('falls back when there is no validation', () => {
		expect(shortBuildRejection(undefined)).toBe("Can't build");
	});
});
