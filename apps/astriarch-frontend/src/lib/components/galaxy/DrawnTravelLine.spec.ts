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
});
