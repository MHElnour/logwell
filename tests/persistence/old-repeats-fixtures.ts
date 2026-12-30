import type { DateSpec, OccurrenceOverride, OccurrenceRecord, Recurrence, RepeatEnd, RepeatRule, Task, WeekStart } from "../../src/domain/types";
import { addDays } from "../../src/domain/time";
import { checkedForMissed, daysByTask, dueOn, NO_DAYS, noteDayOf, occurrenceRecordId, type OldContext, type Standing, standingOf, type TaskDays } from "../../src/persistence/oldRepeats";
import { dateRange } from "../domain/recurrence-fixtures";
import { makeTask } from "./fixtures";

// Repeating tasks as files up to schema 8 store them, and what the readers of `oldRepeats.ts` say about one.

/** A task with a repeat of its own in an old file. */
export type OldTask = Task & { recurrence: Recurrence };

/** A series from `anchor`; `rules` is one rule (in force from the anchor) or [effectiveFrom, rule] pairs. */
export function series(
	anchor: string,
	rules: RepeatRule | [string, RepeatRule][],
	end: RepeatEnd = { kind: "never" },
	endedAt: string | null = null,
): Recurrence {
	const versions = Array.isArray(rules) ? rules.map(([effectiveFrom, r]) => ({ effectiveFrom, rule: r })) : [{ effectiveFrom: anchor, rule: rules }];
	return { anchor, versions, end, endedAt };
}

export function repeating(recurrence: Recurrence, patch: Partial<Omit<Task, "recurrence">> = {}): OldTask {
	return {
		...makeTask("t1", { title: "Gym", status: recurrence.endedAt ? "completed" : "open", completedAt: recurrence.endedAt, createdAt: "2026-09-01T09:00:00.000Z", modifiedAt: "2026-09-01T09:00:00.000Z", ...patch }),
		recurrence,
	};
}

export function done(date: string, completedOn: string = date, taskId = "t1"): OccurrenceRecord {
	return { taskId, occurrenceDate: date, status: "done", resolvedAt: `${completedOn}T09:00:00.000Z`, auto: false, completedOn };
}

export function skipped(date: string, auto = false, taskId = "t1"): OccurrenceRecord {
	return { taskId, occurrenceDate: date, status: "skipped", resolvedAt: `${date}T09:00:00.000Z`, auto, completedOn: null };
}

/** The note linked to one day of a repeating task. */
export function noted(date: string, path = `${date}.md`, taskId = "t1"): OccurrenceOverride {
	return { taskId, occurrenceDate: date, note: { path, linkedAt: `${date}T08:00:00.000Z` }, modifiedAt: `${date}T08:00:00.000Z` };
}

/** One date of a repeating task moved to `to`, a day or a whole spec, without a note. */
export function movedDate(date: string, to: string | DateSpec, taskId = "t1"): OccurrenceOverride {
	return { taskId, occurrenceDate: date, note: null, movedTo: typeof to === "string" ? { kind: "date", date: to } : to, modifiedAt: `${date}T08:00:00.000Z` };
}

/** The day the app shows, and the dates of the task "t1" that were moved alone. */
export interface OldDay extends OldContext {
	moves: readonly OccurrenceOverride[];
}

export const on = (today: string, weekStart: WeekStart = "MO", zone = "Europe/Berlin", moves: readonly OccurrenceOverride[] = []): OldDay => ({ today, zone, weekStart, moves });

const byDay = <T extends { taskId: string; occurrenceDate: string }>(days: readonly T[]) => new Map(days.map((d) => [occurrenceRecordId(d.taskId, d.occurrenceDate), d]));
const allDays = (records: readonly OccurrenceRecord[], { moves }: OldDay) => daysByTask({ occurrenceRecords: byDay(records), occurrenceOverrides: byDay(moves) });
const daysOf = (records: readonly OccurrenceRecord[], day: OldDay): TaskDays => allDays(records, day).get("t1") ?? NO_DAYS;
const stands = (task: Task, records: readonly OccurrenceRecord[], day: OldDay): Standing | null => standingOf(task, daysOf(records, day), day);

/** The current date of a task; null when it does not repeat (any more). */
export const currentOf = (task: Task, records: readonly OccurrenceRecord[], day: OldDay): string | null => stands(task, records, day)?.current ?? null;

/** What its current date is due. */
export function shownOf(task: OldTask, records: readonly OccurrenceRecord[], day: OldDay): DateSpec | null {
	const current = currentOf(task, records, day);
	return current === null ? null : dueOn(task.recurrence, current, daysOf(records, day));
}

/** Whether `date` is still to come: neither the current date nor a missed or a resolved one. */
export const isComing = (task: Task, records: readonly OccurrenceRecord[], date: string, day: OldDay): boolean => stands(task, records, day)?.isComing(date) ?? false;

/** The day whose note the task shows. */
export const noteDayIn = (task: OldTask, records: readonly OccurrenceRecord[], day: OldDay): string => noteDayOf(task, task.recurrence, daysOf(records, day), day);

/** The day the current date took over from a missed one: subtasks checked before it, in the last weeks, are not checked any more. */
export function tookOverOn(task: Task, records: readonly OccurrenceRecord[], day: OldDay): string | null {
	const checked = dateRange(addDays(day.today, -70), day.today).map((d) => makeTask(d, { parentId: task.id, status: "completed", completedAt: `${d}T12:00:00.000Z` }));
	const missed = checkedForMissed(new Map([task, ...checked].map((t) => [t.id, t])), allDays(records, day), day);
	const last = [...missed].at(-1);
	return last === undefined ? null : addDays(last.id, 1);
}
