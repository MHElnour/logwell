import type { ComponentChildren } from "preact";
import { useRef } from "preact/hooks";
import { IconButton } from "./common";
import { DetailsPopover, type PopoverLook } from "./DetailsPopover";
import type { UiHost } from "./host";
import { useUniqueId } from "./hooks";
import { ICON } from "./icons";

export type PropertyId = "scheduled" | "repeat" | "deadline" | "duration" | "list" | "matrix";

/** One opening of a row's popover. */
export interface OpenProperty {
	id: PropertyId;
	/** Different for each opening: opening the same row again gives its editor a fresh start. */
	n: number;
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
	/** What is entered in the editor and not saved yet: Escape and the clear button drop it. */
	entry?: { current: unknown };
	pop?: PopoverLook;
	/** The editor; `titleId` is the id to name it with. */
	children: (titleId: string) => ComponentChildren;
}) {
	const { host, open, onClear, offReason } = props;
	const id = useUniqueId("cp-prop");
	const hitRef = useRef<HTMLButtonElement>(null);
	const isOpen = open !== null;
	const dropEntry = () => {
		if (props.entry !== undefined) props.entry.current = null;
	};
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
					icon={ICON.close}
					label={`Clear ${props.label.toLowerCase()}`}
					cls="cp-prop-clear"
					onClick={() => {
						dropEntry();
						onClear();
						// The button goes away with the value.
						hitRef.current?.focus();
					}}
				/>
			)}
			{open !== null && (
				<DetailsPopover key={open.n} {...props.pop} titleId={`${id}-title`} onClose={() => props.onClose(open.n)} onEscape={dropEntry}>
					{props.children(`${id}-title`)}
				</DetailsPopover>
			)}
		</div>
	);
}
