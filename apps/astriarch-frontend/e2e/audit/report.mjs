#!/usr/bin/env node
/**
 * Writes audit-results/REPORT.md from the audit-results/<project>.json files that
 * e2e/audit/device-audit.spec.ts saves. Run by `pnpm test:audit` after the audit, or on
 * its own: `node e2e/audit/report.mjs`.
 *
 * Findings are grouped by (check, element) across devices and screens, so one broken
 * component shows up once with the devices it breaks on, not once per screenshot.
 */

import fs from 'node:fs';
import path from 'node:path';

const AUDIT_DIR = path.resolve(import.meta.dirname, '../../audit-results');
const SCREENS = [
	'home',
	'lobby',
	'lobby-details',
	'game-options',
	'game-planets',
	'game-fleets',
	'game-research',
	'game-trading',
	'game-activity',
	'dialog-exit-game',
	'modal-player-eliminated'
];
const CHECK_ORDER = [
	'step-failed',
	'page-overflow-x',
	'clipped',
	'dialog-fit',
	'page-overflow-y',
	'covered',
	'tap-target',
	'small-text'
];
const MAX_GROUPS_PER_CHECK = 40;

const files = fs.existsSync(AUDIT_DIR)
	? fs.readdirSync(AUDIT_DIR).filter((f) => f.endsWith('.json'))
	: [];
if (!files.length) {
	console.error(`No audit results in ${AUDIT_DIR}. Run the audit first (pnpm test:audit).`);
	process.exit(1);
}
const audits = files
	.map((f) => JSON.parse(fs.readFileSync(path.join(AUDIT_DIR, f), 'utf8')))
	.sort((a, b) => a.viewport.width * a.viewport.height - b.viewport.width * b.viewport.height);

const count = (findings, severity) => findings.filter((f) => f.severity === severity).length;
const allFindings = (a) => Object.values(a.screens).flatMap((s) => s.findings);

const lines = [];
lines.push('# Device layout audit');
lines.push('');
lines.push(`Generated ${new Date().toISOString()} from ${audits.length} device runs.`);
lines.push(
	'Checks: see e2e/audit/checks.ts. Screenshots: audit-results/<project>/<screen>.png (`-full.png` when the page overflows).'
);
lines.push('');

// Devices
lines.push('## Devices');
lines.push('');
lines.push(
	'| Project | Viewport | Layout | Touch | Errors | Warnings | Failed steps | Canvas share (Planets tab) |'
);
lines.push('| --- | --- | --- | --- | ---: | ---: | ---: | ---: |');
for (const a of audits) {
	const f = allFindings(a);
	const canvas = a.screens['game-planets']?.metrics.canvas;
	lines.push(
		`| ${a.project} | ${a.viewport.width}×${a.viewport.height} | ${a.layoutMode} | ${a.hasTouch ? 'yes' : 'no'} | ${count(f, 'error')} | ${count(f, 'warn')} | ${a.failedSteps.length} | ${canvas ? `${Math.round(canvas.viewportShare * 100)}% (${canvas.w}×${canvas.h})` : '—'} |`
	);
}
lines.push('');

// Screen × device errors
lines.push('## Errors per screen');
lines.push('');
lines.push(`| Screen | ${audits.map((a) => a.project.replace(/^audit-/, '')).join(' | ')} |`);
lines.push(`| --- | ${audits.map(() => '---:').join(' | ')} |`);
for (const screen of SCREENS) {
	const cells = audits.map((a) => {
		const s = a.screens[screen];
		if (!s) return 'n/a';
		const e = count(s.findings, 'error');
		const ox = s.findings.some((x) => x.check === 'page-overflow-x') ? ' ↔' : '';
		return `${e}${ox}`;
	});
	lines.push(`| ${screen} | ${cells.join(' | ')} |`);
}
lines.push('');
lines.push('n/a: the walk could not reach the screen. ↔: the page scrolls horizontally.');
lines.push('');

// Failed steps
const failed = audits.flatMap((a) => a.failedSteps.map((s) => ({ ...s, project: a.project })));
if (failed.length) {
	lines.push('## Failed steps');
	lines.push('');
	for (const s of failed) lines.push(`- **${s.project}**: ${s.step}: ${s.error}`);
	lines.push('');
}

// Grouped findings
const groups = new Map();
for (const a of audits) {
	for (const [screen, s] of Object.entries(a.screens)) {
		for (const f of s.findings) {
			// Ids, times and counts in descriptions would split one component into many groups.
			const element = f.element
				.replace(/[0-9a-f]{16,}/g, '…')
				.replace(/\d{1,2}:\d{2}/g, 'hh:mm')
				.replace(/\d+/g, '#');
			const key = `${f.check}|${element}`;
			let g = groups.get(key);
			if (!g) {
				g = {
					check: f.check,
					element,
					severity: f.severity,
					devices: new Set(),
					screens: new Set(),
					details: new Set()
				};
				groups.set(key, g);
			}
			if (f.severity === 'error') g.severity = 'error';
			g.devices.add(a.project.replace(/^audit-/, ''));
			g.screens.add(screen);
			if (g.details.size < 3) g.details.add(f.detail);
		}
	}
}
const escape = (s) => s.replace(/\|/g, '\\|').replace(/</g, '&lt;').replace(/>/g, '&gt;');
for (const check of CHECK_ORDER) {
	const list = [...groups.values()]
		.filter((g) => g.check === check)
		.sort(
			(a, b) =>
				(a.severity === 'error' ? 0 : 1) - (b.severity === 'error' ? 0 : 1) ||
				b.devices.size - a.devices.size ||
				b.screens.size - a.screens.size
		);
	if (!list.length) continue;
	lines.push(`## ${check} (${list.length})`);
	lines.push('');
	lines.push('| Sev | Element | Devices | Screens | Detail |');
	lines.push('| --- | --- | --- | --- | --- |');
	for (const g of list.slice(0, MAX_GROUPS_PER_CHECK)) {
		lines.push(
			`| ${g.severity} | ${escape(g.element)} | ${[...g.devices].join(', ')} | ${[...g.screens].join(', ')} | ${escape([...g.details].join('; '))} |`
		);
	}
	if (list.length > MAX_GROUPS_PER_CHECK) {
		lines.push('');
		lines.push(`…and ${list.length - MAX_GROUPS_PER_CHECK} more (see the JSON files).`);
	}
	lines.push('');
}

const out = path.join(AUDIT_DIR, 'REPORT.md');
fs.writeFileSync(out, lines.join('\n'));
console.log(`Wrote ${out}`);
