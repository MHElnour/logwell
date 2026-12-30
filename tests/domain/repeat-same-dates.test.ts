import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { completionDay, currentOccurrence, normalizeRepeatRule, projectOccurrences } from "../../src/domain/recurrence";
import { namedRule, readRepeat, repeatDates, writeRepeat } from "../../src/domain/repeat";
import { type OccurrenceRecord, REPEAT_FREQS } from "../../src/domain/types";
import { addDays, dateSpecWallDate, instantDay, instantOf } from "../../src/domain/time";
import { completeRepeat, type RepeatingTask } from "../../src/domain/repeatMoves";
import { firstOf } from "../helpers";
import { caseArb } from "./repeat-arbitraries";
import { done, on, repeating, series } from "./recurrence-fixtures";

// Every rule written as an RRULE and read back gives the dates the engine of occurrences gives, in the same order. This
// file goes away with that engine.

const YEARS = 6;
// Over a second each, and several times that while other tests load the machine.
const SLOW_MS = 30_000;

describe("the dates of a rule as an RRULE", () => {
	it("are those of the occurrences, in the same order, up to the same end", async () => {
		const seen = { cases: 0, dates: 0, freqs: new Set<string>() };
		await fc.assert(
			fc.property(caseArb, ({ anchor, r, end, weekStart }) => {
				const to = addDays(anchor, 366 * YEARS);
				const zone = r.tz ?? "Europe/Berlin";
				const old = projectOccurrences(repeating(series(anchor, r, end)), [], anchor, to, on(addDays(anchor, -3), weekStart, zone)).map((o) => o.date);
				fc.pre(old.length > 0);
				const named = namedRule(normalizeRepeatRule(r, weekStart), anchor);
				const repeat = writeRepeat(named, end, old[0]!);
				expect(readRepeat({ ...repeat })?.end).toEqual(end);
				const now: string[] = [];
				for (const d of Array.from(firstOf(repeatDates(repeat, anchor), old.length + 1), dateSpecWallDate)) {
					if (d > to) break;
					now.push(d);
				}
				expect(now).toEqual(old);
				seen.cases++;
				seen.dates += old.length;
				seen.freqs.add(r.freq);
			}),
			{ numRuns: 3000, seed: 20261230 },
		);
		expect(seen.freqs).toEqual(new Set(REPEAT_FREQS));
		expect(seen.cases).toBeGreaterThan(2000);
	}, SLOW_MS);

	it("completed on its day, or counting from completion at any time, a task goes through the same dates", async () => {
		const seen = { early: 0, ahead: 0 };
		await fc.assert(
			fc.property(caseArb, fc.boolean(), fc.array(fc.record({ late: fc.oneof(fc.integer({ min: -40, max: 0 }), fc.integer({ min: 0, max: 40 })), isAgain: fc.boolean(), hour: fc.constantFrom("01", "12", "23") }), { minLength: 1, maxLength: 12 }), fc.constantFrom("UTC", "Asia/Tokyo", "America/Los_Angeles"), ({ anchor, r, end, weekStart }, after, steps, shownIn) => {
				const zone = after ? shownIn : (r.tz ?? "UTC");
				const plain = after ? { ...r, weekdays: null, monthly: null, afterCompletion: true } : r;
				const old = repeating(series(anchor, plain, end));
				const records: OccurrenceRecord[] = [];
				let current = currentOccurrence(old, records, on(addDays(anchor, -3), weekStart, zone));
				fc.pre(current !== null);
				const repeat = writeRepeat(namedRule(normalizeRepeatRule(plain, weekStart), anchor), end, current);
				const { recurrence: _old, ...rest } = old;
				let task: RepeatingTask = { ...rest, repeat, scheduled: repeat.start };
				let now = "";
				for (const { late, isAgain, hour } of steps) {
					const before = current;
					// Counting from completion it can be done early, late and again at the same moment; a fixed one left behind would be missed
					// in one form and overdue in the other.
					if (!after) now = `${before}T${r.tz === "Pacific/Kiritimati" ? "00" : "12"}:00:00.000Z`;
					else if (now === "" || !isAgain) now = instantOf(Math.max(Date.parse(`${addDays(before, late)}T${hour}:00:00.000Z`), now === "" ? 0 : Date.parse(now)));
					const today = after ? instantDay(now, zone)! : before;
					const doneOn = completionDay(old.recurrence, before, now, today);
					records.push({ ...done(before, doneOn), resolvedAt: now.replace(".000Z", `.${String(records.length).padStart(3, "0")}Z`) });
					current = currentOccurrence(old, records, on(today, weekStart, zone));
					const next = completeRepeat(task, "copy", { now, today, zone }).task;
					if (after && current !== null && current < before) {
						// Set further ahead than the interval and done early, it went back to a date before its own; now it goes on after that.
						expect(next.repeat === null || dateSpecWallDate(next.repeat.start) > before).toBe(true);
						seen.ahead++;
						return;
					}
					expect(next.repeat === null ? null : next.scheduled).toEqual(current === null ? null : r.time === null ? { kind: "date", date: current } : { kind: "datetime", local: `${current}T${r.time}`, tz: r.tz });
					if (current === null) return;
					if (after && doneOn <= before) seen.early++;
					task = next as RepeatingTask;
				}
			}),
			{ numRuns: 1500, seed: 20261231 },
		);
		expect(Math.min(seen.early, seen.ahead)).toBeGreaterThan(100);
	});
});
