import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { normalizeRepeatRule, projectOccurrences } from "../../src/domain/recurrence";
import { namedRule, readRepeat, repeatDates, writeRepeat } from "../../src/domain/repeat";
import { REPEAT_FREQS } from "../../src/domain/types";
import { addDays, dateSpecWallDate } from "../../src/domain/time";
import { firstOf } from "../helpers";
import { caseArb } from "./repeat-arbitraries";
import { on, repeating, series } from "./recurrence-fixtures";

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
});
