import { describe, expect, it } from "vitest";
import { buildList, sidebarCounts } from "../../src/app/views";
import { type CalendarContext, layoutMonth, monthGrid } from "../../src/domain/calendar";
import { type QueryContext, emptyFilter } from "../../src/domain/queries";
import { comingDates, indexOccurrenceRecords, movesResolver, occurrenceRecordId, occurrencesBetween, scheduleResolver } from "../../src/domain/recurrence";
import type { OccurrenceOverride, OccurrenceRecord, RepeatEnd, RepeatRule, Task } from "../../src/domain/types";
import { createEmptyDb } from "../../src/persistence/schema";
import type { DbData } from "../../src/persistence/schema";
import { elapsed, measured, median, perfLog, timeBoth } from "./measure";
import { addDays } from "../../src/domain/time";
import { appHarness } from "../app/harness";
import { taskId } from "./view-edit-fixture";
import { movedDate, movesOf, noted } from "../domain/recurrence-fixtures";

// The target-scale check with repeating tasks. 5,000 tasks, 500 of them repeating with mixed rules,
// a hundred with 50 or more records. Today, Upcoming, a month of the calendar and the sidebar counts grow linearly
// with the number of tasks: four times the tasks take well under ten times as long, measured in the same run. Each
// view's own time is logged (CHECKPOINT_PERF_LOG=1). Deterministic: a seeded generator, a fixed day.

const TASKS = 5000;
const REPEATING = 500;
const GROWTH = 10;
// A flat allowance for timer noise on a very fast small run.
const NOISE_MS = 25;
const TODAY = "2026-10-05";
const ZONE = "Europe/Berlin";

const ctxBase: QueryContext = { today: TODAY, zone: ZONE, upcomingDays: 14, weekStart: "MO", movesOf: movesOf() };

const day = (n: number): string => addDays("2026-10-05", n);
const uuid = taskId;

function lcg(seed: number): () => number {
	let s = seed;
	return () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return s / 2 ** 32;
	};
}

const rule = (patch: Partial<RepeatRule>): RepeatRule => ({ freq: "daily", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null, ...patch });

const RULES: RepeatRule[] = [
	rule({}),
	rule({ freq: "weekly", weekdays: ["MO", "WE", "FR"] }),
	rule({ freq: "weekly", interval: 2, weekdays: ["TU"] }),
	rule({ freq: "monthly", monthly: { kind: "day", day: 31 } }),
	rule({ freq: "monthly", monthly: { kind: "nth", n: -1, weekday: "FR" } }),
	rule({ freq: "monthly", interval: 2, monthly: { kind: "lastDay" } }),
	rule({ freq: "yearly" }),
	rule({ interval: 3, afterCompletion: true }),
	rule({ time: "09:00", tz: ZONE }),
];

interface Seed {
	tasks: Map<string, Task>;
	records: Map<string, OccurrenceRecord>;
}

function seed(taskCount: number, repeatingCount: number): Seed {
	const rnd = lcg(42);
	const tasks = new Map<string, Task>();
	const records = new Map<string, OccurrenceRecord>();
	for (let i = 0; i < taskCount; i++) {
		const id = uuid(i);
		const repeating = i < repeatingCount;
		const offset = Math.floor(rnd() * 120) - 40;
		const base: Task = {
			id,
			title: `Task ${i}`,
			descriptionNote: null,
			categoryId: i % 7 === 0 ? "inbox" : `list-${i % 7}`,
			tagKeys: i % 5 === 0 ? ["work", "work/urgent"] : [],
			parentId: null,
			sectionId: null,
			scheduled: repeating || i % 9 === 0 ? null : { kind: "date", date: day(offset) },
			deadline: null,
			plannedDurationMin: null,
			urgent: i % 3 === 0,
			important: i % 4 === 0,
			priority: 0,
			status: !repeating && i % 11 === 0 ? "completed" : "open",
			completedAt: null,
			recurrence: null,
			repeat: null,
			sortKey: `k${String(i).padStart(6, "0")}`,
			createdAt: "2026-01-01T09:00:00.000Z",
			modifiedAt: "2026-01-01T09:00:00.000Z",
		};
		if (repeating) {
			const r = RULES[i % RULES.length]!;
			const anchor = day(-90 + (i % 40));
			base.recurrence = { anchor, versions: [{ effectiveFrom: anchor, rule: r }], end: { kind: "never" }, endedAt: null };
			// A hundred series carry 50 to 69 done or skipped records from the anchor on.
			if (i < 100) {
				const n = 50 + (i % 20);
				for (let k = 0; k < n; k++) {
					const date = day(-90 + (i % 40) + k);
					records.set(`${id}:${date}`, {
						taskId: id,
						occurrenceDate: date,
						status: k % 7 === 3 ? "skipped" : "done",
						resolvedAt: `${date}T08:00:00.000Z`,
						auto: k % 7 === 3,
						completedOn: k % 7 === 3 ? null : date,
					});
				}
			}
		}
		tasks.set(id, base);
	}
	return { tasks, records };
}

/** A state holding the seed; the maps are fresh, so no index is cached from an earlier run. */
function stateOf(s: Seed): DbData {
	const base = createEmptyDb({ dbId: "perf", revision: "r1", deviceId: "d1", now: "2026-10-05T00:00:00.000Z" });
	return { ...base, tasks: new Map(s.tasks), occurrenceRecords: new Map(s.records) };
}

/** The median of `runs` timed runs after one warm-up run (JIT); `run` returns its own time. */
function medianRun(run: () => number, runs = 5): number {
	run();
	return median(Array.from({ length: runs }, run));
}

/** Time of `work(state)` on a state built outside the timing, so the cold resolver and index are included. */
function timed(s: Seed, work: (state: DbData, ctx: QueryContext) => unknown): number {
	return medianRun(() => {
		const state = stateOf(s);
		const ctx: QueryContext = { ...ctxBase, schedule: scheduleResolver(state, ctxBase) };
		return elapsed(() => work(state, ctx));
	});
}

const full = seed(TASKS, REPEATING);
const quarter = seed(TASKS / 4, REPEATING / 4);
const log = (name: string, ms: number): void => perfLog(`recurrence ${name}: ${ms.toFixed(1)} ms`);

/** Time of a month of the calendar over every series of `s`. */
function monthTime(s: Seed): number {
	const grid = monthGrid("2026-10-01", "MO");
	return medianRun(() => {
		const state = stateOf(s);
		const cal: CalendarContext = { zone: ZONE, today: TODAY, now: "2026-10-05T10:00:00.000Z", weekStart: "MO", records: indexOccurrenceRecords(state.occurrenceRecords), overrides: indexOccurrenceRecords(state.occurrenceOverrides), movesOf: movesResolver(state) };
		const { result: cells, ms } = measured(() => layoutMonth(state.tasks.values(), grid, "2026-10", cal).flat());
		expect(cells.reduce((n, c) => n + c.count, 0)).toBeGreaterThan(s === full ? REPEATING : REPEATING / 4);
		return ms;
	});
}

describe("target-scale views with 500 repeating tasks", () => {
	it("the seed has the shape the test promises", () => {
		expect(full.tasks.size).toBe(TASKS);
		expect([...full.tasks.values()].filter((t) => t.recurrence !== null)).toHaveLength(REPEATING);
		const counts = [...indexOccurrenceRecords(full.records)].map(([, list]) => list.length);
		expect(counts.filter((n) => n >= 50)).toHaveLength(100);
	});

	it("Today builds and the repeating tasks are in it", () => {
		const ms = timed(full, (state, ctx) => {
			const groups = buildList(state, { kind: "today" }, ctx, emptyFilter(), "").groups;
			expect(groups.flatMap((g) => g.entries).some((e) => e.task.recurrence !== null)).toBe(true);
		});
		log("today", ms);
	});

	it("Upcoming builds and lists a series once", () => {
		const ms = timed(full, (state, ctx) => {
			const groups = buildList(state, { kind: "upcoming" }, ctx, emptyFilter(), "").groups;
			const ids = groups.flatMap((g) => g.entries.map((e) => e.task.id));
			expect(new Set(ids).size).toBe(ids.length);
		});
		log("upcoming", ms);
	});

	it("a month of the calendar projects every series, in time that grows linearly with the tasks", () => {
		// A month shows ~40 occurrences of every series; the timed ones each need a Luxon conversion per day (the same
		// cost a plain timed task has).
		const small = monthTime(quarter);
		const large = monthTime(full);
		log("month", large);
		perfLog(`recurrence month, scale 1,250 -> 5,000: ${(large / Math.max(small, 0.01)).toFixed(1)}x`);
		expect(large, `${small.toFixed(1)} ms -> ${large.toFixed(1)} ms`).toBeLessThan(small * GROWTH + NOISE_MS);
	});

	it("#264: series left untouched for ten years take about as long as series left for a month", () => {
		// The current date is searched back from today, never from the start of the series.
		const untouched = (years: number): DbData => {
			const tasks = new Map<string, Task>();
			for (const [id, t] of full.tasks) {
				if (t.recurrence === null) continue;
				const r = t.recurrence.versions[0]!.rule;
				const anchor = day(-30 - (tasks.size % 30) - Math.round(years * 365.25));
				tasks.set(id, { ...t, recurrence: { ...t.recurrence, anchor, versions: [{ effectiveFrom: anchor, rule: r }] } });
			}
			return stateOf({ tasks, records: new Map() });
		};
		const recent = untouched(0);
		const old = untouched(10);
		// A fresh resolver each time: nothing is cached from the run before but the compiled rules.
		const resolve = (state: DbData) => {
			const read = scheduleResolver(state, ctxBase);
			let dated = 0;
			for (const t of state.tasks.values()) if (read(t) !== null) dated++;
			expect(dated).toBe(REPEATING);
		};
		const { small, large } = timeBoth(() => resolve(recent), () => resolve(old));
		perfLog(`recurrence 500 series, untouched for a month: ${small.toFixed(1)} ms, for ten years: ${large.toFixed(1)} ms`);
		expect(large, `${small.toFixed(1)} ms -> ${large.toFixed(1)} ms`).toBeLessThan(small * 4 + 5);
	});

	it("#13: series with moved dates and a hundred noted days each take about as long as series without", () => {
		const plain = stateOf(full);
		const overrides = new Map<string, OccurrenceOverride>();
		for (const t of full.tasks.values()) {
			if (t.recurrence === null) continue;
			const given = occurrencesBetween(t.recurrence, day(-60), day(60), "MO");
			// A hundred days with a note, all of the drawn month among them, and three dates near today a day late each.
			const from = given.findIndex((d) => d >= TODAY);
			const own = [...Array.from({ length: 100 }, (_, i) => noted(day(i - 50), "Log.md", t.id)), ...given.slice(Math.max(0, from - 1), from + 2).map((d) => movedDate(d, addDays(d, 1), t.id))];
			for (const o of own) overrides.set(occurrenceRecordId(t.id, o.occurrenceDate), o);
		}
		expect([...overrides.values()].filter((o) => o.movedTo !== undefined).length).toBeGreaterThan(REPEATING);
		const moved: DbData = { ...stateOf(full), occurrenceOverrides: overrides };
		const grid = monthGrid("2026-10-01", "MO");
		// A fresh resolver each time, as after a change; the index by task belongs to the map and is built once.
		const read = (state: DbData) => {
			const movesOf = movesResolver(state);
			const schedule = scheduleResolver(state, { ...ctxBase, movesOf });
			for (const t of state.tasks.values()) schedule(t);
			layoutMonth(state.tasks.values(), grid, "2026-10", { zone: ZONE, today: TODAY, now: "2026-10-05T10:00:00.000Z", weekStart: "MO", records: indexOccurrenceRecords(state.occurrenceRecords), overrides: indexOccurrenceRecords(state.occurrenceOverrides), movesOf });
		};
		const { small, large } = timeBoth(() => read(plain), () => read(moved));
		perfLog(`recurrence 500 series, without moved dates: ${small.toFixed(1)} ms, with 1,500 and 50,000 noted days: ${large.toFixed(1)} ms`);
		expect(large, `${small.toFixed(1)} ms -> ${large.toFixed(1)} ms`).toBeLessThan(small * 4 + 5);
	});

	it("#264: series that end after 999 times resolve about as fast as series that never end", () => {
		// The last date a count allows is found by arithmetic, not by walking the dates from the start of the series.
		const ending = (end: RepeatEnd): DbData => {
			const tasks = new Map<string, Task>();
			for (const t of full.tasks.values()) {
				if (tasks.size === TASKS) break;
				const r = RULES[tasks.size % RULES.length]!;
				const anchor = day(-900 - (tasks.size % 30));
				tasks.set(t.id, { ...t, status: "open", scheduled: null, recurrence: { anchor, versions: [{ effectiveFrom: anchor, rule: r }], end, endedAt: null } });
			}
			return stateOf({ tasks, records: new Map() });
		};
		const never = ending({ kind: "never" });
		const counted = ending({ kind: "count", count: 999 });
		const resolve = (state: DbData) => {
			const read = scheduleResolver(state, ctxBase);
			let dated = 0;
			for (const t of state.tasks.values()) if (read(t) !== null) dated++;
			expect(dated).toBe(TASKS);
		};
		const { small, large } = timeBoth(() => resolve(never), () => resolve(counted));
		perfLog(`recurrence 5,000 series, never ending: ${small.toFixed(1)} ms, ending after 999 times: ${large.toFixed(1)} ms`);
		expect(large, `${small.toFixed(1)} ms -> ${large.toFixed(1)} ms`).toBeLessThan(small * 4 + 5);
	});

	it("#247: the next dates of a repeat and its last one take no longer with a far end, a long count or a wide interval", () => {
		// The repeat picker asks for them on each letter typed.
		const ask = (r: RepeatRule, end: RepeatEnd) => () => {
			for (let i = 0; i < 500; i++) comingDates({ id: taskId(1), recurrence: { anchor: day(-(i % 30)), versions: [{ effectiveFrom: day(-(i % 30)), rule: r }], end, endedAt: null } }, [], 3, ctxBase);
		};
		const plain = ask(rule({}), { kind: "never" });
		for (const [name, far] of [
			["ending in the year 9999", ask(rule({}), { kind: "date", date: "9999-12-31" })],
			["ending after 999 times", ask(rule({}), { kind: "count", count: 999 })],
			["every 999 years to the year 9999", ask(rule({ freq: "yearly", interval: 999 }), { kind: "date", date: "9999-12-31" })],
			["every 999 months on the last Friday, 999 times", ask(rule({ freq: "monthly", interval: 999, monthly: { kind: "nth", n: -1, weekday: "FR" } }), { kind: "count", count: 999 })],
		] as const) {
			const { small, large } = timeBoth(plain, far);
			perfLog(`next dates of 500 daily repeats: ${small.toFixed(1)} ms, ${name}: ${large.toFixed(1)} ms`);
			expect(large, `${name}: ${small.toFixed(1)} ms -> ${large.toFixed(1)} ms`).toBeLessThan(small * GROWTH + NOISE_MS);
		}
	});

	it("#247: the dates an edited repeat would have grow linearly with the tasks and the records kept", async () => {
		// The picker of the task details asks for them on each letter typed. One series, with 200 records of its own.
		const ask = async (size: number): Promise<() => void> => {
			const h = await appHarness({ now: `${TODAY}T10:00:00.000Z` });
			const { tasks } = seed(size, 1);
			const id = uuid(0);
			await h.app.store.run("Seed", (tx) => {
				for (const t of tasks.values()) tx.put("tasks", { ...t, categoryId: "inbox", tagKeys: [] });
				for (let i = 0; i < size; i++) {
					const own = i < 200;
					const date = day(own ? i - 90 : -(i % 300));
					tx.put("occurrenceRecords", { taskId: own ? id : uuid(i), occurrenceDate: date, status: "done", resolvedAt: `${date}T08:00:00.000Z`, auto: false, completedOn: date });
				}
			});
			expect([h.app.store.state.tasks.size, h.app.store.state.occurrenceRecords.size]).toEqual([size, size]);
			return () => expect(h.app.recurrence.datesAfterEdit(id, rule({ interval: 2 }), { kind: "count", count: 999 }, 3)).toMatchObject({ dates: [expect.any(String), expect.any(String), expect.any(String)] });
		};
		const { small, large } = timeBoth(await ask(12_500), await ask(50_000));
		perfLog(`dates after an edit, 12,500 tasks and records: ${small.toFixed(1)} ms, 50,000: ${large.toFixed(1)} ms`);
		expect(large, `${small.toFixed(1)} ms -> ${large.toFixed(1)} ms`).toBeLessThan(small * GROWTH + NOISE_MS);
	}, 60_000);

	it("the sidebar counts count today's tasks", () => {
		const ms = timed(full, (state, ctx) => {
			const counts = sidebarCounts(state, ctx);
			expect(counts.today).toBeGreaterThan(0);
		});
		log("sidebar counts", ms);
	});

	it("grows linearly with the number of tasks: four times the tasks take well under ten times as long", () => {
		const work = (state: DbData, ctx: QueryContext): void => {
			sidebarCounts(state, ctx);
			buildList(state, { kind: "today" }, ctx, emptyFilter(), "");
			buildList(state, { kind: "upcoming" }, ctx, emptyFilter(), "");
		};
		const small = timed(quarter, work);
		const large = timed(full, work);
		perfLog(`recurrence scale 1,250 -> 5,000: ${(large / Math.max(small, 0.01)).toFixed(1)}x`);
		expect(large, `${small.toFixed(1)} ms -> ${large.toFixed(1)} ms`).toBeLessThan(small * GROWTH + NOISE_MS);
	});
});
