import { afterEach, beforeEach } from "vitest";
import type { CheckpointApp } from "../../src/app/App";
import { EDIT_REPEAT_LABEL, RecurrenceService } from "../../src/app/RecurrenceService";
import { noteToShownDay } from "../../src/app/taskNotes";
import { TaskService } from "../../src/app/TaskService";
import type { Tx } from "../../src/app/tx";
import { recordsOfTask, requireTask } from "../../src/app/txReads";
import { type OccurrenceContext, requireEndInSeries, requireRepeatEnd, requireRepeatRule, startRecurrence } from "../../src/domain/recurrence";
import type { ID, LocalDate, RepeatEnd, RepeatRule, Task } from "../../src/domain/types";

// Repeating tasks as versions before schema 9 stored them (`Task.recurrence`, with a record per day), for the tests of the
// code that still reads them. It goes with that code.

/** `task` repeating by `rule` from its date, else from `from` or today, as those versions wrote it. */
function oldSeries(tx: Tx, task: Task, rule: RepeatRule, end: RepeatEnd | undefined, from: LocalDate | undefined, ctx: OccurrenceContext): Task {
	const { zone, weekStart } = ctx;
	const { recurrence: started } = startRecurrence(task.scheduled, requireRepeatRule(rule, weekStart), end === undefined ? undefined : requireRepeatEnd(end), from ?? ctx.today, zone, weekStart);
	requireEndInSeries(started.end, started, weekStart);
	const recurrence = recordsOfTask(tx, task.id).length > 0 ? { ...started, anchoredAt: tx.now, countFrom: tx.now } : started;
	const next = noteToShownDay(tx, { ...task, recurrence, scheduled: null, deadline: null, status: "open", completedAt: null, modifiedAt: tx.now }, ctx);
	return tx.put("tasks", next);
}

/** "Edit repeat" of the plain task `id`, as those versions wrote it. For all tests of a file or `describe`: `useOldSeries`. */
export function makeOldSeries(app: CheckpointApp, id: ID, rule: RepeatRule, end?: RepeatEnd): Promise<Task> {
	return app.store.run(EDIT_REPEAT_LABEL, (tx) => oldSeries(tx, requireTask(tx, id), rule, end, undefined, app.recurrence.context(tx)));
}

type SetRepeatIn = (this: RecurrenceService, tx: Tx, taskId: ID, rule: RepeatRule | null, from: LocalDate | undefined, end: RepeatEnd | undefined) => ReturnType<RecurrenceService["completeIn"]>;
type CreateIn = (this: TaskService, ...args: Parameters<TaskService["createIn"]>) => ReturnType<TaskService["createIn"]>;

/**
 * In the tests of this file or `describe`, a task that starts to repeat does so in the old form: by "Edit repeat" and as it
 * is created. What the services refuse they refuse as ever.
 */
export function useOldSeries(): void {
	const recurrence = RecurrenceService.prototype as unknown as { setRepeatIn: SetRepeatIn };
	const tasks = TaskService.prototype as { createIn: CreateIn };
	const { setRepeatIn } = recurrence;
	const { createIn } = tasks;
	beforeEach(() => {
		recurrence.setRepeatIn = function (tx, taskId, rule, from, end) {
			const task = tx.get("tasks", taskId);
			const isStart = task !== undefined && task.recurrence === null && task.repeat === null && task.parentId === null && rule !== null;
			const result = setRepeatIn.call(this, tx, taskId, rule, from, end);
			if (isStart) oldSeries(tx, task, rule, end, from, this.context(tx));
			return result;
		};
		tasks.createIn = function (tx, input, sortKey) {
			const { repeat, ...plain } = input;
			const isRefused = (input.parentId ?? null) !== null || (input.deadline ?? null) !== null;
			if (repeat === undefined || repeat === null || isRefused) return createIn.call(this, tx, input, sortKey);
			const result = createIn.call(this, tx, plain, sortKey);
			return { ...result, task: oldSeries(tx, result.task, repeat.rule, repeat.end, undefined, this.recurrence.context(tx)) };
		};
	});
	afterEach(() => {
		recurrence.setRepeatIn = setRepeatIn;
		tasks.createIn = createIn;
	});
}
