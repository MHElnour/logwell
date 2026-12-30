import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { firstDate, normalizeRepeatRule, seriesAnchor } from "../../src/domain/recurrence";
import { type MoveMoment, namedRule, readRepeat, repeatDates, writeRepeat } from "../../src/domain/repeat";
import { changeRepeat, completeRepeat, moveLaterDates, moveOneDate, neverRepeat, newRepeat, type RepeatingTask, restartedRepeat, skipRepeat, stopRepeat } from "../../src/domain/repeatMoves";
import type { DateSpec, Repeat, RepeatEnd, RepeatRule, Task, WeekStart, Weekday } from "../../src/domain/types";
import { addDays, dateSpecDate, dateSpecWallDate } from "../../src/domain/time";
import { firstOf } from "../helpers";
import { at, day, makeTask } from "../persistence/fixtures";
import { caseArb } from "./repeat-arbitraries";
import { rule } from "./recurrence-fixtures";

// What happens to a repeating task that is a normal task: done, skipped, moved, changed, no longer repeating.

const ZONE = "Europe/Berlin";
const never: RepeatEnd = { kind: "never" };
const until = (date: string): RepeatEnd => ({ kind: "date", date });
const times = (count: number): RepeatEnd => ({ kind: "count", count });
const weekly = (weekdays: RepeatRule["weekdays"], patch: Partial<RepeatRule> = {}): RepeatRule => rule({ freq: "weekly", weekdays, ...patch });
const monthly = (n: number): RepeatRule => rule({ freq: "monthly", monthly: { kind: "day", day: n } });
const NOTE = { path: "Gym.md", linkedAt: "2026-10-01T08:00:00.000Z" };

/** A task that repeats by `r` and stands for the date `start`; it shows that date unless `scheduled` says another one. */
function task(r: RepeatRule, start: string, end: RepeatEnd = never, scheduled?: DateSpec): RepeatingTask {
	const plain = makeTask("t1", { descriptionNote: NOTE, tagKeys: ["sport"], categoryId: "home", sectionId: "s-1", priority: 2, plannedDurationMin: 45 });
	const repeat = writeRepeat(r, end, start);
	return { ...plain, repeat, scheduled: scheduled ?? repeat.start };
}

const moment = (today: string, time = "12:00", zone = ZONE): MoveMoment & { weekStart: WeekStart } => ({ now: `${today}T${time}:00.000Z`, today, zone, weekStart: "MO" });
const NOW = moment("2026-10-05");
/** The date a task is on, its rule and the date it stands for. */
const state = (t: Task) => (t.repeat === null ? { on: t.scheduled, status: t.status } : { on: t.scheduled, rule: t.repeat.rule, from: t.repeat.start });
const coming = (t: Task, n = 3): string[] => firstOf(repeatDates(t.repeat!, "2026-01-01"), n).map(dateSpecWallDate);

describe("completing a repeating task", () => {
	it("leaves a completed plain copy on the date it showed, and goes on without its note", () => {
		const before = task(weekly(["MO"], { time: "09:00", tz: ZONE }), "2026-10-05");
		const { task: after, copy } = completeRepeat(before, "copy-1", NOW);
		expect(copy).toEqual({ ...before, id: "copy-1", repeat: null, status: "completed", completedAt: NOW.now, modifiedAt: NOW.now, repeatOf: { taskId: before.id, date: "2026-10-05" } });
		const next = at("2026-10-12", "09:00");
		expect(after).toEqual({ ...before, repeat: { rule: before.repeat.rule, start: next }, scheduled: next, descriptionNote: null, modifiedAt: NOW.now });
	});

	it("the copy of a date moved alone names the date of the rule, not the one it showed", () => {
		const moved = moveOneDate(task(weekly(["MO"], { time: "23:30", tz: "America/New_York" }), "2026-10-05"), at("2026-10-07", "18:00"), NOW.now);
		expect(completeRepeat(moved, "copy-1", moment("2026-10-07")).copy).toMatchObject({ scheduled: at("2026-10-07", "18:00"), repeatOf: { taskId: moved.id, date: "2026-10-05" } });
	});

	it("does not come back on the date it was moved from", () => {
		const moved = moveOneDate(task(weekly(["MO"]), "2026-10-12"), day("2026-10-09"), NOW.now);
		for (const after of [completeRepeat(moved, "copy-1", NOW).task, skipRepeat(moved, NOW)]) expect(after.scheduled).toEqual(day("2026-10-19"));
	});

	it("skipping goes to the same date and leaves no copy", () => {
		const before = task(weekly(["MO"]), "2026-10-05");
		expect(skipRepeat(before, NOW)).toEqual(completeRepeat(before, "copy-1", NOW).task);
	});

	it.each<[string, RepeatingTask, MoveMoment, DateSpec, string]>([
		["late: the next date from today on", task(rule(), "2026-10-01"), NOW, day("2026-10-05"), "FREQ=DAILY"],
		["early: the date after its own", task(weekly(["MO"]), "2026-10-12"), NOW, day("2026-10-19"), "FREQ=WEEKLY;BYDAY=MO"],
		["after its date moved alone: the next one of the rule", task(weekly(["MO"]), "2026-10-05", never, at("2026-10-07", "18:00")), moment("2026-10-07"), day("2026-10-12"), "FREQ=WEEKLY;BYDAY=MO"],
		["counted from completion: from the day it is done", task(rule({ interval: 3, afterCompletion: true }), "2026-10-01"), NOW, day("2026-10-08"), "FREQ=DAILY;INTERVAL=3"],
		["counted from completion, before its date: from the day it is done too", task(rule({ interval: 3, afterCompletion: true }), "2026-10-07"), NOW, day("2026-10-08"), "FREQ=DAILY;INTERVAL=3"],
		["counted from completion, long before its date: whole intervals from the day it is done, past its date", task(rule({ interval: 3, afterCompletion: true }), "2026-10-20"), NOW, day("2026-10-23"), "FREQ=DAILY;INTERVAL=3"],
		["counted from completion on the 31st, once more: each step from that day", task(rule({ freq: "monthly", afterCompletion: true }), "2027-02-28"), moment("2027-01-31"), day("2027-03-31"), "FREQ=MONTHLY"],
		// 01:00 on May 2 in Los Angeles is ahead of a completion on May 2 in Tokyo, which is still May 1 there.
		["counted from completion, in a zone behind the one of the app", task(rule({ time: "01:00", tz: "America/Los_Angeles", afterCompletion: true }), "2026-05-02"), moment("2026-05-02", "01:00", "Asia/Tokyo"), at("2026-05-03", "01:00", "America/Los_Angeles"), "FREQ=DAILY"],
		["counted from completion on the 31st: the last day of a shorter month", task(rule({ freq: "monthly", afterCompletion: true }), "2026-08-31"), moment("2026-08-31"), day("2026-09-30"), "FREQ=MONTHLY"],
		["counted from completion with a time: from the day in the zone of the time", task(rule({ time: "20:00", tz: "America/New_York", afterCompletion: true }), "2026-10-04"), moment("2026-10-05", "02:00"), at("2026-10-05", "20:00", "America/New_York"), "FREQ=DAILY"],
		["counted from completion with a count: one time less", task(rule({ afterCompletion: true }), "2026-10-05", times(3)), NOW, day("2026-10-06"), "FREQ=DAILY;COUNT=2"],
		["with a count: less by the dates it passes", task(rule(), "2026-10-02", times(9)), NOW, day("2026-10-05"), "FREQ=DAILY;COUNT=6"],
		["at a time the clock change skips: the time stays", task(rule({ time: "02:30", tz: ZONE }), "2026-03-28"), moment("2026-03-28"), at("2026-03-29", "02:30"), "FREQ=DAILY"],
		["on the 31st: the last day of a shorter month", task(monthly(31), "2026-08-31"), moment("2026-08-31"), day("2026-09-30"), "FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1"],
	])("%s", (_name, before, when, on, text) => {
		expect(state(completeRepeat(before, "copy-1", when).task)).toEqual({ on, rule: text, from: on });
	});

	it.each<[string, RepeatingTask, MoveMoment]>([
		["its end date is reached", task(rule(), "2026-10-05", until("2026-10-05")), NOW],
		["its count is used up", task(rule(), "2026-10-05", times(1)), NOW],
		["the missed dates used up its count", task(rule(), "2026-09-01", times(3)), NOW],
		["its count from completion is used up", task(rule({ afterCompletion: true }), "2026-10-05", times(1)), NOW],
		["it counts from completion and the next date is after the end", task(rule({ interval: 3, afterCompletion: true }), "2026-10-05", until("2026-10-07")), NOW],
		["it counts from completion and the first date after its own is after the end", task(rule({ interval: 3, afterCompletion: true }), "2026-10-08", until("2026-10-10")), NOW],
		["it counts from completion and is done after the end", task(rule({ afterCompletion: true }), "2026-10-01", until("2026-10-02")), NOW],
	])("is completed itself, without a copy, when %s", (_name, before, when) => {
		const { task: after, copy } = completeRepeat(before, "copy-1", when);
		expect(copy).toBeNull();
		const over = { ...before, repeat: null, status: "completed", completedAt: when.now, modifiedAt: when.now };
		expect(after).toEqual({ ...over, repeatOf: { taskId: before.id, date: dateSpecWallDate(before.repeat.start) } });
		// Skipped, no day was done: nothing names the repeat.
		expect(skipRepeat(before, when)).toEqual(over);
	});
});

describe("a repeating task done or skipped again on the same day", () => {
	it.each<[string, RepeatingTask, string[]]>([
		["on fixed days", task(weekly(["MO", "FR"]), "2026-10-05", times(9)), ["2026-10-09", "2026-10-12", "2026-10-16"]],
		["counting from completion", task(rule({ interval: 3, afterCompletion: true }), "2026-10-05", times(9)), ["2026-10-08", "2026-10-11", "2026-10-14"]],
	])("%s goes on to a later date each time, and uses up one of a count", (_name, before, dates) => {
		for (const move of [(t: RepeatingTask) => completeRepeat(t, "copy", NOW).task, (t: RepeatingTask) => skipRepeat(t, NOW)]) {
			let current = before;
			dates.forEach((date, i) => {
				current = move(current) as RepeatingTask;
				expect(current.scheduled).toEqual(day(date));
				expect(readRepeat(current.repeat)?.end).toEqual(times(8 - i));
			});
		}
	});
});

describe("moving a repeating task", () => {
	it("only this date changes nothing but the date", () => {
		const before = task(weekly(["MO"]), "2026-10-05");
		expect(moveOneDate(before, at("2026-10-07", "18:00"), NOW.now)).toEqual({ ...before, scheduled: at("2026-10-07", "18:00"), modifiedAt: NOW.now });
	});

	it.each<[string, RepeatingTask, DateSpec, string]>([
		["the weekday", task(weekly(["MO"]), "2026-10-05"), day("2026-10-07"), "FREQ=WEEKLY;BYDAY=WE"],
		["only the weekday that moved", task(weekly(["MO", "FR"]), "2026-10-05"), day("2026-10-07"), "FREQ=WEEKLY;BYDAY=WE,FR"],
		["the weekday of the rule, after its date moved alone", task(weekly(["MO", "FR"]), "2026-10-05", never, day("2026-10-06")), day("2026-10-07"), "FREQ=WEEKLY;BYDAY=WE,FR"],
		["the weekday that moved, of weekdays that show a day later here", task(weekly(["MO", "TH"], { time: "23:00", tz: "America/New_York" }), "2026-10-05"), at("2026-10-07", "09:00"), "FREQ=WEEKLY;BYDAY=WE,FR"],
		["the weeks, for a rule every 2 weeks", task(weekly(["MO"], { interval: 2, weekStart: "SU" }), "2026-10-05"), day("2026-10-12"), "FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=MO"],
		["the day of the month", task(monthly(15), "2026-10-15"), day("2026-10-20"), "FREQ=MONTHLY;BYMONTHDAY=20"],
		["nothing of the 31st when only the time changes on a shorter month's last day", task(monthly(31), "2026-09-30"), at("2026-09-30", "09:00"), "FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1"],
		["nothing of February 29 when only the time changes on February 28", task(rule({ freq: "yearly", monthly: { kind: "day", day: 29 } }), "2027-02-28"), at("2027-02-28", "09:00"), "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1"],
		["February 29 to another day", task(rule({ freq: "yearly" }), "2028-02-29"), day("2028-03-05"), "FREQ=YEARLY"],
		["the first date when it counts from completion", task(rule({ interval: 3, afterCompletion: true }), "2026-10-05", times(4)), day("2026-10-09"), "FREQ=DAILY;INTERVAL=3;COUNT=4"],
		["not the count of what is left", task(rule(), "2026-10-05", times(6), day("2026-10-02")), day("2026-10-08"), "FREQ=DAILY;COUNT=6"],
		["an end date after it to the same one", task(rule(), "2026-10-05", until("2026-10-20")), day("2026-10-08"), "FREQ=DAILY;UNTIL=20261020"],
		["an end date it gets a time for", task(rule(), "2026-10-05", until("2026-10-20")), at("2026-10-08", "09:00"), "FREQ=DAILY;UNTIL=20261020T215959Z"],
		["an end date before it to none", task(rule(), "2026-10-05", until("2026-10-07")), day("2026-10-08"), "FREQ=DAILY"],
	])("with all later ones moves %s", (_name, before, to, text) => {
		const after = moveLaterDates(before, to, NOW);
		expect(state(after)).toEqual({ on: to, rule: text, from: to });
		expect(readRepeat({ ...after.repeat })).not.toBeNull();
		expect(after).toEqual({ ...before, repeat: after.repeat, scheduled: to, modifiedAt: NOW.now });
	});
});

// A moved date starts the repeat again, in the zone the new value is in.
describe("the weekdays of a repeat moved from another zone", () => {
	const NEW_YORK = "America/New_York";
	const restarted = (repeat: Repeat, to: DateSpec, zone: string) => {
		const after = restartedRepeat(repeat, to, zone);
		return { after, weekdays: readRepeat(after)!.rule.weekdays };
	};

	// Monday Oct 5 to Sunday Oct 11, 2026.
	const timed = (weekdays: Weekday[], time: string, tz: string, start: string) => writeRepeat(weekly(weekdays, { time, tz }), never, start);
	it.each<[string, Repeat, DateSpec, string, Weekday[]]>([
		// Tuesday and Thursday 01:00 in Berlin show on Monday and Wednesday 19:00 in New York; the Wednesday one goes to Friday.
		["shown the day before their own", timed(["TU", "TH"], "01:00", ZONE, "2026-10-08"), at("2026-10-09", "19:00", NEW_YORK), NEW_YORK, ["MO", "FR"]],
		// Monday and Wednesday 23:00 in New York show on Tuesday and Thursday 05:00 in Berlin; the Thursday one goes to Saturday.
		["shown the day after their own", timed(["MO", "WE"], "23:00", NEW_YORK, "2026-10-07"), at("2026-10-10", "05:00"), ZONE, ["TU", "SA"]],
		["shown the day before their own, round the week", timed(["MO", "WE"], "01:00", ZONE, "2026-10-07"), at("2026-10-08", "19:00", NEW_YORK), NEW_YORK, ["TH", "SU"]],
		["shown the day before their own, and made all day", timed(["TU", "TH"], "01:00", ZONE, "2026-10-08"), day("2026-10-09"), NEW_YORK, ["MO", "FR"]],
		["shown the day before their own, moved onto the other day as it shows", timed(["TU", "TH"], "01:00", ZONE, "2026-10-08"), at("2026-10-12", "19:00", NEW_YORK), NEW_YORK, ["MO", "WE"]],
		["in the display zone", timed(["TU", "TH"], "19:00", ZONE, "2026-10-08"), at("2026-10-09", "19:00"), ZONE, ["TU", "FR"]],
		["in another zone but shown on their own day", timed(["TU", "TH"], "12:00", NEW_YORK, "2026-10-08"), at("2026-10-09", "18:00"), ZONE, ["TU", "FR"]],
	])("#349: a moved repeat keeps its other weekdays on the days they show, %s", (_name, before, to, zone, weekdays) => {
		expect(restarted(before, to, zone)).toEqual({ after: { rule: `FREQ=WEEKLY;BYDAY=${weekdays.join(",")}`, start: to }, weekdays });
	});

	// Every second week counts whole weeks from the week of the first date. Wednesday and Sunday 23:00 in New York show on
	// Thursday and Monday 05:00 in Berlin. Where the week starts on Monday, that Monday is in the week after its own Sunday:
	// named Monday, it would come a whole week away. The Thursday of Oct 8 goes to Friday.
	const shownDays = (repeat: Repeat, n: number) => firstOf(repeatDates(repeat, "2026-10-01"), n).map((spec) => dateSpecDate(spec, ZONE));
	it.each<[string, Weekday[], WeekStart, string[], Weekday[], string[]]>([
		[
			"a weekday that stays shows in the week after its own: the weekdays stay as they are named, a day off",
			["WE", "SU"],
			"MO",
			["2026-10-08", "2026-10-12", "2026-10-22", "2026-10-26", "2026-11-05", "2026-11-09"],
			["FR", "SU"],
			["2026-10-09", "2026-10-11", "2026-10-23", "2026-10-25", "2026-11-06", "2026-11-08"],
		],
		[
			"the week of the rule starts on Sunday, so none does: they are named as they show",
			["WE", "SU"],
			"SU",
			["2026-10-08", "2026-10-19", "2026-10-22", "2026-11-02", "2026-11-05"],
			["MO", "FR"],
			["2026-10-09", "2026-10-19", "2026-10-23", "2026-11-02", "2026-11-06"],
		],
		[
			"no weekday shows in another week: they are named as they show",
			["TU", "WE"],
			"MO",
			["2026-10-08", "2026-10-21", "2026-10-22", "2026-11-04", "2026-11-05"],
			["WE", "FR"],
			["2026-10-09", "2026-10-21", "2026-10-23", "2026-11-04", "2026-11-06"],
		],
	])("#349: a repeat on every second week moves with the later dates, and %s", (_name, weekdays, weekStart, before, moved, after) => {
		const repeat = writeRepeat(weekly(weekdays, { interval: 2, time: "23:00", tz: NEW_YORK, weekStart }), never, "2026-10-07");
		expect(shownDays(repeat, before.length)).toEqual(before);
		const next = restarted(repeat, at("2026-10-09", "05:00"), ZONE);
		expect(next.weekdays).toEqual(moved);
		expect(shownDays(next.after, after.length)).toEqual(after);
	});
});

describe("only this date, however often and wherever to", () => {
	const moveArb = fc.record({ days: fc.oneof(fc.integer({ min: -40, max: 40 }), fc.integer({ min: -400, max: 400 }), fc.constant(0)), at: fc.constantFrom(null, ["00:30", "Pacific/Kiritimati"], ["23:30", "America/Los_Angeles"]) });
	const stepArb = fc.record({ moves: fc.array(moveArb, { maxLength: 4 }), late: fc.oneof(fc.constant(0), fc.integer({ min: -20, max: 60 })), isSkipped: fc.boolean() });

	it("leaves the later dates, the count and the preview as they are without a move", async () => {
		const seen = { moves: 0, ends: 0, left: 0 };
		await fc.assert(
			fc.property(caseArb, fc.boolean(), fc.array(stepArb, { minLength: 3, maxLength: 8 }), fc.constantFrom("Europe/Berlin", "Pacific/Kiritimati", "America/Los_Angeles"), ({ anchor, r, end, weekStart }, fromDone, steps, zone) => {
				const stored = normalizeRepeatRule(fromDone ? { ...r, weekdays: null, monthly: null, afterCompletion: true } : r, weekStart);
				const start = seriesAnchor(anchor, stored);
				const first = firstDate({ rule: namedRule(stored, start), anchor: start, end }, start);
				fc.pre(first !== null);
				let still = task(namedRule(stored, start), first, end);
				let moved = still;
				for (const { moves, late, isSkipped } of steps) {
					const own = dateSpecWallDate(still.repeat.start);
					for (const { days, at: time } of moves) {
						const date = addDays(own, days);
						moved = moveOneDate(moved, time === null ? day(date) : at(date, time[0], time[1]), NOW.now);
						seen.moves++;
					}
					const shown = moved.scheduled;
					// Where only this date was moved the two differ in nothing but the date they show.
					expect(moved).toEqual({ ...still, scheduled: shown, modifiedAt: moved.modifiedAt });
					expect(firstOf(repeatDates(moved.repeat, own), 5)).toEqual(firstOf(repeatDates(still.repeat, own), 5));
					const when = moment(addDays(own, late), "12:00", zone);
					const [after, plain] = [completeRepeat(moved, "copy", when), completeRepeat(still, "copy", when)];
					expect(after.copy?.scheduled).toEqual(after.task.repeat === null ? undefined : shown);
					const [next, expected] = isSkipped ? [skipRepeat(moved, when), skipRepeat(still, when)] : [after.task, plain.task];
					if (expected.repeat === null) {
						expect(next).toEqual({ ...expected, scheduled: shown });
						seen.ends++;
						return;
					}
					expect(next).toEqual(expected);
					expect(next.scheduled).toEqual(next.repeat!.start);
					const [before, now] = [still.repeat, expected.repeat].map((x) => readRepeat(x)!.end);
					if (before!.kind === "count" && now!.kind === "count") {
						// The dates it passed are gone from the count: the last date stays the same on fixed days.
						expect(now!.count).toBeLessThan(before!.count);
						if (!fromDone) expect([...repeatDates(expected.repeat, own)].at(-1)).toEqual([...repeatDates(still.repeat, own)].at(-1));
						seen.left++;
					}
					still = moved = next as RepeatingTask;
				}
			}),
			{ numRuns: 500, seed: 20261233 },
		);
		expect(Math.min(seen.moves, seen.ends, seen.left)).toBeGreaterThan(100);
	});
});

describe("changing the repeat", () => {
	it.each<[string, RepeatingTask, RepeatRule, RepeatEnd | undefined, DateSpec, string, string[]]>([
		["starts on the date it shows, after a move to a later one", task(weekly(["MO"]), "2026-10-05", never, day("2026-10-07")), rule({ interval: 2 }), undefined, day("2026-10-07"), "FREQ=DAILY;INTERVAL=2", ["2026-10-07", "2026-10-09", "2026-10-11"]],
		["starts on the date it shows, after a move to an earlier one", task(weekly(["MO"]), "2026-10-05", times(4), day("2026-10-02")), rule(), undefined, day("2026-10-02"), "FREQ=DAILY;COUNT=4", ["2026-10-02", "2026-10-03", "2026-10-04"]],
		["starts on the first weekday from the date it shows on", task(weekly(["MO"]), "2026-10-05", never, day("2026-10-07")), weekly(["MO", "FR"]), undefined, day("2026-10-09"), "FREQ=WEEKLY;BYDAY=MO,FR", ["2026-10-09", "2026-10-12", "2026-10-16"]],
		["keeps a count above the largest one that can be set", task(rule(), "2026-10-05", times(1500)), rule({ interval: 2 }), undefined, day("2026-10-05"), "FREQ=DAILY;INTERVAL=2;COUNT=1500", ["2026-10-05", "2026-10-07", "2026-10-09"]],
		["keeps such a count that is handed back", task(rule(), "2026-10-05", times(1500)), rule({ interval: 2 }), times(1500), day("2026-10-05"), "FREQ=DAILY;INTERVAL=2;COUNT=1500", ["2026-10-05", "2026-10-07", "2026-10-09"]],
		["starts on the first weekday from there on", task(weekly(["MO"]), "2026-10-05"), weekly(["WE"], { interval: 2 }), undefined, day("2026-10-07"), "FREQ=WEEKLY;INTERVAL=2;BYDAY=WE", ["2026-10-07", "2026-10-21", "2026-11-04"]],
		["starts on the first day of the month from there on", task(rule(), "2026-10-05"), monthly(3), undefined, day("2026-11-03"), "FREQ=MONTHLY;BYMONTHDAY=3", ["2026-11-03", "2026-12-03", "2027-01-03"]],
		["takes the time of the new rule", task(rule(), "2026-10-05"), rule({ time: "09:00", tz: ZONE }), undefined, at("2026-10-05", "09:00"), "FREQ=DAILY", ["2026-10-05", "2026-10-06", "2026-10-07"]],
		["keeps what is left of a count", task(rule(), "2026-10-05", times(6)), rule({ interval: 2 }), undefined, day("2026-10-05"), "FREQ=DAILY;INTERVAL=2;COUNT=6", ["2026-10-05", "2026-10-07", "2026-10-09"]],
		["keeps an end date", task(rule(), "2026-10-05", until("2026-10-08")), rule({ interval: 2 }), undefined, day("2026-10-05"), "FREQ=DAILY;INTERVAL=2;UNTIL=20261008", ["2026-10-05", "2026-10-07"]],
		["counts a new count from there", task(rule(), "2026-10-05", times(6)), rule({ interval: 2 }), times(2), day("2026-10-05"), "FREQ=DAILY;INTERVAL=2;COUNT=2", ["2026-10-05", "2026-10-07"]],
		["keeps February 29", task(rule({ freq: "yearly", monthly: { kind: "day", day: 29 } }), "2027-02-28"), rule({ freq: "yearly", interval: 2 }), undefined, day("2027-02-28"), "FREQ=YEARLY;INTERVAL=2;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1", ["2027-02-28", "2029-02-28", "2031-02-28"]],
		["to counting from completion starts there too", task(weekly(["MO"]), "2026-10-05"), rule({ interval: 3, afterCompletion: true }), undefined, day("2026-10-05"), "FREQ=DAILY;INTERVAL=3", ["2026-10-05", "2026-10-08", "2026-10-11"]],
		["to another end only: a count counts from there", task(rule(), "2026-10-05"), rule(), times(2), day("2026-10-05"), "FREQ=DAILY;COUNT=2", ["2026-10-05", "2026-10-06"]],
		["to another end only leaves a date that moved alone where it is", task(weekly(["MO"]), "2026-10-05", never, day("2026-10-07")), weekly(["MO"]), times(2), day("2026-10-07"), "FREQ=WEEKLY;BYDAY=MO;COUNT=2", ["2026-10-05", "2026-10-12"]],
		["from a time elsewhere to all day starts on the day it shows here", task(rule({ time: "23:00", tz: "America/New_York" }), "2026-10-05"), rule(), undefined, day("2026-10-06"), "FREQ=DAILY", ["2026-10-06", "2026-10-07", "2026-10-08"]],
	])("%s", (_name, before, next, end, onDate, text, dates) => {
		const after = changeRepeat(before, next, end, NOW);
		expect({ on: after.scheduled, rule: after.repeat?.rule, dates: coming(after) }).toEqual({ on: onDate, rule: text, dates });
		expect(after).toEqual({ ...before, repeat: after.repeat, scheduled: onDate, modifiedAt: NOW.now });
	});

	it.each<[string, RepeatingTask, RepeatRule, RepeatEnd | undefined]>([
		["the same rule", task(weekly(["MO"]), "2026-10-05"), weekly(["MO"]), undefined],
		["the same rule and end", task(rule({ time: "09:00", tz: ZONE }), "2026-10-05", until("2026-10-20")), rule({ time: "09:00", tz: ZONE }), until("2026-10-20")],
		["the same rule without its week start", task(weekly(["MO"], { interval: 2, weekStart: "SU" }), "2026-10-05"), weekly(["MO"], { interval: 2 }), undefined],
		["February 29 as the picker gives it", task(rule({ freq: "yearly", monthly: { kind: "day", day: 29 } }), "2027-02-28"), rule({ freq: "yearly" }), never],
	])("to %s changes nothing", (_name, before, next, end) => {
		expect(changeRepeat(before, next, end, NOW)).toBe(before);
	});

	it("a new rule every 2 weeks takes the week start of the setting", () => {
		expect(changeRepeat(task(rule(), "2026-10-05"), weekly(["MO"], { interval: 2 }), undefined, { ...NOW, weekStart: "SA" }).repeat?.rule).toBe("FREQ=WEEKLY;INTERVAL=2;WKST=SA;BYDAY=MO");
	});

	it.each<[string, RepeatRule, RepeatEnd | undefined, string]>([
		["an end date before the date it is on", rule(), until("2026-10-04"), "Ends before its first date."],
		["an end date before the first date of the new rule", weekly(["FR"]), until("2026-10-08"), "Ends before its first date."],
		["the end it has, before the first date of the new rule", monthly(3), undefined, "Ends before its first date."],
		["an interval of 0", rule({ interval: 0 }), undefined, "Repeat every 1 to 999."],
		["a count of 0", rule(), times(0), "End after 1 to 999 times."],
		["a new count above 999", rule(), times(1000), "End after 1 to 999 times."],
	])("refuses %s", (_name, next, end, message) => {
		expect(() => changeRepeat(task(rule(), "2026-10-05", until("2026-10-20")), next, end, NOW)).toThrow(message);
	});
});

describe("a new repeat", () => {
	const NEW_YORK = "America/New_York";
	it.each<[string, DateSpec | null, RepeatRule, RepeatEnd | undefined, Repeat]>([
		["without a date starts today", null, rule(), undefined, { rule: "FREQ=DAILY", start: day("2026-10-05") }],
		["starts on the date of the task", day("2026-10-09"), weekly(null), times(5), { rule: "FREQ=WEEKLY;BYDAY=FR;COUNT=5", start: day("2026-10-09") }],
		["takes the time and zone of the task, on the day it has there", at("2026-10-09", "23:30", NEW_YORK), rule(), undefined, { rule: "FREQ=DAILY", start: at("2026-10-09", "23:30", NEW_YORK) }],
		["with its own time keeps it, from the day the task shows here", at("2026-10-09", "23:30", NEW_YORK), rule({ time: "07:00", tz: ZONE }), undefined, { rule: "FREQ=DAILY", start: at("2026-10-10", "07:00") }],
		["yearly takes the time of the task too", at("2026-10-09", "08:30"), rule({ freq: "yearly" }), undefined, { rule: "FREQ=YEARLY", start: at("2026-10-09", "08:30") }],
		["#12: every 2 weeks on Monday from a Wednesday starts on the coming Monday", day("2026-10-07"), weekly(["MO"], { interval: 2 }), undefined, { rule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO", start: day("2026-10-12") }],
		["#12: with a time it starts there too", at("2026-10-07", "09:00"), weekly(["MO"], { interval: 2 }), undefined, { rule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO", start: at("2026-10-12", "09:00") }],
		["#12: on several weekdays starts on the first of them", day("2026-10-07"), weekly(["TU", "TH"], { interval: 3 }), undefined, { rule: "FREQ=WEEKLY;INTERVAL=3;BYDAY=TU,TH", start: day("2026-10-08") }],
		["#12: from a later day starts on the first weekday from there", day("2026-10-20"), weekly(["MO"], { interval: 2 }), undefined, { rule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO", start: day("2026-10-26") }],
	])("%s", (_name, scheduled, r, end, expected) => {
		expect(newRepeat(scheduled, r, end, NOW)).toEqual(expected);
	});
});

describe("no longer repeating", () => {
	const before = task(rule(), "2026-10-05", never, day("2026-10-06"));

	it("Never keeps the date and the note", () => {
		expect(neverRepeat(before, NOW.now)).toEqual({ ...before, repeat: null, modifiedAt: NOW.now });
	});

	it("Stop repeating completes the task on the date it is on", () => {
		expect(stopRepeat(before, NOW.now)).toEqual({ ...before, repeat: null, status: "completed", completedAt: NOW.now, modifiedAt: NOW.now });
	});
});
