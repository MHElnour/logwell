import { describe, expect, it } from "vitest";
import type { RepeatEnd, RepeatRule } from "../../src/domain/types";
import { datesBefore, daysByTask, type OccurrenceOverride, occurrenceRecordId, type OccurrenceRecord, type Recurrence, ruleAt, timesLeft } from "../../src/persistence/oldRepeats";
import { dateRange, rule } from "../domain/recurrence-fixtures";
import { elapsed, measured } from "../perf/measure";
import { CALENDAR, makeOldTask } from "./fixtures";
import { currentOf, done, isComing, movedDate, noted, noteDayIn, type OldDay, type OldRepeating, on, repeating, series, shownOf, skipped, tookOverOn } from "./old-repeats-fixtures";

// Where the repeating tasks of a file up to schema 8 stand: which date is current, and what the conversion asks besides.

describe("the versions of a series", () => {
	it("a rule change from Mon/Wed/Fri to Tue/Thu on Oct 12", () => {
		const rec = series("2026-10-05", [
			["2026-10-05", rule({ freq: "weekly", weekdays: ["MO", "WE", "FR"] })],
			["2026-10-12", rule({ freq: "weekly", weekdays: ["TU", "TH"] })],
		]);
		expect(datesBefore(rec, "2026-10-19", CALENDAR)).toEqual(["2026-10-05", "2026-10-07", "2026-10-09", "2026-10-13", "2026-10-15"]);
	});

	it("those that count from completion have no dates of their own (their next date needs the records)", () => {
		expect(datesBefore(series("2026-10-01", rule({ afterCompletion: true, interval: 3 })), "2026-11-01", CALENDAR)).toEqual([]);
	});

	it("#12: a monthly series changed to yearly keeps the anchor's phase", () => {
		const rec = series("2026-01-15", [
			["2026-01-15", rule({ freq: "monthly" })],
			["2026-06-01", rule({ freq: "yearly" })],
		]);
		expect(datesBefore(rec, "2029-01-01", CALENDAR)).toEqual(["2026-01-15", "2026-02-15", "2026-03-15", "2026-04-15", "2026-05-15", "2027-01-15", "2028-01-15"]);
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
});

describe("the current date (fixed mode)", () => {
	const daily = series("2026-10-01", rule());

	it("the anchor before any record", () => {
		expect(currentOf(repeating(daily), [], on("2026-10-01"))).toBe("2026-10-01");
	});

	it("the next generated date without a record", () => {
		expect(currentOf(repeating(daily), [done("2026-10-01"), skipped("2026-10-02")], on("2026-10-02"))).toBe("2026-10-03");
	});

	it("records in any order and records of dates the rule does not generate are fine", () => {
		const weekly = series("2026-10-05", rule({ freq: "weekly" }));
		expect(currentOf(repeating(weekly), [done("2026-10-12"), done("2026-10-06"), done("2026-10-05")], on("2026-10-05"))).toBe("2026-10-19");
	});

	it("null when the task does not repeat, the series ended or the task is completed", () => {
		expect(currentOf(makeOldTask("t1"), [], on("2026-10-05"))).toBeNull();
		expect(currentOf(repeating(series("2026-10-01", rule(), { kind: "never" }, "2026-10-03T09:00:00.000Z")), [], on("2026-10-05"))).toBeNull();
		expect(currentOf(repeating(daily, { status: "completed", completedAt: "2026-10-03T09:00:00.000Z" }), [], on("2026-10-05"))).toBeNull();
	});

	it("a count end: null once the records reach it", () => {
		const rec = series("2026-10-01", rule(), { kind: "count", count: 3 });
		expect(currentOf(repeating(rec), [done("2026-10-01"), skipped("2026-10-02")], on("2026-10-05"))).toBe("2026-10-03");
		expect(currentOf(repeating(rec), [done("2026-10-01"), skipped("2026-10-02"), done("2026-10-03")], on("2026-10-05"))).toBeNull();
	});

	it("a date end: null when no date before it is left", () => {
		const rec = series("2026-10-01", rule(), { kind: "date", date: "2026-10-02" });
		expect(currentOf(repeating(rec), [done("2026-10-01")], on("2026-10-05"))).toBe("2026-10-02");
		expect(currentOf(repeating(rec), [done("2026-10-01"), done("2026-10-02")], on("2026-10-05"))).toBeNull();
	});

	it("stays cheap with three years of daily records", () => {
		const records = dateRange("2023-10-01", "2026-10-04").map((d) => done(d));
		const rec = series("2023-10-01", rule());
		const { result, ms } = measured(() => currentOf(repeating(rec), records, on("2026-10-05")));
		expect(result).toBe("2026-10-05");
		expect(ms).toBeLessThan(200);
	});
});

describe("the current date (after completion)", () => {
	const every3 = series("2026-10-01", rule({ interval: 3, afterCompletion: true }));

	it("the anchor before any record", () => {
		expect(currentOf(repeating(every3), [], on("2026-10-05"))).toBe("2026-10-01");
	});

	it("skipped: the skipped date plus the interval", () => {
		expect(currentOf(repeating(every3), [done("2026-10-01", "2026-10-02"), skipped("2026-10-05")], on("2026-10-05"))).toBe("2026-10-08");
	});

	it("user decision: completed early, the next date is the completion day plus the interval (due Oct 10, done Oct 5 → Oct 8)", () => {
		expect(currentOf(repeating(every3), [done("2026-10-10", "2026-10-05")], on("2026-10-05"))).toBe("2026-10-08");
	});

	it("user decision: completed late, the same rule (due Oct 8, done Oct 10 → Oct 13)", () => {
		expect(currentOf(repeating(every3), [done("2026-10-08", "2026-10-10")], on("2026-10-10"))).toBe("2026-10-13");
	});

	it("the base is the most recently resolved record, not the latest by date", () => {
		// Oct 10 was done early on Oct 5; then Oct 8 was done on Oct 8, which is the newer resolution.
		expect(currentOf(repeating(every3), [done("2026-10-10", "2026-10-05"), done("2026-10-08", "2026-10-08")], on("2026-10-08"))).toBe("2026-10-11");
	});

	it("a resolve-time tie prefers the done record, then the later date", () => {
		const a = { ...done("2026-10-04", "2026-10-04"), resolvedAt: "2026-10-06T09:00:00.000Z" };
		const b = { ...skipped("2026-10-06"), resolvedAt: "2026-10-06T09:00:00.000Z" };
		expect(currentOf(repeating(every3), [b, a], on("2026-10-06"))).toBe("2026-10-07");
		const c = { ...skipped("2026-10-02"), resolvedAt: "2026-10-06T09:00:00.000Z" };
		expect(currentOf(repeating(every3), [c, b], on("2026-10-06"))).toBe("2026-10-09");
	});

	it("a manual skip counts from the day it was skipped (completedOn), an automatic one from its date", () => {
		const manual = { ...skipped("2026-10-01"), completedOn: "2026-10-05" };
		expect(currentOf(repeating(every3), [manual], on("2026-10-05"))).toBe("2026-10-08");
		expect(currentOf(repeating(every3), [skipped("2026-10-01")], on("2026-10-05"))).toBe("2026-10-04");
	});

	it("a taken version floor 8,000 years past the base is passed arithmetically, not day by day", () => {
		// A fixed version every 999 months from 1976, then "1 day after done" from 9970; the base record is
		// the 1976 one (resolved last) and the floor date 9970-01-01 is taken, so the next is 9970-01-02.
		const rec = series("1976-01-01", [
			["1976-01-01", rule({ freq: "monthly", interval: 999 })],
			["9970-01-01", rule({ afterCompletion: true })],
		]);
		const fixedDates = datesBefore(rec, "9970-01-01", CALENDAR);
		const records = [
			...fixedDates.map((d) => ({ ...done(d), resolvedAt: "1975-01-01T00:00:00.000Z" })),
			{ ...done("9970-01-01"), resolvedAt: "1975-01-01T00:00:00.000Z" },
			{ ...done("1976-01-01"), resolvedAt: "2026-01-01T09:00:00.000Z" },
		];
		const ms = elapsed(() => {
			for (let i = 0; i < 100; i++) expect(currentOf(repeating(rec), records, on("2026-01-01"))).toBe("9970-01-02");
		});
		// Walking ~2.9 million days per call took about 0.75 s for the 100 calls; the arithmetic takes a few ms.
		expect(ms).toBeLessThan(250);
	});

	it("the anchor is no floor: the first occurrence done early counts from the completion day", () => {
		const later = series("2026-10-10", rule({ interval: 3, afterCompletion: true }));
		expect(currentOf(repeating(later), [done("2026-10-10", "2026-10-05")], on("2026-10-05"))).toBe("2026-10-08");
	});

	it("the first occurrence done early, then on time: the anchor stays (Oct 10 done Oct 5 → Oct 8, done Oct 8 → Oct 11)", () => {
		const later = series("2026-10-10", rule({ interval: 3, afterCompletion: true }));
		const records = [done("2026-10-10", "2026-10-05"), done("2026-10-08", "2026-10-08")];
		expect(currentOf(repeating(later), records, on("2026-10-08"))).toBe("2026-10-11");
	});

	it("anchoredAt: after a move only records resolved after it count; until one exists the next is the anchor", () => {
		const old = [done("2026-10-10"), done("2026-10-13")]; // resolved Oct 10 and Oct 13, 09:00
		const earlier = { ...series("2026-10-14", rule({ interval: 3, afterCompletion: true })), anchoredAt: "2026-10-14T08:00:00.000Z" };
		expect(currentOf(repeating(earlier), old, on("2026-10-14"))).toBe("2026-10-14");
		const moved = { ...series("2026-10-20", rule({ interval: 3, afterCompletion: true })), anchoredAt: "2026-10-14T08:00:00.000Z" };
		expect(currentOf(repeating(moved), old, on("2026-10-14"))).toBe("2026-10-20");
		// Oct 20 done early on Oct 15 (resolved after the move) → Oct 18.
		expect(currentOf(repeating(moved), [...old, done("2026-10-20", "2026-10-15")], on("2026-10-15"))).toBe("2026-10-18");
		// Without anchoredAt the old records count: Oct 13 + 3.
		expect(currentOf(repeating(series("2026-10-14", rule({ interval: 3, afterCompletion: true }))), old, on("2026-10-14"))).toBe("2026-10-16");
	});

	it("anchoredAt with a taken anchor moves on by whole intervals from the anchor", () => {
		const moved = { ...series("2026-10-13", rule({ interval: 3, afterCompletion: true })), anchoredAt: "2026-10-14T08:00:00.000Z" };
		expect(currentOf(repeating(moved), [done("2026-10-13")], on("2026-10-14"))).toBe("2026-10-16");
	});

	it("collision: a next date that already has a record moves on by whole intervals from the base", () => {
		// Oct 10 done early on Oct 5 → next Oct 8; Oct 8 done early on Oct 7 → Oct 10 is taken → Oct 13.
		const records = [done("2026-10-10", "2026-10-05"), done("2026-10-08", "2026-10-07")];
		expect(currentOf(repeating(every3), records, on("2026-10-07"))).toBe("2026-10-13");
		const months = series("2026-01-31", rule({ freq: "monthly", afterCompletion: true }));
		// Base Jan 31 + 1 month = Feb 28 is taken → Jan 31 + 2 months = Mar 31 (from the base, never chained).
		expect(currentOf(repeating(months), [done("2026-02-28", "2026-01-20"), done("2026-01-31", "2026-01-31")], on("2026-02-01"))).toBe("2026-03-31");
	});

	it("weeks and months; a month keeps the completion day where it exists (clamped)", () => {
		const weeks = series("2026-10-01", rule({ freq: "weekly", interval: 2, afterCompletion: true }));
		expect(currentOf(repeating(weeks), [done("2026-10-01", "2026-10-03")], on("2026-10-05"))).toBe("2026-10-17");
		const months = series("2026-01-31", rule({ freq: "monthly", monthly: { kind: "day", day: 31 }, afterCompletion: true }));
		expect(currentOf(repeating(months), [done("2026-01-31")], on("2026-02-05"))).toBe("2026-02-28");
	});

	it("a count end applies too", () => {
		const rec = series("2026-10-01", rule({ interval: 3, afterCompletion: true }), { kind: "count", count: 1 });
		expect(currentOf(repeating(rec), [done("2026-10-01")], on("2026-10-05"))).toBeNull();
	});

	it("a date end: null when the next date is after it", () => {
		const rec = series("2026-10-01", rule({ interval: 3, afterCompletion: true }), { kind: "date", date: "2026-10-03" });
		expect(currentOf(repeating(rec), [done("2026-10-01")], on("2026-10-05"))).toBeNull();
	});

	it("a fixed rule changed to after completion: the new version counts from the last record, not before its start", () => {
		const rec = series("2026-09-28", [
			["2026-09-28", rule({ freq: "weekly" })],
			["2026-10-05", rule({ interval: 3, afterCompletion: true })],
		]);
		expect(currentOf(repeating(rec), [done("2026-09-28")], on("2026-10-05"))).toBe("2026-10-05");
		expect(currentOf(repeating(rec), [done("2026-09-28"), done("2026-10-05", "2026-10-06")], on("2026-10-06"))).toBe("2026-10-09");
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
		expect(currentOf(repeating(every3), [...upTo, done("2026-10-10", completedOn)], on(completedOn))).toBe("2026-10-13");
	});
});

describe("what the current date is due", () => {
	it("an all-day series gives its current occurrence as a date", () => {
		expect(shownOf(repeating(series("2026-10-01", rule())), [done("2026-10-01")], on("2026-10-02"))).toEqual({ kind: "date", date: "2026-10-02" });
	});

	it("a timed series gives wall time and zone of the rule in force on that date", () => {
		const rec = series("2026-10-01", [
			["2026-10-01", rule({ time: "07:00", tz: "Europe/Berlin" })],
			["2026-10-02", rule({ time: "18:30", tz: "America/New_York" })],
		]);
		expect(shownOf(repeating(rec), [], on("2026-10-01"))).toEqual({ kind: "datetime", local: "2026-10-01T07:00", tz: "Europe/Berlin" });
		expect(shownOf(repeating(rec), [done("2026-10-01")], on("2026-10-01"))).toEqual({ kind: "datetime", local: "2026-10-02T18:30", tz: "America/New_York" });
	});

	it("an ended series has none", () => {
		expect(shownOf(repeating(series("2026-10-01", rule(), { kind: "never" }, "2026-10-02T09:00:00.000Z")), [], on("2026-10-05"))).toBeNull();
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

	it.each<[string, Recurrence, OccurrenceRecord[], OldDay, string | null]>([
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
		expect(currentOf(repeating(rec), records, ctx)).toBe(expected);
	});

	describe("a reopened date", () => {
		/** `date` reopened on `ctx.today`: its record is gone and the series carries the mark. */
		const reopened = (rec: Recurrence, records: OccurrenceRecord[], date: string, ctx: OldDay): [Recurrence, OccurrenceRecord[]] => {
			const left = records.filter((r) => r.occurrenceDate !== date);
			return [{ ...rec, reopened: [...(rec.reopened ?? []), { date, on: ctx.today }] }, left];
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
			for (const [today, more, expected] of steps) expect(currentOf(repeating(state[0]), [...state[1], ...more], on(today)), today).toBe(expected);
		});
	});

	it.each<[string, Recurrence, OccurrenceRecord[], string | null]>([
		["yesterday missed: today's day", daily, [], "2026-10-05"],
		["yesterday done", daily, [done("2026-10-04")], null],
		["today done, tomorrow is next", daily, [done("2026-10-05")], null],
		["the first date", series("2026-10-05", rule()), [], null],
		["after completion", series("2026-10-01", rule({ interval: 3, afterCompletion: true })), [done("2026-10-01")], null],
	])("#264: the day the current date took over from a missed one: %s", (_name, rec, records, expected) => {
		expect(tookOverOn(repeating(rec), records, on("2026-10-05"))).toBe(expected);
	});
});

describe("a series that is over, and timesLeft", () => {
	it("endedAt, a reached count or a passed end date", () => {
		const current = (rec: Recurrence, records: OccurrenceRecord[] = []) => currentOf(repeating(rec), records, on("2026-10-05"));
		expect(current(series("2026-10-01", rule()))).toBe("2026-10-05");
		expect(current(series("2026-10-01", rule(), { kind: "never" }, "2026-10-02T09:00:00.000Z"))).toBeNull();
		const count = series("2026-10-01", rule(), { kind: "count", count: 2 });
		expect(current(count, [done("2026-10-01")])).toBe("2026-10-02");
		expect(current(count, [done("2026-10-01"), skipped("2026-10-02")])).toBeNull();
		const date = series("2026-10-01", rule(), { kind: "date", date: "2026-10-01" });
		expect(current(date)).toBe("2026-10-01");
		expect(current(date, [done("2026-10-01")])).toBeNull();
	});

	it("a count counts only records resolved after countFrom; anchoredAt alone does not restart it", () => {
		const old = Array.from({ length: 34 }, (_, i) => ({ ...done(`2026-08-${String((i % 28) + 1).padStart(2, "0")}`), resolvedAt: `2026-09-01T00:00:${String(i).padStart(2, "0")}.000Z` }));
		const base = series("2026-10-09", rule({ freq: "weekly" }), { kind: "count", count: 5 });
		const rec = { ...base, anchoredAt: "2026-10-05T10:00:00.000Z", countFrom: "2026-10-05T10:00:00.000Z" };
		expect(currentOf(repeating(rec), old, on("2026-10-05"))).toBe("2026-10-09");
		expect(timesLeft(5, rec, old)).toBe(5);
		const newer = [...old, { ...done("2026-10-09"), resolvedAt: "2026-10-09T09:00:00.000Z" }];
		expect(timesLeft(5, rec, newer)).toBe(4);
		const movedOnly = { ...base, anchoredAt: "2026-10-05T10:00:00.000Z" };
		expect(currentOf(repeating(movedOnly), old, on("2026-10-05"))).toBeNull();
		expect(timesLeft(5, movedOnly, old)).toBe(-29);
	});
});

describe("the week start of a rule", () => {
	it("a weekly rule keeps its own week start whatever the setting; one without takes that of the setting", () => {
		// Every 2 weeks on Sun and Mon, anchored Sun Sep 6 2026.
		const records = [done("2026-09-06"), done("2026-09-07")];
		const without = series("2026-09-06", rule({ freq: "weekly", interval: 2, weekdays: ["SU", "MO"] }));
		const a = currentOf(repeating(without), records, on("2026-09-10"));
		const b = currentOf(repeating(without), records, on("2026-09-10", "SU"));
		expect(a).not.toBe(b);
		const frozen = series("2026-09-06", rule({ freq: "weekly", interval: 2, weekdays: ["SU", "MO"], weekStart: "SU" }));
		expect(currentOf(repeating(frozen), records, on("2026-09-10"))).toBe(currentOf(repeating(frozen), records, on("2026-09-10", "SU")));
		expect(currentOf(repeating(frozen), records, on("2026-09-10"))).toBe("2026-09-20");
	});
});

describe("yearly series", () => {
	const yearly = (patch: Parameters<typeof rule>[0] = {}) => rule({ freq: "yearly", ...patch });

	it("#12: a count end allows that many occurrences", () => {
		const task = repeating(series("2026-03-14", yearly(), { kind: "count", count: 3 }));
		const records = [done("2026-03-14"), done("2027-03-14"), done("2028-03-14")];
		expect(currentOf(task, records.slice(0, 2), on("2028-03-14"))).toBe("2028-03-14");
		expect(currentOf(task, records, on("2028-03-14"))).toBeNull();
	});

	it("#12: an overdue yearly series is due on this year's date; the years before it are missed", () => {
		const task = repeating(series("2024-03-14", yearly()));
		expect(currentOf(task, [], on("2026-10-05"))).toBe("2026-03-14");
	});

	it("#12: a timed rule keeps its wall time and zone on every year", () => {
		const task = repeating(series("2026-10-09", yearly({ time: "09:00", tz: "Europe/Berlin" })));
		expect(shownOf(task, [done("2026-10-09")], on("2026-10-05"))).toEqual({ kind: "datetime", local: "2027-10-09T09:00", tz: "Europe/Berlin" });
	});

	it("#12: the next date is the completion day one interval later", () => {
		const task = repeating(series("2026-03-14", yearly({ afterCompletion: true })));
		expect(currentOf(task, [], on("2026-03-01"))).toBe("2026-03-14");
		const records: OccurrenceRecord[] = [done("2026-03-14", "2026-03-20")];
		expect(currentOf(task, records, on("2026-03-20"))).toBe("2027-03-20");
	});

	it("#12: every 2 years, completed on Feb 29, comes back on Feb 28", () => {
		const task = repeating(series("2028-02-20", yearly({ afterCompletion: true, interval: 2 })));
		expect(currentOf(task, [done("2028-02-20", "2028-02-29")], on("2028-02-29"))).toBe("2030-02-28");
	});

	it("#12: a taken next date moves on by whole years", () => {
		const task = repeating(series("2026-03-14", yearly({ afterCompletion: true })));
		const records: OccurrenceRecord[] = [
			{ ...done("2027-03-20", "2026-01-10"), resolvedAt: "2026-01-10T09:00:00.000Z" },
			{ ...done("2026-03-14", "2026-03-20"), resolvedAt: "2026-03-20T09:00:00.000Z" },
		];
		expect(currentOf(task, records, on("2026-03-20"))).toBe("2028-03-20");
	});
});

// The day a date was completed on is stored for the next date to count from. Up to 0.7.0 it was the day the app showed.
describe("the day a date was completed on", () => {
	const BERLIN = "Europe/Berlin";
	const record = (patch: Partial<OccurrenceRecord>): OccurrenceRecord => ({ ...done("2026-10-05"), ...patch });

	it("#349: a record of an earlier version gives the next date it always gave, with its move", () => {
		// Every 2 days from completion at 23:00 in New York, done on Tuesday 04:00 in Berlin: 0.7.0 stored Tuesday.
		const t = repeating(series("2026-10-05", rule({ interval: 2, afterCompletion: true, time: "23:00", tz: "America/New_York" })));
		const old = record({ completedOn: "2026-10-06", resolvedAt: "2026-10-06T02:00:00.000Z" });
		const to = { kind: "datetime", local: "2026-10-09T20:00", tz: BERLIN } as const;
		const c = on("2026-10-06", "MO", BERLIN, [movedDate("2026-10-08", to)]);
		expect(currentOf(t, [old], c)).toBe("2026-10-08");
		expect(shownOf(t, [old], c)).toEqual(to);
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
		expect(currentOf(t, records, on("2026-10-06", "MO", zone))).toBe("2026-10-07");
	});
});

describe("the notes of a series' days", () => {
	const daily = repeating(series("2026-10-01", rule()));

	it.each<[string, OldRepeating, OccurrenceRecord[], string]>([
		["the current day of a running series", daily, [], "2026-10-05"],
		["the next day once today is done", daily, [done("2026-10-05")], "2026-10-06"],
		["the day it was stopped on", repeating(series("2026-10-01", rule(), { kind: "never" }, "2026-10-04T10:00:00.000Z")), [], "2026-10-04"],
		["the last recorded day when that was done before the stop", repeating(series("2026-10-01", rule(), { kind: "never" }, "2026-10-04T10:00:00.000Z")), [done("2026-10-04")], "2026-10-04"],
		["the last recorded day of a series that reached its count", repeating(series("2026-10-01", rule(), { kind: "count", count: 1 }, "2026-10-01T10:00:00.000Z")), [done("2026-10-01")], "2026-10-01"],
		["the last day done since it repeats again", repeating({ ...series("2026-10-01", rule(), { kind: "count", count: 1 }, "2026-10-03T10:00:00.000Z"), anchoredAt: "2026-10-02T08:00:00.000Z", countFrom: "2026-10-02T08:00:00.000Z" }), [done("2026-10-20", "2026-10-01"), done("2026-10-03")], "2026-10-03"],
		["the coming day of a series moved there, then stopped, not one done before", repeating({ ...series("2026-10-20", rule(), { kind: "never" }, "2026-10-05T10:00:00.000Z"), anchoredAt: "2026-10-05T09:30:00.000Z" }), [done("2026-10-01")], "2026-10-20"],
	])("#221: a task shows the note of %s", (_name, task, records, day) => {
		expect(noteDayIn(task, records, on("2026-10-05"))).toBe(day);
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
	const to21 = movedDate("2026-12-18", "2026-12-21");
	const to22 = movedDate("2026-12-25", "2026-12-22");
	const dec3 = movedDate("2026-12-28", "2026-12-03");

	describe("which date is current", () => {
		it.each<[string, OldRepeating, OccurrenceRecord[], OldDay, string | null, string | null, string[]]>([
			["moved later, before its own day: the next one, shown on the new day", fridays, settled, at("2026-12-12", to21), "2026-12-18", "2026-12-21", []],
			["moved later, on its own day", fridays, settled, at("2026-12-18", to21), "2026-12-18", "2026-12-21", []],
			["moved later, the day after its own", fridays, settled, at("2026-12-19", to21), "2026-12-18", "2026-12-21", []],
			["moved later, on the new day", fridays, settled, at("2026-12-21", to21), "2026-12-18", "2026-12-21", []],
			["moved later and left open until the day before the next", fridays, settled, at("2026-12-24", to21), "2026-12-18", "2026-12-21", []],
			["moved later and left open when the next arrives: missed", fridays, settled, at("2026-12-25", to21), "2026-12-25", "2026-12-25", ["2026-12-18"]],
			["an older date still open, on the moved one's own day: the older is missed", fridays, [done("2026-12-04")], at("2026-12-19", to21), "2026-12-18", "2026-12-21", ["2026-12-11"]],
			["an older date still open, before the moved one's own day", fridays, [done("2026-12-04")], at("2026-12-17", to21), "2026-12-11", "2026-12-11", []],
			["an older date still open, both left behind", fridays, [done("2026-12-04")], at("2026-12-25", to21), "2026-12-25", "2026-12-25", ["2026-12-11", "2026-12-18"]],
			["weekdays, Thursday open and Friday moved to Saturday, on Friday", weekdays, monToWed, at("2026-12-18", movedDate("2026-12-18", "2026-12-19")), "2026-12-18", "2026-12-19", ["2026-12-17"]],
			["weekdays, Friday moved to Saturday, on Monday", weekdays, [...monToWed, done("2026-12-17")], at("2026-12-21", movedDate("2026-12-18", "2026-12-19")), "2026-12-21", "2026-12-21", ["2026-12-18"]],
			["moved earlier with the one before it open, the day before the new day", fridays, settled, at("2026-12-21", to22), "2026-12-18", "2026-12-18", []],
			["moved earlier with the one before it open, on the new day", fridays, settled, at("2026-12-22", to22), "2026-12-25", "2026-12-22", ["2026-12-18"]],
			["moved earlier and still open on its own day", fridays, settled, at("2026-12-25", to22), "2026-12-25", "2026-12-22", ["2026-12-18"]],
			["monthly on the 28th, December's moved to the 3rd, the day before", monthly, [done("2026-10-28")], at("2026-12-02", dec3), "2026-11-28", "2026-11-28", []],
			["monthly on the 28th, December's moved to the 3rd, on the 3rd", monthly, [done("2026-10-28")], at("2026-12-03", dec3), "2026-12-28", "2026-12-03", ["2026-11-28"]],
			["done early, before its own day: the one after it", fridays, [...settled, done("2026-12-18", "2026-12-16")], at("2026-12-16", to21), "2026-12-25", "2026-12-25", []],
			["done on its own day, ahead of the new one", fridays, [...settled, done("2026-12-18")], at("2026-12-18", to21), "2026-12-25", "2026-12-25", []],
			["done late, on the new day", fridays, [...settled, done("2026-12-18", "2026-12-21")], at("2026-12-21", to21), "2026-12-25", "2026-12-25", []],
			["moved earlier and done on the new day: the one after its own day", fridays, [...settled, done("2026-12-18"), done("2026-12-25", "2026-12-22")], at("2026-12-22", to22), "2027-01-01", "2027-01-01", []],
			["moved earlier and done ahead of the new day, with the one before it open", fridays, [...settled, done("2026-12-25", "2026-12-20")], at("2026-12-20", to22), "2026-12-18", "2026-12-18", []],
			["moved earlier: next before a later one that keeps its day", fridays, [...settled, done("2026-12-18", "2026-12-12")], at("2026-12-12", to22), "2026-12-25", "2026-12-22", []],
		])("#13: %s", (_name, task, records, ctx, current, shown, missed) => {
			expect(currentOf(task, records, ctx)).toBe(current);
			expect(shownOf(task, records, ctx)).toEqual(shown === null ? null : { kind: "date", date: shown });
			for (const date of missed) expect(isComing(task, records, date, ctx)).toBe(false);
		});

		it("#13: a date moved past the next one's day is not missed until its new day has come", () => {
			const far = movedDate("2026-12-18", "2026-12-28");
			expect(currentOf(fridays, settled, at("2026-12-26", far))).toBe("2026-12-25");
			expect(isComing(fridays, settled, "2026-12-18", at("2026-12-26", far))).toBe(true);
			// The next one done, it is the task's date again, and not overdue before its day.
			expect(currentOf(fridays, [...settled, done("2026-12-25")], at("2026-12-26", far))).toBe("2026-12-18");
		});

		it("#13: a move of the time alone keeps the day and is shown", () => {
			const spec = { kind: "datetime", local: "2026-12-18T17:00", tz: "Europe/Berlin" } as const;
			const ctx = at("2026-12-18", movedDate("2026-12-18", spec));
			expect(shownOf(fridays, settled, ctx)).toEqual(spec);
			expect(currentOf(fridays, settled, { ...ctx, today: "2026-12-25" })).toBe("2026-12-25");
		});

		it("#13: a date reopened after its new day is current until the next one arrives", () => {
			// Reopened once the next is done: it comes back, and yields to the one after.
			const left = [...settled, done("2026-12-25")];
			const late = repeating({ ...fridays.recurrence, reopened: [{ date: "2026-12-18", on: "2026-12-26" }] });
			expect(currentOf(late, left, at("2026-12-26", to21))).toBe("2026-12-18");
			expect(currentOf(late, left, at("2027-01-01", to21))).toBe("2027-01-01");
		});

		it("#13: a reopened date yields to a later one on the day that was moved to", () => {
			const left = [...settled, done("2026-12-25", "2026-12-19")];
			const jan1 = movedDate("2027-01-01", "2026-12-29");
			const task = repeating({ ...fridays.recurrence, reopened: [{ date: "2026-12-18", on: "2026-12-26" }] });
			expect(currentOf(task, left, at("2026-12-28", jan1))).toBe("2026-12-18");
			expect(currentOf(task, left, at("2026-12-29", jan1))).toBe("2027-01-01");
		});
	});

	describe("ends, completion and rule changes", () => {
		it("#13: the last date moved past the end date stays open until it is resolved", () => {
			const task = repeating(series("2026-12-04", rule({ freq: "weekly" }), { kind: "date", date: "2026-12-18" }));
			for (const today of ["2026-12-19", "2026-12-21", "2027-02-01"]) {
				expect(currentOf(task, settled, at(today, to21))).toBe("2026-12-18");
			}
			expect(currentOf(task, [...settled, done("2026-12-18", "2026-12-21")], at("2026-12-21", to21))).toBeNull();
		});

		// Dec 12 on daily; the last date, Friday Dec 18, shows on Monday Dec 14.
		const lastEarly = movedDate("2026-12-18", "2026-12-14");
		const toDaily = (end: RepeatEnd) => repeating(series("2026-12-04", [["2026-12-04", rule({ freq: "weekly" })], ["2026-12-12", rule()]], end));
		const untilThe17th = [...settled, ...dateRange("2026-12-12", "2026-12-17").map((d) => done(d))];
		it.each<[string, OldRepeating, OccurrenceRecord[], OccurrenceOverride, string]>([
			["moved earlier, before an end date", toDaily({ kind: "date", date: "2026-12-18" }), untilThe17th, lastEarly, "2026-12-18"],
			["moved earlier, the last of a count", toDaily({ kind: "count", count: 9 }), untilThe17th, lastEarly, "2026-12-18"],
			["not moved, with the one before it moved past it and done", toDaily({ kind: "date", date: "2026-12-18" }), [...untilThe17th.slice(0, -1), done("2026-12-17", "2026-12-21")], movedDate("2026-12-17", "2026-12-21"), "2026-12-18"],
		])("#13: the last date stays current until it is done or skipped: %s", (_name, task, records, move, last) => {
			for (const today of ["2026-12-21", "2027-02-01"]) {
				const ctx = at(today, move);
				expect(currentOf(task, records, ctx)).toBe(last);
				expect(isComing(task, records, last, ctx)).toBe(false);
				for (const record of [done(last, today), skipped(last)]) expect(currentOf(task, [...records, record], ctx)).toBeNull();
			}
		});

		it("#13: a missed date that is not the last keeps no series open, moved or not", () => {
			const task = toDaily({ kind: "date", date: "2026-12-18" });
			const all = [...untilThe17th, done("2026-12-18")];
			for (const date of ["2026-12-15", "2026-12-16"]) {
				expect(currentOf(task, all.filter((r) => r.occurrenceDate !== date), at("2026-12-19", movedDate("2026-12-16", "2026-12-14")))).toBeNull();
			}
			// Done past an end that was set later: nothing after the last record is left.
			const shortened = repeating(series("2026-12-04", rule({ freq: "weekly" }), { kind: "date", date: "2026-12-18" }));
			expect(currentOf(shortened, [...settled, done("2026-12-25")], at("2026-12-25", lastEarly))).toBeNull();
		});

		it("#13: a moved date uses one of the count's times", () => {
			const task = repeating(series("2026-12-04", rule({ freq: "weekly" }), { kind: "count", count: 4 }));
			expect(currentOf(task, [...settled, done("2026-12-18", "2026-12-21")], at("2026-12-21", to21))).toBe("2026-12-25");
			expect(currentOf(task, [...settled, done("2026-12-18", "2026-12-21"), done("2026-12-25")], at("2026-12-25", to21))).toBeNull();
		});

		it("#13: counting from completion, the next date counts from the day it was done, not from the move", () => {
			const task = repeating(series("2026-12-01", rule({ interval: 3, afterCompletion: true })));
			const first = [done("2026-12-01")];
			const move = movedDate("2026-12-04", "2026-12-06");
			expect(shownOf(task, first, at("2026-12-02", move))).toEqual({ kind: "date", date: "2026-12-06" });
			expect(currentOf(task, first, at("2026-12-09", move))).toBe("2026-12-04");
			expect(currentOf(task, [...first, done("2026-12-04", "2026-12-06")], at("2026-12-06", move))).toBe("2026-12-09");
			// The first one done again on another day: the next date is another one, and the move is ignored.
			expect(shownOf(task, [done("2026-12-01", "2026-12-02")], at("2026-12-02", move))).toEqual({ kind: "date", date: "2026-12-05" });
		});

		it("#13: changed to daily around a moved date, every day still arrives and the moved one waits for its day", () => {
			const daily = repeating(series("2026-12-04", [["2026-12-04", rule({ freq: "weekly" })], ["2026-12-18", rule()]]));
			const early = [...settled, done("2026-12-19")];
			expect(currentOf(daily, settled, at("2026-12-19", to21))).toBe("2026-12-19");
			expect(isComing(daily, settled, "2026-12-18", at("2026-12-19", to21))).toBe(true);
			expect(currentOf(daily, early, at("2026-12-19", to21))).toBe("2026-12-20");
			expect(currentOf(daily, early, at("2026-12-21", to21))).toBe("2026-12-21");
			expect(isComing(daily, early, "2026-12-18", at("2026-12-21", to21))).toBe(false);
		});

		it("#13: a date moved far ahead of its day and done does not hold back the days a changed rule gives before it", () => {
			const daily = repeating(series("2026-10-28", [["2026-10-28", rule({ freq: "monthly" })], ["2026-12-05", rule()]]));
			const records = [done("2026-10-28"), done("2026-11-28"), done("2026-12-28", "2026-12-03")];
			expect(currentOf(daily, records, at("2026-12-05", dec3))).toBe("2026-12-05");
			expect(currentOf(daily, [...records, done("2026-12-05")], at("2026-12-05", dec3))).toBe("2026-12-06");
			expect(currentOf(daily, [...records, done("2026-12-27")], at("2026-12-27", dec3))).toBe("2026-12-29");
		});

		it("#13: a move of a date the rule no longer gives does not change the current date", () => {
			const tuesdays = repeating(series("2026-12-04", [["2026-12-04", rule({ freq: "weekly" })], ["2026-12-15", rule({ freq: "weekly", weekdays: ["TU"] })]]));
			expect(currentOf(tuesdays, settled, at("2026-12-16", to21))).toBe("2026-12-15");
		});
	});

	describe("readers", () => {
		it("#13: a day is asked for by the date it was moved from, and a move alone is no note", () => {
			const ctx = at("2026-12-19", to21);
			expect(isComing(fridays, settled, "2026-12-18", ctx)).toBe(false);
			expect(isComing(fridays, settled, "2026-12-21", ctx)).toBe(false);
			const other = movedDate("2026-12-16", "2026-12-17");
			expect(isComing(fridays, settled, "2026-12-16", at("2026-12-19", other))).toBe(false);
			expect(noteDayIn(fridays, settled, ctx)).toBe("2026-12-18");
		});

		it("#13: a date timed in another zone is moved by the day it shows", () => {
			// 20:00 in Los Angeles is 05:00 the next day in Berlin.
			const task = repeating(series("2026-12-04", rule({ freq: "weekly", time: "20:00", tz: "America/Los_Angeles" })));
			const move = movedDate("2026-12-18", { kind: "datetime", local: "2026-12-20T20:00", tz: "America/Los_Angeles" });
			expect(currentOf(task, settled, at("2026-12-18", move))).toBe("2026-12-18");
			expect(currentOf(task, settled, at("2026-12-25", move))).toBe("2026-12-18");
			expect(currentOf(task, settled, at("2026-12-26", move))).toBe("2026-12-25");
			// Moved earlier, it arrives on the Berlin day of the new time.
			const early = movedDate("2026-12-18", { kind: "datetime", local: "2026-12-15T20:00", tz: "America/Los_Angeles" });
			expect(currentOf(task, [done("2026-12-04")], at("2026-12-15", early))).toBe("2026-12-11");
			expect(currentOf(task, [done("2026-12-04")], at("2026-12-16", early))).toBe("2026-12-18");
		});

		it("#13: the day the current date took over is the day it arrived", () => {
			expect(tookOverOn(fridays, [done("2026-12-04")], at("2026-12-20", to21))).toBe("2026-12-18");
			expect(tookOverOn(fridays, settled, at("2026-12-23", to22))).toBe("2026-12-22");
			expect(tookOverOn(fridays, settled, at("2026-12-20", to21))).toBeNull();
		});

	});
});

describe("daysByTask", () => {
	it("groups the days by task, sorted by date", () => {
		const records = [done("2026-10-03"), done("2026-10-01"), done("2026-10-02", "2026-10-02", "t2")];
		const days = daysByTask({ occurrenceRecords: new Map(records.map((r) => [occurrenceRecordId(r.taskId, r.occurrenceDate), r])), occurrenceOverrides: new Map([["t1:2026-10-02", noted("2026-10-02")]]) });
		expect(days.get("t1")?.records.map((r) => r.occurrenceDate)).toEqual(["2026-10-01", "2026-10-03"]);
		expect(days.get("t1")?.overrides).toHaveLength(1);
		expect(days.get("t2")).toEqual({ records: [records[2]], overrides: [] });
	});
});
