import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { currentOccurrence, effectiveSchedule, normalizeRepeatRule, occurrenceRecordId, occurrencesBetween } from "../../src/domain/recurrence";
import { namedRule, readRepeat, repeatDates, writeRepeat } from "../../src/domain/repeat";
import { type OccurrenceRecord, REPEAT_FREQS, type RepeatRule } from "../../src/domain/types";
import { addDays, dateSpecWallDate, instantDay, instantOf, pad2 } from "../../src/domain/time";
import { completeRepeat, type RepeatingTask } from "../../src/domain/repeatMoves";
import { convertRepeats } from "../../src/persistence/repeatConversion";
import { createEmptyDb } from "../../src/persistence/schema";
import { firstOf } from "../helpers";
import { caseArb, ruleArb } from "./repeat-arbitraries";
import { done, movedDate, on, repeating, series, skipped } from "./recurrence-fixtures";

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
				// The rule's dates up to its end date; a count of times ends them after that many.
				const old = occurrencesBetween(series(anchor, r, end), anchor, to, weekStart).slice(0, end.kind === "count" ? end.count : undefined);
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
				let task: RepeatingTask = { ...old, recurrence: null, repeat, scheduled: repeat.start };
				let now = "";
				for (const { late, isAgain, hour } of steps) {
					const before = current;
					// Counting from completion it can be done early, late and again at the same moment; a fixed one left behind would be missed
					// in one form and overdue in the other.
					if (!after) now = `${before}T${r.tz === "Pacific/Kiritimati" ? "00" : "12"}:00:00.000Z`;
					else if (now === "" || !isAgain) now = instantOf(Math.max(Date.parse(`${addDays(before, late)}T${hour}:00:00.000Z`), now === "" ? 0 : Date.parse(now)));
					const today = after ? instantDay(now, zone)! : before;
					// Counting from completion with a time, the old form stored the day of that moment in the zone of the time.
					const doneOn = (after && r.tz !== null ? instantDay(now, r.tz) : null) ?? today;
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

describe("a converted task", () => {
	it("is on the date it was on, and goes through the same dates as before", async () => {
		const seen = { compared: 0, gaps: 0, counts: 0, earlier: 0, later: 0 };
		await fc.assert(
			fc.property(
				caseArb,
				fc.option(ruleArb, { nil: null }),
				fc.integer({ min: -5, max: 200 }),
				fc.array(fc.constantFrom("done", "skipped", "open", "open"), { minLength: 1, maxLength: 12 }),
				fc.integer({ min: 0, max: 4 }),
				fc.option(fc.integer({ min: 0, max: 60 }), { nil: null }),
				({ anchor, r, end, weekStart }, second, age, days, back, place) => {
					const today = addDays(anchor, age);
					const zone = r.tz ?? "UTC";
					const newer = second === null || age < 1 ? [] : [[addDays(anchor, Math.ceil(age / 2)), { ...second, time: r.time, tz: r.tz }] as [string, RepeatRule]];
					const rec = series(anchor, [[anchor, r], ...newer], end);
					// The newest dates of the last weeks, each done, skipped or neither: also gaps, as a reopened day leaves them.
					const past = occurrencesBetween(rec, anchor, today, weekStart).slice(-days.length);
					const records: OccurrenceRecord[] = past.flatMap((date, i) => (days[i] === "open" ? [] : [days[i] === "done" ? done(date) : skipped(date)]));
					const reopened = past.at(-1 - back);
					const isReopened = back > 0 && reopened !== undefined && !records.some((x) => x.occurrenceDate === reopened);
					const old = repeating(isReopened ? { ...rec, reopened: [{ date: reopened, on: today }] } : rec);
					let current = currentOccurrence(old, records, on(today, weekStart, zone));
					fc.pre(current !== null);
					// Only the current date moved, somewhere between the dates next to it, as the app allows.
					const others = [...occurrencesBetween(rec, addDays(current, -60), addDays(current, -1), weekStart).slice(-1), ...occurrencesBetween(rec, addDays(current, 1), addDays(current, 60), weekStart).slice(0, 1)];
					const to = place === null ? null : addDays(current, place - 30);
					const isBetween = to !== null && others.every((d) => (d < current! ? to > d : to < d));
					const moves = isBetween ? [movedDate(current, to)] : [];
					const ctx = on(today, weekStart, zone, moves);
					fc.pre(currentOccurrence(old, records, ctx) === current);
					if (moves.length > 0) seen[to! < current ? "earlier" : "later"]++;
					const now = `${today}T${r.tz === "Pacific/Kiritimati" ? "00" : "12"}:00:00.000Z`;
					const data = {
						...createEmptyDb({ dbId: "db-1", revision: "r-1", deviceId: "d-1", now }),
						tasks: new Map([[old.id, old]]),
						occurrenceRecords: new Map(records.map((x) => [occurrenceRecordId(x.taskId, x.occurrenceDate), x])),
						occurrenceOverrides: new Map(moves.map((x) => [occurrenceRecordId(x.taskId, x.occurrenceDate), x])),
					};
					let task = convertRepeats(data, now, { zone, weekStart }).data.tasks.get(old.id)!;
					expect(task.scheduled).toEqual(effectiveSchedule(old, records, ctx));
					if (current !== past.at(-1)) seen.gaps++;
					if (end.kind === "count") seen.counts++;
					let day = today;
					// A count is followed to its end, so the number of dates left is the same too.
					for (let i = 0; i < (end.kind === "count" ? 60 : 6); i++) {
						records.push({ ...done(current, day), resolvedAt: `${day}T23:00:${pad2(i)}.000Z` });
						// An earlier day that was reopened and is not the current one is a missed one now.
						current = currentOccurrence(repeating(rec), records, on(day, weekStart, zone, moves));
						if (task.repeat === null) {
							expect(current).toBeNull();
							return;
						}
						task = completeRepeat(task as RepeatingTask, "copy", { now, today: day, zone }).task;
						expect(task.repeat === null ? null : dateSpecWallDate(task.scheduled!)).toBe(current);
						if (current === null) return;
						seen.compared++;
						if (current > day) day = current;
					}
				},
			),
			{ numRuns: 3000, seed: 20261232 },
		);
		expect(Math.min(seen.gaps, seen.counts, seen.earlier, seen.later)).toBeGreaterThan(100);
		expect(seen.compared).toBeGreaterThan(5000);
	}, SLOW_MS);
});
