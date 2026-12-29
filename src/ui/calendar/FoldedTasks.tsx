import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { CalendarContext, FoldedWindow, TimedSegment } from "../../domain/calendar";
import { plural } from "../../domain/text";
import type { ID, LocalDate, TagColor, Task } from "../../domain/types";
import { hueClass } from "../common";
import { useUniqueId } from "../hooks";
import type { UiHost } from "../host";
import { LinePopover } from "../LinePopover";
import { focusWhenDrawn, focusables, isFocusLost } from "../popoverKeys";
import { VIRTUAL_THRESHOLD } from "../virtual";
import { onOptionsKeyDown } from "../virtualKeys";
import { VirtualRows } from "../VirtualRows";
import { EntryMark, EntryTitle, describeTimed, isSelectedEntry, openEntry, timedKey } from "./entries";
import { fmtDay, fmtMin } from "./format";

/** The height of a row before one was measured, in px. */
const ROW_ESTIMATE_PX = 34;

interface FoldedProps {
	host: UiHost;
	fold: FoldedWindow;
	ctx: CalendarContext;
	colorOf: (task: Task) => TagColor | null | undefined;
	selectedId: ID | null;
	selectedDay: LocalDate | null;
	onSelect: (id: ID, day?: LocalDate) => void;
}

/** Whether the details pane is about this entry. The task is compared first: an entry is described only for that one. */
const isSelected = (seg: TimedSegment, { ctx, selectedId, selectedDay }: FoldedProps) => seg.task.id === selectedId && isSelectedEntry(describeTimed(seg, ctx), selectedId, selectedDay);

/**
 * The "+k" of a crowded hour: a button that opens the list of every task of that hour. It stands for several tasks at
 * once, so neither it nor a row of the list has a pointer handler: nothing here can be dragged or resized.
 */
export function FoldedTasks(props: FoldedProps) {
	const { date, startMin, folded } = props.fold;
	const [isOpen, setOpen] = useState(false);
	return (
		<div class="cp-cal-folded" style={{ "--cp-start": String(startMin) }}>
			<button
				type="button"
				class={`cp-cal-folded-button${folded.some((seg) => isSelected(seg, props)) ? " is-selected" : ""}`}
				aria-haspopup="dialog"
				aria-expanded={isOpen}
				onClick={() => setOpen(!isOpen)}
			>
				<span class="cp-sr-only">{`${plural(folded.length, "more task")}, ${fmtDay(date)}, from ${fmtMin(startMin)}`}</span>
				<span aria-hidden="true">+{folded.length}</span>
			</button>
			{isOpen && <FoldedList {...props} onClose={() => setOpen(false)} />}
		</div>
	);
}

/** The popover of a "+k": every task of its hour, the ones the grid draws too. */
function FoldedList(props: FoldedProps & { onClose: () => void }) {
	const { host, ctx, onClose } = props;
	const { date, startMin, segments } = props.fold;
	const titleId = `${useUniqueId("cp-cal-folded")}-title`;
	const listRef = useRef<HTMLDivElement>(null);
	const isWindowed = segments.length > VIRTUAL_THRESHOLD;
	/** The row the list opens on and Tab reaches: the selected one, else the first. */
	const stop = Math.max(0, segments.findIndex((seg) => isSelected(seg, props)));
	useLayoutEffect(() => {
		// The row with the focus left the list: the keys go on from the one that Tab reaches.
		const pop = listRef.current?.closest<HTMLElement>(".cp-pop");
		if (pop != null && isFocusLost(pop.ownerDocument)) focusWhenDrawn(focusables(pop)[0]);
	}, [segments]);

	const row = (seg: TimedSegment, i: number) => {
		const view = describeTimed(seg, ctx);
		const isOn = isSelected(seg, props);
		return (
			<button
				key={view.key}
				type="button"
				role="option"
				class={`cp-opt cp-cal-folded-row ${view.classes.join(" ")}${isOn ? " is-on" : ""}`}
				aria-selected={isOn}
				aria-setsize={isWindowed ? segments.length : undefined}
				aria-posinset={isWindowed ? i + 1 : undefined}
				tabIndex={i === stop ? 0 : -1}
				onClick={() => {
					onClose();
					// After the list is gone and "+k" has the focus again.
					queueMicrotask(() => openEntry(view, props.onSelect));
				}}
			>
				<span class="cp-sr-only">{view.name}</span>
				<span class="cp-cal-folded-body" aria-hidden="true">
					<span class={`cp-list-dot ${hueClass(props.colorOf(seg.task))}`} />
					<EntryMark host={host} view={view} />
					<EntryTitle host={host} view={view} />
					<small class="cp-opt-hint">{view.range ?? view.time}</small>
				</span>
			</button>
		);
	};

	return (
		<LinePopover
			cls="cp-cal-folded-pop"
			titleId={titleId}
			onClose={onClose}
			shrinks
			head={
				<div class="cp-cal-folded-title" id={titleId}>
					{`${fmtDay(date)}, from ${fmtMin(startMin)} · ${plural(segments.length, "task")}`}
				</div>
			}
		>
			<div ref={listRef} onKeyDown={(e) => onOptionsKeyDown(e, e.currentTarget.firstElementChild as HTMLElement)}>
				<VirtualRows
					enabled={isWindowed}
					items={segments}
					keyOf={timedKey}
					renderItem={row}
					box={{ class: "cp-opts", role: "listbox", "aria-labelledby": titleId }}
					scroller=".cp-pop-body"
					estimate={ROW_ESTIMATE_PX}
					pinned={[timedKey(segments[stop]!)]}
				/>
			</div>
		</LinePopover>
	);
}
