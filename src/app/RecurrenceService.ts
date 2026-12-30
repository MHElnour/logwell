import { completedDate } from "../domain/completed";
import { DomainError, invalidValue } from "../domain/errors";
import { type Clock, nowInstant } from "../domain/ports";
import {
	SUBTASK_REPEAT_TEXT,
	type ComingDates,
	comingDates,
	completionDay,
	explicitRule,
	indexOccurrenceRecords,
	currentOccurrence,
	dayKindOf,
	effectiveSchedule,
	isOpenOccurrence,
	isSeriesEnded,
	missedBeforeCurrent,
	type MoveChoices,
	moveChoices,
	movesResolver,
	normalizeRepeatRule,
	type OccurrenceContext,
	occurrenceRecordId,
	occurrenceSpec,
	occurrencesBetween,
	ownDayShownFrom,
	reopenedSeries,
	recordsOf,
	recountedRecord,
	repeatEndProblem,
	repeatRuleProblem,
	ruleAt,
	startRecurrence,
	takenProblem,
} from "../domain/recurrence";
import { isActiveSeries, subtasksOf } from "../domain/tasks";
import { sameJson } from "../domain/text";
import { isValidLocalDate, todayIn } from "../domain/time";
import type { DateSpec, ID, LocalDate, OccurrenceRecord, Recurrence, RepeatEnd, RepeatRule, RepeatVersion, Task, WeekStart } from "../domain/types";
import type { SettingsPort } from "./ports";
import type { AppStore } from "./store";
import { dropStaleMoves, noteToShownDay, takeShownNote } from "./taskNotes";
import { Tx } from "./tx";
import { movesIn, recordsOfTask, requireTask } from "./txReads";
import type { WriteResult } from "./writes";

// Repeating tasks. The only writer of occurrence records and,
// with TaskService's create, schedule edit, reopen and duplicate, of `Task.recurrence`. Every method is
// one store.run under the label it returns, so the Undo notice carries the exact store label.

export const COMPLETE_OCCURRENCE_LABEL = "Complete occurrence";
export const SKIP_OCCURRENCE_LABEL = "Skip occurrence";
export const REOPEN_OCCURRENCE_LABEL = "Reopen occurrence";
export const EDIT_REPEAT_LABEL = "Edit repeat";
export const STOP_REPEATING_LABEL = "Stop repeating";
/** The maintenance sweep's label (not undoable, like the Trash purge). */
export const END_REPEAT_LABEL = "End repeat";
/** The label of the sweep that unchecks subtasks left from a missed occurrence (not undoable). */
export const REOPEN_SUBTASKS_LABEL = "Reopen subtasks";

export interface RecurrenceResult extends WriteResult {
	/** The occurrence this write resolved (complete: the done one; skip) or reopened; null otherwise. */
	date: LocalDate | null;
	/** The series ended with this write (its end reached, or Stop repeating). */
	seriesEnded: boolean;
	/** setRepeat: the task's deadline was cleared, since a repeating task has none. */
	deadlineCleared: boolean;
}

/** A repeating task whose repeat still runs (`isActiveSeries`). */
function requireActiveSeries(tx: Tx, id: ID): Task & { recurrence: Recurrence } {
	const task = requireTask(tx, id);
	if (task.recurrence === null) invalidValue("This task does not repeat.");
	if (!isActiveSeries(task)) invalidValue("This repeat has ended.");
	return task;
}

/**
 * Throws InvalidValue when `end` cannot be stored (repeatEndProblem); returns its stored form. `kept`, the end already
 * stored, passes unchanged: a count above 999 from an older file is not refused on the next edit.
 */
export function requireRepeatEnd(end: RepeatEnd, kept?: RepeatEnd): RepeatEnd {
	const stored: RepeatEnd = end.kind === "date" ? { kind: "date", date: end.date } : end.kind === "count" ? { kind: "count", count: end.count } : { kind: "never" };
	if (kept !== undefined && sameJson(stored, kept)) return stored;
	const problem = repeatEndProblem(end);
	if (problem !== null) invalidValue(problem);
	return stored;
}

/**
 * Throws InvalidValue when an end date leaves `series` no occurrence (repeatEndProblem): the sweep would end it at
 * once. A count is checked by requireRepeatEnd.
 */
function requireEndInSeries(end: RepeatEnd, series: Pick<Recurrence, "anchor" | "versions">, weekStart: WeekStart): void {
	if (end.kind !== "date") return;
	const problem = repeatEndProblem(end, series, weekStart);
	if (problem !== null) invalidValue(problem);
}

/**
 * Throws InvalidValue when the rule cannot be stored; returns its stored form. A weekly rule takes
 * `weekStart` (the setting) unless it carries its own.
 */
export function requireRepeatRule(rule: RepeatRule, weekStart: WeekStart): RepeatRule {
	const problem = repeatRuleProblem(rule);
	if (problem !== null) invalidValue(problem);
	return normalizeRepeatRule(rule, weekStart);
}

/** Whether a completed subtask was completed before `day` in the display zone. */
function checkedBefore(sub: Task, day: LocalDate, zone: string): boolean {
	const checkedOn = completedDate(sub, zone);
	return checkedOn !== null && checkedOn < day;
}

/**
 * The versions of a series up to `eff`, with `rule` in force from there: the versions before it keep their dates and
 * times, one on `eff` is replaced. The rule in force on `eff` compared in explicit form ("the anchor's weekday" spelled
 * out) is no change and adds nothing, and an edit back to the rule before `eff` (A → B → A on one day) drops the version
 * on `eff`. With `anyWeekStart` a rule that differs only by its week start is the same.
 */
export function versionsUpTo(rec: Recurrence, eff: LocalDate, rule: RepeatRule, anyWeekStart = false): RepeatVersion[] {
	const explicit = (r: RepeatRule): RepeatRule => normalizeRepeatRule(explicitRule(r, rec.anchor));
	const isSame = (other: RepeatRule): boolean => sameJson(explicit(other), explicit(anyWeekStart ? { ...rule, weekStart: other.weekStart } : rule));
	const before = rec.versions.filter((v) => v.effectiveFrom < eff);
	const previous = before[before.length - 1];
	if (isSame(ruleAt(rec, eff))) return rec.versions.filter((v) => v.effectiveFrom <= eff);
	if (previous !== undefined && isSame(previous.rule)) return before;
	return [...before, { effectiveFrom: eff, rule }];
}

export class RecurrenceService {
	constructor(
		private readonly store: AppStore,
		private readonly settings: SettingsPort,
		private readonly clock: Clock = store.clock,
	) {}

	/** Today in the display zone. */
	today(): LocalDate {
		return todayIn(this.settings.zone(), this.clock);
	}

	private weekStart(): WeekStart {
		return this.settings.weekStart();
	}

	/** What the current occurrence of a series depends on besides its records. A command passes its `tx`, to see the dates it moved itself. */
	context(tx?: Tx): OccurrenceContext {
		return { today: this.today(), zone: this.settings.zone(), weekStart: this.weekStart(), movesOf: tx === undefined ? movesResolver(this.store.state) : movesIn(tx) };
	}

	private result(label: string, patch: Partial<RecurrenceResult> = {}): RecurrenceResult {
		return { wrote: true, label, date: null, seriesEnded: false, deadlineCleared: false, ...patch };
	}

	private reopenSubtasks(tx: Tx, subtasks: readonly Task[]): void {
		for (const sub of subtasks) tx.put("tasks", { ...sub, status: "open", completedAt: null, modifiedAt: tx.now });
	}

	/** Ends the series now: `endedAt` and the task completed. */
	private endSeries(tx: Tx, task: Task & { recurrence: Recurrence }): void {
		tx.put("tasks", {
			...task,
			recurrence: { ...task.recurrence, endedAt: tx.now },
			status: "completed",
			completedAt: tx.now,
			modifiedAt: tx.now,
		});
	}

	/** Ends the series when the records just written reached its end. */
	private endIfReached(tx: Tx, task: Task & { recurrence: Recurrence }): boolean {
		if (!isSeriesEnded(task, recordsOfTask(tx, task.id), this.context(tx))) return false;
		this.endSeries(tx, task);
		return true;
	}

	/**
	 * Resolves one occurrence: `shown`, the date the row or menu showed, else the current one. A missed date can still
	 * be resolved; a date that is resolved already or is not due is refused, so a stale row never resolves another day,
	 * and a series never ends without the date the user picked.
	 * The current occurrence brings the subtasks back unchecked for the next one, in the same write. A missed one
	 * unchecks only those left from a missed day.
	 */
	private resolveIn(tx: Tx, label: string, taskId: ID, status: OccurrenceRecord["status"], shown: LocalDate | undefined): RecurrenceResult {
		const task = requireActiveSeries(tx, taskId);
		const records = recordsOfTask(tx, taskId);
		const ctx = this.context(tx);
		const current = currentOccurrence(task, records, ctx);
		const date = shown ?? current;
		if (date === null) {
			// The end was reached elsewhere (a synced record, an end date passed): record it now.
			this.endSeries(tx, task);
			return this.result(label, { seriesEnded: true });
		}
		if (date !== current) {
			const taken = takenProblem(taskId, date, records);
			if (taken !== null) invalidValue(taken);
			if (!isOpenOccurrence(task, records, date, ctx)) invalidValue("This task is not due on that date.");
		}
		// The current one takes every checked subtask with it; a missed one only those the sweep would uncheck, so what is
		// checked for the current day, or early for the coming one, stays.
		const missed = date === current ? null : missedBeforeCurrent(task, records, ctx);
		const checked = subtasksOf(tx.all("tasks"), taskId).filter(
			(sub) => sub.status !== "open" && (date === current || (missed !== null && checkedBefore(sub, missed, ctx.zone))),
		);
		// The day it was resolved, for a skip too: after completion counts from it. `due` is what it was due, for good.
		const due = occurrenceSpec(task, date, ctx, records);
		const completedOn = completionDay(task.recurrence, date, tx.now, ctx.today);
		tx.put("occurrenceRecords", { taskId, occurrenceDate: date, status, resolvedAt: tx.now, auto: false, completedOn, due });
		this.reopenSubtasks(tx, checked);
		const seriesEnded = this.endIfReached(tx, task);
		return this.result(label, { date, seriesEnded });
	}

	/** The body of "Complete occurrence", for TaskService.complete to share. */
	completeIn(tx: Tx, taskId: ID, date?: LocalDate): RecurrenceResult {
		return this.resolveIn(tx, COMPLETE_OCCURRENCE_LABEL, taskId, "done", date);
	}

	/** `date` (the one the row showed; the current occurrence without it) is done. */
	complete(taskId: ID, date?: LocalDate): Promise<RecurrenceResult> {
		return this.store.run(COMPLETE_OCCURRENCE_LABEL, (tx) => this.completeIn(tx, taskId, date));
	}

	/** `date` (the one the row showed; the current occurrence without it) is skipped and the series advances. */
	skip(taskId: ID, date?: LocalDate): Promise<RecurrenceResult> {
		return this.store.run(SKIP_OCCURRENCE_LABEL, (tx) => this.resolveIn(tx, SKIP_OCCURRENCE_LABEL, taskId, "skipped", date));
	}

	/**
	 * Removes the record of `date`; that date is unresolved again. One before a date that arrived or was resolved gets a
	 * mark on the series (`reopenedSeries`), so it is current again once no newer date is waiting, instead of missed. A date the rule no
	 * longer gives is refused: it could never be current. So is any day of a task that no longer repeats, or was stopped with "Stop repeating": it is history. A series that had ended because its end was reached (count
	 * or date) opens again when the removal makes room.
	 */
	reopen(taskId: ID, date: LocalDate): Promise<RecurrenceResult> {
		return this.store.run(REOPEN_OCCURRENCE_LABEL, (tx) => {
			const task = requireTask(tx, taskId);
			const id = occurrenceRecordId(taskId, date);
			const record = tx.get("occurrenceRecords", id);
			if (record === undefined) throw new DomainError("NotFound", "That occurrence is not done or skipped.");
			const ctx = this.context(tx);
			const next = this.reopened(task, record, recordsOfTask(tx, taskId), ctx);
			if (typeof next === "string") invalidValue(next);
			tx.remove("occurrenceRecords", id);
			if (task.recurrence?.endedAt !== null && !isSeriesEnded({ ...task, recurrence: next }, recordsOfTask(tx, taskId), ctx)) {
				tx.put("tasks", { ...task, recurrence: next, status: "open", completedAt: null, modifiedAt: tx.now });
			} else if (task.recurrence?.endedAt === null && next.reopened !== task.recurrence.reopened) {
				tx.put("tasks", { ...task, recurrence: next, modifiedAt: tx.now });
			}
			return this.result(REOPEN_OCCURRENCE_LABEL, { date });
		});
	}

	/** Whether `reopen` would take `date` back, for the checkbox and the menu of a done day. */
	canReopen(taskId: ID, date: LocalDate): boolean {
		const { tasks, occurrenceRecords } = this.store.state;
		const task = tasks.get(taskId);
		const record = occurrenceRecords.get(occurrenceRecordId(taskId, date));
		if (task === undefined || record === undefined) return false;
		return typeof this.reopened(task, record, recordsOf(occurrenceRecords, taskId), this.context()) !== "string";
	}

	/** Whether `date` can move to `to`, alone or, the current one, with every later one: `TaskPatch.occurrence` asks the same again as it writes. */
	moveChoices(taskId: ID, date: LocalDate, to: DateSpec): MoveChoices {
		const { tasks, occurrenceRecords } = this.store.state;
		return moveChoices(tasks.get(taskId), recordsOf(occurrenceRecords, taskId), date, to, this.context());
	}

	/** The running series once the date of `record` is open again, or why it cannot be reopened. */
	private reopened(task: Task, record: OccurrenceRecord, records: readonly OccurrenceRecord[], ctx: OccurrenceContext): Recurrence | string {
		const date = record.occurrenceDate;
		const rec = task.recurrence;
		if (rec === null) return "This task no longer repeats, so its done days cannot be reopened.";
		if (rec.endedAt !== null && !isSeriesEnded({ ...task, recurrence: { ...rec, endedAt: null } }, records, ctx)) return "This repeat was stopped. Reopen the task to change its done days.";
		// A record before the series' start that no longer counts (a fixed series never generates the
		// date; after completion ignores records resolved before a move) is history: reopening it would
		// only delete it. An after-completion record done early before the anchor still counts.
		if (date < rec.anchor) {
			const fixed = !rec.versions[0]!.rule.afterCompletion;
			const beforeMove = rec.anchoredAt !== undefined && record.resolvedAt <= rec.anchoredAt;
			if (fixed || beforeMove) return "That occurrence is before the series' start date.";
		}
		const { afterCompletion } = ruleAt(rec, date);
		if (!afterCompletion && occurrencesBetween(rec, date, date, ctx.weekStart).length === 0) return "This task no longer repeats on that date.";
		// Without its record a fixed date must be open work again: a count already used up by other days leaves it no place,
		// and reopening it would only delete the record. In a repeat that counts from completion an older record may go: the
		// next date counts from the latest one and does not move.
		const left = records.filter((r) => r.occurrenceDate !== date);
		const next: Recurrence = { ...reopenedSeries({ ...task, recurrence: rec }, left, date, ctx), endedAt: null };
		const isOpenAgain = afterCompletion || dayKindOf({ ...task, recurrence: next, status: "open", completedAt: null }, left, date, ctx, undefined) !== null;
		return isOpenAgain ? next : "The repeat has moved on, so this day cannot be reopened.";
	}

	/**
	 * On a task that does not repeat, `rule` makes it repeat: the anchor is its
	 * scheduled date, else `from`, else today; `scheduled` becomes null and a deadline is cleared in the
	 * same write. On a repeating task, `rule` adds a version from `from` (default the date it shows today, never before
	 * the anchor): a version on the same date is replaced and later ones are dropped, past records stay.
	 * With a new rule the coming dates from then on lose their moves; the current one, a missed one the rule still gives and
	 * a done or skipped one keep theirs. Changed to count from completion it counts from the day in the zone of its time
	 * (`recountedRecord`).
	 * `end` replaces the end when given; an ended series opens again unless its end is still reached.
	 * `rule` null turns a repeating task into a plain one scheduled at its current occurrence (records kept).
	 * The task's note goes to the day a new series shows, and that of the shown day back to a plain task (a done or
	 * skipped day keeps it too); an edit of a series moves no note.
	 * A subtask cannot repeat.
	 */
	setRepeat(taskId: ID, rule: RepeatRule | null, from?: LocalDate, end?: RepeatEnd): Promise<RecurrenceResult> {
		return this.store.run(EDIT_REPEAT_LABEL, (tx) => this.setRepeatIn(tx, taskId, rule, from, end));
	}

	/** The next `n` dates and the last one that the series would have after `setRepeat` with this rule and end, or why that is refused. Writes nothing. */
	datesAfterEdit(taskId: ID, rule: RepeatRule, end: RepeatEnd, n: number): ComingDates | string {
		const tx = new Tx(this.store.state, nowInstant(this.clock));
		try {
			this.setRepeatIn(tx, taskId, rule, undefined, end);
		} catch (err) {
			if (err instanceof DomainError) return err.message;
			throw err;
		}
		const task = requireTask(tx, taskId);
		return task.recurrence === null ? { dates: [], last: null } : comingDates({ id: taskId, recurrence: task.recurrence }, recordsOfTask(tx, taskId), n, this.context(tx), tx.now);
	}

	/** The body of "Edit repeat". */
	private setRepeatIn(tx: Tx, taskId: ID, rule: RepeatRule | null, from: LocalDate | undefined, end: RepeatEnd | undefined): RecurrenceResult {
		const task = requireTask(tx, taskId);
		if (from !== undefined && !isValidLocalDate(from)) invalidValue("The start date is not valid.");
		const rec = task.recurrence;
		const today = this.today();
		const problem = rule === null ? null : repeatRuleProblem(rule);
		if (problem !== null) invalidValue(problem);
		// "From today" is from the date the new rule shows today: its time may be in another zone.
		const requested = from ?? (rule === null ? today : ownDayShownFrom(rule, today, this.settings.zone()));
		const eff = rec === null || requested > rec.anchor ? requested : rec.anchor;
		// An edited weekly rule keeps the week start of the rule it replaces (the editor does not
		// carry it), so "Done" with no change after a settings change moves nothing; a new series takes
		// the setting.
		const weekStart = rule?.weekStart ?? (rec === null ? undefined : ruleAt(rec, eff).weekStart) ?? this.weekStart();
		const stored = rule === null ? null : normalizeRepeatRule(rule, weekStart);
		const storedEnd = end === undefined ? undefined : requireRepeatEnd(end, rec?.end);
		if (stored !== null && task.parentId !== null) invalidValue(SUBTASK_REPEAT_TEXT);
		if (rec === null) {
			if (stored === null) return this.result(EDIT_REPEAT_LABEL, { wrote: false });
			const started = startRecurrence(task.scheduled, stored, storedEnd, from ?? today, this.settings.zone(), this.weekStart()).recurrence;
			requireEndInSeries(started.end, started, this.weekStart());
			// Records from an earlier time the task repeated are history: after completion starts afresh
			// (anchoredAt) and a count end counts from now (countFrom).
			const recurrence = recordsOfTask(tx, taskId).length > 0 ? { ...started, anchoredAt: tx.now, countFrom: tx.now } : started;
			const next: Task = { ...task, recurrence, scheduled: null, deadline: null, status: "open", completedAt: null, modifiedAt: tx.now };
			tx.put("tasks", noteToShownDay(tx, next, this.context(tx)));
			return this.result(EDIT_REPEAT_LABEL, { deadlineCleared: task.deadline !== null });
		}
		const records = recordsOfTask(tx, taskId);
		if (stored === null) {
			const ctx = this.context(tx);
			const scheduled = effectiveSchedule(task, records, ctx);
			tx.put("tasks", { ...task, recurrence: null, scheduled, descriptionNote: takeShownNote(tx, task, ctx), modifiedAt: tx.now });
			return this.result(EDIT_REPEAT_LABEL);
		}
		// The editor's rule carries no week start, so the picker's copy of a rule is no change: an end-only edit changes
		// only the end.
		const versions = versionsUpTo(rec, eff, stored, rule?.weekStart === undefined);
		// The end (new or kept) must leave the series a first date under the new rule; one its records reached ends it below.
		requireEndInSeries(storedEnd ?? rec.end, { anchor: rec.anchor, versions }, this.weekStart());
		let next: Recurrence = { ...rec, versions, end: storedEnd ?? rec.end, endedAt: null };
		const ended = isSeriesEnded({ ...task, recurrence: next }, records, this.context(tx));
		if (ended) next = { ...next, endedAt: rec.endedAt ?? tx.now };
		if (sameJson(next, rec) && (ended || task.status === "open")) return this.result(EDIT_REPEAT_LABEL, { wrote: false });
		tx.put("tasks", {
			...task,
			recurrence: next,
			status: ended ? "completed" : "open",
			completedAt: ended ? (task.completedAt ?? tx.now) : null,
			modifiedAt: tx.now,
		});
		const recounted = recountedRecord(rec, next, records);
		if (recounted !== null) tx.put("occurrenceRecords", recounted);
		// Only a changed rule puts moved dates back. The old series is read as open: a stopped one still has its current date.
		if (!sameJson(versions, rec.versions)) {
			const before: Task = { ...task, status: "open", recurrence: { ...rec, endedAt: null } };
			dropStaleMoves(tx, { ...task, recurrence: next }, this.context(tx), { before, from: eff });
		}
		return this.result(EDIT_REPEAT_LABEL, { seriesEnded: ended && rec.endedAt === null });
	}

	/** Open repeating tasks whose series the engine sees as ended (`endedAt` still null). */
	private exhausted(tasks: Iterable<Task>, records: ReadonlyMap<string, OccurrenceRecord>): (Task & { recurrence: Recurrence })[] {
		const index = indexOccurrenceRecords(records);
		const ctx = this.context();
		const out: (Task & { recurrence: Recurrence })[] = [];
		for (const t of tasks) {
			if (isActiveSeries(t) && isSeriesEnded(t, index.get(t.id) ?? [], ctx)) out.push(t);
		}
		return out;
	}

	/**
	 * Maintenance (on open and hourly, with the Trash purge): ends every open series that has no occurrence
	 * left, as its last write would have (`endedAt`, completed): all dates up to `end.date` resolved, a count
	 * reached by synced or imported records, or a series moved past its end date. A last occurrence still
	 * unresolved keeps the series open (overdue), so it can be completed. One run, not undoable; nothing is
	 * written when nothing is exhausted. Returns how many series it ended.
	 */
	endExhaustedSeries(): Promise<number> {
		const state = this.store.state;
		if (this.store.readOnlyState !== null || this.exhausted(state.tasks.values(), state.occurrenceRecords).length === 0) return Promise.resolve(0);
		return this.store.run(
			END_REPEAT_LABEL,
			(tx) => {
				const ended = this.exhausted(tx.all("tasks"), tx.map("occurrenceRecords"));
				for (const t of ended) this.endSeries(tx, t);
				return ended.length;
			},
			{ undoable: false },
		);
	}

	/** Checked subtasks left from a missed occurrence: checked before the day the current one took over. */
	private checkedForMissed(tasks: ReadonlyMap<ID, Task>, records: ReadonlyMap<string, OccurrenceRecord>): Task[] {
		const index = indexOccurrenceRecords(records);
		const ctx = this.context();
		const days = new Map<ID, LocalDate | null>();
		const out: Task[] = [];
		for (const sub of tasks.values()) {
			if (sub.parentId === null || sub.status === "open") continue;
			const parent = tasks.get(sub.parentId);
			if (parent === undefined || !isActiveSeries(parent)) continue;
			let day = days.get(parent.id);
			if (day === undefined) {
				day = missedBeforeCurrent(parent, index.get(parent.id) ?? [], ctx);
				days.set(parent.id, day);
			}
			if (day !== null && checkedBefore(sub, day, ctx.zone)) out.push(sub);
		}
		return out;
	}

	/**
	 * Maintenance, with `endExhaustedSeries`: a missed occurrence writes nothing when the next one arrives, so the
	 * subtasks checked for it are unchecked here. One run, not undoable; nothing is written when there are none.
	 * Returns how many subtasks it reopened.
	 */
	reopenMissedSubtasks(): Promise<number> {
		const state = this.store.state;
		if (this.store.readOnlyState !== null || this.checkedForMissed(state.tasks, state.occurrenceRecords).length === 0) return Promise.resolve(0);
		return this.store.run(
			REOPEN_SUBTASKS_LABEL,
			(tx) => {
				const subtasks = this.checkedForMissed(tx.map("tasks"), tx.map("occurrenceRecords"));
				this.reopenSubtasks(tx, subtasks);
				return subtasks.length;
			},
			{ undoable: false },
		);
	}

	/** Ends the series now: the task is completed with its history kept. */
	stop(taskId: ID): Promise<RecurrenceResult> {
		return this.store.run(STOP_REPEATING_LABEL, (tx) => {
			const task = requireTask(tx, taskId);
			if (task.recurrence === null) invalidValue("This task does not repeat.");
			if (task.recurrence.endedAt !== null) return this.result(STOP_REPEATING_LABEL, { wrote: false });
			this.endSeries(tx, task as Task & { recurrence: Recurrence });
			return this.result(STOP_REPEATING_LABEL, { seriesEnded: true });
		});
	}
}
