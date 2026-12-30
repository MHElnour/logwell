import { describe, expect, it } from "vitest";
import type { QueryContext } from "../../src/domain/queries";
import { comingDates, currentOccurrence, dayKindOf, describeEnd, describeRule, effectiveSchedule, EVERY_WEEKDAY, explicitRule, indexOccurrenceRecords, isOpenOccurrence, isSeriesEnded, laterMove, missedBeforeCurrent, moveChoices, movedFrom, movedRule, movesResolver, normalizeRepeatRule, noteDayOf, noteResolver, nthOfMonth, occurrenceDateOf, occurrenceDay, occurrenceRecordId, occurrencesBetween, occurrenceSpec, ordinal, ownDayShownFrom, ownToday, projectOccurrences, recountedRecord, remainingCount, reopenedSeries, repeatEndProblem, repeatRuleProblem, resolvedOn, restartedRule, restartedSeries, ruleAt, ruleSpec, scheduleResolver, seriesAnchor, staleMoves, startRecurrence, weekdayOf } from "../../src/domain/recurrence";
import { type DateSpec, type MonthlyOn, type OccurrenceOverride, type OccurrenceRecord, REPEAT_FREQS, type Recurrence, type RepeatEnd, type RepeatRule, type Task, type WeekStart, type Weekday } from "../../src/domain/types";
import { dateSpecDate, dateSpecWallDate } from "../../src/domain/time";
import { elapsed, measured } from "../perf/measure";
import { dateRange, done, movedDate, movesOf, noted, on, repeating, rule, series, skipped } from "./recurrence-fixtures";

const ctx: QueryContext = { today: "2026-10-05", zone: "Europe/Berlin", upcomingDays: 7, weekStart: "MO", movesOf: movesOf() };

describe("occurrencesBetween", () => {
	it("daily: every day from the anchor, never before it", () => {
		expect(occurrencesBetween(series("2026-10-01", rule()), "2026-09-28", "2026-10-04", "MO")).toEqual([
			"2026-10-01",
			"2026-10-02",
			"2026-10-03",
			"2026-10-04",
		]);
	});

	it("every 3 days counts from the anchor, whatever the window", () => {
		const rec = series("2026-10-01", rule({ interval: 3 }));
		expect(occurrencesBetween(rec, "2026-10-01", "2026-10-10", "MO")).toEqual(["2026-10-01", "2026-10-04", "2026-10-07", "2026-10-10"]);
		expect(occurrencesBetween(rec, "2026-10-02", "2026-10-09", "MO")).toEqual(["2026-10-04", "2026-10-07"]);
	});

	it("weekly without weekdays repeats on the anchor's weekday", () => {
		expect(occurrencesBetween(series("2026-10-09", rule({ freq: "weekly" })), "2026-10-01", "2026-10-31", "MO")).toEqual([
			"2026-10-09",
			"2026-10-16",
			"2026-10-23",
			"2026-10-30",
		]);
	});

	it("selected weekdays", () => {
		const rec = series("2026-10-05", rule({ freq: "weekly", weekdays: ["FR", "MO", "WE"] }));
		expect(occurrencesBetween(rec, "2026-10-05", "2026-10-12", "MO")).toEqual(["2026-10-05", "2026-10-07", "2026-10-09", "2026-10-12"]);
	});

	it("an anchor that is not a selected weekday starts at the next selected one", () => {
		const rec = series("2026-10-07", rule({ freq: "weekly", weekdays: ["MO"] }));
		expect(occurrencesBetween(rec, "2026-10-01", "2026-10-20", "MO")).toEqual(["2026-10-12", "2026-10-19"]);
	});

	it("every 2 weeks counts weeks from the anchor's week", () => {
		const rec = series("2026-10-07", rule({ freq: "weekly", interval: 2, weekdays: ["MO", "FR"] }));
		expect(occurrencesBetween(rec, "2026-10-01", "2026-11-08", "MO")).toEqual(["2026-10-09", "2026-10-19", "2026-10-23", "2026-11-02", "2026-11-06"]);
	});

	it("the week start decides which weeks count for an interval", () => {
		const rec = series("2026-10-04", rule({ freq: "weekly", interval: 2, weekdays: ["SA"] }));
		// Sunday Oct 4 opens a week that starts on Sunday, but closes a week that starts on Monday.
		expect(occurrencesBetween(rec, "2026-10-01", "2026-10-31", "SU")).toEqual(["2026-10-10", "2026-10-24"]);
		expect(occurrencesBetween(rec, "2026-10-01", "2026-10-31", "MO")).toEqual(["2026-10-17", "2026-10-31"]);
	});

	it("monthly on day 31 falls on the last day of shorter months and keeps the anchor day", () => {
		const rec = series("2026-01-31", rule({ freq: "monthly", monthly: { kind: "day", day: 31 } }));
		expect(occurrencesBetween(rec, "2026-01-01", "2026-06-30", "MO")).toEqual([
			"2026-01-31",
			"2026-02-28",
			"2026-03-31",
			"2026-04-30",
			"2026-05-31",
			"2026-06-30",
		]);
		expect(occurrencesBetween(rec, "2028-02-01", "2028-03-31", "MO")).toEqual(["2028-02-29", "2028-03-31"]);
	});

	it("monthly without a form uses the anchor's day of month", () => {
		const rec = series("2026-01-30", rule({ freq: "monthly" }));
		expect(occurrencesBetween(rec, "2026-01-01", "2026-03-31", "MO")).toEqual(["2026-01-30", "2026-02-28", "2026-03-30"]);
	});

	it("the Nth weekday and the last weekday of the month", () => {
		const first = series("2026-10-01", rule({ freq: "monthly", monthly: { kind: "nth", n: 1, weekday: "MO" } }));
		expect(occurrencesBetween(first, "2026-10-01", "2026-12-31", "MO")).toEqual(["2026-10-05", "2026-11-02", "2026-12-07"]);
		const last = series("2026-10-01", rule({ freq: "monthly", monthly: { kind: "nth", n: -1, weekday: "FR" } }));
		expect(occurrencesBetween(last, "2026-10-01", "2026-12-31", "MO")).toEqual(["2026-10-30", "2026-11-27", "2026-12-25"]);
		const second = series("2026-10-01", rule({ freq: "monthly", monthly: { kind: "nth", n: 2, weekday: "TU" } }));
		expect(occurrencesBetween(second, "2026-10-01", "2026-10-31", "MO")).toEqual(["2026-10-13"]);
	});

	it("the last day of the month", () => {
		const rec = series("2026-01-10", rule({ freq: "monthly", monthly: { kind: "lastDay" } }));
		expect(occurrencesBetween(rec, "2026-01-01", "2026-03-31", "MO")).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
	});

	it("an end date caps generation", () => {
		const rec = series("2026-10-01", rule(), { kind: "date", date: "2026-10-03" });
		expect(occurrencesBetween(rec, "2026-10-01", "2026-10-10", "MO")).toEqual(["2026-10-01", "2026-10-02", "2026-10-03"]);
	});

	it("a rule change from Mon/Wed/Fri to Tue/Thu on Oct 12", () => {
		const rec = series("2026-09-28", [
			["2026-09-28", rule({ freq: "weekly", weekdays: ["MO", "WE", "FR"] })],
			["2026-10-12", rule({ freq: "weekly", weekdays: ["TU", "TH"] })],
		]);
		expect(occurrencesBetween(rec, "2026-10-05", "2026-10-18", "MO")).toEqual(["2026-10-05", "2026-10-07", "2026-10-09", "2026-10-13", "2026-10-15"]);
	});

	it("after-completion versions generate nothing on their own (their next date needs the records)", () => {
		expect(occurrencesBetween(series("2026-10-01", rule({ afterCompletion: true, interval: 3 })), "2026-10-01", "2026-10-31", "MO")).toEqual([]);
	});

	it("an empty window gives nothing", () => {
		expect(occurrencesBetween(series("2026-10-01", rule()), "2026-10-05", "2026-10-04", "MO")).toEqual([]);
	});
});

describe("ruleAt", () => {
	const rec = series("2026-10-01", [
		["2026-10-03", rule({ interval: 2 })],
		["2026-10-10", rule({ interval: 5 })],
	]);
	it("the last version on or before the date; the first one before any", () => {
		expect(ruleAt(rec, "2026-10-01").interval).toBe(2);
		expect(ruleAt(rec, "2026-10-09").interval).toBe(2);
		expect(ruleAt(rec, "2026-10-10").interval).toBe(5);
		expect(ruleAt(rec, "2027-01-01").interval).toBe(5);
	});
});

describe("currentOccurrence (fixed mode)", () => {
	const daily = series("2026-10-01", rule());

	it("the anchor before any record", () => {
		expect(currentOccurrence(repeating(daily), [], on("2026-10-01"))).toBe("2026-10-01");
	});

	it("the next generated date without a record", () => {
		expect(currentOccurrence(repeating(daily), [done("2026-10-01"), skipped("2026-10-02")], on("2026-10-02"))).toBe("2026-10-03");
	});

	it("records in any order and records of dates the rule does not generate are fine", () => {
		const weekly = series("2026-10-05", rule({ freq: "weekly" }));
		expect(currentOccurrence(repeating(weekly), [done("2026-10-12"), done("2026-10-06"), done("2026-10-05")], on("2026-10-05"))).toBe("2026-10-19");
	});

	it("null when the task does not repeat, the series ended or the task is completed", () => {
		expect(currentOccurrence(repeating(null), [], on("2026-10-05"))).toBeNull();
		expect(currentOccurrence(repeating(series("2026-10-01", rule(), { kind: "never" }, "2026-10-03T09:00:00.000Z")), [], on("2026-10-05"))).toBeNull();
		expect(currentOccurrence(repeating(daily, { status: "completed", completedAt: "2026-10-03T09:00:00.000Z" }), [], on("2026-10-05"))).toBeNull();
	});

	it("a count end: null once the records reach it", () => {
		const rec = series("2026-10-01", rule(), { kind: "count", count: 3 });
		expect(currentOccurrence(repeating(rec), [done("2026-10-01"), skipped("2026-10-02")], on("2026-10-05"))).toBe("2026-10-03");
		expect(currentOccurrence(repeating(rec), [done("2026-10-01"), skipped("2026-10-02"), done("2026-10-03")], on("2026-10-05"))).toBeNull();
	});

	it("a date end: null when no date before it is left", () => {
		const rec = series("2026-10-01", rule(), { kind: "date", date: "2026-10-02" });
		expect(currentOccurrence(repeating(rec), [done("2026-10-01")], on("2026-10-05"))).toBe("2026-10-02");
		expect(currentOccurrence(repeating(rec), [done("2026-10-01"), done("2026-10-02")], on("2026-10-05"))).toBeNull();
	});

	it("records of other tasks are ignored", () => {
		expect(currentOccurrence(repeating(daily), [done("2026-10-01", "2026-10-01", "other")], on("2026-10-01"))).toBe("2026-10-01");
	});

	it("stays cheap with three years of daily records", () => {
		const records = dateRange("2023-10-01", "2026-10-04").map((d) => done(d));
		const rec = series("2023-10-01", rule());
		const { result, ms } = measured(() => currentOccurrence(repeating(rec), records, on("2026-10-05")));
		expect(result).toBe("2026-10-05");
		expect(ms).toBeLessThan(200);
	});
});

describe("currentOccurrence (after completion)", () => {
	const every3 = series("2026-10-01", rule({ interval: 3, afterCompletion: true }));

	it("the anchor before any record", () => {
		expect(currentOccurrence(repeating(every3), [], on("2026-10-05"))).toBe("2026-10-01");
	});

	it("skipped: the skipped date plus the interval", () => {
		expect(currentOccurrence(repeating(every3), [done("2026-10-01", "2026-10-02"), skipped("2026-10-05")], on("2026-10-05"))).toBe("2026-10-08");
	});

	it("user decision: completed early, the next date is the completion day plus the interval (due Oct 10, done Oct 5 → Oct 8)", () => {
		expect(currentOccurrence(repeating(every3), [done("2026-10-10", "2026-10-05")], on("2026-10-05"))).toBe("2026-10-08");
	});

	it("user decision: completed late, the same rule (due Oct 8, done Oct 10 → Oct 13)", () => {
		expect(currentOccurrence(repeating(every3), [done("2026-10-08", "2026-10-10")], on("2026-10-10"))).toBe("2026-10-13");
	});

	it("the base is the most recently resolved record, not the latest by date", () => {
		// Oct 10 was done early on Oct 5; then Oct 8 was done on Oct 8, which is the newer resolution.
		expect(currentOccurrence(repeating(every3), [done("2026-10-10", "2026-10-05"), done("2026-10-08", "2026-10-08")], on("2026-10-08"))).toBe("2026-10-11");
	});

	it("a resolve-time tie prefers the done record, then the later date", () => {
		const a = { ...done("2026-10-04", "2026-10-04"), resolvedAt: "2026-10-06T09:00:00.000Z" };
		const b = { ...skipped("2026-10-06"), resolvedAt: "2026-10-06T09:00:00.000Z" };
		expect(currentOccurrence(repeating(every3), [b, a], on("2026-10-06"))).toBe("2026-10-07");
		const c = { ...skipped("2026-10-02"), resolvedAt: "2026-10-06T09:00:00.000Z" };
		expect(currentOccurrence(repeating(every3), [c, b], on("2026-10-06"))).toBe("2026-10-09");
	});

	it("a manual skip counts from the day it was skipped (completedOn), an automatic one from its date", () => {
		const manual = { ...skipped("2026-10-01"), completedOn: "2026-10-05" };
		expect(currentOccurrence(repeating(every3), [manual], on("2026-10-05"))).toBe("2026-10-08");
		expect(currentOccurrence(repeating(every3), [skipped("2026-10-01", true)], on("2026-10-05"))).toBe("2026-10-04");
	});

	it("a taken version floor 8,000 years past the base is passed arithmetically, not day by day", () => {
		// A fixed version every 999 months from 1976, then "1 day after done" from 9970; the base record is
		// the 1976 one (resolved last) and the floor date 9970-01-01 is taken, so the next is 9970-01-02.
		const rec = series("1976-01-01", [
			["1976-01-01", rule({ freq: "monthly", interval: 999 })],
			["9970-01-01", rule({ afterCompletion: true })],
		]);
		const fixedDates = occurrencesBetween(rec, "1976-01-01", "9969-12-31", "MO");
		const records = [
			...fixedDates.map((d) => ({ ...done(d), resolvedAt: "1975-01-01T00:00:00.000Z" })),
			{ ...done("9970-01-01"), resolvedAt: "1975-01-01T00:00:00.000Z" },
			{ ...done("1976-01-01"), resolvedAt: "2026-01-01T09:00:00.000Z" },
		];
		const ms = elapsed(() => {
			for (let i = 0; i < 100; i++) expect(currentOccurrence(repeating(rec), records, on("2026-01-01"))).toBe("9970-01-02");
		});
		// Walking ~2.9 million days per call took about 0.75 s for the 100 calls; the arithmetic takes a few ms.
		expect(ms).toBeLessThan(250);
	});

	it("the anchor is no floor: the first occurrence done early counts from the completion day", () => {
		const later = series("2026-10-10", rule({ interval: 3, afterCompletion: true }));
		expect(currentOccurrence(repeating(later), [done("2026-10-10", "2026-10-05")], on("2026-10-05"))).toBe("2026-10-08");
	});

	it("the first occurrence done early, then on time: the anchor stays (Oct 10 done Oct 5 → Oct 8, done Oct 8 → Oct 11)", () => {
		const later = series("2026-10-10", rule({ interval: 3, afterCompletion: true }));
		const records = [done("2026-10-10", "2026-10-05"), done("2026-10-08", "2026-10-08")];
		expect(currentOccurrence(repeating(later), records, on("2026-10-08"))).toBe("2026-10-11");
	});

	it("anchoredAt: after a move only records resolved after it count; until one exists the next is the anchor", () => {
		const old = [done("2026-10-10"), done("2026-10-13")]; // resolved Oct 10 and Oct 13, 09:00
		const earlier = { ...series("2026-10-14", rule({ interval: 3, afterCompletion: true })), anchoredAt: "2026-10-14T08:00:00.000Z" };
		expect(currentOccurrence(repeating(earlier), old, on("2026-10-14"))).toBe("2026-10-14");
		const moved = { ...series("2026-10-20", rule({ interval: 3, afterCompletion: true })), anchoredAt: "2026-10-14T08:00:00.000Z" };
		expect(currentOccurrence(repeating(moved), old, on("2026-10-14"))).toBe("2026-10-20");
		// Oct 20 done early on Oct 15 (resolved after the move) → Oct 18.
		expect(currentOccurrence(repeating(moved), [...old, done("2026-10-20", "2026-10-15")], on("2026-10-15"))).toBe("2026-10-18");
		// Without anchoredAt the old records count: Oct 13 + 3.
		expect(currentOccurrence(repeating(series("2026-10-14", rule({ interval: 3, afterCompletion: true }))), old, on("2026-10-14"))).toBe("2026-10-16");
	});

	it("anchoredAt with a taken anchor moves on by whole intervals from the anchor", () => {
		const moved = { ...series("2026-10-13", rule({ interval: 3, afterCompletion: true })), anchoredAt: "2026-10-14T08:00:00.000Z" };
		expect(currentOccurrence(repeating(moved), [done("2026-10-13")], on("2026-10-14"))).toBe("2026-10-16");
	});

	it("collision: a next date that already has a record moves on by whole intervals from the base", () => {
		// Oct 10 done early on Oct 5 → next Oct 8; Oct 8 done early on Oct 7 → Oct 10 is taken → Oct 13.
		const records = [done("2026-10-10", "2026-10-05"), done("2026-10-08", "2026-10-07")];
		expect(currentOccurrence(repeating(every3), records, on("2026-10-07"))).toBe("2026-10-13");
		const months = series("2026-01-31", rule({ freq: "monthly", afterCompletion: true }));
		// Base Jan 31 + 1 month = Feb 28 is taken → Jan 31 + 2 months = Mar 31 (from the base, never chained).
		expect(currentOccurrence(repeating(months), [done("2026-02-28", "2026-01-20"), done("2026-01-31", "2026-01-31")], on("2026-02-01"))).toBe("2026-03-31");
	});

	it("weeks and months; a month keeps the completion day where it exists (clamped)", () => {
		const weeks = series("2026-10-01", rule({ freq: "weekly", interval: 2, afterCompletion: true }));
		expect(currentOccurrence(repeating(weeks), [done("2026-10-01", "2026-10-03")], on("2026-10-05"))).toBe("2026-10-17");
		const months = series("2026-01-31", rule({ freq: "monthly", monthly: { kind: "day", day: 31 }, afterCompletion: true }));
		expect(currentOccurrence(repeating(months), [done("2026-01-31")], on("2026-02-05"))).toBe("2026-02-28");
	});

	it("a count end applies too", () => {
		const rec = series("2026-10-01", rule({ interval: 3, afterCompletion: true }), { kind: "count", count: 1 });
		expect(currentOccurrence(repeating(rec), [done("2026-10-01")], on("2026-10-05"))).toBeNull();
	});

	it("a date end: null when the next date is after it", () => {
		const rec = series("2026-10-01", rule({ interval: 3, afterCompletion: true }), { kind: "date", date: "2026-10-03" });
		expect(currentOccurrence(repeating(rec), [done("2026-10-01")], on("2026-10-05"))).toBeNull();
	});

	it("a fixed rule changed to after completion: the new version counts from the last record, not before its start", () => {
		const rec = series("2026-09-28", [
			["2026-09-28", rule({ freq: "weekly" })],
			["2026-10-05", rule({ interval: 3, afterCompletion: true })],
		]);
		expect(currentOccurrence(repeating(rec), [done("2026-09-28")], on("2026-10-05"))).toBe("2026-10-05");
		expect(currentOccurrence(repeating(rec), [done("2026-09-28"), done("2026-10-05", "2026-10-06")], on("2026-10-06"))).toBe("2026-10-09");
	});
});

describe("fixed mode: completing early or late never changes the schedule (user decision)", () => {
	const every3 = series("2026-10-01", rule({ interval: 3 }));
	const upTo = [done("2026-10-01"), done("2026-10-04"), done("2026-10-07")];
	it.each([
		["early", "2026-10-05"],
		["on time", "2026-10-10"],
		["late", "2026-10-12"],
	])("done %s: the next is the next generated date", (_when, completedOn) => {
		expect(currentOccurrence(repeating(every3), [...upTo, done("2026-10-10", completedOn)], on(completedOn))).toBe("2026-10-13");
	});
});

describe("effectiveSchedule", () => {
	it("a task that does not repeat keeps its scheduled date", () => {
		const t = repeating(null, { scheduled: { kind: "date", date: "2026-10-07" } });
		expect(effectiveSchedule(t, [], ctx)).toEqual({ kind: "date", date: "2026-10-07" });
	});

	it("an all-day series gives its current occurrence as a date", () => {
		expect(effectiveSchedule(repeating(series("2026-10-01", rule())), [done("2026-10-01")], { ...ctx, today: "2026-10-02" })).toEqual({ kind: "date", date: "2026-10-02" });
	});

	it("a timed series gives wall time and zone of the rule in force on that date", () => {
		const rec = series("2026-10-01", [
			["2026-10-01", rule({ time: "07:00", tz: "Europe/Berlin" })],
			["2026-10-02", rule({ time: "18:30", tz: "America/New_York" })],
		]);
		expect(effectiveSchedule(repeating(rec), [], { ...ctx, today: "2026-10-01" })).toEqual({ kind: "datetime", local: "2026-10-01T07:00", tz: "Europe/Berlin" });
		expect(effectiveSchedule(repeating(rec), [done("2026-10-01")], { ...ctx, today: "2026-10-01" })).toEqual({ kind: "datetime", local: "2026-10-02T18:30", tz: "America/New_York" });
	});

	it("an ended series has none", () => {
		expect(effectiveSchedule(repeating(series("2026-10-01", rule(), { kind: "never" }, "2026-10-02T09:00:00.000Z")), [], ctx)).toBeNull();
	});
});

describe("a missed date stops being current when the next one arrives", () => {
	const daily = series("2026-10-01", rule());
	const fridays = series("2026-10-02", rule({ freq: "weekly" }));
	const three = series("2026-10-01", rule(), { kind: "count", count: 3 });
	const NEW_YORK = "America/New_York";
	const TOKYO = "Asia/Tokyo";
	/** Fixed until Oct 4, then "3 days after done" from Oct 5, then daily again from Oct 20. */
	const mixed = series("2026-10-01", [
		["2026-10-01", rule()],
		["2026-10-05", rule({ interval: 3, afterCompletion: true })],
		["2026-10-20", rule()],
	]);

	it.each<[string, Recurrence, OccurrenceRecord[], ReturnType<typeof on>, string | null]>([
		["daily, untouched for days: today", daily, [], on("2026-10-05"), "2026-10-05"],
		["daily, today done and older days missed: tomorrow", daily, [done("2026-10-05")], on("2026-10-05"), "2026-10-06"],
		["daily, today skipped and older days missed: tomorrow", daily, [skipped("2026-10-05")], on("2026-10-05"), "2026-10-06"],
		["daily, tomorrow done early and today reopened: today", daily, [done("2026-10-06", "2026-10-05")], on("2026-10-05"), "2026-10-05"],
		["daily, tomorrow done early and today left open: missed once tomorrow arrives", daily, [done("2026-10-06", "2026-10-05")], on("2026-10-06"), "2026-10-07"],
		["weekly, the day before its next date: the overdue one", fridays, [], on("2026-10-08"), "2026-10-02"],
		["weekly, on its next date: that date", fridays, [], on("2026-10-09"), "2026-10-09"],
		["picked weekdays: the newest one that arrived", series("2026-09-28", rule({ freq: "weekly", weekdays: ["MO", "WE", "FR"] })), [], on("2026-10-06"), "2026-10-05"],
		["monthly on the 31st, on Feb 28 (a shorter month's last day)", series("2026-01-31", rule({ freq: "monthly" })), [], on("2026-02-28"), "2026-02-28"],
		["monthly on the 31st, the day before Feb 28", series("2026-01-31", rule({ freq: "monthly" })), [], on("2026-02-27"), "2026-01-31"],
		["yearly on Feb 29, on Feb 28 of another year", series("2024-02-29", rule({ freq: "yearly" })), [], on("2026-02-28"), "2026-02-28"],
		["yearly on Feb 29, on Feb 28 of a leap year", series("2024-02-29", rule({ freq: "yearly" })), [], on("2028-02-28"), "2027-02-28"],
		["a start in the future: the start", series("2026-10-20", rule()), [], on("2026-10-05"), "2026-10-20"],
		["3 times, none done: the third stays overdue", three, [], on("2026-10-20"), "2026-10-03"],
		["3 times, only the last done: the series ends", three, [done("2026-10-03")], on("2026-10-03"), null],
		["3 times, only the second done: the third", three, [done("2026-10-02")], on("2026-10-02"), "2026-10-03"],
		["an end date passed, none done: the last date stays overdue", series("2026-10-01", rule(), { kind: "date", date: "2026-10-03" }), [], on("2026-10-20"), "2026-10-03"],
		["an end date passed, only the last done: the series ends", series("2026-10-01", rule(), { kind: "date", date: "2026-10-03" }), [done("2026-10-03")], on("2026-10-20"), null],
		["the clock a year ahead", daily, [done("2026-10-04")], on("2027-10-05"), "2027-10-05"],
		["the clock set back again", daily, [done("2026-10-04")], on("2026-10-05"), "2026-10-05"],
		// 23:00 in New York is 05:00 the next day in Berlin: the date of Oct 4 is shown on Oct 5.
		["shown a day later than its date: not arrived yet on its own date", series("2026-10-01", rule({ time: "23:00", tz: NEW_YORK })), [], on("2026-10-04"), "2026-10-03"],
		["shown a day later than its date: arrived on the day it shows", series("2026-10-01", rule({ time: "23:00", tz: NEW_YORK })), [], on("2026-10-05"), "2026-10-04"],
		// 01:00 in Tokyo is 18:00 the day before in Berlin: the date of Oct 6 is shown on Oct 5.
		["shown a day earlier than its date: arrived the day before", series("2026-10-01", rule({ time: "01:00", tz: TOKYO })), [], on("2026-10-05"), "2026-10-06"],
		["timed: the switch is at midnight, not at its hour", series("2026-10-01", rule({ time: "18:00", tz: "Europe/Berlin" })), [], on("2026-10-05"), "2026-10-05"],
		["fixed, then after completion: the last fixed date until the new rule's date arrives", mixed, [], on("2026-10-04"), "2026-10-04"],
		["fixed, then after completion: its one date stays overdue", mixed, [], on("2026-10-15"), "2026-10-05"],
		["fixed, then after completion: it counts from the completion", mixed, [done("2026-10-05", "2026-10-15")], on("2026-10-15"), "2026-10-18"],
		["fixed, then after completion, then fixed again: today", mixed, [], on("2026-10-22"), "2026-10-22"],
		["changed to after completion after today was done: older days stay missed", series("2026-10-01", [["2026-10-01", rule()], ["2026-10-05", rule({ interval: 3, afterCompletion: true })]]), [done("2026-10-05")], on("2026-10-05"), "2026-10-08"],
		["after completion, left for weeks: unchanged, still its one date", series("2026-10-01", rule({ interval: 3, afterCompletion: true })), [], on("2026-11-05"), "2026-10-01"],
	])("#264: %s", (_name, rec, records, ctx, expected) => {
		expect(currentOccurrence(repeating(rec), records, ctx)).toBe(expected);
		expect(isSeriesEnded(repeating(rec), records, ctx)).toBe(expected === null);
	});

	describe("reopening", () => {
		/** `date` reopened on `ctx.today`: its record is gone and the series carries the mark. */
		const reopened = (rec: Recurrence, records: OccurrenceRecord[], date: string, ctx: ReturnType<typeof on>): [Recurrence, OccurrenceRecord[]] => {
			const left = records.filter((r) => r.occurrenceDate !== date);
			return [reopenedSeries(repeating(rec), left, date, ctx), left];
		};
		const t = on("2026-10-05");
		const yesterday = "2026-10-04";

		it.each<[string, Recurrence, OccurrenceRecord[], string[], [string, OccurrenceRecord[], string | null][]]>([
			["today's: today", daily, [done("2026-10-05")], ["2026-10-05"], [["2026-10-05", [], "2026-10-05"]]],
			[
				"yesterday's, today open: today, once done yesterday, then tomorrow",
				daily,
				[done(yesterday)],
				[yesterday],
				[
					["2026-10-05", [], "2026-10-05"],
					["2026-10-05", [done("2026-10-05")], yesterday],
					["2026-10-05", [done("2026-10-05"), done(yesterday, "2026-10-05")], "2026-10-06"],
				],
			],
			[
				"yesterday's, today done: yesterday, then tomorrow",
				daily,
				[done(yesterday), done("2026-10-05")],
				[yesterday],
				[
					["2026-10-05", [], yesterday],
					["2026-10-05", [done(yesterday, "2026-10-05")], "2026-10-06"],
				],
			],
			["a reopened day left undone: the new day once it arrives", daily, [done(yesterday), done("2026-10-05")], [yesterday], [["2026-10-06", [], "2026-10-06"]]],
			[
				"two days: the newest first",
				daily,
				[done("2026-10-02"), done("2026-10-03"), done("2026-10-05")],
				["2026-10-02", "2026-10-03"],
				[
					["2026-10-05", [], "2026-10-03"],
					["2026-10-05", [done("2026-10-03", "2026-10-05")], "2026-10-02"],
					["2026-10-05", [done("2026-10-03", "2026-10-05"), done("2026-10-02", "2026-10-05")], "2026-10-06"],
				],
			],
			[
				"the first day of a finished 3 times series: that day, and it stays",
				three,
				[done("2026-10-01"), done("2026-10-02"), done("2026-10-03")],
				["2026-10-01"],
				[
					["2026-10-05", [], "2026-10-01"],
					["2026-12-05", [], "2026-10-01"],
					["2026-12-05", [done("2026-10-01")], null],
				],
			],
		])("#264: %s", (_name, rec, records, dates, steps) => {
			let state: [Recurrence, OccurrenceRecord[]] = [rec, records];
			for (const date of dates) state = reopened(state[0], state[1], date, t);
			for (const [today, more, expected] of steps) expect(currentOccurrence(repeating(state[0]), [...state[1], ...more], on(today)), today).toBe(expected);
		});

		it("#264: a mark is written only for a day that would be missed, and expired ones are dropped with the next", () => {
			expect(reopened(daily, [done("2026-10-05")], "2026-10-05", t)[0]).toBe(daily);
			expect(reopened(daily, [done("2026-10-06", "2026-10-05"), done("2026-10-05")], "2026-10-06", t)[0]).toBe(daily);
			const first = reopened(daily, [done(yesterday), done("2026-10-05")], yesterday, t);
			expect(first[0].reopened).toEqual([{ date: yesterday, on: "2026-10-05" }]);
			// Oct 7 arrived since: the first mark no longer holds.
			const second = reopened(first[0], [...first[1], done("2026-10-06"), done("2026-10-07")], "2026-10-06", on("2026-10-07"));
			expect(second[0].reopened).toEqual([{ date: "2026-10-06", on: "2026-10-07" }]);
		});

		it("#264: a rule that counts from completion needs no mark", () => {
			const after = series("2026-10-01", rule({ interval: 3, afterCompletion: true }));
			expect(reopened(after, [done("2026-10-01"), done("2026-10-04")], "2026-10-01", t)[0]).toBe(after);
		});

		it("#264: a copy of the series carries no mark", () => {
			const [rec, left] = reopened(daily, [done(yesterday), done("2026-10-05")], yesterday, t);
			expect(restartedSeries(repeating(rec), left, t)).not.toHaveProperty("reopened");
		});
	});

	it.each<[string, Recurrence, OccurrenceRecord[], string, boolean]>([
		["the current date", daily, [], "2026-10-05", true],
		["a missed date", daily, [], "2026-10-04", true],
		["a resolved date", daily, [done("2026-10-04")], "2026-10-04", false],
		["the next date when today is done", daily, [done("2026-10-05")], "2026-10-06", true],
		["a date past the current one", daily, [], "2026-10-06", false],
		["a date before the start", daily, [], "2026-09-30", false],
		["a date the rule does not give", fridays, [], "2026-10-03", false],
		["a date past the count end", three, [], "2026-10-04", false],
		["a date that is no date", daily, [], "soon", false],
		["after completion, only its one date", series("2026-10-01", rule({ interval: 3, afterCompletion: true })), [], "2026-10-04", false],
	])("#264: whether a date can be completed or skipped: %s", (_name, rec, records, date, expected) => {
		expect(isOpenOccurrence(repeating(rec), records, date, on("2026-10-05"))).toBe(expected);
	});

	it.each<[string, Recurrence, OccurrenceRecord[], string | null]>([
		["yesterday missed: today's day", daily, [], "2026-10-05"],
		["yesterday done", daily, [done("2026-10-04")], null],
		["today done, tomorrow is next", daily, [done("2026-10-05")], null],
		["the first date", series("2026-10-05", rule()), [], null],
		["after completion", series("2026-10-01", rule({ interval: 3, afterCompletion: true })), [done("2026-10-01")], null],
	])("#264: the day the current date took over from a missed one: %s", (_name, rec, records, expected) => {
		expect(missedBeforeCurrent(repeating(rec), records, on("2026-10-05"))).toBe(expected);
	});

	it("#264: a future date of a series is never missed on the calendar, and a count end includes the missed ones", () => {
		expect(projectOccurrences(repeating(three), [], "2026-09-28", "2026-10-31", on("2026-10-02"))).toMatchObject([
			{ date: "2026-10-01", kind: "missed" },
			{ date: "2026-10-02", kind: "current" },
			{ date: "2026-10-03", kind: "future" },
		]);
		// The day a timed date is shown decides, as for the current one: Oct 4 at 23:00 in New York shows on Oct 5.
		const late = repeating(series("2026-10-03", rule({ time: "23:00", tz: NEW_YORK })));
		expect(projectOccurrences(late, [], "2026-10-01", "2026-10-05", on("2026-10-04")).map((o) => o.kind)).toEqual(["current", "future", "future"]);
	});
});

describe("isSeriesEnded and remainingCount", () => {
	it("endedAt, a reached count or a passed end date", () => {
		expect(isSeriesEnded(repeating(series("2026-10-01", rule())), [], on("2026-10-05"))).toBe(false);
		expect(isSeriesEnded(repeating(series("2026-10-01", rule(), { kind: "never" }, "2026-10-02T09:00:00.000Z")), [], on("2026-10-05"))).toBe(true);
		const count = series("2026-10-01", rule(), { kind: "count", count: 2 });
		expect(isSeriesEnded(repeating(count), [done("2026-10-01")], on("2026-10-05"))).toBe(false);
		expect(isSeriesEnded(repeating(count), [done("2026-10-01"), skipped("2026-10-02")], on("2026-10-05"))).toBe(true);
		const date = series("2026-10-01", rule(), { kind: "date", date: "2026-10-01" });
		expect(isSeriesEnded(repeating(date), [], on("2026-10-05"))).toBe(false);
		expect(isSeriesEnded(repeating(date), [done("2026-10-01")], on("2026-10-05"))).toBe(true);
	});

	it("remainingCount", () => {
		expect(remainingCount(series("2026-10-01", rule()), [])).toBeNull();
		expect(remainingCount(series("2026-10-01", rule(), { kind: "count", count: 5 }), [done("2026-10-01")])).toBe(4);
	});
});

describe("describeRule and describeEnd (the chip)", () => {
	const d = (anchor: string, r: Parameters<typeof rule>[0]) => describeRule(series(anchor, rule(r)));
	it.each([
		[d("2026-10-01", {}), "every day"],
		[d("2026-10-01", { interval: 3 }), "every 3 days"],
		[d("2026-10-09", { freq: "weekly" }), "every Fri"],
		[d("2026-10-05", { freq: "weekly", weekdays: ["FR", "MO", "WE"] }), "every Mon, Wed, Fri"],
		[d("2026-10-05", { freq: "weekly", weekdays: ["MO", "TU", "WE", "TH", "FR"] }), "every weekday"],
		[d("2026-10-05", { freq: "weekly", weekdays: ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] }), "every day"],
		[d("2026-10-05", { freq: "weekly", interval: 2, weekdays: ["MO"] }), "every 2 weeks, Mon"],
		[d("2026-10-05", { freq: "weekly", interval: 2 }), "every 2 weeks, Mon"],
		[d("2026-10-01", { freq: "monthly", monthly: { kind: "day", day: 1 } }), "monthly on the 1st"],
		[d("2026-10-22", { freq: "monthly" }), "monthly on the 22nd"],
		[d("2026-10-01", { freq: "monthly", monthly: { kind: "day", day: 31 } }), "monthly on the 31st"],
		[d("2026-10-01", { freq: "monthly", interval: 3, monthly: { kind: "day", day: 13 } }), "every 3 months on the 13th"],
		[d("2026-10-01", { freq: "monthly", monthly: { kind: "lastDay" } }), "monthly on the last day"],
		[d("2026-10-01", { freq: "monthly", interval: 2, monthly: { kind: "lastDay" } }), "every 2 months on the last day"],
		[d("2026-10-01", { freq: "monthly", monthly: { kind: "nth", n: 1, weekday: "MO" } }), "monthly on the first Monday"],
		[d("2026-10-01", { freq: "monthly", monthly: { kind: "nth", n: -1, weekday: "FR" } }), "monthly on the last Friday"],
		[d("2026-10-01", { freq: "monthly", interval: 2, monthly: { kind: "nth", n: -1, weekday: "FR" } }), "every 2 months on the last Friday"],
		[d("2026-10-01", { freq: "monthly", interval: 2, monthly: { kind: "nth", n: 3, weekday: "WE" } }), "every 2 months on the third Wednesday"],
		[d("2026-10-05", { freq: "weekly", interval: 2, weekdays: ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] }), "every 2 weeks, daily"],
		[d("2026-10-01", { interval: 3, afterCompletion: true }), "3 days after done"],
		[d("2026-10-01", { afterCompletion: true }), "1 day after done"],
		[d("2026-10-01", { freq: "weekly", interval: 2, afterCompletion: true }), "2 weeks after done"],
		[d("2026-10-01", { freq: "monthly", afterCompletion: true }), "1 month after done"],
	])("%s", (actual, expected) => {
		expect(actual).toBe(expected);
	});

	it("describes the version in force on a date, the last one by default", () => {
		const rec = series("2026-09-28", [
			["2026-09-28", rule({ freq: "weekly", weekdays: ["MO", "WE", "FR"] })],
			["2026-10-12", rule({ freq: "weekly", weekdays: ["TU", "TH"] })],
		]);
		expect(describeRule(rec)).toBe("every Tue, Thu");
		expect(describeRule(rec, "2026-10-05")).toBe("every Mon, Wed, Fri");
	});

	it("describeEnd", () => {
		expect(describeEnd(series("2026-10-01", rule()))).toBeNull();
		expect(describeEnd(series("2026-10-01", rule(), { kind: "date", date: "2026-12-31" }), "2026-10-05")).toBe("ends Dec 31");
		expect(describeEnd(series("2026-10-01", rule(), { kind: "date", date: "2027-01-15" }), "2026-10-05")).toBe("ends Jan 15, 2027");
		expect(describeEnd(series("2026-10-01", rule(), { kind: "count", count: 10 }))).toBe("ends after 10 times");
		expect(describeEnd(series("2026-10-01", rule(), { kind: "count", count: 1 }))).toBe("ends after 1 time");
	});
});

describe("projectOccurrences", () => {
	const fridays = series("2026-10-02", rule({ freq: "weekly" }));

	it("records, the current occurrence and the later dates", () => {
		const t = repeating(fridays);
		expect(projectOccurrences(t, [done("2026-10-02"), skipped("2026-10-09")], "2026-10-01", "2026-10-31", on("2026-10-05"))).toMatchObject([
			{ date: "2026-10-02", kind: "done" },
			{ date: "2026-10-09", kind: "skipped" },
			{ date: "2026-10-16", kind: "current" },
			{ date: "2026-10-23", kind: "future" },
			{ date: "2026-10-30", kind: "future" },
		]);
	});

	it("a count end limits the later dates, counting those before the window", () => {
		const t = repeating(series("2026-10-02", rule({ freq: "weekly" }), { kind: "count", count: 4 }));
		expect(projectOccurrences(t, [done("2026-10-02")], "2026-10-20", "2026-11-30", on("2026-10-05"))).toMatchObject([{ date: "2026-10-23", kind: "future" }]);
	});

	it("an ended series shows its records only", () => {
		const t = repeating(series("2026-10-02", rule({ freq: "weekly" }), { kind: "never" }, "2026-10-10T09:00:00.000Z"));
		expect(projectOccurrences(t, [done("2026-10-02")], "2026-10-01", "2026-10-31", on("2026-10-05"))).toMatchObject([{ date: "2026-10-02", kind: "done" }]);
	});

	it("after completion shows only its next date", () => {
		const t = repeating(series("2026-10-01", rule({ interval: 3, afterCompletion: true })));
		expect(projectOccurrences(t, [done("2026-10-01", "2026-10-02")], "2026-10-01", "2026-10-31", on("2026-10-05"))).toMatchObject([
			{ date: "2026-10-01", kind: "done" },
			{ date: "2026-10-05", kind: "current" },
		]);
	});

	it("a task that does not repeat projects nothing", () => {
		expect(projectOccurrences(repeating(null), [], "2026-10-01", "2026-10-31", on("2026-10-05"))).toEqual([]);
	});
});

describe("indexOccurrenceRecords and scheduleResolver", () => {
	it("groups records by task, sorted by date, and caches per map", () => {
		const map = new Map<string, OccurrenceRecord>(
			[done("2026-10-03"), done("2026-10-01"), done("2026-10-02", "2026-10-02", "t2")].map((r) => [`${r.taskId}:${r.occurrenceDate}`, r]),
		);
		const index = indexOccurrenceRecords(map);
		expect(index.get("t1")?.map((r) => r.occurrenceDate)).toEqual(["2026-10-01", "2026-10-03"]);
		expect(index.get("t2")).toHaveLength(1);
		expect(indexOccurrenceRecords(map)).toBe(index);
	});

	it("resolves like effectiveSchedule, once per task", () => {
		const t = repeating(series("2026-10-01", rule()));
		const plain = repeating(null, { id: "t2", scheduled: { kind: "date", date: "2026-10-09" } });
		const map = new Map([["t1:2026-10-01", done("2026-10-01")]]);
		const resolve = scheduleResolver({ occurrenceRecords: map }, { ...ctx, today: "2026-10-01" });
		expect(resolve(t)).toEqual({ kind: "date", date: "2026-10-02" });
		expect(resolve(t)).toBe(resolve(t));
		expect(resolve(plain)).toEqual({ kind: "date", date: "2026-10-09" });
	});
});

describe("repeatRuleProblem and normalizeRepeatRule", () => {
	it("accepts the valid forms", () => {
		expect(repeatRuleProblem(rule())).toBeNull();
		expect(repeatRuleProblem(rule({ freq: "weekly", weekdays: ["MO"], interval: 2, time: "07:00", tz: "Europe/Berlin" }))).toBeNull();
		expect(repeatRuleProblem(rule({ freq: "monthly", monthly: { kind: "day", day: 31 }, afterCompletion: true }))).toBeNull();
	});

	it.each([
		[rule({ freq: "hourly" as never })],
		[rule({ interval: 0 })],
		[rule({ interval: 1.5 })],
		[rule({ freq: "weekly", weekdays: [] })],
		[rule({ freq: "weekly", weekdays: ["XX" as never] })],
		[rule({ freq: "monthly", monthly: { kind: "day", day: 32 } })],
		[rule({ freq: "monthly", monthly: { kind: "nth", n: 5 as never, weekday: "MO" } })],
		[rule({ freq: "weekly", weekdays: ["MO"], afterCompletion: true })],
		[rule({ freq: "monthly", monthly: { kind: "lastDay" }, afterCompletion: true })],
		[rule({ time: "7am", tz: "Europe/Berlin" })],
		[rule({ time: "07:00", tz: null })],
		[rule({ time: "07:00", tz: "Nowhere/Land" })],
	])("refuses %j", (r) => {
		expect(repeatRuleProblem(r)).toEqual(expect.any(String));
	});

	it("normalizes: weekdays in Monday-first order without repeats, unused fields null", () => {
		expect(normalizeRepeatRule(rule({ freq: "weekly", weekdays: ["FR", "MO", "FR"] })).weekdays).toEqual(["MO", "FR"]);
		expect(normalizeRepeatRule(rule({ freq: "daily", weekdays: ["MO"], monthly: { kind: "lastDay" } }))).toEqual(rule());
	});
});

describe("repeatEndProblem: one check for the picker, Quick Add and the services", () => {
	// 2026-10-05 is a Monday. The services' refusals are in tests/app/recurrence-service.test.ts.
	const ENDS_BEFORE = "Ends before its first date.";
	const friday = rule({ freq: "weekly", weekdays: ["FR"] });

	it("#12: accepts never, a count of 1 to 999 and a date on or after the first occurrence", () => {
		expect(repeatEndProblem({ kind: "never" }, series("2026-10-05", rule()))).toBeNull();
		expect(repeatEndProblem({ kind: "count", count: 1 })).toBeNull();
		expect(repeatEndProblem({ kind: "count", count: 999 })).toBeNull();
		expect(repeatEndProblem({ kind: "date", date: "2026-10-05" }, series("2026-10-05", rule()))).toBeNull();
		expect(repeatEndProblem({ kind: "date", date: "2026-10-09" }, series("2026-10-05", friday))).toBeNull();
		expect(repeatEndProblem({ kind: "date", date: "2026-12-01" })).toBeNull();
	});

	it("#12: refuses a count out of range, a date that is not one, a date before the anchor or before the first occurrence", () => {
		expect(repeatEndProblem({ kind: "count", count: 0 })).toBe("End after 1 to 999 times.");
		expect(repeatEndProblem({ kind: "count", count: 1.5 })).toBe("End after 1 to 999 times.");
		expect(repeatEndProblem({ kind: "count", count: 1000 })).toBe("End after 1 to 999 times.");
		expect(repeatEndProblem({ kind: "date", date: "2026-02-30" })).toBe("The end date is not valid.");
		expect(repeatEndProblem({ kind: "date", date: "2026-10-04" }, series("2026-10-05", rule()))).toBe(ENDS_BEFORE);
		// Every Friday from Monday Oct 5, ending Wednesday Oct 7: no occurrence at all.
		expect(repeatEndProblem({ kind: "date", date: "2026-10-07" }, series("2026-10-05", friday))).toBe(ENDS_BEFORE);
		// Every 15th from Oct 5, ending Oct 14.
		expect(repeatEndProblem({ kind: "date", date: "2026-10-14" }, series("2026-10-05", rule({ freq: "monthly", monthly: { kind: "day", day: 15 } })))).toBe(ENDS_BEFORE);
	});
});

describe("startRecurrence (make repeating: Quick Add and setRepeat)", () => {
	it("no date: the fallback is the anchor", () => {
		expect(startRecurrence(null, rule(), undefined, "2026-10-05", "Europe/Berlin")).toEqual({
			recurrence: series("2026-10-05", rule()),
			timeFromSpec: false,
		});
	});

	it("a date: it becomes the anchor", () => {
		const r = startRecurrence({ kind: "date", date: "2026-10-09" }, rule({ freq: "weekly" }), { kind: "count", count: 5 }, "2026-10-05", "Europe/Berlin");
		expect(r.recurrence).toEqual(series("2026-10-09", rule({ freq: "weekly" }), { kind: "count", count: 5 }));
	});

	it("a timed date: the rule takes its wall time and zone, the anchor is its wall date", () => {
		const r = startRecurrence({ kind: "datetime", local: "2026-10-09T23:30", tz: "America/New_York" }, rule(), undefined, "2026-10-05", "Europe/Berlin");
		expect(r.timeFromSpec).toBe(true);
		expect(r.recurrence).toEqual(series("2026-10-09", rule({ time: "23:30", tz: "America/New_York" })));
	});

	it("a rule with its own time keeps it; the anchor is the display-zone date", () => {
		const r = startRecurrence(
			{ kind: "datetime", local: "2026-10-09T23:30", tz: "America/New_York" },
			rule({ time: "07:00", tz: "Europe/Berlin" }),
			undefined,
			"2026-10-05",
			"Europe/Berlin",
		);
		expect(r.timeFromSpec).toBe(false);
		expect(r.recurrence.anchor).toBe("2026-10-10");
		expect(r.recurrence.versions[0]?.rule.time).toBe("07:00");
	});

	// A weekly repeat with picked weekdays starts on its first such weekday on or after its start date, so `every 2 weeks
	// on Monday` started on a Wednesday first falls on the coming Monday.
	const weekly = (interval: number, weekdays: RepeatRule["weekdays"]): RepeatRule => rule({ freq: "weekly", interval, weekdays });
	const firstOf = (r: ReturnType<typeof startRecurrence>): string | undefined => occurrencesBetween(r.recurrence, r.recurrence.anchor, "2027-12-31", "MO")[0];

	it("#12: the anchor of a new series is the first picked weekday on or after the start for a weekly rule with weekdays, else the start", () => {
		expect(seriesAnchor("2026-10-07", weekly(2, ["MO"]))).toBe("2026-10-12");
		expect(seriesAnchor("2026-10-07", weekly(1, ["WE"]))).toBe("2026-10-07");
		expect(seriesAnchor("2026-10-07", weekly(2, ["TU", "TH"]))).toBe("2026-10-08");
		expect(seriesAnchor("2026-10-07", weekly(2, null))).toBe("2026-10-07");
		expect(seriesAnchor("2026-10-07", rule())).toBe("2026-10-07");
		expect(seriesAnchor("2026-10-07", rule({ freq: "monthly", monthly: { kind: "day", day: 5 } }))).toBe("2026-10-07");
	});

	it("#12: startRecurrence uses the anchor, so the first occurrence is the coming weekday", () => {
		const started = startRecurrence(null, weekly(2, ["MO"]), undefined, "2026-10-07", "Europe/Berlin", "MO");
		expect(started.recurrence.anchor).toBe("2026-10-12");
		expect(firstOf(started)).toBe("2026-10-12");
		const timed = startRecurrence({ kind: "datetime", local: "2026-10-07T09:00", tz: "Europe/Berlin" }, weekly(2, ["MO"]), undefined, "2026-10-07", "Europe/Berlin", "MO");
		expect(timed.recurrence.anchor).toBe("2026-10-12");
		expect(timed.recurrence.versions[0]!.rule.time).toBe("09:00");
		expect(startRecurrence(null, weekly(3, ["TU", "TH"]), undefined, "2026-10-07", "Europe/Berlin", "MO").recurrence.anchor).toBe("2026-10-08");
		// A later start moves the anchor to the first weekday on or after it.
		expect(firstOf(startRecurrence(null, weekly(2, ["MO"]), undefined, "2026-10-20", "Europe/Berlin", "MO"))).toBe("2026-10-26");
	});
});

describe("engine limits, counts and catch-up", () => {
	it("an interval above 999 is refused, and a huge stored one never hangs", () => {
		expect(repeatRuleProblem(rule({ interval: 999 }))).toBeNull();
		expect(repeatRuleProblem(rule({ interval: 1000 }))).toBe("Repeat every 1 to 999.");
		// A huge stored interval works as 999 (the validator also repairs it on load).
		const daily = series("2026-10-01", rule({ interval: 1e15 }));
		expect(occurrencesBetween(daily, "2026-10-01", "2031-10-01", "MO")).toEqual(["2026-10-01", "2029-06-26"]);
		for (const freq of ["weekly", "monthly"] as const) {
			const rec = series("2026-10-01", rule({ freq, interval: 1e15 }));
			expect(occurrencesBetween(rec, "2026-10-01", "2036-10-01", "MO")).toEqual(["2026-10-01"]);
			expect(currentOccurrence(repeating(rec), [done("2026-10-01")], on("2026-10-05"))! > "2036-10-01").toBe(true);
		}
		const monthly = series("2026-10-31", rule({ freq: "monthly", interval: Number.MAX_SAFE_INTEGER }));
		expect(occurrencesBetween(monthly, "2026-11-01", "2030-01-01", "MO")).toEqual([]);
	});

	it("a count counts only records resolved after countFrom; anchoredAt alone does not restart it", () => {
		const old = Array.from({ length: 34 }, (_, i) => ({ ...done(`2026-08-${String((i % 28) + 1).padStart(2, "0")}`), resolvedAt: `2026-09-01T00:00:${String(i).padStart(2, "0")}.000Z` }));
		const base = series("2026-10-09", rule({ freq: "weekly" }), { kind: "count", count: 5 });
		const rec = { ...base, anchoredAt: "2026-10-05T10:00:00.000Z", countFrom: "2026-10-05T10:00:00.000Z" };
		expect(isSeriesEnded(repeating(rec), old, on("2026-10-05"))).toBe(false);
		expect(remainingCount(rec, old)).toBe(5);
		const newer = [...old, { ...done("2026-10-09"), resolvedAt: "2026-10-09T09:00:00.000Z" }];
		expect(remainingCount(rec, newer)).toBe(4);
		const movedOnly = { ...base, anchoredAt: "2026-10-05T10:00:00.000Z" };
		expect(isSeriesEnded(repeating(movedOnly), old, on("2026-10-05"))).toBe(true);
		expect(remainingCount(movedOnly, old)).toBe(0);
	});

	it("a weekly rule keeps its own week start whatever the setting", () => {
		// Every 2 weeks on Sun and Mon, anchored Sun Sep 6 2026.
		const records = [done("2026-09-06"), done("2026-09-07")];
		const without = series("2026-09-06", rule({ freq: "weekly", interval: 2, weekdays: ["SU", "MO"] }));
		const a = currentOccurrence(repeating(without), records, on("2026-09-10"));
		const b = currentOccurrence(repeating(without), records, on("2026-09-10", "SU"));
		expect(a).not.toBe(b);
		const frozen = series("2026-09-06", rule({ freq: "weekly", interval: 2, weekdays: ["SU", "MO"], weekStart: "SU" }));
		expect(currentOccurrence(repeating(frozen), records, on("2026-09-10"))).toBe(currentOccurrence(repeating(frozen), records, on("2026-09-10", "SU")));
		expect(currentOccurrence(repeating(frozen), records, on("2026-09-10"))).toBe("2026-09-20");
	});

	it("normalizeRepeatRule stamps the week start on weekly rules only, keeping one already set", () => {
		expect(normalizeRepeatRule(rule({ freq: "weekly" }), "SU").weekStart).toBe("SU");
		expect(normalizeRepeatRule(rule({ freq: "weekly", weekStart: "SA" }), "SU").weekStart).toBe("SA");
		expect(normalizeRepeatRule(rule({ freq: "weekly" }))).not.toHaveProperty("weekStart");
		expect(normalizeRepeatRule(rule({ freq: "daily", weekStart: "SU" }), "SU")).not.toHaveProperty("weekStart");
		expect(repeatRuleProblem(rule({ freq: "weekly", weekStart: "TU" as never }))).toEqual(expect.any(String));
	});

	it("missed dates before the current one are missed, later ones are future", () => {
		const t = repeating(series("2026-10-01", rule()));
		expect(projectOccurrences(t, [done("2026-10-02")], "2026-10-01", "2026-10-06", on("2026-10-04"))).toMatchObject([
			{ date: "2026-10-01", kind: "missed" },
			{ date: "2026-10-02", kind: "done" },
			{ date: "2026-10-03", kind: "missed" },
			{ date: "2026-10-04", kind: "current" },
			{ date: "2026-10-05", kind: "future" },
			{ date: "2026-10-06", kind: "future" },
		]);
	});

	it("explicitRule spells out the anchor's weekday and day of month; after completion is untouched", () => {
		expect(explicitRule(rule({ freq: "weekly" }), "2026-10-09").weekdays).toEqual(["FR"]);
		expect(explicitRule(rule({ freq: "monthly" }), "2026-10-31").monthly).toEqual({ kind: "day", day: 31 });
		const after = rule({ freq: "monthly", afterCompletion: true });
		expect(explicitRule(after, "2026-10-31")).toBe(after);
		const daily = rule();
		expect(explicitRule(daily, "2026-10-31")).toBe(daily);
	});

	it("ordinal gives a day number its English suffix, teens included, and weekdayOf names the weekday of a date", () => {
		expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "31st"]);
		expect(weekdayOf("2026-10-05")).toBe("MO");
		expect(weekdayOf("2026-09-06")).toBe("SU");
	});
});

describe("comingDates: the next dates of a series and its last one", () => {
	const never: RepeatEnd = { kind: "never" };
	const until = (date: string): RepeatEnd => ({ kind: "date", date });
	const times = (count: number): RepeatEnd => ({ kind: "count", count });
	const friday = { freq: "weekly", weekdays: ["FR"] } as const satisfies Partial<RepeatRule>;

	it.each<{ name: string; anchor?: string; rule: Partial<RepeatRule>; end?: RepeatEnd; records?: OccurrenceRecord[]; moves?: OccurrenceOverride[]; dates: string[]; last: string | null }>([
		{ name: "a repeat that never ends has no last date", rule: {}, dates: ["2026-10-05", "2026-10-06", "2026-10-07"], last: null },
		{ name: "a count ends on its last time", rule: {}, end: times(5), dates: ["2026-10-05", "2026-10-06", "2026-10-07"], last: "2026-10-09" },
		{ name: "an end date ends on the last date before it", rule: friday, end: until("2026-10-29"), dates: ["2026-10-09", "2026-10-16", "2026-10-23"], last: "2026-10-23" },
		{ name: "fewer dates than asked for", rule: {}, end: times(2), dates: ["2026-10-05", "2026-10-06"], last: "2026-10-06" },
		{ name: "a date that is overdue is the first, the missed ones before it are not named", anchor: "2026-09-18", rule: friday, dates: ["2026-10-02", "2026-10-09", "2026-10-16"], last: null },
		{ name: "missed dates use up the count", anchor: "2026-09-18", rule: friday, end: times(4), dates: ["2026-10-02", "2026-10-09"], last: "2026-10-09" },
		{ name: "a date done ahead of time is left out", rule: {}, end: until("2026-10-08"), records: [done("2026-10-06", "2026-10-05"), done("2026-10-08", "2026-10-05")], dates: ["2026-10-05", "2026-10-07"], last: "2026-10-07" },
		{ name: "a moved date shows its new day, in the order of the days", rule: friday, moves: [movedDate("2026-10-16", "2026-10-22")], end: times(3), dates: ["2026-10-09", "2026-10-22", "2026-10-23"], last: "2026-10-23" },
		{ name: "a last date that was moved is named by its new day", rule: friday, moves: [movedDate("2026-10-30", "2026-11-02")], end: times(4), dates: ["2026-10-09", "2026-10-16", "2026-10-23"], last: "2026-11-02" },
		{ name: "nothing is left of a count that is used up", rule: {}, end: times(1), records: [done("2026-10-05")], dates: [], last: null },
		{ name: "from completion: the date after doing it today", rule: { interval: 3, afterCompletion: true }, dates: ["2026-10-08"], last: null },
		{ name: "from completion: an overdue date still counts from today", anchor: "2026-09-01", rule: { interval: 3, afterCompletion: true }, dates: ["2026-10-08"], last: null },
		{ name: "from completion: nothing after the last time", rule: { afterCompletion: true }, end: times(1), dates: [], last: null },
		{ name: "from completion: nothing after the end date", rule: { freq: "weekly", afterCompletion: true }, end: until("2026-10-11"), dates: [], last: null },
	])("#247: $name", (c) => {
		const anchor = c.anchor ?? (c.rule.weekdays === undefined ? "2026-10-05" : "2026-10-09");
		expect(comingDates(repeating(series(anchor, rule(c.rule), c.end ?? never)), c.records ?? [], 3, on("2026-10-05", "MO", "Europe/Berlin", c.moves))).toEqual({ dates: c.dates, last: c.last });
	});

	it("#247: a new rule counts from the series' own first date", () => {
		const rec = series("2026-09-01", [["2026-09-01", rule()], ["2026-10-05", rule({ interval: 3 })]]);
		expect(comingDates(repeating(rec), [done("2026-10-04")], 3, on("2026-10-05"))).toEqual({ dates: ["2026-10-07", "2026-10-10", "2026-10-13"], last: null });
	});

	it("#247: an end or an interval as far as they go costs no walk", () => {
		const cases: [Partial<RepeatRule>, RepeatEnd, string | null][] = [
			[{}, times(999), "2029-06-29"],
			[{}, until("9999-12-31"), "9999-12-31"],
			[{ freq: "yearly", interval: 999 }, never, null],
			[{ freq: "yearly", interval: 999 }, times(999), null],
			[{ freq: "yearly", interval: 999 }, until("9999-12-31"), "9019-10-05"],
			[{ freq: "monthly", monthly: { kind: "nth", n: -1, weekday: "FR" } }, until("9999-12-31"), "9999-12-31"],
		];
		const { ms } = measured(() => {
			for (const [r, end, last] of cases) expect(comingDates(repeating(series("2026-10-05", rule(r), end)), [], 3, on("2026-10-05")).last).toBe(last);
		});
		expect(ms).toBeLessThan(1000);
	});
});

describe("the dates around one, where the rule changed", () => {
	const every3 = rule({ interval: 3, afterCompletion: true });
	it.each<[string, [string, RepeatRule][], string, string, string, string | null]>([
		["the open date of an earlier rule that counts from completion is before it", [["2026-10-01", every3], ["2026-10-05", rule({ interval: 7 })]], "2026-10-08", "2026-10-08", "2026-10-01", "It has to stay after the date before it, Oct 1."],
		["a day after that one is free", [["2026-10-01", every3], ["2026-10-05", rule({ interval: 7 })]], "2026-10-08", "2026-10-08", "2026-10-02", null],
		["the first date of a later rule that counts from completion is after it", [["2026-10-01", rule({ interval: 7 })], ["2026-10-05", every3]], "2026-10-01", "2026-10-01", "2026-10-05", "Not possible: the next one is on Oct 5."],
		["a day before that one is free", [["2026-10-01", rule({ interval: 7 })], ["2026-10-05", every3]], "2026-10-01", "2026-10-01", "2026-10-04", null],
	])("#311: %s", (_name, rules, today, date, to, only) => {
		expect(moveChoices(repeating(series("2026-10-01", rules)), [], date, { kind: "date", date: to }, on(today)).only).toBe(only);
	});
});

describe("yearly repeats", () => {
	// A yearly repeat (#12): every N years on the anchor's month and day.

	const yearly = (patch: Parameters<typeof rule>[0] = {}) => rule({ freq: "yearly", ...patch });
	const ctx: QueryContext = { today: "2026-10-05", zone: "Europe/Berlin", upcomingDays: 7, weekStart: "MO", movesOf: movesOf() };

	describe("yearly occurrences (#12)", () => {
		it("#12: is a stored frequency", () => {
			expect(REPEAT_FREQS).toContain("yearly");
			expect(repeatRuleProblem(yearly())).toBeNull();
			expect(repeatRuleProblem(yearly({ interval: 999 }))).toBeNull();
			expect(repeatRuleProblem(yearly({ interval: 1000 }))).not.toBeNull();
		});

		it("#12: repeats on the anchor's month and day", () => {
			expect(occurrencesBetween(series("2026-10-09", yearly()), "2026-01-01", "2029-12-31", "MO")).toEqual([
				"2026-10-09",
				"2027-10-09",
				"2028-10-09",
				"2029-10-09",
			]);
		});

		it("#12: a Feb 29 anchor falls on Feb 28 in other years and comes back on Feb 29", () => {
			expect(occurrencesBetween(series("2028-02-29", yearly()), "2028-01-01", "2032-12-31", "MO")).toEqual([
				"2028-02-29",
				"2029-02-28",
				"2030-02-28",
				"2031-02-28",
				"2032-02-29",
			]);
		});

		it("#12: every 2 years counts from the anchor's year, whatever the window", () => {
			const rec = series("2026-10-09", yearly({ interval: 2 }));
			expect(occurrencesBetween(rec, "2026-01-01", "2031-12-31", "MO")).toEqual(["2026-10-09", "2028-10-09", "2030-10-09"]);
			expect(occurrencesBetween(rec, "2027-01-01", "2029-01-01", "MO")).toEqual(["2028-10-09"]);
		});

		it("#12: an end date caps the series", () => {
			const rec = series("2026-03-14", yearly(), { kind: "date", date: "2028-03-13" });
			expect(occurrencesBetween(rec, "2026-01-01", "2035-12-31", "MO")).toEqual(["2026-03-14", "2027-03-14"]);
		});

		it("#12: a count end allows that many occurrences", () => {
			const task = repeating(series("2026-03-14", yearly(), { kind: "count", count: 3 }));
			const shown = projectOccurrences(task, [], "2026-01-01", "2035-12-31", on("2026-10-05"));
			expect(shown.map((o) => o.date)).toEqual(["2026-03-14", "2027-03-14", "2028-03-14"]);
			const records = [done("2026-03-14"), done("2027-03-14"), done("2028-03-14")];
			expect(currentOccurrence(task, records, on("2028-03-14"))).toBeNull();
		});

		it("#12: an overdue yearly series is due on this year's date; the years before it are missed", () => {
			const task = repeating(series("2024-03-14", yearly()));
			expect(currentOccurrence(task, [], on("2026-10-05"))).toBe("2026-03-14");
		});

		it("#12: a timed rule keeps its wall time and zone on every year", () => {
			const task = repeating(series("2026-10-09", yearly({ time: "09:00", tz: "Europe/Berlin" })));
			expect(effectiveSchedule(task, [done("2026-10-09")], ctx)).toEqual({ kind: "datetime", local: "2027-10-09T09:00", tz: "Europe/Berlin" });
		});

		it("#12: a monthly series changed to yearly keeps the anchor's phase", () => {
			const rec = series("2026-01-15", [
				["2026-01-15", rule({ freq: "monthly" })],
				["2026-06-01", yearly()],
			]);
			expect(occurrencesBetween(rec, "2026-01-01", "2028-12-31", "MO")).toEqual([
				"2026-01-15",
				"2026-02-15",
				"2026-03-15",
				"2026-04-15",
				"2026-05-15",
				"2027-01-15",
				"2028-01-15",
			]);
		});
	});

	describe("yearly after completion (#12)", () => {
		it("#12: the next date is the completion day one interval later", () => {
			const task = repeating(series("2026-03-14", yearly({ afterCompletion: true })));
			expect(currentOccurrence(task, [], on("2026-03-01"))).toBe("2026-03-14");
			const records: OccurrenceRecord[] = [done("2026-03-14", "2026-03-20")];
			expect(currentOccurrence(task, records, on("2026-03-20"))).toBe("2027-03-20");
		});

		it("#12: every 2 years, completed on Feb 29, comes back on Feb 28", () => {
			const task = repeating(series("2028-02-20", yearly({ afterCompletion: true, interval: 2 })));
			expect(currentOccurrence(task, [done("2028-02-20", "2028-02-29")], on("2028-02-29"))).toBe("2030-02-28");
		});

		it("#12: a taken next date moves on by whole years", () => {
			const task = repeating(series("2026-03-14", yearly({ afterCompletion: true })));
			const records: OccurrenceRecord[] = [
				{ ...done("2027-03-20", "2026-01-10"), resolvedAt: "2026-01-10T09:00:00.000Z" },
				{ ...done("2026-03-14", "2026-03-20"), resolvedAt: "2026-03-20T09:00:00.000Z" },
			];
			expect(currentOccurrence(task, records, on("2026-03-20"))).toBe("2028-03-20");
		});
	});

	describe("yearly wording and stored form (#12)", () => {
		it("#12: describes the rule with the anchor's month and day", () => {
			expect(describeRule(series("2026-03-14", yearly()))).toBe("yearly on Mar 14");
			expect(describeRule(series("2026-03-14", yearly({ interval: 2 })))).toBe("every 2 years on Mar 14");
			expect(describeRule(series("2026-03-14", yearly({ afterCompletion: true })))).toBe("1 year after done");
			expect(describeRule(series("2026-03-14", yearly({ afterCompletion: true, interval: 3 })))).toBe("3 years after done");
			expect(describeRule(series("2028-02-29", yearly()))).toBe("yearly on Feb 29");
		});

		it("#12: normalizing clears weekdays and the day of month", () => {
			expect(normalizeRepeatRule(yearly({ weekdays: ["MO"], monthly: { kind: "day", day: 3 } }), "SU")).toEqual(yearly());
		});

		it("#12: making a task repeat yearly anchors it on its date and takes a timed date's time", () => {
			const started = startRecurrence({ kind: "datetime", local: "2026-10-09T08:30", tz: "Europe/Berlin" }, yearly(), undefined, "2026-10-05", "Europe/Berlin");
			expect(started.recurrence.anchor).toBe("2026-10-09");
			expect(started.recurrence.versions[0]!.rule).toEqual(yearly({ time: "08:30", tz: "Europe/Berlin" }));
		});
	});
});

// Duplicating a yearly series (#12). The copy starts on the source's current occurrence
// and takes its month and day from there. A copy of a Feb 29 series is anchored on Feb 28 (the clamped date), so
// it falls on Feb 28 in leap years too: one day before the original.

const TODAY = "2025-01-10";
const yearly = (patch: Parameters<typeof rule>[0] = {}) => rule({ freq: "yearly", ...patch });
const withSeries = (rec: Recurrence) => repeating(rec);

function copyOf(rec: Recurrence, records = [done(rec.anchor)]): Recurrence {
	return restartedSeries(withSeries(rec), records, on(TODAY));
}

describe("Duplicate of a yearly series (#12)", () => {
	it("#12: a Feb 29 source: the copy is anchored on Feb 28 and stays there in leap years", () => {
		const source = series("2024-02-29", yearly());
		const copy = copyOf(source);
		expect(copy.anchor).toBe("2025-02-28");
		expect(occurrencesBetween(copy, "2025-01-01", "2028-12-31", "MO")).toEqual(["2025-02-28", "2026-02-28", "2027-02-28", "2028-02-28"]);
		expect(occurrencesBetween(source, "2028-01-01", "2028-12-31", "MO")).toEqual(["2028-02-29"]);
	});

	it("#12: a Feb 29 source every 3 years: the copy keeps the interval from Feb 28", () => {
		const copy = copyOf(series("2024-02-29", yearly({ interval: 3 })));
		expect(copy.anchor).toBe("2027-02-28");
		expect(occurrencesBetween(copy, "2025-01-01", "2036-12-31", "MO")).toEqual(["2027-02-28", "2030-02-28", "2033-02-28", "2036-02-28"]);
	});

	it("#12: a source on another day keeps its dates", () => {
		const source = series("2024-03-14", yearly());
		const copy = copyOf(source);
		expect(copy.anchor).toBe("2025-03-14");
		expect(occurrencesBetween(copy, "2025-01-01", "2032-12-31", "MO")).toEqual(occurrencesBetween(source, copy.anchor, "2032-12-31", "MO"));
	});

	it("#12: a Feb 29 source counting from completion starts on its current occurrence (it counts from the completion)", () => {
		const copy = copyOf(series("2024-02-29", yearly({ afterCompletion: true })));
		expect(copy.anchor).toBe("2025-02-28");
	});
});

// A time in another zone is shown the day before or after its own date, and a series is anchored on its own date.
describe("a series seen from another zone starts from today", () => {
	const BERLIN = "Europe/Berlin";
	const LOS_ANGELES = "America/Los_Angeles";
	const NEW_YORK = "America/New_York";
	const shownDay = (r: RepeatRule, date: string, zone: string): string => (r.time === null || r.tz === null ? date : dateSpecDate({ kind: "datetime", local: `${date}T${r.time}`, tz: r.tz }, zone));

	it.each<[string, Partial<RepeatRule>, string, string]>([
		["a time shown the day before its own date", { time: "07:00", tz: BERLIN }, LOS_ANGELES, "2026-10-07"],
		["a time shown the day after its own date", { time: "23:00", tz: NEW_YORK }, BERLIN, "2026-10-05"],
		["a time shown on its own date, from another zone", { time: "12:00", tz: NEW_YORK }, BERLIN, "2026-10-06"],
		["a time in the display zone", { time: "07:00", tz: BERLIN }, BERLIN, "2026-10-06"],
		["no time", {}, LOS_ANGELES, "2026-10-06"],
	])("#349: the first own day shown today or later, for %s", (_name, timed, zone, expected) => {
		const r = rule(timed);
		expect(ownDayShownFrom(r, "2026-10-06", zone)).toBe(expected);
		expect(shownDay(r, expected, zone)).toBe("2026-10-06");
	});

	// Tuesday 2026-10-06 is today. A change of the repeat made today starts on the date the app shows today, so that date
	// is "today" for the question which rule is in force.
	const weekly = (timed: Partial<RepeatRule>) => rule({ freq: "weekly", weekdays: ["FR"], ...timed });
	const changedOn = (from: string, timed: Partial<RepeatRule>, later: Partial<RepeatRule> = timed): Recurrence => ({ ...series("2026-10-02", weekly(timed)), versions: [{ effectiveFrom: "2026-10-02", rule: weekly(timed) }, { effectiveFrom: from, rule: rule(later) }] });
	it.each<[string, Recurrence, string, string, RepeatRule["freq"]]>([
		["a time shown the day before its own date, changed today", changedOn("2026-10-07", { time: "07:00", tz: BERLIN }), LOS_ANGELES, "2026-10-07", "daily"],
		["a time shown the day before its own date, to change tomorrow", changedOn("2026-10-08", { time: "07:00", tz: BERLIN }), LOS_ANGELES, "2026-10-07", "weekly"],
		["a time shown the day after its own date, changed today", changedOn("2026-10-05", { time: "23:00", tz: NEW_YORK }), BERLIN, "2026-10-05", "daily"],
		["a time shown the day after its own date, changed on the day with today's number", changedOn("2026-10-06", { time: "23:00", tz: NEW_YORK }), BERLIN, "2026-10-05", "weekly"],
		["a time that only the new rule shows the day before its own date", changedOn("2026-10-07", { time: "12:00", tz: BERLIN }, { time: "07:00", tz: BERLIN }), LOS_ANGELES, "2026-10-07", "daily"],
		["a time in the display zone, changed today", changedOn("2026-10-06", { time: "07:00", tz: BERLIN }), BERLIN, "2026-10-06", "daily"],
		["a time in the display zone, to change tomorrow", changedOn("2026-10-07", { time: "07:00", tz: BERLIN }), BERLIN, "2026-10-06", "weekly"],
		["no time", changedOn("2026-10-06", {}), LOS_ANGELES, "2026-10-06", "daily"],
		["a repeat that was never changed", series("2026-10-02", weekly({ time: "07:00", tz: BERLIN })), LOS_ANGELES, "2026-10-07", "weekly"],
	])("#349: today as a date of the series, for %s", (_name, rec, zone, day, freq) => {
		expect(ownToday(rec, "2026-10-06", zone)).toBe(day);
		expect(ruleAt(rec, day).freq).toBe(freq);
	});

	// Counted from completion until today, and from today every second Monday: the copy starts on the first of those.
	it("#349: a copy takes the rule in force on the date shown today", () => {
		const timed = { time: "07:00", tz: BERLIN };
		const mondays = rule({ freq: "weekly", interval: 2, weekdays: ["MO"], ...timed });
		const rec: Recurrence = { ...series("2026-10-02", rule({ afterCompletion: true, ...timed })), versions: [{ effectiveFrom: "2026-10-02", rule: rule({ afterCompletion: true, ...timed }) }, { effectiveFrom: "2026-10-07", rule: mondays }] };
		const copy = restartedSeries(repeating(rec), [], on("2026-10-06", "MO", LOS_ANGELES));
		expect([copy.anchor, copy.versions.map((v) => v.rule.weekdays)]).toEqual(["2026-10-12", [["MO"]]]);
	});

	// Tuesday 2026-10-06 is today. The source started on Friday Oct 2 and nothing was completed, so it is overdue.
	it.each<[string, Partial<RepeatRule>, string, string, string]>([
		["counted from completion, shown the day before its own date", { interval: 2, afterCompletion: true, time: "07:00", tz: BERLIN }, LOS_ANGELES, "2026-10-07", "2026-10-06"],
		["counted from completion, shown the day after its own date", { interval: 2, afterCompletion: true, time: "23:00", tz: NEW_YORK }, BERLIN, "2026-10-05", "2026-10-06"],
		["counted from completion, in the display zone", { interval: 2, afterCompletion: true, time: "07:00", tz: BERLIN }, BERLIN, "2026-10-06", "2026-10-06"],
		["every 2 days, shown the day before its own date", { interval: 2, time: "07:00", tz: BERLIN }, LOS_ANGELES, "2026-10-08", "2026-10-07"],
		["every 2 days, shown the day after its own date", { interval: 2, time: "23:00", tz: NEW_YORK }, BERLIN, "2026-10-06", "2026-10-07"],
		["every 2 days, in the display zone", { interval: 2, time: "07:00", tz: BERLIN }, BERLIN, "2026-10-06", "2026-10-06"],
		["every day, shown the day before its own date", { time: "07:00", tz: BERLIN }, LOS_ANGELES, "2026-10-07", "2026-10-06"],
		["every day, shown the day after its own date", { time: "23:00", tz: NEW_YORK }, BERLIN, "2026-10-05", "2026-10-06"],
	])("#349: a copy of an overdue series %s starts on its first date shown today or later", (_name, timed, zone, anchor, shown) => {
		const r = rule(timed);
		const copy = restartedSeries(repeating(series("2026-10-02", r)), [], on("2026-10-06", "MO", zone));
		expect([copy.anchor, shownDay(r, copy.anchor, zone)]).toEqual([anchor, shown]);
	});
});

// A date of a series is a day in the zone of the rule's time; a new time for it is entered in the display zone.
describe("a new time for a date of a series from another zone", () => {
	const BERLIN = "Europe/Berlin";
	const NEW_YORK = "America/New_York";
	const at = (local: string, tz: string): DateSpec => ({ kind: "datetime", local, tz });
	const daily = (time: string | null, tz: string | null) => series("2026-10-05", rule({ time, tz }));

	it.each<[string, Recurrence, string, DateSpec, string, DateSpec | null]>([
		// 01:00 in Berlin shows at 19:00 of the day before in New York; 20:00 there is 02:00 in Berlin, still Oct 7.
		["on the day it shows, the day before its own", daily("01:00", BERLIN), "2026-10-07", at("2026-10-06T20:00", NEW_YORK), NEW_YORK, at("2026-10-07T02:00", BERLIN)],
		// 23:00 in New York shows at 05:00 of the day after in Berlin; 03:00 there is 21:00 in New York, still Oct 6.
		["on the day it shows, the day after its own", daily("23:00", NEW_YORK), "2026-10-06", at("2026-10-07T03:00", BERLIN), BERLIN, at("2026-10-06T21:00", NEW_YORK)],
		["on the day it shows, in the display zone", daily("19:00", BERLIN), "2026-10-06", at("2026-10-06T20:00", BERLIN), BERLIN, null],
		// 10:00 in New York shows at 16:00 of the same day in Berlin: the date keeps its number without the zone.
		["on the day it shows, which has the number of its own", daily("10:00", NEW_YORK), "2026-10-06", at("2026-10-06T17:00", BERLIN), BERLIN, null],
		// 12:00 in New York shows at 18:00 in Berlin; 02:00 of the day after is 20:00 in New York, a move to another day here.
		["on another day than it shows, inside its own day", daily("12:00", NEW_YORK), "2026-10-06", at("2026-10-07T02:00", BERLIN), BERLIN, null],
		["at the moment it has, which is no change", daily("10:00", NEW_YORK), "2026-10-06", at("2026-10-06T16:00", BERLIN), BERLIN, at("2026-10-06T10:00", NEW_YORK)],
		// 10:00 in New York is 16:00 in Berlin, a day of October 7 that is no longer the date's own there.
		["on the day with the date's own number, outside its own day", daily("01:00", BERLIN), "2026-10-07", at("2026-10-07T20:00", NEW_YORK), NEW_YORK, null],
		["on the day it shows, but outside its own day", daily("01:00", BERLIN), "2026-10-07", at("2026-10-06T10:00", NEW_YORK), NEW_YORK, null],
		["made all day", daily("01:00", BERLIN), "2026-10-07", { kind: "date", date: "2026-10-06" }, NEW_YORK, null],
		["for a rule without a time", daily(null, null), "2026-10-06", at("2026-10-07T03:00", BERLIN), BERLIN, null],
	])("#349: %s, it is kept in the zone of the rule only inside its own day, when that day has another number than the one it shows on", (_name, rec, date, to, zone, kept) => {
		expect(laterMove(repeating(rec), [], date, to, on("2026-10-06", "MO", zone)).kept).toEqual(kept ?? to);
	});

	it.each<[string, Recurrence, string, DateSpec, string]>([
		["shown the day before its own", daily("01:00", BERLIN), "2026-10-07", at("2026-10-06T20:00", NEW_YORK), NEW_YORK],
		["shown the day after its own", daily("23:00", NEW_YORK), "2026-10-06", at("2026-10-07T03:00", BERLIN), BERLIN],
		["in the display zone", daily("19:00", BERLIN), "2026-10-06", at("2026-10-06T20:00", BERLIN), BERLIN],
	])("#349: a new time on the day a date shows, %s, may go to every later date though the date before it is done", (_name, rec, date, to, zone) => {
		const before = dateRange("2026-10-05", date).slice(0, -1).map((d) => done(d));
		expect(moveChoices(repeating(rec), before, date, to, on("2026-10-06", "MO", zone))).toMatchObject({ only: null, later: null });
	});

	// 01:00 in Berlin shows at 19:00 of the day before in New York. A time before 18:00 there is on the day before in Berlin,
	// the day of the date before it: the repeat cannot keep its date, and that day is not free to start again on.
	it.each<[string, OccurrenceRecord[], string]>([
		["done", [done("2026-10-05"), done("2026-10-06")], "In Berlin time this is on Oct 6, which is already completed or skipped."],
		["skipped", [done("2026-10-05"), skipped("2026-10-06")], "In Berlin time this is on Oct 6, which is already completed or skipped."],
		["missed", [done("2026-10-05")], "In Berlin time this is on Oct 6, and it has to stay after the date before it."],
	])("#349: a new time on the day a date shows, which in the zone of the rule is the day of the %s date before it, is refused with that reason", (_name, records, reason) => {
		const choices = moveChoices(repeating(daily("01:00", BERLIN)), records, "2026-10-07", at("2026-10-06T17:30", NEW_YORK), on("2026-10-06", "MO", NEW_YORK));
		expect(choices).toMatchObject({ only: null, later: reason });
	});

	it.each<[string, Recurrence, OccurrenceRecord[], string, DateSpec, string, string]>([
		// A day between the two dates, as the app shows them, starts the repeat again there: the reason is that day's.
		["in the display zone", daily("19:00", BERLIN), [done("2026-10-05"), done("2026-10-06")], "2026-10-07", at("2026-10-06T17:30", BERLIN), BERLIN, "That date is already completed or skipped."],
		["on a day before the one the date before it shows", daily("01:00", BERLIN), [done("2026-10-05")], "2026-10-07", at("2026-10-04T17:30", NEW_YORK), NEW_YORK, "It has to stay after the date before it, Oct 5."],
	])("#349: a move that is refused by the days the app shows keeps its reason, %s", (_name, rec, records, date, to, zone, reason) => {
		expect(moveChoices(repeating(rec), records, date, to, on("2026-10-06", "MO", zone)).later).toBe(reason);
	});

	// A move to another day starts the repeat again in the zone the new value is in. Monday Oct 5 to Sunday Oct 11, 2026.
	const weekly = (weekdays: Weekday[], time: string, tz: string) => series("2026-10-05", rule({ freq: "weekly", weekdays, time, tz }));
	it.each<[string, Recurrence, string, DateSpec, string, Weekday[]]>([
		// Tuesday and Thursday 01:00 in Berlin show on Monday and Wednesday 19:00 in New York; the Wednesday one goes to Friday.
		["shown the day before their own", weekly(["TU", "TH"], "01:00", BERLIN), "2026-10-08", at("2026-10-09T19:00", NEW_YORK), NEW_YORK, ["MO", "FR"]],
		// Monday and Wednesday 23:00 in New York show on Tuesday and Thursday 05:00 in Berlin; the Thursday one goes to Saturday.
		["shown the day after their own", weekly(["MO", "WE"], "23:00", NEW_YORK), "2026-10-07", at("2026-10-10T05:00", BERLIN), BERLIN, ["TU", "SA"]],
		["shown the day before their own, round the week", weekly(["MO", "WE"], "01:00", BERLIN), "2026-10-07", at("2026-10-08T19:00", NEW_YORK), NEW_YORK, ["TH", "SU"]],
		["shown the day before their own, and made all day", weekly(["TU", "TH"], "01:00", BERLIN), "2026-10-08", { kind: "date", date: "2026-10-09" }, NEW_YORK, ["MO", "FR"]],
		["shown the day before their own, moved onto the other day as it shows", weekly(["TU", "TH"], "01:00", BERLIN), "2026-10-08", at("2026-10-12T19:00", NEW_YORK), NEW_YORK, ["MO", "WE"]],
		["in the display zone", weekly(["TU", "TH"], "19:00", BERLIN), "2026-10-08", at("2026-10-09T19:00", BERLIN), BERLIN, ["TU", "FR"]],
		["in another zone but shown on their own day", weekly(["TU", "TH"], "12:00", NEW_YORK), "2026-10-08", at("2026-10-09T18:00", BERLIN), BERLIN, ["TU", "FR"]],
	])("#349: a moved repeat keeps its other weekdays on the days they show, %s", (_name, rec, from, to, zone, weekdays) => {
		const moved = restartedRule(rec, from, to, on("2026-10-06", "MO", zone));
		expect(moved).toMatchObject(to.kind === "datetime" ? { weekdays, time: to.local.slice(11), tz: to.tz } : { weekdays, time: null, tz: null });
	});

	// Every second week counts whole weeks from the week of the first date. Wednesday and Sunday 23:00 in New York show on
	// Thursday and Monday 05:00 in Berlin. Where the week starts on Monday, that Monday is in the week after its own Sunday:
	// named Monday, it would come a whole week away. The Thursday of Oct 8 goes to Friday.
	const everySecond = (weekdays: Weekday[], weekStart?: WeekStart) => series("2026-10-07", rule({ freq: "weekly", interval: 2, weekdays, time: "23:00", tz: NEW_YORK, ...(weekStart === undefined ? {} : { weekStart }) }));
	const shownDays = (rec: Recurrence, weekStart: WeekStart) => occurrencesBetween(rec, rec.anchor, "2026-11-10", weekStart).map((d) => dateSpecDate(ruleSpec(rec, d), BERLIN));
	it.each<[string, Weekday[], WeekStart | undefined, WeekStart, string[], Weekday[], string[]]>([
		[
			"a weekday that stays shows in the week after its own: the weekdays stay as they are named, a day off",
			["WE", "SU"],
			undefined,
			"MO",
			["2026-10-08", "2026-10-12", "2026-10-22", "2026-10-26", "2026-11-05", "2026-11-09"],
			["FR", "SU"],
			["2026-10-09", "2026-10-11", "2026-10-23", "2026-10-25", "2026-11-06", "2026-11-08"],
		],
		[
			"the week of the rule starts on Sunday, so none does: they are named as they show",
			["WE", "SU"],
			"SU",
			"MO",
			["2026-10-08", "2026-10-19", "2026-10-22", "2026-11-02", "2026-11-05"],
			["MO", "FR"],
			["2026-10-09", "2026-10-19", "2026-10-23", "2026-11-02", "2026-11-06"],
		],
		[
			"the week of the app starts on Sunday, so none does: they are named as they show",
			["WE", "SU"],
			undefined,
			"SU",
			["2026-10-08", "2026-10-19", "2026-10-22", "2026-11-02", "2026-11-05"],
			["MO", "FR"],
			["2026-10-09", "2026-10-19", "2026-10-23", "2026-11-02", "2026-11-06"],
		],
		[
			"no weekday shows in another week: they are named as they show",
			["TU", "WE"],
			undefined,
			"MO",
			["2026-10-08", "2026-10-21", "2026-10-22", "2026-11-04", "2026-11-05"],
			["WE", "FR"],
			["2026-10-09", "2026-10-21", "2026-10-23", "2026-11-04", "2026-11-06"],
		],
	])("#349: a repeat on every second week moves with the later dates, and %s", (_name, weekdays, ruleWeekStart, weekStart, before, moved, after) => {
		const rec = everySecond(weekdays, ruleWeekStart);
		expect(shownDays(rec, weekStart)).toEqual(before);
		const next = restartedRule(rec, "2026-10-07", at("2026-10-09T05:00", BERLIN), on("2026-10-06", weekStart, BERLIN));
		expect(next).toMatchObject({ weekdays: moved, time: "05:00", tz: BERLIN });
		expect(shownDays(series("2026-10-09", next), weekStart)).toEqual(after);
	});
});

// The day a date was completed on is stored for the next date to count from. Up to 0.7.0 it was the day the app showed.
describe("the day a date was completed on", () => {
	const BERLIN = "Europe/Berlin";
	const record = (patch: Partial<OccurrenceRecord>): OccurrenceRecord => ({ ...done("2026-10-05"), ...patch });

	it("#349: a record of an earlier version gives the next date it always gave, with its note and its move", () => {
		// Every 2 days from completion at 23:00 in New York, done on Tuesday 04:00 in Berlin: 0.7.0 stored Tuesday.
		const t = repeating(series("2026-10-05", rule({ interval: 2, afterCompletion: true, time: "23:00", tz: "America/New_York" })));
		const old = record({ completedOn: "2026-10-06", resolvedAt: "2026-10-06T02:00:00.000Z" });
		const own = [noted("2026-10-08"), movedDate("2026-10-08", { kind: "datetime", local: "2026-10-09T20:00", tz: BERLIN })];
		const c = on("2026-10-06", "MO", BERLIN, [own[1]!]);
		expect(currentOccurrence(t, [old], c)).toBe("2026-10-08");
		expect(projectOccurrences(t, [old], "2026-10-01", "2026-10-31", c, own)).toMatchObject([
			{ date: "2026-10-05", kind: "done" },
			{ date: "2026-10-08", kind: "current", spec: { kind: "datetime", local: "2026-10-09T20:00", tz: BERLIN } },
		]);
	});

	it.each<[string, Partial<OccurrenceRecord>, string, string, boolean]>([
		["a record of an earlier version, on the day it stored", { completedOn: "2026-10-06", resolvedAt: "2026-10-06T02:00:00.000Z" }, BERLIN, "2026-10-06", true],
		["a record of an earlier version, on the day before", { completedOn: "2026-10-06", resolvedAt: "2026-10-06T02:00:00.000Z" }, BERLIN, "2026-10-05", false],
		["a record of an earlier version, late in the evening far west of UTC", { completedOn: "2026-10-05", resolvedAt: "2026-10-06T09:30:00.000Z" }, "Pacific/Pago_Pago", "2026-10-05", true],
		["a record of an earlier version, after midnight far east of UTC", { completedOn: "2026-10-06", resolvedAt: "2026-10-05T10:30:00.000Z" }, "Pacific/Kiritimati", "2026-10-06", true],
		["a record that stores the day of another zone, on the day the moment shows", { completedOn: "2026-10-05", resolvedAt: "2026-10-06T02:00:00.000Z" }, BERLIN, "2026-10-06", true],
		["a record that stores the day of another zone, on the day it stores", { completedOn: "2026-10-05", resolvedAt: "2026-10-06T02:00:00.000Z" }, BERLIN, "2026-10-05", false],
		["a record without a stored day", { completedOn: null, resolvedAt: "2026-10-06T02:00:00.000Z" }, BERLIN, "2026-10-06", true],
		["a record resolved long ago", { completedOn: "2026-09-01", resolvedAt: "2026-09-01T09:00:00.000Z" }, BERLIN, "2026-10-06", false],
		// A time that could not be read in the file was set to the oldest there is: the stored day is all that is known.
		["a record whose time was unreadable in the file, on the day it stores", { completedOn: "2026-10-06", resolvedAt: "1970-01-01T00:00:00.000Z" }, BERLIN, "2026-10-06", true],
		["a record whose time was unreadable in the file, on the day of that time", { completedOn: "2026-10-06", resolvedAt: "1970-01-01T00:00:00.000Z" }, BERLIN, "1970-01-01", false],
		["a record whose time and day were unreadable in the file", { completedOn: null, resolvedAt: "1970-01-01T00:00:00.000Z" }, BERLIN, "2026-10-06", false],
		["a record that stores the day of a zone two days ahead", { completedOn: "2026-10-06", resolvedAt: "2026-10-05T10:30:00.000Z" }, "Pacific/Pago_Pago", "2026-10-04", true],
	])("#349: it is read in the display zone, for %s", (_name, patch, zone, day, expected) => {
		expect(resolvedOn(record(patch), day, zone)).toBe(expected);
	});
});

// Monday 22:00 in New York shows on Tuesday in Berlin. The day a repeat stores for a date done then is the Tuesday; once
// it counts from completion the next date counts from the Monday.
describe("a repeat changed to count from completion", () => {
	const timed = { time: "22:00", tz: "America/New_York" };
	const weekly = series("2026-10-05", rule({ freq: "weekly", ...timed }));
	const counting = series("2026-10-05", rule({ interval: 3, afterCompletion: true, ...timed }));
	const record: OccurrenceRecord = { ...done("2026-10-05", "2026-10-06"), resolvedAt: "2026-10-06T02:00:00.000Z" };

	it.each<[string, Recurrence, OccurrenceRecord, OccurrenceRecord | null]>([
		["the last date done gets the day in the zone of the time", counting, record, { ...record, completedOn: "2026-10-05" }],
		["a date done before the repeat was moved keeps its day, since nothing counts from it", { ...counting, anchoredAt: "2026-10-07T10:00:00.000Z" }, record, null],
		// Such a time is set to the oldest there is: the stored day is all that is known.
		["a date whose time was unreadable in the file keeps its day", counting, { ...record, resolvedAt: "1970-01-01T00:00:00.000Z" }, null],
	])("#349: %s", (_name, after, stored, expected) => {
		expect(recountedRecord(weekly, after, [stored])).toEqual(expected);
	});
});

// A reopened date is current again until a later date arrives that was not yet resolved on the day it was reopened. That
// day is stored as the app showed it, and so is the day of a record. Both stay as they are when the zone of the app
// changes, so the current date does not change with it.
describe("a reopened date and the day a later date was resolved", () => {
	const NEW_YORK = "America/New_York";
	const BERLIN = "Europe/Berlin";
	const record = (date: string, completedOn: string, resolvedAt: string): OccurrenceRecord => ({ ...done(date), completedOn, resolvedAt });
	// Oct 4 was reopened on Oct 5 in Berlin, and Oct 6 was done there on Oct 6 at 03:00: a later date resolved after it, so
	// Oct 7 is current. In New York and in Los Angeles that moment is still Oct 5.
	const records = [record("2026-10-05", "2026-10-05", "2026-10-05T14:00:00.000Z"), record("2026-10-06", "2026-10-06", "2026-10-06T01:00:00.000Z")];

	it.each<[string, Partial<RepeatRule>, string]>([
		["a rule without a time, seen later from a zone further west", {}, NEW_YORK],
		["a rule timed in the zone the app had then, seen later from a zone further west", { time: "09:00", tz: BERLIN }, NEW_YORK],
		["a rule timed in another zone, seen later from a third zone", { time: "23:00", tz: NEW_YORK }, "America/Los_Angeles"],
		["a rule timed in another zone, seen from the zone of its time", { time: "09:00", tz: NEW_YORK }, NEW_YORK],
		["a rule timed in the zone of the app", { time: "09:00", tz: BERLIN }, BERLIN],
	])("#349: whether a later date was resolved since is read from the day it stores, for %s", (_name, timed, zone) => {
		const t = repeating({ ...series("2026-10-04", rule(timed)), reopened: [{ date: "2026-10-04", on: "2026-10-05" }] });
		expect(currentOccurrence(t, records, on("2026-10-06", "MO", zone))).toBe("2026-10-07");
	});
});

describe("the notes of a series' days", () => {
	const daily = repeating(series("2026-10-01", rule()));

	it("#221: a day with a note that the series gives keeps its kind", () => {
		const records = [done("2026-10-01"), skipped("2026-10-02")];
		const notes = [noted("2026-10-01"), noted("2026-10-02"), noted("2026-10-03"), noted("2026-10-05"), noted("2026-10-06")];
		const kinds = projectOccurrences(daily, records, "2026-10-01", "2026-10-06", on("2026-10-05"), notes);
		expect(kinds).toEqual(projectOccurrences(daily, records, "2026-10-01", "2026-10-06", on("2026-10-05")));
		expect(kinds.map((o) => o.kind)).toEqual(["done", "skipped", "missed", "missed", "current", "future"]);
	});

	it("#221: a day with a note that the changed rule no longer gives stays on its date, and is never current, open or counted", () => {
		// Daily until Oct 4 (Sunday), then on Mondays only, 3 times in all.
		const t = repeating(series("2026-10-04", [["2026-10-04", rule()], ["2026-10-05", rule({ freq: "weekly", weekdays: ["MO"] })]], { kind: "count", count: 3 }));
		const ctxOn = on("2026-10-06");
		const shown = projectOccurrences(t, [], "2026-10-04", "2026-10-31", ctxOn, [noted("2026-10-06")]);
		expect(shown).toMatchObject([
			{ date: "2026-10-04", kind: "missed" },
			{ date: "2026-10-05", kind: "current" },
			{ date: "2026-10-06", kind: "noted" },
			{ date: "2026-10-12", kind: "future" },
		]);
		expect(currentOccurrence(t, [], ctxOn)).toBe("2026-10-05");
		expect(isOpenOccurrence(t, [], "2026-10-06", ctxOn)).toBe(false);
	});

	it("#221: when the series ended, a missed day and a coming one stay for their notes; days of other tasks and outside the range do not show", () => {
		const ended = repeating(series("2026-10-01", rule(), { kind: "never" }, "2026-10-04T10:00:00.000Z"));
		const notes = [noted("2026-09-30"), noted("2026-10-02"), noted("2026-10-07"), noted("2026-10-03", "x.md", "other")];
		expect(projectOccurrences(ended, [done("2026-10-01")], "2026-10-01", "2026-10-31", on("2026-10-05"), notes)).toMatchObject([
			{ date: "2026-10-01", kind: "done" },
			{ date: "2026-10-02", kind: "noted" },
			{ date: "2026-10-07", kind: "noted" },
		]);
	});

	it("#221: a task that no longer repeats has its recorded days and its days with a note, and no other", () => {
		const read = (records: OccurrenceRecord[], notes = [noted("2026-10-02"), noted("2026-10-03")]) => projectOccurrences(repeating(null), records, "2026-10-01", "2026-10-31", on("2026-10-05"), notes);
		expect(read([done("2026-10-01"), done("2026-10-03"), skipped("2026-10-04")])).toMatchObject([
			{ date: "2026-10-01", kind: "done" },
			{ date: "2026-10-02", kind: "noted" },
			{ date: "2026-10-03", kind: "done" },
			{ date: "2026-10-04", kind: "skipped" },
		]);
		expect(read([], [])).toEqual([]);
	});

	it.each<[string, Task, OccurrenceRecord[], string | null]>([
		["the current day of a running series", daily, [], "2026-10-05"],
		["the next day once today is done", daily, [done("2026-10-05")], "2026-10-06"],
		["the day it was stopped on", repeating(series("2026-10-01", rule(), { kind: "never" }, "2026-10-04T10:00:00.000Z")), [], "2026-10-04"],
		["the last recorded day when that was done before the stop", repeating(series("2026-10-01", rule(), { kind: "never" }, "2026-10-04T10:00:00.000Z")), [done("2026-10-04")], "2026-10-04"],
		["the last recorded day of a series that reached its count", repeating(series("2026-10-01", rule(), { kind: "count", count: 1 }, "2026-10-01T10:00:00.000Z")), [done("2026-10-01")], "2026-10-01"],
		["the last day done since it repeats again", repeating({ ...series("2026-10-01", rule(), { kind: "count", count: 1 }, "2026-10-03T10:00:00.000Z"), anchoredAt: "2026-10-02T08:00:00.000Z", countFrom: "2026-10-02T08:00:00.000Z" }), [done("2026-10-20", "2026-10-01"), done("2026-10-03")], "2026-10-03"],
		["the coming day of a series moved there, then stopped, not one done before", repeating({ ...series("2026-10-20", rule(), { kind: "never" }, "2026-10-05T10:00:00.000Z"), anchoredAt: "2026-10-05T09:30:00.000Z" }), [done("2026-10-01")], "2026-10-20"],
		["nothing for a plain task", repeating(null), [], null],
	])("#221: a task shows the note of %s", (_name, task, records, day) => {
		expect(noteDayOf(task, records, on("2026-10-05"))).toBe(day);
	});

	it("#221: the note reader takes a plain task's own note, a series' current day, or the day asked for", () => {
		const overrides = [noted("2026-10-04"), noted("2026-10-05")];
		const read = noteResolver({ occurrenceRecords: new Map(), occurrenceOverrides: new Map(overrides.map((o) => [occurrenceRecordId(o.taskId, o.occurrenceDate), o])) }, on("2026-10-05"));
		expect(read(daily)?.path).toBe("2026-10-05.md");
		expect(read(daily, "2026-10-04")?.path).toBe("2026-10-04.md");
		expect(read(daily, "2026-10-03")).toBeNull();
		expect(read({ ...daily, id: "none" })).toBeNull();
		expect(read(repeating(null, { id: "p", descriptionNote: { path: "Own.md", linkedAt: "x" } }))?.path).toBe("Own.md");
	});
});

describe("moved dates", () => {
	// One date of a series shown on another day (#13). December 4, 11, 18 and 25, 2026 are Fridays.

	const fridays = repeating(series("2026-12-04", rule({ freq: "weekly" })));
	const settled = [done("2026-12-04"), done("2026-12-11")];
	const weekdays = repeating(series("2026-12-14", rule({ freq: "weekly", weekdays: ["MO", "TU", "WE", "TH", "FR"] })));
	const monToWed = [done("2026-12-14"), done("2026-12-15"), done("2026-12-16")];
	const monthly = repeating(series("2026-10-28", rule({ freq: "monthly" })));
	const at = (today: string, ...moves: OccurrenceOverride[]) => on(today, "MO", "Europe/Berlin", moves);
	/** Kinds by original date over [from, to], "future" ones left out. */
	const kinds = (task: Task, records: OccurrenceRecord[], ctx: ReturnType<typeof on>, from = "2026-10-01", to = "2027-01-31") =>
		Object.fromEntries(projectOccurrences(task, records, from, to, ctx).filter((o) => o.kind !== "future").map((o) => [o.date, o.kind]));
	const to21 = movedDate("2026-12-18", "2026-12-21");
	const to22 = movedDate("2026-12-25", "2026-12-22");
	const dec3 = movedDate("2026-12-28", "2026-12-03");
	const mondays = repeating(series("2026-10-05", rule({ freq: "weekly" })));
	const toWednesdays = repeating(series("2026-10-05", [["2026-10-05", rule({ freq: "weekly" })], ["2026-10-07", rule({ freq: "weekly", weekdays: ["WE"] })]]));
	const oct5 = movedDate("2026-10-05", "2026-10-07");

	describe("where a moved date came from", () => {
		const fivePm = { kind: "datetime", local: "2026-12-18T17:00", tz: "Europe/Berlin" } as const;
		const doneAt = (date: string, spec: DateSpec): OccurrenceRecord => ({ ...done(date), due: spec });
		const restarted = { ...fridays, recurrence: { ...fridays.recurrence, anchoredAt: "2027-01-01T08:00:00.000Z" } };
		it.each<[string, Task, string, OccurrenceRecord[], OccurrenceOverride[], DateSpec | null]>([
			["no moves at all", fridays, "2026-12-18", settled, [], null],
			["another date of the series was moved", fridays, "2026-12-25", settled, [to21], null],
			["an open date moved to another day", fridays, "2026-12-18", settled, [to21], { kind: "date", date: "2026-12-18" }],
			["an open date moved to a time on its own day", fridays, "2026-12-18", settled, [movedDate("2026-12-18", fivePm)], { kind: "date", date: "2026-12-18" }],
			["an open date moved back to where it was", fridays, "2026-12-18", settled, [movedDate("2026-12-18", "2026-12-18")], null],
			["a date the repeat no longer gives", fridays, "2026-12-17", settled, [movedDate("2026-12-17", "2026-12-21")], null],
			["a moved date that is done", fridays, "2026-12-18", [...settled, doneAt("2026-12-18", { kind: "date", date: "2026-12-21" })], [to21], { kind: "date", date: "2026-12-18" }],
			["done on its own day, and moved by an edit elsewhere", fridays, "2026-12-18", [...settled, doneAt("2026-12-18", { kind: "date", date: "2026-12-18" })], [to21], null],
			["done before the series was set again", restarted, "2026-12-18", [doneAt("2026-12-18", { kind: "date", date: "2026-12-21" })], [to21], { kind: "date", date: "2026-12-18" }],
		])("#13: %s", (_name, task, date, records, moves, from) => {
			expect(movedFrom(task, date, at("2026-12-19", ...moves), records)).toEqual(from);
		});
	});

	describe("which date is current", () => {
		it.each<[string, Task, OccurrenceRecord[], ReturnType<typeof on>, string | null, string | null, Record<string, string>]>([
			["moved later, before its own day: the next one, shown on the new day", fridays, settled, at("2026-12-12", to21), "2026-12-18", "2026-12-21", {}],
			["moved later, on its own day", fridays, settled, at("2026-12-18", to21), "2026-12-18", "2026-12-21", {}],
			["moved later, the day after its own", fridays, settled, at("2026-12-19", to21), "2026-12-18", "2026-12-21", {}],
			["moved later, on the new day", fridays, settled, at("2026-12-21", to21), "2026-12-18", "2026-12-21", {}],
			["moved later and left open until the day before the next", fridays, settled, at("2026-12-24", to21), "2026-12-18", "2026-12-21", {}],
			["moved later and left open when the next arrives: missed", fridays, settled, at("2026-12-25", to21), "2026-12-25", "2026-12-25", { "2026-12-18": "missed" }],
			["an older date still open, on the moved one's own day: the older is missed", fridays, [done("2026-12-04")], at("2026-12-19", to21), "2026-12-18", "2026-12-21", { "2026-12-11": "missed" }],
			["an older date still open, before the moved one's own day", fridays, [done("2026-12-04")], at("2026-12-17", to21), "2026-12-11", "2026-12-11", {}],
			["an older date still open, both left behind", fridays, [done("2026-12-04")], at("2026-12-25", to21), "2026-12-25", "2026-12-25", { "2026-12-11": "missed", "2026-12-18": "missed" }],
			["weekdays, Thursday open and Friday moved to Saturday, on Friday", weekdays, monToWed, at("2026-12-18", movedDate("2026-12-18", "2026-12-19")), "2026-12-18", "2026-12-19", { "2026-12-17": "missed" }],
			["weekdays, Friday moved to Saturday, on Monday", weekdays, [...monToWed, done("2026-12-17")], at("2026-12-21", movedDate("2026-12-18", "2026-12-19")), "2026-12-21", "2026-12-21", { "2026-12-18": "missed" }],
			["moved earlier with the one before it open, the day before the new day", fridays, settled, at("2026-12-21", to22), "2026-12-18", "2026-12-18", {}],
			["moved earlier with the one before it open, on the new day", fridays, settled, at("2026-12-22", to22), "2026-12-25", "2026-12-22", { "2026-12-18": "missed" }],
			["moved earlier and still open on its own day", fridays, settled, at("2026-12-25", to22), "2026-12-25", "2026-12-22", { "2026-12-18": "missed" }],
			["monthly on the 28th, December's moved to the 3rd, the day before", monthly, [done("2026-10-28")], at("2026-12-02", dec3), "2026-11-28", "2026-11-28", {}],
			["monthly on the 28th, December's moved to the 3rd, on the 3rd", monthly, [done("2026-10-28")], at("2026-12-03", dec3), "2026-12-28", "2026-12-03", { "2026-11-28": "missed" }],
			["done early, before its own day: the one after it", fridays, [...settled, done("2026-12-18", "2026-12-16")], at("2026-12-16", to21), "2026-12-25", "2026-12-25", {}],
			["done on its own day, ahead of the new one", fridays, [...settled, done("2026-12-18")], at("2026-12-18", to21), "2026-12-25", "2026-12-25", {}],
			["done late, on the new day", fridays, [...settled, done("2026-12-18", "2026-12-21")], at("2026-12-21", to21), "2026-12-25", "2026-12-25", {}],
			["moved earlier and done on the new day: the one after its own day", fridays, [...settled, done("2026-12-18"), done("2026-12-25", "2026-12-22")], at("2026-12-22", to22), "2027-01-01", "2027-01-01", {}],
			["moved earlier and done ahead of the new day, with the one before it open", fridays, [...settled, done("2026-12-25", "2026-12-20")], at("2026-12-20", to22), "2026-12-18", "2026-12-18", {}],
			["moved earlier: next before a later one that keeps its day", fridays, [...settled, done("2026-12-18", "2026-12-12")], at("2026-12-12", to22), "2026-12-25", "2026-12-22", {}],
		])("#13: %s", (_name, task, records, ctx, current, shown, others) => {
			expect(currentOccurrence(task, records, ctx)).toBe(current);
			expect(effectiveSchedule(task, records, ctx)).toEqual(shown === null ? null : { kind: "date", date: shown });
			const byStatus = Object.fromEntries(records.map((r) => [r.occurrenceDate, r.status]));
			expect(kinds(task, records, ctx)).toEqual({ ...byStatus, ...others, ...(current === null ? {} : { [current]: "current" }) });
			for (const [date, kind] of Object.entries(others)) expect(isOpenOccurrence(task, records, date, ctx)).toBe(kind === "missed");
		});

		it("#13: a date moved past the next one's day is not missed until its new day has come", () => {
			const far = movedDate("2026-12-18", "2026-12-28");
			expect(currentOccurrence(fridays, settled, at("2026-12-26", far))).toBe("2026-12-25");
			expect(isOpenOccurrence(fridays, settled, "2026-12-18", at("2026-12-26", far))).toBe(false);
			expect(dayKindOf(fridays, settled, "2026-12-18", at("2026-12-26", far), undefined)).toBe("future");
			// The next one done, it is the task's date again, and not overdue before its day.
			expect(currentOccurrence(fridays, [...settled, done("2026-12-25")], at("2026-12-26", far))).toBe("2026-12-18");
		});

		it("#13: a move of the time alone keeps the day and is shown", () => {
			const spec = { kind: "datetime", local: "2026-12-18T17:00", tz: "Europe/Berlin" } as const;
			const ctx = at("2026-12-18", movedDate("2026-12-18", spec));
			expect(effectiveSchedule(fridays, settled, ctx)).toEqual(spec);
			expect(kinds(fridays, settled, ctx)).toEqual({ "2026-12-04": "done", "2026-12-11": "done", "2026-12-18": "current" });
			expect(currentOccurrence(fridays, settled, { ...ctx, today: "2026-12-25" })).toBe("2026-12-25");
		});

		it("#13: a date reopened after its new day is current until the next one arrives", () => {
			const reopenOn = (today: string, left: OccurrenceRecord[]) => ({ ...fridays, recurrence: reopenedSeries(fridays, left, "2026-12-18", at(today, to21)) });
			const early = reopenOn("2026-12-22", settled);
			expect(early.recurrence).toBe(fridays.recurrence);
			expect(currentOccurrence(early, settled, at("2026-12-22", to21))).toBe("2026-12-18");
			// Reopened once the next is done: it comes back, and yields to the one after.
			const left = [...settled, done("2026-12-25")];
			const late = reopenOn("2026-12-26", left);
			expect(late.recurrence.reopened).toEqual([{ date: "2026-12-18", on: "2026-12-26" }]);
			expect(currentOccurrence(late, left, at("2026-12-26", to21))).toBe("2026-12-18");
			expect(currentOccurrence(late, left, at("2027-01-01", to21))).toBe("2027-01-01");
		});

		it("#13: a reopened date yields to a later one on the day that was moved to", () => {
			const left = [...settled, done("2026-12-25", "2026-12-19")];
			const jan1 = movedDate("2027-01-01", "2026-12-29");
			const rec = reopenedSeries(fridays, left, "2026-12-18", at("2026-12-26", jan1));
			expect(currentOccurrence({ ...fridays, recurrence: rec }, left, at("2026-12-28", jan1))).toBe("2026-12-18");
			expect(currentOccurrence({ ...fridays, recurrence: rec }, left, at("2026-12-29", jan1))).toBe("2027-01-01");
		});
	});

	describe("ends, completion and rule changes", () => {
		it("#13: the last date moved past the end date stays open until it is resolved", () => {
			const task = repeating(series("2026-12-04", rule({ freq: "weekly" }), { kind: "date", date: "2026-12-18" }));
			for (const today of ["2026-12-19", "2026-12-21", "2027-02-01"]) {
				expect(currentOccurrence(task, settled, at(today, to21))).toBe("2026-12-18");
				expect(isSeriesEnded(task, settled, at(today, to21))).toBe(false);
			}
			expect(isSeriesEnded(task, [...settled, done("2026-12-18", "2026-12-21")], at("2026-12-21", to21))).toBe(true);
		});

		// Dec 12 on daily; the last date, Friday Dec 18, shows on Monday Dec 14.
		const lastEarly = movedDate("2026-12-18", "2026-12-14");
		const toDaily = (end: RepeatEnd) => repeating(series("2026-12-04", [["2026-12-04", rule({ freq: "weekly" })], ["2026-12-12", rule()]], end));
		const untilThe17th = [...settled, ...dateRange("2026-12-12", "2026-12-17").map((d) => done(d))];
		it.each<[string, Task & { recurrence: Recurrence }, OccurrenceRecord[], OccurrenceOverride, string]>([
			["moved earlier, before an end date", toDaily({ kind: "date", date: "2026-12-18" }), untilThe17th, lastEarly, "2026-12-18"],
			["moved earlier, the last of a count", toDaily({ kind: "count", count: 9 }), untilThe17th, lastEarly, "2026-12-18"],
			["not moved, with the one before it moved past it and done", toDaily({ kind: "date", date: "2026-12-18" }), [...untilThe17th.slice(0, -1), done("2026-12-17", "2026-12-21")], movedDate("2026-12-17", "2026-12-21"), "2026-12-18"],
		])("#13: the last date stays current until it is done or skipped: %s", (_name, task, records, move, last) => {
			for (const today of ["2026-12-21", "2027-02-01"]) {
				const ctx = at(today, move);
				expect(currentOccurrence(task, records, ctx)).toBe(last);
				expect(isOpenOccurrence(task, records, last, ctx)).toBe(true);
				expect(dayKindOf(task, records, last, ctx, undefined)).toBe("current");
				expect(isSeriesEnded(task, records, ctx)).toBe(false);
				for (const record of [done(last, today), skipped(last)]) expect(isSeriesEnded(task, [...records, record], ctx)).toBe(true);
			}
		});

		it("#13: a missed date that is not the last keeps no series open, moved or not", () => {
			const task = toDaily({ kind: "date", date: "2026-12-18" });
			const all = [...untilThe17th, done("2026-12-18")];
			for (const date of ["2026-12-15", "2026-12-16"]) {
				expect(isSeriesEnded(task, all.filter((r) => r.occurrenceDate !== date), at("2026-12-19", movedDate("2026-12-16", "2026-12-14")))).toBe(true);
			}
			// Done past an end that was set later: nothing after the last record is left.
			const shortened = repeating(series("2026-12-04", rule({ freq: "weekly" }), { kind: "date", date: "2026-12-18" }));
			expect(isSeriesEnded(shortened, [...settled, done("2026-12-25")], at("2026-12-25", lastEarly))).toBe(true);
		});

		it("#13: a moved date uses one of the count's times", () => {
			const task = repeating(series("2026-12-04", rule({ freq: "weekly" }), { kind: "count", count: 4 }));
			const ctx = at("2026-12-12", to21);
			expect(projectOccurrences(task, settled, "2026-12-01", "2027-03-01", ctx).map((o) => o.date)).toEqual(["2026-12-04", "2026-12-11", "2026-12-18", "2026-12-25"]);
			expect(isSeriesEnded(task, [...settled, done("2026-12-18", "2026-12-21")], at("2026-12-21", to21))).toBe(false);
			expect(isSeriesEnded(task, [...settled, done("2026-12-18", "2026-12-21"), done("2026-12-25")], at("2026-12-25", to21))).toBe(true);
			// The last one moved earlier than one before it still counts as the last.
			const last = at("2026-12-12", to22);
			expect(projectOccurrences(task, settled, "2026-12-12", "2027-03-01", last).map((o) => [o.date, occurrenceDay(task, o.date, last, settled)])).toEqual([["2026-12-18", "2026-12-18"], ["2026-12-25", "2026-12-22"]]);
		});

		it("#13: counting from completion, the next date counts from the day it was done, not from the move", () => {
			const task = repeating(series("2026-12-01", rule({ interval: 3, afterCompletion: true })));
			const first = [done("2026-12-01")];
			const move = movedDate("2026-12-04", "2026-12-06");
			expect(effectiveSchedule(task, first, at("2026-12-02", move))).toEqual({ kind: "date", date: "2026-12-06" });
			expect(currentOccurrence(task, first, at("2026-12-09", move))).toBe("2026-12-04");
			expect(currentOccurrence(task, [...first, done("2026-12-04", "2026-12-06")], at("2026-12-06", move))).toBe("2026-12-09");
			// The first one done again on another day: the next date is another one, and the move is ignored.
			expect(effectiveSchedule(task, [done("2026-12-01", "2026-12-02")], at("2026-12-02", move))).toEqual({ kind: "date", date: "2026-12-05" });
		});

		it("#13: changed to daily around a moved date, every day still arrives and the moved one waits for its day", () => {
			const daily = repeating(series("2026-12-04", [["2026-12-04", rule({ freq: "weekly" })], ["2026-12-18", rule()]]));
			const early = [...settled, done("2026-12-19")];
			expect(currentOccurrence(daily, settled, at("2026-12-19", to21))).toBe("2026-12-19");
			expect(dayKindOf(daily, settled, "2026-12-18", at("2026-12-19", to21), undefined)).toBe("future");
			expect(currentOccurrence(daily, early, at("2026-12-19", to21))).toBe("2026-12-20");
			expect(currentOccurrence(daily, early, at("2026-12-21", to21))).toBe("2026-12-21");
			expect(dayKindOf(daily, early, "2026-12-18", at("2026-12-21", to21), undefined)).toBe("missed");
		});

		it("#13: a date moved far ahead of its day and done does not hold back the days a changed rule gives before it", () => {
			const daily = repeating(series("2026-10-28", [["2026-10-28", rule({ freq: "monthly" })], ["2026-12-05", rule()]]));
			const records = [done("2026-10-28"), done("2026-11-28"), done("2026-12-28", "2026-12-03")];
			expect(currentOccurrence(daily, records, at("2026-12-05", dec3))).toBe("2026-12-05");
			expect(currentOccurrence(daily, [...records, done("2026-12-05")], at("2026-12-05", dec3))).toBe("2026-12-06");
			expect(currentOccurrence(daily, [...records, done("2026-12-27")], at("2026-12-27", dec3))).toBe("2026-12-29");
		});

		it("#13: a move of a date the rule no longer gives is ignored, unless the date was done or skipped", () => {
			const tuesdays = repeating(series("2026-12-04", [["2026-12-04", rule({ freq: "weekly" })], ["2026-12-15", rule({ freq: "weekly", weekdays: ["TU"] })]]));
			const ctx = at("2026-12-16", to21);
			expect(currentOccurrence(tuesdays, settled, ctx)).toBe("2026-12-15");
			expect(projectOccurrences(tuesdays, settled, "2026-12-16", "2026-12-21", ctx, [to21])).toEqual([]);
			// Its note stays on the date itself.
			const both = { ...noted("2026-12-18"), movedTo: to21.movedTo };
			expect(projectOccurrences(tuesdays, settled, "2026-12-16", "2026-12-19", ctx, [both])).toMatchObject([{ date: "2026-12-18", kind: "noted" }]);
			expect(occurrenceDay(tuesdays, "2026-12-18", ctx, settled)).toBe("2026-12-18");
			const records = [...settled, { ...done("2026-12-18", "2026-12-21"), due: to21.movedTo! }];
			expect(projectOccurrences(tuesdays, records, "2026-12-20", "2026-12-21", at("2026-12-21", to21))).toMatchObject([{ date: "2026-12-18", kind: "done" }]);
			expect(occurrenceDay(tuesdays, "2026-12-18", ctx, records)).toBe("2026-12-21");
		});
	});

	describe("readers", () => {
		it.each<[string, OccurrenceOverride, string, string, string[]]>([
			["out of the range", to21, "2026-12-14", "2026-12-20", []],
			["into the range", to21, "2026-12-21", "2026-12-24", ["2026-12-18"]],
			["inside the range, once", to21, "2026-12-14", "2026-12-24", ["2026-12-18"]],
			["earlier, into the range", to22, "2026-12-19", "2026-12-24", ["2026-12-25"]],
			["earlier, out of the range", to22, "2026-12-23", "2026-12-31", []],
			["within its own day", movedDate("2026-12-18", { kind: "datetime", local: "2026-12-18T17:00", tz: "Europe/Berlin" }), "2026-12-18", "2026-12-18", ["2026-12-18"]],
		])("#13: a date moved %s", (_name, move, from, to, expected) => {
			expect(projectOccurrences(fridays, settled, from, to, at("2026-12-12", move), [move]).map((o) => o.date)).toEqual(expected);
		});

		it("#13: a day is asked for by the date it was moved from, and a move alone is no note", () => {
			const ctx = at("2026-12-19", to21);
			expect(dayKindOf(fridays, settled, "2026-12-18", ctx, to21)).toBe("current");
			expect(dayKindOf(fridays, settled, "2026-12-21", ctx, undefined)).toBeNull();
			const other = movedDate("2026-12-16", "2026-12-17");
			expect(dayKindOf(fridays, settled, "2026-12-16", at("2026-12-19", other), other)).toBeNull();
			expect(noteDayOf(fridays, settled, ctx)).toBe("2026-12-18");
		});

		it("#13: a stopped series shows a resolved date on the day it was moved to", () => {
			const stopped = repeating({ ...fridays.recurrence, endedAt: "2026-12-22T09:00:00.000Z" });
			const records = [...settled, { ...done("2026-12-18", "2026-12-21"), due: to21.movedTo! }];
			expect(projectOccurrences(stopped, records, "2026-12-20", "2026-12-22", at("2026-12-23", to21))).toMatchObject([{ date: "2026-12-18", kind: "done" }]);
			expect(occurrenceSpec(repeating(null), "2026-12-18", at("2026-12-23", to21), records)).toEqual({ kind: "date", date: "2026-12-21" });
		});

		const afterDone = repeating(series("2026-12-01", rule({ interval: 3, afterCompletion: true })));
		const dec4 = movedDate("2026-12-04", "2026-12-06");
		const stop = (task: Task & { recurrence: Recurrence }, day: string) => repeating({ ...task.recurrence, endedAt: `${day}T09:00:00.000Z` });
		it.each<[string, Task, OccurrenceRecord[], OccurrenceOverride, string, boolean]>([
			["stopped before its new day", stop(fridays, "2026-12-19"), settled, to21, "2026-12-19", true],
			["stopped before its own day", stop(fridays, "2026-12-13"), settled, to21, "2026-12-13", true],
			["stopped, counting from completion", stop(afterDone, "2026-12-05"), [done("2026-12-01")], dec4, "2026-12-05", true],
			["stopped, counting from completion, when the next date was another one", stop(afterDone, "2026-12-05"), [done("2026-12-01", "2026-12-02")], dec4, "2026-12-05", false],
			["running, counting from completion, when the next date is another one", afterDone, [done("2026-12-01", "2026-12-02")], dec4, "2026-12-05", false],
			["no longer repeating", repeating(null), [], to21, "2026-12-19", false],
		])("#13: an open date with a note keeps its move while the repeat gives it: %s", (_name, task, records, move, today, isKept) => {
			const both = { ...noted(move.occurrenceDate), movedTo: move.movedTo };
			const ctx = at(today, both);
			const [own, to] = [move.occurrenceDate, dateSpecWallDate(move.movedTo!)];
			expect(occurrenceDay(task, own, ctx, records)).toBe(isKept ? to : own);
			const shownOn = (day: string) => projectOccurrences(task, records, day, day, ctx, [both]).filter((o) => o.date === own);
			expect(shownOn(isKept ? to : own)).toEqual([{ date: own, kind: "noted", spec: { kind: "date", date: isKept ? to : own } }]);
			expect(shownOn(isKept ? own : to)).toEqual([]);
		});

		it.each<[string, Task, OccurrenceRecord[], OccurrenceOverride[], string, string, string]>([
			// Every Monday, on Wednesdays from Oct 7 on, the day Monday Oct 5 was moved to.
			["a date of the repeat before one moved there", toWednesdays, [], [oct5], "2026-10-14", "2026-10-07", "2026-10-07"],
			["a date of the repeat, the one moved there done", toWednesdays, [done("2026-10-05")], [oct5], "2026-10-14", "2026-10-07", "2026-10-07"],
			["no date is left there: its own day", mondays, [done("2026-10-05", "2026-10-07")], [oct5], "2026-10-12", "2026-10-07", "2026-10-07"],
			["the one moved there, when the date of that day was moved on", repeating(series("2026-10-05", rule())), [], [oct5, movedDate("2026-10-07", "2026-10-08")], "2026-10-14", "2026-10-07", "2026-10-05"],
		])("#13: the date behind a row drawn before a later date took over: %s", (_name, task, records, moves, today, shown, expected) => {
			expect(occurrenceDateOf(task, records, { kind: "date", date: shown }, at(today, ...moves))).toBe(expected);
		});

		it.each<[string, Task, OccurrenceOverride[], DateSpec, string]>([
			["the current date, moved", fridays, [to21], { kind: "date", date: "2026-12-21" }, "2026-12-18"],
			["a date that was not moved", fridays, [to22], { kind: "date", date: "2026-12-18" }, "2026-12-18"],
			["a coming date, moved", fridays, [to22], { kind: "date", date: "2026-12-22" }, "2026-12-25"],
			["the current date of a daily repeat, on a day another was moved to", repeating(series("2026-12-12", rule())), [to21], { kind: "date", date: "2026-12-21" }, "2026-12-21"],
			["a moved time", fridays, [movedDate("2026-12-18", { kind: "datetime", local: "2026-12-21T08:00", tz: "Europe/Berlin" })], { kind: "datetime", local: "2026-12-21T08:00", tz: "Europe/Berlin" }, "2026-12-18"],
			["a schedule nothing has now: its own day", fridays, [to21], { kind: "date", date: "2026-12-23" }, "2026-12-23"],
		])("#13: the date behind a row's schedule: %s", (_name, task, moves, shown, expected) => {
			expect(occurrenceDateOf(task, settled, shown, at("2026-12-21", ...moves))).toBe(expected);
		});

		it("#13: a date timed in another zone is moved by the day it shows", () => {
			// 20:00 in Los Angeles is 05:00 the next day in Berlin.
			const task = repeating(series("2026-12-04", rule({ freq: "weekly", time: "20:00", tz: "America/Los_Angeles" })));
			const move = movedDate("2026-12-18", { kind: "datetime", local: "2026-12-20T20:00", tz: "America/Los_Angeles" });
			expect(occurrenceDay(task, "2026-12-18", at("2026-12-19"), [])).toBe("2026-12-19");
			expect(occurrenceDay(task, "2026-12-18", at("2026-12-19", move), [])).toBe("2026-12-21");
			expect(currentOccurrence(task, settled, at("2026-12-18", move))).toBe("2026-12-18");
			expect(currentOccurrence(task, settled, at("2026-12-25", move))).toBe("2026-12-18");
			expect(currentOccurrence(task, settled, at("2026-12-26", move))).toBe("2026-12-25");
			// Moved earlier, it arrives on the Berlin day of the new time.
			const early = movedDate("2026-12-18", { kind: "datetime", local: "2026-12-15T20:00", tz: "America/Los_Angeles" });
			expect(currentOccurrence(task, [done("2026-12-04")], at("2026-12-15", early))).toBe("2026-12-11");
			expect(currentOccurrence(task, [done("2026-12-04")], at("2026-12-16", early))).toBe("2026-12-18");
		});

		it("#13: the day the current date took over is the day it arrived", () => {
			expect(missedBeforeCurrent(fridays, [done("2026-12-04")], at("2026-12-20", to21))).toBe("2026-12-18");
			expect(missedBeforeCurrent(fridays, settled, at("2026-12-23", to22))).toBe("2026-12-22");
			expect(missedBeforeCurrent(fridays, settled, at("2026-12-20", to21))).toBeNull();
		});

		it("#13: a copy starts on a date of the rule, without the moves", () => {
			expect(restartedSeries(fridays, settled, at("2026-12-12", to21)).anchor).toBe("2026-12-18");
			expect(restartedSeries(fridays, settled, at("2026-12-19", to21)).anchor).toBe("2026-12-25");
			expect(restartedSeries(fridays, [...settled, done("2026-12-18")], at("2026-12-22", to22)).anchor).toBe("2026-12-25");
		});

		it("#13: the moves of a task are read once per state, and a task without any shares one empty map", () => {
			const state = { occurrenceOverrides: new Map([["t1:2026-12-18", to21], ["t1:2026-12-11", noted("2026-12-11")]]) };
			expect([...movesResolver(state)("t1")]).toEqual([["2026-12-18", to21.movedTo]]);
			expect(movesResolver(state)("t1")).toBe(movesResolver(state)("t1"));
			expect(movesResolver(state)("t2")).toBe(movesResolver(state)("t3"));
		});
	});
});

describe("a repeat that starts again on another day", () => {
	const nth = (n: 1 | 2 | 3 | 4 | -1, weekday: Weekday) => ({ kind: "nth" as const, n, weekday });
	const weekly = (weekdays: Weekday[] | null) => rule({ freq: "weekly", weekdays });
	const monthly = (on: MonthlyOn | null) => rule({ freq: "monthly", monthly: on });

	it.each<[string, RepeatRule, string, string, RepeatRule]>([
		["only the weekday that moved changes", weekly(["MO", "WE", "FR"]), "2026-10-07", "2026-10-08", weekly(["MO", "TH", "FR"])],
		["a weekday that is picked already changes nothing", weekly([...EVERY_WEEKDAY]), "2026-10-05", "2026-10-06", weekly([...EVERY_WEEKDAY])],
		["a picked weekday in another week changes nothing", weekly(["MO"]), "2026-10-05", "2026-10-12", weekly(["MO"])],
		["one picked weekday becomes the new one, whatever weekday moved", weekly(["FR"]), "2026-10-05", "2026-10-08", weekly(["TH"])],
		["the weekday of the first date needs no change", weekly(null), "2026-10-05", "2026-10-07", weekly(null)],
		["the day of the first date needs no change", monthly(null), "2026-10-15", "2026-10-17", monthly(null)],
		["a picked day of the month", monthly({ kind: "day", day: 15 }), "2026-10-15", "2026-10-17", monthly({ kind: "day", day: 17 })],
		["day 31 on the last day of a shorter month stays", monthly({ kind: "day", day: 31 }), "2026-10-31", "2026-11-30", monthly({ kind: "day", day: 31 })],
		["the last day of the month", monthly({ kind: "lastDay" }), "2026-10-31", "2026-10-30", monthly({ kind: "day", day: 30 })],
		["the last day of the month, a month on", monthly({ kind: "lastDay" }), "2026-10-31", "2026-11-30", monthly({ kind: "lastDay" })],
		["the 2nd Tuesday to the 2nd Wednesday", monthly(nth(2, "TU")), "2026-11-10", "2026-11-11", monthly(nth(2, "WE"))],
		["the last Friday to the last Thursday", monthly(nth(-1, "FR")), "2026-11-27", "2026-11-26", monthly(nth(-1, "TH"))],
		["the last Friday to a 3rd Thursday", monthly(nth(-1, "FR")), "2026-11-27", "2026-11-19", monthly(nth(3, "TH"))],
		["the 4th Tuesday to a 5th Monday", monthly(nth(4, "TU")), "2026-11-24", "2026-11-30", monthly(nth(-1, "MO"))],
		["every 3 days", rule({ interval: 3 }), "2026-10-05", "2026-10-06", rule({ interval: 3 })],
		["yearly", rule({ freq: "yearly" }), "2026-10-05", "2026-10-06", rule({ freq: "yearly" })],
		["counting from completion", rule({ afterCompletion: true, interval: 3 }), "2026-10-05", "2026-10-06", rule({ afterCompletion: true, interval: 3 })],
	])("#13: %s", (_name, r, from, to, expected) => {
		const moved = movedRule(r, from, to);
		expect(moved).toEqual(expected);
		if (!r.afterCompletion) expect(occurrencesBetween(series(to, moved), to, to, "MO")).toEqual([to]);
	});

	it.each([
		["2026-10-01", 1],
		["2026-10-08", 2],
		["2026-10-28", 4],
		["2026-10-29", -1],
	])("#13: which one of its weekday %s is: %s, the 5th being the last", (date, n) => {
		expect(nthOfMonth(date)).toBe(n);
	});

	it("#13: a move the repeat no longer gives is stale, one of a done or a coming date is not", () => {
		const task = repeating(series("2026-10-05", weekly(["TU"])));
		const ctx = on("2026-10-05", "MO", "Europe/Berlin", [movedDate("2026-10-05", "2026-10-07"), movedDate("2026-10-12", "2026-10-14"), movedDate("2026-10-13", "2026-10-15")]);
		expect(staleMoves(task, [done("2026-10-05")], ctx)).toEqual(["2026-10-12"]);
		expect(staleMoves({ ...task, recurrence: null }, [done("2026-10-05")], ctx)).toEqual(["2026-10-12", "2026-10-13"]);
	});
});
