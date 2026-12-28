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
			const now = doc.activeElement;
			const isLost = now === null || now === doc.body || (area.contains(target) && now.contains(area));
			onPress(isLost ? (before ?? doc.body) : null);
		}, 0);
	};
	doc.addEventListener("mousedown", onMouseDown, true);
	return () => doc.removeEventListener("mousedown", onMouseDown, true);
}

/** What was pressed last in each popover: Tab goes on from there while the popover itself has the focus. */
const lastPressed = new WeakMap<HTMLElement, Element>();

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
			if (ref.current !== null) lastPressed.set(ref.current, e.target as Element);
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
	} else if (e.key === "Tab" && root !== null) {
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
			const pressed = active === root ? lastPressed.get(root) : undefined;
			const from = pressed !== undefined && root.contains(pressed) ? pressed : active!;
			const side = e.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
			const near = (e.shiftKey ? [...list].reverse() : list).find((el) => from.compareDocumentPosition(el) & side);
			e.preventDefault();
			(near ?? (e.shiftKey ? last : first)).focus();
			return;
		}
		if (!isOutside && active !== (e.shiftKey ? first : last)) return;
		e.preventDefault();
		(e.shiftKey ? last : first).focus();
	}
}
