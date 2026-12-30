import {
	type DoneOccurrence,
	type ListEntry,
	type QueryContext,
	type ViewScope,
	completedRows,
	hasPastDate,
	inUpcomingRange,
	inViewScope,
	scheduleOf,
} from "./queries";
import { missedBeforeCurrent, type OccurrenceContext, recordSpec, resolvedOn } from "./recurrence";
import { compareTasksBySortKey, isActiveSeries, isOpen } from "./tasks";
import { dateSpecDate, instantDay } from "./time";
import type { ID, LocalDate, OccurrenceRecord, Task } from "./types";

// Which completed tasks a view's Completed group holds. Pure.

/** The views with a Completed group: the scope of the group is the view's own (`inViewScope`). */
export type CompletedScope = ViewScope;

/** The day a task was completed, in the display zone; null when it was never completed. */
export function completedDate(task: Task, zone: string): LocalDate | null {
	if (task.completedAt === null) return null;
	return instantDay(task.completedAt, zone);
}

/**
 * True when the view would have shown this task while it was open:
 * - Today: its date is today, or it was overdue and was completed today;
 * - Upcoming: its key date is in the range and it is not due by today (Today owns those);
 * - Inbox, a list or a tag: it belongs there.
 */
export function inCompletedScope(task: Task, scope: CompletedScope, ctx: QueryContext): boolean {
	if (isOpen(task)) return false;
	if (!inViewScope(task, scope, ctx)) return false;
	// Today's group is narrower than its rows: a task that was overdue counts only if it was completed today.
	if (scope.kind !== "today" || !hasPastDate(task, ctx)) return true;
	// A past date may still sit beside a date of today (a deadline today, a schedule earlier).
	return datesInclude(task, ctx.today, ctx) || completedDate(task, ctx.zone) === ctx.today;
}

function datesInclude(task: Task, date: LocalDate, ctx: QueryContext): boolean {
	return [scheduleOf(task, ctx), task.deadline].some((spec) => spec !== null && dateSpecDate(spec, ctx.zone) === date);
}

/**
 * True when a view's Completed group shows this done occurrence (the series itself stays open):
 * - Today: its day is today, or it was due earlier and was completed today (as a task would);
 * - Upcoming: its day is in the range (done ahead of time);
 * - Inbox, a list or a tag: its task belongs there.
 */
export function occurrenceInScope(task: Task, record: OccurrenceRecord, scope: CompletedScope, ctx: QueryContext): boolean {
	if (record.status !== "done") return false;
	const day = dateSpecDate(recordSpec(record), ctx.zone);
	switch (scope.kind) {
		case "today":
			return day === ctx.today || (day < ctx.today && resolvedOn(record, ctx.today, ctx.zone));
		case "upcoming":
			return inUpcomingRange(day, ctx);
		default:
			return inViewScope(task, scope, ctx);
	}
}

/** The open rows a view shows: their IDs, or a test of an open task. */
export type ShownRows = ReadonlySet<ID> | ((task: Task) => boolean);

/**
 * A completed subtask of an open parent stays under its parent instead of moving to the group, but
 * only when the parent's row is shown in the view (`shown`). Without `shown`, any open parent counts.
 */
export function isKeptUnderParent(task: Task, byId: ReadonlyMap<ID, Task>, shown?: ShownRows): boolean {
	if (isOpen(task) || task.parentId === null) return false;
	const parent = byId.get(task.parentId);
	if (parent === undefined || !isOpen(parent)) return false;
	return shown === undefined || (typeof shown === "function" ? shown(parent) : shown.has(parent.id));
}

/**
 * The Completed group of a view: newest `completedAt` first (done occurrences of repeating tasks by `resolvedAt`). `held` are tasks completed a moment ago
 * that still show among the open rows until their check animation ends. `shown` are the view's open
 * rows: a completed subtask leaves for the group unless its parent is one of them.
 */
export function completedGroup(
	tasks: Iterable<Task>,
	byId: ReadonlyMap<ID, Task>,
	scope: CompletedScope,
	ctx: QueryContext,
	held: ReadonlySet<ID> = new Set(),
	shown?: ShownRows,
	occurrences: readonly DoneOccurrence[] = [],
): ListEntry[] {
	const done: Task[] = [];
	for (const t of tasks) {
		if (inCompletedScope(t, scope, ctx) && !held.has(t.id) && !isKeptUnderParent(t, byId, shown)) done.push(t);
	}
	// The caller (views) passes the done occurrences that passed the view's filter; the scope is applied here.
	const rows = occurrences.filter((o) => occurrenceInScope(o.task, o.record, scope, ctx));
	return completedRows(done, rows, byId, ctx);
}

/** Newest `completedAt` first; ties by sort key. */
export function compareNewestFirst(a: Task, b: Task): number {
	const ca = a.completedAt ?? "";
	const cb = b.completedAt ?? "";
	if (ca !== cb) return ca < cb ? 1 : -1;
	return compareTasksBySortKey(a, b);
}

/** Whether a completed subtask was completed before `day` in the display zone. */
export function checkedBefore(sub: Task, day: LocalDate, zone: string): boolean {
	const checkedOn = completedDate(sub, zone);
	return checkedOn !== null && checkedOn < day;
}

/**
 * The checked subtasks among `tasks` that are left from a missed occurrence of their parent: checked before the day the
 * current one took over. `records` are those of each task.
 */
export function checkedForMissed(tasks: ReadonlyMap<ID, Task>, records: ReadonlyMap<ID, readonly OccurrenceRecord[]>, ctx: OccurrenceContext): Task[] {
	const days = new Map<ID, LocalDate | null>();
	const out: Task[] = [];
	for (const sub of tasks.values()) {
		if (sub.parentId === null || sub.status === "open") continue;
		const parent = tasks.get(sub.parentId);
		if (parent === undefined || !isActiveSeries(parent)) continue;
		let day = days.get(parent.id);
		if (day === undefined) {
			day = missedBeforeCurrent(parent, records.get(parent.id) ?? [], ctx);
			days.set(parent.id, day);
		}
		if (day !== null && checkedBefore(sub, day, ctx.zone)) out.push(sub);
	}
	return out;
}
