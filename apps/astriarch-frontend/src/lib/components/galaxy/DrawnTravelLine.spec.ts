import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * A Konva.Tween stand-in the test drives by hand: finish() applies the target
 * attributes and calls onFinish, as Konva does when a tween completes; destroy()
 * stops it without applying anything.
 */
class FakeTween {
	static all: FakeTween[] = [];
	playing = false;
	destroyed = false;
	constructor(
		public config: Record<string, unknown> & {
			node: { setAttr: (key: string, value: unknown) => void };
		}
	) {
		FakeTween.all.push(this);
	}
	play() {
		this.playing = true;
		return this;
	}
	destroy() {
		this.destroyed = true;
		this.playing = false;
	}
	finish() {
		if (this.destroyed) return;
		const { node, onFinish, ...rest } = this.config;
		for (const [k, v] of Object.entries(rest)) {
			if (k !== 'duration' && k !== 'easing') node.setAttr(k, v);
		}
		this.playing = false;
		(onFinish as (() => void) | undefined)?.();
	}
}

vi.mock('konva', async () => {
	const { FakeKonva } = await import('./testing/fakeKonva');
	return { default: { ...FakeKonva, Tween: FakeTween, Easings: { EaseIn: 'in', EaseOut: 'out' } } };
});
const { DrawnTravelLine, TravelLineType } = await import('./DrawnTravelLine');

type Line = InstanceType<typeof DrawnTravelLine>;
const lineNode = (l: Line) =>
	(l.group as unknown as { children: { attrs: Record<string, unknown> }[] }).children[0]!;
const points = (l: Line) => lineNode(l).attrs['points'];
const opacity = (l: Line) => lineNode(l).attrs['opacity'];
const lastTween = () => FakeTween.all[FakeTween.all.length - 1]!;

function prospective(): Line {
	return new DrawnTravelLine({
		type: TravelLineType.PROSPECTIVE,
		fromX: 0,
		fromY: 0,
		toX: 10,
		toY: 0
	});
}

describe('DrawnTravelLine', () => {
	beforeEach(() => {
		FakeTween.all = [];
	});

	it('ends at new endpoints set while the draw-in tween is running', () => {
		const line = prospective();
		line.animateIn(0.3);
		const drawIn = lastTween();
		line.updateEndpoints(0, 0, 50, 50);
		drawIn.finish(); // a still-running tween would write [0, 0, 10, 0]
		expect(points(line)).toEqual([0, 0, 50, 50]);
		expect(drawIn.destroyed).toBe(true);
	});

	it('re-applies the same endpoints while a draw-in is running (not a no-op)', () => {
		const line = prospective();
		line.updateEndpoints(0, 0, 50, 50);
		line.animateIn(0.3); // starts at zero length, tweening toward (50, 50)
		line.updateEndpoints(0, 0, 50, 50);
		expect(points(line)).toEqual([0, 0, 50, 50]);
		expect(lastTween().destroyed).toBe(true);
	});

	it('counts a line that is fading out as not visible', () => {
		const line = prospective();
		line.show();
		expect(line.isVisible()).toBe(true);
		void line.animateOut(0.2);
		expect(line.isVisible()).toBe(false);
	});

	it('stays visible when animateIn() cancels a fade-out', async () => {
		const line = prospective();
		line.show();
		const out = line.animateOut(0.2);
		const fade = lastTween();
		line.updateEndpoints(0, 0, 50, 50);
		line.animateIn(0.2);
		fade.finish(); // a still-running fade would hide the line here
		lastTween().finish();
		await out; // a cancelled fade still resolves
		expect(line.isVisible()).toBe(true);
		expect(opacity(line)).toBe(0.9);
		expect(points(line)).toEqual([0, 0, 50, 50]);
	});

	it('hides the line and restores its opacity when a fade-out finishes', async () => {
		const line = prospective();
		line.show();
		const out = line.animateOut(0.2);
		lastTween().finish();
		await out;
		expect(line.isVisible()).toBe(false);
		expect(opacity(line)).toBe(0.9);
	});

	it('returns the pending promise when animateOut() is called again during a fade', async () => {
		const line = prospective();
		line.show();
		const p1 = line.animateOut(0.2);
		const p2 = line.animateOut(0.2);
		expect(p2).toBe(p1);
		expect(FakeTween.all.length).toBe(1);
		let settled = false;
		void p1.then(() => (settled = true));
		await Promise.resolve();
		expect(settled).toBe(false);
		lastTween().finish();
		await p1;
		expect(line.isVisible()).toBe(false);
	});

	it('starts a new fade after animateIn() cancelled the previous one', async () => {
		const line = prospective();
		line.show();
		const first = line.animateOut(0.2);
		line.animateIn(0.2);
		await first;
		const second = line.animateOut(0.2);
		expect(second).not.toBe(first);
		expect(FakeTween.all.length).toBe(3); // fade, draw-in, fade
		lastTween().finish();
		await second;
		expect(line.isVisible()).toBe(false);
	});

	it('resolves animateOut() at once on a hidden line, without a tween', async () => {
		const line = prospective();
		line.hide();
		await line.animateOut();
		expect(FakeTween.all.length).toBe(0);
	});

	it('leaves the points untouched when hide() is called on a hidden, settled line', () => {
		const line = prospective();
		line.hide();
		const before = points(line);
		line.hide();
		expect(points(line)).toBe(before); // updatePoints() always writes a new array
	});

	it('restores a custom alpha after a finished fade', async () => {
		const line = new DrawnTravelLine({
			type: TravelLineType.PROSPECTIVE,
			fromX: 0,
			fromY: 0,
			toX: 10,
			toY: 0,
			alpha: 0.4
		});
		line.show();
		const out = line.animateOut(0.2);
		lastTween().finish();
		await out;
		expect(opacity(line)).toBe(0.4);
	});

	it('restores a custom alpha after animateIn() cancels a fade', () => {
		const line = prospective();
		line.updateStyleCustom(undefined, 0.4);
		line.show();
		void line.animateOut(0.2);
		line.animateIn(0.2);
		expect(opacity(line)).toBe(0.4);
	});
});

describe('DrawnTravelLine hide() and destroy() cancel running tweens', () => {
	beforeEach(() => {
		FakeTween.all = [];
	});

	it('hide() during a draw-in stops it and resets the points to the endpoints', () => {
		const line = prospective();
		line.updateEndpoints(0, 0, 50, 50);
		line.animateIn(0.3);
		const drawIn = lastTween();
		line.hide();
		expect(drawIn.destroyed).toBe(true);
		expect(points(line)).toEqual([0, 0, 50, 50]);
		expect(line.isVisible()).toBe(false);
		drawIn.finish(); // destroyed, so a no-op
		expect(points(line)).toEqual([0, 0, 50, 50]);
	});

	it('hide() during a fade stops it, restores opacity and resolves animateOut()', async () => {
		const line = prospective();
		line.show();
		const out = line.animateOut(0.2);
		const fade = lastTween();
		line.hide();
		expect(fade.destroyed).toBe(true);
		expect(opacity(line)).toBe(0.9);
		expect(line.isVisible()).toBe(false);
		await out;
		fade.finish(); // destroyed, so a no-op
		expect(opacity(line)).toBe(0.9);
		expect(line.isVisible()).toBe(false);
	});

	it('destroy() during a draw-in stops it so a late finish writes no points', () => {
		const line = prospective();
		line.updateEndpoints(0, 0, 50, 50);
		line.animateIn(0.3);
		const drawIn = lastTween();
		const node = lineNode(line); // destroy() detaches it from the group
		line.destroy();
		expect(drawIn.destroyed).toBe(true);
		drawIn.finish();
		expect(node.attrs['points']).toEqual([0, 0, 0, 0]); // still the zero-length start
	});

	it('destroy() during a fade stops it and resolves animateOut()', async () => {
		const line = prospective();
		line.show();
		const out = line.animateOut(0.2);
		const fade = lastTween();
		line.destroy();
		expect(fade.destroyed).toBe(true);
		await out;
		expect((line.group as unknown as { isDestroyed: boolean }).isDestroyed).toBe(true);
	});

	it('animateIn() after hide() cancelled a fade draws the line again', () => {
		const line = prospective();
		line.show();
		void line.animateOut(0.2);
		line.hide();
		line.animateIn(0.2);
		lastTween().finish();
		expect(line.isVisible()).toBe(true);
		expect(opacity(line)).toBe(0.9);
		expect(points(line)).toEqual([0, 0, 10, 0]);
	});
});
