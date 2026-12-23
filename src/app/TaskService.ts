import { DomainError, invalidValue } from "../domain/errors";
import type { IdGenerator } from "../domain/ports";
import { keyAfter, keyBetween, rekeyOrder } from "../domain/sortKey";
import { basenameOf, sanitizeNoteName } from "../domain/notes";
import { assertCanBecomeSubtask, canBeParentOf, compareTasksBySortKey, isActiveSeries, isOpen, isSectionOf, requireDuration, requireTitle, subtasksOf } from "../domain/tasks";
import { currentOccurrence, hasRuleTime, indexOccurrenceRecords, isSeriesEnded, moveChoices, movedRule, type MoveScope, noteDayOf, noteResolver, occurrenceDay, occurrenceRecordId, occurrencesBetween, occurrenceSpec, type OccurrenceContext, previousDateOf, type ProjectedKind, dayKindOf, REPEAT_ENDED_TEXT, restartedSeries, ruleAt, ruleSpec, startRecurrence, versionAt, withoutStaleReopened } from "../domain/recurrence";
import { type WallTimeWarning, addDays, dateSpecWallDate, instantFromNow, isValidDateSpec, moveSameMoment, resolveWallTime, sameDateSpec, todayIn, wallClockOf } from "../domain/time";
import {
	type DateSpec,
	type DescriptionNote,
	type ID,
	INBOX_ID,
	type LocalDate,
	type OccurrenceRecord,
	type Priority,
	type Recurrence,
	type RepeatEnd,
	type RepeatRule,
	type Task,
	type TrashEntry,
	isPriority,
} from "../domain/types";
import type { NotePort, SettingsPort } from "./ports";
import { COMPLETE_OCCURRENCE_LABEL, RecurrenceService, requireEndInSeries, requireRepeatEnd, requireRepeatRule, versionsUpTo } from "./RecurrenceService";
import { recordsOfTask, requireTask } from "./txReads";
import { TRASH_RETENTION_DAYS } from "./settings";
import { TagService } from "./CategoryService";
import { TaskIndex } from "./taskIndex";
import { detachSyncNote, noteToShownDay, putDayNote, putMove, takeShownNote } from "./taskNotes";
import { markGoneTaskLink } from "./tickTickLink";
import type { AppStore } from "./store";
import type { Tx } from "./tx";

// Task commands: tasks, subtasks, description notes and Trash. Every method runs one
// transaction through the store's command queue.

export interface TaskInput {
	title: string;
	categoryId?: ID | null;
	parentId?: ID | null;
	/** The section in the list; a subtask takes its parent's. Must belong to the task's list. */
	sectionId?: ID | null;
	tagKeys?: string[];
	/** Raw names of tags to create in the same transaction if missing. */
	newTags?: string[];
	scheduled?: DateSpec | null;
	deadline?: DateSpec | null;
	plannedDurationMin?: number | null;
	urgent?: boolean;
	important?: boolean;
	/** Defaults to 0 (none). */
	priority?: Priority;
	notePath?: string | null;
	/**
	 * Create the task repeating, in one write (Quick Add). The anchor is the date of `scheduled`, else
	 * today (a weekly rule with picked weekdays: the first of them on or after it, `seriesAnchor`); `scheduled` is then
	 * stored as null. Not with `deadline` or `parentId` (InvalidValue).
	 */
	repeat?: { rule: RepeatRule; end?: RepeatEnd } | null;
}

export interface TaskPatch {
	title?: string;
	categoryId?: ID;
	/** A section of the task's (new) list, or null for "No section". Top-level tasks only. */
	sectionId?: ID | null;
	tagKeys?: string[];
	scheduled?: DateSpec | null;
	/**
	 * With `scheduled`, of a repeating task: the date that moves there, alone or with every later one. Refused with the
	 * reason `RecurrenceService.moveChoices` gives. Without it `scheduled` moves the current date and every later one.
	 */
	occurrence?: { date: LocalDate; scope: MoveScope };
	deadline?: DateSpec | null;
	plannedDurationMin?: number | null;
	urgent?: boolean;
	important?: boolean;
	/** A drop between priority groups sets it together with the position (`place`). */
	priority?: Priority;
}

export interface TaskResult {
	task: Task;
	/** DST adjustments applied to entered times. */
	warnings: WallTimeWarning[];
	/** `update` only: false when the patch resolved to the current values and nothing (no undo entry) was written. */
	changed?: boolean;
	/**
	 * Set by `update` and `place` when a schedule edit moved a repeating task, not only one date of it. `date` is the
	 * day, in the display zone, of the series' current occurrence after the write; `endCleared` when its end date lay before the new date
	 * and was removed.
	 */
	reanchored?: { date: LocalDate; endCleared: boolean };
}

/** The store labels of task commands a view names in its Undo notice (each notice carries its write's label). */
export const COMPLETE_TASK_LABEL = "Complete task";
export const REOPEN_TASK_LABEL = "Reopen task";
export const EDIT_TASK_LABEL = "Edit task";
export const MOVE_TASK_LABEL = "Move task";
export const DUPLICATE_TASK_LABEL = "Duplicate task";
export const DELETE_TASK_LABEL = "Delete task";
export const LINK_NOTE_LABEL = "Link note";
export const UNLINK_NOTE_LABEL = "Unlink note";

export type CompleteResult =
	| {
			kind: "done";
			completed: number;
			/** The store label: "Complete task", or "Complete occurrence" for a repeating task. */
			label: string;
			/** Completing this occurrence ended its series. */
			seriesEnded?: boolean;
	  }
	| { kind: "needs-confirmation"; openSubtasks: number };

export const DST_WARNING_TEXT: Record<WallTimeWarning, string> = {
	"dst-gap": "Adjusted for daylight saving",
	"dst-ambiguous": "Ambiguous time; using first occurrence",
};

/** Another task that links the same note; `day` is its newest day that does when it repeats, else null. */
export interface NoteLink {
	task: Task;
	day: LocalDate | null;
}

/** What a date change does to a repeating task: its changed fields, and whether a move of single dates was written or cleared. */
interface MovedFields {
	fields: Partial<Task>;
	moved: boolean;
	reanchored: TaskResult["reanchored"];
}

/** Validates a date and resolves DST for timed values. */
function normalizeSpec(spec: DateSpec | null, warnings: WallTimeWarning[]): DateSpec | null {
	if (spec === null) return null;
	if (!isValidDateSpec(spec)) throw new DomainError("InvalidValue", "The date is not valid.");
	if (spec.kind === "date") return { kind: "date", date: spec.date };
	const resolved = resolveWallTime(spec.local, spec.tz);
	if (resolved.warning !== null) warnings.push(resolved.warning);
	return { kind: "datetime", local: resolved.local, tz: spec.tz };
}

function requirePriority(value: unknown): Priority {
	if (!isPriority(value)) throw new DomainError("InvalidValue", "Priority must be none, high, medium or low.");
	return value;
}

function requireTags(tx: Tx, keys: string[]): string[] {
	const unique = [...new Set(keys)];
	for (const k of unique) {
		// Tags are created explicitly; a command never creates one silently.
		if (tx.get("tags", k) === undefined) throw new DomainError("NotFound", `The tag "${k}" does not exist.`);
	}
	return unique;
}

function requireCategory(tx: Tx, id: ID): void {
	if (tx.get("categories", id) === undefined) throw new DomainError("NotFound", "The list no longer exists.");
}

/** The section must exist and belong to the list `categoryId`. */
function requireSectionIn(tx: Tx, sectionId: ID, categoryId: ID): void {
	const section = tx.get("sections", sectionId);
	if (section === undefined) throw new DomainError("NotFound", "The section no longer exists.");
	if (!isSectionOf(section, categoryId)) throw new DomainError("InvalidValue", "That section belongs to another list.");
}

const NO_DEADLINE = "A repeating task has no deadline.";

/**
 * The series of a repeating task whose `date` moves to `spec` with every later one, whose time and zone follow the spec (a
 * date-only spec makes them all-day); `scheduled` stays null. The day and time the date has anyway change nothing.
 *
 * - The same day at another time: the new time applies from that date on, in the later versions too; the start and the
 *   dates before it stay.
 * - Another day of a series that has dates before it (`isNamed`): a version that starts the repeat anew on the new day, in
 *   force from the earlier of the two days. The dates before keep their rule and time.
 * - Else the series starts again on the new day: its first date, a rule that counts from completion, or a change that does
 *   not name the date (`isNamed` false; `date` is then the current one, and a new time shows at once when that is still to
 *   come). After completion counts from the picked day (`anchoredAt`), not from records resolved before the move. The days
 *   already done keep their time: the versions they were done under stay, though they give no dates any more.
 *
 * The versions after both days stay when the change does not name the date; "all later dates" include theirs. A move does
 * not restart a count end (only `countFrom` does). When the moved series would have no occurrence left before its end (a
 * date or count), the end is removed in the same write; otherwise the hourly sweep would complete it with no Undo.
 * Reopened dates the moved series does not give are dropped.
 */
function rescheduledSeries(
	task: Task & { recurrence: Recurrence },
	spec: DateSpec,
	now: string,
	date: LocalDate | null,
	isNamed: boolean,
	records: readonly OccurrenceRecord[],
	ctx: OccurrenceContext,
): Recurrence {
	const rec = task.recurrence;
	const target = dateSpecWallDate(spec);
	if (date === target && hasRuleTime(ruleAt(rec, date), spec)) return rec;
	const timed = (r: RepeatRule): RepeatRule =>
		spec.kind === "datetime" ? { ...r, time: wallClockOf(spec.local), tz: spec.tz } : { ...r, time: null, tz: null };
	// The date takes its own rule along, also to an earlier day. Every later date goes with a named one, so no later version stays.
	const end = date !== null && (isNamed || date > target) ? date : target;
	const base = ruleAt(rec, end);
	const previous = previousDateOf(task, records, date ?? target, ctx);
	if (date === target && !base.afterCompletion) {
		const start = isNamed && previous !== null && previous >= ctx.today ? addDays(previous, 1) : ctx.today;
		const from = date < start ? date : start;
		const eff = from > rec.anchor ? from : rec.anchor;
		const later = rec.versions.filter((v) => v.effectiveFrom > eff).map((v) => ({ ...v, rule: timed(v.rule) }));
		return { ...rec, versions: [...versionsUpTo(rec, eff, timed(ruleAt(rec, eff))), ...later] };
	}
	const rule = timed(movedRule(base, date, target));
	const split = date !== null && date < target ? date : target;
	let next: Recurrence;
	if (isNamed && previous !== null && split > rec.anchor && !base.afterCompletion) {
		const versions = [...rec.versions.filter((v) => v.effectiveFrom < split), { effectiveFrom: split, anchor: target, rule }];
		next = { ...rec, versions };
		// A date done ahead of time that the new rule does not give is history: it must not hide the new dates.
		const isGone = (d: LocalDate) => d >= split && occurrencesBetween(next, d, d, ctx.weekStart).length === 0;
		if (records.some((r) => isGone(r.occurrenceDate))) next = { ...next, anchoredAt: now };
	} else {
		// A repeat that counts from completion can come back to a day before the new one, but not to a resolved one.
		const eff = rule.afterCompletion && previous !== null && previous < target ? addDays(previous, 1) : target;
		const done = records.map((r) => r.occurrenceDate).filter((d) => d < eff);
		const past = rec.versions.flatMap((v) => {
			const first = done.find((d) => versionAt(rec, d) === v);
			return first === undefined ? [] : [{ ...v, effectiveFrom: v.effectiveFrom < eff ? v.effectiveFrom : first }];
		});
		const later = isNamed ? [] : rec.versions.filter((v) => v.effectiveFrom > end);
		next = { ...rec, anchor: target, versions: [...past, { effectiveFrom: eff, rule }, ...later], anchoredAt: now };
	}
	const moved = withoutStaleReopened(next, ctx.weekStart);
	if (moved.end.kind !== "never" && isSeriesEnded({ ...task, recurrence: { ...moved, endedAt: null } }, records, ctx)) return { ...moved, end: { kind: "never" } };
	return moved;
}

/**
 * Purging tasks for good removes their occurrence records and the note links of their days too (a task that stopped
 * repeating keeps both until then). A live task with the same id keeps them: only a hand-edited file has both.
 */
function removeRecordsOf(tx: Tx, tasks: readonly Task[]): void {
	const ids = new Set(tasks.filter((t) => tx.get("tasks", t.id) === undefined).map((t) => t.id));
	if (ids.size === 0) return;
	for (const c of ["occurrenceRecords", "occurrenceOverrides"] as const) {
		for (const r of tx.all(c)) if (ids.has(r.taskId)) tx.remove(c, occurrenceRecordId(r.taskId, r.occurrenceDate));
	}
}

/**
 * A purged task that is linked to TickTick keeps its link, marked `pendingDelete`, so the next
 * sync deletes the TickTick copy. Written in the purge's own command; the sync removes the link.
 */
function markPurgedLinks(tx: Tx, tasks: readonly Task[]): void {
	for (const t of tasks) markGoneTaskLink(tx, t.id);
}

/** What a purge does to the tasks it removes for good: their occurrence records and day notes go, a TickTick link is marked for deletion. */
function forgetTasks(tx: Tx, tasks: readonly Task[]): void {
	removeRecordsOf(tx, tasks);
	markPurgedLinks(tx, tasks);
}

export class TaskService {
	/** Which tasks can be in each Tasks view and the open-task counts (the views, the sidebar and the TickTick sync read it; the synced-list cap checks it). */
	readonly lists: TaskIndex;

	constructor(
		private readonly store: AppStore,
		private readonly ids: IdGenerator,
		private readonly settings: SettingsPort,
		private readonly notes: NotePort,
		/** Completing a repeating task completes its occurrence. */
		readonly recurrence: RecurrenceService = new RecurrenceService(store, settings),
	) {
		this.lists = new TaskIndex(store);
	}

	private nextSortKey(tx: Tx, categoryId: ID, parentId: ID | null): string {
		const keys: string[] = [];
		for (const t of tx.all("tasks")) if (t.categoryId === categoryId && t.parentId === parentId) keys.push(t.sortKey);
		return keyAfter(keys);
	}

	/** A title alone creates a task in Inbox. No file is created. */
	create(input: TaskInput): Promise<TaskResult> {
		return this.runCapped("Create task", (tx) => this.createIn(tx, input));
	}

	/**
	 * A command that may add open tasks to a list: refused when that list is synced with TickTick and would pass 999
	 * open tasks. The `*In` methods are not checked: the sync writes through them, and a pull is never
	 * refused (TickTick enforces its own limit).
	 */
	private runCapped<T>(label: string, fn: (tx: Tx) => T): Promise<T> {
		return this.store.run(label, (tx) => {
			const result = fn(tx);
			this.lists.assertSyncedRoom(tx);
			return result;
		});
	}

	/**
	 * `create` inside the caller's transaction (the TickTick sync writes many tasks as one command).
	 * `sortKey` replaces the end-of-list key, for callers that place many tasks at once.
	 */
	createIn(tx: Tx, input: TaskInput, sortKey?: string): TaskResult {
		const warnings: WallTimeWarning[] = [];
		const title = requireTitle(input.title);
		let categoryId = input.categoryId ?? INBOX_ID;
		const parentId = input.parentId ?? null;
		let sectionId: ID | null = input.sectionId ?? null;
		if (parentId !== null) {
			const parent = requireTask(tx, parentId);
			if (!canBeParentOf(parent)) throw new DomainError("SubtaskDepth", "Only one subtask level is supported.");
			// A subtask always shares its parent's category.
			categoryId = parent.categoryId;
			// And its section.
			sectionId = parent.sectionId;
		}
		requireCategory(tx, categoryId);
		if (sectionId !== null) requireSectionIn(tx, sectionId, categoryId);
		const tagKeys = [...(input.tagKeys ?? [])];
		for (const raw of input.newTags ?? []) tagKeys.push(TagService.createIn(tx, raw).key);
		let scheduled = normalizeSpec(input.scheduled ?? null, warnings);
		const deadline = normalizeSpec(input.deadline ?? null, warnings);
		let recurrence: Recurrence | null = null;
		if (input.repeat !== undefined && input.repeat !== null) {
			// Quick Add creates a repeating task in one write; its date becomes the anchor.
			if (parentId !== null) throw new DomainError("InvalidValue", "A subtask cannot repeat.");
			if (deadline !== null) throw new DomainError("InvalidValue", NO_DEADLINE);
			const rule = requireRepeatRule(input.repeat.rule, this.settings.weekStart());
			const end = input.repeat.end === undefined ? undefined : requireRepeatEnd(input.repeat.end);
			const zone = this.settings.zone();
			recurrence = startRecurrence(scheduled, rule, end, todayIn(zone, this.store.clock), zone, this.settings.weekStart()).recurrence;
			// An end before the first date would let the hourly sweep end the task just created: an end that leaves no date is refused.
			requireEndInSeries(recurrence.end, recurrence, this.settings.weekStart());
			scheduled = null;
		}
		const created: Task = {
			id: this.ids(),
			title,
			descriptionNote: input.notePath ? { path: input.notePath, linkedAt: tx.now } : null,
			categoryId,
			tagKeys: requireTags(tx, tagKeys),
			parentId,
			sectionId,
			scheduled,
			deadline,
			plannedDurationMin: requireDuration(input.plannedDurationMin ?? null),
			urgent: input.urgent ?? false,
			important: input.important ?? false,
			priority: requirePriority(input.priority ?? 0),
			status: "open",
			completedAt: null,
			recurrence,
			sortKey: sortKey ?? this.nextSortKey(tx, categoryId, parentId),
			createdAt: tx.now,
			modifiedAt: tx.now,
		};
		const task = recurrence === null ? created : noteToShownDay(tx, created, this.recurrence.context(tx));
		tx.put("tasks", task);
		return { task, warnings };
	}

	/**
	 * Applies `patch` to the task `id` in `tx` (subtasks follow a category move) and returns the new record, not yet put.
	 * `moved`: a date moved, which is an edit of the task that its record does not show; it is put all the same.
	 */
	private patched(
		tx: Tx,
		id: ID,
		patch: TaskPatch,
		warnings: WallTimeWarning[],
	): { current: Task; next: Task; moved: boolean; reanchored?: TaskResult["reanchored"] } {
		const current = requireTask(tx, id);
		const next: Task = { ...current };
		let reanchored: TaskResult["reanchored"];
		let moved = false;
		if (patch.title !== undefined) next.title = requireTitle(patch.title);
		if (patch.tagKeys !== undefined) next.tagKeys = requireTags(tx, patch.tagKeys);
		if (patch.scheduled !== undefined) {
			const spec = normalizeSpec(patch.scheduled, warnings);
			// The schedule of a repeating task is its series.
			if (current.recurrence !== null) {
				const before = { ...current, recurrence: current.recurrence };
				const done = spec === null && patch.occurrence === undefined ? this.unrepeatedIn(tx, before) : this.movedIn(tx, before, spec, patch);
				Object.assign(next, done.fields);
				({ moved, reanchored } = done);
			} else if (patch.occurrence !== undefined) invalidValue("This task does not repeat.");
			else next.scheduled = spec;
		}
		if (patch.deadline !== undefined) {
			next.deadline = normalizeSpec(patch.deadline, warnings);
			if (next.deadline !== null && next.recurrence !== null) throw new DomainError("InvalidValue", NO_DEADLINE);
		}
		if (patch.plannedDurationMin !== undefined) next.plannedDurationMin = requireDuration(patch.plannedDurationMin);
		if (patch.urgent !== undefined) next.urgent = patch.urgent;
		if (patch.important !== undefined) next.important = patch.important;
		if (patch.priority !== undefined) next.priority = requirePriority(patch.priority);
		if (patch.categoryId !== undefined && patch.categoryId !== current.categoryId) {
			if (current.parentId !== null) {
				throw new DomainError("SubtaskCategory", "A subtask always stays in its parent's list.");
			}
			requireCategory(tx, patch.categoryId);
			next.categoryId = patch.categoryId;
			next.sortKey = this.nextSortKey(tx, patch.categoryId, null);
			// A move to another list clears the section (a section given in the same patch is applied below).
			next.sectionId = null;
		}
		if (patch.sectionId !== undefined && patch.sectionId !== next.sectionId) {
			if (current.parentId !== null) {
				throw new DomainError("InvalidValue", "A subtask always stays in its parent's section.");
			}
			if (patch.sectionId !== null) requireSectionIn(tx, patch.sectionId, next.categoryId);
			next.sectionId = patch.sectionId;
		}
		if (current.parentId === null && (next.categoryId !== current.categoryId || next.sectionId !== current.sectionId)) {
			// Subtasks follow their parent's list and section in the same write.
			for (const sub of subtasksOf(tx.all("tasks"), id)) {
				tx.put("tasks", { ...sub, categoryId: next.categoryId, sectionId: next.sectionId, modifiedAt: tx.now });
			}
		}
		return { current, next, moved, reanchored };
	}

	/** The fields of a repeating task whose date is cleared: a plain task without a date, with the note of the day it showed. */
	private unrepeatedIn(tx: Tx, task: Task): MovedFields {
		return { fields: { recurrence: null, descriptionNote: takeShownNote(tx, task, this.recurrence.context(tx)) }, moved: false, reanchored: undefined };
	}

	/**
	 * Moves a date of a repeating task to `spec`: the one `patch.occurrence` names, alone or with every later one, else the
	 * current one with every later one. A date moved alone keeps the repeat as it is; its own day and time again clear the
	 * move. Moved with the later ones, the date and the day it lands on lose an earlier move of their own.
	 */
	private movedIn(tx: Tx, task: Task & { recurrence: Recurrence }, spec: DateSpec | null, { occurrence, scheduled }: TaskPatch): MovedFields {
		if (spec === null) return invalidValue("The date is not valid.");
		const rec = task.recurrence;
		const records = recordsOfTask(tx, task.id);
		const ctx = this.recurrence.context(tx);
		if (occurrence !== undefined) {
			const { date, scope } = occurrence;
			const problem = moveChoices(task, records, date, spec, ctx)[scope];
			if (problem !== null) return invalidValue(problem);
			if (scope === "only") {
				// As typed too: a time the clock skips that day was adjusted, but is still the date's own.
				const own = ruleSpec(rec, date);
				const isOwn = moveSameMoment(own, spec, ctx.zone) || sameDateSpec(own, scheduled ?? null);
				return { fields: {}, moved: putMove(tx, task.id, date, isOwn ? null : spec), reanchored: undefined };
			}
		} else if (!isActiveSeries(task)) {
			return invalidValue(REPEAT_ENDED_TEXT);
		}
		const due = currentOccurrence(task, records, ctx);
		const isShown = occurrence === undefined && due !== null && sameDateSpec(occurrenceSpec(task, due, ctx), spec);
		if (isShown) return { fields: {}, moved: false, reanchored: undefined };
		const date = occurrence?.date ?? due;
		let moved = false;
		// A day already done or skipped stays on the day it was moved to.
		const isResolved = (d: LocalDate) => records.some((r) => r.occurrenceDate === d);
		for (const d of [date, dateSpecWallDate(spec)]) if (d !== null && !isResolved(d) && putMove(tx, task.id, d, null)) moved = true;
		const recurrence = rescheduledSeries(task, spec, tx.now, date, occurrence !== undefined, records, ctx);
		if (recurrence === rec) return { fields: {}, moved, reanchored: undefined };
		const next = { ...task, recurrence };
		const reanchored = {
			date: occurrenceDay(next, currentOccurrence(next, records, ctx) ?? recurrence.anchor, ctx, records),
			endCleared: rec.end.kind !== "never" && recurrence.end.kind === "never",
		};
		return { fields: { recurrence }, moved, reanchored };
	}

	/** A parent's category move takes its subtasks along in the same write. */
	update(id: ID, patch: TaskPatch): Promise<TaskResult> {
		return this.runCapped(EDIT_TASK_LABEL, (tx) => this.updateIn(tx, id, patch));
	}

	/** `update` inside the caller's transaction. */
	updateIn(tx: Tx, id: ID, patch: TaskPatch): TaskResult {
		const warnings: WallTimeWarning[] = [];
		const { current, next, moved, reanchored } = this.patched(tx, id, patch, warnings);
		if (!moved && JSON.stringify(next) === JSON.stringify(current)) return { task: current, warnings, changed: false };
		next.modifiedAt = tx.now;
		tx.put("tasks", next);
		return reanchored === undefined ? { task: next, warnings, changed: true } : { task: next, warnings, changed: true, reanchored };
	}

	/**
	 * Puts `id` at its place in `order`, the full ordered list of its siblings after a drop
	 * (all with the same parent); `id` must be in it. One run ("Move task"), so one undo entry. `id`
	 * gets a key strictly between its neighbours. When the other keys in `order` are not strictly
	 * ascending (equal keys from different lists), the tasks of `order` get new ascending keys in the
	 * same run, each between the tasks outside `order` around it (`rekeyOrder`). `patch` (e.g. a new `scheduled`) is applied in the same run.
	 * `changed` is false when nothing was written.
	 */
	place(id: ID, order: ID[], patch: TaskPatch = {}): Promise<TaskResult> {
		return this.runCapped(MOVE_TASK_LABEL, (tx) => {
			if (!order.includes(id)) throw new DomainError("InvalidValue", "The task is not in the order.");
			if (new Set(order).size !== order.length) throw new DomainError("InvalidValue", "The order lists a task twice.");
			const tasks = order.map((oid) => requireTask(tx, oid));
			const parentId = tasks[0]!.parentId;
			if (tasks.some((t) => t.parentId !== parentId)) {
				throw new DomainError("InvalidValue", "Only siblings with the same parent can be reordered together.");
			}
			const warnings: WallTimeWarning[] = [];
			const { current, next, moved, reanchored } = this.patched(tx, id, patch, warnings);
			const i = order.indexOf(id);
			const sorted = tasks.every((t, n) => n === 0 || compareTasksBySortKey(tasks[n - 1]!, t) <= 0);
			const rewritten = new Map<ID, string>();
			// A category move of a lone task keeps the end-of-category key that `patched` gave it.
			const movedAlone = order.length === 1 && next.categoryId !== current.categoryId;
			if (!movedAlone && (!sorted || next.sortKey !== current.sortKey)) {
				// Every task but `id` keeps its place relative to every other task in every view, those outside `order` too.
				const inOrder = new Set(order);
				const outside = [...tx.map("tasks").values()].filter((t) => !inOrder.has(t.id));
				for (const [t, key] of rekeyOrder(tasks, i, outside, compareTasksBySortKey)) rewritten.set(t.id, key);
			}
			let result: Task = current;
			let changed = false;
			// A task outside `order` gets a key only when two of them share the key that `order` needs room in.
			for (const [tid, sortKey] of rewritten) {
				if (order.includes(tid)) continue;
				tx.put("tasks", { ...requireTask(tx, tid), sortKey, modifiedAt: tx.now });
				changed = true;
			}
			for (const t of tasks) {
				const base = t.id === id ? next : t;
				const sortKey = rewritten.get(t.id) ?? base.sortKey;
				const record: Task = { ...base, sortKey };
				if (!(moved && t.id === id) && JSON.stringify(record) === JSON.stringify(t)) continue;
				record.modifiedAt = tx.now;
				tx.put("tasks", record);
				changed = true;
				if (t.id === id) result = record;
			}
			return reanchored === undefined ? { task: result, warnings, changed } : { task: result, warnings, changed, reanchored };
		});
	}

	/** Changes only `priority` (and modifiedAt); urgent and important are never touched. */
	setPriority(id: ID, priority: Priority): Promise<Task> {
		return this.store.run("Set priority", (tx) => {
			const current = requireTask(tx, id);
			const next = requirePriority(priority);
			if (current.priority === next) return current;
			const task: Task = { ...current, priority: next, modifiedAt: tx.now };
			tx.put("tasks", task);
			return task;
		});
	}

	/**
	 * With open subtasks the caller must confirm first;
	 * completing a subtask never completes the parent.
	 */
	complete(id: ID, options: { includeSubtasks?: boolean } = {}): Promise<CompleteResult> {
		// A repeating task completes its occurrence (one entry point for the UI); its subtasks come back
		// unchecked, so there is nothing to confirm. Decided before the run, because the run's label is.
		const seen = this.store.state.tasks.get(id);
		if (seen !== undefined && isActiveSeries(seen)) {
			return this.store.run(COMPLETE_OCCURRENCE_LABEL, (tx): CompleteResult => {
				const r = this.recurrence.completeIn(tx, id);
				return { kind: "done", completed: 1, label: r.label, seriesEnded: r.seriesEnded };
			});
		}
		return this.store.run(COMPLETE_TASK_LABEL, (tx): CompleteResult => {
			const task = requireTask(tx, id);
			// A repeat set by a write queued before this one; completing the whole task would end the
			// series without its records. The caller completes the occurrence instead.
			// A series already ended (`endedAt`) but left open by a hand edit or sync completes as a plain task.
			if (isActiveSeries(task)) {
				throw new DomainError("InvalidValue", "This task repeats now; complete it again.");
			}
			const openSubs = subtasksOf(tx.all("tasks"), id).filter(isOpen);
			if (openSubs.length > 0 && options.includeSubtasks !== true) {
				return { kind: "needs-confirmation", openSubtasks: openSubs.length };
			}
			let completed = 0;
			for (const t of [task, ...openSubs]) {
				if (!isOpen(t)) continue;
				this.completeOneIn(tx, t.id);
				completed++;
			}
			return { kind: "done", completed, label: COMPLETE_TASK_LABEL };
		});
	}

	/** Completes one plain task, its subtasks left as they are (each synced task has its own status). */
	completeOneIn(tx: Tx, id: ID): Task {
		const task = requireTask(tx, id);
		if (!isOpen(task)) return task;
		const next: Task = { ...task, status: "completed", completedAt: tx.now, modifiedAt: tx.now };
		tx.put("tasks", next);
		return next;
	}

	/** Reopening clears status and completedAt; subtasks stay as they are. */
	reopen(id: ID): Promise<Task> {
		return this.runCapped(REOPEN_TASK_LABEL, (tx) => this.reopenIn(tx, id));
	}

	/** `reopen` inside the caller's transaction. */
	reopenIn(tx: Tx, id: ID): Task {
		const task = requireTask(tx, id);
		if (isOpen(task)) return task;
		const next: Task = { ...task, status: "open", completedAt: null, modifiedAt: tx.now };
		if (task.recurrence !== null) {
			// Reopening an ended series makes it repeat again. When its end is still reached (count or
			// date) the end becomes "never", or the series would have no occurrence to show.
			let rec: Recurrence = { ...task.recurrence, endedAt: null };
			if (isSeriesEnded({ ...task, recurrence: rec }, recordsOfTask(tx, id), this.recurrence.context(tx))) rec = { ...rec, end: { kind: "never" } };
			next.recurrence = rec;
		}
		tx.put("tasks", next);
		return next;
	}

	/** Make a task a subtask of `parentId`, or top-level with null. */
	setParent(id: ID, parentId: ID | null): Promise<Task> {
		return this.runCapped(MOVE_TASK_LABEL, (tx) => this.setParentIn(tx, id, parentId));
	}

	/** `setParent` inside the caller's transaction. */
	setParentIn(tx: Tx, id: ID, parentId: ID | null): Task {
		const task = requireTask(tx, id);
		if (task.parentId === parentId) return task;
		let next: Task;
		if (parentId === null) {
			next = { ...task, parentId: null, sortKey: this.nextSortKey(tx, task.categoryId, null), modifiedAt: tx.now };
		} else {
			const parent = requireTask(tx, parentId);
			assertCanBecomeSubtask(task, parent, tx.all("tasks"));
			if (task.recurrence !== null) throw new DomainError("InvalidValue", "A repeating task cannot be a subtask.");
			next = {
				...task,
				parentId,
				categoryId: parent.categoryId,
				sectionId: parent.sectionId,
				sortKey: this.nextSortKey(tx, parent.categoryId, parentId),
				modifiedAt: tx.now,
			};
		}
		tx.put("tasks", next);
		return next;
	}

	/**
	 * New IDs for the copy and its subtasks; fields and note reference are copied. Of a repeating task the note it shows
	 * goes to the copy's first day; the notes of its other days stay with it.
	 */
	duplicate(id: ID): Promise<Task> {
		return this.runCapped(DUPLICATE_TASK_LABEL, (tx) => {
			const source = requireTask(tx, id);
			// The copy goes right after its source: between it and the next sibling key, if any.
			let nextKey: string | null = null;
			for (const t of tx.map("tasks").values()) {
				if (t.categoryId !== source.categoryId || t.parentId !== source.parentId || t.sortKey <= source.sortKey) continue;
				if (nextKey === null || t.sortKey < nextKey) nextKey = t.sortKey;
			}
			const copy = (t: Task, patch: Partial<Task>): Task => ({
				...t,
				id: this.ids(),
				status: "open",
				completedAt: null,
				tagKeys: [...t.tagKeys],
				descriptionNote: t.descriptionNote === null ? null : { path: t.descriptionNote.path, linkedAt: tx.now },
				createdAt: tx.now,
				modifiedAt: tx.now,
				...patch,
			});
			// A copy of a repeating task starts at the source's current or next occurrence, never
			// overdue, with only the rule in force then, no history and not ended.
			const recurrence = source.recurrence === null ? null : this.copiedSeries(tx, source as Task & { recurrence: Recurrence });
			const shown = copy({ ...source, descriptionNote: this.noteIn(tx, source) }, { sortKey: keyBetween(source.sortKey, nextKey), recurrence });
			const top = recurrence === null ? shown : noteToShownDay(tx, shown, this.recurrence.context(tx));
			tx.put("tasks", top);
			if (source.parentId === null) {
				for (const sub of subtasksOf(tx.all("tasks"), source.id)) tx.put("tasks", copy(sub, { parentId: top.id }));
			}
			return top;
		});
	}

	private copiedSeries(tx: Tx, source: Task & { recurrence: Recurrence }): Recurrence {
		return restartedSeries(source, recordsOfTask(tx, source.id), this.recurrence.context(tx));
	}

	/** Subtask count (open and completed), for the delete and complete prompts. */
	subtaskCount(id: ID): number {
		return this.lists.subtaskTotal(id);
	}

	/** The task and its subtasks move to Trash as one batch. The note is untouched. */
	delete(id: ID): Promise<TrashEntry> {
		return this.store.run(DELETE_TASK_LABEL, (tx) => this.deleteIn(tx, id));
	}

	/** `delete` inside the caller's transaction (TickTick deletions go to Trash). */
	deleteIn(tx: Tx, id: ID): TrashEntry {
		const task = requireTask(tx, id);
		const subs = subtasksOf(tx.all("tasks"), id);
		const entry: TrashEntry = { batchId: this.ids(), deletedAt: tx.now, tasks: [task, ...subs] };
		for (const t of entry.tasks) tx.remove("tasks", t.id);
		tx.put("trash", entry);
		return entry;
	}

	/** Restores a batch. A missing parent or category falls back to top-level / Inbox. */
	restore(batchId: ID): Promise<number> {
		return this.runCapped("Restore from trash", (tx) => {
			const entry = tx.get("trash", batchId);
			if (entry === undefined) throw new DomainError("NotFound", "The trash entry no longer exists.");
			const restoredIds = new Set(entry.tasks.map((t) => t.id));
			for (const t of entry.tasks) {
				let next: Task = t;
				if (tx.get("tasks", t.id) !== undefined) next = { ...next, id: this.ids() };
				if (next.parentId !== null && !restoredIds.has(next.parentId)) {
					const parent = tx.get("tasks", next.parentId);
					if (canBeParentOf(parent, next.id)) next = { ...next, categoryId: parent.categoryId, sectionId: parent.sectionId };
					else next = { ...next, parentId: null };
				}
				if (tx.get("categories", next.categoryId) === undefined) next = { ...next, categoryId: INBOX_ID };
				// A section deleted since, or not in the list the task returns to, becomes No section.
				if (next.sectionId !== null && !isSectionOf(tx.get("sections", next.sectionId), next.categoryId)) {
					next = { ...next, sectionId: null };
				}
				// A tag deleted since (or never known here) is dropped, never recreated.
				const tagKeys = next.tagKeys.filter((k) => tx.get("tags", k) !== undefined);
				if (tagKeys.length !== next.tagKeys.length) next = { ...next, tagKeys };
				tx.put("tasks", next);
			}
			tx.remove("trash", batchId);
			return entry.tasks.length;
		});
	}

	/** Removes the records for good. Notes are never touched. */
	purge(batchId: ID): Promise<void> {
		return this.store.run(
			"Delete permanently",
			(tx) => {
				const entry = tx.get("trash", batchId);
				tx.remove("trash", batchId);
				if (entry !== undefined) forgetTasks(tx, entry.tasks);
			},
			{ undoable: false },
		);
	}

	emptyTrash(): Promise<number> {
		return this.store.run(
			"Empty trash",
			(tx) => {
				const all = tx.all("trash");
				for (const e of all) tx.remove("trash", e.batchId);
				forgetTasks(tx, all.flatMap((e) => e.tasks));
				return all.length;
			},
			{ undoable: false },
		);
	}

	/** Purges trash entries older than 30 days. */
	purgeExpired(): Promise<number> {
		const cutoff = instantFromNow(this.store.clock, -TRASH_RETENTION_DAYS * 24 * 3600 * 1000);
		const isExpired = (e: TrashEntry) => e.deletedAt < cutoff;
		if (![...this.store.state.trash.values()].some(isExpired) || this.store.readOnlyState !== null) return Promise.resolve(0);
		return this.store.run(
			"Purge trash",
			(tx) => {
				// Decided again in the command: a restore or a new delete queued before it changes what has expired.
				const expired = tx.all("trash").filter(isExpired);
				for (const e of expired) tx.remove("trash", e.batchId);
				forgetTasks(tx, expired.flatMap((e) => e.tasks));
				return expired.length;
			},
			{ undoable: false },
		);
	}

	// -- description notes ---------------------------------------------------

	// `day` is a day of a repeating task, which links a note of its own; without it, the day the task shows (`noteDay`). Of
	// a plain task it is a day kept from a repeat it had; without it, the task's own note.

	/** Stores only the path and a link timestamp. A note TickTick sync wrote is no longer written. */
	linkNote(id: ID, path: string, day?: LocalDate): Promise<Task> {
		return this.store.run(LINK_NOTE_LABEL, (tx) => this.linkNoteIn(tx, id, path, day));
	}

	/** `linkNote` inside a running command: the path and a link timestamp. Also used by TickTick sync. */
	linkNoteIn(tx: Tx, id: ID, path: string, day?: LocalDate): Task {
		return this.setNoteIn(tx, requireTask(tx, id), { path, linkedAt: tx.now }, day);
	}

	/** Unlinking never touches the file. TickTick sync stops writing a note it created. */
	unlinkNote(id: ID, day?: LocalDate): Promise<Task> {
		return this.store.run(UNLINK_NOTE_LABEL, (tx) => {
			const task = requireTask(tx, id);
			// A day without a note has nothing to unlink: no write, no undo entry.
			if (this.noteDayIn(tx, task, day) !== null && this.noteIn(tx, task, day) === null) return task;
			return this.setNoteIn(tx, task, null, day);
		});
	}

	/**
	 * Writes a plain task's own note on the task, that of a day on the day; either is an edit of the task. The own note is
	 * the one TickTick sync may write, so it lets go of it; a day kept from an earlier repeat leaves that note alone.
	 */
	private setNoteIn(tx: Tx, task: Task, note: DescriptionNote | null, day: LocalDate | undefined): Task {
		const on = this.noteDayIn(tx, task, day);
		if (on === null || task.recurrence !== null) detachSyncNote(tx, task.id);
		if (on !== null) putDayNote(tx, task.id, on, note);
		const next: Task = { ...task, descriptionNote: on === null ? note : task.descriptionNote, modifiedAt: tx.now };
		tx.put("tasks", next);
		return next;
	}

	/** The note `task` shows in a running command. */
	private noteIn(tx: Tx, task: Task, day?: LocalDate): DescriptionNote | null {
		const on = this.noteDayIn(tx, task, day);
		return on === null ? task.descriptionNote : (tx.get("occurrenceOverrides", occurrenceRecordId(task.id, on))?.note ?? null);
	}

	/**
	 * The day whose note a command is about: null for a plain task's own. A day that is no date of the task is refused; a
	 * task that no longer repeats has only the days with a record or a note (`projectOccurrences`).
	 */
	private noteDayIn(tx: Tx, task: Task, day: LocalDate | undefined): LocalDate | null {
		const records = recordsOfTask(tx, task.id);
		const ctx = this.recurrence.context(tx);
		const shown = noteDayOf(task, records, ctx);
		if (day === undefined || day === shown) return shown;
		const own = tx.get("occurrenceOverrides", occurrenceRecordId(task.id, day));
		return dayKindOf(task, records, day, ctx, own) !== null ? day : invalidValue(task.recurrence === null ? "This task does not repeat." : "This task is not due on that date.");
	}

	/** The day whose note a repeating task shows now; null for a plain task. */
	noteDay(id: ID): LocalDate | null {
		const { tasks, occurrenceRecords } = this.store.state;
		const task = tasks.get(id);
		return task === undefined ? null : noteDayOf(task, indexOccurrenceRecords(occurrenceRecords).get(id) ?? [], this.recurrence.context());
	}

	/** What `day` of a task is; null for a day the task does not have (any more), or when the task is gone. */
	dayKind(id: ID, day: LocalDate): ProjectedKind | null {
		const { tasks, occurrenceRecords, occurrenceOverrides } = this.store.state;
		const task = tasks.get(id);
		if (task === undefined) return null;
		return dayKindOf(task, indexOccurrenceRecords(occurrenceRecords).get(id) ?? [], day, this.recurrence.context(), occurrenceOverrides.get(occurrenceRecordId(id, day)));
	}

	/** The path of the note `id` shows, on `day`. */
	private notePath(id: ID, day: LocalDate | undefined): string | null {
		const task = this.store.state.tasks.get(id);
		return task === undefined ? null : (noteResolver(this.store.state, this.recurrence.context())(task, day)?.path ?? null);
	}

	/**
	 * Explicit action only. Creates an empty note named from the title and links it. Never for a day of a repeating
	 * task: that only links a note that exists.
	 * Checks first that the link can be saved, so a read-only database never leaves an orphan note.
	 */
	async createDescriptionNote(id: ID): Promise<string> {
		const task = this.store.state.tasks.get(id);
		if (task === undefined) throw new DomainError("NotFound", "The task no longer exists.");
		if (task.recurrence !== null) invalidValue("A repeating task links an existing note to each day.");
		if (this.store.readOnlyState !== null) {
			throw new DomainError("ReadOnly", "The database is read-only until the problem shown in the banner is resolved.");
		}
		const path = await this.notes.createNote(this.settings.noteFolder(), sanitizeNoteName(task.title));
		await this.linkNote(id, path);
		return path;
	}

	/** Other tasks that link the same note, on any of their days. */
	alsoLinkedFrom(id: ID, day?: LocalDate): NoteLink[] {
		const path = this.notePath(id, day);
		if (path === null) return [];
		const { tasks, occurrenceOverrides } = this.store.state;
		const days = new Map<ID, LocalDate>();
		for (const o of occurrenceOverrides.values()) {
			if (o.note?.path === path && o.occurrenceDate > (days.get(o.taskId) ?? "")) days.set(o.taskId, o.occurrenceDate);
		}
		const out: NoteLink[] = [];
		for (const task of tasks.values()) {
			if (task.id === id) continue;
			const day = task.descriptionNote?.path === path ? null : days.get(task.id);
			if (day !== undefined) out.push({ task, day });
		}
		return out;
	}

	/** A one-click relink suggestion when exactly one note has the same basename. */
	relinkSuggestion(id: ID, day?: LocalDate): string | null {
		const path = this.notePath(id, day);
		if (path === null) return null;
		const matches = this.notes.findByBasename(basenameOf(path));
		return matches.length === 1 ? (matches[0] ?? null) : null;
	}

	noteExists(path: string): boolean {
		return this.notes.exists(path);
	}
}
