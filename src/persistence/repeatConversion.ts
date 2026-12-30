import { checkedForMissed } from "../domain/completed";
import { currentOccurrence, dayKindOf, effectiveSchedule, indexOccurrenceRecords, movesResolver, newestRule, normalizeRepeatRule, noteDayOf, type OccurrenceContext, occurrencesBetween, periodsAfter, recordSpec, remainingCount, singleVersionRecurrence } from "../domain/recurrence";
import { namedRule, seriesDates, writeRepeat } from "../domain/repeat";
import { finishedTask } from "../domain/repeatMoves";
import { instantDay, utcDateOf } from "../domain/time";
import type { ID, Instant, LocalDate, OccurrenceOverride, OccurrenceRecord, Recurrence, Repeat, Task, TrashEntry } from "../domain/types";
import type { DbData } from "./schema";
import type { LoadCalendar } from "./seriesNotes";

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

/** What one task has in the old collections. */
interface TaskDays {
	records: readonly OccurrenceRecord[];
	overrides: readonly OccurrenceOverride[];
}

/** The date after the current one, `day`, once that is done now: what the old form goes to, but for other dates that were moved alone or reopened. */
function dateAfter(task: Task & { recurrence: Recurrence }, day: LocalDate, records: readonly OccurrenceRecord[], ctx: OccurrenceContext): LocalDate | null {
	const move = ctx.movesOf(task.id).get(day);
	const moves = new Map(move === undefined ? [] : [[day, move]]);
	// Resolved after every other record.
	const done: OccurrenceRecord = { taskId: task.id, occurrenceDate: day, status: "done", resolvedAt: "9999-12-31T23:59:59.999Z", auto: false, completedOn: ctx.today };
	const { reopened: _reopened, ...recurrence } = task.recurrence;
	return currentOccurrence({ ...task, recurrence }, [...records, done], { ...ctx, movesOf: () => moves });
}

/**
 * The repeat of an open task whose date is `day`: its newest rule, so that the task goes on to the date it would have gone
 * on to. It starts on `day`. When the rule does not give that date (it is from an older rule), or a later one is done
 * already (`day` was reopened), it starts on the date of the rule just before the next one. Null when no date is left and
 * the rule does not give `day`.
 */
function convertedRepeat(task: Task & { recurrence: Recurrence }, day: LocalDate, records: readonly OccurrenceRecord[], ctx: OccurrenceContext): Repeat | null {
	const rec = task.recurrence;
	const rule = namedRule(normalizeRepeatRule(newestRule(rec), ctx.weekStart), rec.anchor);
	const taken = new Set(records.map((r) => r.occurrenceDate));
	const following = dateAfter(task, day, records, ctx);
	// How many times are left of a count, this one included. The missed dates leave nothing behind, so they are used up.
	const countLeft = (to: LocalDate): number => {
		const missed = occurrencesBetween(rec, rec.anchor, to, ctx.weekStart).filter((date) => date < to && date !== day && !taken.has(date));
		return Math.max(1, remainingCount(rec, records)! - missed.length);
	};
	const left = rec.end.kind !== "count" || following === null ? 1 : countLeft(following);
	const startingOn = (date: LocalDate): Repeat => writeRepeat(rule, rec.end.kind === "count" ? { kind: "count", count: left } : rec.end, date);
	if (rule.afterCompletion) return startingOn(day);

	const from = rec.versions[rec.versions.length - 1]!.effectiveFrom;
	const series = singleVersionRecurrence(rec.anchor, rule, rec.end);
	const isGiven = (rec.versions.length === 1 || day >= from) && occurrencesBetween(series, day, day, ctx.weekStart).length === 1;
	const next = following === null || (rec.end.kind === "count" && left === 1) ? null : firstFree(series, following < from ? from : following, taken);
	if (next === null) {
		if (!isGiven) return null;
		return startingOn(rec.end.kind === "date" ? occurrencesBetween(series, day, rec.end.date, ctx.weekStart).at(-1)! : day);
	}
	// The same rule from two periods back, where it has a date before `next` also when that is its first one.
	const back = periodsAfter(next, rule.freq, -2 * rule.interval);
	const before = occurrencesBetween(singleVersionRecurrence(back, rule), back, next, ctx.weekStart).at(-2)!;
	return startingOn(isGiven && day > before ? day : before);
}

/** The first date of `series` from `from` on without a record. */
function firstFree(series: Recurrence, from: LocalDate, taken: ReadonlySet<LocalDate>): LocalDate | null {
	for (const date of seriesDates(series, from)) if (!taken.has(date)) return date;
	return null;
}

/** The greatest time a day of the task was done or skipped at. */
function lastResolved(records: readonly OccurrenceRecord[]): Instant | null {
	return records.reduce<Instant | null>((last, r) => (last === null || r.resolvedAt > last ? r.resolvedAt : last), null);
}

/** One task as a normal task, and the completed tasks its done days become. Counts what goes in `dropped`. */
function convertTask(task: Task, { records, overrides }: TaskDays, ctx: OccurrenceContext, dropped: DroppedDays): { task: Task; done: Task[] } {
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
			scheduled: recordSpec(r),
			deadline: null,
			descriptionNote: takeNote(r.occurrenceDate),
			repeatOf: { taskId: task.id, date: r.occurrenceDate },
		}));
	let converted = plain;
	const day = currentOccurrence(task, records, ctx);
	const shown = effectiveSchedule(task, records, ctx);
	if (task.recurrence !== null) {
		const descriptionNote = takeNote(noteDayOf(task, records, ctx)) ?? plain.descriptionNote;
		if (day !== null && shown !== null) converted = { ...plain, descriptionNote, scheduled: shown, repeat: convertedRepeat({ ...task, recurrence: task.recurrence }, day, records, ctx) };
		else {
			// Its end was reached and the task was not completed yet: it is now, when its last day was.
			const isOver = task.status === "open" && task.recurrence.endedAt === null;
			converted = { ...plain, descriptionNote, ...(isOver ? { status: "completed", completedAt: lastResolved(records) ?? task.modifiedAt } : {}) };
		}
	}
	dropped.notes += notes.size;
	for (const { occurrenceDate: date, movedTo } of overrides) if (movedTo !== undefined && date !== day && dayKindOf(task, records, date, ctx, undefined) === "future") dropped.moves++;
	return { task: converted, done };
}

/**
 * `data` of a file from before schema 9 with its repeating tasks as normal tasks, those in the Trash too, and what has no
 * place any more. Runs after `fillDueDates` and `moveSeriesNotes`, and after the log of an older version was replayed:
 * nothing else reads the old collections afterwards.
 */
export function convertRepeats(data: DbData, now: Instant, { zone, weekStart }: LoadCalendar): { data: ConvertedData; dropped: DroppedDays } {
	const { occurrenceRecords, occurrenceOverrides, ...rest } = data;
	const records = indexOccurrenceRecords(occurrenceRecords);
	const overrides = indexOccurrenceRecords(occurrenceOverrides);
	const ctx: OccurrenceContext = { today: instantDay(now, zone) ?? utcDateOf(now) ?? "1970-01-01", zone, weekStart, movesOf: movesResolver(data) };
	const dropped: DroppedDays = { notes: 0, moves: 0, days: 0 };
	// The app unchecked them when it opened a file. Their time of change stays, so two computers write the same.
	const allTasks = new Map([...[...data.trash.values()].flatMap((e) => e.tasks), ...data.tasks.values()].map((t) => [t.id, t]));
	const unchecked = new Set(checkedForMissed(allTasks, records, ctx));
	const seen = new Set<ID>();
	const convert = (task: Task): { task: Task; done: Task[] } => {
		// A damaged file can hold a task twice, also in the Trash: its days go with the first one.
		const days = seen.has(task.id) ? { records: [], overrides: [] } : { records: records.get(task.id) ?? [], overrides: overrides.get(task.id) ?? [] };
		seen.add(task.id);
		return convertTask(unchecked.has(task) ? { ...task, status: "open", completedAt: null } : task, days, ctx, dropped);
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
	for (const [id, list] of records) if (!seen.has(id)) dropped.days += list.filter((r) => r.status === "done").length;
	for (const [id, list] of overrides) if (!seen.has(id)) dropped.notes += list.filter((o) => o.note !== null).length;
	return { data: { ...rest, tasks, trash }, dropped };
}
