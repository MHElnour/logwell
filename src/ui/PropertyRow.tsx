import type { ComponentChildren } from "preact";
import { useRef } from "preact/hooks";
import { IconButton } from "./common";
import { DetailsPopover } from "./DetailsPopover";
import type { UiHost } from "./host";
import { useUniqueId } from "./hooks";
import { ICON } from "./icons";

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
 * opens `children` in a popover under the row; a second click closes it, as what closes any DetailsPopover does.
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
	popCls?: string;
	/** The editor; `titleId` is the id to name it with. */
	children: (titleId: string) => ComponentChildren;
}) {
	const { host, open, onClear, offReason } = props;
	const id = useUniqueId("cp-prop");
	const hitRef = useRef<HTMLButtonElement>(null);
	const isOpen = open !== null;
	/** The row was open when the mouse was pressed on it. */
	const wasOpen = useRef(false);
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
				onMouseDown={() => (wasOpen.current = isOpen)}
				onClick={(e) => {
					if (open !== null) props.onClose(open.n);
					// The press moves the focus, and saving what was typed can close the row before the click. A click of the
					// keyboard (`detail` 0) has no press.
					else if (e.detail === 0 || !wasOpen.current) props.onOpen();
				}}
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
					icon={ICON.close}
					label={`Clear ${props.label.toLowerCase()}`}
					cls="cp-prop-clear"
					onClick={() => {
						onClear();
						// The button goes away with the value.
						hitRef.current?.focus();
					}}
				/>
			)}
			{open !== null && (
				<DetailsPopover key={open.n} cls={props.popCls} titleId={`${id}-title`} input={open.input} onClose={() => props.onClose(open.n)}>
					{props.children(`${id}-title`)}
				</DetailsPopover>
			)}
		</div>
	);
}
