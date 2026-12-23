import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { IconButton } from "./common";
import type { UiHost } from "./host";
import { useStableCallback, useUniqueId } from "./hooks";
import { focusables, popoverKeyDown } from "./popoverKeys";
import { usePopoverFit } from "./quickadd/popoverFit";

export type PropertyId = "scheduled" | "repeat" | "deadline" | "duration" | "list" | "matrix";

/** One opening of a row's popover. */
export interface OpenProperty {
	id: PropertyId;
	/** Different for each opening: opening the same row again gives its editor a fresh start. */
	n: number;
	/** The input that gets the focus; without it, the first control does. */
	input?: number;
}

/**
 * A property of a task in the details: icon, label and value as text, and a clear button when `onClear` is given. A click
 * opens `children` in a popover as wide as the row; Escape, a press outside or a second click closes it.
 */
export function PropertyRow(props: {
	host: UiHost;
	id: PropertyId;
	icon: ComponentChildren;
	label: string;
	value: string;
	/** Nothing is set: the value is faint. */
	isNone?: boolean;
	isLate?: boolean;
	/** Why the row cannot be opened. */
	offReason?: string;
	/** This row's opening, or null while it is closed. */
	open: OpenProperty | null;
	onOpen: () => void;
	/** Closes the opening `n`; one that came after it stays. */
	onClose: (n: number) => void;
	onClear?: () => void;
	/** The stored value the editor starts from: another one starts it again, focus included. */
	editorKey?: string;
	/** The editor; `titleId` is the id to name it with. */
	children: (titleId: string) => ComponentChildren;
}) {
	const { host, open, onClear, offReason } = props;
	const id = useUniqueId("cp-prop");
	const hitRef = useRef<HTMLButtonElement>(null);
	const isOpen = open !== null;
	const state = `${isOpen ? " is-open" : ""}${onClear === undefined ? "" : " has-clear"}${offReason === undefined ? "" : " is-off"}`;
	return (
		<div class={`cp-prop${state}`} data-prop={props.id}>
			<button
				ref={hitRef}
				type="button"
				class="cp-prop-hit"
				aria-labelledby={`${id}-label ${id}-value`}
				aria-haspopup="dialog"
				aria-expanded={isOpen}
				disabled={offReason !== undefined}
				title={offReason}
				onClick={() => (open === null ? props.onOpen() : props.onClose(open.n))}
			>
				{props.icon}
				<span class="cp-prop-label" id={`${id}-label`}>
					{props.label}
				</span>
				<span class={`cp-prop-value${props.isNone === true ? " is-none" : ""}${props.isLate === true ? " is-late" : ""}`} id={`${id}-value`} title={offReason === undefined ? props.value : undefined}>
					{props.value}
				</span>
			</button>
			{onClear !== undefined && (
				<IconButton
					host={host}
					icon="x"
					label={`Clear ${props.label.toLowerCase()}`}
					cls="cp-prop-clear"
					onClick={() => {
						// The button goes away with the value.
						hitRef.current?.focus();
						onClear();
					}}
				/>
			)}
			{open !== null && (
				<RowPopover key={`${open.n}|${props.editorKey ?? ""}`} cls={`cp-${props.id}-pop`} titleId={`${id}-title`} input={open.input} onClose={() => props.onClose(open.n)}>
					{props.children(`${id}-title`)}
				</RowPopover>
			)}
		</div>
	);
}

function RowPopover(props: { cls: string; titleId: string; input: number | undefined; onClose: () => void; children: ComponentChildren }) {
	const ref = useRef<HTMLDivElement>(null);
	const onClose = useStableCallback(props.onClose);
	// Declared first: focus leaves the popover while it is still shown, so an entry that waits is saved as on any other leaving.
	useLayoutEffect(() => {
		const pop = ref.current;
		const hit = pop?.parentElement?.querySelector<HTMLElement>(".cp-prop-hit");
		return () => {
			const active = pop?.ownerDocument.activeElement as HTMLElement | null | undefined;
			if (active == null || pop?.contains(active) !== true) return;
			active.blur();
			hit?.focus({ preventScroll: true });
		};
	}, []);
	usePopoverFit(ref, onClose);
	useLayoutEffect(() => {
		const pop = ref.current;
		if (pop === null) return;
		const input = props.input === undefined ? undefined : pop.querySelectorAll("input")[props.input];
		(input ?? focusables(pop)[0] ?? pop).focus({ preventScroll: true });
	}, []);
	useEffect(() => {
		const pop = ref.current;
		const row = pop?.parentElement;
		if (pop == null || row == null) return;
		const doc = pop.ownerDocument;
		const onPress = (e: Event) => {
			if (row.contains(e.target as Node)) return;
			// After the press: the browser first moves the focus, and what waits in the editor is saved.
			doc.defaultView?.setTimeout(() => {
				const isLost = doc.activeElement === doc.body;
				onClose();
				if (isLost) row.querySelector<HTMLElement>(".cp-prop-hit")?.focus({ preventScroll: true });
			}, 0);
		};
		doc.addEventListener("mousedown", onPress, true);
		return () => doc.removeEventListener("mousedown", onPress, true);
	}, []);
	return (
		<div ref={ref} class={`cp-pop cp-prop-pop ${props.cls}`} role="dialog" aria-labelledby={props.titleId} tabIndex={-1} onKeyDown={(e) => popoverKeyDown(e, ref.current, onClose)}>
			<div class="cp-pop-body">{props.children}</div>
		</div>
	);
}
