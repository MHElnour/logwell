import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { useStableCallback } from "./hooks";
import { usePopoverFit } from "./popoverFit";
import { focusables, popoverKeyDown } from "./popoverKeys";

/** The space between a line of the details and its popover. */
const GAP = 4;

/**
 * A popover of the task details, inside the line it belongs to (its parent element), under it. Escape, a press or a focus
 * outside the line, and a dialog close it. The focus it holds then goes to the button that opened it: the first one of
 * the line with `aria-haspopup`.
 */
export function DetailsPopover(props: {
	cls?: string;
	/** The id of the text that names it. */
	titleId: string;
	/** The input that gets the focus; without it, the first control does. */
	input?: number;
	onClose: () => void;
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
			if (pop.contains(pop.ownerDocument.activeElement)) line.querySelector<HTMLElement>("[aria-haspopup]")?.focus({ preventScroll: true });
		};
	}, []);
	usePopoverFit(ref, onClose, GAP);
	useLayoutEffect(() => {
		const pop = ref.current;
		if (pop === null) return;
		const input = props.input === undefined ? undefined : pop.querySelectorAll("input")[props.input];
		(input ?? focusables(pop)[0] ?? pop).focus({ preventScroll: true });
	}, []);
	useEffect(() => {
		const pop = ref.current;
		const line = pop?.parentElement;
		if (pop == null || line == null) return;
		const doc = pop.ownerDocument;
		const isOutside = (e: Event) => !line.contains(e.target as Node);
		const onPress = (e: Event) => {
			if (!isOutside(e)) return;
			// After the press: the browser first moves the focus, and what waits in the editor is saved.
			doc.defaultView?.setTimeout(() => {
				const isLost = doc.activeElement === doc.body;
				onClose();
				if (isLost) line.querySelector<HTMLElement>("[aria-haspopup]")?.focus({ preventScroll: true });
			}, 0);
		};
		const onFocus = (e: Event) => {
			if (isOutside(e)) onClose();
		};
		// The popover is in the top layer: it would cover a dialog, which need not take the focus.
		const dialogs = new MutationObserver((changes) => {
			if (changes.some((c) => [...c.addedNodes].some((n) => (n as Element).classList?.contains("modal-container")))) onClose();
		});
		dialogs.observe(doc.body, { childList: true });
		doc.addEventListener("mousedown", onPress, true);
		doc.addEventListener("focusin", onFocus);
		return () => {
			dialogs.disconnect();
			doc.removeEventListener("mousedown", onPress, true);
			doc.removeEventListener("focusin", onFocus);
		};
	}, []);
	return (
		<div ref={ref} class={`cp-pop cp-details-pop ${props.cls ?? ""}`} role="dialog" aria-labelledby={props.titleId} tabIndex={-1} onKeyDown={(e) => popoverKeyDown(e, ref.current, onClose)}>
			<div class="cp-pop-body">{props.children}</div>
		</div>
	);
}
