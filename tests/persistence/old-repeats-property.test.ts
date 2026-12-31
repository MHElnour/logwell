import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { occurrencesBetween, ruleSpec } from "../../src/domain/recurrence";
import type { RepeatEnd, RepeatRule, WeekStart } from "../../src/domain/types";
import { datesBefore, type LoadCalendar, type OccurrenceRecord, type Recurrence, ruleAt } from "../../src/persistence/oldRepeats";
import { dateArb, dateOf, dayNum, daysInMonth, fixedRuleArb, plusDays, weekStartArb } from "../domain/recurrence-arbitraries";
import { rule } from "../domain/recurrence-fixtures";
import { currentOf, done, isComing, movedDate, noteDayIn, on, repeating, series, shownOf, skipped, tookOverOn } from "./old-repeats-fixtures";

// Property tests: versions partition time; the current date is the newest one that arrived, never a missed one, and
// completing always moves on; a count end stops exactly at the Nth date.

const weekOf = (weekStart: WeekStart): LoadCalendar => ({ zone: "Europe/Berlin", weekStart });

/** Any end of a series from `anchor`: never, a date up to 400 days on, or 1 to 12 times. */
const endArb = (anchor: string): fc.Arbitrary<RepeatEnd> =>
	fc.oneof(
		fc.constant<RepeatEnd>({ kind: "never" }),
		fc.integer({ min: 0, max: 400 }).map((n): RepeatEnd => ({ kind: "date", date: plusDays(anchor, n) })),
		fc.integer({ min: 1, max: 12 }).map((count): RepeatEnd => ({ kind: "count", count })),
	);
const fixedSeriesArb = fc.tuple(dateArb, fixedRuleArb).chain(([anchor, r]) => endArb(anchor).map((end) => series(anchor, r, end)));

/** The rule of the current date written out the slow way: every date from the anchor, one by one (no reopened dates). */
function expectedCurrent(rec: Recurrence, records: readonly OccurrenceRecord[], today: string, ws: WeekStart): string | null {
	if (rec.end.kind === "count" && records.length >= rec.end.count) return null;
	const recorded = new Set(records.map((r) => r.occurrenceDate));
	let left = rec.end.kind === "count" ? rec.end.count - records.length : Infinity;
	// Twelve dates of any generated rule (every 3 years at most) lie within 40 years of today.
	const allowed = datesBefore(rec, plusDays(today, 365 * 40), weekOf(ws)).filter((d) => recorded.has(d) || left-- > 0);
	const newest = allowed.filter((d) => d <= today).at(-1);
	if (newest !== undefined && !recorded.has(newest)) return newest;
	return allowed.find((d) => d > (newest ?? "") && !recorded.has(d)) ?? null;
}

/** `base` + times·interval units, months clamped to the month's end (from the base, never chained). */
function occurrencesAfter(base: string, r: RepeatRule, times: number): string {
	const k = r.interval * times;
	if (r.freq === "daily") return plusDays(base, k);
	if (r.freq === "weekly") return plusDays(base, 7 * k);
	const y = Number(base.slice(0, 4));
	const m0 = Number(base.slice(5, 7)) - 1 + (r.freq === "yearly" ? 12 * k : k);
	const yy = y + Math.floor(m0 / 12);
	const mm = (m0 % 12) + 1;
	const dd = Math.min(Number(base.slice(8, 10)), daysInMonth(yy, mm));
	return `${yy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

describe("where a series of an old file stands", () => {
	it("(1) versions partition time: each date belongs to the one version in force and follows its rule", async () => {
		await fc.assert(
			fc.property(
				dateArb,
				fc.array(fc.tuple(fc.integer({ min: 1, max: 300 }), fixedRuleArb), { minLength: 0, maxLength: 3 }),
				fixedRuleArb,
				weekStartArb,
				(anchor, later, first, ws) => {
					const effs = [...new Set(later.map(([off]) => plusDays(anchor, off)))].sort();
					const versions: [string, RepeatRule][] = [[anchor, first], ...effs.map((e, i): [string, RepeatRule] => [e, later[i]![1]])];
					const rec = series(anchor, versions);
					const to = plusDays(anchor, 420);
					const all = datesBefore(rec, plusDays(to, 1), weekOf(ws));
					const expected: string[] = [];
					versions.forEach(([eff, r], i) => {
						const until = i + 1 < versions.length ? plusDays(versions[i + 1]![0], -1) : to;
						if (until < eff) return;
						expected.push(...occurrencesBetween({ rule: { ...r, weekStart: ws }, anchor, end: { kind: "never" } }, eff, until));
					});
					expect(all).toEqual(expected);
				},
			),
		);
	});

	it("(2) #264: the current date is the newest that arrived or the next one, never a missed one, and completing or skipping it moves on", async () => {
		await fc.assert(
			fc.property(fixedSeriesArb, fc.array(fc.tuple(fc.integer({ min: 0, max: 60 }), fc.boolean()), { minLength: 1, maxLength: 10 }), weekStartArb, (rec, steps, ws) => {
				const task = repeating(rec);
				const records: OccurrenceRecord[] = [];
				let today = plusDays(rec.anchor, -5);
				for (const [wait, isDone] of steps) {
					today = plusDays(today, wait);
					const ctx = on(today, ws);
					const cur = currentOf(task, records, ctx);
					expect(cur).toBe(expectedCurrent(rec, records, today, ws));
					if (cur === null) return;
					records.push(isDone ? done(cur, today) : skipped(cur));
					const next = currentOf(task, records, ctx);
					expect(next === null || (next > cur && next > today)).toBe(true);
				}
			}),
		);
	});

	it("(3) #264: a count end stops exactly at the Nth date, however late the completions are", async () => {
		await fc.assert(
			fc.property(fixedRuleArb, dateArb, fc.integer({ min: 1, max: 12 }), fc.array(fc.integer({ min: 0, max: 40 }), { minLength: 30, maxLength: 30 }), (r, anchor, count, lateness) => {
				const task = repeating(series(anchor, r, { kind: "count", count }));
				const nth = datesBefore(series(anchor, r), plusDays(anchor, 365 * 40), weekOf("MO"))[count - 1]!;
				const records: OccurrenceRecord[] = [];
				let today = anchor;
				for (const late of lateness) {
					today = plusDays(today, late);
					const cur = currentOf(task, records, on(today));
					if (cur === null) break;
					expect(cur <= nth).toBe(true);
					records.push(done(cur, today));
				}
				expect(records.length).toBeLessThanOrEqual(count);
				expect(currentOf(task, records, on(today)) === null).toBe(records.some((x) => x.occurrenceDate === nth));
			}),
		);
	});

	it("(4) #264: a count end gives the right current date over any versions, weeks and months", async () => {
		const versionsArb = fc.tuple(fixedRuleArb, fc.array(fc.tuple(fc.integer({ min: 1, max: 200 }), fixedRuleArb), { maxLength: 2 }));
		await fc.assert(
			fc.property(dateArb, versionsArb, fc.integer({ min: 1, max: 80 }), fc.array(fc.nat({ max: 90 }), { maxLength: 6 }), fc.integer({ min: 0, max: 1500 }), weekStartArb, (anchor, [first, later], count, picks, wait, ws) => {
				const starts = new Map(later.map(([n, r]) => [plusDays(anchor, n), r]));
				const versions: [string, RepeatRule][] = [[anchor, first], ...[...starts].sort((a, b) => (a[0] < b[0] ? -1 : 1))];
				const rec = { ...series(anchor, versions), end: { kind: "count" as const, count } };
				const today = plusDays(anchor, wait);
				const given = datesBefore(rec, plusDays(today, 1), weekOf(ws));
				const records = [...new Set(picks.map((p) => given[p % given.length]!))].filter((d) => d !== undefined).slice(0, count - 1).map((d) => done(d, today));
				expect(currentOf(repeating(rec), records, on(today, ws))).toBe(expectedCurrent(rec, records, today, ws));
			}),
		);
	});

	it("(5) #264: a reopened date comes back before any future one", async () => {
		await fc.assert(
			fc.property(fixedSeriesArb, fc.array(fc.integer({ min: 0, max: 20 }), { minLength: 1, maxLength: 8 }), fc.nat(), weekStartArb, (rec, waits, pick, ws) => {
				let records: OccurrenceRecord[] = [];
				let today = rec.anchor;
				for (const wait of waits) {
					today = plusDays(today, wait);
					const cur = currentOf(repeating(rec), records, on(today, ws));
					if (cur === null) break;
					records.push(done(cur, today));
				}
				const ctx = on(today, ws);
				fc.pre(records.length > 0);
				const date = records[pick % records.length]!.occurrenceDate;
				records = records.filter((r) => r.occurrenceDate !== date);
				const task = repeating({ ...rec, reopened: [{ date, on: today }] });
				for (let step = 0; step < 3; step++) {
					const cur = currentOf(task, records, ctx);
					expect(cur).not.toBeNull();
					if (cur === date) return;
					// Only a date that has arrived, or an earlier future one, may come first.
					expect(cur! <= today || cur! < date).toBe(true);
					records.push(done(cur!, today));
				}
				expect.unreachable("the reopened date never came back");
			}),
		);
	});

	it("(6) #13: a date moved to the day and time it has anyway changes nothing, whatever the versions, records and reopened dates", async () => {
		const timeArb = fc.constantFrom({ time: null, tz: null }, { time: "23:00", tz: "America/New_York" }, { time: "01:00", tz: "Asia/Tokyo" });
		const anyRuleArb = fc.oneof({ weight: 3, arbitrary: fixedRuleArb }, { weight: 1, arbitrary: fc.integer({ min: 1, max: 9 }).map((interval) => rule({ interval, afterCompletion: true })) });
		const recArb = fc.tuple(dateArb, anyRuleArb, fc.option(fc.tuple(fc.integer({ min: 1, max: 60 }), anyRuleArb), { nil: null }), timeArb).chain(([anchor, first, later, time]) =>
			endArb(anchor).map((end) => ({
				...series(anchor, [[anchor, { ...first, ...time }], ...(later === null ? [] : [[plusDays(anchor, later[0]), { ...later[1], ...time }] as [string, RepeatRule]])]),
				end,
			})),
		);
		await fc.assert(
			fc.property(recArb, fc.array(fc.tuple(fc.integer({ min: 0, max: 20 }), fc.constantFrom("done", "ahead", "reopen", "wait")), { minLength: 1, maxLength: 10 }), fc.array(fc.nat({ max: 90 }), { minLength: 1, maxLength: 12 }), weekStartArb, (rec, steps, picks, ws) => {
				let task = repeating(rec);
				let records: OccurrenceRecord[] = [];
				let today = rec.anchor;
				for (const [wait, what] of steps) {
					today = plusDays(today, wait);
					const to = plusDays(today, 60);
					const plain = on(today, ws);
					const current = currentOf(task, records, plain);
					const dates = [...datesBefore(task.recurrence, plusDays(to, 1), weekOf(ws)), ...(current === null ? [] : [current])];
					const same = on(today, ws, "Europe/Berlin", picks.flatMap((p) => (dates.length === 0 ? [] : [dates[p % dates.length]!])).map((d) => movedDate(d, ruleSpec(ruleAt(task.recurrence, d), d))));
					const read = (ctx: typeof plain) => ({
						current: currentOf(task, records, ctx),
						shown: shownOf(task, records, ctx),
						tookOver: tookOverOn(task, records, ctx),
						noteDay: noteDayIn(task, records, ctx),
					});
					const expected = read(plain);
					expect(read(same)).toEqual(expected);
					if (what === "wait" || expected.current === null) continue;
					if (what === "reopen" && records.length > 0) {
						const { occurrenceDate } = records[picks[0]! % records.length]!;
						records = records.filter((r) => r.occurrenceDate !== occurrenceDate);
						task = repeating({ ...task.recurrence, reopened: [...(task.recurrence.reopened ?? []), { date: occurrenceDate, on: today }] });
						continue;
					}
					const resolve = (date: string, time: string) => records.push({ ...done(date, today), resolvedAt: `${today}T${time}:00.000Z`, due: ruleSpec(ruleAt(task.recurrence, date), date) });
					resolve(expected.current, "09:00");
					const next = currentOf(task, records, plain);
					if (what === "ahead" && next !== null) resolve(next, "09:30");
				}
			}),
		);
	});

	it("(7) #13: with dates moved between their neighbours, a date arrives on the first of its two days, and is missed once the next arrived and its new day has come", async () => {
		await fc.assert(
			fc.property(fixedSeriesArb, fc.array(fc.option(fc.nat({ max: 400 }), { nil: null }), { minLength: 1, maxLength: 12 }), fc.array(fc.tuple(fc.integer({ min: 0, max: 40 }), fc.boolean()), { minLength: 1, maxLength: 10 }), weekStartArb, (rec, offsets, steps, ws) => {
				const task = repeating({ ...rec, end: { kind: "never" } });
				const to = plusDays(rec.anchor, 365 * 40);
				const dates = datesBefore(task.recurrence, to, weekOf(ws)).slice(0, 500);
				const newDay = new Map<string, string>();
				let before = plusDays(dates[0]!, -10);
				for (const [i, off] of offsets.entries()) {
					const date = dates[i]!;
					const day = off === null ? date : plusDays(before, 1 + (off % (dayNum(dates[i + 1]!) - dayNum(before) - 1)));
					if (off !== null) newDay.set(date, day);
					before = day > date ? day : date;
				}
				const moves = [...newDay].map(([d, day]) => movedDate(d, day));
				const records: OccurrenceRecord[] = [];
				let today = plusDays(rec.anchor, -15);
				for (const [wait, resolves] of steps) {
					today = plusDays(today, wait);
					const ctx = on(today, ws, "Europe/Berlin", moves);
					const isDone = (d: string) => records.some((r) => r.occurrenceDate === d);
					const newest = dates.filter((d) => d <= today || (newDay.get(d) ?? d) <= today).at(-1) ?? "";
					const current = newest !== "" && !isDone(newest) ? newest : dates.find((d) => d > newest && !isDone(d))!;
					expect(currentOf(task, records, ctx)).toBe(current);
					const missed = dates.filter((d) => d < newest && !isDone(d) && (newDay.get(d) ?? d) <= today);
					expect(dates.filter((d) => d < newest && !isDone(d) && !isComing(task, records, d, ctx))).toEqual(missed);
					if (resolves) records.push(done(current, today));
				}
			}),
		);
	});

	it("(8) after completion: each next date is the completion day plus the interval, or the first free multiple", async () => {
		await fc.assert(
			fc.property(
				fc.constantFrom<"daily" | "weekly" | "monthly" | "yearly">("daily", "weekly", "monthly", "yearly"),
				fc.integer({ min: 1, max: 4 }),
				dateArb,
				fc.array(fc.integer({ min: -10, max: 10 }), { minLength: 1, maxLength: 12 }),
				(freq, interval, anchor, offsets) => {
					const r = rule({ freq, interval, afterCompletion: true });
					const task = repeating(series(anchor, r));
					const records: OccurrenceRecord[] = [];
					let clock = dayNum(anchor) - 20;
					for (const off of offsets) {
						const cur = currentOf(task, records, on(anchor))!;
						expect(records.some((x) => x.occurrenceDate === cur)).toBe(false);
						// Resolutions happen in time order; the completion day is the occurrence date plus the offset.
						clock = Math.max(clock + 1, dayNum(cur) + off);
						const completedOn = dateOf(clock);
						records.push({ ...done(cur, completedOn), resolvedAt: `${completedOn}T09:00:00.000Z` });
						const next = currentOf(task, records, on(anchor))!;
						const first = occurrencesAfter(completedOn, r, 1);
						expect(records.some((x) => x.occurrenceDate === next)).toBe(false);
						if (!records.some((x) => x.occurrenceDate === first)) expect(next).toBe(first);
						else {
							expect(records.some((x) => x.occurrenceDate === next)).toBe(false);
							expect([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((k) => occurrencesAfter(completedOn, r, k))).toContain(next);
						}
					}
				},
			),
		);
	});
});
