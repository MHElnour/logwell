import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { currentOccurrence, isOpenOccurrence, projectOccurrences } from "../../src/domain/recurrence";
import { isDomainError } from "../../src/domain/errors";
import type { OccurrenceRecord, Recurrence, RepeatEnd, RepeatRule, Task, Weekday } from "../../src/domain/types";
import { WEEKDAYS } from "../../src/domain/types";
import { rule } from "../domain/recurrence-fixtures";
import { type AppHarness, appHarness } from "./harness";
import { useOldSeries } from "./old-series";

useOldSeries();

// A repeating task through random sequences of everything a user does to it, against a model of the rules written the
// slow way: every day one by one, with none of the engine's code. The week starts on Monday; the display zone is Berlin.

const DAY = 86_400_000;
const num = (d: string): number => Date.parse(`${d}T00:00:00Z`) / DAY;
const date = (n: number): string => new Date(n * DAY).toISOString().slice(0, 10);
const START = num("2026-10-05");

/** Times of a rule by how many days later than its date it shows in Berlin. */
const SHOWN: Record<string, { time: string; tz: string; shift: number }[]> = {
	same: [{ time: "09:00", tz: "Europe/Berlin", shift: 0 }, { time: "18:30", tz: "Europe/Berlin", shift: 0 }],
	later: [{ time: "23:00", tz: "America/New_York", shift: 1 }, { time: "22:00", tz: "America/New_York", shift: 1 }],
	earlier: [{ time: "01:00", tz: "Asia/Tokyo", shift: -1 }, { time: "02:00", tz: "Asia/Tokyo", shift: -1 }],
};
const shiftOf = (r: RepeatRule): number => Object.values(SHOWN).flat().find((x) => x.time === r.time && x.tz === r.tz)?.shift ?? 0;

/** A date reopened by the user, and the day it was reopened. */
interface Reopened {
	day: number;
	on: number;
}

interface Version {
	from: number;
	to: number;
	rule: RepeatRule;
}

const versionsOf = (rec: Recurrence): Version[] => {
	const anchor = num(rec.anchor);
	return rec.versions
		.map((v, i) => ({
			from: i === 0 ? anchor : Math.max(anchor, num(v.effectiveFrom)),
			to: i + 1 < rec.versions.length ? Math.max(anchor, num(rec.versions[i + 1]!.effectiveFrom)) : Infinity,
			rule: v.rule,
		}))
		.filter((v) => v.to > v.from);
};

const lastWith = <T,>(items: readonly T[], test: (item: T) => boolean): T | undefined => [...items].reverse().find(test);
const isoDay = (n: number): number => ((n + 3) % 7) + 1; // 1970-01-01 is a Thursday
const lastDay = (rec: Recurrence): number => (rec.end.kind === "date" ? num(rec.end.date) : Infinity);

function fixedGives(rec: Recurrence, n: number): boolean {
	const anchor = num(rec.anchor);
	const v = versionsOf(rec).find((x) => n >= x.from && n < x.to);
	if (v === undefined || v.rule.afterCompletion || n > lastDay(rec)) return false;
	const r = v.rule;
	if (r.freq === "daily") return (n - anchor) % r.interval === 0;
	if (r.freq === "weekly") {
		const monday = (x: number) => x - (isoDay(x) - 1);
		const days: Weekday[] = r.weekdays ?? [WEEKDAYS[isoDay(anchor) - 1]!];
		return ((monday(n) - monday(anchor)) / 7) % r.interval === 0 && days.includes(WEEKDAYS[isoDay(n) - 1]!);
	}
	const [ay, am, ad] = rec.anchor.split("-").map(Number) as [number, number, number];
	const [y, m, d] = date(n).split("-").map(Number) as [number, number, number];
	return (y * 12 + m - (ay * 12 + am)) % r.interval === 0 && d === Math.min(ad, new Date(Date.UTC(y, m, 0)).getUTCDate());
}

/** The current date and every date that can be completed (the current one and the missed ones). */
function model(rec: Recurrence, records: readonly OccurrenceRecord[], log: readonly Reopened[], today: number): { current: number | null; open: number[]; needsMark: (n: number) => boolean } {
	const counted = records.filter((r) => rec.countFrom === undefined || r.resolvedAt > rec.countFrom).length;
	const left = rec.end.kind === "count" ? rec.end.count - counted : Infinity;
	if (rec.endedAt !== null || left <= 0) return { current: null, open: [], needsMark: () => false };
	const versions = versionsOf(rec);
	const anchor = num(rec.anchor);
	const recorded = new Set(records.map((r) => num(r.occurrenceDate)));
	const afterMove = (r: OccurrenceRecord) => rec.anchoredAt === undefined || r.resolvedAt > rec.anchoredAt;
	/** Records of dates the series has or had, without those it moved away from. */
	const real = records.filter((r) => afterMove(r) || fixedGives(rec, num(r.occurrenceDate)));
	const ruleOn = (n: number) => (lastWith(versions, (v) => v.from <= n) ?? versions[0]!).rule;
	const isAfter = (n: number) => ruleOn(n).afterCompletion;
	const arrived = (n: number) => n + shiftOf(ruleOn(n)) <= today;
	const latest = records.filter(afterMove).sort((a, b) => (a.resolvedAt < b.resolvedAt ? -1 : 1)).at(-1);

	const dates: number[] = [];
	let waiting = false; // an open date that counts from completion, with no fixed date after it yet
	for (const [i, v] of versions.entries()) {
		if (v.rule.afterCompletion) {
			const step = v.rule.interval * (v.rule.freq === "weekly" ? 7 : 1);
			const base = latest === undefined ? anchor : num(latest.completedOn!);
			let x = latest === undefined ? anchor : base + step;
			if (i > 0) x = Math.max(x, v.from);
			while (recorded.has(x)) x = base + step * (Math.floor((x - base) / step) + 1);
			if (!waiting && x < v.to && x <= lastDay(rec)) {
				dates.push(x);
				waiting = true;
			}
			continue;
		}
		// Up to the first free date after today and every record: no later one can matter.
		const enough = Math.max(today + 3, ...recorded);
		for (let n = v.from; n < Math.min(v.to, today + 1500) && !((dates.at(-1) ?? -Infinity) > enough); n++) {
			const given = fixedGives(rec, n);
			if (given || real.some((r) => num(r.occurrenceDate) === n)) waiting = false;
			if (given && !recorded.has(n)) dates.push(n);
		}
	}
	const allowed = dates.slice(0, left);
	const past = [...allowed, ...real.map((r) => num(r.occurrenceDate))].filter(arrived);
	const isMissed = (n: number) => past.some((x) => x > n && (!isAfter(n) || !isAfter(x)));
	const due = allowed.filter((n) => arrived(n) && !isMissed(n));
	expect(due.length).toBeLessThanOrEqual(1);
	const holds = (m: Reopened) => {
		// `completedOn` is the day in the display zone a date was completed or skipped.
		const resolvedByThen = (x: number) => records.some((r) => num(r.occurrenceDate) === x && num(r.completedOn!) <= m.on);
		return !past.some((x) => x > m.day && x + shiftOf(ruleOn(x)) > m.on && !resolvedByThen(x));
	};
	const back = log.filter((m) => allowed.includes(m.day) && arrived(m.day) && holds(m)).map((m) => m.day);
	const newest = Math.max(-Infinity, ...past);
	const current = due[0] ?? (back.length > 0 ? Math.max(...back) : allowed.find((n) => n > newest)) ?? null;
	const needsMark = (n: number) =>
		allowed.includes(n) && ((arrived(n) && n !== current) || real.some((r) => num(r.occurrenceDate) > n && (!isAfter(n) || !isAfter(num(r.occurrenceDate)))));
	return { current, needsMark, open: allowed.filter((n) => n === current || n <= newest).sort((a, b) => a - b) };
}

// -- the sequences ---------------------------------------------------------------------

type Step =
	| { do: "wait"; days: number }
	| { do: "complete" | "skip"; pick: number | null }
	| { do: "reopen"; pick: number }
	| { do: "rule"; rule: RepeatRule }
	| { do: "end"; end: RepeatEnd }
	| { do: "move"; days: number }
	| { do: "time" }
	| { do: "again"; rule: RepeatRule }
	| { do: "sweep" }
	| { do: "undo" };

const intervalArb = fc.integer({ min: 1, max: 4 });
const ruleArb: fc.Arbitrary<RepeatRule> = fc.oneof(
	{ weight: 3, arbitrary: intervalArb.map((interval) => rule({ interval })) },
	{ weight: 2, arbitrary: fc.record({ interval: fc.integer({ min: 1, max: 2 }), weekdays: fc.option(fc.subarray<Weekday>([...WEEKDAYS], { minLength: 1, maxLength: 3 }), { nil: null }) }).map((r) => rule({ freq: "weekly", ...r })) },
	{ weight: 1, arbitrary: fc.integer({ min: 1, max: 2 }).map((interval) => rule({ freq: "monthly", interval })) },
	{ weight: 3, arbitrary: fc.record({ freq: fc.constantFrom("daily" as const, "weekly" as const), interval: intervalArb }).map((r) => rule({ ...r, afterCompletion: true })) },
);
const endArb: fc.Arbitrary<RepeatEnd> = fc.oneof(
	fc.constant<RepeatEnd>({ kind: "never" }),
	fc.integer({ min: 1, max: 8 }).map((count): RepeatEnd => ({ kind: "count", count })),
	fc.integer({ min: 0, max: 40 }).map((n): RepeatEnd => ({ kind: "date", date: date(START + n) })),
);
const pickArb = fc.nat({ max: 20 });
const stepArb: fc.Arbitrary<Step> = fc.oneof(
	{ weight: 5, arbitrary: fc.integer({ min: 1, max: 4 }).map((days): Step => ({ do: "wait", days })) },
	{ weight: 6, arbitrary: fc.record({ do: fc.constantFrom("complete" as const, "skip" as const), pick: fc.option(pickArb, { nil: null, freq: 2 }) }) },
	{ weight: 4, arbitrary: pickArb.map((pick): Step => ({ do: "reopen", pick })) },
	{ weight: 2, arbitrary: ruleArb.map((r): Step => ({ do: "rule", rule: r })) },
	{ weight: 1, arbitrary: endArb.map((end): Step => ({ do: "end", end })) },
	{ weight: 3, arbitrary: fc.integer({ min: -3, max: 6 }).map((days): Step => ({ do: "move", days })) },
	{ weight: 1, arbitrary: fc.constant<Step>({ do: "time" }) },
	{ weight: 1, arbitrary: ruleArb.map((r): Step => ({ do: "again", rule: r })) },
	{ weight: 2, arbitrary: fc.constant<Step>({ do: "sweep" }) },
	{ weight: 2, arbitrary: fc.constant<Step>({ do: "undo" }) },
);

/** Runs one sequence; after every step the engine and the model name the same dates. */
async function play(kind: string, first: RepeatRule, end: RepeatEnd, steps: readonly Step[]): Promise<void> {
	const h: AppHarness = await appHarness({ now: `${date(START)}T10:00:00.000Z` });
	const times = SHOWN[kind]!;
	const timed = (r: RepeatRule): RepeatRule => ({ ...r, time: times[0]!.time, tz: times[0]!.tz });
	const { app } = h;
	const { id } = (await app.tasks.create({ title: "Water", scheduled: { kind: "date", date: date(START) }, repeat: { rule: timed(first), end: { kind: "never" } } })).task;
	const task = (): Task => app.store.state.tasks.get(id)!;
	const rec = (): Recurrence => task().recurrence!;
	const records = () => [...app.store.state.occurrenceRecords.values()].filter((r) => r.taskId === id);
	let today = START;
	let log: Reopened[] = [];
	const undone: Reopened[][] = [];
	const state = () => (task().status === "completed" ? { current: null, open: [] } : model(rec(), records(), log, today));

	/** Runs a write; a refused one changes nothing. True when it was written. */
	const write = async (run: () => Promise<unknown>): Promise<boolean> => {
		h.clock.advance(60_000);
		const before = app.store.state;
		try {
			await run();
		} catch (err) {
			if (!isDomainError(err, "InvalidValue")) throw err;
			expect(app.store.state).toBe(before);
			return false;
		}
		if (app.store.state !== before) undone.push(log);
		return app.store.state !== before;
	};

	const check = (at: string) => {
		const expected = state();
		const ctx = app.queryContext();
		const current = currentOccurrence(task(), records(), ctx);
		expect(current, `${at}: the current date`).toBe(expected.current === null ? null : date(expected.current));
		const open = expected.open.map(date);
		const window = [Math.min(num(rec().anchor), START) - 40, today + 40] as const;
		const projected = projectOccurrences(task(), records(), date(window[0]), date(window[1]), ctx).filter((o) => o.kind === "current" || o.kind === "missed");
		expect(projected.map((o) => o.date), `${at}: the dates drawn as current or missed`).toEqual(open.filter((d) => num(d) <= window[1]));
		const accepted: string[] = [];
		for (let n = window[0]; n <= window[1]; n++) if (isOpenOccurrence(task(), records(), date(n), ctx)) accepted.push(date(n));
		expect(accepted, `${at}: the dates that can be completed`).toEqual(projected.map((o) => o.date));
	};

	await write(() => app.recurrence.setRepeat(id, timed(first), undefined, end));
	check("the start");
	for (const [i, step] of steps.entries()) {
		const at = `step ${i + 1} (${JSON.stringify(step)}) on ${date(today)}`;
		const active = task().status === "open";
		switch (step.do) {
			case "wait":
				today += step.days;
				h.clock.set(`${date(today)}T10:00:00.000Z`);
				break;
			case "complete":
			case "skip": {
				const { current, open } = state();
				if (!active || current === null) break;
				const day = step.pick === null ? current : open[step.pick % open.length]!;
				expect(await write(() => app.recurrence[step.do](id, step.pick === null ? undefined : date(day))), at).toBe(true);
				expect(records().map((r) => r.occurrenceDate), at).toContain(date(day));
				break;
			}
			case "reopen": {
				const all = records();
				if (all.length === 0) break;
				const day = num(all[step.pick % all.length]!.occurrenceDate);
				if (await write(() => app.recurrence.reopen(id, date(day)))) {
					// Nothing here stops a series by hand: it is open again whenever the reopen left something to do.
					log = log.filter((m) => m.day !== day);
					const now = () => model({ ...rec(), endedAt: null }, records(), log, today);
					// Kept only for a date that a later one, arrived or resolved, would leave missed.
					if (now().needsMark(day)) log.push({ day, on: today });
					if (!active) expect(task().status === "open", at).toBe(now().current !== null);
				}
				break;
			}
			case "rule":
				if (active) await write(() => app.recurrence.setRepeat(id, timed(step.rule)));
				break;
			case "end":
				if (active) await write(() => app.recurrence.setRepeat(id, rec().versions.at(-1)!.rule, undefined, step.end));
				break;
			case "move": {
				const { current } = state();
				if (!active || current === null || today + step.days === current) break;
				const spec = { kind: "datetime" as const, local: `${date(today + step.days)}T${times[0]!.time}`, tz: times[0]!.tz };
				if (await write(() => app.tasks.update(id, { scheduled: spec }))) log = log.filter((m) => fixedGives(rec(), m.day));
				break;
			}
			case "time": {
				const { current } = state();
				if (!active || current === null) break;
				const now = app.effectiveSchedule(task());
				const next = times.find((x) => now?.kind === "datetime" && !now.local.endsWith(x.time))!;
				const anchor = rec().anchor;
				const isAfter = (lastWith(rec().versions, (v) => v.effectiveFrom <= date(current)) ?? rec().versions[0]!).rule.afterCompletion;
				await write(() => app.tasks.update(id, { scheduled: { kind: "datetime", local: `${date(current)}T${next.time}`, tz: next.tz } }));
				if (isAfter) log = log.filter((m) => fixedGives(rec(), m.day));
				else {
					expect(rec().anchor, at).toBe(anchor);
					expect(state().current, at).toBe(current);
				}
				break;
			}
			case "again":
				if (!active) break;
				await write(() => app.recurrence.setRepeat(id, null));
				await write(() => app.recurrence.setRepeat(id, timed(step.rule), undefined, end.kind === "count" ? end : undefined));
				log = [];
				break;
			case "sweep": {
				const { current } = state();
				await app.recurrence.endExhaustedSeries();
				await app.recurrence.reopenMissedSubtasks();
				expect(task().status === "open", at).toBe(active && current !== null);
				break;
			}
			case "undo":
				if (!app.store.canUndo) break;
				try {
					await app.store.undo();
					log = undone.pop()!;
				} catch (err) {
					if (!isDomainError(err, "UndoConflict")) throw err;
					undone.pop();
				}
				if (!app.store.state.tasks.get(id)?.recurrence) return;
				break;
		}
		check(at);
	}
}

describe("a repeating task through random sequences", () => {
	it("#351: a reopened date stops being current once a later date, completed on a later day, arrives", async () => {
		await play("same", rule({}), { kind: "never" }, [
			{ do: "complete", pick: null },
			{ do: "wait", days: 1 },
			{ do: "reopen", pick: 0 },
			{ do: "wait", days: 1 },
			{ do: "complete", pick: null },
		]);
	});

	it("#264: the current, missed and open dates follow the rules after every complete, skip, reopen, edit, move, undo, sweep and day change", async () => {
		await fc.assert(
			fc.property(fc.constantFrom("same", "same", "later", "earlier"), ruleArb, endArb, fc.array(stepArb, { minLength: 1, maxLength: 16 }), play),
			{ numRuns: 800 },
		);
	}, 30_000);

	it("#264: a reopened date stays current when a later date, completed on the day of the reopen, arrives", async () => {
		const weekly = (...weekdays: Weekday[]) => rule({ freq: "weekly", weekdays });
		const complete: Step = { do: "complete", pick: null };
		await play("same", weekly("TU", "SA"), { kind: "never" }, [complete, complete, { do: "reopen", pick: 0 }, { do: "rule", rule: weekly("WE", "SU") }, complete, { do: "move", days: 1 }, { do: "wait", days: 2 }]);
	});
});
