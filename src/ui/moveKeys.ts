import type { RefObject } from "preact";
import { useLayoutEffect } from "preact/hooks";
import { useStableCallback } from "./hooks";

// Alt+Arrow moves of a focused card on the board and the matrix. Obsidian's global hotkeys (Alt+Left/Right =
// back/forward on Windows and Linux) run before the page sees the key, so CheckpointView registers the four
// combinations on the view's Scope and hands them to the focused card with an event. No obsidian import.

/** Keydown events the Scope already turned into a move, so the page's own key handler skips them. */
const routedMoves = new WeakSet<Event>();

/**
 * True when the key was consumed: a card matching `selector` has focus in `container` and answered. The card's
 * handler reports in `detail.acted`; when it did not act, the caller returns true to the Scope, so Obsidian's
 * default for the key still runs.
 */
export function routeMove(container: HTMLElement, evt: KeyboardEvent, selector: string, event: string): boolean {
	const focused = container.ownerDocument.activeElement;
	if (focused === null || !focused.matches(selector) || !container.contains(focused)) return false;
	const detail: { key: string; acted: boolean } = { key: evt.key, acted: false };
	routedMoves.add(evt);
	focused.dispatchEvent(new CustomEvent(event, { bubbles: true, detail }));
	if (!detail.acted) routedMoves.delete(evt);
	return detail.acted;
}

/** Offers a key pressed on a card (of class `cls`) to `move`, which returns whether it was a move key; one the Scope already used is not offered again. */
export function takeMoveKey(e: KeyboardEvent, cls: string, move: (card: HTMLElement) => boolean): void {
	const card = e.target as HTMLElement | null;
	if (card === null || !card.classList?.contains(cls) || e.ctrlKey || e.metaKey || e.shiftKey) return;
	if (!routedMoves.has(e) && !move(card)) return;
	// Before the card's own handler: Alt+Arrow must not move focus between cards.
	e.preventDefault();
	e.stopPropagation();
}

/** Hands the Scope's move event for the card under `rootRef` (the closest `cardSelector`) to `keyMove`, which returns whether it acted. */
export function useMoveEvent(rootRef: RefObject<HTMLElement | null>, event: string, cardSelector: string, keyMove: (card: HTMLElement, key: string) => boolean): void {
	const latest = useStableCallback(keyMove);
	useLayoutEffect(() => {
		const root = rootRef.current;
		if (root === null) return;
		const onMove = (e: Event) => {
			const card = (e.target as HTMLElement | null)?.closest<HTMLElement>(cardSelector);
			const detail = (e as CustomEvent<{ key: string; acted?: boolean }>).detail;
			if (card != null && typeof detail?.key === "string") detail.acted = latest(card, detail.key);
		};
		root.addEventListener(event, onMove);
		return () => root.removeEventListener(event, onMove);
	}, []);
}
