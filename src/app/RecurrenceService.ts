import { DomainError, invalidValue } from "../domain/errors";
import { type Clock, type IdGenerator, nowInstant } from "../domain/ports";
import type { ComingDates } from "../domain/recurrence";
import { datesAhead, type MoveMoment } from "../domain/repeat";
import { changeRepeat, completeRepeat, isRepeatingTask, neverRepeat, type RepeatingTask, skipRepeat, startRepeat, stopRepeat } from "../domain/repeatMoves";
import { subtasksOf } from "../domain/tasks";
import { dateSpecWallDate, todayIn } from "../domain/time";
import type { ID, Instant, LocalDate, RepeatEnd, RepeatRule, WeekStart } from "../domain/types";
import type { SettingsPort } from "./ports";
import type { AppStore } from "./store";
import { detachSyncNote } from "./taskNotes";
import { Tx } from "./tx";
import { requireTask } from "./txReads";
import type { WriteResult } from "./writes";

// Repeating tasks: complete, skip, edit and stop the repeat of a task (`Task.repeat`), through the moves of
// domain/repeatMoves.ts. TaskService's create and schedule edit write it too. Every method is one store.run under the
// label it returns, so the Undo notice carries the exact store label.

export const COMPLETE_OCCURRENCE_LABEL = "Complete occurrence";
export const SKIP_OCCURRENCE_LABEL = "Skip occurrence";
export const EDIT_REPEAT_LABEL = "Edit repeat";
export const STOP_REPEATING_LABEL = "Stop repeating";

export interface RecurrenceResult extends WriteResult {
	/** The date this write resolved (complete: the done one; skip); null otherwise. */
	date: LocalDate | null;
	/** The repeat ended with this write (its end reached, or Stop repeating). */
	seriesEnded: boolean;
	/** setRepeat: the task's deadline was cleared, since a repeating task has none. */
	deadlineCleared: boolean;
}

/** The task in a command, refused when it does not repeat. */
function requireRepeating(tx: Tx, id: ID): RepeatingTask {
	const task = requireTask(tx, id);
	if (!isRepeatingTask(task)) invalidValue("This task does not repeat.");
	return task;
}

export class RecurrenceService {
	constructor(
		private readonly store: AppStore,
		private readonly settings: SettingsPort,
		/** For the completed copy a repeating task leaves behind. */
		private readonly ids: IdGenerator,
		private readonly clock: Clock = store.clock,
	) {}

	/** When a command starts a repeat, changes it or goes on to its next date, and the settings it does so with. */
	moment(now: Instant = nowInstant(this.clock)): MoveMoment & { weekStart: WeekStart } {
		const zone = this.settings.zone();
		return { now, today: todayIn(zone, this.clock), zone, weekStart: this.settings.weekStart() };
	}

	private result(label: string, patch: Partial<RecurrenceResult> = {}): RecurrenceResult {
		return { wrote: true, label, date: null, seriesEnded: false, deadlineCleared: false, ...patch };
	}

	/**
	 * The date a repeating task is on is done, with a completed copy of the task, or skipped; the task goes on to the next
	 * one with its subtasks unchecked, or is completed when there is none, its subtasks left as they are. `shown` is the date of the rule the row stands
	 * for (`repeat.start`): once the task went on from it, it is refused, so a stale row never resolves the next date.
	 */
	private moveOnIn(tx: Tx, label: string, taskId: ID, how: "done" | "skipped", shown: LocalDate | undefined): RecurrenceResult {
		const task = requireRepeating(tx, taskId);
		const date = dateSpecWallDate(task.repeat.start);
		if (shown !== undefined && shown !== date) invalidValue("This task is not due on that date.");
		const at = this.moment(tx.now);
		const { task: next, copy } = how === "done" ? completeRepeat(task, this.ids(), at) : { task: skipRepeat(task, at), copy: null };
		if (next.repeat !== null) {
			for (const sub of subtasksOf(tx.all("tasks"), task.id)) {
				if (sub.status !== "open") tx.put("tasks", { ...sub, status: "open", completedAt: null, modifiedAt: tx.now });
			}
		}
		tx.put("tasks", next);
		if (copy !== null) tx.put("tasks", copy);
		return this.result(label, { date, seriesEnded: next.repeat === null });
	}

	/** The body of "Complete occurrence", for TaskService to share. */
	completeIn(tx: Tx, taskId: ID, date?: LocalDate): RecurrenceResult {
		return this.moveOnIn(tx, COMPLETE_OCCURRENCE_LABEL, taskId, "done", date);
	}

	/** `date` (the one the row showed; the one the task is on without it) is done. */
	complete(taskId: ID, date?: LocalDate): Promise<RecurrenceResult> {
		return this.store.run(COMPLETE_OCCURRENCE_LABEL, (tx) => this.completeIn(tx, taskId, date));
	}

	/** `date` (the one the row showed; the one the task is on without it) is skipped and the task goes on. */
	skip(taskId: ID, date?: LocalDate): Promise<RecurrenceResult> {
		return this.store.run(SKIP_OCCURRENCE_LABEL, (tx) => this.skipIn(tx, taskId, date));
	}

	/** `skip` inside the caller's transaction. */
	skipIn(tx: Tx, taskId: ID, date?: LocalDate): RecurrenceResult {
		return this.moveOnIn(tx, SKIP_OCCURRENCE_LABEL, taskId, "skipped", date);
	}

	/**
	 * On a task that does not repeat, `rule` makes it repeat from its scheduled date, else today; a deadline is cleared in
	 * the same write (`startRepeat`). Its note stays with it: TickTick sync has none for repeating tasks, so it lets go of
	 * one it made. A repeating task follows `changeRepeat`: the new rule starts on the date it shows. `end` replaces the
	 * end when given. `rule` null makes it a plain task on the date it is on. A subtask cannot repeat.
	 */
	setRepeat(taskId: ID, rule: RepeatRule | null, end?: RepeatEnd): Promise<RecurrenceResult> {
		return this.store.run(EDIT_REPEAT_LABEL, (tx) => this.setRepeatIn(tx, taskId, rule, end));
	}

	/** The next `n` dates and the last one that the task would have after `setRepeat` with this rule and end, or why that is refused. Writes nothing. */
	datesAfterEdit(taskId: ID, rule: RepeatRule, end: RepeatEnd, n: number): ComingDates | string {
		const tx = new Tx(this.store.state, nowInstant(this.clock));
		try {
			this.setRepeatIn(tx, taskId, rule, end);
		} catch (err) {
			if (err instanceof DomainError) return err.message;
			throw err;
		}
		const task = requireRepeating(tx, taskId);
		return datesAhead(task.repeat, task.scheduled, n, this.moment(tx.now));
	}

	/** `setRepeat` inside the caller's transaction. */
	setRepeatIn(tx: Tx, taskId: ID, rule: RepeatRule | null, end?: RepeatEnd): RecurrenceResult {
		const task = requireTask(tx, taskId);
		if (isRepeatingTask(task)) {
			const next = rule === null ? neverRepeat(task, tx.now) : changeRepeat(task, rule, end, this.moment(tx.now));
			if (next !== task) tx.put("tasks", next);
			return this.result(EDIT_REPEAT_LABEL, { wrote: next !== task });
		}
		if (rule === null) return this.result(EDIT_REPEAT_LABEL, { wrote: false });
		tx.put("tasks", startRepeat(task, rule, end, this.moment(tx.now)));
		detachSyncNote(tx, taskId);
		return this.result(EDIT_REPEAT_LABEL, { deadlineCleared: task.deadline !== null });
	}

	/** The task no longer repeats and is completed. */
	stop(taskId: ID): Promise<RecurrenceResult> {
		return this.store.run(STOP_REPEATING_LABEL, (tx) => {
			tx.put("tasks", stopRepeat(requireRepeating(tx, taskId), tx.now));
			return this.result(STOP_REPEATING_LABEL, { seriesEnded: true });
		});
	}
}
