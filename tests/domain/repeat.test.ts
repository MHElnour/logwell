import { describe, expect, it } from "vitest";
import { datesAhead, nextRepeat, readRepeat, repeatDates, requireRepeat, ruleDate, shownRepeat, upcomingDates, writeRepeat } from "../../src/domain/repeat";
import { addDays, dateSpecWallDate } from "../../src/domain/time";
import type { DateSpec, Repeat, RepeatEnd, RepeatRule } from "../../src/domain/types";
import { firstOf } from "../helpers";
import { at, day } from "../persistence/fixtures";
import { rule } from "./recurrence-fixtures";

// The repeat of a task as an RRULE: the closed set of rules, one text for each, and the dates they give.

const never: RepeatEnd = { kind: "never" };
const until = (date: string): RepeatEnd => ({ kind: "date", date });
const times = (count: number): RepeatEnd => ({ kind: "count", count });
const timedRule = (time: string, tz = "Europe/Berlin", patch: Partial<RepeatRule> = {}): RepeatRule => rule({ time, tz, ...patch });
const onDay = (n: number): Partial<RepeatRule> => ({ freq: "monthly", monthly: { kind: "day", day: n } });
const first = (repeat: Repeat, from: string, n = 4): string[] => firstOf(repeatDates(repeat, from), n).map(dateSpecWallDate);

describe("a rule and its text", () => {
	const ROWS: [string, RepeatRule, RepeatEnd, string, string][] = [
		["every day", rule(), never, "2026-10-05", "FREQ=DAILY"],
		["every 3 days", rule({ interval: 3 }), never, "2026-10-05", "FREQ=DAILY;INTERVAL=3"],
		["every weekday", rule({ freq: "weekly", weekdays: ["MO", "TU", "WE", "TH", "FR"] }), never, "2026-10-05", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"],
		["every 2 weeks, weeks from Sunday", rule({ freq: "weekly", interval: 2, weekdays: ["MO", "SU"], weekStart: "SU" }), never, "2026-10-05", "FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=MO,SU"],
		["every 2 weeks, weeks from Saturday", rule({ freq: "weekly", interval: 2, weekdays: ["MO"], weekStart: "SA" }), never, "2026-10-05", "FREQ=WEEKLY;INTERVAL=2;WKST=SA;BYDAY=MO"],
		["every 2 weeks, weeks from Monday", rule({ freq: "weekly", interval: 2, weekdays: ["MO"], weekStart: "MO" }), never, "2026-10-05", "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO"],
		["monthly on the 15th", rule(onDay(15)), never, "2026-10-15", "FREQ=MONTHLY;BYMONTHDAY=15"],
		["monthly on the 28th", rule(onDay(28)), never, "2026-10-28", "FREQ=MONTHLY;BYMONTHDAY=28"],
		["monthly on the 29th, else the last day", rule(onDay(29)), never, "2026-10-29", "FREQ=MONTHLY;BYMONTHDAY=28,29;BYSETPOS=-1"],
		["monthly on the 30th, else the last day", rule(onDay(30)), never, "2026-10-30", "FREQ=MONTHLY;BYMONTHDAY=28,29,30;BYSETPOS=-1"],
		["monthly on the 31st, from a shorter month", rule(onDay(31)), never, "2027-02-28", "FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1"],
		["every 2 months on the last day", rule({ freq: "monthly", interval: 2, monthly: { kind: "lastDay" } }), never, "2026-10-31", "FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=-1"],
		["monthly on the second Friday", rule({ freq: "monthly", monthly: { kind: "nth", n: 2, weekday: "FR" } }), never, "2026-10-09", "FREQ=MONTHLY;BYDAY=2FR"],
		["monthly on the last Friday", rule({ freq: "monthly", monthly: { kind: "nth", n: -1, weekday: "FR" } }), never, "2026-10-30", "FREQ=MONTHLY;BYDAY=-1FR"],
		["yearly", rule({ freq: "yearly" }), never, "2026-03-14", "FREQ=YEARLY"],
		["yearly on a February 28", rule({ freq: "yearly" }), never, "2027-02-28", "FREQ=YEARLY"],
		["yearly on February 29", rule({ freq: "yearly", monthly: { kind: "day", day: 29 } }), never, "2028-02-29", "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1"],
		["yearly on February 29, from another year", rule({ freq: "yearly", monthly: { kind: "day", day: 29 } }), never, "2027-02-28", "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1"],
		["2 weeks after done", rule({ freq: "weekly", interval: 2, afterCompletion: true }), never, "2026-10-05", "FREQ=WEEKLY;INTERVAL=2"],
		["a month after done", rule({ freq: "monthly", afterCompletion: true }), times(3), "2026-10-31", "FREQ=MONTHLY;COUNT=3"],
		["until a day", rule(), until("2026-12-31"), "2026-10-05", "FREQ=DAILY;UNTIL=20261231"],
		["until a day, with a time", timedRule("09:00"), until("2026-12-31"), "2026-10-05", "FREQ=DAILY;UNTIL=20261231T225959Z"],
		["until a day in summer time", timedRule("23:59"), until("2026-08-31"), "2026-07-01", "FREQ=DAILY;UNTIL=20260831T215959Z"],
		["until a day east of UTC", timedRule("00:00", "Pacific/Kiritimati"), until("2026-12-31"), "2026-10-05", "FREQ=DAILY;UNTIL=20261231T095959Z"],
		["until a day west of UTC", timedRule("23:30", "America/Los_Angeles"), until("2026-12-31"), "2026-10-05", "FREQ=DAILY;UNTIL=20270101T075959Z"],
		["until the day a clock change skips its hour", timedRule("02:30"), until("2026-03-29"), "2026-03-01", "FREQ=DAILY;UNTIL=20260329T215959Z"],
		["a number of times", rule({ freq: "weekly", weekdays: ["MO"] }), times(12), "2026-10-05", "FREQ=WEEKLY;BYDAY=MO;COUNT=12"],
		["a count above the picker's largest", rule(), times(1500), "2026-10-05", "FREQ=DAILY;COUNT=1500"],
	];

	it.each(ROWS)("%s", (_name, r, end, date, text) => {
		const repeat = writeRepeat(r, end, date);
		expect(repeat.rule).toBe(text);
		expect(repeat.start).toEqual(r.time === null ? day(date) : at(date, r.time, r.tz!));
		expect(repeat.fromDone).toBe(r.afterCompletion ? true : undefined);
		const known = readRepeat({ ...repeat })!;
		expect(known).toEqual({ rule: r, end });
		expect(writeRepeat(known.rule, known.end, date)).toEqual(repeat);
	});

	it.each<[string, RepeatRule, string, string]>([
		["the weekday of the start", rule({ freq: "weekly" }), "2026-10-05", "FREQ=WEEKLY;BYDAY=MO"],
		["the day of the month of the start", rule({ freq: "monthly" }), "2026-10-31", "FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1"],
		["February 29", rule({ freq: "yearly" }), "2028-02-29", "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1"],
		["February 28 of a leap year, which is not February 29", rule({ freq: "yearly", monthly: { kind: "day", day: 29 } }), "2028-02-28", "FREQ=YEARLY"],
		["no day when it counts from completion", rule({ freq: "monthly", monthly: { kind: "day", day: 31 }, afterCompletion: true }), "2026-10-05", "FREQ=MONTHLY"],
		["no week start when no week is left out", rule({ freq: "weekly", weekdays: ["MO"], weekStart: "SU" }), "2026-10-05", "FREQ=WEEKLY;BYDAY=MO"],
	])("names %s", (_name, r, date, text) => {
		expect(writeRepeat(r, never, date).rule).toBe(text);
	});

	it.each<[string, string, DateSpec, string]>([
		["its parts in another order", "BYDAY=MO;INTERVAL=2;FREQ=WEEKLY", day("2026-10-05"), "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO"],
		["weekdays in another order", "FREQ=WEEKLY;BYDAY=FR,MO", day("2026-10-05"), "FREQ=WEEKLY;BYDAY=MO,FR"],
		["the defaults of the standard written out", "FREQ=WEEKLY;INTERVAL=1;WKST=MO;BYDAY=MO", day("2026-10-05"), "FREQ=WEEKLY;BYDAY=MO"],
		["an end at the time of the last date", "FREQ=DAILY;UNTIL=20261231T080000Z", at("2026-10-05", "09:00"), "FREQ=DAILY;UNTIL=20261231T225959Z"],
		["an end just before the time of a date", "FREQ=DAILY;UNTIL=20261231T075959Z", at("2026-10-05", "09:00"), "FREQ=DAILY;UNTIL=20261230T225959Z"],
	])("reads the same rule with %s, and writes its one text", (_name, text, start, written) => {
		const known = readRepeat({ rule: text, start })!;
		expect(writeRepeat(known.rule, known.end, "2026-10-05").rule).toBe(written);
	});

	it.each<[string, string, DateSpec?, true?]>([
		["no text", ""],
		["no frequency", "INTERVAL=2"],
		["another frequency", "FREQ=HOURLY"],
		["small letters", "freq=daily"],
		["a part twice", "FREQ=DAILY;FREQ=DAILY"],
		["an empty part", "FREQ=DAILY;"],
		["a part without a value", "FREQ=DAILY;INTERVAL="],
		["an unknown part", "FREQ=DAILY;BYHOUR=9"],
		["an interval of 0", "FREQ=DAILY;INTERVAL=0"],
		["an interval above 999", "FREQ=DAILY;INTERVAL=1000"],
		["an interval with a zero in front", "FREQ=DAILY;INTERVAL=02"],
		["a count of 0", "FREQ=DAILY;COUNT=0"],
		["a count and an end date", "FREQ=DAILY;COUNT=3;UNTIL=20261231"],
		["an end date that is none", "FREQ=DAILY;UNTIL=20260231"],
		["an end with a time for a start without one", "FREQ=DAILY;UNTIL=20261231T225959Z"],
		["an end without a time for a start with one", "FREQ=DAILY;UNTIL=20261231", at("2026-10-05", "09:00")],
		["an end that is not in UTC", "FREQ=DAILY;UNTIL=20261231T225959", at("2026-10-05", "09:00")],
		["an end before the start", "FREQ=DAILY;UNTIL=20261004"],
		["weekly without weekdays", "FREQ=WEEKLY"],
		["a weekday twice", "FREQ=WEEKLY;BYDAY=MO,MO"],
		["an unknown weekday", "FREQ=WEEKLY;BYDAY=MO,XX"],
		["a numbered weekday in a weekly rule", "FREQ=WEEKLY;BYDAY=1MO"],
		["another week start", "FREQ=WEEKLY;INTERVAL=2;WKST=TU;BYDAY=MO"],
		["daily on weekdays", "FREQ=DAILY;BYDAY=MO"],
		["monthly without a day", "FREQ=MONTHLY"],
		["monthly on the 31st, which leaves short months out", "FREQ=MONTHLY;BYMONTHDAY=31", day("2026-10-31")],
		["monthly on two days", "FREQ=MONTHLY;BYMONTHDAY=5,20"],
		["monthly on the last day but one", "FREQ=MONTHLY;BYMONTHDAY=-2", day("2026-10-30")],
		["monthly on the fifth Friday", "FREQ=MONTHLY;BYDAY=5FR", day("2026-10-30")],
		["monthly on every Monday", "FREQ=MONTHLY;BYDAY=MO"],
		["monthly on a weekday and a day", "FREQ=MONTHLY;BYDAY=1MO;BYMONTHDAY=5"],
		["yearly from February 29, which leaves the other years out", "FREQ=YEARLY", day("2028-02-29")],
		["yearly on another day than the start", "FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=14"],
		["yearly on February 29 from another day", "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1", day("2028-02-28")],
		["a start that is not one of its dates", "FREQ=WEEKLY;BYDAY=TU"],
		["days in a rule that counts from completion", "FREQ=WEEKLY;BYDAY=MO", day("2026-10-05"), true],
	])("does not read %s", (_name, text, start = day("2026-10-05"), fromDone) => {
		const repeat: Repeat = { rule: text, start, ...(fromDone === undefined ? {} : { fromDone }) };
		expect(readRepeat(repeat)).toBeNull();
		expect(() => requireRepeat(repeat)).toThrow("Unknown repeat");
	});
});

describe("the dates of a repeat", () => {
	it.each<[string, RepeatRule, RepeatEnd, string, string, string[]]>([
		["from the start on", rule(), never, "2026-10-05", "2026-01-01", ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08"]],
		["every 2 weeks, in the weeks of the start", rule({ freq: "weekly", interval: 2, weekdays: ["MO", "FR"], weekStart: "MO" }), never, "2026-10-05", "2026-10-12", ["2026-10-19", "2026-10-23", "2026-11-02", "2026-11-06"]],
		["the 31st, else the last day", rule(onDay(31)), never, "2027-01-31", "2027-01-31", ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]],
		["the 31st, from a shorter month", rule(onDay(31)), never, "2027-02-28", "2027-02-28", ["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]],
		["February 29, else February 28", rule({ freq: "yearly" }), never, "2024-02-29", "2024-02-29", ["2024-02-29", "2025-02-28", "2026-02-28", "2027-02-28", "2028-02-29"]],
		["February 29, from another year", rule({ freq: "yearly", monthly: { kind: "day", day: 29 } }), never, "2026-02-28", "2026-02-28", ["2026-02-28", "2027-02-28", "2028-02-29"]],
		["every 100 years on February 29", rule({ freq: "yearly", interval: 100, monthly: { kind: "day", day: 29 } }), never, "1900-02-28", "1900-02-28", ["1900-02-28", "2000-02-29", "2100-02-28"]],
		["up to the end date", rule(), until("2026-10-06"), "2026-10-05", "2026-10-05", ["2026-10-05", "2026-10-06"]],
		["as often as the count says, from the start", rule(), times(3), "2026-10-05", "2026-10-06", ["2026-10-06", "2026-10-07"]],
		["none after the count", rule(), times(3), "2026-10-05", "2026-10-08", []],
		["none after the last day there is", rule({ freq: "yearly", interval: 999 }), never, "9000-01-01", "9000-01-01", ["9000-01-01", "9999-01-01"]],
	])("%s", (_name, r, end, start, from, dates) => {
		const all = first(writeRepeat(r, end, start), from, Math.max(dates.length, 4));
		expect(all.slice(0, dates.length)).toEqual(dates);
		if (dates.length < 3) expect(all).toEqual(dates);
	});

	it("each has the time and zone of the start, also in the hour a clock change skips", () => {
		const repeat = writeRepeat(timedRule("02:30"), never, "2026-03-28");
		expect(firstOf(repeatDates(repeat, "2026-03-28"), 3)).toEqual([at("2026-03-28", "02:30"), at("2026-03-29", "02:30"), at("2026-03-30", "02:30")]);
	});
});

describe("the date the words of a repeat take their day from", () => {
	const leap = rule({ freq: "yearly", monthly: { kind: "day", day: 29 } });
	it.each<[string, Repeat, string]>([
		["is that of its start", writeRepeat(rule({ freq: "yearly" }), never, "2027-02-28"), "2027-02-28"],
		["is February 29 for a yearly rule on it, on its February 28", writeRepeat(leap, never, "2027-02-28"), "02-29"],
		["is that of the start for a monthly rule on the 29th", writeRepeat(rule(onDay(29)), never, "2027-02-28"), "2027-02-28"],
	])("%s", (_name, repeat, date) => {
		expect(ruleDate(repeat).endsWith(date)).toBe(true);
	});
});

describe("a long run of dates", () => {
	it.each<[string, Partial<RepeatRule>, number]>([
		["every 3 days", { interval: 3 }, 3],
		["every week", { freq: "weekly", weekdays: ["MO"] }, 7],
		["every 5 weeks", { freq: "weekly", interval: 5, weekdays: ["MO"] }, 35],
	])("leaves none out and gives none twice: %s", (_name, patch, gap) => {
		const dates = first(writeRepeat(rule(patch), never, "2026-10-05"), "2026-10-05", 200);
		expect(dates).toEqual(Array.from({ length: 200 }, (_, i) => addDays("2026-10-05", i * gap)));
	});
});

describe("the coming dates of a repeat", () => {
	const mondays = writeRepeat(rule({ freq: "weekly", weekdays: ["MO"] }), never, "2026-10-05");
	// 23:00 in New York is 05:00 of the next day in Berlin.
	const newYork = writeRepeat(timedRule("23:00", "America/New_York"), never, "2026-10-05");

	it.each<[string, Repeat, string, string[], string?]>([
		["are those after its own date", mondays, "2026-10-01", ["2026-10-12", "2026-10-19", "2026-10-26"]],
		["leave out the missed ones", mondays, "2026-10-20", ["2026-10-26", "2026-11-02", "2026-11-09"]],
		["include today", mondays, "2026-10-19", ["2026-10-19", "2026-10-26", "2026-11-02"]],
		["begin at a later day asked for", mondays, "2026-10-01", ["2026-11-02", "2026-11-09", "2026-11-16"], "2026-10-28"],
		["stop with the count, which the missed ones used up too", writeRepeat(rule(), times(4), "2026-10-05"), "2026-10-07", ["2026-10-07", "2026-10-08"]],
		["stop with the end date", writeRepeat(rule(), until("2026-10-07"), "2026-10-05"), "2026-10-01", ["2026-10-06", "2026-10-07"]],
		["are none when it counts from completion", writeRepeat(rule({ afterCompletion: true }), never, "2026-10-05"), "2026-10-01", []],
		["include one that shows today although its own day is over", newYork, "2026-10-08", ["2026-10-07", "2026-10-08", "2026-10-09"]],
	])("%s", (_name, repeat, today, dates, from) => {
		expect(firstOf(upcomingDates(repeat, { today, zone: "Europe/Berlin" }, from), 3).map(dateSpecWallDate)).toEqual(dates);
	});
});

describe("the dates a repeating task has ahead", () => {
	const daily = (end: RepeatEnd = never) => writeRepeat(rule(), end, "2026-10-05");
	const fromDone = (end: RepeatEnd = never) => writeRepeat(rule({ interval: 3, afterCompletion: true }), end, "2026-10-05");
	const every2ndMonday = writeRepeat(rule({ freq: "weekly", interval: 2, weekdays: ["MO"] }), until("2027-03-31"), "2026-10-05");

	it.each<[string, Repeat, string, string[], string | null]>([
		["are the one it is on and those after its own date", daily(), "2026-10-05", ["2026-10-05", "2026-10-06", "2026-10-07"], null],
		["are the one it is on first, also when it moved later", daily(), "2026-10-20", ["2026-10-20", "2026-10-06", "2026-10-07"], null],
		["name a day once, when it moved onto the next date", daily(), "2026-10-06", ["2026-10-06", "2026-10-07", "2026-10-08"], null],
		["end with the count", daily(times(2)), "2026-10-05", ["2026-10-05", "2026-10-06"], "2026-10-06"],
		["name the last of a count beyond those shown", daily(times(30)), "2026-10-05", ["2026-10-05", "2026-10-06", "2026-10-07"], "2026-11-03"],
		["name the last day before an end date", every2ndMonday, "2026-10-05", ["2026-10-05", "2026-10-19", "2026-11-02"], "2027-03-22"],
		["name the last day before an end date far away", daily(until("9999-12-31")), "2026-10-05", ["2026-10-05", "2026-10-06", "2026-10-07"], "9999-12-31"],
		["are only the one it is on when no date comes after it", daily(times(1)), "2026-10-05", ["2026-10-05"], "2026-10-05"],
		["are the one after done today, past its own date, when it counts from completion", fromDone(), "2026-10-05", ["2026-10-07"], null],
		["are none when done today would be the last", fromDone(times(1)), "2026-10-05", [], null],
	])("%s", (_name, repeat, shown, dates, last) => {
		const at = { now: "2026-10-01T10:00:00.000Z", today: "2026-10-01", zone: "Europe/Berlin" };
		expect(datesAhead(repeat, day(shown), 3, at)).toEqual({ dates, last });
	});
});

describe("the repeat of a task as the screens word it", () => {
	const yearly = writeRepeat(rule({ freq: "yearly" }), never, "2028-02-29");
	const at = { today: "2026-10-01", zone: "Europe/Berlin" };

	it.each<[string, Repeat, Partial<RepeatRule>, string]>([
		["takes the weekday from the date of the rule", writeRepeat(rule({ freq: "weekly", weekdays: ["MO"] }), never, "2026-10-05"), { weekdays: ["MO"], monthly: null }, "2026-10-05"],
		["names no day of the month for a yearly rule, which has its date", yearly, { monthly: null }, "2000-02-29"],
		["keeps February 29 on its February 28", { ...yearly, start: day("2029-02-28") }, { monthly: null }, "2000-02-29"],
	])("%s", (_name, repeat, patch, anchor) => {
		expect(shownRepeat({ repeat, recurrence: null }, at)).toMatchObject({ rule: patch, end: never, anchor });
	});

	it("is null for a task that does not repeat", () => {
		expect(shownRepeat({ repeat: null, recurrence: null }, at)).toBeNull();
	});
});

describe("the repeat on its next date", () => {
	const mondays = writeRepeat(rule({ freq: "weekly", weekdays: ["MO"] }), never, "2026-10-05");
	// 23:00 in New York is 05:00 of the next day in Berlin.
	const newYork = writeRepeat(timedRule("23:00", "America/New_York"), never, "2026-10-05");
	const inNewYork = (date: string): DateSpec => at(date, "23:00", "America/New_York");
	it.each<[string, Repeat, string, DateSpec | null, string?]>([
		["is after its own date", mondays, "2026-10-05", day("2026-10-12")],
		["is after its own date when it is done early", { ...mondays, start: day("2026-10-12") }, "2026-10-07", day("2026-10-19")],
		["is today, when that is a date and an older one is done", mondays, "2026-10-19", day("2026-10-19")],
		["is from today on, whatever was missed", mondays, "2026-10-20", day("2026-10-26")],
		["uses up one of a count", writeRepeat(rule(), times(2), "2026-10-05"), "2026-10-01", day("2026-10-06"), "FREQ=DAILY;COUNT=1"],
		["uses up the missed dates of a count too", writeRepeat(rule(), times(9), "2026-10-05"), "2026-10-08", day("2026-10-08"), "FREQ=DAILY;COUNT=6"],
		["is none after the end", writeRepeat(rule(), until("2026-10-06"), "2026-10-06"), "2026-10-06", null],
		["is none when the missed dates used up the count", writeRepeat(rule(), times(5), "2026-10-05"), "2026-10-20", null],
		["can be one that shows today, though its own day is over", newYork, "2026-10-08", inNewYork("2026-10-07")],
		["is after its own date, though that shows a day later", { ...newYork, start: inNewYork("2026-10-07") }, "2026-10-08", inNewYork("2026-10-08")],
	])("%s", (_name, repeat, today, start, text = repeat.rule) => {
		expect(nextRepeat(repeat, { now: `${today}T12:00:00.000Z`, today, zone: "Europe/Berlin" })).toEqual(start === null ? null : { rule: text, start });
	});
});
