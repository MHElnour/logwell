import * as fc from "fast-check";
import { addDays } from "../../src/domain/time";
import { type MonthlyOn, type RepeatEnd, type RepeatRule, type Weekday, type WeekStart, WEEK_STARTS, WEEKDAYS } from "../../src/domain/types";
import { rule } from "./recurrence-fixtures";

// Generated repeats of every kind, for the property tests.

const dateArb = fc.oneof(
	fc.integer({ min: 0, max: 4 * 366 }).map((n) => addDays("2024-01-01", n)),
	fc.constantFrom("2024-02-29", "2028-02-29", "2026-02-28", "2024-01-31", "2025-08-31", "2026-10-30", "2024-12-31"),
);
const intervalArb = fc.oneof(fc.integer({ min: 1, max: 5 }), fc.constantFrom(12, 13, 52, 100));
const weekdaysArb = fc.option(fc.subarray<Weekday>([...WEEKDAYS], { minLength: 1 }), { nil: null });
const monthlyArb: fc.Arbitrary<MonthlyOn | null> = fc.oneof(
	fc.constant(null),
	fc.integer({ min: 1, max: 31 }).map((day) => ({ kind: "day" as const, day })),
	fc.integer({ min: 28, max: 31 }).map((day) => ({ kind: "day" as const, day })),
	fc.constant({ kind: "lastDay" as const }),
	fc.record({ n: fc.constantFrom<1 | 2 | 3 | 4 | -1>(1, 2, 3, 4, -1), weekday: fc.constantFrom(...WEEKDAYS) }).map((x) => ({ kind: "nth" as const, ...x })),
);
const timeArb = fc.constantFrom<Pick<RepeatRule, "time" | "tz">>(
	{ time: null, tz: null },
	{ time: "00:00", tz: "Pacific/Kiritimati" },
	{ time: "02:30", tz: "Europe/Berlin" },
	{ time: "23:59", tz: "America/Los_Angeles" },
);
/** Every kind of repeat on fixed days. */
export const ruleArb: fc.Arbitrary<RepeatRule> = fc.oneof(
	fc.record({ interval: intervalArb }).map((r) => rule(r)),
	fc.record({ interval: intervalArb, weekdays: weekdaysArb }).map((r) => rule({ freq: "weekly", ...r })),
	fc.record({ interval: intervalArb, monthly: monthlyArb }).map((r) => rule({ freq: "monthly", ...r })),
	fc.record({ interval: fc.integer({ min: 1, max: 5 }) }).map((r) => rule({ freq: "yearly", ...r })),
);
const endArb = (anchor: string): fc.Arbitrary<RepeatEnd> =>
	fc.oneof(
		fc.constant<RepeatEnd>({ kind: "never" }),
		fc.integer({ min: 0, max: 1500 }).map((n): RepeatEnd => ({ kind: "date", date: addDays(anchor, n) })),
		fc.integer({ min: 1, max: 40 }).map((count): RepeatEnd => ({ kind: "count", count })),
	);
/** A repeat with its first day, its end, its time and its week start. */
export const caseArb = fc.tuple(dateArb, ruleArb, timeArb, fc.constantFrom<WeekStart>(...WEEK_STARTS)).chain(([anchor, r, time, weekStart]) => endArb(anchor).map((end) => ({ anchor, r: { ...r, ...time }, end, weekStart })));
