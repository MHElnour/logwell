import type { RefObject, TargetedKeyboardEvent } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { DateSpec, Task } from "../domain/types";
import { toggleComplete } from "./actions";
import type { MenuSpec, UiHost } from "./host";
import { showRowMenu } from "./overlays";
import { reopenOccurrence } from "./repeatActions";
import { LINGER_MS } from "./useLingering";

/** The focusable items of every task list and board column. */
export const ROW_ITEMS = ".cp-task-row, .cp-board-item";

/**
 * Sent to a focused row when Cmd/Ctrl+Enter is pressed. The view's keymap
 * scope sends it, because Obsidian's global Mod+Enter hotkeys stop the
 * keydown before it reaches the row (see CheckpointView).
 */
export const TOGGLE_COMPLETE_EVENT = "cp-toggle-complete";

/** What ends the wait of each element that `holdToggle` was called for. */
const held = new WeakMap<HTMLElement, () => void>();

/**
 * Called for what gets the focus because the focused row left its list: a row, or the heading or button that takes over
 * when no row is left. The toggle key was meant for the row that left. So for as long as a completed row stays,
 * Cmd/Ctrl+Enter does nothing here, and an Enter that is held down does nothing until it is pressed anew: on a button
 * it would click again and again. Every other key works at once.
 */
export function holdToggle(el: HTMLElement): void {
	const win = el.ownerDocument.defaultView;
	if (win === null) return;
	held.get(el)?.();
	let isFresh = true;
	const timer = win.setTimeout(() => (isFresh = false), LINGER_MS);
	const onKey = (e: Event) => {
		const key = e.type === TOGGLE_COMPLETE_EVENT ? null : (e as KeyboardEvent);
		if (key !== null && key.key !== "Enter") return;
		if (key?.repeat !== true && !(isFresh && (key === null || key.metaKey || key.ctrlKey))) {
			end();
			return;
		}
		e.preventDefault();
		e.stopImmediatePropagation();
	};
	const events = ["keydown", TOGGLE_COMPLETE_EVENT];
	const end = () => {
		win.clearTimeout(timer);
		held.delete(el);
		for (const name of events) el.removeEventListener(name, onKey, true);
	};
	for (const name of events) el.addEventListener(name, onKey, true);
	held.set(el, end);
}

/**
 * The completion toggle of a task row or board item: the transient `is-completing` and
 * `is-just-completed` states, and the TOGGLE_COMPLETE_EVENT listener on `el`. `shown` is the schedule
 * the row shows, so a repeating task completes the occurrence on screen; `occurrenceDate` is set for a
 * Completed history row, where the toggle reopens that date instead (nothing, once the task no longer repeats).
 */
export function useCompleteToggle(
	host: UiHost,
	task: Task,
	shown: DateSpec | null,
	el: RefObject<HTMLElement>,
	occurrenceDate: string | null = null,
	complete?: (task: Task, shown: DateSpec | null) => Promise<void>,
) {
	const taskRef = useRef(task);
	taskRef.current = task;
	const shownRef = useRef(shown);
	shownRef.current = shown;
	const occurrenceRef = useRef(occurrenceDate);
	occurrenceRef.current = occurrenceDate;
	const completeRef = useRef(complete);
	completeRef.current = complete;
	// Only styles the row while the command runs; the command itself is never delayed.
	const [completing, setCompleting] = useState(false);
	// The check animation plays only on a task the user just completed, never on mount.
	const [justCompleted, setJustCompleted] = useState(false);
	const toggle = (t = taskRef.current) => {
		const date = occurrenceRef.current;
		if (date !== null) {
			if (host.app.recurrence.canReopen(t.id, date)) void reopenOccurrence(host, t, date);
			return;
		}
		setJustCompleted(t.status === "open");
		if (t.status === "open") setCompleting(true);
		// A dashboard block completes through its own handler (it adds the Undo notice and redraws at once).
		const run = completeRef.current;
		void (t.status === "open" && run !== undefined ? run(t, shownRef.current) : toggleComplete(host, t, shownRef.current)).finally(() => setCompleting(false));
	};
	useEffect(() => {
		const node = el.current;
		if (node === null) return;
		const onToggle = () => toggle();
		node.addEventListener(TOGGLE_COMPLETE_EVENT, onToggle);
		return () => node.removeEventListener(TOGGLE_COMPLETE_EVENT, onToggle);
	}, [host]);
	return { completing, justCompleted, toggle, animationEnded: () => setJustCompleted(false) };
}

/**
 * The keys of a focusable task row or board item: Up and Down move among the `itemSelector` items
 * inside the nearest `listSelector`, Cmd/Ctrl+Enter toggles, Enter or Space opens, ContextMenu or
 * Shift+F10 shows the menu under the item.
 */
export function onItemKeyDown(
	e: TargetedKeyboardEvent<HTMLElement>,
	host: UiHost,
	{ listSelector, itemSelector, toggle, open, menu }: {
		listSelector: string;
		itemSelector: string;
		toggle: () => void;
		open: () => void;
		/** Omitted where a row has no menu (a dashboard block): the menu keys then do nothing. */
		menu?: (el: HTMLElement) => MenuSpec;
	},
): void {
	const el = e.currentTarget;
	if (e.key === "ArrowDown" || e.key === "ArrowUp") {
		e.preventDefault();
		const items = [...(el.closest(listSelector)?.querySelectorAll<HTMLElement>(itemSelector) ?? [])];
		const i = items.indexOf(el);
		items[e.key === "ArrowDown" ? Math.min(i + 1, items.length - 1) : Math.max(i - 1, 0)]?.focus();
	} else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
		e.preventDefault();
		// Held down, the key would go on to the next row once the focus is there, and complete that one too.
		if (!e.repeat) toggle();
	} else if (e.key === "Enter" || e.key === " ") {
		e.preventDefault();
		open();
	} else if (menu !== undefined && (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) {
		e.preventDefault();
		const rect = el.getBoundingClientRect();
		showRowMenu(host, el, { x: rect.left + 24, y: rect.bottom }, menu(el));
	}
}
