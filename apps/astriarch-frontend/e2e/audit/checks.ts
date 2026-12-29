/**
 * Layout checks for the device audit (docs/plan_mobile_responsive.md, Phase 2).
 *
 * `runLayoutChecks` runs in the page (page.evaluate), so it must not reference anything
 * outside its own body. It measures what a player on a small screen runs into:
 *
 *  - page-overflow-x / page-overflow-y: the document is wider/taller than the viewport
 *    (the game is meant to fit the screen), with the outermost elements causing it
 *  - clipped: under half of an interactive element can be seen or scrolled to, because
 *    of the viewport or an overflow:hidden ancestor (a scroll container counts as reachable)
 *  - covered: an interactive element is on screen but another element sits on its centre
 *  - tap-target: an interactive element smaller than 44×44 CSS px (error under 24)
 *  - small-text: visible text under 12px (error under 10)
 *
 * With `modal`, the element checks cover only the open dialog (a missing dialog is an
 * error); page overflow is still checked.
 *
 * Plus metrics: viewport, document size, the app's layout mode guess, and how much of
 * the viewport the galaxy canvas gets.
 *
 * The clipping model is an approximation: it walks ancestors and ignores that an
 * absolutely positioned element escapes overflow of non-positioned ancestors. Fixed
 * elements stop the walk (they clip only to the viewport).
 */

export type Severity = 'error' | 'warn';

export interface Finding {
	check:
		| 'page-overflow-x'
		| 'page-overflow-y'
		| 'clipped'
		| 'dialog-fit'
		| 'covered'
		| 'tap-target'
		| 'small-text';
	severity: Severity;
	/** Human-readable element description: tag, test id / label / title, text snippet. */
	element: string;
	detail: string;
	rect?: { x: number; y: number; w: number; h: number };
}

export interface ScreenMetrics {
	viewport: { w: number; h: number };
	document: { w: number; h: number };
	/** Galaxy canvas area inside the viewport, or null if no canvas. */
	canvas: { w: number; h: number; viewportShare: number } | null;
}

export interface ScreenAudit {
	metrics: ScreenMetrics;
	findings: Finding[];
}

export interface CheckOptions {
	/**
	 * A modal is open: check only what is inside the topmost `[role="dialog"]`. Everything
	 * behind it is covered (and its overflow often locked) on purpose.
	 */
	modal: boolean;
}

export function runLayoutChecks(opts: CheckOptions): ScreenAudit {
	const vw = window.innerWidth;
	const vh = window.innerHeight;
	const findings: Finding[] = [];

	type R = { x1: number; y1: number; x2: number; y2: number };
	const toR = (r: DOMRect): R => ({ x1: r.left, y1: r.top, x2: r.right, y2: r.bottom });
	const area = (r: R) => Math.max(0, r.x2 - r.x1) * Math.max(0, r.y2 - r.y1);
	const rectOut = (r: DOMRect) => ({
		x: Math.round(r.left),
		y: Math.round(r.top),
		w: Math.round(r.width),
		h: Math.round(r.height)
	});

	function describe(el: Element): string {
		const attr = (n: string) => el.getAttribute(n);
		const id =
			attr('data-testid') ??
			attr('aria-label') ??
			attr('title') ??
			attr('placeholder') ??
			(el.id || null);
		const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
		const cls =
			typeof el.className === 'string' && el.className
				? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.')
				: '';
		return `<${el.tagName.toLowerCase()}${id ? ` "${id}"` : cls}>${text ? ` ${text}` : ''}`;
	}

	function isVisible(el: Element): boolean {
		const r = el.getBoundingClientRect();
		if (r.width < 1 || r.height < 1) return false;
		return el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
	}

	/** Part of the element that can be seen, or scrolled into view, inside the viewport. */
	function reachableRect(el: Element): R {
		const r = toR(el.getBoundingClientRect());
		const along = (
			lo: number,
			hi: number,
			clo: number,
			chi: number,
			mode: 'clip' | 'scroll'
		): [number, number] => {
			if (mode === 'clip') return [Math.max(lo, clo), Math.min(hi, chi)];
			// Scrollable: it can be brought into view, up to the container's length.
			const len = Math.min(hi - lo, chi - clo);
			return [clo, clo + len];
		};
		const apply = (cr: R, ox: string, oy: string) => {
			const mx = ox === 'visible' ? null : ox === 'auto' || ox === 'scroll' ? 'scroll' : 'clip';
			const my = oy === 'visible' ? null : oy === 'auto' || oy === 'scroll' ? 'scroll' : 'clip';
			if (mx) [r.x1, r.x2] = along(r.x1, r.x2, cr.x1, cr.x2, mx);
			if (my) [r.y1, r.y2] = along(r.y1, r.y2, cr.y1, cr.y2, my);
		};
		let fixed = getComputedStyle(el).position === 'fixed';
		for (
			let n = el.parentElement;
			n && !fixed && n !== document.documentElement;
			n = n.parentElement
		) {
			const cs = getComputedStyle(n);
			apply(toR(n.getBoundingClientRect()), cs.overflowX, cs.overflowY);
			if (r.x2 <= r.x1 || r.y2 <= r.y1) return r;
			if (cs.position === 'fixed') fixed = true;
		}
		// The viewport: the document scrolls unless the root hides its overflow.
		const root = getComputedStyle(document.documentElement);
		const body = getComputedStyle(document.body);
		const rootMode = (a: string, b: string) =>
			a === 'hidden' || b === 'hidden' || fixed ? 'clip' : 'auto';
		apply(
			{ x1: 0, y1: 0, x2: vw, y2: vh },
			rootMode(root.overflowX, body.overflowX),
			rootMode(root.overflowY, body.overflowY)
		);
		return r;
	}

	// Page overflow: the outermost elements that stick out of the viewport.
	const doc = document.documentElement;
	const docW = Math.max(doc.scrollWidth, document.body.scrollWidth);
	const docH = Math.max(doc.scrollHeight, document.body.scrollHeight);
	for (const [axis, size, limit] of [
		['x', docW, vw],
		['y', docH, vh]
	] as const) {
		if (size <= limit + 1) continue;
		const offenders: Element[] = [];
		for (const el of document.body.querySelectorAll('*')) {
			if (!isVisible(el)) continue;
			const r = el.getBoundingClientRect();
			const end = axis === 'x' ? r.right + window.scrollX : r.bottom + window.scrollY;
			if (end <= limit + 1) continue;
			// Outermost only: skip if an offending ancestor is already listed.
			if (offenders.some((o) => o.contains(el))) continue;
			offenders.push(el);
		}
		const check = axis === 'x' ? 'page-overflow-x' : 'page-overflow-y';
		findings.push({
			check,
			severity: axis === 'x' ? 'error' : 'warn',
			element: 'document',
			detail: `document ${axis === 'x' ? 'width' : 'height'} ${size}px > viewport ${limit}px`
		});
		for (const el of offenders.slice(0, 8)) {
			const r = el.getBoundingClientRect();
			findings.push({
				check,
				severity: axis === 'x' ? 'error' : 'warn',
				element: describe(el),
				detail: `extends to ${Math.round(axis === 'x' ? r.right : r.bottom)}px (viewport ${limit}px)`,
				rect: rectOut(r)
			});
		}
	}

	// The element checks' scope: the page, or the open dialog.
	let scope: Element = document.body;
	if (opts.modal) {
		const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter(
			isVisible
		);
		if (dialogs.length) {
			scope = dialogs[dialogs.length - 1];
			// The dialog box must fit the viewport (it may scroll inside), and nothing may
			// sit on top of its top edge (the game header did, below desktop).
			const r = scope.getBoundingClientRect();
			const out = [
				r.left < -1 && `left edge at ${Math.round(r.left)}px`,
				r.top < -1 && `top edge at ${Math.round(r.top)}px`,
				r.right > vw + 1 && `right edge at ${Math.round(r.right)}px (viewport ${vw}px)`,
				r.bottom > vh + 1 && `bottom edge at ${Math.round(r.bottom)}px (viewport ${vh}px)`
			].filter(Boolean);
			if (out.length)
				findings.push({
					check: 'dialog-fit',
					severity: 'error',
					element: describe(scope),
					detail: `outside the viewport: ${out.join(', ')}`,
					rect: rectOut(r)
				});
			const topY = Math.max(0, r.top) + 8;
			const topX = Math.min(Math.max(r.left + r.width / 2, 0), vw - 1);
			const hit = document.elementFromPoint(topX, topY);
			if (hit && !scope.contains(hit))
				findings.push({
					check: 'dialog-fit',
					severity: 'error',
					element: describe(scope),
					detail: `top edge covered by ${describe(hit)}`,
					rect: rectOut(r)
				});
		} else
			findings.push({
				check: 'clipped',
				severity: 'error',
				element: 'dialog',
				detail: 'no visible [role="dialog"] for the open modal'
			});
	}

	// Interactive elements.
	const INTERACTIVE =
		'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="link"], [role="checkbox"], [tabindex]:not([tabindex="-1"])';
	const interactive = [...scope.querySelectorAll(INTERACTIVE)].filter(isVisible);
	for (const el of interactive) {
		// An interactive element nested inside another: the outer one is what gets tapped.
		if (el.parentElement?.closest(INTERACTIVE)) continue;
		const box = el.getBoundingClientRect();
		const full = area(toR(box));
		const reach = reachableRect(el);
		const share = full ? area(reach) / full : 0;
		if (share < 0.5) {
			findings.push({
				check: 'clipped',
				severity: 'error',
				element: describe(el),
				detail:
					share === 0
						? 'cannot be seen or scrolled to'
						: `only ${Math.round(share * 100)}% reachable`,
				rect: rectOut(box)
			});
			continue;
		}
		const minSide = Math.min(box.width, box.height);
		if (minSide < 44) {
			findings.push({
				check: 'tap-target',
				severity: minSide < 24 ? 'error' : 'warn',
				element: describe(el),
				detail: `${Math.round(box.width)}×${Math.round(box.height)}px`,
				rect: rectOut(box)
			});
		}
		if (!opts.modal) {
			const cx = box.left + box.width / 2;
			const cy = box.top + box.height / 2;
			if (cx >= 0 && cy >= 0 && cx < vw && cy < vh) {
				const hit = document.elementFromPoint(cx, cy);
				if (hit && !el.contains(hit) && !hit.contains(el)) {
					findings.push({
						check: 'covered',
						severity: 'warn',
						element: describe(el),
						detail: `centre covered by ${describe(hit)}`,
						rect: rectOut(box)
					});
				}
			}
		}
	}

	// Small text: one finding per (element description, font size).
	const seen = new Set<string>();
	const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (!node.textContent?.trim()) continue;
		const el = node.parentElement;
		if (!el || !isVisible(el)) continue;
		const r = el.getBoundingClientRect();
		if (r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) continue;
		const px = parseFloat(getComputedStyle(el).fontSize);
		if (px >= 12) continue;
		const element = describe(el);
		const key = `${element}|${px}`;
		if (seen.has(key)) continue;
		seen.add(key);
		findings.push({
			check: 'small-text',
			severity: px < 10 ? 'error' : 'warn',
			element,
			detail: `${px}px`,
			rect: rectOut(r)
		});
	}

	// Galaxy canvas share of the viewport (the first Konva canvas).
	let canvas: ScreenMetrics['canvas'] = null;
	const c = document.querySelector('.konvajs-content canvas, canvas');
	if (c && isVisible(c)) {
		const r = toR(c.getBoundingClientRect());
		const vis = {
			x1: Math.max(r.x1, 0),
			y1: Math.max(r.y1, 0),
			x2: Math.min(r.x2, vw),
			y2: Math.min(r.y2, vh)
		};
		canvas = {
			w: Math.round(Math.max(0, vis.x2 - vis.x1)),
			h: Math.round(Math.max(0, vis.y2 - vis.y1)),
			viewportShare: Math.round((area(vis) / (vw * vh)) * 100) / 100
		};
	}

	return {
		metrics: { viewport: { w: vw, h: vh }, document: { w: docW, h: docH }, canvas },
		findings
	};
}
