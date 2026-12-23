import { invalidValue } from "../domain/errors";
import { monthDayText, noteDayOf, occurrenceRecordId, type OccurrenceContext } from "../domain/recurrence";
import { type DescriptionNote, type ID, type LocalDate, type SyncLink, type Task, syncLinkId } from "../domain/types";
import type { Tx } from "./tx";
import { recordsOfTask } from "./txReads";

// Where the link to a task's description note is written: on the task, or on one day of a repeating task. The task and
// repeat services share it. No link ever moves from one day to another: only a task that starts to repeat gives its note
// to the day it then shows, and one that stops being a repeating task takes back the note of the day it
// showed, or links it too when that day is done or skipped.

/** Links `note` to one day of a task that repeats, or did; null removes the link, and with it the day's record unless the date was moved. */
export function putDayNote(tx: Tx, taskId: ID, day: LocalDate, note: DescriptionNote | null): void {
	const id = occurrenceRecordId(taskId, day);
	const own = tx.get("occurrenceOverrides", id);
	if (note !== null) tx.put("occurrenceOverrides", { ...own, taskId, occurrenceDate: day, note, modifiedAt: tx.now });
	else if (own !== undefined && own.note !== null) {
		if (own.movedTo === undefined) tx.remove("occurrenceOverrides", id);
		else tx.put("occurrenceOverrides", { ...own, note: null, modifiedAt: tx.now });
	}
}

/**
 * The note of `task`, which starts to repeat, goes to the day the task now shows (`noteDayOf`), never to one already
 * missed; returns the task without it, not yet put. TickTick sync has no notes for repeating tasks, so it lets go of one
 * it made. A day that kept another note from an earlier repeat is refused: neither link is dropped unasked.
 */
export function noteToShownDay(tx: Tx, task: Task, ctx: OccurrenceContext): Task {
	detachSyncNote(tx, task.id);
	const note = task.descriptionNote;
	const day = note === null ? null : noteDayOf(task, recordsOfTask(tx, task.id), ctx);
	if (note === null || day === null) return task;
	const there = tx.get("occurrenceOverrides", occurrenceRecordId(task.id, day))?.note ?? null;
	if (there !== null && there.path !== note.path) invalidValue(`${monthDayText(day, true)} already has its own note. Unlink this task's note first.`);
	putDayNote(tx, task.id, day, note);
	return { ...task, descriptionNote: null };
}

/**
 * The note `task` shows, its current day's or that of the day it ended on (`noteDayOf`), for the task itself: it stops
 * being a repeating task and goes on as that day. An open day hands its note over; a done or skipped one is history and
 * keeps it, as the other days do. TickTick sync does not take the note over, whoever made it.
 */
export function takeShownNote(tx: Tx, task: Task, ctx: OccurrenceContext): DescriptionNote | null {
	detachSyncNote(tx, task.id);
	const day = noteDayOf(task, recordsOfTask(tx, task.id), ctx);
	if (day === null) return null;
	const id = occurrenceRecordId(task.id, day);
	const note = tx.get("occurrenceOverrides", id)?.note ?? null;
	if (tx.get("occurrenceRecords", id) === undefined) putDayNote(tx, task.id, day, null);
	return note;
}

/** `link` once TickTick sync lets go of the task's note (`noteBySync` false) and makes no new one (`noteBase` stays, emptied, as the mark). */
export function withoutSyncNote(link: SyncLink): SyncLink {
	const { noteItems: _items, ...rest } = link;
	return { ...rest, noteBySync: false, noteBase: "" };
}

/**
 * The user linked another note, or unlinked the one TickTick sync created. The sync stops writing that note and makes no
 * new one (`withoutSyncNote`). In the same command, so an Undo restores both.
 */
export function detachSyncNote(tx: Tx, taskId: ID): void {
	const link = tx.get("syncLinks", syncLinkId("task", taskId));
	if (link === undefined || !link.noteBySync) return;
	tx.put("syncLinks", { ...withoutSyncNote(link), modifiedAt: tx.now });
}
