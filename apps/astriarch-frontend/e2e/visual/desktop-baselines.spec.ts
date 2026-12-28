/**
 * Desktop visual baselines — Phase 1 of docs/plan_mobile_responsive.md.
 *
 * Walks every main screen (helpers/screenWalk.ts) at desktop sizes and compares it
 * with a committed screenshot, so mobile/tablet layout work cannot silently change the
 * desktop UI. Runs only in the `visual-desktop*` projects (`pnpm test:visual`).
 *
 * Update after a deliberate visual change:
 *   pnpm --filter astriarch-frontend test:visual --update-snapshots
 */

import { test, expect } from '@playwright/test';
import {
	liveMasks,
	prepareContext,
	setUpScreenWalk,
	tearDownScreenWalk,
	walkScreens
} from '../helpers/screenWalk';

test.beforeAll(setUpScreenWalk);
test.afterAll(tearDownScreenWalk);
test.beforeEach(({ context }) => prepareContext(context));

test('desktop screens match baselines', async ({ page }) => {
	// The 90s first cycle bounds the in-game part; allow for slow startup on top.
	test.setTimeout(180_000);

	await walkScreens(page, {
		onScreen: async (name) => {
			await expect.soft(page).toHaveScreenshot(`${name}.png`, {
				mask: liveMasks(page),
				animations: 'disabled',
				caret: 'hide'
			});
		}
	});
});
