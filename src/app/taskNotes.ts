import { invalidValue } from "../domain/errors";
import { monthDayText, noteDayOf, occurrenceRecordId, type OccurrenceContext, type RuleEdit, staleMoves } from "../domain/recurrence";
import { sameDateSpec } from "../domain/time";
import { type DateSpec, type DescriptionNote, type ID, type LocalDate, type OccurrenceOverride, type SyncLink, type Task, syncLinkId } from "../domain/types";
import type { Tx } from "./tx";
import { recordsOfTask } from "./txReads";

// Where the link to a task's description note is written: on the task, or on one day of a repeating task. The task and
// repeat services share it. No link ever moves from one day to another: only a task that starts to repeat gives its note
// to the day it then shows, and one that stops being a repeating task takes back the note of the day it
// showed, or links it too when that day is done or skipped. The day a date was moved to is on the same record as its
// note, so both are written here.

/** Changes what one day of a repeating task has of its own; a day left with neither a note nor a move has no record. */
function putOwn(tx: Tx, taskId: ID, day: LocalDate, patch: { note: DescriptionNote | null } | { movedTo: DateSpec | undefined }): void {
	const id = occurrenceRecordId(taskId, day);
	const { movedTo, ...own }: Omit<OccurrenceOverride, "movedTo"> & { movedTo?: DateSpec | undefined } = {
		note: null,
		...tx.get("occurrenceOverrides", id),
		taskId,
		occurrenceDate: day,
		...patch,
		modifiedAt: tx.now,
	};
	if (own.note === null && movedTo === undefined) tx.remove("occurrenceOverrides", id);
	else tx.put("occurrenceOverrides", movedTo === undefined ? own : { ...own, movedTo });
}

/** Links `note` to one day of a task that repeats, or did; null removes the link, and with it the day's record unless the date was moved. */
export function putDayNote(tx: Tx, taskId: ID, day: LocalDate, note: DescriptionNote | null): void {
	const had = tx.get("occurrenceOverrides", occurrenceRecordId(taskId, day))?.note ?? null;
	if (note !== null || had !== null) putOwn(tx, taskId, day, { note });
}

/** Moves one date of a repeating task to `to`, or back to its own day with null; its note goes along. False when it is there already. */
export function putMove(tx: Tx, taskId: ID, date: LocalDate, to: DateSpec | null): boolean {
	const had = tx.get("occurrenceOverrides", occurrenceRecordId(taskId, date))?.movedTo ?? null;
	if (sameDateSpec(had, to)) return false;
	putOwn(tx, taskId, date, { movedTo: to ?? undefined });
	return true;
}

/**
 * Removes the moves of dates `task`, as it is now, no longer has (`staleMoves`), so none comes back with a later rule;
 * after an `edit` of its rule also those of the coming dates. A done or skipped date keeps its move: reopened, it goes
 * back to that day.
 */
export function dropStaleMoves(tx: Tx, task: Pick<Task, "id" | "recurrence">, ctx: OccurrenceContext, edit?: RuleEdit): void {
	for (const date of staleMoves(task, recordsOfTask(tx, task.id), ctx, edit)) putMove(tx, task.id, date, null);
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
 * keeps it, as the other days do. TickTick sync does not take the note over, whoever made it. The dates that were still
 * open are gone with the repeat, and their moves too, so a later repeat follows its rule: read the task's schedule first.
 */
export function takeShownNote(tx: Tx, task: Task, ctx: OccurrenceContext): DescriptionNote | null {
	detachSyncNote(tx, task.id);
	const day = noteDayOf(task, recordsOfTask(tx, task.id), ctx);
	if (day === null) return null;
	const id = occurrenceRecordId(task.id, day);
	const note = tx.get("occurrenceOverrides", id)?.note ?? null;
	if (tx.get("occurrenceRecords", id) === undefined) putDayNote(tx, task.id, day, null);
	dropStaleMoves(tx, { id: task.id, recurrence: null }, ctx);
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
	putSyncNote(tx, taskId, withoutSyncNote);
}

/** Rewrites the note fields of a link that still says the sync owns the task's note. */
export function putSyncNote(tx: Tx, taskId: ID, next: (link: SyncLink) => SyncLink): void {
	const link = tx.get("syncLinks", syncLinkId("task", taskId));
	if (link === undefined || !link.noteBySync) return;
	tx.put("syncLinks", { ...next(link), modifiedAt: tx.now });
}
