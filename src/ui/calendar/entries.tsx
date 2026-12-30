import type { ComponentChildren } from "preact";
import type { AllDayEntry, CalendarContext, TimedSegment } from "../../domain/calendar";
import { noteOf } from "../../domain/queries";
import { doesRepeat } from "../../domain/tasks";
import { dateSpecDisplayLocal, wallClockOf } from "../../domain/time";
import type { ID, LocalDate, TagColor, Task } from "../../domain/types";
import { Icon, hueClass } from "../common";
import { movedText } from "../format";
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
type EntryContext = Pick<CalendarContext, "zone" | "today" | "weekStart" | "note" | "records" | "movesOf">;

/** Whether `e` is what a drag moves: the task, and of a repeating one that date only. */
export const isDragged = (dragging: CalDnd["dragging"], e: CalendarEntry): boolean => dragging !== null && dragging.id === e.task.id && dragging.day === e.day;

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
	/** An occurrence of a task that repeats, or did. */
	repeat: boolean;
	/** It can be dragged to another day: a plain task's own entry, or a date of a repeating task that is still to come. */
	movable: boolean;
	/** "Moved from Thu, Dec 31": an occurrence that was moved alone (drawn with the moved icon). */
	moved: string | null;
	/** The day the entry opens the details on; null for a plain task and for the current occurrence, which the details follow. */
	day: LocalDate | null;
	/** An occurrence whose day has a note (drawn with the note icon). */
	hasNote: boolean;
}

/** Which occurrence of a task that repeats, or did, an entry is; null for a plain task's own entry. */
type Occurrence = AllDayEntry["occurrence"];

const done = (task: Task, occurrence: Occurrence) => (occurrence === null ? task.status === "completed" : occurrence === "done");

/** A date of a repeating task: an occurrence of a series, or the task or a coming date of one that keeps its own repeat. */
const isRepeatDate = (task: Task, occurrence: Occurrence) => occurrence !== null || task.repeat !== null;

function stateClasses(task: Task, occurrence: Occurrence, past: boolean, missed: boolean): string[] {
	const out: string[] = [];
	// Current solid, future faded with a dashed edge, done struck through like a completed task.
	// A missed occurrence (a date left open that a later one took over from) is faded and dashed like a future one, with the overdue tint.
	if (occurrence === "future" || occurrence === "missed") out.push("is-future");
	if (occurrence === "missed") out.push("is-past");
	if (occurrence === "skipped") out.push("is-skipped");
	if (occurrence === "noted") out.push("is-noted");
	if (isRepeatDate(task, occurrence)) out.push("is-repeat");
	if (done(task, occurrence)) out.push("is-completed");
	else if (occurrence !== "future" && occurrence !== "skipped" && occurrence !== "missed") {
		if (past) out.push("is-past");
		if (missed) out.push("is-missed");
	}
	return out;
}

/** The words an occurrence adds to an entry's accessible name. */
function occurrenceWords(task: Task, occurrence: Occurrence): string[] {
	if (!isRepeatDate(task, occurrence)) return [];
	return [...(doesRepeat(task) ? ["repeats"] : []), ...(occurrence === "future" ? ["future occurrence"] : occurrence === "missed" ? ["missed occurrence"] : occurrence === "skipped" ? ["skipped"] : occurrence === "noted" ? ["not due"] : [])];
}

/** What an occurrence adds to the view of its entry; `parts` is the accessible name so far. */
function occurrenceView(e: CalendarEntry, ctx: EntryContext, parts: string[], classes: string[]): Pick<EntryView, "name" | "classes" | "repeat" | "movable" | "moved" | "day" | "hasNote"> {
	const { task, occurrence, day } = e;
	const hasNote = day !== null && noteOf(task, ctx, day) !== null;
	// A coming date of a task that keeps its own repeat is a preview: only the task itself has a date to move.
	const movable = occurrence === null ? !(isAllDay(e) && e.kind === "deadline") : task.repeat === null && (occurrence === "current" || occurrence === "future");
	const moved = day === null ? null : movedText(task, day, ctx, ctx.records.get(task.id) ?? []);
	return {
		name: [...parts, ...occurrenceWords(task, occurrence), ...(moved === null ? [] : [moved.replace("Moved", "moved")]), ...(done(task, occurrence) ? ["completed"] : []), ...(hasNote ? ["has a note"] : [])].join(", "),
		classes: [...classes, ...(hasNote ? ["has-note"] : []), ...(occurrence !== null && !movable ? ["is-fixed"] : [])],
		repeat: isRepeatDate(task, occurrence),
		movable,
		moved,
		day: occurrence === "current" ? null : day,
		hasNote,
	};
}

/** The words a deadline adds to an entry's accessible name, with its time when it has one. */
function deadlineWords(task: Task, missed: boolean, zone: string): string[] {
	const local = task.deadline === null ? null : dateSpecDisplayLocal(task.deadline, zone);
	return [local === null ? "deadline" : `deadline ${wallClockOf(local)}`, ...(missed ? ["missed deadline"] : [])];
}

/**
 * The occurrence an entry stands for, in its key. One day can hold several entries of a task: a date moved there beside
 * the day's own, or the task itself on a day it keeps from an earlier repeat.
 */
const dayKey = (e: CalendarEntry): string => (e.day === null ? "" : `-${e.day}`);

export function describeAllDay(e: AllDayEntry, ctx: EntryContext): EntryView {
	const { task } = e;
	const occurrence = e.occurrence;
	const parts = [task.title, fmtDay(e.date)];
	const deadline = e.kind === "deadline" ? e : e.deadline;
	let past = false;
	if (e.kind === "date") {
		past = e.past;
		parts.push("all day");
		if (past && !done(task, occurrence) && occurrence !== "future" && occurrence !== "missed") parts.push("overdue");
	}
	if (deadline !== null) parts.push(...deadlineWords(task, deadline.missed, ctx.zone));
	return {
		key: `${e.kind}-${task.id}-${e.date}${dayKey(e)}`,
		task,
		time: null,
		range: null,
		noDuration: false,
		deadline: deadline !== null,
		...occurrenceView(e, ctx, parts, [e.kind === "date" ? "is-allday" : "is-deadline", ...stateClasses(task, occurrence, past, deadline?.missed === true)]),
	};
}

/** The key of a timed entry among the entries of its day. */
export const timedKey = (seg: TimedSegment): string => `timed-${seg.task.id}-${seg.date}-${seg.startMin}${dayKey(seg)}`;

export function describeTimed(seg: TimedSegment, ctx: EntryContext): EntryView {
	const { task } = seg;
	const occurrence = seg.occurrence;
	const start = fmtMin(seg.startMin);
	// endLocal is the real end of the whole block in the display zone (elapsed time, so a DST day is
	// right); wall-clock arithmetic on startMin would be an hour off across a transition.
	const range = seg.noDuration ? null : `${start}–${seg.endLocal}`;
	const parts = [task.title, fmtDay(seg.date), range ?? start];
	if (seg.noDuration) parts.push("no duration");
	if (seg.continued) parts.push("continued");
	if (seg.past && !done(task, occurrence) && occurrence !== "future" && occurrence !== "missed") parts.push("overdue");
	if (seg.deadline !== null) parts.push(...deadlineWords(task, seg.deadline.missed, ctx.zone));
	return {
		key: timedKey(seg),
		task,
		time: start,
		range,
		noDuration: seg.noDuration,
		deadline: seg.deadline !== null,
		...occurrenceView(seg, ctx, parts, ["is-block", ...(seg.noDuration ? ["is-noduration"] : []), ...stateClasses(task, occurrence, seg.past, seg.deadline?.missed === true)]),
	};
}

export function describeEntry(e: CalendarEntry, ctx: EntryContext): EntryView {
	return isAllDay(e) ? describeAllDay(e, ctx) : describeTimed(e, ctx);
}

/** Opens the details of an entry, on its day when it is a date of a repeating task that they do not follow. */
export const openEntry = (view: EntryView, onSelect: (id: ID, day?: LocalDate) => void): void => onSelect(view.task.id, view.day ?? undefined);

type Vars = Record<`--${string}`, string>;

export function EntryButton(props: {
	view: EntryView;
	listColor: TagColor | null | undefined;
	selected: boolean;
	extraClass?: string;
	style?: Vars;
	onSelect: (id: ID, day?: LocalDate) => void;
	/** Mouse and pen press on the entry: starts a move. Only a `movable` entry passes it. */
	onDragStart?: (e: PointerEvent, el: HTMLElement) => void;
	/** The bottom-edge resize handle; decorative, not focusable. */
	onResizeStart?: (e: PointerEvent, el: HTMLElement) => void;
	/** This entry is being dragged (`isDragged`): the original is dimmed. */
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

/**
 * The entry the details pane is about: of a series the day selected, or the current occurrence when none is (marking
 * every date of the task would mark a whole column of the week).
 */
export function isSelectedEntry(view: EntryView, selectedId: ID | null, selectedDay: LocalDate | null): boolean {
	return view.task.id === selectedId && view.day === selectedDay;
}

/**
 * The icon before the title: the alarm clock of a deadline, or of an occurrence the repeat icon (a repeating task has no
 * deadline), the moved one in its place when that date was moved. A day kept by a task that no longer repeats has none.
 */
export function EntryMark({ host, view }: { host: UiHost; view: EntryView }) {
	if (view.deadline) return <Icon host={host} icon={ICON.deadline} cls="cp-cal-deadline" />;
	return view.repeat && doesRepeat(view.task) ? <Icon host={host} icon={view.moved === null ? ICON.repeat : ICON.moved} cls="cp-cal-repeat" /> : null;
}

/** The title, and after it the note icon of an occurrence whose day has a note. */
export function EntryTitle({ host, view }: { host: UiHost; view: EntryView }) {
	return (
		<>
			<span class="cp-cal-entry-text">{view.task.title}</span>
			{view.hasNote && <Icon host={host} icon={ICON.note} cls="cp-cal-note" />}
		</>
	);
}
