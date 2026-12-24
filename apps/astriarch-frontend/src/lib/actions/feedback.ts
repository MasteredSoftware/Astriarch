/**
 * Click feedback for Astriarch buttons (issue #113).
 *
 * A button shows three kinds of feedback:
 * - press: a :active style each component writes for its own shape, in its own <style>
 * - fired: a short glow when the action runs, by click, Enter/Space or hotkey
 * - rejected: a short red shake when the action can't run (e.g. a build you can't afford)
 *
 * Fired and rejected are a `data-feedback` attribute that lib/styles/feedback.css animates on
 * any element with the `fx` class. The `feedback` action clears the attribute when that
 * animation ends, so nothing runs on a timer. One frame after playing, the attribute is also
 * dropped if no animation started (e.g. the element was hidden), since neither end event
 * would ever fire then.
 */
import { keyboardShortcutService } from '#lib/services/keyboardShortcuts.ts';

export type FeedbackKind = 'fired' | 'rejected';

export const FEEDBACK_ATTRIBUTE = 'data-feedback';

/** The part of an Element the feedback helpers use, so they can be tested without a DOM */
export interface FeedbackTarget {
	setAttribute(name: string, value: string): void;
	removeAttribute(name: string): void;
	getBoundingClientRect(): unknown;
	getAnimations?(): ArrayLike<unknown>;
	addEventListener(type: string, listener: (event: Event) => void): void;
	removeEventListener(type: string, listener: (event: Event) => void): void;
}

/** Play the fired or rejected animation on an element, restarting it if it's already playing */
export function playFeedback(node: FeedbackTarget | null | undefined, kind: FeedbackKind): void {
	if (!node) return;
	node.removeAttribute(FEEDBACK_ATTRIBUTE);
	// Reading layout makes the browser apply the removal before the attribute comes back, so
	// a second click mid-animation starts it again instead of being ignored
	node.getBoundingClientRect();
	node.setAttribute(FEEDBACK_ATTRIBUTE, kind);

	// One-shot check: if the animation never started, neither end event will fire to clear
	// the attribute. A newer play that is animating keeps the count above zero.
	if (typeof requestAnimationFrame === 'function' && typeof node.getAnimations === 'function') {
		requestAnimationFrame(() => {
			if (node.getAnimations!().length === 0) node.removeAttribute(FEEDBACK_ATTRIBUTE);
		});
	}
}

/**
 * Decide what feedback an activation earns, running `run` only when enabled. A disabled
 * target calls `reject` instead; an enabled one is rejected when `run` returns false.
 */
export function resolveActivation(
	enabled: boolean,
	run: () => void | boolean,
	reject?: () => void
): FeedbackKind {
	if (!enabled) {
		reject?.();
		return 'rejected';
	}
	return run() === false ? 'rejected' : 'fired';
}

/**
 * Svelte action: clears the feedback attribute when its animation ends. Animations of
 * child elements bubble up too, so only the node's own count.
 */
export function feedback(node: FeedbackTarget) {
	const clear = (event: Event) => {
		if ((event.target as unknown) === node) node.removeAttribute(FEEDBACK_ATTRIBUTE);
	};
	node.addEventListener('animationend', clear);
	node.addEventListener('animationcancel', clear);
	return {
		destroy() {
			node.removeEventListener('animationend', clear);
			node.removeEventListener('animationcancel', clear);
		}
	};
}

export interface HotkeyParams {
	/** Single key, e.g. 'a'; nothing is registered when it's missing */
	key?: string;
	context?: string;
	onPress: () => void;
}

/**
 * Svelte action: runs `onPress` when the hotkey is pressed, for as long as the element is
 * mounted. It always calls the latest `onPress`, so the handler sees current props.
 */
export function hotkey(_node: unknown, params: HotkeyParams) {
	let current = params;
	let registered: { key: string; context?: string } | undefined;

	const handler = (event: KeyboardEvent) => {
		event.preventDefault();
		current.onPress();
	};

	function register() {
		if (!current.key) return;
		registered = { key: current.key.toLowerCase(), context: current.context };
		keyboardShortcutService.registerShortcut(registered.key, handler, registered.context);
	}

	function unregister() {
		if (!registered) return;
		keyboardShortcutService.unregisterShortcut(registered.key, registered.context);
		registered = undefined;
	}

	register();

	return {
		update(next: HotkeyParams) {
			const changed =
				next.key?.toLowerCase() !== registered?.key || next.context !== registered?.context;
			current = next;
			if (changed) {
				unregister();
				register();
			}
		},
		destroy: unregister
	};
}
