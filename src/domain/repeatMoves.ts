import { requireEndInSeries, requireRepeatEnd, requireRepeatRule, restartedRule, seriesAnchor, singleVersionRecurrence } from "./recurrence";
import { firstDate, type MoveMoment, namedRule, nextRepeat, type Repeat, type RepeatTask, requireRepeat, writeRepeat } from "./repeat";
import { sameJson } from "./text";
import { dateSpecDate, dateSpecWallDate } from "./time";
import type { DateSpec, ID, Instant, LocalDate, RepeatEnd, RepeatRule, WeekStart } from "./types";

// What happens to a repeating task: done, skipped, moved, changed, no longer repeating. Each move returns the new task and
// writes nothing. A repeating task is a normal task that goes on to its next date: a completed one leaves a completed
// copy behind, a skipped or missed one nothing. Its subtasks are other tasks: whoever writes the move unchecks them.

/** A task that repeats: it always has a date, and is not itself a completed day of a repeat. */
export type RepeatingTask = RepeatTask & { repeat: Repeat; scheduled: DateSpec; repeatOf?: never };

/** The task when nothing is left to repeat: done, and a plain task. */
export const finishedTask = (task: RepeatTask, now: Instant): RepeatTask => ({ ...task, repeat: null, status: "completed", completedAt: now, modifiedAt: now });

/** The task goes on to its next date, without the note of the day it was on, and leaves nothing behind. On its last date it is completed. */
export function skipRepeat(task: RepeatingTask, at: MoveMoment): RepeatTask {
	const repeat = nextRepeat(task.repeat, at);
	if (repeat === null) return finishedTask(task, at.now);
	return { ...task, repeat, scheduled: repeat.start, descriptionNote: null, modifiedAt: at.now };
}

/**
 * The task is done. A completed copy, a plain task with the id `copyId`, stays on the date the task showed, with its note,
 * list and tags; the task goes on to the next date. On its last date the task itself is completed, without a copy. The
 * completed one names the repeat and the date of the rule it was.
 */
export function completeRepeat(task: RepeatingTask, copyId: ID, at: MoveMoment): { task: RepeatTask; copy: RepeatTask | null } {
	const next = skipRepeat(task, at);
	const repeatOf = { taskId: task.id, date: dateSpecWallDate(task.repeat.start) };
	if (next.repeat === null) return { task: { ...next, repeatOf }, copy: null };
	return { task: next, copy: { ...finishedTask(task, at.now), id: copyId, repeatOf } };
}

/** Only the date the task is on moves to `to`: the repeat stays as it is, and with it every later date. */
export function moveOneDate(task: RepeatingTask, to: DateSpec, now: Instant): RepeatingTask {
	return { ...task, scheduled: to, modifiedAt: now };
}

/**
 * The date the task is on and every later one move: the repeat starts again on `to`, at its time, with the weekday or the
 * day of the month that moved. It keeps its end; an end date before `to` goes.
 */
export function moveLaterDates(task: RepeatingTask, to: DateSpec, { now, zone }: MoveMoment): RepeatingTask {
	const { rule, end } = requireRepeat(task.repeat);
	const from = dateSpecWallDate(task.repeat.start);
	const date = dateSpecWallDate(to);
	const moved = restartedRule(singleVersionRecurrence(from, rule), from, to, { zone, weekStart: "MO" });
	return { ...task, repeat: writeRepeat(moved, end.kind === "date" && end.date < date ? { kind: "never" } : end, date), scheduled: to, modifiedAt: now };
}

/** The repeat of `rule` from `from` on: its first date there is its start. Refused when the end leaves it none. */
function repeatFrom(rule: RepeatRule, end: RepeatEnd, from: LocalDate): Repeat {
	const anchor = seriesAnchor(from, rule);
	const series = singleVersionRecurrence(anchor, { ...namedRule(rule, anchor), afterCompletion: false }, end);
	requireEndInSeries(end, series, "MO");
	return writeRepeat(namedRule(rule, anchor), end, firstDate(series, anchor)!);
}

/**
 * The task repeats by `rule` from the date it shows: the first date from there on is the new one, and the task is on it.
 * `end` counts from there too; without one the repeat keeps its end. The same rule with another end moves nothing, and no
 * change at all returns the task itself. A weekly rule without a week start keeps the one of the rule it replaces, else
 * takes `weekStart`.
 */
export function changeRepeat(task: RepeatingTask, rule: RepeatRule, end: RepeatEnd | undefined, at: MoveMoment & { weekStart: WeekStart }): RepeatTask {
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

/** The task no longer repeats and keeps the date it is on. */
export function neverRepeat(task: RepeatingTask, now: Instant): RepeatTask {
	return { ...task, repeat: null, modifiedAt: now };
}

/** The task no longer repeats and is completed. */
export function stopRepeat(task: RepeatingTask, now: Instant): RepeatTask {
	return finishedTask(task, now);
}
