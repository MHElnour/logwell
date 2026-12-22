import { invalidValue } from "../domain/errors";
import { currentOccurrence, firstOccurrence, monthDayText, occurrenceRecordId, type OccurrenceContext } from "../domain/recurrence";
import { type DescriptionNote, type ID, type LocalDate, type Task, syncLinkId } from "../domain/types";
import type { Tx } from "./tx";
import { recordsOfTask } from "./txReads";

// Where the link to a task's description note is written: on the task, or on one day of a repeating task. The task and
// repeat services share it. No link ever moves from one day to another: only a task that starts to repeat gives its note
// to its first day, and one that stops being a repeating task takes back the note of its current day.

/** Links `note` to one day of a repeating task; null removes the link, and with it the day's record. */
export function putDayNote(tx: Tx, taskId: ID, day: LocalDate, note: DescriptionNote | null): void {
	const id = occurrenceRecordId(taskId, day);
	const own = tx.get("occurrenceOverrides", id);
	if (note !== null) tx.put("occurrenceOverrides", { ...own, taskId, occurrenceDate: day, note, modifiedAt: tx.now });
	else if (own !== undefined) tx.remove("occurrenceOverrides", id);
}

/**
 * The note of `task`, which starts to repeat, goes to its first day; returns the task without it, not yet put. TickTick
 * sync has no notes for repeating tasks, so it lets go of one it made. A first day that kept another note from an earlier
 * repeat is refused: neither link is dropped unasked.
 */
export function noteToFirstDay(tx: Tx, task: Task, ctx: OccurrenceContext): Task {
	detachSyncNote(tx, task.id);
	const note = task.descriptionNote;
	const day = note === null ? null : firstOccurrence(task, recordsOfTask(tx, task.id), ctx);
	if (note === null || day === null) return task;
	const there = tx.get("occurrenceOverrides", occurrenceRecordId(task.id, day))?.note;
	if (there !== undefined && there.path !== note.path) invalidValue(`${monthDayText(day, true)} already has its own note. Unlink this task's note first.`);
	putDayNote(tx, task.id, day, note);
	return { ...task, descriptionNote: null };
}

/**
 * Takes the note of the current day of `task`, which stops being a repeating task and goes on as that day. The other
 * days keep theirs. TickTick sync does not take the note over, whoever made it.
 */
export function takeCurrentNote(tx: Tx, task: Task, ctx: OccurrenceContext): DescriptionNote | null {
	detachSyncNote(tx, task.id);
	const day = currentOccurrence(task, recordsOfTask(tx, task.id), ctx);
	if (day === null) return null;
	const note = tx.get("occurrenceOverrides", occurrenceRecordId(task.id, day))?.note ?? null;
	putDayNote(tx, task.id, day, null);
	return note;
}

/**
 * The user linked another note, or unlinked the one TickTick sync created. The sync stops writing that note
 * (`noteBySync` false) and makes no new one (`noteBase` stays, emptied, as the mark). In the same command, so an Undo
 * restores both.
 */
export function detachSyncNote(tx: Tx, taskId: ID): void {
	const link = tx.get("syncLinks", syncLinkId("task", taskId));
	if (link === undefined || !link.noteBySync) return;
	const { noteItems: _items, ...rest } = link;
	tx.put("syncLinks", { ...rest, noteBySync: false, noteBase: "", modifiedAt: tx.now });
}
