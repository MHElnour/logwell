import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { useStableCallback } from "./hooks";
import { usePopoverFit } from "./popoverFit";
import { focusables, onPressOutside, popoverKeyDown } from "./popoverKeys";

/** The space between a line and its popover. */
const GAP = 4;

/** What differs between the popovers of lines. */
export interface PopoverLook {
	cls?: string;
	/** The selector of what gets the focus; without it, the first control does. */
	focus?: string;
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
	// Declared first: the focus leaves the popover while it is still shown, so an entry that waits is saved as on any other leaving.
	useLayoutEffect(() => {
		const pop = ref.current;
		const line = pop?.parentElement;
		if (pop == null || line == null) return;
		// Opened from elsewhere ("Edit repeat…" in a row menu), the line can be out of sight.
		line.scrollIntoView({ block: "nearest" });
		return () => {
			if (pop.contains(pop.ownerDocument.activeElement)) focusOpener(line, props.fromMenu);
		};
	}, []);
	usePopoverFit(ref, onClose, GAP, props.shrinks !== true);
	useLayoutEffect(() => {
		const pop = ref.current;
		if (pop === null) return;
		const control = (props.focus === undefined ? null : pop.querySelector<HTMLElement>(props.focus)) ?? focusables(pop)[0] ?? pop;
		control.focus({ preventScroll: true });
		// The chosen one of many options can be below the part of the popover that shows.
		control.scrollIntoView({ block: "nearest" });
	}, []);
	useEffect(() => {
		const pop = ref.current;
		const line = pop?.parentElement;
		if (pop == null || line == null) return;
		const doc = pop.ownerDocument;
		const inside = props.fromMenu === undefined ? line : pop;
		/** The controls of the line act on their own: its button closes the popover, a clear button also drops the entry. */
		const isPartOf = (target: Element) => {
			const control = pop.contains(target) ? pop : target.closest("button, label");
			return control !== null && inside.contains(control);
		};
		const onPress = () => {
			// After the press: the browser first moves the focus, and what waits in the editor is saved.
			doc.defaultView?.setTimeout(() => {
				const isLost = doc.activeElement === doc.body;
				onClose();
				if (isLost) focusOpener(line, props.fromMenu);
			}, 0);
		};
		const endPress = onPressOutside(pop, onPress, isPartOf);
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
	const onKeyDown = (e: KeyboardEvent) => {
		if (e.key === "Escape" && !e.isComposing) props.onEscape?.();
		popoverKeyDown(e, ref.current, onClose);
	};
	const onMouseDown = (e: MouseEvent) => {
		// In the field a press places the cursor and selects text.
		if ((e.target as Element).tagName !== "INPUT") e.preventDefault();
	};
	return (
		<div
			ref={ref}
			class={`cp-pop cp-line-pop ${props.cls ?? ""}`}
			role="dialog"
			aria-labelledby={props.titleId}
			tabIndex={-1}
			onKeyDown={onKeyDown}
			onMouseDown={props.keepsFocus === true ? onMouseDown : undefined}
		>
			{props.head}
			<div class="cp-pop-body">{props.children}</div>
		</div>
	);
}
