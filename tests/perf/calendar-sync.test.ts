import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { CalendarSyncResult } from "../../src/app/CalendarSync";
import { eventName } from "../../src/domain/caldav/decision";
import type { JournalOp } from "../../src/persistence/journal";
import { type CalendarHarness, calendarHarness } from "../app/calendar-harness";
import { taskId } from "../helpers";
import { at, day, makeTask } from "../persistence/fixtures";
import { countBigPasses, elapsedAsync, fastest, perfLog } from "./measure";

// The calendar sync with 50,000 tasks, 5,000 of them with an event (#37). Exact are the passes over the tasks and the
// requests; the times are only logged. The server answers at once, so all the time is Logwell's own. "Longest" is the
// longest time in which the window cannot draw: between two requests or pauses.

const TASKS = 50_000;
const EVENTS = 5_000;
const RUNS = 5;
let c: CalendarHarness;
let first: Watched;

interface Watched {
	result: CalendarSyncResult;
	ms: number;
	longest: number;
	pauses: number;
	requests: string[];
}

async function watched(): Promise<Watched> {
	let last = performance.now();
	let longest = 0;
	let pauses = 0;
	const draw = (): void => {
		longest = Math.max(longest, performance.now() - last);
	};
	vi.stubGlobal("window", {
		setTimeout: (run: () => void) => {
			draw();
			pauses++;
			setTimeout(() => {
				last = performance.now();
				run();
			}, 0);
		},
	});
	c.server.onRequest = () => {
		draw();
		last = performance.now();
	};
	const from = c.server.requests.length;
	let result!: CalendarSyncResult;
	const ms = await elapsedAsync(async () => {
		result = await c.sync();
	});
	draw();
	return { result, ms, longest, pauses, requests: c.server.requests.slice(from).map(({ kind, names }) => [kind, ...names].join(" ")) };
}

/** Logs the fastest of a few syncs, with `prepare` before each. */
async function log(name: string, prepare: (run: number) => Promise<unknown> | void = () => undefined): Promise<void> {
	const all: Watched[] = [];
	for (let run = 0; run < RUNS; run++) {
		await prepare(run);
		all.push(await watched());
	}
	perfLog(`calendar sync, ${TASKS} tasks, ${EVENTS} events, ${name}: ${fastest(all.map((w) => w.ms)).toFixed(1)} ms, longest without a pause ${fastest(all.map((w) => w.longest)).toFixed(1)} ms`);
}

/** The passes the engine itself makes; the command and the save make their own. */
async function enginePasses(): Promise<{ result: Watched; passes: string[] }> {
	const { result, passes } = await countBigPasses(watched);
	return { result, passes: passes.filter((where) => where.includes("CalendarSync")) };
}

beforeAll(async () => {
	c = await calendarHarness();
	const { store } = c.h;
	const tasks = new Map(store.data.tasks);
	const ops: JournalOp[] = [];
	for (let i = 0; i < TASKS; i++) {
		const n = i / 10;
		const date = `2026-${String(10 + (n % 3)).padStart(2, "0")}-${String(1 + (n % 28)).padStart(2, "0")}`;
		const task = makeTask(taskId(i + 1), { title: `Task ${i}`, scheduled: i % 10 !== 0 ? null : i % 20 === 0 ? day(date) : at(date, "10:00") });
		tasks.set(task.id, task);
		ops.push({ c: "tasks", id: task.id, v: task });
	}
	store.commit({ ...store.data, tasks }, ops);
	await c.h.saveNow();
	first = await watched();
}, 120_000);

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("a calendar sync of 50,000 tasks with 5,000 events", () => {
	it("the first one makes every event, and the window can draw while it runs", () => {
		expect(first.result).toMatchObject({ failures: [], sent: EVENTS });
		expect(first.pauses).toBeGreaterThan(0);
		perfLog(`calendar sync, the first one: ${first.ms.toFixed(0)} ms, longest without a pause ${first.longest.toFixed(1)} ms, ${first.pauses} pauses`);
	});

	it("nothing to do: one pass over the tasks and one request", async () => {
		await c.sync();
		const { result, passes } = await enginePasses();

		expect(passes).toHaveLength(1);
		expect(result.requests).toEqual(["state"]);
		await log("nothing to do");
	});

	it("nothing to do after a restart: the list, and no event is read", async () => {
		await c.restart();
		const { result, passes } = await enginePasses();
		expect(passes).toHaveLength(1);
		expect(result.requests).toEqual(["state", "list"]);
		await log("nothing to do after a restart", () => c.restart());
	});

	it("one change in the calendar: only that event is read", async () => {
		const name = eventName(taskId(11));
		c.server.edit(name, { title: "Call the bank" });
		const { result, passes } = await enginePasses();
		expect(passes).toHaveLength(1);
		expect(result.requests).toEqual(["state", "list", `read ${name}`]);
		expect(result.result.changes.flatMap((change) => change.taskIds)).toEqual([taskId(11)]);
		await log("one change in the calendar", (run) => c.server.edit(name, { title: `Call ${run}` }));
	});

	it("one change of a task: only its event is read and sent", async () => {
		await c.sync();
		const id = taskId(21);
		await c.h.app.tasks.update(id, { title: "Buy milk" });
		const { result, passes } = await enginePasses();
		expect(passes).toHaveLength(1);
		expect(result.requests).toEqual(["state", `read ${eventName(id)}`, `update ${eventName(id)}`]);
		await log("one change of a task", (run) => c.h.app.tasks.update(id, { title: `Buy ${run}` }));
	});
});
