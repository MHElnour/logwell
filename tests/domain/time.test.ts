import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDays, dateOf, dateSpecDate, dateSpecDisplayLocal, dateSpecSortValue, clockTimeOf, dayNum, fmtMin, latinDigits, instantDay, instantFromNow, isoWeekdayOf, isoWeekdayOfDay, isValidDateSpec, isValidLocalDate, isValidZone, minuteInstant, instantInZone, DAY_MIN, wallClockOf, wallDateOf, wallMinutesOf, monthLength, resetTimeCaches, resolveWallTime, timeCacheSizes, todayIn, wallTimeToDateTime, zoneName, utcDateOf, zoneTransitions, weekStartOf } from "../../src/domain/time";
import { FakeClock } from "../helpers";
import * as fc from "fast-check";
import { monthStats } from "../../src/domain/habits";
import { occurrencesBetween } from "../../src/domain/recurrence";
import { dayLabel, monthGrid, shiftDateByMonths } from "../../src/ui/monthDays";
import { ci, habit, idx, ver } from "./habit-fixtures";
import { rule, series } from "./recurrence-fixtures";
import { DateTime, IANAZone, Settings } from "luxon";
import type { DateSpec } from "../../src/domain/types";

describe("time", () => {
	it("validates date-only and timed specs", () => {
		expect(isValidLocalDate("2026-10-02")).toBe(true);
		expect(isValidLocalDate("2026-02-30")).toBe(false);
		expect(isValidDateSpec({ kind: "date", date: "2026-10-02" })).toBe(true);
		expect(isValidDateSpec({ kind: "datetime", local: "2026-10-02T19:00", tz: "Europe/Berlin" })).toBe(true);
		expect(isValidDateSpec({ kind: "datetime", local: "2026-10-02T19:00", tz: "Mars/Base" })).toBe(false);
		expect(isValidDateSpec({ kind: "date", date: "2026-10-02T10:00" })).toBe(false);
	});

	it("reads the date, the clock time and the minutes of a stored wall time", () => {
		expect(wallDateOf("2026-10-12T09:05")).toBe("2026-10-12");
		expect(wallClockOf("2026-10-12T09:05")).toBe("09:05");
		expect(wallMinutesOf("2026-10-12T09:05")).toBe(545);
		expect(wallMinutesOf("2026-10-12T00:00")).toBe(0);
		expect(wallMinutesOf("2026-10-12T23:59")).toBe(DAY_MIN - 1);
	});

	it("floors the clock to the minute, and reads an instant in a zone", () => {
		expect(minuteInstant(new FakeClock("2026-10-01T23:30:42.517Z"))).toBe("2026-10-01T23:30:00.000Z");
		const inBerlin = instantInZone("2026-10-01T23:30:00.000Z", "Europe/Berlin");
		expect([inBerlin.toISODate(), inBerlin.hour, inBerlin.minute]).toEqual(["2026-10-02", 1, 30]);
		const offset = instantInZone("2026-10-22T04:15:00.000+0000", "Europe/Moscow");
		expect([offset.hour, offset.minute]).toEqual([7, 15]);
		expect(instantInZone("not a time", "UTC").isValid).toBe(false);
		expect(instantInZone("2026-10-01T23:30:00.000Z", "Mars/Base").isValid).toBe(false);
	});

	it("computes today in the display zone", () => {
		const clock = new FakeClock("2026-10-01T23:30:00.000Z");
		expect(todayIn("UTC", clock)).toBe("2026-10-01");
		expect(todayIn("Europe/Berlin", clock)).toBe("2026-10-02");
		expect(todayIn("America/New_York", clock)).toBe("2026-10-01");
	});

	it("gives the instant some time from now, before or after", () => {
		const clock = new FakeClock("2026-10-01T23:30:00.000Z");
		expect(instantFromNow(clock, 10 * 60_000)).toBe("2026-10-01T23:40:00.000Z");
		expect(instantFromNow(clock, -30 * 24 * 3600 * 1000)).toBe("2026-09-01T23:30:00.000Z");
		expect(instantFromNow(clock, 0)).toBe("2026-10-01T23:30:00.000Z");
	});

	it("fmtMin writes minutes from midnight as HH:mm and wraps past a day", () => {
		expect(fmtMin(0)).toBe("00:00");
		expect(fmtMin(59)).toBe("00:59");
		expect(fmtMin(600)).toBe("10:00");
		expect(fmtMin(1439)).toBe("23:59");
		expect(fmtMin(1440)).toBe("00:00");
		expect(fmtMin(-1)).toBe("23:59");
	});

	it("a spring-forward gap time moves to the first valid time with a warning", () => {
		expect(resolveWallTime("2026-03-08T02:30", "America/New_York")).toEqual({
			local: "2026-03-08T03:30",
			warning: "dst-gap",
		});
		expect(resolveWallTime("2026-03-29T02:30", "Europe/Berlin")).toEqual({
			local: "2026-03-29T03:30",
			warning: "dst-gap",
		});
	});

	it("a repeated fall-back time keeps the earlier offset with a warning", () => {
		const r = resolveWallTime("2026-11-01T01:30", "America/New_York");
		expect(r).toEqual({ local: "2026-11-01T01:30", warning: "dst-ambiguous" });
		expect(resolveWallTime("2026-10-25T02:30", "Europe/Berlin").warning).toBe("dst-ambiguous");
	});

	it.each(["2026-07-01", "2026-12-27"])("#37: a repeated fall-back time is the first of the two, also when today is %s", (today) => {
		const realNow = Settings.now;
		Settings.now = () => Date.parse(`${today}T12:00:00Z`);
		Settings.resetCaches();
		try {
			expect(wallTimeToDateTime("2027-10-31T02:30", "Europe/Berlin").toUTC().toISO()).toBe("2027-10-31T00:30:00.000Z");
			expect(wallTimeToDateTime("2027-11-07T01:30", "America/New_York").toUTC().toISO()).toBe("2027-11-07T05:30:00.000Z");
			// The minute before and the hour after happen once.
			expect(wallTimeToDateTime("2027-10-31T01:59", "Europe/Berlin").toUTC().toISO()).toBe("2027-10-30T23:59:00.000Z");
			expect(wallTimeToDateTime("2027-10-31T03:00", "Europe/Berlin").toUTC().toISO()).toBe("2027-10-31T02:00:00.000Z");
		} finally {
			Settings.now = realNow;
			Settings.resetCaches();
		}
	});

	it("leaves ordinary times alone", () => {
		expect(resolveWallTime("2026-10-02T19:00", "Europe/Berlin")).toEqual({ local: "2026-10-02T19:00", warning: null });
	});

	it("date-only values never move; timed values convert to the display zone", () => {
		const dateOnly = { kind: "date" as const, date: "2026-10-02" };
		expect(dateSpecDate(dateOnly, "Pacific/Auckland")).toBe("2026-10-02");
		expect(dateSpecDate(dateOnly, "America/Los_Angeles")).toBe("2026-10-02");
		const timed = { kind: "datetime" as const, local: "2026-10-02T19:00", tz: "Europe/Berlin" };
		expect(dateSpecDisplayLocal(timed, "Europe/Berlin")).toBe("2026-10-02T19:00");
		expect(dateSpecDisplayLocal(timed, "America/New_York")).toBe("2026-10-02T13:00");
		expect(dateSpecDate(timed, "Pacific/Auckland")).toBe("2026-10-03");
	});

	it("adds days across month ends", () => {
		expect(addDays("2026-10-31", 1)).toBe("2026-11-01");
		expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
	});
});

describe("a device whose language writes other digits", () => {
	// Arabic (Egypt), Persian and Bengali write numbers with their own digits by default. A stored or
	// compared date always uses 0 to 9, whatever the device language.

	const original = Settings.defaultLocale;
	afterEach(() => {
		Settings.defaultLocale = original;
		resetTimeCaches();
	});
	const on = (locale: string): void => {
		Settings.defaultLocale = locale;
		resetTimeCaches();
	};

	it.each(["ar-EG", "fa-IR", "bn-BD"])("#100: a wall time keeps the digits 0 to 9 and reports no daylight saving change (%s)", (locale) => {
		on(locale);
		expect(resolveWallTime("2026-10-12T10:00", "Europe/Berlin")).toEqual({ local: "2026-10-12T10:00", warning: null });
		expect(resolveWallTime("2026-03-29T02:30", "Europe/Berlin")).toEqual({ local: "2026-03-29T03:30", warning: "dst-gap" });
	});

	it.each(["ar-EG", "fa-IR", "bn-BD"])("#100: a timed date shown in another zone keeps the digits 0 to 9 (%s)", (locale) => {
		on(locale);
		const timed: DateSpec = { kind: "datetime", local: "2026-10-12T10:00", tz: "Europe/Berlin" };
		expect(dateSpecDisplayLocal(timed, "America/New_York")).toBe("2026-10-12T04:00");
		expect(dateSpecSortValue(timed, "America/New_York")).toBe("2026-10-12T04:00");
		expect(dateSpecDate(timed, "Pacific/Auckland")).toBe("2026-10-12");
		const gap: DateSpec = { kind: "datetime", local: "2026-03-29T02:30", tz: "Europe/Berlin" };
		expect(dateSpecDisplayLocal(gap, "Europe/Berlin")).toBe("2026-03-29T03:30");
	});

	it("clockTimeOf: the clock time in the zone of the DateTime, two digits each", () => {
		expect(clockTimeOf(DateTime.fromISO("2026-10-12T07:05:00Z", { zone: "Europe/Berlin" }))).toBe("09:05");
		expect(clockTimeOf(DateTime.fromISO("2026-10-12T00:00:00Z", { zone: "UTC" }))).toBe("00:00");
	});

	it("#100: another script's digits read as 0 to 9, and other text is kept", () => {
		expect(latinDigits("٢٠٢٦-١٠-١٢T١٠:٠٠")).toBe("2026-10-12T10:00");
		expect(latinDigits("۲۰۲۶-۱۰-۱۲T۱۷:۳۹")).toBe("2026-10-12T17:39");
		expect(latinDigits("২০২৬-১০-১২T০৮:৫৯")).toBe("2026-10-12T08:59");
		expect(latinDigits("𝟐𝟎𝟐𝟔")).toBe("2026");
		expect(latinDigits("2026-10-12T10:00")).toBe("2026-10-12T10:00");
		expect(latinDigits("Call ٥ x½")).toBe("Call 5 x½");
	});
});

describe("years 0000 to 9999", () => {
	// A date-only value is a real day in years 0000 to 9999, and day
	// numbers are exact over that range (years 0000 to 0099 are not read as 1900 to 1999).

	const FIRST = -719_528; // 0000-01-01
	const LAST = 2_932_896; // 9999-12-31

	describe("monthLength", () => {
		it.each([
			["a 31-day month", 2026, 10, 31],
			["a 30-day month", 2026, 9, 30],
			["February in a common year", 2026, 2, 28],
			["February in a leap year", 2024, 2, 29],
			["February of a century that is not a leap year", 1900, 2, 28],
			["February of year 0000, a leap year", 0, 2, 29],
			["a month past December rolls into the next year", 2026, 14, 28],
			["month 0 is the December before", 2026, 0, 31],
		])("%s", (_name, y, m, days) => {
			expect(monthLength(y, m)).toBe(days);
		});
	});

	describe("day numbers over years 0000 to 9999 (#15)", () => {
		it("0050-01-01 is its own day, not 1950-01-01", () => {
			expect(dayNum("0050-01-01")).toBe(-701_265);
			expect(dateOf(-701_265)).toBe("0050-01-01");
		});

		it("keeps today's numbers for normal years and the range ends", () => {
			expect(dayNum("1970-01-01")).toBe(0);
			expect(dayNum("2026-10-10")).toBe(20_736);
			expect(dateOf(20_736)).toBe("2026-10-10");
			expect(dayNum("0000-01-01")).toBe(FIRST);
			expect(dayNum("9999-12-31")).toBe(LAST);
			expect(dateOf(FIRST)).toBe("0000-01-01");
			expect(dateOf(LAST)).toBe("9999-12-31");
		});

		// Boundary days checked on every run, beside the random ones: the range ends, leap days of years
		// 0, 4, 100 and 400, the 0099/0100 turn and the epoch.
		const BOUNDARY_DAYS = [FIRST, FIRST + 58, FIRST + 59, FIRST + 60, dayNum("0004-02-29"), dayNum("0099-12-31"), dayNum("0100-03-01"), dayNum("0400-02-29"), -1, 0, LAST];

		it("round-trips every day and agrees with the JavaScript calendar on the weekday", async () => {
			const check = (n: number): void => {
				const date = dateOf(n);
				expect(dayNum(date)).toBe(n);
				const y = Number(date.slice(0, 4));
				const m = Number(date.slice(5, 7));
				const d = Number(date.slice(8, 10));
				const ref = new Date(0);
				ref.setUTCFullYear(y, m - 1, d);
				expect([ref.getUTCFullYear(), ref.getUTCMonth() + 1, ref.getUTCDate()]).toEqual([y, m, d]);
				expect(isoWeekdayOfDay(n)).toBe(ref.getUTCDay() === 0 ? 7 : ref.getUTCDay());
				expect(isoWeekdayOf(date)).toBe(isoWeekdayOfDay(n));
			};
			for (const n of BOUNDARY_DAYS) check(n);
			await fc.assert(
				fc.property(fc.integer({ min: FIRST, max: LAST }), (n) => check(n)),
				{ numRuns: 5000, examples: BOUNDARY_DAYS.map((n) => [n]) },
			);
		});

		it("0000-02-29 is a Tuesday, and its week starts on the Monday before", () => {
			expect(dateOf(FIRST + 59)).toBe("0000-02-29");
			expect(isoWeekdayOfDay(dayNum("0000-02-29"))).toBe(2);
			expect(isoWeekdayOf("0000-02-29")).toBe(2);
			expect(weekStartOf("0000-02-29", "MO")).toBe("0000-02-28");
			expect(weekStartOf("0000-02-29", "SU")).toBe("0000-02-27");
			expect(dayLabel("0000-02-29")).toBe("Tuesday, February 29");
		});

		it("keeps the weekday of normal dates", () => {
			expect(isoWeekdayOf("2026-10-10")).toBe(6);
			expect(isoWeekdayOf("2026-10-11")).toBe(7);
			expect(isoWeekdayOf("1970-01-01")).toBe(4);
			expect(weekStartOf("2026-10-10", "MO")).toBe("2026-10-05");
			expect(weekStartOf("2026-10-10", "SU")).toBe("2026-10-04");
			expect(weekStartOf("2026-10-10", "SA")).toBe("2026-10-10");
			expect(dayLabel("2026-10-01")).toBe("Thursday, October 1");
		});
	});

	describe("isValidLocalDate is the one validator (#15)", () => {
		it.each([
			["0000-01-01", true],
			["0050-01-01", true],
			["0050-02-29", false],
			["0048-02-29", true],
			["0100-02-29", false],
			["1600-02-29", true],
			["1900-02-29", false],
			["2024-02-29", true],
			["2026-02-29", false],
			["2026-13-01", false],
			["2026-00-10", false],
			["2026-04-31", false],
			["2026-04-00", false],
			["9999-12-31", true],
			["10000-01-01", false],
			["2026-1-01", false],
			["", false],
		])("%s → %s", (value, ok) => {
			expect(isValidLocalDate(value)).toBe(ok);
			expect(isValidDateSpec({ kind: "date", date: value })).toBe(ok);
		});

		it("is false for a value that is not a string", () => {
			for (const v of [null, undefined, 20_260_101, {}, ["2026-01-01"]]) expect(isValidLocalDate(v)).toBe(false);
		});
	});

	describe("engines in years 0000 to 0099 (#15)", () => {
		it("a daily series anchored on 0050-01-01 falls on its own days", () => {
			const rec = series("0050-01-01", rule());
			expect(occurrencesBetween(rec, "0050-01-01", "0050-01-03", "MO")).toEqual(["0050-01-01", "0050-01-02", "0050-01-03"]);
		});

		it("a monthly series in year 0050 falls back to each month's last day", () => {
			const rec = series("0050-01-31", rule({ freq: "monthly" }));
			expect(occurrencesBetween(rec, "0050-01-01", "0050-04-30", "MO")).toEqual(["0050-01-31", "0050-02-28", "0050-03-31", "0050-04-30"]);
			const leap = series("0048-01-31", rule({ freq: "monthly", monthly: { kind: "lastDay" } }));
			expect(occurrencesBetween(leap, "0048-02-01", "0048-02-29", "MO")).toEqual(["0048-02-29"]);
		});

		it("habit month stats count the days of a month in year 0050", () => {
			const h = habit("h", [ver("0050-02-01")]);
			const index = idx(ci("h", "0050-02-01"), ci("h", "0050-02-28"));
			expect(monthStats(h, index, "0050-02", "0050-03-15")).toEqual({ met: 2, of: 28, unit: "days" });
		});

		it("the date popover grid and month shift work in year 0050", () => {
			const days = monthGrid({ year: 50, month: 2 }, "MO").filter((d) => d.inMonth).map((d) => d.date);
			expect(days).toHaveLength(28);
			expect(days[0]).toBe("0050-02-01");
			expect(days[27]).toBe("0050-02-28");
			expect(shiftDateByMonths("0050-01-31", 1)).toBe("0050-02-28");
			expect(shiftDateByMonths("0048-01-31", 1)).toBe("0048-02-29");
		});
	});
});

describe("fast paths and caches", () => {
	// dateSpecDate / dateSpecDisplayLocal skip Luxon when the stored zone is the display
	// zone and the wall time is not near an offset change, and memoize the other conversions. The reference here is
	// the previous implementation, kept verbatim: every answer of the fast path and of the caches must equal it.

	type Timed = Extract<DateSpec, { kind: "datetime" }>;

	const FORMAT = "yyyy-MM-dd'T'HH:mm";
	const referenceDate = (spec: Timed, display: string): string =>
		wallTimeToDateTime(spec.local, spec.tz).setZone(display).toISODate() ?? spec.local.slice(0, 10);
	const referenceLocal = (spec: Timed, display: string): string => wallTimeToDateTime(spec.local, spec.tz).setZone(display).toFormat(FORMAT);

	const ZONES = ["Europe/Berlin", "America/New_York", "America/Santiago", "Australia/Lord_Howe", "Asia/Kolkata", "Pacific/Chatham", "UTC"];

	const pad = (n: number): string => String(n).padStart(2, "0");
	const timed = (date: string, minutes: number, tz: string): Timed => ({
		kind: "datetime",
		local: `${date}T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`,
		tz,
	});
	const DAY = 86_400_000;
	const dateOfDay = (n: number): string => new Date(n * DAY).toISOString().slice(0, 10);

	/** Every day from 2018 to 2032 on which the zone's offset changes (and the day after), found from the offsets Luxon reports. */
	function transitionDays(zone: string): string[] {
		const z = IANAZone.create(zone);
		const days: string[] = [];
		const start = Date.UTC(2018, 0, 1) / DAY;
		const end = Date.UTC(2032, 11, 31) / DAY;
		for (let n = start; n < end; n++) {
			if (z.offset(n * DAY) !== z.offset((n + 1) * DAY)) days.push(dateOfDay(n), dateOfDay(n + 1));
		}
		return [...new Set(days)];
	}

	beforeEach(() => resetTimeCaches());

	describe("same-zone fast path equals the Luxon path", () => {
		it.each(ZONES)("%s: every quarter hour of every offset-change day and its neighbours, gap and fold included", (zone) => {
			const transitions = transitionDays(zone);
			const noDst = zone === "UTC" || zone === "Asia/Kolkata";
			if (!noDst) expect(transitions.length).toBeGreaterThan(0);
			// A zone without offset changes still gets a few ordinary days.
			const days = noDst ? ["2020-01-01", "2026-06-15", "2026-12-31"] : transitions;
			let gaps = 0;
			for (const day of days) {
				const n = Date.parse(`${day}T00:00:00Z`) / DAY;
				for (const date of [dateOfDay(n - 1), day, dateOfDay(n + 1)]) {
					for (let minutes = 0; minutes < 24 * 60; minutes += 15) {
						const spec = timed(date, minutes, zone);
						const local = referenceLocal(spec, zone);
						if (local !== spec.local) gaps++;
						expect(dateSpecDate(spec, zone), `${spec.local} ${zone}`).toBe(referenceDate(spec, zone));
						expect(dateSpecDisplayLocal(spec, zone), `${spec.local} ${zone}`).toBe(local);
					}
				}
			}
			// The sweep really contains spring-forward gaps, whose local time Luxon moves; the fast path must not echo them.
			if (!noDst) expect(gaps).toBeGreaterThan(0);
		});

		it("a spring-forward gap time shows the moved time, not the stored one", () => {
			const spec: DateSpec = { kind: "datetime", local: "2026-03-08T02:30", tz: "America/New_York" };
			expect(dateSpecDisplayLocal(spec, "America/New_York")).toBe("2026-03-08T03:30");
			const lordHowe: DateSpec = { kind: "datetime", local: "2026-10-04T02:15", tz: "Australia/Lord_Howe" };
			expect(dateSpecDisplayLocal(lordHowe, "Australia/Lord_Howe")).toBe("2026-10-04T02:45");
		});

		it("random wall times in random zones, across 1990-2060", async () => {
			const day = fc.integer({ min: Date.UTC(1990, 0, 1) / DAY, max: Date.UTC(2060, 11, 31) / DAY }).map(dateOfDay);
			await fc.assert(
				fc.property(day, fc.integer({ min: 0, max: 1439 }), fc.constantFrom(...ZONES), (date, minutes, zone) => {
					const spec = timed(date, minutes, zone);
					expect(dateSpecDate(spec, zone)).toBe(referenceDate(spec, zone));
					expect(dateSpecDisplayLocal(spec, zone)).toBe(referenceLocal(spec, zone));
					expect(dateSpecSortValue(spec, zone)).toBe(referenceLocal(spec, zone));
				}),
				{ numRuns: 3000 },
			);
		});

		it("random wall times between two different zones (memoized path), asked twice", async () => {
			const day = fc.integer({ min: Date.UTC(2000, 0, 1) / DAY, max: Date.UTC(2050, 11, 31) / DAY }).map(dateOfDay);
			await fc.assert(
				fc.property(day, fc.integer({ min: 0, max: 1439 }), fc.constantFrom(...ZONES), fc.constantFrom(...ZONES), (date, minutes, tz, display) => {
					const spec = timed(date, minutes, tz);
					for (let pass = 0; pass < 2; pass++) {
						expect(dateSpecDate(spec, display)).toBe(referenceDate(spec, display));
						expect(dateSpecDisplayLocal(spec, display)).toBe(referenceLocal(spec, display));
					}
				}),
				{ numRuns: 3000 },
			);
		});

		it("a date-only spec is returned as is and has no display wall time", () => {
			const spec: DateSpec = { kind: "date", date: "2026-10-02" };
			expect(dateSpecDate(spec, "Europe/Berlin")).toBe("2026-10-02");
			expect(dateSpecDisplayLocal(spec, "Europe/Berlin")).toBeNull();
		});

		it("year edges: a conversion that crosses into year 10000 or before year 0 matches Luxon", () => {
			for (const [local, tz, display] of [
				["9999-12-31T23:30", "UTC", "Asia/Kolkata"],
				["0000-01-01T00:10", "UTC", "America/New_York"],
				["9999-12-31T23:30", "Asia/Kolkata", "Asia/Kolkata"],
				["0000-01-01T00:10", "Europe/Berlin", "Europe/Berlin"],
			] as const) {
				const spec: Timed = { kind: "datetime", local, tz };
				expect(dateSpecDate(spec, display)).toBe(referenceDate(spec, display));
				expect(dateSpecDisplayLocal(spec, display)).toBe(referenceLocal(spec, display));
			}
		});

		it("an unknown display zone behaves as before (no fast path, nothing cached)", () => {
			const spec: Timed = { kind: "datetime", local: "2026-10-02T19:00", tz: "Mars/Base" };
			expect(dateSpecDate(spec, "Mars/Base")).toBe(referenceDate(spec, "Mars/Base"));
			expect(dateSpecDisplayLocal(spec, "Mars/Base")).toBe(referenceLocal(spec, "Mars/Base"));
			const ok: Timed = { kind: "datetime", local: "2026-10-02T19:00", tz: "Europe/Berlin" };
			expect(dateSpecDate(ok, "Mars/Base")).toBe(referenceDate(ok, "Mars/Base"));
			expect(timeCacheSizes().conversions).toBe(0);
		});
	});

	describe("zone and conversion caches", () => {
		// The caches hold at most 65,536 entries each and clear when full: filling them a little past that shows they stay
		// bounded (a cache that never cleared would hold more).
		const MAX = 65_536;

		it("the caches stay bounded and still answer correctly after they fill", () => {
			const display = "America/New_York";
			for (let n = 0; n < MAX + 64; n++) dateSpecDisplayLocal(timed(dateOfDay(10_000 + n), 600, "Europe/Berlin"), display);
			const { conversions } = timeCacheSizes();
			expect(conversions).toBeGreaterThan(0);
			expect(conversions).toBeLessThanOrEqual(65_536);
			const s = timed(dateOfDay(10_003), 600, "Europe/Berlin");
			expect(dateSpecDisplayLocal(s, display)).toBe(referenceLocal(s, display));
		});

		it("the instant-day cache is reported, clears when it fills, and still answers correctly", () => {
			const zone = "America/New_York";
			const instantAt = (n: number): string => new Date(Date.UTC(2020, 0, 1) + n * 60_000).toISOString();
			const reference = (instant: string): string | null => DateTime.fromISO(instant, { zone }).toISODate();
			expect(timeCacheSizes().instantDays).toBe(0);
			for (let n = 0; n < MAX; n++) instantDay(instantAt(n), zone);
			expect(timeCacheSizes().instantDays).toBe(MAX);
			// A repeated instant is a hit: the cache does not grow.
			instantDay(instantAt(5), zone);
			expect(timeCacheSizes().instantDays).toBe(MAX);
			// One more distinct instant at the limit empties the cache, then holds only that entry.
			instantDay(instantAt(MAX), zone);
			expect(timeCacheSizes().instantDays).toBe(1);
			for (let n = MAX + 1; n < MAX + 64; n++) instantDay(instantAt(n), zone);
			expect(timeCacheSizes().instantDays).toBeLessThanOrEqual(MAX);
			for (const n of [0, 5, MAX - 1, MAX, MAX + 63]) expect(instantDay(instantAt(n), zone)).toBe(reference(instantAt(n)));
			// An instant that does not parse is cached as null and stays null after a clear.
			expect(instantDay("not an instant", zone)).toBeNull();
			expect(instantDay("not an instant", zone)).toBeNull();
		});

		it("isValidZone answers as Luxon does, answers the same twice, and stays bounded", () => {
			for (const zone of [...ZONES, "Mars/Base", "", "Europe/Berlin", "utc", "UTC+3", "not a zone"]) {
				const expected = zone.length > 0 && IANAZone.isValidZone(zone);
				expect(isValidZone(zone)).toBe(expected);
				expect(isValidZone(zone)).toBe(expected);
			}
			for (let n = 0; n < 3000; n++) expect(isValidZone(`Nope/Zone${n}`)).toBe(false);
			expect(timeCacheSizes().zones).toBeLessThanOrEqual(2048);
			expect(isValidZone("Europe/Berlin")).toBe(true);
		});
	});
});

describe("the clock changes of a zone", () => {
	const originalLocale = Settings.defaultLocale;

	beforeEach(() => resetTimeCaches());
	afterEach(() => {
		Settings.defaultLocale = originalLocale;
		resetTimeCaches();
	});

	it.each<[string, number]>([
		["UTC", 0],
		["Etc/UTC", 0],
		["Asia/Tokyo", 540],
		["Asia/Kolkata", 330],
		["Pacific/Apia", 780],
	])("returns a single starting entry for fixed-offset zone %s", (zone, offset) => {
		expect(zoneTransitions(zone, 2027, 2027)).toEqual([{ local: "2027-01-01T00:00:00", fromMin: offset, toMin: offset }]);
	});

	it("finds exact spring-forward and fall-back transitions for Europe/Berlin and America/New_York", () => {
		expect(zoneTransitions("Europe/Berlin", 2027, 2027)).toEqual([
			{ local: "2027-01-01T00:00:00", fromMin: 60, toMin: 60 },
			{ local: "2027-03-28T02:00:00", fromMin: 60, toMin: 120 },
			{ local: "2027-10-31T03:00:00", fromMin: 120, toMin: 60 },
		]);
		expect(zoneTransitions("America/New_York", 2027, 2027)).toEqual([
			{ local: "2027-01-01T00:00:00", fromMin: -300, toMin: -300 },
			{ local: "2027-03-14T02:00:00", fromMin: -300, toMin: -240 },
			{ local: "2027-11-07T02:00:00", fromMin: -240, toMin: -300 },
		]);
	});

	it("handles 30-minute transitions in Australia/Lord_Howe", () => {
		expect(zoneTransitions("Australia/Lord_Howe", 2027, 2027)).toEqual([
			{ local: "2027-01-01T00:00:00", fromMin: 660, toMin: 660 },
			{ local: "2027-04-04T02:00:00", fromMin: 660, toMin: 630 },
			{ local: "2027-10-03T02:00:00", fromMin: 630, toMin: 660 },
		]);
	});

	it("finds all four transitions in a year for Africa/Casablanca (2017) and its Ramadan pause (2025)", () => {
		expect(zoneTransitions("Africa/Casablanca", 2017, 2017)).toEqual([
			{ local: "2017-01-01T00:00:00", fromMin: 0, toMin: 0 },
			{ local: "2017-03-26T02:00:00", fromMin: 0, toMin: 60 },
			{ local: "2017-05-21T03:00:00", fromMin: 60, toMin: 0 },
			{ local: "2017-07-02T02:00:00", fromMin: 0, toMin: 60 },
			{ local: "2017-10-29T03:00:00", fromMin: 60, toMin: 0 },
		]);
		expect(zoneTransitions("Africa/Casablanca", 2025, 2025)).toEqual([
			{ local: "2025-01-01T00:00:00", fromMin: 60, toMin: 60 },
			{ local: "2025-02-23T03:00:00", fromMin: 60, toMin: 0 },
			{ local: "2025-04-06T02:00:00", fromMin: 0, toMin: 60 },
		]);
	});

	it("writes ASCII digits even under non-Latin locales", () => {
		Settings.defaultLocale = "ar-EG";
		resetTimeCaches();
		const list = zoneTransitions("Europe/Berlin", 2027, 2027);
		for (const t of list) expect(t.local).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/u);
	});

	it("throws RangeError for an unknown zone and returns empty for an inverted year range", () => {
		expect(() => zoneTransitions("Mars/Base", 2027, 2027)).toThrow(RangeError);
		expect(zoneTransitions("Europe/Berlin", 2028, 2027)).toEqual([]);
	});

	it("the cache stays bounded and still answers correctly after it fills", () => {
		const first = zoneTransitions("Europe/Berlin", 2027, 2027);
		// The cache holds at most 2,048 entries and clears when full.
		for (let y = 1970; y < 1970 + 2100; y++) zoneTransitions("UTC", y, y);
		expect(timeCacheSizes().transitions).toBeGreaterThan(0);
		expect(timeCacheSizes().transitions).toBeLessThanOrEqual(2048);
		expect(zoneTransitions("Europe/Berlin", 2027, 2027)).toEqual(first);
	});
});

describe("the name of a zone", () => {
	it.each<[string, string]>([
		["America/New_York", "New York"],
		["Europe/Berlin", "Berlin"],
		["America/Argentina/Buenos_Aires", "Buenos Aires"],
		["America/Port-au-Prince", "Port-au-Prince"],
		["Etc/UTC", "UTC"],
		["UTC", "UTC"],
		["Etc/GMT", "UTC"],
		// The names of these zones count the hours the other way round: "Etc/GMT+3" is three hours behind UTC.
		["Etc/GMT+3", "UTC-3"],
		["Etc/GMT-14", "UTC+14"],
		["Etc/GMT+0", "UTC"],
	])("#349: %s is %s", (tz, name) => {
		expect(zoneName(tz)).toBe(name);
	});
});

describe("utcDateOf", () => {
	it.each([
		{ name: "a Date", at: new Date("2026-10-01T10:00:00.000Z"), day: "2026-10-01" },
		{ name: "an Instant", at: "2026-10-01T10:00:00.000Z", day: "2026-10-01" },
		{ name: "the last millisecond of a UTC day", at: "2026-10-01T23:59:59.999Z", day: "2026-10-01" },
		{ name: "the first millisecond of the next UTC day", at: new Date("2026-10-02T00:00:00.000Z"), day: "2026-10-02" },
		{ name: "an instant with an offset, read in UTC", at: "2026-10-02T01:30:00.000+02:00", day: "2026-10-01" },
		{ name: "text that is not an instant", at: "not a date", day: null },
		{ name: "an invalid Date", at: new Date(Number.NaN), day: null },
	])("reads the UTC day of $name", ({ at, day }) => {
		expect(utcDateOf(at)).toBe(day);
	});

	it("leaves the instantDay cache alone", () => {
		resetTimeCaches();
		utcDateOf("2026-10-01T10:00:00.000Z");
		expect(timeCacheSizes().instantDays).toBe(0);
	});
});
