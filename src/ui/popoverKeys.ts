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
 * Calls `onPress` at each press outside `anchor`, the element that holds a popover and its button. With `isInside`, that
 * tells which presses are inside. Returns what ends it.
 */
export function onPressOutside(anchor: HTMLElement, onPress: () => void, isInside: (target: Element) => boolean = (target) => anchor.contains(target)): () => void {
	const doc = anchor.ownerDocument;
	const onMouseDown = (e: MouseEvent) => {
		if (!isInside(e.target as Element)) onPress();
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

/** The keys every popover shares. */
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
