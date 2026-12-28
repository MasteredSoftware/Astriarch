/**
 * Visual baselines — Phases 1 and 6 of docs/plan_mobile_responsive.md.
 *
 * Walks every main screen (helpers/screenWalk.ts) and compares it with a committed
 * screenshot. The desktop sizes (Phase 1) guard the desktop UI against mobile layout work;
 * the phone and tablet profiles (Phase 6) lock in the mobile layouts. Runs only in the
 * `visual-*` projects (`pnpm test:visual`).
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

test('screens match baselines', async ({ page }) => {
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
