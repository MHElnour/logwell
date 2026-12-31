import { DomainError, invalidValue, refuseReadOnly } from "../domain/errors";
import type { IdGenerator } from "../domain/ports";
import { keyAfter, keyBetween, rekeyOrder } from "../domain/sortKey";
import { basenameOf, sanitizeNoteName } from "../domain/notes";
import { assertCanBecomeSubtask, canBeParentOf, compareTasksBySortKey, isOpen, isSectionOf, requireDuration, requireTitle, subtasksOf } from "../domain/tasks";
import { SUBTASK_REPEAT_TEXT, type MoveScope } from "../domain/recurrence";
import { requireRepeat } from "../domain/repeat";
import { isRepeatingTask, moveLaterDates, moveOneDate, newRepeat, type RepeatingTask, startRepeat } from "../domain/repeatMoves";
import { sameJson } from "../domain/text";
import { type WallTimeWarning, dateSpecDate, dateSpecWallDate, instantFromNow, isValidDateSpec, resolveWallTime, sameDateSpec } from "../domain/time";
import {
	type DateSpec,
	type DescriptionNote,
	type ID,
	INBOX_ID,
	type LocalDate,
	type Priority,
	type Repeat,
	type RepeatEnd,
	type RepeatRule,
	type Task,
	type TrashEntry,
	isPriority,
} from "../domain/types";
import type { NotePort, SettingsPort } from "./ports";
import { COMPLETE_OCCURRENCE_LABEL, RecurrenceService } from "./RecurrenceService";
import { requireTask } from "./txReads";
import { TRASH_RETENTION_DAYS } from "./settings";
import { TagService } from "./CategoryService";
import { TaskIndex } from "./taskIndex";
import { detachSyncNote } from "./taskNotes";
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
	 * Create the task repeating, in one write (Quick Add): it is on the first date the rule gives from `scheduled`, else
	 * from today (`startRepeat`). Not with `deadline` or `parentId` (InvalidValue).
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
	 * With `scheduled`, of a repeating task: whether the date it is on moves there alone or with every later one. `date` is
	 * the date of the rule the asking row stood for (`repeat.start`): once the task went on from it, the write is refused.
	 * Without it only the date the task is on moves.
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
	 * Set by `update` and `place` when a schedule edit changed a repeat, not only one date of it. `date` is the
	 * day, in the display zone, the task is on after the write; `endCleared` when the end date of its repeat lay before the
	 * new date and was removed.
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
			/** Completing this date ended the repeat. */
			seriesEnded?: boolean;
	  }
	| { kind: "needs-confirmation"; openSubtasks: number };

export const DST_WARNING_TEXT: Record<WallTimeWarning, string> = {
	"dst-gap": "Adjusted for daylight saving",
	"dst-ambiguous": "Ambiguous time; using first occurrence",
};

const INVALID_DATE = "The date is not valid.";

/** Validates a date and resolves DST for timed values. */
function normalizeSpec(spec: DateSpec | null, warnings: WallTimeWarning[]): DateSpec | null {
	if (spec === null) return null;
	if (!isValidDateSpec(spec)) throw new DomainError("InvalidValue", INVALID_DATE);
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
 * A purged task that is linked to TickTick keeps its link, marked `pendingDelete`, so the next
 * sync deletes the TickTick copy. Written in the purge's own command; the sync removes the link.
 */
function markPurgedLinks(tx: Tx, tasks: readonly Task[]): void {
	for (const t of tasks) markGoneTaskLink(tx, t.id);
}

/** Removes Trash entries for good and returns how many; a TickTick link of their tasks is marked for deletion. */
function purgeEntries(tx: Tx, entries: readonly TrashEntry[]): number {
	for (const e of entries) tx.remove("trash", e.batchId);
	markPurgedLinks(tx, entries.flatMap((e) => e.tasks));
	return entries.length;
}

export class TaskService {
	/** Which tasks can be in each Tasks view and the open-task counts (the views, the sidebar and the TickTick sync read it; the synced-list cap checks it). */
	readonly lists: TaskIndex;

	constructor(
		private readonly store: AppStore,
		private readonly ids: IdGenerator,
		private readonly settings: SettingsPort,
		private readonly notes: NotePort,
		/** Completing a repeating task completes the date it is on. */
		readonly recurrence: RecurrenceService = new RecurrenceService(store, settings, ids),
	) {
		this.lists = new TaskIndex(store);
	}

	private nextSortKey(tx: Tx, categoryId: ID, parentId: ID | null): string {
		const keys: string[] = [];
		for (const t of tx.all("tasks")) if (t.categoryId === categoryId && t.parentId === parentId) keys.push(t.sortKey);
		return keyAfter(keys);
	}

	/** The key right after `task`: between it and the next sibling key, if any. */
	private keyRightAfter(tx: Tx, task: Task): string {
		let next: string | null = null;
		for (const t of tx.map("tasks").values()) {
			if (t.categoryId !== task.categoryId || t.parentId !== task.parentId || t.sortKey <= task.sortKey) continue;
			if (next === null || t.sortKey < next) next = t.sortKey;
		}
		return keyBetween(task.sortKey, next);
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
	 * The repeat `create` gives a task on `scheduled`, or why it would refuse the date or the end (`problem`): then the repeat
	 * is what it would be without that one. Quick Add asks here what a repeat will be before it is saved, also while a date
	 * is half typed.
	 */
	previewRepeat(scheduled: DateSpec | null, { rule, end }: { rule: RepeatRule; end?: RepeatEnd }): { repeat: Repeat; problem: string | null } {
		const isDateValid = scheduled === null || isValidDateSpec(scheduled);
		const problem = isDateValid ? null : INVALID_DATE;
		const from = isDateValid ? normalizeSpec(scheduled, []) : null;
		const at = this.recurrence.moment();
		try {
			return { repeat: newRepeat(from, rule, end, at), problem };
		} catch (err) {
			if (end === undefined || !(err instanceof DomainError)) throw err;
			return { repeat: newRepeat(from, rule, undefined, at), problem: problem ?? err.message };
		}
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
		const scheduled = normalizeSpec(input.scheduled ?? null, warnings);
		const deadline = normalizeSpec(input.deadline ?? null, warnings);
		if (input.repeat !== undefined && input.repeat !== null) {
			if (parentId !== null) invalidValue(SUBTASK_REPEAT_TEXT);
			if (deadline !== null) throw new DomainError("InvalidValue", NO_DEADLINE);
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
			repeat: null,
			sortKey: sortKey ?? this.nextSortKey(tx, categoryId, parentId),
			createdAt: tx.now,
			modifiedAt: tx.now,
		};
		// One write for the task and its repeat.
		const task = input.repeat === undefined || input.repeat === null ? created : startRepeat(created, input.repeat.rule, input.repeat.end, this.recurrence.moment(tx.now));
		tx.put("tasks", task);
		return { task, warnings };
	}

	/** Applies `patch` to the task `id` in `tx` (subtasks follow a category move) and returns the new record, not yet put. */
	private patched(
		tx: Tx,
		id: ID,
		patch: TaskPatch,
		warnings: WallTimeWarning[],
	): { current: Task; next: Task; reanchored?: TaskResult["reanchored"] } {
		const current = requireTask(tx, id);
		const next: Task = { ...current };
		let reanchored: TaskResult["reanchored"];
		if (patch.title !== undefined) next.title = requireTitle(patch.title);
		if (patch.tagKeys !== undefined) next.tagKeys = requireTags(tx, patch.tagKeys);
		if (patch.occurrence !== undefined && (patch.scheduled ?? null) === null) invalidValue(INVALID_DATE);
		if (patch.scheduled !== undefined) {
			const spec = normalizeSpec(patch.scheduled, warnings);
			if (isRepeatingTask(current)) {
				if (spec === null) next.repeat = next.scheduled = null;
				else ({ repeat: next.repeat, scheduled: next.scheduled, reanchored } = this.movedRepeat(tx, current, spec, patch.occurrence));
			} else {
				if (patch.occurrence !== undefined) invalidValue("This task does not repeat.");
				next.scheduled = spec;
			}
		}
		if (patch.deadline !== undefined) {
			next.deadline = normalizeSpec(patch.deadline, warnings);
			if (next.deadline !== null && isRepeatingTask(next)) throw new DomainError("InvalidValue", NO_DEADLINE);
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
		return { current, next, reanchored };
	}

	/**
	 * Moves the date a repeating task is on to `spec`: alone, unless `occurrence` takes every later one along. The date it
	 * names is the one of the rule the task stands for (`repeat.start`), so a stale row moves nothing.
	 */
	private movedRepeat(tx: Tx, task: RepeatingTask, spec: DateSpec, occurrence: TaskPatch["occurrence"]): Pick<Task, "repeat" | "scheduled"> & Pick<TaskResult, "reanchored"> {
		const { start } = task.repeat;
		if (occurrence !== undefined && occurrence.date !== dateSpecWallDate(start)) invalidValue("This task is not due on that date.");
		if (occurrence?.scope !== "later") return moveOneDate(task, spec, tx.now);
		if (sameDateSpec(spec, start) && sameDateSpec(spec, task.scheduled)) return task;
		const zone = this.settings.zone();
		const moved = moveLaterDates(task, spec, { now: tx.now, zone });
		const endCleared = requireRepeat(task.repeat).end.kind !== "never" && requireRepeat(moved.repeat).end.kind === "never";
		return { ...moved, reanchored: { date: dateSpecDate(spec, zone), endCleared } };
	}

	/** A parent's category move takes its subtasks along in the same write. */
	update(id: ID, patch: TaskPatch): Promise<TaskResult> {
		return this.runCapped(EDIT_TASK_LABEL, (tx) => this.updateIn(tx, id, patch));
	}

	/** `update` inside the caller's transaction. */
	updateIn(tx: Tx, id: ID, patch: TaskPatch): TaskResult {
		const warnings: WallTimeWarning[] = [];
		const { current, next, reanchored } = this.patched(tx, id, patch, warnings);
		if (sameJson(next, current)) return { task: current, warnings, changed: false };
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
			const { current, next, reanchored } = this.patched(tx, id, patch, warnings);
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
				if (sameJson(record, t)) continue;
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
		// A repeating task completes the date it is on (one entry point for the UI); completing its subtasks is no part of
		// that, so there is nothing to confirm. Decided before the run, because the run's label is.
		const seen = this.store.state.tasks.get(id);
		if (seen !== undefined && isRepeatingTask(seen)) {
			return this.store.run(COMPLETE_OCCURRENCE_LABEL, (tx): CompleteResult => {
				const r = this.recurrence.completeIn(tx, id);
				return { kind: "done", completed: 1, label: r.label, seriesEnded: r.seriesEnded };
			});
		}
		return this.store.run(COMPLETE_TASK_LABEL, (tx) => this.completeIn(tx, id, options));
	}

	/** `complete` of a task that does not repeat, inside the caller's transaction. */
	completeIn(tx: Tx, id: ID, options: { includeSubtasks?: boolean } = {}): CompleteResult {
		const task = requireTask(tx, id);
		// A repeat set by a write queued before this one; completing the whole task would end it. The caller completes the
		// date it is on instead.
		if (isRepeatingTask(task)) {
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
	}

	/**
	 * Completes one task, its subtasks left as they are (each synced task has its own status). A repeating one completes
	 * the date it is on instead, whoever asks: as a plain task its repeat would end.
	 */
	completeOneIn(tx: Tx, id: ID): Task {
		const task = requireTask(tx, id);
		if (!isOpen(task)) return task;
		if (isRepeatingTask(task)) {
			this.recurrence.completeIn(tx, id);
			return requireTask(tx, id);
		}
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
		// Every completed day of a repeat has the sort key of the repeating task. An open one gets its own, or a task dropped
		// between the two would need new keys for all the others.
		if (task.repeatOf !== undefined) next.sortKey = this.keyRightAfter(tx, task);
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
			if (isRepeatingTask(task)) throw new DomainError("InvalidValue", "A repeating task cannot be a subtask.");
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

	/** New IDs for the copy and its subtasks; fields, repeat and note reference are copied. */
	duplicate(id: ID): Promise<Task> {
		return this.runCapped(DUPLICATE_TASK_LABEL, (tx) => {
			const source = requireTask(tx, id);
			// A copy is no completed day of the repeat its source came from.
			const copy = ({ repeatOf: _day, ...t }: Task, patch: Partial<Task>): Task => ({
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
			const top = copy(source, { sortKey: this.keyRightAfter(tx, source) });
			tx.put("tasks", top);
			if (source.parentId === null) {
				for (const sub of subtasksOf(tx.all("tasks"), source.id)) tx.put("tasks", copy(sub, { parentId: top.id }));
			}
			return top;
		});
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
				if (entry !== undefined) purgeEntries(tx, [entry]);
			},
			{ undoable: false },
		);
	}

	emptyTrash(): Promise<number> {
		return this.store.run(
			"Empty trash",
			(tx) => purgeEntries(tx, tx.all("trash")),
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
				return purgeEntries(tx, tx.all("trash").filter(isExpired));
			},
			{ undoable: false },
		);
	}

	// -- description notes ---------------------------------------------------

	/** Stores only the path and a link timestamp. A note TickTick sync wrote is no longer written. */
	linkNote(id: ID, path: string): Promise<Task> {
		return this.store.run(LINK_NOTE_LABEL, (tx) => this.linkNoteIn(tx, id, path));
	}

	/** `linkNote` inside a running command: the path and a link timestamp. Also used by TickTick sync. */
	linkNoteIn(tx: Tx, id: ID, path: string): Task {
		return this.setNoteIn(tx, requireTask(tx, id), { path, linkedAt: tx.now });
	}

	/** Unlinking never touches the file. TickTick sync stops writing a note it created. */
	unlinkNote(id: ID): Promise<Task> {
		return this.store.run(UNLINK_NOTE_LABEL, (tx) => this.setNoteIn(tx, requireTask(tx, id), null));
	}

	/** Writes the task's note. It is the one TickTick sync may write, so the sync lets go of it. */
	private setNoteIn(tx: Tx, task: Task, note: DescriptionNote | null): Task {
		detachSyncNote(tx, task.id);
		const next: Task = { ...task, descriptionNote: note, modifiedAt: tx.now };
		tx.put("tasks", next);
		return next;
	}

	/** The path of the note of `id`. */
	private notePath(id: ID): string | null {
		return this.store.state.tasks.get(id)?.descriptionNote?.path ?? null;
	}

	/**
	 * Explicit action only. Creates an empty note named from the title and links it.
	 * Checks first that the link can be saved, so a read-only database never leaves an orphan note.
	 */
	async createDescriptionNote(id: ID): Promise<string> {
		const task = this.store.state.tasks.get(id);
		if (task === undefined) throw new DomainError("NotFound", "The task no longer exists.");
		if (this.store.readOnlyState !== null) refuseReadOnly();
		const path = await this.notes.createNote(this.settings.noteFolder(), sanitizeNoteName(task.title));
		await this.linkNote(id, path);
		return path;
	}

	/** Other tasks that link the same note. */
	alsoLinkedFrom(id: ID): Task[] {
		const path = this.notePath(id);
		if (path === null) return [];
		return [...this.store.state.tasks.values()].filter((task) => task.id !== id && task.descriptionNote?.path === path);
	}

	/** A one-click relink suggestion when exactly one note has the same basename. */
	relinkSuggestion(id: ID): string | null {
		const path = this.notePath(id);
		if (path === null) return null;
		const matches = this.notes.findByBasename(basenameOf(path));
		return matches.length === 1 ? (matches[0] ?? null) : null;
	}

	noteExists(path: string): boolean {
		return this.notes.exists(path);
	}
}
