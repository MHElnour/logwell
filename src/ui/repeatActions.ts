import type { RecurrenceResult } from "../app/RecurrenceService";
import type { TaskPatch, TaskResult } from "../app/TaskService";
import { moveSameMoment } from "../domain/calendar";
import type { QueryContext } from "../domain/queries";
import { requireRepeat, ruleDate, upcomingDates } from "../domain/repeat";
import { isRepeatingTask, type RepeatingTask, restartedRepeat } from "../domain/repeatMoves";
import type { MoveScope } from "../domain/recurrence";
import { dateSpecDate, dateSpecWallDate, sameDateSpec } from "../domain/time";
import type { DateSpec, ID, LocalDate, RepeatRule, Task } from "../domain/types";
import { absoluteDate, absoluteDateSpec, formatDate } from "./format";
import type { UiHost } from "./host";
import { type RepeatChoice, ruleText } from "./repeat";
import { runWrite } from "./writeNotice";

// Writes of repeating tasks, from the row menus, the checkbox and the
// details pane. Every write goes through app.recurrence; the Undo notice carries the label the service wrote
// under and shows only when something was written, as the habit writes do.

export const DEADLINE_CLEARED_TEXT = "The deadline was cleared: a repeating task has no deadline.";

/** What a date change with every later date reports (TaskResult.reanchored): the new date of the task, and whether its end was dropped. */
export interface Reanchored {
	date: LocalDate;
	endCleared: boolean;
}

/**
 * Says that a date change took every later date along: the whole repeat moved. `label` is the store label the write ran under ("Edit task", or "Move task" for a board or list move);
 * `mark` is `store.undoMark()` taken right before it.
 */
function notifyReanchored(host: UiHost, task: Pick<Task, "title">, r: Reanchored, label: string, mark: number): void {
	const end = r.endCleared ? " Its end was removed." : "";
	host.notifyUndo(`"${task.title}" now repeats from ${formatDate(r.date, host.app.queryContext().today)}.${end}`, label, mark);
}

/** A date and its time inside a sentence: "Wed, Dec 30 at 18:00". */
const dateAtTime = (spec: DateSpec, ctx: Pick<QueryContext, "zone" | "today">): string => absoluteDateSpec(spec, ctx.zone, ctx.today, " at ");

/**
 * The Undo notice of a write that moved a date of a repeating task, in the words of what came of it: the repeat goes on
 * from there, the date alone stands on another day, or it is back on its own. False when `result` moved no date.
 */
export function notifyMoved(host: UiHost, patch: TaskPatch, { task, reanchored }: TaskResult, label: string, mark: number): boolean {
	if (reanchored !== undefined) notifyReanchored(host, task, reanchored, label, mark);
	else if (patch.occurrence === undefined || !isRepeatingTask(task)) return false;
	else {
		const ctx = host.app.queryContext();
		const spec = task.scheduled;
		const to = sameDateSpec(spec, task.repeat.start) ? `back to ${absoluteDate(dateSpecDate(spec, ctx.zone), ctx.today)}` : `to ${dateAtTime(spec, ctx)}`;
		host.notifyUndo(`Moved "${task.title}" ${to}.`, label, mark);
	}
	return true;
}

/**
 * The one way to a new date for a repeating task: what `patch` becomes before it is written, or null for "write nothing".
 * Every caller comes here through `writeTask`. A task that does not repeat keeps its patch.
 *
 * Only the date the task is on moves, to any day. Alone it changes where the task is shown; with the later ones the repeat
 * starts again there, which the question words as the write does it. Nothing is asked when both come to the same repeat,
 * and the date the task shows already writes no date.
 */
export async function resolveMove(host: UiHost, taskId: ID, patch: TaskPatch): Promise<TaskPatch | null> {
	const task = host.app.store.state.tasks.get(taskId);
	const to = patch.scheduled ?? null;
	if (task === undefined || to === null || !isRepeatingTask(task)) return patch;
	const ctx = host.app.queryContext();
	if (moveSameMoment(task.scheduled, to, ctx.zone)) {
		const { scheduled: _same, ...rest } = patch;
		return rest;
	}
	const later = restartedRepeat(task.repeat, to, ctx.zone);
	let scope: MoveScope | null = "only";
	if (later.rule !== task.repeat.rule || !sameDateSpec(later.start, task.repeat.start)) {
		const next = upcomingDates(task.repeat, ctx).next();
		const stays = next.done === true ? "The repeat stays as it is." : `The next one stays on ${dateAtTime(next.value, ctx)}.`;
		const lines = { only: stays, later: repeatsFrom(requireRepeat(later).rule, ruleDate(later), dateSpecWallDate(later.start), to, ctx) };
		scope = await chooseScope(host, task, to, lines);
	}
	return scope === null ? null : { ...patch, occurrence: { date: dateSpecWallDate(task.repeat.start), scope } };
}

/** The hosts with a question open. */
const asking = new WeakSet<UiHost>();

/**
 * The question of a move: whether the date of `task` moves to `to` alone or with every later one; null when it stays. Each
 * choice says what it does (`lines`). One question at a time: a drag that began by leaving a date field, whose entry
 * asks, does not ask a second one on top.
 */
async function chooseScope(host: UiHost, task: Pick<Task, "title">, to: DateSpec, lines: Record<MoveScope, string>): Promise<MoveScope | null> {
	if (asking.has(host)) return null;
	const ctx = host.app.queryContext();
	const option = (label: string, value: MoveScope) => ({ label, value, description: lines[value] });
	asking.add(host);
	try {
		return await host.choose<MoveScope>(`Move "${task.title}" to ${dateAtTime(to, ctx)}?`, "", [option("Only this date", "only"), option("This and all later dates", "later")]);
	} finally {
		asking.delete(host);
	}
}

/** What the question says of a rule that starts again on `to`: "Repeats every Tue from Tue, Oct 6.". */
function repeatsFrom(rule: RepeatRule, anchor: LocalDate, target: LocalDate, to: DateSpec, ctx: Pick<QueryContext, "zone" | "today">): string {
	return `Repeats ${ruleText({ rule }, anchor, ctx.zone, target)} from ${absoluteDate(dateSpecDate(to, ctx.zone), ctx.today)}.`;
}

/** " for Wed, Sep 30": the day `task` showed before the write, in the display zone, as the row and the details name it. */
function dateText(host: UiHost, task: RepeatingTask): string {
	const ctx = host.app.queryContext();
	return ` for ${formatDate(dateSpecDate(task.scheduled, ctx.zone), ctx.today)}`;
}
const ENDED_TEXT = " The series has ended.";

/**
 * Completes the date a repeating task is on: its checkbox. The task goes on to its next date; the notice tells when it
 * ended. A row drawn before the task went on from that date is refused by the service, so it never completes the next one.
 */
export function completeOccurrence(host: UiHost, task: RepeatingTask): Promise<boolean> {
	return runWrite(
		host,
		() => host.app.recurrence.complete(task.id, dateSpecWallDate(task.repeat.start)),
		(r) => `Completed "${task.title}"${dateText(host, task)}.${(r as RecurrenceResult).seriesEnded ? ENDED_TEXT : ""}`,
	);
}

/** Skips that date, as `completeOccurrence` completes it. */
export function skipOccurrence(host: UiHost, task: RepeatingTask): Promise<boolean> {
	return runWrite(
		host,
		() => host.app.recurrence.skip(task.id, dateSpecWallDate(task.repeat.start)),
		(r) => `Skipped "${task.title}"${dateText(host, task)}.${(r as RecurrenceResult).seriesEnded ? ENDED_TEXT : ""}`,
	);
}

/** "Stop repeating": after a confirmation, the repeat ends and its completed days stay in Completed. */
export async function stopRepeating(host: UiHost, task: Task): Promise<boolean> {
	const ok = await host.choose("Stop repeating", `Stop repeating "${task.title}"? Its history stays in Completed.`, [
		{ label: "Stop repeating", value: true, warning: true },
	]);
	if (ok !== true) return false;
	return runWrite(
		host,
		() => host.app.recurrence.stop(task.id),
		() => `Stopped repeating "${task.title}".`,
	);
}

/**
 * The details pane's picker: sets the repeat (null = Never) from today, with the end the picker returned.
 * `anchor` is the start of a new repeat; one that is edited keeps its own first date. So the notice words the rule as
 * the task will have it ("every Fri", not the weekday of today or of the date on screen).
 */
export function setRepeat(host: UiHost, task: Task, choice: RepeatChoice | null, anchor: LocalDate): Promise<boolean> {
	const ctx = host.app.queryContext();
	return runWrite(
		host,
		() => host.app.recurrence.setRepeat(task.id, choice === null ? null : choice.rule, undefined, choice === null ? undefined : choice.end),
		(r) => {
			// A rule that names no day takes it from the repeat the task has now.
			const kept = host.app.store.state.tasks.get(task.id)?.repeat;
			const from = kept == null ? anchor : ruleDate(kept);
			const base = choice === null ? `"${task.title}" no longer repeats.` : `"${task.title}" repeats ${ruleText(choice, from, ctx.zone, ctx.today)}.`;
			return (r as RecurrenceResult).deadlineCleared ? `${base} ${DEADLINE_CLEARED_TEXT}` : base;
		},
	);
}

// -- "Edit repeat…" from a row menu -----------------------------------------------------------

/** Returns true when it took the request (it opened a picker the user can see). */
type EditListener = (taskId: ID) => boolean;

/**
 * "Edit repeat…" opens the details pane on the task and its Repeat picker. The menu cannot reach the pane's
 * state, so it leaves a request here: a pane that is already open hears it at once, one that mounts after the
 * menu action finds it on mount. A request is only good for a moment (compared with the clock, no timer), so a
 * pane that opens later for another reason does not open a picker nobody asked for.
 */
const listeners = new Set<EditListener>();
let pending: { id: ID; at: number } | null = null;
const FRESH_MS = 1500;

export function requestRepeatEdit(taskId: ID): void {
	pending = { id: taskId, at: Date.now() };
	// A pane that is already open takes it now (and the request is spent); otherwise one that mounts soon finds it.
	// Only the first listener to accept consumes: a hidden background copy has no visible pane to open.
	for (const l of [...listeners]) {
		if (l(taskId)) {
			pending = null;
			return;
		}
	}
}

/**
 * True when the element is on screen: not inside a hidden section, and shown by Obsidian's own test where it has one
 * (`isShown`, which also sees another, background Logwell tab), else by having a layout box.
 */
export function isPaneShown(el: HTMLElement | null): boolean {
	if (el === null || el.closest("[hidden]") !== null) return false;
	const obsidian = el as HTMLElement & { isShown?: () => boolean };
	return typeof obsidian.isShown === "function" ? obsidian.isShown() : el.getClientRects().length > 0;
}

/** True once when a recent request names this task (the pane checks it when it mounts); the request is spent. */
export function hasRepeatEditRequest(taskId: ID, visible = true): boolean {
	// A hidden background copy of the pane (every section keeps one) leaves the request for the visible one.
	if (!visible || pending === null || pending.id !== taskId) return false;
	const fresh = Date.now() - pending.at < FRESH_MS;
	// First consumer wins: hidden copies of the pane and a later re-mount must not open the picker again.
	pending = null;
	return fresh;
}

export function onRepeatEditRequest(listener: EditListener): () => void {
	listeners.add(listener);
	return () => void listeners.delete(listener);
}
