import { monthDayText, ruleSpec } from "../domain/recurrence";
import { instantDay, utcDateOf } from "../domain/time";
import type { ID, Instant, Recurrence, Task } from "../domain/types";
import { daysByTask, type LoadCalendar, NO_DAYS, noteDayOf, occurrenceRecordId, ruleAt } from "./oldRepeats";
import { type DbData, someTask } from "./schema";

// What an older file's repeating tasks still need once their records are read, in the Trash too. Files before schema 8 read
// the time of a done date from the rule: it goes on the record. Files before schema 7 kept one note on the task, where each
// day links its own now (`occurrenceOverrides`): its link moves to the day the task stands on.

/**
 * `data` of a file from before schema 8 with the time each done or skipped date was due on its record
 * (`OccurrenceRecord.due`), as its own rule gives it; tasks in the Trash included. Until then it was read from the rule. A
 * record that has it, an all-day one and one whose task no longer repeats stay as they are: all day is what none means.
 */
export function fillDueDates(data: DbData, migratedFrom: number | null): DbData {
	if (migratedFrom === null || migratedFrom >= 8) return data;
	const series = new Map<ID, Recurrence | null>();
	for (const t of [...[...data.trash.values()].flatMap((e) => e.tasks), ...data.tasks.values()]) series.set(t.id, t.recurrence);
	const occurrenceRecords = new Map(data.occurrenceRecords);
	for (const [id, r] of data.occurrenceRecords) {
		const rec = series.get(r.taskId) ?? null;
		if (rec === null || r.due !== undefined) continue;
		const due = ruleSpec(ruleAt(rec, r.occurrenceDate), r.occurrenceDate);
		if (due.kind === "datetime") occurrenceRecords.set(id, { ...r, due });
	}
	return { ...data, occurrenceRecords };
}

/**
 * `data` with the note of every repeating task on its day, or `data` itself when no repeating task has one (so a second
 * run changes nothing). A note is never lost to an unreadable clock or zone: the series' first date takes it then. A day
 * that has another note already keeps the one linked last; `dropped` says for each which link stayed and which went.
 */
export function moveSeriesNotes(data: DbData, now: Instant, { zone, weekStart }: LoadCalendar): { data: DbData; dropped: string[] } {
	const hasNote = (t: Task): boolean => t.recurrence !== null && t.descriptionNote !== null;
	if (!someTask(data, hasNote)) return { data, dropped: [] };
	const daysOf = daysByTask(data);
	const today = instantDay(now, zone) ?? utcDateOf(now);
	const overrides = new Map(data.occurrenceOverrides);
	const dropped: string[] = [];
	const withoutNote = (task: Task): Task => {
		const note = task.descriptionNote;
		if (task.recurrence === null || note === null) return task;
		const day = noteDayOf(task, task.recurrence, daysOf.get(task.id) ?? NO_DAYS, { today: today ?? task.recurrence.anchor, zone, weekStart });
		const id = occurrenceRecordId(task.id, day);
		const own = overrides.get(id);
		const there = own?.note ?? null;
		const keep = there === null || there.linkedAt < note.linkedAt;
		// `linkedAt`, not `now`: two devices that move the same note write the same record. A day changed later keeps its time.
		const modifiedAt = own !== undefined && own.modifiedAt > note.linkedAt ? own.modifiedAt : note.linkedAt;
		if (keep) overrides.set(id, { ...own, taskId: task.id, occurrenceDate: day, note, modifiedAt });
		if (there !== null && there.path !== note.path) {
			const [stays, goes] = keep ? [note.path, there.path] : [there.path, note.path];
			dropped.push(`The repeating task "${task.title}" had two notes on ${monthDayText(day, true)}: "${stays}" stays linked, the link to "${goes}" was removed.`);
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
	return { data: { ...data, tasks, trash, occurrenceOverrides: overrides }, dropped };
}
