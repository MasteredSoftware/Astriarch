import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('#lib/services/keyboardShortcuts.ts', () => ({
	keyboardShortcutService: {
		registerShortcut: vi.fn(),
		unregisterShortcut: vi.fn()
	}
}));

import { keyboardShortcutService } from '#lib/services/keyboardShortcuts.ts';
import {
	feedback,
	hotkey,
	playFeedback,
	resolveActivation,
	FEEDBACK_ATTRIBUTE,
	type FeedbackTarget
} from './feedback';

/** A stand-in element that records attribute changes and dispatches events to its listeners */
function fakeElement() {
	const attributes = new Map<string, string>();
	const listeners = new Map<string, Set<(event: Event) => void>>();
	const log: string[] = [];
	const node: FeedbackTarget & {
		attributes: Map<string, string>;
		log: string[];
		dispatch(type: string, target?: unknown): void;
		listenerCount(): number;
	} = {
		attributes,
		log,
		setAttribute(name, value) {
			attributes.set(name, value);
			log.push(`set ${value}`);
		},
		removeAttribute(name) {
			attributes.delete(name);
			log.push('remove');
		},
		getBoundingClientRect() {
			log.push('layout');
			return {};
		},
		addEventListener(type, listener) {
			if (!listeners.has(type)) listeners.set(type, new Set());
			listeners.get(type)!.add(listener);
		},
		removeEventListener(type, listener) {
			listeners.get(type)?.delete(listener);
		},
		dispatch(type, target = node) {
			for (const listener of listeners.get(type) ?? []) listener({ type, target } as Event);
		},
		listenerCount() {
			let count = 0;
			for (const set of listeners.values()) count += set.size;
			return count;
		}
	};
	return node;
}

describe('playFeedback', () => {
	it('sets the feedback attribute to the kind', () => {
		const node = fakeElement();
		playFeedback(node, 'fired');
		expect(node.attributes.get(FEEDBACK_ATTRIBUTE)).toBe('fired');
	});

	it('removes the attribute and reads layout before setting it, so a repeat restarts the animation', () => {
		const node = fakeElement();
		playFeedback(node, 'fired');
		playFeedback(node, 'fired');
		expect(node.log).toEqual(['remove', 'layout', 'set fired', 'remove', 'layout', 'set fired']);
	});

	it('lets rejected replace fired', () => {
		const node = fakeElement();
		playFeedback(node, 'fired');
		playFeedback(node, 'rejected');
		expect(node.attributes.get(FEEDBACK_ATTRIBUTE)).toBe('rejected');
	});

	it('ignores a missing element', () => {
		expect(() => playFeedback(undefined, 'fired')).not.toThrow();
		expect(() => playFeedback(null, 'rejected')).not.toThrow();
	});
});

describe('playFeedback animation check', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	function stubFrame() {
		let frame: (() => void) | undefined;
		const raf = vi.fn((cb: () => void) => {
			frame = cb;
			return 1;
		});
		vi.stubGlobal('requestAnimationFrame', raf);
		return { raf, run: () => frame!() };
	}

	it('removes the attribute when no animation started by the next frame', () => {
		const { run } = stubFrame();
		const node = Object.assign(fakeElement(), { getAnimations: () => [] });
		playFeedback(node, 'fired');
		expect(node.attributes.get(FEEDBACK_ATTRIBUTE)).toBe('fired');
		run();
		expect(node.attributes.has(FEEDBACK_ATTRIBUTE)).toBe(false);
	});

	it('keeps the attribute while an animation is running', () => {
		const { run } = stubFrame();
		const node = Object.assign(fakeElement(), { getAnimations: () => [{}] });
		playFeedback(node, 'fired');
		run();
		expect(node.attributes.get(FEEDBACK_ATTRIBUTE)).toBe('fired');
	});

	it('schedules nothing when the target has no getAnimations', () => {
		const { raf } = stubFrame();
		const node = fakeElement();
		expect(() => playFeedback(node, 'fired')).not.toThrow();
		expect(raf).not.toHaveBeenCalled();
	});
});

describe('resolveActivation', () => {
	it('rejects a disabled target, calling reject but not run', () => {
		const run = vi.fn();
		const reject = vi.fn();
		expect(resolveActivation(false, run, reject)).toBe('rejected');
		expect(reject).toHaveBeenCalledOnce();
		expect(run).not.toHaveBeenCalled();
	});

	it('rejects a disabled target without a reject handler', () => {
		const run = vi.fn();
		expect(() => resolveActivation(false, run)).not.toThrow();
		expect(resolveActivation(false, run)).toBe('rejected');
	});

	it('rejects when run returns false', () => {
		const reject = vi.fn();
		expect(resolveActivation(true, () => false, reject)).toBe('rejected');
		expect(reject).not.toHaveBeenCalled();
	});

	it('fires when run returns undefined or true', () => {
		expect(resolveActivation(true, () => undefined)).toBe('fired');
		expect(resolveActivation(true, () => true)).toBe('fired');
	});
});

describe('feedback action', () => {
	it('clears the attribute when its own animation ends or is cancelled', () => {
		const node = fakeElement();
		feedback(node);

		playFeedback(node, 'fired');
		node.dispatch('animationend');
		expect(node.attributes.has(FEEDBACK_ATTRIBUTE)).toBe(false);

		playFeedback(node, 'rejected');
		node.dispatch('animationcancel');
		expect(node.attributes.has(FEEDBACK_ATTRIBUTE)).toBe(false);
	});

	it("keeps the attribute when a child's animation ends", () => {
		const node = fakeElement();
		feedback(node);
		playFeedback(node, 'fired');
		node.dispatch('animationend', {});
		expect(node.attributes.get(FEEDBACK_ATTRIBUTE)).toBe('fired');
	});

	it('removes its listeners on destroy', () => {
		const node = fakeElement();
		const action = feedback(node);
		expect(node.listenerCount()).toBe(2);
		action.destroy();
		expect(node.listenerCount()).toBe(0);
	});
});

describe('hotkey action', () => {
	const register = vi.mocked(keyboardShortcutService.registerShortcut);
	const unregister = vi.mocked(keyboardShortcutService.unregisterShortcut);

	beforeEach(() => {
		register.mockClear();
		unregister.mockClear();
	});

	function press() {
		const handler = register.mock.calls.at(-1)![1];
		const event = { preventDefault: vi.fn() } as unknown as KeyboardEvent;
		handler(event);
		return event;
	}

	it('registers the lower-cased key in its context and unregisters on destroy', () => {
		const action = hotkey(null, { key: 'F', context: 'planet-overview', onPress: vi.fn() });
		expect(register).toHaveBeenCalledWith('f', expect.any(Function), 'planet-overview');
		action.destroy();
		expect(unregister).toHaveBeenCalledWith('f', 'planet-overview');
	});

	it('registers nothing without a key', () => {
		const action = hotkey(null, { onPress: vi.fn() });
		action.destroy();
		expect(register).not.toHaveBeenCalled();
		expect(unregister).not.toHaveBeenCalled();
	});

	it('prevents the default and calls the latest onPress', () => {
		const first = vi.fn();
		const second = vi.fn();
		const action = hotkey(null, { key: 'a', onPress: first });
		action.update({ key: 'a', onPress: second });

		const event = press();
		expect(event.preventDefault).toHaveBeenCalled();
		expect(first).not.toHaveBeenCalled();
		expect(second).toHaveBeenCalledOnce();
		// Same key: no re-registration
		expect(register).toHaveBeenCalledOnce();
	});

	it('moves the registration when the key changes', () => {
		const action = hotkey(null, { key: 'a', onPress: vi.fn() });
		action.update({ key: 'b', onPress: vi.fn() });
		expect(unregister).toHaveBeenCalledWith('a', undefined);
		expect(register).toHaveBeenLastCalledWith('b', expect.any(Function), undefined);
	});
});
