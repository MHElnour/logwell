import { firstDate, normalizeRepeatRule, occurrencesBetween, periodsAfter, type RepeatSeries, seriesDates } from "../domain/recurrence";
import { namedRule, writeRepeat } from "../domain/repeat";
import { finishedTask } from "../domain/repeatMoves";
import { instantDay, utcDateOf } from "../domain/time";
import type { ID, Instant, LocalDate, OccurrenceRecord, Recurrence, Repeat, Task, TrashEntry } from "../domain/types";
import { checkedForMissed, dateAfter, datesBefore, daysByTask, dueOn, type LoadCalendar, NO_DAYS, noteDayOf, type OldContext, standingOf, type TaskDays, timesLeft } from "./oldRepeats";
import type { DbData } from "./schema";

// Repeating tasks of an older file as normal tasks: the open one keeps its identity and its newest rule, and each day it
// was done on becomes a completed task of its own. Two computers can upgrade the same file on the same day, so every
// record comes from what is stored: no random id and no "now". Only the date an open task is on depends on today, as it
// did before.

/** A database whose repeating tasks are normal tasks: no task has a `recurrence`, and no collection holds single days of a task. */
export type ConvertedData = Omit<DbData, "occurrenceRecords" | "occurrenceOverrides">;

/** What has no place in the new form. The notes themselves are not touched. */
export interface DroppedDays {
	/** Links to notes of days that are not done, except the one of the day the task is on. */
	notes: number;
	/** Coming days that were moved alone, except the day the task is on. */
	moves: number;
	/** Done days whose task is gone. No screen showed them. */
	days: number;
}

/** `dropped` in words, a line per kind that is there. */
export function leftOutTexts({ notes, moves, days }: DroppedDays): string[] {
	const lines: [number, string, string][] = [
		[notes, "link to a note of a day that was not completed", "links to notes of days that were not completed"],
		[moves, "coming date of a repeating task that was moved on its own", "coming dates of repeating tasks that were moved on their own"],
		[days, "completed day of a repeating task that was deleted", "completed days of repeating tasks that were deleted"],
	];
	return lines.flatMap(([n, one, many]) => (n === 0 ? [] : [`${n} ${n === 1 ? one : many}.`]));
}

/** The id of the task a done day becomes: the same on every computer, and no other task can have it. */
const doneDayId = (taskId: ID, date: LocalDate): ID => `${taskId}-${date}`;

/**
 * The repeat of an open task whose date is `day`: its newest rule, so that the task goes on to the date it would have gone
 * on to. It starts on `day`. When the rule does not give that date (it is from an older rule), or a later one is done
 * already (`day` was reopened), it starts on the date of the rule just before the next one. Null when no date is left and
 * the rule does not give `day`.
 */
function convertedRepeat(taskId: ID, rec: Recurrence, day: LocalDate, days: TaskDays, ctx: OldContext): Repeat | null {
	const { anchor, versions, end } = rec;
	const newest = versions[versions.length - 1]!;
	const rule = namedRule(normalizeRepeatRule(newest.rule, ctx.weekStart), anchor);
	const taken = new Set(days.records.map((r) => r.occurrenceDate));
	const following = dateAfter(taskId, rec, day, days, ctx);
	// How many times are left of a count, this one included. The missed dates leave nothing behind, so they are used up.
	const countLeft = (count: number, to: LocalDate): number => {
		const missed = datesBefore(rec, to, ctx).filter((date) => date !== day && !taken.has(date));
		return Math.max(1, timesLeft(count, rec, days.records) - missed.length);
	};
	const left = end.kind !== "count" || following === null ? 1 : countLeft(end.count, following);
	const startingOn = (date: LocalDate): Repeat => writeRepeat(rule, end.kind === "count" ? { kind: "count", count: left } : end, date);
	if (rule.afterCompletion) return startingOn(day);

	const from = newest.effectiveFrom;
	const series: RepeatSeries = { rule, anchor, end };
	const isGiven = (versions.length === 1 || day >= from) && firstDate(series, day) === day;
	const next = following === null || (end.kind === "count" && left === 1) ? null : firstFree(series, following < from ? from : following, taken);
	if (next === null) {
		if (!isGiven) return null;
		return startingOn(end.kind === "date" ? occurrencesBetween(series, day, end.date).at(-1)! : day);
	}
	// The same rule from two periods back, where it has a date before `next` also when that is its first one.
	const back = periodsAfter(next, rule.freq, -2 * rule.interval);
	const before = occurrencesBetween({ rule, anchor: back, end: { kind: "never" } }, back, next).at(-2)!;
	return startingOn(isGiven && day > before ? day : before);
}

/** The first date of `series` from `from` on without a record. */
function firstFree(series: RepeatSeries, from: LocalDate, taken: ReadonlySet<LocalDate>): LocalDate | null {
	for (const date of seriesDates(series, from)) if (!taken.has(date)) return date;
	return null;
}

/** The greatest time a day of the task was done or skipped at. */
function lastResolved(records: readonly OccurrenceRecord[]): Instant | null {
	return records.reduce<Instant | null>((last, r) => (last === null || r.resolvedAt > last ? r.resolvedAt : last), null);
}

/** One task as a normal task, and the completed tasks its done days become. Counts what goes in `dropped`. */
function convertTask(task: Task, days: TaskDays, ctx: OldContext, dropped: DroppedDays): { task: Task; done: Task[] } {
	const { records, overrides } = days;
	// What every task that comes from it starts from. A task that was converted already keeps its repeat.
	const plain: Task = { ...task, recurrence: null };
	if (task.recurrence === null && records.length === 0 && overrides.length === 0) return { task: plain, done: [] };
	const notes = new Map(overrides.flatMap(({ occurrenceDate, note }) => (note === null ? [] : [[occurrenceDate, { path: note.path, linkedAt: note.linkedAt }] as const])));
	const takeNote = (day: LocalDate | null): Task["descriptionNote"] => {
		const note = (day === null ? undefined : notes.get(day)) ?? null;
		if (day !== null) notes.delete(day);
		return note;
	};
	const done = records
		.filter((r) => r.status === "done")
		.map((r): Task => ({
			...finishedTask(plain, r.resolvedAt),
			id: doneDayId(task.id, r.occurrenceDate),
			parentId: null,
			// All day on its own date when the record says nothing else.
			scheduled: r.due ?? { kind: "date", date: r.occurrenceDate },
			deadline: null,
			descriptionNote: takeNote(r.occurrenceDate),
			repeatOf: { taskId: task.id, date: r.occurrenceDate },
		}));
	let converted = plain;
	const rec = task.recurrence;
	const stands = standingOf(task, days, ctx);
	if (rec !== null) {
		const day = stands?.current ?? null;
		const descriptionNote = takeNote(noteDayOf(task, rec, days, ctx)) ?? plain.descriptionNote;
		if (day !== null) converted = { ...plain, descriptionNote, scheduled: dueOn(rec, day, days), repeat: convertedRepeat(task.id, rec, day, days, ctx) };
		else {
			// Its end was reached and the task was not completed yet: it is now, when its last day was.
			const isOver = task.status === "open" && rec.endedAt === null;
			converted = { ...plain, descriptionNote, ...(isOver ? { status: "completed", completedAt: lastResolved(records) ?? task.modifiedAt } : {}) };
		}
	}
	dropped.notes += notes.size;
	dropped.moves += overrides.filter((o) => o.movedTo !== undefined && stands?.isComing(o.occurrenceDate)).length;
	return { task: converted, done };
}

/**
 * `data` of a file from before schema 9 with its repeating tasks as normal tasks, those in the Trash too, and what has no
 * place any more. Runs after `fillDueDates` and `moveSeriesNotes`, and after the log of an older version was replayed:
 * nothing else reads the old collections afterwards.
 */
export function convertRepeats(data: DbData, now: Instant, { zone, weekStart }: LoadCalendar): { data: ConvertedData; dropped: DroppedDays } {
	const { occurrenceRecords: _records, occurrenceOverrides: _overrides, ...rest } = data;
	const daysOf = daysByTask(data);
	const ctx: OldContext = { today: instantDay(now, zone) ?? utcDateOf(now) ?? "1970-01-01", zone, weekStart };
	const dropped: DroppedDays = { notes: 0, moves: 0, days: 0 };
	// The app unchecked them when it opened a file. Their time of change stays, so two computers write the same.
	const allTasks = new Map([...[...data.trash.values()].flatMap((e) => e.tasks), ...data.tasks.values()].map((t) => [t.id, t]));
	const unchecked = checkedForMissed(allTasks, daysOf, ctx);
	const seen = new Set<ID>();
	const convert = (task: Task): { task: Task; done: Task[] } => {
		const days = daysOf.get(task.id) ?? NO_DAYS;
		const own: Task = unchecked.has(task) ? { ...task, status: "open", completedAt: null } : task;
		// A damaged file can hold a task twice, also in the Trash: its days go with the first one. The other keeps only the dates that were moved.
		if (seen.has(task.id)) return convertTask(own, { records: [], overrides: days.overrides.map((o) => ({ ...o, note: null })) }, ctx, { ...dropped });
		seen.add(task.id);
		return convertTask(own, days, ctx, dropped);
	};
	const tasks = new Map<ID, Task>();
	const doneDays: Task[] = [];
	for (const [id, t] of data.tasks) {
		const { task, done } = convert(t);
		tasks.set(id, task);
		for (const d of done) doneDays.push(d);
	}
	// A done day that is there already was converted before: it can have been edited since.
	for (const d of doneDays) if (!tasks.has(d.id)) tasks.set(d.id, d);
	const trash = new Map<ID, TrashEntry>();
	for (const [id, entry] of data.trash) {
		const converted = entry.tasks.map(convert);
		trash.set(id, { ...entry, tasks: [...converted.map((c) => c.task), ...converted.flatMap((c) => c.done)] });
	}
	for (const [id, { records, overrides }] of daysOf) {
		if (seen.has(id)) continue;
		dropped.days += records.filter((r) => r.status === "done").length;
		dropped.notes += overrides.filter((o) => o.note !== null).length;
	}
	return { data: { ...rest, tasks, trash }, dropped };
}
