import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { currentOccurrence, isOpenOccurrence, missedBeforeCurrent, noteDayOf, occurrencesBetween, occurrenceSpec, projectedSpec, projectOccurrences, reopenedSeries } from "../../src/domain/recurrence";
import type { MonthlyOn, OccurrenceRecord, Recurrence, RepeatEnd, RepeatRule, WeekStart, Weekday } from "../../src/domain/types";
import { WEEKDAYS, WEEK_STARTS } from "../../src/domain/types";
import { done, movedDate, on, repeating, rule, series, skipped } from "./recurrence-fixtures";

// Property tests: generation is strictly increasing; monthly is anchor + n months
// (never chained); versions partition time; the current date is the newest one that arrived, never a missed one, and
// completing always moves on; a count end stops exactly at the Nth date; weekly with interval k leaves k weeks between its weeks.

const DAY = 86_400_000;
const dayNum = (d: string): number => Date.parse(`${d}T00:00:00Z`) / DAY;
const dateOf = (n: number): string => new Date(n * DAY).toISOString().slice(0, 10);
const plusDays = (d: string, k: number): string => dateOf(dayNum(d) + k);
const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** A date between 2024-01-01 and 2027-12-31. */
const dateArb = fc.integer({ min: dayNum("2024-01-01"), max: dayNum("2027-12-31") }).map(dateOf);
const weekdaysArb = fc.subarray<Weekday>([...WEEKDAYS], { minLength: 1 });
const weekStartArb = fc.constantFrom<WeekStart>(...WEEK_STARTS);
const monthlyArb: fc.Arbitrary<MonthlyOn | null> = fc.oneof(
	fc.constant(null),
	fc.integer({ min: 1, max: 31 }).map((day) => ({ kind: "day" as const, day })),
	fc.constant({ kind: "lastDay" as const }),
	fc.record({ n: fc.constantFrom<1 | 2 | 3 | 4 | -1>(1, 2, 3, 4, -1), weekday: fc.constantFrom(...WEEKDAYS) }).map((x) => ({ kind: "nth" as const, ...x })),
);
/** Any valid fixed-schedule rule. */
const fixedRuleArb: fc.Arbitrary<RepeatRule> = fc.oneof(
	fc.integer({ min: 1, max: 9 }).map((interval) => rule({ interval })),
	fc.record({ interval: fc.integer({ min: 1, max: 4 }), weekdays: fc.option(weekdaysArb, { nil: null }) }).map((r) => rule({ freq: "weekly", ...r })),
	fc.record({ interval: fc.integer({ min: 1, max: 4 }), monthly: monthlyArb }).map((r) => rule({ freq: "monthly", ...r })),
	fc.integer({ min: 1, max: 3 }).map((interval) => rule({ freq: "yearly", interval })),
);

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
	const allowed = occurrencesBetween(rec, rec.anchor, plusDays(today, 365 * 40), ws).filter((d) => recorded.has(d) || left-- > 0);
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

describe("recurrence properties", () => {
	it("(1) generation is strictly increasing, inside the window and never before the anchor", async () => {
		await fc.assert(
			fc.property(fixedRuleArb, dateArb, dateArb, fc.integer({ min: 0, max: 400 }), weekStartArb, (r, anchor, from, span, ws) => {
				const to = plusDays(from, span);
				const dates = occurrencesBetween(series(anchor, r), from, to, ws);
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
				const dates = occurrencesBetween(series(anchor, rule({ freq: "monthly", interval, monthly: { kind: "day", day } })), anchor, plusDays(anchor, 800), "MO");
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
				const dates = occurrencesBetween(series(anchor, rule({ freq: "yearly", interval })), anchor, to, "MO");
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

	it("(3) versions partition time: each date belongs to the one version in force and follows its rule", async () => {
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
					const all = occurrencesBetween(rec, anchor, to, ws);
					const expected: string[] = [];
					versions.forEach(([eff, r], i) => {
						const until = i + 1 < versions.length ? plusDays(versions[i + 1]![0], -1) : to;
						if (until < eff) return;
						expected.push(...occurrencesBetween(series(anchor, r), eff, until, ws));
					});
					expect(all).toEqual(expected);
				},
			),
		);
	});

	it("(4) #264: the current date is the newest that arrived or the next one, never a missed one, and completing or skipping it moves on", async () => {
		await fc.assert(
			fc.property(fixedSeriesArb, fc.array(fc.tuple(fc.integer({ min: 0, max: 60 }), fc.boolean()), { minLength: 1, maxLength: 10 }), weekStartArb, (rec, steps, ws) => {
				const task = repeating(rec);
				const records: OccurrenceRecord[] = [];
				let today = plusDays(rec.anchor, -5);
				for (const [wait, isDone] of steps) {
					today = plusDays(today, wait);
					const ctx = on(today, ws);
					const cur = currentOccurrence(task, records, ctx);
					expect(cur).toBe(expectedCurrent(rec, records, today, ws));
					if (cur === null) return;
					expect(isOpenOccurrence(task, records, cur, ctx)).toBe(true);
					records.push(isDone ? done(cur, today) : skipped(cur));
					const next = currentOccurrence(task, records, ctx);
					expect(next === null || (next > cur && next > today)).toBe(true);
				}
			}),
		);
	});

	it("(5) #264: a count end stops exactly at the Nth date, however late the completions are", async () => {
		await fc.assert(
			fc.property(fixedRuleArb, dateArb, fc.integer({ min: 1, max: 12 }), fc.array(fc.integer({ min: 0, max: 40 }), { minLength: 30, maxLength: 30 }), (r, anchor, count, lateness) => {
				const task = repeating(series(anchor, r, { kind: "count", count }));
				const nth = occurrencesBetween(series(anchor, r), anchor, plusDays(anchor, 365 * 40), "MO")[count - 1]!;
				const records: OccurrenceRecord[] = [];
				let today = anchor;
				for (const late of lateness) {
					today = plusDays(today, late);
					const cur = currentOccurrence(task, records, on(today));
					if (cur === null) break;
					expect(cur <= nth).toBe(true);
					records.push(done(cur, today));
				}
				expect(records.length).toBeLessThanOrEqual(count);
				expect(currentOccurrence(task, records, on(today)) === null).toBe(records.some((x) => x.occurrenceDate === nth));
			}),
		);
	});

	it("(9) #264: a count end allows the first dates without a record, over any versions, weeks and months", async () => {
		const versionsArb = fc.tuple(fixedRuleArb, fc.array(fc.tuple(fc.integer({ min: 1, max: 200 }), fixedRuleArb), { maxLength: 2 }));
		await fc.assert(
			fc.property(dateArb, versionsArb, fc.integer({ min: 1, max: 80 }), fc.array(fc.nat({ max: 90 }), { maxLength: 6 }), fc.integer({ min: 0, max: 1500 }), weekStartArb, (anchor, [first, later], count, picks, wait, ws) => {
				const starts = new Map(later.map(([n, r]) => [plusDays(anchor, n), r]));
				const versions: [string, RepeatRule][] = [[anchor, first], ...[...starts].sort((a, b) => (a[0] < b[0] ? -1 : 1))];
				const rec = { ...series(anchor, versions), end: { kind: "count" as const, count } };
				const today = plusDays(anchor, wait);
				const given = occurrencesBetween(rec, anchor, today, ws);
				const records = [...new Set(picks.map((p) => given[p % given.length]!))].filter((d) => d !== undefined).slice(0, count - 1).map((d) => done(d, today));
				const recorded = new Set(records.map((r) => r.occurrenceDate));
				const allowed = given.filter((d) => !recorded.has(d)).slice(0, count - records.length);
				const open = projectOccurrences(repeating(rec), records, anchor, today, on(today, ws)).filter((o) => o.kind === "current" || o.kind === "missed");
				expect(open.map((o) => o.date)).toEqual(allowed);
			}),
		);
	});

	it("(8) #264: a reopened date comes back before any future one", async () => {
		await fc.assert(
			fc.property(fixedSeriesArb, fc.array(fc.integer({ min: 0, max: 20 }), { minLength: 1, maxLength: 8 }), fc.nat(), weekStartArb, (rec, waits, pick, ws) => {
				let records: OccurrenceRecord[] = [];
				let today = rec.anchor;
				for (const wait of waits) {
					today = plusDays(today, wait);
					const cur = currentOccurrence(repeating(rec), records, on(today, ws));
					if (cur === null) break;
					records.push(done(cur, today));
				}
				const ctx = on(today, ws);
				fc.pre(records.length > 0);
				const date = records[pick % records.length]!.occurrenceDate;
				records = records.filter((r) => r.occurrenceDate !== date);
				const task = repeating(reopenedSeries(repeating(rec), records, date, ctx));
				for (let step = 0; step < 3; step++) {
					const cur = currentOccurrence(task, records, ctx);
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

	it("(10) #13: a date moved to the day and time it has anyway changes nothing, whatever the versions, records and reopened dates", async () => {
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
					const from = plusDays(rec.anchor, -30);
					const to = plusDays(today, 60);
					const plain = on(today, ws);
					const dates = projectOccurrences(task, records, from, to, plain).map((o) => o.date);
					const same = on(today, ws, "Europe/Berlin", picks.flatMap((p) => (dates.length === 0 ? [] : [dates[p % dates.length]!])).map((d) => movedDate(d, occurrenceSpec(task, d, plain, records))));
					const read = (ctx: typeof plain) => ({
						current: currentOccurrence(task, records, ctx),
						shown: projectOccurrences(task, records, from, to, ctx),
						open: dates.map((d) => isOpenOccurrence(task, records, d, ctx)),
						tookOver: missedBeforeCurrent(task, records, ctx),
						noteDay: noteDayOf(task, records, ctx),
						reopened: records.map((r) => reopenedSeries(task, records.filter((x) => x !== r), r.occurrenceDate, ctx).reopened),
					});
					const expected = read(plain);
					expect(read(same)).toEqual(expected);
					for (const o of expected.shown) expect(o.spec).toEqual(projectedSpec(task, o, plain, records));
					if (what === "wait" || expected.current === null) continue;
					if (what === "reopen" && records.length > 0) {
						const { occurrenceDate } = records[picks[0]! % records.length]!;
						records = records.filter((r) => r.occurrenceDate !== occurrenceDate);
						task = repeating(reopenedSeries(task, records, occurrenceDate, plain));
						continue;
					}
					const resolve = (date: string, time: string) => records.push({ ...done(date, today), resolvedAt: `${today}T${time}:00.000Z`, due: occurrenceSpec(task, date, plain, records) });
					resolve(expected.current, "09:00");
					const next = currentOccurrence(task, records, plain);
					if (what === "ahead" && next !== null) resolve(next, "09:30");
				}
			}),
		);
	});

	it("(11) #13: with dates moved between their neighbours, a date arrives on the first of its two days, and is missed once the next arrived and its new day has come", async () => {
		await fc.assert(
			fc.property(fixedSeriesArb, fc.array(fc.option(fc.nat({ max: 400 }), { nil: null }), { minLength: 1, maxLength: 12 }), fc.array(fc.tuple(fc.integer({ min: 0, max: 40 }), fc.boolean()), { minLength: 1, maxLength: 10 }), weekStartArb, (rec, offsets, steps, ws) => {
				const task = repeating({ ...rec, end: { kind: "never" } });
				const to = plusDays(rec.anchor, 365 * 40);
				const dates = occurrencesBetween(task.recurrence, rec.anchor, to, ws).slice(0, 500);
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
					expect(currentOccurrence(task, records, ctx)).toBe(current);
					const missed = dates.filter((d) => d < newest && !isDone(d) && (newDay.get(d) ?? d) <= today);
					expect(projectOccurrences(task, records, plusDays(rec.anchor, -30), today, ctx).filter((o) => o.kind === "missed").map((o) => o.date)).toEqual(missed);
					if (resolves) records.push(done(current, today));
				}
			}),
		);
	});

	it("(7) after completion: each next date is the completion day plus the interval, or the first free multiple", async () => {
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
						const cur = currentOccurrence(task, records, on(anchor))!;
						expect(records.some((x) => x.occurrenceDate === cur)).toBe(false);
						// Resolutions happen in time order; the completion day is the occurrence date plus the offset.
						clock = Math.max(clock + 1, dayNum(cur) + off);
						const completedOn = dateOf(clock);
						records.push({ ...done(cur, completedOn), resolvedAt: `${completedOn}T09:00:00.000Z` });
						const next = currentOccurrence(task, records, on(anchor))!;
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

	it("(6) weekly every k weeks: consecutive weeks with occurrences are exactly k weeks apart", async () => {
		await fc.assert(
			fc.property(dateArb, fc.integer({ min: 1, max: 5 }), weekdaysArb, weekStartArb, (anchor, k, weekdays, ws) => {
				const dates = occurrencesBetween(series(anchor, rule({ freq: "weekly", interval: k, weekdays })), anchor, plusDays(anchor, 365), ws);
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
