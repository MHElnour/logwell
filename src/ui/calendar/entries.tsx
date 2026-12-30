import type { ComponentChildren } from "preact";
import type { AllDayEntry, CalendarContext, TimedSegment } from "../../domain/calendar";
import { isRepeatingTask } from "../../domain/repeatMoves";
import { dateSpecDisplayLocal, wallClockOf } from "../../domain/time";
import type { ID, LocalDate, TagColor, Task } from "../../domain/types";
import { Icon, hueClass } from "../common";
import type { UiHost } from "../host";
import { ICON } from "../icons";
import type { CalDnd, DropArea } from "./dnd";
import { fmtDay, fmtMin } from "./format";

// One calendar entry: a real <button>. Its accessible name is visually hidden text, so the
// button needs no aria-label (and Obsidian shows no tooltip); the visible text is aria-hidden.

type CalendarEntry = AllDayEntry | TimedSegment;
/** The drop class of a day column ("grid"), an all-day cell ("allday") or a month cell ("month") while dragging. */
export function dropClass(ghost: CalDnd["ghost"], date: LocalDate, area: DropArea): string {
	if (ghost === null) return "";
	if (ghost.kind === "slot") return area === "grid" && ghost.colDate === date ? " is-drop-target" : "";
	return ghost.area !== area || ghost.date !== date ? "" : ghost.kind === "cell" ? " is-drop-target" : " is-drop-refused";
}

/** What an entry's text and marks read of the calendar's context. */
type EntryContext = Pick<CalendarContext, "zone">;

/**
 * Whether `e` is the own entry of the task `id`, never a preview of a coming date: what the details pane is about and
 * what a drag moves (marking the previews too would mark a whole column of the week).
 */
export const isOwnEntryOf = (id: ID | null, e: CalendarEntry): boolean => e.task.id === id && e.coming === null;

/** Entries are told apart by `kind`; a timed segment has none. */
export function isAllDay(e: CalendarEntry): e is AllDayEntry {
	return "kind" in e;
}

interface EntryView {
	key: string;
	task: Task;
	/** "title, Thu Oct 8, 19:00–19:45, overdue" */
	name: string;
	/** Start time for timed entries ("19:00"). */
	time: string | null;
	/** "19:00–19:45", the visible second line of a block. */
	range: string | null;
	classes: string[];
	noDuration: boolean;
	/** Drawn with the alarm clock: a deadline entry, or the entry of a scheduled day that is also the deadline. */
	deadline: boolean;
	/** The entry of a repeating task: its own, or a preview of a coming date. */
	repeat: boolean;
	/** It can be dragged to another day: a task's own entry. A preview of a coming date and a deadline cannot. */
	movable: boolean;
}

function stateClasses(e: CalendarEntry, past: boolean, missed: boolean): string[] {
	const out: string[] = [];
	// A preview of a coming date is faded with a dashed edge; a completed task is struck through.
	if (e.coming !== null) out.push("is-future");
	if (isRepeatingTask(e.task)) out.push("is-repeat");
	if (e.task.status === "completed") out.push("is-completed");
	else if (e.coming === null) {
		if (past) out.push("is-past");
		if (missed) out.push("is-missed");
	}
	return out;
}

/** The words a repeat adds to an entry's accessible name. */
function repeatWords(e: CalendarEntry): string[] {
	if (!isRepeatingTask(e.task)) return [];
	return ["repeats", ...(e.coming === null ? [] : ["future occurrence"])];
}

/** What an entry's view has whatever its shape; `parts` is the accessible name so far. */
function commonView(e: CalendarEntry, parts: string[], classes: string[]): Pick<EntryView, "name" | "classes" | "repeat" | "movable"> {
	return {
		name: [...parts, ...repeatWords(e), ...(e.task.status === "completed" ? ["completed"] : [])].join(", "),
		classes: [...classes, ...(e.coming === null ? [] : ["is-fixed"])],
		repeat: isRepeatingTask(e.task),
		movable: e.coming === null && !(isAllDay(e) && e.kind === "deadline"),
	};
}

/** The words a deadline adds to an entry's accessible name, with its time when it has one. */
function deadlineWords(task: Task, missed: boolean, zone: string): string[] {
	const local = task.deadline === null ? null : dateSpecDisplayLocal(task.deadline, zone);
	return [local === null ? "deadline" : `deadline ${wallClockOf(local)}`, ...(missed ? ["missed deadline"] : [])];
}

/** A coming date in an entry's key: one day can hold the task's own entry and a preview. */
const comingKey = (e: CalendarEntry): string => (e.coming === null ? "" : `-${e.coming}`);

export function describeAllDay(e: AllDayEntry, ctx: EntryContext): EntryView {
	const { task } = e;
	const parts = [task.title, fmtDay(e.date)];
	const deadline = e.kind === "deadline" ? e : e.deadline;
	let past = false;
	if (e.kind === "date") {
		past = e.past;
		parts.push("all day");
		if (past && e.coming === null) parts.push("overdue");
	}
	if (deadline !== null) parts.push(...deadlineWords(task, deadline.missed, ctx.zone));
	return {
		key: `${e.kind}-${task.id}-${e.date}${comingKey(e)}`,
		task,
		time: null,
		range: null,
		noDuration: false,
		deadline: deadline !== null,
		...commonView(e, parts, [e.kind === "date" ? "is-allday" : "is-deadline", ...stateClasses(e, past, deadline?.missed === true)]),
	};
}

/** The key of a timed entry among the entries of its day. */
export const timedKey = (seg: TimedSegment): string => `timed-${seg.task.id}-${seg.date}-${seg.startMin}${comingKey(seg)}`;

export function describeTimed(seg: TimedSegment, ctx: EntryContext): EntryView {
	const { task } = seg;
	const start = fmtMin(seg.startMin);
	// endLocal is the real end of the whole block in the display zone (elapsed time, so a DST day is
	// right); wall-clock arithmetic on startMin would be an hour off across a transition.
	const range = seg.noDuration ? null : `${start}–${seg.endLocal}`;
	const parts = [task.title, fmtDay(seg.date), range ?? start];
	if (seg.noDuration) parts.push("no duration");
	if (seg.continued) parts.push("continued");
	if (seg.past && seg.coming === null) parts.push("overdue");
	if (seg.deadline !== null) parts.push(...deadlineWords(task, seg.deadline.missed, ctx.zone));
	return {
		key: timedKey(seg),
		task,
		time: start,
		range,
		noDuration: seg.noDuration,
		deadline: seg.deadline !== null,
		...commonView(seg, parts, ["is-block", ...(seg.noDuration ? ["is-noduration"] : []), ...stateClasses(seg, seg.past, seg.deadline?.missed === true)]),
	};
}

export function describeEntry(e: CalendarEntry, ctx: EntryContext): EntryView {
	return isAllDay(e) ? describeAllDay(e, ctx) : describeTimed(e, ctx);
}

/** Opens the details of an entry's task. */
export const openEntry = (view: EntryView, onSelect: (id: ID) => void): void => onSelect(view.task.id);

type Vars = Record<`--${string}`, string>;

export function EntryButton(props: {
	view: EntryView;
	listColor: TagColor | null | undefined;
	selected: boolean;
	extraClass?: string;
	style?: Vars;
	onSelect: (id: ID) => void;
	/** Mouse and pen press on the entry: starts a move. Only a `movable` entry passes it. */
	onDragStart?: (e: PointerEvent, el: HTMLElement) => void;
	/** The bottom-edge resize handle; decorative, not focusable. */
	onResizeStart?: (e: PointerEvent, el: HTMLElement) => void;
	/** This entry is being dragged: the original is dimmed. */
	dragging?: boolean;
	children: ComponentChildren;
}) {
	const { view } = props;
	const open = () => openEntry(view, props.onSelect);
	return (
		<button
			type="button"
			class={`cp-cal-entry ${hueClass(props.listColor)} ${view.classes.join(" ")}${props.selected ? " is-selected" : ""}${props.dragging === true ? " is-dragging" : ""}${props.extraClass === undefined ? "" : ` ${props.extraClass}`}`}
			data-task-id={view.task.id}
			style={props.style}
			onClick={open}
			onPointerDown={
				props.onDragStart === undefined
					? undefined
					: (e) => props.onDragStart?.(e, e.currentTarget)
			}
			onKeyDown={(e) => {
				// Enter and Space open the details even where the browser would not click (and
				// before Obsidian's own handlers can swallow the key).
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					open();
				}
			}}
		>
			<span class="cp-sr-only">{view.name}</span>
			<span class="cp-cal-entry-body" aria-hidden="true">
				{props.children}
			</span>
			{props.onResizeStart !== undefined && (
				<span
					class="cp-cal-resize"
					aria-hidden="true"
					onPointerDown={(e) => {
						// The handle resizes; the block must not also start a move.
						e.stopPropagation();
						props.onResizeStart?.(e, e.currentTarget);
					}}
				/>
			)}
		</button>
	);
}

/** The icon before the title: the alarm clock of a deadline, or the repeat icon (a repeating task has no deadline). */
export function EntryMark({ host, view }: { host: UiHost; view: EntryView }) {
	if (view.deadline) return <Icon host={host} icon={ICON.deadline} cls="cp-cal-deadline" />;
	return view.repeat ? <Icon host={host} icon={ICON.repeat} cls="cp-cal-repeat" /> : null;
}

export function EntryTitle({ view }: { view: EntryView }) {
	return <span class="cp-cal-entry-text">{view.task.title}</span>;
}
