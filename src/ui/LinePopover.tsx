import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { useStableCallback } from "./hooks";
import { type PopAlign, usePopoverFit } from "./popoverFit";
import { focusables, onPressOutside, popoverBox } from "./popoverKeys";

/** The space between a line and its popover. */
const GAP = 4;

/** What differs between the popovers of lines. */
export interface PopoverLook {
	cls?: string;
	/** The selector of what gets the focus; without it, the first control does. */
	focus?: string;
}

/** What closes each open popover of a line, as Escape does. */
const closers = new WeakMap<Element, () => void>();

/**
 * Closes the popover of a line that is open in `root`, as Escape does; true when there was one. For a window that gets
 * Escape before the popover does.
 */
export function closeLinePopover(root: ParentNode): boolean {
	const pop = root.querySelector(".cp-line-pop");
	const close = pop === null ? undefined : closers.get(pop);
	close?.();
	return close !== undefined;
}

/** Gives the focus to the button that opens the popover of `line`: `button`, or its first one with `aria-haspopup`. */
export function focusOpener(line: HTMLElement, button = "[aria-haspopup]"): void {
	line.querySelector<HTMLElement>(button)?.focus({ preventScroll: true });
}

/**
 * The popover of a line, such as a property in the task details, inside that line (its parent element): under it, or
 * above it or, unless it `shrinks`, over it where the window leaves no room under it. Escape, a press on anything but it
 * and the controls of the line, a focus outside the line, a dialog, and leaving its section or tab close it. The focus it
 * holds then goes to the button that opened it, as does a focus that such a press leaves on nothing.
 */
export function LinePopover(props: PopoverLook & {
	/** The id of the text that names it. */
	titleId: string;
	onClose: () => void;
	/** What stays in place above the part that scrolls. */
	head?: ComponentChildren;
	/** Keeps clear of the line: with little room it is less high, not laid over the line. For a list, which scrolls anyway. */
	shrinks?: boolean;
	/** Where it stands when it is not simply right-aligned to its line: see `usePopoverFit`. */
	align?: PopAlign;
	/** The focus stays in the field it opened with: a press on a row, a scrollbar or an empty part does not take it. */
	keepsFocus?: boolean;
	/**
	 * The selector of the button in the line whose menu opened it. That button gets the focus back, and a press or a focus
	 * elsewhere in the line closes it too, as nothing there belongs to it.
	 */
	fromMenu?: string;
	/** Runs before Escape closes it, wherever in it the focus is. */
	onEscape?: () => void;
	children: ComponentChildren;
}) {
	const ref = useRef<HTMLDivElement>(null);
	const onClose = useStableCallback(props.onClose);
	const dismiss = useStableCallback(() => {
		props.onEscape?.();
		props.onClose();
	});
	// Declared first: the focus leaves the popover while it is still shown, so an entry that waits is saved as on any other leaving.
	useLayoutEffect(() => {
		const pop = ref.current;
		const line = pop?.parentElement;
		if (pop == null || line == null) return;
		closers.set(pop, dismiss);
		// Opened from elsewhere ("Edit repeat…" in a row menu), the line can be out of sight.
		line.scrollIntoView({ block: "nearest" });
		return () => {
			if (pop.contains(pop.ownerDocument.activeElement)) focusOpener(line, props.fromMenu);
		};
	}, []);
	usePopoverFit(ref, onClose, GAP, props.shrinks !== true, props.align);
	useLayoutEffect(() => {
		const pop = ref.current;
		if (pop === null) return;
		const control = (props.focus === undefined ? null : pop.querySelector<HTMLElement>(props.focus)) ?? focusables(pop)[0] ?? pop;
		control.focus({ preventScroll: true });
		// The chosen one of many options can be below the part of the popover that shows.
		control.scrollIntoView({ block: "nearest" });
	}, []);
	useLayoutEffect(() => {
		const pop = ref.current;
		const line = pop?.parentElement;
		if (pop == null || line == null) return;
		const doc = pop.ownerDocument;
		const inside = props.fromMenu === undefined ? line : pop;
		// The controls of the line act on their own: its button closes the popover, a clear button also drops the entry.
		const endPress = onPressOutside(inside, (lostFrom) => {
			onClose();
			if (lostFrom !== null) focusOpener(line, props.fromMenu);
		});
		const onFocus = (e: Event) => {
			if (!inside.contains(e.target as Node)) onClose();
		};
		// The popover is in the top layer: it would cover a dialog, which need not take the focus.
		const dialogs = new MutationObserver((changes) => {
			if (changes.some((c) => [...c.addedNodes].some((n) => (n as Element).classList?.contains("modal-container")))) onClose();
		});
		dialogs.observe(doc.body, { childList: true });
		doc.addEventListener("focusin", onFocus);
		return () => {
			dialogs.disconnect();
			endPress();
			doc.removeEventListener("focusin", onFocus);
		};
	}, []);
	const box = popoverBox(ref, props.titleId, onClose);
	const onKeyDown = (e: KeyboardEvent) => {
		if (e.key === "Escape" && !e.isComposing) props.onEscape?.();
		box.onKeyDown(e);
	};
	const onMouseDown = (e: MouseEvent) => {
		box.onMouseDown(e);
		// In the field a press places the cursor and selects text.
		if (props.keepsFocus === true && (e.target as Element).tagName !== "INPUT") e.preventDefault();
	};
	return (
		<div
			{...box}
			class={`cp-pop cp-line-pop ${props.cls ?? ""}`}
			onKeyDown={onKeyDown}
			onMouseDown={onMouseDown}
		>
			{props.head}
			<div class="cp-pop-body">{props.children}</div>
		</div>
	);
}
