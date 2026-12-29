/**
 * Device screenshot audit — Phase 2 of docs/plan_mobile_responsive.md.
 *
 * Walks the same screens as the desktop baselines (helpers/screenWalk.ts) on each
 * `audit-*` device project and, per screen, saves a screenshot and runs the layout
 * checks in ./checks.ts. Nothing is asserted: findings go to audit-results/, and
 * `pnpm test:audit` then writes audit-results/REPORT.md (./report.mjs).
 *
 * A step the walk cannot do on a device (a tab or button off screen) is recorded as a
 * `step-failed` finding and the walk moves on.
 */

import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { computeLayout } from '../../src/lib/stores/layoutRules.ts';
import {
	prepareContext,
	setUpScreenWalk,
	tearDownScreenWalk,
	walkScreens,
	type ScreenName
} from '../helpers/screenWalk';
import { runLayoutChecks, type ScreenAudit } from './checks';

const AUDIT_DIR = path.resolve(import.meta.dirname, '../../audit-results');

export interface DeviceAudit {
	project: string;
	viewport: { width: number; height: number };
	isMobile: boolean;
	hasTouch: boolean;
	/** The layout layoutStore.ts picks for this viewport. */
	layoutMode: string;
	screens: Partial<Record<ScreenName, ScreenAudit & { screenshot: string }>>;
	failedSteps: { step: string; error: string }[];
}

/**
 * Why a step failed: the first line, plus the call-log line that says why the action
 * could not happen (e.g. "<div …> intercepts pointer events", "element is outside of the
 * viewport"), since a click timeout alone says nothing.
 */
function failureReason(error: Error): string {
	// eslint-disable-next-line no-control-regex
	const plain = error.message.replace(/\u001b\[[0-9;]*m/g, '');
	const lines = plain.split('\n').map((l) => l.trim());
	const why = lines.find((l) =>
		/intercepts pointer events|outside of the viewport|not visible|not stable|not enabled|detached/.test(
			l
		)
	);
	if (!why) return lines[0];
	// Element markup can be long (SVG paths, data: URLs): drop attribute values past 40 chars.
	const short = why.replace(/^-\s*/, '').replace(/="([^"]{40})[^"]*"/g, '="$1…"');
	return `${lines[0]} (${short})`;
}

test.beforeAll(setUpScreenWalk);
test.afterAll(tearDownScreenWalk);
test.beforeEach(({ context }) => prepareContext(context));

test('device layout audit', async ({ page }, testInfo) => {
	test.setTimeout(180_000);
	const project = testInfo.project.name;
	const outDir = path.join(AUDIT_DIR, project);
	fs.rmSync(outDir, { recursive: true, force: true });
	fs.mkdirSync(outDir, { recursive: true });

	const viewport = page.viewportSize()!;
	const use = testInfo.project.use;
	const layout = computeLayout(viewport.width, viewport.height);
	const audit: DeviceAudit = {
		project,
		viewport,
		isMobile: !!use.isMobile,
		hasTouch: !!use.hasTouch,
		layoutMode: layout.compact ? `${layout.mode} (compact)` : layout.mode,
		screens: {},
		failedSteps: []
	};

	await walkScreens(page, {
		actionTimeout: 5_000,
		onStepFailed: (step, error) => {
			audit.failedSteps.push({ step, error: failureReason(error) });
		},
		onScreen: async (name) => {
			const shot = path.join(outDir, `${name}.png`);
			await page.screenshot({ path: shot, animations: 'disabled', caret: 'hide' });
			const result = await page.evaluate(runLayoutChecks, {
				modal: name.startsWith('dialog-') || name.startsWith('modal-')
			});
			// When the page overflows, also keep the whole page to show what sticks out.
			if (result.findings.some((f) => f.check.startsWith('page-overflow'))) {
				await page.screenshot({
					path: path.join(outDir, `${name}-full.png`),
					fullPage: true,
					animations: 'disabled'
				});
			}
			audit.screens[name] = { ...result, screenshot: path.relative(AUDIT_DIR, shot) };
		}
	});

	const json = JSON.stringify(audit, null, 2);
	fs.writeFileSync(path.join(AUDIT_DIR, `${project}.json`), json);
	await testInfo.attach('audit.json', { body: json, contentType: 'application/json' });

	// Strict mode (AUDIT_STRICT=1, `pnpm test:audit:strict`): a regression gate for phones and
	// tablets. Every touch device has no errors and no failed steps (Phase 4), so any error is
	// new. Warnings and mouse-only desktops (sized for a mouse on purpose) never fail.
	if (process.env.AUDIT_STRICT && audit.hasTouch) {
		const errors = Object.entries(audit.screens).flatMap(([screen, result]) =>
			(result?.findings ?? [])
				.filter((f) => f.severity === 'error')
				.map((f) => `${screen}: ${f.check} ${f.element} (${f.detail})`)
		);
		expect.soft(audit.failedSteps, 'steps the walk could not do').toEqual([]);
		expect(errors, `layout errors on ${project}`).toEqual([]);
	}
});
