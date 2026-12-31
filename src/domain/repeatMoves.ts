import { invalidValue } from "./errors";
import { firstDate, movedRule, repeatEndProblem, requireRepeatEnd, requireRepeatRule, ruleSpec, seriesAnchor, SUBTASK_REPEAT_TEXT } from "./recurrence";
import { type MoveMoment, namedRule, nextRepeat, requireRepeat, type ShownDay, writeRepeat } from "./repeat";
import { sameJson } from "./text";
import { dateSpecDate, dateSpecWallDate, daysBetween, wallClockOf } from "./time";
import { type DateSpec, type ID, type Instant, type LocalDate, type Repeat, type RepeatEnd, type RepeatRule, type Task, type Weekday, WEEKDAYS, type WeekStart } from "./types";

// What happens to a repeating task: done, skipped, moved, changed, no longer repeating. Each move returns the new task and
// writes nothing. A repeating task is a normal task that goes on to its next date: a completed one leaves a completed
// copy behind, a skipped or missed one nothing. Its subtasks are other tasks: whoever writes a move to a next date unchecks them.

/** A task that repeats: it always has a date. */
export type RepeatingTask = Task & { repeat: Repeat; scheduled: DateSpec };

export const isRepeatingTask = (task: Task): task is RepeatingTask => task.repeat !== null;

/** The task when nothing is left to repeat: done, and a plain task. */
export const finishedTask = (task: Task, now: Instant): Task => ({ ...task, repeat: null, status: "completed", completedAt: now, modifiedAt: now });

/** The task goes on to its next date, without the note of the day it was on, and leaves nothing behind. On its last date it is completed. */
export function skipRepeat(task: RepeatingTask, at: MoveMoment): Task {
	const repeat = nextRepeat(task.repeat, at);
	if (repeat === null) return finishedTask(task, at.now);
	return { ...task, repeat, scheduled: repeat.start, descriptionNote: null, modifiedAt: at.now };
}

/**
 * The task is done. A completed copy, a plain task with the id `copyId`, stays on the date the task showed, with its note,
 * list and tags; the task goes on to the next date. On its last date the task itself is completed, without a copy. The
 * completed one names the repeat and the date of the rule it was.
 */
export function completeRepeat(task: RepeatingTask, copyId: ID, at: MoveMoment): { task: Task; copy: Task | null } {
	const next = skipRepeat(task, at);
	const repeatOf = { taskId: task.id, date: dateSpecWallDate(task.repeat.start) };
	if (next.repeat === null) return { task: { ...next, repeatOf }, copy: null };
	return { task: next, copy: { ...finishedTask(task, at.now), id: copyId, repeatOf } };
}

/** Only the date the task is on moves to `to`: the repeat stays as it is, and with it every later date. */
export function moveOneDate(task: RepeatingTask, to: DateSpec, now: Instant): RepeatingTask {
	return { ...task, scheduled: to, modifiedAt: now };
}

/** `rule` at the time and zone of `spec`; all day when it has none. */
export function ruleAtTimeOf(rule: RepeatRule, spec: DateSpec): RepeatRule {
	return spec.kind === "datetime" ? { ...rule, time: wallClockOf(spec.local), tz: spec.tz } : { ...rule, time: null, tz: null };
}

/**
 * The rule of a repeat that starts again on `to`, where its date `from` moves: on the day and at the time of `to`. It is
 * then in the zone of `to` (the display zone for a day without a time), where the picked weekdays of a rule timed elsewhere
 * show a day before or after their own: they are named as they show there, so the ones that stay stay on their days. One
 * shift serves all of them: that of the date that moves.
 *
 * A rule for every second week or more counts whole weeks. There a weekday that stays and shows in the week before or
 * after its own would come a whole week away under its new name, so the weekdays keep their names: a day off, as up to 0.7.0.
 */
function restartedRule(rule: RepeatRule, from: LocalDate, to: DateSpec, zone: string): RepeatRule {
	const date = dateSpecWallDate(to);
	const shownFrom = dateSpecDate(ruleSpec(rule, from), to.kind === "datetime" ? to.tz : zone);
	const shift = daysBetween(from, shownFrom);
	const named = ruleAtTimeOf(movedRule(rule, from, date), to);
	if (shift === 0 || rule.freq !== "weekly" || rule.weekdays === null) return named;
	const k = WEEKDAYS.length;
	const shown = (d: Weekday) => WEEKDAYS[(WEEKDAYS.indexOf(d) + shift + k) % k]!;
	const days = rule.weekdays.map(shown);
	const moved = movedRule({ ...rule, weekdays: WEEKDAYS.filter((d) => days.includes(d)) }, shownFrom, date);
	const first = WEEKDAYS.indexOf(rule.weekStart ?? "MO");
	const leavesWeek = (d: Weekday) => {
		const place = ((WEEKDAYS.indexOf(d) - first + k) % k) + shift;
		return place < 0 || place >= k;
	};
	if (rule.interval > 1 && rule.weekdays.some((d) => leavesWeek(d) && moved.weekdays!.includes(shown(d)))) return named;
	return ruleAtTimeOf(moved, to);
}

/**
 * The repeat started again on `to`, at its time, with the weekday or the day of the month that moved. It keeps its end; an
 * end date before `to` goes.
 */
export function restartedRepeat(repeat: Repeat, to: DateSpec, zone: string): Repeat {
	const { rule, anchor, end } = requireRepeat(repeat);
	const date = dateSpecWallDate(to);
	return writeRepeat(restartedRule(rule, anchor, to, zone), end.kind === "date" && end.date < date ? { kind: "never" } : end, date);
}

/** The date the task is on and every later one move: the repeat starts again on `to` (`restartedRepeat`). */
export function moveLaterDates(task: RepeatingTask, to: DateSpec, { now, zone }: Pick<MoveMoment, "now" | "zone">): RepeatingTask {
	return { ...task, repeat: restartedRepeat(task.repeat, to, zone), scheduled: to, modifiedAt: now };
}

/** The repeat of `rule` from `from` on: its first date there is its start. Refused when the end leaves it none. */
function repeatFrom(rule: RepeatRule, end: RepeatEnd, from: LocalDate): Repeat {
	const anchor = seriesAnchor(from, rule);
	const series = { rule: namedRule(rule, anchor), anchor, end };
	const first = firstDate(series, anchor);
	if (first === null) invalidValue(repeatEndProblem(end, series)!);
	return writeRepeat(series.rule, end, first);
}

/**
 * The task repeats by `rule` from the date it shows: the first date from there on is the new one, and the task is on it.
 * `end` counts from there too; without one the repeat keeps its end. The same rule with another end moves nothing, and no
 * change at all returns the task itself. A weekly rule without a week start keeps the one of the rule it replaces, else
 * takes `weekStart`.
 */
export function changeRepeat(task: RepeatingTask, rule: RepeatRule, end: RepeatEnd | undefined, at: MoveMoment & { weekStart: WeekStart }): Task {
	const known = requireRepeat(task.repeat);
	const next = requireRepeatRule(rule, known.rule.weekStart ?? at.weekStart);
	const nextEnd = end === undefined ? known.end : requireRepeatEnd(end, known.end);
	// A yearly rule has no day of its own. One on February 29 that is on February 28 this year stays on February 29.
	if (next.freq === "yearly" && known.rule.freq === "yearly") next.monthly = known.rule.monthly;
	const start = dateSpecWallDate(task.repeat.start);
	if (sameJson(writeRepeat(next, known.end, start), writeRepeat(known.rule, known.end, start))) {
		return sameJson(nextEnd, known.end) ? task : { ...task, repeat: repeatFrom(next, nextEnd, start), modifiedAt: at.now };
	}
	const repeat = repeatFrom(next, nextEnd, dateSpecDate(task.scheduled, next.tz ?? at.zone));
	return { ...task, repeat, scheduled: repeat.start, modifiedAt: at.now };
}

/**
 * The repeat a task on `scheduled` gets by `rule`, or one without a date: its first date from that day, else from today,
 * on, at the time of the rule, else that of `scheduled`. Refused when the end leaves it none.
 */
export function newRepeat(scheduled: DateSpec | null, rule: RepeatRule, end: RepeatEnd | undefined, { today, zone, weekStart }: ShownDay & { weekStart: WeekStart }): Repeat {
	const own = requireRepeatRule(rule, weekStart);
	const isTimed = scheduled?.kind === "datetime" && own.time === null;
	// At the time of `scheduled` its own wall date is the first one, so that it is that moment.
	const from = scheduled === null ? today : isTimed ? dateSpecWallDate(scheduled) : dateSpecDate(scheduled, zone);
	return repeatFrom(isTimed ? ruleAtTimeOf(own, scheduled) : own, end === undefined ? { kind: "never" } : requireRepeatEnd(end), from);
}

/**
 * A task that does not repeat does so by `rule` (`newRepeat`), and is on its first date. It is open, has no deadline, and is
 * no longer a completed day of another repeat.
 */
export function startRepeat(task: Task, rule: RepeatRule, end: RepeatEnd | undefined, at: MoveMoment & { weekStart: WeekStart }): Task {
	if (task.parentId !== null) invalidValue(SUBTASK_REPEAT_TEXT);
	const repeat = newRepeat(task.scheduled, rule, end, at);
	const { repeatOf: _day, ...rest } = task;
	return { ...rest, repeat, scheduled: repeat.start, deadline: null, status: "open", completedAt: null, modifiedAt: at.now };
}

/** The task no longer repeats and keeps the date it is on. */
export function neverRepeat(task: RepeatingTask, now: Instant): Task {
	return { ...task, repeat: null, modifiedAt: now };
}

/** The task no longer repeats and is completed. */
export function stopRepeat(task: RepeatingTask, now: Instant): Task {
	return finishedTask(task, now);
}
