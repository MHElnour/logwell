import type { MenuSpec, UiHost } from "./host";

// What is open over a view and has the keys, and the row it was opened from.

/** A dialog, a menu, suggestions or a popover. */
const OVERLAYS = ".modal-container, .menu, .suggestion-container, .cp-pop";

/** Whether something is open. With `page`, a popover counts only in there: a page in another tab can have left its own open. */
export const hasOverlay = (doc: Document, page: Node = doc): boolean => [...doc.querySelectorAll(OVERLAYS)].some((el) => page.contains(el) || !el.matches(".cp-pop"));

/** Calls `done` once, as soon as nothing is open over the view any more. Returns what ends the wait before that. */
export function whenOverlaysClose(doc: Document, done: () => void): () => void {
	const win = doc.defaultView;
	if (win === null) return () => {};
	let timer = 0;
	const end = () => {
		observer.disconnect();
		win.clearTimeout(timer);
	};
	const check = () => {
		win.clearTimeout(timer);
		// A moment later: a dialog that closes gives the focus back itself, and a menu can open the next one.
		timer = win.setTimeout(() => {
			if (hasOverlay(doc)) return;
			end();
			done();
		}, 0);
	};
	const observer = new win.MutationObserver(check);
	observer.observe(doc.body, { childList: true, subtree: true });
	check();
	return end;
}

/** The row whose menu is open, or the dialog or menu that directly followed it; with what ends the wait for that. */
let opener: { row: HTMLElement; end: () => void } | null = null;

/**
 * Opens the menu of a row. A row that has the focus is remembered until the menu, and what a pick in it opens, has
 * closed: a dialog takes the focus, and `useRowFocus` has to know where it was. A row that never had it, as after a long
 * press, is not: the focus is elsewhere or nowhere, and stays so.
 */
export function showRowMenu(host: UiHost, row: HTMLElement, at: Parameters<UiHost["showMenu"]>[0], menu: MenuSpec): void {
	const doc = row.ownerDocument;
	opener?.end();
	const own = row.contains(doc.activeElement) ? { row, end: () => {} } : null;
	opener = own;
	host.showMenu(at, menu, () => {
		if (own === null || opener !== own) return;
		own.end = whenOverlaysClose(doc, () => {
			if (opener === own) opener = null;
		});
	});
}

/** The row in `root` that what is open now was opened from, while the focus is there or on nothing; else null. */
export function openedFrom(root: HTMLElement): HTMLElement | null {
	const doc = root.ownerDocument;
	if (opener === null || !root.contains(opener.row) || !hasOverlay(doc)) return null;
	const active = doc.activeElement;
	return active === null || active === doc.body || active.closest(OVERLAYS) !== null ? opener.row : null;
}
