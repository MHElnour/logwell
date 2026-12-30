import * as fc from "fast-check";
import type { MonthlyOn, RepeatRule, WeekStart, Weekday } from "../../src/domain/types";
import { WEEKDAYS, WEEK_STARTS } from "../../src/domain/types";
import { rule } from "./recurrence-fixtures";

// Random rules and dates, with date math of its own to check the dates of the app against.

const DAY = 86_400_000;
export const dayNum = (d: string): number => Date.parse(`${d}T00:00:00Z`) / DAY;
export const dateOf = (n: number): string => new Date(n * DAY).toISOString().slice(0, 10);
export const plusDays = (d: string, k: number): string => dateOf(dayNum(d) + k);
export const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** A date between 2024-01-01 and 2027-12-31. */
export const dateArb = fc.integer({ min: dayNum("2024-01-01"), max: dayNum("2027-12-31") }).map(dateOf);
export const weekdaysArb = fc.subarray<Weekday>([...WEEKDAYS], { minLength: 1 });
export const weekStartArb = fc.constantFrom<WeekStart>(...WEEK_STARTS);
const monthlyArb: fc.Arbitrary<MonthlyOn | null> = fc.oneof(
	fc.constant(null),
	fc.integer({ min: 1, max: 31 }).map((day) => ({ kind: "day" as const, day })),
	fc.constant({ kind: "lastDay" as const }),
	fc.record({ n: fc.constantFrom<1 | 2 | 3 | 4 | -1>(1, 2, 3, 4, -1), weekday: fc.constantFrom(...WEEKDAYS) }).map((x) => ({ kind: "nth" as const, ...x })),
);
/** Any valid fixed-schedule rule. */
export const fixedRuleArb: fc.Arbitrary<RepeatRule> = fc.oneof(
	fc.integer({ min: 1, max: 9 }).map((interval) => rule({ interval })),
	fc.record({ interval: fc.integer({ min: 1, max: 4 }), weekdays: fc.option(weekdaysArb, { nil: null }) }).map((r) => rule({ freq: "weekly", ...r })),
	fc.record({ interval: fc.integer({ min: 1, max: 4 }), monthly: monthlyArb }).map((r) => rule({ freq: "monthly", ...r })),
	fc.integer({ min: 1, max: 3 }).map((interval) => rule({ freq: "yearly", interval })),
);
