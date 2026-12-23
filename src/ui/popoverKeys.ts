// The keys every popover has: the add bar's, the repeat picker's and those of the task details.

// tagName, not instanceof: the view can live in a popout window with its own HTMLElement classes.
const isInput = (el: EventTarget | null): boolean => {
	const tag = (el as HTMLElement | null)?.tagName;
	return tag === "INPUT" || tag === "SELECT";
};

/** A native date or time input: Tab goes through its parts before it leaves. */
const hasParts = (el: Element | null): boolean => el?.tagName === "INPUT" && /^(date|time)$/.test((el as HTMLInputElement).type);

export function focusables(root: HTMLElement): HTMLElement[] {
	return [...root.querySelectorAll<HTMLElement>("button, input, select")].filter(
		(e) => !(e as HTMLButtonElement).disabled && e.getAttribute("tabindex") !== "-1",
	);
}

/** Lets the browser handle this Tab, and brings the focus to `to` when it leaves the popover with it. */
function wrapOnLeave(root: HTMLElement, to: HTMLElement): void {
	const onLeave = (e: FocusEvent) => {
		if (!root.contains(e.relatedTarget as Node | null)) to.focus();
	};
	root.addEventListener("focusout", onLeave, { once: true });
	// The browser moves the focus right after the key's handlers.
	root.ownerDocument.defaultView?.setTimeout(() => root.removeEventListener("focusout", onLeave), 0);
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
		if (!isOutside && active !== (e.shiftKey ? first : last)) return;
		const to = e.shiftKey ? last : first;
		if (!isOutside && hasParts(active)) {
			wrapOnLeave(root, to);
			return;
		}
		e.preventDefault();
		to.focus();
	}
}
