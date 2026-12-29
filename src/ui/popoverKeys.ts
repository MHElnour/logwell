// What every popover is and does (the add bar's, the repeat picker's and those of lines): its keys, the focus on what one
// opens with, and the press outside that closes one.

// tagName, not instanceof: the view can live in a popout window with its own HTMLElement classes.
const isInput = (el: EventTarget | null): boolean => {
	const tag = (el as HTMLElement | null)?.tagName;
	return tag === "INPUT" || tag === "SELECT";
};

export function focusables(root: HTMLElement): HTMLElement[] {
	return [...root.querySelectorAll<HTMLElement>("button, input, select")].filter(
		(e) => !(e as HTMLButtonElement).disabled && e.getAttribute("tabindex") !== "-1",
	);
}

/**
 * Moves the focus from a layout effect, once everything that was drawn with `el` is done: a popover around it shows and
 * places itself in a layout effect that runs later, and what is not shown takes no focus. Still before the next frame or
 * key, so that it never takes the focus from where the user went.
 */
export function focusWhenDrawn(el: HTMLElement | null | undefined, options?: FocusOptions): void {
	queueMicrotask(() => el?.focus(options));
}

/** Whether the focus is on nothing, as after the element that had it is gone: the browser then names the body. */
export const isFocusLost = (doc: Document): boolean => doc.activeElement === null || doc.activeElement === doc.body;

/**
 * Calls `onPress` after each press that is neither on a popover nor on a control in `area`, the line of that popover (or
 * the popover alone): those act on their own. By then the browser has moved the focus, and what waited in the popover is
 * saved. `lostFrom` is what had the focus when the press left it on nothing, or on what is around the area; else null.
 * Returns what ends it.
 */
export function onPressOutside(area: HTMLElement, onPress: (lostFrom: Element | null) => void): () => void {
	const doc = area.ownerDocument;
	const onMouseDown = (e: MouseEvent) => {
		const target = e.target as Element;
		const control = target.closest('[role="dialog"], button, label, input');
		if (control !== null && area.contains(control)) return;
		const before = doc.activeElement;
		doc.defaultView?.setTimeout(() => {
			const isLost = isFocusLost(doc) || (area.contains(target) && doc.activeElement!.contains(area));
			onPress(isLost ? (before ?? doc.body) : null);
		}, 0);
	};
	doc.addEventListener("mousedown", onMouseDown, true);
	return () => doc.removeEventListener("mousedown", onMouseDown, true);
}

/**
 * The last press in each popover, and what had the focus in it before: while the popover itself has the focus, Tab goes
 * on from the one, and an arrow key goes back to the other.
 */
const lastPress = new WeakMap<HTMLElement, { on: Element; focused: HTMLElement | null }>();

/**
 * Keeps a held Enter to the control it was pressed on, for all of a page or a dialog (`root`), its popovers included. On a
 * button such as − or a month arrow it goes on repeating. Where the press moved the focus, into what it opened or back
 * to the button of what it closed, it does nothing until it is pressed anew, and in a field it picks, saves or submits
 * once. Returns what ends it.
 */
export function limitHeldEnter(root: HTMLElement): () => void {
	// Forgotten when the key is let go, and when the focus leaves: the key can be let go where this one is not told.
	let pressedOn: EventTarget | null = null;
	const onKeyDown = (e: KeyboardEvent) => {
		if (e.key !== "Enter" || e.isComposing) return;
		if (!e.repeat) pressedOn = e.target;
		else if (e.target !== pressedOn || isInput(e.target)) {
			e.preventDefault();
			e.stopPropagation();
		}
	};
	const onEnd = (e: Event) => {
		if (e.type === "focusout" || (e as KeyboardEvent).key === "Enter") pressedOn = null;
	};
	root.addEventListener("keydown", onKeyDown, true);
	root.addEventListener("keyup", onEnd, true);
	root.addEventListener("focusout", onEnd);
	return () => {
		root.removeEventListener("keydown", onKeyDown, true);
		root.removeEventListener("keyup", onEnd, true);
		root.removeEventListener("focusout", onEnd);
	};
}

/**
 * What makes an element a popover, named by the text `titleId`: spread it on the element. A press on text, a gap or a
 * disabled control in it gives it the focus itself, so that its keys go on working.
 */
export function popoverBox(ref: { current: HTMLDivElement | null }, titleId: string, close: () => void) {
	return {
		ref,
		role: "dialog" as const,
		"aria-labelledby": titleId,
		tabIndex: -1,
		onMouseDown: (e: MouseEvent) => {
			const root = ref.current;
			if (root === null) return;
			const active = root.ownerDocument.activeElement as HTMLElement | null;
			const focused = active === root ? (lastPress.get(root)?.focused ?? null) : root.contains(active) ? active : null;
			lastPress.set(root, { on: e.target as Element, focused });
		},
		onKeyDown: (e: KeyboardEvent) => popoverKeyDown(e, ref.current, close),
	};
}

/** The keys every popover shares. Without `root`, for a part of a form such as the panel of a chip, Tab goes on past its end. */
export function popoverKeyDown(e: KeyboardEvent, root: HTMLElement | null, close: () => void): void {
	if (e.isComposing) return;
	if (e.key === "Escape") {
		e.preventDefault();
		e.stopPropagation();
		close();
	} else if (e.key === "Enter") {
		// The focused control acts on its own (a button's click); the form must not save.
		e.stopPropagation();
		if (isInput(e.target)) e.preventDefault();
	} else if (root !== null && (e.key === "Tab" || (e.key.startsWith("Arrow") && root === root.ownerDocument.activeElement))) {
		const press = lastPress.get(root);
		if (e.key !== "Tab" && press?.focused != null && root.contains(press.focused)) {
			e.preventDefault();
			press.focused.focus();
			return;
		}
		const isBack = e.key === "Tab" ? e.shiftKey : e.key === "ArrowUp" || e.key === "ArrowLeft";
		const list = focusables(root);
		const first = list[0];
		const last = list[list.length - 1];
		if (first === undefined || last === undefined) {
			e.preventDefault();
			return;
		}
		const active = root.ownerDocument.activeElement;
		const isOutside = !root.contains(active);
		// An option reached with the arrow keys is no Tab stop: Tab goes on from where it stands, and round at the end.
		if (!isOutside && !list.includes(active as HTMLElement)) {
			const from = active === root && press !== undefined && root.contains(press.on) ? press.on : active!;
			const side = isBack ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
			const near = (isBack ? [...list].reverse() : list).find((el) => from.compareDocumentPosition(el) & side);
			e.preventDefault();
			(near ?? (isBack ? last : first)).focus();
			return;
		}
		if (!isOutside && active !== (isBack ? first : last)) return;
		e.preventDefault();
		(isBack ? last : first).focus();
	}
}
