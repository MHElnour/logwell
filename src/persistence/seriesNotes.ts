import { indexOccurrenceRecords, monthDayText, noteDayOf, occurrenceRecordId } from "../domain/recurrence";
import { instantDay, utcDateOf } from "../domain/time";
import type { Instant, OccurrenceOverride, Task, WeekStart } from "../domain/types";
import { type DbData, someTask } from "./schema";

// A repeating task has no note of its own: each of its days links its own (`occurrenceOverrides`). Files before schema 7
// kept one note on the task. Its link moves to the day the task stands on, in the Trash too.

/** What "today" and the dates of a repeat depend on besides the clock: the display zone and the week start. */
export interface LoadCalendar {
	zone: string;
	weekStart: WeekStart;
}

export const DEFAULT_CALENDAR: LoadCalendar = { zone: "UTC", weekStart: "MO" };

/**
 * `data` with the note of every repeating task on its day, or `data` itself when no repeating task has one (so a second
 * run changes nothing). A note is never lost to an unreadable clock or zone: the series' first date takes it then. A day
 * that has a note already keeps the one linked last. `moved` says, per task, where its note went.
 */
export function moveSeriesNotes(data: DbData, now: Instant, { zone, weekStart }: LoadCalendar): { data: DbData; moved: string[] } {
	const hasNote = (t: Task): boolean => t.recurrence !== null && t.descriptionNote !== null;
	if (!someTask(data, hasNote)) return { data, moved: [] };
	const records = indexOccurrenceRecords(data.occurrenceRecords);
	const today = instantDay(now, zone) ?? utcDateOf(now);
	const overrides = new Map(data.occurrenceOverrides);
	const moved: string[] = [];
	const withoutNote = (task: Task): Task => {
		const note = task.descriptionNote;
		if (task.recurrence === null || note === null) return task;
		const day = noteDayOf(task, records.get(task.id) ?? [], { today: today ?? task.recurrence.anchor, zone, weekStart }) ?? task.recurrence.anchor;
		const id = occurrenceRecordId(task.id, day);
		const there = overrides.get(id);
		// `linkedAt`, not `now`: two devices that move the same note write the same record.
		const own: OccurrenceOverride = { taskId: task.id, occurrenceDate: day, note, modifiedAt: note.linkedAt };
		if (there === undefined || there.note.linkedAt < note.linkedAt) overrides.set(id, there === undefined ? own : { ...there, ...own });
		moved.push(`The note of the repeating task "${task.title}" now belongs to ${monthDayText(day, true)}.`);
		return { ...task, descriptionNote: null };
	};
	const tasks = new Map(data.tasks);
	for (const [id, t] of data.tasks) {
		const next = withoutNote(t);
		if (next !== t) tasks.set(id, next);
	}
	const trash = new Map(data.trash);
	for (const [id, e] of data.trash) {
		if (e.tasks.some(hasNote)) trash.set(id, { ...e, tasks: e.tasks.map(withoutNote) });
	}
	return { data: { ...data, tasks, trash, occurrenceOverrides: overrides }, moved };
}
