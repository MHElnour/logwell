import { describe, expect, it } from "vitest";
import { describeEnd, describeRule, EVERY_WEEKDAY, explicitRule, firstDate, movedRule, nextFromCompletion, normalizeRepeatRule, nthOfMonth, occurrencesBetween, ordinal, ownDayShownFrom, repeatEndProblem, repeatRuleProblem, seriesAnchor, weekdayOf } from "../../src/domain/recurrence";
import { type MonthlyOn, REPEAT_FREQS, type RepeatRule, type Weekday, type WeekStart } from "../../src/domain/types";
import { dateSpecDate } from "../../src/domain/time";
import { rule, series } from "./recurrence-fixtures";

describe("occurrencesBetween", () => {
	it("daily: every day from the anchor, never before it", () => {
		expect(occurrencesBetween(series("2026-10-01", rule()), "2026-09-28", "2026-10-04")).toEqual([
			"2026-10-01",
			"2026-10-02",
			"2026-10-03",
			"2026-10-04",
		]);
	});

	it("every 3 days counts from the anchor, whatever the window", () => {
		const rec = series("2026-10-01", rule({ interval: 3 }));
		expect(occurrencesBetween(rec, "2026-10-01", "2026-10-10")).toEqual(["2026-10-01", "2026-10-04", "2026-10-07", "2026-10-10"]);
		expect(occurrencesBetween(rec, "2026-10-02", "2026-10-09")).toEqual(["2026-10-04", "2026-10-07"]);
	});

	it("weekly without weekdays repeats on the anchor's weekday", () => {
		expect(occurrencesBetween(series("2026-10-09", rule({ freq: "weekly" })), "2026-10-01", "2026-10-31")).toEqual([
			"2026-10-09",
			"2026-10-16",
			"2026-10-23",
			"2026-10-30",
		]);
	});

	it("selected weekdays", () => {
		const rec = series("2026-10-05", rule({ freq: "weekly", weekdays: ["FR", "MO", "WE"] }));
		expect(occurrencesBetween(rec, "2026-10-05", "2026-10-12")).toEqual(["2026-10-05", "2026-10-07", "2026-10-09", "2026-10-12"]);
	});

	it("an anchor that is not a selected weekday starts at the next selected one", () => {
		const rec = series("2026-10-07", rule({ freq: "weekly", weekdays: ["MO"] }));
		expect(occurrencesBetween(rec, "2026-10-01", "2026-10-20")).toEqual(["2026-10-12", "2026-10-19"]);
	});

	it("every 2 weeks counts weeks from the anchor's week", () => {
		const rec = series("2026-10-07", rule({ freq: "weekly", interval: 2, weekdays: ["MO", "FR"] }));
		expect(occurrencesBetween(rec, "2026-10-01", "2026-11-08")).toEqual(["2026-10-09", "2026-10-19", "2026-10-23", "2026-11-02", "2026-11-06"]);
	});

	it("the week start of the rule decides which weeks count for an interval, Monday without one", () => {
		const from = (weekStart?: WeekStart) => series("2026-10-04", rule({ freq: "weekly", interval: 2, weekdays: ["SA"], ...(weekStart === undefined ? {} : { weekStart }) }));
		// Sunday Oct 4 opens a week that starts on Sunday, but closes a week that starts on Monday.
		expect(occurrencesBetween(from("SU"), "2026-10-01", "2026-10-31")).toEqual(["2026-10-10", "2026-10-24"]);
		for (const monday of [from("MO"), from()]) expect(occurrencesBetween(monday, "2026-10-01", "2026-10-31")).toEqual(["2026-10-17", "2026-10-31"]);
	});

	it("monthly on day 31 falls on the last day of shorter months and keeps the anchor day", () => {
		const rec = series("2026-01-31", rule({ freq: "monthly", monthly: { kind: "day", day: 31 } }));
		expect(occurrencesBetween(rec, "2026-01-01", "2026-06-30")).toEqual([
			"2026-01-31",
			"2026-02-28",
			"2026-03-31",
			"2026-04-30",
			"2026-05-31",
			"2026-06-30",
		]);
		expect(occurrencesBetween(rec, "2028-02-01", "2028-03-31")).toEqual(["2028-02-29", "2028-03-31"]);
	});

	it("monthly without a form uses the anchor's day of month", () => {
		const rec = series("2026-01-30", rule({ freq: "monthly" }));
		expect(occurrencesBetween(rec, "2026-01-01", "2026-03-31")).toEqual(["2026-01-30", "2026-02-28", "2026-03-30"]);
	});

	it("the Nth weekday and the last weekday of the month", () => {
		const first = series("2026-10-01", rule({ freq: "monthly", monthly: { kind: "nth", n: 1, weekday: "MO" } }));
		expect(occurrencesBetween(first, "2026-10-01", "2026-12-31")).toEqual(["2026-10-05", "2026-11-02", "2026-12-07"]);
		const last = series("2026-10-01", rule({ freq: "monthly", monthly: { kind: "nth", n: -1, weekday: "FR" } }));
		expect(occurrencesBetween(last, "2026-10-01", "2026-12-31")).toEqual(["2026-10-30", "2026-11-27", "2026-12-25"]);
		const second = series("2026-10-01", rule({ freq: "monthly", monthly: { kind: "nth", n: 2, weekday: "TU" } }));
		expect(occurrencesBetween(second, "2026-10-01", "2026-10-31")).toEqual(["2026-10-13"]);
	});

	it("the last day of the month", () => {
		const rec = series("2026-01-10", rule({ freq: "monthly", monthly: { kind: "lastDay" } }));
		expect(occurrencesBetween(rec, "2026-01-01", "2026-03-31")).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
	});

	it("an end date caps generation", () => {
		const rec = series("2026-10-01", rule(), { kind: "date", date: "2026-10-03" });
		expect(occurrencesBetween(rec, "2026-10-01", "2026-10-10")).toEqual(["2026-10-01", "2026-10-02", "2026-10-03"]);
	});

	it("an empty window gives nothing", () => {
		expect(occurrencesBetween(series("2026-10-01", rule()), "2026-10-05", "2026-10-04")).toEqual([]);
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

	it("describeEnd", () => {
		expect(describeEnd(series("2026-10-01", rule()))).toBeNull();
		expect(describeEnd(series("2026-10-01", rule(), { kind: "date", date: "2026-12-31" }), "2026-10-05")).toBe("ends Dec 31");
		expect(describeEnd(series("2026-10-01", rule(), { kind: "date", date: "2027-01-15" }), "2026-10-05")).toBe("ends Jan 15, 2027");
		expect(describeEnd(series("2026-10-01", rule(), { kind: "count", count: 10 }))).toBe("ends after 10 times");
		expect(describeEnd(series("2026-10-01", rule(), { kind: "count", count: 1 }))).toBe("ends after 1 time");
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

describe("the first date of a new repeat", () => {
	// A weekly repeat with picked weekdays starts on its first such weekday on or after its start date, so `every 2 weeks
	// on Monday` started on a Wednesday first falls on the coming Monday.
	const weekly = (interval: number, weekdays: RepeatRule["weekdays"]): RepeatRule => rule({ freq: "weekly", interval, weekdays });

	it("#12: the anchor of a new series is the first picked weekday on or after the start for a weekly rule with weekdays, else the start", () => {
		expect(seriesAnchor("2026-10-07", weekly(2, ["MO"]))).toBe("2026-10-12");
		expect(seriesAnchor("2026-10-07", weekly(1, ["WE"]))).toBe("2026-10-07");
		expect(seriesAnchor("2026-10-07", weekly(2, ["TU", "TH"]))).toBe("2026-10-08");
		expect(seriesAnchor("2026-10-07", weekly(2, null))).toBe("2026-10-07");
		expect(seriesAnchor("2026-10-07", rule())).toBe("2026-10-07");
		expect(seriesAnchor("2026-10-07", rule({ freq: "monthly", monthly: { kind: "day", day: 5 } }))).toBe("2026-10-07");
	});
});

describe("the limits and forms of a rule", () => {
	it("an interval above 999 is refused, and a huge stored one never hangs", () => {
		expect(repeatRuleProblem(rule({ interval: 999 }))).toBeNull();
		expect(repeatRuleProblem(rule({ interval: 1000 }))).toBe("Repeat every 1 to 999.");
		// A huge interval works as 999.
		const daily = series("2026-10-01", rule({ interval: 1e15 }));
		expect(occurrencesBetween(daily, "2026-10-01", "2031-10-01")).toEqual(["2026-10-01", "2029-06-26"]);
		for (const freq of ["weekly", "monthly"] as const) {
			const rec = series("2026-10-01", rule({ freq, interval: 1e15 }));
			expect(occurrencesBetween(rec, "2026-10-01", "2036-10-01")).toEqual(["2026-10-01"]);
			expect(firstDate(rec, "2026-10-02")! > "2036-10-01").toBe(true);
			expect(nextFromCompletion(rec.rule, "2026-10-01", "2026-10-01") > "2036-10-01").toBe(true);
		}
		const monthly = series("2026-10-31", rule({ freq: "monthly", interval: Number.MAX_SAFE_INTEGER }));
		expect(occurrencesBetween(monthly, "2026-11-01", "2030-01-01")).toEqual([]);
	});

	it("normalizeRepeatRule stamps the week start on weekly rules only, keeping one already set", () => {
		expect(normalizeRepeatRule(rule({ freq: "weekly" }), "SU").weekStart).toBe("SU");
		expect(normalizeRepeatRule(rule({ freq: "weekly", weekStart: "SA" }), "SU").weekStart).toBe("SA");
		expect(normalizeRepeatRule(rule({ freq: "weekly" }))).not.toHaveProperty("weekStart");
		expect(normalizeRepeatRule(rule({ freq: "daily", weekStart: "SU" }), "SU")).not.toHaveProperty("weekStart");
		expect(repeatRuleProblem(rule({ freq: "weekly", weekStart: "TU" as never }))).toEqual(expect.any(String));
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

describe("yearly repeats", () => {
	// A yearly repeat (#12): every N years on the anchor's month and day.

	const yearly = (patch: Parameters<typeof rule>[0] = {}) => rule({ freq: "yearly", ...patch });

	describe("yearly occurrences (#12)", () => {
		it("#12: is a stored frequency", () => {
			expect(REPEAT_FREQS).toContain("yearly");
			expect(repeatRuleProblem(yearly())).toBeNull();
			expect(repeatRuleProblem(yearly({ interval: 999 }))).toBeNull();
			expect(repeatRuleProblem(yearly({ interval: 1000 }))).not.toBeNull();
		});

		it("#12: repeats on the anchor's month and day", () => {
			expect(occurrencesBetween(series("2026-10-09", yearly()), "2026-01-01", "2029-12-31")).toEqual([
				"2026-10-09",
				"2027-10-09",
				"2028-10-09",
				"2029-10-09",
			]);
		});

		it("#12: a Feb 29 anchor falls on Feb 28 in other years and comes back on Feb 29", () => {
			expect(occurrencesBetween(series("2028-02-29", yearly()), "2028-01-01", "2032-12-31")).toEqual([
				"2028-02-29",
				"2029-02-28",
				"2030-02-28",
				"2031-02-28",
				"2032-02-29",
			]);
		});

		it("#12: every 2 years counts from the anchor's year, whatever the window", () => {
			const rec = series("2026-10-09", yearly({ interval: 2 }));
			expect(occurrencesBetween(rec, "2026-01-01", "2031-12-31")).toEqual(["2026-10-09", "2028-10-09", "2030-10-09"]);
			expect(occurrencesBetween(rec, "2027-01-01", "2029-01-01")).toEqual(["2028-10-09"]);
		});

		it("#12: an end date caps the series", () => {
			const rec = series("2026-03-14", yearly(), { kind: "date", date: "2028-03-13" });
			expect(occurrencesBetween(rec, "2026-01-01", "2035-12-31")).toEqual(["2026-03-14", "2027-03-14"]);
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
		if (!r.afterCompletion) expect(occurrencesBetween(series(to, moved), to, to)).toEqual([to]);
	});

	it.each([
		["2026-10-01", 1],
		["2026-10-08", 2],
		["2026-10-28", 4],
		["2026-10-29", -1],
	])("#13: which one of its weekday %s is: %s, the 5th being the last", (date, n) => {
		expect(nthOfMonth(date)).toBe(n);
	});
});
