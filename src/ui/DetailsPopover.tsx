import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { useStableCallback } from "./hooks";
import { usePopoverFit } from "./popoverFit";
import { focusables, onPressOutside, popoverKeyDown } from "./popoverKeys";

/** The space between a line of the details and its popover. */
const GAP = 4;

/** What differs between the popovers of the details. */
export interface PopoverLook {
	cls?: string;
	/** The selector of what gets the focus; without it, the first control does. */
	focus?: string;
}

/** Gives the focus to the button that opens the popover of `line`: its first one with `aria-haspopup`. */
export function focusOpener(line: HTMLElement): void {
	line.querySelector<HTMLElement>("[aria-haspopup]")?.focus({ preventScroll: true });
}

/**
 * A popover of the task details, inside the line it belongs to (its parent element): under it, or above or over it where
 * the window leaves no room under it. Escape, a press or a focus outside the line, and a dialog close it. The focus it
 * holds then goes to the button that opened it.
 */
export function DetailsPopover(props: PopoverLook & {
	/** The id of the text that names it. */
	titleId: string;
	onClose: () => void;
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
			if (pop.contains(pop.ownerDocument.activeElement)) focusOpener(line);
		};
	}, []);
	usePopoverFit(ref, onClose, GAP, true);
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
		const endPress = onPressOutside(line, () => {
			// After the press: the browser first moves the focus, and what waits in the editor is saved.
			doc.defaultView?.setTimeout(() => {
				const isLost = doc.activeElement === doc.body;
				onClose();
				if (isLost) focusOpener(line);
			}, 0);
		});
		const onFocus = (e: Event) => {
			if (!line.contains(e.target as Node)) onClose();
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
	return (
		<div ref={ref} class={`cp-pop cp-details-pop ${props.cls ?? ""}`} role="dialog" aria-labelledby={props.titleId} tabIndex={-1} onKeyDown={onKeyDown}>
			<div class="cp-pop-body">{props.children}</div>
		</div>
	);
}
