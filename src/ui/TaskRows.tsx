import type { ComponentChildren } from "preact";
import type { ListEntry } from "../domain/queries";
import type { ID } from "../domain/types";
import { entryKey } from "./format";
import { type Joined, VirtualRows } from "./VirtualRows";

/** A typical row's height, before any row was measured; real heights are measured (a row is one or two lines). */
const ROW_ESTIMATE_PX = 52;

/** A row's place in its listbox: the listbox's row count and the row's 1-based position. */
export interface RowSet {
	setSize: number;
	posInSet: number;
}

/**
 * One group's listbox of task rows; nothing for an empty group. It holds option rows only: headings and their buttons
 * sit outside it (a listbox owns only options). Windowed, it draws the rows near the viewport of `scroller`, and each
 * row tells assistive technology the listbox's size and its position, since not every row is in the DOM.
 */
export function TaskRows(props: {
	entries: ListEntry[];
	/** The IDs of the elements that name the listbox. */
	labelledBy: string;
	windowed: boolean;
	/** The scrolling ancestor the windowed rows follow (`closest()` selector). */
	scroller: string;
	/** An ancestor of `scroller` that scrolls instead of it in some layouts; see `VirtualRows`. */
	outerScroller?: string;
	/** The task being dragged: its row stays drawn while the list scrolls. */
	draggingId: ID | null;
	/** Where the group before or after has its rows right next to these, with only a plain heading between; see `VirtualRows`. */
	joined?: Joined;
	/** Draws one row (`taskRowFor`); `set` is given only while windowed. */
	renderRow: (entry: ListEntry, set?: RowSet) => ComponentChildren;
}) {
	const { entries, windowed, renderRow } = props;
	if (entries.length === 0) return null;
	return (
		<VirtualRows
			enabled={windowed}
			items={entries}
			keyOf={entryKey}
			renderItem={(entry: ListEntry, i: number) => renderRow(entry, windowed ? { setSize: entries.length, posInSet: i + 1 } : undefined)}
			box={{ class: "cp-task-rows", role: "listbox", "aria-labelledby": props.labelledBy }}
			scroller={props.scroller}
			outerScroller={props.outerScroller}
			estimate={ROW_ESTIMATE_PX}
			pinned={[props.draggingId]}
			joined={props.joined}
		/>
	);
}
