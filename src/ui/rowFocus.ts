import { useLayoutEffect, useRef } from "preact/hooks";
import { scrollersAround } from "./drag";
import { hasOverlay, openedFrom, whenOverlaysClose } from "./overlays";
import { ROW_ITEMS, holdToggle } from "./rowItem";
import { virtualHandle } from "./virtual";

// The keyboard focus of the shared task rows and board cards. A row that is completed, deleted, edited, undone or
// synced out of its list takes the focus with it: the browser then has it nowhere, and the next key goes nowhere. So a
// view notes, before each change it draws, where the focused row is among the others, and when the row is gone gives the
// focus to the row that took its place. A key that moves a row (1 to 4, Alt+Arrow) keeps the focus on it: that view
// focuses the row itself, earlier, and then nothing is lost here.

const BOXES = ".cp-task-rows, .cp-board-cards";
/** The parts of a view that are lists of their own: a matrix quadrant, a board column. Without any the view is one list. */
const PARTS = "[data-quadrant], [data-column]";
const COMPLETED = ".cp-completed-group";
const COMPLETED_TOGGLE = ".cp-completed-toggle";

/** One listbox as the last render drew it. */
interface Box {
	el: HTMLElement;
	/** The keys of its rows or cards, drawn or not. */
	keys: readonly string[];
	/** The rows inside each drawn one: itself, or a card's task and its nested subtasks. */
	inside: Map<string, string[]>;
}

/** The place of a row: its listbox, its row or card there, and its position inside that. */
interface Spot {
	box: number;
	key: number;
	item: number;
}

interface Held {
	root: HTMLElement;
	/** What has the focus: the row, or its checkbox. */
	active: HTMLElement;
	parts: HTMLElement[];
	part: HTMLElement;
	/** The listboxes of the part that hold the same kind of rows: open ones, or those of its Completed group. */
	boxes: Box[];
	spot: Spot;
	completed: boolean;
	/** The row shows in its scrollers. One scrolled out of sight must not pull the view to it when it goes. */
	shown: boolean;
}

const keyOf = (el: HTMLElement) => el.dataset.rowKey ?? el.dataset.taskId ?? "";
const itemsIn = (el: Element) => [...el.querySelectorAll<HTMLElement>(ROW_ITEMS)];
const itemsOf = (el: HTMLElement) => (el.matches(ROW_ITEMS) ? [el] : itemsIn(el));

function readBox(el: HTMLElement): Box {
	const inside = new Map([...el.children].filter((c) => (c as HTMLElement).dataset.taskId !== undefined).map((c) => [keyOf(c as HTMLElement), itemsOf(c as HTMLElement).map(keyOf)]));
	return { el, keys: virtualHandle(el)?.keys ?? [...inside.keys()], inside };
}

function isShown(el: HTMLElement): boolean {
	const r = el.getBoundingClientRect();
	return scrollersAround(el).every((s) => {
		const view = s.getBoundingClientRect();
		return r.bottom > view.top && r.top < view.bottom && r.right > view.left && r.left < view.right;
	});
}

/** What has the focus, or had it: while the menu of a row or a dialog that follows it has it, that row. */
function readFocus(root: HTMLElement): HTMLElement | null {
	const active = root.ownerDocument.activeElement as HTMLElement | null;
	return root.contains(active) ? active : openedFrom(root);
}

/** Where the focused row of `root` is; null when no row there has the focus. */
function readHeld(root: HTMLElement | null): Held | null {
	const active = root === null ? null : readFocus(root);
	if (root === null || active === null) return null;
	const row = active.closest<HTMLElement>(ROW_ITEMS);
	const el = row?.closest<HTMLElement>(BOXES) ?? null;
	if (row === null || el === null || !root.contains(el)) return null;
	const part = row.closest<HTMLElement>(PARTS) ?? root;
	const completed = el.closest(COMPLETED) !== null;
	const boxes = [...part.querySelectorAll<HTMLElement>(BOXES)].filter((b) => (b.closest(COMPLETED) !== null) === completed).map(readBox);
	const box = boxes.findIndex((b) => b.el === el);
	const key = keyOf(row);
	const [outer, items] = [...boxes[box]!.inside].find(([, inside]) => inside.includes(key)) ?? [key, [key]];
	return {
		root,
		active,
		parts: [...root.querySelectorAll<HTMLElement>(PARTS)],
		part,
		boxes,
		spot: { box, key: boxes[box]!.keys.indexOf(outer), item: items.indexOf(key) },
		completed,
		shown: isShown(row),
	};
}

/** The rows after (step 1) or before (-1) a place, the nearest first, as the last render had them. */
function* rowsFrom(boxes: Box[], spot: Spot, step: 1 | -1): Generator<{ el: HTMLElement; key: string }> {
	let from: Spot | null = spot;
	for (let b = spot.box; b >= 0 && b < boxes.length; b += step, from = null) {
		const { el, keys, inside } = boxes[b]!;
		if (!el.isConnected) continue;
		for (let k = from?.key ?? (step > 0 ? 0 : keys.length - 1); k >= 0 && k < keys.length; k += step, from = null) {
			const items: string[] = inside.get(keys[k]!) ?? [keys[k]!];
			for (let i = from === null ? (step > 0 ? 0 : items.length - 1) : from.item + step; i >= 0 && i < items.length; i += step) yield { el, key: items[i]! };
		}
	}
}

/** Focuses the nearest row on one side of the place that is still in its listbox; false when there is none. */
function focusNearest(held: Held, step: 1 | -1, options: FocusOptions): boolean {
	const drawn = new Map<HTMLElement, Map<string, HTMLElement>>();
	for (const { el, key } of rowsFrom(held.boxes, held.spot, step)) {
		let items = drawn.get(el);
		if (items === undefined) drawn.set(el, (items = new Map(itemsIn(el).map((item) => [keyOf(item), item]))));
		const item = items.get(key);
		if (item !== undefined) {
			holdToggle(item);
			item.focus(options);
			return true;
		}
		const handle = virtualHandle(el);
		const index = handle?.indexOfKey(key) ?? -1;
		if (handle === undefined || index < 0) continue;
		// Not drawn: its listbox draws it, then focuses it.
		const pick = (card: HTMLElement) => {
			const row = itemsOf(card).at(step > 0 ? 0 : -1) ?? null;
			if (row !== null) holdToggle(row);
			return row;
		};
		handle.focusIndex(index, pick, options);
		return true;
	}
	return false;
}

function restore(held: Held, controls: readonly string[]): void {
	const { root, active, part } = held;
	const doc = root.ownerDocument;
	// Only a focus the change itself took away: not one that is already somewhere else.
	if (doc.activeElement !== null && doc.activeElement !== doc.body) return;
	if (root.closest("[hidden]") !== null) return;
	// A row that is about to be drawn gets it.
	if ([...root.querySelectorAll(BOXES)].some((box) => virtualHandle(box)?.pendingKey != null)) return;
	const options: FocusOptions = { preventScroll: !held.shown };
	const take = (el: HTMLElement | null | undefined): boolean => {
		if (el == null) return false;
		holdToggle(el);
		el.focus(options);
		return true;
	};
	const control = (within: HTMLElement): boolean => controls.some((selector) => take(within.querySelector<HTMLElement>(`${selector}:not(:disabled)`)));
	// The row is still there, only put elsewhere among the others: taking an element out to move it drops its focus. The
	// view stays, wherever the row went; one that a key moved is shown by the view that moved it.
	if (root.contains(active)) {
		active.focus({ preventScroll: true });
		return;
	}
	if (focusNearest(held, 1, options) || focusNearest(held, -1, options)) return;
	if (part.isConnected && (take(part.querySelector<HTMLElement>(COMPLETED_TOGGLE)) || (held.completed && take(itemsIn(part).at(-1))) || control(part))) return;
	// The column went with its last card, or has no control of its own: on to the next one, else the previous one.
	const at = held.parts.indexOf(part);
	for (const other of [...held.parts.slice(at + 1), ...held.parts.slice(0, Math.max(at, 0)).reverse()]) {
		if (root.contains(other) && (take(itemsIn(other)[0]) || control(other))) return;
	}
	control(root);
}

/**
 * Keeps the focus in a view when the focused row leaves it: the next row gets it, at the end the previous one, and with
 * no row left the toggle of the Completed group or the first of `controls` that is there. A row that only goes to
 * another group of the same list (the open Completed group, another day) is not followed: the focus keeps its place, so
 * the next key acts on the next task. With a menu, a dialog or a popover open the focus waits until that closes. Called
 * by the component that draws every list of the view, after what focuses a moved row. `root` holds the lists and stays
 * when they empty; `view` names what it shows, and a change of it is not a row that left.
 */
export function useRowFocus({ root, controls, view = "" }: { root: () => HTMLElement | null; controls: readonly string[]; view?: string }): void {
	const held = useRef<Held | null>(null);
	const lastView = useRef(view);
	/** Ends the wait for what is open over the view, while a row that left it is still to be made up for. */
	const endWait = useRef<(() => void) | null>(null);
	const stopWaiting = () => {
		endWait.current?.();
		endWait.current = null;
	};
	// Read while the page still shows the last render, before the rows change.
	const viewChanged = lastView.current !== view;
	held.current = viewChanged ? null : readHeld(root());
	lastView.current = view;
	useLayoutEffect(() => {
		const was = held.current;
		held.current = null;
		if (viewChanged) stopWaiting();
		if (was === null) return;
		const doc = was.root.ownerDocument;
		if (was.root.contains(was.active) && doc.activeElement !== doc.body) return;
		if (!hasOverlay(doc)) {
			restore(was, controls);
			return;
		}
		stopWaiting();
		endWait.current = whenOverlaysClose(doc, () => {
			endWait.current = null;
			restore(was, controls);
		});
	});
	useLayoutEffect(() => stopWaiting, []);
}
