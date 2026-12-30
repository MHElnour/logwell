import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { occurrencesBetween } from "../../src/domain/recurrence";
import { rule, series } from "./recurrence-fixtures";
import { dateArb, dayNum, daysInMonth, fixedRuleArb, plusDays, weekdaysArb, weekStartArb } from "./recurrence-arbitraries";

// Property tests: generation is strictly increasing; monthly is anchor + n months (never chained); weekly with interval
// k leaves k weeks between its weeks.

describe("recurrence properties", () => {
	it("(1) generation is strictly increasing, inside the window and never before the anchor", async () => {
		await fc.assert(
			fc.property(fixedRuleArb, dateArb, dateArb, fc.integer({ min: 0, max: 400 }), weekStartArb, (r, anchor, from, span, weekStart) => {
				const to = plusDays(from, span);
				const dates = occurrencesBetween(series(anchor, { ...r, weekStart }), from, to);
				for (let i = 0; i < dates.length; i++) {
					const d = dates[i]!;
					expect(d >= from && d <= to && d >= anchor).toBe(true);
					if (i > 0) expect(d > dates[i - 1]!).toBe(true);
				}
			}),
		);
	});

	it("(2) monthly by day is anchor + n·interval months, clamped to the month's end, never chained", async () => {
		await fc.assert(
			fc.property(dateArb, fc.integer({ min: 1, max: 31 }), fc.integer({ min: 1, max: 4 }), (anchor, day, interval) => {
				const dates = occurrencesBetween(series(anchor, rule({ freq: "monthly", interval, monthly: { kind: "day", day } })), anchor, plusDays(anchor, 800));
				const ay = Number(anchor.slice(0, 4));
				const am = Number(anchor.slice(5, 7));
				const expected: string[] = [];
				for (let k = 0; k < 40; k += interval) {
					const y = ay + Math.floor((am - 1 + k) / 12);
					const m = ((am - 1 + k) % 12) + 1;
					const d = `${y}-${String(m).padStart(2, "0")}-${String(Math.min(day, daysInMonth(y, m))).padStart(2, "0")}`;
					if (d >= anchor && d <= plusDays(anchor, 800)) expected.push(d);
				}
				expect(dates).toEqual(expected);
				// Day 29–31 lands on the month's end whenever the month is shorter.
				for (const d of dates) {
					const y = Number(d.slice(0, 4));
					const m = Number(d.slice(5, 7));
					expect(Number(d.slice(8, 10))).toBe(Math.min(day, daysInMonth(y, m)));
				}
			}),
		);
	});

	it("(2b) yearly is anchor + n·interval years on the anchor's month and day, Feb 29 on Feb 28 in other years (#12)", async () => {
		await fc.assert(
			fc.property(dateArb, fc.integer({ min: 1, max: 4 }), (anchor, interval) => {
				const to = plusDays(anchor, 365 * 13);
				const dates = occurrencesBetween(series(anchor, rule({ freq: "yearly", interval })), anchor, to);
				const ay = Number(anchor.slice(0, 4));
				const am = Number(anchor.slice(5, 7));
				const ad = Number(anchor.slice(8, 10));
				const expected: string[] = [];
				for (let k = 0; k <= 13; k += interval) {
					const d = `${ay + k}-${anchor.slice(5, 7)}-${String(Math.min(ad, daysInMonth(ay + k, am))).padStart(2, "0")}`;
					if (d <= to) expected.push(d);
				}
				expect(dates).toEqual(expected);
			}),
		);
	});

	it("(3) weekly every k weeks: consecutive weeks with occurrences are exactly k weeks apart", async () => {
		await fc.assert(
			fc.property(dateArb, fc.integer({ min: 1, max: 5 }), weekdaysArb, weekStartArb, (anchor, k, weekdays, ws) => {
				const dates = occurrencesBetween(series(anchor, rule({ freq: "weekly", interval: k, weekdays, weekStart: ws })), anchor, plusDays(anchor, 365));
				const startIso = { MO: 1, SU: 7, SA: 6 }[ws];
				const weekOf = (d: string): number => {
					const n = dayNum(d);
					const iso = ((((n + 3) % 7) + 7) % 7) + 1;
					return n - ((iso - startIso + 7) % 7);
				};
				const weeks = [...new Set(dates.map(weekOf))];
				for (let i = 1; i < weeks.length; i++) expect(weeks[i]! - weeks[i - 1]!).toBe(7 * k);
			}),
		);
	});
});
