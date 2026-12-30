import type { RecurrenceResult } from "../app/RecurrenceService";
import type { TaskPatch, TaskResult } from "../app/TaskService";
import { moveSameMoment } from "../domain/calendar";
import type { QueryContext } from "../domain/queries";
import { requireRepeat, ruleDate, upcomingDates } from "../domain/repeat";
import { isRepeatingTask, type RepeatingTask, restartedRepeat } from "../domain/repeatMoves";
import { type MoveChoices, type MoveScope, currentOccurrence, laterMove, movedFrom, nextDateOf, occurrenceDateOf, occurrenceDay, occurrenceSpec, recordsOf, restartedRule, ruleAt, ruleAtTimeOf } from "../domain/recurrence";
import { dateSpecDate, dateSpecWallDate, sameDateSpec } from "../domain/time";
import type { DateSpec, ID, LocalDate, Recurrence, RepeatRule, Task } from "../domain/types";
import { absoluteDate, absoluteDateSpec, formatDate } from "./format";
import type { UiHost } from "./host";
import { type RepeatChoice, ruleText } from "./repeat";
import { runWrite } from "./writeNotice";

// Writes of repeating tasks, from the row menus, the checkbox, the Completed history and the
// details pane. Every write goes through app.recurrence; the Undo notice carries the label the service wrote
// under and shows only when something was written, as the habit writes do.

export const DEADLINE_CLEARED_TEXT = "The deadline was cleared: a repeating task has no deadline.";

/** What a date change of a series with every later date reports (TaskResult.reanchored): the day of its new current occurrence, and whether its end was dropped. */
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

const recordsIn = (host: UiHost, task: Pick<Task, "id">) => recordsOf(host.app.store.state.occurrenceRecords, task.id);

/** A date and its time inside a sentence: "Wed, Dec 30 at 18:00". */
const dateAtTime = (spec: DateSpec, ctx: Pick<QueryContext, "zone" | "today">): string => absoluteDateSpec(spec, ctx.zone, ctx.today, " at ");

/**
 * The Undo notice of a write that moved a date of a repeating task, in the words of what came of it: the repeat goes on
 * from there, the date alone stands on another day, or it is back on its own. False when `result` moved no date.
 */
export function notifyMoved(host: UiHost, patch: TaskPatch, { task, reanchored }: TaskResult, label: string, mark: number): boolean {
	const date = patch.occurrence?.date;
	if (reanchored !== undefined) notifyReanchored(host, task, reanchored, label, mark);
	else if (date === undefined) return false;
	else {
		const ctx = host.app.queryContext();
		const records = recordsIn(host, task);
		const spec = isRepeatingTask(task) ? task.scheduled : occurrenceSpec(task, date, ctx, records);
		const isBack = isRepeatingTask(task) ? sameDateSpec(spec, task.repeat.start) : movedFrom(task, date, ctx, records) === null;
		const to = isBack ? `back to ${absoluteDate(dateSpecDate(spec, ctx.zone), ctx.today)}` : `to ${dateAtTime(spec, ctx)}`;
		host.notifyUndo(`Moved "${task.title}" ${to}.`, label, mark);
	}
	return true;
}

/** What `date` of a repeating task shows while it can still move, being the current date or a coming one; else null. */
export function movableSpec(host: UiHost, task: Task, date: LocalDate): DateSpec | null {
	const kind = task.recurrence === null ? null : host.app.tasks.dayKind(task.id, date);
	return kind === "current" || kind === "future" ? occurrenceSpec(task, date, host.app.queryContext(), recordsIn(host, task)) : null;
}

/** Why `date` cannot move to `to` at all, neither alone nor with the later ones; null when it can. */
export function moveRefusal(choices: MoveChoices): string | null {
	return choices.later === null ? null : choices.only;
}

/**
 * The one way to a new date for a repeating task: what `patch` becomes before it is written, or null for "write nothing".
 * Every caller comes here through `writeTask`. `day` is the date that moves, else the current one.
 *
 * - The date it shows already: the patch without the date.
 * - The current date: asks whether it moves alone or with every later one, unless both come to the same.
 * - A coming date moves alone, so nothing is asked.
 * - A move that no choice allows is refused with a notice.
 *
 * A task that does not repeat keeps its patch, and so does a repeat that has ended: the service says why it is refused.
 */
export async function resolveMove(host: UiHost, taskId: ID, patch: TaskPatch, day?: LocalDate): Promise<TaskPatch | null> {
	const task = host.app.store.state.tasks.get(taskId);
	const to = patch.scheduled ?? null;
	if (task === undefined || to === null || patch.occurrence !== undefined) return patch;
	if (isRepeatingTask(task)) return resolveOwnMove(host, task, patch, to);
	// The date is gone with the repeat: never the schedule of the plain task that is left.
	if (task.recurrence === null) return day === undefined ? patch : null;
	const ctx = host.app.queryContext();
	const records = recordsIn(host, task);
	const current = currentOccurrence(task, records, ctx);
	const date = day ?? current;
	if (date === null) return patch;
	if (moveSameMoment(occurrenceSpec(task, date, ctx, records), to, ctx.zone)) {
		const { scheduled: _same, ...rest } = patch;
		return rest;
	}
	const choices = host.app.recurrence.moveChoices(taskId, date, to);
	const refusal = moveRefusal(choices);
	if (refusal !== null) {
		host.notify(refusal);
		return null;
	}
	const isSettled = date !== current || (choices.isSame && choices.later === null);
	const scope = isSettled ? (date === current ? "later" : "only") : await askScope(host, { ...task, recurrence: task.recurrence }, date, to, choices);
	return scope === null ? null : { ...patch, occurrence: { date, scope } };
}

/**
 * `resolveMove` for a task that keeps its repeat itself: only the date it is on moves, to any day. Alone it changes where
 * the task is shown; with the later ones the repeat starts again there, which the question words as the write does it.
 * Nothing is asked when both come to the same repeat.
 */
async function resolveOwnMove(host: UiHost, task: RepeatingTask, patch: TaskPatch, to: DateSpec): Promise<TaskPatch | null> {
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
 * choice says what it does (`lines`), or why it cannot be picked (`refused`). One question at a time: a drag that began by
 * leaving a date field, whose entry asks, does not ask a second one on top.
 */
async function chooseScope(host: UiHost, task: Pick<Task, "title">, to: DateSpec, lines: Record<MoveScope, string>, refused: Partial<Record<MoveScope, string | null>> = {}): Promise<MoveScope | null> {
	if (asking.has(host)) return null;
	const ctx = host.app.queryContext();
	const option = (label: string, value: MoveScope) => ({ label, value, description: refused[value] ?? lines[value], disabled: (refused[value] ?? null) !== null });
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

/** Asks whether the current `date` of a series moves to `to` alone or with every later one (`chooseScope`). */
async function askScope(host: UiHost, task: Task & { recurrence: Recurrence }, date: LocalDate, to: DateSpec, choices: MoveChoices): Promise<MoveScope | null> {
	const ctx = host.app.queryContext();
	const records = recordsIn(host, task);
	const rec = task.recurrence;
	// The next one to do: a date done or skipped ahead of time is over.
	const settled = new Set(records.map((r) => r.occurrenceDate));
	let next = nextDateOf(task, records, date, ctx);
	while (next !== null && settled.has(next)) next = nextDateOf(task, records, next, ctx);
	const stays = next === null ? "The repeat stays as it is." : `The next one stays on ${dateAtTime(occurrenceSpec(task, next, ctx, records), ctx)}.`;
	// The rule the repeat will have: on its own day it goes on at the new time, else it starts again there.
	const { kept, isRestart } = laterMove(task, records, date, to, ctx);
	const target = dateSpecWallDate(kept);
	const rule = isRestart ? restartedRule(rec, date, kept, ctx) : ruleAtTimeOf(ruleAt(rec, date), kept);
	return chooseScope(host, task, to, { only: stays, later: repeatsFrom(rule, isRestart ? target : rec.anchor, target, to, ctx) }, choices);
}

/** " for Wed, Sep 30": the day of the occurrence `date` in the display zone, as the row and the details name it. */
function dateText(host: UiHost, task: Task, date: LocalDate | null): string {
	const ctx = host.app.queryContext();
	if (date === null) return "";
	// A task that keeps its repeat itself is read as it was before the write: it showed this day.
	const day = isRepeatingTask(task) ? dateSpecDate(task.scheduled, ctx.zone) : occurrenceDay(task, date, ctx, recordsIn(host, task));
	return ` for ${formatDate(day, ctx.today)}`;
}
const ENDED_TEXT = " The series has ended.";

/**
 * The occurrence behind the schedule a row shows, a moved one by the date it was moved from; the current one when it shows
 * none. A task that keeps its repeat itself stands for one date, wherever it shows it: the services refuse the write of a
 * row that was drawn before the task went on from it.
 */
function shownDate(host: UiHost, task: Task, shown: DateSpec | null): LocalDate | undefined {
	if (isRepeatingTask(task)) return dateSpecWallDate(task.repeat.start);
	return shown === null ? undefined : occurrenceDateOf(task, recordsIn(host, task), shown, host.app.queryContext());
}

/**
 * Completes the occurrence the row, card or pane `shown` (its effective schedule): the checkbox of an open repeating
 * task. The series stays, with its next date; the notice tells when it ended. A row drawn before midnight still
 * completes the date it shows. The details pane, which knows the occurrence, gives its date (`day`).
 */
export function completeOccurrence(host: UiHost, task: Task, shown: DateSpec | null, day?: LocalDate): Promise<boolean> {
	return runWrite(
		host,
		() => host.app.recurrence.complete(task.id, day ?? shownDate(host, task, shown)),
		(r) => {
			const result = r as RecurrenceResult;
			return `Completed "${task.title}"${dateText(host, task, result.date)}.${result.seriesEnded ? ENDED_TEXT : ""}`;
		},
	);
}

/** Skips the occurrence shown, as `completeOccurrence` completes it. */
export function skipOccurrence(host: UiHost, task: Task, shown: DateSpec | null): Promise<boolean> {
	return runWrite(
		host,
		() => host.app.recurrence.skip(task.id, shownDate(host, task, shown)),
		(r) => `Skipped "${task.title}"${dateText(host, task, (r as RecurrenceResult).date)}.${(r as RecurrenceResult).seriesEnded ? ENDED_TEXT : ""}`,
	);
}

/** Removes the record of one occurrence of the Completed history. */
export function reopenOccurrence(host: UiHost, task: Task, date: LocalDate): Promise<boolean> {
	return runWrite(
		host,
		() => host.app.recurrence.reopen(task.id, date),
		() => `Reopened "${task.title}"${dateText(host, task, date)}.`,
	);
}

/** "Stop repeating": after a confirmation, the series ends and its history stays in Completed. */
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
			const from = task.recurrence?.anchor ?? (kept == null ? anchor : ruleDate(kept));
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
