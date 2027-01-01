import { Scope, type View } from "obsidian";
import { ROW_ITEMS, TOGGLE_COMPLETE_EVENT } from "../ui/rowItem";

/**
 * The key scope of a view that shows task rows. Obsidian's global Mod+Enter hotkeys (open link in new tab/window/split)
 * consume the key before it reaches the page, so the task row never sees Cmd/Ctrl+Enter. The view's own scope runs
 * first while it is active.
 */
export function rowKeyScope(view: Pick<View, "app" | "containerEl">): Scope {
	const scope = new Scope(view.app.scope);
	scope.register(["Mod"], "Enter", (evt) => toggleFocusedRow(view.containerEl, evt));
	return scope;
}

/** Cmd/Ctrl+Enter on a focused task row or board card toggles completion, once per press (as in `onItemKeyDown`). */
function toggleFocusedRow(containerEl: HTMLElement, evt: KeyboardEvent): boolean {
	const focused = containerEl.doc.activeElement;
	const row = focused?.instanceOf(HTMLElement) ? focused.closest(ROW_ITEMS) : null;
	if (row === null || row === undefined || !containerEl.contains(row)) return true;
	if (!evt.repeat) row.dispatchEvent(new CustomEvent(TOGGLE_COMPLETE_EVENT));
	return false;
}
