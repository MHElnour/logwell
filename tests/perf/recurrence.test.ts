import { describe, expect, it } from "vitest";
import { buildList, sidebarCounts } from "../../src/app/views";
import { type QueryContext, emptyFilter } from "../../src/domain/queries";
import { datesAhead, writeRepeat } from "../../src/domain/repeat";
import type { RepeatEnd, RepeatRule, Task } from "../../src/domain/types";
import { createEmptyDb } from "../../src/persistence/schema";
import type { DbData } from "../../src/persistence/schema";
import { elapsed, median, perfLog, timeBoth } from "./measure";
import { addDays } from "../../src/domain/time";
import { appHarness } from "../app/harness";
import { taskId } from "./view-edit-fixture";
import { makeTask } from "../persistence/fixtures";

// The target-scale check with repeating tasks. 5,000 tasks, 500 of them repeating with mixed rules. Today, Upcoming
// and the sidebar counts grow linearly with the number of tasks: four times the tasks take well under ten times as
// long, measured in the same run. Each view's own time is logged (CHECKPOINT_PERF_LOG=1). Deterministic: a seeded
// generator, a fixed day.

const TASKS = 5000;
const REPEATING = 500;
const GROWTH = 10;
// A flat allowance for timer noise on a very fast small run.
const NOISE_MS = 25;
const TODAY = "2026-10-05";
const ZONE = "Europe/Berlin";

const ctx: QueryContext = { today: TODAY, zone: ZONE, upcomingDays: 14, weekStart: "MO" };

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

const RULES = ["FREQ=DAILY", "FREQ=WEEKLY;BYDAY=MO,WE,FR", "FREQ=MONTHLY;BYMONTHDAY=31", "FREQ=YEARLY"];

function seed(taskCount: number, repeatingCount: number): Map<string, Task> {
	const rnd = lcg(42);
	const tasks = new Map<string, Task>();
	for (let i = 0; i < taskCount; i++) {
		const repeating = i < repeatingCount;
		const offset = Math.floor(rnd() * 120) - 40;
		const scheduled = !repeating && i % 9 === 0 ? null : { kind: "date" as const, date: day(offset) };
		const task = makeTask(uuid(i), {
			title: `Task ${i}`,
			categoryId: i % 7 === 0 ? "inbox" : `list-${i % 7}`,
			tagKeys: i % 5 === 0 ? ["work", "work/urgent"] : [],
			scheduled,
			urgent: i % 3 === 0,
			important: i % 4 === 0,
			status: !repeating && i % 11 === 0 ? "completed" : "open",
			repeat: repeating ? { rule: RULES[i % RULES.length]!, start: scheduled! } : null,
			sortKey: `k${String(i).padStart(6, "0")}`,
		});
		tasks.set(task.id, task);
	}
	return tasks;
}

/** A state holding the seed; the map is fresh, so no index is cached from an earlier run. */
function stateOf(tasks: Map<string, Task>): DbData {
	const base = createEmptyDb({ dbId: "perf", revision: "r1", deviceId: "d1", now: "2026-10-05T00:00:00.000Z" });
	return { ...base, tasks: new Map(tasks) };
}

/** The median of `runs` timed runs after one warm-up run (JIT); `run` returns its own time. */
function medianRun(run: () => number, runs = 5): number {
	run();
	return median(Array.from({ length: runs }, run));
}

/** Time of `work(state)` on a state built outside the timing. */
function timed(tasks: Map<string, Task>, work: (state: DbData) => unknown): number {
	return medianRun(() => {
		const state = stateOf(tasks);
		return elapsed(() => work(state));
	});
}

const full = seed(TASKS, REPEATING);
const quarter = seed(TASKS / 4, REPEATING / 4);
const log = (name: string, ms: number): void => perfLog(`recurrence ${name}: ${ms.toFixed(1)} ms`);

describe("target-scale views with 500 repeating tasks", () => {
	it("the seed has the shape the test promises", () => {
		expect(full.size).toBe(TASKS);
		expect([...full.values()].filter((t) => t.repeat !== null)).toHaveLength(REPEATING);
	});

	it("Today builds and the repeating tasks are in it", () => {
		const ms = timed(full, (state) => {
			const groups = buildList(state, { kind: "today" }, ctx, emptyFilter(), "").groups;
			expect(groups.flatMap((g) => g.entries).some((e) => e.task.repeat !== null)).toBe(true);
		});
		log("today", ms);
	});

	it("Upcoming builds and lists a repeating task once", () => {
		const ms = timed(full, (state) => {
			const groups = buildList(state, { kind: "upcoming" }, ctx, emptyFilter(), "").groups;
			const ids = groups.flatMap((g) => g.entries.map((e) => e.task.id));
			expect(new Set(ids).size).toBe(ids.length);
		});
		log("upcoming", ms);
	});

	it("#247: the next dates of a repeat and its last one take no longer with a far end date or a wide interval, and stay quick with a long count", () => {
		// The repeat picker asks for them on each letter typed.
		const at = { now: `${TODAY}T10:00:00.000Z`, today: TODAY, zone: ZONE };
		// `on` is a date of the rule; without one the repeats start on one of the last thirty days.
		const ask = (r: RepeatRule, end: RepeatEnd, on?: string) => () => {
			for (let i = 0; i < 500; i++) {
				const repeat = writeRepeat(r, end, on ?? day(-(i % 30)));
				datesAhead(repeat, repeat.start, 3, at);
			}
		};
		const plain = ask(rule({}), { kind: "never" });
		for (const [name, far] of [
			["ending in the year 9999", ask(rule({}), { kind: "date", date: "9999-12-31" })],
			["every 999 years to the year 9999", ask(rule({ freq: "yearly", interval: 999 }), { kind: "date", date: "9999-12-31" })],
		] as const) {
			const { small, large } = timeBoth(plain, far);
			perfLog(`next dates of 500 daily repeats: ${small.toFixed(1)} ms, ${name}: ${large.toFixed(1)} ms`);
			expect(large, `${name}: ${small.toFixed(1)} ms -> ${large.toFixed(1)} ms`).toBeLessThan(small * GROWTH + NOISE_MS);
		}
		// The last date of a count end is found by walking its dates, at most 999: one answer stays far below a frame.
		for (const [name, far] of [
			["daily", ask(rule({}), { kind: "count", count: 999 })],
			["every 999 months on the last Friday", ask(rule({ freq: "monthly", interval: 999, monthly: { kind: "nth", n: -1, weekday: "FR" } }), { kind: "count", count: 999 }, "2026-09-25")],
		] as const) {
			const each = medianRun(() => elapsed(far)) / 500;
			perfLog(`next dates of a repeat ending after 999 times, ${name}: ${each.toFixed(2)} ms`);
			expect(each, name).toBeLessThan(5);
		}
	});

	it("#247: the dates an edited repeat would have grow linearly with the tasks", async () => {
		// The picker of the task details asks for them on each letter typed.
		const ask = async (size: number): Promise<() => void> => {
			const h = await appHarness({ now: `${TODAY}T10:00:00.000Z` });
			const tasks = seed(size, 1);
			const id = uuid(0);
			await h.app.store.run("Seed", (tx) => {
				for (const t of tasks.values()) tx.put("tasks", { ...t, categoryId: "inbox", tagKeys: [] });
			});
			expect(h.app.store.state.tasks.size).toBe(size);
			return () => expect(h.app.recurrence.datesAfterEdit(id, rule({ interval: 2 }), { kind: "count", count: 999 }, 3)).toMatchObject({ dates: [expect.any(String), expect.any(String), expect.any(String)] });
		};
		const { small, large } = timeBoth(await ask(12_500), await ask(50_000));
		perfLog(`dates after an edit, 12,500 tasks: ${small.toFixed(1)} ms, 50,000: ${large.toFixed(1)} ms`);
		expect(large, `${small.toFixed(1)} ms -> ${large.toFixed(1)} ms`).toBeLessThan(small * GROWTH + NOISE_MS);
	}, 60_000);

	it("the sidebar counts count today's tasks", () => {
		const ms = timed(full, (state) => {
			const counts = sidebarCounts(state, ctx);
			expect(counts.today).toBeGreaterThan(0);
		});
		log("sidebar counts", ms);
	});

	it("grows linearly with the number of tasks: four times the tasks take well under ten times as long", () => {
		const work = (state: DbData): void => {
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
