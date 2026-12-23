import type { QueryContext } from "../domain/queries";
import { indexOccurrenceRecords, monthDayText, movesResolver, noteDayOf, occurrenceRecordId } from "../domain/recurrence";
import { instantDay, utcDateOf } from "../domain/time";
import type { Instant, Task } from "../domain/types";
import { type DbData, someTask } from "./schema";

// A repeating task has no note of its own: each of its days links its own (`occurrenceOverrides`). Files before schema 7
// kept one note on the task. Its link moves to the day the task stands on, in the Trash too.

/** What "today" and the dates of a repeat depend on besides the clock. */
export type LoadCalendar = Pick<QueryContext, "zone" | "weekStart">;

/**
 * `data` with the note of every repeating task on its day, or `data` itself when no repeating task has one (so a second
 * run changes nothing). A note is never lost to an unreadable clock or zone: the series' first date takes it then. A day
 * that has another note already keeps the one linked last. `moved` says, per task, where its note went; `dropped`, for a
 * day that had another note, which link stayed and which went.
 */
export function moveSeriesNotes(data: DbData, now: Instant, { zone, weekStart }: LoadCalendar): { data: DbData; moved: string[]; dropped: string[] } {
	const hasNote = (t: Task): boolean => t.recurrence !== null && t.descriptionNote !== null;
	if (!someTask(data, hasNote)) return { data, moved: [], dropped: [] };
	const records = indexOccurrenceRecords(data.occurrenceRecords);
	const movesOf = movesResolver(data);
	const today = instantDay(now, zone) ?? utcDateOf(now);
	const overrides = new Map(data.occurrenceOverrides);
	const moved: string[] = [];
	const dropped: string[] = [];
	const withoutNote = (task: Task): Task => {
		const note = task.descriptionNote;
		if (task.recurrence === null || note === null) return task;
		const day = noteDayOf(task, records.get(task.id) ?? [], { today: today ?? task.recurrence.anchor, zone, weekStart, movesOf }) ?? task.recurrence.anchor;
		const id = occurrenceRecordId(task.id, day);
		const own = overrides.get(id);
		const there = own?.note ?? null;
		const keep = there === null || there.linkedAt < note.linkedAt;
		// `linkedAt`, not `now`: two devices that move the same note write the same record. A day changed later keeps its time.
		const modifiedAt = own !== undefined && own.modifiedAt > note.linkedAt ? own.modifiedAt : note.linkedAt;
		if (keep) overrides.set(id, { ...own, taskId: task.id, occurrenceDate: day, note, modifiedAt });
		const date = monthDayText(day, true);
		if (there === null || there.path === note.path) moved.push(`The note of the repeating task "${task.title}" now belongs to ${date}.`);
		else {
			const [stays, goes] = keep ? [note.path, there.path] : [there.path, note.path];
			dropped.push(`The repeating task "${task.title}" had two notes on ${date}: "${stays}" stays linked, the link to "${goes}" was removed.`);
		}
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
	return { data: { ...data, tasks, trash, occurrenceOverrides: overrides }, moved, dropped };
}
